import { expect } from 'chai'
import Hls from 'hls.js'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import type { Playback, VideoSummary } from '../../common/api'
import { HttpError } from '../../common/errors'
import { preferMotion } from '../../test/gameFormDom'
import { holdTimers } from '../../test/heldTimers'
import { ContentEase } from '../components/contentEase'
import { SHOW_MOTION } from '../components/presenceMotion'
import { SceneShownProvider } from '../components/sceneShown'
import { holdScrollAnchoring } from '../components/scrollAnchoring'
import { MIN_VIDEO_HEIGHT } from '../layout/watch'
import { lstrings } from '../locales/strings'
import { APPLE_VENDOR } from '../player/attachHls'
import { ON_PICTURE } from '../player/onPicture'
import { PlaybackSession } from '../player/playbackSession'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  type RecapPlayerSize,
  recapPlayerSize,
  RecapSidePlayer,
  RecapSlot
} from './RecapPlayer'
import type { OpenClip } from './useGameRecap'

/**
 * A recap's player, in a browser that plays the stream itself (Safari): its
 * `<video>` is played by hand, and the recovery is the app's own
 * (`attachNativeHls`).
 */

const SIZE = { width: 400, height: 225 }

/** A `<video>` as Safari keeps one, moved by the test. */
class Media {
  time = 0
  paused = true
  ready = 0
  error: { code: number } | null = null
  /** Each `play` and `pause` told to it. */
  readonly told: string[] = []
  /** Whether a play with its sound on is refused. */
  static refuses = false

  constructor(readonly node: HTMLVideoElement) {}

  async emit(name: string): Promise<void> {
    await act(async () => {
      this.node.dispatchEvent(new window.Event(name))
      await Promise.resolve()
    })
  }

  /** The stream opens: its length is known, and there are pictures. */
  async opens(): Promise<void> {
    this.ready = 1
    await this.emit('loadedmetadata')
    this.ready = 4
    await this.emit('canplay')
    await wait(5)
  }

  /** It plays to a moment. */
  async playsTo(sec: number): Promise<void> {
    this.time = sec
    await this.emit('timeupdate')
  }

  /** The stream fails: the element raises an error and stops loading. */
  async fails(): Promise<void> {
    this.error = { code: 2 }
    await this.emit('error')
  }
}

const media = new WeakMap<object, Media>()
const mediaOf = (node: HTMLVideoElement): Media => {
  const held = media.get(node) ?? new Media(node)
  media.set(node, held)
  return held
}
const video = (): Media =>
  mediaOf(document.querySelector<HTMLVideoElement>('video')!)

/** Gives every `<video>` a `Media`; returns what puts jsdom's own back. */
function standInMedia(): () => void {
  const proto = window.HTMLMediaElement.prototype
  const given: PropertyDescriptorMap = {
    canPlayType: { value: () => 'maybe' },
    duration: { get: () => 600 },
    currentTime: {
      get(this: HTMLVideoElement) {
        return mediaOf(this).time
      },
      set(this: HTMLVideoElement, sec: number) {
        const held = mediaOf(this)
        held.time = sec
        if (held.ready < 1) return
        this.dispatchEvent(new window.Event('seeking'))
        queueMicrotask(() => {
          this.dispatchEvent(new window.Event('seeked'))
        })
      }
    },
    paused: {
      get(this: HTMLVideoElement) {
        return mediaOf(this).paused
      }
    },
    readyState: {
      get(this: HTMLVideoElement) {
        return mediaOf(this).ready
      }
    },
    error: {
      get(this: HTMLVideoElement) {
        return mediaOf(this).error
      }
    },
    play: {
      async value(this: HTMLVideoElement) {
        const held = mediaOf(this)
        if (Media.refuses && !this.muted)
          throw Object.assign(new Error('refused'), { name: 'NotAllowedError' })
        held.told.push('play')
        held.paused = false
        this.dispatchEvent(new window.Event('play'))
      }
    },
    pause: {
      value(this: HTMLVideoElement) {
        const held = mediaOf(this)
        if (held.paused) return
        held.told.push('pause')
        held.paused = true
        this.dispatchEvent(new window.Event('pause'))
      }
    },
    // Loading resets it: paused, at 0, with no picture.
    load: {
      value(this: HTMLVideoElement) {
        const held = mediaOf(this)
        const played = !held.paused
        held.paused = true
        held.time = 0
        held.ready = 0
        held.error = null
        if (played) this.dispatchEvent(new window.Event('pause'))
        this.dispatchEvent(new window.Event('emptied'))
      }
    }
  }
  const before = new Map(
    Object.keys(given).map(name => [
      name,
      Object.getOwnPropertyDescriptor(proto, name)
    ])
  )
  for (const [name, own] of Object.entries(given))
    Object.defineProperty(proto, name, { configurable: true, ...own })
  const vendor = Object.getOwnPropertyDescriptor(navigator, 'vendor')
  Object.defineProperty(navigator, 'vendor', {
    configurable: true,
    value: APPLE_VENDOR
  })
  return () => {
    for (const [name, own] of before)
      if (own == null) Reflect.deleteProperty(proto, name)
      else Object.defineProperty(proto, name, own)
    if (vendor == null) Reflect.deleteProperty(navigator, 'vendor')
    else Object.defineProperty(navigator, 'vendor', vendor)
  }
}

