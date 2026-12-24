import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import type { HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  GAME_ROW,
  type Node,
  type OfflinePhone,
  openOfflinePhone,
  pauseMs
} from '../../../rigs/platform/offlineScreens'
import {
  NAMES,
  offlineSpec,
  type OfflineWorld,
  offlineWorld,
  SLOW,
  stackSql
} from '../../../rigs/platform/offlineSpec'
import { clear, drop, whileShaped } from '../../../rigs/platform/phoneNetwork'

/**
 * One stored copy of a division serves every way to its page. A division is
 * drawn by one read when opened from Home and by another from its league or
 * its season, and a phone that opened it one way online opens it the other
 * way after a relaunch with its traffic dropped: with its schedule, and never
 * Retry group.
 *
 * `people-tab-reconnects`: a member's Division page, listed on the phone but
 * never opened, opened by a link to its People tab with no network, where
 * nothing yet says they may see it. The
 * tab the link asks for is kept, and opens by itself once the phone is back
 * online.
 *
 * The world's division has no season; `season-after-home` gives it one on
 * the stack's own database.
 */

/** Home's row of the division, with its season after it or not. */
const DIVISION_ROW = new RegExp(`^${NAMES.division}($|, )`)
const OPEN_DIVISION = new RegExp(`^Open ${NAMES.division}$`)
const RETRY = /^Retry (group|division)$/
/** The season `season-after-home` adds, a name with no date in it. */
const SEASON = 'Offline Demo Season'

/**
 * The strip of the division page by its own names: its card above counts
 * Teams, Games and Videos, which Home has too.
 */
const STRIP = /^(Standings|Schedule|Stats|Chats|People|Orgs)$/

/**
 * Opens a section of the division page, swiping its strip along when the
 * section lies past the screen's edge; whether the strip has it at all.
 */
async function section(phone: OfflinePhone, name: string): Promise<boolean> {
  const inStrip = phone.upper(0.7)
  const whole = (n: Node): boolean =>
    n.bounds != null &&
    n.bounds.x >= 0 &&
    n.bounds.x + n.bounds.width <= phone.screen.width
  await phone.waitFor(STRIP, SLOW, inStrip)
  for (let swipe = 0; swipe < 5; swipe++) {
    const pill = await phone.find(
      new RegExp(`^${name}$`),
      n => inStrip(n) && whole(n)
    )
    if (pill != null) {
      await phone.tapNode(pill)
      await pauseMs(1000)
      return true
    }
    const any = await phone.find(STRIP, inStrip)
    if (any?.bounds == null) return false
    const y = Math.round(any.bounds.y + any.bounds.height / 2)
    await phone.m.swipe({
      startX: Math.round(phone.screen.width * 0.8),
      startY: y,
      endX: Math.round(phone.screen.width * 0.2),
      endY: y,
      duration: 600
    })
    await pauseMs(800)
  }
  return false
}

/** The division page on top draws its schedule, and offers no retry. */
async function drawsSchedule(
  phone: OfflinePhone,
  checkpoint: string
): Promise<void> {
  const opened = await section(phone, 'Schedule')
  const game = await phone.waitFor(GAME_ROW, SLOW, phone.aboveTabBar)
  const retry = await phone.find(RETRY)
  await phone.ctx.checkpoint(
    checkpoint,
    {
      expect: [{ text: `.*${GAME_ROW.source}.*` }],
      readBack: async () => {
        expect(opened, 'the division page has its Schedule').equals(true)
        expect(game, 'the division’s schedule is drawn').not.equals(undefined)
        expect(retry, 'nothing asks to retry').equals(undefined)
      }
    },
    phone.m
  )
}

/** The league's page from Home, on its Divisions tab. */
async function leagueDivisions(
  phone: OfflinePhone,
  world: OfflineWorld
): Promise<void> {
  await phone.openFromHome(
    new RegExp(`^${NAMES.league}$`),
    `leagues/${world.league}`,
    'Divisions'
  )
  await must(phone, OPEN_DIVISION, 'the league lists its division')
}

async function must(
  phone: OfflinePhone,
  name: RegExp,
  what: string
): Promise<void> {
  expect(await phone.waitFor(name, SLOW, phone.aboveTabBar), what).not.equals(
    undefined
  )
}

/** The division from its row on Home, online, its schedule stored. */
async function divisionFromHome(
  phone: OfflinePhone,
  world: OfflineWorld
): Promise<void> {
  await phone.openFromHome(
    DIVISION_ROW,
    `divisions/${world.division}`,
    'Schedule'
  )
  await must(phone, GAME_ROW, 'the division’s schedule')
}

/** No network, and the app started again without it. */
async function offline(phone: OfflinePhone): Promise<void> {
  await drop(phone.m)
  await phone.relaunch()
}

async function leagueAfterHome(ctx: HarnessContext): Promise<void> {
  const world = await offlineWorld(ctx)
  const phone = await openOfflinePhone(ctx, 'scorer')
  await whileShaped(phone.m, async () => {
    // The league's list is stored; the division itself only from Home.
    await leagueDivisions(phone, world)
    await divisionFromHome(phone, world)
    await offline(phone)
    await leagueDivisions(phone, world)
    await phone.tap(OPEN_DIVISION, SLOW, phone.aboveTabBar)
    await drawsSchedule(phone, 'league-after-home')
  })
}

