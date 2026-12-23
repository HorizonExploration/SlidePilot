import {z} from 'zod'
import {id} from './base.ts'

const digest=z.string().regex(/^sha256:[0-9a-f]{64}$/)
const location=z.strictObject({slideId:id,blockId:id.optional(),itemId:id.optional(),field:z.string().min(1)})
export const bindingSchema=location.extend({
  sourceId:id,sourceHash:digest,start:z.int().nonnegative(),end:z.int().positive(),
  literal:z.string().min(1),metric:z.string(),value:z.string(),unit:z.string(),group:z.string()
}).refine(b=>b.end-b.start===b.literal.length,'来源区间长度错误')
export const reviewSchema=z.strictObject({
  schema:z.literal('slidepilot.review/1'),rules:z.literal('experiment-1'),
  projectId:id,requestId:id,draftId:id,baseRevision:z.int().nonnegative(),candidateHash:digest,
  status:z.enum(['verified','not_applicable','conflict','needs_review']),
  bindings:z.array(bindingSchema),
  issues:z.array(location.extend({kind:z.enum(['conflict','needs_review']),reason:z.string().min(1)}))
})
export type FactBinding=z.infer<typeof bindingSchema>
export type ReviewReport=z.infer<typeof reviewSchema>
