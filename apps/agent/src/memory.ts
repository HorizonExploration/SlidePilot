import { requireValid, snapshotSchema, parse, type Project, type Snapshot, type Deck } from './protocol.ts'
import { reviewDeck } from './reviewer.ts'

// Session-local snapshots. Durable storage and authorization belong to the host.
export class ProjectMemory {
  #projects = new Map<string, Snapshot[]>()

  open(project: Project) {
    const snapshot = parse(snapshotSchema, project)
    requireValid(!this.#projects.has(snapshot.projectId), 'ALREADY_OPEN', '项目已存在')
    reviewDeck(snapshot.deck, snapshot.settings)
    this.#projects.set(snapshot.projectId, [snapshot])
  }

  read(id: string, revision?: number): Snapshot {
    const current = this.#projects.get(id)?.at(-1)
    requireValid(current, 'NOT_FOUND', '请先加载项目')
    requireValid(revision === undefined || revision === current.revision, 'REVISION_CONFLICT', '项目已有新版，请刷新并重新选择')
    return structuredClone(current)
  }

  commit(id: string, revision: number, deck: Deck): Snapshot {
    const current = this.read(id, revision)
    reviewDeck(deck, current.settings)
    const next = { ...current, revision: revision + 1, deck: structuredClone(deck) }
    const versions = this.#projects.get(id)!
    versions.push(next)
    if (versions.length > 32) versions.shift()
    return structuredClone(next)
  }

  restore(id: string, revision: number, targetRevision: number) {
    const target = this.#projects.get(id)?.find(v => v.revision === targetRevision)
    requireValid(target && targetRevision < revision, 'NOT_FOUND', '历史版本不可用')
    return this.commit(id, revision, target.deck)
  }
}

export { MemoryManager } from './memory/manager.ts'
export type { Embed, Query } from './memory/catalog.ts'
