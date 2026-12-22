import assert from 'node:assert/strict'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WorkerLike } from '../scheduler/engine.web'
import type { PracticeInput } from './buildPractices'
import { buildDevicePractices } from './device'
import { buildDevicePractices as buildOnWeb } from './device.web'

const input: PracticeInput = {
  divisions: [],
  fields: [],
  fieldBusy: [],
  teamBusy: [],
  gameDays: {},
  headCoaches: {},
  notBefore: 0
}
const result = { practices: [], shortfalls: [] }

function fixture(send: (worker: WorkerLike, message: unknown) => void): {
  worker: WorkerLike
  closed: () => number
} {
  let closed = 0
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: message => {
      send(worker, message)
    },
    terminate: () => {
      closed++
    }
  }
  return { worker, closed: () => closed }
}

describe('practice builds on the device', () => {
  it('runs the JavaScript engine, giving a queued cancellation a turn first', async () => {
    expect(await buildDevicePractices(input)).deep.equals(result)
    const stop = new AbortController()
    const reply = buildDevicePractices(input, { signal: stop.signal })
    stop.abort()
    await assert.rejects(reply, /canceled/)
  })

  it('interrupts work after the device search has started', async () => {
    const stop = new AbortController()
    let started = false
    const fieldBusy = Array.from({ length: 300 }, (_, index) => ({
      get fieldId() {
        if (!started) {
          started = true
          setTimeout(() => {
            stop.abort()
          }, 0)
        }
        return 'field'
      },
      start: index,
      end: index + 1
    }))
    await assert.rejects(
      buildDevicePractices({ ...input, fieldBusy }, { signal: stop.signal }),
      /canceled/
    )
    expect(started).equals(true)
    expect(await buildDevicePractices({ ...input, fieldBusy })).deep.equals(
      result
    )
  })

  it('uses the scheduler worker’s practice message and returns its validated reply', async () => {
    const { worker, closed } = fixture((w, message) => {
      expect(message).deep.equals({ type: 'build-practices', input })
      w.onmessage?.({ data: { type: 'ready' } })
      w.onmessage?.({ data: { type: 'practices', result } })
    })
    expect(await buildOnWeb(input, undefined, () => worker)).deep.equals(result)
    expect(closed()).equals(1)
  })

  it('terminates the worker on abort, a worker error, or an invalid result', async () => {
    const stop = new AbortController()
    const working = fixture(() => {
      stop.abort()
    })
    await assert.rejects(
      buildOnWeb(input, { signal: stop.signal }, () => working.worker),
      /canceled/
    )
    expect(working.closed()).equals(1)
    await assert.rejects(
      buildOnWeb(input, { signal: stop.signal }, () => {
        throw new Error('should not start')
      }),
      /canceled/
    )
    for (const fail of [
      (worker: WorkerLike) => worker.onerror?.({}),
      (worker: WorkerLike) =>
        worker.onmessage?.({
          data: { type: 'practice-failed', reason: 'No worker' }
        }),
      (worker: WorkerLike) =>
        worker.onmessage?.({ data: { type: 'practice-failed' } }),
      (worker: WorkerLike) =>
        worker.onmessage?.({
          data: { type: 'practices', result: { practices: [{}] } }
        })
    ]) {
      const broken = fixture(fail)
      await assert.rejects(buildOnWeb(input, undefined, () => broken.worker))
      expect(broken.closed()).equals(1)
    }
    await assert.rejects(buildOnWeb(input), /scheduler could not load/)
  })
})
