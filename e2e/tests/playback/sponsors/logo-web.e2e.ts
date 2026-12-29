import { expect } from 'chai'

import type { LogoPlacement } from '../../../../src/common/nodeSettings'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  chargeAfterThirty,
  LIVE_SECONDS,
  placement,
  readCredits,
  SETTLE_MS,
  sponsoredRead,
  usedOf
} from './logoGame'
import {
  acceptLogo,
  endLive,
  type LiveGame,
  logosLoaded,
  publishGame,
  recordGame,
  rows,
  signedInWeb,
  type Sponsored,
  sponsorWorld
} from './sponsorGame'

/**
 * A game's sponsor logo (#220): the American League accepts a logo through
 * the API, and the game it sponsors is given it when its first recording
 * begins — a live publish through `beganPublishing`, or an upload through
 * `ingestVideoFile`. Its players draw it in the upper right of every video
 * from the first frame. It uses one of the league's credits once the game
 * has been recorded for 30 minutes (the stack's minute settle), never for a
 * playback; a shorter game keeps it for nothing, and a game begun with no
 * credits, or before the logo was accepted, has none.
 *
 * Here the web player, in Chrome playing the stack's HEVC; the iPhone app
 * is `logo-phone.e2e.ts`. The live cameras are published into the
 * stack's own ingest by its broadcaster, and the uploads are its test
 * programme, sent as the apps send one. `logo-credits.log` keeps each step's
 * reads of the placements through the stack's `sql` control route.
 */

/** When the logo was accepted, by the stack's own clock. */
async function acceptedAt(setup: Sponsored, logoId: string): Promise<Date> {
  const [row] = await rows(
    setup,
    'select accepted_at from sponsor_logos where id = $1',
    [logoId]
  )
  expect(row, 'the accepted logo’s row').not.equals(undefined)
  return new Date(String(row.accepted_at))
}

/**
 * Where each drawn logo is against where `logoRect` puts it on the picture
 * it is over: the `contain` box of its video in the element holding both.
 * Read in the page, which has no helpers for `??` or `?.`.
 */
async function logoPlacements(
  web: WebSession,
  placement: LogoPlacement,
  natural: { width: number; height: number },
  tiles: boolean
): Promise<Array<{ drawn: number[]; expected: number[]; background: string }>> {
  return await web.web.evaluate(
    (args: {
      placement: LogoPlacement
      natural: { width: number; height: number }
      tiles: boolean
    }) => {
      const out: Array<{
        drawn: number[]
        expected: number[]
        background: string
      }> = []
      for (const logo of document.querySelectorAll<HTMLElement>(
        '[data-testid="sponsor-logo"]'
      )) {
        let holder = logo.parentElement
        while (holder != null && holder.querySelector('video') == null)
          holder = holder.parentElement
        // The grid's tiles are pictures (`role="img"`); the card behind
        // the grid is not one of them.
        if (
          holder == null ||
          (holder.getAttribute('role') === 'img') !== args.tiles
        )
          continue
        const video = holder.querySelector('video')!
        const box = holder.getBoundingClientRect()
        const aspect =
          video.videoWidth > 0 && video.videoHeight > 0
            ? video.videoWidth / video.videoHeight
            : box.width / box.height
        const fitW = Math.min(box.width, box.height * aspect)
        const fitH = fitW / aspect
        // The card's own picture is its whole surface; a tile's is too.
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
        out.push({
          drawn: [drawn.left, drawn.top, drawn.width, drawn.height],
          expected: [
            tile.x + tile.w - args.placement.side * tile.w - w,
            tile.y + args.placement.top * tile.h,
            w,
            h
          ],
          background: getComputedStyle(logo).backgroundColor
        })
      }
      return out
    },
    { placement, natural, tiles }
  )
}

