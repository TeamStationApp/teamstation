import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { filmForReview } from '../../../core/video'
import { readHierarchy } from '../../../rigs/app/glassGrowth'
import {
  pillBehind,
  stripShows,
  stripTabs
} from '../../../rigs/app/tabPillPhone'
import {
  flatten,
  type HierarchyNode
} from '../../../rigs/people/pinnedHeadLogic'
import { pause } from '../../../rigs/people/pinnedHeadPhone'

/**
 * On an iPhone, a page gone back to still draws the glass pill behind its
 * selected tab, over the `seasonless-league` world, as its league's
 * administrator. iOS never draws glass that is made under a transparent
 * parent, and two ways back have a page's glass made while the page waits
 * covered: a full-screen picker opened over it, which takes every page out of
 * the window and puts it back, and a page two deep, which is mounted again
 * beneath the top. The names on the screen read the same without the pill, so
 * each strip is read from a screenshot; and a simulator draws the glass
 * either way, so this needs a real iPhone.
 *
 * `after-save`: a game is created in a division, its teams chosen in the
 * full-screen picker, and Back goes from the saved game to the division.
 * `two-deep`: league, team, game form, and Back twice.
 * `drag-back`: as `after-save`, with the finger: a drag from the left edge
 * let go short of half way springs back, and one past it goes back.
 *
 * Each way back is recorded in the run's directory (`back-<scenario>.mp4`):
 * a strip on the move cannot be read by `pillBehind`, so its frames are for
 * the eye.
 */

/** The develop build's link scheme (`rigs/app/pointAtStack.ts`'s `PHONE_SCHEME`). */
const SCHEME = 'teamstation-develop'

/** Each page's strips, from the left. */
const DIVISION = ['Standings', 'Schedule', 'Stats']
const WHEN = ['Past', 'Upcoming', 'All']
const LEAGUE = ['Seasons', 'Divisions', 'Teams']
const TEAM = ['Videos', 'Schedule', 'Team']
const GAME = ['Info', 'Box score', 'Videos']

/** The division's strip on Schedule, and that tab's own strip below it. */
const SCHEDULE: Strip[] = [
  { tabs: DIVISION, on: 'Schedule' },
  { tabs: WHEN, on: 'Past' }
]

/** A strip on the page, and the tab its pill belongs behind. */
interface Strip {
  tabs: string[]
  on: string
}

interface Steps {
  m: any
  world: FixtureManifest
  /** Opens a page by its link, in an app stopped first. */
  open: (to: string, tabs: string[]) => Promise<void>
  tap: (text: string) => Promise<void>
  /** Scrolls to a button and taps it. */
  reach: (text: string) => Promise<void>
  /** Taps a tab of a strip: the bottom bar has a Schedule too. */
  choose: (tabs: string[], text: string) => Promise<void>
  /** Each strip has its pill behind its selected tab. */
  reads: (page: string, strips: Strip[]) => Promise<void>
  /** Records `act`, the way back, with the screen at rest at both ends. */
  films: (act: () => Promise<void>) => Promise<void>
}

