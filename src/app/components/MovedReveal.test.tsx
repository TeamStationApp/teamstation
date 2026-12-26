/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { MovedReveal } from './MovedReveal'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
let root: Root | undefined
let host: HTMLDivElement

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
  Object.defineProperty(Platform, 'OS', os)
  Reflect.deleteProperty(window.HTMLElement.prototype, 'getBoundingClientRect')
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
})

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

async function render(view: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{view}</ThemeProvider>)
  })
}

/** A row 120 px lower while `above` names something over it. */
async function draw(above: string, shown = true): Promise<void> {
  await render(
    <>
      {above !== '' && <Text testID="above">{above}</Text>}
      <MovedReveal arrangement={above} shown={shown} testID="row">
        <Text>Live</Text>
      </MovedReveal>
    </>
  )
}

/** Answers Reduce Motion as asked, and lays the row out below what is above. */
async function start(reduced: boolean, shown = true): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new window.DOMRect(0, find('above') == null ? 20 : 140, 9, 9)
  })
  await draw('stats', shown)
  await wait(0)
}

const find = (testID: string): HTMLElement | null =>
  host.querySelector<HTMLElement>(`[data-testid="${testID}"]`)
/** What holds the row, on the web. */
const mover = (): HTMLElement => find('row')!.parentElement!

describe('MovedReveal', () => {
  it('on the web with Reduce Motion on, is seen part faded where it was before it is drawn where it goes', async () => {
    await start(true)
    await draw('')
    expect(mover().style.transform).includes('translateY(120px)')
    const drawn: Array<{ opacity: number; moved: boolean }> = []
    const watch = new MutationObserver(() => {
      const { opacity, transform } = mover().style
      drawn.push({
        opacity: Number(opacity),
        moved: !transform.includes('120px')
      })
    })
    watch.observe(mover(), { attributeFilter: ['style'] })
    await wait(400)
    watch.disconnect()
    expect(
      drawn.some(({ opacity, moved }) => !moved && opacity > 0 && opacity < 1)
    ).equals(true)
    expect(drawn.find(({ moved }) => moved)?.opacity).lessThan(0.5)
    expect(mover().style.transform).not.includes('120px')
    expect(Number(mover().style.opacity)).equals(1)
  })

  it('on the web, comes where it goes when what is above it changes in the same render', async () => {
    await start(true, false)
    expect(find('row')).equals(null)
    await draw('', true)
    expect(mover().style.transform).not.includes('px')
    // The next change above it moves it, as any that stands there.
    await wait(200)
    await draw('stats')
    expect(mover().style.transform).includes('translateY(-120px)')
  })

  it('moving, goes along with the layout', async () => {
    await start(false)
    await draw('')
    expect(mover().style.transform).equals('')
    expect(mover().style.opacity).equals('')
  })

  it('on a phone with Reduce Motion on comes, moves and goes in the render that says so, wholly seen', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    await start(true, false)
    await wait(100)
    const still = (): void => {
      for (const view of [mover(), find('row')!]) {
        expect(view.style.transform).equals('')
        expect(view.style.opacity).oneOf(['', '1'])
      }
    }
    await draw('stats', true)
    still()
    await draw('')
    still()
    await draw('', false)
    expect(find('row')).equals(null)
  })
})
