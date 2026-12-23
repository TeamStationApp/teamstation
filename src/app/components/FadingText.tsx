import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Platform,
  type StyleProp,
  Text,
  type TextProps,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import { FADE_IN, FADE_OUT } from './presenceMotion'
import { Reveal, type RevealProps } from './Reveal'

const AnimatedText = Animated.createAnimatedComponent(Text)

/** Each element held at its height, by how many holds, with its own style's height. */
const held = new Map<HTMLElement, { holds: number; height: string }>()

/**
 * Holds what `view` is placed in at the height it has now, until the function
 * returned is called. Reanimated empties a view that goes before it places
 * its copy: where that made what it stands in shorter, and so moved it (a
 * centred column, a sheet that stands on the screen's foot), the copy would
 * be placed off by as much.
 */
function holdAround(view: HTMLElement | null): (() => void) | undefined {
  const around = view?.offsetParent
  if (!(around instanceof HTMLElement)) return undefined
  const hold = held.get(around) ?? { holds: 0, height: around.style.height }
  if (hold.holds === 0) around.style.height = `${around.offsetHeight}px`
  hold.holds++
  held.set(around, hold)
  return () => {
    if (--hold.holds > 0) return
    held.delete(around)
    around.style.height = hold.height
  }
}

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
 * the next one. What it stands in keeps its height until the next is drawn
 * (`holdAround`).
 */
export function useFading(
  id: string | null,
  children: React.ReactNode,
  shown = true
): Fade {
  const [drawn, setDrawn] = useState({ id, going: false })
  const kept = useRef(children)
  // On show at the last commit.
  const standing = useRef(false)
  const view = useRef<any>(null)
  const release = useRef<() => void>(undefined)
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
  useLayoutEffect(() => {
    standing.current = shown
    release.current?.()
    release.current = goes && drawn.going ? holdAround(view.current) : undefined
    if (goes)
      setDrawn(
        drawn.going ? { id, going: false } : { id: drawn.id, going: true }
      )
  })
  useEffect(
    () => () => {
      release.current?.()
    },
    []
  )
  return {
    id: goes ? drawn.id : id,
    children: kept.current,
    entering: standing.current ? FADE_IN : undefined,
    exiting: goes || Platform.OS !== 'web' ? FADE_OUT : undefined,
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
