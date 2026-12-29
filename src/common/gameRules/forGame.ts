import {
  type BetweenDivisions,
  type HomeRunAnswer,
  isHomeRunAnswer
} from './stored'
import {
  cleanGameRules,
  cleanSetting,
  deepFreeze,
  type GameRules,
  isPlainObject,
  isSoftball
} from './types'

/** A choice the league leaves to game start. */
export type PendingChoice = 'homeRuns'

/** Each team's home run limit; null is no limit. */
export interface HomeRunLimits {
  home: number | null
  away: number | null
}

/**
 * The rules one game is played under: the home team's, each team's home run
 * limit, and the choice still to answer. A game locks this in when it first
 * stores anything scored, the first pitch included.
 */
export interface GameRulesForGame {
  /**
   * The home team's rules, with the home run limit it has in this game. The
   * visitors' limit is `homeRunLimit.away`: read the limits from there.
   */
  rules: GameRules
  homeRunLimit: HomeRunLimits
  pending: PendingChoice[]
  /** The answer the limits were worked out with; null in a game that asks nothing. */
  answer: HomeRunAnswer | null
}

export interface RulesForGameInput {
  homeRules: GameRules
  awayRules: GameRules
  /**
   * The league's setting, where it applies: the teams play for two
   * divisions of a league whose own set is a softball one. Else null, and
   * each team has its own limit.
   */
  between?: BetweenDivisions | null
  /** The answer given at game start. */
  answer?: HomeRunAnswer | null
}

/** The lower of two home run limits, where null is no limit. */
export const lowerHomeRunLimit = (
  x: number | null,
  y: number | null
): number | null => (x == null ? y : y == null ? x : Math.min(x, y))

/** The higher of two home run limits, where null is no limit. */
export const higherHomeRunLimit = (
  x: number | null,
  y: number | null
): number | null => (x == null || y == null ? null : Math.max(x, y))

/** What each team's own limit comes to under `mode`. */
export function homeRunLimits(
  mode: HomeRunAnswer,
  { home, away }: HomeRunLimits
): HomeRunLimits {
  if (mode === 'own') return { home, away }
  const limit =
    mode === 'home'
      ? home
      : mode === 'lower'
        ? lowerHomeRunLimit(home, away)
        : higherHomeRunLimit(home, away)
  return { home: limit, away: limit }
}

const limitOf = (rules: GameRules): number | null =>
  isSoftball(rules) ? rules.homeRunLimit : null

const withLimits = (
  rules: GameRules,
  homeRunLimit: HomeRunLimits
): Pick<GameRulesForGame, 'rules' | 'homeRunLimit'> => ({
  rules: isSoftball(rules)
    ? { ...rules, homeRunLimit: homeRunLimit.home }
    : { set: 'baseball' },
  homeRunLimit
})

/**
 * The rules a game is played under. All but the visitors' limit are the home
 * team's, and under Baseball neither team has one. A league that leaves the
 * limit to game start is asked about only where the two limits differ, since
 * every answer is the same otherwise; until then each team has its own.
 */
export function rulesForGame({
  homeRules,
  awayRules,
  between = null,
  answer = null
}: RulesForGameInput): GameRulesForGame {
  const own: HomeRunLimits = isSoftball(homeRules)
    ? { home: limitOf(homeRules), away: limitOf(awayRules) }
    : { home: null, away: null }
  const asks = between === 'choose' && own.home !== own.away
  const open: GameRulesForGame = {
    ...withLimits(
      homeRules,
      homeRunLimits(
        between == null || between === 'choose' ? 'own' : between,
        own
      )
    ),
    pending: asks ? ['homeRuns'] : [],
    answer: null
  }
  return answer == null ? open : answeredRules(open, answer)
}

/**
 * A game's rules once its question is answered: the server's and the phone's
 * alike. A game that asks nothing, or was answered already, stays as it is.
 */
export function answeredRules(
  game: GameRulesForGame,
  answer: HomeRunAnswer
): GameRulesForGame {
  if (!game.pending.includes('homeRuns')) return game
  return {
    ...withLimits(game.rules, homeRunLimits(answer, game.homeRunLimit)),
    pending: [],
    answer
  }
}

const fail = (path: string, problem = 'is not valid'): never => {
  throw new TypeError(`${path} ${problem}`)
}

const required = (
  raw: Record<string, unknown>,
  key: string,
  path: string
): unknown => (Object.hasOwn(raw, key) ? raw[key] : fail(path, 'is missing'))

const limitAt = (raw: unknown, path: string): number | null => {
  const limit = cleanSetting('homeRunLimit', raw)
  return limit === undefined ? fail(path) : limit
}

/**
 * A game's rules, strictly: every key is required, and a bad value is a
 * `TypeError` naming its path (`rules.fielders`, `homeRunLimit.away`). The
 * result shares nothing with `raw`.
 */
export function checkGameRulesForGame(raw: unknown): GameRulesForGame {
  if (!isPlainObject(raw)) return fail('Game rules', 'must be an object')
  const limits = required(raw, 'homeRunLimit', 'homeRunLimit')
  if (!isPlainObject(limits)) return fail('homeRunLimit', 'must be an object')
  const pending = required(raw, 'pending', 'pending')
  if (
    !Array.isArray(pending) ||
    pending.length > 1 ||
    pending.some(choice => choice !== 'homeRuns')
  )
    return fail('pending')
  const answer = required(raw, 'answer', 'answer')
  if (answer !== null && !isHomeRunAnswer(answer)) return fail('answer')
  return {
    rules: cleanGameRules(required(raw, 'rules', 'rules'), 'rules.'),
    homeRunLimit: {
      home: limitAt(
        required(limits, 'home', 'homeRunLimit.home'),
        'homeRunLimit.home'
      ),
      away: limitAt(
        required(limits, 'away', 'homeRunLimit.away'),
        'homeRunLimit.away'
      )
    },
    pending: [...(pending as PendingChoice[])],
    answer
  }
}

/**
 * A game's stored rules, or null when they are absent or not valid, so a
 * caller can fall back: `asGameRulesForGame(body.rules) ?? BASEBALL_GAME_RULES`.
 * Never throws.
 */
export function asGameRulesForGame(raw: unknown): GameRulesForGame | null {
  if (raw == null) return null
  try {
    return checkGameRulesForGame(raw)
  } catch {
    return null
  }
}

/** Baseball: a fold's rules when it has no others. */
export const BASEBALL_GAME_RULES: GameRulesForGame = deepFreeze(
  rulesForGame({
    homeRules: { set: 'baseball' },
    awayRules: { set: 'baseball' }
  })
)
