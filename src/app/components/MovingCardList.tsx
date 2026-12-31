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
import { Platform, View } from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useTheme } from '../theme/ThemeContext'
import type { ListGap } from './listGap'
import { PagedList } from './PagedList'
import { EASE_OUT } from './presenceMotion'
import { type LeavingEntry, Reveal, useLeaving } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

const OUT = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const IN = { duration: 160, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }

/**
 * A browser draws nothing of a row outside the row's own box, so the last
 * card's shadow needs room in its row: the list's gap, which it keeps below
 * it as if another card came next, and the list gives back at its end.
 */
const KEEPS_ROOM = Platform.OS === 'web'

/** How long a card that came is still taken as coming, once it is drawn. */
const ARRIVES_MS = 400

/** What a change moves with Reduce Motion on, faded out while it is made. */
interface Fading {
  rows: ReadonlySet<string>
  /** The rows whose gap below them is moved. */
  gaps: ReadonlySet<string>
}

/** What a row, and the gap after it, reads of how the list is moving. */
interface Movement {
  opacity: SharedValue<number>
  fading: Fading | undefined
  /** Off while the row, or every row after it, is leaving. */
  gapShown: (key: string) => boolean
  /** The gap came with a card that has just come. */
  gapComes: (key: string) => boolean
  comes: (key: string) => boolean
  drawn: (key: string) => void
  gone: (key: string) => void
  /** The row that ends the list, and keeps room for its card's shadow. */
  roomy: (key: string) => boolean
  /** How high that room is: the list's gap. */
  room: number
  reduced: boolean
}

const MovementContext = createContext<Movement | undefined>(undefined)

const useMovement = (): Movement => useContext(MovementContext)!

/** What the list draws around and in its rows. */
interface Drawn<T> {
  rows: readonly T[]
  error: string
  empty: boolean
}

export interface MovingCardListProps<T> {
  rows: readonly T[]
  keyOf: (item: T) => string
  renderItem: (item: T) => React.ReactElement
  extraData: unknown
  estimatedItemSize: number
  gap: ListGap
  /** Rows a read of the next page brings stand at once. */
  loadingMore: boolean
  /** There is more to read after the last row. */
  more: boolean
  /** Why the list could not be read or changed; '' when nothing is wrong. */
  error: string
  /** Draws `error` above the rows, on the page's own `errorGap`. */
  drawError: (error: string) => React.ReactNode
  errorGap: number
  /**
   * What stands between the error and the rows, such as a loading line. Above
   * the list: one with no rows yet can keep the height it expects of a card.
   */
  lead?: React.ReactNode
  /**
   * The list has been read to its end and holds nothing: not said by one that
   * could not be read. The line is drawn below an open `error`, too.
   */
  empty: boolean
  /** The line in the rows' place when there are none. */
  emptyLine: React.ReactNode
  footer: React.ReactNode
  onEndReached: () => void
}

/**
 * A `PagedList` of cards that come and go under the reader. A card that has
 * gone collapses and fades out with the gap beside it, one that a refresh
 * brings grows in with its own, and the cards below move along. What the
 * first read or the next page brings stands at once. The line said of an
 * empty list and the error above it come and go the same way.
 *
 * With Reduce Motion on, what a change moves fades out where it stands, the
 * change is made unseen, and it fades in at its new place; the cards above
 * the change stand. Legend List places the rows itself, so no row takes a
 * layout transition of its own.
 */
