import type { AthletePose } from './athletePose'
import { SCORING_SPEED } from './scoringSpeed'

/** Ground coordinates are metres: home is (0, 0), centre field is negative z. */
export interface GroundPoint {
  x: number
  z: number
}
export interface FieldPlayer {
  /** An unassigned defensive slot, drawn as a square rather than an athlete. */
  emptyPosition?: boolean
  slowApproach?: boolean
  uniformSide?: 'away' | 'home'
  hasBall?: boolean
  receivingBall?: boolean
  pose?: {
    athleteHeading?: number
    athlete?: AthletePose
    windup: number
    swing: number
    catch: number
    throwSide: 'R' | 'L'
    run?: number
  }
  suppressed?: boolean
  labelOrder?: number
  motion?: {
    id: string
    generation: number
    waypoints: GroundPoint[]
    index: number
    reported: boolean
    /** An answer's or an Undo's (`MotionCommand.purpose`): pictures wait for it. */
    answer?: boolean
  }
  /**
   * In a throw's picture, the id of the motion this runner is still on. He
   * runs it through the picture, which has no motions of its own, and the
   * field takes it up from where the picture left him.
   */
  motionId?: string
  id: string
  label: string
  name: string
  displayName: string
  jersey: string
  playerId?: number
  /**
   * A nameless stand-in playing an empty position for one play: the
   * position he plays, in place of a player id.
   */
  standIn?: string
  batSide?: 'R' | 'L'
  team: 'defense' | 'runner'
  position: GroundPoint
  target: GroundPoint
  heading: number
  /** How a fielder on the way to his place stands there (`drawnAs`). */
  facing?: number
  speed: number
  stride: number
  dragging?: boolean
  /** The field has drawn him: `Player` moves this very object. */
  drawn?: boolean
  /** Taken from where he was drawn, to go on from there (`takeUp`). */
  goesOn?: boolean
  batting?: boolean
  droppedBat?: { x: number; z: number; heading: number }
  runnerBase?: number
}
/**
 * Whom a drawn player is to the game: his player id, or a stand-in's
 * position. A fielder named either way is found by comparing with this.
 */
export function fielderKey(player: {
  playerId?: number
  standIn?: string
}): number | string | undefined {
  return player.playerId ?? player.standIn
}
export type CameraView = 'home' | 'overhead' | 'infield' | 'scoreboard'
export const BASE = 27.432 / Math.sqrt(2)
export const BASES: GroundPoint[] = [
  { x: 0, z: 0 },
  { x: BASE, z: -BASE },
  { x: 0, z: -2 * BASE },
  { x: -BASE, z: -BASE }
]
/**
 * How near a base a defender must be dropped to have tagged it, in field
 * metres. The bases are 27.4 m apart, so no point is this near two of them.
 */
export const TAG_RADIUS = 6
/** Which of `bases` (1–3) `point` is within `TAG_RADIUS` of, if any. */
export function tagBaseAt(
  point: GroundPoint,
  bases: readonly number[]
): number | undefined {
  return bases.find(
    base =>
      Math.hypot(point.x - BASES[base].x, point.z - BASES[base].z) <= TAG_RADIUS
  )
}
/** Drawn fielder scale. Kept equal to PLAYER_SCALE in playerPresentation. */
const DRAWN_FIELDER_SCALE = 3.2 * 1.15
/** Shoulder-joint span of a drawn fielder, in field metres. */
const SHOULDER_LENGTH = 1.12 * DRAWN_FIELDER_SCALE
/** Outer edge of the skinned infield, where dirt meets outfield grass. */
export const DIRT_EDGE = 47.5
/** One shoulder closer to second, then straight back onto the dirt edge. */
function middleInfield(side: 1 | -1): [number, number] {
  const fromX = side * 15
  const fromZ = -41
  const bag = BASES[2]
  const dx = bag.x - fromX
  const dz = bag.z - fromZ
  const length = Math.hypot(dx, dz)
  const x = fromX + (dx / length) * SHOULDER_LENGTH
  return [x, -Math.sqrt(DIRT_EDGE * DIRT_EDGE - x * x)]
}
/** Where a catcher crouches behind the plate. */
export const CATCHER_SPOT: GroundPoint = { x: 0, z: 4 }

/**
 * Where the catcher is, or would crouch with nobody behind the plate (an
 * imported game whose catcher no play names): the replay's card hangs there.
 */
export function catcherSpot(
  players: ReadonlyArray<Pick<FieldPlayer, 'team' | 'label' | 'position'>>
): GroundPoint {
  return (
    players.find(player => player.team === 'defense' && player.label === 'C')
      ?.position ?? CATCHER_SPOT
  )
}

/** One template row: who stands where, and on which side. */
type PlayerTemplate = [
  id: string,
  name: string,
  displayName: string,
  jersey: number,
  x: number,
  z: number,
  team: 'defense' | 'runner',
  runnerBase?: number
]

/**
 * Where the corner outfielders are drawn, with nine and with ten. On the
 * scoring screen that is one player's shoulder width nearer the middle, and
 * half his height farther up, than where they play (`CORNERS_PLAY`).
 */
