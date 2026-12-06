import type { DraftMetricMapping, DraftRatings } from './draftRatings'

export type DraftState = 'setup' | 'live' | 'paused' | 'finished' | 'published'
export interface DraftSummary {
  id: string
  leagueId: string
  seasonId: string
  name: string
  state: DraftState
  version: number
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

/** The same team leads each round, including the last partial round. */
export function teamOnTurn<T>(
  teams: readonly T[],
  acceptedPicks: number
): T | undefined {
  return teams.length === 0 ? undefined : teams[acceptedPicks % teams.length]
}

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
