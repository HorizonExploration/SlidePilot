import { z } from 'zod'

export const id = z.string().regex(/^[a-zA-Z0-9_:-][a-zA-Z0-9_.:-]{0,95}$/)
const text = z.string().min(1).max(2000).regex(/\S/)
const title = z.string().min(1).max(120).regex(/\S/)
const columns = z.int().min(1).max(3)
const revision = z.int().nonnegative()
const layout = z.enum(['slide-cover', 'slide-two-col', 'card-grid', 'table','text','list','chart','flow','architecture','metrics','code','formula'])
const refs = z.array(id).min(1).max(10)
const source = z.strictObject({ sourceId: id, text: z.string().trim().min(1).max(8000),
  page: z.int().positive().optional(), timestamp: z.string().max(50).optional(),
  title: title.optional(), url: z.url({protocol:/^https$/}).max(1024).optional() })

export const maxGeneratedPages = 32

const chapter=z.string().trim().min(1).max(12).optional()
export const outlineSchema = z.strictObject({
  pages: z.array(z.strictObject({ title, goal: text, layout, sourceIds: refs, chapter })).min(1).max(maxGeneratedPages)
})

// The model only supplies content. Identity, provenance and component types belong to the host.
export const content = {
  'slide-cover': z.strictObject({ subtitle: text }),
  'slide-two-col': z.strictObject({ left: text, right: text }),
  'card-grid': z.strictObject({ columns, items: z.array(z.strictObject({ title, body: text })).min(1).max(9) }),
  flow: z.strictObject({steps:z.array(z.strictObject({title,body:text})).min(2).max(5)}),
  architecture: z.strictObject({layers:z.array(z.strictObject({title,body:text})).min(2).max(5)}),
  metrics: z.strictObject({items:z.array(z.strictObject({label:title,value:title})).min(1).max(3), takeaway:text.optional()}),
  code: z.strictObject({snippet:text,explanation:text}),
  formula: z.strictObject({expression:text,explanation:text}),
  table: z.strictObject({ headers: z.array(title).min(1).max(8), rows: z.array(z.array(text).min(1).max(8)).min(1).max(20),
    takeaway: text.optional() }),
  text: z.strictObject({ body: text }),
  list: z.strictObject({ items: z.array(text).min(1).max(7) }),
  chart: z.strictObject({ kind: z.enum(['bar','line']), metric: title, unit: z.string().max(15),
    labels: z.array(title).min(2).max(10), values: z.array(z.number().min(0).max(1e12)).min(2).max(10),
    takeaway: text.optional() })
}
const common = { blockId: id, emphasis: z.boolean() }
export const blockSchema = z.discriminatedUnion('type', [
  content['slide-cover'].extend({ ...common, type: z.literal('slide-cover') }),
  content['slide-two-col'].extend({ ...common, type: z.literal('slide-two-col') }),
  content['card-grid'].extend({ ...common, type: z.literal('card-grid') }),
  content.flow.extend({ ...common, type: z.literal('flow') }),
  content.architecture.extend({ ...common, type: z.literal('architecture') }),
  content.metrics.extend({ ...common, type: z.literal('metrics') }),
  content.code.extend({ ...common, type: z.literal('code') }),
  content.formula.extend({ ...common, type: z.literal('formula') }),
  content.table.extend({ ...common, type: z.literal('table') }),
  content.text.extend({ ...common, type: z.literal('text') }),
  content.list.extend({ ...common, type: z.literal('list') }),
  content.chart.extend({ ...common, type: z.literal('chart') }),
  z.strictObject({ ...common, type: z.literal('image'), alt: title,
    data: z.string().max(14000000).regex(/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/) })
])
export const slideSchema = z.strictObject({
  designHint:z.strictObject({theme:z.enum(['academic','technology','minimal','defense']),
    arrange:z.enum(['above','below','beside']).optional(),caseId:id,reason:z.string().max(160),variant:z.union([z.literal(0),z.literal(1)]).optional()}).optional(),
  slideId: id, title, chapter, notes: text.optional(), sourceIds: z.array(id).max(10), blocks: z.array(blockSchema).min(1).max(12)
})
export const deckSchema = z.strictObject({
  slides: z.array(slideSchema).max(64),
  sources: z.array(source).max(64)
})

export const opsSchema = z.strictObject({
  ops: z.array(z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('setColumns'), blockId: id, columns }),
    z.strictObject({ op: z.literal('setEmphasis'), blockId: id, emphasis: z.boolean() }),
    z.strictObject({ op: z.literal('setText'), blockId: id,
      field: z.enum(['subtitle', 'left', 'right', 'title', 'body']), itemIndex: z.int().min(0).max(8).optional(), text })
  ])).min(1).max(8)
})
const base = { requestId: id, projectId: id, baseRevision: revision, instruction: text }
export const generateSchema = z.strictObject({
  ...base, mode: z.literal('generate'), pageCount: z.int().min(1).max(maxGeneratedPages),
  sources: z.array(source).min(1).max(64), outline: outlineSchema.optional()
})
export const editSchema = z.strictObject({
  ...base, mode: z.literal('edit'), slideId: id, targetIds: z.array(id).max(12),
  // Host permission, independent of the model's interpretation of free text.
  allowedOps: z.array(z.enum(['setColumns','setEmphasis','setText'])).min(1).optional(),
  ops: opsSchema.shape.ops.optional()
})
export const requestSchema = z.discriminatedUnion('mode', [generateSchema, editSchema])
export const settingsSchema = z.strictObject({
  citationPolicy: z.enum(['optional','required']).optional(),
  layouts: z.array(layout).min(1).default(layout.options),
  maxColumns: columns.default(3),
  preferences: z.string().max(500).default(''),
  localOnly: z.boolean().default(false)
})
export const snapshotSchema = z.strictObject({ projectId: id, revision, deck: deckSchema,
  settings: settingsSchema.prefault({}) })

export type Outline = z.infer<typeof outlineSchema>
export type PagePlan = Outline['pages'][number]
export type Deck = z.infer<typeof deckSchema>
export type Slide = z.infer<typeof slideSchema>
export type Block = Slide['blocks'][number]
export type Source = Deck['sources'][number]
export type Operation = z.infer<typeof opsSchema>['ops'][number]
export type Request = z.infer<typeof requestSchema>
export type Generate = z.infer<typeof generateSchema>
export type Edit = z.infer<typeof editSchema>
export type Snapshot = z.infer<typeof snapshotSchema>
export type Project = z.input<typeof snapshotSchema>
export type Settings = Snapshot['settings']
export type Change = { blockId: string, field: string, before: unknown, after: unknown }

export class AgentError extends Error {
  readonly code: string
  readonly repairable: boolean
  constructor(code: string, message: string, repairable = false) {
    super(message)
    this.code = code
    this.repairable = repairable
  }
}

export function requireValid(ok: unknown, code: string, message: string, repairable = false): asserts ok {
  if (!ok) throw new AgentError(code, message, repairable)
}
export function parse<T>(schema: z.ZodType<T>, input: unknown, modelOutput = false): T {
  const result = schema.safeParse(input)
  if (!result.success) {
    // Do not echo user materials or untrusted model output into progress events.
    const issue = result.error.issues[0]!
    throw new AgentError(modelOutput ? 'INVALID_OUTPUT' : 'INVALID_INPUT',
      (issue.path.join('.') || 'root') + ': ' + issue.code, modelOutput)
  }
  return result.data
}
