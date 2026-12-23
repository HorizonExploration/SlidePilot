import { isDeepStrictEqual } from 'node:util'
import { AgentError, requireValid, type DocumentV1, type Deck, type Slide, type Settings, type Source, type ReviewReport } from './protocol.ts'

// V1 has no way to acknowledge unresolved evidence. Keep the report on the run.
export function requireReviewed(report:ReviewReport){
  requireValid(report.status!=='conflict','FACT_CONFLICT','实验数据与依据冲突，请核对任务审查报告')
  requireValid(report.status!=='needs_review','FACT_REVIEW_REQUIRED','证据不足，请补充来源或调整指令')
}

export class PageIssue extends AgentError {
  readonly slideId: string
  constructor(slideId: string, code: string, message: string) {
    super(code, message, true)
    this.slideId = slideId
  }
}

export function checkSources(sources: Source[]) {
  requireValid(new Set(sources.map(s => s.sourceId)).size === sources.length, 'DUPLICATE_SOURCE', '素材 ID 重复')
}
export function evidence(ids: string[], sources: Source[]) {
  return ids.map(id => {
    const found = sources.find(s => s.sourceId === id)
    requireValid(found, 'UNKNOWN_SOURCE', '引用了不存在的素材，请使用给定的 sourceId', true)
    return found
  })
}

// A conservative numerical check. Qualitative support and units still need human review.
export function checkNumbers(values: string[], sources: Source[]) {
  const tokens = (s: string) => s.normalize('NFKC').match(/[+-]?\d+(?:\.\d+)?%?/g) ?? []
  const allowed = new Set(sources.flatMap(s => tokens(s.text)))
  for (const value of values) {
    requireValid(tokens(value).every(token => allowed.has(token)), 'UNSUPPORTED_NUMBER',
      '页面出现来源中没有的数值，保留原始数字或标记待补充', true)
  }
}
export function reviewSlide(slide: Slide, sources: Source[], settings: Settings) {
  requireValid(slide.sourceIds.length||settings.citationPolicy==='optional','UNKNOWN_SOURCE','缺少素材引用')
  const refs = evidence(slide.sourceIds, sources)
  const values = [slide.title,slide.chapter??'']
  for (const b of slide.blocks) {
    requireValid(b.type === 'image' || settings.layouts.includes(b.type), 'UNSUPPORTED_LAYOUT', '当前项目不支持此组件', true)
    switch (b.type) {
      case 'image': break
      case 'flow': values.push(...b.steps.flatMap(s=>[s.title,s.body])); break
      case 'architecture': values.push(...b.layers.flatMap(s=>[s.title,s.body])); break
      case 'metrics': values.push(...b.items.flatMap(s=>[s.label,s.value])); break
      case 'code': values.push(b.snippet,b.explanation); break
      case 'formula': values.push(b.expression,b.explanation); break
      case 'text': values.push(b.body); break
      case 'list': values.push(...b.items); break
      case 'chart':
        requireValid(b.labels.length === b.values.length, 'INVALID_CHART', '类别和数值数量必须相等', true)
        values.push(b.metric,...b.labels,...b.values.map(n=>String(n)+b.unit))
        break
      case 'slide-cover': values.push(b.subtitle); break
      case 'slide-two-col': values.push(b.left, b.right); break
      case 'card-grid':
        requireValid(b.columns <= Math.min(settings.maxColumns, b.items.length),
          'INVALID_COLUMNS', '列数超出模板限制或卡片总数', true)
        values.push(...b.items.flatMap(item => [item.title, item.body]))
        break
      case 'table':
        requireValid(b.rows.every(r => r.length === b.headers.length), 'INVALID_TABLE', '表格各行列数必须与表头一致', true)
        values.push(...b.headers, ...b.rows.flat())
    }
  }
  if(refs.length) checkNumbers(values, refs)
}
export function reviewDeck(deck: Deck, settings: Settings) {
  checkSources(deck.sources)
  const slides = new Set<string>()
  const blocks = new Set<string>()
  for (const page of deck.slides) {
    requireValid(!slides.has(page.slideId), 'DUPLICATE_ID', '页面 ID 重复')
    slides.add(page.slideId)
    for (const block of page.blocks) {
      requireValid(!blocks.has(block.blockId), 'DUPLICATE_ID', '组件 ID 重复')
      blocks.add(block.blockId)
    }
    reviewSlide(page, deck.sources, settings)
  }
}

export type Box = { blockId: string, slideId: string, x: number, y: number, w: number, h: number }
export type RenderResult =
  | { ok: false, diagnostic: string, slideId?: string }
  | { ok: true, previewId: string, slides: Slide[], boxes: Box[], width: number, height: number }
export type Renderer = (deck: Deck, signal: AbortSignal) => Promise<RenderResult>

export function inspectRender(result: RenderResult, expected: Deck, original?: Box[], target?: string) {
  requireValid(result.ok, 'RENDER_ERROR', result.ok ? '' : result.diagnostic.slice(0, 400), true)
  requireValid(isDeepStrictEqual(result.slides, expected.slides), 'RENDER_MUTATION', '渲染后的内容或页序发生意外变化')
  const boxes = new Map(result.boxes.map(b => [b.blockId, b]))
  requireValid(boxes.size === result.boxes.length && boxes.size === expected.slides.flatMap(p => p.blocks).length,
    'INVALID_LAYOUT_MAP', '布局映射数量不匹配')
  for (const page of expected.slides) for (const block of page.blocks) {
    const box = boxes.get(block.blockId)
    requireValid(box?.slideId === page.slideId, 'INVALID_LAYOUT_MAP', '组件与页面不匹配')
    const { x, y, w, h } = box
    requireValid([x,y,w,h,result.width,result.height].every(Number.isFinite) && w > 0 && h > 0,
      'INVALID_LAYOUT_MAP', '组件位置或尺寸无效')
    if (x < 0 || y < 0 || x + w > result.width || y + h > result.height) {
      throw new PageIssue(page.slideId, 'OVERFLOW', '组件越界：' + block.blockId)
    }
    if (original && block.blockId !== target) {
      requireValid(isDeepStrictEqual(box, original.find(b => b.blockId === block.blockId)),
        'LAYOUT_DRIFT', '未选中的组件发生移动，请重新确认修改范围')
    }
  }
  // This contract contains only sibling content boxes, never parent or decorative layers.
  for (const page of expected.slides) {
    const siblings = result.boxes.filter(box => box.slideId === page.slideId)
    for (const [i,a] of siblings.entries()) for (const b of siblings.slice(i + 1)) {
      const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      if (dx > 0.5 && dy > 0.5) {
        throw new PageIssue(page.slideId, 'OVERLAP', '同页组件重叠：' + a.blockId + ' / ' + b.blockId)
      }
    }
  }
  return result
}

export function reviewDocument(doc:DocumentV1,deck:Deck){
  const settings=doc.settings
  reviewDeck(deck,settings)
  for(const [i,s] of doc.deck.slides.entries())for(const [j,b] of s.blocks.entries()){
    if(b.sourceIds){
      const page=deck.slides[i]!
      reviewSlide({...page,title:'',chapter:undefined,blocks:[page.blocks[j]!],sourceIds:b.sourceIds},deck.sources,settings)
    }
  }
}
