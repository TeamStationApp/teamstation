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
  division: string
  playoffs: string
  long: string
}

/**
 * The world as `settingsCleanup4` saw it: Winter Weekends' participants are
 * Winter Wolves, the standalone team and an external team with a long name.
 */
async function rows(
  ctx: HarnessContext,
  size?: { width: number; height: number }
): Promise<Rows> {
  const opened = await openSettings(ctx, { size })
  const { web, ids, nonce } = opened
  await go(opened, web, '/account', 'EMAIL ADDRESSES')
  const long = `Willow Woods Westward Wanderers ${nonce}`
  const made = await api(web, 'POST', '/teams', {
    kind: 'team',
    name: long,
    external: true,
    custodian: { kind: 'division', id: ids.divisionA },
    idempotencyKey: `rows-long-team-${nonce}`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  for (const team of [ids.standaloneTeam, made.body.id as string])
    await sql(
      ctx,
      'insert into division_teams (division_id, team_id, active) values ($1, $2, true)',
      [ids.divisionA, team]
    )
  return {
    ...opened,
    team: `Winter Wolves ${nonce}`,
    league: `Willow Woods ${nonce}`,
    division: `Winter Weekends ${nonce}`,
    playoffs: `Spring Playoffs ${nonce}`,
    long
  }
}

async function active(
  ctx: HarnessContext,
  division: string,
  team: string
): Promise<boolean> {
  const [row] = await sql(
    ctx,
    'select active from division_teams where division_id = $1 and team_id = $2',
    [division, team]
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

/**
 * Every relationship row on the page: its height, and how far the middle of
 * its action stands from its own.
 */
async function actionsOffMiddle(
  web: Opened['web']
): Promise<Array<{ height: number; off: number }>> {
  return await evaluate(
    web,
    (css: string) =>
      [...document.querySelectorAll(css)].flatMap(node => {
        const buttons = node.querySelectorAll('[role="button"]')
        if (buttons.length === 0) return []
        const row = node.getBoundingClientRect()
        const action = buttons[buttons.length - 1].getBoundingClientRect()
        return [
          {
            height: row.height,
            off: action.top + action.height / 2 - (row.top + row.height / 2)
          }
        ]
      }),
    '[data-testid="relationship-action-row"]'
  )
}

export default defineHarness({
  id: 'account/settings/relationships',
  title:
    'A division, team or league ends a relationship only after its confirmation, and Cancel writes nothing',
  kind: 'e2e',
  covers: [
    'src/app/components/ActionRow.tsx',
    'src/app/screens/ParticipationList.tsx',
    'src/app/screens/DivisionParticipations.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/useBreakParent.tsx',
    'src/server/routes/groups.ts',
    'src/server/routes/divisions.ts'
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
    'division-ends-participation': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const end = `End participation for ${opened.team}`
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        'PARTICIPATING TEAMS'
      )
      await near(web, end)
      await ctx.checkpoint('division-participants', {
        expect: [{ text: literal(end) }]
      })
      await tap(web, end)
      await contains(web, `${end} in ${opened.division}?`)
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
      await tap(web, 'Cancel')
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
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
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
      await tap(web, end)
      await tap(web, 'Confirm end participation')
      await ctx.checkpoint('participation-ended', {
        expect: [{ text: 'PARTICIPATING TEAMS' }],
        readBack: async () => {
          await eventually(async () => {
            expect(await active(ctx, ids.divisionA, ids.teamA)).equals(false)
          })
          // Only the selected team's participation ended.
          expect(await active(ctx, ids.divisionA, ids.standaloneTeam)).equals(
            true
          )
          // The division managed the team too, and that ended with it.
          expect(
            (await parents(opened, ids.teamA)).map(row => row.id)
          ).deep.equals([ids.leagueA])
          const division = await api(web, 'GET', `/divisions/${ids.divisionA}`)
          expect(division.body.games).lengthOf(3)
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
        'DIVISION PARTICIPATIONS'
      )
      await near(web, `Leave division ${opened.division}`)
      await ctx.checkpoint('team-relationships', {
        expect: [{ text: literal(`Leave division ${opened.division}`) }]
      })
      await tap(web, `Leave division ${opened.playoffs}`)
      await tap(web, 'Cancel')
      expect(await active(ctx, ids.playoffs, ids.teamA)).equals(true)
      await tap(web, `Leave division ${opened.playoffs}`)
      await tap(web, `Leave ${opened.playoffs}`)
      await ctx.checkpoint('left-playoffs', {
        expect: [
          { text: literal(`Leave division ${opened.playoffs}`), absent: true }
        ],
        readBack: async () => {
          await eventually(async () => {
            expect(await active(ctx, ids.playoffs, ids.teamA)).equals(false)
          })
          expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
        }
      })
    },
    'team-leaves-division': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const leave = `Leave division ${opened.division}`
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await near(web, leave)
      await ctx.checkpoint('division-participations', {
        expect: [{ text: literal(leave) }]
      })
      await tap(web, leave)
      await contains(web, `Leave ${opened.division}?`)
      await ctx.checkpoint('leave-division', {
        expect: [{ text: `.*${literal(`Leave ${opened.division}?`)}.*` }]
      })
      await tap(web, 'Cancel')
      const before = await parents(opened, ids.teamA)
      expect(await active(ctx, ids.divisionA, ids.teamA)).equals(true)
      await tap(web, leave)
      await web.m.tapOn({
        css: '[data-testid="confirm-division-departure"]',
        timeout: 15000
      })
      await web.web.waitFor(
        (label: string) =>
          document.querySelector(`[aria-label="${label}"]`) == null,
        { timeout: 15000 },
        leave
      )
      await ctx.checkpoint('division-left', {
        expect: [{ text: literal(leave), absent: true }],
        readBack: async () => {
          const updated = await api(web, 'GET', `/teams/${ids.teamA}`)
          // The division managed the team, and that ended with it. Its other
          // parents, its other division and its scheduled game stay.
          expect(before.some(row => row.id === ids.divisionA)).equals(true)
          expect(updated.body.parents).deep.equals(
            before.filter(row => row.id !== ids.divisionA)
          )
          expect(
            (updated.body.participatingDivisions as Array<{ id: string }>).some(
              division => division.id === ids.playoffs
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
        `/groups/league/${ids.leagueA}?tab=divisions`,
        opened.playoffs
      )
      await ctx.checkpoint('league-divisions', {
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
    'division-row-break': async ctx => {
      const opened = await rows(ctx)
      const { web, ids } = opened
      const leave = `Leave ${opened.team} from ${opened.division}`
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}?tab=teams`,
        opened.team
      )
      await ctx.checkpoint('division-teams', {
        expect: [{ text: `.*${literal(opened.team)}.*` }]
      })
      await tap(web, leave)
      await contains(web, 'Review relationship changes')
      await tap(web, 'Cancel')
      expect(
        (await parents(opened, ids.teamA)).some(row => row.id === ids.divisionA)
      ).equals(true)
      await tap(web, leave)
      await tap(web, 'Break relationship')
      await ctx.checkpoint('division-parent-broken', {
        expect: [{ text: literal(leave), absent: true }],
        readBack: async () => {
          await eventually(async () => {
            expect(
              (await parents(opened, ids.teamA)).some(
                row => row.id === ids.divisionA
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
        `/groups/division/${opened.ids.divisionA}?tab=teams`,
        opened.team
      )
      expect(
        await labelled(visitor, `Leave ${opened.team} from ${opened.division}`)
      ).equals(false)
      await ctx.checkpoint(
        'visitor-sees-no-leave',
        {
          expect: [
            {
              text: literal(`Leave ${opened.team} from ${opened.division}`),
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
        `/groups/division/${opened.ids.divisionA}/settings`,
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
    'leave-centred': async ctx => {
      const opened = await rows(ctx, { width: 320, height: 874 })
      const { web, ids } = opened
      const centred = async (atLeast: number): Promise<void> => {
        const found = await actionsOffMiddle(web)
        expect(found.length).at.least(atLeast)
        // A row no taller than its button would pass wherever that stood.
        expect(Math.max(...found.map(row => row.height))).above(80)
        for (const row of found) expect(Math.abs(row.off)).at.most(1)
      }
      const leave = `Leave division ${opened.division}`
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await near(web, leave)
      await ctx.checkpoint('team-leaves', {
        expect: [{ text: literal(leave) }],
        readBack: async () => {
          await centred(4)
        }
      })
      await web.m.takeScreenshot(ctx.artifact('leave-row.png'))
      const end = `End participation for ${opened.long}`
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        'PARTICIPATING TEAMS'
      )
      await near(web, end)
      await ctx.checkpoint('division-ends', {
        expect: [{ text: literal(end) }],
        readBack: async () => {
          await centred(3)
        }
      })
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
