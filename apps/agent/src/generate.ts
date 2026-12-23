import { embeddingFromEnv } from './memory/catalog.ts'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { parseArgs } from 'node:util'
import { MemoryManager, visualReviewer, modelFromEnv, SlideAgent, AgentError, requireValid, type Deck, type Outline } from './index.ts'
import { chooseTheme,themes } from './layout.ts'
import { typstRenderer } from './typst.ts'
import { createAsk } from './model.ts'
import { planPresentation } from './intent.ts'
import { maxGeneratedPages, parse, generateSchema } from './protocol.ts'
import { loadDocument } from './bundle.ts'
import { exportDeck } from './export.ts'

const demoText='校园图书检索模拟实验。使用同一组100次查询对比优化前后的检索表现。优化前平均耗时80毫秒，优化后平均耗时50毫秒。平均缩短30毫秒，降幅37.5%。两组各命中92次，准确率均为92%。本次没有测试并发请求。'
const demoTask='制作项目展示，介绍校园图书检索的优化效果。首页为封面，第二页用柱状图比较耗时并解读，第三页用表格比较各项结果并说明局限。明确标注是模拟实验。'

async function main(){
  const {values:args}=parseArgs({options:{
    input:{type:'string'},block:{type:'string'},'allow-text':{type:'boolean'},'visual-review':{type:'boolean'},theme:{type:'string'},pages:{type:'string'},output:{type:'string'},
    instruction:{type:'string'},demo:{type:'boolean'},image:{type:'string'},'image-page':{type:'string'}
  }})
  requireValid(args.input||args.demo,'INPUT','请用 --input 指定 Markdown、TXT、slides.json 或编辑请求 JSON')
  const raw=args.input?(await readFile(args.input,'utf8')).replace(/^\uFEFF/,''):demoText
  const data=args.input && extname(args.input).toLowerCase()==='.json' ? JSON.parse(raw) : undefined
  requireValid(!args.input || ['.txt','.md','.json'].includes(extname(args.input).toLowerCase()),'INPUT','仅支持 .txt、.md 和 .json 输入')
  if(args.input && data?.schema){
    requireValid(!args.block&&!args.instruction&&!args.image&&!args.theme&&!args.pages,'INPUT','请通过 ProjectSession 修改正式文稿')
    const {document,blobs}=await loadDocument(args.input)
    const out=await exportDeck(document,{blobs,outputRoot:args.output,
      visualReview:args['visual-review']?visualReviewer(modelFromEnv()):undefined})
    console.log('PowerPoint',out.pptx,'PDF',out.pdf)
    return
  }
  if(args.input && extname(args.input).toLowerCase()==='.json') {
    requireValid(data?.slides || (data?.project && data?.request),'INPUT','需要 slides.json 或包含 project、request 的 JSON 请求')
  }
  const instruction=args.instruction??data?.request?.instruction??(args.demo?demoTask:'将资料整理为中文演示文稿，保留关键证据和结论。')
  let theme=chooseTheme(args.theme,data?instruction:'')
  const memory=new MemoryManager(args.output,embeddingFromEnv())
  let planned
  if(!data && !args.block){
    const fixedCount=args.pages!==undefined?Number(args.pages):args.demo?3:undefined
    requireValid(fixedCount===undefined || Number.isInteger(fixedCount) && fixedCount>=1 && fixedCount<=maxGeneratedPages,
      'PAGE_COUNT','请指定 1 至 '+maxGeneratedPages+' 页')
    const sources=parse(generateSchema.shape.sources,raw.match(/[\s\S]{1,6000}/gu)?.map((text,i)=>({sourceId:'notes-'+(i+1),text})))
    const ask=createAsk(modelFromEnv(),false,new AbortController().signal)
    const brief={designMemory:memory.planning(args.theme && args.theme!=='auto'?theme:undefined,instruction),instruction:parse(generateSchema.shape.instruction,instruction),sources,fixedCount,defaultCount:6,
      lockedTheme:args.theme && args.theme!=='auto'?theme:undefined}
    const result=await planPresentation(ask,brief).catch(e=>{
      if(!(e instanceof AgentError && e.repairable)) throw e
      return planPresentation(ask,brief,e.message)
    })
    requireValid(result.action==='plan','INPUT',result.action==='clarify'?result.question:'请提供完整的制作需求。')
    theme=result.theme
    planned={mode:'generate' as const,projectId:'report',baseRevision:0,requestId:'generate',
      instruction,sources,pageCount:result.pageCount,outline:{pages:result.pages}}
    console.log('已选择',themes[theme].label,result.pageCount+' 页')
  }
  const vision = args['visual-review']
  requireValid(!vision || !data?.project?.settings?.localOnly,'LOCAL_ONLY','项目禁用云端审查')
  const agent=new SlideAgent({design:{theme,memory},renderer:typstRenderer(theme),onEvent:e=>console.error(e.state,e.page??'',e.code??'')})
  let deck:Deck, outline:Outline|undefined
  if(args.block){
    requireValid(data?.slides && args.instruction,'INPUT','局部编辑需要 slides.json、--block 和 --instruction')
    agent.open({projectId:'edit',revision:0,deck:data})
    const slide=agent.read('edit').deck.slides.find(s=>s.blocks.some(b=>b.blockId===args.block))
    requireValid(slide,'NEEDS_SELECTION','找不到该组件，请核对 layout-map.json')
    const draft=await agent.run({mode:'edit',projectId:'edit',requestId:'edit',baseRevision:0,
      slideId:slide.slideId,targetIds:[args.block],instruction,
      allowedOps:args['allow-text']?['setText','setColumns','setEmphasis']:['setColumns','setEmphasis']})
    deck=draft.deck
  } else if(data?.slides) deck=data
  else {
    const project=data?.project??{projectId:'report',revision:0,deck:{slides:[],sources:[]}}
    const preferences=[themes[theme].brief,project.settings?.preferences].filter(Boolean).join(' ')
    agent.open({...project,settings:{...project.settings,preferences}})
    const draft=await agent.run(data?.request??planned)
    deck=draft.deck
    outline=draft.outline
  }
  if(args.image){
    const slide=deck.slides[Number(args['image-page']??2)-1]
    requireValid(slide,'IMAGE','图片页码无效')
    const bytes=await readFile(args.image)
    const mime=bytes[0]===137?'png':'jpeg'
    slide.blocks.unshift({type:'image',alt:'插图',blockId:'asset-'+slide.slideId,
      emphasis:false,data:'data:image/'+mime+';base64,'+bytes.toString('base64')})
  }
  const output=await exportDeck(deck,{theme,outline,outputRoot:args.output,
    visualReview:vision?visualReviewer(modelFromEnv()):undefined})
  console.log('输出目录',output.dir)
  if(Array.isArray(output.review.visualReview) && output.review.visualReview.length) console.warn('视觉审查有提示，详见 review.json')
  console.log('PowerPoint',output.pptx)
  console.log('PDF',output.pdf)
}
main().catch(e=>{
  console.error(e instanceof AgentError ? e.code+' '+e.message : e.message)
  process.exitCode=1
})
