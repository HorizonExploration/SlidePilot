import { imageSize } from 'image-size'
import { requireValid, type Slide, type Block } from './protocol.ts'
import { PageIssue, type Box } from './reviewer.ts'

import { designPages, themes, type Design, type Theme, type Style } from './design.ts'
export { chooseTheme, themes, type Theme, type Style } from './design.ts'

export type Rect = { x: number, y: number, w: number, h: number }
export type Label = Rect & { kind:'text', value:string, size:number, bold:boolean, color:string,
  center:boolean, bullet?:boolean, face?:string }
type Table = Rect & { kind:'table', rows:string[][], widths:number[], size:number, color:string, stripe:string }
type Graph = Rect & { kind:'chart', chart:Extract<Block,{type:'chart'}>, color:string, ink:string }
type Photo = Rect & { kind:'image', data:string, alt:string }
export type Part = (Label | Table | Graph | Photo) & {ownerBlockId?:string, itemIndex?:number, itemField?:'title'|'body'}
export type Page = { slide:Slide, style:Style, design:Design, panels:(Rect & {color:string})[], background:string, parts: Part[], boxes:Box[], repairs:string[] }
export const W = 960, H = 540
export const font = 'Microsoft YaHei'

export function checkRects(slideId:string, parts:Rect[]) {
  for (const [i, r] of parts.entries()) {
    if (!(r.x >= 0 && r.y >= 0 && r.h > 0 && r.w > 0 && r.x+r.w <= W+.01 && r.y+r.h <= H+.01)) {
      throw new PageIssue(slideId,'OVERFLOW','元素超出页面，请拆页')
    }
    for (const other of parts.slice(0,i)) {
      if (Math.min(r.x+r.w,other.x+other.w) - Math.max(r.x,other.x) > .5 &&
          Math.min(r.y+r.h,other.y+other.h) - Math.max(r.y,other.y) > .5) {
        throw new PageIssue(slideId,'OVERLAP','元素重叠，请简化页面')
      }
    }
  }
}

function regions(blocks: Block[], r: Rect, t:Style,d:Design): Rect[] {
  if (blocks.length === 1) return [r]
  if (blocks.length===2 && blocks[0]!.type==='metrics' && blocks[1]!.type==='text') {
    const h=Math.min(r.h*.34,105)
    return [{...r,h:r.h-h-10},{...r,y:r.y+r.h-h,h}]
  }
  if (blocks.length === 2 && blocks.some(b=>b.type==='image'||b.type==='chart'||b.type==='table')) {
    // Minimal meetings give one exhibit the full width. In a defense, put
    // the claim before the evidence. Keep dense tables and long notes side by side.
    const note=blocks.find(b=>b.type==='text')
    const exhibit=blocks.find(b=>b.type!=='text')
    const stacked=d.arrange?d.arrange!=='beside':d.theme==='minimal'||d.theme==='defense'||d.variant===1
    if (stacked && note?.type==='text' && exhibit &&
        length(note.body)<=58 && (exhibit.type!=='table'||exhibit.rows.length<=5)) {
      const first=d.arrange?d.arrange==='above':d.theme==='defense' || (d.theme==='minimal' && d.variant===1)
      const textH=length(note.body)>32 ? 84 : 55
      return blocks.map(b=>b===note ? {...r,y:first?r.y:r.y+r.h-textH,h:textH} :
        {...r,y:first?r.y+textH+12:r.y,h:r.h-textH-12})
    }
    const first = blocks[0]!
    const wide = ['chart','image','table'].includes(first.type)
    const ratio = wide ? t.ratio : 1-t.ratio
    const w = Math.round((r.w-36)*ratio)
    return [{...r,w},{...r,x:r.x+w+36,w:r.w-w-36}]
  }
  const cols = blocks.length===2 ? 2 : blocks.length<=4 ? 2 : 3
  const rows = Math.ceil(blocks.length/cols)
  const w = (r.w+30)/cols-30, h=(r.h+22)/rows-22
  return blocks.map((_,i)=>({x:r.x+i%cols*(w+30),y:r.y+Math.floor(i/cols)*(h+22),w,h}))
}

function length(s:string) {
  return [...s].reduce((n,c)=>n+(/[ -~]/.test(c) ? .58 : 1),0)
}

