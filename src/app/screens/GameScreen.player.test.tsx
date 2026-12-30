import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asHighlightsResponse,
  asVideoSummary,
  type Playback,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { preferMotion } from '../../test/gameFormDom'
import { wallTimelineOf } from '../../test/overlayFixtures'
import { listProps } from '../../test/PagedListStandIn'
import { SceneShownProvider } from '../components/sceneShown'
import { type PaneFrame, PaneFrameProvider } from '../components/useBreakpoint'
import { lstrings } from '../locales/strings'
import type { AnglesChange } from '../navigation/gameAngles'
import { sameMoment } from '../player/angleSwitch'
import { forgetGameClocks, type GameClock } from '../player/gameClock'
import { HAVE_METADATA } from '../player/videoHandle'
import { resumeSecondsAt } from '../player/wallClock'
import { MAPPING_WAIT_MS } from '../player/wallMapping'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameScreen } from './GameScreen'

// The game-clock store keeps a game's clock after its last subscriber
// leaves: one test's is not the next one's.
afterEach(function () {
  forgetGameClocks()
})

/**
 * The videos page's picture and the full-screen player (U12): a tap opens the
 * player on that picture alone, at its moment; a highlight opens it at the
 * play; leaving puts the picture back at the moment the player reached,
 * paused. The player itself, its grid and its bar are `MultiCamView`'s and
 * `useMultiCam`'s tests; the frame and the address are `gameAngles.test.ts`.
 */
let root: Root | undefined
/** How many times the game-clock route was asked, since the last page. */
let clockAsks = 0
/** Whether the stack has the game's screen on show. */
let sceneShown = true

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  sceneShown = true
  document.body.replaceChildren()
})

const START = '2026-10-19T18:00:00.000Z'

function videoOf(
  id: string,
  startAt: string | null,
  syncOffsetSec = 0
): ReturnType<typeof asVideoSummary> {
  return asVideoSummary({
    id,
    title: `Game — ${id}`,
    numCameras: 1,
    kind: 'primary',
    status: 'ready',
    storage: 'local',
    startAt,
    syncOffsetSec,
    durationSec: 300,
    width: 1920,
    height: 1080,
    codecs: null
  })
}

const playable = (videoId: string): Playback => ({
  videoId,
  storage: 'local',
  url: `/media/${videoId}/master.m3u8`,
  expiresAt: '2026-10-19T20:00:00Z',
  durationSec: 300,
  unavailable: false
})

interface Page {
  changes: AnglesChange[]
  rerender: (
    props: Partial<React.ComponentProps<typeof GameScreen>>
  ) => Promise<void>
}

async function page(
  videos: Array<ReturnType<typeof asVideoSummary>>,
  props: Partial<React.ComponentProps<typeof GameScreen>> = {},
  options: {
    nonMember?: boolean
    highlight?: boolean
    /** Plays to list, by title, in place of the one `highlight` gives. */
    highlights?: string[]
    /** The pane the page is drawn in, changed between draws. */
    frame?: PaneFrame
    timeline?: Array<[number, number]>
    /** Each video's own wall timeline, by id. */
    timelines?: Record<string, Array<[number, number]>>
    /** Each video's playback, when not at once. */
    playback?: (videoId: string) => Promise<Playback>
    /** The game's start, zero on the game clock; none by default. */
    startAt?: string
    /** Each listed play's own wall time, by its place in the list. */
    highlightWalls?: number[]
    /**
     * The game-clock route's answer: the clock, or refused as a guest's
     * (401) and a non-member's (404) are. Counted in `clockAsks`.
     */
    clock?: GameClock | 401 | 404 | (() => GameClock)
    /**
     * Whether the client counts as online, its polls on time: calls this page
     * leaves unanswered otherwise make it offline.
     */
    online?: boolean
    /** Holds the game-clock route's answer until it resolves. */
    clockAfter?: Promise<void>
    /** Holds each wall timeline's answer until it resolves, or fails it. */
    timelineAfter?: Promise<void>
  } = {}
): Promise<Page> {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => ({
    ...gameFixture,
    status: 'final',
    nonMemberView: options.nonMember === true,
    ...(options.startAt == null ? {} : { startAt: options.startAt }),
    videos: [...videos]
  })
  client.gameClock = async () => {
    clockAsks += 1
    if (options.clockAfter != null) await options.clockAfter
    const given = options.clock
    const answer = typeof given === 'function' ? given() : given
    if (answer == null || typeof answer === 'number')
      throw new HttpError(
        answer === 401 ? 'unauthorized' : 'notFound',
        'no clock'
      )
    return answer
  }
  client.highlights = async () =>
    asHighlightsResponse({
      withheld: null,
      droppedCount: 0,
      highlights: (
        options.highlights ??
        (options.highlight === true ? ['Selected single'] : [])
      ).map((title, index) => ({
        eventId: `e${index + 1}`,
        atBatIndex: index + 1,
        title,
        startOffsetSec: 120 * (index + 1),
        playOffsetSec: 120 * (index + 1) + 3,
        endOffsetSec: 120 * (index + 1) + 8,
        ...(options.highlightWalls?.[index] == null
          ? {}
          : {
              startWallMs: options.highlightWalls[index],
              endWallMs: options.highlightWalls[index] + 8000
            }),
        eventType: 'single',
        isScoringPlay: true,
        stillUrl: '',
        description: 'The batter reaches first.'
      }))
    })
  client.teams = async () => []
  if (options.online === true)
    Object.defineProperty(client, 'offline', { get: () => false })
  client.gameScheduling = async () => {
    throw new Error('not a scheduler')
  }
  client.playback = options.playback ?? (async videoId => playable(videoId))
  client.wallTimeline = async videoId => {
    if (options.timelineAfter != null) await options.timelineAfter
    const anchors = options.timelines?.[videoId] ?? options.timeline
    if (anchors == null) throw new Error('no timeline')
    return wallTimelineOf(anchors)
  }
  const changes: AnglesChange[] = []
  clockAsks = 0
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  cardOpens = []
  const committed = (): void => {
    cardOpens.push(cardOpenOf(host))
  }
  let current = props
  const draw = async (): Promise<void> => {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <GestureHandlerRootView>
            <SceneShownProvider value={sceneShown}>
              <PaneFrameProvider
                frame={options.frame == null ? null : { ...options.frame }}
              >
                <React.Profiler id="page" onRender={committed}>
                  <GameScreen
                    signedIn
                    client={client}
                    gameId="g1"
                    initialTab="watch"
                    onAngles={next => {
                      changes.push(next)
                    }}
                    {...current}
                  />
                </React.Profiler>
              </PaneFrameProvider>
            </SceneShownProvider>
          </GestureHandlerRootView>
        </ThemeProvider>
      )
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
  }
  await draw()
  return {
    changes,
    rerender: async next => {
      current = { ...current, ...next }
      await draw()
    }
  }
}

interface Fiber {
  memoizedProps?: unknown
  child?: Fiber | null
  sibling?: Fiber | null
  stateNode?: unknown
}

/** What GameScreen handed the card's `VideoView` in one commit. */
interface CardOpen {
  source: unknown
  openAtSec: unknown
}

/** Each commit's card source and open moment, from the page's Profiler. */
let cardOpens: CardOpen[] = []

/**
 * The `source` and `openAtSec` GameScreen hands the card's `VideoView` in
 * the tree just committed under `host`: the first component handed an
 * `openAtSec` (GameScreen always passes it, null included; the web grid's
 * tiles do not). The web `VideoView` ignores it, so it is read from React's
 * fibers, from the root's current tree. Both undefined with no card.
 */
function cardOpenOf(host: HTMLElement): CardOpen {
  const key = Object.keys(host).find(name =>
    name.startsWith('__reactContainer')
  )
  const container = (host as unknown as Record<string, Fiber | undefined>)[
    key ?? ''
  ]
  const fiberRoot = container?.stateNode as { current?: Fiber } | undefined
  const stack: Fiber[] = fiberRoot?.current == null ? [] : [fiberRoot.current]
  while (stack.length > 0) {
    const fiber = stack.pop()!
    const props = fiber.memoizedProps
    if (props != null && typeof props === 'object' && 'openAtSec' in props) {
      const handed = props as { source?: unknown; openAtSec?: unknown }
      return { source: handed.source, openAtSec: handed.openAtSec }
    }
    if (fiber.sibling != null) stack.push(fiber.sibling)
    if (fiber.child != null) stack.push(fiber.child)
  }
  return { source: undefined, openAtSec: undefined }
}

/**
 * The `openAtSec` the card's player was handed at the commit its source last
 * became one whose address includes `address`: what a phone's player
 * captures, once, for that source.
 */
function openedAt(address: string): unknown {
  for (let index = cardOpens.length - 1; index >= 0; index--) {
    const { source, openAtSec } = cardOpens[index]
    if (
      typeof source === 'string' &&
      source.includes(address) &&
      (index === 0 || cardOpens[index - 1].source !== source)
    )
      return openAtSec
  }
  throw new Error(`The card was never handed ${address}`)
}

/**
 * Waits out the landing cover's `FADE_OUT` (120 ms), after which it has gone.
 */
async function fadedOut(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 150))
  })
}

/** The videos page's own `<video>`, inside the app's root. */
const inline = (): HTMLVideoElement =>
  document.querySelector<HTMLVideoElement>('#root video, body > div video')!

/**
 * A resume waits for the stream to say whether it has dates, then for the
 * server's timeline, two seconds each, before its start places it: the
 * page's player in a test page says nothing.
 */
const LANDING_MS = 4300
const waitToLand = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, LANDING_MS))
  })
}

/** Gives the element a position and a play/pause it records. */
function drive(
  video: HTMLVideoElement,
  at: number,
  seekableTo?: { end: number }
): { played: () => number } {
  let time = at
  let paused = true
  let played = 0
  if (seekableTo != null)
    Object.defineProperty(video, 'seekable', {
      configurable: true,
      get: () => ({ length: 1, start: () => 0, end: () => seekableTo.end })
    })
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => time,
    set: (value: number) => {
      time = value
    }
  })
  Object.defineProperty(video, 'paused', {
    configurable: true,
    get: () => paused
  })
  video.play = async () => {
    played += 1
    paused = false
  }
  video.pause = () => {
    paused = true
  }
  return { played: () => played }
}

