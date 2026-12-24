import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'

import type { Point } from './menuAim'
import { edgeScrolled, edgeSpeed } from './menuEdgeScroll'

export interface EdgeScrollOptions {
  /** Where a drag holds the pointer now, if one does. */
  held: () => Point | undefined
  /** The panel under a point. Its first child is the list that scrolls. */
  panelAt: (point: Point) => HTMLElement | null | undefined
  /** The list moved under a pointer that did not. */
  onScrolled: (point: Point) => void
}

/**
 * Scrolls a web menu while a drag is held near an end of it, as the phone's
 * does (`menuEdgeScroll`). Call what it returns on each move of the drag: it runs
 * on from frame to frame until the list ends or the pointer leaves the edge.
 */
export function useEdgeScroll(options: EdgeScrollOptions): () => void {
  const latest = useRef(options)
  latest.current = options
  const frame = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      if (frame.current != null) cancelAnimationFrame(frame.current)
      frame.current = undefined
    },
    []
  )
  return useCallback(() => {
    if (frame.current != null) return
    let last: number | undefined
    // The browser may round what it is given: the parts of a pixel are kept.
    let kept: { list: Element; top: number } | undefined
    const step = (now: number): void => {
      frame.current = undefined
      const { held, panelAt, onScrolled } = latest.current
      const point = held()
      const panel = point == null ? undefined : panelAt(point)
      const list = panel?.firstElementChild
      if (point == null || panel == null || list == null) return
      // The panel's box is where it settles; the list in it may still grow.
      const box = panel.getBoundingClientRect()
      const place = {
        x: box.left,
        y: box.top + panel.clientTop + list.clientTop,
        width: box.width,
        height: list.clientHeight,
        content: list.scrollHeight
      }
      const speed = edgeSpeed(place, point.x, point.y)
      if (speed === 0) return
      const from =
        kept?.list === list && Math.abs(kept.top - list.scrollTop) <= 1
          ? kept.top
          : list.scrollTop
      const elapsed = last == null ? 0 : now - last
      const top = edgeScrolled(place, from, speed, elapsed)
      last = now
      kept = { list, top }
      if (top !== from) {
        list.scrollTop = top
        onScrolled(point)
      } else if (elapsed > 0) return
      frame.current = requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
  }, [])
}

/**
 * The `touch-action` of a menu's list, which its rows inherit: a finger
 * swipes a list too tall for its place, and nothing moves under one that fits.
 */
export function useListTouch(
  list: RefObject<HTMLElement | null>
): 'pan-y' | 'none' {
  const [scrolls, setScrolls] = useState(false)
  // After every render: its rows, its place or the window may have changed.
  useLayoutEffect(() => {
    const node = list.current
    setScrolls(node != null && node.scrollHeight - node.clientHeight >= 1)
  })
  return scrolls ? 'pan-y' : 'none'
}
