import React from 'react'
import { Text, View } from 'react-native'

import type { RunAheadStep } from '../../common/gameRules/types'
import type { GameState } from '../../common/scoring/state'
import { lstrings, sprintf } from '../locales/strings'
import { ScoringButton, ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'

/** Who leads by how much, and the step of the run-ahead rule it meets. */
export function runAheadSentence(state: GameState, step: RunAheadStep): string {
  const { away, home } = state.liveData.linescore.teams
  const { teams } = state.gameData
  return sprintf(
    lstrings.scoring_run_ahead_question,
    (away.runs > home.runs ? teams.away : teams.home).name,
    Math.abs(away.runs - home.runs),
    step.lead,
    step.afterInning
  )
}

/**
 * Asked when a lead meets the run-ahead rule: End Game ends it, Play On scores
 * on, and Cancel leaves it to be asked again after the next play. The umpire
 * decides, so nothing is refused.
 */
export function RunAheadSheet({
  session,
  step,
  onEndGame,
  onPlayOn,
  onCancel
}: {
  session: GameState
  step: RunAheadStep
  onEndGame: () => void
  onPlayOn: () => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  return (
    <ScoringSheet title={lstrings.scoring_run_ahead_title} onClose={onCancel}>
      <View style={{ gap: 12 }}>
        <Text
          style={{
            color: theme.scoringSurface.text,
            fontFamily: theme.regularTextFont
          }}
        >
          {runAheadSentence(session, step)}
        </Text>
        <ScoringButton
          label={lstrings.scoring_run_ahead_end}
          onPress={onEndGame}
        />
        <ScoringButton
          label={lstrings.scoring_run_ahead_play_on}
          onPress={onPlayOn}
          quiet
        />
      </View>
    </ScoringSheet>
  )
}
