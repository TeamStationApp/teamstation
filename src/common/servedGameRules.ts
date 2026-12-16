import {
  BASEBALL_GAME_RULES,
  checkGameRulesForGame,
  type GameDivision,
  type GameRulesForGame
} from './gameRules/forGame'
import { asDivisionPairs, type DivisionPair } from './gameRules/pairs'
import { isPresetId, type PresetId } from './gameRules/presets'
import type { ResolvedGameRules, RuleSource } from './gameRules/resolve'
import {
  asGameChoices,
  asStoredGameRules,
  type GameChoices,
  type StoredGameRules
} from './gameRules/stored'
import { rulesSummary } from './gameRules/summary'
import {
  asGameRules,
  cleanGameRules,
  cleanRule,
  GAME_RULE_KEYS,
  type GameRules,
  isPlainObject,
  type RuleLevel
} from './gameRules/types'

/**
 * Game Rules as the server serves them: a group's or a season's resolved
 * rules with where each switch came from, and a game's rules with whether
 * they are locked. And as its writes take them: strictly, so a bad value is
 * refused rather than stored as nothing.
 */

/** A group's or season's resolved rules, with the short summary the screens show. */
export interface ServedGameRules {
  presetId: PresetId
  summary: string
  rules: GameRules
  source: Record<keyof GameRules, RuleSource>
}

export const servedGameRules = (
  resolved: ResolvedGameRules
): ServedGameRules => ({
  presetId: resolved.presetId,
  summary: rulesSummary(resolved.rules),
  rules: resolved.rules,
  source: resolved.source
})

const LEVELS: ReadonlyArray<RuleLevel | null> = [
  'league',
  'season',
  'division',
  'team',
  'game',
  null
]
const KINDS: ReadonlyArray<RuleSource['kind']> = [
  'preset',
  'override',
  'default'
]

const asRuleSource = (raw: unknown): RuleSource | undefined => {
  if (!isPlainObject(raw)) return undefined
  const { level, kind } = raw
  return LEVELS.includes(level as RuleLevel | null) &&
    KINDS.includes(kind as RuleSource['kind'])
    ? { level: level as RuleLevel | null, kind: kind as RuleSource['kind'] }
    : undefined
}

/**
 * Served rules, leniently: undefined when they do not clean, so an older or
 * newer server never breaks a group screen.
 */
export function asServedGameRules(raw: unknown): ServedGameRules | undefined {
  if (!isPlainObject(raw)) return undefined
  const { presetId, summary } = raw
  if (!isPresetId(presetId) || typeof summary !== 'string') return undefined
  if (!isPlainObject(raw.source)) return undefined
  let rules: GameRules
  try {
    rules = asGameRules(raw.rules)
  } catch {
    return undefined
  }
  const source: Partial<Record<keyof GameRules, RuleSource>> = {}
  for (const key of GAME_RULE_KEYS) {
    const value = asRuleSource(raw.source[key])
    if (value === undefined) return undefined
    source[key] = value
  }
  return {
    presetId,
    summary,
    rules,
    source: source as Record<keyof GameRules, RuleSource>
  }
}

/** `GET /games/:gameId/rules`, and what the rules writes answer. */
export interface GameRulesAnswer {
  /** True once the game has stored something scored. */
  locked: boolean
  rules: GameRulesForGame
  summary: string
  divisions: GameRulesForGame['divisions']
  /** True when the caller may change the game's own rules (a schedule admin of either side). */
  mayEdit: boolean
  /** The game's own stored preset, overrides and choices; null when it stores none. */
  own: StoredGameRules | null
}

const divisionOf = (raw: unknown, path: string): GameDivision | null => {
  if (raw === null) return null
  if (
    isPlainObject(raw) &&
    typeof raw.id === 'string' &&
    raw.id !== '' &&
    typeof raw.class === 'string'
  ) {
    return { id: raw.id, class: raw.class }
  }
  throw new TypeError(`${path} is not valid`)
}

/** A rules answer, strictly: bad rules throw a `TypeError` naming the path. */
export function asGameRulesAnswer(raw: unknown): GameRulesAnswer {
  if (!isPlainObject(raw))
    throw new TypeError('Game rules answer must be an object')
  if (typeof raw.locked !== 'boolean')
    throw new TypeError('locked is not valid')
  if (typeof raw.summary !== 'string')
    throw new TypeError('summary is not valid')
  const rules = checkGameRulesForGame(raw.rules)
  const divisions = isPlainObject(raw.divisions)
    ? {
        home: divisionOf(raw.divisions.home, 'divisions.home'),
        away: divisionOf(raw.divisions.away, 'divisions.away')
      }
    : rules.divisions
  // An older server's answer has neither: it is read as not editable, owning nothing.
  if (raw.mayEdit !== undefined && typeof raw.mayEdit !== 'boolean')
    throw new TypeError('mayEdit is not valid')
  return {
    locked: raw.locked,
    rules,
    summary: raw.summary,
    divisions,
    mayEdit: raw.mayEdit === true,
    own: ownOf(raw.own)
  }
}

