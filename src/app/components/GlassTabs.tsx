import React from 'react'
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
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
import {
  fromFirstFrame,
  HIDE_MOTION,
  SIZE_MOTION,
  useMovedTransition,
  withGentleTiming
} from './presenceMotion'
import { useLeaving } from './Reveal'
import {
  type DrawnStrip,
  placeNow,
  type PlacesValues,
  rowNow,
  type StripLayout,
  type StripMotion,
  StripScroll,
  useStripMotion
} from './stripPlaces'
import { TAB_JOIN, TAB_LEAVE, TabSlot } from './TabSlot'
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
 * with no overshoot (`CAPSULE_TIMING`'s curve, as the tab bar's capsule). On
 * the web it goes a short step at most in each frame drawn, so a tab chosen
 * on a page slow to draw is still seen to be reached.
 * Each label cross-fades between its idle and its active face as the pill
 * leaves or reaches it. Pressing the selected tab grows the pill a little
 * until the finger lifts; pressing another dims it. Under Reduce Motion the
 * pill neither travels nor lifts: it fades out under the old tab and in
 * under the new, and the labels still cross-fade. Only a new selection moves
 * the pill that way: a relayout (a window resized, a badge or a font
 * arriving) carries it with its label, at once. A selection that is none of
 * the strip's tabs fades the pill out. A tab that joins or leaves a strip
 * already drawn grows into its place or shrinks out of it (`TabSlot`), and
 * the pill goes along with its label.
 *
 * Every `PillTabs` strip is this one, at each of its sizes: `compact`, a 36pt
 * pill in a 48pt target; `small`, a 32pt pill in a 44pt target whose targets
 * meet, for the filter rows stacked under a screen's tabs. `dense` narrows the
 * space between labels, never the pill's clearance around one, and `stacked`
 * drops the strip's padding above and below.
 *
 * With `easesTabs`, for a strip whose tabs change order or which another
 * strip takes over from, the tabs are laid in places of their own
 * (`stripPlaces`) instead of a `TabSlot` each, each label at its natural
 * width inside one that clips it: a tab that comes opens its place, one that
 * goes closes it, still drawn, and the others travel, the pill staying on
 * its label and the strip's scroll following in the same frames. Under
 * Reduce Motion the strip fades out, takes its new places unseen, and fades
 * in.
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
    handover,
    easesTabs = false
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
  // And the room the content keeps after it.
  const rowEnd =
    (reach?.content.paddingRight ?? theme.rem(theme.spaceXsRem)) +
    pillPadding(geometry.pill) -
    geometry.side

  /**
   * Where a strip this one replaces in the same screen (`handover`) left its
   * pill: read once, as the strip mounts, so its trail and its pill's first
   * place agree whatever time has passed since that pill last moved. With
   * `easesTabs`, its tabs too, all as they are drawn right then.
   */
  const [takeover] = React.useState(() => {
    const pill = handover == null ? undefined : handedOver(handover)
    const strip = easesTabs ? pill?.strip?.() : undefined
    if (pill == null || strip?.drawn.ready !== true)
      return pill == null ? undefined : { ...pill, strip: undefined }
    const { left, right } = strip.drawn
    return { ...pill, left, right, strip }
  })
  const from = takeover?.strip

  const scroll = React.useRef<React.ComponentRef<typeof ScrollView>>(null)
  const [stripWidth, setStripWidth] = React.useState(from?.stripWidth ?? 0)
  /** Where the strip is scrolled to, by a finger or by the placement. */
  const offset = React.useRef(from?.offset ?? 0)
  /** The selected tab's span in the content and the strip's width, as last placed. */
  const shownSpan = React.useRef<ShownSpan | undefined>(from?.span)
  /** Each tab's width, by id, as its own layout last reported it. */
  const [widths, setWidths] = React.useState<
    Record<string, number | undefined>
  >(from?.widths ?? {})

  // A strip that takes over the pill draws it where the other left it from
  // its first frame, so the pill never vanishes between the two strips.
  const left = useSharedValue(takeover?.left ?? 0)
  const right = useSharedValue(takeover?.right ?? 0)
  const lift = useSharedValue(1)
  /**
   * How far the pill is drawn from its place, while a tab before its own
   * joins or leaves and its label goes along through the layout.
   */
  const drift = useSharedValue(0)
  /** The tabs the pill was last placed among, and where. */
  const placedAmong = React.useRef({ tabKey: '', left: 0 })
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

  // The tabs drawn: those given, and each one dropped kept in its place
  // while it leaves. With `easesTabs`, one that only the strip this one
  // takes over from had leaves too.
  const { entries, gone } = useLeaving<PillTab<Id>>(
    useSameTabs(tabs),
    tabId,
    false,
    from?.tabs as Array<PillTab<Id>> | undefined
  )
  // The tabs that take up room, in order: one that leaves gives its room up
  // as it goes, and under Reduce Motion once it has faded. With `easesTabs`
  // its room is in the strip's own places.
  const tabKey = entries
    .filter(entry => entry.shown || (reduced && !easesTabs))
    .map(entry => entry.key)
    .join('\n')
  // Under Reduce Motion a tab that comes or goes takes its room, or gives it
  // up, at once: those after it cross-fade to their new places. With
  // `easesTabs` the strip fades them there itself.
  const moved = useMovedTransition(tabKey)

  // A tab that has gone takes its width with it. One still leaving keeps it:
  // back before it has gone, it is the size it was, and reports no layout.
  const drawnKey = entries.map(entry => entry.key).join('\n')
  const motion = useStripMotion({
    start: from?.drawn,
    left,
    right,
    onSettled: () => {
      for (const entry of entries) if (!entry.shown) gone(entry.key)
    }
  })
  const eased = React.useMemo<EasedLabels | undefined>(
    () =>
      easesTabs
        ? {
            places: motion.places,
            progress: motion.progress,
            side: geometry.side
          }
        : undefined,
    [easesTabs, motion, geometry.side]
  )

  React.useEffect(() => {
    const ids = new Set(drawnKey.split('\n'))
    setWidths(old =>
      Object.keys(old).every(id => ids.has(id))
        ? old
        : Object.fromEntries(Object.entries(old).filter(([id]) => ids.has(id)))
    )
  }, [drawnKey])

  // Where each tab spans in the row, from the widths of the tabs before it:
  // the row lays its targets side by side with nothing between them. Not
  // from each tab's own layout x: on the web a layout is reported only when
  // its element resizes, so a tab that only moves (one before it added,
  // removed or grown) would keep where it was. A tab is placed once every
  // tab up to it has its width.
  const frames = React.useMemo(() => {
    const placed: Record<string, { x: number; width: number } | undefined> = {}
    let x = 0
    for (const id of tabKey.split('\n')) {
      const width = widths[id]
      if (width == null) break
      placed[id] = { x, width }
      x += width
    }
    return placed
  }, [tabKey, widths])

  // Where the tabs go, with `easesTabs`; none until each has been measured.
  const layout = easesTabs ? layoutOf(entries, widths) : undefined
  const layoutKey =
    layout == null
      ? undefined
      : tabs.map(({ id }) => `${id}\t${layout.tabs[id].width}`).join('\n')
  /** The tabs' order, and their widths, as last placed. */
  const placedOrder = React.useRef<string | undefined>(from?.order)
  const placedLayout = React.useRef<string | undefined>(undefined)

  const frame = known ? frames[selected] : undefined
  React.useEffect(() => {
    // A tab just come has not said how wide it is: all stays as it is drawn.
    if (easesTabs && layout == null) return
    // The tabs changed under the strip, or were still moving as this one
    // took over or as one of them was measured again: everything on it moves
    // as one, from where it stands. Tabs that only changed size are placed
    // at once, as their labels are.
    const order = placedOrder.current
    const moves =
      layout != null &&
      order != null &&
      (order !== tabKey ||
        (placedLayout.current == null
          ? from?.drawn.moving === true
          : motion.moving.current && placedLayout.current !== layoutKey))
    if (layout != null) {
      if (!moves && placedLayout.current !== layoutKey) motion.stand(layout)
      placedOrder.current = tabKey
      placedLayout.current = layoutKey
    }
    const move = (
      pill?: { left: number; right: number },
      scrolled: { from: number; to: number } | null = null
    ): void => {
      if (layout == null || order == null) return
      motion.ease(layout, {
        // Tabs that only close up go quicker, as every way out does.
        duration: (order !== tabKey && isWithin(tabKey, order)
          ? HIDE_MOTION
          : SIZE_MOTION
        ).duration,
        pill,
        scroll: scrolled,
        fade: reduced ? FADE_MS : undefined
      })
    }
    if (frame == null) {
      if (moves) move()
      // Nothing of this strip is selected: the pill fades away rather than
      // stay under a tab that is not.
      if (!known && placedFor.current != null && !hidden.current) {
        hidden.current = true
        shown.value = withGentleTiming(0, {
          ...CAPSULE_TIMING,
          duration: FADE_MS / 2
        })
      }
      return
    }
    const pad = pillPadding(geometry.pill)
    const nextLeft = frame.x + geometry.side - pad
    const nextRight = frame.x + frame.width - geometry.side + pad
    const first = placedFor.current == null
    const chosen =
      (placedFor.current ??
        (from == null ? undefined : takeover?.id) ??
        selected) !== selected
    const among = placedAmong.current
    // Tabs in places of their own take the pill with them (`moves`).
    const rearranged = !easesTabs && !first && among.tabKey !== tabKey
    let travel = false
    if (moves) {
      // Placed below, with the tabs.
      if (hidden.current) {
        hidden.current = false
        shown.value = withGentleTiming(1, {
          ...CAPSULE_TIMING,
          duration: FADE_MS / 2
        })
      }
    } else if (first) {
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
      shown.value = withGentleTiming(1, {
        ...CAPSULE_TIMING,
        duration: FADE_MS / 2
      })
    } else if (placedFor.current !== selected) {
      travel = true
    } else if (rearranged && reduced && among.left !== nextLeft) {
      // Its label cross-fades to its new place, and the pill with it.
      travel = true
    } else {
      // The same tab, laid out again (a window resized, a badge, a font):
      // the pill moves with its label, at once, as the label itself did.
      left.value = nextLeft
      right.value = nextRight
      // Unless a tab before it joins or leaves: then the label eases there
      // with that tab's width, and the pill is drawn along with it.
      if (rearranged && !reduced) {
        const joined = tabKey.length > among.tabKey.length
        drift.value = drift.value + among.left - nextLeft
        drift.value = fromFirstFrame(
          withTiming(0, joined ? TAB_JOIN : TAB_LEAVE)
        )
      }
    }
    placedAmong.current = { tabKey, left: nextLeft }
    if (travel && reduced) {
      // Out under the old tab, across unseen, in under the new.
      const half = { ...CAPSULE_TIMING, duration: FADE_MS / 2 }
      // Never reduced itself, or the pill would jump across unfaded.
      shown.value = withSequence(
        ReduceMotion.Never,
        withGentleTiming(0, half),
        withGentleTiming(1, half)
      )
      left.value = jumpOnceFaded(nextLeft)
      right.value = jumpOnceFaded(nextRight)
      lift.value = 1
    } else if (travel) {
      const forward = frame.x > lastX.current
      const lead = { ...CAPSULE_TIMING, duration: LEAD_MS }
      const trailing = { ...CAPSULE_TIMING, duration: TRAIL_MS }
      left.value = withGentleTiming(nextLeft, forward ? trailing : lead)
      right.value = withGentleTiming(nextRight, forward ? lead : trailing)
      lift.value = withSequence(
        ReduceMotion.Never,
        withGentleTiming(LIFT_SCALE, {
          ...CAPSULE_TIMING,
          duration: LIFT_UP_MS
        }),
        withGentleTiming(1, { ...CAPSULE_TIMING, duration: LIFT_DOWN_MS })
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
        id: selected,
        strip: easesTabs ? () => snapshot.current() : undefined
      })
    }
    // Keep the selected tab whole on screen, centred when the strip scrolls:
    // placed at once as the strip opens, eased to a new selection. A
    // relayout of the same selection leaves where a finger scrolled the strip
    // alone, unless it moved a tab that was whole on screen out of view.
    // Tabs that move carry the strip there with them.
    let scrolled: { from: number; to: number } | null = null
    if (stripWidth > 0) {
      const start = rowStart + frame.x
      const end = start + frame.width
      const before = shownSpan.current
      // The furthest the moved tabs let the strip scroll.
      const furthest =
        layout == null
          ? Infinity
          : Math.max(0, rowStart + layout.row + rowEnd - stripWidth)
      const whole = (span: ShownSpan, at: number): boolean =>
        span.start >= at - 0.5 && span.end <= at + span.width + 0.5
      const pushedOut =
        before != null &&
        whole(before, offset.current) &&
        !whole(
          { start, end, width: stripWidth },
          moves ? Math.min(offset.current, furthest) : offset.current
        )
      if (chosen || before == null || pushedOut) {
        const x = Math.max(0, (start + end) / 2 - stripWidth / 2)
        if (moves)
          scrolled = { from: offset.current, to: Math.min(x, furthest) }
        else
          (easesTabs ? motion.scroller : scroll).current?.scrollTo({
            x,
            animated: chosen && !reduced
          })
      }
      shownSpan.current = { start, end, width: stripWidth }
    }
    if (moves) move({ left: nextLeft, right: nextRight }, scrolled)
  }, [
    selected,
    known,
    frame?.x,
    frame?.width,
    stripWidth,
    rowStart,
    geometry.side,
    geometry.pill,
    reduced,
    tabKey,
    layoutKey
  ])
  // Read when another strip takes over from this one, as it is drawn then.
  const snapshot = React.useRef<() => HandedStrip>(null!)
  snapshot.current = () => ({
    tabs: entries.map(({ item }) => item),
    order: placedOrder.current ?? tabKey,
    widths,
    stripWidth,
    span: shownSpan.current,
    offset: offset.current,
    drawn: motion.drawn()
  })
  // A browser scrolls a strip only once it is there: before its first frame,
  // it is where the strip it replaces was.
  React.useLayoutEffect(() => {
    if (from != null && from.offset > 0)
      motion.scroller.current?.scrollTo({ x: from.offset, animated: false })
  }, [from, motion])

  // Counted while it shows; going, it stamps when, for one that takes over.
  React.useEffect(() => {
    if (handover == null) return undefined
    return holdHandover(handover)
  }, [handover])

  const pillStyle = useAnimatedStyle(() => ({
    left: left.value,
    width: Math.max(0, right.value - left.value),
    opacity: shown.value,
    transform: [{ translateX: drift.value }, { scale: lift.value }]
  }))

  // Stable for every render, so a row re-renders only when its own props
  // change: a tap re-renders the tabs it moves between, not all of them.
  const latest = React.useRef({ selected, reduced, onSelect, gone })
  latest.current = { selected, reduced, onSelect, gone }
  const rowEvents = React.useMemo<RowEvents>(
    () => ({
      layout: (id, width) => {
        setWidths(old => (old[id] === width ? old : { ...old, [id]: width }))
      },
      pressIn: id => {
        if (id !== latest.current.selected || latest.current.reduced) return
        lift.value = withGentleTiming(LIFT_SCALE, {
          ...CAPSULE_TIMING,
          duration: LIFT_UP_MS
        })
        pillControl.current?.hold()
      },
      pressOut: id => {
        if (latest.current.reduced) return
        lift.value = withGentleTiming(1, {
          ...CAPSULE_TIMING,
          duration: LIFT_DOWN_MS
        })
        if (id === latest.current.selected) pillControl.current?.lift(120)
      },
      press: id => {
        latest.current.onSelect(id as Id)
      },
      gone: id => {
        latest.current.gone(id)
      }
    }),
    [lift]
  )
  const pill = React.useMemo(
    () => ({ left, right, shown, clear }),
    [left, right, shown, clear]
  )
  // The tab the pill rests under until it is placed for the selected one: a
  // pill taken over starts under the tab the other strip had selected.
  const pillHome = takeover != null && frame == null ? takeover.id : selected

  const Row = easesTabs ? EasedRow : PlainRow
  return (
    <ScrollView
      ref={easesTabs ? motion.scroller : scroll}
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel={props.accessibilityLabel}
      style={[reach?.strip, props.style]}
      onLayout={(event: LayoutChangeEvent) => {
        setStripWidth(event.nativeEvent.layout.width)
      }}
      scrollEventThrottle={16}
      // A finger on the strip takes its scroll from the tabs.
      onTouchStart={easesTabs ? motion.letScroll : undefined}
      onScrollBeginDrag={easesTabs ? motion.letScroll : undefined}
      contentOffset={from == null ? undefined : { x: from.offset, y: 0 }}
      onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = event.nativeEvent.contentOffset.x
      }}
      contentContainerStyle={[
        styles.scrollContent,
        stacked && styles.scrollStacked,
        reach?.content
      ]}
    >
      {easesTabs && <StripScroll motion={motion} />}
      <Row
        motion={motion}
        height={theme.rem(small ? SMALL_TARGET_HEIGHT_REM : TARGET_HEIGHT_REM)}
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
          style={pillStyle}
          small={small}
          radius={geometry.pill / 2}
          clear={clear}
        />
        {entries.map(({ item: tab, shown: stays, fresh }) => {
          const isSelected = stays && tab.id === selected
          const leaving = known && tab.id === trail.leaving
          const at = frames[tab.id]
          return (
            <GlassTab
              key={tab.id}
              id={tab.id}
              label={tab.label}
              badge={tab.badge}
              shown={stays}
              fresh={fresh}
              selected={isSelected}
              home={tab.id === pillHome}
              follows={isSelected || leaving}
              animated={isSelected || leaving || tab.id === trail.before}
              from={at == null ? undefined : at.x + geometry.side}
              to={at == null ? undefined : at.x + at.width - geometry.side}
              small={small}
              dense={dense}
              reduced={reduced}
              moved={easesTabs ? undefined : moved}
              placed={placedFor}
              pill={pill}
              events={rowEvents}
              eased={eased}
            />
          )
        })}
      </Row>
    </ScrollView>
  )
}

