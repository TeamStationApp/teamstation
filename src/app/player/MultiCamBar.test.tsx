import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { ThemeProvider } from '../theme/ThemeContext'
import { MultiCamBar } from './MultiCamBar'

let root: Root | undefined
let host: HTMLElement | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

const T0 = Date.parse('2026-09-27T22:30:00Z')

/** The bar, drawn over a window from T0 to T0 + 3 min, at `atMs`. */
async function bar(atMs: number, zeroMs?: number | null): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <MultiCamBar
          window={{ fromMs: T0, toMs: T0 + 180_000 }}
          atMs={atMs}
          angles={[]}
          zeroMs={zeroMs}
          visible
        />
      </ThemeProvider>
    )
  })
  return host
}

describe('MultiCamBar on the game clock', function () {
  it('reads the playhead and the window’s end from the game’s start, and says the slider’s value in signed game seconds', async function () {
    // The game starts a minute after the first picture; the playhead is
    // thirty seconds before it.
    const drawn = await bar(T0 + 30_000, T0 + 60_000)
    const label = drawn.querySelector('[data-testid="gameClockLabel"]')
    expect(label?.textContent).equals('-0:30')
    // The right-hand time is the window's end, from the game's start.
    expect(drawn.textContent).includes('0:02:00')
    const slider = drawn.querySelector('[role="slider"]')
    expect(slider?.getAttribute('aria-valuemin')).equals('-60')
    expect(slider?.getAttribute('aria-valuemax')).equals('120')
    expect(slider?.getAttribute('aria-valuenow')).equals('-30')
    expect(slider?.getAttribute('aria-valuetext')).equals(label?.textContent)
  })

  it('reads the same label after the start, with hours', async function () {
    const drawn = await bar(T0 + 125_000, T0 + 60_000)
    const label = drawn.querySelector('[data-testid="gameClockLabel"]')
    expect(label?.textContent).equals('0:01:05')
    const slider = drawn.querySelector('[role="slider"]')
    expect(slider?.getAttribute('aria-valuenow')).equals('65')
    expect(slider?.getAttribute('aria-valuetext')).equals('0:01:05')
  })

  it('reads on the take’s own clock where no game clock places it', async function () {
    const drawn = await bar(T0 + 30_000, null)
    const label = drawn.querySelector('[data-testid="gameClockLabel"]')
    expect(label?.textContent).equals('0:30')
    expect(drawn.textContent).includes('3:00')
    const slider = drawn.querySelector('[role="slider"]')
    expect(slider?.getAttribute('aria-valuemin')).equals('0')
    expect(slider?.getAttribute('aria-valuemax')).equals('180')
    expect(slider?.getAttribute('aria-valuenow')).equals('30')
    expect(slider?.getAttribute('aria-valuetext')).equals('0:30')
  })
})
