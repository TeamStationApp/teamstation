import type { GumboPlay } from './gumboPlay'
import { pitchCall } from './pitchStrike'
import { DIRT_EDGE, PARK } from './scoring/park'

export type BattedBallKind = 'ground' | 'line' | 'fly'

export interface BattedBall {
  /** A pop-up is a fly ball; a bunt is what it was hit as. Null when not recorded. */
  kind: BattedBallKind | null
  /** Null when the recorded detail cannot say. */
  hard: boolean | null
}

/** What hard contact is judged by in one game. */
export interface HardHitRule {
  fenceDistanceFt: number
  hardHitMph: number
}

const KINDS: Readonly<Record<string, BattedBallKind>> = {
  ground_ball: 'ground',
  bunt_grounder: 'ground',
  line_drive: 'line',
  bunt_line_drive: 'line',
  fly_ball: 'fly',
  popup: 'fly',
  bunt_popup: 'fly'
}

type Doc = Record<string, unknown>
const doc = (value: unknown): Doc =>
  value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Doc)
    : {}

/** The `hitData` of the ball a play put in play, or null when none was. */
function hitDataOf(play: GumboPlay): Doc | null {
  const events: unknown = (play as Doc).playEvents
  if (!Array.isArray(events)) return null
  const inPlay = events
    .map(doc)
    .findLast(
      event =>
        event.isPitch === true && pitchCall(doc(event.details)) === 'inPlay'
    )
  return inPlay == null ? null : doc(inPlay.hitData)
}

/** The exit velocity a radar gave a play's batted ball, in mph, or null. */
export function exitVelocityOf(play: GumboPlay): number | null {
  const speed = hitDataOf(play)?.launchSpeed
  return typeof speed === 'number' && speed > 0 ? speed : null
}

/** Whether any ball put in play has a reading. */
export function hasExitVelocity(plays: readonly GumboPlay[]): boolean {
  return plays.some(play => exitVelocityOf(play) != null)
}

/**
 * Whether a ground ball reached the outfield grass: by who fielded it, any
 * digit of `location` an outfielder's, else by how far it went. Null when
 * neither is recorded.
 */
function reachedOutfield(hit: Doc, fenceDistanceFt: number): boolean | null {
  if (typeof hit.location === 'string' && hit.location !== '')
    return /[789]/.test(hit.location)
  if (typeof hit.totalDistance !== 'number') return null
  return hit.totalDistance > (fenceDistanceFt * DIRT_EDGE) / PARK.outfieldRadius
}

/**
 * The ball a play put in play: how it was hit, and whether hard. It is hard
 * at the rule's exit velocity or faster, whatever its trajectory, and so is
 * any line drive, or ground ball that reached the outfield, whatever its
 * speed. A bunt is hard only by speed. Null when no ball was put in play.
 */
export function battedBallOf(
  play: GumboPlay,
  rule: HardHitRule
): BattedBall | null {
  const hit = hitDataOf(play)
  if (hit == null) return null
  const trajectory = typeof hit.trajectory === 'string' ? hit.trajectory : ''
  const kind = KINDS[trajectory] ?? null
  const speed = exitVelocityOf(play)
  if (speed != null && speed >= rule.hardHitMph) return { kind, hard: true }
  if (kind == null) return { kind, hard: null }
  if (trajectory.startsWith('bunt_')) return { kind, hard: false }
  if (kind === 'ground')
    return { kind, hard: reachedOutfield(hit, rule.fenceDistanceFt) }
  return { kind, hard: kind === 'line' }
}
