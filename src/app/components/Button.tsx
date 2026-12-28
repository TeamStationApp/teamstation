import React, { useRef } from 'react'
import {
  ActivityIndicator,
  type Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  type TextStyle,
  type ViewStyle
} from 'react-native'

import { pillPadding, pillShadow } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ArrivingText } from './ArrivingText'
import { ButtonIcon } from './ButtonIcon'
import { useHoldPressable } from './EasedHolds'
import { useFittedText } from './fittedText'
import type { IconName } from './Icon'
import { InPlaceFade } from './InPlaceFade'

/** The compact button's height, in points, at any text size. */
export const COMPACT_BUTTON_HEIGHT = 36

export type ButtonKind = 'primary' | 'secondary' | 'dark' | 'text'

export interface ButtonProps {
  label: string
  shape?: 'pill' | 'rounded'
  compact?: boolean
  /**
   * A smaller label at the full 48-point height, for a long label in a
   * narrow column: the words fit and the target stays as large.
   */
  small?: boolean
  accessibilityLabel?: string
  color?: string
  textColor?: string
  onPress: () => void
  kind?: ButtonKind
  disabled?: boolean
  busy?: boolean
  /** Keeps this label before the spinner while busy. */
  busyLabel?: string
  /** Fills the row it is in. Primary actions in the designs always do. */
  block?: boolean
  /** Drawn before the label. */
  icon?: IconName
  style?: StyleProp<ViewStyle>
  /** Allows a bounded label to shrink without changing other buttons. */
  labelStyle?: StyleProp<TextStyle>
  /**
   * The smallest share of its size a label-only button's label may shrink
   * to, so it fits a narrow button whole rather than ellipsized: the phone
   * fits it itself, and the web picks the size from the measured widths.
   */
  fit?: number
  /**
   * New words fade in where the old ones fade out, drawn over them from this
   * edge. The button stays the one it was, so it keeps the keyboard's focus.
   * Not with `fit`, which measures one label.
   */
  fadeLabel?: 'center' | 'end'
  /** For a device test that must tell this button from text that reads the same. */
  testID?: string
  /** Points the target reaches past a shell drawn shorter than 48. */
  hitSlop?: number
  /** Given what is pressed, for a host that moves the focus to it. */
  pressRef?: React.RefCallback<React.ComponentRef<typeof Pressable>>
}

/**
 * Four kinds: a solid forest primary, a pale secondary, a black one (white in a
 * dark theme) for an action that closes days rather than opening them, and plain
 * text for the quiet alternative under a primary.
 *
 * Fully rounded, with no outline and a soft shadow. An outlined rectangle is
 * what a button looked like when it had to be told apart from the page it sat
 * on; here the shape and the lift do that, and the border was only adding a
 * hard edge to a card that has none. Text buttons keep neither: they are a
 * word you can press, not an object.
 *
 * Minimum 48 high throughout, per the spec: these are pressed one-handed, often
 * outdoors, sometimes by somebody holding something else.
 */
