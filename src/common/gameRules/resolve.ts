import { isPresetId, type PresetId, PRESETS } from './presets'
import type { StoredGameRules } from './stored'
import {
  asGameRules,
  cleanRule,
  GAME_RULE_KEYS,
  type GameRules,
  type RuleLevel
} from './types'

/** Where a resolved switch came from. A default has no level. */
export interface RuleSource {
  level: RuleLevel | null
  kind: 'preset' | 'override' | 'default'
}

export interface ResolvedGameRules {
  presetId: PresetId
  rules: GameRules
  source: Record<keyof GameRules, RuleSource>
}

export interface StoredAtLevel {
  level: RuleLevel
  stored: StoredGameRules | null
}

/**
 * The rules a chain of levels comes to, listed outermost first (league,
 * season, division, team, game). The innermost level that names a preset
 * sets the base, Baseball when none does. Then each switch a level
 * overrides is taken from the innermost level that sets it, a null
 * included, whatever level named the preset. Choices play no part.
 */
export function resolveGameRules(
  levels: readonly StoredAtLevel[]
): ResolvedGameRules {
  let presetId: PresetId = 'baseball'
  let presetLevel: RuleLevel | null = null
  for (const { level, stored } of levels) {
    const preset = stored?.preset
    if (isPresetId(preset)) {
      presetId = preset
      presetLevel = level
    }
  }
  const rules = asGameRules(PRESETS[presetId].rules)
  const base = (): RuleSource =>
    presetLevel == null
      ? { level: null, kind: 'default' }
      : { level: presetLevel, kind: 'preset' }
  const source = Object.fromEntries(
    GAME_RULE_KEYS.map(key => [key, base()])
  ) as Record<keyof GameRules, RuleSource>
  for (const { level, stored } of levels) {
    const overrides = stored?.overrides
    if (overrides == null) continue
    for (const key of GAME_RULE_KEYS) {
      if (!Object.hasOwn(overrides, key)) continue
      const value = cleanRule(key, overrides[key])
      if (value === undefined) continue
      ;(rules as Record<keyof GameRules, unknown>)[key] = value
      source[key] = { level, kind: 'override' }
    }
  }
  return { presetId, rules, source }
}
