import type { Kysely } from 'kysely'

import type { Database } from '../db/database'
import type { ApiMethod } from './denyList'

/**
 * A change Tess proposes may be the first scoring write on a game with an
 * open side, which gives that side its TBD placeholder team for good
 * (`fillOpenSides`). The app's own screens ask first (`OpenSideGate`), so the
 * card that is confirmed says it too, from the game as the server holds it
 * and not from what Tess wrote (`TessChange.openSides`).
 */

/** The writes that fill a game's open sides, by the path below `/api/v1`. */
const FILLS: Array<{ method: ApiMethod; path: RegExp }> = [
  {
    method: 'POST',
    path: /^\/games\/([^/]+)\/(?:events|lineups|guest-players|guests\/external|swap-sides)\/?$/i
  },
  {
    method: 'PUT',
    path: /^\/games\/([^/]+)\/(?:unroster|guest-players\/[^/]+)\/?$/i
  }
]

/** What Tess is told when a change she proposed fills an open side. */
export const FILLS_OPEN_SIDE =
  "This is the first scoring write on a game whose team is TBD, and the card says so. Say it too: the opponent is TBD, confirming plays the game against a placeholder team named TBD, and the team cannot be chosen after that. They can choose the team in the game's settings first."

interface Write {
  method: ApiMethod
  path: string
}

/** The game whose open sides this write would fill, or none. */
function gameFilledBy({ method, path }: Write): string | undefined {
  const [address] = path.split('?')
  for (const fill of FILLS) {
    const game =
      fill.method === method ? fill.path.exec(address)?.[1] : undefined
    if (game != null) return decodeURIComponent(game)
  }
  return undefined
}

/**
 * How many open sides each of these writes would fill, in their order: 0 for
 * a write that fills none, or on a game whose teams are named. One read,
 * and none when no write could.
 */
export async function openSidesFilled(
  db: Kysely<Database>,
  writes: readonly Write[]
): Promise<number[]> {
  const games = writes.map(gameFilledBy)
  const ids = [...new Set(games.filter(id => id != null))]
  if (ids.length === 0) return writes.map(() => 0)
  const rows = await db
    .selectFrom('games')
    .select(['id', 'home_team_id', 'away_team_id'])
    .where('id', 'in', ids)
    .where(eb =>
      eb.or([eb('home_team_id', 'is', null), eb('away_team_id', 'is', null)])
    )
    .execute()
  const open = new Map(
    rows.map(row => [
      row.id,
      [row.home_team_id, row.away_team_id].filter(id => id == null).length
    ])
  )
  return games.map(id => (id == null ? 0 : (open.get(id) ?? 0)))
}
