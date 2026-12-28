import { expect } from 'chai'
import Hls from 'hls.js'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import {
  APPLE_VENDOR,
  atLiveEdge,
  attachHls,
  attachNativeHls,
  FIRST_LOAD_MAX_MS,
  HLS_MIME_TYPE,
  hlsEngine,
  LANDING_STALE_MS,
  mappingOfFragments,
  METADATA_MAX_MS,
  METADATA_WAIT_MS,
  reportsLiveStalls,
  RESTORE_PROGRESS_MS,
  RETRY_BACK_SEC,
  type RetryClock,
  SEEK_STUCK_MS
} from './attachHls'
import { LIVE_DELAY_SEC } from './liveDelay'
import { REJOIN_GIVE_UP_MS } from './liveRejoin'
import { playbackOf } from './playbackSession'
import { setTracing, traceOf } from './playerTrace'
import type { PlayIntent } from './playIntent'
import { shouldResumeAfterRecovery } from './resumeAfterRecovery'
import { isLanding, landHeldSeek, mayPlay, onLandingEnd } from './seekLanding'
import type { VideoHandle } from './videoHandle'

// A browser whose Media Source takes HEVC, as every one these tests stand
// for does; the one that does not says so for itself.
const mediaSourceBefore = Object.getOwnPropertyDescriptor(
  globalThis,
  'MediaSource'
)
before(function () {
  Object.defineProperty(globalThis, 'MediaSource', {
    configurable: true,
    value: { isTypeSupported: () => true }
  })
})
after(function () {
  if (mediaSourceBefore == null)
    Reflect.deleteProperty(globalThis, 'MediaSource')
  else Object.defineProperty(globalThis, 'MediaSource', mediaSourceBefore)
})

/**
 * What happens to a live game when the stream stumbles.
 *
 * `recoverMediaError` detaches the media element and attaches it again, and
 * detaching calls `load()` — which resets the element, and a reset element is
 * paused. Nothing put it back, so a hiccup stopped the picture and left it
 * stopped until somebody pressed play. To a parent watching a game that is
 * indistinguishable from the game ending.
 */
describe('coming back from a stumble', function () {
  it('plays again when the recovery is what stopped it', function () {
    expect(
      shouldResumeAfterRecovery({
        recovering: true,
        wantsToPlay: true,
        paused: true
      })
    ).equals(true)
  })

  it('leaves a pause the viewer asked for alone', function () {
    // The viewer pressed pause, and then the stream stumbled. Playing again
    // here would take the control away from the person holding it.
    expect(
      shouldResumeAfterRecovery({
        recovering: true,
        wantsToPlay: false,
        paused: true
      })
    ).equals(false)
  })

  it('does nothing when nothing stopped', function () {
    expect(
      shouldResumeAfterRecovery({
        recovering: true,
        wantsToPlay: true,
        paused: false
      })
    ).equals(false)
  })

  it('does nothing outside a recovery', function () {
    // A pause with no recovery in flight is the viewer's, whatever else is
    // true, and is never undone.
    expect(
      shouldResumeAfterRecovery({
        recovering: false,
        wantsToPlay: true,
        paused: true
      })
    ).equals(false)
  })
})

describe('how far ahead a grid tile loads', function () {
  it('recognizes the configured time-based live position after an outage', function () {
    expect(atLiveEdge(540, 600, 4, 3, 60)).equals(true)
    expect(atLiveEdge(500, 600, 4, 3, 60)).equals(false)
  })
})

/** A `<video>` that records what it was told, for both paths. */
class FakeVideo {
  src = ''
  error: { code: number } | null = null
  paused = true
  muted = false
  ended = false
  currentTime = 0
  duration = Number.NaN
  seekable = { length: 0, start: () => 0, end: () => 0 }
  seeking = false
  buffered = { length: 0, start: (_i: number) => 0, end: (_i: number) => 0 }
  readyState = 0
  loads = 0
  plays = 0
  removed: string[] = []
  native: string
  listeners = new Map<string, Set<() => void>>()
  constructor(native = 'maybe') {
    this.native = native
  }

  canPlayType(type: string): string {
    return type === HLS_MIME_TYPE ? this.native : ''
  }

  /** A load resets the element: paused, with no `pause` event. */
  load(): void {
    this.loads += 1
    this.paused = true
  }

  async play(): Promise<void> {
    this.plays += 1
    this.paused = false
  }

  pause(): void {
    this.paused = true
  }

  removeAttribute(name: string): void {
    this.removed.push(name)
    if (name === 'src') this.src = ''
  }

  addEventListener(
    type: string,
    listener: () => void,
    options?: { once?: boolean }
  ): void {
    const set = this.listeners.get(type) ?? new Set()
    const run =
      options?.once === true
        ? (): void => {
            set.delete(run)
            listener()
          }
        : listener
    if (options?.once === true) onceOf.set(listener, run)
    set.add(run)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type)
    set?.delete(listener)
    const once = onceOf.get(listener)
    if (once != null) set?.delete(once)
  }

  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }

  /** How many listeners are still attached, of any kind. */
  attached(): number {
    let total = 0
    for (const set of this.listeners.values()) total += set.size
    return total
  }
}
const onceOf = new WeakMap<() => void, () => void>()

/**
 * Safari's own player on an iPhone, which loads nothing into an element
 * until it is played: `load()` empties it and leaves it paused, blank, and
 * only a `play()` brings metadata and a picture. A desktop player would load
 * to its first frame by itself and say `canplay`; this one never does.
 */
class IphoneVideo extends FakeVideo {
  /** What the element reaches once it is played after a load. */
  reloadedAt = 0
  /** Whether `load()` says `pause`, as a playing element reset may. */
  pausesOnLoad = false
  /**
   * Whether a play made before there is footage to play stays pending, as
   * WebKit's does until `HAVE_FUTURE_DATA`, for `load()` to reject.
   */
  holdsPlays = false
  /** Plays still pending, rejected by the next `load()`. */
  pending: Array<(error: Error) => void> = []

  load(): void {
    super.load()
    for (const reject of this.pending.splice(0))
      reject(new DOMException('The operation was aborted.', 'AbortError'))
    const wasPlaying = !this.paused
    this.paused = true
    this.readyState = 0
    this.currentTime = 0
    this.seekable = { length: 0, start: () => 0, end: () => 0 }
    if (wasPlaying && this.pausesOnLoad) this.emit('pause')
  }

  async play(): Promise<void> {
    this.plays += 1
    this.paused = false
    this.emit('play')
    if (this.readyState === 0 && this.src !== '') {
      this.readyState = 4
      this.currentTime = this.reloadedAt
      this.emit('loadedmetadata')
      this.emit('canplay')
    } else if (this.holdsPlays && this.readyState < 3) {
      await new Promise<void>((_resolve, reject) => {
        this.pending.push(reject)
      })
    }
  }

  /** Its metadata, unplayed, as iOS 27 loads a grid tile and a reload. */
  loadUnplayed(): void {
    this.readyState = 1
    this.currentTime = this.reloadedAt
    this.emit('loadedmetadata')
  }
}

/**
 * Safari's own player on an iPhone as iOS 27's trace showed it, recording
 * the order of what it is told. A load brings no metadata until it is played
 * (`IphoneVideo`), unless told to (`loadUnplayed`, a reload's on the trace).
 * A play stays pending until a seek finishes or a pause or load rejects it.
 * A seek written while a play called before the metadata is still pending
 * stands for good; one written with no such play finishes when its footage
 * arrives (`arrive`).
 */
class TracedIphoneVideo extends FakeVideo {
  /** `play`, `pause`, `load` and each `currentTime` write, in order. */
  log: string[] = []
  /** Plays still pending, and whether each was called before the metadata. */
  waiting: Array<{
    early: boolean
    resolve: () => void
    reject: (error: Error) => void
  }> = []

  /** Whether the seek under way stands for good. */
  stands = false
  /** Where a load starts: the live start, far from the grid's place. */
  liveStart = 160
  place = 0
  constructor() {
    super()
    Object.defineProperty(this, 'currentTime', {
      configurable: true,
      get: () => this.place,
      set: (to: number) => {
        const pending = this.waiting.length > 0
        this.log.push(pending ? `write ${to} under a play` : `write ${to}`)
        this.place = to
        if (this.readyState >= 1) {
          this.seeking = true
          this.stands = this.waiting.some(play => play.early)
        }
      }
    })
  }

  private abort(): void {
    for (const play of this.waiting.splice(0))
      play.reject(new DOMException('The operation was aborted.', 'AbortError'))
  }

  load(): void {
    super.load()
    this.log.push('load')
    this.abort()
    this.readyState = 0
    this.place = 0
    this.seeking = false
    this.stands = false
  }

  async play(): Promise<void> {
    const early = this.readyState === 0
    this.log.push('play')
    this.plays += 1
    this.paused = false
    this.emit('play')
    const settled = new Promise<void>((resolve, reject) => {
      this.waiting.push({ early, resolve, reject })
    })
    if (early && this.src !== '') {
      this.readyState = 1
      this.place = this.liveStart
      this.emit('loadedmetadata')
    }
    await settled
  }

  pause(): void {
    this.log.push('pause')
    this.paused = true
    this.abort()
  }

  /** Its metadata, unplayed. */
  loadUnplayed(): void {
    this.readyState = 1
    this.place = this.liveStart
    this.emit('loadedmetadata')
  }

  /**
   * Footage arrives at the seek's place: one that stands stays put; any
   * other finishes, and a pending play resolves. Whether it finished.
   */
  arrive(): boolean {
    if (this.stands || !this.seeking) return false
    this.seeking = false
    this.readyState = 4
    for (const play of this.waiting.splice(0)) play.resolve()
    this.emit('seeked')
    return true
  }
}

/**
 * Safari's own player on iOS 27 as the stress runs traced it, for the one
 * guard on a grid tile's plays (6.harness-review.1: no fake rejected a
 * pending play at `load()`):
 * - a load brings its metadata unplayed, when the network lets it
 *   (`metadataArrives`); a play never brings it;
 * - a play stays pending until footage plays at a finished seek, and
 *   `load()` rejects every pending play with an `AbortError`, as Safari does;
 * - a seek written while a play called before the metadata is pending, or
 *   paused in mid-way, stands for good (`arrive` says no);
 * - every play called before the metadata is counted (`earlyPlays`).
 */
class SafariVideo extends FakeVideo {
  /** `play r<readyState>`, `pause`, `load` and `write <sec>`, in order. */
  log: string[] = []
  /** Plays called before the load's metadata. */
  earlyPlays = 0
  /** Plays still pending. */
  waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
  /** Pending plays a `load()` rejected. */
  aborted = 0
  /** Whether a play called before the metadata is still pending. */
  earlyPending = false
  /** Whether the seek under way stands for good. */
  stands = false
  /** Where a load starts unless a place was written before its metadata. */
  liveStart = 160
  place = 0
  constructor() {
    super()
    Object.defineProperty(this, 'currentTime', {
      configurable: true,
      get: () => this.place,
      set: (to: number) => {
        this.log.push(`write ${to}`)
        this.place = to
        if (this.readyState >= 1) {
          this.seeking = true
          this.stands = this.earlyPending
        }
      }
    })
  }

  load(): void {
    super.load()
    this.log.push('load')
    for (const play of this.waiting.splice(0)) {
      this.aborted += 1
      play.reject(new DOMException('The operation was aborted.', 'AbortError'))
    }
    this.earlyPending = false
    this.readyState = 0
    this.place = 0
    this.seeking = false
    this.stands = false
  }

  async play(): Promise<void> {
    this.log.push(`play r${this.readyState}`)
    this.plays += 1
    if (this.readyState === 0) {
      this.earlyPlays += 1
      this.earlyPending = true
    }
    this.paused = false
    this.emit('play')
    await new Promise<void>((resolve, reject) => {
      this.waiting.push({ resolve, reject })
    })
  }

  pause(): void {
    this.log.push('pause')
    this.paused = true
    // Paused mid-seek, the seek stands (cause, point 7).
    if (this.seeking) this.stands = true
    for (const play of this.waiting.splice(0))
      play.reject(new DOMException('The operation was aborted.', 'AbortError'))
  }

  /** The load's metadata, unplayed. */
  metadataArrives(): void {
    this.readyState = 1
    if (this.place === 0) this.place = this.liveStart
    this.emit('loadedmetadata')
  }

  /**
   * Footage arrives at the seek's place: one that stands stays put; any
   * other finishes, and a pending play plays. Whether it finished.
   */
  arrive(): boolean {
    if (this.stands || !this.seeking) return false
    this.seeking = false
    this.readyState = 4
    this.emit('seeked')
    if (!this.paused) {
      for (const play of this.waiting.splice(0)) play.resolve()
      this.emit('playing')
    }
    return true
  }
}

/**
 * A load's metadata arrives, unplayed (`readyState` 1 at least), and the task
 * after it runs: a held tile's landing plays there, after any seek a later
 * listener of the same event wrote.
 */
function metadata(
  video: FakeVideo,
  clock: { advance: (ms: number) => void }
): void {
  video.readyState = Math.max(video.readyState, 1)
  video.emit('loadedmetadata')
  clock.advance(0)
}

/** What the `?debug=1` trace holds for `video`, oldest first. */
function stepsOf(video: object): string[] {
  return (traceOf(video)?.entries() ?? []).map(entry => entry.what)
}

/** A clock that only moves when the test says so. */
function manualClock(): RetryClock & { advance: (ms: number) => void } {
  let now = 1_000_000
  let timers: Array<{ at: number; run: () => void; id: number }> = []
  let next = 1
  return {
    now: () => now,
    setTimeout: (run, ms) => {
      const id = next++
      timers.push({ at: now + ms, run, id })
      return id
    },
    clearTimeout: id => {
      timers = timers.filter(timer => timer.id !== id)
    },
    advance: ms => {
      now += ms
      const due = timers.filter(timer => timer.at <= now)
      timers = timers.filter(timer => timer.at > now)
      for (const timer of due) timer.run()
    }
  }
}

/** Runs `body` with `navigator.vendor` reading as given. */
function asBrowser(vendor: string, body: () => void): void {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { vendor }
  })
  try {
    body()
  } finally {
    if (before == null) Reflect.deleteProperty(globalThis, 'navigator')
    else Object.defineProperty(globalThis, 'navigator', before)
  }
}

describe('who plays the playlist', function () {
  it('is WebKit itself on Apple’s engine, even with Media Source', function () {
    expect(
      hlsEngine({ vendor: APPLE_VENDOR, nativeHls: true, mediaSource: true })
    ).equals('native')
  })

  it('is hls.js on Apple’s engine when native HLS is missing', function () {
    expect(
      hlsEngine({ vendor: APPLE_VENDOR, nativeHls: false, mediaSource: true })
    ).equals('hls.js')
  })

  it('is hls.js in Chrome, Edge, Brave and Firefox', function () {
    // Chrome answers `maybe` for HLS whether or not it can play it.
    for (const vendor of ['Google Inc.', '']) {
      expect(hlsEngine({ vendor, nativeHls: true, mediaSource: true })).equals(
        'hls.js'
      )
      expect(hlsEngine({ vendor, nativeHls: false, mediaSource: true })).equals(
        'hls.js'
      )
    }
  })

  it('is the browser where there is no Media Source but Apple’s own HLS, and nobody else there', function () {
    expect(
      hlsEngine({ vendor: APPLE_VENDOR, nativeHls: true, mediaSource: false })
    ).equals('native')
    // Chrome answers `maybe` to HLS either way: without Media Source to
    // decode through, nothing plays it.
    expect(
      hlsEngine({ vendor: 'Google Inc.', nativeHls: true, mediaSource: false })
    ).equals('none')
  })

  it('is nobody without either', function () {
    expect(
      hlsEngine({ vendor: APPLE_VENDOR, nativeHls: false, mediaSource: false })
    ).equals('none')
  })
})

