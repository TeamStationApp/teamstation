import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { MOST_EASED } from './Expanding'
import { KeptRows } from './KeptRows'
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

  it('cross-fades the whole list when the rows that stay change their order', async function () {
    await draw(['a', 'b', 'c'])
    await draw(['c', 'a', 'b'])
    expect(drawn().filter(row => !row.startsWith('('))).deep.equals([
      'c',
      'a',
      'b'
    ])
    expect(drawn().filter(row => row.startsWith('('))).deep.equals([
      '(a)',
      '(b)',
      '(c)'
    ])
    await finish()
    expect(drawn()).deep.equals(['c', 'a', 'b'])
  })

  it('cross-fades the whole list when more change at once than ease', async function () {
    const many = Array.from({ length: MOST_EASED + 1 }, (_, at) => `p${at}`)
    await draw(['a', ...many])
    await draw(['a'])
    expect(drawn().filter(row => !row.startsWith('('))).deep.equals(['a'])
    expect(drawn()).includes('(a)')
    await finish()
    expect(drawn()).deep.equals(['a'])
  })
})
