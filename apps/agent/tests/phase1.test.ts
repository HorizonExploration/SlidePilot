import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ProjectSession,documentSchema,migrateDeck,toDeck,layoutSchema,select,pagePoint,exportDeck,taskSchema,
  type Deck,type Model} from '../src/index.ts'
import {ChatSession} from '../src/chat.ts'

const fixture=JSON.parse(await readFile(new URL('../examples/edit.json',import.meta.url),'utf8'))
const legacy:Deck=fixture.project.deck
const {document}=migrateDeck(legacy,{projectId:'demo',revision:12})
const root=await mkdtemp(join(tmpdir(),'slidepilot-ir-'))
test.after(()=>rm(root,{recursive:true,force:true}))
const base={schema:'slidepilot.task/1',projectId:'demo',baseRevision:12,origin:{client:'cli'}}
const edit={...base,requestId:'req-17',mode:'edit',target:{slideId:'s2',blockId:'results'},
  intent:{kind:'instruction',text:fixture.request.instruction},constraints:{preserveText:true,preserveNumbers:true}}
const offline:Model={locality:'local',async complete(){throw Error('unexpected model call')}}
async function draft(session:ProjectSession,input:unknown){
  const d=await session.run(input)
  assert.ok('draftId' in d)
  const {requestId,baseRevision,draftId,renderId}=d
  return {d,confirm:{requestId,baseRevision,draftId,renderId}}
}
test('旧文稿与全部 13 类组件往返，拒绝身份、来源及结构错误',()=>{
  assert.deepEqual(toDeck(document),legacy)
  const png='data:image/png;base64,iVBORw0KGgo='
  const parts=[
    {type:'text',body:'内容'},{type:'list',items:['内容']},{type:'image',alt:'图',data:png},
    {type:'chart',metric:'时间',kind:'bar',unit:'秒',labels:['甲','乙'],values:[1,2]},
    {type:'metrics',items:[{label:'A',value:'B'}]},
    {type:'code',snippet:'let x',explanation:'变量'},{type:'formula',expression:'x',explanation:'变量'},
    {type:'architecture',layers:Array(2).fill({title:'层',body:'文字'})},
    {type:'flow',steps:Array(2).fill({title:'步',body:'文字'})}
  ]
  const input={...legacy,slides:[...legacy.slides,{slideId:'s4',title:'其他',sourceIds:['lab'],
    blocks:parts.map((v,i)=>({...v,emphasis:false,blockId:'extra-'+i}))}]}
  const migrated=migrateDeck(input)
  assert.equal(new Set(input.slides.flatMap(s=>s.blocks.map(b=>b.type))).size,13)
  assert.deepEqual(toDeck(migrated.document,migrated.blobs),input)
  assert.throws(()=>toDeck(migrated.document),{code:'INVALID_ASSET'})
  for(const patch of [{blockId:'timing'},{sourceIds:['unknown']},{columns:4}]){
    const doc=structuredClone(document)
    Object.assign(doc.deck.slides[1]!.blocks[1]!,patch)
    assert.equal(documentSchema.safeParse(doc).success,false)
  }
  assert.throws(()=>migrateDeck({...legacy,schema:'unknown'}))
  assert.equal(taskSchema.safeParse({...edit,allowedOps:['setText']}).success,false)
})

