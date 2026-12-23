import { NodeCompiler, type NodeTypstDocument } from '@myriaddreamin/typst-ts-node-compiler'
import { Resvg } from '@resvg/resvg-js'
import { join } from 'node:path'
import { designPages } from './design.ts'
import { H,W,layout,font,type Theme,type Part,type Rect,type Page } from './layout.ts'
import { AgentError, requireValid, type Deck } from './protocol.ts'
import { inspectRender, PageIssue, type Renderer } from './reviewer.ts'

const pt=(n:number)=>Number(n.toFixed(4))+'pt'
// Never interpolate model output as Typst expressions.
const str=(s:string)=>JSON.stringify(s.replace(/[\x00-\x08\x0b-\x1f]/g,' '))
const at=(x:number,y:number,body:string)=>'#place(top+left, dx:'+pt(x)+', dy:'+pt(y)+', '+body+')'
const text=(v:string,size:number,color:string,bold=false,face?:string)=>
  'text('+(face?'font:('+str(face)+', '+str(font)+'),':'')+'size:'+pt(size)+', fill:rgb("#'+color+'"), weight:"'+(bold?'bold':'regular')+'", '+str(v)+')'
const prelude = `#set page(width: 960pt, height: 540pt, margin: 0pt)
#set text(font: ("${font}", "Noto Sans CJK SC", "Arial"), lang: "zh", top-edge:"ascender", bottom-edge:"descender")
#set par(leading: 0.22em, linebreaks: "simple")
#let element(id, x, y, w, h, body) = place(top+left, dx:x, dy:y, context {
  let pos = here().position()
  let size = measure(body, width:w)
  metadata((id:id, page:pos.page, x:pos.x/1pt, y:pos.y/1pt, w:w/1pt, h:h/1pt, height:size.height/1pt))
  block(width:w, height:h, breakable:false, align(horizon,body))
})`

function chartSource(p:Extract<Part,{kind:'chart'}>) {
  const {labels,values,kind}=p.chart
  const gap=p.w/labels.length, base=p.h-39, max=Math.max(...values) || 1
  const pts=values.map((v,i)=>({x:(i+.5)*gap,y:base-(base-51)*v/max}))
  const lines=[at(0,base,'line(length:'+pt(p.w)+',stroke:0.75pt+rgb("#85909a"))')]
  for (const [i,{x,y}] of pts.entries()) {
    if(kind==='bar') {
      const width=Math.min(104,gap*.52)
      if (y<base) lines.push(at(x-width/2,y,'rect(width:'+pt(width)+',height:'+pt(base-y)+',fill:rgb("#'+p.color+'"))'))
    } else {
      const prev=pts[i-1]
      if(prev) lines.push(at(prev.x,prev.y,'line(end:('+pt(x-prev.x)+','+pt(y-prev.y)+'),stroke:3pt+rgb("#'+p.color+'"))'))
      lines.push(at(x-4,y-4,'circle(radius:4pt,fill:rgb("#'+p.color+'"))'))
    }
    const note=(s:string,yy:number,size:number)=>at(x-gap/2,yy,'block(width:'+pt(gap)+',align(center,'+text(s,size,p.ink)+'))')
    lines.push(note(String(values[i]),y-30,16),note(labels[i]!,base+11,14))
  }
  return 'block(width:'+pt(p.w)+',height:'+pt(p.h)+')['+lines.join('\n')+']'
}

function body(p:Part, asset:string) {
  switch(p.kind) {
    case 'image':return 'image('+str(asset)+',width:'+pt(p.w)+',height:'+pt(p.h)+',fit:"contain")'
    case 'text':{
      const v=text(p.value,p.size,p.color,p.bold,p.face)
      const content=p.bullet?'text(size:'+pt(p.size)+',fill:rgb("#'+p.color+'"),list(indent:0pt,body-indent:13pt,'+v+'))':v
      return 'align('+(p.center?'center':'left')+',block(width:'+pt(p.w*.98)+','+content+'))'
    }
    case 'table': {
      const cells=p.rows.flatMap((row,i)=>row.map(v=>
        'table.cell(fill:rgb("#'+(i===0?p.color:i%2?p.stripe:'FFFFFF')+'"),'+text(v,p.size,i===0?'FFFFFF':'202D39',i===0)+')'))
      return 'table(columns:('+p.widths.map(pt).join(',')+',), rows:('+p.rows.map(()=>pt(p.h/p.rows.length)).join(',')+
        ',),align:center+horizon,stroke:none,inset:4pt,'+cells.join(',')+')'
    }
    case 'chart': return chartSource(p)
  }
}
type Metric=Rect & {id:string,page:number,height:number}
const coords=(r:Rect)=>[r.x,r.y,r.w,r.h].map(pt).join(',')
function sourceFor(pages:Page[]) {
  const assets=new Map<string,Buffer>()
  const elementLines: {startLine:number,endLine:number}[][]=pages.map(()=>[])
  const spans: Array<{slideId:string,blockId:string,startLine:number,endLine:number}>=[]
  const lines=prelude.split('\n')
  pages.forEach((p,i)=>{
    if(i) lines.push('#pagebreak()')
    lines.push('#set page(fill:rgb("#'+p.background+'"))')
    // Background panels sit behind text, never in the sibling content boxes.
    for(const r of p.panels) lines.push(at(r.x,r.y,'rect(width:'+pt(r.w)+',height:'+pt(r.h)+',fill:rgb("#'+r.color+'"))'))
    for (const b of p.boxes) {
      const startLine=lines.length+1
      lines.push('#element('+str('block:'+b.blockId)+','+coords(b)+',[])')
      spans.push({slideId:b.slideId,blockId:b.blockId,startLine,endLine:startLine})
    }
    p.parts.forEach((part,j)=>{
      const id=i+'-'+j
      const file='assets/'+id+(part.kind==='image' && part.data.startsWith('data:image/jpeg')?'.jpg':'.png')
      if(part.kind==='image') assets.set(file,Buffer.from(part.data.split(',')[1]!,'base64'))
      const segment='#element('+str(id)+','+coords(part)+','+body(part,file)+')'
      const line=lines.length+1
      lines.push(...segment.split('\n'))
      elementLines[i]!.push({startLine:line,endLine:lines.length})
      if(part.ownerBlockId) {
        const span=spans.find(s=>s.blockId===part.ownerBlockId)!
        if(span.startLine===span.endLine && lines[span.startLine-1]!.startsWith('#element("block:')) span.startLine=line
        span.endLine=lines.length
      }
      // Measure every cell independently: fixed-height table rows can hide overflow.
      if(part.kind==='table') {
        const cells=part.rows.flatMap((row,k)=>row.map((v,l)=>
          'measure('+text(v,part.size,'000000',k===0)+',width:'+pt(part.widths[l]!-12)+').height/1pt'))
        lines.push(at(0,0,'context metadata((id:"cell:'+id+'", height:calc.max('+cells.join(',')+')))'))
      }
    })
  })
  return {source:lines.join('\n'),assets,elementLines,spans}
}

