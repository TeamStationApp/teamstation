/**
 * Game Rules: one switch for each rule a league, season, division, team or
 * game can set. A resolved set has every switch; the scoring engine, the
 * stats and the screens read it. Values are plain JSON.
 */

/** The levels a set of rules is stored at, outermost first. */
export type RuleLevel = 'league' | 'season' | 'division' | 'team' | 'game'

/** The game ends once a team leads by `lead` runs after `afterInning`. */
export interface RunAheadStep {
  afterInning: number
  lead: number
}

/** A half inning ends once the batting team has scored `runs` in it. */
export interface RunsPerHalfInning {
  runs: number
  innings: 'all' | number[]
  exemptLastAndExtra: boolean
}

/** What a foul with two strikes does: nothing, an out, or an out after courtesy fouls. */
export type TwoStrikeFoul = 'stays' | 'out' | { courtesyFouls: number }

/** The runner outs a rule set adds to the usual ones. */
export type OutReason = 'leftBaseEarly' | 'lookBack' | 'secondPlate'

export interface GameRules {
  // Game length
  scheduledInnings: number | null
  regulationAfter: number | null
  runAhead: RunAheadStep[]
  runAheadHomeAlwaysBats: boolean
  runsPerHalfInning: RunsPerHalfInning | null
  forfeitScore: { winner: number; loser: number }
  /** A game may end tied. */
  tiesAllowed: boolean
  /** What a game both teams forfeit counts as. */
  doubleForfeit: 'lossForBoth' | 'noResult'
  // Home runs
  /** Over-the-fence home runs each team may hit; null is no limit. */
  homeRunLimit: number | null
  overLimit: 'out' | 'inningEndingOut'
  oneUp: boolean
  // Extra innings
  extraInningRunner: { fromInning: number } | null
  // Count
  startBalls: number
  startStrikes: number
  ballsForWalk: number
  strikesForOut: number
  twoStrikeFoul: TwoStrikeFoul
  foulBuntOut: boolean
  droppedThirdStrike: boolean
  intentionalWalk: 'declared' | 'fourPitches'
  walkIsLive: boolean
  walkBatterMayTakeSecond: boolean
  hitBatter: 'award' | 'awardUnlessNoAttempt' | 'ballOrStrike'
  ownBallStrikeWithTwoStrikes: boolean
  // Pitching
  infraction: 'balk' | 'illegalPitch'
  illegalPitchPenalty:
    'ballAndAdvance' | 'ballOnly' | 'ballUnlessSwung' | 'managerChoice'
  wildPitchPassedBall: boolean
  bunting: boolean
  sacrificeSlap: boolean
  // Running
  stealing: boolean
  pickoffs: boolean
  pitchOutOfPlay: 'oneBase' | 'none'
  outReasons: OutReason[]
  // Lineup
  fielders: 9 | 10 | 11
  fullLineup: number
  shortLineup: 'batPresent' | 'automaticOut'
  // Stats
  /** The innings ERA is measured over; null keeps the season's or league's `era_innings`. */
  eraInnings: number | null
  decisions: 'none' | 'mlb' | 'ncaa'
  winStarterInnings: { full: number; shortGame: number } | null
  tiebreakerRunChargedToTeam: boolean
  foulOutIsStrikeout: boolean
  /** Modified Batting Average: (hits + times reached on error) / at-bats. */
  mba: boolean
}

/** Cleans one value: a fresh copy, or undefined when it is not valid. */
type Cleaner<T> = (raw: unknown) => T | undefined

export const isPlainObject = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw != null && !Array.isArray(raw)

