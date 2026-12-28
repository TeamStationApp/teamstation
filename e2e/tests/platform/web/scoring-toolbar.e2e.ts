import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'
import { PNG } from 'pngjs'

import { signInTestAccount } from '../../../../src/test/passwordFixtures'
import type { FaultControl } from '../../../core/dropletStack'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { keyboardOnScreen } from '../../../core/keyboard'
import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl,
  type SurfaceNeeds
} from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { recordScreen } from '../../../core/video'
import type { GoldenOptions } from '../../../core/visual'
import { withCleanups } from '../../../rigs/chat/cleanups'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { browserAppOf, SAFARI, signInOnPhone } from '../../../rigs/mobileWeb'
import {
  addressBarMask,
  eachToolbarLayout,
  type ToolbarLayout
} from '../../../rigs/platform/browserToolbarLayout'
import { leaveRosters } from '../../../rigs/scoring/rosterFooter'
import {
  type Scorer,
  SCORER_ROLE,
  scorerOn,
  textOf,
  until
} from '../../../rigs/scoring/scorerSheets'
import {
  expectSwapped,
  remotePitch,
  RESET_AND_SWAP_REPORT
} from '../../../rigs/scoringLayout'
import { freshReading, type Reading } from '../../../rigs/scoringViewport'
import {
  bandMatchesFoot,
  drawnMenu,
  foldSafariToolbar,
  footColours,
  grassRows,
  hideSafariToolbar,
  nativeFooterRows,
  reopenSafariToolbar,
  requireStagedProbe,
  safariToolbarShown,
  tapViewportBall
} from '../../../rigs/scoringViewportPhone'
import { tapPoint } from '../../../rigs/tapPoint'
import {
  beginRoster,
  menuRosters,
  pageBack,
  press,
  type Roster,
  shown,
  tapPlayer
} from '../../scoring/roster-edit/player-settings.e2e'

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