async function seasonAfterHome(ctx: HarnessContext): Promise<void> {
  const world = await offlineWorld(ctx)
  const season = makeId('season')
  await stackSql(
    ctx,
    `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
     select $1::text, league_id, $2::text, starts_on, ends_on, timezone
     from divisions where id = $3`,
    [season, SEASON, world.division]
  )
  await stackSql(ctx, 'update divisions set season_id = $1 where id = $2', [
    season,
    world.division
  ])
  const phone = await openOfflinePhone(ctx, 'scorer')
  const seasonPage = async (): Promise<void> => {
    await phone.openFromHome(
      new RegExp(`^${NAMES.league}$`),
      `leagues/${world.league}`,
      'Seasons'
    )
    await phone.tap(
      new RegExp(`^(Open season )?${SEASON}($|, )`),
      SLOW,
      phone.aboveTabBar
    )
    await must(phone, OPEN_DIVISION, 'the season lists its division')
  }
  await whileShaped(phone.m, async () => {
    await seasonPage()
    await divisionFromHome(phone, world)
    await offline(phone)
    await seasonPage()
    await phone.tap(OPEN_DIVISION, SLOW, phone.aboveTabBar)
    await drawsSchedule(phone, 'season-after-home')
  })
}

async function homeAfterLeague(ctx: HarnessContext): Promise<void> {
  const world = await offlineWorld(ctx)
  // A cleared app, which has never opened the division from Home.
  const phone = await openOfflinePhone(ctx, 'scorer')
  await whileShaped(phone.m, async () => {
    await leagueDivisions(phone, world)
    await phone.tap(OPEN_DIVISION, SLOW, phone.aboveTabBar)
    expect(await section(phone, 'Schedule'), 'Schedule').equals(true)
    await must(phone, GAME_ROW, 'the division’s schedule')
    await offline(phone)
    await phone.openFromHome(DIVISION_ROW, `divisions/${world.division}`)
    await drawsSchedule(phone, 'home-after-league')
    const people = await section(phone, 'People')
    const orgs = await section(phone, 'Orgs')
    const league = await phone.waitFor(
      new RegExp(`^${NAMES.league}`),
      SLOW,
      phone.aboveTabBar
    )
    await ctx.checkpoint(
      'home-after-league-tabs',
      {
        readBack: async () => {
          expect(people, 'a member’s People tab is there').equals(true)
          expect(orgs, 'Orgs is there').equals(true)
          expect(league, 'Orgs names the league').not.equals(undefined)
        }
      },
      phone.m
    )
  })
}

/** People's own first heading, which no other section draws. */
const ADMINS = /^Admins$/i

async function peopleTabReconnects(ctx: HarnessContext): Promise<void> {
  const world = await offlineWorld(ctx)
  const phone = await openOfflinePhone(ctx, 'scorer')
  await whileShaped(phone.m, async () => {
    // A link is looked up among the divisions the phone has stored, which
    // Home does not read. One to a division that is not there has them read
    // and opens nothing: this one has never been opened.
    await openInApp(
      phone.m,
      phone.appId,
      appLink(`divisions/${makeId('division')}`)
    )
    await must(phone, DIVISION_ROW, 'Home lists the division')
    await pauseMs(3000)
    await drop(phone.m)
    await openInApp(
      phone.m,
      phone.appId,
      appLink(`divisions/${world.division}?tab=people`)
    )
    // A cold start waits out the session's own ten seconds first.
    expect(
      await phone.waitFor(/^(Standings|Stats)$/, 40000, phone.aboveTabBar),
      'the division’s page opens with no network'
    ).not.equals(undefined)
    const early = await phone.find(ADMINS, phone.aboveTabBar)
    await clear(phone.m)
    const opened = await phone.waitFor(ADMINS, 60000, phone.aboveTabBar)
    await ctx.checkpoint(
      'people-opens',
      {
        readBack: async () => {
          expect(early, 'no people could be read offline').equals(undefined)
          expect(
            opened,
            'back online, the People tab the link asked for opens'
          ).not.equals(undefined)
        }
      },
      phone.m
    )
  })
}

export default offlineSpec({
  id: 'platform/offline/division-both-ways',
  title:
    'A division opened one way online opens every other way with the network dropped, and a link to its People tab opened offline shows People once back online',
  fixtures: ['offline-cache'],
  covers: [
    'src/app/sync/**',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/GroupScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/SeasonScreen.tsx'
  ],
  minutes: 8,
  scenarioNeeds: {
    'league-after-home': ['network-shaping'],
    'season-after-home': ['network-shaping'],
    'home-after-league': ['network-shaping'],
    'people-tab-reconnects': ['network-shaping']
  },
  scenarios: {
    'league-after-home': leagueAfterHome,
    'season-after-home': seasonAfterHome,
    'home-after-league': homeAfterLeague,
    'people-tab-reconnects': peopleTabReconnects
  }
})
