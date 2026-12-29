import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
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
import { apiAs } from '../../schedule/divisions/divisionWeb'

const ASSESSMENTS = 'Player Assessments'
const DRAFT = 'Draft'
/** The row's title: an iPhone reads the line beneath it too. */
const AUTO_SCHEDULER = '^Auto-Scheduler(, .*)?$'
const PLAYERS = '^Players(, .*)?$'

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
): Promise<{ x: number; y: number; width: number; height: number }> {
  const node = (await shownNodes(m)).find(
    one =>
      (id != null && String(one.id ?? '').endsWith(id)) ||
      text?.test(String(one.text ?? '')) === true
  )
  if (node?.bounds == null)
    throw new Error(`nothing drawn for ${id ?? String(text)}`)
  return node.bounds
}

/** The app on the row's phone, signed in on the stack as the league's admin. */
async function adminPhone(ctx: HarnessContext): Promise<{
  world: FixtureManifest
  m: ReturnType<HarnessContext['attached']>
  platform: 'ios' | 'android'
  appId: string
}> {
  const world = await ctx.fixture(SEASON_WORLD)
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('leagueAdmin', m)
  return { world, m, platform, appId }
}

/**
 * On a phone, a season's page that is open and at rest as the programs' rows
 * arrive in it, on film. This server sends them with the season, so the page
 * opens with them; one that does not send them yet is what the page must keep
 * still for. The fault server stands in for it: the season's first read lacks
 * the two fields, so the Auto-Scheduler follows Players. Back from Players
 * reads the season again, held until the page has come to rest; the rows then
 * come in above the Auto-Scheduler, which slides down to the page's end. The
 * season has no division, so where they come is in sight without a scroll.
 * Where each row ends is checked; that they move and never jump is for the
 * film to show.
 */
