import { SlideAgent, exportDeck, typstRenderer } from '../src/index.ts'

const agent = new SlideAgent({
  renderer: typstRenderer('minimal'),
  onEvent: e => console.error(e.seq, e.state, e.page ?? '', e.code ?? '', e.elapsedMs + 'ms')
})
agent.open({ projectId: 'demo', revision: 0, deck: { slides: [], sources: [] } })
const draft = await agent.run({
  projectId: 'demo', requestId: 'generate', baseRevision: 0, mode: 'generate',
  instruction: '制作中文组会报告，介绍检索实验。首页是封面，第二页用卡片概括结果，第三页对比实验数据。',
  pageCount: 3,
  sources: [{ sourceId: 'lab', text: '校园图书检索实验。样本量为100次查询。优化前检索耗时80毫秒，优化后检索耗时50毫秒。两组准确率均为92%。' }]
})
console.log((await exportDeck(draft.deck,{theme:'minimal',outline:draft.outline})).pptx)
// Simulated confirmation in an isolated demo session.
const snapshot = agent.confirm('demo', 'generate', draft.draftId)
const first = snapshot.deck.slides[0]!
const edit = await agent.run({
  projectId: 'demo', requestId: 'edit', baseRevision: snapshot.revision, mode: 'edit',
  instruction: '请将这个模块设置为重点强调', slideId: first.slideId,
  targetIds: [first.blocks[0]!.blockId], allowedOps: ['setEmphasis']
})
console.log(edit.changes)
agent.cancel('demo', 'edit')
