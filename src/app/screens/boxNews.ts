import { asMaybe, asNumber, asObject } from 'cleaners'

import type { BoxScore } from '../../common/api'
import type { GameSocketEvent, PlayEditsData } from '../../common/gameSocket'

/**
 * How long after a play a box is read when no build of it was announced:
 * twice the stats builder's gap between a live game's builds.
 */
export const BOX_LATE_MS = 6000

/** One read of the box, from when it goes out. */
export interface BoxRead {
  /** The server's answer. */
  answered: (box: BoxScore) => void
  /** The server did not answer: it failed, or the phone's own copy came. */
  failed: () => void
}

/** What a page showing a live game's box tells, and what it has it do. */
export interface BoxNews {
  /** Each event of the game's subscription. */
  heard: (event: GameSocketEvent) => void
  /** A read of the box goes out, whatever asked for it. */
  reads: () => BoxRead
  /** The read last told is not sent now: the box is out of sight. */
  unsent: () => void
  /** The page has left the game: nothing more is told. */
  stop: () => void
}

export interface BoxNewsTimers {
  lateMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

const asAtBat = asMaybe(
  asObject({ about: asObject({ atBatIndex: asNumber }) }),
  undefined
)
const atBatOf = (play: unknown): number | null =>
  asAtBat(play)?.about.atBatIndex ?? null

/** When the box's figures were built, or undefined when it does not say. */
const builtAtOf = ({ stats }: BoxScore): number | undefined => {
  if (stats == null || stats.status === 'none') return undefined
  const at = Date.parse(stats.builtAt ?? '')
  return Number.isNaN(at) ? undefined : at
}

/**
 * Decides when a page reads a live game's box score again, calling `tell`
 * each time: when the server says it has built the game's figures
 * (`boxScore`), when notices may have been missed, and when a name may have
 * changed, which no build follows. Notices may have been missed after a gap,
 * after the server refused the game, and before it confirmed the
 * subscription, when a read went out before that. A page whose box is out of
 * sight says so (`unsent`), and reads when it is next shown.
 *
 * The late timer has the box read `lateMs` later, should nothing else, and at
 * most once every `lateMs`. It starts for:
 *
 * - a play, which is owed a build that announces itself, so the play has
 *   nothing read. No announcement may come (an older server, a failed build).
 *   The last read is at least `lateMs` after the last play. A pitch within an
 *   at-bat changes no figure and starts nothing;
 * - a box answered as pending;
 * - a read after a build's notice that failed, or whose box was built no later
 *   than the one the page had when the notice came.
 *
 * A late read that ends in either of the last two starts nothing: a builder
 * that has stopped, or a server out of reach, is not polled.
 */
export function makeBoxNews(
  tell: () => void,
  timers: BoxNewsTimers = {}
): BoxNews {
  const {
    lateMs = BOX_LATE_MS,
    setTimer = (run, ms) => setTimeout(run, ms),
    clearTimer = timer => {
      clearTimeout(timer as ReturnType<typeof setTimeout>)
    }
  } = timers
  let stopped = false
  /** The server refused the game, and what it sent since never came. */
  let refused = false
  /** The server has confirmed the subscription this connection asked for. */
  let confirmed = false
  /** A read went out before that: a build since may have gone unheard. */
  let early = false
  /**
   * The at-bat the next pitch is in, null for none, and undefined while
   * nothing heard says.
   */
  let expected: number | null | undefined
  let timer: { id: unknown } | undefined
  /** A play was heard while the timer ran: it runs once more. */
  let again = false
  /** Only a read's outcome started the timer, so a good answer stops it. */
  let forAnswer = false
  /** The timer had the page read, and that read has not gone out yet. */
  let late = false
  /** When the newest box the server answered was built. */
  let shownAt: number | undefined
  /**
   * The last build announced, until a read shows it or a late one does not,
   * and when the box the page had then was built.
   */
  let build: { over: number | undefined } | undefined

  const clear = (): void => {
    if (timer != null) clearTimer(timer.id)
    timer = undefined
    again = false
    forAnswer = false
  }
  const start = (): void => {
    timer = {
      id: setTimer(() => {
        timer = undefined
        forAnswer = false
        const more = again
        again = false
        if (more) start()
        late = true
        tell()
      }, lateMs)
    }
  }
  const tellNow = (): void => {
    late = false
    tell()
  }
  /** A build may be owed: read late, should no notice of it come. */
  const owed = (): void => {
    forAnswer = false
    if (timer == null) start()
    else again = true
  }
  /** A read's outcome calls for another, unless it was a late one itself. */
  const readLate = (wasLate: boolean): void => {
    if (timer != null || wasLate) return
    start()
    forAnswer = true
  }

  const heardPlays = (data: PlayEditsData): void => {
    if (data.speedsOnly === true) return
    if (data.edits == null) {
      expected = undefined
      // With no digest it is not a post: a rename, or another writer's.
      if (data.digest == null) tellNow()
      else owed()
      return
    }
    const atBat = atBatOf(data.currentPlay)
    if (data.edits.length > 0) {
      let highest: number | null = null
      for (const edit of data.edits) {
        const index = edit.op === 'put' ? atBatOf(edit.play.gumbo) : null
        if (index != null && (highest == null || index > highest))
          highest = index
      }
      expected = atBat ?? (highest == null ? null : highest + 1)
      owed()
      return
    }
    // No play was written: a pitch, or an undo that reopens an at-bat, or
    // the game's first pitch, which locks the rules that choose the columns.
    const moved = expected === undefined ? atBat === 0 : atBat !== expected
    expected = atBat
    if (moved) owed()
  }

  return {
    heard: event => {
      if (stopped) return
      if (event.type === 'error') {
        refused = true
        confirmed = false
      } else if (event.type === 'subscribed') {
        if (refused) expected = undefined
        if (refused || early) tellNow()
        refused = false
        early = false
        confirmed = true
      } else if (event.type === 'resync') {
        // The game is asked for again, and not confirmed yet.
        refused = false
        early = false
        confirmed = false
        expected = undefined
        clear()
        tellNow()
      } else if (event.type === 'change') {
        if (event.kind === 'boxScore') {
          build = { over: shownAt }
          clear()
          tellNow()
        } else if (event.kind === 'playEdits') heardPlays(event.data)
      }
    },
    reads: () => {
      const announced = build
      const wasLate = late
      late = false
      if (!confirmed) early = true
      /** The box lacks the build announced before this read went out. */
      const lacksBuild = (): void => {
        // A newer build has a read of its own.
        if (announced == null || announced !== build) return
        if (wasLate && timer == null) build = undefined
        readLate(wasLate)
      }
      return {
        answered: box => {
          if (stopped) return
          const at = builtAtOf(box)
          if (at != null && (shownAt == null || at > shownAt)) shownAt = at
          if (at != null && announced?.over != null && at <= announced.over) {
            lacksBuild()
            return
          }
          if (announced === build) build = undefined
          if (box.stats?.status === 'pending') readLate(wasLate)
          else if (forAnswer && build == null) clear()
        },
        failed: () => {
          if (!stopped) lacksBuild()
        }
      }
    },
    unsent: () => {
      late = false
    },
    stop: () => {
      stopped = true
      clear()
    }
  }
}
