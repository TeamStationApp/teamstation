import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  atEndOf,
  endOf,
  floatsAt,
  liftOf,
  releaseOf,
  restPlaces,
  scrollOf,
  seedOf,
  settledLift,
  shareOf,
  strayed
} from './composerLiftModel'

describe('the composer’s lift, in numbers', function () {
  it('settles where React’s own numbers put the field', function () {
    const settled = (
      composerBottom: number,
      drawer = 0,
      drawn = false
    ): number =>
      settledLift({ rest: 92, half: 8, composerBottom, drawer, drawn })
    expect(settled(100), 'closed').equals(92)
    expect(settled(308), 'a keyboard open').equals(300)
    expect(settled(8, 300, true), 'its drawer after a handoff').equals(300)
    expect(settled(63), 'a keyboard shorter than the clearance').equals(92)
    expect(settled(8, 60, true), 'a drawer lower than the rest').equals(60)
    expect(settled(100, 300), 'a drawer on its way out').equals(92)
  })

  it('takes the keyboard’s ride, or the larger of the floor and its edge', function () {
    const at = { following: true, settled: 92, rest: 92, ride: 40, edge: 120 }
    expect(liftOf({ ...at, floor: null })).equals(132)
    expect(liftOf({ ...at, floor: 264 })).equals(264)
    expect(liftOf({ ...at, floor: 100 })).equals(120)
    expect(liftOf({ ...at, following: false, floor: null })).equals(92)
    // The clearance at rest: the rest place, the composer and a gap.
    expect(endOf(52, 16, 92)).equals(100 + 52 + 16)
    expect(endOf(52, 16, 192) - endOf(52, 16, 92)).equals(100)
    expect(releaseOf(300, 300)).equals(undefined)
    expect(releaseOf(300.5, 300)).equals(undefined)
    expect(releaseOf(264, 240)).equals(240)
  })

  it('lowers the band by its drawer and leaves what stands above it', function () {
    const closed = restPlaces({ controls: 52, drawer: 0, gap: 16 })
    const open = restPlaces({ controls: 352 - 300, drawer: 300, gap: 16 })
    expect(closed).deep.equals({ band: 8, controls: 76 })
    expect(open).deep.equals({ band: 8 - 300, controls: 76 })
  })

  it('keeps a reader’s distance from the end of what is there now', function () {
    const at = { content: 2000, viewport: 800, end: 168, distance: 0 }
    expect(scrollOf(at)).equals(1368)
    expect(scrollOf({ ...at, distance: 40 })).equals(1328)
    expect(scrollOf({ ...at, content: 2060, distance: 40 })).equals(1388)
    const short = { content: 600, viewport: 800, distance: 0 }
    expect(scrollOf({ ...short, end: 130 })).equals(0)
    expect(scrollOf({ ...short, end: 200 })).equals(0)
    expect(scrollOf({ ...short, end: 380 })).equals(180)
  })

  it('seeds the frames from React, and tells a missed keyboard from a short one', function () {
    const seed = { composerBottom: 268, half: 8, under: 40 }
    expect(seedOf({ ...seed, open: true, drawn: false })).deep.equals({
      height: 300,
      progress: 1
    })
    const none = { height: 0, progress: 0 }
    expect(seedOf({ ...seed, open: false, drawn: false })).deep.equals(none)
    expect(seedOf({ ...seed, open: true, drawn: true })).deep.equals(none)
    expect(strayed(208, 0)).equals(true)
    expect(strayed(0, 208)).equals(true)
    expect(strayed(208, 190)).equals(false)
    expect(strayed(0, 8)).equals(false)
    expect(strayed(0, 0)).equals(false)
  })

  it('shares the drawer’s way with a reader at the end, as far as there is room', function () {
    const list = { content: 2000, viewport: 800, base: 76 }
    expect(atEndOf({ ...list, offset: 1180 })).equals(true)
    expect(atEndOf({ ...list, offset: 1179 })).equals(false)
    expect(atEndOf({ content: 0, viewport: 800, offset: 0 })).equals(false)
    expect(atEndOf({ content: 100, viewport: 0, offset: 100 })).equals(false)
    expect(shareOf({ ...list, offset: 1368 }, 92, 300)).equals(1)
    expect(shareOf({ ...list, offset: 1576 }, 300, 92)).equals(1)
    expect(shareOf({ ...list, offset: 900 }, 92, 300)).equals(0)
    // A short history: no room before the end is 124 points up.
    const short = { ...list, content: 600 }
    expect(shareOf({ ...short, offset: 0 }, 92, 300)).equals(176 / 208)
    expect(shareOf({ ...short, offset: 176 }, 300, 92)).equals(176 / 208)
    expect(shareOf({ ...short, content: 300, offset: 0 }, 92, 300)).equals(0)
    expect(
      shareOf({ ...list, offset: 1576 }, 92, 264),
      'further up already, and not back'
    ).equals(0)
  })

  it('knows a floating keyboard by its height, as a 32-bit float too', function () {
    expect(floatsAt(undefined, 300)).equals(false)
    expect(floatsAt(254.3, Math.fround(254.3))).equals(true)
    expect(floatsAt(254, 336)).equals(false)
    expect(floatsAt(254, 0), 'closed').equals(false)
  })
})
