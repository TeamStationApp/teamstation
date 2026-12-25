import { type RefObject, useLayoutEffect, useRef, useState } from 'react'
import type { HostInstance, ViewStyle } from 'react-native'

import type { Insets } from '../platform/insets'
import { fieldPalette } from './fieldPalette'

export const glassStyle: ViewStyle & {
  backdropFilter: string
  WebkitBackdropFilter: string
} = {
  backdropFilter: 'blur(18px) saturate(150%)',
  WebkitBackdropFilter: 'blur(18px) saturate(150%)'
}

const OFFSET = '--scoring-viewport-offset'
const CARRY = '--scoring-viewport-carry'
const FOOT = '--scoring-viewport-foot'

const SIDES = ['top', 'bottom', 'left', 'right'] as const
const heldInset = (side: (typeof SIDES)[number]): string =>
  `--field-inset-${side}`
/** One side's hardware inset, or what it is held at (`slideCarrier`). */
const inset = (side: (typeof SIDES)[number]): string =>
  `var(${heldInset(side)}, env(safe-area-inset-${side}, 0px))`

// Safari slides the page over about 0.3 s as its Top toolbar hides or shows,
// but gives it the new scroll in one step as the slide begins. These follow
// that slide, a critically damped spring, as filmed on an iPhone on iOS 27.
/** The least step of the offset that is Safari's slide, in px. */
const SLIDE_STEP = 40
const SLIDE_MS = 420
/** The spring's rate, per ms. */
const SLIDE_RATE = 0.0195
/**
 * Hiding ends in a second step of the offset, about 0.33 s after the first
 * (119, then 103): the toolbar's 60 px become a pill of 44. The scorer goes
 * straight to that last place, held this much higher until the step comes.
 */
const PILL_STEP = 16
/** How long the scorer is held for a second step that does not come. */
const PILL_WAIT_MS = 600
/**
 * How long the app shell is taller as the toolbar shows, so that it does not
 * cut the buttons off while the scorer is carried up from below its place.
 * After it, what is left of the carry is less than the space under the
 * buttons. Much longer, and Safari scrolls the taller page by some 10 px.
 */
const FOOT_MS = 100

/** How much of a slide is left `ms` after it began, from 1 to 0. */
function slideLeft(ms: number): number {
  const turn = SLIDE_RATE * Math.max(0, ms)
  return (1 + turn) * Math.exp(-turn)
}

/**
 * Carries the scorer against Safari's slide, by a transform the compositor
 * runs. It runs under reduced motion too, since it is what holds the page
 * still. `step` takes each change of the offset, and whether the toolbar made
 * it; `stop` drops what is running.
 */
function slideCarrier(scorer: () => HTMLElement | null): {
  step: (from: number, to: number, toolbar: boolean) => void
  stop: () => void
} {
  const { style } = document.documentElement
  let running: Animation | undefined
  let foot: number | undefined
  let held = false
  const stop = (): void => {
    running?.cancel()
    running = undefined
    held = false
    window.clearTimeout(foot)
    for (const name of [CARRY, FOOT, ...SIDES.map(heldInset)])
      style.removeProperty(name)
  }
  const end = (): void => {
    stop()
    // An open menu and the history measure on `resize`, and the transform
    // moved the boxes they read: they measure once more, now that it is gone.
    window.dispatchEvent(new window.Event('resize'))
  }
  /**
   * As the toolbar shows, Safari gives a bottom inset of 34 px for about
   * 0.1 s, which would lift the buttons by as much. The insets keep the values
   * they have as the slide begins.
   */
  const holdInsets = (): void => {
    const probe = document.querySelector('[data-field-insets]')
    if (probe == null) return
    const now = window.getComputedStyle(probe)
    const values = SIDES.map(side => now.getPropertyValue(`padding-${side}`))
    SIDES.forEach((side, index) => {
      style.setProperty(heldInset(side), values[index])
    })
  }
  /** Starts `from` px off the scorer's place, and `hold` px above that. */
  const start = (from: number, hold: number, showing = false): void => {
    stop()
    const element = scorer()
    // Without `animate` the scorer takes the step at once.
    if (typeof element?.animate !== 'function') return
    const duration = hold === 0 ? SLIDE_MS : PILL_WAIT_MS + SLIDE_MS
    const last = duration / 15
    const frames = Array.from({ length: last + 1 }, (_, index) => {
      const ms = index * 15
      const y =
        index === last
          ? 0
          : from * slideLeft(ms) - hold * slideLeft(ms - PILL_WAIT_MS)
      return { transform: `translateY(${y}px)` }
    })
    style.setProperty(CARRY, `${Math.abs(from) + hold}px`)
    held = hold !== 0
    if (showing) {
      style.setProperty(FOOT, `${from}px`)
      foot = window.setTimeout(() => {
        style.removeProperty(FOOT)
      }, FOOT_MS)
      holdInsets()
    }
    running = element.animate(frames, duration)
    running.onfinish = end
  }
  return {
    step: (from, to, toolbar) => {
      const step = to - from
      const slides = Math.abs(step) >= SLIDE_STEP
      if (toolbar && slides && (from === 0 || to === 0))
        start(-step, to === 0 ? 0 : PILL_STEP, to === 0)
      else if (held) {
        // The second step takes the hold's place. What it differs by is eased.
        const rest = -PILL_STEP - step
        if (!slides && Math.abs(rest) >= 1) start(rest, 0)
        else end()
      }
    },
    stop
  }
}

