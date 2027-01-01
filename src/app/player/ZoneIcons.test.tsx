import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import {
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { FADE_IN_MS, FADE_OUT_MS } from '../components/presenceMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import { WEB_CONTROLS_FADE } from './multiCam/barParts'
import { placeIcons } from './pressGrid'
import { ZoneIcons } from './ZoneIcons'

let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

async function draw(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

/** An icon's circle, as its style places it. */
function circle(name: string): { x: number; y: number; w: number } {
  const node = document.querySelector<HTMLElement>(
    `[data-testid="zoneIcon-${name}"]`
  )!
  return {
    x: Number.parseFloat(node.style.left),
    y: Number.parseFloat(node.style.top),
    w: Number.parseFloat(node.style.width)
  }
}

describe("the press grid's icons, drawn", function () {
  const BOX = { x: 0, y: 0, w: 800, h: 400 }

  it('draw each placed icon as what it does now', async function () {
    const icons = placeIcons(BOX, 48, [], 4, true, { x: 40, y: 40 })
    await draw(
      <ZoneIcons
        icons={icons}
        visible
        playing
        soundOff={false}
        corner="fullscreen"
      />
    )
    const sound = circle('volume_up')
    // The sound and full screen in the top corners.
    expect(sound.x + sound.w / 2).equals(40)
    expect(sound.y + sound.w / 2).equals(40)
    expect(circle('pause').x + circle('pause').w / 2).equals(400)
    expect(circle('fullscreen').x + circle('fullscreen').w / 2).equals(760)
    expect(circle('fullscreen').y + circle('fullscreen').w / 2).equals(40)
    expect(circle('replay_10').y + circle('replay_10').w / 2).equals(200)
    expect(circle('forward_10').y + circle('forward_10').w / 2).equals(200)
  })

  it('show the sound off and play while paused, and nothing in the corner without its icon', async function () {
    const icons = placeIcons(BOX, 48, [], 4, true, { x: 40, y: 40 })
    await draw(
      <ZoneIcons icons={icons} visible={false} playing={false} soundOff />
    )
    expect(circle('volume_off').w).equals(48)
    expect(circle('play_arrow').w).equals(48)
    expect(
      document.querySelector('[data-testid="zoneIcon-fullscreen"]')
    ).equals(null)
  })
})

describe("the press grid's icons, coming and going", function () {
  const platform = Platform.OS
  const icons = placeIcons({ x: 0, y: 0, w: 800, h: 400 }, 48, [], 4, true, {
    x: 40,
    y: 40
  })
  let clock: FrameClock

  beforeEach(function () {
    clock = installFrameClock()
  })

  afterEach(async function () {
    // Off the page before the clock its fade runs on.
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    clock.restore()
    Platform.OS = platform
  })

  async function show(visible: boolean): Promise<void> {
    const element = (
      <ThemeProvider>
        <ZoneIcons icons={icons} visible={visible} playing soundOff={false} />
      </ThemeProvider>
    )
    if (root == null) {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(element)
    })
  }

  const layer = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="zoneIcon-pause"]')!
      .parentElement!
  const opacity = (): number => Number(layer().style.opacity)

  /** What is drawn after each frame of `ms`. */
  async function fade(ms: number): Promise<number[]> {
    const seen: number[] = []
    for (let passed = 0; passed < ms; passed += 16) {
      await runFrames(clock, 16)
      seen.push(opacity())
    }
    return seen
  }

  it('fade in from nothing and out again on a phone, never in one step', async function () {
    Platform.OS = 'ios'
    await show(false)
    expect(opacity()).equals(0)

    await show(true)
    expect(opacity()).lessThan(0.5)
    const coming = await fade(FADE_IN_MS + 48)
    expect(coming.filter(one => one > 0 && one < 1)).length.at.least(5)
    expect(coming).deep.equals([...coming].sort((a, b) => a - b))
    expect(coming.at(-1)).equals(1)

    await show(false)
    expect(opacity()).greaterThan(0.5)
    const going = await fade(FADE_OUT_MS + 48)
    expect(going.filter(one => one > 0 && one < 1)).length.at.least(4)
    expect(going).deep.equals([...going].sort((a, b) => b - a))
    expect(going.at(-1)).equals(0)
  })

  it('turn back from where they are when called up again as they go', async function () {
    Platform.OS = 'ios'
    await show(true)
    expect(opacity()).equals(1)
    await show(false)
    await fade(32)
    const left = opacity()
    expect(left).within(0.01, 0.99)
    await show(true)
    const back = await fade(FADE_IN_MS + 48)
    expect(Math.min(...back)).at.least(left)
    expect(back.at(-1)).equals(1)
  })

  it('take no touch, whole or part-faded', async function () {
    Platform.OS = 'ios'
    await show(true)
    expect(getComputedStyle(layer()).pointerEvents).equals('none')
    await show(false)
    await fade(32)
    expect(opacity()).within(0.01, 0.99)
    expect(getComputedStyle(layer()).pointerEvents).equals('none')
  })

  it("fade by the page's own transition in a browser, with its bar's timing", async function () {
    await show(false)
    expect(opacity()).equals(0)
    const { transitionProperty, transitionDuration, transitionTimingFunction } =
      getComputedStyle(layer())
    expect({
      transitionProperty,
      transitionDuration,
      transitionTimingFunction
    }).deep.equals(WEB_CONTROLS_FADE)
    await show(true)
    expect(opacity()).equals(1)
  })
})