export function Button(props: ButtonProps): React.ReactElement {
  const {
    label,
    shape = 'pill',
    compact = false,
    small = false,
    accessibilityLabel,
    color,
    textColor,
    onPress,
    kind = 'primary',
    disabled = false,
    busy = false,
    busyLabel,
    block = false,
    icon,
    style,
    labelStyle,
    testID,
    hitSlop,
    fit,
    fadeLabel,
    pressRef
  } = props
  const theme = useTheme()
  const styles = getButtonStyles(theme)
  const inert = disabled || busy
  const Target = useHoldPressable()
  /** The icon and the spinner read on the same fill the label does. */
  const markColor =
    kind === 'primary'
      ? theme.buttonTextColor
      : kind === 'dark'
        ? theme.darkButtonTextColor
        : theme.primaryTextColor
  const fitted = useFittedText(fit, (busy ? busyLabel : label) ?? '')
  const labelStyles: StyleProp<TextStyle> = [
    styles.label,
    styles[`${kind}Label`],
    compact && styles.compactLabel,
    small && styles.smallLabel,
    textColor != null && { color: textColor },
    labelStyle
  ]
  const size = StyleSheet.flatten(labelStyles)?.fontSize
  // The label fades back in where the spinner stood once it is no longer busy.
  const wasBusy = useRef(false)
  if (busy) wasBusy.current = true
  const Label: React.ComponentType<React.ComponentProps<typeof Text>> =
    wasBusy.current && !busy ? ArrivingText : Text
  const words = (
    <Label
      ref={fadeLabel == null ? fitted.text : undefined}
      numberOfLines={1}
      {...fitted.textProps}
      style={[
        labelStyles,
        fitted.scale < 1 && size != null && { fontSize: size * fitted.scale }
      ]}
    >
      {busy ? busyLabel : label}
    </Label>
  )

  return (
    <Target
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: inert, busy }}
      testID={testID ?? 'settings-pill-button'}
      aria-busy={busy}
      disabled={inert}
      hitSlop={hitSlop}
      onPress={onPress}
      ref={
        pressRef == null
          ? fitted.box
          : node => {
              fitted.box.current = node
              pressRef(node)
            }
      }
      onLayout={fitted.handleLayout}
      style={({ pressed }) => [
        styles.base,
        styles[kind],
        color != null && { backgroundColor: color },
        kind !== 'text' && styles.raised,
        block && styles.block,
        pressed && !inert && styles[`${kind}Pressed`],
        pressed && !inert && kind !== 'text' && styles.lowered,
        inert && styles.inert,
        shape === 'rounded' && { borderRadius: theme.rem(theme.radiusRem) },
        compact && styles.compact,
        style
      ]}
    >
      {(!busy || busyLabel != null) && (
        <>
          {icon != null && (
            <ButtonIcon name={icon} size={1.125} color={markColor} />
          )}
          {fadeLabel == null ? (
            words
          ) : (
            <InPlaceFade id={label} anchor={fadeLabel}>
              {words}
            </InPlaceFade>
          )}
        </>
      )}
      {busy && <ActivityIndicator color={markColor} />}
    </Target>
  )
}

/** What a `Button` draws, for `EasedButton`, which draws the same. */
export const getButtonStyles = cacheStyles((theme: Theme) => ({
  base: {
    flexDirection: 'row',
    gap: theme.rem(theme.spaceXsRem),
    minHeight: theme.rem(3),
    height: theme.rem(3),
    // The label stays on the straight run, clear of both semicircular ends.
    paddingHorizontal: pillPadding(theme.rem(3)),
    // Half the height: a pill at any label length, without a magic number
    // that stops being half the day the height changes.
    borderRadius: theme.rem(1.5),
    alignItems: 'center',
    justifyContent: 'center'
  },
  /** The lift, on everything but a text button. */
  raised: pillShadow(theme),
  /** Pressed, it settles: the shadow tightens rather than disappearing. */
  lowered: {
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1
  },
  block: {
    alignSelf: 'stretch'
  },
  inert: {
    opacity: 0.5
  },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600'
  },
  smallLabel: {
    fontSize: theme.rem(0.875)
  },
  compact: {
    height: COMPACT_BUTTON_HEIGHT,
    minHeight: COMPACT_BUTTON_HEIGHT,
    borderRadius: COMPACT_BUTTON_HEIGHT / 2,
    paddingHorizontal: pillPadding(COMPACT_BUTTON_HEIGHT)
  },
  compactLabel: { fontSize: 14 },

  primary: { backgroundColor: theme.primaryButtonColor },
  primaryPressed: { backgroundColor: theme.primaryButtonPressedColor },
  primaryLabel: { color: theme.buttonTextColor },

  secondary: {
    backgroundColor: theme.secondaryButtonColor
  },
  secondaryPressed: { backgroundColor: theme.secondaryButtonPressedColor },
  secondaryLabel: { color: theme.secondaryButtonTextColor },

  dark: { backgroundColor: theme.darkButtonColor },
  darkPressed: { backgroundColor: theme.darkButtonPressedColor },
  darkLabel: { color: theme.darkButtonTextColor },

  text: { backgroundColor: 'transparent' },
  textPressed: { backgroundColor: theme.textButtonPressedColor },
  textLabel: { color: theme.activeColor }
}))
