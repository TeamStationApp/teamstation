import React, { useState } from 'react'
import { View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  type GameRulesForGame,
  type HomeRunLimits,
  homeRunLimits
} from '../../common/gameRules/forGame'
import {
  HOME_RUN_ANSWERS,
  type HomeRunAnswer
} from '../../common/gameRules/stored'
import type { GameRulesAnswer } from '../../common/servedGameRules'
import { SectionHeader } from '../components/SectionHeader'
import { lstrings, sprintf } from '../locales/strings'
import { EasedMessage } from './EasedMessage'
import { ScoringRadioRow } from './ScoringRadioRow'
import { ScoringButton, ScoringSheet } from './ScoringSheet'

/** Between the rows, the error line and the button under them. */
const GAP = 16

export interface HomeRunRow {
  value: HomeRunAnswer
  label: string
}

const limitText = (limit: number | null): string =>
  limit == null ? lstrings.scoring_rule_choice_no_limit : String(limit)

/**
 * The home-run rows a pending `homeRuns` choice offers, each labelled with
 * the limits it gives; while the choice is pending each team's limit is its
 * own. A row that gives the same limits as an earlier one is left out.
 */
export function homeRunRows(
  rules: GameRulesForGame,
  teams: { home: string; away: string }
): HomeRunRow[] {
  const rows: HomeRunRow[] = []
  const seen: HomeRunLimits[] = []
  for (const value of HOME_RUN_ANSWERS) {
    const limits = homeRunLimits(value, rules.homeRunLimit)
    if (
      seen.some(each => each.home === limits.home && each.away === limits.away)
    )
      continue
    seen.push(limits)
    rows.push({
      value,
      label:
        value === 'own'
          ? sprintf(
              lstrings.scoring_rule_choice_own,
              teams.home,
              limitText(limits.home),
              teams.away,
              limitText(limits.away)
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
 * The question a league leaves to game start, whose home run limit applies,
 * asked before the first pitch: a tap marks an answer and "Start with these
 * rules" posts it. Cancel posts nothing; the engine then refuses every pitch
 * until it is answered.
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
  client: Pick<TeamStationClient, 'answerHomeRunRule'>
  gameId: string
  onClose: () => void
  onAnswered: (answer: GameRulesAnswer) => void
}): React.ReactElement {
  const [answer, setAnswer] = useState<HomeRunAnswer>()
  const [posting, setPosting] = useState(false)
  const [problem, setProblem] = useState<string>()
  const start = (): void => {
    if (posting || answer == null) return
    setPosting(true)
    setProblem(undefined)
    client
      .answerHomeRunRule(gameId, answer)
      .then(onAnswered)
      .catch((error: unknown) => {
        setProblem(error instanceof Error ? error.message : String(error))
        setPosting(false)
      })
  }
  return (
    <ScoringSheet title={lstrings.scoring_rule_choices_title} onClose={onClose}>
      <View testID="ruleChoiceHomeRuns" style={{ marginBottom: GAP }}>
        <View accessibilityRole="header">
          <SectionHeader
            title={lstrings.scoring_rule_choices_home_runs}
            uppercase={false}
          />
        </View>
        {homeRunRows(rules, teams).map(row => (
          <ScoringRadioRow
            key={row.value}
            label={row.label}
            checked={answer === row.value}
            disabled={posting}
            onPress={() => {
              setAnswer(row.value)
            }}
          />
        ))}
      </View>
      <View style={{ gap: GAP }}>
        <EasedMessage message={problem} gapAfter={GAP} eases />
        <ScoringButton
          label={lstrings.scoring_rule_choices_start}
          disabled={answer == null || posting}
          onPress={start}
        />
      </View>
    </ScoringSheet>
  )
}
