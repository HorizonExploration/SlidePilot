import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SlideAgent, httpModel, type Model, type Edit, type Generate, type Project,
  type Deck, type RenderResult, type ModelCall, type Renderer } from '../src/index.ts'

const { project, request }: {project: Project, request: Edit} =
  JSON.parse(readFileSync(new URL('../examples/edit.json', import.meta.url), 'utf8'))
const prompt = { ...request, instruction: '请让卡片横向排成三栏' }
const op = { op: 'setColumns', blockId: 'results', columns: 3 } as const
const change = { blockId: 'results', field: 'columns', before: 1, after: 3 }
const code = (code: string) => ({code})
function fixture(outputs: unknown[] = [], renderer?: Renderer, seed: Project = project) {
  const calls: ModelCall[] = []
  const model: Model = {locality: 'local', async complete(call) {
    calls.push(call)
    assert.ok(calls.length <= outputs.length, 'unexpected model call')
    return outputs[calls.length - 1]
  }}
  const agent = new SlideAgent({model, renderer})
  agent.open(seed)
  return {agent, calls}
}
function render(deck: Deck): Extract<RenderResult, {ok: true}> {
  return {ok: true, slides: deck.slides, previewId: 'test', width: 960, height: 540,
    boxes: deck.slides.flatMap(s => s.blocks.map((block,i) => ({
      slideId: s.slideId, blockId: block.blockId, x: i*420, y: 0, w: 400, h: 500
    })))}
}

