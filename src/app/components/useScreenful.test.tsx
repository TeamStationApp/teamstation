import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { mount, settle, unmount } from '../../test/gameFormDom'
import { useScreenful } from './useScreenful'

const rows = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, index) => `row ${from + index}`)
const itself = (row: string): string => row

let give: (items: string[]) => void
let gone: (key: string) => void

function List({ first }: { first: string[] }): React.ReactElement {
  const [items, setItems] = useState(first)
  give = setItems
  const list = useScreenful(items, itself)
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
    expect(drawn()).deep.equals(rows(0, 8))
    expect(growing()).equals(8)
    await settle(400)
    expect(drawn()).deep.equals(rows(0, 30))
    // The rest stand below, off the screen.
    expect(growing()).equals(0)
  })

  it('takes rows below the screen away at once, and those on it as they leave', async () => {
    await mount(<List first={rows(0, 30)} />)
    await act(async () => {
      give(['row 20'])
    })
    expect(drawn()).deep.equals(['row 20'])
    expect(drawn(false)).deep.equals(rows(0, 8))
    await act(async () => {
      for (const key of rows(0, 8)) gone(key)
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
})
