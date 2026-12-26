import assert from 'node:assert/strict'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { practiceDeviceFixture } from '../../test/practiceDeviceFixture'
import { solvePracticeWeek } from '../../test/practiceSolver'
import type { BuildSession, PracticeLimit } from '../schedulePreviews'
import type { WorkerLike } from '../scheduler/engine.web'
import { EngineFailureError } from '../scheduler/wire'
import type { PracticeInput } from './buildPractices'
import { buildDevicePractices } from './device'
import { buildDevicePractices as buildOnWeb } from './device.web'
import { buildNativePractices } from './nativeDevice'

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

/** The phones' module as the Node addon stands in for it. */
const native = {
  solvePracticeWeek: (request: string) => ({
    promise: Promise.resolve(solvePracticeWeek(request)),
    cancel: () => undefined
  })
}
const loadModule = async (): Promise<ArrayBuffer> => new ArrayBuffer(8)

async function failure(run: Promise<unknown>): Promise<EngineFailureError> {
  try {
    await run
  } catch (error) {
    if (error instanceof EngineFailureError) return error
    throw error
  }
  throw new Error('The build did not fail')
}

describe('practice builds on the device', () => {
  it('solves each week with the addon in Node', async () => {
    const built = await buildDevicePractices(practiceDeviceFixture())
    expect(built.practices.map(p => p.teamId)).deep.equals(['hawks'])
    expect(await buildDevicePractices(input)).deep.equals(result)
  })

  it('solves each week with the phones’ module, giving a queued cancellation a turn first', async () => {
    const built = await buildNativePractices(native, practiceDeviceFixture())
    expect(built.practices.map(p => p.teamId)).deep.equals(['hawks'])
    expect(built.shortfalls).deep.equals([])
    const stop = new AbortController()
    const reply = buildNativePractices(native, input, {
      signal: stop.signal
    })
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
      buildNativePractices(
        native,
        { ...input, fieldBusy },
        { signal: stop.signal }
      ),
      /canceled/
    )
    expect(started).equals(true)
    expect(
      await buildNativePractices(native, { ...input, fieldBusy })
    ).deep.equals(result)
  })

  it('is noSolver in an app without the module, and cancels a week being solved', async () => {
    expect((await failure(buildNativePractices(null, input))).failure).equals(
      'noSolver'
    )
    const stop = new AbortController()
    let canceled = 0
    const error = await failure(
      buildNativePractices(
        {
          solvePracticeWeek: () => ({
            promise: new Promise<string>(resolve => {
              setTimeout(() => {
                stop.abort()
                resolve(
                  '{"kind":"failure","failure":"canceled","message":"stopped"}'
                )
              }, 0)
            }),
            cancel: () => {
              canceled++
            }
          })
        },
        practiceDeviceFixture(),
        { signal: stop.signal }
      )
    )
    expect(error.failure).equals('canceled')
    expect(canceled).equals(1)
  })

  it('gives the scheduler worker the page’s module, tells each week and returns its validated reply', async () => {
    const sent: unknown[] = []
    const { worker, closed } = fixture((w, message) => {
      sent.push(message)
      const { type } = message as { type: string }
      if (type === 'init') {
        w.onmessage?.({ data: { type: 'ready' } })
        return
      }
      w.onmessage?.({ data: { type: 'practice-week', week: 1, weeks: 2 } })
      w.onmessage?.({ data: { type: 'practice-solved', week: 1, solves: 0 } })
      w.onmessage?.({ data: { type: 'practice-week', week: 2, weeks: 2 } })
      w.onmessage?.({ data: { type: 'practices', result } })
    })
    const events: unknown[] = []
    expect(
      await buildOnWeb(
        input,
        { onProgress: event => events.push(event) },
        { createWorker: () => worker, module: loadModule }
      )
    ).deep.equals(result)
    expect(sent).deep.equals([
      { type: 'init', bytes: new ArrayBuffer(8) },
      { type: 'build-practices', input }
    ])
    expect(events).deep.equals(
      [1, 2].map(week => ({
        kind: 'phase-start',
        phase: 'practices',
        detail: { week, weeks: 2 }
      }))
    )
    expect(closed()).equals(1)
  })

  it('asks the page at the worker’s time limit and sends its answer back', async () => {
    const limit: PracticeLimit = {
      kind: 'limit',
      stage: 'practices',
      placed: 3,
      week: 1,
      weeks: 2,
      solvedMs: 3000
    }
    const run = async (
      onLimit?: BuildSession['onLimit']
    ): Promise<{ sent: unknown[]; events: unknown[]; closed: number }> => {
      const sent: unknown[] = []
      const events: unknown[] = []
      const { worker, closed } = fixture((w, message) => {
        const { type } = message as { type: string }
        if (type === 'init') w.onmessage?.({ data: { type: 'ready' } })
        else if (type === 'build-practices')
          w.onmessage?.({ data: { type: 'practice-limit', limit } })
        else {
          sent.push(message)
          w.onmessage?.({ data: { type: 'practices', result } })
        }
      })
      try {
        await buildOnWeb(
          input,
          { onLimit, onProgress: event => events.push(event) },
          { createWorker: () => worker, module: loadModule }
        )
      } finally {
        expect(closed()).equals(1)
      }
      return { sent, events, closed: closed() }
    }
    for (const choice of ['continue', 'use'] as const) {
      const { sent, events } = await run(async () => choice)
      expect(sent).deep.equals([{ type: 'practice-decide', choice }])
      expect(events).deep.equals([limit])
    }
    // Nobody to ask keeps what is placed.
    expect((await run()).sent).deep.equals([
      { type: 'practice-decide', choice: 'use' }
    ])
    expect((await failure(run(async () => 'cancel'))).failure).equals(
      'canceled'
    )
    expect(
      (
        await failure(
          run(async () => {
            throw new Error('closed')
          })
        )
      ).failure
    ).equals('canceled')
  })

  it('fails as the page’s module does, before a worker starts', async () => {
    const error = await failure(
      buildOnWeb(input, undefined, {
        createWorker: () => {
          throw new Error('should not start')
        },
        module: async () => ({
          kind: 'failure',
          failure: 'noSolver',
          message: 'This browser has no WebAssembly.'
        })
      })
    )
    expect(error.failure).equals('noSolver')
    expect(error.message).equals('This browser has no WebAssembly.')
    // A worker that cannot load the module has no solver either.
    const { worker } = fixture(w =>
      w.onmessage?.({ data: { type: 'failed', reason: 'bad bytes' } })
    )
    const refused = await failure(
      buildOnWeb(input, undefined, {
        createWorker: () => worker,
        module: loadModule
      })
    )
    expect([refused.failure, refused.message]).deep.equals([
      'noSolver',
      'bad bytes'
    ])
  })

  it('has no solver when the worker never loads the module, and no limit once it has', async () => {
    const silent = fixture(() => undefined)
    const error = await failure(
      buildOnWeb(input, undefined, {
        createWorker: () => silent.worker,
        module: loadModule,
        readyMs: 5
      })
    )
    expect(error.failure).equals('noSolver')
    expect(silent.closed()).equals(1)
    // A build may take as long as it needs.
    const { worker } = fixture((w, message) => {
      const { type } = message as { type: string }
      if (type === 'init') w.onmessage?.({ data: { type: 'ready' } })
      else
        setTimeout(() => {
          w.onmessage?.({ data: { type: 'practices', result } })
        }, 30)
    })
    expect(
      await buildOnWeb(input, undefined, {
        createWorker: () => worker,
        module: loadModule,
        readyMs: 5
      })
    ).deep.equals(result)
  })

  it('terminates the worker on abort, a worker error, or an invalid result', async () => {
    const stop = new AbortController()
    const working = fixture(() => {
      stop.abort()
    })
    await assert.rejects(
      buildOnWeb(
        input,
        { signal: stop.signal },
        { createWorker: () => working.worker, module: loadModule }
      ),
      /canceled/
    )
    expect(working.closed()).equals(1)
    await assert.rejects(
      buildOnWeb(
        input,
        { signal: stop.signal },
        {
          createWorker: () => {
            throw new Error('should not start')
          },
          module: loadModule
        }
      ),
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
      await assert.rejects(
        buildOnWeb(input, undefined, {
          createWorker: () => broken.worker,
          module: loadModule
        })
      )
      expect(broken.closed()).equals(1)
    }
    await assert.rejects(
      buildOnWeb(input, undefined, { module: loadModule }),
      /scheduler could not load/
    )
  })
})
