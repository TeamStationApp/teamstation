import {
  cleanSetting,
  isPlainObject,
  isRuleSet,
  ownValue,
  type RuleSet,
  SETTING_KEYS,
  type SoftballSettings
} from './types'

/** Whose home run limit a game takes when its teams play for two divisions. */
export const HOME_RUN_ANSWERS = ['own', 'home', 'lower', 'higher'] as const
export type HomeRunAnswer = (typeof HOME_RUN_ANSWERS)[number]

/** A league's setting for those games; `choose` asks at game start. */
export type BetweenDivisions = HomeRunAnswer | 'choose'
export const BETWEEN_DIVISIONS: readonly BetweenDivisions[] = Object.freeze([
  ...HOME_RUN_ANSWERS,
  'choose'
])

/** What one level sets, and nothing it doesn't. */
export interface StoredGameRules extends Partial<SoftballSettings> {
  set?: RuleSet
  /** Only a league's stored rules hold it. */
  betweenDivisions?: BetweenDivisions
}

export const isHomeRunAnswer = (raw: unknown): raw is HomeRunAnswer =>
  (HOME_RUN_ANSWERS as readonly unknown[]).includes(raw)

export const isBetweenDivisions = (raw: unknown): raw is BetweenDivisions =>
  (BETWEEN_DIVISIONS as readonly unknown[]).includes(raw)

/**
 * A level's stored rules, leniently: an unknown key and a bad value are
 * dropped. A null is kept only for the home run limit, where it lifts an
 * inherited one. Never throws.
 */
export function asStoredGameRules(raw: unknown): StoredGameRules {
  if (!isPlainObject(raw)) return {}
  const stored: Record<string, unknown> = {}
  const set = ownValue(raw, 'set')
  if (isRuleSet(set)) stored.set = set
  for (const key of SETTING_KEYS) {
    if (!Object.hasOwn(raw, key)) continue
    const value = cleanSetting(key, raw[key])
    if (value !== undefined) stored[key] = value
  }
  const between = ownValue(raw, 'betweenDivisions')
  if (isBetweenDivisions(between)) stored.betweenDivisions = between
  return stored
}