describe('attaching in a browser', function () {
  const url = 'https://example.com/media/vid_example/master.m3u8'
  type Stubbed = Record<string, unknown>
  let saved: Stubbed = {}
  let calls: string[] = []
  let config: Hls['config']

  /** hls.js as if Media Source were here, recording what it was asked. */
  function withMediaSource(): void {
    const proto = Hls.prototype as unknown as Stubbed
    saved = {
      isSupported: (Hls as unknown as Stubbed).isSupported,
      loadSource: proto.loadSource,
      attachMedia: proto.attachMedia,
      destroy: proto.destroy
    }
    calls = []
    Hls.isSupported = () => true
    proto.loadSource = function (this: Hls, source: string) {
      config = this.config
      calls.push(`loadSource ${source}`)
    }
    proto.attachMedia = () => {
      calls.push('attachMedia')
    }
    proto.destroy = () => {
      calls.push('destroy')
    }
  }

  afterEach(function () {
    if (saved.isSupported == null) return
    const proto = Hls.prototype as unknown as Stubbed
    Hls.isSupported = saved.isSupported as typeof Hls.isSupported
    proto.loadSource = saved.loadSource
    proto.attachMedia = saved.attachMedia
    proto.destroy = saved.destroy
    saved = {}
  })

  it('hands Safari the address and takes it back on teardown', function () {
    withMediaSource()
    const video = new FakeVideo()
    asBrowser(APPLE_VENDOR, () => {
      const detach = attachHls(video as unknown as VideoHandle, url)
      expect(video.src).equals(url)
      expect(calls).deep.equals([])
      detach()
    })
    expect(video.src).equals('')
    expect(video.removed).deep.equals(['src'])
    expect(video.loads).equals(1)
    expect(video.attached()).equals(0)
  })

  it('gives a single live viewer half a minute ahead, twenty seconds behind and 45 s of live delay (U24, U29)', function () {
    withMediaSource()
    const video = new FakeVideo()
    asBrowser('Google Inc.', () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        {
          wantsToPlay: () => true,
          isLive: () => true
        }
      )
      expect(config.maxBufferLength).equals(30)
      expect(config.maxMaxBufferLength).equals(30)
      expect(config.liveSyncDuration).equals(45)
      expect(config.backBufferLength).equals(20)
      detach()
    })
  })

  it('starts a tile where its grid placed it, and leaves the rest to hls.js', function () {
    withMediaSource()
    const video = new FakeVideo()
    asBrowser('Google Inc.', () => {
      attachHls(video as unknown as VideoHandle, url, undefined, {
        wantsToPlay: () => true,
        isLive: () => true,
        buffer: { aheadSec: 30 },
        startSec: 2009
      })()
      expect(config.startPosition).equals(2009)
      attachHls(video as unknown as VideoHandle, url)()
      expect(config.startPosition).equals(-1)
    })
  })

  it('keeps recording buffers, and a live grid tile’s limits with the same live delay (U24)', function () {
    withMediaSource()
    const video = new FakeVideo()
    asBrowser('Google Inc.', () => {
      attachHls(video as unknown as VideoHandle, url)()
      expect(config.maxBufferLength).equals(30)
      expect(config.maxMaxBufferLength).equals(30)
      expect(config.backBufferLength).equals(20)
      expect(config.liveSyncDuration).equals(undefined)
      attachHls(video as unknown as VideoHandle, url, undefined, {
        wantsToPlay: () => true,
        isLive: () => true,
        buffer: { aheadSec: 10 }
      })()
      expect(config.maxBufferLength).equals(10)
      expect(config.maxMaxBufferLength).equals(10)
      expect(config.liveSyncDuration).equals(45)
    })
  })

  it('attaches live stall recovery to Safari without replacing its engine', function () {
    withMediaSource()
    const video = new FakeVideo()
    asBrowser(APPLE_VENDOR, () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        {
          wantsToPlay: () => false,
          isLive: () => true
        }
      )
      expect(video.src).equals(url)
      expect(calls).deep.equals([])
      detach()
    })
    expect(video.attached()).equals(0)
  })

  it('joins the latest native HLS footage only on the first play', function () {
    withMediaSource()
    const video = new FakeVideo()
    video.seekable = { length: 1, start: () => 0, end: () => 7200 }
    video.paused = false
    asBrowser(APPLE_VENDOR, () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        {
          wantsToPlay: () => true,
          isLive: () => true
        }
      )
      video.emit('play')
      expect(video.currentTime).equals(7155)
      video.currentTime = 300
      video.emit('play')
      expect(video.currentTime).equals(300)
      detach()
    })
    expect(video.attached()).equals(0)
  })

  it('preserves an explicit highlight or restored position on first play', function () {
    withMediaSource()
    const video = new FakeVideo()
    video.seekable = { length: 1, start: () => 0, end: () => 7200 }
    video.paused = false
    video.currentTime = 300
    asBrowser(APPLE_VENDOR, () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        {
          wantsToPlay: () => true,
          isLive: () => true,
          startAtLiveEdge: false
        }
      )
      video.emit('play')
      expect(video.currentTime).equals(300)
      detach()
    })
  })

  it('uses hls.js in Chrome and destroys it on teardown', function () {
    withMediaSource()
    const video = new FakeVideo()
    asBrowser('Google Inc.', () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        { wantsToPlay: () => true, buffer: { aheadSec: 10 } }
      )
      expect(video.src).equals('')
      expect(calls).deep.equals([`loadSource ${url}`, 'attachMedia'])
      detach()
    })
    expect(calls).deep.equals([`loadSource ${url}`, 'attachMedia', 'destroy'])
    expect(video.attached()).equals(0)
  })

  it('never lands an hls.js tile’s seek (U8)', function () {
    withMediaSource()
    const video = new FakeVideo()
    asBrowser('Google Inc.', () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        { wantsToPlay: () => false, buffer: { aheadSec: 10 } }
      )
      video.currentTime = 30
      video.seeking = true
      video.emit('seeking')
      expect(isLanding(video)).equals(false)
      detach()
    })
  })

  it('uses hls.js on WebKit without native HLS', function () {
    withMediaSource()
    const video = new FakeVideo('')
    asBrowser(APPLE_VENDOR, () => {
      attachHls(video as unknown as VideoHandle, url)()
    })
    expect(calls).deep.equals([`loadSource ${url}`, 'attachMedia', 'destroy'])
    expect(video.src).equals('')
  })

  it('leaves the element alone with neither', function () {
    // No Media Source in Node, and this element plays no HLS.
    const video = new FakeVideo('')
    asBrowser('Google Inc.', () => {
      attachHls(video as unknown as VideoHandle, url)()
    })
    expect(video.src).equals('')
    expect(video.loads).equals(0)
    expect(video.attached()).equals(0)
  })
})

describe('a grid tile on the browser’s own player', function () {
  const url = 'https://example.com/media/vid_example/master.m3u8'
  const tile = (wants: () => boolean): PlayIntent => ({
    wantsToPlay: wants,
    buffer: { aheadSec: 30 }
  })

  it('is played silently once its metadata is in, to its first frame, and held there', async function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      tile(() => false),
      clock
    )
    expect(video.plays, 'nothing before the metadata').equals(0)
    metadata(video, clock)
    expect(video.plays).equals(1)
    expect(video.muted).equals(true)
    video.readyState = 4
    video.emit('canplay')
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
    // Once: a later stall's recovery is not taken for the first frame.
    video.emit('canplay')
    expect(video.plays).equals(1)
  })

  it('plays on from its first frame when the grid wants it playing by then', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    video.muted = true
    attachNativeHls(
      video,
      url,
      undefined,
      tile(() => true),
      clock
    )
    metadata(video, clock)
    video.readyState = 4
    video.emit('canplay')
    expect(video.paused).equals(false)
    // Its sound as it was: muted.
    expect(video.muted).equals(true)
  })

  it('leaves a heard tile it keeps playing silent, and says its sound waits for a tap', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    let held = 0
    attachNativeHls(
      video,
      url,
      undefined,
      { ...tile(() => true), onSoundHeld: () => (held += 1) },
      clock
    )
    metadata(video, clock)
    video.readyState = 4
    video.emit('canplay')
    expect(video.paused).equals(false)
    // Unmuted without a tap, an iPhone would pause it.
    expect(video.muted).equals(true)
    expect(held).equals(1)
  })

  it('puts back the sound the owner wants now, not what the element had at the start', function () {
    // An angle nobody hears, its element not yet told so when it attached.
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      { ...tile(() => false), muted: () => true },
      clock
    )
    metadata(video, clock)
    video.readyState = 4
    video.emit('canplay')
    expect(video.paused).equals(true)
    expect(video.muted).equals(true)
  })

  it('puts the sound back if Safari refuses the play, or the tile goes first', async function () {
    const refused = new FakeVideo()
    const clock = manualClock()
    refused.play = async () => {
      throw new Error('NotAllowedError')
    }
    attachNativeHls(
      refused,
      url,
      undefined,
      tile(() => false),
      clock
    )
    metadata(refused, clock)
    expect(isLanding(refused)).equals(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(isLanding(refused)).equals(false)
    expect(refused.muted).equals(false)
    const gone = new FakeVideo()
    const goneClock = manualClock()
    const detach = attachNativeHls(
      gone,
      url,
      undefined,
      tile(() => false),
      goneClock
    )
    metadata(gone, goneClock)
    expect(gone.muted).equals(true)
    detach()
    expect(gone.muted).equals(false)
    expect(isLanding(gone)).equals(false)
  })

  it('is left alone when already playing, and a single player is never primed', function () {
    const playing = new FakeVideo()
    const clock = manualClock()
    playing.paused = false
    attachNativeHls(
      playing,
      url,
      undefined,
      tile(() => true),
      clock
    )
    metadata(playing, clock)
    clock.advance(METADATA_WAIT_MS)
    expect(playing.plays).equals(0)
    const single = new FakeVideo()
    const singleClock = manualClock()
    attachNativeHls(
      single,
      url,
      undefined,
      { wantsToPlay: () => false },
      singleClock
    )
    singleClock.advance(METADATA_WAIT_MS)
    metadata(single, singleClock)
    expect(single.plays).equals(0)
    expect(single.muted).equals(false)
  })
})

