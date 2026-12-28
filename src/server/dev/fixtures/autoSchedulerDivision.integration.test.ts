import assert from 'node:assert/strict'

import { expect } from 'chai'
import { type Insertable, type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { gameCalendarDay } from '../../../common/gameTime'
import { makeId } from '../../../common/ids'
import { passwordBytes } from '../../../common/passwordProtocol'
import type { PracticePreparation } from '../../../common/practicePreviews'
import { asPracticeSettings } from '../../../common/practiceSettings'
import type { ClearReview } from '../../../common/scheduleClearing'
import { wallInstant } from '../../../common/weeklyHours'
import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { passwordMatches } from '../../../test/passwordRecords'
import { buildPractices } from '../../../test/practiceSolver'
import { nativeArgon, readPasswordRecord } from '../../auth/passwords'
import { clearSchedule } from '../../autoScheduler/clear'
import {
  completePracticePreview,
  preparePracticePreview,
  publishPracticePreview
} from '../../autoScheduler/practices'
import { type Database, makeDatabase } from '../../db/database'
import { inbox } from '../../notifications/inbox'
import { serverConfig } from '../../serverConfig'
import { gameFieldWarnings } from '../../venues/fieldWarnings'
import { type FixtureManifest, makeNonce } from './accounts'
import {
  DIVISION_A_SETTINGS,
  FIELD_ONE_HOURS,
  FIELD_ONE_PIN,
  names,
  runAutoSchedulerDivision,
  STAGES,
  TEAM_NAMES,
  WORLD
} from './autoSchedulerDivision'
import { runFixture } from './cli'
import { practiceCalendar, practiceStartsOn } from './practiceCalendar'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_auto_scheduler_division_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('auto-scheduler-division world', function () {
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
    // A copy of the migrated template, as the repo's other database tests make
    // theirs: the gate runs many integration files at once on one cluster.
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    // Competition membership and permission parents are independent after setup.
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

  it('makes every account the specs sign in as, each with its password', async function () {
    expect(world.world).equals(WORLD)
    expect(Object.keys(world.accounts).sort()).deep.equals(
      [
        ...STAGES.map(stage => `${stage}Admin`),
        'neighbourAdmin',
        'outsideAdmin',
        'siteAdmin'
      ].sort()
    )
    for (const account of Object.values(world.accounts)) {
      const user = await the()
        .selectFrom('users')
        .innerJoin('user_emails', 'user_emails.user_id', 'users.id')
        .select(['users.password_hash', 'users.is_admin', 'user_emails.email'])
        .where('users.id', '=', account.userId)
        .executeTakeFirstOrThrow()
      expect(user.email).equals(account.email)
      expect(user.is_admin).equals(account.role === 'siteAdmin')
      const record = readPasswordRecord(user.password_hash)
      expect(record, account.role).not.equals(null)
      const client = await nativeArgon(
        passwordBytes(account.password),
        record!.client
      )
      expect(await passwordMatches(client, user.password_hash)).equals(true)
      const wrong = await nativeArgon(passwordBytes('not it'), record!.client)
      expect(await passwordMatches(wrong, user.password_hash)).equals(false)
    }
  })

  it('rolls the practice calendar into the future and preserves its DST transition', () => {
    for (const now of [
      '2026-12-01',
      '2027-03-15',
      '2032-12-31',
      '2040-04-11'
    ]) {
      const start = practiceStartsOn(new Date(now))
      expect(start > now).equals(true)
      expect(new Date(start).getUTCDay()).equals(1)
      const on = practiceCalendar(start)
      const hourInNewYork = (day: string): string =>
        new Intl.DateTimeFormat('en-GB', {
          hour: '2-digit',
          timeZone: 'America/New_York'
        }).format(new Date(on(day)))
      expect(hourInNewYork('2027-03-13T12:00:00Z')).equals('07')
      expect(hourInNewYork('2027-03-14T12:00:00Z')).equals('08')
    }
  })
  it('provides two practice divisions and fields, an interleague opponent and the head coach’s Tuesday commitment', async () => {
    const ids = world.ids
    const divisions = await the()
      .selectFrom('division_practice_settings')
      .select(['division_id', 'field_ids', 'blocks'])
      .where('division_id', 'in', [ids.practiceDivision, ids.practicePlayoffs])
      .execute()
    expect(divisions).length(2)
    for (const division of divisions) {
      expect(division.field_ids).deep.equals([
        ids.practiceNorth,
        ids.practiceSouth
      ])
      const [block] = asPracticeSettings({ blocks: division.blocks }).blocks
      expect(division.blocks).deep.equals([block])
      expect(block).deep.includes({
        practiceMinutes: 90,
        sameSlot: true,
        shareTeams: 0
      })
    }
    const coaches = await the()
      .selectFrom('scope_roles')
      .select('scope_id')
      .where('user_id', '=', world.accounts.practiceAdmin.userId)
      .where('is_head_coach', '=', true)
      .execute()
    expect(coaches.map(c => c.scope_id).sort()).deep.equals(
      [
        ids.practiceTeamHawks,
        ids.practiceTeamOwls,
        ids.practiceOtherCoachTeam
      ].sort()
    )
    const external = await the()
      .selectFrom('team_events')
      .select(['team_id', 'start_at', 'end_at'])
      .where('id', '=', ids.practiceOtherCoachEvent)
      .executeTakeFirstOrThrow()
    expect(external.team_id).equals(ids.practiceOtherCoachTeam)
    expect(external.start_at.toISOString()).equals(
      practiceCalendar(world.practiceStartsOn!)('2027-03-02T22:00:00.000Z')
    )
    expect(external.end_at?.toISOString()).equals(
      practiceCalendar(world.practiceStartsOn!)('2027-03-02T23:30:00.000Z')
    )
  })
  it('gives each stage its own league, divisions, nine teams and G1', async function () {
    const named = names(world.nonce)
    const leagues = new Set<string>()
    for (const stage of STAGES) {
      const league = world.ids[`${stage}League`]
      leagues.add(league)
      const row = await the()
        .selectFrom('leagues')
        .select('name')
        .where('id', '=', league)
        .executeTakeFirstOrThrow()
      expect(row.name).equals(named.league(stage))
      expect(row.name).includes(world.nonce)
      const admin = world.accounts[`${stage}Admin`]
      const roles = await the()
        .selectFrom('scope_roles')
        .select(['scope_type', 'scope_id'])
        .where('user_id', '=', admin.userId)
        .where('role', '=', 'admin')
        .execute()
      expect(
        roles.map(role => `${role.scope_type}:${role.scope_id}`).sort()
      ).deep.equals(
        [
          `league:${league}`,
          `division:${world.ids[`${stage}Division`]}`,
          `division:${world.ids[`${stage}Playoffs`]}`,
          `team:${world.ids[`${stage}TeamHawks`]}`
        ].sort()
      )
      const division = await the()
        .selectFrom('divisions')
        .select([
          'name',
          'timezone',
          'starts_on',
          'ends_on',
          'league_id',
          'season_id'
        ])
        .where('id', '=', world.ids[`${stage}Division`])
        .executeTakeFirstOrThrow()
      expect(division.name).equals(named.regular)
      expect(division.timezone).equals('America/New_York')
      expect(division.league_id).equals(league)
      expect(division.season_id).equals(world.ids[`${stage}Season`])
      const participants = await the()
        .selectFrom('division_teams')
        .innerJoin('teams', 'teams.id', 'division_teams.team_id')
        .select(['teams.id', 'teams.name', 'teams.league_id'])
        .where('division_teams.division_id', '=', world.ids[`${stage}Division`])
        .execute()
      expect(participants.map(team => team.name).sort()).deep.equals(
        // The practice stage's Hawks compete in its Playoffs instead.
        TEAM_NAMES.filter(name => stage !== 'practice' || name !== 'Hawks')
          .map(named.team)
          .sort()
      )
      for (const name of TEAM_NAMES) {
        if (stage === 'practice' && name === 'Hawks') continue
        const team = participants.find(
          row => row.id === world.ids[`${stage}Team${name}`]
        )
        expect(team?.league_id, name).equals(
          name === 'Visitors'
            ? stage === 'practice'
              ? world.ids.neighbourLeague
              : null
            : league
        )
      }
      const parents = await the()
        .selectFrom('division_team_parents')
        .select('team_id')
        .where('division_id', '=', world.ids[`${stage}Division`])
        .execute()
      expect(parents).lengthOf(8)
      const g1 = await the()
        .selectFrom('games')
        .selectAll()
        .where('id', '=', world.ids[`${stage}G1`])
        .executeTakeFirstOrThrow()
      expect(g1.home_team_id).equals(world.ids[`${stage}TeamOwls`])
      expect(g1.away_team_id).equals(world.ids[`${stage}TeamHawks`])
      expect(g1.start_at.toISOString()).equals(
        stage === 'practice'
          ? practiceCalendar(world.practiceStartsOn!)(
              '2027-04-10T14:00:00.000Z'
            )
          : '2027-04-10T14:00:00.000Z'
      )
    }
    expect(leagues.size).equals(STAGES.length)
    // The Visitors are the outside admin's, in every stage.
    const outside = await the()
      .selectFrom('scope_roles')
      .select('scope_id')
      .where('user_id', '=', world.accounts.outsideAdmin.userId)
      .execute()
    expect(outside.map(role => role.scope_id).sort()).deep.equals(
      STAGES.map(stage => world.ids[`${stage}TeamVisitors`]).sort()
    )
    const neighbour = await the()
      .selectFrom('scope_roles')
      .select(['scope_type', 'scope_id'])
      .where('user_id', '=', world.accounts.neighbourAdmin.userId)
      .executeTakeFirstOrThrow()
    expect(neighbour).deep.equals({
      scope_type: 'league',
      scope_id: world.ids.neighbourLeague
    })
  })

  it('adds the park, fields, games and setup stage by stage', async function () {
    expect(world.ids.baseVenue).equals(undefined)
    for (const stage of STAGES.slice(1)) {
      const claims = await the()
        .selectFrom('venue_claims')
        .select(['league_id', 'status', 'kind'])
        .where('venue_id', '=', world.ids[`${stage}Venue`])
        .execute()
      expect(claims).deep.equals([
        {
          league_id: world.ids[`${stage}League`],
          status: 'approved',
          kind: 'claim'
        }
      ])
    }
    expect(world.ids.parkField).equals(undefined)
    // The park comes with the sizeless Main field every new venue gets.
    expect(
      await the()
        .selectFrom('venue_fields')
        .select(['name', 'sizes', 'deleted_at'])
        .where('venue_id', '=', world.ids.parkVenue)
        .execute()
    ).deep.equals([{ name: 'Main field', sizes: [], deleted_at: null }])
    for (const stage of ['fields', 'games', 'setup', 'practice']) {
      // Field 1 is that Main field's row, so the venue holds no other.
      const rows = await the()
        .selectFrom('venue_fields')
        .select('id')
        .where('venue_id', '=', world.ids[`${stage}Venue`])
        .where('name', 'not like', '%practice area')
        .orderBy('name')
        .execute()
      expect(
        rows.map(row => row.id),
        stage
      ).deep.equals([world.ids[`${stage}Field`], world.ids[`${stage}FieldTwo`]])
    }
    for (const stage of ['fields', 'games', 'setup']) {
      const field = await the()
        .selectFrom('venue_fields')
        .selectAll()
        .where('id', '=', world.ids[`${stage}Field`])
        .executeTakeFirstOrThrow()
      expect(field.name).equals('Field 1')
      expect(field.sizes).deep.equals(['46/60', '50/70'])
      expect([field.pin_latitude, field.pin_longitude]).deep.equals([
        FIELD_ONE_PIN.latitude,
        FIELD_ONE_PIN.longitude
      ])
      expect(field.hours).deep.equals(FIELD_ONE_HOURS)
      expect(field.deleted_at).equals(null)
      const two = await the()
        .selectFrom('venue_fields')
        .select(['name', 'deleted_at'])
        .where('id', '=', world.ids[`${stage}FieldTwo`])
        .executeTakeFirstOrThrow()
      expect(two.name).equals('Field 2')
      expect(two.deleted_at).not.equals(null)
    }
    expect(world.ids.fieldsSecond).equals(undefined)
    for (const stage of ['games', 'setup']) {
      const venue = await the()
        .selectFrom('venues')
        .select('size_switch_minutes')
        .where('id', '=', world.ids[`${stage}Venue`])
        .executeTakeFirstOrThrow()
      expect(venue.size_switch_minutes).equals(30)
      const games = await the()
        .selectFrom('games')
        .select(['id', 'field_id', 'field_size', 'venue', 'address'])
        .where('id', 'in', [
          world.ids[`${stage}G1`],
          world.ids[`${stage}Second`]
        ])
        .orderBy('start_at')
        .execute()
      expect(games.map(game => [game.field_id, game.field_size])).deep.equals([
        [world.ids[`${stage}Field`], '50/70'],
        [world.ids[`${stage}Field`], '46/60']
      ])
      expect(games[0].venue).equals(names(world.nonce).park)
      expect(games[0].address).equals('1 Example Way, Demo City')
      // The size switch: both games warn, and the league admin was told.
      for (const game of games) {
        const warnings = await gameFieldWarnings(the(), game.id)
        expect(warnings.map(warning => warning.kind)).deep.equals(['conflict'])
      }
      const admin = world.accounts[`${stage}Admin`]
      const told = await inbox(
        the(),
        { userId: admin.userId, isAdmin: false, scopes: [] },
        { history: true }
      )
      const fieldWarnings = told.items.filter(
        item => item.type === 'fieldWarning'
      )
      expect(fieldWarnings.map(item => item.title).sort()).deep.equals(
        [
          `Field warning: ${names(world.nonce).team('Hawks')} at ${names(world.nonce).team('Owls')}`,
          `Field warning: ${names(world.nonce).team('Bears')} at ${names(world.nonce).team('Comets')}`
        ].sort()
      )
    }
    const flags = await the()
      .selectFrom('division_team_flags')
      .select(['team_id', 'exhibition'])
      .where('division_id', '=', world.ids.setupDivision)
      .execute()
    expect(flags.map(flag => flag.team_id).sort()).deep.equals(
      [world.ids.setupTeamOtters, world.ids.setupTeamHerons].sort()
    )
    const settings = await the()
      .selectFrom('division_schedule_settings')
      .selectAll()
      .where('division_id', '=', world.ids.setupDivision)
      .executeTakeFirstOrThrow()
    expect(settings.field_ids).deep.equals([world.ids.setupField])
    expect(settings.regular_games).equals(DIVISION_A_SETTINGS.regularGames)
    expect(settings.windows).deep.equals(DIVISION_A_SETTINGS.windows)
    const setup = await the()
      .selectFrom('league_schedule_setups')
      .selectAll()
      .where('league_id', '=', world.ids.setupLeague)
      .executeTakeFirstOrThrow()
    expect(setup.division_ids).deep.equals([world.ids.setupDivision])
    expect(setup.field_ids).deep.equals([world.ids.setupField])
    const others = await the()
      .selectFrom('league_schedule_setups')
      .select('league_id')
      .where('league_id', 'in', [world.ids.gamesLeague, world.ids.baseLeague])
      .execute()
    expect(others).deep.equals([])
  })

  it('puts Harbor Field in the registry, claimed by nobody', async function () {
    const venue = await the()
      .selectFrom('venues')
      .select(['name', 'timezone'])
      .where('id', '=', world.ids.harborVenue)
      .executeTakeFirstOrThrow()
    expect(venue.name).equals(names(world.nonce).harbor)
    const claims = await the()
      .selectFrom('venue_claims')
      .select('id')
      .where('venue_id', '=', world.ids.harborVenue)
      .execute()
    expect(claims).deep.equals([])
    const diamond = await the()
      .selectFrom('venue_fields')
      .select(['name', 'venue_id', 'sizes'])
      .where('id', '=', world.ids.harborDiamond)
      .executeTakeFirstOrThrow()
    expect(diamond).deep.equals({
      name: 'Harbor Diamond',
      venue_id: world.ids.harborVenue,
      sizes: ['50/70']
    })
  })

  it('puts Bayside Lot in the registry, claimed by nobody, with only its Main field', async function () {
    const venue = await the()
      .selectFrom('venues')
      .select('name')
      .where('id', '=', world.ids.baysideVenue)
      .executeTakeFirstOrThrow()
    expect(venue.name).equals(names(world.nonce).bayside)
    expect(venue.name).equals(`Bayside Lot ${world.nonce}`)
    const claims = await the()
      .selectFrom('venue_claims')
      .select('id')
      .where('venue_id', '=', world.ids.baysideVenue)
      .execute()
    expect(claims).deep.equals([])
    expect(
      await the()
        .selectFrom('venue_fields')
        .select(['id', 'name', 'sizes', 'deleted_at'])
        .where('venue_id', '=', world.ids.baysideVenue)
        .execute()
    ).deep.equals([
      {
        id: world.ids.baysideField,
        name: 'Main field',
        sizes: [],
        deleted_at: null
      }
    ])
  })

  it('seeds an independent future division and rechecks a concurrent field closure before publishing', async function () {
    const clock = { now: () => new Date('2032-12-31T12:00:00Z') }
    const again = await runAutoSchedulerDivision(
      {
        db: the(),
        mailbox: MAILBOX,
        nonce: makeNonce()
      },
      clock.now()
    )
    expect(again.nonce).not.equals(world.nonce)
    for (const [name, id] of Object.entries(again.ids))
      expect(id, name).not.equals(world.ids[name])
    expect(again.accounts.setupAdmin.email).not.equals(
      world.accounts.setupAdmin.email
    )
    const actor = {
      userId: again.accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const preview = await preparePracticePreview(
      the(),
      actor,
      again.ids.practiceLeague,
      [again.ids.practiceDivision],
      clock
    )
    const result = buildPractices(preview.input)
    expect(result.practices.length).greaterThan(0)
    const first = result.practices[0]
    expect(Date.parse(first.startAt)).greaterThan(clock.now().getTime())
    await completePracticePreview(the(), actor, preview.id, result, clock)
    const pool = new Pool({ connectionString: scratchUrl })
    const writer = await pool.connect()
    try {
      await writer.query('BEGIN')
      const {
        rows: [holder]
      } = await writer.query<{ pid: number }>('select pg_backend_pid() as pid')
      await writer.query(
        'update venue_fields set blackouts=array_append(blackouts, $1::date) where id=$2',
        [gameCalendarDay(first.startAt, 'America/New_York'), first.fieldId]
      )
      const publishing = publishPracticePreview(
        the(),
        actor,
        preview.id,
        clock
      ).then(
        () => null,
        (error: unknown) => error
      )
      // Observe the publisher waiting for this particular writer before releasing the row.
      const deadline = Date.now() + 10000
      for (;;) {
        const blocked = await sql<{
          waiting: boolean
        }>`select exists(select 1 from pg_stat_activity where ${holder.pid} = any(pg_blocking_pids(pid))) as waiting`.execute(
          the()
        )
        if (blocked.rows[0].waiting) break
        if (Date.now() >= deadline)
          throw new Error(
            'The practice publisher did not wait for the field writer'
          )
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      await writer.query('COMMIT')
      expect(await publishing)
        .to.have.nested.property('details.stale')
        .that.includes(first.key)
      const inserted = await the()
        .selectFrom('team_events')
        .select('id')
        .where('practice_preview_id', '=', preview.id)
        .execute()
      expect(inserted).deep.equals([])
    } finally {
      await writer.query('ROLLBACK')
      writer.release()
      await pool.end()
    }
  })

  it('uses the visiting team’s own scheduling roles for preparation and rechecks them at publication', async () => {
    const database = the()
    const { accounts, ids } = world
    const teamId = ids.practiceTeamVisitors
    const actor = {
      userId: accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const on = practiceCalendar(world.practiceStartsOn!)
    const clock = { now: () => new Date(on('2027-02-25T12:00:00Z')) }
    const prepare = async (): Promise<PracticePreparation> =>
      await preparePracticePreview(
        database,
        actor,
        ids.practiceLeague,
        [ids.practiceDivision],
        clock
      )
    const first = await prepare()
    expect(first.input.divisions[0].teamIds).includes(ids.practiceTeamOwls)
    expect(first.input.divisions[0].teamIds).not.includes(teamId)

    const grant = makeId('scopeRole')
    await database
      .insertInto('scope_roles')
      .values({
        id: grant,
        user_id: actor.userId,
        scope_type: 'team',
        scope_id: teamId,
        role: 'assistant',
        granted_by: accounts.outsideAdmin.userId
      })
      .execute()
    const second = await prepare()
    const result = buildPractices(second.input)
    const visitor = result.practices.find(p => p.teamId === teamId)
    assert(visitor != null)
    const open = await completePracticePreview(
      database,
      actor,
      second.id,
      result,
      clock
    )
    await database.deleteFrom('scope_roles').where('id', '=', grant).execute()
    await assert.rejects(
      publishPracticePreview(database, actor, open.id, clock),
      {
        code: 'conflict'
      }
    )
    const written = await database
      .selectFrom('team_events')
      .select('id')
      .where('practice_preview_id', '=', open.id)
      .execute()
    expect(written).deep.equals([])
  })

  it('rejects a newly occupied practice without partial inserts, then publishes the same preview only once', async () => {
    const on = practiceCalendar(world.practiceStartsOn!)
    const database = the()
    const actor = {
      userId: world.accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const clock = { now: () => new Date(on('2027-02-25T12:00:00Z')) }
    const prepared = await preparePracticePreview(
      database,
      actor,
      world.ids.practiceLeague,
      [world.ids.practiceDivision],
      clock
    )
    const result = buildPractices(prepared.input)
    expect(result.practices.length).greaterThan(1)
    const open = await completePracticePreview(
      database,
      actor,
      prepared.id,
      result,
      clock
    )
    const proposed = open.practices[0]
    const blocker = makeId('teamEvent')
    await database
      .insertInto('team_events')
      .values({
        id: blocker,
        team_id: proposed.teamId,
        field_id: proposed.fieldId,
        event_type: 'practice',
        title: 'Newly booked practice',
        timezone: 'UTC',
        start_at: new Date(proposed.startAt),
        end_at: new Date(proposed.endAt)
      })
      .execute()
    const stored = database
      .selectFrom('team_events')
      .select('id')
      .where('practice_preview_id', '=', open.id)
    const zone = prepared.input.divisions[0].timezone
    const localDate = gameCalendarDay(proposed.startAt, zone)
    const late = wallInstant(localDate, '23:30', zone)
    expect(gameCalendarDay(new Date(late).toISOString(), 'UTC')).not.equals(
      localDate
    )
    expect(late).greaterThan(Date.parse(proposed.endAt))
    // Both an overlapping event and a later practice on the same division day bar publication.
    for (const start of [Date.parse(proposed.startAt), late]) {
      await database
        .updateTable('team_events')
        .set({
          start_at: new Date(start),
          end_at: new Date(start + 15 * 60_000)
        })
        .where('id', '=', blocker)
        .execute()
      await assert.rejects(
        publishPracticePreview(database, actor, open.id, clock),
        (error: unknown) => {
          assert.ok(
            error instanceof Error &&
              'code' in error &&
              error.code === 'conflict' &&
              'details' in error
          )
          expect(error.details)
            .to.have.property('stale')
            .that.includes(proposed.key)
          return true
        }
      )
      expect(await stored.execute()).deep.equals([])
    }
    await database.deleteFrom('team_events').where('id', '=', blocker).execute()
    const published = await Promise.all([
      publishPracticePreview(database, actor, open.id, clock),
      publishPracticePreview(database, actor, open.id, clock)
    ])
    expect(published.map(view => view.status)).deep.equals([
      'published',
      'published'
    ])
    expect(await stored.execute()).length(result.practices.length)
    const next = await preparePracticePreview(
      database,
      actor,
      world.ids.practiceLeague,
      [world.ids.practiceDivision],
      clock
    )
    expect(buildPractices(next.input).practices).to.deep.equal([])
  })

  it('clears scoped and manual practices by local day, preserving another division’s practices for the same team', async () => {
    const on = practiceCalendar(world.practiceStartsOn!)
    const db = the()
    const actor = {
      userId: world.accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const clock = { now: () => new Date(on('2027-02-25T12:00:00Z')) }
    const selected = world.ids.practiceDivision
    const other = world.ids.practicePlayoffs
    const team = world.ids.practiceTeamOwls
    const outside = world.ids.baseTeamOwls
    const choice = {
      divisionIds: [selected],
      games: false,
      practices: true,
      from: on('2027-09-03'),
      until: on('2027-09-03')
    }
    const add = (
      name: string,
      teamId: string,
      divisionId: string | null,
      start: string
    ): Insertable<Database['team_events']> => ({
      id: makeId('teamEvent'),
      title: name,
      event_type: 'practice' as const,
      team_id: teamId,
      division_id: divisionId,
      timezone: 'America/New_York',
      start_at: new Date(start),
      end_at: new Date(Date.parse(start) + 3600000)
    })
    const onDay = on('2027-09-04T01:00:00Z')
    const selectedPractice = add('Selected division', team, selected, onDay)
    const manual = add('Manual', team, null, onDay)
    const others = [
      add('Other division', team, other, onDay),
      add('Other team', outside, null, onDay),
      add('Next local day', team, selected, on('2027-09-04T05:00:00Z'))
    ]
    const entries = [selectedPractice, manual, ...others]
    await db.insertInto('team_events').values(entries).execute()
    const remaining = async (): Promise<string[]> =>
      (
        await db
          .selectFrom('team_events')
          .select('id')
          .where(
            'id',
            'in',
            entries.map(r => r.id)
          )
          .execute()
      )
        .map(r => r.id)
        .sort()
    const expected = {
      games: { cleared: 0, kept: 0 },
      practices: { deleted: 2 }
    }
    const review = async (): Promise<ClearReview> =>
      await clearSchedule(
        db,
        actor,
        world.ids.practiceLeague,
        choice,
        undefined,
        clock
      )
    const confirm = async (token: string): Promise<ClearReview> =>
      await clearSchedule(
        db,
        actor,
        world.ids.practiceLeague,
        choice,
        token,
        clock
      )
    const first = await review()
    expect(first).deep.includes(expected)
    expect(await remaining()).deep.equals(entries.map(r => r.id).sort())

    const additional = add('Newly published practice', team, selected, onDay)
    await db.insertInto('team_events').values(additional).execute()
    entries.push(additional)
    await assert.rejects(confirm(first.reviewToken), { code: 'conflict' })
    expect(await remaining()).deep.equals(entries.map(r => r.id).sort())
    const second = await review()
    expect(second.practices.deleted).equals(3)
    expect(await confirm(second.reviewToken)).deep.equals(second)
    expect(await remaining()).deep.equals(others.map(r => r.id).sort())
    await assert.rejects(confirm(second.reviewToken), { code: 'conflict' })
    expect((await review()).practices.deleted).equals(0)
  })

  it('marks only the changed division of a mixed clearing and preserves both timestamps on a retry', async () => {
    const on = practiceCalendar(world.practiceStartsOn!)
    const db = the()
    const actor = {
      userId: world.accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const division = world.ids.practiceDivision
    const other = world.ids.practicePlayoffs
    const stamp = async (
      id: string
    ): Promise<{ changed_at: Date | null; sent_at: Date | null } | undefined> =>
      await db
        .selectFrom('division_schedule_sends')
        .select(['changed_at', 'sent_at'])
        .where('division_id', '=', id)
        .executeTakeFirst()
    const unchanged = await stamp(other)
    await db
      .insertInto('team_events')
      .values({
        id: makeId('teamEvent'),
        title: 'Regular division only',
        team_id: world.ids.practiceTeamHawks,
        division_id: division,
        event_type: 'practice',
        start_at: new Date(on('2027-09-25T14:00:00Z')),
        end_at: new Date(on('2027-09-25T15:00:00Z')),
        timezone: 'UTC'
      })
      .execute()
    const choice = {
      divisionIds: [division, other],
      from: on('2027-09-25'),
      until: on('2027-09-25'),
      games: false,
      practices: true
    }
    const clock = { now: () => new Date(on('2027-07-30T12:00:00Z')) }
    const run = async (at: typeof clock): Promise<ClearReview> => {
      const review = await clearSchedule(
        db,
        actor,
        world.ids.practiceLeague,
        choice,
        undefined,
        at
      )
      return await clearSchedule(
        db,
        actor,
        world.ids.practiceLeague,
        choice,
        review.reviewToken,
        at
      )
    }
    expect((await run(clock)).practices.deleted).equals(1)
    const after = await stamp(division)
    expect(after?.changed_at).deep.equals(clock.now())
    expect(await stamp(other)).deep.equals(unchanged)
    expect(
      (await run({ now: () => new Date(on('2027-08-01T12:00:00Z')) })).practices
        .deleted
    ).equals(0)
    expect(await stamp(division)).deep.equals(after)
    expect(await stamp(other)).deep.equals(unchanged)
  })

  it('refuses through the script guard unless testSettings is true', async function () {
    const saved = serverConfig.testSettings
    serverConfig.testSettings = false
    try {
      let message = ''
      try {
        await runFixture({ world: WORLD, mailbox: MAILBOX })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).includes('testSettings')
    } finally {
      serverConfig.testSettings = saved
    }
  })
})
