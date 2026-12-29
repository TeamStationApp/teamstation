import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import Animated from 'react-native-reanimated'

import { onSteadyClock } from '../../test/steadyClock'
import { type HeldPage, useHeldPage } from './useHeldPage'

let root: Root | undefined
let page: HeldPage

function Page({ id }: { id: string }): React.ReactElement {
  page = useHeldPage(id)
  return <Animated.View testID="held" style={page.held.style} />
}

const delay = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
async function show(id: string): Promise<void> {
  await act(async () => {
    root!.render(<Page id={id} />)
  })
  await delay(20)
}
const layout = (height: number): any => ({
  nativeEvent: { layout: { x: 0, y: 0, width: 361, height } }
})
const scrollTo = (y: number): void => {
  page.handleScroll({ nativeEvent: { contentOffset: { x: 0, y } } })
}
/** A page of 200 points and its list, in a window of 800. */
function size(list: number): void {
  page.handleLayout(layout(800))
  page.held.onLayout(layout(list))
  page.handleContentSizeChange(393, 200 + list)
}
/** The least height it is held at: 0 while it is not. */
const least = (): number => {
  const node = document.querySelector('[data-testid="held"]')!
  const height = Number.parseFloat(getComputedStyle(node).minHeight)
  return Number.isNaN(height) ? 0 : height
}

/** Every height it is held at from now until it is let go. */
async function heights(): Promise<number[]> {
  const seen: number[] = []
  for (let look = 0; look < 300; look++) {
    const now = least()
    if (now !== seen.at(-1)) seen.push(now)
    if (now === 0) return seen
    await delay(5)
  }
  throw new Error(`Never let go: ${seen.join(', ')}`)
}

describe('a page held while its list is swapped', function () {
  onSteadyClock()
  beforeEach(async function () {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await show('pending')
  })
  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })

  it('holds the old height until the new list has laid out, whatever stands in for it', async function () {
    size(3000)
    page.laidOut('pending', 3000)
    expect(least()).equals(0)
    await show('history')
    expect(least()).equals(3000)
    page.laidOut(undefined, 20)
    await delay(200)
    expect(least()).equals(3000)
    page.laidOut('history', 2000)
    expect(await heights()).deep.equals([3000, 0])
  })

  it('eases only what moves the page, when the new list is too short for its place', async function () {
    size(3000)
    scrollTo(60)
    await show('sent')
    page.laidOut('sent', 40)
    const [first, second, ...rest] = await heights()
    // 660 of list keep a page of 200 at 60 in a window of 800.
    expect(first).equals(3000)
    expect(second).within(600, 660)
    const eased = [second, ...rest]
    expect(eased.at(-1)).equals(0)
    const falling = eased.slice(0, -1)
    expect(falling).deep.equals([...falling].sort((a, b) => b - a))
    // At 600 the page is at its top: the rest is let go of unseen.
    expect(falling.at(-1)).within(600, 603)
    expect(falling.length, falling.join(', ')).above(4)
    const steps = falling
      .slice(1)
      .map((height, index) => falling[index] - height)
    expect(Math.max(...steps), falling.join(', ')).most(30)
  })

  it('waits for what opens above the list, and stops where the page is at its top', async function () {
    size(3000)
    scrollTo(60)
    await show('sent')
    page.laidOut('sent', 0)
    for (const error of [40, 80, 120]) {
      await delay(60)
      page.handleContentSizeChange(393, 3200 + error)
      expect(least(), `with ${error} of the error open`).equals(3000)
    }
    const [first, second, ...rest] = await heights()
    expect(first).equals(3000)
    expect(second).within(480, 540)
    expect(rest.at(-2)).within(480, 483)
  })

  it('lets go at once where a short list still fills the window', async function () {
    size(500)
    await show('sent')
    page.laidOut('sent', 500)
    expect(await heights()).deep.equals([500, 0])
  })

  it('waits for a list that is still measuring its rows', async function () {
    size(3000)
    await show('history')
    page.laidOut('history', 340)
    await delay(50)
    page.laidOut('history', 2500)
    expect(await heights()).deep.equals([3000, 0])
  })

  it('lets go when it is changed back before the old list has gone', async function () {
    size(3000)
    page.laidOut('pending', 3000)
    await show('history')
    expect(least()).equals(3000)
    await show('pending')
    expect(await heights()).deep.equals([3000, 0])
  })

  it('leaves a list that changes by itself alone', async function () {
    size(3000)
    page.laidOut('pending', 2600)
    await delay(200)
    expect(least()).equals(0)
  })
})
