import { isSeasonId } from '../../common/seasons'
import { safeNext } from '../../common/signInReturn'
import { isTvServerOrigin } from '../../common/tvLogin'
import { isAroundGame } from '../../common/umpireSchedule'
import { asUserId, userIdOfGumbo } from '../../common/userId'
import { chatBenchPath } from '../dev/chatBenchPath'

export { safeNext } from '../../common/signInReturn'
/**
 * Every screen has an address.
 *
 * The app was one URL: opening a game changed nothing you could copy, a
 * reload lost your place, and the browser's Back button left the app
 * altogether. The rule now is that **anything somebody could want to link to
 * is on the URL** — which screen, which tab, which filter, which video and
 * where in it — and nothing else is stored anywhere at all.
 *
 * Parsing and building live together so they cannot drift: a route that can be
 * read but not written is a Back button that goes somewhere else.
 */

export type When = 'upcoming' | 'past' | 'all'
type GroupKind = 'league' | 'division' | 'team'
interface GroupRef {
  kind: GroupKind
  id: string
}
interface SettingsContext {
  teamReturn?: { id: string; address: 'team' | 'group'; tab?: string }
}
export interface UmpireScheduleRoute {
  name: 'umpireSchedule'
  id: string
  pill?: 'schedule' | 'leaderboard'
  view?: 'umpire' | 'league'
  priorDivisions?: 'true'
  levels?: string
  days?: string
  from?: string
  to?: string
  /** The zone a saved filter's days and times are read in; else the device's. */
  timezone?: string
  /**
   * The person chose no filter here, so their saved filter is not put back
   * over it when the schedule is drawn again from this route.
   */
  filter?: 'none'
  /**
   * The schedule's sort for this visit, its keys joined by commas (`none` for
   * the empty sort); else the league default. Read leniently by the screen.
   */
  sort?: string
  /**
   * The game the schedule opens on, as a notice names it; the next game when
   * it is not listed. Kept until the reader moves the page.
   */
  game?: string
}
export const USER_MANAGEMENT_TABS = ['logins', 'sessions', 'users'] as const
export type UserManagementTab = (typeof USER_MANAGEMENT_TABS)[number]
export type CreationRoute =
  | {
      name:
        | 'leagueUmpires'
        | 'umpireNoteTypes'
        | 'umpireTypes'
        | 'umpireLevels'
        | 'umpireRequirements'
        | 'umpireNotifications'
        /** A league's Sponsor features screens, for its id. */
        | 'sponsorFeatures'
        | 'sponsorLogos'
        | 'sponsorReels'
        | 'sponsorEventStream'
      id: string
    }
  | { name: 'umpireRequirementEdit'; id: string; divisionIds: string[] }
  | UmpireScheduleRoute
  | ({
      name: 'groupAddPeople'
      kind: GroupKind
      id: string
      /** Opens with this role checked: Add Admin's. */
      role?: 'admin'
    } & SettingsContext)
  | ({ name: 'groupInvites'; kind: GroupKind; id: string } & SettingsContext)
  /** Team settings' Create Player. */
  | ({ name: 'teamCreatePlayer'; kind: 'team'; id: string } & SettingsContext)
  /** Team settings' Add Player: an existing player onto the roster. */
  | ({ name: 'teamAddPlayer'; kind: 'team'; id: string } & SettingsContext)
  | ({
      name: 'groupLocation'
      kind: 'team' | 'league'
      id: string
    } & SettingsContext)
  /** A division's or a team's Playing Time Rules, set from its settings. */
  | { name: 'playingTimeRules'; kind: 'division' | 'team'; id: string }
  /** A league's, season's, division's or team's Game Rules, set from its settings. */
  | {
      name: 'gameRules'
      kind: 'league' | 'season' | 'division' | 'team'
      id: string
    }
  | { name: 'nodeAdministration' }
  /** Node administration's User Management, on one of its tabs. */
  | { name: 'userManagement'; tab?: UserManagementTab }
  /** Another person's Account page, as a node administrator changes it. */
  | { name: 'adminAccount'; userId: string }
  | {
      name: 'createGame'
      kind: 'team' | 'division'
      id: string
      gameId?: string
    }
  | { name: 'gameSettings'; gameId: string }
  | { name: 'promoteExternal'; id: string }
  /** With `follow`, each result can be followed from the list. */
  | { name: 'discover'; kind?: GroupKind; follow?: boolean }
  | { name: 'group'; kind: GroupKind; id: string; tab?: string; when?: When }
  | {
      name: 'groupSettings'
      kind: GroupKind
      id: string
      teamReturn?: { id: string; address: 'team' | 'group'; tab?: string }
    }
  | {
      name: 'createGroup'
      kind: GroupKind
      parent?: GroupRef
      custodian?: GroupRef
      /** A division made in this season of its league `parent`. */
      seasonId?: string
    }
  | {
      name: 'groupLink'
      kind: GroupKind
      id: string
      targetKind: GroupKind
      relationship: 'parent' | 'participation'
      direction: 'children' | 'parents'
      /** The league season a division linked into the league joins. */
      seasonId?: string
    }
  /** A league's season (`szn_`): its divisions, in order. */
  | { name: 'season'; seasonId: string }
  /** A season's name, dates and delete. */
  | { name: 'seasonSettings'; seasonId: string }
  /** Everybody in a season, for its league's administrators. */
  | { name: 'seasonPlayers'; seasonId: string }
  /** A new season of the league. */
  | { name: 'createSeason'; leagueId: string }
  | { name: 'notifications' }
  | { name: 'notification'; id: string }
  | {
      name: 'leagueAssessments'
      leagueId: string
      /** A list's season; a record is read for its own. */
      seasonId?: string
      recordId?: string
      page?:
        | 'overview'
        | 'entry'
        | 'results'
        | 'rubric'
        | 'players'
        | 'assessors'
        /** The Add players and Add assessors screens: `players/add`. */
        | 'playersAdd'
        | 'assessorsAdd'
        /** Add players from the season: `players/season`. */
        | 'playersSeason'
    }
  /** A season's drafts, or one of them, as `leagueAssessments` has it. */
  | {
      name: 'leagueDrafts'
      leagueId: string
      seasonId?: string
      recordId?: string
    }
  /** A league's Auto-Scheduler, and its Field Manager. */
  /** On one of its seasons, or with none named the league's current one. */
  | { name: 'autoScheduler'; leagueId: string; seasonId?: string }
  | ({ name: 'fieldManager'; leagueId: string } & RunContext)
  /** The leagues a league's next schedule takes in, found and added. */
  | { name: 'schedulerLeagues'; leagueId: string; runSeasonId?: string }
  /** The season of `seasonLeagueId`, a league the schedule takes in. */
  | {
      name: 'schedulerSeasons'
      leagueId: string
      seasonLeagueId: string
      runSeasonId?: string
    }
  /** The divisions of the leagues it takes in, grouped to play each other. */
  | { name: 'schedulerGroups'; leagueId: string; runSeasonId?: string }
  /**
   * A league's field priorities, for its games or its practices, from the
   * Auto-Scheduler of `leagueId`.
   */
  | {
      name: 'schedulerRanks'
      leagueId: string
      rankLeagueId: string
      kind: 'games' | 'practices'
      runSeasonId?: string
    }
  /** One division of a league's next schedule. */
  | ({
      name: 'divisionPractices'
      leagueId: string
      divisionId: string
    } & RunContext)
  | ({
      name: 'scheduleDivision'
      leagueId: string
      divisionId: string
    } & RunContext)
  /** A preview of a league's schedule. */
  | {
      name: 'practicePreview'
      leagueId: string
      previewId: string
      runSeasonId?: string
    }
  | {
      name: 'schedulePreview'
      leagueId: string
      previewId: string
      runSeasonId?: string
    }
  /** A venue in the registry, or a Google place not yet in it. */
  | {
      name: 'venue'
      venueId: string
      leagueId?: string
      /**
       * The Google place its screen was opened as, before a use or a claim
       * registered it: the same screen, under the venue's own address, which
       * never says this.
       */
      openedAs?: string
    }
  | { name: 'venuePlace'; placeId: string; leagueId?: string }
  | { name: 'venueField'; venueId: string; fieldId: string; leagueId?: string }
  /** One league's times for a field: its own screen, opened from the field's list. */
  | {
      name: 'leagueFieldTimes'
      venueId: string
      fieldId: string
      leagueId: string
    }

