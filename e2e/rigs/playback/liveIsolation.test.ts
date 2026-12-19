import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  endCameras,
  liveBeforeStart,
  NoAnswer,
  openCameras,
  ownTake,
  stillLive,
  type Timeout,
  waitNoneLive,
  withinTime
} from './liveIsolation'

/** A call that never answers, though it is given a signal. */
const never = async <T>(): Promise<T> =>
  await new Promise<T>(() => {
    // Never settles.
  })

/** A timeout that fires at once, recording each bound it was given. */
function firesAtOnce(bounds: number[]): Timeout {
  return ms => {
    bounds.push(ms)
    return AbortSignal.abort()
  }
}

const camera = (
  id: string,
  state: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  id,
  label: `L-${id}`,
  state,
  endedAt: null,
  closesAt: null,
  ...extra
})

const list = (
  mine: unknown[],
  others: unknown[] = []
): Record<string, unknown> => ({ gameId: 'g1', mine, others })

describe('playback probe: live isolation', function () {
  describe('openCameras', function () {
    it('gives nothing for an empty list', function () {
      assert.deepEqual(openCameras(list([])), [])
    })

    it('names idle and publishing cameras, mine and others', function () {
      assert.deepEqual(
        openCameras(list([camera('a', 'idle')], [camera('b', 'publishing')])),
        [
          { id: 'a', label: 'L-a', state: 'idle' },
          { id: 'b', label: 'L-b', state: 'publishing' }
        ]
      )
    })

    it('names a camera /end has just answered, and a state it does not know', function () {
      assert.deepEqual(
        openCameras(
          list([
            camera('a', 'idle', { closesAt: '2026-12-18T00:00:00Z' }),
            camera('b', 'paused')
          ])
        ).map(open => open.id),
        ['a', 'b']
      )
    })

    it('leaves out ended, revoked and finished cameras', function () {
      assert.deepEqual(
        openCameras(
          list([
            camera('a', 'ended'),
            camera('b', 'revoked'),
            camera('c', 'idle', { endedAt: '2026-12-18T00:00:00Z' })
          ])
        ),
        []
      )
    })

    it('reads a list with no others, and an entry that is not an object', function () {
      assert.deepEqual(openCameras({ mine: [null] }), [
        { id: 'undefined', label: 'undefined', state: 'undefined' }
      ])
    })

    it('throws naming an answer of another shape', function () {
      assert.throws(() => openCameras('nope'), /not a list: "nope"/)
      assert.throws(() => openCameras(null), /not a list: null/)
      assert.throws(
        () => openCameras({ others: [] }),
        /not a list: \{"others":\[\]\}/
      )
      assert.throws(
        () => openCameras({ mine: [], others: 3 }),
        /not a list: \{"mine":\[\],"others":3\}/
      )
      assert.throws(() => openCameras(undefined), /not a list: undefined/)
    })
  })

  describe('endCameras', function () {
    it('counts every camera that answered 200', async function () {
      assert.deepEqual(await endCameras(['a', 'b'], async () => 200), {
        ended: 2,
        problems: []
      })
    })

    it('names a refusal and a throw, and ends the camera after them', async function () {
      const calls: string[] = []
      const result = await endCameras(['a', 'b', 'c'], async id => {
        calls.push(id)
        if (id === 'a') return 404
        if (id === 'b') throw new Error('fetch failed')
        return 200
      })
      assert.deepEqual(calls, ['a', 'b', 'c'])
      assert.deepEqual(result, {
        ended: 1,
        problems: ['camera a: answered 404', 'camera b: fetch failed']
      })
    })

    it('bounds each call, names the one that never answered, and goes on', async function () {
      const bounds: number[] = []
      const timeout: Timeout = ms => {
        bounds.push(ms)
        return bounds.length === 1
          ? AbortSignal.abort()
          : AbortSignal.timeout(60_000)
      }
      const result = await endCameras(
        ['a', 'b'],
        async id => (id === 'a' ? await never<number>() : 200),
        { withinMs: 10_000, timeout }
      )
      assert.deepEqual(bounds, [10_000, 10_000])
      assert.deepEqual(result, {
        ended: 1,
        problems: ['camera a: no answer within 10.0 s']
      })
    })

    it('makes no call for no cameras', async function () {
      let calls = 0
      assert.deepEqual(
        await endCameras([], async () => {
          calls++
          return 200
        }),
        { ended: 0, problems: [] }
      )
      assert.equal(calls, 0)
    })
  })

  describe('stillLive', function () {
    it('names a camera still open, and not an ended one or one not ours', function () {
      assert.deepEqual(
        stillLive(
          {
            cameras: list([
              camera('a', 'idle'),
              camera('b', 'ended'),
              camera('x', 'publishing')
            ]),
            live: []
          },
          ['a', 'b'],
          'g1'
        ),
        ['camera a (L-a, idle)']
      )
    })

    it('names the game while GET /live lists it, and not another game', function () {
      assert.deepEqual(
        stillLive({ cameras: list([]), live: [{ gameId: 'g1' }] }, [], 'g1'),
        ['game g1 still on GET /live']
      )
      assert.deepEqual(
        stillLive({ cameras: list([]), live: [{ gameId: 'g2' }] }, [], 'g1'),
        []
      )
    })

    it('names an error body as unread', function () {
      const error = { status: 500, body: 'boom' }
      assert.deepEqual(
        stillLive({ cameras: error, live: error }, ['a'], 'g1'),
        [
          'cameras unread: the live game\'s cameras are not a list: {"status":500,"body":"boom"}',
          'GET /live unread: {"status":500,"body":"boom"}'
        ]
      )
    })
  })

  describe('waitNoneLive', function () {
    interface Clock {
      now: () => number
      sleep: (ms: number) => Promise<void>
      slept: number[]
      advance: (ms: number) => void
    }
    const clock = (): Clock => {
      let at = 0
      const slept: number[] = []
      return {
        now: () => at,
        sleep: async ms => {
          slept.push(ms)
          at += ms
        },
        slept,
        advance: ms => {
          at += ms
        }
      }
    }
    /**
     * Records each bound given; from the `from`th on (counted from 0), the
     * fake clock moves on by the bound and then the signal fires, as a
     * read that never answers is cut. Earlier bounds never fire in a test.
     */
    const cutsAfter =
      (c: Clock, bounds: number[], from = 0): Timeout =>
      ms => {
        bounds.push(ms)
        if (bounds.length <= from) return AbortSignal.timeout(3_600_000)
        const controller = new AbortController()
        setTimeout(() => {
          c.advance(ms)
          controller.abort()
        }, 0)
        return controller.signal
      }
    const clear = { cameras: list([]), live: [] }
    const open = { cameras: list([camera('a', 'idle')]), live: [] }

    it('answers nothing after one read when already clear', async function () {
      const c = clock()
      let reads = 0
      const result = await waitNoneLive(
        async () => {
          reads++
          return clear
        },
        ['a'],
        'g1',
        c
      )
      assert.deepEqual(result, [])
      assert.equal(reads, 1)
      assert.deepEqual(c.slept, [])
    })

    it('waits until the third read clears', async function () {
      const c = clock()
      let reads = 0
      const result = await waitNoneLive(
        async () => (++reads < 3 ? open : clear),
        ['a'],
        'g1',
        c
      )
      assert.deepEqual(result, [])
      assert.equal(reads, 3)
      assert.deepEqual(c.slept, [1000, 1000])
    })

    it('answers the last lines once 30 s have passed', async function () {
      const c = clock()
      const result = await waitNoneLive(async () => open, ['a'], 'g1', c)
      assert.deepEqual(result, ['still live after 30 s: camera a (L-a, idle)'])
      assert.equal(c.now(), 30_000)
    })

    it('counts a read that throws as not clear, with its error', async function () {
      const c = clock()
      const result = await waitNoneLive(
        async () => {
          throw new Error('fetch failed')
        },
        ['a'],
        'g1',
        { ...c, withinMs: 2000, everyMs: 500 }
      )
      assert.deepEqual(result, [
        'still live after 2 s: read failed: fetch failed'
      ])
      assert.deepEqual(c.slept, [500, 500, 500, 500])
    })

    it('gives each read only the time left, and stops at the bound when a read never answers', async function () {
      const c = clock()
      const bounds: number[] = []
      const result = await waitNoneLive(
        async () => await never(),
        ['a'],
        'g1',
        { ...c, timeout: cutsAfter(c, bounds) }
      )
      assert.deepEqual(bounds, [30_000])
      assert.deepEqual(result, [
        'still live after 30 s: read failed: no answer within 30.0 s'
      ])
    })

    it('reports the time actually waited, keeping the lines a cut read did not replace', async function () {
      const c = clock()
      const bounds: number[] = []
      let reads = 0
      const result = await waitNoneLive(
        async () => (++reads === 1 ? open : await never()),
        ['a'],
        'g1',
        { ...c, withinMs: 5000, timeout: cutsAfter(c, bounds, 1) }
      )
      // The first read answers at once; the second gets the 4 s left.
      assert.deepEqual(bounds, [5000, 4000])
      assert.deepEqual(result, ['still live after 5 s: camera a (L-a, idle)'])
    })

    it('waits with real timers by default', async function () {
      let reads = 0
      const result = await waitNoneLive(
        async () => (++reads < 2 ? open : clear),
        ['a'],
        'g1',
        { everyMs: 1 }
      )
      assert.deepEqual(result, [])
      assert.equal(reads, 2)
    })
  })

  describe('withinTime', function () {
    it('answers what the call answers in time', async function () {
      assert.equal(await withinTime(1000, async () => 7), 7)
    })

    it('rejects with NoAnswer, naming the bound, when the call never answers', async function () {
      const bounds: number[] = []
      await assert.rejects(
        withinTime(2500, async () => await never(), firesAtOnce(bounds)),
        (error: unknown) =>
          error instanceof NoAnswer &&
          error.message === 'no answer within 2.5 s'
      )
      assert.deepEqual(bounds, [2500])
    })

    it('turns a call cut by its signal into NoAnswer', async function () {
      await assert.rejects(
        withinTime(
          1000,
          async signal => {
            signal.throwIfAborted()
            return 1
          },
          () => AbortSignal.abort()
        ),
        NoAnswer
      )
    })

    it('passes on a failure of the call itself', async function () {
      await assert.rejects(
        withinTime(1000, async () => {
          throw new Error('fetch failed')
        }),
        /^Error: fetch failed$/
      )
    })
  })

  describe('liveBeforeStart', function () {
    it('answers null for nothing live', function () {
      assert.equal(liveBeforeStart([], 'g1'), null)
    })

    it('names this game and another game listed', function () {
      assert.equal(
        liveBeforeStart([{ gameId: 'g1' }, { gameId: 'g2' }], 'g1'),
        "GET /live already lists g1 (this world's live game), g2 for this run's viewer before any camera sent"
      )
    })

    it('names an answer that is not a list', function () {
      assert.equal(
        liveBeforeStart({ status: 401, body: 'no' }, 'g1'),
        'GET /live answered {"status":401,"body":"no"}, not a list, before any camera sent'
      )
    })
  })

  describe('ownTake', function () {
    it('passes a take as long as this run has sent', function () {
      assert.equal(ownTake(100, 104), null)
    })

    it("fails an earlier run's finished take, naming both lengths", function () {
      assert.equal(
        ownTake(341.9, 102),
        "the bar's take is 341.9 s long, but this run's first camera has sent for 102.0 s: 239.9 s longer than this run has sent (more than 10 s): the player opened another take"
      )
    })

    it('names both causes for a take too short, and another take for one too long', function () {
      assert.equal(
        ownTake(60, 104),
        "the bar's take is 60.0 s long, but this run's first camera has sent for 104.0 s: 44.0 s shorter than this run has sent (more than 30 s): another, shorter take, or the stream is that far behind"
      )
      assert.match(
        ownTake(120, 104) ?? '',
        /is 120\.0 s long.*104\.0 s: 16\.0 s longer .*the player opened another take$/
      )
    })

    it('passes the window’s edges, and honours another slack', function () {
      assert.equal(ownTake(74, 104), null)
      assert.equal(ownTake(114, 104), null)
      assert.notEqual(ownTake(73.9, 104), null)
      assert.notEqual(ownTake(114.1, 104), null)
      assert.equal(ownTake(54, 104, 50), null)
    })
  })
})
