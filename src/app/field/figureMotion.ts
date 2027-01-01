import {
  easeOutCubic,
  ENTER_MS,
  EXIT_MS,
  FRAME_CAP_MS,
  MOVE_MS,
  REDUCED_MS
} from '../components/motionTokens'
import type { FieldPlayer, GroundPoint } from './fieldModel'
import {
  figureKeys,
  hasPlayerLabel,
  type NameplatePlacement
} from './playerPresentation'

/** One figure the field draws, under its key (`figureKeys`). */
export interface Figure {
  key: string
  player: FieldPlayer
  /** Off the field, and drawn only until it has faded out. */
  leaving: boolean
}

/** How a figure is drawn in this frame. */
export interface FigureLook {
  x: number
  z: number
  /** How much of him shows: 1 whole, 0 nothing. */
  shown: number
  /** How far he has turned translucent for a defensive choice, 0 to 1. */
  dimmed: number
}

export interface FigureStep {
  reducedMotion: boolean
  /** Whether a finger is placing this player, so he is drawn where it is. */
  follows: (id: string) => boolean
}

/** A change of place, in field metres, too small to be a jump. */
const STILL = 0.05

interface Fade {
  from: number
  to: number
  age: number
  ms: number
}
const settled = (value: number): Fade => ({
  from: value,
  to: value,
  age: 0,
  ms: 0
})
const running = (fade: Fade): boolean => fade.age < fade.ms
const valueOf = (fade: Fade): number =>
  running(fade)
    ? fade.from + (fade.to - fade.from) * easeOutCubic(fade.age / fade.ms)
    : fade.to
/** `fade` turned toward `to` from where it is; unchanged if it goes there. */
const toward = (fade: Fade, to: number, ms: number): Fade =>
  fade.to === to ? fade : { from: valueOf(fade), to, age: 0, ms }

/**
 * The way to a place the game put a figure in at once: a slide, whose `x` and
 * `z` are how far behind it starts, or under Reduce Motion a fade out where
 * he was (`x`, `z`) and in where he is.
 */
interface Travel {
  fades: boolean
  /** It began under the finger that is placing him (`leap`). */
  leapt: boolean
  x: number
  z: number
  age: number
}

interface FigureState {
  /** Where the game has him, as of the last frame. */
  at: GroundPoint
  travel?: Travel
  shown: Fade
  dimmed: Fade
  /** A presentation was placing him in the last frame. */
  driven: boolean
  /** The next change of place is a jump even while a finger places him. */
  leaps: boolean
}

interface Plate {
  key: string
  id: string
  face: string
  player: FieldPlayer
  point: GroundPoint
  fade: Fade
  leaving: boolean
}

/**
 * How the field's figures and name plates come, go and change places on
 * screen, apart from the game's own places for them.
 *
 * A player's `position` is where the game has him from the moment it changes:
 * a press, a drag and the end of a run read it, and nothing here writes it.
 * This only draws. Walking, a presentation and a finger move a player a step
 * at a time and he is drawn there; any other change of place is a jump, and
 * he is drawn travelling to it. Whoever leaves the field stays drawn, out of
 * reach, until he has faded.
 *
 * The scene draws on its own frame loop, so this counts its frames with the
 * app's motion times (`motionTokens`). A slow frame counts as a short one, so
 * it cannot skip a change.
 */
export class FigureMotion {
  private live: Figure[] = []
  private readonly leaving = new Map<string, Figure>()
  private readonly states = new Map<string, FigureState>()
  /** Those who have faded out: a frame may draw one before he is dropped. */
  private readonly gone = new Set<string>()
  private keyOf = new Map<string, string>()
  private plateList: Plate[] = []
  private plateCount = 0
  private started = false
  private reported = false
  private reducedMotion = false

