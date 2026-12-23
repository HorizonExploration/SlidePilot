import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Theme } from '../design.ts'
import type { Block } from '../protocol.ts'

const density=z.enum(['sparse','medium','dense'])
const recipe=z.enum(['above','below','side','pair','list','tree','flow','grid','formula','code'])
const https=z.url({protocol:/^https$/})
const entry=z.strictObject({
  id:z.string().regex(/^[a-z0-9]+$/),theme:z.enum(['academic','technology','minimal','defense']),
  name:z.string(),url:https,source:https.optional(),pages:z.array(z.int().positive()).min(1),
  pageCount:z.int().positive(),focus:z.int().positive(),sha256:z.string().regex(/^[a-f0-9]{64}$/),recipe,
  structure:z.string(),pattern:z.string(),types:z.array(z.string()),tags:z.string(),avoid:z.string(),density
}).refine(c=>c.pages.includes(c.focus)&&c.pages.every(p=>p<=c.pageCount))
const catalog=z.array(entry).min(1).parse(JSON.parse(
  readFileSync(new URL('../../knowledge/catalog.json',import.meta.url),'utf8')))
export type Query={text:string,theme?:Theme,layout?:Block['type'],density?:z.infer<typeof density>,pageIndex?:number}
export type Embed=(texts:string[])=>Promise<number[][]>

function tokens(text:string){
  const words=text.toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu)??[]
  return new Set(words.flatMap(w=>/^[a-z0-9]/.test(w)||w.length<2?[w]:
    Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2))))
}
function cosine(a:number[],b:number[]){
  if(!a.length || a.length!==b.length) return NaN
  return a.reduce((s,x,i)=>s+x*b[i]!,0)/(Math.hypot(...a)*Math.hypot(...b))
}
const descriptions=catalog.map(c=>[c.name,c.tags,c.structure,c.pattern,...c.types].join(' '))
const terms=descriptions.map(tokens)
const vectors=new WeakMap<Embed,number[][]>()
export async function searchCases(query:Query,embed?:Embed){
  let similarities:number[]=[]
  if(embed && query.text.trim()){
    try{
      const cached=vectors.get(embed)
      const [q,...rest]=await embed(cached?[query.text]:[query.text,...descriptions])
      const index=cached??rest
      similarities=index.map(v=>cosine(q!,v))
      if(similarities.length!==catalog.length||!similarities.every(Number.isFinite)) similarities=[]
      else vectors.set(embed,index)
    }catch{ similarities=[] }
  }
  return rank(query,similarities).slice(0,3)
}

function rank(query:Query,similarities:number[]=[]){
  const words=tokens(query.text)
  const compatible=query.layout && catalog.some(c=>(!query.theme||c.theme===query.theme)&&c.types.includes(query.layout!))
  const results=catalog.flatMap((c,i)=>{
    if(query.theme && c.theme!==query.theme) return []
    const overlap=[...terms[i]!].filter(t=>words.has(t)).length
    const similarity=similarities[i]??Math.min(1,overlap/Math.max(1,Math.min(words.size,4)))
    const matches=query.layout && c.types.includes(query.layout)
    if(compatible && !matches) return []
    // All curated entries have passed the same manual source review.
    const score=35*similarity+(matches?25:0)+(query.theme?20:0)+(query.density===c.density?10:0)+10
    return [{...c,score:Math.round(score),method:similarities.length?'embedding':'terms',
      why:[c.theme,matches?query.layout:'',similarities.length?'向量匹配':overlap?overlap+' 个词匹配':'',query.density===c.density?c.density:''].filter(Boolean).join(' · ')}]
  }).sort((a,b)=>b.score-a.score)
  // Vary equally good examples across a deck without moving weaker matches ahead.
  const tied=results.filter(c=>c.score===results[0]?.score).length
  const offset=tied?(query.pageIndex??0)%tied:0
  return [...results.slice(offset,tied),...results.slice(0,offset),...results.slice(tied)]
}

// While the model is choosing a theme all styles must be represented equally.
export function planningCases(theme?:Theme,text=''){
  const themes=theme?[theme]:[...new Set(catalog.map(c=>c.theme))]
  return themes.flatMap(theme=>{
    const ranked=rank({theme,text})
    const unique=new Set<string>()
    return ranked.filter(c=>{
      if(unique.has(c.recipe)) return false
      unique.add(c.recipe)
      return true
    }).slice(0,themes.length===1?3:2).map(c=>({theme,structure:c.structure}))
  })
}
export function citation(id:string,theme:Theme){
  const c=catalog.find(c=>c.id===id&&c.theme===theme)
  if(c) return {id:c.id,name:c.name,url:c.url,pages:c.pages,focus:c.focus,pageCount:c.pageCount,recipe:c.recipe,principle:c.pattern}
}

// Remote search requires its own explicit configuration. No generation credentials are reused.
export function embeddingFromEnv(env=process.env):Embed|undefined{
  const {SLIDEPILOT_EMBED_URL:url,SLIDEPILOT_EMBED_MODEL:model,SLIDEPILOT_EMBED_KEY:key}=env
  if(!url||!model||!key) return
  return async input=>{
    const endpoint=new URL(url)
    if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password) throw Error('Invalid embedding endpoint')
    const response=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({model,input})})
    if(!response.ok) throw Error('Embedding unavailable')
    const schema=z.object({data:z.array(z.object({index:z.int(),embedding:z.array(z.number()).min(1).max(8192)})).length(input.length)})
    const rows=schema.parse(await response.json()).data.sort((a,b)=>a.index-b.index)
    if(rows.some((r,i)=>r.index!==i)) throw Error('Invalid embedding index')
    return rows.map(row=>row.embedding)
  }
}
