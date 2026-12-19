import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import type { MediaContext } from '../../media/mediaContext'
import { venueDetail, type VenueServices } from '../../venues/venues'
import { type FixtureManifest, makeNonce } from './accounts'
import { refuseRealAddresses } from './baseline'
import { MAP_VENUE_FIELD_PIN, MAP_VENUE_POINT, runMapVenue } from './mapVenue'

const MAILBOX = 'testmailbox@example.test'
/** The park and its field have no pictures, so nothing reads the media settings. */
const NO_MEDIA = {} as unknown as MediaContext
const scratchName = `teamstation_map_venue_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('map-venue world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    adminPool = new Pool({ connectionString: testDatabaseUrl })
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

  it('gives the owner a claimed park with a pinned field and a game there with its point, twice over, on test addresses only', async function () {
    const worlds: FixtureManifest[] = [
      await runMapVenue({ db: the(), mailbox: MAILBOX, nonce: makeNonce() }),
      await runMapVenue({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })
    ]
    for (const world of worlds) {
      expect(world.world).equals('map-venue')
      const { owner } = world.accounts
      expect(owner.email).matches(/^testmailbox\+map-venue-owner-/)

      const venue = await the()
        .selectFrom('venues')
        .selectAll()
        .where('id', '=', world.ids.venue)
        .executeTakeFirstOrThrow()
      expect(venue.name).equals('Demo Park')
      expect([venue.latitude, venue.longitude]).deep.equals([
        MAP_VENUE_POINT.latitude,
        MAP_VENUE_POINT.longitude
      ])

      const claim = await the()
        .selectFrom('venue_claims')
        .selectAll()
        .where('venue_id', '=', world.ids.venue)
        .executeTakeFirstOrThrow()
      expect(claim.league_id).equals(world.ids.league)
      expect(claim.status).equals('approved')

      const field = await the()
        .selectFrom('venue_fields')
        .selectAll()
        .where('id', '=', world.ids.field)
        .executeTakeFirstOrThrow()
      expect(field.venue_id).equals(world.ids.venue)
      expect(field.name).equals('Field 1')
      expect([field.pin_latitude, field.pin_longitude]).deep.equals([
        MAP_VENUE_FIELD_PIN.latitude,
        MAP_VENUE_FIELD_PIN.longitude
      ])

      const game = await the()
        .selectFrom('games')
        .selectAll()
        .where('id', '=', world.ids.game)
        .executeTakeFirstOrThrow()
      expect(game.division_id).equals(world.ids.division)
      expect([game.home_team_id, game.away_team_id]).deep.equals([
        world.ids.homeTeam,
        world.ids.awayTeam
      ])
      expect(game.venue).equals('Demo Park')
      expect(game.address).equals('1 Demo Way, Demo City')
      expect([game.latitude, game.longitude]).deep.equals([
        MAP_VENUE_POINT.latitude,
        MAP_VENUE_POINT.longitude
      ])

      // The owner administers the league that owns the park.
      const services: VenueServices = {
        media: NO_MEDIA,
        map: { tileUrl: '' }
      }
      const detail = await venueDetail(
        the(),
        { userId: owner.userId, isAdmin: false, scopes: [] },
        world.ids.venue,
        services
      )
      expect(detail.rights.canEdit).equals(true)
    }

    const [first, second] = worlds
    expect(second.accounts.owner.userId).not.equals(first.accounts.owner.userId)
    for (const id of ['league', 'division', 'homeTeam', 'awayTeam', 'venue'])
      expect(second.ids[id], id).not.equals(first.ids[id])

    expect(await refuseRealAddresses(the(), MAILBOX)).to.be.an('array')
  })
})