const tabId = (tab: PillTab): string => tab.id

/**
 * `tabs`, or the last list given while it named the same tabs the same way:
 * callers build theirs afresh each render.
 */
function useSameTabs<Id extends string>(
  tabs: Array<PillTab<Id>>
): Array<PillTab<Id>> {
  const last = React.useRef(tabs)
  const same =
    last.current.length === tabs.length &&
    last.current.every(
      (tab, index) =>
        tab.id === tabs[index].id &&
        tab.label === tabs[index].label &&
        tab.badge === tabs[index].badge
    )
  const kept = same ? last.current : tabs
  React.useEffect(() => {
    last.current = kept
  })
  return kept
}

/** The selected tab's span in the strip's content, and the strip's width. */
interface ShownSpan {
  start: number
  end: number
  width: number
}

/** Where every tab goes, left to right; none until each has been measured. */
function layoutOf<Id extends string>(
  entries: ReadonlyArray<{ key: string; item: PillTab<Id>; shown: boolean }>,
  widths: Record<string, number | undefined>
): StripLayout | undefined {
  const layout: StripLayout = { order: [], tabs: {}, row: 0 }
  for (const { key, shown } of entries) {
    const width = shown ? widths[key] : 0
    if (width == null) return undefined
    layout.order.push(key)
    layout.tabs[key] = { x: layout.row, width, opacity: shown ? 1 : 0 }
    layout.row += width
  }
  return layout
}