export function isCreationRoute(route: {
  name: string
}): route is CreationRoute {
  return [
    'leagueUmpires',
    'umpireNoteTypes',
    'umpireTypes',
    'umpireLevels',
    'umpireRequirements',
    'umpireRequirementEdit',
    'umpireNotifications',
    'umpireSchedule',
    'sponsorFeatures',
    'sponsorLogos',
    'sponsorReels',
    'sponsorEventStream',
    'nodeAdministration',
    'userManagement',
    'adminAccount',
    'discover',
    'group',
    'groupSettings',
    'groupLocation',
    'playingTimeRules',
    'gameRules',
    'groupAddPeople',
    'groupInvites',
    'teamCreatePlayer',
    'teamAddPlayer',
    'createGroup',
    'groupLink',
    'season',
    'seasonSettings',
    'seasonPlayers',
    'createSeason',
    'notifications',
    'notification',
    'promoteExternal',
    'createGame',
    'gameSettings',
    'leagueAssessments',
    'leagueDrafts',
    'autoScheduler',
    'fieldManager',
    'schedulerLeagues',
    'schedulerSeasons',
    'schedulerGroups',
    'schedulerRanks',
    'divisionPractices',
    'scheduleDivision',
    'practicePreview',
    'schedulePreview',
    'venue',
    'venuePlace',
    'venueField',
    'leagueFieldTimes'
  ].includes(route.name)
}
function groupKind(value: string | null | undefined): value is GroupKind {
  return value === 'league' || value === 'division' || value === 'team'
}
/** A record's id in its address, or a list's season. */
function programSuffix(route: {
  recordId?: string
  seasonId?: string
}): string {
  if (route.recordId != null) return '/' + encodeURIComponent(route.recordId)
  return route.seasonId == null
    ? ''
    : '?season=' + encodeURIComponent(route.seasonId)
}

/**
 * The run a screen of the Auto-Scheduler was opened from, for its address and
 * what is under it. `leagueId` is the league the screen acts for;
 * `runLeagueId` is the league whose Auto-Scheduler it is, when that is
 * another one; `runSeasonId` is that league's season.
 */
export interface RunContext {
  runLeagueId?: string
  runSeasonId?: string
}

export type Route =
  | CreationRoute
  | { name: 'home' }
  | { name: 'oauthApprove'; uid: string }
  | { name: 'oauthNative'; handle: string }
  | { name: 'scoreGame'; gameId: string }
  | { name: 'scoreOptions'; gameId: string }
  /**
   * Coach Game: a coach's or assistant's own team in a game, its box score,
   * roster, lineup, defence and plan, which they save for it.
   */
  | { name: 'coachGame'; gameId: string; teamId: string }
  /** The game replayed in 3D, or followed live while it is scored. */
  | { name: 'gameReplay'; gameId: string }
  /**
   * DJ Game: both teams' batters and their walk-up songs, on a phone. The
   * web has no music to play, and shows the game instead.
   */
  | { name: 'djGame'; gameId: string }
  /**
   * The override dashboard of a game's scoreboard, for the people who run
   * the game.
   */
  | { name: 'scoreboardOverride'; gameId: string }
  | { name: 'videos'; when: When }
  | { name: 'schedule'; when: When }
  /** Practice Scoring: the two teams chosen, then the game between them. */
  | { name: 'practiceSetup' }
  /**
   * The practice game itself, which only this device's memory holds: with
   * none there, as after a reload, its address opens the setup screen.
   */
  | { name: 'practiceGame' }
  | { name: 'account' }
  | { name: 'teamStationTv'; token?: string; server?: string }
  /** Create API key, from Account. */
  | { name: 'apiKeyNew' }
  | { name: 'team'; teamId: string; tab?: string }
  /**
   * One player, and what their Stats and Videos tabs are narrowed to.
   *
   * The filters are on the address like everything else, so a parent can send
   * somebody a link to one child's spring rather than to a career total. Each
   * tab has its own, written only beside that tab: `division`/`team`/`year`
   * beside `tab=stats`, `vdivision`/`vteam`/`vyear` on Videos, the tab a bare
   * address opens on.
   *
   * `onTeam` is something else: the team the page was opened for — the roster
   * row or the box-score side that was tapped. It is on every tab, the filters
   * never change it, and it is what the Walk-up tab edits the player on, so
   * `walkup` is only a tab at all beside it. Settings edits that team's jersey
   * and positions beside it, and how they bat and throw without it; Teams
   * reads the same either way.
   */
  | {
      name: 'player'
      userId: string
      tab?: 'videos' | 'stats' | 'teams' | 'settings' | 'walkup'
      divisionId?: string
      teamId?: string
      year?: number
      videoDivisionId?: string
      videoTeamId?: string
      videoYear?: number
      onTeam?: string
    }
  | { name: 'division'; divisionId: string; tab?: string; when?: When }
  | { name: 'league'; leagueId: string }
  /**
   * Somebody on a team's, division's or league's people list, as that level
   * sees them: `/teams/:id/people/:userId` and the same for a division or a
   * league.
   */
  | {
      name: 'person'
      kind: 'league' | 'division' | 'team'
      id: string
      userId: string
    }
  | {
      name: 'game'
      gameId: string
      tab?: 'recap' | 'info' | 'boxScore' | 'watch' | 'plays' | 'score'
      videoId?: string
      /** Seconds into the video. The link somebody pastes into a group chat. */
      at?: number
      /**
       * The angles showing at once, in the order they are laid out.
       *
       * On the game's own address rather than a route of its own: the
       * multi-camera view is a state of the game screen, because this app
       * renders only the top of its stack and a separate route would unmount
       * the screen — and its player — on the way in. The order is the layout,
       * so a dragged arrangement is a link somebody can send.
       */
      angles?: string[]
      /** Which angle is heard. */
      audio?: string
      /** Which angle fills the picture. */
      zoom?: string
    }
  | { name: 'signIn'; next?: string }
  /**
   * An invite link, `/i/<code>`.
   *
   * The address PeerTube's invite links already use, kept exactly: the codes
   * on this site were handed out as `tube.gamestation.co/i/demo2026` and are
   * in mailboxes and team sheets that nobody can edit. A screen at the same
   * path is the only way those keep working: the old host now sends every
   * path to the same one on `app.teamstation.app`.
   */
  | { name: 'join'; code: string }
  /**
   * The link from the sign-in e-mail.
   *
   * Loading it does nothing on its own: the page comes up and the app spends
   * the token once it is running, which is what keeps a mail scanner — which
   * follows links and runs no scripts — from burning a sign-in before it is
   * read.
   *
   * `server` is the origin of the server that issued it, which a link mailed
   * to an app's own link host names: the app spends it only against that
   * server. Absent on the web, where the link is the server's own.
   */
  | { name: 'signInLink'; token: string; server?: string }
  | { name: 'chatBench' }
  /** Chat devices: this device's enrolment, the others, and link requests. */
  | { name: 'chatDevices' }
  /** Linking this device to the user's chat keys, or resetting them. */
  | { name: 'chatLink' }
  /** The Chat tab: every chat the person is in. */
  | { name: 'chat' }
  /** Starting a direct message. */
  | { name: 'chatNew' }
  /** One chat. Its id carries the `cnv_` prefix, so no chat is `new`. */
  | { name: 'conversation'; conversationId: string }
  /** A chat's members, safety numbers and approvals. */
  | { name: 'chatMembers'; conversationId: string }
  | { name: 'chatInfo'; conversationId: string }
  /** Reported chat messages, for site administrators. */
  | { name: 'chatReports' }

