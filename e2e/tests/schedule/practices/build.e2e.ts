import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { GameIntent } from '../../../../src/common/gameApprovals'
import { gameCalendarDay } from '../../../../src/common/gameTime'
import { makeId } from '../../../../src/common/ids'
import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type { VenueDetail } from '../../../../src/common/venues'
import { wallInstant } from '../../../../src/common/weeklyHours'
import { MOTION_FRAMES_GAP, pageFor } from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  filmed,
  motion,
  motionClean,
  type Session
} from '../../../rigs/motionSession'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  BUILDING,
  buildLog,
  CONTINUING,
  expectGoesOn,
  FINISHING,
  LIMIT_REACHED,
  WATCH_PAGE,
  watchLastLine
} from '../../../rigs/schedule/autoScheduler'
import {
  api,
  DIVISION_TIMEZONE,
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
  playNoGames,
  type PracticeRun,
  publishPracticeRun,
  readPracticeRun,
  selectDivisions
} from '../../../rigs/schedule/practiceRuns'
import {
  DESKTOP,
  tapUncovered,
  toPageEnd
} from '../../../rigs/schedule/schedulerSteps'

/** A line of the preview's practice shortfalls. */
const SHORT = '[data-testid="preview-shortfall"]'

/** Waits until the page has an element. */
async function cssShows(web: WebSession, css: string): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => document.querySelector(wanted) !== null,
    { timeout: 30_000 },
    css
  )
}

