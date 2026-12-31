import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import type { OnVideoErrorData, VideoRef } from 'react-native-video'

import { attachHls } from './attachHls.native'
import { seekTo } from './explicitSeek'
import { NativeVideoHandle } from './nativeVideoHandle'
import { playbackOf } from './playbackSession'

const URL = 'https://media.example.test/videos/vid_00000000/index.m3u8'

/**
 * Android's player, as far as the recovery sees it: handed the source it
 * already holds, it does nothing; handed a new one, it loads it.
 */
function androidPlayer(): {
  ref: VideoRef
  loads: () => number
  sources: Array<{ uri: string } | undefined>
  seeks: number[]
} {
  let held: string | undefined = URL
  let loads = 0
  const sources: Array<{ uri: string } | undefined> = []
  const seeks: number[] = []
  const ref = {
    seek: (to: number) => {
      seeks.push(to)
    },
    resume: () => undefined,
    pause: () => undefined,
    setSource: (source?: { uri: string }) => {
      sources.push(source)
      if (source?.uri === held) return
      held = source?.uri
      if (held != null) loads += 1
    }
  } as unknown as VideoRef
  return { ref, loads: () => loads, sources, seeks }
}

/** What media3 reports when a live playlist has not changed for too long. */
const playlistStuck = {
  error: {
    errorString: 'ExoPlaybackException: ERROR_CODE_IO_UNSPECIFIED',
    errorException:
      'androidx.media3.exoplayer.ExoPlaybackException: Source error',
    errorStackTrace:
      'Caused by: androidx.media3.exoplayer.hls.playlist.HlsPlaylistTracker$PlaylistStuckException',
    errorCode: '22000'
  }
} as unknown as OnVideoErrorData

/**
 * What media3 reports when the server answers a playlist with a 502, as it
 * does for the seconds a restart takes: a deploy, or a worker the kernel
 * killed for memory.
 */
const serverDown = {
  error: {
    errorString: 'ExoPlaybackException: ERROR_CODE_IO_BAD_HTTP_STATUS',
    errorException:
      'androidx.media3.exoplayer.ExoPlaybackException: Source error',
    errorStackTrace:
      'Caused by: androidx.media3.datasource.HttpDataSource$InvalidResponseCodeException: Response code: 502',
    errorCode: '22004'
  }
} as unknown as OnVideoErrorData

/** The server refuses the address itself. */
const refused: OnVideoErrorData = {
  error: { errorString: 'HTTP 403 Forbidden' }
}

