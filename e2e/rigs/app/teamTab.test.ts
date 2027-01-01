import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HierarchyNode } from '../people/pinnedHeadLogic'
import { tapTeamTab, teamTabBox } from './teamTab'

const node = (
  text: string,
  x: number,
  y: number,
  width: number,
  height: number
): HierarchyNode => ({ text, bounds: { x, y, width, height } })

/** A team page at its top, as an iPhone 15 read it on 2026-12-27. */
const atTop: HierarchyNode[] = [
  { id: 'team-hero-words', bounds: { x: 103, y: 144, width: 155, height: 57 } },
  { id: 'hero-kind-pill', ...node('Team', 304, 144, 56, 20) },
  node('Team', 315, 145, 34, 18),
  node('Team sections', 0, 237, 393, 57),
  node('Schedule', 20, 241, 90, 49),
  node('Team', 197, 241, 69, 49),
  node('Team', 211, 255, 40, 21),
  // The bottom bar.
  node('Schedule', 100, 790, 60, 40)
]

/** The same page with its band pinned: the hero is gone off the top. */
const pinned: HierarchyNode[] = [
  node('Team sections', 0, 98, 393, 57),
  node('Team', 197, 102, 69, 49),
  node('PLAYERS', 16, 180, 100, 20)
]

describe('teamTabBox', () => {
  it("finds the strip's Team, not the hero's kind pill", () => {
    expect(teamTabBox(atTop)).deep.equals({
      x: 197,
      y: 241,
      width: 69,
      height: 49
    })
  })

  it('finds it with the band pinned and the hero gone', () => {
    expect(teamTabBox(pinned)).deep.equals({
      x: 197,
      y: 102,
      width: 69,
      height: 49
    })
  })

  it("finds another tab of the strip, not the bottom bar's", () => {
    expect(teamTabBox(atTop, 'Schedule')?.y).equals(241)
  })

  it('is undefined before the strip shows', () => {
    expect(teamTabBox(atTop.slice(0, 3))).equals(undefined)
  })
})

describe('tapTeamTab', () => {
  it("taps the middle of the strip's Team", async () => {
    const taps: string[] = []
    await tapTeamTab({
      hierarchy: async () => ({ children: atTop }),
      tapOn: async ({ point }) => taps.push(point)
    })
    expect(taps).deep.equals(['232,266'])
  })

  it('throws when the strip never shows', async () => {
    let error: unknown
    await tapTeamTab(
      { hierarchy: async () => ({ children: [] }), tapOn: async () => 0 },
      'Team',
      { waitMs: 10, everyMs: 1 }
    ).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).contains("No Team tab in the team page's")
  })
})
