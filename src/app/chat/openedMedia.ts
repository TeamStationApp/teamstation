import { Image } from 'react-native'

import type { AttachmentRef } from '../../common/chatContent'
import type { ChatFileOps } from './AttachmentView'
import { SharedLoads } from './engine/posterCache'
import type { ChatScreenEngine } from './screenEngine'

/**
 * The opened photos and videos of a chat, as the URIs they are drawn, played
 * and shared from: one store for the tiles of a history and the viewer over
 * it, so what a tile has opened is never asked for again. Whoever draws a file
 * holds it. A row that goes lets go of its own hold alone, and takes nothing
 * from the viewer.
 */

/** What files that nobody holds may take, kept for the next one to ask. */
const IDLE_BYTES = 120 * 1024 * 1024

type Engine = Pick<ChatScreenEngine, 'openAttachment' | 'blockRevision'> &
  Partial<Pick<ChatScreenEngine, 'subscribe'>>
type Files = Pick<ChatFileOps, 'bytesUri' | 'releaseUri'>

export interface OpenedFile {
  uri: string
  /** What the file itself measures, once that is known. */
  width?: number
  height?: number
}

export interface HeldFile {
  file: OpenedFile
  /** Lets go of it. Only the first call counts. */
  release: () => void
}

interface Kept {
  file: OpenedFile
  size: number
  holders: number
  measured?: Promise<void>
}

const keyOf = (ref: AttachmentRef): string => `${ref.id} ${ref.digest}`

export class OpenedMedia {
  /** Least recently used first. */
  private kept = new Map<string, Kept>()
  private readonly loads = new SharedLoads<Kept>(Infinity)
  private revision: number | undefined
  private readonly posterListeners = new Set<() => void>()

  constructor(
    private readonly engine: Engine,
    private readonly files: Files
  ) {
    this.revision = engine.blockRevision
  }

  /**
   * Lets go of everything opened under an earlier block list. What is held
   * goes with its last hold, and is not handed out again. What is still on its
   * way is left alone: the engine hands none of it over.
   */
  check(): void {
    const { blockRevision } = this.engine
    if (blockRevision === this.revision) return
    this.revision = blockRevision
    this.forget()
  }

  /** Forgets every file, and deletes those that nobody holds. */
  clear(): void {
    this.loads.clear()
    this.forget()
  }

  private forget(): void {
    const { kept } = this
    this.kept = new Map()
    for (const one of kept.values()) if (one.holders === 0) this.drop(one)
  }

  /** A file that is there already. */
  peek(ref: AttachmentRef): OpenedFile | undefined {
    this.check()
    return this.kept.get(keyOf(ref))?.file
  }

  /** Opens a file, once however many ask for it, and holds it. */
  async acquire(ref: AttachmentRef, signal?: AbortSignal): Promise<HeldFile> {
    this.check()
    const key = keyOf(ref)
    const here = this.kept.get(key)
    if (here != null) return this.hold(key, here)
    const kept = await this.loads.join(
      // Never one that began under an earlier block list, which must fail.
      `${this.revision} ${key}`,
      async wanted => {
        const { kept: into } = this
        const bytes = await this.engine.openAttachment(ref, wanted)
        const uri = await this.files.bytesUri(
          bytes,
          ref.contentType,
          ref.fileName
        )
        const made: Kept = { file: { uri }, size: ref.size, holders: 0 }
        // Overtaken by a new block list, or by the last one who asked leaving.
        if (into !== this.kept || wanted.aborted) {
          this.drop(made)
          throw new Error('Attachment is no longer wanted')
        }
        into.set(key, made)
        return made
      },
      signal
    )
    return this.hold(key, kept)
  }

  /**
   * What an opened photo measures, for one whose reference does not say. None
   * of a format this device cannot draw.
   */
  async measure(ref: AttachmentRef): Promise<OpenedFile | undefined> {
    const kept = this.kept.get(keyOf(ref))
    if (kept == null) return undefined
    kept.measured ??= new Promise(resolve => {
      Image.getSize(
        kept.file.uri,
        (width, height) => {
          if (width > 0 && height > 0)
            kept.file = { ...kept.file, width, height }
          resolve()
        },
        () => {
          resolve()
        }
      )
    })
    await kept.measured
    return kept.file
  }

  /** Hears of a poster made here for a video sent without one. */
  onPoster(listener: () => void): () => void {
    this.posterListeners.add(listener)
    return () => {
      this.posterListeners.delete(listener)
    }
  }

  posterMade(): void {
    for (const listener of [...this.posterListeners]) listener()
  }

  private hold(key: string, kept: Kept): HeldFile {
    kept.holders += 1
    this.used(key, kept)
    let held = true
    return {
      file: kept.file,
      release: () => {
        if (!held) return
        held = false
        kept.holders -= 1
        if (kept.holders > 0) return
        if (this.kept.get(key) !== kept) {
          this.drop(kept)
          return
        }
        this.used(key, kept)
        this.trim()
      }
    }
  }

  private used(key: string, kept: Kept): void {
    if (this.kept.get(key) !== kept) return
    this.kept.delete(key)
    this.kept.set(key, kept)
  }

  private trim(): void {
    const idle = [...this.kept].filter(([, one]) => one.holders === 0)
    let total = idle.reduce((sum, [, one]) => sum + one.size, 0)
    for (const [key, one] of idle) {
      if (total <= IDLE_BYTES) return
      total -= one.size
      this.kept.delete(key)
      this.drop(one)
    }
  }

  private drop(kept: Kept): void {
    this.files.releaseUri(kept.file.uri).catch(() => undefined)
  }
}

const stores = new WeakMap<object, WeakMap<object, OpenedMedia>>()

/** The one store of an engine's opened media. */
export function openedMediaOf(engine: Engine, files: Files): OpenedMedia {
  let own = stores.get(engine)
  if (own == null) stores.set(engine, (own = new WeakMap()))
  let store = own.get(files)
  if (store == null) {
    const made = new OpenedMedia(engine, files)
    own.set(files, (store = made))
    // Nobody may ask for a file again after a block: it goes all the same.
    engine.subscribe?.(() => {
      made.check()
    })
  }
  return store
}

/** Whether an attachment is a photo; what is not, in a viewer, is a video. */
export const isPhoto = (ref: Pick<AttachmentRef, 'contentType'>): boolean =>
  ref.contentType.startsWith('image/')
