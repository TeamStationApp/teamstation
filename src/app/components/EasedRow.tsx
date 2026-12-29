import React, { useLayoutEffect, useRef, useState } from 'react'
import { Platform, type View, type ViewStyle } from 'react-native'
import Animated, {
  type AnimatedStyle,
  type BaseAnimationBuilder,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useDrawnStart } from './drawnStart'
import { clippingOn, leastHeightOn } from './Expanding'
import { FADE_IN_MS } from './InPlaceFade'
import { useLeavingCopy } from './leavingCopy'
import {
  FADE_EASE,
  FADE_IN,
  FADE_OUT,
  FADE_OUT_MS,
  settleFades,
  SIZE_EASE,
  withFirstFrameTiming
} from './presenceMotion'

/**
 * Frames a copy of a row's old look is drawn before the row takes its new one:
 * time for the copy's picture to come from the cache.
 */
export const COPY_FRAMES = 3

/** Never 0: a phone's screen reader leaves a view that is wholly transparent. */
const FAINT = 0.02

/** The height of a box that stands at its content's own. */
const AUTO = -1

// The times and curves of `Reveal` and `InPlaceFade`. The caller read the
// viewer's setting, so Reanimated's own reading must not skip them as well.
const SIZE = {
  duration: 220,
  easing: SIZE_EASE,
  reduceMotion: ReduceMotion.Never
}
/** What a row grows in on the web: as long as its new look fades in, uncovering none of it whole. */
const GROW = { ...SIZE, duration: FADE_IN_MS }
const SHOW = { ...SIZE, easing: FADE_EASE }
const COME = { ...SHOW, duration: FADE_IN_MS }
const GO = { ...SHOW, duration: FADE_OUT_MS }

type ViewRef = React.RefObject<React.ComponentRef<typeof View> | null>

/**
 * A view's height as it is laid out now, before the frame is painted: none for
 * one that is not laid out.
 */
function heightOf(view: ViewRef): number | undefined {
  const node = view.current as unknown as HTMLElement | null
  if (node?.offsetParent == null) return undefined
  if (Platform.OS !== 'web') return node.getBoundingClientRect().height
  // To the fraction of a pixel, which `offsetHeight` rounds.
  const exact = Number.parseFloat(getComputedStyle(node).height)
  return Number.isNaN(exact) ? node.offsetHeight : exact
}

/** What a row waits for before it takes a new look (`EasedRowProps.waits`). */
export type RowWait = 'copy' | 'whole'

/** The old look, drawn over the row. */
interface Copy {
  id: number
  node: React.ReactNode
  /** The row has its new look, and this one fades out. */
  fades: boolean
}

/** What a row was last drawn as, and what of it still plays. */
interface Drawn {
  look: string
  opens: boolean
  shown: boolean
  copy: Copy | undefined
  /** The height it is drawn at in the render that changes it. */
  held: number | undefined
  /** Drawn faint, to fade in. */
  faint: boolean
  /** How many looks it has had. */
  changes: number
  /** Its last look opens where the one before did not, or the other way. */
  turned: boolean
  /** With Reduce Motion on, on the web: where it stood as it left. */
  place: ViewStyle | undefined
}

/** The styles `RowMotion` draws the row's views with. */
interface MotionStyles {
  box: AnimatedStyle<ViewStyle>
  content: AnimatedStyle<ViewStyle>
  copy: AnimatedStyle<ViewStyle>
}

export interface EasedRowProps {
  /** Names everything the row shows: a new one is eased to. */
  look: string
  /** Whether the row opens something, which makes its content anew. */
  opens: boolean
  /** Off while it goes; `onGone` is called once it has. */
  shown: boolean
  /** It comes as it is first drawn, rather than standing there at once. */
  appear: boolean
  /**
   * Its look is about to change, and it still draws the old one: a `copy` of
   * it is drawn faintly over the row, so that its picture is there in time.
   * `whole` is the last frame of that on the phones: the copy takes the row's
   * place on the thread that draws, ahead of the render that changes the row.
   */
  waits?: RowWait
  /** The slide to a new place, in the render that changes its place. */
  layout?: BaseAnimationBuilder
  /** The viewer's Reduce Motion setting. */
  reduced: boolean
  onGone: () => void
  testID?: string
  children: React.ReactNode
}

