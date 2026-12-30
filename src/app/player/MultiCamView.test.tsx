import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asVideoSummary,
  type LineScoreStep,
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
import { fakeWindowSize } from '../../test/windowSize'
import { type PaneFrame, PaneFrameProvider } from '../components/useBreakpoint'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { forgetGameClocks } from './gameClock'
import { tileRects } from './multiCam/layout'
import { GAP, type PlayerLayout, playerLayout } from './multiCam/playerLayout'
import {
  MultiCamView,
  READOUT_PICTURE_SHARE,
  readoutBounds
} from './MultiCamView'
import { H264_TYPE, HEVC_TYPE } from './playable'
import { setTracing } from './playerTrace'
import { logoRect } from './sponsors/overlayRects'

// The game-clock store keeps a game's clock after its last subscriber
// leaves: one test's is not the next one's.
afterEach(function () {
  forgetGameClocks()
})

let root: Root | undefined

/**
 * Unmounted inside each suite, before the shared setup empties the body: the
 * grid is portalled into the body, and React must take it out itself.
 */
async function unmount(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  for (const restore of windowRestores.splice(0).reverse()) restore()
}

/** Each size the window was given, undone newest first to its own size. */
const windowRestores: Array<() => void> = []

/** The window, as React Native reads it in a browser. */
async function windowSize(width: number, height: number): Promise<void> {
  await act(async () => {
    windowRestores.push(fakeWindowSize({ width, height }))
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

async function grid(options: {
  width: number
  height: number
  gameId?: string
  steps?: Array<ReturnType<typeof boardStep>>
  /** Each angle's player is given an address, rather than waiting for one. */
  playable?: boolean
  /** The angles shown; all four by default. */
  ids?: string[]
  /** The game is before the overlay's start date. */
  early?: boolean
  /** An angle whose timeline arrives only once `until` settles. */
  hold?: { id: string; until: Promise<void> }
  /** An angle whose timeline cannot be fetched. */
  unplaced?: string
  /** An angle whose timeline holds no point to place it by. */
  pointless?: string
  /** Recorded angles whose length the server does not have yet. */
  unmeasured?: string[]
  /** The angle zoomed to the whole box. */
  zoomedId?: string
  /** The single-camera placement, when not the node's default. */
  single?: { x: number; y: number; height: number }
  /** The game's line score; none, as for a game with no events, by default. */
  lines?: LineScoreStep[]
  /** The angle heard; b by default. */
  audioId?: string
  /** Told the moment the grid had reached as it goes. */
  onGone?: (atWallMs: number | null) => void
  /** The moment the grid opens on. */
  atMs?: number
  /** The pane beside Tess's chat, which the grid covers instead of the window. */
  frame?: PaneFrame
  /** A highlight's end, and what is told when it is reached. */
  endAtMs?: number
  onEndReached?: () => void
  /** The game's sponsorship, as the game screen read it. */
  sponsors?: GameSponsors
  /** Each angle's codec, by id; none by default, which is HEVC. */
  codecs?: Record<string, string>
  /** Told each angle whose address is asked for. */
  asked?: string[]
  /** What the game clock answers; refused (404) without it. */
  gameClock?: GameClock
  /** Angles' timelines, in place of the ones each is given here. */
  timelines?: Record<string, Array<[number, number]>>
}): Promise<ReturnType<typeof overlayServer>> {
  await windowSize(options.width, options.height)
  const server = overlayServer()
  // Each angle's own clock: b's frames are a minute and a half later than
  // its start says, which only its timeline knows.
  server.timelines.set('a', wallTimelineOf([[0, OVERLAY_T0]]))
  server.timelines.set('b', wallTimelineOf([[0, OVERLAY_T0 + 90_000]]))
  server.timelines.set('c', wallTimelineOf([[0, OVERLAY_T0]]))
  server.timelines.set('d', wallTimelineOf([[0, OVERLAY_T0]]))
  for (const [id, anchors] of Object.entries(options.timelines ?? {}))
    server.timelines.set(id, wallTimelineOf(anchors))
  server.steps.set('g1', options.steps ?? [])
  if (options.lines != null) server.lines.set('g1', options.lines)
  if (options.pointless != null)
    server.timelines.set(options.pointless, wallTimelineOf([]))
  if (options.unplaced != null)
    server.fail.add(`/videos/${options.unplaced}/wall-timeline`)
  if (options.early === true)
    server.overlays.set('g1', { ...SHOWN_OVERLAY, show: false })
  if (options.single != null)
    server.overlays.set('g1', { ...SHOWN_OVERLAY, single: options.single })
  const ids = options.ids ?? IDS
  const client = new TeamStationClient({
    baseUrl: '/api/v1',
    fetch: server.fetch
  })
  const gameClock = options.gameClock
  if (gameClock != null) client.gameClock = async () => gameClock
  const hold = options.hold
  if (hold != null) {
    const wallTimeline = client.wallTimeline.bind(client)
    client.wallTimeline = async (videoId, afterMs) => {
      if (videoId === hold.id) await hold.until
      return await wallTimeline(videoId, afterMs)
    }
  }
  // The pictures themselves never arrive: the grid's board is all this
  // looks at.
  client.playback =
    options.playable === true
      ? async videoId => {
          options.asked?.push(videoId)
          return {
            videoId,
            storage: 'spaces',
            url: `https://media.example.test/${videoId}/index.m3u8`,
            expiresAt: null,
            durationSec: 600,
            unavailable: false
          }
        }
      : async () => await new Promise(() => undefined)
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const videos = ids.map(id => {
    const one = { ...angle(id), codecs: options.codecs?.[id] ?? null }
    return options.unmeasured?.includes(id) === true
      ? { ...one, durationSec: null }
      : one
  })
  const view = (order: string[]): React.ReactElement => (
    <ThemeProvider>
      <PaneFrameProvider frame={options.frame ?? null}>
        <MultiCamView
          client={client}
          gameId={options.gameId}
          sponsors={options.sponsors}
          videos={videos}
          order={order}
          audioId={options.audioId ?? 'b'}
          zoomedId={options.zoomedId ?? null}
          atMs={options.atMs}
          endAtMs={options.endAtMs}
          onEndReached={() => {
            options.onEndReached?.()
          }}
          onChange={() => undefined}
          onClose={() => undefined}
          onGone={atWallMs => options.onGone?.(atWallMs)}
        />
      </PaneFrameProvider>
    </ThemeProvider>
  )
  await act(async () => {
    root!.render(view(ids))
  })
  reorder = async order => {
    await act(async () => {
      root!.render(view(order))
    })
  }
  await settle(60)
  return server
}

/** Shows the last grid's tiles in another order. */
let reorder: (order: string[]) => Promise<void> = async () => undefined

const overlays = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(
    '[data-testid="scoreboard-overlay"]'
  )
]

/** The tiles, by the `<video>` each holds. */
const tiles = (): HTMLElement[] =>
  [...document.querySelectorAll('video')].map(video => video.parentElement!)

const px = (value: string): number => Number.parseFloat(value)

/** Whether a tile draws its angle's name: it no longer does. */
function nameShown(tile: HTMLElement): boolean {
  return [...tile.querySelectorAll<HTMLElement>('div')].some(
    node =>
      node.childElementCount === 0 &&
      (node.textContent ?? '').includes('Angle ')
  )
}

/** Sets the position each tile's player reports. */
function playAt(seconds: number): void {
  for (const video of document.querySelectorAll('video'))
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      value: seconds
    })
}

