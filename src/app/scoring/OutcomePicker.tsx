import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { outcomeAvailable } from './battedBall'
import { DOUBLE_PLAYS, type DoublePlayKind } from './doublePlay'
import { aimGrace, aimsAt, type Point } from './menuAim'
import { DOUBLE_PLAY, OUT_TYPES, PRIMARY_OUTCOMES } from './outcomeChoices'
import type { OutcomePickerProps } from './outcomePickerProps'
import type { Outcome } from './scoringContract'
import {
  CONTROL_COLORS,
  CONTROL_HEIGHT,
  ControlBackdrop,
  ControlFace
} from './ScoringControlAppearance'
import { MENU_GAP, useMenuAnchor } from './scoringMenuAnchor'
import {
  OutTypeHeader,
  SCORING_MENU,
  ScoringMenuLabel
} from './ScoringMenuAppearance'
import {
  settledHeight,
  settledTop,
  useMenuPanel,
  useMenuPanels
} from './scoringMenuMotion'
import { scoringMenuPanel, scoringMenuRow } from './scoringMenuWebStyle'

export { PRIMARY_OUTCOMES }

const OUT = 'Batter Out'

function isDoublePlay(value: string): value is DoublePlayKind {
  return (DOUBLE_PLAYS as readonly string[]).includes(value)
}

/**
 * Swing in Play's or Bunt in Play's menu in the browser: a tap opens the
 * outcomes, Batter Out first and Double Play last; a press dragged up opens
 * them the other way up, nearest the finger first, and chooses on release.
 * Batter Out and Double Play each open their submenu to the left, one at a
 * time.
 */
