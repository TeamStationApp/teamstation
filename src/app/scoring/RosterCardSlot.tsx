import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, View, type ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import {
  easeOutCubic,
  REDUCED_MS,
  steadyTiming
} from '../components/stateMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { useRosterGesture } from './RosterDragContext'
import { type RosterPreview, rosterReturnFades } from './rosterGesture'
import { isDivisionRow, ROSTER_CARD_GAP, ROSTER_SLOT_MS } from './rosterLayout'
import { useSettledCards } from './useSettledCards'

/**
 * Targets the card under the pointer opens room beside, pushing the cards
 * past it out of the way: a lineup's, the draft's team order, and a division
 * row (the Season screen's and Umpire requirements' Sort).
 */
const opensRoom = (target?: string): boolean =>
  target?.startsWith('lineup') === true ||
  target?.startsWith('draft-team-') === true ||
  isDivisionRow(target)

/**
 * Whether the card for `source` is lifted out of its list by a drag. The list
 * item itself takes back the card gap then: a margin inside the item cannot
 * leave it, so only the item can close its place to one gap.
 */
export function useRosterLifted(source: string): boolean {
  const engine = useRosterGesture()
  const [lifted, setLifted] = useState(
    engine.preview?.source === source && engine.preview.cardRect != null
  )
  useEffect(() => {
    const listen = (preview: RosterPreview | null): void => {
      setLifted(preview?.source === source && preview.cardRect != null)
    }
    engine.listeners.add(listen)
    return () => {
      engine.listeners.delete(listen)
    }
  }, [engine, source])
  return lifted
}

/** The height of a slot that stands at its card's own. */
const AUTO = -1

/**
 * A card's view inside its slot. In an animated slot the card is laid out out
 * of flow, so Yoga sizes it from its own content whatever height the slot is
 * animating through: in flow, a phone measures it against the slot's definite
 * height, so a lifted card measured 0, reopened to 0 after its drop and drew
 * over the card below it. The slot's own height gives the card its room. A
 * slot that does not animate keeps its card in flow and follows it, and so
 * does a division row's, which takes no height from a measure.
 */
export const rosterSlotCardStyle = (outOfFlow: boolean): ViewStyle =>
  outOfFlow ? { position: 'absolute', top: 0, left: 0, right: 0 } : {}

export interface RosterSlotLayout {
  /** Whether the slot animates at all: a player's card, or one opening room. */
  animated: boolean
  /** Its card is laid out out of the flow, at the height measured. */
  outOfFlow: boolean
  /** `auto` stands at the card's own height, whatever that is. */
  height: number | 'auto'
  marginTop: number
  marginBottom: number
  opacity: number
  /** Milliseconds to reach this layout; 0 settles it at once. */
  duration: number
}

/**
 * What a slot reads of a drag: whether one is live, whether this slot's card
 * is the one lifted, and the room it opens for the card under the pointer.
 * A slot re-renders only when this changes, not on every move of the drag.
 */
export interface RosterSlotDrag {
  live: boolean
  collapsed: boolean
  /** The height the card was lifted at, while it is. */
  lifted?: number
  /** The space opened before or after a target that opens room; else 0. */
  extent: number
  /** Which side the space opens, only where there is one. */
  edge?: 'before' | 'after'
  /** The card is travelling back to this slot, drawn by its group. */
  away?: true
}

/**
 * How a card on its way back is drawn in its slot until it lands: not to be
 * seen, yet enough for iOS, which gives no touch to a view under 0.01, so its
 * grip picks it up again at once.
 */
export const ROSTER_AWAY_OPACITY = 0.011

export function rosterSlotDrag(
  preview: RosterPreview | null,
  source: string,
  target?: string,
  away = false
): RosterSlotDrag {
  const opens = opensRoom(target)
  const collapsed = preview?.source === source && preview.cardRect != null
  // Lineup cards stand apart by the card gap; division rows abut in their
  // card, so a division row opens its own height alone, the room it takes
  // back at the drop.
  const extent =
    preview?.target === target &&
    preview?.cardRect != null &&
    opens &&
    !collapsed
      ? preview.cardRect.height + (isDivisionRow(target) ? 0 : ROSTER_CARD_GAP)
      : 0
  return {
    live: preview != null,
    collapsed,
    ...(collapsed && { lifted: preview?.cardRect?.height }),
    extent,
    ...(extent > 0 && { edge: preview?.edge }),
    ...(away && !collapsed && { away })
  }
}

export const sameRosterSlotDrag = (
  a: RosterSlotDrag,
  b: RosterSlotDrag
): boolean =>
  a.live === b.live &&
  a.collapsed === b.collapsed &&
  a.lifted === b.lifted &&
  a.extent === b.extent &&
  a.edge === b.edge &&
  a.away === b.away

