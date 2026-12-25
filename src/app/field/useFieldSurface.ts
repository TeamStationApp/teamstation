import { useLayoutEffect, useState } from 'react'
import type { ViewStyle } from 'react-native'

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

/**
 * Keeps `--scoring-viewport-offset` on `html` at the window's scroll. On iOS
 * 27, hiding Safari's toolbar in its Top layout grows the page to the whole
 * screen and leaves the window scrolled, with the page's top behind the
 * status bar. Setting the scroll back to 0 changes only what the page reads,
 * not where Safari draws it, so the scorer moves down by the scroll instead.
 * Returns the clean-up.
 */
function followScroll(): () => void {
  const { style } = document.documentElement
  let written: number | undefined
  const read = (): void => {
    const offset = Math.max(0, window.scrollY)
    if (offset === written) return
    written = offset
    style.setProperty(OFFSET, `${offset}px`)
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
    style.removeProperty(OFFSET)
  }
}

/**
 * Fills the strip between the top of the page and the scorer, while the
 * scorer is moved down by the window's scroll, with `colour`: the scorer's
 * own box again, that much higher. With no scroll it lies under the box.
 */
export function scoringBand(colour: string): ViewStyle {
  return { boxShadow: `0 calc(-1 * var(${OFFSET}, 0px)) 0 0 ${colour}` }
}

/** Cover only this route; restore the rest of the app's viewport policy on exit. */
export function useFieldSurface(
  mode: 'field' | 'scoring' | 'contained' = 'field',
  active = true
): { root: ViewStyle; safe: ViewStyle } {
  useLayoutEffect(() => {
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
    return followScroll()
  }, [mode])
  const height =
    mode === 'scoring' ? 'var(--scoring-viewport-height, 100svh)' : '100dvh'
  return {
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
      paddingTop: 'max(8px, env(safe-area-inset-top))',
      // The gap sits beyond the home indicator's inset, as on a phone
      // (`fieldSafeArea.ts`); it is the same 8px wherever there is none.
      paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)',
      paddingLeft: 'max(8px, env(safe-area-inset-left))',
      paddingRight: 'max(8px, env(safe-area-inset-right))'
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
const SIDES = ['top', 'bottom', 'left', 'right'] as const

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
        ...SIDES.map(
          side => `padding-${side}: env(safe-area-inset-${side}, 0px)`
        )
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
