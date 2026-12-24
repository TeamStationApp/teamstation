import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'
import { PNG } from 'pngjs'

import { signInTestAccount } from '../../../../src/test/passwordFixtures'
import type { FaultControl } from '../../../core/dropletStack'
import type { FixtureManifest } from '../../../core/fixtures'
import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl,
  type SurfaceNeeds
} from '../../../core/spec'
import type { GoldenOptions } from '../../../core/visual'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { browserAppOf, signInOnPhone } from '../../../rigs/mobileWeb'
import {
  addressBarMask,
  setToolbarLayout,
  TOOLBAR_LAYOUTS,
  type ToolbarLayout
} from '../../../rigs/platform/browserToolbarLayout'
import {
  expectSwapped,
  remotePitch,
  RESET_AND_SWAP_REPORT
} from '../../../rigs/scoringLayout'
import { freshReading, type Reading } from '../../../rigs/scoringViewport'
import {
  hideSafariToolbar,
  nativeFooterRows,
  reopenSafariToolbar,
  requireStagedProbe,
  tapViewportBall
} from '../../../rigs/scoringViewportPhone'

const grass = 'rgb(79, 121, 56)'
const COVER = 'Rotate to portrait to continue scoring.'

/**
 * A phone browser's screen as a golden: its address field shows the pool
 * stack's address, and its status bar's clock and signal move between runs.
 */
async function phoneGolden(m: any): Promise<GoldenOptions> {
  return {
    mask: await addressBarMask(m),
    maxDifferingPercent: 0.5,
    reason:
      'the phone’s own status bar: its clock and signal change between runs'
  }
}

/**
 * Chrome folds its toolbar only while a page scrolls. The scoring page is
 * fixed at 100svh and never scrolls, so on it Chrome's toolbar stays shown
 * after the swipe: the collapsed state does not exist there.
 * Whether the swipe folded it, from readings over the next three seconds.
 */
async function chromeFolded(
  read: () => Promise<Reading>,
  expanded: Reading
): Promise<boolean> {
  for (const until = Date.now() + 3000; Date.now() < until;) {
    const r = await read()
    if (r.bottom - r.top > expanded.bottom - expanded.top + 8) return true
    await pause(500)
  }
  return false
}
const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** In the bottom 100 physical pixels, the longest level run in each
 * off-centre column is the background behind icons and the home indicator. */
function footColours(png: PNG, rows: number): number[][] {
  if (rows === 0) return []
  return [0.12, 0.3, 0.7, 0.88].map(fraction => {
    let longest = 0
    let result: number[] = []
    let anchor: number[] = []
    let length = 0
    for (let y = png.height - 1; y >= Math.max(0, png.height - rows); y--) {
      const i = 4 * (png.width * y + Math.floor(fraction * png.width))
      const rgb = Array.from(png.data.subarray(i, i + 3))
      if (!rgb.every((v, j) => Math.abs(v - anchor[j]) <= 5)) {
        anchor = rgb
        length = 0
      }
      if (++length > longest) {
        longest = length
        result = anchor
      }
    }
    return result
  })
}

function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to read the probe’s requests from'
    )
  return control
}

/** The stack's control routes in the shape the probe's reader takes. */
function probeControl(control: StackControl): FaultControl {
  return {
    call: control.call,
    setFault: control.setFault,
    serverErrors: control.serverLog,
    jev: control.jev.read,
    setJev: control.jev.set
  }
}

/** A fresh `coach-game` where either scorer may score for both sides. */
async function swapWorld(
  ctx: HarnessContext,
  control: StackControl
): Promise<FixtureManifest> {
  const { makeId } = await import('../../../../src/common/ids')
  const world = await ctx.fixture('coach-game')
  for (const account of [world.accounts.peer, world.accounts.scorekeeper]) {
    await control.sql(
      'INSERT INTO memberships (id, user_id, team_id, role) VALUES ($1, $2, $3, $4)',
      [makeId('membership'), account.userId, world.ids.awayTeam, 'member']
    )
    await control.sql(
      'INSERT INTO scope_roles (id, user_id, scope_type, scope_id, role) VALUES ($1, $2, $3, $4, $5)',
      [
        makeId('scopeRole'),
        account.userId,
        'team',
        world.ids.awayTeam,
        'scorekeeper'
      ]
    )
  }
  return world
}

