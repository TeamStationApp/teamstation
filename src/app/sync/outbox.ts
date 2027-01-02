import { asMaybe, asObject, asOptional, asString, asValue } from 'cleaners'

import {
  liveEventsBody,
  parseStoredGame,
  REQUEST_DEADLINE_MS
} from '../../common/api'
import { HttpError, isUpdateRequired } from '../../common/errors'
import {
  normalizeTag,
  type TagDocument,
  tagMetadata
} from '../../common/eventTags'
import {
  answeredRules,
  asGameRulesForGame,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import type { HomeRunAnswer } from '../../common/gameRules/stored'
import { rulesSummary } from '../../common/gameRules/summary'
import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import { playerAddToldWords } from '../../common/notifications'
import {
  placeholderSuffix,
  placeholderTeamName
} from '../../common/placeholderNames'
import { PLAYER_NAME_PRIVACY } from '../../common/playerNamePrivacy'
import type { NewRosterPlayer } from '../../common/playerSettings'
import { FOLD_VERSION } from '../../common/scoring/actions'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import { FINAL_INDEX } from '../../common/scoring/gumbo'
import {
  sameScoringMutation,
  type ScoringMutation
} from '../../common/scoring/scoringMutation'
import {
  type LineupRecovery,
  type SaveChange,
  type SaveHandoff,
  ScoringSession,
  type SessionContext,
  type SessionLog,
  STEAL_NOT_RECORDED,
  type StoredGame
} from '../../common/scoring/session'
import { pregameRecord } from '../../common/scoring/sideSwap'
import { swappedDocuments } from '../../common/scoring/swapDocuments'
import {
  asGameRulesAnswer,
  checkHomeRunAnswer,
  foldsAlike,
  foldsLikeBaseball,
  type GameRulesAnswer
} from '../../common/servedGameRules'
import { userIdOfGumbo } from '../../common/userId'
import { lstrings } from '../locales/strings'
import type { ScoredOn } from '../scoring/scoringSource'
import {
  type CacheTransaction,
  type DocumentStore,
  type OutboxRow,
  type OutboxState,
  serverBodyOf,
  type StoredDocument
} from './cacheStore'
import {
  candidatesKey,
  documentKeyOf,
  eventsKey,
  fullRosterKey,
  gameKey,
  gameRulesKey,
  lineupsKey,
  rosterKey
} from './documentKeys'
import { EDITS_PLACE } from './editsPlace'
import {
  appliedEvents,
  appliedLineups,
  isLocal,
  type LandedIds,
  LOCAL_PREFIX,
  localRosterEntry,
  namedLocalIds,
  plainEntry,
  renamedEvents,
  renamedGuestEntry,
  skipsScoringOverlay,
  withServerIds
} from './optimistic'
import { localTagRevision, nextLocalTagRevision } from './tagRevisions'

/**
 * The phone's queue of writes the server has not answered: a roster player
 * made, a lineup saved, a live play posted. Each is written onto the phone's
 * documents as it is queued, in the same SQLite transaction, and sent later
 * in order, with one `Idempotency-Key` however many times it is sent.
 *
 * Rows go in chains, `game:<gameId>` and `team:<teamId>`. One drain sends at
 * a time: the oldest row of each chain, the lowest `seq` first, and nothing
 * of a chain while an earlier row of it is unfinished.
 *
 * - A 2xx deletes the row and stores its answer on the documents it wrote,
 *   with the chain's later rows written over it again.
 * - No signal or a 5xx returns it to `pending` and waits 1s, 2s, 4s, 8s,
 *   then 15s, each up to a fifth longer, before the next send; a 2xx
 *   resets the wait.
 * - A 401 returns it to `pending` and sends nothing until the token changes.
 * - A stale 409 on a game parks that game's chain; any other 4xx is dead.
 *   Either stops that chain, and a row that waits for a player whose create
 *   is held parks too. Every other chain keeps draining. A game-only
 *   player's rename the server refuses is dropped alone: its game's chain
 *   keeps draining, and the documents it wrote are read again.
 *
 * A game's write with nothing of its chain ahead of it is sent at once, as
 * any write is, and its caller (the scoring session) takes the server's
 * answer: accepted, superseded, refused. A send that finds no signal, or
 * no answer within the request deadline, is queued as it was sent and
 * answered from the phone's documents. A swap of home and away and an event
 * tag are always queued: the scoring screen opens the swapped copy, and
 * closes the tag editor, before the server has answered.
 *
 * When another device's swap or reset of a game is accepted first, the
 * game's chain is given up (`giveUp`): nothing more of it is sent, what of
 * it is on its way is answered as the server judges it, and the rest is
 * dropped and counted, and the game read again.
 *
 * The drain runs when woken: the app coming to the front, the network
 * coming back, any request that succeeded. It never runs in the background.
 */

/**
 * The names of the players a queued write's body names, by gumbo id, kept on
 * the phone beside it and never sent.
 */
export type DeviceNames = Record<string, string>

/** A write the phone queues when the server cannot answer it. */
export type QueuedCall =
  | { kind: 'roster'; teamId: string; path: string; body: unknown }
  | { kind: 'lineups'; gameId: string; path: string; body: unknown }
  | {
      kind: 'events'
      gameId: string
      path: string
      body: unknown
      /** The names of the players its plays name, which the body holds none of. */
      names?: DeviceNames
      /** The session's whole log as the save leaves it, never sent. */
      log?: SessionLog
      lineupRecovery?: LineupRecovery
    }
  | {
      /** A game-only player's name corrected: `PUT`, on the game's chain. */
      kind: 'guestRename'
      gameId: string
      userId: string
      path: string
      body: unknown
      /** The player's gumbo id, and the name he is given. */
      names?: DeviceNames
    }
  | {
      /**
       * A player left off one side of a game, or put back: `PUT`, on the
       * game's chain. Queued only by a screen that does not wait.
       */
      kind: 'unroster'
      gameId: string
      path: string
      body: unknown
    }
  | {
      /**
       * A game-only player made on the phone: `POST` of a guest with no
       * `userId`, on the game's chain. Queued only by a screen that does not
       * wait; he has a gumbo id of the phone's until the server's lands.
       */
      kind: 'guestPlayer'
      gameId: string
      path: string
      body: unknown
    }
  | {
      /**
       * A person who already exists put on a team's roster, or on one side
       * of a game: `POST` with his `userId`, on the team's or the game's
       * chain. Queued only by a screen that does not wait. `names` holds
       * his short name by user id, and by gumbo id when he has one, and
       * beside a name full only for this reader its `nameFormat` and the
       * public label, `compactName` and `compactFormat`.
       */
      kind: 'existingPlayer'
      teamId?: string
      gameId?: string
      path: string
      body: unknown
      names?: DeviceNames
    }
  | {
      /**
       * Home and away swapped from the scoring screen: `POST`, on the game's
       * chain, behind every write already queued for it. Its body names the
       * sides as the phone read them and the `effect` the scorer confirmed;
       * a reset is sent with the plays digest and generation of the game's
       * last answer from the server.
       */
      kind: 'swapSides'
      gameId: string
      path: string
      body: unknown
    }
  | {
      /**
       * Whose home run limit applies, answered at game start: `PUT`, on the
       * game's chain, ahead of the plays scored under it.
       */
      kind: 'rulesChoice'
      gameId: string
      path: string
      body: unknown
    }
  | {
      /** A tag put on a play or one of its events, or taken off (`DELETE`). */
      kind: 'eventTag'
      gameId: string
      targetId: string
      method: 'PUT' | 'DELETE'
      path: string
      body: unknown
    }

const ROSTER_PATH = /^\/teams\/([^/?]+)\/roster-players$/
const LINEUPS_PATH = /^\/games\/([^/?]+)\/lineups$/
const EVENTS_PATH = /^(\/games\/([^/?]+)\/events)(?:\?answer=edits)?$/
const GUEST_PATH = /^\/games\/([^/?]+)\/guest-players\/([^/?]+)$/
const GUESTS_PATH = /^\/games\/([^/?]+)\/guest-players$/
const UNROSTER_PATH = /^\/games\/([^/?]+)\/unroster$/
const RULES_CHOICE_PATH = /^\/games\/([^/?]+)\/rules\/choices$/
const SWAP_PATH = /^\/games\/([^/?]+)\/swap-sides$/
const TAG_PATH = /^\/games\/([^/?]+)\/tags\/([^/?]+)$/

function decoded(id: string): string | undefined {
  try {
    return decodeURIComponent(id)
  } catch {
    return undefined
  }
}

/**
 * The queued write `method path` is, or none for a call that is not one:
 * a `POST` of a roster player, a lineup or a live post, or the `PUT` of a
 * game-only player's name or of the answer at game start. `names` are the
 * device's names kept beside it. `background`, from a screen that does not wait for the server, also
 * queues a player left off a game or put back (`unroster`), a game-only
 * player made (`guestPlayer`) and a person who already exists added
 * (`existingPlayer`); without it those go to the server as before. A tag
 * put or taken off is always one (`eventTag`); a swap of home and away only
 * with `queue` `swap` (`CachingClient.queueSwap`): Game Settings' swap goes
 * to the server.
 */
export function queuedCallOf(
  method: string,
  path: string,
  body: unknown,
  names?: DeviceNames,
  background = false,
  log?: SessionLog,
  queue?: 'swap'
): QueuedCall | undefined {
  const existing = body != null && typeof body === 'object' && 'userId' in body
  const tag =
    method === 'PUT' || method === 'DELETE' ? TAG_PATH.exec(path) : null
  const tagGame = tag == null ? undefined : decoded(tag[1])
  const targetId = tag == null ? undefined : decoded(tag[2])
  if (tagGame != null && targetId != null)
    return {
      kind: 'eventTag',
      gameId: tagGame,
      targetId,
      method: method as 'PUT' | 'DELETE',
      path,
      body: method === 'DELETE' ? null : body
    }
  const swap =
    queue === 'swap' && method === 'POST' ? SWAP_PATH.exec(path) : null
  const swapGame = swap == null ? undefined : decoded(swap[1])
  if (swapGame != null)
    return { kind: 'swapSides', gameId: swapGame, path, body }
  if (background) {
    const unroster = method === 'PUT' ? UNROSTER_PATH.exec(path) : null
    const unrosterGame = unroster == null ? undefined : decoded(unroster[1])
    if (unrosterGame != null)
      return { kind: 'unroster', gameId: unrosterGame, path, body }
    const guests = method === 'POST' ? GUESTS_PATH.exec(path) : null
    const guestsGame = guests == null ? undefined : decoded(guests[1])
    if (guestsGame != null)
      return existing
        ? {
            kind: 'existingPlayer',
            gameId: guestsGame,
            path,
            body,
            ...(names == null ? {} : { names })
          }
        : { kind: 'guestPlayer', gameId: guestsGame, path, body }
    const roster = method === 'POST' ? ROSTER_PATH.exec(path) : null
    const rosterTeam = roster == null ? undefined : decoded(roster[1])
    if (rosterTeam != null && existing)
      return {
        kind: 'existingPlayer',
        teamId: rosterTeam,
        path,
        body,
        ...(names == null ? {} : { names })
      }
  }
  if (method === 'PUT') {
    const choice = RULES_CHOICE_PATH.exec(path)
    const choiceGame = choice == null ? undefined : decoded(choice[1])
    if (choiceGame != null)
      return { kind: 'rulesChoice', gameId: choiceGame, path, body }
    const guest = GUEST_PATH.exec(path)
    const gameId = guest == null ? undefined : decoded(guest[1])
    const userId = guest == null ? undefined : decoded(guest[2])
    if (gameId == null || userId == null) return undefined
    return {
      kind: 'guestRename',
      gameId,
      userId,
      path,
      body,
      ...(names == null ? {} : { names })
    }
  }
  if (method !== 'POST') return undefined
  const roster = ROSTER_PATH.exec(path)
  const teamId = roster == null ? undefined : decoded(roster[1])
  // A player who already exists is added by id, after a search that needs
  // the server: only a player made on the phone waits in the queue, unless
  // the screen does not wait (above).
  if (teamId != null && !existing) return { kind: 'roster', teamId, path, body }
  const lineups = LINEUPS_PATH.exec(path)
  const lineupsGame = lineups == null ? undefined : decoded(lineups[1])
  if (lineupsGame != null)
    return { kind: 'lineups', gameId: lineupsGame, path, body }
  const events = EVENTS_PATH.exec(path)
  const eventsGame = events == null ? undefined : decoded(events[2])
  // Only a live post, a play at a time, is queued. It is sent asking for no
  // `answer`, so the server answers every play: the answer is written as the
  // phone's copy of the game, and the writes queued behind it are applied
  // onto that, which needs the whole list.
  if (
    events != null &&
    eventsGame != null &&
    (body as { mode?: unknown })?.mode === 'live'
  )
    return {
      kind: 'events',
      gameId: eventsGame,
      path: events[1],
      body,
      ...(names == null ? {} : { names }),
      ...(log == null ? {} : { log })
    }
  return undefined
}

/** The method a queued write is sent with. */
export function methodOf(call: QueuedCall): 'POST' | 'PUT' | 'DELETE' {
  if (call.kind === 'eventTag') return call.method
  return call.kind === 'guestRename' ||
    call.kind === 'unroster' ||
    call.kind === 'rulesChoice'
    ? 'PUT'
    : 'POST'
}

/** What a queued write sends as its body: none for a `DELETE`. */
function sentBody(call: QueuedCall, body: unknown): unknown {
  return methodOf(call) === 'DELETE' ? undefined : body
}

/**
 * `body` as `Outbox.prepared` would send it, for a send that cannot read the
 * file: never the `effect` a swap's scorer confirmed, which is the phone's
 * own (a reset goes with the plays digest and generation `queueSwap` put
 * in it), and never a digest the phone made. Without the file there are no
 * server ids to put in place of the phone's.
 */
export function preparedWithoutStore(call: QueuedCall, body: unknown): unknown {
  if (call.kind === 'swapSides') {
    if (!isJson(body) || !('effect' in body)) return body
    const { effect: _effect, ...rest } = body
    return rest
  }
  const field = baseField(call)
  if (field == null || (call.kind !== 'lineups' && call.kind !== 'events'))
    return body
  if (!isJson(body)) return body
  const sent = call.kind === 'events' ? asSent(body) : body
  const { [field]: base, ...rest } = sent
  if (!isLocal(base)) return sent
  return field === 'base' ? { ...rest, base: '' } : rest
}

/** The body a send that cannot read the file sends. */
function sentWithoutStore(call: QueuedCall): unknown {
  return sentBody(call, preparedWithoutStore(call, call.body))
}

export function chainOf(call: QueuedCall): string {
  if (call.kind === 'roster') return `team:${call.teamId}`
  if (call.kind === 'existingPlayer')
    return call.teamId != null ? `team:${call.teamId}` : `game:${call.gameId}`
  return `game:${call.gameId}`
}

/**
 * `value` with a placeholder in place of the player the phone gave `from`:
 * his gumbo id and user ids turned to the placeholder's, and wherever an
 * entry names him, the placeholder's name.
 */
function standInFor(
  value: unknown,
  from: number,
  userId: string,
  to: { localId: number; name: string; first: string; last: string }
): unknown {
  const toUser = userIdOfGumbo(to.localId)
  const swapped = withServerIds(
    value,
    new Map([[from, { serverId: to.localId, userId: toUser }]])
  )
  const walk = (raw: unknown): unknown => {
    if (typeof raw === 'string')
      return raw === userId && userId !== '' ? toUser : raw
    if (Array.isArray(raw)) return raw.map(walk)
    if (raw == null || typeof raw !== 'object') return raw
    const entry = Object.fromEntries(
      Object.entries(raw).map(([key, item]) => [key, walk(item)])
    )
    if (entry.id !== to.localId && entry.gumboId !== to.localId) return entry
    const named: Json = { ...entry }
    if ('fullName' in named) named.fullName = to.name
    if ('name' in named && typeof named.name === 'string') named.name = to.name
    if ('shortName' in named) named.shortName = to.name
    if ('firstName' in named) named.firstName = to.first
    if ('lastName' in named) named.lastName = to.last
    if ('nameDetails' in named)
      named.nameDetails = {
        firstName: to.first,
        lastName: to.last,
        displayName: to.name
      }
    return named
  }
  return walk(swapped)
}

/** The device's names a row of `call` keeps beside its body, as JSON. */
function namesOf(call: QueuedCall): string | null {
  return call.kind === 'events' ||
    call.kind === 'guestRename' ||
    call.kind === 'existingPlayer'
    ? call.names == null
      ? null
      : JSON.stringify(call.names)
    : null
}

/** The session log a queued save of plays keeps beside it, as JSON. */
function logOf(call: QueuedCall): string | null {
  return call.kind === 'events' && call.log != null
    ? JSON.stringify(call.log)
    : null
}

/** Whether `call` is queued only by a screen that does not wait. */
function backgroundOnly(call: QueuedCall): boolean {
  return (
    call.kind === 'unroster' ||
    call.kind === 'guestPlayer' ||
    call.kind === 'existingPlayer'
  )
}

/** The row id of a player's create: what a write naming him waits for. */
const createRowId = (localId: number): string => `player-${localId}`

/**
 * The direct sends a swap or a tag behind them wrote onto the documents
 * (`written`, with the phone's answer to each) or found written as they were
 * sent (`builtOn`).
 */
interface WrittenAhead {
  written: Array<{ rowId: string; answer: unknown }>
  builtOn: string[]
}

/** Why a write waits for good: a player it names was given up on. */
export const LOST_PLAYER_MESSAGE = `A player this names was not saved, and was taken ${EDITS_PLACE.takenOff}.`

/** Why a swap or tag cannot be queued: the game is not stored here yet. */
export const GAME_NOT_STORED_MESSAGE = `This game is not ${EDITS_PLACE.stored} yet. Try again in a moment.`

const localIdOfRow = (id: string): number | undefined => {
  const match = /^player-(\d+)$/.exec(id)
  return match == null ? undefined : Number(match[1])
}

/** How long a send holds its row before another process may send it. */
export const LEASE_MS = 60_000
/** The waits after a send that could not be answered, the last repeating. */
export const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000]
/** Each wait is up to this much longer, so phones do not retry in step. */
export const JITTER = 0.2

/** A game or team whose queue has stopped, and why. */
export interface HeldChain {
  state: Extract<OutboxState, 'parked' | 'dead'>
  /** The server's message, for the screen that owns the game. */
  message: string | null
  /**
   * `player`: parked behind a player it names whose create the server
   * refused, or the phone gave up; `message` is why. A park with no cause is
   * a stale lineup.
   */
  cause?: 'player'
}

/** What the shell shows of the queue. */
export interface OutboxSummary {
  /** Writes still on the phone, sent or not. */
  count: number
  /** Those writes by chain (`game:<id>`, `team:<id>`): a game's own wait. */
  chains: Record<string, number>
  /** Each game whose queue is held, by its id. */
  games: Record<string, HeldChain>
  /** Each team whose queue of new players is held, by its id. */
  teams: Record<string, HeldChain>
  /**
   * The swaps of home and away still on the phone, by game id; absent when
   * there are none. Until they are sent the server's copy of that game has
   * other sides, or another play generation, than the phone's.
   */
  swaps?: Record<string, number>
  /**
   * Direct sends on their way: written onto the documents and not yet
   * answered, so not in `count` or on the banner. Absent when there are
   * none. On the web, closing the tab now loses them.
   */
  inFlight?: number
}

export type OutboxListener = (summary: OutboxSummary) => void

/** What a discard came to (`Outbox.discardOutcome`). */
export type DiscardOutcome = 'inflight' | 'arrived' | 'pending'

/**
 * Something a queued write came to that its screen should say, once it is
 * known: the screen already showed the phone's answer and moved on. Names
 * the game, or the team, whose screen says it.
 */
export interface OutboxNotice {
  gameId?: string
  teamId?: string
  message: string
  /** Canonical scoring is readable after the last queued event lands. */
  reconcileScoring?: true
  /** The queued input definitively rejected in favor of another scorer. */
  rejectedScoring?: ScoringMutation
  /**
   * Writes queued after it that named a player the phone gave up were
   * dropped, and the game read from the server again: a screen holding
   * him reads the game again too.
   */
  reread?: true
  /**
   * The write landed as asked: a confirmation, and nothing needs reading
   * again.
   */
  added?: true
}

/** What one landing found to do once its transaction commits. */
interface Landing {
  notices: OutboxNotice[]
  /** Paths to read from the server again. */
  reads: string[]
  /** A play has beaten the refused save, steals put back: it lands. */
  beaten?: true
}

export type OutboxNoticeListener = (notice: OutboxNotice) => void

/** A queued lineup another device changed later: the server's stands. */
export const NEWER_LINEUP_MESSAGE =
  'Another device changed this lineup later; theirs is shown.'
/** A lineup change saved with scoring that lost, which could not go back. */
export const LINEUP_NOT_RECORDED =
  'The play moved on, so the lineup change was not recorded.'
/** An add of somebody who exists that waits on approval, as its sheet says. */
export const PENDING_APPROVAL_MESSAGE =
  'This needs approval first. Use a placeholder for this game.'
/** The same, once writes already naming him were given a placeholder. */
export const STAND_IN_MESSAGE =
  'A player you added needs approval first. A placeholder plays for him in this game.'

export interface OutboxOptions {
  /** The open cache, or none. */
  store: () => Promise<DocumentStore | undefined>
  /**
   * How long a request waits for its answer to begin: the client's, so a
   * give-up holds the scorer no longer than its requests wait.
   * `REQUEST_DEADLINE_MS` when not given.
   */
  requestDeadlineMs?: number
  /**
   * Told when `giveUp`'s deadline cuts off a send or read of the chain that
   * had no answer: as a request that misses its own deadline, its
   * connection may have stopped answering.
   */
  onCutOff?: () => void
  /**
   * Sends one request, with `Idempotency-Key` when `key` is set, and answers
   * the server's JSON or throws its `HttpError`. `signal` aborts it: a
   * chain `giveUp` stopped waiting for.
   */
  send: (
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    key: string | undefined,
    signal?: AbortSignal
  ) => Promise<unknown>
  /** The session's token now: after a 401 the drain waits for another. */
  token: () => string | undefined
  /**
   * Whether the file is still the session's to send from, asked again just
   * before each send. Always, when not given.
   */
  owns?: () => boolean
  /**
   * Reads `path` from the server into its document: what a discard or a
   * reused key dropped comes back from there. Throws when it does not;
   * `signal` aborts it, as `giveUp`'s deadline does.
   */
  read?: (path: string, signal?: AbortSignal) => Promise<void>
  /**
   * Whether a save of a game's plays a build of fold `foldVersion` queued may go as
   * it was queued: whether that build folded the game as this one does
   * (`olderSaveFoldsAlike`). Such a save that may not waits, parked, and so
   * does every one while this is not given. Throws as a send would when it
   * cannot read the server.
   */
  olderSave?: (
    gameId: string,
    foldVersion: number | null,
    signal?: AbortSignal
  ) => Promise<boolean>
  /**
   * The game as this build folds it once the log a save kept beside it is
   * played again on the server's plays (`rebuildGameEvents`), or null when
   * the server's log is not where that one began. Folded with `rules` when
   * given, else with the rules of the phone's copy of the game, and posting
   * them. A save an older build queued with its log, or one refused for
   * rules the game no longer folds with, is sent as this; without this, it
   * waits, parked. Played on the game with `homeTeamId` at home when given:
   * a swap queued behind the log has already turned the phone's copy round.
   * While the server's game is still the one of `scoredOn`, what the log's
   * Undo took off it is taken off. Throws as a send would when it cannot read
   * the server.
   */
  rebuildEvents?: (
    gameId: string,
    log: SessionLog,
    signal?: AbortSignal,
    rules?: GameRulesForGame,
    homeTeamId?: string,
    scoredOn?: ScoredOn
  ) => Promise<SaveChange | null>
  /**
   * A fresh server read, bypassing pending optimistic documents; `signal`
   * aborts it, as `giveUp`'s deadline does.
   */
  readCanonical?: (
    gameId: string,
    signal?: AbortSignal
  ) => Promise<{ game: unknown; events: unknown }>
  now?: () => number
  random?: () => number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

/**
 * Why a save an older build queued waits: the game was scored since on a
 * newer build in a way the older one read wrongly.
 */
export const OLDER_SAVE_HELD =
  'These plays were saved on an older version of TeamStation, and the game has been scored on a newer one since. They cannot be saved as they are.'

export const UNVERIFIED_SCORING_HELD =
  'These offline plays were saved by an older version of TeamStation. Their starting score cannot be verified. They are kept on this device; review the server score before discarding them.'

type Outcome =
  | { kind: 'ok'; answer: unknown }
  | { kind: 'newer' }
  /**
   * Sent again later. `network`: no signal. `shared`: the server asked the
   * phone to slow down (a rate limit, or unavailable), which is no one
   * chain's, so every chain waits it out together.
   */
  | { kind: 'retry'; network: boolean; shared?: boolean }
  | { kind: 'auth' }
  | { kind: 'update' }
  /**
   * Held. `rulesChanged`: the game locked other rules than the save was
   * folded with, which `rules` are.
   */
  | {
      kind: 'park'
      message: string
      reason?: 'rulesChanged'
      rules?: GameRulesForGame
    }
  | { kind: 'dead'; message: string }
  | { kind: 'reused' }

/** What a failed send means for the row, by the error it threw. */
function outcomeOf(error: unknown, call: QueuedCall): Outcome {
  if (!(error instanceof HttpError))
    return {
      kind: 'dead',
      message: error instanceof Error ? error.message : String(error)
    }
  if (error.code === 'offline') return { kind: 'retry', network: true }
  // This build is older than the server reads: the write waits on the phone
  // for the update, which sends it.
  if (isUpdateRequired(error)) return { kind: 'update' }
  if (error.code === 'rateLimited' || error.status === 503)
    return { kind: 'retry', network: false, shared: true }
  if (error.status >= 500) return { kind: 'retry', network: false }
  if (error.code === 'unauthorized') return { kind: 'auth' }
  // The key went with another body once: the change may have landed under
  // it. Not a refusal to show, and not one to send again.
  if (error.code === 'idempotencyKeyReused') return { kind: 'reused' }
  const details = error.details as
    | {
        stale?: unknown
        retry?: unknown
        newer?: unknown
        reason?: unknown
        rules?: unknown
      }
    | null
    | undefined
  // A lineup changed later on another device than this one was: the
  // server's stands, and this write is dropped, not held.
  if (error.code === 'conflict' && details?.newer === true)
    return { kind: 'newer' }
  // A conflict the server says to send again as it is: the game moved while
  // it saved (a lineup save that raced another write). Waited for, as a 5xx.
  if (error.code === 'conflict' && details?.retry === true)
    return { kind: 'retry', network: false }
  const stale = details?.stale === true
  if (error.code === 'conflict' && stale && call.kind !== 'roster') {
    // The game locked other rules than the save was folded with: the ones
    // it holds come with the refusal, to rebuild the save under.
    const rules =
      details?.reason === 'rulesChanged'
        ? asGameRulesForGame(details.rules)
        : null
    return rules == null
      ? { kind: 'park', message: error.message }
      : { kind: 'park', message: error.message, reason: 'rulesChanged', rules }
  }
  return { kind: 'dead', message: error.message }
}

/**
 * Whether a read that came to `outcome` may yet succeed: once there is signal,
 * a sign-in, or an update of the app.
 */
function mayYetSucceed({ kind }: Outcome): boolean {
  return kind === 'retry' || kind === 'auth' || kind === 'update'
}

/** A failure a queued write survives: no signal, a 5xx, too many requests. */
function isRetryable(error: unknown, call: QueuedCall): boolean {
  return outcomeOf(error, call).kind === 'retry'
}

const isHeld = (state: OutboxState): boolean =>
  state === 'parked' || state === 'dead'

/**
 * Settles once `signal` aborts: a request `giveUp` stopped waiting for at its
 * deadline, whatever the request itself does with the signal.
 */
async function cutOff(signal: AbortSignal): Promise<void> {
  await new Promise<void>(resolve => {
    if (signal.aborted) resolve()
    else
      signal.addEventListener(
        'abort',
        () => {
          resolve()
        },
        { once: true }
      )
  })
}

/** What a drain's send cut off at `giveUp`'s deadline answers. */
const CUT = Symbol('cut')

/** A direct send let go, its request still out: whether the server took it. */
interface ReleasedSend {
  chain: string
  /** Whether the server took it; `undefined` when nothing came to say. */
  kept: Promise<boolean | undefined>
}

/**
 * What `giveUp` gave up of a chain: `lost`, the rows the server did not
 * take, and `unsure`, the rows sent with no answer whose fate the server's
 * copy read after does not tell, which may or may not have been kept.
 */
export interface GivenUp {
  lost: number
  unsure: number
}

/** A save of scoring with an identity of its own, which `cutFate` can judge. */
function judgedByServer(row: OutboxRow): boolean {
  if (callOfRow(row).kind !== 'events') return false
  try {
    return parsed(row.body).scoringMutation != null
  } catch {
    return false
  }
}

/**
 * What a save of plays a give-up drops did, by the server's copy of the
 * game's events read after, whether it was sent or not: `kept` when the
 * game's accepted scoring is the save's own; `lost` when it is still the
 * scoring the save was built on (the server took nothing of it, which would
 * have moved it on), when the save was built on one already found `lost`
 * (`lostBefore`, the saves queued ahead of it, in order), or when the plays
 * were reset since; else `unsure`. A row that is no save of plays, or with
 * no events read back, is `unsure`.
 */
function cutFate(
  row: OutboxRow,
  events: Json | undefined,
  lostBefore: readonly ScoringMutation[] = []
): 'kept' | 'lost' | 'unsure' {
  if (events == null || callOfRow(row).kind !== 'events') return 'unsure'
  const body = parsed(row.body)
  const server = (events.scoringMutation ?? undefined) as
    ScoringMutation | undefined
  const own = (body.scoringMutation ?? undefined) as ScoringMutation | undefined
  if (own != null && sameScoringMutation(own, server)) return 'kept'
  if (
    typeof body.generation === 'number' &&
    typeof events.generation === 'number' &&
    body.generation !== events.generation
  )
    return 'lost'
  // Only a save with a scoring identity of its own moves the game's on.
  if (own != null && 'scoringBase' in body) {
    const base = (body.scoringBase ?? undefined) as ScoringMutation | undefined
    if (sameScoringMutation(base, server)) return 'lost'
    // Built on a save the server never took: neither could it take this.
    if (
      base != null &&
      lostBefore.some(lost => sameScoringMutation(base, lost))
    )
      return 'lost'
  }
  return 'unsure'
}

/**
 * The rows giving up `chain` drops: all of its own, and a held create one of
 * them waits for that no row of another chain left behind waits for too.
 */
function droppedWith(rows: OutboxRow[], chain: string): Set<string> {
  const own = rows.filter(row => row.chain === chain)
  const byId = new Map(rows.map(row => [row.id, row]))
  const dropped = new Set(own.map(row => row.id))
  for (const row of own)
    for (const id of row.dependsOn) {
      const create = byId.get(id)
      if (create == null || !isHeld(create.state)) continue
      const sharedWith = rows.some(
        other =>
          !dropped.has(other.id) &&
          other.chain !== chain &&
          other.chain !== create.chain &&
          other.dependsOn.includes(id)
      )
      if (!sharedWith) dropped.add(id)
    }
  return dropped
}

type Json = Record<string, unknown>

/** A requeue that found its write already put ahead by a swap or a tag. */
const AHEAD = Symbol('ahead')

/** What a drain's read for a row is keyed by, after the row's own key. */
const READ_SUFFIX = ':read'

/** How many of a person's recent tags the server lists (`tagChoices`). */
const RECENT_TAGS = 10

const parsed = (text: string): Json => {
  const raw: unknown = JSON.parse(text)
  return raw != null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Json)
    : {}
}