  /** The figures to draw for `players`: theirs, then those still leaving. */
  figures(players: readonly FieldPlayer[]): Figure[] {
    const drawn = players.filter(player => player.emptyPosition !== true)
    const keys = figureKeys(drawn)
    const present = new Set(keys)
    for (const { key, player } of this.live)
      if (!present.has(key))
        this.leaving.set(key, {
          key,
          leaving: true,
          player: {
            ...player,
            position: { ...player.position },
            dragging: false,
            motion: undefined,
            droppedBat: undefined
          }
        })
    for (const key of keys) {
      this.leaving.delete(key)
      this.gone.delete(key)
    }
    this.live = drawn.map((player, index) => ({
      key: keys[index],
      player,
      leaving: false
    }))
    this.keyOf = new Map(this.live.map(({ key, player }) => [player.id, key]))
    return [...this.live, ...this.leaving.values()]
  }

  /**
   * One frame, before the players walk in it. Says whether a figure has
   * finished leaving, so `figures` has fewer to draw.
   */
  step(seconds: number, { reducedMotion, follows }: FigureStep): boolean {
    this.reducedMotion = reducedMotion
    const ms = Number.isFinite(seconds)
      ? Math.max(0, Math.min(seconds * 1000, FRAME_CAP_MS))
      : 0
    this.age(ms)
    let left = false
    for (const { key, player, leaving } of [
      ...this.live,
      ...this.leaving.values()
    ]) {
      let state = this.states.get(key)
      if (state == null) {
        state = {
          at: { ...player.position },
          shown: settled(this.started && !leaving ? 0 : 1),
          dimmed: settled(player.suppressed === true ? 1 : 0),
          driven: false,
          leaps: false
        }
        this.states.set(key, state)
      }
      state.shown = this.turned(state.shown, leaving ? 0 : 1)
      state.dimmed = this.turned(
        state.dimmed,
        player.suppressed === true ? 1 : 0
      )
      this.follow(state, player, follows(player.id))
      if (leaving && !running(state.shown)) {
        this.leaving.delete(key)
        this.gone.add(key)
        left = true
      }
    }
    if (this.states.size > this.live.length + this.leaving.size) {
      const kept = new Set(this.live.map(one => one.key))
      for (const key of this.states.keys())
        if (!kept.has(key) && !this.leaving.has(key)) this.states.delete(key)
    }
    this.started = true
    return left
  }

  /** The player's next change of place is a jump, though a finger makes it. */
  leap(id: string): void {
    const state = this.states.get(this.keyOf.get(id) ?? '')
    if (state != null) state.leaps = true
  }

  /** How the figure is drawn, with the player where he has just walked to. */
  look(key: string, player: FieldPlayer): FigureLook {
    const state = this.states.get(key)
    if (state == null)
      return {
        ...player.position,
        shown: this.gone.has(key) ? 0 : 1,
        dimmed: 0
      }
    state.at = { ...player.position }
    return {
      ...placeOf(state),
      shown: valueOf(state.shown) * strengthOf(state.travel),
      dimmed: valueOf(state.dimmed)
    }
  }

  /**
   * The name plates to draw for `players`, each projected at the place its
   * player is drawn. A plate that says something else, or hangs another way,
   * is another plate: the old one fades out as the new one fades in.
   */
  plates(
    players: readonly FieldPlayer[],
    project: (player: FieldPlayer) => NameplatePlacement
  ): NameplatePlacement[] {
    const placed: Array<{ plate: Plate; placement: NameplatePlacement }> = []
    const now = new Set<Plate>()
    for (const player of players) {
      if (player.suppressed === true || !hasPlayerLabel(player)) continue
      const point = this.pointOf(player)
      const placement = project({ ...player, position: point })
      const face = faceOf(placement)
      const { id } = player
      let plate = this.plateList.find(one => one.id === id && one.face === face)
      if (plate == null) {
        const taken = this.plateList.some(one => one.key === id)
        plate = {
          key: taken ? `${id}~${++this.plateCount}` : id,
          id,
          face,
          player,
          point,
          fade: settled(this.reported ? 0 : 1),
          leaving: false
        }
        this.plateList.push(plate)
      }
      // As he is now: the plate keeps saying it as it leaves.
      plate.player = { ...player }
      plate.point = point
      plate.leaving = false
      plate.fade = this.turned(plate.fade, 1)
      now.add(plate)
      placed.push({ plate, placement })
    }
    this.reported = true
    for (const plate of this.plateList) {
      if (now.has(plate)) continue
      // It stays with its player while he is on the field.
      const player = players.find(one => one.id === plate.id)
      if (player != null) plate.point = this.pointOf(player)
      plate.leaving = true
      plate.fade = this.turned(plate.fade, 0)
      placed.push({
        plate,
        placement: project({ ...plate.player, position: plate.point })
      })
    }
    return placed.map(({ plate, placement }) => {
      const opacity =
        valueOf(plate.fade) *
        strengthOf(this.states.get(this.keyOf.get(plate.id) ?? '')?.travel)
      return {
        ...placement,
        ...(plate.key === plate.id ? {} : { key: plate.key }),
        ...(opacity === 1 ? {} : { opacity }),
        ...(plate.leaving ? { leaving: true } : {})
      }
    })
  }

