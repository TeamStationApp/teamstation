import { isPresetId, type PresetId } from './presets'
import {
  cleanRule,
  GAME_RULE_KEYS,
  type GameRules,
  isPlainObject,
  ownValue
} from './types'

/** Answers to the rule choices a division pair leaves to game start. */
export interface GameChoices {
  homeRuns?: 'own' | 'home' | 'lower' | 'higher'
  runLimit?: boolean
}

/** What one level stores: a preset to start from, and switches it sets. */
export interface StoredGameRules {
  preset?: PresetId
  overrides?: Partial<GameRules>
  /** Only a game's stored rules hold choices. */
  choices?: GameChoices
}

const HOME_RUN_CHOICES = ['own', 'home', 'lower', 'higher'] as const

/** Game choices, leniently: anything not a valid answer is dropped. */
export function asGameChoices(raw: unknown): GameChoices {
  const choices: GameChoices = {}
  if (!isPlainObject(raw)) return choices
  const homeRuns = ownValue(raw, 'homeRuns')
  if ((HOME_RUN_CHOICES as readonly unknown[]).includes(homeRuns)) {
    choices.homeRuns = homeRuns as GameChoices['homeRuns']
  }
  const runLimit = ownValue(raw, 'runLimit')
  if (typeof runLimit === 'boolean') choices.runLimit = runLimit
  return choices
}

/**
 * A level's stored rules, leniently: an unknown preset, an unknown switch
 * and a bad value are dropped, and empty overrides and choices are left out.
 * A null is kept only where the switch takes one (`homeRunLimit: null` lifts
 * an inherited limit). Never throws.
 */
export function asStoredGameRules(raw: unknown): StoredGameRules {
  const stored: StoredGameRules = {}
  if (!isPlainObject(raw)) return stored
  const preset = ownValue(raw, 'preset')
  if (isPresetId(preset)) stored.preset = preset
  const given = ownValue(raw, 'overrides')
  if (isPlainObject(given)) {
    const overrides: Partial<Record<keyof GameRules, unknown>> = {}
    for (const key of GAME_RULE_KEYS) {
      if (!Object.hasOwn(given, key)) continue
      const value = cleanRule(key, given[key])
      if (value !== undefined) overrides[key] = value
    }
    if (Object.keys(overrides).length > 0) {
      stored.overrides = overrides as Partial<GameRules>
    }
  }
  const choices = asGameChoices(ownValue(raw, 'choices'))
  if (Object.keys(choices).length > 0) stored.choices = choices
  return stored
}
