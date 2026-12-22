import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedProps,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import Svg, { Rect, type RectProps } from 'react-native-svg'
import { scheduleOnRN } from 'react-native-worklets'

import { CrossFade } from '../components/CrossFade'
import { EASE_OUT } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { lightHaptic } from '../scoring/lightHaptic'
import { pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** How long Confirm is held before the changes run. */
export const HOLD_MS = 2000

/** With reduced motion the trace comes a quarter at a time, as often. */
const QUARTERS = 4
const STEP_MS = HOLD_MS / QUARTERS

// `useMotionPreference` chose the motion, so Reanimated's own reading of the
// setting must not skip it.

/** Linear: the trace moves at the pace of the clock it stands for. */
const TRACE = {
  duration: HOLD_MS,
  easing: Easing.linear,
  reduceMotion: ReduceMotion.Never
}
/** Back to the start, from wherever it is. */
const RETURN = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const QUARTER_IN = { ...RETURN, duration: 160 }
const QUARTER_OUT = { ...RETURN, duration: 120 }

const STROKE = 3

const AnimatedRect = Animated.createAnimatedComponent(Rect)

/** The outline's length: two straight runs and two semicircular ends. */
export function pillPerimeter(width: number, height: number): number {
  return 2 * (width - height) + Math.PI * height
}

/**
 * A pill that runs its action only after it has been held for two
 * seconds. The outline is traced round while it is held; letting go early,
 * or the press being taken away, runs the trace back to its start and runs
 * nothing, and a new hold takes it from where it then is. Held in full, the
 * trace stays whole while the changes run, and runs back, should the pill
 * still be there, once none does: until it is back the pill takes no hold.
 * With reduced motion the trace fades in a quarter at a time, and out.
 */
export function HoldToConfirm({
  onConfirm,
  busy = false,
  running = busy,
  disabled = false
}: {
  onConfirm: () => void
  /** The changes are running: the pill says so and takes no hold. */
  busy?: boolean
  /** Some change is running, though others could be held for. */
  running?: boolean
  /** Tess is answering something else: the pill takes no hold until she has. */
  disabled?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  // The part of the outline traced, 0 to 1, and with reduced motion the
  // quarters of it on show.
  const progress = useSharedValue(0)
  const [quarters, setQuarters] = useState(0)
  // After a finished hold: the trace whole, then on its way back.
  const [finished, setFinished] = useState<'whole' | 'returning'>()
  // The hold's timers, in an object the unmount cleanup can still reach.
  const hold = useRef({
    timers: [] as Array<ReturnType<typeof setTimeout>>
  }).current
  const view = useRef<React.ComponentRef<typeof View>>(null)

  const width = theme.rem(15)
  const height = theme.rem(3)
  const outline = {
    x: STROKE / 2,
    y: STROKE / 2,
    width: width - STROKE,
    height: height - STROKE
  }
  const perimeter = pillPerimeter(outline.width, outline.height)

  const stop = useCallback((): void => {
    for (const timer of hold.timers) clearTimeout(timer)
    hold.timers = []
  }, [hold])
  useEffect(() => stop, [stop])

  const back = useCallback(
    (whenBack?: () => void): void => {
      setQuarters(0)
      progress.value = withTiming(0, reduced ? QUARTER_OUT : RETURN, done => {
        if (done === true && whenBack != null) scheduleOnRN(whenBack)
      })
    },
    [progress, reduced]
  )

  const off = busy || disabled || finished != null
  /** Lets go of a hold under way. */
  const release = useCallback((): void => {
    if (hold.timers.length === 0) return
    stop()
    back()
  }, [back, hold, stop])
  // A hold under way when the pill is turned off is let go.
  useEffect(() => {
    if (off) release()
  }, [off, release])

  const rest = useCallback(() => {
    setFinished(undefined)
  }, [])
  useEffect(() => {
    if (finished !== 'whole' || running) return
    setFinished('returning')
    back(rest)
  }, [back, finished, rest, running])

  const start = (): void => {
    if (off) return
    stop()
    if (reduced)
      for (let quarter = 1; quarter < QUARTERS; ++quarter)
        hold.timers.push(
          setTimeout(() => {
            setQuarters(quarter)
          }, quarter * STEP_MS)
        )
    else progress.value = withTiming(1, TRACE)
    hold.timers.push(
      setTimeout(() => {
        hold.timers = []
        progress.value = 1
        setQuarters(QUARTERS)
        setFinished('whole')
        lightHaptic(view.current)
        onConfirm()
      }, HOLD_MS)
    )
  }

  const traced = useAnimatedProps(
    () => ({ strokeDashoffset: perimeter * (1 - progress.value) }),
    [perimeter]
  )
  const label = busy ? lstrings.tess_confirming : lstrings.tess_hold_confirm
  const line: RectProps = {
    ...outline,
    rx: outline.height / 2,
    ry: outline.height / 2,
    fill: 'none',
    strokeWidth: STROKE
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={lstrings.tess_hold_hint}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPressIn={start}
      onPressOut={release}
      style={{ alignSelf: 'flex-start' }}
    >
      <View
        ref={view}
        testID="Tess hold"
        style={[styles.pill, { width, height }]}
      >
        <Svg width={width} height={height} style={styles.outline}>
          <Rect {...line} stroke={theme.defaultBorderColor} />
          {reduced ? (
            Array.from({ length: QUARTERS }, (_, at) => (
              <Quarter
                key={at}
                line={line}
                at={at}
                length={perimeter / QUARTERS}
                shown={at < quarters}
              />
            ))
          ) : (
            <AnimatedRect
              testID="Tess hold trace"
              {...line}
              stroke={theme.successColor}
              strokeDasharray={`${perimeter} ${perimeter}`}
              animatedProps={traced}
            />
          )}
        </Svg>
        <CrossFade of={label}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.label, { paddingHorizontal: pillPadding(height) }]}
          >
            {label}
          </Text>
        </CrossFade>
      </View>
    </Pressable>
  )
}

/** One quarter of the trace, which fades in and out where it stands. */
function Quarter({
  line,
  at,
  length,
  shown
}: {
  line: RectProps
  /** Which of them, from the outline's start. */
  at: number
  length: number
  shown: boolean
}): React.ReactElement {
  const theme = useTheme()
  const opacity = useSharedValue(shown ? 1 : 0)
  useEffect(() => {
    opacity.value = withTiming(shown ? 1 : 0, shown ? QUARTER_IN : QUARTER_OUT)
  }, [opacity, shown])
  const faded = useAnimatedProps(() => ({ strokeOpacity: opacity.value }))
  return (
    <AnimatedRect
      testID="Tess hold quarter"
      {...line}
      stroke={theme.successColor}
      strokeDasharray={`${length} ${length * (QUARTERS - 1)}`}
      strokeDashoffset={-at * length}
      animatedProps={faded}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  pill: {
    borderRadius: theme.radiusPill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.cardBackgroundColor
  },
  outline: { position: 'absolute', left: 0, top: 0, pointerEvents: 'none' },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600',
    color: theme.primaryTextColor
  }
}))