describe('a held grid tile’s seek, landed playing (U5)', function () {
  const url = 'https://example.com/media/vid_example/master.m3u8'
  afterEach(function () {
    setTracing(undefined)
  })

  /** The events a landing listens to while it lasts. */
  const LANDING_EVENTS = [
    'seeked',
    'canplay',
    'playing',
    'progress',
    'emptied'
  ] as const
  const counts = (video: FakeVideo): number[] =>
    LANDING_EVENTS.map(name => video.listeners.get(name)?.size ?? 0)

  /**
   * A live grid tile on Safari's own player, attached, its first landing
   * done: paused at its first frame, held. `wants` is whether the grid wants
   * it playing.
   */
  function held(
    options: {
      wants?: { now: boolean }
      intent?: Partial<PlayIntent>
      video?: FakeVideo
    } = {}
  ): {
    video: FakeVideo
    clock: ReturnType<typeof manualClock>
    detach: () => void
    seek: (to: number) => void
    writes: number[]
  } {
    const video = options.video ?? new FakeVideo()
    const wants = options.wants ?? { now: false }
    const clock = manualClock()
    const detach = attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => wants.now,
        isLive: () => true,
        buffer: { aheadSec: 30 },
        ...options.intent
      },
      clock
    )
    metadata(video, clock)
    video.readyState = 4
    video.emit('canplay')
    // Every write to `currentTime` from here on, the landing's or anyone's.
    const writes: number[] = []
    let at = video.currentTime
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => at,
      set: (to: number) => {
        writes.push(to)
        at = to
      }
    })
    const seek = (to: number): void => {
      video.currentTime = to
      video.seeking = true
      video.readyState = 1
      video.emit('seeking')
    }
    return { video, clock, detach, seek, writes }
  }

  it('plays a held tile, muted, while it seeks, and pauses it with its sound back only once the seek has finished', function () {
    const { video, seek, writes } = held()
    expect(video.paused, 'held after the attach').equals(true)
    expect(video.plays).equals(1)
    seek(51.9)
    expect(video.paused).equals(false)
    expect(video.muted).equals(true)
    expect(isLanding(video)).equals(true)
    expect(video.plays).equals(2)
    // Safari's stand on iOS 27: canplay every 130 ms, readyState flapping,
    // still seeking. Not a landing.
    for (let i = 0; i < 10; i++) {
      video.readyState = i % 2 === 0 ? 3 : 2
      video.emit('canplay')
    }
    expect(video.paused).equals(false)
    expect(isLanding(video)).equals(true)
    expect(video.plays).equals(2)
    // A playing while it seeks is no landing either.
    video.emit('playing')
    expect(isLanding(video)).equals(true)
    // Finished, but with nothing after the picture yet: not yet.
    video.seeking = false
    video.readyState = 2
    video.emit('seeked')
    expect(isLanding(video)).equals(true)
    video.readyState = 4
    video.emit('canplay')
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
    expect(isLanding(video)).equals(false)
    expect(writes, 'the landing never moves it').deep.equals([51.9])
  })

  it('lands a seek inside what it holds at its seeked', function () {
    const { video, seek } = held()
    seek(30)
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(video.paused).equals(true)
    expect(isLanding(video)).equals(false)
  })

  it('puts back the sound the owner wants at the landing', function () {
    let muted = false
    const { video, seek } = held({ intent: { muted: () => muted } })
    seek(30)
    muted = true
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(video.muted).equals(true)
  })

  it('leaves a tile the grid wants by then playing: silent, its sound held for a tap, or with it once a tap has given it', function () {
    const wants = { now: false }
    let held1 = 0
    const silent = held({
      wants,
      intent: { onSoundHeld: () => (held1 += 1) }
    })
    silent.seek(30)
    wants.now = true
    silent.video.seeking = false
    silent.video.readyState = 4
    silent.video.emit('seeked')
    expect(silent.video.paused).equals(false)
    expect(silent.video.muted).equals(true)
    expect(held1).equals(1)
    expect(isLanding(silent.video)).equals(false)

    // Played with sound once (a tap), then held for a scrub.
    const heardWants = { now: false }
    let held2 = 0
    const heard = held({
      wants: heardWants,
      intent: { onSoundHeld: () => (held2 += 1) }
    })
    heard.video.paused = false
    heard.video.emit('play')
    heard.video.pause()
    heard.seek(30)
    expect(heard.video.muted).equals(true)
    heardWants.now = true
    heard.video.seeking = false
    heard.video.readyState = 4
    heard.video.emit('seeked')
    expect(heard.video.paused).equals(false)
    expect(heard.video.muted).equals(false)
    expect(held2).equals(0)
  })

  it('keeps one landing going through the seeks that follow, with one set of listeners, and waits for the last', function () {
    const { video, seek } = held()
    const before = counts(video)
    seek(30)
    const landing = counts(video)
    expect(landing).deep.equals(before.map(count => count + 1))
    seek(40)
    seek(50)
    expect(video.plays, 'one play for the run').equals(2)
    expect(counts(video)).deep.equals(landing)
    // The first seek's seeked, the next one already under way: still landing.
    video.emit('seeked')
    expect(isLanding(video)).equals(true)
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(video.paused).equals(true)
    expect(counts(video)).deep.equals(before)
  })

  it('plays the attach’s landing after the arrival’s seek, and lands it at that seek, not at a canplay mid-seek (full screen)', function () {
    setTracing(true)
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    expect(isLanding(video), 'nothing played before the metadata').equals(false)
    expect(video.plays).equals(0)
    // The arrival (`onAttached`, registered after the attach) sends it where
    // the game is, at the same metadata.
    const order: string[] = []
    const play = video.play.bind(video)
    video.play = async () => {
      order.push('play')
      await play()
    }
    video.addEventListener('loadedmetadata', () => {
      order.push('write 79.9')
      video.currentTime = 79.9
      video.seeking = true
    })
    video.readyState = 1
    video.emit('loadedmetadata')
    expect(video.plays, 'none at the metadata itself').equals(0)
    video.emit('seeking')
    expect(order).deep.equals(['write 79.9', 'play'])
    clock.advance(0)
    expect(video.plays, 'one play').equals(1)
    video.readyState = 3
    video.emit('canplay')
    expect(isLanding(video)).equals(true)
    expect(video.paused).equals(false)
    const what = (traceOf(video)?.entries() ?? []).map(entry => entry.what)
    expect(what).includes('land:metadata')
    expect(what).not.includes('land:fallback')
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.currentTime).equals(79.9)
  })

  it('plays nothing at attach for a tile that can already play where it stands', function () {
    const video = new FakeVideo()
    video.readyState = 4
    attachNativeHls(
      video,
      url,
      undefined,
      { wantsToPlay: () => false, buffer: { aheadSec: 30 } },
      manualClock()
    )
    expect(video.plays).equals(0)
    expect(isLanding(video)).equals(false)
  })

  it('never lands a card preview’s, a single player’s or a wanted tile’s seek', function () {
    for (const intent of [
      { wantsToPlay: () => false, preview: true, buffer: { aheadSec: 30 } },
      { wantsToPlay: () => false, isLive: () => true }
    ] satisfies PlayIntent[]) {
      const video = new FakeVideo()
      attachNativeHls(video, url, undefined, intent, manualClock())
      video.currentTime = 30
      video.seeking = true
      video.emit('seeking')
      expect(video.plays).equals(0)
      expect(isLanding(video)).equals(false)
    }
    const wanted = held({ wants: { now: true } })
    expect(wanted.video.paused, 'played on from the attach').equals(false)
    wanted.video.pause()
    wanted.seek(30)
    expect(wanted.video.plays).equals(1)
    expect(isLanding(wanted.video)).equals(false)
  })

  it('ends unlanded at a pause it did not make, a refused play, a reset or a detach: paused, its sound back', async function () {
    const paused = held()
    paused.seek(30)
    paused.video.pause()
    paused.video.emit('pause')
    expect(isLanding(paused.video)).equals(false)
    expect(paused.video.muted).equals(false)
    // Its listeners are gone: a later landed state pauses nothing more.
    paused.video.play().catch(() => undefined)
    paused.video.seeking = false
    paused.video.readyState = 4
    paused.video.emit('seeked')
    expect(paused.video.paused).equals(false)

    const refused = held()
    refused.video.play = async () => {
      throw new Error('NotAllowedError')
    }
    refused.seek(30)
    expect(isLanding(refused.video)).equals(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(isLanding(refused.video)).equals(false)
    expect(refused.video.paused).equals(true)
    expect(refused.video.muted).equals(false)

    const emptied = held()
    emptied.seek(30)
    emptied.video.paused = true
    emptied.video.emit('emptied')
    expect(isLanding(emptied.video)).equals(false)
    expect(emptied.video.muted).equals(false)

    const gone = held()
    gone.seek(30)
    gone.detach()
    expect(isLanding(gone.video)).equals(false)
    expect(gone.video.muted).equals(false)
  })

  it('ignores a pause that came before its own play', function () {
    const { video, seek } = held()
    seek(30)
    // The grid's pause, made before the seek, heard after the seeking.
    video.emit('pause')
    expect(isLanding(video)).equals(true)
    expect(video.paused).equals(false)
  })

  it('starts afresh when its element was reset under it with no event', function () {
    setTracing(true)
    const { video, seek } = held()
    seek(30)
    video.paused = true
    seek(40)
    expect(video.plays).equals(3)
    expect(isLanding(video)).equals(true)
    expect(video.paused).equals(false)
    const what = (traceOf(video)?.entries() ?? []).map(entry => entry.what)
    // The attach's, the first seek's and the fresh one's.
    expect(what.filter(one => one === 'play():land')).length(3)
  })

  it('takes an unmute while it plays for a tap’s sound, and a landing’s own late play for none', function () {
    // Played silently, then the touch unmutes it while it plays: no `play`.
    const tapped = { now: false }
    let held1 = 0
    const unmuted = held({
      wants: tapped,
      intent: { onSoundHeld: () => (held1 += 1) }
    })
    tapped.now = true
    unmuted.video.muted = true
    unmuted.video.paused = false
    unmuted.video.emit('play')
    unmuted.video.muted = false
    unmuted.video.emit('volumechange')
    tapped.now = false
    unmuted.video.pause()
    unmuted.seek(30)
    expect(unmuted.video.muted).equals(true)
    tapped.now = true
    unmuted.video.seeking = false
    unmuted.video.readyState = 4
    unmuted.video.emit('seeked')
    expect(unmuted.video.paused).equals(false)
    expect(unmuted.video.muted, 'its sound back at once').equals(false)
    expect(held1).equals(0)

    // A seek inside what it holds lands before its own play is heard.
    const wants = { now: false }
    let held2 = 0
    const late = held({
      wants,
      intent: { onSoundHeld: () => (held2 += 1) }
    })
    late.seek(30)
    late.video.seeking = false
    late.video.readyState = 4
    late.video.emit('seeked')
    expect(late.video.paused).equals(true)
    late.video.emit('play')
    late.video.emit('volumechange')
    late.seek(40)
    wants.now = true
    late.video.seeking = false
    late.video.readyState = 4
    late.video.emit('seeked')
    expect(late.video.paused).equals(false)
    expect(late.video.muted, 'still waiting for a tap').equals(true)
    expect(held2).equals(1)
  })

  it('takes an unmute made while it lands for a tap’s sound: settled wanted, it keeps it', function () {
    const wants = { now: false }
    let asked = 0
    const tile = held({
      wants,
      intent: { onSoundHeld: () => (asked += 1) }
    })
    tile.seek(30)
    expect(isLanding(tile.video)).equals(true)
    expect(tile.video.muted).equals(true)
    // The viewer's touch (the sound zone, a scrub's unblock) unmutes it as
    // it lands, playing.
    tile.video.muted = false
    tile.video.emit('volumechange')
    wants.now = true
    tile.video.seeking = false
    tile.video.readyState = 4
    tile.video.emit('seeked')
    expect(tile.video.paused).equals(false)
    expect(tile.video.muted, 'its sound kept').equals(false)
    expect(asked, 'no tap asked for').equals(0)
  })

  it('never lands a seek to the media’s end, where a play would start it again', function () {
    for (const how of ['ended', 'duration'] as const) {
      const { video, seek } = held()
      video.duration = 90
      if (how === 'ended') video.ended = true
      seek(how === 'ended' ? 90 : 95)
      expect(isLanding(video), how).equals(false)
      expect(video.paused, how).equals(true)
      expect(video.plays, how).equals(1)
    }
    // Short of the end, it lands as ever.
    const { video, seek } = held()
    video.duration = 90
    seek(89.9)
    expect(isLanding(video)).equals(true)
  })

  it('ignores a reset queued before its play, and ends at one that comes paused', function () {
    const { video, seek } = held()
    seek(30)
    // `src` set again for a new address: the old teardown's `emptied`.
    video.emit('emptied')
    expect(isLanding(video)).equals(true)
    expect(video.muted).equals(true)
    video.paused = true
    video.emit('emptied')
    expect(isLanding(video)).equals(false)
    expect(video.muted).equals(false)
  })

  it('gives up a seek that stands with nothing arriving: paused where it stands, its sound back', function () {
    const { video, clock, seek } = held()
    seek(30)
    // The seek watch reloads it; the reload's landing, after its metadata
    // and the way back's seek, counts afresh.
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    metadata(video, clock)
    expect(isLanding(video)).equals(true)
    clock.advance(LANDING_STALE_MS - 1)
    // Footage arrives at the seek's place.
    video.buffered = { length: 1, start: () => 28, end: () => 41 }
    video.emit('progress')
    clock.advance(LANDING_STALE_MS - 1)
    expect(isLanding(video), 'footage still arriving').equals(true)
    // A seek after it, in the same landing, counts afresh; held there, the
    // watch only retries it.
    seek(40)
    clock.advance(LANDING_STALE_MS - 1)
    expect(isLanding(video)).equals(true)
    clock.advance(1)
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
    // Its listeners are gone: a later landed state does nothing more.
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(video.paused).equals(true)

    // The grid wants it by then: left playing for the grid, silent.
    const wants = { now: false }
    let sound = 0
    const wanted = held({ wants, intent: { onSoundHeld: () => (sound += 1) } })
    wanted.seek(30)
    wants.now = true
    // A load empties the element, as Safari's does: readyState 0.
    const load = wanted.video.load.bind(wanted.video)
    wanted.video.load = () => {
      load()
      wanted.video.readyState = 0
    }
    // The watch reloads it, wanted: nothing plays before its metadata; the
    // reload's landing plays after the way back's seek, and goes stale.
    wanted.clock.advance(SEEK_STUCK_MS)
    expect(wanted.video.loads).equals(1)
    expect(wanted.video.plays, 'nothing played before its metadata').equals(2)
    metadata(wanted.video, wanted.clock)
    expect(wanted.video.plays).equals(3)
    expect(isLanding(wanted.video)).equals(true)
    wanted.clock.advance(LANDING_STALE_MS)
    expect(isLanding(wanted.video)).equals(false)
    expect(wanted.video.paused).equals(false)
    expect(sound).equals(1)
  })

  it('gives up a seek whose progress brings nothing at its place, however often it comes', function () {
    // iOS 27's wedge: `progress` again and again, nothing more at the
    // seek's place.
    const { video, clock, seek } = held()
    seek(30)
    for (let i = 0; i < 11; i++) {
      clock.advance(500)
      video.emit('progress')
    }
    // The watch reloaded it at SEEK_STUCK_MS; its way back seeks.
    expect(video.loads).equals(1)
    video.emit('emptied')
    video.emit('loadedmetadata')
    video.emit('seeking')
    for (let i = 0; i < 11; i++) {
      clock.advance(500)
      video.emit('progress')
    }
    expect(isLanding(video), 'not yet').equals(true)
    clock.advance(LANDING_STALE_MS - 11 * 500)
    expect(
      isLanding(video),
      'stale at LANDING_STALE_MS, not after the last progress'
    ).equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
  })

  it('gives up an attach landing that never loads past its metadata', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    clock.advance(METADATA_WAIT_MS)
    expect(isLanding(video), 'nothing plays before the metadata').equals(false)
    expect(video.plays).equals(0)
    metadata(video, clock)
    expect(isLanding(video), 'the first load’s landing').equals(true)
    video.emit('progress')
    clock.advance(LANDING_STALE_MS - 1)
    expect(isLanding(video)).equals(true)
    clock.advance(1)
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
  })

  it('keeps an attach landing on a slow first load while progress comes, nothing yet held at its place', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    // Its metadata, unplayed: the first load's landing plays it.
    metadata(video, clock)
    // A weak link: the playlist and first segment take 8 s, with `progress`
    // every second and nothing buffered.
    for (let i = 0; i < 8; i++) {
      clock.advance(1000)
      video.emit('progress')
    }
    expect(LANDING_STALE_MS).lessThan(8000)
    expect(isLanding(video), 'still loading').equals(true)
    expect(video.paused).equals(false)
    // The first segment is in: it lands, and is paused.
    video.buffered = { length: 1, start: () => 0, end: () => 4 }
    video.readyState = 4
    video.emit('progress')
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
  })

  it('bounds an attach landing’s first load at FIRST_LOAD_MAX_MS while progress keeps coming with nothing held', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    // Its metadata, unplayed: the first load's landing plays it.
    metadata(video, clock)
    for (let ms = 1000; ms < FIRST_LOAD_MAX_MS; ms += 1000) {
      clock.advance(1000)
      video.emit('progress')
    }
    expect(isLanding(video), 'a slow first load is waited for').equals(true)
    for (let ms = 0; ms < LANDING_STALE_MS + 1000; ms += 1000) {
      clock.advance(1000)
      video.emit('progress')
    }
    expect(isLanding(video), 'but not for good').equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
  })

  it('bounds an attach landing’s first load once a range holds its place, and a seek’s wedge however long it loaded first', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    // Its metadata, unplayed: the first load's landing plays it.
    metadata(video, clock)
    // Held at its place, then `progress` that brings nothing more.
    video.buffered = { length: 1, start: () => 0, end: () => 1 }
    video.emit('progress')
    for (let i = 0; i < 11; i++) {
      clock.advance(500)
      video.emit('progress')
    }
    clock.advance(LANDING_STALE_MS - 11 * 500)
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)

    // The wedge on a seek after a slow first load: bounded as ever.
    const slow = new FakeVideo()
    const slowClock = manualClock()
    attachNativeHls(
      slow,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      slowClock
    )
    slowClock.advance(1000)
    slow.emit('progress')
    slow.currentTime = 30
    slow.seeking = true
    slow.readyState = 1
    slow.emit('seeking')
    for (let i = 0; i < 11; i++) {
      slowClock.advance(500)
      slow.emit('progress')
    }
    // The watch reloaded it; its way back seeks, and wedges as well.
    expect(slow.loads).equals(1)
    slow.emit('emptied')
    slow.emit('loadedmetadata')
    slow.emit('seeking')
    expect(isLanding(slow), 'landed after the way back’s seek').equals(true)
    for (let i = 0; i < 11; i++) {
      slowClock.advance(500)
      slow.emit('progress')
    }
    slowClock.advance(LANDING_STALE_MS - 11 * 500)
    expect(isLanding(slow), 'the seek’s wedge is still bounded').equals(false)
    expect(slow.paused).equals(true)
  })
  it('never plays a fresh full-screen tile before its metadata, however late: land:fallback, then the play after the arrival’s seek', async function () {
    setTracing(true)
    const video = new TracedIphoneVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    const ends: boolean[] = []
    onLandingEnd(video, () => ends.push(video.paused))
    // The arrival (`onAttached`, registered after the attach).
    video.addEventListener('loadedmetadata', () => {
      video.currentTime = 79.9
    })
    clock.advance(METADATA_WAIT_MS)
    expect(stepsOf(video)).includes('land:fallback')
    clock.advance(5 * METADATA_WAIT_MS)
    expect(video.log, 'never played to hurry it').deep.equals([])
    // Its metadata, late, unplayed: the arrival's seek, then the play.
    video.loadUnplayed()
    expect(video.log).deep.equals(['write 79.9'])
    clock.advance(0)
    expect(video.log).deep.equals(['write 79.9', 'play'])
    expect(video.stands, 'the arrival’s seek does not stand').equals(false)
    video.emit('seeking')
    // A canplay mid-seek is no landing.
    video.readyState = 3
    video.emit('canplay')
    expect(isLanding(video)).equals(true)
    expect(video.arrive()).equals(true)
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
    expect(video.currentTime).equals(79.9)
    expect(ends).deep.equals([true])
    const what = stepsOf(video)
    expect(what).not.includes('play():fallback')
    const order = [
      'land:fallback',
      'land:metadata',
      'play():land',
      'pause():land'
    ].map(step => what.indexOf(step))
    expect(order).deep.equals([...order].sort((a, b) => a - b))
    expect(order).not.includes(-1)
  })

  it('plays nothing for a late load at its end, or one that can already play where it stands', function () {
    const atEnd = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      atEnd,
      url,
      undefined,
      { wantsToPlay: () => false, buffer: { aheadSec: 30 } },
      clock
    )
    clock.advance(METADATA_WAIT_MS)
    atEnd.ended = true
    metadata(atEnd, clock)
    expect(isLanding(atEnd)).equals(false)
    expect(atEnd.paused).equals(true)
    expect(atEnd.plays).equals(0)

    const ready = new FakeVideo()
    const readyClock = manualClock()
    attachNativeHls(
      ready,
      url,
      undefined,
      { wantsToPlay: () => false, buffer: { aheadSec: 30 } },
      readyClock
    )
    readyClock.advance(METADATA_WAIT_MS)
    ready.readyState = 4
    metadata(ready, readyClock)
    expect(isLanding(ready)).equals(false)
    expect(ready.paused).equals(true)
    expect(ready.plays).equals(0)
    expect(ready.muted).equals(false)
  })

  it('plays nothing for a load the grid has played itself, and stops waiting on detach', function () {
    const played = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      played,
      url,
      undefined,
      { wantsToPlay: () => true, buffer: { aheadSec: 30 } },
      clock
    )
    played.paused = false
    clock.advance(METADATA_WAIT_MS)
    metadata(played, clock)
    expect(played.plays).equals(0)
    expect(isLanding(played)).equals(false)

    const gone = new FakeVideo()
    const goneClock = manualClock()
    const detach = attachNativeHls(
      gone,
      url,
      undefined,
      { wantsToPlay: () => false, buffer: { aheadSec: 30 } },
      goneClock
    )
    detach()
    goneClock.advance(METADATA_WAIT_MS)
    gone.emit('loadedmetadata')
    goneClock.advance(0)
    expect(gone.plays).equals(0)
  })
})

