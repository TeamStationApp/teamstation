import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { mount, unmount } from '../../test/gameFormDom'
import { ListRow, type ListRowProps } from './ListRow'

/** The row drawing `props`, and its badge. */
async function drawn(
  props: Partial<ListRowProps>
): Promise<{ row: Element; badge: Element | null }> {
  await mount(<ListRow title="Mookie Betts" {...props} />)
  const title = [...document.querySelectorAll('*')].find(
    node => node.childElementCount === 0 && node.textContent === 'Mookie Betts'
  )
  // The title's column sits straight in the row.
  const row = title?.parentElement?.parentElement
  if (row == null) throw new Error('no row')
  return {
    row,
    badge: row.querySelector('[data-testid="settings-pill-badge"]')
  }
}

describe('ListRow', function () {
  afterEach(unmount)

  for (const [kind, onPress] of [
    ['a row that opens something', () => undefined],
    ['a row that opens nothing', undefined]
  ] as const)
    it(`centres a badge in ${kind}`, async function () {
      const { row, badge } = await drawn({
        badgeLabel: 'League admin',
        onPress
      })
      expect(getComputedStyle(row).alignItems).equals('center')
      expect(badge?.textContent).equals('League admin')
      // The badge keeps to the top of whatever holds it, so it is held in a
      // box of its own, which the row centres.
      const box = badge!.parentElement!
      expect(box, 'the badge is not straight in the row').not.equals(row)
      expect(box.parentElement).equals(row)
      expect(box.childElementCount).equals(1)
      expect(['', 'auto']).includes(getComputedStyle(box).alignSelf)
    })

  it('holds no box for a badge it does not have', async function () {
    const { row, badge } = await drawn({})
    expect(badge).equals(null)
    expect(row.childElementCount).equals(1)
  })
})