/** Whether the tabs `now` are some of those `before`, in the same order. */
function isWithin(now: string, before: string): boolean {
  let at = 0
  const ids = now.split('\n')
  for (const id of before.split('\n')) if (id === ids[at]) at++
  return at === ids.length
}

interface RowProps {
  motion: StripMotion
  /** As tall as its tabs, which in places of their own give it no height. */
  height: number
  style: StyleProp<ViewStyle>
  children: React.ReactNode
}

function PlainRow({
  style,
  children
}: Pick<RowProps, 'style' | 'children'>): React.ReactElement {
  return <View style={style}>{children}</View>
}

/** The row of a strip whose tabs move: as wide as their places come to. */
function EasedRow(props: RowProps): React.ReactElement {
  const { places, progress, veil } = props.motion
  const width = useAnimatedStyle(() => ({
    width: places.value.ready ? rowNow(places.value, progress.value) : 'auto',
    opacity: veil.value
  }))
  return (
    <Animated.View style={[props.style, { height: props.height }, width]}>
      {props.children}
    </Animated.View>
  )
}

/** What a label needs to say where it is while the tabs move. */
interface EasedLabels extends PlacesValues {
  /** A target's side, beside its label. */
  side: number
}

/**
 * A tab's place in a strip whose tabs move: as wide as it is open, cutting
 * off the rest of the tab, which lies in it at its own width. Until the
 * strip is placed, the tab lies in the row as in any other strip.
 */
