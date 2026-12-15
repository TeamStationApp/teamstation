import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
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
  pathOf,
  quiet,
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
}

/** The world, and its reader on Home. */
async function start(ctx: HarnessContext): Promise<Tour> {
  const world = await ctx.fixture('stack-transitions')
  const session = await navigationWindow(ctx, world.ids.readerRole)
  const tour = { ctx, world, session }
  await session.m.openLink({ link: `${ctx.stack.origin.replace(/\/+$/, '')}/` })
  await settle(tour.session, 'Your Home')
  await settle(tour.session, world.ids.teamAName)
  return tour
}

/** From a game row: the home team, its Team pill, its player. */
async function openPlayerFromGame({ world, session }: Tour): Promise<void> {
  const { ids } = world
  await tapTopCss(
    session,
    `[aria-label="${ids.visitorsName}"], [aria-label*="${ids.visitorsName}"]`
  )
  await settle(session, ids.teamAName)
  await tapTopCss(session, `[role="link"][aria-label="${ids.teamAName}"]`)
  await settle(session, ids.teamAName)
  await tapTopCss(session, '[aria-label="Team sections"] [aria-label="Team"]')
  await tapText(session, ids.playerName)
  await settle(session, ids.playerName)
}

/** Home's team, its Schedule pill, then its player by way of the game. */
async function deepFromHome(tour: Tour): Promise<void> {
  const { ids } = tour.world
  await tapTopCss(
    tour.session,
    `[role="button"][aria-label^="${ids.teamAName}"]`
  )
  await settle(tour.session, ids.teamAName)
  await tapTopCss(
    tour.session,
    '[aria-label="Team sections"] [aria-label="Schedule"]'
  )
  await settle(tour.session, ids.visitorsName)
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
  await settle(tour.session, text)
  const path = await pathOf(tour.session)
  note(tour.ctx, LOG, `${tab} pathname ${path}`)
  expect(path, `${tab} pops to its root`).equals(pathname)
  expect(await labeled(tour.session, 'Back'), `${tab} root has no Back`).equals(
    false
  )
  await tour.ctx.checkpoint(`${tab}-root`, { expect: [{ text }] })
}

/** Real pointer input, so the pan recognizer competes with the tab press. */
async function verifyCapsule({ session }: Tour): Promise<void> {
  const { m, web } = session
  const selected = async (id: Tab): Promise<void> => {
    await waitForCss(session, tabCss(id) + '[aria-selected="true"]')
  }
  for (const id of TABS) {
    const text = await web.evaluate(
      (css: string) => document.querySelector(css)!.textContent,
      tabCss(id)
    )
    expect(
      text?.toLowerCase().includes(id) === true,
      id + ' has a visible label'
    ).equals(true)
    await m.tapOn({ css: tabCss(id) })
    await selected(id)
    if (id === 'schedule') await verifyWebTabLabels(session)
  }
  const slot = async (
    id: Tab
  ): Promise<{ x: number; top: number; height: number }> =>
    await web.evaluate((css: string) => {
      const { left, top, width, height } = document
        .querySelector(css)!
        .getBoundingClientRect()
      return { x: left + width / 2, top, height }
    }, tabCss(id))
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
      await web.evaluate(
        (css: string) =>
          document.querySelector(css)!.getAttribute('aria-selected'),
        tabCss('search')
      )
    ).equals(String(target === 'search'))
  }
  const homeTab = tabCss('home')
  const home = await slot('home')
  // A single downward gesture from the top must compact even if it reaches the end.
  await m.scroll({ direction: 'DOWN' })
  await web.waitFor(
    (sel: string, full: number) => {
      const button = document.querySelector<HTMLElement>(sel)
      return (
        button != null &&
        !button.innerText.includes('Home') &&
        button.getBoundingClientRect().height < full - 3
      )
    },
    { pollMs: 50, timeout: 15000 },
    homeTab,
    home.height
  )
  await m.scroll({ direction: 'UP' })
  await m.scroll({ direction: 'UP' })
  await web.waitFor(
    (sel: string) => {
      const button = document.querySelector<HTMLElement>(sel)
      return button instanceof HTMLElement && button.innerText.includes('Home')
    },
    { pollMs: 50, timeout: 15000 },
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
      const { session } = tour
      try {
        await deepFromHome(tour)
        await popped(tour, 'home', '/', 'Your Home')
        // Back from the popped root does not bring the cleared player back.
        await session.m.evalBrowserScript(BACK)
        await quiet()
        const text = await bodyText(session)
        expect(text.includes(ids.playerShort), 'the player is cleared').equals(
          false
        )
        expect(text.includes(ids.teamAName), 'the team is cleared').equals(
          false
        )
        note(ctx, LOG, 'home back left the cleared player')
        await session.m.evalBrowserScript(FORWARD)
        await settle(session, 'Your Home')

        await tapTopCss(session, tabCss('videos'))
        await settle(session, 'Game videos')
        await openPlayerFromGame(tour)
        await popped(tour, 'videos', '/videos', 'Game videos')

        await tapTopCss(session, tabCss('schedule'))
        await settle(session, 'Schedule')
        await openPlayerFromGame(tour)
        await popped(tour, 'schedule', '/schedule', 'Schedule')

        await tapTopCss(session, tabCss('search'))
        await settle(session, 'Discover')
        await fill(
          session,
          'Search leagues, divisions, teams and people',
          ids.leagueAName
        )
        await tapText(session, `Open ${ids.leagueAName}`)
        await settle(session, ids.leagueAName)
        // A league page opens on its first tab; its divisions have a tab of their own.
        await tapText(session, 'Divisions', 'tab')
        await tapText(session, `Open ${ids.divisionAName}`)
        await settle(session, ids.divisionAName)
        await popped(tour, 'search', '/discover', 'Discover')
      } finally {
        await session.close()
      }
    },
    'switch-keeps-stack': async ctx => {
      const tour = await start(ctx)
      const { ids } = tour.world
      const { session } = tour
      try {
        await deepFromHome(tour)
        await tapTopCss(session, tabCss('videos'))
        await tapTopCss(session, tabCss('home'))
        await settle(session, ids.playerName)
        const path = await pathOf(session)
        note(ctx, LOG, `switch pathname ${path}`)
        expect(path.startsWith('/players/'), path).equals(true)
        expect(
          (await bodyText(session)).includes('Your Home'),
          'Home keeps its pushed player'
        ).equals(false)
        expect(await labeled(session, 'Back'), 'with its Back').equals(true)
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
        await verifyWebTransparency(tour.session)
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
