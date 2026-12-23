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
function lasso(points:Point[]){
  requireValid(points.length<=2048&&points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)),
    'INVALID_SELECTION','无效套索坐标')
  const same=(a:Point,b:Point)=>a.x===b.x&&a.y===b.y
  const poly=points.filter((v,i)=>!i||!same(points[i-1]!,v))
  if(poly.length&&same(poly[0]!,poly.at(-1)!))poly.pop()
  const cross=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)
  const apart=(a:number,b:number,c:number,d:number)=>Math.max(a,b)<Math.min(c,d)||Math.max(c,d)<Math.min(a,b)
  requireValid(poly.length>=3&&poly.some(p=>cross(poly[0]!,poly[1]!,p)!==0),'INVALID_SELECTION','请圈出有效区域')
  for(let i=0;i<poly.length;i++)for(let j=i+2;j<poly.length;j++){
    if(!i&&j===poly.length-1)continue
    const a=poly[i]!,b=poly[i+1]!,c=poly[j]!,d=poly[(j+1)%poly.length]!
    if(apart(a.x,b.x,c.x,d.x)||apart(a.y,b.y,c.y,d.y))continue
    requireValid(cross(a,b,c)*cross(a,b,d)>0||cross(c,d,a)*cross(c,d,b)>0,
      'INVALID_SELECTION','套索自交，请重新圈选')
  }
  return poly
}

// Integrate disjoint strips of the rectangle union. Overlapping glyph boxes count once.
function coverage(poly:Point[],boxes:Rect[]){
  const xs=[...new Set(boxes.flatMap(b=>[b.x,b.x+b.w]))].sort((a,b)=>a-b)
  let area=0,covered=0
  for(let i=1;i<xs.length;i++){
    const x=xs[i-1]!,w=xs[i]!-x
    let bottom=-Infinity
    for(const b of boxes.filter(r=>r.x<=x&&r.x+r.w>x).sort((a,b)=>a.y-b.y)){
      const y=Math.max(b.y,bottom)
      bottom=Math.max(bottom,b.y+b.h)
      if(bottom<=y)continue
      area+=w*(bottom-y)
      covered+=intersection(poly,{x,y,w,h:bottom-y})
    }
  }
  return area?Math.min(1,covered/area):0
}

export function select(map:LayoutMap,slideId:string,shape:Point|Rect|Point[]){
  const p=map.pages.find(v=>v.slideId===slideId)
  requireValid(p&&map.documentRef.kind==='revision','INVALID_SELECTION','请选择正式版本中的页面')
  const method=Array.isArray(shape)?'lasso':'w' in shape?'rectangle':'click'
  if(!Array.isArray(shape))requireValid(Number.isFinite(shape.x)&&Number.isFinite(shape.y)&&
    (!('w' in shape)||(shape.w>0&&shape.h>0&&Number.isFinite(shape.w+shape.h))),'INVALID_SELECTION','无效选区')
  const poly=Array.isArray(shape)?lasso(shape):'w' in shape?[{x:shape.x,y:shape.y},{x:shape.x+shape.w,y:shape.y},
    {x:shape.x+shape.w,y:shape.y+shape.h},{x:shape.x,y:shape.y+shape.h}]:null
  const contains=(b:Rect)=>!Array.isArray(shape)&&shape.x>=b.x&&shape.x<b.x+b.w&&shape.y>=b.y&&shape.y<b.y+b.h
  const score=(regions:Rect[])=>poly?coverage(poly,regions):Number(regions.some(contains))
  const candidates:z.infer<typeof selectionSchema>['candidates']=[]
  for(const a of p.anchors){
    if(!a.selectable)continue
    const {blockId}=a
    if(a.type!=='card-grid'){
      const group=score(a.hitRegions)
      if(group>=.3)candidates.push({blockId,coverage:group})
      continue
    }
    const items=new Map<string,Rect[]>()
    const titles=new Map<string,Rect[]>()
    for(const e of p.elements){
      if(e.ownerBlockId!==blockId||!e.selectable||!e.itemId||e.role==='decoration')continue
      if(!items.has(e.itemId))items.set(e.itemId,[])
      items.get(e.itemId)!.push(e.bbox)
      if(e.role==='title'){
        if(!titles.has(e.itemId))titles.set(e.itemId,[])
        titles.get(e.itemId)!.push(e.bbox)
      }
    }
    // A title alone may select its card, but never the entire group.
    const cards=Array.from(items,([itemId,boxes])=>({itemId,boxes,ratio:score(boxes)}))
    const group=score(cards.flatMap(c=>c.boxes))
    if(poly&&cards.length&&group>=.6&&cards.every(c=>c.ratio>=.6)){
      candidates.push({blockId,coverage:group})
      if(cards.length>1)continue
    }
    for(const {itemId,boxes,ratio} of cards){
      const labels=titles.get(itemId)
      // Legacy render maps have no field roles. A fully enclosed element still identifies its card.
      const hit=Math.max(ratio,labels?score(labels):Number(boxes.some(b=>score([b])>=.999)))
      if(hit>=.3)candidates.push({blockId,itemId,coverage:hit})
    }
  }
  candidates.sort((a,b)=>b.coverage-a.coverage)
  const winner=candidates.length===1&&candidates[0]!.coverage>=.6?candidates[0]:undefined
  return selectionSchema.parse({schema:'slidepilot.selection/1',projectId:map.projectId,revision:map.documentRef.revision,
    renderId:map.renderId,slideId,method,candidates,selectedBlockId:winner?.blockId,itemId:winner?.itemId})
}
