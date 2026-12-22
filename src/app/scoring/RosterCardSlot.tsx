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
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useMotionPreference } from '../components/useMotionPreference'
import { useRosterGesture } from './RosterDragContext'
import type { RosterPreview } from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { type RosterTap, RosterTapContext } from './rosterTap'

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
    animated: player != null || opens,
    height: collapsed ? 0 : height,
    marginTop: preview?.edge !== 'after' ? extent : 0,
    marginBottom: preview?.edge === 'after' ? extent : 0,
    opacity: collapsed ? 0 : 1,
    duration: preview == null || reduced ? 0 : 160
  }
}

const TAP_MS = 160

/**
 * Where a slot starts from for a tap (`RosterTap`), to end where it is laid
 * out: a card that took the place of another fades in, a new slot opens too,
 * and the slot after one that closed takes back its room. A card dropped into a
 * place already there gives back `room`, what the drag opened, below it. With
 * Reduce Motion on only the fade is left.
 */
export function rosterTapStart(
  kind: RosterTap['kind'],
  height: number,
  reduced: boolean,
  room = 0
): {
  opacity?: number
  height?: number
  marginTop?: number
  marginBottom?: number
} {
  if (kind === 'fill') return reduced ? {} : { marginBottom: room }
  if (kind === 'close')
    return reduced ? {} : { marginTop: height + ROSTER_CARD_GAP }
  return kind === 'swap' || reduced ? { opacity: 0 } : { opacity: 0, height: 0 }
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
  const [height, setHeight] = useState(
    // As tall as the card it takes the place of, to go on from there.
    (lineup
      ? (taps?.heights.get(target ?? '') ?? taps?.cardHeight.current)
      : undefined) ?? 48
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
  const tap = taps?.tap
  // A slot a tap or a drop adds is first drawn where it starts from, never a
  // frame at rest.
  const [start] = useState(() =>
    tap != null && !tap.played && tap.target === target
      ? rosterTapStart(tap.kind, layout.height, reduced, taps?.room.current)
      : {}
  )
  const slotHeight = useSharedValue(start.height ?? layout.height)
  const top = useSharedValue(start.marginTop ?? 0)
  const bottom = useSharedValue(start.marginBottom ?? 0)
  const fade = useSharedValue(start.opacity ?? 1)
  /** Moved by a tap, its card not measured since. */
  const tapped = useRef(false)
  useEffect(() => {
    engine.listeners.add(setPreview)
    return () => {
      engine.listeners.delete(setPreview)
    }
  }, [engine])
  const heights = taps?.heights
  useLayoutEffect(() => {
    if (lineup && target != null) heights?.set(target, height)
  }, [heights, lineup, target, height])
  // The dragged card's own height and gap: a bench card is shorter than the
  // lineup card it takes the place of.
  const room = taps?.room
  const opened = layout.marginTop + layout.marginBottom
  useLayoutEffect(() => {
    if (lineup && room != null && opened > 0) room.current = opened
  }, [lineup, room, opened])
  // A drag settles its slots itself.
  const dragging = preview != null
  useLayoutEffect(() => {
    if (dragging) tapped.current = false
  }, [dragging])
  // Before the commit is shown, so a dropped card's new place and its slot's
  // height arrive in the same frame.
  useLayoutEffect(() => {
    // A tapped slot's own card may be a line taller than the one it guessed
    // from: it goes on to that height, its tap still moving.
    if (tapped.current) {
      tapped.current = false
      slotHeight.value = withTiming(layout.height, {
        duration: TAP_MS,
        reduceMotion: ReduceMotion.Never
      })
      return
    }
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
  // After the layout above is settled, so a tap's start stands over it.
  useLayoutEffect(() => {
    if (tap == null || tap.played || tap.target !== target) return
    tap.played = true
    tapped.current = !reduced
    const start = rosterTapStart(
      tap.kind,
      layout.height,
      reduced,
      room?.current
    )
    const run = (
      value: typeof fade,
      from: number | undefined,
      to: number
    ): void => {
      if (from == null) return
      value.value = from
      value.value = withTiming(to, {
        duration: TAP_MS,
        reduceMotion: ReduceMotion.Never
      })
    }
    run(fade, start.opacity, 1)
    run(slotHeight, start.height, layout.height)
    run(top, start.marginTop, 0)
    run(bottom, start.marginBottom, 0)
  }, [tap, target, layout.height, reduced, room, fade, slotHeight, top, bottom])
  const faded = useAnimatedStyle(() => ({ opacity: fade.value }))
  const style = useAnimatedStyle(() => ({
    height: slotHeight.value,
    marginTop: top.value,
    marginBottom: bottom.value
  }))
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
          setHeight(measured)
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
    </Animated.View>
  )
}
