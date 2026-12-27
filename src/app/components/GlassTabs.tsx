import React from 'react'
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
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
import { widthNow } from './easedSize'
import { FadesIn } from './FadesIn'
import { fromFirstFrame } from './fromFirstFrame'
import { GlassLabelSizer } from './glassLabelSizer'
import { GlassView } from './GlassView'
import { useMoved } from './MovedView'
import type { PillTabsProps } from './PillTabs'
import { MOVE_IN, MOVE_OUT, useSnaps } from './presenceMotion'
import { useSceneDrawn } from './sceneShown'
import { useMotionPreference } from './useMotionPreference'
import type { WebElement } from './webElement'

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
 * leaves or reaches it. Pressing the selected tab grows the pill a little
 * until the finger lifts; pressing another dims it. Under Reduce Motion the
 * pill neither travels nor lifts: it fades out under the old tab and in
 * under the new, and the labels still cross-fade. Only a new selection moves
 * the pill that way: a relayout (a window resized, a badge or a font
 * arriving) carries it with its label, at once. A selection that is none of
 * the strip's tabs fades the pill out.
 *
 * Every `PillTabs` strip is this one, at each of its sizes: `compact`, a 36pt
 * pill in a 48pt target; `small`, a 32pt pill in a 44pt target whose targets
 * meet, for the filter rows stacked under a screen's tabs. `dense` narrows the
 * space between labels, never the pill's clearance around one, and `stacked`
 * drops the strip's padding above and below. With `easesTabs`, a tab that joins
 * the strip fades in and those that change place slide there, the pill with its
 * own.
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
    stacked = false,
    easesTabs = false,
    handover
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
  // Where the row starts in the scrolled content: the content's own padding,
  // and the row's margin (`pillPadding(pill) - side`, below).
  const rowStart =
    (reach?.content.paddingLeft ?? theme.rem(theme.spaceXsRem)) +
    pillPadding(geometry.pill) -
    geometry.side

  const scroll = React.useRef<React.ComponentRef<typeof ScrollView>>(null)
  const [stripWidth, setStripWidth] = React.useState(0)
  /** Where the strip is scrolled to, by a finger or by the placement. */
  const offset = React.useRef(0)
  /** The selected tab's span in the content and the strip's width, as last placed. */
  const shownSpan = React.useRef<
    { start: number; end: number; width: number } | undefined
  >(undefined)
  /** Each tab's width, by id, as its own layout last reported it. */
  const [widths, setWidths] = React.useState<
    Record<string, number | undefined>
  >({})

  /**
   * Where a strip this one replaces in the same screen (`handover`) left its
   * pill: read once, as the strip mounts, so its trail and its pill's first
   * place agree whatever time has passed since that pill last moved.
   */
  const [takeover] = React.useState(() =>
    handover == null ? undefined : handedOver(handover)
  )
  // A strip that takes over the pill draws it where the other left it from
  // its first frame, so the pill never vanishes between the two strips.
  const left = useSharedValue(takeover?.left ?? 0)
  const right = useSharedValue(takeover?.right ?? 0)
  const lift = useSharedValue(1)
  /**
   * The pill's own opacity: below 1 only through a Reduce Motion fade, or
   * while the selection is none of the strip's tabs.
   */
  const shown = useSharedValue(1)
  /**
   * How far the selected label has turned to its colour on clear glass: 1
   * while the iOS pill is lifted, eased with the glass's own tint change.
   */
  const clear = useSharedValue(0)
  /** Lifts the pill's glass: held by `GlassPill`, so only it re-renders. */
  const pillControl = React.useRef<PillControl>(null)
  /** The selection the pill was last placed for. */
  const placedFor = React.useRef<string | undefined>(undefined)
  /** Faded out because the selection is none of these tabs. */
  const hidden = React.useRef(false)
  const lastX = React.useRef(0)

  const known = tabs.some(tab => tab.id === selected)
  // The tab the pill last left, whose label follows the pill out of it, and
  // the one it left before that, whose label may still be easing out. A
  // strip that replaces another (`handover`) starts with its pill under the
  // tab that one had selected, so that tab's label follows it out too.
  const [trail, setTrail] = React.useState<{
    selected: Id
    leaving: Id | undefined
    before: Id | undefined
  }>(() => {
    const from = takeover?.id
    return {
      selected,
      leaving: from == null || from === selected ? undefined : (from as Id),
      before: undefined
    }
  })
  if (trail.selected !== selected) {
    setTrail({ selected, leaving: trail.selected, before: trail.leaving })
  }

  // A tab that has gone takes its width with it.
  const tabKey = tabs.map(tab => tab.id).join('\n')
  React.useEffect(() => {
    const ids = new Set(tabKey.split('\n'))
    setWidths(old =>
      Object.keys(old).every(id => ids.has(id))
        ? old
        : Object.fromEntries(Object.entries(old).filter(([id]) => ids.has(id)))
    )
  }, [tabKey])

  // Where each tab spans in the row, from the widths of the tabs before it:
  // the row lays its targets side by side with nothing between them. Not
  // from each tab's own layout x: on the web a layout is reported only when
  // its element resizes, so a tab that only moves (one before it added,
  // removed or grown) would keep where it was. A tab is placed once every
  // tab up to it has its width.
  const frames = React.useMemo(() => framesOf(tabKey, widths), [tabKey, widths])

  /**
   * How far from its place the pill is drawn while its own tab slides to a
   * new one: the tab's own offset, so the two move as one.
   */
  const carry = useSharedValue(0)
  /**
   * The pill's opacity as it fades with its own tab to a new place, which the
   * tab's label, faded with the tab already, does not follow.
   */
  const aside = useSharedValue(1)
  /** Each tab of a strip that `easesTabs`, by id. */
  const movers = React.useRef(new Map<string, Mover>())
  /** The order last laid out, and where each of its tabs was. */
  const order = React.useRef<
    { key: string; frames: Record<string, TabFrame | undefined> } | undefined
  >(undefined)
  /** Tabs are sliding: the selected one and its pill pass over the others. */
  const [sliding, setSliding] = React.useState(false)
  const slid = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  const before = easesTabs ? order.current?.key.split('\n') : undefined
  React.useLayoutEffect(() => {
    if (!easesTabs) return
    const last = order.current
    if (last == null || last.key === tabKey || placedFor.current == null) {
      order.current = { key: tabKey, frames }
      return
    }
    // The tabs changed on a strip already laid out. One that joined is
    // measured now, so that every place is known before this is painted.
    const measured = { ...widths }
    for (const id of tabKey.split('\n')) {
      measured[id] ??= widthNow(movers.current.get(id)?.node.current)
    }
    const next = framesOf(tabKey, measured)
    order.current = { key: tabKey, frames: next }
    setWidths(measured)
    let moved = false
    for (const [id, to] of Object.entries(next)) {
      const mover = movers.current.get(id)
      const from = last.frames[id]
      if (mover == null || from == null || to == null) continue
      const shift = from.x + mover.shift.value - to.x
      const pilled = id === placedFor.current && !hidden.current
      if (pilled) {
        // In its new place at once, and drawn from the old one.
        const pad = pillPadding(geometry.pill)
        left.value = to.x + geometry.side - pad
        right.value = to.x + to.width - geometry.side + pad
        lastX.current = to.x
      }
      if (Math.abs(shift) < 1) continue
      if (reduced) {
        // On the web each moved tab fades to its place (`MovingTab`), its pill
        // with it. The phones have both there at once.
        if (!pilled || Platform.OS !== 'web') continue
        carry.value = shift
        carry.value = fromFirstFrame(
          withDelay(
            MOVE_OUT.duration,
            withTiming(0, { ...MOVE_OUT, duration: 0 }),
            ReduceMotion.Never
          )
        )
        aside.value = fromFirstFrame(
          withSequence(
            ReduceMotion.Never,
            withTiming(0, MOVE_OUT),
            withTiming(1, MOVE_IN)
          )
        )
        continue
      }
      moved = true
      // What Reanimated is given now, the web draws only in its next frame.
      const node = mover.node.current as unknown as WebElement | null
      if (Platform.OS === 'web' && node != null) {
        node.style.transform = `translateX(${shift}px)`
      }
      mover.shift.value = shift
      mover.shift.value = fromFirstFrame(withTiming(0, CAPSULE_TIMING))
      if (pilled) {
        carry.value = shift
        carry.value = fromFirstFrame(withTiming(0, CAPSULE_TIMING))
      }
    }
    if (!moved) return
    setSliding(true)
    clearTimeout(slid.current)
    slid.current = setTimeout(() => {
      setSliding(false)
    }, CAPSULE_TIMING.duration)
  }, [
    easesTabs,
    tabKey,
    widths,
    frames,
    reduced,
    geometry.pill,
    geometry.side,
    left,
    right,
    carry,
    aside
  ])
  React.useEffect(
    () => () => {
      clearTimeout(slid.current)
    },
    []
  )

  const frame = known ? frames[selected] : undefined
  React.useEffect(() => {
    if (frame == null) {
      // Nothing of this strip is selected: the pill fades away rather than
      // stay under a tab that is not.
      if (!known && placedFor.current != null && !hidden.current) {
        hidden.current = true
        shown.value = fromFirstFrame(
          withTiming(0, {
            ...CAPSULE_TIMING,
            duration: FADE_MS / 2
          })
        )
      }
      return
    }
    const pad = pillPadding(geometry.pill)
    const nextLeft = frame.x + geometry.side - pad
    const nextRight = frame.x + frame.width - geometry.side + pad
    const first = placedFor.current == null
    const chosen = !first && placedFor.current !== selected
    let travel = false
    if (first) {
      // A strip this one replaces in the same screen (`handover`) left its
      // pill a moment ago: it starts there and travels here.
      if (takeover != null && takeover.x !== frame.x) {
        left.value = takeover.left
        right.value = takeover.right
        lastX.current = takeover.x
        travel = true
      } else {
        // Placed, not faded in: it starts with no width, and iOS's glass
        // made under a transparent parent never draws.
        left.value = nextLeft
        right.value = nextRight
      }
    } else if (hidden.current) {
      // Back to one of these tabs: in place, faded in.
      hidden.current = false
      left.value = nextLeft
      right.value = nextRight
      shown.value = fromFirstFrame(
        withTiming(1, { ...CAPSULE_TIMING, duration: FADE_MS / 2 })
      )
    } else if (placedFor.current !== selected) {
      travel = true
    } else {
      // The same tab, laid out again (a window resized, a badge, a font):
      // the pill moves with its label, at once, as the label itself did.
      left.value = nextLeft
      right.value = nextRight
    }
    if (travel && reduced) {
      // Out under the old tab, across unseen, in under the new.
      const half = { ...CAPSULE_TIMING, duration: FADE_MS / 2 }
      const jump = { ...CAPSULE_TIMING, duration: 0 }
      // Never reduced themselves: a reduced delay is skipped, and the pill
      // would jump across before it faded out.
      shown.value = fromFirstFrame(
        withSequence(
          ReduceMotion.Never,
          withTiming(0, half),
          withTiming(1, half)
        )
      )
      left.value = fromFirstFrame(
        withDelay(FADE_MS / 2, withTiming(nextLeft, jump), ReduceMotion.Never)
      )
      right.value = fromFirstFrame(
        withDelay(FADE_MS / 2, withTiming(nextRight, jump), ReduceMotion.Never)
      )
      lift.value = 1
    } else if (travel) {
      const forward = frame.x > lastX.current
      const lead = { ...CAPSULE_TIMING, duration: LEAD_MS }
      const trailing = { ...CAPSULE_TIMING, duration: TRAIL_MS }
      // Drawn off its place, its tab having just been moved: it sets off
      // from where it is drawn, not from that place as it slides there too.
      const drawn = (end: number): number => {
        'worklet'
        return end + carry.value
      }
      left.modify(drawn)
      right.modify(drawn)
      carry.value = 0
      left.value = fromFirstFrame(
        withTiming(nextLeft, forward ? trailing : lead)
      )
      right.value = fromFirstFrame(
        withTiming(nextRight, forward ? lead : trailing)
      )
      lift.value = fromFirstFrame(
        withSequence(
          ReduceMotion.Never,
          withTiming(LIFT_SCALE, { ...CAPSULE_TIMING, duration: LIFT_UP_MS }),
          withTiming(1, { ...CAPSULE_TIMING, duration: LIFT_DOWN_MS })
        )
      )
      pillControl.current?.lift(LIFT_MS)
    }
    lastX.current = frame.x
    placedFor.current = selected
    if (handover != null) {
      keepHandover(handover, {
        left: nextLeft,
        right: nextRight,
        x: frame.x,
        id: selected
      })
    }
    // Keep the selected tab whole on screen, centred when the strip scrolls:
    // placed at once as the strip opens, eased to a new selection. A
    // relayout of the same selection leaves where a finger scrolled the strip
    // alone, unless it moved a tab that was whole on screen out of view.
    if (stripWidth > 0) {
      const start = rowStart + frame.x
      const end = start + frame.width
      const spanBefore = shownSpan.current
      const whole = (
        span: { start: number; end: number; width: number } | undefined
      ): boolean =>
        span != null &&
        span.start >= offset.current - 0.5 &&
        span.end <= offset.current + span.width + 0.5
      const pushedOut =
        spanBefore != null &&
        whole(spanBefore) &&
        !whole({ start, end, width: stripWidth })
      if (chosen || spanBefore == null || pushedOut) {
        scroll.current?.scrollTo({
          x: Math.max(0, (start + end) / 2 - stripWidth / 2),
          animated: chosen && !reduced
        })
      }
      shownSpan.current = { start, end, width: stripWidth }
    }
  }, [
    selected,
    known,
    frame?.x,
    frame?.width,
    stripWidth,
    rowStart,
    geometry.side,
    geometry.pill,
    reduced
  ])

  // Counted while it shows; going, it stamps when, for one that takes over.
  React.useEffect(() => {
    if (handover == null) return undefined
    return holdHandover(handover)
  }, [handover])

  const pillStyle = useAnimatedStyle(() => ({
    left: left.value + carry.value,
    width: Math.max(0, right.value - left.value),
    opacity: shown.value * aside.value,
    transform: [{ scale: lift.value }]
  }))

  // Stable for every render, so a row re-renders only when its own props
  // change: a tap re-renders the tabs it moves between, not all of them.
  const latest = React.useRef({ selected, reduced, onSelect })
  latest.current = { selected, reduced, onSelect }
  const rowEvents = React.useMemo<RowEvents>(
    () => ({
      layout: (id, width) => {
        setWidths(old => (old[id] === width ? old : { ...old, [id]: width }))
      },
      pressIn: id => {
        if (id !== latest.current.selected || latest.current.reduced) return
        lift.value = fromFirstFrame(
          withTiming(LIFT_SCALE, {
            ...CAPSULE_TIMING,
            duration: LIFT_UP_MS
          })
        )
        pillControl.current?.hold()
      },
      pressOut: id => {
        if (latest.current.reduced) return
        lift.value = fromFirstFrame(
          withTiming(1, {
            ...CAPSULE_TIMING,
            duration: LIFT_DOWN_MS
          })
        )
        if (id === latest.current.selected) pillControl.current?.lift(120)
      },
      press: id => {
        latest.current.onSelect(id as Id)
      }
    }),
    [lift]
  )
  const pill = React.useMemo(
    () => ({ left, right, carry, shown, clear }),
    [left, right, carry, shown, clear]
  )
  // The tab the pill rests under until it is placed for the selected one: a
  // pill taken over starts under the tab the other strip had selected.
  const pillHome = takeover != null && frame == null ? takeover.id : selected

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
      scrollEventThrottle={16}
      onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = event.nativeEvent.contentOffset.x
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
        <GlassPill
          control={pillControl}
          style={sliding ? [pillStyle, styles.pillOver] : pillStyle}
          small={small}
          radius={geometry.pill / 2}
          clear={clear}
        />
        {tabs.map((tab, index) => {
          const isSelected = tab.id === selected
          const leaving = known && tab.id === trail.leaving
          const at = frames[tab.id]
          const row = (
            <GlassTab
              key={tab.id}
              id={tab.id}
              label={tab.label}
              badge={tab.badge}
              selected={isSelected}
              home={tab.id === pillHome}
              follows={isSelected || leaving}
              animated={isSelected || leaving || tab.id === trail.before}
              from={at == null ? undefined : at.x + geometry.side}
              to={at == null ? undefined : at.x + at.width - geometry.side}
              small={small}
              dense={dense}
              reduced={reduced}
              placed={placedFor}
              pill={pill}
              events={rowEvents}
            />
          )
          if (!easesTabs) return row
          return (
            <MovingTab
              key={tab.id}
              id={tab.id}
              after={tabs
                .slice(0, index)
                .map(({ id }) => id)
                .join('\n')}
              joins={before != null && !before.includes(tab.id)}
              over={sliding && (isSelected || leaving)}
              movers={movers}
            >
              {row}
            </MovingTab>
          )
        })}
      </View>
    </ScrollView>
  )
}