describe('a grid tile’s seek watch, landing (U6)', function () {
  const url = 'https://example.com/media/vid_example/index.m3u8'
  afterEach(function () {
    setTracing(undefined)
  })

  /**
   * A held grid tile sent to 667.8 s with nothing held there: its seek
   * stands, landing, playing; the watch reloads it.
   */
  function wedged(intent: Partial<PlayIntent> = {}): {
    video: FakeVideo
    clock: ReturnType<typeof manualClock>
    recovering: { now: boolean }
  } {
    setTracing(true)
    const recovering = { now: false }
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 },
        onRecovery: now => {
          recovering.now = now
        },
        ...intent
      },
      clock
    )
    metadata(video, clock)
    video.readyState = 4
    video.emit('canplay')
    video.seekable = { length: 1, start: () => 0, end: () => 1200 }
    video.currentTime = 667.8
    video.seeking = true
    video.readyState = 1
    video.emit('seeking')
    expect(isLanding(video)).equals(true)
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    return { video, clock, recovering }
  }

  const steps = (video: FakeVideo): string[] =>
    (traceOf(video)?.entries() ?? []).map(entry => entry.what)

  /**
   * The reload loaded, unplayed: its reset ended the landing; its metadata
   * comes with nothing played, the way back seeks, and the next landing's
   * play follows that seek.
   */
  function reloaded(video: FakeVideo): void {
    const plays = video.plays
    video.emit('emptied')
    expect(isLanding(video), 'the reset ends the landing').equals(false)
    expect(video.paused).equals(true)
    expect(video.muted, 'its sound back').equals(false)
    video.emit('loadedmetadata')
    expect(video.currentTime, 'back to the target').equals(667.8)
    expect(video.plays, 'nothing played before the way back').equals(plays)
    video.emit('seeking')
    expect(isLanding(video), 'the way back lands').equals(true)
    expect(video.plays).equals(plays + 1)
    const what = steps(video)
    expect(what.lastIndexOf('seekTo:reload_restore')).lessThan(
      what.lastIndexOf('play():land')
    )
    expect(what).includes('land:metadata')
  }

  for (const kind of ['live', 'recorded'] as const) {
    it(`sends a ${kind} tile whose way back wedged too back to its target, never to the live point, and lands it there`, function () {
      const { video, clock, recovering } = wedged(
        kind === 'live' ? {} : { isLive: undefined }
      )
      expect(video.plays, 'the reload plays nothing').equals(2)
      expect(isLanding(video)).equals(false)
      reloaded(video)
      expect(video.plays).equals(3)
      clock.advance(SEEK_STUCK_MS)
      expect(video.currentTime).equals(667.8)
      expect(recovering.now).equals(false)
      expect(steps(video)).includes('last_resort')
      expect(steps(video).at(-1)).equals('seekTo:stall_recovery')
      expect(steps(video)).not.includes('seekTo:cushion_join')
      // Its own seek: watched no more, still the one landing, until it has
      // stood with nothing arriving: then paused where it stands.
      video.emit('seeking')
      clock.advance(LANDING_STALE_MS - 1)
      expect(isLanding(video)).equals(true)
      clock.advance(1)
      expect(isLanding(video)).equals(false)
      expect(video.paused).equals(true)
      expect(video.muted).equals(false)
      expect(steps(video)).includes('pause():land_stale')
      for (let i = 0; i < 20; i++) clock.advance(SEEK_STUCK_MS)
      expect(video.loads).equals(1)
      expect(video.plays).equals(3)
      expect(video.currentTime).equals(667.8)
    })
  }

  it('sends the last resort to the grid’s own target, not the retry’s place', function () {
    const { video, clock } = wedged()
    reloaded(video)
    // The way back holds footage before its target: the watch retries there.
    video.buffered = { length: 1, start: () => 660, end: () => 668 }
    clock.advance(SEEK_STUCK_MS)
    expect(steps(video).at(-1)).equals('seekTo:stall_recovery')
    expect(video.currentTime).equals(667.8 - RETRY_BACK_SEC)
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(steps(video)).includes('last_resort')
    expect(video.currentTime, 'where the grid sent it').equals(667.8)
    expect(video.loads).equals(1)
  })

  it('reloads back to the grid’s own target after a retry, not the retry’s place', function () {
    setTracing(true)
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    video.readyState = 4
    video.emit('canplay')
    video.buffered = { length: 1, start: () => 660, end: () => 668 }
    video.currentTime = 667.8
    video.seeking = true
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(667.8 - RETRY_BACK_SEC)
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    video.paused = true
    video.emit('emptied')
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(667.8)
  })

  it('reloads a player that is not a grid tile back to where it stands, as before (#359)', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      { wantsToPlay: () => true, isLive: () => true },
      clock
    )
    video.readyState = 4
    video.emit('canplay')
    video.buffered = { length: 1, start: () => 660, end: () => 668 }
    video.currentTime = 667.8
    video.seeking = true
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(667.8 - RETRY_BACK_SEC)
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    video.paused = true
    video.emit('emptied')
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(667.8 - RETRY_BACK_SEC)
  })

  it('ends a landing whose play had resolved at the reload, and lands the way back with a play after its seek', function () {
    const { video } = wedged()
    video.emit('playing')
    expect(isLanding(video)).equals(false)
    reloaded(video)
    expect(steps(video)).includes('play():land')
    expect(video.plays).equals(3)
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(video.paused).equals(true)
    expect(video.currentTime).equals(667.8)
  })

  it('lands the way back after an error’s reload too', function () {
    setTracing(true)
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    video.readyState = 4
    video.emit('canplay')
    video.currentTime = 300
    video.seeking = true
    video.emit('seeking')
    video.emit('playing')
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.loads).equals(1)
    expect(video.plays, 'the reload plays nothing').equals(1)
    video.emit('emptied')
    expect(isLanding(video)).equals(false)
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(300)
    expect(video.plays).equals(1)
    video.emit('seeking')
    expect(isLanding(video)).equals(true)
    expect(video.plays).equals(2)
    video.seeking = false
    video.emit('seeked')
    expect(video.paused).equals(true)
    expect(video.currentTime).equals(300)
  })

  /**
   * A held live grid tile on iOS 27's player, attached and arrived at 79.9 s,
   * its metadata unplayed, landed there, paused.
   */
  function arrived(wantsToPlay: () => boolean = () => false): {
    video: TracedIphoneVideo
    clock: ReturnType<typeof manualClock>
  } {
    setTracing(true)
    const video = new TracedIphoneVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    const arrival = (): void => {
      video.currentTime = 79.9
      video.removeEventListener('loadedmetadata', arrival)
    }
    video.addEventListener('loadedmetadata', arrival)
    video.loadUnplayed()
    clock.advance(0)
    video.emit('seeking')
    expect(video.arrive(), 'the arrival lands').equals(true)
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    video.log.length = 0
    return { video, clock }
  }

  it('plays a held iPhone tile’s reload never before its metadata, however late, and lands it with a play after the way back’s seek', async function () {
    const { video, clock } = arrived()
    // A scrub, landing playing; its seek stands with nothing held there.
    video.currentTime = 200
    video.emit('seeking')
    expect(isLanding(video)).equals(true)
    video.stands = true
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads, 'the watch reloads it').equals(1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(isLanding(video), 'the reset ended the landing').equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
    clock.advance(2 * METADATA_WAIT_MS)
    expect(steps(video)).includes('land:fallback')
    expect(video.log.slice(video.log.indexOf('load'))).deep.equals(['load'])
    video.loadUnplayed()
    clock.advance(0)
    expect(video.log.slice(video.log.indexOf('load'))).deep.equals([
      'load',
      'write 200',
      'play'
    ])
    video.emit('seeking')
    expect(video.arrive(), 'the way back lands').equals(true)
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.currentTime).equals(200)
    expect(steps(video)).not.includes('last_resort')
    expect(steps(video)).not.includes('play():fallback')
  })

  it('plays a wanted iPhone tile’s reload only after its metadata and the way back’s seek, and leaves it playing once landed', async function () {
    let wants = false
    const { video, clock } = arrived(() => wants)
    // A scrub, landing playing; its seek stands with nothing held there.
    video.currentTime = 200
    video.emit('seeking')
    expect(isLanding(video)).equals(true)
    video.stands = true
    // The grid releases the tile while its landing seek still stands.
    wants = true
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads, 'the watch reloads it').equals(1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(steps(video)).not.includes('play():reload')
    expect(steps(video), 'the reload’s play waits').includes(
      'play-deferred:reload'
    )
    clock.advance(2 * METADATA_WAIT_MS)
    expect(
      video.log.slice(video.log.indexOf('load')),
      'nothing played before its metadata'
    ).deep.equals(['load'])
    video.loadUnplayed()
    clock.advance(0)
    expect(video.log.slice(video.log.indexOf('load'))).deep.equals([
      'load',
      'write 200',
      'play'
    ])
    video.emit('seeking')
    expect(video.arrive(), 'the way back lands').equals(true)
    expect(isLanding(video)).equals(false)
    expect(video.paused, 'the grid wants it playing').equals(false)
    expect(video.currentTime).equals(200)
  })

  it('lands the arrival and an error’s reload, its metadata unplayed, with the play after each seek and no retry: the trace’s stand replayed', async function () {
    const { video, clock } = arrived()
    expect(steps(video)).not.includes('retry')
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.loads).equals(1)
    expect(video.log).deep.equals(['load'])
    // Its metadata unplayed, as a reload's was on the trace.
    video.loadUnplayed()
    expect(video.log).deep.equals(['load', 'write 79.9'])
    clock.advance(0)
    expect(video.log).deep.equals(['load', 'write 79.9', 'play'])
    video.emit('seeking')
    expect(isLanding(video)).equals(true)
    expect(video.arrive()).equals(true)
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.currentTime).equals(79.9)
    clock.advance(SEEK_STUCK_MS)
    const what = steps(video)
    expect(what).not.includes('retry')
    // The reload took the unplayed path, not the fallback.
    expect(what.lastIndexOf('land:metadata')).greaterThan(
      what.lastIndexOf('reload:unwanted')
    )
    expect(what).not.includes('play():fallback')
    expect(video.log.some(entry => entry.includes('under a play'))).equals(
      false
    )
    // The order the trace refuted: a seek written under a play from before
    // the metadata stands, and the watch has to step in.
    const wrong = new TracedIphoneVideo()
    wrong.src = url
    wrong.play().catch(() => undefined)
    wrong.currentTime = 79.9
    expect(wrong.stands).equals(true)
    expect(wrong.arrive()).equals(false)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
})

describe('the one guard: no grid tile plays before its metadata', function () {
  const url = 'https://example.com/media/vid_example/index.m3u8'
  afterEach(function () {
    setTracing(undefined)
  })

  /**
   * A live grid tile on Safari's own player (`SafariVideo`), with the grid's
   * arrival at 79.9 s registered after the attach, as `onAttached` is: it
   * seeks, then plays a tile the grid wants (`playTile`, which asks first).
   */
  function attachTile(
    wants: { now: boolean },
    onSoundHeld?: () => void
  ): {
    video: SafariVideo
    clock: ReturnType<typeof manualClock>
  } {
    setTracing(true)
    const video = new SafariVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => wants.now,
        isLive: () => true,
        buffer: { aheadSec: 30 },
        onSoundHeld
      },
      clock
    )
    const arrival = (): void => {
      video.removeEventListener('loadedmetadata', arrival)
      video.currentTime = 79.9
      if (wants.now && mayPlay(video)) video.play().catch(() => undefined)
    }
    video.addEventListener('loadedmetadata', arrival)
    return { video, clock }
  }

  /** Attached and arrived, its metadata unplayed: landed at 79.9 s. */
  function arrived(
    wants: { now: boolean },
    onSoundHeld?: () => void
  ): {
    video: SafariVideo
    clock: ReturnType<typeof manualClock>
  } {
    const tile = attachTile(wants, onSoundHeld)
    tile.video.metadataArrives()
    tile.clock.advance(0)
    tile.video.emit('seeking')
    expect(tile.video.arrive(), 'the arrival lands').equals(true)
    expect(tile.video.paused).equals(!wants.now)
    tile.video.log.length = 0
    return tile
  }

  /** A scrub to 200 s whose seek stands, reloaded by the seek watch. */
  async function reloadedAt200(
    video: SafariVideo,
    clock: ReturnType<typeof manualClock>,
    wants: { now: boolean },
    wantedByThen: boolean
  ): Promise<void> {
    video.currentTime = 200
    video.emit('seeking')
    expect(isLanding(video), 'the scrub lands playing').equals(true)
    video.stands = true
    wants.now = wantedByThen
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads, 'the watch reloads it').equals(1)
    // The load rejected the landing's pending play, as Safari does.
    expect(video.aborted).equals(1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(isLanding(video), 'the rejection ends nothing more').equals(false)
  }

  it('arrival: plays a fresh tile, held or wanted, only after its metadata and the arrival’s seek', function () {
    for (const now of [false, true]) {
      const wants = { now }
      const { video, clock } = attachTile(wants)
      expect(mayPlay(video), 'the grid’s play waits').equals(false)
      clock.advance(METADATA_WAIT_MS - 1)
      expect(video.log).deep.equals([])
      video.metadataArrives()
      clock.advance(0)
      expect(video.log).deep.equals(['write 79.9', 'play r1'])
      expect(mayPlay(video)).equals(true)
      video.emit('seeking')
      expect(video.arrive()).equals(true)
      expect(video.paused, now ? 'wanted: plays on' : 'held').equals(!now)
      expect(video.earlyPlays).equals(0)
      expect(stepsOf(video)).not.includes('land:fallback')
    }
  })

  it('fallback: a metadata later than METADATA_WAIT_MS is traced and waited for, never played for', function () {
    const wants = { now: false }
    const { video, clock } = attachTile(wants)
    clock.advance(METADATA_WAIT_MS)
    expect(stepsOf(video)).includes('land:fallback')
    clock.advance(10 * METADATA_WAIT_MS)
    expect(video.plays).equals(0)
    video.metadataArrives()
    clock.advance(0)
    expect(video.log).deep.equals(['write 79.9', 'play r1'])
    video.emit('seeking')
    expect(video.arrive()).equals(true)
    expect(video.paused).equals(true)
    expect(video.earlyPlays).equals(0)
    expect(stepsOf(video)).not.includes('play():fallback')
  })

  it('no metadata in METADATA_MAX_MS: fails like an error — reloaded, then given up — never played before its metadata', function () {
    setTracing(true)
    const video = new SafariVideo()
    const clock = manualClock()
    let gaveUp = 0
    attachNativeHls(
      video,
      url,
      () => {
        gaveUp += 1
      },
      {
        wantsToPlay: () => true,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    expect(mayPlay(video), 'the grid’s play waits').equals(false)
    clock.advance(METADATA_WAIT_MS)
    expect(stepsOf(video)).includes('land:fallback')
    clock.advance(METADATA_MAX_MS - METADATA_WAIT_MS - 1)
    expect(stepsOf(video)).not.includes('land:no_metadata')
    clock.advance(1)
    expect(stepsOf(video)).includes('land:no_metadata')
    // Reloaded after the first failure's wait, and its wait armed again.
    clock.advance(1000)
    expect(video.loads).equals(1)
    // Never comes: reloaded until the reloads run out, then given up.
    // A second at a time: a timer is run only once its moment is reached.
    for (let i = 0; i < 600; i++) clock.advance(1000)
    expect(gaveUp).equals(1)
    expect(video.loads).greaterThan(1)
    expect(video.plays, 'never played').equals(0)
    expect(video.earlyPlays).equals(0)
  })

  it('a load recovered after METADATA_MAX_MS, before its reload: the reload is dropped and the tile plays on, never given up', function () {
    setTracing(true)
    const video = new SafariVideo()
    const clock = manualClock()
    let gaveUp = 0
    attachNativeHls(
      video,
      url,
      () => {
        gaveUp += 1
      },
      {
        wantsToPlay: () => true,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    expect(mayPlay(video), 'the grid’s play waits').equals(false)
    clock.advance(METADATA_WAIT_MS)
    clock.advance(METADATA_MAX_MS - METADATA_WAIT_MS)
    expect(stepsOf(video)).includes('land:no_metadata')
    // The slow load comes in during the reload's first wait.
    clock.advance(500)
    video.metadataArrives()
    clock.advance(0)
    video.emit('canplay')
    expect(video.paused, 'played once it can').equals(false)
    expect(video.earlyPlays).equals(0)
    for (let i = 0; i < 600; i++) clock.advance(1000)
    expect(video.loads, 'the dropped reload never runs').equals(0)
    expect(gaveUp, 'the recovered player is kept').equals(0)
    expect(video.paused).equals(false)
  })

  it('a metadata late but within METADATA_MAX_MS: landed, never reloaded', function () {
    const wants = { now: false }
    const { video, clock } = attachTile(wants)
    clock.advance(METADATA_WAIT_MS)
    clock.advance(METADATA_MAX_MS - METADATA_WAIT_MS - 1)
    video.metadataArrives()
    clock.advance(0)
    video.emit('seeking')
    expect(video.arrive()).equals(true)
    clock.advance(2 * METADATA_MAX_MS)
    expect(video.loads).equals(0)
    expect(stepsOf(video)).not.includes('land:no_metadata')
  })

  it('held reload: rejects the landing’s pending play at load(), and plays nothing until the metadata and the way back’s seek', async function () {
    const wants = { now: false }
    const { video, clock } = arrived(wants)
    await reloadedAt200(video, clock, wants, false)
    clock.advance(3 * METADATA_WAIT_MS)
    expect(video.log.slice(video.log.indexOf('load'))).deep.equals(['load'])
    video.metadataArrives()
    clock.advance(0)
    expect(video.log.slice(video.log.indexOf('load'))).deep.equals([
      'load',
      'write 200',
      'play r1'
    ])
    video.emit('seeking')
    expect(video.arrive(), 'the way back lands').equals(true)
    expect(video.paused).equals(true)
    expect(video.currentTime).equals(200)
    expect(video.earlyPlays).equals(0)
  })

  it('wanted reload: the reload’s and the grid’s plays wait for the metadata, then it plays after the way back’s seek and plays on', async function () {
    const wants = { now: false }
    const { video, clock } = arrived(wants)
    await reloadedAt200(video, clock, wants, true)
    expect(stepsOf(video)).includes('play-deferred:reload')
    expect(stepsOf(video)).not.includes('play():reload')
    expect(mayPlay(video), 'the grid’s play waits too').equals(false)
    // The grid's own seek to the clock's place, written at readyState 0.
    video.currentTime = 200.5
    expect(mayPlay(video)).equals(false)
    video.metadataArrives()
    clock.advance(0)
    expect(video.log.slice(video.log.indexOf('load'))).deep.equals([
      'load',
      'write 200.5',
      'write 200',
      'play r1'
    ])
    video.emit('seeking')
    expect(video.arrive()).equals(true)
    expect(video.paused, 'the grid wants it playing').equals(false)
    expect(isLanding(video)).equals(false)
    expect(video.earlyPlays).equals(0)
  })

  it('onError reload: a wanted tile’s reload after an error plays only after its metadata and the way back’s seek', function () {
    const wants = { now: true }
    const { video, clock } = arrived(wants)
    expect(video.paused).equals(false)
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.loads).equals(1)
    expect(stepsOf(video)).includes('play-deferred:reload')
    video.error = null
    video.metadataArrives()
    clock.advance(0)
    expect(video.log).deep.equals(['load', 'write 79.9', 'play r1'])
    video.emit('seeking')
    expect(video.arrive()).equals(true)
    expect(video.paused).equals(false)
    expect(video.earlyPlays).equals(0)
  })

  it('scrub: a held tile’s seek, near a segment’s end, is written before the landing’s play', function () {
    const wants = { now: false }
    const { video } = arrived(wants)
    video.currentTime = 55.9
    video.emit('seeking')
    expect(video.log).deep.equals(['write 55.9', 'play r4'])
    expect(video.arrive()).equals(true)
    expect(video.paused).equals(true)
    expect(video.currentTime).equals(55.9)
    expect(video.earlyPlays).equals(0)
  })

  it('arms a load for a play asked before any metadata on a tile that was not waiting for one', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    video.paused = false
    attachNativeHls(
      video,
      url,
      undefined,
      { wantsToPlay: () => true, buffer: { aheadSec: 30 } },
      clock
    )
    video.paused = true
    expect(mayPlay(video)).equals(false)
    metadata(video, clock)
    expect(video.plays, 'played after its metadata').equals(1)
    expect(video.paused).equals(false)
  })

  it('the near-end stand: hands a seek made while the grid ran the tile to its landing at the hold, never pausing it mid-seek', function () {
    const wants = { now: true }
    const { video } = arrived(wants)
    expect(landHeldSeek(video), 'nothing to take: not seeking').equals(false)
    video.muted = false
    // The drag's seek while the grid still runs the tile: not landed.
    video.currentTime = 55.9
    video.emit('seeking')
    expect(isLanding(video)).equals(false)
    // The gate closes: the grid holds it (`holdPaused`).
    wants.now = false
    expect(landHeldSeek(video)).equals(true)
    expect(isLanding(video)).equals(true)
    expect(landHeldSeek(video), 'already its landing’s').equals(true)
    expect(video.log).deep.equals(['write 55.9'])
    expect(video.paused, 'not paused mid-seek').equals(false)
    expect(video.muted).equals(true)
    expect(video.arrive(), 'the seek finishes').equals(true)
    expect(isLanding(video)).equals(false)
    expect(video.paused, 'paused once landed').equals(true)
    expect(video.muted, 'its sound back').equals(false)
    // The old hold, a pause mid-seek, stood (82737, scrub 2).
    const paused = arrived({ now: true }).video
    paused.currentTime = 55.9
    paused.emit('seeking')
    paused.pause()
    expect(paused.arrive(), 'paused mid-seek, it stands').equals(false)
    expect(landHeldSeek(paused), 'a paused tile is not taken').equals(false)
  })

  /**
   * 11557's order, aimed scrub 2: the release seek written while the grid
   * still runs the tile, near a segment's end (63.9 s); Safari then drops the
   * whole buffer (`waiting`, readyState 2, nothing buffered) while the seek
   * stands at r2, and the gate holds the tile 1.7 s later.
   */
  function seekWhileRunThenDropped(
    wants: { now: boolean },
    onSoundHeld?: () => void
  ): {
    video: SafariVideo
    clock: ReturnType<typeof manualClock>
    atSeek: string[]
  } {
    const { video, clock } = arrived(wants, onSoundHeld)
    video.muted = false
    const before = stepsOf(video).length
    video.currentTime = 63.9
    video.emit('seeking')
    const atSeek = stepsOf(video).slice(before)
    clock.advance(653)
    video.readyState = 2
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    video.emit('waiting')
    video.emit('canplay')
    clock.advance(351)
    video.emit('progress')
    return { video, clock, atSeek }
  }

  it('11557: owns a seek made while the grid runs the tile from the seek itself, and pauses it once landed at the late hold', function () {
    const wants = { now: true }
    const { video, clock, atSeek } = seekWhileRunThenDropped(wants)
    expect(atSeek, 'owned at the seek').includes('land:seek')
    expect(stepsOf(video).filter(step => step === 'land:seek')).lengthOf(2)
    expect(isLanding(video), 'still the grid’s running tile').equals(false)
    expect(video.muted, 'its sound untouched while it runs').equals(false)
    expect(video.paused).equals(false)
    // The late hold, 1712 ms after the seek: the landing already owns it.
    clock.advance(708)
    wants.now = false
    expect(landHeldSeek(video)).equals(true)
    expect(isLanding(video)).equals(true)
    expect(video.muted, 'silent while held').equals(true)
    expect(landHeldSeek(video), 'held once').equals(true)
    expect(video.log, 'no play, and never paused mid-seek').deep.equals([
      'write 63.9'
    ])
    expect(video.paused).equals(false)
    expect(video.arrive(), 'the seek lands').equals(true)
    expect(isLanding(video)).equals(false)
    expect(video.paused, 'paused once landed').equals(true)
    expect(video.muted, 'its sound back').equals(false)
    expect(video.log).deep.equals(['write 63.9', 'pause'])
    expect(video.earlyPlays, 'no play before the metadata').equals(0)
  })

  it('11557, left wanted: the owned seek lands and plays on, its sound untouched', function () {
    let heldSound = 0
    const { video, atSeek } = seekWhileRunThenDropped({ now: true }, () => {
      heldSound += 1
    })
    expect(atSeek).includes('land:seek')
    expect(video.arrive()).equals(true)
    expect(video.paused, 'the grid wants it playing').equals(false)
    expect(video.muted).equals(false)
    expect(video.log).deep.equals(['write 63.9'])
    expect(heldSound, 'no sound to give back').equals(0)
    expect(landHeldSeek(video), 'landed: nothing left to take').equals(false)
    expect(video.earlyPlays).equals(0)
  })

  it('owns the arrival’s seek on a tile the grid played at its metadata, and holds it there unpaused', function () {
    const wants = { now: true }
    const { video } = attachTile(wants)
    video.metadataArrives()
    expect(video.log, 'the grid plays after its metadata').deep.equals([
      'write 79.9',
      'play r1'
    ])
    video.emit('seeking')
    expect(stepsOf(video)).includes('land:seek')
    wants.now = false
    expect(landHeldSeek(video)).equals(true)
    expect(video.arrive()).equals(true)
    expect(video.paused, 'held: paused once landed').equals(true)
    expect(video.log).deep.equals(['write 79.9', 'play r1', 'pause'])
    expect(video.earlyPlays).equals(0)
  })

  it('takes a seek written while the tile was paused and played by the grid after it, at the hold, unpaused', function () {
    const wants = { now: true }
    const { video } = arrived(wants)
    video.pause()
    video.emit('pause')
    video.log.length = 0
    // Paused at its seek: not owned, its play is the grid's.
    video.currentTime = 63.9
    video.emit('seeking')
    expect(landHeldSeek(video), 'paused: nothing to take').equals(false)
    video.play().catch(() => undefined)
    wants.now = false
    expect(landHeldSeek(video)).equals(true)
    expect(isLanding(video)).equals(true)
    expect(video.muted).equals(true)
    expect(video.arrive()).equals(true)
    expect(video.paused, 'paused once landed').equals(true)
    expect(video.log).deep.equals(['write 63.9', 'play r4', 'pause'])
    expect(video.earlyPlays).equals(0)
  })

  it('an owned seek: the viewer’s pause ends it, and one unwanted at its landing is paused, sound untouched', function () {
    // The viewer's pause mid-seek (rule 2c): paused as asked, sound as it was.
    const viewer = seekWhileRunThenDropped({ now: true })
    viewer.video.muted = false
    viewer.video.pause()
    viewer.video.emit('pause')
    expect(viewer.video.muted).equals(false)
    expect(landHeldSeek(viewer.video)).equals(false)
    // Unwanted by its landing with no hold: paused there, sound untouched.
    const wants = { now: true }
    const unwanted = seekWhileRunThenDropped(wants)
    wants.now = false
    expect(unwanted.video.arrive()).equals(true)
    expect(unwanted.video.paused).equals(true)
    expect(unwanted.video.muted).equals(false)
  })

  it('leaves a single player as on develop: its reload plays at once, and nothing is landed (#359)', function () {
    const video = new SafariVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      { wantsToPlay: () => true, isLive: () => true },
      clock
    )
    video.metadataArrives()
    expect(mayPlay(video)).equals(true)
    video.currentTime = 30
    expect(landHeldSeek(video)).equals(false)
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.log).deep.equals(['write 30', 'load', 'play r0'])
  })
})

