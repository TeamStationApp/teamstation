import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { decodeComplaints } from '../../../core/video'
import { pause } from '../../../rigs/media/liveCamera'
import {
  chromeAs,
  gameLink,
  H264_1080,
  HEVC_1080,
  openCodecWorld,
  readPage,
  rowWithScript,
  until
} from '../../../rigs/streaming/codecCamera'

/**
 * A camera whose recording began in H.264 publishes HEVC: the ingest refuses
 * it with the message that says why, the owner's camera row shows that
 * message, and the recording is left as it was and still plays.
 */

const LABEL = 'Home'
const SWITCH =
  'What happened? This stream has already been started with H.264 and therefore must be streamed with the same codec. End the stream and start a new stream to switch codecs.'

export default defineHarness({
  id: 'streaming/codecs/switch',
  title:
    'A camera that began in H.264 and then publishes HEVC is refused with the switch message on its row, its recording untouched',
  kind: 'e2e',
  covers: [
    'e2e/faults/testPatternLive.ts',
    'e2e/rigs/streaming/**',
    'src/server/live/**',
    'src/common/api.ts',
    'src/app/stream/**'
  ],
  stack: 'isolated',
  fixtures: ['streaming'],
  exclusive: true,
  surfaces: {
    // The refusal is read as text on the page: nothing here plays in Chrome.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    refused: async ctx => {
      const cw = await openCodecWorld(ctx, [LABEL])
      const { cameras } = cw
      const h264 = await cameras.send(LABEL, { ...H264_1080, seconds: 25 })
      await cameras.goesLive(LABEL)
      await cameras.ended(h264, 60_000)
      await cameras.goesIdle(LABEL)
      // Let the writer close its last segment and playlist.
      await pause(10_000)
      const before = await cameras.workFiles(LABEL)
      expect(before.some(file => /^init.*\.mp4:/.test(file))).equals(true)

      const refusal = await cameras.refused(
        LABEL,
        { ...HEVC_1080, seconds: 20 },
        row => row.lastError === SWITCH,
        20_000
      )
      expect(
        refusal.row.lastError,
        'the switch is refused with its message'
      ).equals(SWITCH)
      expect(refusal.row.state).not.equals('publishing')
      expect(
        refusal.endedAfterMs,
        'the ingest ended the HEVC publish before its 20 s'
      ).lessThan(18_000)
      expect(
        await cameras.workFiles(LABEL),
        'the refused publish wrote nothing'
      ).deep.equals(before)

      const web = await chromeAs(cw, 'owner')
      await web.m.openLink({ link: gameLink(cw) })
      const row = await until(
        async () =>
          (await readPage(web.m, rowWithScript(LABEL, SWITCH))) as
            string | null,
        text => text != null,
        45_000,
        2000
      )
      cameras.log(`owner's camera row: ${JSON.stringify(row.value)}`)
      if (row.value == null) {
        writeFileSync(
          ctx.artifact('owner-page.txt'),
          String(
            await readPage(web.m, 'JSON.stringify(document.body.innerText)')
          )
        )
      } else {
        await web.m.scrollUntilVisible({
          element: { text: '.*already been started with H\\.264.*' },
          direction: 'DOWN',
          timeout: 20_000
        })
      }
      await web.m.takeScreenshot({ path: ctx.artifact('codec-switch-row.png') })
      expect(row.value, "the owner's camera row shows the message").contains(
        SWITCH
      )
      await web.close()

      const finished = await cameras.finish(LABEL)
      expect(finished.codecs, 'the recording stayed H.264').equals('avc1')
      const { url } = await cameras.playback(LABEL)
      expect(url, 'the finished recording has a URL').not.equals(null)
      expect(
        await decodeComplaints(url!),
        'FFmpeg decodes the finished recording cleanly'
      ).equals('')
    }
  }
})
