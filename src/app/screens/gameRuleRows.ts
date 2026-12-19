import type {
  GameRules,
  OutReason,
  RunAheadStep,
  RunsPerHalfInning
} from '../../common/gameRules/types'
import type { StringKey } from '../locales/en_US'
import { lstrings, sprintf } from '../locales/strings'

/**
 * How the Game Rules screen shows each switch: its section (A–F, as the
 * product doc groups them), its name and one-line explanation, and the
 * control that sets it. A control holds a string or a number; a nullable or
 * union value is mapped to and from one (`toControl`, `fromControl`). The
 * switches whose values are structured are read-only here.
 */

export type GameRuleSection = 'A' | 'B' | 'C' | 'D' | 'E' | 'F'

export const GAME_RULE_SECTIONS: readonly GameRuleSection[] = [
  'A',
  'B',
  'C',
  'D',
  'E',
  'F'
]

export const SECTION_TITLES: Record<GameRuleSection, string> = {
  A: lstrings.game_rules_section_a,
  B: lstrings.game_rules_section_b,
  C: lstrings.game_rules_section_c,
  D: lstrings.game_rules_section_d,
  E: lstrings.game_rules_section_e,
  F: lstrings.game_rules_section_f
}

/** A value a control holds. */
export type ControlValue = string | number

export interface ControlOption {
  id: ControlValue
  label: string
}

export interface GameRuleRow {
  key: keyof GameRules
  section: GameRuleSection
  label: string
  explanation: string
  control: 'toggle' | 'stepper' | 'segment' | 'choice' | 'readOnly'
  /** A segment's or a choice's options, given the value shown (so a stored odd one is offered). */
  options?: (shown: ControlValue) => ControlOption[]
  /** A stepper's steps, in order, the shown value among them. */
  steps?: (shown: ControlValue) => ControlValue[]
  /** A control value as the row says it. */
  formatControl?: (value: ControlValue) => string
  /** The switch's value as words. */
  format: (value: unknown) => string
  toControl: (value: unknown) => ControlValue
  fromControl: (value: ControlValue) => unknown
}

const s = (key: StringKey): string => lstrings[key]

/** Every whole number from `min` to `max`. */
const span = (min: number, max: number): number[] =>
  Array.from({ length: max - min + 1 }, (unused, i) => min + i)

/**
 * The steps of a run of numbers with words before (`before`) or after
 * (`after`) it, the shown value added in order when it lies outside.
 */
export function stepsWith(
  numbers: number[],
  shown: ControlValue,
  before: string[] = [],
  after: string[] = []
): ControlValue[] {
  const run =
    typeof shown === 'number' && !numbers.includes(shown)
      ? [...numbers, shown].sort((a, b) => a - b)
      : numbers
  return [...before, ...run, ...after]
}

const onOff = (value: unknown): string =>
  value === true ? s('game_rules_on') : s('game_rules_off')

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13
  const suffix = teen
    ? 'th'
    : n % 10 === 1
      ? 'st'
      : n % 10 === 2
        ? 'nd'
        : n % 10 === 3
          ? 'rd'
          : 'th'
  return `${n}${suffix}`
}

const identity = (value: unknown): ControlValue => value as ControlValue

const toggle = (
  key: keyof GameRules,
  section: GameRuleSection,
  label: StringKey,
  explanation: StringKey
): GameRuleRow => ({
  key,
  section,
  label: s(label),
  explanation: s(explanation),
  control: 'toggle',
  format: onOff,
  // A toggle's value is a boolean; the control holds 1 or 0.
  toControl: value => (value === true ? 1 : 0),
  fromControl: value => value === 1
})

const count = (
  key: keyof GameRules,
  section: GameRuleSection,
  label: StringKey,
  explanation: StringKey,
  min: number,
  max: number
): GameRuleRow => ({
  key,
  section,
  label: s(label),
  explanation: s(explanation),
  control: 'stepper',
  steps: shown => stepsWith(span(min, max), shown),
  format: value => String(value),
  toControl: identity,
  fromControl: value => value
})

/** A number or null, null a word at the start of the run (`Default`). */
const nullableCount = (
  key: keyof GameRules,
  section: GameRuleSection,
  label: StringKey,
  explanation: StringKey,
  min: number,
  max: number
): GameRuleRow => {
  const word = s('game_rules_default')
  const format = (value: unknown): string =>
    typeof value === 'number' ? String(value) : word
  return {
    key,
    section,
    label: s(label),
    explanation: s(explanation),
    control: 'stepper',
    steps: shown => stepsWith(span(min, max), shown, ['default']),
    formatControl: format,
    format,
    toControl: value => (value == null ? 'default' : (value as number)),
    fromControl: value => (value === 'default' ? null : value)
  }
}