/** Sets every tile's player playing, or not. */
function playingIs(playing: boolean): void {
  for (const video of document.querySelectorAll('video'))
    Object.defineProperty(video, 'paused', {
      configurable: true,
      value: !playing
    })
}

/** The grid's own layer, put straight into the document's body. */
const layer = (): HTMLElement => {
  const found = [...document.body.children].find(
    node => node.querySelector('video') != null && node.tagName === 'DIV'
  )
  if (!(found instanceof HTMLElement)) throw new Error('No grid layer')
  return found
}

describe('a grid of angles in two codecs (U10)', function () {
  let saved: PropertyDescriptor | undefined
  beforeEach(function () {
    saved = Object.getOwnPropertyDescriptor(globalThis, 'MediaSource')
    // Google Chrome on Linux: H.264 through Media Source, and no HEVC.
    Object.defineProperty(globalThis, 'MediaSource', {
      configurable: true,
      writable: true,
      value: { isTypeSupported: (type: string) => type.includes('avc1') }
    })
  })
  afterEach(async function () {
    await unmount()
    if (saved != null) Object.defineProperty(globalThis, 'MediaSource', saved)
  })

  it('plays the H.264 angle and says the HEVC one cannot play here, in its tile only', async function () {
    const asked: string[] = []
    await grid({
      width: 1280,
      height: 900,
      playable: true,
      ids: ['a', 'b'],
      // The viewer had chosen the HEVC angle's sound.
      audioId: 'b',
      codecs: { a: 'avc1', b: 'hvc1' },
      asked
    })
    const states = tiles().map(tile => tile.getAttribute('data-tile-state'))
    expect(states).deep.equals(['loading', 'unsupported'])
    // Nothing is fetched for the angle nothing here decodes.
    expect(asked).deep.equals(['a'])
    // Its sound goes to the angle that plays.
    const heard = tiles().map(tile => tile.getAttribute('data-heard'))
    expect(heard).deep.equals(['true', 'false'])
    // Not that it plays no TeamStation video: it plays the one beside it.
    expect(tiles()[1].textContent).contains(lstrings.video_not_supported_camera)
  })

  it('asks the browser about each codec once, however often it draws again', async function () {
    const types: string[] = []
    Object.defineProperty(globalThis, 'MediaSource', {
      configurable: true,
      writable: true,
      value: {
        isTypeSupported: (type: string) => {
          types.push(type)
          return type === H264_TYPE
        }
      }
    })
    // No address comes, so no player asks for itself.
    await grid({
      width: 1280,
      height: 900,
      codecs: { a: 'avc1', b: 'hvc1', c: 'avc1', d: 'hvc1' }
    })
    const asked = (): string[] =>
      types.filter(type => type === H264_TYPE || type === HEVC_TYPE).sort()
    expect(asked()).deep.equals([H264_TYPE, HEVC_TYPE])
    for (const order of [IDS, ['b', 'a', 'c', 'd'], IDS]) await reorder(order)
    expect(asked()).deep.equals([H264_TYPE, HEVC_TYPE])
  })
})

