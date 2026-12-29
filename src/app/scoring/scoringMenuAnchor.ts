import { type RefObject, useLayoutEffect, useState } from 'react'

/** The space between a web scoring menu and the deck under it. */
export const MENU_GAP = 8
/**
 * Where a web scoring menu opens. It is laid out from the scorer's box, which
 * may end above the window's foot and moves with Safari's toolbar: its bottom
 * is `bottom` above the scorer's, which puts it MENU_GAP above the deck's top,
 * as the native menus are, and `height` is the scorer's. The deck and the
 * scorer move together, so neither number changes as they do. The edges are in
 * viewport pixels, as the scorer spans the window's width: the deck's, which
 * are inside the field column, so no menu reaches a side column, and the
 * trigger button's.
 */
export interface MenuAnchor {
  bottom: number
  height: number
  deckLeft: number
  deckRight: number
  triggerLeft: number
  triggerRight: number
}

/** The scorer's top and foot in the window, whose own stand in without one. */
function scorerOf(node: Element): { top: number; bottom: number } {
  const { top, bottom } = node
    .closest('[data-testid="baseball-screen"]')
    ?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
  return { top, bottom }
}

/**
 * A distance in the scorer without what is left of a hundredth of a pixel: two
 * boxes read while the scorer moves give the same number as at rest.
 */
const settled = (distance: number): number => Math.round(distance * 100) / 100

/** The top of a row in the window once its panel (`MenuPanel`) has grown. */
export function settledTop(row: HTMLElement): number {
  const look = row.offsetParent ?? row.parentElement!
  return (
    look.parentElement!.getBoundingClientRect().top +
    look.clientTop +
    row.offsetTop -
    look.scrollTop
  )
}

/**
 * The top of a menu's row in the scorer once its panel has grown, which is
 * where its submenu is laid out from. Both are read at once, since the scorer
 * may be moving: a row that has not moved in it always gives the same number.
 */
export function topInScorer(row: HTMLElement): number {
  return settled(settledTop(row) - scorerOf(row).top)
}

export function menuAnchor(
  trigger: HTMLElement | null
): MenuAnchor | undefined {
  const deck = trigger?.closest('[data-testid="scoring-deck"]')
  if (trigger == null || deck == null) return undefined
  const rect = deck.getBoundingClientRect()
  const button = trigger.getBoundingClientRect()
  const scorer = scorerOf(deck)
  return {
    bottom: settled(scorer.bottom - rect.top + MENU_GAP),
    height: settled(scorer.bottom - scorer.top),
    deckLeft: rect.left,
    deckRight: rect.right,
    triggerLeft: button.left,
    triggerRight: button.right
  }
}

function sameAnchor(
  one: MenuAnchor | undefined,
  other: MenuAnchor | undefined
): boolean {
  if (one == null || other == null) return one === other
  return (
    one.bottom === other.bottom &&
    one.height === other.height &&
    one.deckLeft === other.deckLeft &&
    one.deckRight === other.deckRight &&
    one.triggerLeft === other.triggerLeft &&
    one.triggerRight === other.triggerRight
  )
}

/**
 * Measures the deck under `trigger` while `open`, again on each resize;
 * undefined while closed or outside a deck, where a menu keeps its fixed
 * placement. The anchor stays the same object until a number in it changes, so
 * Safari's toolbar, which moves deck and scorer alike, draws no menu again.
 */
export function useMenuAnchor(
  open: boolean,
  trigger: RefObject<HTMLElement | null>
): MenuAnchor | undefined {
  const [anchor, setAnchor] = useState<MenuAnchor>()
  useLayoutEffect(() => {
    if (!open) {
      setAnchor(undefined)
      return
    }
    const measure = (): void => {
      const next = menuAnchor(trigger.current)
      setAnchor(previous => (sameAnchor(previous, next) ? previous : next))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('resize', measure)
    }
  }, [open, trigger])
  return anchor
}
