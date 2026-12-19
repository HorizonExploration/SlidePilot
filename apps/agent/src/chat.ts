import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ConversationStore, type Conversation } from './conversation.ts'
import { createAsk, modelFromEnv, type Ask, type Model } from './model.ts'
import { plan, generatePage } from './generation.ts'
import { AgentError, deckSchema, generateSchema, maxGeneratedPages, parse, requireValid, settingsSchema,
  type PagePlan, type Slide, type Source } from './protocol.ts'
import { chooseTheme, themes } from './layout.ts'
import { typeset } from './typst.ts'
import { describe, exportDeck } from './export.ts'
import { searchPapers } from './research.ts'

export const help=[
  '输入主题、场景和页数，例如「做一份关于多模态大模型的组会汇报，15 页，20 分钟」。',
  '先看大纲，直接说修改要求，输入「确认大纲」开始生成。中断后用 /confirm 继续。',
  '生成后可说「第 5 页展开讲解」「把第 8 页改成表格」「整体换成学术汇报风格」「导出最终 PPT」。',
  '/load 文件路径  载入 TXT、Markdown 或 slides.json    /add 文字  添加素材',
  '/web off 或 /web on  关闭或开启论文检索    /search 关键词  补充论文摘要    /sources  查看来源',
  '/outline  查看大纲    /show 页码  查看并选中一页    /theme 学术汇报|项目展示|极简组会|论文答辩',
  '/undo  撤销    /export  导出    /status  进度    /resume [会话ID]  恢复    /new  新建    /exit  退出'
].join('\n')