/** Where a tab spans in the row. */
interface TabFrame {
  x: number
  width: number
}

/** Each tab's span, in the order of `tabKey`, up to the first with no width. */
function framesOf(
  tabKey: string,
  widths: Record<string, number | undefined>
): Record<string, TabFrame | undefined> {
  const placed: Record<string, TabFrame | undefined> = {}
  let x = 0
  for (const id of tabKey.split('\n')) {
    const width = widths[id]
    if (width == null) break
    placed[id] = { x, width }
    x += width
  }
  return placed
}

/** What a strip that `easesTabs` slides a tab by. */
interface Mover {
  node: React.RefObject<React.ComponentRef<typeof View> | null>
  /** How far from its place it is drawn. */
  shift: SharedValue<number>
}

/** How far from its place the tab around a label is drawn, as it slides. */
const TabShift = React.createContext<SharedValue<number> | undefined>(undefined)

/**
 * A tab in a strip that `easesTabs`. It fades in when it joins a strip
 * already laid out. When its place changes the strip slides it there, or, on
 * the web with Reduce Motion on, it fades out where it was and in where it
 * goes; the phones then have it there, and any that joins, at once.
 */
function MovingTab({
  id,
  after,
  joins,
  over,
  movers,
  children
}: {
  id: string
  /** The tabs before it. */
  after: string
  joins: boolean
  /** Drawn over the other tabs, and over the pill. */
  over: boolean
  movers: React.RefObject<Map<string, Mover>>
  children: React.ReactNode
}): React.ReactElement {
  const { node, style: moved } = useMoved(after)
  const snaps = useSnaps()
  const shift = useSharedValue(0)
  const [joined] = React.useState(joins && !snaps)
  React.useLayoutEffect(() => {
    const all = movers.current
    all.set(id, { node, shift })
    return () => {
      all.delete(id)
    }
  }, [id, movers, node, shift])
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: shift.value }]
  }))
  return (
    <Animated.View
      ref={node}
      testID="glass-tab-place"
      style={[moved ?? style, over && OVER]}
    >
      <TabShift.Provider value={shift}>
        {joined ? <FadesIn>{children}</FadesIn> : children}
      </TabShift.Provider>
    </Animated.View>
  )
}

