import { useEffect, useState } from 'react'

import { rulesOf } from '../../common/scoring/gameRules'
import { type GameState, lastPlayed } from '../../common/scoring/state'
import { lstrings, sprintf } from '../locales/strings'
import { OFFLINE_BANNER } from '../sync/useOffline'

/** What the save is doing, as the scoring screen reads it from the session. */
export interface SaveStatus {
  pending: number
  offline: boolean
  readOnly: boolean
  problem: string | null
}

export interface ScoringNotice {
  text: string
  /**
   * `rule`: a half or a batter a game's rule ended, held until its Done is
   * tapped; `id` names the play it is about.
   */
  kind: 'held' | 'rule' | 'report'
  id?: string
}

export function scoringNotice(input: {
  held?: string
  /** What a game's rule did in the last play, until its Done is tapped. */
  rule?: { id: string; text: string }
  status: SaveStatus
  rosterConflict?: boolean
  event?: string
  phoneOffline: boolean
  reconnecting: boolean
}): ScoringNotice | null {
  const { held, status } = input
  if (status.readOnly) return null
  if (held != null) return { text: held, kind: 'held' }
  // A save that failed or was refused outranks a rule notice: those plays
  // will not go out unless the scorer acts. The rule notice comes back once
  // saving recovers, still waiting for its Done. Offline and its waiting
  // plays stay behind it: they are queued and will send.
  if (status.problem != null)
    return { text: `Not saved: ${status.problem}`, kind: 'report' }
  if (input.rule != null)
    return { text: input.rule.text, kind: 'rule', id: input.rule.id }
  let text: string
  if (input.rosterConflict === true) text = lstrings.scoring_roster_conflict
  else if (input.event != null) text = input.event
  else if (input.phoneOffline) text = OFFLINE_BANNER
  else if (status.offline && status.pending > 0)
    text = `Offline — ${status.pending} ${status.pending === 1 ? 'play' : 'plays'} waiting`
  else if (input.reconnecting) text = 'Saving…'
  else return null
  return { text, kind: 'report' }
}

/** Whether what the bar says now would keep an `event` from being seen. */
export function outranksEvent(
  input: Pick<
    Parameters<typeof scoringNotice>[0],
    'held' | 'rule' | 'status' | 'rosterConflict'
  >
): boolean {
  const said = scoringNotice({
    ...input,
    event: '',
    phoneOffline: false,
    reconnecting: false
  })
  return said?.text !== ''
}

/** A rule's notice. `at` orders the notices of a game: later is greater. */
export interface RuleNotice {
  id: string
  at: number
  text: string
}

/**
 * What a game's rules did last, oldest first, as the notice strip says it: a half the
 * run limit or an inning-ending home run over the limit ended, a home run over
 * the limit that put the batter out, or the runner the rules put on second to
 * start the half, or the out an empty spot took. What a play did is said of
 * the last filed play; the runner, for the rest of his half; the automatic
 * out, whatever is played after it. Keyed by the play or the half, so an Undo that
 * takes it back takes the notice with it.
 */
export function ruleNoticesOf(state: GameState): RuleNotice[] {
  return [
    playNoticeOf(state),
    automaticOutNoticeOf(state),
    runnerNoticeOf(state)
  ]
    .filter(notice => notice != null)
    .sort((a, b) => a.at - b.at)
}

function playNoticeOf(state: GameState): RuleNotice | undefined {
  // An empty spot's out filed with the play has a notice of its own.
  const play = lastPlayed(state.liveData.plays.allPlays)
  if (play == null) return undefined
  const { atBatIndex } = play.about
  // A play ends after the runner its half started with was placed.
  const said = (text: string): RuleNotice => ({
    id: String(atBatIndex),
    at: 2 * atBatIndex + 1,
    text
  })
  const details = play.source?.teamstation as
    { halfEndedBy?: 'runLimit' | 'homeRunLimit' } | undefined
  if (details?.halfEndedBy === 'runLimit')
    return said(
      sprintf(
        lstrings.scoring_rule_notice_run_limit,
        rulesOf(state).runsPerHalfInning?.runs ?? ''
      )
    )
  if (details?.halfEndedBy === 'homeRunLimit')
    return said(lstrings.scoring_rule_notice_hr_inning)
  if (play.result.eventType === 'ts_hr_over_limit')
    return said(lstrings.scoring_rule_notice_hr_out)
  return undefined
}

