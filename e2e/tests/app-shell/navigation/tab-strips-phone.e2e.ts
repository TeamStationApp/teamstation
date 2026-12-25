import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { navTabId } from '../../../rigs/app/navTab'
import { pillBehind, stripShows } from '../../../rigs/app/tabPillPhone'

/**
 * Every kind of page with a tab strip draws the glass pill behind the tab it
 * opens on, on an iPhone: the league, division, team, player and game pages
 * and the Schedule, over the `search` world, as its node administrator, who
 * may view them all. iOS never draws glass made in a page that fades in from
 * nothing, and the accessibility tree reads the same without it, so each
 * strip is read from a screenshot before anything on it is tapped.
 *
 * Links open the league, division, team, player and game pages from a stopped
 * app; the league page opens its division and team too, and the bottom bar the
 * Schedule. The scenario says at its end which page did not open and which had
 * no pill, except that a league page that never opens ends it at the next tap.
 */

/** The develop build's link scheme (`rigs/app/pointAtStack.ts`'s `PHONE_SCHEME`). */
const SCHEME = 'teamstation-develop'

/** Each page's tabs from its left; it opens on the first. */
const LEAGUE = ['Seasons', 'Divisions', 'Teams']
const DIVISION = ['Standings', 'Schedule', 'Stats']
const TEAM = ['Videos', 'Schedule', 'Team']
const PLAYER = ['Videos', 'Stats', 'Teams']
const GAME = ['Info', 'Box score', 'Videos']
const PAST_GAME = ['Box score', 'Videos', 'Info']
const SCHEDULE = ['Upcoming', 'Past', 'All']

export default defineHarness({
  id: 'app-shell/navigation/tab-strips-phone',
  title:
    'Every page with a tab strip opens on an iPhone with the pill behind its first tab',
  kind: 'e2e',
  covers: [
    'src/app/components/GlassTabs.tsx',
    'src/app/components/GlassView.native.tsx',
    'src/app/components/InPlaceFade.tsx',
    'src/app/components/PillTabs.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/GamesFeedScreen.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/TeamScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['search'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0.1,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pill-as-it-opens': async ctx => {
      const { ids, accounts, nonce } = await ctx.fixture('search')
      const appId = ctx.app('teamstation-ios')
      const m = ctx.attached('phone')
      await ctx.signIn('nodeAdmin', m)

      const found: Array<{ page: string; want: string; got: string }> = []
      /** Reads the strip of the page now opening, once all of `tabs` show. */
      const read = async (page: string, tabs: string[]): Promise<void> => {
        const file = ctx.artifact(
          `strip-${page.replace(/\W+/g, '-').toLowerCase()}.png`
        )
        const got = await stripShows(m, tabs)
          .then(async () => (await pillBehind(m, tabs, file)) ?? 'no pill')
          .catch(async (error: unknown) => {
            await m.takeScreenshot(file).catch(() => {})
            return error instanceof Error ? error.message : String(error)
          })
        found.push({ page, want: tabs[0], got })
      }
      const link = async (
        page: string,
        to: string,
        tabs: string[]
      ): Promise<void> => {
        await m.stopApp({ appId })
        await m.openLink({ link: `${SCHEME}://${to}` })
        // iOS may ask once whether to open the link in the app.
        const asked: boolean = await m
          .assertVisible({ text: '^Open$', timeout: 2500 })
          .then(
            () => true,
            () => false
          )
        if (asked) await m.tapOn({ text: '^Open$' })
        await read(`${page} by its link`, tabs)
      }

      try {
        await link('League', `leagues/${ids.league}`, LEAGUE)
        await m.tapOn({ text: '^Divisions$' })
        await m.tapOn({
          text: `.*Hawks Spring 2026 ${nonce}.*`,
          timeout: 15000
        })
        await read('Division from its league', DIVISION)
        await link('League again', `leagues/${ids.league}`, LEAGUE)
        await m.tapOn({ text: '^Teams$' })
        await m.tapOn({ text: `.*Demo Hawks ${nonce}.*`, timeout: 15000 })
        await read('Team from its league', TEAM)
        await link('Division', `divisions/${ids.division}`, DIVISION)
        await link('Player', `players/${accounts.teammate.userId}`, PLAYER)
        await link('Game', `games/${ids.game}`, GAME)
        await link('Past game', `games/${ids.pastGame}`, PAST_GAME)
        await link('Team', `teams/${ids.team}`, TEAM)

        await m.tapOn({ id: navTabId('schedule') })
        await read('Schedule from its tab', SCHEDULE)
      } finally {
        writeFileSync(
          ctx.artifact('tab-strips.txt'),
          found
            .map(({ page, want, got }) => `${page}: ${got} (${want})`)
            .join('\n') + '\n'
        )
      }
      expect(
        found
          .filter(({ want, got }) => got !== want)
          .map(({ page, want, got }) => `${page}: ${got}, not ${want}`),
        'pages whose strip has no pill behind the tab it opens on'
      ).deep.equals([])
    }
  }
})