const OVER = { zIndex: 2 }

type AnimatedViewStyle = React.ComponentProps<typeof Animated.View>['style']
type AnimatedTextStyle = React.ComponentProps<typeof Animated.Text>['style']

/** What a tab row tells its strip, by the tab's id. */
interface RowEvents {
  /** The tab's width, whenever its layout reports one. */
  layout: (id: string, width: number) => void
  pressIn: (id: string) => void
  pressOut: (id: string) => void
  press: (id: string) => void
}

interface PillValues {
  left: SharedValue<number>
  right: SharedValue<number>
  /** How far from `left` and `right` it is drawn. */
  carry: SharedValue<number>
  shown: SharedValue<number>
  clear: SharedValue<number>
}

/**
 * One tab: its target, and its label in both faces. Memoized on plain
 * values, so selecting a tab re-renders that tab and the one it left.
 */
const GlassTab = React.memo(function GlassTab(props: {
  id: string
  label: string
  badge: string | undefined
  selected: boolean
  /** The tab the pill rests under before the tabs are laid out. */
  home: boolean
  /** The selected tab, or the one the pill is leaving. */
  follows: boolean
  /**
   * Whether its faces follow the pill at all: the tabs that follow it, and
   * the one that last stopped, still easing out. The rest are idle, with no
   * animated style of their own.
   */
  animated: boolean
  /** Where the label's box spans in the row, once laid out. */
  from: number | undefined
  to: number | undefined
  small: boolean
  dense: boolean
  reduced: boolean
  /** Whether the strip has placed its pill yet. */
  placed: React.RefObject<string | undefined>
  pill: PillValues
  events: RowEvents
}): React.ReactElement {
  const { id, label, selected, small, dense, events } = props
  const styles = getStyles(useTheme())
  const faces = {
    label,
    badge: props.badge,
    small
  }
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      aria-selected={selected}
      accessibilityLabel={label}
      onLayout={(event: LayoutChangeEvent) => {
        events.layout(id, event.nativeEvent.layout.width)
      }}
      onPressIn={() => {
        events.pressIn(id)
      }}
      onPressOut={() => {
        events.pressOut(id)
      }}
      onPress={() => {
        events.press(id)
      }}
      style={({ pressed }) => [
        styles.target,
        small && styles.targetSmall,
        dense && !small && styles.targetDense,
        // The selected tab answers a finger with its pill's lift; the rest
        // dim, as a pressed pill did.
        pressed && !selected && styles.targetPressed
      ]}
    >
      {props.animated ? (
        <FollowingFaces
          {...faces}
          home={props.home}
          follows={props.follows}
          reduced={props.reduced}
          from={props.from}
          to={props.to}
          placed={props.placed}
          pill={props.pill}
        />
      ) : (
        <Faces {...faces} />
      )}
    </Pressable>
  )
})

