import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { addType, requirements, types } from '../../../rigs/umpires/api'
import { rows, stackSql } from '../../../rigs/umpires/seed'
import {
  NARROW,
  openPath,
  signedIn,
  SMALLEST,
  WIDE
} from '../../../rigs/umpires/session'
import {
  attribute,
  contains,
  element,
  evaluate,
  fill,
  fitsWidth,
  present,
  reveal,
  saveSettled,
  tap,
  textOf
} from '../../../rigs/umpires/web'

/**
 * A league's umpire types, its own to name: added from the settings (each
 * one required once in the current divisions), removed after a warning,
 * counted as optional in a division, labelled on one line however long the
 * name, and certified.
 */

async function open(
  ctx: HarnessContext,
  options: { observeNetwork?: boolean | 'bodies' } = {}
): Promise<{ world: FixtureManifest; web: WebSession; base: string }> {
  const world = await ctx.fixture('umpire-league')
  const web = await signedIn(ctx, world, 'ada', WIDE, options)
  return { world, web, base: `/groups/league/${world.ids.league}` }
}

export default defineHarness({
  id: 'umpires/types/catalog',
  title:
    'A league administrator names, counts and certifies the league’s own umpire types',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireLevelsScreen.tsx',
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/umpires/LeagueUmpiresScreen.tsx',
    'src/app/umpires/UmpireSettingsCard.tsx',
    'src/server/umpires/types.ts',
    'src/server/umpires/admin.ts'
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
    'add-and-remove': async ctx => {
      const { world, web, base } = await open(ctx)
      await openPath(ctx, web, `${base}/settings`, 'Manage Umpire Types')
      await reveal(web, '[aria-label="Manage Umpire Types"]')
      await tap(web, 'Manage Umpire Types')
      await contains(web, 'Add Type')
      expect(
        await attribute(
          web,
          'input[placeholder="ie. Plate, Field, 1st, 2nd, 3rd"]',
          'autocapitalize'
        )
      ).equals('words')
      for (const name of ['1st', '2nd', '3rd']) {
        await fill(web, 'Type name', name)
        await tap(web, 'Add Type')
        await element(web, `[aria-label="Remove ${name}"]`)
      }
      const first = (await types(web, world.ids.league)).find(
        t => t.name === '1st'
      )!
      expect(
        (await requirements(web, world.ids.league))
          .find(s => s.id === world.ids.regular)!
          .requirement!.types.find(t => t.typeId === first.id)
      ).deep.equals({ typeId: first.id, required: 1, optional: 0 })
      await tap(web, 'Remove 3rd')
      await contains(web, 'Removing type “3rd”')
      await tap(web, 'Cancel')
      expect(
        (await types(web, world.ids.league)).some(t => t.name === '3rd')
      ).equals(true)
      await tap(web, 'Remove 3rd')
      await tap(web, 'Remove type')
      await element(web, '[aria-label="Remove 3rd"]', true)
      await openPath(ctx, web, `${base}/umpire-levels`, 'Manage Umpire Levels')
      expect(
        await present(web, 'input[placeholder="ie. Majors, Minors, AA, AAA"]')
      ).equals(true)
      await ctx.checkpoint(
        'types',
        {
          expect: [{ text: 'Manage Umpire Levels' }],
          readBack: async () => {
            expect(
              (await types(web, world.ids.league)).map(t => t.name).sort()
            ).deep.equals(['1st', '2nd', 'Field', 'Plate'])
          }
        },
        web.m
      )
    },

    // 1st counted once as optional in Demo Regular, and saved.
    'optional-count': async ctx => {
      const { world, web, base } = await open(ctx, { observeNetwork: true })
      const first = await addType(web, world.ids.league, '1st')
      await openPath(
        ctx,
        web,
        `${base}/umpire-requirements`,
        'Select divisions'
      )
      await tap(web, 'Select Demo Regular', 'checkbox')
      await tap(web, 'Next')
      await contains(web, 'Required 1st')
      await tap(web, 'Optional 1st')
      await new Promise(resolve => setTimeout(resolve, 180))
      await tap(web, 'Optional 1st 1')
      await element(web, '[aria-label="Optional 1st: 1"]')
      await tap(web, 'Done')
      expect(await textOf(web, '[aria-label="Optional 1st"]')).contains('1')
      const since = await web.network.mark()
      await tap(web, 'Apply umpire requirements to the below divisions')
      const { response: applied } = await web.network.waitForResponse(
        { url: '/umpire-requirements', method: 'PUT' },
        { since }
      )
      expect(applied.status).equals(200)
      await contains(web, 'Select divisions')
      await ctx.checkpoint(
        'optional-saved',
        {
          expect: [{ text: '.*Select divisions.*' }],
          readBack: async () => {
            expect(
              (await requirements(web, world.ids.league))
                .find(s => s.id === world.ids.regular)!
                .requirement!.types.find(t => t.typeId === first.id)!.optional
            ).equals(1)
          }
        },
        web.m
      )
    },

    // A long name keeps its certification label on one line inside its
    // cell, and the types screen fits 390 and 320 points.
    'long-labels': async ctx => {
      const { world, web, base } = await open(ctx)
      const names = ['First Base Umpire', 'X'.repeat(100)]
      for (const name of names) await addType(web, world.ids.league, name)
      await openPath(ctx, web, `${base}/umpires`, 'Manage Umpires')
      for (const name of names) {
        const geometry = await evaluate(
          web,
          (css: string) => {
            const n = document.querySelector(css)!
            return {
              width: n.getBoundingClientRect().width,
              parent: n.parentElement!.getBoundingClientRect().width,
              height: n.getBoundingClientRect().height,
              whiteSpace: getComputedStyle(n).whiteSpace
            }
          },
          `[aria-label="${name}"]`
        )
        expect(geometry.width).at.most(geometry.parent)
        expect(geometry.height).lessThan(24)
        expect(geometry.whiteSpace).equals('nowrap')
      }
      for (const size of [NARROW, SMALLEST]) {
        await web.resize(size)
        await openPath(ctx, web, `${base}/umpire-types`, 'Manage Umpire Types')
        expect(await fitsWidth(web)).equals(true)
      }
      await ctx.checkpoint(
        'types-narrow',
        { expect: [{ text: 'Manage Umpire Types' }] },
        web.m
      )
    },

    // Uma certified for 1st at majors, saved.
    certify: async ctx => {
      const { world, web, base } = await open(ctx, { observeNetwork: true })
      const first = await addType(web, world.ids.league, '1st')
      await openPath(ctx, web, `${base}/umpires`, 'Manage Umpires')
      await tap(web, 'Uma Lee, majors, 1st')
      const since = await web.network.mark()
      await tap(web, 'Save')
      const { response } = await web.network.waitForResponse(
        { url: '/umpires', method: 'PUT' },
        { since }
      )
      expect(response.status).equals(200)
      await saveSettled(web)
      await ctx.checkpoint(
        'certified',
        {
          expect: [{ text: 'Manage Umpires' }],
          readBack: async () => {
            expect(
              await rows(
                stackSql(ctx),
                'select enabled from umpire_certifications where user_id = $1 and level_id = $2 and type_id = $3',
                [world.accounts.uma.userId, world.ids.majors, first.id]
              )
            ).deep.equals([{ enabled: true }])
          }
        },
        web.m
      )
    }
  }
})
