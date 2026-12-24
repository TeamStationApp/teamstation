import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { BoxScore } from '../../common/api'
import type {
  GameChangeKind,
  GameSocketEvent,
  PlayEditsData
} from '../../common/gameSocket'
import { BOX_LATE_MS, makeBoxNews } from './boxNews'

const GAME = 'gam_1'

const change = (kind: GameChangeKind, data: unknown = {}): GameSocketEvent =>
  ({
    type: 'change',
    gameId: GAME,
    kind,
    at: '2026-12-24T00:00:00.000Z',
    data
  }) as unknown as GameSocketEvent
const BUILT = change('boxScore')
const RESYNC: GameSocketEvent = { type: 'resync', gameId: GAME }
const SUBSCRIBED: GameSocketEvent = { type: 'subscribed', gameId: GAME }
const REFUSED: GameSocketEvent = {
  type: 'error',
  gameId: GAME,
  code: 'internal',
  message: 'internal'
}

const about = (atBatIndex: number): unknown => ({ about: { atBatIndex } })
const plays = (data: Partial<PlayEditsData>): GameSocketEvent =>
  change('playEdits', {
    generation: 0,
    fromDigest: null,
    digest: null,
    namesDigest: null,
    edits: null,
    ...data
  })
/** A post's edits: the plays put, and the at-bat it left in progress. */
const post = (put: number[], atBat: number | null): GameSocketEvent =>
  plays({
    fromDigest: 'd0',
    digest: 'd1',
    edits: put.map(index => ({
      op: 'put',
      play: { id: `evt_${index}`, gameId: GAME, gumbo: about(index) }
    })),
    currentPlay: atBat == null ? null : about(atBat)
  })
const pitch = (atBat: number): GameSocketEvent => post([], atBat)
const RENAME = plays({})
const RADAR = plays({ speedsOnly: true })
/** A post too large to name, or one that brings a new person. */
const UNNAMED = plays({ digest: 'd1' })

const box = (status: 'pending' | 'built'): BoxScore => ({
  batting: [],
  pitching: [],
  stats: { status, detail: null, builtAt: null }
})

/** `makeBoxNews` on a clock moved by hand, and when it told, in ms. */
function follow(): ReturnType<typeof makeBoxNews> & {
  told: number[]
  /** Moves the clock on to `ms` since the start. */
  at: (ms: number) => void
  pending: () => boolean
} {
  let now = 0
  let timer: { due: number; run: () => void } | undefined
  const told: number[] = []
  const news = makeBoxNews(
    () => {
      told.push(now)
    },
    {
      setTimer: (run, ms) => {
        expect(timer, 'one timer at a time').equals(undefined)
        timer = { due: now + ms, run }
        return timer
      },
      clearTimer: id => {
        if (timer === id) timer = undefined
      }
    }
  )
  return {
    ...news,
    told,
    at: ms => {
      while (timer != null && timer.due <= ms) {
        const { due, run } = timer
        now = due
        timer = undefined
        run()
      }
      now = ms
    },
    pending: () => timer != null
  }
}

