import {isDeepStrictEqual} from 'node:util'
import {SlideAgent,type Draft} from './agent.ts'
import {proposeCardText} from './scope.ts'
import {generatePage} from './generation.ts'
import {createAsk,type Model} from './model.ts'
import {typstRenderer} from './typst.ts'
import {capabilities,generateSchema,migrateDeck,parse,requireValid,toDeck,
  type Blobs,type DocumentV1,type Operation,type Task,type TaskEvent} from './protocol.ts'

export type ChangeRecord={kind:string,slideId?:string,blockId?:string,itemId?:string,field?:string,before?:unknown,after?:unknown}
type Edit=Extract<Task,{mode:'edit'}>
type Options={model:Model,blobs:Blobs,signal:AbortSignal,emit:(state:TaskEvent['state'])=>void,
  history:(revision:number)=>DocumentV1,permissions:Operation['op'][],inspect:(candidate:DocumentV1)=>void}

function target(doc:DocumentV1,t:Edit){
  const slide=doc.deck.slides.find(s=>s.slideId===t.target.slideId)
  const b=slide?.blocks.find(v=>v.blockId===t.target.blockId)
  requireValid(b,'NEEDS_SELECTION','目标不存在')
  return b
}
function indexFor(b:ReturnType<typeof target>,key?:string){
  if(!key)return undefined
  const i=b.type==='card-grid'?b.items.findIndex(v=>v.itemId===key):-1
  requireValid(i>=0,'INVALID_INDEX','请选择有效卡片')
  return i
}
const numbers=(v:unknown)=>String(v).normalize('NFKC').match(/[+-]?\d+(?:\.\d+)?%?/g)??[]

