import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text, View } from 'react-native'

import type { EventLocation } from '../../common/eventInfo'
import { copyOf, leaves } from '../../test/fadingCopy'
import {
  FRAME_MS,
  type FrameClock,
  installFrameClock
} from '../../test/frameClock'
import { mount, preferMotion, redraw, unmount } from '../../test/gameFormDom'
import { EventMapPlace } from './EventMapPlace'

const park: EventLocation = {
  latitude: 34,
  longitude: 12,
  tileUrl: 'https://example.test/{z}/{x}/{y}',
  googleMapsApiKey: 'placeholder-key'
}
const GAP = 12
/** What each state lays out at, with the gap under it. */
const TALL = { loading: 36 + GAP, failed: 90 + GAP, map: 260 + GAP, none: 0 }
type State = keyof typeof TALL

const card = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-testid="card"]')!
/** The space, or null once the address is the card's first. */
const space = (): HTMLElement | null =>
  card().children.length > 1 ? (card().firstElementChild as HTMLElement) : null
const heightNow = (): number => Number.parseFloat(space()!.style.height)
const frame = (): HTMLIFrameElement | null => document.querySelector('iframe')
const spinner = (): HTMLElement | null =>
  document.querySelector('[aria-label="Loading map"]')
const wordsIn = (words: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === words
  )!

function Card({
  state,
  location
}: {
  state: State
  location?: EventLocation
}): React.ReactElement {
  return (
    <View testID="card" style={{ gap: GAP }}>
      <EventMapPlace
        state={state}
        location={state === 'map' ? (location ?? park) : undefined}
        gap={GAP}
      >
        {state === 'loading' ? (
          <View accessibilityLabel="Loading map" />
        ) : state === 'failed' ? (
          <>
            <Text>The address could not be located.</Text>
            <Text>Retry map</Text>
          </>
        ) : null}
      </EventMapPlace>
      <Text>1 Demo Way</Text>
    </View>
  )
}

/** How tall what is in the space lays out, which jsdom does not do. */
let tall = 0
let frames: FrameClock | undefined
let undo: Array<() => void> = []

/** Draws the card in `state` for the first time, and lets it stand. */
async function first(state: State): Promise<void> {
  tall = TALL[state]
  await mount(<Card state={state} />)
  frames = installFrameClock(performance.now())
  mock.timers.enable({ apis: ['Date'], now: Date.now() })
}

/** Draws the card in another state, laid out as it stands in that one. */
async function turn(state: State, location?: EventLocation): Promise<void> {
  tall = TALL[state]
  await redraw(<Card state={state} location={location} />)
}

/** Passes `ms`, frame by frame, and answers the space's height at each. */
async function pass(ms: number): Promise<number[]> {
  const heights: number[] = []
  await act(async () => {
    for (let passed = 0; passed < ms; passed += FRAME_MS) {
      mock.timers.tick(FRAME_MS)
      frames!.advance(FRAME_MS)
      // Reanimated draws a frame's values in a microtask of their own.
      await Promise.resolve()
      if (space() != null) heights.push(heightNow())
    }
  })
  return heights.filter(height => !Number.isNaN(height))
}

/** A message from the map's own frame. */
async function post(data: unknown): Promise<void> {
  await act(async () => {
    const event = new window.Event('message')
    Object.defineProperties(event, {
      data: { value: data },
      source: { value: frame()!.contentWindow }
    })
    window.dispatchEvent(event)
  })
}

