import { rulesOf } from '../../common/scoring/gameRules'
import {
  allowedAngle,
  canField,
  homeRunKind,
  outcomeAvailable,
  trajectoryLabel
} from '../../common/scoring/rules'
import { withAutomaticOutsTaken } from '../../common/scoring/session'
import { isPosition, positionsFor } from '../../common/scoring/state'
import { fieldingLocation, isFairLocation } from '../field/fieldingLocation'
import { type GroundPoint, playsFrom } from '../field/fieldModel'
import { homeRunLanding } from '../field/stadiumBoundary'
import { initialHitTarget } from '../field/trajectoryGuide'
import { continueDoublePlay } from './doublePlay'
import { fieldPlayersFor } from './fieldAdapter'
import {
  type ContactKind,
  type Outcome,
  outcomeEvents
} from './scoringContract'
import { accepted, act, settleRunners } from './scoringFlow'
import { hitPresentation } from './scoringPresentation'
import { baseIds, fielderName } from './scoringSelectors'
import type { FielderRef, ScoringState } from './scoringTypes'

/**
 * A ball in play as the scorer draws it: the outcome, then the fielder or the
 * landing, then the trajectory. Only when the trajectory is accepted does the
 * game hear of it, as the ball in play and its result.
 */
export { allowedAngle, outcomeAvailable, trajectoryLabel }

export function chooseOutcome(
  state: ScoringState,
  outcome: Outcome,
  contactKind: ContactKind = 'swing'
): ScoringState {
  if (
    (contactKind === 'bunt' && outcome === 'Home Run') ||
    state.phase !== 'ready' ||
    state.moreDraft != null ||
    !(outcome in outcomeEvents) ||
    !outcomeAvailable(
      outcome,
      baseIds(state.session).some(id => id != null)
    )
  )
    return state
  return accepted(
    state,
    contactKind === 'bunt' ? `Bunt: ${outcome}` : outcome,
    next => {
      const { currentPlay } = withAutomaticOutsTaken(next.session).liveData
        .plays
      act(next, { type: 'ballInPlay', contact: contactKind })
      next.pendingPlay = {
        outcome,
        contactKind,
        trajectoryAccepted: false
      }
      next.phase = outcome === 'Home Run' ? 'locateLanding' : 'locateFielder'
      if (outcome === 'Home Run')
        next.pendingPlay.location = initialHitTarget(
          currentPlay!.matchup.batSide.code
        )
    }
  )
}
/**
 * Where a ball was fielded: `point`, but for a corner outfielder tapped where
 * he is drawn, who fielded it where he plays (`playsFrom`). A finger moves a
 * little in a tap; a move under half a meter is one, as the field counts it.
 */
function fieldedFrom(
  state: ScoringState,
  id: FielderRef,
  point: GroundPoint
): GroundPoint {
  const standing = fieldPlayersFor(state.session).find(
    player =>
      player.team === 'defense' &&
      (isPosition(id) ? player.label === id : player.playerId === id)
  )
  if (standing == null) return point
  const { x, z } = standing.position
  if (Math.hypot(point.x - x, point.z - z) > TAP_MOVE) return point
  const from = playsFrom(standing)
  return from.x === x && from.z === z ? point : from
}

/** How far, in meters, a tap may move a fielder without placing him. */
const TAP_MOVE = 0.5

/**
 * The fielder who played the ball: a player on the defense, or a nameless
 * stand-in at a position nobody is playing (`SS`), whom nobody is credited
 * for.
 */
