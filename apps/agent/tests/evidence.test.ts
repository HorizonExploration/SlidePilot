import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {ProjectSession,documentSchema,type Model} from '../src/index.ts'
import {assessFacts} from '../src/evidence.ts'
import {taskSchema} from '../src/protocol.ts'

const doc=documentSchema.parse(JSON.parse(readFileSync(new URL('../../../packages/slide-ir/fixtures/document.json',import.meta.url),'utf8')))
const base={schema:'slidepilot.task/1',projectId:'demo',baseRevision:12,origin:{client:'cli'}}
const target={slideId:'s2',blockId:'results'}
function change(requestId:string,text:string,itemId='item-2',field='body'){
  return {...base,requestId,mode:'edit',target:{...target,itemId},constraints:{preserveNumbers:true},
    intent:{kind:'operations',ops:[{op:'setText',itemId,blockId:'results',field,text}]}}
}
const model:Model={locality:'local',async complete(){throw Error('unexpected inference')}}

for(const [text,status] of [['50毫秒（优化前）','conflict'],['92% 召回率','conflict'],
  ['缓存使准确率提高到92%','needs_review'],['准确率为92%','verified']] as const){
  test('独立核对前后文 '+text,()=>{
    const next=structuredClone(doc)
    const cards=next.deck.slides[1]!.blocks[1]!
    assert.ok(cards.type==='card-grid')
    const item=cards.items[text.includes('50')?2:1]!
    item.body=text
    assert.equal(assessFacts(doc,next,taskSchema.parse(change('claim',text,item.itemId)),'d').status,status)
  })
}
test('操作说明中的使用和年份不应当作因果或实验数值',()=>{
  const next=structuredClone(doc)
  next.deck.sources[0]!.text+='2026 年使用检索工具。'
  next.deck.slides[0]!.title='2026 年使用检索工具'
  const task=taskSchema.parse({...base,mode:'generate',requestId:'description',pageCount:1,instruction:'写说明'})
  assert.equal(assessFacts(doc,next,task,'d').status,'not_applicable')
})
test('表头与单元格不得冲突，列标题可以明确单位',()=>{
  const next=structuredClone(doc)
  const table=next.deck.slides[1]!.blocks[0]!
  assert.ok(table.type==='table')
  const task=taskSchema.parse({...base,mode:'rewriteSlide',slideId:'s2',requestId:'rewrite',instruction:'重写',layout:'table'})
  table.blockId='replacement'
  table.rows=[['优化后50毫秒','优化前80毫秒']]
  assert.equal(assessFacts(doc,next,task,'d').status,'conflict')
  table.headers=['优化前（毫秒）','优化后（毫秒）']
  table.rows=[['80','50']]
  assert.equal(assessFacts(doc,next,task,'d').status,'verified')
})

test('单位、组别、指标冲突和无来源推论在正式预览前被拦截',async t=>{
  const s=new ProjectSession(doc,{model})
  t.after(()=>s.close())
  for(const req of [change('unit','50秒'),change('group','优化前50毫秒'),
    change('metric','召回率','item-1','title'),change('claim','因为缓存所以耗时50毫秒')]){
    const review=req.requestId==='claim'
    await assert.rejects(s.run(req),{code:review?'FACT_REVIEW_REQUIRED':'FACT_CONFLICT'})
    const run=s.status(req.requestId)
    assert.equal(run.review?.status,review?'needs_review':'conflict')
    assert.equal(run.draft,undefined)
    assert.ok(!run.events.some(e=>e.state==='rendering'))
    assert.deepEqual(s.read(),doc)
  }
})

