import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  attachNativeHls,
  type NativeHlsVideo,
  RAN_OUT_FETCH_MS,
  type RetryClock
} from './attachHls'
import { REJOIN_POLL_MS } from './liveRejoin'
import { masterPlaylistUrl } from './nativePlaylist'

const HLS = 'https://app.example.test/api/v1/videos/vid_demo0001/hls'
/** What the playback answer names for a live video. */
const INDEX = `${HLS}/index.m3u8?t=abc.def`
/** The master in front of it, with the same token. */
const MASTER = `${HLS}/master.m3u8?t=abc.def`

/** Safari's player, as far as `attachNativeHls` drives it. */
class FakeSafari implements NativeHlsVideo {
  src = ''
  error: { code: number } | null = null
  paused = true
  ended = false
  muted = false
  currentTime = 0
  readyState = 0
  seekable = { length: 0, start: () => 0, end: () => 0 }
  plays = 0
  /** What `src` was at each `load()`. */
  loaded: string[] = []
  private readonly listeners = new Map<string, Set<() => void>>()

  load(): void {
    this.loaded.push(this.src)
  }

  async play(): Promise<void> {
    this.plays += 1
    this.paused = false
  }

  pause(): void {
    this.paused = true
  }

  removeAttribute(): void {
    this.src = ''
  }

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }

  /** Footage from the start to `endSec`. */
  reaches(endSec: number): void {
    this.seekable = { length: 1, start: () => 0, end: () => endSec }
  }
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

describe('the playlist Safari’s own player is given (#690)', function () {
  it('is the master of an API index.m3u8, its token kept (U5)', function () {
    expect(masterPlaylistUrl(INDEX)).equals(MASTER)
    expect(masterPlaylistUrl(`${HLS}/index.m3u8`)).equals(`${HLS}/master.m3u8`)
    expect(
      masterPlaylistUrl('/api/v1/videos/vid_demo0001/hls/index.m3u8?t=a#x')
    ).equals('/api/v1/videos/vid_demo0001/hls/master.m3u8?t=a#x')
  })

  it('is any other address as it stands (U5)', function () {
    for (const url of [
      MASTER,
      `${HLS}/video.m3u8?t=abc.def`,
      `${HLS}/index.m3u8.bak`,
      // A video with no Space, played from the server's own signed path.
      '/media/1700000000/sig_abc/videos/9/hls/index.m3u8',
      'https://media.example.test/vid_demo0001/index.m3u8?t=abc.def',
      'https://app.example.test/api/v1/videos/vid_demo0001/index.m3u8',
      `https://media.example.test/a.m3u8?from=${INDEX}`,
      ''
    ]) {
      expect(masterPlaylistUrl(url)).equals(url)
    }
  })

  it('is what the player holds from the start, and still holds after its own reload (U6)', function () {
    const video = new FakeSafari()
    const clock = manualClock()
    const detach = attachNativeHls(
      video,
      INDEX,
      undefined,
      { wantsToPlay: () => true, isLive: () => true },
      clock
    )
    expect(video.src).equals(MASTER)
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.loaded, 'loaded afresh').deep.equals([MASTER])
    expect(video.src).equals(MASTER)
    detach()
    expect(video.src).equals('')
  })

  it('is the master for a player with no intent too, as the sponsor sample video is (U6)', function () {
    const video = new FakeSafari()
    const clock = manualClock()
    const detach = attachNativeHls(video, INDEX, undefined, undefined, clock)
    expect(video.src).equals(MASTER)
    video.error = { code: 2 }
    video.emit('error')
    clock.advance(1000)
    expect(video.loaded, 'loaded afresh').deep.equals([MASTER])
    detach()
  })
})

describe('what the page reads for itself while Safari holds the master (#690)', function () {
  const realFetch = globalThis.fetch
  /** Every address asked for, in order. */
  let asked: string[] = []
  /** The media playlist as the server has it now. */
  let media = ''

  /** A server with both playlists, each at its own address. */
  beforeEach(function () {
    asked = []
    media = playlistOf(24)
    globalThis.fetch = (async (url: string) => {
      asked.push(url)
      return new Response(
        url === MASTER
          ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,CODECS="hvc1.1.6.L120.90,mp4a.40.2"\nindex.m3u8?t=abc.def\n'
          : media
      )
    }) as typeof fetch
  })
  afterEach(function () {
    globalThis.fetch = realFetch
  })

  function playlistOf(segments: number): string {
    const lines = Array.from(
      { length: segments },
      (_, i) => `#EXTINF:4.000000,\nseg${String(i)}.m4s\n`
    )
    return `#EXTM3U\n#EXT-X-TARGETDURATION:4\n${lines.join('')}`
  }

  /** Lets the stubbed fetches settle: a body is read on a later turn. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  function watching(): {
    video: FakeSafari
    clock: ReturnType<typeof manualClock>
    detach: () => void
  } {
    const video = new FakeSafari()
    const clock = manualClock()
    const detach = attachNativeHls(
      video,
      INDEX,
      undefined,
      { wantsToPlay: () => true, isLive: () => true },
      clock
    )
    video.paused = false
    video.readyState = 4
    video.emit('play')
    return { video, clock, detach }
  }

  it('is index.m3u8 for the stale-playlist watch, which reloads the player once that has grown (U7)', async function () {
    const { video, clock, detach } = watching()
    // Safari stands still at the end of what it has, while the game goes on.
    video.currentTime = 96
    video.reaches(96)
    for (let i = 0; i < 8; i++) {
      clock.advance(5000)
      await settle()
      if (asked.length === 1) media = playlistOf(30)
    }
    expect(asked, 'looked at twice').deep.equals([INDEX, INDEX])
    expect(video.loaded, 'loaded afresh, by the master').deep.equals([MASTER])
    detach()
  })

  it('is index.m3u8 for the run-out look and the rejoin: a closed one is waited on, and played again once open (U7)', async function () {
    const { video, clock, detach } = watching()
    // Played to the end of what it had, during a cut that closed the playlist.
    media = `${playlistOf(24)}#EXT-X-ENDLIST\n`
    video.currentTime = 96
    video.reaches(96)
    video.paused = true
    video.ended = true
    video.emit('pause')
    video.emit('ended')

    clock.advance(RAN_OUT_FETCH_MS)
    await settle()
    // The run-out look reads the close, and the rejoin looks at once.
    expect(asked).deep.equals([INDEX, INDEX])
    expect(video.loaded, 'still closed').deep.equals([])
    expect(video.plays).equals(0)

    // The camera is back, and the server has opened the playlist again.
    media = playlistOf(30)
    clock.advance(REJOIN_POLL_MS)
    await settle()
    expect(asked, 'the rejoin’s next look').deep.equals([INDEX, INDEX, INDEX])
    expect(video.loaded, 'loaded afresh, by the master').deep.equals([MASTER])
    expect(video.plays, 'and playing').equals(1)
    expect(video.paused).equals(false)
    detach()
  })
})