const options =
  <Id extends ControlValue>(entries: Array<[Id, StringKey]>) =>
  (): ControlOption[] =>
    entries.map(([id, label]) => ({ id, label: s(label) }))

const labelled =
  (entries: Array<[ControlValue, StringKey]>) =>
  (value: unknown): string =>
    s(entries.find(([id]) => id === value)?.[1] ?? 'game_rules_off')

const choiceOf = (
  key: keyof GameRules,
  section: GameRuleSection,
  control: 'segment' | 'choice',
  label: StringKey,
  explanation: StringKey,
  entries: Array<[ControlValue, StringKey]>
): GameRuleRow => ({
  key,
  section,
  label: s(label),
  explanation: s(explanation),
  control,
  options: options(entries),
  format: labelled(entries),
  toControl: identity,
  fromControl: value => value
})

const readOnly = (
  key: keyof GameRules,
  section: GameRuleSection,
  label: StringKey,
  explanation: StringKey,
  format: (value: unknown) => string
): GameRuleRow => ({
  key,
  section,
  label: s(label),
  explanation: s(explanation),
  control: 'readOnly',
  format,
  toControl: value => JSON.stringify(value),
  fromControl: value => JSON.parse(String(value)) as unknown
})

const OUT_REASONS: Record<OutReason, StringKey> = {
  leftBaseEarly: 'game_rules_out_left_early',
  lookBack: 'game_rules_out_look_back',
  secondPlate: 'game_rules_out_second_plate'
}

/** `20 after 3, 15 after 4, 10 after 5`, or Off. */
export const formatRunAhead = (value: unknown): string => {
  const steps = value as RunAheadStep[]
  return steps.length === 0
    ? s('game_rules_off')
    : steps
        .map(step =>
          sprintf(s('game_rules_run_ahead_step'), step.lead, step.afterInning)
        )
        .join(', ')
}

const formatRunsPerHalfInning = (value: unknown): string => {
  const limit = value as RunsPerHalfInning | null
  if (limit == null) return s('game_rules_off')
  const parts = [sprintf(s('game_rules_runs'), limit.runs)]
  if (limit.innings !== 'all')
    parts.push(sprintf(s('game_rules_in_innings'), limit.innings.join(', ')))
  if (limit.exemptLastAndExtra) parts.push(s('game_rules_not_last_or_extra'))
  return parts.join(', ')
}

const formatForfeit = (value: unknown): string => {
  const score = value as GameRules['forfeitScore']
  return `${score.winner}–${score.loser}`
}

const formatWinStarter = (value: unknown): string => {
  const innings = value as GameRules['winStarterInnings']
  return innings == null
    ? s('game_rules_off')
    : sprintf(s('game_rules_win_starter'), innings.full, innings.shortGame)
}

const formatOutReasons = (value: unknown): string => {
  const reasons = value as OutReason[]
  return reasons.length === 0
    ? s('game_rules_none')
    : reasons.map(reason => s(OUT_REASONS[reason])).join(', ')
}

const formatHomeRunLimit = (value: unknown): string =>
  typeof value === 'number' ? String(value) : s('game_rules_unlimited')

const formatExtraRunner = (value: unknown): string => {
  const inning =
    typeof value === 'number'
      ? value
      : value != null && typeof value === 'object'
        ? (value as { fromInning: number }).fromInning
        : null
  return inning == null
    ? s('game_rules_off')
    : sprintf(s('game_rules_from_inning'), ordinal(inning))
}

const TWO_STRIKE_FOUL: Array<[ControlValue, StringKey]> = [
  ['stays', 'game_rules_foul_stays'],
  ['out', 'game_rules_foul_out']
]

const foulControl = (value: unknown): ControlValue =>
  value === 'stays' || value === 'out'
    ? value
    : `courtesy${(value as { courtesyFouls: number }).courtesyFouls}`

const foulLabel = (control: ControlValue): string => {
  const named = TWO_STRIKE_FOUL.find(([id]) => id === control)
  if (named != null) return s(named[1])
  const fouls = Number(String(control).slice('courtesy'.length))
  return fouls === 1
    ? s('game_rules_foul_courtesy_one')
    : sprintf(s('game_rules_foul_courtesy'), fouls)
}

