import React, { useEffect, useRef, useState } from 'react'
import {
  type LayoutChangeEvent,
  PanResponder,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  cancelAnimation,
  Extrapolation,
  interpolate,
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

import { SIZE_EASE } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { REDUCED_MS } from '../components/stateMotion'
import { useEased } from '../components/useEased'
import { useEasedNumber } from '../components/useEasedNumber'
import { useMotionPreference } from '../components/useMotionPreference'
import { useTheme } from '../theme/ThemeContext'
import { RosterSelectorDrag } from './RosterSelectorDrag'
import { SettledItem } from './SettledList'
/** The thumb's slide to a tab, or to a finger that takes it up. */
const SLIDE = { duration: 150, reduceMotion: ReduceMotion.Never }
/**
 * The thumb's way back under a finger that holds it when the pill moved under
 * both. Fastest first: a pill that eases to its place begins it anew in every
 * frame, and a slow start would leave the thumb behind until the pill stops.
 */
const CATCH_UP = { ...SLIDE, easing: SIZE_EASE }
/** One finger on the pill of a phone, from when it comes down. */
interface PillTouch {
  /** Where the pill stands in the window, once the first read has answered. */
  left?: number
  /** Where the finger is, once it slides. */
  x?: number
  /** Whether the finger has the thumb. */
  held: boolean
}
export const rosterSegmentAt = (
  x: number,
  left: number,
  width: number,
  count = 2
): number =>
  Math.max(
    0,
    Math.min(count - 1, Math.floor(((x - left) / Math.max(1, width)) * count))
  )
/**
 * The thumb's width: one segment of the pill, as a share of it, so that it
 * follows a pill whose width eases. Yoga resolves an absolutely placed
 * child's percentage width against the space a content-sized pill was
 * offered, not the pill's own width, so on a phone a `50%` thumb ran over
 * most of Set Defense: there (not `shared`) it is a segment of the measured
 * pill, and none is drawn before it is measured.
 */
export const rosterThumbWidth = (
  width: number,
  count: number,
  shared: boolean
): number | `${number}%` =>
  shared ? `${100 / count}%` : width > 0 ? width / count : 0
/**
 * A tab's width: an equal share of its pill. In one that fits its labels every
 * tab needs the widest label's width, and shares what the pill has beyond that:
 * so the tabs ease with a pill that takes its room or gives it back, where a
 * width of their own would have them jump in it as it starts.
 */
export function rosterTabWidth({
  count,
  fitContent,
  filled,
  labelWidth
}: {
  count: number
  fitContent: boolean
  filled: boolean
  /** The widest label's, 0 until it is measured. */
  labelWidth: number
}): ViewStyle {
  if (!fitContent || (filled && labelWidth === 0))
    return { width: `${100 / count}%` }
  const needed = labelWidth + 24
  if (labelWidth === 0) return { minWidth: needed }
  return {
    flexGrow: 1,
    flexBasis: needed,
    // One that takes all of its room has no more than that, however long its
    // labels are.
    flexShrink: filled ? 1 : 0,
    minWidth: filled ? 0 : needed
  }
}
export function RosterSelector({
  labels,
  captions,
  captioned = true,
  accessibilityLabels,
  labelPrefix = '',
  compact = false,
  fitContent = false,
  filled = false,
  value,
  onChange
}: {
  labels: string[]
  /** One caption per segment, shown in a row above the pill. */
  captions?: string[]
  /**
   * Whether the captions are on show. They fade in and out, and in a
   * `SettledList` the pill eases to where they leave it.
   */
  captioned?: boolean
  /** Each tab's accessible name, when it differs from its visible label. */
  accessibilityLabels?: string[]
  labelPrefix?: string
  compact?: boolean
  /** As wide as its labels need, centred in its room. */
  fitContent?: boolean
  /** One that fits its labels takes all of its room, easing there and back. */
  filled?: boolean
  /** The chosen segment, or -1 for none: no thumb and no segment selected. */
  value: number
  onChange: (value: number) => void
}): React.ReactElement {
  const theme = useTheme()
  const count = labels.length
  const [width, setWidth] = useState(0)
  const [labelWidth, setLabelWidth] = useState(0)
  const window = useWindowDimensions()
  const frame = `${window.width}x${window.height}`
  // A crowded Defense tab's is shorter.
  const height = useEasedNumber(
    fitContent && !filled ? 36 : fitContent || compact ? 40 : 48,
    frame
  )
  // How much of the room around it one that fits its labels has taken.
  const taken = useEasedNumber(filled ? 1 : 0, frame)
  // Each side by its own name: a browser drops an animated `paddingVertical`,
  // which is no CSS property.
  const padded = useAnimatedStyle(() => ({
    paddingTop: 6 * (1 - taken.value),
    paddingBottom: 6 * (1 - taken.value)
  }))
  const beside = useAnimatedStyle(() => ({ flexGrow: (1 - taken.value) / 2 }))
  const fitted = useAnimatedStyle(() => ({ flexGrow: taken.value }))
  const shell = useAnimatedStyle(() => ({ minHeight: height.value }))
  const root = useRef<React.ComponentRef<typeof View>>(null)
  // Where the thumb stands, in tabs from the first: a pill whose width changes
  // as the thumb slides leaves the slide alone.
  const thumb = useSharedValue(Math.max(0, value))
  // How far the thumb still is from there, as a finger takes it up.
  const behind = useSharedValue(0)
  const reduced = useMotionPreference()
  // With none chosen it fades out where it is, and fades in at the next one.
  const chosen = useEased(value >= 0)
  // Under Reduce Motion it fades out where it was and in where it goes.
  const dip = useSharedValue(1)
  // Its place as a share of the pill it was measured in, where it can be.
  const shared = Platform.OS === 'web' || !fitContent
  const track = useSharedValue(0)
  // Where it is drawn, in tabs from the first: in the pill, wherever the finger
  // goes while the thumb comes to it.
  const place = useDerivedValue(() =>
    Math.max(0, Math.min(count - 1, thumb.value + behind.value))
  )
  const shown = useDerivedValue(() => chosen.value * dip.value)
  const animated = useAnimatedStyle(() => ({
    left: shared
      ? `${(100 * place.value) / count}%`
      : (place.value * track.value) / count,
    opacity: shown.value
  }))
  const placed = useRef(value >= 0)
  const tabs = labels.join('\n')
  const among = useRef(tabs)
  const latest = useRef({ value, width, onChange, count })
  latest.current = { value, width, onChange, count }
  /**
   * The finger sliding the thumb, or that may begin to. Where the pill stands
   * is known for this finger alone and forgotten with it: on iOS a covered
   * screen waits beside the window, and nothing lays out again as it comes back.
   */
  const finger = useRef<PillTouch>(undefined)
  /** Has the thumb under the finger: at once if it is there, else easing. */
  const follow = (touch: PillTouch, pillMoved = false): void => {
    const { width, count } = latest.current
    const tab = width / count
    if (tab === 0 || touch.left == null || touch.x == null) return
    const to = Math.max(
      0,
      Math.min(count - 1, (touch.x - touch.left) / tab - 0.5)
    )
    if (touch.held && !pillMoved) {
      thumb.value = to
      return
    }
    const ease = touch.held ? CATCH_UP : SLIDE
    touch.held = true
    // On the thread that moves it, where it stands now is known.
    scheduleOnUI(() => {
      'worklet'
      behind.value = thumb.value + behind.value - to
      behind.value = withTiming(0, ease)
      thumb.value = to
    })
  }
  /**
   * Reads where the pill stands for the finger on it, if there is one: as it
   * comes down, and at each layout until it lifts, as the pill may be easing
   * to a new place. An answer that comes after the finger has gone, or for
   * the one before, is dropped.
   */
  const readPlace = (): void => {
    const touch = finger.current
    if (touch == null) return
    root.current?.measureInWindow(x => {
      if (finger.current !== touch) return
      touch.left = x
      follow(touch, true)
    })
  }
  const responder = useRef(
    PanResponder.create({
      // A tap is its tab's, and its end is not told here: what is read after
      // it is forgotten as the next finger comes down.
      onStartShouldSetPanResponderCapture: () => {
        finger.current = { held: false }
        readPlace()
        return false
      },
      onMoveShouldSetPanResponderCapture: (_, gesture) =>
        Math.abs(gesture.dx) > 6 && Math.abs(gesture.dx) > Math.abs(gesture.dy),
      onPanResponderMove: (_, gesture) => {
        const touch = finger.current
        if (touch == null) return
        touch.x = gesture.moveX
        follow(touch)
      },
      onPanResponderRelease: (_, gesture) => {
        const left = finger.current?.left
        finger.current = undefined
        const { value, width, count, onChange } = latest.current
        // Let go before the pill's place was known, it chooses nothing.
        if (left == null) {
          thumb.value = withTiming(Math.max(0, value), SLIDE)
          return
        }
        const chosenTab = rosterSegmentAt(gesture.moveX, left, width, count)
        onChange(chosenTab)
        thumb.value = withTiming(chosenTab, SLIDE)
      },
      onPanResponderTerminate: () => {
        finger.current = undefined
        thumb.value = withTiming(Math.max(0, latest.current.value), SLIDE)
      },
      onPanResponderTerminationRequest: () => false
    })
  ).current
  useEffect(() => {
    track.value = width
  }, [track, width])
  useEffect(() => {
    if (value < 0) {
      placed.current = false
      return
    }
    // Chosen from none it fades in there, and among other tabs it stays on the
    // one chosen, whose place among them is another.
    const others = among.current !== tabs
    among.current = tabs
    if (!placed.current || others) {
      placed.current = true
      behind.value = 0
      thumb.value = value
      return
    }
    const reduceMotion = ReduceMotion.Never
    if (!reduced) thumb.value = withTiming(value, SLIDE)
    else if (thumb.value !== value) {
      const half = { duration: REDUCED_MS / 2, reduceMotion }
      dip.value = withSequence(
        reduceMotion,
        withTiming(0, half),
        withTiming(1, half)
      )
      thumb.value = withDelay(
        REDUCED_MS / 2,
        withTiming(value, { duration: 0, reduceMotion }),
        reduceMotion
      )
    }
    return () => {
      cancelAnimation(thumb)
    }
  }, [thumb, behind, dip, value, tabs, reduced])

  const content = (
    <Animated.View
      ref={root}
      {...(Platform.OS === 'web' ? {} : responder.panHandlers)}
      onLayout={event => {
        const { width: measured } = event.nativeEvent.layout
        setWidth(measured)
        // The read may answer before the next draw, and goes by this width.
        latest.current.width = measured
        readPlace()
      }}
      style={[
        {
          flexDirection: 'row',
          borderRadius: theme.radiusPill,
          backgroundColor: theme.scoringSelectorIdle,
          shadowColor: theme.buttonShadowColor,
          shadowOpacity: 1,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 3 },
          elevation: 3
        },
        shell
      ]}
    >
      <Animated.View
        testID="Roster selector thumb"
        pointerEvents="none"
        style={[
          {
            position: 'absolute',
            top: 0,
            bottom: 0,
            width: rosterThumbWidth(width, count, shared),
            borderRadius: theme.radiusPill,
            backgroundColor: theme.scoringMenuActiveBackground
          },
          animated
        ]}
      />
      {theme.scoringSheet === true && (
        <View
          testID="Scoring selector outline"
          pointerEvents="none"
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: theme.radiusPill,
            borderWidth: 1,
            borderColor: theme.scoringSurface.badges.green.border
          }}
        />
      )}
      {labels.map((label, index) => (
        // Labels can be team names, which repeat or are empty: key by place.
        <Pressable
          key={index}
          accessibilityRole="tab"
          hitSlop={fitContent && !filled ? { top: 6, bottom: 6 } : undefined}
          accessibilityLabel={
            accessibilityLabels?.[index] ??
            (labelPrefix === '' ? label : `${labelPrefix} ${label}`)
          }
          accessibilityState={{ selected: value === index }}
          aria-selected={value === index}
          onPress={() => {
            onChange(index)
          }}
          style={{
            ...rosterTabWidth({ count, fitContent, filled, labelWidth }),
            paddingHorizontal:
              theme.scoringSheet === true || fitContent ? 12 : 8,
            // As tall as the pill, whose height eases.
            minHeight: fitContent ? 36 : undefined,
            justifyContent: 'center',
            alignItems: 'center'
          }}
        >
          <SegmentLabel
            index={index}
            place={place}
            shown={shown}
            onLayout={event => {
              // Read before the updater runs: React Native has released the
              // event by then, and `nativeEvent` is null on a phone.
              const { width: measured } = event.nativeEvent.layout
              if (fitContent)
                setLabelWidth(previous => Math.max(previous, measured))
            }}
            label={label}
          />
        </Pressable>
      ))}
    </Animated.View>
  )
  const control = (
    <RosterSelectorDrag
      count={count}
      value={Math.max(0, value)}
      width={width}
      onMove={x => {
        cancelAnimation(thumb)
        thumb.value = width > 0 ? (x * count) / width : 0
      }}
      onChange={onChange}
    >
      {content}
    </RosterSelectorDrag>
  )
  const pill = fitContent ? (
    <Animated.View style={[{ flexDirection: 'row' }, padded]}>
      <Animated.View style={beside} />
      <Animated.View
        testID="Roster selector fit"
        style={[
          {
            flexShrink: 1,
            minWidth: 0,
            // It grows from the width its labels needed.
            flexBasis:
              filled && labelWidth > 0 ? count * (labelWidth + 24) : 'auto'
          },
          fitted
        ]}
      >
        {control}
      </Animated.View>
      <Animated.View style={beside} />
    </Animated.View>
  ) : (
    control
  )
  if (captions == null) return pill
  // The captions are their own row, outside the pill and its drag area, each
  // as wide as the segment under it so it sits centred over that segment.
  return (
    <View>
      {/* On the phones the header they stand in eases as one, and they take
          and leave their whole height at once in it. */}
      <Reveal
        shown={captioned}
        still={Platform.OS !== 'web'}
        style={{ paddingBottom: 4 }}
      >
        <View
          testID="Roster selector captions"
          style={{ flexDirection: 'row' }}
        >
          {captions.map((caption, index) => (
            <View
              key={index}
              style={{ width: `${100 / count}%`, alignItems: 'center' }}
            >
              <Text
                selectable={false}
                numberOfLines={1}
                style={{
                  fontFamily: theme.regularTextFont,
                  fontSize: 13,
                  color: theme.secondaryTextColor
                }}
              >
                {caption}
              </Text>
            </View>
          ))}
        </View>
      </Reveal>
      <SettledItem>{pill}</SettledItem>
    </View>
  )
}

