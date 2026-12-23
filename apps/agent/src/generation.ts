import { guidance, type MemoryManager } from './memory/manager.ts'
import type { Theme } from './design.ts'
import { z } from 'zod'
import { content, outlineSchema, parse, requireValid, slideSchema,
  type Generate, type Outline, type PagePlan, type Settings, type Slide } from './protocol.ts'
import { checkNumbers, checkSources, evidence, reviewSlide } from './reviewer.ts'
import type { Ask } from './model.ts'

export type DesignContext={memory:MemoryManager,theme:Theme}

// Citation URLs and retrieval dates are metadata, not numeric evidence.
export const modelSources = (sources: Generate['sources']) =>
  sources.map(s=>s.url ? {sourceId:s.sourceId,text:s.text} : s)

export function planningPages(sources:Generate['sources'],settings:Settings){
  return z.array(outlineSchema.shape.pages.element.extend({
    layout: z.enum(settings.layouts),
    sourceIds: z.array(z.enum(sources.map(s => s.sourceId))).min(1).max(10)
  }))
}

export const planningPrompt =
    '标题不超过二十字，不加页码。goal 用一句话说明本页要点，控制在五十字以内。' +
    '每页引用相关素材的 sourceId，只使用来源中明确给出的数值，禁止自行计算或使用阿拉伯数字编号。多页时首页必须为 slide-cover，其他页不得使用封面。' +
    '标题用简洁中文表达具体观点，不写页码或版式名。用 chart 比较有同一单位的非负数据，table 列多项明细，' +
    '若版式可选，用 flow 展开有先后次序的流程，用 architecture 表示系统各层，用 metrics 突出一至三项原始指标，用 code 或 formula 展示原始代码或公式。每页 chapter 填简短的章节名称，同章连续，全稿约三至五章，封面省略。list 列并列观点，text 表达单个结论。每页选择最合适的版式，避免重复。遵守 preferences 中的汇报风格。'

export async function plan(request: Generate, settings: Settings, ask: Ask, feedback?: string,
  revision?: {previous: Outline, change: string}, context?:DesignContext) {
  checkSources(request.sources)
  const { instruction, sources, pageCount } = request
  const schema = z.strictObject({ pages: planningPages(sources,settings).length(pageCount) })
  const outline = request.outline ?? await ask('plan',
    '给出恰好 ' + pageCount + ' 页中文演示大纲。' + planningPrompt + guidance +
    (revision ? '基于 previous 按 change 修改，保留未涉及的页与顺序。以 change 和本次 pageCount 为准。' : ''),
    { instruction, pageCount, designMemory:context?.memory.planning(context.theme,instruction), sources:modelSources(sources), preferences: settings.preferences, feedback, ...revision }, schema)
  validateOutline(outline,sources,settings,pageCount)
  return outline
}

export function validateOutline(outline:Outline,sources:Generate['sources'],settings:Settings,pageCount:number){
  requireValid(outline.pages.length === pageCount, 'PAGE_COUNT', '大纲页数与请求不符', true)
  if (pageCount>1 && settings.layouts.includes('slide-cover')) {
    requireValid(outline.pages.every((p,i)=>(p.layout==='slide-cover')===(i===0)),
      'COVER','多页文稿只允许第一页使用 slide-cover，且首页必须为封面',true)
  }
  for (const page of outline.pages) {
    requireValid(settings.layouts.includes(page.layout), 'UNSUPPORTED_LAYOUT', '版式不可用', true)
    checkNumbers([page.title, page.goal, page.chapter??''], evidence(page.sourceIds, sources))
  }
}

const directions = {
  'slide-cover': '写一句封面副标题。',
  'slide-two-col': '左右两栏各给出一个相互关联的要点，填写 left 和 right。',
  'card-grid': '提炼多张结论卡片，每项含简短标题和正文。列数不大于卡片总数和 maxColumns。',
  flow:'按执行顺序给出二至五个 steps。每步 title 不超过八字，body 不超过三十字。',
  architecture:'按系统从上到下的层次给出二至五个 layers，每层 title 不超过十字，body 说明职责与输入输出。',
  metrics:'items 取一至三个原始指标，label 描述指标，value 保留原值与单位，takeaway 简述适用条件。不做换算。',
  code:'snippet 只摘录来源中已有代码，控制在八行内。explanation 解释关键步骤。',
  formula:'expression 用单行可读的纯文本数学表达式，不用 LaTeX。explanation 说明符号与条件。',
  table: '提取紧凑表格，最多五列、六行，单元格为字符串。每行列数与表头一致。takeaway 写一句解读。',
  text: 'body 用一到两句话表达本页核心结论，不超过九十字。',
  list: 'items 写二至四条观点，每条不超过四十字，无需序号。',
  chart: '仅返回平铺的字段 kind、metric、unit、labels、values、takeaway。kind 只能是英文小写字符串 "bar"（柱状图）或 "line"（折线图），禁止写 column 或 chart。labels 与非负数值 values 等长并按来源顺序，标签少于八个字。' +
    'metric 写指标名，unit 写单位，百分数用百分值与 %。takeaway 写一句说明变化含义的解读。'
}
export async function generatePage(request: Generate, page: PagePlan, index: number, settings: Settings,
  ask: Ask, feedback?: string, revision?: {previous: Slide, change: string}, context?:DesignContext): Promise<Slide> {
  const sources = evidence(page.sourceIds, request.sources)
  const hints=await context?.memory.page(context.theme,page,revision?.change??request.instruction,settings.localOnly,index)
  const layout = page.layout
  const schema: z.ZodType<object> = content[layout]
  const fields: Record<string, unknown> = { ...await ask('generate',
    '按本页大纲生成内容。只依据 sources 中的事实，保留数字与单位，无依据的内容省略。数值必须与来源逐字相同，禁止自行计算、添加编号、页码和引用标记。仅返回字段对象，不要加 type、slideId、blockId 或其他包装。' +
    (revision?'以 modification 和当前版式为准，原始 instruction 仅作背景。':'') + directions[layout]+guidance,
    { instruction: request.instruction, designMemory:hints?.designMemory, page, sources:modelSources(sources), maxColumns: settings.maxColumns, preferences: settings.preferences, feedback,
      ...(revision && {previous: revision.previous.blocks.map(b=>b.type==='image'?{type:b.type,alt:b.alt}:b),
        modification: '在已有页面基础上按以下要求改写，保留无关事实。'+revision.change}) },
    schema) }
  const slideId = 's' + (index + 1)
  const { takeaway, ...body } = fields
  const slide = parse(slideSchema, { slideId, ...(page.chapter && {chapter:page.chapter}), title: page.title, sourceIds: page.sourceIds,
    blocks: [{ ...body, type: layout, blockId: slideId + '-b1', emphasis: false },
      ...(takeaway && settings.layouts.includes('text') ? [{ type: 'text', body: takeaway, blockId: slideId + '-b2', emphasis: false }] : [])] }, true)
  reviewSlide(slide, request.sources, settings)
  hints?.pin(slide)
  return slide
}