/**
 * A row of a list already showing that eases to what a new read changes in it.
 * Its height eases from old to new as the old look fades out over the new one;
 * coming, it grows from nothing, and going it collapses, moving what is below.
 *
 * At rest it is two views and nothing more, so that a long list opens as fast
 * as one that never moves: what animates (`RowMotion`) is made as something
 * first does. The two are the same views from first to last, whatever changes,
 * so the focus, a press under way and the picture stay.
 */
export function EasedRow({
  look,
  opens,
  shown,
  appear,
  waits,
  layout,
  reduced,
  onGone,
  testID,
  children
}: EasedRowProps): React.ReactElement {
  const box: ViewRef = useRef(null)
  const content: ViewRef = useRef(null)
  const [grows] = useState(appear && !reduced)
  const [fadesIn] = useState(appear && reduced)
  const [touched, setTouched] = useState(grows)
  const [styles, setStyles] = useState<MotionStyles>()
  const [last, setLast] = useState<Drawn>(() => ({
    look,
    opens,
    shown,
    copy: undefined,
    held: touched ? leastHeightOn(Platform.OS) : undefined,
    faint: touched,
    changes: 0,
    turned: false,
    place: undefined
  }))
  // What the old look drew, for a copy of it.
  const drew = useRef(children)
  let now = last
  if (look !== last.look) {
    // One still fading goes on, and no second is laid over it. One that was
    // going comes back as it is by now.
    const copy =
      last.copy ??
      (last.shown
        ? { id: last.changes, node: drew.current, fades: true }
        : undefined)
    now = {
      ...now,
      look,
      opens,
      copy: copy == null ? undefined : { ...copy, fades: true },
      held: reduced ? undefined : heightOf(box),
      faint: last.faint || copy != null,
      changes: last.changes + 1,
      turned: opens !== last.opens
    }
  } else if (waits != null && last.copy == null) {
    now = { ...now, copy: { id: last.changes, node: children, fades: false } }
  } else if (waits == null && last.copy?.fades === false) {
    // Read again before its turn, with nothing new to show after all.
    now = { ...now, copy: undefined }
  }
  if (shown !== last.shown) {
    const node = box.current as unknown as HTMLElement | null
    now = {
      ...now,
      shown,
      // Out of the flow, so that what is below takes its place in this render.
      place:
        !shown && reduced && Platform.OS === 'web' && node != null
          ? {
              position: 'absolute',
              top: node.offsetTop,
              left: node.offsetLeft,
              width: node.offsetWidth
            }
          : undefined
    }
  }
  if (now !== last) setLast(now)
  drew.current = children
  if (!touched && !(reduced && !shown) && now !== last) setTouched(true)

  const outOfReach = useLeavingCopy(!shown)
  const { copy, held, faint, place } = now
  // A phone fades out a view that a render leaves out.
  if (!shown && reduced && Platform.OS !== 'web')
    return <Gone box={box} onGone={onGone} />
  return (
    <>
      <Animated.View
        ref={box}
        {...outOfReach}
        testID={testID}
        entering={fadesIn ? FADE_IN : undefined}
        exiting={
          reduced && (Platform.OS !== 'web' || !shown) ? FADE_OUT : undefined
        }
        layout={layout}
        aria-hidden={shown ? undefined : true}
        // What this render says comes last: in a browser it is what is drawn
        // until the motion's next frame.
        style={[
          styles?.box,
          fadesIn && Platform.OS === 'web' && UNSEEN,
          held != null && { height: held, ...clippingOn(Platform.OS) },
          !shown && { pointerEvents: 'none' },
          place
        ]}
      >
        <Animated.View
          ref={content}
          style={[styles?.content, faint && { opacity: FAINT }]}
        >
          {children}
        </Animated.View>
        {copy != null && (
          <OldLook
            key={copy.id}
            motion={styles?.copy}
            whole={copy.fades || waits === 'whole'}
          >
            {copy.node}
          </OldLook>
        )}
      </Animated.View>
      {touched && (
        <RowMotion
          box={box}
          content={content}
          drawn={now}
          joins={grows}
          waits={waits}
          reduced={reduced}
          onStyles={setStyles}
          onCopyGone={id => {
            setLast(row =>
              row.copy?.id === id ? { ...row, copy: undefined } : row
            )
          }}
          onStands={changes => {
            setLast(row =>
              row.changes === changes && row.held != null
                ? { ...row, held: undefined }
                : row
            )
          }}
          onShows={() => {
            setLast(row => (row.faint ? { ...row, faint: false } : row))
          }}
          onGone={onGone}
        />
      )}
      {fadesIn && Platform.OS === 'web' && <SeenOnceFading box={box} />}
      {!shown && reduced && <Gone box={box} onGone={onGone} />}
    </>
  )
}

