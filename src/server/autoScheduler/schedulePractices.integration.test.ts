import assert from 'node:assert/strict'

import { expect } from 'chai'
import type { Kysely, Selectable, Transaction, Updateable } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { PlannedGame } from '../../common/autoScheduler/types'
import { addDays } from '../../common/calendarDates'
import { makeId } from '../../common/ids'
import { practiceConflicts } from '../../common/practiceScheduler/buildPractices'
import { withPlanned } from '../../common/practiceScheduler/planned'
import type {
  PlannedPractice,
  PracticeInput
} from '../../common/practiceScheduler/types'
import type {
  AddedGame,
  PreparedPreview,
  PreviewRequest,
  PreviewResult,
  PreviewRun,
  Publication,
  SchedulePreview
} from '../../common/schedulePreviews'
import { buildSchedule, engineResult } from '../../common/scheduler/engine'
import { TEAM_TINTS } from '../../common/teamTints'
import { wallInstant } from '../../common/weeklyHours'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../migrate/testDatabase'
import { buildPractices } from '../../test/practiceSolver'
import { lockKeys } from '../db/advisoryLocks'
import { type Database, makeDatabase } from '../db/database'
import {
  insertDivision,
  insertGame,
  insertGameSettings,
  insertTeam,
  LEAGUES,
  runRunLeagues,
  SATURDAY_WINDOW,
  TIMEZONE,
  windowStartsOn
} from '../dev/fixtures/runLeagues'
import { scheduleSetup } from '../scheduler/setup'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import type { LeaguePractices } from './practiceView'
import {
  completePreview,
  editPreview,
  latestPreview,
  preparePreview,
  previewFor,
  previewView
} from './previews'
import { publishPreview } from './publish'
import type { Snapshot } from './snapshot'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_schedule_practices_${process.pid}_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

/** Two of the world, so a run can hold eight leagues. */
const NONCES = ['a1b2c3d4', 'e5f6a7b8']
const now = new Date('2027-03-03T18:00:00Z')
const clock = { now: () => now }
/** The Monday the divisions' eight weeks of games start on. */
const monday = windowStartsOn(now)
const weekday = (day: number, start: string, end: string): object => ({
  weekday: day,
  start,
  end
})

