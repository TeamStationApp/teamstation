import React from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { lstrings, sprintf } from '../../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { Badge, type BadgeTone } from '../Badge'
import { Button } from '../Button'
import { gameRuleMotion } from './gameRuleMotion'
import { settingRowStyles } from './settingRowStyles'

/**
 * Reset only fades, which Reduce Motion keeps as it is, so every rule shares
 * one set rather than each asking the system.
 */
const motion = gameRuleMotion(false)

/**
 * What a rule says under its row: where its value comes from (a compact
 * badge) and its rulebook reference on the first line, with Reset at the
 * end of it when the level overrides the rule; then a line explaining the
 * rule, and for a rule that cannot be changed here, why. Reset fades in and
 * out at the line's right end. On a rule that can be reset (`resettable`)
 * the line holds Reset's height whether it shows or not, so the rule never
 * grows; elsewhere the badge sits close to its value. The reference moves
 * under the badge when it is full.
 */
export function SettingRuleMeta({
  badge,
  explanation,
  reference,
  readOnlyHint,
  resettable = false,
  onReset,
  resetLabel
}: {
  badge: { label: string; tone: BadgeTone }
  explanation: string
  reference?: string
  readOnlyHint?: string
  /** Whether Reset can show here: an administrator's rule that can change. */
  resettable?: boolean
  onReset?: () => void
  /** The rule's name, for Reset's accessible name: `Reset Home run limit`. */
  resetLabel?: string
}): React.ReactElement {
  const theme = useTheme()
  const row = settingRowStyles(theme)
  const styles = getStyles(theme)
  return (
    <View style={styles.meta}>
      <View style={[styles.line, resettable && styles.resettable]}>
        <View style={styles.source}>
          <Badge compact label={badge.label} tone={badge.tone} />
          {reference != null && <Text style={styles.hint}>{reference}</Text>}
        </View>
        {onReset != null && (
          <Animated.View entering={motion.entering} exiting={motion.exiting}>
            <Button
              label={lstrings.game_rules_reset}
              accessibilityLabel={
                resetLabel == null
                  ? undefined
                  : sprintf(lstrings.game_rules_reset_named, resetLabel)
              }
              kind="text"
              compact
              textColor={theme.linkTextColor}
              style={styles.reset}
              onPress={onReset}
            />
          </Animated.View>
        )}
      </View>
      <Text style={row.subtitle}>{explanation}</Text>
      {readOnlyHint != null && <Text style={styles.hint}>{readOnlyHint}</Text>}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  meta: {
    gap: theme.rem(0.25),
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(0.75)
  },
  line: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5)
  },
  /** Holds Reset's 36 px (a compact Button), so the rule never grows. */
  resettable: { minHeight: 36 },
  source: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5)
  },
  /** The text button's label sits at the row's right edge, as a value does. */
  reset: { paddingHorizontal: 0 },
  hint: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  }
}))