describe('an event card’s place for its map', () => {
  beforeEach(() => {
    const proto = window.HTMLElement.prototype
    const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
    const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
    const inSpace = (node: HTMLElement): boolean =>
      node.parentElement != null &&
      node.parentElement.parentElement?.dataset.testid === 'card'
    Object.defineProperty(proto, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        return inSpace(this) ? document.body : null
      }
    })
    Object.defineProperty(proto, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return inSpace(this) ? tall : 0
      }
    })
    undo = [
      () => {
        Object.defineProperty(proto, 'offsetParent', parent)
        Object.defineProperty(proto, 'offsetHeight', height)
      }
    ]
  })
  afterEach(async () => {
    await unmount()
    frames?.restore()
    frames = undefined
    mock.timers.reset()
    for (const put of undo) put()
  })

  for (const reduced of [false, true])
    it(`fades the spinner into the map as its space opens${reduced ? ', with Reduce Motion on too' : ''}`, async () => {
      undo.push(preferMotion(reduced))
      await first('loading')
      const old = spinner()!
      expect(space()!.style.height).equals('auto')
      await turn('map')
      expect(leaves(old)).equals(true)
      expect(leaves(frame()!)).equals(false)
      expect(heightNow()).equals(TALL.loading)
      const heights = await pass(96)
      // At once, and a little on each frame.
      expect(heights.at(2)).greaterThan(TALL.loading)
      expect(heights.at(-1)).lessThan(TALL.map)
      expect(heights).deep.equals([...heights].sort((a, b) => a - b))
      expect(copyOf(old).opacity).lessThan(0.5)
      await pass(320)
      expect(space()!.style.height).equals('auto')
      expect(spinner()).equals(null)
      expect(copyOf(frame()!).opacity).equals(1)
    })

  for (const from of ['failed', 'map'] as const)
    it(`keeps its height while the ${from === 'map' ? 'map' : 'error'} fades out, then closes to the spinner`, async () => {
      undo.push(preferMotion(false))
      await first(from)
      const old = from === 'map' ? frame()! : wordsIn('Retry map')
      await turn('loading')
      expect(leaves(old)).equals(true)
      const held = await pass(96)
      expect(new Set(held)).deep.equals(new Set([TALL[from]]))
      const closing = await pass(160)
      expect(old.isConnected).equals(false)
      expect(closing.at(-1)).lessThan(TALL[from])
      expect(closing.at(-1)).greaterThan(TALL.loading)
      await pass(320)
      expect(space()!.style.height).equals('auto')
      expect(leaves(spinner()!)).equals(false)
    })

  it('opens for a map from wherever it had closed to', async () => {
    undo.push(preferMotion(false))
    await first('failed')
    await turn('loading')
    const closing = await pass(208)
    const at = closing.at(-1)!
    expect(at).lessThan(TALL.failed)
    expect(at).greaterThan(TALL.loading)
    await turn('map')
    expect(heightNow()).closeTo(at, 1)
    const opening = await pass(96)
    expect(Math.min(...opening)).greaterThan(at - 1)
    expect(opening.at(-1)).greaterThan(at)
    await pass(320)
    expect(space()!.style.height).equals('auto')
  })

  it('keeps an error and its button the card’s gap apart', async () => {
    undo.push(preferMotion(false))
    await first('failed')
    const words = wordsIn('The address could not be located.')
    expect(words.parentElement).equals(wordsIn('Retry map').parentElement)
    expect(getComputedStyle(words.parentElement!).gap).equals(`${GAP}px`)
  })

  it('closes on a map that cannot draw, as it last stood, and opens for another place', async () => {
    undo.push(preferMotion(false))
    await first('map')
    const old = frame()!
    await post({ type: 'teamstation:mapUnavailable' })
    expect(frame()).equals(old)
    const closing = await pass(96)
    expect(frame()).equals(old)
    expect(closing.at(-1)).lessThan(TALL.map)
    expect(closing.at(-1)).greaterThan(0)
    expect(Number(space()!.style.opacity)).lessThan(1)
    await pass(320)
    expect(space()).equals(null)
    expect(frame()).equals(null)
    // Drawn again for the same place, there is still nothing to show.
    await turn('map')
    expect(space()).equals(null)
    await turn('map', { ...park, latitude: 35 })
    expect(heightNow()).lessThan(1)
    const opening = await pass(96)
    expect(opening.at(-1)).greaterThan(0)
    await pass(320)
    expect(space()!.style.height).equals('auto')
    expect(leaves(frame()!)).equals(false)
  })

  it('closes when there is no map to show, and draws nothing where there never was', async () => {
    undo.push(preferMotion(false))
    await first('loading')
    const old = spinner()!
    await turn('none')
    expect(spinner()).equals(old)
    const closing = await pass(96)
    expect(closing.at(-1)).lessThan(TALL.loading)
    await pass(320)
    expect(space()).equals(null)
    await turn('loading')
    await pass(400)
    expect(space()!.style.height).equals('auto')
    expect(spinner()).not.equals(null)
    await unmount()
    frames!.restore()
    mock.timers.reset()
    await first('none')
    expect(space()).equals(null)
  })
})
