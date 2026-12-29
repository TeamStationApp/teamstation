/**
 * Game Rules: the set a game is played under and, for softball, six
 * settings. Baseball has none, and the union says so: code that reads a
 * setting has asked for softball first. What comes with softball without a
 * setting (no steals, an illegal pitch for a balk) asks `isSoftball`.
 * Values are plain JSON.
 */

/** The levels that hold rules, outermost first; a team only in no league and no division. */
export type RuleLevel = 'league' | 'division' | 'team'

export type SoftballSet = 'usaSoftball' | 'ipride'
export type RuleSet = 'baseball' | SoftballSet

export interface SoftballSettings {
  /** Over-the-fence home runs a team may hit; null is no limit. */
  homeRunLimit: number | null
  /** What a home run over the limit is. */
  overLimit: 'out' | 'endsInning'
  /** A foul with two strikes: an out, or an out after one free foul. */
  twoStrikeFoul: 'out' | 'oneFree'
  startCount: '1-1' | '0-0'
  /** The fielders, and how many bat in a full lineup. */
  fielders: 9 | 10
  /** An empty spot in the lineup: an out, or passed over. */
  missingBatter: 'out' | 'skipped'
}

export type SoftballRules = { set: SoftballSet } & SoftballSettings
export type GameRules = { set: 'baseball' } | SoftballRules

export const RULE_SETS: readonly RuleSet[] = Object.freeze([
  'baseball',
  'usaSoftball',
  'ipride'
])

export const isRuleSet = (raw: unknown): raw is RuleSet =>
  (RULE_SETS as readonly unknown[]).includes(raw)

export const isSoftballSet = (set: RuleSet): set is SoftballSet =>
  set !== 'baseball'

export const isSoftball = (rules: GameRules): rules is SoftballRules =>
  rules.set !== 'baseball'

/** Cleans one value, or answers undefined when it is not valid. */
type Cleaner<T> = (raw: unknown) => T | undefined

export const isPlainObject = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw != null && !Array.isArray(raw)

/** A key's value only when it is the object's own, never its prototype's. */
export const ownValue = (raw: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(raw, key) ? raw[key] : undefined

const oneOf =
  <T extends string | number>(...values: T[]): Cleaner<T> =>
  raw =>
    (values as unknown[]).includes(raw) ? (raw as T) : undefined

/** Each setting's check, in the order the settings are listed. */
const CHECKS: {
  [K in keyof SoftballSettings]-?: Cleaner<SoftballSettings[K]>
} = {
  homeRunLimit: raw =>
    raw === null ||
    (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0)
      ? raw
      : undefined,
  overLimit: oneOf('out', 'endsInning'),
  twoStrikeFoul: oneOf('out', 'oneFree'),
  startCount: oneOf('1-1', '0-0'),
  fielders: oneOf<9 | 10>(9, 10),
  missingBatter: oneOf('out', 'skipped')
}

/** Every softball setting, in order. Cleaners read only these keys. */
export const SETTING_KEYS = Object.freeze(
  Object.keys(CHECKS) as Array<keyof SoftballSettings>
)

/** One setting's value, or undefined when it is not valid. */
export const cleanSetting = <K extends keyof SoftballSettings>(
  key: K,
  raw: unknown
): SoftballSettings[K] | undefined =>
  (CHECKS[key] as Cleaner<SoftballSettings[K]>)(raw)

/**
 * A complete set of rules, strictly: a missing setting or a bad value is a
 * `TypeError` naming it, after `path` (such as `rules.`). Unknown keys are
 * dropped, Baseball's settings among them, and the result shares nothing
 * with `raw`.
 */
export function cleanGameRules(raw: unknown, path = ''): GameRules {
  if (!isPlainObject(raw))
    throw new TypeError(
      `${path === '' ? 'Game rules' : path.slice(0, -1)} must be an object`
    )
  const set = ownValue(raw, 'set')
  if (!isRuleSet(set)) throw new TypeError(`${path}set is not valid`)
  if (!isSoftballSet(set)) return { set }
  const settings: Partial<Record<keyof SoftballSettings, unknown>> = {}
  for (const key of SETTING_KEYS) {
    if (!Object.hasOwn(raw, key))
      throw new TypeError(`${path}${key} is missing`)
    const value = cleanSetting(key, raw[key])
    if (value === undefined) throw new TypeError(`${path}${key} is not valid`)
    settings[key] = value
  }
  return { set, ...(settings as SoftballSettings) }
}

/** Freezes a constant and everything in it, an already frozen part's contents included. */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'object' && value != null && !seen.has(value)) {
    seen.add(value)
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item, seen)
  }
  return value
}