describe('the browser’s own player, when it stumbles', function () {
  const url = 'https://example.com/media/vid_example/master.m3u8'

  function fail(video: FakeVideo, code = 2): void {
    video.error = { code }
    video.emit('error')
  }

  it('loads again after a second, back at the same moment, playing', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    let gaveUp = 0
    attachNativeHls(video, url, () => (gaveUp += 1), undefined, clock)
    video.emit('play')
    video.paused = false
    video.currentTime = 754.5
    fail(video)
    // The element resets itself after an error, and is paused.
    video.paused = true
    video.emit('pause')
    video.currentTime = 0
    clock.advance(999)
    expect(video.loads).equals(0)
    clock.advance(1)
    expect(video.loads).equals(1)
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(754.5)
    video.emit('canplay')
    expect(video.plays).equals(1)
    expect(gaveUp).equals(0)
  })

  it('leaves a pause the viewer asked for alone', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(video, url, undefined, undefined, clock)
    video.emit('pause')
    fail(video)
    clock.advance(1000)
    video.emit('canplay')
    expect(video.plays).equals(0)
  })

  it('asks the caller what the viewer wants when it is told to', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    let wants = false
    attachNativeHls(video, url, undefined, { wantsToPlay: () => wants }, clock)
    fail(video)
    clock.advance(1000)
    video.emit('canplay')
    expect(video.plays).equals(0)
    wants = true
    fail(video)
    clock.advance(2000)
    video.emit('canplay')
    expect(video.plays).equals(1)
  })

  it('loads a live game again once Safari has stopped reading its playlist, and plays on from there', async function () {
    const video = new FakeVideo()
    const clock = manualClock()
    // Safari stopped at 388 s; the server's playlist carries on growing.
    let count = 100
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => {
      count += 3
      const segments = Array.from(
        { length: count },
        (_, i) => `#EXTINF:4.000000,\nseg${String(i)}.m4s`
      )
      return new Response(`#EXTM3U\n${segments.join('\n')}\n`)
    }
    try {
      video.paused = false
      video.currentTime = 388
      video.seekable = { length: 1, start: () => 0, end: () => 388 }
      const detach = attachNativeHls(
        video,
        url,
        undefined,
        { wantsToPlay: () => true, isLive: () => true },
        clock
      )
      for (let i = 0; i < 8; i++) {
        clock.advance(5000)
        for (let j = 0; j < 10; j++) await Promise.resolve()
      }
      expect(video.loads, 'loaded again').equals(1)
      // Played with the load, since an iPhone loads nothing until it is.
      expect(video.plays, 'and played').equals(1)
      // A reloaded element starts at the newest footage; it is put back.
      video.currentTime = 428
      video.emit('loadedmetadata')
      expect(video.currentTime).equals(388)
      video.emit('canplay')
      expect(video.plays, 'and played').equals(1)
      detach()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('plays an iPhone again after it loads a live game afresh, since it shows nothing until played', async function () {
    const video = new IphoneVideo()
    const clock = manualClock()
    // Safari stopped at 388 s after a long cut; the server's playlist has
    // come back and carries on growing.
    let count = 100
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => {
      count += 3
      const segments = Array.from(
        { length: count },
        (_, i) => `#EXTINF:4.000000,\nseg${String(i)}.m4s`
      )
      return new Response(`#EXTM3U\n${segments.join('\n')}\n`)
    }
    try {
      video.paused = false
      video.readyState = 4
      video.currentTime = 388
      video.reloadedAt = 450
      video.seekable = { length: 1, start: () => 0, end: () => 388 }
      const detach = attachNativeHls(
        video,
        url,
        undefined,
        { wantsToPlay: () => true, isLive: () => true },
        clock
      )
      for (let i = 0; i < 8; i++) {
        clock.advance(5000)
        for (let j = 0; j < 10; j++) await Promise.resolve()
      }
      expect(video.loads, 'loaded again').equals(1)
      expect(video.plays, 'played, so it loads at all').equals(1)
      expect(video.paused, 'and is playing').equals(false)
      expect(video.currentTime, 'back where it was').equals(388)
      detach()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  /**
   * An iPhone that stood still at 388 s through a 64 s publisher cut, while
   * the server's playlist carried on after it, reloaded by the watch and put
   * back at 388 s. `progresses` says whether that position then plays.
   */
  async function reloadAfterCut(progresses: boolean): Promise<{
    video: IphoneVideo
    clock: ReturnType<typeof manualClock>
    said: boolean[]
    detach: () => void
    restore: () => void
  }> {
    const video = new IphoneVideo()
    const clock = manualClock()
    const said: boolean[] = []
    let count = 100
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => {
      count += 3
      const segments = Array.from(
        { length: count },
        (_, i) => `#EXTINF:4.000000,\nseg${String(i)}.m4s`
      )
      return new Response(`#EXTM3U\n${segments.join('\n')}\n`)
    }
    video.paused = false
    video.readyState = 4
    video.currentTime = 388
    video.reloadedAt = 522
    video.seekable = { length: 1, start: () => 0, end: () => 388 }
    const detach = attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => true,
        isLive: () => true,
        onRecovery: now => said.push(now)
      },
      clock
    )
    for (let i = 0; i < 12 && video.loads === 0; i++) {
      clock.advance(5000)
      for (let j = 0; j < 10; j++) await Promise.resolve()
    }
    expect(video.loads, 'loaded again').equals(1)
    expect(video.currentTime, 'put back where it stood').equals(388)
    // After the reload the playlist reaches 567 s, the cut a hole in it.
    video.seekable = { length: 1, start: () => 0, end: () => 567 }
    // The element pauses itself in the hole, as the iPhone's did.
    if (!progresses) {
      video.paused = true
      video.emit('pause')
    }
    for (let s = 1; s <= 9; s++) {
      if (progresses) video.currentTime = 388 + s
      clock.advance(1000)
    }
    return {
      video,
      clock,
      said,
      detach,
      restore: () => {
        globalThis.fetch = realFetch
      }
    }
  }

  it('rejoins the live point, playing, when the position put back after a cut never plays', async function () {
    const run = await reloadAfterCut(false)
    try {
      expect(run.video.currentTime, 'still waiting in the hole').equals(388)
      const plays = run.video.plays
      run.clock.advance(1000)
      expect(run.video.currentTime, 'the live point').equals(567 - 45)
      expect(run.video.plays, 'played again').equals(plays + 1)
      expect(run.video.paused).equals(false)
      expect(run.said, 'and the recovery is over').deep.equals([true, false])
      // It is not moved again.
      run.video.currentTime = 530
      run.clock.advance(20_000)
      expect(run.video.currentTime).equals(530)
      run.detach()
    } finally {
      run.restore()
    }
  })

  it('stays where the viewer was when the position put back after a reload plays on', async function () {
    const run = await reloadAfterCut(true)
    try {
      run.clock.advance(1000)
      run.clock.advance(20_000)
      expect(run.video.currentTime, 'where the viewer was').equals(397)
      expect(run.video.paused).equals(false)
      expect(run.said, 'and the recovery is over').deep.equals([true, false])
      run.detach()
    } finally {
      run.restore()
    }
  })

  it('puts a restored position that played on back where it got to, after a second error', async function () {
    const run = await reloadAfterCut(true)
    try {
      // Inside the restore's check, it has played on to 397 s: then an error.
      run.video.error = { code: 2 }
      run.video.emit('error')
      run.video.error = null
      run.clock.advance(1000)
      run.video.emit('loadedmetadata')
      expect(
        run.video.currentTime,
        'where it got to, not the first restore'
      ).equals(397)
      run.detach()
    } finally {
      run.restore()
    }
  })

  it('plays an iPhone again after an error’s reload, though the reset said pause', function () {
    const video = new IphoneVideo()
    video.pausesOnLoad = true
    const clock = manualClock()
    attachNativeHls(video, url, undefined, undefined, clock)
    video.src = url
    video.paused = false
    video.readyState = 4
    video.emit('play')
    video.currentTime = 120
    fail(video)
    clock.advance(1000)
    expect(video.loads).equals(1)
    expect(video.plays).equals(1)
    expect(video.paused).equals(false)
    expect(video.currentTime).equals(120)
  })

  it('leaves an iPhone paused after a reload when the viewer had paused it', function () {
    const video = new IphoneVideo()
    const clock = manualClock()
    attachNativeHls(video, url, undefined, { wantsToPlay: () => false }, clock)
    fail(video)
    clock.advance(1000)
    expect(video.loads).equals(1)
    expect(video.plays).equals(0)
  })

  it('tells its owner a reload is under way, so a pause it causes is not read as the viewer’s', function () {
    const video = new IphoneVideo()
    video.pausesOnLoad = true
    const clock = manualClock()
    const said: boolean[] = []
    // The owner's own pause listener, as the game page has: it runs first.
    let viewerWants = true
    let recovering = false
    video.addEventListener('pause', () => {
      if (!recovering) viewerWants = false
    })
    const detach = attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => viewerWants,
        onRecovery: now => {
          recovering = now
          said.push(now)
        }
      },
      clock
    )
    video.src = url
    video.paused = false
    video.readyState = 4
    fail(video)
    clock.advance(1000)
    expect(viewerWants).equals(true)
    expect(video.plays).equals(1)
    expect(said).deep.equals([true, false])
    // A later pause is the viewer's again.
    video.paused = true
    video.emit('pause')
    expect(viewerWants).equals(false)
    detach()
  })

  it('ignores a load stopped on purpose, and a second error while waiting', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(video, url, undefined, undefined, clock)
    fail(video, 1)
    video.error = null
    video.emit('error')
    clock.advance(60_000)
    expect(video.loads).equals(0)
    fail(video)
    fail(video)
    clock.advance(1000)
    expect(video.loads).equals(1)
  })

  it('waits longer each time, and asks for a new address after three reloads', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    let gaveUp = 0
    attachNativeHls(video, url, () => (gaveUp += 1), undefined, clock)
    fail(video)
    clock.advance(1000)
    expect(video.loads).equals(1)
    fail(video)
    clock.advance(1999)
    expect(video.loads).equals(1)
    clock.advance(1)
    expect(video.loads).equals(2)
    fail(video)
    clock.advance(4000)
    expect(video.loads).equals(3)
    fail(video)
    expect(gaveUp).equals(1)
    fail(video)
    clock.advance(60_000)
    expect(gaveUp).equals(1)
    expect(video.loads).equals(3)
  })

  it('starts the ladder again once pictures come back', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    let gaveUp = 0
    attachNativeHls(video, url, () => (gaveUp += 1), undefined, clock)
    for (let round = 0; round < 5; round++) {
      fail(video)
      clock.advance(1000)
      video.emit('canplay')
    }
    expect(video.loads).equals(5)
    expect(gaveUp).equals(0)
  })

  it('gives up on the clock when five minutes pass without pictures', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    let gaveUp = 0
    attachNativeHls(video, url, () => (gaveUp += 1), undefined, clock)
    fail(video)
    clock.advance(5 * 60_000 + 1)
    expect(gaveUp).equals(1)
    expect(video.loads).equals(0)
  })

  it('gives up at once on an error after five minutes of trouble', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    let gaveUp = 0
    attachNativeHls(video, url, () => (gaveUp += 1), undefined, clock)
    fail(video)
    clock.advance(1000)
    clock.advance(5 * 60_000)
    fail(video)
    expect(gaveUp).equals(1)
  })

  it('stops waiting and lets go of the element on teardown', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    const detach = attachNativeHls(video, url, undefined, undefined, clock)
    expect(video.src).equals(url)
    fail(video)
    detach()
    clock.advance(60_000)
    expect(video.loads).equals(1)
    expect(video.src).equals('')
    expect(video.attached()).equals(0)
  })

  it('runs on the real clock when none is given', function (done) {
    const video = new FakeVideo()
    const detach = attachNativeHls(video, url)
    fail(video)
    detach()
    setTimeout(() => {
      expect(video.loads).equals(1)
      done()
    }, 1100)
  })
})