/**
 * The label in both of its faces, in the flow: the active face, and the idle
 * one drawn over it, both as wide as the wider, so the tab holds that width
 * whichever is selected and never pushes its neighbours or cuts a label
 * short. With no styles given it is idle. The active face is the label's
 * text; on the web the idle face draws its text from an attribute
 * (`GlassLabelSizer`), so a tab's text is still its label once.
 */
function Faces(props: {
  label: string
  badge: string | undefined
  small: boolean
  idleStyle?: AnimatedViewStyle
  activeStyle?: AnimatedViewStyle
  activeColor?: AnimatedTextStyle
}): React.ReactElement {
  const { label, badge, small } = props
  const styles = getStyles(useTheme())
  return (
    <View
      testID="glass-tab-label"
      style={[styles.labelBox, small && styles.labelBoxSmall]}
    >
      <Animated.View
        testID="glass-tab-face-active"
        style={[
          styles.face,
          small && styles.faceSmall,
          props.activeStyle ?? styles.faceAway
        ]}
      >
        <Animated.Text
          selectable={false}
          style={[
            styles.label,
            small && styles.labelSmall,
            styles.labelActive,
            props.activeColor
          ]}
        >
          {label}
        </Animated.Text>
        {badge != null && (
          <Animated.Text
            style={[styles.badge, styles.labelActive, props.activeColor]}
          >
            {badge}
          </Animated.Text>
        )}
      </Animated.View>
      {/*
        Never what a tap lands on: the browser hit-tests its text, drawn by a
        `::before` rule, as that pseudo-element, which no element contains,
        so a tap that checks what lies under it (an automated browser's
        click) found the tab covered. The tap reaches the active face
        beneath, the tab's own.
      */}
      <Animated.View
        testID="glass-tab-face-idle"
        aria-hidden
        pointerEvents="none"
        style={[
          styles.face,
          small && styles.faceSmall,
          small ? styles.faceUnderSmall : styles.faceUnder,
          props.idleStyle
        ]}
      >
        <GlassLabelSizer
          text={label}
          style={[styles.label, small && styles.labelSmall, styles.labelIdle]}
        />
        {badge != null && (
          <GlassLabelSizer
            text={badge}
            style={[styles.badge, styles.badgeIdle]}
          />
        )}
      </Animated.View>
    </View>
  )
}

