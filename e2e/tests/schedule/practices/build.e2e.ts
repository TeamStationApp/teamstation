import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { GameIntent } from '../../../../src/common/gameApprovals'
import { gameCalendarDay } from '../../../../src/common/gameTime'
import { makeId } from '../../../../src/common/ids'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type { VenueDetail } from '../../../../src/common/venues'
import { wallInstant } from '../../../../src/common/weeklyHours'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  fillLabel,
  labelCss,
  must,
  openedPreview,
  openPractices,
  pageHolds,
  sqlRows,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  buildAndPublishGames,
  buildPracticeRun,
  clearPracticeCalendar,
  openPracticeWorld,
  publishPracticeRun,
  selectDivisions
} from '../../../rigs/schedule/practiceRuns'
import {
  DESKTOP,
  tapUncovered,
  toPageEnd
} from '../../../rigs/schedule/schedulerSteps'

async function publishAndShortfalls(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx)
  const { ids, manifest } = world
  await buildAndPublishGames(world)
  await selectDivisions(world, [ids.division, ids.playoffs])
  // The Visitors give this admin a team scheduling role for this scenario.
  const grant = makeId('scopeRole')
  await sqlRows(
    ctx,
    `insert into scope_roles (id, scope_type, scope_id, user_id, role, granted_by)
     values ($1, 'team', $2, $3, 'assistant', $4)`,
    [
      grant,
      ids.team('Visitors'),
      manifest.accounts.practiceAdmin.userId,
      manifest.accounts.outsideAdmin.userId
    ]
  )
  try {
    await verifyPublishedTeamCalendars(ctx, world)
  } finally {
    await sqlRows(ctx, 'delete from scope_roles where id=$1', [grant])
  }
}

