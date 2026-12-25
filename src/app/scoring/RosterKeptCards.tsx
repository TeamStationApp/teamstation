import React, { useContext, useLayoutEffect, useRef, useState } from 'react'
import type { DimensionValue } from 'react-native'
import Animated, {
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { Expanding, useKept } from '../components/Expanding'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  ENTER_MS,
  EXIT_MS,
  MOVE_MS,
  useStateMotion
} from '../components/stateMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { rosterSlotMs } from './RosterCardSlot'
import {
  RosterContext,
  RosterOutContext,
  useRosterHeld
} from './RosterDragContext'
import { SheetListItem } from './ScoringSheet'

/** Tells a drag group that one of its lists moves for `ms` from now. */
function useListMoves(): (ms: number) => void {
  const engine = useContext(RosterContext)
  return ms => {
    engine?.listMoves(ms)
  }
}

/**
 * The cards of one of the roster editor's lists, which come and go in motion:
 * a new one grows open, one taken away collapses, and the cards below move
 * with it. Each holds the list's gap, so a card a drag lifts closes its place
 * through it (`RosterDrag`'s `onLifted`, passed on to `children`). A card in
 * `atOnce` comes and goes with no motion: it was dropped, where the drag has
 * already made its room.
 */
export function RosterKeptCards<T>({
  items,
  keyOf,
  gap,
  atOnce,
  children
}: {
  items: readonly T[]
  keyOf: (item: T) => string
  /** The gap its container puts between two children. */
  gap: number
  atOnce?: ReadonlySet<string>
  children: (
    item: T,
    index: number,
    onLifted: (lifted: boolean) => void
  ) => React.ReactElement | null
}): React.ReactElement {
  const places = new Map(items.map((item, index) => [keyOf(item), index]))
  return (
    <>
      {useKept(items, keyOf, atOnce).map(({ key, item, open, appear }) => (
        <KeptCard key={key} open={open} appear={appear} gap={gap}>
          {onLifted =>
            open ? children(item, places.get(key) ?? 0, onLifted) : null
          }
        </KeptCard>
      ))}
    </>
  )
}

function KeptCard({
  open,
  appear,
  gap,
  children
}: {
  open: boolean
  appear: boolean
  gap: number
  children: (onLifted: (lifted: boolean) => void) => React.ReactElement | null
}): React.ReactElement {
  const [lifted, setLifted] = useState(false)
  const engine = useContext(RosterContext)
  const reduced = useMotionPreference()
  const closed = useSharedValue(0)
  const wasLifted = useRef(false)
  // The gap closes and opens with the slot of the card in it
  // (`RosterCardSlot`), at once only where a dropped card took a new place.
  useLayoutEffect(() => {
    if (wasLifted.current === lifted) return
    wasLifted.current = lifted
    const to = lifted ? -gap : 0
    closed.value =
      lifted || engine?.restores === true
        ? withTiming(to, {
            duration: rosterSlotMs(reduced),
            reduceMotion: ReduceMotion.Never
          })
        : to
  }, [closed, engine, gap, lifted, reduced])
  const room = useAnimatedStyle(() => ({ marginBottom: closed.value }))
  const moves = useRef(useListMoves()).current
  const settled = useRef(open && !appear)
  useLayoutEffect(() => {
    if (!settled.current) moves(open ? ENTER_MS : EXIT_MS)
    settled.current = false
  }, [open, moves])
  return (
    <RosterOutContext.Provider value={!open}>
      <Expanding open={open} appear={appear} gap={gap} inert style={room}>
        {children(setLifted)}
      </Expanding>
    </RosterOutContext.Provider>
  )
}

/**
 * Defense's list, two columns that wrap: a card fades in and out in its cell,
 * and the others ease to their new cells. While a card is held the cells
 * follow the drag alone.
 */
export function RosterGridCards<T>({
  items,
  keyOf,
  width,
  children
}: {
  items: readonly T[]
  keyOf: (item: T) => string
  /** A cell's width; nearly half the grid until that is measured. */
  width: DimensionValue | undefined
  children: (item: T) => React.ReactElement | null
}): React.ReactElement {
  const held = useRosterHeld()
  const moves = useRef(useListMoves()).current
  const shown = items.map(keyOf).join()
  const drawn = useRef(shown)
  useLayoutEffect(() => {
    if (drawn.current === shown) return
    drawn.current = shown
    moves(MOVE_MS)
  }, [shown, moves])
  return (
    <LayoutAnimationConfig skipEntering>
      {items.map(item => (
        <SheetListItem
          key={keyOf(item)}
          still={held || width == null}
          style={{ width: width ?? '47%' }}
        >
          {children(item)}
        </SheetListItem>
      ))}
    </LayoutAnimationConfig>
  )
}

/** The last drop on a fixed place: `count` of them, and what it did there. */
export interface RosterDropMark {
  count: number
  /** A card landed on it, rather than left it. */
  landed: boolean
}

/** The drops on the fixed places of a list, by place. */
export function useDropMarks(): {
  marks: Readonly<Record<string, RosterDropMark>>
  mark: (landed: string, left?: string) => void
} {
  const [marks, setMarks] = useState<Record<string, RosterDropMark>>({})
  return {
    marks,
    mark: (landed, left) => {
      setMarks(now => {
        const next = {
          ...now,
          [landed]: { count: (now[landed]?.count ?? 0) + 1, landed: true }
        }
        if (left != null && left !== landed)
          next[left] = { count: (now[left]?.count ?? 0) + 1, landed: false }
        return next
      })
    }
  }
}

/**
 * What stands at a fixed place: a position on the field, or a slot of a
 * locked lineup. It cross-fades to the next player. A card dropped on it is
 * drawn whole at once, and what takes the place that card was lifted from,
 * which the drag had emptied, fades in alone.
 */
export function RosterPlace({
  id,
  mark,
  children
}: {
  id: string
  mark?: RosterDropMark
  children: React.ReactNode
}): React.ReactElement {
  const motion = useStateMotion()
  return (
    <Animated.View
      key={mark?.count ?? 0}
      entering={mark?.landed === false ? motion.entering : undefined}
    >
      <StateCrossFade id={id}>{children}</StateCrossFade>
    </Animated.View>
  )
}
