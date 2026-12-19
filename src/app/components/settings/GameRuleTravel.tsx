import React from 'react'
import { Platform, type StyleProp, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import {
  type GameRuleMotion,
  TRAVEL_EASE_CSS,
  TRAVEL_MS
} from './gameRuleMotion'

interface GameRuleTravelProps {
  motion: GameRuleMotion
  /** For a view that mounts onto a showing screen. */
  entering?: GameRuleMotion['entering']
  /** For a view that unmounts from a showing screen. */
  exiting?: GameRuleMotion['exiting']
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}

/** A view that may travel after this commit, and where it was before it. */
interface Moved {
  owner: GameRuleTravel
  node: HTMLElement
  before: number
}

/** The views of this commit still to travel (`flush`). */
const moved: Moved[] = []

/**
 * Starts every travel this commit asks for, in one pass once its layout
 * effects have run: first it reads where each view now sits (and where a
 * travel under way draws it), then it starts every animation, so the
 * browser lays the page out once rather than once per view.
 */
function flush(): void {
  const queued = moved.splice(0)
  const travels = queued.map(({ owner, node, before }) => {
    const after = node.offsetTop
    if (before === after || !node.isConnected) return null
    const drawn =
      owner.travel == null
        ? 0
        : new DOMMatrixReadOnly(window.getComputedStyle(node).transform).m42
    return { owner, node, from: before - after + drawn }
  })
  for (const travel of travels) {
    if (travel == null) continue
    const { owner, node, from } = travel
    owner.travel?.cancel()
    const animation = node.animate(
      [
        { transform: `translateY(${from}px)` },
        { transform: 'translateY(0px)' }
      ],
      { duration: TRAVEL_MS, easing: TRAVEL_EASE_CSS }
    )
    owner.travel = animation
    // Settled, it is drawn where it sits: the next travel need not ask.
    animation.onfinish = () => {
      if (owner.travel === animation) owner.travel = undefined
    }
  }
}

/**
 * A view on Game Rules that travels to its new place when something above
 * it grows or shrinks, and never scales. Its own height changes at once,
 * so a section that opens grows while what follows travels down to make
 * room.
 *
 * On a phone this is `motion.travel`, a layout animation of its origin
 * alone. On the web Reanimated's layout transition draws a size change as a
 * `scale` transform, which squashed a section's title while it opened and
 * stretched it while it closed, so the web moves it itself: each update
 * reads where it sits before React changes the page (which already counts
 * any move by a card above that animates its own height,
 * `GameRuleHeight`), and once the commit is in, every view that moved is
 * drawn back where it was and translated to where it now is (from where it
 * is drawn, when a travel is already under way), all of them in one pass.
 * Reduce Motion (`motion.travel` undefined) leaves it to snap, as the fades
 * around it say what changed.
 */
export class GameRuleTravel extends React.Component<GameRuleTravelProps> {
  private readonly ref = React.createRef<HTMLElement>()
  /** The web travel under way, until it finishes. */
  travel: Animation | undefined

  private node(): HTMLElement | null {
    if (Platform.OS !== 'web' || this.props.motion.travel == null) return null
    const node = this.ref.current
    return node != null && typeof node.animate === 'function' ? node : null
  }

  getSnapshotBeforeUpdate(): number | null {
    return this.node()?.offsetTop ?? null
  }

  componentDidUpdate(
    previous: GameRuleTravelProps,
    state: unknown,
    before: number | null
  ): void {
    const node = this.node()
    if (node == null || before == null) return
    if (moved.length === 0) queueMicrotask(flush)
    moved.push({ owner: this, node, before })
  }

  render(): React.ReactElement {
    const { motion, entering, exiting, style, children } = this.props
    return (
      <Animated.View
        ref={this.ref as never}
        entering={entering}
        exiting={exiting}
        layout={Platform.OS === 'web' ? undefined : motion.travel}
        style={style}
      >
        {children}
      </Animated.View>
    )
  }
}