describe("the grid beside Tess's chat", function () {
  afterEach(unmount)

  it("covers the pane's frame, and lays its tiles out in it", async function () {
    await grid({
      width: 1280,
      height: 900,
      playable: true,
      frame: { x: 400, y: 0, width: 880, height: 900 }
    })
    const { left, top, width, height } = layer().style
    expect({ left, top, width, height }).deep.equals({
      left: '400px',
      top: '0px',
      width: '880px',
      height: '900px'
    })
    for (const tile of tiles())
      expect(px(tile.style.left) + px(tile.style.width)).lessThanOrEqual(880)
  })

  it('names each tile as a picture of its angle', async function () {
    await grid({ width: 1280, height: 900, playable: true })
    const named = [...document.querySelectorAll('[role="img"][aria-label]')]
      .map(node => node.getAttribute('aria-label'))
      .filter(label => label?.endsWith(' angle') === true)
    expect(named.length).equals(tiles().length)
    expect(named.length).greaterThan(0)
    for (const label of named) expect(label).match(/^\S.* angle$/)
  })

  it('draws what each tile is doing under ?debug=1, where the suite reads it', async function () {
    this.timeout(15000)
    // The test page has a window but no global `location`; the flag reads it.
    window.history.replaceState(null, '', '/?debug=1')
    Object.assign(globalThis, { location: window.location })
    try {
      await grid({ width: 1280, height: 900, playable: true, ids: ['a', 'b'] })
      playAt(20)
      playingIs(true)
      // The watchdog draws it once a second.
      await settle(1500)
      const readout = document.querySelector('[data-testid="playerReadout"]')
      expect(readout?.textContent).match(/clock -?[0-9.]+s/)
    } finally {
      Reflect.deleteProperty(globalThis, 'location')
      window.history.replaceState(null, '', '/')
    }
  })

  it('bounds the readout on its own positioned box, its trace last, in pixels (U4)', async function () {
    this.timeout(15000)
    window.history.replaceState(null, '', '/?debug=1')
    Object.assign(globalThis, { location: window.location })
    setTracing(true)
    try {
      await grid({ width: 393, height: 852, playable: true, ids: ['a', 'b'] })
      playAt(20)
      playingIs(true)
      await settle(1500)
      const readout = document.querySelector<HTMLElement>(
        '[data-testid="playerReadout"]'
      )
      expect(readout).not.equals(null)
      if (readout == null) return
      // On the player's root, which is laid on the page: its containing
      // block is the player, not a box only as big as its lines.
      expect(readout.parentElement?.parentElement).equals(document.body)
      const style = getComputedStyle(readout)
      expect(style.position).equals('absolute')
      // Written as one property or as its two axes, it cuts what does not fit.
      expect([style.overflow, style.overflowY]).include('hidden')
      // Numbers of pixels, never shares of a box sized by its content.
      expect(readout.style.maxWidth).match(/^[0-9.]+px$/)
      expect(readout.style.maxHeight).match(/^[0-9.]+px$/)
      expect(px(readout.style.maxWidth)).closeTo(0.6 * 393, 0.01)
      const rects = tiles().map(tile => ({
        y: px(tile.style.top),
        h: px(tile.style.height)
      }))
      const topmost = rects.reduce((a, b) => (b.y < a.y ? b : a))
      const top = px(style.top)
      expect(px(readout.style.maxHeight)).closeTo(
        Math.max(0, topmost.y + READOUT_PICTURE_SHARE * topmost.h - top),
        0.01
      )
      // The trace lines come last, as one text, after the tiles and clock.
      const last = readout.lastElementChild
      expect(last?.textContent).match(/^trace /)
      expect(readout.children.length).greaterThan(1)
      for (const child of [...readout.children].slice(0, -1))
        expect(child.textContent).not.match(/^trace /)
    } finally {
      setTracing(undefined)
      Reflect.deleteProperty(globalThis, 'location')
      window.history.replaceState(null, '', '/')
    }
  })

  it('lays the press grid, the way out and the bar on the block of videos inside the pane', async function () {
    this.timeout(15000)
    const frame = { x: 400, y: 100, width: 880, height: 600 }
    await grid({ width: 1280, height: 768, playable: true, frame })
    // The block, in the pane's coordinates, as the tiles are laid out.
    const rects = tiles().map(tile => ({
      x: px(tile.style.left),
      y: px(tile.style.top),
      w: px(tile.style.width),
      h: px(tile.style.height)
    }))
    const top = Math.min(...rects.map(r => r.y))
    const bottom = Math.max(...rects.map(r => r.y + r.h))
    const left = Math.min(...rects.map(r => r.x))
    const right = Math.max(...rects.map(r => r.x + r.w))
    const bar = document.querySelector<HTMLElement>('div[style*="z-index: 5"]')!
    expect(px(bar.style.left)).closeTo(left, 1)
    expect(px(bar.style.width)).closeTo(right - left, 1)
    expect(frame.height - px(bar.style.bottom)).closeTo(bottom, 1)

    const barHidden = (): boolean =>
      document.querySelector('div[aria-hidden="true"][inert]') != null
    const exitShown = (): boolean =>
      document
        .querySelector('[aria-label="Close"]')
        ?.closest('[style*="opacity: 1"]') != null
    await settle(3300)
    expect(barHidden(), 'the bar hides by itself').equals(true)
    const hover = async (
      clientX: number,
      clientY: number,
      buttons = 0
    ): Promise<void> => {
      const event = new window.MouseEvent('pointermove', {
        clientX,
        clientY,
        buttons,
        bubbles: true
      })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      await act(async () => {
        document.dispatchEvent(event)
      })
    }
    // Hovering anywhere in the block reveals the icons and bar together.
    const midX = frame.x + (left + right) / 2
    await hover(midX, frame.y + (top + bottom) / 2)
    expect(barHidden(), 'above the bottom row').equals(false)
    expect(exitShown(), 'the controls above it').equals(true)
    await hover(midX, frame.y + bottom - (bottom - top) * 0.1)
    expect(barHidden(), 'over the bottom row').equals(false)
    expect(exitShown(), 'controls stay visible').equals(true)
    await hover(midX, frame.y + (top + bottom) / 2)
    expect(barHidden()).equals(false)
    // Off-block movement and dragging leave both groups as they were.
    await hover(frame.x - 100, frame.y + (top + bottom) / 2)
    expect(exitShown()).equals(true)
    expect(barHidden()).equals(false)
    await hover(midX, frame.y + bottom - (bottom - top) * 0.1, 1)
    expect(barHidden()).equals(false)
    expect(exitShown()).equals(true)
    // With the keyboard in the bar, a mouse over the squares leaves it up:
    // hidden, it is inert, and the focus would go with it.
    await hover(midX, frame.y + bottom - (bottom - top) * 0.1)
    const slider = document.querySelector<HTMLElement>('[role="slider"]')!
    await act(async () => {
      slider.focus()
    })
    expect(document.activeElement).equals(slider)
    await hover(midX, frame.y + (top + bottom) / 2)
    expect(barHidden(), 'the bar, kept up for the keyboard').equals(false)
    expect(document.activeElement).equals(slider)
  })

  it('covers the window as before with no frame', async function () {
    await grid({ width: 1280, height: 900, playable: true })
    const { left, top, width, height } = layer().style
    expect({ left, top, width, height }).deep.equals({
      left: '',
      top: '',
      width: '',
      height: ''
    })
    expect(
      Math.max(
        ...tiles().map(tile => px(tile.style.left) + px(tile.style.width))
      )
    ).greaterThan(880)
  })
})

