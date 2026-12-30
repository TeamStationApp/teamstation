/* eslint-disable @typescript-eslint/unbound-method -- Restore replaced accessibility APIs. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Animated, ScrollView } from 'react-native'

import { propsOf, stateAbove } from '../../test/fiberProps'
import { type HeldClock, holdClock } from '../../test/heldClock'
import { windowSize } from '../../test/tessTestKit'
import {
  SceneCoveredProvider,
  SceneShownProvider
} from '../components/sceneShown'
import { resetMotionPreference } from '../components/useMotionPreference'
import {
  inWindow,
  type LinePlace,
  LinePlaceContext,
  UndoTicker,
  WordTicker
} from './UndoTicker'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
const WORDS = 'A long scoring description'
let clock: HeldClock
let root: Root | undefined
let host: HTMLElement
/** How many listeners were set for Reduce Motion. */
let followed = 0
// Where the viewport sits in the window, and how often it was measured.
let place = { x: 0, y: 0 }
let measures = 0
// Commits that reached the ticker.
let commits = 0
let restoreWindow: (() => Promise<void>) | undefined

/** Lets the measure callbacks, which are timers of the page's own, run. */
async function settle(ms = 5): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

async function draw(
  ticker: React.ReactElement,
  shown: boolean,
  covered = false
): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <SceneShownProvider value={shown}>
        <SceneCoveredProvider value={covered}>
          <Profiler
            id="ticker"
            onRender={() => {
              commits++
            }}
          >
            {ticker}
          </Profiler>
        </SceneCoveredProvider>
      </SceneShownProvider>
    )
  })
  await settle()
}

async function render(
  text = WORDS,
  enabled = true,
  shown = true,
  covered = false
): Promise<void> {
  await draw(
    <UndoTicker
      text={text}
      enabled={enabled}
      style={{ fontSize: 12 }}
      testID="ticker"
    />,
    shown,
    covered
  )
}

/** The screen is on its way out, or drawn beneath a drag back: in view still. */
const leave = async (): Promise<void> => {
  await render(WORDS, true, false)
}
/** The screen is out of sight beneath the top. */
const cover = async (): Promise<void> => {
  await render(WORDS, true, false, true)
}
/** The screen is the one on show again. */
const comeBack = async (): Promise<void> => {
  await render()
}

const part = (testID: string): HTMLElement =>
  host.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!

async function measure(width: number, content: number): Promise<void> {
  const viewport = part('ticker-viewport')
  viewport.getBoundingClientRect = () => {
    measures++
    return new window.DOMRect(place.x, place.y, width, 16)
  }
  for (const [node, value] of [
    [viewport, width],
    [part('ticker-motion').parentElement!, content]
  ] as const)
    await act(async () => {
      ;(
        node as HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: value, height: 16 } }
      })
    })
  await settle()
}

/** How far the words stand from their start. */
function at(): number {
  const moved = /translateX\((-?[\d.]+)px\)/.exec(
    part('ticker-motion').style.transform
  )
  return moved == null ? 0 : Number(moved[1])
}

/** Draws a frame `ms` on, and says where the words are in it. */
async function after(ms: number): Promise<number> {
  await clock.frame(ms)
  await settle()
  return at()
}

/** Words 220 px long in 100 px of room, 24 px on their way: a second at 24 px/s. */
async function travel(): Promise<void> {
  await render()
  await measure(100, 220)
  await after(1000)
  expect(await after(1000)).closeTo(-24, 0.5)
}

/**
 * Counts how often a move of the words is started from a read of where they
 * are, which on a phone holds up the app until the UI thread answers. The
 * reads that draw each frame are the UI thread's own, and are not counted.
 */