describe("the videos page's picture and the full-screen player (U12)", function () {
  this.timeout(15_000)

  // A highlight opens the full-screen player in the app only: these tests
  // run in a browser build, so the app's cases say they are the app.
  let platformWas: typeof Platform.OS | null = null
  const asApp = (): void => {
    platformWas ??= Platform.OS
    Platform.OS = 'ios'
  }
  afterEach(function () {
    if (platformWas != null) Platform.OS = platformWas
    platformWas = null
  })

  it('draws the picture’s readout under ?debug=1, and nothing without it', async function () {
    const readout = (): Element | null =>
      document.querySelector('[data-testid="singlePlayerReadout"]')
    await page([videoOf('v1', START)])
    expect(readout()).equals(null)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    // The test page has a window but no global `location`; the flag reads it.
    window.history.replaceState(null, '', '/?debug=1')
    Object.assign(globalThis, { location: window.location })
    try {
      await page([videoOf('v1', START)])
      expect(readout()?.textContent).match(/(paused|playing) ready \d/)
      expect(readout()?.textContent).includes('recovering false')
    } finally {
      Reflect.deleteProperty(globalThis, 'location')
      window.history.replaceState(null, '', '/')
      try {
        sessionStorage.removeItem('teamstation.playerDebug')
      } catch {
        // No storage in this page: nothing was remembered.
      }
    }
  })

  it('has no browser controls, and revealing then opening keeps its moment', async function () {
    const view = await page([videoOf('v1', START, 2), videoOf('v2', START)])
    const video = inline()
    expect(video.controls).equals(false)
    drive(video, 41.5)
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    expect(open.getAttribute('aria-label')).equals(lstrings.game_video_open)
    await act(async () => {
      open.click()
    })
    expect(view.changes).has.length(0)
    await act(async () => {
      open.click()
    })
    // Placed by its start and its two seconds of sync offset.
    expect(view.changes.at(-1)).deep.equals({
      angles: ['v1'],
      audio: 'v1',
      zoom: null,
      at: null,
      gameAt: null,
      from: {
        videoId: 'v1',
        sec: 41.5,
        wallMs: Date.parse(START) + 39_500
      },
      highlightUntil: null
    })
  })

  it('keeps the picture silent until its own sound square, and heard after (U15)', async function () {
    await page([videoOf('v1', START)])
    expect(inline().muted).equals(true)
    const zones = document.querySelector('[data-testid="gameVideoZones"]')!
    const tap = async (x: number, y: number): Promise<void> => {
      for (const type of ['mousedown', 'mouseup'])
        await act(async () => {
          zones.dispatchEvent(
            new window.MouseEvent(type, {
              bubbles: true,
              clientX: x,
              clientY: y,
              button: 0,
              buttons: type === 'mouseup' ? 0 : 1
            })
          )
        })
    }
    // The first hidden press reveals; the next changes the sound.
    await tap(3, 3)
    expect(inline().muted).equals(true)
    await tap(3, 3)
    expect(inline().muted).equals(false)
    await tap(3, 3)
    expect(inline().muted).equals(true)
  })

  it('plays the picture silent, the player with its sound, and the picture silent again once it closes', async function () {
    const view = await page([videoOf('v1', START)])
    expect(inline().muted).equals(true)
    drive(inline(), 20)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
        .click()
    })
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
        .click()
    })
    const opened = view.changes.at(-1)!
    expect(opened.audio).equals('v1')
    await view.rerender({ angles: ['v1'], audioId: 'v1', from: opened.from! })
    const tile = [...document.querySelectorAll('video')].at(-1)!
    expect(tile.muted).equals(false)
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[aria-label="${lstrings.angles_close}"]`)!
        .click()
    })
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    expect(document.querySelectorAll('video')).length(1)
    expect(inline().muted).equals(true)
  })

  it('uncovers the picture a few seconds on even when its resume cannot land', async function () {
    this.timeout(12_000)
    const view = await page([videoOf('v1', START)], {
      angles: ['v1'],
      audioId: 'v1',
      from: { videoId: 'v1', sec: 40 }
    })
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[aria-label="${lstrings.angles_close}"]`)!
        .click()
    })
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    const landing = (): Element | null =>
      document.querySelector('[data-testid="gameVideoLanding"]')
    // The picture never says it has loaded, nor that a seek is done.
    expect(landing()).not.equals(null)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 6200))
    })
    expect(landing()).equals(null)
  })

  it('opens at the wall time the picture’s own timeline gives, across a 34 s discontinuity (M8)', async function () {
    const start = Date.parse(START)
    // Ten seconds, then the wall clock jumps 34 s on.
    const view = await page(
      [videoOf('v1', START)],
      {},
      {
        timeline: [
          [0, start],
          [10_000, start + 44_000]
        ]
      }
    )
    drive(inline(), 20)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
        .click()
    })
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
        .click()
    })
    expect(view.changes.at(-1)?.from).deep.equals({
      videoId: 'v1',
      sec: 20,
      wallMs: start + 54_000
    })
  })

  it('in a browser, plays a highlight in the picture, with its sound, without opening the player', async function () {
    const view = await page([videoOf('v1', START)], {}, { highlight: true })
    const video = inline()
    const { played } = drive(video, 0)
    // Silent until something turns the sound on, as the page starts it.
    expect(video.muted).equals(true)
    const highlight = document.querySelector<HTMLElement>(
      '[aria-label="Play highlight: Selected single"]'
    )!
    await act(async () => {
      highlight.click()
    })
    expect(view.changes.filter(change => change.from != null)).length(0)
    expect(video.currentTime).equals(120)
    expect(played()).greaterThan(0)
    // Heard, as the full-screen player it replaces was, from the tap itself.
    expect(video.muted).equals(false)
  })

  it('in a browser, plays a highlight chosen on another page with its sound, or silent if the browser refuses it', async function () {
    // Its start (0 s takes the page's plain autoplay rather than a link's
    // jump), and how the first `play()` with sound is answered.
    for (const [at, answer] of [
      [120, null],
      [120, 'NotAllowedError'],
      [120, 'AbortError'],
      [0, 'NotAllowedError']
    ] as const) {
      const label = `${at} s, ${answer ?? 'allowed'}`
      await page([videoOf('v1', START)], {
        initialVideoId: 'v1',
        startAtSec: at,
        autoPlay: true,
        highlightUntil: at + 8
      })
      const video = inline()
      drive(video, 0)
      let tries = 0
      video.play = async () => {
        tries += 1
        if (answer != null && !video.muted) {
          const error = new Error('not played')
          error.name = answer
          throw error
        }
      }
      expect(video.muted, `${label}: heard from the start`).equals(false)
      await act(async () => {
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      expect(video.currentTime, label).equals(at)
      // Refused with its sound, it plays silent rather than not at all. An
      // interrupted play is no refusal: the sound stays, and it is not
      // played again behind whatever interrupted it.
      const refused = answer === 'NotAllowedError'
      expect(video.muted, label).equals(refused)
      expect(tries, label).equals(refused ? 2 : 1)
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('in a browser, plays a live game opened at its Videos, and leaves a finished one still', async function () {
    // A link to a game's Videos asks for play only when the video is live.
    for (const [status, plays] of [
      ['live', true],
      ['ready', false]
    ] as const) {
      await page([{ ...videoOf('v1', START), status }], {
        initialTab: 'watch',
        autoPlay: 'live'
      })
      const video = inline()
      const { played } = drive(video, 0)
      await act(async () => {
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      expect(played() > 0, status).equals(plays)
      // Silent, as every browser lets a picture start on its own.
      if (plays) expect(video.muted, status).equals(true)
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('in a browser, keeps to a highlight chosen before a linked moment has loaded', async function () {
    await page(
      [videoOf('v1', START)],
      { startAtSec: 30, autoPlay: true },
      { highlight: true }
    )
    const video = inline()
    drive(video, 0)
    const highlight = document.querySelector<HTMLElement>(
      '[aria-label="Play highlight: Selected single"]'
    )!
    await act(async () => {
      highlight.click()
    })
    expect(video.currentTime).equals(120)
    // The link's moment, still waiting for the metadata, gives way to it.
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    expect(video.currentTime).equals(120)
  })

  it('in a browser, plays a highlight chosen on another page in the picture, and drops it', async function () {
    const view = await page([videoOf('v1', START)], {
      initialVideoId: 'v1',
      startAtSec: 120,
      autoPlay: true,
      highlightUntil: 128
    })
    // The picture starts at the highlight and plays, once it can.
    const video = inline()
    const { played } = drive(video, 0)
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    expect(video.currentTime).equals(120)
    expect(played()).greaterThan(0)
    expect(view.changes.filter(change => change.from != null)).length(0)
    expect(view.changes).deep.includes({ highlightUntil: null })
  })

  it('in the app, opens the player at a highlight, with the picture moved there too', async function () {
    asApp()
    const view = await page([videoOf('v1', START)], {}, { highlight: true })
    const video = inline()
    drive(video, 0)
    const highlight = document.querySelector<HTMLElement>(
      '[aria-label="Play highlight: Selected single"]'
    )!
    await act(async () => {
      highlight.click()
    })
    expect(view.changes.at(-1)?.from).deep.include({
      videoId: 'v1',
      sec: 120,
      untilSec: 128
    })
    // The end's wall time on the start's own mapping: eight seconds on.
    const from = view.changes.at(-1)!.from!
    expect(from.untilWallMs! - from.wallMs!).equals(8000)
    expect(view.changes.at(-1)?.highlightUntil).equals(null)
    expect(view.changes.at(-1)?.angles).deep.equals(['v1'])
    expect(video.currentTime).equals(120)
  })

  it('in the app, opens a highlight only on the video it was chosen on', async function () {
    asApp()
    // v1, the highlight's, never becomes playable; v2 does at once.
    const view = await page(
      [videoOf('v1', START), videoOf('v2', START)],
      {
        initialVideoId: 'v1',
        startAtSec: 120,
        autoPlay: true,
        highlightUntil: 128
      },
      {
        playback: async videoId =>
          videoId === 'v1'
            ? await new Promise<Playback>(() => undefined)
            : playable(videoId)
      }
    )
    expect(view.changes.filter(change => change.from != null)).length(0)
    // Another camera, chosen before the highlight could open: not opened on it.
    const tab = document.querySelectorAll<HTMLElement>(
      '[aria-label="Camera angles"] [role="tab"]'
    )[1]
    await act(async () => {
      tab.click()
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(view.changes.filter(change => change.from != null)).length(0)
    // And the highlight is dropped, so it does not wait for a way back to v1.
    expect(view.changes).deep.includes({ highlightUntil: null })
  })

  it('in the app, drops a highlight chosen on another page once Videos is left before its address has come', async function () {
    asApp()
    let answer = (): void => undefined
    const address = new Promise<void>(resolve => {
      answer = resolve
    })
    const view = await page(
      [videoOf('v1', START)],
      {
        initialVideoId: 'v1',
        startAtSec: 120,
        autoPlay: true,
        highlightUntil: 128
      },
      {
        playback: async videoId => {
          await address
          return playable(videoId)
        }
      }
    )
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Game sections"] [aria-label="Box score"]'
        )!
        .click()
    })
    await act(async () => {
      answer()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(view.changes.filter(change => change.from != null)).length(0)
    expect(view.changes).deep.includes({ highlightUntil: null })
  })

  it('in the app, keeps a highlight waiting through a video the page chose itself', async function () {
    asApp()
    // A copy of the game that does not list the highlight's recording yet:
    // the page paints the one it has.
    const view = await page([videoOf('v2', START)], {
      initialVideoId: 'v1',
      startAtSec: 120,
      autoPlay: true,
      highlightUntil: 128
    })
    expect(view.changes.filter(change => change.from != null)).length(0)
    expect(view.changes).not.deep.includes({ highlightUntil: null })
  })

  it('in the app, opens a highlight chosen on another page straight into the player, once', async function () {
    asApp()
    const view = await page([videoOf('v1', START)], {
      initialVideoId: 'v1',
      startAtSec: 120,
      autoPlay: true,
      highlightUntil: 128
    })
    const opens = view.changes.filter(change => change.from != null)
    expect(opens).length(1)
    expect(opens[0].from).deep.include({
      videoId: 'v1',
      sec: 120,
      untilSec: 128
    })
    expect(opens[0].highlightUntil).equals(null)
    // Drawn again with the highlight taken off, as the shell does: nothing
    // more opens.
    await view.rerender({ highlightUntil: undefined })
    expect(view.changes.filter(change => change.from != null)).length(1)
  })

  for (const playing of [true, false])
    it(`puts the picture back at the moment the player reached, ${playing ? 'playing' : 'paused'} as the player was`, async function () {
      // Two seconds of sync offset: the player opens on the picture's own
      // wall time, and the way back converts it through the same offset.
      const from = { videoId: 'v1', sec: 40 }
      const view = await page([videoOf('v1', START, 2)], {
        angles: ['v1'],
        audioId: 'v1',
        from
      })
      const video = inline()
      const { played } = drive(video, 40)
      if (!playing)
        // The grid's own pause, from its keyboard.
        await act(async () => {
          window.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'k', bubbles: true })
          )
        })
      const close = document.querySelector<HTMLElement>(
        `[aria-label="${lstrings.angles_close}"]`
      )!
      await act(async () => {
        close.click()
      })
      expect(view.changes.at(-1)).deep.equals({
        angles: [],
        audio: null,
        zoom: null,
        at: null,
        gameAt: null,
        from: null
      })
      video.currentTime = 0
      await view.rerender({
        angles: undefined,
        audioId: undefined,
        from: undefined
      })
      // Covered while it is on its way back: frame 0 is not that moment.
      const landing = (): Element | null =>
        document.querySelector('[data-testid="gameVideoLanding"]')
      expect(landing()).not.equals(null)
      await act(async () => {
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      // Loaded, as a player is once it has said so, and seeking to the
      // resume's moment until it says the seek is done.
      Object.defineProperty(video, 'readyState', {
        configurable: true,
        value: 1
      })
      let seeking = true
      Object.defineProperty(video, 'seeking', {
        configurable: true,
        get: () => seeking
      })
      await waitToLand()
      // Until the player has drawn the frame there, which it says: with a
      // `seeked`, or as the phone's can, with its next time and no seek in
      // flight.
      expect(landing()).not.equals(null)
      await act(async () => {
        video.dispatchEvent(new window.Event('timeupdate'))
      })
      expect(landing(), 'a time with the seek still in flight').not.equals(null)
      await act(async () => {
        seeking = false
        video.dispatchEvent(new window.Event(playing ? 'seeked' : 'timeupdate'))
      })
      await fadedOut()
      expect(landing()).equals(null)
      expect(video.currentTime).closeTo(40, 0.001)
      expect(video.paused).equals(!playing)
      expect(played() > 0).equals(playing)
    })

  it('keeps the ✕’s own moment, not one the grid reaches as it goes', async function () {
    const from = { videoId: 'v1', sec: 40 }
    const view = await page([videoOf('v1', START)], {
      angles: ['v1'],
      audioId: 'v1',
      from
    })
    const video = inline()
    drive(video, 40)
    const pictures = [...document.querySelectorAll('video')]
    expect(pictures).length(2)
    const tile = pictures[1]
    drive(tile, 40)
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[aria-label="${lstrings.angles_close}"]`)!
        .click()
    })
    // The tile plays on between the tap and the grid going.
    drive(tile, 55)
    Object.defineProperty(tile, 'paused', { configurable: true, value: false })
    video.currentTime = 0
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(40, 0.001)
  })

  it('in the app, lands a picture that comes back from nothing at the grid’s moment, playing (issue 317)', async function () {
    // The app hands its own player no source while the angles are up, so it
    // returns as a fresh player: at its start, until its metadata says so.
    asApp()
    const from = { videoId: 'v1', sec: 40 }
    const view = await page([videoOf('v1', START)], {
      angles: ['v1'],
      audioId: 'v1',
      from
    })
    const video = inline()
    // No address for the page's own player while the angles are up.
    expect(video.getAttribute('data-has-source')).equals('false')
    const { played } = drive(video, 40)
    const tile = [...document.querySelectorAll('video')].at(-1)!
    drive(tile, 40)
    Object.defineProperty(tile, 'paused', { configurable: true, value: false })
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[aria-label="${lstrings.angles_close}"]`)!
        .click()
    })
    video.currentTime = 0
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    // The address back once they close, for a fresh player to load.
    expect(video.getAttribute('data-has-source')).equals('true')
    // Opened at the ✕'s moment, so a phone's first picture is that one.
    expect(openedAt('/media/v1/')).closeTo(
      resumeSecondsAt(videoOf('v1', START), Date.parse(START) + 40_000, NaN),
      0.001
    )
    const landing = (): Element | null =>
      document.querySelector('[data-testid="gameVideoLanding"]')
    expect(landing()).not.equals(null)
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(40, 0.001)
    expect(played()).greaterThan(0)
  })

  it('in the app, opens the picture Back brings back where the grid was opened, and lands it at the grid’s moment', async function () {
    asApp()
    const view = await page([videoOf('v1', START)])
    const video = inline()
    drive(video, 30)
    await act(async () => {
      video.dispatchEvent(new window.Event('timeupdate'))
    })
    // The grid opens, and is at 55 s when Back takes it away.
    await view.rerender({
      angles: ['v1'],
      audioId: 'v1',
      from: { videoId: 'v1', sec: 55 }
    })
    expect(video.getAttribute('data-has-source')).equals('false')
    const tile = [...document.querySelectorAll('video')].at(-1)!
    drive(tile, 55)
    Object.defineProperty(tile, 'paused', { configurable: true, value: false })
    video.currentTime = 0
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    expect(video.getAttribute('data-has-source')).equals('true')
    // The resume the card held as its address came back is the one written
    // as it stood down: it opens where the grid was opened, under the cover.
    expect(openedAt('/media/v1/')).closeTo(30, 0.001)
    const landing = (): Element | null =>
      document.querySelector('[data-testid="gameVideoLanding"]')
    expect(landing()).not.equals(null)
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(55, 0.001)
  })

  it('in the app, holds the page’s live pill still under the angles, and pulses it once they close (issue 317)', async function () {
    asApp()
    // Motion allowed, so the pill on show pulses; this suite's browser would
    // otherwise answer that the viewer asked for less.
    // Kept to put back as they were, not called here.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const query = AccessibilityInfo.isReduceMotionEnabled
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const subscribe = AccessibilityInfo.addEventListener
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    AccessibilityInfo.addEventListener = () => ({
      remove: () => undefined
    })
    try {
      const view = await page(
        [{ ...videoOf('v1', START), status: 'live', receiving: true }],
        {
          angles: ['v1'],
          audioId: 'v1',
          from: { videoId: 'v1', sec: 40 }
        }
      )
      const pills = (): HTMLElement[] => [
        ...document.querySelectorAll<HTMLElement>('[aria-label="Live now"]')
      ]
      const opacities = async (): Promise<Set<string>> => {
        const seen = new Set<string>()
        for (let i = 0; i < 6; i++) {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 60))
          })
          for (const pill of pills()) seen.add(pill.style.opacity)
        }
        return seen
      }
      expect(pills().length).greaterThan(0)
      // Under the angles: every pill on the page holds at full.
      expect([...(await opacities())]).deep.equals(['1'])
      await act(async () => {
        document
          .querySelector<HTMLElement>(
            `[aria-label="${lstrings.angles_close}"]`
          )!
          .click()
      })
      await view.rerender({
        angles: undefined,
        audioId: undefined,
        from: undefined
      })
      // Shown again: the pulse runs.
      expect([...(await opacities())].some(value => value !== '1')).equals(true)
    } finally {
      AccessibilityInfo.isReduceMotionEnabled = query
      AccessibilityInfo.addEventListener = subscribe
    }
  })

  it('in a browser, keeps the page player’s address while the angles are up (issue 317)', async function () {
    // A browser's detach already lets hls.js and its buffers go.
    const view = await page([videoOf('v1', START)], {
      angles: ['v1'],
      audioId: 'v1',
      from: { videoId: 'v1', sec: 40 }
    })
    expect(inline().getAttribute('data-has-source')).equals('true')
    // Closed, as a viewer leaves them, before the page goes.
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[aria-label="${lstrings.angles_close}"]`)!
        .click()
    })
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
  })

  it('puts the picture back at the player’s moment, playing as the player was, when Back takes the player away', async function () {
    const from = { videoId: 'v1', sec: 40 }
    const view = await page([videoOf('v1', START)], {
      angles: ['v1'],
      audioId: 'v1',
      from
    })
    const video = inline()
    const { played } = drive(video, 0)
    // The address loses its angles, with no close: the browser's Back.
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(40, 0.001)
    expect(video.paused).equals(false)
    expect(played()).greaterThan(0)
  })

  it('stands the picture down while its screen is covered, and picks up as it was when shown again', async function () {
    const view = await page([videoOf('v1', START)])
    const video = inline()
    const { played } = drive(video, 0)
    await act(async () => {
      await video.play()
      video.dispatchEvent(new window.Event('play'))
      video.currentTime = 30
      video.dispatchEvent(new window.Event('timeupdate'))
    })
    // A screen pushed over the game, or the scorer covering it.
    sceneShown = false
    await view.rerender({})
    expect(video.paused).equals(true)
    const before = played()
    // Back shows it again.
    sceneShown = true
    await view.rerender({})
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(30, 0.001)
    expect(video.paused).equals(false)
    expect(played()).greaterThan(before)
  })

  it('lands at once when the timeline has answered with no anchors and the stream with no dates', async function () {
    // Safari's own player, which says at once whether a stream has dates.
    const canPlay = Object.getOwnPropertyDescriptor(
      window.HTMLMediaElement.prototype,
      'canPlayType'
    )!
    const play = Object.getOwnPropertyDescriptor(
      window.HTMLMediaElement.prototype,
      'play'
    )!
    Object.defineProperty(window.HTMLMediaElement.prototype, 'canPlayType', {
      configurable: true,
      value: () => 'maybe'
    })
    Object.defineProperty(window.HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: async () => undefined
    })
    try {
      const from = { videoId: 'v1', sec: 40 }
      const view = await page(
        [videoOf('v1', START)],
        { angles: ['v1'], audioId: 'v1', from },
        { timeline: [] }
      )
      const video = inline()
      drive(video, 0)
      const attached = Date.now()
      await view.rerender({
        angles: undefined,
        audioId: undefined,
        from: undefined
      })
      // The timeline answers, with no anchors.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      // Loaded, with no start date: the stream says it carries none.
      Object.defineProperty(video, 'readyState', {
        configurable: true,
        value: HAVE_METADATA
      })
      await act(async () => {
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      expect(video.currentTime).closeTo(40, 0.001)
      expect(Date.now() - attached).lessThan(MAPPING_WAIT_MS)
    } finally {
      Object.defineProperty(
        window.HTMLMediaElement.prototype,
        'canPlayType',
        canPlay
      )
      Object.defineProperty(window.HTMLMediaElement.prototype, 'play', play)
    }
  })

  it('opens a lone recording with no start on its own media time, and back', async function () {
    const view = await page([videoOf('u1', null)])
    drive(inline(), 25)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
        .click()
    })
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
        .click()
    })
    const opened = view.changes.at(-1)!
    // On its own media time.
    expect(opened.from).deep.equals({ videoId: 'u1', sec: 25, wallMs: 25_000 })
    await view.rerender({ angles: ['u1'], audioId: 'u1', from: opened.from! })
    // Its tile is placeable: it is on its media time, not "no start".
    expect(document.body.textContent).not.includes(lstrings.angles_unplaceable)
    const video = inline()
    drive(video, 25)
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[aria-label="${lstrings.angles_close}"]`)!
        .click()
    })
    video.currentTime = 0
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(25, 0.001)
  })

  it('draws the poster, with no spinner, when the playback cannot be read (offline)', async function () {
    const poster = 'https://example.test/poster.png'
    let refuse: (error: Error) => void = () => undefined
    await page(
      [asVideoSummary({ ...videoOf('v1', START), posterUrl: poster })],
      {},
      {
        playback: async () =>
          await new Promise<Playback>((_resolve, reject) => {
            refuse = reject
          })
      }
    )
    const spinning = (): boolean =>
      document.querySelector('[role="progressbar"]') != null
    // Asking: the spinner, as before.
    expect(spinning()).equals(true)
    await act(async () => {
      refuse(new HttpError('offline', 'No connection'))
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(spinning()).equals(false)
    expect(document.body.innerHTML).includes(poster)
    expect(document.querySelector('video')).equals(null)
  })

  it('keeps a non-member to the poster and the warning', async function () {
    await page([videoOf('v1', START)], {}, { nonMember: true })
    expect(document.querySelector('[data-testid="gameVideoOpen"]')).equals(null)
    expect(document.querySelector('video')).equals(null)
  })
})

