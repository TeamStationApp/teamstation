import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'
import type { GoldenOptions } from '../../../core/visual'
import { STATUS_BAR_VARIES } from '../../../rigs/platform/existingPlayerNative'
import {
  GAME_ROW,
  isBannerColour,
  label,
  OFFLINE_MASK,
  type OfflinePhone,
  openOfflinePhone,
  pastGameVideos,
  pauseMs,
  readBanner
} from '../../../rigs/platform/offlineScreens'
import {
  apiRequests,
  cancelRosters,
  NAMES,
  offlineSpec,
  type OfflineWorld,
  offlineWorld,
  playablePastVideo,
  scheduleRows,
  scoringOnline,
  searchCandidate,
  SLOW
} from '../../../rigs/platform/offlineSpec'
import { drop, whileShaped } from '../../../rigs/platform/phoneNetwork'
import {
  otherScheduleRead,
  teamGameReads
} from '../../../rigs/platform/requestLog'
import { seedGolden } from '../../../rigs/platform/seedMasks'

/**
 * The offline cache on a real phone: the screens opened online paint again
 * on a relaunch with the phone's traffic dropped, Home and Schedule show the
 * offline banner under the tab bar, and the phone reads only what the
 * screens it opened need. Each scenario signs a fresh world's scorer in on
 * a cleared app, warms what it needs online, then drops the phone's link
 * (maestro-d traffic shaping), cleared again whatever happens.
 */

const golden = { mask: OFFLINE_MASK }

/** The initials tiles the online screens draw: the scorer, Bruce Bochy, and the world's teams, league and division. */
const INITIALS = ['BB', 'OO', 'OF', 'OH', 'OD']

/** The texts of an online screen that follow the run's clock: times, days, months. */
const CLOCK_TEXTS = [
  /\d{1,2}:\d{2}.*/,
  // Only the names and their abbreviations: "Marlins" or "Sunset" is no date.
  /.*\b(Mon(day)?|Tue(s|sday)?|Wed(nesday)?|Thu(rs|rsday)?|Fri(day)?|Sat(urday)?|Sun(day)?)\b.*/,
  /.*\b(Jan(uary)?|Feb(ruary)?|Mar(ch)?|Apr(il)?|May|June?|July?|Aug(ust)?|Sept?(ember)?|Oct(ober)?|Nov(ember)?|Dec(ember)?)\b.*/
]

/**
 * An online screen's golden, read off the phone just before the checkpoint:
 * a mask for each drawn text the run's clock or world makes (none asked for
 * that is not drawn, which a real phone fails as not found), the division's
 * row, whose dates (a month back to three ahead of the run) a phone reads
 * only inside the row's own label, and the phone's own status bar, which no
 * selector reaches.
 */
async function onlineGolden(
  phone: OfflinePhone,
  world: OfflineWorld
): Promise<GoldenOptions> {
  return {
    ...(await seedGolden(phone.m, {
      nonce: world.manifest.nonce,
      // The division's row reads its run-relative dates under this one label;
      // the initials tiles take their tint from the world's ids.
      texts: [`Open ${NAMES.division}`, ...INITIALS],
      // The past game's poster is the frame the player stopped on.
      ids: ['emblem', 'gameVideoZones'],
      patterns: CLOCK_TEXTS
    })),
    ...STATUS_BAR_VARIES
  }
}
const ROW = { text: `.*${GAME_ROW.source}.*` }

/** The division's own Home row: a team row's subtitle starts with its name too. */
const DIVISION_ROW = new RegExp(`^${NAMES.division}($|, )`)

/** Step 2 of the legacy story: every screen the offline relaunch paints. */
async function warm(phone: OfflinePhone, world: OfflineWorld): Promise<void> {
  await phone.openTabRoot('schedule')
  await phone.schedulePill('Upcoming')
  await phone.waitFor(GAME_ROW, SLOW, phone.aboveTabBar)
  await phone.schedulePill('Past')
  await phone.waitFor(GAME_ROW, SLOW, phone.aboveTabBar)
  await pastGameVideos(phone)
  await phone.openFromHome(
    new RegExp(`^${NAMES.opened}`),
    `teams/${world.openedTeam}`,
    'Schedule'
  )
  await phone.openFromHome(
    DIVISION_ROW,
    `divisions/${world.division}`,
    'Schedule'
  )
  await phone.openFromHome(
    new RegExp(`^${NAMES.league}$`),
    `leagues/${world.league}`,
    'Divisions'
  )
  await phone.waitFor(new RegExp(`^Open ${NAMES.division}$`), 20000)
  await scoringOnline(phone)
  await searchCandidate(phone)
  await cancelRosters(phone)
}

