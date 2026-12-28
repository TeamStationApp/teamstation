import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  ViewStyle
} from 'react-native'
import {
  type AnimatedStyle,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import {
  easeInOutCubic,
  ENTER_MS,
  REDUCED_MS,
  steadyTiming,
  useStateMotion
} from './stateMotion'

/** How long new content's layout must hold still before the page follows it. */
const STILL_MS = 100

/** What a page's scroller last said of itself. */
interface Page {
  /** How far it is scrolled. */
  offset: number
  /** Its own height, and that of everything it scrolls. */
  window: number
  content: number
}

export interface HeldPage {
  /** For the `Screen` that scrolls: called with what it reports. */
  handleScroll: (event: {
    nativeEvent: Pick<NativeScrollEvent, 'contentOffset'>
  }) => void
  handleLayout: (event: LayoutChangeEvent) => void
  handleContentSizeChange: (width: number, height: number) => void
  /** For the `Animated.View` around the content that is swapped. */
  held: {
    style: AnimatedStyle<ViewStyle>
    onLayout: (event: LayoutChangeEvent) => void
  }
  /**
   * Content has laid out inside it: which `id` it is the content of, none
   * for what only stands in while that loads, and its height.
   */
  laidOut: (id: string | undefined, height: number) => void
}

/**
 * Keeps a scrolled page where it is while the content at its end is swapped
 * for that of another `id` (`ui-state-animation`). Between the two the page
 * would be shorter than its window, and its scroller would go back to the
 * top in one frame. What holds the content keeps its height from the change
 * until the new content, and whatever opened above it, has laid out. When that
 * is too short for the place scrolled to, the page eases there. Only the
 * height that moves it is eased, from where it starts to move to where its
 * scroller stops: the rest is below the window, and would use up the time.
 */
export function useHeldPage(id: string): HeldPage {
  const { reducedMotion } = useStateMotion()
  const moveMs = reducedMotion ? REDUCED_MS : ENTER_MS
  /** The least height of what holds the content; 0 while nothing is held. */
  const least = useSharedValue(0)
  const page = useRef<Page>({ offset: 0, window: 0, content: 0 })
  const height = useRef(0)
  const drawn = useRef<{ id: string | undefined; height: number }>({
    id,
    height: 0
  })
  const wanted = useRef(id)
  const holding = useRef(false)
  const still: React.RefObject<ReturnType<typeof setTimeout> | undefined> =
    useRef(undefined)

  const letGo = useCallback((): void => {
    holding.current = false
    const { offset, window, content } = page.current
    const others = content - height.current
    // As high as the page needs to stay where it is, and no higher.
    const from = Math.min(
      height.current,
      Math.ceil(window + Math.max(offset, 0) - others)
    )
    // No lower than leaves it at its top: past that nothing moves.
    const to = Math.max(drawn.current.height, Math.floor(window - others))
    if (to >= from) {
      least.value = 0
      return
    }
    least.value = from
    least.value = steadyTiming(
      to,
      { duration: moveMs, easing: easeInOutCubic },
      finished => {
        'worklet'
        if (finished === true) least.value = 0
      }
    )
  }, [least, moveMs])

  const settle = useCallback((): void => {
    clearTimeout(still.current)
    if (holding.current && drawn.current.id === wanted.current)
      still.current = setTimeout(letGo, STILL_MS)
  }, [letGo])

  // Before the change is painted: the old content only starts to leave.
  useLayoutEffect(() => {
    if (wanted.current === id) return
    wanted.current = id
    holding.current = true
    least.value = height.current
    // Changed back before the old content had gone, it is not laid out again.
    settle()
  }, [id, least, settle])
  useEffect(
    () => () => {
      clearTimeout(still.current)
    },
    []
  )

  const handleScroll = useCallback<HeldPage['handleScroll']>(
    ({ nativeEvent }) => {
      page.current.offset = nativeEvent.contentOffset.y
    },
    []
  )
  const handleLayout = useCallback(
    ({ nativeEvent }: LayoutChangeEvent): void => {
      page.current.window = nativeEvent.layout.height
    },
    []
  )
  const handleContentSizeChange = useCallback(
    (_width: number, content: number): void => {
      page.current.content = content
      // While it is held, only what is above it can have changed: an error
      // that opens there is still growing.
      if (holding.current) settle()
    },
    [settle]
  )
  const onHeldLayout = useCallback(
    ({ nativeEvent }: LayoutChangeEvent): void => {
      height.current = nativeEvent.layout.height
    },
    []
  )
  const laidOut = useCallback<HeldPage['laidOut']>(
    (of, laid) => {
      drawn.current = { id: of, height: laid }
      settle()
    },
    [settle]
  )
  const style = useAnimatedStyle(() => ({ minHeight: least.value }))
  return {
    handleScroll,
    handleLayout,
    handleContentSizeChange,
    held: { style, onLayout: onHeldLayout },
    laidOut
  }
}
