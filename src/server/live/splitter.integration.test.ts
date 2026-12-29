import { expect } from 'chai'
import type { spawn } from 'child_process'
import { ChildProcess, execFileSync, spawnSync } from 'child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  type openSync,
  readdirSync,
  readFileSync,
  type renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { createServer, type Server, Socket } from 'net'
import { tmpdir } from 'os'
import { basename, join } from 'path'

import {
  type FlvForm,
  FlvReader,
  type FlvTag,
  parseRtmpUrl,
  RtmpPublisher
} from '../../../e2e/publisher/rtmpPublish'
import { STREAM_REFUSAL_PREFIXES } from '../../common/api'
import { remuxToHls, remuxToHlsArgs, VIDEO_FILE } from '../media/ffmpeg'
import { fileForRemux, timelineHole } from './finishVideo'
import {
  avcHeaderBody,
  avcParameterSetNals,
  configuredAvcInit,
  configuredInit,
  hevcHeaderBody,
  hevcInit,
  hevcSegment,
  IDR_SLICE,
  parameterSetNals,
  wallClockNal
} from './frameWallFixture'
import {
  readFrameWall,
  recoverUnstampedSegments,
  segmentsFrom,
  stampNewSegments,
  timelineStartSec
} from './segmentClock'
import {
  absorbLastWriter,
  absorbWriterPlaylist,
  attachSessionForTest,
  CAPTURE_LAG_MAX_MS,
  CAPTURE_LEAD_MAX_MS,
  classifyEnhancedAvc,
  clearLive,
  clearLiveSettled,
  codecName,
  configureIngest,
  continuationFromCapture,
  familyOf,
  finalSegments,
  forcePublishForTest,
  FOURCC_AVC,
  hideKey,
  ingestBound,
  ingestPort,
  isPublishableKey,
  keyFromSession,
  LIVE_PLAYLIST_NAME,
  type LiveEvent,
  nextSegmentNumber,
  playlistContinuation,
  promoteWriterInit,
  publishArrivedForTest,
  publishGoneForTest,
  refusalOf,
  reopenPlaylist,
  resetForTest,
  restartDelay,
  rtmpBound,
  setLive,
  settleLastSegment,
  SPLIT_EARLY_SEC,
  splitSeconds,
  startIngest,
  statusFor,
  stopIngest,
  type TestSession,
  tickSamplerForTest,
  WRITER_INIT_NAME,
  WRITER_PLAYLIST_NAME,
  writerForTest,
  writerZeroCapturedAt
} from './splitter'
import {
  firstPublishOnDisk as firstOnDisk,
  placedAt as placedIn
} from './splitterFixtures'

// This process's own: another test run on the machine has its own.
const LIVE_TMP = mkdtempSync(join(tmpdir(), 'ts-live-test-'))

/**
 * The ingest's state machine, without an RTMP server and without ffmpeg.
 *
 * What is worth testing here is the part that has gone wrong in production:
 * which children exist, which are allowed to come back, and what happens to a
 * publisher that stops sending without ever disconnecting. So the sockets are
 * fakes, the clock is a function call, and "ffmpeg" is a script that sleeps —
 * every one of those is a thing whose real version has nothing to teach us.
 */

/** Stands in for ffmpeg: takes any arguments, does nothing, waits to be killed. */
const FAKE_FFMPEG = join(LIVE_TMP, 'ffmpeg.sh')
const KEY = 'ts_testkeytestkeytestkey'
const OTHER_KEY = 'ts_otherkeyotherkeyother'

let events: LiveEvent[] = []
let logs: string[] = []

function configure(ffmpegPath = FAKE_FFMPEG): void {
  events = []
  logs = []
  configureIngest({
    ffmpegPath,
    bindHost: '127.0.0.1',
    port: 19_361,
    app: 'live',
    segmentSeconds: 4,
    log: message => {
      logs.push(message)
    },
    onEvent: event => {
      events.push(event)
    }
  })
}

function spec(destinations: string[] = []): {
  liveStreamId: string
  hlsDir: string
  destinations: string[]
} {
  return {
    liveStreamId: 'liv_test',
    hlsDir: join(LIVE_TMP, 'hls'),
    destinations
  }
}

