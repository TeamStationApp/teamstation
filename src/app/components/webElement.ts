/**
 * What the app's motion reads and sets of the element a view is in the
 * browser. Named here because the files that use it are in the phone's program
 * too, which has no DOM; there a view answers only `getBoundingClientRect` and
 * `offsetParent`.
 */
export interface WebElement {
  offsetParent: unknown
  offsetTop: number
  offsetLeft: number
  offsetWidth: number
  offsetHeight: number
  parentElement: WebElement | null
  style: {
    height: string
    opacity: string
    overflow: string
    transform: string
    width: string
  }
  getBoundingClientRect: () => WebRect
  addEventListener: AsksForPresses
  removeEventListener: AsksForPresses
}

/** Where an element is drawn. */
export interface WebRect {
  top: number
  left: number
  width: number
  height: number
}

/** A press or a click, as far as the app's motion needs it. */
export interface WebPress {
  /** How many presses made it; none for a keyboard's click. */
  detail: number
  preventDefault: () => void
  stopPropagation: () => void
}

type AsksForPresses = (
  name: 'pointerdown' | 'click',
  listener: (event: WebPress) => void,
  capture: boolean
) => void
