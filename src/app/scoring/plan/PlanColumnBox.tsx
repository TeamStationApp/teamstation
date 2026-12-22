import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import Animated, {
  cancelAnimation,
  makeMutable,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { GamePlan } from '../../../common/gamePlan'
import { EASE_OUT } from '../../components/presenceMotion'

// It picks its motion from the viewer's setting (`reduced`), so Reanimated
// must not skip it as well.
const SIZE = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** One of the sheet's columns: an inning, or the `+` after them. */
export interface PlanColumn {
  key: string
  /** The inning's index; none for the `+`. */
  inning?: number
  /** Leaving, drawn as it last was. */
  going: boolean
  /** Its share of a column's width, once it has come or is going. */
  share?: SharedValue<number>
  /** The plan it is drawn from while it goes. */
  kept?: GamePlan
}

const PLUS = 'plus'

/** The columns as they become `innings` innings, and a `+` if `more`. */
function changed(
  columns: readonly PlanColumn[],
  innings: number,
  more: boolean,
  removed: number | undefined,
  last: GamePlan,
  newKey: () => string
): PlanColumn[] {
  const live = columns.filter(each => !each.going && each.inning != null)
  const gone = live.length - innings
  const goes = (column: PlanColumn): boolean =>
    gone > 0 &&
    column.inning != null &&
    (removed != null && gone === 1
      ? column.inning === removed
      : column.inning >= innings)
  const next: PlanColumn[] = []
  let inning = 0
  for (const column of columns) {
    if (column.key === PLUS) continue
    if (column.going) next.push(column)
    else if (goes(column))
      next.push({
        ...column,
        going: true,
        share: column.share ?? makeMutable(1),
        kept: last
      })
    else next.push({ ...column, inning: inning++ })
  }
  while (inning < innings)
    next.push({
      key: newKey(),
      inning: inning++,
      going: false,
      share: makeMutable(0)
    })
  const plus = columns.find(column => column.key === PLUS)
  if (more)
    next.push(
      plus == null
        ? { key: PLUS, going: false, share: makeMutable(0) }
        : { ...plus, going: false }
    )
  else if (plus != null)
    next.push({ ...plus, going: true, share: plus.share ?? makeMutable(1) })
  return next
}

/**
 * The sheet's columns as they come and go. An inning added comes last; one
 * deleted (`removing`, called as it is) goes from its own place, and any
 * other that is gone, from the end, as when Cancel puts a shorter plan back.
 */
export function usePlanColumns(
  plan: GamePlan,
  more: boolean
): { columns: readonly PlanColumn[]; removing: (inning: number) => void } {
  const [drawn, setDrawn] = useState(() => ({
    innings: plan.innings,
    more,
    columns: [
      ...Array.from({ length: plan.innings }, (_, inning) => ({
        key: `${inning}`,
        inning,
        going: false
      })),
      ...(more ? [{ key: PLUS, going: false }] : [])
    ] as PlanColumn[]
  }))
  const keys = useRef(0)
  const removed = useRef<number | undefined>(undefined)
  const last = useRef(plan)
  let { columns } = drawn
  if (drawn.innings !== plan.innings || drawn.more !== more) {
    columns = changed(
      columns,
      plan.innings,
      more,
      removed.current,
      last.current,
      () => `new ${keys.current++}`
    )
    setDrawn({ innings: plan.innings, more, columns })
  }
  useLayoutEffect(() => {
    last.current = plan
    removed.current = undefined
  }, [plan])
  const gone = useCallback((key: string) => {
    setDrawn(held => ({
      ...held,
      columns: held.columns.filter(each => !each.going || each.key !== key)
    }))
  }, [])
  // Where each column that has moved is headed.
  const headed = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    for (const { key, going, share } of columns) {
      const to = going ? 0 : 1
      if (share == null || headed.current.get(key) === to) continue
      headed.current.set(key, to)
      share.value = withTiming(to, SIZE, done => {
        if (done === true && to === 0) scheduleOnRN(gone, key)
      })
    }
    for (const key of [...headed.current.keys()])
      if (!columns.some(each => each.key === key)) headed.current.delete(key)
  }, [columns, gone])
  const shown = useRef(columns)
  shown.current = columns
  useLayoutEffect(
    () => () => {
      for (const { share } of shown.current)
        if (share != null) cancelAnimation(share)
    },
    []
  )
  return {
    columns,
    removing: inning => {
      removed.current = inning
    }
  }
}

/**
 * The box of one column's heading, or of one of its cells. A column there
 * from the start needs none. One that comes or goes eases between no width
 * and its content's own, so at rest it follows the window at once. With
 * Reduce Motion on it only fades, over what takes its place as it goes.
 */
export function PlanColumnBox({
  column: { share, going },
  width,
  reduced,
  children
}: {
  column: PlanColumn
  /** A whole column's width, which its content has. */
  width: number
  reduced: boolean
  children: React.ReactElement
}): React.ReactElement {
  return share == null ? (
    children
  ) : (
    <MovingBox share={share} going={going} width={width} reduced={reduced}>
      {children}
    </MovingBox>
  )
}

function MovingBox({
  share,
  going,
  width,
  reduced,
  children
}: {
  share: SharedValue<number>
  going: boolean
  width: number
  reduced: boolean
  children: React.ReactElement
}): React.ReactElement {
  const style = useAnimatedStyle(
    () =>
      share.value >= 1
        ? { width: 'auto', opacity: 1, overflow: 'visible' }
        : reduced
          ? {
              width: going ? 0 : 'auto',
              opacity: share.value,
              overflow: 'visible'
            }
          : {
              width: share.value * width,
              opacity: share.value,
              overflow: 'hidden'
            },
    [share, going, width, reduced]
  )
  return (
    <Animated.View
      aria-hidden={going}
      style={[going && { pointerEvents: 'none' }, style]}
    >
      {children}
    </Animated.View>
  )
}
