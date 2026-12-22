import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, Text, View, type ViewStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CancelAction } from './CancelAction'
import { EasedHolds, useHeldOpacity } from './EasedHolds'
import { Expanding } from './Expanding'
import { InPlaceFade } from './InPlaceFade'
import { Modal, ModalHoldContext } from './Modal'
import { useModalPresence } from './modalPresence'
import { useMovedTransition } from './presenceMotion'
import { Reveal } from './Reveal'
import { RisingSheet, useSheetPresence } from './RisingSheet'
import { useStateMotion } from './stateMotion'
import { useMotionPreference } from './useMotionPreference'

export interface ConfirmedAction {
  title: string
  detail: string
  sheetLabel?: string
  dismissLabel?: string
  fallback?: string
  testID?: string
  label: string
  accessibilityLabel?: string
  /** Its button waits, busy, for the promise it returns; for none, it does not. */
  run: (current: () => boolean) => void | Promise<void>
}
export interface ConfirmedActionOptions {
  /**
   * Has the sheet slide up and back down over a backdrop that fades, on the
   * UI thread (`ui-state-animation`), its error growing in. Left out, the
   * `Modal` slides the sheet and its backdrop as one. Either way it leaves as
   * it came, saying what it asked until it has gone.
   */
  keepDrawn?: boolean
}

/** An action asked: up while `open`, and after that drawn as it leaves. */
interface Asked {
  action: ConfirmedAction
  visit: { owner: unknown; identity: string }
  /** Which opening it is, by number. */
  opening: number
  open: boolean
}

/** Closes what was asked, leaving it drawn; the same record once closed. */
const closed = (asked: Asked | undefined): Asked | undefined =>
  asked?.open === true ? { ...asked, open: false } : asked

/**
 * One owner/visit, one confirmed write; obsolete responses cannot affect a new
 * visit. A closed sheet leaves along the path it came by, as it last looked:
 * `sheet` is null until an action is asked, and again once its sheet has gone.
 * In a `HeldSheet`, which draws it on its way out, it is null once answered.
 */
export function useConfirmedAction(
  owner: unknown,
  identity: string,
  options: ConfirmedActionOptions = {}
): {
  open: (action: ConfirmedAction) => void
  busy: boolean
  sheet: React.ReactElement | null
} {
  const keepDrawn = options.keepDrawn === true
  const presence = useModalPresence()
  const [asked, setAsked] = useState<Asked>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const generation = useRef(0)
  const openings = useRef(0)
  // The opening that can still be confirmed, 0 for none. Read at the press:
  // the button crossing to its busy look still takes a key, and calls the
  // `confirm` it was last drawn with.
  const up = useRef(0)
  const alive = useRef(true)
  const visit = useRef({ owner, identity })
  // Invalidate during render, before an old promise can complete between commit/effect.
  if (visit.current.owner !== owner || visit.current.identity !== identity) {
    visit.current = { owner, identity }
    generation.current++
    lock.current = false
    up.current = 0
  }
  useEffect(() => {
    setAsked(closed)
    setBusy(false)
  }, [owner, identity])
  useEffect(() => {
    alive.current = true
    const requests = generation
    return () => {
      alive.current = false
      requests.current++
    }
  }, [])
  const visible = asked?.open === true && asked.visit === visit.current
  // Another action asked since keeps its own sheet.
  const gone = useCallback((opening: number) => {
    setAsked(now => (now?.opening === opening && !now.open ? undefined : now))
  }, [])
  const leaving = asked?.open === false ? asked.opening : undefined
  useEffect(() => {
    if (leaving == null) return
    // Should nothing report the end of its way out.
    const timer = setTimeout(() => {
      gone(leaving)
    }, presence.dismissMs * 4)
    return () => {
      clearTimeout(timer)
    }
  }, [leaving, gone, presence])
  const close = (): void => {
    if (lock.current || !visible) return
    generation.current++
    up.current = 0
    setAsked(closed)
  }
  const confirm = async (): Promise<void> => {
    if (lock.current || !visible || up.current !== asked.opening) return
    const { action } = asked
    lock.current = true
    const token = ++generation.current
    const current = (): boolean => alive.current && generation.current === token
    setError('')
    try {
      const running = action.run(current)
      if (running != null) {
        setBusy(true)
        await running
      }
      if (current()) {
        up.current = 0
        setAsked(closed)
      }
    } catch (caught) {
      if (current())
        setError(
          caught instanceof Error
            ? caught.message
            : (action.fallback ?? 'The change could not be saved. Try again.')
        )
    } finally {
      if (current()) {
        lock.current = false
        setBusy(false)
      }
    }
  }
  const Sheet = keepDrawn ? RisingConfirmSheet : ConfirmSheet
  return {
    busy,
    open: next => {
      if (lock.current) return
      generation.current++
      setError('')
      up.current = ++openings.current
      setAsked({
        action: next,
        visit: visit.current,
        opening: up.current,
        open: true
      })
    },
    sheet:
      // Android takes a hidden modal away at once.
      asked == null ||
      (!keepDrawn && !visible && Platform.OS === 'android') ? null : (
        <EasedHolds>
          <Sheet
            asked={asked}
            visible={visible}
            busy={busy}
            error={error}
            onClose={close}
            onConfirm={() => {
              confirm().catch(() => undefined)
            }}
            onGone={() => {
              gone(asked.opening)
            }}
          />
        </EasedHolds>
      )
  }
}