describe('a phone watching a live game whose camera is away', function () {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const realFetch = globalThis.fetch
  let timers: Array<() => void> = []
  /** The live playlist the cushion reads: 125 four-second segments. */
  const LISTED = `#EXTM3U\n${'#EXTINF:4.000000,\nseg.m4s\n'.repeat(125)}`

  beforeEach(function () {
    timers = []
    globalThis.fetch = (async () => ({
      ok: true,
      text: async () => LISTED
    })) as unknown as typeof fetch
    globalThis.setTimeout = ((run: () => void) => {
      timers.push(run)
      return run
    }) as unknown as typeof setTimeout
    globalThis.clearTimeout = ((run: () => void) => {
      timers = timers.filter(timer => timer !== run)
    }) as unknown as typeof clearTimeout
  })
  afterEach(function () {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
    globalThis.fetch = realFetch
  })

  /**
   * The game page's player: the viewer pressed play, and the page counts any
   * pause it is told about as theirs, as `GameScreen` does.
   */
  async function watching(clock?: () => number): Promise<{
    handle: NativeVideoHandle
    player: ReturnType<typeof androidPlayer>
    gaveUp: () => boolean
    /** What the page was told of its recovery, in order. */
    recoveries: boolean[]
    /** Another screen covers the page, which lets go of its player. */
    cover: () => void
    /** The page is shown again. */
    show: () => void
  }> {
    const handle = new NativeVideoHandle(() => undefined, clock, clock)
    handle.clearBeforeReload = true
    const player = androidPlayer()
    handle.attach(player.ref)
    handle.source = URL
    let viewerWants = false
    handle.addEventListener('play', () => {
      viewerWants = true
    })
    handle.addEventListener('pause', () => {
      viewerWants = false
    })
    let gaveUp = false
    const recoveries: boolean[] = []
    const show = (): (() => void) =>
      attachHls(
        handle,
        URL,
        () => {
          gaveUp = true
        },
        {
          wantsToPlay: () => viewerWants,
          onRecovery: now => {
            recoveries.push(now)
          },
          isLive: () => true
        }
      )
    let detach = show()
    await handle.play()
    handle.handleReadyForDisplay()
    handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
    return {
      handle,
      player,
      gaveUp: () => gaveUp,
      recoveries,
      cover: () => {
        detach()
      },
      show: () => {
        detach = show()
      }
    }
  }

  it('waits at the end of what was written and plays on when the camera is back', async function () {
    const { handle, player } = await watching()
    // The end of the first part: the player runs dry, and says so the way
    // Android does, "not playing" before buffering.
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    handle.handleBuffer({ isBuffering: true })
    expect(handle.paused, 'waiting, not paused').equals(false)
    // The camera is back and the playlist grows.
    handle.handleBuffer({ isBuffering: false })
    handle.handleReadyForDisplay()
    handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
    expect(handle.paused).equals(false)
    expect(player.loads(), 'no reload was needed').equals(0)
  })

  it('reloads a stuck playlist for real and resumes, without a tap', async function () {
    const { handle, player, gaveUp } = await watching()
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    handle.handleBuffer({ isBuffering: true })
    // The live watch has its once-a-second tick; the reload is the timer the
    // error adds after it.
    const before = timers.length
    handle.handleError(playlistStuck)
    expect(timers.length, 'a reload is due').equals(before + 1)
    timers.pop()?.()
    expect(player.loads(), 'the player loaded the stream afresh').equals(1)
    // The fresh player has a picture.
    handle.handleBuffer({ isBuffering: false })
    handle.handleReadyForDisplay()
    expect(handle.paused, 'playing again by itself').equals(false)
    expect(gaveUp()).equals(false)
  })

  it('plays on after the server fails it mid-picture, without a tap', async function () {
    const { handle, player, gaveUp } = await watching()
    const pauses: string[] = []
    handle.addEventListener('pause', () => pauses.push('pause'))
    // A restarting server answers 502. Media3 fails the source with a minute
    // still in hand, reports the error, and then reports that it is not
    // playing — which is the failure, not the viewer pausing.
    const before = timers.length
    handle.handleError(serverDown)
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(pauses, 'nobody paused it').deep.equals([])
    expect(timers.length, 'a reload is due').equals(before + 1)
    timers.pop()?.()
    expect(player.loads(), 'the player loaded the stream afresh').equals(1)
    handle.handleReadyForDisplay()
    expect(handle.paused, 'playing again by itself').equals(false)
    expect(gaveUp()).equals(false)
  })

  it('restores the place a reloaded stream had reached, with the whole source', async function () {
    const { handle, player } = await watching()
    handle.sourceConfig = {
      uri: URL,
      bufferConfig: { live: { targetOffsetMs: 60_000 } }
    }
    handle.handleProgress({
      currentTime: 1200,
      playableDuration: 1210,
      seekableDuration: 1300
    })
    handle.handleError(playlistStuck)
    timers.pop()?.()
    expect(player.sources.at(-1), 'the settings went with it').deep.equals({
      uri: URL,
      bufferConfig: { live: { targetOffsetMs: 60_000 } }
    })
    // The fresh stream opens near its newest footage, and is put back.
    handle.handleLoad({
      currentTime: 1288,
      duration: 0,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
    } as unknown as Parameters<typeof handle.handleLoad>[0])
    expect(player.seeks.at(-1)).closeTo(1200, 1.5)
  })

  it('keeps loading the stream again while the publisher stays away, after the error ladder has had its go', async function () {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => now
    try {
      const { handle, player, gaveUp } = await watching()
      handle.handleProgress({
        currentTime: 2941,
        playableDuration: 2941,
        seekableDuration: 2941
      })
      // AVPlayer gives up on the standing playlist; the ladder reloads once,
      // and the reloaded stream shows nothing.
      handle.handleError(playlistStuck)
      for (let second = 0; second < 130; second++) {
        now += 1000
        for (const run of timers.splice(0)) run()
      }
      expect(
        player.loads(),
        'the ladder, then the watch, until the picture moves'
      ).greaterThan(2)
      expect(gaveUp()).equals(false)
    } finally {
      Date.now = realNow
    }
  })

  it('keeps trying after the ladder runs out, when every reload fails again', async function () {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => now
    try {
      const { handle, player } = await watching()
      handle.handleProgress({
        currentTime: 2941,
        playableDuration: 2941,
        seekableDuration: 2941
      })
      let seen = 0
      for (let second = 0; second < 400; second++) {
        // Every fresh stream fails as the publisher is still away.
        if (player.loads() !== seen || second === 0) {
          seen = player.loads()
          handle.handleError(playlistStuck)
        }
        now += 1000
        for (const run of timers.splice(0)) run()
      }
      expect(
        player.loads(),
        'more than the ladder’s three, the watch carrying on'
      ).greaterThan(6)
    } finally {
      Date.now = realNow
    }
  })

  it('keeps watching a failed player through a canplay that brought no picture', async function () {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => now
    try {
      const { handle, player } = await watching()
      handle.handleProgress({
        currentTime: 2941,
        playableDuration: 2941,
        seekableDuration: 2941
      })
      handle.handleBuffer({ isBuffering: true })
      handle.handleError(playlistStuck)
      // iOS reports "keeping up" changing, picture or not: a canplay.
      handle.handleBuffer({ isBuffering: false })
      for (let second = 0; second < 60; second++) {
        now += 1000
        for (const run of timers.splice(0)) run()
      }
      expect(player.loads(), 'the watch still restarted it').greaterThan(0)
    } finally {
      Date.now = realNow
    }
  })

  it('leaves a player that is only waiting for footage alone, however long', async function () {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => now
    try {
      const { handle, player } = await watching()
      handle.handleProgress({
        currentTime: 2941,
        playableDuration: 2950,
        seekableDuration: 2960
      })
      // Run dry on a slow line: buffering, no error, for ten minutes.
      handle.handleBuffer({ isBuffering: true })
      for (let second = 0; second < 600; second++) {
        now += 1000
        for (const run of timers.splice(0)) run()
      }
      expect(player.loads(), 'its buffer is not thrown away').equals(0)
    } finally {
      Date.now = realNow
    }
  })

  it('lets a seek made while the stream reopens stand', async function () {
    const { handle, player } = await watching()
    handle.handleProgress({
      currentTime: 1200,
      playableDuration: 1210,
      seekableDuration: 1300
    })
    handle.handleError(playlistStuck)
    timers.pop()?.()
    // The viewer taps a highlight before the fresh stream has opened.
    seekTo(handle, 300)
    handle.handleLoad({
      currentTime: 1288,
      duration: 0,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
    } as unknown as Parameters<typeof handle.handleLoad>[0])
    expect(player.seeks.includes(1200), 'not put back over it').equals(false)
  })

  it('stops reloading an address the server refused, and asks for a new one', async function () {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => now
    try {
      const { handle, player, gaveUp } = await watching()
      handle.handleError(refused)
      expect(gaveUp()).equals(true)
      for (let second = 0; second < 200; second++) {
        now += 1000
        for (const run of timers.splice(0)) run()
      }
      expect(player.loads(), 'the same address is not asked for again').equals(
        0
      )
    } finally {
      Date.now = realNow
    }
  })

  it('never gives up because of a reload that a picture made unnecessary', async function () {
    const { handle, gaveUp } = await watching()
    handle.handleError(playlistStuck)
    // The viewer presses play on the failed player: it is loaded again now.
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    await handle.play()
    handle.handleReadyForDisplay()
    // The reload the error had scheduled was cancelled with it.
    for (const run of timers.splice(0)) run()
    expect(gaveUp()).equals(false)
  })

  it('tells its playback session a play after a failure is a reload, not a stall reload', async function () {
    const { handle } = await watching()
    const session = playbackOf(handle)
    if (session == null) throw new Error('no playback session')
    const kinds: string[] = []
    session.recovery = (kind: string) => {
      kinds.push(kind)
    }
    handle.handleError(playlistStuck)
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    await handle.play()
    expect(kinds).deep.equals(['reload'])
  })

  it('loads the stream again when the viewer presses play on a player that gave up', async function () {
    const { handle, player } = await watching()
    // AVPlayer fails a live stream whose playlist stood still too long, and
    // its play button does nothing after that.
    handle.handleError({
      error: { code: -11866, localizedDescription: 'Playback Stopped' }
    })
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(handle.paused, 'not playing, so a tap plays it').equals(true)
    // A viewer who will not wait for the recovery presses play.
    await handle.play()
    expect(player.loads(), 'the press loaded the stream again').equals(1)
    expect(handle.paused, 'and asked it to play').equals(false)
    // A picture: the next press is an ordinary one.
    handle.handleReadyForDisplay()
    handle.pause()
    await handle.play()
    expect(player.loads()).equals(1)
  })

  describe('and the live watch loads it again in front', function () {
    const realNow = Date.now
    let now = 0
    beforeEach(function () {
      now = realNow()
      Date.now = () => now
    })
    afterEach(function () {
      Date.now = realNow
    })
    const second = (): void => {
      now += 1000
      for (const run of timers.splice(0)) run()
    }

    /** Stalled for `sec`, and then failed with nobody having pressed. */
    async function stalled(sec: number): ReturnType<typeof watching> {
      const watched = await watching()
      const { handle } = watched
      handle.handleProgress({
        currentTime: 2941,
        playableDuration: 2941,
        seekableDuration: 2941
      })
      handle.handleBuffer({ isBuffering: true })
      for (let waited = 0; waited < sec; waited++) second()
      handle.handleError(playlistStuck)
      return watched
    }

    /** The error's reload is called off by a canplay with no picture. */
    async function loadedByWatch(): ReturnType<typeof watching> {
      const watched = await stalled(25)
      watched.handle.handleBuffer({ isBuffering: false })
      second()
      expect(watched.player.loads(), 'by the watch').equals(1)
      return watched
    }

    it('plays once it has a picture, though the player it replaces says late that it stopped', async function () {
      const { handle } = await loadedByWatch()
      const heard: string[] = []
      for (const name of ['play', 'pause'] as const)
        handle.addEventListener(name, () => heard.push(name))
      handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
      expect(heard, 'nobody paused it').deep.equals([])
      handle.handleReadyForDisplay({ isReadyForDisplay: true })
      expect(handle.paused).equals(false)
      expect(heard).deep.equals(['play'])
    })

    it('tells the page it is loading itself afresh, until it has a picture', async function () {
      const { handle, recoveries } = await stalled(25)
      expect(recoveries, 'the error’s').deep.equals([true])
      handle.handleBuffer({ isBuffering: false })
      expect(recoveries).deep.equals([true, false])
      second()
      expect(recoveries, 'the watch’s').deep.equals([true, false, true])
      handle.handleReadyForDisplay({ isReadyForDisplay: true })
      expect(recoveries).deep.equals([true, false, true, false])
    })

    it('keeps a pause the viewer makes while it loads', async function () {
      const { handle, player } = await loadedByWatch()
      handle.pause()
      handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
      handle.handleReadyForDisplay({ isReadyForDisplay: true })
      expect(handle.paused).equals(true)
      for (let looks = 0; looks < 60; looks++) second()
      expect(player.loads()).equals(1)
      expect(handle.paused).equals(true)
    })

    it('plays at once on another screen, which says nothing of a picture on the phone', async function () {
      const { handle, player } = await stalled(25)
      handle.external = true
      handle.handleBuffer({ isBuffering: false })
      second()
      expect(player.loads(), 'by the watch').equals(1)
      expect(handle.paused).equals(false)
      for (let looks = 0; looks < 19; looks++) second()
      expect(player.loads(), 'given its time').equals(1)
      expect(handle.paused).equals(false)
    })

    it('leaves the load of a press on a failed player 20 s, and plays it at once', async function () {
      const { handle, player } = await stalled(25)
      await handle.play()
      expect(player.loads(), 'by the press').equals(1)
      expect(handle.paused).equals(false)
      for (let looks = 0; looks < 19; looks++) second()
      expect(player.loads(), 'given its time').equals(1)
      second()
      second()
      expect(player.loads(), 'and tried again').equals(2)
    })
  })

  it('moves a phone that opens near the newest footage back by the cushion', async function () {
    const { handle } = await watching()
    let seekedTo: number | undefined
    handle.attach({
      seek: (to: number) => {
        seekedTo = to
      },
      resume: () => undefined,
      pause: () => undefined,
      setSource: () => undefined
    } as unknown as VideoRef)
    handle.handleProgress({
      currentTime: 488,
      playableDuration: 488,
      seekableDuration: 488
    })
    // The playlist is read; its newest footage ends at 500 s.
    for (let tick = 0; tick < 10; tick++) await Promise.resolve()
    expect(seekedTo, 'twelve seconds behind is moved to 45 s').closeTo(
      455,
      0.01
    )
  })

  describe('when the app leaves and comes back (U14)', function () {
    const realNow = Date.now
    let now = 0
    beforeEach(function () {
      now = realNow()
      Date.now = () => now
    })
    afterEach(function () {
      Date.now = realNow
    })

    /** A second passes, and every timer due has run. */
    const second = (): void => {
      now += 1000
      for (const run of timers.splice(0)) run()
    }
    const at = (handle: NativeVideoHandle, sec: number): void => {
      handle.handleProgress({
        currentTime: sec,
        playableDuration: sec,
        seekableDuration: 0
      })
    }
    const load = (handle: NativeVideoHandle, sec: number): void => {
      handle.handleLoad({
        currentTime: sec,
        duration: 0,
        naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
      } as unknown as Parameters<typeof handle.handleLoad>[0])
    }
    /** What AVPlayer raises on the return, its place already lost. */
    const lost = {
      error: { code: 1718449215 }
    } as unknown as OnVideoErrorData

    /** Where it was sought, less the microseconds the real clock carries it. */
    const sought = (player: ReturnType<typeof androidPlayer>): number[] =>
      player.seeks.map(sec => Math.round(sec))

    /** Joined at the cushion, then sought to 15 s and playing there. */
    async function playingAt15(
      clock?: () => number
    ): ReturnType<typeof watching> {
      const watched = await watching(clock)
      const { handle, player } = watched
      load(handle, 488)
      handle.handleProgress({
        currentTime: 488,
        playableDuration: 488,
        seekableDuration: 488
      })
      for (let tick = 0; tick < 10; tick++) await Promise.resolve()
      expect(player.seeks, 'joined at its cushion').deep.equals([455])
      seekTo(handle, 15)
      handle.handleSeek({ currentTime: 15, seekTime: 15 })
      at(handle, 15)
      player.seeks.length = 0
      return watched
    }

    function leave(handle: NativeVideoHandle): void {
      handle.appLeft(true)
      handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
      expect(handle.paused).equals(true)
    }

    /** The return, on which the player loses its place and fails. */
    function returnAndFail(handle: NativeVideoHandle): void {
      handle.appReturned()
      at(handle, 28)
      handle.handleError(lost)
    }

    /** The reloaded stream opens near its newest footage, with a picture. */
    function opened(handle: NativeVideoHandle): void {
      load(handle, 40)
      handle.handleReadyForDisplay()
      handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
    }

    it('plays on where it stopped, and after an error on the return is put back there', async function () {
      const { handle, player } = await playingAt15()
      leave(handle)
      handle.appReturned()
      expect(handle.paused).equals(false)
      expect(player.seeks, 'not moved to the live point').deep.equals([])
      at(handle, 28)
      handle.handleError(lost)
      second()
      expect(player.loads()).equals(1)
      opened(handle)
      expect(sought(player)).deep.equals([15])
      expect(handle.paused).equals(false)
    })

    it('U39 plays nothing out of sight when it fails there, and plays from its place on the return', async function () {
      const { handle, player } = await playingAt15()
      leave(handle)
      handle.handleError(lost)
      second()
      expect(player.loads()).equals(1)
      opened(handle)
      expect(handle.paused, 'still held').equals(true)
      handle.appReturned()
      expect(handle.paused).equals(false)
      expect(sought(player)).deep.equals([15])
    })

    describe('and another screen covers it before its player says it failed (U47)', function () {
      it('is loaded again once and played from its place when it is shown', async function () {
        const { handle, player, cover, show } = await playingAt15()
        leave(handle)
        handle.appReturned()
        cover()
        handle.handleError(serverDown)
        handle.pause()
        expect(player.loads(), 'nothing loads while covered').equals(0)
        show()
        await handle.play()
        expect(player.loads(), 'the play loads it at once').equals(1)
        second()
        expect(player.loads(), 'and only once').equals(1)
        opened(handle)
        expect(sought(player)).deep.equals([15])
        expect(handle.paused).equals(false)
      })

      it('is loaded again where it was paused, and stays paused', async function () {
        const { handle, player, cover, show } = await playingAt15()
        handle.pause()
        handle.appLeft(true)
        handle.appReturned()
        cover()
        handle.handleError(serverDown)
        show()
        second()
        expect(player.loads()).equals(1)
        load(handle, 40)
        handle.handleReadyForDisplay()
        expect(sought(player)).deep.equals([15])
        expect(handle.paused).equals(true)
      })

      it('is loaded again when the cover came between the error and its reload', async function () {
        const { handle, player, cover, show } = await playingAt15()
        handle.handleError(serverDown)
        cover()
        second()
        expect(player.loads(), 'the reload went with the page').equals(0)
        show()
        second()
        expect(player.loads()).equals(1)
      })

      it('is loaded once when it failed before it had opened, and is played as it opens', async function () {
        const { handle, player, cover, show } = await playingAt15()
        handle.handleError(serverDown)
        second()
        expect(player.loads()).equals(1)
        handle.handleError(serverDown)
        cover()
        show()
        // The page waits for the metadata before it plays.
        handle.addEventListener(
          'loadedmetadata',
          () => {
            handle.play().catch(() => undefined)
          },
          { once: true }
        )
        second()
        expect(player.loads()).equals(2)
        load(handle, 40)
        expect(player.loads(), 'the stream that opened is kept').equals(2)
        handle.handleReadyForDisplay()
        expect(handle.paused).equals(false)
        expect(sought(player)).deep.equals([15])
      })

      it('is not loaded again once it plays, or once it has been', async function () {
        const { handle, player, cover, show } = await playingAt15()
        cover()
        handle.handleError(serverDown)
        handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
        show()
        second()
        expect(player.loads(), 'it plays again by itself').equals(0)
        handle.handleError(serverDown)
        second()
        expect(player.loads()).equals(1)
        cover()
        show()
        second()
        expect(player.loads(), 'the load answered that error').equals(1)
      })

      it('asks for a new address when that is what failed', async function () {
        const { handle, player, gaveUp, cover, show } = await playingAt15()
        cover()
        handle.handleError(refused)
        expect(gaveUp()).equals(false)
        show()
        expect(gaveUp()).equals(true)
        second()
        expect(player.loads()).equals(0)
      })
    })

    it('keeps the place through a reload that fails too, and takes the viewer’s own seek for it', async function () {
      const { handle, player } = await playingAt15()
      leave(handle)
      returnAndFail(handle)
      second()
      handle.handleError(lost)
      second()
      second()
      expect(player.loads()).equals(2)
      opened(handle)
      expect(sought(player)).deep.equals([15])

      seekTo(handle, 200)
      handle.handleSeek({ currentTime: 200, seekTime: 200 })
      handle.handleError(lost)
      second()
      opened(handle)
      expect(sought(player)).deep.equals([15, 200, 200])
    })

    it('U38 puts a picture paused before the absence back where it was paused, and leaves it paused', async function () {
      const { handle, player } = await playingAt15()
      handle.pause()
      handle.appLeft(true)
      returnAndFail(handle)
      second()
      expect(player.loads()).equals(1)
      load(handle, 40)
      handle.handleReadyForDisplay()
      expect(sought(player)).deep.equals([15])
      expect(handle.paused).equals(true)
      // And again, when the load that put it there fails as well.
      handle.handleSeek({ currentTime: 15, seekTime: 15 })
      at(handle, 40)
      handle.handleError(lost)
      second()
      load(handle, 41)
      expect(sought(player)).deep.equals([15, 15])
      expect(handle.paused).equals(true)
    })

    it('U38 still says where a paused picture stood when its player gives up on the address', async function () {
      const { handle, player, gaveUp } = await playingAt15()
      handle.pause()
      handle.appLeft(true)
      returnAndFail(handle)
      for (let tries = 0; tries < 3; tries++) {
        expect(gaveUp()).equals(false)
        second()
        at(handle, 28)
        handle.handleError(lost)
      }
      expect(player.loads()).equals(3)
      expect(gaveUp()).equals(true)
      expect(handle.pausedPlaceSec).closeTo(15, 0.01)
      expect(handle.paused).equals(true)
    })

    it('U38 puts a picture paused just after the return back where it was left, though the player had jumped', async function () {
      const { handle, player } = await playingAt15()
      leave(handle)
      handle.appReturned()
      at(handle, 28)
      handle.pause()
      handle.handleError(lost)
      second()
      expect(player.loads()).equals(1)
      load(handle, 40)
      handle.handleReadyForDisplay()
      expect(sought(player)).deep.equals([15])
      expect(handle.paused).equals(true)
    })

    it('U38 loads a failed paused picture again from its place when it is played', async function () {
      const { handle, player } = await playingAt15()
      handle.pause()
      handle.appLeft(true)
      returnAndFail(handle)
      await handle.play()
      expect(player.loads()).equals(1)
      opened(handle)
      expect(sought(player)).deep.equals([15])
      expect(handle.paused).equals(false)
    })

    it('loads a stream that failed during the absence once on the return, and again only after 20 s with no picture', async function () {
      const { handle, player } = await playingAt15()
      second()
      leave(handle)
      handle.handleError(lost)
      // Suspended: half a minute with no look of the live watch.
      now += 30_000
      handle.appReturned()
      expect(player.loads(), 'by the return').equals(1)
      expect(handle.paused).equals(false)
      for (let looks = 0; looks < 19; looks++) second()
      expect(player.loads(), 'given its time').equals(1)
      second()
      second()
      expect(player.loads(), 'and tried again').equals(2)
      opened(handle)
      expect(sought(player)).deep.equals([15])
    })

    it('leaves a picture replaying from the place alone, though it then waits for footage', async function () {
      const { handle, player } = await playingAt15()
      leave(handle)
      returnAndFail(handle)
      second()
      opened(handle)
      handle.handleSeek({ currentTime: 15, seekTime: 15 })
      for (let sec = 16; sec <= 28; sec++) {
        at(handle, sec)
        second()
      }
      for (let waited = 0; waited < 25; waited++) second()
      expect(player.loads()).equals(1)
    })

    it('loads again a reload that says nothing, after 20 s', async function () {
      const { handle, player } = await playingAt15()
      leave(handle)
      returnAndFail(handle)
      second()
      expect(player.loads()).equals(1)
      for (let waited = 0; waited < 22; waited++) second()
      expect(player.loads()).equals(2)
    })

    it('goes to where the picture was at an error long after Control Center', async function () {
      const { handle, player } = await playingAt15()
      handle.appLeft(false)
      for (let sec = 16; sec <= 25; sec++) at(handle, sec)
      handle.appReturned()
      for (let sec = 26; sec <= 85; sec++) at(handle, sec)
      expect(handle.interrupted).equals(false)
      handle.handleError(lost)
      second()
      opened(handle)
      expect(player.seeks).has.length(1)
      expect(player.seeks[0]).closeTo(85, 1)
    })

    describe('and a paused picture has none (U41)', function () {
      it('is loaded again once where it was paused, and stays paused until it is played', async function () {
        const { handle, player } = await playingAt15(() => now)
        handle.pause()
        handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
        handle.appLeft(true)
        now += 90_000
        handle.appReturned()
        second()
        expect(player.loads()).equals(1)
        load(handle, 40)
        handle.handleReadyForDisplay()
        expect(sought(player)).deep.equals([15])
        expect(handle.paused).equals(true)
        for (let looks = 0; looks < 40; looks++) second()
        expect(player.loads()).equals(1)
        expect(handle.paused).equals(true)
        await handle.play()
        expect(handle.paused).equals(false)
      })

      it('leaves one that fails to the ladder, which loads it once', async function () {
        const { handle, player } = await playingAt15(() => now)
        handle.pause()
        handle.appLeft(true)
        now += 90_000
        returnAndFail(handle)
        second()
        expect(player.loads()).equals(1)
        load(handle, 40)
        handle.handleReadyForDisplay()
        second()
        expect(player.loads()).equals(1)
        expect(handle.paused).equals(true)
      })
    })

    describe('and it plays on with no picture', function () {
      /** The return's black run: playing from 15 s, or from `sec`, unseen. */
      function black(handle: NativeVideoHandle, sec = 15): void {
        leave(handle)
        handle.appReturned()
        handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
        at(handle, sec)
      }

      it('U31 loads the stream again once, plays it, and puts it where it was left', async function () {
        const { handle, player } = await playingAt15(() => now)
        // Its own time can have jumped ahead of the place.
        black(handle, 40)
        second()
        at(handle, 41)
        expect(player.loads()).equals(1)
        // The player it replaces says last that it has stopped: no pause.
        handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
        opened(handle)
        expect(sought(player)).deep.equals([15])
        expect(handle.paused).equals(false)
        handle.handleSeek({ currentTime: 15, seekTime: 15 })
        for (let sec = 16; sec <= 60; sec++) {
          at(handle, sec)
          second()
        }
        expect(player.loads()).equals(1)
      })

      it('U32 is not loaded again by an error or the live watch while its load opens, unless an error stands for a second', async function () {
        for (const inTime of [true, false]) {
          const { handle, player } = await playingAt15(() => now)
          black(handle)
          second()
          at(handle, 16)
          expect(player.loads()).equals(1)
          handle.handleError(lost)
          if (inTime) opened(handle)
          second()
          expect(player.loads()).equals(inTime ? 1 : 2)
          if (!inTime) opened(handle)
          expect(sought(player)).deep.equals([15])
        }
      })

      it('U36 is loaded again by the live watch when the load says nothing for 20 s, at the same place', async function () {
        const { handle, player } = await playingAt15(() => now)
        black(handle, 40)
        second()
        at(handle, 41)
        for (let looks = 0; looks < 19; looks++) second()
        expect(player.loads(), 'given its time').equals(1)
        second()
        second()
        expect(player.loads(), 'and tried again').equals(2)
        // Long after the return, the replaced player's last word.
        handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
        opened(handle)
        expect(sought(player)).deep.equals([15])
        expect(handle.paused).equals(false)
      })

      it('U36 is loaded again though the replaced player still says where it had got to', async function () {
        const { handle, player } = await playingAt15(() => now)
        black(handle)
        second()
        at(handle, 16)
        expect(player.loads()).equals(1)
        at(handle, 17)
        for (let looks = 0; looks < 22; looks++) second()
        expect(player.loads()).equals(2)
        opened(handle)
        expect(sought(player), 'the place, not the late word').deep.equals([15])
      })

      it('U45 is no failure once it has its picture: a slow line further back loads nothing', async function () {
        const { handle, player } = await playingAt15(() => now)
        black(handle)
        second()
        at(handle, 16)
        expect(player.loads()).equals(1)
        opened(handle)
        handle.handleSeek({ currentTime: 15, seekTime: 15 })
        for (let sec = 16; sec <= 20; sec++) {
          at(handle, sec)
          second()
        }
        seekTo(handle, 5)
        handle.handleSeek({ currentTime: 5, seekTime: 5 })
        handle.handleBuffer({ isBuffering: true })
        for (let waited = 0; waited < 60; waited++) second()
        expect(player.loads()).equals(1)
      })

      it('U35 stays paused when the viewer pauses while it loads, and tells nobody of its own hold', async function () {
        for (const pauses of [true, false]) {
          const { handle, player } = await playingAt15(() => now)
          black(handle)
          const heard: string[] = []
          for (const name of ['play', 'pause'] as const)
            handle.addEventListener(name, () => heard.push(name))
          second()
          at(handle, 16)
          expect(player.loads()).equals(1)
          handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
          expect(heard).deep.equals([])
          if (pauses) handle.pause()
          load(handle, 40)
          handle.handleReadyForDisplay()
          expect(handle.paused).equals(pauses)
          expect(heard).deep.equals([pauses ? 'pause' : 'play'])
        }
      })

      it('U32 adds no load to one an error on the return has asked for', async function () {
        const { handle, player } = await playingAt15(() => now)
        leave(handle)
        returnAndFail(handle)
        second()
        handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
        at(handle, 28)
        second()
        at(handle, 29)
        expect(player.loads()).equals(1)
      })

      it('U33 keeps its place when the app leaves again while it loads', async function () {
        const { handle, player } = await playingAt15(() => now)
        black(handle)
        second()
        at(handle, 16)
        handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
        leave(handle)
        handle.appReturned()
        opened(handle)
        expect(sought(player)).deep.equals([15])
        expect(player.loads()).equals(1)
        expect(handle.paused).equals(false)
      })

      it('U46 gives a load left while it opens its time, and keeps the place for a give-up', async function () {
        const { handle, player } = await playingAt15(() => now)
        black(handle)
        second()
        at(handle, 16)
        expect(player.loads()).equals(1)
        handle.appLeft(true)
        // Long enough for the paused wait, not for the live watch's 20 s.
        now += 10_000
        handle.appReturned()
        expect(handle.interrupted).equals(true)
        expect(handle.leftOffSec).equals(15)
        expect(handle.paused, 'nothing to play yet').equals(true)
        for (let looks = 0; looks < 4; looks++) second()
        expect(player.loads(), 'not begun again').equals(1)
        opened(handle)
        expect(sought(player)).deep.equals([15])
        expect(handle.paused).equals(false)
      })

      it('U46 plays on the return a load that got its picture out of sight', async function () {
        const { handle, player } = await playingAt15(() => now)
        black(handle)
        second()
        at(handle, 16)
        handle.appLeft(true)
        opened(handle)
        expect(handle.paused).equals(true)
        handle.appReturned()
        expect(handle.paused).equals(false)
        expect(sought(player)).deep.equals([15])
        expect(player.loads()).equals(1)
      })

      it('U34 leaves a recorded game, and a player let go, alone', function () {
        for (const live of [false, true]) {
          const handle = new NativeVideoHandle(() => undefined)
          handle.attach(androidPlayer().ref)
          handle.source = URL
          const detach = attachHls(handle, URL, undefined, {
            wantsToPlay: () => true,
            isLive: live ? () => true : undefined
          })
          expect(handle.onUnseen != null).equals(live)
          detach()
          expect(handle.onUnseen).equals(null)
        }
      })
    })
  })
})

describe('a phone’s player and the wall clock (U23)', function () {
  it('says at once that it reads no dates, so its owner places it otherwise', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const said: unknown[] = []
    const detach = attachHls(
      handle,
      'https://media.example.test/v1/index.m3u8',
      undefined,
      {
        wantsToPlay: () => true,
        onWallMapping: mapping => said.push(mapping)
      }
    )
    expect(said).deep.equals([null])
    detach()
  })
})
