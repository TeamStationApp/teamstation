import { expect } from 'chai'

import { ROOT } from '../../../core/manifest'
import { defineE2e } from '../../../core/spec'
import {
  cameraRow,
  initProbe,
  type LocalPublish,
  openCodecWorld,
  sleep,
  until,
  workFiles
} from '../../../rigs/streaming/codecCamera'

/**
 * The ingest takes pictures from 720p to 1080p, in either codec: 960×540
 * H.264 and 2560×1440 HEVC are refused within moments, with the size in the
 * camera's message and nothing written; 1280×720 H.264 at 60 frames a second
 * is taken, since the frame rate is never checked. FFmpeg sends each stream's
 * metadata (`videocodecid`) ahead of its sequence header, as cameras do.
 *
 *   npm run -s e2e -- run 'streaming/resolution/range#refused' --surface web-chromium --stack <id>
 */

const LABEL = 'SynthR'
const PREFIX = 'TeamStation takes 720p to 1080p.'

/** From the publish's start; FFmpeg's own start and the RTMP handshake come first. */
const REFUSED_WITHIN_MS = 3000

export default defineE2e({
  id: 'streaming/resolution/range',
  title:
    'Pictures outside 720p to 1080p are refused in either codec with the size on the camera, and 720p at 60 fps is taken',
  kind: 'e2e',
  covers: [
    'e2e/rigs/streaming/codecCamera.ts',
    'src/server/live/**',
    'src/common/api.ts'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: true,
  surfaces: { 'web-chromium': { devices: [] } },
  services: ['web', 'api'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    refused: async ctx => {
      const cw = await openCodecWorld(ctx, ROOT, [LABEL])
      try {
        const camera = cw.camera(LABEL)
        const outside: LocalPublish[] = [
          { codec: 'h264', width: 960, height: 540, seconds: 10 },
          { codec: 'hevc', width: 2560, height: 1440, seconds: 10 }
        ]
        for (const p of outside) {
          cw.log(
            `# ${p.codec === 'h264' ? 'H.264' : 'HEVC'} at ${p.width}x${p.height}`
          )
          const running = camera.local.publish(p)
          const size = `${p.width} × ${p.height}`
          const refused = await until(
            async () => await cameraRow(cw.handle, camera.streamId),
            row =>
              row.lastError?.startsWith(PREFIX) === true &&
              row.lastError.includes(size),
            15_000,
            250
          )
          const afterMs = Date.now() - running.startedAt
          cw.log(
            `camera: ${JSON.stringify(refused.value)}, ${afterMs} ms after the publish began`
          )
          expect(
            refused.value.lastError,
            `${size} is refused with its size`
          ).satisfies(
            (text: string | null) =>
              text?.startsWith(PREFIX) === true && text.includes(size)
          )
          expect(afterMs, `${size} is refused within moments`).lessThan(
            REFUSED_WITHIN_MS
          )
          expect(refused.value.state).not.equals('publishing')
          const end = await running.ended
          expect(
            Date.now() - running.startedAt,
            `the ingest ended the ${size} publish before its 10 s: ${JSON.stringify(end)}`
          ).lessThan(9000)
          const files = await workFiles(cw.handle, camera.videoId)
          cw.log(
            `work files after ${size}: ${files.length === 0 ? '(none)' : files.join(' ')}`
          )
          expect(
            files.filter(file => /init.*\.mp4:/.test(file)),
            'no init segment is written'
          ).deep.equals([])
        }

        cw.log('# H.264 at 1280x720, 60 fps')
        const sixty = camera.local.publish({
          codec: 'h264',
          width: 1280,
          height: 720,
          fps: 60,
          seconds: 25
        })
        const live = await until(
          async () => await cameraRow(cw.handle, camera.streamId),
          row => row.state === 'publishing',
          30_000
        )
        cw.log(`camera: ${JSON.stringify(live.value)}`)
        expect(live.ok, '720p60 goes live').equals(true)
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
        expect(init.value).matches(/^h264,avc1,1280,720/)
        await sixty.ended
        await sleep(2000)
        const after = await cameraRow(cw.handle, camera.streamId)
        cw.log(`camera after 720p60: ${JSON.stringify(after)}`)
        expect(
          after.lastError?.startsWith(PREFIX) !== true,
          '720p60 is not refused'
        ).equals(true)
      } finally {
        await cw.close()
      }
    }
  }
})
