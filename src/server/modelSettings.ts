import type { Kysely } from 'kysely'
import { sql } from 'kysely'

import { badRequest } from '../common/errors'
import {
  asModelSettingValue,
  DEFAULT_MODEL_SLUG,
  defaultModelSettings,
  MODEL_SETTINGS,
  type ModelFeature,
  type ModelSettings,
  type ModelSettingsAnswer,
  type SlugSetting,
  type StoredModelSettings
} from '../common/modelSettings'
import type { Database } from './db/database'
import type { AnthropicProvider } from './serverConfig'
import { ANTHROPIC_VERSION } from './tess/messagesApi'

/** Whom to ask about each feature's model; null for one with no key. */
export type ModelProviders = Record<ModelFeature, AnthropicProvider | null>

/** The `system_settings` key a setting is stored under. */
const rowKey = (key: string): string => `models.${key}`

/** How long Anthropic has to say whether it knows a slug. */
const CHECK_MS = 10_000

/** The settings as stored: null for one never set, or that does not read. */
async function storedModelSettings(
  db: Kysely<Database>
): Promise<StoredModelSettings> {
  const rows = await db
    .selectFrom('system_settings')
    .select(['key', 'value'])
    .where(
      'key',
      'in',
      MODEL_SETTINGS.map(({ key }) => rowKey(key))
    )
    .execute()
  const values = new Map(rows.map(row => [row.key, row.value]))
  return Object.fromEntries(
    MODEL_SETTINGS.map(setting => {
      try {
        return [
          setting.key,
          asModelSettingValue(setting, values.get(rowKey(setting.key)))
        ]
      } catch {
        return [setting.key, null]
      }
    })
  ) as StoredModelSettings
}

/**
 * The settings in effect. Read from the database each time, before each
 * recap attempt and each question to Tess, and never kept: a change is in
 * use at once on every worker.
 */
export async function modelSettings(
  db: Kysely<Database>
): Promise<ModelSettings> {
  const stored = await storedModelSettings(db)
  return Object.fromEntries(
    MODEL_SETTINGS.map(({ key }) => [
      key,
      stored[key] ?? defaultModelSettings[key]
    ])
  ) as ModelSettings
}

/** The settings as a node administrator reads them. */
export async function modelSettingsAnswer(
  db: Kysely<Database>,
  unchecked: ModelSettingsAnswer['unchecked'] = []
): Promise<ModelSettingsAnswer> {
  return {
    settings: await storedModelSettings(db),
    defaults: defaultModelSettings,
    unchecked
  }
}

/**
 * Asks Anthropic about a slug before it is stored. One it does not know, has
 * retired, or says cannot do what its feature asks is refused. Answers
 * whether Anthropic could be asked at all.
 */
async function checkSlug(
  setting: SlugSetting,
  slug: string,
  provider: AnthropicProvider | null,
  fetcher: typeof fetch
): Promise<boolean> {
  if (provider == null) return false
  let model: { lifecycle?: unknown; capabilities?: unknown }
  try {
    const response = await fetcher(
      `${provider.baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(slug)}`,
      {
        headers: {
          'x-api-key': provider.apiKey,
          'anthropic-version': ANTHROPIC_VERSION
        },
        signal: AbortSignal.timeout(CHECK_MS)
      }
    )
    if (response.status === 404) model = { lifecycle: 'unknown' }
    else if (!response.ok) return false
    else model = ((await response.json()) ?? {}) as typeof model
  } catch {
    // Out of reach, out of time, or an answer that does not read.
    return false
  }
  if (model.lifecycle === 'unknown' || model.lifecycle === 'retired')
    throw badRequest(
      `Anthropic ${model.lifecycle === 'retired' ? 'has retired' : 'does not know'} the model slug "${slug}". Enter an Anthropic model slug, such as ${DEFAULT_MODEL_SLUG}.`
    )
  const missing = setting.needs.filter(({ path }) => {
    const support = path.reduce<unknown>(
      (at, name) => (at as Record<string, unknown> | null | undefined)?.[name],
      model.capabilities
    )
    return (support as { supported?: unknown } | null)?.supported === false
  })
  if (missing.length > 0)
    throw badRequest(
      `The Anthropic model "${slug}" cannot be used for ${setting.label}: it lacks ${missing.map(({ name }) => name).join(' and ')}.`
    )
  return true
}

/**
 * Stores the settings given, null putting one back to its default, once
 * Anthropic has been asked about each slug that changes. Nothing is stored
 * when it refuses one.
 */
export async function changeModelSettings(
  db: Kysely<Database>,
  userId: string,
  update: Partial<StoredModelSettings>,
  providers: ModelProviders,
  fetcher: typeof fetch = fetch
): Promise<ModelSettingsAnswer> {
  const before = await storedModelSettings(db)
  const changed = MODEL_SETTINGS.filter(
    ({ key }) => update[key] !== undefined && update[key] !== before[key]
  )
  const unchecked = (
    await Promise.all(
      changed.map(async setting => {
        const slug = update[setting.key]
        if (setting.kind !== 'slug' || typeof slug !== 'string') return []
        const provider = providers[setting.feature]
        return (await checkSlug(setting, slug, provider, fetcher))
          ? []
          : [setting.key]
      })
    )
  ).flat()
  const cleared = changed.filter(({ key }) => update[key] === null)
  const set = changed.filter(({ key }) => update[key] !== null)
  await db.transaction().execute(async trx => {
    if (cleared.length > 0)
      await trx
        .deleteFrom('system_settings')
        .where(
          'key',
          'in',
          cleared.map(({ key }) => rowKey(key))
        )
        .execute()
    if (set.length > 0)
      await trx
        .insertInto('system_settings')
        .values(
          set.map(({ key }) => ({
            key: rowKey(key),
            value: JSON.stringify(update[key]),
            updated_by: userId
          }))
        )
        .onConflict(oc =>
          oc.column('key').doUpdateSet({
            value: sql`excluded.value`,
            updated_at: new Date(),
            updated_by: userId
          })
        )
        .execute()
  })
  return await modelSettingsAnswer(db, unchecked)
}
