import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { STREAM_REFUSAL_PREFIXES } from '../../common/api'
import {
  avcHeaderBody,
  configuredAvcInit,
  configuredInit,
  hevcHeaderBody,
  hevcSegment,
  IDR_SLICE,
  parameterSetNals,
  soundHeaderBody
} from './frameWallFixture'
import {
  configureIngest,
  forcePublishForTest,
  HEADER_WAIT_MS,
  type LiveEvent,
  publishArrivedForTest,
  publishGoneForTest,
  resetForTest,
  setLive,
  statusFor,
  type TestSession,
  tickSamplerForTest,
  WRITER_INIT_NAME,
  WRITER_PLAYLIST_NAME,
  writerForTest
} from './splitter'
import { firstPublishOnDisk, placedAt } from './splitterFixtures'

// This process's own: another test run on the machine has its own.
const LIVE_TMP = mkdtempSync(join(tmpdir(), 'ts-live-test-'))

const KEY = 'ts_codecholdkeycodecholdkey'
const FOURCC_HEVC = 0x68766331
const FOURCC_AVC = 0x61766331
const FOURCC_VP9 = 0x76703039
const ROOT = join(LIVE_TMP, 'codec-hold')
const DIR = join(ROOT, 'recording')
const FAKE = join(ROOT, 'ffmpeg.sh')
const SPAWNS = join(ROOT, 'spawns.txt')
const START_MS = 1_790_000_000_000

/** SPS units libx264 and libx265 wrote, at the size each names. */
const SPS = {
  avc1080: '67640028acd940780227e5c044000003000400000300f03c60c658',
  avc422: '677a0028b6cb403c0113f1380880000003008000001e078c1950',
  avc540: '6764001facd940f0117ef0110000030001000003003c0f183196',
  avc720: '6764001facd9405005bb0110000003001000000303c0f1831960',
  hevc720:
    '42010101600000030090000003000003005da00280802d16595952930bc05a020000030002000003003c10',
  hevc1080:
    '420101016000000300900000030000030078a003c0801107cb965654a4c2f0168080000003008000000f04',
  hevc1440:
    '420101016000000300900000030000030096a001402005a16595952930bc05a020000003002000000303c1'
}
/** What a camera sending `SPS.avc422` is told. */
const COLOR_REFUSAL =
  'TeamStation takes H.264 in 8-bit 4:2:0 color. This stream is 10-bit 4:2:2 — change the encoder’s color format and start it again.'
const AVC_PPS = Buffer.from('68ebe3cb22c0', 'hex')

