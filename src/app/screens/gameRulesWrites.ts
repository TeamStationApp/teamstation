import type { ReadOptions, TeamStationClient } from '../../common/api'

/**
 * The clients this phone stored a Game Rules write through (a level's rules,
 * or a season's pairs) since the session began. The phone's copy of a
 * level's detail never holds such a write, and a league's or a season's
 * rules reach every level beneath, so from then on every read that feeds Game
 * Rules or the settings comes from the server: with no signal it fails and
 * offers Retry, and never shows the rules from before the write as saved.
 */
const wrote = new WeakSet<TeamStationClient>()

/** Per client, who hears that what its levels resolve to may have changed. */
const listeners = new WeakMap<TeamStationClient, Set<() => void>>()

/** A Game Rules write was stored: the phone's copies no longer hold it. */
export function noteGameRulesWrite(client: TeamStationClient): void {
  wrote.add(client)
  noteGameRulesMove(client)
}

/**
 * A division joined, changed or left its season, so it and its teams resolve
 * through other levels. No rules were written: reads ask as they did.
 */
export function noteGameRulesMove(client: TeamStationClient): void {
  for (const listener of listeners.get(client) ?? []) listener()
}

/**
 * Calls `listener` on each Game Rules write or division move stored through
 * `client`, until the function it returns is called.
 */
export function onGameRulesWrite(
  client: TeamStationClient,
  listener: () => void
): () => void {
  const heard = listeners.get(client) ?? new Set<() => void>()
  heard.add(listener)
  listeners.set(client, heard)
  return () => {
    heard.delete(listener)
  }
}

/** A new session: its copies are read as any other. */
export function forgetGameRulesWrites(client: TeamStationClient): void {
  wrote.delete(client)
}

/** How a read feeding Game Rules or the settings asks. */
export function gameRulesReadOptions(
  client: TeamStationClient
): ReadOptions | undefined {
  return wrote.has(client) ? { fromServer: true } : undefined
}
