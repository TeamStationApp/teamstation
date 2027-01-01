import type {
  GameRules,
  RuleSet,
  SoftballRules,
  SoftballSettings
} from '../../common/gameRules/types'
import { lstrings } from '../locales/strings'

/**
 * The three rule sets and softball's six settings as the app names them:
 * Game Rules, which edits them, and Game Settings, which only shows them.
 */

export const RULE_SET_NAMES: Readonly<Record<RuleSet, string>> = {
  baseball: lstrings.game_rules_set_baseball,
  usaSoftball: lstrings.game_rules_set_usa_softball,
  ipride: lstrings.game_rules_set_ipride
}

/** No limit, as a control holds it: a control's values are never null. */
const UNLIMITED = 'unlimited'
/** The highest limit − and + reach; a higher one stored keeps its own step. */
const MAX_LIMIT = 12

export interface SettingOption {
  id: string | number
  label: string
}

export interface GameRuleRow {
  key: keyof SoftballSettings
  label: string
  explanation: string
  control: 'stepper' | 'segment'
  /** What it can be set to, in order. */
  options: readonly SettingOption[]
}

const option = (id: string | number, label = String(id)): SettingOption => ({
  id,
  label
})

export const GAME_RULE_ROWS: readonly GameRuleRow[] = [
  {
    key: 'homeRunLimit',
    label: lstrings.game_rules_home_run_limit,
    explanation: lstrings.game_rules_home_run_limit_detail,
    control: 'stepper',
    options: [
      ...Array.from({ length: MAX_LIMIT + 1 }, (unused, limit) =>
        option(limit)
      ),
      option(UNLIMITED, lstrings.game_rules_unlimited)
    ]
  },
  {
    key: 'overLimit',
    label: lstrings.game_rules_over_limit,
    explanation: lstrings.game_rules_over_limit_detail,
    control: 'segment',
    options: [
      option('out', lstrings.game_rules_out),
      option('endsInning', lstrings.game_rules_over_limit_inning)
    ]
  },
  {
    key: 'twoStrikeFoul',
    label: lstrings.game_rules_two_strike_foul,
    explanation: lstrings.game_rules_two_strike_foul_detail,
    control: 'segment',
    options: [
      option('out', lstrings.game_rules_out),
      option('oneFree', lstrings.game_rules_foul_one_free)
    ]
  },
  {
    key: 'startCount',
    label: lstrings.game_rules_start_count,
    explanation: lstrings.game_rules_start_count_detail,
    control: 'segment',
    options: [option('1-1'), option('0-0')]
  },
  {
    key: 'fielders',
    label: lstrings.game_rules_fielders,
    explanation: lstrings.game_rules_fielders_detail,
    control: 'segment',
    options: [option(9), option(10)]
  },
  {
    key: 'missingBatter',
    label: lstrings.game_rules_missing_batter,
    explanation: lstrings.game_rules_missing_batter_detail,
    control: 'segment',
    options: [
      option('out', lstrings.game_rules_out),
      option('skipped', lstrings.game_rules_missing_batter_skipped)
    ]
  }
]

/** A setting's value as its control holds it. */
export const controlValue = (
  rules: SoftballRules,
  key: keyof SoftballSettings
): string | number => rules[key] ?? UNLIMITED

/** The setting a control's value stands for. */
export const settingOf = (value: string | number): string | number | null =>
  value === UNLIMITED ? null : value

/** A row's choices, with a stored limit past the last step among them. */
export function optionsFor(
  row: GameRuleRow,
  rules: SoftballRules
): readonly SettingOption[] {
  const value = controlValue(rules, row.key)
  if (row.options.some(({ id }) => id === value)) return row.options
  return [...row.options.slice(0, -1), option(value), ...row.options.slice(-1)]
}

/** A setting's value in words. */
export const settingText = (row: GameRuleRow, rules: SoftballRules): string => {
  const value = controlValue(rules, row.key)
  return row.options.find(({ id }) => id === value)?.label ?? String(value)
}

/** A rule set's name. */
export const ruleSetName = (rules: GameRules): string =>
  RULE_SET_NAMES[rules.set]
