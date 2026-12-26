import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import {
  defaultSponsorSettings,
  type LogoPlacement
} from '../../../../src/common/nodeSettings'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  acceptLogo,
  acceptReel,
  recordedReelGame,
  setNodeAdmin,
  sponsorSetup
} from '../../../rigs/platform/sponsorGame'

/**
 * Where a game draws the node's sponsor placements (#220): with the single
 * camera's logo 10% in from the right and the one-camera reel 25% of the
 * screen wide, a recorded game opened again draws its logo exactly there
 * on its picture and its reel three quarters as wide as at the default
 * third; back at the defaults, the reel is as wide as before. The settings
 * screen that sets them is `platform/node-admin/sponsor-settings`.
 */

const DESKTOP = { width: 1280, height: 800 }

/** The node's sponsor settings, with `change` made to them. */
async function setSponsors(
  admin: TeamStationClient,
  change: (
    sponsors: typeof defaultSponsorSettings
  ) => typeof defaultSponsorSettings
): Promise<void> {
  const settings = await admin.nodeSettings()
  await admin.setNodeSettings({
    ...settings,
    sponsors: change(defaultSponsorSettings)
  })
}

/**
 * The single-camera logo's rect against where `placement` puts it on the
 * card's picture, the `contain` box of its video. Read, never acted on.
 */
async function logoAgainst(
  web: WebSession,
  placement: LogoPlacement,
  natural: { width: number; height: number }
): Promise<{ drawn: number[]; expected: number[] } | null> {
  return await web.page.evaluate(
    (args: {
      placement: LogoPlacement
      natural: { width: number; height: number }
    }) => {
      const logo = document.querySelector<HTMLElement>(
        '[data-testid="sponsor-logo"]'
      )
      if (logo == null) return null
      let holder = logo.parentElement
      while (holder != null && holder.querySelector('video') == null)
        holder = holder.parentElement
      if (holder == null) return null
      const video = holder.querySelector('video')!
      const box = holder.getBoundingClientRect()
      const aspect =
        video.videoWidth > 0 && video.videoHeight > 0
          ? video.videoWidth / video.videoHeight
          : box.width / box.height
      const fitW = Math.min(box.width, box.height * aspect)
      const fitH = fitW / aspect
      const tile = {
        x: box.left + (box.width - fitW) / 2,
        y: box.top + (box.height - fitH) / 2,
        w: fitW,
        h: fitH
      }
      const ratio = args.natural.width / args.natural.height
      const h = Math.min(
        args.placement.maxHeight * tile.h,
        (args.placement.maxWidth * tile.w) / ratio
      )
      const w = h * ratio
      const drawn = logo.getBoundingClientRect()
      return {
        drawn: [drawn.left, drawn.top, drawn.width, drawn.height],
        expected: [
          tile.x + tile.w - args.placement.side * tile.w - w,
          tile.y + args.placement.top * tile.h,
          w,
          h
        ]
      }
    },
    { placement, natural }
  )
}

/** The reel's width while it plays, once it is drawn. */
async function reelWidth(web: WebSession): Promise<number> {
  let width = 0
  await eventually(async () => {
    const rect = await web.page.evaluate(() => {
      const reel = document.querySelector('[data-testid="sponsor-reel"]')
      return reel == null ? null : reel.getBoundingClientRect().width
    })
    expect(rect, 'the reel').not.equals(null)
    width = rect!
  }, 60_000)
  return width
}

