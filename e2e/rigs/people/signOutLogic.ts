import { type HierarchyNode, label, navTop } from './pinnedHeadLogic'

/** Room kept between the control's middle and the tab bar's top, in device units. */
export const CLEAR_OF_NAV = 24

/**
 * The next step toward Account's Sign out: tap it at its middle once that
 * stands above the floating tab bar, lift the page when the bar covers it (a
 * tap there opens the tab under it), or scroll to it when it is not drawn. An
 * iPhone lists the control while it is still below the screen: `far` says so,
 * and the lift is then a long one.
 */
export type SignOutStep =
  | { kind: 'tap'; point: string }
  | { kind: 'lift'; far: boolean }
  | { kind: 'scroll' }

export function signOutStep(
  nodes: HierarchyNode[],
  height: number
): SignOutStep {
  const button = nodes.find(n => label(n) === 'Sign out' && n.bounds != null)
  if (button == null) return { kind: 'scroll' }
  const { x, y, width, height: tall } = button.bounds!
  const middle = y + tall / 2
  if (middle + CLEAR_OF_NAV > navTop(nodes, height))
    return { kind: 'lift', far: middle > height }
  return {
    kind: 'tap',
    point: `${Math.round(x + width / 2)},${Math.round(middle)}`
  }
}
