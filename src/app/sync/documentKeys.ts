import { wordsOf } from '../../common/search/match'

/**
 * The documents the phone keeps, one per GET it can show without a signal,
 * and the key each is stored under.
 *
 * The reads below keep the short keys they always had, which the outbox and
 * the screens read by name. Every other GET is kept under its path and
 * query, except the denylist (`networkOnly`), which stays a network read. A
 * schedule read (`scheduleReads.ts`) is not a document at all: its games are
 * kept as one set, and `CachingClient` routes it there first.
 */
export const HOME_LISTS = 'home.lists'
export const HOME_TEAMS = 'home.teams'
export const HOME_DIVISIONS = 'home.divisions'
export const HOME_GROUPS = 'home.groups'
export const HOME_FOLLOWS = 'home.follows'
export const HOME_GUARDED = 'home.guarded'
export const HOME_RECENT = 'home.recent'
export const ME_ROLES = 'me.roles'
/** This person's age band: kept, so chat opens for them offline as online. */
export const ME_AGE = 'me.age'
/**
 * The schedule lists an older build kept as documents. The store's upgrade
 * reads them once into the schedule set; nothing writes them now.
 */
export const GAMES_UPCOMING = 'games.upcoming'
export const GAMES_PAST = 'games.past'
export const GAMES_ALL = 'games.all'
export const GAMES_UPCOMING_PAGE = 'games.upcoming.page'
export const GAMES_PAST_PAGE = 'games.past.page'
export const GAMES_ALL_PAGE = 'games.all.page'
export const GAMES_VIDEOS_PAGE = 'games.videos.page'

export const rosterKey = (teamId: string): string => `roster.${teamId}`
export const fullRosterKey = (teamId: string): string => `roster.full.${teamId}`
export const lineupsKey = (gameId: string): string => `lineups.${gameId}`
export const gameKey = (gameId: string): string => `game.${gameId}`
export const eventsKey = (gameId: string): string => `events.${gameId}`
/** The rules a game is played under, kept under the path they are read from. */
export const gameRulesKey = (gameId: string): string =>
  `/games/${encodeURIComponent(gameId)}/rules`
export const defaultLineupKey = (teamId: string): string =>
  `defaultLineup.${teamId}`
/**
 * The people Add Existing Player has found for a team, gathered from every
 * search's answer, so the scoring screen lists them at once and offline.
 * Each keeps, as `matched`, the words of every search that found him.
 */
export const candidatesKey = (teamId: string): string => `candidates.${teamId}`

/** How many found people a team's candidates document keeps. */
export const CANDIDATES_KEPT = 500

/**
 * The teams the schedule has listed as placeholder opponents (not on
 * TeamStation), newest first: their rosters and default lineups answer no
 * one, so the phone never has them, and with no signal a read of one is
 * answered at once. Every read-ahead adds the ones its games list.
 */
export const PLACEHOLDER_TEAMS = 'placeholder.teams'

/** How many placeholder teams that document keeps. */
export const PLACEHOLDERS_KEPT = 500

/** The games the phone keeps to score with no signal (`OfflineScoringSet`). */
export const OFFLINE_SET = 'offline.set'

/** The team a search of `GET /users?forTeam=` is for, or none. */
export function candidatesTeamOf(path: string): string | undefined {
  if (!path.startsWith('/users?')) return undefined
  const team = new URLSearchParams(path.slice('/users?'.length)).get('forTeam')
  return team == null || team === '' ? undefined : team
}

/** A search's words, as the phone compares them with names. */
export function searchWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word !== '')
}

/**
 * The words of `query` that found a person, by the folded words the server
 * says did (`found`): each typed word all of whose folded parts it lists.
 * Add Existing Player's search keeps only somebody every typed word finds,
 * so it lists every word typed. An answer from before that rule kept anybody
 * one word found and may list fewer: a person "john smith" found by "smith"
 * alone is kept by "smith" alone.
 */
export function foundWords(query: string, found: readonly string[]): string[] {
  return searchWords(query).filter(word => {
    const parts = wordsOf(word)
    return parts.length > 0 && parts.every(part => found.includes(part))
  })
}

/**
 * What a search of `GET /users?forTeam=` asked (`q`), empty without one.
 * Each row of its answer lists the folded words of it that found him
 * (`matched`), which may be a name the person's short name leaves out.
 */
