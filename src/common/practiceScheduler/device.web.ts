import { asPracticeResult, type PracticeResult } from '../practicePreviews'
import type { BuildSession } from '../schedulePreviews'
import type { WorkerLike } from '../scheduler/engine.web'
import type { PracticeInput } from './buildPractices'

declare const TS_SCHEDULER_WORKER_URL: string | undefined

/** Each practice build uses the same scheduler bundle in its own cancelable worker. */
export async function buildDevicePractices(
  input: PracticeInput,
  { signal }: BuildSession = {},
  createWorker: () => WorkerLike = () => {
    if (typeof TS_SCHEDULER_WORKER_URL !== 'string')
      throw new Error('The practice scheduler could not load.')
    const WorkerConstructor = (
      globalThis as unknown as { Worker: new (url: string) => WorkerLike }
    ).Worker
    return new WorkerConstructor(TS_SCHEDULER_WORKER_URL)
  }
): Promise<PracticeResult> {
  if (signal?.aborted === true) throw new Error('Practice build canceled')
  const worker = createWorker()
  let stop: () => void
  try {
    return await new Promise<PracticeResult>((resolve, reject) => {
      stop = () => {
        reject(new Error('Practice build canceled'))
      }
      worker.onerror = () => {
        reject(new Error('The practice scheduler stopped working.'))
      }
      worker.onmessage = ({ data }) => {
        const message = data as {
          type?: unknown
          result?: unknown
          reason?: unknown
        } | null
        if (message?.type === 'practice-failed') {
          reject(
            new Error(
              typeof message.reason === 'string'
                ? message.reason
                : 'Could not build the practices.'
            )
          )
        } else if (message?.type === 'practices') {
          try {
            resolve(asPracticeResult(message.result))
          } catch (error) {
            reject(error)
          }
        }
      }
      signal?.addEventListener('abort', stop, { once: true })
      if (signal?.aborted === true) stop()
      else worker.postMessage({ type: 'build-practices', input })
    })
  } finally {
    signal?.removeEventListener('abort', stop!)
    worker.terminate()
  }
}
