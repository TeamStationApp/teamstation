import {
  type ResolvedGameRules,
  resolveGameRules,
  type RuleSource,
  type StoredAtLevel
} from '../../common/gameRules/resolve'
import type { StoredGameRules } from '../../common/gameRules/stored'
import type { RuleLevel } from '../../common/gameRules/types'
import { sameJson } from '../../common/servedGameRules'
import type { BadgeTone } from '../components/Badge'
import { lstrings, sprintf } from '../locales/strings'
import { ruleSetName } from './gameRuleRows'

/** A level's own rules, as Game Rules edits them, and its league's. */
export interface LevelRules {
  own: StoredGameRules | null
  /** What a division's league stores; null elsewhere, or for nothing. */
  league: StoredGameRules | null
}

/** What a level's rules come to, resolved as the server resolves them. */
export function resolvedDraft(
  level: RuleLevel,
  { own, league }: LevelRules
): ResolvedGameRules {
  const levels: StoredAtLevel[] = [{ level, stored: own }]
  if (level === 'division') levels.unshift({ level: 'league', stored: league })
  return resolveGameRules(levels)
}

/** The draft with one rule the level's own. */
export const withRule = (
  draft: StoredGameRules,
  key: keyof StoredGameRules,
  value: unknown
): StoredGameRules => ({ ...draft, [key]: value })

/** Reset: the draft without its own value for a rule. */
export function withoutRule(
  draft: StoredGameRules,
  key: keyof StoredGameRules
): StoredGameRules {
  return Object.fromEntries(
    Object.entries(draft).filter(([name]) => name !== key)
  )
}

/** The draft as it is stored: null when it sets nothing. */
export const storedDraft = (draft: StoredGameRules): StoredGameRules | null =>
  Object.keys(draft).length === 0 ? null : draft

/** Whether two levels' own rules are the same, setting nothing and null alike. */
export const sameStored = (
  a: StoredGameRules | null,
  b: StoredGameRules | null
): boolean => sameJson(a ?? {}, b ?? {})

const LEVEL_NAMES: Record<RuleLevel, string> = {
  league: lstrings.game_rules_level_league,
  division: lstrings.game_rules_level_division,
  team: lstrings.game_rules_level_team
}

/** Where a rule comes from, as its badge says it: this level's own stands out. */
export function sourceBadge(
  source: RuleSource,
  level: RuleLevel
): { label: string; tone: BadgeTone } {
  if (source === level)
    return { label: lstrings.game_rules_badge_custom, tone: 'honour' }
  return {
    label: source == null ? lstrings.game_rules_default : LEVEL_NAMES[source],
    tone: 'neutral'
  }
}

/** The settings row's words: "iPride — from league", or "— set here". */
export function gameRulesRowLabel(
  { rules, source }: ResolvedGameRules,
  level: RuleLevel
): string {
  const name = ruleSetName(rules)
  if (source.set == null) return sprintf(lstrings.game_rules_row_default, name)
  return source.set === level
    ? sprintf(lstrings.game_rules_row_set_here, name)
    : sprintf(lstrings.game_rules_row_from_league, name)
}
