import { randomBytes } from 'node:crypto'

import type { FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import { moved } from './session'

/**
 * State a scenario adds to its `umpire-league` world before its checks, as
 * statements on the stack's own database (`ctx.stack.control.sql`). Every
 * id is new, so worlds on one stack never meet.
 */

export type Sql = (
  text: string,
  values?: unknown[]
) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }>

/** A new id with a table's prefix, as `makeId` makes them. */
export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString('base64url')}`
}

/** Inserts one row, each value a parameter. */
export async function insert(
  sql: Sql,
  table: string,
  row: Record<string, unknown>
): Promise<void> {
  const columns = Object.keys(row)
  await sql(
    `insert into ${table} (${columns.join(', ')}) values (${columns
      .map((_, i) => `$${i + 1}`)
      .join(', ')})`,
    columns.map(column => row[column])
  )
}

/** Updates the rows whose `key` is `id`. */
export async function update(
  sql: Sql,
  table: string,
  set: Record<string, unknown>,
  where: Record<string, unknown>
): Promise<void> {
  const columns = Object.keys(set)
  const keys = Object.keys(where)
  await sql(
    `update ${table} set ${columns
      .map((column, i) => `${column} = $${i + 1}`)
      .join(', ')} where ${keys
      .map((key, i) => `${key} = $${columns.length + i + 1}`)
      .join(' and ')}`,
    [...columns.map(column => set[column]), ...keys.map(key => where[key])]
  )
}

/**
 * A copy of `game` under a new id, its other columns as `changes` gives
 * them (`start_at` and `end_at` as ISO text).
 */
export async function copyGame(
  sql: Sql,
  game: string,
  changes: Record<string, unknown> = {}
): Promise<string> {
  const id = newId('gam')
  await sql(
    `insert into games select (jsonb_populate_record(null::games, to_jsonb(g) || $2::jsonb)).* from games g where g.id = $1`,
    [game, JSON.stringify({ ...changes, id })]
  )
  return id
}

/** `iso` moved by `days` days and `hours` hours. */
export function later(iso: string, days: number, hours = 0): string {
  return new Date(
    Date.parse(iso) + days * 86_400_000 + hours * 3_600_000
  ).toISOString()
}

/** The world game's start and end, as ISO text. */
export function gameTimes(world: FixtureManifest): {
  start: string
  end: string
} {
  return {
    start: moved(world, '2027-04-04T00:00:00Z'),
    end: moved(world, '2027-04-04T02:00:00Z')
  }
}

/** Copies of the world's game, one a day from its own, `days` of them. */
export async function dailyGames(
  sql: Sql,
  world: FixtureManifest,
  days: number,
  changes: Record<string, unknown> = {},
  hours = 0
): Promise<string[]> {
  const { start, end } = gameTimes(world)
  const ids: string[] = []
  for (let i = 0; i < days; i++)
    ids.push(
      await copyGame(sql, world.ids.game, {
        ...changes,
        start_at: later(start, i, hours),
        end_at: later(end, i, hours)
      })
    )
  return ids
}

/**
 * "Fall Minors": a second current division of Demo League, requiring a minors
 * level with the world's counts, and `games` games, one a day, each three
 * hours before a Demo Regular copy the same day in Los Angeles
 * (`umpireBrowserFixture`'s `addFallMinors`).
 */
export async function addFallMinors(
  sql: Sql,
  world: FixtureManifest,
  games: number
): Promise<{ fall: string; minors: string; games: string[] }> {
  const { ids } = world
  const fall = newId('sea')
  await insert(sql, 'divisions', {
    id: fall,
    league_id: ids.league,
    name: 'Fall Minors',
    year: Number(moved(world, '2027')),
    starts_on: moved(world, '2027-03-02'),
    ends_on: moved(world, '2027-06-30'),
    timezone: 'America/Los_Angeles'
  })
  const minors = newId('ulv')
  await insert(sql, 'umpire_levels', {
    id: minors,
    league_id: ids.league,
    name: 'minors',
    position: 1
  })
  await insert(sql, 'division_umpire_requirements', {
    division_id: fall,
    level_id: minors
  })
  await requireCounts(sql, world, fall)
  for (const team of [ids.hawks, ids.eagles])
    await insert(sql, 'division_teams', {
      division_id: fall,
      team_id: team,
      active: true
    })
  const copies = await dailyGames(
    sql,
    world,
    games,
    { division_id: fall, notes: null },
    -3
  )
  return { fall, minors, games: copies }
}

/** A division's Plate and Field counts (`seedUmpireCounts`). */
export async function requireCounts(
  sql: Sql,
  world: FixtureManifest,
  division: string,
  counts: { plate?: boolean; field?: number; optional?: number } = {}
): Promise<void> {
  const { plate = true, field = 1, optional = 0 } = counts
  for (const [type, required, extra] of [
    [world.ids.plate, plate ? 1 : 0, 0],
    [world.ids.field, field, optional]
  ] as const)
    await sql(
      `insert into division_umpire_type_requirements (division_id, type_id, required_count, optional_count) values ($1, $2, $3, $4)
       on conflict (division_id, type_id) do update set required_count = excluded.required_count, optional_count = excluded.optional_count`,
      [division, type, required, extra]
    )
}

/** Makes `user` an umpire of `league`, granted by `by`. */
export async function addUmpire(
  sql: Sql,
  league: string,
  user: string,
  by: string
): Promise<void> {
  await insert(sql, 'league_umpires', {
    league_id: league,
    user_id: user,
    granted_by: by
  })
}

/** Certifies `user` for `type` at `level`. */
export async function certify(
  sql: Sql,
  user: string,
  level: string,
  type: string
): Promise<void> {
  await insert(sql, 'umpire_certifications', {
    user_id: user,
    level_id: level,
    type_id: type,
    enabled: true
  })
}

/** Assigns `user` to the game's `slot`. */
export async function assign(
  sql: Sql,
  game: string,
  slot: string,
  user: string,
  by: string,
  creditTeam: string | null = null
): Promise<void> {
  await insert(sql, 'umpire_assignments', {
    game_id: game,
    slot,
    user_id: user,
    assigned_by: by,
    credit_team_id: creditTeam
  })
}

/** A per-game note type of Demo League, at `position`. */
export async function addNoteType(
  sql: Sql,
  world: FixtureManifest,
  name: string,
  position: number
): Promise<string> {
  const id = newId('unt')
  await insert(sql, 'umpire_note_types', {
    id,
    league_id: world.ids.league,
    name,
    position
  })
  return id
}

/** A level of Demo League at `position`. */
export async function addLevel(
  sql: Sql,
  world: FixtureManifest,
  name: string,
  position: number
): Promise<string> {
  const id = newId('ulv')
  await insert(sql, 'umpire_levels', {
    id,
    league_id: world.ids.league,
    name,
    position
  })
  return id
}

/**
 * Demo League as it was before umpire management: no types, levels,
 * requirements, umpires or certifications, and management and credits off
 * (the legacy module's first scenarios ran on `groupFixture` alone).
 */
export async function unready(sql: Sql, world: FixtureManifest): Promise<void> {
  const league = world.ids.league
  await sql(
    `delete from umpire_certifications where level_id in (select id from umpire_levels where league_id = $1)`,
    [league]
  )
  await sql(`delete from league_umpires where league_id = $1`, [league])
  await sql(
    `delete from division_umpire_type_requirements where division_id in (select id from divisions where league_id = $1)`,
    [league]
  )
  await sql(
    `delete from division_umpire_requirements where division_id in (select id from divisions where league_id = $1)`,
    [league]
  )
  await sql(`delete from umpire_levels where league_id = $1`, [league])
  await sql(`delete from umpire_types where league_id = $1`, [league])
  await update(
    sql,
    'leagues',
    { umpire_management: false, umpire_credits: false },
    { id: league }
  )
}

/** Rows of a read. */
export async function rows(
  sql: Sql,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  return (await sql(text, values)).rows
}

/** The stack's database, or the scenario is blocked: it has no control routes. */
export function stackSql(ctx: { stack: { control?: { sql: Sql } } }): Sql {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes to seed with')
  return control.sql
}
