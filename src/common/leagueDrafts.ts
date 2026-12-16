import type { DraftMetricMapping, DraftRatings } from './draftRatings'

export type DraftState = 'setup' | 'live' | 'paused' | 'finished' | 'published'
/** Snake reverses the team order every other round; round robin repeats it. */
export type DraftPickOrder = 'snake' | 'round_robin'
export const draftPickOrders: readonly DraftPickOrder[] = [
  'snake',
  'round_robin'
]
export interface DraftSummary {
  id: string
  leagueId: string
  seasonId: string
  name: string
  state: DraftState
  version: number
  pickOrder: DraftPickOrder
}
export interface DraftTeam {
  teamId: string
  name: string
  managerId: string | null
  managerName: string | null
  affiliated?: boolean
  allowProxy: boolean
}
export interface DraftPick {
  id: string
  turn: number
  teamId: string
  playerId: string
  originalPlayerId?: string
  actorId: string
  proxy: boolean
  at: string
  undoneAt: string | null
  undoneBy: string | null
}
export interface DraftBoard extends DraftSummary, DraftRatings {
  canAdmin: boolean
  seasonName: string
  seasonYear?: number
  leagueAgeCutoff?: string | null
  teams: DraftTeam[]
  picks: DraftPick[]
  unavailablePlayerIds?: string[]
  nextTeamId: string | null
  mappings: DraftMetricMapping[]
}

/**
 * The team that makes the next pick after `acceptedPicks`. Round robin starts
 * every round with the first team; snake runs odd rounds last to first, so
 * the team at the end of one round also starts the next. A partial final
 * round follows the same rule.
 */
export function teamOnTurn<T>(
  teams: readonly T[],
  acceptedPicks: number,
  order: DraftPickOrder
): T | undefined {
  const n = teams.length
  if (n === 0) return undefined
  const slot = acceptedPicks % n
  const reversed = order === 'snake' && Math.floor(acceptedPicks / n) % 2 === 1
  return teams[reversed ? n - 1 - slot : slot]
}

/**
 * A team draft setup's Add teams lists: one of the season's eligible teams,
 * with what the Search screen draws a team with.
 */
export interface DraftTeamCandidate {
  id: string
  name: string
  sources: string[]
  imageUrl: string | null
  /** Its city as the Search screen reads it, `City, AB`; null with none. */
  cityLine: string | null
  /** Its seasons and leagues, as the Search screen's row lists them. */
  associations: string
}
export interface DraftTeamPage {
  items: DraftTeamCandidate[]
  nextCursor: string | null
}

/** A draft team's emblem and lines, as the Search screen draws a team. */
export interface DraftTeamChoice {
  teamId: string
  imageUrl: string | null
  /** Its city as the Search screen reads it, `City, AB`; null with none. */
  cityLine: string | null
  associations: string
}
/** A pool player's picture and associations line, as Search draws them. */
export interface DraftPersonChoice {
  userId: string
  avatarUrl: string | null
  associations: string
}
/** What draft setup's Add teams and Add player manually draw added rows with. */
export type DraftChoices =
  { teams: DraftTeamChoice[] } | { players: DraftPersonChoice[] }

export interface ImportPreview {
  sources: Array<{ id: string; name: string; version: number; state: string }>
  players: Array<{
    userId: string
    name: string
    inPool: boolean
    sources: Array<{
      id: string
      number: number | null
      sourcePlayerId?: string
    }>
  }>
  metrics: DraftRatings['metrics']
}