async function drawnAtSettings(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorSetup(ctx)
  const adminId = setup.world.accounts.alAdmin.userId
  const report: string[] = []
  try {
    // The generated media first: until the stack makes them, blocked here.
    await acceptLogo(ctx, setup)
    await acceptReel(ctx, setup)
    await setNodeAdmin(setup, adminId, true)
    await setSponsors(setup.admin, sponsors => sponsors)
    const game = await recordedReelGame(ctx, setup)
    const reelAt = game.startSec + 2
    const card = `${ctx.stack.origin}/games/${setup.gameId}?video=${game.video}`
    const landscape1 = `${ctx.stack.origin}/games/${setup.gameId}?angles=${game.video}&t=${reelAt.toFixed(1)}`

    const viewer = await ctx.browser(DESKTOP, { h264: true })
    await viewer.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
    await ctx.signIn('yankeesPlayer')
    await viewer.m.openLink({ link: landscape1 })
    const before = await reelWidth(viewer)
    report.push(`landscape1 reel at the default third: ${before.toFixed(1)} px`)

    await setSponsors(setup.admin, sponsors => ({
      ...sponsors,
      logo: {
        ...sponsors.logo,
        single: { ...sponsors.logo.single, side: 0.1 }
      },
      reel: {
        ...sponsors.reel,
        landscape1: { maxWidth: 0.25, maxHeight: 1 / 3 }
      }
    }))
    const sponsors = await setup.player.gameSponsors(setup.gameId)
    expect(sponsors.overlay.logo.single.side).equals(0.1)
    expect(sponsors.logo, 'the game’s logo').not.equals(null)

    // The game opened again: its logo 10% in, its reel 25% wide.
    await viewer.m.openLink({ link: card })
    await ctx.checkpoint('logo-side-10', {
      expect: [{ id: 'sponsor-logo', timeout: 60_000 }],
      readBack: async () => {
        await eventually(async () => {
          const logo = await logoAgainst(viewer, sponsors.overlay.logo.single, {
            width: sponsors.logo!.width,
            height: sponsors.logo!.height
          })
          expect(logo, 'the logo').not.equals(null)
          logo!.drawn.forEach((value, index) => {
            expect(value).closeTo(logo!.expected[index], 1.5)
          })
          report.push(
            `single logo drawn ${logo!.drawn.map(n => n.toFixed(1)).join(' ')} expected (side 10%) ${logo!.expected.map(n => n.toFixed(1)).join(' ')}`
          )
        }, 60_000)
      },
      golden: { mask: [{ css: 'video' }] }
    })
    await viewer.m.openLink({ link: landscape1 })
    const after = await reelWidth(viewer)
    report.push(`landscape1 reel at 25%: ${after.toFixed(1)} px`)
    await ctx.checkpoint('reel-landscape1-25', {
      expect: [{ id: 'sponsor-reel' }],
      readBack: async () => {
        expect(after, 'a quarter of the screen').at.most(
          DESKTOP.width * 0.25 + 1
        )
        expect(after / before, 'a quarter against a third').closeTo(0.75, 0.03)
      },
      golden: { mask: [{ css: 'video' }] }
    })

    // Back at the defaults: the reel as wide as before.
    await setSponsors(setup.admin, defaults => defaults)
    await viewer.m.openLink({ link: landscape1 })
    const reset = await reelWidth(viewer)
    report.push(`landscape1 reel after the defaults: ${reset.toFixed(1)} px`)
    expect(reset).closeTo(before, 1)
    writeFileSync(
      ctx.artifact('sponsor-placements.txt'),
      `${report.join('\n')}\n`
    )
  } finally {
    await setSponsors(setup.admin, defaults => defaults).catch(() => undefined)
    await setNodeAdmin(setup, adminId, false).catch(() => undefined)
  }
}

export default defineHarness({
  id: 'platform/node-admin/sponsor-placement',
  title:
    'A game draws its sponsor logo and reel where the node’s placement settings put them',
  kind: 'e2e',
  covers: [
    'src/common/nodeSettings.ts',
    'src/server/nodeSettings.ts',
    'src/app/player/sponsors/**'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  // Node-wide settings: nothing else runs on the stack meanwhile.
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      // It plays the HEVC recording and the H.264 reel over it.
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'drawn-at-settings': drawnAtSettings
  }
})
