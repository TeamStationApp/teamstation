import {
  type DivisionPair,
  higherHomeRunLimit,
  lowerHomeRunLimit
} from './pairs'
import { isPresetId, type PresetId, PRESETS } from './presets'
import { asGameChoices, type GameChoices } from './stored'
import {
  cleanGameRules,
  cleanRule,
  deepFreeze,
  type GameRules,
  isPlainObject
} from './types'

export interface GameDivision {
  id: string
  class: string
}

/** A choice a division pair leaves to game start. */
export type PendingChoice = 'homeRuns' | 'runLimit'

/**
 * The rules one game is played under: the home team's division chain for
 * the shared switches, each team's home-run limit after the pair rule, and
 * the choices still to answer. A game locks this in when it first stores
 * anything scored, the first pitch included.
 */
export interface GameRulesForGame {
  presetId: PresetId
  /**
   * Shared switches, from the home team's division chain, with the game's
   * own home-run limit for the home team and its run limit, so a summary of
   * it describes the game from the home side. The away team's limit is
   * `homeRunLimit.away`: read the limits from the top-level fields.
   */
  rules: GameRules
  homeRunLimit: { home: number | null; away: number | null }
  runsPerHalfInning: GameRules['runsPerHalfInning']
  exhibition: boolean
  pending: PendingChoice[]
  choices: GameChoices
  divisions: { home: GameDivision | null; away: GameDivision | null }
}

/** A chain's rules: a `ResolvedGameRules` passes as it is. */
export interface ChainRules {
  presetId: PresetId
  rules: GameRules
}

export interface RulesForGameInput {
  homeRules: ChainRules
  awayRules: ChainRules
  pair?: DivisionPair | null
  choices?: GameChoices
  divisions?: GameRulesForGame['divisions']
}

const homeRunLimits = (
  mode: NonNullable<GameChoices['homeRuns']>,
  home: number | null,
  away: number | null
): GameRulesForGame['homeRunLimit'] => {
  switch (mode) {
    case 'own':
      return { home, away }
    case 'home':
      return { home, away: home }
    case 'lower': {
      const limit = lowerHomeRunLimit(home, away)
      return { home: limit, away: limit }
    }
    case 'higher': {
      const limit = higherHomeRunLimit(home, away)
      return { home: limit, away: limit }
    }
  }
}

/**
 * The rules a game is played under. Shared switches come from the home
 * chain. The pair decides the home-run limits (each team's own with no
 * pair), a run limit and whether the game is an exhibition; what it leaves
 * to game start is pending until `choices` answers it.
 */
export function rulesForGame({
  homeRules,
  awayRules,
  pair = null,
  choices = {},
  divisions = { home: null, away: null }
}: RulesForGameInput): GameRulesForGame {
  const given = asGameChoices(choices)
  const answered: GameChoices = {}
  const pending: PendingChoice[] = []

  let homeRuns: NonNullable<GameChoices['homeRuns']> = 'own'
  if (pair?.homeRuns === 'choose') {
    if (given.homeRuns == null) pending.push('homeRuns')
    else {
      homeRuns = given.homeRuns
      answered.homeRuns = given.homeRuns
    }
  } else if (pair != null) homeRuns = pair.homeRuns

  let runsPerHalfInning = homeRules.rules.runsPerHalfInning
  const chainLimit =
    homeRules.rules.runsPerHalfInning ?? awayRules.rules.runsPerHalfInning
  // With no run limit on either chain, a choice would change nothing.
  const runLimit =
    pair?.runLimit === 'choose' && chainLimit == null
      ? 'off'
      : (pair?.runLimit ?? 'off')
  if (runLimit === 'choose') {
    if (given.runLimit == null) pending.push('runLimit')
    else {
      answered.runLimit = given.runLimit
      runsPerHalfInning = given.runLimit ? chainLimit : null
    }
  } else if (runLimit !== 'off') {
    runsPerHalfInning = {
      runs: runLimit.runs,
      innings: 'all',
      exemptLastAndExtra: false
    }
  }

  const homeRunLimit = homeRunLimits(
    homeRuns,
    homeRules.rules.homeRunLimit,
    awayRules.rules.homeRunLimit
  )
  return checkGameRulesForGame({
    presetId: homeRules.presetId,
    rules: {
      ...homeRules.rules,
      homeRunLimit: homeRunLimit.home,
      runsPerHalfInning
    },
    homeRunLimit,
    runsPerHalfInning,
    exhibition: pair?.exhibition ?? false,
    pending,
    choices: answered,
    divisions
  })
}

