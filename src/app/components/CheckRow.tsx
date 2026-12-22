import React from 'react'
import {
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  View
} from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import { useTick } from './useTick'

/**
 * The box itself. Ticked, it is covered to its outer edge by one of the
 * button's colour with the mark in it, which fades in on a tick and out on an
 * untick, so the fill, the border and the mark ease together.
 */
function TickBox({ checked }: { checked: boolean }): React.ReactElement {
  const styles = getStyles(useTheme())
  const { progress, marked } = useTick(checked)
  const fade = useAnimatedStyle(() => ({ opacity: progress.value }))
  return (
    <View style={styles.box}>
      {marked && (
        <Animated.View testID="tick" style={[styles.boxOn, fade]}>
          <ButtonIcon name="check">
            <Text style={styles.mark}>✓</Text>
          </ButtonIcon>
        </Animated.View>
      )}
    </View>
  )
}

/**
 * A row that is checked or not: one of several that may each be chosen, or,
 * as a `radio`, of which one is.
 */
export function CheckRow({
  label,
  accessibilityLabel = label,
  detail,
  checked,
  onToggle,
  disabled = false,
  role = 'checkbox'
}: {
  label: string
  /** Its name to a screen reader, when the label alone does not say enough. */
  accessibilityLabel?: string
  detail?: string
  checked: boolean
  onToggle: () => void
  disabled?: boolean
  role?: 'checkbox' | 'radio'
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ checked, disabled }}
      // react-native-web does not render `aria-checked` from the state above.
      aria-checked={checked}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onToggle}
      // react-native-web presses only a button on Space: the row takes Space
      // itself, as a checkbox or radio input does, once a press. A held key's
      // repeats are taken too, so the page does not scroll, and toggle nothing.
      {...(Platform.OS === 'web'
        ? {
            onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
              const { key, repeat } = event.nativeEvent as {
                key?: string
                repeat?: boolean
              }
              if (key !== ' ') return
              event.preventDefault()
              if (!disabled && repeat !== true) onToggle()
            }
          }
        : {})}
      style={styles.row}
    >
      <TickBox checked={checked} />
      <View style={styles.text}>
        <Text style={styles.label}>{label}</Text>
        {detail != null && <Text style={styles.detail}>{detail}</Text>}
      </View>
    </Pressable>
  )
}

/**
 * The row's box alone, for a place whose label does something else: the
 * division grid's name opens the division.
 */
export function CheckBox({
  label,
  checked,
  onToggle,
  disabled = false
}: {
  label: string
  checked: boolean
  onToggle: () => void
  disabled?: boolean
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onToggle}
      hitSlop={8}
      style={styles.boxTarget}
    >
      <TickBox checked={checked} />
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  boxTarget: {
    minHeight: theme.rem(3),
    justifyContent: 'center' as const
  },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.75),
    minHeight: theme.rem(3),
    paddingHorizontal: theme.rem(1)
  },
  box: {
    width: theme.rem(1.375),
    height: theme.rem(1.375),
    borderRadius: theme.rem(0.375),
    borderWidth: 2,
    borderColor: theme.secondaryTextColor
  },
  // Over the box's own border, from its inner edge.
  boxOn: {
    position: 'absolute' as const,
    top: -2,
    left: -2,
    width: theme.rem(1.375),
    height: theme.rem(1.375),
    borderRadius: theme.rem(0.375),
    backgroundColor: theme.primaryButtonColor,
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  mark: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1),
    color: theme.buttonTextColor
  },
  text: { flex: 1 },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  }
}))
