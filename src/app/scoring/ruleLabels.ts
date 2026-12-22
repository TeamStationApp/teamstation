import type { GameRules } from '../../common/gameRules/types'
import { rulesOf } from '../../common/scoring/gameRules'
import { countAfterPitch, type MoreAction } from '../../common/scoring/rules'
import type { GameState } from '../../common/scoring/state'
import type { StringKey } from '../locales/en_US'
import { lstrings, plural, sprintf } from '../locales/strings'

/**
 * The words the scoring screen shows for a game's rules: the All rules list,
 * grouped as `GameRules` declares its switches, the pitch buttons' faces and
 * the More menu's names where a rule renames a row.
 */

export interface RuleGroup {
  title: StringKey
  keys: ReadonlyArray<keyof GameRules>
}

/** Every switch, under the heading `types.ts` puts it, in its order there. */
export const RULE_GROUPS: readonly RuleGroup[] = [
  {
    title: 'scoring_rule_group_length',
    keys: [
      'scheduledInnings',
      'regulationAfter',
      'runAhead',
      'runAheadHomeAlwaysBats',
      'runsPerHalfInning',
      'forfeitScore',
      'tiesAllowed',
      'doubleForfeit'
    ]
  },
  {
    title: 'scoring_rule_group_home_runs',
    keys: ['homeRunLimit', 'overLimit', 'oneUp']
  },
  { title: 'scoring_rule_group_extra', keys: ['extraInningRunner'] },
  {
    title: 'scoring_rule_group_count',
    keys: [
      'startBalls',
      'startStrikes',
      'ballsForWalk',
      'strikesForOut',
      'twoStrikeFoul',
      'foulBuntOut',
      'droppedThirdStrike',
      'intentionalWalk',
      'walkIsLive',
      'walkBatterMayTakeSecond',
      'hitBatter',
      'ownBallStrikeWithTwoStrikes'
    ]
  },
  {
    title: 'scoring_rule_group_pitching',
    keys: [
      'infraction',
      'illegalPitchPenalty',
      'wildPitchPassedBall',
      'bunting',
      'sacrificeSlap'
    ]
  },
  {
    title: 'scoring_rule_group_running',
    keys: ['stealing', 'pickoffs', 'pitchOutOfPlay', 'outReasons']
  },
  {
    title: 'scoring_rule_group_lineup',
    keys: ['fielders', 'fullLineup', 'shortLineup']
  },
  {
    title: 'scoring_rule_group_stats',
    keys: [
      'eraInnings',
      'decisions',
      'winStarterInnings',
      'tiebreakerRunChargedToTeam',
      'foulOutIsStrikeout',
      'mba'
    ]
  }
]

const RULE_LABELS: Record<keyof GameRules, StringKey> = {
  scheduledInnings: 'scoring_rule_scheduled_innings',
  regulationAfter: 'scoring_rule_regulation_after',
  runAhead: 'scoring_rule_run_ahead',
  runAheadHomeAlwaysBats: 'scoring_rule_run_ahead_home_always_bats',
  runsPerHalfInning: 'scoring_rule_runs_per_half_inning',
  forfeitScore: 'scoring_rule_forfeit_score',
  tiesAllowed: 'scoring_rule_ties_allowed',
  doubleForfeit: 'scoring_rule_double_forfeit',
  homeRunLimit: 'scoring_rule_home_run_limit',
  overLimit: 'scoring_rule_over_limit',
  oneUp: 'scoring_rule_one_up',
  extraInningRunner: 'scoring_rule_extra_inning_runner',
  startBalls: 'scoring_rule_start_balls',
  startStrikes: 'scoring_rule_start_strikes',
  ballsForWalk: 'scoring_rule_balls_for_walk',
  strikesForOut: 'scoring_rule_strikes_for_out',
  twoStrikeFoul: 'scoring_rule_two_strike_foul',
  foulBuntOut: 'scoring_rule_foul_bunt_out',
  droppedThirdStrike: 'scoring_rule_dropped_third_strike',
  intentionalWalk: 'scoring_rule_intentional_walk',
  walkIsLive: 'scoring_rule_walk_is_live',
  walkBatterMayTakeSecond: 'scoring_rule_walk_batter_may_take_second',
  hitBatter: 'scoring_rule_hit_batter',
  ownBallStrikeWithTwoStrikes: 'scoring_rule_own_ball',
  infraction: 'scoring_rule_infraction',
  illegalPitchPenalty: 'scoring_rule_illegal_pitch_penalty',
  wildPitchPassedBall: 'scoring_rule_wild_pitch_passed_ball',
  bunting: 'scoring_rule_bunting',
  sacrificeSlap: 'scoring_rule_sacrifice_slap',
  stealing: 'scoring_rule_stealing',
  pickoffs: 'scoring_rule_pickoffs',
  pitchOutOfPlay: 'scoring_rule_pitch_out_of_play',
  outReasons: 'scoring_rule_out_reasons',
  fielders: 'scoring_rule_fielders',
  fullLineup: 'scoring_rule_full_lineup',
  shortLineup: 'scoring_rule_short_lineup',
  eraInnings: 'scoring_rule_era_innings',
  decisions: 'scoring_rule_decisions',
  winStarterInnings: 'scoring_rule_win_starter_innings',
  tiebreakerRunChargedToTeam: 'scoring_rule_tiebreaker_run_charged',
  foulOutIsStrikeout: 'scoring_rule_foul_out_is_strikeout',
  mba: 'scoring_rule_mba'
}

