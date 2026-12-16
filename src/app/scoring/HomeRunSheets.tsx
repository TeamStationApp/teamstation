import React, { useState } from 'react'
import { Text, View } from 'react-native'

import { ordinal } from '../../common/scoring/lineup'
import type { HomeRunKind } from '../../common/scoring/rules'
import { lstrings, sprintf } from '../locales/strings'
import { ScoringDecisionSheet } from './EndGameConfirmation'
import { ScoringRadioRow } from './ScoringRadioRow'
import { ScoringButton } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'

/**
 * Over the fence or inside the park, asked once a home run's landing is down
 * where the batting team has a home-run limit: the landing's kind is marked,
 * a tap on the other marks it instead, and Confirm says it. Cancel goes back
 * to the In Play menu.
 */
export function HomeRunKindSheet({
  kind,
  onConfirm,
  onCancel
}: {
  /** The kind the landing gave. */
  kind: HomeRunKind
  onConfirm: (kind: HomeRunKind) => void
  onCancel: () => void
}): React.ReactElement {
  const [picked, setPicked] = useState(kind)
  return (
    <ScoringDecisionSheet
      title={lstrings.scoring_home_run_kind_title}
      onClose={onCancel}
    >
      <View style={{ gap: 12 }}>
        <View>
          {(['out-of-park', 'in-park'] as const).map(each => (
            <ScoringRadioRow
              key={each}
              label={
                each === 'out-of-park'
                  ? lstrings.scoring_home_run_over_fence
                  : lstrings.scoring_home_run_inside_park
              }
              checked={picked === each}
              onPress={() => {
                setPicked(each)
              }}
            />
          ))}
        </View>
        <ScoringButton
          label={lstrings.scoring_home_run_kind_confirm}
          onPress={() => {
            onConfirm(picked)
          }}
        />
      </View>
    </ScoringDecisionSheet>
  )
}

/** "4th home run — over the limit of 3. Batter out, inning over." */
export function overLimitSentence(
  homeRuns: number,
  limit: number,
  overLimit: 'out' | 'inningEndingOut'
): string {
  return sprintf(
    overLimit === 'inningEndingOut'
      ? lstrings.scoring_home_run_over_limit_inning
      : lstrings.scoring_home_run_over_limit_out,
    ordinal(homeRuns + 1),
    limit
  )
}

/**
 * A home run over the fence that passes the batting team's limit: what the
 * rules make of it, and Confirm Home Run; Cancel goes back to the menu.
 */
export function OverLimitConfirmation({
  homeRuns,
  limit,
  overLimit,
  onConfirm,
  onCancel
}: {
  /** The team's home runs over the fence before this one. */
  homeRuns: number
  limit: number
  overLimit: 'out' | 'inningEndingOut'
  onConfirm: () => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  return (
    <ScoringDecisionSheet
      title={lstrings.scoring_home_run_kind_title}
      onClose={onCancel}
    >
      <View style={{ gap: 12 }}>
        <Text
          style={{
            color: theme.scoringSurface.text,
            fontFamily: theme.regularTextFont
          }}
        >
          {overLimitSentence(homeRuns, limit, overLimit)}
        </Text>
        <ScoringButton
          label={lstrings.scoring_home_run_confirm}
          onPress={onConfirm}
        />
      </View>
    </ScoringDecisionSheet>
  )
}