async function signedIn(ctx: HarnessContext, name: string): Promise<Steps> {
  const appId = ctx.app('teamstation-ios')
  const m = ctx.attached('phone')
  const world = await ctx.fixture('seasonless-league')
  await ctx.signIn('leagueAdmin', m)
  const tap = async (text: string): Promise<void> => {
    await m.tapOn({ text, timeout: 15000 })
    await pause(1200)
  }
  return {
    m,
    world,
    open: async (to, tabs) => {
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
      await stripShows(m, tabs)
    },
    tap,
    reach: async text => {
      await m.scrollUntilVisible({
        element: { text },
        direction: 'DOWN',
        timeout: 20000
      })
      await tap(text)
    },
    choose: async (tabs, text) => {
      const nodes = flatten(await readHierarchy<HierarchyNode>(m))
      const tab = stripTabs(nodes, tabs).find(({ name: each }) => each === text)
      if (tab == null) throw new Error(`no ${text} on the strip`)
      const { x, y, width, height } = tab.box
      await m.tapOnPoint({
        point: `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
      })
      await pause(1200)
    },
    reads: async (page, strips) => {
      const got: string[] = []
      for (const { tabs } of strips) {
        await stripShows(m, tabs)
        const shot = `${page}-${tabs[0]}.png`.replace(/\W+(?!png$)/g, '-')
        got.push(
          (await pillBehind(m, tabs, ctx.artifact(shot.toLowerCase()))) ??
            'no pill'
        )
      }
      expect(got, `${page}: the tab each strip's pill is behind`).deep.equals(
        strips.map(({ on }) => on)
      )
    },
    films: async act => {
      await filmForReview(
        m,
        ctx.runDir,
        `back-${name}`,
        async () => {
          await pause(800)
          await act()
          await pause(1200)
        },
        reason => {
          console.log(reason)
        }
      )
    }
  }
}

/** Creates a game on a division's Schedule tab, and ends on its page. */
async function savesGame(steps: Steps): Promise<void> {
  const { m, world, open, tap, reach, choose, reads } = steps
  const { ids, nonce } = world
  await open(`groups/division/${ids.twelveU}`, DIVISION)
  await choose(DIVISION, 'Schedule')
  await reads('division before', SCHEDULE)
  await reach('^Create Game$')
  await tap('.*Choose Home Team.*')
  await tap(`.*Owls ${nonce}.*`)
  await tap('.*Choose Away Team.*')
  await tap(`.*Tigers ${nonce}.*`)
  await reach('^Save$')
  await stripShows(m, GAME)
}

export default defineHarness({
  id: 'app-shell/navigation/pill-after-return',
  title:
    'A page gone back to on an iPhone keeps the pill behind its selected tab',
  kind: 'e2e',
  covers: [
    'src/app/navigation/StackNavigator.tsx',
    'src/app/navigation/hiddenScene.ts',
    'src/app/components/GlassTabs.tsx',
    'src/app/components/GlassView.native.tsx',
    'src/app/components/PickerScene.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/TeamScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['seasonless-league'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      // A simulator draws glass made under a transparent parent.
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'after-save': async ctx => {
      const steps = await signedIn(ctx, 'after-save')
      await savesGame(steps)
      await steps.films(async () => {
        await steps.tap('^Back$')
      })
      await steps.reads('division after', SCHEDULE)
    },
    'two-deep': async ctx => {
      const steps = await signedIn(ctx, 'two-deep')
      const { m, world, open, tap, reach, choose, reads, films } = steps
      const { ids, nonce } = world
      await open(`groups/league/${ids.riverside}`, LEAGUE)
      await choose(LEAGUE, 'Teams')
      await reads('league before', [{ tabs: LEAGUE, on: 'Teams' }])
      await tap(`.*Tigers ${nonce}.*`)
      await stripShows(m, TEAM)
      await choose(TEAM, 'Schedule')
      await reach('^Add Game$')
      await tap('^Back$')
      await reads('team after', [{ tabs: TEAM, on: 'Schedule' }])
      await films(async () => {
        await tap('^Back$')
      })
      await reads('league after', [{ tabs: LEAGUE, on: 'Teams' }])
    },
    'drag-back': async ctx => {
      const steps = await signedIn(ctx, 'drag-back')
      const { m } = steps
      await savesGame(steps)
      await steps.films(async () => {
        // Short of half way, and slow, so that it is no fling.
        await m.swipe({ start: '1%, 50%', end: '45%, 50%', duration: 3000 })
        await stripShows(m, GAME)
        await m.swipe({ start: '1%, 50%', end: '85%, 50%', duration: 3000 })
      })
      await steps.reads('division after', SCHEDULE)
    }
  }
})