async function programsArrive(ctx: HarnessContext): Promise<void> {
  const { world, m, appId } = await adminPhone(ctx)
  const made = await apiAs(ctx, world, 'leagueAdmin', 'POST', '/seasons', {
    leagueId: world.ids.harbor,
    name: 'Fall 2027',
    startsOn: '2027-09-06',
    endsOn: '2027-11-20',
    timezone: 'UTC',
    idempotencyKey: `${world.nonce}-programs-arrive`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  const season = String(made.body.id)
  const { control } = ctx.stack
  if (control === undefined)
    throw new BlockedError('this stack has no fault server to hold the read')
  const rule = async (spec: Record<string, unknown>): Promise<string> =>
    (
      (await control.call('PUT', 'rules', {
        class: 'season-read',
        conversation: season,
        ...spec
      })) as { rule: { id: string } }
    ).rule.id

  const older = await rule({
    action: 'without',
    fields: ['canOpenAssessments', 'canOpenDrafts']
  })
  await openInApp(m, appId, appLink('/seasons/' + season))
  await m.assertVisible({ text: AUTO_SCHEDULER, timeout: 20000 })
  await m.waitForAnimationToEnd()
  /** How far below the Players row the Auto-Scheduler is, wherever the page is scrolled. */
  const below = async (): Promise<number> =>
    (await boxOf(m, { text: new RegExp(AUTO_SCHEDULER) })).y -
    (await boxOf(m, { text: new RegExp(PLAYERS) })).y
  const before = await below()
  await m.assertNotVisible({ text: `^${DRAFT}$` })
  await m.tapOn({ text: PLAYERS, timeout: 15000 })
  await m.assertVisible({ id: 'pool-create-player', timeout: 20000 })
  await m.waitForAnimationToEnd()
  await control.call('DELETE', `rules/${older}`)
  const held = await rule({ action: 'defer' })

  await recordScreen(m, ctx.runDir, 'season-page-programs', async () => {
    await m.tapOn({ text: '^(Back|Go back)$', timeout: 15000 })
    await m.assertVisible({ text: AUTO_SCHEDULER, timeout: 15000 })
    // The page rests, open, with the read still held.
    await pause(AT_REST_MS)
    await m.assertNotVisible({ text: `^${DRAFT}$` })
    await control.call('DELETE', `rules/${held}`)
    await m.assertVisible({ text: `^${ASSESSMENTS}$`, timeout: 15000 })
    await pause(AT_REST_MS)
    // It ends under a short phone's tab bar, or past its screen: to the end
    // of the page.
    await m.swipe({ start: '50%,60%', end: '50%,30%', duration: 600 })
    await pause(AT_REST_MS)
  })
  const bar = navTop(await shownNodes(m), Infinity)
  expect(bar, 'the tab bar on show').lessThan(Infinity)
  const draft = await boxOf(m, { text: /^Draft$/ })
  const last = await boxOf(m, { text: new RegExp(AUTO_SCHEDULER) })
  expect(last.y, 'the Auto-Scheduler below Draft').gte(draft.y + draft.height)
  expect((await below()) - before, 'moved down by the two rows').gt(
    2 * draft.height
  )
  expect(last.y + last.height, 'the last row above the tab bar').lte(bar)
  await m.takeScreenshot(ctx.artifact('season-page-programs-after.png'))
}

/** How long the film holds the page at rest, before the rows come and after. */
const AT_REST_MS = 1500
const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * On a phone: the season page, with the programs' rows and then the
 * Auto-Scheduler last, above the tab bar; its Players with the search docked
 * at the foot and risen over the keyboard; and a player created there from
 * the name typed.
 */
async function phone(ctx: HarnessContext): Promise<void> {
  const { world, m, platform, appId } = await adminPhone(ctx)
  const season = '/seasons/' + world.ids.spring2027
  await openInApp(m, appId, appLink(season))
  await m.scrollUntilVisible({ element: { text: AUTO_SCHEDULER } })
  await m.assertVisible({ text: `^${DRAFT}$` })
  await m.assertVisible({ text: `^${ASSESSMENTS}$` })
  const draft = await boxOf(m, { text: /^Draft$/ })
  const last = await boxOf(m, { text: new RegExp(AUTO_SCHEDULER) })
  expect(last.y, 'the Auto-Scheduler below Draft').gte(draft.y + draft.height)
  // The app's own bar on Android, the system's on an iPhone.
  const bar = navTop(await shownNodes(m), Infinity)
  expect(bar, 'the tab bar on show').lessThan(Infinity)
  expect(last.y + last.height, 'the last row above the tab bar').lte(bar)
  await m.takeScreenshot(ctx.artifact('season-page-after.png'))

  await openInApp(m, appId, appLink(season + '/players'))
  await m.assertVisible({ text: '.*59 players$', timeout: 20000 })
  const docked = await boxOf(m, { id: 'search-field-input' })
  await m.tapOn({ id: 'search-field-input' })
  await typeKeys(m, platform === 'ios', 'Satchel Paige')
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
  await m.assertVisible({ text: '^Nothing matches.$', timeout: 20000 })
  await m.tapOn({ id: 'pool-create-player', timeout: 15000 })
  await m.assertVisible({ text: '^Create player$', timeout: 15000 })
  await m.takeScreenshot(ctx.artifact('season-player-create-phone.png'))
  await m.tapOn({ text: '^Add to season$', timeout: 15000 })
  await m.assertVisible({ text: '.*60 players$', timeout: 20000 })
  await m.assertVisible({ text: '^Remove Satchel Paige$', timeout: 15000 })
  // The dialog leaves the search in sight: over the keyboard that comes back
  // on an iPhone, and at the foot on Android, whose keyboard stays away.
  await m.waitForAnimationToEnd()
  await eventually(async () => {
    const after = await boxOf(m, { id: 'search-field-input' })
    expect(after.y, 'the search once the player is made').closeTo(
      platform === 'ios' ? risen.y : docked.y,
      2
    )
  })
  await m.takeScreenshot(ctx.artifact('season-player-added-phone.png'))
}

export default defineHarness({
  id: 'league/season/tools',
  title:
    'Player Assessments, Draft and then the Auto-Scheduler end a season, each for whoever may open it, and nowhere on the league',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/SeasonPlayersScreen.tsx',
    'src/app/assessments/PoolSearch.tsx',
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
    phone: ['ios-app', 'android-app'],
    'programs-arrive': ['ios-app', 'android-app']
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'who-sees': whoSees,
    phone,
    'programs-arrive': programsArrive
  }
})
