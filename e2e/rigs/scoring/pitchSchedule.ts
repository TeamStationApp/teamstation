import type { ScoringAction } from '../../../src/common/scoring/actions'
import type {
  GameSetup,
  GameSide,
  Position,
  Side
} from '../../../src/common/scoring/state'

/**
 * One game, play by play, at known times: each pitch's moment on the field,
 * the scorer's tap a planned delay after it, and the radar's reading of it,
 * all from one schedule. `playback/game-clock/angles-and-dropouts` scores it
 * through the app's own `ScoringSession` (`scorer()` in `overlayRig.ts`) and
 * publishes the readings through `openRadarPublisher`, so the board's steps
 * and the highlights land at times the scenario knows before it starts.
 *
 * Seconds are from T0, the first camera's first picture. The game's start
 * (zero on the game clock) is T0 + 60 s. Four half-innings, 24 pitches:
 * plays 4 and 9 end in strikeouts, play 6 is a steal of second on a pitch,
 * and play 11 is a pickoff that ends a half after a foul. Three taps come
 * late, each on a ball in play, whose radar window reaches back to its
 * reading; one pitch has no reading; two warm-up readings fall between
 * halves, clear of every pitch's window.
 */

/** How long after a pitch's moment the scorer taps it. */
export const TAP_DELAY_SEC = 2
/** A late tap's delay: three of the balls in play. */
export const LATE_TAP_DELAY_SEC = 4.5
/** How long after a pitch's moment the radar's reading arrives. */
export const RADAR_DELAY_SEC = 0.4
/** The radar's windows around a tap (`defaultRadarSettings`): ±3 s for a pitch, 15 s before a ball in play. */
export const PITCH_WINDOW_SEC = 3
export const IN_PLAY_WINDOW_SEC = 15

export type PitchCall = 'B' | 'C' | 'S' | 'F'
export type InPlayOutcome = 'single' | 'flyout'

/** One step of the game as planned, in seconds from T0. */
export type PlannedStep =
  | {
      kind: 'pitch'
      moment: number
      call: PitchCall
      /** The pitch's radar speed; null for the one with no reading. */
      speed: number | null
      /** The runner on first steals second on this pitch. */
      steal?: true
    }
  | {
      kind: 'inPlay'
      moment: number
      outcome: InPlayOutcome
      speed: number
      late?: true
    }
  /** The runner on first picked off: the tap itself, with no pitch. */
  | { kind: 'pickoff'; at: number }

/** The plays, in order: four half-innings, 24 pitches. */
export const GAME: readonly PlannedStep[] = [
  // Top of the 1st: plays 1 to 3.
  { kind: 'pitch', moment: 150, call: 'B', speed: 61 },
  { kind: 'inPlay', moment: 163, outcome: 'flyout', speed: 62 },
  { kind: 'inPlay', moment: 176, outcome: 'flyout', speed: 63, late: true },
  { kind: 'pitch', moment: 189, call: 'C', speed: 64 },
  // Inside angle A's cut, scored like any other.
  { kind: 'inPlay', moment: 202, outcome: 'flyout', speed: 65 },
  // Bottom of the 1st: plays 4 to 7.
  { kind: 'pitch', moment: 232, call: 'C', speed: 66 },
  { kind: 'pitch', moment: 245, call: 'S', speed: 67 },
  { kind: 'pitch', moment: 258, call: 'S', speed: 68 },
  { kind: 'pitch', moment: 271, call: 'B', speed: null },
  { kind: 'inPlay', moment: 284, outcome: 'single', speed: 70 },
  { kind: 'pitch', moment: 297, call: 'B', speed: 71, steal: true },
  { kind: 'inPlay', moment: 310, outcome: 'flyout', speed: 72, late: true },
  { kind: 'inPlay', moment: 323, outcome: 'flyout', speed: 73 },
  // Top of the 2nd: plays 8 to 11.
  { kind: 'inPlay', moment: 355, outcome: 'single', speed: 74 },
  { kind: 'pitch', moment: 368, call: 'S', speed: 75 },
  { kind: 'pitch', moment: 381, call: 'C', speed: 76 },
  // Strike three, tapped inside the phone's network cut.
  { kind: 'pitch', moment: 394, call: 'S', speed: 77 },
  { kind: 'pitch', moment: 407, call: 'B', speed: 78 },
  { kind: 'inPlay', moment: 420, outcome: 'flyout', speed: 79 },
  { kind: 'pitch', moment: 433, call: 'F', speed: 80 },
  { kind: 'pickoff', at: 445 },
  // Bottom of the 2nd: plays 12 to 14.
  { kind: 'inPlay', moment: 470, outcome: 'flyout', speed: 81, late: true },
  { kind: 'inPlay', moment: 483, outcome: 'flyout', speed: 82 },
  { kind: 'pitch', moment: 496, call: 'B', speed: 83 },
  { kind: 'inPlay', moment: 509, outcome: 'flyout', speed: 84 }
]

