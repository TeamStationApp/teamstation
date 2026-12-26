import { expect } from 'chai'

import { defineHarness, type WebSession } from '../../../core/spec'
import {
  chromeAs,
  type CodecWorld,
  FAMILIES_SCRIPT,
  type GridTile,
  gridTiles,
  H264_1080,
  HEVC_1080,
  openCodecWorld,
  readPage,
  safariAsViewer,
  safariPlays
} from '../../../rigs/streaming/codecCamera'

/**
 * One game, one H.264 angle and one HEVC angle. The grid decides per video
 * whether this browser plays it: in a Chrome whose Media Source takes no HEVC
 * the H.264 tile plays and the HEVC tile shows it cannot be played here; in
 * one that takes both, both play; iPhone Safari's page player plays each.
 *
 * The Chrome without HEVC is one with Media Source's HEVC answer taken away
 * before the grid opens (`withoutHevc`), which is all the player asks
 * (`src/app/player/playable.ts`).
 */

const H264 = 'Primary'
const HEVC = 'Home'
const LIVE_SECONDS = 420

type Families = Record<'h264' | 'hevc', boolean>

/** The grid in `web`, looked at until each tile is as this browser should have it. */
async function gridAsTaken(
  cw: CodecWorld,
  web: WebSession,
  screenshot: string
): Promise<Families> {
  await web.m.openLink({ link: cw.origin })
  const takes = (await readPage(web.m, FAMILIES_SCRIPT)) as Families
  cw.cameras.log(`this chrome takes ${JSON.stringify(takes)}`)
  const right = (tiles: GridTile[], angle: string, taken: boolean): boolean => {
    const tile = tiles.find(one => one.angle === angle)
    return taken ? tile?.advancing === true : tile?.state === 'unsupported'
  }
  const tiles = await gridTiles(
    web,
    cw,
    seen => right(seen, H264, takes.h264) && right(seen, HEVC, takes.hevc)
  )
  await web.m.takeScreenshot({ path: cw.ctx.artifact(screenshot) })
  for (const [angle, taken] of [
    [H264, takes.h264],
    [HEVC, takes.hevc]
  ] as const) {
    expect(
      right(tiles, angle, taken),
      `${angle} ${taken ? 'plays where Media Source takes it' : 'is marked where Media Source refuses it'}: ${JSON.stringify(tiles)}`
    ).equals(true)
  }
  return takes
}

export default defineHarness({
  id: 'streaming/codecs/mixed',
  title:
    'A game with an H.264 angle and an HEVC angle plays every tile this browser can decode and marks the one it cannot',
  kind: 'e2e',
  covers: [
    'e2e/faults/testPatternLive.ts',
    'e2e/rigs/streaming/**',
    'src/app/player/**',
    'src/app/screens/GameScreen.tsx',
    'src/server/live/**',
    'src/server/media/playbackAnswer.ts'
  ],
  stack: 'isolated',
  fixtures: ['streaming'],
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['h264', 'hevc'] }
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
  scenarios: {
    grid: async ctx => {
      const cw = await openCodecWorld(ctx, [H264, HEVC])
      const { cameras } = cw
      const sending: string[] = []
      try {
        for (const [label, send, codecs] of [
          [H264, H264_1080, 'avc1'],
          [HEVC, HEVC_1080, 'hvc1']
        ] as const) {
          sending.push(
            await cameras.send(label, { ...send, seconds: LIVE_SECONDS })
          )
          await cameras.goesLive(label)
          expect(
            await cameras.liveCodecs(label),
            `${label} is tagged ${codecs}`
          ).equals(codecs)
        }
        if (ctx.surface === 'web-chromium') {
          const both = await chromeAs(cw, 'viewer')
          const takes = await gridAsTaken(
            cw,
            both,
            'mixed-grid-chromium-both.png'
          )
          if (!takes.hevc) {
            ctx.degrade(
              'this Chrome takes no HEVC, so no browser here played both'
            )
          }
          await both.close()
          const without = await chromeAs(cw, 'viewer', { noHevc: true })
          expect(
            await gridAsTaken(cw, without, 'mixed-grid-chromium-after.png'),
            'this Chrome takes H.264 and not HEVC'
          ).deep.equals({ h264: true, hevc: false })
          await without.close()
          return
        }
        const phone = await safariAsViewer(cw, 'safari')
        for (const label of [H264, HEVC]) {
          const { plays, seen } = await safariPlays(phone, cw, label)
          await phone.takeScreenshot({
            path: ctx.artifact(`mixed-grid-safari-${label}.png`)
          })
          expect(plays, `iPhone Safari plays ${label}: ${seen}`).equals(true)
        }
      } finally {
        for (const id of sending) await cameras.stop(id)
      }
    }
  }
})
