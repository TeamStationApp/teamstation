import React, { useLayoutEffect, useRef } from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { type RowMotion, useRowMotion } from './presenceMotion'
import { RESIZE } from './Reveal'

/** Where something stands in the row, from the row's top left. */
interface Place {
  left: number
  top: number
}

/** On the web, where an item is laid out in its row, its slide left out. */
function placeOf(view: React.ComponentRef<typeof View> | null): Place | null {
  const node = view as unknown as HTMLElement | null
  if (Platform.OS !== 'web' || node == null) return null
  return { left: node.offsetLeft, top: node.offsetTop }
}

/** On the web, where each item is drawn in its row now, any slide included. */
function drawnIn(
  view: React.ComponentRef<typeof View> | null
): Array<Place & { node: HTMLElement }> {
  const row = view as unknown as HTMLElement | null
  if (Platform.OS !== 'web' || row == null) return []
  const at = row.getBoundingClientRect()
  return itemsOf(row, false).map(node => {
    const { left, top } = node.getBoundingClientRect()
    return { node, left: left - at.left, top: top - at.top }
  })
}

/** The row's own items, or the copies of those that left, as they fade out. */
function itemsOf(row: HTMLElement, copies: boolean): HTMLElement[] {
  return Array.from(row.children as HTMLCollectionOf<HTMLElement>).filter(
    node => (node.style.position === 'absolute') === copies
  )
}

/**
 * A wrapping row in a box that eases its height (`Reveal` with `resizes`):
 * an item that joins fades in, one that leaves fades out where it stood, and
 * the others slide to their new places as the box eases (`useRowMotion`).
 *
 * On the web Reanimated reads where an item stands from the page, as the
 * change is laid out: a sheet centred around the row has then moved with the
 * row's new height, though it is drawn at the old one again to ease from.
 * There each item slides from its place in the row instead, over the box's
 * own ease, and the copy that fades out goes where its item stood.
 */
export function SlidingRow<T>(props: {
  items: readonly T[]
  keyOf: (item: T) => string
  style?: StyleProp<ViewStyle>
  children: (item: T) => React.ReactNode
}): React.ReactElement {
  const { items, keyOf } = props
  const motion = useRowMotion(items.map(keyOf).join(' '))
  const row = useRef<React.ComponentRef<typeof View>>(null)
  // The row has changed: how it was drawn before.
  const stood = motion.layout == null ? [] : drawnIn(row.current)
  useLayoutEffect(() => {
    if (stood.length === 0) return
    const node = row.current as unknown as HTMLElement
    const left = stood.filter(item => item.node.parentElement !== node)
    if (left.length === 0) return
    // Theirs were added last, in the order they left.
    const copies = itemsOf(node, true).slice(-left.length)
    copies.forEach(({ style }, index) => {
      style.left = `${left[index].left}px`
      style.top = `${left[index].top}px`
    })
  })
  return (
    <View ref={row} style={props.style}>
      {items.map(item => (
        <SlidingItem key={keyOf(item)} motion={motion}>
          {props.children(item)}
        </SlidingItem>
      ))}
    </View>
  )
}

function SlidingItem(props: {
  motion: RowMotion
  children: React.ReactNode
}): React.ReactElement {
  const { entering, exiting, layout } = props.motion
  const web = Platform.OS === 'web'
  const view = useRef<React.ComponentRef<typeof View>>(null)
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  const sliding = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }]
  }))
  // The row has changed: where this one stood before it.
  const stood = layout == null ? null : placeOf(view.current)
  useLayoutEffect(() => {
    const now = placeOf(view.current)
    if (stood == null || now == null) return
    const from = {
      left: x.value + stood.left - now.left,
      top: y.value + stood.top - now.top
    }
    if (from.left === 0 && from.top === 0) return
    // Drawn there in this frame too: what Reanimated is given now, it draws
    // only in its next one.
    const { style } = view.current as unknown as HTMLElement
    style.transform = `translateX(${from.left}px) translateY(${from.top}px)`
    x.value = from.left
    y.value = from.top
    x.value = withTiming(0, RESIZE)
    y.value = withTiming(0, RESIZE)
  })
  return (
    <Animated.View
      ref={view}
      entering={entering}
      exiting={exiting}
      layout={web ? undefined : layout}
      style={web && sliding}
    >
      {props.children}
    </Animated.View>
  )
}