/** The game's own stored rules, as the answer's `own` holds them: null when empty. */
export function ownGameRules(raw: unknown): StoredGameRules | null {
  const stored = asStoredGameRules(raw)
  return Object.keys(stored).length === 0 ? null : stored
}

const ownOf = (raw: unknown): StoredGameRules | null => {
  if (raw === undefined || raw === null) return null
  if (!isPlainObject(raw)) throw new TypeError('own is not valid')
  return ownGameRules(raw)
}

/** `GET /teams/:teamId/rules`: the rules the team plays under by default. */
export interface TeamRulesAnswer {
  presetId: PresetId
  rules: GameRules
}

/** A team's rules answer, strictly: a bad preset or bad rules throw a `TypeError`. */
export function asTeamRulesAnswer(raw: unknown): TeamRulesAnswer {
  if (!isPlainObject(raw))
    throw new TypeError('Team rules answer must be an object')
  if (!isPresetId(raw.presetId)) throw new TypeError('presetId is not valid')
  return { presetId: raw.presetId, rules: asGameRules(raw.rules) }
}

/**
 * The rules that fold no play: they decide results and statistics (a
 * forfeit's score, a double forfeit, ties, ERA's innings, decisions, the
 * starter's innings for a win, the MBA, a foul out as a strikeout), never
 * how a play folds. Two rule sets that differ only in them store the same
 * plays, so the fold comparison leaves them out.
 */
export const NON_FOLDING_RULE_KEYS = [
  'forfeitScore',
  'doubleForfeit',
  'tiesAllowed',
  'eraInnings',
  'decisions',
  'winStarterInnings',
  'mba',
  'foulOutIsStrikeout'
] as const satisfies ReadonlyArray<keyof GameRules>

/** A game's switches without those that fold no play. */
const foldingRules = (rules: GameRules): Record<string, unknown> => {
  const skipped = new Set<string>(NON_FOLDING_RULE_KEYS)
  return Object.fromEntries(
    Object.entries(cleanGameRules(rules)).filter(([key]) => !skipped.has(key))
  )
}

/** What of a game's rules folds its plays; the rest (preset id, exhibition, choices, divisions, the non-folding switches) folds nothing. */
const foldOf = (game: GameRulesForGame): string =>
  JSON.stringify({
    rules: foldingRules(game.rules),
    homeRunLimit: {
      home: game.homeRunLimit.home,
      away: game.homeRunLimit.away
    },
    runsPerHalfInning:
      cleanRule('runsPerHalfInning', game.runsPerHalfInning) ?? null,
    pending: [...game.pending].sort()
  })

/**
 * Whether two sets of a game's rules fold every play the same: the same
 * folding switches, home-run limits, run limit and pending choices, whatever
 * their preset id, exhibition flag, choices, division snapshot or the
 * switches that fold no play (`NON_FOLDING_RULE_KEYS`). A choice folds
 * only through the limits and pending list it resolves to.
 */
export const foldsAlike = (a: GameRulesForGame, b: GameRulesForGame): boolean =>
  foldOf(a) === foldOf(b)

/**
 * Whether an app that knows no rules (protocol 8 and below), which folds
 * every game as Baseball, folds this game as its rules do.
 */
export const foldsLikeBaseball = (rules: GameRulesForGame): boolean =>
  foldsAlike(rules, BASEBALL_GAME_RULES)

/** The same JSON, whatever the order of each object's keys. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : isPlainObject(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, canonical(value[key])])
        )
      : value

/** Whether two values are the same JSON, whatever the order of their keys. */
export const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

const refuse = (path: string, problem = 'is not valid'): never => {
  throw new TypeError(`${path} ${problem}`)
}

/** Each key of `raw` is one of `known`, or the first that is not is refused. */
const onlyKeys = (
  raw: Record<string, unknown>,
  known: readonly string[],
  path: string
): void => {
  for (const key of Object.keys(raw))
    if (!known.includes(key)) refuse(`${path}.${key}`, 'is not a field here')
}

