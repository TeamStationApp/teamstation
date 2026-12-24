import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { type LayoutChangeEvent, Platform, View } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { afterDrawn } from '../components/presenceMotion'
import {
  Reveal,
  RevealLife,
  useRevealAtRest,
  useStill
} from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { eased } from './chatMotion'

type HostView = React.ComponentRef<typeof View>

/** Not yet given a width by a motion. */
const NEVER = -2
/** As wide as what it holds. */
const AUTO = -1

const PADDING_REM = 0.75
const RECEIVED_BORDER = 1
/** Between the parts of a bubble. */
export const BUBBLE_GAP_REM = 0.25

/** What a bubble's sides take of its width: its padding and its border. */
export function bubbleSides(theme: Theme, mine: boolean): number {
  return 2 * (theme.rem(PADDING_REM) + (mine ? 0 : RECEIVED_BORDER))
}

/**
 * On a phone, the bubbles drawn since the rows last came to rest, each to take
 * its lanes: a second render and layout, which none pays for while a list is
 * flung or a conversation opens.
 */
const waiting = new Set<() => void>()
let quiet: ReturnType<typeof setTimeout> | undefined
/** How long none has been drawn for before those drawn take their lanes. */
const QUIET_MS = 300

function whenQuiet(settle: () => void): () => void {
  waiting.add(settle)
  clearTimeout(quiet)
  quiet = setTimeout(() => {
    const now = [...waiting]
    waiting.clear()
    // One render draws them all.
    for (const one of now) one()
  }, QUIET_MS)
  return () => {
    waiting.delete(settle)
  }
}

interface Lane {
  node: React.RefObject<HostView | null>
  /** What stands between it and the bubble's own padding. */
  inset: number
  /** Whether it stays at the bubble's right edge. */
  end: boolean
}

interface Lanes {
  all: Set<Lane>
  /** On a phone, how wide a line may be: the lanes stand at it. */
  room: number | undefined
  /** On a phone, the bubble's inner width, which its content fills. */
  least: number | undefined
  /** On a phone, content took a width between renders. */
  onNatural: (width: number) => void
}

const LanesContext = createContext<Lanes | undefined>(undefined)

/** What is on its way `out` no longer has a say in its bubble's width. */
export function OutOfLanes(props: {
  out: boolean
  children: React.ReactNode
}): React.ReactElement {
  const lanes = useContext(LanesContext)
  return (
    <LanesContext.Provider value={props.out ? undefined : lanes}>
      {props.children}
    </LanesContext.Provider>
  )
}

/**
 * On a phone, whether a view's place in its lane says nothing of the bubble's
 * width: only from then on is a change of it a move.
 */
export function useLaneStands(): boolean {
  const stands = useContext(LanesContext)?.room != null
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    setSettled(stands)
  }, [stands])
  return stands && settled
}

/**
 * Content a bubble is as wide as. It is laid out at the bubble's final width
 * from the first frame of a change, so its words never wrap again as the
 * bubble eases there, and stays at the bubble's left edge, or its right one
 * (`end`).
 */
export function BubbleLane(props: LaneProps): React.ReactElement {
  return useStill() ? <>{props.children}</> : <LaidLane {...props} />
}

interface LaneProps {
  end?: boolean
  inset?: number
  /** A render can change its height, which eases. */
  eases?: boolean
  children: React.ReactNode
}

function LaidLane(props: LaneProps): React.ReactElement {
  const { end = false, inset = 0, eases = false, children } = props
  const lanes = useContext(LanesContext)
  const web = Platform.OS === 'web'
  const node = useRef<HostView>(null)
  const all = lanes?.all
  useLayoutEffect(() => {
    if (all == null) return
    const lane = { node, inset, end }
    all.add(lane)
    return () => {
      all.delete(lane)
    }
  }, [all, inset, end])
  if (web)
    return (
      <View ref={node}>
        {eases ? (
          <Reveal brisk resizes>
            {children}
          </Reveal>
        ) : (
          children
        )}
      </View>
    )
  const at = end ? 'flex-end' : 'flex-start'
  const { room, least } = lanes ?? {}
  // Both views only lay out, and a phone draws neither: a row's own views are
  // what its accessibility tree is read through, row after row.
  const natural = (
    <View
      ref={node}
      onLayout={event => {
        if (room != null)
          lanes?.onNatural(event.nativeEvent.layout.width + inset)
      }}
      style={
        room == null
          ? undefined
          : {
              alignSelf: at,
              maxWidth: '100%',
              minWidth: least == null ? undefined : least - inset
            }
      }
    >
      {children}
    </View>
  )
  return (
    <View
      style={room == null ? undefined : { alignSelf: at, width: room - inset }}
    >
      {/* What eases stands at the lane's lasting width, so what slides in it
          is placed from an edge that stays. */}
      {eases ? (
        <Reveal brisk resizes>
          {natural}
        </Reveal>
      ) : (
        natural
      )}
    </View>
  )
}