describe('the grid coming and going', function () {
  afterEach(unmount)

  it("stops at a highlight's end and stays up (U12)", async function () {
    let ends = 0
    const paused: string[] = []
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      playable: true,
      // The heard angle, b, 20 s in is 110 s on the wall by its own timeline.
      endAtMs: OVERLAY_T0 + 115_000,
      onEndReached: () => {
        ends += 1
      }
    })
    for (const video of document.querySelectorAll('video'))
      video.pause = () => {
        paused.push(video.src)
      }
    playAt(20)
    playingIs(true)
    await settle(400)
    expect(ends).equals(0)
    playAt(26)
    await settle(400)
    expect(ends).equals(1)
    expect(paused.length).greaterThan(0)
    // The website's full screen is the browser's to leave: still up.
    expect(tiles().length).greaterThan(0)
  })

  it("says the picture's own moment as it goes, not the clock's", async function () {
    const gone: Array<number | null> = []
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      playable: true,
      onGone: atWallMs => gone.push(atWallMs)
    })
    playAt(20)
    playingIs(true)
    await unmount()
    // The heard angle, b, 20 s in, by its own timeline.
    expect(gone).deep.equals([OVERLAY_T0 + 110_000])
  })

  it('opens a tile on the moment by its timeline, though its address came first', async function () {
    // Every position a player is sent to, by element.
    const sent = new Map<HTMLMediaElement, number[]>()
    const time = Object.getOwnPropertyDescriptor(
      window.HTMLMediaElement.prototype,
      'currentTime'
    )!
    Object.defineProperty(window.HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get(this: HTMLMediaElement) {
        return sent.get(this)?.at(-1) ?? 0
      },
      set(this: HTMLMediaElement, value: number) {
        sent.set(this, [...(sent.get(this) ?? []), value])
      }
    })
    try {
      let answer = (): void => undefined
      await grid({
        width: 1280,
        height: 720,
        gameId: 'g1',
        playable: true,
        ids: ['b'],
        audioId: 'b',
        atMs: OVERLAY_T0 + 120_000,
        hold: {
          id: 'b',
          until: new Promise(resolve => {
            answer = resolve
          })
        }
      })
      // The address is in; the timeline is not.
      expect(document.querySelectorAll('video')).length(1)
      await act(async () => {
        answer()
      })
      await settle(60)
      const [video] = document.querySelectorAll('video')
      await act(async () => {
        Object.defineProperty(video, 'readyState', {
          configurable: true,
          value: 1
        })
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      // b's frames are a minute and a half later than its start says: two
      // minutes in on the wall is 30 s into it, not 120 s.
      expect(sent.get(video)?.at(-1)).closeTo(30, 0.01)
      expect(sent.get(video) ?? []).not.include(120)
    } finally {
      Object.defineProperty(
        window.HTMLMediaElement.prototype,
        'currentTime',
        time
      )
    }
  })
})