/**
 * Keeps `--scoring-viewport-offset` on `html` at the window's scroll. On iOS
 * 27, hiding Safari's toolbar in its Top layout grows the page to the whole
 * screen and leaves the window scrolled, with the page's top behind the
 * status bar. Setting the scroll back to 0 changes only what the page reads,
 * not where Safari draws it, so the scorer moves down by the scroll instead,
 * carried against Safari's slide while `owns` says it has the viewport.
 * Returns the clean-up.
 */
function followScroll(
  scorer: () => HTMLElement | null,
  owns: () => boolean
): () => void {
  const html = document.documentElement
  const { style } = html
  const carrier = slideCarrier(scorer)
  let written: number | undefined
  let height = 0
  const read = (): void => {
    const offset = Math.max(0, window.scrollY)
    if (offset === written) return
    const from = written
    // The toolbar changes the page's height with the scroll. A keyboard does
    // not, but the height may have changed at offset 0 since the last write.
    const resized = html.clientHeight !== height
    const typing =
      document.activeElement?.matches(
        'input, textarea, [contenteditable="true"]'
      ) === true
    written = offset
    height = html.clientHeight
    style.setProperty(OFFSET, `${offset}px`)
    if (from != null) carrier.step(from, offset, resized && !typing && owns())
  }
  read()
  const targets: Array<EventTarget | null> = [window, window.visualViewport]
  for (const target of targets) {
    target?.addEventListener('resize', read)
    target?.addEventListener('scroll', read)
  }
  return () => {
    for (const target of targets) {
      target?.removeEventListener('resize', read)
      target?.removeEventListener('scroll', read)
    }
    carrier.stop()
    style.removeProperty(OFFSET)
  }
}

/**
 * Fills the strip between the top of the page and the scorer, while the
 * scorer is moved down by the window's scroll, with `colour`: the scorer's
 * own box again, that much higher. With no scroll it lies under the box.
 * While the scorer is carried against Safari's slide, the box is drawn
 * further up and further down too, so nothing shows between it and the page's
 * edges. Not at rest: it would lie over the page beneath as scoring slides.
 */
export function scoringBand(colour: string): ViewStyle {
  const carry = `var(${CARRY}, 0px)`
  return {
    boxShadow:
      `0 calc(-1 * (var(${OFFSET}, 0px) + ${carry})) 0 0 ${colour}, ` +
      `0 ${carry} 0 0 ${colour}`
  }
}

/**
 * Cover only this route; restore the rest of the app's viewport policy on
 * exit. In the scoring mode `ref` goes on the view that has the `root` style.
 */
