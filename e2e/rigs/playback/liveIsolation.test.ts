import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  endCameras,
  liveBeforeStart,
  openCameras,
  ownTake,
  stillLive,
  waitNoneLive
} from './liveIsolation'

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
    const clock = (): {
      now: () => number
      sleep: (ms: number) => Promise<void>
      slept: number[]
    } => {
      let at = 0
      const slept: number[] = []
      return {
        now: () => at,
        sleep: async ms => {
          slept.push(ms)
          at += ms
        },
        slept
      }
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
        "the bar's take is 341.9 s long, but this run's first camera has sent for 102.0 s: the player opened another take"
      )
    })

    it('fails a take too short or longer than this run has sent', function () {
      assert.match(ownTake(60, 104) ?? '', /is 60\.0 s long.*104\.0 s/)
      assert.match(ownTake(120, 104) ?? '', /is 120\.0 s long.*104\.0 s/)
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
