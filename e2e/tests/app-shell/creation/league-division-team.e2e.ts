import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import type { Web } from '../../../core/webReads'
import {
  containing,
  narrowProblems,
  rangeProblems,
  type RangeStyle,
  sidebarProblems,
  STAND_IN_CITY
} from '../../../rigs/app-shell/creationLogic'
import {
  choosePhoto,
  chooseStandInCity,
  DESKTOP,
  expectPublicLocality,
  fill,
  NARROW,
  navigationBoxes,
  open,
  pageJson,
  present,
  press,
  reload,
  signedIn,
  waitText
} from '../../../rigs/app-shell/creationSteps'

/**
 * The calendar's days are those of October 2026, as the legacy proof pinned
 * them: the browser's clock is held at this instant, in Los Angeles.
 */
const CALENDAR = {
  clock: '2026-10-06T19:00:00Z',
  timeZone: 'America/Los_Angeles'
}

/**
 * The colours and corners of the range 8 to 20 October, read off the page.
 * Weeks start on Monday, so it wraps from Sunday the 11th to Monday the 12th.
 */
async function rangeStyle(web: Web): Promise<RangeStyle> {
  return await web.web.evaluate(() => {
    // A chosen day's fill is drawn over the day, with a white number of its own.
    const number = (day: string): HTMLElement =>
      document.querySelector<HTMLElement>(
        `[data-testid="day-fill-${day}"] [dir="auto"]`
      )!
    const style = (day: string): CSSStyleDeclaration =>
      getComputedStyle(number(day).parentElement!)
    return {
      blue: style('2026-10-08').backgroundColor,
      left: style('2026-10-08').borderTopLeftRadius,
      cutoff: style('2026-10-11').borderTopRightRadius,
      continuation: style('2026-10-12').borderTopLeftRadius,
      white: getComputedStyle(number('2026-10-12')).color
    }
  })
}

/**
 * Creating groups from Home, as each kind of person meets it. Everybody is a
 * `league-pair` person; groups they create carry the world's nonce. Cities
 * come from the stack's Places stand-in, which suggests Springfield for any
 * search; pictures are the repository's baseball image.
 */
