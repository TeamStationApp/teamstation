import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { type StateChanges, stateChanges } from '../../../rigs/umpires/motion'
import { rows, stackSql, unready } from '../../../rigs/umpires/seed'
import { DESKTOP, openPath, signedIn } from '../../../rigs/umpires/session'
import {
  contains,
  fill,
  saveSettled,
  tap,
  tapCss,
  until
} from '../../../rigs/umpires/web'

/**
 * A league administrator turns umpire management on from the league's
 * settings: a type, levels, a division's requirements, and an umpire found
 * among the league's people and certified, from a league that had none of
 * it. `types-levels-requirements-motion` takes the steps of
 * `types-levels-requirements` with its state changes in `checkMotion`, and
 * once more under Reduce Motion.
 */

const SWITCH = '[role="switch"][aria-label="Enable umpire management"]'

/**
 * On the requirements page: the tick of "Select Demo Regular" (its box's fill
 * and border cross-fading, its mark fading in, the box not moving), then
 * Next and Apply, and the return from Apply (Demo Regular's row growing its
 * badges in, the rows below moving, the box fading out as the selection
 * clears and Next collapsing), each one of `changes`.
 */
async function tickAndApply(
  ctx: HarnessContext,
  web: WebSession,
  league: string,
  changes: StateChanges
): Promise<void> {
  await changes.change('umpire-requirements-tick', async () => {
    await web.m.tapOn({ text: 'Select Demo Regular', role: 'checkbox' })
    await until(web, () =>
      [...document.querySelectorAll('[role="checkbox"]')].some(
        n =>
          n.getAttribute('aria-label') === 'Select Demo Regular' &&
          n.getAttribute('aria-checked') === 'true'
      )
    )
  })
  await tap(web, 'Next')
  await contains(web, 'Apply umpire requirements to the below divisions')
  // Apply pops the edit step off the stack: that slide is the stack's own
  // move, no change of this page's. The list's read again is held until it
  // stands alone; the change is that read answering.
  const control = ctx.stack.control!
  const { rule } = (await control.call('PUT', 'rules', {
    conversation: league,
    class: 'umpire-requirements-read',
    action: 'defer'
  })) as { rule: { id: string } }
  const release = async (): Promise<void> => {
    await control.call('DELETE', `rules/${rule.id}`)
  }
  try {
    await tap(web, 'Apply umpire requirements to the below divisions')
    await until(
      web,
      () =>
        !document.body.innerText.includes(
          'Apply umpire requirements to the below divisions'
        )
    )
    await changes.change('umpire-requirements-apply-return', async () => {
      await release()
      await contains(web, 'majors')
      await until(web, () =>
        [...document.querySelectorAll('[role="checkbox"]')].every(
          n => n.getAttribute('aria-checked') !== 'true'
        )
      )
    })
  } finally {
    await release().catch(() => undefined)
  }
}

/** Demo League before umpire management, its settings open, a type and a level added. */
async function begin(
  ctx: HarnessContext,
  level: string,
  motion = false
): Promise<{
  world: FixtureManifest
  web: WebSession
  settings: string
  changes: StateChanges
}> {
  const world = await ctx.fixture('umpire-league')
  await unready(stackSql(ctx), world)
  const settings = `/groups/league/${world.ids.league}/settings`
  const web = await signedIn(ctx, world, 'ada', DESKTOP, { clock: false })
  const changes = stateChanges(ctx, web, motion ? 'normal' : 'off')
  await openPath(ctx, web, settings, 'Enable umpire management')
  await tapCss(web, SWITCH)
  await tap(web, 'Manage Umpire Types')
  await fill(web, 'Type name', 'Field')
  await until(web, () =>
    [...document.querySelectorAll('[role="button"]')].some(
      n =>
        n.textContent === 'Add Type' &&
        n.getAttribute('aria-disabled') !== 'true'
    )
  )
  await tap(web, 'Add Type')
  await until(web, () => {
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="Type name"]:is(input,textarea)'
    )
    return input !== null && input.value === ''
  })
  await openPath(ctx, web, settings)
  await tap(web, 'Manage Umpire Levels')
  await addLevel(web, level)
  return { world, web, settings, changes }
}

async function addLevel(web: WebSession, name: string): Promise<void> {
  await until(
    web,
    () =>
      document.querySelector('[aria-label="Level name"]:is(input,textarea)') !==
      null
  )
  await fill(web, 'Level name', name)
  await tap(web, 'Add Level')
  await until(web, () => {
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="Level name"]:is(input,textarea)'
    )
    return input !== null && input.value === ''
  })
}

