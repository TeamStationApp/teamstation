import { type RefObject, useLayoutEffect, useState } from 'react'

/** How long a web scoring menu's panel takes to come, and to go: less. */
export const MENU_IN_MS = 160
export const MENU_OUT_MS = 120

/** `EASE_OUT`'s curve: the app's ease to a stop. */
const EASING = 'cubic-bezier(0.2, 0.9, 0.3, 1)'

/** Whether the viewer asked the browser for less motion. */
function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * A panel's way in: it grows from `origin` (the button or row that opened
 * it) as it fades in; with Reduce Motion on it only fades, where it stands.
 * Its way out is the same, shorter, the other way.
 */
function frames(coming: boolean): Keyframe[] {
  const shut = reducedMotion()
    ? { opacity: 0 }
    : { opacity: 0, transform: 'scale(0.92)' }
  const open = { opacity: 1, transform: 'none' }
  return coming ? [shut, open] : [open, shut]
}

/**
 * Draws a panel that has just grown in afresh. Chrome keeps drawing a
 * panel whose transform has stopped from the layer it grew in, its text a
 * fraction of a pixel off where it lies in a panel that never moved; taken
 * out of the layout and put back in one task, the panel gets a new layer
 * and nothing is painted between. Its focus and scroll are kept.
 */
function redraw(node: HTMLElement): void {
  const focused =
    document.activeElement instanceof HTMLElement &&
    node.contains(document.activeElement)
      ? document.activeElement
      : undefined
  const { scrollTop } = node
  const { display } = node.style
  node.style.display = 'none'
  // Asked for its box, the browser lays it out without it now.
  node.getBoundingClientRect()
  node.style.display = display
  node.scrollTop = scrollTop
  focused?.focus({ preventScroll: true })
}

/**
 * The value a web scoring menu's panel is drawn for (`true` for a menu,
 * the row whose submenu it is for a submenu): what is asked while there is
 * one, and as it goes, the one it last had, while the panel plays its way
 * out. The panel grows from `origin` as it fades in each time a value is
 * first drawn, and shrinks back to it as it fades out once there is none,
 * by the browser's Web Animations (transform and opacity, off the main
 * thread); then it is no longer drawn. Once in, it stands as if it had
 * never moved. A browser without them draws it in and out at once. A value
 * asked again as it goes comes back.
 */
export function useMenuPanel<T>(
  value: T | undefined,
  panel: RefObject<HTMLElement | null>,
  origin: string
): T | undefined {
  const [drawn, setDrawn] = useState(value)
  if (value !== undefined && value !== drawn) setDrawn(value)
  const going = value === undefined && drawn !== undefined
  useLayoutEffect(() => {
    const node = panel.current
    if (drawn === undefined) return
    if (node == null || typeof node.animate !== 'function') {
      if (going) setDrawn(undefined)
      return
    }
    node.style.transformOrigin = origin
    const motion = node.animate(frames(!going), {
      duration: going ? MENU_OUT_MS : MENU_IN_MS,
      easing: EASING,
      fill: going ? 'forwards' : 'backwards'
    })
    let live = true
    motion.finished.then(
      () => {
        if (!live) return
        if (going) setDrawn(undefined)
        else redraw(node)
      },
      () => undefined
    )
    return () => {
      live = false
      motion.cancel()
    }
  }, [drawn, going, origin, panel])
  return drawn
}

/**
 * The scale a panel is drawn at: below 1 while it grows in or shrinks
 * out, 1 once it stands.
 */
function drawnScale(panel: HTMLElement): number {
  const matrix = /^matrix\(([^)]*)\)$/.exec(
    window.getComputedStyle(panel).transform
  )
  const scale = matrix == null ? 1 : Number(matrix[1].split(',')[3])
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/** A panel's height once it has grown in, while it is still growing. */
export function settledHeight(panel: HTMLElement): number {
  return panel.getBoundingClientRect().height / drawnScale(panel)
}

/**
 * Where a row's top is on screen once its panel has grown in: the panel
 * grows from its bottom ('right bottom'), which stays where it is, so the
 * row's distance from it is drawn at the panel's scale. A row outside a
 * panel, or in one that stands, is where it is drawn.
 */
export function settledTop(
  row: HTMLElement,
  panel: HTMLElement | null
): number {
  const top = row.getBoundingClientRect().top
  if (panel?.contains(row) !== true) return top
  const scale = drawnScale(panel)
  if (scale === 1) return top
  const bottom = panel.getBoundingClientRect().bottom
  return bottom - (bottom - top) / scale
}
