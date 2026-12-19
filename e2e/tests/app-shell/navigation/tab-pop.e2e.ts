import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { navTabCss } from '../../../rigs/app/navTab'
import { verifyWebTransparency } from '../../../rigs/app/tabBarContrast'
import { verifyWebTabLabels } from '../../../rigs/app/tabBarLayout'
import {
  BACK,
  bodyText,
  fill,
  FORWARD,
  labeled,
  navigationWindow,
  note,
  type Page,
  pathOf,
  settle,
  tapText,
  tapTopCss
} from '../../../rigs/app-shell/stackWeb'

/**
 * The tab bar pops a tab's stack to its root, and switching tabs keeps each
 * tab's stack, in a phone-sized touch window (402 by 874) signed in as the
 * `stack-transitions` world's reader. Each tab is taken deep (a team, its
 * game, its player), and its own tab brings it back to the root with no
 * Back; a tab left deep is deep again on return. The capsule's five tabs
 * keep their labels and selected states, a drag across it lands on the tab
 * it ends on (or the one it started on, released outside), and a scroll
 * compacts it and an upward one restores it; its materials follow the
 * reduced-transparency preference. Changes nothing.
 */

const LOG = 'navbar-pop.log'
const TABS = ['home', 'videos', 'schedule', 'search', 'chat'] as const
type Tab = (typeof TABS)[number]

const tabCss = (id: Tab): string => navTabCss(id)

interface Tour {
  ctx: HarnessContext
  world: FixtureManifest
  session: Awaited<ReturnType<typeof navigationWindow>>
  page: Page
}

/** The world, and its reader on Home. */
async function start(ctx: HarnessContext): Promise<Tour> {
  const world = await ctx.fixture('stack-transitions')
  const session = await navigationWindow(ctx, world.ids.readerRole)
  const tour = { ctx, world, session, page: session.page }
  await session.m.openLink({ link: `${ctx.stack.origin.replace(/\/+$/, '')}/` })
  await settle(tour.page, 'Your Home')
  await settle(tour.page, world.ids.teamAName)
  return tour
}

/** From a game row: the home team, its Team pill, its player. */
async function openPlayerFromGame({
  world,
  session,
  page
}: Tour): Promise<void> {
  const { ids } = world
  await tapTopCss(
    session,
    `[aria-label="${ids.visitorsName}"], [aria-label*="${ids.visitorsName}"]`
  )
  await settle(page, ids.teamAName)
  await tapTopCss(session, `[role="link"][aria-label="${ids.teamAName}"]`)
  await settle(page, ids.teamAName)
  await tapTopCss(session, '[aria-label="Team sections"] [aria-label="Team"]')
  await tapText(session, ids.playerName)
  await settle(page, ids.playerName)
}

/** Home's team, its Schedule pill, then its player by way of the game. */
async function deepFromHome(tour: Tour): Promise<void> {
  const { ids } = tour.world
  await tapTopCss(
    tour.session,
    `[role="button"][aria-label^="${ids.teamAName}"]`
  )
  await settle(tour.page, ids.teamAName)
  await tapTopCss(
    tour.session,
    '[aria-label="Team sections"] [aria-label="Schedule"]'
  )
  await settle(tour.page, ids.visitorsName)
  await openPlayerFromGame(tour)
}

/** The tab's own press pops its stack: the root's path and no Back. */
async function popped(
  tour: Tour,
  tab: Tab,
  pathname: string,
  text: string
): Promise<void> {
  await tapTopCss(tour.session, tabCss(tab))
  await settle(tour.page, text)
  const path = await pathOf(tour.page)
  note(tour.ctx, LOG, `${tab} pathname ${path}`)
  expect(path, `${tab} pops to its root`).equals(pathname)
  expect(await labeled(tour.page, 'Back'), `${tab} root has no Back`).equals(
    false
  )
  await tour.ctx.checkpoint(`${tab}-root`, { expect: [{ text }] })
}

