import React, { useEffect } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Modal } from './Modal'
import { usePresence, useStateMotion } from './stateMotion'

export interface PickerDialogProps {
  /**
   * Whether it is open, for a caller that keeps it drawn while it leaves:
   * it then scales from its centre as it opens and back as it closes, over
   * a backdrop that fades (`ui-state-animation`). Left out, the dialog is
   * open while drawn and the `Modal` fades it in and out itself.
   */
  visible?: boolean
  onClose: () => void
  /** The widest the dialog is drawn, in rem. */
  maxWidthRem?: number
  /** Compact wheel dialogs scroll only their wheel, not the whole dialog. */
  scrollable?: boolean
  children: React.ReactNode
}

/**
 * The dialog a picker opens in, over the dimmed screen: a calendar, a time or
 * a wheel. It rises above the keyboard, which a calendar's Year field raises,
 * so the day grid and its buttons stay in reach, and a tap on them while the
 * keyboard is up reaches them rather than only putting the keyboard away.
 */
export function PickerDialog({
  visible,
  ...props
}: PickerDialogProps): React.ReactElement {
  return visible === undefined ? (
    <FadingPickerDialog {...props} />
  ) : (
    <ScalingPickerDialog {...props} visible={visible} />
  )
}

/** Open while drawn; the `Modal`'s own fade brings it and takes it away. */
function FadingPickerDialog(
  props: Omit<PickerDialogProps, 'visible'>
): React.ReactElement {
  const { onClose, maxWidthRem = 28, scrollable = true, children } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={avoidingBehavior()}
      >
        <View
          accessibilityViewIsModal
          style={[styles.dialog, { maxWidth: theme.rem(maxWidthRem) }]}
        >
          {scrollable ? (
            <ScrollView
              style={styles.scroll}
              keyboardShouldPersistTaps="handled"
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

/**
 * Kept drawn while it leaves: the body scales from its centre over a scrim
 * that fades, on the UI thread, and the modal goes once the body has had
 * its exit.
 */
function ScalingPickerDialog(
  props: Omit<PickerDialogProps, 'visible'> & { visible: boolean }
): React.ReactElement {
  const {
    visible,
    onClose,
    maxWidthRem = 28,
    scrollable = true,
    children
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const motion = useStateMotion()
  const present = usePresence(visible)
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
      onRequestClose={onClose}
    >
      <Animated.View style={[styles.scrim, dimmed]} />
      <KeyboardAvoidingView
        style={styles.clearBackdrop}
        behavior={avoidingBehavior()}
      >
        {visible && (
          <Animated.View
            accessibilityViewIsModal
            entering={motion.zoomIn}
            exiting={motion.zoomOut}
            style={[styles.dialog, { maxWidth: theme.rem(maxWidthRem) }]}
          >
            {scrollable ? (
              <ScrollView
                style={styles.scroll}
                keyboardShouldPersistTaps="handled"
              >
                {children}
              </ScrollView>
            ) : (
              children
            )}
          </Animated.View>
        )}
      </KeyboardAvoidingView>
    </Modal>
  )
}

/**
 * Android draws the modal's window edge to edge, and that window does not
 * shrink for the keyboard (seen on a Pixel 10, 2026-10-16: the dialog sits
 * just above the keyboard, its day grid whole), so the view must shrink
 * itself: `height`.
 */
function avoidingBehavior(): 'padding' | 'height' | undefined {
  return Platform.OS === 'ios'
    ? 'padding'
    : Platform.OS === 'android'
      ? 'height'
      : undefined
}

/**
 * A dialog's contents in one column, a rem apart, as the venue dialogs space
 * them: a field never sits against the button under it.
 */
export function DialogStack({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  return <View style={getStyles(useTheme()).stack}>{children}</View>
}

const getStyles = cacheStyles((theme: Theme) => ({
  stack: { gap: theme.rem(1) },
  scrim: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#00000066',
    pointerEvents: 'none' as const
  },
  backdrop: {
    flex: 1,
    backgroundColor: '#00000066',
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    padding: theme.rem(1)
  },
  clearBackdrop: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    padding: theme.rem(1)
  },
  dialog: {
    backgroundColor: theme.backgroundColor,
    padding: theme.rem(1),
    borderRadius: theme.rem(theme.radiusRem),
    width: '100%' as const,
    maxHeight: '95%' as const
  },
  scroll: { flexShrink: 1 }
}))