export function OutcomePicker({
  disabled,
  contactKind = 'swing',
  hasRunners = true,
  doublePlays = [],
  onChoose,
  onDoublePlay,
  onActive,
  fill = false
}: OutcomePickerProps & {
  /** The picker is the deck's only contact control: it fills the column. */
  fill?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const label = contactKind === 'bunt' ? 'Bunt in Play' : 'Swing in Play'
  const available = (value: string): boolean =>
    (contactKind !== 'bunt' || value !== 'Home Run') &&
    outcomeAvailable(value, hasRunners)
  const doubles = doublePlays.length > 0 && onDoublePlay != null
  /** The rows that open a submenu: Batter Out, and Double Play when offered. */
  const parents: readonly string[] = doubles ? [OUT, DOUBLE_PLAY] : [OUT]
  const outcomes: string[] = [
    ...PRIMARY_OUTCOMES.filter(value => available(value)),
    ...(doubles ? [DOUBLE_PLAY] : [])
  ]
  const trigger = useRef<HTMLButtonElement>(null)
  const [mode, setMode] = useState<'tap' | 'drag'>()
  /** The row whose submenu is open, if one is. */
  const [submenu, setSubmenu] = useState<string>()
  const [hover, setHover] = useState('')
  const [submenuTop, setSubmenuTop] = useState(200)
  const gesture = useRef<{ pointer: number; y: number; drag: boolean } | null>(
    null
  )
  const suppressClick = useRef(false)
  const previousX = useRef(0)
  // Where a drag last was on the row that opened the submenu, and the grace
  // it has to reach the submenu across other rows (a diagonal to an out type
  // or a double play crosses them).
  const aimFrom = useRef<Point | null>(null)
  const lastPointer = useRef<Point | null>(null)
  const grace = useRef(aimGrace()).current
  useEffect(() => grace.clear, [grace])
  const main = useRef<HTMLDivElement>(null)
  const outPanel = useRef<HTMLDivElement>(null)
  // The menu grows from this button as it opens, and its submenu from its
  // row; each shrinks back as it closes, drawn as it last was. A submenu
  // another takes the place of shrinks back to its own row as that one grows.
  const modeDrawn = useMenuPanel(mode, main, 'right bottom')
  const submenus = useMenuPanels(submenu, submenuTop, outPanel, 'right top')
  // Over the deck, as the native menu is: right-aligned with this button, its
  // submenu to its left, both inside the deck's width and so the field column.
  // Kept as the menu goes, so it shrinks back where it stood.
  const anchor = useMenuAnchor(modeDrawn != null, trigger)
  const menuBottom = anchor?.bottom ?? SCORING_MENU.bottom
  const panelWidth =
    anchor == null
      ? undefined
      : Math.min(
          230,
          window.innerWidth * 0.46,
          anchor.triggerRight - anchor.deckLeft
        )
  const mainLeft =
    anchor == null || panelWidth == null
      ? window.innerWidth / 2
      : anchor.triggerRight - panelWidth
  const outLeft =
    anchor == null || panelWidth == null
      ? 12
      : Math.max(anchor.deckLeft, mainLeft - MENU_GAP - panelWidth)
  useLayoutEffect(() => {
    if (submenu == null) return
    const measure = (): void => {
      // Its height once grown, not as drawn: it is still growing in.
      const height =
        outPanel.current == null
          ? SCORING_MENU.outPanelHeight
          : settledHeight(outPanel.current)
      setSubmenuTop(top =>
        Math.max(12, Math.min(top, window.innerHeight - menuBottom - height))
      )
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('resize', measure)
    }
  }, [submenu, submenuTop, menuBottom])
  const close = (): void => {
    grace.clear()
    aimFrom.current = null
    setMode(undefined)
    setSubmenu(undefined)
    setHover('')
    onActive(false)
    trigger.current?.focus()
  }
  useEffect(() => {
    if (disabled) {
      const pointer = gesture.current?.pointer
      if (
        pointer != null &&
        trigger.current?.hasPointerCapture(pointer) === true
      )
        trigger.current.releasePointerCapture(pointer)
      gesture.current = null
      // Torn down as close() does: no aim, and no close left pending.
      grace.clear()
      aimFrom.current = null
      setMode(undefined)
      setSubmenu(undefined)
      setHover('')
      onActive(false)
    }
  }, [disabled, onActive, grace])
  const select = (value: string): void => {
    if (disabled) return
    if (isDoublePlay(value)) {
      if (!doubles || !doublePlays.some(row => row.key === value)) return
      close()
      onDoublePlay?.(value)
      return
    }
    if (parents.includes(value)) {
      setSubmenu(previous => (previous === value ? undefined : value))
      return
    }
    if (!available(value)) return
    close()
    onChoose(value as Outcome)
  }
  const hoverAt = (x: number, y: number): HTMLElement | undefined => {
    return (
      document
        .elementsFromPoint(x, y)
        .map(node => node.closest<HTMLElement>('[data-outcome]'))
        .find(node => node != null) ?? undefined
    )
  }
  const move = (event: React.PointerEvent): void => {
    const active = gesture.current
    if (disabled || active == null) return
    if (!active.drag && event.clientY < active.y - 8) {
      active.drag = true
      setMode('drag')
      onActive(true)
    }
    if (!active.drag) return
    const movingRight = event.clientX > previousX.current + 1
    previousX.current = event.clientX
    const item = hoverAt(event.clientX, event.clientY)
    const value = item?.dataset.outcome ?? ''
    const pointer = { x: event.clientX, y: event.clientY }
    lastPointer.current = pointer
    setHover(value)
    if (parents.includes(value) && item != null) {
      grace.clear()
      aimFrom.current = pointer
      setSubmenu(value)
      setSubmenuTop(
        Math.max(
          12,
          Math.min(
            window.innerHeight - menuBottom - SCORING_MENU.outPanelHeight,
            settledTop(item, main.current)
          )
        )
      )
    } else if (item != null && main.current?.contains(item) === true) {
      // Another row, crossed on the way to the open submenu, waits out the
      // grace; one the pointer rests on, or reaches heading elsewhere, closes it.
      const panel = outPanel.current?.getBoundingClientRect()
      if (
        aimFrom.current != null &&
        panel != null &&
        aimsAt(aimFrom.current, pointer, {
          x: panel.right,
          top: panel.top,
          bottom: panel.bottom
        })
      )
        grace.rest(() => {
          const at = lastPointer.current
          const resting = at == null ? undefined : hoverAt(at.x, at.y)
          if (
            resting != null &&
            main.current?.contains(resting) === true &&
            !parents.includes(resting.dataset.outcome ?? '')
          ) {
            aimFrom.current = null
            setSubmenu(undefined)
          }
        })
      else {
        grace.clear()
        aimFrom.current = null
        setSubmenu(undefined)
      }
    } else if (movingRight && event.clientX >= mainLeft) {
      grace.clear()
      aimFrom.current = null
      setSubmenu(undefined)
    } else {
      grace.clear()
      // On the submenu the aim has arrived: a main row reached from there is
      // a new choice, not one crossed on the way, so it closes the submenu.
      // Its header and the space between its rows are on it too.
      const panel = outPanel.current?.getBoundingClientRect()
      if (
        panel != null &&
        pointer.x >= panel.left &&
        pointer.x <= panel.right &&
        pointer.y >= panel.top &&
        pointer.y <= panel.bottom
      )
        aimFrom.current = null
    }
  }
  const release = (
    event: React.PointerEvent<HTMLDivElement>,
    cancel: boolean
  ): void => {
    const active = gesture.current
    gesture.current = null
    if (!disabled && active?.drag === true) {
      suppressClick.current = true
      const item = cancel ? undefined : hoverAt(event.clientX, event.clientY)
      const value = item?.dataset.outcome
      close()
      if (value == null || parents.includes(value)) {
        // Released on nothing, or on a row that only opens a submenu.
      } else if (isDoublePlay(value)) {
        if (doubles && doublePlays.some(row => row.key === value))
          onDoublePlay?.(value)
      } else if (available(value)) onChoose(value as Outcome)
    }
    const capture = event.target as HTMLElement
    if (capture.hasPointerCapture(event.pointerId))
      capture.releasePointerCapture(event.pointerId)
  }
  const buttonStyle: React.CSSProperties = {
    minHeight: 44,
    border: 0,
    borderRadius: theme.rem(theme.radiusRem),
    padding: '9px 12px',
    color: theme.primaryTextColor,
    background: theme.backgroundColor,
    fontFamily: theme.semiBoldTextFont,
    fontWeight: 700,
    fontSize: 16.8,
    cursor: 'pointer',
    touchAction: 'none',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none'
  }
  return (
    <div
      data-fill={fill ? 'true' : undefined}
      style={{
        flex: 1,
        minWidth: 0,
        ...(fill ? { display: 'flex', flexDirection: 'column' } : {}),
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none'
      }}
      onContextMenu={event => {
        event.preventDefault()
      }}
      onPointerMove={move}
      onPointerUp={event => {
        release(event, false)
      }}
      onPointerCancel={event => {
        release(event, true)
      }}
      onLostPointerCapture={() => {
        if (gesture.current?.drag === true) close()
        gesture.current = null
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') close()
      }}
    >
      <button
        ref={trigger}
        aria-label={label}
        title="Tap for outcomes or drag up to choose"
        disabled={disabled}
        style={{
          ...buttonStyle,
          background: CONTROL_COLORS.contact.bottom,
          border: `1px solid ${CONTROL_COLORS.contact.border}`,
          borderRadius: 12,
          boxShadow: '0 4px 3px rgba(0, 0, 0, 0.4)',
          color: '#ffffff',
          position: 'relative',
          padding: '0 3px',
          width: '100%',
          height: fill ? '100%' : CONTROL_HEIGHT,
          opacity: disabled ? 0.5 : 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: theme.regularTextFont,
          fontSize: 16,
          fontWeight: 400
        }}
        onPointerDown={event => {
          if (disabled || event.button !== 0) return
          previousX.current = event.clientX
          suppressClick.current = false
          gesture.current = {
            pointer: event.pointerId,
            y: event.clientY,
            drag: false
          }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onClick={() => {
          if (disabled) return
          if (suppressClick.current) {
            suppressClick.current = false
            return
          }
          if (mode != null) close()
          else {
            setMode('tap')
            onActive(true)
          }
        }}
      >
        <ControlBackdrop kind="contact" />
        <ControlFace kind="contact" contact={contactKind} />
      </button>
      {modeDrawn != null && (
        <>
          {mode != null && (
            <div
              aria-label="Dismiss outcomes"
              onClick={close}
              style={{ position: 'fixed', inset: 0, zIndex: 19 }}
            />
          )}
          <div
            ref={main}
            role="menu"
            aria-label={`${label} outcomes`}
            aria-hidden={mode == null}
            style={{
              ...scoringMenuPanel,
              pointerEvents: mode == null ? 'none' : undefined,
              position: 'fixed',
              zIndex: 20,
              right:
                anchor == null ? 12 : window.innerWidth - anchor.triggerRight,
              bottom: menuBottom,
              width: panelWidth ?? 'min(230px, 46vw)',
              display: 'flex',
              flexDirection: 'column',
              gap: 0,
              maxHeight: `calc(100dvh - ${menuBottom + 12}px)`,
              overflowY: 'auto'
            }}
          >
            {(modeDrawn === 'drag' ? [...outcomes].reverse() : outcomes).map(
              value => (
                <button
                  role="menuitem"
                  data-outcome={value}
                  key={value}
                  aria-label={value}
                  onPointerEnter={() => {
                    setHover(value)
                  }}
                  onPointerLeave={() => {
                    setHover('')
                  }}
                  onFocus={() => {
                    setHover(value)
                  }}
                  onBlur={() => {
                    setHover('')
                  }}
                  style={{
                    ...scoringMenuRow(hover === value)
                  }}
                  onClick={event => {
                    if (parents.includes(value))
                      setSubmenuTop(
                        Math.max(
                          12,
                          Math.min(
                            window.innerHeight -
                              menuBottom -
                              SCORING_MENU.outPanelHeight,
                            settledTop(event.currentTarget, main.current)
                          )
                        )
                      )
                    select(value)
                  }}
                >
                  <ScoringMenuLabel
                    label={
                      value === DOUBLE_PLAY
                        ? lstrings.scoring_double_play
                        : value
                    }
                    active={hover === value}
                    chevron={parents.includes(value) ? 'left' : undefined}
                  />
                </button>
              )
            )}
          </div>
          {submenus.map(drawn => (
            <div
              key={drawn.value}
              role="menu"
              aria-label={
                drawn.value === DOUBLE_PLAY
                  ? lstrings.scoring_double_play_menu
                  : 'Batter Out options'
              }
              aria-hidden={drawn.going}
              ref={drawn.ref}
              style={{
                ...scoringMenuPanel,
                pointerEvents: drawn.going ? 'none' : undefined,
                position: 'fixed',
                zIndex: 20,
                left: outLeft,
                top: drawn.place,
                maxHeight: `calc(100dvh - ${menuBottom + 12}px)`,
                overflowY: 'auto',
                width: panelWidth ?? 'min(230px, 46vw)',
                display: 'flex',
                flexDirection: 'column',
                gap: 0
              }}
            >
              {drawn.value === DOUBLE_PLAY ? null : <OutTypeHeader />}
              {(drawn.value === DOUBLE_PLAY
                ? doublePlays
                : OUT_TYPES.map(value => ({
                    key: value,
                    label: value,
                    subtext: undefined,
                    bases: undefined
                  }))
              ).map(item => (
                <button
                  role="menuitem"
                  key={item.key}
                  data-outcome={item.key}
                  aria-label={item.label}
                  onPointerEnter={() => {
                    setHover(item.key)
                  }}
                  onPointerLeave={() => {
                    setHover('')
                  }}
                  onFocus={() => {
                    setHover(item.key)
                  }}
                  onBlur={() => {
                    setHover('')
                  }}
                  style={{
                    ...scoringMenuRow(hover === item.key)
                  }}
                  onClick={() => {
                    if (disabled) return
                    select(item.key)
                  }}
                >
                  <ScoringMenuLabel
                    label={item.label}
                    subtext={item.subtext}
                    bases={item.bases}
                    active={hover === item.key}
                  />
                </button>
              ))}
            </div>
          ))}
        </>
      )}
    </div>
  )
}