describe('the grid on the game clock (M4)', function () {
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
  /** b's own timeline: placed 90 s in, its camera away 8 s after 100 s. */
  const holedB: Record<string, Array<[number, number]>> = {
    b: [
      [0, T0 + 90_000],
      [100_000, T0 + 198_000]
    ]
  }

  /** The grid on b alone at `atMs`, its player opened. */
  const lateAngle = async (atMs: number): Promise<HTMLElement> => {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      playable: true,
      ids: ['b'],
      audioId: 'b',
      atMs,
      gameClock: clock,
      timelines: holedB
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
    return video.parentElement!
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
    const slider = document.querySelector('[role="slider"]')
    expect(slider?.getAttribute('aria-valuetext')).equals('0:01:00')
    // The game's window, from a's first picture to b's last.
    expect(slider?.getAttribute('aria-valuemin')).equals('-60')
    expect(slider?.getAttribute('aria-valuemax')).equals('638')
    expect(layer().textContent).includes('0:10:38')
    // b's hole is a gap between its two strips.
    expect(document.querySelectorAll('[data-testid="trackStrip-b"]')).lengthOf(
      2
    )
  })

  it('shows the hole notice on a tile in its own hole', async function () {
    const tile = await lateAngle(T0 + 193_000)
    expect(notice(tile)).equals(lstrings.angles_hole)
  })

  it('shows the notice as before a tile’s start and after its end', async function () {
    expect(notice(await lateAngle(T0 + 30_000))).equals(
      lstrings.angles_not_recording_yet
    )
    await unmount()
    document.body.replaceChildren()
    expect(notice(await lateAngle(T0 + 699_000))).equals(
      lstrings.angles_stopped
    )
  })

  describe('with its motion', function () {
    normalMotion()

    it('fades a tile’s notice in from nothing, and out before it goes once its picture is there', async function () {
      const arrival = watchArrival('[data-testid="parkedNotice"]')
      let frames: FrameClock | undefined
      try {
        // In b's first span, before its player has a picture.
        await grid({
          width: 1280,
          height: 720,
          gameId: 'g1',
          playable: true,
          ids: ['b'],
          audioId: 'b',
          atMs: T0 + 120_000,
          gameClock: clock,
          timelines: holedB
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

const STEPS = [
  boardStep(OVERLAY_T0 + 10_000, 1),
  boardStep(OVERLAY_T0 + 95_000, 2)
]

describe('the board over the grid (C3)', function () {
  afterEach(unmount)

  /** The layout the grid is drawn by, for a board 607 × 247 and no box. */
  const layoutOf = (
    width: number,
    height: number,
    count: number
  ): ReturnType<typeof playerLayout> =>
    playerLayout({
      screen: { width, height },
      safe: { x: 0, y: 0, w: width, h: height },
      count,
      aspect: 16 / 9,
      landscape: width > height,
      settings: SHOWN_OVERLAY,
      board: { width: 607, height: 247 },
      line: false
    })

  it('draws one board at the top above the stacked angles, upright', async function () {
    await grid({ width: 402, height: 874, gameId: 'g1', steps: STEPS })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    const drawn = overlays()
    expect(drawn).length(1)
    // The heard angle's frame, 20 s in, is 110 s on the wall by its own
    // timeline: the second step, not the first its start would give.
    expect(drawn[0].getAttribute('data-at')).equals(String(OVERLAY_T0 + 95_000))

    // Four angles: the full board 15% of one angle's height, on the top of
    // the screen, the angles butted against it.
    const layout = layoutOf(402, 874, 4)
    const expected = layout.tiles
    // As tall as the stacked angles really are, which at this size is less
    // than the screen's width would give them.
    expect(px(drawn[0].style.height)).closeTo(0.15 * expected[0].h, 0.01)
    expect(expected[0].h).lessThan(402 / (16 / 9))
    expect(px(drawn[0].style.top)).closeTo(0, 0.01)
    expect(px(drawn[0].style.top) + px(drawn[0].style.height) + GAP).closeTo(
      expected[0].y,
      0.01
    )
    const placed = tiles()
    expect(placed).length(4)
    placed.forEach((tile, index) => {
      expect(px(tile.style.top)).closeTo(expected[index].y, 0.01)
      // No angle's name over its picture, nor over the board.
      expect(nameShown(tile)).equals(false)
    })
  })

  it("draws one board over the top-left angle of four, sideways, where the node's setting puts it", async function () {
    await grid({ width: 1280, height: 720, gameId: 'g1', steps: STEPS })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    const drawn = overlays()
    expect(drawn).length(1)
    const [corner] = tileRects({ width: 1280, height: 720, count: 4 })
    const clip = drawn[0].parentElement!
    expect(px(clip.style.left)).closeTo(corner.x, 0.01)
    expect(px(clip.style.top)).closeTo(corner.y, 0.01)
    expect(px(clip.style.width)).closeTo(corner.w, 0.01)
    // Clipped to the tile: React Native Web writes `overflow` as a class.
    expect(clip.className).match(/\br-overflow-/)
    expect(px(drawn[0].style.height)).closeTo(0.15 * corner.h, 0.01)
    expect(px(drawn[0].style.top)).closeTo(0.01 * corner.h, 0.01)
    expect(px(drawn[0].style.left)).closeTo(0.01 * corner.w, 0.01)
    // The tiles are where they always were.
    expect(px(tiles()[0].style.top)).closeTo(corner.y, 0.01)
    // No angle's name is drawn to sit over the board, nor its sound marker.
    for (const tile of tiles()) expect(nameShown(tile)).equals(false)
    // Which angle is heard is on its tile for the end-to-end suite: one.
    const labelled = [...document.querySelectorAll<HTMLElement>('[data-heard]')]
    expect(labelled).length(tiles().length)
    expect(
      labelled.filter(tile => tile.getAttribute('data-heard') === 'true')
    ).length(1)
    expect(document.body.textContent).not.includes('🔊')
  })

  it('puts its notice on the angles below the band, not over the board', async function () {
    // iOS Safari: a picture with sound plays only when a touch starts it, so
    // the heard angle plays silent and the grid says to tap for sound.
    const play = Object.getOwnPropertyDescriptor(
      window.HTMLMediaElement.prototype,
      'play'
    )!
    Object.defineProperty(window.HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: async function (this: HTMLMediaElement) {
        if (this.muted) return
        const refused = new Error('needs a gesture')
        refused.name = 'NotAllowedError'
        throw refused
      }
    })
    try {
      // Heard on a, which is recording from the take's start: b's own
      // timeline puts its first picture a minute and a half in.
      await grid({
        width: 402,
        height: 874,
        gameId: 'g1',
        steps: STEPS,
        playable: true,
        audioId: 'a'
      })
      playAt(20)
      await act(async () => {
        for (const video of document.querySelectorAll('video')) {
          // Loaded, and holding the whole recording, so the grid starts.
          Object.defineProperty(video, 'readyState', {
            configurable: true,
            value: 4
          })
          Object.defineProperty(video, 'buffered', {
            configurable: true,
            value: { length: 1, start: () => 0, end: () => 600 }
          })
          video.dispatchEvent(new window.Event('loadedmetadata'))
        }
      })
      await settle(1200)
      await layOutBoards(607, 247)
      // The outermost element holding just the words: the notice's box.
      const notice = [...document.querySelectorAll('div')].find(
        node => node.textContent === lstrings.angles_tap_for_sound
      )
      if (notice == null) throw new Error('No notice to tap for sound')
      expect(px(notice.style.top)).greaterThan(layoutOf(402, 874, 4).tiles[0].y)
      const [board] = overlays()
      expect(px(board.style.top) + px(board.style.height)).lessThan(
        px(notice.style.top)
      )
    } finally {
      Object.defineProperty(window.HTMLMediaElement.prototype, 'play', play)
    }
  })

  it('shows the board from the first frame, zeroed before the first event', async function () {
    // The game's first event is 200 s on the wall clock; every angle five
    // seconds in is well before it, the heard one (90 s late) included.
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: [boardStep(OVERLAY_T0 + 200_000, 1)]
    })
    playAt(5)
    await settle()
    await layOutBoards(607, 170)
    const [board] = overlays()
    expect(board).not.equals(undefined)
    expect(board.getAttribute('data-at')).equals(String(OVERLAY_T0))
    expect(
      document.querySelector('[data-scoreboard="inning"]')?.textContent
    ).equals('0')
    expect(
      document.querySelector('[data-scoreboard="count"]')?.textContent
    ).equals('0-0')
  })

  it('draws no board for angles with none of the game’s events in their time frame, by the server’s lengths', async function () {
    // Every angle is ten minutes long, the latest ending at 11.5 minutes on
    // the wall; the game's only event is at twenty. The players have not
    // loaded their lengths, and are not waited on.
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: [boardStep(OVERLAY_T0 + 20 * 60_000, 1)]
    })
    playAt(5)
    await settle()
    await layOutBoards(607, 247)
    expect(overlays()).length(0)
  })

  it('counts an angle still loading as no frame, never an open-ended one', async function () {
    // Every angle ends by 11.5 minutes on the wall, before the game's only
    // event at twenty; one angle's timeline is slow to arrive.
    let release = (): void => undefined
    const until = new Promise<void>(resolve => {
      release = resolve
    })
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: [boardStep(OVERLAY_T0 + 20 * 60_000, 1)],
      hold: { id: 'd', until }
    })
    playAt(5)
    await settle()
    await layOutBoards(607, 247)
    expect(overlays()).length(0)
    release()
    await settle(60)
    await layOutBoards(607, 247)
    expect(overlays()).length(0)
  })

  it('counts an angle whose timeline holds no point as no frame', async function () {
    // The placed angles all end before the game's only event; the fourth has
    // a timeline with nothing to place it by.
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: [boardStep(OVERLAY_T0 + 20 * 60_000, 1)],
      pointless: 'd'
    })
    playAt(5)
    await settle()
    await layOutBoards(607, 247)
    expect(overlays()).length(0)
  })

  it('counts a recorded angle with no length yet as no frame, never an open-ended one', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: [boardStep(OVERLAY_T0 + 20 * 60_000, 1)],
      unmeasured: ['d']
    })
    playAt(5)
    await settle()
    await layOutBoards(607, 247)
    expect(overlays()).length(0)
  })

  it('draws no board while no angle has a length yet, never an open-ended frame', async function () {
    // Every angle starts before the game's only event, twenty minutes on.
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: [boardStep(OVERLAY_T0 + 20 * 60_000, 1)],
      unmeasured: IDS
    })
    playAt(5)
    await settle()
    await layOutBoards(607, 247)
    expect(overlays()).length(0)
  })

  it('asks for the overlay again for a new set of angles, not for moving a tile', async function () {
    const server = await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: STEPS
    })
    const asks = (): number =>
      server.asked.filter(one => one.path.endsWith('/scoreboard-overlay'))
        .length
    const first = asks()
    expect(first).greaterThan(0)
    await reorder(['d', 'c', 'b', 'a'])
    await settle(60)
    expect(asks()).equals(first)
    await reorder(['a', 'b', 'c'])
    await settle(60)
    expect(asks()).greaterThan(first)
  })

  it('leaves out an angle that cannot be placed, rather than waiting for it', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: STEPS,
      unplaced: 'd'
    })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    expect(overlays()).length(1)
  })

  it("draws the game's box score where the layout puts it, at the playhead, and none for a game with no events", async function () {
    const lines: LineScoreStep[] = [
      {
        at: OVERLAY_T0 + 50_000,
        line: {
          away: { innings: [2], r: 2, h: 3, e: 0 },
          home: { innings: [null], r: 0, h: 0, e: 0 }
        }
      }
    ]
    for (const [width, height] of [
      [402, 874],
      [1280, 720]
    ] as const) {
      await grid({
        width,
        height,
        gameId: 'g1',
        steps: STEPS,
        ids: ['a', 'b'],
        lines
      })
      playAt(20)
      await settle()
      await layOutBoards(607, 247)
      const box = document.querySelector<HTMLElement>(
        '[data-testid="line-score-box"]'
      )
      if (box == null) throw new Error('no box score')
      const expected = playerLayout({
        screen: { width, height },
        safe: { x: 0, y: 0, w: width, h: height },
        count: 2,
        aspect: 16 / 9,
        landscape: width > height,
        settings: SHOWN_OVERLAY,
        board: { width: 607, height: 247 },
        line: true
      }).box!
      expect(px(box.style.left)).closeTo(expected.x, 0.01)
      expect(px(box.style.top)).closeTo(expected.y, 0.01)
      expect(px(box.style.width)).closeTo(expected.w, 0.01)
      // The heard angle's frame is 110 s on the wall: past the line's step.
      expect(box.getAttribute('data-at')).equals(String(OVERLAY_T0 + 50_000))
      expect(box.textContent).includes('Visitors')
      await unmount()
    }
    await grid({ width: 402, height: 874, gameId: 'g1', steps: STEPS })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    expect(document.querySelector('[data-testid="line-score-box"]')).equals(
      null
    )
  })

  it('centres the board above two angles on the bottom, sideways, with no box score', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: STEPS,
      ids: ['a', 'b']
    })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    const [board] = overlays()
    const rects = layoutOf(1280, 720, 2).tiles
    const top = rects[0].y
    // On the bottom of the screen, which leaves the space above them whole.
    expect(rects[0].y + rects[0].h).closeTo(720, 0.01)
    expect(px(board.style.height)).closeTo(top - 16, 0.01)
    expect(px(board.style.left) + px(board.style.width) / 2).closeTo(640, 0.01)
    expect(px(board.style.top) + px(board.style.height)).at.most(top)
    tiles().forEach((tile, index) => {
      expect(px(tile.style.top)).closeTo(rects[index].y, 0.01)
    })
  })

  it('gives the board the top of the top-left quadrant of three angles, against the angle on its right, sideways', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: STEPS,
      ids: ['a', 'b', 'c']
    })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    const [board] = overlays()
    const rects = tileRects({
      width: 1280,
      height: 720,
      count: 3,
      boardCell: true
    })
    // The angles take the top right, bottom left and bottom right.
    tiles().forEach((tile, index) => {
      expect(px(tile.style.left)).closeTo(rects[index].x, 0.01)
      expect(px(tile.style.top)).closeTo(rects[index].y, 0.01)
    })
    expect(px(board.style.top)).closeTo(rects[0].y + 8, 0.01)
    expect(px(board.style.left) + px(board.style.width)).closeTo(
      rects[1].x + rects[1].w - GAP,
      0.01
    )
    expect(px(board.style.width)).closeTo(rects[1].w - 8 - GAP, 0.01)
  })

  it('puts the board on a lone angle, sideways, where the single-camera setting puts it', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      steps: STEPS,
      ids: ['a'],
      // Apart from the landscape setting, so the test can tell them apart.
      single: { x: 0.1, y: 0.2, height: 0.3 }
    })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    const [board] = overlays()
    const [picture] = tileRects({ width: 1280, height: 720, count: 1 })
    expect(px(board.style.left)).closeTo(picture.x + 0.1 * picture.w, 0.01)
    expect(px(board.style.top)).closeTo(picture.y + 0.2 * picture.h, 0.01)
    expect(px(board.style.height)).closeTo(0.3 * picture.h, 0.01)
    // No name over the picture.
    expect(nameShown(tiles()[0])).equals(false)
  })

  it('puts the board on a zoomed angle where the single-camera setting puts it, two or three across', async function () {
    for (const ids of [
      ['a', 'b'],
      ['a', 'b', 'c']
    ]) {
      await grid({
        width: 1280,
        height: 720,
        gameId: 'g1',
        steps: STEPS,
        ids,
        zoomedId: 'b',
        single: { x: 0.1, y: 0.2, height: 0.3 }
      })
      playAt(20)
      await settle()
      await layOutBoards(607, 247)
      const [board] = overlays()
      expect(board, ids.join()).not.equals(undefined)
      // The zoomed angle takes the whole box: a single picture.
      const picture = tileRects({
        width: 1280,
        height: 720,
        count: ids.length,
        boardCell: ids.length === 3,
        zoomed: 1
      })[1]
      expect(px(board.style.left), ids.join()).closeTo(
        picture.x + 0.1 * picture.w,
        0.01
      )
      expect(px(board.style.top), ids.join()).closeTo(
        picture.y + 0.2 * picture.h,
        0.01
      )
      expect(px(board.style.height), ids.join()).closeTo(0.3 * picture.h, 0.01)
      for (const tile of tiles())
        expect(nameShown(tile), ids.join()).equals(false)
      await unmount()
    }
  })

  it('has no band and no board for a game before the start date', async function () {
    const server = await grid({
      width: 402,
      height: 874,
      gameId: 'g1',
      steps: STEPS,
      early: true
    })
    playAt(20)
    await settle()
    await layOutBoards(607, 247)
    expect(overlays()).length(0)
    const expected = tileRects({ width: 402, height: 874, count: 4 })
    tiles().forEach((tile, index) => {
      expect(px(tile.style.top)).closeTo(expected[index].y, 0.01)
    })
    expect(
      server.asked.some(one => one.path.includes('scoreboard-timeline'))
    ).equals(false)
  })

  it('has no band and no board without a game, or for a game with no steps', async function () {
    for (const options of [
      { gameId: undefined, steps: STEPS },
      { gameId: 'g1', steps: [] }
    ]) {
      await grid({ width: 402, height: 874, ...options })
      playAt(20)
      await settle()
      await layOutBoards(607, 247)
      expect(overlays()).length(0)
      const expected = tileRects({ width: 402, height: 874, count: 4 })
      expect(px(tiles()[0].style.top)).closeTo(expected[0].y, 0.01)
      await unmount()
    }
    // Sideways with no board, no name either.
    await grid({ width: 1280, height: 720, gameId: 'g1', steps: [] })
    expect(overlays()).length(0)
    expect(nameShown(tiles()[0])).equals(false)
  })
})