/** A sign-in link's route, with the issuing server only when the link names one. */
function signInLinkRoute(token: string, server: string | null): Route {
  return server == null || server === ''
    ? { name: 'signInLink', token }
    : { name: 'signInLink', token, server }
}

const WHENS = new Set<string>(['upcoming', 'past', 'all'])

function whenOf(raw: string | null, fallback: When): When {
  return raw != null && WHENS.has(raw) ? (raw as When) : fallback
}

/** A filter's year, or nothing for anything that is not one. */
function yearOf(raw: string | null): number | undefined {
  const year = Number(raw)
  return Number.isInteger(year) && year > 1900 ? year : undefined
}

/** Only the fields that are set, so a bare address reads back bare. */
function present<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as Partial<T>
}

/**
 * `/teams/:id/people/:userId`, a person's profile from that team (or division,
 * or league). The page that used to be at `/teams/:id/manage` is gone: its
 * address opens the group's Settings, where adding people now is. Anything
 * else under a group opens the group.
 */
function personId(raw: string | undefined): string | undefined {
  try {
    if (raw != null && /^[1-9][0-9]*$/.test(raw))
      return userIdOfGumbo(Number(raw))
    return asUserId(raw)
  } catch {
    return undefined
  }
}

function peopleRoute(
  kind: 'league' | 'division' | 'team',
  id: string,
  parts: string[]
): Route {
  if (parts[2] === 'people') {
    const userId = personId(parts[3])
    return userId == null
      ? { name: 'home' }
      : { name: 'person', kind, id, userId }
  }
  if (parts[2] === 'manage') return { name: 'groupSettings', kind, id }
  if (kind === 'team') return { name: 'team', teamId: id }
  if (kind === 'division') return { name: 'division', divisionId: id }
  return { name: 'league', leagueId: id }
}

/** Public venue links carry a league only when opened in a league’s scheduler. */
export function venueLeagueContext(leagueId?: string | null): {
  leagueId?: string
} {
  return leagueId == null || leagueId === '' ? {} : { leagueId }
}

/**
 * The paths 1.x wrote for what is now a division, and their 2.0 spelling. A
 * `/seasons/` path counts only when its id is a division's (`sea_`); a
 * league's season (`szn_`) is a 2.0 address, as is a scheduler's `/seasons/`
 * path with a league's id, Choose season. So is `/create/season` with a
 * `league` pair, which only Create Season writes (`legacyDivisionPath`).
 */
const LEGACY_DIVISION_PATHS: Array<[RegExp, string]> = [
  [/^\/seasons\/(?=sea_)/, '/divisions/'],
  [/^\/groups\/season(?=\/|$)/, '/groups/division'],
  [/^(\/groups\/league\/[^/]+\/scheduler\/)seasons(?=\/sea_)/, '$1divisions'],
  [/^\/create\/season(?=\/|$)/, '/create/division']
]
const KIND_VALUES = new Map([['season', 'division']])
/**
 * The query names 1.x wrote on each page, by the page's 2.0 path: keys renamed
 * with their values kept, values that named the group kind, and the umpire
 * schedule's sort keys.
 */
const LEGACY_DIVISION_QUERIES: Array<{
  path: RegExp
  keys?: Map<string, string>
  values?: Map<string, Map<string, string>>
  sort?: true
}> = [
  {
    path: /^\/create\/[^/]+\/?$/,
    values: new Map([
      ['parentKind', KIND_VALUES],
      ['custodianKind', KIND_VALUES]
    ])
  },
  { path: /^\/discover\/?$/, values: new Map([['kind', KIND_VALUES]]) },
  {
    path: /^\/groups\/[^/]+\/[^/]+\/link\/?$/,
    values: new Map([['target', KIND_VALUES]])
  },
  {
    path: /^\/groups\/league\/[^/]+\/umpire-requirements\/edit\/?$/,
    keys: new Map([['seasons', 'divisions']])
  },
  {
    path: /^\/players\/[^/]+\/?$/,
    keys: new Map([
      ['season', 'division'],
      ['vseason', 'vdivision']
    ])
  },
  {
    path: /^\/umpires\/[^/]+\/?$/,
    keys: new Map([['priorSeasons', 'priorDivisions']]),
    sort: true
  }
]
const LEGACY_SORT_KEYS = new Map([
  ['season', 'division'],
  ['seasonPriority', 'divisionPriority']
])

/** An umpire sort's keys renamed, or undefined when none needed it. */
function legacySort(raw: string): string | undefined {
  let text: string
  try {
    text = decodeURIComponent(raw.replace(/\+/g, ' '))
  } catch {
    return undefined
  }
  const keys = text.split(',').map(key => {
    const down = key.startsWith('-') ? '-' : ''
    return (
      down +
      (LEGACY_SORT_KEYS.get(key.slice(down.length)) ?? key.slice(down.length))
    )
  })
  const sort = keys.join(',')
  return sort === text ? undefined : encodeURIComponent(sort)
}

/**
 * An address 1.x wrote for a season, as the division it names now:
 * `/seasons/sea_1/people/u1?tab=x#y` → `/divisions/sea_1/people/u1?tab=x#y`.
 *
 * Bookmarks, shared links, and the addresses an old Tess and the shipped
 * sitemap hand out still open the same screen. Only the names change: the
 * rest of the path, every other query pair as it was written, and the
 * fragment are kept. Anything else is returned as it came, and so is a
 * `/seasons/` path whose id is not a division's, which is not a route.
 */
export function legacyDivisionPath(pathWithQuery: string): string {
  if (!/season/i.test(pathWithQuery)) return pathWithQuery
  const hashAt = pathWithQuery.indexOf('#')
  const address = hashAt < 0 ? pathWithQuery : pathWithQuery.slice(0, hashAt)
  const fragment = hashAt < 0 ? '' : pathWithQuery.slice(hashAt)
  const queryAt = address.indexOf('?')
  let path = queryAt < 0 ? address : address.slice(0, queryAt)
  // Create Season's own address: a league's season, not a 1.x division.
  if (
    /^\/create\/season\/?$/.test(path) &&
    queryAt >= 0 &&
    (new URLSearchParams(address.slice(queryAt + 1)).get('league') ?? '') !== ''
  )
    return pathWithQuery
  for (const [pattern, replacement] of LEGACY_DIVISION_PATHS)
    path = path.replace(pattern, replacement)
  if (queryAt < 0) return path + fragment
  const query = address.slice(queryAt + 1)
  const rule = LEGACY_DIVISION_QUERIES.find(each => each.path.test(path))
  if (rule == null) return `${path}?${query}${fragment}`
  const pairs = query.split('&').map(pair => {
    const at = pair.indexOf('=')
    const key = at < 0 ? pair : pair.slice(0, at)
    const value = at < 0 ? undefined : pair.slice(at + 1)
    const renamed = rule.keys?.get(key)
    if (renamed != null) return value == null ? renamed : `${renamed}=${value}`
    if (value == null) return pair
    const kept = rule.values?.get(key)?.get(value)
    if (kept != null) return `${key}=${kept}`
    const sort =
      key === 'sort' && rule.sort === true ? legacySort(value) : undefined
    return sort == null ? pair : `${key}=${sort}`
  })
  return `${path}?${pairs.join('&')}${fragment}`
}

