import { mkdir, mkdtemp, writeFile, rename, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { designReview } from './design.ts'
import { typeset } from './typst.ts'
import { themes, type Theme, W,H } from './layout.ts'
import { powerpoint } from './pptx.ts'
import { deckSchema, parse, type Block, type Deck, type Outline, requireValid } from './protocol.ts'
import { makeMap } from './render-map.ts'
import { documentSchema, migrateDeck, toDeck, type DocumentV1, type Blobs } from './protocol.ts'
import { reviewDocument } from './reviewer.ts'

export function describe(b:Block):string {
  switch (b.type){
    case 'slide-cover': return b.subtitle
    case 'slide-two-col': return b.left+'\n\n'+b.right
    case 'card-grid': return b.items.map(item=>'### '+item.title+'\n\n'+item.body).join('\n\n')
    case 'list': return b.items.map(item=>'- '+item).join('\n')
    case 'text':return b.body
    case 'image':return b.alt
    case 'flow':return b.steps.map(s=>s.title+'　'+s.body).join('\n')
    case 'architecture':return b.layers.map(s=>s.title+'　'+s.body).join('\n')
    case 'metrics':return b.items.map(s=>s.label+'　'+s.value).join('\n')
    case 'code':return b.snippet+'\n\n'+b.explanation
    case 'formula':return b.expression+'\n\n'+b.explanation
    case 'chart':return b.metric+'\n\n'+b.labels.map((l,i)=>'- '+l+' '+b.values[i]+b.unit).join('\n')
    case 'table':return [b.headers,b.headers.map(()=>'---'),...b.rows].map(row=>'| '+row.map(s=>s.replaceAll('|','\\|').replaceAll('\n','<br>')).join(' | ')+' |').join('\n')
  }
}

export type ExportOptions = {
  blobs?:Blobs, theme?:Theme, outputRoot?:string, outline?:Outline,
  visualReview?:(png:Buffer, pageNumber:number)=>Promise<string[]>
}

export async function exportDeck(input:Deck|DocumentV1, options:ExportOptions={}) {
  const {document,blobs}='schema' in input
    ? {document:parse(documentSchema,input),blobs:options.blobs??new Map<string,string>()}
    : migrateDeck(input,{theme:options.theme})
  const deck='schema' in input?toDeck(document,blobs):parse(deckSchema,input)
  requireValid(!options.theme||options.theme===document.deck.theme.themeId,'THEME','请先通过任务切换正式文稿主题')
  requireValid(!document.settings.localOnly||!options.visualReview,'LOCAL_ONLY','项目禁止远程视觉审查')
  reviewDocument(document,deck)
  const theme=document.deck.theme.themeId
  requireValid(Object.hasOwn(themes,theme),'THEME','无效主题')
  const result=typeset(deck,theme)
  const {bytes,objects}=await powerpoint(result.pages,deck.sources)
  const pdf=result.pdf()
  requireValid(pdf.subarray(0,5).toString()==='%PDF-','EXPORT','PDF 导出失败')
  const root=resolve(options.outputRoot??'output')
  await mkdir(root,{recursive:true})
  const temp=await mkdtemp(join(root,'.building-'))
  try {
    const save=(file:string,data:string|Buffer)=>writeFile(join(temp,file),data)
    const json=(file:string,data:unknown)=>save(file,JSON.stringify(data,null,2)+'\n')
    await mkdir(join(temp,'previews'))
    if(result.assets.size) await mkdir(join(temp,'assets'))
    const warnings: {page:number,issues:string[]}[]=[]
    const previews:Buffer[]=[]
    let i=0
    for(const png of result.previews()){
      previews.push(png)
      const n=++i
      await save('previews/slide-'+String(n).padStart(2,'0')+'.png',png)
      if(options.visualReview) {
        try {
          const issues=await options.visualReview(png,n)
          if(issues.length) warnings.push({page:n,issues})
        } catch {
          warnings.push({page:n,issues:['视觉服务未返回有效结果，此页仅完成结构和几何检查']})
        }
      }
    }
    const review={theme,design:designReview(result.pages),themeName:themes[theme].label,objects,checks:['source-numbers','bounds','overlap','typst-measure','pptx-xml','pptx-content'],
      repairs:result.pages.flatMap(p=>p.repairs),visualReview:options.visualReview?warnings:'disabled'}
    const outline=options.outline??{pages:deck.slides.map(s=>({title:s.title,layout:s.blocks[0]!.type,sourceIds:s.sourceIds,goal:s.title,chapter:s.chapter}))}
    const markdown=deck.slides.map(s=>'## '+s.title+'\n\n'+s.blocks.map(describe).join('\n\n')).join('\n\n---\n\n')
    const map=makeMap(document,result,previews)
    if(document.deck.assets.length) await mkdir(join(temp,'blobs'))
    for(const a of document.deck.assets){
      const data=blobs.get(a.blobId)
      requireValid(data&&data.startsWith('data:'+a.mimeType+';base64,'),'INVALID_ASSET','缺少资源')
      const bytes=Buffer.from(data.split(',')[1]!,'base64')
      requireValid(bytes.length===a.sizeBytes,'INVALID_ASSET','资源长度不一致')
      await save('blobs/'+encodeURIComponent(a.blobId)+'.bin',bytes)
    }
    await Promise.all([
      json('document.json',document),json('layout.v1.json',map),
      ...[...result.assets].map(([file,buf])=>save(file,buf)),
      save('presentation.pptx',bytes),save('presentation.pdf',pdf),save('slides.typ',result.source),
      json('design.json',result.pages.map(p=>({slideId:p.slide.slideId,background:p.background,...p.design}))),
      json('slides.json',deck),save('slides.md',markdown),json('outline.json',outline),json('review.json',review),
      json('layout-map.json',{width:W,height:H,unit:'pt',theme,blocks:result.render.boxes.map(box=>({
        ...box,source:result.spans.find(s=>s.blockId===box.blockId)
      })),elements:result.metrics.filter(m=>/^\d+-\d+$/.test(m.id))})
    ])
    const dir=join(root,theme+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+temp.slice(-6))
    await rename(temp,dir)
    return {dir,review,pptx:join(dir,'presentation.pptx'),pdf:join(dir,'presentation.pdf')}
  } catch (err) {
    await rm(temp,{recursive:true,force:true})
    throw err
  }
}
