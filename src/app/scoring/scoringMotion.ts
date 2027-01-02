import {
  type GamePlay,
  hopFielder,
  isPosition
} from '../../common/scoring/state'
import type { Transition } from '../../common/scoring/transitions'
import {
  BASES,
  clampToField,
  drawnAs,
  fielderKey,
  type FieldPlayer,
  type GroundPoint,
  onHisWay
} from '../field/fieldModel'
import { shortPlayerNames } from './currentSetup'
import { fieldPlayersFor, withStandIns } from './fieldAdapter'
import { chainRunners } from './runnerChain'
import { copyState } from './scoringMachine'
import type { PresentationSequence } from './scoringPresentation'
import { battingSide } from './scoringSelectors'
import type {
  MotionCommand,
  PendingPlay,
  ScoringSnapshot,
  ScoringState
} from './scoringTypes'

/**
 * How the screen moves runners: the paths they take, where they wait to hear
 * whether they were safe at home, and the walk to the dugout. The game has
 * already happened by the time any of this runs; it only shows it.
 */

/** Where the runners headed home wait their turn, lead runner nearest. */
export function homeQueuePoint(index: number): GroundPoint {
  const distance = 1.2 + index * 0.61
  return { x: -distance / Math.SQRT2, z: -distance / Math.SQRT2 }
}
/** Where a chain's runner stands until he is answered: his base, or the plate. */
export function chainPlace(to: number): GroundPoint {
  return { ...BASES[to % 4] }
}
/**
 * Where the runner `index` places back in the line for home waits. A ground
 * double play from the menu sends home one runner, who waits on the plate,
 * where his Safe, Out and Back come up.
 */
function homeWait(pending: PendingPlay | null, index: number): GroundPoint {
  const kind = pending?.doublePlay?.kind
  return kind == null || kind === 'caught'
    ? homeQueuePoint(index)
    : chainPlace(4)
}
export function basePath(from: number, to: number): GroundPoint[] {
  const points = [{ ...BASES[from % 4] }]
  for (let base = from + 1; base <= Math.min(4, to); base++)
    points.push({ ...BASES[base % 4] })
  if (to < from)
    for (let base = from - 1; base >= to; base--)
      points.push({ ...BASES[base % 4] })
  return points
}
type Moving = Pick<
  ScoringSnapshot,
  'motions' | 'generation' | 'session' | 'pendingPlay' | 'runnerAction'
>
function pointKey(point: GroundPoint | undefined): string {
  return point == null ? '' : `${point.x},${point.z}`
}
export function enqueue(
  state: Moving,
  id: number,
  waypoints: GroundPoint[],
  purpose?: 'answer'
): void {
  state.motions = state.motions.filter(motion => motion.playerId !== id)
  state.motions.push({
    // An answer is stored before it is applied, so its sequence is not new:
    // where it goes tells it from the run it turns round.
    id: `${state.generation}:${state.session.meta.sequence}:${id}:${state.motions.length}${purpose == null ? '' : `:${purpose}:${pointKey(waypoints.at(-1))}`}`,
    ...(purpose == null ? {} : { purpose }),
    generation: state.generation,
    playerId: id,
    waypoints: copyState(waypoints),
    complete: waypoints.length < 2
  })
}
export function approachFirst(
  state: Moving,
  id: number,
  start: GroundPoint,
  end: GroundPoint
): void {
  enqueue(state, id, [start, end])
  const motion = state.motions.find(m => m.playerId === id)
  if (motion != null) motion.purpose = 'approachFirst'
}
/** How far to its side of the plate each dugout is. */
const DUGOUT_X = 32
export function dugoutPoint(state: Moving): GroundPoint {
  const home = battingSide(state.session) === 'home'
  return { x: home ? DUGOUT_X : -DUGOUT_X, z: 6 }
}
function dugout(state: Moving, id: number, origin: GroundPoint): void {
  enqueue(state, id, [origin, dugoutPoint(state)])
}
function endsInDugout(state: Moving, id: number, side: GroundPoint): boolean {
  const last = state.motions.find(m => m.playerId === id)?.waypoints.at(-1)
  return last?.x === side.x && last.z === side.z
}

