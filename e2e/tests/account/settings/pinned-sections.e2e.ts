/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Code that runs in the page is serialized without the test transform's helpers, so it spells out `??` as a ternary. */
import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { wheel } from '../../../rigs/schedule/schedulerSteps'
import {
  contains,
  DESKTOP,
  evaluate,
  EVENING_CLOCK,
  exists,
  go,
  literal,
  openSettings,
  PHONE,
  tap,
  waitForCss,
  type Web
} from './settingsScreens'

/**
 * Section pills pinned under the header (`settingsCleanup2.e2e.ts`'s E5,
 * E7 and E8): an event's, the schedule feed's, a team's and a player's pills
 * stay at the top once the page scrolls, at a phone's width and a desktop's;
 * a player's Stats filter keeps the division chosen across a reload.
 *
 * The pages read the world's rows through the API: the Owls' final with 28
 * players, their practice and meeting, and the Mudcats' division either side
 * of the day it was seeded, with the slugger's line.
 */

/** Scrolls the page down once and waits for the scroll itself to hold still. */
async function scrollDown(web: Web, selector: string): Promise<void> {
  await waitForCss(web, selector)
  // A map or video can consume the wheel at the center of the viewport.
  await wheel(web.m, 600)
  // A playing video keeps the DOM changing, so it waits for the scroll to
  // settle rather than for the whole page to.
  await web.web.waitFor(
    () => {
      const scrolled = [...document.querySelectorAll('*')].reduce(
        (sum, node) => sum + node.scrollTop,
        window.scrollY
      )
      const w = window as unknown as { __e2eScrolled?: number }
      const settled = w.__e2eScrolled === scrolled
      w.__e2eScrolled = scrolled
      return settled
    },
    { pollMs: 300, timeout: 10000 }
  )
}

/** The top of `selector` within the window. */
async function topOf(web: Web, selector: string): Promise<number> {
  return await evaluate(
    web,
    (css: string) => document.querySelector(css)!.getBoundingClientRect().top,
    selector
  )
}

/** Pinned: under the header, between 40 and 65 pixels from the top. */
function expectPinned(top: number, what: string): void {
  expect(top, `${what} pinned: ${top}`).within(40, 65)
}

export default defineHarness({
  id: 'account/settings/pinned-sections',
  title:
    'Event, schedule, team and player section pills stay pinned under the header as the page scrolls',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/EventInfoTab.tsx',
    'src/app/screens/GamesFeedScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PlayerScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['layout-shift', 'blank-screen'],
  manual: false,
  scenarios: {
    'event-sections': async ctx => {
      const opened = await openSettings(ctx, {
        emulation: { clock: EVENING_CLOCK }
      })
      const { web, ids } = opened
      const sections = '[aria-label="Game sections"]'
      await go(opened, web, `/games/${ids.watchGame}?tab=info`, 'Demo Field')
      await scrollDown(web, sections)
      expectPinned(await topOf(web, sections), 'event pills at the header')
      await ctx.checkpoint('event', { expect: [{ text: '.*Demo Field.*' }] })
      await web.resize(DESKTOP)
      await scrollDown(web, sections)
      expectPinned(await topOf(web, sections), 'desktop event sections')
      await ctx.checkpoint('event-desktop', {
        expect: [{ text: '.*Demo Field.*' }]
      })
      await web.resize(PHONE)
      await tap(web, 'Box score', 'tab')
      await contains(web, 'Box score')
      await tap(web, 'Info', 'tab')
      await contains(web, 'Demo Field')
      for (const [id, title] of [
        [ids.owlsPractice, 'Practice'],
        [ids.owlsMeeting, 'Team meeting']
      ] as const) {
        await go(opened, web, `/games/${id}?tab=info`, title)
        await contains(web, 'Demo Field')
        await scrollDown(web, sections)
        expectPinned(await topOf(web, sections), `${title} sections`)
        await ctx.checkpoint(title === 'Practice' ? 'practice' : 'other', {
          expect: [{ text: `.*${literal(title)}.*` }]
        })
      }
    },
    'feed-team-and-player': async ctx => {
      const opened = await openSettings(ctx)
      const { web, ids, world } = opened
      const slugger = world.accounts.slugger
      await go(opened, web, '/schedule', 'SCHEDULE')
      await scrollDown(web, '[role="tab"]')
      expectPinned(await topOf(web, '[role="tablist"]'), 'feed sections')
      await ctx.checkpoint('feed', { expect: [{ text: 'SCHEDULE' }] })
      await tap(web, 'Past', 'tab')
      await contains(web, 'SCHEDULE')
      await go(
        opened,
        web,
        `/teams/${ids.mudcats}?tab=team`,
        slugger.displayName
      )
      await scrollDown(web, '[aria-label="Team sections"]')
      expectPinned(
        await topOf(web, '[aria-label="Team sections"]'),
        'team sections'
      )
      await go(
        opened,
        web,
        `/players/${slugger.userId}?tab=videos`,
        slugger.displayName
      )
      await scrollDown(web, '[aria-label="Player sections"]')
      expectPinned(
        await topOf(web, '[aria-label="Player sections"]'),
        'player sections'
      )
    },
    'player-stats-filter': async ctx => {
      const opened = await openSettings(ctx)
      const { web, ids, world, nonce } = opened
      const slugger = world.accounts.slugger
      await go(
        opened,
        web,
        `/players/${slugger.userId}?tab=stats&forTeam=${ids.mudcats}`,
        slugger.displayName
      )
      await contains(web, 'Career')
      expect(await exists(web, '[aria-label="Filter stats"]')).equals(true)
      await ctx.checkpoint('stats', { expect: [{ text: '.*Career.*' }] })
      const filterText = async (label: string): Promise<string> =>
        await evaluate(
          web,
          (css: string) => {
            const node = document.querySelector(css)!
            return node.textContent === null ? '' : node.textContent
          },
          `[aria-label="${label}"]`
        )
      await tap(web, 'Filter stats')
      await tap(web, `Spring ${nonce} 2026`, 'radio')
      await tap(web, 'Show these')
      await web.web.waitFor(
        () => {
          const node = document.querySelector('[aria-label="Filter stats"]')
          const text = node === null ? null : node.textContent
          return text === null ? false : text.includes('Spring')
        },
        { timeout: 15000 }
      )
      // The chosen division survives a reload.
      await web.m.openLink({ link: await web.web.url() })
      await waitForCss(web, '[aria-label="Filter stats"]')
      expect(await filterText('Filter stats')).includes('Spring')
      await ctx.checkpoint('stats-filtered', {
        expect: [{ text: '.*Spring.*' }]
      })
      await tap(web, 'Videos', 'tab')
      await waitForCss(web, '[aria-label="Filter videos"]')
      expect(await filterText('Filter videos')).includes('Career')
    }
  }
})
