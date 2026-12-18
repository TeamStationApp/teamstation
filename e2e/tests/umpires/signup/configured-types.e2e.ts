import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { addType, leaderboard, saveNote } from '../../../rigs/umpires/api'
import {
  addUmpire,
  assign,
  certify,
  insert,
  newId,
  rows,
  stackSql,
  update
} from '../../../rigs/umpires/seed'
import { openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { notesState } from '../../../rigs/umpires/setups'
import {
  allText,
  contains,
  element,
  present,
  reveal,
  tap,
  tapCss,
  until
} from '../../../rigs/umpires/web'

/**
 * Signing up on a league's own umpire types: an umpire reads the game's
 * notes but cannot edit them, signs up for the 1st slot and is counted on
 * the leaderboard; a coach of another division of the league signs up too
 * (#345); and that coach, accepted into the league, opens an umpire's
 * league card from the game (#347).
 */

/** The coach of Demo Playoffs alone: Bobby, its umpire too, certified for Plate. */
async function divisionCoach(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const { ids, accounts } = world
  const sql = stackSql(ctx)
  await insert(sql, 'scope_roles', {
    id: newId('rol'),
    user_id: accounts.bobby.userId,
    scope_type: 'division',
    scope_id: ids.playoffs,
    role: 'coach',
    granted_by: accounts.ada.userId,
    granted_at: new Date().toISOString()
  })
  await addUmpire(sql, ids.league, accounts.bobby.userId, accounts.ada.userId)
  await certify(sql, accounts.bobby.userId, ids.majors, ids.plate)
}

export default defineHarness({
  id: 'umpires/signup/configured-types',
  title:
    'Umpires and division coaches sign up on the league’s own umpire types, and open each other’s league cards',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireSignup.tsx',
    'src/app/umpires/GameUmpires.tsx',
    'src/server/umpires/assignments.ts',
    'src/server/umpires/affiliations.ts'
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
    'umpire-signs-up': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      const notes = await notesState(sql, world)
      const admin = await signedIn(ctx, world, 'ada', WIDE, {
        path: `/umpires/${ids.league}?view=league`
      })
      // A new type is required once in every division with requirements; as
      // legacy's requirements screen did, Demo Regular asks one more, an
      // optional 1st, so its two 1st slots read "1st 1" and "1st 2".
      const first = await addType(admin, ids.league, '1st')
      await update(
        sql,
        'division_umpire_type_requirements',
        { optional_count: 1 },
        { division_id: ids.regular, type_id: first.id }
      )
      await certify(sql, accounts.uma.userId, ids.majors, first.id)
      await saveNote(admin, ids.game, notes.contact, '', 'Gate A')
      const web = await signedIn(ctx, world, 'uma', WIDE, {
        path: `/umpires/${ids.league}`
      })
      await contains(web, 'Sign Up')
      expect(await present(web, '[data-testid^="umpire-note-"]')).equals(false)
      await contains(web, 'Gate A')
      await tapCss(web, '[aria-label^="Sign Up, 1st 1,"]')
      await contains(web, 'Confirm')
      await tap(web, 'Confirm')
      // Uma reads her own assignment in full.
      await element(web, `[aria-label="Uma Lee, ${first.id}:1"]`)
      await openPath(ctx, web, `/games/${ids.game}`, 'UMPIRES')
      await reveal(web, '[data-testid="game-umpires"]')
      await ctx.checkpoint(
        'game-umpires',
        {
          expect: [{ text: 'UMPIRES' }],
          readBack: async () => {
            expect(
              (await leaderboard(admin, ids.league)).scheduled.find(
                p => p.userId === accounts.uma.userId
              )?.count
            ).equals(1)
          }
        },
        web.m
      )
    },

    // A coach of the playoffs division only (no membership, role or roster
    // in the regular division) signs up for a regular-season game (#345).
    'division-coach': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      await divisionCoach(ctx, world)
      const web = await signedIn(ctx, world, 'bobby', WIDE, {
        path: `/umpires/${ids.league}`
      })
      await contains(web, 'Sign Up')
      await tapCss(web, '[aria-label^="Sign Up, Plate,"]')
      await contains(web, 'Confirm')
      await tap(web, 'Confirm')
      // Bobby reads his own name in full.
      await element(web, `[aria-label="Bobby Lee, ${ids.plate}:1"]`)
      await ctx.checkpoint(
        'coach-signed-up',
        {
          expect: [{ text: '.*Bobby.*' }],
          readBack: async () => {
            expect(
              await rows(
                stackSql(ctx),
                'select user_id from umpire_assignments where game_id = $1 and slot = $2',
                [ids.game, `${ids.plate}:1`]
              )
            ).deep.equals([{ user_id: accounts.bobby.userId }])
          }
        },
        web.m
      )
    },

    // From the game's Info tab, Uma's league card opens for Bobby, accepted
    // into the league as the playoffs coach, who neither manages its people
    // nor is Uma (#347).
    'league-card': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      await divisionCoach(ctx, world)
      await assign(
        stackSql(ctx),
        ids.game,
        `${ids.field}:1`,
        accounts.uma.userId,
        accounts.uma.userId
      )
      const web = await signedIn(ctx, world, 'bobby', WIDE, {
        path: `/games/${ids.game}`
      })
      await contains(web, 'UMPIRES')
      await reveal(web, '[data-testid="game-umpires"]')
      await tapCss(
        web,
        `[data-testid="umpire-person-${accounts.uma.userId}"] [role="button"]`
      )
      await until(
        web,
        (path: string) => location.pathname === path,
        `/leagues/${ids.league}/people/${accounts.uma.userId}`
      )
      await contains(web, 'Uma Lee')
      expect(await allText(web)).not.contains('ROLES')
      await ctx.checkpoint(
        'league-card',
        { expect: [{ text: '.*Uma Lee.*' }] },
        web.m
      )
    }
  }
})