describe('U19 the sponsor logo on every tile', function () {
  afterEach(unmount)

  // A placement of each kind, told apart by its margin.
  const placed = (side: number): LogoPlacement => ({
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
        single: placed(0.01),
        grid: placed(0.02),
        tv: placed(0.03),
        portrait: placed(0.04)
      },
      reel: defaultSponsorSettings.reel
    }
  }
  const logos = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="sponsor-logo"]')
  ]
  /** Each tile's logo is where `logoRect` puts it in that tile. */
  const expectPlaced = (placement: LogoPlacement): void => {
    const shown = tiles()
    expect(shown.length).greaterThan(0)
    for (const tile of shown) {
      const logo = tile.querySelector<HTMLElement>(
        '[data-testid="sponsor-logo"]'
      )!
      expect(logo, 'a logo on each tile').not.equals(null)
      const rect = logoRect(
        { x: 0, y: 0, w: px(tile.style.width), h: px(tile.style.height) },
        placement,
        { width: 480, height: 120 }
      )
      expect(px(logo.style.left)).closeTo(rect.x, 0.5)
      expect(px(logo.style.top)).closeTo(rect.y, 0.5)
      expect(px(logo.style.width)).closeTo(rect.w, 0.5)
      expect(px(logo.style.height)).closeTo(rect.h, 0.5)
      expect(getComputedStyle(logo).pointerEvents).equals('none')
      // Over the picture, under the tile's own press layer.
      const order = [...tile.children]
      expect(order.indexOf(logo)).greaterThan(
        order.indexOf(tile.querySelector('video')!)
      )
    }
  }

  it('draws the grid placement on each of four tiles sideways, under the board, from the game screen’s read', async function () {
    const server = await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      playable: true,
      sponsors: sponsored,
      steps: [boardStep(OVERLAY_T0 + 1000, 1)]
    })
    expect(logos()).to.have.length(4)
    expectPlaced(sponsored.overlay.logo.grid)
    // The grid asks for no sponsorship of its own.
    expect(server.asked.map(ask => ask.path)).not.includes('/games/g1/sponsors')
  })

  it('draws the portrait placement on each tile upright', async function () {
    await grid({
      width: 390,
      height: 844,
      gameId: 'g1',
      playable: true,
      sponsors: sponsored
    })
    expect(logos()).to.have.length(4)
    expectPlaced(sponsored.overlay.logo.portrait)
  })

  it('draws the single-camera placement on one picture alone', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      ids: ['a'],
      playable: true,
      sponsors: sponsored
    })
    expect(logos()).to.have.length(1)
    expectPlaced(sponsored.overlay.logo.single)
  })

  it('draws none for a game with no logo, or one with no sponsorship to read', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      playable: true,
      sponsors: { ...sponsored, leagueId: null, logo: null }
    })
    expect(tiles().length).greaterThan(0)
    expect(logos()).deep.equals([])
    await unmount()
    await grid({ width: 1280, height: 720, gameId: 'g1', playable: true })
    expect(logos()).deep.equals([])
  })
})