/**
 * The motions for what an action did. `before` is the game as it stood before
 * the action, whose home queue and batter say where each runner starts from;
 * `batSide` is the side the batter stood on.
 */
export function sequencesFor(
  state: Moving,
  transitions: readonly Transition[],
  before: {
    homeQueue: readonly number[]
    batSide: 'L' | 'R'
    battingSide: 'away' | 'home'
  }
): void {
  const side = {
    x: before.battingSide === 'home' ? DUGOUT_X : -DUGOUT_X,
    z: 6
  }
  const waits = (index: number): GroundPoint =>
    homeWait(state.pendingPlay, index)
  let queue = [...before.homeQueue]
  const after = state.session.homeQueue
  for (const transition of transitions) {
    if (transition.type === 'runnerMoved') {
      const path = basePath(transition.from, transition.to)
      if (transition.from === 0)
        path[0] = { x: before.batSide === 'L' ? 4 : -4, z: 0 }
      if (transition.pendingHome) {
        queue = [...after]
        path[path.length - 1] = waits(
          Math.max(0, after.indexOf(transition.runner))
        )
      }
      if (transition.automaticHome) {
        if (after.length > 0)
          path[path.length - 1] = homeQueuePoint(after.length)
        else path.push(side)
      }
      enqueue(state, transition.runner, path)
    } else if (transition.type === 'runnerReturned') {
      const index = queue.indexOf(transition.runner)
      enqueue(state, transition.runner, [
        transition.from === 4
          ? waits(Math.max(0, index))
          : BASES[transition.from],
        BASES[transition.to]
      ])
    } else if (transition.type === 'runScored') {
      const index = queue.indexOf(transition.runner)
      if (endsInDugout(state, transition.runner, side)) continue
      const origin =
        state.motions
          .find(m => m.playerId === transition.runner)
          ?.waypoints.at(-1) ?? waits(Math.max(0, index))
      enqueue(state, transition.runner, [origin, BASES[0], side])
      if (index >= 0) {
        queue.splice(index, 1)
        queue.forEach((id, i) => {
          enqueue(state, id, [homeQueuePoint(i + 1), homeQueuePoint(i)])
        })
      }
    } else if (transition.type === 'outRecorded') {
      const index = queue.indexOf(transition.runner)
      const action = state.runnerAction
      const origin =
        action?.playerId === transition.runner && action.runnerPoint != null
          ? action.runnerPoint
          : index >= 0
            ? waits(index)
            : transition.from === 0 && state.pendingPlay?.batterPoint != null
              ? state.pendingPlay.batterPoint
              : BASES[transition.from % 4]
      enqueue(state, transition.runner, [origin, side])
      if (index >= 0) {
        queue.splice(index, 1)
        if (transition.outs < 3)
          queue.forEach((id, i) => {
            enqueue(state, id, [homeQueuePoint(i + 1), homeQueuePoint(i)])
          })
      }
      if (transition.outs >= 3) {
        for (const [i, id] of queue.entries())
          dugout(state, id, homeQueuePoint(i))
        queue = []
      }
    }
  }
}
/**
 * Saved catches in the same chronological order used by the renderer, without
 * those of the records before `from`.
 */
export function scoringDefensiveRoute(
  session: ScoringState['session'],
  from = 0
): NonNullable<GamePlay['source']['teamstation']['fieldingRoute']> {
  const detail = session.liveData.plays.currentPlay?.source.teamstation
  const records = detail?.runnerActions ?? []
  const routeThrough = detail?.fieldingRouteRecordCount ?? records.length
  const routes = records.map(record =>
    // A failed pickoff returns to the positions before its presentation.
    record.reason === 'Safe from Pickoff' ? [] : (record.defensiveRoute ?? [])
  )
  // A fielder's choice said over two sentences stores the hops of the outs
  // before it at the front of its own route.
  const earlier = routes.slice(0, from).flat()
  const saved = detail?.fieldingRoute ?? []
  const repeated = earlier.every(
    (hop, index) =>
      saved[index] != null &&
      hopFielder(saved[index]) === hopFielder(hop) &&
      samePoint(saved[index].location, hop.location)
  )
  const fieldingRoute = repeated ? saved.slice(earlier.length) : saved
  const defensiveRoute = routes.flatMap((route, index) => [
    ...(index === routeThrough ? fieldingRoute : []),
    ...(index < from ? [] : route)
  ])
  if (routeThrough >= records.length) defensiveRoute.push(...fieldingRoute)
  return defensiveRoute
}
/** The next picture of a reel: what the screen shows once nothing holds it. */
export function nextPicture(
  reel: ScoringSnapshot['reel']
): PresentationSequence | undefined {
  return reel?.find(beat => beat.presentation != null)?.presentation
}
/**
 * Whether `player`, last drawn as `old`, runs to his place from there. After
 * a change of sides the other team's fielder is at his place at once.
 */
