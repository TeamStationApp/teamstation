import { useEffect, useInsertionEffect, useRef } from 'react'
import { Platform } from 'react-native'

import type { DraftBoard } from '../../common/leagueDrafts'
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

/** What stands over the pool, whose parts come and go or change their height. */
const STARTED = '[data-testid="draft-started-block"]'
const TURN = '[data-testid="draft-turn-block"]'
const COMMANDS = '[data-testid="draft-commands"]'
const CARD = '[data-testid="draft-your-turn-motion"]'
const ROW = '[data-testid^="draft-pool-row-"]'
const TABLE = '[data-testid="draft-pool-table"]'
/** The pool's list, which with no player in it has words in their place. */
const LIST = '[data-testid^="draft-pool-"][data-testid$="-rows"]'
const rowPlayer = (row: Element): string =>
  String(row.getAttribute('data-testid')).slice('draft-pool-row-'.length)
/** Its heading and its pills, which a pick or an undo below them leaves be. */
const HISTORY = '[data-testid="draft-pick-history"]'
const PILLS = HISTORY + ' [role="tablist"]'
/** What stands under everything a pick changes. */
const SETTINGS = '[data-testid="draft-settings"]'

/** The keys that scroll a page. */
const SCROLL_KEYS = new Set([
  ' ',
  'ArrowDown',
  'ArrowUp',
  'End',
  'Home',
  'PageDown',
  'PageUp'
])
const TYPED_IN = 'input, textarea, select, [contenteditable="true"]'
const PRESSED = 'button, [role="button"], [role="tab"]'

/** Whether `key`, pressed with `on` focused, scrolls the page. */
function keyScrolls(key: string, on: EventTarget | null): boolean {
  if (!SCROLL_KEYS.has(key)) return false
  if (!(on instanceof Element)) return true
  if (on.closest(TYPED_IN) != null) return key.startsWith('Page')
  return key !== ' ' || on.closest(PRESSED) == null
}

/**
 * Calls `onScroll` as the person starts to scroll the page, which a smooth
 * scroll tells of only later: a write of the offset would end it. A press, a
 * tap, a key typed in a field or a move across a wide table scrolls nothing.
 */
function watchScrolls(page: HTMLElement, onScroll: () => void): () => void {
  let from: Touch | undefined
  const handleKey = ({ key, target }: KeyboardEvent): void => {
    if (keyScrolls(key, target)) onScroll()
  }
  const handleWheel = ({ deltaY }: WheelEvent): void => {
    if (deltaY !== 0) onScroll()
  }
  const handleTouch = ({ type, touches }: TouchEvent): void => {
    const touch = touches[0]
    if (type === 'touchstart' || from === undefined) from = touch
    else if (
      Math.abs(touch.clientY - from.clientY) >
      Math.abs(touch.clientX - from.clientX)
    )
      onScroll()
  }
  // Its scrollbar is no part of what it holds.
  const handlePointer = ({ target }: PointerEvent): void => {
    if (target === page) onScroll()
  }
  const quiet = { capture: true, passive: true }
  document.addEventListener('keydown', handleKey, quiet)
  page.addEventListener('wheel', handleWheel, quiet)
  page.addEventListener('touchstart', handleTouch, quiet)
  page.addEventListener('touchmove', handleTouch, quiet)
  page.addEventListener('pointerdown', handlePointer, quiet)
  return () => {
    document.removeEventListener('keydown', handleKey, quiet)
    page.removeEventListener('wheel', handleWheel, quiet)
    page.removeEventListener('touchstart', handleTouch, quiet)
    page.removeEventListener('touchmove', handleTouch, quiet)
    page.removeEventListener('pointerdown', handlePointer, quiet)
  }
}

/** As long as the blocks a change eases may take on a slow page. */
const HOLD_MS = ENTER_MS + STALL_MS

/** What of a board tells which blocks of the page a change of it moves. */
export type PlacedBoard = Pick<
  DraftBoard,
  'version' | 'picks' | 'unavailablePlayerIds'
>

/** Who is out of the pool: picked (true), or unavailable for another reason. */
function outOf(board: PlacedBoard): Map<string, boolean> {
  const out = new Map((board.unavailablePlayerIds ?? []).map(id => [id, false]))
  for (const pick of board.picks)
    if (pick.undoneAt == null) out.set(pick.playerId, true)
  return out
}

/**
 * The point of `block` that stands at the page's top edge, `edge`, as a share
 * of its height; its top, if that is under the edge. Kept still, all that
 * changes above the block is made up for, and of a change of the block's own
 * height the part past the edge: what is below moves by what is seen of it.
 */
function pointAt(block: Element, edge: number): AnchorElement {
  const { top, height } = block.getBoundingClientRect()
  const share = top < edge ? (edge - top) / height : 0
  return {
    get isConnected() {
      return block.isConnected
    },
    getBoundingClientRect: () => {
      const now = block.getBoundingClientRect()
      return { top: now.top + share * now.height }
    }
  }
}

