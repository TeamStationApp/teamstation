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
 * The value a web scoring menu's panel is drawn for (`true` for a menu,
 * the row whose submenu it is for a submenu): what is asked while there is
 * one, and as it goes, the one it last had, while the panel plays its way
 * out. The panel grows from `origin` as it fades in each time a value is
 * first drawn, and shrinks back to it as it fades out once there is none,
 * by the browser's Web Animations (transform and opacity, off the main
 * thread); then it is no longer drawn. A browser without them draws it in
 * and out at once. A value asked again as it goes comes back.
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
    if (going)
      motion.finished.then(
        () => {
          if (live) setDrawn(undefined)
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
 * Where a row's top is on screen once its panel has grown in: from the
 * panel's bottom, which its grow from 'right bottom' leaves in place, and the
 * row's laid-out offset, which no transform changes. A row with no panel is
 * where it is drawn.
 */
export function settledTop(
  row: HTMLElement,
  panel: HTMLElement | null
): number {
  if (panel == null || row.offsetParent !== panel)
    return row.getBoundingClientRect().top
  return (
    panel.getBoundingClientRect().bottom -
    panel.offsetHeight +
    panel.clientTop +
    row.offsetTop -
    panel.scrollTop
  )
}
