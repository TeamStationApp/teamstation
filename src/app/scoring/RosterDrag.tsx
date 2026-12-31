import React, {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Text } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import {
  MOVE_MS,
  REDUCED_MS,
  steadyTiming,
  useStateMotion
} from '../components/stateMotion'
import { useSwappedOut } from '../components/Swapped'
import { useTheme } from '../theme/ThemeContext'
import { RosterCardSlot, useRosterLifted } from './RosterCardSlot'
import {
  RosterClipContext,
  RosterGoingContext,
  type RosterHover,
  RosterLiftedContext,
  useRosterGesture,
  useRosterHover
} from './RosterDragContext'
import type { RosterDragProps, RosterGripProps } from './rosterDragProps'
import type { RosterPoint, RosterTarget } from './rosterGesture'
import { RosterHold } from './rosterHold'
import { isDivisionRow, ROSTER_CARD_GAP } from './rosterLayout'
import { MOVE, useListEasesCards } from './useSettledCards'
export { RosterDragGroup, RosterScrollArea } from './RosterDragContext'

const easeOutCubic = Easing.out(Easing.cubic)
/**
 * The keyboard-drop slide's easing. A timing can be stepped first on a frame
 * stamped before it started, which hands the easing a negative time; the
 * ease-out of that is negative and would throw the rows past their old
 * places for a frame. Clamping keeps every frame between old and new.
 */
export function slideEasing(t: number): number {
  'worklet'
  return easeOutCubic(Math.max(0, Math.min(1, t)))
}
/**
 * How long a keyboard drop waits for its list to take the new order, as a
 * caller may first save it.
 */
const KEYBOARD_SLIDE_WAIT_MS = 2000
/** How far a mouse pressed on a card's link moves before it is a drag. */
const LINK_DRAG_DISTANCE = 4
/** Whether a contact is on a link in a card: a tap or a click opens it. */
const onLink = (target: EventTarget): boolean =>
  (target as Element).closest('[role="link"]') != null

/** A reorderable card, as its keyboard drop sees it. */
interface KeyboardRow {
  /** The card's own box, once drawn. */
  node: () => HTMLElement | null
  /**
   * Remembers where the card is drawn, before a keyboard drop, and whether
   * it is the card dropped.
   */
  remember: (dropped: boolean) => void
  /** Forgets it, once the new order is laid out. */
  forget: () => void
}
/** Each reorderable card of a drag group, by the group's gesture. */
const keyboardRows = new WeakMap<object, Set<KeyboardRow>>()
/** Every card of the group forgets the last keyboard drop. */
const forgetKeyboardDrop = (engine: object): void => {
  keyboardRows.get(engine)?.forEach(row => {
    row.forget()
  })
}

/**
 * The outermost box around a card that holds no other card of its group:
 * its place in the list, whose stacking puts it above or beneath the cards
 * it passes. A list may wrap each card in boxes of its own, each stacked
 * apart (`MotionListCard`'s rows), so the card's own box cannot rise past
 * them.
 */
const placeOf = (node: HTMLElement, engine: object): HTMLElement => {
  const others: HTMLElement[] = []
  keyboardRows.get(engine)?.forEach(row => {
    const other = row.node()
    if (other != null && other !== node) others.push(other)
  })
  if (others.length === 0) return node
  let place = node
  while (
    place.parentElement != null &&
    !others.some(other => place.parentElement!.contains(other))
  )
    place = place.parentElement
  return place
}

/**
 * The three bars at a roster card's left, over the card's whole height and
 * its left padding (`scoringPlayerCardStyle`'s). A touch or a press on them
 * picks the card up as it lands; anywhere else on the card holds first. The
 * card finds its grip by `data-roster-grip`.
 */
export function RosterGrip({
  label,
  color
}: RosterGripProps): React.ReactElement {
  return (
    <div
      data-roster-grip=""
      style={{
        display: 'flex',
        alignItems: 'center',
        alignSelf: 'stretch',
        margin: '-10px 0 -10px -8px',
        padding: '0 2px 0 8px',
        // The grip owns its touches: no list scrolls from it.
        touchAction: 'none'
      }}
    >
      <Text
        selectable={false}
        accessibilityLabel={label}
        style={{ color, fontSize: 24 }}
      >
        ≡
      </Text>
    </div>
  )
}

