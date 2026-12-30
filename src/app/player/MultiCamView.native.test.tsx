import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asVideoSummary,
  TeamStationClient,
  type VideoSummary
} from '../../common/api'
import {
  defaultSponsorSettings,
  type LogoPlacement
} from '../../common/nodeSettings'
import type { GameSponsors } from '../../common/sponsors/types'
import type { GameClock } from '../../common/wallTimeline'
import {
  expectFadeToward,
  opacityByFrame,
  opacityOf,
  opacityUntil,
  watchArrival
} from '../../test/fadeSamples'
import { type FrameClock, installFrameClock } from '../../test/frameClock'
import { normalMotion } from '../../test/normalMotion'
import {
  boardStep,
  layOutBoards,
  OVERLAY_T0,
  overlayServer,
  settle,
  SHOWN_OVERLAY,
  wallTimelineOf
} from '../../test/overlayFixtures'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { forgetGameClocks } from './gameClock'
import { PHONE_START_SEC, TILE_BUFFER } from './multiCam/buffering'
import { tileRects } from './multiCam/layout'
import { GAP, playerLayout } from './multiCam/playerLayout'
import { MultiCamView as BrowserGrid } from './MultiCamView'
import { MultiCamView as PhoneGrid, tileMotion } from './MultiCamView.native'
import { tileBoardRect } from './scoreboardOverlay/overlayLayout'
import { logoRect } from './sponsors/overlayRects'

// The game-clock store keeps a game's clock after its last subscriber
// leaves: one test's is not the next one's.
afterEach(function () {
  forgetGameClocks()
})

/**
 * The phone's grid, bundled for the browser: its own file, drawn with React
 * Native Web, its players the browser's `<video>`, and no insets, so what it
 * places can be held against the browser's grid at the same size.
 */

let root: Root | undefined

async function unmount(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
}

/** The window, as React Native reads it in a browser. */
async function windowSize(width: number, height: number): Promise<void> {
  const html = document.documentElement
  Object.defineProperty(html, 'clientWidth', {
    configurable: true,
    value: width
  })
  Object.defineProperty(html, 'clientHeight', {
    configurable: true,
    value: height
  })
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
}

function angle(id: string): VideoSummary {
  return asVideoSummary({
    id,
    kind: 'game',
    title: `Angle ${id}`,
    status: 'ready',
    storage: 'spaces',
    startAt: new Date(OVERLAY_T0).toISOString(),
    durationSec: 600,
    width: 1920,
    height: 1080,
    codecs: null
  })
}

const IDS = ['a', 'b', 'c', 'd']

const STEPS = [
  boardStep(OVERLAY_T0 + 10_000, 1),
  boardStep(OVERLAY_T0 + 95_000, 2)
]

async function grid(options: {
  Grid: typeof PhoneGrid
  width: number
  height: number
  gameId?: string
  steps?: Array<ReturnType<typeof boardStep>>
  /** Each angle's player is given an address, rather than waiting for one. */
  playable?: boolean
  /** The game's sponsorship, as the game screen read it. */
  sponsors?: GameSponsors
  /** The angles shown; all four by default. */
  ids?: string[]
  /** The moment the grid opens on. */
  atMs?: number
  /** What the game clock answers; refused (404) without it. */
  gameClock?: GameClock
  /** Angles' timelines, in place of the ones each is given here. */
  timelines?: Record<string, Array<[number, number]>>
  /** Leaves the players where they open, rather than twenty seconds in. */
  unmoved?: boolean
  /** What `playback` answers, in place of `playable`'s answer. */
  playback?: TeamStationClient['playback']
}): Promise<void> {
  await windowSize(options.width, options.height)
  const server = overlayServer()
  // b's frames are a minute and a half later than its start says, which only
  // its timeline knows.
  server.timelines.set('a', wallTimelineOf([[0, OVERLAY_T0]]))
  server.timelines.set('b', wallTimelineOf([[0, OVERLAY_T0 + 90_000]]))
  server.timelines.set('c', wallTimelineOf([[0, OVERLAY_T0]]))
  server.timelines.set('d', wallTimelineOf([[0, OVERLAY_T0]]))
  for (const [id, anchors] of Object.entries(options.timelines ?? {}))
    server.timelines.set(id, wallTimelineOf(anchors))
  server.steps.set('g1', options.steps ?? STEPS)
  const client = new TeamStationClient({
    baseUrl: '/api/v1',
    fetch: server.fetch
  })
  const gameClock = options.gameClock
  if (gameClock != null) client.gameClock = async () => gameClock
  client.playback =
    options.playback ??
    (options.playable === true
      ? async videoId => ({
          videoId,
          storage: 'spaces',
          url: `https://media.example.test/${videoId}/index.m3u8`,
          expiresAt: null,
          durationSec: 600,
          unavailable: false
        })
      : async () => await new Promise(() => undefined))
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const { Grid } = options
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Grid
          client={client}
          gameId={'gameId' in options ? options.gameId : 'g1'}
          sponsors={options.sponsors}
          videos={(options.ids ?? IDS).map(angle)}
          order={options.ids ?? IDS}
          audioId="b"
          atMs={options.atMs}
          zoomedId={null}
          onChange={() => undefined}
          onClose={() => undefined}
        />
      </ThemeProvider>
    )
  })
  await settle(60)
  if (options.unmoved === true) return
  // Twenty seconds into every angle: the heard one's frame is 110 s on the
  // wall by its own timeline.
  for (const video of document.querySelectorAll('video'))
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      value: 20
    })
  await settle()
  await layOutBoards(607, 247)
}

const overlays = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(
    '[data-testid="scoreboard-overlay"]'
  )
]

const px = (value: string): number => Number.parseFloat(value)

/** A drawn element's translate, as Reanimated writes it to its style. */
function translateOf(element: HTMLElement): { x: number; y: number } {
  const transform = element.style.transform
  const x = /translateX\((-?[\d.e+-]+)px\)/.exec(transform)
  const y = /translateY\((-?[\d.e+-]+)px\)/.exec(transform)
  return { x: x == null ? 0 : Number(x[1]), y: y == null ? 0 : Number(y[1]) }
}

/**
 * A mouse event on the grid's touch layer, after the pointer event Gesture
 * Handler's web path reads at the same point.
 */
async function touchAt(
  target: Element,
  type: 'down' | 'move' | 'up',
  x: number,
  y: number
): Promise<void> {
  const init = {
    bubbles: true,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === 'up' ? 0 : 1
  }
  await act(async () => {
    const pointer = new window.MouseEvent(`pointer${type}`, init)
    Object.defineProperty(pointer, 'pointerId', { value: 1 })
    Object.defineProperty(pointer, 'pointerType', { value: 'mouse' })
    target.dispatchEvent(pointer)
    target.dispatchEvent(
      new window.MouseEvent(
        type === 'move' ? 'mousemove' : `mouse${type}`,
        init
      )
    )
  })
}

/**
 * The tiles' box fills the window: JSDOM has no layout, and Gesture Handler
 * hears only a pointer inside its view.
 */
