import {
  asArray,
  asBoolean,
  asEither,
  asMaybe,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import type { TeamLineups } from './api'
import { asLiteral } from './asLiteral'
import { asUserId } from './userId'
import type { WalkUpSong } from './walkUpSong'

/**
 * A game's changes, as they happen, over one WebSocket at `/socket`.
 *
 * The server end is `server/socket/gameSocket.ts`. A screen subscribes to a
 * game and is sent a `change` whenever that game's plays, lineups, score or a
 * player's walk-up song change. Nothing here is the record: a message is a
 * nudge with the new data attached, and after a reconnect the screen is sent
 * `resync` and reads the game again over REST, because whatever changed while
 * the socket was down was never sent.
 *
 * The same socket carries chat. A signed-in socket hears, without
 * subscribing, a `chat` hint for each conversation its person is in whenever
 * something in it changes, a `chatUser` hint when their own devices or links
 * do, and `chatTyping` when another member types. Nothing of a message
 * travels here: the hint says only what changed, and the app fetches it. A
 * `resync` means hints may have been missed: read every conversation again.
 */

/**
 * The version of the game socket's frames this app speaks, sent with every
 * game and screen scope subscribe. A server refuses a subscribe below its
 * minimum as `forbidden` with the reason `updateRequired`, so an app too old
 * to read what it would be sent stops following instead of misreading it. 3
 * is the first whose scope frames carry no revision. 4 is the first that
 * reads an end of the half that keeps the at-bat in progress (`keepAtBat`):
 * an older app drops that at-bat on replay, and every later play moves down
 * an index. 5 reads explicit pitcher resets and selected batting slots.
 * 6 holds user topics (the bell, the phone's offline games, Tess's answer),
 * the team and group screen scopes, and a game's `roster` and
 * `defaultLineup` changes. 7 files the batter's row on a third-out
 * fielder's choice: every replay below it is refused. 8 is the first that
 * calls a league's groups of teams divisions, in paths, fields and values:
 * the API tells an app below it to update (`MINIMUM_APP_PROTOCOL`). 9 is
 * the first that folds with a game's rules; below it, a game whose rules do
 * not fold like Baseball answers `updateRequired`
 * (`MINIMUM_GAME_RULES_PROTOCOL`).
 * It is the socket's and the API's version only: how the engine
 * folds a log, which a phone's queued saves are judged by, is
 * `FOLD_VERSION`, and moves only when that does.
 */
export const GAME_SOCKET_PROTOCOL = 9

/**
 * The oldest protocol a game or scope subscribe may name on any server: an
 * app below it misreads a scope's frames. Rendered score views need no more;
 * every replay of a game's stored actions is gated at its HTTP resource
 * (`replaysCurrent`).
 */
export const MINIMUM_GAME_SOCKET_PROTOCOL = 3

/**
 * The oldest protocol a save of a game's plays may name on any server: an app
 * below it folds a third-out fielder's choice without the batter's row.
 */
export const MINIMUM_SAVE_PROTOCOL = 7

/**
 * The oldest protocol any replay of a game's stored actions may name: every
 * client that folds stored actions needs it, whatever the game holds.
 * Rendered score-only views do not fold, and stay open below it.
 */
export const MINIMUM_OVERRIDE_REPLAY_PROTOCOL = 7

/**
 * The protocol a request's header names: a whole number, else undefined. A
 * duplicated header (`7, 7`), a fraction, `Infinity` or nothing names none.
 */
export function protocolOf(header: unknown): number | undefined {
  const protocol =
    typeof header === 'number'
      ? header
      : typeof header === 'string' && /^\s*\d+\s*$/.test(header)
        ? Number(header)
        : undefined
  return protocol != null && Number.isSafeInteger(protocol) && protocol >= 0
    ? protocol
    : undefined
}

/** Whether a reader naming `protocol` may read a game's replay source. */
export function replaysCurrent(protocol: unknown): boolean {
  return (protocolOf(protocol) ?? 0) >= MINIMUM_OVERRIDE_REPLAY_PROTOCOL
}

/**
 * The oldest protocol a person's app may name to read or save the plays of a
 * game whose rules do not fold like Baseball: an app below it folds every
 * game as Baseball, so it is answered `updateRequired` for such a game. API
 * keys and machines are not held to it.
 */
export const MINIMUM_GAME_RULES_PROTOCOL = 9

/**
 * The minimum a server holds subscribes to: its config's, never below
 * `MINIMUM_GAME_SOCKET_PROTOCOL`. A config can raise it and never lower it,
 * since every server writes the minimum it started with back into its config
 * file, which pins it there.
 */
export function minimumProtocolOf(configured: number | undefined): number {
  return Math.max(MINIMUM_GAME_SOCKET_PROTOCOL, configured ?? 0)
}

/** The minimum a save of plays is held to: the subscribes', and 7 at least. */
export function saveProtocolOf(configured: number | undefined): number {
  return Math.max(MINIMUM_SAVE_PROTOCOL, minimumProtocolOf(configured))
}

/**
 * The header the app names `GAME_SOCKET_PROTOCOL` in on every API request.
 * A save of a game's plays from an app older than the server's minimum is
 * refused as the socket refuses its subscribe (`updateRequired`).
 */
export const PROTOCOL_HEADER = 'x-teamstation-protocol'

/**
 * The oldest protocol an app's API request may name: an app below it reads
 * what is now a division by its old names, so the API answers it
 * `updateRequired` (`server/routes/legacySeasons.ts`), but for the saves a
 * live scoring session makes. A request naming none, as an API key's or a
 * script's does, is not held to it.
 */
export const MINIMUM_APP_PROTOCOL = 8

/**
 * A stored play as `GET /games/:gameId/events` gives each row: its id, its
 * game and its document, named.
 */
export interface WirePlayRow {
  id: string
  gameId: string
  gumbo: unknown
}

/**
 * One change to a game's stored plays: a play written at its
 * `gumbo.about.atBatIndex`, in place of whatever was there, or the play at
 * an index taken away. A put of a play the holder already has changes
 * nothing.
 */
export type PlayEdit =
  { op: 'put'; play: WirePlayRow } | { op: 'remove'; atBatIndex: number }

/** What a `change` is about. */
export type GameChangeKind =
  | 'playEdits'
  | 'lineups'
  | 'walkUpSong'
  | 'game'
  | 'plans'
  | 'recap'
  | 'roster'
  | 'defaultLineup'

/**
 * How a game's stored plays changed, as a `playEdits` change carries it: the
 * edits that take a holder of the game at `fromDigest` to `digest`
 * (`applyPlayEdits`), or, with `edits` null, only that the plays changed, so
 * a holder reads the game again: unless it holds `digest`, which a post's
 * re-read form still names, as the post's own sender does.
 */
export interface PlayEditsData {
  /** The game's play generation the edits were made in. */
  generation: number
  /** The `playsDigest` the edits apply to; null when `edits` is. */
  fromDigest: string | null
  /**
   * The `playsDigest` once they are applied, or the write left; null when
   * none was worked out.
   */
  digest: string | null
  /**
   * The digest of the book the edits' plays are named from, as `GET
   * /games/:gameId/events` answers it for its public naming (`namesDigest`):
   * edits apply only to a read made from the same book, since a player's
   * public name can change with nothing written. Null when none was worked
   * out, as on another writer's change.
   */
  namesDigest: string | null
  /** Null: read the game again. */
  edits: PlayEdit[] | null
  /** The at-bat in progress, named, when `edits` is not null. */
  currentPlay?: unknown
}

/** The `data` of each kind of change. */
export interface GameChangeData {
  /**
   * What changed in the stored plays and the at-bat in progress, with the
   * `playsDigest` it leaves: a screen tells its own save's echo from another
   * device's plays by it.
   */
  playEdits: PlayEditsData
  /**
   * Both sides' lineups and their digest, as `GET /games/:gameId/lineups`
   * answers: a screen tells its own save's echo from another device's
   * change by the digest.
   */
  lineups: {
    home: TeamLineups
    away: TeamLineups
    digest: string
    /** The game's play generation. An older server sends none. */
    generation?: number
  }
  /** One player's song on one team, or null once it is removed. */
  walkUpSong: { teamId: string; userId: string; song: WalkUpSong | null }
  /**
   * A team's game plan was saved with a change to the inning in play. Only
   * the team and the inning are named, as every viewer of the game hears it:
   * the scoring screen reads that inning's column again, and the team's
   * coaches read `GET /games/:gameId/plans` again.
   */
  plans: { teamId: string; inning: number }
  /**
   * The game's written recap changed: read `GET /games/:gameId/recap` again.
   * It says nothing of the recap, whose readers are fewer than the game's.
   */
  recap: Record<string, never>
  /** One side's roster changed: read it again. */
  roster: { teamId: string }
  /** One side's default lineup changed: read it again. */
  defaultLineup: { teamId: string }
  game: {
    status: 'scheduled' | 'inProgress' | 'final' | 'cancelled'
    awayScore: number | null
    homeScore: number | null
    /**
     * The teams as the game now stands: a screen opened on others reopens.
     * An older server sends none.
     */
    homeTeamId?: string
    awayTeamId?: string
    /**
     * The game's play generation: a screen opened on another reopens, for
     * the plays it holds were reset. An older server sends none.
     */
    generation?: number
    /**
     * Whether a team withdrew from the game, which is then never changed.
     * An older server sends none.
     */
    withdrawn?: boolean
  }
}

export type GameChange = {
  [K in GameChangeKind]: {
    type: 'change'
    gameId: string
    kind: K
    /** When the server read the data. */
    at: string
    data: GameChangeData[K]
  }
}[GameChangeKind]

/**
 * Why a request was refused. `internal` is the server failing (its database
 * down or out of connections), not the request: asking again may work.
 */
export type GameSocketErrorCode =
  | 'notFound'
  | 'malformed'
  | 'tooMany'
  | 'internal'
  /**
   * A member who may not post (an Announcements reader) typed, or a game or
   * scope subscribe whose protocol is older than the server reads (with the
   * reason `updateRequired`).
   */
  | 'forbidden'

/**
 * Why a refusal was made, beyond its code: `updateRequired`, a game or scope
 * subscribe whose protocol is older than the server reads. It rides on a
 * `forbidden` error, which apps older than the protocol already read.
 */
export type GameSocketErrorReason = 'updateRequired'

/** What a subscriber hears. */
export type GameSocketEvent =
  | GameChange
  /** Messages may have been missed: read the game again. */
  | { type: 'resync'; gameId: string }
  /** The server confirmed it hears this game now. */
  | { type: 'subscribed'; gameId: string }
  /**
   * The server will not send this game to an app this old: it is never
   * asked for again. Heard instead of the `error`.
   */
  | { type: 'updateRequired'; gameId: string }
  | {
      type: 'error'
      gameId: string
      code: GameSocketErrorCode
      message: string
    }

export type GameSocketListener = (event: GameSocketEvent) => void

/**
 * The screens that hold a scope on the socket. A socket holds at most one,
 * the visible screen's, and a subscribe to another replaces it.
 */
export type ScreenScopeName = 'home' | 'schedule' | 'event' | 'team' | 'group'

/** A division, league or node a group screen shows. */
export type GroupScopeKind = 'division' | 'league' | 'node'

/** One screen's scope: Home, Schedule, one event, one team or one group. */
export type ScreenScope =
  | { scope: 'home' }
  | { scope: 'schedule' }
  | { scope: 'event'; gameId: string }
  | { scope: 'team'; teamId: string }
  | { scope: 'group'; kind: GroupScopeKind; id: string }

/**
 * What the signed-in person hears whatever screen is open: the bell, the
 * games a phone keeps to score with no signal, and Tess's answer.
 */
export type UserTopic = 'badge' | 'offlineSet' | 'tess'

export const USER_TOPICS: readonly UserTopic[] = ['badge', 'offlineSet', 'tess']

/**
 * What a user topic's listener hears. Nothing carries a record: `changed`
 * says to read the topic's resource once over REST.
 */
export type UserTopicEvent =
  /**
   * The server holds the topic for this socket. `afterGap`: the socket had
   * been lost, so notices may have been missed; read once.
   */
  | { type: 'subscribed'; afterGap: boolean }
  /** Something the topic covers changed, or its time came. */
  | { type: 'changed' }
  /** Notices may have been missed: read once. */
  | { type: 'resync' }
  /**
   * The socket is down and waiting to try again. `outage` stays the same
   * through every retry of one outage, so a reader reads once per outage.
   */
  | { type: 'unreachable'; outage: number }
  /** The server holds no topics (an older one): read once per connection. */
  | { type: 'unsupported' }

export type UserTopicListener = (event: UserTopicEvent) => void

/**
 * What the screen holding a scope hears. No frame carries a record: a
 * `changed` says something the scope shows changed, and the screen reads it
 * over REST.
 */
export type ScreenScopeEvent =
  /** The server registered this socket: the screen may read. */
  | { type: 'subscribed' }
  /**
   * On home or schedule, `gameId` says the notice was of that one game
   * alone (a play, its score): a list that shows no games can let it pass.
   * On an event it names the event's game. `byPost` says a post of plays
   * made the change, whose play frames already read the game's own screen.
   * On a group, `ofGames` says only games of the division changed, not the
   * division: its league, season and people are as they were.
   */
  | { type: 'changed'; gameId?: string; byPost?: boolean; ofGames?: boolean }
  /** The scope was refused (`notFound` for an event it cannot see). */
  | { type: 'error'; code: GameSocketErrorCode; message: string }
  /** The acknowledgement no longer holds. It is asked for again. */
  | { type: 'resync' }
  /** Nothing will be acknowledged until the session token changes. */
  | { type: 'stopped' }
  /**
   * The socket is down after a connection was lost or refused, and is
   * waiting to try again: no acknowledgement is coming soon, so the screen
   * reads at once, and the next `subscribed` reads again. `outage` stays
   * the same through every retry of one outage.
   */
  | { type: 'unreachable'; outage?: number }

export type ScreenScopeListener = (event: ScreenScopeEvent) => void

/** What changed in a conversation: as `chat_changes` names it. */
export type ChatHintKind = 'message' | 'members' | 'epoch' | 'grant' | 'read'

/** What changed about the person's own chat keys. */
export type ChatUserHintKind = 'link' | 'devices' | 'preferences' | 'blocks'

/** A chat frame the server sends. */
export type ChatSocketFrame =
  | {
      type: 'chat'
      conversationId: string
      kind: ChatHintKind
      /** A new message's, or a moved read cursor's. */
      seq?: number
      /** When the server sent it. */
      at: string
    }
  | { type: 'chatUser'; kind: ChatUserHintKind }
  | { type: 'chatTyping'; conversationId: string; userId: string }
  /** Hints may have been missed: read every conversation again. */
  | { type: 'resync' }

/** What a chat listener hears. */
export type ChatSocketEvent =
  | ChatSocketFrame
  /** The server refused a typing hint. */
  | {
      type: 'error'
      conversationId: string
      code: GameSocketErrorCode
      message: string
    }

export type ChatSocketListener = (event: ChatSocketEvent) => void

/** A socket sends at most one typing hint this often. */
export const TYPING_INTERVAL_MS = 3000

/** A frame the client sends. */
export type GameSocketRequest =
  /** `protocol` is `GAME_SOCKET_PROTOCOL`. */
  | { type: 'subscribe'; gameId: string; id: string; protocol: number }
  | { type: 'unsubscribe'; gameId: string; id: string }
  /** A subscribe's `protocol` is `GAME_SOCKET_PROTOCOL`. */
  | {
      type: 'subscribe' | 'unsubscribe'
      scope: 'home' | 'schedule'
      id: string
      protocol?: number
    }
  | {
      type: 'subscribe' | 'unsubscribe'
      scope: 'event'
      gameId: string
      id: string
      protocol?: number
    }
  | {
      type: 'subscribe' | 'unsubscribe'
      scope: 'team'
      teamId: string
      id: string
      protocol?: number
    }
  | {
      type: 'subscribe' | 'unsubscribe'
      scope: 'group'
      kind: GroupScopeKind
      groupId: string
      id: string
      protocol?: number
    }
  /** A user topic of the signed-in person; needs protocol 6. */
  | {
      type: 'subscribe' | 'unsubscribe'
      topic: UserTopic
      id: string
      protocol?: number
    }
  | { type: 'ping'; id: string }
  /** The person is typing in a conversation they may post in. */
  | { type: 'typing'; conversationId: string; id: string }

/** A screen scope's frames from the server. */
export type ScreenScopeReply =
  | { type: 'subscribed'; scope: ScreenScopeName; id: string }
  | { type: 'unsubscribed'; scope: ScreenScopeName; id: string }
  | {
      type: 'changed'
      scope: ScreenScopeName
      gameId?: string
      /** A team scope's team. */
      teamId?: string
      /** A group scope's group. */
      groupId?: string
      byPost?: boolean
      ofGames?: boolean
    }
  /** The worker lost its `LISTEN`: subscribe the scope again and read. */
  | { type: 'resync' }

/** A user topic's frames from the server. */
export type UserTopicReply =
  | { type: 'subscribed'; topic: UserTopic; id: string }
  | { type: 'unsubscribed'; topic: UserTopic; id: string }
  | { type: 'userChanged'; topic: UserTopic }
  /** The worker lost its `LISTEN`: read each of these topics once. */
  | { type: 'userResync'; topics: UserTopic[] }

/** A frame the server sends. */
export type GameSocketReply =
  | GameChange
  | ChatSocketFrame
  | { type: 'subscribed'; gameId: string; id: string }
  | { type: 'unsubscribed'; gameId: string; id: string }
  | ScreenScopeReply
  | UserTopicReply
  | { type: 'pong'; id: string }
  /** A typing hint was passed on. */
  | { type: 'typed'; conversationId: string; id: string }
  | {
      type: 'error'
      id?: string
      gameId?: string
      conversationId?: string
      code: GameSocketErrorCode
      reason?: GameSocketErrorReason
      message: string
    }

/** The part of a WebSocket this client uses, on the web and in React Native. */
export interface WebSocketLike {
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: unknown) => void) | null
  onerror: ((event: unknown) => void) | null
}

