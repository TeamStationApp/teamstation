import React, { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CancelAction } from './CancelAction'
import { Expanding } from './Expanding'
import { Modal } from './Modal'
import { Reveal } from './Reveal'
import { RisingSheet, useSheetPresence } from './RisingSheet'
import { useLastDefined, useStateMotion } from './stateMotion'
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
   * Keeps the sheet drawn while it leaves: it slides up and back down while
   * its backdrop fades, on the UI thread, and goes on showing what it asked
   * until it has gone (`ui-state-animation`). Left out, the sheet is drawn
   * while the action is open and the `Modal` slides it in and out itself.
   */
  keepDrawn?: boolean
}

/** One owner/visit, one confirmed write; obsolete responses cannot affect a new visit. */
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
  const theme = useTheme()
  const styles = getStyles(theme)
  const [action, setAction] = useState<
    ConfirmedAction & { visit: { owner: unknown; identity: string } }
  >()
  // The question on show: one on its way out is answered no more.
  const asked = useRef(action)
  asked.current = action
  const reduced = useMotionPreference(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const generation = useRef(0)
  const alive = useRef(true)
  const visit = useRef({ owner, identity })
  // Invalidate during render, before an old promise can complete between commit/effect.
  if (visit.current.owner !== owner || visit.current.identity !== identity) {
    visit.current = { owner, identity }
    generation.current++
    lock.current = false
  }
  useEffect(() => {
    setAction(undefined)
    setBusy(false)
    setError('')
  }, [owner, identity])
  useEffect(() => {
    alive.current = true
    const requests = generation
    return () => {
      alive.current = false
      requests.current++
    }
  }, [])
  const close = (): void => {
    if (lock.current) return
    generation.current++
    setAction(undefined)
    setError('')
  }
  const confirm = async (): Promise<void> => {
    if (
      lock.current ||
      asked.current !== action ||
      action?.visit !== visit.current
    )
      return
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
        // Answered: a second press before the next render does nothing.
        asked.current = undefined
        setAction(undefined)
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
      setAction({ ...next, visit: visit.current })
    },
    sheet:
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
    backgroundColor: theme.cardBackgroundColor,
    padding: theme.rem(1.25),
    paddingBottom: theme.rem(2),
    gap: theme.rem(SHEET_GAP_REM),
    borderTopLeftRadius: theme.rem(1),
    borderTopRightRadius: theme.rem(1)
  },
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