describe('a seek Safari’s own player never finishes (#326)', function () {
  const url = 'https://example.com/media/vid_example/index.m3u8'

  /**
   * Back from full screen, sent to 667.8 s, 0.2 s before the end of the one
   * segment it held (664.0–668.0): Safari began the seek and stood there.
   */
  function stuck(intent?: PlayIntent): {
    video: FakeVideo
    clock: ReturnType<typeof manualClock>
    detach: () => void
    seek: (to: number) => void
  } {
    const video = new FakeVideo()
    const clock = manualClock()
    const detach = attachNativeHls(
      video,
      url,
      undefined,
      intent ?? { wantsToPlay: () => true, isLive: () => true },
      clock
    )
    video.readyState = 1
    video.buffered = {
      length: 1,
      start: () => 664,
      end: () => 668
    }
    const seek = (to: number): void => {
      video.currentTime = to
      video.seeking = true
      video.emit('seeking')
    }
    seek(667.8)
    return { video, clock, detach, seek }
  }

  it('sends a seek still unfinished after 5 s to the start of the segment it holds, once', function () {
    const { video, clock } = stuck()
    clock.advance(SEEK_STUCK_MS - 1)
    expect(video.currentTime, 'not yet').equals(667.8)
    clock.advance(1)
    expect(video.currentTime).equals(664)
    expect(video.loads).equals(0)
  })

  it('leaves a seek that finishes in time alone', function () {
    const { video, clock } = stuck()
    clock.advance(2000)
    video.seeking = false
    video.emit('seeked')
    clock.advance(10_000)
    expect(video.currentTime).equals(667.8)
    expect(video.loads).equals(0)
  })

  it('reloads when the retried seek stands unfinished too, or no buffered range holds the target', function () {
    const twice = stuck()
    twice.clock.advance(SEEK_STUCK_MS)
    // The retry's own seek, from the segment's start, stands as well.
    twice.video.emit('seeking')
    twice.clock.advance(SEEK_STUCK_MS)
    expect(twice.video.loads).equals(1)

    const nowhere = stuck()
    nowhere.video.buffered = { length: 0, start: () => 0, end: () => 0 }
    nowhere.clock.advance(SEEK_STUCK_MS)
    expect(nowhere.video.loads).equals(1)
  })

  it('counts each new seek afresh, and stops watching once emptied or detached', function () {
    const { video, clock, seek } = stuck()
    clock.advance(SEEK_STUCK_MS)
    video.emit('seeking')
    // The viewer seeks again before the retry is judged: a new seek, a new retry.
    seek(667.5)
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(664)
    expect(video.loads).equals(0)

    const emptied = stuck()
    emptied.video.emit('emptied')
    emptied.clock.advance(SEEK_STUCK_MS * 3)
    expect(emptied.video.currentTime).equals(667.8)

    const gone = stuck()
    gone.detach()
    gone.clock.advance(SEEK_STUCK_MS * 3)
    expect(gone.video.currentTime).equals(667.8)
    expect(gone.video.loads).equals(1)
  })

  it('leaves a seek alone while its footage is still arriving, however slowly', function () {
    const { video, clock } = stuck()
    for (let i = 0; i < 5; i++) {
      clock.advance(2000)
      video.emit('progress')
    }
    expect(video.currentTime, 'still loading after 10 s').equals(667.8)
    expect(video.loads).equals(0)
    // Then nothing more arrives: stuck after all.
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(664)
  })

  it('retries a held grid tile’s seek at SEEK_STUCK_MS when its progress brings nothing past the seek’s place', function () {
    // The iOS 27 arrival seek (run-20261221-010056-61581): readyState 1,
    // eleven `progress` events in 4.9 s, the footage at its place unchanged.
    const { video, clock } = stuck({
      wantsToPlay: () => false,
      isLive: () => true,
      buffer: { aheadSec: 30 }
    })
    for (let i = 0; i < 6; i++) {
      clock.advance(450)
      video.emit('progress')
    }
    expect(video.currentTime, 'not yet').equals(667.8)
    clock.advance(SEEK_STUCK_MS - 6 * 450)
    expect(
      video.currentTime,
      'retried at 3 s, not 3 s after the last progress'
    ).equals(664)
    expect(video.loads).equals(0)
  })

  it('leaves a held grid tile’s seek alone while footage past its place still arrives', function () {
    const { video, clock } = stuck({
      wantsToPlay: () => false,
      isLive: () => true,
      buffer: { aheadSec: 30 }
    })
    let end = 668
    video.buffered = { length: 1, start: () => 664, end: () => end }
    for (let i = 0; i < 4; i++) {
      clock.advance(2000)
      end += 0.5
      video.emit('progress')
    }
    expect(video.currentTime, 'still loading after 8 s').equals(667.8)
    // More `progress`, but the footage stops growing: stuck after all.
    clock.advance(2000)
    video.emit('progress')
    clock.advance(SEEK_STUCK_MS - 2000)
    expect(video.currentTime).equals(664)
  })

  it('acts at SEEK_STUCK_MS on a held grid tile whose target no range holds, and counts afresh once one comes to hold it', function () {
    const grid = {
      wantsToPlay: () => false,
      isLive: () => true,
      buffer: { aheadSec: 30 }
    }
    // A far scrub on a slow link: nothing held at the target, `progress`
    // every second bringing nothing there.
    const unheld = stuck(grid)
    unheld.video.buffered = { length: 1, start: () => 0, end: () => 4 }
    unheld.seek(667.8)
    for (let i = 0; i < 2; i++) {
      unheld.clock.advance(1000)
      unheld.video.emit('progress')
    }
    expect(unheld.video.loads, 'not yet').equals(0)
    unheld.clock.advance(SEEK_STUCK_MS - 2000)
    expect(unheld.video.loads, 'reloaded at 3 s').equals(1)

    // The target's segment arrives: the count starts again.
    const arrives = stuck(grid)
    arrives.video.buffered = { length: 1, start: () => 0, end: () => 4 }
    arrives.seek(667.8)
    arrives.clock.advance(2000)
    arrives.video.buffered = { length: 1, start: () => 664, end: () => 668 }
    arrives.video.emit('progress')
    arrives.clock.advance(SEEK_STUCK_MS - 1)
    expect(arrives.video.currentTime, 'counted afresh').equals(667.8)
    expect(arrives.video.loads).equals(0)
    arrives.clock.advance(1)
    expect(arrives.video.currentTime).equals(664)
  })

  it('counts any progress on a grid tile whose element says nothing of what it holds', function () {
    const { video, clock } = stuck({
      wantsToPlay: () => false,
      isLive: () => true,
      buffer: { aheadSec: 30 }
    })
    ;(video as { buffered?: FakeVideo['buffered'] }).buffered = undefined
    clock.advance(2000)
    video.emit('progress')
    clock.advance(2000)
    expect(video.currentTime, 'counted afresh').equals(667.8)
    expect(video.loads).equals(0)
  })

  it('reloads at most once a seek: the reload’s own seek back is never reloaded again', function () {
    const { video, clock } = stuck()
    // Nothing held at the target: straight to a reload.
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    // The reload loads it afresh and goes back to the target, slowly.
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(667.8)
    video.seeking = true
    video.emit('seeking')
    for (let i = 0; i < 20; i++) clock.advance(SEEK_STUCK_MS)
    expect(video.loads, 'one reload, not one every 3 s').equals(1)
  })

  it('keeps a live viewer’s rewind after the watch reloads, and if the way back wedges too, moves it to live once instead of reloading again', function () {
    let recovering = false
    const { video, clock } = stuck({
      wantsToPlay: () => true,
      isLive: () => true,
      onRecovery: now => {
        recovering = now
      }
    })
    video.seekable = { length: 1, start: () => 0, end: () => 1200 }
    // Nothing held at the target: one reload.
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    video.emit('emptied')
    video.emit('loadedmetadata')
    expect(video.currentTime, 'back to the rewind').equals(667.8)
    // Safari says canplay before the queued seeking of the way back, so the
    // recovery has ended by the time that seeking is heard.
    video.readyState = 4
    video.emit('canplay')
    video.seeking = true
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS - 1)
    expect(
      video.currentTime,
      'the rewind is kept while it may still load'
    ).equals(667.8)
    // The way back wedged too: the last step, once.
    clock.advance(1)
    expect(video.currentTime).equals(1200 - LIVE_DELAY_SEC)
    expect(recovering, 'the viewer’s pauses count again').equals(false)
    video.emit('seeking')
    for (let i = 0; i < 40; i++) clock.advance(SEEK_STUCK_MS)
    expect(video.loads, 'still one reload after two minutes').equals(1)
  })

  it('ends the recovery of a recording whose way back wedges too, and leaves it where it is', function () {
    let recovering = false
    const { video, clock } = stuck({
      wantsToPlay: () => true,
      onRecovery: now => {
        recovering = now
      }
    })
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    clock.advance(SEEK_STUCK_MS)
    expect(recovering).equals(true)
    video.emit('emptied')
    video.emit('loadedmetadata')
    video.seeking = true
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(recovering).equals(false)
    expect(video.currentTime).equals(667.8)
    expect(video.loads).equals(1)
  })

  it('leaves a stuck seek to an error’s reload already scheduled, and to a player that gave up', function () {
    const { video, clock } = stuck()
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    // An error first: its reload is scheduled a second on.
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(SEEK_STUCK_MS - 1)
    expect(video.loads, 'the error’s own reload').equals(1)
  })

  it('starts each seek afresh once the last one finished, and forgets a retry’s seek a reload dropped', function () {
    const { video, clock, seek } = stuck()
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    video.emit('emptied')
    video.emit('loadedmetadata')
    video.emit('seeking')
    video.seeking = false
    video.emit('seeked')
    // Later, a seek of the viewer's wedges: it may reload in its turn.
    seek(300)
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(2)

    const dropped = stuck()
    dropped.clock.advance(SEEK_STUCK_MS)
    expect(dropped.video.currentTime, 'the retry').equals(664)
    // A reload drops the retry before its seeking is heard; the viewer seeks.
    dropped.video.emit('emptied')
    dropped.seek(667.8)
    dropped.clock.advance(SEEK_STUCK_MS)
    expect(
      dropped.video.currentTime,
      'a retry of its own, not taken for the old one'
    ).equals(664)
    expect(dropped.video.loads).equals(0)
  })

  it('reloads after a seek that went back to 0 without taking the next reload for the watch’s', function () {
    const { video, clock, seek } = stuck()
    video.buffered = { length: 1, start: () => 0, end: () => 4 }
    seek(0)
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    // Nothing to go back to: the flag is cleared all the same.
    video.emit('loadedmetadata')
    video.readyState = 4
    video.emit('canplay')
    // A cut later: an error's reload, which arms the restore check.
    video.currentTime = 500
    video.seekable = { length: 1, start: () => 0, end: () => 900 }
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.loads).equals(2)
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(500)
    clock.advance(RESTORE_PROGRESS_MS)
    expect(video.currentTime, 'the restore check moves it to live').equals(
      900 - LIVE_DELAY_SEC
    )
  })

  it('counts a viewer’s seek after a reload afresh, the reload’s pending seek being gone', function () {
    const { video, clock, seek } = stuck()
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(1)
    // Emptied before the way back's seeking was heard; the viewer seeks.
    video.emit('emptied')
    seek(300)
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads, 'the viewer’s own stuck seek may reload').equals(2)
  })

  it('retries a stuck seek no more than a segment back, however long the range it is in', function () {
    const { video, clock, seek } = stuck()
    // Played from the start: one range of everything held.
    video.buffered = { length: 1, start: () => 0, end: () => 90 }
    seek(80)
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(80 - RETRY_BACK_SEC)
  })

  it('takes its last step once: the jump to live, wedged as well, is not jumped again', function () {
    const { video, clock } = stuck()
    let end = 1200
    video.seekable = { length: 1, start: () => 0, end: () => end }
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    clock.advance(SEEK_STUCK_MS)
    video.emit('emptied')
    video.emit('loadedmetadata')
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(1200 - LIVE_DELAY_SEC)
    // Safari says seeking for the jump, and it stands too while live grows.
    video.emit('seeking')
    end = 1300
    for (let i = 0; i < 10; i++) clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime, 'one jump, left to finish').equals(
      1200 - LIVE_DELAY_SEC
    )
    expect(video.loads).equals(1)
  })

  it('takes a seeking heard once for two seeks as the later one’s: a viewer’s seek over the last step is watched again', function () {
    const { video, clock } = stuck()
    video.seekable = { length: 1, start: () => 0, end: () => 1200 }
    video.buffered = { length: 0, start: () => 0, end: () => 0 }
    clock.advance(SEEK_STUCK_MS)
    video.emit('emptied')
    video.emit('loadedmetadata')
    video.emit('seeking')
    // The way back wedged: the last step jumps to live...
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(1200 - LIVE_DELAY_SEC)
    // ...and, in the same moment, the viewer seeks: one seeking, at theirs.
    video.currentTime = 500
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads, 'the viewer’s wedged seek is the watch’s again').equals(
      2
    )
  })

  it('keeps the restore check for a recovery’s own way back that wedged: a black hole still goes to live', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      { wantsToPlay: () => true, isLive: () => true },
      clock
    )
    // An error reload of a live player stood in a publisher's hole at 388 s.
    video.currentTime = 388
    video.seekable = { length: 1, start: () => 0, end: () => 900 }
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.loads).equals(1)
    video.emit('loadedmetadata')
    // Its way back to 388 wedges: the watch reloads.
    video.seeking = true
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(2)
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(388)
    // This time it lands, but stands black in the hole.
    video.emit('seeking')
    video.seeking = false
    video.emit('seeked')
    clock.advance(RESTORE_PROGRESS_MS)
    expect(video.currentTime, 'the restore check moves it to live').equals(
      900 - LIVE_DELAY_SEC
    )
  })

  it('goes back to a rewind made during a restore check, not to where the restore put it', function () {
    const video = new FakeVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      { wantsToPlay: () => true, isLive: () => true },
      clock
    )
    // An error reload restores a live player to 600 s; its check is armed.
    video.currentTime = 600
    video.seekable = { length: 1, start: () => 0, end: () => 900 }
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    video.emit('loadedmetadata')
    video.emit('seeking')
    video.seeking = false
    video.emit('seeked')
    // Inside the check's window, the viewer rewinds to 300 s; it wedges.
    video.currentTime = 300
    video.seeking = true
    video.emit('seeking')
    clock.advance(SEEK_STUCK_MS)
    expect(video.loads).equals(2)
    video.emit('loadedmetadata')
    expect(video.currentTime).equals(300)
  })

  it('lands a held iPhone tile the watch reloads while a slow segment downloads, never leaving it unplayed (5.greptile.1)', function () {
    const video = new IphoneVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    // Its metadata unplayed, then its first frame: the first load's landing
    // played it, muted, and paused it there.
    video.loadUnplayed()
    clock.advance(0)
    video.readyState = 4
    video.emit('canplay')
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    // A scrub far ahead on a slow link: the segment there takes 5 s, its
    // `progress` arriving before anything is buffered at the target.
    video.reloadedAt = 0
    video.buffered = { length: 1, start: () => 0, end: () => 4 }
    video.readyState = 1
    video.currentTime = 667.8
    video.seeking = true
    video.emit('seeking')
    expect(isLanding(video)).equals(true)
    const plays = video.plays
    for (let i = 0; i < 3; i++) {
      clock.advance(1000)
      video.emit('progress')
    }
    // The watch reloaded it at 3 s: nothing played before its metadata,
    // however late it comes; then the way back seeks to the scrub's target
    // and the landing plays after it.
    expect(video.loads).equals(1)
    expect(video.plays).equals(plays)
    expect(isLanding(video)).equals(false)
    clock.advance(METADATA_WAIT_MS)
    expect(video.plays, 'never played to load it').equals(plays)
    video.loadUnplayed()
    expect(video.plays).equals(plays)
    clock.advance(0)
    expect(video.plays).equals(plays + 1)
    expect(video.paused, 'played, not left unplayed').equals(false)
    expect(video.muted).equals(true)
    expect(isLanding(video)).equals(true)
    expect(video.currentTime).equals(667.8)
    // The segment arrives and the way back finishes: landed, paused there.
    video.emit('seeking')
    video.buffered = { length: 1, start: () => 664, end: () => 672 }
    video.emit('progress')
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
    expect(video.currentTime).equals(667.8)
  })

  it('keeps a held iPhone tile’s reload landing when the load rejects the landing’s pending play (6.harness-review.1)', async function () {
    const video = new IphoneVideo()
    const clock = manualClock()
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    video.loadUnplayed()
    clock.advance(0)
    video.readyState = 4
    video.emit('canplay')
    expect(isLanding(video)).equals(false)
    // Each landing's end, and whether the tile was paused then: one that
    // ends playing is taken for a running tile (`video_resumed`).
    const ends: boolean[] = []
    const stop = onLandingEnd(video, () => ends.push(video.paused))
    // A slow scrub: the landing's play stays pending at readyState 1.
    video.holdsPlays = true
    video.reloadedAt = 0
    video.buffered = { length: 1, start: () => 0, end: () => 4 }
    video.readyState = 1
    video.currentTime = 667.8
    video.seeking = true
    video.emit('seeking')
    expect(video.pending).length(1)
    for (let i = 0; i < 3; i++) {
      clock.advance(1000)
      video.emit('progress')
    }
    // The watch reloaded it: the reset ended the landing, paused; the load
    // rejected its pending play, whose catch ends nothing more.
    expect(video.loads).equals(1)
    expect(video.pending).length(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ends, 'the stale rejection ends no other landing').deep.equals([
      true
    ])
    expect(isLanding(video)).equals(false)
    // Its metadata, unplayed; the way back's seek, then the landing's play.
    clock.advance(METADATA_WAIT_MS)
    video.loadUnplayed()
    clock.advance(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ends).deep.equals([true])
    expect(isLanding(video)).equals(true)
    expect(video.paused).equals(false)
    expect(video.muted).equals(true)
    expect(video.currentTime).equals(667.8)
    // The way back lands: paused there, its one landing ended paused.
    video.emit('seeking')
    video.buffered = { length: 1, start: () => 664, end: () => 672 }
    video.emit('progress')
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(true)
    expect(video.muted).equals(false)
    // Each landing ended paused: no video_resumed/video_paused pair.
    expect(ends).deep.equals([true, true])
    stop()
  })

  it('lands a held iPhone tile the grid wants by the reload that rejects the landing’s pending play only after its metadata and the way back’s seek (7.harness-review.1, 9.greptile.1)', async function () {
    const video = new IphoneVideo()
    const clock = manualClock()
    let wants = false
    let soundHeld = 0
    attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => wants,
        isLive: () => true,
        buffer: { aheadSec: 30 },
        // The owner wants it heard; it has not played with sound yet.
        muted: () => false,
        onSoundHeld: () => (soundHeld += 1)
      },
      clock
    )
    const ends: boolean[] = []
    const stop = onLandingEnd(video, () => ends.push(video.paused))
    // A slow scrub on a held tile: the landing's play stays pending.
    video.holdsPlays = true
    video.reloadedAt = 0
    video.buffered = { length: 1, start: () => 0, end: () => 4 }
    video.readyState = 1
    video.currentTime = 667.8
    video.seeking = true
    video.emit('seeking')
    expect(isLanding(video)).equals(true)
    expect(video.pending).length(1)
    // The grid starts to want the tile while it lands.
    wants = true
    for (let i = 0; i < 3; i++) {
      clock.advance(1000)
      video.emit('progress')
    }
    // The watch reloaded it, wanted: the load rejected the landing's pending
    // play and ended that landing, paused; nothing is played before the
    // reload's metadata.
    expect(video.loads).equals(1)
    expect(video.pending).length(0)
    const plays = video.plays
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ends, 'the reset ends that landing').deep.equals([true])
    expect(isLanding(video)).equals(false)
    expect(video.plays, 'nothing played before its metadata').equals(plays)
    // Its metadata, late and unplayed: the way back seeks, and the landing
    // plays after that seek.
    clock.advance(METADATA_WAIT_MS)
    expect(video.plays, 'never played to load it').equals(plays)
    video.loadUnplayed()
    clock.advance(0)
    expect(video.currentTime).equals(667.8)
    expect(isLanding(video)).equals(true)
    expect(video.paused).equals(false)
    expect(video.muted, 'never unmuted before it is heard').equals(true)
    expect(soundHeld).equals(0)
    // The way back lands: left playing for the grid, silent, its sound held.
    video.emit('seeking')
    video.buffered = { length: 1, start: () => 664, end: () => 672 }
    video.emit('progress')
    video.seeking = false
    video.readyState = 4
    video.emit('seeked')
    expect(isLanding(video)).equals(false)
    expect(video.paused).equals(false)
    expect(video.muted).equals(true)
    expect(soundHeld).equals(1)
    expect(ends).deep.equals([true, false])
    stop()
  })

  it('watches a grid tile’s seeks the same way', function () {
    const { video, clock } = stuck({
      wantsToPlay: () => false,
      buffer: { aheadSec: 30 }
    })
    clock.advance(SEEK_STUCK_MS)
    expect(video.currentTime).equals(664)
  })
})

