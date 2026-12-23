import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  alongRow,
  type Bounds,
  centreOf,
  clearOfAppBars,
  clearOfBars,
  downPage,
  findText,
  flatten,
  heldLeft,
  inCard,
  middleOf,
  type Node,
  onScreen,
  pageBars,
  READER_LAYOUT,
  reads,
  rowFigures,
  rowName,
  screenOf,
  showsFigure,
  sidewaysFaults,
  type TableView,
  tableView,
  topToBottom,
  totalsShown,
  towardMiddle,
  underHead,
  withRoom
} from './statsPhoneLogic'

const SCREEN = { width: 390, height: 844 }
const CLEAR = { top: 80, bottom: 40 }
const at = (
  text: string,
  x: number,
  y: number,
  width = 60,
  height = 20,
  type?: string
): Node => ({ text, type, bounds: { x, y, width, height } })

describe('the stats tables on a phone, as values', function () {
  it('flattens a hierarchy, the root first, and nothing for none', function () {
    const leaf = at('PIK', 10, 10)
    const tree: Node = { type: 'Application', children: [{ children: [leaf] }] }
    expect(flatten(tree)).deep.equals([tree, { children: [leaf] }, leaf])
    expect(flatten(undefined)).deep.equals([])
  })

  it("reads the application's frame, or an iPhone's", function () {
    expect(
      screenOf([
        { type: 'Other' },
        { type: 'Application', bounds: { x: 0, y: 0, width: 430, height: 932 } }
      ])
    ).deep.equals({ width: 430, height: 932 })
    expect(screenOf([{ type: 'Application' }])).deep.equals(SCREEN)
    expect(screenOf([])).deep.equals(SCREEN)
  })

  it('counts a node on the page only clear of the bars and the sides', function () {
    expect(onScreen(at('a', 10, 100), SCREEN, CLEAR)).equals(true)
    expect(onScreen({ text: 'a' }, SCREEN, CLEAR)).equals(false)
    expect(onScreen(at('a', -1, 100), SCREEN, CLEAR)).equals(false)
    expect(onScreen(at('a', 10, 80), SCREEN, CLEAR)).equals(false)
    expect(onScreen(at('a', 10, 784), SCREEN, CLEAR)).equals(false)
    expect(onScreen(at('a', 10, 783), SCREEN, CLEAR)).equals(true)
    const wide = at('Open Mookie Betts', 350, 100, 80, 20, 'Button')
    expect(onScreen(wide, SCREEN, CLEAR)).equals(false)
    expect(onScreen(wide, SCREEN, { ...CLEAR, buttonsOverflow: true })).equals(
      true
    )
    expect(
      onScreen({ ...wide, type: 'StaticText' }, SCREEN, {
        ...CLEAR,
        buttonsOverflow: true
      })
    ).equals(false)
  })

  describe("the app's own bars", function () {
    const phone = { width: 393, height: 852 }
    const large = at('Tab Bar', 0, 769, 393, 83, 'TabBar')
    const small = at('Tab Bar', 61, 779, 271, 73, 'TabBar')
    const back = at('Back', 12, 58, 48, 49, 'Button')
    const pills = (y: number): Node => at('Team sections', 0, y, 393, 57)

    it('hides a row under the tab bar, large or small', function () {
      const clear = { ...CLEAR, buttonsOverflow: true }
      expect(clearOfAppBars([large], phone, clear)).deep.equals({
        top: 80,
        bottom: 83,
        buttonsOverflow: true
      })
      expect(clearOfAppBars([small], phone, clear).bottom).equals(73)
      const row = at('Open Mookie Betts', 28, 766, 93, 34, 'Button')
      expect(onScreen(row, phone, CLEAR)).equals(true)
      expect(
        onScreen(row, phone, clearOfAppBars([large], phone, CLEAR))
      ).equals(false)
    })

    it('hides a row under the section pills once they are docked', function () {
      const row = at('Open Mookie Betts', 28, 128, 93, 34, 'Button')
      const seen = (nodes: Node[]): boolean =>
        onScreen(row, phone, clearOfAppBars(nodes, phone, CLEAR))
      expect(seen([back, pills(319), large])).equals(true)
      expect(seen([back, pills(107), large])).equals(false)
      expect(
        clearOfAppBars([back, pills(107), large], phone, CLEAR)
      ).deep.equals({ top: 164, bottom: 83 })
    })

    it('changes nothing without a tab bar, or where the layout keeps more', function () {
      expect(clearOfAppBars([back, pills(107)], phone, CLEAR)).equals(CLEAR)
      expect(clearOfAppBars([{ type: 'TabBar' }], phone, CLEAR)).equals(CLEAR)
      const more = { top: 110, bottom: 100 }
      expect(clearOfAppBars([back, large], phone, more)).deep.equals(more)
    })
  })

  describe('a table scrolled sideways', function () {
    const phone = { width: 393, height: 852 }
    const PIK = 889
    /** A table's head, two rows and key, its figures scrolled by `by`. */
    const table = (by: number, nameBy = 0): Node[] => [
      // The key of the table above reads the same.
      at('PIK', 202, 300, 19, 16),
      at('Player', 29, 606, 39, 17),
      at('GP', 135 - by, 606, 18, 17),
      at('PIK', PIK - by, 606, 19, 17),
      at('Open Mookie Betts', 28 - nameBy, 627, 93, 44, 'Button'),
      at('Mookie Betts, PIK, 0', 876 - by, 640, 32, 18),
      at('3', 5, 640, 9, 18),
      at('Open Shohei Ohtani', 28, 661, 93, 44, 'Button'),
      at('Shohei Ohtani, PIK, 0', 876 - by, 674, 32, 18),
      at('PIK', 202, 706, 19, 16),
      at('Picked off', 232, 706, 58, 16)
    ]
    const view = (nodes: Node[]): TableView =>
      tableView(nodes, 'Mookie Betts', 'PIK', 649)
    const faults = (before: Node[], after: Node[]): string[] =>
      sidewaysFaults('PIK', view(before), view(after), phone)

    it('reads the head above the row, never the key below it', function () {
      expect(view(table(0)).head?.x).equals(PIK)
      expect(view(table(0)).name?.y).equals(627)
      const keyOnly = table(0).filter(
        node => node.text !== 'PIK' || node.bounds!.y > 700
      )
      expect(view(keyOnly).head).equals(undefined)
      expect(faults(keyOnly, keyOnly)).deep.equals([
        'no head PIK above the row',
        'PIK is not in view'
      ])
    })

    it('passes a table that scrolled with its names held', function () {
      expect(faults(table(0), table(540))).deep.equals([])
    })

    it('fails a table that did not move, though its key is on screen', function () {
      expect(faults(table(0), table(0))).deep.equals([
        'PIK is not in view',
        'the table did not move: PIK is still at 889'
      ])
      // Nor does the key of the table above answer for a missing head.
      const headless = table(0).filter(node => node.bounds!.x !== PIK)
      expect(faults(headless, headless)).deep.equals([
        'PIK was in view before any swipe',
        'the table did not move: PIK is still at 202'
      ])
    })

    it('says a column was in view from the start', function () {
      expect(faults(table(540), table(560))).deep.equals([
        'PIK was in view before any swipe'
      ])
    })

    it('fails a name that went with the figures, or is gone', function () {
      expect(faults(table(0), table(540, 540))).deep.equals([
        'the name moved from 28 to -512'
      ])
      expect(faults(table(0), [])).deep.equals([
        'PIK is not in view',
        "the row's name is not there"
      ])
    })

    it("counts a column cut by the card's edge as out of view", function () {
      const box = (x: number): Bounds => ({ x, y: 1114, width: 9, height: 17 })
      expect(inCard(box(384), phone)).equals(false)
      expect(inCard(box(356), phone)).equals(true)
      expect(inCard(box(4), phone)).equals(false)
      expect(inCard(undefined, phone)).equals(false)
    })

    it('names the row at a height by its frozen name, not a figure', function () {
      expect(rowName(table(540), 649)).equals('Open Mookie Betts')
      expect(rowName(table(0), 683)).equals('Open Shohei Ohtani')
      expect(rowName(table(0), 760)).equals(undefined)
      expect(rowName([{ text: 'Ravens' }], 649)).equals(undefined)
    })
  })

  describe("a page's own bars in Safari", function () {
    const PHONE = { width: 393, height: 852 }
    const tabs = [
      at('Home', 21, 671, 71, 62, 'Button'),
      at('Search', 231, 671, 71, 62, 'Button')
    ]
    const header = [
      at('Back', 12, 58, 48, 49, 'Button'),
      at('Account, Dave Roberts', 333, 60, 44, 45)
    ]
    const safariBack = at('Back', 34, 770, 48, 48, 'Button')
    const strip = (y: number): Node => at('Game sections', 0, y, 393, 56)

    it('measures the header and the tab bar', function () {
      const page = [...header, strip(460), ...tabs, safariBack]
      expect(pageBars(page)).deep.equals({ top: 107, foot: 671 })
      expect(pageBars([header[1], ...tabs])).deep.equals({
        top: 105,
        foot: 671
      })
    })

    it('counts the section strip as the header only once it is docked', function () {
      expect(pageBars([...header, strip(107), ...tabs])?.top).equals(163)
      expect(pageBars([...header, strip(120), ...tabs])?.top).equals(107)
    })

    it('has none on a page with no tab bar, or no header', function () {
      expect(pageBars([...header, safariBack])).equals(undefined)
      expect(pageBars([...tabs, safariBack])).equals(undefined)
      // A Search button elsewhere on the page is no tab.
      expect(
        pageBars([
          ...header,
          tabs[0],
          at('Search', 300, 200, 60, 40, 'Button'),
          { text: 'Search', type: 'Button' }
        ])
      ).equals(undefined)
    })

    it('hides a row under the tab bar, and keeps the layout where none is', function () {
      const row = at('Mookie Betts', 28, 705, 93, 44, 'Button')
      const page = [...header, ...tabs, row]
      const clear = clearOfBars(page, PHONE, {
        ...CLEAR,
        buttonsOverflow: true
      })
      expect(clear).deep.equals({
        top: 107,
        bottom: 181,
        buttonsOverflow: true
      })
      expect(onScreen(row, PHONE, CLEAR)).equals(true)
      expect(onScreen(row, PHONE, clear)).equals(false)
      expect(clearOfBars([row], PHONE, CLEAR)).equals(CLEAR)
    })

    it('leaves the room a node needs beside it', function () {
      const clear = { top: 107, bottom: 181, buttonsOverflow: true }
      expect(withRoom(clear, {})).deep.equals(clear)
      expect(withRoom(clear, { above: 72, below: 40 })).deep.equals({
        top: 179,
        bottom: 221,
        buttonsOverflow: true
      })
    })

    it('swipes a node to the middle of what is clear, from inside it', function () {
      const clear = { top: 107, bottom: 181 }
      const box = (y: number): Bounds => ({ x: 28, y, width: 93, height: 44 })
      expect(towardMiddle(box(705), PHONE, clear, 0.1)).deep.equals({
        startX: 39,
        startY: 465,
        endX: 39,
        endY: 313,
        duration: 400
      })
      // Far off, no farther than fits between the bars, down the page or up.
      const down = towardMiddle(box(1700), PHONE, clear, 0.1)
      expect([down.startY, down.endY]).deep.equals([586, 192])
      const up = towardMiddle(box(-900), PHONE, clear, 0.1)
      expect([up.startY, up.endY]).deep.equals([192, 586])
      // Near the middle, still far enough to be a scroll.
      const near = towardMiddle(box(372), PHONE, clear, 0.1)
      expect([near.startY, near.endY]).deep.equals([409, 369])
    })

    it('settles between the bars, however far the page runs on after a swipe', function () {
      const clear = { top: 107, bottom: 181 }
      for (const run of [1, 1.6, 2.3, 2.6])
        for (const from of [-900, 60, 627, 705, 1700]) {
          let y = from
          let swipes = 0
          const shown = (): boolean =>
            onScreen(at('Total', 28, y, 93, 44), PHONE, clear)
          for (; swipes < 16 && !shown(); swipes++) {
            const swipe = towardMiddle(
              { x: 28, y, width: 93, height: 44 },
              PHONE,
              clear,
              0.1
            )
            y -= (swipe.startY - swipe.endY) * run
          }
          expect(shown(), `from ${from}, running on ${run}`).equals(true)
          expect(swipes, `from ${from}, running on ${run}`).lessThan(8)
        }
    })
  })

  it('finds the first or the last node of a text on the page', function () {
    const first = at('Player', 10, 100)
    const second = at('Player', 10, 400)
    const below = at('Player', 10, 820)
    const nodes = [first, at('Team', 10, 200), second, below]
    expect(findText(nodes, 'Player', SCREEN, CLEAR)).equals(first)
    expect(findText(nodes, 'Player', SCREEN, CLEAR, true)).equals(second)
    expect(findText(nodes, 'BAA', SCREEN, CLEAR)).equals(undefined)
    expect(findText(nodes, 'BAA', SCREEN, CLEAR, true)).equals(undefined)
    // A cloud iPhone gives the name cell as its Open button alone.
    const cell = at('Open Casey M', 10, 300, 104, 45, 'Button')
    expect(findText([cell], 'Casey M', SCREEN, CLEAR)).equals(cell)
    expect(reads(cell, 'Casey')).equals(false)
    expect(showsFigure({ text: 'Casey M, IP, 0.0' }, '0.0')).equals(true)
    expect(showsFigure({ text: '0.0' }, '0.0')).equals(true)
    expect(showsFigure({ text: 'Casey M, IP, 10.0' }, '0.0')).equals(false)
    expect(showsFigure({}, '0.0')).equals(false)
  })

  it("reads the figures level with a row, each cell's last part", function () {
    const row = at('Totals', 10, 300)
    expect(middleOf(row.bounds!)).equals(310)
    const all = [
      row,
      at('Hits, 2', 100, 304),
      at('.333', 160, 296),
      at('9', 220, 330),
      { text: 'no bounds' },
      { bounds: { x: 0, y: 300, width: 5, height: 20 } }
    ]
    expect(rowFigures(all, row)).deep.equals(['Totals', '2', '.333'])
    expect(rowFigures(all, { text: 'Totals' })).deep.equals([])
  })

  it("names the tables whose Totals are on the page by each one's figure", function () {
    const tables = new Map([
      ['.333', 'pines-batting'],
      ['3.0', 'pines-pitching'],
      ['.200', 'hawks-batting']
    ])
    const all = [
      at('Totals', 10, 150),
      at('.200', 100, 150),
      at('Totals', 10, 300),
      at('.333', 100, 300),
      at('Totals', 10, 500),
      at('3.0', 100, 500),
      at('.333', 200, 500),
      at('Totals', 10, 700),
      at('.200', 100, 700),
      { text: 'Totals' }
    ]
    expect(totalsShown(all, tables, 200, 690)).deep.equals([
      'pines-batting',
      'pines-pitching'
    ])
    expect(totalsShown(all, tables, 100, 900)).deep.equals([
      'hawks-batting',
      'pines-batting',
      'pines-pitching'
    ])
  })

  it('knows rows top to bottom, and fails a missing or misplaced one', function () {
    const a = at('Hawks · Spring 2026', 10, 100)
    const b = at('Ravens', 10, 140)
    const c = at('Hawks · Fall 2025', 10, 180)
    expect(topToBottom([a, b, c])).equals(true)
    expect(topToBottom([a, c, b])).equals(false)
    expect(topToBottom([a, undefined, c])).equals(false)
    expect(topToBottom([{ text: 'x' }])).equals(false)
    expect(topToBottom([])).equals(true)
  })

  it('holds a name at the left of the screen', function () {
    expect(heldLeft(at('Ravens', 10, 100), SCREEN)).equals(true)
    expect(heldLeft(at('Ravens', 200, 100), SCREEN)).equals(false)
    expect(heldLeft(at('Ravens', 200, 100), SCREEN, 0.6)).equals(true)
    expect(heldLeft(undefined, SCREEN)).equals(false)
  })

  it('puts the team names under the head row, give or take two', function () {
    const head = at('E', 300, 100, 20, 20)
    expect(underHead(at('Harbor Hawks', 10, 120), head)).equals(true)
    expect(underHead(at('Harbor Hawks', 10, 118), head)).equals(true)
    expect(underHead(at('Harbor Hawks', 10, 100), head)).equals(false)
    expect(underHead(undefined, undefined)).equals(true)
  })

  it('swipes along a row and down or up the page', function () {
    expect(alongRow(SCREEN, 300.4)).deep.equals({
      startX: 312,
      startY: 300,
      endX: 156,
      endY: 300,
      duration: 400
    })
    expect(alongRow(SCREEN, 300, 0.9, 0.1, 800)).deep.equals({
      startX: 351,
      startY: 300,
      endX: 39,
      endY: 300,
      duration: 800
    })
    expect(downPage(SCREEN, true, 0.1)).deep.equals({
      startX: 39,
      startY: 604,
      endX: 39,
      endY: 220,
      duration: 450
    })
    expect(downPage(SCREEN, false, 0.5, 250, 250, 900)).deep.equals({
      startX: 195,
      startY: 250,
      endX: 195,
      endY: 594,
      duration: 900
    })
  })

  it("keeps the reader's page clear of the bars, swiping near the left", function () {
    expect(READER_LAYOUT.clear(true)).deep.equals(CLEAR)
    expect(READER_LAYOUT.clear(false)).deep.equals(CLEAR)
    expect(READER_LAYOUT.scrollX(SCREEN)).equals(0.1)
  })

  it("taps a node's centre, and refuses one with no bounds", function () {
    expect(centreOf(at('Filter', 10, 100, 61, 21))).equals('41,111')
    expect(() => centreOf({ text: 'Filter' })).to.throw('Filter has no bounds')
    expect(() => centreOf({})).to.throw('node has no bounds')
  })
})
