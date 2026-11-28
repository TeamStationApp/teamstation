import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { isStreamRefusal } from '../../../../src/common/api'
import { ROOT } from '../../../core/manifest'
import { defineE2e, type E2eContext } from '../../../core/spec'
import {
  cameraRow,
  chromeAs,
  type CodecWorld,
  decodeErrors,
  initProbe,
  listedSeconds,
  type LocalPublish,
  lumaAt,
  openCodecWorld,
  playbackOf,
  recordChrome,
  singleAnglePlays,
  sleep,
  toldProbe,
  until,
  videoRow
} from '../../../rigs/streaming/codecCamera'
import { deviceKit } from '../../../rigs/streaming/streamingSession'
import { MobileSafariSurface } from '../../../rigs/streaming/surfaces/mobileSafari'

/**
 * H.264 from an RTMP camera: recorded tagged `avc1`, played live and
 * finished. A camera cut for 20 s comes back onto the same recording, which
 * decodes cleanly across the cut and plays; where the server packs the
 * recording itself, the hole is filled with black pictures as an HEVC
 * recording's is. A stack that publishes recordings to its Space as they are
 * recorded (the origin) keeps the cut as a discontinuity instead, for either
 * codec, and the run says it was degraded. The camera publishes from this
 * Mac with FFmpeg straight to the stack's ingest
 * (`e2e/rigs/streaming/codecCamera.ts`); `publish.log` in the run directory
 * has every command and what the stack said.
 *
 *   npm run -s e2e -- run 'streaming/codecs/h264-camera#publish-and-play' --surface web-chromium --stack <id>
 *   npm run -s e2e -- run 'streaming/codecs/h264-camera#publish-and-play' --surface web-safari-ios --stack <id> --device safari=<iPhone>
 *   npm run -s e2e -- run 'streaming/codecs/h264-camera#hole-filled' --surface web-chromium --stack <id>
 */

const LABEL = 'SynthH'
/** A second H.264 camera, for the angle pills Safari picks from. */
const SECOND = 'SynthI'
const FULL_HD: Pick<LocalPublish, 'codec' | 'width' | 'height'> = {
  codec: 'h264',
  width: 1920,
  height: 1080
}

async function goesLive(cw: CodecWorld, label: string): Promise<void> {
  const { streamId } = cw.camera(label)
  const live = await until(
    async () => await cameraRow(cw.handle, streamId),
    row => row.state === 'publishing',
    30_000
  )
  cw.log(
    `camera ${label}: ${JSON.stringify(live.value)} after ${live.afterMs} ms`
  )
  expect(live.ok, `${label} goes live: ${JSON.stringify(live.value)}`).equals(
    true
  )
}

async function goesIdle(cw: CodecWorld, label: string): Promise<void> {
  const { streamId } = cw.camera(label)
  const idle = await until(
    async () => await cameraRow(cw.handle, streamId),
    row => row.state !== 'publishing',
    30_000
  )
  cw.log(
    `camera ${label}: ${JSON.stringify(idle.value)} after ${idle.afterMs} ms`
  )
}

async function playsInSafari(
  ctx: E2eContext,
  cw: CodecWorld,
  label: string
): Promise<void> {
  const kit = deviceKit(ctx, cw.world.settings)
  const device = await kit.attachSafari('safari')
  await device.openLink({
    link: `${cw.handle.origin}/signin/${await cw.world.link('viewer')()}`
  })
  const safari = new MobileSafariSurface({
    name: 'safari',
    device,
    gameUrl: cw.world.links.web,
    angle: label,
    saveShot: kit.saveShot
  })
  await safari.join()
  await sleep(10_000)
  const probe = await toldProbe(safari, label)
  cw.log(`safari ${label}: ${JSON.stringify(probe)}`)
  expect(
    probe.tiles?.find(tile => tile.angle === label)?.advancing,
    `iPhone Safari's page player plays ${label}: ${JSON.stringify(probe)}`
  ).equals(true)
}

async function finishedPlays(cw: CodecWorld, label: string): Promise<string> {
  const row = await cw.finish(label)
  expect(row.codecs, `the finished ${label} is H.264`).equals('avc1')
  expect(row.storage, 'the finished recording left the server').not.equals(
    'local'
  )
  const playback = await playbackOf(
    cw.handle,
    cw.world.ownerToken,
    cw.camera(label).videoId
  )
  cw.log(
    `playback: codecs=${String(playback.codecs)} unavailable=${String(playback.unavailable)}`
  )
  expect(playback.codecs, 'the playback answer names avc1').equals('avc1')
  expect(playback.url, 'the playback answer has a URL').not.equals(null)
  cw.log(`$ ${cw.ffmpeg} -v error -i <finished playlist> -f null -`)
  const errors = await decodeErrors(cw.ffmpeg, playback.url!)
  cw.log(`decode errors: ${errors === '' ? '(none)' : errors}`)
  expect(errors, 'FFmpeg decodes the finished recording cleanly').equals('')
  return playback.url!
}