test('生成和改页均检查表头及图例与实验组的绑定',async t=>{
  const s=new ProjectSession(doc,{model:{locality:'local',async complete({stage}){
    if(stage==='generate')return {headers:['优化前','优化后'],rows:[['50毫秒','80毫秒']]}
    throw Error('unexpected inference')
  }}})
  t.after(()=>s.close())
  const page={title:'实验结果',goal:'比较',layout:'table',sourceIds:['lab']}
  await assert.rejects(s.run({...base,mode:'generate',requestId:'table',pageCount:1,
    instruction:'按表格比较',outline:{pages:[page]}}),{code:'FACT_CONFLICT'})
  assert.equal(s.status('table').review?.status,'conflict')
  const chart=new ProjectSession(doc,{model:{locality:'local',async complete(){
    return {metric:'耗时',kind:'bar',labels:['优化前','优化后'],unit:'毫秒',values:[50,80]}
  }}})
  t.after(()=>chart.close())
  await assert.rejects(chart.run({...base,mode:'rewriteSlide',requestId:'chart',slideId:'s2',
    instruction:'改成图表',layout:'chart'}),{code:'FACT_CONFLICT'})
  assert.equal(chart.status('chart').review?.status,'conflict')
})

test('证据引用按 UTF-16 原文区间持久化，恢复旧版时绑定随版本恢复',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'slidepilot-evidence-'))
  const database=join(dir,'project.sqlite')
  const initial=structuredClone(doc)
  initial.deck.sources[0]!.text='🧪'+initial.deck.sources[0]!.text
  let s=new ProjectSession(initial,{model,database})
  t.after(()=>{s.close();rmSync(dir,{force:true,recursive:true})})
  const d=await s.run(change('good','优化后50 毫秒'))
  assert.ok('draftId' in d)
  const report=s.status('good').review!
  assert.equal(report.status,'verified')
  const binding=report.bindings.find(b=>b.itemId==='item-2')!
  const {start,end,sourceId,unit,group}=binding
  assert.equal(sourceId,'lab')
  assert.equal(unit,'毫秒')
  assert.equal(group,'优化后')
  assert.equal(initial.deck.sources[0]!.text.slice(start,end),'50毫秒')
  const confirm={requestId:'good',baseRevision:12,draftId:d.draftId,renderId:d.renderId}
  s.close()
  s=new ProjectSession(initial,{model,database})
  assert.deepEqual(s.status('good').review,report)
  assert.equal(s.confirm(confirm).revision,13)
  assert.deepEqual(s.evidence(13),report.bindings)
  const columns=await s.run({...base,baseRevision:13,requestId:'cols',mode:'edit',target,
    intent:{kind:'instruction',text:'改成三列'}})
  assert.ok('draftId' in columns)
  assert.equal(s.status('cols').review?.status,'not_applicable')
  s.confirm({requestId:'cols',baseRevision:13,draftId:columns.draftId,renderId:columns.renderId})
  assert.deepEqual(s.evidence(14),s.evidence(13))
  const back=await s.run({...base,baseRevision:14,requestId:'back',mode:'restore',targetRevision:12})
  assert.ok('draftId' in back)
  s.confirm({requestId:'back',baseRevision:14,draftId:back.draftId,renderId:back.renderId})
  assert.deepEqual(s.evidence(15),s.evidence(12))
  assert.deepEqual(s.read().deck,initial.deck)
  const db=new DatabaseSync(database)
  db.exec("UPDATE versions SET doc=json_set(doc,'$.deck.sources[0].text','修订：'||json_extract(doc,'$.deck.sources[0].text')) WHERE rev=13")
  db.close()
  assert.throws(()=>s.evidence(13),{code:'STALE_REVIEW'})
})

test('重启后候选来源被替换，原确认回执失效',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'slidepilot-invalid-review-'))
  const database=join(dir,'project.sqlite')
  let s=new ProjectSession(doc,{database,model})
  t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true})})
  const d=await s.run(change('stale','优化后50毫秒'))
  assert.ok('draftId' in d)
  s.close()
  const db=new DatabaseSync(database)
  db.exec("UPDATE runs SET data=json_set(data,'$.draft.candidate.deck.sources[0].text','其他数据') WHERE id='stale'")
  db.close()
  s=new ProjectSession(doc,{database,model})
  assert.throws(()=>s.confirm({requestId:'stale',baseRevision:12,draftId:d.draftId,renderId:d.renderId}),
    {code:'STALE_REVIEW'})
  assert.deepEqual(s.read(),doc)
})