function fillWindow(element: HTMLElement): void {
  // Gesture Handler measures the detector's own box, which has none, as a
  // `DOMRect` of its children's: the window's, which the test page lacks.
  const scope = globalThis as { DOMRect?: typeof DOMRect }
  scope.DOMRect ??= window.DOMRect
  const { clientWidth: width, clientHeight: height } = document.documentElement
  const rect = new window.DOMRect(0, 0, width, height)
  element.getBoundingClientRect = () => rect
}

/** A drawn element's box, as its own style places it. */
function boxOf(element: HTMLElement): {
  x: number
  y: number
  w: number
  h: number
} {
  return {
    x: px(element.style.left),
    y: px(element.style.top),
    w: px(element.style.width),
    h: px(element.style.height)
  }
}

/** Each tile's box, by the player it holds. */
function tileBoxes(): Array<{ x: number; y: number; w: number; h: number }> {
  return [...document.querySelectorAll('video')].map(video => {
    let node = video.parentElement
    while (node?.style.top === '') node = node.parentElement
    if (node == null) throw new Error('A tile with no place')
    return boxOf(node)
  })
}

/** Whether any tile draws its angle's name: none does. */
function namesShown(): boolean {
  return [...document.querySelectorAll<HTMLElement>('div')].some(
    one =>
      one.childElementCount === 0 && (one.textContent ?? '').includes('Angle ')
  )
}

/** The board, where it is placed, and where its clip is. */
function placed(): {
  at: string | null
  board: ReturnType<typeof boxOf>
  clip: ReturnType<typeof boxOf>
} {
  const drawn = overlays()
  expect(drawn).length(1)
  return {
    at: drawn[0].getAttribute('data-at'),
    board: boxOf(drawn[0]),
    clip: boxOf(drawn[0].parentElement!)
  }
}

describe('the board over the phone’s grid (C5)', function () {
  afterEach(unmount)

  it('names each tile as a picture of its angle', async function () {
    await grid({ Grid: PhoneGrid, width: 402, height: 874 })
    const named = [...document.querySelectorAll('video')].map(video => {
      let node = video.parentElement
      while (node?.style.top === '') node = node.parentElement
      return node?.getAttribute('aria-label') ?? null
    })
    expect(named).length(4)
    for (const label of named) expect(label).match(/^Angle \S+ angle$/)
  })

  it('draws one board on the top of the screen, the stacked angles butted under it, upright', async function () {
    await grid({ Grid: PhoneGrid, width: 402, height: 874 })
    const { at, board } = placed()
    expect(at).equals(String(OVERLAY_T0 + 95_000))
    const layout = playerLayout({
      screen: { width: 402, height: 874 },
      safe: { x: 0, y: 0, w: 402, h: 874 },
      count: 4,
      aspect: 16 / 9,
      landscape: false,
      settings: SHOWN_OVERLAY,
      board: { width: 607, height: 247 },
      line: false
    })
    expect(board.x).closeTo(layout.board!.x, 0.01)
    expect(board.y).closeTo(0, 0.01)
    expect(board.h).closeTo(layout.board!.h, 0.01)
    const tiles = tileBoxes()
    expect(tiles).length(4)
    tiles.forEach((tile, index) => {
      expect(tile.y).closeTo(layout.tiles[index].y, 0.01)
      expect(tile.y).at.least(board.y + board.h + GAP - 0.01)
    })
  })

  it("draws one board over the top-left angle of four, sideways, where the node's setting puts it", async function () {
    await grid({ Grid: PhoneGrid, width: 874, height: 402 })
    const { board, clip } = placed()
    const [corner] = tileRects({ width: 874, height: 402, count: 4 })
    expect(clip.x).closeTo(corner.x, 0.01)
    expect(clip.y).closeTo(corner.y, 0.01)
    expect(clip.w).closeTo(corner.w, 0.01)
    expect(clip.h).closeTo(corner.h, 0.01)
    const landscape = { x: 0.01, y: 0.01, height: 0.15 }
    const expected = tileBoardRect(corner, landscape, {
      width: 607,
      height: 247
    })!
    expect(board.h).closeTo(expected.h, 0.01)
    expect(board.h).closeTo(0.15 * corner.h, 0.01)
    expect(tileBoxes()[0].y).closeTo(corner.y, 0.01)
    // No angle's name, over the board or anywhere, nor its sound marker.
    expect(namesShown()).equals(false)
    expect(document.body.textContent).not.includes('🔊')
  })

  it('has no band and no board without a game, or for a game with no steps', async function () {
    for (const options of [
      { gameId: undefined, steps: STEPS },
      { gameId: 'g1', steps: [] }
    ]) {
      await grid({ Grid: PhoneGrid, width: 402, height: 874, ...options })
      expect(overlays()).length(0)
      const [first] = tileRects({ width: 402, height: 874, count: 4 })
      expect(tileBoxes()[0].y).closeTo(first.y, 0.01)
      await unmount()
    }
  })

  for (const [width, height] of [
    [402, 874],
    [874, 402]
  ] as const)
    it(`keeps its notice on the angles, below the band, at ${width}×${height}`, async function () {
      // The test DOM's players neither play nor pause.
      const media = window.HTMLMediaElement.prototype
      const held = (['play', 'pause'] as const).map(
        name => [name, Object.getOwnPropertyDescriptor(media, name)!] as const
      )
      Object.defineProperty(media, 'play', {
        configurable: true,
        value: async () => undefined
      })
      Object.defineProperty(media, 'pause', {
        configurable: true,
        value: () => undefined
      })
      try {
        await grid({ Grid: PhoneGrid, width, height, playable: true })
        // Every angle has a picture up and nothing ahead of it, so the grid
        // waits for them to catch up, and says so.
        await act(async () => {
          for (const video of document.querySelectorAll('video')) {
            for (const [name, value] of [
              ['readyState', 4],
              ['buffered', { length: 0, start: () => 0, end: () => 0 }]
            ] as const)
              Object.defineProperty(video, name, { configurable: true, value })
            video.dispatchEvent(new window.Event('loadedmetadata'))
            video.dispatchEvent(new window.Event('loadeddata'))
          }
        })
        await settle(1500)
        await layOutBoards(607, 247)
        // The outermost element holding just the words: the notice's box.
        const findNotice = (): HTMLElement | undefined =>
          [...document.querySelectorAll('div')].find(
            node => node.textContent === lstrings.angles_waiting
          )
        // It fades in over the pictures (`FADE_IN`, 160 ms; Reanimated's
        // entering, a keyframe animation on the web), as the tiles' does.
        // Reanimated writes that animation on the frame after the notice
        // mounts, so a loaded machine can still be a frame short of it here.
        for (
          let waited = 0;
          waited < 1000 && findNotice()?.style.animationDuration !== '0.16s';
          waited += 20
        )
          await settle(20)
        const notice = findNotice()
        if (notice == null) throw new Error('No notice of waiting')
        expect(notice.style.animationDuration).equals('0.16s')
        const { board } = placed()
        if (width > height) {
          // Sideways the band is over the angles, and the notice at their top.
          expect(px(notice.style.top)).lessThan(board.y + board.h)
        } else {
          expect(px(notice.style.top)).greaterThan(board.y + board.h)
        }
      } finally {
        for (const [name, descriptor] of held)
          Object.defineProperty(media, name, descriptor)
      }
    })
})

