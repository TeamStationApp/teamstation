import type { Route } from './routes'

export interface ScoringPlayerOrigin {
  gameId: string
  userId: string
  teamId: string
}
/** Only this player/team visit belongs to the retained scoring session. */
export function isScoringPlayerChild(
  route: Route,
  origin?: ScoringPlayerOrigin
): boolean {
  return (
    origin != null &&
    route.name === 'player' &&
    route.userId === origin.userId &&
    route.onTeam === origin.teamId
  )
}
export function isScoringPlayerReturn(
  route: Route,
  origin?: ScoringPlayerOrigin
): boolean {
  return (
    origin != null &&
    route.name === 'scoreGame' &&
    route.gameId === origin.gameId
  )
}

/** Whether both are one player's page, opened for the same team, on any tab. */
export function sameScoringPlayer(a: Route, b: Route): boolean {
  return (
    a.name === 'player' &&
    b.name === 'player' &&
    a.onTeam != null &&
    a.userId === b.userId &&
    a.onTeam === b.onTeam
  )
}

/**
 * The index of the scoring screen a history entry's player was opened from,
 * as the entry's `history.state` keeps it across a reload. Only an index
 * beneath the entry's own can be stepped back to.
 */
export function originIn(state: unknown): number | undefined {
  if (typeof state !== 'object' || state == null) return undefined
  const { tsRouteIndex: index, tsScoringOrigin: origin } = state as {
    tsRouteIndex?: unknown
    tsScoringOrigin?: unknown
  }
  return typeof index === 'number' &&
    typeof origin === 'number' &&
    Number.isInteger(origin) &&
    origin >= 0 &&
    origin < index
    ? origin
    : undefined
}

/** How many entries Back goes from `position` to reach scoring at `origin`. */
export function stepsToScoring(position: number, origin?: number): number {
  return origin == null ? 1 : Math.max(1, position - origin)
}
