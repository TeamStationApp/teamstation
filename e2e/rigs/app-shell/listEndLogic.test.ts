import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  endFacts,
  expectedGap,
  innerGaps,
  lastCardBottom,
  sameEnd
} from './listEndLogic'

const box = (
  y: number,
  height: number,
  x = 16,
  width = 361
): { x: number; y: number; width: number; height: number } => ({
  x,
  y,
  width,
  height
})

describe('a page’s end above the tab bar', function () {
  // An iPhone at the end of a page: the scroller fills the screen, the last
  // card ends 16 pt above the bar at 769.
  const page = [
    { id: 'root', bounds: box(0, 852, 0, 393) },
    { id: 'scroller', bounds: box(0, 852, 0, 393) },
    { id: 'card-a', bounds: box(400, 137) },
    { id: 'list-gap', bounds: box(537, 14) },
    { id: 'card-b', bounds: box(551, 137) },
    { text: 'inside b', bounds: box(600, 20, 40, 100) },
    { id: 'Tab Bar', bounds: box(769, 83, 0, 393) },
    { id: 'tab-home', bounds: box(780, 50, 30, 80) }
  ]

  it('finds the last card’s bottom over the bar, past anything screen-tall', function () {
    expect(lastCardBottom(page, 769, 852)).equals(688)
    expect(lastCardBottom([], 769, 852)).equals(undefined)
  })

  /** The end of a page whose last row holds its card and a 16 pt gap below. */
  const gapped = (cardBottom: number): typeof page => [
    { id: 'root', bounds: box(0, 852, 0, 393) },
    { id: 'card-a', bounds: box(cardBottom - 316, 150) },
    { id: 'list-gap', bounds: box(cardBottom - 166, 16) },
    { id: 'card-b', bounds: box(cardBottom - 150, 150) },
    { id: 'list-gap', bounds: box(cardBottom, 16) },
    { id: 'Tab Bar', bounds: box(779, 73, 83, 227) }
  ]

  it('reads the card, not the empty gap its row brings below it', function () {
    expect(endFacts(gapped(753), 852, 1)).deep.equals({
      lastBottom: 753,
      barTop: 779,
      scale: 1,
      gap: 26
    })
  })

  it('reads the card in a row whose node holds the card and its gap', function () {
    // The row ends where its gap does, or within a rounded unit of it.
    for (const height of [165, 166, 167])
      expect(
        lastCardBottom(
          [...gapped(753), { id: 'row', bounds: box(603, height) }],
          779,
          852
        ),
        `a row ${height} tall`
      ).equals(753)
    // A card that ends there with no gap in it is still a card.
    expect(
      lastCardBottom(
        [...gapped(753), { id: 'card-c', bounds: box(760, 9) }],
        779,
        852
      )
    ).equals(769)
  })

  it('still reads too small a gap under a card that stands too low', function () {
    // Its gap reaches under the bar.
    expect(endFacts(gapped(769), 852, 1).gap).equals(10)
    expect(
      endFacts([...gapped(769), { id: 'row', bounds: box(619, 166) }], 852, 1)
        .gap
    ).equals(10)
  })

  it('reads the gap, the scale and the bar in one line of facts', function () {
    expect(endFacts(page, 852, 1)).deep.equals({
      lastBottom: 688,
      barTop: 769,
      scale: 1,
      gap: 81
    })
    // An Android capsule 186 px tall: 3 px a point, whatever the width says.
    const android = [
      { id: 'root', bounds: box(0, 2340, 0, 1080) },
      { id: 'card', bounds: box(1300, 506, 48, 984) },
      { id: 'tab-bar-capsule', bounds: box(1854, 186, 0, 1080) }
    ]
    expect(endFacts(android, 2340, 2.625)).deep.equals({
      lastBottom: 1806,
      barTop: 1854,
      scale: 3,
      gap: 16
    })
  })

  it('expects one card margin over the full bar, ten more under iOS’s compact one', function () {
    // iOS's own bar, full: as wide as the screen less its margins.
    expect(
      expectedGap([{ id: 'Tab Bar', bounds: box(769, 83, 21, 350) }], 393)
    ).equals(16)
    // Compact, it draws narrower and ten points lower.
    expect(
      expectedGap([{ id: 'Tab Bar', bounds: box(779, 73, 83, 227) }], 393)
    ).equals(26)
    // Android's capsule is read at its full view whatever it draws.
    expect(
      expectedGap(
        [{ id: 'tab-bar-capsule', bounds: box(1854, 186, 0, 1080) }],
        1080
      )
    ).equals(16)
    expect(expectedGap([], 393)).equals(16)
  })

  it('knows the page has stopped when nothing moved between two reads', function () {
    expect(sameEnd(page, page)).equals(true)
    const moved = page.map(n =>
      n.id === 'card-b' ? { ...n, bounds: box(540, 137) } : n
    )
    expect(sameEnd(page, moved)).equals(false)
  })

  it('measures the gaps between cards, less the two an edge can cut', function () {
    // An Android schedule at 3 units a point, read out of order: a gap cut
    // under the pills, two whole gaps, and one cut by the screen's bottom.
    const mid = [
      { id: 'list-gap', bounds: box(2394, 6) },
      { id: 'pills', bounds: box(840, 150) },
      { id: 'list-gap', bounds: box(990, 33) },
      { id: 'card-a', bounds: box(1023, 300) },
      { id: 'list-gap', bounds: box(1323, 42) },
      { id: 'card-b', bounds: box(1365, 300) },
      { id: 'list-gap', bounds: box(1665, 42) },
      { id: 'card-c', bounds: box(1707, 687) },
      { id: 'tab-bar-capsule', bounds: box(2100, 186) }
    ]
    expect(innerGaps(mid, 3)).deep.equals([14, 14])
    expect(() => innerGaps(page, 1)).throws(/only 0 whole gap/)
    expect(() => innerGaps(mid.slice(0, 5), 3)).throws(/only 1 whole gap/)
  })
})
