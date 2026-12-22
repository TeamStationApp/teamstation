import { expect } from 'chai'
import express from 'express'
import {
  type DatabaseConnection,
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler
} from 'kysely'
import { afterEach, describe, it } from 'mocha'

import type { Database } from '../db/database'
import { AnalyticsReader } from './query'
import { pruneOnSchedule, type Repeat, startAnalytics } from './service'

/** A repeat the test ticks by hand, in place of a timer. */
function manualRepeat(): {
  every: Repeat
  tick: () => void
  cancelled: () => boolean
} {
  let run: (() => void) | undefined
  let cancelled = false
  return {
    every: callback => {
      run = callback
      return () => {
        cancelled = true
      }
    },
    tick: () => {
      run?.()
    },
    cancelled: () => cancelled
  }
}

/** A prune the test settles by hand. */
function heldPrune(): {
  prune: () => Promise<void>
  calls: () => number
  settle: (error?: Error) => Promise<void>
} {
  let calls = 0
  let finish: ((error?: Error) => void) | undefined
  return {
    prune: async () => {
      calls++
      await new Promise<void>((resolve, reject) => {
        finish = error => {
          error == null ? resolve() : reject(error)
        }
      })
    },
    calls: () => calls,
    settle: async error => {
      finish?.(error)
      // Let the prune's settling reach the scheduler.
      await new Promise(resolve => setImmediate(resolve))
    }
  }
}

/** A database whose every query runs until the test settles them all. */
function heldDatabase(): {
  db: Kysely<Database>
  queries: () => number
  settle: () => void
} {
  let queries = 0
  let settle = (): void => {}
  const held = new Promise<void>(resolve => {
    settle = resolve
  })
  const connection: DatabaseConnection = {
    executeQuery: async () => {
      queries++
      await held
      return { rows: [] }
    },
    streamQuery: () => {
      throw new Error('The prune streams nothing')
    }
  }
  class HeldDriver extends DummyDriver {
    override async acquireConnection(): Promise<DatabaseConnection> {
      return await Promise.resolve(connection)
    }
  }
  const db = new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new HeldDriver(),
      createIntrospector: kysely => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  })
  return {
    db,
    queries: () => queries,
    settle: () => {
      settle()
    }
  }
}

describe('the analytics prune schedule', () => {
  it('starts no prune on a tick while one is running', async () => {
    const timer = manualRepeat()
    const held = heldPrune()
    const stop = pruneOnSchedule(held.prune, 5, timer.every)
    timer.tick()
    timer.tick()
    timer.tick()
    expect(held.calls()).equals(1)
    await held.settle()
    timer.tick()
    expect(held.calls()).equals(2)
    await held.settle()
    await stop()
  })

  it('stops only once the running prune has settled', async () => {
    const timer = manualRepeat()
    const held = heldPrune()
    const stop = pruneOnSchedule(held.prune, 5, timer.every)
    timer.tick()
    let stopped = false
    const stopping = stop().then(() => {
      stopped = true
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(timer.cancelled()).equals(true)
    expect(stopped).equals(false)
    await held.settle()
    await stopping
    expect(stopped).equals(true)
  })

  it('swallows a failed prune and prunes again on the next tick', async () => {
    const timer = manualRepeat()
    const held = heldPrune()
    const stop = pruneOnSchedule(held.prune, 5, timer.every)
    timer.tick()
    await held.settle(new Error('database went away'))
    timer.tick()
    expect(held.calls()).equals(2)
    await held.settle()
    await stop()
  })

  it('stops at once when no prune has started', async () => {
    const timer = manualRepeat()
    const held = heldPrune()
    const stop = pruneOnSchedule(held.prune, 5, timer.every)
    await stop()
    expect(timer.cancelled()).equals(true)
    expect(held.calls()).equals(0)
  })
})

describe('startAnalytics', () => {
  const close = Reflect.get(AnalyticsReader.prototype, 'close')
  afterEach(() => {
    Reflect.set(AnalyticsReader.prototype, 'close', close)
  })

  it('prunes on its timer, and stops only once its running prune has settled, then closes the reader', async () => {
    let closed = 0
    const counted = async function (this: AnalyticsReader): Promise<void> {
      closed++
      await close.call(this)
    }
    Reflect.set(AnalyticsReader.prototype, 'close', counted)
    const held = heldDatabase()
    const stop = startAnalytics(
      express(),
      held.db,
      'postgres://localhost:1/none',
      1
    )
    // The 1 ms timer starts the prune, which runs until the test settles it.
    while (held.queries() === 0)
      await new Promise(resolve => setTimeout(resolve, 1))
    let stopped = false
    const stopping = stop().then(() => {
      stopped = true
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(stopped).equals(false)
    expect(closed).equals(0)
    held.settle()
    await stopping
    expect(closed).equals(1)
    // The ticks were cancelled with the prune still running: no second one.
    expect(held.queries()).equals(1)
  })
})
