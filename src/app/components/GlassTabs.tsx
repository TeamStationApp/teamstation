import React from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  View
} from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { pillLift, pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CAPSULE_TIMING } from './capsuleMotion'
import { useContentInset } from './contentInset'
import { GlassLabelSizer } from './glassLabelSizer'
import { GlassView } from './GlassView'
import type { PillTab, PillTabsProps } from './PillTabs'
import { useMotionPreference } from './useMotionPreference'

/**
 * The glass tab strip: bare labels, and one pill that slides to the selected
 * one and takes its width.
 *
 * Only the selected tab has a pill, so the labels sit as close as their own
 * targets allow rather than a pill's width and a gap apart. The pill keeps the
 * strip's rule that a label stays between its two rounded ends
 * (`pillPadding`); only one side of any gap holds a pill, so that clearance
 * still costs a single side's worth, not two and a gap.
 *
 * On iOS the pill is the system's Liquid Glass (`GlassView`, interactive),
 * like the tab bar's capsule, tinted the strip's green so the selected tab
 * still carries the app's colour. Elsewhere it is the strip's filled pill.
 * Either way the selected label is the filled pill's label colour.
 *
 * The pill's two ends ease to the new tab over different times, the leading
 * one quicker, so it stretches toward the new tab and settles into its width
 * with no overshoot (`CAPSULE_TIMING`'s curve, as the tab bar's capsule).
 * Each label cross-fades between its idle and its active face as the pill
 * leaves or reaches it. Pressing a tab grows the pill a little until the
 * finger lifts. Under Reduce Motion the pill neither travels nor lifts: it
 * fades out under the old tab and in under the new, and the labels still
 * cross-fade.
 *
 * Every `PillTabs` strip is this one, at each of its sizes: `compact`, a 36pt
 * pill in a 48pt target; `small`, a 32pt pill in a 44pt target whose targets
 * meet, for the filter rows stacked under a screen's tabs. `dense` narrows the
 * space between labels, never the pill's clearance around one, and `stacked`
 * drops the strip's padding above and below.
 */
