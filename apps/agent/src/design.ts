import { citation } from './memory/catalog.ts'
import type { Slide, Source } from './protocol.ts'
import { requireValid } from './protocol.ts'

export const themes = {
  academic: { label:'学术汇报', accent:'174E99', ink:'142E52', muted:'46607C', paper:'FFFFFF',
    cover:'FFFFFF', coverInk:'123C76', margin:56, ratio:.61,
    brief:'学术会议。用研究问题、方法、证据、结论组织章节。方法用流程或公式，结果用图表与简短解读，保留比较基线、条件和局限。' },
  technology:{ label:'项目展示', accent:'006B64', ink:'0B3144', muted:'345769', paper:'F0F7F6',
    cover:'102E43', coverInk:'FFFFFF', margin:54, ratio:.64,
    brief:'项目展示。按使用问题、产品运作、验证结果组织。突出真实使用场景。用 architecture 展示系统，用 flow 说明操作，用 metrics 强调已有的关键指标，结尾说明下一步。' },
  minimal:{ label:'极简组会', accent:'161616', ink:'141414', muted:'515151', paper:'FFFFFF',
    cover:'FFFFFF', coverInk:'151515', margin:74, ratio:.57,
    brief:'研究组会。一页只讨论一个具体问题。用单一图表、代码或实例展开讨论，标题可用问句。最后指出尚待验证的问题。' },
  defense:{ label:'论文答辩', accent:'81213C', ink:'2B2028', muted:'654A55', paper:'FFFEFC',
    cover:'FFFEFC', coverInk:'FFFFFF', margin:48, ratio:.61,
    brief:'论文答辩。封面保留材料明确给出的作者、导师、机构与日期。保证章节连贯，依次阐明问题、研究路线、实验验证、贡献和局限。' }
}
export type Theme=keyof typeof themes
export type Style=typeof themes[Theme]
const aliases:Record<string,Theme>={project:'technology',项目展示:'technology',项目汇报:'technology',学术汇报:'academic',极简组会:'minimal',论文答辩:'defense',极简:'minimal',组会:'minimal',答辩:'defense',学术:'academic'}
export function chooseTheme(name?:string,instruction=''):Theme{
  if(name && name!=='auto'){
    if(Object.hasOwn(aliases,name)) return aliases[name]!
    requireValid(Object.hasOwn(themes,name),'THEME','可选学术汇报、项目展示、极简组会、论文答辩')
    return name as Theme
  }
  const explicit=instruction.match(/(?:采用|切换到|选择|使用|换成|改成|改为|主题为|风格为|指定)\s*(?:「|“|的)?(项目展示|项目汇报|极简组会|学术汇报|论文答辩|academic|technology|project|minimal|defense)/i)
  if(explicit) return chooseTheme(explicit[1]!.toLowerCase())
  if(/答辩|开题|毕业设计/.test(instruction)) return 'defense'
  if(/项目(?:展示|汇报|介绍|演示|路演|发布|报告)|产品(?:演示|介绍|展示|发布|汇报)|技术展示|路演|项目进展/.test(instruction)) return 'technology'
  if(/极简|组会|短会/.test(instruction)) return 'minimal'
  return 'academic'
}

function purpose(s:Slide,last:boolean){
  const type=s.blocks[0]!.type
  if(type==='slide-cover') return 'cover'
  if(/^(目录|议程|汇报提纲|报告提纲|研究内容概览)/.test(s.title)) return 'agenda'
  if(/^(致谢|谢谢|感谢)/.test(s.title)) return 'thanks'
  if(s.blocks.length===1 && type==='text' && /^(第.+章|第.+部分|章节)/.test(s.title)) return 'section'
  if(type==='image') return 'exhibit'
  if(last && ['list','text','slide-two-col','card-grid'].includes(type)) return 'closing'
  if(type==='text' && s.blocks.length===1) return 'statement'
  if(type==='slide-two-col') return 'comparison'
  if(type==='card-grid') return 'topics'
  return type
}
export type Role=ReturnType<typeof purpose>
export type Design={
  arrange?:'above'|'below'|'beside',
  referenceCase?:NonNullable<ReturnType<typeof citation>> & {reason:string},
  theme:Theme,role:Role,template:string,chapter:string,chapters:string[],total:number,
  variant:number,dark:boolean,figure:number,table:number,caption:string,reference:string
}
const chapterFor=(role:Role)=>({
  cover:'',agenda:'研究背景',flow:'研究方法',architecture:'研究方法',formula:'研究方法',code:'研究方法',
  metrics:'实验结果',chart:'实验结果',table:'实验结果',exhibit:'实验结果',
  closing:'总结展望',thanks:'总结展望'
} as Partial<Record<Role,string>>)[role]

