import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import type { OnSeekData, VideoRef } from 'react-native-video'

import {
  LEAVE_REPORT_MS,
  MAX_INTERPOLATION_MS,
  NativeVideoHandle,
  PAUSED_AWAY_MS,
  PAUSED_UNSEEN_MS,
  RETURN_REPORT_MS,
  ROUTE_REPORT_MS,
  RUN_ON_MS,
  SEEKABLE_QUIET_MS,
  UNSEEN_MS
} from './nativeVideoHandle'

/** The calls a handle makes on the player, in order. */
function fakePlayer(): { ref: VideoRef; calls: string[] } {
  const calls: string[] = []
  const ref = {
    seek: (to: number) => {
      calls.push(`seek ${to}`)
    },
    resume: () => {
      calls.push('resume')
    },
    pause: () => {
      calls.push('pause')
    },
    setSource: (source?: { uri: string }) => {
      calls.push(source == null ? 'clear' : `source ${source.uri}`)
    }
  } as unknown as VideoRef
  return { ref, calls }
}

function seeked(seekTime: number): OnSeekData {
  return { currentTime: seekTime, seekTime }
}

describe('NativeVideoHandle', function () {
  it('keeps what the playback telemetry reads: bandwidth estimate, buffered end and last error', function () {
    const handle = new NativeVideoHandle(() => undefined)
    expect(handle.engine).equals('avplayer')
    handle.handleBandwidth({ bitrate: 0 })
    handle.handleBandwidth({ bitrate: Number.NaN })
    expect(handle.bandwidthEstimate).equals(null)
    expect(handle.streamBitrate).equals(null)
    // AVPlayer's report is its variant's declared bitrate, not the line's.
    handle.handleBandwidth({ bitrate: 4_300_000 })
    expect(handle.streamBitrate).equals(4_300_000)
    expect(handle.bandwidthEstimate).equals(null)
    // ExoPlayer's is its meter's throughput estimate.
    handle.engine = 'exoplayer'
    handle.handleBandwidth({ bitrate: 9_000_000 })
    expect(handle.bandwidthEstimate).equals(9_000_000)
    handle.handleProgress({
      currentTime: 10,
      playableDuration: 22,
      seekableDuration: 60
    })
    expect(handle.bufferedEnd).equals(22)
    handle.handleProgress({
      currentTime: 10,
      playableDuration: Number.NaN,
      seekableDuration: 60
    })
    expect(handle.bufferedEnd).equals(22)
    const error = { error: { code: -12660 } }
    handle.handleError(error)
    expect(handle.lastError).equals(error)
  })

  it("forgets the last source's telemetry readings on a new source, and its buffer on a reload", function () {
    const handle = new NativeVideoHandle(() => undefined)
    const { ref } = fakePlayer()
    handle.attach(ref)
    handle.source = 'https://media.example.test/a.m3u8'
    handle.engine = 'exoplayer'
    handle.handleBandwidth({ bitrate: 9_000_000 })
    handle.handleProgress({
      currentTime: 880,
      playableDuration: 900,
      seekableDuration: 900
    })
    handle.handleError({ error: { code: -1 } })
    handle.reload()
    expect(handle.bufferedEnd).equals(null)
    expect(handle.bandwidthEstimate).equals(9_000_000)
    handle.handleProgress({
      currentTime: 880,
      playableDuration: 900,
      seekableDuration: 900
    })
    handle.engine = 'avplayer'
    handle.handleBandwidth({ bitrate: 4_000_000 })
    handle.reset()
    expect(handle.bufferedEnd).equals(null)
    expect(handle.bandwidthEstimate).equals(null)
    expect(handle.streamBitrate).equals(null)
    expect(handle.lastError).equals(null)
  })

  it('starts a playing video again after a seek, which iOS leaves paused', async function () {
    const handle = new NativeVideoHandle(() => undefined)
    const { ref, calls } = fakePlayer()
    handle.attach(ref)
    await handle.play()
    handle.currentTime = 40
    handle.handleSeek(seeked(40))
    expect(calls).deep.equals(['seek 40', 'resume'])
    expect(handle.paused).equals(false)
  })

  it('says it is seeking from the seek it asks for until the player lands it', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const { ref } = fakePlayer()
    handle.attach(ref)
    expect(handle.seeking).equals(false)
    handle.currentTime = 40
    expect(handle.seeking).equals(true)
    handle.handleSeek(seeked(40))
    expect(handle.seeking).equals(false)
  })

  it('leaves a paused video paused after a seek', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const { ref, calls } = fakePlayer()
    handle.attach(ref)
    handle.currentTime = 40
    handle.handleSeek(seeked(40))
    expect(calls).deep.equals(['seek 40'])
    expect(handle.paused).equals(true)
  })

  it('takes no notice of a state change reported mid-seek', async function () {
    const handle = new NativeVideoHandle(() => undefined)
    const { ref } = fakePlayer()
    handle.attach(ref)
    await handle.play()
    const paused: string[] = []
    handle.addEventListener('pause', () => paused.push('pause'))
    handle.handlePlaybackState({
      isPlaying: false,
      isSeeking: true
    })
    expect(handle.paused).equals(false)
    expect(paused).deep.equals([])
  })

  it('follows the player when it really does pause', async function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    await handle.play()
    handle.handlePlaybackState({
      isPlaying: false,
      isSeeking: false
    })
    expect(handle.paused).equals(true)
  })

  it('keeps playing through a stall: a player that has run dry is waiting, not paused', async function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    await handle.play()
    handle.handleReadyForDisplay()
    const events: string[] = []
    handle.addEventListener('pause', () => events.push('pause'))
    handle.addEventListener('play', () => events.push('play'))
    // Android, at the end of what a live playlist holds: the state first,
    // then "not playing".
    handle.handleBuffer({ isBuffering: true })
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(handle.paused, 'still wants to play').equals(false)
    // More picture, and the player carries on by itself.
    handle.handleBuffer({ isBuffering: false })
    handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
    expect(handle.paused).equals(false)
    expect(events).deep.equals([])
    // Ready again, a "not playing" is a real pause once more.
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(handle.paused).equals(true)
    expect(events).deep.equals(['pause'])
  })

  it('takes back the pause Android reports just before it says it is buffering', async function () {
    let now = 0
    const handle = new NativeVideoHandle(
      () => undefined,
      () => now
    )
    handle.attach(fakePlayer().ref)
    await handle.play()
    handle.handleReadyForDisplay()
    const events: string[] = []
    handle.addEventListener('pause', () => events.push('pause'))
    handle.addEventListener('play', () => events.push('play'))
    // react-native-video on Android: "not playing" first, buffering after.
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    now += 20
    handle.handleBuffer({ isBuffering: true })
    expect(handle.paused, 'a stall, still meant to be playing').equals(false)
    expect(events).deep.equals(['pause', 'play'])
    handle.handleBuffer({ isBuffering: false })
    handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
    expect(handle.paused).equals(false)
    // A real pause, with a buffering report long after it, stays a pause.
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    now += 5000
    handle.handleBuffer({ isBuffering: true })
    expect(handle.paused).equals(true)
    // So does one the viewer asked for.
    handle.handleBuffer({ isBuffering: false })
    await handle.play()
    handle.pause()
    handle.handleBuffer({ isBuffering: true })
    expect(handle.paused).equals(true)
  })

  it('is paused once it has ended, even after running dry first', async function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    await handle.play()
    const events: string[] = []
    handle.addEventListener('pause', () => events.push('pause'))
    handle.handleBuffer({ isBuffering: true })
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    // The playlist is closed while it waits: it plays out and ends.
    handle.handleEnd()
    expect(handle.paused).equals(true)
    expect(events).deep.equals(['pause'])
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(events).deep.equals(['pause'])
    // And plays again when asked.
    await handle.play()
    expect(handle.paused).equals(false)
  })

  it('clears the source before handing it again on Android, which ignores the same source twice', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const { ref, calls } = fakePlayer()
    handle.attach(ref)
    handle.source = 'https://media.example.test/a/index.m3u8'
    handle.reload()
    expect(calls).deep.equals([
      'source https://media.example.test/a/index.m3u8'
    ])
    calls.length = 0
    handle.clearBeforeReload = true
    handle.reload()
    expect(calls).deep.equals([
      'clear',
      'source https://media.example.test/a/index.m3u8'
    ])
  })

  it('says it has a picture once the player is ready to show one', function () {
    const handle = new NativeVideoHandle(() => undefined)
    expect(handle.readyState).equals(0)
    handle.handleReadyForDisplay()
    expect(handle.readyState).equals(4)
    handle.reset()
    expect(handle.readyState).equals(0)
  })

  it('drops back while its player is buffering, and says when it has enough again', function () {
    const handle = new NativeVideoHandle(() => undefined)
    let canPlay = 0
    handle.addEventListener('canplay', () => {
      canPlay += 1
    })
    // Still opening: buffering says nothing about a picture it never had.
    handle.handleBuffer({ isBuffering: true })
    expect(handle.readyState).equals(0)
    handle.handleReadyForDisplay()
    expect(handle.readyState).equals(4)
    canPlay = 0
    handle.handleBuffer({ isBuffering: true })
    expect(handle.readyState).equals(2)
    handle.handleBuffer({ isBuffering: false })
    expect(handle.readyState).equals(4)
    expect(canPlay).equals(1)
    // Already ready: nothing to say again.
    handle.handleBuffer({ isBuffering: false })
    expect(canPlay).equals(1)
  })

  it('keeps the picture it has when the load is reported after it, as Android can', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    handle.handleReadyForDisplay()
    handle.handleLoad({
      currentTime: 104,
      duration: 0,
      naturalSize: { width: 1280, height: 720, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
    expect(handle.readyState).equals(4)
    // A reload is a fresh start: nothing in hand until it loads again.
    handle.source = 'https://media.example.test/a/index.m3u8'
    handle.reload()
    expect(handle.readyState).equals(0)
  })

  it('on Android, is ready once its loaded player says it holds enough, picture reported or not', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.readyOnBuffer = true
    let canPlay = 0
    handle.addEventListener('canplay', () => {
      canPlay += 1
    })
    handle.handleLoad({
      currentTime: 0,
      duration: 0,
      naturalSize: { width: 1280, height: 720, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
    expect(handle.readyState).equals(1)
    handle.handleBuffer({ isBuffering: false })
    expect(handle.readyState).equals(4)
    expect(canPlay).equals(1)
  })

  it('on iOS, waits for a picture however ready the player says it is', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.handleLoad({
      currentTime: 0,
      duration: 0,
      naturalSize: { width: 1280, height: 720, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
    handle.handleBuffer({ isBuffering: false })
    expect(handle.readyState).equals(1)
    handle.handleReadyForDisplay()
    expect(handle.readyState).equals(4)
  })

  it('on Android, starts from nothing loaded each time its player opens an item, and keeps what is reported before the load', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.readyOnBuffer = true
    const load = {
      currentTime: 0,
      duration: 0,
      naturalSize: { width: 1280, height: 720, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0]
    // ExoPlayer's order on every open: load start, first picture and
    // buffer-ready, then the load.
    const open = (): void => {
      handle.handleLoadStart()
      expect(handle.readyState).equals(0)
      handle.handleReadyForDisplay()
      handle.handleBuffer({ isBuffering: false })
      handle.handleLoad(load)
    }
    open()
    expect(handle.readyState).equals(4)
    // Opened again by the player itself, back from the background.
    open()
    expect(handle.readyState).equals(4)
    // A source the view builds afresh, which the player does not reopen.
    handle.sourceConfig = { uri: 'https://media.example.test/a/index.m3u8' }
    handle.sourceConfig = { uri: 'https://media.example.test/a/index.m3u8' }
    expect(handle.readyState).equals(4)
  })

  it('on iOS, takes no notice of a load start, nor of settings around the same address', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const first = { uri: 'https://media.example.test/a/index.m3u8' }
    handle.sourceConfig = first
    handle.handleReadyForDisplay()
    handle.handleLoadStart()
    handle.sourceConfig = { ...first, bufferConfig: { minBufferMs: 2000 } }
    expect(handle.readyState).equals(4)
  })

  it('on iOS, drops back to metadata when the same item is reported loaded again', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const load = {
      currentTime: 0,
      duration: 0,
      naturalSize: { width: 1280, height: 720, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0]
    handle.handleReadyForDisplay()
    handle.handleLoad(load)
    expect(handle.readyState).equals(4)
    // AVPlayer opening the item once more by itself: nothing drawn yet.
    handle.handleLoad(load)
    expect(handle.readyState).equals(1)
    // A new source's first load keeps a picture reported ahead of it again.
    handle.reset()
    handle.handleReadyForDisplay()
    handle.handleLoad(load)
    expect(handle.readyState).equals(4)
  })

  it('has ended once it plays to the end, until it is moved back', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    handle.handleLoad({
      currentTime: 0,
      duration: 600,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
    expect(handle.ended).equals(false)
    handle.handleEnd()
    expect(handle.ended).equals(true)
    handle.currentTime = 599.8
    expect(handle.ended).equals(true)
    handle.currentTime = 300
    expect(handle.ended).equals(false)
  })

  it('follows the player’s progress, except while a seek it asked for is in flight', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    const ticks: string[] = []
    handle.addEventListener('timeupdate', () => ticks.push('t'))
    handle.handleProgress({ currentTime: 12 } as unknown as Parameters<
      NativeVideoHandle['handleProgress']
    >[0])
    expect(handle.currentTime).equals(12)
    handle.currentTime = 100
    // A report from before the seek landed is not believed.
    handle.handleProgress({ currentTime: 13 } as unknown as Parameters<
      NativeVideoHandle['handleProgress']
    >[0])
    expect(handle.currentTime).equals(100)
    expect(ticks).length(2)
  })

  it('learns the picture’s shape from its tracks or its aspect, once', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const resized: string[] = []
    handle.addEventListener('resize', () => resized.push('r'))
    handle.handleVideoTracks({
      videoTracks: [{ selected: true, width: 1920, height: 1080 }]
    } as unknown as Parameters<NativeVideoHandle['handleVideoTracks']>[0])
    handle.handleAspectRatio({ width: 1920, height: 1080 })
    handle.handleAspectRatio({ width: 0, height: 0 })
    expect([handle.videoWidth, handle.videoHeight]).deep.equals([1920, 1080])
    expect(resized).length(1)
  })

  it('tells its player about sound and speed, and only on a change', function () {
    let changes = 0
    const handle = new NativeVideoHandle(() => {
      changes++
    })
    handle.muted = true
    handle.muted = true
    handle.playbackRate = 0.25
    handle.playbackRate = 0.25
    expect(handle.muted).equals(true)
    expect(handle.playbackRate).equals(0.25)
    expect(changes).equals(2)
  })

  it('hands its volume to the player as a prop, full until set, kept in range, and only on a change (U27)', function () {
    let changes = 0
    const handle = new NativeVideoHandle(() => {
      changes++
    })
    expect(handle.volume).equals(1)
    expect(handle.props.volume).equals(undefined)
    handle.volume = 0.2
    handle.volume = 0.2
    expect(handle.volume).equals(0.2)
    expect(handle.props.volume).equals(0.2)
    expect(changes).equals(1)
    handle.volume = 3
    expect(handle.volume).equals(1)
    handle.volume = -1
    expect(handle.volume).equals(0)
    handle.volume = Number.NaN
    expect(handle.volume).equals(1)
    expect(changes).equals(4)
  })

  it('hears each listener once when asked, and stops hearing one removed', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const heard: string[] = []
    const always = (): void => {
      heard.push('always')
    }
    handle.addEventListener('canplay', () => heard.push('once'), { once: true })
    handle.addEventListener('canplay', always)
    handle.handleReadyForDisplay()
    handle.removeEventListener('canplay', always)
    handle.handleReadyForDisplay()
    expect(heard).deep.equals(['once', 'always'])
  })

  it('says no pause for its own failure, whichever it reports first', async function () {
    let now = 0
    const handle = new NativeVideoHandle(
      () => undefined,
      () => now
    )
    handle.attach(fakePlayer().ref)
    handle.source = 'https://media.example.test/a/index.m3u8'
    await handle.play()
    handle.handleReadyForDisplay()
    const events: string[] = []
    handle.addEventListener('pause', () => events.push('pause'))
    handle.addEventListener('play', () => events.push('play'))
    const error = { error: { code: -1 } } as unknown as Parameters<
      NativeVideoHandle['handleError']
    >[0]
    // Media3: the error, then "not playing".
    handle.handleError(error)
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(events, 'nobody paused it').deep.equals([])
    expect(handle.paused, 'but it is not playing').equals(true)
    // A picture again, and a "not playing" is a pause once more.
    handle.handleReadyForDisplay()
    expect(handle.paused).equals(false)
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(events).deep.equals(['pause'])
    // The other way round: "not playing", then the error that caused it.
    await handle.play()
    events.length = 0
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    now += 20
    handle.handleError(error)
    expect(events, 'given back').deep.equals(['pause', 'play'])
    // A pause long before an error stays a pause.
    handle.handleReadyForDisplay()
    events.length = 0
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    now += 5000
    handle.handleError(error)
    expect(events).deep.equals(['pause'])
  })

  it('gives a stop back before the error is heard, so the recovery knows it is wanted', async function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    await handle.play()
    handle.handleReadyForDisplay()
    const heard: string[] = []
    handle.addEventListener('play', () => heard.push('play'))
    handle.onError = () => heard.push('error')
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    handle.handleError({ error: { code: -1 } })
    expect(heard).deep.equals(['play', 'error'])
  })

  it('says play when pressed while failed, and forgets a failure when reloaded, playing or given a new source', async function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    handle.source = 'https://media.example.test/a/index.m3u8'
    await handle.play()
    handle.handleReadyForDisplay()
    const events: string[] = []
    handle.addEventListener('play', () => events.push('play'))
    handle.addEventListener('pause', () => events.push('pause'))
    const error = { error: { code: -1 } }
    handle.handleError(error)
    // A press is passed on for the recovery.
    await handle.play()
    expect(events).deep.equals(['play'])
    // A reload is a fresh attempt, paused until it is played.
    handle.reload()
    expect(handle.paused).equals(true)
    await handle.play()
    expect(handle.paused).equals(false)
    expect(events).deep.equals(['play', 'play'])
    // Reporting that it plays clears it as a picture does.
    handle.handleError(error)
    handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(events).deep.equals(['play', 'play', 'pause'])
    // So does a new source.
    await handle.play()
    handle.handleError(error)
    handle.reset()
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    expect(events).deep.equals(['play', 'play', 'pause', 'play', 'pause'])
  })

  it('hands an error to whoever is watching for one', function () {
    const handle = new NativeVideoHandle(() => undefined)
    const errors: unknown[] = []
    handle.onError = error => errors.push(error)
    const error = { error: { code: -1 } } as unknown as Parameters<
      NativeVideoHandle['handleError']
    >[0]
    handle.handleError(error)
    expect(errors).deep.equals([error])
  })
})