/** Only the browser knows it, so React Native's types do not. */
const UNSEEN: ViewStyle & { visibility: string } = { visibility: 'hidden' }

/**
 * On the web, for a row that fades in: Reanimated hides it only in its first
 * draw, so the row hides itself, and shows in the frame that starts the fade.
 */
function SeenOnceFading({ box }: { box: ViewRef }): null {
  useLayoutEffect(() => {
    const node = box.current as unknown as HTMLElement
    // Asked for after Reanimated's own, which has set the fade by then.
    requestAnimationFrame(() => {
      node.style.visibility = 'initial'
    })
  }, [box])
  return null
}

/** With Reduce Motion on, a row that leaves goes at once, by its `exiting`. */
function Gone({ box, onGone }: { box: ViewRef; onGone: () => void }): null {
  const told = useRef(onGone)
  told.current = onGone
  useLayoutEffect(() => {
    settleFades(box.current)
    told.current()
  }, [box])
  return null
}

/** A copy of a row's old look: over the row, out of the flow and of reach. */
function OldLook({
  motion,
  whole,
  children
}: {
  motion: MotionStyles['copy'] | undefined
  whole: boolean
  children: React.ReactNode
}): React.ReactElement {
  const outOfReach = useLeavingCopy(true)
  return (
    <Animated.View
      {...outOfReach}
      aria-hidden
      pointerEvents="none"
      style={[OVER, motion, { opacity: whole ? 1 : FAINT }]}
    >
      {children}
    </Animated.View>
  )
}

const OVER: ViewStyle = { position: 'absolute', top: 0, left: 0, right: 0 }

/**
 * What animates one row, drawing nothing itself: it makes the values, and
 * hands the row the styles its views are drawn with. It stays from the first
 * change on, since Reanimated goes on drawing what it last gave a view.
 */
