import { shortName } from '../../common/names'
import {
  baseIds,
  battingSide,
  canSwitchBatter,
  fieldingSide,
  refOf
} from '../../common/scoring/rules'
import { scoreboardOfGame } from '../../common/scoring/scoreboardOf'
import type { ScoreboardState } from '../field/scoreboardModel'
import type {
  FielderRef,
  ScoringSessionState,
  ScoringSnapshot
} from './scoringTypes'

/**
 * What the screen shows and when it lets the scorer act. Who is where, and
 * who bats and fields, are the scoring library's answers, asked here.
 */
export { baseIds, battingSide, canSwitchBatter, fieldingSide }
export const playerRef = refOf

/** A fielder's name: the player's, or a stand-in's position (`SS`). */
export function fielderName(
  session: ScoringSessionState,
  ref: FielderRef
): string {
  return typeof ref === 'number' ? session.gameData.players[ref].fullName : ref
}

export function scoreboardFor(session: ScoringSessionState): ScoreboardState {
  const board = scoreboardOfGame(session)
  const batter = session.liveData.linescore.offense.batter
  const pitcher = session.liveData.linescore.defense.P
  const players = session.gameData.players
  // The board's own formatter takes a first name and a last name. A stored
  // label may already be a short name, or it may be the whole name. The
  // strip is as narrow as the pixel board, so a player named in full only for
  // this reader is printed by the public label he keeps (`compactName`), in
  // the public format it was written in (`compactFormat`).
  const person = (
    label: string,
    id: number | undefined
  ): { firstName: string; lastName: string } => {
    const player = id == null ? undefined : players[id]
    const fullName = player?.compactName ?? label
    // A label that shows a surname is printed whole.
    const format =
      player?.compactName == null ? player?.nameFormat : player.compactFormat
    if (format === 'full' || format === 'initialLast')
      return { firstName: fullName.trim(), lastName: '' }
    const shown = shortName({ id: 0, displayName: fullName })
    const words = shown.split(/\s+/).filter(word => word !== '')
    if (words.length <= 1) return { firstName: words[0] ?? '', lastName: '' }
    return {
      firstName: words.slice(0, -1).join(' '),
      lastName: words[words.length - 1] ?? ''
    }
  }
  return {
    awayTeam: session.gameData.teams.away.name,
    homeTeam: session.gameData.teams.home.name,
    awayScore: board.awayScore,
    homeScore: board.homeScore,
    batter: person(board.batterName, batter?.id),
    batterHits: board.batterNumHits,
    batterAtBats: board.batterAtBats,
    batterJersey:
      batter == null ? undefined : session.gameData.players[batter.id]?.jersey,
    pitcher: person(board.pitcherName, pitcher?.id),
    pitcherJersey:
      pitcher == null
        ? undefined
        : session.gameData.players[pitcher.id]?.jersey,
    pitchCount: board.numPitches,
    balls: board.balls,
    strikes: board.strikes,
    outs: board.outs,
    inning: board.inning,
    half: board.half === 'bottom' ? 'bottom' : 'top'
  }
}

/**
 * Whether anyone's movement still holds up the scorer. A runner walking off or
 * coming back after an answer or an Undo (`answer`) does not.
 */
export function movingOn(state: ScoringSnapshot): boolean {
  return state.motions.some(
    motion => !motion.complete && motion.purpose !== 'answer'
  )
}

/**
 * Whether the screen is between plays, as More asks before any of its
 * actions: nothing being scored, drafted, dragged or still moving.
 */
export function playSettled(state: ScoringSnapshot): boolean {
  return (
    state.phase === 'ready' &&
    state.moreDraft == null &&
    state.runnerDraft == null &&
    state.activeGesture !== true &&
    !movingOn(state)
  )
}

/** Bottom scoring actions remain locked until every current-play interaction settles. */
export function bottomActionsAllowed(state: ScoringSnapshot): boolean {
  return (
    !state.session.final &&
    state.phase === 'ready' &&
    state.presentation == null &&
    state.activeGesture !== true &&
    state.runnerAction == null &&
    state.runnerDraft == null &&
    state.moreDraft == null &&
    !movingOn(state)
  )
}
