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

/** A box, built `builtAt` seconds into the game. */
const box = (status: 'pending' | 'built', builtAt?: number): BoxScore => ({
  batting: [],
  pitching: [],
  stats: {
    status,
    detail: null,
    builtAt: builtAt == null ? null : new Date(builtAt * 1000).toISOString()
  }
})

/** `makeBoxNews` on a clock moved by hand, and when it told, in ms. */
function follow(): ReturnType<typeof makeBoxNews> & {
  told: number[]
  /** A read goes out, and the server answers it at once. */
  answered: (box: BoxScore) => void
  /** Whether the box is on show: one out of sight does not read yet. */
  shows: (open: boolean) => void
  /** Moves the clock on to `ms` since the start. */
  at: (ms: number) => void
  pending: () => boolean
} {
  let now = 0
  let timer: { due: number; run: () => void } | undefined
  const told: number[] = []
  let shown = true
  const news = makeBoxNews(
    () => {
      told.push(now)
      if (!shown) news.unsent()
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
    answered: answer => {
      news.reads().answered(answer)
    },
    shows: open => {
      shown = open
    },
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

  it('starts the late wait for a pending box opened after a late read that never went out', () => {
    for (const closed of ['before it was told', 'before it went out']) {
      const page = follow()
      page.shows(closed !== 'before it was told')
      page.heard(post([0], 1))
      page.at(BOX_LATE_MS)
      expect(page.told).deep.equals([BOX_LATE_MS])
      if (closed === 'before it went out') page.unsent()
      page.shows(true)
      page.at(20000)
      page.answered(box('pending'))
      page.at(60000)
      expect(page.told, closed).deep.equals([BOX_LATE_MS, 26000])
      page.answered(box('pending'))
      expect(page.pending()).equals(false)
    }
  })

  it('reads once more, late, when the read a build called for fails or lacks the build, and then no more', () => {
    for (const lacking of [
      undefined,
      box('built', 1),
      box('pending', 1),
      box('built', 0)
    ]) {
      const page = follow()
      const end = (): void => {
        const read = page.reads()
        if (lacking == null) read.failed()
        else read.answered(lacking)
      }
      page.answered(box('built', 1))
      page.at(1000)
      page.heard(BUILT)
      end()
      page.at(6999)
      expect(page.told).deep.equals([1000])
      page.at(7000)
      expect(page.told).deep.equals([1000, 7000])
      end()
      page.at(60000)
      expect(page.told, 'no more').deep.equals([1000, 7000])
      // The next build has a late read of its own.
      page.heard(BUILT)
      end()
      page.at(120000)
      expect(page.told).deep.equals([1000, 7000, 60000, 66000])
    }
  })

  it('reads nothing more when the read a build called for has it, or cannot say', () => {
    for (const answer of [
      box('built', 2),
      box('built'),
      { batting: [], pitching: [], stats: undefined }
    ]) {
      const page = follow()
      page.answered(box('built', 1))
      page.heard(BUILT)
      page.answered(answer)
      page.at(60000)
      expect(page.told).deep.equals([0])
    }
    // The first box of all has nothing to be compared with.
    const first = follow()
    first.heard(BUILT)
    first.answered(box('built', 1))
    first.at(60000)
    expect(first.told).deep.equals([0])
  })

  it('reads nothing late for a read no build called for, though it fails or answers the same box', () => {
    for (const event of [RENAME, RESYNC]) {
      const page = follow()
      page.answered(box('built', 1))
      page.heard(event)
      page.reads().failed()
      page.heard(event)
      page.answered(box('built', 1))
      page.at(60000)
      expect(page.told).deep.equals([0, 0])
    }
  })

  it('judges a build by the reads that went out after its notice', () => {
    // One already out had the build, and the read after it answers the same.
    const page = follow()
    page.answered(box('built', 1))
    const out = page.reads()
    page.heard(BUILT)
    out.answered(box('built', 2))
    page.answered(box('built', 2))
    page.at(60000)
    expect(page.told).deep.equals([0])

    // One already out fails: the build's own read is still to come.
    const failing = follow()
    const before = failing.reads()
    failing.heard(BUILT)
    before.failed()
    expect(failing.pending()).equals(false)

    // The first build's read fails once the next build has one of its own.
    const two = follow()
    two.heard(BUILT)
    const first = two.reads()
    two.heard(BUILT)
    first.failed()
    expect(two.pending()).equals(false)
    two.reads().failed()
    expect(two.pending()).equals(true)
  })

  it('stops the late wait of a failed read when another read has the build, and not before', () => {
    const page = follow()
    page.answered(box('built', 1))
    const out = page.reads()
    page.heard(BUILT)
    page.reads().failed()
    expect(page.pending()).equals(true)
    // Sent before the notice, it does not say.
    out.answered(box('built', 1))
    expect(page.pending()).equals(true)
    page.answered(box('built', 2))
    expect(page.pending()).equals(false)
  })

  it('leaves a failed read to the late wait a play has started', () => {
    const page = follow()
    page.heard(BUILT)
    const read = page.reads()
    page.at(1000)
    page.heard(post([0], 1))
    read.failed()
    page.at(7000)
    page.reads().failed()
    page.at(60000)
    expect(page.told).deep.equals([0, 7000])
  })

  it('reads as the subscription is first confirmed when a read went out before, once, and again so after a gap', () => {
    const page = follow()
    page.answered(box('built', 1))
    page.at(500)
    page.heard(SUBSCRIBED)
    expect(page.told).deep.equals([500])
    page.answered(box('built', 1))
    page.heard(SUBSCRIBED)
    page.at(60000)
    expect(page.told).deep.equals([500])

    // One still unanswered may have been read before the subscription too.
    const slow = follow()
    slow.reads()
    slow.heard(SUBSCRIBED)
    expect(slow.told).deep.equals([0])

    // A reconnect asks for the game again.
    page.heard(RESYNC)
    page.answered(box('built', 1))
    page.heard(SUBSCRIBED)
    expect(page.told).deep.equals([500, 60000, 60000])
    page.heard(RESYNC)
    page.heard(SUBSCRIBED)
    page.answered(box('built', 1))
    expect(page.told, 'read after it was confirmed').length(4)
  })

  it('takes the first pitch after a gap or a refusal as the at-bat in progress', () => {
    for (const events of [[RESYNC], [REFUSED, SUBSCRIBED]]) {
      const page = follow()
      page.heard(pitch(3))
      for (const event of events) page.heard(event)
      page.heard(pitch(8))
      page.at(60000)
      expect(page.told).deep.equals([0])
    }
  })

  it('tells nothing once stopped', () => {
    const page = follow()
    const out = [page.reads(), page.reads()]
    page.heard(post([0], 1))
    page.heard(BUILT)
    page.told.length = 0
    page.stop()
    out[0].failed()
    page.reads().failed()
    out[1].answered(box('pending'))
    expect(page.pending()).equals(false)
    page.heard(BUILT)
    page.heard(post([1], 2))
    page.answered(box('pending'))
    page.at(60000)
    expect(page.told).deep.equals([])
  })
})
