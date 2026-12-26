import { asPracticeResult, type PracticeResult } from '../practicePreviews'
import type { BuildSession } from '../schedulePreviews'
import { schedulerModule, type WorkerLike } from '../scheduler/engine.web'
import { type EngineFailure, EngineFailureError } from '../scheduler/wire'
import { answerPracticeLimit, type PracticeInput } from './buildPractices'

declare const TS_SCHEDULER_WORKER_URL: string | undefined

export interface WebPracticeOptions {
  createWorker?: () => WorkerLike
  module?: typeof schedulerModule
  /** How long a worker has to load the module before it counts as broken. */
  readyMs?: number
}

/** What the worker says of a practice build (`schedulerWorker.ts`). */
type Reply =
  | { type: 'ready' }
  | { type: 'failed'; reason?: unknown }
  | { type: 'practice-week'; week: number; weeks: number }
  | {
      type: 'practice-limit'
      limit: Parameters<typeof answerPracticeLimit>[0]
    }
  | { type: 'practice-failed'; reason?: unknown; failure?: EngineFailure }
  | { type: 'practices'; result: unknown }

const canceled = (): EngineFailureError =>
  new EngineFailureError('canceled', 'Practice build canceled')

function pageWorker(): WorkerLike {
  if (typeof TS_SCHEDULER_WORKER_URL !== 'string')
    throw new Error('The practice scheduler could not load.')
  const WorkerConstructor = (
    globalThis as unknown as { Worker: new (url: string) => WorkerLike }
  ).Worker
  return new WorkerConstructor(TS_SCHEDULER_WORKER_URL)
}

/**
 * Practices in the browser: each build has a scheduler worker of its own,
 * given the page's module first, which places them week by week, tells each
 * week as it comes to it and waits at the time limit for the session's
 * answer. Canceling ends the worker.
 */
export async function buildDevicePractices(
  input: PracticeInput,
  session: BuildSession = {},
  {
    createWorker = pageWorker,
    module = schedulerModule,
    readyMs = 60_000
  }: WebPracticeOptions = {}
): Promise<PracticeResult> {
  const { signal, onProgress } = session
  // Read afresh: the abort may come while the module loads.
  const checkAbort = (): void => {
    if (signal?.aborted === true) throw canceled()
  }
  checkAbort()
  const bytes = await module()
  checkAbort()
  if ('kind' in bytes)
    throw new EngineFailureError(bytes.failure, bytes.message)
  const worker = createWorker()
  let stop = (): void => undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<PracticeResult>((resolve, reject) => {
      stop = () => {
        reject(canceled())
      }
      let ready = false
      const broken = (reason: unknown): void => {
        reject(
          new EngineFailureError(
            ready ? 'broken' : 'noSolver',
            typeof reason === 'string' && reason !== ''
              ? reason
              : 'The practice scheduler stopped working.'
          )
        )
      }
      timer = setTimeout(() => {
        broken(undefined)
      }, readyMs)
      worker.onerror = () => {
        broken(undefined)
      }
      worker.onmessage = ({ data }) => {
        const message = data as Reply
        switch (message.type) {
          case 'ready':
            clearTimeout(timer)
            ready = true
            worker.postMessage({ type: 'build-practices', input })
            break
          case 'failed':
            broken(message.reason)
            break
          case 'practice-week':
            onProgress?.({
              kind: 'phase-start',
              phase: 'practices',
              detail: { week: message.week, weeks: message.weeks }
            })
            break
          case 'practice-limit':
            answerPracticeLimit(message.limit, session)
              .then(choice => {
                if (choice === 'cancel') stop()
                else worker.postMessage({ type: 'practice-decide', choice })
              })
              .catch(reject)
            break
          case 'practice-failed':
            reject(
              new EngineFailureError(
                message.failure ?? 'broken',
                typeof message.reason === 'string'
                  ? message.reason
                  : 'Could not build the practices.'
              )
            )
            break
          case 'practices':
            try {
              resolve(asPracticeResult(message.result))
            } catch (error) {
              reject(error)
            }
        }
      }
      signal?.addEventListener('abort', stop, { once: true })
      // The page keeps its bytes for the next worker.
      worker.postMessage({ type: 'init', bytes: bytes.slice(0) })
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
    worker.terminate()
  }
}
