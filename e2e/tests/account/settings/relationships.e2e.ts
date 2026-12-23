/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Code that runs in the page is serialized without the test transform's helpers, so it spells out `??` as a ternary. */
import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  CANCEL_BLUE,
  contains,
  evaluate,
  go,
  labelled,
  literal,
  near,
  openAs,
  type Opened,
  openSettings,
  PHONE,
  sql,
  tap,
  waitForCss
} from './settingsScreens'

/**
 * Leaving and ending relationships between groups
 * (`settingsCleanup4.e2e.ts`'s E1–E4, its read-only visitor and narrow rows,
 * `settingsCleanup3.e2e.ts`'s E1 and `settingsCleanup2.e2e.ts`'s E2): each
 * asks first, its Cancel (and Escape) writing nothing, and the confirmed one
 * changes only the relationship it names.
 */

interface Rows extends Opened {
  team: string
  league: string
  season: string
  playoffs: string
  long: string
}

/**
 * The world as `settingsCleanup4` saw it: Winter Weekends' participants are
 * Winter Wolves, the standalone team and an external team with a long name.
 */
async function rows(ctx: HarnessContext): Promise<Rows> {
  const opened = await openSettings(ctx)
  const { web, ids, nonce } = opened
  await go(opened, web, '/account', 'EMAIL ADDRESSES')
  const long = `Willow Woods Westward Wanderers ${nonce}`
  const made = await api(web, 'POST', '/teams', {
    kind: 'team',
    name: long,
    external: true,
    custodian: { kind: 'season', id: ids.seasonA },
    idempotencyKey: `rows-long-team-${nonce}`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  for (const team of [ids.standaloneTeam, made.body.id as string])
    await sql(
      ctx,
      'insert into season_teams (season_id, team_id, active) values ($1, $2, true)',
      [ids.seasonA, team]
    )
  return {
    ...opened,
    team: `Winter Wolves ${nonce}`,
    league: `Willow Woods ${nonce}`,
    season: `Winter Weekends ${nonce}`,
    playoffs: `Spring Playoffs ${nonce}`,
    long
  }
}

async function active(
  ctx: HarnessContext,
  season: string,
  team: string
): Promise<boolean> {
  const [row] = await sql(
    ctx,
    'select active from season_teams where season_id = $1 and team_id = $2',
    [season, team]
  )
  return row.active as boolean
}

async function parents(
  opened: Opened,
  team: string
): Promise<Array<{ id: string }>> {
  const read = await api(opened.web, 'GET', `/teams/${team}`)
  expect(read.status).equals(200)
  return read.body.parents
}

export default defineHarness({
  id: 'account/settings/relationships',
  title:
    'A season, team or league ends a relationship only after its confirmation, and Cancel writes nothing',
  kind: 'e2e',
  covers: [
    'src/app/screens/ParticipationList.tsx',
    'src/app/screens/SeasonParticipations.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/SeasonPresentation.tsx',
    'src/app/screens/useBreakParent.tsx',
    'src/server/routes/groups.ts',
    'src/server/routes/seasons.ts'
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
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'season-ends-participation': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const end = `End participation for ${opened.team}`
      await go(
        opened,
        web,
        `/groups/season/${ids.seasonA}/settings`,
        'PARTICIPATING TEAMS'
      )
      await near(web, end)
      await ctx.checkpoint('season-participants', {
        expect: [{ text: literal(end) }]
      })
      await tap(web, end)
      await contains(web, `${end} in ${opened.season}?`)
      expect(await active(ctx, ids.seasonA, ids.teamA)).equals(true)
      await tap(web, 'Cancel')
      expect(await active(ctx, ids.seasonA, ids.teamA)).equals(true)
      await tap(web, end)
      // Escape closes the sheet on show: pressed before it has opened, it
      // reaches no sheet, and the sheet then opens and stays.
      await waitForCss(web, '[aria-label="Confirm end participation"]', {
        visible: true
      })
      await web.m.waitForAnimationToEnd().catch(() => undefined)
      await web.m.pressKey({ key: 'Escape' })
      await waitForCss(web, '[aria-label="Confirm end participation"]', {
        hidden: true
      })
      expect(await active(ctx, ids.seasonA, ids.teamA)).equals(true)
      await tap(web, end)
      await tap(web, 'Confirm end participation')
      await ctx.checkpoint('participation-ended', {
        expect: [{ text: 'PARTICIPATING TEAMS' }],
        readBack: async () => {
          await eventually(async () => {
            expect(await active(ctx, ids.seasonA, ids.teamA)).equals(false)
          })
          // Only the selected team's participation ended.
          expect(await active(ctx, ids.seasonA, ids.standaloneTeam)).equals(
            true
          )
          expect(await parents(opened, ids.teamA)).lengthOf(2)
          const season = await api(web, 'GET', `/seasons/${ids.seasonA}`)
          expect(season.body.games).lengthOf(3)
        }
      })
    },
    'team-leaves-playoffs': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'SEASON PARTICIPATIONS'
      )
      await near(web, `Leave season ${opened.season}`)
      await ctx.checkpoint('team-relationships', {
        expect: [{ text: literal(`Leave season ${opened.season}`) }]
      })
      await tap(web, `Leave season ${opened.playoffs}`)
      await tap(web, 'Cancel')
      expect(await active(ctx, ids.playoffs, ids.teamA)).equals(true)
      await tap(web, `Leave season ${opened.playoffs}`)
      await tap(web, `Leave ${opened.playoffs}`)
      await ctx.checkpoint('left-playoffs', {
        expect: [
          { text: literal(`Leave season ${opened.playoffs}`), absent: true }
        ],
        readBack: async () => {
          await eventually(async () => {
            expect(await active(ctx, ids.playoffs, ids.teamA)).equals(false)
          })
          expect(await active(ctx, ids.seasonA, ids.teamA)).equals(true)
        }
      })
    },
    'team-leaves-season': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const leave = `Leave season ${opened.season}`
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await near(web, leave)
      await ctx.checkpoint('season-participations', {
        expect: [{ text: literal(leave) }]
      })
      await tap(web, leave)
      await contains(web, `Leave ${opened.season}?`)
      await ctx.checkpoint('leave-season', {
        expect: [{ text: `.*${literal(`Leave ${opened.season}?`)}.*` }]
      })
      await tap(web, 'Cancel')
      const before = await parents(opened, ids.teamA)
      expect(await active(ctx, ids.seasonA, ids.teamA)).equals(true)
      await tap(web, leave)
      await web.m.tapOn({
        css: '[data-testid="confirm-season-departure"]',
        timeout: 15000
      })
      await web.web.waitFor(
        (label: string) =>
          document.querySelector(`[aria-label="${label}"]`) == null,
        { timeout: 15000 },
        leave
      )
      await ctx.checkpoint('season-left', {
        expect: [{ text: literal(leave), absent: true }],
        readBack: async () => {
          const updated = await api(web, 'GET', `/teams/${ids.teamA}`)
          // Its parents, its other season and its scheduled game stay.
          expect(updated.body.parents).deep.equals(before)
          expect(
            (updated.body.participatingSeasons as Array<{ id: string }>).some(
              season => season.id === ids.playoffs
            )
          ).equals(true)
          const [game] = await sql(
            ctx,
            'select status from games where id = $1',
            [ids.gameScheduled]
          )
          expect(game.status).equals('scheduled')
        }
      })
    },
    'league-row-leave-cancel': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}?tab=seasons`,
        opened.playoffs
      )
      await ctx.checkpoint('league-seasons', {
        expect: [{ text: `.*${literal(opened.playoffs)}.*` }]
      })
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}?tab=teams`,
        opened.team
      )
      await tap(web, `Leave ${opened.team} from ${opened.league}`)
      await contains(web, 'Review relationship changes')
      await ctx.checkpoint('league-parent-confirm', {
        expect: [{ text: '.*Review relationship changes.*' }]
      })
      await tap(web, 'Cancel')
      expect(await parents(opened, ids.teamA)).lengthOf(2)
      await tap(web, `Open ${opened.team}`)
      await contains(web, opened.team)
      await web.web.waitFor(() => location.pathname.includes('/team'), {
        timeout: 15000
      })
    },
    'season-row-break': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const leave = `Leave ${opened.team} from ${opened.season}`
      await go(
        opened,
        web,
        `/groups/season/${ids.seasonA}?tab=teams`,
        opened.team
      )
      await ctx.checkpoint('season-teams', {
        expect: [{ text: `.*${literal(opened.team)}.*` }]
      })
      await tap(web, leave)
      await contains(web, 'Review relationship changes')
      await tap(web, 'Cancel')
      expect(
        (await parents(opened, ids.teamA)).some(row => row.id === ids.seasonA)
      ).equals(true)
      await tap(web, leave)
      await tap(web, 'Break relationship')
      await ctx.checkpoint('season-parent-broken', {
        expect: [{ text: literal(leave), absent: true }],
        readBack: async () => {
          await eventually(async () => {
            expect(
              (await parents(opened, ids.teamA)).some(
                row => row.id === ids.seasonA
              )
            ).equals(false)
          })
        }
      })
    },
    'read-only-visitor': async ctx => {
      const opened = await rows(ctx)
      const visitor = await openAs(ctx, opened, 'visitor')
      await go(
        opened,
        visitor,
        `/groups/season/${opened.ids.seasonA}?tab=teams`,
        opened.team
      )
      expect(
        await labelled(visitor, `Leave ${opened.team} from ${opened.season}`)
      ).equals(false)
      await ctx.checkpoint(
        'visitor-sees-no-leave',
        {
          expect: [
            {
              text: literal(`Leave ${opened.team} from ${opened.season}`),
              absent: true
            }
          ]
        },
        visitor.m
      )
    },
    'narrow-rows': async ctx => {
      const opened = await rows(ctx)
      const { web } = opened
      await web.resize({ width: 320, height: 874 })
      await go(
        opened,
        web,
        `/groups/season/${opened.ids.seasonA}/settings`,
        'PARTICIPATING TEAMS'
      )
      await near(web, `End participation for ${opened.long}`)
      await ctx.checkpoint('narrow-participants', {
        expect: [{ text: literal(`End participation for ${opened.long}`) }]
      })
      const found = await evaluate(
        web,
        (css: string) =>
          [...document.querySelectorAll(css)].map(node => {
            const action = node.querySelector<HTMLElement>(
              '[role="button"]:last-child'
            )
            const bounds =
              action == null ? null : action.getBoundingClientRect()
            return {
              width: bounds == null ? 0 : bounds.width,
              height: bounds == null ? 0 : bounds.height,
              right: bounds == null ? 0 : bounds.right,
              screen: innerWidth
            }
          }),
        '[data-testid="relationship-action-row"]'
      )
      expect(found.length).at.least(3)
      for (const row of found) {
        expect(row.width).at.least(48)
        expect(row.height).at.least(48)
        expect(row.right).at.most(row.screen)
      }
    },
    'parent-review-cancel': async ctx => {
      const opened = await openSettings(ctx, { size: PHONE })
      const { web, ids, nonce } = opened
      const team = `Bluebirds ${nonce}`
      const league = `Harbor League ${nonce}`
      await sql(ctx, 'update teams set name = $2 where id = $1', [
        ids.teamA,
        team
      ])
      await sql(ctx, 'update leagues set name = $2 where id = $1', [
        ids.leagueA,
        league
      ])
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await web.m.scrollUntilVisible({
        element: { text: literal(`Leave ${league}`) }
      })
      await tap(web, `Leave ${league}`)
      await contains(web, `will no longer manage ${team}`)
      await ctx.checkpoint('parent-cancel', {
        expect: [{ text: `.*${literal(`will no longer manage ${team}`)}.*` }]
      })
      // The review's Cancel, centred on the phone's width and in the secondary blue.
      const cancel = await evaluate(
        web,
        (css: string) => {
          const node = document.querySelector(css)!
          const r = node.getBoundingClientRect()
          const text =
            node.firstElementChild == null ? node : node.firstElementChild
          return {
            center: r.x + r.width / 2,
            color: getComputedStyle(text).color
          }
        },
        '[aria-label="Cancel"]'
      )
      expect(Math.abs(cancel.center - PHONE.width / 2)).lessThan(2)
      expect(cancel.color).equals(CANCEL_BLUE)
      await tap(web, 'Cancel')
      await contains(web, 'TEAM DETAILS')
      expect(await labelled(web, `Leave ${league}`)).equals(true)
    }
  }
})