/** Fold versions describe replay rules, not the observed-base wire contract. */
function missingScoringBase(row: OutboxRow): boolean {
  const body = parsed(row.body)
  return body.mode === 'live' && body.scoringBase === undefined
}

/** The field a game write names the lineups digest it was built on in. */
function baseField(call: QueuedCall): 'base' | 'lineupsBase' | undefined {
  return call.kind === 'lineups'
    ? 'base'
    : call.kind === 'events'
      ? 'lineupsBase'
      : undefined
}

/** The device names a row keeps beside its body. */
/** The gumbo id somebody who exists already has, as his add names it. */
function knownGumboId(
  call: Extract<QueuedCall, { kind: 'existingPlayer' }>
): number | undefined {
  return Object.keys(call.names ?? {})
    .map(Number)
    .find(id => Number.isSafeInteger(id) && id > 0)
}

/** The notice an existing player's add was answered with: who was told. */
const asAddNotice = asMaybe(
  asObject({
    requestId: asString,
    told: asOptional(asValue('guardians', 'player', 'coaches'))
  })
)

function namesOfRow(row: OutboxRow): DeviceNames | undefined {
  if (row.names == null) return undefined
  const raw = parsed(row.names)
  return Object.fromEntries(
    Object.entries(raw).filter(
      (pair): pair is [string, string] => typeof pair[1] === 'string'
    )
  )
}

/**
 * What a drain made of a game's saves an older build queued: the game as
 * this build folds it, rebuilt from its log, or null where it could not be;
 * or, with no log, whether that build folded the game alike.
 */
interface OlderVerdict {
  change?: SaveChange | null
  alike?: boolean
  /** What `coverOf` said before it was rebuilt: it holds no later play. */
  cover?: string
  /** The rules it was rebuilt under, when not the phone's copy's. */
  rules?: GameRulesForGame
  /** The row whose log it was rebuilt from, by `seq`. */
  upTo?: number
}

/** The session log a queued save of plays kept, when it kept a readable one. */
function logOfRow(row: OutboxRow): SessionLog | undefined {
  if (row.log == null) return undefined
  const raw = parsed(row.log) as Partial<SessionLog>
  if (!Array.isArray(raw.actions) || !Array.isArray(raw.times)) return undefined
  return { actions: raw.actions, times: raw.times }
}

/**
 * Whether a queued row swaps a game's sides, by its path alone: a save's body
 * holds the game's every play so far, too much to parse for its kind.
 */
const isSwapRow = (row: Pick<OutboxRow, 'method' | 'path'>): boolean =>
  row.method === 'POST' && SWAP_PATH.test(row.path)

/** Whether a queued row is a save of plays, told without reading its body. */
const isEventsRow = (row: Pick<OutboxRow, 'method' | 'path'>): boolean =>
  row.method === 'POST' && EVENTS_PATH.test(row.path)

/** The first swap queued behind `row` in its chain's `rows`, if any. */
const swapBehind = (
  rows: OutboxRow[],
  row: Pick<OutboxRow, 'id'>
): OutboxRow | undefined =>
  rows.slice(rows.findIndex(({ id }) => id === row.id) + 1).find(isSwapRow)

/** The `rows` of `row`'s chain on its side of the next swap behind it. */
const aheadOfSwap = (
  rows: OutboxRow[],
  row: Pick<OutboxRow, 'id'>
): OutboxRow[] => {
  const swap = swapBehind(rows, row)
  return swap == null ? rows : rows.slice(0, rows.indexOf(swap))
}

/**
 * What a rebuild of `row`'s side of its `chain` is made from: the swap it
 * ends at and the newest save of plays ahead of it. Another since, and the
 * rebuilt game lacks its plays.
 */
const coverOf = (chain: OutboxRow[], row: OutboxRow): string => {
  const saves = aheadOfSwap(chain, row).filter(isEventsRow)
  return JSON.stringify([swapBehind(chain, row)?.id, saves.at(-1)?.id])
}

/** One scoring identity in the other's place, or none for none. */
function sameBase(left: unknown, right: unknown): boolean {
  return left == null || right == null
    ? left == null && right == null
    : sameScoringMutation(left as ScoringMutation, right as ScoringMutation)
}

/**
 * The scoring identity a rebuilt save goes under: the newest of the saves it
 * replaces, which the next play builds on. None has one, or the server
 * already holds it, and it goes under its own: `replaces` is then the one
 * the next play builds on, for its landing to put the two together.
 */
function rebuiltIdentity(
  change: SaveChange,
  replaced: OutboxRow[],
  /** The phone's copy of the game's plays. */
  held: { body: string } | undefined
): Json {
  const own = replaced
    .map(row => parsed(row.body))
    .filter(body => body.scoringMutation != null)
    .at(-1)
  const identity = own?.scoringMutation as ScoringMutation | undefined
  if (
    change.scoringMutation == null ||
    identity == null ||
    sameScoringMutation(identity, change.scoringBase)
  )
    return {
      scoringMutation: change.scoringMutation,
      // One that carries `replaces` was never built on: what it names is.
      replaces:
        own?.replaces !== undefined
          ? own.replaces
          : (identity ??
            (held == null ? null : (parsed(held.body).scoringMutation ?? null)))
    }
  return {
    scoringMutation: {
      ...identity,
      frontier: change.scoringMutation.frontier
    },
    ...(own?.replaces === undefined ? {} : { replaces: own.replaces })
  }
}

/** The home team a queued swap was made from. */
function homeBefore(swap: OutboxRow | undefined): string | undefined {
  const home = swap == null ? undefined : parsed(swap.body).homeTeamId
  return typeof home === 'string' ? home : undefined
}

/** The call a queued row is. */
function callOfRow(row: OutboxRow): QueuedCall {
  const body = parsed(row.body)
  const names = namesOfRow(row)
  // A kind only a screen that does not wait queues reads as one whatever
  // the row says: such a call that fell back to a direct send kept it. A
  // swap on the queue was queued as one.
  return (queuedCallOf(
    row.method,
    row.path,
    body,
    names,
    row.background,
    undefined,
    'swap'
  ) ?? queuedCallOf(row.method, row.path, body, names, true))!
}

/**
 * A save's recovery record as its row keeps it. The record holds the whole
 * game, so what it holds to put back is written first, to be read alone.
 */
function recoveryText({ holds, ...recovery }: LineupRecovery): string {
  return JSON.stringify(holds == null ? recovery : { holds, ...recovery })
}

/** A save of a game's plays as it is queued. */
interface QueuedSave {
  row: OutboxRow
  call: Extract<QueuedCall, { kind: 'events' }>
}

