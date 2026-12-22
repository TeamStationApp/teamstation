import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { FADE_IN, FADE_OUT } from './presenceMotion'

interface Copy {
  id: string
  node: React.ReactNode
  /** What its contents drew from, so the old copy keeps them as it leaves. */
  source?: Source
  /** Its width as last laid out, which it keeps out of the flow. */
  width?: number
}

/** The old copy, on its way out. */
interface LeavingCopy extends Copy {
  /**
   * Drawn where the fade out is to start. On the web, Reanimated reads where a
   * view is on screen only as it is drawn, and the swap's own commit is read
   * before what comes later on the page (a `Reveal` that grows with the same
   * change) is laid out at the size it starts from: the copy is drawn once
   * more after.
   */
  placed: boolean
}

/** What a copy's contents draw, and who to tell when it changes. */
interface Source {
  node: React.ReactNode
  listeners: Set<() => void>
}

/**
 * The copy drawn in the flow: its view, drawn once, the children it is to
 * hold, and until when its fade in holds them as first drawn.
 */
interface DrawnCopy extends Copy {
  source: Source
  element: React.ReactElement
  fadeEnds: number
}

/** A copy's contents: its source's children, drawn again as they change. */
function Latest({ source }: { source: Source }): React.ReactElement {
  const [, redraw] = useState(0)
  useLayoutEffect(() => {
    const listener = (): void => {
      redraw(count => count + 1)
    }
    source.listeners.add(listener)
    return () => {
      source.listeners.delete(listener)
    }
  }, [source])
  return <>{source.node}</>
}

/** `FADE_IN`'s length, and a few frames more before it starts. */
const FADE_IN_MS = 160
const FRAMES_MS = 50

/**
 * One thing taking another's place where it stands, without the box it sits
 * in growing while they cross: the new copy fades in in the flow while the
 * old one, drawn over it out of the flow (`position: 'absolute'`), fades out.
 * `id` names what is drawn; a new `id` starts the swap. The first draw stands
 * at once unless it `appear`s.
 */
export function CrossFade({
  id,
  appear = false,
  anchor = 'stretch',
  hold = false,
  fill = false,
  style,
  children
}: {
  id: string
  /** Fades in as it is first drawn too, rather than standing there at once. */
  appear?: boolean
  /**
   * Where the old copy is drawn over the new: across the box (`stretch`, for
   * text that wraps to the box), or at its trailing edge at its own width
   * (`end`, for a button whose label changes length).
   */
  anchor?: 'stretch' | 'end'
  /**
   * Holds a new copy as first drawn through its fade in, though its host
   * draws it again meanwhile: for words and pictures with nothing in them to
   * press, whose handlers would be held back with them.
   */
  hold?: boolean
  /** Each copy is as tall as the box, whose height its `style` gives it. */
  fill?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  // What its first draw shows stands, unless it appears; whatever comes
  // later fades in.
  const first = useRef(appear ? null : id)
  // What the last commit drew, for the copy that leaves.
  const last = useRef<Copy>({ id, node: children })
  // Each copy's width as laid out in the flow: out of it, an old copy at the
  // box's end keeps that width rather than wrapping to the new one's.
  const widths = useRef(new Map<string, number>())
  const [shownId, setShownId] = useState(id)
  const [leaving, setLeaving] = useState<LeavingCopy | null>(null)
  if (shownId !== id) {
    setShownId(id)
    setLeaving({
      ...last.current,
      width: widths.current.get(last.current.id),
      placed: Platform.OS !== 'web'
    })
  }
  useLayoutEffect(() => {
    last.current = { id, node: children, source: drawn.current?.source }
  })
  // Out of the flow and in its place, the old copy is then taken away, so its
  // fade out plays from where it stands over the new one. On the web that is
  // before the next frame, which may move the box: Reanimated would draw the
  // copy where it last read it on screen, off the box by as much as that moved.
  useLayoutEffect(() => {
    if (leaving == null || Platform.OS !== 'web') return
    setLeaving(leaving.placed ? null : { ...leaving, placed: true })
  }, [leaving])
  useEffect(() => {
    if (leaving != null && Platform.OS !== 'web') setLeaving(null)
  }, [leaving])
  // The copy's own view is drawn once per `id`, whatever the host draws
  // again meanwhile: Reanimated on the web hides an entering view only in its
  // first draw, so a second draw before its fade starts would show it whole.
  // What it holds follows the host's children through `Latest`, which draws
  // them again on its own, the view around it untouched. With `hold` those
  // stay as first drawn through the fade in. It fades out only as the old
  // copy: drawn with no exit of its own, it goes with whatever holds it, such
  // as a sheet that has slid away, rather than fading in again where it stood.
  const drawn = useRef<DrawnCopy | null>(null)
  // Only the very first copy stands: one drawn again after another (Sort
  // back after Cancel) fades in like any other.
  const entering =
    drawn.current == null && id === first.current ? undefined : FADE_IN
  const [, redraw] = useState(0)
  const now = Date.now()
  let copy = drawn.current
  if (copy?.id !== id) {
    const source: Source = { node: children, listeners: new Set() }
    copy = {
      id,
      node: children,
      source,
      element: (
        <Animated.View
          key={id}
          entering={entering}
          style={fill && FILLS}
          onLayout={event => {
            widths.current.set(id, event.nativeEvent.layout.width)
          }}
        >
          <Latest source={source} />
        </Animated.View>
      ),
      fadeEnds: entering == null || !hold ? 0 : now + FADE_IN_MS + FRAMES_MS
    }
    drawn.current = copy
  } else if (!hold || now >= copy.fadeEnds) copy.node = children
  const current = copy.element
  // Hands the children drawn now to the copy's contents, before paint.
  useLayoutEffect(() => {
    const at = drawn.current
    if (at == null || at.source.node === at.node) return
    at.source.node = at.node
    for (const listener of at.source.listeners) listener()
  })
  // Draws again once the fade is over, for children held back through it.
  useEffect(() => {
    const wait = (drawn.current?.fadeEnds ?? 0) - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(() => {
      redraw(count => count + 1)
    }, wait)
    return () => {
      clearTimeout(timer)
    }
  }, [id])
  // One list, so the old copy keeps its view as it moves out of the flow.
  const copies = [current]
  if (leaving != null && leaving.id !== id)
    copies.push(
      <Animated.View
        key={leaving.id}
        exiting={FADE_OUT}
        pointerEvents="none"
        aria-hidden
        style={
          anchor === 'end'
            ? [
                OVER_END,
                leaving.width == null ? null : { width: leaving.width }
              ]
            : fill
              ? OVER_ALL
              : OVER
        }
      >
        {/* The same contents it drew in the flow, not drawn anew. */}
        {leaving.source == null ? (
          leaving.node
        ) : (
          <Latest source={leaving.source} />
        )}
      </Animated.View>
    )
  return <View style={style}>{copies}</View>
}

const OVER: ViewStyle = { position: 'absolute', top: 0, left: 0, right: 0 }
const FILLS: ViewStyle = { flex: 1 }
const OVER_ALL: ViewStyle = { ...OVER, bottom: 0 }
const OVER_END: ViewStyle = { position: 'absolute', top: 0, right: 0 }