describe('Safari’s own live player, run out of footage during a long cut', function () {
  const url = 'https://example.com/media/vid_example/index.m3u8'
  const OPEN = '#EXTM3U\n#EXTINF:4.000000,\nseg1.m4s\n'
  const CLOSED = `${OPEN}#EXT-X-ENDLIST\n`
  const realFetch = globalThis.fetch
  /** What the stubbed server answers for the playlist, and how often it was read. */
  let playlist = OPEN
  let reads = 0
  beforeEach(function () {
    playlist = OPEN
    reads = 0
    globalThis.fetch = async () => {
      reads += 1
      return new Response(playlist)
    }
  })
  afterEach(function () {
    globalThis.fetch = realFetch
  })

  /** Lets the stubbed fetches and the rejoin's promises settle. */
  const settle = async (): Promise<void> => {
    // A Response's body is read on a later turn of the event loop.
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  /**
   * A live SynthA at 93.5 s when its camera went away for 64 s: Safari played
   * to the end of what it had, paused and said `ended`, and the playlist then
   * carried on growing under it while it stood there (#327).
   *
   * `followsPauses` is the game page's own wish, which a pause clears and a
   * play sets, heard before the player's; otherwise `wants` answers.
   */
  function ranOut(
    options: {
      wants?: () => boolean
      followsPauses?: boolean
      intent?: Partial<PlayIntent>
    } = {}
  ): {
    video: FakeVideo
    clock: ReturnType<typeof manualClock>
    grow: (endSec: number) => void
    detach: () => void
    viewer: { wants: boolean }
  } {
    const video = new FakeVideo()
    const clock = manualClock()
    const viewer = { wants: true }
    if (options.followsPauses === true) {
      video.addEventListener('pause', () => {
        viewer.wants = false
      })
      video.addEventListener('play', () => {
        viewer.wants = true
      })
    }
    const wants =
      options.wants ??
      (options.followsPauses === true ? () => viewer.wants : () => true)
    const detach = attachNativeHls(
      video,
      url,
      undefined,
      { wantsToPlay: wants, isLive: () => true, ...options.intent },
      clock
    )
    video.paused = false
    video.readyState = 4
    video.emit('play')
    video.currentTime = 93.5
    video.seekable = { length: 1, start: () => 0, end: () => 81.4 }
    video.paused = true
    video.ended = true
    video.emit('pause')
    video.emit('ended')
    return {
      video,
      clock,
      viewer,
      detach,
      grow: endSec => {
        video.ended = false
        video.seekable = { length: 1, start: () => 0, end: () => endSec }
      }
    }
  }

  it('plays on from where it stopped once there is footage after it', function () {
    const { video, clock, grow } = ranOut()
    clock.advance(4000)
    expect(video.plays, 'nothing to play yet').equals(0)
    grow(125.4)
    clock.advance(2000)
    expect(video.plays).equals(1)
    expect(video.paused).equals(false)
    expect(video.currentTime).equals(93.5)
    expect(video.loads, 'no reload').equals(0)
  })

  it('rejoins the live point when the game has moved further on than that', function () {
    const { video, clock, grow } = ranOut()
    grow(200)
    clock.advance(2000)
    expect(video.plays).equals(1)
    expect(video.currentTime).equals(200 - LIVE_DELAY_SEC)
  })

  it('plays again for the game page, whose wish the end’s own pause cleared', function () {
    const { video, clock, grow, viewer } = ranOut({ followsPauses: true })
    expect(viewer.wants, 'the page read the end as a pause').equals(false)
    grow(125.4)
    clock.advance(2000)
    expect(video.plays).equals(1)
    expect(video.paused).equals(false)
  })

  it('stays paused when it was wanted at the end and is not by the time there is footage', function () {
    let wanted = true
    const { video, clock, grow } = ranOut({ wants: () => wanted })
    wanted = false
    grow(125.4)
    clock.advance(2000)
    expect(video.plays).equals(0)
    expect(video.paused).equals(true)
  })

  it('leaves it where the viewer scrubbed during the wait, paused: their seek ends the run-out', function () {
    const { video, clock, grow } = ranOut({ followsPauses: true })
    video.currentTime = 50
    video.seeking = true
    video.emit('seeking')
    video.seeking = false
    video.emit('seeked')
    grow(200)
    clock.advance(4000)
    expect(video.currentTime).equals(50)
    expect(video.plays).equals(0)
  })

  it('stops looking after ten minutes, on a play, and once detached', function () {
    const late = ranOut()
    late.clock.advance(REJOIN_GIVE_UP_MS + 2000)
    late.grow(900)
    late.clock.advance(2000)
    expect(late.video.plays, 'given up').equals(0)

    const played = ranOut()
    played.video.emit('play')
    played.grow(125.4)
    played.clock.advance(4000)
    expect(played.video.plays, 'a play settled it').equals(0)

    const gone = ranOut()
    gone.detach()
    gone.grow(125.4)
    gone.clock.advance(4000)
    expect(gone.video.plays, 'detached').equals(0)
  })

  it('leaves an open playlist to the look: nothing reloads while the camera is away', async function () {
    const { video, clock, grow } = ranOut()
    for (let i = 0; i < 15; i++) {
      clock.advance(2000)
      await settle()
    }
    expect(reads, 'read every 10 s').greaterThan(1)
    expect(video.loads).equals(0)
    expect(video.plays).equals(0)
    grow(125.4)
    clock.advance(2000)
    expect(video.plays).equals(1)
    expect(video.loads).equals(0)
  })

  it('hands a closed playlist to the rejoin, which loads it afresh once it is open again', async function () {
    playlist = CLOSED
    const { video, clock, grow } = ranOut({ followsPauses: true })
    clock.advance(10_000)
    await settle()
    // The look's read, then liveRejoin's own at once: still closed.
    expect(reads).equals(2)
    expect(video.loads).equals(0)
    playlist = OPEN
    // liveRejoin looks again 5 s on, finds it open, and rejoins.
    clock.advance(5000)
    await settle()
    expect(video.loads).equals(1)
    expect(video.plays, 'played, so an iPhone loads it').equals(1)
    // Footage after the stop no longer moves it: the look was handed over.
    grow(300)
    const at = video.currentTime
    clock.advance(4000)
    expect(video.plays).equals(1)
    expect(video.currentTime).equals(at)
  })

  it('leaves it paused when the viewer played and paused it while the closed playlist was awaited', async function () {
    playlist = CLOSED
    const { video, clock } = ranOut({ followsPauses: true })
    clock.advance(10_000)
    await settle()
    // Before liveRejoin's look finds it open: a play and then a pause.
    video.paused = false
    video.emit('play')
    video.paused = true
    video.emit('pause')
    playlist = OPEN
    clock.advance(5000)
    await settle()
    expect(video.loads).equals(1)
    expect(video.plays).equals(0)
  })

  it('leaves a game that really ended alone: no footage a segment past the stop, and the closed playlist goes to the rejoin, which stops', async function () {
    playlist = CLOSED
    const { video, clock } = ranOut({
      intent: { isLive: () => false }
    })
    // The last seekable end a hair past where it stopped, as it can be.
    video.seekable = { length: 1, start: () => 0, end: () => 93.54 }
    for (let i = 0; i < 30; i++) {
      clock.advance(2000)
      await settle()
    }
    expect(video.plays).equals(0)
    expect(video.loads).equals(0)
  })

  it('leaves a grid tile, a recording and a player that has not run out alone', function () {
    const tile = ranOut({ intent: { buffer: { aheadSec: 30 } } })
    tile.grow(125.4)
    tile.clock.advance(4000)
    // Nothing: its load plays nothing before its metadata, and the
    // fallback none on a tile that can already play, at its end.
    expect(tile.video.plays, 'a grid tile').equals(0)

    const preview = ranOut({ intent: { preview: true } })
    preview.grow(125.4)
    preview.clock.advance(4000)
    expect(preview.video.plays, 'a card preview').equals(0)

    const recording = ranOut({ intent: { isLive: undefined } })
    recording.grow(125.4)
    recording.clock.advance(4000)
    expect(recording.video.plays, 'a recording').equals(0)
  })
})

describe('a live game whose playlist was closed under the player', function () {
  const url = 'https://example.com/media/vid_example/master.m3u8'
  type Stubbed = Record<string, unknown>
  type Listener = (event: string, data: unknown) => void
  interface Running {
    config: { startPosition: number }
    listeners: (event: string) => Listener[]
  }
  let saved: Stubbed = {}
  let loads: Array<{ hls: Running; source: string }> = []
  let fetched: string[] = []
  const realFetch = globalThis.fetch

  function stubbed(playlist: string): void {
    const proto = Hls.prototype as unknown as Stubbed
    saved = {
      isSupported: (Hls as unknown as Stubbed).isSupported,
      loadSource: proto.loadSource,
      attachMedia: proto.attachMedia
    }
    loads = []
    fetched = []
    Hls.isSupported = () => true
    proto.loadSource = function (this: Running, source: string) {
      loads.push({ hls: this, source })
    }
    proto.attachMedia = () => undefined
    globalThis.fetch = (async (input: string) => {
      fetched.push(input)
      return { text: async () => playlist }
    }) as unknown as typeof fetch
  }

  afterEach(function () {
    globalThis.fetch = realFetch
    if (saved.isSupported == null) return
    const proto = Hls.prototype as unknown as Stubbed
    Hls.isSupported = saved.isSupported as typeof Hls.isSupported
    proto.loadSource = saved.loadSource
    proto.attachMedia = saved.attachMedia
    saved = {}
  })

  /** Runs this file's own handler for an hls.js event, the last one added. */
  function emit(hls: Running, event: string, data: unknown = {}): void {
    hls.listeners(event).at(-1)?.(event, data)
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++)
      await new Promise(resolve => setImmediate(resolve))
  }

  function attach(
    video: FakeVideo,
    isLive?: () => boolean,
    wantsToPlay: () => boolean = () => true
  ): { detach: () => void; hls: Running } {
    let detach: () => void = () => undefined
    asBrowser('Google Inc.', () => {
      detach = attachHls(video as unknown as VideoHandle, url, undefined, {
        wantsToPlay,
        isLive
      })
    })
    return { detach, hls: loads[0].hls }
  }

  it('closes its playback session before it empties the player', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    const { detach, hls } = attach(video, () => true)
    const session = playbackOf(video)
    if (session == null) throw new Error('no playback session')
    const order: string[] = []
    session.detach = () => {
      order.push('session')
    }
    const running = hls as unknown as { destroy: () => void }
    const destroy = running.destroy.bind(running)
    running.destroy = () => {
      order.push('player')
      destroy()
    }
    detach()
    expect(order).deep.equals(['session', 'player'])
  })

  it('tells its playback session what hls.js reports', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    const proto = Hls.prototype as unknown as Stubbed
    const saved = {
      recoverMediaError: proto.recoverMediaError,
      startLoad: proto.startLoad,
      stopLoad: proto.stopLoad
    }
    proto.recoverMediaError = () => undefined
    proto.startLoad = () => undefined
    proto.stopLoad = () => undefined
    const realNow = Date.now
    try {
      const { detach, hls } = attach(video, () => true)
      const session = playbackOf(video)
      expect(session).not.equals(undefined)
      const said: unknown[][] = []
      if (session == null) return
      session.hlsError = (...args: unknown[]) => {
        said.push(['error', ...args])
      }
      session.recovery = (kind: string) => {
        said.push(['recovery', kind])
      }
      session.bandwidth = (bps: number) => {
        said.push(['bandwidth', bps])
      }
      session.bitrate = (bps: number) => {
        said.push(['bitrate', bps])
      }
      session.targetDuration = (sec: number) => {
        said.push(['target', sec])
      }
      Object.defineProperty(hls, 'levels', { value: [{ bitrate: 4_300_000 }] })
      Object.defineProperty(hls, 'bandwidthEstimate', { value: 8_000_000 })
      emit(hls, Hls.Events.ERROR, {
        type: 'networkError',
        details: 'fragLoadError',
        fatal: false
      })
      emit(hls, Hls.Events.ERROR, {
        type: 'mediaError',
        details: 'bufferStalledError',
        fatal: true
      })
      emit(hls, Hls.Events.ERROR, {
        type: 'networkError',
        details: 'levelLoadError',
        fatal: true
      })
      Date.now = () => realNow() + 10 * 60_000
      emit(hls, Hls.Events.ERROR, {
        type: 'networkError',
        details: 'levelLoadError',
        fatal: true
      })
      emit(hls, Hls.Events.FRAG_LOADED)
      emit(hls, Hls.Events.LEVEL_SWITCHED, { level: 0 })
      emit(hls, Hls.Events.LEVEL_SWITCHED, { level: 3 })
      emit(hls, Hls.Events.LEVEL_LOADED, {
        details: { live: true, targetduration: 6 }
      })
      expect(said).deep.equals([
        ['error', 'networkError', 'fragLoadError', false],
        ['error', 'mediaError', 'bufferStalledError', true],
        ['recovery', 'media_recover'],
        ['error', 'networkError', 'levelLoadError', true],
        ['recovery', 'network_retry'],
        ['error', 'networkError', 'levelLoadError', true],
        ['recovery', 'give_up'],
        ['bandwidth', 8_000_000],
        ['bitrate', 4_300_000],
        ['target', 6]
      ])
      detach()
      expect(playbackOf(video)).equals(undefined)
    } finally {
      Date.now = realNow
      proto.recoverMediaError = saved.recoverMediaError
      proto.startLoad = saved.startLoad
      proto.stopLoad = saved.stopLoad
    }
  })

  it('rejoins the live edge of a game it was following, playing again', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    let asked = 0
    const { detach, hls } = attach(video, () => {
      asked += 1
      return true
    })
    video.emit('play')
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: true } })
    // Closed: it plays out what it has, and the end of it is not the viewer
    // pausing.
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: false } })
    video.ended = true
    video.emit('pause')
    await settle()
    expect(asked).equals(1)
    expect(fetched).deep.equals([url])
    expect(loads.map(one => one.source)).deep.equals([url, url])
    expect(hls.config.startPosition).equals(-1)
    const plays = video.plays
    emit(hls, Hls.Events.FRAG_BUFFERED)
    expect(video.plays).equals(plays + 1)
    // Only the rejoin's first pictures play it; later ones are left alone.
    emit(hls, Hls.Events.FRAG_BUFFERED)
    expect(video.plays).equals(plays + 1)
    detach()
  })

  it('stays paused when the viewer paused the grid while the playlist was closed', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    // The grid's intent for this tile: the viewer's play and pause buttons.
    let gridPlays = true
    const { detach, hls } = attach(
      video,
      () => true,
      () => gridPlays
    )
    video.emit('play')
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: true } })
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: false } })
    // Played to the closed edge: the end's pause, then `ended`.
    video.ended = true
    video.paused = true
    video.emit('pause')
    video.emit('ended')
    // The viewer pauses the grid. The tile is paused already, so it hears no
    // pause of its own.
    gridPlays = false
    await settle()
    expect(loads).has.length(2)
    const plays = video.plays
    emit(hls, Hls.Events.FRAG_BUFFERED)
    expect(video.plays).equals(plays)
    detach()
  })

  it('plays again after a rejoin when the end’s pause is all that stopped the intent', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    // The single player's intent: false on any pause it did not cause.
    let viewerWants = true
    video.addEventListener('pause', () => {
      viewerWants = false
    })
    const { detach, hls } = attach(
      video,
      () => true,
      () => viewerWants
    )
    video.emit('play')
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: true } })
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: false } })
    video.ended = true
    video.paused = true
    video.emit('pause')
    video.emit('ended')
    await settle()
    const plays = video.plays
    emit(hls, Hls.Events.FRAG_BUFFERED)
    expect(video.plays).equals(plays + 1)
    detach()
  })

  it('stays where the viewer was watching, and paused if they paused it', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    const { detach, hls } = attach(video, () => true)
    video.emit('play')
    video.emit('pause')
    video.currentTime = 42
    // Opened while the playlist was already closed: never followed live.
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: false } })
    await settle()
    expect(loads).has.length(2)
    expect(hls.config.startPosition).equals(42)
    const plays = video.plays
    emit(hls, Hls.Events.FRAG_BUFFERED)
    expect(video.plays).equals(plays)
    detach()
  })

  it('stays on the earlier inning a viewer scrubbed back to while it followed', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    const { detach, hls } = attach(video, () => true)
    video.emit('play')
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: true } })
    // Back to the second inning, ten minutes behind the end.
    video.currentTime = 42
    emit(hls, Hls.Events.LEVEL_LOADED, {
      details: { live: false, edge: 642, targetduration: 4 }
    })
    await settle()
    expect(loads).has.length(2)
    expect(hls.config.startPosition).equals(42)
    detach()
  })

  it('rejoins the live edge from a playhead waiting at the end, not ended', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    const { detach, hls } = attach(video, () => true)
    video.emit('play')
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: true } })
    // Where hls.js holds a live player: three segments behind the end.
    video.currentTime = 630
    emit(hls, Hls.Events.LEVEL_LOADED, {
      details: { live: false, edge: 642, targetduration: 4 }
    })
    await settle()
    expect(loads).has.length(2)
    expect(hls.config.startPosition).equals(-1)
    detach()
  })

  it('counts a playhead as following within the live distance and a segment', function () {
    expect(atLiveEdge(626, 642, 4, 3)).equals(true)
    expect(atLiveEdge(625.9, 642, 4, 3)).equals(false)
  })

  it('lets a finished video end, as it always has', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    const { detach, hls } = attach(video, () => false)
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: true } })
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: false } })
    await settle()
    expect(fetched).deep.equals([])
    expect(loads).has.length(1)
    detach()
  })

  it('asks nothing for a video that was not live when it was opened', async function () {
    stubbed('#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n')
    const video = new FakeVideo()
    const { detach, hls } = attach(video)
    emit(hls, Hls.Events.LEVEL_LOADED, { details: { live: false } })
    await settle()
    expect(fetched).deep.equals([])
    expect(loads).has.length(1)
    detach()
  })
})

