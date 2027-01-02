import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { InPlaceFade } from './InPlaceFade'

/** A small header pill, naming its section in its accessible label. */
export interface HeaderAction {
  /**
   * What the pill is, for one whose label changes where it stands (Advanced
   * for Simple): it stays the same mounted button, so it keeps its focus,
   * and only its face cross-fades.
   */
  id?: string
  label: string
  accessibilityLabel?: string
  testID?: string
  onPress: () => void
}

/** How tall a header pill is, and how tall a target it leaves around it. */
export const HEADER_PILL_REM = 1.75
export const HEADER_PILL_TARGET = 48

/**
 * The small pill beside a section's title: `Add`, `Create`, `Advanced`. Its
 * target is taller than it looks, so a host that wants its row no taller than
 * the pill takes the rest back with a negative margin.
 */
export function HeaderPill(props: {
  action: HeaderAction
  /** Before a header's note, or at its end. */
  from?: 'note' | 'end'
}): React.ReactElement {
  const { action, from = 'end' } = props
  const styles = getStyles(useTheme())
  const face = (
    <View
      testID={
        from === 'note'
          ? 'settings-pill-note-action'
          : 'settings-pill-header-action'
      }
      style={styles.pill}
    >
      <Text style={styles.label}>{action.label}</Text>
    </View>
  )
  return (
    <Pressable
      testID={action.testID}
      accessibilityRole="button"
      accessibilityLabel={action.accessibilityLabel ?? action.label}
      onPress={() => {
        action.onPress()
      }}
      hitSlop={8}
      style={({ pressed }) => [styles.target, pressed && styles.pressed]}
    >
      {action.id == null ? (
        face
      ) : (
        <InPlaceFade id={action.label} anchor="end">
          {face}
        </InPlaceFade>
      )}
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  pill: {
    backgroundColor: theme.containerBackgroundColor,
    borderRadius: theme.radiusPill,
    paddingHorizontal: pillPadding(theme.rem(HEADER_PILL_REM)),
    height: theme.rem(HEADER_PILL_REM),
    minHeight: theme.rem(HEADER_PILL_REM),
    justifyContent: 'center' as const
  },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    fontWeight: '600',
    color: theme.activeColor
  },
  target: {
    minHeight: HEADER_PILL_TARGET,
    justifyContent: 'center' as const
  },
  pressed: { opacity: 0.6 }
}))
