import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { rulesOf } from '../../common/scoring/gameRules'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import type { Point } from './menuAim'
import { MenuPanel, settledTop } from './MenuPanel'
import {
  HIT_BATTER,
  MORE_GROUPS,
  moreEligibility,
  moreInputOf,
  moreShown
} from './moreActions'
import type { MoreMenuProps } from './moreMenuProps'
import { moreLabel } from './ruleLabels'
import {
  CONTROL_COLORS,
  CONTROL_HEIGHT,
  ControlBackdrop,
  ControlFace
} from './ScoringControlAppearance'
import { MENU_GAP, useMenuAnchor } from './scoringMenuAnchor'
import { SCORING_MENU, ScoringMenuLabel } from './ScoringMenuAppearance'
import { scoringMenuRow } from './scoringMenuWebStyle'
import { useEdgeScroll } from './useEdgeScroll'
import { useMenuEscape } from './useMenuEscape'

const BASE = 'Put Batter on Base'
const inputOf = moreInputOf

export function MoreMenu({
  state,
  disabled,
  onActive,
  onChoose
}: MoreMenuProps): React.ReactElement {
  const theme = useTheme()
  const rules = rulesOf(state.session).rules
  // The rows that open a submenu to their right: a hit batter's too, where
  // the rules count him a ball or a strike.
  const SUBMENUS: readonly string[] =
    rules.hitBatter === 'ballOrStrike' ? [BASE, HIT_BATTER] : [BASE]
  const [open, setOpen] = useState(false)
  /** The row whose submenu is open, if one is. */
  const [child, setChild] = useState<string>()
  const [hover, setHover] = useState<string>()
  const gesture = useRef<{
    x: number
    y: number
    id: number
    dragged: boolean
    escaped: boolean
    /** Where a drag last was, and the row it lit there. */
    at?: Point
    lit?: string
  } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const skipClick = useRef(false)
  const primaryPanel = useRef<HTMLDivElement>(null)
  const childPanels = useRef(new Map<string, HTMLDivElement>())
  /** The open submenu's panel, at the place and size it settles at. */
  const childPanel = (): HTMLDivElement | undefined =>
    child == null ? undefined : childPanels.current.get(child)
  /** Where the open submenu's row is, and its panel's top beside it. */
  const [childPlace, setChildPlace] = useState({ row: 8, top: 8 })
  // Each panel grows from what opened it and shrinks back there (`MenuPanel`):
  // the menu from this button, a submenu from its row. Any panel is still on
  // the screen while its last few frames outlast the menu.
  const [drawn, setDrawn] = useState(false)
  if (open && !drawn) setDrawn(true)
  // Over the deck, as the native menu is: left-aligned with this button, its
  // child to its right, both inside the deck's width and so the field column.
  const anchor = useMenuAnchor(drawn, trigger)
  const menuBottom = anchor?.bottom ?? SCORING_MENU.bottom
  const center =
    anchor == null ? undefined : (anchor.deckLeft + anchor.deckRight) / 2
  const panelWidth =
    anchor == null || center == null
      ? undefined
      : Math.min(300, center - MENU_GAP - anchor.triggerLeft)
  const childLeft =
    anchor == null || center == null || panelWidth == null
      ? 'calc(50vw + 8px)'
      : Math.min(
          center + MENU_GAP,
          anchor.triggerLeft + panelWidth + 2 * MENU_GAP
        )
  useLayoutEffect(() => {
    if (child == null) return
    const measure = (): void => {
      // Where its row and it will stand, not as drawn: either may still be
      // growing in.
      const item = primaryPanel.current?.querySelector<HTMLElement>(
        `[data-more="${child}"]`
      )
      const height =
        childPanels.current.get(child)?.getBoundingClientRect().height ?? 132
      if (item == null) return
      const row = settledTop(item)
      const top = Math.max(8, Math.min(row, window.innerHeight - height - 8))
      setChildPlace(place =>
        place.row === row && place.top === top ? place : { row, top }
      )
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [child])
  const close = (): void => {
    setOpen(false)
    setChild(undefined)
    setHover(undefined)
    onActive(false)
  }
  useMenuEscape(open, close, 'More')
  useEffect(() => {
    if (disabled) {
      const pointer = gesture.current?.id
      if (
        pointer != null &&
        trigger.current?.hasPointerCapture(pointer) === true
      )
        trigger.current.releasePointerCapture(pointer)
      gesture.current = null
      setOpen(false)
      setChild(undefined)
      onActive(false)
    }
  }, [disabled, onActive])
  const show = (): void => {
    if (disabled) return
    setOpen(true)
    onActive(true)
  }
  const choose = (key: string): void => {
    if (disabled) return
    const input = inputOf(key)
    if (moreEligibility(state, input.action) != null) return
    if (SUBMENUS.includes(key)) {
      setChild(value => (value === key ? undefined : key))
      return
    }
    close()
    onChoose(input)
  }
  const hit = (x: number, y: number): string | undefined =>
    document
      .elementsFromPoint(x, y)
      .map(node => node.closest<HTMLElement>('[data-more]')?.dataset.more)
      .find(value => value != null)
  const dragTo = (at: Point): void => {
    const active = gesture.current
    if (active == null) return
    const parentBounds = primaryPanel.current?.getBoundingClientRect()
    const childBounds = childPanel()?.getBoundingClientRect()
    const inRect = (r: DOMRect | undefined): boolean =>
      r != null &&
      at.x >= r.left &&
      at.x <= r.right &&
      at.y >= r.top &&
      at.y <= r.bottom
    const key = hit(at.x, at.y)
    const bridge =
      parentBounds != null &&
      childBounds != null &&
      at.x >= parentBounds.right &&
      at.x <= childBounds.left &&
      at.y >= childBounds.top &&
      at.y <= childBounds.bottom
    const approach =
      parentBounds != null &&
      at.x >= parentBounds.left &&
      at.x <= parentBounds.right &&
      at.y > parentBounds.bottom &&
      at.y <= active.y
    if (
      parentBounds != null &&
      parentBounds.width > 0 &&
      key == null &&
      !inRect(parentBounds) &&
      !inRect(childBounds) &&
      !bridge &&
      !approach
    ) {
      active.escaped = true
      close()
      return
    }
    active.at = at
    active.lit = key
    setHover(key)
    if (key != null && SUBMENUS.includes(key)) setChild(key)
    else if (parentBounds != null && at.x <= parentBounds.right)
      setChild(undefined)
  }
  // On a short window a drag held near an end of the list scrolls it.
  const scrollHeld = useEdgeScroll({
    held: () => {
      const active = gesture.current
      return active?.dragged === true && !active.escaped ? active.at : undefined
    },
    panelAt: () => primaryPanel.current,
    onScrolled: at => {
      if (hit(at.x, at.y) !== gesture.current?.lit) dragTo(at)
    }
  })
  const row = (
    label: string,
    key = label,
    subtext?: string
  ): React.ReactElement => {
    const reason = moreEligibility(state, inputOf(key).action)
    return (
      <button
        key={key}
        data-more={key}
        role="menuitem"
        aria-label={label}
        title={reason}
        onPointerEnter={() => {
          if (reason == null) setHover(key)
        }}
        onPointerLeave={() => {
          setHover(undefined)
        }}
        onFocus={() => {
          if (reason == null) setHover(key)
        }}
        onBlur={() => {
          setHover(undefined)
        }}
        disabled={reason != null}
        onClick={() => {
          choose(key)
        }}
        style={{
          ...scoringMenuRow(hover === key && reason == null),
          fontFamily: theme.regularTextFont,
          opacity: reason == null ? 1 : 0.4
        }}
      >
        <ScoringMenuLabel
          label={label}
          active={hover === key && reason == null}
          chevron={SUBMENUS.includes(key) ? 'right' : undefined}
          subtext={subtext}
        />
      </button>
    )
  }
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
        fontFamily: theme.semiBoldTextFont
      }}
      onContextMenu={event => {
        event.preventDefault()
      }}
    >
      <button
        ref={trigger}
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        style={{
          width: '100%',
          position: 'relative',
          height: CONTROL_HEIGHT,
          border: `1px solid ${open ? SCORING_MENU.accent : CONTROL_COLORS.more.border}`,
          outline: open ? `1px solid ${SCORING_MENU.accent}` : undefined,
          borderRadius: 12,
          background: CONTROL_COLORS.more.bottom,
          boxShadow: '0 4px 3px rgba(0, 0, 0, 0.4)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 0,
          color: theme.scoringControlText,
          fontFamily: theme.regularTextFont,
          fontSize: 16,
          fontWeight: 400,
          touchAction: 'none',
          opacity: disabled ? 0.5 : 1
        }}
        onPointerDown={event => {
          if (disabled || event.button !== 0) return
          // Safari may omit the compatibility click after a captured drag.
          // A fresh pointer press must not inherit that drag's click guard.
          skipClick.current = false
          gesture.current = {
            x: event.clientX,
            y: event.clientY,
            id: event.pointerId,
            dragged: false,
            escaped: false
          }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={event => {
          const active = gesture.current
          if (disabled || active == null) return
          if (active.escaped) return
          if (!active.dragged && active.y - event.clientY > 8) {
            active.dragged = true
            show()
          }
          if (!active.dragged) return
          dragTo({ x: event.clientX, y: event.clientY })
          scrollHeld()
        }}
        onPointerUp={event => {
          const active = gesture.current
          gesture.current = null
          if (disabled || active == null) return
          event.currentTarget.releasePointerCapture(event.pointerId)
          if (active.dragged) {
            skipClick.current = true
            const key = hit(event.clientX, event.clientY)
            if (!active.escaped && key != null) choose(key)
            else close()
          }
        }}
        onPointerCancel={() => {
          gesture.current = null
          close()
        }}
        onLostPointerCapture={() => {
          if (gesture.current != null) {
            gesture.current = null
            close()
          }
        }}
        onClick={() => {
          if (skipClick.current) {
            skipClick.current = false
            return
          }
          if (open) close()
          else show()
        }}
      >
        <ControlBackdrop kind="more" />
        <ControlFace kind="more" />
      </button>
      {open && (
        <button
          aria-label="Dismiss More"
          onClick={close}
          style={{
            position: 'fixed',
            inset: 0,
            border: 0,
            background: 'transparent',
            zIndex: 19
          }}
        />
      )}
      {drawn && (
        <>
          <MenuPanel
            shown={open}
            label="More scoring actions"
            panel={primaryPanel}
            // The button below it, whose left edge is its own.
            origin={`${
              anchor == null
                ? 40
                : (anchor.triggerRight - anchor.triggerLeft) / 2
            }px calc(100% + ${MENU_GAP}px)`}
            onGone={() => {
              setDrawn(false)
            }}
            style={{
              left:
                anchor?.triggerLeft ?? 'max(8px, env(safe-area-inset-left))',
              bottom: menuBottom,
              width: panelWidth ?? 'calc(50vw - 16px)',
              maxWidth: 300,
              maxHeight: `calc(100dvh - ${menuBottom + 12}px)`
            }}
          >
            {MORE_GROUPS.map(group => (
              <React.Fragment key={group.label}>
                {group.actions
                  .filter(
                    action =>
                      moreShown(state, action) &&
                      (!['Dropped Third Strike', BASE, 'Balk'].includes(
                        action
                      ) ||
                        moreEligibility(state, action) == null)
                  )
                  .map(action => row(moreLabel(action, rules), action))}
              </React.Fragment>
            ))}
          </MenuPanel>
          {SUBMENUS.map(parent => (
            <MenuPanel
              key={parent}
              shown={open && child === parent}
              label={parent === BASE ? 'Batter base' : 'Pitch hit batter'}
              panel={node => {
                if (node == null) childPanels.current.delete(parent)
                else childPanels.current.set(parent, node)
              }}
              // Its row, level with it on its left.
              origin={`0% ${
                childPlace.row - childPlace.top + SCORING_MENU.rowHeight / 2
              }px`}
              style={{
                left: childLeft,
                top: childPlace.top,
                width: panelWidth ?? 'calc(50vw - 16px)',
                maxWidth: 300
              }}
            >
              {parent === BASE
                ? ['First', 'Second', 'Third'].map((label, index) =>
                    row(label, String(index + 1))
                  )
                : [
                    row(lstrings.scoring_more_hit_ball, 'hit-ball'),
                    row(lstrings.scoring_more_hit_strike, 'hit-strike')
                  ]}
            </MenuPanel>
          ))}
        </>
      )}
    </div>
  )
}
