import React, { useEffect } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { lstrings, sprintf } from '../../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { EASE_OUT } from '../presenceMotion'
import { settingRowStyles } from './settingRowStyles'

/** How faint − or + is at its end of the run. */
const END_OPACITY = 0.35

/**
 * A setting that is one of a run of values, stepped through with − and +:
 * `Max Sits Per Game  − 1 +`. The steps are in order, so a run can end in a
 * word, as 2 to 6 then Unlimited does, or start with one, as Off, 1, 2 does.
 * Each button stops at its end of the run. Where − and + would leave the
 * name less than `SETTING_NAME_MIN_REM`, they take their own line under it.
 */
export function SettingStepperRow<Value extends string | number>({
  label,
  subtitle,
  accessibilityLabel = label,
  steps,
  value,
  format = String,
  onChange,
  disabled = false
}: {
  /** The name, which may carry the value: `When ≥ 15 players present`. */
  label: string
  /** A quieter line under the name. */
  subtitle?: string
  /** Its name to − and +, where the label alone would repeat another row's. */
  accessibilityLabel?: string
  steps: readonly Value[]
  value: Value
  format?: (value: Value) => string
  onChange: (value: Value) => void
  disabled?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const row = settingRowStyles(theme)
  const styles = getStyles(theme)
  const at = steps.indexOf(value)
  const step = (by: number, word: string): React.ReactElement => {
    const next = steps[at + by]
    const inert = disabled || next == null
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={sprintf(word, accessibilityLabel)}
        accessibilityState={{ disabled: inert }}
        aria-disabled={inert}
        disabled={inert}
        onPress={() => {
          if (next != null) onChange(next)
        }}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Sign end={next == null}>{by < 0 ? '−' : '+'}</Sign>
      </Pressable>
    )
  }
  return (
    <View
      accessibilityState={{ disabled }}
      aria-disabled={disabled}
      style={[
        row.row,
        row.wrapping,
        subtitle != null && styles.described,
        disabled && row.gated
      ]}
    >
      <View style={row.wrappingText}>
        <Text style={row.title}>{label}</Text>
        {subtitle != null && <Text style={row.subtitle}>{subtitle}</Text>}
      </View>
      <View style={styles.stepper}>
        {step(-1, lstrings.setting_stepper_decrease)}
        <Text
          accessibilityLabel={sprintf(
            lstrings.setting_stepper_value,
            accessibilityLabel,
            format(value)
          )}
          style={styles.value}
        >
          {format(value)}
        </Text>
        {step(1, lstrings.setting_stepper_increase)}
      </View>
    </View>
  )
}

/** A − or +, which fades as its end of the run is reached and left. */
function Sign(props: { end: boolean; children: string }): React.ReactElement {
  const styles = getStyles(useTheme())
  const to = props.end ? END_OPACITY : 1
  const opacity = useSharedValue(to)
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  useEffect(() => {
    // The same with Reduce Motion on: nothing moves.
    opacity.value = withTiming(to, {
      duration: 160,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    })
  }, [to, opacity])
  return (
    <Animated.View style={fading}>
      <Text selectable={false} style={styles.sign}>
        {props.children}
      </Text>
    </Animated.View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // With a line under the name, as far from its neighbours as a `ListRow`.
  described: { paddingVertical: theme.rem(theme.cardContentInsetRem) },
  stepper: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.25)
  },
  button: {
    width: theme.rem(3),
    height: theme.rem(3),
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  pressed: { opacity: 0.6 },
  sign: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.375),
    color: theme.linkTextColor
  },
  value: {
    minWidth: theme.rem(2.5),
    textAlign: 'center' as const,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  }
}))
