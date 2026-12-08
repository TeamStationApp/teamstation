import { expect } from 'chai'

import { umpireDate } from '../../../../src/common/umpireTime'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  addUmpire,
  assign,
  certify,
  copyGame,
  gameTimes,
  insert,
  newId,
  rows,
  stackSql
} from '../../../rigs/umpires/seed'
import {
  DESKTOP,
  moved,
  NARROW,
  openPath,
  signedIn
} from '../../../rigs/umpires/session'
import {
  contains,
  element,
  present,
  tap,
  tapCss
} from '../../../rigs/umpires/web'

/**
 * An umpire signs up from the umpire schedule: the header's Umpire Schedule
 * row, the sign-up that warns of a player's game at the same time, a ward
 * signed up and credited to a team past a conflict, and an assignment
 * removed by its umpire before the game and by the league's administrator
 * after it began.
 */

const assignments = async (
  ctx: HarnessContext,
  games: string[]
): Promise<Array<Record<string, unknown>>> =>
  await rows(
    stackSql(ctx),
    'select game_id, slot, user_id, credit_team_id from umpire_assignments where game_id = any($1) order by game_id',
    [games]
  )

export default defineHarness({
  id: 'umpires/management/signup',
  title:
    'An umpire signs up for games, signs up a ward past a conflict, and removes an assignment',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/umpires/UmpireSignup.tsx',
    'src/app/umpires/GameUmpires.tsx',
    'src/server/umpires/assignments.ts',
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Uma's header names Umpire Schedule, never "Umpire schedule"; her
    // sign-up warns that Billy plays then; the game names her in full.
    'header-and-signup': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids } = world
      const web = await signedIn(ctx, world, 'uma', DESKTOP, { path: '/' })
      await element(web, '[aria-label="Umpire Schedule"]')
      expect(await present(web, '[aria-label="Umpire schedule"]')).equals(false)
      await tap(web, 'Umpire Schedule')
      await contains(
        web,
        umpireDate(gameTimes(world).start, 'America/Los_Angeles')
      )
      await tapCss(web, '[aria-label^="Sign Up, Plate"]')
      await contains(web, 'already playing then')
      await tap(web, 'Confirm')
      await element(
        web,
        `[data-testid="umpire-game-${ids.game}"] [aria-label="Uma Lee, ${ids.plate}:1"]`
      )
      expect(await assignments(ctx, [ids.game])).length(1)
      await openPath(ctx, web, `/games/${ids.game}`)
      // Her row's title, then its position.
      await contains(web, 'Uma Lee\nPlate')
      await web.m.scrollUntilVisible({
        element: { text: 'Umpires' },
        direction: 'down'
      })
      await ctx.checkpoint(
        'game-umpires',
        { expect: [{ text: 'Umpires' }] },
        web.m
      )
      const narrow = await signedIn(ctx, world, 'uma', NARROW, { path: '/' })
      await element(narrow, '[aria-label="Umpire Schedule"]')
      await ctx.checkpoint(
        'header-narrow',
        { expect: [{ text: '.*Home.*' }] },
        narrow.m
      )
    },

    // Bobby, Uma's ward and an Owls player certified for Field, signed up
    // by her for the game's Field slot past his own game, and credited to
    // Demo Hawks.
    'conflict-credit': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      const owls = newId('tem')
      await insert(sql, 'teams', { id: owls, name: 'Demo Owls' })
      await insert(sql, 'division_teams', {
        division_id: ids.regular,
        team_id: owls,
        active: true
      })
      await insert(sql, 'memberships', {
        id: newId('mem'),
        team_id: owls,
        user_id: accounts.bobby.userId,
        is_player: true,
        role: 'member'
      })
      await addUmpire(
        sql,
        ids.league,
        accounts.bobby.userId,
        accounts.ada.userId
      )
      await certify(sql, accounts.bobby.userId, ids.majors, ids.field)
      await copyGame(sql, ids.game, {
        start_at: moved(world, '2027-04-03T21:50:00Z'),
        end_at: moved(world, '2027-04-03T23:50:00Z'),
        venue: null,
        notes: null
      })
      const row = `[data-testid="umpire-game-${ids.game}"]`
      const web = await signedIn(ctx, world, 'uma', DESKTOP, {
        path: `/umpires/${ids.league}`
      })
      await contains(web, 'Field')
      await tapCss(web, `${row} [aria-label="Conflict"]`)
      await contains(web, 'Billy Lee')
      await tap(web, 'Cancel')
      await tapCss(web, `${row} [aria-label^="Sign Up, Field"]`)
      await contains(web, 'Bobby Lee')
      await contains(web, 'not certified for Field')
      await tap(web, 'Demo Hawks')
      await tap(web, 'Confirm')
      await element(web, `${row} [aria-label="Bobby Lee, ${ids.field}:1"]`)
      await ctx.checkpoint(
        'ward-signed-up',
        {
          expect: [{ text: '.*Bobby.*' }],
          readBack: async () => {
            const [held] = await assignments(ctx, [ids.game])
            expect(held.user_id).equals(accounts.bobby.userId)
            expect(held.credit_team_id).equals(ids.hawks)
          }
        },
        web.m
      )
    },

    // Uma removes her assignment to a game ahead, but not to one that began
    // an hour ago (the page's clock); the league's administrator may.
    'remove-assignment': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      const started = await copyGame(sql, ids.game, {
        start_at: moved(world, '2027-04-01T11:00:00Z'),
        end_at: moved(world, '2027-04-01T13:00:00Z'),
        venue: null,
        notes: null,
        status: 'scheduled'
      })
      for (const game of [started, ids.game])
        await assign(
          sql,
          game,
          `${ids.plate}:1`,
          accounts.uma.userId,
          accounts.uma.userId,
          ids.hawks
        )
      const chip = (game: string): string =>
        `[data-testid="umpire-game-${game}"] [aria-label="Uma Lee, ${ids.plate}:1"]`
      const signUp = (game: string): string =>
        `[data-testid="umpire-game-${game}"] [aria-label^="Sign Up, Plate"]`
      const web = await signedIn(ctx, world, 'uma', DESKTOP, {
        path: `/umpires/${ids.league}`
      })
      await contains(web, 'Uma Lee')
      await tapCss(web, chip(ids.game))
      await contains(web, 'Go to profile page')
      await contains(web, 'Remove assignment')
      await tap(web, 'Remove assignment')
      await element(web, signUp(ids.game))
      await tapCss(web, chip(started))
      await contains(web, 'Go to profile page')
      expect(await present(web, '[aria-label="Remove assignment"]')).equals(
        false
      )
      await tap(web, 'Cancel')
      // The league's administrator reads its umpire in full.
      const admin = await signedIn(ctx, world, 'ada', DESKTOP, {
        path: `/umpires/${ids.league}?view=league`
      })
      await contains(admin, 'Uma Lee')
      await tapCss(admin, chip(started))
      await contains(admin, 'Remove assignment')
      await tap(admin, 'Remove assignment')
      await element(admin, signUp(started))
      await ctx.checkpoint(
        'removed',
        {
          expect: [{ text: '.*Sign Up.*' }],
          readBack: async () => {
            expect(await assignments(ctx, [started, ids.game])).length(0)
          }
        },
        admin.m
      )
    }
  }
})