/** A handle on a clock the test moves, showing a picture and playing. */
async function playing(): Promise<{
  handle: NativeVideoHandle
  advance: (ms: number) => void
}> {
  let now = 1000
  const handle = new NativeVideoHandle(
    () => undefined,
    () => now
  )
  handle.attach(fakePlayer().ref)
  handle.handleLoad({
    currentTime: 0,
    duration: 600,
    naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
  } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
  handle.handleReadyForDisplay()
  await handle.play()
  return {
    handle,
    advance: ms => {
      now += ms
    }
  }
}

function progress(handle: NativeVideoHandle, currentTime: number): void {
  handle.handleProgress({ currentTime } as unknown as Parameters<
    NativeVideoHandle['handleProgress']
  >[0])
}

describe('the native playhead between reports (U37)', function () {
  it('keeps the playhead where it was when Android starts opening the item again', async function () {
    const { handle, advance } = await playing()
    handle.readyOnBuffer = true
    progress(handle, 10)
    advance(500)
    expect(handle.currentTime).closeTo(10.5, 1e-9)
    handle.handleLoadStart()
    expect(handle.readyState).equals(0)
    expect(handle.currentTime).closeTo(10.5, 1e-9)
  })

  it('moves on at the rate it plays while playing', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(100)
    expect(handle.currentTime).closeTo(10.1, 1e-9)
    advance(140)
    expect(handle.currentTime).closeTo(10.24, 1e-9)
  })

  it('stands still while paused, from where the pause caught it', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(200)
    handle.pause()
    expect(handle.currentTime).closeTo(10.2, 1e-9)
    advance(500)
    expect(handle.currentTime).closeTo(10.2, 1e-9)
    // Played again, it carries on from there.
    await handle.play()
    advance(100)
    expect(handle.currentTime).closeTo(10.3, 1e-9)
  })

  it('moves a quarter as far at a quarter of the speed', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(200)
    handle.playbackRate = 0.25
    advance(200)
    expect(handle.currentTime).closeTo(10.25, 1e-9)
    handle.playbackRate = 1
    advance(100)
    expect(handle.currentTime).closeTo(10.35, 1e-9)
  })

  it('starts again from a seek, held there until the player gets there', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(200)
    handle.currentTime = 40
    advance(300)
    expect(handle.currentTime).equals(40)
    handle.handleSeek(seeked(40))
    expect(handle.currentTime).equals(40)
    advance(100)
    expect(handle.currentTime).closeTo(40.1, 1e-9)
  })

  it('starts again from each report, forwards or back', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(240)
    expect(handle.currentTime).closeTo(10.24, 1e-9)
    // The player was a little behind the clock: its word stands.
    progress(handle, 10.2)
    expect(handle.currentTime).closeTo(10.2, 1e-9)
    advance(50)
    expect(handle.currentTime).closeTo(10.25, 1e-9)
  })

  it('goes no further than a second past the last report, nor past the end', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(5000)
    expect(handle.currentTime).closeTo(10 + MAX_INTERPOLATION_MS / 1000, 1e-9)
    progress(handle, 599.5)
    advance(800)
    expect(handle.currentTime).equals(600)
  })

  it('stands still while it buffers, and after it ends', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(100)
    handle.handleBuffer({ isBuffering: true })
    advance(500)
    expect(handle.currentTime).closeTo(10.1, 1e-9)
    handle.handleBuffer({ isBuffering: false })
    advance(100)
    expect(handle.currentTime).closeTo(10.2, 1e-9)
    handle.handleEnd()
    advance(500)
    expect(handle.currentTime).closeTo(10.2, 1e-9)
  })

  it('stands still once the player has failed, until it shows a picture', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(100)
    handle.handleError({ error: { code: -1 } })
    advance(500)
    expect(handle.currentTime).closeTo(10.1, 1e-9)
    handle.handleReadyForDisplay()
    advance(100)
    expect(handle.currentTime).closeTo(10.2, 1e-9)
  })

  it('stands still once the player pauses itself, and when reloaded', async function () {
    const { handle, advance } = await playing()
    progress(handle, 10)
    advance(100)
    handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    advance(500)
    expect(handle.currentTime).closeTo(10.1, 1e-9)
    handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
    advance(100)
    expect(handle.currentTime).closeTo(10.2, 1e-9)
    handle.source = 'https://media.example.test/a/index.m3u8'
    handle.reload()
    advance(500)
    expect(handle.currentTime).closeTo(10.2, 1e-9)
  })
})

