import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asHighlightsResponse,
  asVideoSummary,
  type Playback,
  TeamStationClient
} from '../../common/api'
import { type ManualClock, manualClock } from '../../test/tessTestKit'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameScreen } from './GameScreen'

/**
 * A live video is listed as soon as its stream starts publishing, before its
 * first segment exists, and the server answers that its files are not there.
 * The game page asks again while the video is live, so it plays once the
 * segment lands instead of saying for good that it is not available.
 */
let root: Root | undefined
/** The page's waits of a second or more, when a suite runs them on a clock. */
let clock: ManualClock | undefined

const UNAVAILABLE = 'This video is not available right now.'

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const text = (): string => document.body.textContent ?? ''

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

function videoOf(status: string): ReturnType<typeof asVideoSummary> {
  return asVideoSummary({
    id: 'v1',
    title: 'Game — Home Plate',
    numCameras: 1,
    kind: 'live',
    status,
    storage: 'local',
    startAt: '2026-05-02T18:30:00Z',
    durationSec: null,
    width: null,
    height: null,
    codecs: null
  })
}

const missing: Playback = {
  videoId: 'v1',
  storage: 'local',
  url: null,
  expiresAt: null,
  durationSec: null,
  unavailable: true
}

const there: Playback = {
  ...missing,
  url: '/media/v1/master.m3u8',
  expiresAt: '2026-05-02T19:30:00Z',
  unavailable: false
}

/** The game page on a game whose one video has `status`. */
async function page(
  status: string,
  answers: Array<Playback | Error>,
  startAtSec?: number,
  withHighlight = false
): Promise<{ asked: () => number }> {
  let asked = 0
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => ({
    ...gameFixture,
    status: 'inProgress',
    videos: [videoOf(status)]
  })
  client.highlights = async () =>
    asHighlightsResponse({
      withheld: null,
      droppedCount: 0,
      highlights: withHighlight
        ? [
            {
              eventId: 'e1',
              atBatIndex: 1,
              title: 'Selected single',
              startOffsetSec: 300,
              playOffsetSec: 303,
              eventType: 'single',
              isScoringPlay: true,
              stillUrl: '',
              description: 'The batter reaches first.'
            }
          ]
        : []
    })
  client.teams = async () => []
  client.gameScheduling = async () => {
    throw new Error('not a scheduler')
  }
  client.playback = async () => {
    const answer = answers[Math.min(asked, answers.length - 1)]
    asked += 1
    if (answer instanceof Error) throw answer
    return answer
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <GestureHandlerRootView>
          <GameScreen
            signedIn
            client={client}
            gameId="g1"
            initialTab="watch"
            startAtSec={startAtSec}
          />
        </GestureHandlerRootView>
      </ThemeProvider>
    )
  })
  await act(async () => {
    await delay(20)
  })
  return { asked: () => asked }
}

async function wait(ms: number): Promise<void> {
  if (clock != null) {
    await clock.advance(ms)
    ms = 0
  }
  await act(async () => {
    await delay(ms)
  })
}

/** Waits for `done`, for as long as a loaded machine might need. */
async function until(done: () => boolean, ms = 10000): Promise<void> {
  for (const end = Date.now() + ms; !done();) {
    expect(Date.now() < end, 'in time').equals(true)
    await wait(100)
  }
}

describe('a live video whose first segment is not written yet', function () {
  this.timeout(30000)
  // The page asks again seconds apart; the clock runs those waits at once.
  beforeEach(function () {
    clock = manualClock()
  })
  afterEach(function () {
    clock?.restore()
    clock = undefined
  })

  it('plays once its files are there, asking again meanwhile, getting ready until then', async function () {
    const { asked } = await page('live', [missing, missing, there])
    const spinner = (): Element | null =>
      document.querySelector('[role="progressbar"]')
    expect(spinner()).not.equals(null)
    expect(text()).not.includes(UNAVAILABLE)
    expect(document.querySelector('video')).equals(null)
    await until(() => asked() === 2)
    expect(spinner()).not.equals(null)
    expect(text()).not.includes(UNAVAILABLE)
    await until(() => asked() === 3)
    await until(() => document.querySelector('video') != null)
    expect(text()).not.includes(UNAVAILABLE)
    // Playing: nothing more to ask.
    await wait(2200)
    expect(asked()).equals(3)
  })

  it('asks again after a failed ask', async function () {
    const { asked } = await page('live', [missing, new Error('offline'), there])
    await until(() => document.querySelector('video') != null)
    expect(asked()).equals(3)
  })

  it('leaves a recorded video without files alone', async function () {
    const { asked } = await page('ready', [missing, there])
    expect(text()).includes(UNAVAILABLE)
    await wait(2200)
    expect(asked()).equals(1)
    expect(text()).includes(UNAVAILABLE)
  })

  it('keeps retrying a finished recording whose origin publication is pending, including a failed ask', async function () {
    const { asked } = await page('ready', [
      { ...missing, pending: true },
      new Error('offline'),
      there
    ])
    await until(() => document.querySelector('video') != null)
    expect(asked()).equals(3)
  })

  it('stops retrying a finished recording when the server no longer reports pending publication', async function () {
    const { asked } = await page('ready', [
      { ...missing, pending: true },
      missing,
      there
    ])
    await until(() => asked() === 2)
    await wait(4200)
    expect(asked()).equals(2)
    expect(document.querySelector('video')).equals(null)
  })
})

