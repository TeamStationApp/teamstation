import React from 'react'
import { Text, View } from 'react-native'

import { lstrings, sprintf } from '../../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { Badge, type BadgeTone } from '../Badge'
import { Button } from '../Button'
import { InPlaceFade } from '../InPlaceFade'
import { Reveal } from '../Reveal'
import { settingRowStyles } from './settingRowStyles'

/**
 * What a rule says under its row: a line that explains it, then where its
 * value comes from (a compact badge), with Reset at the end of that line when
 * the level sets the rule itself. The badge's word and Reset fade where they
 * stand, and the line always has Reset's height, so the rule never grows.
 */
export function SettingRuleMeta({
  badge,
  explanation,
  onReset,
  resetLabel
}: {
  badge: { label: string; tone: BadgeTone }
  explanation?: string
  /** Given only while the level sets the rule itself. */
  onReset?: () => void
  /** The rule's name, for Reset's accessible name: `Reset Home run limit`. */
  resetLabel: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <View style={styles.meta}>
      {explanation != null && (
        <Text style={settingRowStyles(theme).subtitle}>{explanation}</Text>
      )}
      <View style={styles.line}>
        <InPlaceFade id={badge.label} anchor="start" style={styles.source}>
          <Badge compact label={badge.label} tone={badge.tone} />
        </InPlaceFade>
        <Reveal still shown={onReset != null}>
          <Button
            label={lstrings.game_rules_reset}
            accessibilityLabel={sprintf(
              lstrings.game_rules_reset_named,
              resetLabel
            )}
            kind="text"
            compact
            textColor={theme.linkTextColor}
            style={styles.reset}
            onPress={() => {
              onReset?.()
            }}
          />
        </Reveal>
      </View>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  meta: {
    gap: theme.rem(0.25),
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(0.5)
  },
  /** Holds Reset's 36 px (a compact Button), so the rule never grows. */
  line: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: theme.rem(0.5),
    minHeight: 36
  },
  source: { alignItems: 'flex-start' as const },
  /** The text button's label sits at the row's right edge, as a value does. */
  reset: { paddingHorizontal: 0 }
}))
