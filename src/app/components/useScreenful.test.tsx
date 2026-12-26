import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useEffect, useState } from 'react'

import { mount, settle, unmount } from '../../test/gameFormDom'
import { SCREENFUL, useScreenful } from './useScreenful'

const rows = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, index) => `row ${from + index}`)
const itself = (row: string): string => row

let give: (items: string[]) => void
let gone: (key: string) => void
/** How many times the list's host has drawn. */
let draws = 0

function List({ first }: { first: string[] }): React.ReactElement {
  const [items, setItems] = useState(first)
  give = setItems
  const list = useScreenful(items, itself)
  useEffect(() => {
    draws += 1
  })
  gone = list.gone
  return (
    <>
      {list.entries.map(({ key, shown, fresh, near }) => (
        <p key={key} data-shown={shown} data-grows={fresh && near}>
          {key}
        </p>
      ))}
    </>
  )
}

const drawn = (shown = true): string[] =>
  [...document.querySelectorAll(`p[data-shown="${String(shown)}"]`)].map(
    node => node.textContent!
  )
const growing = (): number =>
  document.querySelectorAll('p[data-shown="true"][data-grows="true"]').length

describe('a list that changes a screenful at a time', () => {
  afterEach(unmount)

  it('draws its first items whole', async () => {
    await mount(<List first={rows(0, 30)} />)
    expect(drawn()).length(30)
    expect(growing()).equals(0)
  })

  it('grows a screenful of new rows, then stands the rest below them', async () => {
    await mount(<List first={[]} />)
    await act(async () => {
      give(rows(0, 30))
    })
    expect(drawn()).deep.equals(rows(0, SCREENFUL))
    expect(growing()).equals(SCREENFUL)
    await settle(400)
    expect(drawn()).deep.equals(rows(0, 30))
    // The rest stand below, off the screen.
    expect(growing()).equals(0)
  })

  it('grows a screenful in the place of rows that leave', async () => {
    await mount(<List first={rows(0, 4)} />)
    await act(async () => {
      give(rows(10, 40))
    })
    expect(drawn(false)).deep.equals(rows(0, 4))
    expect(drawn()).deep.equals(rows(10, 10 + SCREENFUL))
    expect(growing()).equals(SCREENFUL)
  })

  it('takes rows below the screen away at once, and those on it as they leave', async () => {
    await mount(<List first={rows(0, 30)} />)
    await act(async () => {
      give(['row 20'])
    })
    expect(drawn()).deep.equals(['row 20'])
    expect(drawn(false)).deep.equals(rows(0, SCREENFUL))
    await act(async () => {
      for (const key of rows(0, SCREENFUL)) gone(key)
    })
    expect(drawn(false)).deep.equals([])
  })

  it('keeps every row already drawn when the same list is read again', async () => {
    await mount(<List first={rows(0, 30)} />)
    await act(async () => {
      give(rows(0, 31))
    })
    expect(drawn()).deep.equals(rows(0, 30))
    await settle(400)
    expect(drawn()).length(31)
  })

  it('draws once for a list read again with no row held back, and again only for rows still to come', async () => {
    /** The draws `items` cost at once, and those the timer adds. */
    const costs = async (items: string[]): Promise<number[]> => {
      draws = 0
      await act(async () => {
        give(items)
      })
      const first = draws
      await settle(400)
      return [first, draws - first]
    }
    await mount(<List first={rows(0, 30)} />)
    await settle(400)
    // The same rows in a new array, every one drawn already.
    expect(await costs(rows(0, 30))).deep.equals([1, 0])
    // Row 30 is held back, then stands.
    expect((await costs(rows(0, 31)))[1]).equals(1)
    expect(drawn()).length(31)
    // A list no longer than a screenful.
    await unmount()
    await mount(<List first={rows(0, 5)} />)
    await settle(400)
    expect(await costs(rows(0, 6))).deep.equals([1, 0])
  })
})
