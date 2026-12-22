import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { deckSchema, outlineSchema, parse, requireValid, settingsSchema } from './protocol.ts'
import { evidence, reviewDeck, checkNumbers } from './reviewer.ts'
import { themeSchema } from './intent.ts'

const sessionSchema=z.strictObject({
  version:z.literal(1),
  web:z.boolean(),
  theme:themeSchema.optional(),
  themeLocked:z.boolean().optional(),
  pending:z.strictObject({input:z.string().max(2000),question:z.string().max(300)}).optional(),
  instruction:z.string().max(2000),
  outline:outlineSchema.optional(),
  deck:deckSchema,
  focus:z.int().positive().optional()
})
export type Conversation=z.infer<typeof sessionSchema>
const blank=(web=true):Conversation=>({version:1,web,instruction:'',deck:{sources:[],slides:[]}})
const newId=()=>Date.now()+'-'+randomUUID().slice(0,8)
const idPattern=/^\d{13}-[0-9a-f]{8}$/

function validate(input:unknown){
  const state=parse(sessionSchema,input)
  const {deck,outline,focus}=state
  reviewDeck(deck,settingsSchema.parse({}))
  requireValid(!focus || focus<=deck.slides.length,'SESSION','不存在选中的页面')
  if(outline){
    requireValid(state.instruction && deck.slides.length<=outline.pages.length,'SESSION','会话页数异常')
    for (const [i,page] of outline.pages.entries()){
      checkNumbers([page.title,page.goal],evidence(page.sourceIds,deck.sources))
      const slide=deck.slides[i]
      requireValid(!slide || slide.title===page.title,'SESSION','大纲与页面不匹配')
    }
  }
  return state
}

// Save a complete snapshot before publishing a turn. Resuming forks on first write
// so two terminals cannot overwrite one another's sessions.
export class ConversationStore {
  readonly dir:string
  #id=newId()
  #fork=false
  #state=blank()
  #undo:Conversation[]=[]
  constructor(root:string){ this.dir=resolve(root,'chat') }
  get value(){ return this.#state }
  get id(){ return this.#id }
  reset(){
    this.#state=blank(this.#state.web)
    this.#id=newId()
    this.#fork=false
    this.#undo=[]
  }
  async resume(id:string){
    if(!id){
      const files=(await readdir(this.dir).catch((err:NodeJS.ErrnoException)=>{
        if(err.code==='ENOENT') return []
        throw err
      })).filter(f=>f.endsWith('.json')&&idPattern.test(f.slice(0,-5)))
      const times=await Promise.all(files.map(async file=>({file,time:(await stat(join(this.dir,file))).mtimeMs})))
      id=times.sort((a,b)=>b.time-a.time)[0]?.file.slice(0,-5)??''
    }
    requireValid(idPattern.test(id),'SESSION','找不到会话，请核对 /resume 后的会话 ID')
    const state=validate(JSON.parse(await readFile(join(this.dir,id+'.json'),'utf8')))
    this.reset()
    this.#id=id
    this.#fork=true
    this.#state=state
    return id
  }
  async save(input:Conversation, remember=true){
    const state=validate(input)
    await mkdir(this.dir,{recursive:true})
    const tmp=join(this.dir,randomUUID()+'.tmp')
    await writeFile(tmp,JSON.stringify(state),{flag:'wx',mode:0o600})
    const id=this.#fork?newId():this.#id
    await rename(tmp,join(this.dir,id+'.json'))
    this.#id=id
    this.#fork=false
    if(remember){
      this.#undo.push(this.#state)
      if(this.#undo.length>10) this.#undo.shift()
    }
    this.#state=state
  }
  async undo(){
    const before=this.#undo.at(-1)
    requireValid(before,'UNDO','当前会话没有可撤销的操作')
    await this.save(before,false)
    this.#undo.pop()
  }
}
