import React, {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { View, type ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { FadeView } from '../components/FadeView'
import { useMotionPreference } from '../components/useMotionPreference'
import { useRosterGesture } from './RosterDragContext'
import type { RosterPreview } from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'
import {
  movesListOf,
  type RosterChange,
  rosterSlotId,
  RosterTapContext
} from './rosterTap'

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
  /**
   * Whether the slot animates at all: a player's card, or a target that
   * opens a gap (a lineup row or a division row).
   */
  animated: boolean
  height: number
  marginTop: number
  marginBottom: number
  opacity: number
  /** Milliseconds to reach this layout; 0 settles it at once. */
  duration: number
}

/**
 * Where a card's slot is headed. A lifted card's slot closes; the lineup card
 * under the pointer opens one card and one gap before or after itself, and
 * the division row (`division-*`, the Season screen's and Umpire
 * requirements' Sort) one row. While
 * a drag is live the slots move over 160 ms. With no drag, at rest, after a
 * drop or a cancel, every slot settles at once: the dropped card lands in the
 * space the drag held open for it, so nothing around it moves.
 */
export function rosterSlotLayout({
  preview,
  source,
  target,
  player,
  height,
  reduced
}: {
  preview: RosterPreview | null
  source: string
  target?: string
  player?: number
  height: number
  reduced: boolean
}): RosterSlotLayout {
  const division = target?.startsWith('division-') === true
  const opens = target?.startsWith('lineup') === true || division
  const collapsed = preview?.source === source && preview.cardRect != null
  // Lineup cards stand apart by the card gap; division rows abut in their
  // card, so a division row opens its own height alone, the room it takes
  // back at the drop.
  const extent =
    preview?.target === target &&
    preview?.cardRect != null &&
    opens &&
    !collapsed
      ? preview.cardRect.height + (division ? 0 : ROSTER_CARD_GAP)
      : 0
  return {
    animated: player != null || opens || target?.startsWith('bench-') === true,
    height: collapsed ? 0 : height,
    marginTop: preview?.edge !== 'after' ? extent : 0,
    marginBottom: preview?.edge === 'after' ? extent : 0,
    opacity: collapsed ? 0 : 1,
    duration: preview == null || reduced ? 0 : 160
  }
}

/**
 * A card's height once measured. A phone rounds a moving card's edges to its
 * own pixels and reports the same height a hair apart from frame to frame:
 * that is no new height, to settle the slot for in the middle of its move.
 */
export function rosterCardHeight(held: number, measured: number): number {
  return Math.abs(measured - held) < 0.5 ? held : measured
}

/** How long a tap's and a drop's moves take. */
export const ROSTER_MOVE_MS = 160

/** Where a slot stands as a change is first drawn, on its way to its layout. */
interface RosterSlotStart {
  opacity?: number
  height?: number
  marginTop?: number
  marginBottom?: number
}

/**
 * Where the slot `id` starts from for a change (`RosterChange`), to end where
 * it is laid out: a card that took the place of another fades in, a new slot
 * opens too, and the slot after those that closed takes back their room. A
 * card dropped into a place already there gives back `opened`, the room the
 * drag made, below it. With Reduce Motion on nothing travels: a list whose
 * cards change places fades in as it now stands.
 */
export function rosterSlotStart(
  change: RosterChange | null | undefined,
  id: string | undefined,
  reduced: boolean,
  opened = 0
): RosterSlotStart | null {
  if (change == null || change.done || id == null) return null
  const move = change.moves.find(each => each.slot === id)
  if (reduced)
    return move?.kind === 'swap' || movesListOf(change, id)
      ? { opacity: 0 }
      : null
  switch (move?.kind) {
    case 'swap':
      return { opacity: 0 }
    case 'open':
      return { opacity: 0, height: 0 }
    case 'close':
      return { marginTop: move.room ?? 0 }
    case 'fill':
      return { marginBottom: opened + (move.room ?? 0) }
    default:
      return null
  }
}

/**
 * Whether the slot `id` is opening for the last change. Its list item takes
 * back the card gap as it starts, as a lifted card's does (`useRosterLifted`),
 * and gives it again as it opens: the list's own gap stands around the item
 * from the first frame, whatever the slot in it measures.
 */
export function useRosterOpening(id: string | undefined): boolean {
  const change = useContext(RosterTapContext)?.change
  const reduced = useMotionPreference(true)
  const opens =
    rosterSlotStart(change, id, reduced)?.height === 0 ? change : undefined
  const [opening, setOpening] = useState(opens)
  useLayoutEffect(() => {
    if (opens != null) setOpening(opens)
  }, [opens])
  useEffect(() => {
    if (opening == null) return
    const settled = setTimeout(() => {
      setOpening(undefined)
    }, 2 * ROSTER_MOVE_MS)
    return () => {
      clearTimeout(settled)
    }
  }, [opening])
  return opening != null
}

/** Moves a slot's value to its layout, or puts it there at once. */
function settle(
  value: SharedValue<number>,
  to: number,
  duration: number
): void {
  value.value =
    duration === 0
      ? to
      : withTiming(to, { duration, reduceMotion: ReduceMotion.Never })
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
  const [preview, setPreview] = useState<RosterPreview | null>(engine.preview)
  const taps = useContext(RosterTapContext)
  const lineup = target?.startsWith('lineup') === true
  const id = rosterSlotId(target, player)
  const [height, setHeight] = useState(
    // As tall as the card it takes the place of, to go on from there.
    (id == null ? undefined : taps?.heights.get(id)) ??
      (lineup ? taps?.cardHeight.current : undefined) ??
      48
  )
  // A tap mounts a new slot, which moves on its first frame.
  const reduced = useMotionPreference(true)
  const layout = rosterSlotLayout({
    preview,
    source,
    target,
    player,
    height,
    reduced
  })
  const change = taps?.change
  const room = taps?.room
  // A slot a change adds is first drawn where it starts from, never a frame at
  // rest.
  const [start] = useState(
    () => rosterSlotStart(change, id, reduced, room?.current) ?? {}
  )
  const slotHeight = useSharedValue(start.height ?? layout.height)
  const top = useSharedValue(start.marginTop ?? 0)
  const bottom = useSharedValue(start.marginBottom ?? 0)
  const fade = useSharedValue(start.opacity ?? 1)
  /** What stood here before the last change, fading out. */
  const [gone, setGone] = useState<{
    key: number
    was: React.ReactNode
  } | null>(null)
  const played = useRef<RosterChange | null>(null)
  /** When the slot's last move for a change ends; 0 for none. */
  const tapped = useRef(0)
  useEffect(() => {
    engine.listeners.add(setPreview)
    return () => {
      engine.listeners.delete(setPreview)
    }
  }, [engine])
  const heights = taps?.heights
  useLayoutEffect(() => {
    if (id != null) heights?.set(id, height)
  }, [heights, id, height])
  const contents = taps?.contents
  useLayoutEffect(() => {
    if (id != null) contents?.set(id, children)
  }, [contents, id, children])
  // The dragged card's own height and gap: a bench card is shorter than the
  // lineup card it takes the place of.
  const opened = layout.marginTop + layout.marginBottom
  useLayoutEffect(() => {
    if (lineup && room != null && opened > 0) room.current = opened
  }, [lineup, room, opened])
  // A drag settles its slots itself.
  const dragging = preview != null
  useLayoutEffect(() => {
    if (dragging) tapped.current = 0
  }, [dragging])
  // Before the commit is shown, so a dropped card's new place and its slot's
  // height arrive in the same frame.
  useLayoutEffect(() => {
    // A tapped slot's own card may be a line taller than the one it guessed
    // from: it goes on to that height, to be there when the others are.
    const left = Math.min(ROSTER_MOVE_MS, tapped.current - Date.now())
    settle(slotHeight, layout.height, left > 0 ? left : layout.duration)
  }, [layout.height, layout.duration, slotHeight])
  // Apart from the height, whose change leaves a closing room to close.
  useLayoutEffect(() => {
    settle(top, layout.marginTop, layout.duration)
    settle(bottom, layout.marginBottom, layout.duration)
  }, [layout.marginTop, layout.marginBottom, layout.duration, top, bottom])
  // After the layout above is settled, so a change's start stands over it.
  useLayoutEffect(() => {
    if (change == null || played.current === change) return
    const from = rosterSlotStart(change, id, reduced, room?.current)
    if (from == null) return
    played.current = change
    const move = change.moves.find(each => each.slot === id)
    tapped.current = move != null && !reduced ? Date.now() + ROSTER_MOVE_MS : 0
    const run = (
      value: typeof fade,
      start: number | undefined,
      to: number
    ): void => {
      if (start == null) return
      value.value = start
      value.value = withTiming(to, {
        duration: ROSTER_MOVE_MS,
        reduceMotion: ReduceMotion.Never
      })
    }
    run(fade, from.opacity, 1)
    run(slotHeight, from.height, layout.height)
    run(top, from.marginTop, 0)
    run(bottom, from.marginBottom, 0)
    const was = move?.was
    if (was != null) setGone(held => ({ key: (held?.key ?? 0) + 1, was }))
  }, [change, id, layout.height, reduced, room, fade, slotHeight, top, bottom])
  const faded = useAnimatedStyle(() => ({ opacity: fade.value }))
  const style = useAnimatedStyle(() => ({
    height: slotHeight.value,
    marginTop: top.value,
    marginBottom: bottom.value
  }))
  // It stays where it was as the slot it fades over takes back its room.
  const still = useAnimatedStyle(() => ({ top: -top.value }))
  const fades = taps != null
  // The same element on every move of a drag, so React stops at it: an
  // Animated.View never skips a render of its own.
  const card = useMemo((): React.ReactNode => {
    if (!fades) return children
    return <Animated.View style={faded}>{children}</Animated.View>
  }, [fades, faded, children])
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
          const measured = event.nativeEvent.layout.height
          setHeight(held => rosterCardHeight(held, measured))
          if (taps != null && lineup && player != null && measured > 0)
            taps.cardHeight.current = measured
        }}
        style={{
          ...rosterSlotCardStyle(layout.animated),
          opacity: layout.opacity
        }}
      >
        {card}
      </View>
      {gone != null && (
        <Animated.View
          pointerEvents="none"
          style={[{ position: 'absolute', left: 0, right: 0 }, still]}
        >
          <FadeView
            key={gone.key}
            shown={false}
            from={1}
            onHidden={() => {
              setGone(held => (held === gone ? null : held))
            }}
          >
            {gone.was}
          </FadeView>
        </Animated.View>
      )}
    </Animated.View>
  )
}