/** The warm-up readings between halves, in seconds from T0, with their speeds. */
export const WARM_UPS: ReadonlyArray<{ at: number; speed: number }> = [
  { at: 219, speed: 48 },
  { at: 337, speed: 49 }
]

/** When the game is ended, after the last play. */
export const END_GAME_SEC = 515

/** Who bats and fields: each side's order and defense, by session id. */
export interface ScheduleRoles {
  order: Record<Side, number[]>
  defense: Record<Side, Partial<Record<Position, number>>>
}

export function rolesOf(setup: GameSetup): ScheduleRoles {
  return {
    order: {
      away: [...setup.sides.away.battingOrder],
      home: [...setup.sides.home.battingOrder]
    },
    defense: {
      away: defenseOf(setup.sides.away),
      home: defenseOf(setup.sides.home)
    }
  }
}

/** Who plays each position, the empty ones left out. */
function defenseOf(side: GameSide): Partial<Record<Position, number>> {
  const out: Partial<Record<Position, number>> = {}
  for (const [position, id] of Object.entries(side.defense))
    if (id != null) out[position as Position] = id
  return out
}

/** One pitch as scheduled, in ms of the wall clock. */
export interface ScheduledPitch {
  /** 1 to 24. */
  n: number
  /** The play it belongs to, from 1. */
  play: number
  /** The half-inning, from 0 (top of the 1st). */
  half: number
  momentMs: number
  tapMs: number
  late: boolean
  call: PitchCall | 'X'
  outcome: InPlayOutcome | null
  steal: boolean
  /** The count the board shows once the tap is in: `<balls>-<strikes>`. */
  countAfter: string
  /** The count before it. */
  countBefore: string
  /** Strike three: the play ends on this pitch. */
  strikeThree: boolean
  /** The pitch ends its play (strike three or a ball in play). */
  endsPlay: boolean
  /** Whether a runner stands on second once the tap is in. */
  secondAfter: boolean
  speed: number | null
  radarMs: number | null
}

/** One tap of the scorer: its moment and the actions it applies, in order. */
export interface Tap {
  atMs: number
  what: string
  /** The play the tap belongs to, from 1. */
  play: number
  actions: ScoringAction[]
  pitch: ScheduledPitch | null
}

/** One reading sent through the radar API. */
export interface RadarPacket {
  atMs: number
  pitchSpeed: number
  /** The pitch it reads, by `n`; null for a warm-up. */
  pitch: number | null
}

export interface PlannedGame {
  pitches: ScheduledPitch[]
  taps: Tap[]
  radar: RadarPacket[]
  /** The play numbers that end in a strikeout. */
  strikeouts: number[]
  /** Each play's closing tap, by play number. */
  closes: Map<number, number>
}

const ms = (t0Ms: number, sec: number): number => Math.round(t0Ms + sec * 1000)

/**
 * The game at `t0Ms`: every pitch with its tap and reading, the scorer's
 * taps with their actions (naming the players `roles` gives), and the
 * radar's packets, warm-ups included, in time order.
 */
