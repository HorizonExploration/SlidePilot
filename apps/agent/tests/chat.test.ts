import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { ChatSession } from '../src/chat.ts'
import { searchPapers } from '../src/research.ts'
import { AgentError, type PagePlan } from '../src/protocol.ts'
import type { Model, ModelCall } from '../src/model.ts'

const source={sourceId:'paper-demo',title:'Example',url:'https://doi.org/10.1000/example',
  text:'本测试比较基于关键词检索和基于向量检索。关键词匹配词面，向量表示语义。'}
const paper=async()=>[source]
const page:PagePlan={title:'检索方法',goal:'比较两种方法',sourceIds:[source.sourceId],layout:'list'}

async function setup(t:TestContext, custom?:(call:ModelCall)=>unknown){
  const outputRoot=await mkdtemp(join(tmpdir(),'slidepilot-chat-'))
  t.after(()=>rm(outputRoot,{recursive:true,force:true}))
  const calls:ModelCall[]=[]
  const model:Model={locality:'remote',async complete(call){
    calls.push(call)
    const result=custom?.(call)
    if(result!==undefined) return result
    const input=call.input as {topic?:string,instruction:string,change?:string,line:string,focus?:number,sources:{sourceId:string}[],page:PagePlan}
    if(input.topic) return {query:'information retrieval'}
    if(call.stage==='intent'){
      const edits:Record<string,unknown>={
        '将第2页改成表格对比。':{page:2,layout:'table'},
        '再简短一些':{page:input.focus},
        '第2页标题改为“语义与词面”':{page:2,rewrite:false,title:'语义与词面'},
        '展开第2页':{page:2},'展开第3页':{page:3},'第八页补充 @missing':{page:8},
        '第九页展开讲解':{page:9}
      }
      const edit=input.line.startsWith('第八页结合 @')?{page:8,layout:'table'}:edits[input.line]
      assert.ok(edit)
      return {action:'edit',rewrite:true,exportAfter:false,...edit}
    }
    const counts:Record<string,number>={'第三部分增加一页对比分析':3,'第三部分增加两页对比分析':17,
      '做一份关于检索的15页组会汇报，20分钟':15,'组会汇报，三页':3}
    const pageCount=counts[input.change??input.instruction]??2
    if(call.stage==='plan') return {action:'plan',theme:'minimal',pageCount,pages:Array.from({length:pageCount},(_,i)=>({
      ...page,title:i?'检索方法':'检索研究',sourceIds:[input.sources[0]!.sourceId],layout:i?'list':'slide-cover'
    }))}
    if(input.page.layout==='slide-cover') return {subtitle:'组会讨论'}
    if(input.page.layout==='table') return {headers:['方法','匹配依据'],rows:[['关键词','词面'],['向量','语义']]}
    return {items:['关键词匹配词面','向量表示语义']}
  }}
  const options={model,outputRoot,search:paper}
  return {chat:new ChatSession(options),calls,options}
}

test('既有素材只需一次规划，主题和页数取自模型，错误页数不写入会话',async t=>{
  const {chat,calls}=await setup(t,c=>{
    const input=c.input as {change?:string,sources:{sourceId:string}[]}
    return {action:'plan',theme:'technology',pageCount:input.change?3:1,
      pages:[{...page,sourceIds:[input.sources[0]!.sourceId],layout:'slide-cover'}]}
  })
  await chat.send('/add '+source.text)
  await chat.send('给投资人讲软件的商业价值，别用答辩风格，封面就够了')
  assert.equal(calls.length,1)
  assert.equal(chat.state.theme,'technology')
  await assert.rejects(chat.send('再加两页'),{code:'PAGE_COUNT'})
  assert.equal(chat.state.outline?.pages.length,1)
})

test('先修订大纲，确认后逐页生成，保持其他页，换主题、导出、恢复并继续编辑',async t=>{
  const {chat,calls,options}=await setup(t)
  await chat.send('制作检索组会，两页')
  assert.equal(chat.state.theme,'minimal')
  const original=chat.state.outline
  await chat.send('第三部分增加一页对比分析')
  assert.equal(chat.state.outline?.pages.length,3)
  assert.deepEqual((calls.at(-1)?.input as {previous:unknown}).previous,original)
  assert.ok(!calls.some(c=>c.stage==='generate'))
  await assert.rejects(chat.send('/export'),/完成生成/)
  await chat.send('确认大纲')
  const base=chat.state.deck
  await chat.send('将第2页改成表格对比。')
  const edited=chat.state.deck.slides
  assert.equal(edited[1]?.blocks[0]?.type,'table')
  assert.deepEqual(edited[0],base.slides[0])
  assert.deepEqual(edited[2],base.slides[2])
  await chat.send('再简短一些')
  assert.deepEqual((calls.at(-1)?.input as {previous:unknown}).previous,edited[1]!.blocks)
  await chat.send('整体换成学术汇报风格。')
  assert.equal(chat.state.theme,'academic')
  const exported=await chat.send('导出最终PPT。')
  const path=exported.split('\n')[0]!.replace(/^PowerPoint\s+/,'')
  const zip=await JSZip.loadAsync(await readFile(path))
  const note=await zip.file('ppt/notesSlides/notesSlide2.xml')!.async('string')
  assert.ok(note.includes(source.url))
  const next=new ChatSession(options)
  await next.send('/resume '+chat.id)
  assert.deepEqual(next.state,chat.state)
  await next.send('第2页标题改为“语义与词面”')
  assert.equal(next.state.deck.slides[1]?.title,'语义与词面')
  await next.send('/undo')
  assert.deepEqual(next.state,chat.state)
})