/**
 * The constructor. React Native's takes the headers as a third argument; a
 * browser's has no such argument and sends the session cookie instead.
 */
export type WebSocketConstructor = new (
  url: string,
  protocols?: string | string[],
  options?: { headers: Record<string, string> }
) => WebSocketLike

/** How long to wait before each reconnect, then the last one for ever. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000]

/**
 * How long a connection attempt may go unanswered before it is let go and
 * made again. The first limit holds until one attempt has been let go since
 * the socket last opened or started afresh (a new token, an idle spell), then
 * the second, and so on; the last one repeats. Without a limit, an attempt
 * whose replies are lost on the way hangs until the platform gives up, 30
 * seconds in Chrome. A handshake takes about 0.2 s. The first limit leaves
 * room for two lost packets, sent again after about 1 and 3 s, and for a
 * server that waits 5 s for a database connection before it refuses.
 */
export const CONNECT_LIMITS_MS = [6000, 10000, 20000, 30000]

/** The retry after a limit waits up to this much more, so clients spread. */
export const CONNECT_SPREAD_MS = 1000

/** How many attempts let go may still be pending before no more are let go. */
const LET_GO_CAP = 3

/**
 * How long to wait before asking again for a game the server failed to
 * subscribe (`internal`), then the last one for ever.
 */
