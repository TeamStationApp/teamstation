import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { programSeason } from '../../../rigs/league/programSeason'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { contains } from '../../../rigs/umpires/web'

const rating = (
  id: string,
  letter: string,
  name: string
): Record<string, unknown> => ({
  id,
  letter,
  name,
  description: '',
  type: 'integer',
  minimum: 0,
  maximum: 5
})

/** A setup assessment with three numeric ratings, A to C. */
async function setupDay(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<string> {
  const id = newId('assessment')
  await insert(stackSql(ctx), 'league_assessments', {
    id,
    league_id: world.ids.league,
    season_id: await programSeason(ctx, world),
    name: 'Saturday tryouts',
    state: 'setup',
    rubric: JSON.stringify([
      rating('arm', 'A', 'Throwing'),
      rating('field', 'B', 'Fielding'),
      rating('speed', 'C', 'Speed')
    ])
  })
  return id
}

/** The focused element's test id, or what it is when it is none. */
async function focusedId(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => {
    const node = document.activeElement
    if (node == null || node === document.body) return '(none)'
    // No ?? or ?. here: the function runs in the page as compiled, and
    // their helpers stay behind in Node.
    const id = node.getAttribute('data-testid')
    // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- runs in the page
    if (id !== null && id.startsWith('rubric-')) return id
    const label = node.getAttribute('aria-label')
    const text = node instanceof HTMLElement ? node.innerText : ''
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- runs in the page
    const name = label !== null ? label : text
    return '(' + name.trim() + ')'
  })
}

/**
 * Define ratings on a setup assessment: Tab and Shift+Tab walk the grid row
 * by row and let focus out at either end, the whole Type cell opens the type
 * sheet, Save ratings refuses a rubric with a problem and focuses it, then
 * saves the corrected one directly, with no review step.
 */