/** Types, levels and Demo Regular's requirements; with `motion`, its state changes checked, and again under Reduce Motion. */
async function typesLevelsRequirements(
  ctx: HarnessContext,
  motion: boolean
): Promise<void> {
  const { world, web, settings, changes } = await begin(ctx, 'majors', motion)
  await addLevel(web, 'minors')
  await openPath(ctx, web, settings)
  await tap(web, 'Set Division Requirements')
  await contains(web, 'Demo Regular')
  const requirementsPage = new URL(await web.web.url()).pathname
  await tickAndApply(ctx, web, world.ids.league, changes)
  if (motion) {
    // Once more under Reduce Motion, in a second browser on the same page:
    // each change a cross-fade. Demo Regular's requirements are taken away
    // first, so that the return from Apply gives its row its badges again.
    const sql = stackSql(ctx)
    for (const table of [
      'division_umpire_type_requirements',
      'division_umpire_requirements'
    ])
      await sql(
        `delete from ${table} where division_id in (select id from divisions where league_id = $1)`,
        [world.ids.league]
      )
    const reduced = await signedIn(ctx, world, 'ada', DESKTOP, {
      clock: false,
      path: requirementsPage,
      reducedMotion: true
    })
    await contains(reduced, 'Demo Regular')
    const still = stateChanges(ctx, reduced, 'reduced')
    await tickAndApply(ctx, reduced, world.ids.league, still)
    changes.clean()
    still.clean()
  }
  await openPath(ctx, web, settings, 'Enable umpire management')
  await ctx.checkpoint(
    'set-up',
    {
      expect: [{ text: 'Enable umpire management' }],
      readBack: async () => {
        const sql = stackSql(ctx)
        const levels = await rows(
          sql,
          'select name from umpire_levels where league_id = $1 order by position',
          [world.ids.league]
        )
        expect(levels).deep.equals([{ name: 'majors' }, { name: 'minors' }])
        const required = await rows(
          sql,
          'select l.name from division_umpire_requirements r join umpire_levels l on l.id = r.level_id where r.division_id = $1',
          [world.ids.regular]
        )
        expect(required).deep.equals([{ name: 'majors' }])
        const [league] = await rows(
          sql,
          'select umpire_management from leagues where id = $1',
          [world.ids.league]
        )
        expect(league.umpire_management).equals(true)
      }
    },
    web.m
  )
}

export default defineHarness({
  id: 'umpires/management/setup',
  title:
    'A league administrator sets up umpire types, levels, requirements and umpires from the league settings',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireSettingsCard.tsx',
    'src/app/umpires/UmpireLevelsScreen.tsx',
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/umpires/LeagueUmpiresScreen.tsx',
    'src/server/umpires/admin.ts',
    'src/server/routes/umpires.ts',
    'e2e/faults/requestRules.ts'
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
    'types-levels-requirements': async ctx => {
      await typesLevelsRequirements(ctx, false)
    },
    'types-levels-requirements-motion': async ctx => {
      await typesLevelsRequirements(ctx, true)
    },

    // The league's administrator manages its people, Uma among them as a
    // guardian of a player of its team: she reads in full.
    'add-umpire': async ctx => {
      const { world, web, settings } = await begin(ctx, 'minors')
      await openPath(ctx, web, settings)
      await tap(web, 'Manage Umpires')
      await fill(web, 'Search affiliated people', 'Uma')
      await contains(web, 'Uma Lee')
      await tap(web, 'Uma Lee')
      await web.m.tapOn({ text: 'Uma Lee, minors, Field', role: 'button' })
      await until(web, () => {
        const cell = document.querySelector(
          '[aria-label="Uma Lee, minors, Field"]'
        )
        return cell !== null && cell.getAttribute('aria-pressed') === 'true'
      })
      await tap(web, 'Save')
      await saveSettled(web)
      await fill(web, 'Search affiliated people', 'Billy')
      await ctx.checkpoint(
        'umpire-added',
        {
          expect: [{ text: '.*Billy.*' }],
          readBack: async () => {
            const sql = stackSql(ctx)
            expect(
              await rows(
                sql,
                'select user_id from league_umpires where league_id = $1',
                [world.ids.league]
              )
            ).deep.equals([{ user_id: world.accounts.uma.userId }])
            expect(
              await rows(
                sql,
                `select l.name as level, t.name as type from umpire_certifications c
                 join umpire_levels l on l.id = c.level_id join umpire_types t on t.id = c.type_id
                 where c.user_id = $1 and c.enabled and l.league_id = $2`,
                [world.accounts.uma.userId, world.ids.league]
              )
            ).deep.equals([{ level: 'minors', type: 'Field' }])
          }
        },
        web.m
      )
    }
  }
})
