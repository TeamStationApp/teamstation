import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Node } from './scorerSheets'
import { playerSheetTop } from './sheetHeader'

const node = (
  type: string,
  text: string,
  x: number,
  y: number,
  width: number,
  height: number
): Node => ({
  type,
  text,
  bounds: { x, y, width, height }
})

/** The roster editor, as Safari lists it behind the sheet. */
const ROSTER = [
  node('Button', 'Create Player', 24, 484, 345, 78),
  node('Button', 'Cancel', 16, 670, 145, 36),
  node('Button', 'Save Rosters', 232, 670, 146, 36)
]
const TITLE = node('StaticText', 'Create Player', 17, 195, 142, 29)
const CANCEL = node('Button', 'Cancel', 310, 187, 66, 45)
/** The form scrolled to its end, in Safari with its address bar on top. */
const FIRST_NAME = node('TextField', 'First Name', 17, 176, 174, 45)
const LAST_NAME = node('TextField', 'Last Name', 17, 254, 174, 45)

const middleOf = ({ bounds }: Node): number => bounds!.y + bounds!.height / 2

describe('playerSheetTop', () => {
  it('puts a field behind the header above it, and one in view below', () => {
    const top = playerSheetTop([
      ...ROSTER,
      TITLE,
      CANCEL,
      FIRST_NAME,
      LAST_NAME
    ])
    expect(top).equals(244)
    expect(middleOf(FIRST_NAME)).lessThan(top!)
    expect(middleOf(LAST_NAME)).greaterThan(top!)
  })

  it('reads the header of each title the form has', () => {
    for (const title of ['Edit Player', 'Add to Roster'])
      expect(
        playerSheetTop([...ROSTER, { ...TITLE, text: title }, CANCEL])
      ).equals(244)
  })

  it('finds no sheet in the roster editor alone', () => {
    expect(playerSheetTop(ROSTER)).equals(undefined)
  })

  it('passes over a sheet of another name and nodes with no place', () => {
    expect(
      playerSheetTop([
        ...ROSTER,
        { type: 'StaticText', text: 'Create Player' },
        { type: 'Button', text: 'Cancel' },
        { ...TITLE, text: 'Select number of players to create' },
        CANCEL
      ])
    ).equals(undefined)
  })
})
