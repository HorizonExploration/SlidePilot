import pptxgen from 'pptxgenjs'
import JSZip from 'jszip'
import { XMLValidator } from 'fast-xml-parser'
import { font, type Page, type Rect } from './layout.ts'
import { requireValid, type Source } from './protocol.ts'

const inches=(r: Rect)=>({x:r.x/72,y:r.y/72,w:r.w/72,h:r.h/72})

export async function powerpoint(pages:Page[], sources:Source[] = []) {
  // NodeNext sees PptxGenJS's CommonJS declarations as a namespace.
  const Presentation = pptxgen as unknown as typeof import('pptxgenjs').default
  const presentation=new Presentation()
  presentation.layout='LAYOUT_WIDE'
  presentation.author='SlidePilot'
  presentation.title=pages[0]!.slide.title
  presentation.theme={headFontFace:font,bodyFontFace:font}
  for (const page of pages) {
    const slide=presentation.addSlide()
    slide.background={color:page.background}
    // Native background fills intentionally underlay their associated text.
    for(const panel of page.panels) slide.addShape(presentation.ShapeType.rect,{
      ...inches(panel),fill:{color:panel.color},line:{transparency:100},objectName:'background-'+page.slide.slideId})
    const links = page.slide.sourceIds.map(id => sources.find(s=>s.sourceId===id))
      .filter(s=>s?.url).map(s=>[s!.sourceId,s!.title,s!.url].filter(Boolean).join(' '))
    slide.addNotes([page.slide.notes, '素材来源 '+page.slide.sourceIds.join('、'), ...links].filter(Boolean).join('\n\n'))
    for (const [i,part] of page.parts.entries()) {
      const pos={...inches(part),objectName:page.slide.slideId+'-'+i}
      switch(part.kind) {
        case 'text':
          slide.addText(part.value,{...pos,fontFace:part.face??font,fontSize:part.size,lang:'zh-CN',bold:part.bold,color:part.color,
            align:part.center?'center':'left',valign:'middle',margin:0,paraSpaceBefore:0,paraSpaceAfter:0,
            ...(part.bullet?{bullet:{indent:part.size*1.1},hanging:part.size*.4}:{})})
          break
        case 'table':
          slide.addTable(part.rows.map((row,j)=>row.map(value=>({text:value,options:{
            bold:j===0,color:j===0?'FFFFFF':'202D39',fill:{color:j===0?part.color:j%2?part.stripe:'FFFFFF'}
          }}))),{...pos,fontFace:font,fontSize:part.size,align:'center',valign:'middle',margin:.05,
            autoPage:false,colW:part.widths.map(w=>w/72),rowH:pos.h/part.rows.length,border:{type:'none'}})
          break
        case 'chart': {
          const b=part.chart, line=b.kind==='line'
          slide.addChart(line?presentation.ChartType.line:presentation.ChartType.bar,
            [{name:b.metric,labels:[...b.labels],values:[...b.values]}],{
              ...pos,showTitle:false,showLegend:false,showValue:true,chartColors:[part.color],
              catAxisLabelFontSize:14,catAxisLabelFontFace:font,catAxisLabelColor:part.ink,
              catAxisLabelRotate:0,catAxisLineColor:'85909A',catAxisLabelPos:'low',valAxisHidden:true,
              valAxisMinVal:0,valAxisMaxVal:Math.max(...b.values)*1.18||1,
              valGridLine:{style:'none'},catGridLine:{style:'none'},dataLabelFontSize:16,dataLabelFontFace:font,
              dataLabelColor:part.ink,dataLabelFormatCode:'General',dataLabelPosition:line?'t':'outEnd',
              ...(line?{lineSize:3,lineSmooth:false,lineDataSymbol:'circle' as const,lineDataSymbolSize:8}
                :{barDir:'col' as const,barGapPct:90})
            })
          break
        }
        case 'image':slide.addImage({...pos,data:part.data,altText:part.alt})
      }
    }
  }
  const bytes=await presentation.write({outputType:'nodebuffer',compression:true}) as Buffer
  const objects=await validatePptx(bytes,pages)
  return {bytes,objects}
}

function xmlText(value:string) {
  return value.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"')
    .replaceAll('&apos;',"'").replaceAll('&amp;','&').replace(/\s/g,'')
}
export async function validatePptx(bytes:Buffer, pages:Page[]) {
  const archive=await JSZip.loadAsync(bytes,{checkCRC32:true})
  const files=Object.keys(archive.files)
  const count=(re:RegExp)=>files.filter(s=>re.test(s)).length
  requireValid(count(/^ppt\/slides\/slide\d+\.xml$/)===pages.length,'EXPORT','实际幻灯片数不一致')
  for (const path of files.filter(p=>/\.(xml|rels)$/.test(p))) {
    const xml=await archive.file(path)!.async('string')
    requireValid(XMLValidator.validate(xml)===true,'EXPORT','Office XML 无效 '+path)
  }
  const objects={slides:pages.length,texts:0,tables:0,charts:0,images:0}
  for(const [i,p] of pages.entries()) {
    const xml=await archive.file('ppt/slides/slide'+(i+1)+'.xml')!.async('string')
    const visible=xmlText([...xml.matchAll(/<a:t(?: [^>]*)?>([^<]*)<\/a:t>/g)].map(m=>m[1]).join(''))
    const has=(s:string)=>requireValid(visible.includes(s.replace(/\s/g,'')),'EXPORT','第 '+(i+1)+' 页文字缺失')
    const check=(kind:string,re:RegExp)=>requireValid((xml.match(re)??[]).length===p.parts.filter(o=>o.kind===kind).length,
       'EXPORT','第 '+(i+1)+' 页原生对象数量不一致 '+kind)
    check('table',/<a:tbl>/g)
    check('chart',/<c:chart\s/g)
    check('image',/<p:pic>/g)
    const rels=await archive.file('ppt/slides/_rels/slide'+(i+1)+'.xml.rels')!.async('string')
    const chartPaths=[...rels.matchAll(/Target="\/(ppt\/charts\/chart\d+\.xml)"/g)].map(m=>m[1]!)
    for (const part of p.parts) {
      switch(part.kind) {
        case 'text': has(part.value); objects.texts++; break
        case 'table': part.rows.flat().forEach(has); objects.tables++; break
        case 'image': objects.images++; break
        case 'chart': {
          const chartFile=archive.file(chartPaths.shift()??'')
          requireValid(chartFile,'EXPORT','缺少图表部件')
          objects.charts++
          const chart=await chartFile.async('string')
          const vs=[...chart.matchAll(/<c:v>([^<]*)<\/c:v>/g)].map(m=>xmlText(m[1]!))
          for(const v of [...part.chart.labels,...part.chart.values]) {
            requireValid(vs.includes(String(v).replace(/\s/g,'')),'EXPORT','图表数据缺失')
          }
        }
      }
    }
  }
  requireValid(count(/^ppt\/embeddings\/.*\.xlsx$/)===objects.charts,'EXPORT','图表工作簿缺失')
  return objects
}