/** The Home banner's checks: shown, under the tab bar, `#6B3E00`, white text. */
async function bannerCheckpoint(
  ctx: HarnessContext,
  phone: OfflinePhone,
  id: string
): Promise<void> {
  const read = await readBanner(phone)
  await ctx.checkpoint(
    id,
    {
      expect: [{ id: 'offlineBanner' }],
      readBack: async () => {
        expect(read.banner, 'the offline banner').not.equals(undefined)
        expect(read.tabBarBottom, 'the tab bar').greaterThan(0)
        expect(
          read.banner?.bounds?.y,
          'the banner is below the tab bar'
        ).greaterThanOrEqual(read.tabBarBottom - 4)
        expect(
          isBannerColour(read.colours?.dominant ?? []),
          `the banner is #6B3E00, not rgb(${read.colours?.dominant.join(',')})`
        ).equals(true)
        expect(read.colours?.white, 'its text is white').greaterThan(0.01)
      },
      golden
    },
    phone.m
  )
}

export default offlineSpec({
  id: 'platform/offline/cached-screens',
  title:
    'Screens opened online paint again on a relaunch with the network dropped, under the offline banner, and the phone reads only what it opened',
  fixtures: ['offline-cache', 'coach-game'],
  minutes: 20,
  // The scenarios that shape the phone's link through Mason (phoneNetwork).
  scenarioNeeds: {
    'cold-relaunch-offline': ['network-shaping'],
    'relaunch-banners': ['network-shaping']
  },
  scenarios: {
    'prefetch-discipline': async ctx => {
      const world = await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      const since = Date.now()
      await phone.openTabRoot('schedule')
      await phone.schedulePill('Upcoming')
      await phone.waitFor(GAME_ROW, 20000, phone.aboveTabBar)
      await pauseMs(3000)
      const upcomingOnly = (await apiRequests(ctx, since)).filter(
        otherScheduleRead
      )
      await ctx.checkpoint(
        'upcoming-only',
        {
          expect: [ROW],
          readBack: async () => {
            expect(
              upcomingOnly.map(row => `${row.method} ${row.path}`),
              'with Upcoming only, no Past, All, Videos or team-games read'
            ).deep.equals([])
          }
        },
        phone.m
      )
      // Everything else the legacy story opened, never the other team.
      await phone.openFromHome(
        new RegExp(`^${NAMES.opened}`),
        `teams/${world.openedTeam}`,
        'Schedule'
      )
      await phone.openFromHome(
        DIVISION_ROW,
        `divisions/${world.division}`,
        'Schedule'
      )
      await phone.openFromHome(
        new RegExp(`^${NAMES.league}$`),
        `leagues/${world.league}`,
        'Divisions'
      )
      await scoringOnline(phone)
      await pauseMs(5000)
      const unopened = teamGameReads(
        await apiRequests(ctx, since),
        world.unopenedTeam
      )
      await ctx.checkpoint(
        'unopened-team-unread',
        {
          expect: [{ text: 'Open scoring menu' }],
          readBack: async () => {
            expect(
              unopened.map(row => row.path),
              `no games read for ${NAMES.unopened}, never opened`
            ).deep.equals([])
          }
        },
        phone.m
      )
    },

    'online-warm': async ctx => {
      const world = await offlineWorld(ctx)
      await playablePastVideo(ctx, world)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await phone.openTabRoot('schedule')
      await phone.schedulePill('Upcoming')
      // The masks are read off the screen, so it has drawn its rows first.
      await phone.waitFor(GAME_ROW, SLOW, phone.aboveTabBar)
      await ctx.checkpoint(
        'upcoming-online',
        { expect: [ROW], golden: await onlineGolden(phone, world) },
        phone.m
      )
      await phone.schedulePill('Past')
      await phone.waitFor(GAME_ROW, SLOW, phone.aboveTabBar)
      await ctx.checkpoint(
        'past-online',
        { expect: [ROW], golden: await onlineGolden(phone, world) },
        phone.m
      )
      const lit = await pastGameVideos(phone)
      await ctx.checkpoint(
        'past-video-online',
        {
          expect: [{ text: 'Videos' }],
          readBack: async () => {
            expect(lit, 'the past game’s poster is drawn').greaterThan(0.2)
          },
          golden: await onlineGolden(phone, world)
        },
        phone.m
      )
      await phone.openFromHome(
        new RegExp(`^${NAMES.league}$`),
        `leagues/${world.league}`,
        'Divisions'
      )
      await phone.waitFor(new RegExp(`^Open ${NAMES.division}$`), 20000)
      await ctx.checkpoint(
        'league-online',
        {
          expect: [{ text: `Open ${NAMES.division}` }],
          golden: await onlineGolden(phone, world)
        },
        phone.m
      )
      await scoringOnline(phone)
      const listed = await searchCandidate(phone)
      await ctx.checkpoint(
        'add-existing-online',
        {
          readBack: async () => {
            expect(
              listed,
              `Add Existing's search lists ${NAMES.candidate}`
            ).equals(true)
          }
        },
        phone.m
      )
      await cancelRosters(phone)
    },

    'cold-relaunch-offline': async ctx => {
      const world = await offlineWorld(ctx)
      await playablePastVideo(ctx, world)
      const phone = await openOfflinePhone(ctx, 'scorer')
      await whileShaped(phone.m, async () => {
        await warm(phone, world)
        await drop(phone.m)
        await phone.relaunch()

        // Home
        const team = await phone.waitFor(new RegExp(`^${NAMES.opened}`), 20000)
        await pauseMs(2000)
        await ctx.checkpoint(
          'home-offline',
          {
            expect: [{ text: `${NAMES.opened}.*` }],
            readBack: async () => {
              expect(team, 'Home lists the team').not.equals(undefined)
            },
            golden
          },
          phone.m
        )
        await bannerCheckpoint(ctx, phone, 'home-offline-banner')

        // Schedule: Upcoming, Past, and All, never opened
        await phone.openTabRoot('schedule')
        for (const [pill, at, least] of [
          ['Upcoming', 'schedule-upcoming', 1],
          ['Past', 'schedule-past', 1],
          ['All', 'schedule-all', 2]
        ] as const) {
          await phone.schedulePill(pill)
          const rows = await scheduleRows(phone)
          await ctx.checkpoint(
            at,
            {
              expect: [ROW],
              readBack: async () => {
                expect(
                  rows,
                  `${pill} shows its stored rows`
                ).greaterThanOrEqual(least)
              },
              golden
            },
            phone.m
          )
        }

        // Videos, never opened
        await phone.openTabRoot('videos')
        const video = await phone.waitFor(/video/, SLOW, n =>
          GAME_ROW.test(label(n))
        )
        await pauseMs(1500)
        await ctx.checkpoint(
          'videos-offline',
          {
            readBack: async () => {
              expect(video, 'Videos lists the past game’s video').not.equals(
                undefined
              )
            },
            golden
          },
          phone.m
        )

        // The opened team, the unopened team, the division, the league
        await phone.openFromHome(
          new RegExp(`^${NAMES.opened}`),
          `teams/${world.openedTeam}`,
          'Schedule'
        )
        await phone.waitFor(/vs Offline Owls/, SLOW)
        const teamRows = (await phone.nodes()).filter(
          n => label(n).includes('vs Offline Owls') && phone.onScreen(n)
        ).length
        await ctx.checkpoint(
          'team-offline',
          {
            expect: [{ text: '.*vs Offline Owls.*' }],
            readBack: async () => {
              expect(teamRows, 'the team’s schedule rows').greaterThanOrEqual(1)
            },
            golden
          },
          phone.m
        )
        await phone.openFromHome(
          new RegExp(`^${NAMES.unopened}$`),
          `teams/${world.unopenedTeam}`,
          'Schedule'
        )
        const heronRows = (await phone.nodes()).filter(
          n =>
            /vs |@ /.test(label(n)) &&
            (n.type ?? '').includes('Button') &&
            phone.aboveTabBar(n) &&
            phone.upper(0.8)(n)
        ).length
        await ctx.checkpoint(
          'unopened-team-offline',
          {
            readBack: async () => {
              expect(heronRows, 'the unopened team has no stored games').equals(
                0
              )
            },
            golden
          },
          phone.m
        )
        await phone.openFromHome(
          DIVISION_ROW,
          `divisions/${world.division}`,
          'Schedule'
        )
        await phone.waitFor(new RegExp(`^${NAMES.division}$`), SLOW)
        await pauseMs(3000)
        const divisionRows = (await phone.nodes()).filter(
          n =>
            /Offline Owls @ Offline Falcons|Offline Falcons/.test(label(n)) &&
            (n.type ?? '').includes('Button') &&
            phone.upper(0.82)(n) &&
            (n.bounds?.y ?? 0) > phone.screen.height * 0.4
        ).length
        await ctx.checkpoint(
          'division-offline',
          {
            expect: [{ text: NAMES.division }],
            readBack: async () => {
              expect(
                divisionRows,
                'the division’s schedule rows'
              ).greaterThanOrEqual(1)
            },
            golden
          },
          phone.m
        )
        await phone.openFromHome(
          new RegExp(`^${NAMES.league}$`),
          `leagues/${world.league}`
        )
        // A league opens on its first tab; its divisions are under Divisions.
        await phone.tap(/^Divisions$/)
        await pauseMs(2000)
        await ctx.checkpoint(
          'league-offline',
          {
            expect: [
              { text: NAMES.league },
              { text: `Open ${NAMES.division}` }
            ],
            golden
          },
          phone.m
        )

        // The past game's stored poster, the upcoming event and scoring
        const lit = await pastGameVideos(phone)
        await ctx.checkpoint(
          'game-offline',
          {
            readBack: async () => {
              expect(
                lit,
                'the stored poster is drawn, not a black box with a spinner'
              ).greaterThan(0.2)
            },
            golden
          },
          phone.m
        )
        const event = await phone.openUpcomingEvent(SLOW)
        await pauseMs(1500)
        await ctx.checkpoint(
          'upcoming-event-offline',
          {
            expect: [{ text: 'Score' }],
            readBack: async () => {
              expect(event, 'the upcoming event opens').equals(true)
            },
            golden
          },
          phone.m
        )
        const scoring = await phone.openScoring(SLOW)
        await pauseMs(2000)
        await ctx.checkpoint(
          'scoring-offline',
          {
            expect: [{ text: 'Open scoring menu' }],
            readBack: async () => {
              expect(scoring, 'scoring opens on the event').equals(true)
            },
            golden
          },
          phone.m
        )
      })
    },

    'relaunch-banners': async ctx => {
      // The coach-game world's scorekeeper, as the legacy offline sync story ran it.
      await ctx.fixture('coach-game')
      const phone = await openOfflinePhone(ctx, 'scorekeeper')
      await whileShaped(phone.m, async () => {
        await phone.waitFor(/^Hosts$/, 30000)
        await phone.openTabRoot('schedule')
        await phone.waitFor(/^Visitors/, 30000)
        // Prefetch runs after Home's lists: time for it to store the game.
        await pauseMs(10000)
        await drop(phone.m)
        await phone.relaunch(4000)
        await phone.openTabRoot('home')
        await phone.waitFor(/^offlineBanner$/, 30000)
        await pauseMs(1000)
        await bannerCheckpoint(ctx, phone, 'home-banner')
        await phone.openTabRoot('schedule')
        await pauseMs(1000)
        await ctx.checkpoint(
          'schedule-banner',
          { expect: [{ id: 'offlineBanner' }, { text: 'Upcoming' }], golden },
          phone.m
        )
      })
    }
  }
})