export const RESUBSCRIBE_DELAYS_MS = RECONNECT_DELAYS_MS

/**
 * The socket's address, from the API's base URL.
 *
 * The base is resolved against the page first, so the deployed web bundle's
 * relative `/api/v1` becomes the page's own origin, while a phone's absolute
 * URL stands as it is. Then `http` becomes `ws` and `https` `wss`, on the
 * same host and port, at `/socket`. A relative base with nothing to resolve
 * it against is an error, rather than a socket that connects to nothing.
 */
export function socketUrl(baseUrl: string, pageHref?: string): string {
  let url: URL
  try {
    url = new URL(baseUrl, pageHref)
  } catch {
    throw new Error(
      `The game socket cannot be found from the API address "${baseUrl}": ` +
        'it is relative and there is no page to resolve it against.'
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      `The game socket cannot be found from the API address "${baseUrl}": ` +
        'it is not an http or https address.'
    )
  }
  return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}/socket`
}

const asReplyHead = asObject({
  type: asString,
  id: asOptional(asString),
  gameId: asOptional(asString)
})

const asErrorReply = asObject({
  type: asLiteral('error'),
  id: asOptional(asString),
  gameId: asOptional(asString),
  conversationId: asOptional(asString),
  code: asLiteral(
    'notFound',
    'malformed',
    'tooMany',
    'internal',
    'forbidden'
  ) as Cleaner<GameSocketErrorCode>,
  // A reason this app does not know is left out: the code stands alone.
  reason: asOptional(asMaybe(asLiteral('updateRequired'))),
  message: asString
})

const asChatFrame: Cleaner<ChatSocketFrame> = asEither(
  asObject({
    type: asLiteral('chat'),
    conversationId: asString,
    kind: asLiteral(
      'message',
      'members',
      'epoch',
      'grant',
      'read'
    ) as Cleaner<ChatHintKind>,
    seq: asOptional(asNumber),
    at: asString
  }),
  asObject({
    type: asLiteral('chatUser'),
    kind: asLiteral(
      'link',
      'devices',
      'preferences',
      'blocks'
    ) as Cleaner<ChatUserHintKind>
  }),
  asObject({
    type: asLiteral('chatTyping'),
    conversationId: asString,
    userId: asUserId
  }),
  asObject({ type: asLiteral('resync') })
)

/** The chat frames' types, which the chat listeners hear. */
const CHAT_FRAMES = new Set(['chat', 'chatUser', 'chatTyping', 'resync'])

const asChangeHead = asObject({
  type: asLiteral('change'),
  gameId: asString,
  kind: asLiteral(
    'playEdits',
    'lineups',
    'walkUpSong',
    'game',
    'plans',
    'recap',
    'roster',
    'defaultLineup'
  ) as Cleaner<GameChangeKind>,
  at: asString
})

/**
 * A worker from before `playEdits` sends `kind: 'plays'` with the game's
 * whole list of plays. During a rolling deploy a socket may land on one, so
 * it is passed on as the re-read form, under a generation no game has (they
 * count up from 0) and with the digest it names, as an echo is matched by:
 * the screen reads the game again rather than hearing no pitch at all.
 */
// Remove once no worker older than `playEdits` runs: the release after it.
const asLegacyPlays = (raw: unknown): GameChange => {
  const { gameId, at, data } = asObject({
    type: asLiteral('change'),
    gameId: asString,
    kind: asLiteral('plays'),
    at: asString,
    data: asMaybe(asObject({ digest: asMaybe(asString) }))
  })(raw)
  return {
    type: 'change',
    gameId,
    kind: 'playEdits',
    at,
    data: {
      generation: -1,
      fromDigest: null,
      digest: data?.digest ?? null,
      namesDigest: null,
      edits: null
    }
  }
}

/** A change frame as listeners hear it, or undefined when it does not read. */
function changeOf(raw: unknown): GameChange | undefined {
  try {
    return asLegacyPlays(raw)
  } catch {}
  try {
    const change = asChangeHead(raw)
    const message = { ...change, data: (raw as { data?: unknown }).data }
    return message as GameChange
  } catch {
    return undefined
  }
}

/** What a screen hears when the server refuses its scope to an app this old. */
const SCOPE_REFUSED: ScreenScopeEvent = {
  type: 'error',
  code: 'forbidden',
  message: 'Update TeamStation to keep following this screen.'
}

const asScreenScopeName = asLiteral(
  'home',
  'schedule',
  'event',
  'team',
  'group'
) as Cleaner<ScreenScopeName>

const asScopeChanged = asObject({
  type: asLiteral('changed'),
  scope: asScreenScopeName,
  gameId: asOptional(asString),
  teamId: asOptional(asString),
  groupId: asOptional(asString),
  byPost: asOptional(asBoolean),
  ofGames: asOptional(asBoolean)
})

const asUserTopic = asLiteral(
  'badge',
  'offlineSet',
  'tess'
) as Cleaner<UserTopic>

const asUserChanged = asObject({
  type: asLiteral('userChanged'),
  topic: asUserTopic
})

const asUserResync = asObject({
  type: asLiteral('userResync'),
  topics: asArray(asMaybe(asUserTopic))
})

/** One user topic held: its listeners, and the subscribe that stands for it. */
interface HeldTopic {
  listeners: Set<UserTopicListener>
  /** The last subscribe sent for it on this connection, until answered. */
  id: string | undefined
  /** The server answered that it holds no topics. */
  unsupported: boolean
}

/** A game being asked for again: how many times, and the wait now set. */
interface Retry {
  attempt: number
  timer: unknown
}

/** The visible screen's scope, and the subscribe that stands for it. */
interface HeldScreen {
  scope: ScreenScope
  listener: ScreenScopeListener
  /** The last subscribe sent for it on this connection, until it is dropped. */
  id: string | undefined
}

export interface GameSocketOptions {
  /** The API's base URL, as the client is given it. */
  baseUrl: string
  /** The session token, where the platform has no cookie (a phone). */
  token?: string
  WebSocketImpl?: WebSocketConstructor
  /** The page's address, for a relative `baseUrl`. The page's by default. */
  pageHref?: string
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
  /** In milliseconds, for the typing interval. */
  now?: () => number
  /** From 0 up to 1, for the spread of retries. `Math.random` by default. */
  random?: () => number
}

/**
 * One socket for the whole app, shared by every screen that wants a game's
 * changes and by chat. It connects when the first game is subscribed or the
 * first chat listener is added, and stays open while either is left; when
 * the last goes, it closes until the next. It reconnects after 1, 2, 4 and 8
 * seconds and then every 15, and after each reconnect subscribes every game
 * again and tells every game and chat listener to `resync`.
 *
 * An attempt to connect that gets no answer is let go after 6 seconds, the
 * next after 10, then 20, and every later one after 30, until the socket
 * opens or starts afresh. The time it was given counts toward the wait to
 * reconnect: the next attempt follows after what is left of that wait, if
 * any, plus up to a second. When a limit is the first failure since the
 * socket last opened it is quiet: the scope and the topics hear
 * `unreachable` only at the next failure. An attempt let go may stay pending
 * where the platform ignores the close of a socket that never opened (React
 * Native on Android). While three do, the current attempt runs on past its
 * limit, and is let go when one of the three ends.
 *
 * A subscribe the server refuses as `internal` (its own failure) is asked
 * again on the same timings, for as long as the game is still wanted and the
 * socket stays up, until the server answers `subscribed`. Listeners hear the
 * `error`, and later the `subscribed`.
 *
 * The visible screen holds one screen scope on the same socket
 * (`subscribeScope`), which connects it too. The scope's frames never reach
 * game listeners: its answers are told apart by their ids. A reconnect, or a
 * server `resync`, subscribes the scope again and the screen waits for that
 * new `subscribed`. The scope stops asking when a socket that had opened is
 * closed with 1008, or when a REST call answers 401 (`authFailed`), until
 * the token changes (`setToken`); game subscriptions retry as they always
 * have.
 *
 * A game the server refuses as `updateRequired` is never asked for again,
 * not even after a reconnect, while its listeners stay: they hear
 * `updateRequired` once, as does `onUpdateRequired`. A scope it refuses so
 * tells `onUpdateRequired` too, and its screen hears the refusal as an
 * `error`; no scope is asked for again on this socket.
 */
export class GameSocket {
  private readonly baseUrl: string
  private readonly pageHref: string | undefined
  private token: string | undefined
  private readonly WebSocketImpl: WebSocketConstructor | undefined
  private readonly setTimer: (run: () => void, ms: number) => unknown
  private readonly clearTimer: (timer: unknown) => void
  private readonly listeners = new Map<string, Set<GameSocketListener>>()
  private readonly chatListeners = new Set<ChatSocketListener>()
  private readonly now: () => number
  private readonly random: () => number
  /** Which conversation each outstanding typing hint was for, by its id. */
  private readonly typing = new Map<string, string>()
  /** When the last typing hint went, or -Infinity. */
  private typedAt = Number.NEGATIVE_INFINITY
  private readonly statusListeners = new Set<(connected: boolean) => void>()
  /** Which game each outstanding subscribe was for, by its id. */
  private readonly requests = new Map<string, string>()
  /** Games waiting to be asked again after `internal`, by game. */
  private readonly retries = new Map<string, Retry>()
  /** Games the server refused as `updateRequired`, while they are wanted. */
  private readonly refused = new Set<string>()
  private readonly updateListeners = new Set<() => void>()
  private screen: HeldScreen | undefined
  /** The user topics held, by topic. */
  private readonly topics = new Map<UserTopic, HeldTopic>()
  /** Which topic each outstanding topic subscribe was for, by its id. */
  private readonly topicRequests = new Map<string, UserTopic>()
  /**
   * Counts outages: it moves when a connection that had opened is lost, or
   * the first attempt since one opened fails, and holds through the retries.
   * A first attempt let go at its limit moves it only when the next fails.
   */
  private outages = 0
  /** Whether the current outage has been counted. */
  private outageCounted = false
  /** Whether this connection opened after one was lost. */
  private openedAfterGap = false
  /** The ids of screen-scope requests still unanswered on this connection. */
  private readonly scopeRequests = new Set<string>()
  /** Screen scopes wait for a new token: see the class comment. */
  private scopeStopped = false
  /** The server refused a scope to an app this old: none is asked for. */
  private scopeRefused = false
  private socket: WebSocketLike | undefined
  private open = false
  private closed = false
  /** Set once a connection has been lost or refused. */
  private interrupted = false
  private attempt = 0
  private timer: unknown
  /** The current attempt's limit, until it opens, ends or is let go. */
  private limitTimer: unknown
  /** The current attempt's limit in ms, once it has passed at the cap. */
  private overdue: number | undefined
  /**
   * Attempts let go at a limit since the socket last opened or started
   * afresh.
   */
  private hung = 0
  /**
   * Attempts let go that have neither opened nor ended yet, since the socket
   * last opened or started afresh.
   */
  private readonly letGo = new Set<WebSocketLike>()
  private nextId = 1

  /**
   * Nothing is resolved until the first subscribe, so making one where it
   * will never be used (a test, a screen with no live data) costs nothing and
   * cannot fail.
   */
  constructor(options: GameSocketOptions) {
    this.baseUrl = options.baseUrl
    this.pageHref = options.pageHref
    this.token = options.token
    this.WebSocketImpl = options.WebSocketImpl
    this.setTimer =
      options.setTimer ?? ((run, ms) => globalThis.setTimeout(run, ms))
    this.clearTimer =
      options.clearTimer ??
      (timer => {
        globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>)
      })
    this.now = options.now ?? (() => Date.now())
    this.random = options.random ?? Math.random
  }

  /**
   * The socket's address, from the API's base URL and the page. Throws when
   * there is none to be had.
   */
  get url(): string {
    const page = (globalThis as { location?: { href?: string } }).location
    return socketUrl(this.baseUrl, this.pageHref ?? page?.href)
  }

  /** Whether the socket is connected now. */
  get connected(): boolean {
    return this.open
  }

  /** Hears the socket connect and drop. Returns the way to stop hearing. */
  onStatus(listener: (connected: boolean) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  /**
   * Hears the server refuse a game to an app this old. Returns the way to
   * stop hearing.
   */
  onUpdateRequired(listener: () => void): () => void {
    this.updateListeners.add(listener)
    return () => {
      this.updateListeners.delete(listener)
    }
  }

  /**
   * Hears one game's changes. The first listener for a game subscribes it,
   * and removing the last one unsubscribes it.
   */
  subscribe(gameId: string, listener: GameSocketListener): () => void {
    if (this.closed) throw new Error('This game socket is closed')
    // Before anything is kept, so a platform that cannot connect says so.
    if (this.socket == null && this.timer == null) this.endpoint()
    let set = this.listeners.get(gameId)
    if (set == null) {
      set = new Set()
      this.listeners.set(gameId, set)
      if (this.open) this.request('subscribe', gameId)
    }
    set.add(listener)
    if (this.socket == null && this.timer == null) this.connect()
    let subscribed = true
    return () => {
      if (!subscribed) return
      subscribed = false
      const current = this.listeners.get(gameId)
      if (current == null) return
      current.delete(listener)
      if (current.size > 0) return
      this.listeners.delete(gameId)
      this.stopRetry(gameId)
      // Never subscribed, so there is nothing to undo.
      if (this.refused.delete(gameId)) {
        this.closeIfIdle()
        return
      }
      if (this.open) this.request('unsubscribe', gameId)
      this.closeIfIdle()
    }
  }

  /**
   * Holds the visible screen's scope, replacing any other. The listener hears
   * `subscribed` once the server has registered this socket, and `changed`
   * after that. Returns the way to let the scope go; once another scope has
   * replaced it, that does nothing.
   */
  subscribeScope(
    scope: ScreenScope,
    listener: ScreenScopeListener
  ): () => void {
    if (this.closed) throw new Error('This game socket is closed')
    if (this.socket == null && this.timer == null) this.endpoint()
    const held: HeldScreen = { scope: { ...scope }, listener, id: undefined }
    this.screen = held
    if (this.scopeRefused) listener(SCOPE_REFUSED)
    else if (this.scopeStopped) listener({ type: 'stopped' })
    else if (this.open) this.requestScope(held)
    else if (this.socket == null && this.timer == null) this.connect()
    // Not a first connect on its way: one that failed, or a wait to retry.
    if (!this.scopeRefused && !this.scopeStopped && this.unreachable())
      listener({ type: 'unreachable', outage: this.outages })
    return () => {
      if (this.screen !== held) return
      this.screen = undefined
      if (this.open && held.id != null) this.sendScope('unsubscribe', held)
      this.closeIfIdle()
    }
  }

  /**
   * A REST call answered 401. The screen scope stops until the token
   * changes; a socket that only held it is closed.
   */
  authFailed(): void {
    if (this.closed || this.scopeStopped) return
    const held = this.screen
    if (held?.id != null && this.open) this.sendScope('unsubscribe', held)
    this.stopScope()
    if (
      this.listeners.size === 0 &&
      this.chatListeners.size === 0 &&
      this.topics.size === 0
    )
      this.hangUp()
  }

  /**
   * The session token changed. A scope that stopped for want of one asks
   * again, and anything connected reconnects with the new one.
   */
  setToken(token: string | undefined): void {
    if (this.closed || token === this.token) return
    this.token = token
    this.scopeStopped = false
    this.reconnect()
  }

  /**
   * Hangs up and connects again at once, as a token change does, when
   * anything is listening: the server decides at connect whether the
   * connection hears chat, so a person who just gave their age reconnects.
   */
  reconnect(): void {
    if (this.closed) return
    this.hangUp()
    this.attempt = 0
    this.hung = 0
    this.letGo.clear()
    if (
      this.screen != null ||
      this.listeners.size > 0 ||
      this.chatListeners.size > 0 ||
      this.topics.size > 0
    )
      this.connect()
  }

  /**
   * Hears every chat hint for the signed-in person. The first listener (or
   * game) opens the socket; it stays open until the last of both goes.
   */
  onChat(listener: ChatSocketListener): () => void {
    if (this.closed) throw new Error('This game socket is closed')
    if (this.socket == null && this.timer == null) this.endpoint()
    this.chatListeners.add(listener)
    if (this.socket == null && this.timer == null) this.connect()
    let listening = true
    return () => {
      if (!listening) return
      listening = false
      this.chatListeners.delete(listener)
      this.closeIfIdle()
    }
  }

  /**
   * Hears one user topic of the signed-in person. The first listener
   * subscribes it, on this connection and each one after, and the socket
   * stays open while any topic is held; the last one lets it go. A listener
   * added during an outage hears `unreachable` at once.
   */
  onUserChanged(topic: UserTopic, listener: UserTopicListener): () => void {
    if (this.closed) throw new Error('This game socket is closed')
    if (this.socket == null && this.timer == null) this.endpoint()
    let held = this.topics.get(topic)
    if (held == null) {
      held = { listeners: new Set(), id: undefined, unsupported: false }
      this.topics.set(topic, held)
      if (this.open) this.requestTopic(topic)
    }
    held.listeners.add(listener)
    if (held.unsupported) listener({ type: 'unsupported' })
    else if (this.unreachable())
      listener({ type: 'unreachable', outage: this.outages })
    if (this.socket == null && this.timer == null) this.connect()
    let listening = true
    return () => {
      if (!listening) return
      listening = false
      const current = this.topics.get(topic)
      if (current == null) return
      current.listeners.delete(listener)
      if (current.listeners.size > 0) return
      this.topics.delete(topic)
      if (this.open && current.id == null && !current.unsupported)
        this.send({ type: 'unsubscribe', topic, id: `c${this.nextId++}` })
      this.closeIfIdle()
    }
  }

  /** How many outages the socket has had: the current one's number. */
  get outage(): number {
    return this.outages
  }

  /**
   * Tells the conversation's other members the person is typing. Sent only
   * while connected and at most once every `TYPING_INTERVAL_MS`, as the
   * server allows; true when it went.
   */
  sendTyping(conversationId: string): boolean {
    if (!this.open || this.socket == null) return false
    const now = this.now()
    if (now - this.typedAt < TYPING_INTERVAL_MS) return false
    this.typedAt = now
    const id = `c${this.nextId++}`
    this.typing.set(id, conversationId)
    const frame: GameSocketRequest = { type: 'typing', conversationId, id }
    this.socket.send(JSON.stringify(frame))
    return true
  }

  /** Closes the socket for good. */
  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.timer != null) this.clearTimer(this.timer)
    this.timer = undefined
    this.stopLimit()
    this.stopRetries()
    const socket = this.socket
    this.socket = undefined
    this.listeners.clear()
    this.refused.clear()
    this.updateListeners.clear()
    this.screen = undefined
    this.topics.clear()
    this.topicRequests.clear()
    this.chatListeners.clear()
    this.typing.clear()
    if (socket != null) {
      socket.onopen = null
      socket.onmessage = null
      socket.onclose = null
      socket.onerror = null
      socket.close(1000, 'closed')
    }
    this.setOpen(false)
  }

  /**
   * With no game and no chat listener left, the socket closes (or stops
   * waiting to reconnect) until somebody listens again. Nothing was missed
   * by nobody, so the next connection starts afresh.
   */
  private closeIfIdle(): void {
    if (
      (this.scopeAsked() && this.screen != null) ||
      this.listeners.size > 0 ||
      this.chatListeners.size > 0 ||
      this.topics.size > 0
    )
      return
    if (this.timer != null) this.clearTimer(this.timer)
    this.timer = undefined
    this.stopLimit()
    this.stopRetries()
    this.requests.clear()
    this.topicRequests.clear()
    this.typing.clear()
    this.interrupted = false
    this.outageCounted = false
    this.attempt = 0
    this.hung = 0
    this.letGo.clear()
    const socket = this.socket
    this.socket = undefined
    if (socket != null) {
      socket.onopen = null
      socket.onmessage = null
      socket.onclose = null
      socket.onerror = null
      socket.close(1000, 'idle')
    }
    this.setOpen(false)
  }

  private endpoint(): { url: string; Impl: WebSocketConstructor } {
    const url = this.url
    const Impl =
      this.WebSocketImpl ??
      (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket
    if (Impl == null) throw new Error('This platform has no WebSocket')
    return { url, Impl }
  }

  private connect(): void {
    this.timer = undefined
    if (this.closed) return
    const { url, Impl } = this.endpoint()
    const socket =
      this.token == null
        ? new Impl(url)
        : new Impl(url, undefined, {
            headers: { Authorization: `Bearer ${this.token}` }
          })
    this.socket = socket
    const limit =
      CONNECT_LIMITS_MS[Math.min(this.hung, CONNECT_LIMITS_MS.length - 1)]
    this.limitTimer = this.setTimer(() => {
      this.limitTimer = undefined
      this.unanswered(socket, limit)
    }, limit)
    socket.onopen = () => {
      this.stopLimit()
      this.attempt = 0
      this.hung = 0
      // A platform that never says one ended must not count it for ever.
      this.letGo.clear()
      this.requests.clear()
      this.scopeRequests.clear()
      this.typing.clear()
      this.outageCounted = false
      this.openedAfterGap = this.interrupted
      this.topicRequests.clear()
      this.setOpen(true)
      // Each connection asks again: an older worker that refused a topic
      // may be gone, after a rolling deploy, from the one answering now.
      for (const [topic, held] of [...this.topics]) {
        held.unsupported = false
        this.requestTopic(topic)
      }
      for (const gameId of this.listeners.keys())
        if (!this.refused.has(gameId)) this.request('subscribe', gameId)
      if (this.screen != null && this.scopeAsked())
        this.requestScope(this.screen)
      if (this.interrupted) {
        for (const gameId of [...this.listeners.keys()])
          this.emit(gameId, { type: 'resync', gameId })
        this.emitChat({ type: 'resync' })
      }
    }
    socket.onmessage = event => {
      this.received(event.data)
    }
    // A browser reports a failure as `error` and then `close`; React Native
    // may report either alone. The close is what reconnects.
    socket.onerror = () => {
      socket.close()
      this.dropped(socket)
    }
    socket.onclose = event => {
      this.dropped(socket, event)
    }
  }

  /**
   * An attempt had `limit` ms and no answer: it is let go as a drop is, and
   * made again. With `LET_GO_CAP` let go and still pending it runs on, until
   * it opens or ends by itself, or one of those ends and makes room.
   */
  private unanswered(socket: WebSocketLike, limit: number): void {
    if (this.letGo.size >= LET_GO_CAP) {
      this.overdue = limit
      return
    }
    this.hung++
    this.dropped(socket, undefined, limit)
    const ended = (): void => {
      // One forgotten since (the socket opened, or started afresh) frees no
      // room, and its end is nothing to the attempt running now.
      if (!this.letGo.delete(socket)) return
      if (this.socket != null && this.overdue != null)
        this.unanswered(this.socket, this.overdue)
    }
    this.letGo.add(socket)
    // Android ignores the close below, and can open this one later.
    socket.onopen = () => {
      socket.close(1000, 'late')
      ended()
    }
    socket.onclose = ended
    socket.onerror = ended
    socket.close(1000, 'unanswered')
  }

  private stopLimit(): void {
    if (this.limitTimer != null) this.clearTimer(this.limitTimer)
    this.limitTimer = undefined
    this.overdue = undefined
  }

  /**
   * Whether a listener that comes now is told the socket is down: it was
   * lost or refused, and not only let go at a first, quiet limit.
   */
  private unreachable(): boolean {
    const quiet = this.attempt > 0 && !this.outageCounted
    return !this.open && this.interrupted && !quiet
  }

  /** `limit` is how long the attempt had, when it was let go for no answer. */
  private dropped(
    socket: WebSocketLike,
    event?: unknown,
    limit?: number
  ): void {
    if (this.socket !== socket) return
    // A socket that had opened and is closed for its token: the scope waits
    // for a new one. One closed before it opened cannot be told from a
    // server that is not there, and retries.
    if (this.open && (event as { code?: unknown } | null)?.code === 1008)
      this.stopScope()
    this.detach(socket)
    if (this.closed) return
    if (
      !this.scopeAsked() &&
      this.listeners.size === 0 &&
      this.chatListeners.size === 0 &&
      this.topics.size === 0
    )
      return
    // The first failure since the socket opened, and a limit: told to nobody.
    const quiet = limit != null && this.attempt === 0 && !this.outageCounted
    if (!quiet && !this.outageCounted) {
      this.outageCounted = true
      this.outages++
    }
    const delay =
      RECONNECT_DELAYS_MS[
        Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)
      ]
    this.attempt++
    this.timer = this.setTimer(
      () => {
        this.connect()
      },
      limit == null
        ? delay
        : Math.max(0, delay - limit) + this.random() * CONNECT_SPREAD_MS
    )
    if (quiet) return
    // The screen does not wait out the retry for its acknowledgement.
    if (this.scopeAsked())
      this.screen?.listener({ type: 'unreachable', outage: this.outages })
    this.emitTopics({ type: 'unreachable', outage: this.outages })
  }

  /** Lets go of the socket; the scope's acknowledgement goes with it. */
  private detach(socket: WebSocketLike): void {
    socket.onopen = null
    socket.onmessage = null
    socket.onclose = null
    socket.onerror = null
    this.socket = undefined
    this.stopLimit()
    this.interrupted = true
    // The reconnect subscribes every game again.
    this.stopRetries()
    this.scopeRequests.clear()
    this.setOpen(false)
    const held = this.screen
    if (held?.id != null) {
      held.id = undefined
      held.listener({ type: 'resync' })
    }
  }

  /** Closes the socket, or the wait to reconnect it, without reconnecting. */
  private hangUp(): void {
    if (this.timer != null) this.clearTimer(this.timer)
    this.timer = undefined
    const socket = this.socket
    if (socket == null) return
    this.detach(socket)
    socket.close(1000, 'closed')
  }

  /** Whether a screen scope is asked for at all: not stopped or refused. */
  private scopeAsked(): boolean {
    return !this.scopeStopped && !this.scopeRefused
  }

  private stopScope(): void {
    this.scopeStopped = true
    const held = this.screen
    if (held == null) return
    held.id = undefined
    held.listener({ type: 'stopped' })
  }

  private setOpen(open: boolean): void {
    if (this.open === open) return
    this.open = open
    for (const listener of [...this.statusListeners]) listener(open)
  }

  private request(type: 'subscribe' | 'unsubscribe', gameId: string): void {
    const id = `c${this.nextId++}`
    if (type === 'subscribe') {
      this.requests.set(id, gameId)
      this.send({ type, gameId, id, protocol: GAME_SOCKET_PROTOCOL })
    } else this.send({ type, gameId, id })
  }

  private requestScope(held: HeldScreen): void {
    held.id = this.sendScope('subscribe', held)
  }

  private sendScope(
    type: 'subscribe' | 'unsubscribe',
    held: HeldScreen
  ): string {
    const id = `c${this.nextId++}`
    this.scopeRequests.add(id)
    const { scope } = held
    const protocol = type === 'subscribe' ? GAME_SOCKET_PROTOCOL : undefined
    this.send(
      scope.scope === 'event'
        ? { type, scope: 'event', gameId: scope.gameId, id, protocol }
        : scope.scope === 'team'
          ? { type, scope: 'team', teamId: scope.teamId, id, protocol }
          : scope.scope === 'group'
            ? {
                type,
                scope: 'group',
                kind: scope.kind,
                groupId: scope.id,
                id,
                protocol
              }
            : { type, scope: scope.scope, id, protocol }
    )
    return id
  }

  private requestTopic(topic: UserTopic): void {
    const held = this.topics.get(topic)
    if (held == null || held.unsupported || !this.open) return
    const id = `c${this.nextId++}`
    held.id = id
    this.topicRequests.set(id, topic)
    this.send({ type: 'subscribe', topic, id, protocol: GAME_SOCKET_PROTOCOL })
  }

  private emitTopics(event: UserTopicEvent, only?: UserTopic): void {
    for (const [topic, held] of [...this.topics])
      if (only == null || only === topic)
        for (const listener of [...held.listeners]) listener(event)
  }

  private send(frame: GameSocketRequest): void {
    this.socket?.send(JSON.stringify(frame))
  }

  private received(data: unknown): void {
    if (typeof data !== 'string') return
    let raw: unknown
    try {
      raw = JSON.parse(data)
    } catch {
      return
    }
    let head: ReturnType<typeof asReplyHead>
    try {
      head = asReplyHead(raw)
    } catch {
      return
    }
    if (CHAT_FRAMES.has(head.type)) {
      let frame: ChatSocketFrame
      try {
        frame = asChatFrame(raw)
      } catch {
        return
      }
      if (frame.type === 'chat' && frame.seq === undefined) delete frame.seq
      this.emitChat(frame)
      if (head.type !== 'resync') return
    }
    if (head.type === 'typed') {
      if (head.id != null) this.typing.delete(head.id)
      return
    }
    // A user topic's own frames, before anything a game listener hears.
    if (head.id != null && this.topicRequests.has(head.id)) {
      this.topicAnswered(head.id, raw)
      return
    }
    if (head.type === 'userChanged') {
      try {
        const { topic } = asUserChanged(raw)
        this.emitTopics({ type: 'changed' }, topic)
      } catch {}
      return
    }
    if (head.type === 'userResync') {
      try {
        const { topics } = asUserResync(raw)
        for (const topic of topics)
          if (topic != null) this.emitTopics({ type: 'resync' }, topic)
      } catch {}
      return
    }
    // A screen scope's own frames, before anything a game listener hears.
    if (head.id != null && this.scopeRequests.has(head.id)) {
      this.scopeAnswered(head.id, raw)
      return
    }
    if (head.type === 'changed') {
      this.scopeChanged(raw)
      return
    }
    if (head.type === 'resync') {
      const held = this.screen
      if (held == null) return
      held.id = undefined
      held.listener({ type: 'resync' })
      if (this.open && this.scopeAsked()) this.requestScope(held)
      return
    }
    if (head.type === 'change') {
      const change = changeOf(raw)
      if (change != null) this.emit(change.gameId, change)
      return
    }
    if (head.type === 'subscribed' && head.id != null) {
      const gameId = this.requests.get(head.id)
      this.requests.delete(head.id)
      if (gameId == null) return
      this.stopRetry(gameId)
      this.emit(gameId, { type: 'subscribed', gameId })
      return
    }
    if (head.type !== 'error') return
    let error: ReturnType<typeof asErrorReply>
    try {
      error = asErrorReply(raw)
    } catch {
      return
    }
    // A refused typing hint is chat's, never every game's.
    const typedIn =
      error.conversationId ??
      (error.id == null ? undefined : this.typing.get(error.id))
    if (typedIn != null) {
      if (error.id != null) this.typing.delete(error.id)
      this.emitChat({
        type: 'error',
        conversationId: typedIn,
        code: error.code,
        message: error.message
      })
      return
    }
    const gameId =
      error.gameId ??
      (error.id == null ? undefined : this.requests.get(error.id))
    const asked = error.id == null ? undefined : this.requests.get(error.id)
    if (error.id != null) this.requests.delete(error.id)
    if (error.reason === 'updateRequired') {
      if (asked != null) this.updateRequired(asked)
      return
    }
    if (error.code === 'internal' && asked != null) this.retryLater(asked)
    const games = gameId == null ? [...this.listeners.keys()] : [gameId]
    for (const game of games)
      this.emit(game, {
        type: 'error',
        gameId: game,
        code: error.code,
        message: error.message
      })
  }

  /** The server refused a game to this app: it is not asked for again. */
  private updateRequired(gameId: string): void {
    if (!this.listeners.has(gameId) || this.refused.has(gameId)) return
    this.refused.add(gameId)
    this.stopRetry(gameId)
    this.emit(gameId, { type: 'updateRequired', gameId })
    for (const listener of [...this.updateListeners]) listener()
  }

  /** The answer to a topic subscribe: held, or refused by an older server. */
  private topicAnswered(id: string, raw: unknown): void {
    const topic = this.topicRequests.get(id)
    this.topicRequests.delete(id)
    if (topic == null) return
    const held = this.topics.get(topic)
    const type = (raw as { type?: unknown }).type
    // Let go while it was being asked for: the server holds it now.
    if (held == null) {
      if (type === 'subscribed' && this.open)
        this.send({ type: 'unsubscribe', topic, id: `c${this.nextId++}` })
      return
    }
    if (held.id !== id) return
    held.id = undefined
    if (type === 'subscribed') {
      const event: UserTopicEvent = {
        type: 'subscribed',
        afterGap: this.openedAfterGap
      }
      for (const listener of [...held.listeners]) listener(event)
      return
    }
    if (type !== 'error') return
    let error: ReturnType<typeof asErrorReply>
    try {
      error = asErrorReply(raw)
    } catch {
      return
    }
    // A server older than protocol 6 reads no topic frame.
    if (error.code === 'malformed' || error.reason === 'updateRequired') {
      held.unsupported = true
      for (const listener of [...held.listeners])
        listener({ type: 'unsupported' })
    }
    // Its own failure: asked again on the next connection.
  }

  /** The answer to a scope request: only the held scope's subscribe counts. */
  private scopeAnswered(id: string, raw: unknown): void {
    this.scopeRequests.delete(id)
    const held = this.screen
    if (held?.id !== id) return
    let event: ScreenScopeEvent
    let refused = false
    if ((raw as { type?: unknown }).type === 'error') {
      let error: ReturnType<typeof asErrorReply>
      try {
        error = asErrorReply(raw)
      } catch {
        return
      }
      event = { type: 'error', code: error.code, message: error.message }
      refused = error.reason === 'updateRequired'
    } else if ((raw as { type?: unknown }).type === 'subscribed')
      event = { type: 'subscribed' }
    else return
    if (event.type === 'error') held.id = undefined
    if (refused) {
      this.scopeRefused = true
      for (const listener of [...this.updateListeners]) listener()
    }
    held.listener(event)
    if (refused) this.closeIfIdle()
  }

  private scopeChanged(raw: unknown): void {
    let changed: ReturnType<typeof asScopeChanged>
    try {
      changed = asScopeChanged(raw)
    } catch {
      return
    }
    const scope = this.screen?.scope
    if (scope?.scope !== changed.scope) return
    if (scope.scope === 'event' && scope.gameId !== changed.gameId) return
    if (scope.scope === 'team' && scope.teamId !== changed.teamId) return
    if (scope.scope === 'group' && scope.id !== changed.groupId) return
    this.screen?.listener({
      type: 'changed',
      ...(changed.gameId != null ? { gameId: changed.gameId } : {}),
      ...(changed.byPost === true ? { byPost: true } : {}),
      ...(changed.ofGames === true ? { ofGames: true } : {})
    })
  }

  /**
   * Asks again for a game the server failed to subscribe, after the next
   * delay, unless it is no longer wanted or another subscribe is already out.
   */
  private retryLater(gameId: string): void {
    if (!this.listeners.has(gameId)) return
    for (const game of this.requests.values()) if (game === gameId) return
    const retry = this.retries.get(gameId) ?? { attempt: 0, timer: undefined }
    if (retry.timer != null) return
    const delay =
      RESUBSCRIBE_DELAYS_MS[
        Math.min(retry.attempt, RESUBSCRIBE_DELAYS_MS.length - 1)
      ]
    retry.attempt++
    retry.timer = this.setTimer(() => {
      retry.timer = undefined
      if (this.open && this.listeners.has(gameId))
        this.request('subscribe', gameId)
    }, delay)
    this.retries.set(gameId, retry)
  }

  private stopRetry(gameId: string): void {
    const retry = this.retries.get(gameId)
    if (retry == null) return
    if (retry.timer != null) this.clearTimer(retry.timer)
    this.retries.delete(gameId)
  }

  private stopRetries(): void {
    for (const gameId of [...this.retries.keys()]) this.stopRetry(gameId)
  }

  private emitChat(event: ChatSocketEvent): void {
    for (const listener of [...this.chatListeners]) listener(event)
  }

  private emit(gameId: string, event: GameSocketEvent): void {
    const set = this.listeners.get(gameId)
    if (set == null) return
    for (const listener of [...set]) listener(event)
  }
}
