import React, {
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Platform,
  type StyleProp,
  Text,
  type TextProps,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import {
  endFadeOnceIn,
  endFades,
  hideCopy,
  holdAround,
  keepAcross
} from './leavingCopy'
import {
  type FADE_IN,
  type FADE_OUT,
  type FadeBegun,
  fadeInFrom,
  fadeOutFrom,
  strengthComing,
  strengthGoing
} from './presenceMotion'
import { Reveal, type RevealProps } from './Reveal'

const AnimatedText = Animated.createAnimatedComponent(Text)

/** What a place shows now, and how it comes and goes (`useFading`). */
export interface Fade {
  /** What it shows, by name; null for nothing. */
  id: string | null
  children: React.ReactNode
  entering?: typeof FADE_IN
  exiting?: typeof FADE_OUT
  /** The view that draws it. */
  view: React.RefObject<any>
}

/**
 * One place whose content changes: what it shows is named by `id`, and when
 * the name changes the old content fades out where it stands as the new fades
 * in, drawn by `Faded`. Nothing fades when it is first drawn, nor while it is
 * not `shown`: what draws it brings it in and takes it away.
 *
 * In a browser Reanimated fades a copy of what went, from where it last saw
 * it as it was drawn, which what grew above it since has moved. So what goes
 * is drawn twice more before the frame is painted: once with its fade, and
 * once after everything else of that render has been placed. It has its fade
 * only then: a view that goes with the screen around it leaves no copy over
 * the next one. What it stands in keeps its size until the next is drawn
 * (`holdAround`).
 *
 * A change during the fade before it goes on from what is drawn, in a
 * browser: what was still coming goes from the strength it had, and what was
 * still going, asked for again, comes back from its own.
 */
export function useFading(
  id: string | null,
  children: React.ReactNode,
  shown = true
): Fade {
  const [drawn, setDrawn] = useState<{
    id: string | null
    going: boolean
    /** The strength it goes from, or comes from. */
    from?: number
  }>({ id, going: false })
  const kept = useRef(children)
  // On show at the last commit.
  const standing = useRef(false)
  const view = useRef<any>(null)
  const release = useRef<() => void>(undefined)
  // What it shows, when that began to fade in, and what went before it.
  const now = useRef(id)
  const coming = useRef<FadeBegun | undefined>(undefined)
  const left = useRef<
    (FadeBegun & { id: string | null; view: any; across?: number }) | undefined
  >(undefined)
  const goes =
    Platform.OS === 'web' &&
    shown &&
    standing.current &&
    drawn.id != null &&
    drawn.id !== id
  if (!goes) {
    kept.current = children
    if (drawn.id !== id || drawn.going) setDrawn({ id, going: false })
  }
  // Let go once the old view is out and the new one in, before anything around
  // them measures itself (a `Reveal` that eases to their new height).
  useInsertionEffect(() => {
    release.current?.()
    release.current = undefined
  })
  useLayoutEffect(() => {
    const stood = standing.current
    standing.current = shown
    const at = performance.now()
    // The next is in, and what they stand in has its new width.
    if (left.current?.across != null) {
      keepAcross(left.current.view, left.current.across)
      left.current.across = undefined
    }
    if (!goes) {
      if (now.current !== id)
        coming.current = stood && shown ? { at, from: 0 } : undefined
      now.current = id
      return
    }
    if (!drawn.going) {
      const from = strengthComing(coming.current, at)
      setDrawn({ id: drawn.id, going: true, from })
      return
    }
    endFades(view.current)
    release.current = holdAround(view.current)
    const before = left.current?.id === id ? left.current : undefined
    const from = before == null ? 0 : strengthGoing(before, at)
    if (from > 0) hideCopy(before?.view)
    left.current = {
      id: drawn.id,
      view: view.current,
      across: view.current?.getBoundingClientRect?.().left,
      at,
      from: drawn.from ?? 1
    }
    coming.current = { at, from }
    now.current = id
    setDrawn({ id, going: false, from })
  })
  const showing = goes ? drawn.id : id
  useLayoutEffect(() => {
    if (Platform.OS === 'web') endFadeOnceIn(view.current)
  }, [showing])
  useEffect(
    () => () => {
      release.current?.()
    },
    []
  )
  return {
    id: showing,
    children: kept.current,
    entering: standing.current
      ? fadeInFrom(drawn.going ? 0 : (drawn.from ?? 0))
      : undefined,
    exiting:
      goes || Platform.OS !== 'web'
        ? fadeOutFrom(drawn.going ? (drawn.from ?? 1) : 1)
        : undefined,
    view
  }
}

/** Draws what a `useFading` place shows now. */
export function Faded({
  fade,
  style,
  testID
}: {
  fade: Fade
  style?: StyleProp<ViewStyle>
  testID?: string
}): React.ReactElement | null {
  if (fade.id == null) return null
  return (
    <Animated.View
      key={fade.id}
      ref={fade.view}
      testID={testID}
      entering={fade.entering}
      exiting={fade.exiting}
      style={style}
    >
      {fade.children}
    </Animated.View>
  )
}

export interface FadingProps {
  /** Names what it shows: another name cross-fades. Null shows nothing. */
  id: string | null
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

/** Content that gives way in place to what comes next (`useFading`). */
export function Fading({
  id,
  children,
  ...rest
}: FadingProps): React.ReactElement {
  return <Faded fade={useFading(id, children)} {...rest} />
}

export interface FadingRevealProps extends Omit<
  RevealProps,
  'resizes' | 'style'
> {
  /** Names what it shows: another name cross-fades. */
  id: string
  /** The content's own look: its gaps. */
  style?: StyleProp<ViewStyle>
}

/**
 * A `Reveal` whose content also gives way in place to what comes next, its
 * height easing from the old content's to the new's. The change is drawn here,
 * above the `Reveal`, which eases only a height that its own render changed.
 */
export function FadingReveal({
  id,
  style,
  children,
  shown = true,
  ...reveal
}: FadingRevealProps): React.ReactElement {
  const fade = useFading(id, children, shown)
  return (
    <Reveal {...reveal} shown={shown} resizes>
      <Faded fade={fade} style={style} />
    </Reveal>
  )
}

export interface FadingTextProps extends Omit<TextProps, 'id'> {
  /**
   * Names what it says, where its words alone do not: a text whose colour
   * changes, or one of several parts. Its words by default.
   */
  id?: string
  /** May take another number of lines: its height eases with the change. */
  resizes?: boolean
}

/**
 * One text, which cross-fades in place when it changes, and fades nothing
 * when it is first drawn.
 */
export function FadingText({
  id,
  resizes = false,
  children,
  ...text
}: FadingTextProps): React.ReactElement {
  const fade = useFading(id ?? textOf(children), children)
  const drawn = (
    <AnimatedText
      key={fade.id}
      ref={fade.view}
      {...text}
      entering={fade.entering}
      exiting={fade.exiting}
    >
      {fade.children}
    </AnimatedText>
  )
  return resizes ? <Reveal resizes>{drawn}</Reveal> : drawn
}

/** The words these children draw, those of the elements in them included. */
export function textOf(children: React.ReactNode): string {
  return React.Children.toArray(children)
    .map(part =>
      React.isValidElement<{ children?: React.ReactNode }>(part)
        ? textOf(part.props.children)
        : typeof part === 'string' || typeof part === 'number'
          ? String(part)
          : ''
    )
    .join('')
}