/**
 * The panel behind a sheet's words. With Reduce Motion on they come at once
 * at their full height, so there it stands as tall as it was, and what it
 * grows by fades in with them, and out again.
 */
function SheetPanel({ refused }: { refused: boolean }): React.ReactElement {
  const styles = getStyles(useTheme())
  const reduced = useMotionPreference(true)
  // The sheet's height as last laid out, with a refusal and without.
  const heights = useRef<{ plain?: number; refused?: number }>({})
  const raised = useHeldOpacity(refused ? 1 : 0)
  const { plain } = heights.current
  return (
    <View
      style={styles.fill}
      onLayout={({ nativeEvent }) => {
        heights.current[refused ? 'refused' : 'plain'] =
          nativeEvent.layout.height
      }}
    >
      <View
        testID="confirm-panel"
        style={[
          styles.panel,
          reduced && refused && plain != null ? { height: plain } : styles.whole
        ]}
      />
      {reduced && (
        <Animated.View
          testID="confirm-panel-raised"
          style={[
            styles.panel,
            refused ? styles.whole : { height: heights.current.refused },
            raised
          ]}
        />
      )}
    </View>
  )
}

interface ConfirmSheetProps {
  asked: Asked
  visible: boolean
  busy: boolean
  error: string
  onClose: () => void
  onConfirm: () => void
  /** It has left, or what holds it will see it out. */
  onGone: () => void
}

/** Its danger button, which crosses to its busy look and back. */
function ConfirmButton({
  action,
  busy,
  onConfirm
}: {
  action: ConfirmedAction
  busy: boolean
  onConfirm: () => void
}): React.ReactElement {
  const theme = useTheme()
  return (
    <InPlaceFade id={busy ? 'busy' : 'ready'}>
      <Button
        testID={action.testID}
        label={action.label}
        accessibilityLabel={action.accessibilityLabel}
        color={theme.dangerColor}
        busy={busy}
        onPress={onConfirm}
      />
    </InPlaceFade>
  )
}

