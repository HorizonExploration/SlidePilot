import { AgentError, opsSchema, requireValid, type Block, type Change, type Deck,
  type Edit, type Operation, type Settings } from './protocol.ts'
import type { Ask } from './model.ts'
import { reviewSlide } from './reviewer.ts'
import { z } from 'zod'

const proposalSchema = opsSchema.extend({ ops: z.array(opsSchema.shape.ops.element).max(8) })
const counts: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3 }

// Restrict the model's decoding space. Always validate the result again in code.
function proposalFor(block: Block, allowed: Set<string>, maxColumns: number) {
  const [columns, emphasis, text] = opsSchema.shape.ops.element.options
  const blockId = z.literal(block.blockId)
  const choices: z.ZodType[] = []
  if (allowed.has('setColumns') && block.type === 'card-grid') {
    choices.push(columns.extend({ blockId, columns: z.int().min(1).max(Math.min(maxColumns, block.items.length)) }))
  }
  if (allowed.has('setEmphasis')) choices.push(emphasis.extend({ blockId }))
  if (allowed.has('setText') && block.type === 'text') {
    choices.push(text.omit({itemIndex: true}).extend({ blockId, field: z.literal('body') }))
  } else if (allowed.has('setText') && ['slide-cover','slide-two-col','card-grid'].includes(block.type)) {
    if (block.type === 'card-grid') {
      choices.push(text.extend({ blockId, field: z.enum(['title','body']), itemIndex: z.int().min(0).max(block.items.length - 1) }))
    } else {
      choices.push(text.omit({itemIndex: true}).extend({ blockId,
        field: block.type === 'slide-cover' ? z.literal('subtitle') : z.enum(['left','right']) }))
    }
  }
  requireValid(choices.length, 'WRONG_COMPONENT', '选区不支持允许的操作')
  return z.strictObject({ ops: z.array(choices.length === 1 ? choices[0]! : z.union(choices)).max(8) })
}

export function selectBlock(deck: Deck, request: Edit) {
  const slide = deck.slides.find(p => p.slideId === request.slideId)
  const block = slide?.blocks.find(b => b.blockId === request.targetIds[0])
  requireValid(request.targetIds.length === 1 && slide && block, 'NEEDS_SELECTION', '请在当前页选定一个组件')
  return { slide, block }
}

export function preservesText(instruction:string) {
  return /(原文|文字|内容|数据|文本).{0,8}(不变|别动|不要改|保留|不改)|保持原文|只改(布局|排版|样式)/u.test(instruction)
}

function permission(request: Edit) {
  const allowed = new Set(request.allowedOps ?? ['setColumns', 'setEmphasis'])
  if (preservesText(request.instruction)) {
    allowed.delete('setText')
  }
  return allowed
}

// Only bypass inference for a complete, unambiguous command.
function literal(instruction: string, blockId: string): Operation[] | undefined {
  const match = /^(?:请)?(?:把这三张卡片|把卡片|将卡片|卡片|把右侧卡片|把右边的三张卡片)?(?:改成|改为|调整为|设为)([一二两三123])列(?:[，, ]*(?:原文和数据别动|其他内容不要动|原文和数据不变))?[。！]?$/u.exec(instruction.trim())
  if (match) return [{ op: 'setColumns', blockId, columns: counts[match[1]!] ?? Number(match[1]) }]
  if (/^(加粗|取消加粗|突出显示)$/.test(instruction.trim())) {
    return [{ op: 'setEmphasis', blockId, emphasis: instruction.trim() !== '取消加粗' }]
  }
}

function update(block: Block, op: Operation): Change {
  const blockId = block.blockId
  switch (op.op) {
    case 'setColumns': {
      requireValid(block.type === 'card-grid', 'WRONG_COMPONENT', '只有卡片组支持调整列数')
      const before = block.columns
      block.columns = op.columns
      return { blockId, field: 'columns', before, after: op.columns }
    }
    case 'setEmphasis': {
      const before = block.emphasis
      block.emphasis = op.emphasis
      return { blockId, field: 'emphasis', before, after: op.emphasis }
    }
    case 'setText': {
      const { field, text, itemIndex } = op
      let before: string
      let path: string = field
      if (block.type === 'card-grid' && itemIndex !== undefined && (field === 'title' || field === 'body')) {
        const item = block.items[itemIndex]
        requireValid(item, 'INVALID_INDEX', '卡片索引不存在')
        before = item[field]
        item[field] = text
        path = 'items.' + itemIndex + '.' + field
      } else if (itemIndex === undefined && block.type === 'slide-two-col' && (field === 'left' || field === 'right')) {
        before = block[field]
        block[field] = text
      } else if (itemIndex === undefined && block.type === 'slide-cover' && field === 'subtitle') {
        before = block.subtitle
        block.subtitle = text
      } else if (itemIndex === undefined && block.type === 'text' && field === 'body') {
        before = block.body
        block.body = text
      } else throw new AgentError('WRONG_COMPONENT', '目标字段不可编辑')
      return { blockId, field: path, before, after: text }
    }
  }
}

export async function edit(base: Deck, request: Edit, settings: Settings, ask: Ask, feedback?: string) {
  const deck = structuredClone(base)
  const { slide, block } = selectBlock(deck, request)
  const allowed = permission(request)
  const direct = request.ops ?? literal(request.instruction, block.blockId)
  const ops = direct ?? (await ask('edit',
    '将用户要求转换为最少的操作。blockId 必须原样使用。只选 allowedOps，禁止顺便改写内容。' +
    (allowed.has('setText') ? 'setText 修改卡片需指定从零起算的 itemIndex，其他组件不传 itemIndex。' : '') +
    '无法执行时返回空 ops。',
    { instruction: request.instruction, block: block.type === 'image' ? {...block, data: undefined} : block,
      slideTitle: slide.title, maxColumns: settings.maxColumns,
      allowedOps: [...allowed], feedback }, proposalSchema, proposalFor(block, allowed, settings.maxColumns))).ops
  requireValid(ops.length, 'NEEDS_CLARIFICATION', '请明确目标和操作，或检查允许的操作范围')
  const changes: Change[] = []
  for (const op of ops) {
    requireValid(op.blockId === block.blockId && allowed.has(op.op), 'OUT_OF_SCOPE', '修改超出授权范围')
    const change = update(block, op)
    requireValid(!changes.some(c => c.field === change.field), 'DUPLICATE_OP', '同一字段只能修改一次')
    changes.push(change)
  }
  requireValid(changes.some(c => c.before !== c.after), 'NO_CHANGE', '目标已经是该状态')
  reviewSlide(slide, deck.sources, settings)
  return { deck, changes, ops, direct: !!direct }
}