/**
 * The faces of a label that follows the pill, whose opacities follow it on
 * the UI thread, so a tab that is chosen or left cross-fades rather than
 * swapping in one commit. The selected label and the one the pill is
 * leaving show their active face as far as the pill covers them, times the
 * pill's own opacity: the new label turns active as the pill's leading edge
 * crosses it, however far the pill travels, and the old one idle as the
 * trailing edge leaves it; under Reduce Motion both fade with the pill. A
 * label starts or stops following the pill over a short ease, so one the
 * pill already covers when it is chosen (a second tap while the pill
 * crosses it) or still covers when it is let go eases to its share rather
 * than jumping to it. While the pill has no width every label is idle, as no
 * pill is drawn under any; a pill drawn before the labels are laid out
 * leaves the label it rests under (`home`) as active as it follows. While
 * the iOS pill is lifted to clear glass, the active face turns from the
 * filled pill's label colour to the tab bar's on clear glass
 * (`navTabActiveColor`), so it stays legible.
 */
function FollowingFaces(props: {
  label: string
  badge: string | undefined
  small: boolean
  home: boolean
  follows: boolean
  reduced: boolean
  from: number | undefined
  to: number | undefined
  placed: React.RefObject<string | undefined>
  pill: PillValues
}): React.ReactElement {
  const { home, follows, reduced, from, to } = props
  const { left, right, carry, shown, clear } = props.pill
  const shift = React.useContext(TabShift)
  const theme = useTheme()
  // How far this label follows the pill: eased in and out, never flipped. A
  // label that starts following once the pill is placed was idle, and eases
  // in from there.
  const follow = useSharedValue(follows && props.placed.current == null ? 1 : 0)
  React.useEffect(() => {
    const target = follows ? 1 : 0
    if (follow.value === target) return
    follow.value = fromFirstFrame(
      withTiming(target, {
        ...CAPSULE_TIMING,
        duration: reduced
          ? FADE_MS / 2
          : follows
            ? FOLLOW_IN_MS
            : FOLLOW_OUT_MS,
        reduceMotion: ReduceMotion.Never
      })
    )
  }, [follow, follows, reduced])
  // Where the label is, given to its faces with where the pill is: a style
  // made again for a new place would be a frame behind a pill moved at once.
  const span = useSharedValue({ from, to })
  React.useEffect(() => {
    span.value = { from, to }
  }, [span, from, to])
  const deps = [home, reduced, shift]
  // Pill and label as they are drawn. With Reduce Motion on neither slides: the
  // pill is carried only while it fades out with its tab.
  const activeStyle = useAnimatedStyle(() => {
    const apart = reduced || shift == null ? 0 : carry.value - shift.value
    return {
      opacity: faceActive(
        home,
        follow.value,
        span.value.from,
        span.value.to,
        left.value + apart,
        right.value + apart,
        shown.value
      )
    }
  }, deps)
  const idleStyle = useAnimatedStyle(() => {
    const apart = reduced || shift == null ? 0 : carry.value - shift.value
    return {
      opacity:
        1 -
        faceActive(
          home,
          follow.value,
          span.value.from,
          span.value.to,
          left.value + apart,
          right.value + apart,
          shown.value
        )
    }
  }, deps)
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
    <Faces
      label={props.label}
      badge={props.badge}
      small={props.small}
      idleStyle={idleStyle}
      activeStyle={activeStyle}
      activeColor={activeColor}
    />
  )
}

