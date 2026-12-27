import { ChatEngineError } from './context'

/**
 * What keeps the small pictures of a chat from being asked for again and again
 * as a history scrolls: a bounded cache of the opened ones, and loads that are
 * shared, few at a time, and dropped once nobody waits for them.
 */

/** Opened pictures, least recently shown first, for one block revision. */
export class ImageCache {
  private readonly kept = new Map<string, Uint8Array>()
  private revision = -1

  constructor(private readonly most: number) {}

  /** The picture, which is then the last to go. */
  get(key: string, revision: number): Uint8Array | undefined {
    if (revision !== this.revision) return undefined
    const bytes = this.kept.get(key)
    if (bytes != null) this.put(key, bytes, revision)
    return bytes
  }

  put(key: string, bytes: Uint8Array, revision: number): void {
    if (revision !== this.revision) {
      this.kept.clear()
      this.revision = revision
    }
    this.kept.delete(key)
    this.kept.set(key, bytes)
    if (this.kept.size > this.most)
      this.kept.delete(this.kept.keys().next().value!)
  }

  clear(): void {
    this.kept.clear()
  }
}

interface Load<T> {
  controller: AbortController
  callers: number
  answer: Promise<T>
}

const cancelled = (): ChatEngineError =>
  new ChatEngineError('attachment', 'Cancelled')

/** How long a tile stands before what it shows is asked for. */
export const STANDS_MS = 150

/**
 * Waits until who asked, by its signal, has stood for a moment. A list draws
 * rows it leaves at once: its first ones on its way to the end, and those a
 * fling goes past. Nothing is asked of the server for them.
 */
export async function stands(signal?: AbortSignal): Promise<void> {
  if (signal == null) return
  if (signal.aborted) throw cancelled()
  await new Promise<void>((resolve, reject) => {
    const left = (): void => {
      clearTimeout(timer)
      reject(cancelled())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', left)
      resolve()
    }, STANDS_MS)
    signal.addEventListener('abort', left, { once: true })
  })
}

/**
 * Work asked for by a key: who asks for a key under way joins it. At most
 * `atOnce` run, and the rest wait in the order they were asked for. Work whose
 * last caller has gone is aborted, and never starts if it still waits.
 */
export class SharedLoads<T> {
  private readonly loads = new Map<string, Load<T>>()
  private readonly waiting: Array<() => void> = []
  private running = 0

  constructor(private readonly atOnce: number) {}

  async join(
    key: string,
    work: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    if (signal?.aborted === true) throw cancelled()
    const load = this.loads.get(key) ?? this.start(key, work)
    load.callers += 1
    if (signal == null) return await load.answer
    return await new Promise<T>((resolve, reject) => {
      const left = (): void => {
        load.callers -= 1
        if (load.callers === 0) this.drop(key, load)
        reject(cancelled())
      }
      signal.addEventListener('abort', left)
      load.answer.then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', left)
      })
    })
  }

  /** Aborts everything. */
  clear(): void {
    for (const [key, load] of [...this.loads]) this.drop(key, load)
  }

  private start(
    key: string,
    work: (signal: AbortSignal) => Promise<T>
  ): Load<T> {
    const controller = new AbortController()
    const load: Load<T> = {
      controller,
      callers: 0,
      answer: this.inTurn(work, controller.signal).finally(() => {
        if (this.loads.get(key) === load) this.loads.delete(key)
      })
    }
    // Once every caller has left, nobody hears how it ended.
    load.answer.catch(() => undefined)
    this.loads.set(key, load)
    return load
  }

  private drop(key: string, load: Load<T>): void {
    if (this.loads.get(key) === load) this.loads.delete(key)
    load.controller.abort()
  }

  private async inTurn(
    work: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal
  ): Promise<T> {
    if (this.running >= this.atOnce)
      await new Promise<void>((resolve, reject) => {
        const go = (): void => {
          signal.removeEventListener('abort', leave)
          resolve()
        }
        const leave = (): void => {
          this.waiting.splice(this.waiting.indexOf(go), 1)
          reject(cancelled())
        }
        signal.addEventListener('abort', leave, { once: true })
        this.waiting.push(go)
      })
    else this.running += 1
    // The turn is handed from one to the next, so none slips in between.
    try {
      return await work(signal)
    } finally {
      const next = this.waiting.shift()
      if (next == null) this.running -= 1
      else next()
    }
  }
}
