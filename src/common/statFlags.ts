import { asBoolean, asObject, asOptional, type Cleaner } from 'cleaners'

/**
 * Which stat columns a stats answer's games call for: the union over every
 * game it covers, read from each game's locked rules. A column a rule set
 * has no use for (stolen bases where nobody may steal) is hidden, and one
 * only some rule sets count (illegal pitches, home runs over the limit) is
 * shown only where a game counts it. Baseball's flags draw today's columns.
 */
export interface StatFlags {
  /** SB, CS, SB% and PIK, batting and pitching. */
  stealing: boolean
  /** HBP: false only when every game's `hitBatter` is `'ballOrStrike'`. */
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
  /** SAC-SL. */
  sacrificeSlap: boolean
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
  'sacrificeSlap',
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
  sacrificeSlap: false,
  mba: false
})

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw != null && !Array.isArray(raw)

/** A switch's value when it is one of `values`, else Baseball's. */
function pick<T>(
  rules: Record<string, unknown>,
  key: string,
  values: readonly T[],
  baseball: T
): T {
  const value = Object.hasOwn(rules, key) ? rules[key] : undefined
  return (values as readonly unknown[]).includes(value)
    ? (value as T)
    : baseball
}

/** A home-run limit that is set: a whole number. */
const isLimit = (raw: unknown): boolean =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= 0

/**
 * The flags of one rule set: its switches (`GameRulesForGame.rules`) and,
 * optionally, its two home-run limits (`homeRunLimit`). Each switch is read
 * leniently: a missing or malformed value, and null rules, take Baseball's.
 */
export function statFlagsOf(rules: unknown, limits?: unknown): StatFlags {
  const given = isRecord(rules) ? rules : {}
  const bools = [true, false] as const
  const infraction = pick(given, 'infraction', ['balk', 'illegalPitch'], 'balk')
  const both = isRecord(limits) ? limits : {}
  return {
    stealing: pick(given, 'stealing', bools, true),
    hitBatter:
      pick(
        given,
        'hitBatter',
        ['award', 'awardUnlessNoAttempt', 'ballOrStrike'],
        'award'
      ) !== 'ballOrStrike',
    bunting: pick(given, 'bunting', bools, true),
    balk: infraction === 'balk',
    wildPitch: pick(given, 'wildPitchPassedBall', bools, true),
    illegalPitch: infraction === 'illegalPitch',
    homeRunLimit: isRecord(limits)
      ? isLimit(both.home) || isLimit(both.away)
      : isLimit(given.homeRunLimit),
    sacrificeSlap: pick(given, 'sacrificeSlap', bools, false),
    mba: pick(given, 'mba', bools, false)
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
  sacrificeSlap: asBoolean,
  mba: asBoolean
})

/**
 * An answer's flags; a server older than the app sends none, which reads
 * as Baseball's.
 */
export const asStatFlags: Cleaner<StatFlags> = asOptional(asFlags, () => ({
  ...BASEBALL_STAT_FLAGS
}))