function runsHome(
  state: Pick<ScoringState, 'fieldersReturn'>,
  player: FieldPlayer,
  old: FieldPlayer
): boolean {
  return state.fieldersReturn === true && old.uniformSide === player.uniformSide
}
/** `state` with every runner an answer or an Undo is moving already there. */
export function answersDone<T extends Pick<ScoringSnapshot, 'motions'>>(
  state: T
): T {
  return {
    ...state,
    motions: state.motions.map(motion =>
      motion.purpose === 'answer' ? { ...motion, complete: true } : motion
    )
  }
}

/** Whether a step waits for this motion: it is unfinished, and in the game. */
export function awaited(motion: MotionCommand): boolean {
  return !motion.complete && motion.leaving !== true
}

/** A runner as the field first draws him: on the plate, going nowhere. */
function runnerPlayer(
  session: ScoringState['session'],
  id: number,
  name: string
): FieldPlayer {
  const person = session.gameData.players[id]
  return {
    id: `offense-${id}`,
    playerId: id,
    label: 'Runner',
    name,
    displayName: name,
    jersey: person.jersey,
    uniformSide:
      person.teamId === session.gameData.teams.home.id ? 'home' : 'away',
    team: 'runner',
    position: { ...BASES[0] },
    target: { ...BASES[0] },
    speed: 0,
    heading: 0,
    stride: 0
  }
}

/** The motion a runner was last drawn on, a throw's picture included. */
function drawnMotion(player: FieldPlayer): string | undefined {
  return player.motion?.id ?? player.motionId
}

/**
 * `player` on the way his motion takes him: on from where `previous` drew him
 * on it, and otherwise from its first point. One an answer or an Undo sends,
 * or whose play starts while he is still on such a run, starts from where he
 * was drawn, wherever that is.
 */
function onMotion(
  player: FieldPlayer,
  command: MotionCommand,
  previous: readonly FieldPlayer[]
): FieldPlayer {
  const old = previous.find(item => item.id === player.id)
  const moving = { ...player, batting: false }
  if (
    old?.motion?.id === command.id &&
    old.motion.generation === command.generation
  )
    return {
      ...drawnAs(moving, old),
      target: { ...old.target },
      motion: old.motion
    }
  const [start, next] = command.waypoints
  const answer = command.purpose === 'answer'
  return {
    ...(old != null &&
    (answer || onHisWay(old) || drawnMotion(old) === command.id)
      ? drawnAs(moving, old)
      : { ...moving, position: { ...start } }),
    target: { ...next },
    motion: {
      id: command.id,
      generation: command.generation,
      waypoints: command.waypoints.map(point => ({ ...point })),
      index: 1,
      reported: false,
      ...(answer ? { answer } : {})
    }
  }
}

/**
 * The players of a pitch, a throw, or a hit until contact. A fielder still
 * running back after a double play, or after an out between pitches, goes on to
 * his place in the picture from where he was drawn; before a pitch or a swing, so does a runner an Undo is
 * bringing back (`PlayAnimation` waits for them). Through any of them a runner
 * goes on with his answer's motion, off the field too, and one still walking
 * off from the throw before it goes on from where he was drawn. A dictated
 * picture waits for nobody: only its fielders with no part in it go on running.
 */
