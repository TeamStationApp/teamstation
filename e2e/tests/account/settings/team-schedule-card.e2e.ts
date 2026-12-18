import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  contains,
  evaluate,
  EVENING_CLOCK,
  exists,
  go,
  openAs,
  type Opened,
  openSettings,
  sql,
  tap,
  waitForCss
} from './settingsScreens'

/**
 * The team schedule's Add Game (`settingsCleanup.e2e.ts`'s E4–E7 and
 * `settingsCleanup3.e2e.ts`'s E5): the score-blue button ends the schedule,
 * centred under its rows; it opens game creation; the team's staff see it and
 * a member does not; a coach adds a practice through it; an empty schedule
 * keeps it.
 */

/** Bluebirds, three more games against Orchard Owls, a coach and a member. */
async function bluebirds(ctx: HarnessContext): Promise<Opened> {
  const opened = await openSettings(ctx, {
    emulation: { clock: EVENING_CLOCK }
  })
  const { ids, nonce, world } = opened
  await sql(ctx, 'update teams set name = $2 where id = $1', [
    ids.teamA,
    `Bluebirds ${nonce}`
  ])
  for (let index = 0; index < 3; index++)
    await sql(
      ctx,
      `insert into games (id, home_team_id, away_team_id, division_id, start_at, status)
       values ($1, $2, $3, null, $4, 'scheduled')`,
      [
        makeId('game'),
        ids.teamA,
        ids.teamB,
        new Date(`2027-03-${20 + index}T19:00:00Z`).toISOString()
      ]
    )
  await sql(
    ctx,
    `insert into scope_roles (id, scope_type, scope_id, user_id, role, granted_at)
     values ($1, 'team', $2, $3, 'coach', now())`,
    [makeId('scopeRole'), ids.teamA, world.accounts.coach.userId]
  )
  await sql(
    ctx,
    `insert into memberships (id, team_id, user_id, role, is_player)
     values ($1, $2, $3, 'member', false)`,
    [makeId('membership'), ids.teamA, world.accounts.member.userId]
  )
  return opened
}

function schedulePath(opened: Opened): string {
  return `/teams/${opened.ids.teamA}?tab=schedule`
}

export default defineHarness({
  id: 'account/settings/team-schedule-card',
  title:
    'The team schedule ends with Add Game for its staff, which creates a game or a practice',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupGameSchedule.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/server/routes/events.ts',
    'src/app/components/AddEventCard.tsx'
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
  faults: [],
  manual: false,
  scenarios: {
    'add-game-under-rows': async ctx => {
      const opened = await bluebirds(ctx)
      const { web } = opened
      await go(opened, web, schedulePath(opened), 'Add Game')
      await web.m.scrollUntilVisible({ element: { text: 'Add Game' } })
      // The schedule ends with Add Game, centred under the rows.
      const size = await evaluate(web, () => {
        const button = document.querySelector('[data-testid="add-game-button"]')
        const row = document.querySelector('[data-testid="scheduleGame"]')
        if (button == null || row == null) throw new Error('No Add Game or row')
        const b = button.getBoundingClientRect()
        const r = row.getBoundingClientRect()
        return {
          centre: b.x + b.width / 2,
          rowCentre: r.x + r.width / 2,
          below: b.top - r.bottom
        }
      })
      expect(Math.abs(size.centre - size.rowCentre)).lessThan(1)
      expect(size.below).greaterThan(0)
      await ctx.checkpoint('schedule-ends-with-add-game', {
        expect: [{ text: 'Add Game' }]
      })
      await tap(web, 'Add Game')
      await contains(web, 'Create Game')
      await tap(web, 'Back')
      await contains(web, 'Add Game')
      // Staff see Add Game; a member of the team does not.
      for (const [role, allowed] of [
        ['coach', true],
        ['member', false]
      ] as const) {
        const other = await openAs(ctx, opened, role)
        await go(
          opened,
          other,
          schedulePath(opened),
          `Bluebirds ${opened.nonce}`
        )
        await waitForCss(other, '[data-testid="scheduleGame"]')
        expect(
          await exists(other, '[data-testid="add-game-button"]'),
          role
        ).equals(allowed)
        await ctx.checkpoint(
          `schedule-as-${role}`,
          { expect: [{ text: 'Add Game', absent: !allowed }] },
          other.m
        )
        await other.close()
      }
    },
    'coach-adds-practice': async ctx => {
      const opened = await bluebirds(ctx)
      const coach = await openAs(ctx, opened, 'coach')
      await go(opened, coach, schedulePath(opened), 'Add Game')
      await coach.m.scrollUntilVisible({ element: { text: 'Add Game' } })
      await tap(coach, 'Add Game')
      await contains(coach, 'Create Game')
      await coach.m.tapOn({
        css: '[role="radio"][aria-label*="Practice"]',
        timeout: 10000
      })
      await contains(coach, 'Create Practice')
      await coach.m.scrollUntilVisible({ element: { text: 'Create event' } })
      await tap(coach, 'Create event')
      await coach.web.waitFor(() => location.pathname.startsWith('/games/'), {
        timeout: 20000
      })
      await contains(coach, 'Practice')
      await ctx.checkpoint(
        'practice-created',
        {
          expect: [{ text: '.*Practice.*' }],
          readBack: async () => {
            const rows = await sql(
              ctx,
              `select id from team_events where team_id = $1 and event_type = 'practice'`,
              [opened.ids.teamA]
            )
            // The world's own practice, and the one just made.
            expect(rows).lengthOf(2)
          }
        },
        coach.m
      )
      await go(opened, coach, schedulePath(opened), 'Practice')
    },
    'empty-schedule-keeps-add-game': async ctx => {
      const opened = await openSettings(ctx)
      const { web, ids, nonce } = opened
      await sql(ctx, 'update teams set name = $2 where id = $1', [
        ids.standaloneTeam,
        `Wrens ${nonce}`
      ])
      await go(
        opened,
        web,
        `/teams/${ids.standaloneTeam}?tab=schedule`,
        'No games scheduled'
      )
      await contains(web, 'Add Game')
      await ctx.checkpoint('empty-schedule', {
        expect: [{ text: '.*No games scheduled.*' }, { text: 'Add Game' }]
      })
    },
    'add-game-score-blue': async ctx => {
      const opened = await openSettings(ctx, {
        emulation: { clock: EVENING_CLOCK }
      })
      const { web, ids } = opened
      // The team schedule's add action is the score-blue Add Game button.
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}?tab=schedule`,
        'Add Game'
      )
      await web.m.scrollUntilVisible({ element: { text: 'Add Game' } })
      const background = await evaluate(
        web,
        (css: string) =>
          getComputedStyle(document.querySelector(css)!).backgroundColor,
        '[data-testid="add-game-button"]'
      )
      expect(background).equals('rgb(29, 78, 216)')
      await tap(web, 'Add Game')
      await contains(web, 'Choose Away Team')
      await ctx.checkpoint('add-game-opens-creation', {
        expect: [{ text: '.*Choose Away Team.*' }]
      })
    }
  }
})
