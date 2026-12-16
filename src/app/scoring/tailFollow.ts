import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ScrollView, ScrollViewProps } from 'react-native'

import { AT_END, type PinnedHead } from '../components/pinnedHead'

/**
 * A scroll that follows its newest line, like the tail of a file: content
 * pegged to the bottom (the caller's `flexGrow: 1, justifyContent:
 * 'flex-end'`), scrolled smoothly to its end whenever it grows. A reader
 * who scrolls up stops the following; scrolling back to the bottom, or
 * `resume`, starts it again.
 */
export interface TailFollow {
  ref: React.RefObject<React.ComponentRef<typeof ScrollView> | null>
  /** False while the reader has scrolled up, away from the newest line. */
  following: boolean
  /** Scroll to the end, animated, and follow again. */
  resume: () => void
  /** Follow again from the top of new content, without scrolling: a new source. */
  reset: () => void
  scrollProps: Pick<
    ScrollViewProps,
    | 'onContentSizeChange'
    | 'onLayout'
    | 'onScroll'
    | 'onScrollBeginDrag'
    | 'scrollEventThrottle'
  >
}

/** Where a scroll left the page, and where it was before. */
export interface ScrollPosition {
  /** The offset now, and at the scroll before. */
  y: number
  lastY: number
  /** The height that shows, and the height there is to scroll through. */
  viewport: number
  content: number
}

/**
 * The rule a tail follows by: a scroll that reaches the end (within
 * `AT_END`) follows, one that moves up stops following, and any other —
 * down, short of the end — leaves it as it was.
 */
export function followAfterScroll(
  following: boolean,
  at: ScrollPosition
): boolean {
  if (at.y + at.viewport >= at.content - AT_END) return true
  if (at.y < at.lastY - 1) return false
  return following
}

export function useTailFollow(): TailFollow {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const following = useRef(true)
  const lastOffset = useRef(0)
  const [paused, setPaused] = useState(false)
  const follow = useCallback((): void => {
    if (following.current) ref.current?.scrollToEnd({ animated: true })
  }, [])
  const resume = useCallback((): void => {
    following.current = true
    setPaused(false)
    ref.current?.scrollToEnd({ animated: true })
  }, [])
  const reset = useCallback((): void => {
    following.current = true
    lastOffset.current = 0
    setPaused(false)
  }, [])
  const scrollProps = useMemo<TailFollow['scrollProps']>(
    () => ({
      onContentSizeChange: follow,
      onLayout: follow,
      scrollEventThrottle: 16,
      onScrollBeginDrag: () => {
        following.current = false
        setPaused(true)
      },
      onScroll: event => {
        const { contentOffset, contentSize, layoutMeasurement } =
          event.nativeEvent
        const y = contentOffset.y
        // Covers mouse-wheel scrolling on web as well as native drags.
        const next = followAfterScroll(following.current, {
          y,
          lastY: lastOffset.current,
          viewport: layoutMeasurement.height,
          content: contentSize.height
        })
        if (next !== following.current) {
          following.current = next
          setPaused(!next)
        }
        lastOffset.current = y
      }
    }),
    [follow]
  )
  return { ref, following: !paused, resume, reset, scrollProps }
}

/** What `usePageTailFollow` hands back. */
export interface PageTailFollow {
  /** False while the reader has scrolled up, away from the newest line. */
  following: boolean
  /** Scroll to the end, animated, and follow again. */
  resume: () => void
  /**
   * A finger on the page: the screen's `onScrollBeginDrag`. Stops following
   * unless the page was last told to be at its end, where a drag that stays
   * there (a bounce, or a page too short to scroll) reports nothing more.
   */
  pause: () => void
  /**
   * Stop following wherever the page is: the viewer opened a line to read.
   * Held until the page moves: a report from where it stands is no scroll.
   */
  stop: () => void
  /** For the pinned head's options: where the page is, after each scroll. */
  onPosition: (at: { y: number; end: number }) => void
  /** For the pinned head's options: no room kept below a page at its end. */
  followEnd: boolean
  /**
   * For the pinned head's options: `followEnd` as it is this moment, so a
   * scroll up stops the following before the screen draws again.
   */
  followsEnd: () => boolean
}

/**
 * A tail for a page the screen's pinned head scrolls rather than a scroll
 * view of its own: the Plays tab on a game in progress. `pinned` is read
 * when it is needed, since the head is made after this hook, from the
 * `onPosition` and `followEnd` it hands back. While `enabled` and
 * following, the head keeps the page at its end as the content grows
 * (`followEnd`); a drag (`pause`) away from the end, or a scroll up, stops
 * it; reaching the end by hand, or `resume`, starts it again. Disabled, it
 * forgets where the page was and follows again, so the page is followed
 * from the start each time it is enabled.
 */
export function usePageTailFollow(options: {
  pinned: React.RefObject<PinnedHead | null>
  enabled: boolean
}): PageTailFollow {
  const { pinned, enabled } = options
  const [following, setFollowing] = useState(true)
  const followingNow = useRef(true)
  const enabledNow = useRef(enabled)
  enabledNow.current = enabled
  /** Where the page was last told to be. */
  const last = useRef<{ y: number; end: number } | undefined>(undefined)
  /**
   * Where the page stood when the viewer opened a line (`stop`): a report
   * from there is not a scroll, even at what was the end before the line
   * grew, so it does not start following again until the page moves.
   */
  const stoppedAt = useRef<number | undefined>(undefined)

  const set = useCallback((next: boolean): void => {
    if (followingNow.current === next) return
    followingNow.current = next
    setFollowing(next)
  }, [])
  const resume = useCallback((): void => {
    stoppedAt.current = undefined
    set(true)
    pinned.current?.scrollToEnd(true)
  }, [pinned, set])
  const pause = useCallback((): void => {
    if (!enabledNow.current) return
    const at = last.current
    // A drag that moves the page up from its end reports that it did.
    if (at != null && at.y >= at.end - AT_END) return
    set(false)
  }, [set])
  const stop = useCallback((): void => {
    if (!enabledNow.current) return
    stoppedAt.current = last.current?.y
    set(false)
  }, [set])
  useEffect(() => {
    if (enabled) return
    last.current = undefined
    stoppedAt.current = undefined
    set(true)
  }, [enabled, set])
  const onPosition = useCallback(
    (at: { y: number; end: number }): void => {
      const before = last.current?.y ?? at.y
      last.current = at
      if (!enabledNow.current) return
      const held = stoppedAt.current
      if (held != null && Math.abs(at.y - held) <= 1) return
      stoppedAt.current = undefined
      set(
        followAfterScroll(followingNow.current, {
          y: at.y,
          lastY: before,
          viewport: 0,
          content: at.end
        })
      )
    },
    [set]
  )
  const followsEnd = useCallback(
    (): boolean => enabledNow.current && followingNow.current,
    []
  )
  return {
    following,
    resume,
    pause,
    stop,
    onPosition,
    followEnd: enabled && following,
    followsEnd
  }
}