/**
 * A level's own Game Rules as a write sends them, strictly: an object of a
 * `preset` (a preset id) and `overrides` (switches, each with a value valid
 * for it, exactly as `cleanRule` reads it), either left out. Anything else,
 * a game's `choices` included, is a `TypeError` naming it after `path`
 * (`gameRules.overrides.stealing is not valid`). An object with neither
 * stores nothing.
 */
export function checkStoredGameRules(
  raw: unknown,
  path = 'gameRules'
): StoredGameRules {
  if (!isPlainObject(raw)) return refuse(path, 'must be an object or null')
  onlyKeys(raw, ['preset', 'overrides'], path)
  const stored: StoredGameRules = {}
  if (Object.hasOwn(raw, 'preset')) {
    if (!isPresetId(raw.preset)) refuse(`${path}.preset`, 'is not a preset')
    stored.preset = raw.preset as PresetId
  }
  if (Object.hasOwn(raw, 'overrides')) {
    const given = raw.overrides
    if (!isPlainObject(given)) refuse(`${path}.overrides`, 'must be an object')
    const overrides: Partial<Record<keyof GameRules, unknown>> = {}
    for (const [key, value] of Object.entries(given as object)) {
      if (!(GAME_RULE_KEYS as readonly string[]).includes(key))
        refuse(`${path}.overrides.${key}`, 'is not a switch')
      const cleaned = cleanRule(key as keyof GameRules, value)
      if (cleaned === undefined || !sameJson(cleaned, value))
        refuse(`${path}.overrides.${key}`)
      overrides[key as keyof GameRules] = cleaned
    }
    if (Object.keys(overrides).length > 0)
      stored.overrides = overrides as Partial<GameRules>
  }
  return stored
}

/**
 * A game's answers to the choices its division pair leaves to game start, as
 * a write sends them, strictly: `homeRuns` (`own`, `home`, `lower` or
 * `higher`) and `runLimit` (a boolean), either left out. Anything else is a
 * `TypeError` naming it.
 */
export function checkGameChoices(raw: unknown): GameChoices {
  if (!isPlainObject(raw)) return refuse('Game choices', 'must be an object')
  onlyKeys(raw, ['homeRuns', 'runLimit'], 'choices')
  const choices = asGameChoices(raw)
  for (const key of Object.keys(raw) as Array<keyof GameChoices>)
    if (choices[key] === undefined) refuse(`choices.${key}`)
  return choices
}

const HOME_RUN_RULES: ReadonlyArray<DivisionPair['homeRuns']> = [
  'own',
  'home',
  'lower',
  'higher',
  'choose'
]

/**
 * A season's division pairs as a write sends them, strictly: each an object
 * of exactly `a` and `b` (two different division ids), `homeRuns`,
 * `runLimit` (`off`, `choose` or `{runs}`, a whole number of at least one)
 * and `exhibition`, and no two joining the same divisions. Anything else is
 * a `TypeError` naming it (`divisionPairs[1].runLimit is not valid`).
 */
export function checkDivisionPairs(
  raw: unknown,
  path = 'divisionPairs'
): DivisionPair[] {
  if (!Array.isArray(raw)) return refuse(path, 'must be an array or null')
  const joined = new Set<string>()
  raw.forEach((entry: unknown, index) => {
    const at = `${path}[${index}]`
    if (!isPlainObject(entry)) refuse(at, 'must be an object')
    const pair = entry as Record<string, unknown>
    onlyKeys(pair, ['a', 'b', 'homeRuns', 'runLimit', 'exhibition'], at)
    for (const key of ['a', 'b'] as const)
      if (typeof pair[key] !== 'string' || pair[key] === '')
        refuse(`${at}.${key}`, 'must be a division id')
    if (pair.a === pair.b) refuse(`${at}.b`, 'must be another division')
    if (!HOME_RUN_RULES.includes(pair.homeRuns as DivisionPair['homeRuns']))
      refuse(`${at}.homeRuns`)
    const runLimit = pair.runLimit
    const runs = isPlainObject(runLimit) ? runLimit.runs : undefined
    if (
      runLimit !== 'off' &&
      runLimit !== 'choose' &&
      !(
        isPlainObject(runLimit) &&
        Object.keys(runLimit).length === 1 &&
        typeof runs === 'number' &&
        Number.isInteger(runs) &&
        runs >= 1
      )
    )
      refuse(`${at}.runLimit`)
    if (typeof pair.exhibition !== 'boolean') refuse(`${at}.exhibition`)
    const key = JSON.stringify([pair.a as string, pair.b as string].sort())
    if (joined.has(key)) refuse(at, 'joins divisions an earlier pair joins')
    joined.add(key)
  })
  return asDivisionPairs(raw)
}
