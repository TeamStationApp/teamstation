import { mintUserId } from '../../../src/server/users/mintUserId'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { newId, type Sql, stackSql } from '../umpires/seed'
import { moved } from '../umpires/session'

/**
 * Search results with long and short associations lines, seeded on the
 * `umpire-league` world for E9's result-line scenarios. Every name is
 * invented. Each person plays for a team Demo League owns, so its
 * administrator Ada finds them, and Add players lists them.
 *
 * - The wards: six players with long names, on Demo Hawks.
 * - Quorra Longline guards all six and plays for Demo Hawks and four
 *   Quorra teams: her line is long.
 * - Quorra Shortline plays for Demo Hawks only: her line is short.
 * - Quorra Comets plays in eight seasons: its line is long.
 * - `crowd` more people, Quorra Crowd 01…, each guarding the six wards:
 *   with them the term answers the most rows a search gives.
 * - `members` people, Hundred Member 001…, each guarding the six wards, on
 *   the team Quorra Hundred.
 */
export interface ResultLines {
  /** The search term that answers them all. */
  term: string
  longline: string
  shortline: string
  comets: string
  hundred: string
  /** Quorra Hundred's page, opened on its people. */
  hundredPath: string
}

/** The term every seeded person and team answers. */
export const TERM = 'quorra'

const WARDS = [
  ['Maximiliana', 'Featherstonehaugh-Abernathy'],
  ['Bartholomew', 'Wolfeschlegelstein-Hausen'],
  ['Evangelina', 'Montgomery-Cholmondeley'],
  ['Christopherson', 'Vanderbilt-Ashworth'],
  ['Anastasiya', 'Papadopoulou-Rosenthal'],
  ['Fitzgerald', 'Kowalczyk-Marchetti']
] as const

/** Inserts `rows`, all with the same columns, in one statement. */
export async function insertRows(
  sql: Sql,
  table: string,
  rows: Array<Record<string, unknown>>
): Promise<void> {
  if (rows.length === 0) return
  const columns = Object.keys(rows[0])
  const values: unknown[] = []
  const tuples = rows.map(row => {
    const at = columns.map(column => {
      values.push(row[column])
      return `$${values.length}`
    })
    return `(${at.join(', ')})`
  })
  await sql(
    `insert into ${table} (${columns.join(', ')}) values ${tuples.join(', ')}`,
    values
  )
}

/** People with no account, as `[id, first, last]`, made at once. */
export async function people(
  sql: Sql,
  names: Array<[string, string]>
): Promise<string[]> {
  const ids = names.map(() => mintUserId())
  await insertRows(
    sql,
    'users',
    names.map(([first, last], at) => ({
      id: ids[at],
      first_name: first,
      last_name: last,
      display_name: first + ' ' + last,
      login_enabled: false
    }))
  )
  return ids
}

/** Puts each of `users` on `team` as a player. */
export async function onTeam(
  sql: Sql,
  team: string,
  users: string[]
): Promise<void> {
  await insertRows(
    sql,
    'memberships',
    users.map(user => ({
      id: newId('membership'),
      team_id: team,
      user_id: user,
      is_player: true,
      role: 'member'
    }))
  )
}

/** Makes each of `guardians` a guardian of each of `wards`. */
export async function guarding(
  sql: Sql,
  guardians: string[],
  wards: string[]
): Promise<void> {
  await insertRows(
    sql,
    'user_links',
    guardians.flatMap(guardian =>
      wards.map(ward => ({
        id: newId('userLink'),
        user_id: guardian,
        related_user_id: ward,
        kind: 'guardian',
        can_manage: false
      }))
    )
  )
}

/** A team Demo League owns, in its regular season. */
export async function leagueTeam(
  sql: Sql,
  world: FixtureManifest,
  name: string
): Promise<string> {
  const id = newId('team')
  await insertRows(sql, 'teams', [
    { id, name, kind: 'full', league_id: world.ids.league }
  ])
  await insertRows(sql, 'season_teams', [
    { team_id: id, season_id: world.ids.regular, active: true }
  ])
  return id
}

/** Six players with long names on Demo Hawks, for guardians to name. */
export async function longWards(
  sql: Sql,
  world: FixtureManifest
): Promise<string[]> {
  const wards = await people(
    sql,
    WARDS.map(([first, last]) => [first, last])
  )
  await onTeam(sql, world.ids.hawks, wards)
  return wards
}

const two = (n: number): string => String(n).padStart(2, '0')

