import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'

import {
  EASE_OUT_CSS,
  GROW_FROM,
  GROW_IN_MS,
  GROW_OUT_MS
} from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import type { Point } from './menuAim'
import { settledTop } from './scoringMenuAnchor'
import { scoringMenuPanel } from './scoringMenuWebStyle'
import { useListTouch } from './useEdgeScroll'

/** What a web scoring menu keeps of its panels, from `useDrawnPanels`. */
export interface DrawnPanels {
  /** Any panel is still on the screen: its last few frames outlast the menu. */
  drawn: boolean
  /** Says the panels are up, with the menu as it opens. */
  opening: () => void
  /**
   * Takes that back when the menu closes before a panel was drawn (a flick
   * whose move and release come together): no panel will leave to say so.
   */
  neverDrawn: () => void
  /** The menu's panels have shrunk away. */
  gone: () => void
}

/**
 * Whether a web scoring menu's panels are drawn, told to the screen through
 * `onPanels`: as the menu opens, and until the last of them has left or the
 * menu is taken off the page.
 */
export function useDrawnPanels(
  shown: boolean,
  onPanels: ((drawn: boolean) => void) | undefined
): DrawnPanels {
  const [drawn, setDrawn] = useState(false)
  if (shown && !drawn) setDrawn(true)
  const report = useRef(onPanels)
  report.current = onPanels
  /** What the screen was last told, and whether a panel is up for it. */
  const told = useRef(false)
  const up = useRef(false)
  const tell = useCallback((on: boolean): void => {
    if (told.current === on) return
    told.current = on
    report.current?.(on)
  }, [])
  useEffect(() => {
    if (!drawn) return
    up.current = true
    tell(true)
    return () => {
      up.current = false
      tell(false)
    }
  }, [drawn, tell])
  const opening = useCallback((): void => {
    tell(true)
  }, [tell])
  const neverDrawn = useCallback((): void => {
    if (!up.current) tell(false)
  }, [tell])
  useEffect(() => neverDrawn, [neverDrawn])
  const gone = useCallback((): void => {
    setDrawn(false)
  }, [])
  return { drawn, opening, neverDrawn, gone }
}

/** Whether a point is on a box, its edges included. */
export function contains(rect: DOMRect, point: Point): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  )
}

/**
 * The row of `panel` under a point, by the places its rows settle at, so a
 * drag chooses the same while the panel is still growing.
 */
export function rowAt(
  panel: HTMLElement | undefined,
  { y }: Point,
  selector: string
): HTMLElement | undefined {
  return Array.from(panel?.querySelectorAll<HTMLElement>(selector) ?? []).find(
    row => {
      const top = settledTop(row)
      return y >= top && y < top + row.offsetHeight
    }
  )
}

// The panel's blur is a layer of its own, under its look, and is there only
// while the panel stands still: moving, it would be worked out again on every
// frame. Chrome draws a layer that blurs what is behind it off the pixel grid
// once it has been scaled, and the rows' text with it, for as long as the layer
// lasts.
const { backdropFilter, WebkitBackdropFilter, ...panelLook } = scoringMenuPanel

/**
 * One panel of a web scoring menu. It stands at its settled place and size,
 * which is what is measured, while the look inside it grows from `origin` as
 * it fades in, and shrinks back, quicker, as it fades out; with Reduce Motion
 * on it only fades. Going, it is drawn as it last was and takes no pointer.
 */
export function MenuPanel({
  shown,
  label,
  panel,
  origin,
  style,
  onGone,
  children
}: {
  shown: boolean
  label: string
  panel: React.Ref<HTMLDivElement>
  origin: string
  style: React.CSSProperties
  onGone?: () => void
  children: React.ReactNode
}): React.ReactElement | null {
  const reduced = useMotionPreference(true)
  const [stage, setStage] = useState<'gone' | 'coming' | 'up'>('gone')
  if (shown && stage === 'gone') setStage('coming')
  /** It has grown, and is not going. */
  const [still, setStill] = useState(false)
  if (!shown && still) setStill(false)
  const kept = useRef({ origin, style, children })
  if (shown) kept.current = { origin, style, children }
  const look = useRef<HTMLDivElement>(null)
  const touchAction = useListTouch(look)
  const ended = useRef(onGone)
  ended.current = onGone
  useLayoutEffect(() => {
    if (stage !== 'coming') return
    // Reading its layout has the browser take the small, clear style as the
    // one the transition starts from.
    look.current?.getBoundingClientRect()
    setStage('up')
  }, [stage])
  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => {
      setStill(true)
    }, GROW_IN_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [shown])
  useEffect(() => {
    if (shown || stage === 'gone') return
    const timer = setTimeout(() => {
      setStage('gone')
      ended.current?.()
    }, GROW_OUT_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [shown, stage])
  if (stage === 'gone') return null
  const up = shown && stage === 'up'
  const time = `${shown ? GROW_IN_MS : GROW_OUT_MS}ms ${EASE_OUT_CSS}`
  return (
    <div
      ref={panel}
      role={shown ? 'menu' : undefined}
      aria-label={shown ? label : undefined}
      aria-hidden={!shown}
      inert={!shown}
      style={{
        ...kept.current.style,
        position: 'fixed',
        zIndex: 20,
        display: 'flex',
        flexDirection: 'column',
        pointerEvents: shown ? undefined : 'none'
      }}
    >
      <div
        ref={look}
        style={{
          ...panelLook,
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: 0,
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          touchAction,
          transformOrigin: kept.current.origin,
          transform: up || reduced ? 'none' : `scale(${GROW_FROM})`,
          opacity: up ? 1 : 0,
          transition: `transform ${time}, opacity ${time}`
        }}
      >
        {kept.current.children}
      </div>
      {still && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: -1,
            borderRadius: panelLook.borderRadius,
            backdropFilter,
            WebkitBackdropFilter,
            pointerEvents: 'none'
          }}
        />
      )}
    </div>
  )
}