async function verifyPublishedTeamCalendars(
  ctx: HarnessContext,
  world: Awaited<ReturnType<typeof openPracticeWorld>>
): Promise<void> {
  const { on: calendarDate, web, ids, manifest, visit } = world
  const preview = await buildPracticeRun(world)
  expect(preview.practices.some(p => p.teamId === ids.team('Visitors'))).equals(
    true
  )
  expect(new Set(preview.practices.map(p => p.divisionId))).deep.equals(
    new Set([ids.division, ids.playoffs])
  )
  expect(preview.practices.length).greaterThan(0)
  expect(
    preview.shortfalls.filter(
      s => s.weekOf === calendarDate('2027-03-29') && s.cause === 'blackout'
    ).length
  ).greaterThan(0)
  await pageHolds(web, 'SHORTFALLS')
  // The preview's first practice rows, each naming its place as Venue/Field.
  await web.m.takeScreenshot(ctx.artifact('practice-preview-rows-after.png'))
  await web.m.scrollUntilVisible({
    element: { text: 'SHORTFALLS' },
    centerElement: true
  })
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('practice-preview.png'))
  // The preview's foot at the desktop size, before it is published: its last
  // week and the space below.
  await toPageEnd(web)
  await ctx.checkpoint('preview-page-end', {
    expect: [
      { text: 'Loading practice preview', absent: true },
      { text: 'Could not load the practice preview.', absent: true }
    ]
  })
  await web.m.takeScreenshot(ctx.artifact('preview-page-end.png'))
  const before = await api(web, 'GET', '/me/notifications')
  const notices = await sqlRows(
    ctx,
    'select count(*) as total from notification_events'
  )
  const started = Date.now()
  const publication = await publishPracticeRun(web, preview.id)
  const after = await api(web, 'GET', '/me/notifications')
  expect(after).deep.equals(before)
  const pushReply = await ctx.stack.control?.push(started)
  expect(pushReply).to.have.property('pushes').that.deep.equals([])
  expect(
    await sqlRows(ctx, 'select count(*) as total from notification_events')
  ).deep.equals(notices)
  writeFileSync(
    ctx.artifact('practice-publish-silent.log'),
    [
      '$ GET /api/v1/me/notifications',
      JSON.stringify(before),
      '$ POST ' + publication.path,
      'HTTP ' + publication.status,
      JSON.stringify(publication.body),
      '$ GET /api/v1/me/notifications',
      JSON.stringify(after),
      '$ GET /__e2e/push?since=' + started,
      JSON.stringify(pushReply)
    ].join('\n') + '\n'
  )
  const games = await sqlRows(
    ctx,
    `select home_team_id,away_team_id,start_at from games where division_id=any($1::text[]) and status<>'cancelled'
    union all select terms->'game'->>'homeTeamId',terms->'game'->>'awayTeamId',(terms->'game'->>'startAt')::timestamptz
    from group_requests where kind='game' and status='pending' and terms->'game'->>'divisionId'=any($1::text[])`,
    [[ids.division, ids.playoffs]]
  )
  const stored = await sqlRows(
    ctx,
    'select id,team_id,division_id,field_id,start_at,end_at,venue from team_events where practice_preview_id=$1 order by start_at,id',
    [preview.id]
  )
  expect(stored).length(preview.practices.length)
  const distinct = new Set<string>()
  const fieldIds = [manifest.ids.practiceNorth, manifest.ids.practiceSouth]
  for (const p of stored) {
    expect(fieldIds).includes(p.field_id)
    const zone = preview.timezones[String(p.division_id)]
    const start = new Date(String(p.start_at))
    const end = new Date(String(p.end_at))
    const day = gameCalendarDay(start.toISOString(), zone)
    const local = (d: Date): string =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: zone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).format(d)
    const weekend = [0, 6].includes(new Date(day + 'T12:00:00Z').getUTCDay())
    expect(local(start) >= (weekend ? '08:00' : '16:00')).equals(true)
    expect(local(end) <= (weekend ? '13:00' : '19:00')).equals(true)
    expect(local(start)).matches(/:(00|30)$/)
    expect(end.getTime() - start.getTime()).equals(90 * 60_000)
    expect(
      day >= calendarDate('2027-03-01') && day <= calendarDate('2027-04-11')
    ).equals(true)
    expect(
      day < calendarDate('2027-03-29') || day > calendarDate('2027-04-04')
    ).equals(true)
    const key = String(p.team_id) + ' ' + day
    expect(distinct.has(key)).equals(false)
    distinct.add(key)
    expect(
      games.some(
        g =>
          [g.home_team_id, g.away_team_id].includes(p.team_id) &&
          gameCalendarDay(new Date(String(g.start_at)).toISOString(), zone) ===
            day
      )
    ).equals(false)
    expect(p.venue).equals(world.names.park)
  }
  const localTeams = [...new Set(stored.map(p => String(p.team_id)))].filter(
    id => id !== ids.team('Visitors')
  )
  for (const team of localTeams) {
    await visit('/teams/' + team + '?tab=schedule')
    await pageHolds(web, 'Practice')
    const practice = stored.find(p => p.team_id === team)!
    // The preview names each practice's place as the schedule does: Venue/Field.
    const place = preview.fieldNames[String(practice.field_id)]
    expect(place.startsWith(world.names.park + '/')).equals(true)
    await pageHolds(web, place)
    if (team === ids.team('Hawks')) {
      await web.m.scrollUntilVisible({
        element: { text: 'Practice' },
        centerElement: true
      })
      await web.m.takeScreenshot(ctx.artifact('team-schedule-after.png'))
      await visit('/games/' + String(practice.id) + '?tab=info')
      await pageHolds(web, place)
    }
  }
  const guest = await ctx.browser(DESKTOP)
  await guest.m.openLink({ link: ctx.stack.origin + '/' })
  await ctx.signIn('outsideAdmin', guest.m)
  await guest.m.openLink({
    link: ctx.stack.origin + '/teams/' + ids.team('Visitors') + '?tab=schedule'
  })
  await pageHolds(guest, 'Practice')
  await pageHolds(guest, world.names.park)
}