function countReads(): { count: number } {
  const reads = { count: 0 }
  const shared = stateAbove<{ value: unknown }>(
    part('ticker-motion'),
    held =>
      (held as { _isReanimatedSharedValue?: true } | null)
        ?._isReanimatedSharedValue === true
  )
  const { get, set } = Object.getOwnPropertyDescriptor(shared, 'value')!
  // A read counts once the same turn goes on to start a move.
  let read = false
  Object.defineProperty(shared, 'value', {
    configurable: true,
    get: () => {
      read = true
      queueMicrotask(() => {
        read = false
      })
      return get!.call(shared)
    },
    set: (next: unknown) => {
      if (read) reads.count++
      set!.call(shared, next)
    }
  })
  return reads
}

/** The same words a second into their way back, 96 px from their start. */
async function travelBack(): Promise<void> {
  await travel()
  expect(await after(4000)).equals(-120)
  await after(2000)
  expect(await after(1000)).closeTo(-96, 0.5)
}

describe('undo ticker', () => {
  beforeEach(async () => {
    // A phone's window: the viewport is on screen until a test moves it.
    restoreWindow = (await windowSize(390, 800)).restore
    place = { x: 0, y: 0 }
    measures = 0
    followed = 0
    clock = holdClock(Animated)
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    AccessibilityInfo.addEventListener = () => {
      followed++
      return { remove: () => undefined }
    }
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    clock.release()
    await restoreWindow?.()
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
    resetMotionPreference()
  })

  it('has a copy of a line stand where the line is, which waits there', async () => {
    const words: LinePlace['words'] = { current: undefined }
    const live: LinePlace = { words, is: 'live' }
    const held: LinePlace = { words, is: 'held' }
    const over: LinePlace = { words, is: 'copy' }
    const line = (place: LinePlace, testID: string): React.ReactElement => (
      <LinePlaceContext.Provider value={place}>
        <UndoTicker
          text={WORDS}
          enabled
          style={{ fontSize: 12 }}
          testID={testID}
        />
      </LinePlaceContext.Provider>
    )
    const view = (place: LinePlace, copied: boolean): React.ReactElement => (
      <>
        {line(place, 'ticker')}
        {copied && line(over, 'copy')}
      </>
    )
    const copyAt = (): string => part('copy-motion').style.transform
    // One that has not moved has its copy at the start too.
    await draw(view(live, true), true)
    expect(copyAt()).equals('')
    await draw(view(live, false), true)
    await measure(100, 220)
    await after(1000)
    expect(await after(1000)).closeTo(-24, 0.5)
    await draw(view(held, true), true)
    const stands = at()
    expect(stands).closeTo(-24, 0.5)
    expect(copyAt()).equals(part('ticker-motion').style.transform)
    await after(1000)
    expect(await after(1000)).equals(stands)
    expect(copyAt()).equals(part('ticker-motion').style.transform)
    // It goes on from there, and its copy stays.
    await draw(view(live, true), true)
    await after(1000)
    expect(await after(1000)).lessThan(stands - 20)
    expect(copyAt()).equals(`translateX(${stands}px)`)
  })

  it('knows a box in the window from one beside or past it', () => {
    const window = { width: 390, height: 800 }
    const box = { width: 100, height: 16 }
    expect(inWindow({ ...box, x: 10, y: 10 }, window)).equals(true)
    expect(inWindow({ ...box, x: -99, y: 10 }, window)).equals(true)
    expect(inWindow({ ...box, x: -100, y: 10 }, window)).equals(false)
    expect(inWindow({ ...box, x: 390, y: 10 }, window)).equals(false)
    expect(inWindow({ ...box, x: 10, y: -16 }, window)).equals(false)
    expect(inWindow({ ...box, x: 10, y: 800 }, window)).equals(false)
  })

  it('waits, travels at one speed to the end of the words, waits there, travels back and measures again', async () => {
    await render()
    await measure(100, 220)
    expect(measures).equals(1)
    expect(await after(900), 'the first pause').equals(0)
    expect(await after(100)).equals(0)
    expect(await after(1000)).closeTo(-24, 0.5)
    expect(await after(1000)).closeTo(-48, 0.5)
    expect(await after(3000), 'the end').equals(-120)
    expect(await after(1900), 'the pause at the end').equals(-120)
    expect(await after(100), 'the way back starts at the end').equals(-120)
    // Back at the pace it left at, never turning.
    let last = -120
    for (let step = 1; step <= 49; step++) {
      const now = await after(100)
      expect(now - last, `step ${step} of the way back`).closeTo(2.4, 0.1)
      last = now
      if (step === 10) expect(now, 'a second on').closeTo(-96, 0.5)
    }
    expect(measures, 'one look for the whole pass').equals(1)
    expect(await after(100)).equals(0)
    expect(measures).equals(2)
    expect(await after(900), 'the next pause').equals(0)
    await after(100)
    expect(await after(1000), 'the next pass').closeTo(-24, 0.5)
    expect(host.textContent).equals(WORDS)
  })

  it('attaches no animated transform until a pass starts', async () => {
    // Text that fits never moves: the line is drawn with no transform.
    await render()
    await measure(220, 100)
    await after(3000)
    expect(part('ticker-motion').style.transform).equals('')
    // Off screen, an overflowing line waits with none either.
    place = { x: 0, y: 2000 }
    await render('A much longer scoring description')
    await measure(100, 220)
    await after(3000)
    expect(part('ticker-motion').style.transform).equals('')
    // On screen, the pass starts and its transform takes over.
    place = { x: 0, y: 100 }
    await after(1000)
    await after(1000)
    expect(await after(1000)).lessThan(0)
    expect(part('ticker-motion').style.transform).contains('translateX')
  })

  it('never starts off screen, and starts within one start pause once on screen', async () => {
    place = { x: 0, y: 2000 }
    await render()
    await measure(100, 220)
    expect(await after(900)).equals(0)
    expect(measures).equals(1)
    // Each start pause it looks again.
    await after(100)
    expect(measures).equals(2)
    place = { x: 0, y: 100 }
    await after(1000)
    expect(measures).equals(3)
    await after(1000)
    expect(await after(1000)).lessThan(0)
  })

  it('finishes its pass when moved off screen, and starts no other', async () => {
    await travel()
    place = { x: 0, y: -500 }
    expect(await after(4000)).equals(-120)
    expect(await after(2000)).equals(-120)
    expect(measures).equals(1)
    expect(await after(5000), 'its way back is part of it').equals(0)
    expect(measures).equals(2)
    await after(1000)
    expect(await after(2000)).equals(0)
  })

  it('finishes its way back when moved off screen during it, and starts no other pass', async () => {
    await travelBack()
    place = { x: 0, y: -500 }
    expect(await after(4000)).equals(0)
    expect(measures).equals(2)
    await after(1000)
    expect(measures, 'it looks again each start pause').equals(3)
    expect(await after(2000)).equals(0)
  })

  it('stays still when its words fit, or while it is not enabled', async () => {
    await render()
    await measure(220, 100)
    await after(1000)
    expect(await after(2000)).equals(0)
    await render(WORDS, false)
    await measure(100, 220)
    await after(1000)
    expect(await after(2000)).equals(0)
    expect(measures).equals(0)
  })

  it('holds its place while it is not enabled, and goes on from there', async () => {
    await travel()
    const held = at()
    await render(WORDS, false)
    expect(at()).equals(held)
    expect(await after(5000)).equals(held)
    await render(WORDS, true)
    expect(at()).equals(held)
    expect(await after(900), 'a pause first').equals(held)
    await after(100)
    // At the same speed, to the same end.
    expect(await after(1000)).closeTo(held - 24, 0.5)
    expect(await after(3000)).equals(-120)
    expect(await after(2000)).equals(-120)
    expect(await after(5000)).equals(0)
  })

  it('goes on towards its start when it was held on the way back', async () => {
    await travelBack()
    const held = at()
    await render(WORDS, false)
    expect(await after(5000)).equals(held)
    await render(WORDS, true)
    expect(await after(900), 'a pause first').equals(held)
    await after(100)
    expect(await after(1000)).closeTo(held + 24, 0.5)
    expect(await after(3000)).equals(0)
    // The next pass goes out.
    await after(1000)
    expect(await after(1000)).closeTo(-24, 0.5)
  })

  it('reads where its words are only to go on from where they were held', async () => {
    await travel()
    const reads = countReads()
    expect(await after(4000)).equals(-120)
    await after(2000)
    expect(await after(1000)).closeTo(-96, 0.5)
    expect(await after(4000)).equals(0)
    await after(1000)
    expect(await after(1000)).closeTo(-24, 0.5)
    expect(reads.count, 'a round left alone').equals(0)

    const held = at()
    await render(WORDS, false)
    await render(WORDS, true)
    // Reanimated stops the words where they are with a read of its own.
    reads.count = 0
    await after(1000)
    expect(await after(1000)).closeTo(held - 24, 0.5)
    expect(reads.count, 'going on').equals(1)
  })

  it('waits at the end again when it was held there, and then travels back', async () => {
    await travel()
    expect(await after(4000)).equals(-120)
    await after(1000)
    await render(WORDS, false)
    expect(await after(5000)).equals(-120)
    await render(WORDS, true)
    expect(await after(1000)).equals(-120)
    expect(await after(1900), 'the pause at the end').equals(-120)
    await after(100)
    expect(await after(1000)).closeTo(-96, 0.5)
    expect(await after(4000)).equals(0)
  })

  it('goes on from its place only once, when it is held again before it does', async () => {
    await travel()
    const held = at()
    await render(WORDS, false)
    await render(WORDS, true)
    await after(900)
    await render(WORDS, false)
    expect(await after(3000), 'held again').equals(held)
    await render(WORDS, true)
    await after(1000)
    expect(await after(1000)).closeTo(held - 24, 0.5)
  })

  it('starts over with other words or other room', async () => {
    await travel()
    await render('Another scoring description')
    expect(await after(16), 'other words').equals(0)
    await after(1000)
    expect(await after(1000)).lessThan(-20)
    await measure(90, 240)
    expect(await after(16), 'other room').equals(0)
    await after(1000)
    expect(await after(1000)).lessThan(-20)
    await measure(300, 240)
    await after(16)
    expect(await after(3000), 'words that fit').equals(0)
  })

  /** What sends the words to their start at once, and back on show after. */
  const restarts: Array<[string, () => Promise<void>, () => Promise<void>]> = [
    [
      'other words',
      async () => {
        await render('Another scoring description')
      },
      async () => undefined
    ],
    [
      'other room',
      async () => {
        await measure(90, 240)
      },
      async () => undefined
    ],
    ['a covered screen', cover, comeBack]
  ]
  for (const [what, change, showAgain] of restarts)
    it(`starts over from part way back with ${what}, and goes out next`, async () => {
      await travelBack()
      await change()
      expect(await after(16)).equals(0)
      await showAgain()
      await after(1000)
      expect(await after(1000)).closeTo(-24, 0.5)
    })

  it('leaves a tap on the words to the row around them, with the keyboard up too', async () => {
    await render()
    expect(
      propsOf<{ keyboardShouldPersistTaps?: string }>(ScrollView).map(
        props => props.keyboardShouldPersistTaps
      )
    ).deep.equals(['always'])
  })

  it('asks nothing of Reduce Motion itself, as whoever draws it says', async () => {
    const words = (
      <WordTicker
        text={WORDS}
        enabled
        style={{ fontSize: 12 }}
        testID="ticker"
        reduced={false}
      />
    )
    await draw(words, true)
    await measure(100, 220)
    await after(1000)
    expect(await after(1000)).closeTo(-24, 0.5)
    expect(followed).equals(0)
  })

  it('draws no frame while it waits', async () => {
    const draws = globalThis.requestAnimationFrame
    let drawn = 0
    /** How many frames are asked for in a pause of `ms`, and a while after. */
    const framesIn = async (ms: number): Promise<number> => {
      drawn = 0
      await clock.pass(ms)
      await settle(60)
      return drawn
    }
    globalThis.requestAnimationFrame = run => {
      drawn++
      return draws(run)
    }
    try {
      await render()
      await measure(100, 220)
      expect(await framesIn(900), 'the first pause').equals(0)
      await after(100)
      expect(await after(5000)).equals(-120)
      expect(await framesIn(1900), 'the pause at the end').equals(0)
      expect(at()).equals(-120)
      await after(100)
      expect(await after(5000)).equals(0)
      expect(await framesIn(900), 'the next pause').equals(0)
      await render(WORDS, false)
      expect(await framesIn(5000), 'not enabled').equals(0)
    } finally {
      globalThis.requestAnimationFrame = draws
    }
  })

  it('renders nothing when the window resizes, and reads the window as it checks', async () => {
    // Below the bottom of a window 700 tall, inside one 800 tall.
    place = { x: 0, y: 750 }
    const short = await windowSize(390, 700)
    await render()
    await measure(100, 220)
    expect(await after(900)).equals(0)
    commits = 0
    await short.restore()
    expect(commits).equals(0)
    // The next check finds it in the taller window.
    await after(100)
    await after(1000)
    expect(await after(1000)).lessThan(0)
  })

  it('stands down on a screen not shown, and looks again when it shows', async () => {
    await travel()
    // Covered by a page pushed over it: back at its start, and no more checks.
    await cover()
    expect(await after(16)).equals(0)
    const before = measures
    expect(await after(4000)).equals(0)
    expect(measures).equals(before)
    // Shown again, it measures at once and pans after the start pause.
    await comeBack()
    expect(measures).equals(before + 1)
    await after(1000)
    expect(await after(1000)).lessThan(0)
  })

  for (const [way, start] of [
    ['out', travel],
    ['back', travelBack]
  ] as const) {
    it(`holds its place on the way ${way} while its screen slides out, and starts over once that is covered`, async () => {
      await start()
      const held = at()
      const before = measures
      await leave()
      expect(at(), 'the first frame').equals(held)
      for (let ms = 0; ms < 500; ms += 50)
        expect(await after(50), `${ms} ms on`).equals(held)
      await cover()
      expect(await after(16), 'covered').equals(0)
      expect(await after(5000)).equals(0)
      expect(measures, 'no look while it is not shown').equals(before)
      // Beneath a drag back, let go, and beneath the one that ends in a pop.
      await leave()
      expect(at(), 'beneath a drag').equals(0)
      expect(await after(2000)).equals(0)
      await cover()
      await leave()
      expect(await after(500)).equals(0)
      await comeBack()
      expect(at()).equals(0)
      expect(await after(900), 'a pause first').equals(0)
      await after(100)
      expect(await after(1000), 'a round from its start').closeTo(-24, 0.5)
    })

    it(`goes on ${way} from its place when its screen turns round before it is covered`, async () => {
      await start()
      const held = at()
      await leave()
      await after(100)
      await comeBack()
      expect(at()).equals(held)
      expect(await after(900), 'a pause first').equals(held)
      await after(100)
      expect(await after(1000)).closeTo(
        way === 'out' ? held - 24 : held + 24,
        0.5
      )
    })
  }

  it('holds the end of its words while its screen slides out during the pause there', async () => {
    await travel()
    expect(await after(4000)).equals(-120)
    await leave()
    expect(await after(3000)).equals(-120)
    await cover()
    expect(await after(16)).equals(0)
  })

  for (const [way, start] of [
    ['out', travel],
    ['back', travelBack]
  ] as const)
    it(`stops, and looks no more, when its control unmounts on the way ${way}`, async () => {
      await start()
      const motion = part('ticker-motion')
      const held = motion.style.transform
      const before = measures
      await act(async () => {
        root!.unmount()
        root = undefined
      })
      await clock.frame(10000)
      await settle()
      expect(motion.style.transform).equals(held)
      expect(measures).equals(before)
    })
})
