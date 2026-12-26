import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { proof } from '../../../rigs/league/assessmentPeople'
import { programSeason } from '../../../rigs/league/programSeason'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { contains } from '../../../rigs/umpires/web'

const START = 'Start assessments'
const FINALIZE = 'Complete and finalize assessment'

/**
 * A setup assessment the league's administrator also assesses, with a
 * numeric rating, so it can start.
 */
async function setupDay(
  ctx: HarnessContext,
  world: FixtureManifest,
  name: string
): Promise<string> {
  const sql = stackSql(ctx)
  const id = newId('assessment')
  await insert(sql, 'league_assessments', {
    id,
    league_id: world.ids.league,
    season_id: await programSeason(ctx, world),
    name,
    state: 'setup',
    rubric: JSON.stringify([
      {
        id: 'arm',
        letter: 'A',
        name: 'Throwing',
        description: 'Accuracy to target',
        type: 'integer',
        minimum: 0,
        maximum: 5
      },
      {
        id: 'note',
        letter: 'B',
        name: 'Field note',
        description: 'Describe the play',
        type: 'text'
      }
    ])
  })
  await insert(sql, 'assessment_players', {
    assessment_id: id,
    user_id: world.accounts.billy.userId,
    number: 10
  })
  await insert(sql, 'assessment_assessors', {
    assessment_id: id,
    user_id: world.accounts.ada.userId
  })
  return id
}

interface Box {
  top: number
  bottom: number
  left: number
  width: number
}

/** The box of the button whose own text (or label) is `text`. */
async function boxOf(web: WebSession, text: string): Promise<Box> {
  const box = await web.web.evaluate((wanted: string) => {
    const node = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(
      n =>
        n.innerText.trim() === wanted ||
        n.getAttribute('aria-label') === wanted ||
        n.innerText.trim().startsWith(wanted + '\n')
    )
    if (node == null) return null
    const r = node.getBoundingClientRect()
    return { top: r.top, bottom: r.bottom, left: r.left, width: r.width }
  }, text)
  if (box == null) throw Error('Missing button ' + text)
  return box
}

/** The box of the element whose own text is exactly `text`. */
async function textBox(web: WebSession, text: string): Promise<Box> {
  const box = await web.web.evaluate((wanted: string) => {
    // Any element: a heading renders as one of its own, not a div.
    const node = [...document.querySelectorAll('body *')].find(
      (n): n is HTMLElement =>
        n instanceof HTMLElement &&
        n.childElementCount === 0 &&
        n.innerText.trim() === wanted &&
        n.getBoundingClientRect().width > 0
    )
    if (node == null) return null
    const r = node.getBoundingClientRect()
    return { top: r.top, bottom: r.bottom, left: r.left, width: r.width }
  }, text)
  if (box == null) throw Error('Missing text ' + text)
  return box
}

/**
 * Steps 1 and 2: the list's heading, card and a narrower Create assessment
 * below it, each a gap apart; then a setup assessment's View assessment
 * results row below Assessors and the green Start assessments pill below it.
 */
async function listAndSetup(
  ctx: HarnessContext,
  web: WebSession,
  listPath: string,
  name: string,
  width: string
): Promise<void> {
  await openPath(ctx, web, listPath, 'Player Assessments')
  await contains(web, name)
  const heading = await textBox(web, 'Player Assessments')
  const firstRow = await boxOf(web, 'Saturday tryouts')
  const lastRow = await boxOf(web, 'Sunday tryouts')
  const create = await boxOf(web, 'Create assessment')
  const rowsTop = Math.min(firstRow.top, lastRow.top)
  const rowsBottom = Math.max(firstRow.bottom, lastRow.bottom)
  expect(rowsTop - heading.bottom, 'a gap below the heading').gt(4)
  expect(create.top - rowsBottom, 'a gap above Create assessment').gt(4)
  expect(create.width, 'Create assessment narrower than the list').lt(
    lastRow.width
  )
  await proof(ctx, web, `assessments-list-${width}.png`)

  await web.m.tapOn({ text: name, timeout: 15000 })
  await contains(web, 'View assessment results')
  await contains(web, START)
  const assessors = await boxOf(web, 'Assessors · 1')
  const results = await boxOf(web, 'View assessment results')
  const start = await boxOf(web, START)
  expect(results.top, 'View assessment results below Assessors').gte(
    assessors.bottom
  )
  expect(start.top, 'Start assessments below the results row').gte(
    results.bottom
  )
  expect(start.width, 'Start assessments narrower than the column').lt(
    results.width
  )
  const results2 = await web.web.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="button"]')]
      .filter(n => n.innerText.includes('View assessment results'))
      .map(n => n.innerText.includes('chevron_right'))
  )
  expect(results2, 'the results row has its chevron').deep.eq([true])
  const green = await web.web.evaluate((label: string) => {
    const node = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(n => n.innerText.trim() === label)
    // No ?. here: the function runs in the page as compiled.
    const pill =
      node === undefined
        ? null
        : node.querySelector<HTMLElement>(
            '[data-testid="text-width-button-pill"]'
          )
    return pill == null ? '' : getComputedStyle(pill).backgroundColor
  }, START)
  expect(green, 'the green Start assessments pill').eq('rgb(46, 125, 50)')
  await ctx.checkpoint(
    'setup-overview-' + width,
    {
      expect: [
        { text: '^Setup$' },
        { text: '^Do player assessments(,.*)?$', absent: true },
        { text: '^Open assessment$', absent: true },
        { text: '^Mark completed$', absent: true }
      ]
    },
    web.m
  )
}

