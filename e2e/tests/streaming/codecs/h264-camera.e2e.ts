import { expect } from 'chai'

import { isStreamRefusal } from '../../../../src/common/api'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { decodeComplaints } from '../../../core/video'
import { pause } from '../../../rigs/media/liveCamera'
import {
  chromeAs,
  chromePlays,
  type CodecWorld,
  filmChrome,
  H264_1080,
  listedSeconds,
  lumaAt,
  openCodecWorld,
  safariAsViewer,
  safariPlays
} from '../../../rigs/streaming/codecCamera'

/**
 * H.264 from an RTMP camera: recorded tagged `avc1`, played live and
 * finished, sent as FFmpeg writes it (FLV codec id 7) and as Enhanced RTMP
 * (`avc1`).
 * A camera cut off for 20 s comes back onto the same recording, which decodes
 * cleanly across the cut and plays; where the server packs the recording
 * itself, the hole is filled with black pictures as an HEVC recording's is. A
 * stack that publishes recordings to its Space as they are recorded (the
 * origin) keeps the cut as a discontinuity instead, for either codec, and the
 * run says it was degraded.
 */

const LABEL = 'Home'

/** The finished recording is H.264, left the server and decodes cleanly; answers its URL. */
async function finishedDecodes(cw: CodecWorld): Promise<string> {
  const row = await cw.cameras.finish(LABEL)
  expect(row.codecs, 'the finished recording is H.264').equals('avc1')
  expect(row.storage, 'the finished recording left the server').not.equals(
    'local'
  )
  const { url, codecs } = await cw.cameras.playback(LABEL)
  expect(codecs, 'the playback answer names avc1').equals('avc1')
  expect(url, 'the playback answer has a URL').not.equals(null)
  expect(
    await decodeComplaints(url!),
    'FFmpeg decodes the finished recording cleanly'
  ).equals('')
  return url!
}

async function playsLive(ctx: HarnessContext, cw: CodecWorld): Promise<void> {
  if (ctx.surface === 'web-chromium') {
    const web = await chromeAs(cw, 'viewer')
    const { plays, seen } = await chromePlays(web, cw, LABEL)
    expect(plays, `Chrome plays the camera live: ${seen}`).equals(true)
    await web.m.takeScreenshot({ path: ctx.artifact('h264-live.png') })
    await filmChrome(web, ctx.artifact('h264-live.mp4'), 30_000)
    await web.close()
    return
  }
  const phone = await safariAsViewer(cw, 'safari')
  const { plays, seen } = await safariPlays(phone, cw, LABEL)
  expect(plays, `iPhone Safari plays the camera live: ${seen}`).equals(true)
}

async function publishAndPlay(ctx: HarnessContext): Promise<void> {
  const cw = await openCodecWorld(ctx, [LABEL])
  const { cameras } = cw
  const classic = await cameras.send(LABEL, { ...H264_1080, seconds: 420 })
  try {
    await cameras.goesLive(LABEL)
    expect(
      await cameras.liveCodecs(LABEL),
      'the live row is tagged avc1'
    ).equals('avc1')
    const init = await cameras.servedInit(LABEL)
    expect(init?.codec, 'the init segment is H.264').matches(/^avc1\./)
    expect(init).deep.include({ width: 1920, height: 1080 })
    await playsLive(ctx, cw)
  } finally {
    await cameras.stop(classic)
  }
  await cameras.goesIdle(LABEL)

  const enhanced = await cameras.send(LABEL, {
    ...H264_1080,
    seconds: 30,
    flv: 'enhanced'
  })
  await cameras.goesLive(LABEL)
  const end = await cameras.ended(enhanced, 90_000)
  expect(
    end.events.filter(one => one.event === 'closed'),
    'the server kept the Enhanced publish'
  ).deep.equals([])
  expect(end.exit, 'the Enhanced publish ran to its end').equals(0)
  const { lastError } = await cameras.cameraRow(LABEL)
  expect(
    isStreamRefusal(lastError),
    `no refusal on the camera: ${String(lastError)}`
  ).equals(false)
  await cameras.goesIdle(LABEL)
  await finishedDecodes(cw)
}

async function holeFilled(ctx: HarnessContext): Promise<void> {
  const cw = await openCodecWorld(ctx, [LABEL])
  const { cameras } = cw
  const began = Date.now()
  const first = await cameras.send(LABEL, { ...H264_1080, seconds: 90 })
  await cameras.goesLive(LABEL)
  await pause(began + 30_000 - Date.now())
  await cameras.stop(first, { drop: true })
  await pause(20_000)
  const second = await cameras.send(LABEL, { ...H264_1080, seconds: 30 })
  await cameras.goesLive(LABEL)
  await cameras.ended(second, 90_000)
  await cameras.goesIdle(LABEL)
  const url = await finishedDecodes(cw)
  const luma = async (atSec: number): Promise<number> => {
    const { min, max } = await lumaAt(url, atSec, ctx.artifact(`at-${atSec}`))
    cameras.log(`picture at ${atSec} s: luma ${min}..${max}`)
    return max
  }
  const listed = await listedSeconds(url)
  cameras.log(`the finished playlist lists ${listed.toFixed(2)} s`)
  expect(listed, 'the playlist holds both parts').greaterThan(55)
  if (listed > 70) {
    // Packed on the server: the hole is in the file, filled.
    expect(await luma(15), 'the camera picture is there').greaterThan(60)
    expect(await luma(40), 'the hole is filled with black').lessThan(25)
    expect(await luma(65), 'the camera picture is there').greaterThan(60)
  } else {
    // Published to the Space as it was recorded: the cut is a discontinuity
    // between the parts, with nothing to fill.
    expect(await luma(15), 'the camera picture is there').greaterThan(60)
    expect(await luma(45), 'the camera picture is there').greaterThan(60)
    ctx.degrade(
      'the stack published this recording to its Space live (the origin), which keeps the cut as a discontinuity and fills no hole, whatever the codec: the black filler was not reached here'
    )
  }
  if (ctx.surface === 'web-chromium') {
    const web = await chromeAs(cw, 'viewer')
    const { plays, seen } = await chromePlays(web, cw, LABEL)
    expect(plays, `Chrome plays the finished recording: ${seen}`).equals(true)
    await web.close()
    return
  }
  const phone = await safariAsViewer(cw, 'safari')
  const { plays, seen } = await safariPlays(phone, cw, LABEL)
  expect(plays, `iPhone Safari plays the finished recording: ${seen}`).equals(
    true
  )
}

export default defineHarness({
  id: 'streaming/codecs/h264-camera',
  title:
    'An RTMP camera streaming H.264 is recorded as avc1, plays live and finished, and a recording cut part way plays across the cut',
  kind: 'e2e',
  covers: [
    'e2e/faults/testPatternLive.ts',
    'e2e/rigs/streaming/**',
    'src/server/live/**',
    'src/server/media/playbackAnswer.ts',
    'src/app/player/**',
    'src/app/screens/GameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['streaming'],
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['h264'] }
    },
    'web-safari-ios': {
      devices: [{ role: 'safari', needs: ['ios-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'publish-and-play': publishAndPlay, 'hole-filled': holeFilled }
})
