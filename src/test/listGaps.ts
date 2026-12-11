import { expect } from 'chai'

import { tsBallpark } from '../app/theme/tsBallpark'

/**
 * That a list's `rows` are spaced by its gaps (`list-gap`, `rem` tall), one
 * between each pair and none after the last, and that no row pads below
 * itself: the page then ends at its last card.
 */
export function expectSpacedRows(rows: Element[], rem: number): void {
  const gaps = [
    ...document.querySelectorAll<HTMLElement>('[data-testid="list-gap"]')
  ]
  expect(rows.length, 'rows').to.be.greaterThan(1)
  expect(gaps.length, 'one gap between each pair of rows').equals(
    rows.length - 1
  )
  for (const gap of gaps)
    expect(getComputedStyle(gap).height).equals(`${tsBallpark.rem(rem)}px`)
  for (const row of rows)
    expect(getComputedStyle(row).paddingBottom, 'a row padded below').equals(
      '0px'
    )
}