export function plannedGame(
  t0Ms: number,
  roles: ScheduleRoles,
  steps: readonly PlannedStep[] = GAME,
  warmUps: ReadonlyArray<{ at: number; speed: number }> = WARM_UPS,
  endSec = END_GAME_SEC
): PlannedGame {
  const pitches: ScheduledPitch[] = []
  const taps: Tap[] = []
  const strikeouts: number[] = []
  const closes = new Map<number, number>()
  const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
  let half = 0
  let outs = 0
  let play = 1
  let balls = 0
  let strikes = 0
  const next: Record<Side, number> = { away: 0, home: 0 }
  let first: number | null = null
  let second = false
  const batting = (): Side => (half % 2 === 0 ? 'away' : 'home')
  const fielding = (): Side => (half % 2 === 0 ? 'home' : 'away')
  const fielder = (position: Position): number => {
    const id = roles.defense[fielding()][position]
    if (id == null) throw new Error(`Nobody plays ${position}`)
    return id
  }
  const batter = (): number => {
    const order = roles.order[batting()]
    return order[next[batting()] % order.length]
  }
  const endPlay = (atMs: number, out: boolean): void => {
    closes.set(play, atMs)
    play++
    balls = 0
    strikes = 0
    next[batting()]++
    if (out) outs++
    if (outs === 3) {
      half++
      outs = 0
      first = null
      second = false
    }
  }
  for (const step of steps) {
    if (step.kind === 'pickoff') {
      if (first == null) throw new Error('A pickoff with nobody on first')
      const atMs = ms(t0Ms, step.at)
      taps.push({
        atMs,
        what: 'pickoff at first',
        play,
        actions: [
          {
            type: 'baseRunning',
            kind: 'pickoff',
            runner: first,
            fielders: [fielder('P'), fielder('1B')]
          }
        ],
        pitch: null
      })
      first = null
      // The runner's out ends the play in progress; its batter stays due.
      closes.set(play, atMs)
      play++
      balls = 0
      strikes = 0
      outs++
      if (outs === 3) {
        half++
        outs = 0
        second = false
      }
      continue
    }
    const late = step.kind === 'inPlay' && step.late === true
    const momentMs = ms(t0Ms, step.moment)
    const tapMs = momentMs + (late ? LATE_TAP_DELAY_SEC : TAP_DELAY_SEC) * 1000
    const countBefore = `${balls}-${strikes}`
    const actions: ScoringAction[] = []
    let strikeThree = false
    let endsPlay = false
    let what: string
    const thisPlay = play
    const thisHalf = half
    if (step.kind === 'pitch') {
      if (step.steal === true) {
        if (first == null) throw new Error('A steal with nobody on first')
        actions.push({ type: 'baseRunning', kind: 'steal', runner: first })
        first = null
        second = true
      }
      actions.push({ type: 'pitch', call: step.call })
      if (step.call === 'B') balls++
      else if (step.call === 'F') strikes = Math.min(2, strikes + 1)
      else strikes++
      what = `pitch ${step.call}${step.steal === true ? ' with a steal of second' : ''}`
      if (strikes === 3) {
        strikeThree = true
        endsPlay = true
        actions.push(close)
        strikeouts.push(play)
        endPlay(tapMs, true)
      }
    } else {
      const single = step.outcome === 'single'
      actions.push(
        {
          type: 'ballInPlay',
          contact: 'swing',
          launchAngle: single ? 12 : 35,
          location: single ? { x: 10, z: -160 } : { x: 0, z: -260 },
          fielder: fielder('CF')
        },
        single
          ? { type: 'result', eventType: 'single' }
          : { type: 'result', eventType: 'field_out', outBy: 'catch' },
        close
      )
      what = `ball in play, ${step.outcome}${late ? ', tapped late' : ''}`
      endsPlay = true
      const hitter = batter()
      endPlay(tapMs, !single)
      if (single && half === thisHalf) first = hitter
    }
    const pitch: ScheduledPitch = {
      n: pitches.length + 1,
      play: thisPlay,
      half: thisHalf,
      momentMs,
      tapMs,
      late,
      call: step.kind === 'pitch' ? step.call : 'X',
      outcome: step.kind === 'inPlay' ? step.outcome : null,
      steal: step.kind === 'pitch' && step.steal === true,
      countAfter: `${balls}-${strikes}`,
      countBefore,
      strikeThree,
      endsPlay,
      secondAfter: second,
      speed: step.speed,
      radarMs: step.speed == null ? null : momentMs + RADAR_DELAY_SEC * 1000
    }
    pitches.push(pitch)
    taps.push({ atMs: tapMs, what, play: thisPlay, actions, pitch })
  }
  taps.push({
    atMs: ms(t0Ms, endSec),
    what: 'end of the game',
    play,
    actions: [{ type: 'gameFlow', kind: 'endGame' }],
    pitch: null
  })
  const radar: RadarPacket[] = [
    ...pitches
      .filter(one => one.radarMs != null && one.speed != null)
      .map(one => ({
        atMs: one.radarMs!,
        pitchSpeed: one.speed!,
        pitch: one.n
      })),
    ...warmUps.map(one => ({
      atMs: ms(t0Ms, one.at),
      pitchSpeed: one.speed,
      pitch: null
    }))
  ].sort((a, b) => a.atMs - b.atMs)
  return { pitches, taps, radar, strikeouts, closes }
}

/**
 * The pitches whose radar window holds a reading at `atMs`: ±3 s around a
 * pitch's tap, the 15 s before a ball in play's tap. A warm-up must be in
 * none; a pitch's own reading must be in its own.
 */
export function windowsHolding(
  pitches: readonly ScheduledPitch[],
  atMs: number
): ScheduledPitch[] {
  return pitches.filter(one =>
    one.call === 'X'
      ? atMs >= one.tapMs - IN_PLAY_WINDOW_SEC * 1000 && atMs <= one.tapMs
      : Math.abs(atMs - one.tapMs) <= PITCH_WINDOW_SEC * 1000
  )
}

/** The pitches V4 checks on a phone or the TV: 1, 8 and 15 and both sides of each strike three. */
export function devicePitches(
  pitches: readonly ScheduledPitch[]
): ScheduledPitch[] {
  const wanted = new Set([1, 8, 15])
  for (const one of pitches) {
    if (!one.strikeThree) continue
    wanted.add(one.n)
    if (one.n > 1) wanted.add(one.n - 1)
  }
  return pitches.filter(one => wanted.has(one.n))
}