describe('practices prepared, checked and stored with a schedule', function () {
  this.timeout(240_000)
  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let ids: Record<string, string>
  let more: Record<string, string>
  let actor: { userId: string; isAdmin: boolean; scopes: [] }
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
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    const [first, second] = [
      await runRunLeagues(
        { db, mailbox: 'testmailbox@example.test', nonce: NONCES[0] },
        now
      ),
      await runRunLeagues(
        { db, mailbox: 'testmailbox@example.test', nonce: NONCES[1] },
        now
      )
    ]
    ids = first.ids
    more = second.ids
    actor = {
      userId: first.accounts.admin.userId,
      isAdmin: true,
      scopes: []
    }
    // Games are proposed once the organization's setup is finished.
    await db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doNothing())
      .execute()
    // A site administrator: a run of all eight leagues has more than one's.
    await db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', actor.userId)
      .execute()
  })
  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })
  /** Takes every game not yet played off, but for one, with its approvals. */
  async function clearGames(but = ''): Promise<void> {
    await the().deleteFrom('schedule_preview_games').execute()
    await the().deleteFrom('group_requests').execute()
    await the()
      .deleteFrom('games')
      .where('status', '!=', 'final')
      .where('id', '!=', but)
      .execute()
  }
  /** Each test starts with no practices, previews or upcoming games. */
  beforeEach(async () => {
    await the().deleteFrom('team_events').execute()
    await clearGames()
    await the().deleteFrom('schedule_previews').execute()
    await the().deleteFrom('practice_previews').execute()
    await the().deleteFrom('division_practice_settings').execute()
    await the()
      .deleteFrom('scope_roles')
      .where('is_head_coach', '=', true)
      .execute()
    await the()
      .updateTable('division_schedule_settings')
      .set({ regular_games: 2 })
      .execute()
    await the()
      .updateTable('division_schedule_settings')
      .set({ field_ids: [ids.westsideField1, ids.westsideField2] })
      .where('division_id', '=', ids.westsideCurrentMajors)
      .execute()
  })

  /** A division's practices: by default Mondays at five, a week each. */
  async function practicesOn(
    division: string,
    fieldIds: string[],
    block: object = {}
  ): Promise<void> {
    await the()
      .insertInto('division_practice_settings')
      .values({
        division_id: division,
        field_ids: fieldIds,
        blocks: JSON.stringify([
          {
            from: monday,
            until: addDays(monday, 13),
            hours: [weekday(1, '17:00', '20:00')],
            weekdayPractices: 1,
            weekendPractices: 0,
            practiceMinutes: 90,
            sameSlot: true,
            shareTeams: 4,
            ...block
          }
        ]),
        blackouts: []
      })
      .execute()
  }
  const playsNone = async (...divisions: string[]): Promise<void> => {
    await the()
      .updateTable('division_schedule_settings')
      .set({ regular_games: 0 })
      .where('division_id', 'in', divisions)
      .execute()
  }
  const runOf = (
    leagues: Array<[key: string, ...divisions: string[]]>,
    groups: PreviewRun['groups'] = []
  ): PreviewRun => ({
    leagues: leagues.map(([key, ...divisions]) => ({
      leagueId: ids[`${key}League`],
      seasonId: ids[`${key}CurrentSeason`],
      divisionIds: divisions.map(name => ids[`${key}Current${name}`])
    })),
    groups,
    countInBoth: true
  })
  const prepare = async (
    request: Partial<PreviewRequest>,
    on = the()
  ): Promise<PreparedPreview> =>
    await preparePreview(
      on,
      actor,
      request.run?.leagues[0].leagueId ?? ids.westsideLeague,
      { mode: 'full', practices: true, ...request },
      clock
    )
  /**
   * Places a prepared build as a device does: the games, then practices, those
   * it keeps first, where they still fit.
   */
  async function place({
    input,
    solverLimitMs,
    practices = [],
    keep = { games: [], practices: [] }
  }: PreparedPreview): Promise<PreviewResult> {
    const result: PreviewResult =
      input.divisions.length === 0
        ? {
            options: [
              { games: [], fairness: [], reasons: [], unmet: [], score: [] }
            ],
            blocking: null
          }
        : engineResult(await buildSchedule({ input, limitMs: solverLimitMs }))
    const buffers = Object.fromEntries(
      input.divisions.map(({ id, settings }) => [id, settings.bufferMinutes])
    )
    const zones = Object.fromEntries(
      practices.flatMap(league =>
        league.input.divisions.map(({ id, timezone }) => [id, timezone])
      )
    )
    return {
      ...result,
      practices: result.options.map(option => {
        const games = [...keep.games, ...option.games]
        const placed: PlannedPractice[] = []
        const shortfalls = practices.flatMap(league => {
          const over = (practices: PlannedPractice[]): PracticeInput =>
            withPlanned(league.input, { games, practices, buffers, zones })
          const own = new Set(league.input.divisions.map(({ id }) => id))
          const kept = keep.practices.filter(each => own.has(each.divisionId))
          const dropped = new Set(practiceConflicts(over(placed), kept))
          placed.push(...kept.filter(({ key }) => !dropped.has(key)))
          const built = buildPractices(over(placed))
          placed.push(...built.practices)
          return built.shortfalls
        })
        return { practices: placed, shortfalls }
      })
    }
  }
  const complete = async (
    prepared: PreparedPreview,
    result: PreviewResult,
    on = the()
  ): Promise<SchedulePreview> =>
    await completePreview(on, actor, prepared.id, result, clock)
  const build = async (
    request: Partial<PreviewRequest>
  ): Promise<{ prepared: PreparedPreview; view: SchedulePreview }> => {
    const prepared = await prepare(request)
    return { prepared, view: await complete(prepared, await place(prepared)) }
  }
  const snapshotOf = async (id: string): Promise<Snapshot> =>
    (await previewFor(the(), actor, id)).input as Snapshot
  const inputOf = async (id: string): Promise<LeaguePractices[] | null> =>
    (
      await the()
        .selectFrom('schedule_previews')
        .select('practice_input')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).practice_input as LeaguePractices[] | null

  type Marker = 'practice' | 'schedule' | 'none'
  /** The preview a published practice names as the one that made it. */
  async function markerOf(marker: Marker): Promise<object> {
    if (marker === 'none') return {}
    const id = `made_by_${marker}`
    if (marker === 'practice') {
      await the()
        .insertInto('practice_previews')
        .values({
          id,
          league_id: ids.westsideLeague,
          created_by: actor.userId,
          division_ids: [],
          input: '{}'
        })
        .onConflict(oc => oc.column('id').doNothing())
        .execute()
      return { practice_preview_id: id }
    }
    await the()
      .insertInto('schedule_previews')
      .values({
        id,
        league_id: ids.westsideLeague,
        created_by: actor.userId,
        created_at: now,
        mode: 'full',
        input: '{}',
        options: '[]',
        edits: '{}',
        status: 'discarded'
      })
      .onConflict(oc => oc.column('id').doNothing())
      .execute()
    return { schedule_preview_id: id }
  }
  /** A practice on the calendar, by default one the scheduler made. */
  async function published(
    team: string,
    division: string,
    field: string,
    day: string,
    start: string,
    changes: object = {},
    marker: Marker = 'practice'
  ): Promise<string> {
    const id = makeId('teamEvent')
    const at = wallInstant(day, start, TIMEZONE)
    await the()
      .insertInto('team_events')
      .values({
        id,
        team_id: team,
        title: 'Practice',
        division_id: division,
        field_id: field,
        event_type: 'practice',
        start_at: new Date(at),
        end_at: new Date(at + 90 * 60_000),
        timezone: TIMEZONE,
        ...(await markerOf(marker)),
        ...changes
      })
      .execute()
    return id
  }
  async function headCoach(...teams: string[]): Promise<void> {
    await the()
      .insertInto('scope_roles')
      .values(
        teams.map(team => ({
          id: makeId('scopeRole'),
          user_id: actor.userId,
          scope_type: 'team' as const,
          scope_id: team,
          role: 'coach' as const,
          is_head_coach: true,
          granted_by: actor.userId,
          granted_at: now
        }))
      )
      .execute()
  }
  /** The statements `work` asks of the database. */
  async function counted(
    work: (on: Kysely<Database>) => Promise<unknown>
  ): Promise<number> {
    let statements = 0
    await work(
      the().withPlugin({
        transformQuery({ node }) {
          statements++
          return node
        },
        async transformResult({ result }) {
          return result
        }
      })
    )
    return statements
  }
  const publish = async (
    id: string,
    {
      on = the(),
      at = clock,
      option = 0,
      supportsPractices = true
    }: {
      on?: Kysely<Database>
      at?: typeof clock
      option?: number
      supportsPractices?: boolean
    } = {}
  ): Promise<Publication> =>
    await publishPreview(on, actor, id, option, at, { supportsPractices })
  /** Every practice on the calendar. */
  const onCalendar = async (): Promise<
    Array<Selectable<Database['team_events']>>
  > =>
    await the()
      .selectFrom('team_events')
      .selectAll()
      .where('event_type', '=', 'practice')
      .orderBy('start_at')
      .orderBy('id')
      .execute()
  const scheduledGames = async (): Promise<
    Array<Selectable<Database['games']>>
  > =>
    await the()
      .selectFrom('games')
      .selectAll()
      .where('status', '=', 'scheduled')
      .execute()
  const slotOf = (practice: PlannedPractice): string =>
    [practice.teamId, practice.fieldId, Date.parse(practice.startAt)].join(' ')

  const local = (instant: string): string =>
    new Date(instant).toLocaleString('sv-SE', { timeZone: TIMEZONE })
  const span = (event: {
    startAt: string
    endAt: string
  }): [number, number] => [Date.parse(event.startAt), Date.parse(event.endAt)]
  const meet = (
    a: { startAt: string; endAt: string },
    b: { startAt: string; endAt: string }
  ): boolean => span(a)[0] < span(b)[1] && span(b)[0] < span(a)[1]

  it('builds the leagues and divisions that have practices, with games, without or alone, and stores each option’s', async () => {
    // Westside practices on a field no game may use, and Northside only
    // practices; Eastside has games alone.
    const area = ids.westsideField2
    await the()
      .updateTable('division_schedule_settings')
      .set({ field_ids: [ids.westsideField1] })
      .where('division_id', '=', ids.westsideCurrentMajors)
      .execute()
    await practicesOn(ids.westsideCurrentMajors, [area])
    await practicesOn(ids.northsideCurrentMinors, [ids.northsideField1])
    await playsNone(ids.northsideCurrentMinors)
    const run = runOf([
      ['westside', 'Majors'],
      ['eastside', 'Majors'],
      ['northside', 'Minors']
    ])
    const setup = await scheduleSetup(the(), ids.westsideLeague, {}, clock)
    expect(
      setup.divisions
        .filter(({ id }) => run.leagues[0].divisionIds.includes(id))
        .map(({ practices }) => practices?.scheduled)
    ).deep.equals([true])

    const prepared = await prepare({ run, existing: 'workAround' })
    expect(prepared.input.divisions.map(({ id }) => id).sort()).deep.equals(
      [ids.westsideCurrentMajors, ids.eastsideCurrentMajors].sort()
    )
    expect(
      prepared.practices?.map(({ leagueId, name }) => [leagueId, name])
    ).deep.equals([
      [ids.westsideLeague, `Westside ${NONCES[0]}`],
      [ids.northsideLeague, `Northside ${NONCES[0]}`]
    ])
    // 5 and 6 teams for two weeks, in as many as three options.
    expect(prepared.practiceLimitMs).equals(
      Math.max(60_000, 30_000 + 250 * 22 * 3)
    )
    const result = await place(prepared)
    expect(await inputOf(prepared.id)).length(2)
    const view = await complete(prepared, result)
    // What the practices were built from has served.
    expect(await inputOf(prepared.id)).equals(null)
    expect(view.options.length).greaterThan(0)
    const divisions = new Map(view.divisions.map(each => [each.id, each]))
    for (const [index, option] of view.options.entries()) {
      expect(option.shortfalls).deep.equals([])
      expect(option.practices).length(22)
      expect(option.practices?.length).equals(
        (result.practices![index] as { practices: unknown[] }).practices.length
      )
      expect(option.games.length).greaterThan(0)
      const played = new Set(option.games.map(({ divisionId }) => divisionId))
      expect(played.has(ids.northsideCurrentMinors)).equals(false)
      for (const practice of option.practices!)
        for (const game of option.games)
          expect(
            meet(practice, game) &&
              (practice.fieldId === game.fieldId ||
                [game.homeTeamId, game.awayTeamId].includes(practice.teamId))
          ).equals(false)
    }
    // The division of practices alone is there, with its teams and first day.
    expect(divisions.get(ids.northsideCurrentMinors)).include({
      name: 'Minors',
      playsGames: false,
      startsOn: monday,
      leagueId: ids.northsideLeague
    })
    expect(divisions.get(ids.northsideCurrentMinors)?.participants).length(6)
    for (const team of divisions.get(ids.northsideCurrentMinors)!.participants)
      expect(view.teams.some(({ id }) => id === team)).equals(true)
    // The field used for practices alone has its names and zone.
    expect(view.fields.some(({ id }) => id === area)).equals(false)
    expect(view.practiceFields?.find(({ id }) => id === area)).deep.include({
      timezone: TIMEZONE,
      name: 'Field 2'
    })

    // Reading it again, sending the result again and finding it latest.
    const reread = await previewView(
      the(),
      await previewFor(the(), actor, prepared.id),
      clock
    )
    expect(reread).deep.equals(view)
    expect(await complete(prepared, result)).deep.equals(view)
    expect(
      (await latestPreview(the(), actor, ids.westsideLeague))?.divisionIds
    ).include(ids.northsideCurrentMinors)
  })

  it('stores and answers what it did for a build that does not ask for practices, or has none', async () => {
    await practicesOn(ids.westsideCurrentMajors, [ids.westsideField1])
    const run = runOf([['westside', 'Majors']])
    const old = await prepare({
      run,
      existing: 'replace',
      practices: undefined
    })
    expect(old).have.all.keys('id', 'input', 'solverLimitMs')
    const snap = await snapshotOf(old.id)
    expect(snap).not.any.keys('practices', 'replacePracticeIds')
    expect(await inputOf(old.id)).equals(null)
    const { practices: _none, ...result } = await place(old)
    const view = await complete(old, result)
    expect(view).not.any.keys(
      'replacingPractices',
      'practiceFields',
      'joinedTeams',
      'sharedCoaches'
    )
    expect(view.options[0]).not.any.keys('practices', 'practicesFailed')

    const games = await build({
      run: runOf([['eastside', 'Majors']]),
      existing: 'workAround'
    })
    expect(games.prepared.practices).deep.equals([])
    expect(games.view.options[0].practices).deep.equals([])
  })

  it('builds practices alone, a group’s leftover interleague games ignored, and names a division with neither', async () => {
    const west = ids.westsideCurrentMajors
    const east = ids.eastsideCurrentMajors
    await practicesOn(west, [ids.westsideField1])
    await playsNone(west, east)
    const run = runOf(
      [
        ['westside', 'Majors'],
        ['eastside', 'Majors']
      ],
      [
        {
          id: 'grp_majors',
          name: 'Majors',
          tint: TEAM_TINTS[0],
          divisionIds: [west, east],
          interleagueGames: { [west]: 2, [east]: 2 },
          exhibition: false
        }
      ]
    )
    await assert.rejects(prepare({ run, existing: 'workAround' }), {
      status: 400,
      message: 'Majors has no games or practices to schedule.'
    })
    await practicesOn(east, [ids.eastsideField1])
    const { prepared, view } = await build({ run, existing: 'workAround' })
    expect(prepared.input.divisions).deep.equals([])
    expect(prepared.input).not.have.property('groups')
    // One option when no game is to be placed: twenty practices.
    expect(prepared.practiceLimitMs).equals(60_000)
    expect(view.options).length(1)
    expect(view.options[0].practices).length(20)
    expect(view.groups?.map(({ divisionIds }) => divisionIds)).deep.equals([
      [west, east]
    ])
  })

  it('builds nothing for a division of no games whose practice windows have all ended, and says so on the setup', async () => {
    const west = ids.westsideCurrentMajors
    await playsNone(west)
    const run = runOf([['westside', 'Majors']])
    const scheduled = async (): Promise<boolean | undefined> => {
      const setup = await scheduleSetup(the(), ids.westsideLeague, {}, clock)
      return setup.divisions.find(({ id }) => id === west)?.practices?.scheduled
    }
    await practicesOn(west, [ids.westsideField1], {
      from: '2027-02-15',
      until: '2027-03-02'
    })
    await assert.rejects(prepare({ run, existing: 'workAround' }), {
      status: 400,
      message: 'Majors has no games or practices to schedule.'
    })
    expect(await scheduled()).equals(false)
    await the().deleteFrom('division_practice_settings').execute()
    // Its last day is today.
    await practicesOn(west, [ids.westsideField1], {
      from: '2027-02-15',
      until: '2027-03-03'
    })
    expect((await prepare({ run, existing: 'workAround' })).practices).length(1)
    expect(await scheduled()).equals(true)
  })

  it('replaces the coming practices the scheduler made, edited ones too, and no other', async () => {
    const division = ids.westsideCurrentMajors
    const field = ids.westsideField1
    const team = ids.westsideTeamHawks
    await practicesOn(division, [field])
    await playsNone(division)
    const old = async (
      day: number,
      changes: object = {},
      marker?: Marker
    ): Promise<string> =>
      await published(
        team,
        division,
        field,
        addDays(monday, day),
        '17:00',
        changes,
        marker
      )
    const replaced = [
      await old(0),
      await old(1, {}, 'schedule'),
      await old(2, { title: 'Batting practice', notes: 'Bring bats' })
    ]
    await old(3, {}, 'none')
    await old(4, { status: 'cancelled' })
    await old(5, { event_type: 'other' })
    await old(-20)
    // One of a division outside the run.
    await published(
      ids.westsideTeamRockets,
      ids.westsideCurrentMinors,
      field,
      monday,
      '18:30'
    )
    const run = runOf([['westside', 'Majors']])
    await assert.rejects(prepare({ run }), {
      status: 409,
      details: { existingGames: 0, existingPractices: 3 }
    })
    const replace = await build({ run, existing: 'replace' })
    expect(
      [...(await snapshotOf(replace.prepared.id)).replacePracticeIds!].sort()
    ).deep.equals([...replaced].sort())
    expect(replace.view.replacingPractices).equals(3)
    const around = await prepare({ run, existing: 'workAround' })
    expect((await snapshotOf(around.id)).replacePracticeIds).deep.equals([])
  })

  it('holds the old practices and games of every league of the run for the games it works around them with', async () => {
    // Eastside now has practices alone, on its own field; what it has on
    // Westside's is from before, all day on the first Saturday.
    const field = ids.westsideField1
    const east = ids.eastsideCurrentMajors
    await the()
      .updateTable('division_schedule_settings')
      .set({ field_ids: [field] })
      .where('division_id', '=', ids.westsideCurrentMajors)
      .execute()
    await practicesOn(east, [ids.eastsideField1])
    await playsNone(east)
    const saturday = addDays(monday, 5)
    const practice = await published(
      ids.eastsideTeamHawks,
      east,
      field,
      saturday,
      '08:00',
      { end_at: new Date(wallInstant(saturday, '13:00', TIMEZONE)) }
    )
    const game = await insertGame(
      the(),
      {
        division: east,
        home: ids.eastsideTeamOwls,
        away: ids.eastsideTeamFoxes,
        date: saturday,
        start: '13:00',
        end: '20:00',
        field: { id: field, venue: 'Westside Park', size: '46/60' }
      },
      now
    )
    const { prepared, view } = await build({
      run: runOf([
        ['westside', 'Majors'],
        ['eastside', 'Majors']
      ]),
      existing: 'workAround'
    })
    const { engine } = await snapshotOf(prepared.id)
    for (const key of [`practice-field:${practice}`, game]) {
      const booking = engine.bookings.find(each => each.key === key)
      expect(booking, key).include({ fieldId: field })
      expect(booking, key).not.have.property('soft')
    }
    const [{ games }] = view.options
    expect(games.length).greaterThan(0)
    expect(
      games.filter(({ startAt }) => local(startAt).startsWith(saturday))
    ).deep.equals([])
    const answer = await publish(prepared.id)
    expect(answer.removed).equals(0)
    expect(answer.practices?.removed).equals(0)
    expect((await onCalendar()).map(({ id }) => id)).include(practice)
    expect((await scheduledGames()).map(({ id }) => id)).include(game)
  })

  it('frees a replaced game’s and practice’s field, time and day, and holds them to work around, built and recalculated', async () => {
    const division = ids.westsideCurrentMajors
    const field = ids.westsideField1
    // One slot for the whole division, held by a game of two of its teams.
    await practicesOn(division, [field], {
      until: addDays(monday, 6),
      hours: [weekday(1, '17:00', '18:30')]
    })
    await insertGame(
      the(),
      {
        division,
        home: ids.westsideTeamHawks,
        away: ids.westsideTeamOwls,
        date: monday,
        start: '17:00',
        end: '18:30',
        field: { id: field, venue: 'Westside Park', size: '46/60' }
      },
      now
    )
    // And an old practice of the scheduler's on the first game Saturday.
    const saturday = addDays(monday, 5)
    const old = await published(
      ids.westsideTeamFoxes,
      division,
      field,
      saturday,
      '09:00'
    )
    const run = runOf([['westside', 'Majors']])
    const holds = async (id: string): Promise<boolean> =>
      JSON.stringify((await snapshotOf(id)).engine.bookings).includes(old)

    const around = await build({ run, existing: 'workAround' })
    expect(around.view.options[0].practices).deep.equals([])
    expect(around.view.options[0].shortfalls).length(5)
    expect(await holds(around.prepared.id)).equals(true)

    const replace = await build({ run, existing: 'replace' })
    expect(replace.view.replacing).equals(1)
    expect(replace.view.options[0].shortfalls).deep.equals([])
    expect(
      replace.view.options[0].practices?.map(({ startAt }) => local(startAt))
    ).deep.equals(new Array(5).fill(`${monday} 17:00:00`))
    expect(await holds(replace.prepared.id)).equals(false)

    const again = await prepare({
      mode: 'partial',
      run,
      fromPreviewId: replace.prepared.id,
      option: 0
    })
    expect(await holds(again.id)).equals(false)
    const [{ input }] = again.practices!
    // The division's final games of weeks past still hold their times.
    const ahead = ({ end }: { end: number }): boolean => end > now.getTime()
    expect(input.fieldBusy.filter(ahead)).deep.equals([])
    expect(input.teamBusy.filter(ahead)).deep.equals([])
    expect(buildPractices(input).shortfalls).deep.equals([])
  })

  it('keeps one slot from week to week when the practices it replaces were on others', async () => {
    const division = ids.westsideCurrentMajors
    const field = ids.westsideField1
    await practicesOn(division, [field], {
      until: addDays(monday, 27),
      hours: [weekday(1, '17:00', '20:00'), weekday(3, '17:00', '20:00')]
    })
    await playsNone(division)
    for (const [week, day] of [0, 2, 0, 2].entries())
      await published(
        ids.westsideTeamHawks,
        division,
        field,
        addDays(monday, week * 7 + day),
        week % 2 === 0 ? '17:00' : '18:30'
      )
    const { view } = await build({
      run: runOf([['westside', 'Majors']]),
      existing: 'replace'
    })
    const slots = new Set(
      view.options[0].practices
        ?.filter(({ teamId }) => teamId === ids.westsideTeamHawks)
        .map(({ startAt }) => {
          const at = local(startAt)
          return [new Date(at.slice(0, 10)).getUTCDay(), at.slice(11)].join(' ')
        })
    )
    expect(view.options[0].shortfalls).deep.equals([])
    expect([...slots]).length(1)
  })

  it('never double-books a head coach of two leagues, and gives a team of two leagues one practice a day', async () => {
    const west = ids.westsideCurrentMajors
    const east = ids.eastsideCurrentMajors
    const wide = {
      until: addDays(monday, 6),
      hours: [1, 2, 3].map(day => weekday(day, '17:00', '18:30'))
    }
    await practicesOn(west, [ids.westsideField1], wide)
    await practicesOn(east, [ids.eastsideField1], wide)
    await playsNone(west, east)
    // The Westside Owls play for Eastside too.
    await the()
      .insertInto('division_teams')
      .values({
        division_id: east,
        team_id: ids.westsideTeamOwls,
        active: true
      })
      .onConflict(oc => oc.doNothing())
      .execute()
    try {
      await headCoach(ids.westsideTeamHawks, ids.eastsideTeamHawks)
      const { view } = await build({
        run: runOf([
          ['westside', 'Majors'],
          ['eastside', 'Majors']
        ]),
        existing: 'workAround'
      })
      const [{ practices = [], shortfalls }] = view.options
      expect(shortfalls).deep.equals([])
      const of = (team: string): PlannedPractice[] =>
        practices.filter(({ teamId }) => teamId === team)
      const [mine] = of(ids.westsideTeamHawks)
      const [theirs] = of(ids.eastsideTeamHawks)
      expect(meet(mine, theirs)).equals(false)
      const days = of(ids.westsideTeamOwls).map(({ startAt }) =>
        local(startAt).slice(0, 10)
      )
      expect(days).length(2)
      expect(new Set(days).size).equals(2)
      expect(view.sharedCoaches?.map(({ teams }) => teams.length)).deep.equals([
        1, 1
      ])
    } finally {
      await the()
        .deleteFrom('division_teams')
        .where('division_id', '=', east)
        .where('team_id', '=', ids.westsideTeamOwls)
        .execute()
    }
  })

  it('books over no booking of a run’s league, and may over one of a league outside', async () => {
    // Eastside practices on Westside's field, which Northside has booked.
    const east = ids.eastsideCurrentMajors
    const field = ids.westsideField1
    await practicesOn(east, [field], {
      until: addDays(monday, 6),
      hours: [weekday(1, '17:00', '18:30')]
    })
    await playsNone(east)
    await published(
      ids.northsideTeamHawks,
      ids.northsideCurrentMajors,
      field,
      monday,
      '17:00',
      {},
      'none'
    )
    const alone = await build({
      run: runOf([['eastside', 'Majors']]),
      existing: 'workAround'
    })
    const [option] = alone.view.options
    expect(option.shortfalls).deep.equals([])
    expect(
      new Set(Object.values(option.bookedOver!).map(({ league }) => league))
    ).deep.equals(new Set([`Northside ${NONCES[0]}`]))
    // Northside is in the run, for its games alone.
    const together = await build({
      run: runOf([
        ['eastside', 'Majors'],
        ['northside', 'Majors']
      ]),
      existing: 'workAround'
    })
    expect(together.view.options[0].practices).deep.equals([])
    expect(together.view.options[0].shortfalls).length(5)
  })

  it('refuses a practice on a planned game and stores nothing', async () => {
    const division = ids.westsideCurrentMajors
    const field = ids.westsideField1
    await practicesOn(division, [field])
    await playsNone(division)
    const prepared = await prepare({
      run: runOf([['westside', 'Majors']]),
      existing: 'workAround'
    })
    const result = await place(prepared)
    const [{ startAt, endAt, teamId }] = (
      result.practices![0] as { practices: PlannedPractice[] }
    ).practices
    const game: PlannedGame = {
      key: 'one',
      divisionId: division,
      homeTeamId: teamId,
      awayTeamId: ids.westsideTeamOwls,
      exhibition: false,
      size: '46/60',
      fieldId: ids.westsideField2,
      startAt,
      endAt
    }
    await assert.rejects(
      complete(prepared, {
        ...result,
        options: [{ ...result.options[0], games: [game] }]
      }),
      { status: 400 }
    )
    expect((await previewFor(the(), actor, prepared.id)).status).equals(
      'building'
    )
    expect((await complete(prepared, result)).status).equals('open')
  })

  describe('published', () => {
    const majors = (): string => ids.westsideCurrentMajors
    const run = (): PreviewRun => runOf([['westside', 'Majors']])
    /** Refused, with these keys stale, and nothing written. */
    async function stale(id: string, keys: string[]): Promise<void> {
      const before = [await onCalendar(), await scheduledGames()]
      await assert.rejects(publish(id), (error: unknown) => {
        const { status, message, details } = error as {
          status: number
          message: string
          details: { stale: Array<{ gameKey: string; problem: string }> }
        }
        expect(status).equals(409)
        expect(message).equals(
          'Something changed since this preview was built. Build it again.'
        )
        expect(details.stale.map(({ gameKey }) => gameKey).sort()).deep.equals(
          [...keys].sort()
        )
        return true
      })
      expect([await onCalendar(), await scheduledGames()]).deep.equals(before)
      expect((await previewFor(the(), actor, id)).status).equals('open')
    }

    it('puts both kinds on the calendar, once, and answers with no option’s practices', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const { prepared, view } = await build({
        run: run(),
        existing: 'workAround'
      })
      const [{ games, practices = [] }] = view.options
      const answer = await publish(prepared.id)
      expect(answer.scheduled + answer.awaiting).equals(games.length)
      expect(answer.practices).deep.equals({ scheduled: 10, removed: 0 })
      for (const option of answer.preview.options)
        expect(option).not.any.keys(
          'practices',
          'shortfalls',
          'joinedTeamIds',
          'bookedOver'
        )
      expect(answer.preview.practiceFields).deep.equals(view.practiceFields)

      const made = await onCalendar()
      expect(
        made.map(row =>
          slotOf({
            teamId: row.team_id,
            fieldId: row.field_id,
            startAt: row.start_at.toISOString()
          } as unknown as PlannedPractice)
        )
      ).to.have.members(practices.map(slotOf))
      for (const row of made)
        expect(row).include({
          title: 'Practice',
          division_id: majors(),
          schedule_preview_id: prepared.id,
          practice_preview_id: null,
          venue: `Westside Park ${NONCES[0]}`,
          timezone: TIMEZONE
        })
      expect(
        (
          await the()
            .selectFrom('division_schedule_sends')
            .select('changed_at')
            .where('division_id', '=', majors())
            .executeTakeFirst()
        )?.changed_at
      ).deep.equals(now)

      expect(await publish(prepared.id)).deep.equals(answer)
      expect(await onCalendar()).deep.equals(made)
    })

    it('publishes neither kind when a game, a practice or the insert fails', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const { prepared, view } = await build({
        run: run(),
        existing: 'workAround'
      })
      const [{ games, practices = [] }] = view.options
      // Another division takes a game's field, then a practice's.
      const take = async (event: {
        fieldId: string
        startAt: string
      }): Promise<string> =>
        await published(
          ids.westsideTeamRockets,
          ids.westsideCurrentMinors,
          event.fieldId,
          local(event.startAt).slice(0, 10),
          local(event.startAt).slice(11, 16),
          {},
          'none'
        )
      const [game] = games
      await take(game)
      await stale(
        prepared.id,
        games
          .filter(each => each.fieldId === game.fieldId && meet(each, game))
          .map(({ key }) => key)
      )
      await the().deleteFrom('team_events').execute()
      const [practice] = practices
      await take(practice)
      await stale(
        prepared.id,
        practices.filter(each => meet(each, practice)).map(({ key }) => key)
      )
      await the().deleteFrom('team_events').execute()

      const failing = the().withPlugin({
        transformQuery({ node }) {
          if (
            node.kind === 'InsertQueryNode' &&
            JSON.stringify(node.into).includes('"team_events"')
          )
            throw new Error('The insert failed')
          return node
        },
        async transformResult({ result }) {
          return result
        }
      })
      await assert.rejects(
        publish(prepared.id, { on: failing }),
        /The insert failed/
      )
      expect(await onCalendar()).deep.equals([])
      expect(await scheduledGames()).deep.equals([])
      expect((await publish(prepared.id)).practices?.scheduled).equals(10)
    })

    it('replaces the scheduler’s coming practices and their answers, and no other', async () => {
      const field = ids.westsideField1
      await practicesOn(majors(), [ids.westsideField2])
      const old = async (
        day: string,
        start: string,
        changes: object = {},
        marker?: Marker
      ): Promise<string> =>
        await published(
          ids.westsideTeamHawks,
          majors(),
          field,
          day,
          start,
          changes,
          marker
        )
      const soon = addDays(monday, -4)
      const started = await old(soon, '17:00')
      const replaced = [
        await old(addDays(monday, 1), '17:00'),
        await old(addDays(monday, 2), '17:00', {}, 'schedule')
      ]
      const byHand = await old(addDays(monday, 3), '17:00', {}, 'none')
      const other = await published(
        ids.westsideTeamRockets,
        ids.westsideCurrentMinors,
        field,
        addDays(monday, 4),
        '17:00'
      )
      await the()
        .insertInto('team_event_rsvps')
        .values(
          [...replaced, byHand].map(id => ({
            event_id: id,
            user_id: actor.userId,
            response: 'yes' as const,
            updated_by: null
          }))
        )
        .execute()
      // A game of the other division, warned of the practice on its time, and
      // one another league has where a new practice may go.
      const warned = async (
        division: string,
        teams: [home: string, away: string],
        fieldId: string,
        date: string
      ): Promise<string> =>
        await insertGame(
          the(),
          {
            division,
            home: teams[0],
            away: teams[1],
            date,
            start: '17:00',
            end: '18:30',
            field: { id: fieldId, venue: 'Westside Park', size: '46/60' }
          },
          now
        )
      const clears = await warned(
        ids.westsideCurrentMinors,
        [ids.westsideTeamOtters, ids.westsideTeamHerons],
        field,
        addDays(monday, 1)
      )
      await refreshFieldWarnings(the(), [field], clock, [], 'record')
      const warnings = async (): Promise<string[]> =>
        (
          await the()
            .selectFrom('game_field_warnings')
            .select('game_id')
            .where('kind', '=', 'practiceConflict')
            .execute()
        ).map(row => row.game_id)
      expect(await warnings()).deep.equals([clears])
      await the().deleteFrom('pending_schedule_summary_teams').execute()

      const around = await build({ run: run(), existing: 'workAround' })
      const replace = await build({ run: run(), existing: 'replace' })
      // The Hawks' own practice counts toward one of their weeks.
      expect((await publish(around.prepared.id)).practices).deep.equals({
        scheduled: 9,
        removed: 0
      })
      expect(await onCalendar()).length(14)
      await the()
        .deleteFrom('team_events')
        .where('schedule_preview_id', '=', around.prepared.id)
        .execute()
      await clearGames(clears)

      // By then one of those it replaces has started: it stays.
      const later = {
        now: () => new Date(wallInstant(soon, '18:00', TIMEZONE))
      }
      const answer = await publish(replace.prepared.id, { at: later })
      expect(answer.practices).deep.equals({ scheduled: 9, removed: 2 })
      const left = await onCalendar()
      expect(
        left
          .filter(row => row.schedule_preview_id !== replace.prepared.id)
          .map(({ id }) => id)
      ).to.have.members([started, byHand, other])
      expect(left).length(12)
      expect(
        (
          await the()
            .selectFrom('team_event_rsvps')
            .select('event_id')
            .execute()
        ).map(row => row.event_id)
      ).deep.equals([byHand])
      expect(
        await the()
          .selectFrom('pending_schedule_summary_teams')
          .selectAll()
          .where('team_id', '=', ids.westsideTeamHawks)
          .execute()
      ).deep.include({
        division_id: majors(),
        team_id: ids.westsideTeamHawks
      })
      expect(await warnings()).deep.equals([])
    })

    it('takes off every division’s old games and practices, whichever kind it is now set up for, or keeps them all', async () => {
      // Westside is now set up for practices alone, and Eastside for games
      // alone: Westside's old game and Eastside's old practice go with
      // nothing of their kind in their place.
      const west = majors()
      const east = ids.eastsideCurrentMajors
      await practicesOn(west, [ids.westsideField2])
      await playsNone(west)
      const game = await insertGame(
        the(),
        {
          division: west,
          home: ids.westsideTeamHawks,
          away: ids.westsideTeamOwls,
          date: addDays(monday, 2),
          start: '17:00',
          end: '18:30',
          field: {
            id: ids.westsideField1,
            venue: 'Westside Park',
            size: '46/60'
          }
        },
        now
      )
      const old = async (marker: Marker, start: string): Promise<string> =>
        await published(
          ids.eastsideTeamHawks,
          east,
          ids.eastsideField1,
          addDays(monday, 2),
          start,
          {},
          marker
        )
      const practice = await old('schedule', '17:00')
      const byHand = await old('none', '19:00')
      const both = runOf([
        ['westside', 'Majors'],
        ['eastside', 'Majors']
      ])
      await assert.rejects(prepare({ run: both }), {
        status: 409,
        message: 'These divisions already have upcoming games and practices',
        details: { existingGames: 1, existingPractices: 1 }
      })
      const around = await build({ run: both, existing: 'workAround' })
      expect(around.view.replacing).equals(0)
      expect(around.view.replacingPractices).equals(0)
      const replace = await build({ run: both, existing: 'replace' })
      expect(replace.view.replacing).equals(1)
      expect(replace.view.replacingPractices).equals(1)

      const kept = await publish(around.prepared.id)
      expect([kept.removed, kept.practices?.removed]).deep.equals([0, 0])
      expect((await onCalendar()).map(({ id }) => id)).include.members([
        practice,
        byHand
      ])
      expect((await scheduledGames()).map(({ id }) => id)).include(game)
      await the()
        .deleteFrom('team_events')
        .where('schedule_preview_id', '=', around.prepared.id)
        .execute()
      await clearGames(game)

      const answer = await publish(replace.prepared.id)
      expect([answer.removed, answer.practices?.removed]).deep.equals([1, 1])
      const left = (await onCalendar()).map(({ id }) => id)
      expect(left).include(byHand)
      expect(left).not.include(practice)
      expect((await scheduledGames()).map(({ id }) => id)).not.include(game)
    })

    it('leaves a team of another league playing in its division the practices it has, and counts none of them', async () => {
      const guest = ids.eastsideTeamHawks
      const place = [ids.westsideField2, addDays(monday, 1)] as const
      await practicesOn(majors(), [ids.westsideField2])
      await the()
        .insertInto('division_teams')
        .values({ division_id: majors(), team_id: guest, active: true })
        .execute()
      try {
        const theirs = await published(guest, majors(), ...place, '17:00')
        // Alone, it is nothing to replace, so nothing is asked.
        const asked = await build({ run: run() })
        expect(asked.view.replacingPractices).equals(0)
        const own = await published(
          ids.westsideTeamHawks,
          majors(),
          ...place,
          '19:00'
        )
        await assert.rejects(prepare({ run: run() }), {
          status: 409,
          details: { existingGames: 0, existingPractices: 1 }
        })
        const { prepared, view } = await build({
          run: run(),
          existing: 'replace'
        })
        expect(view.replacingPractices).equals(1)
        // It holds its field and its team like any other event.
        const [{ input }] = prepared.practices!
        const start = wallInstant(place[1], '17:00', TIMEZONE)
        expect(
          input.fieldBusy.filter(hold => hold.fieldId === place[0])
        ).deep.equals([
          {
            fieldId: place[0],
            divisionId: majors(),
            teamId: guest,
            start,
            end: start + 90 * 60_000
          }
        ])
        expect(input.teamBusy.map(hold => hold.teamIds)).deep.include([guest])
        const answer = await publish(prepared.id)
        expect(answer.practices?.removed).equals(1)
        const left = (await onCalendar()).map(({ id }) => id)
        expect(left).include(theirs)
        expect(left).not.include(own)
      } finally {
        await the()
          .deleteFrom('division_teams')
          .where('division_id', '=', majors())
          .where('team_id', '=', guest)
          .execute()
      }
    })

    it('counts a practice it would have replaced that has started since', async () => {
      const day = addDays(monday, 0)
      await practicesOn(majors(), [ids.westsideField1], {
        until: addDays(monday, 6),
        hours: [weekday(1, '17:00', '18:30')],
        shareTeams: 1
      })
      await playsNone(majors())
      await published(
        ids.westsideTeamHawks,
        majors(),
        ids.westsideField1,
        day,
        '16:45'
      )
      const { prepared, view } = await build({
        run: run(),
        existing: 'replace'
      })
      const at = new Date(wallInstant(day, '16:50', TIMEZONE))
      const [{ practices = [] }] = view.options
      expect(practices.length).greaterThan(0)
      await assert.rejects(publish(prepared.id, { at: { now: () => at } }), {
        status: 409
      })
      expect(await onCalendar()).length(1)
      // While it has yet to start it goes.
      expect((await publish(prepared.id)).practices).deep.equals({
        scheduled: practices.length,
        removed: 1
      })
    })

    it('refuses an app that shows no practices, but for a preview without any', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const { prepared } = await build({ run: run(), existing: 'workAround' })
      await assert.rejects(publish(prepared.id, { supportsPractices: false }), {
        status: 410
      })
      expect(await onCalendar()).deep.equals([])
      expect(await scheduledGames()).deep.equals([])
      const games = await build({
        run: runOf([['eastside', 'Majors']]),
        existing: 'workAround'
      })
      expect(
        await publish(games.prepared.id, { supportsPractices: false })
      ).not.have.property('practices')
    })

    it('publishes practices alone, replacing the games their division had and keeping one made since', async () => {
      await practicesOn(majors(), [ids.westsideField1])
      await playsNone(majors())
      const game = async (date: string): Promise<string> =>
        await insertGame(
          the(),
          {
            division: majors(),
            home: ids.westsideTeamHawks,
            away: ids.westsideTeamOwls,
            date,
            start: '09:00',
            end: '10:30',
            field: {
              id: ids.westsideField2,
              venue: 'Westside Park',
              size: '46/60'
            }
          },
          now
        )
      const games = [await game(addDays(monday, 5))]
      const { prepared } = await build({ run: run(), existing: 'replace' })
      games.push(await game(addDays(monday, 12)))
      const answer = await publish(prepared.id)
      expect(answer).include({ scheduled: 0, awaiting: 0, removed: 1 })
      expect(answer.practices).deep.equals({ scheduled: 10, removed: 0 })
      expect((await scheduledGames()).map(({ id }) => id)).deep.equals([
        games[1]
      ])
    })

    it('waits for the setup and the field of practices alone', async () => {
      await practicesOn(majors(), [ids.westsideField1])
      await playsNone(majors())
      const { prepared } = await build({ run: run(), existing: 'workAround' })
      let publishing: Promise<Publication> | undefined
      const held = async (
        hold: (trx: Transaction<Database>) => Promise<unknown>
      ): Promise<void> => {
        await the()
          .transaction()
          .execute(async trx => {
            await hold(trx)
            publishing = publish(prepared.id)
            publishing.catch(() => undefined)
            const first = await Promise.race([
              publishing.then(() => 'published'),
              new Promise(resolve => setTimeout(resolve, 1500, 'waiting'))
            ])
            expect(first).equals('waiting')
          })
        expect((await publishing)?.practices?.scheduled).equals(10)
        await the().deleteFrom('team_events').execute()
        await the()
          .updateTable('schedule_previews')
          .set({ status: 'open', published_option: null, published_at: null })
          .where('id', '=', prepared.id)
          .execute()
      }
      await held(async trx => {
        await lockKeys(trx, [`schedule-setup:${ids.westsideLeague}`])
      })
      await held(
        async trx =>
          await trx
            .updateTable('venue_fields')
            .set({ updated_at: now })
            .where('id', '=', ids.westsideField1)
            .execute()
      )
    })

    it('puts practices on the time of a game it replaces, and takes the old ones off when an option’s practices failed', async () => {
      const field = ids.westsideField1
      await practicesOn(majors(), [field], {
        until: addDays(monday, 6),
        hours: [weekday(1, '17:00', '18:30')]
      })
      const game = await insertGame(
        the(),
        {
          division: majors(),
          home: ids.westsideTeamHawks,
          away: ids.westsideTeamOwls,
          date: monday,
          start: '17:00',
          end: '18:30',
          field: { id: field, venue: 'Westside Park', size: '46/60' }
        },
        now
      )
      const { prepared } = await build({ run: run(), existing: 'replace' })
      const answer = await publish(prepared.id)
      expect(answer.removed).equals(1)
      expect(answer.practices).deep.equals({ scheduled: 5, removed: 0 })
      expect(
        (await onCalendar()).map(row => local(row.start_at.toISOString()))
      ).deep.equals(new Array(5).fill(`${monday} 17:00:00`))
      expect((await scheduledGames()).map(({ id }) => id)).not.include(game)

      const again = await prepare({ run: run(), existing: 'replace' })
      const result = await place(again)
      await complete(again, {
        ...result,
        practices: result.options.map(() => ({ failed: true as const }))
      })
      const failed = await publish(again.id)
      expect(failed.practices).deep.equals({ scheduled: 0, removed: 5 })
      expect(failed.preview.options[0].practicesFailed).equals(true)
      expect(await onCalendar()).deep.equals([])
    })

    it('is stale once a division has left its league, with whatever else no longer fits', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const { prepared, view } = await build({
        run: run(),
        existing: 'workAround'
      })
      const [{ games }] = view.options
      const [game] = games
      await published(
        ids.westsideTeamRockets,
        ids.westsideCurrentMinors,
        game.fieldId,
        local(game.startAt).slice(0, 10),
        local(game.startAt).slice(11, 16),
        {},
        'none'
      )
      const taken = games
        .filter(each => each.fieldId === game.fieldId && meet(each, game))
        .map(({ key }) => key)
      const was = await the()
        .selectFrom('divisions')
        .selectAll()
        .where('id', '=', majors())
        .executeTakeFirstOrThrow()
      const change = async (
        set: Updateable<Database['divisions']>
      ): Promise<void> => {
        await the()
          .updateTable('divisions')
          .set(set)
          .where('id', '=', was.id)
          .execute()
      }
      // The teams it manages are of its league, so it lets go of them first.
      const managed = await the()
        .deleteFrom('division_team_parents')
        .where('division_id', '=', was.id)
        .returningAll()
        .execute()
      try {
        // It leaves one league, then joins the other.
        await change({ league_id: null })
        await change({ league_id: ids.eastsideLeague })
        await stale(prepared.id, [...taken, was.id])
      } finally {
        await change({ league_id: null })
        await change(was)
        await the()
          .insertInto('division_team_parents')
          .values(managed)
          .execute()
      }
    })

    it('is stale once a field only its practices use is closed or deleted', async () => {
      const area = ids.westsideField2
      await the()
        .updateTable('division_schedule_settings')
        .set({ field_ids: [ids.westsideField1] })
        .where('division_id', '=', majors())
        .execute()
      await practicesOn(majors(), [area])
      const { prepared, view } = await build({
        run: run(),
        existing: 'workAround'
      })
      const [{ practices = [] }] = view.options
      const change = async (set: object): Promise<void> => {
        await the()
          .updateTable('venue_fields')
          .set(set)
          .where('id', '=', area)
          .execute()
      }
      try {
        await change({ blackouts: [monday] })
        await stale(
          prepared.id,
          practices
            .filter(({ startAt }) => local(startAt).startsWith(monday))
            .map(({ key }) => key)
        )
        await change({ blackouts: [], deleted_at: now })
        await stale(
          prepared.id,
          practices.map(({ key }) => key)
        )
      } finally {
        await change({ blackouts: [], deleted_at: null })
      }
      expect((await publish(prepared.id)).practices?.scheduled).equals(10)
    })
  })

  describe('edited and recalculated', () => {
    const majors = (): string => ids.westsideCurrentMajors
    const run = (): PreviewRun => runOf([['westside', 'Majors']])
    const added = (
      day: string,
      start: string,
      changes: Partial<AddedGame> = {}
    ): AddedGame => {
      const at = wallInstant(day, start, TIMEZONE)
      return {
        divisionId: majors(),
        homeTeamId: ids.westsideTeamHawks,
        awayTeamId: ids.westsideTeamOwls,
        exhibition: false,
        size: '46/60',
        fieldId: ids.westsideField1,
        startAt: new Date(at).toISOString(),
        endAt: new Date(at + 90 * 60_000).toISOString(),
        ...changes
      }
    }
    const edit = async (
      id: string,
      change: { add?: AddedGame[]; reject?: string[]; option?: number },
      on = the()
    ): Promise<SchedulePreview> =>
      await editPreview(
        on,
        actor,
        id,
        {
          option: change.option ?? 0,
          addedGames: change.add ?? [],
          rejectedGameKeys: change.reject ?? []
        },
        clock
      )
    const recalculate = async (
      id: string,
      request: Partial<PreviewRequest> = {}
    ): Promise<PreparedPreview> =>
      await prepare({
        mode: 'partial',
        run: undefined,
        fromPreviewId: id,
        option: 0,
        ...request
      })
    const practicesOf = (
      view: SchedulePreview,
      teams: string[],
      option = 0
    ): PlannedPractice[] =>
      view.options[option].practices!.filter(
        ({ teamId, startAt }) =>
          teams.includes(teamId) && local(startAt).startsWith(monday)
      )
    const displaced = (view: SchedulePreview): string[] =>
      [...(view.edits.displacedPracticeKeys ?? [])].sort()
    const keysOf = (practices: PlannedPractice[]): string[] =>
      practices.map(({ key }) => key).sort()
    const hawksAndOwls = (): string[] => [
      ids.westsideTeamHawks,
      ids.westsideTeamOwls
    ]

    it('gives an added game the place of the practices it meets, and gives it back', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      await headCoach(ids.westsideTeamHawks, ids.westsideTeamFoxes)
      const { prepared, view } = await build({
        run: run(),
        existing: 'workAround'
      })
      const [foxes] = practicesOf(view, [ids.westsideTeamFoxes])
      const at = local(foxes.startAt).slice(11, 16)
      // Beside the Foxes' practice, which has the Hawks' head coach.
      const edited = await edit(prepared.id, { add: [added(monday, at)] })
      expect(displaced(edited)).deep.equals(
        keysOf([foxes, ...practicesOf(view, hawksAndOwls())])
      )
      for (const option of edited.options)
        expect(option).not.any.keys(
          'practices',
          'shortfalls',
          'joinedTeamIds',
          'bookedOver'
        )
      const [game] = edited.edits.addedGames
      expect(
        displaced(await edit(prepared.id, { reject: [game.key] }))
      ).deep.equals([])
      // On the practices' own field, it takes every team's at that time.
      const over = await edit(prepared.id, {
        add: [added(monday, at, { fieldId: foxes.fieldId })]
      })
      expect(displaced(over)).include.members(
        keysOf(
          view.options[0].practices!.filter(practice => meet(practice, foxes))
        )
      )
    })

    it('answers an edit and a publication with what is stored, whatever has been set since the build', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const { prepared, view } = await build({
        run: run(),
        existing: 'workAround'
      })
      const stored = async (): Promise<SchedulePreview> =>
        await previewView(
          the(),
          await previewFor(the(), actor, prepared.id),
          clock,
          { practices: false }
        )
      // The division now starts a day later than the preview's weeks do.
      const starts = async (day: string): Promise<void> => {
        await the()
          .updateTable('division_schedule_settings')
          .set({ starts_on: day })
          .where('division_id', '=', majors())
          .execute()
      }
      const { starts_on: was } = await the()
        .selectFrom('division_schedule_settings')
        .select('starts_on')
        .where('division_id', '=', majors())
        .executeTakeFirstOrThrow()
      await starts(addDays(monday, 1))
      try {
        const edited = await edit(prepared.id, {
          add: [added(addDays(monday, 2), '17:00')]
        })
        expect(edited).deep.equals(await stored())
        expect(edited.divisions).deep.equals(view.divisions)
        const rejected = await edit(prepared.id, {
          reject: view.options[0].games.map(({ key }) => key)
        })
        expect(rejected).deep.equals(await stored())
        expect((await publish(prepared.id)).preview).deep.equals(await stored())
        const later = await edit(prepared.id, {
          add: [added(addDays(monday, 9), '17:00')]
        })
        expect(later).deep.equals(await stored())
      } finally {
        await starts(was as string)
      }
    })

    it('publishes an edited option without the displaced practices, and another with all its own', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const two = async (): Promise<SchedulePreview> => {
        const prepared = await prepare({ run: run(), existing: 'workAround' })
        const result = await place(prepared)
        const twice = <T>([first]: T[]): T[] => [first, first]
        return await complete(prepared, {
          ...result,
          options: twice(result.options),
          practices: twice(result.practices!)
        })
      }
      const first = await two()
      const gone = practicesOf(first, hawksAndOwls())
      const edited = await edit(first.id, { add: [added(monday, '19:30')] })
      expect(displaced(edited)).deep.equals(keysOf(gone))
      const answer = await publish(first.id)
      expect(answer.scheduled + answer.awaiting).equals(
        first.options[0].games.length + 1
      )
      expect(answer.practices).deep.equals({ scheduled: 8, removed: 0 })
      const made = (await onCalendar()).map(row =>
        [row.team_id, row.start_at.getTime()].join(' ')
      )
      expect(made).length(8)
      for (const { teamId, startAt } of gone)
        expect(made).not.include([teamId, Date.parse(startAt)].join(' '))
      expect(await publish(first.id)).deep.equals(answer)

      await the().deleteFrom('team_events').execute()
      await clearGames()
      const second = await two()
      await edit(second.id, { add: [added(monday, '19:30')] })
      expect((await publish(second.id, { option: 1 })).practices).deep.equals({
        scheduled: 10,
        removed: 0
      })
    })

    it('recalculates the displaced practices alone: they move, or find no time, and Fairness counts the game', async () => {
      const slots = (days: number[]): object => ({
        until: addDays(monday, 6),
        hours: days.map(day => weekday(day, '17:00', '18:30'))
      })
      for (const days of [[1, 2], [1]]) {
        await the().deleteFrom('division_practice_settings').execute()
        await practicesOn(majors(), [ids.westsideField2], {
          ...slots(days),
          sameSlot: false
        })
        const { prepared, view } = await build({
          run: run(),
          existing: 'workAround'
        })
        const [{ practices = [] }] = view.options
        const [hawks] = practices.filter(
          ({ teamId }) => teamId === ids.westsideTeamHawks
        )
        const day = local(hawks.startAt).slice(0, 10)
        const edited = await edit(prepared.id, { add: [added(day, '19:00')] })
        const gone = displaced(edited)
        expect(gone).include(hawks.key)
        const again = await recalculate(prepared.id)
        expect(keysOf(again.keep!.practices)).deep.equals(
          keysOf(practices.filter(({ key }) => !gone.includes(key)))
        )
        expect(again.keep!.games).length(view.options[0].games.length + 1)
        const result = await place(again)
        const next = await complete(again, result)
        const [option] = next.options
        const [sentOption] = result.practices as Array<{
          practices: PlannedPractice[]
        }>
        expect(option.practices!.map(slotOf)).deep.equals(
          sentOption.practices.map(slotOf)
        )
        expect(new Set(option.practices!.map(slotOf)).size).equals(
          option.practices!.length
        )
        const missing = days.length === 1 ? gone.length : 0
        expect(option.practices).length(5 - missing)
        expect(option.shortfalls).length(missing)
        const games = (of: SchedulePreview): number | undefined =>
          of.options[0].fairness.find(
            ({ teamId }) => teamId === ids.westsideTeamHawks
          )?.regularGames
        expect(games(next)).equals(games(view)! + 1)
        expect(next.edits.displacedPracticeKeys).equals(undefined)
      }
    })

    it('takes a kept practice the upload leaves out as gone, and refuses one that meets a game', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const { prepared, view } = await build({
        run: run(),
        existing: 'workAround'
      })
      await edit(prepared.id, {
        add: [added(addDays(monday, 2), '17:00')]
      })
      const again = await recalculate(prepared.id)
      expect(again.keep!.practices).length(10)
      const result = await place(again)
      const [{ practices, shortfalls }] = result.practices as Array<{
        practices: PlannedPractice[]
        shortfalls: []
      }>
      const [left] = practices
      const game: PlannedGame = {
        ...added(local(left.startAt).slice(0, 10), '17:00', {
          fieldId: left.fieldId
        }),
        startAt: left.startAt,
        endAt: left.endAt,
        key: 'over'
      }
      const options = [{ ...result.options[0], games: [game] }]
      await assert.rejects(complete(again, { ...result, options }), {
        status: 400
      })
      const clear = practices.filter(
        practice =>
          !meet(practice, left) &&
          !(
            hawksAndOwls().includes(practice.teamId) &&
            local(practice.startAt).slice(0, 10) ===
              local(left.startAt).slice(0, 10)
          )
      )
      const next = await complete(again, {
        ...result,
        options,
        practices: [{ practices: clear, shortfalls }]
      })
      expect(next.options[0].practices!.map(slotOf)).deep.equals(
        clear.map(slotOf)
      )
      expect(next.options[0].games).length(view.options[0].games.length + 2)
    })

    it('places no practice of a head coach during a kept game of a team of theirs that left the division', async () => {
      const [left, other] = hawksAndOwls()
      await practicesOn(majors(), [ids.westsideField2])
      await headCoach(left, other)
      const { prepared } = await build({ run: run(), existing: 'workAround' })
      // At the time the division's first practices share.
      await edit(prepared.id, {
        add: [added(monday, '17:00', { awayTeamId: ids.westsideTeamComets })]
      })
      const member = the()
        .updateTable('division_teams')
        .where('division_id', '=', majors())
        .where('team_id', '=', left)
      await member.set({ active: false }).execute()
      try {
        const again = await recalculate(prepared.id)
        const kept = again.keep!.games.filter(({ homeTeamId, awayTeamId }) =>
          [homeTeamId, awayTeamId].includes(left)
        )
        expect(kept).not.deep.equals([])
        const [{ input }] = again.practices!
        expect(input.divisions[0].teamIds).not.include(left)
        expect(input.headCoaches[left]).equals(input.headCoaches[other])
        // The server, which knows the team, takes what the device placed.
        const view = await complete(again, await place(again))
        const ofOther = view.options[0].practices!.filter(
          ({ teamId }) => teamId === other
        )
        for (const practice of ofOther)
          expect(kept.some(game => meet(game, practice))).equals(false)
      } finally {
        await member.set({ active: true }).execute()
      }
    })

    it('still has the input of a league that has lost its practice dates or its last field', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      await practicesOn(ids.eastsideCurrentMajors, [ids.eastsideField2])
      const both = runOf([
        ['westside', 'Majors'],
        ['eastside', 'Majors']
      ])
      for (const lost of [{ blocks: '[]' }, { field_ids: [] }]) {
        const { prepared, view } = await build({
          run: both,
          existing: 'workAround'
        })
        await the()
          .updateTable('division_practice_settings')
          .set(lost)
          .where('division_id', '=', ids.eastsideCurrentMajors)
          .execute()
        await edit(prepared.id, {
          reject: [view.options[0].games[0].key]
        })
        const again = await recalculate(prepared.id)
        expect(again.practices?.map(({ leagueId }) => leagueId)).deep.equals([
          ids.westsideLeague,
          ids.eastsideLeague
        ])
        expect(again.keep?.practices).length(20)
        const next = await complete(again, await place(again))
        expect(
          next.options[0].practices!.map(({ divisionId }) => divisionId)
        ).deep.equals(new Array(10).fill(majors()))
        await the()
          .deleteFrom('division_practice_settings')
          .where('division_id', '=', ids.eastsideCurrentMajors)
          .execute()
        await practicesOn(ids.eastsideCurrentMajors, [ids.eastsideField2])
      }
    })

    it('refuses a game over a published practice that stays, and adds one over a practice it replaces', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const day = addDays(monday, 2)
      const old = async (marker: Marker): Promise<string> =>
        await published(
          ids.westsideTeamHawks,
          majors(),
          ids.westsideField1,
          day,
          '17:00',
          {},
          marker
        )
      await old('practice')
      const { prepared } = await build({ run: run(), existing: 'replace' })
      const games = [added(day, '17:00')]
      expect((await edit(prepared.id, { add: games })).edits.addedGames).length(
        1
      )
      await the().deleteFrom('team_events').execute()
      await old('none')
      const stays = await build({ run: run(), existing: 'replace' })
      await assert.rejects(edit(stays.prepared.id, { add: games }), {
        status: 400
      })
    })

    it('makes no practices for a preview of games alone or of just some teams, and only the first replaces old ones', async () => {
      const { prepared, view } = await build({
        run: run(),
        existing: 'replace'
      })
      expect(view.options[0].practices).deep.equals([])
      // It has practices to make since, and one on the calendar.
      await practicesOn(majors(), [ids.westsideField2])
      const old = async (): Promise<string> =>
        await published(
          ids.westsideTeamHawks,
          majors(),
          ids.westsideField2,
          addDays(monday, 3),
          '17:00'
        )
      await old()
      const edited = await edit(prepared.id, { add: [added(monday, '17:00')] })
      expect(displaced(edited)).deep.equals([])
      // An app from before practices recalculates it as it always did.
      expect(
        await recalculate(prepared.id, { practices: undefined })
      ).not.any.keys('practices', 'keep')
      const again = await recalculate(prepared.id)
      expect(again.practices).deep.equals([])
      const next = await complete(again, await place(again))
      expect(next.replacingPractices).equals(1)
      await assert.rejects(publish(next.id, { supportsPractices: false }), {
        status: 410
      })
      const answer = await publish(next.id)
      expect(answer.practices).deep.equals({ scheduled: 0, removed: 1 })
      expect(answer.scheduled + answer.awaiting).equals(
        view.options[0].games.length + 1
      )
      expect(await onCalendar()).deep.equals([])

      const stays = await old()
      const some = await prepare({
        mode: 'partial',
        run: run(),
        existing: 'replace',
        teamIds: view.divisions[0].participants
      })
      expect(some).not.have.property('practices')
      const { practices: _none, ...result } = await place(some)
      const placed = await complete(some, result)
      await edit(some.id, { reject: [placed.options[0].games[0].key] })
      const more = await recalculate(some.id)
      expect(more).not.any.keys('practices', 'keep')
      const { practices: _still, ...rest } = await place(more)
      await publish((await complete(more, rest)).id)
      expect((await onCalendar()).map(({ id }) => id)).deep.equals([stays])
    })

    it('refuses an app that places no practices, and prepares nothing', async () => {
      await practicesOn(majors(), [ids.westsideField2])
      const { prepared } = await build({ run: run(), existing: 'workAround' })
      await assert.rejects(recalculate(prepared.id, { practices: undefined }), {
        status: 410
      })
      expect(
        (
          await the().selectFrom('schedule_previews').select('id').execute()
        ).map(({ id }) => id)
      ).deep.equals([prepared.id])
    })

    it('is edited in no more statements with eight leagues than with one or two', async () => {
      const taken: number[] = []
      const all = [ids, more].flatMap(world =>
        LEAGUES.map(league => {
          const key = league[0].toLowerCase() + league.slice(1)
          return {
            leagueId: world[`${key}League`],
            seasonId: world[`${key}CurrentSeason`],
            divisionIds: [world[`${key}CurrentMajors`]],
            field: world[`${key}Field2`]
          }
        })
      )
      for (const { divisionIds, field } of all)
        await practicesOn(divisionIds[0], [field])
      for (const count of [1, 2, 8]) {
        const { prepared } = await build({
          run: {
            leagues: all
              .slice(0, count)
              .map(({ field: _field, ...each }) => each),
            groups: [],
            countInBoth: true
          },
          existing: 'workAround'
        })
        taken.push(
          await counted(
            async on =>
              await edit(prepared.id, { add: [added(monday, '19:30')] }, on)
          )
        )
      }
      // One league's administrators are read apart, in more statements.
      expect(taken[1]).equals(taken[2])
      expect(taken[2]).at.most(taken[0])
    })
  })

  describe('in as many statements whatever its size', () => {
    /**
     * The statements a publication takes, but for the insert's batches of 500:
     * onto an empty calendar, and in place of what that put there.
     */
    async function publishing(on: PreviewRun): Promise<number[]> {
      const taken: number[] = []
      await the().deleteFrom('team_events').execute()
      for (const existing of ['workAround', 'replace'] as const) {
        const { prepared } = await build({ run: on, existing })
        let answer: Publication | undefined
        const statements = await counted(async db => {
          answer = await publish(prepared.id, { on: db })
        })
        const { scheduled, removed } = answer!.practices!
        expect(removed).equals(existing === 'replace' ? scheduled : 0)
        taken.push(statements - Math.ceil(scheduled / 500))
      }
      await the().deleteFrom('team_events').execute()
      return taken
    }
    /** How many more a build takes to prepare for making practices. */
    const forPractices = async (run: PreviewRun): Promise<number> => {
      const existing = 'replace'
      const both = await counted(
        async on => await prepare({ run, existing }, on)
      )
      const games = await counted(
        async on => await prepare({ run, existing, practices: undefined }, on)
      )
      return both - games
    }
    const slots = {
      until: addDays(monday, 6),
      hours: [1, 2, 3, 4, 5].map(day => weekday(day, '17:00', '21:00')),
      practiceMinutes: 60
    }

    it('with one and with eight leagues', async () => {
      const leagues: PreviewRun['leagues'] = []
      for (const world of [ids, more])
        for (const league of LEAGUES) {
          const key = league[0].toLowerCase() + league.slice(1)
          const divisionId = world[`${key}CurrentMajors`]
          await practicesOn(divisionId, [world[`${key}Field1`]], slots)
          leagues.push({
            leagueId: world[`${key}League`],
            seasonId: world[`${key}CurrentSeason`],
            divisionIds: [divisionId]
          })
        }
      const run = (count: number): PreviewRun => ({
        leagues: leagues.slice(0, count),
        groups: [],
        countInBoth: true
      })
      // Two leagues and eight: a run of one reads its field times apart.
      const prepared = [1, 2, 8].map(count => run(count))
      const taken: number[] = []
      for (const each of prepared) taken.push(await forPractices(each))
      expect(taken).deep.equals([taken[0], taken[0], taken[0]])

      await playsNone(...leagues.flatMap(({ divisionIds }) => divisionIds))
      const completing: number[] = []
      for (const count of [2, 8]) {
        const build = await prepare({ run: run(count), existing: 'workAround' })
        expect(build.practices).length(count)
        const result = await place(build)
        completing.push(
          await counted(async on => await complete(build, result, on))
        )
      }
      expect(completing[0]).equals(completing[1])
      // One league's administrators are read apart, in more statements.
      const taking: number[][] = []
      for (const count of [1, 2, 8]) taking.push(await publishing(run(count)))
      const [one, two, eight] = taking
      expect(two).deep.equals(eight)
      for (const [index, statements] of eight.entries())
        expect(statements).at.most(one[index])
    })

    it('with one and with twenty divisions, and with twenty and with over 500 practices', async () => {
      const divisionIds = [ids.northsideCurrentMajors]
      const fields = [ids.northsideField1, ids.northsideField2]
      for (let n = 1; n < 20; n++) {
        const id = await insertDivision(the(), {
          league: ids.northsideLeague,
          season: ids.northsideCurrentSeason,
          name: `Division ${n}`,
          startsOn: monday,
          endsOn: addDays(monday, 55)
        })
        divisionIds.push(id)
        await insertGameSettings(the(), id, {
          fieldIds: fields,
          fieldSize: '46/60',
          gameMinutes: 90,
          bufferMinutes: 15,
          regularGames: 2,
          startsOn: monday,
          endsOn: addDays(monday, 55),
          windows: [
            {
              from: monday,
              until: addDays(monday, 55),
              hours: SATURDAY_WINDOW
            }
          ]
        })
        for (const name of ['Hawks', 'Owls'])
          await insertTeam(the(), {
            name: `Division ${n} ${name}`,
            league: ids.northsideLeague,
            parent: id,
            divisions: [id]
          })
      }
      for (const id of divisionIds)
        await practicesOn(id, fields, {
          ...slots,
          until: addDays(monday, 7 * 13 - 1)
        })
      const run = (count: number): PreviewRun => ({
        leagues: [
          {
            leagueId: ids.northsideLeague,
            seasonId: ids.northsideCurrentSeason,
            divisionIds: divisionIds.slice(0, count)
          }
        ],
        groups: [],
        countInBoth: true
      })
      const taken = [await forPractices(run(1)), await forPractices(run(20))]
      expect(taken[0]).equals(taken[1])

      // Over 500 to place and check, and then as many to replace.
      await playsNone(...divisionIds)
      const completing: number[] = []
      const placed: number[] = []
      for (const count of [1, 20]) {
        const build = await prepare({ run: run(count), existing: 'workAround' })
        const result = await place(build)
        const [entry] = result.practices as Array<{
          practices: PlannedPractice[]
        }>
        placed.push(entry.practices.length)
        completing.push(
          await counted(async on => await complete(build, result, on))
        )
        if (count === 1) continue
        const marker = await markerOf('schedule')
        const replacing = async (some: PlannedPractice[]): Promise<number> => {
          await the().deleteFrom('team_events').execute()
          await the()
            .insertInto('team_events')
            .values(
              some.map(practice => ({
                id: makeId('teamEvent'),
                team_id: practice.teamId,
                title: 'Practice',
                division_id: practice.divisionId,
                field_id: practice.fieldId,
                event_type: 'practice' as const,
                start_at: new Date(practice.startAt),
                end_at: new Date(practice.endAt),
                timezone: TIMEZONE,
                ...marker
              }))
            )
            .execute()
          let prepared: PreparedPreview | undefined
          const statements = await counted(async on => {
            prepared = await prepare(
              { run: run(count), existing: 'replace' },
              on
            )
          })
          expect((await snapshotOf(prepared!.id)).replacePracticeIds).length(
            some.length
          )
          return statements
        }
        expect(await replacing(entry.practices.slice(0, 20))).equals(
          await replacing(entry.practices)
        )
      }
      expect(placed[1]).greaterThan(500)
      expect(completing[0]).equals(completing[1])
      expect(await publishing(run(1))).deep.equals(await publishing(run(20)))
    })
  })
})