function picturePlayers(
  state: Pick<ScoringState, 'session' | 'motions' | 'fieldersReturn'>,
  picture: PresentationSequence,
  previous: readonly FieldPlayer[]
): FieldPlayer[] {
  const dictated = picture.dictated === true
  const players = picture.players.map((player): FieldPlayer => {
    const key = fielderKey(player)
    const drawn = {
      ...player,
      receivingBall: picture.kind === 'throw' && picture.receiver === key,
      position: { ...player.position },
      target: { ...player.target }
    }
    const old = previous.find(item => item.id === player.id)
    if (old == null) return drawn
    if (
      player.motionId != null &&
      player.motionId === drawnMotion(old) &&
      picture.kind === 'throw' &&
      picture.runner !== player.playerId
    )
      return drawnAs(drawn, old)
    if (player.team === 'runner') {
      if (picture.kind === 'throw' || dictated || !onHisWay(old)) return drawn
      const end = old.motion?.waypoints.at(-1) ?? old.target
      const on = { ...drawnAs(drawn, old), batting: false }
      if (samePoint(end, drawn.position))
        return { ...on, target: { ...old.target }, motion: old.motion }
      // An override not drawn yet sends him elsewhere than he was running.
      return {
        ...on,
        target: { ...drawn.position },
        motion: {
          ...old.motion!,
          waypoints: [{ ...old.position }, { ...drawn.position }],
          index: 1
        }
      }
    }
    if (
      dictated &&
      picture.kind === 'throw' &&
      (picture.thrower === key || picture.receiver === key)
    )
      return drawn
    return onHisWay(old) || (dictated && runsHome(state, player, old))
      ? drawnAs(drawn, old)
      : drawn
  })
  if (!dictated)
    for (const command of state.motions) {
      if (command.purpose !== 'answer' || command.complete) continue
      const index = players.findIndex(
        player =>
          player.team === 'runner' && player.playerId === command.playerId
      )
      const player =
        players[index] ??
        runnerPlayer(
          state.session,
          command.playerId,
          previous.find(old => old.playerId === command.playerId)?.name ?? ''
        )
      const moving = onMotion(player, command, previous)
      if (index < 0) players.push(moving)
      else players[index] = moving
    }
  return players
}

/**
 * The field as `state` has it. `previous` is what was drawn last: whoever is
 * on the way goes on from there. With `fieldersReturn`, or while one is still
 * on that run, a fielder is drawn where he was and runs to his place.
 *
 * The stored route of the fielders is drawn only while a play is open, and
 * only the open play's own: an out made on the bases before it, or with no
 * play open, leaves every fielder at his place. Between the pictures of a
 * dictated sentence the game is ahead of what was shown: before a pitch, a
 * ball in play or the throw of an out between pitches a fielder is at his place
 * too, or, when the throw of another such out was just shown, where that one
 * left him.
 */
