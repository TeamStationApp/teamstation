import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ReduceMotion } from 'react-native-reanimated'

import {
  expectFadeToward,
  opacityByFrame,
  opacityOf
} from '../../../test/fadeSamples'
import { type FrameClock, installFrameClock } from '../../../test/frameClock'
import { lstrings } from '../../locales/strings'
import { ThemeProvider } from '../../theme/ThemeContext'
import { PARKED_FADE, ParkedNotice } from './ParkedNotice'

describe('ParkedNotice', function () {
  let root: Root | undefined
  let host: HTMLDivElement
  let clock: FrameClock | undefined

  beforeEach(function () {
    clock = installFrameClock()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host.remove()
    clock?.restore()
    clock = undefined
  })

  const draw = async (
    text: string | null,
    wordsEnd?: number
  ): Promise<void> => {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ParkedNotice text={text} wordsEnd={wordsEnd} />
        </ThemeProvider>
      )
    })
  }
  const shown = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('[data-testid="parkedNotice"]')

  it('fades on the app’s overlay timing, easing to a stop and kept under Reduce Motion', function () {
    expect(PARKED_FADE.in.duration).equals(160)
    expect(PARKED_FADE.out.duration).equals(120)
    expect(PARKED_FADE.in.reduceMotion).equals(ReduceMotion.Never)
    expect(PARKED_FADE.out.reduceMotion).equals(ReduceMotion.Never)
    const { easing } = PARKED_FADE.in
    expect(easing(0)).equals(0)
    expect(easing(1)).closeTo(1, 1e-12)
    let previous = 0
    for (let step = 1; step <= 1000; step++) {
      const value = easing(step / 1000)
      expect(value).at.least(previous)
      expect(value).at.most(1 + 1e-12)
      previous = value
    }
    // Slow at the end: the last tenth moves less than the middle tenth.
    expect(easing(1) - easing(0.9)).lessThan(easing(0.55) - easing(0.45))
    // Progress a frame early or late stays at the ends.
    expect(easing(-0.1)).equals(0)
    expect(easing(1.2)).closeTo(1, 1e-12)
  })

  it('draws nothing while there is a picture', async function () {
    await draw(null)
    expect(host.textContent).equals('')
    expect(shown()).equals(null)
  })

  it('mounts at opacity 0 and eases to 1 over the picture', async function () {
    await draw(lstrings.angles_hole)
    const notice = shown()!
    expect(notice.textContent).equals(lstrings.angles_hole)
    expect(opacityOf(notice)).equals(0)
    const { seen } = await opacityByFrame(notice, clock!, 14)
    expectFadeToward([0, ...seen], 0, 1)
    expect(seen.at(-1)).equals(1)
    // Not before its time: a frame short of 160 ms it is still on its way.
    expect(seen[Math.floor(160 / 16) - 2]).lessThan(1)
  })

  it('fades out with its words before it goes, no longer the notice as it does', async function () {
    await draw(lstrings.angles_not_recording_yet)
    const notice = shown()!
    await opacityByFrame(notice, clock!, 14)
    expect(opacityOf(notice)).equals(1)
    await draw(null)
    // Still drawn, at full, with its words: only frames take it away.
    expect(notice.isConnected).equals(true)
    expect(opacityOf(notice)).equals(1)
    expect(notice.textContent).equals(lstrings.angles_not_recording_yet)
    expect(shown()).equals(null)
    const { seen, gone } = await opacityByFrame(notice, clock!, 14)
    expectFadeToward([1, ...seen], 1, 0)
    expect(seen.length).at.least(3)
    expect(gone).equals(true)
    expect(host.textContent).equals('')
  })

  it('cross-fades a change of its words while shown: the dim stays, the old words fade out as the new fade in', async function () {
    await draw(lstrings.angles_not_recording_yet)
    const notice = shown()!
    await opacityByFrame(notice, clock!, 14)
    await draw(lstrings.angles_hole)
    // The notice is the same, reading its new words alone, its dim still up.
    expect(shown()).equals(notice)
    expect(notice.textContent).equals(lstrings.angles_hole)
    expect(opacityOf(notice)).equals(1)
    const words = [...notice.querySelectorAll<HTMLElement>('div')].find(
      node => node.textContent === lstrings.angles_hole && node !== notice
    )!
    const old = [...host.querySelectorAll<HTMLElement>('div')].find(
      node =>
        node.textContent === lstrings.angles_not_recording_yet &&
        node.children.length === 0
    )!
    expect(notice.contains(old)).equals(false)
    // Both start where the old words were: the new at nothing, the old full.
    expect(opacityOf(words)).equals(0)
    expect(opacityOf(old)).equals(1)
    const { seen: oldSeen, gone } = await opacityByFrame(old, clock!, 14)
    expectFadeToward([1, ...oldSeen], 1, 0)
    expect(gone).equals(true)
    const { seen: newSeen } = await opacityByFrame(words, clock!, 4)
    expect(newSeen.at(-1)).equals(1)
    expect(opacityOf(notice)).equals(1)
    expect(host.textContent).equals(lstrings.angles_hole)
  })

  it('fades new words in on the notice’s own timing', async function () {
    await draw(lstrings.angles_not_recording_yet)
    const notice = shown()!
    await opacityByFrame(notice, clock!, 14)
    await draw(lstrings.angles_stopped)
    const words = [...notice.querySelectorAll<HTMLElement>('div')].find(
      node => node.textContent === lstrings.angles_stopped && node !== notice
    )!
    const { seen } = await opacityByFrame(words, clock!, 14)
    expectFadeToward([0, ...seen], 0, 1)
    expect(seen.at(-1)).equals(1)
    // Not before its time: a frame short of 160 ms it is still on its way.
    expect(seen[Math.floor(160 / 16) - 2]).lessThan(1)
  })

  it('fades back in from where it was when its moment returns mid-fade', async function () {
    await draw(lstrings.angles_hole)
    const notice = shown()!
    await opacityByFrame(notice, clock!, 14)
    await draw(null)
    const { seen: going } = await opacityByFrame(notice, clock!, 3)
    const low = going.at(-1)!
    expect(low).within(0.001, 0.999)
    await draw(lstrings.angles_hole)
    expect(shown()).equals(notice)
    const { seen: back } = await opacityByFrame(notice, clock!, 14)
    expect(notice.isConnected).equals(true)
    expectFadeToward([low, ...back], low, 1, false)
    expect(back.at(-1)).equals(1)
  })

  it('ends its words at wordsEnd, above a control in the middle, the dim still over the whole picture', async function () {
    await draw(lstrings.angles_hole, 142)
    const notice = shown()!
    expect(getComputedStyle(notice).top).equals('0px')
    expect(getComputedStyle(notice).bottom).equals('0px')
    const row = [...notice.querySelectorAll<HTMLElement>('div')].find(
      node => node.style.height !== ''
    )!
    expect(row.textContent).equals(lstrings.angles_hole)
    expect(getComputedStyle(row).top).equals('0px')
    expect(row.style.height).equals('142px')
    expect(getComputedStyle(row).justifyContent).equals('flex-end')
    // Unset, the words sit in the middle of the picture, as on a grid tile.
    await draw(lstrings.angles_hole)
    expect(shown()!.querySelector('[style*="height: 142px"]')).equals(null)
    expect(getComputedStyle(shown()!).justifyContent).equals('center')
  })
})
