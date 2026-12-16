import React, { useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GameRulesForGame } from '../../common/gameRules/forGame'
import {
  higherHomeRunLimit,
  lowerHomeRunLimit
} from '../../common/gameRules/pairs'
import type { GameChoices } from '../../common/gameRules/stored'
import type { GameRulesAnswer } from '../../common/servedGameRules'
import { lstrings, sprintf } from '../locales/strings'
import { ScoringDecisionSheet } from './EndGameConfirmation'
import { ScoringRadioRow } from './ScoringRadioRow'
import { ScoringButton, ScoringError } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'

type HomeRuns = NonNullable<GameChoices['homeRuns']>

export interface HomeRunRow {
  value: HomeRuns
  label: string
}

const limitText = (limit: number | null): string =>
  limit == null ? lstrings.scoring_rule_choice_no_limit : String(limit)

/**
 * The home-run rows a pending `homeRuns` choice offers, each labelled with
 * the limits it gives; while the choice is pending each team's limit is its
 * own. A row that gives the same limits as an earlier one is left out, so
 * equal limits leave one row.
 */
export function homeRunRows(
  rules: GameRulesForGame,
  teams: { home: string; away: string }
): HomeRunRow[] {
  const { home, away } = rules.homeRunLimit
  const given: Record<HomeRuns, { home: number | null; away: number | null }> =
    {
      own: { home, away },
      home: { home, away: home },
      lower: {
        home: lowerHomeRunLimit(home, away),
        away: lowerHomeRunLimit(home, away)
      },
      higher: {
        home: higherHomeRunLimit(home, away),
        away: higherHomeRunLimit(home, away)
      }
    }
  const rows: HomeRunRow[] = []
  const seen: Array<{ home: number | null; away: number | null }> = []
  for (const value of ['own', 'home', 'lower', 'higher'] as const) {
    const limits = given[value]
    if (
      seen.some(each => each.home === limits.home && each.away === limits.away)
    )
      continue
    seen.push(limits)
    rows.push({
      value,
      label:
        value === 'own'
          ? home === away
            ? sprintf(lstrings.scoring_rule_choice_both, limitText(home))
            : sprintf(
                lstrings.scoring_rule_choice_own,
                teams.home,
                limitText(home),
                teams.away,
                limitText(away)
              )
          : sprintf(
              lstrings[
                value === 'home'
                  ? 'scoring_rule_choice_home'
                  : value === 'lower'
                    ? 'scoring_rule_choice_lower'
                    : 'scoring_rule_choice_higher'
              ],
              limitText(limits.home)
            )
    })
  }
  return rows
}

/**
 * The questions a division pair leaves to game start, asked before the first
 * pitch: a tap marks an answer, and "Start with these rules" posts them all
 * at once, with the game's other choices, once every question has one.
 * Cancel posts nothing; the engine then refuses every pitch until they are
 * answered.
 */
export function RuleChoicesSheet({
  rules,
  teams,
  client,
  gameId,
  onClose,
  onAnswered
}: {
  rules: GameRulesForGame
  teams: { home: string; away: string }
  client: Pick<TeamStationClient, 'setGameRuleChoices'>
  gameId: string
  onClose: () => void
  onAnswered: (answer: GameRulesAnswer) => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const [answers, setAnswers] = useState<GameChoices>({})
  const [posting, setPosting] = useState(false)
  const [problem, setProblem] = useState<string>()
  const header = (title: string): React.ReactElement => (
    <Text
      accessibilityRole="header"
      style={{
        color: theme.scoringSurface.text,
        fontFamily: theme.boldTextFont,
        fontSize: 16
      }}
    >
      {title}
    </Text>
  )
  const answered = rules.pending.every(choice => answers[choice] != null)
  const start = (): void => {
    if (posting || !answered) return
    setPosting(true)
    setProblem(undefined)
    client
      .setGameRuleChoices(gameId, { ...rules.choices, ...answers })
      .then(onAnswered)
      .catch((error: unknown) => {
        setProblem(error instanceof Error ? error.message : String(error))
        setPosting(false)
      })
  }
  // The run limit the route would apply: the home chain's while the choice
  // is pending (an away chain's alone is not served, and reads "Run limit").
  const runs = rules.rules.runsPerHalfInning?.runs
  return (
    <ScoringDecisionSheet
      title={lstrings.scoring_rule_choices_title}
      onClose={onClose}
    >
      <View style={{ gap: 16 }}>
        {rules.pending.includes('homeRuns') && (
          <View testID="ruleChoiceHomeRuns">
            {header(lstrings.scoring_rule_choices_home_runs)}
            {homeRunRows(rules, teams).map(row => (
              <ScoringRadioRow
                key={row.value}
                label={row.label}
                checked={answers.homeRuns === row.value}
                disabled={posting}
                onPress={() => {
                  setAnswers(shown => ({ ...shown, homeRuns: row.value }))
                }}
              />
            ))}
          </View>
        )}
        {rules.pending.includes('runLimit') && (
          <View testID="ruleChoiceRunLimit">
            {header(lstrings.scoring_rule_choices_run_limit)}
            {[true, false].map(on => (
              <ScoringRadioRow
                key={String(on)}
                label={
                  !on
                    ? lstrings.scoring_rule_choice_no_run_limit
                    : runs == null
                      ? lstrings.scoring_rule_choices_run_limit
                      : sprintf(lstrings.scoring_rule_choice_run_limit, runs)
                }
                checked={answers.runLimit === on}
                disabled={posting}
                onPress={() => {
                  setAnswers(shown => ({ ...shown, runLimit: on }))
                }}
              />
            ))}
          </View>
        )}
        <ScoringError message={problem} />
        <ScoringButton
          label={lstrings.scoring_rule_choices_start}
          disabled={!answered || posting}
          onPress={start}
        />
      </View>
    </ScoringDecisionSheet>
  )
}
