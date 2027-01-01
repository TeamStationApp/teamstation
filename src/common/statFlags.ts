import { asBoolean, asObject, asOptional, type Cleaner } from 'cleaners'

import {
  cleanGameRules,
  cleanSetting,
  type GameRules,
  isPlainObject,
  isSoftball
} from './gameRules/types'

/**
 * Which stat columns a stats answer's games call for: the union over every
 * game it covers, read from each game's locked rules. A column softball has
 * no use for (stolen bases) is hidden where every game is softball, and one
 * only softball counts (illegal pitches, home runs over the limit) is shown
 * only where a game counts it. Baseball's flags draw today's columns.
 */
export interface StatFlags {
  /** SB, CS, SB% and PIK, batting and pitching. */
  stealing: boolean
  /** HBP: a hit batter takes first. */
  hitBatter: boolean
  /** SAC. */
  bunting: boolean
  /** BK: the infraction is a balk. */
  balk: boolean
  /** WP: wild pitches and passed balls are recorded. */
  wildPitch: boolean
  /** ILP: the infraction is an illegal pitch. */
  illegalPitch: boolean
  /** HRX: either team's home-run limit is set. */
  homeRunLimit: boolean
  /** MBA. */
  mba: boolean
}

const STAT_FLAG_KEYS = [
  'stealing',
  'hitBatter',
  'bunting',
  'balk',
  'wildPitch',
  'illegalPitch',
  'homeRunLimit',
  'mba'
] as const satisfies ReadonlyArray<keyof StatFlags>

export const BASEBALL_STAT_FLAGS: Readonly<StatFlags> = Object.freeze({
  stealing: true,
  hitBatter: true,
  bunting: true,
  balk: true,
  wildPitch: true,
  illegalPitch: false,
  homeRunLimit: false,
  mba: false
})

/**
 * The flags of one game's rules and its two home run limits. Rules missing
 * or not valid read as Baseball's.
 */
export function statFlagsOf(rules: unknown, limits?: unknown): StatFlags {
  let game: GameRules
  try {
    game = cleanGameRules(rules)
  } catch {
    return { ...BASEBALL_STAT_FLAGS }
  }
  if (!isSoftball(game)) return { ...BASEBALL_STAT_FLAGS }
  const both = isPlainObject(limits)
    ? [limits.home, limits.away]
    : [game.homeRunLimit]
  return {
    stealing: false,
    hitBatter: false,
    bunting: false,
    balk: false,
    wildPitch: false,
    illegalPitch: true,
    homeRunLimit: both.some(
      limit => cleanSetting('homeRunLimit', limit) != null
    ),
    mba: true
  }
}

/** Each flag on where any set has it on; Baseball's for none. */
export function unionStatFlags(list: Iterable<StatFlags>): StatFlags {
  let union: StatFlags | null = null
  for (const flags of list) {
    if (union == null) {
      union = { ...flags }
      continue
    }
    for (const key of STAT_FLAG_KEYS) union[key] = union[key] || flags[key]
  }
  return union ?? { ...BASEBALL_STAT_FLAGS }
}

const asFlags = asObject({
  stealing: asBoolean,
  hitBatter: asBoolean,
  bunting: asBoolean,
  balk: asBoolean,
  wildPitch: asBoolean,
  illegalPitch: asBoolean,
  homeRunLimit: asBoolean,
  mba: asBoolean
})

/**
 * An answer's flags; a server older than the app sends none, which reads
 * as Baseball's.
 */
export const asStatFlags: Cleaner<StatFlags> = asOptional(asFlags, () => ({
  ...BASEBALL_STAT_FLAGS
}))