/**
 * Runs `body` once per toolbar layout of the surface's browser, set first
 * through the phone's settings and keyed by the layout read back, and puts
 * the phone's own layout back afterwards.
 */
async function eachLayout(
  ctx: HarnessContext,
  m: any,
  body: (layout: ToolbarLayout) => Promise<void>
): Promise<void> {
  const { platform, appId } = browserAppOf(ctx.surface)
  let original: ToolbarLayout | undefined
  let failed = false
  try {
    for (const wanted of TOOLBAR_LAYOUTS[platform]) {
      const set = await setToolbarLayout(m, platform, wanted)
      original ??= set.found
      await m.launchApp({ appId, stopApp: false })
      await body(set.now)
    }
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (original != null) {
      await setToolbarLayout(m, platform, original).catch((error: unknown) => {
        if (!failed) throw error
        ctx.degrade(`the toolbar layout was not put back: ${String(error)}`)
      })
      await m.launchApp({ appId, stopApp: false })
    }
  }
}

async function bottomStrip(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const { platform, appId } = browserAppOf(ctx.surface)
  const ios = platform === 'ios'
  const m = await ctx.attach('phone', { platform, appId })
  try {
    await eachLayout(ctx, m, async layout => {
      await stripIn(ctx, m, control, layout, ios)
    })
  } finally {
    await m.setOrientation({ orientation: 'PORTRAIT' })
    await m.openLink({ link: origin, browser: true })
  }
}

