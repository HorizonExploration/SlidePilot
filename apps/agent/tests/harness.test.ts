import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {documentSchema, ProjectSession, select, type Model, type Rect} from '../src/index.ts'

const read=(path:string)=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'))
const doc=documentSchema.parse(read('../../../packages/slide-ir/fixtures/document.json'))
const offline:Model={locality:'local',async complete(){throw Error('unexpected inference')}}
const base={schema:'slidepilot.task/1',mode:'edit',projectId:'demo',baseRevision:12,origin:{client:'cli'}}
const target={slideId:'s2',blockId:'results'}

test('固定任务集区分输入、期望、保护范围和判分规则',()=>{
  const cases=read('../evals/cases.json')
  assert.equal(cases.length,30)
  for(const [prefix,n] of Object.entries({G:6,E:12,A:4,F:4,V:4}))for(let i=1;i<=n;i++){
    const c=cases.find((v:{id:string})=>v.id===prefix+String(i).padStart(2,'0'))
    for(const key of ['initial','input','terminal','allow','protect','rule'])assert.ok(c?.[key],prefix+i+' '+key)
  }
})

test('运行记录与草稿隔离，明确组指令无需模型，取消后原稿不变',async t=>{
  const s=new ProjectSession(doc,{model:offline})
  t.after(()=>s.close())
  const draft=await s.run({...base,target,requestId:'columns',intent:{kind:'instruction',text:'改成三列'}})
  assert.ok('draftId' in draft)
  assert.equal(s.status('columns').events.at(-1)?.state,'awaiting_confirmation')
  assert.equal(draft.changes[0]?.field,'columns')
  s.cancel('columns')
  assert.deepEqual(s.read(),doc)
})
