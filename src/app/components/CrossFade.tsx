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
import { EASE_OUT, MOVE_OUT } from './presenceMotion'
import { Reveal } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

type Node = React.ComponentRef<typeof View>

/** Which edge of a `pinned` box never moves; `center` moves neither way. */
export type PinnedEdge = 'start' | 'end' | 'center'

/** The height of a `center` box's room, in rem: more than a line of words. */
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
   * What changes it can move it as well. On the phones with Reduce Motion on,
   * the old is then gone at once, not seen to fade where it has not stood.
   */
  moves?: boolean
  /**
   * For a place whose left edge moves as its width does: the edge it is held
   * to. Its width and height then ease from one's to the other's, and what
   * shares its row gives way. It takes no touches of its own.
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
 */
export function CrossFade(props: CrossFadeProps): React.ReactElement {
  const { pinned, atOnce = false } = props
  if (pinned == null) return <InPlace {...props} />
  return atOnce && pinned !== 'center' ? (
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
  leaving: Leaving[]
}

function useTurns(
  id: string | null,
  children: React.ReactNode,
  shown: React.RefObject<Node | null>,
  turning?: Turning
): Turns & { gone: (key: number) => void } {
  const [turns, setTurns] = useState<Turns>({ id, count: 0, leaving: [] })
  const last = useRef(children)
  const { vanishes } = useTurning(turning)
  if (turns.id !== id) {
    const node = shown.current as unknown as HTMLElement | null
    setTurns({
      id,
      count: turns.count + 1,
      leaving:
        turns.id == null || vanishes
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

/**
 * For the two that could otherwise run over what stands beside or below them,
 * on the phones: with Reduce Motion on the old is gone at once, as what moves
 * for it is unseen at once (`useMovedTransition`). `always`, with motion on
 * too: the old has faded out before the new comes in.
 */
type Turning = 'always' | 'reduced'

function useTurning(turning: Turning | undefined): {
  vanishes: boolean
  turns: boolean
} {
  const reduced = useMotionPreference(true)
  const phone = Platform.OS !== 'web'
  return {
    vanishes: phone && reduced && turning != null,
    turns: phone && !reduced && turning === 'always'
  }
}

/** What is shown now, fading in unless it was there from the first. */
function Shown({
  ref,
  fresh,
  turning,
  onLayout,
  children
}: {
  ref: React.RefObject<Node | null>
  fresh: boolean
  turning?: Turning
  onLayout?: (event: LayoutChangeEvent) => void
  children: React.ReactNode
}): React.ReactElement {
  return fresh ? (
    <Fresh ref={ref} turning={turning} onLayout={onLayout}>
      {children}
    </Fresh>
  ) : (
    <View ref={ref} onLayout={onLayout}>
      {children}
    </View>
  )
}

function Fresh({
  turning,
  ...rest
}: React.ComponentProps<typeof FadesIn> & {
  turning?: Turning
}): React.ReactElement {
  const { turns, vanishes } = useTurning(turning)
  return <FadesIn {...rest} turns={turns} lands={vanishes} />
}

/** Fades out under the new children, out of the layout. */
function FadingOut({
  name,
  place,
  turning,
  onGone,
  children
}: {
  name: number
  place: ViewStyle
  turning?: Turning
  onGone: (name: number) => void
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(1)
  const turns = useRef(false)
  turns.current = useTurning(turning).turns
  useFadeStart(() => {
    opacity.value = fromFirstFrame(
      withTiming(0, turns.current ? MOVE_OUT : LEAVE, done => {
        if (done === true) scheduleOnRN(onGone, name)
      })
    )
  })
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View aria-hidden style={[styles.leaving, place, style]}>
      {children}
    </Animated.View>
  )
}

/** Held at its left edge, by the layout it is in. */
function InPlace({
  id,
  resizes = false,
  rewraps = false,
  moves = false,
  style,
  testID,
  children
}: Omit<
  CrossFadeProps,
  'pinned' | 'room' | 'atOnce' | 'size'
>): React.ReactElement {
  const shown = useRef<Node>(null)
  const turning = rewraps ? 'always' : resizes || moves ? 'reduced' : undefined
  const { count, leaving, gone } = useTurns(id, children, shown, turning)
  const drawn = (
    <>
      {leaving.map(each => (
        <FadingOut
          key={`leaving ${each.key}`}
          name={each.key}
          place={
            each.width == null ? styles.across : { left: 0, width: each.width }
          }
          turning={turning}
          onGone={gone}
        >
          {each.children}
        </FadingOut>
      ))}
      {id != null && (
        <Shown key={count} ref={shown} fresh={count > 0} turning={turning}>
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
  const { count, leaving, gone } = useTurns(id, children, shown, 'always')
  const width = useRoom(room)
  return (
    <View testID={testID} style={[styles.box, styles.untouched, style]}>
      {leaving.map(each => (
        <FadingOut
          key={`leaving ${each.key}`}
          name={each.key}
          place={{ ...styles[pinned], width }}
          turning="always"
          onGone={gone}
        >
          {each.children}
        </FadingOut>
      ))}
      {id != null && (
        <Shown key={count} ref={shown} fresh={count > 0} turning="always">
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
    const node = shown.current as unknown as HTMLElement | null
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
          pinned === 'center' && {
            height: high,
            marginLeft: -wide / 2,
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
  }
}
