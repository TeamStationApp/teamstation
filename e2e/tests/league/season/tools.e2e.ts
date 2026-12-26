import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { typeKeys } from '../../../rigs/app/keyboardDock'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { proof, still } from '../../../rigs/league/assessmentPeople'
import { shownNodes } from '../../../rigs/league/draftTurn'
import {
  addToSeason,
  liveDraft,
  makeHeadCoach,
  programRows,
  SEASON_WORLD
} from '../../../rigs/league/seasonPrograms'
import { navTop } from '../../../rigs/people/pinnedHeadLogic'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn } from '../../../rigs/umpires/session'
import { api, bodyText, tap } from '../../../rigs/umpires/web'

const ASSESSMENTS = 'Player Assessments'
const DRAFT = 'Draft'

/**
 * Opens the season and, once it has settled, reads its last rows; then the
 * league's three tabs, none of which has either.
 */
async function rowsAre(
  ctx: HarnessContext,
  world: FixtureManifest,
  web: WebSession,
  wanted: string[]
): Promise<void> {
  const { spring2027, harbor } = world.ids
  // The rows come with the season's own read, as its divisions do.
  await openPath(ctx, web, '/seasons/' + spring2027, 'Majors ' + world.nonce)
  await still(web)
  expect(await programRows(web), 'the rows on the season').deep.eq(wanted)
  await openPath(
    ctx,
    web,
    '/groups/league/' + harbor,
    'Harbor LL ' + world.nonce
  )
  for (const tab of ['Seasons', 'Divisions', 'Teams']) {
    await tap(web, tab, 'tab')
    await still(web)
    expect(await bodyText(web), `the league's ${tab}`).not.match(
      /Player Assessments|^Draft$/m
    )
  }
}

/** What the API answers to each program's list, and to its one record. */
async function answers(
  web: WebSession,
  world: FixtureManifest,
  records: { assessment: string; draft: string }
): Promise<number[]> {
  const league = `/leagues/${world.ids.harbor}`
  const statuses: number[] = []
  for (const path of [
    `${league}/assessments/${records.assessment}`,
    `${league}/assessments/${records.assessment}/results`,
    `${league}/drafts/${records.draft}`
  ])
    statuses.push((await api(web, 'GET', path)).status)
  return statuses
}

/**
 * Who sees Player Assessments and Draft at the bottom of a season: its
 * league's administrator both; the head coach of a team in one of its drafts
 * Draft alone, and no assessment by its address or route; a parent neither,
 * until they are assigned to assess, when they see Player Assessments alone.
 * The league's own page has neither row for anybody.
 */
async function whoSees(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(SEASON_WORLD)
  const { ids, accounts } = world
  const sql = stackSql(ctx)
  const admin = await signedIn(ctx, world, 'leagueAdmin', NARROW, {
    clock: false
  })
  // With nothing made yet the administrator has both, and nobody else either.
  await rowsAre(ctx, world, admin, [ASSESSMENTS, DRAFT])
  await openPath(ctx, admin, '/seasons/' + ids.spring2027, ASSESSMENTS)
  await proof(ctx, admin, 'season-tools-admin-390.png')

  await makeHeadCoach(ctx, world)
  const coach = await signedIn(ctx, world, 'coach', NARROW, { clock: false })
  await rowsAre(ctx, world, coach, [])
  const parent = await signedIn(ctx, world, 'parent', NARROW, { clock: false })
  await rowsAre(ctx, world, parent, [])

  await addToSeason(admin, world, ['louGehrig'])
  const draft = await liveDraft(admin, world, 'Spring draft', ['louGehrig'])
  const assessment = newId('assessment')
  await insert(sql, 'league_assessments', {
    id: assessment,
    league_id: ids.harbor,
    season_id: ids.spring2027,
    name: 'Spring tryouts',
    state: 'open',
    rubric: JSON.stringify([
      {
        id: 'arm',
        letter: 'A',
        name: 'Throwing',
        description: 'Accuracy to target',
        type: 'integer',
        minimum: 0,
        maximum: 5
      }
    ])
  })
  await insert(sql, 'assessment_players', {
    assessment_id: assessment,
    user_id: ids.louGehrig,
    number: 4
  })
  const records = { assessment, draft: draft.id }

  await rowsAre(ctx, world, coach, [DRAFT])
  await openPath(ctx, coach, '/seasons/' + ids.spring2027, DRAFT)
  await proof(ctx, coach, 'season-tools-head-coach-390.png')
  const [ofAssessment, ofResults, ofDraft] = await answers(
    coach,
    world,
    records
  )
  expect(ofAssessment, 'a head coach reads no assessment').within(403, 404)
  expect(ofResults, 'nor its results').within(403, 404)
  expect(ofDraft, 'but their own draft').eq(200)

  await rowsAre(ctx, world, parent, [])
  for (const status of await answers(parent, world, records))
    expect(status, 'a parent reads none of them').within(403, 404)
  // An assessor is somebody of the league, which a guardian alone is not.
  await insert(sql, 'league_members', {
    id: newId('member'),
    league_id: ids.harbor,
    user_id: accounts.parent.userId
  })
  await insert(sql, 'assessment_assessors', {
    assessment_id: assessment,
    user_id: accounts.parent.userId
  })
  await rowsAre(ctx, world, parent, [ASSESSMENTS])
  const [assigned, , another] = await answers(parent, world, records)
  expect(assigned, 'an assessor reads the one they rate').eq(200)
  expect(another, 'and no draft').within(403, 404)
  await rowsAre(ctx, world, admin, [ASSESSMENTS, DRAFT])
}

