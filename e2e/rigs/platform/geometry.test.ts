import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  atRowTop,
  centredArtwork,
  pillBesideCount,
  rgbOf,
  tileTint
} from './geometry'

describe('geometry', function () {
  describe('pillBesideCount', function () {
    const count = { left: 300, top: 100, width: 20, height: 20 }

    it('passes a pill just left of its count on its row', function () {
      expect(
        pillBesideCount({ left: 200, top: 98, width: 92, height: 24 }, count)
      ).equals(undefined)
      // Touching, and overlapping by the 1 px rounding allows.
      expect(
        pillBesideCount({ left: 200, top: 100, width: 100, height: 20 }, count)
      ).equals(undefined)
      expect(
        pillBesideCount({ left: 200, top: 100, width: 101, height: 20 }, count)
      ).equals(undefined)
    })

    it('names a pill too far left, past the count, or on another row', function () {
      expect(
        pillBesideCount(
          { left: 100, top: 100, width: 176, height: 20 },
          count,
          'Add Staff'
        )
      ).equals('Add Staff is 24px left of its count, not beside it')
      expect(
        pillBesideCount({ left: 200, top: 100, width: 103, height: 20 }, count)
      ).equals('the pill is not left of its count (it overlaps by 3px)')
      expect(
        pillBesideCount({ left: 200, top: 120, width: 90, height: 20 }, count)
      ).equals("the pill is not on its count's row")
      expect(
        pillBesideCount({ left: 200, top: 70, width: 90, height: 30 }, count)
      ).equals("the pill is not on its count's row")
    })
  })

  describe('centredArtwork', function () {
    const pill = { left: 0, top: 0, width: 100, height: 40 }

    it('passes artwork centred within 1 px', function () {
      expect(
        centredArtwork(pill, { left: 10, top: 10, width: 20, height: 20 })
      ).equals(undefined)
      expect(
        centredArtwork(pill, { left: 10, top: 11, width: 20, height: 20 })
      ).equals(undefined)
      expect(
        centredArtwork(
          pill,
          { left: 40, top: 9, width: 20, height: 20 },
          { axes: 'both' }
        )
      ).equals(undefined)
    })

    it('names artwork off centre by more, outside, or not drawn', function () {
      expect(
        centredArtwork(pill, { left: 10, top: 11.5, width: 20, height: 20 })
      ).equals('the artwork is 1.5px below centre')
      expect(
        centredArtwork(
          pill,
          { left: 10, top: 7, width: 20, height: 20 },
          { label: 'Print' }
        )
      ).equals('Print is 3px above centre')
      expect(
        centredArtwork(
          pill,
          { left: 10, top: 10, width: 20, height: 20 },
          { axes: 'both', tolerance: 2 }
        )
      ).equals('the artwork is 30px left of centre')
      expect(
        centredArtwork(
          pill,
          { left: 50, top: 10, width: 20, height: 20 },
          { axes: 'both' }
        )
      ).equals('the artwork is 10px right of centre')
      expect(
        centredArtwork(pill, { left: -1, top: 10, width: 20, height: 20 })
      ).equals('the artwork spills out of its container')
      expect(
        centredArtwork(pill, { left: 90, top: 10, width: 20, height: 20 })
      ).equals('the artwork spills out of its container')
      expect(
        centredArtwork(pill, { left: 10, top: 10, width: 0, height: 20 })
      ).equals('the artwork is not drawn')
      expect(
        centredArtwork(pill, { left: 10, top: 10, width: 20, height: 0 })
      ).equals('the artwork is not drawn')
    })
  })

  describe('atRowTop', function () {
    const row = { left: 0, top: 100, width: 300, height: 83 }
    const badge = (top: number, left = 180): typeof row => ({
      left,
      top,
      width: 100,
      height: 24
    })

    it('passes a badge at the inset, and within 1 px of it', function () {
      for (const top of [116, 115, 117])
        expect(atRowTop(row, badge(top), { inset: 16 })).equals(undefined)
    })

    it('names a badge that is centred, above, outside or not drawn', function () {
      expect(
        atRowTop(row, badge(129.5), { inset: 16, label: 'League admin' })
      ).equals("League admin is 13.5px below its row's top line")
      expect(atRowTop(row, badge(110), { inset: 16 })).equals(
        "the artwork is 6px above its row's top line"
      )
      for (const outside of [
        badge(98),
        badge(170),
        badge(116, -1),
        badge(116, 201)
      ])
        expect(atRowTop(row, outside, { inset: 16 })).equals(
          'the artwork spills out of its row'
        )
      for (const size of [{ width: 0 }, { height: 0 }])
        expect(atRowTop(row, { ...badge(116), ...size }, { inset: 16 })).equals(
          'the artwork is not drawn'
        )
    })
  })

  describe('tileTint', function () {
    it('reads a hex colour as getComputedStyle writes it', function () {
      expect(rgbOf('#1565c0')).equals('rgb(21, 101, 192)')
      expect(rgbOf('#FFFFFF')).equals('rgb(255, 255, 255)')
      expect(() => rgbOf('blue')).to.throw('not a #rrggbb colour: blue')
    })

    it('passes every tile on its tint', function () {
      expect(
        tileTint(['rgb(21, 101, 192)', 'rgb(21, 101, 192)'], '#1565c0')
      ).equals(undefined)
    })

    it('names a tile off its tint, or none read', function () {
      expect(
        tileTint(
          ['rgb(21, 101, 192)', 'rgba(0, 0, 0, 0)'],
          '#1565c0',
          'Cal Ripken'
        )
      ).equals('Cal Ripken is rgba(0, 0, 0, 0), not its tint rgb(21, 101, 192)')
      expect(tileTint([], '#1565c0')).equals('the tile is not on screen')
    })
  })
})
