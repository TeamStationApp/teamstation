import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { fiberPath } from '../../test/assessmentUiHarness'
import { mount, redraw, settle, unmount } from '../../test/gameFormDom'
import { Expanding } from './Expanding'
import { MotionListCard } from './MotionListCard'
import { REDUCED_MS, STALL_MS } from './stateMotion'

const names = (count: number): string[] =>
  Array.from({ length: count }, (_, n) => 'Pick ' + (count - n))

/** Where the page stands, moved by `to`. */
let past = 0
let scroll = (): void => undefined
const place = {
  past: () => past,
  watch: (scrolled: () => void) => {
    scroll = scrolled
    return () => undefined
  }
}
const to = async (offset: number): Promise<void> => {
  past = offset
  await act(async () => {
    scroll()
  })
}

const list = (rows: string[], near = true): React.ReactElement => (
  <MotionListCard
    testID="card"
    rests
    near={near ? { place, rowHeight: 50 } : undefined}
  >
    {rows.map(row => (
      <Text key={row} testID="row">
        {row}
      </Text>
    ))}
  </MotionListCard>
)
const card = (): Element => document.querySelector('[data-testid="card"]')!
const drawn = (): string[] =>
  [...document.querySelectorAll('[data-testid="row"]')].map(
    row => row.textContent ?? ''
  )
/** Whether the row that reads `words` is in an `Expanding`, and which way. */
const easing = (words: string): boolean | undefined => {
  const row = [...document.querySelectorAll('[data-testid="row"]')].find(
    one => one.textContent === words
  )
  if (row == null) throw Error('Missing ' + words)
  const path = fiberPath(row)
  const outer = path.findLastIndex(
    fiber => fiber.memoizedProps?.testID === 'card'
  )
  const inner = path
    .slice(outer)
    .find(fiber => (fiber as { type?: unknown }).type === Expanding)
  return inner?.memoizedProps?.open as boolean | undefined
}
/** The height of each blank view in the card, in order. */
const blanks = (): number[] =>
  [...card().querySelectorAll<HTMLElement>('div')]
    .filter(node => node.childElementCount === 0 && node.style.height !== '')
    .map(node => Number.parseFloat(node.style.height))
/** Tells the row that reads `words` how high it was laid out. */
const layOut = async (words: string, height: number): Promise<void> => {
  const row = [...document.querySelectorAll('[data-testid="row"]')].find(
    one => one.textContent === words
  )
  const holder = row?.parentElement as
    (HTMLElement & { __reactLayoutHandler?: (event: unknown) => void }) | null
  await act(async () => {
    holder?.__reactLayoutHandler?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }
    })
  })
}

describe('a card of resting rows that draws those near the screen', () => {
  afterEach(async () => {
    await unmount()
    past = 0
  })

  it('leaves one blank view for each run of the others, as high as they are', async () => {
    await mount(list(names(300)))
    const top = drawn()
    expect(top[0]).eq('Pick 300')
    expect(top.length).greaterThan(9).lessThan(80)
    expect(blanks()).deep.eq([(300 - top.length) * 50])
    await to(7000)
    const middle = drawn()
    expect(middle).not.include('Pick 300')
    expect(middle).include('Pick ' + (300 - 7000 / 50))
    expect(middle.length).lessThan(100)
    expect(blanks()).length(2)
    expect(blanks()[0] + blanks()[1] + middle.length * 50).eq(300 * 50)
    await to(9_000_000)
    expect(drawn().at(-1)).eq('Pick 1')
  })

  it('takes a measured row for the others, at the next scroll', async () => {
    await mount(list(names(300)))
    const shown = drawn().length
    await layOut('Pick 300', 60)
    expect(blanks()).deep.eq([(300 - shown) * 50])
    await to(1)
    expect(blanks()).deep.eq([(300 - drawn().length) * 60])
  })

  it('keeps each divider in its row, the rows plain at rest and the first poised', async () => {
    const plain = async (near: boolean): Promise<string> => {
      await mount(list(names(3), near))
      expect(easing('Pick 3')).eq(true)
      expect(easing('Pick 2')).eq(undefined)
      expect(easing('Pick 1')).eq(undefined)
      const dividers = [...card().querySelectorAll('div')].filter(
        node => node.childElementCount === 0 && node.textContent === ''
      )
      expect(dividers).length(2)
      const words = card().textContent ?? ''
      await unmount()
      return words
    }
    expect(await plain(true)).eq(await plain(false))
  })

  it('grows a new first row in and collapses an undone one at once', async () => {
    await mount(list(names(3)))
    await redraw(list(names(4)))
    expect(easing('Pick 4')).eq(true)
    await settle(REDUCED_MS + STALL_MS + 100)
    expect(easing('Pick 4')).eq(true)
    expect(easing('Pick 3')).eq(undefined)
    await redraw(list(names(3)))
    expect(drawn()).include('Pick 4')
    expect(easing('Pick 4')).eq(false)
    await settle(REDUCED_MS + STALL_MS + 100)
    expect(drawn()).deep.eq(names(3))
  })

  it('eases one that comes or goes far from the screen blank, at its height', async () => {
    await mount(list(names(300)))
    await to(9_000_000)
    const below = drawn()
    await redraw(list(names(301)))
    // Its own 50 px beside the run of the others.
    expect(drawn()).not.include('Pick 301')
    expect(blanks()[0]).eq(50)
    expect(drawn().at(-1)).eq(below.at(-1))
    await redraw(list(names(300)))
    await settle(REDUCED_MS + STALL_MS + 100)
    expect(blanks()).length(1)
  })
})