describe('Videos tab autoplay', function () {
  const proto = window.HTMLMediaElement.prototype
  const saved = new Map<string, PropertyDescriptor | undefined>()
  let ready = 4
  let plays: HTMLMediaElement[]
  let playing: WeakSet<HTMLMediaElement>
  beforeEach(function () {
    plays = []
    playing = new WeakSet()
    ready = 4
    for (const name of ['play', 'pause', 'paused', 'readyState'])
      saved.set(name, Object.getOwnPropertyDescriptor(proto, name))
    Object.defineProperties(proto, {
      play: {
        configurable: true,
        value: async function (this: HTMLMediaElement) {
          plays.push(this)
          playing.add(this)
        }
      },
      pause: {
        configurable: true,
        value: function (this: HTMLMediaElement) {
          playing.delete(this)
        }
      },
      paused: {
        configurable: true,
        get: function (this: HTMLMediaElement) {
          return !playing.has(this)
        }
      },
      readyState: { configurable: true, get: () => ready }
    })
  })
  afterEach(function () {
    for (const [name, descriptor] of saved) {
      if (descriptor != null) Object.defineProperty(proto, name, descriptor)
    }
  })
  const select = async (name: string): Promise<void> => {
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          `[aria-label="Game sections"] [aria-label="${name}"]`
        )!
        .click()
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
  }

  for (const initialTab of ['boxScore', 'info'] as const)
    for (const metadataReady of [true, false])
      it(`starts silently from ${initialTab} with metadata ${metadataReady ? 'ready' : 'delayed'}`, async function () {
        ready = metadataReady ? 4 : 0
        await page([videoOf('v1', START)], {
          initialTab,
          autoPlay: metadataReady ? false : undefined
        })
        expect(plays).length(0)
        await select('Videos')
        const video = inline()
        if (!metadataReady)
          await act(async () => {
            ready = 4
            video.dispatchEvent(new window.Event('loadedmetadata'))
          })
        expect(plays).includes(video)
        expect(video.paused).equals(false)
        expect(video.muted).equals(true)
      })

  it('gives up on a recording before it played, and still opens the new address at the link’s moment', async function () {
    this.timeout(20000)
    const canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
    Object.defineProperty(proto, 'canPlayType', {
      configurable: true,
      value: () => 'maybe'
    })
    try {
      ready = 0
      let asks = 0
      await page(
        [videoOf('v1', START)],
        { autoPlay: false, startAtSec: 600 },
        {
          playback: async videoId => {
            asks += 1
            return {
              ...playable(videoId),
              url: `/media/${videoId}/master.m3u8?ask=${asks}`
            }
          }
        }
      )
      const first = inline()
      Object.defineProperty(first, 'error', {
        configurable: true,
        get: () => ({ code: 2 })
      })
      // It fails before any metadata, so before any position of its own.
      for (const waitMs of [1100, 2100, 4100, 0]) {
        await act(async () => {
          first.dispatchEvent(new window.Event('error'))
          await new Promise(resolve => setTimeout(resolve, waitMs))
        })
      }
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      expect(asks).equals(2)
      const video = inline()
      expect(video.src).includes('ask=2')
      // No resume before it played: the new address opens as before.
      expect(openedAt('ask=2')).equals(null)
      await act(async () => {
        ready = 4
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      expect(video.currentTime, 'the link’s moment, not the start').equals(600)
    } finally {
      if (canPlay != null) Object.defineProperty(proto, 'canPlayType', canPlay)
      else Reflect.deleteProperty(proto, 'canPlayType')
    }
  })

  it('gives up on a recording after it played, and opens the new address where it had got to', async function () {
    this.timeout(20000)
    const canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
    Object.defineProperty(proto, 'canPlayType', {
      configurable: true,
      value: () => 'maybe'
    })
    try {
      let asks = 0
      await page(
        [videoOf('v1', START)],
        { autoPlay: false },
        {
          playback: async videoId => {
            asks += 1
            return {
              ...playable(videoId),
              url: `/media/${videoId}/master.m3u8?ask=${asks}`
            }
          }
        }
      )
      const first = inline()
      // It has played to 37.5 s.
      await act(async () => {
        first.currentTime = 37.5
        first.dispatchEvent(new window.Event('timeupdate'))
      })
      Object.defineProperty(first, 'error', {
        configurable: true,
        get: () => ({ code: 2 })
      })
      for (const waitMs of [1100, 2100, 4100, 0]) {
        await act(async () => {
          first.dispatchEvent(new window.Event('error'))
          await new Promise(resolve => setTimeout(resolve, waitMs))
        })
      }
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      expect(asks).equals(2)
      const video = inline()
      expect(video.src).includes('ask=2')
      expect(openedAt('ask=2')).equals(37.5)
      await act(async () => {
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      expect(video.currentTime).equals(37.5)
    } finally {
      if (canPlay != null) Object.defineProperty(proto, 'canPlayType', canPlay)
      else Reflect.deleteProperty(proto, 'canPlayType')
    }
  })

  it('plays a recording whose first address fails before it loads, once Videos asked for it', async function () {
    this.timeout(20000)
    const canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
    Object.defineProperty(proto, 'canPlayType', {
      configurable: true,
      value: () => 'maybe'
    })
    try {
      ready = 0
      let asks = 0
      await page(
        [videoOf('v1', START)],
        { initialTab: 'info', autoPlay: false },
        {
          playback: async videoId => {
            asks += 1
            return {
              ...playable(videoId),
              url: `/media/${videoId}/master.m3u8?ask=${asks}`
            }
          }
        }
      )
      await select('Videos')
      const first = inline()
      await act(async () => {
        first.dispatchEvent(new window.Event('play'))
      })
      Object.defineProperty(first, 'error', {
        configurable: true,
        get: () => ({ code: 2 })
      })
      const asked = asks
      for (const waitMs of [1100, 2100, 4100, 50])
        await act(async () => {
          first.dispatchEvent(new window.Event('error'))
          await new Promise(resolve => setTimeout(resolve, waitMs))
        })
      expect(asks).equals(asked + 1)
      const video = inline()
      await act(async () => {
        ready = 4
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      expect(plays).includes(video)
      expect(video.paused).equals(false)
    } finally {
      if (canPlay != null) Object.defineProperty(proto, 'canPlayType', canPlay)
      else Reflect.deleteProperty(proto, 'canPlayType')
    }
  })

  for (const autoPlay of [false, 'live'] as const)
    for (const watching of [true, false])
      it(`asks for a new address when Safari's player gives up on a live game${autoPlay === 'live' ? ' opened at its Videos' : ''}, and ${watching ? 'plays it as the viewer was' : 'leaves it paused as the viewer had it'}`, async function () {
        this.timeout(20000)
        const canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
        Object.defineProperty(proto, 'canPlayType', {
          configurable: true,
          value: () => 'maybe'
        })
        try {
          let asks = 0
          await page(
            [{ ...videoOf('v1', START), status: 'live' }],
            { autoPlay },
            {
              playback: async videoId => {
                asks += 1
                return {
                  ...playable(videoId),
                  url: `/media/${videoId}/master.m3u8?ask=${asks}`
                }
              }
            }
          )
          const first = inline()
          expect(first.src).includes('ask=1')
          await act(async () => {
            if (watching) first.dispatchEvent(new window.Event('play'))
            else {
              // Paused by the viewer, though it started on its own.
              first.pause()
              first.dispatchEvent(new window.Event('pause'))
            }
          })
          // Four failures, each after the wait the player gives the one
          // before, and it gives up on the address.
          Object.defineProperty(first, 'error', {
            configurable: true,
            get: () => ({ code: 2 })
          })
          const before = plays.length
          for (const waitMs of [1100, 2100, 4100, 0]) {
            await act(async () => {
              first.dispatchEvent(new window.Event('error'))
              await new Promise(resolve => setTimeout(resolve, waitMs))
            })
          }
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 50))
          })
          expect(asks).equals(2)
          const video = inline()
          expect(video.src).includes('ask=2')
          expect(plays.length > before).equals(watching)
          expect(video.paused).equals(!watching)
        } finally {
          if (canPlay != null)
            Object.defineProperty(proto, 'canPlayType', canPlay)
          else Reflect.deleteProperty(proto, 'canPlayType')
        }
      })

  it("plays a live game on after Safari's player reloads itself, though the reset said pause", async function () {
    this.timeout(10000)
    const canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
    Object.defineProperty(proto, 'canPlayType', {
      configurable: true,
      value: () => 'maybe'
    })
    try {
      await page([{ ...videoOf('v1', START), status: 'live' }], {
        autoPlay: false
      })
      const video = inline()
      await act(async () => {
        await video.play()
        video.dispatchEvent(new window.Event('play'))
      })
      Object.defineProperty(video, 'error', {
        configurable: true,
        get: () => ({ code: 2 })
      })
      const before = plays.length
      await act(async () => {
        video.dispatchEvent(new window.Event('error'))
        // The element resets itself, and says it is paused.
        video.pause()
        video.dispatchEvent(new window.Event('pause'))
        await new Promise(resolve => setTimeout(resolve, 1100))
      })
      expect(plays.length, 'played with the reload').greaterThan(before)
      expect(video.paused).equals(false)
      // Once it has pictures again, a pause is the viewer's.
      await act(async () => {
        video.dispatchEvent(new window.Event('canplay'))
        video.pause()
        video.dispatchEvent(new window.Event('pause'))
        video.dispatchEvent(new window.Event('error'))
        await new Promise(resolve => setTimeout(resolve, 2100))
      })
      expect(video.paused).equals(true)
    } finally {
      if (canPlay != null) Object.defineProperty(proto, 'canPlayType', canPlay)
      else Reflect.deleteProperty(proto, 'canPlayType')
    }
  })

  it('starts a paused recording at its saved position when Videos is selected again', async function () {
    await page([videoOf('v1', START)], { initialTab: 'boxScore' })
    await select('Videos')
    const video = inline()
    video.currentTime = 44
    video.pause()
    await select('Box score')
    await select('Videos')
    // The card's new player opens at the saved second, and lands there.
    expect(openedAt('/media/v1/')).equals(44)
    expect(inline().currentTime).equals(44)
    expect(inline().paused).equals(false)
  })

  it('cancels delayed metadata playback on leaving and does not carry the request into another game', async function () {
    ready = 0
    const view = await page([videoOf('v1', START)], {
      initialTab: 'boxScore',
      autoPlay: false
    })
    await select('Videos')
    const old = inline()
    await select('Info')
    const count = plays.length
    await act(async () => {
      old.dispatchEvent(new window.Event('loadedmetadata'))
    })
    expect(plays).length(count)
    await view.rerender({ gameId: 'g2', initialTab: 'watch' })
    await act(async () => {
      inline().dispatchEvent(new window.Event('loadedmetadata'))
    })
    expect(plays).length(count)
  })

  it('plays on a quick tab return that keeps the same player mounted', async function () {
    await page([videoOf('v1', START)], { initialTab: 'watch' })
    const video = inline()
    video.currentTime = 44
    video.pause()
    await act(async () => {
      for (const name of ['Info', 'Videos'])
        document
          .querySelector<HTMLElement>(
            `[aria-label="Game sections"] [aria-label="${name}"]`
          )!
          .click()
    })
    expect(inline()).equals(video)
    expect(video.currentTime).equals(44)
    expect(video.paused).equals(false)
  })

  it('waits for a delayed playback address and cancels a request whose tab was left', async function () {
    let deliver: (value: Playback) => void = () => undefined
    await page(
      [videoOf('v1', START)],
      { initialTab: 'boxScore', autoPlay: false },
      {
        playback: async () =>
          await new Promise<Playback>(resolve => {
            deliver = resolve
          })
      }
    )
    await select('Videos')
    expect(plays).length(0)
    await select('Info')
    await act(async () => {
      deliver(playable('v1'))
    })
    expect(plays).length(0)
    await select('Videos')
    expect(inline().paused).equals(false)
    expect(plays).includes(inline())
  })
})

describe('a game’s highlights (U26)', function () {
  this.timeout(15_000)

  const TITLES = ['First single', 'Second single', 'Third single']
  const row = (title: string): HTMLElement =>
    document.querySelector<HTMLElement>(
      `[aria-label="Play highlight: ${title}"]`
    )!
  const titles = (): string[] =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-label^="Play highlight: "]'
      )
    ].map(node => node.getAttribute('aria-label')!)
  const paneOf = (width: number): PaneFrame => ({
    x: 0,
    y: 0,
    width,
    height: 800
  })

  for (const [layout, width, columns] of [
    ['the page', 800, 2],
    ['the side-by-side pane', 1280, 1]
  ] as const)
    it(`marks the chosen row and seeks to it in ${layout}`, async function () {
      await page(
        [videoOf('v1', START)],
        {},
        { highlights: TITLES, frame: paneOf(width) }
      )
      expect(listProps().numColumns).equals(columns)
      const video = inline()
      drive(video, 0)
      const unmarked = row('First single').className
      await act(async () => {
        row('Second single').click()
      })
      expect(listProps().extraData).deep.equals({
        activeEventId: 'e2',
        signedIn: true,
        // The game's start, which the rows' times are read from: none here.
        zeroMs: null
      })
      expect(row('Second single').className).not.equals(unmarked)
      expect(row('First single').className).equals(unmarked)
      expect(video.currentTime).equals(240)
      await act(async () => {
        row('Third single').click()
      })
      expect(listProps().extraData).deep.equals({
        activeEventId: 'e3',
        signedIn: true,
        // The game's start, which the rows' times are read from: none here.
        zeroMs: null
      })
      expect(row('Second single').className).equals(unmarked)
      expect(row('Third single').className).not.equals(unmarked)
      expect(video.currentTime).equals(360)
    })

  it('follows its width, and every row comes along to another layout', async function () {
    const frame = paneOf(390)
    const view = await page(
      [videoOf('v1', START)],
      {},
      { highlights: TITLES, frame }
    )
    expect(listProps().numColumns).equals(1)
    frame.width = 800
    await view.rerender({})
    expect(listProps().numColumns).equals(2)
    frame.width = 1280
    await view.rerender({})
    expect(listProps().numColumns).equals(1)
    expect(titles()).length(3)
  })

  it('plays from a row drawn before the stream had answered', async function () {
    let answer: () => void = () => undefined
    await page(
      [videoOf('v1', START)],
      {},
      {
        highlights: TITLES,
        playback: async videoId => {
          await new Promise<void>(resolve => {
            answer = resolve
          })
          return playable(videoId)
        }
      }
    )
    expect(titles()).length(3)
    await act(async () => {
      answer()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    const video = inline()
    const { played } = drive(video, 0)
    await act(async () => {
      row('First single').click()
    })
    expect(played()).greaterThan(0)
    expect(video.muted).equals(false)
  })

  it('says why in place of a list with nothing to draw', async function () {
    await page([videoOf('v1', START)])
    expect(titles()).length(0)
    expect(document.body.textContent).includes(lstrings.highlights_none)
  })
})