const widthOf = (node: HostView | null): number =>
  node?.getBoundingClientRect().width ?? 0

/** On the web, holds a lane at a width, on its own side; or lets it go. */
function pinLane(lane: Lane, width: number | undefined): void {
  const node = lane.node.current as unknown as HTMLElement | null
  if (node == null) return
  node.style.width = width == null ? '' : `${width - lane.inset}px`
  node.style.alignSelf =
    width == null ? '' : lane.end ? 'flex-end' : 'flex-start'
}

/** No run of the width: what still waits to start one is overtaken. */
const NONE = -1
/** What the width takes. */
const timing = eased(220)

/**
 * A bubble's own box: its fill, its border and its width. A render that
 * changes what it holds (`content`) eases the width from the old one to the
 * new, from the side the bubble is aligned to, and its fill to or from the
 * muted one.
 */
export function BubbleFrame(props: FrameProps): React.ReactElement {
  return useStill() ? <StillFrame {...props} /> : <EasingFrame {...props} />
}

interface FrameProps {
  /** Names what it holds: its width eases as this changes. */
  content: string
  mine: boolean
  muted: boolean
  maxWidth: number
  /** The lifted copy in a message's menu: as wide as it is given. */
  fixed: boolean
  /** The width it came to rest at. */
  onWidth: (width: number) => void
  children: React.ReactNode
}

function StillFrame(
  props: Pick<FrameProps, 'mine' | 'muted' | 'children'>
): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <View
      style={[
        styles.bubble,
        !props.mine && styles.theirs,
        {
          backgroundColor: props.muted
            ? theme.containerBackgroundColor
            : props.mine
              ? theme.winBadgeBackground
              : theme.cardBackgroundColor
        }
      ]}
    >
      {props.children}
    </View>
  )
}