describe('the phone’s grid on the game clock (M4)', function () {
  afterEach(unmount)

  const T0 = OVERLAY_T0
  /** The game starts a minute after a's first picture; b, later, has a hole. */
  const clock: GameClock = {
    zeroMs: T0 + 60_000,
    firstPictureMs: T0,
    angles: [
      {
        videoId: 'a',
        label: 'Angle a',
        spans: [[T0, T0 + 600_000]],
        source: 'sei',
        confidence: 'frame',
        live: false,
        throughMs: 600_000,
        unplaceable: false
      },
      {
        videoId: 'b',
        label: 'Angle b',
        spans: [
          [T0 + 90_000, T0 + 190_000],
          [T0 + 198_000, T0 + 698_000]
        ],
        source: 'sei',
        confidence: 'frame',
        live: false,
        throughMs: 600_000,
        unplaceable: false
      }
    ],
    live: false
  }

  /** The phone's grid on b alone at `atMs`, its player opened. */
  const lateAngle = async (atMs: number): Promise<HTMLElement> => {
    await grid({
      Grid: PhoneGrid,
      width: 402,
      height: 874,
      playable: true,
      ids: ['b'],
      atMs,
      gameClock: clock,
      // b placed 90 s in, its camera away 8 s after 100 s.
      timelines: {
        b: [
          [0, T0 + 90_000],
          [100_000, T0 + 198_000]
        ]
      },
      unmoved: true
    })
    const [video] = document.querySelectorAll('video')
    await act(async () => {
      Object.defineProperty(video, 'readyState', {
        configurable: true,
        value: 1
      })
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await settle(60)
    let tile: HTMLElement | null = video.parentElement
    while (
      tile != null &&
      tile.querySelector('[data-testid="parkedNotice"]') == null
    )
      tile = tile.parentElement
    return tile ?? video.parentElement!
  }
  const notice = (tile: HTMLElement): string | null =>
    tile.querySelector('[data-testid="parkedNotice"]')?.textContent ?? null

  // The test DOM's players neither play nor pause.
  const media = window.HTMLMediaElement.prototype
  let held: Array<readonly [string, PropertyDescriptor]> = []
  beforeEach(function () {
    held = (['play', 'pause'] as const).map(
      name => [name, Object.getOwnPropertyDescriptor(media, name)!] as const
    )
    Object.defineProperty(media, 'play', {
      configurable: true,
      value: async () => undefined
    })
    Object.defineProperty(media, 'pause', {
      configurable: true,
      value: () => undefined
    })
  })
  afterEach(function () {
    for (const [name, descriptor] of held)
      Object.defineProperty(media, name, descriptor)
  })

  it('reads the clock from the game’s start with only the late angle on screen', async function () {
    await lateAngle(T0 + 120_000)
    const label = document.querySelector('[data-testid="gameClockLabel"]')
    // A minute after the game's start, though half a minute into b.
    expect(label?.textContent).equals('0:01:00')
    // The window's end, from the game's start: b's last picture.
    expect(document.body.textContent).includes('0:10:38')
    expect(document.querySelectorAll('[data-testid="trackStrip-b"]')).lengthOf(
      2
    )
  })

  it('shows the hole notice on a tile in its own hole', async function () {
    expect(notice(await lateAngle(T0 + 193_000))).equals(lstrings.angles_hole)
  })

  it('shows the notice as before a tile’s start and after its end', async function () {
    expect(notice(await lateAngle(T0 + 30_000))).equals(
      lstrings.angles_not_recording_yet
    )
    await unmount()
    expect(notice(await lateAngle(T0 + 699_000))).equals(
      lstrings.angles_stopped
    )
  })

  describe('with its motion', function () {
    normalMotion()

    it('cross-fades a tile’s notice when its words change while it is up', async function () {
      let answer:
        | ((found: Awaited<ReturnType<TeamStationClient['playback']>>) => void)
        | undefined
      let frames: FrameClock | undefined
      try {
        // In b's first span, its address not yet answered: the loading words.
        await grid({
          Grid: PhoneGrid,
          width: 402,
          height: 874,
          ids: ['b'],
          atMs: T0 + 120_000,
          gameClock: clock,
          unmoved: true,
          playback: async () =>
            await new Promise(resolve => {
              answer = resolve
            })
        })
        const up = document.querySelector<HTMLElement>(
          '[data-testid="parkedNotice"]'
        )!
        const before = up.textContent ?? ''
        expect(before).not.equals('')
        expect(before).not.equals(lstrings.game_video_unavailable)
        await opacityUntil(up, 1, 2000)
        expect(opacityOf(up)).equals(1)
        // The server has no copy to play: the words change, the notice stays.
        frames = installFrameClock(performance.now())
        await act(async () => {
          answer!({
            videoId: 'b',
            storage: 'spaces',
            url: null,
            expiresAt: null,
            durationSec: 600,
            unavailable: true
          })
        })
        await settle(60)
        expect(
          document.querySelector('[data-testid="parkedNotice"]'),
          'the same notice'
        ).equals(up)
        expect(up.textContent).equals(lstrings.game_video_unavailable)
        expect(opacityOf(up)).equals(1)
        const wordsOf = (scope: ParentNode, text: string): HTMLElement =>
          [...scope.querySelectorAll<HTMLElement>('div')].find(
            node => node.textContent === text && node.children.length === 0
          )!
        const now = wordsOf(up, lstrings.game_video_unavailable)
        const old = wordsOf(document, before)
        expect(up.contains(old)).equals(false)
        expect(opacityOf(now), 'the new words, as they arrive').equals(0)
        expect(opacityOf(old), 'the old words, as they start to go').equals(1)
        const { seen: going, gone } = await opacityByFrame(old, frames, 14)
        expectFadeToward([1, ...going], 1, 0)
        expect(gone).equals(true)
        // The new words' fade in is the longer (160 ms to 120 ms).
        await act(async () => {
          frames!.advance(64)
        })
        expect(opacityOf(now)).equals(1)
        expect(opacityOf(up)).equals(1)
      } finally {
        frames?.restore()
      }
    })
  })

  describe('with its motion', function () {
    normalMotion()

    it('fades a tile’s notice in from nothing, and out before it goes once its picture is there', async function () {
      const arrival = watchArrival('[data-testid="parkedNotice"]')
      let frames: FrameClock | undefined
      try {
        // In b's first span, before its player has a picture.
        await grid({
          Grid: PhoneGrid,
          width: 402,
          height: 874,
          playable: true,
          ids: ['b'],
          atMs: T0 + 120_000,
          gameClock: clock,
          timelines: {
            b: [
              [0, T0 + 90_000],
              [100_000, T0 + 198_000]
            ]
          },
          unmoved: true
        })
        const notice = arrival.node()!
        expect(arrival.opacity(), 'as it arrives').equals(0)
        const rising = await opacityUntil(notice, 1, 2000)
        expectFadeToward([0, ...rising], 0, 1, false)
        expect(opacityOf(notice)).equals(1)
        // The picture arrives: the notice is gone at once for what reads it,
        // and fades from the tile frame by frame.
        frames = installFrameClock()
        const [video] = document.querySelectorAll('video')
        await act(async () => {
          for (const [name, value] of [
            ['readyState', 4],
            ['buffered', { length: 1, start: () => 0, end: () => 600 }]
          ] as const)
            Object.defineProperty(video, name, { configurable: true, value })
          video.dispatchEvent(new window.Event('loadedmetadata'))
          video.dispatchEvent(new window.Event('loadeddata'))
        })
        expect(document.querySelector('[data-testid="parkedNotice"]')).equals(
          null
        )
        expect(notice.isConnected).equals(true)
        const { seen, gone } = await opacityByFrame(notice, frames, 14)
        expectFadeToward([1, ...seen], 1, 0)
        expect(gone).equals(true)
      } finally {
        arrival.stop()
        frames?.restore()
      }
    })
  })
})

describe('the phone’s grid and the browser’s place the board alike (U39)', function () {
  afterEach(unmount)

  for (const [width, height] of [
    [402, 874],
    [874, 402],
    [1280, 720]
  ]) {
    it(`at ${width}×${height}`, async function () {
      await grid({ Grid: BrowserGrid, width, height })
      const browser = { ...placed(), tiles: tileBoxes() }
      await unmount()
      await grid({ Grid: PhoneGrid, width, height })
      const phone = { ...placed(), tiles: tileBoxes() }
      expect(phone.at).equals(browser.at)
      for (const key of ['x', 'y', 'w', 'h'] as const) {
        expect(phone.board[key]).closeTo(browser.board[key], 0.01)
      }
      if (width > height) {
        for (const key of ['x', 'y', 'w', 'h'] as const)
          expect(phone.clip[key]).closeTo(browser.clip[key], 0.01)
      }
      phone.tiles.forEach((tile, index) => {
        for (const key of ['x', 'y', 'w', 'h'] as const)
          expect(tile[key]).closeTo(browser.tiles[index][key], 0.01)
      })
    })
  }
})

describe('leaving either grid says where it had got to (U12)', function () {
  afterEach(unmount)

  for (const [name, Grid] of [
    ['browser', BrowserGrid],
    ['phone', PhoneGrid]
  ] as const) {
    it(`in the ${name}'s`, async function () {
      const server = overlayServer()
      const client = new TeamStationClient({
        baseUrl: '/api/v1',
        fetch: server.fetch
      })
      client.playback = async () => await new Promise(() => undefined)
      const closed: Array<number | null> = []
      const at = OVERLAY_T0 + 65_000
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <Grid
              client={client}
              gameId="g1"
              videos={IDS.map(angle)}
              order={['a']}
              audioId="a"
              zoomedId={null}
              atMs={at}
              onChange={() => undefined}
              onClose={atWallMs => {
                closed.push(atWallMs)
              }}
            />
          </ThemeProvider>
        )
      })
      await settle()
      const exit = document.querySelector<HTMLElement>(
        `[aria-label="${lstrings.angles_close}"]`
      )!
      await act(async () => {
        exit.dispatchEvent(
          new window.MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
            buttons: 1
          })
        )
      })
      await settle(2100)
      expect(exit.parentElement?.style.opacity).equals('1')
      await act(async () => {
        exit.dispatchEvent(
          new window.MouseEvent('mouseup', {
            bubbles: true,
            button: 0,
            buttons: 0
          })
        )
        exit.click()
      })
      // The phone's sheet slides away first, then says.
      if (name === 'phone') await settle(400)
      expect(closed).deep.equals([at])
      // The phone's Back button, which its full-screen sheet is told of: on a
      // sheet of its own, as one closed by the ✕ is gone.
      if (name === 'phone') {
        await unmount()
        const again = document.createElement('div')
        document.body.appendChild(again)
        root = createRoot(again)
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <Grid
                client={client}
                gameId="g1"
                videos={IDS.map(angle)}
                order={['a']}
                audioId="a"
                zoomedId={null}
                atMs={at}
                onChange={() => undefined}
                onClose={atWallMs => {
                  closed.push(atWallMs)
                }}
              />
            </ThemeProvider>
          )
        })
        await settle()
        // The sheet hears it once its slide-in has ended, which the test DOM
        // does not run: the end is sent to the sheet's own element.
        let sheet: Element = document.querySelector(
          `[aria-label="${lstrings.angles_close}"]`
        )!
        while (sheet.parentElement?.parentElement !== document.body)
          sheet = sheet.parentElement!
        await act(async () => {
          // Under its WebKit name where the DOM has no AnimationEvent.
          for (const type of ['animationend', 'webkitAnimationEnd'])
            sheet.dispatchEvent(new window.Event(type, { bubbles: true }))
        })
        await act(async () => {
          document.dispatchEvent(
            new window.KeyboardEvent('keyup', { key: 'Escape' })
          )
        })
        await settle(400)
        expect(closed).deep.equals([at, at])
      }
    })
  }
})

