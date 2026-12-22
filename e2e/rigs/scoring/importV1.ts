import { makeId } from '../../../src/common/ids'
import {
  importBodyOf,
  type ImportBodyV1,
  type ImportedFromV1
} from '../../../src/common/scoring/importBody'
import type { GameSetup } from '../../../src/common/scoring/state'
import type { SideTeams } from '../../../src/common/scoring/teamRecord'
import { newSpaceSecret } from '../../../src/server/media/videoPrefix'
import type { Sql } from '../umpires/seed'

/**
 * The same game twice: game L scored live, and game I posted through Import
 * API v1 from L's stored plays, so the two can be compared. A video row
 * belongs to one game, and the radar's readings and the board's writes reach
 * L alone, so before the post the rig gives I copies of L's recordings
 * (their wall anchors and media too) and of L's scoreboard log, through the
 * stack's SQL control (`stackSql`, as `rigs/umpires/seed.ts` uses it).
 * Nothing here posts a play any other way.
 */

/** One request to the stack's API: its status and its JSON. */
export type ApiCall = (
  method: string,
  path: string,
  body?: unknown
) => Promise<{ status: number; json: unknown }>

/** Where import v1 lives on the stack's origin. */
export const IMPORT_V1 = '/api/import/v1'

/** A game's stored plays, in order, as the events table holds them. */
export async function storedPlays(
  sql: Sql,
  gameId: string
): Promise<unknown[]> {
  const { rows } = await sql(
    'select gumbo from events where "gameId" = $1 order by "atBatIndex"',
    [gameId]
  )
  return rows.map(row => row.gumbo)
}

/**
 * Each team's people as import v1 lists them, by `<teamId>#<jersey>`: whom
 * a player of a setup is, in the other game, by his team and his number.
 */
export async function teamPeople(
  call: ApiCall,
  teamIds: readonly string[]
): Promise<Map<string, string>> {
  const people = new Map<string, string>()
  for (const teamId of teamIds) {
    const read = await call('GET', `${IMPORT_V1}/teams/${teamId}/people`)
    if (read.status !== 200)
      throw new Error(`import v1 people of ${teamId}: ${read.status}`)
    for (const person of (
      read.json as {
        people: Array<{ userId: string; jersey: string | null }>
      }
    ).people) {
      if (person.jersey != null && person.jersey !== '')
        people.set(`${teamId}#${person.jersey}`, person.userId)
    }
  }
  return people
}

/**
 * The v1 body of L's stored plays (`importBodyOf`): a `roster` action of
 * L's starting setup first, then each record's actions and their times,
 * every player named by the account `people` gives his team and number.
 */
export function importBodyFor(
  plays: readonly unknown[],
  setup: GameSetup,
  people: ReadonlyMap<string, string>,
  importedFrom: ImportedFromV1,
  teams: SideTeams
): ImportBodyV1 {
  const userIdOf = (id: number): string => {
    const player = setup.players[id]
    if (player == null) throw new Error(`No player ${id} in the setup`)
    const userId = people.get(`${player.teamId}#${player.jersey}`)
    if (userId == null)
      throw new Error(`Nobody wears ${player.jersey} for ${player.teamId}`)
    return userId
  }
  return importBodyOf(plays, userIdOf, importedFrom, teams)
}

/** One recording copied: its id in each game. */
export interface CopiedRecording {
  from: string
  to: string
}

/**
 * Copies game `from`'s recordings to game `to` under new ids: each `videos`
 * row as stored (the same `start_at`, length and state) but its id, its game
 * and, where it has one, a secret of its own, then each one's
 * `video_wall_anchors` rows as they are, then its media through `copyMedia`
 * (the stack's `copy-video`), so both games hold the same recordings.
 */
export async function copyRecordings(
  sql: Sql,
  from: string,
  to: string,
  copyMedia: (fromVideoId: string, toVideoId: string) => Promise<void>,
  newVideoId: () => string = () => makeId('video'),
  newSecret: () => string = newSpaceSecret
): Promise<CopiedRecording[]> {
  const { rows } = await sql(
    'select id, space_secret from videos where game_id = $1 and hidden = false order by created_at, id',
    [from]
  )
  const copied: CopiedRecording[] = []
  for (const row of rows) {
    const source = String(row.id)
    const id = newVideoId()
    await sql(
      `insert into videos
         select (jsonb_populate_record(null::videos, to_jsonb(v) || jsonb_build_object('id', $2::text, 'game_id', $3::text, 'space_secret', $4::text))).*
           from videos v where v.id = $1`,
      [source, id, to, row.space_secret == null ? null : newSecret()]
    )
    await sql(
      `insert into video_wall_anchors (video_id, media_ms, wall, source, corrected)
         select $2, media_ms, wall, source, corrected from video_wall_anchors where video_id = $1`,
      [source, id]
    )
    await copyMedia(source, id)
    copied.push({ from: source, to: id })
  }
  return copied
}

/**
 * Copies every `scoreboard_log` row of game `from` to game `to`, each
 * column as stored but `game_id`: the radar readings a post's enrichment
 * reads and the publisher steps the board timeline draws. Answers how many.
 */
export async function copyScoreboardLog(
  sql: Sql,
  from: string,
  to: string
): Promise<number> {
  const copied = await sql(
    `insert into scoreboard_log (game_id, version, at, cause, actor_id, publisher, overrides, radar)
       select $2, version, at, cause, actor_id, publisher, overrides, radar
         from scoreboard_log where game_id = $1`,
    [from, to]
  )
  return copied.rowCount
}

export interface ImportedGame {
  body: ImportBodyV1
  recordings: CopiedRecording[]
  logRows: number
  put: { status: number; json: unknown }
}

/**
 * Game `from`, scored and finished, posted into game `to` through import
 * v1: its scoreboard log copied first, so the post's own enrichment reads
 * the readings L's posts did, then its recordings, then one `PUT` of the
 * body. `setup` is L's starting setup; `teams` the two games' sides.
 */
export async function importAsV1(
  deps: {
    sql: Sql
    call: ApiCall
    copyMedia: (fromVideoId: string, toVideoId: string) => Promise<void>
  },
  options: {
    from: string
    to: string
    setup: GameSetup
    teams: SideTeams
    importedFrom: ImportedFromV1
  }
): Promise<ImportedGame> {
  const { sql, call } = deps
  const logRows = await copyScoreboardLog(sql, options.from, options.to)
  const recordings = await copyRecordings(
    sql,
    options.from,
    options.to,
    deps.copyMedia
  )
  const people = await teamPeople(call, [
    options.teams.away.id,
    options.teams.home.id
  ])
  const body = importBodyFor(
    await storedPlays(sql, options.from),
    options.setup,
    people,
    options.importedFrom,
    options.teams
  )
  const put = await call('PUT', `${IMPORT_V1}/games/${options.to}/plays`, body)
  return { body, recordings, logRows, put }
}