/**
 * Player Assessments with two setup assessments, as the league administrator
 * who also assesses: the list's gaps and action, the overview's rows and
 * green action, starting behind its lock confirmation, the read-only ratings
 * once started, and completing behind its permanent confirmation, then the
 * list and setup overview again at phone width.
 */
async function listAndActions(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const saturday = await setupDay(ctx, world, 'Saturday tryouts')
  await setupDay(ctx, world, 'Sunday tryouts')
  const season = await programSeason(ctx, world)
  const listPath = `/groups/league/${world.ids.league}/assessments?season=${season}`
  const sql = stackSql(ctx)
  const stateOf = async (): Promise<string> =>
    String(
      (
        await sql('select state from league_assessments where id = $1', [
          saturday
        ])
      ).rows[0].state
    )
  const admin = await signedIn(ctx, world, 'ada', WIDE, { clock: false })
  await listAndSetup(ctx, admin, listPath, 'Saturday tryouts', '1440')

  // Step 3: Start asks first, because the ratings lock.
  await admin.m.tapOn({ text: START })
  await contains(admin, 'Start this assessment?')
  await contains(admin, 'its ratings are locked')
  await admin.m.tapOn({ text: '^Cancel$' })
  await admin.m.assertNotVisible({ text: 'Start this assessment?' })
  await admin.m.assertVisible({ text: '^Setup$' })
  expect(await stateOf()).eq('setup')
  await admin.m.tapOn({ text: START })
  await proof(ctx, admin, 'start-assessment-confirm.png')
  await admin.m.tapOn({ id: 'assessment-start-confirm' })
  await ctx.checkpoint(
    'started',
    {
      expect: [
        { text: '^Open$', timeout: 15000 },
        { text: '^Do player assessments(,.*)?$' },
        { text: '^Start or continue assessing chosen players\\.$' },
        { text: '^' + FINALIZE + '$' },
        { text: '^' + START + '$', absent: true }
      ],
      readBack: async () => {
        expect(await stateOf()).eq('open')
        const order = await admin.web.evaluate(() => {
          const text = document.body.innerText
          return ['Do player assessments', 'View assessment results'].map(
            label => text.indexOf(label)
          )
        })
        expect(order[0], 'Do player assessments above the results').lt(order[1])
      }
    },
    admin.m
  )

  // Step 4: started, the ratings are read-only.
  await admin.m.tapOn({ text: '^Ratings$' })
  await ctx.checkpoint(
    'ratings-locked',
    {
      expect: [
        { text: 'These rating definitions are locked.*', timeout: 15000 },
        { text: '^Save ratings$', absent: true },
        { text: '^Add rating$', absent: true }
      ]
    },
    admin.m
  )
  await admin.m.tapOn({ text: '^Back$' })

  // Step 5: completing asks first, because it is permanent.
  await admin.m.tapOn({ text: '^' + FINALIZE + '$', timeout: 15000 })
  await contains(admin, 'Completing this assessment is permanent')
  await proof(ctx, admin, 'finalize-confirm.png')
  await admin.m.tapOn({ id: 'assessment-finalize-confirm' })
  await ctx.checkpoint(
    'completed',
    {
      expect: [
        { text: '^Closed · .*', timeout: 15000 },
        { text: '^' + FINALIZE + '$', absent: true },
        { text: '^' + START + '$', absent: true },
        { text: '^Do player assessments(,.*)?$', absent: true },
        { text: '^View assessment results$' }
      ],
      readBack: async () => {
        expect(await stateOf()).eq('closed')
      }
    },
    admin.m
  )

  // Step 6: the list and a setup overview at phone width.
  const phone = await signedIn(ctx, world, 'ada', NARROW, { clock: false })
  await listAndSetup(ctx, phone, listPath, 'Sunday tryouts', '390')
}

export default defineHarness({
  id: 'league/assessments/overview',
  title:
    'A league administrator starts an assessment behind its lock confirmation and completes it behind its permanent one, from the overview’s rows and green action',
  kind: 'e2e',
  covers: [
    'src/app/assessments/LeagueAssessmentsScreen.tsx',
    'src/app/components/TextWidthButton.tsx',
    'src/app/theme/tsBallpark.ts',
    'src/server/assessments/service.ts',
    'src/server/assessments/results.ts'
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
  faults: ['api-500', 'not-saved', 'wrong-data'],
  manual: false,
  scenarios: { 'list-and-actions': listAndActions }
})
