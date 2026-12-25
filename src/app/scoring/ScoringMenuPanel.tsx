import React, { type CSSProperties, type RefObject, useRef } from 'react'

import { EXIT_MS, usePresence } from '../components/stateMotion'
import { FieldMotion, FROM_NOTHING } from './FieldMotion'
import { scoringMenuPanel } from './scoringMenuWebStyle'

/**
 * One panel of a web scoring menu. Its frame rests where `frame` puts it from
 * the first frame and never scales; the panel inside grows out of `origin`,
 * where it meets its button or its row, and goes back into it. From the
 * moment `open` turns false it takes no press, `panelRef` lets go of it, so
 * no drag finds a row in it, and it is hidden from assistive technology.
 */
export function ScoringMenuPanel({
  open,
  label,
  frame,
  maxHeight,
  origin,
  panelRef,
  children
}: {
  open: boolean
  label: string
  frame: CSSProperties
  /** The tallest it is drawn; its rows scroll within it. */
  maxHeight?: string
  origin: string
  panelRef: RefObject<HTMLDivElement | null>
  children: React.ReactNode
}): React.ReactElement | null {
  const present = usePresence(open, EXIT_MS)
  const placed = useRef(frame)
  if (open) placed.current = frame
  if (!present) return null
  return (
    <div
      ref={open ? panelRef : undefined}
      role="menu"
      aria-label={label}
      aria-hidden={open ? undefined : true}
      style={{
        ...placed.current,
        position: 'fixed',
        zIndex: 20,
        pointerEvents: open ? 'auto' : 'none'
      }}
    >
      <FieldMotion
        open={open}
        from={FROM_NOTHING}
        origin={origin}
        pointerEvents="auto"
      >
        <div style={{ ...scoringMenuPanel, maxHeight, overflowY: 'auto' }}>
          {children}
        </div>
      </FieldMotion>
    </div>
  )
}

export interface RestingRect {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * Where `row` rests in `frame`, a panel's frame: its layout offset, less what
 * is scrolled, and never the box it is drawn in part-way through the panel's
 * scale.
 */
export function restingRect(row: HTMLElement, frame: HTMLElement): RestingRect {
  const { left, top } = frame.getBoundingClientRect()
  let x = left
  let y = top
  let at: Element | null = row
  while (at instanceof HTMLElement && at !== frame) {
    x += at.offsetLeft
    y += at.offsetTop
    at = at.offsetParent
    if (at instanceof HTMLElement) {
      x += at.clientLeft
      y += at.clientTop
    }
  }
  for (
    let over: HTMLElement | null = row.parentElement;
    over != null && over !== frame;
    over = over.parentElement
  ) {
    x -= over.scrollLeft
    y -= over.scrollTop
  }
  return {
    left: x,
    top: y,
    right: x + row.offsetWidth,
    bottom: y + row.offsetHeight
  }
}

/**
 * The row of an open panel at a point, of those `selector` finds, by where
 * each will rest: a drag up into a panel that is still growing meets its rows
 * from the first frame.
 */
export function rowAt(
  frames: ReadonlyArray<HTMLElement | null>,
  selector: string,
  x: number,
  y: number
): HTMLElement | undefined {
  for (const frame of frames) {
    if (frame == null) continue
    const box = frame.getBoundingClientRect()
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue
    for (const row of frame.querySelectorAll<HTMLElement>(selector)) {
      const rest = restingRect(row, frame)
      if (x >= rest.left && x <= rest.right && y >= rest.top && y < rest.bottom)
        return row
    }
  }
  return undefined
}
