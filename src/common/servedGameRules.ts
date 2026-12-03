import {
  BASEBALL_GAME_RULES,
  checkGameRulesForGame,
  type GameDivision,
  type GameRulesForGame
} from './gameRules/forGame'
import { isPresetId, type PresetId } from './gameRules/presets'
import type { ResolvedGameRules, RuleSource } from './gameRules/resolve'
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
 * they are locked.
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
  return { locked: raw.locked, rules, summary: raw.summary, divisions }
}

/** What of a game's rules folds its plays; the rest (preset id, exhibition, choices, divisions) folds nothing. */
const foldOf = (game: GameRulesForGame): string =>
  JSON.stringify({
    rules: cleanGameRules(game.rules),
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
 * switches, home-run limits, run limit and pending choices, whatever their
 * preset id, exhibition flag, choices or division snapshot. A choice folds
 * only through the limits and pending list it resolves to.
 */
export const foldsAlike = (a: GameRulesForGame, b: GameRulesForGame): boolean =>
  foldOf(a) === foldOf(b)

/**
 * Whether an app that knows no rules (protocol 7 and below), which folds
 * every game as Baseball, folds this game as its rules do.
 */
export const foldsLikeBaseball = (rules: GameRulesForGame): boolean =>
  foldsAlike(rules, BASEBALL_GAME_RULES)