describe("the phone's full screen is a sheet that a downward swipe closes (U9)", function () {
  const systemMotion = tileMotion.reduced
  let reduced = false
  beforeEach(() => {
    reduced = false
    tileMotion.reduced = () => reduced
  })
  afterEach(async () => {
    tileMotion.reduced = systemMotion
    await unmount()
  })

  /** The sheet's offset down the screen, and its opacity, as drawn. */
  const drawn = (): { y: number; opacity: number } => {
    const view = document.querySelector<HTMLElement>(
      '[data-testid="sheet-grabber"]'
    )!.parentElement!
    return {
      y: translateOf(view).y,
      opacity: view.style.opacity === '' ? 1 : Number(view.style.opacity)
    }
  }
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  /** Each 20 ms until `ms`, what `read` gives. */
  const sample = async <T,>(ms: number, read: () => T): Promise<T[]> => {
    const seen: T[] = []
    for (let at = 0; at < ms; at += 20) {
      await wait(20)
      seen.push(read())
    }
    return seen
  }

  async function sheet(endAtMs?: number): Promise<{
    closed: Array<number | null>
    playing: boolean[]
    commits: () => number
    layer: Element
    drag: (from: [number, number], to: [number, number]) => Promise<void>
    mouse: (
      type: string,
      x: number,
      y: number,
      buttons: number
    ) => Promise<void>
  }> {
    await windowSize(402, 874)
    const server = overlayServer()
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    client.playback = async () => await new Promise(() => undefined)
    const closed: Array<number | null> = []
    const playing: boolean[] = []
    let commits = 0
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Profiler
            id="sheet"
            onRender={() => {
              commits++
            }}
          >
            <PhoneGrid
              client={client}
              gameId="g1"
              videos={IDS.map(angle)}
              order={['a', 'b']}
              audioId="a"
              zoomedId={null}
              atMs={OVERLAY_T0 + 120_000}
              endAtMs={endAtMs}
              onChange={() => undefined}
              onClose={(atWallMs, wasPlaying) => {
                closed.push(atWallMs)
                playing.push(wasPlaying)
              }}
            />
          </Profiler>
        </ThemeProvider>
      )
    })
    await settle()
    const layer = document.querySelector<HTMLElement>(
      '[data-testid="grid-touches"]'
    )!
    fillWindow(layer.parentElement!)
    const mouse = async (
      type: string,
      x: number,
      y: number,
      _buttons: number
    ): Promise<void> => {
      const kind = type.replace(/^mouse/, '')
      await touchAt(layer, kind as 'down' | 'move' | 'up', x, y)
    }
    const drag = async (
      from: [number, number],
      to: [number, number]
    ): Promise<void> => {
      await mouse('mousedown', from[0], from[1], 1)
      const steps = 6
      for (let step = 1; step <= steps; step++) {
        await mouse(
          'mousemove',
          from[0] + ((to[0] - from[0]) * step) / steps,
          from[1] + ((to[1] - from[1]) * step) / steps,
          1
        )
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 40))
        })
      }
      await mouse('mouseup', to[0], to[1], 0)
    }
    return { closed, playing, commits: () => commits, layer, drag, mouse }
  }

  it('has a grabber in the top inset that is not one of the controls', async function () {
    await sheet()
    const grabber = document.querySelector<HTMLElement>(
      '[data-testid="sheet-grabber"]'
    )!
    expect(grabber.getAttribute('aria-label')).equals(
      lstrings.angles_swipe_to_close
    )
    // At the very top, centred: with no inset here, over the pictures' top
    // edge; under a status bar or a notch, in the band above them.
    expect(px(grabber.style.top)).at.most(6)
    expect(px(grabber.style.left)).equals(402 / 2 - 18)
    // The sheet's own, outside the layer the video controls are drawn in.
    const exit = document.querySelector(
      `[aria-label="${lstrings.angles_close}"]`
    )!
    expect(grabber.contains(exit)).equals(false)
    expect(grabber.parentElement!.contains(exit)).equals(true)
  })

  it('follows a pull down at once, with no render', async function () {
    this.timeout(8000)
    const { commits, mouse } = await sheet()
    // The sheet takes the finger at the first move that is its own, and
    // follows it from there.
    await mouse('mousedown', 200, 300, 1)
    await mouse('mousemove', 200, 330, 1)
    await wait(40)
    const before = commits()
    await mouse('mousemove', 202, 390, 1)
    await wait(20)
    expect(drawn().y).equals(60)
    expect(commits()).equals(before)
    await mouse('mouseup', 202, 390, 0)
  })

  it('closes on a pull a quarter of the screen down, from the pictures, easing off the bottom edge', async function () {
    this.timeout(8000)
    const { closed, playing, drag } = await sheet()
    await drag([200, 300], [205, 600])
    // The release's own value may still show before the first eased frame.
    // Followed from the first move it took, 50 px down.
    const released = drawn().y
    expect(released).at.least(250)
    const seen = await sample(300, () => ({
      y: drawn().y,
      closed: closed.length
    }))
    expect(seen[0].y).greaterThan(released)
    expect(seen[0].y).lessThan(874)
    for (const [index, one] of seen.entries()) {
      expect(one.y).at.most(874)
      if (index > 0) expect(one.y).at.least(seen[index - 1].y)
      // The screen hears of it only once the sheet has gone.
      if (one.closed > 0) expect(one.y).closeTo(874, 0.5)
    }
    expect(closed).length(1)
    expect(playing).length(1)
    const reached = seen.findIndex(one => one.y >= 873.5)
    expect(reached).within(0, 12)
  })

  it("slides away at a highlight's end, saying it stopped there", async function () {
    this.timeout(8000)
    // An end the grid has already reached.
    const { closed, playing } = await sheet(OVERLAY_T0 + 119_000)
    await settle(600)
    expect(closed).length(1)
    expect(playing).deep.equals([false])
  })

  it('eases back on a short slow pull, and stays up', async function () {
    this.timeout(8000)
    const { closed, drag } = await sheet()
    await drag([200, 300], [200, 360])
    expect(drawn().y).at.most(60)
    const seen = await sample(260, () => drawn().y)
    expect(seen[0]).greaterThan(0)
    expect(seen[0]).lessThan(60)
    for (const [index, y] of seen.entries()) {
      // Never above its place: no bounce.
      expect(y).at.least(0)
      if (index > 0) expect(y).at.most(seen[index - 1])
    }
    expect(seen.at(-1)).equals(0)
    await settle(200)
    expect(closed).deep.equals([])
  })

  it('with Reduce Motion, fades out where a committed pull let go, and dips back on a short one', async function () {
    this.timeout(8000)
    reduced = true
    const committed = await sheet()
    await committed.drag([200, 300], [205, 600])
    const seen = await sample(300, drawn)
    expect(seen.some(one => one.opacity < 1)).equals(true)
    for (const one of seen) expect(one.y).equals(250)
    expect(committed.closed).length(1)
    await unmount()

    const short = await sheet()
    await short.drag([200, 300], [200, 360])
    const back = await sample(300, drawn)
    // A busy machine's frames come late: it is watched until it is whole again.
    for (let more = 0; more < 100 && back.at(-1)!.opacity < 1; more++)
      back.push(...(await sample(20, drawn)))
    expect(back.some(one => one.opacity < 1)).equals(true)
    expect(back.at(-1)).deep.equals({ y: 0, opacity: 1 })
    expect(short.closed).deep.equals([])
  })

  it('keeps a scrub already under way from being taken for a swipe', async function () {
    this.timeout(8000)
    const { closed, mouse } = await sheet()
    const boxes = tileBoxes()
    const bottom = Math.max(...boxes.map(box => box.y + box.h))
    const top = Math.min(...boxes.map(box => box.y))
    const row = bottom - (bottom - top) * 0.1
    // Sideways first, on the bottom row: a scrub, which keeps its finger
    // when it then goes down.
    await mouse('mousedown', 100, row, 1)
    for (const x of [130, 160, 200]) await mouse('mousemove', x, row, 1)
    for (const y of [row + 100, row + 300]) await mouse('mousemove', 200, y, 1)
    await mouse('mouseup', 200, row + 300, 0)
    await settle(400)
    expect(closed).deep.equals([])
  })
})