test('design example changes only results.columns without inference or writing the base version', async () => {
  const {agent, calls} = fixture()
  const draft = await agent.run(request)
  assert.equal(calls.length, 0)
  assert.deepEqual(draft.changes, [change])
  const expected = structuredClone(project.deck)
  Object.assign(expected.slides[1]!.blocks[1]!, {columns: 3})
  assert.deepEqual(draft.deck, expected)
  assert.deepEqual(agent.read('demo').deck, project.deck)
  assert.equal(draft.checks, 'structural')
  assert.deepEqual(agent.events('demo','req-17').map(e=>e.state), ['editing','reviewing','awaiting_confirmation'])
})
test('model sees only selected content and the permitted action schema', async () => {
  const {agent,calls} = fixture([{ops:[op]}])
  assert.deepEqual((await agent.run({...prompt,allowedOps:['setColumns']})).changes,[change])
  assert.doesNotMatch(JSON.stringify(calls[0]), /timing|summary|setText|setEmphasis/)
  assert.equal((calls[0]!.input as {block:{columns:number}}).block.columns,1)
  assert.match(JSON.stringify(calls[0]!.schema),/results/)
})
test('explicit text replacement affects indexed card only', async () => {
  const {agent} = fixture()
  const draft = await agent.run({...prompt, allowedOps:['setText'], instruction:'修改第一张卡片标题',
    ops:[{op:'setText',blockId:'results',field:'title',itemIndex:0,text:'查询次数'}]})
  assert.deepEqual(draft.changes,[{blockId:'results',field:'items.0.title',before:'样本量',after:'查询次数'}])
})
test('toggle emphasis and restore a historical snapshot as a new revision', async () => {
  const {agent} = fixture()
  const draft = await agent.run({...request,instruction:'加粗'})
  assert.equal(draft.changes[0]!.after,true)
  assert.equal(agent.confirm('demo','req-17',draft.draftId).revision,13)
  const restored = agent.restore('demo',13,12)
  assert.equal(restored.revision,14)
  assert.deepEqual(restored.deck,project.deck)
})
for (const ids of [[],['other'],['timing','results'],['cover']]) {
  test('reject ambiguous or invalid target ' + JSON.stringify(ids),async () => {
    const {agent,calls}=fixture()
    await assert.rejects(agent.run({...prompt,targetIds:ids}),code('NEEDS_SELECTION'))
    assert.equal(calls.length,0)
  })
}
for (const [name,output,error] of [
  ['different target',{ops:[{...op,blockId:'timing'}]},'OUT_OF_SCOPE'],
  ['unapproved text change',{ops:[{op:'setText',blockId:'results',field:'title',itemIndex:1,text:'新标题'}]},'OUT_OF_SCOPE'],
  ['duplicate operation',{ops:[op,op]},'DUPLICATE_OP'],
  ['clarification',{ops:[]},'NEEDS_CLARIFICATION'],
  ['unknown field',{ops:[{...op,script:'raw'}]},'INVALID_OUTPUT'],
  ['no change',{ops:[{...op,columns:1}]},'NO_CHANGE'],
  ['invalid columns',{ops:[{...op,columns:5}]},'INVALID_OUTPUT']
] as const) {
  test(name,async () => {
    const {agent,calls}=fixture([output,output])
    await assert.rejects(agent.run(prompt),code(error))
    assert.equal(calls.length,error==='INVALID_OUTPUT'?2:1)
    assert.deepEqual(agent.read('demo').deck,project.deck)
  })
}
test('validate model output before applying a patch and repair invalid shape',async () => {
  const {agent,calls}=fixture([{}, {ops:[op]}])
  const result=await agent.run(prompt)
  assert.deepEqual(result.changes,[change])
  assert.match(JSON.stringify(calls[1]!.input),/INVALID_OUTPUT/)
})
test('template column limit enforced',async () => {
  const {agent}=fixture([],undefined,{...project,settings:{maxColumns:2}})
  await assert.rejects(agent.run({...request,ops:[op]}),code('INVALID_COLUMNS'))
})
test('stale base revision rejected before inference',async () => {
  const {agent,calls}=fixture()
  await assert.rejects(agent.run({...prompt,baseRevision:11}),code('REVISION_CONFLICT'))
  assert.equal(calls.length,0)
})
test('duplicate runs and confirmations are idempotent, external mutations have no effect',async () => {
  const {agent,calls}=fixture([{ops:[op]}])
  const [a,b]=await Promise.all([agent.run(prompt),agent.run(prompt)])
  assert.equal(calls.length,1)
  assert.equal(a.draftId,b.draftId)
  a.deck.slides.length=0
  assert.throws(()=>agent.confirm('demo','req-17','wrong'),code('INVALID_DRAFT'))
  assert.equal(agent.confirm('demo','req-17',a.draftId).deck.slides.length,3)
  assert.equal(agent.confirm('demo','req-17',b.draftId).revision,13)
  await assert.rejects(agent.run(request),code('REQUEST_CONFLICT'))
})
test('check revision again when two editors confirm competing drafts',async () => {
  const {agent}=fixture()
  const a=await agent.run(request)
  const b=await agent.run({...request,requestId:'other'})
  agent.confirm('demo','other',b.draftId)
  assert.throws(()=>agent.confirm('demo','req-17',a.draftId),code('REVISION_CONFLICT'))
  assert.equal(agent.read('demo').revision,13)
})
test('cancelled draft cannot be committed',async () => {
  const {agent}=fixture()
  const result=await agent.run(request)
  agent.cancel('demo','req-17')
  assert.throws(()=>agent.confirm('demo','req-17',result.draftId),code('INVALID_DRAFT'))
  assert.equal(agent.read('demo').revision,12)
})
test('late model response after cancellation is discarded',async () => {
  const pending=Promise.withResolvers<unknown>()
  const agent=new SlideAgent({model:{locality:'local',complete:()=>pending.promise}})
  agent.open(project)
  const task=agent.run(prompt)
  await Promise.resolve()
  agent.cancel('demo','req-17')
  pending.resolve({ops:[op]})
  await assert.rejects(task,code('CANCELLED'))
  assert.equal(agent.events('demo','req-17').at(-1)?.state,'cancelled')
})
test('local session refuses to send materials to a remote endpoint',async () => {
  const agent=new SlideAgent({model:httpModel({provider:'chat',baseUrl:'https://example.invalid/v1',model:'remote',apiKey:'fake'})})
  agent.open({...project,settings:{localOnly:true}})
  await assert.rejects(agent.run(prompt),code('LOCAL_ONLY'))
})
test('attempt budget is shared by model and rendering failures',async () => {
  let renderCount=0
  const {agent,calls}=fixture([{}, {ops:[op]}, {ops:[op]}],async deck => {
    if (++renderCount===1) return render(deck)
    return {ok:false,diagnostic:'compile error '+renderCount}
  })
  await assert.rejects(agent.run(prompt),code('RENDER_ERROR'))
  assert.equal(calls.length,3)
  assert.equal(agent.events('demo','req-17').filter(e=>e.state==='repairing').length,2)
})
for (const problem of ['OVERFLOW','OVERLAP','RENDER_MUTATION','LAYOUT_DRIFT','INVALID_LAYOUT_MAP']) {
  test('independent render check catches '+problem, async () => {
    let first=true
    const {agent}=fixture([], async deck=>{
      const result=render(deck)
      if (!first) {
        if (problem==='OVERFLOW') result.boxes[2]!.h=600
        if (problem==='OVERLAP') result.boxes[2]!.x=300
        if (problem==='RENDER_MUTATION') deck.slides[0]!.title='mutated'
        if (problem==='LAYOUT_DRIFT') result.boxes[0]!.x=2
        if (problem==='INVALID_LAYOUT_MAP') result.boxes.pop()
      }
      first=false
      return result
    })
    await assert.rejects(agent.run(request),code(problem))
  })
}

