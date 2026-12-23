import { z } from 'zod'
import { id, content, deckSchema, slideSchema, settingsSchema, parse, requireValid, type Deck } from './base.ts'

export const themeId=z.enum(['academic','technology','minimal','defense'])
export const pageSize=z.strictObject({width:z.literal(960),height:z.literal(540),unit:z.literal('pt')})
const refs=z.array(id).min(1).max(10)
const common={blockId:id,emphasis:z.boolean(),sourceIds:refs.optional()}
const card=content['card-grid'].extend({...common,type:z.literal('card-grid'),
  items:z.array(content['card-grid'].shape.items.element.extend({itemId:id})).min(1).max(9)})
const image=z.strictObject({...common,type:z.literal('image'),alt:slideSchema.shape.title,assetId:id})
const blocks=z.discriminatedUnion('type',[card,image,
  content['slide-cover'].extend({...common,type:z.literal('slide-cover')}),
  content['slide-two-col'].extend({...common,type:z.literal('slide-two-col')}),
  content['text'].extend({...common,type:z.literal('text')}),
  content['list'].extend({...common,type:z.literal('list')}),
  content['flow'].extend({...common,type:z.literal('flow')}),
  content['architecture'].extend({...common,type:z.literal('architecture')}),
  content['code'].extend({...common,type:z.literal('code')}),
  content['formula'].extend({...common,type:z.literal('formula')}),
  content['metrics'].extend({...common,type:z.literal('metrics')}),
  content['table'].extend({...common,type:z.literal('table')}),
  content['chart'].extend({...common,type:z.literal('chart')}),
])
const source=deckSchema.shape.sources.element.extend({
  kind:z.enum(['text','paper','pdf','ocr','transcript']),assetId:id.optional()
})
const asset=z.strictObject({assetId:id,kind:z.enum(['image','pdf','audio','template']),
  fileName:z.string().min(1),mimeType:z.string().min(1),sizeBytes:z.int().positive(),blobId:id})
const deck=z.strictObject({
  theme:z.strictObject({themeId,themeRevision:z.literal(1)}),pageSize,
  sources:z.array(source).max(64),assets:z.array(asset),
  slides:z.array(slideSchema.extend({sourceIds:z.array(id).max(10),blocks:z.array(blocks).min(1).max(12)})).max(64)
})
export const documentSchema=z.strictObject({
  schema:z.literal('slidepilot.document/1'),projectId:id,revision:z.int().nonnegative(),
  metadata:z.strictObject({title:z.string().min(1),description:z.string().optional(),language:id,
    createdAt:z.iso.datetime({offset:true}),updatedAt:z.iso.datetime({offset:true})}),
  settings:settingsSchema.extend({citationPolicy:z.enum(['required','optional'])}),deck
}).superRefine(({settings,deck:d},ctx)=>{
  const fail=(message:string)=>ctx.addIssue({code:'custom',message})
  const unique=(ids:string[])=>{if(new Set(ids).size!==ids.length) fail('重复 ID')}
  unique(d.assets.map(a=>a.assetId))
  unique(d.sources.map(s=>s.sourceId))
  unique(d.slides.map(s=>s.slideId))
  unique(d.slides.flatMap(s=>s.blocks.map(b=>b.blockId)))
  for(const s of d.sources) if(s.assetId&&!d.assets.some(a=>a.assetId===s.assetId)) fail('素材文件不存在')
  for(const s of d.slides){
    unique(s.sourceIds)
    if(settings.citationPolicy==='required'&&!s.sourceIds.length) fail('缺少来源')
    if(s.sourceIds.some(key=>!d.sources.some(v=>v.sourceId===key))) fail('未知来源')
    for(const b of s.blocks){
      unique(b.sourceIds??[])
      if(b.sourceIds?.some(k=>!s.sourceIds.includes(k))) fail('组件引用越界')
      if(b.type==='card-grid'){
        unique(b.items.map(i=>i.itemId))
        if(b.columns>Math.min(b.items.length,settings.maxColumns)) fail('非法列数')
      }
      if(b.type==='image'&&!d.assets.some(a=>a.kind==='image'&&a.assetId===b.assetId)) fail('未知图片')
      if(b.type==='table'&&b.rows.some(r=>r.length!==b.headers.length)) fail('表格列数不匹配')
      if(b.type==='chart'&&b.labels.length!==b.values.length) fail('图表长度不匹配')
    }
  }
})
export type DocumentV1=z.infer<typeof documentSchema>
export type ThemeId=z.infer<typeof themeId>
export type Blobs=Map<string,string>

// The caller owns persistence. Blob keys are opaque IDs, never filesystem paths.
export function migrateDeck(input:unknown, options:{projectId?:string,revision?:number,theme?:ThemeId}={}){
  const d=parse(deckSchema,input)
  const now=new Date().toISOString()
  const blobs:Blobs=new Map()
  const assets:DocumentV1['deck']['assets']=[]
  const slides=d.slides.map(s=>({...s,blocks:s.blocks.map(b=>{
    if(b.type==='card-grid') return {...b,items:b.items.map((v,i)=>({...v,itemId:'item-'+i}))}
    if(b.type!=='image') return b
    const {data,...rest}=b
    const assetId=crypto.randomUUID()
    const mimeType=data.slice(5,data.indexOf(';'))
    const sizeBytes=atob(data.split(',')[1]!).length
    blobs.set(assetId,data)
    assets.push({assetId,blobId:assetId,fileName:assetId+(mimeType==='image/png'?'.png':'.jpg'),kind:'image',mimeType,sizeBytes})
    return {...rest,assetId}
  })}))
  const document=parse(documentSchema,{
    schema:'slidepilot.document/1',projectId:options.projectId??crypto.randomUUID(),revision:options.revision??0,
    metadata:{title:slides[0]?.title??'未命名',language:'zh-CN',createdAt:now,updatedAt:now},
    settings:{citationPolicy:'required'},deck:{pageSize:{width:960,height:540,unit:'pt'},
      theme:{themeId:options.theme??'academic',themeRevision:1},assets,slides,
      sources:d.sources.map(s=>({...s,kind:s.url?'paper':'text'}))}
  })
  return {document,blobs}
}

export function toDeck(input:DocumentV1,blobs:Blobs=new Map()):Deck {
  const {deck:d}=parse(documentSchema,input)
  return parse(deckSchema,{
    sources:d.sources.map(({kind,assetId,...s})=>s),
    slides:d.slides.map(s=>({...s,blocks:s.blocks.map(({sourceIds,...b})=>{
      if(b.type==='card-grid') return {...b,items:b.items.map(({itemId,...v})=>v)}
      if(b.type!=='image') return b
      const {assetId,...rest}=b
      const a=d.assets.find(v=>v.assetId===assetId)!
      const data=blobs.get(a.blobId)
      requireValid(data?.startsWith('data:'+a.mimeType+';base64,')&&atob(data.split(',')[1]!).length===a.sizeBytes,
        'INVALID_ASSET','图片文件缺失或不一致')
      return {...rest,data}
    })}))
  })
}
