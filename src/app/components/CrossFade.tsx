import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useTheme } from '../theme/ThemeContext'
import { type BoxSize, useEasedSize } from './easedSize'
import { FadesIn, useFadeStart } from './FadesIn'
import { fromFirstFrame } from './fromFirstFrame'
import { EASE_OUT, MOVE_OUT, useSnaps } from './presenceMotion'
import { Reveal } from './Reveal'
import { useMotionPreference } from './useMotionPreference'
import type { WebElement } from './webElement'

type Node = React.ComponentRef<typeof View>

/**
 * Which edge of a `pinned` box never moves; `center` moves neither way.
 * `startMiddle` is held at its start, and what it shows to its middle as its
 * height eases, as `center` is.
 */
export type PinnedEdge = 'start' | 'end' | 'center' | 'startMiddle'

/** The height of a room held to its box's middle, in rem: more than a line. */
const CENTER_HEIGHT = 3

/** As `FADE_OUT`. */
const LEAVE = {
  duration: 120,
  easing: EASE_OUT,
  // It is the motion Reduce Motion asks for.
  reduceMotion: ReduceMotion.Never
}

export interface CrossFadeProps {
  /**
   * Names what it shows. When it changes, what was shown fades out where it
   * stands while the new children fade in. Null shows nothing.
   */
  id: string | null
  /**
   * Eases a change of height between the two, moving what is below. For
   * children that can differ in height; not with `pinned`.
   */
  resizes?: boolean
  /**
   * With `resizes`: its words can wrap anew between renders (`Reveal`). On the
   * phones the old have faded out before the new come.
   */
  rewraps?: boolean
  /**
   * For a place whose left edge moves as its width does: the edge it is held
   * to. Its width and height then ease from one's to the other's, and what
   * shares its row gives way. It takes no touches of its own. `startMiddle` is
   * for one in a row that centres what it holds, beside something shorter: the
   * winner's star beside a name in the stacked hero.
   */
  pinned?: PinnedEdge
  /**
   * The width a `pinned` one has to draw in, in rem at the usual text size:
   * more than it needs.
   */
  room?: number
  /**
   * One pinned to its start or its end takes each new size at once, in the
   * layout of the render that changes it: for a row whose other side fades to
   * the width that leaves it, and whose words that render may wrap anew. On
   * the phones the old has faded out there before the new comes.
   */
  atOnce?: boolean
  /** The size a `pinned` one's children always have; measured otherwise. */
  size?: Required<BoxSize>
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

/**
 * Changes one thing for another in one place. Its first draw stands still,
 * and so does one whose `id` stays, whatever its children do. Until it first
 * changes it is a view around its children and no more, so a table or a long
 * list can hold one for each thing that may change.
 *
 * On the phones with Reduce Motion on (`useSnaps`), one that takes another size
 * moves what is around it, and changes at once: one that `resizes`, one that is
 * `pinned`, and any that comes from nothing or leaves to it. The others fade,
 * what goes no further than the new children reach.
 */
export function CrossFade(props: CrossFadeProps): React.ReactElement {
  const { pinned, resizes = false } = props
  return pinned != null || resizes ? (
    <Sized {...props} />
  ) : (
    <InPlace {...props} />
  )
}

/** One whose size is its row's or its page's too. */
function Sized(props: CrossFadeProps): React.ReactElement {
  const { id, pinned, atOnce = false, size, style, testID, children } = props
  if (useSnaps())
    return (
      <View
        testID={testID}
        style={[
          pinned != null && [styles.box, styles.untouched],
          style,
          size != null && sizeOf(id, size)
        ]}
      >
        {id != null && children}
      </View>
    )
  if (pinned == null) return <InPlace {...props} />
  return atOnce && (pinned === 'start' || pinned === 'end') ? (
    <AtOnce {...props} pinned={pinned} />
  ) : (
    <Pinned {...props} pinned={pinned} />
  )
}

/** What was shown, as it was last drawn, fading out. */
interface Leaving {
  key: number
  children: React.ReactNode
  /** The width it had. */
  width: number | undefined
}

interface Turns {
  id: string | null
  /** How many times it has changed: names what is shown now. */
  count: number
  /** What is shown now came where nothing was. */
  alone: boolean
  leaving: Leaving[]
}

function useTurns(
  id: string | null,
  children: React.ReactNode,
  shown: React.RefObject<Node | null>
): Turns & { gone: (key: number) => void } {
  const [turns, setTurns] = useState<Turns>({
    id,
    count: 0,
    alone: false,
    leaving: []
  })
  const last = useRef(children)
  if (turns.id !== id) {
    const node = shown.current as unknown as WebElement | null
    setTurns({
      id,
      count: turns.count + 1,
      alone: turns.id == null,
      leaving:
        turns.id == null
          ? turns.leaving
          : [
              ...turns.leaving,
              {
                key: turns.count,
                children: last.current,
                width: node?.getBoundingClientRect().width
              }
            ]
    })
  }
  useLayoutEffect(() => {
    last.current = children
  })
  const gone = useCallback((key: number) => {
    setTurns(now => ({
      ...now,
      leaving: now.leaving.filter(each => each.key !== key)
    }))
  }, [])
  return { ...turns, gone }
}

/** What is shown now, fading in unless it was there from the first. */
function Shown({
  ref,
  fresh,
  alone = false,
  turns,
  onLayout,
  children
}: {
  ref: React.RefObject<Node | null>
  fresh: boolean
  alone?: boolean
  turns?: boolean
  onLayout?: (event: LayoutChangeEvent) => void
  children: React.ReactNode
}): React.ReactElement {
  return fresh ? (
    <Fresh ref={ref} alone={alone} turns={turns} onLayout={onLayout}>
      {children}
    </Fresh>
  ) : (
    <View ref={ref} onLayout={onLayout}>
      {children}
    </View>
  )
}

function Fresh({
  alone,
  ...rest
}: React.ComponentProps<typeof FadesIn> & {
  alone: boolean
}): React.ReactElement {
  const { ref, onLayout, children } = rest
  return useSnaps() && alone ? (
    <View ref={ref} onLayout={onLayout}>
      {children}
    </View>
  ) : (
    <FadesIn {...rest} />
  )
}

/** Fades out under the new children, out of the layout. */
function FadingOut({
  name,
  place,
  turns = false,
  onGone,
  children
}: {
  name: number
  place: ViewStyle
  /** Has gone before what takes its place comes (`FadesIn`). */
  turns?: boolean
  onGone: (name: number) => void
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(1)
  const snaps = useSnaps()
  useFadeStart(() => {
    opacity.value = fromFirstFrame(
      withTiming(0, turns ? MOVE_OUT : LEAVE, done => {
        if (done === true) scheduleOnRN(onGone, name)
      })
    )
  })
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      aria-hidden
      style={[styles.leaving, place, snaps && styles.within, style]}
    >
      {children}
    </Animated.View>
  )
}

/** Held at its left edge, by the layout it is in. */
function InPlace({
  id,
  resizes = false,
  rewraps = false,
  style,
  testID,
  children
}: Omit<
  CrossFadeProps,
  'pinned' | 'room' | 'atOnce' | 'size'
>): React.ReactElement {
  const shown = useRef<Node>(null)
  const { count, alone, leaving, gone } = useTurns(id, children, shown)
  const turns = rewraps && Platform.OS !== 'web'
  const drawn = (
    <>
      {leaving.map(each => (
        <FadingOut
          key={`leaving ${each.key}`}
          name={each.key}
          place={
            each.width == null ? styles.across : { left: 0, width: each.width }
          }
          turns={turns}
          onGone={gone}
        >
          {each.children}
        </FadingOut>
      ))}
      {id != null && (
        <Shown
          key={count}
          ref={shown}
          fresh={count > 0}
          alone={alone}
          turns={turns}
        >
          {children}
        </Shown>
      )}
    </>
  )
  return resizes ? (
    <Reveal
      resizes
      rewraps={rewraps}
      overhang={Math.max(0, ...leaving.map(({ width = 0 }) => width))}
      style={style}
      testID={testID}
    >
      <View>{drawn}</View>
    </Reveal>
  ) : (
    <View style={style} testID={testID}>
      {drawn}
    </View>
  )
}

/** The width of the room a pinned one has to draw in. */
function useRoom(room: number): number {
  const theme = useTheme()
  // The room keeps up with the phone's text size, as the words in it do.
  return theme.rem(room) * Math.max(1, useWindowDimensions().fontScale)
}

/** Held at an edge, at the size of what it shows now, in the row's layout. */
function AtOnce({
  id,
  pinned,
  room = 0,
  style,
  testID,
  children
}: Omit<CrossFadeProps, 'pinned' | 'resizes' | 'atOnce' | 'size'> & {
  pinned: 'start' | 'end'
}): React.ReactElement {
  const shown = useRef<Node>(null)
  const { count, leaving, gone } = useTurns(id, children, shown)
  const width = useRoom(room)
  const turns = Platform.OS !== 'web'
  return (
    <View testID={testID} style={[styles.box, styles.untouched, style]}>
      {leaving.map(each => (
        <FadingOut
          key={`leaving ${each.key}`}
          name={each.key}
          place={{ ...styles[pinned], width }}
          turns={turns}
          onGone={gone}
        >
          {each.children}
        </FadingOut>
      ))}
      {id != null && (
        <Shown key={count} ref={shown} fresh={count > 0} turns={turns}>
          {children}
        </Shown>
      )}
    </View>
  )
}

/**
 * Held at another edge. Its box takes the room in the row and eases to each
 * new size; the box inside, pinned to the same edge, never changes, so what
 * goes fades exactly where it stood.
 */
function Pinned({
  id,
  pinned,
  room = 0,
  size,
  style,
  testID,
  children
}: Omit<CrossFadeProps, 'pinned' | 'resizes' | 'atOnce'> & {
  pinned: PinnedEdge
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const shown = useRef<Node>(null)
  const { count, leaving, gone } = useTurns(id, children, shown)
  const {
    box,
    style: eased,
    resize
  } = useEasedSize(size == null ? undefined : sizeOf(id, size))
  // The change its box was last sized for: a size its words take later, as a
  // font arrives, is taken at once.
  const sized = useRef<number | undefined>(size == null ? undefined : count)
  const fit = (next: BoxSize): void => {
    const changed = sized.current !== undefined && sized.current !== count
    sized.current = count
    resize(next, changed && !reduced)
  }
  useLayoutEffect(() => {
    if (sized.current === count) return
    if (size != null || id == null) {
      fit(sizeOf(id, size))
      return
    }
    const node = shown.current as unknown as WebElement | null
    if (node?.offsetParent == null) return
    const { width, height } = node.getBoundingClientRect()
    fit({ width, height })
  })
  const wide = useRoom(room)
  const high = useRoom(CENTER_HEIGHT)
  return (
    <Animated.View ref={box} testID={testID} style={[styles.box, style, eased]}>
      <View
        style={[
          styles.room,
          styles[pinned],
          { width: wide },
          pinned === 'center' && { marginLeft: -wide / 2 },
          (pinned === 'center' || pinned === 'startMiddle') && {
            height: high,
            marginTop: -high / 2
          }
        ]}
      >
        {leaving.map(each => (
          <FadingOut
            key={`leaving ${each.key}`}
            name={each.key}
            place={leavingAt[pinned]}
            onGone={gone}
          >
            {each.children}
          </FadingOut>
        ))}
        {id != null && (
          <Shown
            key={count}
            ref={shown}
            fresh={count > 0}
            onLayout={
              size == null
                ? event => {
                    const { width, height } = event.nativeEvent.layout
                    fit({ width, height })
                  }
                : undefined
            }
          >
            {children}
          </Shown>
        )}
      </View>
    </Animated.View>
  )
}

const NOTHING = { width: 0, height: 0 }

/** Showing nothing, one whose children always have the same size keeps its height. */
function sizeOf(id: string | null, size: BoxSize | undefined): BoxSize {
  if (size == null) return NOTHING
  return id == null ? { ...size, width: 0 } : size
}

const styles = StyleSheet.create({
  leaving: { position: 'absolute', top: 0, pointerEvents: 'none' },
  across: { left: 0, right: 0 },
  within: { bottom: 0, overflow: 'hidden' },
  box: { flexShrink: 0 },
  untouched: { pointerEvents: 'none' },
  room: { position: 'absolute', pointerEvents: 'none' },
  start: { top: 0, left: 0, alignItems: 'flex-start' },
  end: { top: 0, right: 0, alignItems: 'flex-end' },
  center: {
    top: '50%',
    left: '50%',
    alignItems: 'center',
    justifyContent: 'center'
  },
  startMiddle: {
    top: '50%',
    left: 0,
    alignItems: 'flex-start',
    justifyContent: 'center'
  }
})

/** Where each edge's room holds what goes: where it held it before. */
const leavingAt: Record<PinnedEdge, ViewStyle> = {
  start: { left: 0 },
  end: { right: 0 },
  center: {
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center'
  },
  startMiddle: { left: 0, bottom: 0, justifyContent: 'center' }
}
