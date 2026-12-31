import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ClearCounts } from '../../../../src/common/scheduleClearing'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  must,
  pageHolds,
  sqlRows
} from '../../../rigs/schedule/divisionStages'
import {
  buildAndPublishGames,
  buildPracticeRun,
  clearPracticeCalendar,
  openPracticeWorld,
  publishPracticeRun,
  selectDivisions
} from '../../../rigs/schedule/practiceRuns'
import { DESKTOP } from '../../../rigs/schedule/schedulerSteps'

/** What a clearing counts, of all that its answer carries. */
function countsOf(answer?: ClearCounts): Partial<ClearCounts> {
  return { games: answer?.games, practices: answer?.practices }
}

async function gamesAndPractices(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, { observeNetwork: 'bodies' })
  const { on } = world
  const { web, ids, manifest } = world
  const divisions = [ids.division, ids.playoffs]
  await buildAndPublishGames(world)
  await selectDivisions(world, divisions)
  const prepared = await buildPracticeRun(world)
  await publishPracticeRun(web, prepared.id)
  expect(new Set(prepared.practices.map(p => p.divisionId))).deep.equals(
    new Set(divisions)
  )
  const guest = await ctx.browser(DESKTOP)
  await guest.m.openLink({ link: ctx.stack.origin + '/' })
  await ctx.signIn('outsideAdmin', guest.m)
  const visitor = ids.team('Visitors')
  // Put the visitor's game in the first visible page of its schedule.
  const startAt = on('2027-03-01T13:00:00Z')
  const proposal = await api<{ gameId: string; status: string }>(
    web,
    'POST',
    '/game-requests',
    {
      sender: { kind: 'division', id: ids.division },
      game: {
        homeTeamId: ids.team('Owls'),
        awayTeamId: visitor,
        divisionId: ids.division,
        startAt,
        endAt: on('2027-03-01T15:00:00Z'),
        timezone: 'America/New_York',
        venue: 'Clearing comparison park',
        status: 'scheduled'
      },
      idempotencyKey: 'clear-interleague-' + manifest.nonce
    }
  )
  // Active membership delegates consent to this game's division administrator.
  expect(proposal.status).equals('accepted')
  const playoffGame = await api<{ gameId: string; status: string }>(
    web,
    'POST',
    '/game-requests',
    {
      sender: { kind: 'division', id: ids.playoffs },
      game: {
        homeTeamId: ids.team('Kestrels'),
        awayTeamId: ids.team('Terns'),
        divisionId: ids.playoffs,
        startAt: on('2027-04-20T17:00:00Z'),
        endAt: on('2027-04-20T19:00:00Z'),
        timezone: 'America/New_York',
        status: 'scheduled'
      },
      idempotencyKey: 'clear-playoffs-' + manifest.nonce
    }
  )
  expect(playoffGame.status).equals('accepted')
  const visitorGame = must(proposal.gameId, 'interleague game')
  const teamPath = '/teams/' + visitor + '?tab=schedule'
  await guest.m.openLink({ link: ctx.stack.origin + teamPath })
  await pageHolds(guest, 'Clearing comparison park')
  const filter =
    "division_id=any($1::text[]) and (start_at at time zone coalesce(timezone,'UTC'))::date between $2::date and $3::date"
  const games = await sqlRows(
    ctx,
    'select id,status,division_id from games where ' + filter,
    [divisions, on('2027-03-01'), on('2027-04-30')]
  )
  expect(
    new Set(games.filter(g => g.status === 'scheduled').map(g => g.division_id))
  ).deep.equals(new Set(divisions))
  const practices = await sqlRows(
    ctx,
    "select id from team_events where event_type='practice' and " + filter,
    [divisions, on('2027-03-01'), on('2027-04-30')]
  )
  const assigned = await sqlRows(
    ctx,
    'select game_id from umpire_assignments where game_id=$1',
    [ids.g1]
  )
  expect(assigned).length(1)
  expect(games.find(g => g.id === manifest.ids.practicePlayed)?.status).equals(
    'final'
  )
  expect(practices.length).greaterThan(0)
  const goal: ClearCounts = {
    games: {
      cleared: games.filter(g => g.status === 'scheduled').length,
      kept: games.filter(g => g.status === 'final' || g.status === 'inProgress')
        .length
    },
    practices: { deleted: practices.length }
  }
  const notices = async (): Promise<unknown[]> =>
    await sqlRows(
      ctx,
      'select source_type, count(*) as count from notification_events group by source_type order by source_type'
    )
  const before = await notices()
  const time = Date.now()
  let dryRunResponse: ClearCounts | undefined
  const result = await clearPracticeCalendar(
    world,
    {
      divisionIds: divisions,
      from: on('2027-03-01'),
      until: on('2027-04-30'),
      games: true,
      practices: true
    },
    async counts => {
      dryRunResponse = counts
      expect(counts).deep.includes(goal)
      await web.m.takeScreenshot(ctx.artifact('clear-confirmation.png'))
      expect(
        await sqlRows(ctx, 'select status from games where id=$1', [
          visitorGame
        ])
      ).deep.equals([{ status: 'scheduled' }])
    }
  )
  expect(result).deep.includes(goal)
  expect(result).deep.equals(dryRunResponse)
  const after = await sqlRows(
    ctx,
    'select id,status,cancellation_reason from games where ' + filter,
    [divisions, on('2027-03-01'), on('2027-04-30')]
  )
  expect(after.filter(g => g.status === 'scheduled')).deep.equals([])
  expect(after.find(g => g.id === visitorGame)).includes({
    status: 'cancelled',
    cancellation_reason: 'cleared'
  })
  expect(after.find(g => g.id === manifest.ids.practicePlayed)).includes({
    status: 'final',
    cancellation_reason: null
  })
  expect(
    await sqlRows(
      ctx,
      "select id from team_events where event_type='practice' and " + filter,
      [divisions, on('2027-03-01'), on('2027-04-30')]
    )
  ).deep.equals([])
  expect(
    await sqlRows(
      ctx,
      'select game_id from umpire_assignments where game_id=$1',
      [ids.g1]
    )
  ).deep.equals([])
  await guest.m.openLink({ link: ctx.stack.origin + teamPath })
  await pageHolds(guest, world.names.team('Visitors'))
  await guest.m.assertNotVisible({ text: 'Clearing comparison park' })
  const afterNotices = await notices()
  expect(afterNotices).deep.equals(before)
  const pushReply = await ctx.stack.control?.push(time)
  expect(pushReply).to.have.property('pushes').that.deep.equals([])
  const endpoint = '/api/v1/leagues/' + ids.league + '/schedule-clearings'
  writeFileSync(
    ctx.artifact('clear-api.log'),
    [
      '$ POST ' + endpoint + ', as a dry run',
      JSON.stringify(countsOf(dryRunResponse)),
      '$ POST ' + endpoint,
      JSON.stringify(countsOf(result)),
      'Opponent game ' +
        visitorGame +
        ' ' +
        JSON.stringify(after.find(g => g.id === visitorGame)),
      'Notification totals before and after ' +
        JSON.stringify({ before, after: afterNotices })
    ].join('\n') + '\n'
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/clear',
  title: 'Clear games and practices across divisions and preserve played games',
  kind: 'e2e',
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  // It counts the whole stack's notices and pushes, so nothing may run beside it.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['push-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/server/autoScheduler/clear.ts',
    'src/server/schedule/visibleGames.ts'
  ],
  scenarios: { 'games-and-practices': gamesAndPractices }
})
