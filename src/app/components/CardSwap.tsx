import React, { useRef } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

import { InPlaceFade } from './InPlaceFade'
import { useMotionPreference } from './useMotionPreference'

/**
 * A card, or a page's parts, whose size follows what it `holds`. With motion
 * on it stays the one, whose parts move. With Reduce Motion on a part that
 * came, went or resized would have the others jump (a card in the middle of
 * the screen grows from there): each change of what it holds draws a new one,
 * so it fades out as it stood and the new one fades in at its own size. What
 * is in it starts afresh then.
 */
export function CardSwap({
  holds,
  fill,
  glass,
  stays,
  style,
  children
}: {
  /** Names all of what is in it that can change its size. */
  holds: string
  /** It is as tall as the box `style` gives it (`InPlaceFade`). */
  fill?: boolean
  /** There is glass in it, such as a tab strip's pill (`InPlaceFade`). */
  glass?: boolean
  /** What is above it can move it in the same render (`InPlaceFade`). */
  stays?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const card = useRef({ holds, swaps: 0 })
  if (card.current.holds !== holds)
    card.current = { holds, swaps: card.current.swaps + (reduced ? 1 : 0) }
  return (
    <InPlaceFade
      id={String(card.current.swaps)}
      fill={fill}
      glass={glass}
      stays={stays}
      style={style}
    >
      {children}
    </InPlaceFade>
  )
}