describe('another angle, at the same moment (U23)', function () {
  this.timeout(20_000)

  /** Picks the angle at `index` from the strip above the picture. */
  async function pick(index: number): Promise<void> {
    const tab = document.querySelectorAll<HTMLElement>(
      '[aria-label="Camera angles"] [role="tab"]'
    )[index]
    if (tab == null) throw new Error(`no angle ${index}`)
    await act(async () => {
      tab.click()
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
  }

  it('lands where the new angle’s own timeline puts the moment, once it can be sought to', async function () {
    const start = Date.parse(START)
    // v2's pictures begin thirty seconds after its start says.
    await page(
      [videoOf('v1', START), videoOf('v2', START)],
      {},
      {
        timelines: { v2: [[0, start + 30_000]] }
      }
    )
    const video = inline()
    drive(video, 100)
    video.play = async () => undefined
    await pick(1)
    // The new source: not yet seekable past fifty seconds.
    const seekable = { end: 50 }
    const { played } = drive(video, 0, seekable)
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime, 'held until it is seekable').equals(0)
    seekable.end = 120
    await act(async () => {
      video.dispatchEvent(new window.Event('progress'))
    })
    expect(video.currentTime).closeTo(70, 0.001)
    expect(played()).equals(0)
  })

  it('lands on the last picture of a recording shorter than the moment, rather than waiting', async function () {
    // v2's row says ten minutes; its file holds five.
    await page(
      [
        { ...videoOf('v1', START), durationSec: 900 },
        { ...videoOf('v2', START), durationSec: 600 }
      ],
      {}
    )
    const video = inline()
    drive(video, 400)
    video.play = async () => undefined
    await pick(1)
    // The file ends at 300 s and can be sought to its end.
    const { played } = drive(video, 0, { end: 300 })
    Object.defineProperty(video, 'duration', {
      configurable: true,
      get: () => 300
    })
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(300, 0.001)
    expect(played()).equals(0)
  })

  it('opens the new angle at the unrounded moment it switches at, and lands there', async function () {
    // v2 began 12.25 s after v1: the same moment is 12.25 s earlier in it.
    const v1 = videoOf('v1', START)
    const v2 = videoOf('v2', new Date(Date.parse(START) + 12_250).toISOString())
    await page([v1, v2])
    const video = inline()
    drive(video, 100.3)
    video.play = async () => undefined
    await pick(1)
    const moment = sameMoment(v1, v2, 100.3)
    expect(moment).closeTo(88.05, 1e-9)
    expect(openedAt('/media/v2/')).closeTo(moment, 1e-9)
    drive(video, 0)
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await waitToLand()
    expect(video.currentTime).closeTo(moment, 0.001)
  })

  it('copies the position, kept inside, to or from a recording with no start', async function () {
    await page([videoOf('v1', START), videoOf('u1', null)])
    const video = inline()
    drive(video, 100)
    await pick(1)
    drive(video, 0)
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    expect(video.currentTime).equals(100)
  })
})

describe('a browser that cannot play the video (U32)', function () {
  let mediaSource: PropertyDescriptor | undefined
  beforeEach(function () {
    mediaSource = Object.getOwnPropertyDescriptor(globalThis, 'MediaSource')
    // No HEVC through Media Source, and no HLS of its own.
    Object.defineProperty(globalThis, 'MediaSource', {
      configurable: true,
      value: { isTypeSupported: () => false }
    })
  })
  afterEach(async function () {
    // The grid is portalled into the body: React takes it out first.
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    if (mediaSource == null) Reflect.deleteProperty(globalThis, 'MediaSource')
    else Object.defineProperty(globalThis, 'MediaSource', mediaSource)
  })

  it('says so in place of the picture, with nothing to open', async function () {
    const view = await page([videoOf('v1', START)], {}, { highlight: true })
    expect(document.body.textContent).includes(lstrings.video_not_supported)
    expect(document.querySelector('#root video, body > div video')).equals(null)
    expect(document.querySelector('[data-testid="gameVideoOpen"]')).equals(null)
    // Nor does a highlight open the player on it.
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )!
        .click()
    })
    expect(view.changes.some(change => change.from != null)).equals(false)
  })

  it('says so on every tile of All Angles, attaching nothing', async function () {
    await page([videoOf('v1', START), videoOf('v2', START)], {
      angles: ['v1', 'v2'],
      audioId: 'v1'
    })
    const states = [...document.querySelectorAll('[data-tile-state]')].map(
      tile => tile.getAttribute('data-tile-state')
    )
    expect(states).deep.equals(['unsupported', 'unsupported'])
    const said = [...document.querySelectorAll('div')].filter(
      node => node.textContent === lstrings.video_not_supported
    )
    expect(said.length).at.least(2)
    for (const video of document.querySelectorAll('video'))
      expect(video.getAttribute('src')).equals(null)
  })
})

