import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, View, type ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useMotionPreference } from '../components/useMotionPreference'
import { useRosterGesture } from './RosterDragContext'
import type { RosterPreview } from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { useSettledCards } from './useSettledCards'

/**
 * Targets the card under the pointer opens room beside, pushing the cards
 * past it out of the way: a lineup's, and the draft's team order.
 */
const opensRoom = (target?: string): boolean =>
  target?.startsWith('lineup') === true ||
  target?.startsWith('draft-team-') === true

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

/**
 * A card's view inside its slot. In an animated slot the card is laid out out
 * of flow, so Yoga sizes it from its own content whatever height the slot is
 * animating through: in flow, a phone measures it against the slot's definite
 * height, so a lifted card measured 0, reopened to 0 after its drop and drew
 * over the card below it. The slot's own height gives the card its room. A
 * slot that does not animate keeps its card in flow and follows it.
 */
export const rosterSlotCardStyle = (animated: boolean): ViewStyle =>
  animated ? { position: 'absolute', top: 0, left: 0, right: 0 } : {}

export interface RosterSlotLayout {
  /** Whether the slot animates at all: a player's card, or a lineup target. */
  animated: boolean
  height: number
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
  /** The space opened before or after a lineup target; 0 for any other. */
  extent: number
  /** Which side the space opens, only where there is one. */
  edge?: 'before' | 'after'
}

export function rosterSlotDrag(
  preview: RosterPreview | null,
  source: string,
  target?: string
): RosterSlotDrag {
  const lineup = opensRoom(target)
  const collapsed = preview?.source === source && preview.cardRect != null
  const extent =
    preview?.target === target &&
    preview?.cardRect != null &&
    lineup &&
    !collapsed
      ? preview.cardRect.height + ROSTER_CARD_GAP
      : 0
  return {
    live: preview != null,
    collapsed,
    extent,
    ...(extent > 0 && { edge: preview?.edge })
  }
}

export const sameRosterSlotDrag = (
  a: RosterSlotDrag,
  b: RosterSlotDrag
): boolean =>
  a.live === b.live &&
  a.collapsed === b.collapsed &&
  a.extent === b.extent &&
  a.edge === b.edge

/**
 * Where a card's slot is headed. A lifted card's slot closes; the lineup card
 * under the pointer opens one card and one gap before or after itself. While
 * a drag is live the slots move over 160 ms. With no drag, at rest, after a
 * drop or a cancel, every slot settles at once: the dropped card lands in the
 * space the drag held open for it, so nothing around it moves.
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
  const lineup = opensRoom(target)
  return {
    animated: player != null || lineup,
    height: drag.collapsed ? 0 : height,
    marginTop: drag.edge !== 'after' ? drag.extent : 0,
    marginBottom: drag.edge === 'after' ? drag.extent : 0,
    opacity: drag.collapsed ? 0 : 1,
    duration: !drag.live || reduced ? 0 : 160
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
  const [height, setHeight] = useState(
    player != null && target?.startsWith('lineup') === true
      ? LINEUP_ROW_HEIGHT
      : CARD_HEIGHT
  )
  const reduced = useMotionPreference()
  const layout = rosterSlotLayoutFor(drag, { target, player, height, reduced })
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
    if (dragging) return
    const now = heightOf(card.current) ?? 0
    // Not laid out, it has none, and its slot stays as it was.
    if (now > 0) setHeight(now)
  })
  const slotHeight = useSharedValue(layout.height)
  const top = useSharedValue(0)
  const bottom = useSharedValue(0)
  // Every move of a drag publishes a preview: only what this slot draws from
  // it is kept, so a move re-renders the source and target slots alone.
  useEffect(() => {
    const listen = (preview: RosterPreview | null): void => {
      const next = rosterSlotDrag(preview, source, target)
      if (sameRosterSlotDrag(next, shown.current)) return
      shown.current = next
      setDrag(next)
    }
    listen(engine.preview)
    engine.listeners.add(listen)
    return () => {
      engine.listeners.delete(listen)
    }
  }, [engine, source, target])
  // Before the commit is shown, so a dropped card's new place and its slot's
  // height arrive in the same frame.
  useLayoutEffect(() => {
    const move = (value: number): number =>
      layout.duration === 0
        ? value
        : withTiming(value, {
            duration: layout.duration,
            reduceMotion: ReduceMotion.Never
          })
    slotHeight.value = move(layout.height)
    top.value = move(layout.marginTop)
    bottom.value = move(layout.marginBottom)
  }, [
    layout.height,
    layout.marginTop,
    layout.marginBottom,
    layout.duration,
    slotHeight,
    top,
    bottom
  ])
  const style = useAnimatedStyle(() => ({
    height: slotHeight.value,
    marginTop: top.value,
    marginBottom: bottom.value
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
      style={layout.animated ? [style, { height: atRest.current }] : undefined}
    >
      <View
        ref={card}
        onLayout={event => {
          setHeight(event.nativeEvent.layout.height)
        }}
        style={{
          ...rosterSlotCardStyle(layout.animated),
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