interface Packet {
  flags: number
  dts: number
  codec_id?: number
  data?: Buffer
  metadataCodec?: number | string
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Stands in for FFmpeg, as hard on a recording as FFmpeg is when it starts. */
function fakeWriter(clobbers = true): void {
  writeFileSync(
    FAKE,
    [
      '#!/bin/sh',
      ...(clobbers
        ? [
            `printf 'a writer was here' > ${join(DIR, 'init.mp4')}`,
            `printf 'a part-made segment' > ${join(DIR, 'seg000003.m4s')}`,
            `printf '#EXTINF:1.000000,\\nseg000003.m4s\\n' >> ${join(DIR, 'master.m3u8')}`
          ]
        : []),
      // Last, so that a writer `spawned` counts has done all it does.
      `echo "$$ $*" >> ${SPAWNS}`,
      'exec sleep 30',
      ''
    ].join('\n')
  )
  chmodSync(FAKE, 0o755)
}

function spawned(): string[][] {
  try {
    return readFileSync(SPAWNS, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => line.split(' '))
  } catch {
    return []
  }
}

/** Everything in the recording's folder, byte for byte. */
function recording(): Record<string, string> {
  const held: Record<string, string> = {}
  for (const name of readdirSync(DIR)) {
    held[name] = readFileSync(join(DIR, name)).toString('base64')
  }
  return held
}

/** The packets node-media-server was handed, to keep and to send its readers. */
let kept: Packet[] = []

/** node-media-server's `BroadcastServer`, down to its metadata. */
function broadcast(
  publisher: () => TestSession
): NonNullable<TestSession['broadcast']> {
  return {
    publisher: publisher(),
    subscribers: new Map(),
    broadcastMessage: (packet: Packet) => {
      kept.push(packet)
      if (packet.flags === 5) publisher().videoCodec = packet.metadataCodec
    }
  }
}

function session(id: string, videoCodec?: number): TestSession {
  const made: TestSession = {
    id,
    streamApp: 'live',
    streamName: KEY,
    streamPath: `/live/${KEY}`,
    videoCodec,
    close: () => undefined,
    socket: { destroy: () => undefined }
  }
  made.broadcast = broadcast(() => made)
  return made
}

function appendEndlist(): void {
  const path = join(DIR, 'master.m3u8')
  writeFileSync(path, `${readFileSync(path, 'utf8')}#EXT-X-ENDLIST\n`)
}

describe('a publish on a key that already holds a recording', function () {
  this.timeout(60_000)
  let events: LiveEvent[]
  let logs: string[]

  const refusals = (): LiveEvent[] =>
    events.filter(
      event =>
        event.type === 'publishEnded' &&
        STREAM_REFUSAL_PREFIXES.some(prefix => event.reason.startsWith(prefix))
    )
  /** The tag each publish the controller was told of was started with. */
  const heardTags = (): string[] =>
    events.flatMap(event =>
      event.type === 'publishStarted' ? [event.codecTag] : []
    )
  /** The streams the controller was told have started publishing. */
  const heard = (): string[] =>
    events.flatMap(event =>
      event.type === 'publishStarted' ? [event.liveStreamId] : []
    )
  const live = (videoStartMs?: number): void => {
    setLive(KEY, {
      liveStreamId: 'liv_hold',
      hlsDir: DIR,
      destinations: [],
      videoStartMs
    })
  }
  // As long as a loaded machine's FFmpeg might need; a pass never waits it.
  const until = async (done: () => boolean): Promise<void> => {
    for (let waited = 0; !done() && waited < 20_000; waited += 10)
      await sleep(10)
    expect(done(), 'timed out').equals(true)
  }
  /**
   * The key's writer has said that it started. One that is killed before that
   * leaves nothing for `spawned` to count, however long a test waits.
   */
  const writerStarted = async (): Promise<void> => {
    await until(() => {
      const pid = writerForTest(KEY)?.pid
      return pid != null && spawned().some(([of]) => of === String(pid))
    })
  }
  const send = (made: TestSession, packet: Packet): void => {
    made.broadcast?.broadcastMessage?.(packet)
  }

  /**
   * What a publisher sends first: the sequence header of the configuration
   * `firstPublishOnDisk` recorded, and a keyframe.
   */
  const showSound = (made: TestSession): void => {
    send(made, {
      flags: 0,
      dts: 0,
      codec_id: 10,
      data: soundHeaderBody(Buffer.from([0x11, 0x90]))
    })
  }
  const show = (made: TestSession, codec: 12 | typeof FOURCC_HEVC): void => {
    const header = hevcHeaderBody(
      codec === 12 ? 'classic' : 'enhanced',
      parameterSetNals(1)
    )
    send(made, {
      flags: codec === 12 ? 4 : 2,
      dts: 0,
      codec_id: codec,
      data: header
    })
    send(made, { flags: 3, dts: 0, codec_id: codec })
  }
  /** A sequence header alone, Enhanced RTMP, with `sps` or stand-in sets. */
  const showHeader = (
    made: TestSession,
    family: 'hevc' | 'h264',
    sps?: string,
    codecId?: number
  ): void => {
    const data =
      family === 'hevc'
        ? hevcHeaderBody(
            'enhanced',
            sps == null
              ? parameterSetNals(1)
              : [parameterSetNals(1)[0], Buffer.from(sps, 'hex')]
          )
        : avcHeaderBody('enhanced', [
            Buffer.from(sps ?? SPS.avc1080, 'hex'),
            AVC_PPS
          ])
    send(made, {
      flags: 2,
      dts: 0,
      codec_id: codecId ?? (family === 'hevc' ? FOURCC_HEVC : FOURCC_AVC),
      data
    })
  }

  /** Forgets the key and its writers, and puts the recording back. */
  const anew = (): void => {
    resetForTest()
    rmSync(SPAWNS, { force: true })
    rmSync(DIR, { recursive: true, force: true })
    mkdirSync(DIR, { recursive: true })
    configureIngest({
      ffmpegPath: FAKE,
      bindHost: '127.0.0.1',
      port: 19_371,
      app: 'live',
      segmentSeconds: 4,
      log: message => logs.push(message),
      onEvent: event => events.push(event)
    })
  }

  beforeEach(function () {
    rmSync(ROOT, { recursive: true, force: true })
    mkdirSync(DIR, { recursive: true })
    fakeWriter()
    events = []
    logs = []
    kept = []
    anew()
  })

  afterEach(function () {
    resetForTest()
    for (const [pid] of spawned()) {
      try {
        process.kill(Number(pid), 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
    rmSync(ROOT, { recursive: true, force: true })
  })

  it('leaves every byte of an HEVC recording alone when the publish is H.264', async function () {
    firstPublishOnDisk(DIR, START_MS)
    const before = recording()
    live(START_MS)
    const made = session('wrong camera', 7)
    publishArrivedForTest(made)
    showHeader(made, 'h264')
    await sleep(100)
    tickSamplerForTest()
    await sleep(100)

    expect(spawned(), 'no writer').length(0)
    expect(recording()).deep.equals(before)
    expect(refusals()).length(1)
    expect(statusFor(KEY)?.ingress.publishing).equals(false)
  })

  it('leaves a closed playlist closed when the publish is refused', async function () {
    firstPublishOnDisk(DIR, START_MS)
    appendEndlist()
    const before = recording()
    live(START_MS)
    const made = session('wrong camera', 7)
    publishArrivedForTest(made)
    showHeader(made, 'h264')
    await sleep(100)
    tickSamplerForTest()

    expect(spawned()).length(0)
    expect(recording()).deep.equals(before)
  })

  it('writes nothing until the codec is known, then refuses H.264', async function () {
    firstPublishOnDisk(DIR, START_MS)
    const before = recording()
    live(START_MS)
    const made = session('wrong camera')
    publishArrivedForTest(made)
    await sleep(100)
    tickSamplerForTest()
    expect(spawned(), 'still unknown').length(0)
    expect(refusals(), 'still unknown').length(0)

    // Metadata naming the other codec is not the publish showing it.
    send(made, { flags: 5, dts: 0, metadataCodec: 7 })
    tickSamplerForTest()
    expect(refusals(), 'metadata alone').length(0)

    showHeader(made, 'h264')
    expect(refusals()).length(1)
    expect(recording()).deep.equals(before)
  })

  it('takes an H.264 publish onto a recording that has nothing yet, and says it started', async function () {
    live(START_MS)
    const made = session('camera', FOURCC_AVC)
    publishArrivedForTest(made)
    showHeader(made, 'h264')
    showSound(made)
    await until(() => spawned().length === 1)
    tickSamplerForTest()
    expect(refusals()).length(0)
    expect(heard()).deep.equals(['liv_hold'])
    const args = spawned()[0]
    expect(args[args.indexOf('-tag:v') + 1]).equals('avc1')
    // And the live row is told the same tag, for the players (U8).
    expect(heardTags()).deep.equals(['avc1'])
  })

  it('still refuses VP9, and writes nothing for it', async function () {
    live(START_MS)
    publishArrivedForTest(session('wrong camera', FOURCC_VP9))
    await sleep(100)
    tickSamplerForTest()
    expect(spawned()).length(0)
    expect(heard()).length(0)
    const refused = refusals()
    expect(refused).length(1)
    expect(refused[0].type === 'publishEnded' && refused[0].reason).equals(
      'TeamStation takes H.264 and HEVC. This stream is vp09, which it cannot store.'
    )
    expect(readdirSync(DIR)).deep.equals([])
  })

  it('refuses H.264 from a publisher that sends no metadata', async function () {
    firstPublishOnDisk(DIR, START_MS)
    const before = recording()
    live(START_MS)
    const made = session('wrong camera')
    publishArrivedForTest(made)
    send(made, { flags: 1, dts: 0, codec_id: 10 })
    send(made, { flags: 2, dts: 0, codec_id: 7 })
    await sleep(100)
    tickSamplerForTest()

    expect(spawned()).length(0)
    expect(refusals()).length(1)
    expect(recording()).deep.equals(before)
  })

  it('refuses during a continuation, with the last writer still finishing', async function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const hevc = session('camera', FOURCC_HEVC)
    publishArrivedForTest(hevc)
    show(hevc, FOURCC_HEVC)
    await until(() => spawned().length === 1)
    await writerStarted()
    const writer = writerForTest(KEY)
    publishGoneForTest(hevc)
    const before = recording()

    // The wrong camera arrives while the writer flushes. It finishes first,
    // and the sampler's refusal lands after: the start that was owed then
    // must not run.
    publishArrivedForTest(session('wrong camera', FOURCC_VP9))
    writer?.kill('SIGKILL')
    await until(() => writerForTest(KEY) == null)
    await sleep(100)
    tickSamplerForTest()
    expect(refusals()).length(1)
    expect(spawned(), 'nothing started on its exit').length(1)
    expect(recording()).deep.equals(before)

    // The camera itself comes back, and the recording goes on.
    const again = session('camera again', FOURCC_HEVC)
    publishArrivedForTest(again)
    show(again, FOURCC_HEVC)
    showSound(again)
    await until(() => spawned().length === 2)
    // A writer continuing the recording: its own playlist and init segment,
    // numbered after the segment the last writer left.
    const next = spawned()[1]
    const flags = next[next.indexOf('-hls_flags') + 1].split('+')
    expect(flags).not.includes('append_list')
    expect(next[next.indexOf('-start_number') + 1]).equals('4')
    expect(next[next.indexOf('-hls_fmp4_init_filename') + 1]).equals(
      WRITER_INIT_NAME
    )
    expect(next.at(-1)).equals(join(DIR, WRITER_PLAYLIST_NAME))
  })

  it('refuses a newcomer that replaced a quiet publisher, its writer still finishing', async function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const stalled = session('stalled camera', FOURCC_HEVC)
    publishArrivedForTest(stalled)
    show(stalled, FOURCC_HEVC)
    await until(() => spawned().length === 1)
    await writerStarted()
    const writer = writerForTest(KEY)
    for (let tick = 0; tick < 3; tick += 1) tickSamplerForTest()
    const before = recording()

    publishArrivedForTest(session('wrong camera', FOURCC_VP9))
    expect(logs.join('\n')).contains('replaces it')
    writer?.kill('SIGKILL')
    await until(() => writerForTest(KEY) == null)
    await sleep(100)
    tickSamplerForTest()
    expect(refusals()).length(1)

    expect(spawned()).length(1)
    expect(recording()).deep.equals(before)
  })

  it('holds a writer past metadata until the first picture has shown its headers', async function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const made = session('camera')
    publishArrivedForTest(made)
    await sleep(50)
    expect(spawned()).length(0)
    send(made, { flags: 5, dts: 0, metadataCodec: FOURCC_HEVC })
    await sleep(50)
    expect(spawned(), 'metadata is not a sequence header').length(0)
    show(made, FOURCC_HEVC)
    await until(() => spawned().length === 1)
    const args = spawned()[0]
    expect(args[args.indexOf('-hls_fmp4_init_filename') + 1]).equals(
      WRITER_INIT_NAME
    )
    expect(args.at(-1)).equals(join(DIR, WRITER_PLAYLIST_NAME))
  })

  for (const [name, codec] of [
    ['classic', 12],
    ['enhanced', FOURCC_HEVC]
  ] as const) {
    it(`starts the writer on the first ${name} HEVC packet with no metadata`, async function () {
      firstPublishOnDisk(DIR, START_MS)
      live(START_MS)
      const made = session('camera')
      publishArrivedForTest(made)
      await sleep(50)
      send(made, { flags: 0, dts: 0, codec_id: 10 })
      await sleep(50)
      expect(spawned(), 'audio says nothing about the picture').length(0)
      show(made, codec)
      await until(() => spawned().length === 1)
      tickSamplerForTest()
      expect(refusals()).length(0)
    })
  }

  it('starts one writer however many packets follow the one that showed HEVC', async function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const made = session('camera')
    publishArrivedForTest(made)
    await sleep(50)
    show(made, 12)
    for (let dts = 0; dts < 20; dts += 1) {
      send(made, { flags: 3, dts, codec_id: 12 })
    }
    await writerStarted()
    await sleep(100)
    expect(spawned()).length(1)
  })

  it('starts nothing for a publisher that left before it showed a codec', async function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const made = session('camera')
    publishArrivedForTest(made)
    await sleep(50)
    publishGoneForTest(made)
    send(made, { flags: 4, dts: 0, codec_id: 12 })
    await sleep(100)
    expect(spawned()).length(0)
  })

