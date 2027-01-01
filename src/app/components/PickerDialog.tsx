import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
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

/**
 * The room between a dialog's edge and what it holds, in rem. A dialog that
 * scrolls has it inside its scroller, for a host that measures that.
 */
export const DIALOG_ROOM_REM = 1

export interface PickerDialogProps {
  /**
   * Whether it is open, for a caller that keeps it drawn while it leaves:
   * it then scales from its centre as it opens and back as it closes, over
   * a backdrop that fades (`ui-state-animation`). Left out, the dialog is
   * open while drawn and the `Modal` fades it in and out itself.
   */
  visible?: boolean
  /**
   * With `visible`, the `Modal` fades it in and out where it stands instead:
   * for a calendar, which gives the focus back as it starts to leave.
   */
  fades?: boolean
  /** With `fades`, the panel's own look while it changes, over the scrim. */
  panelStyle?: StyleProp<AnimatedStyle<ViewStyle>>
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
  fades = false,
  panelStyle,
  ...props
}: PickerDialogProps): React.ReactElement {
  return visible === undefined || fades ? (
    <FadingPickerDialog
      {...props}
      visible={visible ?? true}
      panelStyle={panelStyle}
    />
  ) : (
    <ScalingPickerDialog {...props} visible={visible} />
  )
}

type DrawnDialogProps = Omit<PickerDialogProps, 'visible' | 'fades'> & {
  visible: boolean
}

/** Open while `visible`; the `Modal`'s own fade brings it and takes it away. */
function FadingPickerDialog(props: DrawnDialogProps): React.ReactElement {
  const {
    visible,
    onClose,
    maxWidthRem = 28,
    scrollable = true,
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
      style={[
        styles.dialog,
        scrollable ? styles.clips : styles.room,
        { maxWidth: theme.rem(maxWidthRem) },
        panelStyle
      ]}
    >
      {scrollable ? (
        <DialogScroller scrollRef={scrollRef}>{children}</DialogScroller>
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
function ScalingPickerDialog(props: DrawnDialogProps): React.ReactElement {
  const {
    visible,
    onClose,
    maxWidthRem = 28,
    scrollable = true,
    cover,
    scrollRef,
    children
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const motion = useStateMotion()
  const present = usePresence(visible)
  // Closing, on the web, the body is drawn once more before it goes, in the
  // same frame: Reanimated reads where a view leaves from only as it is drawn,
  // and what is in this one may have grown or shrunk since, which would move
  // it all as it starts to leave.
  const [open, setOpen] = useState(visible)
  useLayoutEffect(() => {
    setOpen(visible)
  }, [visible])
  const drawn = visible || (open && Platform.OS === 'web')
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
  return (
    <Modal
      transparent
      animationType="none"
      visible={present}
      leaving={!visible}
      onRequestClose={onClose}
    >
      <Animated.View style={[styles.scrim, dimmed]} />
      <KeyboardAvoidingView
        style={styles.clearBackdrop}
        behavior={avoidingBehavior()}
      >
        {drawn && (
          <Animated.View
            ref={body}
            accessibilityViewIsModal={!covered}
            aria-hidden={covered}
            accessibilityElementsHidden={covered}
            importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
            entering={motion.zoomIn}
            exiting={motion.zoomOut}
            style={[
              styles.dialog,
              scrollable ? styles.clips : styles.room,
              { maxWidth: theme.rem(maxWidthRem) }
            ]}
          >
            {scrollable ? (
              <DialogScroller scrollRef={scrollRef}>{children}</DialogScroller>
            ) : (
              children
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
 * The scroll view of a dialog. It cuts whatever is outside it, so it is as
 * wide as the dialog and holds the dialog's room itself: a button's shadow is
 * drawn whole, and rows scroll to the dialog's own edge, where its round
 * corners cut them (`clips`).
 */
function DialogScroller({
  scrollRef,
  children
}: Pick<PickerDialogProps, 'scrollRef' | 'children'>): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={styles.room}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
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
  dialog: {
    backgroundColor: theme.backgroundColor,
    borderRadius: theme.rem(theme.radiusRem),
    width: '100%' as const,
    maxHeight: '95%' as const
  },
  room: { padding: theme.rem(DIALOG_ROOM_REM) },
  // Round, for its scroller too: a browser's scrollbar has square corners,
  // whatever radius its own view has.
  clips: { overflow: 'hidden' as const },
  scroll: { flexShrink: 1 }
}))