/** The addresses asked for, each answered when the test says. */
interface Asked {
  videoId: string
  answers: (
    url?: string | null,
    pending?: boolean,
    codecs?: string | null
  ) => Promise<void>
  fails: (error?: Error) => Promise<void>
}
let asked: Asked[] = []
const client = {
  playback: async (videoId: string): Promise<Playback> =>
    await new Promise<Playback>((resolve, reject) => {
      asked.push({
        videoId,
        answers: async (
          url = `/media/${videoId}/${asked.length}.m3u8`,
          pending,
          codecs
        ) => {
          await act(async () => {
            resolve({ videoId, url, pending, codecs } as unknown as Playback)
          })
        },
        fails: async (error = new Error('offline')) => {
          await act(async () => {
            reject(error)
          })
        }
      })
    })
}
const lastAsked = (): Asked => asked[asked.length - 1]

function clipOf(videoId = 'v1', start = 100, muted = false): OpenClip {
  return {
    play: 4,
    clip: { videoId, start, end: start + 20 },
    at: { sec: start, plays: true, ended: false, muted }
  }
}

let root: Root | undefined
let host: HTMLDivElement
let restores: Array<() => void> = []
let eases: Array<[number, number]> = []

type Videos = Array<Pick<VideoSummary, 'id' | 'codecs'>>
/** A game whose rows do not say what its videos are encoded in. */
const UNTOLD: Videos = []

/** Each commit's room under the page, and whether the player was in it. */
let commits: Array<{ room: number; player: boolean }> = []

/** A page whose head gives it room for what shrinks, as `usePinnedHead` does. */
function Page({ children }: React.PropsWithChildren): React.ReactElement {
  const [room, setRoom] = useState(0)
  useLayoutEffect(() => {
    commits.push({ room, player: node('recap-player') != null })
  })
  return (
    <ContentEase.Provider
      value={(change, ms) => {
        eases.push([change, ms])
        if (change < 0) setRoom(last => last - change)
        return undefined
      }}
    >
      <div data-testid="page" style={{ overflowY: 'auto' }}>
        {children}
      </div>
    </ContentEase.Provider>
  )
}