export function MovingCardList<T>(
  props: MovingCardListProps<T>
): React.ReactElement {
  const { keyOf, renderItem, gap, loadingMore, more } = props
  const theme = useTheme()
  const room = KEEPS_ROOM ? theme.rem(gap.size(theme)) : 0
  const rows = useSameRows(props.rows)
  const reduced = useMotionPreference(true)
  const read = rows.length > 0 || props.empty
  // Whether what this render brings stands at once: a first read, or a page
  // read on.
  const before = useRef({ read, loadingMore, more, rows })
  const last = before.current
  const stands =
    !last.read ||
    last.loadingMore ||
    // Read so fast that its spinner was never drawn.
    (last.more &&
      rows.length > last.rows.length &&
      last.rows.every((item, at) => keyOf(item) === keyOf(rows[at])))
  useEffect(() => {
    before.current = { read, loadingMore, more, rows }
  })
  const now: Drawn<T> = {
    rows,
    error: props.error,
    empty: props.empty
  }
  const { drawn, fading, opacity } = useHeld(now, keyOf, stands, reduced)

  const leaving = useLeaving(drawn.rows, keyOf)
  // With Reduce Motion on nothing collapses: a card that has gone is not drawn.
  const entries = useMemo(
    () =>
      reduced ? leaving.entries.filter(entry => entry.shown) : leaving.entries,
    [leaving.entries, reduced]
  )
  const arriving = useRef(new Set<string>())
  const seen = useRef(entries)
  if (seen.current !== entries) {
    // Only what was not drawn before comes: the entries are also made anew as
    // a card that has gone is let go of.
    const known = new Set(seen.current.map(entryKey))
    seen.current = entries
    if (!stands && !reduced)
      for (const { key, shown } of entries)
        if (shown && !known.has(key)) arriving.current.add(key)
  }
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const running = timers.current
    return () => {
      for (const timer of running) clearTimeout(timer)
      running.clear()
    }
  }, [])
  const handleDrawn = useCallback((key: string) => {
    if (!arriving.current.has(key)) return
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      arriving.current.delete(key)
    }, ARRIVES_MS)
    timers.current.add(timer)
  }, [])
  const { gone } = leaving
  // With nothing to collapse, a card that has gone is let go of at once.
  useEffect(() => {
    if (!reduced) return
    for (const entry of leaving.entries) if (!entry.shown) gone(entry.key)
  }, [gone, leaving.entries, reduced])
  const movement = useMemo((): Movement => {
    const at = new Map(entries.map((entry, index) => [entry.key, index]))
    const lastShown = entries.findLastIndex(entry => entry.shown)
    const lastStanding = entries.findLastIndex(
      entry => entry.shown && !arriving.current.has(entry.key)
    )
    return {
      opacity,
      fading,
      gapShown: key => {
        const index = at.get(key)
        return (
          index != null &&
          entries[index].shown &&
          (KEEPS_ROOM || index < lastShown)
        )
      },
      gapComes: key =>
        arriving.current.has(key) ||
        (!KEEPS_ROOM && (at.get(key) ?? -1) >= lastStanding),
      comes: key => arriving.current.has(key),
      drawn: handleDrawn,
      gone,
      roomy: key => KEEPS_ROOM && at.get(key) === entries.length - 1,
      room,
      reduced
    }
  }, [entries, fading, gone, handleDrawn, opacity, reduced, room])

  const Separator = useMemo(
    () =>
      function CardGap({
        leadingItem
      }: {
        leadingItem: LeavingEntry<T>
      }): React.ReactElement {
        return <MovingGap id={leadingItem.key} gap={gap} />
      },
    [gap]
  )
  const latest = useMemo(
    () => new Map(rows.map(item => [keyOf(item), item])),
    [keyOf, rows]
  )
  const drawRow = useCallback(
    (entry: LeavingEntry<T>) => (
      <MovingRow
        id={entry.key}
        shown={entry.shown}
        leaves={!latest.has(entry.key)}
      >
        {/* A card that stays is drawn as it now is, whatever is held back. */}
        {renderItem(latest.get(entry.key) ?? entry.item)}
      </MovingRow>
    ),
    [latest, renderItem]
  )
  const { extraData } = props
  const redraw = useMemo(() => ({ extraData, latest }), [extraData, latest])
  const [everRead, setEverRead] = useState(read)
  if (read && !everRead) setEverRead(true)
  return (
    <MovementContext.Provider value={movement}>
      <Reveal shown={drawn.error !== ''} gapBefore={props.errorGap}>
        {props.drawError(drawn.error)}
      </Reveal>
      {props.lead}
      <View style={entries.length > 0 && { marginBottom: -room }}>
        {/* Above the list: a card that comes to an empty one has, until it is
          measured, the height the list expects of it, and would push the line. */}
        {everRead && (
          <Faded on={fading != null}>
            <EmptyLine
              shown={drawn.empty && entries.length === 0}
              reduced={reduced}
            >
              {props.emptyLine}
            </EmptyLine>
          </Faded>
        )}
        <PagedList
          data={entries}
          keyOf={entryKey}
          renderItem={drawRow}
          extraData={redraw}
          estimatedItemSize={props.estimatedItemSize}
          rowsCollapse
          separator={Separator}
          footer={
            <View
              style={
                entries.length > 0 && { marginTop: -room, paddingBottom: room }
              }
            >
              <Faded on={fading != null}>{props.footer}</Faded>
            </View>
          }
          onEndReached={props.onEndReached}
        />
      </View>
    </MovementContext.Provider>
  )
}

/**
 * The rows given, or the array last given while the new one holds the same
 * items in the same order: a refresh that changes nothing draws no row again.
 */
function useSameRows<T>(rows: readonly T[]): readonly T[] {
  const last = useRef(rows)
  if (
    rows.length !== last.current.length ||
    rows.some((item, at) => item !== last.current[at])
  )
    last.current = rows
  return last.current
}

const entryKey = (entry: LeavingEntry<unknown>): string => entry.key

/**
 * What to draw: `now`, except that with Reduce Motion on a change that moves
 * something is held back until that has faded out. A change that lands
 * meanwhile waits for the fade in to end, then plays its own.
 */
