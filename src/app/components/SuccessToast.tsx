import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Platform, Text, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GlassView } from './GlassView'
import { EASE_OUT } from './presenceMotion'
import { useLeaving } from './Reveal'
import { floatingBarTop } from './Screen'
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
 */
export function SuccessToast({
  notice,
  bannerHeight = 0,
  navigationHeight,
  clear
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
}): React.ReactElement | null {
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const phone = useBreakpoint() === 'phone'
  const reduced = useMotionPreference(true)
  // The notice whose five seconds are up.
  const [ended, setEnded] = useState<number>()
  useEffect(() => {
    if (notice == null) return
    const timer = setTimeout(() => {
      setEnded(notice.id)
    }, 5000)
    return () => {
      clearTimeout(timer)
    }
  }, [notice])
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
          style={[styles.position, { bottom }]}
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
  style,
  onGone
}: {
  notice: SuccessNotice
  shown: boolean
  reduced: boolean
  style: React.ComponentProps<typeof Animated.View>['style']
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
    if (shown) progress.value = withTiming(1, RISE)
    else
      progress.value = withTiming(0, SINK, done => {
        if (done === true) scheduleOnRN(gone)
      })
  }, [shown, progress, gone])
  const motion = useAnimatedStyle(
    () => ({
      opacity: progress.value,
      transform: [{ translateY: reduced ? 0 : (1 - progress.value) * DROP }]
    }),
    [reduced]
  )
  return (
    <Animated.View
      pointerEvents="none"
      testID="notice-toast"
      aria-hidden={!shown}
      style={[style, motion]}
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
  errorTint: {
    backgroundColor: translucent(theme.dangerColor, 0.82),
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
