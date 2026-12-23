import { ProjectSession } from './project.ts'
import { migrateDeck,toDeck } from './protocol.ts'
import { embeddingFromEnv } from './memory/catalog.ts'
import { MemoryManager } from './memory.ts'
import { memoryCommand, memoryHelp } from './memory/commands.ts'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ConversationStore, type Conversation } from './conversation.ts'
import { createAsk, modelFromEnv, type Ask, type Model } from './model.ts'
import { planPresentation, routeFollowup } from './intent.ts'
import { generatePage } from './generation.ts'
import { AgentError, deckSchema, generateSchema, parse, requireValid, settingsSchema,
  type PagePlan, type Slide, type Source } from './protocol.ts'
import { chooseTheme, themes, type Theme } from './layout.ts'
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
  '局部修改会先显示差异，输入 /confirm 保存或 /cancel 放弃。含多个组件时可明确输入「第 2 页重做整页」。',
  memoryHelp,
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
function summary(s:Conversation){
  const count=s.outline?.pages.length??s.deck.slides.length
  return [s.theme?themes[s.theme].label:'主题待定',s.deck.sources.length+' 份素材',
    '已生成 '+s.deck.slides.length+'/'+count+' 页','论文检索'+(s.web?'开启':'关闭')].join(' · ')
}
function outlineText(s:Conversation){
  delete s.pending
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
  model?:Model, memory?:MemoryManager, search?:(query:string)=>Promise<Source[]>, outputRoot?:string, progress?:(message:string)=>void
}
export class ChatSession {
  #store:ConversationStore
  #root:string
  #model:Model
  #pending?:{session:ProjectSession,confirm:{requestId:string,draftId:string,renderId:string,baseRevision:number},n:number,blobs:Map<string,string>}
  #ask:Ask
  #memory:MemoryManager
  #search:(query:string)=>Promise<Source[]>
  #log:(message:string)=>void
  constructor(options:Options={}){
    this.#root=options.outputRoot??'output'
    this.#store=new ConversationStore(this.#root)
    this.#model=options.model??modelFromEnv()
    this.#memory=options.memory??new MemoryManager(this.#root,embeddingFromEnv())
    this.#ask=createAsk(this.#model,false,new AbortController().signal)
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
    requireValid(line.length<=2000,'INPUT','需求请控制在 2000 字以内，长资料用 /load 载入。')
    if(!current) s.instruction=line
    if(!s.deck.sources.length){
      requireValid(s.web,'NO_SOURCE','论文检索已关闭，请用 /load 或 /add 提供素材。')
      this.#log('正在提取检索关键词…')
      const {query}=await this.#ask('plan',
        '仅提取公开学术主题的英文检索词，建议二至五个词，省略页数、时长、个人信息、机构和私有数据。没有明确公开主题时返回空字符串。',
        {topic:line},z.strictObject({query:z.string().max(120).regex(/^[a-zA-Z0-9 .-]*$/)}))
      requireValid(query.trim(),'NO_SOURCE','请用 /load 或 /add 提供项目资料，或指定公开的研究主题。')
      s.deck.sources=await this.#papers(query.trim(),[])
    }
    this.#log('正在理解需求、选择主题并规划大纲…')
    const result=await this.#retry(feedback=>planPresentation(this.#ask,{
      instruction:s.instruction,sources:s.deck.sources,currentTheme:s.theme,
      designMemory:this.#memory.planning(s.themeLocked?s.theme:undefined,line),
      lockedTheme:s.themeLocked?s.theme:undefined,
      ...(current && {previous:current,change:line})
    },feedback))
    if(result.action==='clarify') return this.#clarify(line,result.question)
    if(result.action==='theme') return this.#theme(result.theme)
    if(result.action==='confirm') return this.#generate()
    s.theme=result.theme
    s.outline={pages:result.pages}
    delete s.pending
    await this.#store.save(s)
    return outlineText(s)
  }
  async #clarify(input:string,question:string){
    const s=this.state
    s.pending={input,question}
    await this.#store.save(s,false)
    return question
  }
  async #theme(theme:Theme,locked=true){
    const s=this.state
    s.theme=theme
    s.themeLocked=locked
    delete s.pending
    if(s.deck.slides.length) typeset(s.deck,theme)
    await this.#store.save(s)
    return '当前主题为'+themes[theme].label+'。'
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
        const slide=await generatePage(req,pages[i]!,i,settings(s),this.#ask,feedback,undefined,
          {memory:this.#memory,theme:s.theme??'academic'})
        typeset({slides:[...s.deck.slides,slide],sources:req.sources},s.theme??'academic')
        return slide
      })
      s.deck.slides.push(next)
      await this.#store.save(s,i===start)
    }
    return '生成完成。'+outlineText(s)
  }

  async #edit(n:number,line:string,change:{layout?:PagePlan['layout'],theme?:Theme,title?:string,rewrite:boolean}){
    const s=this.state
    const old=s.deck.slides[n-1]
    requireValid(old,'PAGE','页码超出范围。')
    const before=structuredClone(old)
    const {title,rewrite}=change
    delete s.pending
    if(change.theme){
      s.theme=change.theme
      s.themeLocked=true
    }
    const cards=old.blocks.filter(b=>b.type==='card-grid')
    const columns=line.match(/(?:改成|改为|调整为|设为)\s*([一二两三1-3])\s*列/)
    const emphasis=line.match(/取消加粗|加粗|突出显示/)
    const explicit=/重做整页|重新生成整页|重写整页/.test(line)
    if(rewrite&&!explicit&&(columns||emphasis||(/卡片/.test(line)&&cards.length))){
      const candidates=columns||/卡片/.test(line)?cards:old.blocks
      requireValid(candidates.length===1,'NEEDS_SELECTION','请指定唯一的组件')
      const b=candidates[0]!
      const {document,blobs}=migrateDeck(s.deck,{projectId:'chat',theme:s.theme})
      const session=new ProjectSession(document,{blobs,model:this.#model})
      const requestId=randomUUID()
      try{
        const command=line.replace(indexPattern,'').trim()
        const draft=await session.run({schema:'slidepilot.task/1',projectId:'chat',requestId,baseRevision:0,
          mode:'edit',origin:{client:'cli'},target:{slideId:old.slideId,blockId:b.blockId},
          intent:{kind:'instruction',text:command},constraints:{preserveText:!!columns||!!emphasis,
            preserveNumbers:true,preserveOtherBlocks:true}})
        requireValid('draftId' in draft,'INVALID_DRAFT','未产生草稿')
        const {draftId,renderId}=draft
        this.#pending={session,n,blobs,confirm:{requestId,draftId,renderId,baseRevision:0}}
        return draft.changes.map(c=>c.blockId+'.'+c.field+' '+c.before+' → '+c.after).join('\n')+
          '\n输入 /confirm 确认，或 /cancel 放弃修改。'
      }catch(error){session.close();throw error}
    }
    requireValid(!rewrite||explicit||old.blocks.filter(b=>b.type!=='image').length<=1||/^第\s*[\d一二三四五六七八九十两]+\s*页标题/.test(line),
      'NEEDS_SELECTION','此页包含多个组件，请选定组件或明确输入“重做整页”')
    const previous=s.outline?.pages[n-1]
    const first=old.blocks.find(b=>b.type!=='image')?.type??'text'
    const page:PagePlan={title:title??old.title,...(old.chapter && {chapter:old.chapter}),goal:previous?.goal??old.title,
      layout:change.layout??first,sourceIds:old.sourceIds}
    if(!rewrite){
      requireValid(title && !change.layout,'INPUT','请说明需要修改的标题或正文。')
      old.title=title
    }else{
      const extra=Array.from(line.matchAll(/@([A-Za-z0-9_.:-]+)/g),m=>m[1]!)
      requireValid(extra.every(id=>s.deck.sources.some(source=>source.sourceId===id)),
        'UNKNOWN_SOURCE','未找到指定的素材，请用 /sources 核对 ID。')
      page.sourceIds=[...new Set([...old.sourceIds,...extra])]
      requireValid(page.sourceIds.length<=10,'INPUT','每页最多引用 10 份素材。')
      requireValid((first==='slide-cover')===(page.layout==='slide-cover'),'LAYOUT','请保留封面版式。')
      s.instruction||='根据现有文稿和素材修改指定页面。'
      const req=request(s,1)
      this.#log('正在修改第 '+n+' 页…')
      const slide=await this.#retry(async feedback=>{
        const next=await generatePage(req,page,n-1,settings(s),this.#ask,feedback,{previous:old,change:line},
          {memory:this.#memory,theme:s.theme??'academic'})
        next.slideId=old.slideId
        for(const b of next.blocks)b.blockId='chat-'+randomUUID()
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
    try { this.#memory.edit(s.theme??'academic',before,s.deck.slides[n-1]!) }
    catch { this.#log('页面已保存，未能写入修改记录。') }
    return show(s.deck.slides[n-1]!,n)
  }

  async send(input:string):Promise<string>{
    const line=input.trim()
    if(!line) return ''
    const s=this.state
    const [cmd,...rest]=line.split(/\s+/)
    const arg=rest.join(' ')
    const plain=line.replace(/[\s。！!]/g,'')
    if(this.#pending){
      const {session,confirm,n,blobs}=this.#pending
      if(session.status(confirm.requestId).events.at(-1)?.state==='expired'){
        session.close()
        this.#pending=undefined
        throw new AgentError('EXPIRED','草稿已过期，请重新发起修改')
      }
      if(cmd==='/cancel'||plain==='取消'){
        session.cancel(confirm.requestId)
        session.close()
        this.#pending=undefined
        return '已取消修改。'
      }
      requireValid(cmd==='/confirm'||plain==='确认','ACTIVE','请先 /confirm 或 /cancel')
      const doc=session.confirm(confirm)
      const updated=toDeck(doc,blobs)
      delete s.pending
      const before=s.deck.slides[n-1]!
      s.deck=updated
      s.focus=n
      await this.#store.save(s)
      session.close()
      this.#pending=undefined
      try { this.#memory.edit(s.theme??'academic',before,updated.slides[n-1]!) }
      catch { this.#log('页面已保存，未能写入修改记录。') }
      return show(updated.slides[n-1]!,n)
    }
    if(line.startsWith('/')){
      const reply=await memoryCommand(this.#memory,s,this.#model,line)
      if(reply!==undefined) return reply
    }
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
      if(name==='auto'){
        delete s.themeLocked
        if(!s.outline && !s.deck.slides.length) delete s.theme
        await this.#store.save(s)
        return '已解除主题锁定。'
      }
      return this.#theme(cmd==='/theme'?chooseTheme(name):chooseTheme(undefined,name))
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
    const message=s.pending?[s.pending.input,'待澄清问题：'+s.pending.question,'用户补充：'+line].join('\n'):line
    requireValid(message.length<=2000,'INPUT','需求过长，请精简，或使用 /new 重新开始。')
    if(!s.deck.slides.length) return this.#plan(message)

    // Preserve offline component edits before the model-based follow-up router.
    const pageMatch=message.match(indexPattern)
    const n=pageMatch?numberOf(pageMatch[1]!):s.focus
    const page=n?s.deck.slides[n-1]:undefined
    if(!s.pending&&n&&page&&!/重做整页|重新生成整页|重写整页/.test(message)){
      const local=/(?:改成|改为|调整为|设为)\s*[一二两三1-3]\s*列|加粗|突出显示/.test(message)
      if(local){
        requireValid(!/第.+页.*第.+页/.test(message),'NEEDS_SELECTION','请一次只选择一个组件')
        return this.#edit(n,message,{rewrite:true})
      }
      if(page.blocks.filter(b=>b.type!=='image').length>1&&/简短|精简|缩短/.test(message))
        throw new AgentError('NEEDS_SELECTION','请选定组件或明确输入“重做整页”')
    }
    this.#log('正在理解修改要求…')
    const remaining=(s.outline?.pages.length??s.deck.slides.length)-s.deck.slides.length
    const task=await routeFollowup(this.#ask,message,s.deck.slides,s.theme,s.focus,remaining)
    switch(task.action){
      case 'feedback': return this.send('/'+task.kind+' '+task.page+
        (task.kind==='learn'&&task.scope?' '+task.scope:''))
      case 'clarify': return this.#clarify(message,task.question)
      case 'show': return this.send('/show '+task.page)
      case 'outline': return outlineText(s)
      case 'confirm': return this.#generate()
      case 'export': return this.send('/export')
      case 'theme':
      case 'edit':{
        requireValid(!task.exportAfter || !remaining,'INCOMPLETE','请先用 /confirm 完成生成。')
        const reply=task.action==='theme' ? await this.#theme(task.theme) :
          await this.#edit(task.page,message,task)
        return task.exportAfter&&!this.#pending?reply+'\n'+await this.send('/export'):reply
      }
    }
  }
}
