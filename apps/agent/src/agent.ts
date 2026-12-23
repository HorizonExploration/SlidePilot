import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { AgentError, generateSchema, parse, requestSchema, requireValid,
  type Generate, type Request, type Project, type Deck, type Outline, type Operation, type Change, type Snapshot } from './protocol.ts'
import { createAsk, modelFromEnv, type Model } from './model.ts'
import { ProjectMemory } from './memory.ts'
import { plan, generatePage, type DesignContext } from './generation.ts'
import { edit, selectBlock } from './editor.ts'
import { inspectRender, PageIssue, type Renderer } from './reviewer.ts'

export * from './protocol.ts'
export { MemoryManager, type Embed, type Query } from './memory.ts'
export { httpModel, modelFromEnv, visualReviewer, type Model, type ModelCall, type ModelOptions } from './model.ts'
export type { Renderer, RenderResult, Box } from './reviewer.ts'

type State = 'planning' | 'generating' | 'editing' | 'reviewing' | 'repairing' | 'awaiting_confirmation' |
  'completed' | 'failed' | 'cancelled'
export type Progress = {
  projectId: string, requestId: string, seq: number, state: State, elapsedMs: number,
  page?: number, code?: string
}
export type Draft = {
  draftId: string, baseRevision: number, deck: Deck, outline?: Outline,
  changes: Change[], ops: Operation[], previewId?: string, checks: 'structural' | 'rendered'
}
type Entry = {
  request: Request, controller: AbortController, events: Progress[], draft?: Draft,
  committed?: Snapshot, pending: Promise<Draft>, start: number
}
type Options = {
  design?: DesignContext
  model?: Model
  renderer?: Renderer
  onEvent?: (event: Progress) => void
  beforeRender?: (candidate: Pick<Draft, 'deck' | 'changes' | 'ops'>) => void
}
const key = (projectId: string, requestId: string) => JSON.stringify([projectId, requestId])

export class SlideAgent {
  #design?:DesignContext
  #model: Model
  #renderer?: Renderer
  #listener?: Options['onEvent']
  #beforeRender?: Options['beforeRender']
  #memory = new ProjectMemory()
  #runs = new Map<string, Entry>()

  constructor(options: Options = {}) {
    this.#design = options.design
    this.#model = options.model ?? modelFromEnv()
    this.#renderer = options.renderer
    this.#listener = options.onEvent
    this.#beforeRender = options.beforeRender
  }

