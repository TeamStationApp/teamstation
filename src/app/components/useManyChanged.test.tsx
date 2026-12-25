import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { redraw, unmount } from '../../test/gameFormDom'
import { MOST_EASED } from './Expanding'
import { useManyChanged } from './useManyChanged'

let counted = -1
function Counter({ words }: { words: ReadonlyMap<string, string> }): null {
  counted = useManyChanged(words)
  return null
}
const draw = async (words: ReadonlyMap<string, string>): Promise<number> => {
  await redraw(<Counter words={words} />)
  return counted
}
/** Rows `from` up to `to`, of which the first `changed` say `said`. */
const rows = (
  from: number,
  to: number,
  changed = 0,
  said = 'new'
): Map<string, string> =>
  new Map(
    Array.from({ length: to - from }, (_, at) => [
      `p${from + at}`,
      at < changed ? said : 'old'
    ])
  )

describe('the reads that change many rows', function () {
  afterEach(unmount)

  it('counts a read that changes more rows than may each fade, and no smaller one', async function () {
    expect(await draw(rows(0, 40))).equals(0)
    expect(await draw(rows(0, 40, MOST_EASED))).equals(0)
    expect(await draw(rows(0, 40))).equals(0)
    expect(await draw(rows(0, 40, MOST_EASED + 1))).equals(1)
    expect(await draw(rows(0, 40, 40, 'newer'))).equals(2)
  })

  it('counts nothing for the same words, held or read again', async function () {
    const words = rows(0, 40)
    await draw(words)
    expect(await draw(words)).equals(0)
    expect(await draw(rows(0, 40))).equals(0)
    // The rows in another order say what they said.
    expect(await draw(new Map([...words].reverse()))).equals(0)
  })

  it('counts nothing for rows that a scroll or a search brings in or takes away', async function () {
    await draw(rows(0, 40))
    expect(await draw(rows(20, 60))).equals(0)
    expect(await draw(rows(100, 140, 40))).equals(0)
    expect(await draw(new Map())).equals(0)
    expect(await draw(rows(0, 40, 40))).equals(0)
    // Of the rows that stay, as many as change count.
    expect(await draw(rows(20, 60, 20, 'newer'))).equals(1)
  })
})