  /** Whether a change is still running, so another frame is needed. */
  active(): boolean {
    for (const { shown, dimmed, travel } of this.states.values())
      if (running(shown) || running(dimmed) || travel != null) return true
    return this.plateList.some(plate => plate.leaving || running(plate.fade))
  }

  private age(ms: number): void {
    for (const state of this.states.values()) {
      state.shown.age += ms
      state.dimmed.age += ms
      const { travel } = state
      if (travel == null) continue
      travel.age += ms
      if (travel.age >= (travel.fades ? REDUCED_MS : MOVE_MS))
        state.travel = undefined
    }
    for (const plate of this.plateList) plate.fade.age += ms
    this.plateList = this.plateList.filter(
      plate => !plate.leaving || running(plate.fade)
    )
  }

  private turned(fade: Fade, to: number): Fade {
    const ms = this.reducedMotion ? REDUCED_MS : to === 1 ? ENTER_MS : EXIT_MS
    return toward(fade, to, ms)
  }

  /** Takes the player's place, and starts him toward it if he jumped there. */
  private follow(
    state: FigureState,
    player: FieldPlayer,
    follows: boolean
  ): void {
    const driven = player.pose?.run != null
    const stepped = follows || (driven && state.driven)
    const { x, z } = player.position
    const jumped = Math.hypot(x - state.at.x, z - state.at.z) > STILL
    if (jumped && (!stepped || state.leaps)) {
      const from = placeOf(state)
      const { travel } = state
      const leapt = stepped
      state.travel = this.reducedMotion
        ? {
            fades: true,
            leapt,
            ...from,
            // As faint as he is now, going out from where he is drawn.
            age:
              travel?.fades === true
                ? Math.min(travel.age, REDUCED_MS - travel.age)
                : 0
          }
        : { fades: false, leapt, x: from.x - x, z: from.z - z, age: 0 }
    } else if (
      follows &&
      state.travel?.fades === true &&
      !state.travel.leapt &&
      state.travel.age < REDUCED_MS / 2
    ) {
      // Taken up as he fades out: he is under the finger at once.
      state.travel.age = REDUCED_MS - state.travel.age
    }
    state.leaps = false
    state.at = { x, z }
    state.driven = driven
  }

  private pointOf(player: FieldPlayer): GroundPoint {
    const state = this.states.get(this.keyOf.get(player.id) ?? '')
    return state == null ? { ...player.position } : placeOf(state)
  }
}

function placeOf({ at, travel }: FigureState): GroundPoint {
  if (travel == null) return { ...at }
  if (travel.fades)
    return travel.age < REDUCED_MS / 2
      ? { x: travel.x, z: travel.z }
      : { ...at }
  const left = 1 - easeOutCubic(travel.age / MOVE_MS)
  return { x: at.x + travel.x * left, z: at.z + travel.z * left }
}

/** How much of him shows as he fades from one place to another. */
function strengthOf(travel: Travel | undefined): number {
  return travel?.fades === true
    ? Math.abs(1 - (2 * travel.age) / REDUCED_MS)
    : 1
}

/** Equal for two placements whose plates look the same and hang alike. */
function faceOf(plate: NameplatePlacement): string {
  return JSON.stringify([
    plate.name,
    plate.number,
    plate.team,
    plate.uniformSide,
    plate.emptyPosition === true,
    plate.fitted === true,
    plate.anchorX,
    plate.anchorY
  ])
}
