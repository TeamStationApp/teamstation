import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'
import { until } from '../../../rigs/umpires/web'

async function seedRoom(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<{ draft: string; path: string }> {
  const sql = stackSql(ctx)
  const { league, regular, hawks } = world.ids
  const draft = newId('draft')
  await insert(sql, 'league_drafts', {
    id: draft,
    name: 'Spring draft',
    league_id: league,
    season_id: regular
  })
  await insert(sql, 'draft_teams', {
    draft_id: draft,
    team_id: hawks,
    position: 0
  })
  await sql(
    "update scope_roles set is_head_coach=false where scope_type='team' and scope_id=$1 and is_head_coach",
    [hawks]
  )
  await insert(sql, 'scope_roles', {
    id: newId('role'),
    scope_type: 'team',
    scope_id: hawks,
    role: 'coach',
    is_head_coach: true,
    user_id: world.accounts.lou.userId,
    granted_by: world.accounts.ada.userId
  })
  return { draft, path: '/groups/league/' + league + '/drafts/' + draft }
}

/** The manager sees the same warning as the administrator on an independently
 * signed-in phone-width client. The existing roster remains effective throughout. */
async function publish(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const saturday = await assessmentDay(ctx, world, 'Saturday tryouts')
  await insert(sql, 'assessment_entries', {
    assessment_id: saturday,
    player_id: world.accounts.billy.userId,
    assessor_id: world.accounts.uma.userId,
    rating_id: 'note',
    version: 1,
    note: Array.from(
      { length: 36 },
      (_, i) => 'Attempt ' + (i + 1) + ': quick release.'
    ).join('\n')
  })
  await assessmentDay(ctx, world, 'Sunday tryouts')
  const { draft, path } = await seedRoom(ctx, world)
  const admin = await signedIn(ctx, world, 'ada', WIDE, { clock: false, path })
  const family = async (): Promise<void> => {
    await admin.m.assertVisible({
      id: 'draft-family-announcements',
      timeout: 20000
    })
    await admin.m.tapOn({ id: 'draft-family-announcements', timeout: 15000 })
  }
  const tap = async (text: string): Promise<void> =>
    await admin.m.tapOn({ text, timeout: 12000 })
  await tap('Add from assessments')
  await tap('Saturday tryouts')
  await tap('Sunday tryouts')
  await tap('Preview players')
  await admin.m.assertVisible({ text: '1 unique players.*|1 unique player.*' })
  await tap('Import 1 players?')
  await admin.m.assertVisible({
    text: 'Ratings can still change.*Saturday.*Sunday.*|Ratings can still change.*Sunday.*Saturday.*'
  })
  await admin.m.assertVisible({
    text: '2 assessments · 1 distinct player · 1 unrated'
  })
  await tap('Start draft')
  await tap('Confirm start')
  const head = await signedIn(ctx, world, 'lou', NARROW, { clock: false, path })
  await head.m.assertVisible({ text: 'Ratings can still change.*' })
  await head.m.tapOn({ text: 'Player details for Billy.*' })
  await head.m.assertVisible({ text: '.*Original readings' })
  await until(head, () => {
    const body = document.querySelector<HTMLElement>(
      '[data-testid="draft-player-readings"]'
    )
    return (
      body != null &&
      body.scrollHeight > body.clientHeight &&
      body.innerText.includes('Attempt 36: quick release.')
    )
  })
  await head.m.scroll({ direction: 'down' })
  await until(head, () => {
    const body = document.querySelector('[data-testid="draft-player-readings"]')
    return body != null && body.scrollTop > 0
  })
  await head.m.tapOn({ text: 'Select player' })
  await head.m.assertVisible({ text: 'Demo Hawks selects Billy.*' })
  await head.m.assertVisible({
    text: 'Confirming reserves this player and finishes the draft.'
  })
  await head.m.tapOn({ id: 'draft-confirm-pick' })
  await tap('Review publication')
  await admin.m.assertVisible({ text: 'Already on roster' })
  await tap('Publish placements')
  await tap('Confirm publication')
  const sent = async (): Promise<number> =>
    Number(
      (
        await sql(
          'select count(*) as n from draft_announcements where draft_id=$1',
          [draft]
        )
      ).rows[0].n
    )
  expect(await sent()).eq(0)
  await family()
  await admin.m.assertVisible({ text: '.*Uma Lee.*' })
  await tap('Send family announcements')
  await tap('Confirm send')
  await family()
  await admin.m.assertVisible({ text: '.*Sent.*' })
  expect(await sent()).greaterThan(0)
}

async function liveSource(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const source = await assessmentDay(ctx, world, 'Fresh readings')
  const { path } = await seedRoom(ctx, world)
  const admin = await signedIn(ctx, world, 'ada', WIDE, { clock: false, path })
  const tap = async (text: string): Promise<void> =>
    await admin.m.tapOn({ text, timeout: 15000 })
  await tap('Add from assessments')
  await tap('Fresh readings')
  await tap('Preview players')
  await tap('Import 1 player')
  await tap('Start draft')
  await tap('Confirm start')
  const manager = await signedIn(ctx, world, 'lou', NARROW, {
    clock: false,
    path
  })
  await manager.m.assertVisible({ text: 'Ratings can still change.*' })
  await manager.m.tapOn({ text: 'Player details for Billy.*' })
  await manager.m.assertVisible({ text: 'Throwing · N/A · 0 contributors' })
  const assessor = await signedIn(ctx, world, 'uma', NARROW, {
    clock: false,
    path: '/groups/league/' + world.ids.league + '/assessments/' + source
  })
  await assessor.m.tapOn({ text: 'Start player assessments' })
  await assessor.m.tapOn({ css: '[aria-label^="Throwing for "]' })
  await assessor.m.pressKey({ key: 'Enter' })
  await assessor.m.tapOn({ css: 'input[aria-label="Enter rating"]' })
  await assessor.m.inputText({ text: '4' })
  await assessor.m.tapOn({ text: '^Done$' })
  await assessor.m.assertVisible({ text: 'Saved' })
  await manager.m.assertVisible({
    text: 'Throwing · 4 · 1 contributors?',
    timeout: 20000
  })
  await manager.m.assertVisible({ text: '^Throwing · 4$' })
  await manager.m.tapOn({ text: '^Done$' })
  await tap('Review Fresh readings')
  await tap('Close assessment')
  await tap('Permanently close assessment')
  await admin.m.assertVisible({ text: 'Closed · .*' })
  await manager.m.assertNotVisible({
    text: 'Ratings can still change.*',
    timeout: 20000
  })
  await manager.m.tapOn({ text: 'Player details for Billy.*' })
  await manager.m.assertVisible({ text: 'Throwing · 4 · 1 contributors?' })
  await manager.m.tapOn({ text: 'Select player' })
  await manager.m.tapOn({ id: 'draft-confirm-pick' })
  await manager.m.assertVisible({ text: 'Pick history', timeout: 15000 })
}

export default defineHarness({
  id: 'league/draft/publish',
  title:
    'A league imports overlapping tryout days and a team manager confirms the pick before separate roster publication and family notification',
  kind: 'e2e',
  covers: [
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/drafts/DraftImports.tsx',
    'src/app/drafts/DraftPublication.tsx',
    'src/server/drafts/publication.ts',
    'src/server/drafts/turns.ts'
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
    'manager-to-family': publish,
    'live-source-and-close': liveSource
  }
})