describe('U19 the sponsor reel on the grid', function () {
  afterEach(unmount)

  const START = OVERLAY_T0 + 60_000
  const sponsored = (startMs: number): GameSponsors => ({
    leagueId: 'lea_al',
    logo: null,
    reels: [
      {
        id: 'srp_grid',
        reelId: 'srl_grid',
        url: 'https://cdn.example.test/reel.mp4',
        width: 640,
        height: 360,
        startMs,
        durationMs: 12000
      }
    ],
    overlay: {
      logo: defaultSponsorSettings.logo,
      reel: defaultSponsorSettings.reel
    }
  })
  const reelShown = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="sponsor-reel"]')

  it('plays the reel on the game’s clock over the top-left angle of four sideways, the board making way', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      playable: true,
      atMs: START + 3000,
      sponsors: sponsored(START),
      steps: [boardStep(OVERLAY_T0 + 1000, 1)]
    })
    await layOutBoards(607, 247)
    await settle(60)
    const reel = reelShown()!
    expect(reel).not.equals(null)
    expect(reel.querySelector('video')?.getAttribute('src')).equals(
      'https://cdn.example.test/reel.mp4'
    )
    expect(getComputedStyle(reel).pointerEvents).equals('none')
    // Over the tiles, which stack at 1 and 2.
    expect(Number(reel.style.zIndex)).greaterThan(
      Math.max(
        ...tiles()
          .filter(tile => tile !== reel)
          .map(tile => Number(tile.style.zIndex))
      )
    )
    // Inside the top-left angle, from the board's place on it.
    const corner = tiles().find(
      tile => px(tile.style.left) < 640 && px(tile.style.top) < 360
    )!
    expect(px(reel.style.left)).at.least(px(corner.style.left))
    expect(px(reel.style.top)).at.least(px(corner.style.top))
    expect(px(reel.style.left) + px(reel.style.width)).at.most(
      px(corner.style.left) + px(corner.style.width) + 0.5
    )
    expect(overlays()).length(0)
  })

  it('draws no reel and keeps the board outside one', async function () {
    await grid({
      width: 1280,
      height: 720,
      gameId: 'g1',
      playable: true,
      atMs: START + 60_000,
      sponsors: sponsored(START),
      steps: [boardStep(OVERLAY_T0 + 1000, 1)]
    })
    await layOutBoards(607, 247)
    expect(reelShown()).equals(null)
    expect(overlays().length).greaterThan(0)
  })
})

