import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration156GamesImportedFrom as migration } from './156gamesImportedFrom'
import { migrations } from './index'

/**
 * Games imported before import API v1 are marked as the GameChanger
 * importer's: a game whose plays are all `external` gets its GameChanger
 * event id, its play count and its rows' latest write; a game a TeamStation
 * scorer has touched, and a game with no plays, are left unmarked.
 */
describe('156: the games imported before import v1', function () {
  this.timeout(120000)
  const name = `teamstation_imported_from_${process.pid}_${Date.now()}`
  const through = migrations.findIndex(m => m.name === migration.name)
  let admin: Pool | undefined
  let pool: Pool | undefined

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }

  /** A game between the two teams, its plays stored with these sources. */
  const game = async (
    id: string,
    plays: Array<{ source: string; updatedAt: string }>
  ): Promise<void> => {
    await live().query(
      `insert into games (id, home_team_id, away_team_id, start_at, status)
       values ($1, 'tem_home', 'tem_away', now(), 'final')`,
      [id]
    )
    for (const [index, play] of plays.entries())
      await live().query(
        `insert into events (id, "gameId", gumbo, source, "createdAt", "updatedAt")
         values ($1, $2, $3, $4, $5, $5)`,
        [
          `evt_${id}_${index}`,
          id,
          JSON.stringify({
            about: { atBatIndex: index, inning: 1, halfInning: 'top' },
            result: { eventType: 'single', awayScore: 0, homeScore: 0 },
            count: { outs: 0 }
          }),
          play.source,
          play.updatedAt
        ]
      )
  }

  const importedFrom = async (id: string): Promise<unknown> =>
    (
      await live().query<{ imported_from: unknown }>(
        'select imported_from from games where id = $1',
        [id]
      )
    ).rows[0].imported_from

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    // Every migration before this one, so the rows go in as they stood.
    await createMigratedDatabase(admin, name, migrations.slice(0, through))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await live().query(
      `insert into teams (id, name) values ('tem_home', 'Hosts'), ('tem_away', 'Visitors')`
    )
    await game('gam_imported', [
      { source: 'external', updatedAt: '2026-05-01T18:00:00Z' },
      { source: 'external', updatedAt: '2026-05-01T18:20:00Z' },
      { source: 'external', updatedAt: '2026-05-01T18:10:00Z' }
    ])
    await live().query(
      `insert into external_ids (id, entity_type, entity_id, system, kind, external_id)
       values
         ('ext_event', 'game', 'gam_imported', 'gamechanger', 'teamEvent', 'gc-event-7'),
         ('ext_other', 'game', 'gam_imported', 'gamechanger', 'game', 'gc-game-7'),
         ('ext_team', 'team', 'tem_home', 'gamechanger', 'teamEvent', 'gc-team-7')`
    )
    // An outside game with no event id of its own.
    await game('gam_unlinked', [
      { source: 'external', updatedAt: '2026-05-02T18:00:00Z' }
    ])
    // Corrected by a TeamStation scorer since: not the importer's any more.
    await game('gam_corrected', [
      { source: 'external', updatedAt: '2026-05-03T18:00:00Z' },
      { source: 'teamstation', updatedAt: '2026-05-03T19:00:00Z' }
    ])
    await game('gam_scored', [
      { source: 'teamstation', updatedAt: '2026-05-04T18:00:00Z' }
    ])
    await game('gam_empty', [])
    const applied = await migrateUp(live(), migrations.slice(0, through + 1))
    expect(applied.applied).deep.equals([migration.name])
  })

  after(async function () {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it("marks a game of external plays alone with its GameChanger event id, its play count and its rows' latest write", async function () {
    const marked = (await importedFrom('gam_imported')) as Record<
      string,
      unknown
    >
    expect(marked).to.have.keys(
      'system',
      'eventId',
      'plays',
      'writtenAt',
      'mutation',
      'lineups'
    )
    expect(marked).to.include({
      system: 'gamechanger',
      eventId: 'gc-event-7',
      plays: 3,
      mutation: null,
      lineups: null
    })
    expect(new Date(marked.writtenAt as string).toISOString()).equals(
      '2026-05-01T18:20:00.000Z'
    )
    // With no event id, it is still the importer's.
    const unlinked = (await importedFrom('gam_unlinked')) as Record<
      string,
      unknown
    >
    expect(unlinked).to.include({
      system: 'gamechanger',
      eventId: null,
      plays: 1
    })
    expect(new Date(unlinked.writtenAt as string).toISOString()).equals(
      '2026-05-02T18:00:00.000Z'
    )
  })

  it('leaves a game with a TeamStation play, and a game with no plays, unmarked', async function () {
    expect(await importedFrom('gam_corrected')).equals(null)
    expect(await importedFrom('gam_scored')).equals(null)
    expect(await importedFrom('gam_empty')).equals(null)
  })
})