describe('a browser that decodes H.264 and not HEVC (U10)', function () {
  let mediaSource: PropertyDescriptor | undefined
  beforeEach(function () {
    mediaSource = Object.getOwnPropertyDescriptor(globalThis, 'MediaSource')
    // Google Chrome on Linux: H.264 through Media Source, no HEVC, and no
    // HLS of its own.
    Object.defineProperty(globalThis, 'MediaSource', {
      configurable: true,
      value: { isTypeSupported: (type: string) => type.includes('avc1') }
    })
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    if (mediaSource == null) Reflect.deleteProperty(globalThis, 'MediaSource')
    else Object.defineProperty(globalThis, 'MediaSource', mediaSource)
  })

  it('plays an H.264 video in place', async function () {
    await page([{ ...videoOf('v1', START), codecs: 'avc1' }])
    expect(document.body.textContent).not.includes(lstrings.video_not_supported)
    expect(inline()).not.equals(null)
  })

  it('says an HEVC one cannot play here', async function () {
    await page([{ ...videoOf('v1', START), codecs: 'hvc1' }])
    expect(document.body.textContent).includes(lstrings.video_not_supported)
    expect(inline()).equals(null)
  })

  it('says only this camera’s video cannot play where another of the game’s can', async function () {
    await page([
      { ...videoOf('v1', START), codecs: 'hvc1' },
      { ...videoOf('v2', START), codecs: 'avc1' }
    ])
    expect(document.body.textContent).includes(
      lstrings.video_not_supported_camera
    )
    expect(document.body.textContent).not.includes(lstrings.video_not_supported)
  })

  /** A live video's row, and the server's answer before its first segment. */
  const starting = (
    codecs: string | null
  ): ReturnType<typeof asVideoSummary> => ({
    ...videoOf('v1', START),
    status: 'live',
    codecs
  })
  const noFilesYet = async (videoId: string): Promise<Playback> => ({
    ...playable(videoId),
    url: null,
    unavailable: true
  })
  const spinner = (): Element | null =>
    document.querySelector('[role="progressbar"]')

  it('is getting ready, not unavailable, while a live video waits for its first segment', async function () {
    await page([starting('avc1')], {}, { playback: noFilesYet })
    expect(spinner()).not.equals(null)
    expect(document.body.textContent).not.includes(
      lstrings.game_video_unavailable
    )
    expect(document.body.textContent).not.includes(lstrings.video_not_supported)
  })

  it('is getting ready while a live video’s codec is unknown, then says what its address says of it', async function () {
    let ready = false
    await page(
      [starting(null)],
      {},
      {
        playback: async videoId =>
          ready
            ? { ...playable(videoId), codecs: 'hvc1' }
            : await noFilesYet(videoId)
      }
    )
    expect(spinner()).not.equals(null)
    expect(document.body.textContent).not.includes(lstrings.video_not_supported)
    ready = true
    // It asks again after `LIVE_PLAYBACK_RETRY_MS`.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(document.body.textContent).includes(lstrings.video_not_supported)
    expect(inline()).equals(null)
  })

  it('plays heard a highlight chosen before a live video’s codec is known', async function () {
    let ready = false
    await page(
      [starting(null)],
      {},
      {
        highlight: true,
        playback: async videoId =>
          ready
            ? { ...playable(videoId), codecs: 'avc1' }
            : await noFilesYet(videoId)
      }
    )
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )!
        .click()
    })
    ready = true
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(inline().muted).equals(false)
  })

  it('says a live HEVC video cannot play here before its address is known', async function () {
    await page(
      [starting('hvc1')],
      {},
      { playback: async () => await new Promise<Playback>(() => undefined) }
    )
    expect(document.body.textContent).includes(lstrings.video_not_supported)
    expect(spinner()).equals(null)
  })

  it('says a finished video whose files are gone is unavailable', async function () {
    await page(
      [{ ...videoOf('v1', START), codecs: 'avc1' }],
      {},
      { playback: noFilesYet }
    )
    expect(document.body.textContent).includes(lstrings.game_video_unavailable)
    expect(spinner()).equals(null)
  })

  it('plays the H.264 tile of All Angles and says so on the HEVC one', async function () {
    await page(
      [
        { ...videoOf('v1', START), codecs: 'hvc1' },
        { ...videoOf('v2', START), codecs: 'avc1' }
      ],
      { angles: ['v1', 'v2'], audioId: 'v1' }
    )
    const states = [...document.querySelectorAll('[data-tile-state]')].map(
      tile => tile.getAttribute('data-tile-state')
    )
    expect(states[0]).equals('unsupported')
    expect(states[1]).not.equals('unsupported')
    const heard = [...document.querySelectorAll('[data-tile-state]')].map(
      tile => tile.getAttribute('data-heard')
    )
    expect(heard).deep.equals(['false', 'true'])
  })
})

