<<<<<<< origin/develop
import React, { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
=======
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'
>>>>>>> paul/schedulingImprovements

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CancelAction } from './CancelAction'
<<<<<<< origin/develop
import { Expanding } from './Expanding'
import { Modal } from './Modal'
import { Reveal } from './Reveal'
import { RisingSheet, useSheetPresence } from './RisingSheet'
import { useLastDefined, useStateMotion } from './stateMotion'
=======
import { CrossFade } from './CrossFade'
import { EasedHolds, useEasedOpacity } from './EasedHolds'
import { Modal } from './Modal'
import { useModalPresence } from './modalPresence'
import { useMovedTransition } from './presenceMotion'
import { Reveal } from './Reveal'
>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
export interface ConfirmedActionOptions {
  /**
   * Keeps the sheet drawn while it leaves: it slides up and back down while
   * its backdrop fades, on the UI thread, and goes on showing what it asked
   * until it has gone (`ui-state-animation`). Left out, the sheet is drawn
   * while the action is open and the `Modal` slides it in and out itself.
   */
  keepDrawn?: boolean
}

/** One owner/visit, one confirmed write; obsolete responses cannot affect a new visit. */
=======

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
 */
>>>>>>> paul/schedulingImprovements
export function useConfirmedAction(
  owner: unknown,
  identity: string,
  options: ConfirmedActionOptions = {}
): {
  open: (action: ConfirmedAction) => void
  busy: boolean
  /** The question, or none; a `HeldSheet` around it has it leave as it came. */
  sheet: React.ReactElement | null
} {
<<<<<<< origin/develop
  const theme = useTheme()
  const styles = getStyles(theme)
  const [action, setAction] = useState<
    ConfirmedAction & { visit: { owner: unknown; identity: string } }
  >()
  // The question on show: one on its way out is answered no more.
  const asked = useRef(action)
  asked.current = action
  const reduced = useMotionPreference(true)
=======
  const presence = useModalPresence()
  const [asked, setAsked] = useState<Asked>()
>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
    if (
      lock.current ||
      asked.current !== action ||
      action?.visit !== visit.current
    )
      return
=======
    if (lock.current || !visible || up.current !== asked.opening) return
    const { action } = asked
>>>>>>> paul/schedulingImprovements
    lock.current = true
    const token = ++generation.current
    const current = (): boolean => alive.current && generation.current === token
    setError('')
    try {
<<<<<<< origin/develop
      const running = action.run(current)
      if (running != null) {
        setBusy(true)
        await running
      }
      if (current()) {
        // Answered: a second press before the next render does nothing.
        asked.current = undefined
        setAction(undefined)
=======
      await action.run(current)
      if (current()) {
        up.current = 0
        setAsked(closed)
>>>>>>> paul/schedulingImprovements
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
  const open = action?.visit === visit.current
  const shown = useLastDefined(open ? action : undefined)
  // Kept drawn, the sheet leaves with the error or the spinner it showed.
  const last = useRef({ error, busy })
  if (open) last.current = { error, busy }
  const motion = useStateMotion()
  const present = useSheetPresence(open)
  const dim = useSharedValue(0)
  useEffect(() => {
    dim.value = motion.timing(open ? 1 : 0)
  }, [open, dim, motion])
  const dimmed = useAnimatedStyle(() => ({ opacity: dim.value }))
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
<<<<<<< origin/develop
      options.keepDrawn === true ? (
        // The backdrop fades while the sheet slides up, and both go back the
        // same way when it closes (`ui-state-animation`).
        shown == null || !present ? null : (
          <Modal
            visible
            transparent
            animationType="none"
            onRequestClose={close}
          >
            <View style={styles.scrim}>
              <Animated.View style={[styles.behind, dimmed]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    shown.dismissLabel ?? 'Cancel confirmation'
                  }
                  disabled={busy}
                  style={styles.fill}
                  onPress={close}
                />
              </Animated.View>
              <RisingSheet
                up={open}
                testID="confirmed-action-sheet"
                style={styles.sheet}
                accessibilityLabel={shown.sheetLabel ?? 'Confirm change'}
              >
                <Text style={styles.title}>{shown.title}</Text>
                <Text style={styles.detail}>{shown.detail}</Text>
                <Expanding
                  testID="confirmed-action-error"
                  open={last.current.error !== ''}
                  gap={theme.rem(SHEET_GAP_REM)}
                >
                  <Text accessibilityRole="alert" style={styles.error}>
                    {last.current.error}
                  </Text>
                </Expanding>
                <Button
                  testID={shown.testID}
                  label={shown.label}
                  accessibilityLabel={shown.accessibilityLabel}
                  color={theme.dangerColor}
                  busy={last.current.busy}
                  onPress={() => {
                    confirm().catch(() => undefined)
                  }}
                />
                <CancelAction
                  destructivePrimary
                  label="Cancel"
                  disabled={last.current.busy}
                  onPress={close}
                />
              </RisingSheet>
            </View>
          </Modal>
        )
      ) : action?.visit !== visit.current ? null : (
        <Modal
          visible
          transparent
          animationType={reduced ? 'fade' : 'slide'}
          onRequestClose={close}
        >
          <View style={styles.scrim}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={action.dismissLabel ?? 'Cancel confirmation'}
              disabled={busy}
              style={styles.behind}
              onPress={close}
            />
            <View
              style={styles.sheet}
              accessibilityLabel={action.sheetLabel ?? 'Confirm change'}
            >
              <Text style={styles.title}>{action.title}</Text>
              <Text style={styles.detail}>{action.detail}</Text>
              <Reveal shown={error !== ''} gapBefore={theme.rem(0.75)}>
                <Text accessibilityRole="alert" style={styles.error}>
                  {error}
                </Text>
              </Reveal>
              <Button
                testID={action.testID}
                label={action.label}
                accessibilityLabel={action.accessibilityLabel}
                color={theme.dangerColor}
                busy={busy}
                onPress={() => {
                  confirm().catch(() => undefined)
                }}
              />
              <CancelAction
                destructivePrimary
                label="Cancel"
                disabled={busy}
                onPress={close}
              />
            </View>
          </View>
        </Modal>
      )
  }
}
/** The space between the sheet's lines and buttons, in rem. */
const SHEET_GAP_REM = 0.75
=======
      // Android takes a hidden modal away at once.
      asked == null || (!visible && Platform.OS === 'android') ? null : (
        <EasedHolds>
          <ConfirmSheet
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
  const raised = useEasedOpacity(refused ? 1 : 0)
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

/** The sheet that asks; not `visible`, it leaves as it last looked. */
function ConfirmSheet({
  asked: { action, opening },
  visible,
  busy,
  error,
  onClose,
  onConfirm,
  onGone
}: {
  asked: Asked
  visible: boolean
  busy: boolean
  error: string
  onClose: () => void
  onConfirm: () => void
  onGone: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const last = useRef({ busy, error })
  if (visible) last.current = { busy, error }
  const drawn = last.current
  const refused = drawn.error !== ''
  const words = useMovedTransition(String(refused))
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
          <Reveal shown={refused} gapBefore={theme.rem(0.75)}>
            <Text accessibilityRole="alert" style={styles.error}>
              {drawn.error}
            </Text>
          </Reveal>
          <CrossFade id={drawn.busy ? 'busy' : 'ready'}>
            <Button
              testID={action.testID}
              label={action.label}
              accessibilityLabel={action.accessibilityLabel}
              color={theme.dangerColor}
              busy={drawn.busy}
              onPress={onConfirm}
            />
          </CrossFade>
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
>>>>>>> paul/schedulingImprovements

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: { flex: 1, justifyContent: 'flex-end' },
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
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
    padding: theme.rem(1.25),
    paddingBottom: theme.rem(2),
<<<<<<< origin/develop
    gap: theme.rem(SHEET_GAP_REM),
=======
    gap: theme.rem(0.75)
  },
  panel: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.cardBackgroundColor,
>>>>>>> paul/schedulingImprovements
    borderTopLeftRadius: theme.rem(1),
    borderTopRightRadius: theme.rem(1)
  },
  whole: { top: 0 },
  words: { gap: theme.rem(0.75) },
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