/** The sheet that asks; not `visible`, it leaves as it last looked. */
function ConfirmSheet({
  asked: { action, opening },
  visible,
  busy,
  error,
  onClose,
  onConfirm,
  onGone
}: ConfirmSheetProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const last = useRef({ busy, error })
  if (visible) last.current = { busy, error }
  const drawn = last.current
  const refused = drawn.error !== ''
  const words = useMovedTransition(String(refused))
  // A `HeldSheet` draws it on its way out, and lets the screen's next sheet
  // come after it: that starts once there is no sheet to ask for.
  const held = useContext(ModalHoldContext) != null
  const gone = useRef(onGone)
  gone.current = onGone
  useLayoutEffect(() => {
    if (held && !visible) gone.current()
  }, [held, visible])
  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduced ? 'fade' : 'slide'}
      onRequestClose={onClose}
      onDismiss={onGone}
    >
      <View style={styles.scrim}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.dismissLabel ?? 'Cancel confirmation'}
          disabled={drawn.busy}
          style={styles.behind}
          onPress={onClose}
        />
        {/* Each opening draws its own, with nothing of the last one's. */}
        <View
          key={opening}
          style={styles.sheet}
          accessibilityLabel={action.sheetLabel ?? 'Confirm change'}
        >
          <SheetPanel refused={refused} />
          <Animated.View layout={words} style={styles.words}>
            <Text style={styles.title}>{action.title}</Text>
            <Text style={styles.detail}>{action.detail}</Text>
          </Animated.View>
          <Reveal shown={refused} gapBefore={theme.rem(SHEET_GAP_REM)}>
            <Text accessibilityRole="alert" style={styles.error}>
              {drawn.error}
            </Text>
          </Reveal>
          <ConfirmButton
            action={action}
            busy={drawn.busy}
            onConfirm={onConfirm}
          />
          <CancelAction
            destructivePrimary
            label="Cancel"
            disabled={drawn.busy}
            onPress={onClose}
          />
        </View>
      </View>
    </Modal>
  )
}

/**
 * The same, kept drawn while it leaves: the backdrop fades while the sheet
 * slides up, and both go back the same way when it closes
 * (`ui-state-animation`).
 */
function RisingConfirmSheet({
  asked: { action },
  visible,
  busy,
  error,
  onClose,
  onConfirm,
  onGone
}: ConfirmSheetProps): React.ReactElement | null {
  const theme = useTheme()
  const styles = getStyles(theme)
  // It leaves with the error or the spinner it showed.
  const last = useRef({ busy, error })
  if (visible) last.current = { busy, error }
  const drawn = last.current
  const motion = useStateMotion()
  const present = useSheetPresence(visible)
  const dim = useSharedValue(0)
  useEffect(() => {
    dim.value = motion.timing(visible ? 1 : 0)
  }, [visible, dim, motion])
  const dimmed = useAnimatedStyle(() => ({ opacity: dim.value }))
  const gone = useRef(onGone)
  gone.current = onGone
  useEffect(() => {
    if (!present) gone.current()
  }, [present])
  if (!present) return null
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <Animated.View style={[styles.behind, dimmed]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.dismissLabel ?? 'Cancel confirmation'}
            disabled={drawn.busy}
            style={styles.press}
            onPress={onClose}
          />
        </Animated.View>
        <RisingSheet
          up={visible}
          testID="confirmed-action-sheet"
          style={[styles.sheet, styles.surface]}
          accessibilityLabel={action.sheetLabel ?? 'Confirm change'}
        >
          <Text style={styles.title}>{action.title}</Text>
          <Text style={styles.detail}>{action.detail}</Text>
          <Expanding
            testID="confirmed-action-error"
            open={drawn.error !== ''}
            gap={theme.rem(SHEET_GAP_REM)}
          >
            <Text accessibilityRole="alert" style={styles.error}>
              {drawn.error}
            </Text>
          </Expanding>
          <ConfirmButton
            action={action}
            busy={drawn.busy}
            onConfirm={onConfirm}
          />
          <CancelAction
            destructivePrimary
            label="Cancel"
            disabled={drawn.busy}
            onPress={onClose}
          />
        </RisingSheet>
      </View>
    </Modal>
  )
}

/** The space between the sheet's lines and buttons, in rem. */
const SHEET_GAP_REM = 0.75

/** The sheet's own surface. */
const surface = (theme: Theme): ViewStyle => ({
  backgroundColor: theme.cardBackgroundColor,
  borderTopLeftRadius: theme.rem(1),
  borderTopRightRadius: theme.rem(1)
})

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: { flex: 1, justifyContent: 'flex-end' },
  press: { flex: 1 },
  surface: surface(theme),
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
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
    padding: theme.rem(1.25),
    paddingBottom: theme.rem(2),
    gap: theme.rem(SHEET_GAP_REM)
  },
  panel: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    left: 0,
    ...surface(theme)
  },
  whole: { top: 0 },
  words: { gap: theme.rem(SHEET_GAP_REM) },
  title: {
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.125)
  },
  detail: {
    color: theme.secondaryTextColor,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35)
  },
  error: { color: theme.dangerColor }
}))