describe('the readout’s bounds (U4)', function () {
  const layoutOf = (tiles: PlayerLayout['tiles']): PlayerLayout => ({
    tiles,
    board: null,
    boardClip: null,
    box: null,
    boardCell: false,
    reel: null
  })

  it('one angle at full screen, sideways: 60 % of the width, down to half the picture', function () {
    const layout = layoutOf([{ x: 76, y: 0, w: 699, h: 393 }])
    const bounds = readoutBounds(layout, { width: 852, height: 393 }, 8)
    expect(bounds.maxWidth).closeTo(0.6 * 852, 1e-9)
    expect(bounds.maxHeight).closeTo(0.5 * 393 - 8, 1e-9)
  })

  it('two angles upright: to half the topmost angle, wherever it is listed', function () {
    const layout = layoutOf([
      { x: 0, y: 430, w: 393, h: 221 },
      { x: 0, y: 200, w: 393, h: 221 }
    ])
    const bounds = readoutBounds(layout, { width: 393, height: 852 }, 8)
    expect(bounds.maxWidth).closeTo(0.6 * 393, 1e-9)
    expect(8 + bounds.maxHeight).closeTo(200 + 0.5 * 221, 1e-9)
    // A box that starts below that line has no room at all.
    expect(
      readoutBounds(layout, { width: 393, height: 852 }, 400).maxHeight
    ).equals(0)
  })

  it('no angles: nothing below the top to give', function () {
    expect(
      readoutBounds(layoutOf([]), { width: 400, height: 800 }, 8)
    ).deep.equals({ maxWidth: 240, maxHeight: 0 })
  })
})