describe('the videos page on the game clock (M4)', function () {
  this.timeout(20_000)
  let platformWas: typeof Platform.OS | null = null
  const asApp = (): void => {
    platformWas ??= Platform.OS
    Platform.OS = 'ios'
  }
  afterEach(function () {
    if (platformWas != null) Platform.OS = platformWas
    platformWas = null
  })

  /** Zero: the game's start. */
  const Z = Date.parse(START)
  const iso = (ms: number): string => new Date(ms).toISOString()
  /**
   * `a` starts a minute before zero and dropped out from 1:00 to 1:30, a gap
   * its recording closed; `b` starts at 0:30.
   */
  const a = videoOf('a', iso(Z - 60_000))
  const b = videoOf('b', iso(Z + 30_000))
  const timelines: Record<string, Array<[number, number]>> = {
    a: [
      [0, Z - 60_000],
      [120_000, Z + 90_000]
    ],
    b: [[0, Z + 30_000]]
  }
  const angle = (
    videoId: string,
    spans: Array<[number, number]>
  ): GameClock['angles'][number] => ({
    videoId,
    label: videoId,
    spans,
    source: 'sei',
    confidence: 'frame',
    live: false,
    throughMs: null,
    unplaceable: false
  })
  const clock: GameClock = {
    zeroMs: Z,
    firstPictureMs: Z - 60_000,
    live: false,
    angles: [
      angle('a', [
        [Z - 60_000, Z + 60_000],
        [Z + 90_000, Z + 270_000]
      ]),
      angle('b', [[Z + 30_000, Z + 330_000]])
    ]
  }
  const label = (): string =>
    document.querySelector('[data-testid="gameClockLabel"]')?.textContent ?? ''
  const notice = (): string | null =>
    document.querySelector('[data-testid="parkedNotice"]')?.textContent ?? null
  async function pick(index: number): Promise<void> {
    const tab = document.querySelectorAll<HTMLElement>(
      '[aria-label="Camera angles"] [role="tab"]'
    )[index]
    await act(async () => {
      tab.click()
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
  }
  const loaded = async (video: HTMLVideoElement): Promise<void> => {
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    await act(async () => {
      video.dispatchEvent(new window.Event('timeupdate'))
      await new Promise(resolve => setTimeout(resolve, 30))
    })
  }
  const badge = (eventId: string): string =>
    document.querySelector(`[data-testid="game-highlight-${eventId}"]`)
      ?.textContent ?? ''

  it('opens a link’s moment in a hole parked under the notice, and another angle chosen there plays at the same label', async function () {
    const moments: Array<{ gameAt?: number; at?: number }> = []
    await page(
      [a, b],
      {
        initialVideoId: 'a',
        gameAt: 75,
        autoPlay: false,
        onMoment: (_videoId, moment) => {
          moments.push(moment)
        }
      },
      { startAt: START, clock, timelines }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(notice()).equals(lstrings.angles_hole)
    expect(label()).equals('0:01:15')
    // `b` has pictures there: chosen in the strip, it plays at that moment.
    await pick(1)
    drive(video, 0)
    await loaded(video)
    expect(notice()).equals(null)
    expect(video.currentTime).closeTo(45, 0.01)
    // The seek done, the card reads its player again.
    Object.defineProperty(video, 'duration', {
      configurable: true,
      get: () => 300
    })
    await act(async () => {
      video.dispatchEvent(new window.Event('seeked'))
    })
    expect(label()).equals('0:01:15')
    // The address says it on the game clock.
    expect(moments.at(-1)?.gameAt).equals(75)
  })

  it('waits for a clock slower than the video, and still parks a link’s moment in a hole', async function () {
    let answer = (): void => undefined
    const clockAfter = new Promise<void>(resolve => {
      answer = resolve
    })
    await page(
      [a, b],
      { initialVideoId: 'a', gameAt: 75, autoPlay: false },
      { startAt: START, clock, timelines, clockAfter }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    // The video and its timeline are in, the clock is not: nothing is sought.
    expect(notice()).equals(null)
    expect(video.currentTime).equals(0)
    await act(async () => {
      answer()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(notice()).equals(lstrings.angles_hole)
    expect(label()).equals('0:01:15')
  })

  it('lands a link’s moment without the clock once it has had its time', async function () {
    await page(
      [a, b],
      { initialVideoId: 'a', gameAt: 100, autoPlay: false },
      {
        startAt: START,
        clock,
        timelines,
        clockAfter: new Promise<void>(() => undefined)
      }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(video.currentTime).equals(0)
    await waitToLand()
    // 1:40 on the clock, ten seconds past where `a` picks up again.
    expect(video.currentTime).closeTo(130, 0.01)
  })

  it('lands a link’s moment at once when the clock’s read fails', async function () {
    let fail = (_error: Error): void => undefined
    const clockAfter = new Promise<void>((_resolve, reject) => {
      fail = reject
    })
    await page(
      [a, b],
      { initialVideoId: 'a', gameAt: 100, autoPlay: false },
      { startAt: START, clock, timelines, clockAfter }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(video.currentTime).equals(0)
    await act(async () => {
      fail(new HttpError('offline', 'No signal'))
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    // Not after the two seconds a clock on its way is given.
    expect(video.currentTime).closeTo(130, 0.01)
  })

  it('stays at a highlight chosen while a link’s moment waits for the clock', async function () {
    let answer = (): void => undefined
    const clockAfter = new Promise<void>(resolve => {
      answer = resolve
    })
    await page(
      [a, b],
      { initialVideoId: 'a', gameAt: 75, autoPlay: false },
      {
        startAt: START,
        clock,
        timelines,
        clockAfter,
        highlight: true,
        highlightWalls: [Z + 125_000]
      }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(video.currentTime).equals(0)
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )!
        .click()
    })
    // 2:05 on the clock is 155 s into `a`, past its closed gap.
    expect(video.currentTime).closeTo(155, 0.01)
    await act(async () => {
      answer()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(notice()).equals(null)
    expect(video.currentTime).closeTo(155, 0.01)
    await waitToLand()
    expect(notice()).equals(null)
    expect(video.currentTime).closeTo(155, 0.01)
  })

  /** Presses the card at these fractions of it, its controls shown first. */
  async function pressCard(x: number, y: number): Promise<void> {
    const layer = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoZones"]'
    )!
    // The card's own size, which its layer covers.
    const box = layer.parentElement!.style
    const size = [box.width, box.height].map(Number.parseFloat)
    for (const [atX, atY] of [
      [0.5, 0.03],
      [x, y]
    ])
      for (const type of ['mousedown', 'mouseup'])
        await act(async () => {
          layer.dispatchEvent(
            new window.MouseEvent(type, {
              bubbles: true,
              clientX: size[0] * atX,
              clientY: size[1] * atY,
              button: 0,
              buttons: type === 'mouseup' ? 0 : 1
            })
          )
        })
  }
  /** To the middle of the line: 0:02:15 on the clock, 150 s off it. */
  const scrub = async (): Promise<void> => {
    await pressCard(0.5, 0.9)
  }
  const skip = async (): Promise<void> => {
    await pressCard(0.85, 0.5)
  }
  const back = async (): Promise<void> => {
    await pressCard(0.15, 0.5)
  }
  /** The page's player, 300 s long, at 0 and paused. */
  const player = (seekableTo?: { end: number }): HTMLVideoElement => {
    const video = inline()
    drive(video, 0, seekableTo)
    Object.defineProperty(video, 'duration', {
      configurable: true,
      get: () => 300
    })
    return video
  }
  const pause = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  const covered = async (view: Page): Promise<void> => {
    sceneShown = false
    await view.rerender({})
    sceneShown = true
    await view.rerender({})
  }

  // A move made while the picture is still on its way to a moment: it goes
  // where the viewer went, playing if it was to play and paused if not.
  for (const plays of [true, false]) {
    const as = plays ? 'playing' : 'paused'
    const open = async (
      props: Partial<React.ComponentProps<typeof GameScreen>>,
      options: Parameters<typeof page>[2] = {}
    ): Promise<Page> =>
      await page(
        [a, b],
        { initialVideoId: 'a', autoPlay: plays, ...props },
        { startAt: START, clock, timelines, ...options }
      )
    const at = (video: HTMLVideoElement, sec: number): void => {
      expect(notice()).equals(null)
      expect(video.currentTime).closeTo(sec, 0.6)
      expect(video.paused).equals(!plays)
    }

    it(`goes, ${as}, where the viewer moved before a link’s moment had loaded`, async function () {
      await open({ gameAt: 100 })
      const video = player()
      await scrub()
      expect(label()).equals('0:02:15')
      await loaded(video)
      at(video, 165)
    })

    it(`steps, ${as}, from a link’s moment that has not loaded, once for each press`, async function () {
      await open({ gameAt: 100 })
      const video = player()
      await skip()
      expect(label()).equals('0:01:50')
      await skip()
      expect(label()).equals('0:02:00')
      await back()
      await loaded(video)
      at(video, 140)
    })

    it(`goes, ${as}, where the viewer moved while a link’s moment waits for the clock`, async function () {
      for (const [move, sec] of [
        [scrub, 150],
        [skip, 140]
      ] as const) {
        let answer = (): void => undefined
        const clockAfter = new Promise<void>(resolve => {
          answer = resolve
        })
        await open({ gameAt: 100 }, { clockAfter })
        const video = player()
        await loaded(video)
        expect(video.currentTime).equals(0)
        await move()
        answer()
        await pause(30)
        at(video, sec)
        await pause(2200)
        at(video, sec)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
        forgetGameClocks()
      }
    })

    it(`goes, ${as}, where the viewer moved, not to the link, when the clock’s read fails`, async function () {
      let fail = (_error: Error): void => undefined
      const clockAfter = new Promise<void>((_resolve, reject) => {
        fail = reject
      })
      await open({ gameAt: 100 }, { clockAfter })
      const video = player()
      await loaded(video)
      await skip()
      expect(video.currentTime).equals(0)
      fail(new HttpError('offline', 'No signal'))
      await pause(30)
      at(video, 140)
    })

    it(`parks, ${as}, where the viewer stepped into a hole before the picture had loaded`, async function () {
      await open({ gameAt: 98 })
      const video = player()
      await back()
      await loaded(video)
      expect(notice()).equals(lstrings.angles_hole)
      expect(video.paused).equals(true)
      await pause(2600)
      if (plays) {
        // Its clock ran on to the next picture, and it plays from there.
        at(video, 120)
        return
      }
      expect(notice()).equals(lstrings.angles_hole)
      expect(label()).equals('0:01:28')
    })

    for (const [how, move, sec] of [
      ['scrubbed', scrub, 105],
      ['skipped', skip, 80]
    ] as const)
      it(`goes, ${as}, where the viewer ${how} while another angle loads`, async function () {
        await open({ gameAt: 100 })
        const first = player()
        await loaded(first)
        at(first, 130)
        await pick(1)
        const video = player()
        await move()
        await loaded(video)
        at(video, sec)
      })

    it(`steps, ${as}, from an older link’s seconds that have not loaded`, async function () {
      await open({ startAtSec: 140 })
      const video = player()
      await skip()
      await loaded(video)
      at(video, 150)
    })

    it(`goes, ${as}, where the viewer scrubbed before a picture with no moment of its own had loaded`, async function () {
      await open({})
      const video = player()
      await scrub()
      await loaded(video)
      at(video, 165)
    })

    it(`goes, ${as}, where the viewer moved as a covered page’s picture loads again`, async function () {
      for (const [move, sec] of [
        [scrub, 165],
        [skip, 140]
      ] as const) {
        const view = await open({ gameAt: 100 })
        const before = player()
        await loaded(before)
        at(before, 130)
        await covered(view)
        const video = player()
        await move()
        await loaded(video)
        at(video, sec)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
        forgetGameClocks()
      }
    })

    for (const [how, move, sec] of [
      ['scrubbed', scrub, 165],
      ['skipped', skip, 140]
    ] as const) {
      it(`goes, ${as}, where the viewer ${how} before a live picture had loaded`, async function () {
        const liveClock: GameClock = {
          ...clock,
          live: true,
          angles: clock.angles.map(one => ({ ...one, live: true }))
        }
        await page(
          [
            { ...a, status: 'live', durationSec: null },
            { ...b, status: 'live', durationSec: null }
          ],
          { initialVideoId: 'a', gameAt: 100, autoPlay: plays },
          { startAt: START, clock: liveClock, timelines }
        )
        const video = player({ end: 300 })
        await move()
        await loaded(video)
        at(video, sec)
      })

      it(`goes, ${as}, where the viewer ${how} before a picture that has just ended had loaded`, async function () {
        const settling: GameClock = {
          ...clock,
          angles: clock.angles.map(one => ({ ...one, settling: true }))
        }
        await open({ gameAt: 100 }, { clock: settling })
        const video = player()
        await move()
        await loaded(video)
        at(video, sec)
      })
    }

    it(`plays a highlight chosen before the picture has loaded, ${as} before, and goes where the viewer moves from it`, async function () {
      for (const [move, sec] of [
        [skip, 165],
        [scrub, 165]
      ] as const) {
        await open(
          { gameAt: 100 },
          { highlight: true, highlightWalls: [Z + 125_000] }
        )
        const video = player()
        await act(async () => {
          document
            .querySelector<HTMLElement>(
              '[aria-label="Play highlight: Selected single"]'
            )!
            .click()
        })
        await move()
        await loaded(video)
        expect(notice()).equals(null)
        expect(video.currentTime).closeTo(sec, 0.6)
        expect(video.paused).equals(false)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
        forgetGameClocks()
      }
    })

    const highlight = async (): Promise<void> => {
      await act(async () => {
        document
          .querySelector<HTMLElement>(
            '[aria-label="Play highlight: Selected single"]'
          )!
          .click()
      })
    }
    const withHighlight = (
      seconds: number,
      more: Parameters<typeof page>[2] = {}
    ): Parameters<typeof page>[2] => ({
      highlight: true,
      highlightWalls: [Z + seconds * 1000],
      ...more
    })
    const section = async (name: string): Promise<void> => {
      await act(async () => {
        document
          .querySelector<HTMLElement>(
            `[aria-label="Game sections"] [aria-label="${name}"]`
          )!
          .click()
      })
      await pause(30)
    }

    it(`steps on the game clock into an outage from a highlight, or older seconds, that has not loaded, opened ${as}`, async function () {
      // 0:01:35, five seconds past the outage: ten back is inside it.
      await open({ gameAt: 100 }, withHighlight(95))
      const video = player()
      await highlight()
      await back()
      expect(label()).equals('0:01:25')
      await loaded(video)
      expect(notice()).equals(lstrings.angles_hole)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      document.body.replaceChildren()
      forgetGameClocks()
      await open({ startAtSec: 125 })
      const second = player()
      await back()
      await loaded(second)
      expect(notice()).equals(lstrings.angles_hole)
    })

    it(`waits with a highlight inside an outage until the picture has loaded, opened ${as}, and steps from it`, async function () {
      await open({}, withHighlight(75))
      const video = player()
      await highlight()
      expect(label()).equals('0:01:15')
      await skip()
      expect(label()).equals('0:01:25')
      await loaded(video)
      expect(notice()).equals(lstrings.angles_hole)
      expect(video.paused).equals(true)
      // Highlights play: the clock runs on to the next picture.
      await pause(5600)
      expect(notice()).equals(null)
      expect(video.currentTime).closeTo(120, 0.6)
      expect(video.paused).equals(false)
    })

    it(`lands a highlight, opened ${as}, by points that come after the picture`, async function () {
      let answer = (): void => undefined
      const timelineAfter = new Promise<void>(resolve => {
        answer = resolve
      })
      await open({}, withHighlight(125, { timelineAfter }))
      const video = player()
      await highlight()
      await loaded(video)
      // The server's own seconds until then.
      expect(video.currentTime).equals(120)
      answer()
      await pause(30)
      expect(video.currentTime).closeTo(155, 0.01)
      expect(video.paused).equals(false)
    })

    it(`does not replay a highlight, opened ${as}, that plays while its points are waited for`, async function () {
      await open(
        {},
        withHighlight(125, { timelineAfter: new Promise(() => undefined) })
      )
      const video = player()
      await highlight()
      await loaded(video)
      video.currentTime = 121.5
      await waitToLand()
      expect(video.currentTime).equals(121.5)
    })

    it(`leaves a highlight, opened ${as}, paused where the viewer paused it while its points were waited for`, async function () {
      await open(
        {},
        withHighlight(125, { timelineAfter: new Promise(() => undefined) })
      )
      const video = player()
      await highlight()
      await loaded(video)
      await act(async () => {
        video.pause()
        video.dispatchEvent(new window.Event('pause'))
      })
      await waitToLand()
      expect(video.paused).equals(true)
    })

    it(`goes to a highlight chosen as a picture that had played, opened ${as}, loads afresh`, async function () {
      await open({ gameAt: 100 }, withHighlight(125))
      const video = player()
      await loaded(video)
      at(video, 130)
      // Loading afresh, its player puts back where it was as it comes in.
      await highlight()
      video.currentTime = 130
      await loaded(video)
      expect(video.currentTime).closeTo(155, 0.01)
      expect(video.paused).equals(false)
    })

    it(`waits for a picture that loads afresh before its points are in, ${as}`, async function () {
      let answer = (): void => undefined
      const timelineAfter = new Promise<void>(resolve => {
        answer = resolve
      })
      await open({ gameAt: 100 }, { timelineAfter })
      const video = player()
      await loaded(video)
      await act(async () => {
        video.dispatchEvent(new window.Event('emptied'))
      })
      answer()
      await pause(30)
      expect(video.currentTime).equals(0)
      await loaded(video)
      at(video, 130)
    })

    it(`opens at a highlight, or another angle, chosen before the address has come, opened ${as}`, async function () {
      for (const [chosen, sec, from] of [
        // An older link's seconds, taken along by the wall time they are: 100 s
        // into `a` is 10 s into `b`.
        ['angle', 10, { startAtSec: 100 }],
        ['highlight', 155, { gameAt: 100 }],
        ['angle', 70, { gameAt: 100 }]
      ] as const) {
        let answer = (): void => undefined
        const address = new Promise<void>(resolve => {
          answer = resolve
        })
        await open(
          from,
          withHighlight(125, {
            playback: async videoId => {
              await address
              return playable(videoId)
            }
          })
        )
        if (chosen === 'highlight') await highlight()
        else await pick(1)
        await act(async () => {
          answer()
        })
        await pause(50)
        const video = player()
        await loaded(video)
        expect(video.currentTime).closeTo(sec, 0.01)
        if (chosen === 'highlight') {
          expect(video.paused).equals(false)
          // Heard, as one chosen with the address in is.
          expect(video.muted).equals(false)
        } else at(video, sec)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
        forgetGameClocks()
      }
    })

    it(`in the app, opens the player on a highlight chosen before the address has come, once it has, opened ${as}`, async function () {
      asApp()
      for (const then of [
        'stays',
        'angle',
        'left',
        'back',
        'covered',
        'angles'
      ] as const) {
        let answer = (): void => undefined
        const address = new Promise<void>(resolve => {
          answer = resolve
        })
        const view = await open(
          { gameAt: 100 },
          withHighlight(125, {
            playback: async videoId => {
              await address
              return playable(videoId)
            }
          })
        )
        await highlight()
        expect(view.changes).deep.equals([])
        if (then === 'angle') await pick(1)
        if (then === 'left') await section('Box score')
        if (then === 'back') await view.rerender({ initialTab: 'boxScore' })
        if (then === 'angles') await view.rerender({ angles: ['a', 'b'] })
        if (then === 'covered') {
          sceneShown = false
          await view.rerender({})
        }
        await act(async () => {
          answer()
        })
        await pause(50)
        if (then === 'left') await section('Videos')
        if (then === 'back') await view.rerender({ initialTab: 'watch' })
        if (then === 'angles') await view.rerender({ angles: undefined })
        sceneShown = true
        await view.rerender({})
        const opened = view.changes.filter(one => one.from != null)
        // Not for a viewer who has gone on to anything else.
        expect(opened.length, then).equals(then === 'stays' ? 1 : 0)
        if (then === 'stays')
          expect(opened[0].from).deep.include({
            videoId: 'a',
            wallMs: Z + 125_000,
            untilWallMs: Z + 133_000
          })
        // Once: the page covered and shown again opens nothing more.
        await covered(view)
        expect(view.changes.filter(one => one.from != null).length).equals(
          opened.length
        )
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
        forgetGameClocks()
      }
    })

    it(`comes back where it was, ${as}, when Back leaves Videos and Forward returns`, async function () {
      const view = await open({})
      const first = player()
      await loaded(first)
      first.currentTime = 100
      if (plays) await first.play()
      else first.pause()
      await view.rerender({ initialTab: 'boxScore' })
      await pause(400)
      await view.rerender({ initialTab: 'watch' })
      const video = player()
      expect(video).not.equals(first)
      await loaded(video)
      at(video, 100)
    })

    it(`moves on, ${as}, from the moment left, when Back returns before Videos has slid away`, async function () {
      const undo = preferMotion(false)
      try {
        const view = await open({ gameAt: 75 })
        const video = player()
        await loaded(video)
        await waitToLand()
        expect(notice()).not.equals(null)
        await section('Box score')
        await view.rerender({ initialTab: 'boxScore' })
        await view.rerender({ initialTab: 'watch' })
        expect(inline(), 'the same player').equals(video)
        const left = label()
        await back()
        expect(label()).not.equals(left)
      } finally {
        undo()
      }
    })

    it(`comes back to a live game left before it had loaded ${as} as it was, by the browser’s Back`, async function () {
      const view = await page(
        [{ ...a, status: 'live', durationSec: null }],
        { initialVideoId: 'a', autoPlay: false },
        { startAt: START }
      )
      const first = player({ end: 300 })
      if (plays) await first.play()
      await section('Box score')
      await view.rerender({ initialTab: 'boxScore' })
      // Slid away: Back mounts a player of its own.
      await pause(400)
      const playing: boolean[] = []
      const media = window.HTMLMediaElement.prototype
      const play = Object.getOwnPropertyDescriptor(media, 'play')!
      media.play = async () => {
        playing.push(true)
      }
      try {
        await view.rerender({ initialTab: 'watch' })
        const video = inline()
        expect(video).not.equals(first)
        await loaded(video)
        expect(playing.length > 0).equals(plays)
      } finally {
        Object.defineProperty(media, 'play', play)
      }
    })

    it(`keeps a waiting move under a page that covers the game while its address is fetched, ${as}`, async function () {
      let answer = (): void => undefined
      const address = new Promise<void>(resolve => {
        answer = resolve
      })
      const view = await open(
        { gameAt: 100 },
        {
          playback: async videoId => {
            if (videoId === 'b') await address
            return playable(videoId)
          }
        }
      )
      const first = player()
      await loaded(first)
      at(first, 130)
      await pick(1)
      sceneShown = false
      await view.rerender({})
      await act(async () => {
        answer()
      })
      await pause(50)
      sceneShown = true
      await view.rerender({})
      const video = player()
      await loaded(video)
      at(video, 70)
    })

    it(`joins a live game at its live point after Videos is left, covered or another angle chosen before it loads, ${as}`, async function () {
      for (const how of ['left', 'covered', 'angle'] as const) {
        const view = await page(
          [a, b].map(one => ({ ...one, status: 'live', durationSec: null })),
          { initialVideoId: 'a', autoPlay: false },
          {
            startAt: START,
            clock: {
              ...clock,
              live: true,
              angles: clock.angles.map(one => ({ ...one, live: true }))
            },
            timelines
          }
        )
        const first = player({ end: 300 })
        if (plays) await first.play()
        if (how === 'left') {
          await section('Box score')
          await section('Videos')
        } else if (how === 'covered') await covered(view)
        else await pick(1)
        const video = inline()
        const wasPlaying = !video.paused
        let sought = 0
        Object.defineProperty(video, 'currentTime', {
          configurable: true,
          get: () => 0,
          set: () => {
            sought += 1
          }
        })
        await loaded(video)
        expect(sought, how).equals(0)
        if (how === 'covered') expect(wasPlaying).equals(plays)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
        forgetGameClocks()
      }
    })

    it(`keeps a highlight that has not loaded over another angle, opened ${as}, and moves on from it there`, async function () {
      for (const paused of [false, true]) {
        await open({ gameAt: 100 }, withHighlight(125))
        const first = player()
        await highlight()
        if (paused) {
          first.pause()
          first.dispatchEvent(new window.Event('pause'))
        }
        await pick(1)
        const video = player()
        await skip()
        await loaded(video)
        expect(notice()).equals(null)
        expect(video.currentTime).closeTo(105, 0.6)
        expect(video.paused).equals(paused)
        // Landed: the controls are the picture's own again.
        await skip()
        expect(video.currentTime).closeTo(115, 0.6)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
        forgetGameClocks()
      }
    })

    it(`joins a live game opened with no moment at its live point, ${as}, a skip before it loads moving nothing`, async function () {
      const live = [a, b].map(one => ({
        ...one,
        status: 'live' as const,
        durationSec: null
      }))
      const liveClock: GameClock = {
        ...clock,
        live: true,
        angles: clock.angles.map(one => ({ ...one, live: true }))
      }
      await page(
        live,
        { initialVideoId: 'a', autoPlay: plays },
        { startAt: START, clock: liveClock, timelines }
      )
      const video = player({ end: 300 })
      let sought = 0
      let time = 0
      Object.defineProperty(video, 'currentTime', {
        configurable: true,
        get: () => time,
        set: (value: number) => {
          sought += 1
          time = value
        }
      })
      await skip()
      await back()
      await loaded(video)
      expect(sought).equals(0)
      // Joined, it steps as any picture does.
      time = 200
      await skip()
      expect(time).closeTo(210, 0.6)
    })

    it(`holds the label, ${as}, where the viewer scrubbed for as long as the picture takes`, async function () {
      await open({ gameAt: 100 })
      player()
      await scrub()
      await pause(3300)
      expect(label()).equals('0:02:15')
    })

    // A move still waiting for the picture outlives what takes the picture
    // away. Skipped from 1:40 to 1:50: 140 s into `a`, 80 s into `b`.
    for (const status of ['ready', 'live'] as const) {
      const waiting = async (
        options: Parameters<typeof page>[2] = {}
      ): Promise<Page> => {
        const live = status === 'live'
        const view = await page(
          [a, b].map(one => ({
            ...one,
            status,
            durationSec: live ? null : one.durationSec
          })),
          { initialVideoId: 'a', gameAt: 100, autoPlay: plays },
          {
            startAt: START,
            clock: {
              ...clock,
              live,
              angles: clock.angles.map(one => ({ ...one, live }))
            },
            timelines,
            ...options
          }
        )
        player({ end: 300 })
        await skip()
        return view
      }
      const what = `${status === 'live' ? 'live' : 'recorded'} and ${as}`

      it(`keeps a waiting move over a switch of angle, ${what}`, async function () {
        await waiting()
        await pick(1)
        const video = player({ end: 300 })
        await loaded(video)
        at(video, 80)
      })

      it(`keeps a waiting move over leaving Videos and coming back, ${what}`, async function () {
        await waiting()
        await section('Box score')
        await section('Videos')
        const video = player({ end: 300 })
        await skip()
        await loaded(video)
        expect(notice()).equals(null)
        expect(video.currentTime).closeTo(150, 0.6)
        // Chosen again, Videos plays.
        expect(video.paused).equals(false)
      })

      it(`keeps a waiting move under a covering page, ${what}`, async function () {
        const view = await waiting()
        await covered(view)
        const video = player({ end: 300 })
        await loaded(video)
        at(video, 140)
      })

      it(`keeps a waiting move as its address fails over, ${what}`, async function () {
        this.timeout(25_000)
        const proto = window.HTMLMediaElement.prototype
        const canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
        Object.defineProperty(proto, 'canPlayType', {
          configurable: true,
          value: () => 'maybe'
        })
        try {
          let asks = 0
          const view = await waiting({
            playback: async videoId => {
              asks += 1
              return {
                ...playable(videoId),
                url: `/media/${videoId}/master.m3u8?ask=${asks}`
              }
            }
          })
          // Played once before, then loaded again: it has a place of its own.
          const before = inline()
          await loaded(before)
          at(before, 140)
          await covered(view)
          const first = player({ end: 300 })
          await skip()
          const asked = asks
          Object.defineProperty(first, 'error', {
            configurable: true,
            get: () => ({ code: 2 })
          })
          for (const waitMs of [1100, 2100, 4100, 50])
            await act(async () => {
              first.dispatchEvent(new window.Event('error'))
              await new Promise(resolve => setTimeout(resolve, waitMs))
            })
          expect(asks).equals(asked + 1)
          const video = player({ end: 300 })
          await loaded(video)
          at(video, 150)
        } finally {
          if (canPlay != null)
            Object.defineProperty(proto, 'canPlayType', canPlay)
          else Reflect.deleteProperty(proto, 'canPlayType')
        }
      })

      it(`lands a waiting move once a slow timeline is in, ${what}`, async function () {
        let answer = (): void => undefined
        await waiting({
          timelineAfter: new Promise<void>(resolve => {
            answer = resolve
          })
        })
        const video = inline()
        await loaded(video)
        expect(video.currentTime).equals(0)
        answer()
        await pause(30)
        at(video, 140)
      })

      it(`lands a waiting move by the start when the timeline fails, ${what}`, async function () {
        await waiting({
          timelineAfter: Promise.reject(new HttpError('offline', 'No signal'))
        })
        const video = inline()
        await loaded(video)
        expect(video.currentTime).equals(0)
        await waitToLand()
        at(video, 170)
      })
    }

    it(`places a stream that has ended by its recording’s own points once they are in, ${as}`, async function () {
      this.timeout(30_000)
      // The recording kept two seconds less of the gap than the stream said.
      const final: Array<[number, number]> = [
        [0, Z - 60_000],
        [118_000, Z + 90_000]
      ]
      const points = { ...timelines }
      let settled = false
      const answer = (): GameClock => ({
        ...clock,
        angles: clock.angles.map(one => ({ ...one, settling: !settled }))
      })
      await open(
        { gameAt: 100 },
        { clock: answer, timelines: points, online: true }
      )
      const video = player()
      await loaded(video)
      at(video, 130)
      points.a = final
      settled = true
      // The poll that says so, and the whole read after it.
      await pause(8800)
      await scrub()
      at(video, 163)
    })

    it(`stays parked as a stream settles, and comes back by the recording’s own points, ${as}`, async function () {
      this.timeout(30_000)
      const points = { ...timelines }
      let settled = false
      const answer = (): GameClock => ({
        ...clock,
        angles: clock.angles.map(one => ({ ...one, settling: !settled }))
      })
      await open(
        { gameAt: 80 },
        { clock: answer, timelines: points, online: true }
      )
      const video = player()
      await loaded(video)
      expect(notice()).equals(lstrings.angles_hole)
      points.a = [
        [0, Z - 60_000],
        [118_000, Z + 90_000]
      ]
      settled = true
      await pause(8800)
      expect(notice()).equals(lstrings.angles_hole)
      if (plays) {
        await pause(1800)
        at(video, 118)
        return
      }
      expect(label()).equals('0:01:20')
      expect(video.paused).equals(true)
      // From there on it steps by the final points.
      await skip()
      at(video, 118)
    })
  }

  it('goes where the viewer scrubs into a hole from a highlight still waiting for the picture', async function () {
    await page(
      [a, b],
      { initialVideoId: 'a', gameAt: 100, autoPlay: false },
      {
        startAt: START,
        clock,
        timelines,
        highlight: true,
        highlightWalls: [Z + 125_000]
      }
    )
    const video = player()
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )!
        .click()
    })
    // 0:01:20 on the clock, of a line from -1:00 to 5:30.
    await pressCard(140 / 390, 0.9)
    await loaded(video)
    expect(notice()).equals(lstrings.angles_hole)
    expect(video.paused).equals(true)
  })

  it('reads the clock again when a camera starts while the viewer stays on a recording', async function () {
    type Listener = Parameters<
      NonNullable<
        React.ComponentProps<typeof GameScreen>['socket']
      >['subscribe']
    >[1]
    let hear: Listener | undefined
    const videos = [a]
    const options = { startAt: START, clock, timelines }
    await page(
      videos,
      {
        initialVideoId: 'a',
        socket: {
          subscribe: (_gameId: string, listener: Listener) => {
            hear = listener
            return () => undefined
          }
        } as unknown as React.ComponentProps<typeof GameScreen>['socket']
      },
      options
    )
    expect(clockAsks).equals(1)
    const notify = async (): Promise<void> => {
      await act(async () => {
        hear?.({
          type: 'change',
          kind: 'game'
        } as unknown as Parameters<Listener>[0])
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }
    // A notice that changed no video asks for nothing.
    await notify()
    expect(clockAsks).equals(1)
    videos.push(b)
    await notify()
    expect(clockAsks).equals(2)
  })

  it('opens another angle chosen while parked at the cursor’s moment, not at the paused picture’s', async function () {
    await page(
      [a, b],
      { initialVideoId: 'a', gameAt: 75, autoPlay: false },
      { startAt: START, clock, timelines }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(notice()).equals(lstrings.angles_hole)
    // The paused picture is 1:50 into `a`, 0:00:50 on the clock and 0:20
    // into `b`; the parked cursor is at 0:01:15, 0:45 into `b`.
    drive(video, 110)
    await pick(1)
    expect(openedAt('/media/b/')).closeTo(45, 0.01)
  })

  /** Parked by a link in `a`'s hole at 0:01:15, paused. */
  async function parkedInHole(): Promise<Page> {
    const view = await page(
      [a, b],
      { initialVideoId: 'a', gameAt: 75, autoPlay: false },
      { startAt: START, clock, timelines }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(notice()).equals(lstrings.angles_hole)
    expect(label()).equals('0:01:15')
    return view
  }

  it('comes back to Videos parked at the clock’s moment, not at the paused picture', async function () {
    await parkedInHole()
    const section = async (name: string): Promise<void> => {
      await act(async () => {
        document
          .querySelector<HTMLElement>(
            `[aria-label="Game sections"] [aria-label="${name}"]`
          )!
          .click()
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30))
      })
    }
    await section('Box score')
    await section('Videos')
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(notice()).equals(lstrings.angles_hole)
    expect(label()).equals('0:01:15')
  })

  it('comes back from under a covering screen parked at the clock’s moment', async function () {
    const view = await parkedInHole()
    sceneShown = false
    await view.rerender({})
    sceneShown = true
    await view.rerender({})
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(notice()).equals(lstrings.angles_hole)
    expect(label()).equals('0:01:15')
  })

  it('reads a highlight row’s time on the game clock, the same on every angle', async function () {
    await page(
      [a, b],
      { initialVideoId: 'a' },
      {
        startAt: START,
        clock,
        timelines,
        highlights: ['Early single', 'Late single'],
        highlightWalls: [Z - 30_000, Z + 125_000]
      }
    )
    expect(badge('e1')).includes('-0:30')
    expect(badge('e2')).includes('0:02:05')
    await pick(1)
    expect(badge('e1')).includes('-0:30')
    expect(badge('e2')).includes('0:02:05')
  })

  for (const viewer of ['a non-member', 'a guest'] as const)
    it(`reads the rows’ times from the game’s start for ${viewer}, asking for no clock`, async function () {
      await page([a, b], viewer === 'a guest' ? { signedIn: false } : {}, {
        nonMember: viewer === 'a non-member',
        startAt: START,
        clock: viewer === 'a guest' ? 401 : 404,
        highlights: ['Late single'],
        highlightWalls: [Z + 125_000]
      })
      expect(
        document.querySelector('[data-testid="gameVideoPreview"]')
      ).not.equals(null)
      expect(badge('e1')).includes('0:02:05')
      expect(clockAsks).equals(0)
    })

  it('keeps a row’s seconds into the recording where the play has no wall time', async function () {
    await page([a], {}, { startAt: START, clock, highlight: true })
    expect(badge('e1')).includes('2:00')
    expect(badge('e1')).not.includes('0:02:00')
  })

  it('in the app, opens a highlight chosen on another page at its wall time, past an outage before it', async function () {
    asApp()
    // A 30 s outage the recording closed before the play: by its start
    // alone, 90 s in is 1:30, where the play's own wall time is 2:00.
    const view = await page(
      [videoOf('v1', START)],
      {
        initialVideoId: 'v1',
        startAtSec: 90,
        autoPlay: true,
        highlightUntil: 98,
        startAtWallMs: Z + 120_000,
        highlightUntilWallMs: Z + 128_000
      },
      { startAt: START }
    )
    const opens = view.changes.filter(change => change.from != null)
    expect(opens).length(1)
    expect(opens[0].from).deep.equals({
      videoId: 'v1',
      sec: 90,
      wallMs: Z + 120_000,
      untilSec: 98,
      untilWallMs: Z + 128_000
    })
  })

  it('seeks a highlight on the page by its wall time through the angle’s timeline, past an outage before it', async function () {
    const moments: Array<{ gameAt?: number; at?: number }> = []
    await page(
      [videoOf('v1', START)],
      {
        onMoment: (_videoId, moment) => {
          moments.push(moment)
        }
      },
      {
        startAt: START,
        timeline: [
          [0, Z],
          [60_000, Z + 90_000]
        ],
        highlights: ['Selected single'],
        highlightWalls: [Z + 120_000]
      }
    )
    const video = inline()
    drive(video, 0)
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )!
        .click()
    })
    // Ninety seconds into the media, where its own timeline has 2:00.
    expect(video.currentTime).equals(90)
    expect(moments.at(-1)).deep.equals({ gameAt: 120 })
  })

  it('in the app, opens a highlight on the page at its wall time, the full screen keeping the card’s clock', async function () {
    asApp()
    const view = await page(
      [videoOf('v1', START)],
      {},
      {
        startAt: START,
        timeline: [
          [0, Z],
          [60_000, Z + 90_000]
        ],
        highlights: ['Selected single'],
        highlightWalls: [Z + 120_000]
      }
    )
    drive(inline(), 0)
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )!
        .click()
    })
    expect(view.changes.at(-1)?.from).deep.equals({
      videoId: 'v1',
      sec: 90,
      wallMs: Z + 120_000,
      untilSec: 98,
      untilWallMs: Z + 128_000
    })
  })

  it('opens a recorded game with no moment on the angle that started first, at its earliest picture', async function () {
    // Listed second, `a` started a minute before zero: the page opens on it.
    await page([b, a], {}, { startAt: START, clock, timelines })
    const tabs = (): string[] =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-label="Camera angles"] [role="tab"]'
        )
      ].map(tab => tab.getAttribute('aria-selected') ?? '')
    expect(tabs()).deep.equals(['false', 'true', 'false'])
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(video.currentTime).closeTo(0, 0.01)
    expect(label()).equals('-1:00')
  })

  it('moves to the angle whose first picture the clock places first, where the rows’ starts said another', async function () {
    // `b`'s row says it started before `a`; its anchors, and the clock, put
    // its first picture at 0:30.
    const early = videoOf('b', iso(Z - 90_000))
    await page([early, a], {}, { startAt: START, clock, timelines })
    const tabs = (): string[] =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-label="Camera angles"] [role="tab"]'
        )
      ].map(tab => tab.getAttribute('aria-selected') ?? '')
    expect(tabs()).deep.equals(['false', 'true', 'false'])
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(video.currentTime).closeTo(0, 0.01)
    expect(label()).equals('-1:00')
  })

  it('lands an older link’s seconds into the video where they were, and says them on the game clock', async function () {
    const moments: Array<{ gameAt?: number; at?: number }> = []
    await page(
      [a],
      {
        initialVideoId: 'a',
        startAtSec: 30,
        onMoment: (_videoId, moment) => {
          moments.push(moment)
        }
      },
      { startAt: START, clock, timelines }
    )
    const video = inline()
    drive(video, 0)
    await loaded(video)
    expect(video.currentTime).equals(30)
    // Thirty seconds into `a` is half a minute before zero.
    expect(moments).deep.equals([{ gameAt: -30 }])
  })

  it('lands an older grid link’s seconds into the take at the same moment, and rewrites it to the game clock', async function () {
    const view = await page(
      [a, b],
      { angles: ['a', 'b'], audioId: 'a', startAtSec: 90 },
      { startAt: START, clock, timelines }
    )
    // The take began with `a`, a minute before zero: 90 s into it is 0:30.
    expect(view.changes).deep.includes({ gameAt: 30, at: null })
    // Read once: drawn again with the address rewritten, nothing more.
    const writes = view.changes.length
    await view.rerender({ startAtSec: undefined, gameAt: 30 })
    expect(view.changes).length(writes)
    await view.rerender({ angles: undefined, audioId: undefined })
  })

  it('says the grid’s moment on the game clock as it stays open', async function () {
    const view = await page(
      [a, b],
      { angles: ['a', 'b'], audioId: 'a', gameAt: 40 },
      { startAt: START, clock, timelines }
    )
    expect(view.changes, 'nothing to rewrite on opening').deep.equals([])
    // The address follows the grid every five seconds.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5200))
    })
    expect(view.changes).deep.equals([{ gameAt: 40, at: null }])
    await view.rerender({ angles: undefined, audioId: undefined })
  })
})
