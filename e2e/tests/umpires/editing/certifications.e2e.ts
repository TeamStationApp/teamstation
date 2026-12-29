import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { certify, rows, type Sql, stackSql } from '../../../rigs/umpires/seed'
import { openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { editingState } from '../../../rigs/umpires/setups'
import { failure, STAND_IN, standIn } from '../../../rigs/umpires/standIn'
import {
  address,
  attribute,
  checkedBoxes,
  contains,
  fill,
  focus,
  saveSettled,
  tap,
  tapCss,
  until
} from '../../../rigs/umpires/web'

/**
 * Manage Umpires' draft on the web: a toggled certificate and its revert
 * leave nothing to save; a failed save keeps the draft and saves on the
 * next try; a range of rows takes a certificate at once; a save over
 * another's change offers a reload; a person found by search is added and
 * their profile opened; an umpire is revoked.
 */

interface Opened {
  world: FixtureManifest
  web: WebSession
  sql: Sql
  levels: { aa: string; aaa: string }
  path: string
}

async function openManage(ctx: HarnessContext): Promise<Opened> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const levels = await editingState(sql, world)
  const path = `/groups/league/${world.ids.league}/umpires`
  const web = await signedIn(ctx, world, 'ada', WIDE, {
    beforeLoad: STAND_IN,
    observeNetwork: true
  })
  await openPath(ctx, web, path, 'Select rows')
  return { world, web, sql, levels, path }
}

const select = async (web: WebSession, name: string): Promise<void> => {
  await tapCss(web, `[aria-label="Select ${name}"]`)
}

const saveDisabled = async (web: WebSession): Promise<string | null> =>
  await attribute(web, '[aria-label="Save"]', 'aria-disabled')

/** Taps Save, and waits for its PUT to answer 200 and for Save to settle. */
async function saved(web: WebSession, league: string): Promise<void> {
  const since = await web.network.mark()
  await tap(web, 'Save')
  const { response } = await web.network.waitForResponse(
    { url: `/leagues/${league}/umpires`, method: 'PUT' },
    { since }
  )
  expect(response.status).equals(200)
  await saveSettled(web)
}

const certificates = async (
  sql: Sql,
  level: string,
  type: string
): Promise<Array<Record<string, unknown>>> =>
  await rows(
    sql,
    'select user_id from umpire_certifications where level_id = $1 and type_id = $2 and enabled order by user_id',
    [level, type]
  )

