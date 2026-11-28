import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { ROOT } from '../../../core/manifest'
import { defineE2e } from '../../../core/spec'
import {
  cameraRow,
  chromeAs,
  decodeErrors,
  openCodecWorld,
  playbackOf,
  rowWithScript,
  sleep,
  until,
  workFiles
} from '../../../rigs/streaming/codecCamera'

/**
 * A camera whose recording began in H.264 publishes HEVC: the ingest refuses
 * it with the message that says why, the owner's camera row shows that
 * message, and the recording is left as it was and still plays.
 *
 *   npm run -s e2e -- run 'streaming/codecs/switch#refused' --surface web-chromium --stack <id>
 */

const LABEL = 'SynthH'
const SWITCH =
  'What happened? This stream has already been started with H.264 and therefore must be streamed with the same codec. End the stream and start a new stream to switch codecs.'

export default defineE2e({
  id: 'streaming/codecs/switch',
  title:
    'A camera that began in H.264 and then publishes HEVC is refused with the switch message on its row, its recording untouched',
  kind: 'e2e',
  covers: [
    'e2e/rigs/streaming/codecCamera.ts',
    'src/server/live/**',
    'src/common/api.ts',
    'src/app/stream/**'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: true,
  surfaces: { 'web-chromium': { devices: [] } },
  services: ['web', 'api'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    refused: async ctx => {
      const cw = await openCodecWorld(ctx, ROOT, [LABEL])
      try {
        const camera = cw.camera(LABEL)
        cw.log('# H.264, 1920x1080, 25 s')
        const h264 = camera.local.publish({
          codec: 'h264',
          width: 1920,
          height: 1080,
          seconds: 25
        })
        const live = await until(
          async () => await cameraRow(cw.handle, camera.streamId),
          row => row.state === 'publishing',
          30_000
        )
        expect(
          live.ok,
          `the H.264 publish goes live: ${JSON.stringify(live.value)}`
        ).equals(true)
        await h264.ended
        await until(
          async () => await cameraRow(cw.handle, camera.streamId),
          row => row.state !== 'publishing',
          30_000
        )
        // Let the writer close its last segment and playlist.
        await sleep(10_000)
        const before = await workFiles(cw.handle, camera.videoId)
        cw.log(`work files before: ${before.join(' ')}`)
        expect(before.some(file => /init.*\.mp4:/.test(file))).equals(true)

        cw.log('# the same camera now publishes HEVC, 1920x1080')
        const hevc = camera.local.publish({
          codec: 'hevc',
          width: 1920,
          height: 1080,
          seconds: 20
        })
        const refused = await until(
          async () => await cameraRow(cw.handle, camera.streamId),
          row => row.lastError === SWITCH,
          20_000
        )
        cw.log(
          `camera after the HEVC publish: ${JSON.stringify(refused.value)} after ${refused.afterMs} ms`
        )
        expect(
          refused.value.lastError,
          'the switch is refused with its message'
        ).equals(SWITCH)
        expect(refused.value.state).not.equals('publishing')
        const end = await hevc.ended
        expect(
          Date.now() - hevc.startedAt,
          `the ingest ended the HEVC publish before its 20 s: ${JSON.stringify(end)}`
        ).lessThan(18_000)
        const after = await workFiles(cw.handle, camera.videoId)
        cw.log(`work files after: ${after.join(' ')}`)
        expect(after, 'the refused publish wrote nothing').deep.equals(before)

        const web = await chromeAs(ctx, cw, 'owner')
        try {
          await web.m.openLink({ link: cw.world.links.web })
          const row = await until(
            async () =>
              JSON.parse(
                String(await web.page.evaluate(rowWithScript(LABEL, SWITCH)))
              ) as string | null,
            text => text != null,
            45_000,
            2000
          )
          cw.log(`owner's camera row: ${JSON.stringify(row.value)}`)
          if (row.value == null) {
            writeFileSync(
              ctx.artifact('owner-page.txt'),
              String(await web.page.evaluate('document.body.innerText'))
            )
          } else {
            await web.m
              .scrollUntilVisible({
                element: { text: '.*already been started with H\\.264.*' },
                direction: 'DOWN',
                timeout: 20_000
              })
              .catch((error: unknown) => {
                cw.log(`the row could not be scrolled to: ${String(error)}`)
              })
          }
          writeFileSync(
            ctx.artifact('codec-switch-row.png'),
            await web.m.screenshot()
          )
          expect(
            row.value,
            "the owner's camera row shows the message"
          ).contains(SWITCH)
        } finally {
          await web.close()
        }

        const finished = await cw.finish(LABEL)
        expect(finished.codecs, 'the recording stayed H.264').equals('avc1')
        const playback = await playbackOf(
          cw.handle,
          cw.world.ownerToken,
          camera.videoId
        )
        expect(playback.url).not.equals(null)
        const errors = await decodeErrors(cw.ffmpeg, playback.url!)
        cw.log(`finished decode errors: ${errors === '' ? '(none)' : errors}`)
        expect(errors, 'the recording still plays').equals('')
      } finally {
        await cw.close()
      }
    }
  }
})
