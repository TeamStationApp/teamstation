import { expect } from 'chai'

import { isStreamRefusal } from '../../../../src/common/api'
import { defineHarness } from '../../../core/spec'
import { pause } from '../../../rigs/media/liveCamera'
import { openCodecWorld, type Send } from '../../../rigs/streaming/codecCamera'

/**
 * The ingest takes pictures from 720p to 1080p, in either codec: 960×540
 * H.264 and 2560×1440 HEVC are refused within moments, with the size in the
 * camera's message and nothing written; 1280×720 H.264 at 60 frames a second
 * is taken, since the frame rate is never checked. H.264 in 10-bit 4:2:2,
 * which few devices play, is refused at 1080p, naming its color format. FFmpeg sends each stream's
 * metadata (`videocodecid`) ahead of its sequence header, as cameras do.
 */

const LABEL = 'Home'
const PREFIX = 'TeamStation takes 720p to 1080p.'
const COLOR = 'TeamStation takes H.264 in 8-bit 4:2:0 color.'

/** From the ask for the publish; the stack's FFmpeg start and the RTMP handshake come first. */
const REFUSED_WITHIN_MS = 3000

const OUTSIDE: Array<{ size: string; prefix: string; send: Send }> = [
  {
    prefix: PREFIX,
    size: '960 × 540',
    send: { mode: 'encode', codec: 'h264', size: '960x540', seconds: 10 }
  },
  {
    prefix: PREFIX,
    size: '2560 × 1440',
    send: { mode: 'encode', codec: 'hevc', size: '2560x1440', seconds: 10 }
  },
  {
    prefix: COLOR,
    size: '10-bit 4:2:2',
    send: {
      mode: 'encode',
      codec: 'h264',
      size: '1920x1080',
      pixels: 'yuv422p10le',
      seconds: 10
    }
  }
]

export default defineHarness({
  id: 'streaming/resolution/range',
  title:
    'Pictures outside 720p to 1080p are refused in either codec with the size on the camera, H.264 in 10-bit 4:2:2 with its color format, and 720p at 60 fps is taken',
  kind: 'e2e',
  covers: [
    'e2e/faults/testPatternLive.ts',
    'e2e/rigs/streaming/**',
    'src/server/live/**',
    'src/common/api.ts'
  ],
  stack: 'isolated',
  fixtures: ['streaming'],
  exclusive: true,
  surfaces: {
    // Read from the camera's row and its files: it opens no page.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    refused: async ctx => {
      const { cameras } = await openCodecWorld(ctx, [LABEL])
      for (const { size, prefix, send } of OUTSIDE) {
        const says = (text: string | null): boolean =>
          text?.startsWith(prefix) === true && text.includes(size)
        const refusal = await cameras.refused(
          LABEL,
          send,
          row => says(row.lastError),
          15_000
        )
        expect(
          refusal.row.lastError,
          `${size} is refused with its size`
        ).satisfies(says)
        expect(
          refusal.shownAfterMs,
          `${size} is refused within moments`
        ).lessThan(REFUSED_WITHIN_MS)
        expect(refusal.row.state).not.equals('publishing')
        expect(
          refusal.endedAfterMs,
          `the ingest ended the ${size} publish before its 10 s`
        ).lessThan(9000)
        expect(
          (await cameras.workFiles(LABEL)).filter(file =>
            /^init.*\.mp4:/.test(file)
          ),
          'no init segment is written'
        ).deep.equals([])
      }

      const sixty = await cameras.send(LABEL, {
        mode: 'encode',
        codec: 'h264',
        size: '1280x720',
        fps: 60,
        seconds: 25
      })
      await cameras.goesLive(LABEL)
      const init = await cameras.servedInit(LABEL)
      expect(init?.codec, 'the recording is H.264').matches(/^avc1\./)
      expect(init).deep.include({ width: 1280, height: 720 })
      await cameras.ended(sixty, 120_000)
      await pause(2000)
      const after = await cameras.cameraRow(LABEL)
      expect(
        isStreamRefusal(after.lastError),
        `720p60 is taken, and the last refusal is gone: ${JSON.stringify(after)}`
      ).equals(false)
    }
  }
})
