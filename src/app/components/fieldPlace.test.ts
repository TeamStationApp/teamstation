import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Aim, type Fit, partOf, placeFor } from './fieldPlace'

describe('where a page goes for its focused field', function () {
  /** A field of 48 at 700, under a header of 72 and over a keyboard at 500. */
  const aim: Aim = {
    y: 700,
    top: 0,
    foot: 48,
    gap: 48,
    under: 72,
    limit: 500,
    pageTop: 0,
    end: 1500,
    nearest: false
  }

  const places: Array<[string, Partial<Aim>, number, number | undefined]> = [
    ['covered: its foot and the space over the keyboard', {}, 0, 296],
    ['clear with its space', {}, 296, undefined],
    ['a point short of its space', {}, 295, undefined],
    ['two points short of it', {}, 294, 296],
    ['behind the header: to the keyboard too', {}, 650, 296],
    ['behind it, by the nearest way', { nearest: true }, 650, 628],
    ['covered, by the nearest way', { nearest: true, gap: 0 }, 0, 248],
    ['no further than the page’s end', { end: 200 }, 0, 200],
    ['at that end already', { end: 200 }, 200, undefined],
    ['never above the page’s top', { y: 100 }, 400, 0],
    ['on a page that starts lower in the window', { pageTop: 20 }, 0, 316],
    ['moved behind the keyboard, shown before', { was: 640 }, 236, 296],
    ['moved there from its last bit of space', { was: 660 }, 210, 296],
    ['moved, out of sight before', { was: 640 }, 0, undefined],
    ['moved within the space it kept', { was: 690 }, 286, 296],
    ['moved, with less than its space before', { was: 690 }, 270, undefined],
    ['moved up behind the header', { was: 900 }, 660, 296],
    ['the part asked for alone', { top: 100, foot: 124 }, 0, 372]
  ]
  for (const [what, change, at, to] of places)
    it(what, () => {
      expect(placeFor({ ...aim, ...change }, at)).equals(to)
    })

  /** Lines of 24 with 12 of padding, in a space of 380. */
  const fit: Fit = {
    whole: 700,
    space: 380,
    line: undefined,
    tallLine: 24,
    padding: 12,
    moved: false
  }
  const parts: Array<[string, Partial<Fit>, number, number]> = [
    ['all of a field that fits', { whole: 380, line: 100 }, 0, 380],
    ['the last line of one that holds its foot', {}, 664, 700],
    ['the line tapped, from its own top', { line: 200 }, 180, 224],
    [
      'a line whose lines moved, from one above',
      { line: 200, moved: true },
      176,
      224
    ],
    ['the first line, no higher than the field', { line: 5 }, 0, 29],
    ['the last, no lower than it', { line: 695 }, 684, 700]
  ]
  for (const [what, change, top, foot] of parts)
    it(`shows ${what}`, () => {
      expect(partOf({ ...fit, ...change })).deep.equals({ top, foot })
    })
})
