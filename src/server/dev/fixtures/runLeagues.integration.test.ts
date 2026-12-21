import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { addDays } from '../../../common/calendarDates'
import { weekdayOf } from '../../../common/fieldAvailability'
import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import { scheduleSetup } from '../../scheduler/setup'
import type { FixtureManifest } from './accounts'
import {
  ADMINISTERED,
  FIELD_HOURS,
  keyOf,
  LEAGUES,
  MAJORS,
  MINORS,
  runRunLeagues,
  windowStartsOn
} from './runLeagues'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_run_leagues_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('run-leagues world', function () {
  this.timeout(240000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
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
    await adminPool.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  /** Everything the world promises, read back from the database. */
  async function expectRunLeagues(
    manifest: FixtureManifest,
    now: Date
  ): Promise<void> {
    const { accounts, ids, nonce } = manifest
    const startsOn = windowStartsOn(now)
    expect(weekdayOf(startsOn)).equals(1)
    const leagues = await the()
      .selectFrom('leagues')
      .select(['id', 'name'])
      .where(
        'id',
        'in',
        LEAGUES.map(league => ids[`${keyOf(league)}League`])
      )
      .execute()
    expect(leagues.map(row => row.name).sort()).deep.equals(
      LEAGUES.map(league => `${league} ${nonce}`).sort()
    )
    const administered = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_id'])
      .where('scope_type', '=', 'league')
      .where('role', '=', 'admin')
      .where(
        'scope_id',
        'in',
        leagues.map(row => row.id)
      )
      .execute()
    const by = (role: string): string[] =>
      administered
        .filter(row => row.user_id === accounts[role].userId)
        .map(row => row.scope_id)
        .sort()
    expect(by('admin')).deep.equals(
      ADMINISTERED.map(league => ids[`${keyOf(league)}League`]).sort()
    )
    expect(by('southsideAdmin')).deep.equals([ids.southsideLeague])

    for (const league of LEAGUES) {
      const key = keyOf(league)
      const seasons = await the()
        .selectFrom('seasons')
        .select(['id', 'starts_on', 'ends_on'])
        .where('league_id', '=', ids[`${key}League`])
        .orderBy('starts_on')
        .execute()
      expect(seasons.map(row => row.id)).deep.equals([
        ids[`${key}PastSeason`],
        ids[`${key}CurrentSeason`]
      ])
      const divisions = await the()
        .selectFrom('divisions')
        .select(['id', 'name', 'season_id'])
        .where('league_id', '=', ids[`${key}League`])
        .execute()
      expect(divisions).length(4)
      for (const season of ['Past', 'Current'])
        for (const name of ['Majors', 'Minors'])
          expect(
            divisions.find(row => row.id === ids[`${key}${season}${name}`])
          ).deep.equals({
            id: ids[`${key}${season}${name}`],
            name,
            season_id: ids[`${key}${season}Season`]
          })
      const fields = await the()
        .selectFrom('venue_fields')
        .select(['id', 'name', 'venue_id', 'sizes'])
        .where('venue_id', '=', ids[`${key}Venue`])
        .orderBy('name')
        .execute()
      expect(fields).deep.equals([
        {
          id: ids[`${key}Field1`],
          name: 'Field 1',
          venue_id: ids[`${key}Venue`],
          sizes: ['46/60', '50/70']
        },
        {
          id: ids[`${key}Field2`],
          name: 'Field 2',
          venue_id: ids[`${key}Venue`],
          sizes: ['46/60', '50/70']
        }
      ])
      const times = await the()
        .selectFrom('league_field_windows')
        .select(['field_id', 'windows'])
        .where('league_id', '=', ids[`${key}League`])
        .execute()
      expect(times.map(row => row.field_id).sort()).deep.equals(
        [ids[`${key}Field1`], ids[`${key}Field2`]].sort()
      )
      for (const row of times)
        expect(row.windows).deep.equals([
          { from: '0001-01-01', hours: FIELD_HOURS }
        ])

      // The setup as the Auto-Scheduler reads it.
      const setup = await scheduleSetup(the(), ids[`${key}League`])
      expect(setup.divisionIds).deep.equals([
        ids[`${key}CurrentMajors`],
        ids[`${key}CurrentMinors`]
      ])
      expect([...setup.fieldIds].sort()).deep.equals(
        [ids[`${key}Field1`], ids[`${key}Field2`]].sort()
      )
      for (const [name, mascots] of [
        ['Majors', MAJORS],
        ['Minors', MINORS]
      ] as const) {
        const current = setup.divisions.find(
          division => division.id === ids[`${key}Current${name}`]
        )!
        const past = setup.divisions.find(
          division => division.id === ids[`${key}Past${name}`]
        )!
        expect(current.participants).equals(mascots.length)
        expect(past.participants).equals(mascots.length)
        expect(current.teams.map(team => team.name).sort()).deep.equals(
          mascots.map(mascot => `${league} ${mascot}`).sort()
        )
        expect(current.saved).equals(true)
        expect(past.saved).equals(false)
        const { settings } = current
        expect(settings.regularGames).equals(8)
        expect(settings.exhibitionGames).equals(0)
        expect(settings.fieldSize).equals('46/60')
        expect(settings.gameMinutes).equals(90)
        expect(settings.bufferMinutes).equals(15)
        expect(settings.startsOn).equals(startsOn)
        expect(settings.endsOn).equals(addDays(startsOn, 55))
        expect(settings.windows).deep.equals([
          {
            from: startsOn,
            until: addDays(startsOn, 55),
            hours: [{ weekday: 6, start: '09:00', end: '17:00' }]
          }
        ])
        expect([...(settings.fieldIds ?? [])].sort()).deep.equals(
          [ids[`${key}Field1`], ids[`${key}Field2`]].sort()
        )
      }

      const games = await the()
        .selectFrom('games')
        .select(['id', 'status', 'start_at', 'field_id'])
        .where('division_id', '=', ids[`${key}CurrentMajors`])
        .execute()
      const published = league === 'Westside' || league === 'Eastside'
      expect(games).length(published ? 4 : 0)
      for (const game of games) {
        expect(game.status).equals('final')
        expect(game.field_id).equals(ids[`${key}Field1`])
        expect(game.start_at.getTime()).lessThan(now.getTime())
      }
    }
  }

  it('seeds twice on one database, each seed its own leagues', async () => {
    const now = new Date()
    const first = await runRunLeagues(
      { db: the(), mailbox: MAILBOX, nonce: 'aaaa1111' },
      now
    )
    const second = await runRunLeagues(
      { db: the(), mailbox: MAILBOX, nonce: 'bbbb2222' },
      now
    )
    await expectRunLeagues(first, now)
    await expectRunLeagues(second, now)
    const shared = Object.values(first.ids).filter(id =>
      Object.values(second.ids).includes(id)
    )
    expect(shared).deep.equals([])
    expect(first.accounts.admin.userId).not.equals(second.accounts.admin.userId)
  })
})