/** A key's value only when it is the object's own, never its prototype's. */
export const ownValue = (raw: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(raw, key) ? raw[key] : undefined

const whole =
  (min: number): Cleaner<number> =>
  raw =>
    typeof raw === 'number' && Number.isInteger(raw) && raw >= min
      ? raw
      : undefined

const orNull =
  <T>(clean: Cleaner<T>): Cleaner<T | null> =>
  raw =>
    raw === null ? null : clean(raw)

const oneOf =
  <T extends string | number>(...values: T[]): Cleaner<T> =>
  raw =>
    (values as unknown[]).includes(raw) ? (raw as T) : undefined

const bool: Cleaner<boolean> = raw =>
  typeof raw === 'boolean' ? raw : undefined

const arrayOf =
  <T>(clean: Cleaner<T>, distinct = false): Cleaner<T[]> =>
  raw => {
    if (!Array.isArray(raw)) return undefined
    const items: T[] = []
    for (const item of raw) {
      const value = clean(item)
      if (value === undefined) return undefined
      if (distinct && items.includes(value)) return undefined
      items.push(value)
    }
    return items
  }

/** An object of exactly these fields, each cleaned; other keys are dropped. */
function shape<T extends object>(fields: {
  [K in keyof T]: Cleaner<T[K]>
}): Cleaner<T> {
  return raw => {
    if (!isPlainObject(raw)) return undefined
    const value: Partial<T> = {}
    for (const key of Object.keys(fields) as Array<keyof T>) {
      const field = fields[key](ownValue(raw, key as string))
      if (field === undefined) return undefined
      value[key] = field
    }
    return value as T
  }
}

const runsPerHalfInning = shape<RunsPerHalfInning>({
  runs: whole(1),
  innings: raw => {
    if (raw === 'all') return 'all'
    const innings = arrayOf(whole(1))(raw)
    return innings != null && innings.length > 0 ? innings : undefined
  },
  exemptLastAndExtra: bool
})

const twoStrikeFoul: Cleaner<TwoStrikeFoul> = raw =>
  raw === 'stays' || raw === 'out'
    ? raw
    : shape<{ courtesyFouls: number }>({ courtesyFouls: whole(1) })(raw)

/** Each switch's check, in the order the switches are listed. */
const CHECKS: { [K in keyof GameRules]-?: Cleaner<GameRules[K]> } = {
  scheduledInnings: orNull(whole(1)),
  regulationAfter: orNull(whole(1)),
  runAhead: arrayOf(
    shape<RunAheadStep>({ afterInning: whole(1), lead: whole(1) })
  ),
  runAheadHomeAlwaysBats: bool,
  runsPerHalfInning: orNull(runsPerHalfInning),
  forfeitScore: shape({ winner: whole(0), loser: whole(0) }),
  tiesAllowed: bool,
  doubleForfeit: oneOf('lossForBoth', 'noResult'),
  homeRunLimit: orNull(whole(0)),
  overLimit: oneOf('out', 'inningEndingOut'),
  oneUp: bool,
  extraInningRunner: orNull(shape({ fromInning: whole(1) })),
  startBalls: whole(0),
  startStrikes: whole(0),
  ballsForWalk: whole(1),
  strikesForOut: whole(1),
  twoStrikeFoul,
  foulBuntOut: bool,
  droppedThirdStrike: bool,
  intentionalWalk: oneOf('declared', 'fourPitches'),
  walkIsLive: bool,
  walkBatterMayTakeSecond: bool,
  hitBatter: oneOf('award', 'awardUnlessNoAttempt', 'ballOrStrike'),
  ownBallStrikeWithTwoStrikes: bool,
  infraction: oneOf('balk', 'illegalPitch'),
  illegalPitchPenalty: oneOf(
    'ballAndAdvance',
    'ballOnly',
    'ballUnlessSwung',
    'managerChoice'
  ),
  wildPitchPassedBall: bool,
  bunting: bool,
  sacrificeSlap: bool,
  stealing: bool,
  pickoffs: bool,
  pitchOutOfPlay: oneOf('oneBase', 'none'),
  outReasons: arrayOf(
    oneOf<OutReason>('leftBaseEarly', 'lookBack', 'secondPlate'),
    true
  ),
  fielders: oneOf<9 | 10 | 11>(9, 10, 11),
  fullLineup: whole(1),
  shortLineup: oneOf('batPresent', 'automaticOut'),
  eraInnings: orNull(whole(1)),
  decisions: oneOf('none', 'mlb', 'ncaa'),
  winStarterInnings: orNull(shape({ full: whole(1), shortGame: whole(1) })),
  tiebreakerRunChargedToTeam: bool,
  foulOutIsStrikeout: bool,
  mba: bool
}

/** Every switch, in order. Cleaners read only these keys. */
export const GAME_RULE_KEYS = Object.freeze(
  Object.keys(CHECKS) as Array<keyof GameRules>
)

/** One switch's value cleaned, a fresh copy, or undefined when it is not valid. */
export const cleanRule = <K extends keyof GameRules>(
  key: K,
  raw: unknown
): GameRules[K] | undefined => (CHECKS[key] as Cleaner<GameRules[K]>)(raw)

/**
 * A complete set of rules, strictly: a missing switch or a bad value is a
 * `TypeError` naming it, after `path` (such as `rules.`). Unknown keys are
 * dropped, and the result shares nothing with `raw`.
 */
export function cleanGameRules(raw: unknown, path = ''): GameRules {
  if (!isPlainObject(raw)) {
    throw new TypeError(
      `${path === '' ? 'Game rules' : path.slice(0, -1)} must be an object`
    )
  }
  const rules: Partial<Record<keyof GameRules, unknown>> = {}
  for (const key of GAME_RULE_KEYS) {
    if (!Object.hasOwn(raw, key)) {
      throw new TypeError(`${path}${key} is missing`)
    }
    const value = cleanRule(key, raw[key])
    if (value === undefined) throw new TypeError(`${path}${key} is not valid`)
    rules[key] = value
  }
  return rules as GameRules
}

/** A complete set of rules, or a `TypeError` naming the bad switch. */
export const asGameRules = (raw: unknown): GameRules => cleanGameRules(raw)

/** Freezes a constant and everything in it, an already frozen part's contents included. */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'object' && value != null && !seen.has(value)) {
    seen.add(value)
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item, seen)
  }
  return value
}