const fail = (path: string, problem = 'is not valid'): never => {
  throw new TypeError(`${path} ${problem}`)
}

const objectAt = (raw: unknown, path: string): Record<string, unknown> =>
  isPlainObject(raw) ? raw : fail(path, 'must be an object')

const required = (
  raw: Record<string, unknown>,
  key: string,
  path: string
): unknown => (Object.hasOwn(raw, key) ? raw[key] : fail(path, 'is missing'))

const homeRunLimitAt = (raw: unknown, path: string): number | null => {
  const limit = cleanRule('homeRunLimit', raw)
  return limit === undefined ? fail(path) : limit
}

const divisionAt = (raw: unknown, path: string): GameDivision | null => {
  if (raw === null) return null
  const division = objectAt(raw, path)
  const id = required(division, 'id', `${path}.id`)
  if (typeof id !== 'string' || id === '') fail(`${path}.id`)
  const cls = required(division, 'class', `${path}.class`)
  if (typeof cls !== 'string') fail(`${path}.class`)
  return { id: id as string, class: cls as string }
}

const choicesAt = (raw: unknown): GameChoices => {
  const given = objectAt(raw, 'choices')
  const choices = asGameChoices(given)
  for (const key of ['homeRuns', 'runLimit'] as const) {
    if (Object.hasOwn(given, key) && choices[key] === undefined) {
      fail(`choices.${key}`)
    }
  }
  return choices
}

const pendingAt = (raw: unknown): PendingChoice[] => {
  if (!Array.isArray(raw)) return fail('pending', 'must be an array')
  const pending: PendingChoice[] = []
  for (const item of raw) {
    if (
      (item !== 'homeRuns' && item !== 'runLimit') ||
      pending.includes(item)
    ) {
      fail('pending')
    }
    pending.push(item as PendingChoice)
  }
  return pending
}

/**
 * A game's rules, strictly: every key is required, and a bad value is a
 * `TypeError` naming its path (`rules.stealing`, `homeRunLimit.away`,
 * `divisions.home.id`). The result shares nothing with `raw`.
 */
export function checkGameRulesForGame(raw: unknown): GameRulesForGame {
  const game = objectAt(raw, 'Game rules')
  const presetId = required(game, 'presetId', 'presetId')
  if (!isPresetId(presetId)) fail('presetId')
  const limits = objectAt(
    required(game, 'homeRunLimit', 'homeRunLimit'),
    'homeRunLimit'
  )
  const runsPerHalfInning = cleanRule(
    'runsPerHalfInning',
    required(game, 'runsPerHalfInning', 'runsPerHalfInning')
  )
  if (runsPerHalfInning === undefined) fail('runsPerHalfInning')
  const exhibition = required(game, 'exhibition', 'exhibition')
  if (typeof exhibition !== 'boolean') fail('exhibition')
  const divisions = objectAt(
    required(game, 'divisions', 'divisions'),
    'divisions'
  )
  return {
    presetId: presetId as PresetId,
    rules: cleanGameRules(required(game, 'rules', 'rules'), 'rules.'),
    homeRunLimit: {
      home: homeRunLimitAt(
        required(limits, 'home', 'homeRunLimit.home'),
        'homeRunLimit.home'
      ),
      away: homeRunLimitAt(
        required(limits, 'away', 'homeRunLimit.away'),
        'homeRunLimit.away'
      )
    },
    runsPerHalfInning: runsPerHalfInning as GameRules['runsPerHalfInning'],
    exhibition: exhibition as boolean,
    pending: pendingAt(required(game, 'pending', 'pending')),
    choices: choicesAt(required(game, 'choices', 'choices')),
    divisions: {
      home: divisionAt(
        required(divisions, 'home', 'divisions.home'),
        'divisions.home'
      ),
      away: divisionAt(
        required(divisions, 'away', 'divisions.away'),
        'divisions.away'
      )
    }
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

/** Baseball on both sides with no pair, choices or divisions: a fold's rules when it has no others. */
export const BASEBALL_GAME_RULES: GameRulesForGame = deepFreeze(
  rulesForGame({
    homeRules: { presetId: 'baseball', rules: PRESETS.baseball.rules },
    awayRules: { presetId: 'baseball', rules: PRESETS.baseball.rules }
  })
)