export function scoringFieldPlayers(
  state: Pick<
    ScoringState,
    | 'presentation'
    | 'session'
    | 'phase'
    | 'pendingPlay'
    | 'motions'
    | 'fieldersReturn'
    | 'runnerAction'
    | 'runnerChain'
    | 'reel'
  >,
  previous: FieldPlayer[] = []
): FieldPlayer[] {
  if (
    state.presentation?.kind === 'pitch' ||
    state.presentation?.kind === 'throw' ||
    (state.presentation?.kind === 'hit' && state.presentation.stage === 'swing')
  )
    return picturePlayers(state, state.presentation, previous)
  const session = state.session
  const suppressed = [
    'locateFielder',
    'locateLanding',
    'trajectory',
    'chooseThrower',
    'chooseDefender'
  ].includes(state.phase)
  const pending = state.pendingPlay
  const movements = session.pending?.movements ?? []
  const open = pending != null || session.pending != null
  const records =
    session.liveData.plays.currentPlay?.source.teamstation.runnerActions ?? []
  // An open play draws its own outs, not the ones recorded before it began.
  const openedAt = session.pending?.originalRunnerRecordCount ?? records.length
  const defensiveRoute = open ? scoringDefensiveRoute(session, openedAt) : []
  // Between a sentence's pictures the game is ahead of what has been shown.
  const next = state.presentation == null ? nextPicture(state.reel) : undefined
  const between = next?.kind === 'throw' ? next.betweenPlays : undefined
  const holds = between === 'later'
  const unshown =
    between != null ||
    (next != null && (next.kind !== 'throw' || state.fieldersReturn === true))
  // A play that named an empty position draws its nameless stand-in there
  // until the play is over.
  const players = withStandIns(
    fieldPlayersFor(session),
    session,
    open
      ? [
          pending?.fielder,
          pending?.ballHolder,
          session.pending?.fielder,
          session.pending?.ballHolder,
          ...defensiveRoute.map(hopFielder),
          ...records.flatMap(action =>
            action.credits.map(credit => credit.player?.id ?? credit.position)
          ),
          ...(pending?.fieldersChoice?.route ?? []).map(hop => hop.id),
          ...(state.runnerAction?.defensiveRoute ?? []).map(hop => hop.id),
          state.runnerAction?.thrower,
          state.runnerAction?.defender,
          state.runnerAction?.error
        ].filter(isPosition)
      : []
  )
  const labels = shortPlayerNames(Object.values(session.gameData.players))
  const homeQueue = session.homeQueue
  const absent = movements
    .filter(move => move.decision === 'out' || move.to === 4)
    .map(move => move.playerId)
  for (let index = players.length - 1; index >= 0; index--)
    if (
      players[index].team === 'runner' &&
      absent.includes(players[index].playerId!)
    )
      players.splice(index, 1)
  const addRunner = (id: number): FieldPlayer => {
    const existing = players.find(
      player => player.playerId === id && player.team === 'runner'
    )
    if (existing != null) return existing
    const player = runnerPlayer(session, id, labels.get(id) ?? '')
    players.push(player)
    return player
  }
  homeQueue.forEach((id, index) => {
    const player = addRunner(id)
    player.position = homeWait(pending, index)
    player.target = { ...player.position }
    player.labelOrder = 100 - index
    player.runnerBase = 4
  })
  for (const move of movements)
    if (
      move.automaticHome === true &&
      move.resolved !== true &&
      move.homeReleased !== true &&
      !state.motions.some(m => m.playerId === move.playerId && !m.complete)
    ) {
      const player = addRunner(move.playerId)
      player.batting = false
      player.position = {
        ...(state.motions
          .find(m => m.playerId === move.playerId)
          ?.waypoints.at(-1) ?? homeQueuePoint(homeQueue.length))
      }
      player.target = { ...player.position }
      player.labelOrder = 100 - homeQueue.length
      player.runnerBase = 4
    }
  for (const command of state.motions) {
    // Waiting for his beat of a dictated sentence: where he starts, still.
    if (command.held === true && !command.complete) {
      const player = addRunner(command.playerId)
      player.batting = false
      player.position = { ...command.waypoints[0] }
      player.target = { ...command.waypoints[0] }
      player.motion = undefined
      continue
    }
    if (
      command.complete ||
      (state.presentation?.kind === 'hit' &&
        state.presentation.out &&
        command.playerId === state.presentation.batter)
    )
      continue
    const player = addRunner(command.playerId)
    player.slowApproach = command.purpose === 'approachFirst'
    Object.assign(player, onMotion(player, command, previous))
  }
  const savedChoiceBatter =
    session.pending?.outcome === "Fielder's Choice"
      ? movements.find(move => move.from === 0)
      : undefined
  if (
    pending?.fieldersChoice != null ||
    (state.runnerAction?.purpose === 'fieldersChoice' &&
      savedChoiceBatter?.decision === 'safe')
  ) {
    const batter = session.liveData.plays.currentPlay!.matchup.batter.id
    for (const move of [
      ...(pending?.fieldersChoice?.runners ?? []),
      ...(savedChoiceBatter?.decision === 'out'
        ? []
        : [{ playerId: batter, to: Math.max(1, savedChoiceBatter?.to ?? 1) }])
    ]) {
      const player = addRunner(move.playerId)
      player.batting = false
      player.runnerBase = move.to
      if (player.motion == null) {
        player.position = { ...BASES[move.to % 4] }
        player.target = { ...player.position }
      }
    }
  }
  // A pushed runner stands where the drag pushed him until he answers Back,
  // and so does the dragged runner once he has answered.
  if (state.runnerChain != null)
    for (const runner of [
      ...(state.runnerChain.dragged?.decision == null
        ? []
        : [state.runnerChain.dragged]),
      ...state.runnerChain.pushed
    ]) {
      const player = players.find(
        item => item.playerId === runner.playerId && item.team === 'runner'
      )
      if (player == null || player.motion != null) continue
      if (runner.decision === 'out') {
        players.splice(players.indexOf(player), 1)
        continue
      }
      const base = runner.decision === 'back' ? runner.from : runner.to
      player.runnerBase = base
      player.position = chainPlace(base)
      player.target = { ...player.position }
    }
  if (state.presentation?.kind === 'hit' && state.presentation.out) {
    const batter = addRunner(state.presentation.batter)
    batter.batting = false
  } else if (
    pending?.batterPoint != null &&
    state.phase === 'chooseDefender' &&
    state.runnerAction?.purpose === 'batterRetirement'
  ) {
    const batter = addRunner(
      session.liveData.plays.currentPlay!.matchup.batter.id
    )
    if (batter.motion == null) {
      batter.position = { ...pending.batterPoint }
      batter.target = { ...pending.batterPoint }
    }
    batter.batting = false
  }
  for (const player of players) {
    const place = player.position
    if (
      pending != null &&
      fielderKey(player) === pending.fielder &&
      pending.location != null &&
      pending.trajectoryAccepted &&
      state.presentation?.kind !== 'hit'
    ) {
      player.position =
        pending.homeRunKind === 'out-of-park'
          ? clampToField(pending.location)
          : { ...pending.location }
      player.target = { ...player.position }
    }
    if (pending != null && player.team === 'defense') {
      for (const action of records.slice(openedAt)) {
        const credit = action.credits.find(credit =>
          credit.player == null
            ? player.standIn === credit.position
            : credit.player.id === player.playerId
        )
        if (credit == null) continue
        const location =
          credit.credit === 'f_assist'
            ? action.throwerLocation
            : (action.defenderLocation ?? action.throwerLocation)
        if (location != null) {
          player.position = { ...location }
          player.target = { ...location }
        }
      }
    }
    if (
      fielderKey(player) === state.runnerAction?.thrower &&
      state.runnerAction?.throwerPoint != null
    ) {
      player.position = { ...state.runnerAction.throwerPoint }
      player.target = { ...player.position }
    }
    if (
      fielderKey(player) === state.runnerAction?.defender &&
      state.runnerAction?.defenderPoint != null
    ) {
      player.position = { ...state.runnerAction.defenderPoint }
      player.target = { ...player.position }
    }
    if (player.team === 'defense') {
      for (const hop of defensiveRoute)
        if (hopFielder(hop) === fielderKey(player)) {
          player.position = { ...hop.location }
          player.target = { ...hop.location }
        }
      for (const hop of [
        ...(pending?.fieldersChoice?.route ?? []),
        ...(state.runnerAction?.defensiveRoute ?? [])
      ])
        if (hop.id === fielderKey(player)) {
          player.position = { ...hop.point }
          player.target = { ...hop.point }
        }
      const holder =
        state.runnerAction?.defensiveRoute?.at(-1)?.id ??
        state.runnerAction?.thrower
      player.hasBall =
        state.phase === 'chooseDefender' &&
        state.presentation == null &&
        fielderKey(player) === holder
    }
    player.suppressed =
      state.presentation == null && suppressed && player.team === 'runner'
    const old =
      player.team === 'defense'
        ? previous.find(item => item.id === player.id)
        : undefined
    if (unshown && player.team === 'defense') {
      player.position = { ...(holds && old != null ? old.target : place) }
      player.target = { ...player.position }
    }
    if (
      old != null &&
      old.dragging !== true &&
      (runsHome(state, player, old) ||
        (onHisWay(old) && samePoint(old.target, player.position)))
    )
      Object.assign(player, drawnAs(player, old))
  }
  return players
}