/** `path` and `search` with an old division address's names upgraded. */
function upgradedAddress(path: string, search: string): [string, string] {
  const asked =
    search === ''
      ? path
      : search.startsWith('?')
        ? path + search
        : `${path}?${search}`
  const address = legacyDivisionPath(asked)
  if (address === asked) return [path, search]
  const at = address.indexOf('?')
  return at < 0 ? [address, ''] : [address.slice(0, at), address.slice(at)]
}

/** `/games/g1?video=v1&t=734` → the game, the video, and where in it. */
export function parseRoute(askedPath: string, askedSearch = ''): Route {
  // A 1.x address for a division is read as the 2.0 one it names.
  const [path, search] = upgradedAddress(askedPath, askedSearch)
  if (path === '/node') return { name: 'nodeAdministration' }
  if (path === '/node/users') {
    const tab = new URLSearchParams(search).get('tab')
    return USER_MANAGEMENT_TABS.includes(tab as UserManagementTab) &&
      tab !== 'logins'
      ? { name: 'userManagement', tab: tab as UserManagementTab }
      : { name: 'userManagement' }
  }
  const account = /^\/node\/users\/([^/]+)\/account$/.exec(path)
  if (account != null) {
    const userId = personId(decodeURIComponent(account[1]))
    return userId == null
      ? { name: 'userManagement', tab: 'users' }
      : { name: 'adminAccount', userId }
  }
  const query = new URLSearchParams(search)
  const parts = path.split('/').filter(part => part !== '')
  if (parts.length === 0) return { name: 'home' }
  if (parts[0] === 'groups' && parts[1] === 'league' && parts[2] != null) {
    const id = decodeURIComponent(parts[2])
    if (parts[3] === 'umpires') return { name: 'leagueUmpires', id }
    if (parts[3] === 'umpire-note-types') return { name: 'umpireNoteTypes', id }
    if (parts[3] === 'umpire-types') return { name: 'umpireTypes', id }
    if (parts[3] === 'umpire-levels') return { name: 'umpireLevels', id }
    if (parts[3] === 'umpire-requirements')
      return parts[4] === 'edit'
        ? {
            name: 'umpireRequirementEdit',
            id,
            divisionIds: (query.get('divisions') ?? '')
              .split(',')
              .filter(Boolean)
          }
        : { name: 'umpireRequirements', id }
    if (parts[3] === 'umpire-notifications')
      return { name: 'umpireNotifications', id }
    if (parts[3] === 'sponsors' && (parts[4] ?? '') === '')
      return { name: 'sponsorFeatures', id }
    if (parts[3] === 'sponsors' && parts[4] === 'logos')
      return { name: 'sponsorLogos', id }
    if (parts[3] === 'sponsors' && parts[4] === 'reels')
      return { name: 'sponsorReels', id }
    if (parts[3] === 'sponsors' && parts[4] === 'event-stream')
      return { name: 'sponsorEventStream', id }
  }
  if (parts[0] === 'umpires') {
    const id = decodeURIComponent(parts[1] ?? '')
    return {
      name: 'umpireSchedule',
      id,
      pill: query.get('pill') === 'leaderboard' ? 'leaderboard' : 'schedule',
      view: query.get('view') === 'league' ? 'league' : 'umpire',
      ...(query.get('priorDivisions') === 'true'
        ? { priorDivisions: 'true' as const }
        : {}),
      ...(query.get('filter') === 'none' ? { filter: 'none' as const } : {}),
      ...Object.fromEntries(
        ['levels', 'days', 'from', 'to', 'timezone', 'sort'].flatMap(key =>
          query.has(key) ? [[key, query.get(key)!]] : []
        )
      ),
      // Only a game id: anything else opens on the next game, as `around`
      // would answer 400 for it.
      ...(isAroundGame(query.get('game') ?? '')
        ? { game: query.get('game')! }
        : {})
    }
  }

  const head = parts[0]
  const id = parts[1]
  switch (head) {
    case 'oauth':
      if (parts.length !== 3) return { name: 'home' }
      if (id === 'approve' && /^[A-Za-z0-9_-]{1,128}$/.test(parts[2]))
        return { name: 'oauthApprove', uid: parts[2] }
      if (id === 'native-approval' && /^[A-Za-z0-9_-]{43}$/.test(parts[2]))
        return { name: 'oauthNative', handle: parts[2] }
      return { name: 'home' }
    case 'discover': {
      const kind = query.get('kind')
      return {
        name: 'discover',
        ...(groupKind(kind) ? { kind } : {}),
        ...(query.get('follow') === '1' ? { follow: true } : {})
      }
    }
    case 'notifications':
      return id == null
        ? { name: 'notifications' }
        : { name: 'notification', id: decodeURIComponent(id) }
    case 'create': {
      const leagueId = query.get('league')
      if (id === 'season' && leagueId != null && leagueId !== '')
        return { name: 'createSeason', leagueId }
      if (!groupKind(id)) return { name: 'home' }
      const parentKind = query.get('parentKind')
      const parentId = query.get('parentId')
      const custodianKind = query.get('custodianKind')
      const custodianId = query.get('custodianId')
      const seasonId = query.get('seasonId')
      return {
        name: 'createGroup',
        kind: id,
        ...(groupKind(parentKind) && parentId != null
          ? { parent: { kind: parentKind, id: parentId } }
          : {}),
        ...(id === 'team' && groupKind(custodianKind) && custodianId != null
          ? { custodian: { kind: custodianKind, id: custodianId } }
          : {}),
        ...(id === 'division' && isSeasonId(seasonId) ? { seasonId } : {})
      }
    }
    case 'seasons': {
      // Only a league's season: `/seasons` alone, and any other id, is Home.
      const seasonId = id == null ? undefined : decodeURIComponent(id)
      if (!isSeasonId(seasonId)) return { name: 'home' }
      if (parts[2] === 'players') return { name: 'seasonPlayers', seasonId }
      if (parts[2] !== 'settings') return { name: 'season', seasonId }
      if (parts[3] === 'game-rules')
        return { name: 'gameRules', kind: 'season', id: seasonId }
      // `time-frame`, linked before its dates were a row there, is settings.
      return { name: 'seasonSettings', seasonId }
    }
    case 'groups': {
      if (!groupKind(id) || parts[2] == null) return { name: 'home' }
      const groupId = decodeURIComponent(parts[2])
      if (parts[3] === 'settings') {
        const teamId = query.get('teamId')
        const address = query.get('teamAddress')
        const tab = query.get('teamTab')
        const context: SettingsContext = {
          ...(id === 'team' &&
          teamId != null &&
          teamId !== '' &&
          (address === 'team' || address === 'group')
            ? {
                teamReturn: {
                  id: teamId,
                  address,
                  ...(tab == null ? {} : { tab })
                }
              }
            : {})
        }
        if (parts[4] === 'people')
          return {
            name: 'groupAddPeople',
            kind: id,
            id: groupId,
            ...context,
            ...(query.get('role') === 'admin' ? { role: 'admin' as const } : {})
          }
        if (parts[4] === 'invites')
          return { name: 'groupInvites', kind: id, id: groupId, ...context }
        if (parts[4] === 'create-player' && id === 'team')
          return { name: 'teamCreatePlayer', kind: id, id: groupId, ...context }
        if (parts[4] === 'add-player' && id === 'team')
          return { name: 'teamAddPlayer', kind: id, id: groupId, ...context }
        if (parts[4] === 'location' && id !== 'division')
          return { name: 'groupLocation', kind: id, id: groupId, ...context }
        if (parts[4] === 'playing-time' && id !== 'league')
          return { name: 'playingTimeRules', kind: id, id: groupId }
        if (parts[4] === 'game-rules')
          return { name: 'gameRules', kind: id, id: groupId }
        // An address with no page of its own opens the settings: a division's
        // `time-frame`, still linked by older apps, is a row there.
        return { name: 'groupSettings', kind: id, id: groupId, ...context }
      }
      if (
        id === 'league' &&
        (parts[3] === 'assessments' || parts[3] === 'drafts')
      ) {
        const recordId =
          parts[4] == null || parts[4] === ''
            ? undefined
            : decodeURIComponent(parts[4])
        if (recordId == null) {
          // A list is one season's: with none named, its league.
          const seasonId = query.get('season')
          return isSeasonId(seasonId)
            ? {
                name:
                  parts[3] === 'drafts' ? 'leagueDrafts' : 'leagueAssessments',
                leagueId: groupId,
                seasonId
              }
            : { name: 'group', kind: 'league', id: groupId }
        }
        if (parts[3] === 'drafts')
          return { name: 'leagueDrafts', leagueId: groupId, recordId }
        const page = parts[5]
        return {
          name: 'leagueAssessments',
          leagueId: groupId,
          recordId,
          ...((page === 'players' || page === 'assessors') && parts[6] === 'add'
            ? { page: page === 'players' ? 'playersAdd' : 'assessorsAdd' }
            : page === 'players' && parts[6] === 'season'
              ? { page: 'playersSeason' }
              : page === 'entry' ||
                  page === 'results' ||
                  page === 'rubric' ||
                  page === 'players' ||
                  page === 'assessors'
                ? { page }
                : {})
        }
      }
      if (parts[3] === 'scheduler' && id === 'league')
        return schedulerRoute(groupId, parts, query)
      if (parts[3] === 'invite-administrator' && id === 'team')
        return { name: 'promoteExternal', id: groupId }
      if (parts[3] === 'create-game' && id !== 'league')
        return {
          name: 'createGame',
          kind: id,
          id: groupId,
          ...(query.get('game') == null ? {} : { gameId: query.get('game')! })
        }
      if (parts[3] === 'link') {
        const targetKind = query.get('target')
        if (!groupKind(targetKind))
          return { name: 'group', kind: id, id: groupId }
        const seasonId = query.get('seasonId')
        return {
          name: 'groupLink',
          kind: id,
          id: groupId,
          targetKind,
          relationship:
            query.get('relationship') === 'participation'
              ? 'participation'
              : 'parent',
          direction:
            query.get('direction') === 'parents' ? 'parents' : 'children',
          ...(isSeasonId(seasonId) ? { seasonId } : {})
        }
      }
      return {
        name: 'group',
        kind: id,
        id: groupId,
        ...(query.get('tab') == null ? {} : { tab: query.get('tab')! }),
        ...(query.get('when') == null
          ? {}
          : { when: whenOf(query.get('when'), 'past') })
      }
    }
    case 'videos':
      return { name: 'videos', when: whenOf(query.get('when'), 'past') }
    case 'schedule':
      // Upcoming: a schedule is the question of what is still to come. An
      // address that names past or all still opens on that filter.
      return { name: 'schedule', when: whenOf(query.get('when'), 'upcoming') }
    case 'tv-login': {
      const token = query.get('token')
      const server = query.get('server')
      return token != null &&
        /^[A-Za-z0-9_-]{43}$/.test(token) &&
        query.getAll('token').length === 1 &&
        query.getAll('server').length <= 1 &&
        (server == null || isTvServerOrigin(server))
        ? {
            name: 'teamStationTv',
            token,
            ...(server == null ? {} : { server })
          }
        : { name: 'teamStationTv' }
    }
    case 'account':
      if (parts[1] === 'tv') return parseRoute('/tv-login', search)
      if (parts[1] === 'api-keys' && parts[2] === 'new' && parts.length === 3)
        return { name: 'apiKeyNew' }
      return { name: 'account' }
    case 'practice-scoring':
      return id === 'game' && parts.length === 2
        ? { name: 'practiceGame' }
        : { name: 'practiceSetup' }
    case 'sign-in':
      return { name: 'signIn', next: safeNext(query.get('next')) }
    case 'i':
      if (id == null) return { name: 'home' }
      return { name: 'join', code: id }
    case 'video-channels':
    case 'c':
      // PeerTube's longer form, `/c/invite/<code>`, which its own sign-in and
      // registration screens redirected through. Read, never written: one
      // address is enough to hand out.
      if (parts[1] !== 'invite' || parts[2] == null) return { name: 'home' }
      return { name: 'join', code: parts[2] }
    case 'signin-browser':
    case 'signin':
      if (id == null) return { name: 'signIn' }
      return signInLinkRoute(id, query.get('server'))
    case 'players': {
      const userId = personId(id)
      if (userId == null) return { name: 'home' }
      const onTeam = query.get('onTeam') ?? undefined
      const asked = query.get('tab')
      // Walk-up edits the player's song on the team the page was opened for,
      // so without one there is nothing for it to edit, and the page opens on
      // its first tab instead. Settings and Teams mean something either way.
      const tab =
        asked === 'stats' || asked === 'teams' || asked === 'settings'
          ? asked
          : asked === 'walkup' && onTeam != null
            ? asked
            : 'videos'
      const on = onTeam == null ? {} : { onTeam }
      if (tab === 'videos') {
        return {
          name: 'player',
          userId,
          ...present({
            videoDivisionId: query.get('vdivision') ?? undefined,
            videoTeamId: query.get('vteam') ?? undefined,
            videoYear: yearOf(query.get('vyear'))
          }),
          ...on
        }
      }
      if (tab !== 'stats') return { name: 'player', userId, tab, ...on }
      return {
        name: 'player',
        userId,
        tab,
        divisionId: query.get('division') ?? undefined,
        teamId: query.get('team') ?? undefined,
        year: yearOf(query.get('year')),
        ...on
      }
    }
    case 'teams':
      if (id == null) return { name: 'home' }
      if (parts[2] != null) return peopleRoute('team', id, parts)
      return { name: 'team', teamId: id, tab: query.get('tab') ?? undefined }
    case 'divisions':
      if (id == null) return { name: 'home' }
      if (parts[2] != null) return peopleRoute('division', id, parts)
      return {
        name: 'division',
        divisionId: id,
        tab: query.get('tab') ?? undefined,
        when:
          query.get('when') == null
            ? undefined
            : whenOf(query.get('when'), 'past')
      }
    case 'venues': {
      const context = venueLeagueContext(query.get('leagueId'))
      if (id == null) return { name: 'home' }
      if (id === 'place')
        return parts[2] == null
          ? { name: 'home' }
          : {
              name: 'venuePlace',
              placeId: decodeURIComponent(parts[2]),
              ...context
            }
      // A league's own times for a field, read ahead of the field it is on,
      // whose branch takes any longer address too.
      if (
        parts[2] === 'fields' &&
        parts[3] != null &&
        parts[4] === 'leagues' &&
        parts[5] != null
      )
        return {
          name: 'leagueFieldTimes',
          venueId: decodeURIComponent(id),
          fieldId: decodeURIComponent(parts[3]),
          leagueId: decodeURIComponent(parts[5])
        }
      if (parts[2] === 'fields' && parts[3] != null)
        return {
          name: 'venueField',
          venueId: decodeURIComponent(id),
          fieldId: decodeURIComponent(parts[3]),
          ...context
        }
      return { name: 'venue', venueId: decodeURIComponent(id), ...context }
    }
    case 'leagues':
      if (id == null) return { name: 'home' }
      if (parts[2] != null) return peopleRoute('league', id, parts)
      return { name: 'league', leagueId: id }
    case 'games': {
      if (id == null) return { name: 'home' }
      if (parts[2] === 'settings')
        return { name: 'gameSettings', gameId: decodeURIComponent(id) }
      if (parts[2] === 'score') return { name: 'scoreGame', gameId: id }
      if (parts[2] === 'replay') return { name: 'gameReplay', gameId: id }
      if (parts[2] === 'dj') return { name: 'djGame', gameId: id }
      if (parts[2] === 'coach' && parts[3] != null)
        return { name: 'coachGame', gameId: id, teamId: parts[3] }
      // Keep existing scoring-choice links opening the standalone page.
      if (
        parts[2] === 'score-game' ||
        (parts[2] == null && query.get('tab') === 'score')
      ) {
        return { name: 'scoreOptions', gameId: id }
      }
      if (parts[2] === 'scoreboard-override') {
        return { name: 'scoreboardOverride', gameId: id }
      }
      const at = Number(query.get('t'))
      // Empty entries dropped, and capped at four: the address is somewhere
      // anybody can type, and the view draws four tiles at most.
      const angles = (query.get('angles') ?? '')
        .split(',')
        .map(one => one.trim())
        .filter(one => one !== '')
        .slice(0, 4)
      const audio = query.get('audio')
      const zoom = query.get('zoom')
      // Spread rather than a key set to `undefined`: a game address with no
      // angles on it parses to exactly what it always did, key for key.
      return {
        name: 'game',
        gameId: id,
        tab:
          query.get('tab') === 'recap'
            ? 'recap'
            : query.get('tab') === 'boxScore'
              ? 'boxScore'
              : query.get('tab') === 'plays'
                ? 'plays'
                : query.get('tab') === 'score'
                  ? 'score'
                  : query.get('tab') === 'info'
                    ? 'info'
                    : query.get('tab') === 'watch' ||
                        query.has('video') ||
                        query.has('t') ||
                        angles.length > 0
                      ? 'watch'
                      : undefined,
        videoId: query.get('video') ?? undefined,
        at: Number.isFinite(at) && at > 0 ? at : undefined,
        ...(angles.length > 0 ? { angles } : {}),
        ...(angles.length > 0 && audio != null ? { audio } : {}),
        ...(angles.length > 0 && zoom != null ? { zoom } : {})
      }
    }
    case 'chat':
      if (id == null) return { name: 'chat' }
      if ((parts[2] === 'members' || parts[2] === 'info') && parts[3] == null) {
        if (id === 'devices' || id === 'link' || id === 'new') {
          return { name: 'home' }
        }
        return parts[2] === 'info'
          ? { name: 'chatInfo', conversationId: id }
          : { name: 'chatMembers', conversationId: id }
      }
      if (parts[2] != null) return { name: 'home' }
      if (id === 'devices') return { name: 'chatDevices' }
      if (id === 'link') return { name: 'chatLink' }
      if (id === 'new') return { name: 'chatNew' }
      return { name: 'conversation', conversationId: id }
    case 'admin':
      return id === 'chat' && parts[2] === 'reports' && parts[3] == null
        ? { name: 'chatReports' }
        : { name: 'home' }
    case 'dev':
      return parseDevRoute(parts)
    default:
      return { name: 'home' }
  }
}