export function candidatesQueryOf(path: string): string {
  if (!path.startsWith('/users?')) return ''
  return new URLSearchParams(path.slice('/users?'.length)).get('q') ?? ''
}

/** Requests with no id in them, by path and query exactly as sent. */
const FIXED: Record<string, string> = {
  '/me/home': HOME_LISTS,
  '/teams': HOME_TEAMS,
  '/divisions': HOME_DIVISIONS,
  '/me/groups': HOME_GROUPS,
  '/me/follows': HOME_FOLLOWS,
  '/users?guardedBy=me': HOME_GUARDED,
  '/events?played=1&limit=1': HOME_RECENT,
  '/me/roles': ME_ROLES,
  '/me/account/age': ME_AGE
}

/** Requests naming one team or game: the pattern, and the key of its id. */
const BY_ID: Array<[RegExp, (id: string) => string]> = [
  [/^\/teams\/([^/?]+)\/roster$/, rosterKey],
  [/^\/teams\/([^/?]+)\/roster\?includeFullNames=true$/, fullRosterKey],
  [/^\/teams\/([^/?]+)\/default-lineup$/, defaultLineupKey],
  [/^\/games\/([^/?]+)$/, gameKey],
  [/^\/games\/([^/?]+)\/lineups$/, lineupsKey],
  [/^\/games\/([^/?]+)\/events$/, eventsKey]
]

/**
 * GETs that are never stored, by path without the query: a session, a
 * clock, a stream or its address, a one-shot answer, and chat's own sync
 * state. Every other path with a query is stored, and the store keeps only
 * the newest of one path's (`QUERY_DOCUMENTS_KEPT` in `cacheStore.ts`).
 */
const NETWORK_ONLY: RegExp[] = [
  // A private league registration requires the reader's current administrative role.
  /^\/leagues\/[^/]+\/player-registrations\/[^/]+\/?$/i,
  // A season's players, and one assessment or draft with all under it, name
  // children on no team, some with their ratings, to whoever may read them at
  // that moment: a phone would go on naming them once its person no longer
  // may. The lists of assessments and drafts name no player, and are kept.
  /^\/seasons\/[^/]+\/players\/?$/i,
  /^\/leagues\/[^/]+\/(assessments|drafts)\/[^/]+(\/|$)/i,
  // A conversation can include private registration dates in cards, pasted text and replies.
  /^\/me\/tess\/?$/i,
  // A stored session answer would sign the phone in as whoever was stored.
  /^\/auth(\/|$)/,
  /^\/(health|time)$/,
  // A stored live list would offer a stream the phone cannot play.
  /^\/live(\/|$)/,
  /^\/me\/(builds|api-keys)(\/|$)/,
  // Which games to keep is asked anew; the games themselves are stored.
  /^\/me\/offline-scoring$/,
  // The address expires, and the stream does not play offline.
  /^\/videos\/[^/]+\/(playback|wall-timeline)$/,
  /^\/games\/[^/]+\/scoreboard-timeline$/,
  /^\/games\/[^/]+\/(live-streams|stream-access)(\/|$)/,
  // One-shot reads: an approval or an invite code is answered once, for
  // the moment it is asked, and a stored answer would offer a decision or a
  // code that is spent or expired.
  /^\/oauth(\/|$)/,
  /^\/join\/[^/]+(\/|$)/,
  // A place search carries its billing session, and a place's details end
  // it: neither means anything later.
  /^\/locations(\/|$)/,
  // A coaching plan's column for the inning in play is the coach's, read
  // only while that inning lasts: never kept on a scorer's phone.
  /^\/games\/[^/]+\/plans\/[^/]+\/innings\/[^/]+$/
]

/**
 * Chat's reads that are a screen: the conversation list and a conversation's
 * messages. Every other chat GET is the engine's keys and cursors, and a
 * stored page returned as fresh would skip messages.
 */
const CHAT_STORED = [
  /^\/chat\/conversations$/,
  /^\/chat\/conversations\/[^/]+\/messages$/
]

