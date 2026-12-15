import type { RatingType } from '../../common/assessmentRubric'

export type RubricField =
  'name' | 'description' | 'type' | 'minimum' | 'maximum' | 'formula'
export interface RubricCell {
  letter: string
  field: RubricField
}
export type RubricMove = 'next' | 'previous' | 'down'

/**
 * The editable cells of each row, left to right: Name, Description, Type,
 * then Minimum and Maximum or Formula as the row has them. A read-only grid
 * has none.
 */
export function rubricCells(
  rows: ReadonlyArray<{ letter: string; type: RatingType }>,
  readOnly = false
): RubricCell[][] {
  if (readOnly) return []
  return rows.map(({ letter, type }) => {
    const fields: RubricField[] = ['name', 'description', 'type']
    if (type === 'integer' || type === 'decimal')
      fields.push('minimum', 'maximum')
    else if (type === 'formula') fields.push('formula')
    return fields.map(field => ({ letter, field }))
  })
}

/**
 * The cell a key moves to. Next and previous walk the grid row by row, a
 * row's last cell followed by the next row's first; down is the same field
 * in the nearest row below that has it. None past either end, so focus can
 * leave the grid.
 */
export function nextRubricCell(
  cells: ReadonlyArray<readonly RubricCell[]>,
  current: RubricCell,
  move: RubricMove
): RubricCell | null {
  const row = cells.findIndex(r => r[0]?.letter === current.letter)
  if (row < 0) return null
  if (move === 'down') {
    for (const below of cells.slice(row + 1)) {
      const same = below.find(c => c.field === current.field)
      if (same != null) return same
    }
    return null
  }
  const order = cells.flat()
  const at = order.findIndex(
    c => c.letter === current.letter && c.field === current.field
  )
  if (at < 0) return null
  return order[at + (move === 'next' ? 1 : -1)] ?? null
}