describe('a press on either grid: a tap, a scrub, a hold that picks a tile up (U14)', function () {
  afterEach(unmount)

  /** Where the bar says the take is, in seconds. */
  const playhead = (): number =>
    Number(
      document
        .querySelector('[aria-label="Position in the game"]')!
        .getAttribute('aria-valuenow')
    )
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  /** The browser's pointers on one element, or the phone's touches. */
  type Press = (
    target: Element,
    type: 'down' | 'move' | 'up',
    x: number,
    y: number
  ) => Promise<void>
  const pointer: Press = async (target, type, x, y) => {
    const event = new window.MouseEvent(`pointer${type}`, {
      bubbles: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === 'up' ? 0 : 1
    })
    Object.defineProperty(event, 'pointerId', { value: 7 })
    Object.defineProperty(event, 'pointerType', { value: 'touch' })
    await act(async () => {
      target.dispatchEvent(event)
    })
  }
  const touch: Press = async (target, type, x, y) => {
    await act(async () => {
      target.dispatchEvent(
        new window.MouseEvent(type === 'move' ? 'mousemove' : `mouse${type}`, {
          bubbles: true,
          clientX: x,
          clientY: y,
          button: 0,
          buttons: type === 'up' ? 0 : 1
        })
      )
    })
  }

  for (const [name, Grid, press] of [
    ['browser', BrowserGrid, pointer],
    ['phone', PhoneGrid, touch]
  ] as const) {
    it(`in the ${name}'s`, async function () {
      this.timeout(10_000)
      const [width, height] = [402, 874]
      await windowSize(width, height)
      const server = overlayServer()
      const client = new TeamStationClient({
        baseUrl: '/api/v1',
        fetch: server.fetch
      })
      client.playback = async () => await new Promise(() => undefined)
      const orders: string[][] = []
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <Grid
              client={client}
              gameId="g1"
              videos={IDS.map(angle)}
              order={['a', 'b']}
              audioId="a"
              zoomedId={null}
              atMs={OVERLAY_T0 + 120_000}
              onChange={next => {
                if (next.order != null) orders.push(next.order)
              }}
              onClose={() => undefined}
            />
          </ThemeProvider>
        )
      })
      await settle()
      const tileLayer = (index: number): Element =>
        name === 'browser'
          ? document.querySelectorAll('div[style*="cursor: grab"]')[index]
          : document.querySelector('[data-testid="grid-touches"]')!
      const margin =
        name === 'browser'
          ? document.querySelector('div[style*="z-index: 0"]')!
          : document.querySelector('[data-testid="grid-touches"]')!
      // Upright, the tiles stack: the first is the top one.
      const tiles = [...document.querySelectorAll('video')].map(video => {
        const style = video.parentElement!.style
        return {
          x: Number.parseFloat(style.left),
          y: Number.parseFloat(style.top),
          width: Number.parseFloat(style.width),
          height: Number.parseFloat(style.height)
        }
      })
      expect(playhead()).equals(120)

      // The press grid is on the block of videos: the stack, top to bottom.
      const top = Math.min(...tiles.map(tile => tile.y))
      const bottom = Math.max(...tiles.map(tile => tile.y + tile.height))
      const middle = (top + bottom) / 2
      // A tap on its middle right skips on.
      await press(margin, 'down', width * 0.9, middle)
      await press(margin, 'up', width * 0.9, middle)
      expect(playhead()).equals(130)

      // A sideways drag across the middle moves nothing.
      await press(margin, 'down', width * 0.5, middle)
      await press(margin, 'move', width * 0.75, middle)
      await wait(50)
      await press(margin, 'up', width * 0.75, middle)
      expect(playhead()).equals(130)

      // On the bottom row it scrubs, to where the finger is along the line —
      // the block's width until the bar has said where its track is.
      const row = bottom - (bottom - top) * 0.1
      await press(margin, 'down', width * 0.5, row)
      await press(margin, 'move', width * 0.75, row)
      await wait(50)
      await press(margin, 'up', width * 0.75, row)
      // Three quarters of a ten-minute take.
      expect(playhead()).closeTo(600 * 0.75, 1)

      // Held still on the first tile for half a second, it is picked up, and
      // dropped on the second it swaps with it.
      const first = tiles[0]
      const from = [first.x + first.width * 0.1, first.y + first.height * 0.5]
      const jump = tiles[1].y - first.y
      await press(tileLayer(0), 'down', from[0], from[1])
      await wait(600)
      await press(tileLayer(0), 'move', from[0], from[1] + jump)
      await press(tileLayer(0), 'up', from[0], from[1] + jump)
      expect(orders).deep.equals([['b', 'a']])
    })
  }
})