export async function seedResultLines(
  ctx: HarnessContext,
  world: FixtureManifest,
  options: { crowd: number; members: number }
): Promise<ResultLines> {
  const sql = stackSql(ctx)
  const { hawks } = world.ids
  const wards = await longWards(sql, world)
  const [longline, shortline] = await people(sql, [
    ['Quorra', 'Longline'],
    ['Quorra', 'Shortline']
  ])
  await guarding(sql, [longline], wards)
  await onTeam(sql, hawks, [longline, shortline])
  for (const name of ['Rivals', 'Falcons', 'Mariners', 'Pioneers'])
    await onTeam(sql, await leagueTeam(sql, world, 'Quorra ' + name), [
      longline
    ])
  // A team in eight seasons.
  const comets = await leagueTeam(sql, world, 'Quorra Comets')
  const seasons = Array.from({ length: 8 }, (_, at) => ({
    id: newId('sea'),
    league_id: world.ids.league,
    name: `Quorra ${2020 + at} Championship Series`,
    year: Number(moved(world, '2027')),
    starts_on: moved(world, '2027-03-02'),
    ends_on: moved(world, '2027-06-30'),
    timezone: 'America/Los_Angeles'
  }))
  await insertRows(sql, 'seasons', seasons)
  await insertRows(
    sql,
    'season_teams',
    seasons.map(season => ({
      team_id: comets,
      season_id: season.id,
      active: true
    }))
  )
  if (options.crowd > 0) {
    const crowd = await people(
      sql,
      Array.from({ length: options.crowd }, (_, at) => [
        'Quorra',
        'Crowd ' + two(at + 1)
      ])
    )
    await onTeam(sql, hawks, crowd)
    await guarding(sql, crowd, wards)
  }
  const hundred = await leagueTeam(sql, world, 'Quorra Hundred')
  if (options.members > 0) {
    const members = await people(
      sql,
      Array.from({ length: options.members }, (_, at) => [
        'Hundred',
        'Member ' + String(at + 1).padStart(3, '0')
      ])
    )
    await onTeam(sql, hundred, members)
    await guarding(sql, members, wards)
  }
  return {
    term: TERM,
    longline,
    shortline,
    comets,
    hundred,
    hundredPath: `teams/${hundred}?tab=team`
  }
}

// ------------------------------------------------------------- the phone

/** A box in the phone's own pixels, as its hierarchy gives it. */
export interface ScreenBox {
  x: number
  y: number
  width: number
  height: number
}

interface PhoneNode {
  bounds?: ScreenBox
  children?: PhoneNode[]
}

const nodesOf = (node: PhoneNode): PhoneNode[] => [
  node,
  ...(node.children ?? []).flatMap(nodesOf)
]

/** The phone's whole screen: the largest box its hierarchy holds. */
export async function screenOf(m: {
  hierarchy: () => Promise<unknown>
}): Promise<ScreenBox> {
  return nodesOf((await m.hierarchy()) as PhoneNode)
    .map(node => node.bounds)
    .filter((b): b is ScreenBox => b != null && b.width > 0)
    .reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
}

/**
 * The frames of a recording while its list moved, and the repeated ones
 * among them: from the first to the last frame whose mean luma difference
 * from the one before is at least `STILL`, the frames under it.
 */
export function repeatedFrames(diffs: number[]): {
  frames: number
  repeated: number
} {
  const first = diffs.findIndex(diff => diff >= STILL)
  if (first < 0) return { frames: 0, repeated: 0 }
  let last = diffs.length - 1
  while (diffs[last] < STILL) last--
  const moving = diffs.slice(first, last + 1)
  return {
    frames: moving.length,
    repeated: moving.filter(diff => diff < STILL).length
  }
}

/** Below this mean luma difference a frame repeats the one before it. */
export const STILL = 0.5

/**
 * The frames a recording holds between `from` and `to` (seconds into it),
 * and the frames it missed there at 60 fps: each gap between two frames
 * longer than one and a half frame periods counts the periods it skipped.
 * A phone's screen recording writes a frame only when the screen changes,
 * so while a list moves every skipped period is a frame the phone did not
 * draw in time.
 */
export function missedFrames(
  times: number[],
  from: number,
  to: number
): { frames: number; missed: number } {
  const period = 1 / 60
  const inside = times.filter(time => time >= from && time <= to)
  let missed = 0
  for (let at = 1; at < inside.length; at++) {
    const gap = inside[at] - inside[at - 1]
    if (gap > period * 1.5) missed += Math.round(gap / period) - 1
  }
  return { frames: inside.length, missed }
}

/** The median of `values`. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2
}
