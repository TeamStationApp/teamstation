import { useEffect, useState } from 'react'

import { rulesOf } from '../../common/scoring/gameRules'
import type { GameState } from '../../common/scoring/state'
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
    'held' | 'status' | 'rosterConflict'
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

/**
 * What a game's rule did in the last filed play, as the notice strip says
 * it: a half the run limit or an inning-ending home run over the limit
 * ended, or a home run over the limit that put the batter out. Keyed by the
 * play, so an Undo that takes the play back takes the notice with it.
 */
export function ruleNoticeOf(
  state: GameState
): { id: string; text: string } | undefined {
  const play = state.liveData.plays.allPlays.at(-1)
  if (play == null) return undefined
  const id = String(play.about.atBatIndex)
  const details = play.source?.teamstation as
    { halfEndedBy?: 'runLimit' | 'homeRunLimit' } | undefined
  if (details?.halfEndedBy === 'runLimit')
    return {
      id,
      text: sprintf(
        lstrings.scoring_rule_notice_run_limit,
        rulesOf(state).runsPerHalfInning?.runs ?? ''
      )
    }
  if (details?.halfEndedBy === 'homeRunLimit')
    return { id, text: lstrings.scoring_rule_notice_hr_inning }
  if (play.result.eventType === 'ts_hr_over_limit')
    return { id, text: lstrings.scoring_rule_notice_hr_out }
  return undefined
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