const CORNERS = { LF: [-39.6, -77.8], RF: [39.6, -77.8] } as const

/**
 * Where a play has the corner outfielders: what it stores of a ball one took
 * where he plays, and who is nearest a ball, go by these and not by where
 * they are drawn.
 */
const CORNERS_PLAY: Readonly<Record<string, GroundPoint>> = {
  LF: { x: -44, z: -69 },
  RF: { x: 44, z: -69 }
}

/** Where a play has this fielder: where he stands, but for a corner outfielder in his place. */
export function playsFrom(
  player: Pick<FieldPlayer, 'label' | 'position'>
): GroundPoint {
  const { label, position } = player
  const drawn = label === 'LF' || label === 'RF' ? CORNERS[label] : undefined
  return {
    ...(drawn?.[0] === position.x && drawn[1] === position.z
      ? CORNERS_PLAY[label]
      : position)
  }
}

/** The outfield of a game that fields nine, and of one that fields ten. */
const OUTFIELD = {
  9: { ...CORNERS, CF: [0, -88] },
  10: { ...CORNERS, CF: [16, -86] }
} as const

/**
 * Every fielder and runner a field can draw. A ten-fielder game has its short
 * fielder in left center, as deep as center, who moves over for him; he comes
 * after the runners so they keep their ids and order. Callers look templates
 * up by id.
 */
export function createPlayers(fielders: 9 | 10 = 9): FieldPlayer[] {
  const { LF, CF, RF } = OUTFIELD[fielders]
  const [secondX, secondZ] = middleInfield(1)
  const [shortX, shortZ] = middleInfield(-1)
  const templates: PlayerTemplate[] = [
    ['P', 'Pitcher', 'James W.', 18, 0, -18.44, 'defense'],
    ['C', 'Catcher', 'Noah C.', 2, CATCHER_SPOT.x, CATCHER_SPOT.z, 'defense'],
    ['1B', 'First baseman', 'Liam B.', 24, 24.17, -40.91, 'defense'],
    ['2B', 'Second baseman', 'Ethan K.', 7, secondX, secondZ, 'defense'],
    ['SS', 'Shortstop', 'Mason L.', 12, shortX, shortZ, 'defense'],
    ['3B', 'Third baseman', 'Lucas M.', 5, -24.72, -40.12, 'defense'],
    ['LF', 'Left fielder', 'Owen R.', 21, ...LF, 'defense'],
    ['CF', 'Center fielder', 'Logan D.', 9, ...CF, 'defense'],
    ['RF', 'Right fielder', 'Jack S.', 33, ...RF, 'defense'],
    ['R1', 'Runner on first', 'Alex R.', 14, BASE - 2, -BASE - 2, 'runner', 1],
    ['R2', 'Runner on second', 'Leo T.', 6, -2, -2 * BASE + 2, 'runner', 2],
    ['R3', 'Runner on third', 'Max P.', 27, -BASE + 2, -BASE + 2, 'runner', 3]
  ]
  if (fielders === 10)
    templates.push(['SF', 'Short fielder', 'Ryan H.', 11, -16, -86, 'defense'])
  return templates.map(
    ([id, name, displayName, jersey, x, z, team, runnerBase]) => ({
      id,
      label: id,
      name,
      displayName,
      jersey: String(jersey),
      team,
      position: { x, z },
      target: { x, z },
      heading: id === 'C' ? Math.PI : 0,
      speed: 0,
      runnerBase,
      stride: 0
    })
  )
}
/** Keep free positioning on the playable surface, including a little foul territory. */
export function clampToField(point: GroundPoint): GroundPoint {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.z))
    return { x: 0, z: 0 }
  const z = Math.max(-108, Math.min(7, point.z))
  const limit = Math.min(80, Math.max(10, -z + 9))
  const x = Math.max(-limit, Math.min(limit, point.x))
  const radius = Math.hypot(x, z)
  return radius > 110
    ? { x: (x * 110) / radius, z: (z * 110) / radius }
    : { x, z }
}
export function setDestination(player: FieldPlayer, point: GroundPoint): void {
  player.target = clampToField(point)
}
export const OUT_APPROACH_SPEED = 1.4 * 17 * SCORING_SPEED
export function locomotionSpeed(
  distance: number,
  offense: boolean,
  slow = false
): number {
  return (
    1.4 *
    Math.min(17, 4 + distance * 1.1) *
    (offense && !slow ? 2 : 1) *
    SCORING_SPEED
  )
}
/**
 * `player` where `old` was last drawn, facing and striding as he was. A
 * fielder turns back to the way he stands as he reaches his place.
 */
export function drawnAs(player: FieldPlayer, old: FieldPlayer): FieldPlayer {
  return {
    ...player,
    ...(player.team === 'defense'
      ? { facing: player.facing ?? player.heading }
      : {}),
    position: { ...old.position },
    heading: old.heading,
    speed: old.speed,
    stride: old.stride,
    ...(old.drawn === true || old.goesOn === true ? { goesOn: true } : {})
  }
}

