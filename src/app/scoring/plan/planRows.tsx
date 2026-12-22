import React, { type RefObject, useLayoutEffect, useRef, useState } from 'react'
import { Platform, type View, type ViewStyle } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import { useEased } from '../../components/useEased'
import {
  NO_OFFSET,
  type SettledCard,
  settledStyle,
  useSettledCards
} from '../useSettledCards'

/** One batter's move, which his name makes and his innings follow. */
export type PlanRowMove = SettledCard
/** Each row's move, by its key. */
export type PlanRowMoves = RefObject<Map<string, PlanRowMove>>

/**
 * Each batter's row key: his own, or, when he takes another's place in the
 * order as that one leaves it, the other's, so that the two cross-fade there
 * and no row moves.
 */
export function usePlanRowKeys(ids: readonly number[]): readonly string[] {
  const [held, setHeld] = useState(() => ({ ids, keys: ids.map(String) }))
  if (
    held.ids === ids ||
    (held.ids.length === ids.length &&
      held.ids.every((id, at) => id === ids[at]))
  )
    return held.keys
  const stays = new Map(
    held.ids.flatMap((id, at) =>
      ids.includes(id) ? [[id, held.keys[at]] as const] : []
    )
  )
  const used = new Set(stays.values())
  const keys = ids.map((id, at) => {
    const own = stays.get(id)
    if (own != null) return own
    const there = held.ids.at(at)
    let key = there != null && !stays.has(there) ? held.keys[at] : String(id)
    while (used.has(key)) key += '+'
    used.add(key)
    return key
  })
  setHeld({ ids, keys })
  return keys
}

/** A batter's row in the names' pane, the one the move is measured on. */
export function PlanNameRow({
  rowKey,
  moves,
  still,
  style,
  children
}: {
  rowKey: string
  moves: PlanRowMoves
  /** Dropped here just now: it is drawn in its new place at once. */
  still: boolean
  style: ViewStyle
  children: React.ReactNode
}): React.ReactElement {
  const move = useSettledCards({ still })
  // For his innings, drawn after his name in the same commit.
  moves.current.set(rowKey, move)
  const { end } = move
  useLayoutEffect(() => {
    if (still) end()
  }, [still, end])
  useLayoutEffect(() => {
    const all = moves.current
    return () => {
      all.delete(rowKey)
    }
  }, [moves, rowKey])
  return (
    <Animated.View ref={move.measured} style={[style, move.style]}>
      {children}
    </Animated.View>
  )
}

/**
 * The same batter's row in the innings' pane: it moves with his name, and is
 * dimmed while his name is dragged.
 */
export function PlanInningsRow({
  rowKey,
  moves,
  lifted,
  style,
  children
}: {
  rowKey: string
  moves: PlanRowMoves
  lifted: boolean
  style: ViewStyle
  children: React.ReactNode
}): React.ReactElement {
  const move = moves.current.get(rowKey)
  const [offset, setOffset] = useState(move?.offset ?? NO_OFFSET)
  // His name's next move starts here in the same commit: on a phone by its
  // offset, on the web by what the move wrote on the name, before Reanimated
  // draws it.
  const node = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    const name = move?.measured.current as unknown as HTMLElement | null
    const own = node.current as unknown as HTMLElement | null
    if (name == null || own == null) return
    own.style.transform = name.style.transform
    own.style.opacity = name.style.opacity
  })
  const followers = move?.followers
  useLayoutEffect(() => {
    followers?.add(setOffset)
    return () => {
      followers?.delete(setOffset)
    }
  }, [followers])
  const dim = useEased(lifted)
  const dimmed = useAnimatedStyle(() => ({ opacity: 1 - 0.65 * dim.value }))
  return (
    <Animated.View ref={node} style={settledStyle(offset, move?.easing)}>
      <Animated.View style={[style, dimmed]}>{children}</Animated.View>
    </Animated.View>
  )
}