describe("a held drag on the phone's grid: the tile follows the finger, and every tile eases to its slot (U14)", function () {
  const systemMotion = tileMotion.reduced
  let clock: FrameClock | undefined
  afterEach(async () => {
    clock?.restore()
    clock = undefined
    tileMotion.reduced = systemMotion
    await unmount()
  })

  const WIDTH = 402
  const HEIGHT = 874

  /** A tile, by its angle. */
  const tile = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[aria-label="Angle ${id} angle"]`)!
  /** Where a tile's box is drawn, and its translate. */
  const at = (
    id: string
  ): { x: number; y: number; dx: number; dy: number; z: string; o: number } => {
    const element = tile(id)
    const { x, y } = translateOf(element)
    return {
      x: px(element.style.left),
      y: px(element.style.top),
      dx: x,
      dy: y,
      z: element.style.zIndex,
      o: element.style.opacity === '' ? 1 : Number(element.style.opacity)
    }
  }
  /** A tile drawn as `want` says, within a hundredth of a pixel. */
  const drawnNear = (
    id: string,
    want: Partial<ReturnType<typeof at>>
  ): void => {
    const drawn = at(id)
    for (const [key, value] of Object.entries(want)) {
      const actual = drawn[key as keyof typeof drawn]
      if (typeof value === 'number') expect(actual, key).closeTo(value, 0.01)
      else expect(actual, key).equals(value)
    }
  }
  const armedBorder = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="tile-armed"]')
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  /** Runs `ms` of animation frames on the test's clock. */
  const frames = async (ms: number): Promise<void> => {
    await act(async () => {
      clock!.advance(ms)
    })
  }
  /** One frame at a time, up to `most`, until `done`. */
  const framesUntil = async (done: () => boolean, most = 6): Promise<void> => {
    for (let frame = 0; frame < most && !done(); frame++) await frames(16)
    expect(done()).equals(true)
  }

  async function grid(reduced = false): Promise<{
    orders: string[][]
    commits: () => number
    slots: Array<{ x: number; y: number; w: number; h: number }>
    press: (type: 'down' | 'move' | 'up', x: number, y: number) => Promise<void>
  }> {
    tileMotion.reduced = () => reduced
    await windowSize(WIDTH, HEIGHT)
    const server = overlayServer()
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    client.playback = async () => await new Promise(() => undefined)
    const orders: string[][] = []
    let commits = 0
    function Sheet(): React.ReactElement {
      const [order, setOrder] = useState(IDS)
      return (
        <Profiler
          id="sheet"
          onRender={() => {
            commits++
          }}
        >
          <PhoneGrid
            client={client}
            gameId="g1"
            videos={IDS.map(angle)}
            order={order}
            audioId="a"
            zoomedId={null}
            atMs={OVERLAY_T0 + 120_000}
            onChange={next => {
              if (next.order == null) return
              orders.push(next.order)
              setOrder(next.order)
            }}
            onClose={() => undefined}
          />
        </Profiler>
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Sheet />
        </ThemeProvider>
      )
    })
    await settle()
    const layer = document.querySelector<HTMLElement>(
      '[data-testid="grid-touches"]'
    )!
    fillWindow(layer.parentElement!)
    const slots = IDS.map(id => {
      const { x, y } = at(id)
      return { x, y, w: px(tile(id).style.width), h: px(tile(id).style.height) }
    })
    clock = installFrameClock(performance.now())
    return {
      orders,
      commits: () => commits,
      slots,
      press: async (type, x, y) => {
        await touchAt(layer, type, x, y)
      }
    }
  }

  /** Shows the controls, then holds the first tile until it is picked up. */
  async function pickUp(
    press: (
      type: 'down' | 'move' | 'up',
      x: number,
      y: number
    ) => Promise<void>,
    from: { x: number; y: number }
  ): Promise<void> {
    // A touch with the controls hidden only reveals them.
    await press('down', from.x, from.y)
    await press('up', from.x, from.y)
    await press('down', from.x, from.y)
    await wait(600)
    await frames(16)
    expect(armedBorder()).not.equals(null)
  }

  it('carries the tile under the finger, slides the one it displaces, and settles it in its new slot', async function () {
    this.timeout(10_000)
    const { orders, commits, slots, press } = await grid()
    const from = {
      x: slots[0].x + slots[0].w * 0.1,
      y: slots[0].y + slots[0].h * 0.5
    }
    const jump = slots[1].y - slots[0].y
    await pickUp(press, from)
    // The border fades in over 160 ms (Reanimated's entering, a keyframe
    // animation on the web).
    await frames(16)
    expect(armedBorder()!.style.animationDuration).equals('0.16s')

    // The first carried move: the tile is under the finger at once, raised.
    await press('move', from.x + 30, from.y)
    await frames(16)
    drawnNear('a', { dx: 30, dy: 0, z: '2' })
    // Moves inside its own slot are the gesture's, not renders.
    const before = commits()
    for (const step of [35, 40, 45, 50, 55, 60]) {
      await press('move', from.x + step, from.y)
    }
    await frames(16)
    expect(commits() - before).at.most(1)
    drawnNear('a', { dx: 60, dy: 0 })

    // Into the second slot: b slides up from where it was drawn.
    await press('move', from.x + 60, from.y + jump * 0.75)
    await framesUntil(() => at('b').y === slots[0].y)
    const sliding = at('b')
    expect(sliding.dy).greaterThan(0)
    expect(sliding.y + sliding.dy).closeTo(slots[1].y, 2)
    drawnNear('a', { dx: 60, z: '2' })
    expect(at('a').dy).closeTo(jump * 0.75, 0.5)
    await frames(250)
    drawnNear('b', { x: slots[0].x, y: slots[0].y, dx: 0, dy: 0 })

    // Let go there: the order is swapped, and a eases from the finger.
    await press('up', from.x + 60, from.y + jump * 0.75)
    expect(orders).deep.equals([['b', 'a', 'c', 'd']])
    await framesUntil(() => at('a').y === slots[1].y)
    const settling = at('a')
    expect(settling.dy).lessThan(0)
    expect(settling.x + settling.dx).closeTo(slots[0].x + 60, 2)
    expect(settling.y + settling.dy).closeTo(slots[0].y + jump * 0.75, 2)
    expect(settling.z).equals('2')
    let last = settling.dy
    for (let frame = 0; frame < 4; frame++) {
      await frames(16)
      expect(at('a').dy).at.least(last)
      expect(at('a').dy).at.most(0)
      last = at('a').dy
    }
    await frames(250)
    drawnNear('a', {
      x: slots[1].x,
      y: slots[1].y,
      dx: 0,
      dy: 0,
      z: '1'
    })
    drawnNear('b', { y: slots[0].y, dx: 0, dy: 0 })
    await wait(200)
    expect(armedBorder()).equals(null)
  })

  it('eases both tiles home on a let-go that goes nowhere', async function () {
    this.timeout(10_000)
    const { orders, slots, press } = await grid()
    const from = {
      x: slots[0].x + slots[0].w * 0.1,
      y: slots[0].y + slots[0].h * 0.5
    }
    const jump = slots[1].y - slots[0].y
    await pickUp(press, from)
    await press('move', from.x + 30, from.y)
    await press('move', from.x + 30, from.y + jump * 0.75)
    await frames(250)
    expect(at('b').y).equals(slots[0].y)
    await press('move', from.x + 20, from.y + 10)
    await press('up', from.x + 20, from.y + 10)
    expect(orders).deep.equals([])
    await framesUntil(() => at('b').y === slots[1].y)
    expect(at('b').dy).lessThan(0)
    await frames(250)
    drawnNear('b', { y: slots[1].y, dx: 0, dy: 0 })
    drawnNear('a', {
      x: slots[0].x,
      y: slots[0].y,
      dx: 0,
      dy: 0,
      z: '1'
    })
  })

  it('leaves a tile picked up and let go with no move where it was', async function () {
    this.timeout(10_000)
    const { orders, slots, press } = await grid()
    const from = {
      x: slots[0].x + slots[0].w * 0.1,
      y: slots[0].y + slots[0].h * 0.5
    }
    await pickUp(press, from)
    await press('up', from.x, from.y)
    await frames(250)
    expect(orders).deep.equals([])
    drawnNear('a', { y: slots[0].y, dx: 0, dy: 0 })
  })

  it('carries a tile held still past the hold and then moved down, and leaves the sheet where it is', async function () {
    this.timeout(10_000)
    const { orders, slots, press } = await grid()
    const sheetY = (): number =>
      translateOf(
        document.querySelector<HTMLElement>('[data-testid="sheet-grabber"]')!
          .parentElement!
      ).y
    const from = {
      x: slots[0].x + slots[0].w * 0.1,
      y: slots[0].y + slots[0].h * 0.5
    }
    const jump = slots[1].y - slots[0].y
    // Held 600 ms still: picked up.
    await pickUp(press, from)
    // Then straight down, the way the sheet's pull goes, past its slop.
    for (const step of [10, 30, 60, 100]) {
      await press('move', from.x, from.y + step)
      await frames(16)
      expect(sheetY(), `sheet at ${step} px`).equals(0)
    }
    expect(armedBorder()).not.equals(null)
    drawnNear('a', { dx: 0, dy: 100, z: '2' })
    await press('move', from.x, from.y + jump * 0.75)
    await frames(250)
    expect(sheetY()).equals(0)
    await press('up', from.x, from.y + jump * 0.75)
    expect(orders).deep.equals([['b', 'a', 'c', 'd']])
    await frames(250)
    expect(sheetY()).equals(0)
  })

  it('with Reduce Motion, fades a displaced tile and the tile let go into their slots', async function () {
    this.timeout(10_000)
    const { orders, slots, press } = await grid(true)
    const from = {
      x: slots[0].x + slots[0].w * 0.1,
      y: slots[0].y + slots[0].h * 0.5
    }
    const jump = slots[1].y - slots[0].y
    await pickUp(press, from)
    await press('move', from.x + 30, from.y)
    await press('move', from.x + 30, from.y + jump * 0.75)
    const crossing: number[] = []
    for (let frame = 0; frame < 19; frame++) {
      await frames(16)
      crossing.push(at('b').o)
      drawnNear('b', { dx: 0, dy: 0 })
    }
    expect(Math.min(...crossing)).lessThan(1)
    drawnNear('b', { y: slots[0].y, o: 1 })

    await press('up', from.x + 30, from.y + jump * 0.75)
    expect(orders).deep.equals([['b', 'a', 'c', 'd']])
    const letGo: number[] = []
    for (let frame = 0; frame < 19; frame++) {
      await frames(16)
      letGo.push(at('a').o)
    }
    expect(Math.min(...letGo)).lessThan(1)
    drawnNear('a', {
      x: slots[1].x,
      y: slots[1].y,
      dx: 0,
      dy: 0,
      o: 1
    })
  })
})

describe('U19 the sponsor logo on every phone tile', function () {
  afterEach(unmount)

  const placement = (side: number): LogoPlacement => ({
    side,
    top: 0.05,
    maxWidth: 0.25,
    maxHeight: 0.25
  })
  const sponsored: GameSponsors = {
    leagueId: 'lea_al',
    logo: { url: 'https://cdn.example.test/logo.png', width: 480, height: 120 },
    reels: [],
    overlay: {
      logo: {
        single: placement(0.01),
        grid: placement(0.02),
        tv: placement(0.03),
        portrait: placement(0.04)
      },
      reel: defaultSponsorSettings.reel
    }
  }
  const logos = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="sponsor-logo"]')
  ]
  const expectPlaced = (expected: LogoPlacement): void => {
    const tiles = tileBoxes()
    const drawn = logos()
    expect(drawn).length(tiles.length)
    drawn.forEach((logo, index) => {
      const rect = logoRect(
        { x: 0, y: 0, w: tiles[index].w, h: tiles[index].h },
        expected,
        { width: 480, height: 120 }
      )
      const box = boxOf(logo)
      expect(box.x).closeTo(rect.x, 0.5)
      expect(box.y).closeTo(rect.y, 0.5)
      expect(box.w).closeTo(rect.w, 0.5)
      expect(box.h).closeTo(rect.h, 0.5)
      expect(getComputedStyle(logo).pointerEvents).equals('none')
    })
  }

  it('draws the portrait placement on each of the stacked tiles, upright', async function () {
    await grid({
      Grid: PhoneGrid,
      width: 402,
      height: 874,
      playable: true,
      sponsors: sponsored
    })
    expect(logos()).length(4)
    expectPlaced(sponsored.overlay.logo.portrait)
  })

  it('draws the grid placement on each of four tiles, sideways', async function () {
    await grid({
      Grid: PhoneGrid,
      width: 874,
      height: 402,
      playable: true,
      sponsors: sponsored
    })
    expect(logos()).length(4)
    expectPlaced(sponsored.overlay.logo.grid)
  })

  it('draws none for a game with no logo', async function () {
    await grid({
      Grid: PhoneGrid,
      width: 402,
      height: 874,
      playable: true,
      sponsors: { ...sponsored, leagueId: null, logo: null }
    })
    expect(tileBoxes()).length(4)
    expect(logos()).deep.equals([])
  })
})

describe('U19 the sponsor reel on the phone grid', function () {
  afterEach(unmount)

  // On through the whole of the grid's opening moments.
  const sponsored: GameSponsors = {
    leagueId: 'lea_al',
    logo: null,
    reels: [
      {
        id: 'srp_phone',
        reelId: 'srl_phone',
        url: 'https://cdn.example.test/reel.mp4',
        width: 640,
        height: 360,
        startMs: OVERLAY_T0 - 1000,
        durationMs: 600_000
      }
    ],
    overlay: {
      logo: defaultSponsorSettings.logo,
      reel: defaultSponsorSettings.reel
    }
  }

  it('plays the reel in the board’s place of four upright angles, the board hidden', async function () {
    await grid({
      Grid: PhoneGrid,
      width: 402,
      height: 874,
      playable: true,
      sponsors: sponsored
    })
    await settle(60)
    const reel = document.querySelector<HTMLElement>(
      '[data-testid="sponsor-reel"]'
    )!
    expect(reel).not.equals(null)
    const box = boxOf(reel)
    expect(box.w / box.h).closeTo(16 / 9, 0.01)
    // Above the angles, where the board was.
    const angles = tileBoxes().filter(
      tile => tile.y !== box.y || tile.h !== box.h
    )
    expect(angles).length(4)
    const top = Math.min(...angles.map(tile => tile.y))
    expect(box.y + box.h).at.most(top + 0.5)
    expect(overlays()).length(0)
  })

  it('keeps the board with no reels', async function () {
    await grid({
      Grid: PhoneGrid,
      width: 402,
      height: 874,
      playable: true,
      sponsors: { ...sponsored, reels: [] }
    })
    expect(document.querySelector('[data-testid="sponsor-reel"]')).equals(null)
    expect(overlays().length).greaterThan(0)
  })
})

describe('what each phone tile holds before it plays', function () {
  afterEach(unmount)

  interface Fiber {
    memoizedProps?: Record<string, unknown> | null
    child?: Fiber | null
    sibling?: Fiber | null
    stateNode?: { current?: Fiber } | null
  }

  /** The `buffer` each tile handed its player, in the grid's order. */
  function tileBuffers(host: HTMLElement): unknown[] {
    const key = Object.keys(host).find(name =>
      name.startsWith('__reactContainer$')
    )!
    const start = (host as unknown as Record<string, Fiber>)[key]
    const found: unknown[] = []
    const visit = (fiber: Fiber | null | undefined): void => {
      for (let at = fiber; at != null; at = at.sibling) {
        const props = at.memoizedProps
        if (props?.gridTransport === true && 'buffer' in props)
          found.push(props.buffer)
        visit(at.child)
      }
    }
    visit(start.stateNode?.current ?? start)
    return found
  }

  async function open(order: string[]): Promise<HTMLElement> {
    const server = overlayServer()
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    client.playback = async () => await new Promise(() => undefined)
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PhoneGrid
            client={client}
            gameId="g1"
            videos={IDS.map(angle)}
            order={order}
            audioId={order[0]}
            zoomedId={null}
            onChange={() => undefined}
            onClose={() => undefined}
          />
        </ThemeProvider>
      )
    })
    await settle()
    return host
  }

  it('starts each of four on 2 s, as one to three', async function () {
    const buffers = tileBuffers(await open(IDS))
    expect(buffers).length(4)
    for (const buffer of buffers) {
      expect(buffer).equals(TILE_BUFFER)
      expect(buffer).deep.include({ startSec: PHONE_START_SEC, rebufferSec: 5 })
    }
    expect(PHONE_START_SEC).equals(2)
  })

  it('starts each of two on the same 2 s', async function () {
    const buffers = tileBuffers(await open(['a', 'b']))
    expect(buffers).deep.equals([TILE_BUFFER, TILE_BUFFER])
  })
})
