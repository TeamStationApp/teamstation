import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { checkMotion, type MotionReport } from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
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
 * it.
 */

const SWITCH = '[role="switch"][aria-label="Enable umpire management"]'

/**
 * On the requirements page: the tick of "Select Demo Regular" (its box's fill
 * and border cross-fading, its mark fading in, the box not moving), then
 * Next and Apply, and the return from Apply (Demo Regular's row growing its
 * badges in, the rows below moving, the box fading out as the selection
 * clears and Next collapsing), each in `checkMotion` with its strip.
 */
async function tickAndApply(
  ctx: HarnessContext,
  web: WebSession,
  league: string,
  reduced: boolean
): Promise<MotionReport[]> {
  const options = {
    dir: ctx.artifact('motion'),
    reducedMotion: reduced,
    stripAlways: true
  }
  const suffix = reduced ? '-reduced' : ''
  const ticked = await checkMotion(
    web.page,
    `umpire-requirements-tick${suffix}`,
    async () => {
      await web.m.tapOn({ text: 'Select Demo Regular', role: 'checkbox' })
      await until(web, () =>
        [...document.querySelectorAll('[role="checkbox"]')].some(
          n =>
            n.getAttribute('aria-label') === 'Select Demo Regular' &&
            n.getAttribute('aria-checked') === 'true'
        )
      )
    },
    options
  )
  await tap(web, 'Next')
  await contains(web, 'Apply umpire requirements to the below divisions')
  // Apply pops the edit step off the stack: that slide is the stack's own
  // move, not checked here. The list's read again is held until it stands
  // alone; the check is of that read answering.
  const control = ctx.stack.control!
  const { rule } = (await control.call('PUT', 'rules', {
    conversation: league,
    class: 'umpire-requirements-read',
    action: 'defer'
  })) as { rule: { id: string } }
  const release = async (): Promise<void> => {
    await control.call('DELETE', `rules/${rule.id}`)
  }
  let applied: MotionReport
  try {
    await tap(web, 'Apply umpire requirements to the below divisions')
    await until(
      web,
      () =>
        !document.body.innerText.includes(
          'Apply umpire requirements to the below divisions'
        )
    )
    applied = await checkMotion(
      web.page,
      `umpire-requirements-apply-return${suffix}`,
      async () => {
        await release()
        await contains(web, 'majors')
        await until(web, () =>
          [...document.querySelectorAll('[role="checkbox"]')].every(
            n => n.getAttribute('aria-checked') !== 'true'
          )
        )
      },
      options
    )
  } finally {
    await release().catch(() => undefined)
  }
  return [ticked, applied]
}

/** No check flagged anything, and each saw its change. */
function motionClean(reports: MotionReport[]): void {
  expect(
    reports
      .filter(report => report.flags.length > 0)
      .map(
        report =>
          `${report.label}: ${report.flags.map(flag => flag.detail).join('; ')}`
      ),
    'motion flags'
  ).deep.equals([])
  expect(
    reports.filter(report => !report.changed).map(report => report.label),
    'motion checks that saw no change'
  ).deep.equals([])
}

/** Demo League before umpire management, its settings open, a type and a level added. */
async function begin(
  ctx: HarnessContext,
  level: string
): Promise<{ world: FixtureManifest; web: WebSession; settings: string }> {
  const world = await ctx.fixture('umpire-league')
  await unready(stackSql(ctx), world)
  const settings = `/groups/league/${world.ids.league}/settings`
  const web = await signedIn(ctx, world, 'ada', DESKTOP)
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
  return { world, web, settings }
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
      const { world, web, settings } = await begin(ctx, 'majors')
      await addLevel(web, 'minors')
      await openPath(ctx, web, settings)
      await tap(web, 'Set Division Requirements')
      await contains(web, 'Demo Regular')
      const requirementsPage = (await web.page.evaluate(
        'location.pathname'
      )) as string
      const reports = await tickAndApply(ctx, web, world.ids.league, false)
      // Once more under Reduce Motion, in a second browser on the same
      // page: each change a cross-fade. Demo Regular's requirements are
      // taken away first, so that the return from Apply gives its row its
      // badges again.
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
        path: requirementsPage,
        reducedMotion: true
      })
      await contains(reduced, 'Demo Regular')
      reports.push(
        ...(await tickAndApply(ctx, reduced, world.ids.league, true))
      )
      motionClean(reports)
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
