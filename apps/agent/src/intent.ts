import { guidance, type MemoryManager } from './memory/manager.ts'
import { z } from 'zod'
import { themes, type Theme } from './design.ts'
import { modelSources, planningPages, planningPrompt, validateOutline } from './generation.ts'
import { maxGeneratedPages, outlineSchema, requireValid, settingsSchema,
  type Outline, type Slide, type Source } from './protocol.ts'
import { checkSources } from './reviewer.ts'
import type { Ask } from './model.ts'

export const themeSchema=z.enum(['academic','technology','minimal','defense'])
const visuals:Record<Theme,string>={
  academic:'蓝白、图表引证，适合正式学术交流和论文解读。',
  technology:'深蓝与青绿、深浅交替，适合面向客户、投资人展示软件、方案或商业价值。',
  minimal:'黑白留白、问题导向，适合导师和同门讨论进度、团队内部复盘。',
  defense:'酒红、章节导航，适合向评委陈述学位论文、开题或毕业成果。'
}
const guide='按场景、受众、目的和视觉偏好判断，理解同义表达、转折和否定。明确偏好优先于场景，排除被否定的风格。'+
  themeSchema.options.map(t=>t+'（'+themes[t].label+'）'+visuals[t]+themes[t].brief).join('\n')
const clarify=z.strictObject({action:z.literal('clarify'),question:z.string().trim().min(1).max(300)})
const switchTheme=z.strictObject({action:z.literal('theme'),theme:themeSchema})
const confirm=z.strictObject({action:z.literal('confirm')})

type Brief={
  designMemory?:ReturnType<MemoryManager["planning"]>,
  instruction:string, sources:Source[], lockedTheme?:Theme, currentTheme?:Theme,
  previous?:Outline, change?:string, fixedCount?:number, defaultCount?:number
}

// Select a theme and plan all pages in one model call. Only an approved
// outline crosses the boundary to the existing page generator.
export async function planPresentation(ask:Ask,brief:Brief,feedback?:string){
  const {sources,lockedTheme,fixedCount,previous}=brief
  requireValid(sources.length>0 && sources.length<=64,'INPUT','请提供 1 至 64 段素材。')
  checkSources(sources)
  const settings=settingsSchema.parse({})
  const pages=planningPages(sources,settings).min(1).max(maxGeneratedPages)
  const schema=z.strictObject({
    action:z.literal('plan'),theme:lockedTheme?z.literal(lockedTheme):themeSchema,
    pageCount:z.int().min(1).max(maxGeneratedPages),
    pages:fixedCount===undefined?pages:pages.length(fixedCount)
  })
  const answer=await ask('plan',guide+
    '理解需求并用用户的语言规划演示文稿。正常返回 action=plan，theme、pageCount 和 pages。页面总数包含封面。'+
    'lockedTheme 和 fixedCount 有值时必须遵守。否则按用户要求确定总页数，区分页码与页数，理解增减、范围和时长。没有线索才使用 defaultCount。'+
    '内容与章节顺序应符合所选主题。仅在缺少关键信息、需求矛盾或页数超出 1 至 '+maxGeneratedPages+' 时返回 clarify 和一个简短问题。'+
    '仅要求设置风格且不要求制作文稿时返回 theme。'+
    (previous?'依据 previous 与 change 修改。保持未涉及的页、原顺序和当前主题，除非用户要求改变。纯确认生成才返回 confirm，修改后仍须用户确认。':'')+
    planningPrompt+guidance,
    {...brief,defaultCount:brief.defaultCount??10,sources:modelSources(sources),feedback},
    z.discriminatedUnion('action',previous?[schema,clarify,switchTheme,confirm]:[schema,clarify,switchTheme]))
  if(answer.action==='plan'){
    validateOutline(answer,sources,settings,answer.pageCount)
  }
  return answer
}

const page=z.int().min(1).max(64)
const edit=z.strictObject({
  action:z.literal('edit'),page,layout:outlineSchema.shape.pages.element.shape.layout.optional(),
  theme:themeSchema.optional(),title:z.string().trim().min(1).max(120).optional(),
  rewrite:z.boolean(),exportAfter:z.boolean()
})
const actions=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('feedback'),page,kind:z.enum(['learn','favorite','dislike']),scope:z.string().max(60).optional()}),
  edit,switchTheme.extend({exportAfter:z.boolean()}),clarify,confirm,
  z.strictObject({action:z.literal('show'),page}),
  z.strictObject({action:z.literal('outline')}),
  z.strictObject({action:z.literal('export')})
])

export function routeFollowup(ask:Ask,line:string,slides:Slide[],theme?:Theme,focus?:number,remaining=0){
  return ask('intent',guide+
    '仅根据最新用户指令选择操作。pages 是已有页的编号、标题和版式，focus 为最近选中页。按上下文解析指代与相对位置。'+
    '只换整套风格用 theme，只导出用 export，查看用 show 或 outline，中断后明确要求继续生成才用 confirm。'+
    '明确收藏、要求记住某页设计或不喜欢某页设计时用 feedback，分别为 favorite、learn、dislike。scope 仅填用户明确给出的适用场景短语。要求修改页面优先用 edit。'+
    '单页修改用 edit。仅在明确要求改标题时填 title，纯改标题用 rewrite=false，其他修改用 true。'+
    '仅在需要换版式时填 layout。仅在同时要求整套换风格时填 theme。exportAfter 仅在用户明确要求随后导出时为 true。'+
    '目标不明、多页修改或超出支持范围用 clarify 提问，不猜测页码。可选字段无值时省略。',
    {line,theme,focus,remaining,pages:slides.map((s,i)=>({page:i+1,title:s.title,layouts:s.blocks.map(b=>b.type)}))},actions)
}