async function sameNightAndRotation(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx)
  const { on: calendarDate } = world
  const { web, ids, manifest, visit } = world
  const division = ids.playoffs
  await selectDivisions(world, [division])
  const hours = [1, 2, 3, 4, 5].map(weekday => ({
    weekday,
    start: '16:00',
    end: '19:00'
  }))
  const settings = {
    fieldIds: [manifest.ids.practiceNorth, manifest.ids.practiceSouth],
    blocks: [
      {
        from: calendarDate('2027-03-01'),
        until: calendarDate('2027-04-11'),
        hours,
        weekdayPractices: 1,
        weekendPractices: 0,
        practiceMinutes: 90,
        sameSlot: true
      }
    ],
    blackouts: [],
    timedBlackouts: []
  }
  const path = '/divisions/' + division + '/practice-settings'
  // Publish Fridays first. Extending the block opens earlier weekdays while
  // keeping each team's original local time and field available.
  await api(web, 'PUT', path, {
    ...settings,
    blocks: [
      {
        ...settings.blocks[0],
        until: calendarDate('2027-03-14'),
        hours: hours.filter(day => day.weekday === 5)
      }
    ]
  })
  const first = await buildPracticeRun(world)
  await publishPracticeRun(web, first.id)
  await api(web, 'PUT', path, settings)
  const fixed = await buildPracticeRun(world)
  const weekdays = new Intl.DateTimeFormat('en-US', {
    timeZone: fixed.timezones[division],
    weekday: 'short'
  })
  const times = new Intl.DateTimeFormat('en-GB', {
    timeZone: fixed.timezones[division],
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  for (const id of Object.keys(fixed.teamNames)) {
    const prior = first.practices.filter(p => p.teamId === id)
    const added = fixed.practices.filter(p => p.teamId === id)
    expect(prior).length(2)
    expect(added).length(4)
    const anchor = prior[0]
    expect(weekdays.format(new Date(anchor.startAt))).equals('Fri')
    for (const practice of [...prior, ...added]) {
      const start = new Date(practice.startAt)
      expect(weekdays.format(start)).equals('Fri')
      expect(times.format(start)).equals(times.format(new Date(anchor.startAt)))
      expect(practice.fieldId).equals(anchor.fieldId)
    }
  }
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('same-night-on.png'))
  await publishPracticeRun(web, fixed.id)
  await visit(stagePaths(ids).division(division))
  await openPractices(web)
  await tapUncovered(web.m, labelCss('Prefer same day each week'))
  await web.page.waitForFunction(
    async (route: string) => {
      const r = await fetch('/api/v1' + route)
      return r.ok && (await r.json()).blocks[0].sameSlot === false
    },
    { timeout: 15000 },
    path
  )
  // Refill only the last week. Five published Fridays should tip the
  // replacement toward a different weekday and the opposite time band.
  await clearPracticeCalendar(world, {
    divisionIds: [division],
    from: calendarDate('2027-04-05'),
    until: calendarDate('2027-04-11'),
    games: false,
    practices: true
  })
  const replacement = await buildPracticeRun(world)
  for (const id of Object.keys(fixed.teamNames)) {
    const prior = first.practices.find(p => p.teamId === id)!
    const added = replacement.practices.filter(p => p.teamId === id)
    expect(added).length(1)
    const start = new Date(added[0].startAt)
    expect(weekdays.format(start)).not.equals('Fri')
    expect(times.format(start) < '17:00').equals(
      times.format(new Date(prior.startAt)) >= '17:00'
    )
  }
  await clearPracticeCalendar(world, {
    divisionIds: [division],
    from: calendarDate('2027-03-01'),
    until: calendarDate('2027-04-11'),
    games: false,
    practices: true
  })
  const rotated = await buildPracticeRun(world)
  for (const id of Object.keys(rotated.teamNames)) {
    const starts = rotated.practices
      .filter(p => p.teamId === id)
      .map(p => new Date(p.startAt))
    expect(starts).length(6)
    expect(new Set(starts.map(d => weekdays.format(d))).size).greaterThan(1)
    expect(new Set(starts.map(d => times.format(d) < '17:00')).size).equals(2)
  }
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('same-night-off.png'))
}

