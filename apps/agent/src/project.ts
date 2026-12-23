import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {makeMap} from './render-map.ts'
import {typeset} from './typst.ts'
import {requireReviewed,reviewDocument} from './reviewer.ts'
import {assessFacts,mergeBindings,validateBindings} from './evidence.ts'
import {bindingSchema,type FactBinding,type ReviewReport} from './protocol.ts'
import {modelFromEnv,type Model} from './model.ts'
import {propose} from './candidate.ts'
import {AgentError,confirmSchema,documentSchema,draftSchema,type DraftV1,eventSchema,layoutSchema,parse,requireValid,taskSchema,toDeck,
  type Blobs,type DocumentV1,type LayoutMap,type Operation,type Task,type TaskEvent} from './protocol.ts'

type Options={database?:string,blobs?:Blobs,model?:Model,ttlMs?:number,
  authorize?:(task:Task)=>Operation['op'][],onEvent?:(event:TaskEvent)=>void}
type Preview={map:LayoutMap,png:string[],source:string}
type Draft=DraftV1 & {preview:Preview}
type Run={task:Task,events:TaskEvent[],draft?:Draft,result?:DocumentV1,review?:ReviewReport}
type Active={controller:AbortController,pending:Promise<Draft>,run:Run}

function render(doc:DocumentV1,blobs:Blobs,ref?:LayoutMap['documentRef']){
  const deck=toDeck(doc,blobs)
  reviewDocument(doc,deck)
  const r=typeset(deck,doc.deck.theme.themeId)
  const png=[...r.previews()]
  const preview={map:makeMap(doc,r,png,ref),png:png.map(p=>p.toString('base64')),source:r.source}
  return {preview,pages:r.pages}
}

