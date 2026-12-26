import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { addDays } from '../../common/calendarDates'
import type { PracticeResult } from '../../common/practiceScheduler/types'
import { wallInstant } from '../../common/weeklyHours'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../migrate/testDatabase'
import { DIVISION_TIMEZONE } from '../../test/autoSchedulerFixture'
import { buildPractices } from '../../test/practiceSolver'
import { type Database, makeDatabase } from '../db/database'
import { type FixtureManifest, makeNonce } from '../dev/fixtures/accounts'
import { runAutoSchedulerDivision } from '../dev/fixtures/autoSchedulerDivision'
import { DIVISIONS, runPilotPractices } from '../dev/fixtures/pilotPractices'
import {
  practiceCalendar,
  practiceStartsOn
} from '../dev/fixtures/practiceCalendar'
import { TIMEZONE } from '../dev/fixtures/runLeagues'
import {
  completePracticePreview,
  preparePracticePreview,
  publishPracticePreview
} from './practices'
import { sendSchedules } from './send'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_shared_practices_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('practices shared by the teams of a division', function () {
  this.timeout(120_000)
  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let world: FixtureManifest
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    adminPool = new Pool({ connectionString: adminUrl })
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    // A copy of the migrated template: the gate runs many integration files
    // at once on one cluster.
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    await db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    world = await runAutoSchedulerDivision({
      db,
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('places three teams in one slot, sends each the other two, and puts a team back beside them after its practice is deleted', async () => {
    const { ids } = world
    const division = ids.practicePlayoffs
    const field = ids.practiceNorth
    const actor = {
      userId: world.accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const on = practiceCalendar(practiceStartsOn(new Date()))
    // Three Monday slots, 4:00 to 5:30 PM, on one field, each held by up to
    // three of the division's teams.
    await the()
      .updateTable('division_practice_settings')
      .set({
        field_ids: [field],
        blocks: JSON.stringify([
          {
            from: on('2027-03-01'),
            until: on('2027-03-21'),
            hours: [{ weekday: 1, start: '16:00', end: '17:30' }],
            weekdayPractices: 1,
            weekendPractices: 0,
            practiceMinutes: 90,
            sameSlot: true,
            shareTeams: 2
          }
        ]),
        blackouts: []
      })
      .where('division_id', '=', division)
      .execute()
    const teams = [
      ids.practiceTeamHawks,
      ids.practiceTeamKestrels,
      ids.practiceTeamTerns
    ]
    const names = new Map(
      (
        await the()
          .selectFrom('teams')
          .select(['id', 'name'])
          .where('id', 'in', teams)
          .execute()
      ).map(row => [row.id, row.name])
    )
    const others = (team: string): string =>
      teams
        .filter(other => other !== team)
        .map(other => names.get(other)!)
        .sort((a, b) => a.localeCompare(b))
        .join(', ')
    /** Builds the division as the device does, and publishes its preview. */
    const build = async (): Promise<{
      result: PracticeResult
      joined: Record<string, string[]>
    }> => {
      const preview = await preparePracticePreview(
        the(),
        actor,
        ids.practiceLeague,
        [division]
      )
      const result = buildPractices(preview.input)
      const completed = await completePracticePreview(
        the(),
        actor,
        preview.id,
        result
      )
      await publishPracticePreview(the(), actor, preview.id)
      const { joinedTeamIds } = completed
      if (joinedTeamIds === undefined)
        throw new Error('The preview answers no joined teams')
      const joined = Object.fromEntries(
        Object.entries(joinedTeamIds).map(([key, ids]) => [
          key,
          [...ids].sort()
        ])
      )
      return { result, joined }
    }
    const summaries = async (): Promise<Map<string, string>> => {
      await the()
        .deleteFrom('notification_events')
        .where('source_type', '=', 'schedulePublished')
        .execute()
      await sendSchedules(the(), actor, ids.practiceLeague, [division])
      const rows = await the()
        .selectFrom('notification_events')
        .select([
          sql<string>`metadata->>'teamId'`.as('team'),
          sql<string>`metadata->>'description'`.as('description')
        ])
        .where('source_type', '=', 'schedulePublished')
        .execute()
      return new Map(rows.map(row => [row.team, row.description]))
    }
    const slots = async (): Promise<Map<string, string[]>> => {
      const events = await the()
        .selectFrom('team_events')
        .select(['team_id', 'field_id', 'start_at'])
        .where('division_id', '=', division)
        .where('event_type', '=', 'practice')
        .where('status', '=', 'scheduled')
        .orderBy('start_at')
        .execute()
      const held = new Map<string, string[]>()
      for (const event of events) {
        expect(event.field_id).equals(field)
        const start = event.start_at.toISOString()
        held.set(start, [...(held.get(start) ?? []), event.team_id].sort())
      }
      return held
    }

    const first = await build()
    expect(first.result.shortfalls).deep.equals([])
    // Nothing was published to join.
    expect(first.joined).deep.equals({})
    const published = await slots()
    expect([...published.values()]).deep.equals([
      [...teams].sort(),
      [...teams].sort(),
      [...teams].sort()
    ])
    let sent = await summaries()
    for (const team of teams)
      expect(sent.get(team), names.get(team)).includes(
        `3 practices (shared with ${others(team)})`
      )

    // Delete one team's second-week practice: its slot keeps two published
    // practices and room for one.
    const [, week] = [...published.keys()]
    const kestrels = ids.practiceTeamKestrels
    await the()
      .deleteFrom('team_events')
      .where('team_id', '=', kestrels)
      .where('division_id', '=', division)
      .where('start_at', '=', new Date(week))
      .execute()
    const again = await build()
    expect(again.result.shortfalls).deep.equals([])
    const [placed] = again.result.practices
    expect(
      again.result.practices.map(p => [p.teamId, p.fieldId, p.startAt])
    ).deep.equals([[kestrels, field, week]])
    expect(again.joined).deep.equals({
      [placed.key]: teams.filter(team => team !== kestrels).sort()
    })
    expect([...(await slots()).entries()]).deep.equals([...published.entries()])
    sent = await summaries()
    expect(sent.get(kestrels)).includes(
      `3 practices (shared with ${others(kestrels)})`
    )
  })

  it('places a practice over another league’s game, an owner’s with nothing to say of it and another league’s naming it, and publishes both', async () => {
    const { ids } = world
    const db = the()
    const division = ids.practiceDivision
    const field = ids.practiceSouth
    const actor = {
      userId: world.accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const on = practiceCalendar(practiceStartsOn(new Date()))
    // Two teams of the neighbouring league's, playing nobody else.
    const neighbours = ['tem_practiceNeighbourA', 'tem_practiceNeighbourB']
    for (const id of neighbours) {
      await db
        .insertInto('teams')
        .values({ id, name: `Demo Neighbour ${id.slice(-1)}` })
        .execute()
      await db
        .insertInto('division_teams')
        .values({
          division_id: ids.practiceNeighbourDivision,
          team_id: id,
          active: true
        })
        .execute()
    }
    const neighbourName = (
      await db
        .selectFrom('leagues')
        .select('name')
        .where('id', '=', ids.neighbourLeague)
        .executeTakeFirstOrThrow()
    ).name
    /**
     * The week from `monday`, whose only practice hour on the South area,
     * Tuesday 4:00 to 5:30 PM, the neighbouring league's game holds; the
     * practices built for it, and its preview once completed and published.
     */
    const week = async (
      monday: string,
      gameId: string
    ): Promise<{
      start: number
      result: PracticeResult
      bookedOver: Record<string, unknown> | undefined
    }> => {
      const start = wallInstant(
        addDays(on(monday), 1),
        '16:00',
        DIVISION_TIMEZONE
      )
      await db
        .insertInto('games')
        .values({
          id: gameId,
          home_team_id: neighbours[0],
          away_team_id: neighbours[1],
          division_id: ids.practiceNeighbourDivision,
          start_at: new Date(start),
          end_at: new Date(start + 90 * 60000),
          timezone: DIVISION_TIMEZONE,
          status: 'scheduled',
          field_id: field,
          field_size: '50/70'
        })
        .execute()
      await db
        .updateTable('division_practice_settings')
        .set({
          field_ids: [field],
          blocks: JSON.stringify([
            {
              from: on(monday),
              until: addDays(on(monday), 6),
              hours: [{ weekday: 2, start: '16:00', end: '17:30' }],
              weekdayPractices: 1,
              weekendPractices: 0
            }
          ]),
          blackouts: []
        })
        .where('division_id', '=', division)
        .execute()
      const preview = await preparePracticePreview(
        db,
        actor,
        ids.practiceLeague,
        [division]
      )
      const result = buildPractices(preview.input)
      const completed = await completePracticePreview(
        db,
        actor,
        preview.id,
        result
      )
      await publishPracticePreview(db, actor, preview.id)
      return { start, result, bookedOver: completed.bookedOver }
    }
    const over = (built: {
      start: number
      result: PracticeResult
    }): PracticeResult['practices'] =>
      built.result.practices.filter(
        practice =>
          practice.fieldId === field &&
          Date.parse(practice.startAt) === built.start
      )
    // The league owns the venue: the neighbour's game leaves the hour free.
    const owner = await week('2027-03-15', 'gam_practiceNeighbourFirst')
    expect(over(owner)).length.greaterThan(0)
    expect(owner.bookedOver ?? {}).deep.equals({})
    // The neighbouring league owns it now: the hour is its game's, and no
    // other is left, so the practice is booked over it and says so.
    await db
      .updateTable('venue_claims')
      .set({ league_id: ids.neighbourLeague })
      .where('venue_id', '=', ids.practiceVenue)
      .where('league_id', '=', ids.practiceLeague)
      .execute()
    try {
      const visitor = await week('2027-03-22', 'gam_practiceNeighbourSecond')
      const placed = over(visitor)
      expect(placed).length.greaterThan(0)
      expect(visitor.bookedOver).deep.equals(
        Object.fromEntries(
          placed.map(practice => [
            practice.key,
            { league: neighbourName, kind: 'game' }
          ])
        )
      )
    } finally {
      await db
        .updateTable('venue_claims')
        .set({ league_id: ids.practiceLeague })
        .where('venue_id', '=', ids.practiceVenue)
        .where('league_id', '=', ids.neighbourLeague)
        .execute()
    }
  })

  it('places every wanted practice of a league of forty teams on four fields: the count a weekly solver must match', async () => {
    const pilot = await runPilotPractices({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const actor = {
      userId: pilot.accounts.admin.userId,
      isAdmin: false,
      scopes: []
    }
    const divisions = DIVISIONS.map(name => pilot.ids[name])
    const teamsOf = async (division: string): Promise<string[]> =>
      (
        await the()
          .selectFrom('division_teams')
          .select('team_id')
          .where('division_id', '=', pilot.ids[division])
          .orderBy('team_id')
          .execute()
      ).map(row => row.team_id)
    /** Builds the league, checks the count and each week's solves. */
    const build = async (label: string): Promise<PracticeResult> => {
      const { input } = await preparePracticePreview(
        the(),
        actor,
        pilot.ids.league,
        divisions
      )
      const solves: number[] = []
      const built = buildPractices(input, solves)
      // Five divisions of eight teams, two practices a week for twelve weeks.
      expect(built.practices).length(960)
      expect(built.shortfalls).deep.equals([])
      expect(solves).length(12)
      expect(Math.max(...solves)).at.most(10)
      const onLent1 = DIVISIONS.map(name => {
        const placed = built.practices.filter(
          p => p.divisionId === pilot.ids[name] && p.fieldId === pilot.ids.lent1
        )
        return `${name} ${placed.length}`
      })
      console.log(
        `practice-pilot-solve ${label}: ${built.practices.length} practices, ${built.shortfalls.length} shortfalls; solves by week ${solves.join(', ')}; on Lent1 ${onLent1.join(', ')}`
      )
      return built
    }
    const on = (built: PracticeResult, division: string): number =>
      built.practices.filter(
        p =>
          p.divisionId === pilot.ids[division] &&
          p.fieldId === pilot.ids.lent1
      ).length
    await build('plain')

    // Juniors have the highest number on Lent1, then AA.
    for (const [division, rank] of [
      ['Juniors', 5],
      ['AA', 4]
    ] as const)
      await the()
        .updateTable('division_practice_settings')
        .set({ field_ranks: JSON.stringify({ [pilot.ids.lent1]: rank }) })
        .where('division_id', '=', pilot.ids[division])
        .execute()
    const [juniors] = await teamsOf('Juniors')
    await the()
      .updateTable('division_practice_settings')
      .set({
        team_preferences: JSON.stringify({
          [juniors]: [2, 4].map(weekday => ({
            weekday,
            on: true,
            start: '17:00',
            end: '19:00'
          }))
        })
      })
      .where('division_id', '=', pilot.ids.Juniors)
      .execute()
    const ranked = await build('ranked')
    // Lent1's twenty hours, two teams in each, hold every Juniors and every AA
    // practice; no other division has a number there, so none is on it.
    expect(on(ranked, 'Juniors')).equals(16 * 12)
    expect(on(ranked, 'AA')).equals(16 * 12)
    // Tuesdays and Thursdays from 5 to 7 PM, free on Lent1 every week.
    const local = new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE,
      weekday: 'short',
      hour: 'numeric'
    })
    const theirs = ranked.practices.filter(p => p.teamId === juniors)
    expect(theirs).length(24)
    for (const { startAt } of theirs)
      expect(local.format(new Date(startAt))).matches(/^(Tue|Thu),? [56] PM$/)
  })
})