export async function propose(base:DocumentV1,t:Task,o:Options){
  let next=structuredClone(base)
  const {projectId,requestId,baseRevision}=t
  const {deck}=next
  const changes:ChangeRecord[]=[]
  const operations:Extract<Edit['intent'],{kind:'operations'}>['ops']=[]
  const settings=base.settings
  const legacy=toDeck(base,o.blobs)
  if(t.mode==='restore'){
    requireValid(t.targetRevision<baseRevision,'NOT_FOUND','请选择之前的版本')
    next.deck=o.history(t.targetRevision).deck
    changes.push({kind:'restored',before:baseRevision,after:t.targetRevision})
  }else if(t.mode==='changeTheme'){
    requireValid(deck.theme.themeId!==t.themeId,'NO_CHANGE','主题未变化')
    changes.push({kind:'themeChanged',before:deck.theme.themeId,after:t.themeId})
    deck.theme.themeId=t.themeId
  }else if(t.mode==='rewriteSlide'){
    const i=legacy.slides.findIndex(s=>s.slideId===t.slideId)
    const old=legacy.slides[i]
    requireValid(old&&settings.layouts.includes(t.layout),'NEEDS_SELECTION','页面或版式不可用')
    o.emit('generating')
    const req=parse(generateSchema,{mode:'generate',projectId,requestId,baseRevision,instruction:t.instruction,
      sources:legacy.sources,pageCount:1})
    const slide=await generatePage(req,{title:old.title,goal:t.instruction,layout:t.layout,sourceIds:old.sourceIds},
      i,settings,createAsk(o.model,settings.localOnly,o.signal),undefined,{previous:old,change:t.instruction})
    const blocks=migrateDeck({slides:[slide],sources:legacy.sources}).document.deck.slides[0]!.blocks
    const page=deck.slides[i]!
    for(const b of page.blocks)changes.push({kind:'blockRemoved',slideId:t.slideId,blockId:b.blockId})
    for(const b of blocks){
      b.blockId=crypto.randomUUID()
      changes.push({kind:'blockAdded',slideId:t.slideId,blockId:b.blockId})
    }
    page.blocks=blocks
  }else{
    const beforeRender=(draft:Pick<Draft,'deck'|'ops'|'changes'>)=>{
      // A layout retry must start from the same frozen revision.
      changes.length=0
      operations.length=0
      next=structuredClone(base)
      const deck=next.deck
      if(t.mode==='generate'){
        for(const s of deck.slides) changes.push({kind:'slideRemoved',slideId:s.slideId})
        deck.slides=migrateDeck(draft.deck).document.deck.slides
        for(const s of deck.slides){
          s.slideId=crypto.randomUUID()
          for(const b of s.blocks)b.blockId=crypto.randomUUID()
          changes.push({kind:'slideAdded',slideId:s.slideId})
        }
      }else{
        const b=target(next,t)
        const item=indexFor(b,t.target.itemId)
        // Replay the small approved diff against the canonical document. Never replace it with model JSON.
        for(const [i,change] of draft.changes.entries()){
          const op=draft.ops[i]!
          const {before,after}=change
          if(t.constraints?.preserveNumbers&&op.op==='setText')
            requireValid(isDeepStrictEqual(numbers(before),numbers(after)),'OUT_OF_SCOPE','不允许修改数字')
          let itemId:string|undefined
          let field=change.field
          if(op.op==='setText'&&op.itemIndex!==undefined){
            requireValid(b.type==='card-grid'&&(item===undefined||item===op.itemIndex),'OUT_OF_SCOPE','卡片不匹配')
            const card=b.items[op.itemIndex]!
            itemId=card.itemId
            field=op.field
            Object.assign(card,{[field]:after})
            const {itemIndex,...rest}=op
            operations.push({...rest,itemId})
          }else{
            requireValid(item===undefined,'OUT_OF_SCOPE','不能修改整组')
            Object.assign(b,{[field]:after})
            if(op.op==='setText'){
              const {itemIndex,...publicOp}=op
              operations.push(publicOp)
            }else operations.push(op)
          }
          changes.push({kind:'field',slideId:t.target.slideId,blockId:b.blockId,itemId,field,before,after})
        }
        requireValid(isDeepStrictEqual(toDeck(next,o.blobs),draft.deck),'OUT_OF_SCOPE','实际修改与操作不一致')
      }
      o.inspect(next)
    }
    const agent=new SlideAgent({model:o.model,beforeRender,renderer:typstRenderer(deck.theme.themeId),onEvent:e=>{
      if(!['awaiting_confirmation','failed','cancelled'].includes(e.state))o.emit(e.state)
    }})
    agent.open({projectId,revision:baseRevision,settings,deck:legacy})
    const start=(input:Parameters<SlideAgent['run']>[0])=>{
      o.signal.throwIfAborted()
      const cancel=()=>agent.cancel(projectId,requestId)
      const pending=agent.run(input)
      o.signal.addEventListener('abort',cancel,{once:true})
      return pending.finally(()=>o.signal.removeEventListener('abort',cancel))
    }
    if(t.mode==='generate'){
      await start({mode:'generate',projectId,requestId,baseRevision,instruction:t.instruction,
        pageCount:t.pageCount,sources:legacy.sources,outline:t.outline})
    }else{
      const b=target(next,t)
      const item=indexFor(b,t.target.itemId)
      const allowedOps=capabilities(b.type).filter(k=>o.permissions.includes(k)&&
        !(k==='setText'&&t.constraints?.preserveText)&& (item===undefined||k==='setText'))
      requireValid(allowedOps.length,'OUT_OF_SCOPE','目标没有可用操作')
      let ops:Operation[]|undefined=t.intent.kind==='operations'?t.intent.ops.map(op=>{
        if(op.op!=='setText')return op
        const {itemId,...rest}=op
        requireValid(!itemId||!t.target.itemId||itemId===t.target.itemId,'OUT_OF_SCOPE','卡片不匹配')
        const itemIndex=indexFor(b,itemId??t.target.itemId)
        return itemIndex===undefined?rest:{...rest,itemIndex}
      }):undefined
      const instruction=t.intent.kind==='instruction'?t.intent.text:'执行指定操作'
      if(!ops&&item!==undefined){
        requireValid(b.type==='card-grid'&&allowedOps.includes('setText'),'OUT_OF_SCOPE','卡片文字不可编辑')
        o.emit('editing')
        const title=deck.slides.find(s=>s.slideId===t.target.slideId)!.title
        ops=await proposeCardText(createAsk(o.model,settings.localOnly,o.signal),instruction,title,b.items[item]!,b.blockId,item)
      }
      await start({mode:'edit',projectId,requestId,baseRevision,slideId:t.target.slideId,
        targetIds:[b.blockId],instruction,allowedOps,ops})
    }
  }
  return {next,changes,ops:operations}
}