describe('NativeVideoHandle’s length on a live game', function () {
  const load = (handle: NativeVideoHandle, duration: number): void => {
    handle.handleLoad({
      currentTime: 0,
      duration,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
  }
  const progress = (
    handle: NativeVideoHandle,
    seekableDuration: number
  ): void => {
    handle.handleProgress({
      currentTime: 1200,
      seekableDuration
    } as unknown as Parameters<NativeVideoHandle['handleProgress']>[0])
  }

  it('grows with the footage it can reach, as a browser’s does, not held at its length when it opened', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    const heard: string[] = []
    handle.addEventListener('durationchange', () =>
      heard.push('durationchange')
    )
    // AVPlayer gives a live EVENT playlist's length on load, once.
    load(handle, 1237)
    progress(handle, 1249)
    expect(handle.duration).equals(1249)
    progress(handle, 1284)
    expect(handle.duration).equals(1284)
    expect(heard).deep.equals([
      'durationchange',
      'durationchange',
      'durationchange'
    ])
  })

  it('keeps a recording’s length, and a live one with none', function () {
    const recording = new NativeVideoHandle(() => undefined)
    recording.attach(fakePlayer().ref)
    load(recording, 600)
    progress(recording, 600)
    expect(recording.duration).equals(600)
    const live = new NativeVideoHandle(() => undefined)
    live.attach(fakePlayer().ref)
    // ExoPlayer's live stream: no length at all.
    load(live, 0)
    progress(live, 1284)
    expect(live.duration).equals(Number.POSITIVE_INFINITY)
  })
})

describe('NativeVideoHandle’s seekable end, for a resume that waits on it (U23)', function () {
  it('reports progress and a new length, and the newest footage it could seek to', function () {
    const handle = new NativeVideoHandle(() => undefined)
    handle.attach(fakePlayer().ref)
    const heard: string[] = []
    for (const name of ['progress', 'durationchange', 'timeupdate'] as const)
      handle.addEventListener(name, () => heard.push(name))
    expect(handle.seekableEnd).equals(null)
    handle.handleLoad({
      currentTime: 0,
      duration: 600,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
    expect(heard).deep.equals(['durationchange'])
    // The same length again is no change.
    handle.handleLoad({
      currentTime: 0,
      duration: 600,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
    expect(heard).deep.equals(['durationchange'])
    handle.handleProgress({
      currentTime: 3,
      seekableDuration: 64
    } as unknown as Parameters<NativeVideoHandle['handleProgress']>[0])
    expect(heard).deep.equals(['durationchange', 'progress', 'timeupdate'])
    expect(handle.seekableEnd).equals(64)
    expect(handle.liveEdge).equals(64)
  })
})

describe('NativeVideoHandle’s seekable end, from a player gone quiet', function () {
  it('says the end it last reported is old once the player has not reported for a while, as a paused iPhone does not', function () {
    let now = 1000
    const handle = new NativeVideoHandle(
      () => undefined,
      () => now
    )
    handle.attach(fakePlayer().ref)
    const report = (seekableDuration: number): void => {
      handle.handleProgress({
        currentTime: 3,
        seekableDuration
      } as unknown as Parameters<NativeVideoHandle['handleProgress']>[0])
    }
    // Nothing reported yet: nothing to be old.
    expect(handle.seekableQuiet).equals(false)
    report(92)
    expect(handle.seekableQuiet).equals(false)
    now += SEEKABLE_QUIET_MS
    expect(handle.seekableQuiet).equals(false)
    now += 1
    expect(handle.seekableQuiet).equals(true)
    // Still the end it last said: only the caller knows anything newer.
    expect(handle.seekableEnd).equals(92)
    report(160)
    expect(handle.seekableQuiet).equals(false)
    expect(handle.seekableEnd).equals(160)
    // A new source knows nothing yet.
    handle.reset()
    now += SEEKABLE_QUIET_MS * 2
    expect(handle.seekableQuiet).equals(false)
  })
})

describe('NativeVideoHandle opened at a moment', function () {
  const URI = 'https://media.example.test/a/index.m3u8'
  const SOURCE = {
    uri: URI,
    startPosition: 30_000,
    bufferConfig: { minBufferMs: 30_000, maxBufferMs: 30_000 }
  }

  /** A handle opened at `at` seconds on a still clock, with what it says. */
  function opened(at: number | null): {
    handle: NativeVideoHandle
    calls: string[]
    sources: unknown[]
    heard: string[]
  } {
    const handle = new NativeVideoHandle(
      () => undefined,
      () => 1000
    )
    const calls: string[] = []
    const sources: unknown[] = []
    handle.attach({
      seek: (to: number) => {
        calls.push(`seek ${to}`)
      },
      resume: () => {
        calls.push('resume')
      },
      setSource: (source?: unknown) => {
        calls.push(source == null ? 'clear' : 'source')
        sources.push(source)
      }
    } as unknown as VideoRef)
    const heard: string[] = []
    for (const type of [
      'seeking',
      'seeked',
      'ended',
      'pause',
      'emptied',
      'reopened',
      'loadedmetadata'
    ] as const) {
      handle.addEventListener(type, () => heard.push(type))
    }
    handle.source = URI
    handle.sourceConfig = SOURCE
    handle.opening = at
    handle.reset()
    heard.length = 0
    return { handle, calls, sources, heard }
  }

  function load(
    handle: NativeVideoHandle,
    currentTime: number,
    duration = 600
  ): void {
    handle.handleLoad({
      currentTime,
      duration,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
    } as unknown as Parameters<NativeVideoHandle['handleLoad']>[0])
  }

  it('reads the moment before it loads, and keeps it through a load reported at 0', function () {
    const { handle } = opened(30)
    expect(handle.currentTime).equals(30)
    load(handle, 0)
    expect(handle.currentTime).equals(30)
    load(handle, 30.02)
    expect(handle.currentTime).equals(30.02)
  })

  it('answers the first write to where it stands in place, with no seek', function () {
    const { handle, calls, heard } = opened(30)
    load(handle, 30)
    heard.length = 0
    handle.currentTime = 30.03
    expect(calls).deep.equals([])
    expect(handle.seeking).equals(false)
    expect(handle.currentTime).equals(30.03)
    expect(heard).deep.equals(['seeking', 'seeked'])
    // Claimed once: the next write near the moment is a seek.
    handle.currentTime = 30
    expect(calls).deep.equals(['seek 30'])
    expect(handle.seeking).equals(true)
  })

  it('seeks a first write elsewhere as before, and every write after it', function () {
    const { handle, calls } = opened(30)
    load(handle, 30)
    handle.currentTime = 50
    expect(calls).deep.equals(['seek 50'])
    handle.currentTime = 30
    expect(calls).deep.equals(['seek 50', 'seek 30'])
  })

  it('seeks every frame of a crawl after the first', function () {
    const { handle, calls } = opened(30)
    load(handle, 30)
    for (let frame = 0; frame < 10; frame += 1) {
      handle.currentTime = 30 - frame / 240
    }
    expect(calls.filter(call => call.startsWith('seek'))).length(9)
  })

  it('reloads from the start, the moment cleared, so the recovery seeks', function () {
    const { handle, calls, sources, heard } = opened(30)
    handle.clearBeforeReload = true
    handle.reload()
    expect(calls).deep.equals(['clear', 'source'])
    // Reopened, not emptied: the viewing carries on.
    expect(heard).to.include('reopened')
    expect(heard).not.to.include('emptied')
    expect(sources[1]).deep.equals({
      uri: URI,
      bufferConfig: SOURCE.bufferConfig
    })
    expect(sources[1]).not.have.property('startPosition')
    expect(handle.opening).equals(null)
    load(handle, 0)
    expect(handle.currentTime).equals(0)
    calls.length = 0
    handle.currentTime = 30
    expect(calls).deep.equals(['seek 30'])
  })

  it('keeps the moment through a remount of the same source', function () {
    const { handle } = opened(30)
    handle.currentTime = 50
    handle.attach(null)
    expect(handle.opening).equals(30)
    expect(handle.currentTime).equals(30)
  })

  it('holds at the file’s end, unpaused and unsaid, when the moment is past it', async function () {
    const { handle, calls, heard } = opened(120)
    await handle.play()
    load(handle, 100, 100)
    heard.length = 0
    handle.handleEnd()
    expect(handle.paused).equals(false)
    expect(handle.ended).equals(false)
    expect(heard).deep.equals([])
    expect(handle.currentTime).equals(100)
    expect(handle.opening).equals(null)
    // The restore, clamped to the file, lands on that end, which the player
    // may not report a second time: ended and paused here, with no seek.
    handle.currentTime = 100
    await Promise.resolve()
    expect(calls).deep.equals([])
    expect(handle.ended).equals(true)
    expect(handle.paused).equals(true)
    expect(heard).deep.equals(['seeking', 'seeked', 'ended', 'pause'])
    expect(handle.currentTime).equals(100)
  })

  it('ends a held end after the restore’s play, so it is left ended and paused', async function () {
    const { handle, heard } = opened(120)
    await handle.play()
    load(handle, 100, 100)
    handle.handleEnd()
    heard.length = 0
    // The restore writes the moment and plays on the same tick, as
    // GameScreen's land and apply do.
    handle.currentTime = 100
    await handle.play()
    await Promise.resolve()
    expect(handle.ended).equals(true)
    expect(handle.paused).equals(true)
    expect(heard[heard.length - 1]).equals('pause')
  })

  it('does not end a held end that a later write moved off', async function () {
    const { handle, calls } = opened(120)
    await handle.play()
    load(handle, 100, 100)
    handle.handleEnd()
    handle.currentTime = 100
    handle.currentTime = 80
    await Promise.resolve()
    expect(calls).deep.equals(['seek 80'])
    expect(handle.ended).equals(false)
    expect(handle.paused).equals(false)
  })

  it('seeks a restore short of a held end, which ends only when the player says', async function () {
    const { handle, calls, heard } = opened(120)
    await handle.play()
    load(handle, 100, 100)
    handle.handleEnd()
    heard.length = 0
    handle.currentTime = 80
    expect(calls).deep.equals(['seek 80'])
    expect(handle.ended).equals(false)
    expect(heard).deep.equals(['seeking'])
    // Held once: a later write to the end is an ordinary seek.
    handle.currentTime = 100
    expect(calls).deep.equals(['seek 80', 'seek 100'])
    expect(handle.ended).equals(false)
  })

  it('seeks the restore when the player has played on from the moment', async function () {
    const { handle, calls, heard } = opened(30)
    await handle.play()
    load(handle, 30)
    handle.handleProgress({
      currentTime: 31.2,
      playableDuration: 40,
      seekableDuration: 600
    })
    heard.length = 0
    handle.currentTime = 30
    expect(calls).deep.equals(['seek 30'])
    expect(handle.seeking).equals(true)
    expect(heard).deep.equals(['seeking'])
  })

  it('seeks the restore when the load says the player is at its start', function () {
    const { handle, calls } = opened(30)
    load(handle, 0)
    expect(handle.currentTime).equals(30)
    handle.currentTime = 30
    expect(calls).deep.equals(['seek 30'])
  })

  it('sends a write answered before the load once the load puts the player elsewhere', function () {
    const { handle, calls, heard } = opened(30)
    handle.currentTime = 30
    expect(calls).deep.equals([])
    heard.length = 0
    load(handle, 0)
    expect(calls).deep.equals(['seek 30'])
    expect(handle.currentTime).equals(30)
    expect(heard).deep.equals(['loadedmetadata', 'seeking'])
  })

  it('lets a write made on the load win over one answered before it', function () {
    const { handle, calls } = opened(30)
    handle.currentTime = 30
    expect(calls).deep.equals([])
    handle.addEventListener('loadedmetadata', () => {
      handle.currentTime = 45
    })
    load(handle, 0)
    expect(calls).deep.equals(['seek 45'])
    expect(handle.currentTime).equals(45)
  })

  it('keeps a write answered before the load that the load confirms', function () {
    const { handle, calls } = opened(30)
    handle.currentTime = 30
    load(handle, 30.01)
    expect(calls).deep.equals([])
    expect(handle.seeking).equals(false)
  })

  it('ends as before when it plays on from the moment with no write', async function () {
    const { handle, calls, heard } = opened(30)
    await handle.play()
    load(handle, 30, 40)
    handle.handleProgress({
      currentTime: 40,
      playableDuration: 40,
      seekableDuration: 40
    })
    heard.length = 0
    handle.handleEnd()
    expect(calls).deep.equals([])
    expect(handle.ended).equals(true)
    expect(handle.paused).equals(true)
    expect(heard).deep.equals(['ended', 'pause'])
  })

  it('still holds an end past the file when progress stays short of the moment', async function () {
    const { handle, heard } = opened(120)
    await handle.play()
    load(handle, 100, 100)
    handle.handleProgress({
      currentTime: 100,
      playableDuration: 100,
      seekableDuration: 100
    })
    heard.length = 0
    handle.handleEnd()
    expect(handle.ended).equals(false)
    expect(handle.paused).equals(false)
    expect(heard).deep.equals([])
  })

  it('ends as before once the moment is claimed', async function () {
    const { handle, heard } = opened(120)
    await handle.play()
    load(handle, 100, 100)
    handle.currentTime = 99
    heard.length = 0
    handle.handleEnd()
    expect(handle.ended).equals(true)
    expect(handle.paused).equals(true)
    expect(heard).deep.equals(['ended', 'pause'])
  })

  it('opens again from the start when it ends before any load, and says nothing', async function () {
    const { handle, calls, sources, heard } = opened(120)
    handle.clearBeforeReload = true
    await handle.play()
    heard.length = 0
    handle.handleEnd()
    expect(calls).deep.equals(['clear', 'source'])
    expect(sources[0]).equals(undefined)
    expect(sources[1]).deep.equals({
      uri: URI,
      bufferConfig: SOURCE.bufferConfig
    })
    expect(handle.paused).equals(false)
    expect(handle.ended).equals(false)
    expect(heard).deep.equals([])
    expect(handle.currentTime).equals(0)
    expect(handle.opening).equals(null)
    load(handle, 0, 100)
    expect(handle.currentTime).equals(0)
    expect(heard).deep.equals(['loadedmetadata'])
    handle.currentTime = 100
    expect(calls).deep.equals(['clear', 'source', 'seek 100'])
  })

  it('leaves a paused player paused when it opens again from the start', function () {
    const { handle, calls, heard } = opened(120)
    expect(handle.paused).equals(true)
    handle.handleEnd()
    expect(calls).deep.equals(['source'])
    expect(handle.paused).equals(true)
    expect(heard).deep.equals([])
  })

  it('takes a load at 0 for the start, and seeks every write, with no moment', function () {
    const { handle, calls, heard } = opened(null)
    load(handle, 0)
    expect(handle.currentTime).equals(0)
    handle.currentTime = 0.01
    expect(calls).deep.equals(['seek 0.01'])
    heard.length = 0
    handle.handleEnd()
    expect(handle.ended).equals(true)
    expect(heard).deep.equals(['ended'])
  })
})

/** The rules for the app leaving and coming back, on a clock the test turns. */
describe('NativeVideoHandle when the app leaves and comes back', function () {
  interface Away {
    handle: NativeVideoHandle
    calls: string[]
    heard: string[]
    turn: (ms: number) => void
    /** Only the time of day goes on, as it can while the phone sleeps. */
    sleep: (ms: number) => void
    /** The player says it plays, or has stopped. */
    says: (isPlaying: boolean, isSeeking?: boolean) => void
    /** The player reports where it is. */
    at: (sec: number) => void
    /** The picture runs on for `ms`, reported four times a second. */
    run: (ms: number) => void
    load: (sec: number) => void
    /** Leaves for the background, and the player says it stopped. */
    leave: () => void
  }

  const failure = { error: { code: 1718449215 } }

  /** A handle whose app is in front, its source not yet loaded. */
  function opening(): Away {
    let now = 100_000
    let slept = 0
    const handle = new NativeVideoHandle(
      () => undefined,
      () => now,
      () => now + slept
    )
    const { ref, calls } = fakePlayer()
    handle.attach(ref)
    handle.source = 'https://media.example.test/v1/index.m3u8'
    const heard: string[] = []
    for (const name of ['play', 'pause', 'playing'] as const)
      handle.addEventListener(name, () => heard.push(name))
    const turn = (ms: number): void => {
      now += ms
    }
    const says = (isPlaying: boolean, isSeeking = false): void => {
      handle.handlePlaybackState({ isPlaying, isSeeking })
    }
    let position = 0
    const at = (sec: number): void => {
      position = sec
      handle.handleProgress({
        currentTime: sec,
        playableDuration: sec + 10,
        seekableDuration: 0
      })
    }
    return {
      handle,
      calls,
      heard,
      turn,
      sleep: ms => {
        slept += ms
      },
      says,
      at,
      run: ms => {
        for (let ran = 0; ran < ms; ran += 250) {
          turn(250)
          at(position + 0.25)
        }
      },
      load: sec => {
        handle.handleLoad({
          currentTime: sec,
          duration: 0,
          naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
        } as unknown as Parameters<typeof handle.handleLoad>[0])
      },
      leave: () => {
        handle.appLeft(true)
        says(false)
      }
    }
  }

  /** The same, loaded and playing at 15 s, with nothing heard yet. */
  async function playing(): Promise<Away> {
    const away = opening()
    away.load(0)
    away.handle.handleReadyForDisplay()
    await away.handle.play()
    away.says(true)
    away.at(15)
    away.heard.length = 0
    return away
  }

  it('U1 plays on when the player stopped for the absence', async function () {
    const { handle, calls, heard, turn, leave } = await playing()
    leave()
    expect(handle.paused).equals(true)
    turn(4000)
    handle.appReturned()
    expect(heard).deep.equals(['pause', 'play'])
    expect(handle.paused).equals(false)
    expect(calls).deep.equals(['resume'])
  })

  it('U2 takes a stop reported just before the app leaves for the leaving, and an earlier one for a pause', async function () {
    for (const [before, paused] of [
      [LEAVE_REPORT_MS, false],
      [LEAVE_REPORT_MS + 1, true]
    ] as const) {
      const { handle, turn, says } = await playing()
      says(false)
      expect(handle.interrupted).equals(false)
      turn(before)
      handle.appLeft(true)
      expect(handle.interrupted).equals(!paused)
      turn(4000)
      handle.appReturned()
      expect(handle.paused).equals(paused)
    }
  })

  it('U3 leaves a picture paused before leaving paused, and tells the player nothing', async function () {
    const { handle, calls, heard, turn } = await playing()
    handle.pause()
    handle.appLeft(true)
    turn(4000)
    handle.appReturned()
    expect(handle.paused).equals(true)
    expect(heard).deep.equals(['pause'])
    expect(calls).deep.equals([])
  })

  it('U4 keeps a pause asked for during the absence, after the player’s own stop', async function () {
    const { handle, calls, leave } = await playing()
    leave()
    handle.pause()
    handle.appReturned()
    expect(handle.paused).equals(true)
    expect(calls).deep.equals([])
  })

  it('U5 leaves a picture that stopped in front paused, through a later absence too', async function () {
    const { handle, turn, says } = await playing()
    says(false)
    expect(handle.paused).equals(true)
    turn(60_000)
    handle.appLeft(true)
    turn(4000)
    handle.appReturned()
    expect(handle.paused).equals(true)
  })

  it('U6 starts a player whose stop was never taken for a pause', async function () {
    for (const seeking of [false, true]) {
      const { handle, calls, heard, says } = await playing()
      if (!seeking) handle.handleBuffer({ isBuffering: true })
      handle.appLeft(true)
      says(false, seeking)
      expect(handle.paused).equals(false)
      handle.appReturned()
      expect(heard).deep.equals([])
      expect(calls).deep.equals(['resume'])
    }
  })

  it('U7 takes inactive, background and active for one absence, timed from the first', async function () {
    const { handle, heard, turn, says } = await playing()
    handle.appLeft(false)
    const left = handle.leftOffSec
    turn(500)
    handle.appLeft(true)
    expect(handle.leftOffSec).equals(left)
    says(false)
    handle.appReturned()
    handle.appReturned()
    expect(heard).deep.equals(['pause', 'play'])
    handle.pause()
    heard.length = 0
    handle.appReturned()
    expect(heard).deep.equals([])
  })

  it('U8 says nothing for a picture that played on while the app was inactive', async function () {
    const { handle, heard, run } = await playing()
    handle.appLeft(false)
    run(3000)
    handle.appReturned()
    expect(heard).deep.equals([])
    expect(handle.paused).equals(false)
  })

  it('U9 stays ended after an end while away', async function () {
    const { handle, calls } = await playing()
    handle.appLeft(true)
    handle.handleEnd()
    handle.appReturned()
    expect(handle.ended).equals(true)
    expect(handle.paused).equals(true)
    expect(handle.interrupted).equals(false)
    expect(calls).deep.equals([])
  })

  it('U9 forgets the absence for a new source, and starts it on the return only if played', async function () {
    for (const played of [true, false]) {
      const { handle, leave } = await playing()
      leave()
      handle.reset()
      expect(handle.interrupted).equals(false)
      if (played) await handle.play()
      expect(handle.paused).equals(true)
      handle.appReturned()
      expect(handle.paused).equals(!played)
    }
  })

  it('U10 plays a picture reloaded while away', async function () {
    const { handle, heard } = await playing()
    handle.appLeft(true)
    handle.reload()
    expect(handle.paused).equals(true)
    handle.appReturned()
    expect(handle.paused).equals(false)
    expect(heard).deep.equals(['play'])
  })

  it('U11 leaves a stopped tile to its grid, and starts one that says it is playing', async function () {
    const stopped = await playing()
    stopped.handle.playsOnReturn = false
    stopped.leave()
    stopped.handle.appReturned()
    expect(stopped.handle.paused).equals(true)
    expect(stopped.calls).deep.equals([])

    const running = await playing()
    running.handle.playsOnReturn = false
    running.handle.appLeft(true)
    running.handle.appReturned()
    expect(running.calls).deep.equals(['resume'])
  })

  it('U12 starts the playhead from where it stopped, however long the absence', async function () {
    const { handle, turn, leave } = await playing()
    turn(200)
    leave()
    const stopped = handle.currentTime
    expect(stopped).closeTo(15.2, 1e-6)
    turn(3_600_000)
    handle.appReturned()
    expect(handle.currentTime).closeTo(stopped, 1e-6)
    turn(250)
    expect(handle.currentTime).closeTo(stopped + 0.25, 1e-6)
  })

  for (const order of ['before', 'around', 'after'] as const)
    it(`U15 plays on through Android’s own start and stop, reported ${order} the return`, async function () {
      const { handle, calls, heard, turn, says, leave } = await playing()
      leave()
      heard.length = 0
      turn(4000)
      if (order !== 'after') says(true)
      if (order === 'before') says(false)
      handle.appReturned()
      if (order === 'after') says(true)
      calls.length = 0
      if (order !== 'before') {
        turn(200)
        says(false)
        expect(calls).deep.equals(['resume'])
      }
      expect(heard.filter(name => name !== 'playing')).deep.equals(['play'])
      expect(handle.paused).equals(false)
    })

  it('U15 takes a stop later than the return’s own for a pause, and keeps a pause asked for within it', async function () {
    const late = await playing()
    late.leave()
    late.handle.appReturned()
    late.says(true)
    late.turn(RETURN_REPORT_MS + 1)
    late.says(false)
    expect(late.handle.paused).equals(true)
    expect(late.heard.at(-1)).equals('pause')

    const asked = await playing()
    asked.leave()
    asked.handle.appReturned()
    asked.says(true)
    asked.handle.pause()
    asked.says(false)
    expect(asked.handle.paused).equals(true)
  })

  it('U16 stops a player that starts by itself around the return, and says nothing of it', async function () {
    for (const tile of [false, true])
      for (const early of [false, true]) {
        const { handle, calls, heard, says, leave } = await playing()
        handle.playsOnReturn = !tile
        leave()
        if (!tile) handle.pause()
        heard.length = 0
        if (early) says(true)
        handle.appReturned()
        if (!early) says(true)
        expect(heard).deep.equals([])
        expect(handle.paused).equals(true)
        expect(handle.actuallyPlaying).equals(false)
        expect(calls).deep.equals(['pause'])
      }
  })

  it('U17 starts nothing out of sight, and plays it on the return', async function () {
    const { handle, calls, heard, leave } = await playing()
    leave()
    heard.length = 0
    await handle.play()
    expect(heard).deep.equals([])
    expect(calls).deep.equals([])
    expect(handle.paused).equals(true)
    handle.appReturned()
    expect(heard).deep.equals(['play'])

    const seeking = await playing()
    seeking.handle.appLeft(true)
    seeking.handle.currentTime = 40
    seeking.handle.handleSeek(seeked(40))
    expect(seeking.calls).deep.equals(['seek 40'])
    seeking.handle.appReturned()
    expect(seeking.calls).deep.equals(['seek 40', 'resume'])
  })

  it('U17 marks a paused picture played out of sight, holds a tile for its grid, and plays at once while only inactive', async function () {
    const asked = await playing()
    asked.handle.pause()
    asked.handle.appLeft(true)
    await asked.handle.play()
    expect(asked.handle.interrupted).equals(true)
    asked.handle.appReturned()
    expect(asked.handle.paused).equals(false)

    const tile = await playing()
    tile.handle.playsOnReturn = false
    tile.leave()
    await tile.handle.play()
    tile.handle.appReturned()
    expect(tile.handle.paused).equals(true)
    await tile.handle.play()
    expect(tile.handle.paused).equals(false)

    const inactive = await playing()
    inactive.handle.pause()
    inactive.handle.appLeft(false)
    await inactive.handle.play()
    expect(inactive.handle.paused).equals(false)
  })

  it('U18 marks a picture left playing until it is paused, ends or has a new source, and through a reload', async function () {
    for (const [end, kept] of [
      ['reload', true],
      ['pause', false],
      ['handleEnd', false],
      ['reset', false]
    ] as const) {
      const { handle, leave } = await playing()
      expect(handle.interrupted).equals(false)
      expect(handle.leftOffSec).equals(null)
      leave()
      expect(handle.interrupted).equals(true)
      expect(handle.leftOffSec).equals(15)
      handle[end]()
      expect(handle.interrupted, end).equals(kept)
      expect(handle.leftOffSec, end).equals(kept ? 15 : null)
    }
    const paused = await playing()
    paused.handle.pause()
    paused.handle.appLeft(true)
    expect(paused.handle.interrupted).equals(false)
  })

  it('U18 has no place for a picture left while opening, until it loads', async function () {
    const { handle, load } = opening()
    await handle.play()
    handle.appLeft(true)
    expect(handle.interrupted).equals(true)
    expect(handle.leftOffSec).equals(null)
    // A write before the load has no place to move yet.
    handle.currentTime = 5
    expect(handle.leftOffSec).equals(null)
    load(100)
    expect(handle.leftOffSec).equals(100)
  })

  it('U18 lets the mark go only once the picture has run on', async function () {
    const { handle, says, run, leave } = await playing()
    leave()
    handle.appReturned()
    says(true)
    run(RUN_ON_MS - 250)
    expect(handle.interrupted).equals(true)
    run(250)
    expect(handle.interrupted).equals(false)
    expect(handle.leftOffSec).equals(null)
  })

  /** Back from an absence, sought ten seconds back, past the return's window. */
  async function soughtAfterReturn(): Promise<Away> {
    const away = await playing()
    away.leave()
    away.handle.appReturned()
    away.says(true)
    away.handle.currentTime = 5
    away.handle.handleSeek(seeked(5))
    away.turn(RETURN_REPORT_MS + 1)
    away.heard.length = 0
    return away
  }

  it('U21 takes a stop in front after an absence for a pause, kept through the next one', async function () {
    const { handle, heard, turn, says } = await soughtAfterReturn()
    says(false)
    expect(heard).deep.equals(['pause'])
    expect(handle.interrupted).equals(false)
    turn(LEAVE_REPORT_MS + 1)
    handle.appLeft(true)
    turn(4000)
    handle.appReturned()
    expect(heard).deep.equals(['pause'])
    expect(handle.paused).equals(true)
  })

  it('U21 plays on after that stop when it was the leaving', async function () {
    const { handle, turn, says } = await soughtAfterReturn()
    says(false)
    turn(LEAVE_REPORT_MS)
    handle.appLeft(true)
    handle.appReturned()
    expect(handle.paused).equals(false)
  })

  it('U21 gives the mark back with a stop that was a stall or a failure', async function () {
    const stalled = await soughtAfterReturn()
    stalled.says(false)
    stalled.handle.handleBuffer({ isBuffering: true })
    expect(stalled.handle.props.paused).equals(false)
    expect(stalled.handle.interrupted).equals(true)

    const failed = await soughtAfterReturn()
    failed.says(false)
    let atError: boolean | null = null
    failed.handle.onError = () => {
      atError = failed.handle.interrupted
    }
    failed.handle.handleError(failure)
    expect(atError).equals(true)
    expect(failed.handle.props.paused).equals(false)
    expect(failed.handle.paused).equals(true)

    const left = await soughtAfterReturn()
    left.says(false)
    left.handle.appLeft(true)
    left.handle.handleBuffer({ isBuffering: true })
    expect(left.handle.interrupted).equals(true)
    expect(left.handle.props.paused).equals(true)
    expect(left.heard).deep.equals(['pause'])
    left.handle.appReturned()
    expect(left.heard).deep.equals(['pause', 'play'])
    // Sought to 5 s, and a second played since.
    expect(left.handle.currentTime).equals(6)
  })

  it('U39 starts nothing out of sight when the leaving’s stop turns out a stall or a failure, and plays it once on the return', async function () {
    for (const failed of [false, true]) {
      const { handle, heard, calls, turn, leave } = await playing()
      leave()
      turn(500)
      if (failed) handle.handleError(failure)
      else handle.handleBuffer({ isBuffering: true })
      expect(handle.props.paused).equals(true)
      expect(handle.interrupted).equals(true)
      expect(heard).deep.equals(['pause'])
      expect(calls).deep.equals([])
      turn(4000)
      handle.appReturned()
      expect(heard).deep.equals(['pause', 'play'])
      expect(handle.props.paused).equals(false)
      expect(handle.leftOffSec).equals(15)
      expect(handle.currentTime).equals(15)
    }
  })

  it('U39 gives a stall on another screen back while the app is away', async function () {
    const { handle, heard, says } = await playing()
    handle.external = true
    handle.appLeft(true)
    says(false)
    handle.handleBuffer({ isBuffering: true })
    expect(handle.props.paused).equals(false)
    expect(heard).deep.equals(['pause', 'play'])
  })

  describe('U44 the audio route is lost with the picture in sight', function () {
    it('stays paused, whichever is said first, and through a later absence', async function () {
      for (const routeFirst of [true, false]) {
        const { handle, heard, turn, says } = await playing()
        handle.appLeft(false)
        turn(2000)
        if (routeFirst) handle.handleAudioBecomingNoisy()
        else says(false)
        turn(ROUTE_REPORT_MS)
        if (routeFirst) says(false)
        else handle.handleAudioBecomingNoisy()
        expect(heard).deep.equals(['pause'])
        expect(handle.interrupted).equals(false)
        turn(100)
        handle.appReturned()
        expect(handle.paused).equals(true)
        handle.appLeft(true)
        turn(10_000)
        handle.appReturned()
        expect(handle.paused).equals(true)
        expect(heard).deep.equals(['pause'])
      }
    })

    it('stays paused when the stop is said just after Control Center closes', async function () {
      const { handle, heard, turn, says } = await playing()
      handle.appLeft(false)
      handle.handleAudioBecomingNoisy()
      handle.appReturned()
      turn(50)
      says(false)
      expect(handle.paused).equals(true)
      expect(heard).deep.equals(['pause'])
    })

    it('plays on after a stop with the route kept, as for music started there, or lost long before', async function () {
      for (const lost of [false, true]) {
        const { handle, turn, says } = await playing()
        handle.appLeft(false)
        if (lost) handle.handleAudioBecomingNoisy()
        turn(ROUTE_REPORT_MS + 1)
        says(false)
        expect(handle.interrupted).equals(true)
        handle.appReturned()
        expect(handle.paused).equals(false)
      }
    })

    it('changes nothing out of sight, on another screen or on Android', async function () {
      const away = await playing()
      away.handle.appLeft(false)
      away.handle.handleAudioBecomingNoisy()
      away.leave()
      away.handle.handleAudioBecomingNoisy()
      expect(away.handle.interrupted).equals(true)
      away.handle.appReturned()
      expect(away.handle.paused).equals(false)

      const screen = await playing()
      screen.handle.external = true
      screen.handle.appLeft(false)
      screen.handle.handleAudioBecomingNoisy()
      expect(screen.handle.paused).equals(false)

      const android = await playing()
      android.handle.engine = 'exoplayer'
      android.handle.handleAudioBecomingNoisy()
      android.says(false)
      android.handle.handleBuffer({ isBuffering: true })
      expect(android.handle.paused, 'a stall').equals(false)
    })

    it('plays on when it went with the other screen in Control Center, whichever is said first', async function () {
      const said = {
        route: ({ handle }: Away) => {
          handle.handleAudioBecomingNoisy()
        },
        screen: ({ handle }: Away) => {
          handle.external = false
        },
        stop: ({ says }: Away) => {
          says(false)
        }
      }
      const orders: Array<Array<keyof typeof said>> = [
        ['route', 'screen', 'stop'],
        ['screen', 'route', 'stop'],
        ['screen', 'stop', 'route'],
        ['route', 'stop', 'screen'],
        ['stop', 'screen', 'route']
      ]
      for (const order of orders) {
        const away = await playing()
        away.handle.external = true
        away.handle.appLeft(false)
        away.turn(2000)
        for (const event of order) {
          said[event](away)
          away.turn(100)
        }
        expect(away.handle.interrupted, order.join()).equals(true)
        away.handle.appReturned()
        expect(away.handle.paused, order.join()).equals(false)
      }
    })

    it('stays paused when headphones are lost after the other screen had gone', async function () {
      const { handle, turn, says } = await playing()
      handle.external = true
      handle.appLeft(false)
      handle.external = false
      turn(ROUTE_REPORT_MS + 1)
      handle.handleAudioBecomingNoisy()
      says(false)
      expect(handle.interrupted).equals(false)
      handle.appReturned()
      expect(handle.paused).equals(true)
    })

    it('stays paused when it is lost in front just before the app is left', async function () {
      const orders: Array<(away: Away) => void> = [
        ({ handle, says }) => {
          handle.handleAudioBecomingNoisy()
          says(false)
          handle.appLeft(false)
        },
        ({ handle, says }) => {
          handle.handleAudioBecomingNoisy()
          handle.appLeft(false)
          says(false)
        },
        ({ handle, says }) => {
          says(false)
          handle.appLeft(false)
          handle.handleAudioBecomingNoisy()
        }
      ]
      for (const order of orders) {
        const away = await playing()
        order(away)
        expect(away.handle.interrupted).equals(false)
        away.handle.appLeft(true)
        away.turn(4000)
        away.handle.appReturned()
        expect(away.handle.paused).equals(true)
        expect(away.heard).deep.equals(['pause'])
      }
    })

    it('stays paused when it is said after the return has played the stop on', async function () {
      for (const stopFirst of [true, false]) {
        const { handle, heard, turn, says } = await playing()
        handle.appLeft(false)
        turn(2000)
        if (stopFirst) says(false)
        handle.appReturned()
        turn(50)
        if (!stopFirst) says(false)
        expect(handle.paused, 'played on').equals(false)
        turn(50)
        handle.handleAudioBecomingNoisy()
        expect(handle.paused).equals(true)
        expect(heard.at(-1)).equals('pause')
        // The return's own start, said late, starts nothing.
        says(true)
        expect(handle.paused).equals(true)
      }
    })

    it('stays paused when the picture was stalled or in mid-seek, and is not given back as a stall', async function () {
      for (const routeFirst of [true, false]) {
        for (const seeking of [true, false]) {
          const { handle, calls, heard, turn, says } = await playing()
          handle.appLeft(false)
          if (!seeking) handle.handleBuffer({ isBuffering: true })
          turn(1000)
          if (routeFirst) handle.handleAudioBecomingNoisy()
          says(false, seeking)
          if (!routeFirst) handle.handleAudioBecomingNoisy()
          handle.handleBuffer({ isBuffering: true })
          expect(handle.paused).equals(true)
          expect(handle.interrupted).equals(false)
          handle.appReturned()
          expect(handle.paused).equals(true)
          expect(heard).deep.equals(['pause'])
          expect(calls).deep.equals([])
        }
      }
    })
  })

  describe('U38 a picture paused around an absence keeps its place', function () {
    const seeksIn = (calls: string[]): string[] =>
      calls.filter(call => call.startsWith('seek'))

    /** Paused at 60 s, then left. */
    async function pausedAt60(): Promise<Away> {
      const away = await playing()
      away.at(60)
      away.handle.pause()
      away.handle.appLeft(true)
      away.turn(90_000)
      return away
    }

    it('when the player that fails on the return first reports somewhere else', async function () {
      const { handle, heard, at } = await pausedAt60()
      handle.appReturned()
      at(88)
      expect(handle.currentTime).equals(60)
      handle.handleError(failure)
      at(88)
      expect(handle.currentTime).equals(60)
      expect(handle.interrupted).equals(false)
      expect(handle.leftOffSec).equals(null)
      expect(handle.paused).equals(true)
      expect(heard).deep.equals(['pause'])
    })

    it('says that place while it is paused, moved by a seek, and none once it plays or for any other picture', async function () {
      const { handle, at } = await pausedAt60()
      handle.appReturned()
      at(88)
      handle.handleError(failure)
      expect(handle.pausedPlaceSec).equals(60)
      handle.currentTime = 40
      expect(handle.pausedPlaceSec).equals(40)
      await handle.play()
      expect(handle.pausedPlaceSec).equals(null)

      const away = await playing()
      away.at(60)
      away.leave()
      expect(away.handle.pausedPlaceSec, 'taken by the absence').equals(null)
      away.at(88)
      away.handle.pause()
      expect(away.handle.pausedPlaceSec, 'paused while away').equals(60)
      away.handle.reset()
      expect(away.handle.pausedPlaceSec, 'a new source').equals(null)

      const front = await playing()
      expect(front.handle.pausedPlaceSec).equals(null)
      front.handle.pause()
      expect(front.handle.pausedPlaceSec, 'no absence').equals(null)

      const early = opening()
      early.handle.appLeft(true)
      early.handle.appReturned()
      expect(early.handle.pausedPlaceSec, 'left while opening').equals(null)
    })

    it('when it is paused while the app is away, before or after the player lost it', async function () {
      for (const jumped of [false, true]) {
        const { handle, at, leave } = await playing()
        at(60)
        leave()
        if (jumped) at(88)
        handle.pause()
        at(88)
        handle.appReturned()
        at(88)
        expect(handle.currentTime).equals(60)
        expect(handle.interrupted).equals(false)
        expect(handle.paused).equals(true)
      }
    })

    it('takes a report near it for where it stands, Android’s next frame too, and plays on without a seek', async function () {
      for (const near of [60, 60 + 1 / 30, 60.4]) {
        const { handle, calls, at } = await pausedAt60()
        handle.appReturned()
        at(near)
        expect(handle.currentTime).equals(near)
        await handle.play()
        expect(handle.paused).equals(false)
        expect(seeksIn(calls)).deep.equals([])
      }
    })

    it('sends a player that moved without failing back there when it is played', async function () {
      for (const byPlayer of [false, true]) {
        const { handle, calls, at, says, turn } = await pausedAt60()
        handle.appReturned()
        turn(RETURN_REPORT_MS + 1)
        at(88)
        expect(seeksIn(calls), 'not while it is paused').deep.equals([])
        if (byPlayer) says(true)
        else await handle.play()
        expect(handle.paused).equals(false)
        expect(seeksIn(calls)).deep.equals(['seek 60'])
        expect(handle.currentTime).equals(60)
        handle.handleSeek(seeked(60))
        at(60.25)
        expect(handle.currentTime).equals(60.25)
      }
    })

    it('sends it back after a pause while away found it moved', async function () {
      const { handle, calls, at, leave } = await playing()
      at(60)
      leave()
      at(88)
      handle.pause()
      handle.appReturned()
      await handle.play()
      expect(seeksIn(calls)).deep.equals(['seek 60'])
    })

    it('plays from the oldest footage left when the place is gone', async function () {
      const { handle, at } = await pausedAt60()
      handle.appReturned()
      at(95)
      await handle.play()
      // The player can go no further back than its window's start.
      handle.handleSeek({ currentTime: 95, seekTime: 60 })
      at(95.25)
      expect(handle.currentTime).equals(95.25)
      expect(handle.paused).equals(false)
    })

    it('when it is paused just after the return, before or after the player lost it, until it plays', async function () {
      for (const jumped of [false, true]) {
        const { handle, calls, at, says, leave, turn } = await playing()
        at(60)
        leave()
        turn(90_000)
        handle.appReturned()
        says(true)
        if (jumped) at(88)
        handle.pause()
        at(88)
        handle.handleError(failure)
        expect(handle.leftOffSec).equals(null)
        expect(handle.currentTime).equals(60)
        expect(handle.paused).equals(true)
        expect(seeksIn(calls)).deep.equals([])
      }
    })

    it('keeps it through a second pause', async function () {
      const { handle, at } = await pausedAt60()
      handle.appReturned()
      handle.pause()
      at(88)
      expect(handle.currentTime).equals(60)
    })

    it('takes the player’s word again from a load on', async function () {
      const { handle, calls, load, at } = await pausedAt60()
      handle.appReturned()
      at(88)
      load(40)
      expect(handle.currentTime).equals(40)
      at(40.5)
      expect(handle.currentTime).equals(40.5)
      await handle.play()
      expect(seeksIn(calls)).deep.equals([])
    })

    it('moves it with a seek made while its reload opens, wherever the load stands', async function () {
      for (const reported of [true, false]) {
        const { handle, calls, load, at } = await pausedAt60()
        handle.appReturned()
        at(88)
        handle.handleError(failure)
        handle.reload()
        handle.currentTime = 30
        // The seek that waited is sent, and has yet to land.
        load(95)
        expect(handle.currentTime).equals(30)
        expect(handle.pausedPlaceSec).equals(30)
        at(95)
        expect(handle.currentTime, 'still where it opened').equals(30)
        if (reported) {
          handle.handleSeek(seeked(30))
          at(30)
        }
        await handle.play()
        expect(handle.currentTime).equals(30)
        expect(seeksIn(calls)).deep.equals(
          // One that never said it got there is sent again.
          reported ? ['seek 30'] : ['seek 30', 'seek 30']
        )
        handle.handleSeek(seeked(30))
        at(30.25)
        expect(handle.currentTime).equals(30.25)
      }
    })

    it('moves it with a seek', async function () {
      const { handle, calls, at } = await pausedAt60()
      handle.appReturned()
      at(88)
      handle.currentTime = 30
      handle.handleSeek(seeked(30))
      at(30.2)
      expect(handle.currentTime).equals(30.2)
      await handle.play()
      expect(seeksIn(calls), 'the viewer’s own alone').deep.equals(['seek 30'])
    })

    it('ends it with a play, by the viewer or by the player itself', async function () {
      for (const byPlayer of [false, true]) {
        const { handle, at, says, turn } = await pausedAt60()
        handle.appReturned()
        turn(RETURN_REPORT_MS + 1)
        if (byPlayer) says(true)
        else await handle.play()
        at(88)
        expect(handle.currentTime).equals(88)
        // And a pause in front is an ordinary one again.
        handle.pause()
        at(95)
        expect(handle.currentTime).equals(95)
      }
    })

    it('ends it with a new source and with the end', async function () {
      const fresh = await pausedAt60()
      fresh.handle.reset()
      fresh.load(0)
      fresh.at(88)
      expect(fresh.handle.currentTime).equals(88)

      const ended = await pausedAt60()
      ended.handle.handleEnd()
      ended.at(88)
      expect(ended.handle.currentTime).equals(88)
    })

    it('has none before the source has loaded, nor on another screen', async function () {
      const early = opening()
      early.handle.appLeft(true)
      early.handle.appReturned()
      early.at(88)
      expect(early.handle.currentTime).equals(88)

      const { handle, at } = await playing()
      handle.external = true
      handle.pause()
      handle.appLeft(true)
      at(88)
      expect(handle.currentTime).equals(88)
      handle.pause()
      at(120)
      expect(handle.currentTime).equals(120)
    })
  })

  it('U22 takes nothing from a picture on another screen', async function () {
    const { handle, calls, heard, says } = await playing()
    handle.external = true
    handle.appLeft(true)
    expect(handle.interrupted).equals(false)
    // The recovery starts the other screen again after a reload.
    handle.reload()
    await handle.play()
    expect(heard).deep.equals(['play'])
    expect(handle.paused).equals(false)
    handle.currentTime = 40
    handle.handleSeek(seeked(40))
    expect(calls.at(-1)).equals('resume')
    // Paused, played and paused again at the other screen.
    says(false)
    expect(handle.paused).equals(true)
    says(true)
    expect(handle.paused).equals(false)
    says(false)
    expect(handle.interrupted).equals(false)
    handle.appReturned()
    expect(handle.paused).equals(true)
  })

  it('U22 plays the picture on the phone when the other screen went while away', async function () {
    for (const stopped of [false, true]) {
      const { handle, turn, says } = await playing()
      handle.external = true
      expect(handle.external).equals(true)
      handle.appLeft(true)
      turn(60_000)
      if (stopped) says(false)
      turn(LEAVE_REPORT_MS)
      handle.external = false
      expect(handle.interrupted).equals(true)
      if (!stopped) says(false)
      handle.appReturned()
      expect(handle.paused).equals(false)
    }
    const removed = await playing()
    removed.handle.external = true
    removed.handle.attach(null)
    expect(removed.handle.external).equals(false)
  })

  it('U24 takes the place along with a picture that plays on while inactive', async function () {
    const { handle, run } = await playing()
    handle.appLeft(false)
    run(10_000)
    expect(handle.leftOffSec).equals(25)
    handle.appReturned()
    run(RUN_ON_MS - 250)
    expect(handle.leftOffSec).equals(27.75)
    run(250)
    expect(handle.interrupted).equals(false)
  })

  it('U24 leaves the place where the picture stopped when the stop is said after the return', async function () {
    const { handle, heard, turn, says, run } = await playing()
    handle.appLeft(false)
    run(10_000)
    turn(200)
    handle.appReturned()
    says(false)
    expect(heard).deep.equals([])
    expect(handle.leftOffSec).equals(25)
  })

  for (const said of [true, false])
    it(`U24 leaves the place alone when the player reports itself elsewhere, its stop ${said ? 'said' : 'never said'}`, async function () {
      const { handle, turn, says, at, run } = await playing()
      handle.appLeft(true)
      if (said) says(false)
      turn(90_000)
      handle.appReturned()
      says(true)
      turn(500)
      at(28)
      expect(handle.leftOffSec).equals(15)
      run(RUN_ON_MS - 250)
      expect(handle.leftOffSec).equals(15)
      run(250)
      expect(handle.interrupted).equals(false)
    })

  /** Playing at 15 s, left 0.6 s after that report: the place is 15.6 s. */
  async function leftAhead(background: boolean): Promise<Away> {
    const away = await playing()
    away.turn(600)
    if (background) away.leave()
    else away.handle.appLeft(false)
    expect(away.handle.leftOffSec).equals(15.6)
    return away
  }

  it('U24 takes a first report a little behind the place for the place, and leaves a healthy picture where a pause finds it', async function () {
    const back = await leftAhead(true)
    back.turn(90_000)
    back.handle.appReturned()
    back.says(true)
    back.at(15.25)
    expect(back.handle.leftOffSec).equals(15.25)
    back.run(1500)

    const under = await leftAhead(false)
    under.at(15.25)
    under.run(10_000)
    under.handle.appReturned()

    for (const [{ handle, calls }, sec] of [
      [back, 16.75],
      [under, 25.25]
    ] as const) {
      expect(handle.leftOffSec).equals(sec)
      handle.pause()
      expect(handle.currentTime).equals(sec)
      await handle.play()
      expect(handle.currentTime).equals(sec)
      expect(calls.filter(call => call.startsWith('seek'))).deep.equals([])
    }
  })

  it('U24 takes no report further behind for the place, nor a later one that falls back', async function () {
    const far = await leftAhead(true)
    far.handle.appReturned()
    far.says(true)
    far.at(14)
    expect(far.handle.leftOffSec).equals(15.6)

    const later = await leftAhead(true)
    later.handle.appReturned()
    later.says(true)
    later.at(15.25)
    later.at(14.75)
    expect(later.handle.leftOffSec).equals(15.25)
  })

  it('U24 moves the place to any moment written, and lets it go once it plays on from there', async function () {
    const { handle, says, at, run, leave } = await playing()
    leave()
    handle.appReturned()
    says(true)
    at(28)
    handle.currentTime = 120
    expect(handle.leftOffSec).equals(120)
    handle.handleSeek(seeked(120))
    at(120)
    run(RUN_ON_MS - 250)
    expect(handle.leftOffSec).equals(122.75)
    run(250)
    expect(handle.interrupted).equals(false)
  })

  it('U24 counts no report while a seek is pending, nor a picture standing still', async function () {
    const { handle, turn, says, at, leave } = await playing()
    leave()
    handle.appReturned()
    says(true)
    // Just behind the place, as a held picture is redrawn.
    at(14.95)
    expect(handle.leftOffSec).equals(14.95)
    for (let report = 0; report < 40; report++) {
      turn(250)
      at(14.95)
    }
    expect(handle.leftOffSec).equals(14.95)
    handle.currentTime = 40
    at(15.2)
    expect(handle.leftOffSec).equals(40)
  })

  it('U24 gives an error the place from before the player lost it', async function () {
    const { handle, turn, says, at, leave } = await playing()
    leave()
    handle.appReturned()
    says(true)
    turn(RETURN_REPORT_MS + 1)
    at(16)
    says(false)
    turn(100)
    at(28)
    expect(handle.leftOffSec).equals(null)
    let place: number | null = null
    handle.onError = () => {
      place = handle.leftOffSec
    }
    handle.handleError(failure)
    expect(handle.currentTime).equals(28)
    expect(place).equals(16)
  })

  it('U24 moves a cleared mark with a seek made before its stop is given back', async function () {
    const { handle, says } = await soughtAfterReturn()
    says(false)
    handle.currentTime = 50
    handle.handleBuffer({ isBuffering: true })
    expect(handle.leftOffSec).equals(50)
  })

  describe('and a paused picture has none (U41)', function () {
    const real = { setTimeout, clearTimeout }
    let timers: Array<{ run: () => void; ms: number; setAt: number }> = []
    /** How long `pass` has let go by. */
    let passed = 0

    beforeEach(function () {
      timers = []
      passed = 0
      globalThis.setTimeout = ((run: () => void, ms: number) => {
        const timer = { run, ms, setAt: passed }
        timers.push(timer)
        return timer
      }) as unknown as typeof setTimeout
      globalThis.clearTimeout = (timer: unknown) => {
        timers = timers.filter(one => one !== timer)
      }
    })

    afterEach(function () {
      Object.assign(globalThis, real)
    })

    /** Its timer runs, if it is still there. */
    const waited = (): void => {
      for (const { run, ms } of timers.splice(0)) {
        expect(ms).equals(PAUSED_UNSEEN_MS)
        run()
      }
    }

    /** Time passes, and a timer runs once it is due, not before. */
    const pass = (turn: (ms: number) => void, ms: number): void => {
      turn(ms)
      passed += ms
      const due = timers.filter(one => one.setAt + one.ms <= passed)
      timers = timers.filter(one => !due.includes(one))
      for (const { run } of due) run()
    }

    /** Paused at 15 s with somebody to tell. */
    async function paused(): Promise<Away & { told: boolean[] }> {
      const away = await playing()
      const told: boolean[] = []
      away.handle.onUnseen = stands => {
        told.push(stands)
      }
      away.handle.pause()
      away.says(false)
      away.heard.length = 0
      return { ...away, told }
    }

    it('says so once, with the place it stands at, and stays paused', async function () {
      const { handle, told, heard, turn } = await paused()
      handle.appLeft(false)
      handle.appLeft(true)
      handle.handleReadyForDisplay()
      turn(90_000)
      handle.appReturned()
      expect(timers).has.length(1)
      waited()
      waited()
      expect(told).deep.equals([true])
      expect(handle.paused).equals(true)
      expect(handle.currentTime).equals(15)
      expect(heard).does.not.include('play')
    })

    it('is given two seconds, and no less', async function () {
      expect(PAUSED_UNSEEN_MS).equals(2000)
      const black = await paused()
      black.handle.appLeft(true)
      black.turn(90_000)
      black.handle.appReturned()
      pass(black.turn, 1999)
      expect(black.told).deep.equals([])
      pass(black.turn, 1)
      expect(black.told).deep.equals([true])

      const late = await paused()
      late.handle.appLeft(true)
      late.turn(90_000)
      late.handle.appReturned()
      pass(late.turn, 1999)
      late.handle.handleReadyForDisplay()
      pass(late.turn, 60_000)
      expect(late.told).deep.equals([])
    })

    it('says nothing of the slowest healthy return and the slowest failure measured of a paused picture', async function () {
      const healthy = await paused()
      healthy.handle.appLeft(true)
      healthy.turn(10_000)
      healthy.handle.appReturned()
      pass(healthy.turn, 1220)
      healthy.handle.handleReadyForDisplay()
      pass(healthy.turn, 60_000)
      expect(healthy.told).deep.equals([])

      const failed = await paused()
      failed.handle.appLeft(true)
      failed.turn(95_000)
      failed.handle.appReturned()
      pass(failed.turn, 520)
      failed.handle.handleError(failure)
      pass(failed.turn, 1020)
      failed.handle.handleLoadStart()
      pass(failed.turn, 60_000)
      expect(failed.told).deep.equals([])
    })

    it('waits afresh after another absence', async function () {
      const { handle, told, turn } = await paused()
      for (let time = 0; time < 2; time++) {
        handle.appLeft(true)
        turn(90_000)
        handle.appReturned()
      }
      expect(timers).has.length(1)
      waited()
      expect(told).deep.equals([true])
    })

    it('is settled by a picture, a play, a seek, an error, a load, another absence, another screen or the player’s end', async function () {
      const settles: Record<string, (handle: NativeVideoHandle) => void> = {
        picture: handle => {
          handle.handleReadyForDisplay()
        },
        play: handle => {
          handle.play().catch(() => undefined)
        },
        seek: handle => {
          handle.currentTime = 5
        },
        error: handle => {
          handle.handleError(failure)
        },
        load: handle => {
          handle.handleLoadStart()
        },
        reload: handle => {
          handle.source = 'https://media.example.test/live.m3u8'
          handle.reload()
        },
        absence: handle => {
          handle.appLeft(false)
        },
        screen: handle => {
          handle.external = true
        },
        end: handle => {
          handle.attach(null)
        }
      }
      for (const [name, settle] of Object.entries(settles)) {
        const { handle, told, turn } = await paused()
        handle.appLeft(true)
        turn(90_000)
        handle.appReturned()
        expect(timers, name).has.length(1)
        settle(handle)
        expect(timers, name).has.length(0)
        expect(told, name).deep.equals([])
      }
    })

    it('is not waited for when AVPlayer says it has one just before the app is back', async function () {
      const { handle, turn } = await paused()
      handle.appLeft(true)
      turn(90_000)
      handle.handleReadyForDisplay()
      turn(200)
      handle.appReturned()
      expect(timers).has.length(0)
    })

    it('is waited for when the last word before the return was that the picture went', async function () {
      const { handle, turn } = await paused()
      handle.appLeft(true)
      turn(90_000)
      handle.handleReadyForDisplay({ isReadyForDisplay: true })
      turn(100)
      handle.handleReadyForDisplay({ isReadyForDisplay: false })
      turn(100)
      handle.appReturned()
      expect(timers).has.length(1)
    })

    it('is still waited for, afresh, after Control Center and after a short absence, until there is one', async function () {
      for (const background of [false, true]) {
        for (const seen of [false, true]) {
          const { handle, told, turn } = await paused()
          handle.appLeft(true)
          turn(90_000)
          handle.appReturned()
          pass(turn, 1500)
          handle.appLeft(background)
          // Of the leaving: the picture has not been said to go and come.
          if (background) handle.handleReadyForDisplay()
          pass(turn, 3000)
          expect(told, 'not while it is away').deep.equals([])
          handle.appReturned()
          // The viewer's pause of a paused picture changes nothing.
          handle.pause()
          pass(turn, 1999)
          expect(told).deep.equals([])
          if (seen) handle.handleReadyForDisplay({ isReadyForDisplay: true })
          pass(turn, 1)
          expect(told).deep.equals(seen ? [] : [true])
          // Once, though the app leaves again.
          handle.appLeft(false)
          handle.appReturned()
          pass(turn, 60_000)
          expect(told).deep.equals(seen ? [] : [true])
        }
      }
    })

    it('is not waited for while a load has yet to open', async function () {
      const { handle, turn } = await paused()
      handle.reload()
      handle.appLeft(true)
      turn(90_000)
      handle.appReturned()
      expect(timers).has.length(0)
    })

    it('is waited for after five seconds out of sight, and no less', async function () {
      expect(PAUSED_AWAY_MS).equals(5000)
      for (const [awayMs, waits] of [
        [4999, 0],
        [5000, 1]
      ]) {
        const { handle, turn } = await paused()
        // Covered first: only the time out of sight counts.
        handle.appLeft(false)
        turn(4000)
        handle.appLeft(true)
        turn(100)
        handle.handleReadyForDisplay()
        turn(awayMs - 100)
        handle.appReturned()
        expect(timers, `${awayMs} ms`).has.length(waits)
      }
    })

    it('is not waited for on a quick return, whatever AVPlayer says of it', async function () {
      // Measured: out of sight, ready for the leaving, ready again, active.
      const measured = [
        [116, 132, 491],
        [123, 150, 503],
        [96, 120, 491],
        [121, 138, 505],
        [113, 134, 494],
        [109, 1180, 1583],
        [91, 1181, 1583],
        [93, 1190, 1588]
      ]
      for (const [left, back, active] of measured) {
        for (const words of [0, 1, 2]) {
          const { handle, told, turn } = await paused()
          handle.appLeft(false)
          turn(630)
          handle.appLeft(true)
          turn(left)
          if (words > 0) handle.handleReadyForDisplay()
          turn(back - left)
          if (words > 1) handle.handleReadyForDisplay()
          turn(active - back)
          handle.appReturned()
          pass(turn, 60_000)
          expect(told, `${active} ms, ${words} words`).deep.equals([])
        }
      }
    })

    it('is waited for by the time of day, as the other clock can stand still while the phone sleeps', async function () {
      const { handle, told, turn, sleep } = await paused()
      handle.appLeft(true)
      turn(100)
      handle.handleReadyForDisplay()
      sleep(90_000)
      turn(100)
      handle.appReturned()
      expect(timers).has.length(1)
      waited()
      expect(told).deep.equals([true])
    })

    it('is not waited for when the time of day was set back', async function () {
      const { handle, turn, sleep } = await paused()
      handle.appLeft(true)
      turn(90_000)
      sleep(-3_600_000)
      handle.appReturned()
      expect(timers).has.length(0)
    })

    it('is not waited for on Android, in a grid, on another screen, after Control Center, once failed, before its load or with nobody to tell', async function () {
      const setups: Record<string, (handle: NativeVideoHandle) => void> = {
        android: handle => {
          handle.engine = 'exoplayer'
        },
        grid: handle => {
          handle.playsOnReturn = false
        },
        screen: handle => {
          handle.external = true
        },
        failed: handle => {
          handle.handleError(failure)
        },
        recording: handle => {
          handle.onUnseen = null
        }
      }
      for (const [name, setup] of Object.entries(setups)) {
        const { handle, turn } = await paused()
        setup(handle)
        handle.appLeft(true)
        turn(90_000)
        handle.appReturned()
        expect(timers, name).has.length(0)
      }

      const covered = await paused()
      covered.handle.appLeft(false)
      covered.turn(5000)
      covered.handle.appReturned()
      expect(timers, 'control center').has.length(0)

      const early = opening()
      early.handle.onUnseen = () => undefined
      early.handle.appLeft(true)
      early.turn(5000)
      early.handle.appReturned()
      expect(timers, 'before its load').has.length(0)
    })
  })

  describe('and the player plays on with no picture', function () {
    /** Back after 90 s from the background, and told of any missing picture. */
    async function returned(): Promise<Away & { unseen: number[] }> {
      const away = await playing()
      const unseen: number[] = []
      away.handle.onUnseen = () => {
        unseen.push(away.handle.currentTime)
      }
      away.leave()
      // What AVPlayer says of its picture as it leaves is not the return's.
      away.handle.handleReadyForDisplay()
      away.turn(90_000)
      away.handle.appReturned()
      return { ...away, unseen }
    }

    it('U25 says so once, after a second of playing, with the place it came back at', async function () {
      const { says, run, unseen } = await returned()
      // Not yet playing: the wait has not begun.
      run(5000)
      expect(unseen).deep.equals([])
      says(true)
      run(UNSEEN_MS)
      expect(unseen).deep.equals([])
      run(250)
      expect(unseen).deep.equals([15])
      run(60_000)
      expect(unseen).deep.equals([15])
    })

    it('U25 gives that place though the player has jumped on, and though the mark was let go', async function () {
      const jumped = await returned()
      jumped.says(true)
      jumped.at(40)
      jumped.run(UNSEEN_MS)
      expect(jumped.unseen).deep.equals([15])

      const { handle, says, run, unseen } = await returned()
      says(true)
      for (let ran = 0; ran < RUN_ON_MS; ran += 750) {
        run(750)
        handle.handleBuffer({ isBuffering: true })
        run(250)
        handle.handleBuffer({ isBuffering: false })
      }
      expect(handle.leftOffSec).equals(null)
      expect(unseen).deep.equals([])
      run(UNSEEN_MS + 250)
      expect(unseen).deep.equals([15])
    })

    it('U26 says nothing once the player has a picture, fails or loads again', async function () {
      const ends: Array<(handle: NativeVideoHandle) => void> = [
        handle => {
          handle.handleReadyForDisplay()
        },
        handle => {
          handle.handleError(failure)
        },
        handle => {
          handle.reload()
        },
        handle => {
          handle.reset()
        },
        handle => {
          handle.external = true
        }
      ]
      for (const end of ends) {
        const { handle, says, run, unseen } = await returned()
        says(true)
        run(500)
        end(handle)
        await handle.play()
        says(true)
        run(5000)
        expect(unseen).deep.equals([])
      }
    })

    it('U26 waits out a player that stands still or has run short', async function () {
      const { handle, turn, says, at, run, unseen } = await returned()
      says(true)
      for (let looks = 0; looks < 20; looks++) {
        turn(250)
        at(15)
      }
      handle.handleBuffer({ isBuffering: true })
      run(5000)
      expect(unseen).deep.equals([])
    })

    it('U27 leaves a picture the viewer pauses paused, and waits for one again when it is played on', async function () {
      for (const seen of [false, true]) {
        const { handle, turn, says, run, unseen } = await returned()
        says(true)
        run(500)
        handle.pause()
        says(false)
        turn(60_000)
        run(5000)
        expect(unseen).deep.equals([])
        expect(handle.paused).equals(true)
        // What was paused may have a picture after all.
        if (seen) handle.handleReadyForDisplay({ isReadyForDisplay: true })
        await handle.play()
        says(true)
        run(UNSEEN_MS)
        expect(unseen).deep.equals([])
        run(5000)
        expect(unseen).deep.equals(seen ? [] : [15])
      }
    })

    it('U27 waits for one again after Control Center, and after a pause that lasts through a short absence', async function () {
      const covered = await returned()
      covered.says(true)
      covered.run(500)
      covered.handle.appLeft(false)
      covered.run(5000)
      expect(covered.unseen).deep.equals([])
      covered.handle.appReturned()
      covered.run(UNSEEN_MS)
      expect(covered.unseen).deep.equals([])
      covered.run(250)
      expect(covered.unseen).deep.equals([15])

      const { handle, turn, says, run, unseen } = await returned()
      says(true)
      run(500)
      handle.pause()
      says(false)
      handle.appLeft(true)
      turn(2000)
      handle.appReturned()
      turn(5000)
      expect(unseen).deep.equals([])
      await handle.play()
      says(true)
      run(UNSEEN_MS + 250)
      expect(unseen).deep.equals([15])
    })

    it('U42 takes only a true for a picture, and a word with no value as before', async function () {
      for (const [data, waits] of [
        [{ isReadyForDisplay: false }, true],
        [{ isReadyForDisplay: true }, false],
        [{}, false],
        [undefined, false]
      ] as const) {
        const { handle, says, run, unseen } = await returned()
        const said: string[] = []
        for (const name of ['canplay', 'loadeddata'] as const)
          handle.addEventListener(name, () => said.push(name))
        handle.handleReadyForDisplay(data)
        expect(said).deep.equals(waits ? [] : ['canplay', 'loadeddata'])
        says(true)
        run(UNSEEN_MS + 250)
        expect(unseen).deep.equals(waits ? [15] : [])
      }
    })

    it('U43 waits for none when AVPlayer says it has one just before the app is back', async function () {
      for (const [beforeMs, lost, waits] of [
        [400, false, false],
        [RETURN_REPORT_MS, false, false],
        [RETURN_REPORT_MS + 1, false, false],
        [60_000, false, false],
        [400, true, true]
      ] as const) {
        const { handle, leave, turn, says, run } = await playing()
        let told = 0
        handle.onUnseen = () => {
          told += 1
        }
        leave()
        handle.handleReadyForDisplay({ isReadyForDisplay: false })
        turn(3000)
        handle.handleReadyForDisplay({ isReadyForDisplay: true })
        turn(beforeMs)
        if (lost) handle.handleReadyForDisplay({ isReadyForDisplay: false })
        handle.appReturned()
        // The leaving's stop, said once more.
        says(false)
        says(true)
        run(UNSEEN_MS + 250)
        expect(told, `${beforeMs} ms, lost ${lost}`).equals(waits ? 1 : 0)
      }
    })

    it('U43 takes no old word for the return’s when the picture was not said to go', async function () {
      for (const [beforeMs, waits] of [
        [RETURN_REPORT_MS, false],
        [RETURN_REPORT_MS + 1, true]
      ] as const) {
        const { handle, leave, turn, says, run } = await playing()
        let told = 0
        handle.onUnseen = () => {
          told += 1
        }
        // Back once, and covered: that word is not about what comes next.
        handle.appLeft(false)
        handle.handleReadyForDisplay({ isReadyForDisplay: false })
        handle.handleReadyForDisplay({ isReadyForDisplay: true })
        leave()
        turn(3000)
        handle.handleReadyForDisplay({ isReadyForDisplay: true })
        turn(beforeMs)
        handle.appReturned()
        says(true)
        run(UNSEEN_MS + 250)
        expect(told, `${beforeMs} ms`).equals(waits ? 1 : 0)
      }
    })

    /** Home and straight back: the player has said nothing of it. */
    async function straightBack(): Promise<Away & { unseen: number[] }> {
      const away = await playing()
      const unseen: number[] = []
      away.handle.onUnseen = () => {
        unseen.push(away.handle.currentTime)
      }
      away.handle.appLeft(false)
      away.handle.appLeft(true)
      away.run(500)
      away.handle.appReturned()
      return { ...away, unseen }
    }

    it('U40 waits for no picture of a player that was never stopped', async function () {
      const { handle, heard, says, run, turn, unseen } = await straightBack()
      run(RETURN_REPORT_MS + 250)
      // A stop later on is a pause, and its play another matter.
      says(false)
      turn(500)
      await handle.play()
      says(true)
      run(10_000)
      expect(unseen).deep.equals([])
      expect(heard).deep.equals(['pause', 'play', 'playing'])
    })

    it('U40 waits for one when the leaving’s stop is said just after the return, or just before the leaving', async function () {
      const late = await straightBack()
      late.turn(RETURN_REPORT_MS)
      late.says(false)
      late.says(true)
      late.run(UNSEEN_MS)
      expect(late.unseen).deep.equals([])
      late.run(250)
      expect(late.unseen).deep.equals([15.5])

      const early = await playing()
      const unseen: number[] = []
      early.handle.onUnseen = () => {
        unseen.push(early.handle.currentTime)
      }
      early.says(false)
      early.handle.appLeft(true)
      early.turn(90_000)
      early.handle.appReturned()
      early.says(true)
      early.run(UNSEEN_MS + 250)
      expect(unseen).deep.equals([15])
    })

    it('U40 waits for one stopped in mid-seek, and for one still due when the app leaves again', async function () {
      const { handle, says, run, turn, unseen } = await straightBack()
      handle.appLeft(true)
      handle.handlePlaybackState({ isPlaying: false, isSeeking: true })
      turn(5000)
      handle.appReturned()
      // Away again before it has played: it has no second stop to report.
      turn(200)
      handle.appLeft(true)
      turn(5000)
      handle.appReturned()
      says(true)
      run(UNSEEN_MS + 250)
      expect(unseen).deep.equals([15.5])
    })

    it('U40 takes no pause of the viewer’s just after the return for the leaving’s stop', async function () {
      const { handle, says, run, turn, unseen } = await straightBack()
      turn(300)
      handle.pause()
      says(false)
      turn(300)
      await handle.play()
      says(true)
      run(5000)
      expect(unseen).deep.equals([])
    })

    it('U28 takes a seek made meanwhile for the place, and waits afresh', async function () {
      const { handle, says, run, at, unseen } = await returned()
      says(true)
      run(750)
      handle.currentTime = 5
      handle.handleSeek(seeked(5))
      at(5)
      run(750)
      expect(unseen).deep.equals([])
      run(500)
      expect(unseen).deep.equals([5])
    })

    it('U29 waits afresh when the app leaves for the background again', async function () {
      const { handle, says, run, turn, unseen } = await returned()
      says(true)
      run(750)
      handle.appLeft(true)
      says(false)
      turn(5000)
      expect(unseen).deep.equals([])
      handle.appReturned()
      says(true)
      run(UNSEEN_MS)
      expect(unseen).deep.equals([])
      run(250)
      expect(unseen).has.length(1)
    })

    it('U35 says a pause made while its load has yet to bring a picture, once', async function () {
      const { handle, heard, says, run } = await returned()
      handle.onUnseen = () => {
        handle.reload(true)
      }
      says(true)
      heard.length = 0
      run(UNSEEN_MS + 250)
      expect(handle.leftOffSec).equals(15)
      // The replaced player's last word, which is no pause.
      says(false)
      expect(heard).deep.equals([])
      handle.pause()
      handle.pause()
      expect(heard).deep.equals(['pause'])
      expect(handle.paused).equals(true)
    })

    it('U46 marks a picture held for its load as one meant to be playing, and leaves the load to play it', async function () {
      for (const pictured of [false, true]) {
        const { handle, heard, turn } = await playing()
        handle.reload(true)
        handle.appLeft(true)
        expect(handle.interrupted).equals(true)
        expect(handle.leftOffSec).equals(15)
        if (pictured) {
          handle.handleReadyForDisplay()
          await handle.play()
          expect(heard, 'held by the absence now').deep.equals(['pause'])
        }
        turn(90_000)
        handle.appReturned()
        expect(handle.paused).equals(!pictured)
        await handle.play()
        expect(handle.paused).equals(false)
      }
      // A load that failed meanwhile is asked for again.
      const { handle, heard } = await playing()
      handle.reload(true)
      handle.appLeft(true)
      handle.handleError(failure)
      handle.appReturned()
      expect(heard).deep.equals(['play'])
    })

    it('U30 expects no picture of Android, a grid’s tile, another screen, a picture paused before or during the absence, or an app that was only inactive', async function () {
      const setups: Array<(handle: NativeVideoHandle) => void> = [
        handle => {
          handle.engine = 'exoplayer'
        },
        handle => {
          handle.playsOnReturn = false
        },
        handle => {
          handle.external = true
        },
        handle => {
          handle.pause()
        },
        handle => {
          handle.appLeft(true)
          handle.pause()
        }
      ]
      for (const setup of setups) {
        const { handle, says, run } = await playing()
        let told = false
        handle.onUnseen = () => {
          told = true
        }
        setup(handle)
        handle.appLeft(true)
        says(false)
        handle.appReturned()
        await handle.play()
        says(true)
        run(5000)
        expect(told).equals(false)
      }
      const { handle, says, run } = await playing()
      let told = false
      handle.onUnseen = () => {
        told = true
      }
      handle.appLeft(false)
      says(false)
      run(5000)
      handle.appReturned()
      says(true)
      run(5000)
      expect(told).equals(false)
    })
  })
})