describe('the player’s dates, handed out as a mapping (U21)', function () {
  const url = 'https://example.com/media/vid_example/master.m3u8'
  const T0 = Date.parse('2026-10-19T18:00:00Z')
  type Stubbed = Record<string, unknown>
  let saved: Stubbed = {}
  /** What `attachHls` asked hls.js to call, by event. */
  let handlers: Array<[string, (event: unknown, data: unknown) => void]> = []

  afterEach(function () {
    if (saved.isSupported == null) return
    const proto = Hls.prototype as unknown as Stubbed
    Hls.isSupported = saved.isSupported as typeof Hls.isSupported
    proto.loadSource = saved.loadSource
    proto.attachMedia = saved.attachMedia
    proto.destroy = saved.destroy
    proto.on = saved.on
    saved = {}
    handlers = []
  })

  /** hls.js as if Media Source were here, keeping the instance. */
  function withMediaSource(): void {
    const proto = Hls.prototype as unknown as Stubbed
    saved = {
      isSupported: (Hls as unknown as Stubbed).isSupported,
      loadSource: proto.loadSource,
      attachMedia: proto.attachMedia,
      destroy: proto.destroy,
      on: proto.on
    }
    Hls.isSupported = () => true
    proto.loadSource = () => undefined
    proto.attachMedia = () => undefined
    proto.destroy = () => undefined
    const on = saved.on as (...args: unknown[]) => unknown
    proto.on = function (
      this: Hls,
      event: string,
      listener: never,
      context: unknown
    ) {
      // hls.js's own controllers register with themselves as the context;
      // `attachHls` registers with none.
      if (context === undefined) handlers.push([event, listener])
      return on.call(this, event, listener, context)
    }
  }
  /** Calls what `attachHls` registered for `event`, as hls.js would. */
  const fire = (event: string, data: unknown): void => {
    for (const [name, listener] of handlers)
      if (name === event) listener(event, data)
  }
  const level = (
    fragments: Array<{
      start: number
      duration: number
      programDateTime: number | null
    }>
  ): unknown => ({ details: { live: true, fragments } })

  it('maps hls.js’s dated fragments once each time it has merged them, and says so when there are none (U10)', function () {
    withMediaSource()
    const video = new FakeVideo()
    const handed: Array<ReturnType<typeof mappingOfFragments>> = []
    const first = { start: 0, duration: 4, programDateTime: T0 }
    const second = { start: 4, duration: 4, programDateTime: T0 + 38_000 }
    const third = { start: 8, duration: 4, programDateTime: T0 + 42_000 }
    asBrowser('Google Inc.', () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        {
          wantsToPlay: () => true,
          onWallMapping: mapping => handed.push(mapping)
        }
      )
      fire(Hls.Events.LEVEL_LOADED, level([first, second]))
      expect(handed).length(0)
      fire(Hls.Events.LEVEL_UPDATED, level([first, second]))
      expect(handed).length(1)
      // A delta that could not be merged: its end alone, and no update.
      fire(Hls.Events.LEVEL_LOADED, {
        details: { live: true, deltaUpdateFailed: true, fragments: [third] }
      })
      expect(handed).length(1)
      fire(Hls.Events.LEVEL_LOADED, level([first, second, third]))
      fire(Hls.Events.LEVEL_UPDATED, level([first, second, third]))
      fire(
        Hls.Events.LEVEL_UPDATED,
        level([{ start: 0, duration: 4, programDateTime: null }])
      )
      detach()
    })
    expect(handed).length(3)
    expect(handed[0]?.wallAt(5)).equals(T0 + 39_000)
    expect(handed[1]?.newestWall()).equals(T0 + 46_000)
    expect(handed[2]).equals(null)
  })

  it('maps only a list whose every fragment is dated, and reads it in place (U11)', function () {
    const dated = [
      { start: 0, duration: 4, programDateTime: T0 },
      { start: 4, duration: 4, programDateTime: T0 + 4000 }
    ]
    expect(mappingOfFragments([])).equals(null)
    for (const programDateTime of [null, undefined, Number.NaN])
      expect(
        mappingOfFragments([
          ...dated,
          { start: 8, duration: 4, programDateTime }
        ])
      ).equals(null)
    const mapping = mappingOfFragments(dated)
    expect(mapping?.newestWall()).equals(T0 + 8000)
    // The same array, not a copy: one more fragment in it is one more mapped.
    dated.push({ start: 8, duration: 4, programDateTime: T0 + 50_000 })
    expect(mapping?.newestWall()).equals(T0 + 54_000)
  })

  it('maps Safari’s start date, again as its seekable end grows, and says so without one', function () {
    const video = new FakeVideo() as FakeVideo & { getStartDate?: () => Date }
    let date = Number.NaN
    video.getStartDate = () => new Date(date)
    const handed: Array<{
      wallAt: (sec: number) => number | null
      newestWall: () => number | null
    } | null> = []
    asBrowser(APPLE_VENDOR, () => {
      const detach = attachHls(
        video as unknown as VideoHandle,
        url,
        undefined,
        {
          wantsToPlay: () => true,
          onWallMapping: mapping => handed.push(mapping)
        }
      )
      // No date yet and no metadata: nothing to say.
      video.emit('progress')
      expect(handed).deep.equals([])
      video.readyState = 1
      video.emit('loadedmetadata')
      expect(handed).deep.equals([null])
      date = T0
      video.seekable = { length: 1, start: () => 0, end: () => 30 }
      video.emit('durationchange')
      // The same end again is no news.
      video.emit('progress')
      video.seekable = { length: 1, start: () => 0, end: () => 34 }
      video.emit('progress')
      detach()
    })
    expect(handed).length(3)
    expect(handed[1]?.wallAt(10)).equals(T0 + 10_000)
    expect(handed[2]?.newestWall()).equals(T0 + 34_000)
    // Detached, it listens to nothing more.
    expect(video.attached()).equals(0)
  })
})

describe('a browser that cannot play the video (U31)', function () {
  it('is told, and nothing is attached', function () {
    const video = new FakeVideo('maybe')
    const realMediaSource = Object.getOwnPropertyDescriptor(
      globalThis,
      'MediaSource'
    )
    Object.defineProperty(globalThis, 'MediaSource', {
      configurable: true,
      value: { isTypeSupported: () => false }
    })
    let told = 0
    try {
      asBrowser('Google Inc.', () => {
        const detach = attachHls(
          video as unknown as VideoHandle,
          'https://example.com/media/vid_example/master.m3u8',
          undefined,
          {
            wantsToPlay: () => true,
            onUnsupported: () => {
              told += 1
            }
          }
        )
        detach()
      })
    } finally {
      if (realMediaSource == null)
        Reflect.deleteProperty(globalThis, 'MediaSource')
      else Object.defineProperty(globalThis, 'MediaSource', realMediaSource)
    }
    expect(told).equals(1)
    expect(video.src).equals('')
    expect(video.attached()).equals(0)
  })
})

describe('which live players have their stalls reported', function () {
  it('reports the viewer’s own live player, and neither a grid tile nor a card preview', function () {
    const isLive = (): boolean => true
    const wantsToPlay = (): boolean => true
    expect(reportsLiveStalls({ wantsToPlay, isLive })).equals(true)
    expect(
      reportsLiveStalls({ wantsToPlay, isLive, buffer: { aheadSec: 30 } })
    ).equals(false)
    expect(reportsLiveStalls({ wantsToPlay, isLive, preview: true })).equals(
      false
    )
    // A recording has no live stalls to report.
    expect(reportsLiveStalls({ wantsToPlay })).equals(false)
    expect(reportsLiveStalls(undefined)).equals(false)
  })
})

describe('the ?debug=1 trace of a Safari tile (U2)', function () {
  const url = 'https://example.com/media/vid_example/master.m3u8'
  afterEach(function () {
    setTracing(undefined)
  })

  /**
   * A held grid tile sent far, as a scrub sends it: it seeks, loads a little,
   * stands; the seek watch retries in the range it holds, then reloads it.
   */
  function script(): { video: IphoneVideo; detach: () => void } {
    const video = new IphoneVideo()
    const clock = manualClock()
    const detach = attachNativeHls(
      video,
      url,
      undefined,
      {
        wantsToPlay: () => false,
        isLive: () => true,
        buffer: { aheadSec: 30 }
      },
      clock
    )
    // A canplay and a pause; its metadata late (`land:fallback`), nothing
    // played for it.
    video.emit('canplay')
    video.emit('pause')
    clock.advance(METADATA_WAIT_MS)
    video.readyState = 1
    video.buffered = { length: 1, start: () => 48, end: () => 52 }
    video.currentTime = 51.9
    video.seeking = true
    video.emit('seeking')
    clock.advance(200)
    video.emit('progress')
    clock.advance(200)
    video.emit('progress')
    clock.advance(SEEK_STUCK_MS)
    // The retry's own seek, which stands as well.
    video.emit('seeking')
    // The reload plays nothing; its reset's `emptied` comes after. Its
    // metadata comes late (`land:fallback`) and unplayed; the way back seeks,
    // and the landing plays after that seek.
    clock.advance(SEEK_STUCK_MS)
    video.emit('emptied')
    clock.advance(METADATA_WAIT_MS)
    video.loadUnplayed()
    clock.advance(0)
    return { video, detach }
  }

  it('records each event and step with where the element stood', function () {
    setTracing(true)
    const { video } = script()
    const entries = traceOf(video)?.entries() ?? []
    const what = entries.map(entry => entry.what)
    // The last sixteen: the attach's late metadata has gone. The reload
    // plays nothing before its metadata, however late; the way back's seek,
    // then the landing's play.
    expect(what).deep.equals([
      'seeking',
      'play():land',
      'play/m',
      'progress',
      'retry',
      'seekTo:stall_recovery',
      'seeking',
      'reload:unwanted',
      'emptied',
      'land:fallback',
      'loadedmetadata',
      'land:metadata',
      'seekBack',
      'seekTo:reload_restore',
      'play():land',
      'play/m'
    ])
    expect(what).not.includes('play():fallback')
    const at = (name: string): (typeof entries)[number] | undefined =>
      entries.find(entry => entry.what === name)
    expect(at('progress')).deep.include({ sec: 51.9, count: 2 })
    expect(at('seekTo:stall_recovery')).deep.include({ sec: 48 })
    expect(at('seekTo:reload_restore')).deep.include({ sec: 51.9 })
    expect(at('play():land')).deep.include({ sec: 51.9 })
    video.emit('seeked')
    expect(traceOf(video)?.entries().at(-1)?.what).equals('seeked')
  })

  it('records nothing with the readout off, and the tile does just the same', function () {
    setTracing(true)
    const traced = script()
    setTracing(false)
    const plain = script()
    setTracing(true)
    expect(traceOf(plain.video)?.entries()).deep.equals([])
    for (const key of [
      'currentTime',
      'paused',
      'muted',
      'loads',
      'plays',
      'readyState'
    ] as const) {
      expect(plain.video[key], key).deep.equals(traced.video[key])
    }
    // Its listeners go with it either way.
    traced.detach()
    plain.detach()
    expect(traced.video.attached()).equals(plain.video.attached())
  })
})
