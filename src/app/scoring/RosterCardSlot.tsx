import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { View, type ViewStyle } from 'react-native'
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
import { ROSTER_CARD_GAP, ROSTER_SLOT_MS } from './rosterLayout'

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
  a.extent === b.extent &&
  a.edge === b.edge &&
  a.away === b.away

/** `ROSTER_SLOT_MS`, or as briefly as a cross-fade under Reduce Motion. */
export const rosterSlotMs = (reduced: boolean): number =>
  reduced ? REDUCED_MS : ROSTER_SLOT_MS

/**
 * Where a card's slot is headed. A lifted card's slot closes; the lineup card
 * under the pointer opens one card and one gap before or after itself. While
 * a drag is live the slots move over 160 ms, or as briefly as a cross-fade
 * under Reduce Motion. With no drag, at rest or after a
 * drop, every slot settles at once: the dropped card lands in the space the
 * drag held open for it, so nothing around it moves. Where the list's places
 * stay as they were (`RosterGesture.restores`), as for a card let go with no
 * drop, the slots go back as they came.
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
    opacity: drag.collapsed ? 0 : drag.away === true ? ROSTER_AWAY_OPACITY : 1,
    duration: drag.live ? rosterSlotMs(reduced) : 0
  }
}

/** Animate layout slots while the source responder and target registrations stay mounted. */
export function RosterCardSlot({
  source,
  target,
  player,
  children
}: {
  source: string
  target?: string
  player?: number
  children: React.ReactNode
}): React.ReactElement {
  const engine = useRosterGesture()
  const [drag, setDrag] = useState(() =>
    rosterSlotDrag(engine.preview, source, target)
  )
  const shown = useRef(drag)
  const [height, setHeight] = useState(48)
  const reduced = useMotionPreference()
  const preference = useRef(reduced)
  preference.current = reduced
  const headed = rosterSlotLayoutFor(drag, { target, player, height, reduced })
  /**
   * Whether the slot still animates though its player has gone: one cleared,
   * not dragged out of it, keeps its view, so what stands there cross-fades
   * to empty.
   */
  const cleared = useRef(false)
  if (player != null) cleared.current = !drag.collapsed
  const layout = { ...headed, animated: headed.animated || cleared.current }
  /** Whether a drag has just ended that left the list's places as they were. */
  const restoring = useRef(false)
  const slotHeight = useSharedValue(layout.height)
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
        ? rosterSlotMs(reduced)
        : layout.duration
    restoring.current = false
    const move = (value: number): number =>
      duration === 0
        ? value
        : withTiming(value, {
            duration,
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
    engine,
    reduced,
    slotHeight,
    top,
    bottom
  ])
  const style = useAnimatedStyle(() => ({
    height: slotHeight.value,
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
      style={layout.animated ? style : undefined}
    >
      <View
        onLayout={event => {
          setHeight(event.nativeEvent.layout.height)
        }}
        style={{
          ...rosterSlotCardStyle(layout.animated),
          opacity: layout.opacity
        }}
      >
        {children}
      </View>
    </Animated.View>
  )
}
