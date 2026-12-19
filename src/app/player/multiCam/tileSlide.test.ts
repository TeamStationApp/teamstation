import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Rect } from './layout'
import { TILE_SLIDE_MS, tileMove, type TilePlace } from './tileSlide'

const SLOT_A: Rect = { x: 0, y: 0, w: 400, h: 225 }
const SLOT_B: Rect = { x: 0, y: 229, w: 400, h: 225 }

const place = (rect: Rect, over: Partial<TilePlace> = {}): TilePlace => ({
  rect,
  standingAside: false,
  dragged: false,
  ...over
})

describe("a phone tile's move during a held drag", function () {
  it('slides as the browser grid slides its tiles', function () {
    expect(TILE_SLIDE_MS).equals(200)
  })

  it('stays put in the same slot with nothing let go', function () {
    expect(tileMove(place(SLOT_A), place(SLOT_A))).equals('none')
    expect(
      tileMove(
        place(SLOT_A, { standingAside: true }),
        place(SLOT_A, { standingAside: true })
      )
    ).equals('none')
    expect(
      tileMove(place(SLOT_A), place(SLOT_A, { standingAside: true }))
    ).equals('none')
  })

  it('slides out of the way of a carried tile, and back once it is let go', function () {
    expect(
      tileMove(
        place(SLOT_B, { standingAside: true }),
        place(SLOT_A, { standingAside: true })
      )
    ).equals('slide')
    // Let go somewhere that was no drop: home again.
    expect(
      tileMove(place(SLOT_A, { standingAside: true }), place(SLOT_B))
    ).equals('slide')
  })

  it('settles the tile let go, into a new slot or its own', function () {
    expect(tileMove(place(SLOT_A, { dragged: true }), place(SLOT_B))).equals(
      'settle'
    )
    expect(tileMove(place(SLOT_A, { dragged: true }), place(SLOT_A))).equals(
      'settle'
    )
  })

  it('puts the carried tile, and a tile moved with nothing carried, at once', function () {
    expect(tileMove(place(SLOT_A), place(SLOT_A, { dragged: true }))).equals(
      'jump'
    )
    expect(
      tileMove(
        place(SLOT_A, { dragged: true }),
        place(SLOT_B, { dragged: true })
      )
    ).equals('jump')
    // A turn of the phone.
    expect(tileMove(place(SLOT_A), place(SLOT_B))).equals('jump')
  })
})
