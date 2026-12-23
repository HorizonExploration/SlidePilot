import {createHash} from 'node:crypto'
import {reviewSchema,type DocumentV1,type ReviewReport,type FactBinding,type Task} from './protocol.ts'

type Position=Pick<FactBinding,'slideId'|'blockId'|'itemId'|'field'>
type Claim=Position & {text:string,context:string,sources:string[]}
const hash=(value:string)=>'sha256:'+createHash('sha256').update(value).digest('hex')
const metric=(s:string)=>s.match(/准确率|召回率|精确率|正确率|成功率|错误率|样本量|耗时|时延|延迟|用时|实验次数/)?.[0]??''
const group=(s:string)=>/优化前|原耗时|原始耗时/.test(s)?'优化前':/优化后/.test(s)?'优化后':''
const infer=(unit:string)=>unit==='次'?'样本量':/^(毫秒|秒|ms|s)$/.test(unit)?'耗时':''
const causal=/因为|所以|导致|归因|由于|得益于|证明了|显著提高|显著降低|因而|从而/

// Offsets refer to the original UTF-16 string. Normalize only the captured value.
function quantities(text:string,context=''){
  const out=[]
  let last=0
  for(const m of text.matchAll(/([+\-＋－]?[0-9０-９]+(?:[.．][0-9０-９]+)?)(?:[ \t　]*(毫秒|秒|次|[%％]|ms\b|s\b))?/gu)){
    const start=m.index,end=start+m[0].length
    const prefix=text.slice(last,start).split(/[，,。；;\n]/u).at(-1)!
    const unit=(m[2]??'').normalize('NFKC')
    const name=metric(prefix)||metric(context)||infer(unit)
    out.push({literal:m[0],value:m[1]!.normalize('NFKC'),unit,metric:name,group:group(prefix)||group(context),start,end})
    last=end
  }
  return out
}

function claims(doc:DocumentV1){
  const list:Claim[]=[]
  for(const slide of doc.deck.slides){
    const {slideId}=slide
    list.push({slideId,field:'title',text:slide.title,context:'',sources:slide.sourceIds})
    for(const block of slide.blocks){
      const add=(field:string,text:string,context='',itemId?:string)=>{
        list.push({slideId,blockId:block.blockId,field,text,context,sources:block.sourceIds??slide.sourceIds,
          ...(itemId&&{itemId})})
      }
      switch(block.type){
        case 'card-grid':
          for(const item of block.items){
            add('title',item.title,'',item.itemId)
            add('body',item.body,item.title,item.itemId)
          }
          break
        case 'table':
          block.headers.forEach((header,i)=>add('headers.'+i,header))
          block.rows.forEach((row,r)=>row.forEach((v,c)=>add('rows.'+r+'.'+c,v,
            block.headers[c]!+' '+(c&&row.length>1&&!quantities(row[0]!).length?row[0]!:''))))
          break
        case 'chart':
          block.values.forEach((v,i)=>add('values.'+i,String(v)+block.unit,block.metric+' '+block.labels[i]!))
          break
        case 'slide-two-col':add('left',block.left);add('right',block.right);break
        case 'slide-cover':add('subtitle',block.subtitle);break
        case 'text':add('body',block.body);break
        case 'metrics':block.items.forEach((v,i)=>add('items.'+i,v.value,v.label));break
        case 'list':block.items.forEach((v,i)=>add('items.'+i,v));break
        case 'architecture':block.layers.forEach((v,i)=>add('layers.'+i,v.title+' '+v.body));break
        case 'flow':block.steps.forEach((v,i)=>add('steps.'+i,v.title+' '+v.body));break
        case 'code':case 'formula':add('explanation',block.explanation);break
        case 'image':break
      }
    }
  }
  return list
}

const key=(v:Position)=>JSON.stringify([v.slideId,v.blockId,v.itemId,v.field])
const position=({slideId,blockId,itemId,field}:Position)=>({slideId,...(blockId&&{blockId}),...(itemId&&{itemId}),field})

export function assessFacts(base:DocumentV1,next:DocumentV1,task:Task,draftId:string):ReviewReport{
  const issues:ReviewReport['issues']=[]
  const bindings:FactBinding[]=[]
  const original=new Map(claims(base).map(v=>[key(v),v]))
  const sources=new Map(next.deck.sources.map(s=>{
    const sourceHash=hash(s.text)
    return [s.sourceId,quantities(s.text).map(v=>({...v,sourceId:s.sourceId,sourceHash}))]
  }))
  if(task.mode!=='restore'&&task.mode!=='changeTheme')for(const claim of claims(next)){
    const old=original.get(key(claim))
    if(old&&old.text===claim.text&&old.context===claim.context)continue
    const at=position(claim)
    const issue=(kind:'conflict'|'needs_review',reason:string)=>issues.push({...at,kind,reason})
    const refs=claim.sources.flatMap(id=>sources.get(id)??[])
    const before=old?quantities(old.text,old.context):[]
    const after=quantities(claim.text,claim.context)
    if(causal.test(claim.text+' '+claim.context))issue('needs_review','因果或显著性结论需人工复核')
    if(before.some(q=>q.unit)&&after.length<before.length)issue('needs_review','改写删除了已有实验数据')
    for(const [i,q] of after.entries()){
      const prev=before[i]
      if(prev&&prev.unit&&(q.unit!==prev.unit||q.value!==prev.value||
        (prev.metric&&q.metric&&prev.metric!==q.metric)||(prev.group&&q.group&&prev.group!==q.group))){
        issue('conflict','原始实验数据、单位、指标或实验组发生变化')
        continue
      }
      const same=refs.filter(v=>v.value===q.value)
      if(!q.unit&&!same.some(v=>v.unit)){
        if(same.length||q.metric)issue('needs_review','无法确定数值单位')
        continue
      }
      const matched=same.filter(v=>v.unit===q.unit&&(!q.metric||!v.metric||v.metric===q.metric)&&
        (!q.group||!v.group||v.group===q.group))
      if(!matched.length){
        issue(same.length?'conflict':'needs_review','数值与来源中的单位、指标或实验组不匹配')
        continue
      }
      const fact=matched[0]!
      if(matched.length!==1||!q.metric||!fact.metric||(q.group&&!fact.group)||
        (old&&old.context!==claim.context&&metric(old.context)&&!metric(claim.context))){
        issue('needs_review','指标或实验组缺乏唯一证据')
        continue
      }
      bindings.push({...at,...fact})
    }
  }
  return reviewSchema.parse({schema:'slidepilot.review/1',rules:'experiment-1',projectId:next.projectId,
    requestId:task.requestId,baseRevision:task.baseRevision,draftId,candidateHash:hash(JSON.stringify(next)),
    status:issues.some(i=>i.kind==='conflict')?'conflict':issues.length?'needs_review':bindings.length?'verified':'not_applicable',
    issues,bindings})
}

export function mergeBindings(previous:FactBinding[],report:ReviewReport,task:Task){
  if(task.mode==='generate')return report.bindings
  const updated=new Set(report.bindings.map(key))
  return [...previous.filter(b=>!updated.has(key(b))&&!(task.mode==='rewriteSlide'&&task.slideId===b.slideId)),...report.bindings]
}