function EasedPlace(props: {
  id: string
  going: boolean
  eased: EasedLabels
  children: React.ReactNode
}): React.ReactElement {
  const { id, going } = props
  const { places, progress } = props.eased
  const styles = getStyles(useTheme())
  const place = useAnimatedStyle(() => {
    if (!places.value.ready)
      return { position: 'relative', left: 0, width: 'auto', opacity: 1 }
    const at = placeNow(places.value, id, progress.value)
    return {
      position: 'absolute',
      left: at?.x ?? 0,
      width: at?.width ?? 0,
      opacity: at?.opacity ?? 0
    }
  })
  const lane = useAnimatedStyle(() =>
    places.value.ready
      ? { position: 'absolute', width: LANE_WIDTH }
      : { position: 'relative', width: 'auto' }
  )
  return (
    <Animated.View
      testID="glass-tab-place"
      aria-hidden={going}
      importantForAccessibility={going ? 'no-hide-descendants' : 'auto'}
      style={[styles.place, going && styles.placeGoing, place]}
    >
      <Animated.View style={[styles.lane, lane]}>
        {props.children}
      </Animated.View>
    </Animated.View>
  )
}

type AnimatedViewStyle = React.ComponentProps<typeof Animated.View>['style']
type AnimatedTextStyle = React.ComponentProps<typeof Animated.Text>['style']

