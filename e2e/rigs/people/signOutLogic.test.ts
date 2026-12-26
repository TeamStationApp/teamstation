import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Bounds, HierarchyNode } from './pinnedHeadLogic'
import { signOutStep } from './signOutLogic'

const box = (x: number, y: number, width: number, height: number): Bounds => ({
  x,
  y,
  width,
  height
})

describe('signOutLogic', function () {
  // A cloud Pixel's Account page: the tab bar's capsule from 2143.
  const capsule: HierarchyNode = {
    id: 'tab-bar-capsule',
    bounds: box(55, 2143, 970, 163)
  }

  it('taps Sign out at its middle when it stands clear of the tab bar', function () {
    const nodes: HierarchyNode[] = [
      capsule,
      { text: 'Sign out', bounds: box(400, 1500, 280, 60) }
    ]
    expect(signOutStep(nodes, 2424)).deep.equals({
      kind: 'tap',
      point: '540,1530'
    })
  })

  it('lifts the page when the tab bar covers it, and scrolls when it is not drawn', function () {
    const under: HierarchyNode[] = [
      capsule,
      { text: 'Sign out', bounds: box(400, 2180, 280, 60) }
    ]
    expect(signOutStep(under, 2424)).deep.equals({ kind: 'lift', far: false })
    // iOS names it in its label; without a tab bar the screen's foot bounds it.
    const ios: HierarchyNode[] = [
      { accessibilityText: 'Sign out', bounds: box(150, 830, 100, 22) }
    ]
    expect(signOutStep(ios, 844)).deep.equals({ kind: 'lift', far: false })
    // An iPhone lists it well below the screen, on a page of many teams.
    const below: HierarchyNode[] = [
      { accessibilityText: 'Sign out', bounds: box(164, 1401, 66, 49) }
    ]
    expect(signOutStep(below, 852)).deep.equals({ kind: 'lift', far: true })
    expect(signOutStep([capsule], 2424)).deep.equals({ kind: 'scroll' })
  })
})
