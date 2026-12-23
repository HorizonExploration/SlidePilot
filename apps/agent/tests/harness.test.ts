import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {documentSchema, ProjectSession, select, pagePoint, type Model, type Rect} from '../src/index.ts'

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

function bounds(boxes:Rect[]){
  const x=Math.min(...boxes.map(b=>b.x)), y=Math.min(...boxes.map(b=>b.y))
  return {x,y,w:Math.max(...boxes.map(b=>b.x+b.w))-x,h:Math.max(...boxes.map(b=>b.y+b.h))-y}
}
function polygon({x,y,w,h}:Rect){
  return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h},{x,y}]
}

test('真实渲染按卡片分层命中，部分多选不能升级为组',t=>{
  const s=new ProjectSession(doc,{model:offline})
  t.after(()=>s.close())
  const map=s.preview()!.map, page=map.pages[1]!
  const hit=(shape:Parameters<typeof select>[2])=>select(map,page.slideId,shape)
  const cards=page.elements.filter(e=>e.itemId)
  const second=cards.filter(e=>e.itemId==='item-1').map(e=>e.bbox)
  const title=second[0]!
  const body=second[1]!
  assert.equal(hit({...body,h:body.h*.63}).selectedBlockId,undefined)
  const view={x:30,y:15,w:480,h:180}
  const point=pagePoint({x:view.x+(title.x+1)/2,y:view.y+(title.y+1)/3},view)
  for(const shape of [point,title,bounds(second),polygon(bounds(second))]){
    assert.equal(hit(shape).itemId,'item-1')
    assert.equal(hit(shape).selectedBlockId,'results')
  }
  const pair=hit(bounds(cards.filter(e=>e.itemId!=='item-2').map(e=>e.bbox)))
  assert.equal(pair.selectedBlockId,undefined)
  assert.deepEqual(pair.candidates.map(c=>c.itemId).sort(),['item-0','item-1'])
  const group=hit(page.anchors[1]!.bbox)
  assert.equal(group.selectedBlockId,'results')
  assert.equal(group.itemId,undefined)
  assert.equal(hit({x:0,y:0,w:960,h:540}).candidates.length,2)
  assert.equal(hit({x:0,y:0}).candidates.length,0)
  const a=polygon(title)
  assert.throws(()=>hit([a[0]!,a[2]!,a[1]!,a[3]!]),{code:'INVALID_SELECTION'})
  assert.throws(()=>hit([]),{code:'INVALID_SELECTION'})
  cards.find(e=>e.itemId==='item-1')!.selectable=false
  assert.equal(hit(point).candidates.length,0)
})

function editItem(itemId:string,text:string,requestId=itemId){
  return {...base,requestId,target:{...target,itemId},intent:{kind:'instruction',text}}
}
test('同一指令按稳定 ID 隔离模型输入，逐项核对改动和非目标布局',async t=>{
  const inputs:unknown[]=[]
  const model:Model={locality:'local',async complete(call){
    inputs.push(call.input)
    const data=call.input as {writable:{title:string}}
    return {title:'检索'+data.writable.title}
  }}
  const s=new ProjectSession(doc,{model})
  t.after(()=>s.close())
  const page=s.preview()!.map.pages[1]!
  const group=doc.deck.slides[1]!.blocks[1]!
  assert.ok(group.type==='card-grid')
  for(const card of group.items){
    const {itemId,title,body}=card
    const d=await s.run(editItem(itemId,'给选中卡片的标题加上检索前缀'))
    assert.ok('draftId' in d)
    assert.deepEqual(inputs.at(-1),{instruction:'给选中卡片的标题加上检索前缀',writable:{title},
      readOnly:{body,slideTitle:'实验结果'},allowedFields:['title']})
    assert.deepEqual(d.ops,[{op:'setText',blockId:'results',itemId,field:'title',text:'检索'+title}])
    const other=(p:typeof page)=>p.elements.filter(e=>e.itemId!==itemId)
    assert.deepEqual(other(d.preview.map.pages[1]!),other(page))
    s.cancel(itemId)
  }
  assert.equal(inputs.length,3)
  assert.deepEqual(s.read(),doc)
})

test('越权、空提案、单卡升组与保留原文均不能写入',async t=>{
  const responses:unknown[]=[{title:'新',itemIndex:0},{title:'新',body:'新'},{op:'setColumns',columns:3},{clarify:true}]
  const s=new ProjectSession(doc,{model:{locality:'local',async complete(){return responses.shift()}}})
  t.after(()=>s.close())
  await assert.rejects(s.run(editItem('item-1','改成三列','group')),{code:'NEEDS_CLARIFICATION'})
  await assert.rejects(s.run(editItem('item-1','保持原文，修改标题','deny')),{code:'OUT_OF_SCOPE'})
  await assert.rejects(s.run(editItem('item-1','不要修改标题','negative')),{code:'OUT_OF_SCOPE'})
  assert.equal(responses.length,4)
  for(let i=0;i<4;i++){
    await assert.rejects(s.run(editItem('item-1','精简标题','bad'+i)),{code:i===3?'NEEDS_CLARIFICATION':'INVALID_OUTPUT'})
  }
  assert.deepEqual(s.read(),doc)
})

test('非卡片文字操作回执严格符合 V1，不能泄漏索引',async t=>{
  const s=new ProjectSession(doc,{model:offline})
  t.after(()=>s.close())
  const op={op:'setText',blockId:'cover',field:'subtitle',text:'组会汇报'}
  const d=await s.run({...base,requestId:'subtitle',target:{slideId:'s1',blockId:'cover'},intent:{kind:'operations',ops:[op]}})
  assert.ok('draftId' in d)
  assert.deepEqual(d.ops,[op])
})