/**
 * The field starts to draw `player` in place of `last`. `last` ran on for as
 * long as the new picture took to reach the field, so whoever goes on from
 * where he was drawn starts from where `last` is by now.
 */
export function takeUp(player: FieldPlayer, last?: FieldPlayer): void {
  player.drawn = true
  const goesOn = player.goesOn === true
  delete player.goesOn
  if (!goesOn || last == null || last === player || last.id !== player.id)
    return
  player.position = { ...last.position }
  player.heading = last.heading
  player.speed = last.speed
  player.stride = last.stride
  if (player.motion != null && player.motion === last.motion)
    player.target = { ...last.target }
}

const MAX_STEP_SECONDS = 0.05

/** How near his target a player counts as there. */
const ARRIVED = 0.035

/** How far from his place, in metres, a fielder turns to stand there. */
const TURNS_TO_STAND = 4

/**
 * Whether a player is still running to his place on his own: a runner an
 * answer or an Undo sent, or a fielder going back after a double play.
 */
export function onHisWay(player: FieldPlayer): boolean {
  if (player.dragging === true) return false
  if (player.team === 'runner')
    return player.motion?.answer === true && !player.motion.reported
  return (
    Math.hypot(
      player.target.x - player.position.x,
      player.target.z - player.position.z
    ) >= ARRIVED
  )
}

/**
 * One locomotion step of at most MAX_STEP_SECONDS. A longer elapsed time,
 * such as the first frame after idle, is capped.
 */
export function advancePlayer(player: FieldPlayer, elapsed: number): void {
  if (player.dragging === true) {
    player.speed = 0
    return
  }
  const dt = Math.max(0, Math.min(elapsed, MAX_STEP_SECONDS))
  const dx = player.target.x - player.position.x
  const dz = player.target.z - player.position.z
  const distance = Math.hypot(dx, dz)
  if (distance < ARRIVED) {
    player.position = { ...player.target }
    player.speed = 0
    if (player.facing != null) {
      player.heading = player.facing
      delete player.facing
    }
    if (player.team === 'runner') {
      const base = BASES.findIndex(
        b => Math.hypot(b.x - player.position.x, b.z - player.position.z) < 0.1
      )
      if (base >= 0) player.runnerBase = base
    }
    return
  }
  const desired =
    player.facing != null && distance < TURNS_TO_STAND
      ? player.facing
      : Math.atan2(dx, dz)
  const turn = Math.atan2(
    Math.sin(desired - player.heading),
    Math.cos(desired - player.heading)
  )
  player.heading += turn * (1 - Math.exp(-16 * dt))
  const speed = locomotionSpeed(
    distance,
    player.team === 'runner',
    player.slowApproach === true
  )
  const step = Math.min(distance, speed * dt)
  player.position.x += (dx / distance) * step
  player.position.z += (dz / distance) * step
  player.speed = dt > 0 ? step / dt : 0
  player.stride += step * 1.85
}

/** The unfinished command this player's own locomotion advances, if any. */
export function advancingMotion(
  player: FieldPlayer
): FieldPlayer['motion'] | undefined {
  const motion = player.motion
  return player.pose?.run == null &&
    player.dragging !== true &&
    motion != null &&
    !motion.reported
    ? motion
    : undefined
}

/** Move along this command's waypoints. Report its final arrival once. */
export function advancePlayerFrame(
  player: FieldPlayer,
  elapsed: number,
  continuingMotion: boolean
): boolean {
  if (player.pose?.run != null) return false
  const motion = advancingMotion(player)
  if (motion == null) {
    advancePlayer(player, Number.isFinite(elapsed) ? elapsed : 0)
    return false
  }
  // A presentation may have set the render target to its last pose. The
  // command still owns its original waypoint when locomotion resumes.
  player.target = { ...motion.waypoints[motion.index] }
  // The ordinary first step excludes idle time. Subsequent active frames
  // can span several steps; bound the work even for an abnormally long gap.
  let remaining = Number.isFinite(elapsed)
    ? Math.max(0, Math.min(elapsed, continuingMotion ? 10 : MAX_STEP_SECONDS))
    : 0
  do {
    const step = Math.min(remaining, MAX_STEP_SECONDS)
    advancePlayer(player, step)
    if (
      Math.hypot(
        player.position.x - player.target.x,
        player.position.z - player.target.z
      ) < 0.04
    ) {
      if (motion.index + 1 >= motion.waypoints.length) {
        motion.reported = true
        return true
      }
      motion.index++
      player.target = { ...motion.waypoints[motion.index] }
    }
    remaining -= step
  } while (remaining > 0)
  return false
}

export function nextBase(player: FieldPlayer): GroundPoint {
  if (player.runnerBase != null)
    return { ...BASES[(player.runnerBase + 1) % BASES.length] }
  let nearest = 0
  let distance = Infinity
  BASES.forEach((base, index) => {
    const d = Math.hypot(base.x - player.target.x, base.z - player.target.z)
    if (d < distance) {
      distance = d
      nearest = index
    }
  })
  return { ...BASES[(nearest + 1) % BASES.length] }
}
