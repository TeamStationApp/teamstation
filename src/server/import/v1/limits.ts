/**
 * What one import holds at most: about four times the largest game
 * TeamStation has stored (108 plays, 38 actions in one play, 759 in all, 52
 * players in its lineups, under 1 MB as a body). A longer game goes on by
 * `POST`, a request at a time. A body at every limit replays in about two
 * seconds, that largest game in under 0.2.
 */
export const IMPORT_MAX = {
  plays: 500,
  playActions: 150,
  actions: 3000,
  /** What a `POST` may bring a game to: the plays and actions it holds after. */
  gamePlays: 1000,
  gameActions: 6000,
  /** One action, as JSON: a lineup of `people` with room to spare. */
  actionBytes: 100_000,
  /** Players in one lineup, or guests seated by one request. */
  people: 200,
  /** The body, refused before it is parsed. */
  bytes: 2 * 2 ** 20
}

/**
 * Requests for a game's plays one account may make: milliseconds to earn one,
 * and how many at once after a pause. With one replay at a time and
 * `IMPORT_MAX`, an account at its limit leaves the server answering the rest
 * as before.
 */
export const IMPORT_RATE = [3000, 8] as const

/**
 * How long a replay runs before the worker answers others, in milliseconds.
 * Short, because a page's reads wait a turn for each of their statements.
 */
export const IMPORT_TURN_MS = 2

/** How long an account's one running replay holds its place at most. */
export const IMPORT_LEASE_MS = 60_000
