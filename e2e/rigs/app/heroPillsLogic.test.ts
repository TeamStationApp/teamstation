import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type Box,
  discOf,
  type HeroRow,
  KIND_REM,
  overName,
  pillOfLabel,
  PLACE_REM,
  rowProblems
} from './heroPillsLogic'

const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height
})
/** Every box of a row, `times` as large, as an Android phone reads them. */
const scaled = (row: HeroRow, times: number): HeroRow =>
  JSON.parse(JSON.stringify(row), (_key, value: unknown) =>
    typeof value === 'number' ? value * times : value
  ) as HeroRow

const PLACE = { words: '1st Place', box: box(200, 20, 80, 24) }
const KIND = { words: 'Team', box: box(288, 20, 40, 20) }
/** The disc is 336 to 368 across, 8 after the kind pill. */
const TARGET = box(320, 20, 48, 48)
const managed: HeroRow = {
  row: [PLACE, KIND],
  target: TARGET,
  inner: { top: 20, right: 368 }
}
const LONE = { words: 'Team', box: box(328, 20, 40, 20) }
const visitor: HeroRow = {
  row: [LONE],
  under: [
    { words: '1st Place', box: box(288, 44, 80, 24) },
    { words: 'Following', box: box(278, 72, 90, 28) }
  ],
  inner: { top: 20, right: 368 }
}

describe('a hero card’s top row', function () {
  it('reads the disc from the gear’s target', function () {
    expect(discOf(TARGET)).deep.equals(box(336, 20, 32, 32))
  })

  it('reads a pill’s box from its label’s', function () {
    // A 16-point line in a pill of 20, and of 24.
    expect(pillOfLabel(box(299, 22, 18, 16), KIND_REM)).deep.equals(
      box(288, 20, 40, 20)
    )
    expect(pillOfLabel(box(213, 24, 54, 16), PLACE_REM)).deep.equals(
      box(200, 20, 80, 24)
    )
    expect(pillOfLabel(box(598, 44, 36, 32), KIND_REM, 2)).deep.equals(
      box(576, 40, 80, 40)
    )
  })

  it('passes a level, even row, with and without a gear', function () {
    expect(rowProblems(managed)).deep.equals([])
    expect(rowProblems(visitor)).deep.equals([])
    expect(rowProblems({ row: [LONE], inner: { right: 368 } })).deep.equals([])
    expect(rowProblems(scaled(managed, 2.625), { scale: 2.625 })).deep.equals(
      []
    )
  })

  it('names a pill off the disc’s top, or off the card’s with no gear', function () {
    const low = { words: 'Team', box: box(288, 26, 40, 20) }
    expect(rowProblems({ ...managed, row: [PLACE, low] })).deep.equals([
      "Team's top below the disc's is 6, not 0"
    ])
    expect(
      rowProblems({
        ...visitor,
        under: [],
        row: [{ words: 'Team', box: box(328, 38, 40, 20) }]
      })
    ).deep.equals(["Team's top below the row's is 18, not 0"])
  })

  it('names an uneven gap between the pills, and to the disc', function () {
    const wide = { words: '1st Place', box: box(194, 20, 80, 24) }
    expect(rowProblems({ ...managed, row: [wide, KIND] })).deep.equals([
      'the gap from 1st Place to Team is 14, not 8'
    ])
    const far = { words: 'Team', box: box(272, 20, 40, 20) }
    expect(rowProblems({ ...managed, row: [far] })).deep.equals([
      'the gap from Team to the disc is 24, not 8'
    ])
  })

  it('names a target too small to press, and a gear or a pill off the padding', function () {
    expect(
      rowProblems({
        row: [KIND],
        target: box(326, 20, 30, 30),
        inner: { right: 356 }
      })
    ).deep.equals(["the gear's target is 30 by 30, under 48"])
    expect(
      rowProblems({ ...managed, inner: { top: 20, right: 364 } })
    ).deep.equals(['the disc past the padding is 4, not 0'])
    expect(rowProblems({ row: [LONE], inner: { right: 360 } })).deep.equals([
      'Team past the padding is 8, not 0'
    ])
  })

  it('names pills over one another that do not end together, or are not in order', function () {
    expect(
      rowProblems({
        ...visitor,
        under: [
          { words: '1st Place', box: box(278, 44, 80, 24) },
          { words: 'Following', box: box(278, 60, 90, 28) }
        ]
      })
    ).deep.equals([
      "1st Place's right edge past Team's is -10, not 0",
      'Following is not under 1st Place'
    ])
  })

  it('has nothing to judge without a kind pill', function () {
    expect(rowProblems({ row: [], inner: { right: 368 } })).deep.equals([
      'no pill'
    ])
  })

  it('names what lies over a line of the name', function () {
    const lines = [box(80, 20, 100, 28), box(80, 48, 140, 28)]
    expect(overName(lines, [PLACE, KIND])).deep.equals([])
    expect(
      overName(lines, [{ words: 'Following', box: box(200, 60, 90, 28) }])
    ).deep.equals(['Following is over the name'])
    // Edges that touch are not one over the other.
    expect(
      overName(lines, [{ words: 'Team', box: box(179.5, 20, 40, 20) }])
    ).deep.equals([])
  })
})
