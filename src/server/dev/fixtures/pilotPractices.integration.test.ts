import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { addDays, daysBetween } from '../../../common/calendarDates'
import { weekdayOf } from '../../../common/fieldAvailability'
import { asPracticeSettings } from '../../../common/practiceSettings'
import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { preparePracticePreview } from '../../autoScheduler/practices'
import { preparePreview } from '../../autoScheduler/previews'
import { type Database, makeDatabase } from '../../db/database'
import { realClock } from '../../groups/requests'
import { scheduleSetup } from '../../scheduler/setup'
import {
  DIVISIONS,
  OWNER_SATURDAYS,
  runPilotPractices,
  TEAMS_PER_DIVISION,
  WEEKS
} from './pilotPractices'
import { FIELD_HOURS, TIMEZONE } from './runLeagues'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_pilot_practices_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

/** The local date and time of an instant in the world's zone. */
function local(at: Date): { date: string; time: string; weekday: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
      .formatToParts(at)
      .map(part => [part.type, part.value])
  )
  const date = `${parts.year}-${parts.month}-${parts.day}`
  return {
    date,
    time: `${parts.hour}:${parts.minute}`,
    weekday: weekdayOf(date)
  }
}

describe('pilot-practices world', function () {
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

  it('seeds 960 wanted practices, 240 games to place and the owner’s bookings', async () => {
    const manifest = await runPilotPractices({
      db: the(),
      mailbox: MAILBOX,
      nonce: 'cccc3333'
    })
    const { ids } = manifest
    const startsOn = manifest.practiceStartsOn!
    const endsOn = addDays(startsOn, WEEKS * 7 - 1)
    const fields = [ids.f1, ids.f2, ids.lent1, ids.lent2]

    // Practices: every team's wanted practices over every window.
    const practiceRows = await the()
      .selectFrom('division_practice_settings')
      .selectAll()
      .where(
        'division_id',
        'in',
        DIVISIONS.map(name => ids[name])
      )
      .execute()
    expect(practiceRows).length(DIVISIONS.length)
    let wanted = 0
    for (const row of practiceRows) {
      const settings = asPracticeSettings({
        fieldIds: row.field_ids,
        blocks: row.blocks
      })
      expect(settings.fieldIds).deep.equals(fields)
      expect(settings.blocks).length(1)
      const [block] = settings.blocks
      expect(block).deep.includes({
        practiceMinutes: 60,
        sameSlot: false,
        shareTeams: 1
      })
      expect(block.from).equals(startsOn)
      expect(block.until).equals(endsOn)
      expect(block.hours).deep.equals(
        [1, 2, 3, 4, 5].map(weekday => ({
          weekday,
          start: '17:00',
          end: '21:00'
        }))
      )
      const teams = await the()
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', '=', row.division_id)
        .where('active', '=', true)
        .execute()
      expect(teams).length(TEAMS_PER_DIVISION)
      const weeks = (daysBetween(block.from, block.until) + 1) / 7
      wanted +=
        teams.length * weeks * (block.weekdayPractices + block.weekendPractices)
    }
    expect(wanted).equals(960)

    // Games: the five divisions' settings and the games they ask for.
    const setup = await scheduleSetup(the(), ids.league)
    expect(setup.divisionIds).deep.equals(DIVISIONS.map(name => ids[name]))
    expect([...setup.fieldIds].sort()).deep.equals([...fields].sort())
    expect([...setup.addedFieldIds].sort()).deep.equals(
      [ids.lent1, ids.lent2].sort()
    )
    let gamesToPlace = 0
    for (const name of DIVISIONS) {
      const division = setup.divisions.find(row => row.id === ids[name])!
      expect(division.participants).equals(TEAMS_PER_DIVISION)
      const { settings } = division
      expect(settings.regularGames).equals(12)
      expect(settings.fieldSize).equals('46/60')
      expect(settings.gameMinutes).equals(90)
      expect(settings.bufferMinutes).equals(15)
      expect(settings.windows).deep.equals([
        {
          from: startsOn,
          until: endsOn,
          hours: [{ weekday: 6, start: '09:00', end: '17:00' }]
        }
      ])
      expect(settings.fieldIds).deep.equals(fields)
      gamesToPlace += Math.ceil(
        (division.participants * settings.regularGames) / 2
      )
    }
    expect(gamesToPlace).equals(240)
    // Each build's time limit is sized to them: 30 s, and half a second a
    // game or a quarter of a second a practice.
    const admin = {
      userId: manifest.accounts.admin.userId,
      isAdmin: false,
      scopes: []
    }
    const preparedGames = await preparePreview(
      the(),
      admin,
      ids.league,
      { mode: 'full' },
      realClock
    )
    expect(preparedGames.solverLimitMs).equals(150_000)
    const preparedPractices = await preparePracticePreview(
      the(),
      admin,
      ids.league,
      setup.divisionIds
    )
    expect(preparedPractices.input.solverLimitMs).equals(270_000)
    for (const field of fields) {
      const listed = setup.fields.find(row => row.id === field)!
      expect(listed.sizes).deep.equals(['46/60'])
    }
    const owned = setup.fields.filter(row => row.ours).map(row => row.id)
    expect(owned.sort()).deep.equals([ids.f1, ids.f2].sort())

    // Pilot League's own times on all four fields.
    const times = await the()
      .selectFrom('league_field_windows')
      .select(['field_id', 'windows'])
      .where('league_id', '=', ids.league)
      .execute()
    expect(times.map(row => row.field_id).sort()).deep.equals(
      [...fields].sort()
    )
    for (const row of times)
      expect(row.windows).deep.equals([
        { from: '0001-01-01', hours: FIELD_HOURS }
      ])

    // Westside Owners owns Lent Park and books Lent2.
    const claims = await the()
      .selectFrom('venue_claims')
      .select(['league_id', 'status'])
      .where('venue_id', '=', ids.lentVenue)
      .execute()
    expect(claims).deep.equals([
      { league_id: ids.ownersLeague, status: 'approved' }
    ])
    const games = await the()
      .selectFrom('games')
      .select(['start_at', 'end_at', 'field_id', 'division_id'])
      .where('field_id', '=', ids.lent2)
      .execute()
    expect(games).length(OWNER_SATURDAYS * 4)
    const saturdays = new Set<string>()
    for (const game of games) {
      expect(game.division_id).equals(ids.ownersDivision)
      const start = local(game.start_at)
      expect(start.weekday).equals(6)
      expect(
        start.time >= '09:00' && local(game.end_at!).time <= '17:00'
      ).equals(true)
      saturdays.add(start.date)
    }
    expect([...saturdays].sort()).deep.equals(
      Array.from({ length: OWNER_SATURDAYS }, (_, week) =>
        addDays(startsOn, week * 7 + 5)
      )
    )
    const practices = await the()
      .selectFrom('team_events')
      .select(['start_at', 'end_at', 'division_id', 'event_type'])
      .where('field_id', '=', ids.lent2)
      .execute()
    expect(practices).length(WEEKS * 2)
    for (const practice of practices) {
      expect(practice.division_id).equals(ids.ownersDivision)
      expect(practice.event_type).equals('practice')
      const start = local(practice.start_at)
      expect([2, 4]).includes(start.weekday)
      expect(start.time).equals('17:00')
      expect(local(practice.end_at!).time).equals('19:00')
    }
  })
})