/** Opens the game's card on `videoId`, and waits for its first picture. */
async function openCard(
  ctx: HarnessContext,
  web: WebSession,
  gameId: string,
  videoId: string
): Promise<void> {
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${gameId}?video=${videoId}`
  })
  await eventually(async () => {
    const shown = await web.web.evaluate(() =>
      [...document.querySelectorAll('video')].some(
        video => video.readyState >= 2
      )
    )
    expect(shown, 'the card has a picture').equals(true)
  }, 60_000)
}

/**
 * E5 on the web: the live game's card, or its four-angle grid, draws the
 * logo on every picture from its first frame, where `logoRect` puts it.
 */
function liveWeb(view: 'single' | 'grid') {
  return async (ctx: HarnessContext): Promise<void> => {
    const setup = await sponsorWorld(ctx)
    const gameId = setup.world.ids.yankeesAtRedSox
    const logoId = await acceptLogo(setup)
    let live: LiveGame | undefined
    try {
      live = await publishGame(setup, { gameId, seconds: LIVE_SECONDS })
      const videos = live.videos
      const sponsors = await sponsoredRead(setup, gameId)
      await readCredits(setup, 'first publish', [gameId])
      const web = await signedInWeb(ctx, setup.world.accounts.yankeesPlayer)
      await web.m.openLink({
        link:
          view === 'single'
            ? `${ctx.stack.origin}/games/${gameId}?video=${videos[0]}`
            : `${ctx.stack.origin}/games/${gameId}?angles=${videos.join(',')}`
      })
      const wanted = view === 'single' ? 1 : 4
      const placementOf =
        view === 'single'
          ? sponsors.overlay.logo.single
          : sponsors.overlay.logo.grid
      // From the first frame: the logo is there as soon as a picture is.
      await eventually(async () => {
        const firstFrame = await web.web.evaluate(() =>
          [...document.querySelectorAll('video')].some(
            video => video.readyState >= 2
          )
        )
        expect(firstFrame, 'a picture').equals(true)
      }, 60_000)
      const drawn = await logoPlacements(
        web,
        placementOf,
        sponsors.logo!,
        view === 'grid'
      )
      expect(drawn.length, 'a logo on every picture').equals(wanted)
      for (const one of drawn) {
        one.drawn.forEach((value, index) => {
          expect(value).closeTo(one.expected[index], 1)
        })
        // Its own ground is the PNG's, transparent over the video.
        expect(one.background).equals('rgba(0, 0, 0, 0)')
      }
      await logosLoaded(web)
      await ctx.checkpoint(`logo-${view}`, {
        expect: [{ id: 'sponsor-logo' }]
      })
      await web.m
        .takeScreenshot({ path: ctx.artifact(`logo-${view}-web.png`) })
        .catch(() => undefined)
      await chargeAfterThirty(setup, gameId, logoId)
      // A second playback reads it again and charges nothing.
      await web.m.openLink({
        link: `${ctx.stack.origin}/games/${gameId}?video=${videos[0]}`
      })
      await web.m.assertVisible({ id: 'sponsor-logo', timeout: 60_000 })
      for (let i = 0; i < 5; i++) await setup.player.gameSponsors(gameId)
      await new Promise(resolve => setTimeout(resolve, 70_000))
      expect(await usedOf(setup, logoId)).equals(1)
      await readCredits(setup, 'a second playback', [gameId])
    } finally {
      if (live != null) await endLive(setup, live).catch(() => undefined)
    }
  }
}

/** One two-minute angle: enough to be a recording, well under 30 minutes. */
const SHORT = [{ title: 'Home Plate', durationSec: 120 }] as const

/** E6: a game begun with the American League's logos used up has none. */
async function noCredits(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorWorld(ctx)
  const gameId = setup.world.ids.yankeesAtRedSox
  const logoId = await acceptLogo(setup)
  // Every game of the league's only logo used.
  await setup.control.sql(
    'update sponsor_logos set used = allocation where id = $1',
    [logoId]
  )
  const recorded = await recordGame(setup, {
    gameId,
    startAt: new Date((await acceptedAt(setup, logoId)).getTime() + 1000),
    dir: 'recording',
    angles: SHORT
  })
  await readCredits(setup, 'recorded with no credits', [gameId])
  expect(await placement(setup, gameId)).equals(undefined)
  expect(await setup.player.gameSponsors(gameId)).deep.include({
    leagueId: null,
    logo: null
  })
  const web = await signedInWeb(ctx, setup.world.accounts.yankeesPlayer)
  await openCard(ctx, web, gameId, recorded['Home Plate'])
  await ctx.checkpoint('no-logo', {
    expect: [{ id: 'sponsor-logo', absent: true }]
  })
}

/**
 * E6: a game recorded before the logo was accepted has none, even for an
 * angle added after; one recorded after has it, keeps it under 30 minutes
 * for nothing, and is settled free once its recording is in.
 */
async function beforeAccept(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorWorld(ctx)
  const before = setup.world.ids.yankeesAtRedSox
  const after = setup.world.ids.dodgersAtYankees
  const earlier = await recordGame(setup, {
    gameId: before,
    startAt: new Date(Date.now() - 24 * 60 * 60_000),
    dir: 'before',
    angles: SHORT
  })
  const logoId = await acceptLogo(setup)
  const accepted = await acceptedAt(setup, logoId)
  // Another angle of the earlier game, begun now: still the game's start.
  await recordGame(setup, {
    gameId: before,
    startAt: new Date(accepted.getTime() + 1000),
    dir: 'before-again',
    angles: [{ title: 'First Base', durationSec: 120 }]
  })
  const later = await recordGame(setup, {
    gameId: after,
    startAt: new Date(accepted.getTime() + 1000),
    dir: 'after',
    angles: SHORT
  })
  await readCredits(setup, 'recorded before and after the accept', [
    before,
    after
  ])
  expect(await placement(setup, before)).equals(undefined)
  expect((await setup.player.gameSponsors(before)).logo).equals(null)
  expect((await placement(setup, after))?.logo_id).equals(logoId)
  expect((await setup.player.gameSponsors(after)).logo).not.equals(null)
  expect(await usedOf(setup, logoId)).equals(0)
  await eventually(async () => {
    expect((await placement(setup, after))?.settled_at, 'settled').not.equals(
      null
    )
  }, SETTLE_MS)
  const settled = await placement(setup, after)
  expect(settled?.charged).equals(false)
  expect(settled?.logo_id).equals(logoId)
  expect(await usedOf(setup, logoId)).equals(0)
  await readCredits(setup, 'the short game settled free', [after])
  const web = await signedInWeb(ctx, setup.world.accounts.yankeesPlayer)
  await openCard(ctx, web, after, later['Home Plate'])
  // The checkpoint's picture is taken before its own check.
  await web.m.assertVisible({ id: 'sponsor-logo', timeout: 60_000 })
  await logosLoaded(web)
  await ctx.checkpoint('logo-after-accept', {
    expect: [{ id: 'sponsor-logo' }]
  })
  await openCard(ctx, web, before, earlier['Home Plate'])
  await ctx.checkpoint('no-logo-before-accept', {
    expect: [{ id: 'sponsor-logo', absent: true }]
  })
}

export default defineHarness({
  id: 'playback/sponsors/logo-web',
  title:
    "A game is given its league's sponsor logo when its first recording begins, the web player draws it from the first frame, and it uses a credit only at 30 minutes",
  kind: 'e2e',
  covers: [
    'src/server/sponsors/logos.ts',
    'src/server/routes/sponsors.ts',
    'src/server/live/controller.ts',
    'src/server/media/ingestFile.ts',
    'src/app/player/sponsors/**',
    'src/app/player/PlayerSurface.tsx',
    'src/app/player/MultiCamView.tsx',
    'src/app/screens/GameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      // The stack's live cameras and uploads are HEVC.
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  // The stack's broadcaster encodes the four cameras before they publish.
  minutes: 45,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    single: liveWeb('single'),
    grid: liveWeb('grid'),
    'no-credits': noCredits,
    'before-accept': beforeAccept
  }
})