describe('live ingest', function () {
  before(function () {
    writeFileSync(FAKE_FFMPEG, '#!/bin/sh\nexec sleep 30\n')
    chmodSync(FAKE_FFMPEG, 0o755)
  })

  beforeEach(function () {
    configure()
  })

  afterEach(function () {
    resetForTest()
  })

  it('tracks bytes independently of status reads, rates and reconnects', async function () {
    setLive(KEY, spec())
    expect(statusFor(KEY)?.ingress.lastReceivedAt).equals(null)
    const session = {
      id: 'clock-first',
      streamApp: 'live',
      streamName: KEY,
      inBytes: 0,
      videoCodec: 12
    }
    publishArrivedForTest(session)
    expect(statusFor(KEY)?.ingress.lastReceivedAt).equals(null)
    session.inBytes = 100
    const first = statusFor(KEY)!.ingress.lastReceivedAt!
    expect(first).is.a('number')
    expect(statusFor(KEY)?.ingress.lastReceivedAt).equals(first)
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.bytesPerSecond).equals(100)
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.bytesPerSecond).equals(0)
    expect(statusFor(KEY)?.ingress.lastReceivedAt).equals(first)
    publishGoneForTest(session)
    const next = { ...session, id: 'clock-next', inBytes: 0 }
    publishArrivedForTest(next)
    expect(statusFor(KEY)?.ingress.lastReceivedAt).equals(first)
    await new Promise(resolve => setTimeout(resolve, 5))
    next.inBytes = 10
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.bytesPerSecond).equals(10)
    expect(statusFor(KEY)!.ingress.lastReceivedAt!).greaterThan(first)
  })

  it('observes the final unsampled bytes when a publisher disconnects', function () {
    setLive(KEY, spec())
    const session = {
      id: 'clock-short',
      streamApp: 'live',
      streamName: KEY,
      inBytes: 0,
      videoCodec: 12
    }
    publishArrivedForTest(session)
    session.inBytes = 32
    publishGoneForTest(session)
    expect(statusFor(KEY)?.ingress.lastReceivedAt).is.a('number')
    expect(statusFor(KEY)?.ingress.publishing).equals(false)
  })

  it('observes unsampled bytes before forced closure and counts bytes on accept', async function () {
    setLive(KEY, spec())
    const session = {
      id: 'clock-force',
      streamApp: 'live',
      streamName: KEY,
      inBytes: 15,
      videoCodec: 12
    }
    publishArrivedForTest(session)
    expect(statusFor(KEY)?.ingress.lastReceivedAt).is.a('number')
    const first = statusFor(KEY)!.ingress.lastReceivedAt!
    await new Promise(resolve => setTimeout(resolve, 5))
    session.inBytes = 64
    clearLive(KEY, 'ended')
    const reports = events.filter(event => event.type === 'status')
    expect(reports.at(-1)?.status.ingress.lastReceivedAt).greaterThan(first)
  })

  it('does not count a connect that never shows a codec it takes as received bytes', function () {
    setLive(KEY, spec())
    const session = {
      id: 'clock-refused',
      streamApp: 'live',
      streamName: KEY,
      inBytes: 40,
      videoCodec: 0
    }
    publishArrivedForTest(session)
    session.inBytes = 90
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.lastReceivedAt).equals(null)
    session.videoCodec = 0x76703039
    session.inBytes = 140
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.publishing).equals(false)
    expect(statusFor(KEY)?.ingress.lastReceivedAt).equals(null)
  })

  it('refuses a key that could be a path or an argument', function () {
    expect(isPublishableKey('ts_abcdefgh')).equals(true)
    expect(isPublishableKey('../../etc/passwd')).equals(false)
    expect(isPublishableKey('key with spaces')).equals(false)
    expect(isPublishableKey('-i')).equals(false)
    expect(isPublishableKey('short')).equals(false)
    expect(isPublishableKey(undefined)).equals(false)
  })

  it('reads the key however the address was spelled', function () {
    // What TS Director and ffmpeg send.
    expect(
      keyFromSession({ streamApp: 'live', streamName: KEY }, 'live')
    ).equals(KEY)
    // A URL pasted with a trailing slash.
    expect(
      keyFromSession({ streamApp: `live/${KEY}`, streamName: '' }, 'live')
    ).equals(KEY)
    // OBS: the whole URL in the server box, the key box left empty.
    expect(keyFromSession({ streamApp: `live/${KEY}` }, 'live')).equals(KEY)
    // Somebody else's server on the same port, and an address we cannot read.
    expect(
      keyFromSession({ streamApp: 'other', streamName: KEY }, 'live')
    ).equals(undefined)
    expect(
      keyFromSession({ streamApp: `live/${KEY}`, streamName: 'more' }, 'live')
    ).equals(undefined)
  })

  it('reads a codec however the publisher spells it', function () {
    // Enhanced RTMP sends the four-character code as the integer its bytes
    // make. Reading 1752589105 as a codec id turned real HEVC away.
    expect(codecName(1752589105)).equals('hvc1')
    expect(codecName(1751479857)).equals('hev1')
    expect(codecName(1635148593)).equals('avc1')
    expect(codecName(12)).equals('hvc1')
    expect(codecName(7)).equals('avc1')
    expect(codecName('HVC1')).equals('hvc1')
  })

  it('takes H.264 and HEVC and turns everything else away by name', function () {
    for (const codec of [
      7,
      FOURCC_AVC,
      'avc1',
      'AVC3',
      'H264',
      12,
      1752589105,
      'hvc1',
      'hev1',
      'hevc',
      'h265'
    ]) {
      expect(refusalOf(codec, undefined), String(codec)).equals(null)
    }
    // Not known yet: the metadata arrives a moment after the publish starts,
    // and refusing on that would refuse everybody.
    expect(refusalOf(0, undefined)).equals(null)
    expect(refusalOf('', undefined)).equals(null)
    expect(refusalOf(undefined, 'hevc')).equals(null)

    expect(refusalOf(0x76703039, undefined)).equals(
      'TeamStation takes H.264 and HEVC. This stream is vp09, which it cannot store.'
    )
    expect(refusalOf('av01', 'h264')).equals(
      'TeamStation takes H.264 and HEVC. This stream is av01, which it cannot store.'
    )
    expect(refusalOf(2, undefined)).contains('codec 2')
    expect(
      refusalOf(0x76703039, undefined)?.startsWith(STREAM_REFUSAL_PREFIXES[0])
    ).equals(true)
  })

  it('holds a recording to the codec it began with', function () {
    const switched = (codec: string): string =>
      `What happened? This stream has already been started with ${codec} and therefore must be streamed with the same codec. End the stream and start a new stream to switch codecs.`
    expect(refusalOf(FOURCC_AVC, 'hevc')).equals(switched('HEVC'))
    expect(refusalOf(7, 'hevc')).equals(switched('HEVC'))
    expect(refusalOf(1752589105, 'h264')).equals(switched('H.264'))
    expect(refusalOf(12, 'h264')).equals(switched('H.264'))
    expect(refusalOf('hev1', 'hevc'), 'hev1 onto hvc1').equals(null)
    expect(refusalOf('avc3', 'h264')).equals(null)
    expect(switched('HEVC').startsWith(STREAM_REFUSAL_PREFIXES[1])).equals(true)
    expect(familyOf('mp4a')).equals(undefined)
  })

  it('says what an Enhanced RTMP H.264 packet is, and leaves every other alone', function () {
    const header = avcHeaderBody('enhanced', avcParameterSetNals(1))
    const start = { flags: 0, dts: 40, data: header }
    classifyEnhancedAvc(start)
    expect(start).deep.include({ flags: 2, codec_id: FOURCC_AVC })

    // A keyframe's CodedFrames, 66 ms of composition time after its fourcc.
    const keyframe = {
      flags: 0,
      dts: 100,
      data: Buffer.concat([
        Buffer.from([0x91]),
        Buffer.from('avc1', 'latin1'),
        Buffer.from([0, 0, 66, 0, 0, 0, 1, 0x65])
      ])
    }
    classifyEnhancedAvc(keyframe)
    expect(keyframe).deep.include({ flags: 3, codec_id: FOURCC_AVC, pts: 166 })

    const picture = {
      flags: 0,
      dts: 133,
      data: Buffer.concat([
        Buffer.from([0xa1]),
        Buffer.from('avc1', 'latin1'),
        Buffer.from([0xff, 0xff, 0xf0, 0, 0, 0, 1, 0x41])
      ])
    }
    classifyEnhancedAvc(picture)
    expect(picture, 'a negative composition time').deep.include({
      flags: 4,
      pts: 117
    })

    const framesX = {
      flags: 0,
      dts: 166,
      data: Buffer.concat([
        Buffer.from([0xa3]),
        Buffer.from('avc1', 'latin1'),
        Buffer.from([0, 0, 0, 1, 0x41])
      ])
    }
    classifyEnhancedAvc(framesX)
    expect(framesX).deep.include({ flags: 4, codec_id: FOURCC_AVC })
    expect('pts' in framesX, 'CodedFramesX has no composition time').equals(
      false
    )

    const end = {
      flags: 0,
      dts: 200,
      data: Buffer.concat([Buffer.from([0x92]), Buffer.from('avc1', 'latin1')])
    }
    classifyEnhancedAvc(end)
    // Not 0, a sound header's, nor any other the server keeps something of.
    expect(end, 'SequenceEnd').deep.include({ flags: 6, codec_id: FOURCC_AVC })

    const colour = {
      flags: 0,
      dts: 200,
      data: Buffer.concat([
        Buffer.from([0x94]),
        Buffer.from('avc1', 'latin1'),
        Buffer.from([2, 0, 9])
      ])
    }
    classifyEnhancedAvc(colour)
    expect(colour, 'Metadata').deep.include({ flags: 6, codec_id: FOURCC_AVC })

    for (const data of [
      hevcHeaderBody('enhanced', parameterSetNals(1)),
      avcHeaderBody('classic', avcParameterSetNals(1)),
      Buffer.from([0x90, 0x61]),
      undefined
    ]) {
      const packet = { flags: 4, dts: 0, codec_id: 7, data }
      classifyEnhancedAvc(packet)
      expect(packet).deep.equals({ flags: 4, dts: 0, codec_id: 7, data })
    }
  })

  it('takes an H.264 or an HEVC init segment for a whole one', function () {
    const dir = mkdtempSync(join(LIVE_TMP, 'promote-'))
    for (const init of [
      configuredAvcInit(avcParameterSetNals(1)),
      configuredInit(parameterSetNals(1))
    ]) {
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      expect(promoteWriterInit(dir)).equals(true)
      expect(readFileSync(join(dir, 'init.mp4')).equals(init)).equals(true)
    }
    writeFileSync(join(dir, WRITER_INIT_NAME), Buffer.from('not a box'))
    expect(promoteWriterInit(dir)).equals(false)
  })

  it('keeps the stream key out of anything it says', function () {
    expect(hideKey('rtmp://ingest.example.com/live/secretkey')).equals(
      'rtmp://ingest.example.com/live/…'
    )
  })

  it('writes HLS and nothing else until a destination is added', function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)

    const status = statusFor(KEY)
    expect(status?.outputs.length).equals(1)
    expect(status?.outputs[0].kind).equals('hls')
    expect(status?.outputs[0].label).equals('TeamStation')
    expect(status?.ingress.publishing).equals(true)
  })

  it('keeps a late sound track at its stream time in the HLS it writes', async function () {
    // A stand-in that writes down what it was asked to do.
    const argsFile = join(LIVE_TMP, 'args.txt')
    rmSync(argsFile, { force: true })
    writeFileSync(
      FAKE_FFMPEG,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsFile}\nexec sleep 30\n`
    )
    try {
      setLive(KEY, spec())
      forcePublishForTest(KEY, true)
      let args: string[] = []
      for (
        let i = 0;
        i < 100 && args.at(-1) !== join(spec().hlsDir, 'master.m3u8');
        i++
      ) {
        await new Promise(resolve => setTimeout(resolve, 20))
        try {
          args = readFileSync(argsFile, 'utf8').trim().split('\n')
        } catch {}
      }
      const at = args.indexOf('-hls_segment_options')
      expect(at, args.join(' ')).greaterThan(-1)
      expect(args[at + 1]).equals('movflags=+frag_discont')
      expect(args[args.indexOf('-f') + 1]).equals('hls')
    } finally {
      writeFileSync(FAKE_FFMPEG, '#!/bin/sh\nexec sleep 30\n')
      rmSync(argsFile, { force: true })
    }
  })

  it('adds an onward destination as a second output, with its key hidden', function () {
    setLive(KEY, spec(['rtmp://relay.example.com/live/theirkey']))
    forcePublishForTest(KEY, true)

    const status = statusFor(KEY)
    expect(status?.outputs.map(output => output.kind)).deep.equals([
      'hls',
      'rtmp'
    ])
    expect(status?.outputs[1].label).equals('rtmp://relay.example.com/live/…')
    // Twice over: the label a person reads, and the status that is written to
    // the database and handed to the app.
    expect(JSON.stringify(status)).does.not.contain('theirkey')
  })

  it('leaves an unchanged configuration alone', function () {
    setLive(KEY, spec(['rtmp://relay.example.com/live/theirkey']))
    forcePublishForTest(KEY, true)
    const before = statusFor(KEY)?.outputs[1].restartCount

    setLive(KEY, spec(['rtmp://relay.example.com/live/theirkey']))
    const after = statusFor(KEY)?.outputs[1].restartCount
    expect(after).equals(before)
    expect(statusFor(KEY)?.ingress.publishing).equals(true)
  })

  it('retires the destination that changed and leaves the rest alone', function () {
    setLive(KEY, spec(['rtmp://relay.example.com/live/first']))
    forcePublishForTest(KEY, true)
    const before = statusFor(KEY)?.outputs.find(output => output.kind === 'hls')

    logs.length = 0
    setLive(KEY, spec(['rtmp://relay.example.com/live/second']))
    const status = statusFor(KEY)
    expect(status?.outputs.length).equals(2)
    expect(status?.outputs[1].label).equals('rtmp://relay.example.com/live/…')
    // The new destination is spawned because the stream is already publishing;
    // the old one is released and can never spawn again.
    expect(status?.outputs[1].state).equals('connecting')
    // And the recording did not notice. Replacing it cost seconds of the game
    // and a discontinuity in the playlist every time somebody touched the
    // onward switch.
    const after = statusFor(KEY)?.outputs.find(output => output.kind === 'hls')
    expect(after?.state).equals(before?.state)
    expect(after?.restartCount).equals(before?.restartCount)
    expect(
      logs.filter(
        line => line.includes('TeamStation') && line.includes('retired')
      ),
      'the recording was not retired'
    ).deep.equals([])
  })

  it('starts the second leg without touching the first', function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    expect(statusFor(KEY)?.outputs.length).equals(1)

    logs.length = 0
    setLive(KEY, spec(['rtmp://relay.example.com/live/theirkey']))
    const outputs = statusFor(KEY)?.outputs ?? []
    expect(outputs.length).equals(2)
    expect(outputs[0].kind).equals('hls')
    expect(outputs[1].kind).equals('rtmp')
    // One ffmpeg started, and it is the new leg. The recording's writer is the
    // one that was already running.
    expect(logs.filter(line => line.includes('ffmpeg →'))).deep.equals([
      '[live:liv_test] ffmpeg → rtmp://relay.example.com/live/…'
    ])
  })

  it('stops the outputs when the publisher goes', function () {
    setLive(KEY, spec(['rtmp://relay.example.com/live/theirkey']))
    forcePublishForTest(KEY, true)
    forcePublishForTest(KEY, false)

    const status = statusFor(KEY)
    expect(status?.ingress.publishing).equals(false)
    expect(status?.outputs.every(output => output.state === 'stopped')).equals(
      true
    )
    expect(events.filter(event => event.type === 'publishEnded').length).equals(
      1
    )
  })

  it('says the publish ended when the key is taken away under it', function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    events.length = 0
    clearLive(KEY, 'the key was replaced')
    // Rotating a key cuts the stream off from this side, so nothing else is
    // going to report it: the row would otherwise say `publishing` for ever
    // about a publisher that has been disconnected.
    const ended = events.filter(event => event.type === 'publishEnded')
    expect(ended.length).equals(1)
    expect(ended[0].reason).equals('the key was replaced')
  })

  it('says nothing about a publish that was not happening', function () {
    setLive(OTHER_KEY, spec())
    events.length = 0
    clearLive(OTHER_KEY, 'no longer open')
    expect(events.filter(event => event.type === 'publishEnded').length).equals(
      0
    )
  })

  it('reports a publish starting and ending, in that order', function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    forcePublishForTest(KEY, false)
    expect(
      events.filter(event => event.type !== 'status').map(event => event.type)
    ).deep.equals(['publishStarted', 'publishEnded'])
  })

  it('closes a publisher that stopped sending without disconnecting', function () {
    let closed = 0
    let destroyed = 0
    let doneCalled = 0
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    attachSessionForTest(KEY, {
      id: 'session-1',
      // Frozen: the socket is alive as far as the server knows, and no more
      // bytes will ever arrive. This is the failure that used to need a
      // process restart, because every reconnect was refused.
      inBytes: 1024,
      close: () => {
        closed += 1
      },
      socket: {
        destroy: () => {
          destroyed += 1
        }
      },
      broadcast: {
        donePublish: () => {
          doneCalled += 1
        }
      }
    })

    // The first tick banks the frozen byte count; thirty silent ones after it
    // are what the ingest calls a corpse.
    for (let at = 0; at < 31; at++) tickSamplerForTest()

    expect(statusFor(KEY)?.ingress.publishing).equals(false)
    expect(closed).equals(1)
    expect(destroyed).equals(1)
    expect(doneCalled).equals(1)
    expect(events.some(event => event.type === 'publishEnded')).equals(true)
    // Stopped, not released: a reconnect must bring the same outputs back.
    expect(statusFor(KEY)?.outputs[0].state).equals('stopped')
  })

  it('counts bytes as they arrive', function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    const session = { id: 'session-2', inBytes: 0 }
    attachSessionForTest(KEY, session)

    session.inBytes = 4096
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.bytesPerSecond).equals(4096)
    expect(statusFor(KEY)?.ingress.bytesReceived).equals(4096)
    expect(statusFor(KEY)?.ingress.receivingPackets).equals(true)

    session.inBytes = 4096
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.bytesPerSecond).equals(0)
    expect(statusFor(KEY)?.ingress.receivingPackets).equals(false)
  })

  it('forgets a key that has been taken away', function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    clearLive(KEY, 'revoked')
    expect(statusFor(KEY)).equals(undefined)
  })

  it('keeps two streams apart', function () {
    setLive(KEY, spec())
    setLive(OTHER_KEY, { ...spec(), liveStreamId: 'liv_other' })
    forcePublishForTest(KEY, true)

    expect(statusFor(KEY)?.ingress.publishing).equals(true)
    expect(statusFor(OTHER_KEY)?.ingress.publishing).equals(false)
    expect(statusFor(OTHER_KEY)?.liveStreamId).equals('liv_other')
  })
})

/** node-media-server's own broadcast: one per path, with one publisher. */
interface Broadcast {
  publisher: unknown
  postPublish: (session: unknown) => string | null
  donePublish: (session: unknown) => void
  subscribers: Map<string, { close?: () => void }>
  broadcastMessage: (packet: {
    flags: number
    dts: number
    pts?: number
    codec_id?: number
    codec_type?: number
    size?: number
    data?: Buffer
  }) => void
}
interface NmsContext {
  eventEmitter: {
    on: (event: string, listener: (session: never) => void) => void
    off: (event: string, listener: (session: never) => void) => void
  }
}

describe('a publisher replaced by its own reconnect', function () {
  /**
   * An encoder whose network dropped redials the moment it is back, while its
   * old connection — dead without a FIN — still holds the key. These run the
   * publish through node-media-server's real broadcast, because what matters
   * is its order: it reports `postPublish` and only then checks for a
   * publisher already on the path, so the quiet one has to be gone by the
   * time the report returns.
   */
  const BroadcastServer =
    require('node-media-server/src/server/broadcast_server.js') as new () => Broadcast
  const Context = require('node-media-server/src/core/context.js') as NmsContext

  let broadcast: Broadcast
  let subscriberClosed = 0

  /** A publisher on `KEY`'s path, as an RTMP session presents itself. */
  function publisher(id: string): TestSession & {
    closed: number
    destroyed: number
  } {
    const session = {
      id,
      streamApp: 'live',
      streamName: KEY,
      streamPath: `/live/${KEY}`,
      inBytes: 0,
      videoCodec: 12,
      closed: 0,
      destroyed: 0,
      broadcast,
      close: () => {
        session.closed += 1
      },
      socket: {
        destroy: () => {
          session.destroyed += 1
        }
      }
    }
    return session
  }

  /**
   * What the RTMP session does when its client asks to publish, then the
   * sequence header an encoder sends first: an HEVC one, or for
   * `{ header: 'h264' }` an H.264 one, or none.
   */
  function push(
    session: TestSession,
    { header = 'hevc' }: { header?: 'hevc' | 'h264' | 'none' } = {}
  ): string | null {
    const refused = broadcast.postPublish(session)
    if (header !== 'none') {
      send(
        session,
        header === 'hevc' ? enhancedHevcHeader() : enhancedAvcHeader()
      )
    }
    return refused
  }

  /** What the RTMP session does with a packet: hands it to its broadcast. */
  const send = (
    session: TestSession,
    packet: Parameters<Broadcast['broadcastMessage']>[0]
  ): void => {
    session.broadcast?.broadcastMessage?.(packet)
  }

  beforeEach(function () {
    configure()
    broadcast = new BroadcastServer()
    subscriberClosed = 0
    // The HLS writer reading the stream: ours, and the only reader there is.
    broadcast.subscribers.set('reader', {
      close: () => {
        subscriberClosed += 1
      }
    })
    Context.eventEmitter.on('postPublish', publishArrivedForTest)
    Context.eventEmitter.on('donePublish', publishGoneForTest)
    setLive(KEY, spec())
  })

  afterEach(function () {
    Context.eventEmitter.off('postPublish', publishArrivedForTest)
    Context.eventEmitter.off('donePublish', publishGoneForTest)
    resetForTest()
  })

  it('lets a new publish replace one whose socket died, at once', function () {
    const dead = publisher('dead')
    expect(push(dead)).equals(null)
    dead.inBytes = 50_000
    tickSamplerForTest()
    // The network goes: nothing more arrives, and the socket never closes.
    tickSamplerForTest()
    tickSamplerForTest()

    const back = publisher('back')
    expect(push(back)).equals(null)

    expect(broadcast.publisher).equals(back)
    expect(dead.closed).equals(1)
    expect(dead.destroyed).equals(1)
    // The writer read the dead one to its end, so it closed its segment.
    expect(subscriberClosed).equals(1)
    expect(statusFor(KEY)?.ingress.publishing).equals(true)
    expect(
      events.filter(event => event.type !== 'status').map(event => event.type)
    ).deep.equals(['publishStarted', 'publishEnded', 'publishStarted'])
    expect(logs.join('\n')).contains(
      'dead sent nothing for 2s; back replaces it'
    )

    // The bytes counted now are the new connection's.
    back.inBytes = 8192
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.bytesPerSecond).equals(8192)
    expect(statusFor(KEY)?.ingress.receivingPackets).equals(true)
  })

  it('keeps the same stream and its one writer across the replacement', function () {
    const dead = publisher('dead')
    push(dead)
    tickSamplerForTest()
    tickSamplerForTest()
    push(publisher('back'))

    const status = statusFor(KEY)
    expect(status?.liveStreamId).equals('liv_test')
    // Stopped for the old connection and wanted again for the new one: the
    // same output, not a released one and a second beside it.
    expect(status?.outputs).length(1)
    expect(status?.outputs[0].kind).equals('hls')
    const started = events.filter(event => event.type === 'publishStarted')
    expect(started.map(event => event.liveStreamId)).deep.equals([
      'liv_test',
      'liv_test'
    ])
  })

  it('does not hear the replaced connection closing as the stream ending', function () {
    const dead = publisher('dead')
    push(dead)
    tickSamplerForTest()
    tickSamplerForTest()
    push(publisher('back'))
    const before = events.length

    // Its socket finally closes; the broadcast now belongs to the new one.
    broadcast.donePublish(dead)
    publishGoneForTest(dead)

    expect(events.length).equals(before)
    expect(statusFor(KEY)?.ingress.publishing).equals(true)
  })

  it('keeps today’s one publisher per key while the first is still sending', function () {
    const live = publisher('live')
    push(live)
    live.inBytes = 10_000
    tickSamplerForTest()
    live.inBytes = 20_000
    tickSamplerForTest()

    const second = publisher('second')
    expect(push(second)).contains('already has a publisher')

    expect(broadcast.publisher).equals(live)
    expect(live.closed).equals(0)
    expect(subscriberClosed).equals(0)
    expect(logs.join('\n')).contains('second publisher ignored')
  })

  it('does not replace a publisher that sent something since the last tick', function () {
    const live = publisher('live')
    push(live)
    tickSamplerForTest()
    tickSamplerForTest()
    // Quiet for two ticks, and then a burst arrives before the third.
    live.inBytes = 4096

    expect(push(publisher('second'))).contains('already has a publisher')
    expect(broadcast.publisher).equals(live)
    expect(live.closed).equals(0)
  })

  it('does not replace one that has been quiet for less than two ticks', function () {
    const live = publisher('live')
    push(live)
    tickSamplerForTest()

    expect(push(publisher('second'))).contains('already has a publisher')
    expect(broadcast.publisher).equals(live)
  })

  it('replaces a quiet publisher before a looked-up key is let through', async function () {
    let lookups = 0
    configureIngest({
      ffmpegPath: FAKE_FFMPEG,
      bindHost: '127.0.0.1',
      port: 19_361,
      app: 'live',
      segmentSeconds: 4,
      log: message => {
        logs.push(message)
      },
      onEvent: event => {
        events.push(event)
      },
      resolve: async () => {
        lookups += 1
        return spec()
      }
    })
    const dead = publisher('dead')
    push(dead)
    await new Promise(resolve => setImmediate(resolve))
    expect(statusFor(KEY)?.ingress.publishing).equals(true)
    tickSamplerForTest()
    tickSamplerForTest()

    const back = publisher('back')
    // The lookup is asynchronous; the server's check is not. The quiet one is
    // gone before the check, and the new one is taken on once the key is
    // confirmed.
    expect(push(back)).equals(null)
    expect(dead.closed).equals(1)
    await new Promise(resolve => setImmediate(resolve))
    expect(lookups).equals(2)
    expect(statusFor(KEY)?.ingress.publishing).equals(true)
    back.inBytes = 2048
    tickSamplerForTest()
    expect(statusFor(KEY)?.ingress.bytesPerSecond).equals(2048)
  })

  it('hears the newcomer from then on, and nothing more of the one it replaced', function () {
    const dead = publisher('dead')
    push(dead)
    tickSamplerForTest()
    tickSamplerForTest()
    const back = publisher('back')
    push(back)
    const held = broadcast as unknown as { rtmpVideoHeader: Buffer | null }
    const header = held.rtmpVideoHeader
    expect(header).not.equals(null)

    // What the dead one had sent, read late.
    send(dead, enhancedAvcHeader())
    expect(held.rtmpVideoHeader).equals(header)
    expect(events.filter(event => event.type === 'rejected')).length(0)
    expect(statusFor(KEY)?.ingress.publishing).equals(true)
  })

  it('ends the stream when its publisher disconnects', function () {
    const leaving = publisher('leaving')
    push(leaving)
    broadcast.donePublish(leaving)

    expect(statusFor(KEY)?.ingress.publishing).equals(false)
    expect(subscriberClosed).equals(1)
    const ended = events.find(event => event.type === 'publishEnded')
    expect(ended?.type === 'publishEnded' ? ended.reason : '').equals(
      'The stream ended'
    )
  })

  const VP9 = 0x76703039
  const refusals = (): LiveEvent[] =>
    events.filter(
      event =>
        event.type === 'publishEnded' &&
        STREAM_REFUSAL_PREFIXES.some(prefix => event.reason.startsWith(prefix))
    )
  const started = (): number =>
    events.filter(event => event.type === 'publishStarted').length

  it('looks at the codec of every publish on a key, not only its first', function () {
    const withCodec = (id: string, videoCodec: number): TestSession =>
      Object.assign(publisher(id), { videoCodec })

    const hevc = withCodec('hevc', 12)
    push(hevc)
    tickSamplerForTest()
    expect(refusals(), 'HEVC goes through').deep.equals([])
    broadcast.donePublish(hevc)

    push(withCodec('first refused', VP9), { header: 'none' })
    tickSamplerForTest()
    expect(refusals().length, 'VP9 after HEVC').equals(1)
    expect(statusFor(KEY)?.ingress.publishing).equals(false)

    push(withCodec('second refused', VP9), { header: 'none' })
    tickSamplerForTest()
    expect(refusals().length, 'VP9 after VP9').equals(2)

    const h264 = withCodec('h264', 7)
    push(h264)
    tickSamplerForTest()
    expect(refusals().length, 'H.264 with nothing recorded yet').equals(2)
    expect(statusFor(KEY)?.ingress.publishing).equals(true)
  })

  it('turns a publish in the other codec away from a recording, whatever spells it', function () {
    const dir = spec().hlsDir
    mkdirSync(dir, { recursive: true })
    try {
      writeFileSync(join(dir, 'init.mp4'), configuredInit(parameterSetNals(1)))
      const avc = Object.assign(publisher('h264 onto HEVC'), {
        videoCodec: FOURCC_AVC
      })
      push(avc, { header: 'h264' })
      tickSamplerForTest()
      expect(
        refusals().map(event => event.type === 'publishEnded' && event.reason)
      ).deep.equals([
        'What happened? This stream has already been started with HEVC and therefore must be streamed with the same codec. End the stream and start a new stream to switch codecs.'
      ])
      expect(statusFor(KEY)?.ingress.publishing).equals(false)

      writeFileSync(
        join(dir, 'init.mp4'),
        configuredAvcInit(avcParameterSetNals(1))
      )
      push(Object.assign(publisher('HEVC onto H.264'), { videoCodec: 'hev1' }))
      tickSamplerForTest()
      expect(refusals()).length(2)
      const second = refusals()[1]
      expect(second.type === 'publishEnded' ? second.reason : '').contains(
        'started with H.264'
      )

      const same = Object.assign(publisher('H.264 again'), { videoCodec: 7 })
      push(same, { header: 'h264' })
      tickSamplerForTest()
      expect(refusals(), 'the same codec').length(2)
      expect(started()).equals(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /** An Enhanced RTMP H.264 sequence header as node-media-server parsed it. */
  const enhancedAvcHeader = (): Parameters<
    Broadcast['broadcastMessage']
  >[0] => {
    const data = avcHeaderBody('enhanced', avcParameterSetNals(1))
    return {
      flags: 0,
      dts: 0,
      pts: 0,
      codec_id: 0,
      codec_type: 9,
      size: data.length,
      data
    }
  }

  /** An Enhanced RTMP HEVC sequence header as node-media-server parsed it. */
  function enhancedHevcHeader(): Parameters<Broadcast['broadcastMessage']>[0] {
    const data = hevcHeaderBody('enhanced', parameterSetNals(1))
    return {
      flags: 2,
      dts: 0,
      pts: 0,
      codec_id: 0x68766331,
      codec_type: 9,
      size: data.length,
      data
    }
  }

  it('decides at the sequence header, not a tick later, for a publish that sent no metadata', function () {
    const dir = spec().hlsDir
    mkdirSync(dir, { recursive: true })
    try {
      writeFileSync(join(dir, 'init.mp4'), configuredInit(parameterSetNals(1)))
      const avc = Object.assign(publisher('enhanced H.264'), {
        videoCodec: undefined
      })
      push(avc, { header: 'none' })
      expect(started(), 'nothing shown yet').equals(0)
      send(avc, enhancedAvcHeader())
      expect(refusals(), 'with no tick').length(1)
      expect(avc.closed).equals(1)

      rmSync(join(dir, 'init.mp4'))
      const fresh = Object.assign(publisher('a first H.264 publish'), {
        videoCodec: undefined
      })
      push(fresh, { header: 'none' })
      send(fresh, enhancedAvcHeader())
      expect(started(), 'accepted at its header').equals(1)
      expect(refusals()).length(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads the recording it checks a publish against as the publish arrives, and not at any packet its writer waits through', function () {
    const dir = spec().hlsDir
    mkdirSync(dir, { recursive: true })
    // The module object itself: the splitter reads `readFileSync` off it.
    const fs = require('fs') as { readFileSync: typeof readFileSync }
    const read = fs.readFileSync
    let reads = 0
    try {
      writeFileSync(join(dir, 'init.mp4'), configuredInit(parameterSetNals(1)))
      fs.readFileSync = ((path: string, ...rest: unknown[]) => {
        if (basename(String(path)) === 'init.mp4') reads += 1
        return (read as (...args: unknown[]) => unknown)(path, ...rest)
      }) as typeof read
      const made = publisher('no sound yet')
      push(made, { header: 'none' })
      expect(reads).greaterThan(0)
      reads = 0
      // It shows no sound, so its writer waits to hear some.
      send(made, enhancedHevcHeader())
      expect(started()).equals(1)
      expect(reads, 'to judge its header').equals(0)
      for (let at = 1; at <= 60; at += 1) {
        send(made, {
          flags: at === 1 ? 3 : 4,
          dts: at * 16,
          pts: at * 16,
          codec_id: 0x68766331,
          codec_type: 9,
          size: 6,
          data: Buffer.from([at === 1 ? 0x93 : 0xa3, 0x68, 0x76, 0x63, 0x31, 0])
        })
      }
      // Whether the part it follows has sound is read once, and kept.
      expect(reads, 'for sixty pictures').lessThan(3)
    } finally {
      fs.readFileSync = read
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses each tick what metadata alone can say: a codec it does not store', function () {
    const made = Object.assign(publisher('metadata first'), {
      videoCodec: undefined as number | undefined
    })
    push(made, { header: 'none' })
    tickSamplerForTest()
    expect(started(), 'undecided').equals(0)
    expect(refusals(), 'undecided').length(0)
    made.videoCodec = VP9
    tickSamplerForTest()
    expect(refusals()).length(1)
    expect(started()).equals(0)
  })

  it('answers each lookup the way the controller answered it', async function () {
    const answers: Array<Awaited<ReturnType<typeof lookUp>>> = [
      'there is no room to record',
      undefined
    ]
    async function lookUp(): Promise<
      ReturnType<typeof spec> | string | undefined
    > {
      const next = answers.shift()
      if (next === 'throw') throw new Error('the database is down')
      return next
    }
    configureIngest({
      ffmpegPath: FAKE_FFMPEG,
      bindHost: '127.0.0.1',
      port: 19_361,
      app: 'live',
      segmentSeconds: 4,
      log: message => {
        logs.push(message)
      },
      onEvent: event => {
        events.push(event)
      },
      resolve: lookUp
    })
    answers.push('throw')
    for (const id of ['full', 'unknown', 'broken']) {
      const one = publisher(id)
      push(one)
      await new Promise(resolve => setImmediate(resolve))
      expect(one.closed, id).equals(1)
      broadcast.donePublish(one)
    }
    expect(
      events
        .filter(event => event.type === 'rejected')
        .map(event => (event.type === 'rejected' ? event.reason : ''))
    ).deep.equals(['there is no room to record', 'unknown key', 'unknown key'])
    expect(logs.join('\n')).contains('could not look a key up')
  })

  it('ignores a publish under another app, and refuses a key it cannot read', function () {
    const elsewhere = publisher('elsewhere')
    elsewhere.streamApp = 'other'
    expect(push(elsewhere)).equals(null)
    expect(elsewhere.closed).equals(0)
    broadcast.donePublish(elsewhere)
    publishGoneForTest(elsewhere)

    const odd = publisher('odd')
    odd.streamName = 'not a key'
    push(odd)
    expect(odd.closed).equals(1)
  })

  it('leaves a publish on a key it was not given to the server', function () {
    clearLive(KEY, 'test')
    const stranger = publisher('stranger')
    expect(push(stranger)).equals(null)
    // No lookup is configured, so an unknown key is closed on arrival.
    expect(stranger.closed).equals(1)
    expect(logs.join('\n')).contains('refused a publish')
  })
})

describe('a stream that comes back', function () {
  /**
   * The bug this covers overwrote the first half of a game with the second.
   * A writer that starts where one has already been must continue the
   * playlist, and the only account of what happened that survives a crash, a
   * drop, or this whole process restarting is what is on the disk.
   */
  const dir = join(LIVE_TMP, 'reconnect')

  beforeEach(function () {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  })

  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  it('waits longer each time a writer fails on top of the last', function () {
    let count = 0
    const waits: number[] = []
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const again = restartDelay(count, 200)
      waits.push(again.delayMs)
      count = again.nextCount
    }
    expect(waits).deep.equals([1000, 2000, 5000, 10000, 10000])
  })

  it('starts over for a writer that had been running a while', function () {
    // Four failures in a row, then one an hour into the game: that last one
    // is the first failure of its own, not the fifth of the morning's.
    const again = restartDelay(4, 3_600_000)
    expect(again.delayMs).equals(1000)
    expect(again.nextCount).equals(1)
  })

  it('starts at nought where nothing has been written', function () {
    expect(nextSegmentNumber(dir)).equals(0)
    expect(nextSegmentNumber(join(dir, 'not-here'))).equals(0)
  })

  it('carries on after the segments that are there', function () {
    for (const name of ['seg000000.m4s', 'seg000001.m4s', 'seg000002.m4s']) {
      writeFileSync(join(dir, name), 'x')
    }
    expect(nextSegmentNumber(dir)).equals(3)
  })

  it('is not fooled by the numbering having a hole in it', function () {
    writeFileSync(join(dir, 'seg000000.m4s'), 'x')
    writeFileSync(join(dir, 'seg000009.m4s'), 'x')
    writeFileSync(join(dir, 'init.mp4'), 'x')
    writeFileSync(join(dir, 'master.m3u8'), '#EXTM3U\n')
    expect(nextSegmentNumber(dir)).equals(10)
  })

  it('takes the end off a playlist that is about to grow again', function () {
    const path = join(dir, 'master.m3u8')
    writeFileSync(
      path,
      '#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n#EXT-X-ENDLIST\n'
    )
    reopenPlaylist(dir)
    const playlist = readFileSync(path, 'utf8')
    // Without this the second half of the game exists on disk and no player
    // ever reaches it.
    expect(playlist).does.not.contain('#EXT-X-ENDLIST')
    expect(playlist).contains('seg000000.m4s')
    expect(playlist.endsWith('\n')).equals(true)
  })

  it('leaves an open playlist alone', function () {
    const path = join(dir, 'master.m3u8')
    const open = '#EXTM3U\n#EXTINF:4.000000,\nseg000000.m4s\n'
    writeFileSync(path, open)
    reopenPlaylist(dir)
    expect(readFileSync(path, 'utf8')).equals(open)
  })
})

describe('a live playlist through a reconnect', function () {
  this.timeout(30000)
  let dir: string
  let argsFile: string
  let ffmpegPath: string
  let writerStartedAt: number
  const processes = require('child_process') as { spawn: typeof spawn }
  let originalSpawn: typeof spawn
  /** Every process a test started, which its folder has to outlive. */
  let started: ChildProcess[] = []

  function spec(destinations: string[] = []): {
    liveStreamId: string
    hlsDir: string
    destinations: string[]
  } {
    return { liveStreamId: 'liv_test', hlsDir: dir, destinations }
  }
  const firstPublishOnDisk = (
    videoStartMs: number,
    pdtLagMs?: number
  ): ReturnType<typeof firstOnDisk> => firstOnDisk(dir, videoStartMs, pdtLagMs)
  const placedAt = async (
    init: Buffer,
    name: string,
    beyond?: number
  ): Promise<number | undefined> =>
    await placedIn(dir, init, name, beyond, () => {
      writerForTest(KEY)?.stderr?.emit(
        'data',
        Buffer.from('out_time_us=1000000\n')
      )
    })

  /** The arguments the stand-in ffmpeg was started with, once it has been. */
  async function writerArgs(): Promise<string[]> {
    let args: string[] = []
    for (let i = 0; i < 100 && args.at(-1) !== join(dir, 'master.m3u8'); i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
      try {
        args = readFileSync(argsFile, 'utf8').trim().split('\n')
      } catch {}
    }
    return args
  }
  const argAfter = (args: string[], flag: string): string | undefined => {
    const at = args.indexOf(flag)
    return at < 0 ? undefined : args[at + 1]
  }

  /** The publisher comes back: its writer has started, and nothing is closed. */
  async function comesBack(videoStartMs?: number): Promise<void> {
    setLive(KEY, { ...spec(), videoStartMs })
    forcePublishForTest(KEY, true)
    for (let i = 0; i < 250 && writerForTest(KEY) == null; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(writerForTest(KEY), 'the writer started').not.equals(undefined)
  }
  /** One look by the stamper, at once: a progress line of the writer's. */
  const stampNow = (): void => {
    writerForTest(KEY)?.stderr?.emit(
      'data',
      Buffer.from('out_time_us=1000000\n')
    )
  }
  const bytesOf = (name: string): Buffer => readFileSync(join(dir, name))
  const startOf = (init: Buffer, name: string): number =>
    timelineStartSec(init, bytesOf(name)) ?? Number.NaN
  const recordingLists = (name: string): boolean =>
    readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8').includes(name)
  /**
   * The writer's own playlist, as FFmpeg leaves it once it closed `names`,
   * dated from `datedMs` on where the test reads its dates.
   */
  const writerLists = (
    names: string[],
    initName = WRITER_INIT_NAME,
    datedMs?: number
  ): void => {
    const dateOf = (at: number): string[] =>
      datedMs == null
        ? []
        : [
            `#EXT-X-PROGRAM-DATE-TIME:${new Date(datedMs + at * 4000).toISOString()}`
          ]
    writeFileSync(
      join(dir, WRITER_PLAYLIST_NAME),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:3',
        `#EXT-X-MAP:URI="${initName}"`,
        ...names.flatMap((name, at) => [
          '#EXTINF:4.000000,',
          ...dateOf(at),
          name
        ]),
        ''
      ].join('\n')
    )
  }
  /** Where the wall clock puts a return: the program dates trail by 1.4 s. */
  const estimateSec = (videoStartMs: number): number =>
    (writerStartedAt - videoStartMs - 1400) / 1000
  /**
   * Runs `closes` inside one look by the stamper, as it asks whether the
   * return's first piece is there. `seen` is what that look then finds.
   */
  const stampWhile = (closes: () => void, seen: 'before' | 'after'): void => {
    // The module object itself: the stamper reads `existsSync` off it.
    const fs = require('fs') as { existsSync: typeof existsSync }
    const exists = fs.existsSync
    let closed = false
    fs.existsSync = path => {
      const before = exists(path)
      if (closed || !String(path).endsWith('seg000003.m4s')) return before
      closed = true
      closes()
      return seen === 'before' ? before : exists(path)
    }
    try {
      stampNow()
    } finally {
      fs.existsSync = exists
    }
    expect(closed, 'the stamper looked for the piece').equals(true)
  }
  /**
   * Fails the next `times` calls of `method` on the file called `name`, and
   * returns what puts the real one back.
   */
  const failing = (
    method: 'openSync' | 'readFileSync' | 'renameSync',
    name: string,
    times: number
  ): (() => void) => {
    const fs = require('fs') as Record<string, (...args: unknown[]) => unknown>
    const real = fs[method]
    let left = times
    fs[method] = (...args) => {
      if (left > 0 && basename(String(args[0])) === name) {
        left -= 1
        throw new Error('EMFILE: too many open files')
      }
      return real(...args)
    }
    return () => {
      fs[method] = real
    }
  }

  /** The pieces `look` opens or reads whole, once for each time it does. */
  const piecesReadBy = (look: () => void): string[] => {
    const fs = require('fs') as Record<string, (...args: unknown[]) => unknown>
    const { openSync: open, readFileSync: read } = fs
    const names: string[] = []
    const noting =
      (real: (...args: unknown[]) => unknown) =>
      (...args: unknown[]): unknown => {
        const name = basename(String(args[0]))
        if (/^seg\d+\.m4s$/.test(name)) names.push(name)
        return real(...args)
      }
    fs.openSync = noting(open)
    fs.readFileSync = noting(read)
    try {
      look()
    } finally {
      fs.openSync = open
      fs.readFileSync = read
    }
    return names
  }

  beforeEach(function () {
    // Each writer owns its files, including while a previous child exits.
    dir = mkdtempSync(join(tmpdir(), 'ts-live-reconnect-'))
    argsFile = join(dir, 'writer-args.txt')
    ffmpegPath = join(dir, 'ffmpeg.sh')
    writerStartedAt = 0
    started = []
    originalSpawn = processes.spawn
    processes.spawn = ((...args: Parameters<typeof spawn>) => {
      if (args[0] === ffmpegPath) writerStartedAt = Date.now()
      const child = originalSpawn(...args)
      started.push(child)
      return child
    }) as typeof spawn
    writeFileSync(
      ffmpegPath,
      // Real FFmpeg emits progress as well as filesystem events. Exercise
      // that transport without depending on platform watcher delivery.
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsFile}\nwhile true; do echo out_time_us=0; sleep 0.05; done\n`
    )
    chmodSync(ffmpegPath, 0o755)
    resetForTest()
    configure(ffmpegPath)
  })

  afterEach(async function () {
    processes.spawn = originalSpawn
    resetForTest()
    // The reset asks a writer to stop and does not wait. One that is still
    // starting can make a file in the folder while it is being removed.
    // Its `exit` event says nothing here: some tests swallow it.
    const running = (child: ChildProcess): boolean =>
      child.pid != null && child.exitCode == null && child.signalCode == null
    for (const child of started) {
      if (running(child)) child.kill('SIGKILL')
    }
    while (started.some(running)) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('never lets the writer close the playlist, and dates every segment', async function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    const args = await writerArgs()
    const flags = argAfter(args, '-hls_flags')?.split('+') ?? []
    expect(flags).includes('omit_endlist')
    expect(flags).includes('program_date_time')
    // A first run starts a playlist rather than continuing one.
    expect(flags).not.includes('append_list')
    expect(flags).not.includes('discont_start')
    expect(argAfter(args, '-start_number')).equals('0')
    expect(args).not.includes('-output_ts_offset')
    // A keyframe a frame early still cuts the segment.
    expect(argAfter(args, '-hls_time')).equals('3.95')
  })

  it('carries on the recording it finds in a playlist of its own, numbered after what is there', async function () {
    writeFileSync(
      join(dir, 'master.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXTINF:4.000000,',
        'seg000000.m4s',
        '#EXTINF:4.000000,',
        'seg000001.m4s',
        '#EXTINF:3.960000,',
        'seg000002.m4s',
        // Closed past the reconnect grace, and now the publisher is back.
        '#EXT-X-ENDLIST',
        ''
      ].join('\n')
    )
    for (const name of ['seg000000.m4s', 'seg000001.m4s', 'seg000002.m4s'])
      writeFileSync(join(dir, name), 'x')

    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    const args = await writerArgs()
    const flags = argAfter(args, '-hls_flags')?.split('+') ?? []
    // Its own playlist and init segment: the ingest lists its segments behind
    // the join, and `init.mp4` is never FFmpeg's to empty.
    expect(flags).not.includes('append_list')
    expect(flags).not.includes('discont_start')
    expect(argAfter(args, '-hls_fmp4_init_filename')).equals(WRITER_INIT_NAME)
    expect(args.at(-1)).equals(join(dir, WRITER_PLAYLIST_NAME))
    // Numbered after the last segment, so nothing already listed is renamed.
    expect(argAfter(args, '-start_number')).equals('3')
    // The continuation offset is applied to the new segments after they are
    // closed. The muxer is not asked to shift timestamps it has already written.
    expect(args).not.includes('-output_ts_offset')
    expect(readFileSync(join(dir, 'master.m3u8'), 'utf8')).not.contains(
      '#EXT-X-ENDLIST'
    )
  })

  it('starts the next segments at the wall clock, hole included', async function () {
    const awayMs = 30_000
    const mediaMs = 11_960
    const first = new Date(Date.now() - awayMs - mediaMs)
    const pdt = first.toISOString().replace(/\.\d{3}Z$/, '.000Z')
    writeFileSync(
      join(dir, 'master.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-MAP:URI="init.mp4"',
        `#EXT-X-PROGRAM-DATE-TIME:${pdt}`,
        '#EXTINF:4.000000,',
        'seg000000.m4s',
        '#EXTINF:4.000000,',
        'seg000001.m4s',
        '#EXTINF:3.960000,',
        'seg000002.m4s',
        ''
      ].join('\n')
    )
    for (const name of ['seg000000.m4s', 'seg000001.m4s', 'seg000002.m4s'])
      writeFileSync(join(dir, name), 'x')

    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    const args = await writerArgs()
    expect(args).not.includes('-output_ts_offset')
  })

  it('stamps a segment the restarted writer closes and leaves the earlier part', async function () {
    const box = (type: string, payload: Buffer): Buffer => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(payload.length + 8, 0)
      head.write(type, 4, 'latin1')
      return Buffer.concat([head, payload])
    }
    const mdhd = Buffer.alloc(16)
    mdhd.writeUInt32BE(1000, 12)
    const tkhd = Buffer.alloc(16)
    tkhd.writeUInt32BE(1, 12)
    const init = Buffer.concat([
      box('ftyp', Buffer.alloc(8)),
      box(
        'moov',
        box(
          'trak',
          Buffer.concat([
            box('tkhd', tkhd),
            box(
              'mdia',
              Buffer.concat([box('mdhd', mdhd), box('hdlr', Buffer.alloc(12))])
            )
          ])
        )
      )
    ])
    const segment = (earliest: number): Buffer => {
      const sidx = Buffer.alloc(24)
      sidx.writeUInt32BE(1000, 8)
      sidx.writeUInt32BE(earliest, 12)
      const tfhd = Buffer.alloc(8)
      tfhd.writeUInt32BE(1, 4)
      const tfdt = Buffer.alloc(8)
      tfdt.writeUInt32BE(earliest, 4)
      return Buffer.concat([
        box('sidx', sidx),
        box(
          'moof',
          box('traf', Buffer.concat([box('tfhd', tfhd), box('tfdt', tfdt)]))
        )
      ])
    }
    writeFileSync(join(dir, 'init.mp4'), init)
    const prior = segment(0)
    writeFileSync(join(dir, 'seg000000.m4s'), prior)
    const pdt = new Date(Date.now() - 30_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, '.000Z')
    writeFileSync(
      join(dir, 'master.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-MAP:URI="init.mp4"',
        `#EXT-X-PROGRAM-DATE-TIME:${pdt}`,
        '#EXTINF:4.000000,',
        'seg000000.m4s',
        ''
      ].join('\n')
    )
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    await writerArgs()
    // The stamper runs on every watch event and progress line for the rest
    // of the game, so it never lists the whole directory.
    // The module object itself: the splitter reads `readdirSync` off it.
    const fs = require('fs') as { readdirSync: typeof readdirSync }
    const readdir = fs.readdirSync
    const listings: string[] = []
    fs.readdirSync = ((path: string, ...rest: unknown[]) => {
      listings.push(String(path))
      return (readdir as (...args: unknown[]) => unknown)(path, ...rest)
    }) as typeof readdir
    writeFileSync(join(dir, 'seg000001.m4s'), segment(0))
    const placed = async (name: string): Promise<number | undefined> =>
      timelineStartSec(init, readFileSync(join(dir, name)))
    writerForTest(KEY)?.stderr?.emit(
      'data',
      Buffer.from('out_time_us=1000000\n')
    )
    let moved = await placed('seg000001.m4s')
    try {
      for (let i = 0; i < 50 && !(moved != null && moved > 10); i++) {
        await new Promise(resolve => setTimeout(resolve, 40))
        moved = await placed('seg000001.m4s')
      }
    } finally {
      fs.readdirSync = readdir
    }
    expect(moved ?? 0).closeTo(30, 2)
    expect(logs.join('\n')).contains('by the wall clock: no frame wall clocks')
    expect(listings.filter(path => path.startsWith(dir))).deep.equals([])
    expect(readFileSync(join(dir, 'seg000000.m4s')).equals(prior)).equals(true)
    writeFileSync(join(dir, 'seg000002.m4s'), segment(0))
    await clearLiveSettled(KEY, 'ended')
    let tail = await placed('seg000002.m4s')
    for (let i = 0; i < 20 && !(tail != null && tail > 10); i++) {
      await new Promise(resolve => setTimeout(resolve, 40))
      tail = await placed('seg000002.m4s')
    }
    expect(tail ?? 0).closeTo(30, 2)
    expect(readFileSync(join(dir, 'seg000000.m4s')).equals(prior)).equals(true)
    const tfdt = readFileSync(join(dir, 'seg000001.m4s')).indexOf('tfdt')
    expect(
      readFileSync(join(dir, 'seg000001.m4s')).readUInt32BE(tfdt + 8)
    ).greaterThan(10_000)
  })

  /**
   * A first publish of three segments (11.96 s) on the disk, stamped from
   * nought, with the program dates an HLS writer gives them: `pdtLagMs` after
   * the video's start, which is how far the writer trailed the capture.
   */
  it('places a returning publish where its frame wall clocks say, so the hole is the absence', async function () {
    // The publisher was away for 30 s, and its first picture back was
    // captured 0.3 s ago. The writer's program date trailed the first
    // publish's capture by 1.4 s, so the wall clock would put it 1.1 s early.
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init, listed } = firstPublishOnDisk(videoStartMs)
    expect(finalSegments('missing')).equals(undefined)
    const initBefore = readFileSync(join(dir, 'init.mp4'))
    setLive(KEY, { ...spec(), videoStartMs })
    forcePublishForTest(KEY, true)
    await writerArgs()
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    )
    const start = await placedAt(init, 'seg000003.m4s')
    expect([...finalSegments('liv_test')!]).include.members([
      'seg000000.m4s',
      'seg000001.m4s',
      'seg000002.m4s'
    ])
    expect(start ?? 0).closeTo(41.96, 0.001)
    expect((start ?? 0) - 11.96).closeTo(30, 0.001)
    // The init segment and everything listed before the return are as they were.
    expect(readFileSync(join(dir, 'init.mp4')).equals(initBefore)).equals(true)
    listed.forEach((bytes, at) => {
      expect(readFileSync(join(dir, `seg00000${at}.m4s`)).equals(bytes)).equals(
        true
      )
    })
    expect(logs.join('\n')).contains('by its frame wall clocks')
  })

  it('answers which pieces are final from one stat while the playlist is unchanged, and reads only what it added once it grows', async function () {
    const listing = (count: number): string =>
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MAP:URI="init.mp4"',
        ...Array.from({ length: count }, (_, n) => [
          '#EXTINF:4.000000,',
          `seg${String(n).padStart(6, '0')}.m4s`
        ]).flat(),
        ''
      ].join('\n')
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    await writerArgs()
    writeFileSync(join(dir, 'master.m3u8'), listing(2))
    // The module object itself: the splitter reads `readFileSync` off it.
    const fs = require('fs') as {
      readFileSync: typeof readFileSync
      openSync: typeof openSync
    }
    const read = fs.readFileSync
    const open = fs.openSync
    const reads: string[] = []
    const opens: string[] = []
    fs.readFileSync = ((path: string, ...rest: unknown[]) => {
      if (String(path).startsWith(dir)) reads.push(basename(String(path)))
      return (read as (...args: unknown[]) => unknown)(path, ...rest)
    }) as typeof read
    fs.openSync = ((path: string, ...rest: unknown[]) => {
      if (String(path).startsWith(dir)) opens.push(basename(String(path)))
      return (open as (...args: unknown[]) => unknown)(path, ...rest)
    }) as typeof open
    try {
      const first = finalSegments('liv_test')
      expect([...first!]).deep.equals(['seg000000.m4s', 'seg000001.m4s'])
      expect(reads).deep.equals(['master.m3u8'])
      reads.length = 0
      opens.length = 0
      // One tick a second, for every stream: nothing changed, nothing read.
      for (let tick = 0; tick < 5; tick++)
        expect(finalSegments('liv_test')).equals(first)
      expect(reads).deep.equals([])
      writeFileSync(join(dir, 'master.m3u8'), listing(3))
      expect([...finalSegments('liv_test')!]).deep.equals([
        'seg000000.m4s',
        'seg000001.m4s',
        'seg000002.m4s'
      ])
      // Opened for what it added, not read whole again.
      expect(reads).deep.equals([])
      expect(opens).deep.equals(['master.m3u8'])
    } finally {
      fs.readFileSync = read
      fs.openSync = open
    }
  })

  it('leaves a return its frame wall clocks placed where it is when this server restarts', async function () {
    // The return's writer started 3 s after its first picture was captured,
    // the first publish's 1.4 s after, so the program date listed for the
    // return is 1.6 s past where its pictures were placed.
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    setLive(KEY, { ...spec(), videoStartMs })
    forcePublishForTest(KEY, true)
    await writerArgs()
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    )
    expect((await placedAt(init, 'seg000003.m4s')) ?? 0).closeTo(41.96, 0.001)
    appendFileSync(
      join(dir, 'master.m3u8'),
      [
        '#EXT-X-DISCONTINUITY',
        `#EXT-X-PROGRAM-DATE-TIME:${new Date(back + 3000).toISOString()}`,
        '#EXTINF:4.000000,',
        'seg000003.m4s',
        ''
      ].join('\n')
    )
    const placed = readFileSync(join(dir, 'seg000003.m4s'))
    // A deploy mid-game, and the publisher returns once more: the new
    // process remembers nothing of the writers before it.
    resetForTest()
    configure()
    rmSync(argsFile, { force: true })
    setLive(KEY, { ...spec(), videoStartMs })
    forcePublishForTest(KEY, true)
    await writerArgs()
    expect(
      timelineStartSec(init, readFileSync(join(dir, 'seg000003.m4s')))
    ).closeTo(41.96, 0.001)
    expect(readFileSync(join(dir, 'seg000003.m4s')).equals(placed)).equals(true)
  })

  it('places a first piece that closes during a stamp by its clock, and never moves it', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const written = hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    stampWhile(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      writeFileSync(join(dir, 'seg000003.m4s'), written)
      writerLists(['seg000003.m4s'])
    }, 'before')
    // Nobody has looked at its clock yet, so nobody may fetch it.
    expect(bytesOf('seg000003.m4s').equals(written)).equals(true)
    expect(recordingLists('seg000003.m4s')).equals(false)

    stampNow()
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(recordingLists('seg000003.m4s')).equals(true)
    const listed = bytesOf('seg000003.m4s')

    writeFileSync(
      join(dir, 'seg000004.m4s'),
      hevcSegment(4, [wallClockNal(back + 4000), IDR_SLICE])
    )
    writerLists(['seg000003.m4s', 'seg000004.m4s'])
    stampNow()
    expect(startOf(init, 'seg000004.m4s')).closeTo(45.96, 0.001)
    expect(recordingLists('seg000004.m4s')).equals(true)
    expect(bytesOf('seg000003.m4s').equals(listed)).equals(true)
    expect(logs.join('\n')).contains('by its frame wall clocks')
  })

  it('leaves a return where its first piece put it when the server’s clock comes only with the second', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    // The publisher had not measured the server's clock for its first piece,
    // whose pictures carry its own.
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back - 5000, false), IDR_SLICE])
    )
    stampNow()
    const first = startOf(init, 'seg000003.m4s')
    expect(first).closeTo(estimateSec(videoStartMs), 0.25)
    const listed = bytesOf('seg000003.m4s')
    writeFileSync(
      join(dir, 'seg000004.m4s'),
      hevcSegment(4, [wallClockNal(back + 4000), IDR_SLICE])
    )
    stampNow()
    expect(startOf(init, 'seg000004.m4s')).closeTo(first + 4, 0.001)
    expect(bytesOf('seg000003.m4s').equals(listed)).equals(true)
    expect(logs.join('\n')).contains('by the wall clock: no frame wall clocks')
  })

  it('places a return by a clock corrected partway through its first piece', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    // The first picture alone is longer than the opening bytes read first.
    const big = Buffer.concat([IDR_SLICE, Buffer.alloc(300_000, 0x55)])
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back - 5000, false), big], {
        later: [{ decodeSec: 2, nals: [wallClockNal(back + 2000), IDR_SLICE] }]
      })
    )
    stampNow()
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(logs.join('\n')).contains('by its frame wall clocks')
  })

  it('places nothing while a writer’s own init segment is missing', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    // The last part listed has an init segment of its own, so this writer's
    // is its own too.
    writeFileSync(join(dir, 'init000002.mp4'), init)
    const master = join(dir, LIVE_PLAYLIST_NAME)
    writeFileSync(
      master,
      readFileSync(master, 'utf8').replace(
        '#EXTINF:3.960000,',
        '#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init000002.mp4"\n#EXTINF:3.960000,'
      )
    )
    await comesBack(videoStartMs)
    const written = hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    writeFileSync(join(dir, 'seg000003.m4s'), written)
    writerLists(['seg000003.m4s'], 'init000003.mp4')
    stampNow()
    expect(bytesOf('seg000003.m4s').equals(written)).equals(true)
    expect(recordingLists('seg000003.m4s')).equals(false)
    expect(logs.join('\n')).not.contains('continuation placed')

    writeFileSync(join(dir, 'init000003.mp4'), init)
    stampNow()
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(recordingLists('seg000003.m4s')).equals(true)
  })

  it('places nothing while a sharing writer’s init segment is not whole', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init: previous } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const timescale = 45_000
    const own = configuredInit(parameterSetNals(1), undefined, { timescale })
    const written = hevcSegment(0, [wallClockNal(back), IDR_SLICE], {
      timescale
    })
    writeFileSync(join(dir, WRITER_INIT_NAME), own.subarray(0, own.length - 9))
    writeFileSync(join(dir, 'seg000003.m4s'), written)
    writerLists(['seg000003.m4s'])
    stampNow()
    expect(bytesOf('init.mp4').equals(previous)).equals(true)
    expect(bytesOf('seg000003.m4s').equals(written)).equals(true)
    expect(recordingLists('seg000003.m4s')).equals(false)
    expect(logs.join('\n')).not.contains('continuation placed')

    writeFileSync(join(dir, WRITER_INIT_NAME), own)
    stampNow()
    expect(bytesOf('init.mp4').equals(own)).equals(true)
    expect(
      readFrameWall(own, bytesOf('seg000003.m4s'))?.pictureSec ?? 0
    ).closeTo(41.96, 0.001)
    expect(recordingLists('seg000003.m4s')).equals(true)
  })

  it('reads a piece with its own init segment when both close during the stamp’s look', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    // The recording's picture is track 1, which is this writer's sound.
    const own = configuredInit(parameterSetNals(1), undefined, {
      soundFirst: true
    })
    stampWhile(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), own)
      writeFileSync(
        join(dir, 'seg000003.m4s'),
        hevcSegment(0, [wallClockNal(back), IDR_SLICE], { soundFirst: true })
      )
    }, 'after')
    expect(bytesOf('init.mp4').equals(own)).equals(true)
    expect(
      readFrameWall(own, bytesOf('seg000003.m4s'))?.pictureSec ?? 0
    ).closeTo(41.96, 0.001)
    expect(logs.join('\n')).contains('by its frame wall clocks')
  })

  it('places a return by its clock however late its first piece closes', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const now = Date.now
    Date.now = () => now() + 25_000
    try {
      stampNow()
      writeFileSync(
        join(dir, 'seg000003.m4s'),
        hevcSegment(0, [wallClockNal(back), IDR_SLICE])
      )
      stampNow()
    } finally {
      Date.now = now
    }
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(logs.join('\n')).contains('by its frame wall clocks')
  })

  it('places two pieces found at once by the first usable clock in them', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back - 5000, false), IDR_SLICE])
    )
    writeFileSync(
      join(dir, 'seg000004.m4s'),
      hevcSegment(4, [wallClockNal(back + 4000), IDR_SLICE])
    )
    stampNow()
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(startOf(init, 'seg000004.m4s')).closeTo(45.96, 0.001)
  })

  /** A piece whose picture run counts more samples than it holds. */
  const damaged = (bytes: Buffer): Buffer => {
    const out = Buffer.from(bytes)
    out.writeUInt32BE(0xffff, out.lastIndexOf('trun') + 8)
    return out
  }

  it('settles a return whose first piece cannot be parsed at the wall clock', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const first = damaged(hevcSegment(0, [wallClockNal(back), IDR_SLICE]))
    expect(() => readFrameWall(init, first)).throws(/runs past its end/)
    writeFileSync(join(dir, 'seg000003.m4s'), first)
    stampNow()
    const start = startOf(init, 'seg000003.m4s')
    expect(start).closeTo(estimateSec(videoStartMs), 0.25)
    expect(logs.join('\n')).contains('by the wall clock: no frame wall clocks')
    const listed = bytesOf('seg000003.m4s')
    writeFileSync(
      join(dir, 'seg000004.m4s'),
      hevcSegment(4, [wallClockNal(back + 4000), IDR_SLICE])
    )
    stampNow()
    expect(startOf(init, 'seg000004.m4s')).closeTo(start + 4, 0.001)
    expect(bytesOf('seg000003.m4s').equals(listed)).equals(true)
  })

  it('passes over a piece that cannot be parsed for the clock of the next', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      damaged(hevcSegment(0, [wallClockNal(back), IDR_SLICE]))
    )
    writeFileSync(
      join(dir, 'seg000004.m4s'),
      hevcSegment(4, [wallClockNal(back + 4000), IDR_SLICE])
    )
    stampNow()
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(startOf(init, 'seg000004.m4s')).closeTo(45.96, 0.001)
  })

  it('looks again at a piece it could not read, rather than going by the wall clock', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const written = hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    writeFileSync(join(dir, WRITER_INIT_NAME), init)
    writeFileSync(join(dir, 'seg000003.m4s'), written)
    writerLists(['seg000003.m4s'])
    const restore = failing('openSync', 'seg000003.m4s', 1)
    try {
      stampNow()
      expect(bytesOf('seg000003.m4s').equals(written)).equals(true)
      expect(recordingLists('seg000003.m4s')).equals(false)
      expect(logs.join('\n')).not.contains('continuation placed')
      stampNow()
    } finally {
      restore()
    }
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(recordingLists('seg000003.m4s')).equals(true)
    expect(logs.join('\n')).contains('by its frame wall clocks')
  })

  it('reads each piece for its clock once, however long another cannot be read', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const names = ['seg000003.m4s', 'seg000004.m4s', 'seg000005.m4s']
    writeFileSync(join(dir, names[0]), hevcSegment(0, [IDR_SLICE]))
    writeFileSync(join(dir, names[1]), hevcSegment(4, [IDR_SLICE]))
    // An hour out: a clock nobody set, not a capture.
    writeFileSync(
      join(dir, names[2]),
      hevcSegment(8, [wallClockNal(back - 3_600_000), IDR_SLICE])
    )
    const restore = failing('openSync', names[0], 3)
    try {
      expect(piecesReadBy(stampNow)).to.include.members(names)
      expect(piecesReadBy(stampNow)).deep.equals([names[0]])
      // One that closes meanwhile is read, once.
      names.push('seg000006.m4s')
      writeFileSync(join(dir, names[3]), hevcSegment(12, [IDR_SLICE]))
      expect(new Set(piecesReadBy(stampNow))).deep.equals(
        new Set([names[0], names[3]])
      )
      expect(logs.join('\n')).not.contains('continuation placed')
      stampNow()
    } finally {
      restore()
    }
    const start = startOf(init, names[0])
    expect(start).closeTo(estimateSec(videoStartMs), 0.25)
    expect(startOf(init, names[3])).closeTo(start + 12, 0.001)
    expect(logs.join('\n')).contains(
      'by the wall clock: none of its frame wall clocks usable'
    )
  })

  it('places a return by the next piece’s clock when the first cannot be read', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    )
    writeFileSync(
      join(dir, 'seg000004.m4s'),
      hevcSegment(4, [wallClockNal(back + 4000), IDR_SLICE])
    )
    const restore = failing('openSync', 'seg000003.m4s', 1)
    try {
      stampNow()
    } finally {
      restore()
    }
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(startOf(init, 'seg000004.m4s')).closeTo(45.96, 0.001)
  })

  /**
   * Ends a return's writer just after `closes`, which writes its last files
   * and returns what puts back anything it made fail. Only the looks the exit
   * handling takes see them.
   */
  async function endsAfter(closes: () => () => void): Promise<void> {
    const writer = writerForTest(KEY)!
    let restore = (): void => {}
    // Ahead of the exit handling, so its own looks are the only ones.
    writer.prependOnceListener('exit', () => {
      restore = closes()
    })
    await new Promise<void>(resolve => {
      writer.once('exit', () => {
        restore()
        resolve()
      })
      writer.kill('SIGKILL')
    })
  }

  /**
   * Ends a return's writer just after it closes its only piece, with its init
   * segment failing its first `failures` renames over `init.mp4`. The
   * recording's picture is track 1, which is this writer's sound, so only its
   * own init segment reads the piece.
   */
  async function endsUnrenamed(failures: number): Promise<Buffer> {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const own = configuredInit(parameterSetNals(1), undefined, {
      soundFirst: true
    })
    await endsAfter(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), own)
      writeFileSync(
        join(dir, 'seg000003.m4s'),
        hevcSegment(0, [wallClockNal(back), IDR_SLICE], { soundFirst: true })
      )
      writerLists(['seg000003.m4s'])
      return failing('renameSync', WRITER_INIT_NAME, failures)
    })
    return own
  }
  const pictureSecOf = (init: Buffer, name: string): number =>
    readFrameWall(init, bytesOf(name))?.pictureSec ?? Number.NaN

  it('looks once more as a writer ends when its init segment could not be renamed', async function () {
    const own = await endsUnrenamed(1)
    expect(pictureSecOf(own, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(recordingLists('seg000003.m4s')).equals(true)
  })

  it('places a writer that ended with its init segment never renamed, before anybody lists it', async function () {
    const own = await endsUnrenamed(Number.POSITIVE_INFINITY)
    expect(existsSync(join(dir, WRITER_INIT_NAME)), 'unrenamed').equals(true)
    expect(recordingLists('seg000003.m4s')).equals(false)
    expect(pictureSecOf(own, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(logs.join('\n')).contains('by its frame wall clocks')

    // The camera never comes back: the close lists what the writer left.
    const placed = bytesOf('seg000003.m4s')
    expect(absorbWriterPlaylist(dir)).equals(true)
    expect(bytesOf('init.mp4').equals(own)).equals(true)
    expect(recordingLists('seg000003.m4s')).equals(true)
    expect(bytesOf('seg000003.m4s').equals(placed)).equals(true)
  })

  it('goes by the wall clock as a writer ends when a piece could not be read for its clock', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const estimate = estimateSec(videoStartMs)
    await endsAfter(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      writeFileSync(join(dir, 'seg000003.m4s'), hevcSegment(0, [IDR_SLICE]))
      writeFileSync(join(dir, 'seg000004.m4s'), hevcSegment(4, [IDR_SLICE]))
      writerLists(['seg000003.m4s', 'seg000004.m4s'])
      // Both looks for its clock, and not the read that stamps it.
      return failing('openSync', 'seg000003.m4s', 2)
    })
    const start = startOf(init, 'seg000003.m4s')
    expect(start).closeTo(estimate, 0.25)
    expect(startOf(init, 'seg000004.m4s')).closeTo(start + 4, 0.001)
    expect(recordingLists('seg000004.m4s')).equals(true)
    expect(logs.join('\n')).contains('by the wall clock: no frame wall clocks')
  })

  it('lists nothing of an ended writer that could not be stamped, until the close puts it at its program date', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    const written = hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    await endsAfter(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      writeFileSync(join(dir, 'seg000003.m4s'), written)
      writerLists(['seg000003.m4s'], WRITER_INIT_NAME, back)
      const restores = [
        failing('renameSync', WRITER_INIT_NAME, 2),
        // The stamped copy cannot go over the piece either.
        failing(
          'renameSync',
          `seg000003.m4s.${process.pid}.stamp`,
          Number.POSITIVE_INFINITY
        )
      ]
      return () => {
        for (const restore of restores.reverse()) restore()
      }
    })
    expect(existsSync(join(dir, WRITER_INIT_NAME)), 'unrenamed').equals(false)
    expect(bytesOf('seg000003.m4s').equals(written)).equals(true)
    expect(recordingLists('seg000003.m4s')).equals(false)

    // The fault has cleared, and the camera never comes back. The program
    // dates trail the timeline by 1.4 s.
    expect(absorbLastWriter(dir)).equals(undefined)
    expect(recordingLists('seg000003.m4s')).equals(true)
    expect(startOf(init, 'seg000003.m4s')).closeTo(40.56, 0.001)
    expect(pictureSecOf(init, 'seg000003.m4s')).closeTo(40.56, 0.001)
    // Listed, it stays: a second close finds nothing to do.
    const closed = [bytesOf('seg000003.m4s'), bytesOf(LIVE_PLAYLIST_NAME)]
    expect(absorbLastWriter(dir)).equals(undefined)
    expect(bytesOf('seg000003.m4s').equals(closed[0])).equals(true)
    expect(bytesOf(LIVE_PLAYLIST_NAME).equals(closed[1])).equals(true)
  })

  it('puts every piece of an ended writer whose init segment could not be read in its place at the close', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    await endsAfter(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      for (const at of [0, 1, 2, 3, 4]) {
        writeFileSync(
          join(dir, `seg00000${3 + at}.m4s`),
          hevcSegment(at * 4, [wallClockNal(back + at * 4000), IDR_SLICE])
        )
      }
      writerLists(
        [3, 4, 5, 6, 7].map(at => `seg00000${at}.m4s`),
        WRITER_INIT_NAME,
        back
      )
      return failing('readFileSync', 'init.mp4', Number.POSITIVE_INFINITY)
    })
    expect(recordingLists('seg000003.m4s')).equals(false)

    // The last two start past the end of what is listed on their own clock.
    expect(startOf(init, 'seg000007.m4s')).equals(16)
    expect(absorbLastWriter(dir)).equals(undefined)
    for (const at of [0, 1, 2, 3, 4]) {
      const name = `seg00000${3 + at}.m4s`
      expect(recordingLists(name), name).equals(true)
      expect(startOf(init, name), name).closeTo(40.56 + at * 4, 0.001)
    }
  })

  /** Ends a return's writer with the second of its three pieces unstamped. */
  async function endsWithOneUnstamped(): Promise<Buffer> {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    await endsAfter(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      for (const at of [0, 1, 2]) {
        writeFileSync(
          join(dir, `seg00000${3 + at}.m4s`),
          hevcSegment(at * 4, [wallClockNal(back + at * 4000), IDR_SLICE])
        )
      }
      // Dated so far past their frame wall clocks that a look at the dates
      // alone would take the pieces for unstamped.
      writerLists(
        ['seg000003.m4s', 'seg000004.m4s', 'seg000005.m4s'],
        WRITER_INIT_NAME,
        back + 5000
      )
      return failing(
        'renameSync',
        `seg000004.m4s.${process.pid}.stamp`,
        Number.POSITIVE_INFINITY
      )
    })
    expect(startOf(init, 'seg000004.m4s')).equals(4)
    expect(startOf(init, 'seg000005.m4s')).closeTo(49.96, 0.001)
    expect(recordingLists('seg000003.m4s')).equals(true)
    expect(recordingLists('seg000004.m4s')).equals(false)
    return init
  }

  it('puts a piece an ended writer could not stamp between its others at the close, and nothing moves them after', async function () {
    const init = await endsWithOneUnstamped()
    const listed = bytesOf('seg000003.m4s')
    expect(absorbLastWriter(dir)).equals(undefined)
    expect(startOf(init, 'seg000004.m4s')).closeTo(45.96, 0.001)
    const names = ['seg000003.m4s', 'seg000004.m4s', 'seg000005.m4s']
    const closed = readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(closed.match(/^seg\d+\.m4s$/gm)?.slice(-3)).deep.equals(names)
    expect(bytesOf('seg000003.m4s').equals(listed)).equals(true)

    // A camera back after the close judges none of them by its date.
    const before = names.map(bytesOf)
    expect(await recoverUnstampedSegments(dir, closed, 100)).deep.equals([])
    names.forEach((name, at) => {
      expect(bytesOf(name).equals(before[at]), name).equals(true)
    })
  })

  it('closes without the one piece that still cannot be stamped, and keeps those after it in order', async function () {
    const init = await endsWithOneUnstamped()
    const restore = failing(
      'renameSync',
      `seg000004.m4s.${process.pid}.stamp`,
      Number.POSITIVE_INFINITY
    )
    try {
      expect(absorbLastWriter(dir)).contains('; seg000004.m4s stay unlisted')
    } finally {
      restore()
    }
    const closed = readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(
      closed.match(/^(?:seg\d+\.m4s|#EXT-X-DISC.*)$/gm)?.slice(-4)
    ).deep.equals([
      '#EXT-X-DISCONTINUITY',
      'seg000003.m4s',
      '#EXT-X-DISCONTINUITY',
      'seg000005.m4s'
    ])
    expect(startOf(init, 'seg000004.m4s'), 'as it was written').equals(4)
    // Neither a second close nor the next writer puts it after a later one.
    expect(absorbLastWriter(dir)).contains('; seg000004.m4s stay unlisted')
    expect(absorbWriterPlaylist(dir)).equals(true)
    expect(readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')).equals(closed)
  })

  // This server died under a camera's second publish, and the camera returns.
  // The dates trail the timeline by 1.4 s, so by them the pieces it left
  // belong at 40.56 s and 44.56 s, or 5 s later where they are dated so.
  for (const [what, initName, atSec, datedAfterMs, cut] of [
    ['unplaced pieces', WRITER_INIT_NAME, 0, 0, false],
    ['unplaced pieces with their own init', 'init000003.mp4', 0, 0, false],
    ['an unreadable piece', WRITER_INIT_NAME, 0, 0, true],
    ['placed pieces', WRITER_INIT_NAME, 40.56, 5000, false]
  ] as const) {
    it(`lists what a crashed writer left at its final bytes when the camera returns: ${what}`, async function () {
      const back = Date.now() - 300
      const videoStartMs = back - 41_960
      const { init } = firstPublishOnDisk(videoStartMs)
      const names = ['seg000003.m4s', 'seg000004.m4s']
      writeFileSync(join(dir, initName), init)
      names.forEach((name, at) => {
        const written = hevcSegment(atSec + at * 4, [IDR_SLICE])
        writeFileSync(
          join(dir, name),
          cut && at === 0 ? written.subarray(0, 20) : written
        )
      })
      writerLists(names, initName, back + datedAfterMs)
      const written = names.map(bytesOf)

      // Each piece as it is when a playlist naming it first goes into place.
      const listedAs = new Map<string, Buffer>()
      const fs = require('fs') as { renameSync: typeof renameSync }
      const real = fs.renameSync
      fs.renameSync = (from, to) => {
        real(from, to)
        if (basename(String(to)) !== LIVE_PLAYLIST_NAME) return
        for (const name of names) {
          if (recordingLists(name) && !listedAs.has(name)) {
            listedAs.set(name, bytesOf(name))
          }
        }
      }
      try {
        await comesBack(videoStartMs)
        // And the return itself: its first piece closes and is listed.
        let next: string[] = []
        for (let i = 0; i < 250 && !next.includes('-start_number'); i++) {
          await new Promise(resolve => setTimeout(resolve, 20))
          if (!existsSync(argsFile)) continue
          next = readFileSync(argsFile, 'utf8').trim().split('\n')
        }
        expect(argAfter(next, '-start_number')).equals('5')
        const nextInit = argAfter(next, '-hls_fmp4_init_filename')!
        writeFileSync(join(dir, nextInit), init)
        writeFileSync(
          join(dir, 'seg000005.m4s'),
          hevcSegment(0, [wallClockNal(back + 20_000), IDR_SLICE])
        )
        writerLists(['seg000005.m4s'], nextInit)
        stampNow()
      } finally {
        fs.renameSync = real
      }

      expect(recordingLists('seg000005.m4s')).equals(true)
      expect(startOf(init, 'seg000005.m4s')).greaterThan(48.5)
      const kept = cut ? names.slice(1) : names
      expect([...listedAs.keys()]).deep.equals(kept)
      for (const name of kept) {
        expect(bytesOf(name).equals(listedAs.get(name)!), name).equals(true)
        expect(startOf(init, name), name).closeTo(
          name === names[0] ? 40.56 : 44.56,
          0.001
        )
      }
      if (atSec > 0) expect(names.map(bytesOf)).deep.equals(written)
      if (cut) {
        expect(recordingLists(names[0])).equals(false)
        expect(bytesOf(names[0]).equals(written[0])).equals(true)
        expect(logs.join('\n')).contains('; seg000003.m4s stay unlisted')
      }
    })
  }

  // A revocation finishes the recording without waiting for the writer it
  // ends: the close can come before the stamper has seen the last piece.
  for (const first of ['its first piece', 'a later piece'] as const) {
    it(`never moves a piece the close listed before the stamper got to it: ${first}`, async function () {
      const back = Date.now() - 300
      const videoStartMs = back - 41_960
      const { init } = firstPublishOnDisk(videoStartMs)
      await comesBack(videoStartMs)
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      const names: string[] = []
      const closes = (): string => {
        const at = names.length
        const name = `seg00000${3 + at}.m4s`
        names.push(name)
        writeFileSync(
          join(dir, name),
          hevcSegment(at * 4, [wallClockNal(back + at * 4000), IDR_SLICE])
        )
        writerLists(names, WRITER_INIT_NAME, back)
        return name
      }
      if (first === 'a later piece') {
        closes()
        stampNow()
        expect(startOf(init, names[0])).closeTo(41.96, 0.001)
      }

      // The piece closes and the recording is closed, with no look between.
      const last = closes()
      const atClose = startOf(init, last)
      expect(absorbLastWriter(dir)).equals(undefined)
      expect(recordingLists(last)).equals(true)
      expect(startOf(init, last)).greaterThan(atClose + 40)
      const listed = names.map(bytesOf)

      stampNow()
      expect(names.map(bytesOf), 'at the next look').deep.equals(listed)
      // One that closes after is still the stamper's to place and list.
      const next = closes()
      stampNow()
      expect(startOf(init, next)).closeTo(41.96 + (names.length - 1) * 4, 0.001)
      expect(recordingLists(next)).equals(true)
      const all = names.map(bytesOf)
      await clearLiveSettled(KEY, 'streaming permission was removed')
      expect(names.map(bytesOf), 'as the writer ends').deep.equals(all)
      expect(all.slice(0, -1)).deep.equals(listed)
      const playlist = readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
      expect(playlist.match(/^seg\d+\.m4s$/gm)?.slice(3)).deep.equals(names)
    })
  }

  it('stamps at its second look a piece an ended writer’s first could not', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack(videoStartMs)
    await endsAfter(() => {
      writeFileSync(join(dir, WRITER_INIT_NAME), init)
      writeFileSync(
        join(dir, 'seg000003.m4s'),
        hevcSegment(0, [wallClockNal(back), IDR_SLICE])
      )
      writerLists(['seg000003.m4s'])
      return failing('renameSync', `seg000003.m4s.${process.pid}.stamp`, 1)
    })
    expect(startOf(init, 'seg000003.m4s')).closeTo(41.96, 0.001)
    expect(recordingLists('seg000003.m4s')).equals(true)
    const listed = bytesOf(LIVE_PLAYLIST_NAME)
    expect(absorbLastWriter(dir), 'a healthy close').equals(undefined)
    expect(bytesOf(LIVE_PLAYLIST_NAME).equals(listed)).equals(true)
  })

  it('goes by the wall clock, and says why, when a clock puts the return inside what is listed', async function () {
    const back = Date.now() - 300
    // The first publish's pictures end at 11.96 s; this one says 6.96 s.
    const videoStartMs = back - 6_960
    const { init } = firstPublishOnDisk(videoStartMs, 0)
    await comesBack(videoStartMs)
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    )
    stampNow()
    expect(startOf(init, 'seg000003.m4s')).closeTo(11.96, 0.001)
    expect(logs.join('\n')).contains(
      'by the wall clock: none of its frame wall clocks usable'
    )
  })

  it('goes by the wall clock, and says why, when no video start is known', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    await comesBack()
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    )
    stampNow()
    expect(startOf(init, 'seg000003.m4s')).closeTo(
      estimateSec(videoStartMs),
      0.25
    )
    expect(logs.join('\n')).contains(
      'by the wall clock: none of its frame wall clocks usable'
    )
  })

  it('keeps the wall clock for a publisher that sends no frame wall clocks, or an unbelievable one', async function () {
    const back = Date.now() - 300
    const videoStartMs = back - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    setLive(KEY, { ...spec(), videoStartMs })
    forcePublishForTest(KEY, true)
    await writerArgs()
    // An hour out: a clock nobody set, not a capture.
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back - 3_600_000), IDR_SLICE])
    )
    const expectedSec = (writerStartedAt - videoStartMs - 1400) / 1000
    expect((await placedAt(init, 'seg000003.m4s')) ?? 0).closeTo(
      expectedSec,
      0.25
    )
    writeFileSync(join(dir, 'seg000004.m4s'), hevcSegment(4, [IDR_SLICE]))
    expect((await placedAt(init, 'seg000004.m4s', 10)) ?? 0).closeTo(
      expectedSec + 4,
      0.25
    )
    expect(events.some(event => event.type === 'publisherPlaced')).equals(false)
    expect(logs.join('\n')).contains(
      'by the wall clock: none of its frame wall clocks usable'
    )
  })

  it('places a return with no frame wall clocks by the wall clock its writer starts at, however long the recovery took', async function () {
    const videoStartMs = Date.now() - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    const firstDateMs = videoStartMs + 1400
    // Each segment the recovery and the timeline's end read takes 0.3 s:
    // a long game's worth of them after this server restarts.
    const promises = require('fs/promises') as {
      open: (...args: unknown[]) => Promise<unknown>
    }
    const open = promises.open
    promises.open = async (...args: unknown[]) => {
      await new Promise(resolve => setTimeout(resolve, 300))
      return await open(...args)
    }
    let startedAt = 0
    try {
      setLive(KEY, { ...spec(), videoStartMs })
      forcePublishForTest(KEY, true)
      await writerArgs()
      startedAt = writerStartedAt
    } finally {
      promises.open = open
    }
    writeFileSync(join(dir, 'seg000003.m4s'), hevcSegment(0, [IDR_SLICE]))
    expect((await placedAt(init, 'seg000003.m4s')) ?? 0).closeTo(
      (startedAt - firstDateMs) / 1000,
      0.25
    )
    expect(logs.join('\n')).contains('by the wall clock: no frame wall clocks')
  })

  it('never puts a return on top of the pictures before it', async function () {
    const back = Date.now() - 300
    // A frame wall clock 0.3 s inside the listed media goes at its end; one
    // 5 s inside is not of this publish at all.
    const videoStartMs = back - 11_960 + 300
    const { init } = firstPublishOnDisk(videoStartMs, 0)
    setLive(KEY, { ...spec(), videoStartMs })
    forcePublishForTest(KEY, true)
    await writerArgs()
    writeFileSync(
      join(dir, 'seg000003.m4s'),
      hevcSegment(0, [wallClockNal(back), IDR_SLICE])
    )
    expect((await placedAt(init, 'seg000003.m4s')) ?? 0).closeTo(11.96, 0.001)
    expect(logs.join('\n')).contains('by its frame wall clocks')
    expect(
      continuationFromCapture(11.96, videoStartMs + 6_960, videoStartMs)
    ).equals(undefined)
    expect(
      continuationFromCapture(11.96, videoStartMs + 20_000, undefined)
    ).equals(undefined)
  })

  it('never puts a return the wall clock places on top of the pictures before it', async function () {
    // The first writer trailed its capture by 1.4 s, so the program-date
    // clock runs 1.4 s behind the timeline. The part after it was placed at
    // its capture time, 10 s, by its frame wall clocks, and its writer
    // trailed by only 0.2 s: its date says 8.8 s and its pictures end at 14 s.
    // A return 0.5 s after that date's end has a wall clock of 13.3 s.
    const firstDateMs = Date.now() - 13_300
    const videoStartMs = firstDateMs - 1400
    const init = hevcInit()
    writeFileSync(join(dir, 'init.mp4'), init)
    writeFileSync(
      join(dir, 'seg000000.m4s'),
      hevcSegment(0, [wallClockNal(videoStartMs), IDR_SLICE])
    )
    writeFileSync(
      join(dir, 'seg000001.m4s'),
      hevcSegment(10, [wallClockNal(videoStartMs + 10_000), IDR_SLICE])
    )
    writeFileSync(
      join(dir, 'master.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-MAP:URI="init.mp4"',
        `#EXT-X-PROGRAM-DATE-TIME:${new Date(firstDateMs).toISOString()}`,
        '#EXTINF:4.000000,',
        'seg000000.m4s',
        `#EXT-X-PROGRAM-DATE-TIME:${new Date(firstDateMs + 8800).toISOString()}`,
        '#EXTINF:4.000000,',
        'seg000001.m4s',
        ''
      ].join('\n')
    )
    setLive(KEY, { ...spec(), videoStartMs })
    forcePublishForTest(KEY, true)
    await writerArgs()
    // Streaming software: no frame wall clocks, so the wall clock settles it.
    writeFileSync(join(dir, 'seg000002.m4s'), hevcSegment(0, [IDR_SLICE]))
    expect((await placedAt(init, 'seg000002.m4s')) ?? 0).closeTo(14, 0.001)
    expect(logs.join('\n')).contains('by the wall clock: no frame wall clocks')
  })

  it('tells the controller where a first publish starts, from its first picture’s wall clock', async function () {
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    await writerArgs()
    const captured = Date.now() - 900
    writeFileSync(join(dir, 'init.mp4'), hevcInit())
    writeFileSync(
      join(dir, 'seg000000.m4s'),
      hevcSegment(0.2, [wallClockNal(captured), IDR_SLICE])
    )
    writerForTest(KEY)?.stderr?.emit(
      'data',
      Buffer.from('out_time_us=1000000\n')
    )
    let placed: LiveEvent | undefined
    for (let i = 0; i < 100 && placed == null; i++) {
      await new Promise(resolve => setTimeout(resolve, 30))
      placed = events.find(event => event.type === 'publisherPlaced')
    }
    expect(
      placed?.type === 'publisherPlaced' ? placed.startedAt.getTime() : 0
    ).closeTo(captured - 200, 0.001)
    // Said once.
    writeFileSync(
      join(dir, 'seg000001.m4s'),
      hevcSegment(4.2, [wallClockNal(captured + 4000), IDR_SLICE])
    )
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(events.filter(event => event.type === 'publisherPlaced')).length(1)
    // A first writer stamps nothing.
    expect(
      timelineStartSec(hevcInit(), readFileSync(join(dir, 'seg000001.m4s')))
    ).closeTo(4.2, 1e-9)
  })

  it('believes a writer’s zero only near when the writer started', function () {
    const started = 1_790_000_000_000
    expect(
      writerZeroCapturedAt(
        { capturedAtMs: started + 3000, pictureSec: 4 },
        started
      )
    ).equals(started - 1000)
    expect(
      writerZeroCapturedAt(
        { capturedAtMs: started - CAPTURE_LEAD_MAX_MS - 1, pictureSec: 0 },
        started
      )
    ).equals(undefined)
    expect(
      writerZeroCapturedAt(
        { capturedAtMs: started + CAPTURE_LAG_MAX_MS + 1, pictureSec: 0 },
        started
      )
    ).equals(undefined)
    expect(
      writerZeroCapturedAt({ capturedAtMs: Number.NaN, pictureSec: 0 }, started)
    ).equals(undefined)
  })

  /** A playlist whose one segment ended half a minute ago, so a restart reads it. */
  function playlistLeftOpen(): void {
    const pdt = new Date(Date.now() - 30_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, '.000Z')
    writeFileSync(join(dir, 'init.mp4'), 'x')
    writeFileSync(join(dir, 'seg000000.m4s'), 'x')
    writeFileSync(
      join(dir, 'master.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-MAP:URI="init.mp4"',
        `#EXT-X-PROGRAM-DATE-TIME:${pdt}`,
        '#EXTINF:4.000000,',
        'seg000000.m4s',
        ''
      ].join('\n')
    )
  }

  /** How many times the stand-in ffmpeg was started. */
  function spawnCount(): number {
    const path = join(dir, 'writer-spawns.txt')
    try {
      return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean)
        .length
    } catch {
      return 0
    }
  }

  function countSpawns(): void {
    const path = join(dir, 'writer-spawns.txt')
    rmSync(path, { force: true })
    writeFileSync(
      ffmpegPath,
      `#!/bin/sh\necho spawn >> ${path}\nprintf '%s\\n' "$@" > ${argsFile}\nexec sleep 30\n`
    )
    chmodSync(ffmpegPath, 0o755)
  }

  it('does not start a writer when the publisher leaves while the playlist is being read', async function () {
    playlistLeftOpen()
    countSpawns()
    setLive(KEY, spec())
    // The read yields before ffmpeg exists. The stop lands in that gap.
    forcePublishForTest(KEY, true)
    forcePublishForTest(KEY, false)
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(spawnCount()).equals(0)
  })

  it('does not start a writer when the stream is ended while the playlist is being read', async function () {
    playlistLeftOpen()
    countSpawns()
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    clearLive(KEY, 'ended')
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(spawnCount()).equals(0)
  })

  it('starts one writer when the publisher returns while the playlist is being read', async function () {
    playlistLeftOpen()
    countSpawns()
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    forcePublishForTest(KEY, false)
    forcePublishForTest(KEY, true)
    const args = await writerArgs()
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(args.at(-1)).equals(join(dir, WRITER_PLAYLIST_NAME))
    expect(spawnCount()).equals(1)
  })

  it('starts the next writer after one that has not exited yet', async function () {
    this.timeout(25000)
    const pids = join(dir, 'writer-pids.txt')
    rmSync(pids, { force: true })
    const spawns = join(dir, 'writer-spawns.txt')
    rmSync(spawns, { force: true })
    // SIGTERM is ignored, which is a writer still flushing when its stop
    // arrives. The shell stays, so the stop cannot be mistaken for an exit.
    writeFileSync(
      ffmpegPath,
      `#!/bin/sh\necho $$ >> ${pids}\necho spawn >> ${spawns}\nprintf '%s\\n' "$@" > ${argsFile}\ntrap 'true' TERM\nwhile true; do sleep 30; done\n`
    )
    chmodSync(ffmpegPath, 0o755)
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    await writerArgs()
    expect(spawnCount()).equals(1)
    forcePublishForTest(KEY, false)
    forcePublishForTest(KEY, true)
    // The drain gives the first writer ten seconds, then stops it. It is
    // still alive, so this return must not start a second writer beside it.
    await new Promise(resolve => setTimeout(resolve, 11_000))
    expect(spawnCount()).equals(1)
    const alive = Number(readFileSync(pids, 'utf8').trim().split('\n')[0])
    let stillAlive = false
    try {
      process.kill(alive, 0)
      stillAlive = true
    } catch {
      stillAlive = false
    }
    expect(stillAlive, 'the first writer was still exiting').equals(true)
    // The stop's own escalation is what ends a writer that ignores SIGTERM.
    for (let i = 0; i < 25 && spawnCount() < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    expect(spawnCount()).equals(2)
  })

  it('finishes a phantom exit once the writer Node called gone is killed', async function () {
    countSpawns()
    // The module object itself: the splitter reads `spawn` off it.
    const processes = require('child_process') as { spawn: typeof spawn }
    const spawnReal = processes.spawn
    const children: ChildProcess[] = []
    processes.spawn = ((...args: Parameters<typeof spawn>) => {
      const child = spawnReal(...args)
      children.push(child)
      return child
    }) as typeof spawn
    try {
      setLive(KEY, spec())
      forcePublishForTest(KEY, true)
      await writerArgs()
    } finally {
      processes.spawn = spawnReal
    }
    const writer = children[0]
    const pid = writer.pid ?? 0
    // Node says the writer exited while the OS still has it. Node emits
    // `exit` once per child, so the real one never arrives.
    const emit = writer.emit.bind(writer)
    writer.emit = ((event: string, ...args: unknown[]) =>
      event === 'exit' ? false : emit(event, ...args)) as typeof writer.emit
    emit('exit', 1, null)
    expect(logs.join('\n')).contains(`phantom exit pid=${String(pid)}`)
    for (let i = 0; i < 60 && spawnCount() < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    expect(() => process.kill(pid, 0)).throws()
    // The writer is off the books and the restart was armed.
    expect(spawnCount()).equals(2)
    expect(statusFor(KEY)?.outputs[0].restartCount).equals(1)
  })

  /**
   * A continuing writer whose last segment is closed but not yet stamped,
   * and a phantom exit for it that Node has finished with: the SIGKILL has
   * landed and the real `exit` was swallowed, so only the PID poll is left
   * to finish the exit. The stamper sees no watch events, so the segment is
   * stamped only when that exit handling stops it.
   */
  async function phantomWithSegmentUnstamped(): Promise<{
    init: Buffer
    expectedSec: number
  }> {
    countSpawns()
    const videoStartMs = Date.now() - 41_960
    const { init } = firstPublishOnDisk(videoStartMs)
    const firstDateMs = videoStartMs + 1400
    const processes = require('child_process') as { spawn: typeof spawn }
    const files = require('fs') as { watch: (...args: unknown[]) => unknown }
    const spawnReal = processes.spawn
    const watchReal = files.watch
    const children: ChildProcess[] = []
    processes.spawn = ((...args: Parameters<typeof spawn>) => {
      const child = spawnReal(...args)
      children.push(child)
      return child
    }) as typeof spawn
    files.watch = () => {
      throw new Error('no watching in this test')
    }
    let startedAt = 0
    try {
      setLive(KEY, { ...spec(), videoStartMs })
      forcePublishForTest(KEY, true)
      await writerArgs()
      startedAt = writerStartedAt
    } finally {
      processes.spawn = spawnReal
      files.watch = watchReal
    }
    // The writer closes a segment on its own clock and lists it.
    writeFileSync(join(dir, 'seg000003.m4s'), hevcSegment(0, [IDR_SLICE]))
    appendFileSync(
      join(dir, 'master.m3u8'),
      [
        `#EXT-X-PROGRAM-DATE-TIME:${new Date(startedAt).toISOString()}`,
        '#EXTINF:4.000000,',
        'seg000003.m4s',
        ''
      ].join('\n')
    )
    const writer = children[0]
    const emit = writer.emit.bind(writer)
    writer.emit = ((event: string, ...args: unknown[]) =>
      event === 'exit' ? false : emit(event, ...args)) as typeof writer.emit
    emit('exit', 1, null)
    expect(logs.join('\n')).contains('phantom exit')
    for (let i = 0; i < 500 && writer.signalCode == null; i++) {
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    expect(writer.signalCode).equals('SIGKILL')
    expect(
      timelineStartSec(init, readFileSync(join(dir, 'seg000003.m4s')))
    ).closeTo(0, 1e-9)
    return { init, expectedSec: (startedAt - firstDateMs) / 1000 }
  }

  it('starts a return during a phantom exit only after the old writer’s last segment is stamped, once', async function () {
    const { init, expectedSec } = await phantomWithSegmentUnstamped()
    forcePublishForTest(KEY, false)
    forcePublishForTest(KEY, true)
    for (let i = 0; i < 100 && spawnCount() < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(spawnCount()).equals(2)
    await new Promise(resolve => setTimeout(resolve, 200))
    // Stamped by the writer that made it, and not moved again by the
    // return's recovery.
    expect(
      timelineStartSec(init, readFileSync(join(dir, 'seg000003.m4s')))
    ).closeTo(expectedSec, 0.25)
  })

  it('closes a stream only after a phantom exit has stamped the writer’s last segment', async function () {
    const { init, expectedSec } = await phantomWithSegmentUnstamped()
    await clearLiveSettled(KEY, 'ended')
    expect(
      timelineStartSec(init, readFileSync(join(dir, 'seg000003.m4s')))
    ).closeTo(expectedSec, 0.25)
  })

  it('works out where a playlist carries on from', function () {
    expect(playlistContinuation(undefined, 7)).deep.equals({
      startNumber: 7,
      offsetSec: 0
    })
    expect(playlistContinuation('#EXTM3U\n', 3)).deep.equals({
      startNumber: 3,
      offsetSec: 0
    })
    const listed = (sequence: number, numbers: number[]): string =>
      [
        '#EXTM3U',
        `#EXT-X-MEDIA-SEQUENCE:${sequence}`,
        ...numbers.flatMap(n => [
          '#EXTINF:4.000000,',
          `seg${String(n).padStart(6, '0')}.m4s`
        ])
      ].join('\n')
    expect(playlistContinuation(listed(0, [0, 1, 2]), 3)).deep.equals({
      startNumber: 0,
      offsetSec: 12
    })
    // Numbering an older writer broke: the media sequence is kept, as long as
    // no new segment can land on a listed one.
    expect(
      playlistContinuation(listed(454, [89, 90, 209, 210]), 211).startNumber
    ).equals(454)
    // Where keeping it would overwrite one, it moves just far enough.
    expect(playlistContinuation(listed(0, [5, 6, 7]), 8).startNumber).equals(5)
    // A name with no length is not listed, as the writer that continues the
    // playlist counts it: it numbers the new segments after the one listed.
    expect(
      playlistContinuation(`${listed(0, [5])}\nseg000009.m4s\n`, 10)
    ).deep.equals({ startNumber: 5, offsetSec: 4 })
  })

  it('adds the wall-clock absence to the timestamp offset', function () {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PROGRAM-DATE-TIME:2026-10-14T16:00:00.000Z',
      '#EXTINF:4.000000,',
      'seg000000.m4s',
      '#EXT-X-PROGRAM-DATE-TIME:2026-10-14T16:00:04.000Z',
      '#EXTINF:4.000000,',
      'seg000001.m4s',
      '#EXT-X-PROGRAM-DATE-TIME:2026-10-14T16:00:08.000Z',
      '#EXTINF:3.960000,',
      'seg000002.m4s',
      // A date that does not parse is not a program date time.
      '#EXT-X-PROGRAM-DATE-TIME:not-a-date',
      ''
    ].join('\n')
    const wallEnd = new Date('2026-10-14T16:00:11.960Z')
    expect(playlistContinuation(playlist, 3, wallEnd)).deep.equals({
      startNumber: 0,
      offsetSec: 11.96
    })
    const later = new Date(wallEnd.getTime() + 30_000)
    expect(playlistContinuation(playlist, 3, later)).deep.equals({
      startNumber: 0,
      offsetSec: 41.96
    })
    // A clock still inside the last segment does not invent a hole.
    const early = new Date(wallEnd.getTime() - 500)
    expect(playlistContinuation(playlist, 3, early).offsetSec).equals(11.96)
  })

  it('pairs a program date with the duration written before it', function () {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXTINF:3.000000,',
      '#EXT-X-PROGRAM-DATE-TIME:2026-10-14T16:00:00.000Z',
      'seg000000.m4s',
      '#EXTINF:3.000000,',
      '#EXT-X-PROGRAM-DATE-TIME:2026-10-14T16:00:03.000Z',
      'seg000001.m4s',
      '#EXTINF:3.000000,',
      '#EXT-X-PROGRAM-DATE-TIME:2026-10-14T16:00:06.000Z',
      'seg000002.m4s',
      ''
    ].join('\n')
    const wallEnd = new Date('2026-10-14T16:00:09.000Z')
    expect(playlistContinuation(playlist, 3, wallEnd).offsetSec).equals(9)
    expect(
      playlistContinuation(playlist, 3, new Date(wallEnd.getTime() - 500))
        .offsetSec
    ).equals(9)
    expect(
      playlistContinuation(playlist, 3, new Date(wallEnd.getTime() - 1000 / 30))
        .offsetSec
    ).equals(9)
    expect(
      playlistContinuation(playlist, 3, new Date(wallEnd.getTime() + 30_000))
        .offsetSec
    ).equals(39)
  })

  it('lists the last segment a writer closed at its true length', function () {
    let ffmpeg = process.env.TS_FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
    try {
      execFileSync(ffmpeg, ['-version'])
    } catch {
      ffmpeg = ''
    }
    if (ffmpeg === '') this.skip()
    // Five seconds at 30 frames a second, a keyframe a second, through FLV
    // as RTMP brings it, copied into 4 s segments: the second segment is the
    // last second, the one the writer closed.
    const flv = join(dir, 'in.flv')
    execFileSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x120:rate=30:duration=5',
      '-c:v',
      'libx265',
      '-x265-params',
      'log-level=none:bframes=0',
      '-g',
      '30',
      '-f',
      'flv',
      flv
    ])
    execFileSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      flv,
      '-c',
      'copy',
      '-tag:v',
      'hvc1',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_playlist_type',
      'event',
      '-hls_segment_type',
      'fmp4',
      '-hls_fmp4_init_filename',
      'init.mp4',
      '-hls_flags',
      'omit_endlist',
      '-hls_segment_filename',
      join(dir, 'seg%06d.m4s'),
      join(dir, 'master.m3u8')
    ])
    const path = join(dir, 'master.m3u8')
    const written = readFileSync(path, 'utf8')
    // FFmpeg's own account falls short of the second.
    expect(written).contains('seg000001.m4s')
    expect(written).not.contains('#EXTINF:1.000000,')
    settleLastSegment(dir)
    const settled = readFileSync(path, 'utf8')
    expect(settled).contains('#EXTINF:1.000000,\nseg000001.m4s')
    expect(settled).contains('#EXTINF:4.000000,\nseg000000.m4s')
    // Once right, it is left alone.
    settleLastSegment(dir)
    expect(readFileSync(path, 'utf8')).equals(settled)
    // Nothing it can read, nothing it changes.
    writeFileSync(join(dir, 'seg000001.m4s'), 'x')
    writeFileSync(path, written)
    settleLastSegment(dir)
    expect(readFileSync(path, 'utf8')).equals(written)
    rmSync(path)
    settleLastSegment(dir)
  })

  it('waits for the writer to finish its last word before a stream is closed', async function () {
    const last = join(dir, 'last-word.txt')
    // A writer that, told to stop, takes a moment and then writes once more.
    writeFileSync(
      ffmpegPath,
      `#!/bin/sh\ntrap 'kill "$child" 2>/dev/null; wait "$child" 2>/dev/null; sleep 0.3; echo done > ${last}; exit 0' TERM\nsleep 30 &\nchild=$!\nprintf '%s\\n' "$@" > ${argsFile}\nwait\n`
    )
    setLive(KEY, spec())
    forcePublishForTest(KEY, true)
    await writerArgs()
    await clearLiveSettled(KEY, 'the stream was ended')
    expect(readFileSync(last, 'utf8').trim()).equals('done')
    expect(statusFor(KEY)).equals(undefined)
    // A key it does not hold is nothing to wait for.
    await clearLiveSettled(OTHER_KEY, 'never held')
  })

  it('keeps a hole of a few hundred milliseconds and a continuous frame of slack', function () {
    const frame = 1 / 30
    expect(
      timelineHole([
        { start: 0, duration: 4 },
        { start: 4.3, duration: 4 }
      ])
    ).equals(true)
    expect(
      timelineHole([
        { start: 0, duration: 4 },
        { start: 4 + frame, duration: 4 }
      ])
    ).equals(false)
    expect(
      timelineHole([
        { start: 0.066667, duration: 4 },
        { start: 4.066667, duration: 4 }
      ])
    ).equals(false)
  })

  it("fills a live recording's hole with black and silence at the stream's frame rate, with the return at its own time", async function () {
    this.timeout(60_000)
    let ffmpeg = process.env.TS_FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
    try {
      execFileSync(ffmpeg, ['-version'])
    } catch {
      ffmpeg = ''
    }
    if (ffmpeg === '') this.skip()
    const common = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x120:rate=30:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=1',
      '-c:v',
      'libx265',
      // A phone's pictures come in the order they are shown.
      '-x265-params',
      'log-level=error:bframes=0:keyint=30:min-keyint=30',
      '-tag:v',
      'hvc1',
      '-c:a',
      'aac',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_playlist_type',
      'event',
      '-hls_segment_type',
      'fmp4',
      '-hls_segment_filename',
      join(dir, 'seg%06d.m4s')
    ]
    execFileSync(ffmpeg, [
      ...common,
      '-hls_flags',
      'independent_segments+omit_endlist',
      join(dir, 'master.m3u8')
    ])
    execFileSync(ffmpeg, [
      ...common,
      '-hls_flags',
      'independent_segments+append_list+omit_endlist',
      join(dir, 'master.m3u8')
    ])
    const initPath = join(dir, 'init.mp4')
    const firstPath = join(dir, 'seg000000.m4s')
    const initBefore = readFileSync(initPath)
    const firstBefore = readFileSync(firstPath)
    stampNewSegments(dir, 31, segmentsFrom(dir, 1))
    const init = readFileSync(initPath)
    const first = readFileSync(firstPath)
    const second = readFileSync(join(dir, 'seg000001.m4s'))
    expect(init.equals(initBefore)).equals(true)
    expect(first.equals(firstBefore)).equals(true)
    expect(timelineStartSec(init, first)).closeTo(0, 0.2)
    expect(timelineStartSec(init, second)).closeTo(31, 0.1)
    const ffprobe = ffmpeg.replace(/ffmpeg$/, 'ffprobe')
    const range = (bytes: Buffer): { min: number; max: number } => {
      const file = join(dir, 'probe.mp4')
      writeFileSync(file, Buffer.concat([init, bytes]))
      const text = execFileSync(ffprobe, [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'packet=pts_time',
        '-of',
        'csv=p=0',
        file
      ]).toString()
      const times = text
        .trim()
        .split('\n')
        .map(Number)
        .filter(value => Number.isFinite(value))
      return { min: Math.min(...times), max: Math.max(...times) }
    }
    const early = range(first)
    const later = range(second)
    expect(later.min - early.max).closeTo(30, 1)
    const playlist = readFileSync(join(dir, 'master.m3u8'), 'utf8')
    const closed = join(dir, 'closed.m3u8')
    writeFileSync(
      closed,
      playlist.includes('#EXT-X-ENDLIST')
        ? playlist
        : `${playlist.trimEnd()}\n#EXT-X-ENDLIST\n`
    )
    const listed = execFileSync(ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'packet=pts_time',
      '-of',
      'csv=p=0',
      closed
    ])
      .toString()
      .trim()
      .split('\n')
      .map(Number)
      .filter(value => Number.isFinite(value))
      .sort((a, b) => a - b)
    let hole = 0
    for (let i = 1; i < listed.length; i++) {
      hole = Math.max(hole, listed[i] - listed[i - 1])
    }
    expect(hole).closeTo(30, 1)
    const source = await fileForRemux(dir, ffmpeg)
    // Only the init segment is rewritten; the phone's segments are read in
    // place.
    const scratch = readdirSync(join(dir, '.holes')).sort()
    expect(scratch).deep.equals([
      'filler0.mp4',
      'init.mp4',
      'list.txt',
      'unfilled.txt'
    ])
    const vod = join(dir, 'vod')
    mkdirSync(vod)
    // One file, read by the checks below: the splitter is what is under
    // test here, and this remux only makes its input.
    await remuxToHls(ffmpeg, {
      input: source,
      outDir: vod,
      concatList: true,
      layout: 'single-file'
    })
    const probed = execFileSync(ffmpeg.replace(/ffmpeg$/, 'ffprobe'), [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      join(vod, VIDEO_FILE)
    ])
    expect(Number(probed.toString().trim())).closeTo(32, 1)

    // The hole is black at the stream's frame rate and silent at its sample
    // rate, in the recording and in any later copy of it: every picture lasts
    // one frame, none is replayed, and the return's keyframe (and its
    // wall-clock point) opens at its live time.
    const packets = (
      file: string,
      stream: string
    ): Array<{ pts: number; duration: number; key: boolean }> =>
      execFileSync(ffprobe, [
        '-v',
        'error',
        '-select_streams',
        stream,
        '-show_entries',
        'packet=pts_time,duration_time,flags',
        '-of',
        'csv=p=0',
        file
      ])
        .toString()
        .trim()
        .split('\n')
        .map(line => line.split(','))
        .map(([pts, duration, flags]) => ({
          pts: Number(pts),
          duration: Number(duration),
          key: flags.startsWith('K')
        }))
        .sort((a, b) => a.pts - b.pts)
    const lumaAt = (file: string, second: number): number => {
      const gray = execFileSync(ffmpeg, [
        '-v',
        'error',
        '-ss',
        String(second),
        '-i',
        file,
        '-frames:v',
        '1',
        '-vf',
        'extractplanes=y',
        '-f',
        'rawvideo',
        'pipe:1'
      ])
      return gray.reduce((sum, value) => sum + value, 0) / gray.length
    }
    const loudestAt = (file: string, second: number): number => {
      const pcm = execFileSync(ffmpeg, [
        '-v',
        'error',
        '-ss',
        String(second),
        '-t',
        '1',
        '-i',
        file,
        '-vn',
        '-f',
        's16le',
        'pipe:1'
      ])
      let loudest = 0
      for (let i = 0; i + 1 < pcm.length; i += 2) {
        loudest = Math.max(loudest, Math.abs(pcm.readInt16LE(i)))
      }
      return loudest
    }
    const copy = join(dir, 'copy')
    mkdirSync(copy)
    execFileSync(
      ffmpeg,
      remuxToHlsArgs({
        input: join(vod, VIDEO_FILE),
        outDir: copy,
        layout: 'single-file'
      })
    )
    const live = packets(closed, 'v:0')
    const liveSound = packets(closed, 'a:0')
    const after = (
      list: Array<{ pts: number; duration: number; key: boolean }>
    ): number => list.findIndex(packet => packet.pts - list[0].pts > 10)
    const liveReturn = live[after(live)].pts - live[0].pts
    const liveSoundReturn = liveSound[after(liveSound)].pts - live[0].pts
    expect(liveReturn).closeTo(31, 0.002)
    const frame = 1 / 30
    for (const file of [join(vod, VIDEO_FILE), join(copy, VIDEO_FILE)]) {
      const pictures = packets(file, 'v:0')
      const start = pictures[0].pts
      expect(pictures.length, file).equals(live.length + 30 * 30)
      for (let i = 1; i < pictures.length; i++) {
        expect(pictures[i].pts - pictures[i - 1].pts, file).closeTo(
          frame,
          0.002
        )
      }
      for (const picture of pictures) {
        expect(picture.duration, file).closeTo(frame, 0.002)
      }
      const back = pictures.findIndex(
        picture => Math.abs(picture.pts - start - liveReturn) < 0.002
      )
      expect(back, file).equals(30 + 30 * 30)
      expect(pictures[back].key, file).equals(true)
      expect(lumaAt(file, 16), file).closeTo(16, 1)
      expect(lumaAt(file, 0.5), file).greaterThan(40)
      expect(lumaAt(file, liveReturn + 0.5), file).greaterThan(40)

      const sound = packets(file, 'a:0')
      for (let i = 1; i < sound.length; i++) {
        const gap = sound[i].pts - (sound[i - 1].pts + sound[i - 1].duration)
        expect(gap, file).within(-0.0005, sound[i - 1].duration)
      }
      expect(
        sound.some(
          packet => Math.abs(packet.pts - start - liveSoundReturn) < 0.002
        ),
        file
      ).equals(true)
      expect(loudestAt(file, 16), file).equals(0)
      expect(loudestAt(file, 0.2), file).greaterThan(1000)
    }
  })
})

