import {z} from 'zod'
import {id,blockSchema,requireValid} from './base.ts'
import {pageSize} from './document.ts'
import {opName} from './task.ts'

const rect=z.strictObject({x:z.number().nonnegative(),y:z.number().nonnegative(),w:z.number().positive(),h:z.number().positive()})
  .refine(b=>b.x+b.w<=960.001&&b.y+b.h<=540.001,'组件越界')
const span=z.strictObject({file:z.literal('slides.typ'),startLine:z.int().positive(),endLine:z.int().positive()})
  .refine(s=>s.endLine>=s.startLine)
const anchor=z.strictObject({blockId:id,type:z.enum(blockSchema.options.map(s=>s.shape.type.value)),parentId:id.optional(),
  bbox:rect,hitRegions:z.array(rect).min(1),selectable:z.boolean(),supportedOps:z.array(opName),sourceSpans:z.array(span).min(1)})
const element=z.strictObject({elementId:id,ownerBlockId:id.optional(),itemId:id.optional(),bbox:rect,
  role:z.enum(['content','title','caption','decoration','footer']),kind:z.enum(['text','chart','table','image','shape']),
  selectable:z.boolean(),sourceSpans:z.array(span)})
export const diagnosticSchema=z.strictObject({code:id,severity:z.enum(['blocking','warning','info']),
  stage:z.enum(['structure','layout','compile','visual','export']),message:z.string(),repairable:z.boolean(),
  slideId:id.optional(),blockId:id.optional(),elementId:id.optional(),evidence:z.record(z.string(),z.unknown()).optional()})
export const documentRef=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('revision'),revision:z.int().nonnegative()}),
  z.strictObject({kind:z.literal('draft'),draftId:id,baseRevision:z.int().nonnegative()})])
const page=z.strictObject({slideId:id,pageNumber:z.int().positive(),anchors:z.array(anchor),elements:z.array(element),
  diagnostics:z.array(diagnosticSchema),preview:z.strictObject({assetId:id,format:z.enum(['png','svg']),
    widthPx:z.int().positive(),heightPx:z.int().positive(),contentHash:z.string().regex(/^sha256:[a-f0-9]{64}$/)})})
export const layoutSchema=z.strictObject({schema:z.literal('slidepilot.layout/1'),projectId:id,renderId:id,
  documentRef,pageSize,renderer:z.strictObject({engine:z.literal('typst'),engineVersion:id,layoutVersion:id,fontSetId:id}),
  pages:z.array(page)}).superRefine(({pages},ctx)=>{
  const seen=new Set<string>()
  const slides=new Set<string>()
  for(const [i,p] of pages.entries()){
    if(p.pageNumber!==i+1||slides.has(p.slideId)) ctx.addIssue({code:'custom',message:'页面身份不一致'})
    slides.add(p.slideId)
    const ids=new Set(p.elements.map(e=>e.elementId))
    if(ids.size!==p.elements.length)ctx.addIssue({code:'custom',message:'重复元素 ID'})
    for(const a of p.anchors){
      const b=a.bbox
      if(a.hitRegions.some(r=>r.x<b.x-.01||r.y<b.y-.01||r.x+r.w>b.x+b.w+.01||r.y+r.h>b.y+b.h+.01))
        ctx.addIssue({code:'custom',message:'命中区域越界'})
      if(!a.parentId&&p.anchors.some(v=>!v.parentId&&v!==a&&
        Math.min(b.x+b.w,v.bbox.x+v.bbox.w)-Math.max(b.x,v.bbox.x)>.5&&
        Math.min(b.y+b.h,v.bbox.y+v.bbox.h)-Math.max(b.y,v.bbox.y)>.5))
        ctx.addIssue({code:'custom',message:'同级组件重叠'})
      if(seen.has(a.blockId)) ctx.addIssue({code:'custom',message:'重复锚点'})
      seen.add(a.blockId)
    }
    for(const e of p.elements) if((e.selectable||e.ownerBlockId)&&!p.anchors.some(a=>a.blockId===e.ownerBlockId))
      ctx.addIssue({code:'custom',message:'元素归属无效'})
  }
})
export type LayoutMap=z.infer<typeof layoutSchema>
export type Point={x:number,y:number}
export type Rect=z.infer<typeof rect>
export function pagePoint(p:Point,view:Rect):Point {
  requireValid(view.w>0&&view.h>0,'INVALID_VIEW','无效显示区域')
  return {x:(p.x-view.x)*960/view.w,y:(p.y-view.y)*540/view.h}
}
// Clip a simple polygon against the four half planes of a content rectangle.
function intersection(poly:Point[],b:Rect){
  for(const axis of ['x','y'] as const) for(const sign of [1,-1]){
    const edge=b[axis]+(sign===1?0:axis==='x'?b.w:b.h)
    const out:Point[]=[]
    for(const [i,q] of poly.entries()){
      const p=poly.at(i-1)!
      const inside=(v:Point)=>sign*(v[axis]-edge)>=0
      if(inside(p)!==inside(q)){
        const t=(edge-p[axis])/(q[axis]-p[axis])
        out.push({x:p.x+t*(q.x-p.x),y:p.y+t*(q.y-p.y)})
      }
      if(inside(q)) out.push(q)
    }
    poly=out
  }
  return Math.abs(poly.reduce((sum,q,i)=>sum+poly.at(i-1)!.x*q.y-q.x*poly.at(i-1)!.y,0))/2
}
export const selectionSchema=z.strictObject({
  schema:z.literal('slidepilot.selection/1'),projectId:id,revision:z.int().nonnegative(),renderId:id,slideId:id,
  method:z.enum(['click','rectangle','lasso']),selectedBlockId:id.optional(),itemId:id.optional(),
  candidates:z.array(z.strictObject({blockId:id,itemId:id.optional(),coverage:z.number().min(0).max(1)}))
})
export function select(map:LayoutMap,slideId:string,shape:Point|Rect|Point[]){
  const p=map.pages.find(v=>v.slideId===slideId)
  requireValid(p&&map.documentRef.kind==='revision','INVALID_SELECTION','请选择正式版本中的页面')
  const method=Array.isArray(shape)?'lasso':'w' in shape?'rectangle':'click'
  const poly=Array.isArray(shape)?shape:'w' in shape?[{x:shape.x,y:shape.y},{x:shape.x+shape.w,y:shape.y},
    {x:shape.x+shape.w,y:shape.y+shape.h},{x:shape.x,y:shape.y+shape.h}]:null
  const contains=(b:Rect)=>!Array.isArray(shape)&&shape.x>=b.x&&shape.x<b.x+b.w&&shape.y>=b.y&&shape.y<b.y+b.h
  const candidates=p.anchors.filter(a=>a.selectable).map(a=>{
    const regions=a.hitRegions
    const coverage=poly?regions.reduce((n,b)=>n+intersection(poly,b),0)/regions.reduce((n,b)=>n+b.w*b.h,0):Number(regions.some(contains))
    const itemId=!poly?p.elements.find(e=>e.ownerBlockId===a.blockId&&contains(e.bbox))?.itemId:undefined
    return {blockId:a.blockId,coverage:Math.min(1,coverage),itemId}
  }).filter(c=>c.coverage>=.3).sort((a,b)=>b.coverage-a.coverage)
  const winner=candidates.length===1&&candidates[0]!.coverage>=.6?candidates[0]:undefined
  return selectionSchema.parse({schema:'slidepilot.selection/1',projectId:map.projectId,revision:map.documentRef.revision,
    renderId:map.renderId,slideId,method,candidates,selectedBlockId:winner?.blockId,itemId:winner?.itemId})
}
