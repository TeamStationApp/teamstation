import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  Platform,
  Pressable,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Modal } from './Modal'
import { HIDE_MOTION, SHOW_MOTION } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

export interface SheetProps {
  /**
   * Whether it is up; on by default. Hidden rather than unmounted, it slides
   * back down the way it came, as the browser plays a hidden modal's way out.
   */
  visible?: boolean
  /** Closes it: the backdrop, and Back on Android. */
  onClose: () => void
  /** What the backdrop says it does to a screen reader. */
  closeLabel: string
  /** The backdrop's role for a screen reader, when it should have one. */
  closeRole?: 'button'
  /**
   * Whether the backdrop and Back close it now: off while an answer is under
   * way, so nothing closes it beneath the answer.
   */
  closable?: boolean
  /** Claims the screen while up: every other modal waits for it (`Modal`). */
  claims?: boolean
  /**
   * The least room under its content, kept clear of the phone's home
   * indicator too; 1.5rem by default.
   */
  bottom?: number
  /** The sheet's own look: its colour, border, padding and gaps. */
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}

/**
 * A sheet that slides up from the bottom over a dimmed screen, which the
 * backdrop closes: the frame `ChoiceSheet`, `WarningSheet` and the ask about
 * notifications are drawn in. With Reduce Motion on it fades in and out.
 */
export function Sheet(props: SheetProps): React.ReactElement {
  const {
    visible = true,
    onClose,
    closeLabel,
    closeRole,
    closable = true,
    claims,
    bottom,
    style,
    testID,
    children
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  // Going, it answers no more taps and no Back: its choices are made.
  const close = closable && visible ? onClose : undefined
  const reduced = useMotionPreference(true)
  // Android's own setting turns its windows' animations off, so its fade is
  // this sheet's.
  const fades = reduced && Platform.OS === 'android'
  const { drawn, onShow, style: faded } = useFade(visible, fades)
  return (
    <Modal
      transparent
      animationType={fades ? 'none' : reduced ? 'fade' : 'slide'}
      visible={drawn}
      onShow={onShow}
      claims={claims}
      onRequestClose={() => {
        close?.()
      }}
    >
      <Animated.View style={[styles.scrim, !visible && styles.going, faded]}>
        <Pressable
          accessibilityLabel={closeLabel}
          accessibilityRole={closeRole}
          style={styles.behind}
          onPress={close}
        />
        <View
          style={[
            styles.sheet,
            style,
            { paddingBottom: Math.max(insets.bottom, bottom ?? theme.rem(1.5)) }
          ]}
          testID={testID}
          accessibilityViewIsModal
        >
          {children}
        </View>
      </Animated.View>
    </Modal>
  )
}

/**
 * With `fades` on, fades a modal's content in as it turns `visible`, and out
 * before the modal itself goes: `drawn` says whether it is still up. It starts
 * in once the modal is on the screen (`onShow`), which may have to wait for
 * another. Off, the modal comes and goes by its own animation.
 */
function useFade(
  visible: boolean,
  fades: boolean
): {
  drawn: boolean
  onShow: () => void
  style: ReturnType<typeof useAnimatedStyle>
} {
  const [up, setUp] = useState(visible)
  if (visible && !up) setUp(true)
  const opacity = useSharedValue(fades ? 0 : 1)
  const onScreen = useRef(false)
  const gone = useCallback(() => {
    onScreen.current = false
    setUp(false)
  }, [])
  useLayoutEffect(() => {
    if (!fades) {
      opacity.value = 1
      if (!visible) gone()
      return
    }
    if (visible) {
      if (onScreen.current) opacity.value = withTiming(1, SHOW_MOTION)
      else opacity.value = 0
      return
    }
    if (!onScreen.current) {
      opacity.value = 0
      gone()
      return
    }
    opacity.value = withTiming(0, HIDE_MOTION, done => {
      if (done === true) scheduleOnRN(gone)
    })
  }, [visible, fades, gone, opacity])
  const onShow = useCallback(() => {
    onScreen.current = true
    if (fades) opacity.value = withTiming(1, SHOW_MOTION)
  }, [fades, opacity])
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return { drawn: fades ? visible || up : visible, onShow, style }
}

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: { flex: 1, justifyContent: 'flex-end' },
  going: { pointerEvents: 'none' },
  behind: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.overlayBackgroundColor
  },
  sheet: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    borderTopLeftRadius: theme.rem(theme.radiusLargeRem),
    borderTopRightRadius: theme.rem(theme.radiusLargeRem)
  }
}))
