import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { rulesOf } from '../../common/scoring/gameRules'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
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
import {
  settledHeight,
  settledTop,
  useMenuPanel,
  useMenuPanels
} from './scoringMenuMotion'
import { scoringMenuPanel, scoringMenuRow } from './scoringMenuWebStyle'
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
  } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const skipClick = useRef(false)
  const primaryPanel = useRef<HTMLDivElement>(null)
  const childPanel = useRef<HTMLDivElement>(null)
  const [childTop, setChildTop] = useState(8)
  // The menu grows from this button as it opens, and its submenu from its
  // row; each shrinks back as it closes, drawn as it last was. A submenu
  // another takes the place of shrinks back to its own row as that one grows.
  const menuDrawn = useMenuPanel(open || undefined, primaryPanel, 'left bottom')
  const childPanels = useMenuPanels(child, childTop, childPanel, 'left top')
  // Over the deck, as the native menu is: left-aligned with this button, its
  // child to its right, both inside the deck's width and so the field column.
  // Kept as the menu goes, so it shrinks back where it stood.
  const anchor = useMenuAnchor(menuDrawn === true, trigger)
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
      const row = primaryPanel.current?.querySelector<HTMLElement>(
        `[data-more="${child}"]`
      )
      const height =
        childPanel.current == null ? 132 : settledHeight(childPanel.current)
      if (row != null)
        setChildTop(
          Math.max(
            8,
            Math.min(
              settledTop(row, primaryPanel.current),
              window.innerHeight - height - 8
            )
          )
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
          const parentBounds = primaryPanel.current?.getBoundingClientRect()
          const childBounds = childPanel.current?.getBoundingClientRect()
          const inRect = (r: DOMRect | undefined): boolean =>
            r != null &&
            event.clientX >= r.left &&
            event.clientX <= r.right &&
            event.clientY >= r.top &&
            event.clientY <= r.bottom
          const keyUnderPointer = hit(event.clientX, event.clientY)
          const bridge =
            parentBounds != null &&
            childBounds != null &&
            event.clientX >= parentBounds.right &&
            event.clientX <= childBounds.left &&
            event.clientY >= childBounds.top &&
            event.clientY <= childBounds.bottom
          const approach =
            parentBounds != null &&
            event.clientX >= parentBounds.left &&
            event.clientX <= parentBounds.right &&
            event.clientY > parentBounds.bottom &&
            event.clientY <= active.y
          if (
            parentBounds != null &&
            parentBounds.width > 0 &&
            keyUnderPointer == null &&
            !inRect(parentBounds) &&
            !inRect(childBounds) &&
            !bridge &&
            !approach
          ) {
            active.escaped = true
            close()
            return
          }
          const key = hit(event.clientX, event.clientY)
          setHover(key)
          if (key != null && SUBMENUS.includes(key)) setChild(key)
          else if (parentBounds != null && event.clientX <= parentBounds.right)
            setChild(undefined)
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
      {menuDrawn === true && (
        <>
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
          <div
            role="menu"
            aria-label="More scoring actions"
            aria-hidden={!open}
            ref={primaryPanel}
            style={{
              ...scoringMenuPanel,
              pointerEvents: open ? undefined : 'none',
              position: 'fixed',
              left:
                anchor?.triggerLeft ?? 'max(8px, env(safe-area-inset-left))',
              bottom: menuBottom,
              width: panelWidth ?? 'calc(50vw - 16px)',
              maxWidth: 300,
              zIndex: 20
            }}
          >
            <div
              style={{
                maxHeight: `calc(100dvh - ${menuBottom + 12}px)`,
                overflowY: 'auto'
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
            </div>
          </div>
          {childPanels.map(drawn => (
            <div
              key={drawn.value}
              role="menu"
              aria-label={
                drawn.value === BASE ? 'Batter base' : 'Pitch hit batter'
              }
              aria-hidden={drawn.going}
              ref={drawn.ref}
              style={{
                ...scoringMenuPanel,
                pointerEvents: drawn.going ? 'none' : undefined,
                position: 'fixed',
                left: childLeft,
                maxWidth: 300,
                top: drawn.place,
                zIndex: 20,
                width: panelWidth ?? 'calc(50vw - 16px)'
              }}
            >
              {drawn.value === BASE
                ? ['First', 'Second', 'Third'].map((label, index) =>
                    row(label, String(index + 1))
                  )
                : [
                    row(lstrings.scoring_more_hit_ball, 'hit-ball'),
                    row(lstrings.scoring_more_hit_strike, 'hit-strike')
                  ]}
            </div>
          ))}
        </>
      )}
    </div>
  )
}
