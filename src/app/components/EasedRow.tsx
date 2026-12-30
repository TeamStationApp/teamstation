import React, {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, type View, type ViewStyle } from 'react-native'
import Animated, {
  type AnimatedStyle,
  type BaseAnimationBuilder,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { type LinePlace, LinePlaceContext } from '../scoring/UndoTicker'
import { ContentEase } from './contentEase'
import { useDrawnStart } from './drawnStart'
import { clippingOn, leastHeightOn } from './Expanding'
import { FADE_IN_MS } from './InPlaceFade'
import { useLeavingCopy } from './leavingCopy'
import {
  FADE_EASE,
  FADE_OUT_MS,
  SIZE_MOTION,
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

// The times and curves of `Reveal` and `InPlaceFade`.
const SIZE = SIZE_MOTION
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

/** How strong a view is drawn in a browser; the phones ask its shared value. */
const strengthOf = (view: ViewRef): number => {
  const node = view.current as unknown as HTMLElement | null
  if (node == null || Platform.OS !== 'web') return 1
  const strength = Number.parseFloat(getComputedStyle(node).opacity)
  return Number.isNaN(strength) ? 1 : strength
}

/** What a row waits for before it takes a new look (`EasedRowProps.waits`). */
export type RowWait = 'copy' | 'whole'

/** The old look, drawn over the row. */
interface Copy {
  id: number
  node: React.ReactNode
  /** The row has its new look, and this one fades out. */
  fades: boolean
  /** It has taken the row's place, ahead of the new look (`RowWait`). */
  whole: boolean
  /** How strong the row was as it did: less than 1 for one still coming. */
  strength: number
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
}

/** The styles `RowMotion` draws the row's views with. */
interface MotionStyles {
  box: AnimatedStyle<ViewStyle>
  content: Array<AnimatedStyle<ViewStyle>>
  copy: Array<AnimatedStyle<ViewStyle>>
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
  /**
   * Takes a new look at once, with no copy of the old one: for a row out of
   * sight. A height that changes with it `eases`, as it moves what is below
   * it, or `stands` at its new one where a slide already takes every row to
   * its place: the slide would go to where the old height puts them, and back.
   */
  atOnce?: 'eases' | 'stands'
  /** The slide to a new place, in the render that changes its place. */
  layout?: BaseAnimationBuilder
  onGone: () => void
  testID?: string
  children: React.ReactNode
}

/**
 * A row of a list already showing that eases to what a new read changes in it.
 * Its height eases from old to new as the old look fades out over the new one;
 * coming, it grows from nothing, and going it collapses, moving what is below.
 *
 * At rest it is two views and nothing more, which keeps what a long list costs
 * to open low: what animates (`RowMotion`) is made as something first does.
 * The two are the same views from first to last, whatever changes, so the
 * focus, a press under way and the picture stay.
 */
export function EasedRow({
  look,
  opens,
  shown,
  appear,
  waits,
  atOnce,
  layout,
  onGone,
  testID,
  children
}: EasedRowProps): React.ReactElement {
  const box: ViewRef = useRef(null)
  const content: ViewRef = useRef(null)
  const [grows] = useState(appear)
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
    turned: false
  }))
  // What the old look drew, for a copy of it.
  const drew = useRef(children)
  // Where a line of it that moves has got to, for its copy to stand there.
  const words: LinePlace['words'] = useRef(undefined)
  // How high it stood as it took a look at once with nothing made to ease it.
  const plain = useRef<number | undefined>(undefined)
  let now = last
  /** The copy as it takes the row's place, at the strength the row has by now. */
  const fading = (copy: Copy): Copy =>
    copy.fades || copy.whole
      ? { ...copy, fades: true }
      : { ...copy, fades: true, strength: strengthOf(content) }
  if (look !== last.look && atOnce != null && !touched) {
    if (atOnce === 'eases') plain.current ??= heightOf(box)
    // A browser's page reads heights as this commit ends, to ease what is
    // around the row: it is to find the row as it stood. Drawn so here, where
    // nothing has been written yet, and not by an effect: with one after
    // another the page was laid out anew for every row.
    const stays = atOnce === 'eases' && Platform.OS === 'web'
    now = { ...now, look, opens, held: stays ? plain.current : undefined }
  } else if (look !== last.look) {
    // One still fading goes on, and no second is laid over it. One that was
    // going comes back as it is by now.
    const copy =
      last.copy ??
      (last.shown && atOnce == null
        ? {
            id: last.changes,
            node: drew.current,
            fades: true,
            whole: false,
            strength: 1
          }
        : undefined)
    now = {
      ...now,
      look,
      opens,
      copy: copy == null ? undefined : fading(copy),
      held: atOnce === 'stands' ? undefined : heightOf(box),
      faint: last.faint || copy != null,
      changes: last.changes + 1,
      turned: opens !== last.opens
    }
  } else if (waits != null && last.copy == null) {
    now = {
      ...now,
      copy: {
        id: last.changes,
        node: children,
        fades: false,
        whole: false,
        strength: 1
      }
    }
  } else if (waits == null && last.copy?.fades === false) {
    // Read again before its turn, with nothing new to show after all. A copy
    // that has the row's place by then gives it back as to a new look.
    now = last.copy.whole
      ? {
          ...now,
          copy: fading(last.copy),
          held: heightOf(box),
          faint: true,
          changes: last.changes + 1,
          turned: false
        }
      : { ...now, copy: undefined }
  }
  if (waits === 'whole' && now.copy?.whole === false)
    now = {
      ...now,
      copy: { ...now.copy, whole: true, strength: strengthOf(content) }
    }
  if (shown !== last.shown) now = { ...now, shown }
  if (now !== last) setLast(now)
  drew.current = children
  const made = now.copy != null || now.changes > 0 || !now.shown
  if (!touched && made) setTouched(true)
  useLayoutEffect(() => {
    const from = plain.current
    plain.current = undefined
    if (from == null) return
    const to = heightOf(content)
    if (to == null || Math.abs(to - from) < 0.5) {
      // Nothing to ease: it stands at its own height again.
      if (Platform.OS === 'web')
        setLast(row => (row.changes > 0 ? row : { ...row, held: undefined }))
      return
    }
    setTouched(true)
    setLast(row => ({
      ...row,
      held: from,
      changes: row.changes + 1,
      turned: false
    }))
  }, [look])

  const outOfReach = useLeavingCopy(!shown)
  const { copy, held, faint } = now
  const moves = waits == null
  const place = useMemo<LinePlace>(
    () => ({ words, is: moves ? 'live' : 'held' }),
    [moves]
  )
  return (
    <>
      <Animated.View
        ref={box}
        {...outOfReach}
        testID={testID}
        layout={layout}
        aria-hidden={shown ? undefined : true}
        // What this render says comes last: in a browser it is what is drawn
        // until the motion's next frame.
        style={[
          styles?.box,
          held != null && { height: held, ...clippingOn(Platform.OS) },
          !shown && { pointerEvents: 'none' }
        ]}
      >
        <Animated.View
          ref={content}
          style={[styles?.content, faint && { opacity: FAINT }]}
        >
          <LinePlaceContext.Provider value={place}>
            {children}
          </LinePlaceContext.Provider>
        </Animated.View>
        {copy != null && (
          <OldLook
            key={copy.id}
            words={words}
            motion={styles?.copy}
            strength={copy.fades || copy.whole ? copy.strength : FAINT}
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
    </>
  )
}

/** A copy of a row's old look: over the row, out of the flow and of reach. */
function OldLook({
  words,
  motion,
  strength,
  children
}: {
  words: LinePlace['words']
  motion: MotionStyles['copy'] | undefined
  strength: number
  children: React.ReactNode
}): React.ReactElement {
  const outOfReach = useLeavingCopy(true)
  const place = useMemo<LinePlace>(() => ({ words, is: 'copy' }), [words])
  return (
    <Animated.View
      {...outOfReach}
      aria-hidden
      pointerEvents="none"
      style={[OVER, motion, { opacity: strength }]}
    >
      <LinePlaceContext.Provider value={place}>
        {children}
      </LinePlaceContext.Provider>
    </Animated.View>
  )
}

const OVER = { position: 'absolute', top: 0, left: 0, right: 0 } as const
const IN_FLOW = { ...OVER, position: 'relative' } as const

/** What a row plays: the height of its box, its content coming, its copy going. */
type Part = 'size' | 'show' | 'fade'

/** What `RowMotion` does as a part ends, the same functions from first to last. */
interface PartsEnd {
  settle: () => void
  ended: (part: Part, say: () => void) => void
  stands: (changes: number) => void
  shows: () => void
  copyGone: (id: number) => void
  gone: () => void
}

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
  // On the phones the box stands at its copy's own height until it eases. The
  // height it is measured at is rounded to a pixel, and given to the box it
  // moved everything below by one before anything else moved.
  const copyStands = useSharedValue(false)
  const stood = useSharedValue(AUTO)
  // It stands there for a look still to come, which the end of an ease for
  // the one before leaves be.
  const ahead = useSharedValue(false)
  const boxStyle = useAnimatedStyle(() =>
    height.value === AUTO
      ? { height: 'auto', overflow: 'visible' }
      : {
          height:
            copyStands.value && height.value === stood.value
              ? 'auto'
              : height.value,
          overflow
        }
  )
  const phone = Platform.OS !== 'web'
  // Where each stands has a style of its own: a phone draws a step of a fade
  // without laying anything out, but only for a style of nothing else.
  const contentStyle = useAnimatedStyle(() => ({ opacity: strength.value }))
  const copyStyle = useAnimatedStyle(() => ({ opacity: copyStrength.value }))
  const contentPlace = useAnimatedStyle(() =>
    phone ? (copyStands.value ? OVER : IN_FLOW) : {}
  )
  const copyPlace = useAnimatedStyle(() =>
    phone ? (copyStands.value ? IN_FLOW : OVER) : {}
  )
  const start = useDrawnStart()
  // The pinned head above it, told of each change of height as it starts.
  const ease = useContext(ContentEase)
  // Whether a copy at full strength has still to be told to fade.
  const owed = useRef(false)

  const tell = useRef({ onCopyGone, onStands, onShows, onGone })
  tell.current = { onCopyGone, onStands, onShows, onGone }
  // What still plays, and what to say of each that has ended.
  const parts = useRef<Partial<Record<Part, 'plays' | (() => void)>>>({})
  const waiting = useRef(false)
  waiting.current = waits != null
  const motion = useRef<PartsEnd>({
    /**
     * Has the row drawn as it now stands, once nothing of it plays: the
     * phones hold a height still while they draw a render, and one drawn as
     * the copy was gone had the height stop, then jump. A row about to change
     * again is told at once, to make a copy of what it shows by now.
     */
    settle: () => {
      const all = Object.entries(parts.current) as Array<
        [Part, 'plays' | (() => void)]
      >
      if (!waiting.current && all.some(([, is]) => is === 'plays')) return
      for (const [part, is] of all) {
        if (is === 'plays') continue
        Reflect.deleteProperty(parts.current, part)
        is()
      }
    },
    ended: (part: Part, say: () => void) => {
      parts.current[part] = say
      motion.settle()
    },
    stands: (count: number) => {
      motion.ended('size', () => {
        tell.current.onStands(count)
      })
    },
    shows: () => {
      motion.ended('show', () => {
        tell.current.onShows()
      })
    },
    copyGone: (id: number) => {
      motion.ended('fade', () => {
        tell.current.onCopyGone(id)
      })
    },
    gone: () => {
      tell.current.onGone()
    }
  }).current
  const { settle, stands, shows, copyGone, gone } = motion

  /** Has the box stand at its content's own height. */
  const stand = (): void => {
    height.value = AUTO
    copyStands.value = false
    stands(changes)
  }
  /**
   * Eases the box to its content's height, where it then stands. It is told
   * where it starts: on the phones a height just given does not read back yet.
   */
  const easeTo = (from: number, to: number, size: typeof SIZE): void => {
    parts.current.size = 'plays'
    ease?.(to - from, size.duration)
    height.value = withFirstFrameTiming(to, size, finished => {
      'worklet'
      if (finished !== true) return
      height.value = AUTO
      if (!ahead.value) copyStands.value = false
      scheduleOnRN(stands, changes)
    })
  }
  const show = (timing: typeof SIZE): void => {
    parts.current.show = 'plays'
    strength.value = withFirstFrameTiming(1, timing, finished => {
      'worklet'
      if (finished === true) scheduleOnRN(shows)
    })
  }

  const fadeCopy = (id: number): void => {
    owed.current = false
    parts.current.fade = 'plays'
    copyStrength.value = withFirstFrameTiming(0, GO, finished => {
      'worklet'
      if (finished === true) scheduleOnRN(copyGone, id)
    })
  }

  useLayoutEffect(() => {
    onStyles({
      box: boxStyle,
      content: [contentPlace, contentStyle],
      copy: [copyPlace, copyStyle]
    })
  }, [onStyles, boxStyle, contentPlace, contentStyle, copyPlace, copyStyle])

  // A copy that waits is drawn faintly.
  useLayoutEffect(() => {
    if (copyId != null && !copyFades) copyStrength.value = FAINT
  }, [copyId, copyFades, copyStrength])

  useLayoutEffect(() => {
    if (waits != null) settle()
  }, [waits, settle])

  // The phones draw what is set here over whatever a render says, so there the
  // copy takes the row's place, in the box too, before the render that changes
  // the row: the two look the same, and are as high, until then.
  const leads = waits === 'whole' && Platform.OS !== 'web'
  // The box was given its height to wait at, which a new look eases from.
  const waitsAt = useRef(false)
  // How strong the row was as its copy took its place on the phones.
  const took = useRef<number>(undefined)
  const led = useRef({ leads, copyFades })
  led.current = { leads, copyFades }
  useLayoutEffect(() => {
    if (!leads) return
    if (!led.current.copyFades) {
      // At the strength the row has by now: it may still be coming.
      took.current ??= strength.value
      copyStrength.value = took.current
      strength.value = FAINT
      ahead.value = true
      copyStands.value = true
      return
    }
    const stands = heightOf(box)
    if (stands == null || height.value !== AUTO) return
    height.value = stands
    waitsAt.current = true
  }, [leads, box, height, strength, copyStrength, copyStands, ahead])

  const last = useRef({ shown: !joins, changes: 0, copy: -1, first: true })
  useLayoutEffect(() => {
    const was = last.current
    const fadesNow = copyFades && copyId != null && was.copy !== copyId
    last.current = {
      shown,
      changes,
      copy: fadesNow ? copyId : was.copy,
      first: false
    }
    if (!shown) {
      // Drawn first as it already goes, it has nothing to collapse.
      if (!was.shown && was.first) gone()
      if (!was.shown) return
      // The look its copy stood there for does not come now: back while it
      // goes, the row is to stand on its own content as that ease ends.
      ahead.value = false
      took.current = undefined
      start.drop()
      const stood = height.value === AUTO ? heightOf(box) : height.value
      if (stood == null) {
        // Not laid out, it has no height to lose.
        gone()
        return
      }
      if (height.value === AUTO) height.value = stood
      ease?.(least - stood, SIZE.duration)
      height.value = withFirstFrameTiming(least, SIZE, finished => {
        'worklet'
        if (finished === true) scheduleOnRN(gone)
      })
      strength.value = withFirstFrameTiming(0, GO)
      if (copyId != null) fadeCopy(copyId)
      return
    }
    if (was.shown && was.changes === changes) {
      // Its change was taken back before its turn.
      if (waits == null && waitsAt.current) {
        waitsAt.current = false
        stand()
      }
      return
    }
    waitsAt.current = false
    const natural = heightOf(content)
    if (!was.shown) {
      // Coming, or back while it was going: from the height it has by now.
      if (natural == null) stand()
      else easeTo(height.value, natural, SIZE)
      show(SHOW)
      if (!fadesNow) return
    }
    ahead.value = false
    if (fadesNow) {
      copyStrength.value = phone
        ? (took.current ?? strength.value)
        : (drawn.copy?.strength ?? 1)
      took.current = undefined
      strength.value = FAINT
      owed.current = true
    }
    const from = height.value === AUTO ? held : height.value
    const resizes =
      from != null && natural != null && Math.abs(natural - from) >= 0.5
    if (resizes && height.value === AUTO) {
      stood.value = from
      height.value = from
    }
    const play = (): void => {
      if (owed.current && copyId != null) {
        show(COME)
        fadeCopy(copyId)
      }
      if (resizes)
        easeTo(
          from,
          natural,
          Platform.OS === 'web' && natural > from ? GROW : SIZE
        )
      else stand()
    }
    // Its picture is a new view, which the copy covers until it is drawn.
    if (turned) start.begin(COPY_FRAMES, play)
    else play()
  })
  return null
}
