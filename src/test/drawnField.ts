import {
  advancePlayer,
  type FieldPlayer,
  type GroundPoint
} from '../app/field/fieldModel'
import { fieldPlayersFor } from '../app/scoring/fieldAdapter'
import { scoringReducer } from '../app/scoring/scoringMachine'
import { scoringFieldPlayers } from '../app/scoring/scoringMotion'
import type {
  FielderRef,
  ScoringEvent,
  ScoringState
} from '../app/scoring/scoringTypes'

type Unstamped<T> = T extends unknown ? Omit<T, 'generation'> : never

/** How far apart two points are on the ground, in field metres. */
export const apart = (a: GroundPoint, b: GroundPoint): number =>
  Math.hypot(a.x - b.x, a.z - b.z)
/** Nearer than this, a fielder stands on the point. */
const THERE = 0.05

/**
 * A game scored with its field drawn after every step, each drawing made from
 * the one before it, as the screen makes them. Nobody walks by himself: a test
 * says when the fielders do.
 */
export class DrawnField {
  players: FieldPlayer[]
  /** Each fielder's own place, before anything happened. */
  readonly places: Map<number, GroundPoint>
  /** The fielders the last step drew somewhere other than where they were. */
  jumped: number[] = []

  constructor(public state: ScoringState) {
    this.places = new Map(
      fieldPlayersFor(state.session).flatMap(player =>
        player.team === 'defense' && player.playerId != null
          ? [[player.playerId, { ...player.position }] as const]
          : []
      )
    )
    this.players = scoringFieldPlayers(state)
  }

  get defenders(): FieldPlayer[] {
    return this.players.filter(player => player.team === 'defense')
  }

  fielder(id: number): FieldPlayer {
    return this.defenders.find(player => player.playerId === id)!
  }

  /** Draws the field again, as it stands after `state`. */
  redraw(state = this.state): this {
    const before = this.players
    this.state = state
    this.players = scoringFieldPlayers(state, before)
    this.jumped = this.defenders.flatMap(player => {
      const old = before.find(item => item.id === player.id)
      return player.playerId == null ||
        old == null ||
        apart(old.position, player.position) < THERE
        ? []
        : [player.playerId]
    })
    return this
  }

  send(event: ScoringEvent | Unstamped<ScoringEvent>): this {
    const stamped = { generation: this.state.generation, ...event }
    return this.redraw(scoringReducer(this.state, stamped))
  }

  /** The fielders not at their own places, whether they run there or not. */
  away(): number[] {
    return this.defenders
      .filter(
        player =>
          player.playerId != null &&
          apart(player.position, this.places.get(player.playerId)!) >= THERE
      )
      .map(player => player.playerId!)
      .sort((a, b) => a - b)
  }

  /** Whether `id` is out of his place and on the way back to it. */
  runsHome(id: number): boolean {
    return (
      this.away().includes(id) &&
      apart(this.fielder(id).target, this.places.get(id)!) < THERE
    )
  }

  /** The fielders run on for `frames` steps of 50 ms. */
  walk(frames = 3): this {
    for (const player of this.defenders)
      for (let count = 0; count < frames; count++) advancePlayer(player, 0.05)
    return this
  }

  arrive(): this {
    return this.walk(400)
  }

  /** Plays the picture shown to its end, leaving its fielders where it does. */
  picture(): this {
    const shown = this.state.presentation!
    const leave = (id: unknown, point: GroundPoint): void => {
      const player = this.defenders.find(item => item.playerId === id)
      if (player == null) return
      player.position = { x: point.x, z: point.z }
      player.target = { ...player.position }
    }
    if (shown.kind === 'hit' && shown.stage === 'swing')
      this.send({ type: 'PRESENTATION_CONTACT', id: shown.id })
    if (shown.kind === 'throw') leave(shown.receiver, shown.to)
    if (shown.kind === 'hit' && shown.fielderTarget != null)
      leave(shown.fielder, shown.fielderTarget)
    const { id, generation, stage } = this.state.presentation!
    return this.send({
      type: 'PRESENTATION_DONE',
      id,
      generation,
      stage
    })
  }

  /** The next picture or runner's run to its end; false when nothing plays. */
  next(): boolean {
    if (this.state.presentation != null) {
      this.picture()
      return true
    }
    const motion = this.state.motions.find(
      item => !item.complete && item.held !== true
    )
    if (motion == null) return false
    this.send({
      type: 'MOTION_DONE',
      id: motion.id,
      generation: motion.generation
    })
    return true
  }

  /** Plays everything on, `each` called after every drawing. */
  play(each: () => void = () => undefined): this {
    for (let count = 0; this.next(); count++) {
      if (count > 60) throw new Error('The field did not come to rest')
      each()
      this.walk()
    }
    return this
  }

  /**
   * A runner put out by taps: the base and reason, then the ball through
   * `route`, whose last fielder makes the out. One fielder makes it alone.
   */
  tapOut(
    runner: number,
    to: number,
    reason: string,
    route: Array<{ id: FielderRef; point: GroundPoint }>,
    each?: () => void
  ): this {
    this.send({ type: 'RUNNER_DROP', id: runner, to, decision: 'out' })
    this.send({ type: 'RUNNER_REASON', reason })
    const [thrower, ...receivers] = route
    this.send({ type: 'THROWER', ...thrower })
    each?.()
    for (const receiver of receivers) {
      this.send({ type: 'DEFENDER', ...receiver })
      each?.()
      if (this.state.presentation != null) this.picture()
    }
    this.send({ type: 'DEFENDER' })
    each?.()
    if (this.state.presentation != null) this.picture()
    return this
  }
}