test('三页实渲染，30 组点选、框选、手写和留白，草稿确认、重启与撤销',async()=>{
  const database=join(root,'demo.sqlite')
  const session=new ProjectSession(document,{database,model:offline})
  const map=layoutSchema.parse(session.preview()!.map)
  const page=map.pages[1]!
  assert.equal(page.anchors.length,2)
  const a=page.anchors[1]!
  assert.equal(a.sourceSpans.length,6)
  assert.equal(select(map,'s2',{x:60,y:115}).selectedBlockId,undefined)
  assert.equal(select(map,'s2',{x:0,y:0,w:960,h:540}).candidates.length,2)
  for(let i=0;i<30;i++){
    const view={x:i*2,y:50-i,w:320+i*23,h:(320+i*23)*9/16}
    const region=a.hitRegions[i%6]!
    const point=pagePoint({x:view.x+(region.x+region.w/2)*view.w/960,y:view.y+(region.y+region.h/2)*view.h/540},view)
    const hit=select(map,'s2',point)
    assert.equal(hit.selectedBlockId,'results')
    assert.equal(hit.itemId,'item-'+Math.floor((i%6)/2))
  }
  const {x,y,w,h}=a.bbox
  for(const selection of [a.bbox,[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}]])
    assert.equal(select(map,'s2',selection).selectedBlockId,'results')
  await assert.rejects(session.run({...edit,requestId:'stale',selection:{renderId:'old',method:'click'}}),{code:'STALE_RENDER'})
  const req={...edit,selection:{renderId:map.renderId,method:'lasso'}}
  const {d,confirm}=await draft(session,req)
  assert.deepEqual(session.read(),document)
  assert.equal(d.changes.length,1)
  assert.equal(d.changes[0]?.after,3)
  assert.equal(d.preview.map.documentRef.kind,'draft')
  assert.deepEqual(d.preview.map.pages[1]!.anchors[0]!.bbox,page.anchors[0]!.bbox)
  assert.throws(()=>session.confirm({...confirm,renderId:'wrong'}),{code:'INVALID_DRAFT'})
  const competing=await draft(session,{...edit,requestId:'other'})
  session.close()
  const resumed=new ProjectSession(document,{database,model:offline})
  const saved=resumed.confirm(confirm)
  assert.equal(saved.revision,13)
  assert.deepEqual(resumed.confirm(confirm),saved)
  assert.throws(()=>resumed.confirm(competing.confirm),{code:'REVISION_CONFLICT'})
  assert.deepEqual(resumed.preview()!.map.documentRef,{kind:'revision',revision:13})
  const out=await exportDeck(saved,{outputRoot:root})
  assert.deepEqual(JSON.parse(await readFile(join(out.dir,'document.json'),'utf8')),saved)
  const layout=layoutSchema.parse(JSON.parse(await readFile(join(out.dir,'layout.v1.json'),'utf8')))
  assert.equal(layout.pages[1]!.preview.contentHash,d.preview.map.pages[1]!.preview.contentHash)
  assert.equal(out.review.objects.tables,1)
  const restore=await draft(resumed,{...base,mode:'restore',baseRevision:13,requestId:'undo',targetRevision:12})
  assert.equal(resumed.confirm(restore.confirm).revision,14)
  assert.deepEqual(resumed.read().deck,document.deck)
  resumed.close()
  const reopened=new ProjectSession(document,{database})
  assert.deepEqual(await reopened.run(req),saved)
  assert.deepEqual(reopened.confirm(confirm),saved)
  assert.equal(reopened.read().revision,14)
  reopened.close()
})

test('聊天局部修改确认和撤销，表格与 ID 保持不变',async()=>{
  const path=join(root,'slides.json')
  await writeFile(path,JSON.stringify(legacy))
  const chat=new ChatSession({model:offline,outputRoot:root})
  await chat.send('/load '+path)
  const line='第2页把这三张卡片改成三列，原文和数据别动'
  assert.match(await chat.send(line),/results.columns/)
  assert.deepEqual(chat.state.deck,legacy)
  await chat.send('/cancel')
  await chat.send(line)
  await chat.send('/confirm')
  const expected=structuredClone(legacy)
  Object.assign(expected.slides[1]!.blocks[1]!,{columns:3})
  assert.deepEqual(chat.state.deck,expected)
  await chat.send('/undo')
  assert.deepEqual(chat.state.deck,legacy)
  await assert.rejects(chat.send('第2页更简短一些'),{code:'NEEDS_SELECTION'})
})

