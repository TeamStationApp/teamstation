import { expect } from 'chai'

import {
  fitted,
  mediaAspect,
  mediaAvailable,
  mediaGrid,
  mediaRows,
  mediaTileSide,
  viewerRoom
} from './mediaTileLayout'

describe('media tile layout', () => {
  it('takes a third of a phone, 120 points beside a pointer and at most 160', () => {
    const side = (windowWidth: number, finePointer = false): number =>
      mediaTileSide({ windowWidth, finePointer })
    expect(side(390)).equals(130)
    expect(side(320)).equals(107)
    expect(side(1024)).equals(160)
    expect(side(1280, true)).equals(120)
    expect(side(390, true)).equals(120)
  })

  it('gives two tiles or more at least two columns, and one tile the room there is', () => {
    const grid = (
      count: number,
      side: number,
      available: number
    ): [number, number] => {
      const answer = mediaGrid({ count, side, available, gap: 4 })
      return [answer.columns, answer.side]
    }
    expect(grid(10, 130, 249)).deep.equals([2, 122])
    expect(grid(10, 130, 247)).deep.equals([2, 121])
    expect(grid(10, 120, 328)).deep.equals([2, 120])
    expect(grid(10, 160, 328)).deep.equals([2, 160])
    expect(grid(10, 130, 400)).deep.equals([3, 130])
    expect(grid(10, 130, 397.6), 'an exact fit, rounded').deep.equals([3, 129])
    expect(grid(2, 130, 900), 'no more than there are').deep.equals([2, 130])
    expect(grid(1, 130, 249)).deep.equals([1, 130])
    expect(grid(1, 130, 90)).deep.equals([1, 90])
    expect(grid(3, 130, -5)).deep.equals([2, 0])
  })

  it('has the room of the row, less what stands beside the bubble', () => {
    const room = (rowWidth: number, beside: number): number =>
      mediaAvailable({ maxWidth: 273, rowWidth, beside, inset: 24 })
    expect(room(358, 40)).equals(249)
    expect(room(288, 40)).equals(224)
    expect(room(288, 72)).equals(192)
    expect(room(20, 72)).equals(0)
  })

  it('fills the rows in order', () => {
    expect(mediaRows([1, 2, 3, 4, 5], 2)).deep.equals([[1, 2], [3, 4], [5]])
    expect(mediaRows([], 2)).deep.equals([])
  })
})

describe('the room of a full-screen photo or video', () => {
  const PHONE = {
    window: { width: 390, height: 844 },
    top: 59,
    bottom: 34,
    header: 48,
    words: 0,
    line: 52,
    share: 48,
    gap: 8,
    footerGap: 16
  }

  it('lies between the header and the footer, words or none', () => {
    expect(viewerRoom(PHONE)).deep.equals({
      room: { x: 0, y: 115, width: 390, height: 639 },
      bubble: 0
    })
    const { room, bubble } = viewerRoom({ ...PHONE, words: 52 })
    expect([room.height, bubble]).deep.equals([571, 52])
    // A browser has no Share: the words stand on the inset.
    expect(viewerRoom({ ...PHONE, words: 52, share: 0 }).room.height).equals(
      844 - 115 - 34 - 8 - 52
    )
  })

  it('gives long words a third of the window, and never the media’s two fifths', () => {
    const tall = { ...PHONE, window: { width: 390, height: 1000 } }
    expect(viewerRoom({ ...tall, words: 2000 }).bubble).equals(350)
    expect(viewerRoom({ ...PHONE, words: 2000 }).room.height).approximately(
      844 * 0.4,
      0.01
    )
    const side = {
      ...PHONE,
      window: { width: 844, height: 390 },
      top: 12,
      side: 59,
      bottom: 21,
      words: 2000
    }
    const { room, bubble } = viewerRoom(side)
    expect([bubble, room.height]).deep.equals([73, 156])
    expect(
      viewerRoom({ ...side, header: 120 }).bubble,
      'one line at least'
    ).equals(52)
    expect([room.x, room.width]).deep.equals([59, 726])
    expect(viewerRoom({ ...side, header: 400 }).room.height).equals(1)
  })

  it('fits a shape into it, told by the file, by itself or by its poster', () => {
    expect(fitted(1.5, { width: 390, height: 639 })).deep.equals({
      width: 390,
      height: 260
    })
    expect(fitted(0.5, { width: 390, height: 640 })).deep.equals({
      width: 320,
      height: 640
    })
    const photo = { contentType: 'image/jpeg' }
    const clip = { contentType: 'video/mp4' }
    expect(mediaAspect({ ...photo, width: 3, height: 2 })).equals(1.5)
    expect(mediaAspect(photo, { width: 2, height: 1 })).equals(2)
    expect(mediaAspect({ ...photo, width: 0, height: 2 })).equals(1)
    expect(mediaAspect({ ...clip, poster: { width: 9, height: 16 } })).equals(
      9 / 16
    )
    expect(mediaAspect(clip)).equals(16 / 9)
  })
})