export function RosterDrag(props: RosterDragProps): React.ReactElement {
  const engine = useRosterGesture()
  const source = useId()
  const lifted = useRosterLifted(source)
  const tellLifted = useContext(RosterLiftedContext)
  useLayoutEffect(() => {
    tellLifted?.(lifted)
  }, [lifted, tellLifted])
  const clip = useContext(RosterClipContext)
  const theme = useTheme()
  const node = useRef<HTMLDivElement>(null)
  // A division row's gap opens outside the row itself, in a box around both:
  // the row a reader is told of and focuses is never as tall as the gap too.
  const division = isDivisionRow(props.targetId)
  const around = useRef<HTMLDivElement>(null)
  const moved = useRef(false)
  const releasing = useRef(false)
  const cancelledGrabEscape = useRef(false)
  const [grab, setGrab] = useState<number>()
  const [hover, setHover] = useState<RosterHover>(false)
  // A list whose Sort ends keeps its rows' wrappers: a row held from the
  // keyboard is let go, as Escape lets it go, and its insertion line goes.
  if (props.onReorder == null && grab != null) setGrab(undefined)
  if (props.onDropPlayer == null && hover !== false) setHover(false)
  const grabbed = grab != null
  useEffect(
    () => (grabbed ? engine.grab(source) : undefined),
    [engine, source, grabbed]
  )
  // A keyboard drop moves no card before it, unlike a pointer drag, which
  // has made room by then. So each card of the list remembers where it was
  // drawn at the drop, and once the new order is laid out the cards that
  // moved slide from there to their new places (`ui-state-animation`). In a
  // list that eases its own cards the list moves them, and nothing slides here.
  const listEases = useListEasesCards()
  const motion = useStateMotion()
  const slide = useSharedValue(0)
  const slideFrom = useRef<{ top: number; until: number; dropped: boolean }>(
    undefined
  )
  // While it slides, the dropped card is drawn above the cards it passes:
  // otherwise a card later in the list is drawn over it where they overlap,
  // hiding it. Once it rests it stacks as before.
  const raised = useRef<{ place: HTMLElement; zIndex: string }>(undefined)
  const slides = useRef(0)
  const lower = useCallback((): void => {
    const was = raised.current
    if (was == null) return
    raised.current = undefined
    was.place.style.zIndex = was.zIndex
  }, [])
  const settle = useCallback(
    (slideNumber: number): void => {
      if (slideNumber === slides.current) lower()
    },
    [lower]
  )
  const ownRow = useRef<KeyboardRow>(undefined)
  const slid = useAnimatedStyle(() => ({ top: slide.value }))
  const latest = useRef(props)
  latest.current = props
  const contact = useRef<{ pointer: number; kind: string } | null>(null)
  /** Where a mouse went down on a link: a click there, unless it moves. */
  const pressed = useRef<RosterPoint | null>(null)
  const [hold] = useState(
    () =>
      new RosterHold(
        point => {
          const p = latest.current
          if (p.playerId == null || p.disabled === true) return
          moved.current = true
          engine.begin(p.playerId, p.label ?? '', point, source)
          if (contact.current?.kind !== 'touch' && contact.current != null)
            node.current?.setPointerCapture(contact.current.pointer)
        },
        () => latest.current.immediate === true
      )
  )
  const cancel = useCallback((): void => {
    hold.cancel()
    contact.current = null
    pressed.current = null
    if (engine.active?.source === source) engine.cancel()
  }, [engine, hold, source])
  // A row that holds no drag listens for none.
  const drags = props.playerId != null
  useEffect(() => {
    if (!drags) return
    const host = node.current!
    const start = (event: TouchEvent): void => {
      if (
        event.touches.length !== 1 ||
        latest.current.disabled === true ||
        latest.current.playerId == null ||
        childButton(event.target!)
      )
        return
      const touch = event.touches[0]
      moved.current = false
      // A drag makes its own room as it goes.
      forgetKeyboardDrop(engine)
      contact.current = { pointer: touch.identifier, kind: 'touch' }
      hold.start({ x: touch.clientX, y: touch.clientY }, onGrip(event.target!))
    }
    const move = (event: TouchEvent): void => {
      if (contact.current?.kind !== 'touch') return
      if (event.touches.length !== 1) {
        cancel()
        return
      }
      const touch = event.touches[0]
      const point = { x: touch.clientX, y: touch.clientY }
      hold.move(point)
      if (hold.active) {
        event.preventDefault()
        engine.move(point).catch(cancel)
      } else moved.current = true
    }
    const end = (event: TouchEvent): void => {
      if (contact.current?.kind !== 'touch') return
      const active = hold.active
      const tap = hold.finish()
      const touch = event.changedTouches[0]
      contact.current = null
      // A tap on a link is the link's: the browser's click opens it.
      if (tap && !active && onLink(event.target!)) return
      // Prevent the synthetic click; short taps are handled exactly once here.
      if (event.cancelable) event.preventDefault()
      moved.current = true
      // A tap on the grip lifted the card as it landed: put it back.
      if (tap) {
        if (active) engine.cancel()
        latest.current.onTap?.()
      } else if (active)
        engine.release({ x: touch.clientX, y: touch.clientY }).catch(cancel)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && contact.current != null) {
        cancelledGrabEscape.current = true
        moved.current = true
        cancel()
      }
    }
    host.addEventListener('touchstart', start, { passive: true })
    host.addEventListener('touchmove', move, { passive: false })
    host.addEventListener('touchend', end, { passive: false })
    host.addEventListener('touchcancel', cancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', escape)
    return () => {
      cancel()
      host.removeEventListener('touchstart', start)
      host.removeEventListener('touchmove', move)
      host.removeEventListener('touchend', end)
      host.removeEventListener('touchcancel', cancel)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', escape)
    }
  }, [engine, hold, cancel, drags, props.playerId, props.disabled])
  useEffect(() => {
    if (props.playerId == null) return
    engine.sources.set(source, {
      measure: async () => {
        const rect = node.current!.getBoundingClientRect()
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      },
      clip,
      content: props.children,
      target: props.targetId
    })
    return () => {
      engine.sources.delete(source)
    }
  }, [engine, source, clip, props.playerId, props.children, props.targetId])
  const reorders = props.onReorder != null
  useEffect(() => {
    if (!reorders) return
    const row: KeyboardRow = {
      node: () => node.current,
      remember: dropped => {
        if (node.current == null) return
        slideFrom.current = {
          top: node.current.getBoundingClientRect().top + slide.value,
          until: Date.now() + KEYBOARD_SLIDE_WAIT_MS,
          dropped
        }
      },
      forget: () => {
        slideFrom.current = undefined
      }
    }
    const rows = keyboardRows.get(engine) ?? new Set<KeyboardRow>()
    keyboardRows.set(engine, rows)
    rows.add(row)
    ownRow.current = row
    return () => {
      rows.delete(row)
      row.forget()
      if (ownRow.current === row) ownRow.current = undefined
      lower()
    }
  }, [engine, reorders, slide, lower])
  // After every commit, before it is drawn: a card that has moved since the
  // keyboard drop is drawn where it was and eases to its place. A second
  // drop starts from where the card is drawn, replacing the slide. Every
  // card of the list moves in that one commit, so once it is drawn the
  // cards that stayed forget the drop, and a later pointer drop, which
  // makes its own room, slides nothing.
  useLayoutEffect(() => {
    const from = slideFrom.current
    if (from == null || node.current == null) return
    if (Date.now() > from.until) {
      slideFrom.current = undefined
      return
    }
    const shift = from.top - node.current.getBoundingClientRect().top
    if (shift === 0) return
    requestAnimationFrame(() => {
      forgetKeyboardDrop(engine)
    })
    slideFrom.current = undefined
    const slideNumber = ++slides.current
    lower()
    // Only the card itself can rise: one that is `fixed` moves with a row it is
    // a part of. With Reduce Motion the list's cards fade in where they stand,
    // past no other.
    if (
      from.dropped &&
      (!listEases || (props.fixed !== true && !motion.reducedMotion))
    ) {
      const place = placeOf(node.current, engine)
      raised.current = { place, zIndex: place.style.zIndex }
      place.style.zIndex = '1'
    }
    if (listEases) {
      setTimeout(() => {
        settle(slideNumber)
      }, MOVE.duration)
      return
    }
    slide.value = shift
    // On a steady clock: a slow frame ends the slide later, rather than the
    // cards jumping to their places.
    slide.value = steadyTiming(
      0,
      {
        duration: motion.reducedMotion ? REDUCED_MS : MOVE_MS,
        easing: slideEasing
      },
      () => {
        // Ended or replaced: a later slide of this card has its own number.
        scheduleOnRN(settle, slideNumber)
      }
    )
  })
  const swappedOut = useSwappedOut()
  const going = useContext(RosterGoingContext) || swappedOut
  const token = going ? undefined : props.targetId
  // Whether the card takes drops, not which callback: a drop reads the
  // latest one, so a parent's new arrow each render registers nothing again.
  const drops = props.onDropPlayer != null
  useEffect(() => {
    if (token == null || !drops) return
    const target: RosterTarget = {
      measure: async () => {
        // The gap it has opened is part of what a drop aims at.
        const rect = (around.current ?? node.current)!.getBoundingClientRect()
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      },
      clip,
      insertion: props.insertion,
      fixed: props.fixed,
      drop: (id, edge) => {
        // The line goes in the render that puts the rows in their new order,
        // rather than moving with this one until the next look below.
        setHover(false)
        return latest.current.onDropPlayer?.(id, edge)
      }
    }
    engine.targets.set(token, target)
    return () => {
      // A row that moved into this one's place may hold the token by now.
      if (engine.targets.get(token) === target) engine.targets.delete(token)
    }
  }, [engine, clip, token, drops, props.insertion, props.fixed])
  useRosterHover(engine, token != null && drops ? token : undefined, setHover)
  const childButton = (target: EventTarget): boolean => {
    const button = (target as Element).closest('button,input,[role="button"]')
    return button != null && button !== node.current
  }
  /** Whether a contact starts on this card's grip, which needs no hold. */
  const onGrip = (target: EventTarget): boolean => {
    const grip = (target as Element).closest('[data-roster-grip]')
    return grip != null && node.current?.contains(grip) === true
  }
  /** Lifts the card at `point` and keeps the mouse until it is let go. */
  const lift = (
    event: React.PointerEvent<HTMLDivElement>,
    point: RosterPoint
  ): void => {
    if (props.playerId == null) return
    pressed.current = null
    engine.begin(props.playerId, props.label ?? '', point, source)
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const release = async (
    event: React.PointerEvent<HTMLDivElement>,
    cancel: boolean
  ): Promise<void> => {
    const host = event.currentTarget
    releasing.current = true
    moved.current ||= engine.active?.moved === true
    if (cancel) engine.cancel()
    else await engine.release({ x: event.clientX, y: event.clientY })
    if (host.hasPointerCapture(event.pointerId))
      host.releasePointerCapture(event.pointerId)
  }
  const line = (hover === 'before' || hover === 'after') && (
    <div
      aria-label={props.insertionLabel ?? 'Lineup insertion point'}
      style={{
        position: 'absolute',
        pointerEvents: 'none',
        left: 0,
        right: 0,
        height: 3,
        top: hover === 'before' ? -2 : undefined,
        bottom: hover === 'after' ? -2 : undefined,
        background: theme.scoringMenuActiveBackground
      }}
    />
  )
  const row = (
    <div
      ref={node}
      data-roster-player={going ? undefined : props.playerId}
      data-roster-target={token}
      role={
        props.onTap != null
          ? 'button'
          : props.onReorder != null
            ? 'group'
            : undefined
      }
      aria-label={props.label}
      aria-disabled={props.disabled}
      aria-roledescription={
        props.onReorder == null
          ? undefined
          : (props.roleDescription ?? 'draggable lineup row')
      }
      aria-description={
        grab == null
          ? props.value
          : 'Grabbed. Arrow keys move; Enter drops; Escape cancels.'
      }
      tabIndex={
        props.disabled === true
          ? -1
          : props.onTap != null || props.onReorder != null
            ? 0
            : undefined
      }
      style={{
        display:
          props.playerId == null && props.targetId === 'roster'
            ? 'flex'
            : undefined,
        flexDirection: 'column',
        gap: ROSTER_CARD_GAP,
        // Division rows abut: a lifted one has no gap to take back.
        marginBottom:
          lifted && tellLifted == null && !division
            ? -ROSTER_CARD_GAP
            : undefined,
        // An immediate card owns its touches: the field it sits on never
        // scrolls, and the browser must not take a short move for a pan. With
        // no drag to start (a row outside Sort), the page scrolls from it.
        touchAction: props.immediate === true && drags ? 'none' : 'auto',
        WebkitTouchCallout: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        opacity: props.disabled === true ? 0.4 : 1,
        outline:
          hover === 'row' || grab != null
            ? `2px solid ${theme.scoringMenuActiveBackground}`
            : undefined,
        borderRadius: 6,
        position: 'relative',
        cursor:
          props.disabled === true
            ? 'default'
            : props.playerId != null
              ? 'grab'
              : undefined
      }}
      onPointerDown={event => {
        if (
          event.pointerType === 'touch' ||
          props.disabled === true ||
          props.playerId == null ||
          event.button !== 0 ||
          childButton(event.target)
        )
          return
        event.stopPropagation()
        moved.current = false
        releasing.current = false
        pressed.current = null
        // A drag makes its own room as it goes.
        forgetKeyboardDrop(engine)
        contact.current = { pointer: event.pointerId, kind: event.pointerType }
        const point = { x: event.clientX, y: event.clientY }
        if (
          props.immediateMouseDrag === true &&
          event.pointerType === 'mouse'
        ) {
          // Captured, the mouse's click would go to the card, not the link.
          if (onLink(event.target)) pressed.current = point
          else lift(event, point)
        } else hold.start(point, onGrip(event.target))
      }}
      onPointerMove={event => {
        if (event.pointerType === 'touch') {
          // The browser holds back touchmove inside its slop, so an
          // immediate card learns of a short touch move from its pointer.
          if (props.immediate === true && contact.current?.kind === 'touch') {
            const point = { x: event.clientX, y: event.clientY }
            hold.move(point)
            if (hold.active) engine.move(point).catch(cancel)
          }
          return
        }
        hold.move({ x: event.clientX, y: event.clientY })
        const from = pressed.current
        if (
          from != null &&
          Math.hypot(event.clientX - from.x, event.clientY - from.y) >=
            LINK_DRAG_DISTANCE
        )
          lift(event, from)
        if (props.playerId != null && engine.active?.id === props.playerId) {
          engine.move({ x: event.clientX, y: event.clientY }).catch(() => {
            engine.cancel()
          })
          moved.current ||= engine.active.moved
        }
      }}
      onPointerUp={event => {
        if (event.pointerType === 'touch') return
        pressed.current = null
        const tap = contact.current != null && hold.finish()
        if (contact.current != null && !tap) moved.current = true
        contact.current = null
        if (props.playerId != null && engine.active?.id === props.playerId)
          release(event, tap).catch(() => {
            engine.cancel()
          })
        // A press on the grip that went nowhere is a click, not a drag.
        if (tap) moved.current = false
      }}
      onPointerCancel={event => {
        if (event.pointerType === 'touch') return
        cancel()
        release(event, true).catch(() => {
          engine.cancel()
        })
      }}
      onPointerLeave={event => {
        // A quick drag off the link leaves the card before it moves on it.
        if (pressed.current != null) {
          lift(event, pressed.current)
          return
        }
        if (
          !hold.active &&
          engine.active?.id !== props.playerId &&
          contact.current != null &&
          contact.current.kind !== 'touch'
        ) {
          moved.current = true
          cancel()
        }
      }}
      onLostPointerCapture={event => {
        if (event.pointerType === 'touch') return
        if (!releasing.current && engine.active?.id === props.playerId)
          engine.cancel()
      }}
      onClick={event => {
        if (childButton(event.target)) return
        if (!moved.current && props.disabled !== true) props.onTap?.()
        moved.current = false
      }}
      onBlur={event => {
        // Left, the card is no longer held: the keys that would drop it or
        // put it back no longer reach it. Its own buttons are still the card.
        if (!event.currentTarget.contains(event.relatedTarget))
          setGrab(undefined)
      }}
      onKeyUp={event => {
        // React Native Web's Modal also dismisses on keyup, after our keydown.
        if (event.key !== 'Escape' || !cancelledGrabEscape.current) return
        cancelledGrabEscape.current = false
        event.preventDefault()
        event.stopPropagation()
      }}
      onKeyDown={event => {
        if (childButton(event.target) || props.disabled === true) return
        if (
          event.key === 'Escape' &&
          (grab != null || cancelledGrabEscape.current)
        ) {
          cancelledGrabEscape.current = true
          event.preventDefault()
          event.stopPropagation()
          setGrab(undefined)
          return
        }
        if (grab != null && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
          event.preventDefault()
          setGrab(grab + (event.key === 'ArrowUp' ? -1 : 1))
          return
        }
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        if (props.onReorder == null) props.onTap?.()
        else if (grab == null) setGrab(0)
        else {
          if (grab !== 0)
            keyboardRows.get(engine)?.forEach(row => {
              row.remember(row === ownRow.current)
            })
          props.onReorder(grab)
          setGrab(undefined)
        }
      }}
    >
      {props.targetId === 'roster' ? (
        props.children
      ) : reorders || division ? (
        // Offset by `top`, not a transform, which would hold any fixed
        // view inside the card and stack it apart from its list. A division
        // row has it outside Sort too, so nothing in it remounts as Sort
        // starts or ends.
        <Animated.View style={slid}>
          <RosterCardSlot
            source={source}
            target={props.targetId}
            player={props.playerId}
            fixed={props.fixed}
          >
            {props.children}
          </RosterCardSlot>
        </Animated.View>
      ) : (
        <RosterCardSlot
          source={source}
          target={props.targetId}
          player={props.playerId}
          fixed={props.fixed}
        >
          {props.children}
        </RosterCardSlot>
      )}
      {!division && line}
    </div>
  )
  // The slot's margins, which open the gap, fall outside the row: a block's
  // first and last margins are its parent's own.
  return division ? (
    <div ref={around} style={{ position: 'relative' }}>
      {row}
      {line}
    </div>
  ) : (
    row
  )
}
