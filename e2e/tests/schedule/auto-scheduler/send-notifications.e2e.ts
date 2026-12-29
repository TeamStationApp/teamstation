import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  labelCss,
  pageHolds,
  sqlRows,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  buildAndPublishGames,
  buildPracticeRun,
  openPracticeWorld,
  publishPracticeRun,
  selectDivisions
} from '../../../rigs/schedule/practiceRuns'
import {
  DESKTOP,
  readerOf,
  scrollTo,
  tapUncovered,
  wheelTo
} from '../../../rigs/schedule/schedulerSteps'

async function summaryAndApprovals(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, { observeNetwork: 'bodies' })
  const { web, ids, manifest, visit, names } = world
  const guest = await ctx.browser(DESKTOP)
  await guest.m.openLink({ link: ctx.stack.origin + '/' })
  await ctx.signIn('outsideAdmin', guest.m)
  const guestRequests =
    '/game-requests?scopeKind=team&scopeId=' + ids.team('Visitors')
  const before = await api(guest, 'GET', guestRequests)
  const prior = await sqlRows(
    ctx,
    "select id from notification_events where source_type='schedulePublished' and metadata->>'divisionId'=$1",
    [ids.division]
  )
  // The Owls as a team the upgrade skipped: managed by the division without
  // playing in it, which no route can make. They remain schedulable, and
  // playing them gives the other league its own consent.
  await sqlRows(
    ctx,
    'update division_teams set active=false where division_id=$1 and team_id=$2',
    [ids.division, ids.team('Owls')]
  )
  for (const name of [
    'Hawks',
    'Foxes',
    'Comets',
    'Bears',
    'Otters',
    'Herons',
    'Rockets'
  ]) {
    await api(
      web,
      'PUT',
      '/divisions/' + ids.division + '/memberships/' + ids.team(name),
      { exhibition: true }
    )
  }
  await buildAndPublishGames(world)
  await selectDivisions(world, [ids.division])
  const practices = await buildPracticeRun(world)
  await publishPracticeRun(web, practices.id)
  const held = await sqlRows(
    ctx,
    "select id,held,expires_at from group_requests where kind='game' and status='pending' and terms->'game'->>'divisionId'=$1",
    [ids.division]
  )
  expect(held.length).greaterThan(0)
  for (const row of held) {
    expect(row.held).equals(true)
    expect(new Date(String(row.expires_at)).getUTCFullYear()).equals(9999)
  }
  expect(await api(guest, 'GET', guestRequests)).deep.equals(before)
  const inboxBefore = await api(guest, 'GET', '/me/notifications')
  expect(
    held.some(r => JSON.stringify(inboxBefore).includes(String(r.id)))
  ).equals(false)
  expect(
    await sqlRows(
      ctx,
      "select id from notification_events where source_type='groupRequest' and source_id=any($1::text[])",
      [held.map(r => r.id)]
    )
  ).deep.equals([])
  expect(
    await sqlRows(
      ctx,
      "select id from notification_events where source_type='schedulePublished' and metadata->>'divisionId'=$1",
      [ids.division]
    )
  ).deep.equals(prior)
  const path = stagePaths(ids).scheduler
  await visit(path)
  await pageHolds(web, 'Changes not sent')
  await pageHolds(web, 'Build practices')
  await pageHolds(web, 'Clear games and practices')
  await pageHolds(web, 'Send notifications')
  await scrollTo(
    web.m,
    { css: labelCss(names.regular + ': Set constraints') },
    'start'
  )
  // Keep the division's Set pill in view while showing the bottom actions.
  await scrollTo(web.m, { text: 'Send notifications…' })
  await web.m.takeScreenshot(ctx.artifact('auto-scheduler-after.png'))
  const endpoint = '/api/v1/leagues/' + ids.league + '/schedule-sends'
  async function send(): Promise<{ teams: number; released: number }> {
    await visit(path)
    await tapText(web, 'Send notifications…')
    const selector =
      '[data-testid="schedule-send-sheet"] ' + labelCss(names.regular)
    const checked = await web.web.evaluate((s: string) => {
      const el = document.querySelector(s)
      return el === null ? null : el.getAttribute('aria-checked')
    }, selector)
    expect(checked).oneOf(['true', 'false'])
    if (checked === 'false') await tapUncovered(web.m, selector)
    const since = await web.network.mark()
    await tapLabel(web, 'Send divisional notifications')
    const sent = await web.network.waitForResponse(
      { url: endpoint, method: 'POST' },
      { since, need: 'body' }
    )
    expect(sent.response.status).equals(200)
    return web.network.json(sent) as { teams: number; released: number }
  }
  const first = await send()
  expect(first.released).equals(held.length)
  const requested = await api(guest, 'GET', guestRequests)
  const released = await sqlRows(
    ctx,
    'select id,sent_at,expires_at,held from group_requests where id=any($1::text[])',
    [held.map(r => r.id)]
  )
  expect(released).length(held.length)
  for (const row of released) {
    expect(row.held).equals(false)
    expect(
      new Date(String(row.expires_at)).getTime() -
        new Date(String(row.sent_at)).getTime()
    ).equals(7 * 86400000)
    expect(JSON.stringify(requested)).includes(String(row.id))
  }
  const received = await api(guest, 'GET', '/me/notifications')
  expect(
    held.some(r => JSON.stringify(received).includes(String(r.id)))
  ).equals(true)
  const summaries = await sqlRows(
    ctx,
    "select metadata,recorded_recipients from notification_events where source_type='schedulePublished' and metadata->>'divisionId'=$1",
    [ids.division]
  )
  expect(summaries).length(first.teams)
  const visited = new Set<string>()
  for (const row of summaries) {
    const meta = row.metadata as { teamId: string; description: string }
    expect(visited.has(meta.teamId)).equals(false)
    visited.add(meta.teamId)
    expect(meta.description).includes(names.regular)
    const scheduled = await sqlRows(
      ctx,
      "select count(*) as n from games where status<>'cancelled' and division_id=$1 and $2 in (home_team_id,away_team_id)",
      [ids.division, meta.teamId]
    )
    const waiting = await sqlRows(
      ctx,
      "select count(*) as n from group_requests where kind='game' and status='pending' and terms->'game'->>'divisionId'=$1 and $2 in (terms->'game'->>'homeTeamId',terms->'game'->>'awayTeamId')",
      [ids.division, meta.teamId]
    )
    const count = Number(scheduled[0].n) + Number(waiting[0].n)
    expect(meta.description).includes(count + ' game')
    expect(meta.description).includes(
      practices.practices.filter(p => p.teamId === meta.teamId).length +
        ' practice'
    )
  }
  const external = summaries.find(
    r => (r.metadata as { teamId: string }).teamId === ids.team('Visitors')
  )
  expect(external?.recorded_recipients).includes(
    manifest.accounts.outsideAdmin.userId
  )
  await guest.m.openLink({ link: ctx.stack.origin + '/notifications' })
  await tapText(guest, 'History')
  const label = (external!.metadata as { title: string }).title
  await wheelTo(guest.m, readerOf(guest), label)
  await pageHolds(guest, label)
  await guest.m.scrollUntilVisible({
    element: { text: label },
    centerElement: true
  })
  await guest.m.takeScreenshot(ctx.artifact('send-summary-notice.png'))
  await visit(path)
  await pageHolds(web, 'Build practices')
  await web.m.assertNotVisible({ text: 'Changes not sent' })
  const setup = await api<{
    divisions: Array<{ id: string; changedAt: string; sentAt: string }>
  }>(web, 'GET', '/leagues/' + ids.league + '/schedule-setup')
  const stamp = setup.divisions.find(s => s.id === ids.division)!
  expect(Date.parse(stamp.sentAt)).at.least(Date.parse(stamp.changedAt))
  const again = await send()
  expect(again).deep.equals({ teams: first.teams, released: 0 })
  expect(
    await sqlRows(
      ctx,
      "select count(*) as n from notification_events where source_type='schedulePublished' and metadata->>'divisionId'=$1",
      [ids.division]
    )
  ).deep.equals([{ n: String(first.teams * 2) }])
  writeFileSync(
    ctx.artifact('send-api.log'),
    [
      '$ POST ' + endpoint,
      JSON.stringify({ teams: first.teams, released: first.released }),
      '$ GET /api/v1/game-requests lists every released request',
      'Released requests with fresh expiry ' + JSON.stringify(released),
      '$ POST ' + endpoint,
      JSON.stringify({ teams: again.teams, released: again.released })
    ].join('\n') + '\n'
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/send-notifications',
  title: 'Send one division summary per team and release pending approvals',
  kind: 'e2e',
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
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
    'src/server/autoScheduler/send.ts',
    'src/server/schedule/gameApprovals.ts',
    'src/server/notifications/inbox.ts'
  ],
  scenarios: { 'summary-and-approvals': summaryAndApprovals }
})