function samePoint(a: GroundPoint, b: GroundPoint): boolean {
  return Math.hypot(a.x - b.x, a.z - b.z) < 0.035
}

/** Where each runner, and the batter, stands once everyone in `state` is there. */
function runnerPlaces(state: ScoringState): Map<number, GroundPoint> {
  const settled = {
    ...state,
    presentation: null,
    motions: state.motions.map(motion => ({ ...motion, complete: true }))
  }
  return new Map(
    scoringFieldPlayers(settled).flatMap(player =>
      player.team === 'runner' && player.playerId != null
        ? [[player.playerId, player.position] as const]
        : []
    )
  )
}

function onFirstUse<T>(make: () => T): () => T {
  let made: { value: T } | undefined
  return () => (made ??= { value: make() }).value
}

/**
 * Whoever an answer or an Undo is still moving in `next`, once a change from
 * `left` has closed the play or raised the generation: he goes on from where
 * he is drawn to the place the game now has for him, or off the field if it
 * has none, and then nothing waits for him. Every motion kept is of `next`'s
 * generation, so its end counts.
 */
export function keepAnswers(left: ScoringState, next: ScoringState): void {
  const going = next.motions.filter(
    motion => motion.purpose === 'answer' && !motion.complete
  )
  if (going.length > 0) {
    const places = runnerPlaces(next)
    for (const { playerId, waypoints } of going) {
      const end = waypoints[waypoints.length - 1]
      const leaving = Math.abs(end.x) === DUGOUT_X
      const to = places.get(playerId) ?? (leaving ? end : dugoutPoint(left))
      if (!samePoint(end, to))
        enqueue(next, playerId, [waypoints[0], to], 'answer')
      const motion = next.motions.find(item => item.playerId === playerId)!
      if (places.has(playerId)) delete motion.leaving
      else motion.leaving = true
    }
  }
  for (const motion of next.motions) motion.generation = next.generation
}