test('同一请求并发去重、按 itemId 编辑、取消、禁止跨项及改数字',async()=>{
  const session=new ProjectSession(document,{model:offline})
  const direct=(requestId:string,itemId:string,text:string)=>({...edit,requestId,constraints:{preserveNumbers:true},
    target:{...edit.target,itemId:'item-1'},intent:{kind:'operations',ops:[{op:'setText',itemId,field:'body',text,blockId:'results'}]}})
  await assert.rejects(session.run(direct('bad','item-0','100次样本')),{code:'OUT_OF_SCOPE'})
  await assert.rejects(session.run(direct('number','item-1','100次')),{code:'OUT_OF_SCOPE'})
  const req=direct('good','item-1','检索准确率92%')
  const [a,b]=await Promise.all([draft(session,req),draft(session,req)])
  assert.equal(a.d.draftId,b.d.draftId)
  assert.equal(a.d.changes[0]?.itemId,'item-1')
  await assert.rejects(session.run({...req,constraints:{}}),{code:'REQUEST_CONFLICT'})
  session.cancel('good')
  assert.throws(()=>session.confirm(a.confirm),{code:'INVALID_DRAFT'})
  const late=session.run(edit)
  session.cancel(edit.requestId)
  await assert.rejects(late,{code:'CANCELLED'})
  assert.equal(session.read().revision,12)
  session.close()
})

test('生成、整页重写、换主题和过期都经过草稿',async()=>{
  const model:Model={locality:'local',async complete({stage}){
    if(stage==='plan')return {pages:[{title:'实验',goal:'比较',layout:'text',sourceIds:['lab']}]}
    return {body:'实验耗时50毫秒'}
  }}
  const session=new ProjectSession(document,{model})
  const generated=await draft(session,{...base,requestId:'new',mode:'generate',instruction:'生成单页',pageCount:1})
  const rewritten=await draft(session,{...base,requestId:'rewrite',mode:'rewriteSlide',slideId:'s2',instruction:'改正文',layout:'text'})
  assert.equal(generated.d.candidate.deck.slides.length,1)
  assert.notEqual(rewritten.d.candidate.deck.slides[1]!.blocks[0]!.blockId,'timing')
  assert.deepEqual(rewritten.d.candidate.deck.slides[0],document.deck.slides[0])
  assert.equal(session.read().revision,12)
  session.close()
  const expired=new ProjectSession(document,{ttlMs:0})
  const change=await draft(expired,{...base,mode:'changeTheme',requestId:'theme',themeId:'minimal'})
  assert.throws(()=>expired.confirm(change.confirm),{code:'INVALID_DRAFT'})
  assert.equal(expired.status('theme').events.at(-1)?.state,'expired')
  expired.close()
})

test('布局拒绝越界、重叠、锚点重复和元素失联',()=>{
  const session=new ProjectSession(document)
  const map=session.preview()!.map
  session.close()
  for(const issue of ['overflow','overlap','duplicate','orphan']){
    const bad=structuredClone(map)
    const p=bad.pages[1]!
    const anchor=p.anchors[0]!
    if(issue==='overflow')anchor.bbox.w=961
    if(issue==='overlap')anchor.bbox.w=600
    if(issue==='duplicate')anchor.blockId='results'
    if(issue==='orphan')p.elements.at(-1)!.ownerBlockId='missing'
    assert.equal(layoutSchema.safeParse(bad).success,false,issue)
  }
})

test('权限收紧后禁止确认，基准版本不变；失败任务保留事件序号',async()=>{
  let granted=true
  const s=new ProjectSession(document,{model:offline,authorize:()=>granted?['setColumns']:[]})
  const {confirm}=await draft(s,edit)
  granted=false
  assert.throws(()=>s.confirm(confirm),{code:'OUT_OF_SCOPE'})
  await assert.rejects(s.run({...edit,requestId:'denied'}),{code:'OUT_OF_SCOPE'})
  const {events}=s.status('denied')
  assert.deepEqual(events.map(e=>e.seq),events.map((_,i)=>i+1))
  assert.equal(events.at(-1)?.state,'failed')
  assert.deepEqual(s.read(),document)
  s.close()
})
