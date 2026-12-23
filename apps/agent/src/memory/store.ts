import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Query } from './catalog.ts'
import type { Theme } from '../design.ts'
import type { Slide } from '../protocol.ts'

export function fingerprint(value:unknown){
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function profile(slide:Slide,theme?:Theme){
  let length=0
  JSON.stringify(slide.blocks,(k,v)=>{
    if(k==='data') return undefined
    if(typeof v==='string' && k!=='blockId' && k!=='type') length+=v.length
    return v
  })
  const density:Query['density']=length<55?'sparse':length<130?'medium':'dense'
  return {layout:slide.blocks[0]!.type,components:slide.blocks.map(b=>b.type),
    density,arrange:slide.designHint?.theme===theme?slide.designHint?.arrange:undefined}
}
export type Profile=ReturnType<typeof profile>
export type Feedback='rate'|'favorite'|'learn'|'dislike'
export type Entry=
  | {kind:'preference',theme?:Theme,text:string}
  | {kind:'edit',theme:Theme,before:Profile,after:Profile}
  | {kind:'feedback',theme:Theme,action:Feedback,score:number,page?:Profile,variant?:number,
     quality?:number,scope?:string}
  | {kind:'vision',theme:Theme,blocked:boolean,visual:number,relevance:number,reuse:number,issueCount:number}

export class MemoryStore {
  #root:string
  constructor(root:string){ this.#root=root }
  #run<T>(fn:(db:DatabaseSync)=>T):T{
    mkdirSync(this.#root,{recursive:true})
    const db=new DatabaseSync(join(this.#root,'memory.sqlite'))
    try{
      db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS memory_v1 ('+
        'id INTEGER PRIMARY KEY AUTOINCREMENT, identity TEXT UNIQUE NOT NULL, value TEXT NOT NULL, updated INTEGER NOT NULL)')
      return fn(db)
    }finally{ db.close() }
  }
  put(entry:Entry,subject:unknown=entry){
    const key=fingerprint([entry.kind,entry.theme,subject])
    return this.#run(db=>Number(db.prepare('INSERT INTO memory_v1(identity,value,updated) VALUES(?,?,?) '+
      'ON CONFLICT(identity) DO UPDATE SET value=excluded.value, updated=excluded.updated RETURNING id')
      .get(key,JSON.stringify(entry),Date.now())!.id))
  }
  all(){
    return this.#run(db=>db.prepare('SELECT * FROM memory_v1 ORDER BY updated DESC,id DESC').all()
      .map(row=>({id:Number(row.id),key:String(row.identity),entry:JSON.parse(String(row.value)) as Entry})))
  }
  remove(id:number){
    return this.#run(db=>db.prepare('DELETE FROM memory_v1 WHERE id=?').run(id).changes===1)
  }
}
