import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { buildPractices } from '../../common/practiceScheduler/buildPractices'
import type { PracticeResult } from '../../common/practiceScheduler/types'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../migrate/testDatabase'
import { type Database, makeDatabase } from '../db/database'
import { type FixtureManifest, makeNonce } from '../dev/fixtures/accounts'
import { runAutoSchedulerSeason } from '../dev/fixtures/autoSchedulerSeason'
import {
  practiceCalendar,
  practiceStartsOn
} from '../dev/fixtures/practiceCalendar'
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

describe('practices shared by the teams of a season', function () {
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
    world = await runAutoSchedulerSeason({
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
    const season = ids.practicePlayoffs
    const field = ids.practiceNorth
    const actor = {
      userId: world.accounts.practiceAdmin.userId,
      isAdmin: false,
      scopes: []
    }
    const on = practiceCalendar(practiceStartsOn(new Date()))
    // Three Monday slots, 4:00 to 5:30 PM, on one field, each held by up to
    // three of the season's teams.
    await the()
      .updateTable('season_practice_settings')
      .set({
        field_ids: [field],
        blocks: JSON.stringify([
          {
            from: on('2027-03-01'),
            until: on('2027-03-21'),
            hours: [{ weekday: 1, start: '16:00', end: '17:30' }],
            weekdayPractices: 1,
            weekendPractices: 0
          }
        ]),
        blackouts: [],
        share_teams: 2
      })
      .where('season_id', '=', season)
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
    /** Builds the season as the device does, and publishes its preview. */
    const build = async (): Promise<{
      result: PracticeResult
      joined: Record<string, string[]>
    }> => {
      const preview = await preparePracticePreview(
        the(),
        actor,
        ids.practiceLeague,
        [season]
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
      await sendSchedules(the(), actor, ids.practiceLeague, [season])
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
        .where('season_id', '=', season)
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
      .where('season_id', '=', season)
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
})
