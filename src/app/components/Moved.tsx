import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import type { TimedBlackout } from '../../common/blackouts'
import type { WindowPeriod } from '../../common/windowPeriods'
import { CROSS_FADE, MOVE_FADE, MOVE_FADE_MS } from './presenceMotion'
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

/**
 * What it holds goes with whatever holds it, as it stands. On the web each
 * view with an exit of its own (`FADE_OUT`, or a `Reveal` still going) would
 * otherwise play that too, apart from what it is in: over the page a sheet
 * has already left, or leaving no height behind it.
 */
export function GoesWhole({
  style,
  children
}: {
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const box = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    const node = box.current as unknown as HTMLElement
    // React runs this before the exits of what is inside: a picture of the
    // views takes their place, so theirs play off the page.
    return () => {
      node.replaceChildren(
        ...[...node.childNodes].map(child => child.cloneNode(true))
      )
    }
  }, [])
  return (
    <View ref={box} style={style}>
      {children}
    </View>
  )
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
 * what was below it, which the line's going would start again.
 */
const FADED_MS = 200
const WEB_FADED_MS = MOVE_FADE_MS + 40

/**
 * What a page's error line says. With Reduce Motion on, one that goes stays
 * until what went with it has faded where it stood: gone at once, the line
 * would carry it up as it fades.
 */
export function useErrorLine(error: string): string {
  const reduced = useMotionPreference(true)
  const [line, setLine] = useState(error)
  if (error !== line && (error !== '' || !reduced)) setLine(error)
  const going = reduced && error === '' && line !== ''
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
  return going ? line : error
}

const NOTHING: ReadonlySet<string> = new Set()

/**
 * The move of a list's cards and lines, as `useMoved` gives it, and which of
 * them are not to take it: those whose own height the same change altered,
 * which a cross-fade would draw squashed. `sizes` is what decides each one's
 * height besides its own state, by its key. Those in `shifted` changed places
 * in the list, and take the move whole all the same.
 */
export function useMovedAround(
  sizes: ReadonlyMap<string, string>,
  shifted: ReadonlySet<string> = NOTHING
): {
  moved: BaseAnimationBuilder | undefined
  resized: ReadonlySet<string>
} {
  const reduced = useMotionPreference(true)
  const { arrangement } = useContext(MoveScopeContext)
  const moveFade = Platform.OS === 'web' ? MOVE_FADE : CROSS_FADE
  // The arrangement and the sizes of the last commit.
  const last = useRef({ arrangement, sizes })
  // On the phones, what the last change gave, until the next frame.
  const held = useRef<ReadonlySet<string> | undefined>(undefined)
  const changed = last.current.arrangement !== arrangement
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
 * phones, and any render before the next frame). None outside a `MoveScope`.
 * A view that takes it never holds another that does.
 */
export function useMoved(): BaseAnimationBuilder | undefined {
  return useMovedAround(NO_SIZES).moved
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

/** The order of a list's items, and what the last change did to it. */
export interface ListOrder {
  /**
   * Changes only when the items that stay change places among themselves, for
   * `useReorderedTransition`: one added or taken away is not a reorder.
   */
  order: string
  /** The items that changed places in the render being drawn. */
  shifted: ReadonlySet<string>
}

export function useListOrder(keys: readonly string[]): ListOrder {
  const last = useRef({ keys, count: 0 })
  const now = new Set(keys)
  const before = last.current.keys.filter(key => now.has(key))
  const known = new Set(before)
  const shifted = new Set(
    keys
      .filter(key => known.has(key))
      .filter((key, index) => key !== before[index])
  )
  const count = last.current.count + (shifted.size > 0 ? 1 : 0)
  useLayoutEffect(() => {
    last.current = { keys, count }
  })
  return { order: String(count), shifted }
}