export function RowMotion({
  box,
  content,
  drawn,
  joins,
  waits,
  reduced,
  onStyles,
  onCopyGone,
  onStands,
  onShows,
  onGone
}: {
  box: ViewRef
  content: ViewRef
  drawn: Drawn
  /** Made with the row, which grows from nothing. */
  joins: boolean
  waits: RowWait | undefined
  reduced: boolean
  onStyles: (styles: MotionStyles) => void
  onCopyGone: (id: number) => void
  /** The box stands at its content's height again, after the change so counted. */
  onStands: (changes: number) => void
  /** The content is at full strength again. */
  onShows: () => void
  onGone: () => void
}): null {
  const { shown, changes, held, turned } = drawn
  const copyId = drawn.copy?.id
  const copyFades = drawn.copy?.fades === true
  const least = leastHeightOn(Platform.OS)
  const { overflow } = clippingOn(Platform.OS)
  const height = useSharedValue(joins ? least : AUTO)
  const strength = useSharedValue(joins ? FAINT : 1)
  const copyStrength = useSharedValue(FAINT)
  const boxStyle = useAnimatedStyle(() =>
    height.value === AUTO
      ? { height: 'auto', overflow: 'visible' }
      : { height: height.value, overflow }
  )
  const contentStyle = useAnimatedStyle(() => ({ opacity: strength.value }))
  const copyStyle = useAnimatedStyle(() => ({ opacity: copyStrength.value }))
  const start = useDrawnStart()
  // Whether a copy at full strength has still to be told to fade.
  const owed = useRef(false)

  const tell = useRef({ onCopyGone, onStands, onShows, onGone })
  tell.current = { onCopyGone, onStands, onShows, onGone }
  const { copyGone, stands, shows, gone } = useRef({
    copyGone: (id: number) => {
      tell.current.onCopyGone(id)
    },
    stands: (count: number) => {
      tell.current.onStands(count)
    },
    shows: () => {
      tell.current.onShows()
    },
    gone: () => {
      tell.current.onGone()
    }
  }).current

  /** Eases the box to its content's height, where it then stands. */
  const easeTo = (to: number, size: typeof SIZE): void => {
    height.value = withFirstFrameTiming(to, size, finished => {
      'worklet'
      if (finished !== true) return
      height.value = AUTO
      scheduleOnRN(stands, changes)
    })
  }
  const show = (timing: typeof SIZE): void => {
    strength.value = withFirstFrameTiming(1, timing, finished => {
      'worklet'
      if (finished === true) scheduleOnRN(shows)
    })
  }

  const fadeCopy = (id: number): void => {
    owed.current = false
    copyStrength.value = withFirstFrameTiming(0, GO, finished => {
      'worklet'
      if (finished === true) scheduleOnRN(copyGone, id)
    })
  }

  useLayoutEffect(() => {
    onStyles({ box: boxStyle, content: contentStyle, copy: copyStyle })
  }, [onStyles, boxStyle, contentStyle, copyStyle])

  // A copy that waits is drawn faintly.
  useLayoutEffect(() => {
    if (copyId != null && !copyFades) copyStrength.value = FAINT
  }, [copyId, copyFades, copyStrength])

  // The phones draw what is set here over whatever a render says, so there the
  // copy takes the row's place, and the box its height, before the render that
  // changes the row: the two look the same until then.
  const leads = waits === 'whole' && Platform.OS !== 'web'
  const led = useRef({ leads, copyFades })
  led.current = { leads, copyFades }
  useLayoutEffect(() => {
    if (!leads) return
    if (!led.current.copyFades) {
      copyStrength.value = 1
      strength.value = FAINT
    }
    const stands = heightOf(box)
    if (!reduced && stands != null && height.value === AUTO)
      height.value = stands
  }, [leads, reduced, box, height, strength, copyStrength])

  const last = useRef({ shown: !joins, changes: 0, copy: -1 })
  useLayoutEffect(() => {
    const was = last.current
    const fadesNow = copyFades && copyId != null && was.copy !== copyId
    last.current = { shown, changes, copy: fadesNow ? copyId : was.copy }
    if (!shown) {
      if (!was.shown || reduced) return
      start.drop()
      const stood = height.value === AUTO ? heightOf(box) : height.value
      if (stood == null) {
        // Not laid out, it has no height to lose.
        gone()
        return
      }
      if (height.value === AUTO) height.value = stood
      height.value = withFirstFrameTiming(least, SIZE, finished => {
        'worklet'
        if (finished === true) scheduleOnRN(gone)
      })
      strength.value = withFirstFrameTiming(0, GO)
      if (copyId != null) fadeCopy(copyId)
      return
    }
    const natural = heightOf(content)
    if (!was.shown) {
      // Coming, or back while it was going: from the height it has by now.
      if (natural == null || reduced) {
        height.value = AUTO
        stands(changes)
      } else easeTo(natural, SIZE)
      show(SHOW)
      if (!fadesNow) return
    } else if (was.changes === changes) return
    if (fadesNow) {
      copyStrength.value = 1
      strength.value = FAINT
      owed.current = true
    }
    const from = height.value === AUTO ? held : height.value
    const resizes =
      from != null && natural != null && Math.abs(natural - from) >= 0.5
    if (resizes && height.value === AUTO) height.value = from
    const play = (): void => {
      if (resizes)
        easeTo(natural, Platform.OS === 'web' && natural > from ? GROW : SIZE)
      else {
        height.value = AUTO
        stands(changes)
      }
      if (!owed.current || copyId == null) return
      show(COME)
      fadeCopy(copyId)
    }
    // Its picture is a new view, which the copy covers until it is drawn.
    if (turned) start.begin(COPY_FRAMES, play)
    else play()
  })

  // The setting turned on as it moved: it stands.
  useLayoutEffect(() => {
    if (!reduced || !last.current.shown) return
    height.value = AUTO
    stands(last.current.changes)
  }, [reduced, height, stands])
  return null
}
