import { expect } from 'chai'

import { flatten, type HierarchyNode } from './pinnedHeadLogic'
import { signOutStep } from './signOutLogic'

/**
 * Presses Sign out on the Account page the phone shows: scrolled to, lifted
 * clear of the floating tab bar, and tapped at its middle. Whether the app
 * then shows its sign-in page is the caller's to check.
 */
export async function signOutFromAccount(m: any): Promise<void> {
  for (let step = 0; step < 8; step++) {
    const nodes = flatten((await m.hierarchy()) as HierarchyNode)
    // The screen is the largest box: a tree can start unbounded (AppiumAUT, Root).
    const screen = nodes
      .filter(node => node.bounds != null)
      .sort(
        (a, b) =>
          b.bounds!.width * b.bounds!.height -
          a.bounds!.width * a.bounds!.height
      )[0]?.bounds
    const next = signOutStep(nodes, screen?.height ?? 0)
    if (next.kind === 'tap') {
      await m.tapOnPoint({ point: next.point })
      return
    }
    if (next.kind === 'scroll')
      await m.scrollUntilVisible({
        element: { text: 'Sign out' },
        timeout: 60000,
        maxScrolls: 60
      })
    else await m.swipe({ start: '50%, 60%', end: '50%, 45%', duration: 800 })
    await m.waitForAnimationToEnd()
  }
  expect.fail('Sign out never stood clear of the tab bar')
}
