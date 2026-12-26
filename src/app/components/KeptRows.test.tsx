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
    // No Tab reaches it either, nor what it holds.
    expect(all().map(row => row.closest('[inert]') != null)).deep.equals([
      false,
      true,
      false
    ])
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
    expect(all().every(row => row.closest('[inert]') != null)).equals(true)
    await finish()
    expect(drawn()).deep.equals([])
  })

  it('closes a row where it was and opens it where it goes, and leaves the others mounted and in sight', async function () {
    await draw(['a', 'b', 'c', 'd'])
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(rowOf)
    await draw(['d', 'a', 'b', 'c'])
    expect(drawn()).deep.equals(['d', 'a', 'b', 'c', '(d)'])
    await finish()
    expect(drawn()).deep.equals(['d', 'a', 'b', 'c'])
    expect(['a', 'b', 'c'].map(rowOf)).deep.equals([a, b, c])
    expect(rowOf('d')).not.equals(d)
  })

  it('moves the fewest rows that explain the new order', async function () {
    await draw(['a', 'b', 'c', 'd', 'e'])
    const were = all()
    await draw(['b', 'x', 'a', 'd', 'c', 'e'])
    await finish()
    expect(drawn()).deep.equals(['b', 'x', 'a', 'd', 'c', 'e'])
    expect(were.filter(row => all().includes(row)).length).equals(3)
  })

  it('moves a row again, and back, before the last move is over', async function () {
    await draw(['a', 'b', 'c'])
    for (const keys of ['bac', 'abc', 'bac', 'bca']) await draw(keys.split(''))
    expect(drawn().filter(row => !row.startsWith('('))).deep.equals([
      'b',
      'c',
      'a'
    ])
    await finish()
    expect(drawn()).deep.equals(['b', 'c', 'a'])
  })

  it('cross-fades the whole list when more change at once than ease, the old in sight until it has faded', async function () {
    const many = Array.from({ length: MOST_EASED + 1 }, (_, at) => `p${at}`)
    await draw(['a', ...many])
    await draw(['a', 'y', 'z'])
    expect(drawn().filter(row => !row.startsWith('('))).deep.equals([
      'a',
      'y',
      'z'
    ])
    expect(drawn().filter(row => row.startsWith('('))).deep.equals(
      ['a', ...many].map(key => `(${key})`)
    )
    await finish()
    expect(drawn()).deep.equals(['a', 'y', 'z'])
  })

  it('leaves the rows that stay mounted when many leave, or come, and as many stay', async function () {
    const many = Array.from({ length: 4 * MOST_EASED }, (_, at) => `p${at}`)
    const few = many.filter((_, at) => at % 2 === 0)
    await draw(many)
    const were = few.map(rowOf)
    await draw(few)
    expect(few.map(rowOf)).deep.equals(were)
    await finish()
    expect(drawn()).deep.equals(few)
    await draw(many)
    await finish()
    expect(drawn()).deep.equals(many)
    expect(few.map(rowOf)).deep.equals(were)
  })

  it('does not mount a row again that those leaving push past the last that eases', async function () {
    const many = Array.from({ length: EASED_ROWS }, (_, at) => `p${at}`)
    await draw(many)
    const stays = many.slice(5)
    const were = stays.map(rowOf)
    const next = ['a', 'b', 'c', 'd', 'e', ...stays]
    await draw(next)
    expect(stays.map(rowOf)).deep.equals(were)
    await finish()
    expect(drawn()).deep.equals(next)
    expect(stays.map(rowOf)).deep.equals(were)
  })

  it('takes the next large change into the list that still fades in, and not into a fade of its own', async function () {
    const many = (name: string): string[] =>
      Array.from({ length: MOST_EASED + 1 }, (_, at) => `${name}${at}`)
    await draw(['a'])
    await draw([...many('b'), 'kept'])
    const kept = rowOf('kept')
    await draw([...many('c'), 'kept'])
    expect(rowOf('kept')).equals(kept)
    await finish()
    expect(drawn()).deep.equals([...many('c'), 'kept'])
    // Once it stands, the next one fades over it again.
    await draw([...many('d'), 'kept'])
    expect(all().filter(row => row.textContent === 'kept').length).equals(2)
    await finish()
    expect(drawn()).deep.equals([...many('d'), 'kept'])
  })

  it('cross-fades a list turned round, whose rows would each move', async function () {
    const many = Array.from({ length: MOST_EASED }, (_, at) => `p${at}`)
    await draw(many)
    const were = all()
    await draw([...many].reverse())
    await finish()
    expect(drawn()).deep.equals([...many].reverse())
    expect(all().some(row => were.includes(row))).equals(false)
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
