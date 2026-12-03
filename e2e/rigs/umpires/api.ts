import { expect } from 'chai'

import { api, type Web } from './web'

/**
 * The umpire API as a signed-in page calls it, for what a spec sets up or
 * reads back through the server rather than the database: types and note
 * types as the catalog makes them, notes with their optimistic `before`,
 * and the schedule, requirements and leaderboard as the app reads them.
 */

async function ok<T>(
  web: Web,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const answer = await api(web, method, path, body)
  expect(
    answer.status,
    `${method} ${path}: ${JSON.stringify(answer.body)}`
  ).within(200, 299)
  return answer.body as T
}

const league = (id: string): string => `/leagues/${encodeURIComponent(id)}`

export interface Named {
  id: string
  name: string
}

/** Adds an umpire type, as the catalog does (with its default counts). */
export async function addType(
  web: Web,
  leagueId: string,
  name: string
): Promise<Named> {
  return await ok(web, 'POST', `${league(leagueId)}/umpire-types`, { name })
}

export async function types(web: Web, leagueId: string): Promise<Named[]> {
  return (
    await ok<{ types: Named[] }>(web, 'GET', `${league(leagueId)}/umpire-types`)
  ).types
}

export async function noteTypes(web: Web, leagueId: string): Promise<Named[]> {
  return (
    await ok<{ types: Named[] }>(
      web,
      'GET',
      `${league(leagueId)}/umpire-note-types`
    )
  ).types
}

/** Saves a game's note, as the grid does, over `before`. */
export async function saveNote(
  web: Web,
  game: string,
  type: string,
  before: string,
  value: string
): Promise<void> {
  await ok(
    web,
    'PUT',
    `/games/${encodeURIComponent(game)}/umpire-notes/${encodeURIComponent(type)}`,
    { before, value }
  )
}

export interface RequirementDivision {
  id: string
  name: string
  priority?: number | null
  requirement?: {
    types: Array<{ typeId: string; required: number; optional: number }>
  } | null
}

export async function requirements(
  web: Web,
  leagueId: string
): Promise<RequirementDivision[]> {
  return (
    await ok<{ divisions: RequirementDivision[] }>(
      web,
      'GET',
      `${league(leagueId)}/umpire-requirements`
    )
  ).divisions
}

export interface ScheduleGame {
  id: string
  divisionName: string
  notes: string | null
  umpireNotes: Record<string, string>
}

/** The schedule the app reads, as `query` (`view=league`, …) asks. */
export async function schedule(
  web: Web,
  leagueId: string,
  query = 'view=league'
): Promise<ScheduleGame[]> {
  return (
    await ok<{ games: ScheduleGame[] }>(
      web,
      'GET',
      `${league(leagueId)}/umpire-schedule?${query}`
    )
  ).games
}

/** One game of the schedule. */
export async function scheduledGame(
  web: Web,
  leagueId: string,
  game: string
): Promise<ScheduleGame> {
  const found = (await schedule(web, leagueId)).find(g => g.id === game)
  if (found == null) throw new Error(`${game} is not on the schedule`)
  return found
}

export async function leaderboard(
  web: Web,
  leagueId: string
): Promise<{ scheduled: Array<{ userId: string; count: number }> }> {
  return await ok(web, 'GET', `${league(leagueId)}/umpire-leaderboard`)
}

/** Saves the league's division order, first to last. */
export async function divisionPriority(
  web: Web,
  leagueId: string,
  divisionIds: string[]
): Promise<void> {
  await ok(web, 'PUT', `${league(leagueId)}/umpire-division-priority`, {
    divisionIds
  })
}