/** What a row's recovery record holds to put back, or undefined for none. */
function holdsOf(row: OutboxRow): LineupRecovery['holds'] {
  if (row.lineupRecovery == null) return undefined
  const holds = /^\{"holds":"(\w+)"/.exec(row.lineupRecovery)?.[1]
  return (holds as LineupRecovery['holds']) ?? 'lineup'
}

/**
 * The whole recovery record of a row. One queued before games carried rules
 * has a context without them, and its game is baseball.
 */
function recoveryOfRow(row: OutboxRow): LineupRecovery | undefined {
  if (row.lineupRecovery == null) return undefined
  const recovery = JSON.parse(row.lineupRecovery) as LineupRecovery
  const context: Partial<LineupRecovery['context']> | undefined =
    recovery.context
  if (context == null) return recovery
  const rules = context.rules ?? BASEBALL_GAME_RULES
  return { ...recovery, context: { ...recovery.context, rules } }
}

/**
 * The rules the server's game, which names `served`, is read under beside a
 * save sent as `sent`. Undefined for the save's own: one that names none was
 * folded as Baseball, and names none still where the game folds like it.
 */
function winnerRules(
  sent: unknown,
  served: unknown
): GameRulesForGame | undefined {
  const rules = asGameRulesForGame(served)
  return rules != null &&
    ((sent as Json | null)?.rules !== undefined || !foldsLikeBaseball(rules))
    ? rules
    : undefined
}

/**
 * The recovery record of the save `change`, a game's queued saves played again
 * on the server's plays, which takes the place of `last` and those ahead of
 * it: the rebuild's own, from the game it played them on. Theirs are from
 * games the phone had, which the server may not. It is of the generation its
 * body still names, `last`'s: on a game reset since, neither has a place.
 */
function rebuiltRecovery(
  { deviceLineupRecovery: own }: SaveChange,
  last: OutboxRow
): string | null {
  if (own == null) return null
  const rejectedScoring = recoveryOfRow(last)?.rejectedScoring
  const { generation = own.baseline.generation } = parsed(
    last.body
  ) as unknown as SaveChange
  return recoveryText({
    ...own,
    baseline: { ...own.baseline, generation },
    ...(rejectedScoring == null ? {} : { rejectedScoring })
  })
}

/**
 * Those saves of `chain`, by id, queued ahead of the row `upTo` whose session
 * log lacks their plays: the log covers each that row was scored on, back from
 * it, and one of a screen given another game since is not among them. A save
 * that says nothing of what it was scored on counts as covered.
 */
function apartFromLog(chain: OutboxRow[], upTo = 0): Set<string> {
  const apart = new Set<string>()
  let base: ScoringMutation | null | undefined
  for (const other of [...chain].reverse()) {
    if (other.seq > upTo || callOfRow(other).kind !== 'events') continue
    const { scoringBase, scoringMutation } = parsed(
      other.body
    ) as unknown as SaveChange
    const names = [...(recoveryOfRow(other)?.lostAs ?? []), scoringMutation]
    if (
      base !== undefined &&
      scoringBase !== undefined &&
      scoringMutation != null &&
      !names.some(own => own != null && sameScoringMutation(own, base))
    )
      apart.add(other.id)
    else if (scoringBase !== undefined) base = scoringBase
  }
  return apart
}

/**
 * The game `row`'s save was scored on, where the log of the row `upTo` is of
 * that save and those on top of it alone: each names the one before it, and
 * a lineup change, which has no identity of its own, the one it was made on.
 * Undefined where one does not, or names nothing: that log may be of a
 * screen that never showed what the server has.
 */
function scoredOnOf(
  chain: OutboxRow[],
  row: OutboxRow,
  upTo: number
): ScoringMutation | undefined {
  let base: unknown
  for (const other of [...chain].reverse()) {
    if (other.seq > upTo || other.seq < row.seq || !isEventsRow(other)) continue
    const { scoringBase, scoringMutation, replaces } = parsed(other.body)
    const own = scoringMutation ?? scoringBase
    if (
      scoringBase == null ||
      (base !== undefined && !sameBase(own, base) && !sameBase(replaces, base))
    )
      return undefined
    base = scoringBase
  }
  return base as ScoringMutation | undefined
}

/** A row's recovery record once its moves are answered for: its lineup's. */
function withoutMoves(row: OutboxRow): string | null {
  const holds = holdsOf(row)
  return holds == null || holds === 'movement'
    ? null
    : row.lineupRecovery!.replace(/^\{"holds":"both",/, '{')
}

/** A row's recovery record once its lineup change is answered for: its moves'. */
function withoutLineup(row: OutboxRow): string | null {
  return holdsOf(row) === 'both'
    ? row.lineupRecovery!.replace(/^\{"holds":"both",/, '{"holds":"movement",')
    : holdsOf(row) === 'movement'
      ? row.lineupRecovery!
      : null
}

/**
 * The server's game is refused for good, or this build cannot read it or play
 * it back: no other try at the recovery helps. Told from a failure of the
 * phone's own store by where it is thrown (`replayed`), never by its words.
 */
class UnusableGame extends Error {}

/**
 * Runs `work`, which reads or replays games and touches no store: its failure
 * is the game's.
 */
async function replayed<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw new UnusableGame(String(error), { cause: error })
  }
}

/** The server's last answer a stored game holds, when this build can read it. */
function readableGame(
  document: StoredDocument | undefined
): StoredGame | undefined {
  const last = serverBodyOf(document)
  try {
    return last == null ? undefined : parseStoredGame(JSON.parse(last))
  } catch {
    return undefined
  }
}

/** What a queue's moves between pitches come to (`ScoringSession.queuedMoves`). */
type MovesAsked = Awaited<ReturnType<typeof ScoringSession.queuedMoves>>

/** What a scorer is told of a move, by its own words, and a lineup lost. */
function notRecorded(
  move: string | undefined,
  lineup: boolean
): string | undefined {
  if (!lineup) return move
  return (
    move?.replace(
      'was not recorded',
      'and the lineup change were not recorded'
    ) ?? LINEUP_NOT_RECORDED
  )
}

/**
 * Whether the phone's own answer to a save was that another scorer's play
 * stands. Its session answers for the save's moves at once, on that play:
 * the queue has none of them left to answer for.
 */
function supersededHere(answer: unknown): boolean {
  return (answer as Json | null | undefined)?.superseded === true
}

/**
 * Whether a save's recovery record ends a run of saves sent together: a
 * lineup change's does, and a move between pitches goes with the pitches
 * around it, so a run that loses is what brings it to its recovery.
 */
function endsRun(row: OutboxRow): boolean {
  const holds = holdsOf(row)
  return holds != null && holds !== 'movement'
}

/** The gumbo id a rename names, and the name it gives him. */
function renameOf(call: Extract<QueuedCall, { kind: 'guestRename' }>): {
  gumboId: number | null
  name: { firstName: string; lastName: string }
} {
  const body = (call.body ?? {}) as Json
  const part = (value: unknown): string =>
    typeof value === 'string' ? value.trim() : ''
  const id = Number(Object.keys(call.names ?? {})[0])
  return {
    gumboId: Number.isSafeInteger(id) && id > 0 ? id : null,
    name: { firstName: part(body.firstName), lastName: part(body.lastName) }
  }
}

/** A team's two rosters, and the read that fills each. */
function teamDocuments(teamId: string): Array<{ key: string; path: string }> {
  const team = `/teams/${encodeURIComponent(teamId)}/roster`
  return [
    { key: rosterKey(teamId), path: team },
    { key: fullRosterKey(teamId), path: `${team}?includeFullNames=true` }
  ]
}

/** The documents a queued call writes, and the read that fills each. */
function documentsOf(call: QueuedCall): Array<{ key: string; path: string }> {
  if (call.kind === 'roster') return teamDocuments(call.teamId)
  if (call.kind === 'existingPlayer')
    return call.teamId == null ? [] : teamDocuments(call.teamId)
  if (call.kind === 'guestPlayer') return []
  const game = `/games/${encodeURIComponent(call.gameId)}`
  if (call.kind === 'unroster')
    return [{ key: gameKey(call.gameId), path: game }]
  if (call.kind === 'rulesChoice')
    return [
      { key: gameKey(call.gameId), path: game },
      { key: gameRulesKey(call.gameId), path: `${game}/rules` }
    ]
  if (call.kind === 'swapSides')
    return [
      ...gameDocuments(call.gameId),
      { key: gameRulesKey(call.gameId), path: `${game}/rules` }
    ]
  return call.kind === 'lineups'
    ? [{ key: lineupsKey(call.gameId), path: `${game}/lineups` }]
    : [{ key: eventsKey(call.gameId), path: `${game}/events` }]
}

/** What `GET /games/:gameId/rules` answers for a game with nothing scored. */
const unlockedAnswer = (rules: GameRulesForGame): GameRulesAnswer => ({
  locked: false,
  rules,
  summary: rulesSummary(rules.rules, rules.homeRunLimit)
})

/** The other order's rules on a game's copy, under the game's answer. */
function answeredOther(
  document: Json,
  answer: HomeRunAnswer | null
): { swappedRules?: GameRulesForGame } {
  const other = asGameRulesForGame(document.swappedRules)
  return other == null || answer == null
    ? {}
    : { swappedRules: answeredRules(other, answer) }
}

/** The path a game's plays are read from. */
function eventsPathOf(gameId: string): string {
  return `/games/${encodeURIComponent(gameId)}/events`
}

/** A game's three documents, and the read that fills each. */
function gameDocuments(gameId: string): Array<{ key: string; path: string }> {
  const game = `/games/${encodeURIComponent(gameId)}`
  return [
    { key: gameKey(gameId), path: game },
    { key: lineupsKey(gameId), path: `${game}/lineups` },
    { key: eventsKey(gameId), path: eventsPathOf(gameId) }
  ]
}

/** Whether `call` is scoring's, on a game's chain. */
function scoring(call: QueuedCall): boolean {
  return chainOf(call).startsWith('game:')
}

/** Whether `call` is always queued: a swap or a tag, answered by the phone. */
function alwaysQueued(call: QueuedCall): boolean {
  return call.kind === 'swapSides' || call.kind === 'eventTag'
}

/**
 * A game's stored plays with one tag target given `tag` (null takes it
 * off), wherever a play or an event of one names it.
 */
function taggedEvents(
  document: Json,
  targetId: string,
  tag: string | null
): Json {
  const label = (play: unknown): unknown => {
    if (!isJson(play)) return play
    const metadata = tagMetadata(play as unknown as TagDocument)
    const names =
      metadata.play?.id === targetId ||
      metadata.events.some(event => event.id === targetId)
    if (!names) return play
    return {
      ...play,
      tagTargets: {
        ...metadata,
        play:
          metadata.play?.id === targetId
            ? { ...metadata.play, tag }
            : metadata.play,
        events: metadata.events.map(event =>
          event.id === targetId ? { ...event, tag } : event
        )
      }
    }
  }
  const plays = Array.isArray(document.plays) ? document.plays : []
  return {
    ...document,
    plays: plays.map(row =>
      isJson(row) ? { ...row, gumbo: label(row.gumbo) } : row
    ),
    currentPlay: label(document.currentPlay)
  }
}

/** The document a game write keeps: its lineups, or its plays. */
function ownKey(
  call: Extract<QueuedCall, { kind: 'lineups' | 'events' }>
): string {
  return call.kind === 'lineups'
    ? lineupsKey(call.gameId)
    : eventsKey(call.gameId)
}

/**
 * The plays a game's saves leave changed, in order: a save with a scoring
 * identity drops every play at or past its frontier, a removal drops its
 * play, and a later play of an at-bat replaces the earlier one.
 */
function foldedPlays(changes: SaveChange[]): {
  plays: GumboPlay[]
  remove: number[]
} {
  const plays = new Map<number, GumboPlay>()
  const remove = new Set<number>()
  for (const change of changes) {
    if (change.scoringMutation != null)
      for (const index of plays.keys())
        if (index >= change.scoringMutation.frontier) plays.delete(index)
    for (const index of change.remove ?? []) {
      plays.delete(index)
      remove.add(index)
    }
    for (const play of change.plays) {
      plays.set(play.about.atBatIndex, play)
      remove.delete(play.about.atBatIndex)
    }
  }
  return { plays: [...plays.values()], remove: [...remove] }
}

/**
 * What a rebuilt save scores: its plays, removals and at-bat in progress,
 * without the tag identities each fold gives its events afresh.
 */
const scoredOf = (change: SaveChange): string =>
  JSON.stringify(
    [change.plays, change.remove, change.currentPlay ?? null],
    (key, value: unknown) => (key === 'tagTargets' ? undefined : value)
  )

/**
 * A run of a game's queued saves (`pick`) as one save: built on what the
 * first was built on, and leaving the game as the last leaves it, with
 * every play the run changed. Its names are all of theirs, a later row's
 * winning; its log is the last row's.
 */
function mergeRun(rows: OutboxRow[]): Extract<QueuedCall, { kind: 'events' }> {
  const changes = rows.map(row => parsed(row.body))
  const first = changes[0]
  const last = changes[changes.length - 1]
  const fence = changes
    .map(change => change.fenceDistanceFt)
    .filter(value => value !== undefined)
    .at(-1)
  const body: Json = {
    ...last,
    scoringBase: first.scoringBase,
    ...foldedPlays(changes as unknown as SaveChange[]),
    ...(fence === undefined ? {} : { fenceDistanceFt: fence })
  }
  if (first.lineupsBase === undefined) delete body.lineupsBase
  else body.lineupsBase = first.lineupsBase
  const call = callOfRow(rows[rows.length - 1]) as Extract<
    QueuedCall,
    { kind: 'events' }
  >
  const names = Object.assign({}, ...rows.map(namesOfRow)) as DeviceNames
  const log = logOfRow(rows[rows.length - 1])
  return {
    kind: 'events',
    gameId: call.gameId,
    path: call.path,
    body,
    ...(Object.keys(names).length === 0 ? {} : { names }),
    ...(log == null ? {} : { log })
  }
}

/** The key a run of saves is sent under: never one a row of it used. */
const runKey = (rows: OutboxRow[]): string =>
  `m-${rows[0].idempotencyKey}-${rows[rows.length - 1].idempotencyKey}`

/**
 * A run a save of plays headed, sent with no answer to say whether the
 * server took it: its key, and the id of its last row.
 */
interface MergedSend {
  key: string
  last: string
}

/** A body without the runs it was sent with. */
function withoutMerged(body: Json): Json {
  if (!('merged' in body)) return body
  const { merged: _merged, ...rest } = body
  return rest
}

/** A save's body without what only the phone keeps in it. */
function asSent(body: Json): Json {
  if (!('replaces' in body)) return withoutMerged(body)
  const { replaces: _replaces, ...rest } = withoutMerged(body)
  return rest
}

/** The runs a head's body was sent with and not answered, oldest first. */
function marksOf(body: Json): MergedSend[] {
  return Array.isArray(body.merged) ? (body.merged as MergedSend[]) : []
}

/** `body` marked with `marks`, or with none. */
function withMarks(body: Json, marks: MergedSend[]): string {
  return JSON.stringify(
    marks.length === 0 ? withoutMerged(body) : { ...body, merged: marks }
  )
}

/** The run's head's body, marked with the run as it goes under `key` too. */
function markedHead(run: OutboxRow[], key: string): string {
  const body = parsed(run[0].body)
  return withMarks(body, [
    ...marksOf(body).filter(mark => mark.key !== key),
    { key, last: run[run.length - 1].id }
  ])
}

export class Outbox {
  private readonly options: Required<
    Omit<
      OutboxOptions,
      | 'read'
      | 'owns'
      | 'olderSave'
      | 'rebuildEvents'
      | 'readCanonical'
      | 'onCutOff'
    >
  > &
    Pick<
      OutboxOptions,
      | 'read'
      | 'owns'
      | 'olderSave'
      | 'rebuildEvents'
      | 'readCanonical'
      | 'onCutOff'
    >

  private draining: Promise<void> | undefined
  private again = false
  private active = true
  /** How many sends in a row found no signal. */
  private failures = 0
  /** No send before this, in epoch milliseconds: no signal stops them all. */
  private retryAt = 0
  /**
   * How many sends in a row the server asked to slow down (a 429, a 503),
   * and no send before `serverRetryAt`: a wait of its own, which a send that
   * works before it is over does not end.
   */
  private serverFailures = 0
  private serverRetryAt = 0
  /**
   * Each chain a 5xx sent back: how many in a row, and no send of it before
   * `retryAt`. A game's trouble is its own: another chain's sends neither
   * wait on it nor end its backoff.
   */
  private readonly chainWaits = new Map<
    string,
    { failures: number; retryAt: number }
  >()

  /** Whether the last failure was no signal, which a working request ends. */
  private lastNetwork = false
  /** Set by a 401: nothing is sent while the token is still this one. */
  private paused: { token: string | undefined } | undefined
  /**
   * The chains a write of was refused as `updateRequired`: this build sends
   * nothing more of them, and what they hold waits for the update. Every
   * other chain still goes. No reset clears them.
   */
  private readonly outdated = new Set<string>()
  private timer: unknown
  /** When `timer` wakes the queue. */
  private timerAt = 0
  /** The last drain found nothing it could send, and nothing was queued since. */
  private idle = false
  private readonly listeners = new Set<OutboxListener>()
  private readonly noticeListeners = new Set<OutboxNoticeListener>()
  /**
   * Rows written for a direct send in flight: they hold their chain's place,
   * and the drain neither sends them nor takes their lease back.
   */
  private readonly direct = new Set<string>()
  /** Each chain's direct send in flight, settled once it is answered. */
  private readonly directSends = new Map<string, Promise<void>>()
  /**
   * The row the drain picked and has not yet settled, from the transaction
   * that put it in flight: `done` settles once the drain is through with it.
   */
  private drainSend?: { chain: string; done: Promise<void>; end: () => void }
  /**
   * Chains being given up (`giveUp`): the drain sends none of their rows,
   * while what of them is already on its way is answered.
   */
  private readonly givingUp = new Set<string>()
  /**
   * Direct sends let go (`handoff.release`) and queued as sent while their
   * request is still out, by the key they were sent with, which their row
   * keeps: whether the server took it, once it answers. Kept until the drain
   * settles the row or `giveUp` reads it.
   */
  private readonly released = new Map<string, ReleasedSend>()
  /**
   * Chains whose saves sent together the server did not take as one: each
   * goes alone, as it was queued, until the chain is empty.
   */
  private readonly unmerged = new Set<string>()
  /**
   * Chains whose run was answered as built on another scorer's write while
   * its head still holds runs sent before with no answer: those go again
   * first, newest first, as they went, since one may have landed before
   * that write.
   */
  private readonly recovering = new Set<string>()
  /**
   * Each chain's requests still out, direct, released or the drain's, by
   * chain, with the key each was sent under: `giveUp` aborts them at its
   * deadline.
   */
  private readonly requests = new Map<string, Map<AbortController, string>>()
  /**
   * Chains `giveUp` has stopped waiting for: a request of one that starts
   * is aborted at once.
   */
  private readonly cut = new Set<string>()
  /**
   * Direct sends in flight that a swap or a tag queued behind them wrote onto
   * the phone's documents first (`writeAhead`), by row id: the phone's
   * answer to each, as a queued write's would be.
   */
  private readonly ahead = new Map<string, { answer: unknown }>()
  /**
   * Of those, the scoring saves written onto the documents as they were
   * sent, before anything was queued behind them, so a stored read shows a
   * play whose save is on its way (#358). A refusal of one is undone and
   * thrown, as for any direct send: the session acts on it.
   */
  private readonly aheadAtSend = new Set<string>()
  /**
   * Each game's last rebuilt save that landed under an identity of its own:
   * the one a screen that has not read it still builds on, and its own.
   */
  private readonly landedAs = new Map<
    string,
    { from: unknown; to: ScoringMutation | null }
  >()

  /** The number of the phone's last queued tag (`nextLocalTagRevision`). */
  private lastTagRevision = 0

  constructor(options: OutboxOptions) {
    this.options = {
      requestDeadlineMs: REQUEST_DEADLINE_MS,
      now: Date.now,
      random: Math.random,
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: handle => {
        clearTimeout(handle as ReturnType<typeof setTimeout>)
      },
      ...options
    }
  }

  /**
   * Sends `call` now when nothing of its chain is queued before it, and
   * queues it when its chain has a write waiting or a player it names is
   * not made yet; a swap of home and away and an event tag are always
   * queued, answered from the phone's documents for the drain to send
   * behind. A send that cannot be answered (no signal, a 5xx, no answer
   * within the request deadline, or let go by `handoff.release`) is
   * queued with the key it was sent with. Answers the server's JSON, or for
   * a queued write the phone's. `handoff.taken` is called once the call
   * holds its place on the phone: queued, or its row in flight.
   */
  async submit(call: QueuedCall, handoff?: SaveHandoff): Promise<unknown> {
    // Its place in the chain is taken now: behind a send of the chain still
    // in flight, whose row holds the chain, it is queued at once, ahead of
    // anything queued after it.
    return await this.submitNow(call, handoff)
  }

  /**
   * Queues `call` and answers the phone's answer to it at once, written onto
   * the phone's documents in the same transaction, whatever else its chain
   * holds: the drain sends it later, in order, after a direct send of the
   * chain still in flight, whose row holds its place. For a screen that
   * never waits on the network. A team's call whose documents are not on
   * the phone, so it has no answer of the phone's, or a file that cannot be
   * written, goes to the server as `submit` sends it; a game's is refused,
   * as the game is on the phone once scoring has opened it.
   */
  async submitBackground(call: QueuedCall): Promise<unknown> {
    const store = await this.options.store()
    if (store == null || this.options.owns?.() === false)
      return await this.submit(call)
    let answer: unknown
    try {
      answer = await this.enqueue(
        store,
        call,
        this.makeId(),
        undefined,
        undefined,
        true
      )
    } catch (error: unknown) {
      if (scoring(call)) throw error
      return await this.submit(call)
    }
    return answer
  }

  /** Sends what can be sent, one row at a time. One drain runs at once. */
  async drain(): Promise<void> {
    if (this.draining != null) {
      this.again = true
      await this.draining
      return
    }
    this.draining = (async () => {
      do {
        this.again = false
        try {
          await this.drainOnce()
        } catch {
          // A file that cannot be read or written sends nothing this time.
          return
        }
      } while (this.again)
    })().finally(() => {
      this.draining = undefined
    })
    await this.draining
  }

  /**
   * Starts a drain. `reachable` is a sign the server answers again: a
   * request that succeeded, the network back. It ends a wait that no signal
   * began, and is passed over when nothing is queued.
   */
  wake(reachable = false): void {
    if (reachable) {
      if (this.idle) return
      if (this.lastNetwork) this.retryAt = 0
    }
    this.drain().catch(() => undefined)
  }

  /** Whether the app is in front. Nothing is sent from the background. */
  setActive(active: boolean): void {
    this.active = active
    if (active) this.wake()
  }

  /** A new person's file, or none: forget every wait. */
  reset(): void {
    this.options.clearTimer(this.timer)
    this.timer = undefined
    this.timerAt = 0
    this.failures = 0
    this.retryAt = 0
    this.serverFailures = 0
    this.serverRetryAt = 0
    this.chainWaits.clear()
    this.lastNetwork = false
    this.paused = undefined
    this.idle = false
    this.unmerged.clear()
    this.recovering.clear()
  }

  /**
   * Gives up what the phone still holds for `chain`, which the server has
   * stopped (a stale lineup, a refusal): every row of the chain, and a held
   * create one of them waits for that no row left behind waits for too. A
   * player whose create goes is no longer the phone's to name. The
   * documents those rows wrote are dropped, unless another row still queued
   * writes them, so nothing given up is shown as the server's: they are read
   * again from the server. Answers whether those reads all came back. A
   * chain with a row in flight is left as it is.
   */
  async discard(chain: string): Promise<boolean> {
    return (await this.discardOutcome(chain)) === 'arrived'
  }

  /**
   * `discard`, answering what it came to: `inflight` when a row of the
   * chain was on its way and nothing was dropped; `arrived` when the rows
   * went and the server's copy came back; `pending` when they went and it
   * did not.
   */
  async discardOutcome(chain: string): Promise<DiscardOutcome> {
    const store = await this.options.store()
    if (store == null) return 'arrived'
    const reads = await store.atomically(async tx => {
      const rows = await tx.outbox()
      const own = rows.filter(row => row.chain === chain)
      if (own.some(row => row.state === 'inflight')) return undefined
      return await this.drop(tx, droppedWith(rows, chain))
    })
    if (reads == null) return 'inflight'
    this.notify()
    return (await this.reread(reads)) ? 'arrived' : 'pending'
  }

  /**
   * Gives up every row of `chain`, as `discard` does, once what of it is on
   * its way has been answered: for a game another device swapped or reset,
   * whose queued writes name its old sides or the plays the reset deleted.
   * From the call on, the drain sends nothing more of the chain; a direct
   * send of it in flight, a send of the drain's, and a send let go, are
   * waited for and land as they would, the server judging them, and then
   * every row left (one queued after a send that got no answer in time too)
   * is dropped, and a game's documents are read again from the server.
   * Answers how many of the chain's rows were given up (`GivenUp`).
   *
   * None of it is waited for past `REQUEST_DEADLINE_MS` from the call: the
   * scorer is not kept on a closed game by a link that stalls mid-answer, or
   * by an upload, which has no deadline of its own. A send still out then
   * is aborted and answered as not answered: queued as sent, as at its own
   * deadline, and given up with the rest. Its answer, when it comes anyway,
   * is nobody's: it lands no row and no document, and tells nothing. What
   * the server took of it, the read after shows: a save the server's copy
   * holds is not counted, one it shows the server never took is counted as
   * lost, and one it cannot tell of is counted as `unsure`.
   */
  async giveUp(chain: string): Promise<GivenUp> {
    // Taken before anything is awaited: no drain picks the chain from here.
    this.givingUp.add(chain)
    let expire!: () => void
    const deadline = new Promise<void>(resolve => {
      expire = resolve
    })
    // The keys of the sends cut off at the deadline with no answer.
    const unanswered = new Set<string>()
    const timer = this.options.setTimer(() => {
      this.cut.add(chain)
      let aborted = false
      for (const [request, key] of this.requests.get(chain) ?? []) {
        unanswered.add(key)
        request.abort()
        aborted = true
      }
      if (aborted) {
        try {
          this.options.onCutOff?.()
        } catch {
          // What the chain gives up is the same whatever the listener does.
        }
      }
      expire()
    }, this.options.requestDeadlineMs)
    const stop = (): void => {
      this.options.clearTimer(timer)
      this.cut.delete(chain)
    }
    // Answered, or cut off at the deadline: a send of the chain's is cut
    // off by its own abort, so it settles soon after.
    const answered = async (wait: Promise<void> | undefined): Promise<void> => {
      if (wait != null) await Promise.race([wait, deadline])
      await wait
    }
    try {
      for (;;) {
        await answered(this.directSends.get(chain))
        if (this.drainSend?.chain === chain) await answered(this.drainSend.done)
        // A send let go is still out: it is answered before its row goes,
        // and a row the server took is not counted as given up. Past the
        // deadline it was not answered.
        const out = [...this.released].filter(
          ([, send]) => send.chain === chain
        )
        const kept = new Set<string>()
        for (const [key, send] of out) {
          const taken = await Promise.race([
            send.kept,
            deadline.then(() => undefined)
          ])
          if (taken === true) kept.add(key)
          if (taken === undefined) unanswered.add(key)
        }
        const store = await this.options.store()
        if (store == null) return { lost: 0, unsure: 0 }
        const given = await store.atomically(async tx => {
          const rows = await tx.outbox()
          const own = rows.filter(row => row.chain === chain)
          // A send that began meanwhile is answered first. An inflight row
          // that is neither is a lease left by an app that stopped.
          if (
            this.directSends.has(chain) ||
            this.drainSend?.chain === chain ||
            own.some(row => this.direct.has(row.id))
          )
            return undefined
          for (const [key] of out) this.released.delete(key)
          if (own.length === 0) return { lost: 0, cut: [], reads: [] }
          const taken = own.filter(row => !kept.has(row.idempotencyKey))
          // Cut off at this give-up's deadline, and every save of scoring
          // with an identity of its own, which the server's copy can judge:
          // the copy says whether it was kept. A save that timed out on its
          // own deadline, or was let go, may have reached the server.
          const cut = taken.filter(
            row => unanswered.has(row.idempotencyKey) || judgedByServer(row)
          )
          return {
            lost: taken.length - cut.length,
            cut,
            reads: await this.drop(tx, droppedWith(rows, chain))
          }
        })
        if (given == null) continue
        // Given up: a send of the chain's from here is no longer cut off.
        stop()
        if (given.lost + given.cut.length > 0) this.notify()
        // The game's documents are read again whatever was given up: the
        // phone's copy is of the sides, or the plays, from before.
        const gameId = chain.startsWith('game:') ? chain.slice(5) : undefined
        const back = await this.rereadEach([
          ...new Set([
            ...given.reads,
            ...(gameId == null ? [] : gameDocuments(gameId).map(d => d.path))
          ])
        ])
        // A send cut off with no answer is settled by the server's copy.
        const result: GivenUp = { lost: given.lost, unsure: 0 }
        if (given.cut.length === 0) return result
        const events =
          gameId != null && back.has(eventsPathOf(gameId))
            ? await store
                .atomically(async tx =>
                  serverBodyOf(await tx.read(eventsKey(gameId)))
                )
                .then(body => (body == null ? undefined : parsed(body)))
                .catch(() => undefined)
            : undefined
        // In queue order, so a save is judged after the one it was built on.
        const lostBefore: ScoringMutation[] = []
        const cut = [...given.cut].sort((a, b) => a.seq - b.seq)
        const fates = cut.map(row => {
          const fate = cutFate(row, events, lostBefore)
          if (fate === 'lost') {
            const own = (parsed(row.body).scoringMutation ?? undefined) as
              ScoringMutation | undefined
            if (own != null) lostBefore.push(own)
          }
          return fate
        })
        // A save the server kept holds the saves queued ahead of it, sent
        // with it or landed before it.
        const lastKept = fates.lastIndexOf('kept')
        fates.forEach((fate, index) => {
          if (fate === 'lost') result.lost++
          if (
            fate === 'unsure' &&
            !(index < lastKept && callOfRow(cut[index]).kind === 'events')
          )
            result.unsure++
        })
        return result
      }
    } finally {
      stop()
      this.givingUp.delete(chain)
    }
  }

  /**
   * A read the drain makes for `row`, which `giveUp` aborts at its deadline
   * as it does the chain's sends. It is under a key of its own: `row`'s send,
   * if it went, was answered, so a read cut off does not make it unanswered.
   */
  private chainRead(row: OutboxRow): { signal: AbortSignal; end: () => void } {
    return this.outRequest(row.chain, `${row.idempotencyKey}${READ_SUFFIX}`)
  }

  /**
   * `row`, whose read `giveUp`'s deadline cut off, or whose session ended as
   * it was read for: it waits as it was, for `giveUp` to drop, as a send cut
   * off does, or for its own person. A file closing meanwhile leaves it to the
   * next drain. The drain goes on.
   */
  private async backToPending(
    store: DocumentStore,
    row: OutboxRow
  ): Promise<true> {
    await store
      .atomically(async tx => {
        await tx.update(row.id, { state: 'pending', leaseUntil: null })
      })
      .catch(() => undefined)
    return true
  }

  /**
   * A request of `chain`'s about to go out, which `giveUp` aborts at its
   * deadline; at once, while the chain is cut off. `end` once it settles.
   */
  private outRequest(
    chain: string,
    key: string
  ): {
    signal: AbortSignal
    end: () => void
  } {
    const request = new AbortController()
    const held = this.requests.get(chain) ?? new Map<AbortController, string>()
    this.requests.set(chain, held)
    held.set(request, key)
    if (this.cut.has(chain)) request.abort()
    return {
      signal: request.signal,
      end: () => {
        held.delete(request)
        if (held.size === 0 && this.requests.get(chain) === held)
          this.requests.delete(chain)
      }
    }
  }

  /**
   * Deletes `ids`, forgets the players their creates would have made, and
   * drops the documents they wrote that no row left writes. Answers the
   * reads that bring those documents back.
   */
  private async drop(
    tx: CacheTransaction,
    ids: Set<string>
  ): Promise<string[]> {
    const rows = await tx.outbox()
    const byId = new Map(rows.map(row => [row.id, row]))
    const kept = rows.filter(row => !ids.has(row.id))
    const stillWritten = new Set(
      kept.flatMap(row => documentsOf(callOfRow(row)).map(doc => doc.key))
    )
    const unmade = new Set(
      (await tx.localPlayers())
        .filter(player => player.serverId == null)
        .map(player => player.localId)
    )
    const reads = new Map<string, string>()
    for (const id of ids) {
      const row = byId.get(id)
      if (row == null) continue
      await tx.remove(id)
      const localId = localIdOfRow(id)
      if (localId != null && unmade.has(localId))
        await tx.forgetLocalPlayer(localId)
      for (const doc of documentsOf(callOfRow(row)))
        if (!stillWritten.has(doc.key)) reads.set(doc.key, doc.path)
    }
    for (const key of [...reads.keys()]) {
      const held = await tx.read(key)
      // The rules' own copy, which nothing dropped had written (a baseball
      // game's, or a game's whose other rules the phone wasn't served).
      if (/^\/games\/[^/]+\/rules$/.test(key) && held?.pending !== true) {
        reads.delete(key)
        continue
      }
      if (held == null) continue
      // Unheld first: `forget` keeps a document a queued write holds.
      if (held.pending) await tx.write(key, { ...held, pending: false })
      await tx.forget(key)
    }
    return [...reads.values()]
  }

  /** Reads `paths` from the server again; whether every one came back. */
  private async reread(paths: string[]): Promise<boolean> {
    return (await this.rereadEach(paths)).size === paths.length
  }

  /** Reads `paths` from the server again; the ones that came back. */
  private async rereadEach(paths: string[]): Promise<Set<string>> {
    const read = this.options.read
    if (read == null) return new Set()
    const answers = await Promise.allSettled(
      paths.map(async path => {
        await read(path)
      })
    )
    return new Set(
      paths.filter((_path, index) => answers[index].status === 'fulfilled')
    )
  }

  /**
   * Sends `chain` again from where the server stopped it, with a held create
   * one of its rows waits for: for a refusal that may not repeat.
   */
  async retry(chain: string): Promise<void> {
    const store = await this.options.store()
    if (store == null) return
    await store.atomically(async tx => {
      const rows = await tx.outbox()
      const byId = new Map(rows.map(row => [row.id, row]))
      const again = new Set<OutboxRow>()
      for (const row of rows)
        if (row.chain === chain) {
          if (isHeld(row.state)) again.add(row)
          for (const id of row.dependsOn) {
            const create = byId.get(id)
            if (create != null && isHeld(create.state)) again.add(create)
          }
        }
      // A team's creates going again: each game parked behind one of them
      // goes after it, from its head on. A game whose head is parked for a
      // stale lineup is its own to try again.
      const own = new Set(
        rows.filter(row => row.chain === chain).map(row => row.id)
      )
      const heads = new Map<string, OutboxRow>()
      for (const row of rows)
        if (!heads.has(row.chain)) heads.set(row.chain, row)
      for (const head of heads.values()) {
        if (head.chain === chain || head.state !== 'parked') continue
        if (!head.dependsOn.some(id => own.has(id))) continue
        for (const row of rows)
          if (row.chain === head.chain && row.state === 'parked') again.add(row)
      }
      for (const row of again) {
        // Its tries to go back on the server's game start over with it.
        const recovery = recoveryOfRow(row)
        await tx.update(row.id, {
          state: 'pending',
          message: null,
          ...(recovery?.attempts == null
            ? {}
            : { lineupRecovery: recoveryText({ ...recovery, attempts: 0 }) })
        })
      }
    })
    this.idle = false
    this.notify()
    this.wake(true)
  }

  /** Tells `listener` the queue each time it changes, until unsubscribed. */
  subscribe(listener: OutboxListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Tells `listener` each notice a queued write comes to, until unsubscribed. */
  subscribeNotices(listener: OutboxNoticeListener): () => void {
    this.noticeListeners.add(listener)
    return () => {
      this.noticeListeners.delete(listener)
    }
  }

  /** Reads again and tells what a landing found, once it has committed. */
  private async told(landing: Landing): Promise<void> {
    if (landing.reads.length > 0) await this.reread(landing.reads)
    for (const notice of landing.notices)
      for (const listener of this.noticeListeners) listener(notice)
  }

  /** The queue as it stands. */
  async summary(): Promise<OutboxSummary> {
    const store = await this.options.store()
    const { rows, inFlight, made } =
      store == null
        ? { rows: [], inFlight: 0, made: new Set<number>() }
        : await store.atomically(async tx => ({
            // A direct send in flight is not yet a write the phone holds.
            rows: (await tx.outbox()).filter(row => !this.direct.has(row.id)),
            inFlight: (await tx.outbox()).filter(row => this.direct.has(row.id))
              .length,
            made: new Set(
              (await tx.localPlayers())
                .filter(player => player.serverId != null)
                .map(player => player.localId)
            )
          }))
    const byId = new Map(rows.map(row => [row.id, row]))
    // A create still held, or gone with its player never made.
    const blocks = (id: string): boolean => {
      const create = byId.get(id)
      if (create != null) return isHeld(create.state)
      const localId = localIdOfRow(id)
      return localId != null && !made.has(localId)
    }
    const summary: OutboxSummary = {
      count: rows.length,
      chains: {},
      games: {},
      teams: {},
      ...(inFlight > 0 ? { inFlight } : {})
    }
    for (const row of rows) {
      summary.chains[row.chain] = (summary.chains[row.chain] ?? 0) + 1
      const swapped = SWAP_PATH.exec(row.path)?.[1]
      const gameId = swapped == null ? undefined : decoded(swapped)
      if (gameId != null)
        summary.swaps = {
          ...summary.swaps,
          [gameId]: (summary.swaps?.[gameId] ?? 0) + 1
        }
    }
    const heads = new Set<string>()
    for (const row of rows) {
      if (heads.has(row.chain)) continue
      heads.add(row.chain)
      if (!isHeld(row.state)) continue
      const held: HeldChain = {
        state: row.state as HeldChain['state'],
        message: row.message,
        ...(row.state === 'parked' && row.dependsOn.some(blocks)
          ? { cause: 'player' as const }
          : {})
      }
      const [kind, id] = [row.chain.slice(0, 5), row.chain.slice(5)]
      if (kind === 'game:') summary.games[id] = held
      else summary.teams[id] = held
    }
    return summary
  }

  /**
   * While a lineup saved for `side` of `gameId` is still queued, sent or
   * refused: the players the phone made, by the ids it gave them, each with
   * the server's id once his create has landed. Nothing once none is queued.
   */
  async heldLineup(
    gameId: string,
    side: 'away' | 'home'
  ): Promise<ReadonlyMap<number, number | null> | undefined> {
    const store = await this.options.store()
    return await store?.atomically(async tx => {
      const queued = (await tx.outbox()).some(row => {
        if (row.chain !== `game:${gameId}`) return false
        const call = callOfRow(row)
        return call.kind === 'lineups' && parsed(row.body).side === side
      })
      if (!queued) return undefined
      const made = await tx.localPlayers()
      return new Map(made.map(player => [player.localId, player.serverId]))
    })
  }

  /**
   * The rules the newest unsent save of `gameId` that holds anything scored
   * was folded with, queued or held; nothing once none is left. Plays from
   * before a swap or a reset queued behind them are not the game's any more.
   */
  async scoredRules(gameId: string): Promise<GameRulesForGame | undefined> {
    const store = await this.options.store()
    return await store?.atomically(async tx => {
      // One row at a time, newest first: each save holds the game's every play
      // so far, and the newest is nearly always the answer.
      const chain = `game:${gameId}`
      for (
        let row = await tx.newestOf(chain);
        row != null;
        row = await tx.newestOf(chain, row.seq)
      ) {
        if (isSwapRow(row)) return undefined
        if (!EVENTS_PATH.test(row.path)) continue
        const { plays, currentPlay, rules } = parsed(row.body)
        if (
          (Array.isArray(plays) && plays.length > 0) ||
          !pregameRecord(currentPlay)
        )
          return asGameRulesForGame(rules) ?? undefined
      }
      return undefined
    })
  }

  private notify(): void {
    if (this.listeners.size === 0) return
    this.summary().then(
      summary => {
        for (const listener of this.listeners) listener(summary)
      },
      () => undefined
    )
  }

  private makeId(): string {
    return [...randomBytes(16)]
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('')
  }

  private async submitNow(
    call: QueuedCall,
    handoff?: SaveHandoff
  ): Promise<unknown> {
    const store = await this.options.store()
    const method = methodOf(call)
    if (store == null)
      return await this.options.send(
        method,
        call.path,
        sentWithoutStore(call),
        undefined
      )
    const chain = chainOf(call)
    const key = this.makeId()
    // Sent now when nothing of its chain waits, with a row of its own in
    // flight holding its place: a write queued behind it meanwhile goes
    // after it, and if it cannot be answered it stays ahead of them.
    let reserved:
      | { row: OutboxRow; body: unknown; settle: () => void }
      | { queued: unknown }
      | 'notOurs'
      | 'behindDirect'
    // Set as the reservation is made, in its transaction: undone if the
    // transaction does not commit, or a later give-up waits on it for good.
    let reserving: { rowId: string; settle: () => void } | undefined
    try {
      reserved = await store.atomically(async tx => {
        // A session that is not the file's: its write is not this file's.
        if (this.options.owns?.() === false) return 'notOurs' as const
        const rows = await tx.outbox()
        // Behind a write of its chain, or a player it names not yet made:
        // queued in this same transaction, so its place is the one it was
        // called in.
        const own = rows.filter(row => row.chain === chain)
        const waits = (await this.dependencies(tx, rows, call.body)).length > 0
        if (own.length > 0 || waits || alwaysQueued(call)) {
          const queued = await this.queueIn(tx, call, key)
          // A game's write with nothing of the phone's to answer from and
          // nothing ahead of it goes to the server, as before.
          const alone = own.length === 0 && !waits
          if (queued !== undefined || !alone) {
            // With no answer of the phone's to queue, behind direct sends of
            // its chain alone it waits for them, then goes as they did.
            if (
              queued === undefined &&
              !waits &&
              own.every(row => this.direct.has(row.id))
            )
              return 'behindDirect' as const
            return { queued }
          }
        }
        call = await this.onLanded(tx, call)
        const body = await this.prepared(tx, call, call.body)
        const row = await tx.enqueue({
          id: this.makeId(),
          idempotencyKey: key,
          chain,
          method,
          path: call.path,
          body: JSON.stringify(body),
          names: namesOf(call),
          lineupRecovery:
            call.kind === 'events' && call.lineupRecovery != null
              ? recoveryText(call.lineupRecovery)
              : null,
          dependsOn: [],
          gameId: call.kind === 'roster' ? null : (call.gameId ?? null),
          background: backgroundOnly(call),
          foldVersion: FOLD_VERSION,
          log: logOf(call)
        })
        const leaseUntil = this.options.now() + LEASE_MS
        await tx.update(row.id, { state: 'inflight', leaseUntil })
        this.direct.add(row.id)
        // A play or a lineup on its way is on the phone's documents now, as
        // a queued one would be, so the screen opened again shows it. One
        // the documents cannot take is sent as before, written nothing.
        if (call.kind === 'events' || call.kind === 'lineups') {
          try {
            const written = await this.optimistic(tx, callOfRow(row))
            if (written != null) {
              this.ahead.set(row.id, { answer: written.answer })
              this.aheadAtSend.add(row.id)
            }
          } catch {
            // Sent as before.
          }
        }
        let settle!: () => void
        this.directSends.set(
          chain,
          new Promise<void>(resolve => {
            settle = resolve
          })
        )
        reserving = { rowId: row.id, settle }
        return {
          row: { ...row, state: 'inflight', leaseUntil },
          body: onTheWire(call, body),
          settle
        }
      })
    } catch {
      if (reserving != null) {
        this.direct.delete(reserving.rowId)
        this.ahead.delete(reserving.rowId)
        this.aheadAtSend.delete(reserving.rowId)
        this.directSends.delete(chain)
        reserving.settle()
      }
      // A file that cannot be read queues nothing: the call is sent as is.
      return await this.options.send(
        method,
        call.path,
        sentWithoutStore(call),
        undefined
      )
    }
    if (reserved === 'notOurs')
      return await this.options.send(
        method,
        call.path,
        sentWithoutStore(call),
        undefined
      )
    if (reserved === 'behindDirect') {
      await this.directSends.get(chain)
      return await this.submitNow(call, handoff)
    }
    if ('queued' in reserved) {
      const answer = this.queued(reserved.queued)
      handoff?.taken()
      return answer
    }
    const { row, body, settle } = reserved
    let over = false
    // Once: the chain's direct send is through, answered and stored or not.
    const done = (): void => {
      if (over) return
      over = true
      this.directSends.delete(chain)
      settle()
    }
    // Its row holds its place: what is queued from here on goes behind it.
    handoff?.taken()
    // On its way: the web's leave warning counts it (`inFlight`).
    this.notify()
    try {
      return await this.sendReserved(
        store,
        call,
        key,
        row,
        body,
        handoff?.release,
        done
      )
    } finally {
      done()
      this.notify()
    }
  }

  /**
   * Sends a direct send whose row holds its chain, and lands what it gets.
   * Once `release` settles, or `giveUp` stops waiting for the chain, its
   * answer is not waited for: it is queued as sent, as when no answer comes
   * in time.
   */
  private async sendReserved(
    store: DocumentStore,
    call: QueuedCall,
    key: string,
    row: OutboxRow,
    body: unknown,
    release?: Promise<void>,
    /** Told once its answer is stored, before the reads it asks for. */
    onLanded?: () => void
  ): Promise<unknown> {
    const method = methodOf(call)
    const chain = chainOf(call)
    let answer: unknown
    let released = false
    let sent: Promise<unknown> | undefined
    const request = this.outRequest(chain, key)
    const letGo = (): never => {
      released = true
      throw new HttpError('offline', 'Queued on the phone.')
    }
    try {
      sent = this.options.send(
        method,
        call.path,
        sentBody(call, body),
        key,
        request.signal
      )
      sent.then(request.end, request.end)
      answer = await Promise.race([
        sent,
        ...(release == null ? [] : [release.then(letGo)]),
        cutOff(request.signal).then(letGo)
      ])
    } catch (error: unknown) {
      // Aborted at `giveUp`'s deadline: let go, however the request ended.
      if (request.signal.aborted) released = true
      // Written onto the documents as it was sent, and refused: undone, and
      // thrown below as any direct send's refusal is, for the session to
      // rebase, take the game as replaced, or say why. Sent again later
      // (no signal, too old to save), it stays the queue's, as below.
      let undo = false
      if (this.aheadAtSend.has(row.id)) {
        const outcome = released
          ? { kind: 'retry' }
          : request.signal.aborted
            ? { kind: 'retry' }
            : outcomeOf(error, call)
        if (outcome.kind !== 'retry' && !isUpdateRequired(error)) {
          undo = true
          this.ahead.delete(row.id)
          this.aheadAtSend.delete(row.id)
        }
      }
      // A swap or a tag behind it was written after it onto the phone's
      // documents: it is the queue's now, as a queued write is.
      const ahead = this.ahead.get(row.id)
      if (ahead != null) {
        // Written as it was sent, and let go: kept for `giveUp` as any
        // direct send let go is.
        if (released && sent != null && this.aheadAtSend.has(row.id))
          this.keepReleased(key, chain, sent)
        try {
          return await this.queuedAhead(store, call, row, body, error, ahead, {
            released
          })
        } finally {
          this.ahead.delete(row.id)
          this.aheadAtSend.delete(row.id)
          this.direct.delete(row.id)
        }
      }
      // Refused as too old to save: queued as sent, as a retry is, and the
      // game waits on the phone for the update, which sends it.
      const update = isUpdateRequired(error)
      if (!released && !update && !isRetryable(error, call)) {
        await store
          .atomically(async tx => {
            if (undo) await this.undoAhead(tx, call, row)
            await tx.remove(row.id)
          })
          .catch(() => undefined)
        this.direct.delete(row.id)
        this.wake(true)
        throw error
      }
      // Let go by the session, it is no sign of the network; its request is
      // still out, and whether the server took it is kept for `giveUp`.
      if (released && sent != null) this.keepReleased(key, chain, sent)
      if (update) this.outdated.add(chain)
      else if (!released)
        this.failed(
          outcomeOf(error, call) as {
            kind: 'retry'
            network: boolean
            shared?: boolean
          },
          chain
        )
      // Queued as sent, in the place it held, so a retry under the same key
      // is the same request and still goes first. Decided in the requeue's
      // own transaction: a swap or a tag that wrote it ahead meanwhile
      // (`writeAhead`) makes it the queue's as above, and once requeued it
      // is no longer a direct send another can write ahead again.
      try {
        const queued = await store.atomically(async tx => {
          if (this.ahead.has(row.id)) return AHEAD
          const answer = await this.queueIn(tx, call, key, body, false, row)
          this.direct.delete(row.id)
          return answer
        })
        if (queued !== AHEAD) return this.queued(queued, error)
        try {
          return await this.queuedAhead(
            store,
            call,
            row,
            body,
            error,
            this.ahead.get(row.id)!,
            { released }
          )
        } finally {
          this.ahead.delete(row.id)
        }
      } finally {
        this.direct.delete(row.id)
      }
    }
    this.succeeded(chain)
    const landing: Landing = { notices: [], reads: [] }
    let behind = false
    try {
      behind = await store.atomically(async tx => {
        await this.landed(tx, call, row, key, body, answer, landing)
        return (await tx.outbox()).some(other => other.chain === chain)
      })
    } finally {
      this.ahead.delete(row.id)
      this.aheadAtSend.delete(row.id)
      this.direct.delete(row.id)
    }
    // Answered and stored: a give-up waits no more for this send, only
    // for its answer, not the reads that answer asks for.
    onLanded?.()
    await this.told(landing)
    this.notify()
    // What was queued behind it goes now, and a send that works ends the
    // wait of a chain a 5xx skipped.
    this.wake(!behind)
    return answer
  }

  /**
   * A direct send that a swap or a tag queued behind it wrote onto the
   * phone's documents first (`writeAhead`) and that got no answer, or was
   * refused: it stays where it is, as a queued write would, its write on
   * the documents kept. Unanswered, let go, or refused as too old or signed
   * out, it is sent again from the queue, ahead of the rows behind it, and
   * the session takes the phone's answer. Refused for good, it is settled as
   * the drain settles a queued write (held, parked, or dropped and read
   * again), so the swap or tag behind it waits as it would behind any
   * refused write; the session takes the refusal, unless it is a stale
   * lineup, which the queue's own lineup recovery takes up instead of the
   * session, whose save would otherwise go again behind the swap.
   */
  private async queuedAhead(
    store: DocumentStore,
    call: QueuedCall,
    row: OutboxRow,
    body: unknown,
    error: unknown,
    ahead: { answer: unknown },
    { released }: { released: boolean }
  ): Promise<unknown> {
    const chain = chainOf(call)
    const outcome: Outcome = released
      ? { kind: 'retry', network: true }
      : outcomeOf(error, call)
    if (
      outcome.kind === 'retry' ||
      outcome.kind === 'auth' ||
      outcome.kind === 'update'
    ) {
      await store.atomically(async tx => {
        await tx.update(row.id, {
          state: 'pending',
          leaseUntil: null,
          ...(supersededHere(ahead.answer)
            ? { lineupRecovery: withoutMoves(row) }
            : {})
        })
      })
      if (outcome.kind === 'update') this.outdated.add(chain)
      else if (outcome.kind === 'retry' && !released)
        this.failed(outcome, chain)
      return this.queued(ahead.answer, error)
    }
    await this.settle(store, row, call, body, outcome)
    this.notify()
    this.wake(true)
    if (outcome.kind === 'park') return ahead.answer
    throw error
  }

  /**
   * A direct send the session let go with its request still out: whether
   * the server took it, for `giveUp` to count. A refusal says it did not;
   * any other failure (no answer, no signal) says nothing, and the give-up
   * counts it unsure (`undefined`).
   */
  private keepReleased(
    key: string,
    chain: string,
    sent: Promise<unknown>
  ): void {
    this.released.set(key, {
      chain,
      kept: sent.then(
        taken => (taken as Json | null)?.superseded !== true,
        (failed: unknown) =>
          failed instanceof HttpError && failed.code !== 'offline'
            ? false
            : undefined
      )
    })
  }

  /**
   * Takes back a direct send written onto the documents as it was sent and
   * then refused: each document it wrote is the server's copy again, with
   * what is still queued behind it written over that, or forgotten when the
   * phone kept no server copy of it.
   */
  private async undoAhead(
    tx: CacheTransaction,
    call: QueuedCall,
    row: OutboxRow
  ): Promise<void> {
    if (call.kind !== 'events' && call.kind !== 'lineups') return
    const key = ownKey(call)
    const held = await tx.read(key)
    if (held == null) return
    // A write of its chain queued behind it that writes this document holds
    // the copy, with its plays, until it lands, as a give-up keeps it; with
    // none, it is read again. A row that cannot be read is taken to write it.
    const writesKey = (other: OutboxRow): boolean => {
      try {
        return documentsOf(callOfRow(other)).some(doc => doc.key === key)
      } catch {
        return true
      }
    }
    const heldBehind = (await tx.outbox()).some(
      other =>
        other.id !== row.id && other.chain === row.chain && writesKey(other)
    )
    /** Unheld first: `forget` keeps a document a queued write holds. */
    const reread = async (): Promise<void> => {
      if (heldBehind) return
      if (held.pending) await tx.write(key, { ...held, pending: false })
      await tx.forget(key)
    }
    if (held.serverBody == null) {
      await reread()
      return
    }
    let behind: OutboxRow[]
    let document: ReturnType<typeof parsed>
    try {
      behind = (await tx.outbox()).filter(
        other =>
          other.id !== row.id &&
          other.chain === row.chain &&
          documentsOf(callOfRow(other)).some(doc => doc.key === key)
      )
      document = parsed(held.serverBody)
      for (const other of behind)
        document = await this.reapplied(
          tx,
          callOfRow(other),
          key,
          document,
          parsed(other.body)
        )
    } catch (error) {
      // A copy that cannot be rebuilt is let be, so the refused write
      // still goes: left in flight, it would be sent again.
      console.warn('Could not undo a refused write on the stored copy:', error)
      await reread()
      return
    }
    await tx.write(key, {
      ...held,
      body: JSON.stringify(document),
      pending: behind.length > 0
    })
  }

  /**
   * Before a swap or a tag is queued behind a write of its game still in
   * flight (a direct send, whose row holds its place), that write goes onto
   * the phone's documents as the phone would answer it, so the swap
   * exchanges, and the tag finds, what the scorer drew. The server's answer,
   * when it lands, is written over it as for any write with others queued
   * behind (`landed`).
   */
  private async writeAhead(
    tx: CacheTransaction,
    call: QueuedCall
  ): Promise<WrittenAhead> {
    const chain = chainOf(call)
    const ahead: WrittenAhead = { written: [], builtOn: [] }
    for (const row of await tx.outbox()) {
      if (row.chain !== chain || !this.direct.has(row.id)) continue
      // Written as it was sent: the swap or the tag is built on it now.
      if (this.ahead.has(row.id)) {
        ahead.builtOn.push(row.id)
        continue
      }
      const direct = callOfRow(row)
      if (direct.kind !== 'events' && direct.kind !== 'lineups') continue
      const written = await this.optimistic(tx, direct)
      if (written != null)
        ahead.written.push({ rowId: row.id, answer: written.answer })
    }
    return ahead
  }

  /**
   * What `writeAhead` wrote, recorded once nothing in its transaction can
   * throw: a transaction rolled back leaves each send as it was. With
   * nothing queued behind them (`queued` false), the sends it wrote are
   * built on by nothing, so a refusal undoes them as one written at send.
   */
  private tookAhead(ahead: WrittenAhead, queued: boolean): void {
    for (const { rowId, answer } of ahead.written) {
      this.ahead.set(rowId, { answer })
      if (!queued) this.aheadAtSend.add(rowId)
    }
    if (queued)
      for (const rowId of ahead.builtOn) this.aheadAtSend.delete(rowId)
  }

  /** Writes `call` onto the documents and queues it, in one transaction. */
  private async enqueue(
    store: DocumentStore,
    call: QueuedCall,
    key: string,
    cause?: unknown,
    /** The body already sent under `key`, when it was. */
    sent?: unknown,
    /** Queued by `submitBackground`. */
    background = false,
    /** The row of a direct send it replaces, whose place it takes. */
    replaces?: OutboxRow
  ): Promise<unknown> {
    const answer = await store.atomically(
      async tx => await this.queueIn(tx, call, key, sent, background, replaces)
    )
    return this.queued(answer, cause)
  }

  /** What a queued write answers, once its transaction has committed. */
  private queued(answer: unknown, cause?: unknown): unknown {
    if (answer === undefined)
      throw cause instanceof Error
        ? cause
        : new HttpError('unavailable', GAME_NOT_STORED_MESSAGE)
    this.idle = false
    this.notify()
    this.wake()
    return answer
  }

  /**
   * A save scored on the game a rebuilt save put in place, from a screen
   * that has not read it, on that save's identity: while it is still the one
   * the phone's copy of the game has.
   */
  private async onLanded(
    tx: CacheTransaction,
    call: QueuedCall
  ): Promise<QueuedCall> {
    const landed = this.landedAs.get(chainOf(call))
    if (call.kind !== 'events' || landed == null) return call
    const body = call.body as Json
    if (
      body.scoringBase === undefined ||
      !sameBase(body.scoringBase, landed.from)
    )
      return call
    const held = await tx.read(eventsKey(call.gameId))
    if (held == null || !sameBase(parsed(held.body).scoringMutation, landed.to))
      return call
    return { ...call, body: { ...body, scoringBase: landed.to } }
  }

  /**
   * Writes `call` onto the documents and queues it in `tx`: its answer, or
   * undefined when the documents it builds on are not on the phone.
   */
  private async queueIn(
    tx: CacheTransaction,
    call: QueuedCall,
    key: string,
    sent?: unknown,
    background = false,
    replaces?: OutboxRow
  ): Promise<unknown> {
    if (replaces != null) await tx.remove(replaces.id)
    if (sent === undefined) call = await this.onLanded(tx, call)
    if (call.kind === 'events' && sent === undefined) {
      const body = call.body as SaveChange
      if (body.scoringMutation != null && body.scoringHistory == null) {
        // Optimistic acknowledgments let a child omit completed plays still
        // queued in its ancestors. Carry that dependent suffix with the child:
        // a superseded ancestor must not splice another scorer's history in.
        // Modern sessions carry their observed ancestry explicitly. Queued
        // rows may belong to a rejected branch they have since abandoned.
        const ancestors = (await tx.outbox()).filter(
          row => row.chain === chainOf(call) && callOfRow(row).kind === 'events'
        )
        call = {
          ...call,
          body: {
            ...body,
            ...foldedPlays([
              ...ancestors.map(
                row => parsed(row.body) as unknown as SaveChange
              ),
              body
            ])
          }
        }
      }
    }
    const ahead = alwaysQueued(call)
      ? await this.writeAhead(tx, call)
      : { written: [], builtOn: [] }
    const rows = await tx.outbox()
    const dependsOn = await this.dependencies(tx, rows, call.body)
    const written = await this.optimistic(tx, call)
    if (written == null) {
      this.tookAhead(ahead, false)
      return undefined
    }
    const log = logOf(call)
    // A game's newest log holds every earlier one, back to the last queued
    // swap: only it is kept, and the newest ahead of each swap, which the
    // saves there are rebuilt from (`recoverRules`).
    if (log != null) {
      const own = rows.filter(other => other.chain === chainOf(call))
      const swap = own.findLastIndex(isSwapRow)
      for (const other of own.slice(swap + 1))
        if (other.log != null) await tx.update(other.id, { log: null })
    }
    const queued = await tx.enqueue({
      id: written.id ?? this.makeId(),
      idempotencyKey: key,
      chain: chainOf(call),
      method: methodOf(call),
      path: call.path,
      body: JSON.stringify(sent === undefined ? call.body : sent),
      names: namesOf(call),
      lineupRecovery:
        call.kind === 'events' && call.lineupRecovery != null
          ? recoveryText(call.lineupRecovery)
          : null,
      dependsOn,
      gameId: call.kind === 'roster' ? null : (call.gameId ?? null),
      background: background || backgroundOnly(call),
      foldVersion: FOLD_VERSION,
      log,
      ...(replaces == null ? {} : { seq: replaces.seq })
    })
    if (queued.lineupRecovery != null && supersededHere(written.answer))
      await tx.update(queued.id, { lineupRecovery: withoutMoves(queued) })
    this.tookAhead(ahead, true)
    return written.answer
  }

  /** The creates still queued of the players the phone made that `body` names. */
  private async dependencies(
    tx: CacheTransaction,
    rows: OutboxRow[],
    body: unknown
  ): Promise<string[]> {
    const unmade = new Set(
      (await tx.localPlayers())
        .filter(player => player.serverId == null)
        .map(player => player.localId)
    )
    const queued = new Set(rows.map(row => row.id))
    const creates =
      unmade.size === 0
        ? []
        : namedLocalIds(body, unmade)
            .map(createRowId)
            .filter(id => queued.has(id))
    // Somebody who exists, added with a gumbo id of his own, is not the
    // game's until his add lands: a write naming him waits for it too.
    const text = JSON.stringify(body)
    const adds = rows.flatMap(row => {
      if (localIdOfRow(row.id) != null) return []
      const call = callOfRow(row)
      if (call.kind !== 'existingPlayer') return []
      const known = knownGumboId(call)
      const userId = (call.body as Json | undefined)?.userId
      const names =
        (known != null && namedLocalIds(body, new Set([known])).length > 0) ||
        (typeof userId === 'string' && text.includes(JSON.stringify(userId)))
      return names ? [row.id] : []
    })
    return [...creates, ...adds]
  }

  /**
   * The phone's answer to `call`, written onto its documents and marked
   * pending; or none when the documents it builds on are not on the phone.
   */
  private async optimistic(
    tx: CacheTransaction,
    call: QueuedCall
  ): Promise<{ answer: unknown; id?: string } | undefined> {
    if (call.kind === 'roster') return await this.localPlayer(tx, call)
    if (call.kind === 'guestRename') return await this.renamed(tx, call)
    if (call.kind === 'unroster') return await this.unrostered(tx, call)
    if (call.kind === 'rulesChoice') return await this.answeredChoice(tx, call)
    if (call.kind === 'guestPlayer') return await this.localGuest(tx, call)
    if (call.kind === 'existingPlayer')
      return await this.existingEntry(tx, call)
    if (call.kind === 'swapSides') return await this.swapped(tx, call)
    if (call.kind === 'eventTag') return await this.tagged(tx, call)
    const key = ownKey(call)
    const held = await tx.read(key)
    if (held == null) return undefined
    const previous = parsed(held.body)
    const skipped =
      call.kind === 'events' && skipsScoringOverlay(previous, call.body)
    const next = await this.applied(tx, call, previous, call.body)
    await tx.write(key, {
      ...held,
      body: JSON.stringify(next),
      pending: true
    })
    // Rebase the caller onto the winning picture before it advances its
    // saved history. Rejection belongs to this answer, never the cache.
    return { answer: skipped ? { ...next, superseded: true } : next }
  }

  /**
   * Home and away swapped on the phone's copy of the game, its lineups and
   * its plays (`swappedDocuments`), and the swap's answer with the swapped
   * game and plays as written (`documents`), which the scoring screen opens
   * on at once; none when the game or its plays are not on the phone.
   */
  private async swapped(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'swapSides' }>
  ): Promise<{ answer: unknown } | undefined> {
    const [game, lineups, events] = await Promise.all(
      gameDocuments(call.gameId).map(async doc => await tx.read(doc.key))
    )
    if (game == null || events == null) return undefined
    const done = swappedDocuments(
      {
        game: parsed(game.body),
        lineups: lineups == null ? null : parsed(lineups.body),
        events: parsed(events.body)
      },
      swapEffectOf(call),
      `${LOCAL_PREFIX}${this.makeId()}`
    )
    // Its rules are those the server served for the other order, and these
    // the other order's from now on, a locked game's too: a swap of it
    // resets it, and its next save locks what it was scored under. A copy
    // without them keeps none, as a swap exchanges only the sides' own
    // fields: a session opened on it folds as the read-side default and posts
    // no rules, and the server locks its own of the new sides.
    const { rules: before, swappedRules, ...bare } = done.game
    const rules = asGameRulesForGame(swappedRules)
    const swappedGame =
      rules == null ? bare : { ...bare, rules, swappedRules: before }
    if (rules != null)
      await this.keepRules(tx, call.gameId, game, unlockedAnswer(rules))
    for (const [key, held, body] of [
      [gameKey(call.gameId), game, swappedGame],
      [lineupsKey(call.gameId), lineups, done.lineups],
      [eventsKey(call.gameId), events, done.events]
    ] as const)
      if (held != null && body != null)
        await tx.write(key, {
          ...held,
          body: JSON.stringify(body),
          pending: true
        })
    return {
      answer: {
        ...done.answer,
        documents: { game: swappedGame, events: done.events }
      }
    }
  }

  /**
   * The rules' own copy, which the scoring screen reads first, held while the
   * write that gave `answer` waits. Made from the `game`'s where the phone has
   * none, as for a game kept for offline scoring: a read the server answers
   * before the write lands would put the other sides, or the question, back.
   */
  private async keepRules(
    tx: CacheTransaction,
    gameId: string,
    game: StoredDocument,
    answer: GameRulesAnswer
  ): Promise<void> {
    const key = gameRulesKey(gameId)
    const held = await tx.read(key)
    await tx.write(key, {
      ...(held ?? { ...game, serverDigest: null, serverBody: null }),
      body: JSON.stringify(answer),
      pending: true
    })
  }

  /**
   * A tag put on, or taken off, the phone's copy of the game's plays, and
   * the answer the server gives it, with a revision of the phone's own.
   */
  private async tagged(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'eventTag' }>
  ): Promise<{ answer: unknown } | undefined> {
    const key = eventsKey(call.gameId)
    const held = await tx.read(key)
    if (held == null) return undefined
    const raw = (call.body as Json | null)?.tag
    const tag = call.method === 'DELETE' || typeof raw !== 'string' ? null : raw
    await tx.write(key, {
      ...held,
      body: JSON.stringify(taggedEvents(parsed(held.body), call.targetId, tag)),
      pending: true
    })
    if (tag != null) await this.usedTag(tx, tag)
    // The phone's own revision, each later than the last, never compared
    // with the server's (`tagRevisions.ts`).
    this.lastTagRevision = nextLocalTagRevision(
      this.options.now(),
      this.lastTagRevision
    )
    const revision = localTagRevision(this.lastTagRevision)
    return { answer: { targetId: call.targetId, tag, revision } }
  }

  /**
   * A tag put on: the phone's stored tag choices list it first among the
   * person's recent ones, as the server's will once it lands, so the next
   * editor offers it although it reads that stored copy first. The server's
   * next answer replaces the copy.
   */
  private async usedTag(tx: CacheTransaction, raw: string): Promise<void> {
    const key = documentKeyOf('/tags')
    if (key == null) return
    const held = await tx.read(key)
    if (held == null) return
    let tag: string
    try {
      tag = normalizeTag(raw)
    } catch {
      return
    }
    const choices = parsed(held.body)
    const recent = Array.isArray(choices.recent)
      ? choices.recent.filter(
          (other): other is string => typeof other === 'string' && other !== tag
        )
      : []
    await tx.write(key, {
      ...held,
      body: JSON.stringify({
        ...choices,
        recent: [tag, ...recent].slice(0, RECENT_TAGS)
      })
    })
  }

  /**
   * A game-only player's rename, written onto the game's plays on the phone:
   * the name is the device's for his id until the server answers. The answer
   * is his roster entry as the server would give it.
   */
  private async renamed(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'guestRename' }>
  ): Promise<{ answer: unknown }> {
    const { gumboId, name } = renameOf(call)
    const held = await tx.read(eventsKey(call.gameId))
    if (held != null && gumboId != null)
      await tx.write(eventsKey(call.gameId), {
        ...held,
        body: JSON.stringify(renamedEvents(parsed(held.body), gumboId, name)),
        pending: true
      })
    const game = await tx.read(gameKey(call.gameId))
    return {
      answer: renamedGuestEntry(
        game == null ? {} : parsed(game.body),
        call.userId,
        gumboId,
        name
      )
    }
  }

  /**
   * The answer at game start, on whichever of the phone's copies of the game
   * and of its rules it has: the rules `PUT /games/:gameId/rules/choices`
   * would answer, worked out as the server does, and a copy of the rules made
   * where it has only the game's. None when the phone has the game's rules in
   * neither.
   */
  private async answeredChoice(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'rulesChoice' }>
  ): Promise<{ answer: GameRulesAnswer } | undefined> {
    const chosen = checkHomeRunAnswer(call.body)
    let answer: GameRulesAnswer | undefined
    // The rules' own copy last: where there are both, the answer is its.
    for (const key of [gameKey(call.gameId), gameRulesKey(call.gameId)]) {
      const held = await tx.read(key)
      if (held == null) continue
      const document = parsed(held.body)
      const asked = asGameRulesForGame(document.rules)
      if (asked == null) continue
      answer = unlockedAnswer(answeredRules(asked, chosen))
      await tx.write(key, {
        ...held,
        body: JSON.stringify(
          key === gameKey(call.gameId)
            ? {
                ...document,
                rules: answer.rules,
                ...answeredOther(document, chosen)
              }
            : { ...document, ...answer }
        ),
        pending: true
      })
    }
    const game = await tx.read(gameKey(call.gameId))
    if (
      answer != null &&
      game != null &&
      (await tx.read(gameRulesKey(call.gameId))) == null
    )
      await this.keepRules(tx, call.gameId, game, answer)
    return answer == null ? undefined : { answer }
  }

  /**
   * A player left off a side of the game, or put back, on the phone's copy
   * of the game: the lists `PUT /games/:gameId/unroster` would answer. None
   * when the game, or the player's gumbo id, is not on the phone.
   */
  private async unrostered(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'unroster' }>
  ): Promise<{ answer: unknown } | undefined> {
    const held = await tx.read(gameKey(call.gameId))
    if (held == null) return undefined
    const game = parsed(held.body)
    const body = (call.body ?? {}) as Json
    const side = body.side === 'home' ? 'home' : 'away'
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const gumboId = await this.gumboOf(tx, game, side, userId)
    if (gumboId == null) return undefined
    const lists = unrosteredLists(game.unrostered)
    const others = lists[side].filter(id => id !== gumboId)
    const answer = {
      ...lists,
      [side]: body.rostered === true ? others : [...others, gumboId]
    }
    await tx.write(gameKey(call.gameId), {
      ...held,
      body: JSON.stringify({ ...game, unrostered: answer }),
      pending: true
    })
    return { answer }
  }

  /**
   * The gumbo id of the person `userId` on `side` of `game`: from the game's
   * guests, either team's rosters on the phone, or the players it made.
   */
  private async gumboOf(
    tx: CacheTransaction,
    game: Json,
    side: 'away' | 'home',
    userId: string
  ): Promise<number | undefined> {
    const teamId = game[side === 'home' ? 'homeTeamId' : 'awayTeamId']
    const guests = ((game.guestPlayers ?? {}) as Json)[side]
    const lists: Json[][] = [Array.isArray(guests) ? guests.filter(isJson) : []]
    if (typeof teamId === 'string')
      for (const key of [rosterKey(teamId), fullRosterKey(teamId)]) {
        const document = await tx.read(key)
        if (document != null) lists.push(listOf(document.body))
      }
    for (const player of await tx.localPlayers())
      lists.push([parsed(player.body)])
    for (const list of lists)
      for (const entry of list)
        if (entry.userId === userId && typeof entry.gumboId === 'number')
          return entry.gumboId
    return undefined
  }

  /**
   * A game-only player made on the phone: a gumbo id no roster on the phone
   * has, his entry as the server would answer it, and his create's row id.
   */
  private async localGuest(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'guestPlayer' }>
  ): Promise<{ answer: unknown; id: string }> {
    const localId = await this.freeGumboId(tx, [])
    const body = (call.body ?? {}) as Json
    const entry = {
      ...localRosterEntry(localId, call.body as NewRosterPlayer, true),
      role: 'player'
    }
    await tx.addLocalPlayer({
      localId,
      serverId: null,
      teamId:
        typeof body.teamId === 'string' ? body.teamId : `game:${call.gameId}`,
      body: JSON.stringify(entry)
    })
    return { answer: entry, id: createRowId(localId) }
  }

  /**
   * A person who already exists, added on the phone: his roster entry, with
   * his user id, the short name the search showed and the jersey and
   * positions chosen, listed on the team's rosters on the phone. He keeps
   * his own gumbo id when the search gave one; else he takes one of the
   * phone's until the server's lands.
   */
  private async existingEntry(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'existingPlayer' }>
  ): Promise<{ answer: unknown; id?: string }> {
    const body = (call.body ?? {}) as Json
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const names = call.names ?? {}
    const known = Object.keys(names)
      .map(Number)
      .find(id => Number.isSafeInteger(id) && id > 0)
    const plain =
      call.teamId == null ? undefined : await tx.read(rosterKey(call.teamId))
    const full =
      call.teamId == null
        ? undefined
        : await tx.read(fullRosterKey(call.teamId))
    const gumboId =
      known ??
      (await this.freeGumboId(
        tx,
        [plain, full].flatMap(document =>
          document == null ? [] : listOf(document.body)
        )
      ))
    // A name full only for this reader keeps the public label beside it, as
    // the server's entry does: the field and the QR draw that one.
    const format = (key: string): Json =>
      PLAYER_NAME_PRIVACY.some(value => value === names[key])
        ? { [key]: names[key] }
        : {}
    const short = names[userId] ?? names[String(gumboId)] ?? 'Player'
    const entry: Json = {
      userId,
      gumboId,
      shortName: short,
      ...format('nameFormat'),
      ...(typeof names.compactName === 'string'
        ? { compactName: names.compactName }
        : {}),
      ...format('compactFormat'),
      avatarUrl: null,
      jersey: typeof body.jersey === 'string' ? body.jersey : null,
      positions: Array.isArray(body.positions) ? body.positions : [],
      bats: null,
      throws: null,
      isPlayer: true,
      ...(call.teamId == null ? { pool: true } : {}),
      role: call.teamId == null ? 'player' : 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null,
      walkUpSong: null
    }
    if (known == null)
      await tx.addLocalPlayer({
        localId: gumboId,
        serverId: null,
        teamId: call.teamId ?? `game:${call.gameId}`,
        body: JSON.stringify(entry)
      })
    if (call.teamId != null)
      for (const [key, document, shown] of [
        [rosterKey(call.teamId), plain, plainEntry(entry)],
        [fullRosterKey(call.teamId), full, entry]
      ] as const)
        if (document != null)
          await tx.write(key, {
            ...document,
            body: JSON.stringify([
              ...listOf(document.body).filter(
                listed => listed.userId !== userId
              ),
              shown
            ]),
            pending: true
          })
    return known == null
      ? { answer: entry, id: createRowId(gumboId) }
      : { answer: entry }
  }

  /** A gumbo id no player the phone made, and none of `entries`, has. */
  private async freeGumboId(
    tx: CacheTransaction,
    entries: Json[]
  ): Promise<number> {
    const taken = new Set<unknown>(
      (await tx.localPlayers()).map(player => player.localId)
    )
    for (const entry of entries) {
      taken.add(entry.gumboId)
      taken.add(entry.userId)
    }
    let localId: number
    do localId = randomGumboId()
    while (taken.has(localId) || taken.has(userIdOfGumbo(localId)))
    return localId
  }

  /** The server's ids of the players the phone made whose create landed. */
  private async landedIds(
    tx: CacheTransaction
  ): Promise<Map<number, LandedIds>> {
    const landed = new Map<number, LandedIds>()
    for (const player of await tx.localPlayers())
      if (player.serverId != null) {
        const userId = parsed(player.body).userId
        landed.set(player.localId, {
          serverId: player.serverId,
          userId: typeof userId === 'string' ? userId : null
        })
      }
    return landed
  }

  /** `body` applied onto `document` as the server would answer it. */
  private async applied(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'guestRename' | 'lineups' | 'events' }>,
    document: Json,
    body: unknown
  ): Promise<Json> {
    if (call.kind === 'guestRename') {
      const { gumboId, name } = renameOf(call)
      return gumboId == null ? document : renamedEvents(document, gumboId, name)
    }
    if (call.kind === 'lineups')
      return appliedLineups(document, body, `${LOCAL_PREFIX}${this.makeId()}`)
    // The lineups digest the phone answers is the one the post was built
    // on, when it names one: the scorer's next post names it in turn, and
    // as the base of an earlier row of the chain it is rewritten from that
    // row's answer, so a phone's own chain never refuses itself as stale.
    // A post naming none builds on the lineups the phone shows.
    const named = (body as Json | null)?.lineupsBase
    const lineups = await tx.read(lineupsKey(call.gameId))
    const digest =
      typeof named === 'string'
        ? named
        : lineups == null
          ? document.lineupsDigest
          : parsed(lineups.body).digest
    // The names kept beside it, by the phone's ids and by the server's for
    // a player whose create has landed since.
    const names = call.names ?? {}
    return appliedEvents(document, body, {
      gameId: call.gameId,
      plays: `${LOCAL_PREFIX}${this.makeId()}`,
      lineups: typeof digest === 'string' ? digest : null,
      newPlayId: () => `${LOCAL_PREFIX}${this.makeId()}`,
      names: {
        ...(withServerIds(names, await this.landedIds(tx)) as DeviceNames),
        ...names
      },
      compact: await this.compactNames(tx, call.gameId)
    })
  }

  /**
   * By gumbo id, the public label beside each player the game's rosters and
   * guests on the phone name otherwise for this reader (`compactName`), and
   * whether they name him in full.
   */
  private async compactNames(
    tx: CacheTransaction,
    gameId: string
  ): Promise<Record<string, { name: string; full: boolean }>> {
    const held = await tx.read(gameKey(gameId))
    if (held == null) return {}
    const game = parsed(held.body)
    const lists: Json[][] = []
    for (const side of ['away', 'home'] as const) {
      const guests = ((game.guestPlayers ?? {}) as Json)[side]
      if (Array.isArray(guests)) lists.push(guests.filter(isJson))
      const teamId = game[side === 'home' ? 'homeTeamId' : 'awayTeamId']
      if (typeof teamId === 'string')
        for (const key of [rosterKey(teamId), fullRosterKey(teamId)]) {
          const document = await tx.read(key)
          if (document != null) lists.push(listOf(document.body))
        }
    }
    const compact: Record<string, { name: string; full: boolean }> = {}
    for (const list of lists)
      for (const entry of list)
        if (
          typeof entry.gumboId === 'number' &&
          typeof entry.compactName === 'string'
        )
          compact[String(entry.gumboId)] = {
            name: entry.compactName,
            full: entry.nameFormat === 'full'
          }
    return compact
  }

  /**
   * A player made on the phone: a gumbo id no roster on the phone has, his
   * entry on the team's rosters, and his create's row id.
   */
  private async localPlayer(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'roster' }>
  ): Promise<{ answer: unknown; id: string }> {
    const plain = await tx.read(rosterKey(call.teamId))
    const full = await tx.read(fullRosterKey(call.teamId))
    const taken = new Set<unknown>(
      (await tx.localPlayers()).map(player => player.localId)
    )
    for (const document of [plain, full])
      for (const entry of document == null ? [] : listOf(document.body)) {
        taken.add(entry.gumboId)
        taken.add(entry.userId)
      }
    let localId: number
    do localId = randomGumboId()
    while (taken.has(localId) || taken.has(userIdOfGumbo(localId)))
    const entry = localRosterEntry(localId, call.body as NewRosterPlayer, true)
    await tx.addLocalPlayer({
      localId,
      serverId: null,
      teamId: call.teamId,
      body: JSON.stringify(entry)
    })
    // Only the whole names kept (a scoring screen read those): the roster
    // every other screen reads is theirs without them, so the new player is
    // listed there too until his create lands.
    const plainOf = (body: string): string =>
      JSON.stringify(listOf(body).map(plainEntry))
    const shownPlain: StoredDocument | undefined =
      plain ??
      (full == null
        ? undefined
        : {
            ...full,
            body: plainOf(full.body),
            serverDigest: null,
            serverBody:
              full.serverBody == null ? null : plainOf(full.serverBody)
          })
    for (const [key, document, shown] of [
      [rosterKey(call.teamId), shownPlain, plainEntry(entry)],
      [fullRosterKey(call.teamId), full, entry]
    ] as const)
      if (document != null)
        await tx.write(key, {
          ...document,
          body: JSON.stringify([...listOf(document.body), shown]),
          pending: true
        })
    return { answer: entry, id: createRowId(localId) }
  }

  /**
   * `body` as it is sent: the server's ids for every player the phone made
   * whose create has landed, and never a digest the phone made. A digest
   * the phone made is the game's last one from the server.
   */
  private async prepared(
    tx: CacheTransaction,
    call: QueuedCall,
    body: unknown
  ): Promise<unknown> {
    const sent = withServerIds(body, await this.landedIds(tx))
    if (call.kind === 'swapSides')
      return await this.preparedSwap(tx, call, sent)
    const field = baseField(call)
    if (field == null || (call.kind !== 'lineups' && call.kind !== 'events'))
      return sent
    const { [field]: base, ...rest } = sent as Json
    if (!isLocal(base)) return sent
    const digest = await this.serverDigest(tx, call.gameId)
    // A lineup save names a base, empty or not; a live post may name none.
    if (digest == null) return field === 'base' ? { ...rest, base: '' } : rest
    return { ...rest, [field]: digest }
  }

  /**
   * A swap as it is sent, once the writes queued ahead of it have landed.
   * A plain swap names the sides alone. A reset is prepared once, on its
   * first send: with the plays digest and generation of the game's last
   * answer from the server, which each landed play brought, and marked
   * `prepared`, so every later send of it goes as the first did, under its
   * key, whatever the phone has read since. A reset keeps its `effect` on
   * its row, which says what the phone's documents were written as when
   * there was nothing to confirm it by. Neither mark is sent
   * (`onTheWire`).
   */
  private async preparedSwap(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'swapSides' }>,
    sent: unknown
  ): Promise<unknown> {
    // Prepared already, by this build or an older one, which sent a reset
    // with no effect: as it went.
    if (!isJson(sent) || !('effect' in sent) || sent.prepared === true)
      return sent
    const { effect, ...rest } = sent
    if (effect !== 'reset') return rest
    return {
      ...rest,
      ...(await confirmedPlays(async key => await tx.read(key), call.gameId)),
      effect,
      prepared: true
    }
  }

  /** The lineups digest of the game's last answer from the server. */
  private async serverDigest(
    tx: CacheTransaction,
    gameId: string
  ): Promise<string | null> {
    return (
      (await tx.read(lineupsKey(gameId)))?.serverDigest ??
      (await tx.read(eventsKey(gameId)))?.serverDigest ??
      null
    )
  }

  /**
   * A 2xx for `call`: its row deleted, and its answer stored on the
   * documents it wrote, with every later row of its chain that wrote them
   * written over it again. Those documents stay pending until no row of the
   * chain that wrote them is left. A later row built on the lineups this
   * one replaced, or on the phone's own digest, now builds on its answer.
   */
  private async landed(
    tx: CacheTransaction,
    call: QueuedCall,
    row: OutboxRow | undefined,
    key: string,
    sent: unknown,
    answer: unknown,
    landing: Landing
  ): Promise<void> {
    if (row == null) await tx.removeKey(key)
    else await tx.remove(row.id)
    const chain = chainOf(call)
    const later = (await tx.outbox()).filter(other => other.chain === chain)
    const response = (answer ?? {}) as Json
    const rejectedScoring: ScoringMutation | undefined =
      (call.kind === 'events'
        ? response.superseded === true
          ? (sent as SaveChange).scoringMutation
          : row == null
            ? undefined
            : recoveryOfRow(row)?.rejectedScoring
        : undefined) ??
      (row?.rejectedScoring == null
        ? undefined
        : (JSON.parse(row.rejectedScoring) as ScoringMutation))
    // Renames also hold the events document. Keep the rejected input beside
    // every later writer so the final reconciliation can release its editor,
    // even if the app restarts between the scoring response and the rename.
    if ('gameId' in call && call.gameId != null)
      await this.carryRejection(tx, call.gameId, rejectedScoring, later)
    if (call.kind === 'roster') {
      await this.landedPlayer(tx, call, row, answer, later)
      return
    }
    if (call.kind === 'guestRename' || call.kind === 'eventTag') {
      await this.landedRename(tx, call, landing, rejectedScoring)
      return
    }
    if (call.kind === 'swapSides') {
      await this.landedSwap(tx, call, later, answer, landing, rejectedScoring)
      return
    }
    if (call.kind === 'unroster') {
      await this.landedUnroster(tx, call, answer)
      return
    }
    if (call.kind === 'rulesChoice') {
      await this.landedChoice(tx, call, row, sent, answer, later, landing)
      return
    }
    if (call.kind === 'guestPlayer' || call.kind === 'existingPlayer') {
      await this.landedGuest(tx, call, row, answer, later, landing)
      return
    }
    // It landed under an identity no play scored since knows. What was
    // scored on the saves it replaced was scored on this game: it builds on
    // it, queued already or still to come from a screen that has not read it.
    const replaces = row == null ? undefined : parsed(row.body).replaces
    if (
      call.kind === 'events' &&
      row != null &&
      replaces !== undefined &&
      response.superseded !== true
    ) {
      const to = (response.scoringMutation ?? null) as ScoringMutation | null
      this.landedAs.set(chain, { from: replaces, to })
      for (const other of aheadOfSwap([row, ...later], row)) {
        if (other.id === row.id || !isEventsRow(other)) continue
        const body = parsed(other.body)
        if (body.scoringBase === undefined) continue
        if (!sameBase(body.scoringBase, replaces)) continue
        other.body = JSON.stringify({ ...body, scoringBase: to })
        await tx.update(other.id, { body: other.body })
      }
    }
    const digestOf = (raw: Json): unknown =>
      call.kind === 'lineups' ? raw.digest : raw.lineupsDigest
    const digest = digestOf(response)
    const serverDigest = typeof digest === 'string' ? digest : null
    const field = baseField(call)!
    const bases = new Set<unknown>([
      (sent as Json)?.[field],
      row == null ? undefined : parsed(row.body)[field]
    ])
    for (const other of later) {
      const otherCall = callOfRow(other)
      // Writes after a swap build on its new sides: they take the digest
      // the game is read with once the swap lands.
      if (otherCall.kind === 'swapSides') break
      const otherField = baseField(otherCall)
      if (otherField == null || serverDigest == null) continue
      const body = parsed(other.body)
      const base = body[otherField]
      if (typeof base !== 'string') continue
      if (!isLocal(base) && !bases.has(base)) continue
      // A rejected parent did not reconcile its descendants' lineup bodies.
      // Preserve their original server precondition instead of authorizing
      // old lineups with the winner's digest. Resolve local aliases here so
      // prepared() cannot later replace them with that unrelated winner.
      if (response.superseded === true) {
        if (!isLocal(base)) continue
        body[otherField] = (sent as Json)?.[field] ?? ''
      } else body[otherField] = serverDigest
      other.body = JSON.stringify(body)
      await tx.update(other.id, { body: other.body })
    }
    const own = ownKey(call)
    const rewriting = later.filter(other =>
      documentsOf(callOfRow(other)).some(doc => doc.key === own)
    )
    let document = { ...response }
    // This flag describes only the rejected request, not the canonical game
    // or a later locally authored mutation applied on top of it.
    if (call.kind === 'events') delete document.superseded
    for (const other of rewriting)
      document = await this.reapplied(
        tx,
        callOfRow(other),
        own,
        document,
        parsed(other.body)
      )
    const held = await tx.read(own)
    await tx.write(own, {
      body: JSON.stringify(document),
      revision: held?.revision ?? '0',
      serverDigest,
      pending: rewriting.length > 0,
      // The server's own answer, kept beside the phone's: what a swap
      // queued behind it confirms.
      serverBody: JSON.stringify(response)
    })
    if (
      call.kind === 'events' &&
      row != null &&
      !this.direct.has(row.id) &&
      rewriting.length === 0
    )
      landing.notices.push({
        gameId: call.gameId,
        message: '',
        reconcileScoring: true,
        ...(rejectedScoring == null ? {} : { rejectedScoring })
      })
    // The game's other document carries the same lineups digest: as its
    // server digest, and in its body too unless a queued write holds it,
    // so the next answer the phone makes from it names the server's.
    const other =
      call.kind === 'lineups' ? eventsKey(call.gameId) : lineupsKey(call.gameId)
    const kept = await tx.read(other)
    if (kept != null && serverDigest != null) {
      const field = call.kind === 'lineups' ? 'lineupsDigest' : 'digest'
      await tx.write(other, {
        ...kept,
        serverDigest,
        body: kept.pending
          ? kept.body
          : JSON.stringify({ ...parsed(kept.body), [field]: serverDigest })
      })
    }
  }

  /**
   * A later write of the chain written again over `document`, the answer
   * stored for `key`: a swap exchanges its sides (and a reset empties its
   * plays), a tag labels its play, anything else as `applied` writes it.
   */
  private async reapplied(
    tx: CacheTransaction,
    call: QueuedCall,
    key: string,
    document: Json,
    body: unknown
  ): Promise<Json> {
    if (call.kind === 'eventTag') {
      const raw = (body as Json | null)?.tag
      return taggedEvents(
        document,
        call.targetId,
        call.method === 'DELETE' || typeof raw !== 'string' ? null : raw
      )
    }
    if (call.kind === 'swapSides') {
      const plays = key === eventsKey(call.gameId)
      // The sides the swap was made from, as its body names them: the
      // stored game is already written swapped, by this swap and any after.
      const { homeTeamId, awayTeamId } = isJson(body) ? body : {}
      const done = swappedDocuments(
        {
          game: { generation: document.generation, homeTeamId, awayTeamId },
          lineups: plays ? null : document,
          events: plays ? document : null
        },
        swapEffectOf({ ...call, body }),
        `${LOCAL_PREFIX}${this.makeId()}`
      )
      return (plays ? done.events : done.lineups) ?? document
    }
    return await this.applied(
      tx,
      call as Extract<
        QueuedCall,
        { kind: 'guestRename' | 'lineups' | 'events' }
      >,
      document,
      body
    )
  }

  /**
   * A swap landed: each of the game's documents nothing queued after it
   * writes is the server's to answer again, and the game, its lineups and
   * its plays are read from the server before the chain's next write is
   * sent, so it carries the new sides' generation. The lineups digest its
   * answer gave the new sides is the server's for the game's lineups and
   * plays, and the base of every later write built on the phone's own,
   * up to the next swap: a lineup another device saved between the swap
   * and that write is then refused as stale, not taken from the read
   * again. An older server answers no digest; the read again gives it.
   */
  private async landedSwap(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'swapSides' }>,
    later: OutboxRow[],
    answer: unknown,
    landing: Landing,
    rejectedScoring?: ScoringMutation
  ): Promise<void> {
    const digest =
      isJson(answer) && typeof answer.lineupsDigest === 'string'
        ? answer.lineupsDigest
        : null
    if (digest != null) {
      for (const other of later) {
        const otherCall = callOfRow(other)
        if (otherCall.kind === 'swapSides') break
        const field = baseField(otherCall)
        if (field == null) continue
        const body = parsed(other.body)
        if (!isLocal(body[field])) continue
        body[field] = digest
        other.body = JSON.stringify(body)
        await tx.update(other.id, { body: other.body })
      }
      for (const key of [lineupsKey(call.gameId), eventsKey(call.gameId)]) {
        const held = await tx.read(key)
        if (held != null) await tx.write(key, { ...held, serverDigest: digest })
      }
    }
    const written = new Set(
      later.flatMap(other => documentsOf(callOfRow(other)).map(doc => doc.key))
    )
    for (const doc of gameDocuments(call.gameId)) {
      landing.reads.push(doc.path)
      if (written.has(doc.key)) continue
      const held = await tx.read(doc.key)
      if (held?.pending === true)
        await tx.write(doc.key, { ...held, pending: false })
    }
    // The rules' own copy goes, unless an answer queued after the swap holds
    // it: the game just asked for carries the same, as the server has them.
    const rulesKey = gameRulesKey(call.gameId)
    const ofRules = written.has(rulesKey) ? undefined : await tx.read(rulesKey)
    if (ofRules != null) {
      // Unheld first: `forget` keeps a document a queued write holds.
      await tx.write(rulesKey, { ...ofRules, pending: false })
      await tx.forget(rulesKey)
    }
    // With no write of the plays queued after it, the swap is the game's
    // last: canonical scoring is readable once the read again lands, as
    // after a game's last queued save, and a scoring input the server
    // refused ahead of the swap is told with it.
    if (!written.has(eventsKey(call.gameId)))
      landing.notices.push({
        gameId: call.gameId,
        message: '',
        reconcileScoring: true,
        ...(rejectedScoring == null ? {} : { rejectedScoring })
      })
  }

  /**
   * A rename or a tag landed: the game's plays the phone wrote it onto are
   * the server's to answer again, once no write still queued holds them.
   */
  private async landedRename(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'guestRename' | 'eventTag' }>,
    landing: Landing,
    rejectedScoring?: ScoringMutation
  ): Promise<void> {
    const key = eventsKey(call.gameId)
    const writing = (await tx.outbox()).some(other =>
      documentsOf(callOfRow(other)).some(doc => doc.key === key)
    )
    const held = await tx.read(key)
    if (held != null && !writing && held.pending) {
      await tx.write(key, { ...held, pending: false })
      landing.notices.push({
        gameId: call.gameId,
        message: '',
        reconcileScoring: true,
        ...(rejectedScoring == null ? {} : { rejectedScoring })
      })
    }
  }

  private async carryRejection(
    tx: CacheTransaction,
    gameId: string,
    rejectedScoring: ScoringMutation | undefined,
    later: OutboxRow[]
  ): Promise<void> {
    if (rejectedScoring == null) return
    const key = eventsKey(gameId)
    for (const other of later)
      if (documentsOf(callOfRow(other)).some(doc => doc.key === key))
        await tx.update(other.id, {
          rejectedScoring: JSON.stringify(rejectedScoring)
        })
  }

  /**
   * The answer at game start landed: the phone's copies of the game and of
   * its rules take the rules the server says it has, another scorer's where
   * theirs came first, which the scorer is told. With a swap queued behind it
   * both copies are of the new sides, and wait for the swap's own landing: an
   * answer sent at once is only then written on them. An open scoring screen
   * reads the game again once no save of its plays is left behind it: with
   * some, the last one's landing says so.
   */
  private async landedChoice(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'rulesChoice' }>,
    row: OutboxRow | undefined,
    sent: unknown,
    answer: unknown,
    later: OutboxRow[],
    landing: Landing
  ): Promise<void> {
    const taken = asGameRulesAnswer(answer)
    const { rules } = taken
    const rulesKey = gameRulesKey(call.gameId)
    const swapped = later.some(isSwapRow)
    // A save of plays writes neither document below, and holds the whole
    // game: only the few other writes are read.
    const writing = later
      .filter(other => !isEventsRow(other) && !isSwapRow(other))
      .flatMap(other => documentsOf(callOfRow(other)).map(doc => doc.key))
    const direct = row != null && this.direct.has(row.id)
    const otherwise = rules.answer !== checkHomeRunAnswer(sent)
    if (swapped && direct && rules.answer != null)
      await this.answeredChoice(tx, {
        ...call,
        body: { homeRuns: rules.answer }
      })
    for (const key of [gameKey(call.gameId), rulesKey]) {
      const held = await tx.read(key)
      if (held == null || swapped) continue
      const served = (body: string): string => {
        const document = parsed(body)
        return JSON.stringify(
          key === rulesKey
            ? { ...document, ...taken }
            : { ...document, rules, ...answeredOther(document, rules.answer) }
        )
      }
      await tx.write(key, {
        ...held,
        body: served(held.body),
        serverBody: held.serverBody == null ? null : served(held.serverBody),
        pending: writing.includes(key)
      })
    }
    if (otherwise && rules.answer != null)
      landing.notices.push({
        gameId: call.gameId,
        message: lstrings.scoring_rule_choices_theirs
      })
    // The other order's rules on the copy are under the answer sent.
    if (otherwise && row != null && !direct && !swapped)
      landing.reads.push(`/games/${encodeURIComponent(call.gameId)}`)
    if (row != null && !direct && !later.some(isEventsRow))
      landing.notices.push({
        gameId: call.gameId,
        message: '',
        reconcileScoring: true
      })
  }

  /**
   * A player left off or put back landed: the game's lists on the phone are
   * the server's, held still while a later write of the chain writes them.
   */
  private async landedUnroster(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'unroster' }>,
    answer: unknown
  ): Promise<void> {
    const key = gameKey(call.gameId)
    const held = await tx.read(key)
    if (held == null) return
    const writing = (await tx.outbox()).some(other =>
      documentsOf(callOfRow(other)).some(doc => doc.key === key)
    )
    await tx.write(key, {
      ...held,
      body: writing
        ? held.body
        : JSON.stringify({
            ...parsed(held.body),
            unrostered: unrosteredLists(answer)
          }),
      pending: writing
    })
  }

  /**
   * A game-only player's or an existing person's add landed: the server's
   * gumbo id replaces the phone's in every later write, and a team's
   * rosters list the server's entry.
   */
  private async landedGuest(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'guestPlayer' | 'existingPlayer' }>,
    row: OutboxRow | undefined,
    answer: unknown,
    later: OutboxRow[],
    landing: Landing
  ): Promise<void> {
    if (
      call.kind === 'existingPlayer' &&
      isJson(answer) &&
      isJson(answer.pending)
    ) {
      await this.awaitsApproval(tx, call, row, later, landing)
      return
    }
    if (call.kind === 'existingPlayer') {
      this.toldOfAdd(call, row, answer, landing)
      await this.foundAdded(tx, call)
    }
    if (call.kind === 'existingPlayer' && call.teamId != null) {
      await this.landedPlayer(
        tx,
        {
          kind: 'roster',
          teamId: call.teamId,
          path: call.path,
          body: call.body
        },
        row,
        answer,
        later
      )
      return
    }
    const entry = (answer ?? {}) as Json
    const localId = row == null ? undefined : localIdOfRow(row.id)
    if (localId != null && typeof entry.gumboId === 'number')
      await tx.landPlayer(localId, entry.gumboId, JSON.stringify(entry))
  }

  /**
   * Somebody who exists landed on a team or a game, and the server told his
   * guardians, him or his coaches: the open screen says who. Nothing is said
   * of a send whose caller waited for this answer, which says it itself.
   */
  private toldOfAdd(
    call: Extract<QueuedCall, { kind: 'existingPlayer' }>,
    row: OutboxRow | undefined,
    answer: unknown,
    landing: Landing
  ): void {
    if (row == null || this.direct.has(row.id) || !isJson(answer)) return
    const notice = asAddNotice(answer.notice)
    if (notice == null) return
    const { userId } = (call.body ?? {}) as Json
    const name =
      (typeof userId === 'string' ? call.names?.[userId] : undefined) ??
      answer.shortName
    if (typeof name !== 'string') return
    landing.notices.push({
      ...(call.teamId == null
        ? { gameId: call.gameId }
        : { teamId: call.teamId }),
      message: `${name} was added. ${playerAddToldWords(notice.told)}`,
      added: true
    })
  }

  /**
   * Somebody who exists landed on a team or a game: the people the phone
   * kept as found for the team no longer list him, as the server's search
   * does not.
   */
  private async foundAdded(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'existingPlayer' }>
  ): Promise<void> {
    const body = (call.body ?? {}) as Json
    const teamId = call.teamId ?? body.teamId
    if (typeof teamId !== 'string') return
    const key = candidatesKey(teamId)
    const held = await tx.read(key)
    if (held == null) return
    let kept: Json[]
    try {
      kept = listOf(held.body)
    } catch {
      return
    }
    const left = kept.filter(listed => listed.userId !== body.userId)
    if (left.length !== kept.length)
      await tx.write(key, { ...held, body: JSON.stringify(left) })
  }

  /**
   * An add of somebody who exists that the server holds for approval
   * (`202 { pending }`): nobody was added, so the phone's entry for him and
   * the gumbo id it gave him go, and his screen is told why. Every write
   * queued since that names him by that id goes too, as a discard drops a
   * given-up create's dependants, and what they wrote is read from the
   * server again: sent, the server would refuse the phone's id and hold
   * the game behind it.
   */
  private async awaitsApproval(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'existingPlayer' }>,
    row: OutboxRow | undefined,
    later: OutboxRow[],
    landing: Landing,
    /** The server's refusal, when it refused him rather than hold him. */
    refusal?: string
  ): Promise<void> {
    const body = (call.body ?? {}) as Json
    const localId = row == null ? undefined : localIdOfRow(row.id)
    let stoodIn: string | undefined
    // Whom later writes name him by: the gumbo id the phone gave him, or the
    // one the search gave somebody who has played before.
    const target = localId ?? knownGumboId(call)
    if (target != null && row != null) {
      const create = localId == null ? row.id : createRowId(localId)
      const userId = typeof body.userId === 'string' ? body.userId : ''
      const naming = (await tx.outbox()).filter(
        other =>
          other.seq > row.seq &&
          (other.dependsOn.includes(create) ||
            namedLocalIds(parsed(other.body), new Set([target])).length > 0 ||
            (userId !== '' && other.body.includes(JSON.stringify(userId))))
      )
      // Nothing scored is lost: in each game a write already names him, a
      // placeholder plays in his place, made before those writes go.
      const games = new Map<string, OutboxRow[]>()
      const elsewhere: OutboxRow[] = []
      for (const other of naming)
        if (other.gameId == null) elsewhere.push(other)
        else
          games.set(other.gameId, [...(games.get(other.gameId) ?? []), other])
      for (const [gameId, rows] of games) {
        const placeholder = await this.standIn(tx, call, gameId, row.seq)
        if (placeholder == null) {
          elsewhere.push(...rows)
          continue
        }
        stoodIn ??= gameId
        const swap = (value: unknown): unknown =>
          standInFor(value, target, userId, placeholder)
        for (const other of rows) {
          await tx.remove(other.id)
          const names: DeviceNames =
            other.names == null ? {} : (JSON.parse(other.names) as DeviceNames)
          await tx.enqueue({
            id: other.id,
            idempotencyKey: other.idempotencyKey,
            chain: other.chain,
            method: other.method,
            path: other.path,
            body: JSON.stringify(swap(parsed(other.body))),
            names:
              other.names == null
                ? null
                : JSON.stringify({
                    ...(swap(names) as DeviceNames),
                    [String(placeholder.localId)]: placeholder.name
                  }),
            dependsOn: [
              ...other.dependsOn.filter(id => id !== create),
              placeholder.rowId
            ],
            gameId: other.gameId,
            background: other.background,
            foldVersion: other.foldVersion,
            log:
              other.log == null
                ? null
                : JSON.stringify(swap(parsed(other.log))),
            seq: other.seq
          })
        }
        // The game's kept session logs, one ahead of each queued swap and one
        // on its newest save, need not sit on a save that names the player:
        // they name the placeholder too.
        const swapped = new Set(rows.map(other => other.id))
        for (const other of await tx.outbox())
          if (
            other.gameId === gameId &&
            other.log != null &&
            !swapped.has(other.id)
          )
            await tx.update(other.id, {
              log: JSON.stringify(swap(parsed(other.log)))
            })
        // The game's documents on the phone those writes hold read so too.
        const keys = new Set(
          rows.flatMap(other =>
            documentsOf(callOfRow(other)).map(doc => doc.key)
          )
        )
        for (const key of keys) {
          const held = await tx.read(key)
          if (held == null) continue
          await tx.write(key, {
            ...held,
            body: JSON.stringify(swap(parsed(held.body)))
          })
        }
        landing.reads.push(
          ...rows.flatMap(other =>
            documentsOf(callOfRow(other)).map(doc => doc.path)
          )
        )
      }
      // A write of no game naming him cannot be given a placeholder.
      if (elsewhere.length > 0)
        landing.reads.push(
          ...(await this.drop(tx, new Set(elsewhere.map(other => other.id))))
        )
      if (localId != null) await tx.forgetLocalPlayer(localId)
    }
    if (call.teamId != null)
      for (const key of [rosterKey(call.teamId), fullRosterKey(call.teamId)]) {
        const held: StoredDocument | undefined = await tx.read(key)
        if (held == null) continue
        await tx.write(key, {
          ...held,
          body: JSON.stringify(
            listOf(held.body).filter(
              listed =>
                listed.userId !== body.userId &&
                (localId == null || listed.gumboId !== localId)
            )
          ),
          pending: later.length > 0 && held.pending
        })
      }
    landing.notices.push(
      stoodIn != null
        ? {
            gameId: stoodIn,
            message:
              refusal == null
                ? STAND_IN_MESSAGE
                : `Not added: ${refusal} A placeholder plays for him in this game.`,
            reread: true
          }
        : {
            ...(call.teamId == null
              ? { gameId: call.gameId }
              : { teamId: call.teamId }),
            message:
              refusal == null
                ? PENDING_APPROVAL_MESSAGE
                : `Not added: ${refusal}`
          }
    )
  }

  /**
   * Queues a game-only placeholder for `gameId` on the side somebody whose
   * add waits on approval was to play, named as the roster editor names its
   * placeholders (the team's name cut short, then a letter), never as he
   * is: his create's place in the queue (`seq`), and a gumbo id of the
   * phone's. None when the game is not on the phone.
   */
  private async standIn(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'existingPlayer' }>,
    gameId: string,
    seq: number
  ): Promise<
    | {
        localId: number
        rowId: string
        name: string
        first: string
        last: string
      }
    | undefined
  > {
    const body = (call.body ?? {}) as Json
    const held = await tx.read(gameKey(gameId))
    if (held == null) return undefined
    const game = parsed(held.body)
    const teamId = call.teamId ?? body.teamId
    const side =
      body.side === 'home' || body.side === 'away'
        ? body.side
        : teamId === game.homeTeamId
          ? 'home'
          : teamId === game.awayTeamId
            ? 'away'
            : undefined
    if (side == null) return undefined
    const teamName = game[side === 'home' ? 'homeTeamName' : 'awayTeamName']
    const prefix = placeholderTeamName(
      typeof teamName === 'string' ? teamName : ''
    )
    const guests = isJson(game.guestPlayers)
      ? Object.values(game.guestPlayers).flatMap(list =>
          Array.isArray(list) ? list : []
        )
      : []
    const taken = new Set(
      [
        ...guests,
        ...(await tx.localPlayers()).map(player => parsed(player.body))
      ]
        .flatMap(entry =>
          isJson(entry)
            ? [
                entry.shortName,
                entry.fullName,
                (entry.nameDetails as Json | undefined)?.displayName
              ]
            : []
        )
        .filter((name): name is string => typeof name === 'string')
        .map(name => name.toLowerCase())
    )
    let index = 0
    while (taken.has(`${prefix} ${placeholderSuffix(index)}`.toLowerCase()))
      index++
    const last = placeholderSuffix(index)
    const guest: Extract<QueuedCall, { kind: 'guestPlayer' }> = {
      kind: 'guestPlayer',
      gameId,
      path: `/games/${encodeURIComponent(gameId)}/guest-players`,
      body: {
        side,
        ...(typeof teamId === 'string' ? { teamId } : {}),
        firstName: prefix,
        lastName: last,
        jersey: typeof body.jersey === 'string' ? body.jersey : null,
        positions: Array.isArray(body.positions) ? body.positions : [],
        bats: 'right',
        throws: 'right'
      }
    }
    const made = await this.localGuest(tx, guest)
    await tx.enqueue({
      id: made.id,
      idempotencyKey: this.makeId(),
      chain: chainOf(guest),
      method: methodOf(guest),
      path: guest.path,
      body: JSON.stringify(guest.body),
      names: null,
      dependsOn: [],
      gameId,
      background: true,
      foldVersion: FOLD_VERSION,
      seq
    })
    return {
      localId: localIdOfRow(made.id)!,
      rowId: made.id,
      name: `${prefix} ${last}`,
      first: prefix,
      last
    }
  }

  /** A player's create landed: his ids recorded, his entries the server's. */
  private async landedPlayer(
    tx: CacheTransaction,
    call: Extract<QueuedCall, { kind: 'roster' }>,
    row: OutboxRow | undefined,
    answer: unknown,
    later: OutboxRow[]
  ): Promise<void> {
    const entry = (answer ?? {}) as Json
    const localId = row == null ? undefined : localIdOfRow(row.id)
    if (localId != null && typeof entry.gumboId === 'number')
      await tx.landPlayer(localId, entry.gumboId, JSON.stringify(entry))
    for (const [key, shown] of [
      [rosterKey(call.teamId), plainEntry(entry)],
      [fullRosterKey(call.teamId), entry]
    ] as const) {
      const held: StoredDocument | undefined = await tx.read(key)
      if (held == null) continue
      const others = listOf(held.body).filter(
        listed =>
          listed.userId !== entry.userId &&
          (localId == null || listed.gumboId !== localId)
      )
      await tx.write(key, {
        ...held,
        body: JSON.stringify([...others, shown]),
        pending: later.length > 0 && held.pending
      })
    }
  }

  /**
   * A send of `chain` that is to be tried again: with no signal every chain
   * waits, and after a 5xx only `chain`, each on a backoff of its own.
   */
  private failed(
    outcome: { kind: 'retry'; network: boolean; shared?: boolean },
    chain: string
  ): void {
    this.lastNetwork = outcome.network
    const backoff = (failures: number): number =>
      BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1] *
      (1 + this.options.random() * JITTER)
    // No signal: every chain waits.
    if (outcome.network) {
      this.failures++
      const wait = backoff(this.failures)
      this.retryAt = this.options.now() + wait
      this.schedule(wait)
      return
    }
    // A server asking to slow down: every chain waits, on its own backoff.
    if (outcome.shared === true) {
      this.serverFailures++
      const wait = backoff(this.serverFailures)
      this.serverRetryAt = this.options.now() + wait
      this.schedule(wait)
      return
    }
    const failures = (this.chainWaits.get(chain)?.failures ?? 0) + 1
    const wait = backoff(failures)
    this.chainWaits.set(chain, {
      failures,
      retryAt: this.options.now() + wait
    })
    this.schedule(wait)
  }

  /** A send of `chain` answered: the signal is back, and its backoff over. */
  private succeeded(chain: string): void {
    this.failures = 0
    this.retryAt = 0
    this.lastNetwork = false
    this.chainWaits.delete(chain)
    // The server's slow-down is over only once its wait has passed.
    if (this.options.now() >= this.serverRetryAt) this.serverFailures = 0
  }

  /**
   * The chains still waiting out a 5xx, with `skipped`; a wait that is over
   * is forgotten. Gives the soonest wait left, in milliseconds from now.
   */
  private waitingChains(skipped: ReadonlySet<string>): {
    chains: Set<string>
    soonest: number | undefined
  } {
    const now = this.options.now()
    const chains = new Set(skipped)
    let soonest: number | undefined
    for (const [chain, { retryAt }] of this.chainWaits) {
      if (retryAt <= now) continue
      chains.add(chain)
      soonest = Math.min(soonest ?? Infinity, retryAt - now)
    }
    return { chains, soonest }
  }

  /**
   * Wakes the queue in `ms`, unless a wake already set comes sooner: a
   * lease's long wait never puts off the backoff of a chain a 5xx skipped.
   */
  private schedule(ms: number): void {
    const now = this.options.now()
    const at = now + ms
    if (this.timer != null && now < this.timerAt && this.timerAt <= at) return
    this.options.clearTimer(this.timer)
    this.timerAt = at
    this.timer = this.options.setTimer(() => {
      this.timer = undefined
      this.wake()
    }, ms)
  }

  /**
   * The next row to send, or none, as one transaction: never one of the
   * chains in `skipped`, which wait out a server that could not answer. A
   * save of plays comes with the run of its chain's saves after it, sent
   * together as one.
   */
  private async pick(
    tx: CacheTransaction,
    skipped: ReadonlySet<string> = new Set(),
    /** The rules of each game this drain read from the server; null for none. */
    rulesRead: ReadonlyMap<string, GameRulesForGame | null> = new Map()
  ): Promise<{
    row?: OutboxRow
    /** The saves sent together, the first `row`, each with its sent body. */
    run?: OutboxRow[]
    /** The key a run is sent under. */
    key?: string
    call?: QueuedCall
    body?: unknown
    /**
     * A save of plays with no rules for a game whose rules (`rules`) do not
     * fold like Baseball: it was folded as Baseball, and is judged as a
     * save an older build queued is.
     */
    unruled?: boolean
    rules?: GameRulesForGame
    /**
     * A save of plays with no rules for a game whose rules the phone does
     * not know: the drain reads them before it judges it.
     */
    rulesUnread?: boolean
    changed: boolean
    leaseEnds?: number
  }> {
    const now = this.options.now()
    const rows = await tx.outbox()
    for (const row of rows)
      if (
        row.state === 'inflight' &&
        !this.direct.has(row.id) &&
        (row.leaseUntil == null || row.leaseUntil < now)
      ) {
        row.state = 'pending'
        row.leaseUntil = null
        await tx.update(row.id, { state: 'pending', leaseUntil: null })
      }
    const heads = new Map<string, OutboxRow>()
    for (const row of rows) if (!heads.has(row.chain)) heads.set(row.chain, row)
    const byId = new Map(rows.map(row => [row.id, row]))
    // A row held, or behind a held row of its own chain, will not land.
    const stuck = (id: string): OutboxRow | undefined => {
      const row = byId.get(id)
      if (row == null) return undefined
      if (isHeld(row.state)) return row
      const head = heads.get(row.chain)!
      return isHeld(head.state) ? head : undefined
    }
    const made = new Set(
      (await tx.localPlayers())
        .filter(player => player.serverId != null)
        .map(player => player.localId)
    )
    const unmade = (id: string): boolean => {
      const localId = localIdOfRow(id)
      return localId != null && !made.has(localId)
    }
    let changed = false
    let leaseEnds: number | undefined
    const ready: OutboxRow[] = []
    for (const head of heads.values()) {
      if (
        isHeld(head.state) ||
        this.outdated.has(head.chain) ||
        this.givingUp.has(head.chain) ||
        skipped.has(head.chain)
      )
        continue
      if (head.state === 'inflight') {
        leaseEnds = Math.min(leaseEnds ?? Infinity, head.leaseUntil!)
        continue
      }
      const holding = head.dependsOn.map(stuck).find(row => row != null)
      if (holding != null) {
        changed = true
        await this.park(
          tx,
          rows,
          head,
          holding.message ?? 'A player this names could not be added.'
        )
        continue
      }
      // A create given up on this phone: the player it names was never
      // made, and the server would refuse the phone's own id for him.
      const lost = head.dependsOn.some(id => !byId.has(id) && unmade(id))
      if (lost) {
        changed = true
        await this.park(tx, rows, head, LOST_PLAYER_MESSAGE)
        continue
      }
      if (head.dependsOn.some(id => byId.has(id))) continue
      ready.push(head)
    }
    // A chain with nothing left sends its saves together again.
    for (const chain of this.unmerged)
      if (!heads.has(chain)) this.unmerged.delete(chain)
    for (const chain of this.recovering)
      if (!heads.has(chain)) this.recovering.delete(chain)
    const row = ready.sort((a, b) => a.seq - b.seq)[0]
    if (row == null) return { changed, leaseEnds }
    const call = callOfRow(row)
    // The body goes as it went the first time, byte for byte, under its
    // key: built once (the server's ids, the server's digest) and kept on
    // the row. Built again, it is the same request, so the key still is.
    let text = JSON.stringify(await this.prepared(tx, call, parsed(row.body)))
    // A save of plays goes with the chain's saves queued after it, each
    // built on the one before, as one save: a live view gets them in one
    // update. A chain the server did not take so goes a row at a time.
    let run = [{ ...row, body: text }]
    let key: string | undefined
    const head = parsed(row.body)
    // The runs the head was sent with and not answered, each kept while
    // every row of it is still queued after the head, as it went.
    const own = rows.filter(
      other => other.chain === row.chain && other.seq >= row.seq
    )
    const endOf = (mark: MergedSend): number => {
      const end = own.findIndex(other => other.id === mark.last)
      return end > 0 &&
        own
          .slice(1, end + 1)
          .every(
            other => other.state === 'pending' && !this.direct.has(other.id)
          )
        ? end
        : -1
    }
    const marks = marksOf(head).filter(mark => endOf(mark) > 0)
    if (marks.length !== marksOf(head).length) {
      text = withMarks(parsed(text), marks)
      run = [{ ...row, body: text }]
    }
    // The game's rules, where the phone knows them: as this drain read them,
    // else as its copy of the game holds them; null where the server served
    // none. Looked up once, and only for a save with none, which was folded
    // as Baseball: a pick whose saves all name theirs reads no game.
    let known: { rules: GameRulesForGame | null | undefined } | undefined
    const rulesOfGame = async (): Promise<
      GameRulesForGame | null | undefined
    > => {
      if (call.kind !== 'events') return undefined
      known ??= {
        rules: rulesRead.has(call.gameId)
          ? rulesRead.get(call.gameId)
          : (asGameRulesForGame(
              parsed((await tx.read(gameKey(call.gameId)))?.body ?? '{}').rules
            ) ?? undefined)
      }
      return known.rules
    }
    /** Whether the game's rules are known to fold like Baseball, or the server served none. */
    const baseballLike = (
      rules: GameRulesForGame | null | undefined
    ): boolean => rules === null || (rules != null && foldsLikeBaseball(rules))
    const ruleless = call.kind === 'events' && head.rules === undefined
    const gameRules = ruleless ? await rulesOfGame() : undefined
    const rulesUnread = ruleless && gameRules === undefined
    const unruled = ruleless && gameRules != null && !baseballLike(gameRules)
    // A head an older build folded is judged on its own first: its runs go
    // again once it is this build's, and none of them waits in flight on it.
    const older =
      call.kind === 'events' &&
      ((row.foldVersion ?? 0) < FOLD_VERSION ||
        missingScoringBase(row) ||
        unruled ||
        rulesUnread)
    // Answered as built on another scorer's write: the newest of them goes
    // again as it went, under its key, and grows by nothing queued since.
    const replayed =
      !older && this.recovering.has(row.chain) ? marks.at(-1) : undefined
    if (replayed != null) {
      run = [{ ...row, body: text }, ...own.slice(1, endOf(replayed) + 1)]
      key = replayed.key
    } else if (!older) this.recovering.delete(row.chain)
    if (
      key == null &&
      !older &&
      call.kind === 'events' &&
      head.scoringMutation != null &&
      head.scoringBase !== undefined &&
      row.foldVersion === FOLD_VERSION &&
      !endsRun(row) &&
      !this.released.has(row.idempotencyKey) &&
      !this.unmerged.has(row.chain)
    ) {
      const lineupsBase = parsed(text).lineupsBase
      // The rules a save was folded with: its own, or, where it names none,
      // Baseball, for a game known to fold like it; null where it cannot be
      // told. The server takes a run's last rules for every play in it.
      const foldedWith = async (
        body: Json
      ): Promise<GameRulesForGame | null> =>
        body.rules !== undefined
          ? asGameRulesForGame(body.rules)
          : baseballLike(await rulesOfGame())
            ? BASEBALL_GAME_RULES
            : null
      const headFold = await foldedWith(head)
      for (const next of rows) {
        if (next.chain !== row.chain || next.seq <= row.seq) continue
        const previous = parsed(run[run.length - 1].body)
        const body = parsed(next.body)
        const nextCall = callOfRow(next)
        const own = body.scoringMutation as ScoringMutation | undefined
        const before = previous.scoringMutation as ScoringMutation
        if (
          next.state !== 'pending' ||
          this.direct.has(next.id) ||
          next.path !== row.path ||
          nextCall.kind !== 'events' ||
          next.foldVersion !== FOLD_VERSION ||
          endsRun(next) ||
          body.generation !== head.generation ||
          own == null ||
          body.scoringBase === undefined ||
          !sameScoringMutation(
            body.scoringBase as ScoringMutation | null,
            before
          ) ||
          // An Undo that takes plays back goes alone.
          own.frontier < before.frontier ||
          (body.plays as GumboPlay[]).some(
            play => play.about.atBatIndex === FINAL_INDEX
          ) ||
          next.dependsOn.some(id => byId.has(id) || unmade(id))
        )
          break
        // A save folded otherwise than the head goes after it, on its own,
        // as one with no rules does where the game is not known to fold
        // like Baseball.
        const fold = await foldedWith(body)
        if (fold == null || headFold == null || !foldsAlike(fold, headFold))
          break
        const prepared = JSON.stringify(await this.prepared(tx, nextCall, body))
        if (parsed(prepared).lineupsBase !== lineupsBase) break
        run.push({ ...next, body: prepared })
      }
    }
    // A head that would go alone while it still holds a run sent before
    // with no answer goes with that run again first, as it went, under its
    // key: the server may hold it, and the head's own answer could not say.
    const unanswered = older ? undefined : marks.at(-1)
    if (run.length === 1 && key == null && unanswered != null) {
      run = [run[0], ...own.slice(1, endOf(unanswered) + 1)]
      key = unanswered.key
    }
    // Marked before it goes, beside the runs sent before it: should no
    // answer ever come, not even after the app stops, the server may hold
    // any of them.
    if (run.length > 1 && key == null) {
      key = runKey(run)
      run[0] = { ...run[0], body: markedHead(run, key) }
    }
    for (const sent of run) {
      const stored = rows.find(other => other.id === sent.id)!
      await tx.update(sent.id, {
        state: 'inflight',
        leaseUntil: now + LEASE_MS,
        ...(sent.body === stored.body ? {} : { body: sent.body })
      })
    }
    // In the transaction that puts it in flight: a chain being given up
    // waits for it from here.
    let end!: () => void
    const done = new Promise<void>(resolve => {
      end = resolve
    })
    this.drainSend = { chain: row.chain, done, end }
    if (rulesUnread) return { row, call, rulesUnread, changed }
    if (unruled && gameRules != null)
      return {
        row,
        call,
        body: onTheWire(call, JSON.parse(text)),
        unruled,
        rules: gameRules,
        changed
      }
    if (run.length === 1)
      return { row, call, body: onTheWire(call, JSON.parse(text)), changed }
    const together = mergeRun(run)
    return {
      row,
      run,
      key: key!,
      call: together,
      body: onTheWire(together, together.body),
      changed
    }
  }

  /** The drain is through with the row it picked. */
  private endDrainSend(): void {
    const send = this.drainSend
    this.drainSend = undefined
    send?.end()
  }

  /** Parks `row` and every later row of its chain. */
  private async park(
    tx: CacheTransaction,
    rows: OutboxRow[],
    row: OutboxRow,
    message: string
  ): Promise<void> {
    for (const other of rows)
      if (other.chain === row.chain && other.seq >= row.seq)
        await tx.update(other.id, {
          state: 'parked',
          leaseUntil: null,
          ...(other.id === row.id ? { message } : {})
        })
  }

  private async drainOnce(): Promise<void> {
    try {
      await this.drainRows()
    } finally {
      // However the drain ends, it is through with the row it picked.
      this.endDrainSend()
    }
  }

  private async drainRows(): Promise<void> {
    // What this drain made of each game's older saves, read once for all of
    // a game's rows.
    const verdicts = new Map<string, OlderVerdict>()
    // The rules of each game this drain read from the server, for its saves
    // with none; null where the server served none.
    const rulesRead = new Map<string, GameRulesForGame | null>()
    // Saves `judgeOlder` found beaten, which go as they were queued.
    const lost = new Set<string>()
    // Chains a 5xx sent back this time: they wait, and the others go on, as
    // every write is queued and a game's trouble is its own. No signal
    // stops them all.
    const skipped = new Set<string>()
    for (;;) {
      // Through with the row the last pass picked, however it went.
      this.endDrainSend()
      if (!this.active) return
      if (this.paused != null) {
        if (this.options.token() === this.paused.token) return
        this.paused = undefined
      }
      const wait =
        Math.max(this.retryAt, this.serverRetryAt) - this.options.now()
      if (wait > 0) {
        if (this.timer == null) this.schedule(wait)
        return
      }
      const store = await this.options.store()
      if (store == null) return
      const waiting = this.waitingChains(skipped)
      const picked = await store.atomically(
        async tx => await this.pick(tx, waiting.chains, rulesRead)
      )
      if (picked.changed) this.notify()
      const { row, call } = picked
      if (row == null || call == null) {
        if (picked.leaseEnds != null)
          this.schedule(Math.max(0, picked.leaseEnds - this.options.now()))
        else if (waiting.chains.size === 0) this.idle = true
        // A chain a 5xx sent back goes again on its own backoff: nothing
        // else may come to wake it while the app stays open, and another
        // chain's sends never end it early. A wait that ran out while the
        // pick ran goes now: a timer wakes the queue on a whole millisecond,
        // which can be a fraction before the wait it was set for is over.
        const left = this.waitingChains(new Set()).soonest
        if (left != null) this.schedule(left)
        else if (waiting.chains.size > 0) this.schedule(0)
        return
      }
      // The saves sent together, or the row alone, under the key it goes with.
      const run = picked.run ?? [row]
      const key = picked.key ?? row.idempotencyKey
      // The session changed while the row was read: it is not the new
      // session's to send, or to read the game for. It waits for its own
      // person's.
      if (this.options.owns?.() === false) {
        await store
          .atomically(async tx => {
            for (const sent of run)
              await tx.update(sent.id, { state: 'pending', leaseUntil: null })
          })
          .catch(() => undefined)
        return
      }
      // A save of plays with no rules for a game whose rules the phone does
      // not know: they are read first, and the save picked again.
      if (picked.rulesUnread === true && call.kind === 'events') {
        // A read of the chain's, which `giveUp`'s deadline aborts like its
        // sends.
        const read = this.chainRead(row)
        let failed: Outcome | undefined
        try {
          // The game alone, into the phone's copy of it: a later drain finds
          // its rules there, and reads nothing.
          await this.options.read?.(
            `/games/${encodeURIComponent(call.gameId)}`,
            read.signal
          )
          // As the server served them, should a queued write hold the copy.
          // None served is Baseball: the save goes as it was queued.
          rulesRead.set(
            call.gameId,
            asGameRulesForGame(
              parsed(
                serverBodyOf(await store.read(gameKey(call.gameId))) ?? '{}'
              ).rules
            )
          )
        } catch (error: unknown) {
          if (read.signal.aborted) {
            await this.backToPending(store, row)
            continue
          }
          // A read that failed as a send would waits as one; any other
          // leaves the game's rules unknown, and the save goes as queued.
          const outcome = outcomeOf(error, call)
          if (
            outcome.kind === 'retry' ||
            outcome.kind === 'auth' ||
            outcome.kind === 'update'
          )
            failed = outcome
          else rulesRead.set(call.gameId, null)
        } finally {
          read.end()
        }
        if (failed != null) {
          const go = await this.settle(
            store,
            row,
            call,
            parsed(row.body),
            failed
          )
          this.notify()
          if (!go) {
            if (failed.kind !== 'retry' || failed.network) return
            skipped.add(row.chain)
          }
          continue
        }
        // Picked again, its game's rules known.
        await store
          .atomically(async tx => {
            await tx.update(row.id, { state: 'pending', leaseUntil: null })
          })
          .catch(() => undefined)
        continue
      }
      // A save of plays an older build folded goes as this build folds it
      // where its game kept a log, and as it was queued only where that
      // build folded the game as this one does. So does one with no rules
      // for a game whose rules do not fold like Baseball, folded under them.
      if (
        call.kind === 'events' &&
        !lost.has(row.id) &&
        ((row.foldVersion ?? 0) < FOLD_VERSION ||
          missingScoringBase(row) ||
          picked.unruled === true)
      ) {
        const go = await this.judgeOlder(
          store,
          row,
          call,
          verdicts,
          lost,
          picked.unruled === true ? picked.rules : undefined
        )
        this.notify()
        if (!go) return
        continue
      }
      let outcome: Outcome | typeof CUT
      const request = this.outRequest(row.chain, key)
      try {
        const sent = this.options.send(
          methodOf(call),
          row.path,
          sentBody(call, picked.body),
          key,
          request.signal
        )
        sent.then(request.end, request.end)
        const answer = await Promise.race([
          sent,
          cutOff(request.signal).then(() => CUT)
        ])
        outcome = answer === CUT ? CUT : { kind: 'ok', answer }
      } catch (error: unknown) {
        outcome = request.signal.aborted ? CUT : outcomeOf(error, call)
      }
      // Given up at `giveUp`'s deadline: its answer, should it come, is
      // nobody's, and no sign of the network. The row waits as it was, for
      // `giveUp` to drop.
      if (outcome === CUT) {
        await store
          .atomically(async tx => {
            for (const sent of run)
              await tx.update(sent.id, { state: 'pending', leaseUntil: null })
          })
          .catch(() => undefined)
        continue
      }
      const go =
        run.length > 1
          ? await this.settleRun(store, run, key, call, picked.body, outcome)
          : await this.settle(store, row, call, picked.body, outcome)
      // Answered under its key, the row's own send says what the server did.
      if (outcome.kind !== 'retry') {
        this.released.delete(key)
        for (const sent of run) this.released.delete(sent.idempotencyKey)
      }
      this.notify()
      if (!go) {
        if (outcome.kind !== 'retry' || outcome.network) return
        skipped.add(row.chain)
      }
    }
  }

  /**
   * Sends a save of plays an older build queued in `row` as this build
   * folds the game: from the newest session log the game's chain kept,
   * played again on the server's plays, or, where there is none or it cannot
   * be played again, as it was queued where that build folded the game as
   * this one does.
   * A rebuilt game is sent once, in the chain's last such save, in its place
   * in the queue and on what that save was built on, and the chain's earlier
   * saves an older build queued are dropped: it holds them all, and whatever
   * else the chain queued between them still goes first, in order.
   * The row keeps what the post was built on (its lineups base and
   * generation). Rebuilt on the scoring the server has, it is a fresh
   * conditional request, with a key of its own; one that names no scoring
   * base keeps its key, and if its older body landed, a reused-key response
   * reads that game again. A legacy request missing its observed scoring
   * base must be rebuilt so: fold agreement alone never authorizes that
   * upgrade. Unverifiable work stays parked.
   * A save that lost before the newest log was begun, on a game the log does
   * not hold it in, is not in the rebuilt game: it goes as it was queued
   * (`lost`), for the server to answer as beaten, before it asks for its
   * rules, and for its moves and its lineup change to be answered for.
   * A read that fails for want
   * of the signal, a sign-in or an update waits as a send that failed so
   * would; any other holds the save, parked. What this drain made of a game
   * an older build folded alike is kept in `verdicts` for the rest of its
   * rows. Answers whether the drain goes on.
   *
   * A save with no rules for a game whose rules do not fold like Baseball
   * (`rules`, the game's) was folded as Baseball, by a build before games
   * carried rules or on a copy of the game that carried none: it is judged
   * so too, rebuilt under the game's rules and sent carrying them, and held
   * where it cannot be. That a build folded the game alike says nothing of
   * its rules, so such a save never goes as it was queued.
   */
  private async judgeOlder(
    store: DocumentStore,
    row: OutboxRow,
    call: Extract<QueuedCall, { kind: 'events' }>,
    verdicts: Map<string, OlderVerdict>,
    lost: Set<string>,
    rules?: GameRulesForGame
  ): Promise<boolean> {
    const needsBase = missingScoringBase(row)
    const needsRules = rules != null
    // The saves behind a queued swap are of the other sides, judged apart.
    // Read before the log is, so a play queued since changes `cover`.
    const { swap, cover } = await this.sideOf(store, row)
    const side = JSON.stringify([row.chain, swap?.id ?? null])
    let verdict = verdicts.get(side)
    // Made under other rules, it is made again.
    if (
      verdict != null &&
      (verdict.rules == null || rules == null
        ? verdict.rules !== rules
        : !foldsAlike(verdict.rules, rules))
    )
      verdict = undefined
    if (verdict == null) {
      const { log, seq: upTo } = (await this.newestLog(store, row)) ?? {}
      // Reads of the chain's, which `giveUp`'s deadline aborts like its
      // sends (`chainRead`).
      const read = this.chainRead(row)
      try {
        const change =
          log == null
            ? null
            : ((await this.options.rebuildEvents?.(
                call.gameId,
                log,
                read.signal,
                rules,
                homeBefore(swap)
              )) ?? null)
        // A game the log cannot be played on again still goes as it was
        // queued where that build folded it as this one does.
        verdict =
          change != null
            ? { change, upTo, cover }
            : {
                alike:
                  !needsBase &&
                  !needsRules &&
                  ((await this.options.olderSave?.(
                    call.gameId,
                    row.foldVersion,
                    read.signal
                  )) ??
                    false)
              }
      } catch (error: unknown) {
        if (read.signal.aborted) return await this.backToPending(store, row)
        // A read that failed as a send would waits as one: for the signal,
        // for a sign-in, for an update. Any other only decided how to send
        // the save, so it holds the save rather than give it up.
        const outcome = outcomeOf(error, call)
        if (mayYetSucceed(outcome))
          return await this.settle(store, row, call, parsed(row.body), outcome)
        verdict = { alike: false }
      } finally {
        read.end()
      }
      verdicts.set(side, rules == null ? verdict : { ...verdict, rules })
    }
    const { change, alike, upTo, cover: madeFrom } = verdict
    await store.atomically(async tx => {
      const queue = (await tx.outbox()).filter(
        other => other.chain === row.chain
      )
      // A play scored since is not in it: rebuilt again, from the newest log.
      if (change != null && coverOf(queue, row) !== madeFrom) {
        verdicts.delete(side)
        await tx.update(row.id, { state: 'pending', leaseUntil: null })
        return
      }
      const { scoringBase } = call.body as SaveChange
      if (
        change?.scoringBase !== undefined &&
        scoringBase !== undefined &&
        !sameScoringMutation(scoringBase, change.scoringBase) &&
        (await this.savesBehind(tx, row, call.body)).apart.some(
          other => other.row.seq === upTo
        )
      ) {
        lost.add(row.id)
        await tx.update(row.id, {
          foldVersion: FOLD_VERSION,
          state: 'pending',
          leaseUntil: null
        })
      } else if (
        change != null &&
        (!needsBase || change.scoringBase !== undefined)
      ) {
        // Stored, it is done with: what is queued from now on goes on top of it.
        verdicts.delete(side)
        const { plays, remove, currentPlay, fenceDistanceFt } = change
        // The rebuilt game covers every save its log was scored on, whichever
        // build queued it: one left behind would put the server's game back
        // to where it ended. The last of them sends it, in its place, on what
        // it was built on, so a lineup change queued between them still goes
        // before it; the earlier ones go.
        const chain = aheadOfSwap(queue, row)
        const apart = apartFromLog(chain, upTo)
        const older = chain.filter(
          other =>
            callOfRow(other).kind === 'events' &&
            (other.id === row.id || !apart.has(other.id))
        )
        const last = older.at(-1) ?? row
        const identity = rebuiltIdentity(
          change,
          older,
          await tx.read(eventsKey(call.gameId))
        )
        for (const other of older)
          if (other.id !== last.id) await tx.remove(other.id)
        // The rules it was rebuilt under, posted; none where it folded on
        // a copy of the game the server served none in.
        const { rules: _rules, ...kept } = parsed(last.body)
        const folded = change.rules ?? rules
        await tx.update(last.id, {
          // The old request may already own its key after a lost response. A
          // write on the scoring just read is taken only while that stands,
          // so under a new one neither can count twice.
          ...(change.scoringBase === undefined
            ? {}
            : { idempotencyKey: this.makeId() }),
          body: JSON.stringify({
            ...kept,
            plays,
            remove,
            ...(currentPlay === undefined ? {} : { currentPlay }),
            ...(fenceDistanceFt === undefined ? {} : { fenceDistanceFt }),
            ...(folded === undefined ? {} : { rules: folded }),
            ...(change.scoringBase === undefined
              ? {}
              : {
                  scoringBase: change.scoringBase,
                  ...identity,
                  scoringHistory: change.scoringHistory
                })
          }),
          names: JSON.stringify(change.names ?? {}),
          lineupRecovery: rebuiltRecovery(change, last),
          foldVersion: FOLD_VERSION,
          state: 'pending',
          leaseUntil: null
        })
        await this.movesRebuilt(tx, chain, [...older, last], apart, upTo)
      } else if (alike === true && !needsBase && !needsRules)
        await tx.update(row.id, {
          foldVersion: FOLD_VERSION,
          state: 'pending',
          leaseUntil: null
        })
      else
        await this.park(
          tx,
          await tx.outbox(),
          row,
          needsBase ? UNVERIFIED_SCORING_HELD : OLDER_SAVE_HELD
        )
    })
    return true
  }

  /**
   * The newest session log `row`'s chain holds on its side of a queued swap
   * of the game's sides, which covers every save before it back to the swap
   * before, with the server's ids for the players the phone made that landed,
   * as a body is sent, that row's `seq` and the game it was scored on
   * (`scoredOnOf`); none when no such row kept one.
   */
  private async newestLog(
    store: DocumentStore,
    row: OutboxRow
  ): Promise<
    { log: SessionLog; seq: number; scoredOn?: ScoringMutation } | undefined
  > {
    return await store.atomically(async tx => {
      const chain = aheadOfSwap(
        (await tx.outbox()).filter(other => other.chain === row.chain),
        row
      )
      const kept = chain.filter(other => other.log != null)
      const newest = kept.at(-1)
      const log = newest == null ? undefined : logOfRow(newest)
      return newest == null || log == null
        ? undefined
        : {
            log: withServerIds(log, await this.landedIds(tx)) as SessionLog,
            seq: newest.seq,
            scoredOn: scoredOnOf(chain, row, newest.seq)
          }
    })
  }

  /**
   * The saves of `chain` left beside one rebuilt from the log of the row
   * `upTo`: those it covers can only lose to it, and it answers for their
   * moves. Those `apart` from it answer for their own.
   */
  private async movesRebuilt(
    tx: CacheTransaction,
    chain: OutboxRow[],
    rebuilt: OutboxRow[],
    apart: ReadonlySet<string>,
    upTo = 0
  ): Promise<void> {
    for (const other of chain)
      if (
        other.seq <= upTo &&
        !apart.has(other.id) &&
        other.lineupRecovery != null &&
        !rebuilt.some(({ id }) => id === other.id)
      )
        await tx.update(other.id, { lineupRecovery: withoutMoves(other) })
  }

  /**
   * The swap of the game's sides queued next behind `row`, if any, and what a
   * rebuild of the saves ahead of it, begun now, is made from (`coverOf`).
   */
  private async sideOf(
    store: DocumentStore,
    row: OutboxRow
  ): Promise<{ swap: OutboxRow | undefined; cover: string }> {
    return await store.atomically(async tx => {
      const chain = (await tx.outbox()).filter(
        other => other.chain === row.chain
      )
      return { swap: swapBehind(chain, row), cover: coverOf(chain, row) }
    })
  }

  /**
   * A queued save the server refused because the game locked other rules
   * than it was folded with (`rulesChanged`, `rules` the locked ones):
   * rebuilt from the newest session log the game's chain kept, under the
   * locked rules, and sent again, where the rebuild scores the game as the
   * scorer saw it. The chain is played again twice on the server's plays,
   * under the rules the save posted and under the locked ones; where the two
   * differ in a play, a removal or the at-bat in progress, or either cannot
   * be played, the rules would score the game otherwise, and the chain waits,
   * held, for the scorer to see. Otherwise the chain's saves give way to the
   * last of them, which carries the rebuilt game, the locked rules and a new
   * key, in its place in the queue, and the game is read again so the next
   * session opens on its rules. A play scored during the rebuild is not in
   * it: nothing is stored then, and the save goes again. A save that posted no
   * rules was folded as Baseball, and is rebuilt as one that posted it. A
   * refusal for rules that fold as the save's do is not this, and is held.
   * The saves behind a queued swap are of the other sides, under rules of
   * their own: only those ahead of it are rebuilt, on the sides it was made
   * from. Answers whether the chain goes on; a read that fails for want of
   * the signal, a sign-in or an update throws, as a send would.
   */
  private async recoverRules(
    store: DocumentStore,
    row: OutboxRow,
    call: QueuedCall,
    sent: unknown,
    rules: GameRulesForGame | undefined
  ): Promise<boolean> {
    const rebuild = this.options.rebuildEvents
    if (call.kind !== 'events' || rules == null || rebuild == null) return false
    const given = (sent as Json | null)?.rules
    const posted =
      given === undefined ? BASEBALL_GAME_RULES : asGameRulesForGame(given)
    if (posted == null || foldsAlike(posted, rules)) return false
    // Read before the log is, so a play queued since changes `cover`.
    const { swap, cover } = await this.sideOf(store, row)
    const homeTeamId = homeBefore(swap)
    const newest = await this.newestLog(store, row)
    if (newest == null) return false
    const { log, seq: upTo, scoredOn: mutation } = newest
    const lineups = asMaybe(asString)((sent as Json | null)?.lineupsBase)
    const scoredOn = mutation == null ? undefined : { mutation, lineups }
    // Reads of the chain's, which `giveUp`'s deadline aborts like its sends.
    const out = this.chainRead(row)
    let before: SaveChange | null
    let after: SaveChange | null
    try {
      ;[before, after] = await Promise.all(
        [posted, rules].map(
          async under =>
            await rebuild(
              call.gameId,
              log,
              out.signal,
              under,
              homeTeamId,
              scoredOn
            )
        )
      )
    } catch (error) {
      if (!out.signal.aborted) throw error
      return await this.backToPending(store, row)
    } finally {
      out.end()
    }
    if (
      before == null ||
      after == null ||
      scoredOf(before) !== scoredOf(after) ||
      (await this.options.store()) !== store ||
      this.options.owns?.() === false
    )
      return false
    const locked = after
    const { plays, remove, currentPlay, fenceDistanceFt } = locked
    const stored = await store.atomically(async tx => {
      const queue = (await tx.outbox()).filter(
        other => other.chain === row.chain
      )
      // A play scored since is not in it: rebuilt again, from the newest log,
      // once the save is refused again.
      if (coverOf(queue, row) !== cover) {
        await tx.update(row.id, { state: 'pending', leaseUntil: null })
        return false
      }
      const chain = aheadOfSwap(queue, row)
      // One the log lacks the plays of is left to lose, and answer, on its own.
      const apart = apartFromLog(chain, upTo)
      const refused = chain.filter(
        other =>
          callOfRow(other).kind === 'events' &&
          (other.id === row.id || !apart.has(other.id))
      )
      const last = refused.at(-1) ?? row
      const identity = rebuiltIdentity(
        locked,
        refused,
        await tx.read(eventsKey(call.gameId))
      )
      for (const other of refused)
        if (other.id !== last.id) await tx.remove(other.id)
      const { rules: _rules, ...kept } = parsed(last.body)
      await tx.update(last.id, {
        // The server refused the body this key went with: the rebuilt one
        // is another request, with a key of its own.
        idempotencyKey: this.makeId(),
        body: JSON.stringify({
          ...kept,
          plays,
          remove,
          ...(currentPlay === undefined ? {} : { currentPlay }),
          ...(fenceDistanceFt === undefined ? {} : { fenceDistanceFt }),
          rules: locked.rules ?? rules,
          ...(locked.scoringBase === undefined
            ? {}
            : {
                scoringBase: locked.scoringBase,
                ...identity,
                scoringHistory: locked.scoringHistory
              })
        }),
        names: JSON.stringify(locked.names ?? {}),
        lineupRecovery: rebuiltRecovery(locked, last),
        foldVersion: FOLD_VERSION,
        state: 'pending',
        leaseUntil: null
      })
      await this.movesRebuilt(tx, chain, [...refused, last], apart, upTo)
      // A save left in the chain that rebases on lineups that moved does so
      // under the locked rules.
      for (const other of await tx.outbox()) {
        if (other.id === last.id || !chain.some(({ id }) => id === other.id))
          continue
        if (other.lineupRecovery == null) continue
        const recovery = JSON.parse(other.lineupRecovery) as LineupRecovery
        if (recovery.context == null) continue
        await tx.update(other.id, {
          lineupRecovery: recoveryText({
            ...recovery,
            context: { ...recovery.context, rules }
          })
        })
      }
      return true
    })
    // The read below is of the rebuild that is stored.
    if (!stored) return true
    // The game as the server holds it now, its locked rules included, for
    // the next session that opens on it. The rebuilt save goes either way.
    // A read of the chain's, which `giveUp`'s deadline aborts like its
    // sends: the drain's send is still open, and a give-up waits for it.
    const again = this.chainRead(row)
    try {
      await this.options
        .read?.(`/games/${encodeURIComponent(call.gameId)}`, again.signal)
        .catch(() => undefined)
    } finally {
      again.end()
    }
    return true
  }

  /**
   * A refused rename, dropped on its own: the game's later writes still go,
   * and the documents it wrote that nothing queued holds are read again, so
   * the player's name is the server's once more.
   */
  private async dropAlone(
    store: DocumentStore,
    row: OutboxRow
  ): Promise<boolean> {
    const landing = await store.atomically(async tx => {
      const reads = await this.drop(tx, new Set([row.id]))
      const notices: OutboxNotice[] = []
      if (row.gameId != null) {
        const rejectedScoring =
          row.rejectedScoring == null
            ? undefined
            : (JSON.parse(row.rejectedScoring) as ScoringMutation)
        await this.carryRejection(
          tx,
          row.gameId,
          rejectedScoring,
          (await tx.outbox()).filter(other => other.chain === row.chain)
        )
        if (reads.includes(`/games/${encodeURIComponent(row.gameId)}/events`))
          notices.push({
            gameId: row.gameId,
            message: '',
            reconcileScoring: true,
            ...(rejectedScoring == null ? {} : { rejectedScoring })
          })
      }
      return { reads, notices }
    })
    // Answered and stored: a give-up waits no more for this send.
    this.endDrainSend()
    await this.told(landing)
    return true
  }

  /**
   * The saves queued behind `row`, which lost as `sent`, up to a swap (what
   * follows one is scored on the new sides): those that stand on it, each on
   * it or on one that does; and those scored on another game.
   */
  private async savesBehind(
    tx: CacheTransaction,
    row: OutboxRow,
    sent: unknown,
    lostAs: readonly ScoringMutation[] = []
  ): Promise<{ standing: QueuedSave[]; apart: QueuedSave[] }> {
    const standing: QueuedSave[] = []
    const apart: QueuedSave[] = []
    const line = [...lostAs, (sent as SaveChange).scoringMutation]
    for (const other of await tx.outbox()) {
      if (other.chain !== row.chain || other.seq <= row.seq) continue
      const call = callOfRow(other)
      if (call.kind === 'swapSides') break
      if (call.kind !== 'events') continue
      const { scoringBase, scoringMutation } = call.body as SaveChange
      // An older build's save names no base, and is judged on its own.
      if (
        scoringBase === undefined ||
        line.some(own => own != null && sameScoringMutation(own, scoringBase))
      ) {
        standing.push({ row: other, call })
        line.push(scoringMutation)
      } else apart.push({ row: other, call })
    }
    return { standing, apart }
  }

  /**
   * What becomes of the moves between pitches the queue holds from `row` on,
   * now that `row` lost to another scorer's play: asked once, over every save
   * of the game still queued on it, so a double steal queued as two saves is
   * one answer and a steal the scorer took back says nothing. With no
   * `winner`, answers what the queue alone can (`asksWinner` when it cannot);
   * one is read under `winnerContext`.
   *
   * Every recovery of a move asks here, which keeps one rule: recording a
   * beaten steal never makes a later save of the game lose. A steal goes back
   * under a new scoring identity, and a save scored on the winner's game
   * without it would lose to that. So where a queued save was scored on
   * another game than `row`'s, or a screen was given the winner's game with
   * the steal not on it and may yet score on that, the steal is told and not
   * recorded. Those saves, and their own recovery records, are left alone.
   */
  private async queuedMoves(
    tx: CacheTransaction,
    row: OutboxRow,
    call: Extract<QueuedCall, { kind: 'events' }>,
    recovery: LineupRecovery,
    sent: unknown,
    winner?: StoredGame,
    winnerContext?: SessionContext
  ): Promise<MovesAsked> {
    const { newest, apart } = await this.newestQueued(
      tx,
      row,
      call,
      recovery,
      sent
    )
    // A save that lost ahead of these counts when they were built on it. One
    // the phone answered itself was taken off the game they were built on.
    const lostBefore =
      row.rejectedScoring != null &&
      sameScoringMutation(
        recovery.baseline.scoringMutation,
        JSON.parse(row.rejectedScoring) as ScoringMutation
      )
    const shown = winner == null ? undefined : tx.shown(eventsKey(call.gameId))
    const shownWithout =
      shown != null &&
      sameScoringMutation(
        parsed(shown).scoringMutation as ScoringMutation | null | undefined,
        winner?.scoringMutation
      )
    return await replayed(
      async () =>
        await ScoringSession.queuedMoves(
          call.gameId,
          recovery.baseline,
          newest,
          winner,
          recovery.context,
          lostBefore || apart.length > 0 || shownWithout,
          winnerContext
        )
    )
  }

  /**
   * The game the queue leaves, from the one `row`, which lost, was built on
   * through every save standing on it; those of them it holds, which one made
   * on steals before they were put back is not; and the saves scored apart.
   */
  private async newestQueued(
    tx: CacheTransaction,
    row: OutboxRow,
    call: Extract<QueuedCall, { kind: 'events' }>,
    recovery: LineupRecovery,
    sent: unknown
  ): Promise<{
    newest: StoredGame
    weighed: QueuedSave[]
    apart: QueuedSave[]
  }> {
    const ids = await this.landedIds(tx)
    const { standing, apart } = await this.savesBehind(
      tx,
      row,
      sent,
      recovery.lostAs
    )
    const weighed: QueuedSave[] = []
    const newest = await replayed(() =>
      standing.reduce(
        (game, save) => {
          const body = withServerIds(save.call.body, ids)
          if (!skipsScoringOverlay(game, body)) weighed.push(save)
          return this.savedOver(call.gameId, game, body, save.call.names)
        },
        this.savedOver(call.gameId, recovery.baseline, sent, call.names)
      )
    )
    return { newest, weighed, apart }
  }

  /**
   * Whether a lineup change of `row`, lost for good, is one the scorer still
   * wants: the newest queued game holds one the game `row` was built on does
   * not. Asked once over every save queued on it, as a move is: those weighed
   * that can only lose with it keep no record of their lineup. One that holds
   * no scoring recovers on its own, and keeps its. Where the server's game
   * was read, `own` is `row`'s game on the one it was built on: only its own
   * change is asked about, as the later saves may yet go back on the
   * `winner`, and they keep their records. Nothing is lost that the
   * server's game holds, which is `winner` or else its last answer, or that a
   * save scored on another game does: a screen given the server's game
   * meanwhile saves its lineup change again on that.
   */
  private async lineupLost(
    tx: CacheTransaction,
    row: OutboxRow,
    call: Extract<QueuedCall, { kind: 'events' }>,
    recovery: LineupRecovery,
    sent: unknown,
    read?: { winner: StoredGame; own: StoredGame; context: SessionContext }
  ): Promise<boolean> {
    const { newest, weighed, apart } = await this.newestQueued(
      tx,
      row,
      call,
      recovery,
      sent
    )
    const ids = await this.landedIds(tx)
    const server =
      read?.winner ?? readableGame(await tx.read(eventsKey(call.gameId)))
    const copy = read == null ? await tx.read(gameKey(call.gameId)) : undefined
    const served = parsed(serverBodyOf(copy) ?? '{}').rules
    const lost = await replayed(async () => {
      const { context } = recovery
      const elsewhere =
        server == null
          ? []
          : [
              {
                game: server,
                context: read?.context ?? {
                  ...context,
                  rules: winnerRules(sent, served) ?? context.rules
                }
              }
            ]
      for (const { row: other, call: later } of apart) {
        const own = recoveryOfRow(other)
        if (own == null || own.holds === 'movement') continue
        const held = withServerIds(own, ids) as LineupRecovery
        elsewhere.push({
          game: this.savedOver(
            call.gameId,
            held.baseline,
            withServerIds(later.body, ids),
            later.names
          ),
          context: held.context
        })
      }
      return await ScoringSession.queuedLineups(
        call.gameId,
        recovery.baseline,
        newest,
        elsewhere,
        recovery.context,
        read?.own
      )
    })
    if (read != null) return lost
    for (const { row: other, call: later } of weighed)
      if (
        other.lineupRecovery != null &&
        (later.body as SaveChange).scoringMutation != null
      )
        await tx.update(other.id, { lineupRecovery: withoutLineup(other) })
    return lost
  }

  /** `game` with a queued save written over it, as a session reads it. */
  private savedOver(
    gameId: string,
    game: StoredGame,
    sent: unknown,
    names: DeviceNames | undefined
  ): StoredGame {
    const saved = appliedEvents(
      { ...game, plays: game.plays.map(gumbo => ({ gumbo })) },
      sent,
      {
        gameId,
        plays: 'local-replay',
        lineups: game.lineupsDigest ?? null,
        newPlayId: () => this.makeId(),
        names
      }
    )
    return {
      ...game,
      plays: (saved.plays as Array<{ gumbo: GumboPlay }>).map(
        play => play.gumbo
      ),
      currentPlay: saved.currentPlay as CurrentPlay | null,
      scoringMutation: saved.scoringMutation as ScoringMutation | undefined
    }
  }

  /**
   * The moves the saves queued on `row` hold are answered for: each keeps
   * only its lineup change's record, so none is asked about again. Those
   * behind a swap, or scored on another game, were not weighed
   * (`savesBehind`), and keep theirs.
   */
  private async movesAnswered(
    tx: CacheTransaction,
    row: OutboxRow,
    sent: unknown,
    lostAs?: readonly ScoringMutation[]
  ): Promise<void> {
    const { standing } = await this.savesBehind(tx, row, sent, lostAs)
    for (const { row: other } of standing) {
      const holds = holdsOf(other)
      if (holds === 'movement' || holds === 'both')
        await tx.update(other.id, { lineupRecovery: withoutMoves(other) })
    }
  }

  /**
   * Rebuild a definitively refused write from its durable observed base: its
   * lineup change, and the steals queued from it on that still fit the game
   * another scorer's play won. Moves that cannot follow it, and a lineup
   * change lost with them, are told in `landing`, whether or not the write is
   * rebuilt. A save put back before that no play has beaten since waits for
   * the scorer once it can go back no more. A failure of the phone's store
   * goes up, and the row is tried again.
   */
  private async recoverLineup(
    store: DocumentStore,
    row: OutboxRow,
    call: QueuedCall,
    sent: unknown,
    landing: Landing,
    superseded: boolean
  ): Promise<boolean> {
    if (call.kind !== 'events' || row.lineupRecovery == null) return false
    const held = recoveryOfRow(row)!
    // Scoring refused, and not put back before, is held for the scorer.
    const beaten = superseded || held.lostAs != null
    if (!beaten && (sent as SaveChange).scoringMutation != null) return false
    const tell = (message: string | undefined): void => {
      if (message != null)
        landing.notices.push({ gameId: call.gameId, message })
    }
    const ended = async (): Promise<false> => {
      if (superseded) tell(await this.recoveryEnded(store, row, call, sent))
      return false
    }
    const { readCanonical } = this.options
    if ((held.attempts ?? 0) >= 4 || readCanonical == null) return await ended()
    try {
      if (superseded && held.holds === 'movement') {
        // Most of what a queue holds answers for itself: only steals with no
        // other scoring beside them need the server's game.
        const answered = await store.atomically(async tx => {
          const recovery = withServerIds(
            held,
            await this.landedIds(tx)
          ) as LineupRecovery
          const asked = await this.queuedMoves(tx, row, call, recovery, sent)
          if (asked.asksWinner === true) return undefined
          await this.movesAnswered(tx, row, sent, held.lostAs)
          return asked
        })
        if (answered != null) {
          tell(answered.message)
          return false
        }
      }
      // A read of the chain's, which `giveUp`'s deadline aborts like its
      // sends: the drain is through with the row soon after, not a read later.
      const out = this.chainRead(row)
      let read: { game: unknown; events: unknown }
      try {
        read = await readCanonical(call.gameId, out.signal)
      } catch (error) {
        if (out.signal.aborted) return await this.backToPending(store, row)
        // One that may yet succeed is made again.
        if (mayYetSucceed(outcomeOf(error, call))) throw error
        throw new UnusableGame('The game was refused', { cause: error })
      } finally {
        out.end()
      }
      // Another person's session, or file, by now: the row waits for its own.
      if (
        (await this.options.store()) !== store ||
        this.options.owns?.() === false
      )
        return await this.backToPending(store, row)
      const again = await this.rebuildOn(
        store,
        row,
        call,
        sent,
        held,
        read,
        superseded
      )
      if (again == null) return false
      if (held.lostAs != null) landing.beaten = true
      tell(again.message)
      return again.rebuilt
    } catch (error) {
      if (!(error instanceof UnusableGame)) throw error
      return await ended()
    }
  }

  /**
   * `recoverLineup`, for `settle`: whether the drain goes on, when the row is
   * again on its way, or undefined when its recovery is over and it is still
   * to be settled.
   */
  private async recovered(
    store: DocumentStore,
    row: OutboxRow,
    call: QueuedCall,
    sent: unknown,
    landing: Landing,
    superseded = false
  ): Promise<boolean | undefined> {
    try {
      if (
        !(await this.recoverLineup(store, row, call, sent, landing, superseded))
      )
        return undefined
    } catch (error) {
      const failed = outcomeOf(error, call)
      if (!mayYetSucceed(failed)) throw error
      return await this.settle(store, row, call, sent, failed)
    }
    await this.told(landing)
    return true
  }

  /**
   * A beaten save that can never be rebuilt: its moves and its lineup change
   * are answered for, and what the scorer still wants of them is said. All of
   * it is, when this build cannot play back what the phone itself kept.
   */
  private async recoveryEnded(
    store: DocumentStore,
    row: OutboxRow,
    call: Extract<QueuedCall, { kind: 'events' }>,
    sent: unknown
  ): Promise<string | undefined> {
    const held = recoveryOfRow(row)!
    const { holds = 'lineup' } = held
    try {
      return await store.atomically(async tx => {
        const recovery = withServerIds(
          held,
          await this.landedIds(tx)
        ) as LineupRecovery
        let message: string | undefined
        if (holds !== 'lineup') {
          const answer = await this.queuedMoves(tx, row, call, recovery, sent)
          await this.movesAnswered(tx, row, sent, held.lostAs)
          message = answer.message
        }
        return notRecorded(
          message,
          holds !== 'movement' &&
            (await this.lineupLost(tx, row, call, recovery, sent))
        )
      })
    } catch (error) {
      if (!(error instanceof UnusableGame)) throw error
      return notRecorded(
        holds === 'lineup' ? undefined : STEAL_NOT_RECORDED,
        holds !== 'movement'
      )
    }
  }

  /**
   * Steals put back that the server refused, and that another play has beaten
   * since: the row lands as one beaten again, on the last game the server
   * answered, and the game is read again.
   */
  private async landGivenUp(
    store: DocumentStore,
    row: OutboxRow,
    call: Extract<QueuedCall, { kind: 'events' }>,
    sent: unknown,
    landing: Landing
  ): Promise<void> {
    await store.atomically(async tx => {
      const last = serverBodyOf(await tx.read(eventsKey(call.gameId)))
      await this.landed(
        tx,
        call,
        row,
        row.idempotencyKey,
        sent,
        { ...parsed(last ?? '{}'), superseded: true },
        landing
      )
    })
    // Answered and stored: a give-up waits no more for this send.
    this.endDrainSend()
    landing.reads.push(...gameDocuments(call.gameId).map(({ path }) => path))
    await this.told(landing)
  }

  /**
   * A beaten or refused save written again over `read`, the server's game,
   * and the phone's copy with it: whether there was anything to write, and
   * what to tell of what was not; or undefined when it waits for the scorer.
   * Throws `UnusableGame` when the game read has no place for it.
   */
  private async rebuildOn(
    store: DocumentStore,
    row: OutboxRow,
    call: Extract<QueuedCall, { kind: 'events' }>,
    sent: unknown,
    held: LineupRecovery,
    read: { game: unknown; events: unknown },
    superseded: boolean
  ): Promise<{ rebuilt: boolean; message?: string } | undefined> {
    const { holds } = held
    const beaten = superseded || held.lostAs != null
    const moves = beaten && (holds === 'movement' || holds === 'both')
    const lost = (sent as SaveChange).scoringMutation ?? undefined
    const winner = await replayed(() => parseStoredGame(read.events))
    const game = isJson(read.game) ? read.game : {}
    const { fenceDistanceFt } = game
    // Cleared or swapped since the save lost, the game has no place for it.
    if (
      held.baseline.generation !== winner.generation ||
      held.context.teams.home.id !== game.homeTeamId ||
      held.context.teams.away.id !== game.awayTeamId ||
      typeof fenceDistanceFt !== 'number'
    )
      throw new UnusableGame('The game was cleared or swapped')
    return await store.atomically(async tx => {
      const ids = await this.landedIds(tx)
      const recovery = withServerIds(held, ids) as LineupRecovery
      // The winner's plays are folded under the game's rules, which the read
      // brought, so the rebuilt save is folded and named under them too: the
      // phone may have scored under another answer at game start, or none. A
      // context a row kept from before games carried rules is Baseball by
      // default, never rules the server served.
      const rules = winnerRules(sent, game.rules)
      const named = rules != null || (sent as Json | null)?.rules !== undefined
      const context: SessionContext = {
        ...recovery.context,
        fenceDistanceFt,
        rules: rules ?? recovery.context.rules
      }
      const child = await replayed(() =>
        this.savedOver(call.gameId, recovery.baseline, sent, call.names)
      )
      // Put back, and refused with the scoring it was put on still standing:
      // only the lineups moved. Its steals go back as the scoring they were,
      // so a save scored on them since is not beaten by them. When they fit no
      // more, or the scorer has taken a play of it back since, it is theirs to
      // answer for, as any scoring made on old lineups is.
      const stands =
        moves &&
        !superseded &&
        sameScoringMutation(
          winner.scoringMutation,
          recovery.baseline.scoringMutation
        )
      let answer: MovesAsked = { steals: [] }
      if (stands) {
        answer = await replayed(
          async () =>
            await ScoringSession.queuedMoves(
              call.gameId,
              recovery.baseline,
              child,
              winner,
              recovery.context,
              false,
              context
            )
        )
        const queue = await this.newestQueued(tx, row, call, recovery, sent)
        if (
          answer.steals.length === 0 ||
          !ScoringSession.holdsPlays(queue.newest, child)
        )
          return undefined
      } else if (moves) {
        answer = await this.queuedMoves(
          tx,
          row,
          call,
          recovery,
          sent,
          winner,
          context
        )
        await this.movesAnswered(tx, row, sent, held.lostAs)
      }
      const { steals } = answer
      if (holds === 'movement' && steals.length === 0)
        return { rebuilt: false, message: answer.message }
      const reconciled = await replayed(
        async () =>
          await ScoringSession.rebaseQueuedLineups(
            call.gameId,
            recovery.baseline,
            child,
            winner,
            context,
            lost,
            steals
          )
      )
      // Nothing left to write, or a game this build plays back only in part.
      if (reconciled == null && stands) return undefined
      if (reconciled == null)
        return {
          rebuilt: false,
          message: notRecorded(
            steals.length > 0 ? STEAL_NOT_RECORDED : answer.message,
            beaten &&
              holds !== 'movement' &&
              (await this.lineupLost(tx, row, call, recovery, sent, {
                winner,
                own: child,
                context
              }))
          )
        }
      const scoringMutation =
        stands && lost != null
          ? { ...lost, frontier: reconciled.scoringMutation!.frontier }
          : reconciled.scoringMutation
      // The server definitively rejected this body. The rebuilt request is
      // a different operation, with its own key; ambiguous retries never
      // pass through this path.
      const { rules: _rules, ...rebuilt } = reconciled
      await tx.update(row.id, {
        body: JSON.stringify(
          liveEventsBody({
            ...(named ? { ...rebuilt, rules: context.rules } : rebuilt),
            ...(scoringMutation == null ? {} : { scoringMutation }),
            generation: winner.generation
          })
        ),
        idempotencyKey: this.makeId(),
        state: 'pending',
        leaseUntil: null,
        lineupRecovery: recoveryText({
          ...(steals.length > 0
            ? {
                holds,
                lostAs: [
                  ...(recovery.lostAs ?? []),
                  ...(stands || lost == null ? [] : [lost])
                ]
              }
            : {}),
          baseline: winner,
          context,
          rejectedScoring: stands
            ? recovery.rejectedScoring
            : (lost ?? recovery.rejectedScoring),
          attempts: (recovery.attempts ?? 0) + 1
        })
      })
      let document = read.events as Json
      // Every write queued on the plays, a reset, a tag or a rename too: a
      // screen reading this copy must not find the plays a reset cleared.
      const key = eventsKey(call.gameId)
      for (const other of await tx.outbox()) {
        if (other.chain !== row.chain) continue
        const later = callOfRow(other)
        if (later.kind === 'events') {
          const before = document
          document = await replayed(() =>
            appliedEvents(before, later.body, {
              gameId: call.gameId,
              plays: `local-${other.id}`,
              lineups: winner.lineupsDigest ?? null,
              newPlayId: () => this.makeId(),
              names: later.names
            })
          )
        } else if (documentsOf(later).some(doc => doc.key === key))
          document = await this.reapplied(tx, later, key, document, later.body)
      }
      await tx.write(key, {
        body: JSON.stringify(document),
        revision: '0',
        serverDigest: winner.lineupsDigest ?? null,
        pending: true,
        // The server's winner, kept beside the phone's: what a swap queued
        // behind it confirms, not the server's copy before the winner.
        serverBody: JSON.stringify(read.events)
      })
      return { rebuilt: true, message: answer.message }
    })
  }

  /**
   * `recoverRules`, a read of it that may yet succeed waiting as a send would:
   * whether the drain goes on, or undefined where the chain is to be held.
   */
  private async recoveredRules(
    store: DocumentStore,
    row: OutboxRow,
    call: QueuedCall,
    sent: unknown,
    rules: GameRulesForGame | undefined
  ): Promise<boolean | undefined> {
    try {
      return (await this.recoverRules(store, row, call, sent, rules))
        ? true
        : undefined
    } catch (error) {
      const failed = outcomeOf(error, call)
      return mayYetSucceed(failed)
        ? await this.settle(store, row, call, sent, failed)
        : undefined
    }
  }

  /** Records what a send came to. Whether the drain goes on. */
  private async settle(
    store: DocumentStore,
    row: OutboxRow,
    call: QueuedCall,
    sent: unknown,
    outcome: Outcome
  ): Promise<boolean> {
    const landing: Landing = { notices: [], reads: [] }
    switch (outcome.kind) {
      case 'ok':
        if ((outcome.answer as Json | null)?.superseded === true) {
          const again = await this.recovered(
            store,
            row,
            call,
            sent,
            landing,
            true
          )
          if (again != null) return again
        }
        this.succeeded(row.chain)
        await store.atomically(async tx => {
          await this.landed(
            tx,
            call,
            row,
            row.idempotencyKey,
            sent,
            outcome.answer,
            landing
          )
        })
        // Answered and stored: a give-up waits no more for this send.
        this.endDrainSend()
        await this.told(landing)
        return true
      case 'retry':
        await store.atomically(async tx => {
          await tx.update(row.id, {
            state: 'pending',
            attempts: row.attempts + 1,
            leaseUntil: null
          })
        })
        this.failed(outcome, row.chain)
        return false
      case 'auth':
        await store.atomically(async tx => {
          await tx.update(row.id, { state: 'pending', leaseUntil: null })
        })
        this.paused = { token: this.options.token() }
        return false
      case 'update':
        await store.atomically(async tx => {
          await tx.update(row.id, { state: 'pending', leaseUntil: null })
        })
        this.outdated.add(row.chain)
        return true
      case 'park': {
        // Neither ever holds the plays behind it: each save names the rules
        // it was scored under.
        if (call.kind === 'guestRename' || call.kind === 'rulesChoice')
          return await this.dropAlone(store, row)
        // Refused for rules the game no longer folds with: rebuilt under the
        // ones it locked. Any other stale refusal: rebased on the lineups
        // that moved.
        const again =
          outcome.reason === 'rulesChanged'
            ? await this.recoveredRules(store, row, call, sent, outcome.rules)
            : await this.recovered(store, row, call, sent, landing)
        if (again != null) return again
        if (call.kind === 'events' && landing.beaten === true) {
          await this.landGivenUp(store, row, call, sent, landing)
          return true
        }
        await store.atomically(async tx => {
          await this.park(tx, await tx.outbox(), row, outcome.message)
        })
        return true
      }
      case 'dead':
        // Neither ever holds the plays behind it: each save names the rules
        // it was scored under.
        if (call.kind === 'guestRename' || call.kind === 'rulesChoice')
          return await this.dropAlone(store, row)
        if (call.kind === 'existingPlayer') {
          // Somebody who exists the server would not add: he goes from the
          // phone, and what was scored with him plays a placeholder, as an
          // add held for approval does, so the game is not held behind him.
          await store.atomically(async tx => {
            await tx.remove(row.id)
            const later = (await tx.outbox()).filter(
              other => other.chain === row.chain
            )
            await this.awaitsApproval(
              tx,
              call,
              row,
              later,
              landing,
              outcome.message
            )
          })
          // Answered and stored: a give-up waits no more for this send.
          this.endDrainSend()
          await this.told(landing)
          return true
        }
        await store.atomically(async tx => {
          await tx.update(row.id, {
            state: 'dead',
            leaseUntil: null,
            message: outcome.message
          })
        })
        return true
      case 'newer': {
        // Another device's later lineup stands: this write goes, and what it
        // wrote is read from the server again.
        const reads = await store.atomically(
          async tx => await this.drop(tx, new Set([row.id]))
        )
        // Answered and stored: a give-up waits no more for this send.
        this.endDrainSend()
        await this.reread(reads)
        if (call.kind === 'lineups')
          await this.told({
            notices: [{ gameId: call.gameId, message: NEWER_LINEUP_MESSAGE }],
            reads: []
          })
        return true
      }
      case 'reused': {
        // What it wrote is read from the server again, as a discard does.
        const reads = await store.atomically(
          async tx => await this.drop(tx, new Set([row.id]))
        )
        // Answered and stored: a give-up waits no more for this send.
        this.endDrainSend()
        await this.reread(reads)
        return true
      }
    }
  }

  /**
   * Records what a run of saves sent together (`pick`) came to. Taken, the
   * run's rows go and the last lands with the answer. Found taken up to one
   * of its rows already, the rows before it go, it lands with the answer,
   * and the rest go again together. Refused, or found built on another
   * scorer's write, every row goes back as it was, and each is sent alone.
   * Not answered, every row waits as one row would. Whether the drain goes
   * on.
   */
  private async settleRun(
    store: DocumentStore,
    run: OutboxRow[],
    key: string,
    call: QueuedCall,
    sent: unknown,
    outcome: Outcome
  ): Promise<boolean> {
    const chain = run[0].chain
    const marks = marksOf(parsed(run[0].body))
    // Back to pending, the head keeping `head`: with no answer, every run it
    // was sent with (`pick`), any of which may have landed.
    const back = async (head: string, attempted = false): Promise<void> => {
      await store.atomically(async tx => {
        for (const row of run)
          await tx.update(row.id, {
            state: 'pending',
            leaseUntil: null,
            ...(attempted ? { attempts: row.attempts + 1 } : {}),
            ...(row === run[0] && head !== row.body ? { body: head } : {})
          })
      })
    }
    switch (outcome.kind) {
      case 'ok': {
        const response = (outcome.answer ?? {}) as Json
        let landing = run.length - 1
        let own = { call, sent, answer: outcome.answer }
        if (response.superseded === true) {
          // The server already holds one of the run's own saves: the rows up
          // to it had landed, and it lands as it was sent alone.
          landing = run.findIndex(row =>
            sameScoringMutation(
              parsed(row.body).scoringMutation as ScoringMutation | undefined,
              response.scoringMutation as ScoringMutation | undefined
            )
          )
          if (landing < 0) {
            // This send's answer is known. A run sent before it with none may
            // have landed before that write: each goes again first, newest
            // first. With none left, each row goes alone.
            const left = marks.filter(mark => mark.key !== key)
            await back(withMarks(parsed(run[0].body), left))
            if (left.length > 0) this.recovering.add(chain)
            else {
              this.recovering.delete(chain)
              this.unmerged.add(chain)
            }
            return true
          }
          const { superseded: _superseded, ...answer } = response
          own = {
            call: callOfRow(run[landing]),
            sent: parsed(run[landing].body),
            answer
          }
        }
        this.succeeded(chain)
        // The head lands or goes, and the runs it was sent with with it.
        this.recovering.delete(chain)
        const row = run[landing]
        // The last refusal of scoring a landed row carried is the one told.
        const rejectedScoring =
          run
            .slice(0, landing + 1)
            .map(taken => taken.rejectedScoring)
            .filter(rejected => rejected != null)
            .at(-1) ?? null
        const told: Landing = { notices: [], reads: [] }
        await store.atomically(async tx => {
          for (const taken of run.slice(0, landing)) await tx.remove(taken.id)
          for (const later of run.slice(landing + 1))
            await tx.update(later.id, { state: 'pending', leaseUntil: null })
          await this.landed(
            tx,
            own.call,
            { ...row, rejectedScoring },
            row.idempotencyKey,
            own.sent,
            own.answer,
            told
          )
        })
        // Answered and stored: a give-up waits no more for this send.
        this.endDrainSend()
        await this.told(told)
        return true
      }
      case 'retry':
        await back(run[0].body, true)
        this.failed(outcome, chain)
        return false
      case 'auth':
        await back(run[0].body)
        this.paused = { token: this.options.token() }
        return false
      case 'update':
        await back(run[0].body)
        this.outdated.add(chain)
        return true
      default:
        await back(withMarks(parsed(run[0].body), []))
        this.recovering.delete(chain)
        this.unmerged.add(chain)
        return true
    }
  }
}