/** The reset notice sits in the strip above the toolbar, in one layout. */
async function stripIn(
  ctx: HarnessContext,
  m: any,
  control: StackControl,
  layout: ToolbarLayout,
  ios: boolean
): Promise<void> {
  const origin = ctx.stack.origin
  // A phone browser held sideways is covered until it is turned upright
  // (RotateToPortrait, E2), so the toolbar is read in portrait only.
  const orientation = 'PORTRAIT'
  // Unknown until the first swipe on Chrome; Safari folds by its own menu.
  let folds: boolean | undefined = ios ? true : undefined
  for (const state of ['expanded', 'collapsed', 'expanded-again']) {
    if (state !== 'expanded' && folds === false) continue
    const world = await swapWorld(ctx, control)
    const run = randomUUID()
    const fresh = freshReading(probeControl(control), run)
    await m.setOrientation({ orientation: 'PORTRAIT' })
    await clearSignInLimits(ctx)
    await signInOnPhone(m, world.accounts.scorekeeper, origin, ios)
    await m.openLink({
      link: `${origin}/viewportProbe/scoring.html?run=${run}&game=${world.ids.game}`,
      browser: true
    })
    await m.setOrientation({ orientation })
    const turned = (r: Reading): boolean => r.small > r.width
    const expanded = await fresh('scoring', turned)
    const peer = await remotePitch(ctx, world)
    try {
      await peer.pitch()
      await fresh(
        'scoring',
        r => turned(r) && (r.log != null || (r.logBand?.height ?? 0) < 64)
      )
      if (state !== 'expanded') {
        await m.swipe({ start: '50%,65%', end: '50%,25%' })
        if (
          ios &&
          (await fresh('scoring', turned)).bottom <= expanded.bottom + 8
        ) {
          await hideSafariToolbar(m)
        }
        if (
          !ios &&
          !(await chromeFolded(
            async () => await fresh('scoring', turned),
            expanded
          ))
        ) {
          folds = false
          await ctx.checkpoint(
            `${layout}-chrome-toolbar-stays`,
            { golden: await phoneGolden(m) },
            m
          )
          writeFileSync(
            ctx.artifact(`${layout}-chrome-toolbar-stays.json`),
            JSON.stringify(
              {
                folded: false,
                expanded,
                afterSwipe: await fresh('scoring', turned)
              },
              null,
              2
            )
          )
          continue
        }
        await fresh(
          'scoring',
          r =>
            turned(r) && r.bottom - r.top > expanded.bottom - expanded.top + 8
        )
        if (state === 'expanded-again') {
          for (let i = 0; i < 2; i++)
            await m.swipe({ start: '50%,30%', end: '50%,75%' })
          if (
            ios &&
            (await fresh('scoring', turned)).bottom > expanded.bottom + 8
          )
            await reopenSafariToolbar(m, true, layout)
          await fresh(
            'scoring',
            r =>
              turned(r) &&
              Math.abs(r.bottom - r.top - (expanded.bottom - expanded.top)) <= 2
          )
        }
      }
      const before = await fresh('scoring', turned)
      const key = [layout, state].join('-')
      await ctx.checkpoint(`${key}-field`, { golden: await phoneGolden(m) }, m)
      // Reset from the second scorer so opening menus cannot change the phone toolbar.
      await peer.swap()
      const during = await fresh(
        'scoring',
        r =>
          turned(r) &&
          r.noticeText === RESET_AND_SWAP_REPORT &&
          Math.abs((r.notice?.bottom ?? 0) - (r.root?.bottom ?? -100)) <= 1
      )
      expect(during.deck).deep.equals(before.deck)
      expect(during.logBand).deep.equals(before.logBand)
      expect(during.bottom).closeTo(before.bottom, 1)
      expect(during.notice!.bottom).at.most(during.bottom + 1)
      expect(during.noticeTextBottom!).at.most(
        during.notice!.bottom - during.insets[2] + 1
      )
      await ctx.checkpoint(`${key}-notice`, { golden: await phoneGolden(m) }, m)
      writeFileSync(
        ctx.artifact(key + '-notice.json'),
        JSON.stringify({ layout, before, during }, null, 2)
      )
      await expectSwapped(ctx, world)
    } finally {
      await peer.close()
    }
  }
}

async function aboveToolbar(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const world = await ctx.fixture('coach-game')
  const { platform, appId } = browserAppOf(ctx.surface)
  const ios = platform === 'ios'
  const m = await ctx.attach('phone', { platform, appId })
  const results: Record<
    string,
    { reading: Reading; colours: number[][]; footerRows: number }
  > = {}
  try {
    await eachLayout(ctx, m, async layout => {
      await aboveIn(ctx, m, control, world, layout, ios, results)
    })
  } finally {
    writeFileSync(
      ctx.artifact('toolbar-layout.json'),
      JSON.stringify(results, null, 2) + '\n'
    )
    await m.setOrientation({ orientation: 'PORTRAIT' })
    await m.openLink({ link: origin, browser: true })
  }
}