/**
 * `/dev/…`: the bench where the build has one, and home otherwise. The path
 * comes from the build's `chatBenchPath` twin, so the web bundle does not even
 * hold it, and the routes never import the bench.
 */
export function parseDevRoute(
  parts: string[],
  benchPath: string | undefined = chatBenchPath
): Route {
  return benchPath != null && `/${parts.join('/')}` === benchPath
    ? { name: 'chatBench' }
    : { name: 'home' }
}

type SchedulerRoute = Extract<
  CreationRoute,
  {
    name:
      | 'autoScheduler'
      | 'fieldManager'
      | 'schedulerLeagues'
      | 'schedulerSeasons'
      | 'schedulerGroups'
      | 'schedulerRanks'
      | 'divisionPractices'
      | 'scheduleDivision'
      | 'practicePreview'
      | 'schedulePreview'
  }
>

/**
 * A league's Auto-Scheduler, or a screen of it. The path names the league
 * whose Auto-Scheduler it is and `seasonId` that league's season. A screen
 * that acts for another league of the run names it in a query of its own,
 * and that league is then the route's `leagueId`.
 */
function schedulerRoute(
  leagueId: string,
  parts: readonly string[],
  query: URLSearchParams
): SchedulerRoute {
  const season = query.get('seasonId')
  const run = isSeasonId(season) ? { runSeasonId: season } : {}
  const actingFor = (name: string): { leagueId: string } & RunContext => {
    const other = query.get(name)
    return other == null || other === '' || other === leagueId
      ? { leagueId, ...run }
      : { leagueId: other, runLeagueId: leagueId, ...run }
  }
  const [, , , , screen, part = '', child = ''] = parts
  const id = decodeURIComponent(part)
  if (screen === 'fields')
    return { name: 'fieldManager', ...actingFor('fieldsLeagueId') }
  if (screen === 'leagues')
    return { name: 'schedulerLeagues', leagueId, ...run }
  if (screen === 'groups') return { name: 'schedulerGroups', leagueId, ...run }
  if (screen === 'seasons' && id !== '')
    return { name: 'schedulerSeasons', leagueId, seasonLeagueId: id, ...run }
  if (
    screen === 'ranks' &&
    (part === 'games' || part === 'practices') &&
    child !== ''
  )
    return {
      name: 'schedulerRanks',
      leagueId,
      rankLeagueId: decodeURIComponent(child),
      kind: part,
      ...run
    }
  if (screen === 'divisions' && id !== '')
    return {
      name: child === 'practices' ? 'divisionPractices' : 'scheduleDivision',
      ...actingFor('divisionLeagueId'),
      divisionId: id
    }
  if (screen === 'practice-previews' && id !== '')
    return { name: 'practicePreview', leagueId, previewId: id, ...run }
  if (screen === 'previews' && id !== '')
    return { name: 'schedulePreview', leagueId, previewId: id, ...run }
  return {
    name: 'autoScheduler',
    leagueId,
    ...(isSeasonId(season) ? { seasonId: season } : {})
  }
}