/** Counts the Balls the stack holds for `game`, as `account` reads them. */
async function ballCounter(
  origin: string,
  game: string,
  account: FixtureAccount
): Promise<() => Promise<number>> {
  const token = await signInTestAccount(origin + '/api/v1', account)
  return async () => {
    const events = await readJson(origin, `/api/v1/games/${game}/events`, {
      headers: { authorization: 'Bearer ' + token }
    })
    return [...JSON.stringify(events).matchAll(/"call":\{"code":"B"/g)].length
  }
}

/** Runs `body` in each toolbar layout of the surface's browser, or in `layouts`. */
async function eachLayout(
  ctx: HarnessContext,
  m: any,
  body: (layout: ToolbarLayout) => Promise<void>,
  layouts?: ToolbarLayout[]
): Promise<void> {
  const evidence = (name: string, data: string | Buffer): void => {
    writeFileSync(ctx.artifact(name), data)
  }
  await eachToolbarLayout(
    m,
    { ...browserAppOf(ctx.surface), evidence, layouts },
    body
  )
}

/** Turns the phone upright and leaves the probe's page, each on its own. */
const leavePage = (m: any, origin: string): Array<() => Promise<void>> => [
  async () => await m.setOrientation({ orientation: 'PORTRAIT' }),
  async () => await m.openLink({ link: origin, browser: true })
]

async function bottomStrip(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const { platform, appId } = browserAppOf(ctx.surface)
  const ios = platform === 'ios'
  const m = await ctx.attach('phone', { platform, appId })
  await withCleanups(
    async () => {
      await eachLayout(ctx, m, async layout => {
        await stripIn(ctx, m, control, layout, ios)
      })
    },
    leavePage(m, origin)
  )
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
        if (ios)
          await foldSafariToolbar(
            m,
            async () => await fresh('scoring', turned),
            expanded.bottom
          )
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

/** What `above-toolbar` keeps of each state. */
interface AboveState {
  reading: Reading
  colours: number[][]
  footerRows: number
  /** Where the phone draws the menu's button, with Top's toolbar hidden. */
  drawn?: { y: number; expected: number }
}

async function aboveToolbar(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const world = await ctx.fixture('coach-game')
  const { platform, appId } = browserAppOf(ctx.surface)
  const ios = platform === 'ios'
  const m = await ctx.attach('phone', { platform, appId })
  const results: Record<string, AboveState> = {}
  await withCleanups(async () => {
    await eachLayout(ctx, m, async layout => {
      await aboveIn(ctx, m, control, world, layout, ios, results)
    })
  }, [
    () => {
      writeFileSync(
        ctx.artifact('toolbar-layout.json'),
        JSON.stringify(results, null, 2) + '\n'
      )
    },
    ...leavePage(m, origin)
  ])
}

/** The scoring page above the toolbar as it folds and opens, in one layout. */
async function aboveIn(
  ctx: HarnessContext,
  m: any,
  control: StackControl,
  world: FixtureManifest,
  layout: ToolbarLayout,
  ios: boolean,
  results: Record<string, AboveState>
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
  const balls = await ballCounter(origin, game, world.accounts.coach)
  for (const channel of ['scoring', 'reference']) {
    await m.setOrientation({ orientation: 'PORTRAIT' })
    // Once turned sideways and back, Safari on iOS 27 folds its toolbar on a
    // swipe but no longer tells any page of the new height, until it starts
    // again. The cover's turn is behind the reference page and later layouts.
    if (ios) await m.launchApp({ appId: SAFARI, stopApp: true })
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
        const drawn =
          channel === 'scoring' && layout === 'top' && state === 'collapsed'
            ? await drawnMenu(m, r)
            : undefined
        results[key] = { reading: r, colours, footerRows, drawn }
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
          expect(root.top, 'scorer at the visible top').closeTo(0, 1)
          if (drawn != null)
            expect(drawn.y, 'menu button drawn in its place').closeTo(
              drawn.expected,
              2
            )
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
        const name = [channel, layout, state].join('-')
        await ctx.checkpoint(name, { golden: await phoneGolden(m) }, m)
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
        // No golden: sideways, Safari draws a row of the phone's open tabs
        // above the page, which no two phones share.
        await ctx.checkpoint(
          `scoring-${layout}-cover`,
          { expect: [{ text: COVER }] },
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
      if (ios)
        await foldSafariToolbar(
          m,
          async () => await fresh(channel, turned),
          expanded.bottom
        )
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

type FreshReading = ReturnType<typeof freshReading>

/** Whether the page has more room than with Safari's toolbar shown. */
const toolbarHidden = (r: Reading): boolean => r.bottom - r.top > r.small + 8

/** The scoring page once two readings in a row that match have all in one place. */
async function restingReading(
  fresh: FreshReading,
  match: (r: Reading) => boolean
): Promise<Reading> {
  const places = (r: Reading): string =>
    JSON.stringify([
      r.top,
      r.bottom,
      r.scrollY,
      r.root,
      r.menu,
      r.deck,
      r.layers
    ])
  let last = await fresh('scoring', match)
  for (let look = 0; look < 10; look++) {
    const next = await fresh('scoring', match)
    if (places(next) === places(last)) return next
    last = next
  }
  throw new Error('The scoring page did not come to rest')
}

/** A reading of the scoring page, with where the phone draws its menu button. */
interface Placed {
  reading: Reading
  drawn: { y: number; expected: number }
}

/** The page is in its place under Top's hidden toolbar, as read and as drawn. */
function expectInPlace({ reading, drawn }: Placed): void {
  expect(reading.root?.top, 'scorer at the visible top').closeTo(0, 1)
  expect(drawn.y, 'menu button drawn in its place').closeTo(drawn.expected, 2)
}

function expectNoDrift(reading: Reading): void {
  expect(reading.rootDrift, 'scorer in place in every frame').at.most(1)
}

/** The buttons kept their place in the scorer while it was last carried. */
function expectDeckHeld({ deckPlaces }: Reading, when: string): void {
  if (deckPlaces == null)
    throw new Error(`No carry of the scorer was seen ${when}`)
  expect(
    deckPlaces.greatest - deckPlaces.least,
    `the buttons in place in every frame ${when}`
  ).at.most(1)
}

/** Films `body`. The moves have no other proof, so a phone that refuses is Blocked. */
async function filmed(
  ctx: HarnessContext,
  m: any,
  name: string,
  body: () => Promise<void>
): Promise<void> {
  let began = false
  try {
    await recordScreen(m, ctx.runDir, name, async () => {
      began = true
      await body()
    })
  } catch (error) {
    if (began) throw error
    throw new BlockedError(
      `the phone did not record its screen: ${String(error)}`,
      { cause: error }
    )
  }
}

/** Waits for the stack to hold `expected` Balls, and no other number after that. */
async function expectBalls(
  balls: () => Promise<number>,
  expected: number,
  what: string
): Promise<void> {
  await until(balls, count => count === expected, what)
  await pause(2000)
  expect(await balls(), what).equals(expected)
}

/** Holds Undo until the scoring history opens above it. */
async function openHistory(s: Scorer): Promise<void> {
  const undo = (await s.nodes()).find(
    node => textOf(node)?.startsWith('Undo ') === true && node.bounds != null
  )?.bounds
  if (undo == null) throw new Error('There is no Undo to hold')
  await s.m.tapOnPoint({
    ...tapPoint({
      x: undo.x + undo.width / 2,
      y: undo.y + undo.height / 2
    }),
    duration: 2200
  })
}

/** Opens the scoring page with the probe on it, in a Safari started again. */
async function openProbe(
  m: any,
  origin: string,
  run: string,
  game: string,
  /** On the game's page, before scoring has read anything of it. */
  cold = false
): Promise<void> {
  await m.launchApp({ appId: SAFARI, stopApp: true })
  await m.openLink({
    link:
      `${origin}/viewportProbe/scoring.html?run=${run}&game=${game}` +
      (cold ? '&cold=1' : ''),
    browser: true
  })
}

/** A checkpoint without a reference, whose picture is kept with the run. */
async function pictured(
  ctx: HarnessContext,
  m: any,
  name: string
): Promise<void> {
  await ctx.checkpoint(name, {}, m)
  writeFileSync(ctx.artifact(`${name}.png`), Buffer.from(await m.screenshot()))
}

/** How far a menu's foot stands above the deck, whatever the toolbar does. */
const MENU_ABOVE_DECK = 8

/** The menu that was open last kept its place in every frame it was open. */
function expectMenuHeld(reading: Reading, when: string): void {
  const { menuGaps, submenuDrift } = reading
  expect(menuGaps?.least, `least space under the menu ${when}`).closeTo(
    MENU_ABOVE_DECK,
    1
  )
  expect(menuGaps?.greatest, `greatest space under the menu ${when}`).closeTo(
    MENU_ABOVE_DECK,
    1
  )
  expect(submenuDrift, `the bases beside their row ${when}`).at.most(2)
}

/**
 * The scoring page as Safari's Top toolbar hides and shows, filmed: where it
 * is drawn, the band above it, a Ball, the menus and the history over it. The
 * film alone shows the scorer's motion against Safari's slide: the page cannot
 * see that slide, so nothing here asserts it.
 */
async function topHidden(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const world = await ctx.fixture('coach-game')
  const game = world.ids.game
  const { platform, appId } = browserAppOf(ctx.surface)
  const m = await ctx.attach('phone', { platform, appId })
  const s = scorerOn(m, ctx.surface, origin, ctx.artifact)
  const run = randomUUID()
  const fresh = freshReading(probeControl(control), run)
  const states: Record<string, unknown> = {}

  const place = async (
    name: string,
    match: (r: Reading) => boolean
  ): Promise<Placed> => {
    const reading = await restingReading(fresh, match)
    const placed = { reading, drawn: await drawnMenu(m, reading) }
    states[name] = placed
    return placed
  }
  const body = async (): Promise<void> => {
    await clearSignInLimits(ctx)
    await signInOnPhone(m, world.accounts.scorekeeper, origin, true)
    const balls = await ballCounter(origin, game, world.accounts.coach)
    await openProbe(m, origin, run, game)
    await s.shown('^Open scoring menu$', 60000)
    const shownFirst = await place('shown', r => !toolbarHidden(r))

    await filmed(ctx, m, 'top-toolbar-hides-and-shows', async () => {
      await pause(1000)
      await hideSafariToolbar(m)
      await pause(3000)
      const hidden = await place('hidden', toolbarHidden)
      const { reading, drawn } = hidden
      const pixels = PNG.sync.read(Buffer.from(await m.screenshot()))
      const pageTop = drawn.y - (reading.menu?.top ?? 0)
      const foot = footColours(pixels, grassRows(pixels, reading))
      const band = (pageTop * pixels.width) / reading.width
      states.band = { rows: band, foot }
      await pictured(ctx, m, 'top-hidden')
      expectInPlace(hidden)
      expect(
        bandMatchesFoot(pixels, band, foot),
        'the band above the page is the grass below it'
      ).equals(true)

      const before = await balls()
      await tapViewportBall(m, true)
      await expectBalls(balls, before + 1, 'one more Ball on the stack')
      states.balls = { before, after: await balls() }

      // On the field near its top, above every menu and beside the pill.
      const away = tapPoint({ x: reading.width / 2, y: pageTop + 48 })
      /** Opens a layer, keeps its picture and its places, and closes it. */
      const layer = async (
        name: string,
        last: string,
        open: () => Promise<void>
      ): Promise<Required<Pick<Reading, 'layers' | 'deck'>>> => {
        await open()
        const { layers, deck } = await restingReading(
          fresh,
          r => toolbarHidden(r) && r.layers?.[last] != null
        )
        states[name] = { layers, deck }
        await pictured(ctx, m, name)
        await m.tapOnPoint(away)
        await fresh(
          'scoring',
          r =>
            r.layers?.more == null &&
            r.layers?.outcomes == null &&
            r.layers?.history == null
        )
        if (layers == null || deck == null)
          throw new Error(`The reading of ${name} has no layers or no deck`)
        return { layers, deck }
      }

      const more = await layer(
        'top-hidden-more-menu',
        'basePanel',
        async () => {
          await s.tap('More')
          await s.tap('Put Batter on Base')
        }
      )
      expect(more.layers.more?.top, 'More below the pill').at.least(0)
      expect(
        more.deck.top - (more.layers.more?.bottom ?? NaN),
        'More just above the deck'
      ).closeTo(MENU_ABOVE_DECK, 1)
      expect(
        more.layers.basePanel?.top,
        'the bases beside Put Batter on Base'
      ).closeTo(more.layers.baseRow?.top ?? NaN, 2)

      const outcome = await layer(
        'top-hidden-outcome-menu',
        'outPanel',
        async () => {
          await s.tap('Swing in Play')
          await s.tap('Batter Out')
        }
      )
      const { outcomes, outRow, outPanel } = outcome.layers
      if (outcomes == null || outRow == null || outPanel == null)
        throw new Error('The outcome menu was not read whole')
      expect(outcomes.top, 'outcomes below the pill').at.least(0)
      expect(
        outcome.deck.top - outcomes.bottom,
        'outcomes just above the deck'
      ).closeTo(MENU_ABOVE_DECK, 1)
      // Beside its row, or as low as it goes: 8 px above the deck.
      if (Math.abs(outPanel.top - outRow.top) > 2)
        expect(
          outcome.deck.top - outPanel.bottom,
          'the outs beside Batter Out, or just above the deck'
        ).closeTo(8, 2)

      const { layers } = await layer(
        'top-hidden-history',
        'history',
        async () => {
          await openHistory(s)
        }
      )
      expect(
        (layers.undo?.top ?? NaN) - (layers.history?.bottom ?? NaN),
        'the history just above Undo'
      ).within(-1, 12)

      await reopenSafariToolbar(m, true, 'top')
      await pause(3000)
      const again = await place('shown-again', r => !toolbarHidden(r))
      await pictured(ctx, m, 'top-shown-again')
      expect(again.reading.root?.top, 'scorer back at the top').closeTo(0, 1)
      expect(again.drawn.y, 'menu button back in its place').closeTo(
        shownFirst.drawn.y,
        1
      )
      expect(again.reading.documentId, 'the same page throughout').equals(
        shownFirst.reading.documentId
      )
      expectNoDrift(again.reading)

      // More and its bases open as the toolbar hides, and as it shows. Safari's
      // own menu, which hides it, may close them: what was measured until then
      // stays in the reading, and they are opened again for the show.
      const openBases = async (): Promise<void> => {
        const { layers } = await fresh('scoring', () => true)
        if (layers?.more == null) await s.tap('More')
        if (layers?.basePanel == null) await s.tap('Put Batter on Base')
        await fresh('scoring', r => r.layers?.basePanel != null)
      }
      /** Reads the menus at rest, and whether they stayed open until then. */
      const held = async (
        name: string,
        match: (r: Reading) => boolean
      ): Promise<Reading> => {
        const at = await restingReading(fresh, match)
        const { menuGaps, submenuDrift, deckPlaces, layers, deck } = at
        const stayedOpen = layers?.basePanel != null
        states[name] = {
          menuGaps,
          submenuDrift,
          deckPlaces,
          stayedOpen,
          layers,
          deck
        }
        return at
      }
      await openBases()
      await hideSafariToolbar(m)
      await pause(3000)
      const hiding = await held('menu-as-toolbar-hides', toolbarHidden)
      await openBases()
      await reopenSafariToolbar(m, true, 'top')
      await pause(3000)
      const showing = await held(
        'menu-as-toolbar-shows',
        r => !toolbarHidden(r)
      )
      if (showing.layers?.more != null) {
        await m.tapOnPoint(away)
        await fresh('scoring', r => r.layers?.more == null)
      }
      await pause(1500)
      // Judged last, so that a run that fails has its whole film.
      expectDeckHeld(reading, 'as the toolbar hides')
      expectDeckHeld(again.reading, 'as the toolbar shows')
      expectDeckHeld(hiding, 'as the toolbar hides under a menu')
      expectDeckHeld(showing, 'as the toolbar shows under a menu')
      expectMenuHeld(hiding, 'as the toolbar hides')
      expectMenuHeld(showing, 'as the toolbar shows')
    })
  }
  await withCleanups(async () => {
    await eachLayout(ctx, m, body, ['top'])
  }, [
    () => {
      writeFileSync(
        ctx.artifact('top-hidden.json'),
        JSON.stringify(states, null, 2) + '\n'
      )
    },
    ...leavePage(m, origin)
  ])
}

/**
 * More just above the deck with the toolbar hidden, in each of Safari's
 * layouts. Every picture and reading is taken before any is judged, so a run
 * that fails still shows all three.
 */
async function hiddenMenu(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const world = await ctx.fixture('coach-game')
  const { platform, appId } = browserAppOf(ctx.surface)
  const m = await ctx.attach('phone', { platform, appId })
  const s = scorerOn(m, ctx.surface, origin, ctx.artifact)
  const layouts: ToolbarLayout[] = ['top', 'bottom', 'compact']
  const gaps: Partial<Record<ToolbarLayout, number>> = {}
  const states: Record<string, unknown> = {}

  const body = async (layout: ToolbarLayout): Promise<void> => {
    const run = randomUUID()
    const fresh = freshReading(probeControl(control), run)
    await clearSignInLimits(ctx)
    await signInOnPhone(m, world.accounts.scorekeeper, origin, true)
    await openProbe(m, origin, run, world.ids.game)
    await s.shown('^Open scoring menu$', 60000)
    await hideSafariToolbar(m)
    await restingReading(fresh, toolbarHidden)
    await s.tap('More')
    const { layers, deck, root, top, bottom } = await restingReading(
      fresh,
      r => toolbarHidden(r) && r.layers?.more != null
    )
    if (layers?.more == null || deck == null)
      throw new Error(`The reading in ${layout} has no menu or no deck`)
    const gap = deck.top - layers.more.bottom
    gaps[layout] = gap
    states[layout] = { gap, more: layers.more, deck, root, top, bottom }
    await pictured(ctx, m, `hidden-menu-${layout}`)
    // On the clear layer round the menu, above it.
    await m.tapOn({ point: '50%,20%' })
    await fresh('scoring', r => r.layers?.more == null)
  }
  await withCleanups(async () => {
    await eachLayout(ctx, m, body, layouts)
  }, [
    () => {
      writeFileSync(
        ctx.artifact('hidden-menu.json'),
        JSON.stringify(states, null, 2) + '\n'
      )
    },
    ...leavePage(m, origin)
  ])
  const off = layouts.filter(
    layout => !(Math.abs((gaps[layout] ?? NaN) - MENU_ABOVE_DECK) <= 1)
  )
  expect(
    off,
    `More ${MENU_ABOVE_DECK} px above the deck, against ${JSON.stringify(gaps)}`
  ).deep.equals([])
}

/** The roster world's scorer, signed in: once more when Safari lost a tap on the form. */
async function signedInRoster(ctx: HarnessContext): Promise<Roster> {
  try {
    return await beginRoster(ctx)
  } catch (error) {
    if (error instanceof BlockedError) throw error
    await pause(3000)
    return await beginRoster(ctx)
  }
}

/**
 * Back from a player's settings to the scorer. With Top's toolbar hidden the
 * page's Back lies under Safari's address pill, and a tap there only brings
 * the toolbar back: Back is tapped again once it has.
 */
async function leaveSettings(roster: Roster): Promise<void> {
  const { s } = roster
  for (let tap = 0; tap < 2; tap++) {
    if ((await s.find('JERSEY NUMBER')) == null) break
    await pageBack(s)
    await pause(2000)
  }
  await shown(roster, 'Tap player to edit.')
  await leaveRosters(s.m)
  await s.shown('^Open scoring menu$', 20000)
}

/**
 * The scorer keeps to the visible top under Top's hidden toolbar as it is
 * left, opened and covered by a player's settings, and after the keyboard
 * of a scoring sheet, filmed. One page throughout: a new one would forget
 * the drift it measured.
 */
async function topHiddenVisits(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const roster = await signedInRoster(ctx)
  const { s, game, world } = roster
  const { m } = s
  const run = randomUUID()
  const fresh = freshReading(probeControl(control), run)
  const states: Record<string, unknown> = {}

  const place = async (name: string): Promise<Placed> => {
    const reading = await restingReading(fresh, toolbarHidden)
    const placed = { reading, drawn: await drawnMenu(m, reading) }
    states[name] = placed
    expectInPlace(placed)
    return placed
  }
  /** The scorer at rest with the toolbar hidden, again if Safari brought it back. */
  const hiddenPlace = async (name: string): Promise<Placed> => {
    if (!toolbarHidden(await fresh('scoring', () => true)))
      await hideSafariToolbar(m)
    return await place(name)
  }
  /** Opens scoring from the game's page. */
  const openFullScoring = async (): Promise<void> => {
    if ((await s.find('Full game scoring')) == null) await s.tap('Score')
    await s.shown('^Full game scoring$', 20000)
    await pause(1200)
    await s.tap('Full game scoring')
    await s.shown('^Open scoring menu$', 60000)
  }
  const body = async (): Promise<void> => {
    const balls = await ballCounter(origin, game, world.accounts.scorer)
    await openProbe(m, origin, run, game, true)
    await s.shown('^Score$', 60000)
    await hideSafariToolbar(m)
    await pause(1500)
    await filmed(ctx, m, 'top-hidden-loading', async () => {
      await pause(1000)
      await openFullScoring()
      await pause(3000)
    })
    const first = await hiddenPlace('scoring')

    await filmed(ctx, m, 'top-hidden-open-leave-push', async () => {
      await pause(1000)
      await s.menu('Exit Current Game')
      await s.shown('^(Score|Full game scoring)$', 30000)
      await pause(2000)
      if (await safariToolbarShown(m)) {
        await hideSafariToolbar(m)
        await pause(1500)
      }
      await pictured(ctx, m, 'top-hidden-game-page')
      await openFullScoring()
      await pause(2000)
      expect(
        toolbarHidden(await fresh('scoring', () => true)),
        'the toolbar is still hidden as scoring opens'
      ).equals(true)
      await place('opened-again')

      await menuRosters(roster)
      await press(roster, 'Roster')
      await tapPlayer(roster, 'Mookie Betts')
      await shown(roster, 'JERSEY NUMBER')
      await pause(1500)
      await pictured(ctx, m, 'top-hidden-player-settings')
      await leaveSettings(roster)
      await pause(1500)
    })
    const visited = await hiddenPlace('after-visits')
    expect(visited.reading.documentId, 'the same page throughout').equals(
      first.reading.documentId
    )
    expectNoDrift(visited.reading)

    const before = await balls()
    await tapViewportBall(m, true)
    await expectBalls(balls, before + 1, 'one more Ball on the stack')
    const held = await hiddenPlace('before-keyboard')
    await filmed(ctx, m, 'top-hidden-keyboard', async () => {
      await openHistory(s)
      await pause(1000)
      await s.tapStarts('Tag event: ')
      await s.shown('^New tag$', 15000)
      await typeIntoField(m, { id: 'New tag', name: 'New tag' }, 'wow')
      await pictured(ctx, m, 'top-hidden-keyboard-up')
      // The keyboard's return key sends the field, which saves the tag.
      await m.pressKey({ key: 'Enter' })
      await pause(500)
      if ((await s.find('Save tag')) != null) await s.tap('Save tag')
      await s.gone('New tag')
      await until(
        async () => keyboardOnScreen(await m.hierarchy()),
        up => !up,
        'the keyboard to close'
      )
      await pause(2000)
    })
    const { plays, currentPlay } = await roster.book()
    expect(
      JSON.stringify([plays, currentPlay]),
      'the tag is on the stack'
    ).contains('"wow"')
    // Not hidden again first: the keyboard itself must leave the page in place.
    const after = await place('after-keyboard')
    expect(
      after.reading.scrollY,
      'the scroll from before the keyboard'
    ).closeTo(held.reading.scrollY ?? NaN, 1)
    await s.tapStarts('Undo ')
    await expectBalls(balls, before, 'Undo takes back one pitch')
  }
  await withCleanups(async () => {
    await eachLayout(ctx, m, body, ['top'])
  }, [
    () => {
      writeFileSync(
        ctx.artifact('top-hidden-visits.json'),
        JSON.stringify(states, null, 2) + '\n'
      )
    },
    ...leavePage(m, origin)
  ])
}

/** The phone and, for `bottom-strip`, the second scorer's browser. */
const phone = (device: 'ios-phone' | 'android-phone'): SurfaceNeeds => ({
  devices: [{ role: SCORER_ROLE, needs: [device, 'gpu'], simulator: 'never' }],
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
    'src/app/field/BaseballScreen.tsx',
    'src/app/scoring/MoreMenu.tsx',
    'src/app/scoring/moreMenuProps.ts',
    'src/app/scoring/OutcomePicker.tsx',
    'src/app/scoring/scoringMenuAnchor.ts',
    'src/app/scoring/ScoringMenuPanel.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-game', 'roster-edit'],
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
  // The whole row took about 25 minutes over Safari's three layouts, as
  // measured; 35 leaves room.
  minutes: 35,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'bottom-strip': bottomStrip,
    'above-toolbar': aboveToolbar,
    'top-hidden': topHidden,
    'top-hidden-visits': topHiddenVisits,
    'hidden-menu': hiddenMenu
  },
  // Only Safari on an iPhone hides its toolbar on this page.
  scenarioOn: {
    'top-hidden': ['web-safari-ios'],
    'top-hidden-visits': ['web-safari-ios'],
    'hidden-menu': ['web-safari-ios']
  }
})
