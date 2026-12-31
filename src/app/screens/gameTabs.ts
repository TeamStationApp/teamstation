import type { GameDetail } from '../../common/api'
import { withLeaving } from '../components/withLeaving'
import { lstrings } from '../locales/strings'
import { scoringEntry } from '../scoring/isUnscoredGame'
import {
  type EventTabState,
  type GameSection,
  gameSectionOrder
} from './eventTabPolicy'

export type GameTab =
  'recap' | 'info' | 'boxScore' | 'watch' | 'plays' | 'score' | 'coach' | 'dj'

export interface GameTabPill {
  id: GameTab
  label: string
}

export interface HeroReplay {
  kind: 'live' | 'replay'
  label: string
}

export interface GameAction {
  id: 'score' | 'record' | 'coach' | 'dj'
  label: string
}

export interface GameTabsInput {
  game: Pick<
    GameDetail,
    | 'canScore'
    | 'canDj'
    | 'assignedRoles'
    | 'coachSides'
    | 'scoreboard'
    | 'linescore'
    | 'homeScore'
    | 'awayScore'
    | 'status'
    | 'scoringOwner'
    | 'videos'
    | 'replayable'
    | 'nonMemberView'
  > &
    EventTabState & { hasRecap?: boolean }
  /** Present when this device can record and the viewer may film the game. */
  onRecordGame?: () => void
  /** Present where the app can open Coach Game. */
  onCoachGame?: () => void
  /** Present when this platform supports the DJ screen. */
  onDjGame?: () => void
  now?: number
}

/** A game shows its Plays from the first recorded pitch. */
export function hasPlaysPill(
  game: Pick<GameTabsInput['game'], 'eventKind' | 'hasScoringEvents'>
): boolean {
  return game.eventKind !== 'event' && game.hasScoringEvents === true
}

/** A final game with plays has a written recap, its first pill. */
export function hasRecapPill(
  game: Pick<GameTabsInput['game'], 'eventKind' | 'hasRecap'>
): boolean {
  return game.eventKind !== 'event' && game.hasRecap === true
}

const sectionLabel: Record<GameSection, string> = {
  recap: lstrings.game_recap,
  info: 'Info',
  boxScore: lstrings.game_box_score,
  watch: lstrings.game_videos
}

/** The game's plays, after Videos; also the Tess sitemap's `?tab=plays`. */
const PLAYS_TAB: GameTabPill = { id: 'plays', label: lstrings.game_plays }

/**
 * The content pills across a game, left to right. Settings lives in the gear;
 * Live / Replay is the hero's own button (`heroReplay`), never a section.
 */
export function gameTabs(input: GameTabsInput): GameTabPill[] {
  const { game } = input
  const info: GameTabPill = { id: 'info', label: 'Info' }
  if (game.eventKind === 'event') return [info]
  const pills: GameTabPill[] = gameSectionOrder(game, input.now).map(id => ({
    id,
    label: sectionLabel[id]
  }))
  // The game's plays, from its first recorded pitch (the at-bat in progress
  // included), right after Videos. Never a section a reader lands on.
  const videos = pills.findIndex(item => item.id === 'watch')
  if (hasPlaysPill(game))
    pills.splice(videos < 0 ? pills.length : videos + 1, 0, PLAYS_TAB)
  return pills
}

/**
 * Where a section's pill stands in the strip, from 1, for which way its page
 * slides; -1 where it has none.
 * A pill that has just gone still counts, where it was among those `before`:
 * the section that takes over from it then has a place of its own beside it,
 * and slides in as for a tap. A section that takes over from another `shown`
 * as the strip changes its order stands to the side of it that the new order
 * has it on, even where the two have the same place, as the first before and
 * the first after.
 */
export function sectionIndex(
  before: readonly GameTabPill[],
  pills: readonly GameTabPill[],
  id: GameTab,
  shown?: { id: GameTab; index: number }
): number {
  const order = withLeaving(before, pills, pill => pill.id)
  const place = (of: GameTab): number =>
    order.findIndex(pill => pill.id === of) + 1
  const index = place(id)
  if (index === 0) return -1
  const from = shown == null || shown.id === id ? 0 : place(shown.id)
  if (shown == null || from === 0) return index
  const right = index > from
  if (index > shown.index === right && index !== shown.index) return index
  // Halved to the left: a place is never below nothing, which is none.
  return right ? shown.index + 1 : shown.index / 2
}

/**
 * The hero's Live / Replay button: the same for members, non-members and the
 * signed out, once something TeamStation scored is stored. Followed live
 * while it is scored, replayed once it is over. Who may open it is the game
 * page's business (a non-member gets the membership sheet), and the replay
 * itself still refuses a non-member (`isReplayable`).
 */
export function heroReplay(
  game: Pick<GameDetail, 'status' | 'replayable'> &
    Pick<EventTabState, 'eventKind'>
): HeroReplay | null {
  if (game.eventKind === 'event' || !game.replayable) return null
  if (game.status === 'inProgress')
    return { kind: 'live', label: lstrings.game_live }
  if (game.status === 'final')
    return { kind: 'replay', label: lstrings.game_replay }
  return null
}

/**
 * Assigned coaching sides only, as a coach or an assistant; administrative
 * permission is not a UI role.
 */
export function heroCoachSides(
  game: GameTabsInput['game']
): Array<'away' | 'home'> {
  return game.coachSides.filter(
    side =>
      game.assignedRoles[side].includes('coach') ||
      game.assignedRoles[side].includes('assistant')
  )
}

/**
 * Hero actions require an assigned role as well as the existing capability.
 * A finished game has none of them, whoever looks.
 */
export function gameActions(input: GameTabsInput): GameAction[] {
  const { game, onRecordGame, onCoachGame, onDjGame } = input
  if (game.eventKind === 'event' || game.status === 'final') return []
  const actions: GameAction[] = []
  const assigned = [...game.assignedRoles.away, ...game.assignedRoles.home]
  const scoringAvailable =
    scoringEntry(game) != null || game.scoreboard?.open === true
  if (scoringAvailable && game.canScore && assigned.includes('scorekeeper'))
    actions.push({ id: 'score', label: lstrings.game_hero_score })
  if (onRecordGame != null && assigned.includes('videographer'))
    actions.push({ id: 'record', label: lstrings.game_hero_record })
  if (scoringAvailable) {
    if (heroCoachSides(game).length > 0 && onCoachGame != null)
      actions.push({ id: 'coach', label: lstrings.game_hero_coach })
    if (game.canDj && assigned.includes('songkeeper') && onDjGame != null)
      actions.push({ id: 'dj', label: 'DJ' })
  }
  return actions
}
