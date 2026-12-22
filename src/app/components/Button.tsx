import React, { useLayoutEffect, useRef } from 'react'
import {
  ActivityIndicator,
  type Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { pillPadding, pillShadow } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ArrivingText } from './ArrivingText'
import { ButtonIcon } from './ButtonIcon'
import { CENTRE_LANE, ChangeFade } from './ChangeFade'
import { EasedPressable, useHoldPressable } from './EasedHolds'
import { useFittedText } from './fittedText'
import { GlassLabelSizer } from './glassLabelSizer'
import type { IconName } from './Icon'
import { InPlaceFade } from './InPlaceFade'
import { SIZE_MOTION } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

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
  /**
   * Eases what it says, rather than swap it: busy, it keeps its label's
   * width while the spinner fades in over the label's place; a new label
   * fades in as the width eases to it; and it dims and brightens over a
   * moment, as in `EasedHolds`. For a label that is never shrunk (`fit`); it
   * fades the label itself, without `fadeLabel`.
   */
  eases?: boolean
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
  return props.eases === true ? (
    <EasingButton {...props} />
  ) : (
    <PlainButton {...props} />
  )
}

/** What both ways of drawing a button share: its colours, shape and size. */
function useButtonLook(props: ButtonProps): {
  inert: boolean
  markColor: string
  labelStyles: StyleProp<TextStyle>
  shell: (pressed: boolean) => StyleProp<ViewStyle>
} {
  const {
    shape = 'pill',
    compact = false,
    small = false,
    color,
    textColor,
    kind = 'primary',
    disabled = false,
    busy = false,
    block = false,
    style,
    labelStyle
  } = props
  const theme = useTheme()
  const styles = getButtonStyles(theme)
  const inert = disabled || busy
  /** The icon and the spinner read on the same fill the label does. */
  const markColor =
    kind === 'primary'
      ? theme.buttonTextColor
      : kind === 'dark'
        ? theme.darkButtonTextColor
        : theme.primaryTextColor
  const labelStyles: StyleProp<TextStyle> = [
    styles.label,
    styles[`${kind}Label`],
    compact && styles.compactLabel,
    small && styles.smallLabel,
    textColor != null && { color: textColor },
    labelStyle
  ]
  const shell = (pressed: boolean): StyleProp<ViewStyle> => [
    styles.base,
    styles[kind],
    color != null && { backgroundColor: color },
    kind !== 'text' && styles.raised,
    block && styles.block,
    pressed && !inert && styles[`${kind}Pressed`],
    pressed && !inert && kind !== 'text' && styles.lowered,
    shape === 'rounded' && { borderRadius: theme.rem(theme.radiusRem) },
    compact && styles.compact,
    style
  ]
  return { inert, markColor, labelStyles, shell }
}

/** What a button is to a finger and to a screen reader. */
function buttonTarget(
  props: ButtonProps,
  inert: boolean
): React.ComponentProps<typeof Pressable> {
  const { accessibilityLabel, busy = false, testID, hitSlop, onPress } = props
  return {
    accessibilityRole: 'button',
    accessibilityLabel,
    accessibilityState: { disabled: inert, busy },
    testID: testID ?? 'settings-pill-button',
    'aria-busy': busy,
    disabled: inert,
    hitSlop,
    onPress
  }
}

