import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { FADE_IN_MS, FADE_OUT_MS } from '../components/presenceMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import { MultiCamBar } from './MultiCamBar.native'

let root: Root
let host: HTMLElement
let clock: FrameClock
let jumps: number

beforeEach(function () {
  clock = installFrameClock()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  jumps = 0
})

afterEach(async function () {
  await act(async () => {
    root.unmount()
  })
  host.remove()
  clock.restore()
})

async function draw(visible: boolean): Promise<void> {
  await act(async () => {
    root.render(
      <ThemeProvider>
        <MultiCamBar
          window={{ fromMs: 0, toMs: 100_000 }}
          atMs={25_000}
          angles={[]}
          visible={visible}
          frame={{ left: 30, width: 400, bottom: 90 }}
          onJumpToPresent={() => {
            jumps++
          }}
        />
      </ThemeProvider>
    )
  })
}

/** The bar's own box: the outermost view, which `frame` places. */
function bar(): HTMLElement {
  let node = host.querySelector<HTMLElement>(
    '[aria-label="Position in the game"]'
  )
  while (node != null && node.style.bottom !== '90px') node = node.parentElement
  if (node == null) throw new Error('No bar')
  return node
}

const opacity = (): number => Number(bar().style.opacity)

/** What is drawn after each frame of `ms`. */
async function fade(ms: number): Promise<number[]> {
  const seen: number[] = []
  for (let passed = 0; passed < ms; passed += 16) {
    await runFrames(clock, 16)
    seen.push(opacity())
  }
  return seen
}

async function press(): Promise<void> {
  await act(async () => {
    host.querySelector<HTMLElement>('[data-testid="jumpToPresent"]')!.click()
  })
}

describe("the phone's bar coming and going", function () {
  it('fades in from nothing and out again, never in one step', async function () {
    await draw(false)
    expect(opacity()).equals(0)

    await draw(true)
    expect(opacity()).lessThan(0.5)
    const coming = await fade(FADE_IN_MS + 48)
    expect(coming.filter(one => one > 0 && one < 1)).length.at.least(5)
    expect(coming).deep.equals([...coming].sort((a, b) => a - b))
    expect(coming.at(-1)).equals(1)

    await draw(false)
    expect(opacity()).greaterThan(0.5)
    const going = await fade(FADE_OUT_MS + 48)
    expect(going.filter(one => one > 0 && one < 1)).length.at.least(4)
    expect(going).deep.equals([...going].sort((a, b) => b - a))
    expect(going.at(-1)).equals(0)
  })

  it('turns back from where it is when called up again as it goes', async function () {
    await draw(true)
    expect(opacity()).equals(1)
    await draw(false)
    await fade(32)
    const left = opacity()
    expect(left).within(0.01, 0.99)
    await draw(true)
    const back = await fade(FADE_IN_MS + 48)
    expect(Math.min(...back)).at.least(left)
    expect(back.at(-1)).equals(1)
  })

  it('takes a tap from the moment it is called up, and none from the moment it goes', async function () {
    await draw(false)
    await press()
    expect(jumps).equals(0)
    await draw(true)
    await press()
    expect(jumps).equals(1)
    await fade(FADE_IN_MS + 48)
    await draw(false)
    // Still on the screen, on its way out.
    expect(opacity()).greaterThan(0.5)
    expect(getComputedStyle(bar()).pointerEvents).equals('none')
    await press()
    expect(jumps).equals(1)
  })
})