/** `ROSTER_SLOT_MS`, or as briefly as a cross-fade under Reduce Motion. */
export const rosterSlotMs = (reduced: boolean): number =>
  reduced ? REDUCED_MS : ROSTER_SLOT_MS

/** The same for the slot on `target`: a division's rows move at once then. */
const slotMs = (target: string | undefined, reduced: boolean): number =>
  reduced && isDivisionRow(target) ? 0 : rosterSlotMs(reduced)

/**
 * Where a card's slot is headed. A lifted card's slot closes; the lineup card
 * under the pointer opens one card and one gap before or after itself. While
 * a drag is live the slots move over 160 ms, or as briefly as a cross-fade
 * under Reduce Motion, where a division's rows move at once. With no drag, at rest or after a drop, every slot
 * settles at once: the dropped card lands in the space the drag held open for
 * it, so nothing around it moves. Where the list's places stay as they were
 * (`RosterGesture.restores`), as for a card let go with no drop, the slots go
 * back as they came.
 *
 * A division row is drawn in its slot whether or not its list is being
 * sorted, so its slot stands at its card's own height, in the flow: only the
 * row lifted closes, from the height it was lifted at.
 */
export function rosterSlotLayout({
  preview,
  source,
  target,
  ...slot
}: {
  preview: RosterPreview | null
  source: string
  target?: string
  player?: number
  height: number
  reduced: boolean
}): RosterSlotLayout {
  return rosterSlotLayoutFor(rosterSlotDrag(preview, source, target), {
    target,
    ...slot
  })
}

export function rosterSlotLayoutFor(
  drag: RosterSlotDrag,
  {
    target,
    player,
    height,
    reduced
  }: { target?: string; player?: number; height: number; reduced: boolean }
): RosterSlotLayout {
  const division = isDivisionRow(target)
  const animated = player != null || opensRoom(target)
  return {
    animated,
    outOfFlow: animated && !division,
    height: drag.collapsed ? 0 : division ? 'auto' : height,
    marginTop: drag.edge !== 'after' ? drag.extent : 0,
    marginBottom: drag.edge === 'after' ? drag.extent : 0,
    opacity: drag.collapsed ? 0 : drag.away === true ? ROSTER_AWAY_OPACITY : 1,
    duration: drag.live ? slotMs(target, reduced) : 0
  }
}

/**
 * A card's height where it cannot be measured as it is drawn, as in a list not
 * on show: a lineup row's button makes it taller than a roster card.
 */
const CARD_HEIGHT = 48
const LINEUP_ROW_HEIGHT = 54

/** A card's own height as its commit lays it out, as `onLayout` will tell it. */
function heightOf(
  view: React.ComponentRef<typeof View> | null
): number | undefined {
  const node = view as unknown as HTMLElement | null
  return Platform.OS === 'web'
    ? node?.offsetHeight
    : node?.getBoundingClientRect?.().height
}

/**
 * Animate layout slots while the source responder and target registrations
 * stay mounted. In a list whose cards settle (`SettledListContext`) the card
 * eases to its place when a change other than a drop moves it, inside its
 * slot, so its drop target and its tap are at its place throughout.
 */