export function placeFielder(
  state: ScoringState,
  id: FielderRef,
  point: GroundPoint,
  generation: number,
  landingHeight?: number
): ScoringState {
  const defense = state.session.liveData.linescore.defense
  if (
    state.phase !== 'locateFielder' ||
    state.generation !== generation ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.z) ||
    (landingHeight != null && !Number.isFinite(landingHeight)) ||
    !canField(defense, id, positionsFor(rulesOf(state.session).rules))
  )
    return state
  return accepted(
    state,
    `Fielded by ${fielderName(state.session, id)}`,
    next => {
      const pending = next.pendingPlay!
      pending.fielder = id
      pending.location = fieldingLocation(
        pending.outcome,
        fieldedFrom(state, id, point)
      )
      pending.landingHeight = landingHeight
      pending.angle = 45
      next.phase = 'trajectory'
    }
  )
}
export function placeLanding(
  state: ScoringState,
  point: GroundPoint,
  generation: number,
  landingHeight?: number
): ScoringState {
  if (
    state.phase !== 'locateLanding' ||
    state.pendingPlay?.outcome !== 'Home Run' ||
    generation !== state.generation ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.z) ||
    (landingHeight != null && !Number.isFinite(landingHeight))
  )
    return state
  return accepted(state, 'Home-run landing', next => {
    const pending = next.pendingPlay!
    pending.location = homeRunLanding(point)
    pending.homeRunKind = homeRunKind(pending.location)
    pending.landingHeight =
      pending.homeRunKind === 'out-of-park' ? landingHeight : undefined
    pending.angle = 45
    if (pending.homeRunKind === 'in-park') {
      pending.fielder = fieldPlayersFor(next.session)
        .filter(p => p.team === 'defense' && p.playerId != null)
        .sort((a, b) => {
          const [from, other] = [playsFrom(a), playsFrom(b)]
          const difference =
            Math.hypot(
              from.x - pending.location!.x,
              from.z - pending.location!.z
            ) -
            Math.hypot(
              other.x - pending.location!.x,
              other.z - pending.location!.z
            )
          return difference === 0 ? a.playerId! - b.playerId! : difference
        })[0]?.playerId
    }
    next.phase = 'trajectory'
  })
}
/** The angle the trajectory control starts at before the scorer drags it. */
export function startingAngle(state: ScoringState): number {
  return allowedAngle(
    state.pendingPlay?.angle ?? 45,
    state.pendingPlay?.outcome ?? '',
    state.pendingPlay?.homeRunKind
  )
}

/**
 * Accepts the trajectory at `angle`. Only one the scorer set himself
 * (`dragged`) is his launch angle, the ball's `launchAngle` in the stored
 * play; the angle the control starts at, accepted untouched, is not.
 */
export function acceptTrajectory(
  state: ScoringState,
  angle: number,
  generation: number,
  dragged = false
): ScoringState {
  if (
    state.phase !== 'trajectory' ||
    state.generation !== generation ||
    !Number.isFinite(angle)
  )
    return state
  const value = allowedAngle(
    angle,
    state.pendingPlay!.outcome,
    state.pendingPlay!.homeRunKind
  )
  return accepted(state, `${value}° ${trajectoryLabel(value)}`, next => {
    if (state.presentationEnabled === true)
      next.presentation = hitPresentation(state, value)
    const pending = next.pendingPlay!
    pending.angle = value
    pending.trajectoryAccepted = true
    const homeRun = pending.outcome === 'Home Run'
    if (homeRun)
      next.celebration = {
        id: `${next.generation}:${next.session.meta.sequence + 1}:home-run`,
        generation: next.generation,
        kind: pending.homeRunKind ?? 'in-park'
      }
    act(next, {
      type: 'ballInPlay',
      contact: pending.contactKind ?? 'swing',
      launchAngle: value,
      ...(dragged ? { launchAngleDragged: true } : {}),
      ...(pending.location == null
        ? {}
        : { location: { ...pending.location } }),
      ...(pending.fielder == null ? {} : { fielder: pending.fielder }),
      ...(homeRun && pending.landingHeight != null
        ? { landingHeight: pending.landingHeight }
        : {}),
      ...(homeRun ? { homeRunKind: pending.homeRunKind ?? 'in-park' } : {})
    })
    const outcome = pending.outcome as Outcome
    act(next, {
      type: 'result',
      eventType: outcomeEvents[outcome],
      ...(outcome === 'Ground Out'
        ? { outBy: 'throw' as const, advance: 'ground' as const }
        : outcome === 'Out at First'
          ? { outBy: 'first' as const, advance: 'ground' as const }
          : outcome === 'Ball Caught'
            ? {
                outBy: 'catch' as const,
                foulCaught:
                  pending.location != null && !isFairLocation(pending.location)
              }
            : outcome === 'Batter Interference'
              ? { outBy: 'interference' as const }
              : {})
    })
    next.pendingPlay ??= pending
    next.phase = 'runnerMovement'
    settleRunners(next)
    continueDoublePlay(next)
  })
}