/** What a tab row tells its strip, by the tab's id. */
interface RowEvents {
  /** The tab's width, whenever its layout reports one. */
  layout: (id: string, width: number) => void
  pressIn: (id: string) => void
  pressOut: (id: string) => void
  press: (id: string) => void
  /** The tab has left the strip and faded. */
  gone: (id: string) => void
}

interface PillValues {
  left: SharedValue<number>
  right: SharedValue<number>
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
  /** Still one of the strip's tabs; off while it leaves. */
  shown: boolean
  /** Joined after the strip was first drawn. */
  fresh: boolean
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
  /** Its move under Reduce Motion, in the render another came or went in. */
  moved: BaseAnimationBuilder | undefined
  /** Whether the strip has placed its pill yet. */
  placed: React.RefObject<string | undefined>
  pill: PillValues
  events: RowEvents
  /** Given where the strip's tabs have places of their own. */
  eased: EasedLabels | undefined
}): React.ReactElement {
  const { id, label, shown, selected, small, dense, events, eased } = props
  const styles = getStyles(useTheme())
  const faces = {
    label,
    badge: props.badge,
    small
  }
  const target = (
    <Pressable
      // One on its way out is no longer one of the tabs.
      accessibilityRole={shown ? 'tab' : 'none'}
      accessibilityState={{ selected }}
      aria-selected={shown ? selected : undefined}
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
        if (shown) events.press(id)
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
          id={id}
          eased={eased}
        />
      ) : (
        <Faces {...faces} />
      )}
    </Pressable>
  )
  return eased == null ? (
    <TabSlot
      shown={shown}
      fresh={props.fresh}
      reduced={props.reduced}
      moved={props.moved}
      onGone={() => {
        events.gone(id)
      }}
    >
      {target}
    </TabSlot>
  ) : (
    <EasedPlace id={id} going={!shown} eased={eased}>
      {target}
    </EasedPlace>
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
  id: string
  eased: EasedLabels | undefined
}): React.ReactElement {
  const { home, follows, reduced, from, to, id, eased } = props
  const { left, right, shown, clear } = props.pill
  const theme = useTheme()
  // How far this label follows the pill: eased in and out, never flipped. A
  // label that starts following once the pill is placed was idle, and eases
  // in from there.
  const follow = useSharedValue(follows && props.placed.current == null ? 1 : 0)
  React.useEffect(() => {
    const target = follows ? 1 : 0
    if (follow.value === target) return
    follow.value = withGentleTiming(target, {
      ...CAPSULE_TIMING,
      duration: reduced ? FADE_MS / 2 : follows ? FOLLOW_IN_MS : FOLLOW_OUT_MS,
      reduceMotion: ReduceMotion.Never
    })
  }, [follow, follows, reduced])
  // Named in each style, not in a worklet they share: what a style names is
  // what draws it again.
  const values = { follow, left, right, shown, places: eased }
  const deps = [home, from, to, id, eased]
  const activeStyle = useAnimatedStyle(
    () => ({ opacity: activeNow(values, home, from, to, id) }),
    deps
  )
  const idleStyle = useAnimatedStyle(
    () => ({ opacity: 1 - activeNow(values, home, from, to, id) }),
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
    clear.value = withTiming(clearGlass ? 1 : 0, {
      ...CAPSULE_TIMING,
      duration: CLEAR_MS,
      reduceMotion: ReduceMotion.Never
    })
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
        <GlassView
          interactive
          tint={`${theme.pillActiveBackground}${
            lifted ? GLASS_TINT_LIFTED : GLASS_TINT_ALPHA
          }`}
          radius={props.radius}
          style={styles.pillGlass}
        />
      )}
    </Animated.View>
  )
})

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
  /** The strip as it is drawn when this is called, where its tabs move. */
  strip?: () => HandedStrip
}