export function GlassTabs<Id extends string = string>(
  props: PillTabsProps<Id>
): React.ReactElement {
  const {
    tabs,
    selected,
    onSelect,
    size = 'compact',
    bleed = true,
    dense = false,
    stacked = false
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const small = size === 'small'
  const geometry = geometryOf(theme, small, dense)
  const inset = useContentInset()
  // Remembered, so a strip that mounts after another heard the answer
  // animates from its first tap.
  const reduced = useMotionPreference(true)
  const reach =
    bleed && (inset.left > 0 || inset.right > 0)
      ? {
          strip: { marginLeft: -inset.left, marginRight: -inset.right },
          content: { paddingLeft: inset.left, paddingRight: inset.right }
        }
      : undefined

  const scroll = React.useRef<React.ComponentRef<typeof ScrollView>>(null)
  const [stripWidth, setStripWidth] = React.useState(0)
  const [frames, setFrames] = React.useState<
    Record<string, { x: number; width: number }>
  >({})

  const left = useSharedValue(0)
  const right = useSharedValue(0)
  const lift = useSharedValue(1)
  /** The pill's own opacity: below 1 only through a Reduce Motion fade. */
  const shown = useSharedValue(1)
  // Lifted while it travels or is held: larger, and on iOS clearer glass,
  // as the system's own glass controls do under a finger.
  const [lifted, setLifted] = React.useState(false)
  /**
   * How far the selected label has turned to its colour on clear glass: 1
   * while the iOS pill is lifted, eased with the glass's own tint change.
   */
  const clear = useSharedValue(0)
  const clearGlass = lifted && isGlassPill()
  React.useEffect(() => {
    clear.value = withTiming(clearGlass ? 1 : 0, {
      ...CAPSULE_TIMING,
      duration: CLEAR_MS,
      reduceMotion: ReduceMotion.Never
    })
  }, [clearGlass])
  const settle = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  const liftFor = (ms: number): void => {
    setLifted(true)
    clearTimeout(settle.current)
    settle.current = setTimeout(() => {
      setLifted(false)
    }, ms)
  }
  React.useEffect(
    () => () => {
      clearTimeout(settle.current)
    },
    []
  )
  const placed = React.useRef(false)
  const lastX = React.useRef(0)

  // The tab the pill last left, whose label follows the pill out of it.
  const [trail, setTrail] = React.useState<{
    selected: Id
    leaving: Id | undefined
  }>({ selected, leaving: undefined })
  if (trail.selected !== selected) {
    setTrail({ selected, leaving: trail.selected })
  }

  const tabKey = tabs.map(tab => tab.id).join('\n')
  const frame = frames[selected]
  React.useEffect(() => {
    if (frame == null) return
    const pad = pillPadding(geometry.pill)
    const nextLeft = frame.x + geometry.side - pad
    const nextRight = frame.x + frame.width - geometry.side + pad
    const recent = lastPill.get(tabKey)
    // Another strip with these tabs is still showing (sliding out), or went
    // a moment ago.
    const fresh =
      recent != null &&
      ((live.get(tabKey) ?? 0) > 1 || Date.now() - recent.at < HANDOVER_MS)
    const handedOver = !placed.current && fresh && recent.x !== frame.x
    if (handedOver) {
      // A strip with these tabs was showing a moment ago and this one
      // replaced it (an event's Videos is a layout of its own): the pill
      // starts where that one left it and travels here.
      left.value = recent.left
      right.value = recent.right
      lastX.current = recent.x
      placed.current = true
    }
    // Placed, not faded in: it starts with no width, and iOS's glass made
    // under a transparent parent never draws.
    if (!placed.current) {
      left.value = nextLeft
      right.value = nextRight
      placed.current = true
    } else if (reduced) {
      // Out under the old tab, across unseen, in under the new.
      const half = { ...CAPSULE_TIMING, duration: FADE_MS / 2 }
      const jump = { ...CAPSULE_TIMING, duration: 0 }
      // Never reduced themselves: a reduced delay is skipped, and the pill
      // would jump across before it faded out.
      shown.value = withSequence(
        ReduceMotion.Never,
        withTiming(0, half),
        withTiming(1, half)
      )
      left.value = withDelay(
        FADE_MS / 2,
        withTiming(nextLeft, jump),
        ReduceMotion.Never
      )
      right.value = withDelay(
        FADE_MS / 2,
        withTiming(nextRight, jump),
        ReduceMotion.Never
      )
      lift.value = 1
    } else {
      const forward = frame.x > lastX.current
      const lead = { ...CAPSULE_TIMING, duration: LEAD_MS }
      const trail = { ...CAPSULE_TIMING, duration: TRAIL_MS }
      left.value = withTiming(nextLeft, forward ? trail : lead)
      right.value = withTiming(nextRight, forward ? lead : trail)
      lift.value = withSequence(
        ReduceMotion.Never,
        withTiming(LIFT_SCALE, { ...CAPSULE_TIMING, duration: LIFT_UP_MS }),
        withTiming(1, { ...CAPSULE_TIMING, duration: LIFT_DOWN_MS })
      )
      liftFor(LIFT_MS)
    }
    lastX.current = frame.x
    lastPill.set(tabKey, {
      left: nextLeft,
      right: nextRight,
      x: frame.x,
      at: Date.now()
    })
    // Keep the selected tab whole on screen, centred when the strip scrolls.
    if (stripWidth > 0) {
      scroll.current?.scrollTo({
        x: Math.max(0, frame.x + frame.width / 2 - stripWidth / 2),
        animated: true
      })
    }
  }, [frame?.x, frame?.width, stripWidth, geometry.side, geometry.pill])

  // Counted while it shows; going, it stamps when, for one that takes over.
  React.useEffect(() => {
    live.set(tabKey, (live.get(tabKey) ?? 0) + 1)
    return () => {
      live.set(tabKey, (live.get(tabKey) ?? 1) - 1)
      const last = lastPill.get(tabKey)
      if (last != null) lastPill.set(tabKey, { ...last, at: Date.now() })
    }
  }, [tabKey])

  const pillStyle = useAnimatedStyle(() => ({
    left: left.value,
    width: Math.max(0, right.value - left.value),
    opacity: shown.value,
    transform: [{ scale: lift.value }]
  }))

  return (
    <ScrollView
      ref={scroll}
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel={props.accessibilityLabel}
      style={[reach?.strip, props.style]}
      onLayout={(event: LayoutChangeEvent) => {
        setStripWidth(event.nativeEvent.layout.width)
      }}
      contentContainerStyle={[
        styles.scrollContent,
        stacked && styles.scrollStacked,
        reach?.content
      ]}
    >
      <View
        style={[
          styles.row,
          // The selected pill, not its label, starts on the strip's edge, as
          // a filled pill did: the row moves by what the pill reaches past
          // its target's side.
          { marginHorizontal: pillPadding(geometry.pill) - geometry.side }
        ]}
      >
        <Animated.View
          pointerEvents="none"
          testID="glass-tab-pill"
          style={[
            styles.pill,
            small && styles.pillSmall,
            !isGlassPill() && styles.pillFilled,
            pillStyle
          ]}
        >
          {isGlassPill() && (
            <GlassView
              interactive
              tint={`${theme.pillActiveBackground}${
                lifted ? GLASS_TINT_LIFTED : GLASS_TINT_ALPHA
              }`}
              radius={geometry.pill / 2}
              style={styles.pillGlass}
            />
          )}
        </Animated.View>
        {tabs.map(tab => {
          const isSelected = tab.id === selected
          const role = tab.role ?? 'tab'
          return (
            <Pressable
              key={tab.id}
              accessibilityRole={role}
              accessibilityState={
                role === 'tab' ? { selected: isSelected } : undefined
              }
              aria-selected={role === 'tab' ? isSelected : undefined}
              accessibilityLabel={tab.label}
              onLayout={(event: LayoutChangeEvent) => {
                const { x, width } = event.nativeEvent.layout
                setFrames(old =>
                  old[tab.id]?.x === x && old[tab.id]?.width === width
                    ? old
                    : { ...old, [tab.id]: { x, width } }
                )
              }}
              onPressIn={() => {
                if (!isSelected || reduced) return
                lift.value = withTiming(LIFT_SCALE, {
                  ...CAPSULE_TIMING,
                  duration: LIFT_UP_MS
                })
                setLifted(true)
                clearTimeout(settle.current)
              }}
              onPressOut={() => {
                if (reduced) return
                lift.value = withTiming(1, {
                  ...CAPSULE_TIMING,
                  duration: LIFT_DOWN_MS
                })
                if (isSelected) liftFor(120)
              }}
              onPress={() => {
                onSelect(tab.id)
              }}
              style={[
                styles.target,
                small && styles.targetSmall,
                dense && !small && styles.targetDense
              ]}
            >
              <View
                testID="glass-tab-label"
                style={[styles.labelBox, small && styles.labelBoxSmall]}
              >
                {/* Both faces of the label, unseen, hold each tab at the
                    wider of its two widths, so selecting one never pushes
                    its neighbours or cuts its label short. */}
                {[styles.labelActive, styles.labelIdle].map((face, i) => (
                  <View
                    key={i}
                    style={[styles.sizer, i > 0 && styles.sizerUnder]}
                    aria-hidden
                  >
                    {tab.live === true && <View style={styles.liveDot} />}
                    <GlassLabelSizer
                      text={tab.label}
                      style={[styles.label, small && styles.labelSmall, face]}
                    />
                    {tab.badge != null && (
                      <GlassLabelSizer text={tab.badge} style={styles.badge} />
                    )}
                  </View>
                ))}
                <GlassTabFaces
                  tab={tab}
                  selected={isSelected}
                  follows={isSelected || tab.id === trail.leaving}
                  reduced={reduced}
                  small={small}
                  label={
                    frames[tab.id] == null
                      ? undefined
                      : {
                          from: frames[tab.id].x + geometry.side,
                          to:
                            frames[tab.id].x +
                            frames[tab.id].width -
                            geometry.side
                        }
                  }
                  pill={{ left, right, shown, clear }}
                />
              </View>
            </Pressable>
          )
        })}
      </View>
    </ScrollView>
  )
}

/**
 * The label that shows, as both of its faces stacked: the idle face and the
 * active one, whose opacities follow the pill on the UI thread, so a tab that
 * is chosen or left cross-fades rather than swapping in one commit. The
 * selected label and the one the pill is leaving show their active face as
 * far as the pill covers them, times the pill's own opacity: the new label
 * turns active as the pill's leading edge crosses it, however far the pill
 * travels, and the old one idle as the trailing edge leaves it; under Reduce
 * Motion both fade with the pill. A label starts or stops following the pill
 * over a short ease, so one the pill already covers when it is chosen (a
 * second tap while the pill crosses it) or still covers when it is let go
 * eases to its share rather than jumping to it. Until the pill or the label
 * is laid out, the selected label is simply active. While the iOS pill is
 * lifted to clear glass, the active face turns from the filled pill's label
 * colour to the tab bar's on clear glass (`navTabActiveColor`), so it stays
 * legible. The active face is the label's text;
 * on the web the idle face draws its text from an attribute, as the sizers
 * do, so a tab's text is still its label once.
 */
function GlassTabFaces(props: {
  tab: PillTab
  selected: boolean
  /** The selected tab, or the one the pill is leaving. */
  follows: boolean
  reduced: boolean
  small: boolean
  /** Where the label's box spans in the row, once laid out. */
  label: { from: number; to: number } | undefined
  pill: {
    left: SharedValue<number>
    right: SharedValue<number>
    shown: SharedValue<number>
    clear: SharedValue<number>
  }
}): React.ReactElement {
  const { tab, selected, follows, reduced, small, label } = props
  const { left, right, shown, clear } = props.pill
  const theme = useTheme()
  const styles = getStyles(theme)
  const from = label?.from
  const to = label?.to
  // How far this label follows the pill: eased in and out, never flipped.
  const follow = useSharedValue(follows ? 1 : 0)
  React.useEffect(() => {
    const target = follows ? 1 : 0
    if (follow.value === target) return
    follow.value = withTiming(target, {
      ...CAPSULE_TIMING,
      duration: reduced ? FADE_MS / 2 : follows ? FOLLOW_IN_MS : FOLLOW_OUT_MS,
      reduceMotion: ReduceMotion.Never
    })
  }, [follows, reduced])
  const deps = [selected, from, to]
  const activeStyle = useAnimatedStyle(
    () => ({
      opacity: faceActive(
        selected,
        follow.value,
        from,
        to,
        left.value,
        right.value,
        shown.value
      )
    }),
    deps
  )
  const idleStyle = useAnimatedStyle(
    () => ({
      opacity:
        1 -
        faceActive(
          selected,
          follow.value,
          from,
          to,
          left.value,
          right.value,
          shown.value
        )
    }),
    deps
  )
  const { pillActiveTextColor, navTabActiveColor } = theme
  const activeColor = useAnimatedStyle(
    () => ({
      color: interpolateColor(
        clear.value,
        [0, 1],
        [pillActiveTextColor, navTabActiveColor]
      )
    }),
    [pillActiveTextColor, navTabActiveColor]
  )
  return (
    <View style={styles.shown}>
      <Animated.View
        testID="glass-tab-face-idle"
        aria-hidden
        style={[styles.face, idleStyle]}
      >
        {tab.live === true && <View style={styles.liveDot} />}
        <GlassLabelSizer
          text={tab.label}
          style={[styles.label, small && styles.labelSmall, styles.labelIdle]}
        />
        {tab.badge != null && (
          <GlassLabelSizer
            text={tab.badge}
            style={[styles.badge, styles.badgeIdle]}
          />
        )}
      </Animated.View>
      <Animated.View
        testID="glass-tab-face-active"
        style={[styles.face, activeStyle]}
      >
        {tab.live === true && (
          <View testID="pill-live-dot" style={styles.liveDot} />
        )}
        <Animated.Text
          selectable={false}
          numberOfLines={1}
          style={[
            styles.label,
            small && styles.labelSmall,
            styles.labelActive,
            activeColor
          ]}
        >
          {tab.label}
        </Animated.Text>
        {tab.badge != null && (
          <Animated.Text
            style={[styles.badge, styles.labelActive, activeColor]}
          >
            {tab.badge}
          </Animated.Text>
        )}
      </Animated.View>
    </View>
  )
}

/**
 * Where each strip's pill last settled, by its tabs, so a strip that takes
 * over from another with the same tabs can carry the pill across rather than
 * have it jump. `at` is when that strip went away; only a handover within
 * `HANDOVER_MS` of it counts, so opening another game later starts its pill
 * in place.
 */
const lastPill = new Map<
  string,
  { left: number; right: number; x: number; at: number }
>()
const HANDOVER_MS = 1500

/** How many strips with each set of tabs are showing. */
const live = new Map<string, number>()

/**
 * The compact pill's height, 36 points, in a 48-point target; the small
 * pill's, 32 in a 44-point target, Apple's minimum.
 */
const PILL_HEIGHT_REM = 2.25
const TARGET_HEIGHT_REM = 3
const SMALL_PILL_HEIGHT_REM = 2
const SMALL_TARGET_HEIGHT_REM = 2.75

/** Liquid Glass for the pill where the system draws it. */
function isGlassPill(): boolean {
  return Platform.OS === 'ios'
}

/**
 * The green's strength on the glass, as hex alphas: 55% at rest, enough to
 * carry the strip's colour and the white label while the glass's own sheen
 * and rim still show; 20% lifted, when it should read as clear glass.
 */
const GLASS_TINT_ALPHA = '8C'
const GLASS_TINT_LIFTED = '33'
/**
 * The selected label's turn to its clear-glass colour and back: the glass's
 * own tint change (`TSGlassView` animates it over 0.25s).
 */
const CLEAR_MS = 250

/**
 * A label starting to follow the pill, and stopping: the label cross-fade's
 * 160ms in and 120ms out.
 */
const FOLLOW_IN_MS = 160
const FOLLOW_OUT_MS = 120

/** How far, and for how long, the pill lifts as it travels to a tab. */
const LIFT_SCALE = 1.12
const LIFT_MS = 420
/** The lift's rise and its settle, eased, never past 1 on the way down. */
const LIFT_UP_MS = 140
const LIFT_DOWN_MS = 210

/**
 * The pill's leading edge reaches the new tab with the tab bar's capsule
 * (`CAPSULE_TIMING`); the trailing edge follows a little later.
 */
const LEAD_MS = CAPSULE_TIMING.duration
const TRAIL_MS = 350

/**
 * How far a label shows its active face: the share of its box the pill
 * covers, times the pill's opacity, times how far the label follows the pill
 * (`follow`: 1 for the selected tab and the one the pill is leaving, 0 for
 * the rest, eased between). A pill or label not yet laid out leaves the
 * selected label as active as it follows.
 */
export function faceActive(
  selected: boolean,
  follow: number,
  from: number | undefined,
  to: number | undefined,
  left: number,
  right: number,
  shown: number
): number {
  'worklet'
  if (follow <= 0) return 0
  if (from == null || to == null || right <= left) return selected ? follow : 0
  const width = to - from
  const covered =
    width <= 0
      ? left <= from && right >= to
        ? 1
        : 0
      : Math.min(
          1,
          Math.max(0, (Math.min(right, to) - Math.max(left, from)) / width)
        )
  return covered * shown * follow
}

/** Under Reduce Motion: the pill's fade out and back in, in all. */
const FADE_MS = 150

/**
 * A target's side, beside its label: half the 28 points between two compact
 * labels, or 24 in a dense strip. The selected pill reaches past it by its
 * padding, which never shrinks. A small target is its pill's padding and 4
 * points more, with no gap to the next, so neighbouring targets meet halfway.
 */
const SIDE_REM = 0.875
const DENSE_SIDE_REM = 0.75
const SMALL_EDGE_REM = 0.25
/** How far past its box the label that shows may draw: less than any side. */
const LABEL_ROOM_REM = 0.25

function geometryOf(
  theme: Theme,
  small: boolean,
  dense: boolean
): { pill: number; side: number } {
  if (small) {
    const pill = theme.rem(SMALL_PILL_HEIGHT_REM)
    return { pill, side: pillPadding(pill) + theme.rem(SMALL_EDGE_REM) }
  }
  return {
    pill: theme.rem(PILL_HEIGHT_REM),
    side: theme.rem(dense ? DENSE_SIDE_REM : SIDE_REM)
  }
}

const getStyles = cacheStyles((theme: Theme) => ({
  scrollContent: {
    paddingHorizontal: theme.rem(theme.spaceXsRem),
    // Room for the pill's lift and shadow, which the strip's own overflow
    // would otherwise cut off square.
    paddingVertical: theme.rem(theme.spaceXsRem)
  },
  // Rows stacked under one another: their targets meet.
  scrollStacked: {
    paddingVertical: 0
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  // 48 tall, as every tab; the side is half the space to the next label, so
  // two targets meet in the middle of it.
  target: {
    paddingVertical: theme.rem((TARGET_HEIGHT_REM - PILL_HEIGHT_REM) / 2),
    paddingHorizontal: theme.rem(SIDE_REM)
  },
  targetDense: {
    paddingHorizontal: theme.rem(DENSE_SIDE_REM)
  },
  targetSmall: {
    paddingVertical: theme.rem(
      (SMALL_TARGET_HEIGHT_REM - SMALL_PILL_HEIGHT_REM) / 2
    ),
    paddingHorizontal:
      pillPadding(theme.rem(SMALL_PILL_HEIGHT_REM)) + theme.rem(SMALL_EDGE_REM)
  },
  // The pill's own height, with the label centred in it: the pill is drawn
  // over this box.
  labelBox: {
    height: theme.rem(PILL_HEIGHT_REM),
    justifyContent: 'center'
  },
  labelBoxSmall: {
    height: theme.rem(SMALL_PILL_HEIGHT_REM)
  },
  sizer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem),
    opacity: 0
  },
  // The second face sits under the first, so the box takes the wider.
  sizerUnder: {
    height: 0,
    overflow: 'hidden'
  },
  // Over the sizers, centred, with room to spare either side: a box exactly
  // as wide as its text, as the wider face's sizer makes it, can round a
  // fraction short on Android, which then cuts the label to an ellipsis.
  shown: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -theme.rem(LABEL_ROOM_REM),
    right: -theme.rem(LABEL_ROOM_REM),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center'
  },
  // One face of the label that shows, over the other, centred.
  face: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  pill: {
    position: 'absolute',
    top: theme.rem((TARGET_HEIGHT_REM - PILL_HEIGHT_REM) / 2),
    height: theme.rem(PILL_HEIGHT_REM),
    borderRadius: theme.radiusPill
  },
  pillSmall: {
    top: theme.rem((SMALL_TARGET_HEIGHT_REM - SMALL_PILL_HEIGHT_REM) / 2),
    height: theme.rem(SMALL_PILL_HEIGHT_REM)
  },
  pillGlass: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0
  },
  pillFilled: {
    backgroundColor: theme.pillActiveBackground,
    ...pillLift(theme)
  },
  liveDot: {
    width: theme.rem(0.5),
    height: theme.rem(0.5),
    borderRadius: theme.rem(0.25),
    backgroundColor: theme.liveColor
  },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600'
  },
  labelSmall: {
    fontSize: theme.rem(0.75)
  },
  labelIdle: {
    color: theme.pillTextColor,
    fontFamily: theme.regularTextFont,
    fontWeight: '400',
    opacity: 0.72
  },
  labelActive: {
    color: theme.pillActiveTextColor
  },
  badge: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '700'
  },
  badgeIdle: {
    color: theme.secondaryTextColor
  }
}))
