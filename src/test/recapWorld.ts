import { type Kysely, type Selectable, sql } from 'kysely'
import { Client } from 'pg'

import { asPostEventsBody, type GumboPlay } from '../common/gumboPlay'
import { withoutNames } from '../common/scoring/storedNames'
import type {
  Database,
  GameRecapsTable,
  GamesTable
} from '../server/db/database'
import { postGamePlays } from '../server/events/postPlays'
import { GAME_CHANGES_CHANNEL } from '../server/socket/gameChanges'
import { fixtureUserId, insertFixtureUsers } from './insertFixtureUsers'
import { AWAY_PLAYERS, HOME_PLAYERS, REPLAY_TEAMS } from './replayGameFixture'
import { databaseUrlOf } from './screenScopeNotices'

/** What a finished recap would hold, for a row a test settles itself. */
export const DOCUMENT = {
  headline: 'Pines Walk It Off',
  dateLine: 'April 18, 2026',
  paragraphs: [
    [{ text: 'The Pines won.', kind: 'summary' as const, plays: [] }]
  ]
}

export type RecapRow = Selectable<GameRecapsTable> & {
  /** Seconds until it is due; negative once it is. */
  dueIn: number
}

export interface RecapWorld {
  addGame: (
    id: string,
    values?: Partial<Selectable<GamesTable>>
  ) => Promise<void>
  /** Posts plays as the scoring screen does, unless told otherwise. */
  post: (
    gameId: string,
    plays: GumboPlay[],
    options?: {
      system?: string
      live?: boolean
      recap?: 'queue' | 'forget'
      remove?: number[]
      replaceFinal?: boolean
    }
  ) => Promise<void>
  row: (gameId: string) => Promise<RecapRow | undefined>
  /** Puts the game's row in a settled state, as a worker leaves one. */
  settle: (
    gameId: string,
    to: 'ready' | { failure: 'game' | 'outside'; dueIn?: number }
  ) => Promise<void>
  /** The games whose `recap` notice was sent since the last call, in order. */
  heard: () => Promise<string[]>
  close: () => Promise<void>
}

/**
 * The replay fixture's teams and players in `db`, games between them scored
 * by real posts, and an ear on the game channel.
 */
export async function recapWorld(db: Kysely<Database>): Promise<RecapWorld> {
  await db.insertInto('teams').values(Object.values(REPLAY_TEAMS)).execute()
  await insertFixtureUsers(
    db,
    [...AWAY_PLAYERS, ...HOME_PLAYERS].map(({ gumboId, first, last }) => ({
      id: gumboId,
      display_name: `${first} ${last}`,
      first_name: first,
      last_name: last
    }))
  )
  await db
    .insertInto('memberships')
    .values(
      (['away', 'home'] as const).flatMap(side =>
        (side === 'away' ? AWAY_PLAYERS : HOME_PLAYERS).map(({ gumboId }) => ({
          id: `mem_recap_${gumboId}`,
          user_id: fixtureUserId(gumboId),
          team_id: REPLAY_TEAMS[side].id,
          role: 'member',
          is_player: true
        }))
      )
    )
    .execute()

  const client = new Client({ connectionString: await databaseUrlOf(db) })
  await client.connect()
  const notices: Array<{ game?: string; kind: string }> = []
  client.on('notification', ({ payload }) => {
    notices.push(JSON.parse(payload!) as { game?: string; kind: string })
  })
  await client.query(`listen ${GAME_CHANGES_CHANNEL}`)

  return {
    addGame: async (id, values = {}) => {
      await db
        .insertInto('games')
        .values({
          id,
          home_team_id: REPLAY_TEAMS.home.id,
          away_team_id: REPLAY_TEAMS.away.id,
          start_at: new Date('2026-04-18T18:00:00Z'),
          ...(values as object)
        })
        .execute()
    },
    post: async (gameId, plays, options = {}) => {
      const { system = 'teamstation', live = system === 'teamstation' } =
        options
      await postGamePlays(
        db,
        gameId,
        asPostEventsBody({
          plays: plays.map(play => withoutNames(play)),
          ...(live ? { mode: 'live', currentPlay: null } : {}),
          ...(options.remove == null ? {} : { remove: options.remove }),
          source: { system }
        }),
        undefined,
        undefined,
        {
          answer: 'all',
          replaceFinal: options.replaceFinal,
          recap:
            options.recap ??
            (live && system === 'teamstation' ? 'queue' : 'forget')
        }
      )
    },
    row: async gameId =>
      await db
        .selectFrom('game_recaps')
        .selectAll()
        .select(
          sql<number>`extract(epoch from available_at - now())::float8`.as(
            'dueIn'
          )
        )
        .where('game_id', '=', gameId)
        .executeTakeFirst(),
    settle: async (gameId, to) => {
      const dueIn = to === 'ready' ? 0 : (to.dueIn ?? 600)
      await db
        .updateTable('game_recaps')
        .set({
          ...(to === 'ready'
            ? {
                status: 'ready' as const,
                document: JSON.stringify(DOCUMENT),
                context_version: 'version',
                names_scope: JSON.stringify({ ids: [], teams: [] }),
                failure: null,
                attempts: 1
              }
            : {
                status: 'failed' as const,
                document: null,
                context_version: null,
                names_scope: null,
                failure: to.failure,
                attempts: 3
              }),
          lease_id: null,
          available_at: sql<Date>`now() + ${dueIn}::float8 * interval '1 second'`
        })
        .where('game_id', '=', gameId)
        .execute()
    },
    heard: async () => {
      const last = JSON.stringify({ kind: 'sentinel' })
      await sql`select pg_notify(${GAME_CHANGES_CHANNEL}, ${last})`.execute(db)
      const deadline = Date.now() + 5000
      while (notices.at(-1)?.kind !== 'sentinel') {
        if (Date.now() > deadline) throw new Error('The notices never came')
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      return notices
        .splice(0)
        .flatMap(({ kind, game }) =>
          kind === 'recap' && game != null ? [game] : []
        )
    },
    close: async () => {
      await client.end()
    }
  }
}
