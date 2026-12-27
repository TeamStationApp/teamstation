import React, { useEffect, useRef } from 'react'
import {
  Platform,
  Pressable,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Modal } from './Modal'
import { RisingSheet, useSheetPresence } from './RisingSheet'
import { useStateMotion } from './stateMotion'
import { useMotionPreference } from './useMotionPreference'

export interface SheetProps {
  /**
   * Whether it is up, for a caller that keeps it drawn while it leaves: it
   * then slides up and back down over a backdrop that fades. Left out, the
   * sheet is up while drawn and the `Modal` slides it in and out itself.
   */
  visible?: boolean
  /** Closes it: the backdrop, and Back on Android. */
  onClose: () => void
  /**
   * It has gone, after `visible` turned off: once its modal has been
   * dismissed, or, on Android, which does not say that, once it has slid
   * down.
   */
  onDismiss?: () => void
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
export function Sheet({ visible, ...props }: SheetProps): React.ReactElement {
  return visible === undefined ? (
    <NativeSlideSheet {...props} />
  ) : (
    <KeptSheet {...props} visible={visible} />
  )
}

/** Up while drawn; the `Modal`'s own slide brings it and takes it away. */
function NativeSlideSheet(
  props: Omit<SheetProps, 'visible'>
): React.ReactElement {
  const {
    onClose,
    onDismiss,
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
  const close = closable ? onClose : undefined
  const reduced = useMotionPreference(true)
  return (
    <Modal
      transparent
      animationType={reduced ? 'fade' : 'slide'}
      visible
      claims={claims}
      onDismiss={onDismiss}
      onRequestClose={() => {
        close?.()
      }}
    >
      <View style={styles.scrim}>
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
      </View>
    </Modal>
  )
}

/**
 * Kept drawn while it leaves: the sheet slides up and back down while its
 * backdrop fades (`ui-state-animation`), on the UI thread, and the modal
 * goes once the sheet has had its exit.
 */
function KeptSheet(
  props: Omit<SheetProps, 'visible'> & { visible: boolean }
): React.ReactElement {
  const {
    visible,
    onClose,
    onDismiss,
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
  const close = closable ? onClose : undefined
  const motion = useStateMotion()
  const present = useSheetPresence(visible)
  const was = useRef(present)
  const dismissed = useRef(onDismiss)
  dismissed.current = onDismiss
  useEffect(() => {
    if (Platform.OS === 'android' && was.current && !present)
      dismissed.current?.()
    was.current = present
  }, [present])
  // What it showed goes on showing while it leaves.
  const shown = useRef(children)
  if (visible) shown.current = children
  const dim = useSharedValue(0)
  useEffect(() => {
    dim.value = motion.timing(visible ? 1 : 0)
  }, [visible, dim, motion])
  const dimmed = useAnimatedStyle(() => ({ opacity: dim.value }))
  return (
    <Modal
      transparent
      animationType="none"
      visible={present}
      leaving={!visible}
      onDismiss={onDismiss}
      claims={claims}
      onRequestClose={() => {
        close?.()
      }}
    >
      <View style={styles.scrim}>
        <Animated.View style={[styles.behind, dimmed]}>
          <Pressable
            accessibilityLabel={closeLabel}
            accessibilityRole={closeRole}
            style={styles.fill}
            onPress={close}
          />
        </Animated.View>
        <RisingSheet
          up={visible}
          style={[
            styles.sheet,
            style,
            { paddingBottom: Math.max(insets.bottom, bottom ?? theme.rem(1.5)) }
          ]}
          testID={testID}
          accessibilityViewIsModal
        >
          {shown.current}
        </RisingSheet>
      </View>
    </Modal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: { flex: 1, justifyContent: 'flex-end' },
  behind: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.overlayBackgroundColor
  },
  fill: { flex: 1 },
  sheet: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    borderTopLeftRadius: theme.rem(theme.radiusLargeRem),
    borderTopRightRadius: theme.rem(theme.radiusLargeRem)
  }
}))