const numerals='零一二三四五六七八九'
function numberOf(raw:string):number {
  const s=raw.replaceAll('两','二')
  if(/^\d+$/.test(s)) return Number(s)
  if(s==='十') return 10
  if(s.includes('十')){
    const [first,last]=s.split('十')
    return (first?numerals.indexOf(first):1)*10+(last?numerals.indexOf(last):0)
  }
  return numerals.indexOf(s)
}
const amount='(\\d+|[零一二三四五六七八九十两]+)'
const indexPattern=new RegExp('第\\s*'+amount+'\\s*页')
export function requestedCount(line:string, current?:number){
  const text=line.replace(/第\s*[\d零一二三四五六七八九十两]+\s*页/g,'')
  const delta=text.match(new RegExp('(增加|新增|追加|加上|添加|加|插入|扩充|删除|删掉|减少|减去|删)\\s*'+amount+'\\s*页'))
  const total=text.match(new RegExp(amount+'\\s*页'))
  const count=current && delta ? current+(/删|减/.test(delta[1]!)?-1:1)*numberOf(delta[2]!) :
    total?numberOf(total[1]!):current??10
  requireValid(count>=1 && count<=maxGeneratedPages,'PAGE_COUNT','请指定 1 至 '+maxGeneratedPages+' 页')
  return count
}
function layoutFor(line:string, original:PagePlan['layout']):PagePlan['layout']{
  if(/架构图|分层图/.test(line)) return 'architecture'
  if(/流程图|步骤图/.test(line)) return 'flow'
  if(/大数字|指标页/.test(line)) return 'metrics'
  if(/代码页/.test(line)) return 'code'
  if(/公式页/.test(line)) return 'formula'
  if(/表格|对比表/.test(line)) return 'table'
  if(/双栏|两栏|左右对比/.test(line)) return 'slide-two-col'
  if(/卡片/.test(line)) return 'card-grid'
  if(/柱状图|折线图|图表/.test(line)) return 'chart'
  if(/列表|分点/.test(line) || (original==='text' && /展开|详细|扩充/.test(line))) return 'list'
  if(/纯文本|正文/.test(line)) return 'text'
  return original
}
function summary(s:Conversation){
  const count=s.outline?.pages.length??s.deck.slides.length
  return [themes[s.theme??'academic'].label,s.deck.sources.length+' 份素材',
    '已生成 '+s.deck.slides.length+'/'+count+' 页','论文检索'+(s.web?'开启':'关闭')].join(' · ')
}
function outlineText(s:Conversation){
  const pages=s.outline?.pages??s.deck.slides.map(p=>({title:p.title,layout:p.blocks[0]!.type,goal:'',sourceIds:p.sourceIds}))
  const progress=s.deck.slides.length
  return [summary(s),...pages.map((p,i)=>(i+1)+'. '+p.title+' ['+p.layout+'] '+p.goal+' ('+p.sourceIds.join(', ')+')'),
    !pages.length?'请先描述需求。':progress===pages.length?'用 /show 页码 查看内容，或输入「导出最终 PPT」。':
    progress?'输入 /confirm 从第 '+(progress+1)+' 页继续。':'可直接修改大纲，或输入「确认大纲」逐页生成。'].join('\n')
}
function sourceText(sources:Source[]){
  return sources.map(s=>s.sourceId+'  '+(s.title??s.text.slice(0,70))+(s.url?'\n  '+s.url:'')).join('\n')||'暂无素材。'
}
function show(slide:Slide,n:number){
  return ['第 '+n+' 页  '+slide.title,...slide.blocks.map(describe),'来源 '+slide.sourceIds.join('、')].join('\n')
}
function request(s:Conversation,count:number){
  return parse(generateSchema,{mode:'generate',projectId:'chat',requestId:randomUUID(),baseRevision:0,
    pageCount:count,sources:s.deck.sources,instruction:s.instruction})
}
function settings(s:Conversation){
  return settingsSchema.parse({preferences:themes[s.theme??'academic'].brief})
}
type Options={
  model?:Model, search?:(query:string)=>Promise<Source[]>, outputRoot?:string, progress?:(message:string)=>void
}
export class ChatSession {
  #store:ConversationStore
  #root:string
  #ask:Ask
  #search:(query:string)=>Promise<Source[]>
  #log:(message:string)=>void
  constructor(options:Options={}){
    this.#root=options.outputRoot??'output'
    this.#store=new ConversationStore(this.#root)
    this.#ask=createAsk(options.model??modelFromEnv(),false,new AbortController().signal)
    this.#search=options.search??searchPapers
    this.#log=options.progress??(()=>{})
  }
  get id(){ return this.#store.id }
  get state(){ return structuredClone(this.#store.value) }

  async #retry<T>(run:(feedback?:string)=>Promise<T>){
    try { return await run() }
    catch(e){
      if(!(e instanceof AgentError && e.repairable)) throw e
      this.#log('检查未通过，正在重试。'+e.message)
      return run(e.code+' '+e.message)
    }
  }
  async #papers(query:string,existing:Source[]){
    this.#log('正在检索公开论文 · '+query)
    const papers=(await this.#search(query)).filter(p=>!existing.some(s=>s.sourceId===p.sourceId))
    requireValid(papers.length,'SEARCH','检索结果已在素材中。')
    this.#log(sourceText(papers))
    return [...existing,...papers]
  }
  async #plan(line:string) {
    const s=this.state
    const current=s.outline
    const count=requestedCount(line,current?.pages.length)
    requireValid(line.length<=2000,'INPUT','需求请控制在 2000 字以内，长资料用 /load 载入。')
    if(!current){
      s.instruction=line
      s.theme??=chooseTheme(undefined,line)
    }
    if(!s.deck.sources.length){
      requireValid(s.web,'NO_SOURCE','论文检索已关闭，请用 /load 或 /add 提供素材。')
      this.#log('正在提取检索关键词…')
      const {query}=await this.#ask('plan',
        '仅提取公开学术主题的英文检索词，建议二至五个词，省略页数、时长、个人信息、机构和私有数据。没有明确公开主题时返回空字符串。',
        {topic:line},z.strictObject({query:z.string().max(120).regex(/^[a-zA-Z0-9 .-]*$/)}))
      requireValid(query.trim(),'NO_SOURCE','请用 /load 或 /add 提供项目资料，或指定公开的研究主题。')
      s.deck.sources=await this.#papers(query.trim(),[])
    }
    this.#log('正在规划 '+count+' 页大纲…')
    const req=request(s,count)
    s.outline=await this.#retry(feedback=>plan(req,settings(s),this.#ask,feedback,
      current?{previous:current,change:line}:undefined))
    await this.#store.save(s)
    return outlineText(s)
  }
  async #generate(){
    const s=this.state
    const pages=s.outline?.pages
    requireValid(pages,'OUTLINE','请先输入制作需求。')
    requireValid(s.deck.slides.length<pages.length,'COMPLETE','已经生成完毕。可修改页面或输入 /export。')
    const req=request(s,pages.length)
    const start=s.deck.slides.length
    for(let i=start;i<pages.length;i++){
      this.#log('生成 '+(i+1)+'/'+pages.length+' · '+pages[i]!.title)
      const next=await this.#retry(async feedback=>{
        const slide=await generatePage(req,pages[i]!,i,settings(s),this.#ask,feedback)
        typeset({slides:[...s.deck.slides,slide],sources:req.sources},s.theme??'academic')
        return slide
      })
      s.deck.slides.push(next)
      await this.#store.save(s,i===start)
    }
    return '生成完成。'+outlineText(s)
  }

  async #edit(n:number,line:string){
    const s=this.state
    const old=s.deck.slides[n-1]
    requireValid(old,'PAGE','页码超出范围。')
    const title=line.match(/标题(?:改为|改成|换成|设为)\s*[“"]?(.+?)[”"]?[。！]?$/)?.[1]
    const previous=s.outline?.pages[n-1]
    const first=old.blocks.find(b=>b.type!=='image')?.type??'text'
    const page:PagePlan={title:title??old.title,...(old.chapter && {chapter:old.chapter}),goal:previous?.goal??old.title,
      layout:layoutFor(line,first),sourceIds:old.sourceIds}
    if(title){
      old.title=title
    }else{
      const extra=Array.from(line.matchAll(/@([A-Za-z0-9_.:-]+)/g),m=>m[1]!)
      requireValid(extra.every(id=>s.deck.sources.some(source=>source.sourceId===id)),
        'UNKNOWN_SOURCE','未找到指定的素材，请用 /sources 核对 ID。')
      page.sourceIds=[...new Set([...old.sourceIds,...extra])]
      requireValid(page.sourceIds.length<=10,'INPUT','每页最多引用 10 份素材。')
      requireValid(first!=='slide-cover' || page.layout==='slide-cover','LAYOUT','请保留封面版式。')
      s.instruction||='根据现有文稿和素材修改指定页面。'
      const req=request(s,1)
      this.#log('正在修改第 '+n+' 页…')
      const slide=await this.#retry(async feedback=>{
        const next=await generatePage(req,page,n-1,settings(s),this.#ask,feedback,{previous:old,change:line})
        next.slideId=old.slideId
        const textBlocks=old.blocks.filter(b=>b.type!=='image')
        next.blocks.forEach((b,i)=>{
          b.blockId=textBlocks[i]?.blockId??'chat-'+randomUUID()
          b.emphasis=textBlocks[i]?.emphasis??false
        })
        next.blocks.unshift(...old.blocks.filter(b=>b.type==='image'))
        if(old.notes) next.notes=old.notes
        typeset({slides:s.deck.slides.with(n-1,next),sources:req.sources},s.theme??'academic')
        return next
      })
      s.deck.slides[n-1]=slide
    }
    if(s.outline) s.outline.pages[n-1]=page
    s.focus=n
    typeset(s.deck,s.theme??'academic')
    await this.#store.save(s)
    return show(s.deck.slides[n-1]!,n)
  }

  async send(input:string):Promise<string>{
    const line=input.trim()
    if(!line) return ''
    const s=this.state
    const [cmd,...rest]=line.split(/\s+/)
    const arg=rest.join(' ')
    const plain=line.replace(/[\s。！!]/g,'')
    if(cmd==='/help'||plain==='帮助') return help
    if(cmd==='/status') return summary(s)+'\n会话 ID '+this.id
    if(cmd==='/sources') return sourceText(s.deck.sources)
    if(cmd==='/new'||plain==='新建') {
      this.#store.reset()
      return '已新建会话。'+summary(this.state)
    }
    if(cmd==='/resume'){
      const id=await this.#store.resume(arg)
      return '已恢复 '+id+'，后续更改将另存为新会话。\n'+outlineText(this.state)
    }
    if(cmd==='/undo'||/^(撤销|撤回)(上一步|上次修改)?$/.test(plain)){
      await this.#store.undo()
      return '已撤销。\n'+outlineText(this.state)
    }
    if(cmd==='/web'){
      requireValid(['on','off'].includes(arg),'INPUT','请输入 /web on 或 /web off')
      s.web=arg==='on'
      await this.#store.save(s)
      return summary(s)+'。生成内容仍使用已配置的模型 API。'
    }
    if(cmd==='/load'||cmd==='/add'||cmd==='/search'){
      requireValid(arg,'INPUT','请在命令后提供文件路径、素材文字或检索词。')
      if(cmd==='/search'){
        requireValid(s.web,'SEARCH','论文检索已关闭。')
        s.deck.sources=await this.#papers(arg,s.deck.sources)
      }else{
        const path=line.slice(cmd.length).trim().replace(/^"(.*)"$|^'(.*)'$/,'$1$2')
        const ext=cmd==='/load'?extname(path).toLowerCase():'.txt'
        requireValid(['.json','.txt','.md'].includes(ext),'INPUT','支持 UTF-8 的 .txt、.md 和 slides.json。')
        const raw=cmd==='/load'?(await readFile(path,'utf8')).replace(/^\uFEFF/,''):line.slice(cmd.length).trim()
        if(ext==='.json'){
          requireValid(!s.deck.sources.length && !s.outline,'INPUT','请先用 /new 新建会话，再载入已有文稿。')
          s.deck=parse(deckSchema,JSON.parse(raw))
        }else{
          const chunks=raw.trim().match(/[\s\S]{1,6000}/gu)?.filter(t=>t.trim())
          requireValid(chunks?.length,'INPUT','素材不能为空。')
          const id='notes-'+randomUUID().slice(0,8)
          s.deck.sources.push(...chunks.map((text,i)=>({sourceId:id+'-'+(i+1),text})))
        }
      }
      requireValid(s.deck.sources.length<=64,'INPUT','素材超过 64 段，请缩短资料。')
      await this.#store.save(s)
      return summary(s)+(s.deck.slides.length?'。用 /sources 查看编号，改页时可用 @素材ID 补充引用。':s.outline?'。请描述大纲调整要求，以纳入新资料。':'。请输入制作需求。')
    }
    if(cmd==='/outline'||/^(查看|显示)?大纲$/.test(plain)) return outlineText(s)
    if(cmd==='/confirm'||/^(确认(大纲)?([，,]?(开始)?生成|制作)?|开始生成|继续(生成)?|生成(全文|正文|PPT|幻灯片)?)$/i.test(plain)) return this.#generate()
    if(cmd==='/export'||/^(请|帮我|请帮我)?导出(最终|完整)?(版)?(PPTX?|幻灯片|成品|演示文稿)?$/i.test(plain)){
      requireValid(s.deck.slides.length && (!s.outline || s.outline.pages.length===s.deck.slides.length),
        'INCOMPLETE','请先用 /confirm 完成生成。')
      const out=await exportDeck(s.deck,{theme:s.theme,outputRoot:this.#root,outline:s.outline})
      return 'PowerPoint  '+out.pptx+'\nPDF  '+out.pdf
    }
    if(cmd==='/theme'||/^(请|帮我)?(整体|全部|全局|整套|把主题|将主题|主题|风格)?(改为|换成|改成|切换到|使用|设为)(学术汇报|学术|极简组会|极简|组会|项目展示|项目汇报|论文答辩|答辩)(风格|主题)?$/.test(plain)){
      const name=cmd==='/theme'?arg:plain
      requireValid(name,'THEME','请输入主题名。')
      s.theme=/学术|极简|组会|项目展示|项目汇报|答辩/.test(name)?chooseTheme(undefined,name):chooseTheme(name)
      if(s.deck.slides.length) typeset(s.deck,s.theme)
      await this.#store.save(s)
      return '当前主题为'+themes[s.theme].label+'。'
    }
    if(cmd==='/show'||/^(查看|显示|看看|打开)?第\s*[\d一二三四五六七八九十两]+\s*页$/.test(plain)){
      const n=numberOf(cmd==='/show'?arg:plain.match(indexPattern)![1]!)
      const slide=s.deck.slides[n-1]
      requireValid(slide,'PAGE','尚未生成该页。用 /outline 查看大纲。')
      s.focus=n
      await this.#store.save(s,false)
      return show(slide,n)
    }
    requireValid(!line.startsWith('/'),'INPUT','未知命令，输入 /help 查看用法。')
    if(s.deck.slides.length){
      const match=line.match(indexPattern)
      const n=match?numberOf(match[1]!):s.focus
      requireValid(n,'PAGE','请指定要修改的页码，或用 /new 开始新任务。')
      requireValid(!/第.+页.*第.+页/.test(line),'PAGE','每次请指定一页。')
      return this.#edit(n,line)
    }
    return this.#plan(line)
  }
}
