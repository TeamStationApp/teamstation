import { useEffect, useInsertionEffect, useLayoutEffect, useRef } from 'react'
import { Platform } from 'react-native'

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
  how: { ms: number; share?: number; yields?: boolean }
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
/** What stands under everything a pick changes. */
const SETTINGS = '[data-testid="draft-settings"]'

/** The keys that scroll a page, which tells of no wheel, touch or pointer. */
const SCROLL_KEYS = new Set([
  ' ',
  'ArrowDown',
  'ArrowUp',
  'End',
  'Home',
  'PageDown',
  'PageUp'
])

/** As long as the blocks a change eases may take on a slow page. */
const HOLD_MS = ENTER_MS + STALL_MS

/**
 * On the web, has the board alone decide where a scrolled page stands while a
 * change of a started one (`version`) eases its blocks. The browser would keep
 * the first thing on the screen still, and take another as the blocks at the
 * top edge close, or none for a frame or more: half-way through, the rows
 * below would stop and go back. So while a block above the pool is on the
 * screen the page keeps its offset, and the rows go straight to their places.
 * With all of them past the top edge the pool's table stays where it is,
 * whatever Sort's row over it does; scrolled into its rows, the first of them
 * on the screen; and with the whole pool past the edge, what stands under the
 * picks.
 *
 * A scroll of the person's own ends that, and the rest of the change eases by
 * itself. The browser is told on the page's content, not on the page: that
 * has it forget what it kept still before, which it would otherwise go back
 * to at the next change of the layout, in one frame.
 *
 * It draws nothing, and comes first on the page: React changes the page's
 * blocks in their order, and a view of Sort's row that leaves reads where it
 * stands as it goes. That lays the page out, and the browser, told only
 * later, would by then have moved it after that view.
 */
export function BoardPlace({
  page,
  version
}: {
  page: RosterPageScroll
  version: number | undefined
}): null {
  const was = useRef(version)
  const release = useRef<(() => void) | undefined>(undefined)
  /** Ends the last following of a thing kept still; once ended, does nothing. */
  const letGo = useRef<(() => void) | undefined>(undefined)
  const changed = useRef(false)
  // As the change is being made, before the blocks after it are.
  useInsertionEffect(() => {
    const before = was.current
    was.current = version
    if (before === undefined || version === undefined || before === version)
      return
    const content = pageScroller(page)?.firstElementChild
    if (content == null) return
    release.current?.()
    const goOn = holdScrollAnchoring(content as HTMLElement)
    const handleKey = ({ key }: KeyboardEvent): void => {
      if (SCROLL_KEYS.has(key)) letGo.current?.()
    }
    document.addEventListener('keydown', handleKey, { capture: true })
    const timer = setTimeout(() => {
      release.current?.()
    }, HOLD_MS)
    release.current = () => {
      release.current = undefined
      clearTimeout(timer)
      document.removeEventListener('keydown', handleKey, { capture: true })
      letGo.current?.()
      goOn()
    }
    changed.current = true
  }, [version])
  useLayoutEffect(() => {
    const scroller = pageScroller(page)
    if (!changed.current || scroller == null) return
    changed.current = false
    const edge = scroller.getBoundingClientRect().top
    const shown = (css: string): Element | undefined =>
      [...scroller.querySelectorAll(css)].find(
        block => block.getBoundingClientRect().bottom > edge
      )
    if (ABOVE.some(css => shown(css) != null)) return
    const table = shown(TABLE)
    const top = table?.querySelector(ROW)?.getBoundingClientRect().top ?? edge
    const still =
      table == null
        ? scroller.querySelector(SETTINGS)
        : top < edge
          ? (shown(ROW) ?? table)
          : table
    if (still != null)
      letGo.current = holdAnchor(scroller, still, { ms: HOLD_MS, yields: true })
    // Only a new board moves it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])
  useEffect(
    () => () => {
      release.current?.()
    },
    []
  )
  return null
}
