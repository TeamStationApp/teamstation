import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { MOST_EASED } from './Expanding'
import { EASED_ROWS, KeptRows } from './KeptRows'
import { STALL_MS } from './stateMotion'

let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

async function draw(keys: readonly string[]): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <KeptRows gap={12} testID="rows">
          {keys.map(key => (
            <Text key={key} testID="row">
              {key}
            </Text>
          ))}
        </KeptRows>
      </ThemeProvider>
    )
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}
/** Lets what is leaving finish. */
async function finish(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, STALL_MS + 400))
  })
}
const all = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="row"]')
]
/** The rows drawn, those leaving in brackets. */
const drawn = (): string[] =>
  all().map(row =>
    row.closest('[aria-hidden="true"]') == null
      ? row.textContent!
      : `(${row.textContent})`
  )
const rowOf = (key: string): HTMLElement =>
  all().find(row => row.textContent === key)!

describe('rows drawn straight into a page', function () {
  this.timeout(10000)

  it('keeps a row that leaves in its place while it closes, and the rows that stay mounted', async function () {
    await draw(['a', 'b', 'c'])
    const [a, , c] = all()
    await draw(['a', 'c'])
    expect(drawn()).deep.equals(['a', '(b)', 'c'])
    expect([rowOf('a'), rowOf('c')]).deep.equals([a, c])
    expect(
      getComputedStyle(rowOf('b').closest('[aria-hidden="true"]')!)
        .pointerEvents
    ).equals('none')
    await finish()
    expect(drawn()).deep.equals(['a', 'c'])
    await draw(['a', 'b', 'c'])
    expect(drawn()).deep.equals(['a', 'b', 'c'])
    expect(rowOf('a') === a && rowOf('c') === c).equals(true)
  })

  it('closes from its last rows to nothing, and opens again', async function () {
    await draw([])
    expect(drawn()).deep.equals([])
    await draw(['a', 'b'])
    expect(drawn()).deep.equals(['a', 'b'])
    await draw([])
    expect(drawn()).deep.equals(['(a)', '(b)'])
    await finish()
    expect(drawn()).deep.equals([])
  })

  it('fades the whole list out and in when the rows that stay change their order, each the same mounted row', async function () {
    await draw(['a', 'b', 'c'])
    const were = ['a', 'b', 'c'].map(rowOf)
    await draw(['c', 'a', 'b'])
    expect(drawn()).deep.equals(['(a)', '(b)', '(c)'])
    await finish()
    expect(drawn()).deep.equals(['c', 'a', 'b'])
    expect(['a', 'b', 'c'].map(rowOf)).deep.equals(were)
  })

  it('swaps the whole list unseen when more change at once than ease, and builds only the new rows', async function () {
    const many = Array.from({ length: MOST_EASED + 1 }, (_, at) => `p${at}`)
    await draw(['a', ...many])
    const a = rowOf('a')
    await draw(['a', 'z'])
    expect(drawn()).deep.equals(['a', ...many].map(key => `(${key})`))
    // Swapped, it is at rest: none that left is kept closing.
    await finish()
    expect(drawn()).deep.equals(['a', 'z'])
    expect(rowOf('a')).equals(a)
  })

  it('takes the last of the answers that come while it fades out', async function () {
    await draw(['a', 'b', 'c'])
    await draw(['c', 'a', 'b'])
    await draw(['c', 'a', 'b', 'd'])
    await finish()
    expect(drawn()).deep.equals(['c', 'a', 'b', 'd'])
  })

  it('works out nothing again with the same rows', async function () {
    const rows = [<Text key="a">a</Text>, <Text key="b">b</Text>]
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const type = async (letter: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <Text>{letter}</Text>
            <KeptRows>{rows}</KeptRows>
          </ThemeProvider>
        )
      })
    }
    await type('x')
    const real = Object.getOwnPropertyDescriptor(React.Children, 'toArray')!
    let read = 0
    Object.defineProperty(React.Children, 'toArray', {
      ...real,
      value: (children: React.ReactNode) => {
        read++
        return real.value(children)
      }
    })
    try {
      await type('xy')
      expect(document.body.textContent).equals('xyab')
      expect(read).equals(0)
    } finally {
      Object.defineProperty(React.Children, 'toArray', real)
    }
  })

  it('draws the rows past the first ones with nothing around them, which come and go at once', async function () {
    const many = Array.from({ length: EASED_ROWS + 2 }, (_, at) => `p${at}`)
    await draw(many)
    const wraps = (key: string): number => {
      let count = 0
      const top = document.querySelector('[data-testid="rows"]')
      for (let at = rowOf(key); at !== top; at = at.parentElement!) count++
      return count
    }
    expect(wraps(`p${EASED_ROWS}`)).below(wraps('p0'))
    await draw(many.slice(0, -1))
    expect(drawn()).deep.equals(many.slice(0, -1))
  })
})
