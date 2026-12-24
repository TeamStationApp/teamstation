import { asMaybe, asNumber, asObject } from 'cleaners'

import type { BoxScore } from '../../common/api'
import type { GameSocketEvent, PlayEditsData } from '../../common/gameSocket'

/**
 * How long after a play a box is read when no build of it was announced:
 * twice the stats builder's gap between a live game's builds.
 */
export const BOX_LATE_MS = 6000

/** What a page showing a live game's box tells, and what it has it do. */
export interface BoxNews {
  /** Each event of the game's subscription. */
  heard: (event: GameSocketEvent) => void
  /** Each box the page's reads answer. */
  answered: (box: BoxScore) => void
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

/**
 * Decides when a page reads a live game's box score again, calling `tell`
 * each time: when the server says it has built the game's figures
 * (`boxScore`), when notices may have been missed, and when a name may have
 * changed, which no build follows. A play is owed a build, which announces
 * itself, so the play has nothing read. In case no announcement comes (an
 * older server, a failed build), a play starts the late timer, which reads
 * at least `lateMs` after the last play and at most once every `lateMs`. A
 * pitch within an at-bat changes no figure and starts nothing.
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
  /**
   * The at-bat the next pitch is in, null for none, and undefined while
   * nothing heard says.
   */
  let expected: number | null | undefined
  let timer: { id: unknown } | undefined
  /** A play was heard while the timer ran: it runs once more. */
  let again = false
  /** Only a pending answer started the timer, so a built one stops it. */
  let forAnswer = false
  /** The last read told was a late one, whose answer starts no timer. */
  let late = false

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
    late = false
    forAnswer = false
    if (timer == null) start()
    else again = true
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
      if (event.type === 'error') refused = true
      else if (event.type === 'subscribed') {
        if (refused) tellNow()
        refused = false
      } else if (event.type === 'resync') {
        refused = false
        clear()
        tellNow()
      } else if (event.type === 'change') {
        if (event.kind === 'boxScore') {
          clear()
          tellNow()
        } else if (event.kind === 'playEdits') heardPlays(event.data)
      }
    },
    answered: box => {
      if (stopped) return
      if (box.stats?.status === 'pending') {
        if (timer != null || late) return
        start()
        forAnswer = true
      } else if (forAnswer) clear()
    },
    stop: () => {
      stopped = true
      clear()
    }
  }
}
