import React, { useMemo } from 'react'
import { Text, View } from 'react-native'

import type { PlanWarning } from '../../../common/planWarnings'
import { lstrings, sprintf } from '../../locales/strings'
import { useScoringSheetTheme } from '../scoringSheetTheme'
import { type PlanMessage, PlanMessages } from './PlanMessages'

/**
 * The plan's playing-time warnings, reds first: a red or yellow dot and the
 * warning. A team with rules and nothing to warn about is told so; one with
 * no rules sees nothing.
 */
export function PlanWarnings({
  warnings,
  rules
}: {
  warnings: readonly PlanWarning[]
  rules: boolean
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const { regularTextFont } = theme
  const messages = useMemo((): PlanMessage[] => {
    const text = {
      flex: 1,
      fontFamily: regularTextFont,
      fontSize: 14,
      lineHeight: 20
    }
    if (warnings.length === 0)
      return rules
        ? [
            {
              key: 'none',
              words: lstrings.plan_no_warnings,
              view: (
                <View style={{ flexDirection: 'row' }}>
                  <Text style={{ ...text, color: surface.mutedText }}>
                    {lstrings.plan_no_warnings}
                  </Text>
                </View>
              )
            }
          ]
        : []
    const kindOf = ({ rule, level }: PlanWarning): string => `${rule}|${level}`
    const kinds = warnings.map(kindOf)
    return warnings.map(warning => {
      const kind = kindOf(warning)
      // Two of a kind are told apart by their words.
      const alone = kinds.indexOf(kind) === kinds.lastIndexOf(kind)
      const red = warning.level === 'red'
      const color = red ? surface.danger : surface.badges.amber.text
      return {
        key: alone ? kind : `${kind}|${warning.message}`,
        words: warning.message,
        testID: `Plan warning ${warning.level} ${warning.rule}`,
        view: (
          <View
            accessible
            accessibilityRole="text"
            accessibilityLabel={sprintf(
              red ? lstrings.plan_warning_red : lstrings.plan_warning_yellow,
              warning.message
            )}
            style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                marginTop: 6,
                borderRadius: 4,
                backgroundColor: color
              }}
            />
            <Text style={{ ...text, color }}>{warning.message}</Text>
          </View>
        )
      }
    })
  }, [warnings, rules, surface, regularTextFont])
  return <PlanMessages testID="Plan warnings" messages={messages} />
}