async function publishAndShortfalls(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, { observeNetwork: 'bodies' })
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
  await cssShows(web, SHORT)
  // The preview's first practice rows, each naming its place as Venue/Field.
  await web.m.takeScreenshot(ctx.artifact('practice-preview-rows-after.png'))
  await web.m.scrollUntilVisible({
    element: { css: SHORT },
    centerElement: true
  })
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('practice-preview.png'))
  // The preview's foot at the desktop size, before it is published: its last
  // week and the space below.
  await toPageEnd(web)
  await ctx.checkpoint('preview-page-end', {
    expect: [{ text: 'The preview could not load. Try again.', absent: true }]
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
      JSON.stringify({
        id: publication.body.preview.id,
        status: publication.body.preview.status
      }),
      '$ GET /api/v1/me/notifications',
      JSON.stringify(after),
      '$ GET /__e2e/push since the start',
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
    'select id,team_id,division_id,field_id,start_at,end_at,venue from team_events where schedule_preview_id=$1 order by start_at,id',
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
  const world = await openPracticeWorld(ctx, { observeNetwork: 'bodies' })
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
  await web.web.waitFor(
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
  const world = await openPracticeWorld(ctx, { observeNetwork: 'bodies' })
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
    await web.web.waitFor(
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
  const since = await web.network.mark()
  const off = await buildPracticeRun(world)
  const created = await web.network.waitForResponse(
    { url: '/schedule-previews/preparations', method: 'POST' },
    { since }
  )
  const overlap = off.practices.find(
    p => p.teamId === hawks && p.startAt === start && p.endAt === end
  )
  expect(overlap).not.to.equal(undefined)
  expect(off.practices).length(3)
  writeFileSync(
    ctx.artifact('head-coach-off.log'),
    [
      '$ POST ' + created.path,
      'HTTP ' + String(created.response.status),
      '$ GET /api/v1/schedule-previews/' + off.id,
      JSON.stringify(off),
      'Other league practice ' + JSON.stringify(external[0])
    ].join('\n') + '\n'
  )
  await publishPracticeRun(web, off.id)
  await switchCoachRule(true)

  // Give the regular division only the Owls and Rockets, and the playoffs only
  // the Hawks and Kestrels. Each pair must play once. Both divisions can play
  // Tuesday, and neither playoff team can play then because it has practice.
  // The scheduler gives games to every active or parent-managed team, so the
  // others leave both of a division's lists.
  for (const [division, kept] of [
    [ids.division, ['Owls', 'Rockets']],
    [ids.playoffs, ['Hawks', 'Kestrels']]
  ] as const)
    for (const list of ['division_teams', 'division_team_parents'])
      await sqlRows(
        ctx,
        `delete from ${list} where division_id = $1 and team_id <> all($2::text[]) returning team_id`,
        [division, kept.map(name => ids.team(name))]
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
  await tapText(web, 'Build Schedule')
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
  const world = await openPracticeWorld(ctx, { observeNetwork: 'bodies' })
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
      'select id from team_events where schedule_preview_id=$1',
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
  await web.web.waitFor(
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
  const world = await openPracticeWorld(ctx, { observeNetwork: 'bodies' })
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

/** The size of the proving screenshots. */
const PROOF_SIZE = { width: 1280, height: 900 }

/**
 * The limited builds' time limit: short enough that the league's twelve
 * weeks, some six seconds of solving, stop twice.
 */
const LIMIT_MS = 1500

/**
 * How often a build may stop before one stops in a later week. A stage that
 * stops again has twice the time at each continue, and a week has at most ten,
 * so every stage of a week may stop six times over, the last with 16 limits:
 * enough on a machine many times slower than any this runs on. A build that
 * began each stage over in the same time would stop at one week for ever, and
 * fail here.
 */
const MOST_STOPS = 60

/**
 * Keeps what each build's worker says of its practice weeks: the solves of
 * each and what each time limit had. With a limit, the practices of the page's
 * builds have it in place of the server's, which a stack without `testSettings` sizes to the
 * workload.
 */
const watchWeeks = (limitMs?: number): string => `
window.__solvedWeeks = []
window.__practiceLimits = []
const WorkerBefore = window.Worker
window.Worker = class extends WorkerBefore {
constructor(...args) {
super(...args)
this.addEventListener('message', ({ data }) => {
if (data == null) return
if (data.type === 'practice-solved') window.__solvedWeeks.push(data)
if (data.type === 'practice-limit') window.__practiceLimits.push(data.limit)
})
}
}
const limitMs = ${scriptLiteral(limitMs ?? null)}
const fetchBefore = window.fetch.bind(window)
if (limitMs != null) window.fetch = async (input, init) => {
const response = await fetchBefore(input, init)
const { pathname } = new URL(String(input && input.url ? input.url : input), location.href)
if (!/\\/schedule-previews\\/preparations$/.test(pathname) || !response.ok)
return response
const body = await response.json()
body.practiceLimitMs = limitMs
return new Response(JSON.stringify(body), {
status: response.status,
headers: response.headers
})
}
`

/**
 * Keeps each wording the build window's practice line has, without its clock,
 * and the window's heading at the time. The page writes it as the line
 * changes: a week can pass in less time than a browser elsewhere is asked what
 * it shows.
 */
const WATCH_WEEK_LINE = `
window.__weekLines = []
new MutationObserver(() => {
const box = document.querySelector('[data-testid="schedule-build-log"]')
if (box == null) return
// A line's old words fading out over its new ones are hidden from readers.
const said = Array.from(box.querySelectorAll('[dir="auto"]'))
.filter(row => row.closest('[aria-hidden="true"]') == null)
.map(row => row.innerText.replace(/^\\d+:\\d\\d\\s+/, ''))
.filter(line => line.includes('Placing practices'))
.join(' | ')
const last = window.__weekLines[window.__weekLines.length - 1]
if (said === '' || (last != null && last.said === said)) return
const heading = document.querySelector('[data-testid="schedule-build-modal"] [role="heading"]')
window.__weekLines.push({ said, heading: heading == null ? null : heading.innerText })
}).observe(document, { subtree: true, childList: true, characterData: true })
`

interface WeekLine {
  /** The line's words; of two such lines at once, both. */
  said: string
  heading: string | null
}

/** A week's wording of the practice line. */
const WEEK_LINE = /^Placing practices, week (\d+) of 12…$/

interface PilotWorld extends Session {
  ids: Record<string, string>
  /** The league's Auto-Scheduler, loaded. */
  open: () => Promise<void>
}

/** The league of forty teams on four fields, playing no games, at its Auto-Scheduler. */
async function openPilot(
  ctx: HarnessContext,
  { limitMs }: { limitMs?: number } = {}
): Promise<PilotWorld> {
  const { ids } = await ctx.fixture('pilot-practices')
  const web = await ctx.browser(PROOF_SIZE, {
    beforeLoad: WATCH_PAGE + watchWeeks(limitMs) + WATCH_WEEK_LINE
  })
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn('admin')
  await playNoGames(web, ids.league)
  const open = async (): Promise<void> => {
    await web.m.openLink({
      link: `${ctx.stack.origin}/groups/league/${encodeURIComponent(ids.league)}/scheduler`
    })
    await web.m.assertVisible({ text: 'Build Schedule', timeout: 30_000 })
  }
  await open()
  return { ctx, web, reports: [], ids, open }
}

/** Every wording the practice line has had since the page loaded. */
async function weekLines(web: WebSession): Promise<WeekLine[]> {
  return await web.web.evaluate(
    () => (window as unknown as { __weekLines: WeekLine[] }).__weekLines
  )
}

/** Waits until the practice line has named more than `count` weeks. */
async function weeksNamed(web: WebSession, count: number): Promise<void> {
  await web.web.waitFor(
    (least: number) =>
      (window as unknown as { __weekLines: WeekLine[] }).__weekLines.filter(
        ({ said }) => said.includes(', week ')
      ).length > least,
    { timeout: 120_000 },
    count
  )
}

/** Whether the browser gives the frames a motion check reads. */
function framesRead(web: WebSession): boolean {
  try {
    pageFor(web, MOTION_FRAMES_GAP)
    return true
  } catch (error) {
    if (error instanceof BlockedError) return false
    throw error
  }
}

const previewOpen = async (web: WebSession): Promise<PracticeRun> =>
  await readPracticeRun(web, await openedPreview(web, 240_000))

/** The solves of each week, as the page's worker told them. */
async function solvedWeeks(
  web: WebSession
): Promise<Array<{ week: number; solves: number }>> {
  return await web.web.evaluate(() =>
    (
      window as unknown as {
        __solvedWeeks: Array<{ week: number; solves: number }>
      }
    ).__solvedWeeks.map(({ week, solves }) => ({ week, solves }))
  )
}

async function weekProgress(ctx: HarnessContext): Promise<void> {
  const sessions: Session[] = []
  const world = await openPilot(ctx)
  const { web } = world
  sessions.push(world)
  await tapText(web, 'Build Schedule')
  await weeksNamed(web, 0)
  let counted: Awaited<ReturnType<typeof motion>>
  if (framesRead(web))
    counted = await motion(
      world,
      'the week counts up',
      async () => {
        await weeksNamed(web, 1)
      },
      [],
      // The log is never still, and the whole build takes some ten seconds.
      { settleMs: 500 }
    )
  else ctx.degrade(MOTION_FRAMES_GAP)
  // For a person to look at: what it shows depends on how fast the build is.
  await web.m.takeScreenshot(ctx.artifact('practice-week-progress.png'))
  // The line's clock ticks in place; its words are what must not snap.
  if (counted != null)
    counted.flags = counted.flags.filter(
      flag =>
        flag.kind !== 'swap' ||
        new Set(flag.elements.map(line => line.replace(/^\d+:\d\d\s+/, '')))
          .size > 1
    )
  const preview = await previewOpen(web)
  await ctx.checkpoint('built', {
    readBack: async () => {
      expect(preview.practices).length(960)
      expect(preview.shortfalls).deep.equals([])
      // One line, whose week counted up where it was while the window was up.
      const lines = await weekLines(web)
      writeFileSync(
        ctx.artifact('week-lines.json'),
        JSON.stringify(lines, null, 1)
      )
      for (const { said, heading } of lines) {
        expect(said).match(/^Placing practices(, week \d+ of 12)?…$/)
        expect(heading, said).equals(BUILDING)
      }
      const named = lines.flatMap(({ said }) =>
        (WEEK_LINE.exec(said)?.slice(1) ?? []).map(Number)
      )
      expect(named.length, 'the weeks the line named').at.least(2)
      expect(named, 'in order, none skipped').deep.equals(
        named.map((_, i) => named[0] + i)
      )
      const log = await buildLog(web)
      expect(
        log.flatMap(line => /week (\d+) of 12…/.exec(line)?.[1] ?? [])
      ).deep.equals(Array.from({ length: 12 }, (_, i) => String(i + 1)))
      expect(log.some(line => line.includes('Practices placed'))).equals(true)
      const weeks = await solvedWeeks(web)
      expect(weeks.map(({ week }) => week)).deep.equals(
        Array.from({ length: 12 }, (_, i) => i + 1)
      )
      expect(Math.max(...weeks.map(({ solves }) => solves))).at.most(10)
    }
  })
  for (const session of sessions) motionClean(session)
}

/** Every division's own number on every field: twenty, in six levels. */
async function rankFields({ web, ids }: PilotWorld): Promise<void> {
  const fields = [ids.f1, ids.f2, ids.lent1, ids.lent2]
  for (const [d, name] of ['Juniors', 'Majors', 'AAA', 'AA', 'A'].entries()) {
    const path = `/divisions/${encodeURIComponent(ids[name])}/practice-settings`
    const saved = await api<PracticeSettings>(web, 'GET', path)
    await api(web, 'PUT', path, {
      ...saved,
      fieldRanks: Object.fromEntries(
        fields.map((field, f) => [field, 21 - ((d + f) % 5) * 4 - f])
      )
    })
  }
}

interface Reached {
  placed: number
  week: number
}

/**
 * What the window says at a time limit: practices through a week of 12. Read
 * from the question's own sentence: the log keeps a line of each limit.
 */
async function limitShown(web: WebSession): Promise<Reached> {
  let reached: Reached | undefined
  await eventually(async () => {
    const said = await web.web.evaluate(() => {
      const modal = document.querySelector<HTMLElement>(
        '[data-testid="schedule-build-modal"]'
      )
      return modal == null ? '' : modal.innerText
    })
    const found = /Placed ([\d,]+) practices through week (\d+) of 12\./.exec(
      said
    )
    if (found === null || !said.startsWith(LIMIT_REACHED))
      throw new Error(`The window says: ${said}`)
    reached = {
      placed: Number(found[1].replace(',', '')),
      week: Number(found[2])
    }
  }, 120_000)
  return reached!
}

/**
 * Builds to the limit, goes on until a later week stops, and uses that: the
 * preview it opens.
 */
async function pauseAndUse(world: PilotWorld): Promise<{
  preview: PracticeRun
  reached: Reached[]
}> {
  const { web } = world
  // The window's own motion is checked with motion on, as the games' limit is.
  const watched = async (
    label: string,
    act: () => Promise<void>,
    settleMs: number
  ): Promise<void> => {
    // The log's clock ticks, and its lines count weeks and scroll.
    await motion(world, label, act, [/\d+:\d\d\s/], { settleMs })
  }
  await world.open()
  await tapText(web, 'Build Schedule')
  const reached: Reached[] = []
  await watched(
    'the practice question comes',
    async () => {
      reached.push(await limitShown(web))
    },
    // Never still while it builds, and the limit is soon there.
    300
  )
  while (reached.length < 2 || reached.at(-1)!.week === reached[0].week) {
    // A week may stop more than once; each time it goes on from its best.
    if (reached.length > MOST_STOPS)
      throw new Error('No later week was reached')
    const go = async (): Promise<void> => {
      await web.m.tapOn({ text: 'Continue processing' })
      await web.m.assertVisible({ text: BUILDING, timeout: 10_000 })
    }
    // The log's last line is read as the build goes on.
    const read = reached.length === 1 ? await watchLastLine(web) : undefined
    if (reached.length === 1)
      await watched('the practice question goes', go, 700)
    else await go()
    reached.push(await limitShown(web))
    if (read != null) expectGoesOn(await read(), CONTINUING)
  }
  await web.m.tapOn({ text: 'Use this schedule' })
  const preview = await previewOpen(web)
  await cssShows(web, SHORT)
  await web.m.scrollUntilVisible({
    element: { text: '.*stopped at the build’s time limit.*' },
    centerElement: true
  })
  await web.m.waitForAnimationToEnd()
  return { preview, reached }
}

async function limitPause(ctx: HarnessContext): Promise<void> {
  const sessions: Session[] = []
  const world = await openPilot(ctx, { limitMs: LIMIT_MS })
  const { web } = world
  sessions.push(world)
  await rankFields(world)
  await filmed(world, 'practice-limit-pause.mp4', async () => {
    await pauseAndUse(world)
  })
  const { preview, reached } = await pauseAndUse(world)
  await ctx.checkpoint('limit-used', {
    expect: [{ text: '.*stopped at the build’s time limit.*' }],
    readBack: async () => {
      const last = reached.at(-1)!
      expect(last.week).greaterThan(reached[0].week)
      expect(last.placed).greaterThan(reached[0].placed)
      const said = (await buildLog(web)).map(line =>
        line.replace(/^\d+:\d\d {2}/, '')
      )
      expect(said.filter(line => line === CONTINUING).length).at.least(
        reached.length - 1
      )
      expect(said).includes(FINISHING)
      // Each continue goes on from the best before it.
      for (const [i, { week, placed }] of reached.slice(1).entries()) {
        expect(week).at.least(reached[i].week)
        expect(placed).at.least(reached[i].placed)
      }
      expect(preview.practices).length(last.placed)
      const late = preview.shortfalls.filter(line => line.timeLimit === true)
      expect(late.every(line => line.cause === 'noFieldTime')).equals(true)
      // Each later week is short all it wanted, for want of time.
      const weeks = [...new Set(late.map(line => line.weekOf))]
      expect(weeks.length).at.least(12 - last.week)
      expect(late.filter(line => line.placed === 0).length).at.least(
        (12 - last.week) * 40
      )
      const solved = await solvedWeeks(web)
      const limits = await web.web.evaluate(
        () =>
          (
            window as unknown as {
              __practiceLimits: Array<{ week: number; solvedMs: number }>
            }
          ).__practiceLimits
      )
      expect(limits).length(reached.length)
      // At most ten a week, and one more for each time it stopped.
      for (const { week, solves } of solved)
        expect(solves).at.most(
          10 + limits.filter(limit => limit.week === week).length
        )
      writeFileSync(
        ctx.artifact('practice-limit.log'),
        [
          ...(await buildLog(web)),
          'Solves by week: ' +
            solved.map(({ week, solves }) => `${week}: ${solves}`).join(', '),
          'Limits: ' + JSON.stringify(limits),
          ''
        ].join('\n')
      )
      // It asks once its limit is up, not before.
      expect(limits[0].solvedMs).at.least(LIMIT_MS)
    }
  })
  for (const session of sessions) motionClean(session)
}

/**
 * A practice preview an older app made, through the routes it uses, opens from
 * its link and publishes, beside the schedule previews that replaced it.
 */
async function oldPreviewLink(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx)
  const { web, ids, on, visit } = world
  await selectDivisions(world, [ids.division])
  const prepared = await api<{ id: string }>(
    web,
    'POST',
    `/leagues/${ids.league}/practice-previews/preparations`,
    { divisionIds: [ids.division], supportsRunInput: true }
  )
  const { fieldIds } = await api<PracticeSettings>(
    web,
    'GET',
    `/divisions/${ids.division}/practice-settings`
  )
  // Wednesday of its first week, 4 to 5:30 PM on its field.
  const startAt = new Date(
    wallInstant(on('2027-03-03'), '16:00', DIVISION_TIMEZONE)
  )
  const practice = {
    key: 'practice-1',
    divisionId: ids.division,
    teamId: ids.team('Owls'),
    fieldId: fieldIds[0],
    startAt: startAt.toISOString(),
    endAt: new Date(startAt.getTime() + 90 * 60_000).toISOString()
  }
  await api(web, 'PUT', `/practice-previews/${prepared.id}/result`, {
    practices: [practice],
    shortfalls: []
  })
  await visit(
    `/groups/league/${ids.league}/scheduler/practice-previews/${prepared.id}`
  )
  await pageHolds(web, 'Publish practices', 30_000)
  await tapText(web, 'Publish practices')
  await ctx.checkpoint('published', {
    expect: [{ text: '1 practice published', timeout: 30_000 }],
    readBack: async () => {
      const rows = await sqlRows(
        ctx,
        'select team_id, field_id, start_at from team_events where practice_preview_id = $1',
        [prepared.id]
      )
      expect(rows).length(1)
      expect(rows[0]).includes({
        team_id: practice.teamId,
        field_id: practice.fieldId
      })
      expect(Date.parse(String(rows[0].start_at))).equals(startAt.getTime())
    }
  })
}

export default defineHarness({
  id: 'schedule/practices/build',
  title:
    'Build and publish division practices around games, other practices and head coaches',
  kind: 'e2e',
  stack: 'isolated',
  fixtures: ['auto-scheduler-division', 'pilot-practices'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['push-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/PracticePreviewScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/server/autoScheduler/previews.ts',
    'src/server/autoScheduler/practices.ts',
    'src/server/venues/occupancy.ts',
    'src/server/venues/fieldWarnings.ts',
    'src/app/screens/EventInfoTab.tsx',
    'src/app/platform/schedulerWorker.ts',
    'src/common/practiceScheduler/buildPractices.ts',
    'src/common/practiceScheduler/device.web.ts',
    'native/scheduler/PracticeModel.cpp',
    'src/common/practiceScheduler/practiceCandidates.ts',
    'src/server/autoScheduler/practiceInput.ts'
  ],
  scenarios: {
    'publish-and-shortfalls': publishAndShortfalls,
    'same-night-and-rotation': sameNightAndRotation,
    'head-coach-across-leagues': headCoachAcrossLeagues,
    'game-on-practice-warning': gameOnPracticeWarning,
    'same-day-flexible': sameDayFlexible,
    'week-progress': weekProgress,
    'limit-pause': limitPause,
    'old-preview-link': oldPreviewLink
  }
})