/** The words for each value a switch names, rather than counts. */
const VALUE_WORDS: Record<string, StringKey> = {
  lossForBoth: 'scoring_rule_loss_for_both',
  noResult: 'scoring_rule_no_result',
  out: 'scoring_rule_batter_out',
  inningEndingOut: 'scoring_rule_batter_out_inning_over',
  declared: 'scoring_rule_declared',
  fourPitches: 'scoring_rule_four_pitches',
  award: 'scoring_rule_award',
  awardUnlessNoAttempt: 'scoring_rule_award_unless_no_attempt',
  ballOrStrike: 'scoring_rule_ball_or_strike',
  balk: 'scoring_rule_balk',
  illegalPitch: 'scoring_rule_illegal_pitch',
  ballAndAdvance: 'scoring_rule_ball_and_advance',
  ballOnly: 'scoring_rule_ball_only',
  ballUnlessSwung: 'scoring_rule_ball_unless_swung',
  managerChoice: 'scoring_rule_manager_choice',
  oneBase: 'scoring_rule_one_base',
  none: 'scoring_rule_none',
  batPresent: 'scoring_rule_bat_present',
  automaticOut: 'scoring_rule_automatic_out',
  mlb: 'scoring_rule_mlb',
  ncaa: 'scoring_rule_ncaa',
  leftBaseEarly: 'scoring_rule_left_base_early',
  lookBack: 'scoring_rule_look_back',
  secondPlate: 'scoring_rule_second_plate'
}

/** A switch's name, as All rules heads its row. */
export const ruleLabel = (key: keyof GameRules): string =>
  lstrings[RULE_LABELS[key]]

const word = (value: string): string => {
  const key = Object.hasOwn(VALUE_WORDS, value) ? VALUE_WORDS[value] : null
  return key == null ? value : lstrings[key]
}

