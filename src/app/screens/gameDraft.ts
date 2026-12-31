import { arrivalMinutesInput } from '../../common/eventInfo'
import {
  type EventScheduleDraft,
  eventScheduleValue,
  newEventSchedule
} from '../../common/eventSchedule'
import type {
  GameFieldSummary,
  GameIntent,
  GameProposal,
  ReopenOffer
} from '../../common/gameApprovals'
import type { PublicGroup } from '../../common/publicGroups'
import type { SwapEffect } from '../../common/scoring/playsLost'
import type { TeamChoice } from './PlaceholderTeamForm'
import type { TeamSelectorAnchor } from './TeamSelectorScene'

/** Creating a game from a team or division page, or changing one. */
export type GameFormMode =
  | { kind: 'create'; source: { kind: 'team' | 'division'; id: string } }
  | { kind: 'edit'; gameId: string }

export type Side = 'home' | 'away'

/** Everything the scene holds before Save, placeholders included. */
export interface GameDraft {
  home?: TeamChoice
  away?: TeamChoice
  schedule: EventScheduleDraft
  venue: string
  address: string
  notes: string
  arrival: string
  exhibition: boolean
  /** The division a division page's game is in; a team page's game has none. */
  division?: PublicGroup
  outsideTournament: string
  /**
   * The registry field the game is on. While one is chosen, the venue and
   * address come from it.
   */
  field?: GameFieldSummary | null
}

/** A game being changed, as the scheduling route answered it. */
export interface LoadedGame {
  game: GameIntent
  version: string
  withdrawTeamIds: string[]
  canPropose: boolean
  /** A scorekeeper may swap home and away at once. */
  canSwap?: boolean
  /** What reopening the game does, when it is final and the caller may. */
  reopen?: ReopenOffer
  /** What a swap's reset would delete, and the plays it confirms. */
  plays?: {
    atBats: number
    innings: number
    playsDigest: string
    generation: number
    resets?: boolean
    swap?: SwapEffect
  }
  field?: GameFieldSummary | null
  /** A crossover's other division, whose administrators approve too. */
  crossDivisionId?: string
}

export const otherSide = (side: Side): Side =>
  side === 'home' ? 'away' : 'home'

/** The team a game is created from, which must stay in it. */
export function sourceTeamId(mode: GameFormMode): string | undefined {
  return mode.kind === 'create' && mode.source.kind === 'team'
    ? mode.source.id
    : undefined
}

/** What a team page says in place of the Exhibition switch. */
export const TEAM_GAME_NOTE =
  'Creating a game from within the team interface always creates a scrimmage/exhibition game. To create a game that counts for division standings within a division, create the game from the division interface.'

/**
 * From a team, that team is home and the game is a scrimmage or exhibition
 * in no division; from a division, the game is in that division.
 */
export function newGameDraft(
  mode: Extract<GameFormMode, { kind: 'create' }>,
  source: TeamChoice
): GameDraft {
  return {
    ...(mode.source.kind === 'team'
      ? { home: source }
      : { division: source.group }),
    schedule: newEventSchedule(),
    venue: '',
    address: '',
    notes: '',
    arrival: '45',
    exhibition: mode.source.kind === 'team',
    outsideTournament: ''
  }
}

/**
 * Whether the game can be marked exhibition: a division's game counts for its
 * standings or not; a game in no division is always a scrimmage or exhibition.
 */
export function choosesExhibition(
  mode: GameFormMode,
  loaded?: LoadedGame
): boolean {
  return mode.kind === 'create'
    ? mode.source.kind === 'division'
    : loaded?.game.divisionId != null
}

/** A saved game, ready to change. */
export function loadedGameDraft(
  loaded: LoadedGame,
  home: TeamChoice,
  away: TeamChoice
): GameDraft {
  const { game } = loaded
  return {
    home,
    away,
    schedule: newEventSchedule(
      game.startAt,
      game.endAt,
      undefined,
      game.timezone
    ),
    venue: game.venue ?? '',
    address: game.address ?? '',
    notes: game.notes ?? '',
    arrival: game.arrivalTimeDelta == null ? '' : String(game.arrivalTimeDelta),
    exhibition: game.exhibition ?? false,
    outsideTournament: game.outsideTournament ?? '',
    field: loaded.field ?? null
  }
}

/**
 * The sides whose team may be replaced: from a team, every side but the one
 * holding it; from a division, both; a change, both while it may be proposed.
 */
export function replaceableSides(
  draft: GameDraft,
  mode: GameFormMode,
  loaded?: LoadedGame
): Side[] {
  if (mode.kind === 'edit')
    return loaded?.canPropose === true ? ['home', 'away'] : []
  const source = sourceTeamId(mode)
  return (['home', 'away'] as const).filter(
    side => source == null || draft[side]?.group.id !== source
  )
}

export function swapSides(draft: GameDraft): GameDraft {
  return { ...draft, home: draft.away, away: draft.home }
}

/** Puts a team on one side; never the other side's team, never over the source. */
export function chooseTeam(
  draft: GameDraft,
  side: Side,
  choice: TeamChoice,
  mode: GameFormMode
): GameDraft {
  if (draft[otherSide(side)]?.group.id === choice.group.id)
    throw new Error('Choose two different teams.')
  const source = sourceTeamId(mode)
  if (source != null && draft[side]?.group.id === source)
    throw new Error(`${draft[side].group.name} must play in this game.`)
  return { ...draft, [side]: choice }
}

