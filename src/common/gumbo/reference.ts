import {
  eventTypeName,
  GUMBO_EXTENSION_EVENT_TYPES,
  normalizeEventType
} from '../gumboEventTypes'
import eventTypes from './reference/eventTypes.json'
import hitTrajectories from './reference/hitTrajectories.json'
import pitchCodes from './reference/pitchCodes.json'
import positions from './reference/positions.json'
import runnerDetailTypes from './reference/runnerDetailTypes.json'

// Gumbo has no written specification. The standard is MLB's own code lists
// and the shape of a live feed, fetched once from statsapi.mlb.com and kept
// in `reference/` beside this file, so tests compare against them and never
// against a network call:
//
//   eventTypes.json         api/v1/eventTypes
//   pitchCodes.json         api/v1/pitchCodes
//   hitTrajectories.json    api/v1/hitTrajectories
//   positions.json          api/v1/positions
//   runnerDetailTypes.json  api/v1/runnerDetailTypes, plus r_adv_play, which
//                           the live feed writes and the list leaves out
//   feed776258.json         api/v1.1/game/776258/feed/live, the shapes

/** MLB's result and action event types. */
export const MLB_EVENT_TYPES: ReadonlySet<string> = new Set(
  eventTypes.map(entry => entry.code)
)

/** MLB's event types and TeamStation's extensions: what a play may name. */
export const STORED_EVENT_TYPES: ReadonlySet<string> = new Set([
  ...MLB_EVENT_TYPES,
  ...GUMBO_EXTENSION_EVENT_TYPES
])

/**
 * MLB's name for each event type: the list's own description, which is the
 * name the live feed writes as `result.event` and as a runner's or an
 * action's `details.event` (`Forceout`, `Sac Bunt`, `Stolen Base 2B`).
 */
const MLB_EVENT_NAMES: ReadonlyMap<string, string> = new Map(
  eventTypes.map(entry => [entry.code, entry.description])
)
/** TeamStation's extensions, named in MLB's style. */
const EXTENSION_NAMES: Record<string, string> = {
  final_score: 'Final Score',
  score_correction: 'Score Correction',
  ts_manual_placement: 'Batter Placed On Base',
  ts_batter_out: 'Batter Out',
  ts_batting_order: 'Batting Order Change',
  ts_courtesy_runner: 'Pinch runner (order unchanged)',
  ts_at_bat_ended: 'At Bat Ended',
  ts_hr_over_limit: 'Home Run Over Limit',
  illegal_pitch: 'Illegal Pitch',
  ts_automatic_out: 'Automatic Out',
  sac_slap: 'Sac Slap'
}

/**
 * What the live feed names an out on a ball in play, a `field_out`, by how it
 * was made, in place of the list's plain `Field Out`.
 */
export const FIELD_OUT_NAMES: ReadonlySet<string> = new Set([
  'Groundout',
  'Flyout',
  'Lineout',
  'Pop Out',
  'Bunt Groundout',
  'Bunt Pop Out',
  'Bunt Lineout'
])

/** MLB's name for an event type, and a legacy code's listed one. */
export function mlbEventName(eventType: string): string {
  const listed = normalizeEventType(eventType)
  return (
    MLB_EVENT_NAMES.get(listed) ??
    EXTENSION_NAMES[listed] ??
    eventTypeName(listed)
  )
}

/**
 * TeamStation's pitch codes, which MLB's list has none for: softball's batter
 * hit by his own batted ball, a strike.
 */
export const PITCH_CODE_EXTENSIONS = [
  {
    code: 'U',
    description: 'Batter Hit by Own Ball',
    swingStatus: false,
    swingMissStatus: false,
    swingContactStatus: false,
    strikeStatus: true,
    ballStatus: false,
    pitchStatus: true,
    pitchResultText: 'Batter Hit by Own Ball',
    buntAttemptStatus: false,
    contactStatus: false
  }
] as const

/** MLB's pitch codes and TeamStation's extensions. */
const allPitches: ReadonlyArray<{
  code: string
  swingContactStatus: boolean
  ballStatus: boolean
  strikeStatus: boolean
}> = [...pitchCodes, ...PITCH_CODE_EXTENSIONS]

/** Pitch codes: `B`, `C`, `S`, `X`, …, and the extension `U`. */
export const PITCH_CODES: ReadonlySet<string> = new Set(
  allPitches.map(entry => entry.code)
)

/**
 * What each pitch code is to the count: a ball, a strike, or a ball put in
 * play (contact on a swing, which MLB also marks a strike). Codes that are
 * no pitch (a pickoff throw, a step-off) are absent.
 */
export const CALL_OF_PITCH_CODE: ReadonlyMap<
  string,
  'ball' | 'strike' | 'inPlay'
> = new Map(
  allPitches.flatMap((entry): Array<[string, 'ball' | 'strike' | 'inPlay']> =>
    entry.swingContactStatus
      ? [[entry.code, 'inPlay']]
      : entry.ballStatus
        ? [[entry.code, 'ball']]
        : entry.strikeStatus
          ? [[entry.code, 'strike']]
          : []
  )
)

/** Batted-ball trajectories: `ground_ball`, `bunt_popup`, … */
export const HIT_TRAJECTORIES: ReadonlySet<string> = new Set(
  hitTrajectories.map(entry => entry.code)
)

/**
 * TeamStation's softball positions, which MLB's list has no codes for: the
 * short fielder and the extra fielder, numbered after MLB's last numbered
 * position.
 */
export const POSITION_EXTENSIONS = [
  {
    code: '14',
    abbrev: 'SF',
    type: 'Outfielder',
    fullName: 'Short Fielder',
    gamePosition: true
  },
  {
    code: '15',
    abbrev: 'EF',
    type: 'Outfielder',
    fullName: 'Extra Fielder',
    gamePosition: true
  }
] as const

/** MLB's positions and TeamStation's extensions. */
const allPositions: ReadonlyArray<{
  code: string
  abbrev: string
  type: string
  fullName: string
  gamePosition: boolean
}> = [...positions, ...POSITION_EXTENSIONS]

/**
 * Position codes, `1` to `9` for the fielders, then `D`, `O`, …, and the
 * softball extensions `14` and `15`.
 */
export const POSITION_CODES: ReadonlySet<string> = new Set(
  allPositions.map(entry => entry.code)
)

/** A runner's `movementReason`: `r_force_out`, `r_adv_play`, … */
export const MOVEMENT_REASONS: ReadonlySet<string> = new Set(
  runnerDetailTypes.map(entry => entry.statName)
)

/** A position as a Gumbo credit names it. */
export interface GumboPosition {
  code: string
  name: string
  type: string
  abbreviation: string
}

/**
 * The positions a player can take in a game (`P` to `RF`, `DH`, `PH`, …, and
 * softball's `SF` and `EF`), by abbreviation, in the shape a credit's
 * `position` has in the live feed.
 */
export const GAME_POSITIONS: ReadonlyMap<string, GumboPosition> = new Map(
  allPositions
    .filter(entry => entry.gamePosition)
    .map(entry => [
      entry.abbrev,
      {
        code: entry.code,
        name: entry.fullName,
        type: entry.type,
        abbreviation: entry.abbrev
      }
    ])
)