function useHeld<T>(
  now: Drawn<T>,
  keyOf: (item: T) => string,
  stands: boolean,
  reduced: boolean
): {
  drawn: Drawn<T>
  fading: Fading | undefined
  opacity: SharedValue<number>
} {
  const opacity = useSharedValue(1)
  const [drawn, setDrawn] = useState(now)
  const [step, setStep] = useState<
    { to: Drawn<T>; fading: Fading; placed: boolean } | undefined
  >()
  const keys = (of: Drawn<T>): string[] => of.rows.map(keyOf)
  const from = keys(drawn)
  const to = keys(now)
  const reordered =
    from.length !== to.length || from.some((key, index) => key !== to[index])
  const differs =
    reordered || drawn.error !== now.error || drawn.empty !== now.empty
  let current = drawn
  if (!reduced || stands) {
    // At once, and any fade under way ends.
    if (step != null) setStep(undefined)
    if (differs || drawn.rows !== now.rows) {
      setDrawn(now)
      current = now
    }
  } else if (step == null && differs) {
    const first =
      drawn.error !== now.error
        ? 0
        : Math.max(
            0,
            [...from, ''].findIndex((key, index) => key !== (to[index] ?? ''))
          )
    const rows = new Set([...from.slice(first), ...to.slice(first)])
    const gaps = new Set(rows)
    if (first > 0) gaps.add(from[first - 1])
    setStep({ to: now, fading: { rows, gaps }, placed: false })
  }
  const held = useRef(step)
  held.current = step
  const place = useCallback(() => {
    const at = held.current
    if (at == null || at.placed) return
    setDrawn(at.to)
    setStep({ ...at, placed: true })
  }, [])
  const end = useCallback(() => {
    setStep(undefined)
  }, [])
  const placed = step?.placed
  useLayoutEffect(() => {
    if (placed == null) {
      opacity.value = 1
      return
    }
    if (!placed) {
      opacity.value = withTiming(0, OUT, done => {
        if (done === true) scheduleOnRN(place)
      })
      return
    }
    // Legend List has placed the rows by the second frame.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        opacity.value = withTiming(1, IN, done => {
          if (done === true) scheduleOnRN(end)
        })
      })
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [end, opacity, place, placed])
  return { drawn: current, fading: step?.fading, opacity }
}

/** Follows the shared opacity while `on`, answering no press meanwhile. */
function Faded({
  on,
  leaves = false,
  children
}: {
  on: boolean
  /** Hidden from a screen reader: it is on its way out. */
  leaves?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { opacity } = useMovement()
  const style = useAnimatedStyle(
    () => ({ opacity: on ? opacity.value : 1 }),
    [on, opacity]
  )
  return (
    <Animated.View
      style={style}
      pointerEvents={on ? 'none' : 'auto'}
      aria-hidden={leaves}
    >
      {children}
    </Animated.View>
  )
}

function MovingRow({
  id,
  shown,
  leaves,
  children
}: {
  id: string
  shown: boolean
  /** The list no longer holds it: it is drawn only until it has faded out. */
  leaves: boolean
  children: React.ReactElement
}): React.ReactElement {
  const { comes, drawn, fading, gone, reduced, room, roomy } = useMovement()
  useEffect(() => {
    drawn(id)
  }, [drawn, id])
  const below = roomy(id) ? <View style={{ height: room }} /> : null
  if (reduced)
    return (
      <Faded on={fading?.rows.has(id) === true} leaves={leaves}>
        {children}
        {below}
      </Faded>
    )
  return (
    <>
      <Reveal
        shown={shown}
        appear={comes(id)}
        onGone={() => {
          gone(id)
        }}
      >
        {children}
      </Reveal>
      {/* Beside the card: when another becomes the last, the room and the gap
          change hands at once, and it eases only with its own card. */}
      {below != null && (
        <Reveal shown={shown} appear={comes(id)}>
          {below}
        </Reveal>
      )}
    </>
  )
}

/** The gap below a card, which comes and goes with the card that needs it. */
function MovingGap({
  id,
  gap: Gap
}: {
  id: string
  gap: ListGap
}): React.ReactElement {
  const { fading, gapComes, gapShown, reduced } = useMovement()
  if (reduced)
    return (
      <Faded on={fading?.gaps.has(id) === true}>
        <Gap />
      </Faded>
    )
  return (
    <Reveal shown={gapShown(id)} appear={gapComes(id)}>
      <Gap />
    </Reveal>
  )
}

/** The line said of an empty list: with Reduce Motion the list's own fade takes it. */
function EmptyLine({
  shown,
  reduced,
  children
}: {
  shown: boolean
  reduced: boolean
  children: React.ReactNode
}): React.ReactElement | null {
  if (reduced) return shown ? <View>{children}</View> : null
  return <Reveal shown={shown}>{children}</Reveal>
}
