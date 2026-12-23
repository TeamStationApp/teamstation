import { shortName } from '../../common/scoring/actions'
import { rulesOf } from '../../common/scoring/gameRules'
import {
  moreEligibility as gameEligibility,
  RULED_OUT
} from '../../common/scoring/rules'
import { withAutomaticOutsTaken } from '../../common/scoring/session'
import { lstrings } from '../locales/strings'
import { OWN_BALL } from './ruleLabels'
import { moreEvents } from './scoringContract'
import { accepted, act, settleRunners } from './scoringFlow'
import { checkpointsFor, draftAt } from './scoringMachine'
import { playSettled } from './scoringSelectors'
import type { ScoringEvent, ScoringState } from './scoringTypes'

/**
 * The "more" menu: the things that happen at the plate or between pitches
 * without a ball in play. The game decides what each one does; the screen
 * adds its own reason to wait, and drafts the runner a wild pitch moved.
 * Double Play is a ball in play, so it is in Swing in Play's and Bunt in
 * Play's menus (`doublePlay`), not here.
 */
export const MORE_GROUPS = [
  { label: 'Between pitches', actions: ['Balk', 'Illegal Pitch'] },
  {
    label: "Didn't see it",
    actions: [
      'Put Batter on Base',
      'Batter Out — Other',
      'Place a Runner (Tiebreaker)'
    ]
  },
  {
    label: 'This pitch',
    actions: [
      'Hit by Pitch',
      'Intentional Walk',
      "Catcher's Interference",
      'Dropped Third Strike',
      OWN_BALL
    ]
  }
] as const
/** A More row: an engine play, or the batter hit by his own ball. */
export type MoreAction = keyof typeof moreEvents | typeof OWN_BALL
export interface MoreInput {
  action: MoreAction
  base?: number
  playerId?: number
  destinations?: Record<number, number>
  /** A hit batter who takes a ball or a strike: the pitch was in his zone. */
  inZone?: boolean
}
/**
 * Why a More row cannot be chosen now, or undefined when it can. The own-ball
 * row, which the engine does not name, is ruled out unless the game's rules
 * strike a two-strike batter out on it; the engine answers every other row.
 */
export function moreEligibility(
  state: ScoringState,
  action: MoreAction
): string | undefined {
  if (
    action === OWN_BALL &&
    !rulesOf(state.session).rules.ownBallStrikeWithTwoStrikes
  )
    return RULED_OUT
  if (!playSettled(state)) return 'Finish the current play first'
  // An empty spot that leads off is out before the play. A runner is placed
  // ahead of any play, so his row waits for the game itself to have a batter.
  const session =
    action === 'Place a Runner (Tiebreaker)'
      ? state.session
      : withAutomaticOutsTaken(state.session)
  if (action === OWN_BALL)
    return session.liveData.plays.currentPlay == null
      ? 'Choose the next batter first'
      : undefined
  return gameEligibility(session, action)
}
const BASE = 'Put Batter on Base'
/** The row a hit batter's Ball / Strike submenu hangs from. */
export const HIT_BATTER = 'Hit by Pitch'
/**
 * What a More menu key asks for: an action, a base for Put Batter on Base
 * (`1`–`3`), or a hit batter's ball or strike (`hit-ball`, `hit-strike`).
 */
export function moreInputOf(key: string): MoreInput {
  const base = Number(key)
  if ([1, 2, 3].includes(base)) return { action: BASE, base }
  if (key === 'hit-ball' || key === 'hit-strike')
    return { action: HIT_BATTER, inZone: key === 'hit-strike' }
  return { action: key as MoreAction }
}
/** Whether a More row is drawn: rows the game's rules turn off are not. */
export function moreShown(state: ScoringState, action: MoreAction): boolean {
  return moreEligibility(state, action) !== RULED_OUT
}
export function moreReducer(
  state: ScoringState,
  event: Extract<ScoringEvent, { type: 'MORE' }>
): ScoringState {
  const { action, base, playerId, inZone } = event.input
  if (
    (!(action in moreEvents) && action !== OWN_BALL) ||
    moreEligibility(state, action) != null
  )
    return state
  // Pitches, not plays: the batter hit by his own ball, and a hit batter
  // the rules count a ball or a strike.
  if (action === OWN_BALL)
    return accepted(state, action, next => {
      act(next, { type: 'pitch', call: 'U' })
      settleRunners(next)
    })
  if (action === 'Hit by Pitch' && inZone != null)
    return accepted(
      state,
      inZone
        ? lstrings.scoring_more_hit_strike
        : lstrings.scoring_more_hit_ball,
      next => {
        act(next, { type: 'result', eventType: 'hit_by_pitch', inZone })
        settleRunners(next)
      }
    )
  if (action === 'Wild Pitch' || action === 'Passed Ball')
    return {
      ...state,
      moreDraft: { action, ...draftAt(state) },
      checkpoints: checkpointsFor(state)
    }
  const bases = ['1B', '2B', '3B'] as const
  if (
    (action === 'Place a Runner (Tiebreaker)' ||
      action === 'Put Batter on Base') &&
    (base == null || ![1, 2, 3].includes(base))
  )
    return state
  if (action === 'Place a Runner (Tiebreaker)' && playerId == null) return state
  const runner =
    playerId == null ? undefined : state.session.gameData.players[playerId]
  const label =
    action === 'Place a Runner (Tiebreaker)'
      ? `Place ${runner == null ? `Player ${playerId}` : (runner.fullName ?? shortName(runner))} on ${bases[base! - 1]}`
      : action
  return accepted(state, label, next => {
    const batter = withAutomaticOutsTaken(next.session).liveData.plays
      .currentPlay!.matchup.batter.id
    if (action === 'Place a Runner (Tiebreaker)') {
      act(next, {
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: playerId!,
        base: bases[base! - 1]
      })
      next.motions = []
      return
    }
    if (action === 'Balk') act(next, { type: 'batteryEvent', kind: 'balk' })
    else if (action === 'Illegal Pitch')
      act(next, { type: 'batteryEvent', kind: 'illegal_pitch' })
    else if (action === 'Put Batter on Base')
      act(next, {
        type: 'result',
        eventType: 'manual_placement',
        base: bases[base! - 1]
      })
    else if (action === 'Dropped Third Strike')
      act(next, { type: 'result', eventType: 'strikeout' })
    else if (action === 'Batter Out — Other') {
      act(next, { type: 'result', eventType: 'other_out' })
      next.runnerAction = {
        playerId: batter,
        from: 0,
        to: 0,
        origin: 'current',
        returnPhase: 'correctionWindow',
        decision: 'out',
        reason: action
      }
      next.phase = 'chooseThrower'
      return
    } else
      act(next, {
        type: 'result',
        eventType: moreEvents[action]
      })
    next.phase = 'runnerMovement'
    settleRunners(next)
  })
}
