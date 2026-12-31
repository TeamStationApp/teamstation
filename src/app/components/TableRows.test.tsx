import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, View } from 'react-native'

import { TableRows } from './TableRows'

/** What React holds for a node drawn, and for each thing around it. */
interface Fiber {
  type: unknown
  memoizedProps: { collapsable?: boolean } | null
  return: Fiber | null
}

describe('TableRows', function () {
  let root: Root | undefined
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })

  it('keeps the view around its rows on the phones, for their exits to be skipped by', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <TableRows order="a,b">
          {() => <Text testID="rows">Rows</Text>}
        </TableRows>
      )
    })
    const rows = document.querySelector('[data-testid="rows"]')!
    const key = Object.keys(rows).find(name => name.startsWith('__reactFiber$'))
    let fiber = (rows as unknown as Record<string, Fiber | null>)[key!]
    while (fiber != null && fiber.type !== View) fiber = fiber.return
    expect(fiber?.memoizedProps?.collapsable).equals(false)
  })
})
