import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { ROOT } from '../../../core/manifest'
import { defineE2e } from '../../../core/spec'
import {
  cameraRow,
  chromeAs,
  type CodecWorld,
  FAMILIES_SCRIPT,
  type GridTile,
  gridTiles,
  openCodecWorld,
  toldProbe,
  until,
  videoRow
} from '../../../rigs/streaming/codecCamera'
import { deviceKit } from '../../../rigs/streaming/streamingSession'
import { MobileSafariSurface } from '../../../rigs/streaming/surfaces/mobileSafari'

/**
 * One game, one H.264 angle and one HEVC angle. The grid decides per video
 * whether this browser plays it: in a Chrome whose Media Source takes no HEVC
 * the H.264 tile plays and the HEVC tile shows it cannot be played here; in
 * one that takes both, both play; iPhone Safari's page player plays each.
 *
 * The Chrome without HEVC is `TS_E2E_H264_CHROME` when it is set (Google
 * Chrome on Linux), else this Mac's Chrome with Media Source's HEVC answer
 * taken away before any page script (`NO_HEVC_SCRIPT`), which is all the
 * player asks (`src/app/player/playable.ts`).
 *
 *   npm run -s e2e -- run 'streaming/codecs/mixed#grid' --surface web-chromium --stack <id>
 *   npm run -s e2e -- run 'streaming/codecs/mixed#grid' --surface web-safari-ios --stack <id> --device safari=<iPhone>
 */

const H264 = 'SynthH'
const HEVC = 'SynthV'

async function bothLive(cw: CodecWorld): Promise<void> {
  for (const [label, codecs] of [
    [H264, 'avc1'],
    [HEVC, 'hvc1']
  ]) {
    const { streamId, videoId } = cw.camera(label)
    const live = await until(
      async () => await cameraRow(cw.handle, streamId),
      row => row.state === 'publishing',
      30_000
    )
    expect(live.ok, `${label} goes live: ${JSON.stringify(live.value)}`).equals(
      true
    )
    const row = await until(
      async () => await videoRow(cw.handle, videoId),
      found => found.codecs != null,
      15_000
    )
    cw.log(`video ${label}: ${JSON.stringify(row.value)}`)
    expect(row.value.codecs, `${label} is tagged ${codecs}`).equals(codecs)
  }
}

export default defineE2e({
  id: 'streaming/codecs/mixed',
  title:
    'A game with an H.264 angle and an HEVC angle plays every tile this browser can decode and marks the one it cannot',
  kind: 'e2e',
  covers: [
    'e2e/rigs/streaming/codecCamera.ts',
    'src/app/player/**',
    'src/app/screens/GameScreen.tsx',
    'src/server/live/**',
    'src/server/media/playbackAnswer.ts'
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
    grid: async ctx => {
      const cw = await openCodecWorld(ctx, ROOT, [H264, HEVC])
      const size = { width: 1920, height: 1080, seconds: 420 }
      const publishes = [
        cw.camera(H264).local.publish({ codec: 'h264', ...size }),
        cw.camera(HEVC).local.publish({ codec: 'hevc', ...size })
      ]
      try {
        await bothLive(cw)
        if (ctx.surface === 'web-chromium') {
          const both = await chromeAs(ctx, cw, 'viewer')
          try {
            const families = JSON.parse(
              String(await both.page.evaluate(FAMILIES_SCRIPT))
            ) as { h264: boolean; hevc: boolean }
            cw.log(`chrome as it is takes ${JSON.stringify(families)}`)
            const expected = (
              tile: GridTile | undefined,
              takes: boolean
            ): boolean =>
              takes ? tile?.advancing === true : tile?.state === 'unsupported'
            const looks = await gridTiles(both, cw, tiles =>
              [H264, HEVC].every((label, index) =>
                expected(
                  tiles.find(found => found.angle === label),
                  index === 0 ? families.h264 : families.hevc
                )
              )
            )
            cw.log(`grid as it is: ${JSON.stringify(looks)}`)
            writeFileSync(
              ctx.artifact('mixed-grid-chromium-both.png'),
              await both.m.screenshot()
            )
            const last = looks[looks.length - 1]
            for (const [label, takes] of [
              [H264, families.h264],
              [HEVC, families.hevc]
            ] as const) {
              const tile = last.find(found => found.angle === label)
              expect(
                expected(tile, takes),
                `${label} ${takes ? 'plays where Media Source takes it' : 'is marked where Media Source refuses it'}: ${JSON.stringify(tile)}`
              ).equals(true)
            }
            if (!families.hevc) {
              ctx.degrade(
                'this Chrome takes no HEVC, so no browser here played both'
              )
            }
          } finally {
            await both.close()
          }
          const linux = process.env.TS_E2E_H264_CHROME != null
          const noHevc = await chromeAs(ctx, cw, 'viewer', { noHevc: !linux })
          try {
            const families = JSON.parse(
              String(await noHevc.page.evaluate(FAMILIES_SCRIPT))
            )
            cw.log(
              `chrome without HEVC (${linux ? 'TS_E2E_H264_CHROME' : 'NO_HEVC_SCRIPT'}) takes ${JSON.stringify(families)}`
            )
            expect(
              families,
              'this Chrome takes H.264 and not HEVC'
            ).deep.equals({ h264: true, hevc: false })
            const looks = await gridTiles(
              noHevc,
              cw,
              tiles =>
                tiles.find(tile => tile.angle === H264)?.advancing === true &&
                tiles.find(tile => tile.angle === HEVC)?.state === 'unsupported'
            )
            cw.log(`grid without HEVC: ${JSON.stringify(looks)}`)
            writeFileSync(
              ctx.artifact('mixed-grid-chromium-after.png'),
              await noHevc.m.screenshot()
            )
            const last = looks[looks.length - 1]
            const h264 = last.find(tile => tile.angle === H264)
            const hevc = last.find(tile => tile.angle === HEVC)
            expect(
              h264?.advancing,
              `the H.264 tile plays: ${JSON.stringify(h264)}`
            ).equals(true)
            expect(
              hevc?.state,
              `the HEVC tile says it cannot play here: ${JSON.stringify(hevc)}`
            ).equals('unsupported')
          } finally {
            await noHevc.close()
          }
        } else {
          const kit = deviceKit(ctx, cw.world.settings)
          const device = await kit.attachSafari('safari')
          await device.openLink({
            link: `${cw.handle.origin}/signin/${await cw.world.link('viewer')()}`
          })
          for (const label of [H264, HEVC]) {
            const safari = new MobileSafariSurface({
              name: `safari-${label}`,
              device,
              gameUrl: cw.world.links.web,
              angle: label,
              saveShot: kit.saveShot
            })
            await safari.join()
            await new Promise(resolve => setTimeout(resolve, 10_000))
            const probe = await toldProbe(safari, label)
            cw.log(`safari ${label}: ${JSON.stringify(probe)}`)
            writeFileSync(
              ctx.artifact(`mixed-grid-safari-${label}.png`),
              await device.screenshot()
            )
            expect(
              probe.tiles?.find(tile => tile.angle === label)?.advancing,
              `iPhone Safari plays ${label}: ${JSON.stringify(probe)}`
            ).equals(true)
          }
        }
      } finally {
        for (const running of publishes) running.stop()
        await Promise.all(publishes.map(async running => await running.ended))
        await cw.close()
      }
    }
  }
})
