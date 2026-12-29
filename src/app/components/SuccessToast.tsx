import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Platform, Text, useWindowDimensions, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { GlassView } from './GlassView'
import { noticeKeyboardGap } from './keyboardGap'
import type { NoticeCovers } from './noticeCovers'
import { type NoticeKeyboard, useNoticeKeyboard } from './noticeKeyboard'
import { EASE_OUT } from './presenceMotion'
import { useLeaving } from './Reveal'
import { floatingBarTop } from './Screen'
import { steadyTiming } from './stateMotion'
import { useBreakpoint } from './useBreakpoint'
import { useMotionPreference } from './useMotionPreference'

// A notice rises into place from the bar it sits over, fading in, and sinks
// back as it fades out, a little faster; with Reduce Motion on it only fades.
// `useMotionPreference` chose, so Reanimated's own reading of the setting
// must not skip it.
const RISE = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const SINK = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
/** How far below its place a notice starts and ends. */
const DROP = 24
// With Reduce Motion on, a notice whose place moves goes there unseen.
const FADE_OUT = { ...SINK, duration: 120 }
const FADE_IN = { ...SINK, duration: 160 }

/**
 * How far a notice is drawn from the `bottom` it mounted with; negative is
 * up. Its foot stands `gap` above an open keyboard, wherever it rests, and a
 * keyboard shorter than its resting place moves nothing. In a window too short
 * for that it stops under the window's top.
 */
export function noticeShift(at: {
  /** The notice's own rise, 0 to 1. */
  entered: number
  reduced: boolean
  /** How far its resting place has moved since it mounted; negative is up. */
  rest: number
  /** The `bottom` it mounted with. */
  mounted: number
  /** The room it keeps over the keyboard. */
  gap: number
  /** The keyboard, as `useNoticeKeyboard` gives it. */
  height: number
  open: number
  /** The shift that puts its head at the window's top. */
  highest: number
}): number {
  'worklet'
  const lift = Math.min(
    0,
    at.height + (at.mounted - at.gap - at.rest) * at.open
  )
  const place = Math.max(at.rest + lift, Math.min(at.rest, at.highest))
  return place + (at.reduced ? 0 : (1 - at.entered) * DROP)
}

/** How long a notice stands before it leaves. */
const STANDS_MS = 5000

const noticeKey = (notice: SuccessNotice): string => String(notice.id)

export interface SuccessNotice {
  id: number
  message: string
  /** A failure: drawn on the danger colour, never as a confirmation. */
  tone?: 'error'
}

/**
 * A shell's notices, held apart from the shell's state: showing one draws
 * only the `ChannelToast` that reads it, not the shell and every scene it
 * holds.
 */
export interface NoticeChannel {
  /** Shows a notice, replacing the one before. Stable. */
  show: (notice: SuccessNotice) => void
  subscribe: (listener: () => void) => () => void
  /** The notice last shown. */
  current: () => SuccessNotice | undefined
}

export function noticeChannel(): NoticeChannel {
  let notice: SuccessNotice | undefined
  const listeners = new Set<() => void>()
  return {
    show: next => {
      notice = next
      for (const listener of listeners) listener()
    },
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    current: () => notice
  }
}

/** The toast of a channel's notices, as `SuccessToast` draws them. */
export function ChannelToast({
  channel,
  ...props
}: Omit<React.ComponentProps<typeof SuccessToast>, 'notice'> & {
  channel: NoticeChannel
}): React.ReactElement | null {
  const notice = useSyncExternalStore(
    channel.subscribe,
    channel.current,
    channel.current
  )
  return <SuccessToast notice={notice} {...props} />
}

/**
 * Shell-level confirmation survives the screen that submitted the change.
 * It carries confirmations on the blue tint, and failures, when the notice's
 * `tone` is `'error'`, in the same pill on the theme's danger colour. Each
 * notice rises in, and sinks away after five seconds or as the next rises.
 * Given `covers`, those are five seconds in which it could be read.
 * It stands above the on-screen keyboard while one is up, clear of a field
 * scrolled to the keyboard.
 */
export function SuccessToast({
  notice,
  bannerHeight = 0,
  navigationHeight,
  clear,
  covers,
  onEnded
}: {
  notice?: SuccessNotice
  navigationHeight?: number
  /** The offline banner's height while it shows: the toast rides above it. */
  bannerHeight?: number
  /**
   * In a scene of its own, which has no bar: the height of what floats over
   * the scene's foot (Search's dock), which the toast stands above.
   */
  clear?: number
  /**
   * What can keep the notice from being read, such as a sheet over the
   * screen: covered, it waits, and its time goes on once uncovered.
   */
  covers?: NoticeCovers
  /** Told of a notice whose five seconds are up, as it starts to leave. */
  onEnded?: (notice: SuccessNotice) => void
}): React.ReactElement | null {
  const theme = useTheme()
  const insets = useInsets()
  const phone = useBreakpoint() === 'phone'
  const reduced = useMotionPreference(true)
  const keyboard = useNoticeKeyboard(insets.bottom)
  // The notice whose five seconds are up.
  const [ended, setEnded] = useState<number>()
  const onTimeUp = useRef(onEnded)
  onTimeUp.current = onEnded
  useEffect(() => {
    if (notice == null) return
    let left = STANDS_MS
    let from = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | undefined
    const heard = (): void => {
      if (covers?.covered() === true) {
        if (timer == null) return
        clearTimeout(timer)
        timer = undefined
        left -= Date.now() - from
      } else if (timer == null) {
        from = Date.now()
        timer = setTimeout(() => {
          // It ends once, whatever covers the screen after.
          stop?.()
          stop = undefined
          setEnded(notice.id)
          onTimeUp.current?.(notice)
        }, left)
      }
    }
    heard()
    stop = covers?.subscribe(heard)
    return () => {
      stop?.()
      clearTimeout(timer)
    }
  }, [notice, covers])
  const live = notice == null || notice.id === ended ? undefined : notice
  const listed = useMemo(() => (live == null ? [] : [live]), [live])
  const { entries, gone } = useLeaving(listed, noticeKey)
  const bottom =
    clear != null
      ? insets.bottom + clear + theme.rem(1)
      : phone
        ? floatingBarTop({
            theme,
            platform: Platform.OS,
            insetBottom: insets.bottom,
            navigationHeight,
            banner: bannerHeight
          }) + theme.rem(1)
        : insets.bottom + bannerHeight + theme.rem(2)
  if (entries.length === 0) return null
  // The notice on show first, then those still sinking away.
  const drawn = [
    ...entries.filter(entry => entry.shown),
    ...entries.filter(entry => !entry.shown)
  ]
  return (
    <>
      {drawn.map(entry => (
        <ToastPill
          key={entry.key}
          notice={entry.item}
          shown={entry.shown}
          reduced={reduced}
          bottom={bottom}
          gap={noticeKeyboardGap(theme, Platform.OS)}
          keyboard={keyboard}
          onGone={() => {
            gone(entry.key)
          }}
        />
      ))}
    </>
  )
}

