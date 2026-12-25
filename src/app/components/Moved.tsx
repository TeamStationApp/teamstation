import React, {
  createContext,
  use,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import type { TimedBlackout } from '../../common/blackouts'
import type { WindowPeriod } from '../../common/windowPeriods'
import { InPlaceFade } from './InPlaceFade'
import {
  FADE_OUT,
  MOVE_FADE,
  MOVE_FADE_MS,
  PHONE_CROSS_FADE,
  useMovedTransition
} from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

interface Scope {
  /** Names what is on the page that can move something else, as drawn now. */
  arrangement: string
  /** Says that something its host does not know of came, went or resized. */
  nudge: () => void
}

const MoveScopeContext = createContext<Scope>({
  arrangement: '',
  nudge: () => undefined
})

/**
 * The page's arrangement, or none while it is not `wanted`: a view that does
 * not want it is not drawn again as it changes.
 */
function useArrangement(wanted: boolean): string | undefined {
  return wanted ? use(MoveScopeContext).arrangement : undefined
}

/** Whether the page changed: beginning or ceasing to ask is no change. */
const rearranged = (
  before: string | undefined,
  now: string | undefined
): boolean => before != null && now != null && before !== now

/**
 * A page's stack, in which each view that keeps its own size (`Moved`, or one
 * given `useMoved`'s layout) cross-fades from its old place to its new one
 * when, with Reduce Motion on, something else on the page comes, goes or
 * resizes in one render. `arrangement` names everything that can: an error
 * line, a list's items (`dateArrangement`). With motion on nothing here
 * moves: what comes and goes eases its own height (`Reveal`), and the rest
 * goes along through the layout.
 */
export function MoveScope({
  arrangement,
  style,
  children
}: {
  arrangement: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const [nudges, setNudges] = useState(0)
  const nudge = useCallback(() => {
    setNudges(count => count + 1)
  }, [])
  const scope = useMemo(
    () => ({ arrangement: `${nudges} ${arrangement}`, nudge }),
    [arrangement, nudges, nudge]
  )
  const page = useRef<React.ComponentRef<typeof View>>(null)
  useFadesGoOn(page, scope.arrangement)
  usePressedThrough(page)
  // On the web Reanimated leaves the name of a fade that has ended on its
  // view, and the browser plays it again when the view is put elsewhere on
  // the page, as in Reanimated's copy of a card that fades out.
  useEffect(() => {
    if (Platform.OS !== 'web') return
    const node = page.current as unknown as HTMLElement
    const forget = (event: Event): void => {
      ;(event.target as HTMLElement).style.animationName = ''
    }
    node.addEventListener('animationend', forget)
    return () => {
      node.removeEventListener('animationend', forget)
    }
  }, [])
  return (
    <MoveScopeContext.Provider value={scope}>
      <Animated.View ref={page} style={style}>
        {children}
      </Animated.View>
    </MoveScopeContext.Provider>
  )
}

/**
 * On the web with Reduce Motion on, a view moved again while it still fades
 * goes on from how much of it shows: a new fade starts whole, and would bring
 * back at once what had already gone. Every move is paced (`paceMoves`).
 */
function useFadesGoOn(
  page: React.RefObject<React.ComponentRef<typeof View> | null>,
  arrangement: string
): void {
  const reduced = useMotionPreference(true)
  const last = useRef(arrangement)
  const fading: Array<{ node: HTMLElement; name: string; opacity: number }> = []
  const moves = reduced && Platform.OS === 'web' && last.current !== arrangement
  // Read before the change is drawn.
  if (moves)
    for (const node of (
      page.current as unknown as HTMLElement
    ).querySelectorAll<HTMLElement>(`[style*="${MOVE_NAME}"]`))
      fading.push({
        node,
        name: node.style.animationName,
        opacity: Number(getComputedStyle(node).opacity)
      })
  // After every view inside has started its move.
  useLayoutEffect(() => {
    last.current = arrangement
    for (const { node, name, opacity } of fading) {
      const { style } = node
      if (style.animationName === name || !isMove(style.animationName)) continue
      style.animationDelay = `${-(1 - opacity) * MOVE_OUT_MS}ms`
    }
    if (moves) paceMoves(page.current as unknown as HTMLElement)
  })
}

/** The most of a move's fade out one drawn frame may play, in ms. */
const MOVE_PACE_MS = 24

/**
 * How long a move's fade out may be held back, in ms. Reanimated takes a
 * move's keyframes away five times its length after it starts, wherever it is
 * by then, and the rest of it must be over before that.
 */
const MOVE_HELD_MS = MOVE_FADE_MS * 2

/** How much of a move has played, in ms, its delay counted. */
const playedOf = (move: Animation): number =>
  Number(move.currentTime) - Number(move.effect?.getTiming().delay)

/**
 * Paces the moves a render has just started. The page lays out and paints
 * whatever came in the frames they start in, its slowest, and a fade out timed
 * by the clock could be over in one of them, and be seen as a jump. So it
 * starts at the frame that first draws it, and no frame plays more than a
 * short step of it, as `withPacedTiming`, for as long as `MOVE_HELD_MS`. The
 * rest of the move goes by the clock.
 */
function paceMoves(page: HTMLElement): void {
  // Not one that an earlier change started: it is past its fade out, or held.
  let leaving = page
    .getAnimations({ subtree: true })
    .filter(
      move =>
        move.effect?.getTiming().duration === MOVE_FADE_MS &&
        move.playState !== 'paused' &&
        playedOf(move) < MOVE_OUT_MS
    )
  if (leaving.length === 0) return
  for (const move of leaving) move.pause()
  const until = performance.now() + MOVE_HELD_MS
  let last: number | undefined
  const step = (now: number): void => {
    const passed = Math.min(Math.max(0, now - (last ?? now)), MOVE_PACE_MS)
    last = now
    leaving = leaving.filter(move => {
      // Cut short: by another move, or as its view left the page.
      if (move.playState !== 'paused') return false
      move.currentTime = Number(move.currentTime) + passed
      if (playedOf(move) < MOVE_OUT_MS && now < until) return true
      move.play()
      return false
    })
    if (leaving.length > 0) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

/** Marks a view that its move has out of sight. */
const OUT_OF_SIGHT = 'data-out-of-sight'

/** Whatever is inside it too, which may take presses by a rule of its own. */
const PRESSED_THROUGH = `[${OUT_OF_SIGHT}], [${OUT_OF_SIGHT}] * { pointer-events: none !important; }`

/**
 * On the web, a view that moves takes no presses while it can't be seen. For
 * two fifths of its way (`MOVE_FADE`) it is on its way across the page at no
 * opacity, over views that can be seen, and pressed.
 */
function usePressedThrough(
  page: React.RefObject<React.ComponentRef<typeof View> | null>
): void {
  useEffect(() => {
    if (Platform.OS !== 'web') return
    const node = page.current as unknown as HTMLElement
    const rule = document.createElement('style')
    rule.textContent = PRESSED_THROUGH
    document.head.append(rule)
    const started = ({ target }: Event): void => {
      const view = target as HTMLElement
      if (isMove(view.style.animationName)) letPressesThrough(view)
    }
    node.addEventListener('animationstart', started)
    return () => {
      node.removeEventListener('animationstart', started)
      rule.remove()
    }
  }, [page])
}

/** Marks a view out of sight for as long as the move it started has it so. */
function letPressesThrough(view: HTMLElement): void {
  const name = view.style.animationName
  const move = view
    .getAnimations()
    .find(animation => (animation as CSSAnimation).animationName === name)
  const look = (): void => {
    // None once it has ended, or was cut short: by another move, which marks
    // the view for itself, or as the view left the page.
    const playing = move?.effect?.getComputedTiming().progress != null
    view.toggleAttribute(
      OUT_OF_SIGHT,
      playing && Number(getComputedStyle(view).opacity) === 0
    )
    if (playing) requestAnimationFrame(look)
  }
  look()
}

/**
 * Runs `then` once the next frame has started, on the web: a view drawn again
 * before the frame its fade in starts in would stand there whole until it
 * does. Elsewhere at once.
 */
export function nextFrame(then: () => void): void {
  if (Platform.OS !== 'web') then()
  else
    requestAnimationFrame(() => {
      then()
    })
}

/** The arrangement of a page's date editors: what of them can move the rest. */
export function dateArrangement({
  error = '',
  windows,
  blackouts,
  timedBlackouts = []
}: {
  error?: string
  windows: ReadonlyArray<Pick<WindowPeriod, 'from' | 'until'>>
  blackouts: readonly string[]
  timedBlackouts?: readonly TimedBlackout[]
}): string {
  return [
    error,
    windows.map(({ from, until }) => `${from}/${until ?? ''}`).join(' '),
    blackouts.join(' '),
    timedBlackouts
      .map(({ date, start, end }) => `${date}/${start}/${end}`)
      .join(' ')
  ].join('\n')
}

/** Tells the page's scope of a line that comes, goes or changes on its own. */
export function useNudge(): () => void {
  return useContext(MoveScopeContext).nudge
}

/**
 * Past the fade out of what the same press took away, and past the move of
 * what was below it, by either cross-fade: before that is over the line's
 * going would start it again, or move what is below with no fade.
 */
const FADED_MS = 200
const WEB_FADED_MS = MOVE_FADE_MS + 40

/**
 * What a page's error line says. With Reduce Motion on, one that goes stays
 * until what went with it has faded where it stood: gone at once, the line
 * would carry it up as it fades. Only one the `loaded` page drew stays: why a
 * load failed never does, over what the next one brings.
 */
export function useErrorLine(error: string, loaded: boolean): string {
  const reduced = useMotionPreference(true)
  // What the loaded page says, or last said while that is still to go.
  const [line, setLine] = useState('')
  const next = !loaded ? '' : error === '' && reduced ? line : error
  if (next !== line) setLine(next)
  const going = error === '' && next !== ''
  useEffect(() => {
    if (!going) return
    const timer = setTimeout(
      () => {
        setLine('')
      },
      Platform.OS === 'web' ? WEB_FADED_MS : FADED_MS
    )
    return () => {
      clearTimeout(timer)
    }
  }, [going])
  return going ? next : error
}

/**
 * On the phones, draws its host again once a move `given` in this render is
 * over. A view there plays the `layout` it was last given at every later
 * change of its place, so a host that nothing else draws again has to take it
 * back: not before, as a move still to start would not be played.
 */
export function useTakenBack(given: boolean): void {
  const [, drawAgain] = useReducer((count: number) => count + 1, 0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useLayoutEffect(() => {
    if (!given || Platform.OS === 'web') return
    clearTimeout(timer.current)
    timer.current = setTimeout(drawAgain, FADED_MS)
  })
  useEffect(
    () => () => {
      clearTimeout(timer.current)
    },
    []
  )
}

const NOTHING: ReadonlySet<string> = new Set()

/**
 * The move of a list's cards and lines, as `useMoved` gives it, and which of
 * them are not to take it: those whose own height the same change altered,
 * which a cross-fade would draw squashed. `sizes` is what decides each one's
 * height besides its own state, by its key. Those in `shifted` changed places
 * in the list, and take the move whole all the same. With motion on nothing
 * moves, so its host is not drawn for a change of the page and `resized` is
 * empty, unless it `always` asks which they are.
 */
export function useMovedAround(
  sizes: ReadonlyMap<string, string>,
  shifted: ReadonlySet<string> = NOTHING,
  always = false
): {
  moved: BaseAnimationBuilder | undefined
  resized: ReadonlySet<string>
} {
  const reduced = useMotionPreference(true)
  return useMove(
    useArrangement(always || reduced),
    sizes,
    shifted,
    Platform.OS === 'web' ? MOVE_FADE : PHONE_CROSS_FADE
  )
}

/** `useMovedAround`, for whatever `arrangement` names. */
function useMove(
  arrangement: string | undefined,
  sizes: ReadonlyMap<string, string>,
  shifted: ReadonlySet<string>,
  moveFade: BaseAnimationBuilder
): {
  moved: BaseAnimationBuilder | undefined
  resized: ReadonlySet<string>
} {
  const reduced = useMotionPreference(true)
  // The arrangement and the sizes of the last commit.
  const last = useRef({ arrangement, sizes })
  // On the phones, what the last change gave, until the next frame.
  const held = useRef<ReadonlySet<string> | undefined>(undefined)
  const changed = rearranged(last.current.arrangement, arrangement)
  let resized = held.current
  if (changed) {
    const before = last.current.sizes
    resized = new Set(
      [...sizes].flatMap(([key, size]) =>
        before.has(key) && before.get(key) !== size && !shifted.has(key)
          ? [key]
          : []
      )
    )
  }
  useLayoutEffect(() => {
    last.current = { arrangement, sizes }
    if (!changed || resized == null || Platform.OS === 'web') return
    // A phone mounts what was committed at its next frame, and a `Reveal`
    // that goes at once has its list drawn again before that: the render
    // after the change must not take the move away.
    const given = resized
    held.current = given
    requestAnimationFrame(() => {
      if (held.current === given) held.current = undefined
    })
  })
  useTakenBack(changed && reduced)
  return {
    moved: reduced && resized != null ? moveFade : undefined,
    resized: resized ?? NOTHING
  }
}

const NO_SIZES: ReadonlyMap<string, string> = new Map()

/**
 * The `layout` of a view that keeps its own size while the page around it
 * changes: with Reduce Motion on, a cross-fade from its old place to its new
 * one, only in the render in which its scope's arrangement changed (on the
 * phones, until the host is next drawn after the next frame, which it is once
 * the fade is over at the latest). None outside a `MoveScope`.
 * A view that takes it never holds another that does.
 */
export function useMoved(): BaseAnimationBuilder | undefined {
  return useMovedAround(NO_SIZES).moved
}

/**
 * The same for a view outside a `MoveScope`, which `above` alone can move: it
 * names what is over it.
 */
export function useMovedBy(above: string): BaseAnimationBuilder | undefined {
  const onWeb = useMovedTransition(above)
  const { moved } = useMove(above, NO_SIZES, NOTHING, PHONE_CROSS_FADE)
  return Platform.OS === 'web' ? onWeb : moved
}

/** Siblings that keep their size and move together (`useMoved`). */
export function Moved({
  style,
  children
}: {
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  return (
    <Animated.View layout={useMoved()} style={style}>
      {children}
    </Animated.View>
  )
}

type CarriedFadeProps = Omit<React.ComponentProps<typeof InPlaceFade>, 'appear'>

/**
 * An `InPlaceFade` in a view that a change elsewhere on the page may move
 * (`useMoved`). On the web with Reduce Motion on, words that change as their
 * card moves have no fade of their own, which would play at the card's new
 * place while the card still fades out at its old one: the card's fade
 * carries them. The old words stand over the new until the card can't be
 * seen, then go. The new ones are laid out, pressed and read from the start.
 * In a card that stays where it is, and anywhere else, it is an `InPlaceFade`.
 */
export function CarriedFade(props: CarriedFadeProps): React.ReactElement {
  return Platform.OS === 'web' ? (
    <WebCarriedFade {...props} />
  ) : (
    <InPlaceFade {...props} />
  )
}

/** `MOVE_FADE` hides a view from 20% to 60% of the way: halfway between. */
const HIDDEN_MS = MOVE_FADE_MS * 0.4

/** `MOVE_FADE` fades a view out over the first fifth. */
const MOVE_OUT_MS = MOVE_FADE_MS * 0.2

/** How Reanimated's names for its moves start. */
const MOVE_NAME = 'REA-LAYOUT'
const isMove = (name: string | undefined): boolean =>
  name?.startsWith(MOVE_NAME) === true

/** Whatever holds a view and has moved, if any. */
function movedAround(
  view: React.ComponentRef<typeof View> | null
): HTMLElement | null {
  let node = view as unknown as HTMLElement | null
  while (node != null && !isMove(node.style.animationName))
    node = node.parentElement
  return node
}

/** Reanimated's name for the latest move of whatever holds a view, if any. */
const moveOf = (view: React.ComponentRef<typeof View> | null): string =>
  movedAround(view)?.style.animationName ?? ''

/** Whether whatever holds a view still fades out where it was (`paceMoves`). */
const fadesOut = (view: React.ComponentRef<typeof View> | null): boolean =>
  movedAround(view)
    ?.getAnimations()
    .some(({ playState }) => playState === 'paused') === true

/** How soon words look again whether their card has faded out, in ms. */
const LOOK_AGAIN_MS = 16

/** What a `WebCarriedFade` draws. */
interface Carried {
  id: string
  /** The page's as last drawn; none with motion on. */
  arrangement: string | undefined
  /** Names the view the words are in: a new one stands with no fade. */
  view: number
  /** That view fades in, its card having stayed where it is. */
  appear: boolean
  /** The view of the words before, over them, until they go. */
  old?: {
    view: number
    id: string
    node: React.ReactNode
    width?: number
    /** Fades out: the card has not moved. */
    fades: boolean
  }
}

function WebCarriedFade({
  id,
  anchor,
  style,
  children,
  ...props
}: CarriedFadeProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const arrangement = useArrangement(reduced)
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const width = useRef<number | undefined>(undefined)
  // What the last commit drew.
  const last = useRef(children)
  const [drawn, setDrawn] = useState<Carried>({
    id,
    arrangement,
    view: 0,
    appear: false
  })
  const { old } = drawn
  const covered = old?.fades === false
  if (drawn.id !== id || drawn.arrangement !== arrangement) {
    const next = { ...drawn, id, arrangement }
    // Words that change again under the old ones have nothing to fade from.
    if (drawn.id !== id && covered) next.view++
    else if (drawn.id !== id && rearranged(drawn.arrangement, arrangement)) {
      next.view++
      next.appear = false
      next.old = {
        view: drawn.view,
        id: drawn.id,
        node: last.current,
        width: width.current,
        fades: false
      }
    }
    setDrawn(next)
  }
  useLayoutEffect(() => {
    last.current = children
  })
  const before = useRef('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Effects run from the inside out: a move of the card has not started yet.
  useLayoutEffect(() => {
    if (covered) before.current = moveOf(box.current)
  }, [arrangement, covered])
  // By now it has, if the change moved the card.
  useEffect(() => {
    if (!covered) return
    if (moveOf(box.current) !== before.current) {
      clearTimeout(timer.current)
      const look = (): void => {
        // On a page slow to draw the card may still be seen. Not for long: its
        // move is taken away in the end, also in a tab that draws nothing.
        if (fadesOut(box.current)) {
          timer.current = setTimeout(look, LOOK_AGAIN_MS)
          return
        }
        timer.current = undefined
        setDrawn(now => ({ ...now, old: undefined }))
      }
      timer.current = setTimeout(look, HIDDEN_MS)
    } else if (timer.current == null)
      setDrawn(now => ({
        ...now,
        view: now.view + 1,
        appear: true,
        old: now.old == null ? undefined : { ...now.old, fades: true }
      }))
  }, [arrangement, covered])
  // Drawn once with its exit, the old view is taken away for it to play.
  const fades = old?.fades === true
  useEffect(() => {
    if (fades) setDrawn(now => ({ ...now, old: undefined }))
  }, [fades])
  useEffect(
    () => () => {
      clearTimeout(timer.current)
    },
    []
  )
  // One list, so the old words keep their view as others take their place.
  const views = [
    <Animated.View key={drawn.view} style={covered && UNSEEN}>
      <InPlaceFade {...props} id={id} anchor={anchor} appear={drawn.appear}>
        {children}
      </InPlaceFade>
    </Animated.View>
  ]
  if (old != null)
    views.unshift(
      <Animated.View
        key={old.view}
        exiting={old.fades ? FADE_OUT : undefined}
        aria-hidden
        pointerEvents="none"
        style={
          anchor === 'end' || anchor === 'topEnd'
            ? [OVER_END, { width: old.width }]
            : OVER
        }
      >
        <InPlaceFade {...props} id={old.id} anchor={anchor}>
          {old.node}
        </InPlaceFade>
      </Animated.View>
    )
  return (
    <View
      ref={box}
      style={style}
      onLayout={event => {
        width.current = event.nativeEvent.layout.width
      }}
    >
      {views}
    </View>
  )
}

const UNSEEN: ViewStyle = { opacity: 0 }
const OVER: ViewStyle = { position: 'absolute', top: 0, left: 0, right: 0 }
const OVER_END: ViewStyle = { position: 'absolute', top: 0, right: 0 }

/** The items of a list that changed places in the render being drawn. */
export function useShifted(keys: readonly string[]): ReadonlySet<string> {
  const last = useRef(keys)
  const now = new Set(keys)
  const before = last.current.filter(key => now.has(key))
  const known = new Set(before)
  useLayoutEffect(() => {
    last.current = keys
  })
  return new Set(
    keys
      .filter(key => known.has(key))
      .filter((key, index) => key !== before[index])
  )
}
