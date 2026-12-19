import test from 'node:test'
import assert from 'node:assert/strict'
import { httpModel, modelFromEnv, SlideAgent, type ModelCall } from '../src/index.ts'

const call: ModelCall = {stage:'edit',system:'system',input:{instruction:'sample'},schema:{type:'object'}}
const signal = new AbortController().signal
const options = {model:'test',baseUrl:'https://example.invalid/v1/',apiKey:'fake-key'}

test('chat adapter sends a JSON request and decodes the assistant message', async t => {
  let body: Record<string, unknown> = {}
  let sentUrl = ''
  let sentAuth: string | null = null
  t.mock.method(globalThis,'fetch', async (url: URL, init: RequestInit) => {
    sentUrl = url.href
    sentAuth = new Headers(init.headers).get('Authorization')
    body = JSON.parse(String(init.body))
    return Response.json({choices:[{message:{content:'{"ops":[]}'}}]})
  })
  const model = httpModel(options)
  assert.deepEqual(await model.complete(call,signal),{ops:[]})
  assert.equal(sentUrl,'https://example.invalid/v1/chat/completions')
  assert.equal(sentAuth,'Bearer fake-key')
  assert.equal(body.model, 'test')
  assert.doesNotMatch(JSON.stringify(body), /fake-key/)
  assert.deepEqual(body.response_format,{type:'json_object'})
  assert.equal(model.locality,'remote')
})

test('rejects malformed JSON from assistant',async t => {
  t.mock.method(globalThis,'fetch', async () => Response.json({choices:[{message:{content:'not-json'}}]}))
  await assert.rejects(httpModel(options).complete(call,signal),{code:'INVALID_OUTPUT'})
})

test('provider errors do not echo raw response content',async t => {
  t.mock.method(globalThis,'fetch',async () => new Response('secret text',{status:401}))
  await assert.rejects(httpModel(options).complete(call,signal),{code:'MODEL_HTTP',message:'模型服务返回 HTTP 401'})
})

test('slow provider times out without committing',async t => {
  t.mock.method(globalThis,'fetch',(_url: URL,init: RequestInit)=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>resolve(Response.json({})),1000)
    init.signal!.addEventListener('abort',()=>{clearTimeout(timer); reject(init.signal!.reason)},{once:true})
  }))
  await assert.rejects(httpModel({...options,timeoutMs:10}).complete(call,signal),{code:'MODEL_TIMEOUT'})
})

test('refuse missing or unsafe API configuration before sending anything',async t=>{
  const fetchSpy = t.mock.method(globalThis,'fetch',async () => Response.error())
  for (const baseUrl of ['bad','http://example.invalid','https://key@example.invalid','https://example.invalid/?api_key=x']) {
    assert.throws(()=>httpModel({...options,baseUrl}),{code:'CONFIG'})
  }
  for (const missing of ['apiKey','baseUrl','model']) {
    assert.throws(()=>httpModel({...options,[missing]:''}),{code:'CONFIG'})
  }
  await assert.rejects(modelFromEnv({}).complete(call,signal),{code:'CONFIG'})
  assert.equal(fetchSpy.mock.callCount(),0)
})

test('full endpoint and prompt-only JSON fallback',async t=>{
  let sentUrl = ''
  let sentBody = ''
  t.mock.method(globalThis,'fetch',async (url: URL,init: RequestInit)=>{
    sentUrl = url.href
    sentBody = String(init.body)
    return Response.json({choices:[{message:{content:'```json\n{"ok":true}\n```'}}]})
  })
  const endpoint = 'https://example.invalid/compatible/v1/chat/completions'
  const model = modelFromEnv({ SLIDEPILOT_BASE_URL: endpoint, SLIDEPILOT_MODEL:'demo',
    SLIDEPILOT_API_KEY:'fake-key', SLIDEPILOT_JSON_MODE:'false' })
  assert.deepEqual(await model.complete(call,signal),{ok:true})
  assert.equal(sentUrl,endpoint)
  assert.equal('response_format' in JSON.parse(sentBody),false)
  assert.match(JSON.parse(sentBody).messages[0].content,/输出格式/)
})

test('default agent uses configured API for planning, generation and natural language editing',async t=>{
  const vars = {SLIDEPILOT_MODEL:'demo', SLIDEPILOT_BASE_URL:options.baseUrl, SLIDEPILOT_API_KEY:'fake-key',
    SLIDEPILOT_JSON_MODE:'true'}
  for (const [key,value] of Object.entries(vars)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(()=>{ if (previous===undefined) delete process.env[key]; else process.env[key]=previous })
  }
  const payloads = [
    {pages:[{title:'组会',goal:'概述',layout:'slide-cover',sourceIds:['note']}]},
    {subtitle:'实验结果'},
    {ops:[{op:'setEmphasis',blockId:'s1-b1',emphasis:true}]}
  ]
  const urls: string[] = []
  t.mock.method(globalThis,'fetch',async (url: URL)=>{
    urls.push(url.href)
    return Response.json({choices:[{message:{content:JSON.stringify(payloads.shift())}}]})
  })
  const agent = new SlideAgent()
  agent.open({projectId:'lab',revision:0,deck:{slides:[],sources:[]}})
  const draft = await agent.run({projectId:'lab',requestId:'create',baseRevision:0,mode:'generate',
    pageCount:1,sources:[{sourceId:'note',text:'实验结果'}],instruction:'制作封面'})
  agent.confirm('lab','create',draft.draftId)
  const edit = await agent.run({projectId:'lab',requestId:'highlight',baseRevision:1,mode:'edit',
    slideId:'s1',targetIds:['s1-b1'],instruction:'帮我突出这部分'})
  assert.equal(edit.changes[0]?.after,true)
  assert.deepEqual(urls,Array(3).fill('https://example.invalid/v1/chat/completions'))
  assert.doesNotMatch(JSON.stringify([draft,edit,agent.events('lab','create')]),/fake-key/)
})