async function headCoachAcrossLeagues(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx)
  const { on: calendarDate } = world
  const { web, ids, manifest, visit } = world
  const paths = stagePaths(ids)
  const setup = '/leagues/' + ids.league + '/schedule-setup'
  const gameField = must(ids.field, 'game field')
  const date = calendarDate('2027-03-02')
  const start = date + 'T22:00:00.000Z'
  const end = date + 'T23:30:00.000Z'
  const hawks = ids.team('Hawks')
  const owls = ids.team('Owls')
  const external = await sqlRows(
    ctx,
    'select team_id,start_at,end_at from team_events where id=$1',
    [manifest.ids.practiceOtherCoachEvent]
  )
  expect(external).length(1)
  expect(new Date(String(external[0].start_at)).toISOString()).equals(start)
  expect(new Date(String(external[0].end_at)).toISOString()).equals(end)
  // Three simultaneous slots for three participants. The only constraint on
  // putting the Hawks in the third slot is their head coach's other league.
  await api(web, 'PUT', '/divisions/' + ids.playoffs + '/practice-settings', {
    fieldIds: [
      manifest.ids.practiceNorth,
      manifest.ids.practiceSouth,
      gameField
    ],
    blocks: [
      {
        from: date,
        until: date,
        hours: [{ weekday: 2, start: '22:00', end: '23:30' }],
        weekdayPractices: 1,
        weekendPractices: 0,
        practiceMinutes: 90,
        sameSlot: true
      }
    ],
    blackouts: [],
    timedBlackouts: []
  })
  await selectDivisions(world, [ids.playoffs])
  async function switchCoachRule(enabled: boolean): Promise<void> {
    await visit(paths.scheduler)
    await tapUncovered(
      web.m,
      labelCss('Avoid manager/head coach double bookings')
    )
    await web.page.waitForFunction(
      async (route: string, wanted: boolean) => {
        const response = await fetch('/api/v1' + route)
        return (
          response.ok &&
          (await response.json()).avoidHeadCoachConflicts === wanted
        )
      },
      { timeout: 15000 },
      setup,
      enabled
    )
  }
  expect(
    (await api<{ avoidHeadCoachConflicts: boolean }>(web, 'GET', setup))
      .avoidHeadCoachConflicts
  ).equals(true)
  const on = await buildPracticeRun(world)
  expect(
    on.practices.some(
      p => p.teamId === hawks && p.startAt < end && start < p.endAt
    )
  ).equals(false)
  expect(on.practices).length(2)
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('coach-rule-on.png'))
  await switchCoachRule(false)
  const received = web.page.waitForResponse(
    r =>
      new URL(r.url()).pathname.endsWith('/practice-previews/preparations') &&
      r.request().method() === 'POST',
    { timeout: 90000 }
  )
  const off = await buildPracticeRun(world)
  const created = await received
  const overlap = off.practices.find(
    p => p.teamId === hawks && p.startAt === start && p.endAt === end
  )
  expect(overlap).not.to.equal(undefined)
  expect(off.practices).length(3)
  writeFileSync(
    ctx.artifact('head-coach-off.log'),
    [
      '$ POST ' + new URL(created.url()).pathname,
      'HTTP ' + created.status(),
      JSON.stringify(await created.json()),
      '$ GET /api/v1/practice-previews/' + off.id,
      JSON.stringify(off),
      'Other league practice ' + JSON.stringify(external[0])
    ].join('\n') + '\n'
  )
  await publishPracticeRun(web, off.id)
  await switchCoachRule(true)

  // Give the regular division only the Owls and Rockets, and the playoffs only
  // the Hawks and Kestrels. Each pair must play once. Both divisions can play
  // Tuesday, and neither playoff team can play then because it has practice.
  // The scheduler includes parent-managed teams even after they leave a
  // division. Exhibition flags determine which of them receive regular games.
  for (const name of [
    'Hawks',
    'Foxes',
    'Comets',
    'Bears',
    'Visitors',
    'Otters',
    'Herons',
    'Owls',
    'Rockets'
  ]) {
    await api(
      web,
      'PUT',
      '/divisions/' + ids.division + '/memberships/' + ids.team(name),
      {
        exhibition: name !== 'Owls' && name !== 'Rockets'
      }
    )
  }
  await api(
    web,
    'PUT',
    '/divisions/' + ids.playoffs + '/memberships/' + ids.team('Terns'),
    {
      exhibition: true
    }
  )
  const broad = [1, 2, 3, 4, 5, 6, 0].map(weekday => ({
    weekday,
    start: '08:00',
    end: '21:00'
  }))
  await api(web, 'PUT', '/venues/' + ids.venue + '/fields/' + gameField, {
    windows: [{ from: date, until: calendarDate('2027-03-03'), hours: broad }]
  })
  for (const divisionId of [ids.division, ids.playoffs]) {
    const path = '/divisions/' + divisionId + '/schedule-settings'
    const existing = await api<{ settings: ScheduleSettings }>(web, 'GET', path)
    const days = divisionId === ids.division ? [2] : [2, 3]
    const time =
      divisionId === ids.division
        ? { start: '09:00', end: '16:00' }
        : { start: '17:00', end: '18:00' }
    await api(web, 'PUT', path, {
      ...existing.settings,
      fieldIds: [gameField],
      fieldSize: '50/70',
      gameMinutes: 60,
      bufferMinutes: 0,
      regularGames: divisionId === ids.division ? 2 : 1,
      exhibitionGames: 0,
      startsOn: date,
      endsOn: calendarDate('2027-03-03'),
      blackouts: [],
      windows: [
        {
          from: date,
          until: calendarDate('2027-03-03'),
          hours: days.map(weekday => ({ weekday, ...time }))
        }
      ]
    })
  }
  await selectDivisions(world, [ids.division, ids.playoffs])
  await visit(paths.scheduler)
  await tapText(web, 'Build schedule')
  await tapText(web, 'Work around them')
  const id = await openedPreview(web)
  const gamePreview = await api<SchedulePreview>(
    web,
    'GET',
    '/schedule-previews/' + id
  )
  const games = gamePreview.options[0].games
  expect(games).length(2)
  expect(
    games.some(
      g =>
        [g.homeTeamId, g.awayTeamId].includes(hawks) &&
        g.startAt.startsWith(calendarDate('2027-03-03'))
    )
  ).equals(true)
  expect(
    games.some(
      g =>
        [g.homeTeamId, g.awayTeamId].includes(owls) &&
        g.startAt.startsWith(date)
    )
  ).equals(true)
  for (const g of games) {
    const players = [g.homeTeamId, g.awayTeamId]
    expect(
      off.practices.some(
        p =>
          players.includes(p.teamId) &&
          p.startAt.slice(0, 10) === g.startAt.slice(0, 10)
      )
    ).equals(false)
    expect(g.startAt >= end || g.endAt <= start).equals(true)
  }
  await pageHolds(web, 'Publish this option')
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('head-coach-across-leagues.png'))
}