async function tabTypeAndSave(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const id = await setupDay(ctx, world)
  const sql = stackSql(ctx)
  const stored = async (): Promise<Array<Record<string, unknown>>> =>
    (await sql('select rubric from league_assessments where id = $1', [id]))
      .rows[0].rubric as Array<Record<string, unknown>>
  const before = await stored()
  const path = '/groups/league/' + world.ids.league + '/assessments/' + id
  const web = await signedIn(ctx, world, 'ada', WIDE, { clock: false })
  await openPath(ctx, web, path + '/rubric', 'Define ratings')
  const log: string[] = []
  const press = async (key: 'Tab' | 'Shift+Tab'): Promise<string> => {
    await web.m.pressKey({ key })
    const at = await focusedId(web)
    log.push('$ key ' + key, at)
    return at
  }

  // Step 1: Tab right along a row, then the next row's first cell; and back.
  await web.m.tapOn({ css: '[data-testid="rubric-A-name"]' })
  expect(await focusedId(web)).eq('rubric-A-name')
  const forward = ['rubric-A-name']
  for (let i = 0; i < 5; i++) forward.push(await press('Tab'))
  expect(forward, 'Tab: ' + forward.join(' ')).deep.eq([
    'rubric-A-name',
    'rubric-A-description',
    'rubric-A-type',
    'rubric-A-minimum',
    'rubric-A-maximum',
    'rubric-B-name'
  ])
  const backward = ['rubric-B-name']
  for (let i = 0; i < 5; i++) backward.push(await press('Shift+Tab'))
  expect(backward, 'Shift+Tab: ' + backward.join(' ')).deep.eq(
    [...forward].reverse()
  )
  // From the last row's last cell, Tab leaves the grid and reaches Save
  // ratings with no click.
  await web.m.tapOn({ css: '[data-testid="rubric-C-maximum"]' })
  log.push('$ tap rubric-C-maximum', await focusedId(web))
  const out = await press('Tab')
  expect(out.startsWith('rubric-'), 'Tab leaves the grid').eq(false)
  let reached = false
  for (let i = 0; i < 12 && !reached; i++)
    reached = (await press('Tab')) === '(Save ratings)'
  expect(reached, 'Tab reaches Save ratings').eq(true)
  await web.m.tapOn({ css: '[data-testid="rubric-A-name"]' })
  log.push('$ tap rubric-A-name', await focusedId(web))
  expect((await press('Shift+Tab')).startsWith('rubric-')).eq(false)
  writeFileSync(
    ctx.artifact('define-ratings-tab-order.log'),
    log.join('\n') + '\n'
  )

  // Step 2: a tap near the Type cell's right edge, outside its text.
  const cell = await web.web.evaluate(() => {
    const r = document
      .querySelector('[data-testid="rubric-C-type"]')!
      .getBoundingClientRect()
    return { x: r.right - 6, y: r.top + r.height / 2 }
  })
  await web.m.tapOn({ point: `${Math.round(cell.x)},${Math.round(cell.y)}` })
  await contains(web, 'Rating type')
  await web.m.tapOn({ text: '^Formula$' })
  await web.m.assertVisible({ css: '[data-testid="rubric-C-formula"]' })
  await web.m.tapOn({ css: '[data-testid="rubric-C-formula"]' })
  await web.m.inputText({ text: '=A+B' })

  // Step 3: a problem saves nothing; pressing it focuses its cell.
  await web.m.tapOn({ css: '[data-testid="rubric-B-minimum"]' })
  await web.m.pressKey({ key: 'Backspace' })
  await web.m.inputText({ text: '9' })
  await web.m.tapOn({ text: '^Save ratings$' })
  await ctx.checkpoint(
    'problem-listed',
    {
      expect: [
        { text: '^B · .*' },
        { text: '^Define ratings$' },
        { text: '^Review ratings$', absent: true },
        { text: '^Validate ratings$', absent: true }
      ],
      readBack: async () => {
        expect(await stored()).deep.eq(before)
      }
    },
    web.m
  )
  await web.m.tapOn({ css: '[data-testid="rubric-A-name"]' })
  await web.m.tapOn({ text: '^B · .*' })
  expect(await focusedId(web)).eq('rubric-B-maximum')

  // Step 4: fixed, Save ratings saves and returns to the overview.
  await web.m.tapOn({ css: '[data-testid="rubric-B-minimum"]' })
  await web.m.pressKey({ key: 'Backspace' })
  await web.m.inputText({ text: '1' })
  await web.m.tapOn({ text: '^Save ratings$' })
  await ctx.checkpoint(
    'saved',
    {
      expect: [
        { text: '^Players · 0$', timeout: 15000 },
        { text: '^Define ratings$', absent: true }
      ],
      readBack: async () => {
        const saved = await stored()
        expect(saved.map(r => [r.letter, r.type])).deep.eq([
          ['A', 'integer'],
          ['B', 'integer'],
          ['C', 'formula']
        ])
        expect(saved[1]).include({ minimum: 1, maximum: 5 })
        expect(saved[2]).include({ formula: '=A+B' })
      }
    },
    web.m
  )
  await web.m.tapOn({ text: '^Ratings$' })
  await contains(web, 'Define ratings')
  await web.m.assertVisible({ css: '[data-testid="rubric-C-formula"]' })
  await web.m.assertVisible({ text: '^Formula$' })
}

export default defineHarness({
  id: 'league/assessments/rubric',
  title:
    'A league administrator tabs across Define ratings row by row, opens the type sheet from anywhere in a Type cell and saves ratings directly',
  kind: 'e2e',
  covers: [
    'src/app/assessments/RubricEditor.tsx',
    'src/app/assessments/rubricNavigation.ts',
    'src/server/assessments/service.ts'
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
  faults: ['api-500', 'not-saved', 'wrong-data'],
  manual: false,
  scenarios: { 'tab-type-and-save': tabTypeAndSave }
})
