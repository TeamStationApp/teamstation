import React, { useState } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  View,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import { Card, useCardStyle } from '../Card'
import { webStyle } from '../glass'
import { type GameRuleMotion, TRAVEL_EASE_CSS } from './gameRuleMotion'

/** Where the height goes next: what it animates to and when it starts. */
export function resizePlan(
  from: number,
  to: number,
  resize: GameRuleMotion['resize']
): { delayMs: number; ms: number } {
  return { delayMs: to < from ? resize.shrinkDelayMs : 0, ms: resize.ms }
}

/** The height a web card is drawn at, and how it gets there. */
interface WebHeight {
  height: number
  delayMs: number
  ms: number
}

/**
 * The style a web card takes for its measured height: a CSS transition to
 * it, so the browser animates the height and no script runs per frame.
 */
export function webHeightStyle(shown: WebHeight | null): ViewStyle | undefined {
  return shown == null
    ? undefined
    : webStyle({
        height: shown.height,
        transitionProperty: 'height',
        transitionDuration: `${shown.ms}ms`,
        transitionDelay: `${shown.delayMs}ms`,
        transitionTimingFunction: TRAVEL_EASE_CSS
      })
}

/** The web's card: it measures what it holds and transitions to its height. */
function WebHeightCard({
  motion,
  children
}: {
  motion: GameRuleMotion
  children: React.ReactNode
}): React.ReactElement {
  /** Null until measured: the content's own height, unanimated. */
  const [shown, setShown] = useState<WebHeight | null>(null)
  const onLayout = (event: LayoutChangeEvent): void => {
    const next = event.nativeEvent.layout.height
    setShown(current =>
      current == null
        ? { height: next, delayMs: 0, ms: 0 }
        : current.height === next
          ? current
          : { height: next, ...resizePlan(current.height, next, motion.resize) }
    )
  }
  return (
    <Card flush style={webHeightStyle(shown)}>
      <View onLayout={onLayout}>{children}</View>
    </Card>
  )
}

/** A phone's card: its height alone animates, once per commit that moves it. */
function NativeHeightCard({
  motion,
  children
}: {
  motion: GameRuleMotion
  children: React.ReactNode
}): React.ReactElement {
  return (
    <Animated.View layout={motion.resizeLayout} style={useCardStyle()}>
      {children}
    </Animated.View>
  )
}

/**
 * A flush card on Game Rules whose own height changes as rows come and go,
 * and whose outline must travel with them: the outline moves rather than
 * jumps, and nothing in it is stretched. A layout transition of a view
 * inside a card would not do: on the web Reanimated draws a size change as
 * a `scaleY` transform, and the card's edge would jump.
 *
 * On a phone the card itself carries `motion.resizeLayout`, a layout
 * animation of its height alone, started once by the commit that changes
 * it, as the views below it start their travel. On the web it measures
 * what it holds and transitions its CSS height there, clipping what
 * overflows; a shrink waits for the leaving rows to fade
 * (`motion.resize`), so the edge never cuts through one, and a second
 * change starts from where the first has drawn it. Under Reduce Motion the
 * height changes at once (on the web after that same wait) and only the
 * rows' fades show the change.
 */
export function GameRuleHeight(props: {
  motion: GameRuleMotion
  children: React.ReactNode
}): React.ReactElement {
  return Platform.OS === 'web' ? (
    <WebHeightCard {...props} />
  ) : (
    <NativeHeightCard {...props} />
  )
}
