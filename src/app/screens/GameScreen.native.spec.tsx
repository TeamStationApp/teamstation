import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppState, type AppStateStatus, Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asHighlightsResponse,
  asVideoSummary,
  TeamStationClient
} from '../../common/api'
import { preferMotion } from '../../test/gameFormDom'
import { holdTimers } from '../../test/heldTimers'
import { drawnVideos } from '../../test/stubs/reactNativeVideo'
import { SHOW_MOTION } from '../components/presenceMotion'
import { attachHls } from '../player/attachHls.native'
import type { NativeVideoHandle } from '../player/nativeVideoHandle'
import { MAPPING_WAIT_MS } from '../player/wallMapping'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameScreen } from './GameScreen'

/**
 * The viewer's moment, with the phones' own player: the real
 * `NativeVideoHandle`, `VideoView.native` and `attachHls.native` under the
 * game page, told what ExoPlayer and AVPlayer say.
 */
const START = Date.parse('2026-10-19T18:00:00.000Z')
const FADE = SHOW_MOTION.duration
const RELOAD_MS = 1000

/** v2 began 12 s after v1, and v3 20 s: 1:40 of v1 is 1:28 and 1:20. */
const videos = [0, 12, 20].map((later, index) =>
  asVideoSummary({
    id: `v${index + 1}`,
    title: `Game — v${index + 1}`,
    numCameras: 1,
    kind: 'primary',
    status: 'ready',
    storage: 'local',
    startAt: new Date(START + later * 1000).toISOString(),
    syncOffsetSec: 0,
    durationSec: 300,
    width: 1920,
    height: 1080,
    codecs: null
  })
)