/** What the strip asks of its pill's glass. */
interface PillControl {
  /** Lifted to clear glass for `ms`, then settled. */
  lift: (ms: number) => void
  /** Lifted until the next `lift`. */
  hold: () => void
}

/**
 * The selected tab's pill. It keeps whether it is lifted itself, so lifting
 * it and settling it re-render the pill alone, not the strip's tabs.
 */
const GlassPill = React.memo(function GlassPill(props: {
  control: React.RefObject<PillControl | null>
  style: AnimatedViewStyle
  small: boolean
  radius: number
  clear: SharedValue<number>
}): React.ReactElement {
  const { control, clear } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  // Lifted while it travels or is held: on iOS clearer glass, as the
  // system's own glass controls are under a finger.
  const [lifted, setLifted] = React.useState(false)
  const clearGlass = lifted && clearsGlass()
  React.useEffect(() => {
    clear.value = fromFirstFrame(
      withTiming(clearGlass ? 1 : 0, {
        ...CAPSULE_TIMING,
        duration: CLEAR_MS,
        reduceMotion: ReduceMotion.Never
      })
    )
  }, [clear, clearGlass])
  const settle = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  React.useImperativeHandle(
    control,
    () => ({
      lift: ms => {
        setLifted(true)
        clearTimeout(settle.current)
        settle.current = setTimeout(() => {
          setLifted(false)
        }, ms)
      },
      hold: () => {
        setLifted(true)
        clearTimeout(settle.current)
      }
    }),
    []
  )
  React.useEffect(
    () => () => {
      clearTimeout(settle.current)
    },
    []
  )
  return (
    <Animated.View
      pointerEvents="none"
      testID="glass-tab-pill"
      style={[
        styles.pill,
        props.small && styles.pillSmall,
        !isGlassPill() && styles.pillFilled,
        props.style
      ]}
    >
      {isGlassPill() && (
        <PillGlass
          tint={`${theme.pillActiveBackground}${
            lifted ? GLASS_TINT_LIFTED : GLASS_TINT_ALPHA
          }`}
          radius={props.radius}
        />
      )}
    </Animated.View>
  )
})