/** Real pointer input, so the pan recognizer competes with the tab press. */
async function verifyCapsule({ session, page }: Tour): Promise<void> {
  const { m } = session
  const selected = async (id: Tab): Promise<void> => {
    await page.waitForSelector(tabCss(id) + '[aria-selected="true"]')
  }
  for (const id of TABS) {
    const text = await page.$eval(tabCss(id), el => el.textContent)
    expect(
      text?.toLowerCase().includes(id) === true,
      id + ' has a visible label'
    ).equals(true)
    await m.tapOn({ css: tabCss(id) })
    await selected(id)
    if (id === 'schedule') await verifyWebTabLabels(page)
  }
  const slot = async (
    id: Tab
  ): Promise<{ x: number; top: number; height: number }> =>
    await page.$eval(tabCss(id), el => {
      const { left, top, width, height } = el.getBoundingClientRect()
      return { x: left + width / 2, top, height }
    })
  for (const [offset, target] of [
    [0.5, 'search'],
    [-0.5, 'search'],
    [-1.1, 'home']
  ] as const) {
    await m.tapOn({ css: tabCss('home') })
    await selected('home')
    const home = await slot('home')
    const search = await slot('search')
    await m.dragAndDrop({
      from: {
        point: `${Math.round(home.x)},${Math.round(home.top + home.height / 2)}`
      },
      to: {
        point: `${Math.round(search.x)},${Math.round(search.top + search.height * offset)}`
      },
      holdDuration: 40,
      duration: 320
    })
    await selected(target)
    expect(
      await page.$eval(tabCss('search'), el => el.getAttribute('aria-selected'))
    ).equals(String(target === 'search'))
  }
  const homeTab = tabCss('home')
  const home = await slot('home')
  // A single downward gesture from the top must compact even if it reaches the end.
  await m.scroll({ direction: 'DOWN' })
  await page.waitForFunction(
    (sel: string, full: number) => {
      const button = document.querySelector<HTMLElement>(sel)
      return (
        button != null &&
        !button.innerText.includes('Home') &&
        button.getBoundingClientRect().height < full - 3
      )
    },
    { polling: 50, timeout: 15000 },
    homeTab,
    home.height
  )
  await m.scroll({ direction: 'UP' })
  await m.scroll({ direction: 'UP' })
  await page.waitForFunction(
    (sel: string) => {
      const button = document.querySelector<HTMLElement>(sel)
      return button instanceof HTMLElement && button.innerText.includes('Home')
    },
    { polling: 50, timeout: 15000 },
    homeTab
  )
}

export default defineHarness({
  id: 'app-shell/navigation/tab-pop',
  title:
    'A tab pops its stack to the root, switching tabs keeps each stack, and the web capsule takes taps, drags and scrolls',
  kind: 'e2e',
  covers: [
    'src/app/navigation/tabPress.ts',
    'src/app/navigation/history.ts',
    'src/app/navigation/StackNavigator.tsx',
    'src/app/components/AppNav.tsx',
    'src/app/components/AppNavCapsule.tsx',
    'src/app/components/tabBarModel.ts'
  ],
  stack: 'isolated',
  fixtures: ['stack-transitions'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pop-to-root': async ctx => {
      const tour = await start(ctx)
      const { ids } = tour.world
      const { page, session } = tour
      try {
        await deepFromHome(tour)
        await popped(tour, 'home', '/', 'Your Home')
        // Back from the popped root does not bring the cleared player back.
        await session.m.evalBrowserScript(BACK)
        await page
          .waitForNetworkIdle({ idleTime: 150, timeout: 10000 })
          .catch(() => undefined)
        const text = await bodyText(page)
        expect(text.includes(ids.playerShort), 'the player is cleared').equals(
          false
        )
        expect(text.includes(ids.teamAName), 'the team is cleared').equals(
          false
        )
        note(ctx, LOG, 'home back left the cleared player')
        await session.m.evalBrowserScript(FORWARD)
        await settle(page, 'Your Home')

        await tapTopCss(session, tabCss('videos'))
        await settle(page, 'Game videos')
        await openPlayerFromGame(tour)
        await popped(tour, 'videos', '/videos', 'Game videos')

        await tapTopCss(session, tabCss('schedule'))
        await settle(page, 'Schedule')
        await openPlayerFromGame(tour)
        await popped(tour, 'schedule', '/schedule', 'Schedule')

        await tapTopCss(session, tabCss('search'))
        await settle(page, 'Discover')
        await fill(
          session,
          'Search leagues, divisions, teams and people',
          ids.leagueAName
        )
        await tapText(session, `Open ${ids.leagueAName}`)
        await settle(page, ids.leagueAName)
        // A league page opens on its first tab; its divisions have a tab of their own.
        await tapText(session, 'Divisions', 'tab')
        await tapText(session, `Open ${ids.divisionAName}`)
        await settle(page, ids.divisionAName)
        await popped(tour, 'search', '/discover', 'Discover')
      } finally {
        await session.close()
      }
    },
    'switch-keeps-stack': async ctx => {
      const tour = await start(ctx)
      const { ids } = tour.world
      const { page, session } = tour
      try {
        await deepFromHome(tour)
        await tapTopCss(session, tabCss('videos'))
        await tapTopCss(session, tabCss('home'))
        await settle(page, ids.playerName)
        const path = await pathOf(page)
        note(ctx, LOG, `switch pathname ${path}`)
        expect(path.startsWith('/players/'), path).equals(true)
        expect(
          (await bodyText(page)).includes('Your Home'),
          'Home keeps its pushed player'
        ).equals(false)
        expect(await labeled(page, 'Back'), 'with its Back').equals(true)
        await ctx.checkpoint('switch-preserves', {
          expect: [{ text: ids.playerName }]
        })
      } finally {
        await session.close()
      }
    },
    'web-capsule': async ctx => {
      const tour = await start(ctx)
      try {
        await verifyCapsule(tour)
        await verifyWebTransparency(tour.page)
        note(
          ctx,
          LOG,
          'The five labels, selected states, drag margins and compact scroll passed'
        )
        await ctx.checkpoint('capsule', {
          expect: [{ id: 'tab-bar-capsule' }, { id: 'tab-home' }]
        })
      } finally {
        await tour.session.close()
      }
    }
  }
})
