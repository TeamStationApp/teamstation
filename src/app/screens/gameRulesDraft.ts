import { type PresetId, PRESETS } from '../../common/gameRules/presets'
import {
  resolveGameRules,
  type RuleSource
} from '../../common/gameRules/resolve'
import type { StoredGameRules } from '../../common/gameRules/stored'
import { rulesSummary } from '../../common/gameRules/summary'
import { GAME_RULE_KEYS, type GameRules } from '../../common/gameRules/types'
import type { ServedGameRules } from '../../common/servedGameRules'
import type { BadgeTone } from '../components/Badge'
import { lstrings, sprintf } from '../locales/strings'

/**
 * The Game Rules screen's draft: what a level would store, and what each
 * switch shows while it is edited. The app knows only what the server
 * served for this level, not the rules of the levels above it, so a switch
 * whose value would come from above after an edit is pending until saved.
 * A league has no level above it, so its draft resolves on its own.
 */

/** The levels with a Game Rules screen. */
export type GameRulesLevel = 'league' | 'season' | 'division' | 'team'

/** What one switch shows: its value, where it comes from, and whether it waits on a save. */
export interface DraftRow<Key extends keyof GameRules = keyof GameRules> {
  value: GameRules[Key]
  source: RuleSource
  /** Its value would come from a level above once saved: it shows the saved one. */
  pending: boolean
}

export type DraftRows = { [Key in keyof GameRules]: DraftRow<Key> }

/** What a draft is read against: the level's saved answer and own rules. */
export interface DraftContext {
  saved: ServedGameRules
  own: StoredGameRules | null
  level: GameRulesLevel
}

const hasOverride = (
  stored: StoredGameRules | null | undefined,
  key: keyof GameRules
): boolean => stored?.overrides != null && Object.hasOwn(stored.overrides, key)

const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/** The draft as the level would store it: null when it holds neither a preset nor an override. */
export function storedForSave(draft: StoredGameRules): StoredGameRules | null {
  const stored: StoredGameRules = {}
  if (draft.preset != null) stored.preset = draft.preset
  if (draft.overrides != null && Object.keys(draft.overrides).length > 0)
    stored.overrides = { ...draft.overrides }
  return stored.preset == null && stored.overrides == null ? null : stored
}

/** Whether two stored sets are the same, an empty one and null alike. */
export function sameStored(
  a: StoredGameRules | null | undefined,
  b: StoredGameRules | null | undefined
): boolean {
  const left = a == null ? null : storedForSave(a)
  const right = b == null ? null : storedForSave(b)
  if (left == null || right == null) return left === right
  if (left.preset !== right.preset) return false
  const ours = left.overrides ?? {}
  const theirs = right.overrides ?? {}
  const keys = Object.keys(ours) as Array<keyof GameRules>
  return (
    keys.length === Object.keys(theirs).length &&
    keys.every(
      key => Object.hasOwn(theirs, key) && sameValue(ours[key], theirs[key])
    )
  )
}

/** Each switch of the draft, as the screen shows it. */
export function draftRows(
  { saved, own, level }: DraftContext,
  draft: StoredGameRules
): DraftRows {
  if (level === 'league') {
    const resolved = resolveGameRules([
      { level: 'league', stored: storedForSave(draft) }
    ])
    return Object.fromEntries(
      GAME_RULE_KEYS.map(key => [
        key,
        {
          value: resolved.rules[key],
          source: resolved.source[key],
          pending: false
        }
      ])
    ) as unknown as DraftRows
  }
  const rows: Partial<Record<keyof GameRules, DraftRow>> = {}
  const savedRow = (key: keyof GameRules, pending: boolean): DraftRow => ({
    value: saved.rules[key],
    source: saved.source[key],
    pending
  })
  for (const key of GAME_RULE_KEYS) {
    const source = saved.source[key]
    if (hasOverride(draft, key)) {
      rows[key] = {
        value: draft.overrides![key] as GameRules[typeof key],
        source: { level, kind: 'override' },
        pending: false
      }
    } else if (source.kind === 'override' && source.level !== level) {
      rows[key] = savedRow(key, false)
    } else if (draft.preset != null) {
      rows[key] = hasOverride(own, key)
        ? savedRow(key, true)
        : {
            value: PRESETS[draft.preset].rules[key],
            source: { level, kind: 'preset' },
            pending: false
          }
    } else if (source.level === level) {
      rows[key] = savedRow(key, true)
    } else {
      rows[key] = savedRow(key, false)
    }
  }
  return rows as DraftRows
}

/** The preset the rows start from: the draft's, else the one served. */
export function draftPresetId(
  { saved, level }: DraftContext,
  draft: StoredGameRules
): PresetId {
  if (draft.preset != null) return draft.preset
  return level === 'league' ? 'baseball' : saved.presetId
}