export function useFieldSurface(
  mode: 'field' | 'scoring' | 'contained' = 'field',
  active = true
): { ref: RefObject<HostInstance | null>; root: ViewStyle; safe: ViewStyle } {
  const ref = useRef<HostInstance>(null)
  const owns = useRef(active)
  useLayoutEffect(() => {
    owns.current = active
    if (!active || mode === 'contained') return
    const html = document.documentElement
    const meta = document.querySelector('meta[name="viewport"]')
    const previous = meta?.getAttribute('content')
    const theme = document.querySelector('meta[name="theme-color"]')
    const previousTheme = theme?.getAttribute('content')
    const overflow = document.body.style.overflow
    const overscroll = html.style.overscrollBehavior
    const background = html.style.backgroundColor
    meta?.setAttribute(
      'content',
      'width=device-width, initial-scale=1, viewport-fit=cover'
    )
    document.body.style.overflow = 'hidden'
    html.style.overscrollBehavior = 'none'
    if (mode === 'scoring') {
      html.classList.add('scoring-viewport')
      html.style.backgroundColor = fieldPalette.grass
      theme?.setAttribute('content', fieldPalette.grass)
    }
    return () => {
      if (previous != null) meta?.setAttribute('content', previous)
      else meta?.removeAttribute('content')
      document.body.style.overflow = overflow
      html.style.overscrollBehavior = overscroll
      if (mode === 'scoring') {
        html.classList.remove('scoring-viewport')
        html.style.backgroundColor = background
        if (previousTheme == null) theme?.removeAttribute('content')
        else theme?.setAttribute('content', previousTheme)
      }
    }
  }, [active, mode])
  // Not only while active: the scorer stays mounted under a pushed page, and
  // slides out with it, so it keeps its place there too.
  useLayoutEffect(() => {
    if (mode !== 'scoring') return
    return followScroll(
      // On the web a view's ref is its element.
      () => ref.current as unknown as HTMLElement | null,
      () => owns.current
    )
  }, [mode])
  const height =
    mode === 'scoring' ? 'var(--scoring-viewport-height, 100svh)' : '100dvh'
  return {
    ref,
    root: {
      // Safari derives its native toolbar tint differently for a viewport-fixed
      // overlay. The scoring app shell already clips this root to 100svh.
      position: mode === 'field' ? 'fixed' : 'absolute',
      ...(mode === 'scoring'
        ? {
            backgroundColor: fieldPalette.grass,
            ...scoringBand(fieldPalette.grass),
            top: `var(${OFFSET}, 0px)`,
            left: 0,
            right: 0,
            // The menus are fixed: this lays them out from the scorer's box,
            // wherever the scroll has put it.
            contain: 'paint'
          }
        : { inset: 0 }),
      width: '100%',
      height: mode === 'contained' ? '100%' : height,
      overflow: 'hidden',
      touchAction: 'none'
    } as unknown as ViewStyle,
    safe: {
      paddingTop: `max(8px, ${inset('top')})`,
      // The gap sits beyond the home indicator's inset, as on a phone
      // (`fieldSafeArea.ts`); it is the same 8px wherever there is none.
      paddingBottom: `calc(${inset('bottom')} + 8px)`,
      paddingLeft: `max(8px, ${inset('left')})`,
      paddingRight: `max(8px, ${inset('right')})`
    }
  }
}

/**
 * While `active`, a pull down at the top of the page stays there instead of
 * becoming the browser's pull-to-refresh, which would start the app again.
 * Only the vertical axis is set, and the page scrolls as before; the value it
 * had comes back when the hook is no longer active.
 */
export function usePullContained(active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return
    const { style } = document.documentElement
    const previous = style.overscrollBehaviorY
    style.overscrollBehaviorY = 'none'
    return () => {
      style.overscrollBehaviorY = previous
    }
  }, [active])
}

const NO_INSETS: Insets = { top: 0, bottom: 0, left: 0, right: 0 }

/**
 * The hardware insets in points, as numbers: the four
 * `env(safe-area-inset-*)` values, read from a hidden probe whose padding is
 * them. They are read at once, again on the next frame, since a browser may
 * apply the `viewport-fit=cover` `useFieldSurface` has just set only after
 * that first read and need not fire `resize` for it, and again whenever the
 * window or the visual viewport resizes or the window turns. A browser
 * without insets gives zeros.
 */
export function useFieldInsets(): Insets {
  const [insets, setInsets] = useState<Insets>(NO_INSETS)
  useLayoutEffect(() => {
    const probe = document.createElement('div')
    probe.setAttribute('data-field-insets', '')
    probe.setAttribute('aria-hidden', 'true')
    // The attribute, not `style.cssText`, so the `env()` text is the
    // browser's to read even where the parser would drop it.
    probe.setAttribute(
      'style',
      [
        'position: fixed',
        'top: 0',
        'left: 0',
        'width: 0',
        'height: 0',
        'visibility: hidden',
        'pointer-events: none',
        ...SIDES.map(side => `padding-${side}: ${inset(side)}`)
      ].join('; ')
    )
    document.body.append(probe)
    const read = (): void => {
      const style = window.getComputedStyle(probe)
      const of = (value: string): number => {
        const points = Number.parseFloat(value)
        return Number.isFinite(points) ? points : 0
      }
      const next: Insets = {
        top: of(style.paddingTop),
        bottom: of(style.paddingBottom),
        left: of(style.paddingLeft),
        right: of(style.paddingRight)
      }
      setInsets(previous =>
        SIDES.every(side => previous[side] === next[side]) ? previous : next
      )
    }
    read()
    const frame = window.requestAnimationFrame(read)
    const viewport = window.visualViewport
    window.addEventListener('resize', read)
    window.addEventListener('orientationchange', read)
    viewport?.addEventListener('resize', read)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', read)
      window.removeEventListener('orientationchange', read)
      viewport?.removeEventListener('resize', read)
      probe.remove()
    }
  }, [])
  return insets
}