/** One row per switch, in each section's order. */
export const GAME_RULE_ROWS: readonly GameRuleRow[] = [
  // A. Game length and ending
  nullableCount(
    'scheduledInnings',
    'A',
    'game_rules_scheduled_innings',
    'game_rules_scheduled_innings_detail',
    3,
    9
  ),
  nullableCount(
    'regulationAfter',
    'A',
    'game_rules_regulation_after',
    'game_rules_regulation_after_detail',
    3,
    7
  ),
  readOnly(
    'runAhead',
    'A',
    'game_rules_run_ahead',
    'game_rules_run_ahead_detail',
    formatRunAhead
  ),
  toggle(
    'runAheadHomeAlwaysBats',
    'A',
    'game_rules_home_always_bats',
    'game_rules_home_always_bats_detail'
  ),
  readOnly(
    'runsPerHalfInning',
    'A',
    'game_rules_runs_per_half',
    'game_rules_runs_per_half_detail',
    formatRunsPerHalfInning
  ),
  {
    key: 'homeRunLimit',
    section: 'A',
    label: s('game_rules_home_run_limit'),
    explanation: s('game_rules_home_run_limit_detail'),
    control: 'stepper',
    steps: shown => stepsWith(span(0, 12), shown, [], ['unlimited']),
    formatControl: formatHomeRunLimit,
    format: formatHomeRunLimit,
    toControl: value => (value == null ? 'unlimited' : (value as number)),
    fromControl: value => (value === 'unlimited' ? null : value)
  },
  choiceOf(
    'overLimit',
    'A',
    'segment',
    'game_rules_over_limit',
    'game_rules_over_limit_detail',
    [
      ['out', 'game_rules_over_limit_out'],
      ['inningEndingOut', 'game_rules_over_limit_inning']
    ]
  ),
  toggle('oneUp', 'A', 'game_rules_one_up', 'game_rules_one_up_detail'),
  {
    key: 'extraInningRunner',
    section: 'A',
    label: s('game_rules_extra_runner'),
    explanation: s('game_rules_extra_runner_detail'),
    control: 'stepper',
    steps: shown => stepsWith(span(7, 10), shown, ['off']),
    formatControl: value =>
      value === 'off' ? s('game_rules_off') : formatExtraRunner(value),
    format: formatExtraRunner,
    toControl: value =>
      value == null ? 'off' : (value as { fromInning: number }).fromInning,
    fromControl: value =>
      value === 'off' ? null : { fromInning: value as number }
  },
  readOnly(
    'forfeitScore',
    'A',
    'game_rules_forfeit_score',
    'game_rules_forfeit_score_detail',
    formatForfeit
  ),
  toggle(
    'tiesAllowed',
    'A',
    'game_rules_ties_allowed',
    'game_rules_ties_allowed_detail'
  ),
  choiceOf(
    'doubleForfeit',
    'A',
    'segment',
    'game_rules_double_forfeit',
    'game_rules_double_forfeit_detail',
    [
      ['lossForBoth', 'game_rules_double_forfeit_loss'],
      ['noResult', 'game_rules_double_forfeit_none']
    ]
  ),
  // B. Count
  count(
    'startBalls',
    'B',
    'game_rules_start_balls',
    'game_rules_start_balls_detail',
    0,
    3
  ),
  count(
    'startStrikes',
    'B',
    'game_rules_start_strikes',
    'game_rules_start_strikes_detail',
    0,
    2
  ),
  count(
    'ballsForWalk',
    'B',
    'game_rules_balls_for_walk',
    'game_rules_balls_for_walk_detail',
    1,
    4
  ),
  count(
    'strikesForOut',
    'B',
    'game_rules_strikes_for_out',
    'game_rules_strikes_for_out_detail',
    1,
    3
  ),
  {
    key: 'twoStrikeFoul',
    section: 'B',
    label: s('game_rules_two_strike_foul'),
    explanation: s('game_rules_two_strike_foul_detail'),
    control: 'choice',
    options: shown => {
      const ids: ControlValue[] = ['stays', 'out', 'courtesy1', 'courtesy2']
      if (!ids.includes(shown)) ids.push(shown)
      return ids.map(id => ({ id, label: foulLabel(id) }))
    },
    format: value => foulLabel(foulControl(value)),
    toControl: foulControl,
    fromControl: value =>
      value === 'stays' || value === 'out'
        ? value
        : { courtesyFouls: Number(String(value).slice('courtesy'.length)) }
  },
  toggle(
    'foulBuntOut',
    'B',
    'game_rules_foul_bunt_out',
    'game_rules_foul_bunt_out_detail'
  ),
  toggle(
    'droppedThirdStrike',
    'B',
    'game_rules_dropped_third',
    'game_rules_dropped_third_detail'
  ),
  choiceOf(
    'intentionalWalk',
    'B',
    'segment',
    'game_rules_intentional_walk',
    'game_rules_intentional_walk_detail',
    [
      ['declared', 'game_rules_intentional_declared'],
      ['fourPitches', 'game_rules_intentional_pitches']
    ]
  ),
  toggle(
    'walkIsLive',
    'B',
    'game_rules_walk_live',
    'game_rules_walk_live_detail'
  ),
  choiceOf(
    'hitBatter',
    'B',
    'choice',
    'game_rules_hit_batter',
    'game_rules_hit_batter_detail',
    [
      ['award', 'game_rules_hit_batter_award'],
      ['awardUnlessNoAttempt', 'game_rules_hit_batter_attempt'],
      ['ballOrStrike', 'game_rules_hit_batter_ball']
    ]
  ),
  toggle(
    'ownBallStrikeWithTwoStrikes',
    'B',
    'game_rules_own_ball',
    'game_rules_own_ball_detail'
  ),
  // C. Pitching events
  choiceOf(
    'infraction',
    'C',
    'segment',
    'game_rules_infraction',
    'game_rules_infraction_detail',
    [
      ['balk', 'game_rules_infraction_balk'],
      ['illegalPitch', 'game_rules_infraction_illegal']
    ]
  ),
  choiceOf(
    'illegalPitchPenalty',
    'C',
    'choice',
    'game_rules_illegal_penalty',
    'game_rules_illegal_penalty_detail',
    [
      ['ballAndAdvance', 'game_rules_penalty_advance'],
      ['ballOnly', 'game_rules_penalty_ball'],
      ['ballUnlessSwung', 'game_rules_penalty_swung'],
      ['managerChoice', 'game_rules_penalty_manager']
    ]
  ),
  toggle(
    'wildPitchPassedBall',
    'C',
    'game_rules_wild_pitch',
    'game_rules_wild_pitch_detail'
  ),
  toggle('bunting', 'C', 'game_rules_bunting', 'game_rules_bunting_detail'),
  toggle(
    'sacrificeSlap',
    'C',
    'game_rules_sacrifice_slap',
    'game_rules_sacrifice_slap_detail'
  ),
  // D. Baserunning
  toggle('stealing', 'D', 'game_rules_stealing', 'game_rules_stealing_detail'),
  toggle('pickoffs', 'D', 'game_rules_pickoffs', 'game_rules_pickoffs_detail'),
  toggle(
    'walkBatterMayTakeSecond',
    'D',
    'game_rules_walk_second',
    'game_rules_walk_second_detail'
  ),
  choiceOf(
    'pitchOutOfPlay',
    'D',
    'segment',
    'game_rules_out_of_play',
    'game_rules_out_of_play_detail',
    [
      ['oneBase', 'game_rules_out_of_play_base'],
      ['none', 'game_rules_none']
    ]
  ),
  readOnly(
    'outReasons',
    'D',
    'game_rules_out_reasons',
    'game_rules_out_reasons_detail',
    formatOutReasons
  ),
  // E. Fielders and short-handed lineups
  {
    ...choiceOf(
      'fielders',
      'E',
      'segment',
      'game_rules_fielders',
      'game_rules_fielders_detail',
      []
    ),
    options: () => [9, 10, 11].map(id => ({ id, label: String(id) })),
    format: value => String(value)
  },
  count(
    'fullLineup',
    'E',
    'game_rules_full_lineup',
    'game_rules_full_lineup_detail',
    8,
    12
  ),
  choiceOf(
    'shortLineup',
    'E',
    'segment',
    'game_rules_short_lineup',
    'game_rules_short_lineup_detail',
    [
      ['batPresent', 'game_rules_short_bat_present'],
      ['automaticOut', 'game_rules_short_automatic_out']
    ]
  ),
  // F. Stats
  nullableCount(
    'eraInnings',
    'F',
    'game_rules_era_innings',
    'game_rules_era_innings_detail',
    5,
    9
  ),
  choiceOf(
    'decisions',
    'F',
    'segment',
    'game_rules_decisions',
    'game_rules_decisions_detail',
    [
      ['none', 'game_rules_none'],
      ['mlb', 'game_rules_decisions_mlb'],
      ['ncaa', 'game_rules_decisions_ncaa']
    ]
  ),
  readOnly(
    'winStarterInnings',
    'F',
    'game_rules_win_starter_label',
    'game_rules_win_starter_detail',
    formatWinStarter
  ),
  toggle(
    'tiebreakerRunChargedToTeam',
    'F',
    'game_rules_tiebreaker_run',
    'game_rules_tiebreaker_run_detail'
  ),
  toggle(
    'foulOutIsStrikeout',
    'F',
    'game_rules_foul_out_strikeout',
    'game_rules_foul_out_strikeout_detail'
  ),
  toggle('mba', 'F', 'game_rules_mba', 'game_rules_mba_detail')
]