/** The scoring page above the toolbar as it folds and opens, in one layout. */
async function aboveIn(
  ctx: HarnessContext,
  m: any,
  control: StackControl,
  world: FixtureManifest,
  layout: ToolbarLayout,
  ios: boolean,
  results: Record<
    string,
    { reading: Reading; colours: number[][]; footerRows: number }
  >
): Promise<void> {
  const origin = ctx.stack.origin
  const run = randomUUID()
  // A phone browser held sideways is covered until it is turned upright
  // (RotateToPortrait, E2), so the toolbar is read in portrait only.
  const orientations = ['PORTRAIT']
  const fresh = freshReading(probeControl(control), run)
  let documentId: string | undefined
  // Whether Chrome's toolbar folds on the scoring page, from its swipe.
  let folds: boolean | undefined = ios ? true : undefined
  const game = world.ids.game
  await m.setOrientation({ orientation: 'PORTRAIT' })
  await clearSignInLimits(ctx)
  await signInOnPhone(m, world.accounts.scorekeeper, origin, ios)
  const token = await signInTestAccount(
    origin + '/api/v1',
    world.accounts.coach
  )
  const balls = async (): Promise<number> => {
    const events = await readJson(origin, `/api/v1/games/${game}/events`, {
      headers: { authorization: 'Bearer ' + token }
    })
    return [...JSON.stringify(events).matchAll(/"call":\{"code":"B"/g)].length
  }
  for (const channel of ['scoring', 'reference']) {
    await m.setOrientation({ orientation: 'PORTRAIT' })
    const url = new URL('/viewportProbe/' + channel + '.html', origin)
    url.searchParams.set('run', run)
    url.searchParams.set('game', game)
    await m.openLink({ link: url.toString(), browser: true })
    for (const orientation of orientations) {
      await m.setOrientation({ orientation })
      const portrait = orientation === 'PORTRAIT'
      const turned = (r: Reading): boolean =>
        portrait ? r.small > r.width : r.small < r.width
      const grab = async (
        state: string,
        match: (r: Reading) => boolean = () => true
      ): Promise<Reading> => {
        const r = await fresh(channel, r => turned(r) && match(r))
        const key = [channel, layout, orientation, state].join('-')
        const png = Buffer.from(await m.screenshot())
        const pixels = PNG.sync.read(png)
        const scoringKey = ['scoring', layout, orientation, state].join('-')
        const footerRows =
          channel === 'scoring'
            ? await nativeFooterRows(m, pixels, r)
            : results[scoringKey].footerRows
        const colours = footColours(pixels, footerRows)
        results[key] = { reading: r, colours, footerRows }
        writeFileSync(
          ctx.artifact('toolbar-layout.json'),
          JSON.stringify(results, null, 2) + '\n'
        )
        if (channel === 'scoring') {
          documentId ??= r.documentId
          expect(r.documentId, 'same scoring page across rotation').equals(
            documentId
          )
          const { root, strip, deck } = r
          if (root == null || strip == null || deck == null)
            throw new Error('Missing scoring geometry')
          expect(root.height, 'small viewport').closeTo(r.small, 1)
          expect(strip.bottom, 'strip at root foot').closeTo(root.bottom, 1)
          expect(deck.height, 'whole pitch deck').closeTo(120, 1)
          expect(deck.top).at.least(r.top - 1)
          expect(deck.bottom).at.most(strip.top + 1)
          expect(strip.bottom).at.most(r.bottom + 1)
          expect(r.catcher, 'catcher above controls').at.most(deck.top + 1)
          if (r.log != null) {
            expect(r.log.top).at.least(deck.bottom - 1)
            expect(r.log.bottom).at.most(strip.top + 1)
          }
          expect(r.page).equals(grass)
          if (r.bottom > root.bottom + 2)
            expect(r.exposed, 'revealed field colour').equals(grass)
        } else {
          const actual = results[scoringKey].colours
          for (const [i, rgb] of colours.entries())
            expect(
              actual[i].every((c, j) => Math.abs(rgb[j] - c) <= 16),
              'bottom background matches the same toolbar over grass'
            ).equals(true)
        }
        await ctx.checkpoint(
          [channel, layout, state].join('-'),
          { golden: await phoneGolden(m) },
          m
        )
        return r
      }
      /**
       * Turned sideways, the browser shows the rotate-to-portrait cover
       * and a tap where Ball was does not score; upright again, the
       * same page (no reload) lays out as before and Ball scores.
       */
      const sidewaysCover = async (at: string): Promise<void> => {
        if (at !== 'scoring') return
        const before = await balls()
        await m.setOrientation({ orientation: 'LANDSCAPE_LEFT' })
        await m.assertVisible({ text: COVER, timeout: 15000 })
        await pause(1000)
        await ctx.checkpoint(
          `scoring-${layout}-cover`,
          { expect: [{ text: COVER }], golden: await phoneGolden(m) },
          m
        )
        // Where Ball sits under the cover, and the middle of the
        // screen: each is a touch on the cover.
        await tapViewportBall(m, ios).catch(() => undefined)
        await m.tapOn({ point: '50%,50%' })
        await pause(3000)
        expect(await balls(), 'the cover takes the Ball tap').equals(before)
        await m.setOrientation({ orientation: 'PORTRAIT' })
        await m.assertNotVisible({ text: COVER, timeout: 15000 })
        // grab checks the same document, the deck and the strip, once
        // the toolbar is back to its expanded height.
        await grab(
          'upright-again',
          r =>
            Math.abs(r.bottom - r.top - (expanded.bottom - expanded.top)) <= 2
        )
        await tapViewportBall(m, ios)
        for (
          const until = Date.now() + 20000;
          (await balls()) === before && Date.now() < until;
        )
          await pause(500)
        expect(await balls(), 'Ball scores upright again').equals(before + 1)
      }
      const expanded = await grab('expanded')
      if (channel === 'scoring') {
        const before = await balls()
        await tapViewportBall(m, ios)
        for (
          const until = Date.now() + 20000;
          (await balls()) === before && Date.now() < until;
        )
          await pause(500)
        expect(await balls(), 'one more Ball persisted').equals(before + 1)
      }
      if (folds === false) {
        await sidewaysCover(channel)
        continue
      }
      await m.swipe({ start: '50%,65%', end: '50%,25%' })
      if (ios && (await fresh(channel, turned)).bottom <= expanded.bottom + 8) {
        // A fixed scoring page does not scroll. Safari's own menu
        // can hide its bars on such a page.
        await hideSafariToolbar(m)
      }
      if (
        folds === undefined &&
        !(folds = await chromeFolded(
          async () => await fresh(channel, turned),
          expanded
        ))
      ) {
        // The toolbar stayed: still the expanded layout, recorded as
        // what a swipe leaves on Chrome.
        await grab(
          'swipe-stays-expanded',
          r =>
            Math.abs(r.bottom - r.top - (expanded.bottom - expanded.top)) <= 2
        )
        await sidewaysCover(channel)
        continue
      }
      await grab(
        'collapsed',
        r => r.bottom - r.top > expanded.bottom - expanded.top + 8
      )
      for (let i = 0; i < 2; i++)
        await m.swipe({ start: '50%,30%', end: '50%,75%' })
      if (ios && (await fresh(channel, turned)).bottom > expanded.bottom + 8)
        await reopenSafariToolbar(m, orientation === 'PORTRAIT', layout)
      await grab(
        'expanded-again',
        r => Math.abs(r.bottom - r.top - (expanded.bottom - expanded.top)) <= 2
      )
      await sidewaysCover(channel)
    }
  }
}

/** The phone and, for `bottom-strip`, the second scorer's browser. */
const phone = (device: 'ios-phone' | 'android-phone'): SurfaceNeeds => ({
  devices: [{ role: 'phone', needs: [device, 'gpu'], simulator: 'never' }],
  // The second scorer's scoring page draws in 3D.
  browser: { role: 'peer', needs: ['gpu'] }
})

export default defineHarness({
  id: 'platform/web/scoring-toolbar',
  title: 'Scoring fits above the phone browser toolbar as it folds and opens',
  kind: 'e2e',
  covers: [
    'src/app/field/useFieldSurface.ts',
    'src/app/web/index.html',
    'src/app/field/BaseballScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  // Each scenario runs once per toolbar layout of the surface's browser,
  // set through the phone's settings (`rigs/platform/browserToolbarLayout`).
  surfaces: {
    'web-safari-ios': phone('ios-phone'),
    'web-chrome-android': phone('android-phone')
  },
  services: ['viewport-probe'],
  apps: [],
  secrets: [],
  costUsd: 0,
  // Three Safari layouts, each the old six minutes.
  minutes: 18,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'bottom-strip': bottomStrip,
    'above-toolbar': aboveToolbar
  }
})