describe('where the live HLS writer cuts', function () {
  it('cuts a little before each whole segment, and never under a second', function () {
    expect(splitSeconds(4)).equals(4 - SPLIT_EARLY_SEC)
    expect(splitSeconds(6)).equals(5.95)
    expect(splitSeconds(1)).equals(1)
  })
})

/**
 * FFmpeg aborts every write once it has had a second signal: its interrupt
 * callback answers `received_nb_signals > transcode_init_done`. An HLS writer
 * signalled twice renames an empty playlist over the game's, and the next
 * writer then appends to nothing. Measured with FFmpeg 9.0.1: one SIGTERM
 * leaves the playlist whole, two leave it at 0 bytes, every time.
 */
describe('signalling the live HLS writer', function () {
  this.timeout(15000)
  const dir = join(LIVE_TMP, 'signals')
  // Every SIGTERM the ingest sends, by PID. Counted at the send, because the
  // kernel folds two pending SIGTERMs into one and a stand-in could not tell.
  const sent = new Map<number, number>()
  // The prototype's own, put back after each test.
  const original = Object.getOwnPropertyDescriptor(
    ChildProcess.prototype,
    'kill'
  )
  const sigterms = (pid: number): number => sent.get(pid) ?? 0

  async function writer(): Promise<ChildProcess> {
    for (let i = 0; i < 100; i++) {
      const child = writerForTest(KEY)
      if (child?.pid != null) return child
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('the writer never started')
  }

  before(function () {
    writeFileSync(FAKE_FFMPEG, '#!/bin/sh\nexec sleep 30\n')
    chmodSync(FAKE_FFMPEG, 0o755)
  })

  beforeEach(function () {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    resetForTest()
    configure()
    sent.clear()
    ChildProcess.prototype.kill = function (
      this: { pid?: number },
      signal?: NodeJS.Signals
    ): boolean {
      if ((signal ?? 'SIGTERM') === 'SIGTERM' && this.pid != null) {
        sent.set(this.pid, sigterms(this.pid) + 1)
      }
      return Reflect.apply(original?.value, this, [signal]) === true
    }
  })

  afterEach(function () {
    if (original != null) {
      Object.defineProperty(ChildProcess.prototype, 'kill', original)
    }
    resetForTest()
    for (const pid of sent.keys()) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('leaves the writer to the one SIGTERM systemd sends the whole unit on a restart', async function () {
    setLive(KEY, { ...spec(), hlsDir: dir })
    forcePublishForTest(KEY, true)
    const child = await writer()
    const pid = child.pid ?? 0
    // The writer reads the publisher through the RTMP server.
    let inputEnded = 0
    attachSessionForTest(KEY, {
      id: 's1',
      inBytes: 1,
      broadcast: {
        subscribers: new Map([
          [
            'writer',
            {
              close: () => {
                inputEnded += 1
              }
            }
          ]
        ])
      }
    })
    // `systemctl restart`: KillMode=control-group signals node and ffmpeg alike.
    process.kill(pid, 'SIGTERM')
    sent.set(pid, sigterms(pid) + 1)
    stopIngest()
    expect(sigterms(pid), "systemd's, and no second").equals(1)
    expect(inputEnded, 'its input ended instead').equals(1)
    expect(logs.join('\n')).contains('outputs released (shutdown)')
  })

  it('signals a writer once, however many times it is stopped', async function () {
    setLive(KEY, { ...spec(), hlsDir: dir })
    forcePublishForTest(KEY, true)
    const child = await writer()
    // An H.264 publish is turned away (one stop), then the key is cleared (another).
    attachSessionForTest(KEY, { id: 's1', inBytes: 1, videoCodec: 7 })
    tickSamplerForTest()
    clearLive(KEY, 'revoked')
    expect(sigterms(child.pid ?? 0)).equals(1)
  })
})

describe('a live publish that jumps (U19)', function () {
  this.timeout(30_000)
  const dir = spec().hlsDir
  const spawns = join(LIVE_TMP, 'jump-spawns.txt')

  /** Stands in for FFmpeg, saying its pid and arguments as it starts. */
  function fake(stubborn = false): void {
    writeFileSync(
      FAKE_FFMPEG,
      `#!/bin/sh\necho "$$ $*" >> ${spawns}\n` +
        (stubborn
          ? "trap 'true' TERM\nwhile true; do sleep 30; done\n"
          : 'exec sleep 30\n')
    )
    chmodSync(FAKE_FFMPEG, 0o755)
  }
  /** Every writer started, in order: pid, then arguments. */
  const started = (which: 'hls' | 'rtmp'): string[][] => {
    try {
      return readFileSync(spawns, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => line.split(' '))
        .filter(
          args =>
            args.some(
              arg =>
                arg.endsWith(`/${LIVE_PLAYLIST_NAME}`) ||
                arg.endsWith(`/${WRITER_PLAYLIST_NAME}`)
            ) ===
            (which === 'hls')
        )
    } catch {
      return []
    }
  }
  const until = async (done: () => boolean, ms = 5000): Promise<void> => {
    for (let waited = 0; !done() && waited < ms; waited += 20)
      await new Promise(resolve => setTimeout(resolve, 20))
  }
  const sleep = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }

  interface Broadcast {
    subscribers: Map<
      string,
      { close?: () => void; streamQuery?: Record<string, unknown> }
    >
    flvGopCache: { clear: () => void }
    rtmpGopCache: { clear: () => void }
    broadcastMessage: (packet: {
      flags: number
      dts: number
      codec_id?: number
      data?: Buffer
    }) => void
    donePublish: (session: never) => void
    publisher?: unknown
  }
  /** What reached the readers, and what was asked of the broadcast. */
  let passed: Array<{ flags: number; dts: number; readers: string[] }>
  let cleared: number
  let hlsClosed: number
  let otherClosed: number

  /** A broadcast with the HLS writer's reader and one other on it. */
  function broadcast(endsWriter = true): Broadcast {
    const subscribers: Broadcast['subscribers'] = new Map()
    subscribers.set('hls', {
      streamQuery: { writer: 'hls' },
      close: () => {
        hlsClosed += 1
        // Its input ends, and FFmpeg finishes and exits.
        if (endsWriter) writerForTest(KEY)?.kill('SIGTERM')
      }
    })
    subscribers.set('destination', {
      streamQuery: {},
      close: () => {
        otherClosed += 1
      }
    })
    const made: Broadcast = {
      subscribers,
      flvGopCache: { clear: () => (cleared += 1) },
      rtmpGopCache: { clear: () => (cleared += 1) },
      broadcastMessage: packet => {
        passed.push({ ...packet, readers: [...made.subscribers.keys()] })
      },
      donePublish: session => {
        // As node-media-server's: only the session publishing ends it.
        if (made.publisher !== session) return
        publishGoneForTest(session)
        made.publisher = null
      }
    }
    return made
  }
  function publisher(id: string, made: Broadcast): TestSession {
    return {
      id,
      streamApp: 'live',
      streamName: KEY,
      streamPath: `/live/${KEY}`,
      videoCodec: 12,
      close: () => undefined,
      socket: { destroy: () => undefined },
      broadcast: made
    }
  }
  /** Publishes on `made`, in node-media-server's order. */
  const arrive = (made: Broadcast, id: string): TestSession => {
    const session = publisher(id, made)
    publishArrivedForTest(session)
    made.publisher = session
    return session
  }
  /** A packet of whoever is publishing on `made`. */
  const send = (
    made: Broadcast,
    packet: Parameters<Broadcast['broadcastMessage']>[0]
  ): void => {
    const session = made.publisher as TestSession | null
    session?.broadcast?.broadcastMessage?.(packet)
  }
  /** Video from `fromDts`, a frame every 33 ms, a keyframe first. */
  const video = (made: Broadcast, fromDts: number, frames = 3): void => {
    for (let frame = 0; frame < frames; frame++)
      send(made, {
        flags: frame === 0 ? 3 : 4,
        dts: fromDts + frame * 33
      })
  }
  /** What the first writer has left on disk, for the next to carry on. */
  const writtenSoFar = (): void => {
    writeFileSync(
      join(dir, 'master.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXTINF:4.000000,',
        'seg000000.m4s',
        '#EXTINF:4.000000,',
        'seg000001.m4s',
        ''
      ].join('\n')
    )
    for (const name of ['seg000000.m4s', 'seg000001.m4s'])
      writeFileSync(join(dir, name), 'x')
  }
  /** A publisher's HEVC sequence header: its size is known once it has one. */
  const showHeader = (made: Broadcast): void => {
    send(made, {
      flags: 2,
      dts: 0,
      data: hevcHeaderBody('enhanced', parameterSetNals(1))
    })
  }
  /** A publisher's sound header: a first writer starts once it has one. */
  const showSound = (made: Broadcast): void => {
    send(made, {
      flags: 0,
      dts: 0,
      data: Buffer.from([0xaf, 0, 0x11, 0x90])
    })
  }
  /** Publishes on `made`, and waits for its HLS writer. */
  async function publish(made: Broadcast, id = 'first'): Promise<TestSession> {
    const before = started('hls').length
    const session = arrive(made, id)
    showHeader(made)
    showSound(made)
    await until(() => started('hls').length > before)
    return session
  }

  beforeEach(function () {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    rmSync(spawns, { force: true })
    passed = []
    cleared = 0
    hlsClosed = 0
    otherClosed = 0
    fake()
    resetForTest()
    configure()
  })

  afterEach(function () {
    resetForTest()
    try {
      for (const line of readFileSync(spawns, 'utf8').trim().split('\n')) {
        const pid = Number(line.split(' ')[0])
        try {
          if (pid > 0) process.kill(pid, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
    } catch {
      // Nothing started.
    }
    rmSync(spawns, { force: true })
    writeFileSync(FAKE_FFMPEG, '#!/bin/sh\nexec sleep 30\n')
    rmSync(dir, { recursive: true, force: true })
  })

  it('ends the HLS writer at a jump, alone, and starts the next at the next keyframe at once', async function () {
    setLive(KEY, spec())
    const made = broadcast()
    await publish(made)
    const [first] = started('hls')
    // The writer marks itself, and nothing holds the players back.
    expect(first.find(arg => arg.startsWith('rtmp://'))).match(/\?writer=hls$/)
    expect(first.join(' ')).not.includes('hold_back')
    expect(first.join(' ').toUpperCase()).not.includes('HOLD-BACK')

    video(made, 0, 30)
    expect(hlsClosed).equals(0)
    writtenSoFar()
    // Five seconds on, in one step: a jump. The HLS reader alone is closed,
    // and taken off before the packet goes on.
    send(made, { flags: 4, dts: 29 * 33 + 5000 })
    expect(hlsClosed).equals(1)
    expect(otherClosed).equals(0)
    expect(cleared).equals(2)
    expect(passed.at(-1)?.readers).deep.equals(['destination'])
    // Its writer exits, and nothing starts another: not a restart.
    await until(() => writerForTest(KEY) == null)
    expect(writerForTest(KEY)).equals(undefined)
    await sleep(1500)
    expect(started('hls')).length(1)
    // Pictures before the next keyframe start nothing either.
    send(made, { flags: 4, dts: 29 * 33 + 5033 })
    await sleep(100)
    expect(started('hls')).length(1)
    // The keyframe does, with no restart delay, carrying the playlist on.
    const at = Date.now()
    send(made, { flags: 3, dts: 29 * 33 + 5066 })
    await until(() => started('hls').length === 2)
    expect(Date.now() - at).lessThan(900)
    // A writer continuing the recording, numbered after what the first left.
    const next = started('hls')[1]
    const flags = next[next.indexOf('-hls_flags') + 1].split('+')
    expect(flags).not.includes('append_list')
    expect(next[next.indexOf('-start_number') + 1]).equals('2')
    expect(next[next.indexOf('-hls_fmp4_init_filename') + 1]).equals(
      WRITER_INIT_NAME
    )
    expect(next.at(-1)).equals(join(dir, WRITER_PLAYLIST_NAME))
    expect(next.join(' ').toUpperCase()).not.includes('HOLD-BACK')
    expect(readFileSync(join(dir, 'master.m3u8'), 'utf8')).not.includes(
      'HOLD-BACK'
    )
  })

  it('cuts again at a second jump', async function () {
    setLive(KEY, spec())
    const made = broadcast()
    await publish(made)
    video(made, 0, 10)
    writtenSoFar()
    send(made, { flags: 4, dts: 10_000 })
    await until(() => writerForTest(KEY) == null)
    // The new writer's reader comes back, as FFmpeg's connection would.
    send(made, { flags: 3, dts: 10_033 })
    await until(() => started('hls').length === 2)
    await until(() => writerForTest(KEY) != null)
    made.subscribers.set('hls', {
      streamQuery: { writer: 'hls' },
      close: () => {
        hlsClosed += 1
        writerForTest(KEY)?.kill('SIGTERM')
      }
    })
    video(made, 10_066, 5)
    send(made, { flags: 4, dts: 30_000 })
    expect(hlsClosed).equals(2)
    await until(() => writerForTest(KEY) == null)
    send(made, { flags: 3, dts: 30_033 })
    await until(() => started('hls').length === 3)
    expect(started('hls')).length(3)
  })

  it('leaves a writer alone that is already finishing, and an onward destination through a cut', async function () {
    setLive(KEY, spec(['rtmp://192.0.2.10/app/destinationkey']))
    const made = broadcast()
    await publish(made)
    await until(() => started('rtmp').length === 1)
    video(made, 0, 10)
    send(made, { flags: 4, dts: 10_000 })
    await until(() => writerForTest(KEY) == null)
    send(made, { flags: 3, dts: 10_033 })
    await until(() => started('hls').length === 2)
    // The destination's one writer read straight on.
    expect(started('rtmp')).length(1)
    expect(otherClosed).equals(0)

    // The publisher goes: its writer finishes, and a jump in what is still
    // arriving is no cut.
    forcePublishForTest(KEY, false)
    const closedBefore = hlsClosed
    send(made, { flags: 4, dts: 90_000 })
    expect(hlsClosed).equals(closedBefore)
  })

  it('starts the next writer on the old one’s exit, once, when it is still finishing at the keyframe', async function () {
    fake(true)
    setLive(KEY, spec())
    const made = broadcast(false)
    await publish(made)
    video(made, 0, 10)
    send(made, { flags: 4, dts: 10_000 })
    expect(hlsClosed).equals(1)
    // Still alive: the keyframe starts nothing beside it.
    send(made, { flags: 3, dts: 10_033 })
    await sleep(600)
    expect(started('hls')).length(1)
    const old = Number(started('hls')[0][0])
    process.kill(old, 'SIGKILL')
    await until(() => started('hls').length === 2)
    await sleep(1500)
    expect(started('hls')).length(2)
  })

  it('restarts a writer that dies later after the usual delay, as before', async function () {
    setLive(KEY, spec())
    const made = broadcast()
    await publish(made)
    // The camera's classic HEVC header, which the recording's init segment
    // will carry.
    send(made, {
      flags: 4,
      dts: 0,
      codec_id: 12,
      data: hevcHeaderBody('classic', parameterSetNals(1))
    })
    video(made, 0, 10)
    writtenSoFar()
    send(made, { flags: 4, dts: 10_000 })
    await until(() => writerForTest(KEY) == null)
    send(made, { flags: 3, dts: 10_033 })
    await until(() => started('hls').length === 2)
    await until(() => writerForTest(KEY) != null)
    // The writer after the cut continues the recording, and closes a segment
    // as FFmpeg would: its whole init segment first, then the segment, then
    // its own playlist.
    // The same picture and sound as the publish: `showSound`'s AAC header.
    const init = configuredInit(parameterSetNals(1), Buffer.from([0x11, 0x90]))
    writeFileSync(join(dir, WRITER_INIT_NAME), init)
    writeFileSync(join(dir, 'seg000002.m4s'), hevcSegment(0, [IDR_SLICE]))
    writeFileSync(
      join(dir, WRITER_PLAYLIST_NAME),
      [
        '#EXTM3U',
        '#EXT-X-MAP:URI=".writer-init.mp4"',
        '#EXTINF:4.000000,',
        'seg000002.m4s',
        ''
      ].join('\n')
    )
    writerForTest(KEY)?.kill('SIGKILL')
    await sleep(500)
    expect(started('hls'), 'not at once').length(2)
    await until(() => started('hls').length === 3, 6000)
    expect(started('hls')).length(3)
    // The restart continues the recording too, after the dead writer's
    // segment, which is listed behind one join under `init.mp4`.
    const restarted = started('hls')[2]
    expect(restarted[restarted.indexOf('-start_number') + 1]).equals('3')
    expect(restarted[restarted.indexOf('-hls_fmp4_init_filename') + 1]).equals(
      WRITER_INIT_NAME
    )
    const listed = readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(listed.match(/^seg\d+\.m4s$/gm)).deep.equals([
      'seg000000.m4s',
      'seg000001.m4s',
      'seg000002.m4s'
    ])
    expect(listed.match(/#EXT-X-DISCONTINUITY/g)).length(1)
    expect(listed.match(/#EXT-X-MAP/g)).length(1)
    expect(readFileSync(join(dir, 'init.mp4'))).deep.equals(init)
    expect(existsSync(join(dir, WRITER_INIT_NAME))).equals(false)
  })

  it('keeps a cut when a publisher already replaced closes late', async function () {
    setLive(KEY, spec())
    const made = broadcast()
    const first = await publish(made)
    // It goes quiet, and a second publisher takes the broadcast over.
    tickSamplerForTest()
    tickSamplerForTest()
    await publish(made, 'second')
    expect(made.publisher).not.equals(first)
    await until(() => writerForTest(KEY) != null)
    hlsClosed = 0
    video(made, 0, 10)
    send(made, { flags: 4, dts: 10_000 })
    expect(hlsClosed).equals(1)
    // The first's socket closes late: the cut still stands.
    made.donePublish(first as never)
    await until(() => writerForTest(KEY) == null)
    send(made, { flags: 3, dts: 10_033 })
    await until(() => started('hls').length === 3)
    expect(started('hls')).length(3)
  })

  it('forgets a cut when the publisher goes, and wraps a broadcast once however often it is published on', async function () {
    let release: () => void = () => undefined
    let gated = false
    configureIngest({
      ffmpegPath: FAKE_FFMPEG,
      bindHost: '127.0.0.1',
      port: 19_361,
      app: 'live',
      segmentSeconds: 4,
      log: message => {
        logs.push(message)
      },
      onEvent: event => {
        events.push(event)
      },
      resolve: async () => {
        if (gated) await new Promise<void>(resolve => (release = resolve))
        return spec()
      }
    })
    const made = broadcast()
    const first = await publish(made)
    const wrapped = made.broadcastMessage
    video(made, 0, 10)
    send(made, { flags: 4, dts: 10_000 })
    expect(hlsClosed).equals(1)
    // The publisher goes before the keyframe: the cut is forgotten, and the
    // keyframe that follows starts nothing.
    made.donePublish(first as never)
    await until(() => writerForTest(KEY) == null)
    first.broadcast?.broadcastMessage?.({ flags: 3, dts: 10_033 })
    await sleep(300)
    expect(started('hls')).length(1)

    // Back forty seconds later on the same path, its clock from nought, its
    // first pictures flowing before its key has been looked up: no jump.
    gated = true
    arrive(made, 'back')
    const cuts = (): number =>
      logs.filter(line => line.includes('jumped')).length
    const cutsBefore = cuts()
    showHeader(made)
    video(made, 0, 5)
    showSound(made)
    release()
    await until(() => started('hls').length === 2)
    video(made, 165, 5)
    expect(cuts()).equals(cutsBefore)
    expect(made.broadcastMessage).equals(wrapped)
    expect(started('hls')).length(2)
  })
})

/** A port nobody is listening on, picked by asking for one and letting go. */
async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
  const address = probe.address()
  await new Promise<void>(resolve =>
    probe.close(() => {
      resolve()
    })
  )
  if (address == null || typeof address !== 'object') throw new Error('no port')
  return address.port
}

async function accepts(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const socket = new Socket()
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      resolve(false)
    })
    socket.connect(port, '127.0.0.1')
  })
}

describe('the RTMP listener this process holds', function () {
  this.timeout(20000)
  let lines: string[] = []
  let holder: Server | undefined

  async function configure(port: number): Promise<void> {
    lines = []
    configureIngest({
      ffmpegPath: '/does/not/matter',
      bindHost: '127.0.0.1',
      port,
      app: 'live',
      segmentSeconds: 4,
      log: line => lines.push(line),
      onEvent: () => undefined
    })
  }

  afterEach(async function () {
    stopIngest()
    if (holder != null) {
      const closing = holder
      holder = undefined
      await new Promise<void>(resolve =>
        closing.close(() => {
          resolve()
        })
      )
    }
  })

  it('says it is bound once it listens, and lets go of the port when stopped', async function () {
    const port = await freePort()
    await configure(port)
    expect(startIngest()).equals(true)
    expect(await ingestBound(5000)).equals(true)
    expect(rtmpBound()).equals(true)
    expect(await accepts(port)).equals(true)

    stopIngest()
    expect(rtmpBound()).equals(false)
    expect(await ingestBound(50)).equals(false)
    expect(await accepts(port)).equals(false)
  })

  it('says it is not bound when somebody else holds the port', async function () {
    const port = await freePort()
    holder = createServer()
    await new Promise<void>(resolve =>
      holder!.listen(port, '127.0.0.1', resolve)
    )
    await configure(port)
    // An unhandled `error` on node-media-server's socket would be thrown out
    // of the event loop and fail this test as an uncaught exception.
    expect(startIngest()).equals(true)
    expect(await ingestBound(5000)).equals(false)
    expect(rtmpBound()).equals(false)
    expect(
      lines.some(line =>
        /failed to bind 127\.0\.0\.1:\d+: .*EADDRINUSE/.test(line)
      )
    ).equals(true)
    // The port answers — but it is the other process answering.
    expect(await accepts(port)).equals(true)
  })

  it('takes its publish listeners off node-media-server again when stopped', async function () {
    const emitter = (
      require('node-media-server/src/core/context.js') as {
        eventEmitter: { listenerCount: (event: string) => number }
      }
    ).eventEmitter
    const names = ['postPublish', 'donePublish', 'prePlay']
    const before = names.map(e => emitter.listenerCount(e))
    for (let i = 0; i < 2; i++) {
      await configure(await freePort())
      expect(startIngest()).equals(true)
      expect(emitter.listenerCount('postPublish')).equals(before[0] + 1)
      expect(await ingestBound(5000)).equals(true)
      stopIngest()
    }
    expect(names.map(e => emitter.listenerCount(e))).deep.equals(before)
  })

  it('is not bound with nothing started', async function () {
    stopIngest()
    expect(rtmpBound()).equals(false)
    expect(await ingestBound(50)).equals(false)
  })
})

describe('a publish through the real ingest (I2)', function () {
  this.timeout(120_000)
  const ffmpeg = process.env.TS_FFMPEG ?? 'ffmpeg'
  let dir: string
  let started: string[]
  let ignored: number

  beforeEach(async function () {
    dir = mkdtempSync(join(LIVE_TMP, 'h264-'))
    started = []
    ignored = 0
    configureIngest({
      ffmpegPath: ffmpeg,
      bindHost: '127.0.0.1',
      port: 0,
      app: 'live',
      segmentSeconds: 1,
      log: line => {
        if (line.includes('second publisher ignored')) ignored += 1
      },
      onEvent: event => {
        if (event.type === 'publishStarted') started.push(event.liveStreamId)
        if (event.type === 'rejected') started.push(`rejected: ${event.reason}`)
      }
    })
    expect(startIngest()).equals(true)
    expect(await ingestBound(5000)).equals(true)
    setLive(KEY, { liveStreamId: 'liv_h264', hlsDir: dir, destinations: [] })
  })

  afterEach(async function () {
    await clearLiveSettled(KEY, 'the test ended')
    stopIngest()
    resetForTest()
    rmSync(dir, { recursive: true, force: true })
  })

  type Codec = 'h264' | 'hevc'

  /**
   * Some seconds of H.264 or HEVC and AAC, as FFmpeg's own flv muxer writes it.
   * Another `preset` is the same picture under other parameter sets.
   */
  const encoder = (
    target: string,
    codec: Codec = 'h264',
    size = '1280x720',
    { preset = 'ultrafast', seconds = 4 } = {}
  ): string[] => [
    '-hide_banner',
    '-loglevel',
    'error',
    '-re',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${size}:rate=15:duration=${String(seconds)}`,
    '-f',
    'lavfi',
    '-i',
    `sine=duration=${String(seconds)}`,
    '-c:v',
    ...(codec === 'h264'
      ? ['libx264', '-bf', '0', '-g', '15']
      : ['libx265', '-x265-params', 'log-level=error:bframes=0:keyint=15']),
    '-preset',
    preset,
    '-c:a',
    'aac',
    '-f',
    'flv',
    target
  ]

  const url = (): string =>
    `rtmp://127.0.0.1:${String(ingestPort())}/live/${KEY}`

  /** Runs FFmpeg without blocking: the ingest it publishes to is this process. */
  async function run(args: string[]): Promise<void> {
    const { execFile } = await import('child_process')
    const { promisify } = await import('util')
    await promisify(execFile)(ffmpeg, args)
  }

  async function publishClassic(): Promise<void> {
    await run(encoder(url()))
  }

  /** What an encode sends, tag by tag. */
  function flvTags(codec?: Codec, size?: string, preset?: string): FlvTag[] {
    const flv = execFileSync(
      ffmpeg,
      encoder('pipe:1', codec, size, { preset }),
      { maxBuffer: 64 * 1024 * 1024 }
    )
    return new FlvReader().push(flv)
  }

  /** Sends tags on one connection, each at its own time. */
  async function sendTags(tags: FlvTag[], flv?: FlvForm): Promise<void> {
    const target = parseRtmpUrl(url())
    const socket = new Socket()
    await new Promise<void>(resolve => {
      socket.connect(target.port, target.host, resolve)
    })
    const publisher = new RtmpPublisher(socket, target, { flv })
    await publisher.open()
    const begun = Date.now()
    for (const tag of tags) {
      const due = begun + tag.timestamp - Date.now()
      if (due > 0) await new Promise(resolve => setTimeout(resolve, due))
      publisher.sendTag(tag)
    }
    publisher.close()
  }

  async function publishEnhanced(): Promise<void> {
    await sendTags(flvTags(), 'enhanced')
  }

  const probe = (path: string): string[] =>
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v',
        '-show_entries',
        'stream=codec_name,codec_tag_string',
        '-of',
        'csv=p=0',
        path
      ],
      { encoding: 'utf8' }
    )
      .split('\n')
      .filter(Boolean)

  for (const [form, publish] of [
    ['classic (codec id 7)', publishClassic],
    ['Enhanced RTMP (fourcc avc1)', publishEnhanced]
  ] as const) {
    it(`records ${form} as avc1, and plays it`, async function () {
      await publish()
      for (let waited = 0; waited < 10_000; waited += 100) {
        if (
          existsSync(join(dir, 'init.mp4')) &&
          readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8').includes('.m4s')
        )
          break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      await clearLiveSettled(KEY, 'the publish ended')
      expect(started).deep.equals(['liv_h264'])
      expect(probe(join(dir, 'init.mp4'))).deep.equals(['h264,avc1'])
      expect(new Set(probe(join(dir, LIVE_PLAYLIST_NAME)))).deep.equals(
        new Set(['h264,avc1'])
      )
      // Every picture decodes, read as the finished playlist it will be: the
      // live one has no end, and FFmpeg would wait on it for ever.
      const ended = join(dir, 'ended.m3u8')
      writeFileSync(
        ended,
        `${readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')}#EXT-X-ENDLIST\n`
      )
      const decoded = spawnSync(
        ffmpeg,
        ['-v', 'error', '-i', ended, '-f', 'null', '-'],
        { encoding: 'utf8' }
      )
      expect(decoded.status).equals(0)
      expect(decoded.stderr).equals('')
      const frames = execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-count_frames',
          '-select_streams',
          'v',
          '-show_entries',
          'stream=nb_read_frames',
          '-of',
          'csv=p=0',
          ended
        ],
        { encoding: 'utf8' }
      )
      expect(Number(frames.trim().split('\n')[0])).greaterThan(30)
    })
  }

  /** One part of a recording as a file of its own: its init segment, then its segments. */
  function partFile(init: string, segments: string[]): string {
    const file = join(dir, `part-${init}`)
    writeFileSync(
      file,
      Buffer.concat(
        [init, ...segments].map(name => readFileSync(join(dir, name)))
      )
    )
    return file
  }

  it('takes nothing from a reader, on a path nobody has published to yet', function () {
    const BroadcastServer =
      require('node-media-server/src/server/broadcast_server.js') as new () => {
        broadcastMessage: (packet: unknown) => void
        rtmpVideoHeader: Buffer | null
      }
    const { eventEmitter } =
      require('node-media-server/src/core/context.js') as {
        eventEmitter: { emit: (event: string, session: unknown) => void }
      }
    const shared = new BroadcastServer()
    const data = avcHeaderBody('classic', avcParameterSetNals(1))
    const header = { flags: 2, dts: 0, codec_type: 9, size: data.length, data }
    eventEmitter.emit('prePlay', { id: 'reader', broadcast: shared })
    shared.broadcastMessage(header)
    expect(shared.rtmpVideoHeader).equals(null)
    eventEmitter.emit('prePlay', { id: 'no broadcast' })
  })

  for (const [codec, intruders] of [
    [
      'hevc',
      [
        ['h264', '1280x720'],
        ['h264', '960x540'],
        ['hevc', '1920x1080']
      ]
    ],
    [
      'h264',
      [
        ['hevc', '1280x720'],
        ['h264', '960x540'],
        ['h264', '1920x1080']
      ]
    ]
  ] as const) {
    it(`goes on recording a ${codec} camera, whole, while other FFmpeg publishers try its key`, async function () {
      const camera = run(encoder(url(), codec, '1280x720', { seconds: 8 }))
      for (
        let waited = 0;
        started.length === 0 && waited < 10_000;
        waited += 50
      )
        await new Promise(resolve => setTimeout(resolve, 50))
      for (const [other, size] of intruders) {
        // Each is turned away by the server, and may end with an error for it.
        await run(encoder(url(), other, size, { seconds: 1 })).catch(
          () => undefined
        )
      }
      expect(ignored, 'each was read while the camera was on the air').equals(
        intruders.length
      )
      await camera
      await new Promise(resolve => setTimeout(resolve, 1000))
      await clearLiveSettled(KEY, 'the publish ended')
      expect(started, 'one publish, nothing refused').deep.equals(['liv_h264'])
      const playlist = readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
      expect(playlist).not.contains('#EXT-X-DISCONTINUITY')
      const segments = playlist
        .split('\n')
        .filter(line => line.endsWith('.m4s'))
      const file = partFile('init.mp4', segments)
      const said = execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-count_frames',
          '-select_streams',
          'v',
          '-show_entries',
          'stream=codec_name,width,height,nb_read_frames',
          '-of',
          'csv=p=0',
          file
        ],
        { encoding: 'utf8' }
      )
      expect(said.trim()).equals(`${codec},1280,720,120`)
    })
  }

  for (const [codec, tag, change, size, preset] of [
    ['h264', 'avc1', 'from 720p to 1080p', '1920x1080', 'ultrafast'],
    ['hevc', 'hvc1', 'from 720p to 1080p', '1920x1080', 'ultrafast'],
    ['h264', 'avc1', 'its parameter sets at 720p', '1280x720', 'medium'],
    ['hevc', 'hvc1', 'its parameter sets at 720p', '1280x720', 'medium']
  ] as const) {
    it(`goes on in a new part, which decodes, where an ${codec} camera changes ${change} on one connection`, async function () {
      const before = flvTags(codec, '1280x720')
      const after = flvTags(codec, size, preset)
      const header = (tags: FlvTag[]): FlvTag | undefined =>
        tags.find(one => one.type === 9)
      expect(header(after)?.data.equals(header(before)!.data)).equals(false)
      // The second follows on the first's clock, with no new metadata: its
      // sequence header alone says it has changed.
      const SCRIPT = 18
      const from = Math.max(...before.map(one => one.timestamp)) + 67
      await sendTags([
        ...before,
        ...after
          .filter(one => one.type !== SCRIPT)
          .map(one => ({ ...one, timestamp: one.timestamp + from }))
      ])
      await new Promise(resolve => setTimeout(resolve, 1000))
      await clearLiveSettled(KEY, 'the publish ended')
      expect(started, 'one publish, never refused').deep.equals(['liv_h264'])

      const parts: Array<{ init: string; segments: string[] }> = []
      const playlist = readFileSync(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
      for (const line of playlist.split('\n')) {
        const map = /^#EXT-X-MAP:URI="([^"]+)"/.exec(line)
        if (map != null) parts.push({ init: map[1], segments: [] })
        else if (line.endsWith('.m4s')) parts.at(-1)?.segments.push(line)
      }
      expect(playlist.split('#EXT-X-DISCONTINUITY\n')).length(2)
      expect(parts).length(2)
      const [first, second] = parts.map(({ init, segments }) => {
        const file = partFile(init, segments)
        const decoded = spawnSync(
          ffmpeg,
          ['-v', 'error', '-i', file, '-f', 'null', '-'],
          { encoding: 'utf8' }
        )
        expect(decoded.stderr, init).equals('')
        expect(decoded.status, init).equals(0)
        const said = execFileSync(
          'ffprobe',
          [
            '-v',
            'error',
            '-count_frames',
            '-select_streams',
            'v',
            '-show_entries',
            'stream=codec_tag_string,width,height,nb_read_frames,start_time,duration',
            '-of',
            'json',
            file
          ],
          { encoding: 'utf8' }
        )
        return (JSON.parse(said) as { streams: Array<Record<string, unknown>> })
          .streams[0]
      })
      expect(first).deep.include({
        codec_tag_string: tag,
        width: 1280,
        height: 720
      })
      expect(second).deep.include({
        codec_tag_string: tag,
        width: Number(size.split('x')[0]),
        height: Number(size.split('x')[1])
      })
      // The new part follows the first, at most a writer's start behind it.
      const gap =
        Number(second.start_time) -
        Number(first.start_time) -
        Number(first.duration)
      expect(gap, 'between the parts').within(-0.1, 1)
      // Sixty pictures of each, and none lost where they changed.
      expect(Number(first.nb_read_frames)).equals(60)
      expect(Number(second.nb_read_frames)).equals(60)
    })
  }
})
