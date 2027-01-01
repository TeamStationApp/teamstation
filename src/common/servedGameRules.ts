import {
  BASEBALL_GAME_RULES,
  checkGameRulesForGame,
  type GameRulesForGame
} from './gameRules/forGame'
import type { ResolvedGameRules, RuleSource } from './gameRules/resolve'
import {
  type HomeRunAnswer,
  isBetweenDivisions,
  isHomeRunAnswer,
  type StoredGameRules
} from './gameRules/stored'
import { rulesSummary } from './gameRules/summary'
import {
  cleanGameRules,
  cleanSetting,
  type GameRules,
  isPlainObject,
  isRuleSet,
  isSoftball,
  type RuleLevel,
  SETTING_KEYS
} from './gameRules/types'

/**
 * Game Rules as the server serves them: a group's resolved rules with the
 * level each came from, and a game's with whether they are locked. And as
 * its writes take them: strictly, so a bad value is refused rather than
 * stored as nothing.
 */

/** A group's resolved rules, with the short summary Tess is told. */
export interface ServedGameRules extends ResolvedGameRules {
  summary: string
}

export const servedGameRules = ({
  rules,
  source
}: ResolvedGameRules): ServedGameRules => ({
  summary: rulesSummary(rules),
  rules,
  source
})

const LEVELS: readonly RuleSource[] = ['league', 'division', 'team', null]
const isSource = (raw: unknown): raw is RuleSource =>
  LEVELS.includes(raw as RuleLevel | null)

/**
 * Served rules, leniently: undefined when they do not clean, so an older or
 * newer server never breaks a group screen.
 */
export function asServedGameRules(raw: unknown): ServedGameRules | undefined {
  if (!isPlainObject(raw) || typeof raw.summary !== 'string') return undefined
  if (!isPlainObject(raw.source)) return undefined
  let rules: GameRules
  try {
    rules = cleanGameRules(raw.rules)
  } catch {
    return undefined
  }
  const set = raw.source.set
  if (!isSource(set)) return undefined
  const source: ServedGameRules['source'] = { set }
  if (isSoftball(rules))
    for (const key of SETTING_KEYS) {
      const level = raw.source[key]
      if (!isSource(level)) return undefined
      source[key] = level
    }
  return { summary: raw.summary, rules, source }
}

/** `GET /games/:gameId/rules`, and what answering its question serves. */
export interface GameRulesAnswer {
  /** True once the game has stored something scored. */
  locked: boolean
  rules: GameRulesForGame
  summary: string
}

/** A rules answer, strictly: bad rules throw a `TypeError` naming the path. */
export function asGameRulesAnswer(raw: unknown): GameRulesAnswer {
  if (!isPlainObject(raw))
    throw new TypeError('Game rules answer must be an object')
  if (typeof raw.locked !== 'boolean')
    throw new TypeError('locked is not valid')
  if (typeof raw.summary !== 'string')
    throw new TypeError('summary is not valid')
  return {
    locked: raw.locked,
    rules: checkGameRulesForGame(raw.rules),
    summary: raw.summary
  }
}

/** `GET /teams/:teamId/rules`: the rules the team plays under by default. */
export interface TeamRulesAnswer {
  rules: GameRules
}

/** A team's rules answer, strictly: bad rules throw a `TypeError`. */
export function asTeamRulesAnswer(raw: unknown): TeamRulesAnswer {
  if (!isPlainObject(raw))
    throw new TypeError('Team rules answer must be an object')
  return { rules: cleanGameRules(raw.rules) }
}

/**
 * What of a game's rules folds its plays: every setting but the names of the
 * softball sets, which only choose defaults, each team's home run limit, and
 * whether a question is open. The answer folds only through the limits.
 */
const foldOf = ({ rules, homeRunLimit, pending }: GameRulesForGame): string => {
  if (!isSoftball(rules)) return JSON.stringify([pending])
  const settings = SETTING_KEYS.filter(key => key !== 'homeRunLimit')
  return JSON.stringify([
    pending,
    homeRunLimit.home,
    homeRunLimit.away,
    ...settings.map(key => rules[key])
  ])
}

/** Whether two games' rules fold every play the same. */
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

/**
 * A level's own Game Rules as a write sends them, strictly: the `set`, any
 * of the six settings, and, from a league only, `betweenDivisions`. Anything
 * else is a `TypeError` naming it (`gameRules.fielders is not valid`). A
 * field left out isn't set at this level.
 */
export function checkStoredGameRules(
  raw: unknown,
  level: RuleLevel,
  path = 'gameRules'
): StoredGameRules {
  if (!isPlainObject(raw)) return refuse(path, 'must be an object or null')
  const stored: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    const at = `${path}.${key}`
    if (key === 'set') {
      if (!isRuleSet(value)) refuse(at)
    } else if (key === 'betweenDivisions' && level === 'league') {
      if (!isBetweenDivisions(value)) refuse(at)
    } else {
      const setting = SETTING_KEYS.find(known => known === key)
      if (setting == null) return refuse(at, 'is not a field here')
      if (cleanSetting(setting, value) === undefined) refuse(at)
    }
    stored[key] = value
  }
  return stored
}

/**
 * The answer to the question a league leaves to game start, as a write sends
 * it, strictly: `{ homeRuns }`, one of `own`, `home`, `lower` or `higher`.
 */
export function checkHomeRunAnswer(raw: unknown): HomeRunAnswer {
  if (!isPlainObject(raw)) return refuse('The answer', 'must be an object')
  for (const key of Object.keys(raw))
    if (key !== 'homeRuns') refuse(key, 'is not a field here')
  if (!isHomeRunAnswer(raw.homeRuns)) return refuse('homeRuns')
  return raw.homeRuns
}
