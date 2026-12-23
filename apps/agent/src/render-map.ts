import {createHash} from 'node:crypto'
import {capabilities, layoutSchema, type DocumentV1, type LayoutMap, type Rect} from './protocol.ts'
import type {typeset} from './typst.ts'

type Result=ReturnType<typeof typeset>
const box=({x,y,w,h}:Rect)=>({x,y,w,h})

export function makeMap(doc:DocumentV1,result:Result,previews:Buffer[],
    ref:LayoutMap['documentRef']={kind:'revision',revision:doc.revision}):LayoutMap {
  const renderId=result.render.previewId
  return layoutSchema.parse({
    schema:'slidepilot.layout/1',projectId:doc.projectId,renderId,documentRef:ref,pageSize:doc.deck.pageSize,
    renderer:{engine:'typst',engineVersion:'node-0.7.0',layoutVersion:'1',fontSetId:'system-yahei-v1'},
    pages:result.pages.map(({slide,parts,boxes,repairs},i)=>{
      const png=previews[i]!
      const elements=parts.map((part,j)=>{
        const owner=doc.deck.slides[i]!.blocks.find(b=>b.blockId===part.ownerBlockId)
        const itemId=owner?.type==='card-grid'&&part.itemIndex!==undefined?owner.items[part.itemIndex]!.itemId:undefined
        return {elementId:i+'-'+j,...(part.ownerBlockId&&{ownerBlockId:part.ownerBlockId}),...(itemId&&{itemId}),kind:part.kind,bbox:box(part),
          role:part.itemField==='title'?'title':owner?'content':part.kind==='text'&&part.value===slide.title?'title':'decoration',
          selectable:!!owner&&(owner.type!=='card-grid'||!!itemId),sourceSpans:[{file:'slides.typ',...result.elementLines[i]![j]}]}
      })
      const anchors=boxes.map(b=>{
        const type=slide.blocks.find(v=>v.blockId===b.blockId)!.type
        const children=elements.filter(e=>e.ownerBlockId===b.blockId&&e.selectable)
        return {blockId:b.blockId,type,bbox:box(b),hitRegions:children.map(e=>e.bbox),selectable:true,
          supportedOps:capabilities(type),sourceSpans:children.flatMap(e=>e.sourceSpans)}
      })
      return {slideId:slide.slideId,pageNumber:i+1,elements,anchors,
        diagnostics:repairs.map(message=>({code:'FONT_REDUCED',severity:'info',stage:'layout',slideId:slide.slideId,message,repairable:false})),
        preview:{assetId:renderId+'-'+i,format:'png',widthPx:png.readUInt32BE(16),heightPx:png.readUInt32BE(20),
          contentHash:'sha256:'+createHash('sha256').update(png).digest('hex')}}
    })
  })
}