interface Drawn extends Partial<RecapPlayerSize> {
  sceneShown?: boolean
  side?: boolean
  videos?: Videos
}
async function draw(
  open: OpenClip | null,
  { sceneShown = true, side = false, videos = UNTOLD, ...size }: Drawn = {}
): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  const Player = side ? RecapSidePlayer : RecapSlot
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <GestureHandlerRootView>
          <SceneShownProvider value={sceneShown}>
            <Page>
              <Player
                client={client}
                videos={videos}
                open={open}
                {...SIZE}
                {...size}
              />
            </Page>
          </SceneShownProvider>
        </GestureHandlerRootView>
      </ThemeProvider>
    )
  })
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => realSet(resolve, ms))
  })
}
const node = (testId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

/** Taps the player's press grid. */
async function tap(x: number, y: number): Promise<void> {
  for (const type of ['mousedown', 'mouseup'])
    await act(async () => {
      node('gameVideoZones')!.dispatchEvent(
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
/** The four middle squares: play, or pause. */
const tapPlay = async (): Promise<void> => {
  await tap(SIZE.width * 0.3, SIZE.height * 0.3)
}
/** The two top-centre squares: the controls, and nothing else. */
const reveal = async (): Promise<void> => {
  await tap(SIZE.width * 0.5, 5)
}
/** The bottom row: to that moment of the video's ten minutes. */
const scrub = async (sec: number): Promise<void> => {
  await reveal()
  await tap((SIZE.width * sec) / 600, SIZE.height * 0.9)
}

/** Opens a clip and has its stream come up. */
async function playing(open = clipOf()): Promise<OpenClip> {
  await draw(open)
  await lastAsked().answers()
  await video().opens()
  return open
}

/** Three reloads that fail, and one error more: the player gives up. */
async function giveUp(): Promise<void> {
  for (const ms of [60, 100, 180]) {
    await video().fails()
    await wait(ms)
  }
  await video().fails()
}

const realSet = globalThis.setTimeout

describe("a recap's player", function () {
  this.timeout(20_000)
  beforeEach(() => {
    asked = []
    eases = []
    commits = []
    Media.refuses = false
    restores = [standInMedia(), preferMotion(false)]
    // The seconds a stream and an address are waited for, quickly.
    globalThis.setTimeout = ((run: () => void, ms = 0) =>
      realSet(run, ms >= 1000 ? ms / 25 : ms)) as typeof setTimeout
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    globalThis.setTimeout = realSet
    // The last put in comes off first: one may stand in for another's.
    for (const restore of restores.reverse()) restore()
    document.body.replaceChildren()
  })

  it('shows a spinner until there is an address, then opens at the clip’s start and plays it', async () => {
    const open = clipOf()
    await draw(open)
    expect(asked.map(({ videoId }) => videoId)).deep.equals(['v1'])
    expect(
      node('recap-clip-waiting')!
        .querySelector('[role="progressbar"]')!
        .getAttribute('aria-label')
    ).equals(lstrings.recap_clip_loading)
    expect(node('recap-clip-cover')).not.equals(null)
    // No controls for a picture that is not there.
    expect(node('gameVideoZones')).equals(null)
    await lastAsked().answers()
    await wait(200)
    expect(node('recap-clip-waiting')).equals(null)
    // Covered until it is at its moment.
    expect(node('recap-clip-cover')).not.equals(null)
    await video().opens()
    expect(video().time).equals(100)
    expect(video().paused).equals(false)
    await wait(200)
    expect(node('recap-clip-cover')).equals(null)
  })

  it('goes on after a reload whose pause nobody announced', async () => {
    await playing()
    await video().playsTo(108)
    // Three seconds of nothing: the element errors, reloads and comes back.
    await video().fails()
    await wait(60)
    expect(video().time).equals(0)
    await video().opens()
    expect(video().time).equals(108)
    expect(video().paused).equals(false)
    expect(node('recap-clip-message')).equals(null)
    expect(asked).length(1)
  })

  it('stays paused after a reload when the viewer paused it, and at the clip’s end', async () => {
    const open = await playing()
    await video().playsTo(108)
    await tapPlay()
    expect(video().paused).equals(true)
    expect(open.at.plays).equals(false)
    await video().fails()
    await wait(60)
    await video().opens()
    expect(video().paused).equals(true)
    expect(video().time).equals(108)
    await tapPlay()
    await video().playsTo(120)
    expect(video().paused).equals(true)
    await video().fails()
    await wait(60)
    await video().opens()
    expect(video().paused).equals(true)
  })

  it('asks for a new address when the player gives up, and opens it at the same moment and wish', async () => {
    for (const plays of [true, false]) {
      asked = []
      await playing()
      await video().playsTo(111)
      if (!plays) await tapPlay()
      await giveUp()
      expect(asked).length(2)
      // One address gone is no message: the spinner, over the cover.
      expect(node('recap-clip-message')).equals(null)
      expect(node('recap-clip-waiting')).not.equals(null)
      await lastAsked().answers('/media/v1/again.m3u8')
      expect(video().node.src).includes('again')
      await video().opens()
      expect(video().time).equals(111)
      expect(video().paused).equals(!plays)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('keeps its place and goes on though the phone app’s absence lost the player’s', async () => {
    const open = await playing()
    await video().playsTo(108)
    // As the phone's player says it: where it was left, and somewhere else,
    // past the clip's end, until it plays on.
    Object.defineProperty(video().node, 'leftOffSec', {
      configurable: true,
      value: 108
    })
    await video().playsTo(140)
    expect(open.at).deep.include({ sec: 108, plays: true, ended: false })
    expect(video().paused).equals(false)
    await giveUp()
    Reflect.deleteProperty(video().node, 'leftOffSec')
    await lastAsked().answers('/media/v1/again.m3u8')
    await video().opens()
    expect(video().time).equals(108)
    expect(video().paused).equals(false)
  })

  it('says it is unavailable once a second address fails, goes on asking, and takes it back when pictures return', async () => {
    await playing()
    await video().playsTo(105)
    await giveUp()
    await lastAsked().fails()
    expect(node('recap-clip-message')!.textContent).equals(
      lstrings.game_video_unavailable
    )
    expect(
      node('recap-clip-message')!.querySelector('[role="alert"]')
    ).not.equals(null)
    expect(node('gameVideoZones')).equals(null)
    await wait(250)
    expect(asked).length(3)
    await lastAsked().answers()
    // An address is not a picture yet.
    expect(node('recap-clip-message')).not.equals(null)
    await video().opens()
    await wait(200)
    expect(node('recap-clip-message')).equals(null)
    expect(video().time).equals(105)
    expect(video().paused).equals(false)
  })

  it('shows its spinner through a first ask that fails, and the message only after a second', async () => {
    await draw(clipOf())
    await lastAsked().fails()
    expect(node('recap-clip-message')).equals(null)
    expect(node('recap-clip-waiting')).not.equals(null)
    await wait(150)
    expect(asked).length(2)
    await lastAsked().fails()
    expect(node('recap-clip-message')).not.equals(null)
  })

  it('asks for nothing under another screen, and goes on asking once it is back', async () => {
    const open = clipOf()
    await draw(open)
    await lastAsked().fails()
    await draw(open, { sceneShown: false })
    await wait(300)
    expect(asked).length(1)
    await draw(open)
    expect(asked).length(2)
    await lastAsked().answers()
    await video().opens()
    await wait(300)
    expect(node('recap-clip-waiting')).equals(null)
    expect(asked).length(2)
  })

  it('says so at once when the server has no such video, and asks no more', async () => {
    for (const missing of ['not found', 'no files']) {
      asked = []
      await draw(clipOf())
      if (missing === 'not found')
        await lastAsked().fails(new HttpError('notFound', 'Not found'))
      else await lastAsked().answers(null)
      expect(node('recap-clip-message')!.textContent).equals(
        lstrings.game_video_unavailable
      )
      await wait(500)
      expect(asked).length(1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('asks again while a copy is being made ready, with the spinner', async () => {
    await draw(clipOf())
    await lastAsked().answers(null, true)
    expect(node('recap-clip-message')).equals(null)
    await wait(500)
    expect(asked.length).greaterThan(1)
    await lastAsked().answers()
    await video().opens()
    expect(video().time).equals(100)
  })

  describe('in a browser that plays by Media Source', () => {
    /** The addresses its player was given, in order. */
    let loaded: string[] = []
    const says = (): string | null | undefined =>
      node('recap-clip-message')?.textContent

    /** One whose Media Source takes only `tags`. */
    function takes(...tags: string[]): void {
      Object.defineProperty(globalThis, 'MediaSource', {
        configurable: true,
        value: {
          isTypeSupported: (type: string) =>
            tags.some(tag => type.includes(tag))
        }
      })
    }

    beforeEach(() => {
      loaded = []
      const source = Object.getOwnPropertyDescriptor(globalThis, 'MediaSource')
      Object.defineProperty(navigator, 'vendor', {
        configurable: true,
        value: 'Google Inc.'
      })
      const { isSupported } = Object.getOwnPropertyDescriptors(Hls)
      const { loadSource, attachMedia } = Object.getOwnPropertyDescriptors(
        Hls.prototype
      )
      // It looks for a Media Source on `self`, which there is none of here.
      Hls.isSupported = () => true
      Hls.prototype.loadSource = url => {
        loaded.push(url)
      }
      Hls.prototype.attachMedia = () => undefined
      restores.push(() => {
        Object.defineProperties(Hls, { isSupported })
        Object.defineProperties(Hls.prototype, { loadSource, attachMedia })
        if (source == null) Reflect.deleteProperty(globalThis, 'MediaSource')
        else Object.defineProperty(globalThis, 'MediaSource', source)
      })
    })

    it('says one that cannot play it cannot, and asks for nothing', async () => {
      takes()
      await draw(clipOf(), { videos: [{ id: 'v1', codecs: 'hvc1' }] })
      expect(says()).equals(lstrings.video_not_supported)
      expect(node('recap-clip-waiting')).equals(null)
      expect(asked).length(0)
    })

    it('plays an H.264 clip where HEVC cannot, and an HEVC one where H.264 cannot', async () => {
      for (const codecs of ['avc1', 'hvc1']) {
        takes(codecs)
        const id = `of-${codecs}`
        await draw(clipOf(id), { videos: [{ id, codecs }] })
        expect(says(), codecs).equals(undefined)
        expect(node('recap-clip-waiting')).not.equals(null)
        await lastAsked().answers(`/media/${id}.m3u8`, undefined, codecs)
        expect(loaded.at(-1)).equals(`/media/${id}.m3u8`)
        expect(says(), codecs).equals(undefined)
      }
      expect(asked).length(2)
    })

    it('says only this camera’s video cannot play where another of the game’s can, and plays that one', async () => {
      takes('avc1')
      const videos: Videos = [
        { id: 'v1', codecs: 'hvc1' },
        { id: 'v2', codecs: 'avc1' }
      ]
      await draw(clipOf('v1'), { videos })
      expect(says()).equals(lstrings.video_not_supported_camera)
      expect(asked).length(0)
      await draw(clipOf('v2', 40), { videos })
      expect(asked.map(({ videoId }) => videoId)).deep.equals(['v2'])
      await lastAsked().answers('/media/v2.m3u8', undefined, 'avc1')
      await wait(300)
      expect(says()).equals(undefined)
      expect(loaded).deep.equals(['/media/v2.m3u8'])
      // Back to the one that cannot, with the other still attached.
      await draw(clipOf('v1', 200), { videos })
      expect(says()).equals(lstrings.video_not_supported_camera)
      expect(asked).length(1)
    })

    it('changes its words as another of the game’s videos becomes one it can play', async () => {
      takes('avc1')
      const open = clipOf('v1')
      const hevc = { id: 'v1', codecs: 'hvc1' }
      await draw(open, { videos: [hevc] })
      expect(says()).equals(lstrings.video_not_supported)
      await draw(open, { videos: [hevc, { id: 'v2', codecs: 'avc1' }] })
      expect(says()).equals(lstrings.video_not_supported_camera)
      expect(asked).length(0)
    })

    it('takes a video whose codec is unknown for HEVC, until the answer with its address names another', async () => {
      takes('avc1')
      const videos: Videos = [{ id: 'v1', codecs: null }]
      await draw(clipOf('v1'), { videos })
      expect(says()).equals(lstrings.video_not_supported)
      expect(asked).length(1)
      await lastAsked().answers('/media/v1.m3u8', undefined, 'avc1')
      await wait(300)
      expect(says()).equals(undefined)
      expect(loaded).deep.equals(['/media/v1.m3u8'])
      expect(asked).length(1)
    })

    it('goes on saying so when the answer names no codec either, and attaches nothing', async () => {
      takes('avc1')
      const videos: Videos = [{ id: 'v1', codecs: null }]
      await draw(clipOf('v1'), { videos })
      await lastAsked().answers('/media/v1.m3u8', undefined, null)
      expect(says()).equals(lstrings.video_not_supported)
      expect(loaded).deep.equals([])
      expect(asked).length(1)
      // Its row says what it is after all.
      await draw(clipOf('v1'), { videos: [{ id: 'v1', codecs: 'avc1' }] })
      expect(asked).length(2)
      await lastAsked().answers('/media/v1.m3u8', undefined, 'avc1')
      await wait(300)
      expect(says()).equals(undefined)
      expect(loaded).deep.equals(['/media/v1.m3u8'])
    })
  })

  it('opens where the viewer went while the stream was loading again, and says how they went', async () => {
    const kinds: unknown[] = []
    const session = PlaybackSession.prototype as unknown as {
      send: (event: string, properties: Record<string, unknown>) => void
    }
    const { send } = session
    session.send = function (event, properties) {
      if (event === 'playback_seek') kinds.push(properties.sk)
      send.call(this, event, properties)
    }
    try {
      await playing()
      await video().playsTo(108)
      await video().fails()
      await wait(60)
      kinds.length = 0
      await scrub(300)
      await video().opens()
      expect(video().time).equals(300)
      expect(video().paused).equals(false)
      expect(kinds).includes('scrub')
      await video().playsTo(301)
      await video().fails()
      await wait(60)
      kinds.length = 0
      // The element stands at 0 as it loads: ten seconds on from the clip's
      // place, not from there.
      await reveal()
      await tap(SIZE.width - 5, SIZE.height * 0.3)
      await video().opens()
      expect(video().time).equals(311)
      expect(kinds).includes('seek_by')
    } finally {
      session.send = send
    }
  })

  it('opens ten seconds on from the clip’s start for a viewer who went on before it had loaded', async () => {
    const open = clipOf()
    await draw(open)
    await lastAsked().answers()
    await reveal()
    await tap(SIZE.width - 5, SIZE.height * 0.3)
    await video().opens()
    expect(video().time).equals(110)
    expect(open.at.sec).equals(110)
    expect(video().paused).equals(false)
  })

  it('opens ten seconds before the clip’s start for a viewer who went back before it had loaded', async () => {
    const open = clipOf()
    await draw(open)
    await lastAsked().answers()
    await reveal()
    await tap(5, SIZE.height * 0.3)
    await video().opens()
    expect(video().time).equals(90)
    expect(open.at.sec).equals(90)
  })

  it('stops at the clip’s end, where play starts it again', async () => {
    const open = await playing()
    await video().playsTo(119)
    expect(video().paused).equals(false)
    await video().playsTo(120.2)
    expect(video().paused).equals(true)
    expect(open.at).includes({ plays: false, ended: true })
    await tapPlay()
    expect(video().time).equals(100)
    expect(video().paused).equals(false)
    await video().playsTo(101)
    await video().playsTo(120.1)
    expect(video().paused).equals(true)
    // A pause pressed at the end changes nothing; play starts it once more.
    await tapPlay()
    expect(video().time).equals(100)
  })

  it('plays on past the end when the viewer goes there, and stops there again once they go back', async () => {
    await playing()
    await scrub(300)
    expect(video().time).equals(300)
    await video().playsTo(310)
    expect(video().paused).equals(false)
    await scrub(105)
    await video().playsTo(119)
    expect(video().paused).equals(false)
    await video().playsTo(120)
    expect(video().paused).equals(true)
    // From its stop, further on: play goes on from there.
    await scrub(300)
    await tapPlay()
    expect(video().time).equals(300)
    expect(video().paused).equals(false)
  })

  it('starts the clip again after the video’s own end', async () => {
    const open = clipOf('v1', 590)
    await playing(open)
    await video().playsTo(599)
    await act(async () => {
      video().paused = true
    })
    await video().emit('ended')
    expect(open.at.ended).equals(true)
    await tapPlay()
    expect(video().time).equals(590)
  })

  it('plays without its sound where a browser refuses it, and keeps the viewer’s own choice of sound', async () => {
    Media.refuses = true
    const open = await playing()
    await wait(5)
    expect(video().node.muted).equals(true)
    expect(video().paused).equals(false)
    expect(open.at.muted).equals(true)
    await wait(200)
    expect(node('zoneIcon-volume_off')).not.equals(null)
    Media.refuses = false
    await reveal()
    await tap(5, 5)
    expect(open.at.muted).equals(false)
    expect(video().node.muted).equals(false)
    expect(node('zoneIcon-volume_up')).not.equals(null)
  })

  it('switches to another clip under the cover, and drops an answer for the first', async () => {
    await draw(clipOf('v1'))
    const first = lastAsked()
    const second = clipOf('v2', 40)
    await draw(second)
    expect(asked.map(({ videoId }) => videoId)).deep.equals(['v1', 'v2'])
    await first.answers('/media/v1/late.m3u8')
    expect(video().node.src).not.includes('late')
    await lastAsked().answers('/media/v2/now.m3u8')
    expect(video().node.src).includes('now')
    await video().opens()
    expect(video().time).equals(40)
    await wait(200)
    expect(node('recap-clip-cover')).equals(null)
    // Another clip of the same video: no new address, the picture stopped
    // where it is until the cover is over it.
    await video().playsTo(45)
    const third = clipOf('v2', 200)
    const timers = holdTimers(SHOW_MOTION.duration)
    try {
      await draw(third)
      expect(video().paused).equals(true)
      expect(video().time).equals(45)
      expect(node('recap-clip-cover')).not.equals(null)
      await timers.end(SHOW_MOTION.duration)
    } finally {
      timers.restore()
    }
    expect(asked).length(2)
    expect(video().time).equals(200)
    expect(video().paused).equals(false)
    await wait(200)
    expect(node('recap-clip-cover')).equals(null)
    // The one left behind keeps nothing of the one that plays.
    expect(second.at.sec).equals(45)
  })

  it('leaves the open recording attached until the next one’s address comes, and attaches that once', async () => {
    await playing()
    const { node: element } = video()
    const first = element.src
    let emptied = 0
    element.addEventListener('emptied', () => {
      emptied += 1
    })
    await draw(clipOf('v2', 40))
    await wait(250)
    expect(emptied).equals(0)
    expect(element.src).equals(first)
    expect(video().paused).equals(true)
    await lastAsked().answers('/media/v2/now.m3u8')
    expect(element.src).includes('now')
    const after = emptied
    await video().opens()
    await wait(250)
    expect(emptied).equals(after)
    expect(video().time).equals(40)
    expect(video().paused).equals(false)
  })

  it('does not hold the last recording’s failure against the next one', async () => {
    await playing()
    await draw(clipOf('v2', 40))
    await giveUp()
    // The next one's first ask is still the only one, and its spinner is up.
    expect(asked.map(({ videoId }) => videoId)).deep.equals(['v1', 'v2'])
    expect(node('recap-clip-message')).equals(null)
    expect(node('recap-clip-waiting')).not.equals(null)
    // Its own first failure is its first.
    await lastAsked().fails()
    expect(node('recap-clip-message')).equals(null)
    await wait(150)
    expect(asked).length(3)
    await lastAsked().answers()
    await video().opens()
    expect(video().time).equals(40)
    expect(video().paused).equals(false)
  })

  it('goes back to the recording still attached without asking for it or attaching it again', async () => {
    await playing()
    const { node: element } = video()
    const first = element.src
    let emptied = 0
    element.addEventListener('emptied', () => {
      emptied += 1
    })
    // The next one's address is late once, and once there is none.
    for (const [start, url] of [
      [150, '/media/v2/late.m3u8'],
      [200, null]
    ] as const) {
      await draw(clipOf('v2', 40))
      const other = lastAsked()
      if (url == null) {
        await other.answers(url)
        expect(node('recap-clip-message')).not.equals(null)
      }
      const asks = asked.length
      await draw(clipOf('v1', start))
      if (url != null) await other.answers(url)
      await wait(450)
      expect(asked).length(asks)
      expect(element.src).equals(first)
      expect(emptied).equals(0)
      expect(video().time).equals(start)
      expect(video().paused).equals(false)
      expect(node('recap-clip-cover')).equals(null)
      expect(node('recap-clip-message')).equals(null)
    }
    // It is asked for once its player gives up on it.
    await giveUp()
    expect(asked.map(({ videoId }) => videoId)).deep.equals([
      'v1',
      'v2',
      'v2',
      'v1'
    ])
    await lastAsked().answers('/media/v1/now.m3u8')
    expect(video().node.src).includes('now')
    await video().opens()
    expect(video().time).equals(200)
    expect(node('recap-clip-message')).equals(null)
  })

  it('says again that a recording cannot be played, on the way back to it', async () => {
    // Playable as it opens, and refused by the player once it has an address.
    const canPlayType = Object.getOwnPropertyDescriptor(
      window.HTMLMediaElement.prototype,
      'canPlayType'
    )!
    await draw(clipOf('v1'))
    Object.defineProperty(window.HTMLMediaElement.prototype, 'canPlayType', {
      configurable: true,
      value: () => ''
    })
    try {
      const says = (): string | null | undefined =>
        node('recap-clip-message')?.textContent
      await lastAsked().answers()
      expect(says()).equals(lstrings.video_not_supported)
      await draw(clipOf('v2', 40))
      await draw(clipOf('v1', 200))
      expect(asked.map(({ videoId }) => videoId)).deep.equals([
        'v1',
        'v2',
        'v1'
      ])
      await lastAsked().answers()
      expect(says()).equals(lstrings.video_not_supported)
    } finally {
      Object.defineProperty(
        window.HTMLMediaElement.prototype,
        'canPlayType',
        canPlayType
      )
    }
  })

  it('stops as it leaves: closed, or under another screen, and stays stopped', async () => {
    const open = await playing()
    await video().playsTo(104)
    await draw(open, { sceneShown: false })
    expect(video().paused).equals(true)
    await draw(open)
    expect(video().paused).equals(true)
    await tapPlay()
    expect(video().paused).equals(false)
    const { node: element, told } = video()
    await draw(null)
    expect(told.at(-1)).equals('pause')
    await wait(400)
    expect(node('recap-player')).equals(null)
    expect(element.isConnected).equals(false)
    // The place under the pills is there for the next one.
    expect(node('clip-player-slot')).not.equals(null)
  })

  it('goes on where it was when it is drawn in another place, as the phone turns', async () => {
    const open = await playing()
    await video().playsTo(112)
    const before = video().node
    await draw(open, { side: true, width: 420, height: 236 })
    expect(before.isConnected).equals(false)
    expect(node('clip-player-slot')).equals(null)
    await lastAsked().answers()
    await video().opens()
    expect(video().node).not.equals(before)
    expect(video().time).equals(112)
    expect(video().paused).equals(false)
  })

  it('is no wider than the column is drawn, and keeps its shape', async () => {
    await draw(null)
    const box = node('clip-player-slot')!
    const key = Object.keys(box).find(name => name.startsWith('__reactFiber$'))!
    let fiber = (box as unknown as Record<string, any>)[key]
    while (fiber.memoizedProps?.onLayout == null) fiber = fiber.return
    const across = async (width: number): Promise<void> => {
      await act(async () => {
        fiber.memoizedProps.onLayout({ nativeEvent: { layout: { width } } })
      })
    }
    // A scrollbar takes 15 of the 400; a page put under another has none.
    await across(385)
    await across(0)
    await draw(clipOf())
    expect(
      node('recap-player')!.querySelector(
        '[style*="width: 385px"][style*="height: 217px"]'
      )
    ).not.equals(null)
  })

  it('draws its spinner and its words light on the black picture, in a light theme', async () => {
    await draw(clipOf())
    expect(
      node('recap-clip-waiting')!.innerHTML.replace(/\s/g, ''),
      'the spinner'
    ).includes(ON_PICTURE.replace(/\s/g, ''))
    await lastAsked().fails()
    await wait(250)
    await lastAsked().fails()
    const words = node('recap-clip-message')!.querySelector('[role="alert"]')!
    expect(getComputedStyle(words).color.replace(/\s/g, '')).equals(
      ON_PICTURE.replace(/\s/g, '')
    )
  })

  it('beside the article only fades, in a place that keeps its size', async () => {
    await draw(null, { side: true })
    const place = document.querySelector<HTMLElement>(
      '[data-testid="page"] > div'
    )!
    expect(place.style.width).equals('400px')
    expect(place.style.height).equals('225px')
    await draw(clipOf(), { side: true })
    expect(node('recap-player')).not.equals(null)
    await draw(null, { side: true })
    await wait(300)
    expect(node('recap-player')).equals(null)
    expect(eases).deep.equals([])
  })

  it('tells the head of each ease once, and by how much', async () => {
    await draw(null)
    expect(eases).deep.equals([])
    const open = clipOf()
    await draw(open)
    await draw(open)
    // 0.5 rem above the picture and 0.75 under it.
    expect(eases).deep.equals([[225 + 20, 220]])
    await draw(clipOf('v2'))
    expect(eases).length(1)
    await draw(null)
    expect(eases).length(2)
    expect(eases[1][0]).equals(-245)
  })

  for (const os of ['ios', 'android'] as const)
    it(`with Reduce Motion, goes in one commit with the room its page needs, asked for once: ${os}`, async () => {
      const own = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', { ...own, value: os })
      restores.push(() => {
        Object.defineProperty(Platform, 'OS', own)
      }, preferMotion(true))
      await draw(null)
      await draw(clipOf())
      await draw(clipOf('v2'))
      // Opening and another clip leave the page as long as it was, or longer.
      expect(eases).deep.equals([])
      expect(node('recap-player')).not.equals(null)
      commits = []
      await draw(null)
      expect(node('recap-player')).equals(null)
      expect(eases.map(([change]) => change)).deep.equals([-245])
      // Long enough for the shorter page to have been laid out.
      expect(eases[0][1]).greaterThan(200)
      expect(commits.at(-1)).deep.equals({ room: 245, player: false })
      expect(
        commits.filter(({ room, player }) => room === 0 && !player)
      ).deep.equals([])
      await draw(clipOf())
      expect(node('recap-player')).not.equals(null)
      await wait(300)
      expect(eases).length(1)
      await draw(null)
      expect(eases).length(2)
    })

  it('keeps the browser from moving the page from the first frame of opening to the last of closing', async () => {
    await draw(null)
    const page = node('page')!
    const anchoring = (): string => page.style.overflowAnchor
    expect(anchoring()).equals('')
    await draw(clipOf())
    expect(anchoring()).equals('none')
    await wait(300)
    expect(anchoring()).equals('none')
    // A list on the page keeps it off for itself.
    const letGo = holdScrollAnchoring(page)
    await draw(null)
    expect(anchoring()).equals('none')
    await wait(400)
    expect(node('recap-player')).equals(null)
    expect(anchoring()).equals('none')
    letGo()
    expect(anchoring()).equals('')
  })

  it('has the page held still before the player is measured at its full height', async () => {
    await draw(null)
    const page = node('page')!
    const proto = window.HTMLElement.prototype
    const own = ['offsetParent', 'offsetHeight'].map(
      name => [name, Object.getOwnPropertyDescriptor(proto, name)!] as const
    )
    const anchoring: string[] = []
    Object.defineProperties(proto, {
      offsetParent: { configurable: true, get: () => document.body },
      offsetHeight: {
        configurable: true,
        get(this: HTMLElement) {
          if (node('recap-player')?.contains(this) === true)
            anchoring.push(page.style.overflowAnchor)
          return 245
        }
      }
    })
    try {
      await draw(clipOf())
      expect(anchoring).not.deep.equals([])
      expect(anchoring.filter(how => how !== 'none')).deep.equals([])
    } finally {
      for (const [name, descriptor] of own)
        Object.defineProperty(proto, name, descriptor)
    }
  })

  it('is 16:9, as wide as the column, no taller than 35% of the window and never too low to watch', () => {
    expect(recapPlayerSize(370, 874)).deep.equals({ width: 370, height: 208 })
    expect(recapPlayerSize(1100, 900)).deep.equals({ width: 560, height: 315 })
    expect(recapPlayerSize(700, 380)).deep.equals({
      width: Math.round((MIN_VIDEO_HEIGHT * 16) / 9),
      height: MIN_VIDEO_HEIGHT
    })
  })
})