export function layout(slide:Slide, theme:Theme, index:number, design=designPages([slide],theme)[0]!):Page {
  const {role,dark,variant,chapter,chapters,total,caption}=design
  const tech=theme==='technology', minimal=theme==='minimal', defense=theme==='defense', academic=theme==='academic'
  const base=themes[theme]
  const t=dark?{...base,ink:'FFFFFF',muted:'C3DFE8',accent:'78F0D7'}:base
  const margin=t.margin,width=W-2*margin
  const cover=role==='cover'
  if (slide.blocks.some(b=>b.type==='slide-cover') && (!cover || slide.blocks.length!==1))
    throw new PageIssue(slide.slideId,'COVER','封面应独立成页')
  const parts:Part[]=[],boxes:Box[]=[],panels:Page['panels']=[]
  const panel=(x:number,y:number,w:number,h:number,color:string)=>panels.push({x,y,w,h,color})
  const label=(r:Rect,value:string,size:number,bold=false,color=t.ink,center=false,bullet=false,face?:string)=>{
    const part:Part={...r,kind:'text',value,size,bold,color,center,bullet,face}
    parts.push(part)
    return part
  }
  const full=(y:number,h:number)=>({x:margin,y,w:width,h})
  const long=length(slide.title)>width/(minimal?37:34)*.95
  const number=String(index+1).padStart(2,'0')
  const topic=chapter || base.label
  const bg=cover?base.cover:dark?'102E43':base.paper
  let body:Rect
  if(cover){
    if(defense){
      panel(0,132,W,176,t.accent)
      label(full(48,50),'论文答辩',25,true,t.accent,true,false,'SimSun')
      label(full(139,160),slide.title,43,true,'FFFFFF',true,false,'SimSun')
      body=full(329,148)
    }else if(academic){
      label(full(66,40),'学术汇报',18,true,t.accent,true)
      label(full(149,138),slide.title,43,true,t.coverInk,true)
      body=full(295,105)
    }else if(tech){
      label(full(57,35),'项目展示',19,true,t.accent)
      label(full(144,162),slide.title,60,true,t.coverInk)
      body=full(307,107)
    }else{
      label(full(109,173),slide.title,52,true)
      body=full(291,95)
    }
  }else if(defense){
    panel(0,0,W,51,'F4E8EC')
    const step=width/chapters.length
    chapters.forEach((name,i)=>{
      const active=role!=='agenda' && name===chapter,x=margin+i*step
      if(active) panel(x,0,step,51,t.accent)
      label({x:x+3,y:3,w:step-6,h:45},name,17,active,active?'FFFFFF':'563840',true)
    })
    const top=long?161:132
    label(full(56,top-64),slide.title,32,true,t.accent)
    body=full(top,467-top)
    panel(0,492,W,48,t.accent)
    label({x:margin,y:497,w:width-115,h:35},role==='agenda'?'答辩提纲':caption?chapter+'　·　'+caption:chapter,15,false,'FFFFFF')
    label({x:W-margin-92,y:497,w:92,h:35},(index+1)+' / '+total,15,true,'FFFFFF',true)
  }else if(academic){
    const top=long?137:112
    label(full(18,top-33),slide.title,33,true,t.ink,true)
    body=full(top,459-top)
    const ref=design.reference
    label({x:margin,y:480,w:width-65,h:34},[caption,chapter,ref?'来源 '+ref:''].filter(Boolean).join('　·　'),14,false,t.muted)
    label({x:W-margin-42,y:480,w:42,h:34},number,15,true,t.accent,true)
  }else if(tech){
    const top=long?161:126
    label({x:margin,y:21,w:width-76,h:31},topic,16,true,t.accent)
    label({x:W-margin-56,y:21,w:56,h:31},number,16,true,t.muted,true)
    label(full(55,top-65),slide.title,36,true)
    body=full(top,491-top)
  }else{
    const top=long?151:107
    label(full(21,top-32),slide.title,37,true)
    body=full(top,489-top)
  }
  if(role==='statement' && tech && !cover){
    // Shift the title into a narrow lead column for a two-part argument.
    const heading=parts[parts.length-1]!
    Object.assign(heading,{x:margin,y:103,w:width*.4,h:325})
    body={x:margin+width*.46,y:103,w:width*.54,h:325}
  }
  const area=regions(slide.blocks,body,t,design)
  const compact=(s:string)=>length(s)<=18
  const diagram=(r:Rect,items:{title:string,body:string}[],layers:boolean)=>{
    const vertical=layers||design.referenceCase?.recipe==='tree'
    const n=items.length, horizontal=!vertical && r.w>=680 && n<=4 && items.every(s=>length(s.title)<=10 && length(s.body)<38)
    if(horizontal){
      const gap=34,w=(r.w-gap*(n-1))/n,top=r.y+r.h*.24
      items.forEach((item,j)=>{
        const x=r.x+j*(w+gap)
        label({x,y:top,w,h:r.h*.22},item.title,tech?27:23,true,t.accent,true)
        label({x,y:top+r.h*.23,w,h:r.h*.28},item.body,19,false,t.ink,true)
        if(j<n-1) label({x:x+w,y:top,w:gap,h:r.h*.22},'→',22,true,t.accent,true)
      })
    }else{
      const step=r.h/n
      items.forEach((item,i)=>{
        const y=r.y+i*step,w=r.w*(minimal?.26:.30)
        if((layers || defense) && !minimal){
          panel(r.x,y+4,w,step-8,dark?'23536A':base.accent)
          panel(r.x+w,y+4,r.w-w,step-8,dark?'173E53':defense?'F6EEF0':minimal?'F5F5F5':'E6EFF7')
        }
        label({x:r.x+6,y:y+5,w:w-12,h:step-10},item.title,21,true,(layers||defense)&&!minimal?'FFFFFF':t.accent,true)
        label({x:r.x+w+20,y:y+5,w:r.w-w-31,h:step-10},item.body,19,false,t.ink)
      })
    }
  }
  slide.blocks.forEach((b,i)=>{
    const r=area[i]!
    const start=parts.length
    boxes.push({...r,slideId:slide.slideId,blockId:b.blockId})
    const col=b.emphasis?t.accent:t.ink
    switch(b.type){
      case 'slide-cover':
        label(r,b.subtitle,defense?22:23,false,t.muted,academic||defense)
        break
      case 'text':{
        const statement=role==='statement'||role==='section'||role==='thanks'||role==='closing'&&slide.blocks.length===1
        const big=statement?(tech?32:minimal?39:33):r.h<110?21:r.w<380?23:25
        const side=tech&&r.w<380 && r.h>210
        if(side) panel(r.x-9,r.y,r.w+18,r.h,dark?'1A465A':'D7EDE9')
        const pos=side?{...r,x:r.x+12,w:r.w-24}:r.h>200&&r.w>700?{...r,x:r.x+20,w:r.w-40}:r
        label(pos,b.body,big,statement&&compact(b.body)||b.emphasis,side?t.ink:col,statement&&academic)
        break
      }
      case 'slide-two-col':{
        const vertical=design.arrange?design.arrange!=='beside':(defense||minimal)!==Boolean(variant)
        for(const [j,v] of [b.left,b.right].entries()){
          const w=vertical?r.w:(r.w-42)/2,h=vertical?(r.h-20)/2:r.h
          const pos={x:r.x+(vertical?0:j*(w+42)),y:r.y+(vertical?j*(h+20):0),w,h}
          if(tech && j) panel(pos.x,pos.y,w,h,dark?'205166':'D7EDE9')
          label({...pos,x:pos.x+14,w:w-28},v,tech?28:25,b.emphasis||j===1,j===1?t.accent:col)
        }
        break
      }
      case 'list':{
        const h=Math.min(92,r.h/b.items.length)
        b.items.forEach((v,j)=>{
          const y=r.y+j*h+(r.h-b.items.length*h)/2
          const numbered=role==='agenda'||(tech||defense)&&b.items.length>3
          if(numbered) label({x:r.x,y,w:62,h:h-5},String(j+1).padStart(2,'0'),25,true,t.accent)
          label({x:r.x+(numbered?69:0),y,w:r.w-(numbered?69:0),h:h-5},v,minimal?26:23,b.emphasis,col,false,!numbered)
        })
        break
      }
      case 'architecture':diagram(r,b.layers,true);break
      case 'flow':diagram(r,b.steps,false);break
      case 'metrics':{
        const n=b.items.length,step=r.w/n
        b.items.forEach((item,j)=>{
          const x=r.x+j*step,w=step-8
          label({x,y:r.y+r.h*.19,w,h:r.h*.43},item.value,tech?68:minimal?58:47,true,t.accent,true)
          label({x,y:r.y+r.h*.625,w,h:r.h*.23},item.label,20,false,t.ink,true)
        })
        break
      }
      case 'code':
      case 'formula':{
        const code=b.type==='code'
        if(code) panel(r.x,r.y,r.w,r.h*.70,dark?'193E52':minimal?'F4F4F4':'E9EEF4')
        label({x:r.x+19,y:r.y+6,w:r.w-38,h:r.h*.70-12},code?b.snippet:b.expression,code?21:35,false,t.accent,!code,false,code?'Consolas':'Cambria Math')
        label({...r,y:r.y+r.h*.73,h:r.h*.27},b.explanation,21,false,t.ink)
        break
      }

      case 'card-grid': {
        const rows=Math.ceil(b.items.length/b.columns), step=(r.w+28)/b.columns
        const rowH=Math.min(r.h/rows,215), origin=r.y+(r.h-rows*rowH)/2
        b.items.forEach((item,j)=>{
          const x=r.x+j%b.columns*step, y=origin+Math.floor(j/b.columns)*rowH
          const cardLabel=(field:'title'|'body',box:Rect,size:number,bold:boolean,color:string)=>{
            const part=label(box,item[field],size,bold,color)
            part.itemIndex=j
            part.itemField=field
          }
          if (b.columns===1 && r.w>500) {
            cardLabel('title',{x,y,w:r.w*.28,h:rowH-8},22,true,t.accent)
            cardLabel('body',{x:x+r.w*.31,y,w:r.w*.69,h:rowH-8},21,b.emphasis,col)
          } else {
            const headH=Math.min(rowH*.38,68)
            cardLabel('title',{x,y,w:step-28,h:headH},24,true,t.accent)
            cardLabel('body',{x,y:y+headH,w:step-28,h:rowH-headH-6},20,b.emphasis,col)
          }
        })
        break
      }
      case 'table': {
        const rows=[b.headers,...b.rows]
        const units=b.headers.map((_,j)=>Math.sqrt(Math.max(3,...rows.map(row=>length(row[j]!)))))
        const widths=units.map(u=>r.w*u/units.reduce((a,b)=>a+b,0))
        const h=Math.min(rows.length*56,r.h)
        if(h/rows.length<25) throw new PageIssue(slide.slideId,'TABLE_DENSE','表格行数过多，请拆页')
        parts.push({...r,y:r.y+(r.h-h)/2,h,kind:'table',rows,widths,size:Math.min(20,Math.floor(h/rows.length*.54)),color:base.accent,stripe:defense?'F8EFF1':minimal?'F4F4F4':tech?'DEEEEC':'EDF3FA'})
        break
      }
      case 'image': {
        const dim=imageSize(Buffer.from(b.data.split(',')[1]!,'base64'))
        requireValid(dim.type==='jpg'||dim.type==='png','IMAGE','只支持 JPEG、PNG')
        const ratio=Math.min(r.w/dim.width,r.h/dim.height)
        const w=dim.width*ratio, h=dim.height*ratio
        parts.push({kind:'image',x:r.x+(r.w-w)/2,y:r.y+(r.h-h)/2,w,h,data:b.data,alt:b.alt})
        break
      }
      case 'chart': {
        const amount=b.unit ? b.metric+'（'+b.unit+'）' : b.metric
        label({...r,h:39},amount,19,true,t.ink)
        if (r.h<200 || r.w/b.labels.length<43 || b.labels.some(s=>length(s)*14>r.w/b.labels.length-5)) {
          throw new PageIssue(slide.slideId,'CHART_DENSE','图表过密，请精简类别名或减少类别')
        }
        parts.push({...r,y:r.y+45,h:r.h-45,kind:'chart',chart:b,ink:t.ink,color:b.emphasis?t.ink:t.accent})
      }
    }
    for(let j=start;j<parts.length;j++){
      const part=parts[j]!
      part.ownerBlockId=b.blockId
    }
  })
  checkRects(slide.slideId,parts)
  return {slide,style:t,design,panels,background:bg,parts,boxes,repairs:[]}
}
