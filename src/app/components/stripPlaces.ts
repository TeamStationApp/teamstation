import { useMemo, useRef } from 'react'
import type { ScrollView } from 'react-native'
import {
  type AnimatedRef,
  Easing,
  ReduceMotion,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { EASE_OUT } from './presenceMotion'
import { readNow } from './readNow'

/** Where a tab stands in its strip's row, and how far it shows. */
export interface Place {
  x: number
  width: number
  opacity: number
}

/** Where every tab of a strip stands, those going included, by id. */
export interface StripLayout {
  /** The tabs' ids, left to right. */
  order: string[]
  tabs: Record<string, Place>
  /** The row's width. */
  row: number
}

/**
 * The places of a strip's tabs: each from where it was to where it goes, all
 * under one progress, so that everything on the strip moves as one.
 */
export interface StripPlaces {
  /** Off until every tab has been measured: they then lie in the flow. */
  ready: boolean
  tabs: Record<string, { from: Place; to: Place } | undefined>
  row: { from: number; to: number }
  /** The strip's own scroll, where it moves with the tabs. */
  scroll: { from: number; to: number } | null
}

/** What the tabs draw their places from. */
export interface PlacesValues {
  places: SharedValue<StripPlaces>
  progress: SharedValue<number>
}

/** A strip as it is drawn now, for one that takes over from it. */
export interface DrawnStrip {
  ready: boolean
  tabs: Record<string, Place>
  row: number
  left: number
  right: number
  /** It was still easing. */
  moving: boolean
}

/** How a change of a strip's tabs is drawn. */
export interface StripMove {
  duration: number
  /** Where the selected tab's pill goes, which moves with its label. */
  pill: { left: number; right: number } | undefined
  /** Where the strip is scrolled to, and goes, when it must follow. */
  scroll: { from: number; to: number } | null
  /** Under Reduce Motion: the whole fade, out and back in. */
  fade: number | undefined
}

function between(from: number, to: number, progress: number): number {
  'worklet'
  return from + (to - from) * progress
}

/** Where a tab is at `progress`; none for one not placed yet. */
export function placeNow(
  places: StripPlaces,
  id: string,
  progress: number
): Place | undefined {
  'worklet'
  const span = places.tabs[id]
  if (span == null) return undefined
  return {
    x: between(span.from.x, span.to.x, progress),
    width: between(span.from.width, span.to.width, progress),
    opacity: between(span.from.opacity, span.to.opacity, progress)
  }
}

export function rowNow(places: StripPlaces, progress: number): number {
  'worklet'
  return between(places.row.from, places.row.to, progress)
}

/** Everything where `layout` has it. */
function resting(layout: Pick<StripLayout, 'tabs' | 'row'>): StripPlaces {
  'worklet'
  const tabs: StripPlaces['tabs'] = {}
  for (const id of Object.keys(layout.tabs))
    tabs[id] = { from: layout.tabs[id], to: layout.tabs[id] }
  return {
    ready: true,
    tabs,
    row: { from: layout.row, to: layout.row },
    scroll: null
  }
}

/**
 * From where everything stands to `layout`. A tab that was not there opens
 * from nothing, right after the one before it.
 */
function towards(
  was: StripPlaces,
  progress: number,
  layout: StripLayout,
  scroll: StripPlaces['scroll']
): StripPlaces {
  'worklet'
  const tabs: StripPlaces['tabs'] = {}
  let end = 0
  for (const id of layout.order) {
    const from = placeNow(was, id, progress) ?? { x: end, width: 0, opacity: 0 }
    tabs[id] = { from, to: layout.tabs[id] }
    end = from.x + from.width
  }
  return {
    ready: true,
    tabs,
    row: { from: rowNow(was, progress), to: layout.row },
    scroll
  }
}

/**
 * A fade as short as half of `fade` eases at both ends: easing out alone, it
 * would be all but over in its first frame.
 */
const FADE_EASING = Easing.inOut(Easing.quad)

const EMPTY: StripPlaces = {
  ready: false,
  tabs: {},
  row: { from: 0, to: 0 },
  scroll: null
}

/** The places of one strip's tabs, on the thread that runs its animations. */
export interface StripMotion extends PlacesValues {
  /** The row's opacity, below 1 only through a Reduce Motion fade. */
  veil: SharedValue<number>
  /** Whether the strip's scroll is moving with its tabs. */
  scrolling: SharedValue<boolean>
  scroller: AnimatedRef<ScrollView>
  /** A change is under way. */
  moving: React.RefObject<boolean>
  /** Places everything at once. */
  stand: (layout: StripLayout) => void
  /** Eases everything from where it stands, the pill and the scroll with it. */
  ease: (layout: StripLayout, move: StripMove) => void
  /** Leaves the strip's scroll to the finger that took it. */
  letScroll: () => void
  drawn: () => DrawnStrip
}

/**
 * `start` is another strip's, as it was drawn when this one took over from
 * it; `onSettled` hears the end of a change that nothing overtook.
 */
export function useStripMotion(options: {
  start: DrawnStrip | undefined
  left: SharedValue<number>
  right: SharedValue<number>
  onSettled: () => void
}): StripMotion {
  const { start, left, right } = options
  const places = useSharedValue<StripPlaces>(
    start == null ? EMPTY : resting(start)
  )
  const progress = useSharedValue(1)
  const veil = useSharedValue(1)
  const scrolling = useSharedValue(false)
  const scroller = useAnimatedRef<ScrollView>()
  const moving = useRef(false)
  const move = useRef(0)
  const onSettled = useRef(options.onSettled)
  onSettled.current = options.onSettled
  return useMemo(() => {
    const settled = (id: number): void => {
      if (id !== move.current) return
      moving.current = false
      onSettled.current()
    }
    return {
      places,
      progress,
      veil,
      scrolling,
      scroller,
      moving,
      stand: layout => {
        places.value = resting(layout)
      },
      ease: (layout, { duration, pill, scroll, fade }) => {
        const id = ++move.current
        moving.current = true
        // In one call, so that all of it starts in the same frame.
        scheduleOnUI(() => {
          'worklet'
          const timing = {
            duration,
            easing: EASE_OUT,
            reduceMotion: ReduceMotion.Never
          }
          if (fade != null) {
            // Out where it stands, across unseen, in where it goes.
            const half = { ...timing, duration: fade / 2, easing: FADE_EASING }
            veil.value = withTiming(0, half, done => {
              if (done !== true) return
              places.value = resting(layout)
              progress.value = 1
              if (pill != null) {
                left.value = pill.left
                right.value = pill.right
              }
              if (scroll != null)
                requestAnimationFrame(() => {
                  scrollTo(scroller, scroll.to, 0, false)
                })
              veil.value = withTiming(1, half)
              scheduleOnRN(settled, id)
            })
            return
          }
          places.value = towards(places.value, progress.value, layout, scroll)
          scrolling.value = scroll != null
          if (pill != null) {
            left.value = withTiming(pill.left, timing)
            right.value = withTiming(pill.right, timing)
          }
          progress.value = 0
          progress.value = withTiming(1, timing, done => {
            if (done !== true) return
            // Once more with the row at its full width, which the last frame
            // may have drawn only after it was scrolled.
            requestAnimationFrame(() => {
              if (scroll != null && scrolling.value)
                scrollTo(scroller, scroll.to, 0, false)
              scrolling.value = false
            })
            scheduleOnRN(settled, id)
          })
        })
      },
      letScroll: () => {
        scrolling.value = false
      },
      drawn: () =>
        readNow(() => {
          'worklet'
          const now = places.value
          const at = progress.value
          const tabs: Record<string, Place> = {}
          for (const id of Object.keys(now.tabs))
            tabs[id] = placeNow(now, id, at)!
          return {
            ready: now.ready,
            tabs,
            row: rowNow(now, at),
            left: left.value,
            right: right.value,
            moving: at < 1
          }
        })
    }
  }, [places, progress, veil, scrolling, scroller, left, right])
}

/** Scrolls the strip with its tabs, a frame at a time; draws nothing. */
export function StripScroll({ motion }: { motion: StripMotion }): null {
  const { places, progress, scrolling, scroller } = motion
  useAnimatedReaction(
    () => {
      const { scroll } = places.value
      return scrolling.value && scroll != null
        ? between(scroll.from, scroll.to, progress.value)
        : null
    },
    offset => {
      if (offset != null) scrollTo(scroller, offset, 0, false)
    }
  )
  return null
}