export function RosterCardSlot({
  source,
  target,
  player,
  fixed = false,
  children
}: {
  source: string
  target?: string
  player?: number
  /** Its card moves only with what holds it: a square, a Plan tab's name. */
  fixed?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const engine = useRosterGesture()
  const [drag, setDrag] = useState(() =>
    rosterSlotDrag(engine.preview, source, target)
  )
  const shown = useRef(drag)
  /** Whether a drag has just ended that left the list's places as they were. */
  const restoring = useRef(false)
  const [height, setHeight] = useState(
    player != null && target?.startsWith('lineup') === true
      ? LINEUP_ROW_HEIGHT
      : CARD_HEIGHT
  )
  const reduced = useMotionPreference()
  const preference = useRef(reduced)
  preference.current = reduced
  const layout = rosterSlotLayoutFor(drag, { target, player, height, reduced })
  // A slot at its card's own height asks for no measure.
  const measures = layout.outOfFlow || !layout.animated
  const {
    measured,
    style: settling,
    end
  } = useSettledCards({
    still: fixed || player == null || drag.live
  })
  const dragging = drag.live
  useLayoutEffect(() => {
    if (dragging) end()
  }, [dragging, end])
  // What a drag does to the slot is Reanimated's alone.
  const atRest = useRef(height)
  if (!dragging) atRest.current = height
  const card = useRef<React.ComponentRef<typeof View>>(null)
  // `onLayout` comes a frame after the card is drawn: until then its slot, and
  // the button around it, would be as tall as the last card or a guess. So the
  // height is read in the commit too, and drawn with it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (dragging || !measures) return
    const now = heightOf(card.current) ?? 0
    // Not laid out, it has none, and its slot stays as it was.
    if (now > 0) setHeight(now)
  })
  const slotHeight = useSharedValue(
    layout.height === 'auto' ? AUTO : layout.height
  )
  /** The height its card was lifted at, while the slot is closed. */
  const closedFrom = useRef<number>(undefined)
  const top = useSharedValue(0)
  const bottom = useSharedValue(0)
  /** A card that cross-fades back to its place fades in here. */
  const fade = useSharedValue(1)
  const fadedIn = useRef(0)
  // Every move of a drag publishes a preview: only what this slot draws from
  // it is kept, so a move re-renders the source and target slots alone.
  useEffect(() => {
    const listen = (preview: RosterPreview | null): void => {
      const back = engine.returning.get(source)
      const fades = back != null && rosterReturnFades(back, preference.current)
      if (fades && fadedIn.current !== back.id) {
        // Told before the card is drawn here again, so it starts from nothing.
        fadedIn.current = back.id
        fade.value = 0
        fade.value = steadyTiming(1, {
          duration: REDUCED_MS,
          easing: easeOutCubic
        })
      }
      const next = rosterSlotDrag(
        preview,
        source,
        target,
        back != null && !fades
      )
      if (sameRosterSlotDrag(next, shown.current)) return
      if (shown.current.live) restoring.current = !next.live
      shown.current = next
      setDrag(next)
    }
    const returned = (): void => {
      listen(engine.preview)
    }
    returned()
    engine.listeners.add(listen)
    engine.returnListeners.add(returned)
    return () => {
      engine.listeners.delete(listen)
      engine.returnListeners.delete(returned)
    }
  }, [engine, source, target, fade])
  // Lifted again as it fades in: it is whole once it is put down.
  useLayoutEffect(() => {
    if (drag.collapsed) fade.value = 1
  }, [drag.collapsed, fade])
  // Before the commit is shown, so a dropped card's new place and its slot's
  // height arrive in the same frame.
  useLayoutEffect(() => {
    const duration =
      restoring.current && engine.restores
        ? slotMs(target, reduced)
        : layout.duration
    restoring.current = false
    const move = (value: number): number =>
      duration === 0
        ? value
        : withTiming(value, {
            duration,
            reduceMotion: ReduceMotion.Never
          })
    if (layout.height === 'auto') {
      // Its card let go with no drop, it opens to the height it was lifted at,
      // as the room beside another closes, and stands at its card's own again.
      const full = closedFrom.current
      closedFrom.current = undefined
      slotHeight.value =
        full == null || duration === 0
          ? AUTO
          : withTiming(
              full,
              { duration, reduceMotion: ReduceMotion.Never },
              finished => {
                'worklet'
                if (finished === true) slotHeight.value = AUTO
              }
            )
    } else {
      closedFrom.current = drag.lifted
      // A slot at its card's own height closes from the height lifted.
      if (drag.lifted != null && slotHeight.value === AUTO)
        slotHeight.value = drag.lifted
      slotHeight.value = move(layout.height)
    }
    top.value = move(layout.marginTop)
    bottom.value = move(layout.marginBottom)
  }, [
    drag.lifted,
    layout.height,
    layout.marginTop,
    layout.marginBottom,
    layout.duration,
    engine,
    target,
    reduced,
    slotHeight,
    top,
    bottom
  ])
  const style = useAnimatedStyle(() => ({
    height: slotHeight.value === AUTO ? ('auto' as const) : slotHeight.value,
    marginTop: top.value,
    marginBottom: bottom.value,
    opacity: fade.value
  }))
  return (
    // A slot that starts or stops animating is a new view. A phone keeps the
    // last height Reanimated wrote on a view for as long as the view lives,
    // so the slot a fielder was dragged out of, closed to 0 while he was
    // lifted, would stay 0 tall once empty: its card would draw over it, but
    // only a sliver along its top would take a drop.
    <Animated.View
      key={layout.animated ? 'animated' : 'still'}
      // The height at rest is plain style as well, last, as what Reanimated
      // gives React stays the first height it drew: a phone's UI thread hears
      // of the shared value only after it has drawn the commit that set it.
      // One at its card's own height has no other.
      style={
        !layout.animated
          ? undefined
          : layout.outOfFlow
            ? [style, { height: atRest.current }]
            : style
      }
    >
      <View
        ref={card}
        onLayout={
          measures
            ? event => {
                setHeight(event.nativeEvent.layout.height)
              }
            : undefined
        }
        style={{
          ...rosterSlotCardStyle(layout.outOfFlow),
          opacity: layout.opacity
        }}
      >
        <Animated.View ref={measured} style={settling}>
          {children}
        </Animated.View>
      </View>
    </Animated.View>
  )
}