/** The bounds of the drawn node whose id ends with `id`, or reads `text`. */
async function boxOf(
  m: ReturnType<HarnessContext['attached']>,
  { id, text }: { id?: string; text?: RegExp }
): Promise<{ y: number; height: number }> {
  const node = (await shownNodes(m)).find(
    one =>
      (id != null && String(one.id ?? '').endsWith(id)) ||
      text?.test(String(one.text ?? '')) === true
  )
  if (node?.bounds == null)
    throw new Error(`nothing drawn for ${id ?? String(text)}`)
  return node.bounds
}

/**
 * On a phone: the season's last rows clear of the tab bar, its Players with
 * the search docked at the foot and risen over the keyboard, and a player
 * found and added there, which clears the search and is saved by Save.
 */
async function phone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(SEASON_WORLD)
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('leagueAdmin', m)
  const season = '/seasons/' + world.ids.spring2027
  await openInApp(m, appId, appLink(season))
  await m.scrollUntilVisible({ element: { text: '^Auto-Scheduler$' } })
  await m.assertVisible({ text: `^${ASSESSMENTS}$` })
  await m.assertVisible({ text: `^${DRAFT}$` })
  const last = await boxOf(m, { text: /^Auto-Scheduler$/ })
  // The app's own bar on Android, the system's on an iPhone.
  const bar = navTop(await shownNodes(m), Infinity)
  expect(bar, 'the tab bar on show').lessThan(Infinity)
  expect(last.y + last.height, 'the Auto-Scheduler above the tab bar').lte(bar)
  await m.takeScreenshot(ctx.artifact('season-tools-phone.png'))

  await openInApp(m, appId, appLink(season + '/players'))
  await m.assertVisible({ text: '.*59 players$', timeout: 20000 })
  const docked = await boxOf(m, { id: 'search-field-input' })
  await m.tapOn({ id: 'search-field-input' })
  await typeKeys(m, platform === 'ios', 'Griffey')
  // An iPhone lists the field where it stood until the keyboard has settled.
  let risen = await boxOf(m, { id: 'search-field-input' })
  for (let tries = 0; tries < 10 && risen.y >= docked.y; ++tries) {
    await new Promise(resolve => setTimeout(resolve, 500))
    risen = await boxOf(m, { id: 'search-field-input' })
  }
  expect(risen.y, 'the search risen with the keyboard').lt(
    docked.y - 2 * docked.height
  )
  await m.takeScreenshot(ctx.artifact('season-players-search-phone.png'))
  await m.tapOn({ text: '^Clear search$', timeout: 15000 })
  await m.tapOn({ id: 'search-field-input' })
  await typeKeys(m, platform === 'ios', 'Gehrig')
  await m.tapOn({ text: '^Lou Gehrig(, .*)?$', timeout: 20000 })
  // The whole list is back, with him on it.
  await m.assertVisible({ text: '^Hank Aaron(, .*)?$', timeout: 20000 })
  await m.assertVisible({ text: '^Lou Gehrig(, .*)?$' })
  await m.takeScreenshot(ctx.artifact('season-player-added-phone.png'))
  await m.tapOn({ text: '^Save$' })
  await m.assertVisible({ text: '^Season settings$', timeout: 20000 })
}

export default defineHarness({
  id: 'league/season/tools',
  title:
    'Player Assessments and Draft stand at the bottom of a season for whoever may open one, and nowhere on the league',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/SeasonPlayersScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/server/assessments/access.ts',
    'src/server/assessments/programs.ts',
    'src/server/groups/publicSummary.ts'
  ],
  stack: 'isolated',
  fixtures: [SEASON_WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  scenarioOn: {
    'who-sees': ['web-chromium'],
    phone: ['ios-app', 'android-app']
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: { 'who-sees': whoSees, phone }
})
