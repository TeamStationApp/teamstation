import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Platform, type View } from 'react-native'

import {
  type AnchorElement,
  type AnchorScroller,
  holdScrollAnchor
} from '../components/scrollAnchor'
import { holdScrollAnchoring } from '../components/scrollAnchoring'
import { ENTER_MS, STALL_MS } from '../components/stateMotion'
import type { RosterPageScroll } from '../scoring/RosterDragContext'

/** The draft page's own scroll element on the web, where it can be held. */
export function pageScroller(page: RosterPageScroll): HTMLElement | null {
  if (Platform.OS !== 'web' || typeof ResizeObserver === 'undefined')
    return null
  const view = page.scrollProps.ref.current as unknown as {
    getScrollableNode?: () => HTMLElement | null
  } | null
  return view?.getScrollableNode?.() ?? null
}

/** `holdScrollAnchor` with the browser's own observer and timer. */
export const holdAnchor = (
  scroller: AnchorScroller,
  anchor: AnchorElement,
  how: { ms: number; share?: number }
): (() => void) =>
  holdScrollAnchor(
    scroller,
    anchor,
    how,
    onResize => {
      const observer = new ResizeObserver(onResize)
      return {
        observe: target => {
          observer.observe(target as Element)
        },
        disconnect: () => {
          observer.disconnect()
        }
      }
    },
    (run, after) => {
      const timer = setTimeout(run, after)
      return () => {
        clearTimeout(timer)
      }
    }
  )

/** What a pick changes above the pool: the turn with the commands, the card. */
const ABOVE = [
  '[data-testid="draft-started-block"]',
  '[data-testid="draft-your-turn-motion"]'
]
const ROW = '[data-testid^="draft-pool-row-"]'
const TABLE = '[data-testid="draft-pool-table"]'

/** As long as the blocks a change eases may take on a slow page. */
const HOLD_MS = ENTER_MS + STALL_MS

/**
 * On the web, has one thing alone decide where a scrolled page stands while a
 * change of a started board (`version`) eases the blocks above its pool. The
 * browser keeps the first thing on the screen still, and takes another as the
 * blocks at the top edge close: half-way through, the rows below would stop
 * and go back. So while one of those blocks is on the screen the page keeps
 * its offset, and the rows go straight to their places; with all of them
 * past the top edge, the pool stays where it is. Once the pool's first row (or
 * an empty pool) is past it too, the page is left to the browser, which holds
 * the row there.
 */
export function useBoardPlace(
  page: RosterPageScroll,
  pool: React.RefObject<React.ComponentRef<typeof View> | null>,
  version: number | undefined
): void {
  const was = useRef(version)
  const release = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    const before = was.current
    was.current = version
    if (before === undefined || version === undefined || before === version)
      return
    const scroller = pageScroller(page)
    const node = pool.current as unknown as HTMLElement | null
    if (scroller == null || node == null) return
    release.current?.()
    release.current = undefined
    const edge = scroller.getBoundingClientRect().top
    const shows = (css: string): boolean => {
      const block = scroller.querySelector(css)
      return block != null && block.getBoundingClientRect().bottom > edge
    }
    const flows = ABOVE.some(shows)
    if (!flows && !shows(scroller.querySelector(ROW) == null ? TABLE : ROW))
      return
    const goOn = holdScrollAnchoring(scroller)
    const letGo = flows
      ? undefined
      : holdAnchor(scroller, node, { ms: HOLD_MS })
    const timer = setTimeout(() => {
      release.current?.()
    }, HOLD_MS)
    release.current = () => {
      release.current = undefined
      clearTimeout(timer)
      letGo?.()
      goOn()
    }
    // Only a new board holds it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])
  useEffect(
    () => () => {
      release.current?.()
    },
    []
  )
}