  it('never reads a later video packet over what metadata said', async function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const made = session('camera', FOURCC_HEVC)
    publishArrivedForTest(made)
    show(made, FOURCC_HEVC)
    await until(() => spawned().length === 1)
    send(made, { flags: 4, dts: 0, codec_id: 7 })
    expect(made.videoCodec).equals(FOURCC_HEVC)
  })

  it('protects a video that lost its publish before a segment closed', async function () {
    live(START_MS)
    publishArrivedForTest(session('wrong camera', FOURCC_VP9))
    await sleep(100)
    tickSamplerForTest()
    expect(spawned()).length(0)
    expect(readdirSync(DIR)).deep.equals([])
  })

  it('carries a normal HEVC continuation on exactly as one with nothing to wait for', async function () {
    // The arguments of a writer that never met the check, as a baseline.
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    forcePublishForTest(KEY, true)
    await until(() => spawned().length === 1)
    const baseline = spawned()[0].slice(1)

    for (const codec of [12, FOURCC_HEVC, 'hvc1', 'hev1']) {
      anew()
      firstPublishOnDisk(DIR, START_MS)
      live(START_MS)
      const made = session('camera')
      Object.assign(made, { videoCodec: codec })
      publishArrivedForTest(made)
      show(made, codec === 12 ? 12 : FOURCC_HEVC)
      // No sampler tick: one that has shown itself has nothing to wait for.
      await until(() => spawned().length === 1)
      expect(spawned()[0].slice(1), String(codec)).deep.equals(baseline)
    }
  })

  it('lets a late reader of classic HEVC have its header and keyframes', function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const made = session('camera', 12)
    const seen: number[] = []
    const passOn = made.broadcast?.broadcastMessage
    made.broadcast!.broadcastMessage = packet => {
      seen.push(packet.flags)
      passOn?.(packet)
    }
    publishArrivedForTest(made)
    const hevc = (first: number, second: number): Packet => ({
      flags: 4,
      dts: 0,
      codec_id: 12,
      data: Buffer.from([first, second, 0, 0, 0])
    })
    // The header, a keyframe and a picture between keyframes.
    send(made, hevc(0x1c, 0))
    send(made, hevc(0x1c, 1))
    send(made, hevc(0x2c, 1))
    expect(seen).deep.equals([2, 3, 4])

    // H.264 and Enhanced RTMP are node-media-server's own to read.
    seen.length = 0
    send(made, { flags: 4, dts: 0, codec_id: 7, data: Buffer.from([0x17, 0]) })
    send(made, {
      flags: 4,
      dts: 0,
      codec_id: FOURCC_HEVC,
      data: Buffer.from([0x9c, 0])
    })
    send(made, { flags: 4, dts: 0, codec_id: 12 })
    expect(seen).deep.equals([4, 4, 4])
  })

  it('places a writer that waited where it would have gone without waiting', async function () {
    fakeWriter(false)
    // Five minutes in, with a publisher that sends no frame wall clocks.
    const videoStartMs = Date.now() - 300_000
    const { init } = firstPublishOnDisk(DIR, videoStartMs)
    live(videoStartMs)
    const made = session('camera')
    const publishedAt = Date.now()
    publishArrivedForTest(made)
    await sleep(1500)
    show(made, 12)
    await until(() => spawned().length === 1)
    expect(logs.join('\n')).match(/waited 1[4-9]\d\d ms/)

    writeFileSync(join(DIR, 'seg000003.m4s'), hevcSegment(0, [IDR_SLICE]))
    const firstPdtMs = videoStartMs + 1400
    const expected = (publishedAt - firstPdtMs) / 1000
    const at = await placedAt(DIR, init, 'seg000003.m4s', 1, () => {
      tickSamplerForTest()
    })
    expect(at, 'on the clock of the publish').closeTo(expected, 0.5)
  })

  it('counts a wait from the publish waiting, not from an earlier one', async function () {
    firstPublishOnDisk(DIR, START_MS)
    live(START_MS)
    const left = session('camera')
    publishArrivedForTest(left)
    await sleep(1100)
    publishGoneForTest(left)
    await sleep(300)

    const made = session('camera again')
    publishArrivedForTest(made)
    show(made, 12)
    await until(() => spawned().length === 1)
    expect(logs.join('\n')).match(/waited \d{1,3} ms/)
  })

  it('starts a first publish the moment it has shown HEVC and its sound', async function () {
    live()
    const made = session('camera', FOURCC_HEVC)
    publishArrivedForTest(made)
    expect(heard(), 'its size is not known yet').deep.equals([])
    showHeader(made, 'hevc')
    expect(heard(), 'accepted on its header').deep.equals(['liv_hold'])
    expect(heardTags()).deep.equals(['hvc1'])
    expect(spawned(), 'sound first').length(0)
    showSound(made)
    await until(() => spawned().length === 1)
    expect(logs.join('\n')).match(/waited \d{1,3} ms/)
  })

  it('writes nothing for a first publish until it shows HEVC', async function () {
    live()
    const made = session('camera')
    publishArrivedForTest(made)
    await sleep(100)
    expect(spawned(), 'no writer yet').length(0)
    expect(heard(), 'no word yet').deep.equals([])

    send(made, { flags: 5, dts: 0, metadataCodec: FOURCC_HEVC })
    expect(heard(), 'metadata does not give its size').deep.equals([])
    showHeader(made, 'hevc')
    expect(heard()).deep.equals(['liv_hold'])
    showSound(made)
    await until(() => spawned().length === 1)
  })

  it('hears nothing of a writer that goes after its key was forgotten', async function () {
    live()
    const made = session('camera')
    publishArrivedForTest(made)
    show(made, 12)
    showSound(made)
    await writerStarted()
    const writer = writerForTest(KEY)!
    anew()
    events = []
    await until(() => writer.exitCode != null || writer.signalCode != null)
    await sleep(100)
    expect(events).deep.equals([])
  })

  describe('a refused publish never looks published', function () {
    const onTheAir = (): LiveEvent[] =>
      events.filter(
        event => event.type === 'status' && event.status.ingress.publishing
      )

    it('says nothing of a first VP9 publish and leaves its folder empty', async function () {
      live()
      const made = session('wrong camera', FOURCC_VP9)
      publishArrivedForTest(made)
      made.inBytes = 500_000
      await sleep(100)
      expect(statusFor(KEY)?.ingress.publishing, 'it is connected').equals(true)
      expect(heard(), 'but not published').deep.equals([])
      tickSamplerForTest()
      await sleep(100)

      expect(heard()).deep.equals([])
      expect(onTheAir(), 'no status says it is on the air').deep.equals([])
      expect(refusals()).length(1)
      expect(spawned(), 'no writer').length(0)
      expect(readdirSync(DIR), 'nothing written').deep.equals([])
    })

    it('sends no status while bytes arrive and the codec is unknown', async function () {
      live()
      const made = session('camera')
      publishArrivedForTest(made)
      made.inBytes = 500_000
      tickSamplerForTest()

      expect(statusFor(KEY)?.ingress.bytesPerSecond).is.above(0)
      expect(onTheAir(), 'nothing moves the quiet clock').deep.equals([])

      send(made, { flags: 5, dts: 0, metadataCodec: FOURCC_HEVC })
      expect(onTheAir(), 'its size is not known yet').deep.equals([])
      showHeader(made, 'hevc')
      expect(onTheAir(), 'accepted, it is heard of').length.above(0)
    })

    it('says nothing of a VP9 publish that leaves before the sampler looks', async function () {
      live()
      const made = session('wrong camera', FOURCC_VP9)
      publishArrivedForTest(made)
      await sleep(50)
      publishGoneForTest(made)
      await sleep(50)

      expect(heard()).deep.equals([])
      expect(refusals()).length(0)
      expect(spawned()).length(0)
    })

    it('says nothing of VP9 seen only in its packets', async function () {
      live()
      const made = session('wrong camera')
      publishArrivedForTest(made)
      send(made, { flags: 2, dts: 0, codec_id: FOURCC_VP9 })
      send(made, { flags: 3, dts: 0, codec_id: FOURCC_VP9 })
      tickSamplerForTest()

      expect(heard()).deep.equals([])
      expect(refusals()).length(1)
    })

    it('hears of each retry only when one may be recorded, and of that one once', async function () {
      live()
      for (const round of [1, 2, 3]) {
        publishArrivedForTest(session(`retry ${round}`, FOURCC_VP9))
        await sleep(20)
        tickSamplerForTest()
      }
      expect(heard()).deep.equals([])
      expect(refusals()).length(3)

      const good = session('camera')
      publishArrivedForTest(good)
      showHeader(good, 'hevc')
      send(good, { flags: 3, dts: 1, codec_id: FOURCC_HEVC })
      tickSamplerForTest()
      tickSamplerForTest()
      expect(heard()).deep.equals(['liv_hold'])
    })

    it('hears of a real publish once, and not of a refused one after it', async function () {
      live()
      const good = session('camera', FOURCC_HEVC)
      publishArrivedForTest(good)
      showHeader(good, 'hevc')
      showSound(good)
      await until(() => spawned().length === 1)
      await writerStarted()
      const writer = writerForTest(KEY)
      publishGoneForTest(good)
      writer?.kill('SIGKILL')
      await until(() => writerForTest(KEY) == null)

      publishArrivedForTest(session('wrong camera', FOURCC_VP9))
      await sleep(50)
      tickSamplerForTest()

      expect(heard()).deep.equals(['liv_hold'])
      expect(refusals()).length(1)
    })

    it('takes a header by what it holds, where node-media-server could not name its codec', async function () {
      live()
      const made = session('camera')
      publishArrivedForTest(made)
      showHeader(made, 'hevc', undefined, 0)
      expect(heard()).deep.equals(['liv_hold'])
      expect(heardTags()).deep.equals(['hvc1'])
    })

    it('waits for the sequence header, however long, before it takes a publish', async function () {
      live()
      const made = session('camera', FOURCC_HEVC)
      publishArrivedForTest(made)
      showSound(made)
      for (let tick = 0; tick < 3; tick += 1) tickSamplerForTest()
      await sleep(100)
      expect(heard()).deep.equals([])
      expect(spawned()).length(0)
      expect(refusals()).length(0)
    })
  })

  describe('a picture outside 720p to 1080p', function () {
    for (const [name, family, codec, sps, size] of [
      ['HEVC', 'hevc', FOURCC_HEVC, SPS.hevc1440, '2560 × 1440'],
      ['H.264', 'h264', 7, SPS.avc540, '960 × 540']
    ] as const) {
      it(`refuses ${size} ${name} on its sequence header, before anything is written`, async function () {
        live()
        const made = session('camera')
        publishArrivedForTest(made)
        // Its metadata names the codec ahead of the header, as FFmpeg's does.
        send(made, { flags: 5, dts: 0, metadataCodec: codec })
        showSound(made)
        expect(refusals(), 'the codec alone is fine').length(0)
        showHeader(made, family, sps, family === 'hevc' ? codec : 0)

        // No sampler tick: the header decides it.
        const refused = refusals()
        expect(refused).length(1)
        expect(refused[0].type === 'publishEnded' && refused[0].reason).equals(
          `TeamStation takes 720p to 1080p. This stream is ${size} — change the resolution and start it again.`
        )
        expect(statusFor(KEY)?.ingress.publishing).equals(false)
        expect(heard(), 'never on the air').deep.equals([])
        await sleep(100)
        tickSamplerForTest()
        expect(refusals(), 'refused once').length(1)
        expect(spawned(), 'no writer').length(0)
        expect(readdirSync(DIR), 'nothing written').deep.equals([])
      })
    }

    it('takes 1080p onto a recording after a refused 540p try', async function () {
      live()
      const small = session('camera', FOURCC_AVC)
      publishArrivedForTest(small)
      showHeader(small, 'h264', SPS.avc540)
      expect(refusals()).length(1)

      const good = session('camera again', FOURCC_AVC)
      publishArrivedForTest(good)
      showHeader(good, 'h264', SPS.avc1080)
      showSound(good)
      await until(() => spawned().length === 1)
      expect(heard()).deep.equals(['liv_hold'])
      expect(refusals()).length(1)
    })
  })

  describe('H.264 in a color format few devices play', function () {
    it('is refused on its sequence header, before anything is written', async function () {
      live()
      const made = session('camera')
      publishArrivedForTest(made)
      send(made, { flags: 5, dts: 0, metadataCodec: 7 })
      showSound(made)
      expect(refusals(), 'the codec alone is fine').length(0)
      showHeader(made, 'h264', SPS.avc422, 0)
      const refused = refusals()
      expect(refused).length(1)
      expect(refused[0].type === 'publishEnded' && refused[0].reason).equals(
        COLOR_REFUSAL
      )
      expect(statusFor(KEY)?.ingress.publishing).equals(false)
      expect(heard(), 'never on the air').deep.equals([])
      await sleep(100)
      tickSamplerForTest()
      expect(refusals(), 'refused once').length(1)
      expect(spawned(), 'no writer').length(0)
      expect(readdirSync(DIR), 'nothing written').deep.equals([])
    })
  })

  describe('judged by its sequence header', function () {
    const SWITCHED = (codec: string): string =>
      `What happened? This stream has already been started with ${codec} and therefore must be streamed with the same codec. End the stream and start a new stream to switch codecs.`
    const refusedFor = (): string[] =>
      refusals().flatMap(event =>
        event.type === 'publishEnded' ? [event.reason] : []
      )
    /** A camera on a new recording, accepted, its writer started and reading. */
    const onAir = async (
      family: 'hevc' | 'h264',
      sps: string
    ): Promise<TestSession> => {
      const made = session('camera')
      publishArrivedForTest(made)
      showHeader(made, family, sps)
      showSound(made)
      send(made, { flags: 3, dts: 0 })
      await writerStarted()
      attachReader(made)
      return made
    }
    /** The writer's own reader: it exits when that is closed, as FFmpeg does. */
    const attachReader = (made: TestSession): void => {
      const writer = writerForTest(KEY)
      made.broadcast?.subscribers?.set('hls', {
        streamQuery: { writer: 'hls' },
        close: () => writer?.kill('SIGKILL')
      })
    }
    /** What the recording's first writer leaves: a whole init segment and one segment. */
    const firstPart = (
      sps: string,
      init = configuredInit(
        [parameterSetNals(1)[0], Buffer.from(sps, 'hex')],
        Buffer.from([0x11, 0x90])
      )
    ): void => {
      writeFileSync(join(DIR, 'init.mp4'), init)
      writeFileSync(join(DIR, 'seg000000.m4s'), hevcSegment(0, [IDR_SLICE]))
      writeFileSync(
        join(DIR, 'master.m3u8'),
        '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4.000000,\nseg000000.m4s\n'
      )
    }
    const initOf = (args: string[]): string =>
      args[args.indexOf('-hls_fmp4_init_filename') + 1]

    for (const [says, metadataCodec, family, tag] of [
      ['H.264', 7, 'hevc', 'hvc1'],
      ['HEVC', 12, 'h264', 'avc1']
    ] as const) {
      it(`takes a publish whose metadata says ${says} for the ${tag} its header shows`, async function () {
        live()
        const made = session('camera')
        publishArrivedForTest(made)
        send(made, { flags: 5, dts: 0, metadataCodec })
        showHeader(made, family)
        showSound(made)
        await until(() => spawned().length === 1)
        expect(heardTags()).deep.equals([tag])
        const args = spawned()[0]
        expect(args[args.indexOf('-tag:v') + 1]).equals(tag)
      })
    }

    it('lets an encoder that misnames its codec carry its own recording on', async function () {
      firstPublishOnDisk(DIR, START_MS)
      live(START_MS)
      const made = session('camera')
      publishArrivedForTest(made)
      send(made, { flags: 5, dts: 0, metadataCodec: 7 })
      tickSamplerForTest()
      expect(refusals(), 'metadata is not held against it').length(0)
      show(made, FOURCC_HEVC)
      showSound(made)
      await until(() => spawned().length === 1)
      expect(refusals()).length(0)
    })

    it('takes a codec spelled as a word for that codec', async function () {
      for (const codec of ['H264', 'hevc', 'h265']) {
        anew()
        live()
        const made = session('camera')
        Object.assign(made, { videoCodec: codec })
        publishArrivedForTest(made)
        tickSamplerForTest()
        expect(refusals(), codec).length(0)
        expect(statusFor(KEY)?.ingress.publishing, codec).equals(true)
      }
    })

    it('leaves a codec’s name it does not know for the header, and refuses the name of another codec', async function () {
      const says = (metadataCodec: string): TestSession => {
        anew()
        live()
        const made = session('camera')
        publishArrivedForTest(made)
        send(made, { flags: 5, dts: 0, metadataCodec })
        tickSamplerForTest()
        return made
      }
      for (const [word, family, tag] of [
        ['avc', 'h264', 'avc1'],
        ['H.264', 'h264', 'avc1'],
        ['H.265', 'hevc', 'hvc1']
      ] as const) {
        const made = says(word)
        expect(refusals(), word).length(0)
        showHeader(made, family)
        showSound(made)
        await until(() => spawned().length === 1)
        const args = spawned()[0]
        expect(args[args.indexOf('-tag:v') + 1], word).equals(tag)
        expect(refusals(), word).length(0)
      }
      for (const word of ['vp9', 'AV1']) {
        events = []
        says(word)
        expect(refusedFor()).deep.equals([
          `TeamStation takes H.264 and HEVC. This stream is ${word.toLowerCase()}, which it cannot store.`
        ])
      }
    })

    it('waits for a writer still on the recording’s first segment, then refuses the other codec', async function () {
      // FFmpeg opens init.mp4 empty, and fills it as its first segment closes.
      fakeWriter(false)
      live()
      const hevc = session('camera', FOURCC_HEVC)
      publishArrivedForTest(hevc)
      showHeader(hevc, 'hevc', SPS.hevc1080)
      showSound(hevc)
      await writerStarted()
      const writer = writerForTest(KEY)
      writeFileSync(join(DIR, 'init.mp4'), '')
      publishGoneForTest(hevc)

      const avc = session('another camera')
      publishArrivedForTest(avc)
      showHeader(avc, 'h264')
      showSound(avc)
      tickSamplerForTest()
      expect(heard(), 'not on the air yet').deep.equals(['liv_hold'])
      expect(refusals(), 'nor refused').length(0)

      firstPart(SPS.hevc1080)
      const before = recording()
      writer?.kill('SIGKILL')
      await until(() => refusals().length === 1)
      expect(refusedFor()).deep.equals([SWITCHED('HEVC')])
      expect(heard(), 'the camera it began with alone').deep.equals([
        'liv_hold'
      ])
      await sleep(100)
      expect(spawned(), 'no writer for it').length(1)
      expect(recording()).deep.equals(before)
    })

    it('takes the other codec where that writer finishes with nothing recorded', async function () {
      fakeWriter(false)
      live()
      const hevc = session('camera')
      publishArrivedForTest(hevc)
      showHeader(hevc, 'hevc', SPS.hevc1080)
      showSound(hevc)
      await writerStarted()
      const writer = writerForTest(KEY)
      publishGoneForTest(hevc)

      const avc = session('another camera')
      publishArrivedForTest(avc)
      showHeader(avc, 'h264')
      showSound(avc)
      expect(heardTags()).deep.equals(['hvc1'])
      writer?.kill('SIGKILL')
      await until(() => spawned().length === 2)
      expect(heardTags()).deep.equals(['hvc1', 'avc1'])
      expect(refusals()).length(0)
    })

    it('takes the same codec as that writer’s at once, and starts its own once that has finished', async function () {
      fakeWriter(false)
      live()
      const first = session('camera')
      publishArrivedForTest(first)
      showHeader(first, 'hevc', SPS.hevc1080)
      showSound(first)
      await writerStarted()
      const writer = writerForTest(KEY)
      publishGoneForTest(first)

      const again = session('camera again')
      publishArrivedForTest(again)
      showHeader(again, 'hevc', SPS.hevc1080)
      showSound(again)
      send(again, { flags: 3, dts: 0 })
      expect(heard()).length(2)
      expect(spawned()).length(1)
      firstPart(SPS.hevc1080)
      writer?.kill('SIGKILL')
      await until(() => spawned().length === 2)
      expect(heard()).length(2)
      expect(refusals()).length(0)
    })

    it('refuses an H.264 camera on the air that changes to 10-bit 4:2:2', async function () {
      fakeWriter(false)
      live()
      const made = await onAir('h264', SPS.avc1080)
      kept = []
      showHeader(made, 'h264', SPS.avc422)
      expect(refusedFor()).deep.equals([COLOR_REFUSAL])
      expect(kept, 'its header reaches nobody').length(0)
      expect(statusFor(KEY)?.ingress.publishing).equals(false)
      await until(() => writerForTest(KEY) == null)
    })

    for (const [change, sps, reason] of [
      [
        'to 1440p',
        SPS.hevc1440,
        'TeamStation takes 720p to 1080p. This stream is 2560 × 1440 — change the resolution and start it again.'
      ],
      ['to H.264', undefined, SWITCHED('HEVC')]
    ] as const) {
      it(`refuses a camera on the air that changes ${change}, and keeps what it recorded`, async function () {
        fakeWriter(false)
        live()
        const made = await onAir('hevc', SPS.hevc1080)
        const writer = writerForTest(KEY)
        let finished = false
        writer?.once('exit', (_code, signal) => {
          finished = signal === 'SIGKILL'
        })
        kept = []
        showHeader(made, sps == null ? 'h264' : 'hevc', sps)
        expect(refusedFor()).deep.equals([reason])
        expect(kept, 'its header reaches nobody').length(0)
        expect(statusFor(KEY)?.ingress.publishing).equals(false)
        // Its writer read the end of its input, rather than being stopped.
        await until(() => writerForTest(KEY) == null)
        expect(finished).equals(true)
        expect(spawned()).length(1)
      })
    }

    it('hands node-media-server nothing more of a publish it has just refused', function () {
      live()
      const made = session('camera')
      const held = made.broadcast as { publisher?: unknown }
      held.publisher = made
      made.broadcast!.donePublish = () => {
        held.publisher = null
      }
      publishArrivedForTest(made)
      send(made, { flags: 5, dts: 0, metadataCodec: 7 })
      showHeader(made, 'h264', SPS.avc540)
      expect(refusals()).length(1)
      // The rest of the same read: a keyframe and a sound header.
      kept = []
      send(made, { flags: 3, dts: 0, codec_id: 7 })
      showSound(made)
      expect(kept).length(0)

      // Neither it nor what it said of itself is there for the next.
      const next = session('camera again')
      next.broadcast = made.broadcast
      held.publisher = next
      publishArrivedForTest(next)
      tickSamplerForTest()
      expect(refusals()).length(1)
      expect(heard()).deep.equals([])
    })

    /** Every read of the disk while `work` runs. */
    const diskReads = (work: () => void): number => {
      // The module object itself: the splitter reads its functions off it.
      const fs = require('fs') as Record<string, unknown>
      const names = [
        'existsSync',
        'openSync',
        'readFileSync',
        'readdirSync',
        'readSync',
        'statSync'
      ]
      const real = names.map(
        name => fs[name] as (...args: unknown[]) => unknown
      )
      let reads = 0
      try {
        names.forEach((name, at) => {
          fs[name] = (...args: unknown[]) => {
            reads += 1
            return real[at](...args)
          }
        })
        work()
      } finally {
        names.forEach((name, at) => {
          fs[name] = real[at]
        })
      }
      return reads
    }

    it('reads nothing off the disk for a flood of headers from a publish still undecided', function () {
      firstPublishOnDisk(DIR, START_MS)
      live(START_MS)
      const made = session('camera')
      publishArrivedForTest(made)
      // A header with nothing after its fourcc says nothing it can be taken on.
      const empty = Buffer.concat([
        Buffer.from([0x90]),
        Buffer.from('hvc1', 'latin1')
      ])
      expect(
        diskReads(() => {
          for (let at = 0; at < 5000; at += 1)
            send(made, {
              flags: 2,
              dts: at,
              codec_id: FOURCC_HEVC,
              data: empty
            })
        })
      ).equals(0)
      expect(heard(), 'still undecided').deep.equals([])
      expect(refusals()).length(0)
    })

    it('reads nothing off the disk for a flood of headers from a publish it has taken', async function () {
      fakeWriter(false)
      live()
      const made = await onAir('hevc', SPS.hevc1080)
      const size = Buffer.from(SPS.hevc1080, 'hex')
      const headers = [0, 1].map(at =>
        hevcHeaderBody('enhanced', [parameterSetNals(at)[0], size])
      )
      expect(
        diskReads(() => {
          // The same header again and again, then ones that differ each time.
          for (let at = 0; at < 6000; at += 1)
            send(made, {
              flags: 2,
              dts: at,
              codec_id: FOURCC_HEVC,
              data: headers[at < 3000 ? 0 : at % 2]
            })
        })
      ).equals(0)
      expect(refusals()).length(0)
      expect(heard()).deep.equals(['liv_hold'])
      expect(spawned(), 'the one writer').length(1)
    })

    it('starts a new part where a camera changes from 1080p to 720p and back, without reconnecting', async function () {
      fakeWriter(false)
      live()
      const made = await onAir('hevc', SPS.hevc1080)
      send(made, { flags: 4, dts: 33 })
      firstPart(SPS.hevc1080)
      kept = []
      const writer = writerForTest(KEY)
      showHeader(made, 'hevc', SPS.hevc720)
      expect(logs.join('\n')).contains(
        'the picture changed from 1920 × 1080 to 1280 × 720'
      )
      // Off the broadcast before the new header goes on.
      expect(made.broadcast?.subscribers?.size).equals(0)
      expect(kept).length(1)
      await until(() => writerForTest(KEY) == null)
      expect(writer?.signalCode).equals('SIGKILL')
      expect(spawned(), 'until the next keyframe').length(1)
      send(made, { flags: 3, dts: 66 })
      await until(() => spawned().length === 2)
      expect(initOf(spawned()[1])).equals('init000001.mp4')
      expect(heard(), 'the one publish').deep.equals(['liv_hold'])
      expect(refusals()).length(0)

      // The same header again is no change, and another size is.
      await writerStarted()
      attachReader(made)
      showHeader(made, 'hevc', SPS.hevc720)
      expect(made.broadcast?.subscribers?.size).equals(1)
      showHeader(made, 'hevc', SPS.hevc1080)
      await until(() => writerForTest(KEY) == null)
      send(made, { flags: 3, dts: 99 })
      await until(() => spawned().length === 3)
      expect(statusFor(KEY)?.ingress.publishing).equals(true)
    })

    /** A sequence header holding `nals`, Enhanced RTMP. */
    const showSets = (
      made: TestSession,
      family: 'hevc' | 'h264',
      nals: Buffer[]
    ): void => {
      send(made, {
        flags: 2,
        dts: 0,
        codec_id: family === 'hevc' ? FOURCC_HEVC : FOURCC_AVC,
        data:
          family === 'hevc'
            ? hevcHeaderBody('enhanced', nals)
            : avcHeaderBody('enhanced', nals)
      })
    }
    const cuts = (): string[] =>
      logs.filter(line => line.includes('the HLS writer is cut there'))
    const SETS = {
      hevc: [
        parameterSetNals(1)[0],
        Buffer.from(SPS.hevc1080, 'hex'),
        parameterSetNals(1)[2]
      ],
      h264: [Buffer.from(SPS.avc1080, 'hex'), AVC_PPS]
    }
    const otherPps = (family: 'hevc' | 'h264', at = 9): Buffer[] => [
      ...SETS[family].slice(0, -1),
      family === 'hevc'
        ? parameterSetNals(at)[2]
        : Buffer.concat([AVC_PPS, Buffer.from([at])])
    ]
    const onAirWith = async (family: 'hevc' | 'h264'): Promise<TestSession> => {
      const made = session('camera')
      publishArrivedForTest(made)
      showSets(made, family, SETS[family])
      showSound(made)
      send(made, { flags: 3, dts: 0 })
      await writerStarted()
      attachReader(made)
      return made
    }

    for (const family of ['hevc', 'h264'] as const) {
      it(`starts a new part where a camera changes its ${family} parameter sets at one size, without reconnecting`, async function () {
        fakeWriter(false)
        live()
        const made = await onAirWith(family)
        const sound = Buffer.from([0x11, 0x90])
        firstPart(
          '',
          family === 'hevc'
            ? configuredInit(SETS.hevc, sound)
            : configuredAvcInit(SETS.h264, sound)
        )
        showSets(made, family, otherPps(family))
        expect(cuts()).length(1)
        expect(cuts()[0]).contains(
          'the encoding of the picture changed, still 1920 × 1080'
        )
        expect(made.broadcast?.subscribers?.size).equals(0)
        await until(() => writerForTest(KEY) == null)
        send(made, { flags: 3, dts: 66 })
        await until(() => spawned().length === 2)
        expect(initOf(spawned()[1])).equals('init000001.mp4')
        expect(heard(), 'the one publish').length(1)
        expect(refusals()).length(0)
      })
    }

    it('cuts nothing at a header with the same parameter sets, or with none to read', async function () {
      fakeWriter(false)
      live()
      const made = await onAirWith('hevc')
      const [vps, sps, pps] = SETS.hevc
      const sei = Buffer.from([39 << 1, 1, 4, 9])
      for (const nals of [
        [vps, sps, pps],
        [pps, vps, sps],
        [vps, sps, pps, sei],
        []
      ])
        showSets(made, 'hevc', nals)
      expect(cuts()).length(0)
      expect(made.broadcast?.subscribers?.size).equals(1)
      // The unreadable one between them hides no change.
      showSets(made, 'hevc', otherPps('hevc'))
      expect(cuts()).length(1)
      expect(refusals()).length(0)
    })

    it('makes one part for however many changed headers come between two keyframes', async function () {
      fakeWriter(false)
      live()
      const made = await onAirWith('hevc')
      for (let part = 1; part <= 2; part += 1) {
        for (let at = 0; at < 500; at += 1) {
          showSets(made, 'hevc', otherPps('hevc', at % 200))
          send(made, { flags: 4, dts: part * 1000 })
        }
        expect(cuts()).length(part)
        await until(() => writerForTest(KEY) == null)
        await sleep(50)
        expect(spawned(), 'none before a keyframe').length(part)
        send(made, { flags: 3, dts: part * 1000 })
        await until(() => spawned().length === part + 1)
        await writerStarted()
        attachReader(made)
      }
      expect(statusFor(KEY)?.ingress.publishing).equals(true)
    })

    describe('pictures with no sequence header', function () {
      const REASON =
        'TeamStation cannot read this stream. Restart the camera or the encoder and try again.'
      const now = Date.now
      let clock = 0
      beforeEach(function () {
        clock = now()
        Date.now = () => clock
      })
      afterEach(function () {
        Date.now = now
      })
      const picture = (made: TestSession, afterMs: number): void => {
        clock += afterMs
        send(made, { flags: 4, dts: 0, codec_id: FOURCC_HEVC })
      }

      it('are refused with a reason once they have gone on for some seconds', function () {
        live()
        const made = session('camera')
        publishArrivedForTest(made)
        picture(made, 60_000)
        picture(made, HEADER_WAIT_MS - 1)
        tickSamplerForTest()
        expect(refusedFor()).deep.equals([])
        picture(made, 1)
        expect(refusedFor()).deep.equals([REASON])
        expect(statusFor(KEY)?.ingress.publishing).equals(false)
        expect(heard()).length(0)
        expect(spawned()).length(0)
        expect(readdirSync(DIR)).deep.equals([])
        expect(
          events.flatMap(event =>
            event.type === 'rejected' ? [event.reason] : []
          )
        ).deep.equals([REASON])
      })

      it('are taken where the header comes inside that time, and whatever comes after', function () {
        live()
        const made = session('camera')
        publishArrivedForTest(made)
        picture(made, 0)
        picture(made, HEADER_WAIT_MS - 1)
        showHeader(made, 'hevc')
        for (let at = 0; at < 3; at += 1) picture(made, HEADER_WAIT_MS)
        expect(refusals()).length(0)
        expect(heard()).deep.equals(['liv_hold'])
      })

      it('are not refused for time that passes with none arriving', function () {
        live()
        const made = session('camera')
        publishArrivedForTest(made)
        picture(made, 0)
        clock += HEADER_WAIT_MS * 2
        tickSamplerForTest()
        expect(refusals()).length(0)
      })
    })

    it('ends a writer that had yet to read a packet when the size changed', async function () {
      fakeWriter(false)
      live()
      const made = session('camera')
      publishArrivedForTest(made)
      showHeader(made, 'h264', SPS.avc1080)
      showSound(made)
      send(made, { flags: 3, dts: 0 })
      await writerStarted()
      const writer = writerForTest(KEY)
      showHeader(made, 'h264', SPS.avc720)
      await until(() => writerForTest(KEY) == null)
      expect(writer?.signalCode).equals('SIGTERM')
      send(made, { flags: 3, dts: 33 })
      await until(() => spawned().length === 2)
      // It left nothing, so this one begins the recording.
      expect(initOf(spawned()[1])).equals('init.mp4')
    })

    it('starts a writer over whose publish changed size as it was being started', async function () {
      for (const changes of [false, true]) {
        anew()
        firstPublishOnDisk(DIR, START_MS)
        firstPart(SPS.hevc1080)
        fakeWriter(false)
        live(START_MS)
        const made = session('camera')
        publishArrivedForTest(made)
        // Its writer now waits for what comes, and starts on the keyframe.
        await sleep(20)
        showHeader(made, 'hevc', SPS.hevc1080)
        showSound(made)
        send(made, { flags: 3, dts: 0 })
        // It is still reading the recording: no process yet.
        expect(writerForTest(KEY)).equals(undefined)
        if (changes) showHeader(made, 'hevc', SPS.hevc720)
        await until(() => spawned().length === 1)
        await sleep(200)
        expect(spawned()).length(1)
        // Its own init segment, once the recording's is not for it.
        expect(initOf(spawned()[0])).equals(
          changes ? 'init000003.mp4' : WRITER_INIT_NAME
        )
      }
    })
  })

  /**
   * node-media-server hands every session on a path the one broadcast, tells a
   * second encoder `Publish.Start` before it looks for a publisher, and goes on
   * reading what it sends. These go through its own broadcast, in its order.
   */
  describe('another session on the path of a camera on the air', function () {
    interface Shared {
      publisher: unknown
      postPublish: (made: unknown) => string | null
      donePublish: (made: unknown) => void
      rtmpVideoHeader: Buffer | null
      rtmpAudioHeader: Buffer | null
      rtmpMetaData: Buffer | null
      rtmpGopCache: Set<unknown> | null
    }
    const BroadcastServer =
      require('node-media-server/src/server/broadcast_server.js') as new () => Shared
    const { eventEmitter } =
      require('node-media-server/src/core/context.js') as {
        eventEmitter: {
          on: (event: string, listener: (made: never) => void) => void
          off: (event: string, listener: (made: never) => void) => void
        }
      }
    const { encodeAmf0Data } =
      require('node-media-server/src/protocol/amf.js') as {
        encodeAmf0Data: (message: Record<string, unknown>) => Buffer
      }
    let shared: Shared

    beforeEach(function () {
      fakeWriter(false)
      shared = new BroadcastServer()
      eventEmitter.on('postPublish', publishArrivedForTest)
      eventEmitter.on('donePublish', publishGoneForTest)
    })
    afterEach(function () {
      eventEmitter.off('postPublish', publishArrivedForTest)
      eventEmitter.off('donePublish', publishGoneForTest)
    })

    /** A client that has asked to publish on `on`, and what it was told. */
    const push = (
      id: string,
      on = shared
    ): { made: TestSession; told: string | null } => {
      const made = Object.assign(session(id), { broadcast: on })
      return { made, told: on.postPublish(made) }
    }
    /** Hands a packet over as node-media-server parsed it. */
    const pass = (
      made: TestSession,
      type: 8 | 9 | 18,
      packet: Packet & { data: Buffer }
    ): void => {
      const whole: Packet & Record<'pts' | 'size' | 'codec_type', number> = {
        ...packet,
        pts: 0,
        size: packet.data.length,
        codec_type: type
      }
      send(made, whole)
    }
    const FAMILY = {
      hevc: { codec: FOURCC_HEVC, good: SPS.hevc1080, other: SPS.hevc720 },
      h264: { codec: FOURCC_AVC, good: SPS.avc1080, other: SPS.avc720 }
    }
    const metadata = (made: TestSession, videocodecid: number): void => {
      pass(made, 18, {
        flags: 5,
        dts: 0,
        data: encodeAmf0Data({
          cmd: '@setDataFrame',
          method: 'onMetaData',
          dataObj: { videocodecid, audiocodecid: 0, width: 960, height: 540 }
        })
      })
    }
    const header = (
      made: TestSession,
      family: 'hevc' | 'h264',
      sps: string
    ): void => {
      const unit = Buffer.from(sps, 'hex')
      pass(made, 9, {
        flags: 2,
        dts: 0,
        codec_id: FAMILY[family].codec,
        data:
          family === 'hevc'
            ? hevcHeaderBody('enhanced', [parameterSetNals(1)[0], unit])
            : avcHeaderBody('enhanced', [unit, AVC_PPS])
      })
    }
    const picture = (
      made: TestSession,
      family: 'hevc' | 'h264',
      flags: 3 | 4,
      dts: number
    ): void => {
      pass(made, 9, {
        flags,
        dts,
        codec_id: FAMILY[family].codec,
        data: Buffer.concat([
          Buffer.from([flags === 3 ? 0x93 : 0xa3]),
          Buffer.from(family === 'hevc' ? 'hvc1' : 'avc1', 'latin1'),
          Buffer.from([0, 0, 0, 1, 0x26])
        ])
      })
    }
    const sound = (made: TestSession, config: number[]): void => {
      pass(made, 8, {
        flags: 0,
        dts: 0,
        codec_id: 10,
        data: soundHeaderBody(Buffer.from(config))
      })
    }
    /** An encoder's opening: metadata, headers and a keyframe. */
    const open = (made: TestSession, family: 'hevc' | 'h264'): void => {
      metadata(made, FAMILY[family].codec)
      header(made, family, FAMILY[family].good)
      sound(made, [0x11, 0x90])
      picture(made, family, 3, 0)
    }
    /** Everything an intruder could send to be taken for the camera. */
    const intrude = (made: TestSession, camera: 'hevc' | 'h264'): void => {
      const other = camera === 'hevc' ? 'h264' : 'hevc'
      metadata(made, FAMILY[other].codec)
      metadata(made, FOURCC_VP9)
      header(made, other, FAMILY[other].good)
      header(made, 'h264', SPS.avc540)
      header(made, 'hevc', SPS.hevc1440)
      header(made, camera, FAMILY[camera].other)
      sound(made, [0x12, 0x10])
      picture(made, other, 3, 9_000_000)
      picture(made, camera, 3, 9_000_033)
      picture(made, camera, 4, 9_000_066)
    }
    /** What the server would send a reader that joins now. */
    const cached = (): unknown[] => [
      shared.rtmpMetaData,
      shared.rtmpVideoHeader,
      shared.rtmpAudioHeader,
      shared.rtmpGopCache,
      shared.rtmpGopCache?.size
    ]
    const said = (): string[] =>
      events.flatMap(event =>
        event.type === 'rejected' || event.type === 'publishEnded'
          ? [event.reason]
          : []
      )

    for (const camera of ['hevc', 'h264'] as const) {
      it(`changes nothing for the ${camera} camera, whatever it sends`, async function () {
        live()
        const { made: first } = push('camera')
        open(first, camera)
        await writerStarted()
        attach(first)
        picture(first, camera, 4, 33)
        const writer = writerForTest(KEY)
        const kept = cached()
        const { videoCodec, audioCodec } = first

        const { made: second, told } = push('intruder')
        expect(told).contains('already has a publisher')
        intrude(second, camera)
        tickSamplerForTest()

        expect(said(), 'nothing on its row').deep.equals([])
        expect(logs.join('\n')).not.contains('the HLS writer is cut there')
        expect(statusFor(KEY)?.ingress.publishing).equals(true)
        expect(writerForTest(KEY), 'its writer').equals(writer)
        expect(first.broadcast?.subscribers?.size, 'still read').equals(1)
        expect(spawned()).length(1)
        cached().forEach((one, at) => {
          expect(one, `cached ${String(at)}`).equals(kept[at])
        })
        expect(first.videoCodec).equals(videoCodec)
        expect(first.audioCodec).equals(audioCodec)

        // The camera is heard as before: its own new size makes its new part.
        header(first, camera, FAMILY[camera].other)
        expect(logs.join('\n')).contains('1920 × 1080 to 1280 × 720')
        expect(said()).deep.equals([])
      })
    }

    /** The writer's own reader, which ends it as it is closed. */
    const attach = (made: TestSession): void => {
      const writer = writerForTest(KEY)
      made.broadcast?.subscribers?.set('hls', {
        streamQuery: { writer: 'hls' },
        close: () => writer?.kill('SIGKILL')
      })
    }

    /** Look-ups that answer when the test says, in the order they were asked. */
    const heldLookups = (): Array<() => void> => {
      const answers: Array<() => void> = []
      configureIngest({
        ffmpegPath: FAKE,
        bindHost: '127.0.0.1',
        port: 19_371,
        app: 'live',
        segmentSeconds: 4,
        log: message => logs.push(message),
        onEvent: event => events.push(event),
        resolve: async () => {
          await new Promise<void>(resolve => {
            answers.push(resolve)
          })
          return { liveStreamId: 'liv_hold', hlsDir: DIR, destinations: [] }
        }
      })
      return answers
    }

    for (const camera of ['hevc', 'h264'] as const) {
      it(`changes nothing for the ${camera} camera whose key is still being looked up`, async function () {
        const answers = heldLookups()
        const { made: first } = push('camera')
        const { made: second, told } = push('intruder')
        expect(told).contains('already has a publisher')
        intrude(second, camera)
        open(first, camera)
        intrude(second, camera)
        expect(answers, 'only the camera is looked up').length(1)
        answers[0]()
        await until(() => spawned().length === 1)

        expect(said()).deep.equals([])
        expect(heardTags()).deep.equals([camera === 'hevc' ? 'hvc1' : 'avc1'])
        expect(cached()[4]).equals(1)
        // It is the camera that holds the key: its leaving ends the stream.
        shared.donePublish(first)
        expect(said()).deep.equals(['The stream ended'])
      })
    }

    it('takes the camera that came back while the one that left was still being looked up', async function () {
      const answers = heldLookups()
      const { made: gone } = push('camera')
      shared.donePublish(gone)
      const { made: back, told } = push('camera again')
      expect(told).equals(null)
      open(back, 'hevc')
      for (const answer of answers) answer()
      await until(() => spawned().length === 1)
      expect(logs.join('\n')).contains('left while its key was looked up')
      expect(heard()).deep.equals(['liv_hold'])
      shared.donePublish(back)
      expect(said()).deep.equals(['The stream ended'])
    })

    it('leaves the camera’s writer alone from another spelling of its address, one it once used itself', async function () {
      live()
      const elsewhere = new BroadcastServer()
      const { made: before } = push('camera', elsewhere)
      open(before, 'hevc')
      await writerStarted()
      const old = writerForTest(KEY)
      elsewhere.donePublish(before)
      old?.kill('SIGKILL')
      await until(() => writerForTest(KEY) == null)

      const { made: first } = push('camera again')
      open(first, 'hevc')
      await writerStarted()
      attach(first)
      const writer = writerForTest(KEY)
      events = []
      // The server lets this one publish: that spelling has nobody on it.
      const { made: second, told } = push('intruder', elsewhere)
      expect(told).equals(null)
      open(second, 'hevc')
      intrude(second, 'hevc')
      tickSamplerForTest()
      expect(logs.join('\n')).not.contains('the HLS writer is cut there')
      expect(first.broadcast?.subscribers?.size).equals(1)
      expect(said()).deep.equals([])
      expect(logs.join('\n')).contains('second publisher ignored')
      await sleep(100)
      expect(writerForTest(KEY)).equals(writer)
    })
  })
})
