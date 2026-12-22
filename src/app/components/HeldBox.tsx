import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { fromFirstFrame } from './fromFirstFrame'
import { JUMP, MOVE_IN, MOVE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'
import type { WebElement, WebPress } from './webElement'

type Node = React.ComponentRef<typeof View>

/** The height of a box that stands at its children's own. */
const AUTO = -1

export interface HeldBoxProps {
  /**
   * Called in the commit that makes it shorter, on the web with Reduce Motion
   * on: what stands below it moves `MOVE_OUT.duration` later, and is to be
   * unseen by then (`useHeldTurn`). Answers whether it is to be held, which it
   * is only for one who asks to be told.
   */
  onHold?: () => boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

/**
 * A card whose rows come and go. On the web with Reduce Motion on, a render
 * that makes it shorter leaves it, and so all below it, at the height it had
 * until what it holds has faded out where it was; it then takes the new one at
 * once, and what moved fades in. Otherwise it follows its children: moving,
 * they ease, and on the phones they are in their places at once (`useSnaps`).
 *
 * Held, it takes no tap: what comes lies unseen where what goes is still seen,
 * and would be pressed in its stead.
 */
export function HeldBox({
  onHold,
  style,
  testID,
  children
}: HeldBoxProps): React.ReactElement {
  return Platform.OS === 'web' ? (
    <OnWeb onHold={onHold} style={style} testID={testID}>
      {children}
    </OnWeb>
  ) : (
    <View style={style} testID={testID}>
      {children}
    </View>
  )
}

/**
 * For what stands below a `HeldBox`: its `onHold`, and the opacity that takes
 * all of it out of sight while the box is held, and back once it is let go.
 * Where `unseen` answers true, the box is not held and nothing fades.
 */
export function useHeldTurn(unseen: () => boolean): {
  fade: SharedValue<number>
  hold: () => boolean
} {
  const fade = useSharedValue(1)
  const latest = useRef(unseen)
  latest.current = unseen
  const hold = useCallback((): boolean => {
    if (latest.current()) return false
    fade.value = fromFirstFrame(
      withSequence(
        ReduceMotion.Never,
        withTiming(0, MOVE_OUT),
        withTiming(1, MOVE_IN)
      )
    )
    return true
  }, [fade])
  return { fade, hold }
}

/**
 * Only one that gets shorter is held: what comes fades in at once, and would
 * be drawn past the edge of one held short.
 */
function OnWeb({
  onHold,
  style,
  testID,
  children
}: HeldBoxProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const box = useRef<Node>(null)
  const height = useSharedValue(AUTO)
  /** The height it takes once let go. */
  const next = useRef<number | undefined>(undefined)
  const was = useRef<number | undefined>(undefined)
  // As it is drawn before the render now being committed.
  was.current = reduced ? heightOf(box.current) : undefined
  useLayoutEffect(() => {
    const node = box.current as unknown as WebElement | null
    const before = was.current
    was.current = undefined
    if (node == null || before == null || onHold == null) return
    const holding = height.value !== AUTO
    if (holding) node.style.height = 'auto'
    const now = node.offsetHeight
    if (holding && next.current === now) {
      node.style.height = `${before}px`
      return
    }
    if (before - now < 1 || !onHold()) {
      if (holding) height.value = AUTO
      return
    }
    next.current = now
    node.style.height = `${before}px`
    height.value = before
    height.value = fromFirstFrame(
      withDelay(
        MOVE_OUT.duration,
        withTiming(now, JUMP, done => {
          if (done === true) height.value = AUTO
        }),
        ReduceMotion.Never
      )
    )
  })
  // A press that began or ended while it was held is no click.
  useEffect(() => {
    const node = box.current as unknown as WebElement | null
    if (node == null) return
    let pressed = false
    const down = (): void => {
      pressed = height.value !== AUTO
    }
    const click = (event: WebPress): void => {
      // One from a keyboard or a screen reader counts no presses.
      if (!(pressed && event.detail > 0) && height.value === AUTO) return
      event.preventDefault()
      event.stopPropagation()
    }
    node.addEventListener('pointerdown', down, true)
    node.addEventListener('click', click, true)
    return () => {
      node.removeEventListener('pointerdown', down, true)
      node.removeEventListener('click', click, true)
    }
  }, [height])
  const held = useAnimatedStyle(() => ({
    height: height.value === AUTO ? 'auto' : height.value
  }))
  return (
    <Animated.View ref={box} testID={testID} style={[style, held]}>
      {children}
    </Animated.View>
  )
}

function heightOf(view: Node | null): number | undefined {
  const node = view as unknown as WebElement | null
  return node?.offsetParent == null ? undefined : node.offsetHeight
}
