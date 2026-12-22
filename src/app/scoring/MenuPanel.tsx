import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import {
  EASE_OUT_CSS,
  GROW_FROM,
  GROW_IN_MS,
  GROW_OUT_MS
} from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { scoringMenuPanel } from './scoringMenuWebStyle'
import { useListTouch } from './useEdgeScroll'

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

// The panel's blur is a layer of its own, under its look, and is there only
// while the panel stands still: moving, it would be worked out again on every
// frame. Chrome draws a layer that blurs what is behind it off the pixel grid
// once it has been scaled, and the rows' text with it, for as long as the layer
// lasts.
const { backdropFilter, WebkitBackdropFilter, ...panelLook } = scoringMenuPanel

/**
 * One panel of the web's menu. It stands at its settled place and size, which
 * is what is measured, while the look inside it grows from `origin` as it
 * fades in, and shrinks back, quicker, as it fades out; with Reduce Motion on
 * it only fades. Going, it is drawn as it last was and takes no pointer.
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
