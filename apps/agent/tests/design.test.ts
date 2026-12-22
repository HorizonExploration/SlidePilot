import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseTheme, designPages, designReview } from '../src/design.ts'
import { example } from '../examples/themes.ts'
import { reviewDeck } from '../src/reviewer.ts'
import { settingsSchema, type Deck } from '../src/protocol.ts'
import { typeset } from '../src/typst.ts'
import { ChatSession } from '../src/chat.ts'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('项目汇报和技术展示选中项目主题，指定风格优先',()=>{
  for(const n of ['多模态大模型项目汇报','项目介绍','技术展示','产品发布会','项目路演'])
    assert.equal(chooseTheme('auto',n),'technology')
  assert.equal(chooseTheme('auto','组会讨论，采用项目展示风格'),'technology')
  assert.equal(chooseTheme('auto','项目汇报，使用极简组会风格'),'minimal')
  assert.equal(chooseTheme('学术汇报','论文答辩'),'academic')
})

test('手动指定的主题在后续需求中保持锁定',async t=>{
  const root=await mkdtemp(join(tmpdir(),'theme-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const chat=new ChatSession({outputRoot:root,model:{locality:'remote',async complete(c){
    const s=c.input as {sources:{sourceId:string}[]}
    assert.equal((c.input as {lockedTheme:string}).lockedTheme,'technology')
    return {action:'plan',theme:'technology',pageCount:1,pages:[{title:'汇报',goal:'介绍检索',layout:'slide-cover',sourceIds:[s.sources[0]!.sourceId]}]}
  }}})
  await chat.send('/theme 项目展示')
  await chat.send('/add 索引能缩小检索范围。')
  await chat.send('组会汇报，1页')
  assert.equal(chat.state.theme,'technology')
  await chat.send('整体改成论文答辩风格')
  assert.equal(chat.state.theme,'defense')
})

test('同一文稿的不同主题会改变页面结构，保留原数据与文字',()=>{
  const deck=example('technology')
  const original=structuredClone(deck)
  const styles=['technology','academic','minimal','defense'] as const
  const results=styles.map(t=>typeset(deck,t).pages)
  const [project,academic,minimal,defense]=results
  assert.equal(project![0]!.background,'102E43')
  assert.equal(designReview(project!).darkPages,4)
  assert.ok(project!.find(p=>p.design.role==='architecture')!.design.dark)
  assert.ok(academic!.some(p=>p.parts.some(b=>b.kind==='text'&&b.value.includes('来源 检索规则'))))
  assert.ok(minimal!.every(p=>p.background==='FFFFFF'))
  assert.ok(defense!.slice(1).every(p=>p.panels.length>=2))
  const chart=results.map(ps=>ps.find(p=>p.design.role==='chart')!.boxes[0])
  assert.equal(new Set(chart.map(r=>JSON.stringify(r))).size,4)
  assert.deepEqual(deck,original)
})

test('检测重复页，新增组件也遵守数值来源检查',()=>{
  const deck=example('academic')
  const items=Array(4).fill(deck.slides[1])
  const pages=designPages(items,'academic').map(design=>({design,background:'FFFFFF'}))
  assert.ok(designReview(pages).warnings.length)
  const s=deck.slides[1]!
  const b=s.blocks[0]!
  if(b.type!=='metrics') throw Error()
  b.items[0]!.value='9977%'
  assert.throws(()=>reviewDeck(deck,settingsSchema.parse({})),{code:'UNSUPPORTED_NUMBER'})
})

test('代码、公式和流程图按文字排版，不执行公式中的 Typst 表达式',()=>{
  const deck:Deck={sources:[{sourceId:'memo',text:'x = y'}],slides:[
    {slideId:'s',title:'表达式',sourceIds:['memo'],blocks:[
      {type:'formula',expression:'#panic("x")',explanation:'原样输出',blockId:'f',emphasis:false}]}
  ]}
  assert.equal(typeset(deck,'minimal').pages.length,1)
})
