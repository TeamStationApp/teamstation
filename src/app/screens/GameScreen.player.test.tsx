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
import type { GameSocketEvent } from '../../common/gameSocket'
import { copyOf } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { preferMotion } from '../../test/gameFormDom'
import { holdTimers } from '../../test/heldTimers'
import { wallTimelineOf } from '../../test/overlayFixtures'
import { listProps } from '../../test/PagedListStandIn'
import { FADE_OUT_MS, SHOW_MOTION } from '../components/presenceMotion'
import { SceneShownProvider } from '../components/sceneShown'
import { type PaneFrame, PaneFrameProvider } from '../components/useBreakpoint'
import { lstrings } from '../locales/strings'
import type { AnglesChange } from '../navigation/gameAngles'
import { sameMoment } from '../player/angleSwitch'
import { attachHls } from '../player/attachHls'
import { seekTo } from '../player/explicitSeek'
import { ON_PICTURE } from '../player/onPicture'
import { PlayerSurface } from '../player/PlayerSurface'
import { HAVE_METADATA } from '../player/videoHandle'
import { resumeSecondsAt } from '../player/wallClock'
import { MAPPING_WAIT_MS } from '../player/wallMapping'
import { seekBy } from '../player/zones'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameScreen } from './GameScreen'

/**
 * The videos page's picture and the full-screen player (U12): a tap opens the
 * player on that picture alone, at its moment; a highlight opens it at the
 * play; leaving puts the picture back at the moment the player reached,
 * paused. The player itself, its grid and its bar are `MultiCamView`'s and
 * `useMultiCam`'s tests; the frame and the address are `gameAngles.test.ts`.
 */
