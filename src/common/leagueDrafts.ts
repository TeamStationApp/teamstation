import type { DraftMetricMapping, DraftRatings } from './draftRatings'
import type { SeasonRef } from './seasons'

export type DraftState = 'setup' | 'live' | 'paused' | 'finished' | 'published'
/** Every state, in order: the values the list's `state` filter takes. */
export const draftStates: readonly DraftState[] = [
  'setup',
  'live',
  'paused',
  'finished',
  'published'
]
/** Snake reverses the team order every other round; round robin repeats it. */
export type DraftPickOrder = 'snake' | 'round_robin'
export const draftPickOrders: readonly DraftPickOrder[] = [
  'snake',
  'round_robin'
]
export interface DraftSummary {
  id: string
  leagueId: string
  season: SeasonRef
  name: string
  state: DraftState
  version: number
  pickOrder: DraftPickOrder
}
/** A league's drafts, or one season's: `season`, when it was asked for. */
export interface DraftList {
  canAdmin: boolean
  season?: SeasonRef
  drafts: DraftSummary[]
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
  /** What a poll sends as `since`, to be told when nothing has changed. */
  token?: string
  canAdmin: boolean
  /** The year its season starts in. */
  seasonYear?: number
  leagueAgeCutoff?: string | null
  teams: DraftTeam[]
  picks: DraftPick[]
  unavailablePlayerIds?: string[]
  /** Those of them who stand picked in another draft of the season. */
  pickedElsewhere?: Array<{ userId: string; draft: SeasonRef }>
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

/** Whether the signed-in user may pick on a draft's current turn. */
export interface TurnPicker {
  mayPick: boolean
  /** The pick would be an admin's, recorded for the team as a proxy. */
  proxy: boolean
}
const noPick: TurnPicker = { mayPick: false, proxy: false }
const managerPick: TurnPicker = { mayPick: true, proxy: false }
const proxyPick: TurnPicker = { mayPick: true, proxy: true }

/**
 * Who may pick on a live board's turn, in the UI: the manager of the team on
 * the turn, or an admin when that team allows a proxy or has no manager (a
 * head coach removed mid-draft). The your-turn card and Select player both
 * follow it. The server's rule is wider: an admin may proxy for any team.
 */
export function mayPickOnTurn(
  board: Pick<DraftBoard, 'state' | 'canAdmin' | 'teams' | 'nextTeamId'>,
  userId: string | null
): TurnPicker {
  if (board.state !== 'live' || userId == null) return noPick
  const team = board.teams.find(t => t.teamId === board.nextTeamId)
  if (team == null) return noPick
  if (team.managerId === userId) return managerPick
  if (board.canAdmin && (team.allowProxy || team.managerId == null))
    return proxyPick
  return noPick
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
  /** Its divisions and leagues, as the Search screen's row lists them. */
  associations: string
}
export interface DraftTeamPage {
  items: DraftTeamCandidate[]
  nextCursor: string | null
}

/**
 * What draft setup's Add teams from division lists: the season's divisions,
 * in its order, each with its teams a draft may take, by name.
 */
export interface DraftDivisions {
  divisions: Array<{
    id: string
    name: string
    logoUrl: string | null
    leaguePictureUrl: string | null
    teams: Array<{ id: string; name: string }>
  }>
}
export type DraftDivision = DraftDivisions['divisions'][number]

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
