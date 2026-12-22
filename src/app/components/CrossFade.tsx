import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { FADE_IN, FADE_OUT } from './presenceMotion'

interface Copy {
  id: string
  /** What it holds, which the old copy keeps as it leaves. */
  node: React.ReactNode
  /** Its width as last laid out, which it keeps out of the flow. */
  width?: number
}

/**
 * The copy drawn in the flow: its view, drawn once, the children it is to
 * hold, and until when its fade in holds them as first drawn.
 */
interface DrawnCopy extends Copy {
  element: React.ReactElement
  fadeEnds: number
}

/** What the copy around it holds. */
const Held = createContext<React.ReactNode>(null)

/**
 * A copy's contents, drawn again as they change without the view around them,
 * in the same commit as the host's: a box that eases its height around them
 * (`Reveal`) then sees their new one.
 */
function Latest(): React.ReactElement {
  return <>{useContext(Held)}</>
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
  style,
  children
}: {
  id: string
  /** Fades in as it is first drawn too, rather than standing there at once. */
  appear?: boolean
  /**
   * Where the old copy is drawn over the new: across the box, and no narrower
   * than it was laid out, so its text keeps its lines in a box that narrows
   * (`stretch`), or at its trailing edge at its own width (`end`, for a
   * button whose label changes length).
   */
  anchor?: 'stretch' | 'end'
  /**
   * Holds a new copy as first drawn through its fade in, though its host
   * draws it again meanwhile: for words and pictures with nothing in them to
   * press, whose handlers would be held back with them.
   */
  hold?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  // What its first draw shows stands, unless it appears; whatever comes
  // later fades in.
  const first = useRef(appear ? null : id)
  // What the last commit drew: none before the first. A draw given up for a
  // newer one (a transition's) leaves nothing here.
  const drawn = useRef<DrawnCopy | null>(null)
  // Each copy's width as laid out in the flow: out of it, an old copy keeps
  // that width rather than wrapping to the new one's.
  const widths = useRef(new Map<string, number>())
  const [shownId, setShownId] = useState(id)
  const [leaving, setLeaving] = useState<Copy | null>(null)
  if (shownId !== id) {
    setShownId(id)
    const old = drawn.current
    setLeaving(
      old == null
        ? null
        : { id: old.id, node: old.node, width: widths.current.get(old.id) }
    )
  }
  // Out of the flow for one commit, the old copy is then taken away, so its
  // fade out plays from where it stands over the new one.
  useEffect(() => {
    if (leaving != null) setLeaving(null)
  }, [leaving])
  const box = useRef<React.ComponentRef<typeof View>>(null)
  // On the web Reanimated fades out a copy of its own of the old one, placed
  // where it last read it on the page, which is not where it stands once a
  // box above has started to ease. It goes to the top of this box, where the
  // old one stood, and moves with it.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || leaving != null) return
    const node = box.current as unknown as HTMLElement | null
    for (const child of Array.from(node?.children ?? [])) {
      const { style } = child as HTMLElement
      if (style.position === 'absolute') style.top = '0px'
    }
  }, [leaving])
  // The copy's own view is drawn once per `id`, whatever the host draws
  // again meanwhile: Reanimated on the web hides an entering view only in its
  // first draw, so a second draw before its fade starts would show it whole.
  // What it holds follows the host's children through `Latest`, which draws
  // them again on its own, the view around it untouched. With `hold` those
  // stay as first drawn through the fade in. It fades out only as the old
  // copy: drawn with no exit of its own, it goes with whatever holds it, such
  // as a sheet that has slid away, rather than fading in again where it stood.
  // Only the very first copy stands: one drawn again after another (Sort
  // back after Cancel) fades in like any other.
  const entering =
    drawn.current == null && id === first.current ? undefined : FADE_IN
  const [, redraw] = useState(0)
  const now = Date.now()
  let copy = drawn.current
  if (copy?.id !== id) {
    copy = {
      id,
      node: children,
      element: (
        <Animated.View
          key={id}
          entering={entering}
          onLayout={event => {
            widths.current.set(id, event.nativeEvent.layout.width)
          }}
        >
          <Latest />
        </Animated.View>
      ),
      fadeEnds: entering == null || !hold ? 0 : now + FADE_IN_MS + FRAMES_MS
    }
  } else if (!hold || now >= copy.fadeEnds) copy = { ...copy, node: children }
  useLayoutEffect(() => {
    drawn.current = copy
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
  const copies = [
    <Held.Provider key={id} value={copy.node}>
      {copy.element}
    </Held.Provider>
  ]
  if (leaving != null && leaving.id !== id)
    copies.push(
      <Held.Provider key={leaving.id} value={leaving.node}>
        <Animated.View
          key={leaving.id}
          exiting={FADE_OUT}
          pointerEvents="none"
          aria-hidden
          style={
            leaving.width == null
              ? OVER[anchor]
              : anchor === 'end'
                ? { ...OVER.end, width: leaving.width + 1 }
                : { ...OVER.stretch, minWidth: leaving.width }
          }
        >
          {/* The same contents it drew in the flow, not drawn anew. */}
          <Latest />
        </Animated.View>
      </Held.Provider>
    )
  return (
    <View ref={box} style={style}>
      {copies}
    </View>
  )
}

const OVER = {
  stretch: { position: 'absolute', top: 0, left: 0, right: 0 },
  // Its contents stand at its end, at their own width. The box is a point
  // wider than they were laid out: the web reports a width as a whole number
  // of pixels, and one rounded down would break a label onto a second line.
  end: { position: 'absolute', top: 0, right: 0, alignItems: 'flex-end' }
} satisfies Record<string, ViewStyle>