/** Whether a GET of `path` stays a network read, whatever it answers. */
export function networkOnly(path: string): boolean {
  const at = path.indexOf('?')
  const pathname = at < 0 ? path : path.slice(0, at)
  if (at >= 0 && /^\/users\/?$/i.test(pathname)) {
    const query = new URLSearchParams(path.slice(at + 1))
    // Whom a season, an assessment or a draft may add: again children on no
    // team, for the administrator who asks.
    if (
      [
        'registrationFirstName',
        'registrationLastName',
        'forSeason',
        'poolLeague'
      ].some(name => query.has(name))
    )
      return true
  }
  if (pathname === '/chat' || pathname.startsWith('/chat/'))
    return !CHAT_STORED.some(pattern => pattern.test(pathname))
  return NETWORK_ONLY.some(pattern => pattern.test(pathname))
}

/**
 * The document a GET of `path` fills: its short key, else the path itself,
 * or none for a read on the denylist.
 */
export function documentKeyOf(path: string): string | undefined {
  const fixed = FIXED[path]
  if (fixed != null) return fixed
  for (const [pattern, keyOf] of BY_ID) {
    const match = pattern.exec(path)
    if (match == null) continue
    try {
      return keyOf(decodeURIComponent(match[1]))
    } catch {
      // An id that is not valid percent-encoding names no document.
      return undefined
    }
  }
  return networkOnly(path) ? undefined : path
}

/**
 * Whether `raw`, the answer to a GET of `path`, is an event location's
 * outage answer (`mapUnavailable`). Google Places was down, so the answer is
 * shown but never stored. The point the phone kept stays only when it was
 * resolved from the text the outage names (`resolvedFrom`): otherwise the
 * event's address or venue changed since, or the kept point names none, and
 * it is forgotten, so a read with no signal shows no map rather than the old
 * place (`keepsPointThrough`).
 */
export function isProviderOutage(path: string, raw: unknown): boolean {
  return (
    /^\/events\/[^/?]+\/location$/.test(path) &&
    typeof raw === 'object' &&
    raw !== null &&
    (raw as { mapUnavailable?: unknown }).mapUnavailable === true
  )
}

/**
 * Whether the stored event location `body` stays through the outage answer
 * `outage`: both name the same text they were resolved from. A body that
 * cannot be read, or either side naming none, keeps nothing.
 */
export function keepsPointThrough(body: string, outage: unknown): boolean {
  const resolvedFrom = (raw: unknown): unknown =>
    typeof raw === 'object' && raw !== null
      ? (raw as { resolvedFrom?: unknown }).resolvedFrom
      : undefined
  let stored: unknown
  try {
    stored = JSON.parse(body)
  } catch {
    return false
  }
  const kept = resolvedFrom(stored)
  return typeof kept === 'string' && kept === resolvedFrom(outage)
}

/** A division's whole document (`/divisions/:id`), and its brief one. */
const DIVISION = /^\/divisions\/[^/?]+$/
const BRIEF = '?view=brief'

/** The whole document a division's brief one (`view=brief`) is a part of. */
export function wholeDivisionOf(key: string): string | undefined {
  if (!key.endsWith(BRIEF)) return undefined
  const whole = key.slice(0, -BRIEF.length)
  return DIVISION.test(whole) ? whole : undefined
}

/** The brief document that is a part of a division's whole one. */
export function briefDivisionOf(key: string): string | undefined {
  return DIVISION.test(key) ? `${key}${BRIEF}` : undefined
}

/** A team's whole document (`/teams/:id`). */
const TEAM = /^\/teams\/[^/?]+$/

/** The whole document a team's brief one is a part of. */
function wholeTeamOf(key: string): string | undefined {
  if (!key.endsWith(BRIEF)) return undefined
  const whole = key.slice(0, -BRIEF.length)
  return TEAM.test(whole) ? whole : undefined
}

/** The other document of a division or a team, whole or brief. */
export function otherDocumentOf(key: string): string | undefined {
  return (
    wholeDivisionOf(key) ??
    briefDivisionOf(key) ??
    wholeTeamOf(key) ??
    (TEAM.test(key) ? `${key}${BRIEF}` : undefined)
  )
}

/**
 * The document that stands in for `key` when it is missing offline: a team's
 * plain roster for its full-name one, whose full names are only ever stored
 * for a team the person manages; and a division's or a team's whole document
 * for its brief one, which holds the same.
 */
export function fallbackKeyOf(key: string): string | undefined {
  const prefix = 'roster.full.'
  return key.startsWith(prefix)
    ? rosterKey(key.slice(prefix.length))
    : (wholeDivisionOf(key) ?? wholeTeamOf(key))
}