let root: Root | undefined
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
    canScore?: boolean
    /** The game's own state as it is read; final unless given. */
    status?: 'inProgress' | 'final'
    /** Its start; the fixture's unless given. */
    startAt?: string
    highlight?: boolean
    /** Plays to list, by title, in place of the one `highlight` gives. */
    highlights?: string[]
    /** How much sooner each video's list has them, once it is here. */
    listing?: (videoId: string) => Promise<number>
    /** The pane the page is drawn in, changed between draws. */
    frame?: PaneFrame
    timeline?: Array<[number, number]>
    /** Each video's own wall timeline, by id. */
    timelines?: Record<string, Array<[number, number]>>
    /** Each video's playback, when not at once. */
    playback?: (videoId: string) => Promise<Playback>
  } = {}
): Promise<Page> {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => ({
    ...gameFixture,
    status: options.status ?? 'final',
    startAt: options.startAt ?? gameFixture.startAt,
    nonMemberView: options.nonMember === true,
    ...(options.canScore === true
      ? { canScore: true, scoreboard: { open: true, mayOverride: true } }
      : null),
    videos
  })
  client.highlights = async videoId => {
    const sooner = (await options.listing?.(videoId)) ?? 0
    return asHighlightsResponse({
      withheld: null,
      droppedCount: 0,
      highlights: (
        options.highlights ??
        (options.highlight === true ? ['Selected single'] : [])
      ).map((title, index) => ({
        eventId: `e${index + 1}`,
        atBatIndex: index + 1,
        title,
        startOffsetSec: 120 * (index + 1) - sooner,
        playOffsetSec: 120 * (index + 1) - sooner + 3,
        endOffsetSec: 120 * (index + 1) - sooner + 8,
        eventType: 'single',
        isScoringPlay: true,
        stillUrl: '',
        description: 'The batter reaches first.'
      }))
    })
  }
  client.teams = async () => []
  client.gameScheduling = async () => {
    throw new Error('not a scheduler')
  }
  client.playback = options.playback ?? (async videoId => playable(videoId))
  client.wallTimeline = async videoId => {
    const anchors = options.timelines?.[videoId] ?? options.timeline
    if (anchors == null) throw new Error('no timeline')
    return wallTimelineOf(anchors)
  }
  const changes: AnglesChange[] = []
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

/** The viewer's press on the picture that plays it, or pauses it. */
async function pressPlay(plays: boolean): Promise<void> {
  await act(async () => {
    propsOf<React.ComponentProps<typeof PlayerSurface>>(PlayerSurface)[0]
      .onPlayPress!(plays)
    if (plays) await inline().play()
    else inline().pause()
  })
}

describe("the videos page's picture and the full-screen player (U12)", function () {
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

  it('fades the spinner, the poster and the reason in its place in and out where they stand', async function () {
    // The layer it is drawn in, on its way in or out.
    const fades = (node: HTMLElement): boolean => {
      const { opacity } = node.parentElement!.style
      return opacity !== '' && opacity !== '1'
    }
    const soon = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }
    const state = (name: string): HTMLElement | null =>
      document.querySelector<HTMLElement>(`[data-testid="${name}"]`)
    const reason = (): HTMLElement | null =>
      [...document.querySelectorAll<HTMLElement>('div')].find(
        node =>
          node.childElementCount === 0 &&
          node.textContent === lstrings.game_video_unavailable
      )?.parentElement ?? null
    let answer: (playback: Playback) => void = () => undefined
    let fail: (error: Error) => void = () => undefined
    const playback = async (): Promise<Playback> =>
      await new Promise<Playback>((resolve, reject) => {
        answer = resolve
        fail = reject
      })
    // Offline: the poster takes the spinner's place, over it as it goes.
    await page([videoOf('v1', START)], {}, { playback })
    expect(state('gameVideoWaiting')).not.equals(null)
    await act(async () => {
      fail(new Error('offline'))
    })
    await soon()
    expect(fades(state('gameVideoPosterOffline')!)).equals(true)
    expect(fades(state('gameVideoWaiting')!)).equals(true)
    await act(async () => {
      root?.unmount()
    })
    document.body.replaceChildren()
    // No files: the reason does.
    await page([videoOf('v1', START)], {}, { playback })
    await act(async () => {
      answer({ ...playable('v1'), url: null, unavailable: true })
    })
    await soon()
    expect(fades(reason()!)).equals(true)
    expect(fades(state('gameVideoWaiting')!)).equals(true)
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
    // It has faded out.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 250))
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

  for (const [where, nonMember] of [
    ['the player', false],
    ['the preview a non-member sees', true]
  ] as const) {
    /** An open page of a game being played, its live pill, and its server. */
    const playing = async (): Promise<{
      pill: () => HTMLElement | null
      refresh: (status: 'inProgress' | 'final') => Promise<void>
    }> => {
      const options: Parameters<typeof page>[2] = {
        nonMember,
        status: 'inProgress',
        startAt: new Date(Date.now() - 60000).toISOString()
      }
      let hear: ((event: GameSocketEvent) => void) | undefined
      const refresh = async (status: 'inProgress' | 'final'): Promise<void> => {
        options.status = status
        await act(async () => {
          hear!({ type: 'resync', gameId: 'g1' })
        })
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 30))
        })
      }
      // A camera that sends nothing just now is live while its game is.
      await page(
        [{ ...videoOf('v1', START), status: 'live', receiving: false }],
        {
          socket: {
            subscribe: (_id, listener) => {
              hear = listener
              return () => undefined
            }
          }
        },
        options
      )
      const pill = (): HTMLElement | null =>
        document.querySelector<HTMLElement>('[aria-label="Live now"]')
      expect(pill()).not.equals(null)
      return { pill, refresh }
    }
    /** What holds the pill and is not wholly seen. */
    const faint = (pill: HTMLElement): HTMLElement | null => {
      let node: HTMLElement | null = pill
      while (
        node != null &&
        (node.style.opacity === '' || Number(node.style.opacity) === 1)
      )
        node = node.parentElement
      return node
    }

    it(`fades the live pill over ${where} out at an End Game, and in at a reopen`, async function () {
      const { pill, refresh } = await playing()
      const block = (): HTMLElement | null =>
        pill()?.closest<HTMLElement>('[aria-hidden="true"]') ?? null
      expect(block()).equals(null)
      const drawn = pill()!
      await refresh('final')
      // Out of the page, but for the copy Reanimated fades.
      await fadedOut()
      expect(pill()).equals(null)
      expect(drawn.isConnected).equals(false)
      await refresh('inProgress')
      expect(pill()).not.equals(null)
      expect(faint(pill()!), 'fades in').not.equals(null)
    })
  }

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
    })
    // The spinner has faded out.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 250))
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

  for (const [from, props, sec] of [
    ['the box score', { initialTab: 'boxScore' }, 0],
    ['a link to a moment', { startAtSec: 37 }, 37]
  ] as const)
    it(`stays paused, come to from ${from} and paused before its metadata`, async function () {
      ready = 0
      await page([videoOf('v1', START)], { autoPlay: true, ...props })
      if ('initialTab' in props) await select('Videos')
      const video = inline()
      await pressPlay(true)
      await pressPlay(false)
      await act(async () => {
        ready = 4
        video.dispatchEvent(new window.Event('loadedmetadata'))
      })
      expect(video.currentTime).equals(sec)
      expect(video.paused).equals(true)
    })

  it('stays paused where it was, paused before its metadata on the way back to it', async function () {
    await page([videoOf('v1', START)], { initialTab: 'watch' })
    inline().currentTime = 44
    await select('Box score')
    ready = 0
    await select('Videos')
    const video = inline()
    await pressPlay(true)
    await pressPlay(false)
    await act(async () => {
      ready = 4
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    expect(video.currentTime).equals(44)
    expect(video.paused).equals(true)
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

  /**
   * The app's absence, as the phone's handle tells the page: a browser's
   * element has neither `interrupted`, `leftOffSec` nor `pausedPlaceSec`, so
   * they are put on it.
   */
  describe('after the app’s absence', function () {
    this.timeout(20000)

    const realNow = Date.now
    let canPlay: PropertyDescriptor | undefined
    let asks = 0
    /** The next attachment finds its address refused already. */
    let refusedAtOnce = false
    beforeEach(function () {
      asks = 0
      refusedAtOnce = false
      canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
      Object.defineProperty(proto, 'canPlayType', {
        configurable: true,
        value: () => 'maybe'
      })
    })
    afterEach(function () {
      Date.now = realNow
      if (canPlay != null) Object.defineProperty(proto, 'canPlayType', canPlay)
      else Reflect.deleteProperty(proto, 'canPlayType')
    })

    const attach: typeof attachHls = (handle, url, onGiveUp, given) => {
      const detach = attachHls(handle, url, onGiveUp, given)
      if (refusedAtOnce) {
        refusedAtOnce = false
        // The player that failed still reads as open; the next one is not.
        onGiveUp?.()
        ready = 0
      }
      return detach
    }
    const open = async (status: 'live' | 'ready'): Promise<Page> =>
      await page(
        [{ ...videoOf('v1', START), status }],
        { autoPlay: false, attach },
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
    const mark = (
      interrupted: boolean,
      leftOffSec: number | null,
      pausedPlaceSec: number | null = null
    ): void => {
      Object.defineProperties(inline(), {
        interrupted: { configurable: true, value: interrupted },
        leftOffSec: { configurable: true, value: leftOffSec },
        pausedPlaceSec: { configurable: true, value: pausedPlaceSec }
      })
    }
    const says = async (name: string): Promise<void> => {
      await act(async () => {
        inline().dispatchEvent(new window.Event(name))
      })
    }
    const reaches = async (sec: number): Promise<void> => {
      inline().currentTime = sec
      await says('timeupdate')
    }
    const plays = async (): Promise<void> => {
      await act(async () => {
        await inline().play()
      })
      await says('play')
    }
    const pauses = async (): Promise<void> => {
      inline().pause()
      await says('pause')
    }
    /** The system stops it, and the player then loses its place. */
    const stoppedByAbsence = async (
      leftOffSec: number | null
    ): Promise<void> => {
      mark(true, leftOffSec)
      await pauses()
      if (leftOffSec != null) await reaches(leftOffSec + 13)
    }
    /**
     * The player gives up on its address, its patience run out, and the next
     * one is a source not yet open: a fresh handle, paused at nought.
     */
    const givesUp = async (): Promise<void> => {
      const video = inline()
      const asked = asks
      Object.defineProperty(video, 'error', {
        configurable: true,
        get: () => ({ code: 2 })
      })
      await act(async () => {
        video.dispatchEvent(new window.Event('error'))
        Date.now = () => realNow() + 6 * 60_000
        await new Promise(resolve => setTimeout(resolve, 1200))
      })
      Date.now = realNow
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      expect(asks, 'a new address was asked for').equals(asked + 1)
      expect(inline().src).includes(`ask=${asks}`)
      Object.defineProperty(inline(), 'error', {
        configurable: true,
        get: () => null
      })
      mark(false, null)
      inline().pause()
      inline().currentTime = 0
    }
    /** Another screen over the game, and `meanwhile` before it goes again. */
    const coveredFor = async (
      view: Page,
      meanwhile?: () => void
    ): Promise<void> => {
      sceneShown = false
      await view.rerender({})
      expect(inline().paused, 'stood down').equals(true)
      meanwhile?.()
      sceneShown = true
      await view.rerender({})
    }
    const opens = async (): Promise<void> => {
      ready = 4
      await says('loadedmetadata')
    }
    /**
     * Its address is refused while another screen covers the page, which its
     * player says at once when it is shown again.
     */
    const refusedWhileCovered = async (view: Page): Promise<void> => {
      const asked = asks
      await coveredFor(view, () => {
        refusedAtOnce = true
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      expect(asks, 'a new address was asked for').equals(asked + 1)
      expect(inline().src).includes(`ask=${asks}`)
      mark(false, null)
      inline().pause()
      inline().currentTime = 0
    }

    for (const status of ['live', 'ready'] as const)
      for (const then of ['opens', 'is given up on', 'is covered'] as const) {
        const next = async (view: Page): Promise<void> => {
          if (then === 'is given up on') await givesUp()
          if (then === 'is covered') await coveredFor(view)
          await opens()
        }
        it(`U19 plays a ${status} video on where it was left when its next address ${then}`, async function () {
          const view = await open(status)
          await plays()
          await reaches(37.5)
          await stoppedByAbsence(37.5)
          ready = 0
          await givesUp()
          await next(view)
          expect(inline().currentTime).equals(37.5)
          expect(inline().paused).equals(false)
        })

        it(`U19 leaves a ${status} video the viewer paused paused when its next address ${then}`, async function () {
          const view = await open(status)
          await plays()
          await reaches(37.5)
          await pauses()
          ready = 0
          await givesUp()
          await next(view)
          expect(inline().paused).equals(true)
          if (status === 'ready') expect(inline().currentTime).equals(37.5)
          else if (then !== 'is covered')
            expect(inline().currentTime, 'no place kept').equals(0)
        })

        it(`U47 plays a ${status} video on where it was left when its address was refused under a cover and the next one ${then}`, async function () {
          const view = await open(status)
          await plays()
          await reaches(37.5)
          await stoppedByAbsence(37.5)
          await refusedWhileCovered(view)
          await next(view)
          expect(inline().currentTime).equals(37.5)
          expect(inline().paused).equals(false)
        })

        it(`U47 leaves a ${status} video the viewer paused there, paused, when its address was refused under a cover and the next one ${then}`, async function () {
          const view = await open(status)
          await plays()
          await reaches(37.5)
          await pauses()
          await refusedWhileCovered(view)
          await next(view)
          expect(inline().currentTime).equals(37.5)
          expect(inline().paused).equals(true)
        })

        it(`U19 opens a ${status} video paused around an absence at its paused place, paused, when its next address ${then}`, async function () {
          const view = await open(status)
          await plays()
          await reaches(37.5)
          await pauses()
          mark(false, null, 37.5)
          ready = 0
          await givesUp()
          await next(view)
          expect(inline().currentTime).equals(37.5)
          expect(inline().paused).equals(true)
          await plays()
          expect(inline().currentTime, 'and plays on from there').equals(37.5)
        })
      }

    for (const then of ['opens', 'is covered'] as const)
      it(`U47 plays a live game left while still opening when its address was refused under a cover and the next one ${then}`, async function () {
        ready = 0
        const view = await open('live')
        await plays()
        await stoppedByAbsence(null)
        await refusedWhileCovered(view)
        if (then === 'is covered') await coveredFor(view)
        await opens()
        expect(inline().paused).equals(false)
      })

    it('U19 keeps no place for a live game paused in front, on a phone too', async function () {
      await open('live')
      await plays()
      await reaches(37.5)
      await pauses()
      mark(false, null, null)
      ready = 0
      await givesUp()
      await opens()
      expect(inline().currentTime).equals(0)
      expect(inline().paused).equals(true)
    })

    it('U19 keeps no place for a live game left while still opening', async function () {
      ready = 0
      await open('live')
      await plays()
      await pauses()
      mark(false, null, null)
      await givesUp()
      inline().currentTime = 100
      await opens()
      expect(inline().currentTime, 'where it opens').equals(100)
      expect(inline().paused).equals(true)
    })

    it('U19 rejoins a live game at its live point when a reload had stopped it, not the viewer', async function () {
      await open('live')
      await plays()
      await reaches(37.5)
      // Stopped for the reload, which tells nobody, and then left.
      inline().pause()
      mark(false, null, 37.5)
      ready = 0
      await givesUp()
      await opens()
      expect(inline().currentTime).equals(0)
      expect(inline().paused).equals(false)
    })

    it('U19 rejoins a live game no absence stopped at its live point', async function () {
      await open('live')
      await plays()
      await reaches(37.5)
      ready = 0
      await givesUp()
      await opens()
      expect(inline().currentTime).equals(0)
      expect(inline().paused).equals(false)
    })

    for (const status of ['live', 'ready'] as const)
      it(`U23 plays a ${status} video on where it was left when another screen covered it before the return played it`, async function () {
        const view = await open(status)
        await plays()
        await reaches(30)
        await stoppedByAbsence(30)
        await coveredFor(view, () => {
          // The page's pause ended the absence's claim on it.
          mark(false, null)
        })
        await opens()
        expect(inline().currentTime).equals(30)
        expect(inline().paused).equals(false)
      })

    it('U23 joins a live game left while still opening as one that has not played', async function () {
      ready = 0
      const view = await open('live')
      await plays()
      await stoppedByAbsence(null)
      await coveredFor(view, () => {
        mark(false, null)
      })
      // Where the stream opens; a resume at its first moment would write 0.
      inline().currentTime = 100
      await opens()
      expect(inline().currentTime).equals(100)
      expect(inline().paused).equals(false)
    })

    it('U23 leaves a video the viewer paused before leaving paused', async function () {
      const view = await open('ready')
      await plays()
      await reaches(30)
      await pauses()
      mark(false, null)
      await coveredFor(view)
      await opens()
      expect(inline().currentTime).equals(30)
      expect(inline().paused).equals(true)
    })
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
    // Light on the picture's black, as the recap player's is.
    expect(
      document
        .querySelector('[data-testid="gameVideoWaiting"]')!
        .innerHTML.replace(/\s/g, '')
    ).includes(ON_PICTURE.replace(/\s/g, ''))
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
        signedIn: true
      })
      expect(row('Second single').className).not.equals(unmarked)
      expect(row('First single').className).equals(unmarked)
      expect(video.currentTime).equals(240)
      await act(async () => {
        row('Third single').click()
      })
      expect(listProps().extraData).deep.equals({
        activeEventId: 'e3',
        signedIn: true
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
    // The last angle's picture has gone, and the new one's player is there.
    await fadedOut()
    await fadedOut()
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
    const last = inline()
    drive(last, 100)
    last.play = async () => undefined
    await pick(1)
    const video = inline()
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
    const last = inline()
    drive(last, 400)
    last.play = async () => undefined
    await pick(1)
    const video = inline()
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
    const last = inline()
    drive(last, 100.3)
    last.play = async () => undefined
    await pick(1)
    const video = inline()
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
    const last = inline()
    drive(last, 100)
    await pick(1)
    const video = inline()
    drive(video, 0)
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
    expect(video.currentTime).equals(100)
  })

  it('keeps a recording chosen again before it had gone', async function () {
    await page([videoOf('v1', START), videoOf('v2', START)])
    const last = inline()
    drive(last, 100)
    const choose = async (index: number): Promise<void> => {
      await act(async () => {
        document
          .querySelectorAll<HTMLElement>(
            '[aria-label="Camera angles"] [role="tab"]'
          )
          [index].click()
      })
    }
    const cover = (): Element =>
      document.querySelector('[data-testid="gameVideoLanding"]')!
    const timers = holdTimers(SHOW_MOTION.duration)
    try {
      await choose(1)
      expect(copyOf(cover()).leaving).equals(false)
      await choose(0)
      expect(copyOf(cover()).leaving).equals(true)
      // The time of the fade that was called off, however late the test is.
      await timers.end(SHOW_MOTION.duration)
      await fadedOut()
      await fadedOut()
      expect(inline()).equals(last)
      expect(document.querySelector('[data-testid="gameVideoLanding"]')).equals(
        null
      )
    } finally {
      timers.restore()
    }
  })

  for (const reduced of [false, true])
    it(`fades the last picture to black before it goes, and the new one in once it is there${reduced ? ', with Reduce Motion on too' : ''}`, async function () {
      const restore = preferMotion(reduced)
      const timers = holdTimers(SHOW_MOTION.duration)
      try {
        await page([videoOf('v1', START), videoOf('v2', START)])
        const last = inline()
        drive(last, 100)
        const cover = (): Element | null =>
          document.querySelector('[data-testid="gameVideoLanding"]')
        const wait = async (ms: number): Promise<void> => {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, ms))
          })
        }
        expect(cover()).equals(null)
        await act(async () => {
          document
            .querySelectorAll<HTMLElement>(
              '[aria-label="Camera angles"] [role="tab"]'
            )[1]
            .click()
        })
        expect(copyOf(cover()!).opacity).lessThan(1)
        // As it was, address and all, under black still coming in.
        expect(inline()).equals(last)
        expect(String(cardOpens.at(-1)!.source)).includes('/media/v1/')
        await wait(60)
        expect(inline()).equals(last)
        await timers.end(SHOW_MOTION.duration)
        await wait(200)
        const video = inline()
        expect(video).not.equals(last)
        expect(copyOf(cover()!)).deep.include({ opacity: 1, leaving: false })
        drive(video, 0)
        let seeking = true
        Object.defineProperties(video, {
          readyState: { configurable: true, value: 1 },
          seeking: { configurable: true, get: () => seeking }
        })
        await act(async () => {
          video.dispatchEvent(new window.Event('loadedmetadata'))
        })
        await waitToLand()
        expect(video.currentTime).closeTo(100, 0.001)
        // The frame there is still to be drawn.
        expect(copyOf(cover()!).leaving).equals(false)
        await act(async () => {
          seeking = false
          video.dispatchEvent(new window.Event('seeked'))
        })
        expect(copyOf(cover()!).leaving).equals(true)
        await fadedOut()
        expect(cover()).equals(null)
      } finally {
        timers.restore()
        restore()
      }
    })
})

describe('the viewer’s moment, while another camera is on its way', function () {
  // v2 began 12 s after v1, and v3 20 s: 1:40 of v1 is 1:28 and 1:20 of them.
  const later = (sec: number): string =>
    new Date(Date.parse(START) + sec * 1000).toISOString()
  const videos = [
    videoOf('v1', START),
    videoOf('v2', later(12)),
    videoOf('v3', later(20))
  ]
  const FADE = SHOW_MOTION.duration
  /** How long a failed address waits before each time it is loaded again. */
  const RELOADS = [1000, 2000, 4000]
  /** The longest a picture stays covered, or waits for its footage. */
  const UNCOVER_MS = 6000
  let timers: ReturnType<typeof holdTimers>
  beforeEach(function () {
    timers = holdTimers(FADE, MAPPING_WAIT_MS, ...RELOADS, UNCOVER_MS)
  })
  afterEach(function () {
    timers.restore()
  })

  const settle = async (): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
    })
  }
  const pick = async (index: number): Promise<void> => {
    await act(async () => {
      document
        .querySelectorAll<HTMLElement>(
          '[aria-label="Camera angles"] [role="tab"]'
        )
        [index].click()
    })
  }
  const select = async (name: string): Promise<void> => {
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          `[aria-label="Game sections"] [aria-label="${name}"]`
        )!
        .click()
    })
    await settle()
  }
  const drives = new WeakMap<HTMLVideoElement, ReturnType<typeof drive>>()
  /** The player that is there now, which starts at 0 and loads when told. */
  const driven = (): ReturnType<typeof drive> => {
    const video = inline()
    const held = drives.get(video) ?? drive(video, 0)
    drives.set(video, held)
    return held
  }
  /** The last picture has gone to black, and the next one's player is there. */
  const faded = async (): Promise<void> => {
    await timers.end(FADE)
    await settle()
    if (document.querySelector('video') != null) driven()
  }
  const load = async (video: HTMLVideoElement): Promise<void> => {
    await act(async () => {
      video.dispatchEvent(new window.Event('loadedmetadata'))
    })
  }
  /** The player that is there now, loaded and told all it waits for. */
  const land = async (): Promise<ReturnType<typeof drive>> => {
    const now = driven()
    await load(inline())
    await timers.end(MAPPING_WAIT_MS)
    return now
  }
  /** The game page at 1:40 of its first camera. */
  const watching = async (
    props: Parameters<typeof page>[1] = {},
    options: Parameters<typeof page>[2] = {}
  ): Promise<{ view: Page; moments: Array<[string, number]> }> => {
    const moments: Array<[string, number]> = []
    const view = await page(
      videos,
      {
        onMoment: (id, sec) => {
          moments.push([id, sec])
        },
        ...props
      },
      options
    )
    driven()
    inline().currentTime = 100
    return { view, moments }
  }

  const chooseHighlight = async (): Promise<void> => {
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )!
        .click()
    })
  }
  const says = async (
    video: HTMLVideoElement,
    event: string
  ): Promise<void> => {
    await act(async () => {
      video.dispatchEvent(new window.Event(event))
    })
  }
  /** Each player's address, `v2`'s only once `answer` is called. */
  const slowly = (): {
    playback: (videoId: string) => Promise<Playback>
    /** With its player there to be driven, unless it has none. */
    answer: (drives?: boolean) => Promise<void>
  } => {
    let answered: () => void = () => undefined
    const until = new Promise<void>(resolve => {
      answered = resolve
    })
    return {
      playback: async videoId => {
        if (videoId === 'v2') await until
        return playable(videoId)
      },
      answer: async (drives = true) => {
        await act(async () => {
          answered()
        })
        await settle()
        if (drives) driven()
      }
    }
  }

  const steps: Record<string, () => Promise<void>> = {
    'inside the fade': async () => undefined,
    'after the fade, before it has loaded': faded,
    'once it has loaded, before it has landed': async () => {
      await faded()
      await load(inline())
    }
  }
  for (const [when, step] of Object.entries(steps)) {
    it(`comes back from the box score to it, left ${when}`, async function () {
      await watching()
      await pick(1)
      await step()
      await select('Box score')
      await faded()
      await select('Videos')
      const { played } = await land()
      expect(inline().currentTime).closeTo(88, 0.001)
      expect(played()).greaterThan(0)
    })

    it(`hands it to scoring, asked for ${when}`, async function () {
      const returns: unknown[] = []
      await watching(
        {
          onScoreGame: resume => {
            returns.push(resume)
          }
        },
        { canScore: true, status: 'inProgress' }
      )
      await inline().play()
      await pick(1)
      await step()
      await act(async () => {
        document.querySelector<HTMLElement>('[aria-label="Score"]')!.click()
      })
      expect(returns).deep.equals([{ videoId: 'v2', at: 88, autoPlay: true }])
    })

    it(`takes it on to a third camera, chosen ${when}`, async function () {
      const { moments } = await watching()
      await inline().play()
      await pick(1)
      await step()
      await pick(2)
      await faded()
      const { played } = await land()
      expect(inline().currentTime).closeTo(80, 0.001)
      expect(played()).greaterThan(0)
      expect(moments).deep.equals([
        ['v2', 88],
        ['v3', 80]
      ])
    })

    it(`keeps it while a screen covers the game, put up ${when}`, async function () {
      const { view } = await watching()
      await pick(1)
      await step()
      sceneShown = false
      await view.rerender({})
      await faded()
      sceneShown = true
      await view.rerender({})
      await land()
      expect(inline().currentTime).closeTo(88, 0.001)
    })
  }

  describe('with the last section’s player there until the next has slid in', function () {
    let restore: () => void
    beforeEach(function () {
      restore = preferMotion(false)
    })
    afterEach(function () {
      restore()
    })
    /** Box score chosen, with Videos still on its way out. */
    const leave = async (): Promise<HTMLVideoElement> => {
      const player = inline()
      await act(async () => {
        document
          .querySelector<HTMLElement>(
            '[aria-label="Game sections"] [aria-label="Box score"]'
          )!
          .click()
      })
      expect(inline(), 'the player is there yet').equals(player)
      return player
    }
    const gone = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 600))
      })
      expect(document.querySelector('video')).equals(null)
    }

    it('keeps it from a player that could land as it goes', async function () {
      await watching()
      await pick(1)
      await faded()
      await leave()
      await land()
      await gone()
      await select('Videos')
      const { played } = await land()
      expect(inline().currentTime).closeTo(88, 0.001)
      expect(played()).greaterThan(0)
    })

    it('keeps it from the last camera’s player, left inside the fade', async function () {
      const returns: unknown[] = []
      await watching(
        {
          onScoreGame: resume => {
            returns.push(resume)
          }
        },
        { canScore: true, status: 'inProgress' }
      )
      await inline().play()
      await pick(1)
      const last = await leave()
      Object.defineProperty(last, 'readyState', {
        configurable: true,
        value: HAVE_METADATA
      })
      await timers.end(FADE)
      await timers.end(MAPPING_WAIT_MS)
      await act(async () => {
        document.querySelector<HTMLElement>('[aria-label="Score"]')!.click()
      })
      expect(returns).deep.equals([{ videoId: 'v2', at: 88, autoPlay: true }])
      await gone()
      await select('Videos')
      await land()
      expect(inline().currentTime).closeTo(88, 0.001)
    })

    it('goes by no dates of the last camera’s, for an address come after it had gone', async function () {
      const returns: Array<{ at?: number } | undefined> = []
      const { playback, answer } = slowly()
      const media = window.HTMLMediaElement.prototype as unknown as Record<
        string,
        unknown
      >
      const vendor = Object.getOwnPropertyDescriptor(navigator, 'vendor')
      const canPlay = Object.getOwnPropertyDescriptor(media, 'canPlayType')
      Object.defineProperty(navigator, 'vendor', {
        configurable: true,
        value: 'Apple Computer, Inc.'
      })
      Object.defineProperty(media, 'canPlayType', {
        configurable: true,
        value: () => 'maybe'
      })
      // The first camera's stream dates itself as its row does.
      media.getStartDate = () => new Date(START)
      try {
        await watching(
          {
            onScoreGame: resume => {
              returns.push(resume)
            }
          },
          { canScore: true, status: 'inProgress', playback }
        )
        await load(inline())
        inline().currentTime = 100
        await pick(1)
        await timers.end(FADE)
        await settle()
        await act(async () => {
          document
            .querySelector<HTMLElement>(
              '[aria-label="Game sections"] [aria-label="Box score"]'
            )!
            .click()
        })
        await gone()
        await answer(false)
        await act(async () => {
          document.querySelector<HTMLElement>('[aria-label="Score"]')!.click()
        })
        expect(returns.at(-1)?.at).closeTo(88, 0.001)
      } finally {
        delete media.getStartDate
        if (canPlay == null) Reflect.deleteProperty(media, 'canPlayType')
        else Object.defineProperty(media, 'canPlayType', canPlay)
        if (vendor == null) Reflect.deleteProperty(navigator, 'vendor')
        else Object.defineProperty(navigator, 'vendor', vendor)
      }
    })

    it('lands there for a viewer back before it had gone', async function () {
      await watching()
      await pick(1)
      await faded()
      const player = await leave()
      const { played } = await land()
      expect(player.currentTime).equals(0)
      await select('Videos')
      expect(inline()).equals(player)
      expect(player.currentTime).closeTo(88, 0.001)
      expect(played()).greaterThan(0)
    })

    it('goes by a player that played on, for a viewer back before it had gone', async function () {
      await watching()
      const player = await leave()
      await select('Videos')
      expect(inline()).equals(player)
      player.currentTime = 130
      await pick(1)
      await faded()
      await land()
      expect(inline().currentTime).closeTo(118, 0.001)
    })
  })

  it('comes back to it inside the same fade', async function () {
    await watching()
    await pick(1)
    await select('Box score')
    await select('Videos')
    await faded()
    const { played } = await land()
    expect(inline().currentTime).closeTo(88, 0.001)
    expect(played()).greaterThan(0)
  })

  it('keeps it through a box score opened while a slow address is awaited', async function () {
    let answer: () => void = () => undefined
    await watching(
      {},
      {
        playback: async videoId => {
          if (videoId === 'v2')
            await new Promise<void>(resolve => {
              answer = resolve
            })
          return playable(videoId)
        }
      }
    )
    await pick(1)
    await faded()
    await select('Box score')
    await select('Videos')
    await act(async () => {
      answer()
    })
    await settle()
    await land()
    expect(inline().currentTime).closeTo(88, 0.001)
  })

  it('takes it on from a camera whose address could not be had', async function () {
    await watching(
      {},
      {
        playback: async videoId => {
          if (videoId === 'v2') throw new HttpError('unavailable', 'No signal')
          return playable(videoId)
        }
      }
    )
    await pick(1)
    await faded()
    await pick(2)
    await settle()
    await land()
    expect(inline().currentTime).closeTo(80, 0.001)
  })

  it('goes back to the first camera from one that never landed', async function () {
    const { moments } = await watching()
    await pick(1)
    await faded()
    await pick(0)
    await faded()
    await land()
    expect(inline().currentTime).closeTo(100, 0.001)
    expect(moments.at(-1)).deep.equals(['v1', 100])
  })

  it('names where the first camera is, chosen again before it had gone', async function () {
    const { moments } = await watching()
    const first = inline()
    await pick(1)
    first.currentTime = 101
    await pick(0)
    await faded()
    expect(inline()).equals(first)
    expect(first.currentTime).equals(101)
    expect(moments).deep.equals([
      ['v2', 88],
      ['v1', 101]
    ])
  })

  it('opens the full-screen player there before the picture has landed', async function () {
    const { view } = await watching()
    await pick(1)
    await faded()
    const open = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
    for (let presses = 0; presses < 2; presses++)
      await act(async () => {
        open().click()
      })
    expect(view.changes.at(-1)?.from).deep.include({
      videoId: 'v2',
      sec: 88,
      wallMs: Date.parse(START) + 100_000
    })
  })

  for (const [when, step] of Object.entries(steps))
    it(`gives way to a highlight chosen ${when}`, async function () {
      await watching({}, { highlight: true })
      await pick(1)
      await step()
      await chooseHighlight()
      await faded()
      await land()
      expect(inline().currentTime).equals(120)
    })

  it('gives way to a highlight chosen while a slow address is awaited, played with its sound', async function () {
    const { playback, answer } = slowly()
    await watching({}, { highlight: true, playback })
    await pick(1)
    await faded()
    await chooseHighlight()
    await answer()
    const { played } = await land()
    expect(inline().currentTime).equals(120)
    expect(played()).greaterThan(0)
    expect(inline().muted).equals(false)
  })

  it('leaves the last camera’s player alone for a highlight chosen inside the fade', async function () {
    await watching({}, { highlight: true })
    const first = inline()
    const { played } = driven()
    await pick(1)
    await chooseHighlight()
    expect(first.currentTime).equals(100)
    expect(first.muted).equals(true)
    expect(played()).equals(0)
    await faded()
    expect((await land()).played()).greaterThan(0)
    expect(inline().muted).equals(false)
  })

  it('takes a highlight chosen for a third camera back to the second, chosen again before it had gone', async function () {
    await watching({}, { highlight: true })
    await pick(1)
    await faded()
    const second = inline()
    await pick(2)
    await chooseHighlight()
    await pick(1)
    await land()
    expect(inline()).equals(second)
    // 2:00 of v3, which began eight seconds after v2.
    expect(second.currentTime).closeTo(128, 0.001)
  })

  it('keeps a camera chosen again before it had gone covered until it lands', async function () {
    const cover = (): ReturnType<typeof copyOf> =>
      copyOf(document.querySelector('[data-testid="gameVideoLanding"]')!)
    await watching()
    await pick(1)
    await faded()
    const second = inline()
    await load(second)
    let seeking = false
    Object.defineProperties(second, {
      readyState: { configurable: true, value: HAVE_METADATA },
      seeking: { configurable: true, get: () => seeking }
    })
    await pick(2)
    await pick(1)
    expect(cover().leaving).equals(false)
    seeking = true
    await timers.end(MAPPING_WAIT_MS)
    expect(second.currentTime).closeTo(88, 0.001)
    expect(cover().leaving, 'its frame there is still to come').equals(false)
    seeking = false
    await says(second, 'seeked')
    expect(cover().leaving).equals(true)
  })

  describe('from an address that gives up', function () {
    const proto = window.HTMLMediaElement.prototype
    let canPlay: PropertyDescriptor | undefined
    beforeEach(function () {
      canPlay = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
      Object.defineProperty(proto, 'canPlayType', {
        configurable: true,
        value: () => 'maybe'
      })
    })
    afterEach(function () {
      if (canPlay != null) Object.defineProperty(proto, 'canPlayType', canPlay)
      else Reflect.deleteProperty(proto, 'canPlayType')
    })

    let asks = 0
    /** An address of its own each time one is asked for. */
    const playback = async (videoId: string): Promise<Playback> => {
      asks += 1
      return {
        ...playable(videoId),
        url: `/media/${videoId}/master.m3u8?ask=${asks}`
      }
    }
    beforeEach(function () {
      asks = 0
    })
    /** The game page, at 0:40 as its first camera last said. */
    const saidForty = async (): Promise<void> => {
      await watching({}, { highlight: true, playback })
      inline().currentTime = 40
      await says(inline(), 'timeupdate')
    }
    const fails = async (video: HTMLVideoElement): Promise<void> => {
      Object.defineProperty(video, 'error', {
        configurable: true,
        get: () => ({ code: 2 })
      })
      await says(video, 'error')
    }
    /** Playing at 0:40 it failed, and has just begun to load itself afresh. */
    const reloading = async (): Promise<HTMLVideoElement> => {
      await saidForty()
      const video = inline()
      await video.play()
      await says(video, 'play')
      await fails(video)
      await timers.end(RELOADS[0])
      video.pause()
      video.currentTime = 0
      await says(video, 'emptied')
      return video
    }
    /** The player there now fails until a new address is there in its place. */
    const giveUp = async (): Promise<void> => {
      const video = inline()
      const before = asks
      for (const wait of RELOADS) {
        await fails(video)
        await timers.end(wait)
      }
      await fails(video)
      await settle()
      expect(asks).equals(before + 1)
      expect(inline()).not.equals(video)
    }

    it('keeps a resume that had yet to land', async function () {
      await saidForty()
      inline().currentTime = 100
      await select('Box score')
      await select('Videos')
      driven()
      await giveUp()
      await land()
      expect(inline().currentTime).equals(100)
    })

    it('keeps a highlight that had yet to land', async function () {
      await saidForty()
      await chooseHighlight()
      await giveUp()
      const { played } = await land()
      expect(inline().currentTime).equals(120)
      expect(played()).greaterThan(0)
    })

    it('keeps a seek whose footage never came', async function () {
      await saidForty()
      inline().currentTime = 100
      await says(inline(), 'seeking')
      await giveUp()
      await land()
      expect(inline().currentTime).equals(100)
    })

    for (const plays of [true, false])
      it(`${plays ? 'plays' : 'stays paused'} from the new one as the viewer had it before it had loaded`, async function () {
        await page(videos, { initialTab: 'boxScore' }, { playback })
        await select('Videos')
        driven()
        if (!plays) await pressPlay(false)
        await giveUp()
        const { played } = driven()
        await load(inline())
        expect(played() > 0).equals(plays)
      })

    it('goes to a highlight chosen between the failure and the reload, not back', async function () {
      await saidForty()
      const video = inline()
      await video.play()
      await says(video, 'play')
      Object.defineProperty(video, 'readyState', {
        configurable: true,
        value: HAVE_METADATA
      })
      await fails(video)
      await chooseHighlight()
      await timers.end(RELOADS[0])
      video.pause()
      video.currentTime = 0
      await says(video, 'emptied')
      await load(video)
      expect(video.currentTime).equals(120)
    })

    for (const [steps, sec] of [
      [[10], 50],
      [[-10], 30],
      [[10, 10], 60],
      [[-10, -10, -10, -10, -10, 10], 10]
    ] as const)
      it(`goes ${steps.join(' and ')} s from where it was, stepped as the player loads itself afresh`, async function () {
        const video = await reloading()
        await act(async () => {
          for (const step of steps) seekBy(video, step)
        })
        // The browser forgets the time it was given with nothing loaded.
        video.currentTime = 0
        await load(video)
        expect(video.currentTime).equals(sec)
      })

    it('stays paused in scoring for one the browser would not start, loading itself afresh or not', async function () {
      const media = window.HTMLMediaElement.prototype
      const play = Object.getOwnPropertyDescriptor(media, 'play')!
      Object.defineProperty(media, 'play', {
        ...play,
        value: async () => {
          throw Object.assign(new Error('refused'), { name: 'NotAllowedError' })
        }
      })
      try {
        const returns: Array<{ autoPlay?: boolean } | undefined> = []
        const scored = async (): Promise<boolean | undefined> => {
          await act(async () => {
            document.querySelector<HTMLElement>('[aria-label="Score"]')!.click()
          })
          return returns.at(-1)?.autoPlay
        }
        await page(
          videos,
          {
            autoPlay: true,
            onScoreGame: resume => {
              returns.push(resume)
            }
          },
          { canScore: true, status: 'inProgress', playback }
        )
        await settle()
        const video = inline()
        Object.defineProperty(video, 'readyState', {
          configurable: true,
          value: HAVE_METADATA
        })
        expect(await scored()).equals(false)
        await fails(video)
        expect(await scored()).equals(false)
      } finally {
        Object.defineProperty(media, 'play', play)
      }
    })

    it('goes to a highlight chosen as the player loads itself afresh, not back', async function () {
      const video = await reloading()
      await chooseHighlight()
      video.currentTime = 0
      await says(video, 'progress')
      await load(video)
      expect(video.currentTime).equals(120)
      expect(video.paused).equals(false)
    })

    it('takes its moment to another camera as the player loads itself afresh', async function () {
      await reloading()
      await pick(1)
      await faded()
      const { played } = await land()
      expect(inline().currentTime).closeTo(28, 0.001)
      expect(played()).greaterThan(0)
    })

    it('stays paused once it has loaded itself afresh, paused meanwhile', async function () {
      const video = await reloading()
      await pressPlay(true)
      await pressPlay(false)
      await says(video, 'pause')
      await load(video)
      await says(video, 'canplay')
      expect(video.currentTime).equals(40)
      expect(video.paused).equals(true)
    })
  })

  describe('in a stream with no finite length, short of the moment', function () {
    let end: number
    /** On to the second camera, which holds fifty seconds and says no more. */
    const short = async (plays = false): Promise<HTMLVideoElement> => {
      end = 50
      await watching()
      if (plays) await inline().play()
      await pick(1)
      await faded()
      const video = inline()
      Object.defineProperties(video, {
        duration: { configurable: true, value: Number.POSITIVE_INFINITY },
        seekable: {
          configurable: true,
          get: () => ({ length: 1, start: () => 0, end: () => end })
        }
      })
      await land()
      expect(video.currentTime, 'held for its footage').equals(0)
      return video
    }
    /** More of it has come, past the moment. */
    const grow = async (video: HTMLVideoElement): Promise<void> => {
      end = 200
      await says(video, 'progress')
    }

    it('waits no longer than the cover, then is on its newest footage for good', async function () {
      const video = await short()
      await timers.end(UNCOVER_MS)
      expect(video.currentTime).equals(50)
      await grow(video)
      expect(video.currentTime).equals(50)
      video.currentTime = 60
      await pick(2)
      await faded()
      await land()
      expect(inline().currentTime).closeTo(52, 0.001)
    })

    for (const plays of [true, false])
      it(`gives way to the viewer’s own seek, ${plays ? 'playing on' : 'paused'} from there`, async function () {
        const video = await short(plays)
        await act(async () => {
          seekTo(video, 20, 'scrub')
        })
        await grow(video)
        await timers.end(UNCOVER_MS)
        expect(video.currentTime).equals(20)
        expect(video.paused).equals(!plays)
        await pick(2)
        await faded()
        await land()
        expect(inline().currentTime).closeTo(12, 0.001)
      })

    it('still goes there after ten seconds on, from a player not there yet', async function () {
      const video = await short()
      await act(async () => {
        seekTo(video, 10, 'seek_by')
      })
      await grow(video)
      expect(video.currentTime).closeTo(88, 0.001)
    })
  })

  it('takes a play pressed before it lands on to a third camera', async function () {
    await watching()
    await pick(1)
    await faded()
    await pressPlay(true)
    await pick(2)
    await faded()
    const { played } = await land()
    expect(inline().currentTime).closeTo(80, 0.001)
    expect(played()).greaterThan(0)
  })

  const account = (): boolean =>
    document.body.textContent?.includes('The batter reaches first.') === true
  const playedTo = async (sec: number): Promise<void> => {
    inline().currentTime = sec
    await says(inline(), 'timeupdate')
  }
  for (const [when, step] of Object.entries(steps))
    it(`clears a play’s account ninety seconds on, chosen ${when}`, async function () {
      await watching({}, { highlight: true })
      await pick(1)
      await step()
      await chooseHighlight()
      await faded()
      expect(account()).equals(true)
      await land()
      await playedTo(120)
      await playedTo(209)
      expect(account()).equals(true)
      await playedTo(211)
      expect(account()).equals(false)
    })

  it('clears a play’s account ninety seconds on, chosen while a slow address is awaited', async function () {
    const { playback, answer } = slowly()
    await watching({}, { highlight: true, playback })
    await pick(1)
    await faded()
    await chooseHighlight()
    await answer()
    await land()
    await playedTo(120)
    expect(account()).equals(true)
    await playedTo(211)
    expect(account()).equals(false)
  })

  it('keeps a play’s account when the player says it is there a hair before it', async function () {
    await watching({}, { highlight: true })
    await chooseHighlight()
    await land()
    await playedTo(119.99)
    expect(account()).equals(true)
    await playedTo(119.9)
    expect(account()).equals(false)
  })

  it('clears a play’s account for a viewer who left the full-screen player elsewhere', async function () {
    const { view } = await watching({}, { highlight: true })
    await chooseHighlight()
    await view.rerender({
      angles: ['v1'],
      audioId: 'v1',
      from: { videoId: 'v1', sec: 250 }
    })
    await view.rerender({
      angles: undefined,
      audioId: undefined,
      from: undefined
    })
    expect(account()).equals(true)
    await land()
    expect(inline().currentTime).closeTo(250, 0.001)
    await says(inline(), 'timeupdate')
    expect(account()).equals(false)
  })

  describe('with the last camera’s list still there', function () {
    // 2:00 of v1 is 1:48 of v2, whose own list has it there.
    let list: () => void
    const listing = async (videoId: string): Promise<number> => {
      if (videoId !== 'v2') return 0
      await new Promise<void>(resolve => {
        list = resolve
      })
      return 12
    }

    it('goes to a play’s moment in the camera chosen, its address awaited', async function () {
      const { playback, answer } = slowly()
      const { moments } = await watching(
        {},
        { highlight: true, playback, listing }
      )
      await pick(1)
      await faded()
      await chooseHighlight()
      expect(moments.at(-1)).deep.equals(['v2', 108])
      await answer()
      await land()
      expect(inline().currentTime).closeTo(108, 0.001)
      await playedTo(108)
      await playedTo(197)
      expect(account()).equals(true)
      await playedTo(199)
      expect(account()).equals(false)
    })

    for (const [when, step] of Object.entries(steps))
      it(`goes back to the camera it is listed for when the one chosen did not film it, ${when}`, async function () {
        // The second camera began ten minutes after the first.
        const late = [videoOf('v1', START), videoOf('v2', later(600))]
        const moments: Array<[string, number]> = []
        await page(
          late,
          {
            onMoment: (id, sec) => {
              moments.push([id, sec])
            }
          },
          { highlight: true, listing }
        )
        driven()
        await load(inline())
        inline().currentTime = 30
        await pick(1)
        await step()
        await chooseHighlight()
        expect(moments.at(-1)).deep.equals(['v1', 120])
        await faded()
        await land()
        expect(inline().currentTime).equals(120)
        await playedTo(121)
        expect(account()).equals(true)
      })

    for (const [cutSec, went] of [
      [20, ['v1', 120]],
      [1, ['v2', 108]]
    ] as const)
      it(`${went[0] === 'v1' ? 'goes back to the camera it is listed for' : 'stays with the one chosen'} for a play ${cutSec} s of which the one chosen was cut off`, async function () {
        // v2 has nothing from half the cut before 2:00 of v1 to half after it.
        const start = Date.parse(START)
        const cutMs = cutSec * 1000
        const { moments } = await watching(
          {},
          {
            highlight: true,
            listing,
            timelines: {
              v2: [
                [0, start + 12_000],
                [108_000 - cutMs / 2, start + 120_000 + cutMs / 2]
              ]
            }
          }
        )
        await pick(1)
        await steps['once it has loaded, before it has landed']()
        await chooseHighlight()
        expect(moments.at(-1)).deep.equals(went)
      })

    it('goes there in a camera already landed, and by its own list once that is here', async function () {
      await watching({}, { highlight: true, listing })
      await pick(1)
      await faded()
      await land()
      const video = inline()
      Object.defineProperty(video, 'readyState', {
        configurable: true,
        value: HAVE_METADATA
      })
      await chooseHighlight()
      expect(video.currentTime).closeTo(108, 0.001)
      video.currentTime = 10
      await act(async () => {
        list()
      })
      await settle()
      await chooseHighlight()
      expect(video.currentTime).equals(108)
    })
  })

  it('keeps a play’s account through a change of camera, for what is left of its time', async function () {
    await watching({}, { highlight: true })
    await chooseHighlight()
    await land()
    await playedTo(120)
    await playedTo(150)
    await pick(1)
    await faded()
    await land()
    // Thirty seconds after the play, which is 1:48 of v2.
    expect(inline().currentTime).closeTo(138, 0.001)
    await playedTo(138)
    await playedTo(197)
    expect(account()).equals(true)
    await playedTo(199)
    expect(account()).equals(false)
  })

  it('comes back to an address’s moment left before its video had loaded', async function () {
    await page(videos, { initialVideoId: 'v2', startAtSec: 37 })
    await select('Box score')
    await select('Videos')
    await land()
    expect(inline().currentTime).equals(37)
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
    // The spinner gives way to it: only one on its way out may still be there,
    // for no longer than its fade.
    const leaving = spinner()
    if (leaving != null)
      expect(leaving.closest('[aria-hidden="true"]')).not.equals(null)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2 * FADE_OUT_MS))
    })
    expect(spinner()).equals(null)
    expect(document.body.textContent).includes(lstrings.game_video_unavailable)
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
