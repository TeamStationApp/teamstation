import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import { seedRoom } from '../../../rigs/league/draftRoom'
import { seedAgeRoom } from '../../../rigs/league/leagueAgeDraft'
import { checkNativeAgeOrder } from '../../../rigs/league/nativeAgeOrder'
import { flatten, label } from '../../../rigs/people/pinnedHeadLogic'
import { stackSql } from '../../../rigs/umpires/seed'

/** Scroll from inside the content, then tap only when the full row clears the search dock and tabs. */
async function tapRow(
  m: Awaited<ReturnType<HarnessContext['attach']>>,
  pattern: string
): Promise<void> {
  const target = new RegExp(pattern)
  for (let attempt = 0; attempt < 24; attempt++) {
    const tree = await m.hierarchy()
    const nodes = flatten(tree)
    const height = Math.max(
      ...nodes.map(n => (n.bounds?.y ?? 0) + (n.bounds?.height ?? 0))
    )
    const dock = nodes.find(
      n => n.id?.endsWith('search-field-input') === true
    )?.bounds
    const tabs = nodes.find(
      n => n.id?.endsWith('tab-bar-capsule') === true
    )?.bounds
    const bottom = Math.min(dock?.y ?? height, tabs?.y ?? height, height * 0.94)
    const matches = nodes.filter(
      n =>
        target.test(label(n)) &&
        n.bounds != null &&
        n.bounds.height > 0 &&
        n.bounds.width > 0
    )
    const visible = matches.find(
      n =>
        n.bounds!.y > height * 0.08 && n.bounds!.y + n.bounds!.height < bottom
    )
    if (visible?.bounds != null) {
      const b = visible.bounds
      await m.tapOn({
        point:
          Math.round(b.x + b.width / 2) + ',' + Math.round(b.y + b.height / 2)
      })
      return
    }
    const above = matches.some(n => n.bounds!.y < height * 0.08)
    await m.swipe({
      start: above ? '45%, 35%' : '45%, 61%',
      end: above ? '45%, 59%' : '45%, 35%',
      duration: 360
    })
  }
  throw new Error(
    'Could not scroll the full draft control into view: ' + pattern
  )
}

async function managerToFamily(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  await assessmentDay(ctx, world, 'Saturday tryouts')
  await assessmentDay(ctx, world, 'Sunday tryouts')
  const { draft } = await seedRoom(ctx, world)
  const ageRoom = await seedAgeRoom(ctx, world)
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  const league = '/groups/league/' + world.ids.league
  const signIn = async (role: string): Promise<void> => {
    await launchAppFresh(m, { appId })
    await pointAtStack(m, ctx.stack.origin, appId)
    await ctx.signIn(role, m)
  }
  const openDraft = async (): Promise<void> => {
    await openInApp(m, appId, appLink(league))
    await tapRow(m, '^Draft$')
    await m.tapOn({ text: 'Spring draft.*', timeout: 20000 })
  }
  const tap = async (text: string): Promise<void> =>
    m.tapOn({ text, timeout: 15000 })
  const see = async (text: string): Promise<void> =>
    m.assertVisible({ text, timeout: 20000 })

  await signIn('ada')
  await openInApp(m, appId, appLink(ageRoom.path))
  await tapRow(m, '^League age cutoff.*')
  await ctx.checkpoint(
    'draft-age-settings',
    { expect: [{ id: 'league-age-cutoff-suggest', timeout: 20000 }] },
    m
  )
  await m.tapOn({ id: 'league-age-cutoff-suggest' })
  await m.tapOn({ id: 'league-age-cutoff-date' })
  await tap('^Choose ' + ageRoom.year + '-08-15$')
  await tap('^Use date$')
  await m.tapOn({ id: 'league-age-cutoff-save' })
  await tapRow(m, '^Start draft$')
  await tap('^Confirm start$')
  await m.scrollUntilVisible({
    element: { text: '^Demo Hawks · Pick 1$' },
    direction: 'UP'
  })
  await openDraft()
  await tapRow(m, '^Add from assessments$')
  await tap('Saturday tryouts')
  await tap('Sunday tryouts')
  await tap('Preview players')
  await see('1 unique players?')
  await tap('Import 1 players?')
  await see('Ratings can still change.*')
  await tapRow(m, '^Start draft$')
  await tap('^Confirm start$')

  await signIn('lou')
  await openInApp(m, appId, appLink(ageRoom.path))
  await checkNativeAgeOrder(ctx, m, ageRoom)
  await tapRow(m, '^Player details for Hank.*')
  await tap('^Select player$')
  await see(
    'Confirming reserves this player and advances the turn to Draft Eagles.'
  )
  await m.tapOn({ id: 'draft-confirm-pick' })
  await m.scrollUntilVisible({
    element: { text: '^Draft Eagles · Pick 2$' },
    direction: 'UP'
  })
  expect(
    (
      await sql(
        'select actor_id, player_id, team_id from draft_picks where draft_id=$1',
        [ageRoom.draft]
      )
    ).rows
  ).deep.equal([
    {
      actor_id: world.accounts.lou.userId,
      player_id: ageRoom.players[4].id,
      team_id: world.ids.hawks
    }
  ])
  await openDraft()
  await see('Ratings can still change.*')
  await tapRow(m, '^Player details for Billy.*')
  await see('.*Original readings')
  await tap('^Select player$')
  await see('Demo Hawks selects Billy.*')
  await see('Confirming reserves this player and finishes the draft.')
  await m.tapOn({ id: 'draft-confirm-pick' })
  await see('Pick history')
  expect(
    (
      await sql(
        'select actor_id, player_id, team_id from draft_picks where draft_id=$1',
        [draft]
      )
    ).rows
  ).deep.equal([
    {
      actor_id: world.accounts.lou.userId,
      player_id: world.accounts.billy.userId,
      team_id: world.ids.hawks
    }
  ])

  await signIn('ada')
  await openDraft()
  await tapRow(m, '^Review publication$')
  await see('Already on roster')
  await tapRow(m, '^Publish placements$')
  await tap('^Confirm publication$')
  const announcements = async (): Promise<number> =>
    Number(
      (
        await sql(
          'select count(*) as n from draft_announcements where draft_id=$1',
          [draft]
        )
      ).rows[0].n
    )
  await m.assertVisible({ id: 'draft-family-announcements', timeout: 20000 })
  expect(await announcements()).eq(0)
  await m.tapOn({ id: 'draft-family-announcements' })
  await see('.*Uma Lee.*')
  await tapRow(m, '^Send family announcements$')
  await tap('^Confirm send$')
  await m.assertVisible({ id: 'draft-family-announcements', timeout: 20000 })
  expect(await announcements()).greaterThan(0)

  await signIn('uma')
  await openInApp(m, appId, appLink('/notifications'))
  await tap('^History$')
  await see('Team placement')
  await see('Billy.* joins Demo Hawks\\.')
}

export default defineHarness({
  id: 'league/draft/native-publication',
  title:
    'A coach sorts a draft by league age and ratings, confirms picks, and a guardian receives the published placement',
  kind: 'e2e',
  covers: [
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/DraftImports.tsx',
    'src/app/drafts/DraftPublication.tsx',
    'src/server/drafts/publication.ts',
    'src/server/drafts/turns.ts',
    'src/server/drafts/board.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 11,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarios: { 'manager-to-family': managerToFamily }
})