/** The first thing stopping Save, or nothing. */
export function draftProblem(
  draft: GameDraft,
  mode: GameFormMode,
  sourceName?: string
): string | undefined {
  if (draft.home == null) return 'Choose the home team'
  if (draft.away == null) return 'Choose the away team'
  if (draft.home.group.id === draft.away.group.id)
    return 'Choose two different teams'
  const source = sourceTeamId(mode)
  if (
    source != null &&
    draft.home.group.id !== source &&
    draft.away.group.id !== source
  )
    return `${sourceName ?? 'The team this game was created from'} must play in this game`
  return undefined
}

/** A team that exists on the server, rather than a placeholder still to be made. */
const savedTeam = (choice: TeamChoice | undefined): string | undefined =>
  choice == null || choice.placeholder != null ? undefined : choice.group.id

/**
 * What the selector for one side suggests around: the other side's team and
 * the division. A placeholder not yet made is never named; the side's own team
 * stands in for it when changing a game, then the division, then nothing.
 */
export function selectorAnchor(
  draft: GameDraft,
  side: Side,
  mode: GameFormMode,
  divisionId: string | null | undefined
): TeamSelectorAnchor {
  const teamId =
    savedTeam(draft[otherSide(side)]) ??
    (mode.kind === 'edit' ? savedTeam(draft[side]) : sourceTeamId(mode))
  return {
    ...(teamId == null ? {} : { teamId }),
    ...(divisionId == null ? {} : { divisionId })
  }
}

/** A loaded game as the draft edits it, whoever may send the change. */
export function editedGame(
  draft: GameDraft,
  home: TeamChoice,
  away: TeamChoice,
  loaded: LoadedGame
): GameIntent {
  const { startAt, endAt, timezone } = eventScheduleValue(draft.schedule)
  const address = draft.address.trim() === '' ? null : draft.address.trim()
  return {
    ...loaded.game,
    homeTeamId: home.group.id,
    awayTeamId: away.group.id,
    startAt,
    endAt,
    address,
    notes: draft.notes.trim() === '' ? null : draft.notes.trim(),
    arrivalTimeDelta: arrivalMinutesInput(draft.arrival),
    ...(address !== (loaded.game.address ?? null)
      ? { latitude: null, longitude: null }
      : {}),
    timezone,
    exhibition: draft.exhibition,
    venue: draft.venue.trim() === '' ? null : draft.venue.trim(),
    ...fieldOf(draft, loaded.game.fieldId ?? null)
  }
}

/**
 * The proposal Save sends, exactly as each mode always has: a team page
 * proposes as its team, a division page as its division, a change as the first
 * team the person may withdraw.
 */
export function gameProposalFields(
  draft: GameDraft,
  mode: GameFormMode,
  home: TeamChoice,
  away: TeamChoice,
  loaded?: LoadedGame
): Omit<GameProposal, 'idempotencyKey'> {
  const { startAt, endAt, timezone } = eventScheduleValue(draft.schedule)
  const address = draft.address.trim() === '' ? null : draft.address.trim()
  const notes = draft.notes.trim() === '' ? null : draft.notes.trim()
  const venue = draft.venue.trim() === '' ? null : draft.venue.trim()
  const arrivalTimeDelta = arrivalMinutesInput(draft.arrival)
  if (mode.kind === 'edit') {
    if (loaded == null) throw new Error('Game settings could not load.')
    const senderId = loaded.withdrawTeamIds[0]
    if (senderId == null)
      throw new Error('You need administrator access to a participating team.')
    return {
      sender: { kind: 'team', id: senderId },
      initiatingTeamId: senderId,
      gameId: mode.gameId,
      expected: loaded.version,
      game: editedGame(draft, home, away, loaded)
    }
  }
  const { source } = mode
  // A team page's game is a scrimmage or exhibition in no division; a division
  // page's game is in that division, counting for its standings or not.
  const division = source.kind === 'division' ? draft.division : undefined
  return {
    sender:
      source.kind === 'team'
        ? { kind: 'team', id: source.id }
        : { kind: 'division', id: source.id },
    ...(source.kind === 'team' &&
    [home.group.id, away.group.id].includes(source.id)
      ? { initiatingTeamId: source.id }
      : {}),
    game: {
      notes,
      arrivalTimeDelta,
      ...(address == null ? {} : { address }),
      endAt,
      homeTeamId: home.group.id,
      awayTeamId: away.group.id,
      divisionId: division?.id ?? null,
      startAt,
      timezone,
      exhibition: source.kind === 'team' ? true : draft.exhibition,
      venue,
      ...fieldOf(draft, null),
      outsideTournament:
        source.kind === 'division' || draft.outsideTournament.trim() === ''
          ? null
          : draft.outsideTournament.trim(),
      status: 'scheduled'
    }
  }
}

/**
 * The field keys a proposal carries: the chosen field, `null` to clear the
 * one the game had, or nothing when the field is unchanged.
 */
function fieldOf(
  draft: GameDraft,
  had: string | null
): { fieldId?: string | null; fieldSize?: string | null } {
  const field = draft.field ?? null
  if (field == null)
    return had == null ? {} : { fieldId: null, fieldSize: null }
  return { fieldId: field.fieldId, fieldSize: field.size }
}
