import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type AnimatedStyle,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardSwap } from './CardSwap'
import { Modal } from './Modal'
import { RisingSheet, useSheetPresence } from './RisingSheet'
import { useLastDefined, usePresence, useStateMotion } from './stateMotion'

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
  /**
   * With `visible`, a full-screen page over the dialog, such as a
   * `ChoicePage`: it slides up as it is given and back down as it is taken
   * away, in the dialog's own modal, since iOS drops a modal presented while
   * another is up or going, and leaves the screen under it dead. Its own
   * `onClose` closes it; the dialog stays under it as it was.
   */
  cover?: React.ReactNode
  /** With `visible`, the panel's own look while it changes, over the scrim. */
  panelStyle?: StyleProp<AnimatedStyle<ViewStyle>>
  /** The dialog's own scroll view, for a host that scrolls it to a place. */
  scrollRef?: React.Ref<React.ComponentRef<typeof ScrollView>>
  /**
   * Without `visible`, what a dialog whose size changes while it is open now
   * holds. With motion on its parts move; with Reduce Motion on, each change
   * of this fades a new dialog in over the last (`CardSwap`), so what is in
   * it starts afresh.
   */
  holds?: string
  children: React.ReactNode
}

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
  const { onClose, maxWidthRem = 28, scrollable = true } = props
  const { scrollRef, holds, children } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const dialog = (
    <View
      accessibilityViewIsModal
      style={[styles.dialog, { maxWidth: theme.rem(maxWidthRem) }]}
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
    </View>
  )
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={avoidingBehavior()}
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
    cover,
    panelStyle,
    scrollRef,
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
  const covered = cover != null
  const coverDrawn = useSheetPresence(covered)
  const lastCover = useLastDefined(cover)
  // Under the page, the dialog takes no focus in a browser either.
  const body = useRef<React.ComponentRef<typeof View>>(null)
  useEffect(() => {
    if (Platform.OS !== 'web' || body.current == null) return
    ;(body.current as unknown as HTMLElement).inert = covered
  }, [covered, visible])
  const content = scrollable ? (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  ) : (
    children
  )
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
            ref={body}
            accessibilityViewIsModal={!covered}
            aria-hidden={covered}
            accessibilityElementsHidden={covered}
            importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
            entering={motion.zoomIn}
            exiting={motion.zoomOut}
            style={[
              panelStyle == null ? styles.dialog : styles.place,
              { maxWidth: theme.rem(maxWidthRem) }
            ]}
          >
            {panelStyle == null ? (
              content
            ) : (
              // In a view of its own: with Reduce Motion on, the way in and
              // out of the one around it is a fade too.
              <Animated.View style={[styles.panel, styles.scroll, panelStyle]}>
                {content}
              </Animated.View>
            )}
          </Animated.View>
        )}
      </KeyboardAvoidingView>
      {coverDrawn && (
        <View style={styles.cover}>
          <RisingSheet
            up={covered}
            style={styles.coverPage}
            accessibilityViewIsModal
          >
            {lastCover}
          </RisingSheet>
        </View>
      )}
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
  shrink = false,
  children
}: {
  /**
   * For a dialog that is not `scrollable`: the column gives way to the
   * dialog's height, so a scroller in it shrinks and its buttons stay shown.
   */
  shrink?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return <View style={[styles.stack, shrink && styles.shrink]}>{children}</View>
}

/** The dialog's own surface. */
const panel = (theme: Theme): ViewStyle => ({
  backgroundColor: theme.backgroundColor,
  padding: theme.rem(1),
  borderRadius: theme.rem(theme.radiusRem)
})

/** Where it stands: as wide as it may be, and no taller than the window. */
const PLACE = { width: '100%', maxHeight: '95%' } as const

const getStyles = cacheStyles((theme: Theme) => ({
  cover: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    // Sliding, the page is never seen, or scrolled to, below the window.
    overflow: 'hidden' as const,
    pointerEvents: 'box-none' as const
  },
  coverPage: { flex: 1 },
  stack: { gap: theme.rem(1) },
  shrink: { flexShrink: 1 },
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
  dialogs: { flex: 1, alignSelf: 'stretch' as const },
  middle: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  dialog: { ...panel(theme), ...PLACE },
  panel: panel(theme),
  place: PLACE,
  scroll: { flexShrink: 1 }
}))