/**
 * Random bytes: the platform's, or on Hermes without a crypto polyfill,
 * `Math.random`'s. A key only has to differ from this phone's others.
 */
function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  const crypto = (
    globalThis as {
      crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array }
    }
  ).crypto
  if (crypto?.getRandomValues != null) return crypto.getRandomValues(bytes)
  for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return bytes
}

/** A positive safe integer, as a gumbo id is. */
function randomGumboId(): number {
  const bytes = randomBytes(7)
  // 53 bits: the high byte keeps five.
  let value = bytes[0] & 0x1f
  for (let i = 1; i < 7; i++) value = value * 256 + bytes[i]
  return value === 0 ? 1 : value
}

const isJson = (value: unknown): value is Json =>
  value != null && typeof value === 'object' && !Array.isArray(value)

/**
 * The plays digest and generation of the game's last answer from the server,
 * read through `read`: what a reset confirms losing. The events' generation
 * is the newer, the game's the one before any plays were read; a digest that
 * is not a string, or a document that cannot be read, names nothing.
 */
export async function confirmedPlays(
  read: (key: string) => Promise<StoredDocument | undefined>,
  gameId: string
): Promise<{ playsDigest?: string; generation?: number }> {
  const serverOf = async (key: string): Promise<Json> => {
    const held = serverBodyOf(await read(key))
    try {
      return held == null ? {} : parsed(held)
    } catch {
      return {}
    }
  }
  const events = await serverOf(eventsKey(gameId))
  const generation =
    events.generation ?? (await serverOf(gameKey(gameId))).generation
  return {
    ...(typeof events.playsDigest === 'string'
      ? { playsDigest: events.playsDigest }
      : {}),
    ...(typeof generation === 'number' ? { generation } : {})
  }
}