/** A switch's value, as All rules shows it beside its name. */
export function ruleValue<K extends keyof GameRules>(
  key: K,
  rules: GameRules
): string {
  const value: GameRules[keyof GameRules] = rules[key]
  if (typeof value === 'boolean')
    return value ? lstrings.scoring_rule_yes : lstrings.scoring_rule_no
  // Only the keys whose value is not a plain word or number have a case.
  // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
  switch (key) {
    case 'scheduledInnings':
    case 'homeRunLimit': {
      const limit =
        key === 'homeRunLimit' ? rules.homeRunLimit : rules.scheduledInnings
      return limit == null ? lstrings.scoring_rule_no_limit : String(limit)
    }
    case 'regulationAfter':
      return value == null
        ? lstrings.scoring_rule_none
        : sprintf(lstrings.scoring_rule_after_inning, value as number)
    case 'eraInnings':
      return rules.eraInnings == null
        ? lstrings.scoring_rule_era_default
        : String(rules.eraInnings)
    case 'pitchOutOfPlay':
      return value === 'none'
        ? lstrings.scoring_rule_no_award
        : word(value as string)
    case 'twoStrikeFoul': {
      const foul = rules.twoStrikeFoul
      if (foul === 'stays') return lstrings.scoring_rule_foul_stays
      if (foul === 'out') return lstrings.scoring_rule_foul_out
      return plural(
        foul.courtesyFouls,
        lstrings.scoring_rule_courtesy_foul,
        lstrings.scoring_rule_courtesy_fouls
      )
    }
    case 'runAhead':
      return rules.runAhead.length === 0
        ? lstrings.scoring_rule_none
        : rules.runAhead
            .map(step =>
              sprintf(
                lstrings.scoring_rule_run_ahead_step,
                step.lead,
                step.afterInning
              )
            )
            .join('; ')
    case 'runsPerHalfInning': {
      const limit = rules.runsPerHalfInning
      if (limit == null) return lstrings.scoring_rule_no_limit
      const runs =
        limit.innings === 'all'
          ? sprintf(lstrings.scoring_rule_runs, limit.runs)
          : sprintf(
              lstrings.scoring_rule_runs_in,
              limit.runs,
              limit.innings.join(', ')
            )
      return limit.exemptLastAndExtra
        ? sprintf(lstrings.scoring_rule_runs_exempt, runs)
        : runs
    }
    case 'forfeitScore':
      return sprintf(
        lstrings.scoring_rule_forfeit,
        rules.forfeitScore.winner,
        rules.forfeitScore.loser
      )
    case 'extraInningRunner':
      return rules.extraInningRunner == null
        ? lstrings.scoring_rule_none
        : sprintf(
            lstrings.scoring_rule_from_inning,
            rules.extraInningRunner.fromInning
          )
    case 'winStarterInnings':
      return rules.winStarterInnings == null
        ? lstrings.scoring_rule_none
        : sprintf(
            lstrings.scoring_rule_win_starter,
            rules.winStarterInnings.full,
            rules.winStarterInnings.shortGame
          )
    case 'outReasons':
      return rules.outReasons.length === 0
        ? lstrings.scoring_rule_none
        : rules.outReasons.map(word).join(', ')
  }
  return typeof value === 'number' ? String(value) : word(value as string)
}

/** The four pitch buttons, by the kind `PITCH_CONTROLS` names them. */
export type PitchButtonKind = 'ball' | 'called' | 'swing' | 'foul'

export interface PitchLabel {
  /** What the button is called: its accessibility label. */
  label: string
  /** The face drawn in place of the kind's own words, when a rule changes them. */
  face?: string
}

const BASEBALL_PITCH_LABELS: Readonly<Record<PitchButtonKind, PitchLabel>> = {
  ball: { label: 'Ball' },
  called: { label: 'Called Strike' },
  swing: { label: 'Swing and Miss' },
  foul: { label: 'Foul Ball' }
}

/**
 * What each pitch button is called now. With two strikes a foul that strikes
 * the batter out reads "Foul — Out", and one that spends a courtesy foul
 * reads "Free Foul"; otherwise every button keeps its Baseball name.
 */
export function pitchLabels(
  state: GameState
): Readonly<Record<PitchButtonKind, PitchLabel>> {
  const rules = rulesOf(state).rules
  const { strikes, courtesyFoulsUsed } = state.liveData.linescore
  const foul = countAfterPitch({ strikes, courtesyFoulsUsed }, 'F', rules)
  if (foul.detail === 'foulOut')
    return {
      ...BASEBALL_PITCH_LABELS,
      foul: {
        label: lstrings.scoring_pitch_foul_out,
        face: lstrings.scoring_control_foul_out
      }
    }
  if (foul.courtesyFoulUsed === true)
    return {
      ...BASEBALL_PITCH_LABELS,
      foul: {
        label: lstrings.scoring_pitch_courtesy_foul,
        face: lstrings.scoring_control_courtesy_foul
      }
    }
  return BASEBALL_PITCH_LABELS
}

/** The own-ball row, which the engine's `MoreAction` does not name. */
export const OWN_BALL = 'Batter Hit by Own Ball'

/**
 * A More menu row's name under the game's rules: a hit batter who takes a
 * ball or a strike rather than first base reads "Pitch Hit Batter".
 */
export function moreLabel(
  action: MoreAction | typeof OWN_BALL,
  rules: GameRules
): string {
  if (action === 'Hit by Pitch' && rules.hitBatter === 'ballOrStrike')
    return lstrings.scoring_more_pitch_hit_batter
  return action
}
