import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  addUmpire,
  assign,
  copyGame,
  insert,
  newId,
  stackSql,
  update
} from '../../../rigs/umpires/seed'
import { DESKTOP, moved, signedIn } from '../../../rigs/umpires/session'
import { address, chooseTime, contains, tap } from '../../../rigs/umpires/web'

/**
 * The umpire schedule across leagues: the administrator reaches the
 * leaderboard from the league's settings and finds a completed game
 * credited; an umpire of two leagues switches between them from the
 * header, each opening unfiltered in its own default view, and a filter's
 * end before its start is refused.
 */

export default defineHarness({
  id: 'umpires/management/league-schedule',
  title:
    'The umpire schedule shows the leaderboard and switches between an umpire’s leagues',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/umpires/UmpireLeaderboardView.tsx',
    'src/app/umpires/UmpireSettingsCard.tsx',
    'src/server/umpires/schedule.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    leaderboard: async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      const final = await copyGame(sql, ids.game, {
        start_at: moved(world, '2027-03-22T12:00:00Z'),
        end_at: moved(world, '2027-03-22T14:00:00Z'),
        venue: null,
        notes: null,
        status: 'final'
      })
      await assign(
        sql,
        final,
        `${ids.plate}:1`,
        accounts.uma.userId,
        accounts.uma.userId,
        ids.hawks
      )
      const web = await signedIn(ctx, world, 'ada', DESKTOP, {
        path: `/groups/league/${ids.league}/settings`
      })
      await tap(web, 'Umpire schedule')
      await tap(web, 'Leaderboard', 'tab')
      await contains(web, 'COMPLETED GAMES')
      await contains(web, 'Uma L')
      await ctx.checkpoint(
        'leaderboard',
        { expect: [{ text: 'COMPLETED GAMES' }, { text: '.*Uma L.*' }] },
        web.m
      )
    },

    'league-switcher': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      await insert(sql, 'scope_roles', {
        id: newId('rol'),
        user_id: accounts.uma.userId,
        scope_type: 'league',
        scope_id: ids.league,
        role: 'admin'
      })
      await update(
        sql,
        'leagues',
        { umpire_management: true },
        { id: ids.visitors }
      )
      await addUmpire(
        sql,
        ids.visitors,
        accounts.uma.userId,
        accounts.lou.userId
      )
      const web = await signedIn(ctx, world, 'uma', DESKTOP, { path: '/' })
      await tap(web, 'Umpire Schedule')
      await contains(web, 'Demo Visitors')
      // The league switcher is a row of leagues in the header.
      await web.m.assertVisible({ text: 'Demo Visitors', timeout: 15000 })
      await tap(web, 'Schedule filters')
      await tap(web, 'majors')
      await tap(web, 'Apply filters')
      await tap(web, 'Demo Visitors')
      await contains(web, 'No games match this schedule.')
      // A switch opens the league in its own default view, unfiltered.
      expect((await address(web)).searchParams.has('view')).equals(false)
      expect((await address(web)).searchParams.has('levels')).equals(false)
      await tap(web, 'Schedule filters')
      await chooseTime(web, 'Start time', '18:00')
      await chooseTime(web, 'End time', '17:00')
      await contains(web, 'End time must be after start time.')
      await ctx.checkpoint(
        'end-before-start',
        { expect: [{ text: 'End time must be after start time.' }] },
        web.m
      )
      await tap(web, 'Cancel')
    }
  }
})