/**
 * A row's body as it is sent: a reset's `effect` and `prepared`, and the
 * run a save of plays was last sent with (`merged`), stay on the phone.
 */
function onTheWire(call: QueuedCall, body: unknown): unknown {
  if (!isJson(body)) return body
  if (call.kind === 'events') return asSent(body)
  if (call.kind !== 'swapSides') return body
  const { effect: _effect, prepared: _prepared, ...rest } = body
  return rest
}

/** What a queued swap confirmed: the sides alone, or a reset. */
export function swapEffectOf(
  call: Extract<QueuedCall, { kind: 'swapSides' }>
): 'swap' | 'reset' {
  const body = (call.body ?? {}) as Json
  // Sent once already, it went with what a reset confirms instead: the
  // digest and the generation, or the generation alone when the phone held
  // no digest. A swap's prepared body names only the sides.
  return body.effect === 'reset' ||
    'playsDigest' in body ||
    'generation' in body
    ? 'reset'
    : 'swap'
}

/** A game's players left off, by side, as the phone holds them. */
function unrosteredLists(raw: unknown): { away: number[]; home: number[] } {
  const lists = isJson(raw) ? raw : {}
  const ids = (value: unknown): number[] =>
    Array.isArray(value)
      ? value.filter((id): id is number => typeof id === 'number')
      : []
  return { away: ids(lists.away), home: ids(lists.home) }
}

/** A roster document's entries. */
function listOf(body: string): Json[] {
  const raw: unknown = JSON.parse(body)
  return Array.isArray(raw)
    ? raw.filter(
        (entry): entry is Json => entry != null && typeof entry === 'object'
      )
    : []
}