/** A strip, for the one that replaces it to go on from. */
interface HandedStrip {
  /** The tabs it draws, one whose place is closing included. */
  tabs: PillTab[]
  /** Its own tabs' ids, as last placed. */
  order: string
  widths: Record<string, number | undefined>
  stripWidth: number
  span: ShownSpan | undefined
  offset: number
  drawn: DrawnStrip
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

/** Wider than any tab: what a moving tab lies in, so its label never wraps. */
const LANE_WIDTH = 1000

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

/**
 * How far a label is active now: under its place, where the strip's tabs
 * move, else between `from` and `to`. Declared after `faceActive`: a worklet
 * takes in what it calls as the module runs.
 */
function activeNow(
  values: {
    follow: SharedValue<number>
    left: SharedValue<number>
    right: SharedValue<number>
    shown: SharedValue<number>
    places: EasedLabels | undefined
  },
  home: boolean,
  from: number | undefined,
  to: number | undefined,
  id: string
): number {
  'worklet'
  const { places } = values
  let start = from
  let end = to
  if (places != null) {
    const at = placeNow(places.places.value, id, places.progress.value)
    if (at != null) {
      start = at.x + places.side
      end = Math.max(start, at.x + at.width - places.side)
    }
  }
  return faceActive(
    home,
    values.follow.value,
    start,
    end,
    values.left.value,
    values.right.value,
    values.shown.value
  )
}

/** Under Reduce Motion: the pill's fade out and back in, in all. */
const FADE_MS = 150

/**
 * An end of the pill that jumps to `to` as the pill has faded out: on the web
 * frame for frame with that fade, which takes longer on a page slow to draw
 * (`withGentleTiming`). Never reduced itself: a reduced delay is skipped, and
 * the pill would jump across before it faded out.
 */
function jumpOnceFaded(to: number): number {
  if (Platform.OS === 'web')
    return withGentleTiming(to, {
      ...CAPSULE_TIMING,
      duration: FADE_MS / 2,
      easing: () => 0
    })
  return withDelay(
    FADE_MS / 2,
    withTiming(to, { ...CAPSULE_TIMING, duration: 0 }),
    ReduceMotion.Never
  )
}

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
  // As tall as the row: once placed, what lies in it gives it no height.
  place: { overflow: 'hidden', top: 0, bottom: 0 },
  placeGoing: { pointerEvents: 'none' },
  lane: { flexDirection: 'row', left: 0, top: 0 },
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
    fontWeight: '600',
    // One line, in a browser too, where a tab that joins is measured in a
    // slot of no width and then held at its width in whole pixels.
    ...(Platform.OS === 'web' && { whiteSpace: 'nowrap' })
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