function compile(compiler:NodeCompiler,source:string):NodeTypstDocument {
  const result=compiler.compile({mainFileContent:source})
  const doc=result.result
  if (!doc) throw new AgentError('TYPST', JSON.stringify(result.takeError()?.shortDiagnostics).slice(0,500))
  return doc
}

export function typeset(deck:Deck, theme:Theme) {
  requireValid(deck.slides.length,'EMPTY','没有可导出的页面')
  const design=designPages(deck.slides,theme,deck.sources)
  const pages=deck.slides.map((s,i)=>layout(s,theme,i,design[i]!))
  const compiler=NodeCompiler.create({workspace:process.cwd()})
  for(let attempt=0;attempt<5;attempt++){
    const {source,assets,elementLines,spans}=sourceFor(pages)
    for(const [name,data] of assets) compiler.mapShadow(join(process.cwd(),name),data)
    const doc=compile(compiler,source)
    requireValid(doc.numOfPages===pages.length,'PAGE_COUNT','Typst 页数异常')
    const metrics=compiler.query(doc,{selector:'metadata',field:'value'}) as Metric[]
    const byId=new Map(metrics.map(m=>[m.id,m]))
    let retry=false
    pages.forEach((p,i)=>{
      for (const box of p.boxes) {
        const m=byId.get('block:'+box.blockId)
        requireValid(m?.page===i+1,'MISSING_ANCHOR','无法定位组件 '+box.blockId)
        Object.assign(box,{x:m.x,y:m.y,w:m.w,h:m.h})
      }
      p.parts.forEach((part,j)=>{
        const id=i+'-'+j
        const m=byId.get(id)
        requireValid(m?.page===i+1,'MISSING_ANCHOR','无法定位元素 '+id)
        Object.assign(part,{x:m.x,y:m.y,w:m.w,h:m.h})
        if(part.kind!=='table' && part.kind!=='text') return
        const used=part.kind==='table' ? byId.get('cell:'+id)!.height+9 : m.height*1.05
        const space=part.kind==='table'?part.h/part.rows.length:part.h
        if(used<=space+.1) return
        const min=part.kind==='table'?13:Math.min(part.size,16)
        if(part.size<=min || attempt===4) throw new PageIssue(p.slide.slideId,'OVERFLOW','第 '+(i+1)+' 页内容过长，请精简或拆页')
        const size=Math.max(min,Math.floor(part.size*Math.sqrt(space/used)*.94))
        p.repairs.push(id+' 字号 '+part.size+' → '+size+' pt')
        part.size=size
        retry=true
      })
    })
    if(retry) continue
    const render={ok:true as const, previewId:crypto.randomUUID(),slides:pages.map(p=>p.slide),
      boxes:pages.flatMap(p=>p.boxes),width:W,height:H}
    inspectRender(render,deck)
    return {pages,render,source,assets,elementLines,spans,metrics,
      pdf:()=>compiler.pdf(doc),
      previews:function*(pageNumber?:number){
        // Compile each page independently. The merged SVG can stack backgrounds at y=0.
        for (const page of pageNumber ? [pages[pageNumber-1]!] : pages) {
          const one=sourceFor([page])
          for (const [name,data] of one.assets) compiler.mapShadow(join(process.cwd(),name),data)
          const svg=compiler.plainSvg(compile(compiler,one.source))
          yield new Resvg(svg,{fitTo:{mode:'width',value:1280}, background:'#'+page.background}).render().asPng()
        }
      }}
  }
  throw new AgentError('TYPST','排版重试次数用尽')
}

export function typstRenderer(theme:Theme):Renderer {
  return async (deck,signal)=>{
    signal.throwIfAborted()
    try { return typeset(deck,theme).render }
    catch (error) {
      if (error instanceof PageIssue) return {ok:false,diagnostic:error.message,slideId:error.slideId}
      throw error
    }
  }
}