/** The address of a league's Auto-Scheduler, or a screen of it. */
function schedulerPath(route: SchedulerRoute): string {
  const runLeagueId =
    ('runLeagueId' in route ? route.runLeagueId : undefined) ?? route.leagueId
  const season =
    route.name === 'autoScheduler' ? route.seasonId : route.runSeasonId
  const query = new URLSearchParams()
  if (season != null) query.set('seasonId', season)
  const child = ((): string => {
    switch (route.name) {
      case 'autoScheduler':
        return ''
      case 'fieldManager':
        if (runLeagueId !== route.leagueId)
          query.set('fieldsLeagueId', route.leagueId)
        return '/fields'
      case 'schedulerLeagues':
        return '/leagues'
      case 'schedulerGroups':
        return '/groups'
      case 'schedulerSeasons':
        return `/seasons/${encodeURIComponent(route.seasonLeagueId)}`
      case 'schedulerRanks':
        return `/ranks/${route.kind}/${encodeURIComponent(route.rankLeagueId)}`
      case 'divisionPractices':
      case 'scheduleDivision':
        if (runLeagueId !== route.leagueId)
          query.set('divisionLeagueId', route.leagueId)
        return `/divisions/${encodeURIComponent(route.divisionId)}${route.name === 'divisionPractices' ? '/practices' : ''}`
      case 'practicePreview':
        return `/practice-previews/${encodeURIComponent(route.previewId)}`
      case 'schedulePreview':
        return `/previews/${encodeURIComponent(route.previewId)}`
    }
  })()
  return `/groups/league/${encodeURIComponent(runLeagueId)}/scheduler${child}${query.size === 0 ? '' : `?${query.toString()}`}`
}