export default defineHarness({
  id: 'app-shell/creation/league-division-team',
  title:
    'Home creates a league, a division and a team, with initials or a photo, and its navigation fits wide and narrow',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/LocationScreen.tsx',
    'src/app/components/GroupPictureChooser.tsx',
    'src/app/components/DateRangePicker.tsx',
    'src/app/components/AppSidebar.tsx',
    'src/app/components/AppHeader.tsx',
    'src/server/groups/createGroup.ts'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'not-saved',
    'wrong-data',
    'hidden-element',
    'layout-shift'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'league-and-division': async ctx => {
      const world = await ctx.fixture('league-pair')
      const league = `Demo Only League ${world.nonce}`
      const division = `Demo Spring ${world.nonce}`
      const web = await signedIn(ctx, DESKTOP, 'emptyHome', CALENDAR)
      await waitText(web, 'Create League')
      await ctx.checkpoint('empty-home', {
        expect: [{ text: '^Create League$' }]
      })
      await press(web, 'Create League')
      await present(web, 'input[aria-label="League name"]')
      await ctx.checkpoint('league-name', {
        expect: [{ text: '^Continue$' }]
      })
      await fill(web, 'League name', league)
      await press(web, 'Continue')
      await chooseStandInCity(web)
      await press(web, 'Continue')
      await press(web, 'Use initials')
      await ctx.checkpoint('group-photo', {
        expect: [
          { text: '^Initials preview: DO$' },
          { text: '^Baseball$', absent: true }
        ]
      })
      await press(web, 'Create League')
      await present(web, '[aria-label="League settings"]')
      await open(ctx, web, '/')
      await waitText(web, league)
      await ctx.checkpoint('partial-no-teams-home', {
        expect: [{ text: containing(league) }, { text: '^Create Division$' }]
      })

      await press(web, 'Create Division')
      await fill(web, 'Division name', division)
      await press(web, 'Continue')
      await press(web, 'Dates: Not set')
      await press(web, '2026-10-08')
      await press(web, '2026-10-20')
      const range = await rangeStyle(web)
      await ctx.checkpoint('calendar', {
        expect: [{ text: '^Use this range$' }],
        readBack: async () => {
          expect(rangeProblems(range)).deep.equals([])
        }
      })
      await press(web, 'Use this range')
      await press(web, 'Continue')
      await press(web, 'Use initials')
      await press(web, 'Continue')
      await press(web, 'Create Division')
      await present(web, '[aria-label="Division settings"]')
      await reload(web)
      await waitText(web, division)
      await ctx.checkpoint('division-created', {
        expect: [{ text: containing(division) }],
        readBack: async () => {
          const home = JSON.stringify(await pageJson(web, '/api/v1/me/home'))
          expect(home).includes(league).and.includes(division)
        }
      })
    },

    'home-controls-desktop': async ctx => {
      const world = await ctx.fixture('league-pair')
      const league = world.ids.leagueAName
      const web = await signedIn(ctx, DESKTOP, 'leagueAdmin')
      await waitText(web, league)
      // Wide, the navigation is the sidebar: its tabs down the left in
      // order, the account at its foot below them.
      const boxes = await navigationBoxes(web)
      await ctx.checkpoint('populated-home', {
        expect: [{ text: containing(league) }],
        readBack: async () => {
          expect(sidebarProblems(boxes)).deep.equals([])
        }
      })
      expect(
        await web.web.evaluate(() =>
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
          document.body.textContent != null ? document.body.textContent : ''
        )
      ).not.includes('Create an organization')
      await press(web, league)
      await press(web, 'League settings')
      await press(web, 'Add picture')
      await ctx.checkpoint('settings-photo', {
        expect: [{ text: '^Use initials$' }, { text: '^Add Photo$' }]
      })
    },

    'narrow-layout': async ctx => {
      const world = await ctx.fixture('league-pair')
      const league = world.ids.leagueAName
      const web = await signedIn(ctx, NARROW, 'leagueAdmin')
      await waitText(web, league)
      const boxes = await navigationBoxes(web)
      const overflow = await web.web.evaluate(
        () => document.documentElement.scrollWidth > innerWidth
      )
      await ctx.checkpoint('narrow-header', {
        expect: [{ text: containing(league) }],
        readBack: async () => {
          expect(narrowProblems(boxes)).deep.equals([])
          expect(overflow, 'the page scrolls sideways').equals(false)
        }
      })
    },

    'team-with-photo': async ctx => {
      const world = await ctx.fixture('league-pair')
      const team = `Demo New Team ${world.nonce}`
      const web = await signedIn(ctx, DESKTOP, 'teamOnly')
      await waitText(web, world.ids.onlyTeamName)
      await waitText(web, 'Create Team')
      await ctx.checkpoint('team-only-home', {
        expect: [
          { text: containing(world.ids.onlyTeamName) },
          { text: '^Create Team$' }
        ]
      })
      await press(web, 'Create Team')
      await fill(web, 'Team name', team)
      await press(web, 'Continue')
      await chooseStandInCity(web)
      await press(web, 'Continue')
      await choosePhoto(ctx, web)
      await present(web, '[aria-label="Your selected photo"]')
      await press(web, 'Create Team')
      await present(web, '[aria-label="Team sections"]')
      await reload(web)
      await waitText(web, team)
      await ctx.checkpoint('team-created', {
        expect: [{ text: containing(team) }],
        readBack: async () => {
          await expectPublicLocality(ctx, 'team', {
            name: team,
            city: STAND_IN_CITY,
            hasImage: true
          })
        }
      })
    }
  }
})