for (const os of ['android', 'ios'] as const)
  describe(`the viewer’s moment on ${os}`, function () {
    this.timeout(20_000)
    let root: Root | undefined
    let timers: ReturnType<typeof holdTimers>
    let motion: () => void
    let returns: unknown[]
    /** The page's player, as the page was given it. */
    let handle: NativeVideoHandle
    let listeners: Array<(state: AppStateStatus) => void>
    // Saved for restoration; it is never called unbound.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const addEventListener = AppState.addEventListener
    const currentState = Object.getOwnPropertyDescriptor(
      AppState,
      'currentState'
    )
    const appIs = (value: AppStateStatus): void => {
      Object.defineProperty(AppState, 'currentState', {
        configurable: true,
        value
      })
    }
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!

    beforeEach(function () {
      Object.defineProperty(Platform, 'OS', { ...platform, value: os })
      motion = preferMotion(false)
      timers = holdTimers(FADE, MAPPING_WAIT_MS, RELOAD_MS)
      returns = []
      drawnVideos.length = 0
      listeners = []
      appIs('active')
      AppState.addEventListener = ((
        _kind: string,
        listener: (state: AppStateStatus) => void
      ) => {
        listeners.push(listener)
        return {
          remove: () => {
            listeners = listeners.filter(held => held !== listener)
          }
        }
      }) as typeof AppState.addEventListener
    })
    afterEach(async function () {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      AppState.addEventListener = addEventListener
      if (currentState != null)
        Object.defineProperty(AppState, 'currentState', currentState)
      else Reflect.deleteProperty(AppState, 'currentState')
      timers.restore()
      motion()
      Object.defineProperty(Platform, 'OS', platform)
      document.body.replaceChildren()
    })

    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    const press = async (selector: string, index = 0): Promise<void> => {
      await act(async () => {
        document.querySelectorAll<HTMLElement>(selector)[index].click()
      })
    }
    const pick = async (index: number): Promise<void> => {
      await press('[aria-label="Camera angles"] [role="tab"]', index)
    }
    const section = async (name: string): Promise<void> => {
      await press(`[aria-label="Game sections"] [aria-label="${name}"]`)
    }
    /** What the page's player was last handed, and what it was told. */
    const player = (): (typeof drawnVideos)[number] => drawnVideos.at(-1)!
    const source = (): { uri: string; startPosition?: number } =>
      player().props.source as { uri: string; startPosition?: number }
    const says = async (
      event: string,
      data?: unknown,
      of = player()
    ): Promise<void> => {
      await act(async () => {
        ;(of.props[event] as (data?: unknown) => void)(data)
      })
    }
    const progress = async (sec: number): Promise<void> => {
      await says('onProgress', {
        currentTime: sec,
        playableDuration: sec + 10,
        seekableDuration: 300
      })
    }
    /** The source opened, as this phone's player says it, where it was asked. */
    const opened = async (of = player()): Promise<void> => {
      const { startPosition } = of.props.source as { startPosition?: number }
      const load = {
        currentTime: (startPosition ?? 0) / 1000,
        duration: 300,
        naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
      }
      await says('onLoadStart', undefined, of)
      if (os === 'android') await says('onReadyForDisplay', undefined, of)
      await says('onLoad', load, of)
      if (os === 'ios') await says('onReadyForDisplay', undefined, of)
      await timers.end(MAPPING_WAIT_MS)
    }
    /** Where the player stands: where it opened, or was last sent. */
    const stands = (): number => {
      const seek = player().calls.findLast(({ name }) => name === 'seek')
      return (seek?.args[0] as number) ?? (source().startPosition ?? 0) / 1000
    }
    const faded = async (): Promise<void> => {
      await timers.end(FADE)
      await wait(30)
    }
    /**
     * The game page, playing its first camera at 1:40. With `play`, a play is
     * listed at 2:00 of it, and `v2` has yet to list any or to have an
     * address; `starts` is when each camera began, in seconds.
     */
    const watching = async (
      play?: { starts?: number[] },
      onAngles?: React.ComponentProps<typeof GameScreen>['onAngles']
    ): Promise<void> => {
      const filmed = videos.map((video, index) => ({
        ...video,
        startAt:
          play?.starts == null
            ? video.startAt
            : new Date(START + play.starts[index] * 1000).toISOString()
      }))
      const never = new Promise<never>(() => undefined)
      const client = new TeamStationClient({ baseUrl: '/api/v1' })
      client.game = async () => ({
        ...gameFixture,
        status: 'final',
        nonMemberView: false,
        canScore: true,
        scoreboard: { open: true, mayOverride: true },
        videos: filmed
      })
      client.highlights = async videoId =>
        play != null && videoId === 'v2'
          ? await never
          : asHighlightsResponse({
              withheld: null,
              droppedCount: 0,
              highlights:
                play == null
                  ? []
                  : [
                      {
                        eventId: 'e1',
                        atBatIndex: 1,
                        title: 'Selected single',
                        startOffsetSec: 120,
                        playOffsetSec: 123,
                        endOffsetSec: 128,
                        eventType: 'single',
                        isScoringPlay: true,
                        stillUrl: '',
                        description: 'The batter reaches first.'
                      }
                    ]
            })
      client.teams = async () => []
      client.gameScheduling = async () => {
        throw new Error('not a scheduler')
      }
      client.wallTimeline = async () => {
        throw new Error('no timeline')
      }
      client.playback = async videoId =>
        play != null && videoId === 'v2'
          ? await never
          : {
              videoId,
              storage: 'local',
              url: `https://media.example.test/${videoId}/master.m3u8`,
              expiresAt: null,
              durationSec: 300,
              unavailable: false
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
                autoPlay
                attach={(given, ...rest) => {
                  handle = given as NativeVideoHandle
                  return attachHls(given, ...rest)
                }}
                onAngles={onAngles}
                onScoreGame={resume => {
                  returns.push(resume)
                }}
              />
            </GestureHandlerRootView>
          </ThemeProvider>
        )
      })
      await wait(30)
      expect(source().uri).contains('/v1/')
      await opened()
      expect(player().props.paused).equals(false)
      await progress(100)
    }
    const score = async (): Promise<{ at: number; [key: string]: unknown }> => {
      await press('[aria-label="Score"]')
      return returns.at(-1) as { at: number }
    }
    const back = async (): Promise<void> => {
      const before = player()
      await section('Videos')
      await wait(30)
      expect(player(), 'a new player').not.equals(before)
      expect(source().uri).contains('/v2/')
      await opened()
      expect(stands()).closeTo(88, 1.1)
      expect(player().props.paused).equals(false)
    }

    it('comes back to it, its player having loaded as the section slid out', async function () {
      await watching()
      await pick(1)
      await faded()
      const going = player()
      expect(source().uri).contains('/v2/')
      await section('Box score')
      await opened(going)
      await wait(600)
      expect(document.querySelector('[data-video-props]')).equals(null)
      await back()
    })

    it('comes back to it, left with the last camera’s player still up', async function () {
      await watching()
      await pick(1)
      await section('Box score')
      await timers.end(FADE)
      await timers.end(MAPPING_WAIT_MS)
      await progress(100.5)
      expect((await score()).at).closeTo(88, 1.1)
      await wait(600)
      await back()
    })

    it('hands it to scoring, playing, whatever its player reads', async function () {
      await watching()
      await pick(1)
      await faded()
      const next = { videoId: 'v2', autoPlay: true }
      expect(await score(), 'new').deep.include(next)
      expect((await score()).at).closeTo(88, 1.1)
      await says('onLoadStart')
      await says('onReadyForDisplay')
      expect(await score(), 'its picture before its load').deep.include(next)
      expect((await score()).at).closeTo(88, 1.1)
      await opened()
      expect(await score(), 'landed').deep.include(next)
      expect((await score()).at).closeTo(88, 1.1)
    })

    it('takes it on, playing, from a player loading its source again', async function () {
      await watching()
      await says('onError', { error: { errorString: 'network' } })
      expect(await score(), 'failed').deep.include({
        videoId: 'v1',
        autoPlay: true
      })
      await timers.end(RELOAD_MS)
      expect(player().calls.some(({ name }) => name === 'setSource')).equals(
        true
      )
      expect(player().props.paused, 'the reload’s own').equals(true)
      expect(await score()).deep.include({ videoId: 'v1', autoPlay: true })
      expect((await score()).at).closeTo(100, 1.1)
      await pick(1)
      await faded()
      await opened()
      expect(stands()).closeTo(88, 1.1)
      expect(player().props.paused).equals(false)
    })

    it('stays paused from a player loading its source again, paused meanwhile', async function () {
      await watching()
      await says('onError', { error: { errorString: 'network' } })
      await timers.end(RELOAD_MS)
      await act(async () => {
        await handle.play()
        handle.pause()
      })
      expect(await score()).deep.include({ videoId: 'v1', autoPlay: false })
      await opened()
      expect(player().props.paused).equals(true)
      expect((await score()).at).closeTo(100, 1.1)
    })

    /**
     * Out of the app and back, the player stopped meanwhile and reporting
     * itself at the end of what it had, as AVPlayer does before it fails.
     */
    const away = async (standsAt = 140): Promise<void> => {
      const becomes = async (value: AppStateStatus): Promise<void> => {
        appIs(value)
        await act(async () => {
          for (const listener of [...listeners]) listener(value)
        })
      }
      await becomes('inactive')
      await becomes('background')
      await says('onPlaybackStateChanged', {
        isPlaying: false,
        isSeeking: false
      })
      await becomes('active')
      await progress(standsAt)
    }

    const chooseHighlight = async (): Promise<void> => {
      await press('[aria-label="Play highlight: Selected single"]')
    }
    const account = (): boolean =>
      document.body.textContent?.includes('The batter reaches first.') === true

    it('opens the player on the camera a play is listed for, the one chosen having no address yet and no picture of it', async function () {
      const opens: unknown[] = []
      // The second camera began ten minutes after the first.
      await watching({ starts: [0, 600, 600] }, change => {
        if (change.angles != null) opens.push(change)
      })
      await pick(1)
      await faded()
      await chooseHighlight()
      expect(opens).length(1)
      expect(opens[0]).nested.include({
        'angles[0]': 'v1',
        audio: 'v1',
        'from.videoId': 'v1',
        'from.sec': 120,
        'from.untilSec': 128
      })
    })

    it('keeps a chosen play’s account on the way back to the app, whatever the player says of its place', async function () {
      await watching({})
      await chooseHighlight()
      await says('onSeek', { currentTime: 120, seekTime: 120 })
      await progress(121)
      expect(account()).equals(true)
      await away(250)
      expect(account()).equals(true)
    })

    for (const plays of [true, false]) {
      const state = plays ? 'playing' : 'paused'
      const leaves = async (): Promise<void> => {
        await watching()
        if (!plays)
          await act(async () => {
            handle.pause()
          })
        await away()
      }
      it(`takes it on to another camera, ${state}, after the app was left`, async function () {
        await leaves()
        await pick(1)
        await faded()
        await opened()
        expect(stands()).closeTo(88, 1.1)
        expect(player().props.paused).equals(!plays)
      })

      it(`hands it to scoring, ${state}, after the app was left`, async function () {
        await leaves()
        const at = await score()
        expect(at).deep.include({ videoId: 'v1', autoPlay: plays })
        expect(at.at).closeTo(100, 1.1)
      })

      // A tap on Videos plays it, paused before or not.
      it(`comes back to it from the box score, playing, left ${state} after the app was`, async function () {
        await leaves()
        const before = player()
        await section('Box score')
        await wait(600)
        await section('Videos')
        await wait(30)
        expect(player(), 'a new player').not.equals(before)
        expect(source().uri).contains('/v1/')
        await opened()
        expect(stands()).closeTo(100, 1.1)
        expect(player().props.paused).equals(false)
      })
    }
  })
