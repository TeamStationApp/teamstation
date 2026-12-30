import { Kysely, PostgresDialect } from 'kysely'
import type { Pool } from 'pg'

import { addDays } from '../common/calendarDates'
import type { PreviewRun } from '../common/schedulePreviews'
import { buildSchedule, engineResult } from '../common/scheduler/engine'
import { TEAM_TINTS } from '../common/teamTints'
import { migrations } from '../migrate/migrations'
import {
  createMigratedDatabase,
  testDatabaseUrlOf
} from '../migrate/testDatabase'
import type { Actor } from '../server/auth/sessions'
import { preparePreview } from '../server/autoScheduler/previews'
import { type Database, makePool } from '../server/db/database'
import { NODE_SETTINGS } from '../server/dev/fixtures/nodeSettings'
import {
  keyOf,
  runRunLeagues,
  windowStartsOn
} from '../server/dev/fixtures/runLeagues'

/** The day every world is built on, and what its clock says. */
const NOW = new Date('2027-03-01T08:00:00Z')

/** A run of several leagues, built and waiting to be published. */
export interface LeagueRunWorld {
  /** An administrator of every league of the run. */
  actor: Actor
  clock: { now: () => Date }
  /** The `run-leagues` world's ids, by name (`westsideCurrentMajors`). */
  ids: Record<string, string>
  /** The first Saturday its games may be on. */
  saturday: string
  previewId: string
  result: ReturnType<typeof engineResult>
}

/** A connection to a scratch database; `log` hears each of its queries. */
export function openRun(name: string, log?: () => void): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: makePool(testDatabaseUrlOf(name)) }),
    ...(log != null && { log })
  })
}

/**
 * Makes the database `name` and builds in it one schedule for `leagues`,
 * Westside first, with every league's Majors in one group: each team plays
 * `games`, and a Majors team `interleague` of them against the other
 * leagues', one number for all or one for each league. The preview is prepared
 * and solved, and left for the caller to complete, so copies of the database
 * can each publish it.
 */
export async function leagueRunWorld(
  admin: Pool,
  name: string,
  {
    leagues,
    games = 4,
    interleague = 2,
    exhibition = false,
    countInBoth = true,
    arrange
  }: {
    leagues: Array<'Westside' | 'Eastside' | 'Northside'>
    games?: number
    interleague?: number | number[]
    exhibition?: boolean
    countInBoth?: boolean
    /** Changes the world before its schedule is built. */
    arrange?: (
      db: Kysely<Database>,
      ids: Record<string, string>
    ) => Promise<void>
  }
): Promise<LeagueRunWorld> {
  await createMigratedDatabase(admin, name, migrations)
  const db = openRun(name)
  const clock = { now: () => NOW }
  try {
    for (const [key, value] of Object.entries(NODE_SETTINGS))
      await db
        .insertInto('system_settings')
        .values({ key, value: value as never })
        .onConflict(oc =>
          oc.column('key').doUpdateSet({ value: value as never })
        )
        .execute()
    const { accounts, ids } = await runRunLeagues(
      { db, mailbox: 'testmailbox@example.test', nonce: 'a1b2c3d4' },
      NOW
    )
    await db
      .updateTable('division_schedule_settings')
      .set({ regular_games: games })
      .execute()
    await arrange?.(db, ids)
    const actor = {
      userId: accounts.admin.userId,
      isAdmin: false,
      scopes: []
    }
    const run: PreviewRun = {
      leagues: leagues.map(league => ({
        leagueId: ids[`${keyOf(league)}League`],
        seasonId: ids[`${keyOf(league)}CurrentSeason`],
        divisionIds: [
          ids[`${keyOf(league)}CurrentMajors`],
          ids[`${keyOf(league)}CurrentMinors`]
        ]
      })),
      groups: [
        {
          id: 'grp_majors',
          name: 'Majors',
          tint: TEAM_TINTS[0],
          divisionIds: leagues.map(
            league => ids[`${keyOf(league)}CurrentMajors`]
          ),
          interleagueGames: Object.fromEntries(
            leagues.map((league, index) => [
              ids[`${keyOf(league)}CurrentMajors`],
              typeof interleague === 'number' ? interleague : interleague[index]
            ])
          ),
          exhibition
        }
      ],
      countInBoth
    }
    const prepared = await preparePreview(
      db,
      actor,
      ids[`${keyOf(leagues[0])}League`],
      { mode: 'full', existing: 'workAround', run },
      clock
    )
    return {
      actor,
      clock,
      ids,
      saturday: addDays(windowStartsOn(NOW), 5),
      previewId: prepared.id,
      result: engineResult(await buildSchedule({ input: prepared.input }))
    }
  } finally {
    await db.destroy()
  }
}