async function gameOnPracticeWarning(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx)
  const { on: calendarDate } = world
  const { web, ids, manifest, visit } = world
  const name = 'Practice and game diamond'
  // Several league fixtures share a display name. Give this particular park a
  // unique registry search result for the game-settings field picker.
  const park = world.names.park + ' Practice'
  await api(web, 'PUT', '/venues/' + ids.venue, { name: park })
  const venue = await api<VenueDetail>(
    web,
    'POST',
    '/venues/' + ids.venue + '/fields',
    { name, sizes: ['50/70'] }
  )
  const field = must(venue.fields.find(f => f.name === name)?.id, 'new diamond')
  const windows = [
    {
      from: calendarDate('2027-04-01'),
      until: calendarDate('2027-04-30'),
      hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
    }
  ]
  await api(web, 'PUT', '/venues/' + ids.venue + '/fields/' + field, {
    windows
  })
  // This scenario needs one placement at a known time on a single listed field.
  for (const n of ['Hawks', 'Terns'])
    await api(
      web,
      'DELETE',
      '/divisions/' + ids.playoffs + '/memberships/' + ids.team(n)
    )
  await selectDivisions(world, [ids.playoffs])
  async function selectPracticeDate(date: string): Promise<void> {
    await api(web, 'PUT', '/divisions/' + ids.playoffs + '/practice-settings', {
      fieldIds: [field],
      blocks: [
        {
          from: date,
          until: date,
          hours: [{ weekday: 6, start: '14:00', end: '15:30' }],
          weekdayPractices: 0,
          weekendPractices: 1,
          practiceMinutes: 90,
          sameSlot: true
        }
      ],
      blackouts: [],
      timedBlackouts: []
    })
  }
  async function practiceOn(date: string): Promise<string> {
    await selectPracticeDate(date)
    const preview = await buildPracticeRun(world)
    expect(preview.practices).length(1)
    expect(preview.practices[0]).includes({
      teamId: ids.team('Kestrels'),
      startAt: date + 'T14:00:00.000Z',
      fieldId: field
    })
    await publishPracticeRun(web, preview.id)
    const result = await sqlRows(
      ctx,
      'select id from team_events where practice_preview_id=$1',
      [preview.id]
    )
    expect(result).length(1)
    return String(result[0].id)
  }
  const first = await practiceOn(calendarDate('2027-04-10'))
  const guest = await ctx.browser(DESKTOP)
  await guest.m.openLink({ link: ctx.stack.origin + '/' })
  const visitorAdmin = await ctx.signIn('outsideAdmin', guest.m)
  interface Sent {
    id: string
    status: string
    gameId: string | null
  }
  async function manualGame(date: string): Promise<string> {
    const home = ids.team('Owls')
    const request = await api<Sent>(web, 'POST', '/game-requests', {
      sender: { kind: 'team', id: home },
      initiatingTeamId: home,
      game: {
        homeTeamId: home,
        awayTeamId: ids.team('Visitors'),
        // A hand-made interleague friendly needs the visiting club's consent.
        divisionId: null,
        startAt: date + 'T14:00:00Z',
        endAt: date + 'T15:30:00Z',
        timezone: 'America/New_York',
        fieldId: field,
        fieldSize: '50/70',
        status: 'scheduled',
        venue: null,
        outsideTournament: null
      },
      idempotencyKey: 'manual-warning-' + manifest.nonce + '-' + date
    })
    expect(request.status).equals('pending')
    const accepted = await api<Sent>(
      guest,
      'POST',
      '/game-requests/' + request.id + '/accept',
      { idempotencyKey: 'accept-warning-' + manifest.nonce + '-' + date }
    )
    expect(accepted.status).equals('accepted')
    return must(accepted.gameId ?? undefined, 'accepted manual game')
  }
  async function checkWarning(game: string, event: string): Promise<void> {
    await visit('/games/' + game + '?tab=info')
    const label = 'A practice is booked on ' + name + ' from '
    await pageHolds(web, label)
    const info = await api<{
      fieldWarnings: Array<{ kind: string }>
      practiceWarnings: Array<{ eventId: string; message: string }>
    }>(web, 'GET', '/events/' + game + '/info')
    expect(info.fieldWarnings.some(w => w.kind === 'practiceConflict')).equals(
      false
    )
    expect(
      info.practiceWarnings.filter(
        w => w.eventId === event && w.message.startsWith(label)
      )
    ).length(1)
  }
  const booked = await manualGame(calendarDate('2027-04-10'))
  await checkWarning(booked, first)
  const notices = await sqlRows(
    ctx,
    "select recorded_recipients from notification_events where source_type='fieldWarning' and metadata->>'gameId'=$1 and metadata->>'kind'='practiceConflict'",
    [booked]
  )
  expect(notices).length(1)
  expect(notices[0].recorded_recipients).includes.members([
    manifest.accounts.practiceAdmin.userId,
    visitorAdmin.userId
  ])

  // Put the comparison screenshot's original fixture game on this diamond in
  // the real Game Settings form, the same way a coach changes a manual game.
  await visit('/games/' + ids.g1 + '/settings')
  await tapLabel(web, 'Field: ' + park + '/Field 1, 50/70')
  await pageHolds(web, 'Choose field')
  await fillLabel(web, 'Search venues', park)
  await tapUncovered(web.m, labelCss(park + ', ' + venue.address))
  await tapUncovered(web.m, labelCss(name + ', 50/70'))
  await pageHolds(web, name)
  await tapText(web, 'Save')
  await web.page.waitForFunction(
    (path: string) => location.pathname === path,
    { timeout: 30000 },
    '/games/' + ids.g1
  )
  await checkWarning(ids.g1, first)
  await web.m.scrollUntilVisible({
    element: { css: '[data-testid="event-field-warnings"]' },
    centerElement: true
  })
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('game-on-practice-warning-after.png'))

  // Both times remain reserved until the opponent accepts the proposed move.
  const date = calendarDate('2027-04-17')
  const original = await manualGame(date)
  async function proposeMove(start: string, end: string): Promise<string> {
    const material = await api<{ version: string; game: GameIntent }>(
      guest,
      'GET',
      '/games/' + original + '/scheduling'
    )
    const move = await api<Sent>(guest, 'POST', '/game-requests', {
      sender: { kind: 'team', id: ids.team('Visitors') },
      initiatingTeamId: ids.team('Visitors'),
      gameId: original,
      expected: material.version,
      game: {
        ...material.game,
        startAt: date + 'T' + start + ':00Z',
        endAt: date + 'T' + end + ':00Z'
      },
      idempotencyKey: 'move-for-warning-' + manifest.nonce + '-' + start
    })
    expect(move.status).equals('pending')
    return move.id
  }
  async function acceptMove(request: string): Promise<void> {
    const accepted = await api<Sent>(
      web,
      'POST',
      '/game-requests/' + request + '/accept',
      {
        idempotencyKey: 'accept-move-' + request
      }
    )
    expect(accepted.status).equals('accepted')
  }
  const later = await proposeMove('18:00', '19:30')
  await selectPracticeDate(date)
  const held = await buildPracticeRun(world)
  expect(held.practices).deep.equals([])
  expect(
    held.shortfalls.some(
      s => s.teamId === ids.team('Kestrels') && s.cause === 'noFieldTime'
    )
  ).equals(true)
  await api(web, 'DELETE', '/practice-previews/' + held.id)
  await acceptMove(later)
  const second = await practiceOn(date)
  // An agreed manual move back into the practice produces the field warning.
  await acceptMove(await proposeMove('14:00', '15:30'))
  await checkWarning(original, second)
  const removed = await clearPracticeCalendar(world, {
    divisionIds: [ids.playoffs],
    from: calendarDate('2027-04-17'),
    until: calendarDate('2027-04-17'),
    games: false,
    practices: true
  })
  expect(removed.practices.deleted).equals(1)
  await visit('/games/' + original + '?tab=info')
  const cleared = await api<{ practiceWarnings: unknown[] }>(
    web,
    'GET',
    '/events/' + original + '/info'
  )
  expect(cleared.practiceWarnings).deep.equals([])
  await web.m.assertNotVisible({ text: 'A practice is booked on .*' })
}