test('中断后恢复只生成剩余页面，生成中禁止导出',async t=>{
  let down=true
  const {chat,calls,options}=await setup(t,c=>{
    if(down && c.stage==='generate' && (c.input as {page:PagePlan}).page.layout==='list')
      throw new AgentError('MODEL_TIMEOUT','timeout')
  })
  await chat.send('做2页检索组会')
  await assert.rejects(chat.send('/confirm'),/timeout/)
  assert.equal(chat.state.deck.slides.length,1)
  await assert.rejects(chat.send('/export'),/完成生成/)
  down=false
  const next=new ChatSession(options)
  await next.send('/resume')
  await next.send('继续生成')
  assert.equal(next.state.deck.slides.length,2)
  assert.equal(calls.filter(c=>c.stage==='generate').length,3)
  assert.notEqual(next.id,chat.id)
  const before=new ChatSession(options)
  await before.send('/resume '+chat.id)
  assert.equal(before.state.deck.slides.length,1)
})

test('提供本地素材时不发起检索，关闭检索不会隐式重启',async t=>{
  const {calls,options}=await setup(t)
  const chat=new ChatSession({...options,search:async()=>assert.fail('不应检索')})
  await chat.send('/web off')
  await assert.rejects(chat.send('/search key'),/关闭/)
  await assert.rejects(chat.send('组会汇报'),/关闭/)
  assert.equal(calls.length,0)
  await chat.send('/new')
  assert.equal(chat.state.web,false)
  await chat.send('/add '+source.text)
  await chat.send('/web on')
  await chat.send('组会汇报，三页')
  assert.equal(calls.length,1)
  assert.equal(chat.state.outline?.pages.length,3)
  await assert.rejects(chat.send('/resume ../../file'),/会话/)
})

test('数值无依据或页码错误时保留上个版本',async t=>{
  let invalid=false
  const {chat}=await setup(t,c=>invalid && c.stage==='generate'?{items:['准确率达到99%']}:undefined)
  await chat.send('做两页检索组会')
  await chat.send('/confirm')
  const before=chat.state
  invalid=true
  await assert.rejects(chat.send('展开第2页'),/数值/)
  await assert.rejects(chat.send('展开第3页'),/页码/)
  assert.deepEqual(chat.state,before)
})

test('检索只向固定主机发送词，摘要重排、去重与故障降级',async ()=>{
  const query='CLIP & LLaVA'
  const title='A comparison'
  const summary='The abstract contains enough information for a brief discussion of the methods and their limits.'
  const xml='<feed><entry><id>http://arxiv.org/abs/1234.56789</id><title>'+title+'</title><summary>'+summary+'</summary></entry></feed>'
  const sources=await searchPapers(query,async (endpoint,options)=>{
    const url=new URL(String(endpoint))
    assert.equal(options?.redirect,'error')
    if(url.hostname==='export.arxiv.org') return new Response(xml)
    assert.equal(url.hostname,'api.openalex.org')
    assert.equal(url.searchParams.get('search'),query)
    return Response.json({results:[{id:'https://openalex.org/W123',title,
      abstract_inverted_index:{[summary]:[1],Abstract:[0]}}]})
  })
  assert.equal(sources.length,1)
  assert.equal(sources[0]!.text,title+'\nAbstract '+summary)
  const arxiv=await searchPapers(query,async endpoint=>String(endpoint).includes('arxiv')?
    new Response(xml):new Response(null,{status:503}))
  assert.equal(arxiv[0]!.url,'https://arxiv.org/abs/1234.56789')
  await assert.rejects(searchPapers(query,async()=>new Response(null,{status:500})),/不可用/)
})

test('模拟长篇组会先扩到十七页，生成后仅将补充素材发给指定页',async t=>{
  const {chat,calls}=await setup(t)
  await chat.send('做一份关于检索的15页组会汇报，20分钟')
  await chat.send('第三部分增加两页对比分析')
  await chat.send('确认大纲，开始生成')
  assert.equal(chat.state.deck.slides.length,17)
  assert.equal(calls.filter(c=>c.stage==='generate').length,17)
  await chat.send('/add 新资料说明词面匹配的优势。')
  const id=chat.state.deck.sources.at(-1)!.sourceId
  await assert.rejects(chat.send('第八页补充 @missing'),/核对/)
  await chat.send('第八页结合 @'+id+' 改成表格')
  assert.deepEqual(chat.state.deck.slides[7]?.sourceIds,[source.sourceId,id])
  assert.deepEqual(chat.state.deck.slides[6]?.sourceIds,[source.sourceId])
  await chat.send('第九页展开讲解')
  assert.ok(!JSON.stringify(calls.at(-1)?.input).includes('新资料'))
})

test('中文主题命令与导入的旧文稿可离线使用',async t=>{
  const {chat,calls}=await setup(t)
  await chat.send('/load "examples/report.json"')
  await chat.send('整体换成论文答辩风格。')
  assert.equal(chat.state.theme,'defense')
  assert.match(await chat.send('查看第二页'),/检索/)
  assert.equal(calls.length,0)
})
