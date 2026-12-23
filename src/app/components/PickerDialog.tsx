import React, { useCallback, useRef, useState } from 'react'
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, { type AnimatedStyle } from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardSwap } from './CardSwap'
import { Modal } from './Modal'

/** A dialog that leaves as it came (`useKeptDialog`). */
export interface KeptDialog {
  /**
   * Which opening this is, the dialog's `key`, so each starts afresh, even
   * while the last is still leaving. 0 before the first, when there is no
   * dialog to draw.
   */
  opening: number
  visible: boolean
  /** Opens it; while it is on show, as at a double tap, does nothing. */
  handleOpen: () => void
  handleClose: () => void
}

/**
 * A dialog drawn from its first opening on and closed by turning `visible`
 * off, so it leaves as it came rather than vanishing as it is unmounted.
 */
export function useKeptDialog(): KeptDialog {
  const [opening, setOpening] = useState(0)
  const [visible, setVisible] = useState(false)
  // Known at once: a second tap can come before the first is drawn.
  const open = useRef(false)
  const handleOpen = useCallback(() => {
    if (open.current) return
    open.current = true
    setOpening(count => count + 1)
    setVisible(true)
  }, [])
  const handleClose = useCallback(() => {
    open.current = false
    setVisible(false)
  }, [])
  return { opening, visible, handleOpen, handleClose }
}

/**
 * The dialog a picker opens in, over the dimmed screen: a calendar, a time or
 * a wheel. It rises above the keyboard, which a calendar's Year field raises,
 * so the day grid and its buttons stay in reach, and a tap on them while the
 * keyboard is up reaches them rather than only putting the keyboard away.
 */
export function PickerDialog(props: {
  onClose: () => void
  /** The widest the dialog is drawn, in rem. */
  maxWidthRem?: number
  /** Compact wheel dialogs scroll only their wheel, not the whole dialog. */
  scrollable?: boolean
  /**
   * On show (the default). Kept drawn with this off, it fades out on close
   * as it faded in.
   */
  visible?: boolean
  /** The panel's own look while it changes, over the dimmed screen. */
  panelStyle?: StyleProp<AnimatedStyle<ViewStyle>>
  /** The dialog's own scroll view, for a host that scrolls it to a place. */
  scrollRef?: React.Ref<React.ComponentRef<typeof ScrollView>>
  /**
   * What a dialog whose size changes while it is open now holds. With motion
   * on its parts move; with Reduce Motion on, each change of this fades a new
   * dialog in over the last (`CardSwap`), so what is in it starts afresh.
   */
  holds?: string
  children: React.ReactNode
}): React.ReactElement {
  const {
    onClose,
    maxWidthRem = 28,
    scrollable = true,
    visible = true,
    panelStyle,
    scrollRef,
    holds,
    children
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const dialog = (
    <Animated.View
      accessibilityViewIsModal
      style={[styles.dialog, { maxWidth: theme.rem(maxWidthRem) }, panelStyle]}
    >
      {scrollable ? (
        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      ) : (
        children
      )}
    </Animated.View>
  )
  return (
    <Modal
      transparent
      animationType="fade"
      visible={visible}
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        // Android draws the modal's window edge to edge, and that window does
        // not shrink for the keyboard (seen on a Pixel 10, 2026-10-16: the
        // dialog sits just above the keyboard, its day grid whole), so the
        // view must shrink itself: `height`.
        behavior={
          Platform.OS === 'ios'
            ? 'padding'
            : Platform.OS === 'android'
              ? 'height'
              : undefined
        }
      >
        {holds == null ? (
          dialog
        ) : (
          <CardSwap holds={holds} fill style={styles.dialogs}>
            <View style={styles.middle}>{dialog}</View>
          </CardSwap>
        )}
      </KeyboardAvoidingView>
    </Modal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  backdrop: {
    flex: 1,
    backgroundColor: '#00000066',
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    padding: theme.rem(1)
  },
  dialogs: { flex: 1, alignSelf: 'stretch' as const },
  middle: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const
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