const generate: Generate = {mode:'generate',projectId:'demo',baseRevision:12,requestId:'new',
  instruction:'整理两页检索报告',pageCount:2,sources:project.deck.sources}
const cover = {title:'组会',goal:'报告',layout:'slide-cover',sourceIds:['lab']}
const outline={pages:[cover,{...cover,title:'结果',layout:'table'}]}
const firstPage={subtitle:'校园检索'}
const table={headers:['准确率'],rows:[['92%']]}
test('outline can be inspected and amended without regenerating the plan',async () => {
  const {agent,calls}=fixture([outline,firstPage,table])
  const approved = await agent.outline(generate)
  assert.equal(agent.read('demo').revision,12)
  approved.pages[1]!.title='实验指标'
  const draft=await agent.run({...generate,outline:approved})
  assert.equal(draft.deck.slides[1]!.title,'实验指标')
  assert.deepEqual(calls.map(c=>c.stage),['plan','generate','generate'])
})
test('plan and generate sequentially with stable application-owned IDs and citations',async () => {
  const {agent,calls}=fixture([outline,firstPage,table],async deck=>render(deck))
  const draft=await agent.run(generate)
  assert.deepEqual(calls.map(c=>c.stage),['plan','generate','generate'])
  assert.equal(draft.checks,'rendered')
  assert.equal(draft.deck.slides[1]!.blocks[0]!.blockId,'s2-b1')
  assert.deepEqual(draft.deck.slides[1]!.sourceIds,['lab'])
  assert.deepEqual(agent.read('demo').deck,project.deck)
})
test('pre-approved outline bypasses planning',async () => {
  const {agent,calls}=fixture([firstPage])
  await agent.run({...generate,pageCount:1,outline:{pages:[{...cover,layout:'slide-cover'}]}})
  assert.deepEqual(calls.map(c=>c.stage),['generate'])
})
test('unknown citation rejected',async () => {
  const invalid={pages:[{...cover,sourceIds:['unknown']}]}
  const {agent}=fixture([invalid,invalid])
  await assert.rejects(agent.run({...generate,pageCount:1}),code('INVALID_OUTPUT'))
})
test('duplicate material IDs rejected',async () => {
  const {agent}=fixture()
  await assert.rejects(agent.run({...generate,sources:[...generate.sources,...generate.sources]}),code('DUPLICATE_SOURCE'))
})
test('only failing page regenerated on ungrounded numbers or inconsistent table dimensions',async () => {
  const {agent,calls}=fixture([outline,firstPage,{...table,rows:[['99%']]},{...table,rows:[['92%','92%']]},table])
  await agent.run(generate)
  assert.equal(calls.length,5)
  assert.match(JSON.stringify(calls[3]!.input),/UNSUPPORTED_NUMBER/)
  assert.match(JSON.stringify(calls[4]!.input),/INVALID_TABLE/)
})
test('compiler identifies a page for a targeted retry',async () => {
  let failed=false
  const {agent,calls}=fixture([outline,firstPage,table,table],async deck=>{
    if (failed) return render(deck)
    failed=true
    return {ok:false,diagnostic:'table too wide',slideId:'s2'}
  })
  const result=await agent.run(generate)
  assert.equal(result.previewId,'test')
  assert.equal(calls.length,4)
  assert.match(JSON.stringify(calls[3]!.input),/table too wide/)
})

test('geometric overflow regenerates the affected page only', async () => {
  let first=true
  const {agent,calls}=fixture([outline,firstPage,table,table],async deck=>{
    const result=render(deck)
    if (first) result.boxes[1]!.h=600
    first=false
    return result
  })
  const result=await agent.run(generate)
  assert.equal(result.checks,'rendered')
  assert.match(JSON.stringify(calls[3]!.input),/OVERFLOW/)
  assert.equal(calls.length,4)
})