/**
 * How much of its tab the thumb covers as a label begins and ends its change of
 * colour. Narrow: an even blend leaves a label held part way grey on grey.
 */
const CROSSING = [0.35, 0.65]
/**
 * A segment's label, in the thumb's text colour while the thumb is under it,
 * changing as the thumb's edge crosses it, whether a tap, a finger or a new
 * choice brings the thumb there.
 */
function SegmentLabel({
  label,
  index,
  place,
  shown,
  onLayout
}: {
  label: string
  index: number
  /** Where the thumb is drawn, in tabs from the first. */
  place: SharedValue<number>
  /** The thumb's opacity. */
  shown: SharedValue<number>
  onLayout: (event: LayoutChangeEvent) => void
}): React.ReactElement {
  const theme = useTheme()
  const off = theme.primaryTextColor
  const on = theme.scoringMenuActiveText
  const color = useAnimatedStyle(() => {
    const covered = 1 - Math.min(1, Math.abs(place.value - index))
    const lit = interpolate(covered, CROSSING, [0, 1], Extrapolation.CLAMP)
    return { color: interpolateColor(lit * shown.value, [0, 1], [off, on]) }
  })
  return (
    <Animated.Text
      onLayout={onLayout}
      selectable={false}
      numberOfLines={1}
      ellipsizeMode="tail"
      style={[{ fontFamily: theme.semiBoldTextFont }, color]}
    >
      {label}
    </Animated.Text>
  )
}