  open(project: Project) { this.#memory.open(project) }
  read(projectId: string) { return this.#memory.read(projectId) }
  restore(projectId: string, revision: number, targetRevision: number) {
    return this.#memory.restore(projectId, revision, targetRevision)
  }

  // Optional read-only planning pass. Call run({...request, outline}) after review.
  async outline(input: Generate, signal = new AbortController().signal): Promise<Outline> {
    const request = parse(generateSchema, input)
    const { settings } = this.#memory.read(request.projectId, request.baseRevision)
    const ask = createAsk(this.#model, settings.localOnly, signal)
    signal.throwIfAborted()
    const result = await plan(request, settings, ask, undefined, undefined, this.#design)
    signal.throwIfAborted()
    this.#memory.read(request.projectId, request.baseRevision)
    return result
  }

  #find(projectId: string, requestId: string) {
    const entry = this.#runs.get(key(projectId, requestId))
    requireValid(entry, 'NOT_FOUND', '任务不存在')
    return entry
  }
  events(projectId: string, requestId: string) {
    return structuredClone(this.#find(projectId, requestId).events)
  }
  #emit(entry: Entry, state: State, detail: Pick<Progress, 'page' | 'code'> = {}) {
    const { projectId, requestId } = entry.request
    const event = { projectId, requestId, seq: entry.events.length + 1,
      elapsedMs: Math.round(performance.now() - entry.start), state, ...detail }
    entry.events.push(event)
    try { this.#listener?.({ ...event }) } catch { /* Observers cannot change the transaction result. */ }
  }

  async run(input: Request): Promise<Draft> {
    const request = parse(requestSchema, input)
    const { projectId, requestId } = request
    const id = key(projectId, requestId)
    const existing = this.#runs.get(id)
    if (existing) {
      requireValid(isDeepStrictEqual(existing.request, request), 'REQUEST_CONFLICT', '同一请求 ID 不能用于不同任务')
      existing.controller.signal.throwIfAborted()
      return structuredClone(await existing.pending)
    }
    // Register before the first event so concurrent retries share the same work.
    const entry: Entry = {
      request, controller: new AbortController(), events: [], start: performance.now(),
      pending: Promise.resolve().then(() => this.#execute(entry)).catch(error => {
        if (entry.controller.signal.aborted) throw entry.controller.signal.reason
        this.#emit(entry, 'failed', { code: error instanceof AgentError ? error.code : 'INTERNAL' })
        throw error
      })
    }
    this.#runs.set(id, entry)
    return structuredClone(await entry.pending)
  }

  cancel(projectId: string, requestId: string) {
    const entry = this.#find(projectId, requestId)
    if (entry.controller.signal.aborted) return
    requireValid(!entry.committed && entry.events.at(-1)?.state !== 'failed', 'FINISHED', '任务已结束')
    entry.controller.abort(new AgentError('CANCELLED', '任务已取消'))
    entry.draft = undefined
    this.#emit(entry, 'cancelled')
  }

  confirm(projectId: string, requestId: string, draftId: string): Snapshot {
    const entry = this.#find(projectId, requestId)
    const draft = entry.draft
    requireValid(draft && draft.draftId === draftId, 'INVALID_DRAFT', '请确认当前任务的有效草稿')
    if (!entry.committed) {
      const req=entry.request
      const before=this.#design && req.mode==='edit'?
        this.#memory.read(projectId,draft.baseRevision).deck.slides.find(s=>s.slideId===req.slideId):undefined
      entry.committed = this.#memory.commit(projectId, draft.baseRevision, draft.deck)
      let code:string|undefined
      if(before && this.#design){
        const after=draft.deck.slides.find(s=>s.slideId===before.slideId)
        if(after){
          try { this.#design.memory.edit(this.#design.theme,before,after) }
          catch { code='MEMORY_WRITE_FAILED' }
        }
      }
      this.#emit(entry, 'completed',code?{code}:{})
    }
    return structuredClone(entry.committed)
  }

  // The host can release a finished run after its own deduplication window.
  forget(projectId: string, requestId: string) {
    const entry = this.#find(projectId, requestId)
    requireValid(['completed','cancelled','failed'].includes(entry.events.at(-1)?.state ?? ''),
      'ACTIVE', '请先确认或取消任务')
    this.#runs.delete(key(projectId, requestId))
  }

  async #execute(entry: Entry): Promise<Draft> {
    const req = entry.request
    const { projectId, baseRevision } = req
    const { deck: base, settings } = this.#memory.read(projectId, baseRevision)
    const signal = entry.controller.signal
    const ask = createAsk(this.#model, settings.localOnly, signal)
    const emit = (state: State, page?: number, code?: string) => {
      signal.throwIfAborted()
      this.#emit(entry, state, { page, code })
      signal.throwIfAborted()
    }
    let budget = 2
    const errors = new Set<string>()
    const retry = (error: unknown, page?: number) => {
      signal.throwIfAborted()
      if (!(error instanceof AgentError && error.repairable) || !budget) throw error
      const signature = [page, error.code, error.message].join('|')
      if (errors.has(signature)) throw error
      errors.add(signature)
      budget--
      emit('repairing', page, error.code)
      return error.code + ': ' + error.message
    }
    const renderer = this.#renderer
    let previewId: string | undefined
    let outline: Outline | undefined
    let deck: Deck
    let changes: Change[] = []
    let ops: Operation[] = []
    if (req.mode === 'edit') {
      const { block } = selectBlock(base, req)
      const baseline = renderer ? inspectRender(await renderer(structuredClone(base), signal), base) : undefined
      let feedback: string | undefined
      for (;;) {
        emit('editing')
        let direct = !!req.ops
        try {
          const candidate = await edit(base, req, settings, ask, feedback)
          direct = candidate.direct
          deck = candidate.deck
          changes = candidate.changes
          ops = candidate.ops
          emit('reviewing')
          this.#beforeRender?.(structuredClone({deck,changes,ops}))
          if (renderer && baseline) {
            const rendered = inspectRender(await renderer(structuredClone(deck), signal), deck, baseline.boxes, block.blockId)
            requireValid(rendered.width === baseline.width && rendered.height === baseline.height, 'LAYOUT_DRIFT', '画布尺寸发生变化')
            previewId = rendered.previewId
          }
          break
        } catch (err) {
          if (direct) throw err
          feedback = retry(err)
        }
      }
    } else {
      let feedback: string | undefined
      while (!outline) {
        emit('planning')
        try { outline = await plan(req, settings, ask, feedback, undefined, this.#design) }
        catch (err) {
          if (req.outline) throw err
          feedback = retry(err)
        }
      }
      const pages = outline.pages
      deck = { sources: req.sources, slides: [] }
      const generate = async (index: number, reason?: string) => {
        for (;;) {
          emit('generating', index + 1)
          try {
            deck.slides[index] = await generatePage(req, pages[index]!, index, settings, ask, reason, undefined, this.#design)
            return
          } catch (err) { reason = retry(err, index + 1) }
        }
      }
      for (let i = 0; i < pages.length; i++) await generate(i)
      for (;;) {
        emit('reviewing')
        this.#beforeRender?.(structuredClone({deck,changes,ops}))
        if (!renderer) break
        const result = await renderer(structuredClone(deck), signal)
        signal.throwIfAborted()
        try {
          previewId = inspectRender(result, deck).previewId
          break
        } catch (err) {
          const slideId = err instanceof PageIssue ? err.slideId : !result.ok ? result.slideId : undefined
          const index = deck.slides.findIndex(p => p.slideId === slideId)
          if (index < 0) throw err
          await generate(index, retry(err, index + 1))
        }
      }
    }
    signal.throwIfAborted()
    this.#memory.read(projectId, baseRevision)
    const draft: Draft = { draftId: randomUUID(), baseRevision, deck, changes, ops, outline, previewId,
      checks: renderer ? 'rendered' : 'structural' }
    entry.draft = draft
    emit('awaiting_confirmation')
    return draft
  }
}

export { exportDeck, type ExportOptions } from './export.ts'
export { chooseTheme, themes, type Theme } from './layout.ts'
export { typstRenderer } from './typst.ts'
