import React, { createContext, useContext } from 'react'
import { type LayoutChangeEvent, Platform, View } from 'react-native'
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { webStyle } from './glass'

/** A column as drawn: its width, and how much of it is drawn. */
export interface TitleSpan {
  width: number
  share: SharedValue<number>
}

/** On the phones, how far along the `WideTable` a title is in has scrolled. */
export const TableOffset = createContext<SharedValue<number> | undefined>(
  undefined
)

/** Cuts off what is past a box and, in a browser, scrolls nothing in it. */
export const TITLE_CLIP =
  Platform.OS === 'web'
    ? webStyle({ overflow: 'clip' })
    : { overflow: 'hidden' as const }

/**
 * How far along its columns a title `wide` stands, in a table scrolled to
 * `offset`: at the table's visible edge once their own start is past it, and
 * no further than their end lets it.
 */
export function titleShift(
  offset: number,
  before: number,
  over: number,
  wide: number
): number {
  'worklet'
  return Math.max(0, Math.min(offset - before, over - wide))
}

function widthOf(spans: readonly TitleSpan[]): number {
  'worklet'
  return spans.reduce((sum, { width, share }) => sum + width * share.value, 0)
}

interface WideTableTitleProps {
  /** The columns before those the title is over. */
  before: readonly TitleSpan[]
  /** The columns it is over. */
  over: readonly TitleSpan[]
  children: React.ReactNode
}

/**
 * A title over some of the columns of a `WideTable` that is `titled`. It
 * stays in sight as the table scrolls, until their end pushes it out: sticky
 * in a browser, and moved on the animation thread on the phones, as
 * `usePinnedHead` has it. Whatever is between it and the table cuts off with
 * `TITLE_CLIP`, or a browser pins it to that instead.
 */
export function WideTableTitle(props: WideTableTitleProps): React.ReactElement {
  const offset = useContext(TableOffset)
  if (offset != null) return <MovedTitle {...props} offset={offset} />
  return <View style={PINNED}>{props.children}</View>
}

function MovedTitle({
  before,
  over,
  offset,
  children
}: WideTableTitleProps & { offset: SharedValue<number> }): React.ReactElement {
  // Until it is laid out there is no telling how far it can go.
  const wide = useSharedValue(Number.MAX_SAFE_INTEGER)
  const moved = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: titleShift(
          offset.value,
          widthOf(before),
          widthOf(over),
          wide.value
        )
      }
    ]
  }))
  return (
    <Animated.View
      onLayout={(event: LayoutChangeEvent) => {
        wide.value = event.nativeEvent.layout.width
      }}
      style={[AT_START, moved]}
    >
      {children}
    </Animated.View>
  )
}

const AT_START = { alignSelf: 'flex-start' as const, maxWidth: '100%' as const }
const PINNED = webStyle({ ...AT_START, position: 'sticky', left: 0 })