/**
 * The pill's glass. A screen kept under another can be made there, hidden (the
 * one beneath the screen that Back returns to), and glass that iOS makes under
 * a transparent parent never draws, nor does it once the parent is seen. So
 * glass made hidden is made once more, in the commit that first draws its
 * screen. Glass made in sight is kept however often its screen is covered.
 */
function PillGlass(props: {
  tint: string
  radius: number
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const drawn = useSceneDrawn()
  const [unseen, setUnseen] = React.useState(!drawn)
  if (unseen && drawn) setUnseen(false)
  return (
    <GlassView
      key={unseen ? 'unseen' : 'seen'}
      interactive
      tint={props.tint}
      radius={props.radius}
      style={styles.pillGlass}
    />
  )
}

/**
 * Where the strip of each `handover` key last placed its pill, so a strip
 * that replaces another in the same screen (an event's Videos is a layout of
 * its own) can carry the pill across rather than have it jump. `live` counts
 * the strips with the key that are showing; `at` is when one last placed its
 * pill or went. A strip reads it once, as it mounts and before it counts
 * itself: a handover counts while another strip with the key still shows
 * (going in the same commit, or sliding out), however long ago its pill last
 * moved, or within `HANDOVER_MS` of the last one going. An
 * entry with no strip left is dropped once that has passed, so the store
 * holds only strips on screen or just gone.
 */
const handovers = new Map<
  string,
  {
    live: number
    at: number
    pill?: HandedPill
  }
>()
/** Where a strip's pill is, in its row, and the tab it is under. */
interface HandedPill {
  left: number
  right: number
  x: number
  id: string
}
const HANDOVER_MS = 1500

function pruneHandovers(now: number): void {
  for (const [key, entry] of handovers) {
    if (entry.live <= 0 && now - entry.at >= HANDOVER_MS) handovers.delete(key)
  }
}

/** Counts a strip with `key` while it shows; the cleanup stamps its going. */
function holdHandover(key: string): () => void {
  pruneHandovers(Date.now())
  const entry = handovers.get(key) ?? { live: 0, at: 0 }
  entry.live += 1
  handovers.set(key, entry)
  return () => {
    entry.live -= 1
    entry.at = Date.now()
    pruneHandovers(entry.at)
  }
}

/**
 * Where `key`'s pill is, from a strip still showing or just gone: for a strip
 * mounting now, which has not counted itself yet.
 */
function handedOver(key: string): HandedPill | undefined {
  const entry = handovers.get(key)
  if (entry?.pill == null) return undefined
  const fresh = entry.live > 0 || Date.now() - entry.at < HANDOVER_MS
  return fresh ? entry.pill : undefined
}

function keepHandover(key: string, pill: HandedPill): void {
  const now = Date.now()
  pruneHandovers(now)
  const entry = handovers.get(key) ?? { live: 0, at: now }
  entry.pill = pill
  entry.at = now
  handovers.set(key, entry)
}

/** The handover keys a strip mounting now would find held: for tests. */
export function heldHandovers(): string[] {
  pruneHandovers(Date.now())
  return [...handovers.keys()]
}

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
 * Whether a lifted pill's glass really clears: iOS 26's Liquid Glass takes
 * the tint's alpha. Before it, `TSGlassView` washes the blur with the tint at
 * a fixed strength, so the pill stays green and its label keeps the filled
 * pill's colour.
 */
function clearsGlass(): boolean {
  return isGlassPill() && Number.parseInt(String(Platform.Version), 10) >= 26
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
 * the rest, eased between). A pill with no width leaves every label idle, so
 * a label never shows its active face on bare background; a label not yet
 * laid out under a drawn pill is as active as it follows if it is the one
 * the pill rests under (`home`).
 */
export function faceActive(
  home: boolean,
  follow: number,
  from: number | undefined,
  to: number | undefined,
  left: number,
  right: number,
  shown: number
): number {
  'worklet'
  if (follow <= 0 || right <= left) return 0
  if (from == null || to == null) return home ? follow * shown : 0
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
  targetPressed: {
    opacity: 0.85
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
  // One face of the label: the active one sets the box's height, and the
  // idle one is drawn over it. Both stretch to the wider, so the box takes it.
  face: {
    height: theme.rem(PILL_HEIGHT_REM),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  faceSmall: {
    height: theme.rem(SMALL_PILL_HEIGHT_REM)
  },
  faceUnder: {
    marginTop: -theme.rem(PILL_HEIGHT_REM)
  },
  faceUnderSmall: {
    marginTop: -theme.rem(SMALL_PILL_HEIGHT_REM)
  },
  // The active face of a label the pill is nowhere near.
  faceAway: {
    opacity: 0
  },
  pill: {
    position: 'absolute',
    top: theme.rem((TARGET_HEIGHT_REM - PILL_HEIGHT_REM) / 2),
    height: theme.rem(PILL_HEIGHT_REM),
    borderRadius: theme.radiusPill
  },
  // Over the tabs it passes, under its own.
  pillOver: {
    zIndex: 1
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