/** The last out an empty spot took. */
function automaticOutNoticeOf(state: GameState): RuleNotice | undefined {
  const play = state.liveData.plays.allPlays.findLast(
    each => each.result.eventType === 'ts_automatic_out'
  )
  if (play == null) return undefined
  const { atBatIndex } = play.about
  const { outs } = play.count
  return {
    id: String(atBatIndex),
    at: 2 * atBatIndex + 1,
    text:
      outs === 1
        ? lstrings.scoring_rule_notice_automatic_out_one
        : sprintf(lstrings.scoring_rule_notice_automatic_out, outs)
  }
}

/** The mark of what the half now up started with, before its first play's. */
function halfStartMark(state: GameState): number {
  const { currentInning, isTopInning } = state.liveData.linescore
  const { allPlays } = state.liveData.plays
  const first = allPlays.findIndex(
    play =>
      play.about.inning === currentInning &&
      play.about.halfInning === (isTopInning ? 'top' : 'bottom')
  )
  return 2 * (first < 0 ? allPlays.length : first)
}

/** The runner the rules put on second to start the half now up. */
function runnerNoticeOf(state: GameState): RuleNotice | undefined {
  const runner = state.automaticRunner?.runner
  if (runner == null) return undefined
  const { currentInning, isTopInning } = state.liveData.linescore
  return {
    id: `runner-${currentInning}-${isTopInning ? 'top' : 'bottom'}`,
    at: halfStartMark(state),
    text: sprintf(
      lstrings.scoring_rule_notice_extra_runner,
      state.gameData.players[runner]?.fullName ?? ''
    )
  }
}

/** The oldest of `notices` past the mark `done`. */
export function unseenNotice(
  notices: readonly RuleNotice[],
  done: number
): RuleNotice | undefined {
  return notices.find(each => each.at > done)
}

/**
 * The newest mark a notice of this game can have: its last play's, or that of
 * the runner its half started with, even once he is moved and no longer named.
 */
export function newestMark(state: GameState): number {
  const last = state.liveData.plays.allPlays.at(-1)?.about.atBatIndex ?? -1
  const rule = rulesOf(state).rules.extraInningRunner
  const started =
    rule != null &&
    state.liveData.linescore.currentInning >= rule.fromInning &&
    state.automaticRunner?.runner !== null
  return Math.max(2 * last + 1, started ? halfStartMark(state) : -1)
}

/**
 * The notice to show, and the mark that says which are done. One action can
 * leave two: the first is shown, and its Done brings the next. An Undo of the
 * play the mark stands on moves it back, so the same rule applied again is
 * said again.
 */
export function useRuleNotice(state: GameState): {
  notice: RuleNotice | undefined
  handleDone: () => void
} {
  const notices = ruleNoticesOf(state)
  const newest = newestMark(state)
  // What the game opened on belongs to an earlier opening.
  const [done, setDone] = useState(newest)
  if (done > newest) setDone(newest)
  const notice = unseenNotice(notices, done)
  return {
    notice,
    handleDone: () => {
      if (notice != null) setDone(notice.at)
    }
  }
}

/**
 * Whether the screen is still owed a `Saving…` for having been offline: set
 * once it is offline, kept while it is back with something going out, and
 * cleared when it is back with nothing left to send.
 */
export function nextReconnect(
  wasOffline: boolean,
  offline: boolean,
  busy: boolean
): boolean {
  if (offline) return true
  return wasOffline && busy
}

/**
 * `true` from the moment the screen is back online after being offline until
 * what was waiting has gone out.
 */
export function useReconnectSaving(offline: boolean, busy: boolean): boolean {
  const [wasOffline, setWasOffline] = useState(offline)
  useEffect(() => {
    setWasOffline(shown => nextReconnect(shown, offline, busy))
  }, [offline, busy])
  return wasOffline && !offline && busy
}