export default defineE2e({
  id: 'streaming/codecs/h264-camera',
  title:
    'An RTMP camera streaming H.264 is recorded as avc1, plays live and finished, and a recording cut part way plays across the cut',
  kind: 'e2e',
  covers: [
    'e2e/rigs/streaming/codecCamera.ts',
    'e2e/rigs/streaming/rtmpPublish.ts',
    'src/server/live/**',
    'src/server/media/playbackAnswer.ts',
    'src/app/player/**',
    'src/app/screens/GameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [] },
    'web-safari-ios': {
      devices: [{ role: 'safari', needs: ['ios-phone'], hardware: 'required' }]
    }
  },
  services: ['web', 'api'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'publish-and-play': async ctx => {
      // iPhone Safari watches one angle in the page player, picked from the
      // angle pills, which a game shows only with two videos or more.
      const safari = ctx.surface === 'web-safari-ios'
      const cw = await openCodecWorld(
        ctx,
        ROOT,
        safari ? [LABEL, SECOND] : [LABEL]
      )
      try {
        const camera = cw.camera(LABEL)
        cw.log('# classic FLV (codec id 7), 1920x1080')
        const classic = camera.local.publish({ ...FULL_HD, seconds: 240 })
        await goesLive(cw, LABEL)
        const tagged = await until(
          async () => await videoRow(cw.handle, camera.videoId),
          row => row.codecs != null,
          15_000
        )
        cw.log(`video while live: ${JSON.stringify(tagged.value)}`)
        expect(tagged.value.codecs, 'the live row is tagged avc1').equals(
          'avc1'
        )
        const init = await until(
          async () =>
            await initProbe(
              cw.handle,
              camera.videoId,
              cw.ffmpeg,
              ctx.artifact('init.mp4')
            ),
          probe => probe !== 'none',
          20_000,
          2000
        )
        cw.log(`init segment: ${init.value}`)
        expect(init.value).matches(/^h264,avc1,1920,1080/)
        if (ctx.surface === 'web-chromium') {
          const web = await chromeAs(ctx, cw, 'viewer')
          try {
            const seen = await singleAnglePlays(web, cw, LABEL)
            cw.log(`chrome ${LABEL}: ${seen.seen}`)
            expect(
              seen.plays,
              `Chrome plays ${LABEL} live: ${seen.seen}`
            ).equals(true)
            writeFileSync(
              ctx.artifact('h264-live.png'),
              await web.m.screenshot()
            )
            cw.log(
              `movie: ${await recordChrome(web, 'h264-live', 30_000, ctx.artifact('h264-live.mp4'))}`
            )
          } finally {
            await web.close()
          }
        } else {
          const second = cw
            .camera(SECOND)
            .local.publish({ ...FULL_HD, seconds: 180 })
          try {
            await goesLive(cw, SECOND)
            await playsInSafari(ctx, cw, LABEL)
          } finally {
            second.stop()
            await second.ended
          }
        }
        classic.stop()
        await classic.ended
        await goesIdle(cw, LABEL)
        cw.log("# again, as Enhanced RTMP (fourCC avc1, the rig's rewrite)")
        const enhanced = camera.local.publish({
          ...FULL_HD,
          seconds: 30,
          flv: 'enhanced'
        })
        await goesLive(cw, LABEL)
        const end = await enhanced.ended
        expect(end.closed, 'the server kept the Enhanced publish').equals(
          undefined
        )
        const after = await cameraRow(cw.handle, camera.streamId)
        expect(
          isStreamRefusal(after.lastError),
          `no refusal on the camera: ${String(after.lastError)}`
        ).equals(false)
        await goesIdle(cw, LABEL)
        await finishedPlays(cw, LABEL)
      } finally {
        await cw.close()
      }
    },
    'hole-filled': async ctx => {
      const cw = await openCodecWorld(ctx, ROOT, [LABEL])
      try {
        cw.log('# 30 s of H.264, then the camera drops off (SIGKILL)')
        const first = cw
          .camera(LABEL)
          .local.publish({ ...FULL_HD, seconds: 60, killAfterMs: 30_000 })
        await goesLive(cw, LABEL)
        await first.ended
        cw.log('$ sleep 20')
        await sleep(20_000)
        cw.log('# the camera comes back: H.264 again, 30 s')
        const second = cw
          .camera(LABEL)
          .local.publish({ ...FULL_HD, seconds: 30 })
        await goesLive(cw, LABEL)
        await second.ended
        await goesIdle(cw, LABEL)
        const url = await finishedPlays(cw, LABEL)
        const listed = await listedSeconds(url)
        cw.log(`finished playlist lists ${listed.toFixed(2)} s`)
        expect(listed, 'the playlist holds both parts').greaterThan(55)
        if (listed > 70) {
          // Packed on the server (putAway): the hole is in the file, filled.
          for (const at of [15, 40, 65]) {
            const luma = await lumaAt(cw.ffmpeg, url, at)
            cw.log(`picture at ${at} s: luma ${luma.min}..${luma.max}`)
            if (at === 40) {
              expect(luma.max, 'the hole is filled with black').lessThan(25)
            } else {
              expect(luma.max, 'the camera picture is there').greaterThan(60)
            }
          }
        } else {
          // Published to the Space as it was recorded (the origin): the cut is
          // a discontinuity between the parts, with nothing to fill.
          for (const at of [15, 45]) {
            const luma = await lumaAt(cw.ffmpeg, url, at)
            cw.log(`picture at ${at} s: luma ${luma.min}..${luma.max}`)
            expect(luma.max, 'the camera picture is there').greaterThan(60)
          }
          ctx.degrade(
            'the stack published this recording to its Space live (the origin), which keeps the cut as a discontinuity and fills no hole, whatever the codec: the black filler was not reached here'
          )
        }
        if (ctx.surface === 'web-chromium') {
          const web = await chromeAs(ctx, cw, 'viewer')
          try {
            const seen = await singleAnglePlays(web, cw, LABEL)
            cw.log(`chrome finished ${LABEL}: ${seen.seen}`)
            expect(seen.plays, `Chrome plays the finished ${LABEL}`).equals(
              true
            )
          } finally {
            await web.close()
          }
        }
      } finally {
        await cw.close()
      }
    }
  }
})