/** The summary of the rows' values, and whether some wait on a save. */
export function draftSummary(rows: DraftRows): {
  summary: string
  pending: boolean
} {
  const rules = Object.fromEntries(
    GAME_RULE_KEYS.map(key => [key, rows[key].value])
  ) as unknown as GameRules
  return {
    summary: rulesSummary(rules),
    pending: GAME_RULE_KEYS.some(key => rows[key].pending)
  }
}

/** The preset a level names, or Inherit (null), which keeps its overrides. */
export function withPreset(
  draft: StoredGameRules,
  presetId: PresetId | null
): StoredGameRules {
  const next: StoredGameRules = { ...draft }
  if (presetId == null) delete next.preset
  else next.preset = presetId
  return next
}

/**
 * Sets one switch. Choosing the value the row shows without it drops the
 * override instead, but only where that row would not be pending: a pending
 * row shows only the last saved value, so a saved override changed and
 * changed back is kept.
 */
export function withOverride<Key extends keyof GameRules>(
  context: DraftContext,
  draft: StoredGameRules,
  key: Key,
  value: GameRules[Key]
): StoredGameRules {
  const without = withoutOverride(draft, key)
  const row = draftRows(context, without)[key]
  if (!row.pending && sameValue(row.value, value)) return without
  return { ...draft, overrides: { ...draft.overrides, [key]: value } }
}

/** One row's Reset: the level's override of it is cleared. */
export function withoutOverride(
  draft: StoredGameRules,
  key: keyof GameRules
): StoredGameRules {
  if (!hasOverride(draft, key)) return draft
  const overrides = Object.fromEntries(
    Object.entries(draft.overrides ?? {}).filter(([named]) => named !== key)
  ) as Partial<GameRules>
  const next: StoredGameRules = { ...draft, overrides }
  if (Object.keys(overrides).length === 0) delete next.overrides
  return next
}

/** Reset to rule set: every override goes, the preset stays. */
export function withoutOverrides(draft: StoredGameRules): StoredGameRules {
  const next: StoredGameRules = { ...draft }
  delete next.overrides
  return next
}

const LEVEL_NAMES: Record<GameRulesLevel | 'game', string> = {
  league: lstrings.game_rules_level_league,
  season: lstrings.game_rules_level_season,
  division: lstrings.game_rules_level_division,
  team: lstrings.game_rules_level_team,
  game: lstrings.game_rules_level_game
}

const FAMILY_NAMES: Record<'baseball' | 'usaSoftball' | 'ipride', string> = {
  baseball: lstrings.game_rules_family_baseball,
  usaSoftball: lstrings.game_rules_family_usa_softball,
  ipride: lstrings.game_rules_family_ipride
}

/** A rule set's family, as its badge and the picker name it. */
export const familyName = (presetId: PresetId): string =>
  FAMILY_NAMES[PRESETS[presetId].family]

/**
 * A row's source badge: Custom and a pending row stand out (`honour`), every
 * other source is `neutral`.
 */
export function sourceBadge(
  row: Pick<DraftRow, 'source' | 'pending'>,
  level: GameRulesLevel,
  presetId: PresetId
): { label: string; tone: BadgeTone } {
  if (row.pending)
    return { label: lstrings.game_rules_badge_pending, tone: 'honour' }
  const { source } = row
  if (source.kind === 'default' || source.level == null)
    return { label: lstrings.game_rules_family_baseball, tone: 'neutral' }
  if (source.level === level)
    return source.kind === 'override'
      ? { label: lstrings.game_rules_badge_custom, tone: 'honour' }
      : { label: familyName(presetId), tone: 'neutral' }
  return {
    label: sprintf(
      lstrings.game_rules_badge_inherited,
      LEVEL_NAMES[source.level]
    ),
    tone: 'neutral'
  }
}

/**
 * The settings row's line: `iPride · Division C — from League`, `— set
 * here` when this level names the preset, or `Baseball — default`.
 */
export function gameRulesRowLabel(
  served: ServedGameRules,
  level: GameRulesLevel
): string {
  const named = GAME_RULE_KEYS.map(key => served.source[key]).find(
    source => source.kind === 'preset' && source.level != null
  )?.level
  const label = PRESETS[served.presetId].label
  if (named == null)
    return served.presetId === 'baseball'
      ? lstrings.game_rules_row_default
      : sprintf(lstrings.game_rules_row_set_here, label)
  return named === level
    ? sprintf(lstrings.game_rules_row_set_here, label)
    : sprintf(lstrings.game_rules_row_from, label, LEVEL_NAMES[named])
}
