import React, { useMemo } from 'react'
import { Text } from 'react-native'

import { type PlanPositionError, positionList } from '../../../common/gamePlan'
import { lstrings, sprintf } from '../../locales/strings'
import { useScoringSheetTheme } from '../scoringSheetTheme'
import { type PlanMessage, PlanMessages } from './PlanMessages'

/**
 * Each inning that is not a complete, unique field, in red: the required
 * positions nobody holds, then the positions two or more players hold. An
 * inning with nothing assigned, and a plan with no errors, show nothing.
 */
export function PlanPositionErrors({
  errors
}: {
  errors: readonly PlanPositionError[]
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const { danger } = theme.scoringSurface
  const { regularTextFont } = theme
  const messages = useMemo(() => {
    const line = (testID: string, words: string): PlanMessage => ({
      key: testID,
      words,
      testID,
      view: (
        <Text
          accessibilityRole="text"
          style={{
            color: danger,
            fontFamily: regularTextFont,
            fontSize: 14,
            lineHeight: 20
          }}
        >
          {words}
        </Text>
      )
    })
    return errors.flatMap(({ inning, missing, duplicated }) => [
      ...(missing.length === 0
        ? []
        : [
            line(
              `Plan position missing ${inning}`,
              sprintf(
                lstrings.plan_position_missing,
                inning,
                positionList(missing)
              )
            )
          ]),
      ...(duplicated.length === 0
        ? []
        : [
            line(
              `Plan position duplicate ${inning}`,
              sprintf(
                lstrings.plan_position_duplicate,
                inning,
                positionList(duplicated)
              )
            )
          ])
    ])
  }, [errors, danger, regularTextFont])
  return <PlanMessages testID="Plan position errors" messages={messages} />
}
