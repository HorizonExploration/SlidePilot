import {z} from 'zod'
import {id,opsSchema,generateSchema} from './base.ts'
import {themeId,documentSchema} from './document.ts'

const [columns,emphasis,text]=opsSchema.shape.ops.element.options
export const operationSchema=z.discriminatedUnion('op',[columns,emphasis,text.omit({itemIndex:true}).extend({itemId:id.optional()})])
export const opName=z.enum(['setColumns','setText','setEmphasis'])
export function capabilities(type:string):z.infer<typeof opName>[] {
  switch(type){
    case 'card-grid':return ['setColumns','setText','setEmphasis']
    case 'slide-two-col':case 'text':return ['setText','setEmphasis']
    case 'slide-cover':return ['setText']
    case 'chart':case 'list':return ['setEmphasis']
    default:return []
  }
}
const base=z.strictObject({schema:z.literal('slidepilot.task/1'),projectId:id,requestId:id,
  baseRevision:z.int().nonnegative(),origin:z.strictObject({client:z.enum(['desktop','web','mobile','cli']),deviceId:id.optional()})})
const instruction=generateSchema.shape.instruction
export const taskSchema=z.discriminatedUnion('mode',[
  base.extend({mode:z.literal('edit'),target:z.strictObject({slideId:id,blockId:id,itemId:id.optional()}),
    selection:z.strictObject({renderId:id,method:z.enum(['click','rectangle','lasso'])}).optional(),
    intent:z.discriminatedUnion('kind',[
      z.strictObject({kind:z.literal('instruction'),text:instruction}),
      z.strictObject({kind:z.literal('operations'),ops:z.array(operationSchema).min(1).max(8)})]),
    constraints:z.strictObject({preserveText:z.boolean().optional(),preserveNumbers:z.boolean().optional(),
      preserveOtherBlocks:z.literal(true).optional()}).optional()}),
  base.extend({mode:z.literal('generate'),instruction,pageCount:generateSchema.shape.pageCount,outline:generateSchema.shape.outline}),
  base.extend({mode:z.literal('rewriteSlide'),slideId:id,instruction,layout:generateSchema.shape.outline.unwrap().shape.pages.element.shape.layout}),
  base.extend({mode:z.literal('changeTheme'),themeId}),
  base.extend({mode:z.literal('restore'),targetRevision:z.int().nonnegative()})
])
export type Task=z.infer<typeof taskSchema>
export const confirmSchema=base.pick({requestId:true,baseRevision:true}).extend({draftId:id,renderId:id})
export const stateSchema=z.enum(['queued','validating','planning','generating','editing','applying','rendering',
  'reviewing','repairing','needs_clarification','awaiting_confirmation','committing','completed','failed','cancelled','expired','conflicted'])
export const eventSchema=z.strictObject({schema:z.literal('slidepilot.event/1'),projectId:id,requestId:id,
  seq:z.int().positive(),state:stateSchema,elapsedMs:z.int().nonnegative(),timestamp:z.iso.datetime({offset:true}),
  detail:z.record(z.string(),z.unknown()).optional()})
export type TaskEvent=z.infer<typeof eventSchema>

export const changeSchema=z.strictObject({
  kind:z.enum(['field','blockRemoved','blockAdded','slideRemoved','slideAdded','themeChanged','restored']),
  slideId:id.optional(),blockId:id.optional(),itemId:id.optional(),field:id.optional(),
  before:z.union([z.string(),z.boolean(),z.number()]).optional(),
  after:z.union([z.string(),z.boolean(),z.number()]).optional()
})
export const draftSchema=z.strictObject({
  draftId:id,projectId:id,requestId:id,baseRevision:z.int().nonnegative(),renderId:id,
  createdAt:z.iso.datetime({offset:true}),expiresAt:z.iso.datetime({offset:true}),
  mode:z.enum(['edit','generate','rewriteSlide','changeTheme','restore']),
  checks:z.strictObject({structural:z.literal('passed'),semantic:z.literal('passed'),layout:z.literal('passed'),
    visual:z.enum(['skipped','passed','warning'])}),
  candidate:documentSchema,changes:z.array(changeSchema).min(1),ops:z.array(operationSchema).max(8)
}).refine(d=>d.candidate.projectId===d.projectId&&d.candidate.revision===d.baseRevision,'草稿来源不一致')
export type DraftV1=z.infer<typeof draftSchema>
