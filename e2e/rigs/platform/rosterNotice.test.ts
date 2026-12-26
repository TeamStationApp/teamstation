import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Node, OFFLINE_LINE, type Rect } from './offlineScreens'
import {
  type Bounds,
  noticeProblems,
  type NoticeReads,
  noticeStrip
} from './rosterNotice'

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height
})

/** An iPhone 15's sheet as a run read it (points). */
const SHEET = rect(0, 59, 393, 759)
const LINE: Node = {
  accessibilityText: OFFLINE_LINE,
  text: OFFLINE_LINE,
  bounds: rect(0, 790, 393, 15)
}
const under: Bounds = {
  sheet: SHEET,
  bar: rect(16, 726, 361, 52),
  back: rect(16, 726, 174, 36),
  save: rect(202, 726, 175, 36),
  centre: rect(137, 215, 118, 38),
  catcher: rect(137, 480, 118, 38)
}
const online: Bounds = {
  ...under,
  bar: rect(16, 714, 361, 64),
  back: rect(16, 720, 146, 36),
  save: rect(231, 720, 146, 36),
  mic: rect(173, 714, 48, 48)
}
const good: NoticeReads = {
  tab: 'Defense',
  online,
  early: false,
  before: under,
  showing: under,
  strip: { top: 778, from: 'the sheet’s bottom' },
  left: true,
  after: online
}
const without = (bounds: Bounds, key: string): Bounds =>
  Object.fromEntries(Object.entries(bounds).filter(([name]) => name !== key))

describe('the roster notice rig', function () {
  describe('noticeStrip', function () {
    it('takes an iPhone strip from the sheet’s bottom, not from its line’s text', function () {
      expect(noticeStrip([LINE], SHEET, 'ios')).deep.equals({
        top: 778,
        from: 'the sheet’s bottom'
      })
    })

    it('takes the node that reaches the sheet’s bottom around the line', function () {
      const sheet = rect(0, 132, 1080, 2205)
      const line: Node = { ...LINE, bounds: rect(42, 2250, 996, 45) }
      const strip: Node = {
        type: 'ViewGroup',
        bounds: rect(0, 2232, 1080, 105)
      }
      // A row around the text alone stops short of the bottom: not the strip.
      const row: Node = { type: 'Row', bounds: rect(0, 2245, 1080, 55) }
      expect(noticeStrip([row, strip, line], sheet, 'android')).deep.equals({
        top: 2232,
        from: 'ViewGroup'
      })
      expect(noticeStrip([row, line], sheet, 'android')).equals(undefined)
    })

    it('reads none without the line or the sheet', function () {
      expect(noticeStrip([], SHEET, 'ios')).equals(undefined)
      expect(noticeStrip([LINE], undefined, 'ios')).equals(undefined)
    })
  })

  describe('noticeProblems', function () {
    it('finds nothing wrong with a sheet that holds still', function () {
      expect(noticeProblems(good)).deep.equals([])
      // The microphone not back yet: compared with the sheet under the notice.
      expect(noticeProblems({ ...good, after: under })).deep.equals([])
    })

    const lowered: Bounds = {
      ...under,
      bar: rect(16, 752, 361, 36),
      back: rect(16, 752, 174, 36),
      save: rect(202, 752, 175, 36)
    }
    const cases: Array<[string, Partial<NoticeReads>, string[]]> = [
      [
        'the replaced footer, lowered ten points into the strip',
        { before: lowered, showing: lowered, after: online },
        [
          'bar runs under the strip',
          'back runs under the strip',
          'save runs under the strip'
        ]
      ],
      [
        'a button that touches the strip',
        {
          before: { ...under, save: rect(202, 742, 175, 36) },
          showing: { ...under, save: rect(202, 742, 175, 36) }
        },
        ['save touches the strip']
      ],
      [
        'a field that the notice shortens',
        { showing: { ...under, catcher: rect(137, 460, 118, 38) } },
        ['moved as it came: catcher']
      ],
      [
        'a sheet that the notice shortens',
        { showing: { ...under, sheet: rect(0, 59, 393, 719) } },
        ['moved as it came: sheet']
      ],
      [
        'a field that was never read',
        {
          before: without(without(under, 'centre'), 'catcher'),
          showing: without(without(under, 'centre'), 'catcher')
        },
        ['not read before: centre, catcher']
      ],
      ['a notice that never left', { left: false }, ['the notice never left']],
      [
        'a sheet left changed by the notice',
        { after: { ...online, catcher: rect(137, 460, 118, 38) } },
        ['not as it was after: catcher']
      ],
      [
        'a notice that came too soon',
        { early: true },
        ['the notice showed before the sheet was read']
      ],
      [
        'no notice at all',
        { showing: undefined, strip: undefined },
        ['the offline notice never showed']
      ],
      ['no strip', { strip: undefined }, ['the strip was not read']],
      ['no last read', { after: undefined }, ['not read once it had gone']],
      ['no online read', { online: undefined }, ['not as it was after: online']]
    ]
    for (const [name, bad, want] of cases)
      it(`reports ${name}`, function () {
        const got = noticeProblems({ ...good, ...bad })
        for (const one of want)
          expect(
            got.some(line => line.startsWith(`Defense: ${one}`)),
            `${one} in ${got.join(' | ')}`
          ).equals(true)
      })
  })
})