/**
 * `restored` was recorded while a runner was still on an answer's motion. He
 * is there now if `left`, the state being left, has him there or is done with
 * him, and otherwise goes on, so nobody runs twice. A play whose picture still
 * waits for him, or swings, took his motion without his having finished it.
 */
export function resumeAnswers(
  left: ScoringState,
  restored: ScoringState
): void {
  const picture = left.presentation
  if (
    picture != null &&
    picture.dictated !== true &&
    (picture.kind === 'pitch' ||
      (picture.kind === 'hit' && picture.stage === 'swing'))
  )
    return
  for (const motion of restored.motions)
    if (
      motion.purpose === 'answer' &&
      left.motions.find(item => item.id === motion.id)?.complete !== false
    )
      motion.complete = true
}

/**
 * An Undo from `left` back to `next`: whoever the undone step moved comes back
 * from where he is drawn, or from the dugout, instead of jumping.
 *
 * - A runner whose answer was taken back returns to the place he had reached.
 * - A double play taken back to its trajectory returns every runner, the
 *   batter and the fielders to their places before the relay.
 * - A closed double play reopened returns the fielders to their places in it.
 * - A runner still on such a run goes on to his place in `next`, if he is on
 *   the field there.
 */
export function returnPlayers(left: ScoringState, next: ScoringState): void {
  delete next.fieldersReturn
  resumeAnswers(left, next)
  // Each builds the field, and most Undos bring nobody back.
  const were = onFirstUse(() => runnerPlaces(left))
  const places = onFirstUse(() => runnerPlaces(next))
  const unfinished = (state: ScoringState, id: number): boolean =>
    state.motions.some(motion => motion.playerId === id && !motion.complete)
  // A picture draws the runner it moves somewhere of its own.
  const pictured =
    left.presentation?.kind === 'throw'
      ? left.presentation.runner
      : left.presentation?.kind === 'hit'
        ? left.presentation.batter
        : undefined
  const comeBack = (id: number): void => {
    if (unfinished(next, id)) return
    const to = places().get(id)
    if (to == null) return
    const from = were().get(id) ?? dugoutPoint(next)
    if (samePoint(from, to) && id !== pictured && !unfinished(left, id)) return
    enqueue(next, id, [from, to], 'answer')
  }
  if (next.runnerChain != null)
    for (const runner of chainRunners(next.runnerChain))
      if (runner.decision == null) comeBack(runner.playerId)
  if (next.pendingPlay?.doublePlay != null) {
    const played = next.pendingPlay.trajectoryAccepted
    if (
      next.phase === 'trajectory' &&
      left.pendingPlay?.trajectoryAccepted !== false
    ) {
      for (const id of places().keys()) comeBack(id)
      next.fieldersReturn = true
    } else if (played && left.pendingPlay == null) next.fieldersReturn = true
  }
  for (const motion of left.motions)
    if (motion.purpose === 'answer' && !motion.complete)
      comeBack(motion.playerId)
}
