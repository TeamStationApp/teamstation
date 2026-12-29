import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import { Reveal, type RevealProps } from '../app/components/Reveal'
import { standing } from './fadingCopy'
import { propsAbove } from './fiberProps'

/** What the suites that draw a `PeopleCard` read of its rows. */

/** The name `name` as its row shows it now, but for one that is leaving. */
export function nameNode(name: string): HTMLElement {
  const found = standing('[dir="auto"]').find(node => node.textContent === name)
  if (found == null) throw new Error(`no row shows "${name}"`)
  return found
}

/** The `Reveal` the row named is in. */
export const revealOf = (name: string): RevealProps =>
  propsAbove<RevealProps>(nameNode(name), Reveal)[0]

/**
 * The view that slides the row named in a browser: around the fading copy's
 * own view and its `Reveal`'s. None with Reduce Motion on.
 */
export const moverOf = (
  name: string
): { layout?: BaseAnimationBuilder } | undefined =>
  propsAbove<{ layout?: BaseAnimationBuilder }>(
    nameNode(name),
    Animated.View
  ).at(2)

/** Whether each row named slides, or fades, to a new place in this render. */
export const moves = (names: readonly string[]): boolean[] =>
  names.map(name => (moverOf(name) ?? revealOf(name)).layout != null)