/**
 * With the same day preferred, a team whose usual time is taken one week
 * practices at that week's first free slot, nobody's usual time, and goes
 * back to its own the week after; the other teams keep theirs.
 */
async function sameDayFlexible(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx)
  const { on: calendarDate, web, ids, manifest } = world
  const division = ids.playoffs
  const field = must(manifest.ids.practiceNorth, 'practiceNorth')
  await selectDivisions(world, [division])
  type Hours = Array<{ weekday: number; start: string; end: string }>
  const hours = (weekdays: number[]): Hours =>
    weekdays.map(weekday => ({ weekday, start: '16:00', end: '19:00' }))
  const settings = (open: Hours): unknown => ({
    fieldIds: [field],
    blocks: [
      {
        from: calendarDate('2027-03-01'),
        until: calendarDate('2027-03-21'),
        hours: open,
        weekdayPractices: 1,
        weekendPractices: 0,
        practiceMinutes: 90,
        sameSlot: true
      }
    ],
    blackouts: [],
    timedBlackouts: []
  })
  const path = '/divisions/' + division + '/practice-settings'
  // Thursdays and Fridays first: four slots a week for three teams.
  await api(web, 'PUT', path, settings(hours([4, 5])))
  const first = await buildPracticeRun(world)
  const zone = first.timezones[division]
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short'
  })
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const at = (startAt: string): string =>
    weekday.format(new Date(startAt)) + ' ' + time.format(new Date(startAt))
  const weeks = ['2027-03-01', '2027-03-08', '2027-03-15'].map(calendarDate)
  const weekOf = (startAt: string): number =>
    weeks.filter(monday => gameCalendarDay(startAt, zone) >= monday).length
  /** Each team's day and time, week by week. */
  const placed = (
    practices: Array<{ teamId: string; startAt: string }>
  ): Map<string, string[]> => {
    const by = new Map<string, string[]>()
    for (const p of [...practices].sort((a, b) =>
      a.startAt.localeCompare(b.startAt)
    )) {
      expect(weekOf(p.startAt)).within(1, 3)
      by.set(p.teamId, [...(by.get(p.teamId) ?? []), at(p.startAt)])
    }
    return by
  }
  const log: string[] = ['$ first build: Thursdays and Fridays']
  const anchors = placed(first.practices)
  const teams = Object.keys(first.teamNames)
  expect(teams).length(3)
  for (const team of teams) {
    const times = must(anchors.get(team)?.[0], 'an anchor')
    expect(anchors.get(team)).deep.equals([times, times, times])
    log.push(`${first.teamNames[team]}: ${anchors.get(team)!.join(', ')}`)
  }
  expect(teams.map(team => anchors.get(team)![0]).sort()).deep.equals([
    'Fri 16:00',
    'Thu 16:00',
    'Thu 17:30'
  ])
  const moved = must(
    teams.find(team => anchors.get(team)![0] === 'Thu 16:00'),
    'the Thursday 4:00 PM team'
  )
  await publishPracticeRun(web, first.id)
  // Monday to Friday: the second week's first free slot is nobody's.
  await api(web, 'PUT', path, settings(hours([1, 2, 3, 4, 5])))
  // A game of two teams from outside the division, with no division of its own,
  // takes the moved team's usual time in the second week. Its teams are the
  // neighbour league's Visitors and a team of no league, so it is no one
  // league's and holds the field for every league: this league owns the
  // venue, so its builds pass over a booking of the neighbour league alone.
  const neighbour = makeId('team')
  const game = makeId('game')
  const thursday = calendarDate('2027-03-11')
  await sqlRows(ctx, 'insert into teams (id, name) values ($1, $2)', [
    neighbour,
    'Gulls ' + manifest.nonce
  ])
  // A game on a field must carry a size. This field lists no sizes, so it
  // takes any, and the world's own games play at 50/70.
  await sqlRows(
    ctx,
    `insert into games (id, home_team_id, away_team_id, field_id, field_size, start_at, end_at, timezone, status)
     values ($1, $2, $3, $4, '50/70', $5, $6, $7, 'scheduled')`,
    [
      game,
      ids.team('Visitors'),
      neighbour,
      field,
      new Date(wallInstant(thursday, '16:00', zone)).toISOString(),
      new Date(wallInstant(thursday, '17:30', zone)).toISOString(),
      zone
    ]
  )
  log.push(`$ game on ${thursday} 16:00 – 17:30, ${field}`)
  await clearPracticeCalendar(world, {
    divisionIds: [division],
    from: weeks[1],
    until: calendarDate('2027-03-21'),
    games: false,
    practices: true
  })
  const again = await buildPracticeRun(world)
  expect(again.shortfalls).deep.equals([])
  const refilled = placed(again.practices)
  log.push('$ second build: Monday to Friday, weeks 2 and 3')
  for (const team of teams) {
    const expected =
      team === moved
        ? ['Mon 16:00', 'Thu 16:00']
        : [anchors.get(team)![0], anchors.get(team)![0]]
    log.push(`${again.teamNames[team]}: ${refilled.get(team)!.join(', ')}`)
    expect(refilled.get(team), again.teamNames[team]).deep.equals(expected)
  }
  expect(
    again.practices
      .filter(p => p.teamId === moved)
      .map(p => [weekOf(p.startAt), p.fieldId])
  ).deep.equals([
    [2, field],
    [3, field]
  ])
  writeFileSync(ctx.artifact('same-day-flexible.log'), log.join('\n') + '\n')
}

export default defineHarness({
  id: 'schedule/practices/build',
  title:
    'Build and publish division practices around games, other practices and head coaches',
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
    'src/app/screens/PracticePreviewScreen.tsx',
    'src/server/autoScheduler/practices.ts',
    'src/server/venues/occupancy.ts',
    'src/server/venues/fieldWarnings.ts',
    'src/app/screens/EventInfoTab.tsx',
    'src/common/practiceScheduler/buildPractices.ts',
    'src/common/practiceScheduler/practiceCandidates.ts',
    'src/server/autoScheduler/practiceInput.ts'
  ],
  scenarios: {
    'publish-and-shortfalls': publishAndShortfalls,
    'same-night-and-rotation': sameNightAndRotation,
    'head-coach-across-leagues': headCoachAcrossLeagues,
    'game-on-practice-warning': gameOnPracticeWarning,
    'same-day-flexible': sameDayFlexible
  }
})