/** The address of a route, ready for the history. */
function settingsChildPath(
  route: { kind: GroupKind; id: string } & SettingsContext,
  child: string
): string {
  const path = routePath({
    name: 'groupSettings',
    kind: route.kind,
    id: route.id,
    teamReturn: route.teamReturn
  })
  const [base, query] = path.split('?')
  return `${base}/${child}${query == null ? '' : '?' + query}`
}

/**
 * An address with its `tab` taken out: the same page on the tab it opens on,
 * since a page writes no tab until one is chosen.
 */
export function withoutTab(path: string): string {
  const at = path.indexOf('?')
  if (at < 0) return path
  const query = new URLSearchParams(path.slice(at + 1))
  query.delete('tab')
  return query.size === 0
    ? path.slice(0, at)
    : `${path.slice(0, at)}?${query.toString()}`
}

/** An address on a chat surface's own path: the list, a chat, its pages. */
export function isChatPath(path: string): boolean {
  return (
    path === '/chat' || path.startsWith('/chat/') || path.startsWith('/chat?')
  )
}

export function routePath(route: Route): string {
  switch (route.name) {
    case 'leagueUmpires':
      return `/groups/league/${encodeURIComponent(route.id)}/umpires`
    case 'sponsorFeatures':
      return `/groups/league/${encodeURIComponent(route.id)}/sponsors`
    case 'sponsorLogos':
      return `/groups/league/${encodeURIComponent(route.id)}/sponsors/logos`
    case 'sponsorReels':
      return `/groups/league/${encodeURIComponent(route.id)}/sponsors/reels`
    case 'sponsorEventStream':
      return `/groups/league/${encodeURIComponent(route.id)}/sponsors/event-stream`
    case 'umpireNoteTypes':
      return `/groups/league/${encodeURIComponent(route.id)}/umpire-note-types`
    case 'umpireTypes':
      return `/groups/league/${encodeURIComponent(route.id)}/umpire-types`
    case 'umpireLevels':
      return `/groups/league/${encodeURIComponent(route.id)}/umpire-levels`
    case 'umpireRequirements':
      return `/groups/league/${encodeURIComponent(route.id)}/umpire-requirements`
    case 'umpireRequirementEdit':
      return `/groups/league/${encodeURIComponent(route.id)}/umpire-requirements/edit?divisions=${encodeURIComponent(route.divisionIds.join(','))}`
    case 'umpireNotifications':
      return `/groups/league/${encodeURIComponent(route.id)}/umpire-notifications`
    case 'umpireSchedule': {
      const query = new URLSearchParams()
      for (const key of [
        'pill',
        'view',
        'priorDivisions',
        'levels',
        'days',
        'from',
        'to',
        'timezone',
        'filter',
        'sort',
        'game'
      ] as const)
        if (route[key] != null) query.set(key, route[key])
      return `/umpires/${encodeURIComponent(route.id)}${query.size === 0 ? '' : '?' + query.toString()}`
    }

    case 'oauthApprove':
      return `/oauth/approve/${route.uid}`
    case 'oauthNative':
      return `/oauth/native-approval/${route.handle}`
    case 'nodeAdministration':
      return '/node'
    case 'userManagement':
      return route.tab == null || route.tab === 'logins'
        ? '/node/users'
        : `/node/users?tab=${route.tab}`
    case 'adminAccount':
      return `/node/users/${encodeURIComponent(route.userId)}/account`
    case 'createGame':
      return `/groups/${route.kind}/${encodeURIComponent(route.id)}/create-game${route.gameId == null ? '' : '?game=' + encodeURIComponent(route.gameId)}`
    case 'gameSettings':
      return `/games/${encodeURIComponent(route.gameId)}/settings`
    case 'promoteExternal':
      return `/groups/team/${encodeURIComponent(route.id)}/invite-administrator`
    case 'discover': {
      const query = new URLSearchParams()
      if (route.kind != null) query.set('kind', route.kind)
      if (route.follow === true) query.set('follow', '1')
      const search = query.toString()
      return search === '' ? '/discover' : `/discover?${search}`
    }
    case 'notifications':
      return '/notifications'
    case 'notification':
      return `/notifications/${encodeURIComponent(route.id)}`
    case 'group': {
      const query = new URLSearchParams()
      if (route.tab != null) query.set('tab', route.tab)
      if (route.when != null) query.set('when', route.when)
      return `/groups/${route.kind}/${encodeURIComponent(route.id)}${query.size === 0 ? '' : '?' + query.toString()}`
    }
    case 'groupSettings': {
      const query = new URLSearchParams()
      if (route.kind === 'team' && route.teamReturn != null) {
        query.set('teamId', route.teamReturn.id)
        query.set('teamAddress', route.teamReturn.address)
        if (route.teamReturn.tab != null)
          query.set('teamTab', route.teamReturn.tab)
      }
      return `/groups/${route.kind}/${encodeURIComponent(route.id)}/settings${query.size === 0 ? '' : '?' + query.toString()}`
    }
    case 'groupAddPeople': {
      const path = settingsChildPath(route, 'people')
      if (route.role !== 'admin') return path
      return `${path}${path.includes('?') ? '&' : '?'}role=admin`
    }
    case 'groupInvites':
      return settingsChildPath(route, 'invites')
    case 'teamCreatePlayer':
      return settingsChildPath(route, 'create-player')
    case 'teamAddPlayer':
      return settingsChildPath(route, 'add-player')
    case 'groupLocation':
      return settingsChildPath(route, 'location')
    case 'playingTimeRules':
      return settingsChildPath(route, 'playing-time')
    case 'leagueAssessments':
      return (
        '/groups/league/' +
        encodeURIComponent(route.leagueId) +
        '/assessments' +
        programSuffix(route) +
        (route.page == null || route.page === 'overview'
          ? ''
          : route.page === 'playersAdd'
            ? '/players/add'
            : route.page === 'assessorsAdd'
              ? '/assessors/add'
              : route.page === 'playersSeason'
                ? '/players/season'
                : '/' + route.page)
      )
    case 'leagueDrafts':
      return (
        '/groups/league/' +
        encodeURIComponent(route.leagueId) +
        '/drafts' +
        programSuffix(route)
      )
    case 'gameRules':
      return route.kind === 'season'
        ? `/seasons/${encodeURIComponent(route.id)}/settings/game-rules`
        : settingsChildPath({ kind: route.kind, id: route.id }, 'game-rules')
    case 'autoScheduler':
    case 'fieldManager':
    case 'schedulerLeagues':
    case 'schedulerSeasons':
    case 'schedulerGroups':
    case 'schedulerRanks':
    case 'divisionPractices':
    case 'scheduleDivision':
    case 'practicePreview':
    case 'schedulePreview':
      return schedulerPath(route)
    case 'venue':
    case 'venuePlace':
    case 'venueField': {
      const path =
        route.name === 'venuePlace'
          ? `/venues/place/${encodeURIComponent(route.placeId)}`
          : `/venues/${encodeURIComponent(route.venueId)}${route.name === 'venueField' ? '/fields/' + encodeURIComponent(route.fieldId) : ''}`
      return route.leagueId == null
        ? path
        : `${path}?leagueId=${encodeURIComponent(route.leagueId)}`
    }
    case 'leagueFieldTimes':
      return `/venues/${encodeURIComponent(route.venueId)}/fields/${encodeURIComponent(route.fieldId)}/leagues/${encodeURIComponent(route.leagueId)}`
    case 'groupLink':
      return `/groups/${route.kind}/${encodeURIComponent(route.id)}/link?target=${route.targetKind}&relationship=${route.relationship}&direction=${route.direction}${route.seasonId == null ? '' : `&seasonId=${encodeURIComponent(route.seasonId)}`}`
    case 'createGroup': {
      const query = new URLSearchParams()
      if (route.parent != null) {
        query.set('parentKind', route.parent.kind)
        query.set('parentId', route.parent.id)
      }
      if (route.custodian != null) {
        query.set('custodianKind', route.custodian.kind)
        query.set('custodianId', route.custodian.id)
      }
      if (route.seasonId != null) query.set('seasonId', route.seasonId)
      return `/create/${route.kind}${query.size === 0 ? '' : '?' + query.toString()}`
    }
    case 'season':
      return `/seasons/${encodeURIComponent(route.seasonId)}`
    case 'seasonSettings':
      return `/seasons/${encodeURIComponent(route.seasonId)}/settings`
    case 'seasonPlayers':
      return `/seasons/${encodeURIComponent(route.seasonId)}/players`
    case 'createSeason':
      return `/create/season?league=${encodeURIComponent(route.leagueId)}`
    case 'home':
      return '/'
    case 'scoreGame':
      return `/games/${route.gameId}/score`
    case 'scoreOptions':
      return `/games/${route.gameId}/score-game`
    case 'gameReplay':
      return `/games/${route.gameId}/replay`
    case 'djGame':
      return `/games/${route.gameId}/dj`
    case 'coachGame':
      return `/games/${route.gameId}/coach/${route.teamId}`
    case 'scoreboardOverride':
      return `/games/${route.gameId}/scoreboard-override`
    case 'practiceSetup':
      return '/practice-scoring'
    case 'practiceGame':
      return '/practice-scoring/game'
    case 'videos':
      return route.when === 'past' ? '/videos' : `/videos?when=${route.when}`
    case 'schedule':
      return route.when === 'upcoming'
        ? '/schedule'
        : `/schedule?when=${route.when}`
    case 'teamStationTv':
      return route.token == null
        ? '/account/tv'
        : `/tv-login?token=${encodeURIComponent(route.token)}${route.server == null ? '' : `&server=${encodeURIComponent(route.server)}`}`
    case 'account':
      return '/account'
    case 'apiKeyNew':
      return '/account/api-keys/new'
    case 'signInLink':
      return route.server == null
        ? `/signin/${route.token}`
        : `/signin/${route.token}?server=${encodeURIComponent(route.server)}`
    case 'team':
      return route.tab == null || route.tab === 'videos'
        ? `/teams/${route.teamId}`
        : `/teams/${route.teamId}?tab=${route.tab}`
    case 'division': {
      // Only what is not the default, the same rule `/videos` follows. The
      // division page used to write `?when=past` where the schedule wrote
      // nothing, which is two answers to one question.
      const bits: string[] = []
      if (route.tab != null) {
        bits.push(`tab=${route.tab}`)
      }
      if (route.when != null && route.when !== 'past') {
        bits.push(`when=${route.when}`)
      }
      return bits.length === 0
        ? `/divisions/${route.divisionId}`
        : `/divisions/${route.divisionId}?${bits.join('&')}`
    }
    case 'player': {
      // Videos is the tab a bare address opens on. Each tab's filter is
      // written only beside that tab, where it is read; the team the page was
      // opened for is written on every tab.
      const query = new URLSearchParams()
      if (route.tab == null || route.tab === 'videos') {
        if (route.videoDivisionId != null) {
          query.set('vdivision', route.videoDivisionId)
        }
        if (route.videoTeamId != null) query.set('vteam', route.videoTeamId)
        if (route.videoYear != null) query.set('vyear', String(route.videoYear))
      } else if (route.tab === 'stats') {
        query.set('tab', 'stats')
        if (route.divisionId != null) query.set('division', route.divisionId)
        if (route.teamId != null) query.set('team', route.teamId)
        if (route.year != null) query.set('year', String(route.year))
      } else if (route.tab !== 'walkup' || route.onTeam != null) {
        query.set('tab', route.tab)
      }
      if (route.onTeam != null) query.set('onTeam', route.onTeam)
      const text = query.toString()
      return text === ''
        ? `/players/${route.userId}`
        : `/players/${route.userId}?${text}`
    }
    case 'league':
      return `/leagues/${route.leagueId}`
    case 'person':
      return `/${route.kind}s/${route.id}/people/${route.userId}`
    case 'game': {
      if (route.tab === 'score') return `/games/${route.gameId}/score-game`
      const query = new URLSearchParams()
      if (
        route.tab != null &&
        (route.tab !== 'watch' ||
          (route.videoId == null &&
            route.at == null &&
            (route.angles?.length ?? 0) === 0))
      )
        query.set('tab', route.tab)
      if (route.videoId != null) query.set('video', route.videoId)
      if (route.at != null) query.set('t', String(Math.round(route.at)))
      if (route.angles != null && route.angles.length > 0) {
        query.set('angles', route.angles.join(','))
        if (route.audio != null) query.set('audio', route.audio)
        if (route.zoom != null) query.set('zoom', route.zoom)
      }
      const text = query.toString()
      return text === ''
        ? `/games/${route.gameId}`
        : `/games/${route.gameId}?${text}`
    }
    case 'join':
      return `/i/${route.code}`
    case 'chatBench':
      return chatBenchPath ?? '/'
    case 'chatDevices':
      return '/chat/devices'
    case 'chatLink':
      return '/chat/link'
    case 'chat':
      return '/chat'
    case 'chatNew':
      return '/chat/new'
    case 'conversation':
      return `/chat/${encodeURIComponent(route.conversationId)}`
    case 'chatInfo':
      return `/chat/${encodeURIComponent(route.conversationId)}/info`
    case 'chatMembers':
      return `/chat/${encodeURIComponent(route.conversationId)}/members`
    case 'chatReports':
      return '/admin/chat/reports'
    case 'signIn':
      return route.next == null
        ? '/sign-in'
        : `/sign-in?next=${encodeURIComponent(route.next)}`
  }
}
