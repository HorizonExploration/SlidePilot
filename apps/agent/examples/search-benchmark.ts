import { performance } from 'node:perf_hooks'
import { deepStrictEqual, ok } from 'node:assert/strict'

// Synthetic, structured catalogue. Integer IDs denote entries in a controlled vocabulary.
// The inspected book IDs are in insertion order, never scored by relevance.
export const total = 30000
export const rounds = 7
export const caps = [50, 100, 300, 1000]
export const secondFields = ['作者', '出版社', '研究方向', '体裁']
export const seed = 2026

export const sum = (xs:number[]) => xs.reduce((a,b)=>a+b,0)
export const mean = (xs:number[]) => sum(xs)/xs.length
export function quantile(values:number[],q:number) {
  return [...values].sort((a,b)=>a-b)[Math.ceil(q*values.length)-1]!
}

export function benchmark(){
  let state = seed
  function random(n:number) {
    state = (Math.imul(1664525,state)+1013904223)>>>0
    return Math.floor(state/2**32*n)
  }
  const books=Array.from({length:total},()=>[10,600,100,24,6].map(random))
  const pool=books.map((_,i)=>i)
  for(let i=pool.length-1;i>0;i--){
    const j=random(i+1)
    ;[pool[i],pool[j]]=[pool[j]!,pool[i]!]
  }
  // Exclude empty queries by sampling actual field pairs. Deduplicate within each group.
  const queries=secondFields.flatMap((name,g)=>{
    const unique=new Set<string>()
    const field=g+1
    for(const id of pool){
      const row=books[id]!
      unique.add(row[0]+'-'+row[field])
      if(unique.size===50) break
    }
    return [...unique].map((key,i)=>{
      const pair=key.split('-').map(Number)
      return {name,field,subject:pair[0]!,value:pair[1]!,id:'Q'+(g*50+i+1)}
    })
  })
  ok(queries.length===200)
  type Query=typeof queries[number]
  function build(){
    const index=Array.from({length:5},()=>new Map<number,number[]>())
    books.forEach((row,i)=>row.forEach((v,j)=>{
      const list=index[j]!.get(v)
      if(list) list.push(i)
      else index[j]!.set(v,[i])
    }))
    return index
  }
  let index=build()
  const times=Array.from({length:rounds},()=>{
    const start=performance.now()
    index=build()
    return performance.now()-start
  })
  function candidates(q:Query){
    const a=index[0]!.get(q.subject)!, b=index[q.field]!.get(q.value)!
    return a.length<=b.length?a:b
  }
  function find(q:Query,scan:boolean,cap=Infinity, take=Infinity){
    const ids=scan?null:candidates(q)
    const limit=Math.min(ids?.length??total,cap)
    const matches:number[]=[]
    for(let i=0;i<limit;i++){
      const id=ids?ids[i]!:i
      const row=books[id]!
      if(row[0]===q.subject && row[q.field]===q.value) {
        matches.push(id)
        if(matches.length===take) break
      }
    }
    return matches
  }
  const rows=queries.map(q=>{
    const full=find(q,true), indexed=find(q,false)
    deepStrictEqual(indexed,full)
    const firstPage=find(q,false,Infinity,10)
    deepStrictEqual(firstPage,full.slice(0,10))
    const work=firstPage.length<10 ? candidates(q).length : candidates(q).indexOf(firstPage[9]!)+1
    const hits=caps.map(c=>find(q,false,c).length)
    const firstOmitted=full[hits[1]!]
    return {...q, work, count:full.length,candidates:candidates(q).length,hits,
      firstOmitted, position:firstOmitted===undefined?null:candidates(q).indexOf(firstOmitted)+1,
      scanUs:[] as number[],indexUs:[] as number[],capUs:[] as number[],pageUs:[] as number[]}
  })
  const modes=['scanUs','indexUs','capUs','pageUs'] as const
  for(let r=-1;r<rounds;r++){
    const order=rows.slice()
    for(let i=order.length-1;i>0;i--){
      const j=random(i+1)
      ;[order[i],order[j]]=[order[j]!,order[i]!]
    }
    for(const row of order) {
      const startMode=random(modes.length)
      for(let i=0;i<modes.length;i++){
        const mode=modes[(i+startMode)%modes.length]!
        const start=performance.now()
        const answer=find(row,mode==='scanUs',mode==='capUs'?100:Infinity,mode==='pageUs'?10:Infinity)
        const us=(performance.now()-start)*1000
        ok(answer.length===(mode==='capUs'?row.hits[1]:mode==='pageUs'?Math.min(10,row.count):row.count))
        if(r>=0) row[mode].push(us)
      }
    }
  }
  for(const row of rows) for(const key of modes) ok(row[key].length===rounds)
  return {rows,times,seed,total,rounds,caps,node:process.version,platform:process.platform,arch:process.arch}
}
export type Result=ReturnType<typeof benchmark>