/** One notice: read out while on show; sinking away, it is not. */
function ToastPill({
  notice,
  shown,
  reduced,
  bottom,
  gap,
  keyboard,
  onGone
}: {
  notice: SuccessNotice
  shown: boolean
  reduced: boolean
  /** Its resting place, above the window's foot. */
  bottom: number
  /** The room it keeps over the keyboard. */
  gap: number
  keyboard: NoticeKeyboard
  onGone: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const progress = useSharedValue(0)
  const ended = useRef(onGone)
  ended.current = onGone
  const gone = useCallback(() => {
    ended.current()
  }, [])
  useEffect(() => {
    // On a steady clock: it often comes as a phone's keyboard does, which
    // holds the app.
    if (shown) progress.value = steadyTiming(1, RISE)
    else
      progress.value = withTiming(0, SINK, done => {
        if (done === true) scheduleOnRN(gone)
      })
  }, [shown, progress, gone])
  // The offline banner moves the resting place. The `bottom` drawn stays as
  // it mounted, and the pill is moved from there.
  const [mounted] = useState(bottom)
  const rest = useSharedValue(0)
  const seen = useSharedValue(1)
  const moved = useRef(0)
  useEffect(() => {
    const to = mounted - bottom
    if (to === moved.current) return
    moved.current = to
    if (!reduced) {
      rest.value = withTiming(to, RISE)
      return
    }
    seen.value = withTiming(0, FADE_OUT, done => {
      if (done !== true) return
      rest.value = to
      seen.value = withTiming(1, FADE_IN)
    })
  }, [bottom, mounted, reduced, rest, seen])
  const { height, open } = keyboard
  const windowHeight = useWindowDimensions().height
  const top = useInsets().top
  const tall = useSharedValue(0)
  const motion = useAnimatedStyle(
    () => ({
      opacity: progress.value * seen.value,
      transform: [
        {
          translateY: noticeShift({
            entered: progress.value,
            reduced,
            rest: rest.value,
            mounted,
            gap,
            height: height.value,
            open: open.value,
            highest: mounted + tall.value + top - windowHeight
          })
        }
      ]
    }),
    [reduced, mounted, gap, top, windowHeight]
  )
  return (
    <Animated.View
      pointerEvents="none"
      testID="notice-toast"
      aria-hidden={!shown}
      onLayout={event => {
        tall.value = event.nativeEvent.layout.height
      }}
      style={[styles.position, { bottom: mounted }, motion]}
    >
      <GlassView radius={theme.rem(2)} androidBlur style={styles.glass}>
        <View
          style={
            notice.tone === 'error'
              ? [styles.tint, styles.errorTint]
              : styles.tint
          }
        >
          <Text
            accessibilityLiveRegion={shown ? 'polite' : undefined}
            accessibilityRole={shown ? 'alert' : undefined}
            style={styles.text}
          >
            {notice.message}
          </Text>
        </View>
      </GlassView>
    </Animated.View>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  position: {
    position: 'absolute',
    left: theme.rem(1),
    right: theme.rem(1),
    alignItems: 'center',
    zIndex: 100
  },
  glass: {
    borderRadius: theme.rem(2),
    overflow: 'hidden',
    maxWidth: theme.rem(32)
  },
  tint: {
    backgroundColor: 'rgba(23, 105, 210, 0.82)',
    borderWidth: 1,
    borderColor: 'rgba(180, 214, 255, 0.65)',
    borderRadius: theme.rem(2),
    paddingHorizontal: theme.rem(1.5),
    paddingVertical: theme.rem(0.8)
  },
  // A failure: the danger colour at the blue tint's opacity, rimmed in pale red.
  // On a dark sheet that colour is pale, for words: the app's own red, as over
  // any other screen, holds white ones.
  errorTint: {
    backgroundColor: translucent(
      theme.scoringSheet === true ? tsBallpark.dangerColor : theme.dangerColor,
      0.82
    ),
    borderColor: 'rgba(255, 218, 214, 0.65)'
  },
  text: {
    color: '#ffffff',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    textAlign: 'center'
  }
}))

/** A theme's `#rrggbb` colour at an opacity, as CSS rgba(). */
function translucent(hex: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16))
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