// One local writer per project database. A committed snapshot and its receipt share a transaction.
export class ProjectSession {
  #db:DatabaseSync
  #options:Options
  #blobs:Blobs
  #active=new Map<string,Active>()
  #projectId:string
  constructor(initial:DocumentV1,options:Options={}){
    const doc=parse(documentSchema,initial)
    this.#projectId=doc.projectId
    this.#options=options
    this.#blobs=new Map(options.blobs)
    this.#db=new DatabaseSync(options.database??':memory:')
    this.#db.exec(`CREATE TABLE IF NOT EXISTS versions(rev INTEGER PRIMARY KEY, doc TEXT, preview TEXT);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revision_evidence(rev INTEGER PRIMARY KEY, data TEXT NOT NULL)`)
    try{
      this.#db.exec('CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
      if(!this.#db.prepare('SELECT 1 FROM versions LIMIT 1').get()){
        const preview=doc.deck.slides.length?render(doc,this.#blobs).preview:null
        this.#db.exec('BEGIN IMMEDIATE')
        for(const a of doc.deck.assets){
          const value=this.#blobs.get(a.blobId)
          requireValid(value,'INVALID_ASSET','缺少初始资源')
          this.#db.prepare('INSERT OR IGNORE INTO assets VALUES(?,?)').run(a.blobId,value)
        }
        this.#insert(doc,preview)
        this.#db.exec('COMMIT')
      }
      requireValid(this.read().projectId===doc.projectId,'PROJECT','数据库属于其他项目')
      for(const row of this.#db.prepare('SELECT * FROM assets').all())
        this.#blobs.set(String(row.id),String(row.data))
    }catch(error){
      this.#db.close()
      throw error
    }
  }
  resources():Blobs{return new Map(this.#blobs)}
  evidence(revision=this.read().revision):FactBinding[]{
    const row=this.#db.prepare('SELECT data FROM revision_evidence WHERE rev=?').get(revision)
    // A legacy snapshot has no certified facts.
    const doc=this.read(revision)
    if(!row)return []
    const bindings=parse(bindingSchema.array(),JSON.parse(String(row.data)))
    validateBindings(doc,bindings)
    return bindings
  }
  close(){
    requireValid(!this.#active.size,'ACTIVE','任务正在执行')
    this.#db.close()
  }
  #insert(doc:DocumentV1,p:Preview|null){
    this.#db.prepare('INSERT INTO versions VALUES(?,?,?)').run(doc.revision,JSON.stringify(doc),JSON.stringify(p))
  }
  read(revision?:number){
    const row=revision===undefined?this.#db.prepare('SELECT doc FROM versions ORDER BY rev DESC LIMIT 1').get():
      this.#db.prepare('SELECT doc FROM versions WHERE rev=?').get(revision)
    requireValid(row,'NOT_FOUND','版本不存在')
    return parse(documentSchema,JSON.parse(String(row.doc)))
  }
  preview(){
    return JSON.parse(String(this.#db.prepare('SELECT preview FROM versions ORDER BY rev DESC LIMIT 1').get()!.preview)) as Preview|null
  }
  #lookup(id:string):Run|undefined {
    const row=this.#db.prepare('SELECT data FROM runs WHERE id=?').get(id)
    return row?JSON.parse(String(row.data)):undefined
  }
  status(id:string){
    const run=this.#lookup(id)
    requireValid(run,'NOT_FOUND','任务不存在')
    if(!run.draft&&!run.result&&!this.#active.has(id)&&
      !['cancelled','failed','expired','conflicted','needs_clarification'].includes(run.events.at(-1)!.state))
      this.#emit(run,'failed',{code:'INTERRUPTED'})
    if(run.draft&&Date.parse(run.draft.expiresAt)<=Date.now()){
      delete run.draft
      this.#emit(run,'expired')
    }
    return run
  }
  #emit(run:Run,state:TaskEvent['state'],detail?:TaskEvent['detail'],notify=true){
    const {requestId,projectId}=run.task
    const event=parse(eventSchema,{schema:'slidepilot.event/1',requestId,projectId,seq:run.events.length+1,
      state,elapsedMs:Math.max(0,Date.now()-(run.events.length?Date.parse(run.events[0]!.timestamp):Date.now())),
      timestamp:new Date().toISOString(),detail})
    run.events.push(event)
    this.#db.prepare('INSERT OR REPLACE INTO runs VALUES(?,?)').run(requestId,JSON.stringify(run))
    if(notify)this.#notify(event)
  }
  #notify(e:TaskEvent){
    const copy=structuredClone(e)
    queueMicrotask(()=>{try{this.#options.onEvent?.(copy)}catch{/* Observers cannot abort a transaction. */}})
  }
  async run(input:unknown):Promise<Draft|DocumentV1>{
    const t=parse(taskSchema,input)
    requireValid(t.projectId===this.#projectId,'PROJECT','项目不匹配')
    const id=t.requestId
    const active=this.#active.get(id)
    const prior=active?.run??this.#lookup(id)
    if(prior){
      requireValid(isDeepStrictEqual(prior.task,t),'REQUEST_CONFLICT','同一请求 ID 对应不同任务')
      if(active)return structuredClone(await active.pending)
      const saved=this.status(id)
      if(saved.result)return saved.result
      requireValid(saved.draft,'FINISHED','任务已结束或上次执行中断，请查看状态')
      return saved.draft
    }
    const controller=new AbortController()
    const run:Run={task:t,events:[]}
    this.#emit(run,'queued')
    const pending=Promise.resolve().then(()=>this.#execute(run,controller.signal)).catch(error=>{
      if(!controller.signal.aborted){
        const code=error instanceof AgentError?error.code:'INTERNAL'
        delete run.draft
        this.#emit(run,code==='REVISION_CONFLICT'?'conflicted':
          ['NEEDS_SELECTION','NEEDS_CLARIFICATION','FACT_REVIEW_REQUIRED'].includes(code)?'needs_clarification':'failed',{code})
      }
      throw controller.signal.reason??error
    }).finally(()=>this.#active.delete(id))
    this.#active.set(id,{controller,run,pending})
    return structuredClone(await pending)
  }
  async #execute(run:Run,signal:AbortSignal){
    const t=run.task
    const {projectId,requestId,baseRevision}=t
    const emit=(state:TaskEvent['state'])=>{signal.throwIfAborted();this.#emit(run,state)}
    emit('validating')
    const base=this.read()
    requireValid(baseRevision===base.revision,'REVISION_CONFLICT','请刷新版本')
    const previous=this.preview()
    if(t.mode==='edit'&&t.selection){
      requireValid(previous?.map.renderId===t.selection.renderId&&previous.map.pages.find(p=>p.slideId===t.target.slideId)
        ?.anchors.some(a=>a.selectable&&a.blockId===t.target.blockId),'STALE_RENDER','选区已过期')
    }
    const permissions=this.#options.authorize?.(structuredClone(t))??['setColumns','setEmphasis','setText']
    const draftId=crypto.randomUUID()
    const inspect=(candidate:DocumentV1)=>{
      signal.throwIfAborted()
      run.review=assessFacts(base,candidate,t,draftId)
      requireReviewed(run.review)
    }
    const {next,changes,ops}=await propose(base,t,{signal,emit,blobs:this.#blobs,model:this.#options.model??modelFromEnv(),
      history:rev=>this.read(rev),permissions,inspect})
    const candidate=parse(documentSchema,next)
    if(!run.review)inspect(candidate)
    emit('rendering')
    const rendered=render(candidate,this.#blobs,{kind:'draft',draftId,baseRevision})
    const {preview}=rendered
    emit('reviewing')
    if(t.mode==='edit'){
      const before=typeset(toDeck(base,this.#blobs),base.deck.theme.themeId)
      const protectedParts=(pages:typeof before.pages,doc:DocumentV1)=>pages.map((p,i)=>{
        const group=doc.deck.slides[i]!.blocks.find(b=>b.blockId===t.target.blockId)
        const parts=p.parts.filter(v=>{
          if(v.ownerBlockId!==t.target.blockId)return true
          if(!t.target.itemId)return false
          return group?.type!=='card-grid'||v.itemIndex===undefined||group.items[v.itemIndex]?.itemId!==t.target.itemId
        })
        return {parts,panels:p.panels,background:p.background}
      })
      requireValid(isDeepStrictEqual(protectedParts(before.pages,base),protectedParts(rendered.pages,candidate)),
        'LAYOUT_DRIFT','未选中的元素发生变化')
    }
    requireValid(this.read().revision===baseRevision,'REVISION_CONFLICT','正式版本已有更新')
    const renderId=preview.map.renderId
    const draft:Draft={preview,...parse(draftSchema,{projectId,requestId,draftId,baseRevision,renderId,candidate,changes,ops,
      mode:t.mode,checks:{structural:'passed',semantic:'passed',layout:'passed',visual:'skipped'},
      createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+(this.#options.ttlMs??1800000)).toISOString()})}
    run.draft=draft
    const affectedSlideIds=preview.map.pages.filter((p,i)=>p.preview.contentHash!==previous?.map.pages[i]?.preview.contentHash).map(p=>p.slideId)
    this.#emit(run,'awaiting_confirmation',{draftId,baseRevision,beforeRenderId:previous?.map.renderId,
      afterRenderId:renderId,changes,affectedSlideIds,checks:draft.checks})
    return draft
  }
  cancel(id:string){
    const active=this.#active.get(id)
    const run=active?.run??this.status(id)
    if(run.events.at(-1)?.state==='cancelled')return
    requireValid(active||run.draft,'FINISHED','任务已结束')
    active?.controller.abort(new AgentError('CANCELLED','任务已取消'))
    delete run.draft
    this.#emit(run,'cancelled')
  }
  confirm(input:unknown){
    const c=parse(confirmSchema,input)
    const run=this.status(c.requestId)
    const ready=run.events.find(e=>e.state==='awaiting_confirmation')?.detail
    requireValid(ready&&ready.draftId===c.draftId&&ready.afterRenderId===c.renderId&&run.task.baseRevision===c.baseRevision,
      'INVALID_DRAFT','确认信息不匹配')
    if(run.result)return run.result
    const draft=run.draft
    requireValid(draft,'INVALID_DRAFT','草稿已失效')
    const allowed=this.#options.authorize?.(structuredClone(run.task))
    requireValid(!allowed||draft.ops.every(op=>allowed.includes(op.op)),'OUT_OF_SCOPE','权限已变更')
    this.#db.exec('BEGIN IMMEDIATE')
    try{
      const base=this.read()
      if(base.revision!==c.baseRevision){
        delete run.draft
        this.#emit(run,'conflicted',{code:'REVISION_CONFLICT'},false)
      }else{
        const doc=parse(documentSchema,draft.candidate)
        const review=assessFacts(base,doc,run.task,c.draftId)
        requireValid(isDeepStrictEqual(review,run.review)&&
          (run.task.mode==='restore'||isDeepStrictEqual(base.deck.sources,doc.deck.sources)),
          'STALE_REVIEW','来源、草稿或核验规则变化，请重新发起任务')
        requireReviewed(review)
        const bindings=run.task.mode==='restore'?this.evidence(run.task.targetRevision):
          mergeBindings(this.evidence(base.revision),review,run.task)
        this.#emit(run,'committing',undefined,false)
        doc.revision=c.baseRevision+1
        doc.metadata.updatedAt=new Date().toISOString()
        const p=draft.preview
        p.map=layoutSchema.parse({...p.map,renderId:crypto.randomUUID(),documentRef:{kind:'revision',revision:doc.revision}})
        this.#insert(doc,p)
        this.#db.prepare('INSERT INTO revision_evidence VALUES(?,?)').run(doc.revision,JSON.stringify(bindings))
        run.result=doc
        delete run.draft
        this.#emit(run,'completed',{previousRevision:c.baseRevision,revision:doc.revision,affectedSlideIds:ready.affectedSlideIds},false)
      }
      this.#db.exec('COMMIT')
    }catch(e){this.#db.exec('ROLLBACK');throw e}
    if(run.result)this.#notify(run.events.at(-2)!)
    this.#notify(run.events.at(-1)!)
    requireValid(run.result,'REVISION_CONFLICT','请刷新版本后重新选择')
    return run.result
  }
}
