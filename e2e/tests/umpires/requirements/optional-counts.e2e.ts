import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  certify,
  requireCounts,
  rows,
  stackSql
} from '../../../rigs/umpires/seed'
import {
  NARROW,
  openPath,
  signedIn,
  SMALLEST
} from '../../../rigs/umpires/session'
import {
  contains,
  element,
  evaluate,
  tap,
  tapCss,
  textOf
} from '../../../rigs/umpires/web'

/**
 * A division's umpires counted as optional: Field's optional count starts at
 * 0; required counts set to none and two optional Field umpires saved, the
 * long Apply action fitting 390 and 320 points; then an umpire signs up for
 * the first optional Field slot, a filter by a level the game needs finds
 * none left, and the game names her.
 */

/** The world with Uma certified for Field at majors too. */
async function refined(ctx: HarnessContext): Promise<FixtureManifest> {
  const world = await ctx.fixture('umpire-league')
  await certify(
    stackSql(ctx),
    world.accounts.uma.userId,
    world.ids.majors,
    world.ids.field
  )
  return world
}

export default defineHarness({
  id: 'umpires/requirements/optional-counts',
  title:
    'A division’s umpires counted as optional are saved, offered and signed up for',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/umpires/UmpireSignup.tsx',
    'src/server/umpires/admin.ts',
    'src/server/umpires/assignments.ts'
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
    apply: async ctx => {
      const world = await refined(ctx)
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        observeNetwork: true,
        path: `/groups/league/${world.ids.league}/umpire-requirements`
      })
      await element(web, '[aria-label="Select Demo Regular"]')
      await tap(web, 'Select Demo Regular', 'checkbox')
      await tap(web, 'Next')
      await contains(web, 'Optional Field')
      expect(await textOf(web, '[aria-label="Optional Field"]')).contains('0')
      await tap(web, 'Required Plate')
      await tap(web, 'Required Plate 0')
      await tap(web, 'Done')
      await tap(web, 'Required Field')
      await tap(web, 'Required Field 0')
      await tap(web, 'Done')
      await tap(web, 'Optional Field')
      await tap(web, 'Optional Field 2')
      await tap(web, 'Done')
      const action =
        '[aria-label="Apply umpire requirements to the below divisions"]'
      for (const size of [NARROW, SMALLEST]) {
        await web.resize(size)
        const geometry = await evaluate(
          web,
          (css: string) => {
            const n = document.querySelector(css)!
            return {
              width: n.getBoundingClientRect().width,
              parent: n.parentElement!.getBoundingClientRect().width,
              text: n.textContent,
              overflow: document.documentElement.scrollWidth > innerWidth
            }
          },
          action
        )
        expect(geometry.width).at.most(geometry.parent)
        expect(geometry.overflow).equals(false)
        expect(geometry.text).equals(
          'Apply umpire requirements to the below divisions'
        )
      }
      const since = await web.network.mark()
      await tap(web, 'Apply umpire requirements to the below divisions')
      const { response: applied } = await web.network.waitForResponse(
        { url: '/umpire-requirements', method: 'PUT' },
        { since }
      )
      expect(applied.status).equals(200)
      await contains(web, 'Select divisions to apply umpire needs.')
      await ctx.checkpoint(
        'saved',
        {
          expect: [{ text: '.*Select divisions to apply umpire needs.*' }],
          readBack: async () => {
            const [field] = await rows(
              stackSql(ctx),
              'select required_count, optional_count from division_umpire_type_requirements where type_id = $1 and division_id = $2',
              [world.ids.field, world.ids.regular]
            )
            expect(field).deep.include({ required_count: 0, optional_count: 2 })
          }
        },
        web.m
      )
    },

    // Uma reads her own assignment, so it names her in full.
    'optional-signup': async ctx => {
      const world = await refined(ctx)
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      await requireCounts(sql, world, ids.regular, {
        plate: false,
        field: 0,
        optional: 2
      })
      const web = await signedIn(ctx, world, 'uma', NARROW, {
        path: `/umpires/${ids.league}`
      })
      await element(web, '[aria-label^="Sign Up, Field"]')
      await tapCss(web, '[aria-label^="Sign Up, Field"]')
      await contains(web, 'Field 1 (optional)')
      await tap(web, 'Confirm')
      await element(web, `[aria-label="Uma Lee, ${ids.field}:1"]`)
      await openPath(
        ctx,
        web,
        `/umpires/${ids.league}?levels=${ids.majors}`,
        'No games match this schedule.'
      )
      await openPath(ctx, web, `/games/${ids.game}`)
      await element(web, '[data-testid="game-umpires"]')
      expect(await textOf(web, '[data-testid="game-umpires"]'))
        .contains('Uma Lee')
        .and.contains('Field')
      await ctx.checkpoint(
        'game-umpires',
        {
          expect: [{ text: '.*Uma Lee.*' }],
          readBack: async () => {
            expect(
              await rows(
                sql,
                'select user_id from umpire_assignments where game_id = $1 and slot = $2',
                [ids.game, `${ids.field}:1`]
              )
            ).deep.equals([{ user_id: accounts.uma.userId }])
          }
        },
        web.m
      )
    }
  }
})
