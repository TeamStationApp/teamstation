/**
 * Which Anthropic models the node uses, and how much context Tess gets: a
 * node administrator's settings. `MODEL_SETTINGS` drives everything made of
 * them (what may be stored, the API and its document, the fields on Node
 * administration), so another is one entry here and the line that reads it.
 */

export const DEFAULT_MODEL_SLUG = 'claude-sonnet-5-6'
export const MODEL_SLUG_MAX = 100
/** What an Anthropic model slug is made of. */
export const MODEL_SLUG_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:@-]*$'
/**
 * The least leaves Tess's instructions, her tools and her answer well inside
 * what she may hold before her conversation is made shorter.
 */
export const CONTEXT_TOKENS_MIN = 100_000
export const CONTEXT_TOKENS_MAX = 1_000_000

/** Something a model must be able to do, and where Anthropic says it can. */
export interface ModelNeed {
  /** The way to it in the `capabilities` of `GET /v1/models/{id}`. */
  path: readonly string[]
  name: string
}

export const MODEL_SETTINGS = [
  {
    key: 'tessSlug',
    label: 'AI chatbot Anthropic model slug (Tess)',
    kind: 'slug',
    default: DEFAULT_MODEL_SLUG,
    /** Whose key asks Anthropic about it. */
    feature: 'tess',
    needs: [
      { path: ['effort', 'high'], name: 'high effort' },
      { path: ['thinking', 'types', 'adaptive'], name: 'adaptive thinking' }
    ]
  },
  {
    key: 'tessContextTokens',
    label: 'AI chatbot context size in tokens (Tess)',
    kind: 'tokens',
    default: 200_000
  },
  {
    key: 'recapSlug',
    label: 'Game recap Anthropic model slug',
    kind: 'slug',
    default: DEFAULT_MODEL_SLUG,
    feature: 'recap',
    needs: [
      { path: ['effort', 'medium'], name: 'medium effort' },
      { path: ['structured_outputs'], name: 'structured output' }
    ]
  }
] as const satisfies ReadonlyArray<
  { key: string; label: string } & (
    | {
        kind: 'slug'
        default: string
        feature: string
        needs: readonly ModelNeed[]
      }
    | { kind: 'tokens'; default: number }
  )
>

export type ModelSetting = (typeof MODEL_SETTINGS)[number]
export type SlugSetting = Extract<ModelSetting, { kind: 'slug' }>
export type ModelFeature = SlugSetting['feature']
type ValueOf<S> = S extends { kind: 'slug' } ? string : number

/** Every setting, as in effect. */
export type ModelSettings = {
  [S in ModelSetting as S['key']]: ValueOf<S>
}
/** Every setting as stored: null where the default is in effect. */
export type StoredModelSettings = {
  [K in keyof ModelSettings]: ModelSettings[K] | null
}

/** What `GET` and `PUT /node/model-settings` answer. */
export interface ModelSettingsAnswer {
  settings: StoredModelSettings
  defaults: ModelSettings
  /** The slugs this save stored though Anthropic could not be asked. */
  unchecked: Array<SlugSetting['key']>
}

/** The settings, each made by `each`. */
function every<T>(
  each: (setting: ModelSetting) => T
): Record<ModelSetting['key'], T> {
  return Object.fromEntries(
    MODEL_SETTINGS.map(setting => [setting.key, each(setting)])
  ) as Record<ModelSetting['key'], T>
}

export const defaultModelSettings = every(
  setting => setting.default
) as ModelSettings

/** The label a setting has on Node administration. */
export function modelSettingLabel(key: ModelSetting['key']): string {
  return MODEL_SETTINGS.find(setting => setting.key === key)!.label
}

const slugPattern = new RegExp(MODEL_SLUG_PATTERN)

/** One setting's value, or an error saying what it takes. */
export function asModelSettingValue(
  setting: ModelSetting,
  raw: unknown
): string | number {
  if (setting.kind === 'slug') {
    const slug = typeof raw === 'string' ? raw.trim() : ''
    if (slug.length > MODEL_SLUG_MAX || !slugPattern.test(slug))
      throw new TypeError(
        `${setting.label} takes an Anthropic model slug, such as ${DEFAULT_MODEL_SLUG}`
      )
    return slug
  }
  if (
    !Number.isInteger(raw) ||
    Number(raw) < CONTEXT_TOKENS_MIN ||
    Number(raw) > CONTEXT_TOKENS_MAX
  )
    throw new TypeError(
      `${setting.label} takes a whole number from ${grouped(CONTEXT_TOKENS_MIN)} to ${grouped(CONTEXT_TOKENS_MAX)}`
    )
  return Number(raw)
}

/** 200000 as "200,000", in every locale. */
function grouped(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+$)/g, ',')
}

/** What a field shows for a value: nothing for null. */
export function modelSettingText(value: string | number | null): string {
  return typeof value === 'number' ? grouped(value) : (value ?? '')
}

/** What a field's text sets, or an error: null, the default, when empty. */
export function modelSettingOf(
  setting: ModelSetting,
  text: string
): string | number | null {
  const typed = text.trim()
  if (typed === '') return null
  return asModelSettingValue(
    setting,
    setting.kind === 'tokens' ? Number(typed.replace(/,/g, '')) : typed
  )
}

function objectOf(raw: unknown): Record<string, unknown> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError('Expected the model settings as an object')
  return raw as Record<string, unknown>
}

/** Any of the settings to change; null puts one back to its default. */
export function asModelSettingsUpdate(
  raw: unknown
): Partial<StoredModelSettings> {
  return Object.fromEntries(
    Object.entries(objectOf(raw)).map(([key, value]) => {
      const setting = MODEL_SETTINGS.find(each => each.key === key)
      if (setting == null) throw new TypeError(`${key} is not a model setting`)
      return [key, value === null ? null : asModelSettingValue(setting, value)]
    })
  )
}

/** The answer, as an app reads it: a setting it does not know is left out. */
export function asModelSettingsAnswer(raw: unknown): ModelSettingsAnswer {
  const { settings, defaults, unchecked } = objectOf(raw)
  const stored = objectOf(settings)
  const standing = objectOf(defaults)
  if (!Array.isArray(unchecked))
    throw new TypeError('Expected the unchecked slugs as a list')
  return {
    settings: every(setting =>
      stored[setting.key] == null
        ? null
        : asModelSettingValue(setting, stored[setting.key])
    ) as StoredModelSettings,
    defaults: every(setting =>
      asModelSettingValue(setting, standing[setting.key])
    ) as ModelSettings,
    unchecked: MODEL_SETTINGS.flatMap(setting =>
      setting.kind === 'slug' && unchecked.includes(setting.key)
        ? [setting.key]
        : []
    )
  }
}