describe('when a page reads a live box score again', () => {
  it('reads at once when the figures are built, after a gap, and for a rename', () => {
    for (const event of [BUILT, RESYNC, RENAME]) {
      const page = follow()
      page.heard(event)
      expect(page.told).deep.equals([0])
      expect(page.pending()).equals(false)
    }
  })

  it('does nothing for a radar’s correction, the game’s own changes and every other kind', () => {
    const page = follow()
    page.heard(RADAR)
    for (const kind of [
      'game',
      'lineups',
      'walkUpSong',
      'plans',
      'roster',
      'defaultLineup'
    ] as const)
      page.heard(change(kind))
    page.at(60000)
    expect(page.told).deep.equals([])
  })

  it('reads on a confirmed subscription only after the game was refused', () => {
    const page = follow()
    page.heard(SUBSCRIBED)
    expect(page.told).deep.equals([])
    page.heard(REFUSED)
    expect(page.told).deep.equals([])
    page.heard(SUBSCRIBED)
    expect(page.told).deep.equals([0])
    page.heard(SUBSCRIBED)
    expect(page.told).deep.equals([0])
    // A reconnect's own notice has it read already.
    page.heard(REFUSED)
    page.heard(RESYNC)
    page.heard(SUBSCRIBED)
    expect(page.told).deep.equals([0, 0])
  })

  it('reads once, late, for a play no build was announced for', () => {
    for (const play of [
      post([4], 5),
      post([4], null),
      plays({
        digest: 'd1',
        fromDigest: 'd0',
        edits: [{ op: 'remove', atBatIndex: 4 }],
        currentPlay: null
      }),
      UNNAMED
    ]) {
      const page = follow()
      page.heard(play)
      expect(page.told).deep.equals([])
      page.at(BOX_LATE_MS - 1)
      expect(page.told).deep.equals([])
      page.at(60000)
      expect(page.told).deep.equals([BOX_LATE_MS])
    }
  })

  it('reads at most once a late wait however many plays come, the last at least one after the last play', () => {
    const page = follow()
    page.heard(post([0], 1))
    page.at(2500)
    page.heard(post([1], 2))
    page.at(5900)
    page.heard(post([2], 3))
    page.at(60000)
    expect(page.told).deep.equals([6000, 12000])
  })

  it('reads nothing late once a build or a gap was announced', () => {
    for (const event of [BUILT, RESYNC]) {
      const page = follow()
      page.heard(post([0], 1))
      page.at(1000)
      page.heard(post([1], 2))
      page.at(3000)
      page.heard(event)
      page.at(60000)
      expect(page.told).deep.equals([3000])
    }
  })

  it('reads nothing for thirty pitches of an at-bat, each corrected by a radar', () => {
    const page = follow()
    page.heard(post([6], 7))
    page.heard(BUILT)
    for (let i = 0; i < 30; i++) {
      page.at(i * 1000)
      page.heard(pitch(7))
      page.heard(RADAR)
    }
    page.at(120000)
    expect(page.told).deep.equals([0])
  })

  it('takes a pitch after a play as the next at-bat’s, whether or not the play named it', () => {
    for (const play of [
      post([5, 6], 7),
      post([5, 6], null),
      post([6, 5], null)
    ]) {
      const page = follow()
      page.heard(play)
      page.heard(BUILT)
      page.heard(pitch(7))
      expect(page.pending()).equals(false)
    }
  })

  it('reads late for an undo that reopens an at-bat', () => {
    const page = follow()
    page.heard(pitch(7))
    expect(page.pending()).equals(false)
    page.heard(pitch(6))
    page.at(60000)
    expect(page.told).deep.equals([BOX_LATE_MS])
  })

  it('reads late for the game’s first pitch, on a page just opened and on one that heard the lineups before it', () => {
    const opened = follow()
    opened.heard(pitch(0))
    opened.at(60000)
    expect(opened.told).deep.equals([BOX_LATE_MS])

    const waiting = follow()
    waiting.heard(UNNAMED)
    waiting.at(20000)
    expect(waiting.told).deep.equals([BOX_LATE_MS])
    waiting.heard(pitch(0))
    waiting.at(60000)
    expect(waiting.told).deep.equals([BOX_LATE_MS, 26000])
  })

  it('takes the first at-bat it hears of, past the game’s first, as the one in progress', () => {
    const page = follow()
    page.heard(pitch(9))
    page.heard(pitch(9))
    expect(page.pending()).equals(false)
    // After a post that named nothing, too.
    page.heard(UNNAMED)
    page.heard(BUILT)
    page.heard(pitch(10))
    expect(page.pending()).equals(false)
  })

  it('reads late for a pitch after an undo that left no at-bat', () => {
    const page = follow()
    page.heard(
      plays({
        digest: 'd1',
        fromDigest: 'd0',
        edits: [{ op: 'remove', atBatIndex: 0 }],
        currentPlay: null
      })
    )
    page.heard(BUILT)
    page.heard(pitch(0))
    expect(page.pending()).equals(true)
  })

  it('reads a pending box again late, unless it is answered as built first', () => {
    const page = follow()
    page.answered(box('pending'))
    page.at(1000)
    page.answered(box('pending'))
    page.at(60000)
    expect(page.told).deep.equals([BOX_LATE_MS])

    const built = follow()
    built.answered(box('pending'))
    built.answered(box('built'))
    built.at(60000)
    expect(built.told).deep.equals([])
  })

  it('keeps the wait of a play when a box is answered as built', () => {
    const page = follow()
    page.answered(box('pending'))
    page.at(1000)
    page.heard(post([0], 1))
    page.answered(box('built'))
    page.at(60000)
    expect(page.told).deep.equals([6000, 12000])
  })

  it('never polls a stopped builder: a late read’s pending answer waits for the next play', () => {
    const page = follow()
    page.heard(post([0], 1))
    page.at(BOX_LATE_MS)
    page.answered(box('pending'))
    page.at(60000)
    expect(page.told).deep.equals([BOX_LATE_MS])
    page.heard(post([1], 2))
    page.at(66000)
    expect(page.told).deep.equals([BOX_LATE_MS, 66000])
    // A build announced again: its box may be owed another.
    page.heard(BUILT)
    page.answered(box('pending'))
    expect(page.pending()).equals(true)
  })

  it('tells nothing once stopped', () => {
    const page = follow()
    page.heard(post([0], 1))
    page.stop()
    expect(page.pending()).equals(false)
    page.heard(BUILT)
    page.heard(post([1], 2))
    page.answered(box('pending'))
    page.at(60000)
    expect(page.told).deep.equals([])
  })
})