describe('a live game whose picture ran out during a long camera cut (#327)', function () {
  it('plays it again on Safari’s own player once footage follows, though the end’s pause read as the viewer’s', async function () {
    this.timeout(20_000)
    const prototype = window.HTMLMediaElement.prototype
    const original = Object.getOwnPropertyDescriptor(prototype, 'canPlayType')!
    // Safari's own HLS player: jsdom says Apple, and this says it plays HLS.
    prototype.canPlayType = () => 'maybe'
    try {
      await page('live', [there])
      const video = document.querySelector('video')!
      let paused = false
      let ended = false
      let played = 0
      let end = 81.4
      video.play = async () => {
        played += 1
        paused = false
        video.dispatchEvent(new window.Event('play'))
      }
      video.load = () => undefined
      Object.defineProperty(video, 'paused', { get: () => paused })
      Object.defineProperty(video, 'ended', { get: () => ended })
      Object.defineProperty(video, 'seekable', {
        get: () => ({ length: 1, start: () => 0, end: () => end })
      })
      await act(async () => {
        video.dispatchEvent(new window.Event('loadedmetadata'))
        video.dispatchEvent(new window.Event('play'))
      })
      // It plays to the end of what it has during the cut, pauses and ends.
      video.currentTime = 93.5
      paused = true
      ended = true
      await act(async () => {
        video.dispatchEvent(new window.Event('pause'))
        video.dispatchEvent(new window.Event('ended'))
      })
      const before = played
      await wait(2500)
      expect(played, 'nothing to play yet').equals(before)
      // The camera is back: the playlist goes on under it.
      ended = false
      end = 125.4
      await until(() => played > before)
      expect(paused).equals(false)
      expect(video.currentTime).equals(93.5)
    } finally {
      Object.defineProperty(prototype, 'canPlayType', original)
    }
  })
})

describe('starting a live game at the latest footage', function () {
  for (const platform of ['ios', 'web'] as const)
    it(`puts the picture at a highlight selected before the first Play, ${platform === 'ios' ? 'for the player it opens in the app' : 'playing it there in a browser'}`, async function () {
      const was = Platform.OS
      Platform.OS = platform
      const prototype = window.HTMLMediaElement.prototype
      const original = Object.getOwnPropertyDescriptor(
        prototype,
        'canPlayType'
      )!
      prototype.canPlayType = () => 'maybe'
      try {
        await page('live', [there], undefined, true)
        const video = document.querySelector('video')!
        let paused = true
        video.play = async () => {
          paused = false
          video.dispatchEvent(new window.Event('play'))
        }
        video.load = () => undefined
        Object.defineProperty(video, 'paused', { get: () => paused })
        Object.defineProperty(video, 'seekable', {
          value: { length: 1, start: () => 0, end: () => 7200 }
        })
        await act(async () => {
          video.dispatchEvent(new window.Event('loadedmetadata'))
        })
        const highlight = document.querySelector<HTMLElement>(
          '[aria-label="Play highlight: Selected single"]'
        )
        expect(highlight, 'the highlight is available').not.equals(null)
        await act(async () => {
          highlight!.click()
        })
        // In the app, watched in the full-screen player, which opens there:
        // the picture behind it waits at the play rather than jumping to the
        // live edge. In a browser the picture plays it, from the play.
        expect(video.paused).equals(platform === 'ios')
        expect(video.currentTime).equals(300)
      } finally {
        Object.defineProperty(prototype, 'canPlayType', original)
        Platform.OS = was
      }
    })

  it('joins on first play while leaving a timestamp link at its selected moment', async function () {
    const prototype = window.HTMLMediaElement.prototype
    const original = Object.getOwnPropertyDescriptor(prototype, 'canPlayType')!
    prototype.canPlayType = () => 'maybe'
    try {
      for (const startAt of [undefined, 300]) {
        await page('live', [there], startAt)
        const video = document.querySelector('video')!
        video.play = async () => undefined
        video.load = () => undefined
        Object.defineProperty(video, 'paused', {
          configurable: true,
          value: false
        })
        Object.defineProperty(video, 'seekable', {
          configurable: true,
          value: { length: 1, start: () => 0, end: () => 7200 }
        })
        await act(async () => {
          video.dispatchEvent(new window.Event('loadedmetadata'))
          video.dispatchEvent(new window.Event('play'))
        })
        expect(video.currentTime).equals(startAt ?? 7155)
        video.currentTime = 200
        await act(async () => {
          video.dispatchEvent(new window.Event('play'))
        })
        expect(video.currentTime).equals(200)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        document.body.replaceChildren()
      }
    } finally {
      Object.defineProperty(prototype, 'canPlayType', original)
    }
  })
})