export default defineHarness({
  id: 'umpires/editing/certifications',
  title:
    'A league administrator certifies umpires in a draft that survives failures and conflicts',
  kind: 'e2e',
  covers: [
    'src/app/umpires/LeagueUmpiresScreen.tsx',
    'src/server/umpires/savePeople.ts',
    'src/server/routes/umpires.ts'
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
  faults: ['api-500', 'api-hang', 'not-saved'],
  manual: false,
  scenarios: {
    'toggle-reverts': async ctx => {
      const { web } = await openManage(ctx)
      expect(await saveDisabled(web)).equals('true')
      await tap(web, 'Ada Lee, AA, Plate')
      await tap(web, 'Ada Lee, AA, Plate')
      expect(await saveDisabled(web)).equals('true')
      await tap(web, 'Ada Lee, AA, Plate')
      await ctx.checkpoint(
        'draft',
        {
          expect: [{ text: '.*Select rows.*' }],
          readBack: async () => {
            expect(
              await attribute(
                web,
                '[aria-label="Ada Lee, AA, Plate"]',
                'aria-pressed'
              )
            ).equals('true')
            expect(await saveDisabled(web)).not.equals('true')
          }
        },
        web.m
      )
    },

    // A save the API fails keeps the draft; the next one saves, and a
    // reload reads it back.
    'failed-save-retry': async ctx => {
      const { world, web, sql, levels, path } = await openManage(ctx)
      await tap(web, 'Ada Lee, AA, Plate')
      await standIn(web, [
        {
          name: 'save',
          method: 'PUT',
          path: `/leagues/${world.ids.league}/umpires`,
          answer: failure(503, 'Simulated save failure')
        }
      ])
      await tap(web, 'Save')
      await contains(web, 'Simulated save failure')
      expect(
        await attribute(
          web,
          '[aria-label="Ada Lee, AA, Plate"]',
          'aria-pressed'
        )
      ).equals('true')
      await standIn(web, [])
      await saved(web, world.ids.league)
      await openPath(ctx, web, path, 'Select rows')
      await ctx.checkpoint(
        'saved-on-retry',
        {
          expect: [{ text: '.*Select rows.*' }],
          readBack: async () => {
            expect(
              await attribute(
                web,
                '[aria-label="Ada Lee, AA, Plate"]',
                'aria-pressed'
              )
            ).equals('true')
            expect(
              await certificates(sql, levels.aa, world.ids.plate)
            ).deep.equals([{ user_id: world.accounts.ada.userId }])
          }
        },
        web.m
      )
    },

    // Ada, then Shift+Enter on Uma, selects all three; one certificate
    // tapped on Ada's row goes to the three of them.
    'range-save': async ctx => {
      const { world, web, sql, levels } = await openManage(ctx)
      await select(web, 'Ada Lee')
      await focus(web, '[aria-label="Select Uma Lee"]')
      await web.m.pressKey({ key: 'Shift+Enter' })
      expect(await checkedBoxes(web)).length(3)
      await tap(web, 'Ada Lee, AAA, Field')
      await saved(web, world.ids.league)
      await ctx.checkpoint(
        'range-saved',
        {
          expect: [{ text: '.*Select rows.*' }],
          readBack: async () => {
            expect(await certificates(sql, levels.aaa, world.ids.field)).length(
              3
            )
          }
        },
        web.m
      )
    },

    // Saved under her, another change to Ada's AA Plate: Save says it
    // changed, and Discard and reload starts again from what is saved.
    'conflict-reload': async ctx => {
      const { world, web, sql, levels, path } = await openManage(ctx)
      await certify(sql, world.accounts.ada.userId, levels.aa, world.ids.plate)
      await openPath(ctx, web, path, 'Select rows')
      for (const name of ['Ada Lee', 'Billy Lee', 'Uma Lee'])
        await select(web, name)
      await tap(web, 'Ada Lee, AA, Field')
      await sql(
        'update umpire_certifications set enabled = false where type_id = $1 and user_id = $2 and level_id = $3',
        [world.ids.plate, world.accounts.ada.userId, levels.aa]
      )
      await tap(web, 'Save')
      await contains(web, 'changed')
      await tap(web, 'Reload saved settings')
      await tap(web, 'Discard and reload')
      await saveSettled(web)
      await ctx.checkpoint(
        'reloaded',
        {
          expect: [{ text: '.*Select rows.*' }],
          readBack: async () => {
            expect(
              await attribute(
                web,
                '[aria-label="Ada Lee, AA, Plate"]',
                'aria-pressed'
              )
            ).equals('false')
            expect(
              await certificates(sql, levels.aa, world.ids.field)
            ).deep.equals([])
          }
        },
        web.m
      )
    },

    // Bobby, found by search, is added; opening his profile asks first:
    // Cancel stays, Save and open profile saves and opens it.
    'added-person': async ctx => {
      const { world, web, sql } = await openManage(ctx)
      await fill(web, 'Search affiliated people', 'Bobby')
      await tap(web, 'Bobby L')
      await tapCss(web, '[aria-label="Open profile for Bobby L"]')
      await tap(web, 'Cancel')
      expect(await web.web.url()).contains('/umpires')
      await tapCss(web, '[aria-label="Open profile for Bobby L"]')
      await tap(web, 'Save and open profile')
      await until(web, () => location.pathname.includes('/people/'))
      await contains(web, 'Bobby')
      await ctx.checkpoint(
        'profile',
        {
          expect: [{ text: '.*Bobby.*' }],
          readBack: async () => {
            expect(
              await rows(
                sql,
                'select user_id from league_umpires where league_id = $1 and user_id = $2',
                [world.ids.league, world.accounts.bobby.userId]
              )
            ).length(1)
          }
        },
        web.m
      )
    },

    // Bobby revoked; Shift+Enter on Uma then selects Uma alone, the range's
    // start gone. Off the admin's team, Billy is still her league's umpire,
    // so his profile still opens from the list.
    revoke: async ctx => {
      const { world, web, sql, path } = await openManage(ctx)
      const { ids, accounts } = world
      await sql(
        'insert into league_umpires (league_id, user_id, granted_by) values ($1, $2, $3)',
        [ids.league, accounts.bobby.userId, accounts.ada.userId]
      )
      await openPath(ctx, web, path, 'Select rows')
      await select(web, 'Bobby Lee')
      await tapCss(web, '[aria-label="Revoke Bobby Lee"]')
      await tap(web, 'Revoke umpire')
      await focus(web, '[aria-label="Select Uma Lee"]')
      await web.m.pressKey({ key: 'Shift+Enter' })
      expect(await checkedBoxes(web)).deep.equals(['Select Uma Lee'])
      await saved(web, ids.league)
      expect(
        await rows(
          sql,
          'select user_id from league_umpires where league_id = $1 and user_id = $2',
          [ids.league, accounts.bobby.userId]
        )
      ).length(0)
      await sql('delete from memberships where user_id = $1', [
        accounts.billy.userId
      ])
      await sql('delete from user_links where related_user_id = $1', [
        accounts.billy.userId
      ])
      await openPath(ctx, web, path, 'Select rows')
      await tapCss(web, '[aria-label="Open profile for Billy Lee"]')
      await until(web, () => location.pathname.includes('/people/'))
      await contains(web, 'Billy')
      await ctx.checkpoint(
        'billy-profile',
        {
          expect: [{ text: '.*Billy.*' }],
          readBack: async () => {
            expect((await address(web)).pathname).contains('/people/')
          }
        },
        web.m
      )
    }
  }
})
