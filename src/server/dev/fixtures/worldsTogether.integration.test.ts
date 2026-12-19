import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import { type FixtureManifest, makeNonce, type WorldContext } from './accounts'
import { runAutoSchedulerDivision } from './autoSchedulerDivision'
import { WORLDS } from './cli'
import { runConversation } from './conversation'
import { runDivisionRefinements } from './divisionRefinements'
import { runIdentityFullWidth } from './identityFullWidth'
import { runScoringField } from './scoringField'
import { runSettingsLeague } from './settingsLeague'
import { runUmpireLeaderboard } from './umpireLeaderboard'
import { runUmpireLeague } from './umpireLeague'
import { runUserIds } from './userIds'

/**
 * The account, schedule, umpires and assistant specs seed these worlds on one
 * stack, side by side and over and over, each under its own nonce. Seeding
 * every one of them twice into one database proves no two clash on a name or
 * an id.
 */

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_worlds_together_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

/**
 * The worlds these categories add, by the names lane 0 registers, and the
 * full-width identity row's.
 */
const NEW_WORLDS: Record<
  string,
  (context: WorldContext) => Promise<FixtureManifest>
> = {
  'umpire-league': runUmpireLeague,
  'umpire-leaderboard': runUmpireLeaderboard,
  'auto-scheduler-division': runAutoSchedulerDivision,
  'division-refinements': runDivisionRefinements,
  'settings-league': runSettingsLeague,
  'user-ids': runUserIds,
  'identity-full-width': runIdentityFullWidth
}

/** The existing worlds their specs seed. */
const EXISTING_WORLDS = [
  'team-with-roster',
  'packed-league',
  'packed-league-limit',
  'sponsors',
  'tess'
]

/**
 * The worlds that keep pictures in the stack's Space, seeded here with none:
 * a Space is the stack's, never this test's.
 */
const PICTURE_WORLDS: Record<
  string,
  (context: WorldContext) => Promise<FixtureManifest>
> = {
  conversation: async context =>
    await runConversation(context, { keepPicture: null }),
  'scoring-field': async context =>
    await runScoringField(context, { keepPicture: null })
}

describe('the account, schedule, umpires and assistant worlds together', function () {
  this.timeout(600000)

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
    // A copy of the migrated template, as the repo's other database tests make
    // theirs: the gate runs many integration files at once on one cluster.
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('registers each new world under its name', function () {
    for (const name of [
      ...Object.keys(NEW_WORLDS),
      ...Object.keys(PICTURE_WORLDS)
    ])
      expect(Object.keys(WORLDS), name).includes(name)
  })

  it('seeds every world twice, side by side, without a clash', async function () {
    const seeds: Array<
      [string, (context: WorldContext) => Promise<FixtureManifest>]
    > = [
      ...Object.entries(NEW_WORLDS),
      ...Object.entries(PICTURE_WORLDS),
      ...EXISTING_WORLDS.map(
        name =>
          [name, WORLDS[name]] as [
            string,
            (context: WorldContext) => Promise<FixtureManifest>
          ]
      )
    ]
    const emails = new Set<string>()
    for (const round of [makeNonce(), makeNonce()]) {
      for (const [name, run] of seeds) {
        const manifest = await run({
          db: the(),
          mailbox: MAILBOX,
          nonce: round
        })
        expect(manifest.nonce, name).equals(round)
        expect(Object.keys(manifest.accounts), name).length.above(0)
        for (const account of Object.values(manifest.accounts)) {
          // A person belongs to one world's seed alone.
          expect(emails.has(account.email), `${name} ${account.email}`).equals(
            false
          )
          emails.add(account.email)
        }
      }
    }
  })
})