// Decide the entire sequence before allocating any rectangles. Preserve the
// requested component types and text, including during a theme-only switch.
export function designPages(slides:Slide[],theme:Theme,sources:Source[]=[]):Design[]{
  let chapter='研究背景',figure=0,table=0
  const plans=slides.map<Design>((s,i)=>{
    const role=purpose(s,i===slides.length-1)
    chapter=role==='cover'?'':s.chapter||chapterFor(role)||chapter||(theme==='technology'?'使用场景':'研究背景')
    const graph=s.blocks.some(b=>['chart','image','architecture','flow'].includes(b.type))
    const tab=s.blocks.some(b=>b.type==='table')
    if(graph) figure++
    if(tab) table++
    const names=s.sourceIds.map(id=>sources.find(s=>s.sourceId===id)?.title??id)
    const reference=names.join('、').length<=48 ? names.join('、') : names[0]!.slice(0,40)+'…'
    return {theme,role,reference,template:'',chapter,chapters:[] as string[],total:slides.length,
      variant:0,dark:false,figure,table,caption:tab?'表 '+table:graph?'图 '+figure:''}
  })
  const chapters=[...new Set(plans.map(p=>p.chapter).filter(Boolean))]
  const dark=new Set<number>()
  if(theme==='technology'){
    const goal=Math.round(slides.length*.4)
    const candidates=['cover','closing','thanks','section','architecture','metrics','flow','statement','comparison','topics','list','chart']
    for(const role of candidates) plans.forEach((p,i)=>{
      if(p.role!==role || (dark.size>=goal && role!=='cover')) return
      if((dark.has(i-1)||dark.has(i+1)) && !['cover','closing','thanks','section'].includes(role)) return
      dark.add(i)
    })
  }
  const uses=new Map<Role,number>()
  for(const [i,p] of plans.entries()){
    const n=uses.get(p.role)??0
    uses.set(p.role,n+1)
    const hint=slides[i]!.designHint
    const reference=hint?.theme===theme?citation(hint.caseId,theme):undefined
    if(reference && hint) p.referenceCase={...reference,reason:hint.reason}
    if(reference && hint?.arrange) p.arrange=hint.arrange
    p.variant=(reference && hint?.variant!==undefined)?hint.variant:n%2
    p.dark=dark.has(i)
    const start=Math.min(Math.max(chapters.indexOf(p.chapter)-2,0),Math.max(0,chapters.length-5))
    p.chapters=chapters.slice(start,start+5)
    p.template=[theme,p.role,p.dark?'dark':'light',p.variant?'alternate':'primary'].join('/')
  }
  return plans
}
export function designReview(pages:{design:Design,background:string}[]){
  const warnings:string[]=[]
  const dark=pages.filter(p=>p.design.dark).length
  const theme=pages[0]?.design.theme
  const templates=pages.map(p=>p.design.template)
  for(const [i,p] of pages.entries()){
    if(i>=2 && p.design.role===pages[i-1]!.design.role && p.design.role===pages[i-2]!.design.role)
      warnings.push('第 '+(i-1)+' 至 '+(i+1)+' 页连续采用同类内容，可改用比较、实例或图示。')
    if(p.design.theme!==theme) warnings.push('第 '+(i+1)+' 页主题不一致')
  }
  if(theme==='technology' && pages.length>=6 && (dark/pages.length<.3 || dark/pages.length>.5))
    warnings.push('项目展示深色页占比超出建议区间，建议检查页面节奏。')
  if(pages.length>1 && pages[0]!.design.role!=='cover') warnings.push('首页不是独立封面，已保留原内容。')
  return {templates,darkPages:dark,warnings}
}