function PlainButton(props: ButtonProps): React.ReactElement {
  const {
    label,
    busy = false,
    busyLabel,
    icon,
    fit,
    fadeLabel,
    pressRef
  } = props
  const Target = useHoldPressable()
  const styles = getButtonStyles(useTheme())
  const { inert, markColor, labelStyles, shell } = useButtonLook(props)
  const fitted = useFittedText(fit, (busy ? busyLabel : label) ?? '')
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
      {...buttonTarget(props, inert)}
      ref={
        pressRef == null
          ? fitted.box
          : node => {
              fitted.box.current = node
              pressRef(node)
            }
      }
      onLayout={fitted.handleLayout}
      style={({ pressed }) => [inert && styles.inert, shell(pressed)]}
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

/** `Button` with `eases`. */
function EasingButton(props: ButtonProps): React.ReactElement {
  const { label, busy = false, busyLabel, icon } = props
  const styles = getButtonStyles(useTheme())
  const { inert, markColor, labelStyles, shell } = useButtonLook(props)
  const spinner = <ActivityIndicator color={markColor} />
  const face = (words: React.ReactNode, busyToo: boolean): React.ReactNode => (
    <View style={styles.face}>
      {icon != null && (
        <ButtonIcon name={icon} size={1.125} color={markColor} />
      )}
      {words}
      {busyToo && spinner}
    </View>
  )
  // Busy without words of its own, it is a spinner in its label's room.
  const alone = busy && busyLabel == null
  const words = (busy ? busyLabel : undefined) ?? label
  const { room, sizer, measured } = useEasedRoom(`${words}\n${busy && !alone}`)
  return (
    <EasedPressable
      {...buttonTarget(props, inert)}
      // Its words are drawn twice while they change, and not at all under a
      // spinner: it says the ones it stands for.
      accessibilityLabel={props.accessibilityLabel ?? words}
      ref={props.pressRef}
      style={({ pressed }) => [inert && styles.inert, shell(pressed)]}
    >
      <Animated.View testID="button-room" style={room} />
      <View style={styles.clip}>
        <View style={CENTRE_LANE}>
          {/* The words at their own width, unseen: what the room eases to. */}
          <View
            ref={sizer}
            onLayout={event => {
              measured(event.nativeEvent.layout.width)
            }}
            aria-hidden
            style={styles.sizer}
          >
            {face(
              <GlassLabelSizer text={words} style={labelStyles} />,
              busy && !alone
            )}
          </View>
          <ChangeFade
            change={alone ? 'spinner' : `words:${words}:${busy}`}
            align="center"
          >
            {alone
              ? spinner
              : face(
                  <Text numberOfLines={1} style={labelStyles}>
                    {words}
                  </Text>,
                  busy
                )}
          </ChangeFade>
        </View>
      </View>
    </EasedPressable>
  )
}

/** The width of a view as just laid out; none for one that is not. */
function widthNow(
  view: React.ComponentRef<typeof View> | null
): number | undefined {
  const node = view as unknown as HTMLElement | null
  const width = node?.getBoundingClientRect().width ?? 0
  return width > 0 ? width : undefined
}

/**
 * The room a button keeps for its words: as wide as the `sizer`, which holds
 * them unseen. It eases to the width of new words (`content`), from where it
 * stands, and takes any other change of width (a font, the text size) at once,
 * as it does every change under Reduce Motion.
 */
function useEasedRoom(content: string): {
  room: ReturnType<typeof useAnimatedStyle>
  sizer: React.RefObject<React.ComponentRef<typeof View> | null>
  /** Told the sizer's width whenever its layout reports one. */
  measured: (width: number) => void
} {
  const reduced = useMotionPreference(true)
  const width = useSharedValue(0)
  const ref = useRef<React.ComponentRef<typeof View>>(null)
  /** The width it stands at or eases to. */
  const target = useRef<number | undefined>(undefined)
  const take = (next: number | undefined, eased: boolean): void => {
    const before = target.current
    // A layout is told in whole points on the web: not a change of its own.
    if (next == null || Math.abs(next - (before ?? 0)) < 1) return
    target.current = next
    width.value = eased && before != null ? withTiming(next, SIZE_MOTION) : next
  }
  useLayoutEffect(() => {
    take(widthNow(ref.current), !reduced)
    // New words alone ease: `take` reads the rest as it is now.
  }, [content])
  const room = useAnimatedStyle(() => ({ width: width.value }))
  return {
    room,
    sizer: ref,
    measured: next => {
      take(next, false)
    }
  }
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
  // The words, and what stands beside them, as the button's own row.
  face: {
    flexDirection: 'row',
    gap: theme.rem(theme.spaceXsRem),
    alignItems: 'center',
    justifyContent: 'center'
  },
  sizer: { position: 'absolute', opacity: 0 },
  clip: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600'
  },
  smallLabel: {
    fontSize: theme.rem(0.875)
  },
  compact: {
    height: 36,
    minHeight: 36,
    borderRadius: 18,
    paddingHorizontal: pillPadding(36)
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
