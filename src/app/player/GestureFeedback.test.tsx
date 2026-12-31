import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import {
  FRAME_MS,
  type FrameClock,
  installFrameClock,
  runFrames,
  translationOf
} from '../../test/frameClock'
import { installTimerClock, type TimerClock } from '../../test/timerClock'
import { FADE_IN_MS, FADE_OUT_MS } from '../components/presenceMotion'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { SlowMoBadge } from './GestureFeedback'
import { ExitButton, WEB_CONTROLS_FADE } from './multiCam/barParts'

/** How far aside the pill stands from the button in these tests, in px. */
const CLEARANCE = 52
/** Long enough for any one fade or slide here, and the wait before it. */
const SETTLED_MS = 800

describe('the Slow Mo pill', function () {
  const platform = Platform.OS
  let root: Root
  let host: HTMLElement
  let frames: FrameClock
  let timers: TimerClock

  beforeEach(function () {
    frames = installFrameClock()
    timers = installTimerClock()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async function () {
    // Off the page before the clocks its motion runs on.
    await act(async () => {
      root.unmount()
    })
    host.remove()
    timers.restore()
    frames.restore()
    Platform.OS = platform
  })

  /** The pill during a crawl or not, beside the button in its corner. */
  async function draw(
    crawling: boolean,
    buttonShown: boolean,
    place: { top?: number; right?: number } = {}
  ): Promise<void> {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <SlowMoBadge
            {...place}
            rate={crawling ? 0.25 : 0}
            clearance={CLEARANCE}
            buttonShown={buttonShown}
          />
          <ExitButton visible={buttonShown} onPress={() => undefined} />
        </ThemeProvider>
      )
    })
  }

  /** The pill, while its words are on the page. */
  const pill = (): HTMLElement | null =>
    [...host.querySelectorAll<HTMLElement>('div')].find(
      node =>
        node.childElementCount === 0 &&
        node.textContent === lstrings.player_slow_mo
    )?.parentElement ?? null
  const corner = (): HTMLElement => pill()!.parentElement!
  const button = (): HTMLElement =>
    host.querySelector<HTMLElement>('[aria-label="Close"]')!.parentElement!

  interface Drawn {
    /** The pill's opacity, or null once it is off the page. */
    pill: number | null
    /** How far from its corner it is, in px: negative is left. */
    x: number
    button: number
  }
  const drawn = (): Drawn => {
    const label = pill()
    return {
      pill: label == null ? null : Number(corner().style.opacity),
      x: label == null ? 0 : translationOf(label).x,
      button: Number(button().style.opacity)
    }
  }

  /** What is drawn after each frame of `ms`. */
  async function watch(ms: number): Promise<Drawn[]> {
    const seen: Drawn[] = []
    for (let passed = 0; passed < ms; passed += FRAME_MS) {
      await act(async () => {
        timers.advance(FRAME_MS)
      })
      await runFrames(frames, FRAME_MS)
      seen.push(drawn())
    }
    return seen
  }

  it('is drawn only during a crawl, where it is told to be', async function () {
    await draw(false, false)
    expect(pill()).equals(null)
    await draw(true, false, { top: 30, right: 64 })
    expect(corner().style.right).equals('64px')
    expect(corner().style.top).equals('30px')
    expect(getComputedStyle(corner()).pointerEvents).equals('none')
  })

  it('fades in and out on a phone, and keeps its words until it is gone', async function () {
    Platform.OS = 'ios'
    await draw(false, false)
    await draw(true, false)
    expect(drawn().pill).lessThan(0.5)
    const coming = (await watch(FADE_IN_MS + 48)).map(one => one.pill!)
    expect(coming.filter(one => one > 0 && one < 1)).length.at.least(5)
    expect(coming).deep.equals([...coming].sort((a, b) => a - b))
    expect(coming.at(-1)).equals(1)

    await draw(false, false)
    const going = (await watch(SETTLED_MS)).map(one => one.pill)
    const left = going.filter(one => one != null)
    expect(left.filter(one => one > 0 && one < 1)).length.at.least(4)
    expect(left).deep.equals([...left].sort((a, b) => b - a))
    // Its words go only once nothing of it is drawn.
    expect(left.at(-1)).equals(0)
    expect(going.at(-1)).equals(null)
  })

  it('slides to its corner on a phone only once the button there has gone', async function () {
    Platform.OS = 'ios'
    await draw(true, true)
    await watch(SETTLED_MS)
    expect(drawn()).deep.equals({ pill: 1, x: -CLEARANCE, button: 1 })

    await draw(true, false)
    const seen = await watch(SETTLED_MS)
    for (const one of seen) if (one.button > 0) expect(one.x).equals(-CLEARANCE)
    const places = seen.map(one => one.x)
    expect(places.filter(x => x > -CLEARANCE && x < 0)).length.at.least(4)
    expect(places).deep.equals([...places].sort((a, b) => a - b))
    expect(seen.at(-1)).deep.equals({ pill: 1, x: 0, button: 0 })
  })

  it('slides aside on a phone as the button comes', async function () {
    Platform.OS = 'ios'
    await draw(true, false)
    await watch(SETTLED_MS)
    await draw(true, true)
    const seen = await watch(FADE_IN_MS + 48)
    // As far along at every frame as the button's fade.
    for (const one of seen)
      expect(-one.x / CLEARANCE).closeTo(one.button, 0.001)
    expect(seen.filter(one => one.x < 0 && one.x > -CLEARANCE)).length.at.least(
      5
    )
    expect(seen.at(-1)).deep.equals({ pill: 1, x: -CLEARANCE, button: 1 })
  })

  it('stays aside when the button turns back, and turns back itself from where it is', async function () {
    Platform.OS = 'ios'
    await draw(true, true)
    await watch(SETTLED_MS)
    await draw(true, false)
    await watch(FADE_OUT_MS / 2)
    expect(drawn().button).within(0.001, 0.999)
    await draw(true, true)
    for (const one of await watch(SETTLED_MS)) expect(one.x).equals(-CLEARANCE)

    // Halfway to the corner, the button is called up again.
    await draw(true, false)
    let at = drawn()
    while (at.x < -CLEARANCE / 2) at = (await watch(FRAME_MS))[0]
    expect(at.x).lessThan(0)
    await draw(true, true)
    const back = (await watch(SETTLED_MS)).map(one => one.x)
    expect(Math.max(...back)).at.most(at.x)
    expect(back).deep.equals([...back].sort((a, b) => b - a))
    expect(back.at(-1)).equals(-CLEARANCE)
  })

  it('appears where it belongs on a phone, without a slide', async function () {
    Platform.OS = 'ios'
    await draw(false, true)
    await watch(SETTLED_MS)
    await draw(false, false)
    await watch(SETTLED_MS)
    await draw(true, false)
    expect(drawn().x).equals(0)
    for (const one of await watch(SETTLED_MS)) expect(one.x).equals(0)

    // Beside the button when that shows, or has not quite gone.
    await draw(false, true)
    await watch(SETTLED_MS)
    await draw(false, false)
    await watch(FRAME_MS)
    await draw(true, false)
    expect(drawn().x).equals(-CLEARANCE)
    const seen = await watch(SETTLED_MS)
    for (const one of seen) if (one.button > 0) expect(one.x).equals(-CLEARANCE)
    expect(seen.at(-1)!.x).equals(0)
  })

  it("moves by the page's own transitions in a browser, with the controls' timing", async function () {
    await draw(true, true)
    const transition = (node: HTMLElement): object => {
      const {
        transitionProperty,
        transitionDuration,
        transitionTimingFunction
      } = getComputedStyle(node)
      return {
        transitionProperty,
        transitionDuration,
        transitionTimingFunction
      }
    }
    expect(transition(corner())).deep.equals(WEB_CONTROLS_FADE)
    expect(transition(pill()!)).deep.equals({
      ...WEB_CONTROLS_FADE,
      transitionProperty: 'transform'
    })
    expect(drawn()).deep.equals({ pill: 1, x: -CLEARANCE, button: 1 })

    // The button's fade is over before the pill is sent to its place.
    const fadeMs = Number.parseFloat(WEB_CONTROLS_FADE.transitionDuration)
    await draw(true, false)
    await watch(fadeMs)
    expect(drawn().x).equals(-CLEARANCE)
    await watch(SETTLED_MS)
    expect(drawn().x).equals(0)
    // And aside at once as the button comes.
    await draw(true, true)
    expect(drawn().x).equals(-CLEARANCE)

    // Let go, its words are there for the whole of its own fade.
    await draw(false, true)
    await watch(fadeMs)
    expect(drawn().pill).equals(0)
    await watch(SETTLED_MS)
    expect(pill()).equals(null)
  })
})