function EasingFrame(props: FrameProps): React.ReactElement {
  const { content, mine, muted, maxWidth, fixed, onWidth } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const rest = useRevealAtRest()
  const web = Platform.OS === 'web'
  const sides = bubbleSides(theme, mine)
  const node = useRef<HostView>(null)
  const [all] = useState(() => new Set<Lane>())
  const width = useSharedValue(web ? AUTO : NEVER)
  const tone = useSharedValue(muted ? 1 : 0)
  const own = mine ? theme.winBadgeBackground : theme.cardBackgroundColor
  const dim = theme.containerBackgroundColor
  const animated = useAnimatedStyle(() => {
    const backgroundColor = interpolateColor(tone.value, [0, 1], [own, dim])
    if (width.value === NEVER) return { backgroundColor }
    return width.value === AUTO
      ? { backgroundColor, width: 'auto' }
      : { backgroundColor, width: width.value }
  })

  // On a phone it stands at its width in pixels once the rows have come to
  // rest, or in the first render to change what it holds, and what it holds in
  // lanes as wide as a bubble may be. So a render that changes what it holds
  // is drawn at the old width, and says the new one.
  const [stands, setStands] = useState<{ max: number; width: number }>()
  const laid = useRef<{ max: number; width: number } | undefined>(undefined)
  // What it was last sent to, and whether by a shared value, which then holds.
  const target = useRef<number | undefined>(undefined)
  const owned = useRef(false)
  const last = useRef(content)
  const changed = last.current !== content
  if (
    !web &&
    changed &&
    laid.current?.max === maxWidth &&
    stands?.max !== maxWidth
  )
    setStands(laid.current)
  const base = !web && stands?.max === maxWidth ? stands.width : undefined
  const [least, setLeast] = useState<number>()
  // On the web, the width it was last painted at.
  const from = useRef(0)
  if (web && changed) from.current = widthOf(node.current)
  const run = useRef(0)
  // The same, where its motions run.
  const turn = useSharedValue(0)
  const easing = useRef(false)
  const report = useRef(onWidth)
  report.current = onWidth
  // On a phone, whether it eases there, cutting off what is beyond it. At rest
  // nothing is, and a rounded cut is drawn apart from the list, row by row.
  const [cuts, setCuts] = useState(false)
  const whole = useCallback((at: number): void => {
    if (at === run.current) setCuts(false)
  }, [])
  const letGo = useCallback((): void => {
    easing.current = false
    const box = node.current as unknown as HTMLElement | null
    if (box != null) {
      box.style.width = ''
      box.style.overflow = ''
    }
    for (const lane of all) pinLane(lane, undefined)
  }, [all])
  const released = useCallback(
    (at: number, to: number): void => {
      if (at !== run.current) return
      width.value = AUTO
      letGo()
      report.current(to)
    },
    [letGo, width]
  )

  // Before anything it holds measures itself in this commit: nothing still
  // stands at the width of an ease it cuts short.
  useInsertionEffect(() => {
    if (web && last.current !== content) letGo()
  }, [web, content, letGo])
  useLayoutEffect(() => {
    if (last.current === content) return
    last.current = content
    if (fixed) return
    const at = ++run.current
    if (web) {
      const to = widthOf(node.current)
      if (reduced || rest || from.current <= 0 || to <= 0) {
        width.value = AUTO
        return
      }
      if (Math.abs(to - from.current) < 1) {
        width.value = AUTO
        return
      }
      easing.current = true
      for (const lane of all) pinLane(lane, to - sides)
      // What the shared value holds is drawn only in the next frame.
      const box = node.current as unknown as HTMLElement
      box.style.width = `${from.current}px`
      box.style.overflow = 'hidden'
      width.value = from.current
      width.value = withTiming(to, eased(220), done => {
        if (done === true) scheduleOnRN(released, at, to)
      })
      return
    }
    if (target.current == null) return
    const natural = Math.max(
      0,
      ...[...all].map(lane => widthOf(lane.node.current) + lane.inset)
    )
    if (natural <= 0) return
    const to = Math.min(maxWidth, natural + sides)
    if (width.value === NEVER || !owned.current) width.value = target.current
    owned.current = true
    unsettled.current?.()
    const moves = !reduced && !rest && Math.abs(to - target.current) > 0.5
    target.current = to
    setLeast(to - sides)
    setCuts(moves)
    turn.value = at
    if (!moves) {
      width.value = to
      return
    }
    const holds = (): boolean => {
      'worklet'
      return turn.value === at
    }
    afterDrawn(holds, () => {
      'worklet'
      width.value = withTiming(to, timing, done => {
        if (done === true) scheduleOnRN(whole, at)
      })
    })
  })
  // A window turned or resized: laid out afresh, at rest.
  useLayoutEffect(() => {
    if (web || base != null || !owned.current) return
    turn.value = NONE
    width.value = AUTO
    target.current = undefined
    setLeast(undefined)
  }, [web, base, width, turn])
  const shownTone = useRef(muted)
  useLayoutEffect(() => {
    if (shownTone.current === muted) return
    shownTone.current = muted
    const to = muted ? 1 : 0
    tone.value = rest ? to : withTiming(to, eased(reduced ? 160 : 220))
  }, [muted, rest, reduced, tone])

  const onNatural = useCallback(
    (inner: number): void => {
      const next = inner + sides
      if (target.current == null || next <= target.current + 0.5) return
      target.current = next
      turn.value = NONE
      if (owned.current) width.value = next
      else setStands({ max: maxWidth, width: next })
      setLeast(inner)
    },
    [sides, maxWidth, width, turn]
  )
  // Takes its lanes, at the width it was last laid out at.
  const unsettled = useRef<(() => void) | undefined>(undefined)
  const settle = useCallback((): void => {
    if (laid.current == null) return
    setStands(laid.current)
    setLeast(laid.current.width - sides)
  }, [sides])
  useEffect(
    () => () => {
      unsettled.current?.()
    },
    []
  )
  // Drawn anew for a change about to come, it takes them at once.
  const woken = useContext(RevealLife) === 'woken'
  useLayoutEffect(() => {
    const at = woken && !web ? widthOf(node.current) : 0
    if (at <= 0 || laid.current != null) return
    target.current = at
    laid.current = { max: maxWidth, width: at }
    settle()
  }, [])
  const room = base == null ? undefined : maxWidth - sides
  // Measured with nothing holding it: a shorter text makes a narrower bubble.
  const filled = changed ? undefined : least
  const lanes = useMemo(
    (): Lanes => ({ all, room, least: filled, onNatural }),
    [all, room, filled, onNatural]
  )
  const onLayout = (event: LayoutChangeEvent): void => {
    const next = event.nativeEvent.layout.width
    if (!(next > 0) || !Number.isFinite(next)) return
    if (web) {
      if (!easing.current) onWidth(next)
      return
    }
    if (fixed || base != null) return
    target.current = next
    laid.current = { max: maxWidth, width: next }
    if (owned.current) {
      width.value = next
      settle()
    } else {
      unsettled.current?.()
      unsettled.current = whenQuiet(settle)
    }
  }
  return (
    <LanesContext.Provider value={lanes}>
      <Animated.View
        ref={node}
        collapsable={false}
        onLayout={onLayout}
        style={[
          styles.bubble,
          !mine && styles.theirs,
          cuts && { overflow: 'hidden' as const },
          base != null && { width: base },
          animated
        ]}
      >
        {props.children}
      </Animated.View>
    </LanesContext.Provider>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  bubble: {
    borderRadius: theme.rem(1),
    paddingHorizontal: theme.rem(PADDING_REM),
    paddingVertical: theme.rem(0.5),
    gap: theme.rem(BUBBLE_GAP_REM)
  },
  theirs: {
    borderWidth: RECEIVED_BORDER,
    borderColor: theme.defaultBorderColor
  }
}))
