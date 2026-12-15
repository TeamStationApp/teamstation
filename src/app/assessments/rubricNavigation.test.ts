import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  nextRubricCell,
  rubricCells,
  type RubricField
} from './rubricNavigation'

const cells = rubricCells([
  { letter: 'A', type: 'integer' },
  { letter: 'B', type: 'formula' },
  { letter: 'C', type: 'text' },
  { letter: 'D', type: 'decimal' }
])
const walk = (from: string, move: 'next' | 'previous' | 'down'): string => {
  const [letter, name] = from.split(' ')
  const field: RubricField = cells.flat().find(c => c.field === name)!.field
  const to = nextRubricCell(cells, { letter, field }, move)
  return to == null ? 'none' : to.letter + ' ' + to.field
}

describe('the rating grid’s keyboard order', () => {
  it('lists each row’s editable cells: bounds for numbers, a formula, or neither for text', () => {
    expect(cells.map(row => row.map(c => c.field))).deep.eq([
      ['name', 'description', 'type', 'minimum', 'maximum'],
      ['name', 'description', 'type', 'formula'],
      ['name', 'description', 'type'],
      ['name', 'description', 'type', 'minimum', 'maximum']
    ])
  })

  it('moves right across a row, then to the next row’s first cell, and back', () => {
    const forward = ['A name']
    for (let i = 0; i < 16; i++) forward.push(walk(forward.at(-1)!, 'next'))
    expect(forward).deep.eq([
      'A name',
      'A description',
      'A type',
      'A minimum',
      'A maximum',
      'B name',
      'B description',
      'B type',
      'B formula',
      'C name',
      'C description',
      'C type',
      'D name',
      'D description',
      'D type',
      'D minimum',
      'D maximum'
    ])
    const back = ['D maximum']
    for (let i = 0; i < 16; i++) back.push(walk(back.at(-1)!, 'previous'))
    expect(back).deep.eq([...forward].reverse())
  })

  it('answers none past the last cell and before the first, so focus can leave the grid', () => {
    expect(walk('D maximum', 'next')).eq('none')
    expect(walk('A name', 'previous')).eq('none')
  })

  it('moves down to the same field in the nearest row that has it', () => {
    expect(walk('A name', 'down')).eq('B name')
    expect(walk('A minimum', 'down')).eq('D minimum')
    expect(walk('B formula', 'down')).eq('none')
    expect(walk('D type', 'down')).eq('none')
  })

  it('has no cells in a read-only grid, and answers none from anywhere', () => {
    const none = rubricCells([{ letter: 'A', type: 'integer' }], true)
    expect(none).deep.eq([])
    for (const move of ['next', 'previous', 'down'] as const)
      expect(nextRubricCell(none, { letter: 'A', field: 'name' }, move)).eq(
        null
      )
    expect(nextRubricCell(cells, { letter: 'A', field: 'formula' }, 'next')).eq(
      null
    )
  })
})
