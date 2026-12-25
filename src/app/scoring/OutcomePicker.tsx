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
import { scoringMenuPanel, scoringMenuRow } from './scoringMenuWebStyle'
import { useEdgeScroll, useListTouch } from './useEdgeScroll'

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
 * time. Each panel grows from what opened it and shrinks back there
 * (`MenuPanel`). One too tall for the window scrolls: by a swipe or the wheel,
 * and under a drag held near an end of it (`useEdgeScroll`).
 */
export function OutcomePicker({
  disabled,
  contactKind = 'swing',
  hasRunners = true,
  doublePlays = [],
  onChoose,
  onDoublePlay,
  onActive,
  onPanels
}: OutcomePickerProps): React.ReactElement {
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
  /** Where the row of each submenu opened was, and its panel's top beside it. */
  const [places, setPlaces] = useState<
    Record<string, { row: number; top: number }>
  >({})
  // Any panel is still on the screen: its last few frames outlast the menu.
  const [drawn, setDrawn] = useState(false)
  if (mode != null && !drawn) setDrawn(true)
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
  /** Opens it, telling the screen of the menu and its panels at once. */
  const open = (how: 'tap' | 'drag'): void => {
    setMode(how)
    onActive(true)
    tell(true)
  }
  /**
   * Takes that back when it closes before a panel was drawn (a flick whose
   * move and release come together): no panel will leave to say so.
   */
  const neverDrawn = useCallback((): void => {
    if (!up.current) tell(false)
  }, [tell])
  useEffect(() => neverDrawn, [neverDrawn])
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
  /** The row a drag last lit. */
  const lit = useRef('')
  const grace = useRef(aimGrace()).current
  useEffect(() => grace.clear, [grace])
  const main = useRef<HTMLDivElement>(null)
  const submenuPanels = useRef(new Map<string, HTMLDivElement>())
  /** The open submenu's panel, at the place and size it settles at. */
  const outRect = (): DOMRect | undefined =>
    submenu == null
      ? undefined
      : submenuPanels.current.get(submenu)?.getBoundingClientRect()
  // Over the deck, as the native menu is: right-aligned with this button, its
  // submenu to its left, both inside the deck's width and so the field column.
  const anchor = useMenuAnchor(drawn, trigger)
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
  const submenuTop = submenu == null ? undefined : places[submenu]?.top
  useLayoutEffect(() => {
    if (submenu == null) return
    const measure = (): void => {
      const height =
        submenuPanels.current.get(submenu)?.getBoundingClientRect().height ??
        SCORING_MENU.outPanelHeight
      setPlaces(all => {
        const { row, top } = all[submenu]
        const fits = Math.max(
          12,
          Math.min(top, window.innerHeight - menuBottom - height)
        )
        return fits === top ? all : { ...all, [submenu]: { row, top: fits } }
      })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('resize', measure)
    }
  }, [submenu, submenuTop, menuBottom])
  /** Puts `value`'s submenu beside its row, as high as the deck lets it be. */
  const placeSubmenu = (value: string, item: HTMLElement): void => {
    const row = settledTop(item)
    const top = Math.max(
      12,
      Math.min(
        window.innerHeight - menuBottom - SCORING_MENU.outPanelHeight,
        row
      )
    )
    setPlaces(all => ({ ...all, [value]: { row, top } }))
  }
  const close = (): void => {
    grace.clear()
    aimFrom.current = null
    setMode(undefined)
    setSubmenu(undefined)
    setHover('')
    onActive(false)
    neverDrawn()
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
      neverDrawn()
    }
  }, [disabled, onActive, grace, neverDrawn])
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
  const panelAt = (point: Point): HTMLElement | undefined =>
    [
      submenu == null ? undefined : submenuPanels.current.get(submenu),
      main.current
    ].find(
      (panel): panel is HTMLDivElement =>
        panel != null && contains(panel.getBoundingClientRect(), point)
    )
  // The row under a point, by the places the panels settle at, so a drag
  // chooses the same while they are still growing.
  const hoverAt = (x: number, y: number): HTMLElement | undefined =>
    Array.from(
      panelAt({ x, y })?.querySelectorAll<HTMLElement>('[data-outcome]') ?? []
    ).find(row => {
      const top = settledTop(row)
      return y >= top && y < top + row.offsetHeight
    })
  const move = (event: React.PointerEvent): void => {
    const active = gesture.current
    if (disabled || active == null) return
    if (!active.drag && event.clientY < active.y - 8) {
      active.drag = true
      open('drag')
    }
    if (!active.drag) return
    dragTo({ x: event.clientX, y: event.clientY })
    scrollHeld()
  }
  const dragTo = (pointer: Point): void => {
    const movingRight = pointer.x > previousX.current + 1
    previousX.current = pointer.x
    const item = hoverAt(pointer.x, pointer.y)
    const value = item?.dataset.outcome ?? ''
    lastPointer.current = pointer
    lit.current = value
    setHover(value)
    if (parents.includes(value) && item != null) {
      grace.clear()
      aimFrom.current = pointer
      // Placed as it opens, or once its row has scrolled: each placing draws
      // every row again.
      if (submenu !== value || places[value]?.row !== settledTop(item)) {
        setSubmenu(value)
        placeSubmenu(value, item)
      }
    } else if (item != null && main.current?.contains(item) === true) {
      // Another row, crossed on the way to the open submenu, waits out the
      // grace; one the pointer rests on, or reaches heading elsewhere, closes it.
      const panel = outRect()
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
    } else if (movingRight && pointer.x >= mainLeft) {
      grace.clear()
      aimFrom.current = null
      setSubmenu(undefined)
    } else {
      grace.clear()
      // On the submenu the aim has arrived: a main row reached from there is
      // a new choice, not one crossed on the way, so it closes the submenu.
      // Its header and the space between its rows are on it too.
      const panel = outRect()
      if (panel != null && contains(panel, pointer)) aimFrom.current = null
    }
  }
  const scrollHeld = useEdgeScroll({
    held: () =>
      gesture.current?.drag === true
        ? (lastPointer.current ?? undefined)
        : undefined,
    panelAt,
    onScrolled: pointer => {
      const row = hoverAt(pointer.x, pointer.y)?.dataset.outcome ?? ''
      if (row !== lit.current) dragTo(pointer)
    }
  })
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
      style={{
        flex: 1,
        minWidth: 0,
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
          height: CONTROL_HEIGHT,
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
          else open('tap')
        }}
      >
        <ControlBackdrop kind="contact" />
        <ControlFace kind="contact" contact={contactKind} />
      </button>
      {mode != null && (
        <div
          aria-label="Dismiss outcomes"
          onClick={close}
          style={{ position: 'fixed', inset: 0, zIndex: 19 }}
        />
      )}
      {drawn && (
        <>
          <MenuPanel
            shown={mode != null}
            label={`${label} outcomes`}
            panel={main}
            // The button below it, whose right edge is its own.
            origin={`calc(100% - ${
              anchor == null
                ? 40
                : (anchor.triggerRight - anchor.triggerLeft) / 2
            }px) calc(100% + ${MENU_GAP}px)`}
            onGone={() => {
              setDrawn(false)
            }}
            style={{
              right:
                anchor == null ? 12 : window.innerWidth - anchor.triggerRight,
              // Counted from the window's foot, but laid out from the scorer's.
              bottom: `calc(${menuBottom}px - var(--scoring-viewport-offset, 0px))`,
              width: panelWidth ?? 'min(230px, 46vw)',
              maxHeight: `calc(100dvh - ${menuBottom + 12}px)`
            }}
          >
            {(mode === 'drag' ? [...outcomes].reverse() : outcomes).map(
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
                      placeSubmenu(value, event.currentTarget)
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
          </MenuPanel>
          {[OUT, DOUBLE_PLAY].map(parent => {
            const { row, top } = places[parent] ?? { row: 200, top: 200 }
            return (
              <MenuPanel
                key={parent}
                shown={mode != null && submenu === parent}
                label={
                  parent === DOUBLE_PLAY
                    ? lstrings.scoring_double_play_menu
                    : 'Batter Out options'
                }
                panel={node => {
                  if (node == null) submenuPanels.current.delete(parent)
                  else submenuPanels.current.set(parent, node)
                }}
                // Its row, level with it on its right.
                origin={`100% ${row - top + SCORING_MENU.rowHeight / 2}px`}
                style={{
                  left: outLeft,
                  top,
                  width: panelWidth ?? 'min(230px, 46vw)',
                  maxHeight: `calc(100dvh - ${menuBottom + 12}px)`
                }}
              >
                {parent === DOUBLE_PLAY ? null : <OutTypeHeader />}
                {(parent === DOUBLE_PLAY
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
              </MenuPanel>
            )
          })}
        </>
      )}
    </div>
  )
}

function contains(rect: DOMRect, point: Point): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  )
}

/** The top of a row in the window once its panel (`MenuPanel`) has grown. */
function settledTop(row: HTMLElement): number {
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
function MenuPanel({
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
