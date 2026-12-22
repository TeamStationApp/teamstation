import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  alongRow,
  centreOf,
  downPage,
  findText,
  flatten,
  heldLeft,
  middleOf,
  type Node,
  onScreen,
  READER_FOOT,
  READER_LAYOUT,
  readerFoot,
  reads,
  rowFigures,
  screenOf,
  showsFigure,
  topToBottom,
  totalsShown,
  underHead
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

  it("ends the reader's page at the floating tab bar in the app", function () {
    // The tab bar's top at 760 of 844, and the band's 2 % margin above it.
    const app = flatten({
      type: 'Application',
      bounds: { x: 0, y: 0, ...SCREEN },
      children: [
        { type: 'StatusBar', bounds: { x: 0, y: 0, width: 390, height: 47 } },
        at('Tab Bar', 20, 760, 350, 62),
        at('Open Mookie Betts', 10, 720, 120, 40)
      ]
    })
    const foot = Math.ceil(844 - (760 - 844 * 0.02))
    expect(readerFoot(app)).equals(foot)
    expect(READER_LAYOUT.clear(true, app)).deep.equals({
      top: 80,
      bottom: foot
    })
    // A row the fixed 40 counted, under the tab bar, is no longer on the page.
    const row = app.at(-1)!
    expect(onScreen(row, SCREEN, CLEAR)).equals(true)
    expect(onScreen(row, SCREEN, READER_LAYOUT.clear(true, app))).equals(false)
    expect(
      findText(app, 'Open Mookie Betts', SCREEN, READER_LAYOUT.clear(true, app))
    ).equals(undefined)
  })

  it('keeps 40 at the foot in Safari, whose tree has no tab bar', function () {
    const safari = flatten({
      type: 'Application',
      bounds: { x: 0, y: 0, ...SCREEN },
      children: [at('Open Mookie Betts', 10, 700, 120, 40)]
    })
    expect(readerFoot(safari)).equals(READER_FOOT)
    expect(READER_LAYOUT.clear(false, safari)).deep.equals(CLEAR)
    expect(readerFoot([])).equals(READER_FOOT)
  })

  it("taps a node's centre, and refuses one with no bounds", function () {
    expect(centreOf(at('Filter', 10, 100, 61, 21))).equals('41,111')
    expect(() => centreOf({ text: 'Filter' })).to.throw('Filter has no bounds')
    expect(() => centreOf({})).to.throw('node has no bounds')
  })
})
