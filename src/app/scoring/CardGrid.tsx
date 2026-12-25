import React, { useLayoutEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from '../components/presenceMotion'
import { useLeaving } from '../components/Reveal'
import { RosterGoingContext, useListMoves } from './RosterDragContext'
import { ROSTER_CARD_GAP, rosterGridColumns } from './rosterLayout'
import { SettledList } from './SettledList'
import { MOVE, placeIn } from './useSettledCards'

/** The ids, as one array for as long as they are the same in the same order. */
export function useSameIds(ids: readonly number[]): readonly number[] {
  const last = useRef(ids)
  if (
    last.current.length !== ids.length ||
    last.current.some((id, at) => id !== ids[at])
  )
    last.current = ids
  return last.current
}

/**
 * Cards in two wrapping columns, as on the Defense tab, where one card more or
 * less sends every card after it to another cell. So nothing in it grows: a card
 * that comes fades in at its cell, and one that goes fades out where it
 * stood, out of the flow, under the others as they ease to their new cells.
 * After a drop (`atOnce`) only the dropped card comes or goes at once: the
 * drag held no cell open for it, so the others still have to move.
 */
export function CardGrid({
  ids,
  atOnce,
  gap = ROSTER_CARD_GAP,
  cardWidth,
  testID,
  children
}: {
  ids: readonly number[]
  atOnce: boolean
  gap?: number
  /** Each card's width; by default half the grid's, less the gap. */
  cardWidth?: '48%'
  testID?: string
  children: (id: number) => React.ReactNode
}): React.ReactElement {
  const { entries, gone } = useLeaving(useSameIds(ids), String, atOnce)
  useListMoves(ids.join(), MOVE.duration, false)
  const grid = useRef<React.ComponentRef<typeof View>>(null)
  const [width, setWidth] = useState(0)
  // Before the first frame, so the cards are not seen to change width.
  useLayoutEffect(() => {
    const node = grid.current as unknown as HTMLElement | null
    const measured = node?.getBoundingClientRect?.().width ?? 0
    if (measured > 0) setWidth(measured)
  }, [])
  // Cards that a new width moves are at their places at once, but not while
  // they ease to new cells: a scrollbar that comes or goes with them would
  // otherwise end their move.
  const cells = entries.map(({ key }) => key).join()
  const placed = useRef({ cells, at: -Infinity })
  useLayoutEffect(() => {
    if (placed.current.cells !== cells)
      placed.current = { cells, at: performance.now() }
  }, [cells])
  const settledAt = useRef(width)
  const resized =
    settledAt.current !== width &&
    performance.now() - placed.current.at > MOVE.duration
  useLayoutEffect(() => {
    settledAt.current = width
  }, [width])
  return (
    <SettledList atOnce={resized}>
      <View
        ref={grid}
        testID={testID}
        onLayout={event => {
          setWidth(event.nativeEvent.layout.width)
        }}
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          columnGap: gap,
          rowGap: gap
        }}
      >
        {entries.map(({ key, item, shown, fresh }) => (
          <RosterGoingContext.Provider key={key} value={!shown}>
            <GridCard
              grid={grid}
              shown={shown}
              fresh={fresh}
              // Two columns of the grid's measured width; nearly half until
              // it is measured.
              width={
                cardWidth ??
                (width > 0 ? rosterGridColumns(width, 0, gap)[0].width : '47%')
              }
              onGone={() => {
                gone(key)
              }}
            >
              {shown ? children(item) : null}
            </GridCard>
          </RosterGoingContext.Provider>
        ))}
      </View>
    </SettledList>
  )
}

// Fades alone, which Reduce Motion keeps; not `FADE_IN` and `FADE_OUT`, for
// the reason `Swapped` gives.
const COME = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const GO = { ...COME, duration: 120 }

function GridCard({
  grid,
  shown,
  fresh,
  width,
  onGone,
  children
}: {
  grid: React.RefObject<React.ComponentRef<typeof View> | null>
  shown: boolean
  fresh: boolean
  width: number | '47%' | '48%'
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  const cell = useRef<React.ComponentRef<typeof View>>(null)
  const kept = useRef(children)
  // The cell it held, read as it goes, before this change is laid out.
  const held = useRef<{ x: number; y: number } | undefined>(undefined)
  if (shown) {
    kept.current = children
    held.current = undefined
  } else held.current ??= placeIn(cell.current, grid.current) ?? { x: 0, y: 0 }
  const opacity = useSharedValue(fresh ? 0 : 1)
  const ended = useRef(onGone)
  ended.current = onGone
  const left = useRef(() => {
    ended.current()
  }).current
  useLayoutEffect(() => {
    if (shown) opacity.value = withTiming(1, COME)
    else
      opacity.value = withTiming(0, GO, done => {
        if (done === true) scheduleOnRN(left)
      })
  }, [shown, opacity, left])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      ref={cell}
      collapsable={false}
      aria-hidden={!shown}
      style={[
        { width },
        !shown && {
          position: 'absolute',
          left: held.current?.x,
          top: held.current?.y,
          zIndex: -1,
          pointerEvents: 'none'
        },
        faded
      ]}
    >
      {shown ? children : kept.current}
    </Animated.View>
  )
}
