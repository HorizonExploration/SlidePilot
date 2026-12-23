import type { Conversation } from '../conversation.ts'
import { chooseTheme, themes } from '../design.ts'
import { requireValid } from '../protocol.ts'
import type { Model } from '../model.ts'
import type { MemoryManager } from './manager.ts'
import type { Feedback } from './store.ts'

export const memoryHelp=[
  '/prefer [主题名] 偏好文字    /memory  查看长期记忆    /forget 编号  删除一条    /cases [关键词]  查设计案例',
  '/rate [页码] 分数  0 至 10 分    /favorite 页码    /learn 页码 [场景]    /dislike 页码',
  '/evaluate [页码]  本地检查    /evaluate 页码 --vision  将该页截图发送给已配置的模型评估'
].join('\n')

export async function memoryCommand(memory:MemoryManager,s:Conversation,model:Model,line:string){
  const [cmd,...args]=line.split(/\s+/)
  const theme=s.theme??'academic'
  if(cmd==='/memory'){
    return memory.list().map(v=>{
      const prefix='#'+v.id+' · '+(v.theme?themes[v.theme].label:'全局')+' · '
      switch(v.kind){
        case 'preference':return prefix+v.text
        case 'edit':return prefix+'修改记录 '+v.before.layout+' '+v.before.density+' → '+v.after.layout+' '+v.after.density
        case 'vision':return prefix+'视觉评估 '+(v.blocked?'禁止复用':v.visual+' 分')
        case 'feedback':return prefix+(v.page?.layout??'整稿')+' '+(v.action==='rate'?v.score+'/10':v.action)+' '+(v.scope??'')
      }
    }).concat(memory.candidates()).join('\n')||'暂无长期记忆。'
  }
  if(cmd==='/forget'){
    requireValid(args.length===1 && /^\d+$/.test(args[0]!) && memory.forget(Number(args[0])),'INPUT','请用 /memory 核对编号。')
    return '已删除记忆 #'+args[0]+'。'
  }
  if(cmd==='/prefer'){
    const first=args[0]
    const scoped=first && (Object.hasOwn(themes,first)||Object.values(themes).some(t=>t.label===first)||first==='project')
    const id=memory.prefer(args.slice(scoped?1:0).join(' '),scoped?chooseTheme(first):undefined)
    return '已保存'+(scoped?first:'全局')+'偏好 #'+id+'。'
  }
  if(cmd==='/cases'){
    const cases=await memory.cases({text:args.join(' '),theme:s.theme})
    return cases.map(c=>c.name+' · '+c.why+' · 第 '+c.focus+' / '+c.pageCount+' 页\n'+c.structure+'。'+c.pattern+'。'+c.avoid+'。\n'+c.url+'#page='+c.focus).join('\n')
  }
  if(!cmd||!['/favorite','/dislike','/learn','/evaluate','/rate'].includes(cmd)) return
  const vision=cmd==='/evaluate' && args.at(-1)==='--vision'
  if(vision) args.pop()
  const action=cmd.slice(1) as Feedback|'evaluate'
  const score=action==='rate'?Number(args.pop()):action==='dislike'?0:10
  const page=args.length?Number(args.shift()):undefined
  requireValid((page===undefined||Number.isInteger(page)) && (!args.length||action==='learn') &&
    (page!==undefined||(!vision&&(action==='evaluate'||action==='rate'))),'INPUT','请检查页码和参数。输入 /help 查看格式。')
  const report=await memory.assess(s.deck,theme,page,
    action==='evaluate'?undefined:{action,score,scope:args.join(' ')||undefined},vision?model:undefined)
  const labels={content:'来源与数字',layout:'排版',visual:'视觉',relevance:'场景',reuse:'复用',user:'用户'}
  const details=Object.entries(labels).map(([k,name])=>name+' '+(k==='content'?'通过':report.dimensions[k as keyof typeof labels]??'未评')).join(' · ')
  const result=report.blocked?report.level:action==='dislike'||action==='rate'&&score<=4?'负向反馈':report.level
  return [report.id?'已记录 #'+report.id:'',page?'第 '+page+' 页':'整稿',result,
    report.vision?'已评项 '+report.score+' 分（权重覆盖 '+report.coverage+'%）':'本地检查通过，未给出综合评价。',details,...report.warnings].filter(Boolean).join('\n')
}