/** What of a scrolled page to keep still as a change of its board eases. */
function whatStays(
  page: HTMLElement,
  content: Element,
  /** Whose rows come or go. */
  moving: ReadonlySet<string>,
  /** Whether the history is there before the change and after it. */
  historyStays: boolean
): AnchorElement | undefined {
  const edge = page.getBoundingClientRect().top
  // A part of a pixel, as a page scrolled by a whole one may leave, is not seen.
  const shows = (block: Element): boolean =>
    block.getBoundingClientRect().bottom > edge + 1
  const find = (css: string): Element | undefined =>
    page.querySelector(css) ?? undefined
  const children = [...content.children]
  // The draft's name and the notices, which come before the started block.
  const over = children.slice(
    0,
    Math.max(
      children.findIndex(child => child.matches(STARTED)),
      0
    )
  )
  const above = [...over, ...[TURN, COMMANDS, CARD].map(find)].find(
    block => block != null && shows(block)
  )
  if (above != null) return pointAt(above, edge)
  const table = find(TABLE)
  const tableShows = table != null && shows(table)
  if (tableShows) {
    const first = table.querySelector(ROW) ?? table.querySelector(LIST)
    if (first == null || first.getBoundingClientRect().top >= edge) return table
    // A list that opens or shuts clips its rows, whose boxes go on below it.
    const { bottom } = table.getBoundingClientRect()
    const row = [...table.querySelectorAll(ROW)].find(
      one =>
        shows(one) &&
        one.getBoundingClientRect().top < bottom &&
        !moving.has(rowPlayer(one))
    )
    if (row != null) return row
  }
  const pills = find(PILLS)
  if (historyStays && pills != null && shows(pills)) return find(HISTORY)
  return find(SETTINGS) ?? (tableShows ? table : undefined)
}

/**
 * On the web, has the board alone decide where a scrolled page stands while a
 * change of a started one (another `version`) eases its blocks. The browser
 * would keep the first thing on the screen still, and take another as the
 * blocks at the top edge close, or none for a frame or more: half-way
 * through, the rows below would stop and go back.
 *
 * The rule: what changes past the top edge moves nothing on the screen, and
 * what changes on it moves what is below by the part that was seen. So one
 * thing keeps its place, the first on the screen as the change comes:
 * - over the pool, the block at the edge, by the point of it that stands there
 *   (`pointAt`): a card that closes with a strip of it left takes the rows up
 *   by that strip;
 * - the pool's table, whatever Sort's row over it does;
 * - scrolled into its rows, the first of them whose player does not come or
 *   go: the gap closes from above;
 * - the history's heading and pills, which are its top, so that a new pick's
 *   row opens under them;
 * - with those past the edge too, or the history coming or going, what stands
 *   under the picks: the older rows move with it, as only the first row comes
 *   or goes.
 *
 * It is chosen and measured before the change is on the page. After, a list
 * about to open already has its rows there, unseen and at their full height,
 * and of many picks at once most have taken their room.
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
  board
}: {
  page: RosterPageScroll
  /** Undefined until the draft starts. */
  board: PlacedBoard | undefined
}): null {
  const version = board?.version
  const was = useRef(version)
  const out = useRef<Map<string, boolean>>(undefined)
  /** Whose rows come or go in this change, or still do from one before it. */
  const moving = useRef(new Set<string>())
  const release = useRef<(() => void) | undefined>(undefined)
  // As the change is being made, before the blocks after it are.
  useInsertionEffect(() => {
    const before = was.current
    was.current = version
    const outBefore = out.current ?? new Map<string, boolean>()
    const outNow = board == null ? new Map<string, boolean>() : outOf(board)
    out.current = outNow
    if (before === undefined || version === undefined || before === version)
      return
    const scroller = pageScroller(page)
    const content = scroller?.firstElementChild
    if (scroller == null || content == null) return
    if (release.current == null) moving.current.clear()
    for (const id of new Set([...outBefore.keys(), ...outNow.keys()]))
      if (outBefore.get(id) !== outNow.get(id)) moving.current.add(id)
    release.current?.()
    // Before anything here lays the page out.
    const goOn = holdScrollAnchoring(content as HTMLElement)
    const historyStays = [outBefore, outNow].every(one =>
      [...one.values()].includes(true)
    )
    const still = whatStays(scroller, content, moving.current, historyStays)
    const letGo =
      still == null
        ? undefined
        : holdAnchor(scroller, still, { ms: HOLD_MS, yields: true })
    const unwatch = watchScrolls(scroller, () => letGo?.())
    const timer = setTimeout(() => {
      release.current?.()
    }, HOLD_MS)
    release.current = () => {
      release.current = undefined
      clearTimeout(timer)
      unwatch()
      letGo?.()
      goOn()
    }
    // Only a new board moves it.
  }, [version])
  useEffect(
    () => () => {
      release.current?.()
    },
    []
  )
  return null
}
