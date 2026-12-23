import React from 'react'
import type { LayoutChangeEvent } from 'react-native'
import { StyleSheet, View } from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT, fromFirstFrame } from './presenceMotion'

/** A tab joining a strip grows to its width over this long. */
export const TAB_JOIN_MS = 220
/** A tab leaving a strip shrinks its width away, quicker. */
export const TAB_LEAVE_MS = 160
/** Under Reduce Motion a tab fades where it stands. */
const FADE_IN_MS = 160
const FADE_OUT_MS = 120

const timing = (
  duration: number
): {
  duration: number
  easing: typeof EASE_OUT
  reduceMotion: ReduceMotion
} => ({
  duration,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
})

/** The motion the tabs after one that joins go along with. */
export const TAB_JOIN = timing(TAB_JOIN_MS)
/** The motion the tabs after one that leaves go along with. */
export const TAB_LEAVE = timing(TAB_LEAVE_MS)

/**
 * One tab's place in the glass tab strip (`GlassTabs`). A tab that joins a
 * strip already drawn grows its width from 0 as it fades in, the tabs after
 * it going along through the layout; one that leaves stays where it was,
 * read and pressed by nobody, while its width eases back to 0 as it fades,
 * then is gone (`onGone`). Under Reduce Motion each fades where it stands.
 * While its width eases, the tab in it is laid out at its own and clipped. A
 * tab of the strip's first draw that stays has no motion of its own, but
 * under Reduce Motion cross-fades to its new place (`moved`). It eases from
 * the frame that first draws it: the rest of a page that changes in the same
 * render may take as long to draw as the whole of it.
 */
export function TabSlot(props: {
  /** Still one of the strip's tabs; off while it leaves. */
  shown: boolean
  /** Joined after the strip was first drawn. */
  fresh: boolean
  reduced: boolean
  /** Its move under Reduce Motion, in the render another came or went in. */
  moved?: BaseAnimationBuilder
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  const { shown, fresh, reduced } = props
  const joins = fresh && shown
  const [phase, setPhase] = React.useState<'rest' | 'joining' | 'leaving'>(
    joins ? 'joining' : 'rest'
  )
  /** The tab's own width as last laid out, held here while it is at rest. */
  const laidOut = React.useRef<number | undefined>(undefined)
  /** The width its motion goes by; a tab at rest never renders for one. */
  const [natural, setNatural] = React.useState<number | undefined>(undefined)
  if (!shown && phase !== 'leaving') {
    setPhase('leaving')
    setNatural(laidOut.current)
  }
  if (shown && phase === 'leaving') setPhase('joining')
  // Once it has moved it keeps its animated style, so what that last wrote
  // on the view is written over rather than left behind.
  const [eased, setEased] = React.useState(joins)
  if (!eased && phase !== 'rest') setEased(true)
  const width = useSharedValue<number | 'auto'>(joins && !reduced ? 0 : 'auto')
  const opacity = useSharedValue(joins ? 0 : 1)

  const ended = React.useRef(props.onGone)
  ended.current = props.onGone
  const settle = React.useCallback(() => {
    setPhase('rest')
  }, [])
  const leave = React.useCallback(() => {
    ended.current()
  }, [])
  React.useEffect(() => {
    if (phase === 'rest') {
      width.value = 'auto'
      return
    }
    const joining = phase === 'joining'
    if (reduced) width.value = 'auto'
    else if (natural != null) {
      if (width.value === 'auto') width.value = natural
      width.value = fromFirstFrame(
        withTiming(joining ? natural : 0, joining ? TAB_JOIN : TAB_LEAVE)
      )
    } else if (joining) {
      // Growing needs the tab's width first: its layout starts it.
      return
    }
    const over = joining
      ? reduced
        ? timing(FADE_IN_MS)
        : TAB_JOIN
      : reduced
        ? timing(FADE_OUT_MS)
        : TAB_LEAVE
    opacity.value = fromFirstFrame(
      withTiming(joining ? 1 : 0, over, finished => {
        if (finished === true) scheduleOnRN(joining ? settle : leave)
      })
    )
  }, [phase, natural, reduced, width, opacity, settle, leave])

  const animated = useAnimatedStyle(() => ({
    width: width.value,
    opacity: opacity.value
  }))
  const sized = phase !== 'rest' && !reduced
  return (
    <Animated.View
      testID="pill-slot"
      layout={phase === 'rest' ? props.moved : undefined}
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      aria-hidden={shown ? undefined : true}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[sized && styles.clipped, eased && animated]}
    >
      <View
        onLayout={(event: LayoutChangeEvent) => {
          laidOut.current = event.nativeEvent.layout.width
          if (phase !== 'rest') setNatural(laidOut.current)
        }}
        style={
          // Until its width is known it is measured out of the flow, where
          // the slot's own, still 0, does not squeeze it.
          sized && (natural == null ? styles.measured : { width: natural })
        }
      >
        {props.children}
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  clipped: { overflow: 'hidden' },
  measured: { position: 'absolute', left: 0, top: 0 }
})
