import { SET_SETTINGS } from './sets'
import type { StoredGameRules } from './stored'
import {
  cleanSetting,
  type GameRules,
  isRuleSet,
  isSoftballSet,
  type RuleLevel,
  type RuleSet,
  SETTING_KEYS,
  type SoftballSettings
} from './types'

/** The level a rule comes from; null where no level sets it. */
export type RuleSource = RuleLevel | null

export interface ResolvedGameRules {
  rules: GameRules
  /** Where the set and, for softball, each setting comes from. */
  source: { set: RuleSource } & Partial<
    Record<keyof SoftballSettings, RuleSource>
  >
}

export interface StoredAtLevel {
  level: RuleLevel
  stored: StoredGameRules | null
}

/**
 * The rules a chain of levels comes to, listed outermost first (league,
 * then division). The innermost level that names a set decides it, Baseball
 * when none does. Under softball each setting is the innermost level's that
 * sets it, a null limit included, whichever level named the set; else the
 * set's own. Baseball reads no setting.
 */
export function resolveGameRules(
  levels: readonly StoredAtLevel[]
): ResolvedGameRules {
  let set: RuleSet = 'baseball'
  const source: ResolvedGameRules['source'] = { set: null }
  for (const { level, stored } of levels) {
    if (!isRuleSet(stored?.set)) continue
    set = stored.set
    source.set = level
  }
  if (!isSoftballSet(set)) return { rules: { set }, source }
  const settings: Record<keyof SoftballSettings, unknown> = {
    ...SET_SETTINGS[set]
  }
  for (const key of SETTING_KEYS) {
    source[key] = null
    for (const { level, stored } of levels) {
      if (stored == null || !Object.hasOwn(stored, key)) continue
      const value = cleanSetting(key, stored[key])
      if (value === undefined) continue
      settings[key] = value
      source[key] = level
    }
  }
  return { rules: { set, ...(settings as SoftballSettings) }, source }
}
