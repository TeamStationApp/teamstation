import { readFileSync } from 'node:fs'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

import { userIdOfGumbo } from '../../src/common/userId'
import { requestClass, RequestRules } from '../faults/requestRules'
import type { HeroWorld } from '../rigs/people/heroMotion'

/**
 * A stand-in for the server, for the motion job of the hero card's screens
 * (`heroScreens.ts`): it serves the bundled app at every address and answers
 * what these screens ask, from a few invented groups and people with MLB
 * players' names. It holds and refuses requests with the fault server's own
 * rules, by the same class names, so the job and `people/slugs/show#motion`
 * make the same changes. `restart` starts its groups and people afresh.
 */

const at = (gumbo: number): string => userIdOfGumbo(gumbo)
const HAWKS = 'tem_hawks'
const OWLS = 'tem_owls'
const SPRING = 'sea_spring'
const DEMO = 'lea_demo'
const HARBOR = 'lea_harbor'
const COVE = 'lea_cove'
const SUMMER = 'ssn_summer'
const MORNING = 'sea_morning'
const EVENING = 'sea_evening'
const LONE = 'sea_lone'
const GULLS = 'tem_gulls'
const TERNS = 'tem_terns'

/** Who may read as whom; `null` is nobody signed in. */
export type HeroReader = keyof HeroWorld['people']

/** What the job's changes name: these groups and people. */
export const HERO_WORLD: HeroWorld = {
  team: {
    id: HAWKS,
    name: 'Demo Thunderbird Hawks of the Valley',
    place: 'Silverbrook, Demo Region, US'
  },
  opponent: { id: OWLS, name: 'Demo Owls', place: '' },
  division: {
    id: SPRING,
    name: 'Spring Weekends',
    place: 'Time frame: Spring 2027'
  },
  league: {
    id: DEMO,
    name: 'Demo League',
    place: 'Silverbrook, Demo Region, US'
  },
  groups: {
    harbor: { id: HARBOR, name: 'Demo Harbor League' },
    season: { id: SUMMER, name: 'Summer 2027' },
    morning: { id: MORNING, name: 'Morning Weekends' },
    evening: { id: EVENING, name: 'Evening Weekends' },
    gulls: { id: GULLS, name: 'Demo Gulls' },
    terns: { id: TERNS, name: 'Demo Terns' },
    cove: { id: COVE, name: 'Demo Cove League' },
    lone: { id: LONE, name: 'Cove Weekends' }
  },
  comingGame: 'gam_coming',
  finishedGame: 'gam_final',
  people: {
    manager: { userId: at(101), name: 'Babe Ruth', short: 'Babe R' },
    coach: { userId: at(102), name: 'Tony Gwynn', short: 'Tony G' },
    outsider: { userId: at(103), name: 'Tim Raines', short: 'Tim R' },
    player: {
      userId: at(104),
      name: 'Christopher Mathewson',
      short: 'Christopher M'
    },
    teammate: { userId: at(105), name: 'Mookie Betts', short: 'Mookie B' },
    relative: { userId: at(106), name: 'Honus Wagner', short: 'Honus W' },
    assistant: { userId: at(107), name: 'Stan Musial', short: 'Stan M' }
  },
  firstSeason: 'Demo First Season',
  invited: 'demo.guest@example.test',
  noGames: SPRING,
  privacyRow: 'Player Name Privacy',
  blocked: 'Tim R',
  apiKey: 'Demo display',
  newAddress: 'babe.third@example.test'
}

type Json = unknown
type Answer = (parts: string[], body: any, url: URL) => Json
interface Row {
  method: string
  path: RegExp
  answer: Answer
}

/** The Demo League's seasons, the last to end first, a page at a time. */
function demoSeasons(url: URL): Json {
  const all = Array.from({ length: 21 }, (_, at) => 2000 + at).reverse()
  const [offset, limit] = ['offset', 'limit'].map(name =>
    Number(url.searchParams.get(name))
  )
  return {
    seasons: all.slice(offset, offset + limit).map(year => ({
      id: `szn_${year}`,
      name: year === 2000 ? HERO_WORLD.firstSeason : `Demo Season ${year}`,
      startsOn: `${year}-03-01`,
      endsOn: `${year}-05-31`,
      timezone: 'UTC',
      leagueId: DEMO,
      divisions: []
    })),
    more: offset + limit < all.length
  }
}

/** An answer that is an error, as the API's are. */
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

/** The groups and people, as a page finds them when it opens. */
function world(): {
  names: Record<string, string>
  pictures: Record<string, string | null>
  privacy: string | null
  city: string
  dates: [string, string]
  cutoff: string | null
  players: string[]
  pending: boolean
  inDivision: boolean
  underLeague: boolean
  competing: string[]
  /** The divisions of each other league, and the teams of the first of them. */
  under: Record<string, string[]>
  /** Who coaches the first of them. */
  coaching: string[]
  safesport: boolean
  umpires: boolean
  following: boolean
  followsOwls: boolean
  guardians: Array<[id: string, kind: 'guardian' | 'family']>
  roles: Record<string, string[]>
  headCoach: string
  replies: Record<string, 'yes' | 'maybe' | 'no'>
  birth: string
  hands: { bats: 'left' | 'right' | null; throws: 'left' | 'right' | null }
  positions: string[]
  hasPassword: boolean
  email: string[]
  keys: string[]
  blocked: boolean
  requests: number
} {
  return {
    names: {
      [HAWKS]: HERO_WORLD.team.name,
      [OWLS]: HERO_WORLD.opponent.name,
      [SPRING]: HERO_WORLD.division.name,
      [DEMO]: HERO_WORLD.league.name,
      ...Object.fromEntries(
        Object.values(HERO_WORLD.groups).map(({ id, name }) => [id, name])
      ),
      account: HERO_WORLD.people.manager.name
    },
    pictures: { [HAWKS]: PIXEL, account: PIXEL },
    privacy: null,
    city: 'Silverbrook',
    dates: ['2027-03-01', '2027-05-31'],
    cutoff: null,
    players: [at(104), at(105)],
    pending: true,
    inDivision: true,
    underLeague: true,
    competing: [HAWKS, OWLS],
    under: {
      [HARBOR]: [MORNING, EVENING],
      [COVE]: [LONE],
      [MORNING]: [GULLS, TERNS]
    },
    coaching: [at(102), at(107)],
    safesport: false,
    umpires: false,
    following: false,
    followsOwls: true,
    guardians: [[at(106), 'guardian']],
    roles: { [at(102)]: ['coach'] },
    headCoach: at(101),
    replies: {},
    birth: '2014-05',
    hands: { bats: 'right', throws: 'right' },
    positions: ['P'],
    hasPassword: false,
    email: ['babe@example.test', 'babe.second@example.test'],
    keys: [HERO_WORLD.apiKey],
    blocked: true,
    requests: 0
  }
}

/** The people of the world by id. */
const PEOPLE = Object.fromEntries(
  Object.values(HERO_WORLD.people).map(person => [person.userId, person])
)
const named = (id: string): { userId: string; name: string; short: string } =>
  PEOPLE[id] ?? { userId: id, name: 'Tony Gwynn', short: 'Tony G' }
/** One transparent pixel: whoever has a picture is drawn over their initials. */
const PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAIAAACtCIf///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=='

/**
 * When the job began, which every game is so many days from: a page read again
 * says the same minute.
 */
const BEGAN = Date.now()

const RATES = { avg: 0.333, obp: 0.4, slg: 0.5, ops: 0.9 }
const batting = (userId: string): Json => ({
  userId,
  shortName: named(userId).short,
  teamId: HAWKS,
  g: 3,
  pa: 10,
  ab: 9,
  h: 3,
  singles: 2,
  doubles: 1,
  triples: 0,
  hr: 0,
  bb: 1,
  k: 2,
  r: 2,
  hbp: 0,
  rbi: 2,
  rates: RATES
})

export class HeroServer {
  readonly rules = new RequestRules()
  /** What was asked for that it has no answer to, for whoever writes a step. */
  readonly unknown = new Set<string>()
  private reader: HeroReader | null = null
  private now = world()
  private readonly server: Server
  private readonly rows = this.table()

  constructor(private readonly files: string) {
    this.server = createServer((req, res) => {
      this.serve(req, res).catch((error: unknown) => {
        res.writeHead(500).end(String(error))
      })
    })
  }

  async listen(): Promise<string> {
    await new Promise<void>(resolve => {
      this.server.listen(0, '127.0.0.1', resolve)
    })
    // A page left open never keeps the job's process alive.
    this.server.unref()
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  /** Whose page opens next. */
  begin(reader: HeroReader | null): void {
    this.reader = reader
  }

  /** The groups and people as they were at first. */
  restart(): void {
    this.now = world()
  }

  private async serve(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://hero')
    if (!url.pathname.startsWith('/api/')) {
      this.file(url.pathname, res)
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const text = Buffer.concat(chunks).toString()
    let body: any
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
    const method = req.method ?? 'GET'
    const forward = (): void => {
      this.answer(method, url, body, res)
    }
    const asked = requestClass(method, req.url ?? '/')
    const person =
      this.reader == null ? null : HERO_WORLD.people[this.reader].userId
    const rule = asked == null ? undefined : this.rules.claim(asked, person)
    if (rule == null) forward()
    else this.rules.act(rule, asked!, person, req, res, forward)
  }

  /** The app's page at every address, and the files beside it. */
  private file(path: string, res: ServerResponse): void {
    const name = path.split('/').pop() ?? ''
    const type = name.endsWith('.js')
      ? 'text/javascript'
      : name.endsWith('.ttf')
        ? 'font/ttf'
        : undefined
    if (type != null) {
      try {
        res
          .writeHead(200, { 'content-type': type })
          .end(readFileSync(join(this.files, name)))
      } catch {
        res.writeHead(404).end()
      }
      return
    }
    const page = readFileSync(join(this.files, 'index.html'), 'utf8')
      // Its files are beside it, whatever the address.
      .replaceAll(`url('`, `url('/`)
      .replace('src="app.js"', 'src="/app.js"')
      .replace('<html ', '<html data-page-end ')
    res.writeHead(200, { 'content-type': 'text/html' }).end(page)
  }

  private answer(
    method: string,
    url: URL,
    body: any,
    res: ServerResponse
  ): void {
    const send = (status: number, value: Json): void => {
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify(value))
    }
    const path = url.pathname.replace('/api/v1', '')
    for (const row of this.rows) {
      const found = row.method === method ? row.path.exec(path) : null
      if (found == null) continue
      try {
        const parts = found.slice(1).map(part => decodeURIComponent(part))
        send(200, row.answer(parts, body, url))
      } catch (error) {
        if (!(error instanceof Refused)) throw error
        send(error.status, { code: error.code, message: error.message })
      }
      return
    }
    this.unknown.add(`${method} ${path}`)
    send(404, { code: 'notFound', message: 'Not found' })
  }

  private get member(): boolean {
    return this.reader != null && this.reader !== 'outsider'
  }

  private readonly group = (id: string): Record<string, Json> => {
    const { now } = this
    const kind = id.startsWith('sea_')
      ? 'division'
      : id.startsWith('lea_')
        ? 'league'
        : ('team' as const)
    const season =
      id === MORNING || id === EVENING ? HERO_WORLD.groups.season : null
    return {
      id,
      kind,
      name: now.names[id] ?? 'Demo Owls',
      imageUrl: now.pictures[id] ?? null,
      locality:
        kind === 'division'
          ? null
          : {
              city: now.city,
              region: 'Demo Region',
              country: 'US',
              placeId: null,
              timezone: 'UTC'
            },
      startsOn: kind === 'division' ? now.dates[0] : null,
      endsOn: kind === 'division' ? now.dates[1] : null,
      leagueId:
        kind !== 'division'
          ? null
          : season != null
            ? HARBOR
            : id === LONE
              ? COVE
              : DEMO,
      season,
      ...(kind === 'league' ? { leagueAgeCutoff: now.cutoff } : {})
    }
  }

  private detail(id: string): Json {
    const { now, group, member } = this
    const manages = this.reader === 'manager'
    const own = id === HAWKS
    const under = (now.under[id] ?? []).map(group)
    return {
      group: group(id),
      slug: own ? 'demothunder-7k2q9xwdz' : undefined,
      parents:
        id === MORNING || id === EVENING
          ? [group(HARBOR)]
          : id === SPRING || (own && now.underLeague && !now.inDivision)
            ? [group(DEMO)]
            : own && now.underLeague
              ? [group(DEMO)]
              : [],
      children: id === DEMO ? [group(SPRING)] : under,
      divisionTeams: (now.under[id] ?? []).map(divisionId => ({
        divisionId,
        teams: now.under[divisionId]?.length ?? 0
      })),
      participatingDivisions: own && now.inDivision ? [group(SPRING)] : [],
      competingTeams:
        id === SPRING ? now.competing.map(group) : id === MORNING ? under : [],
      staff: own
        ? [
            {
              userId: at(102),
              name: 'Tony G',
              avatarUrl: null,
              roles: ['coach']
            }
          ]
        : [],
      games: [],
      canViewPrivate: member,
      nonMemberView: own && this.reader === 'outsider',
      canManage: manages,
      canManagePeople: manages || this.reader === 'coach',
      canSeePeople: member,
      canManageRoster: own && (manages || this.reader === 'coach'),
      playerNamePrivacy: now.privacy,
      playerNamePrivacyFormat: now.privacy ?? undefined
    }
  }

  private games(): Json[] {
    const game = (
      id: string,
      day: number,
      more: Record<string, Json>
    ): Json => ({
      id,
      homeTeamId: HAWKS,
      awayTeamId: OWLS,
      homeTeamName: this.now.names[HAWKS],
      awayTeamName: this.now.names[OWLS],
      divisionId: SPRING,
      startAt: new Date(BEGAN + day * 86_400_000).toISOString(),
      venue: 'Demo Park',
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      ingestStatus: 'none',
      videoCount: 0,
      playerRsvps: { yes: 0, unknown: 2, no: 0 },
      ...more
    })
    return [
      game('gam_first', -21, { status: 'final', homeScore: 2, awayScore: 5 }),
      game('gam_second', -14, { status: 'final', homeScore: 6, awayScore: 1 }),
      game('gam_final', -7, {
        status: 'final',
        homeScore: 4,
        awayScore: 3,
        videoCount: 1,
        ingestStatus: 'ready'
      }),
      game('gam_coming', 7, {}),
      game('gam_later', 14, {}),
      game('gam_last', 21, {})
    ]
  }

  private eventInfo(id: string): Json {
    // Each reader answers for themselves, and is named whole.
    const ids = [at(101)]
    return {
      id,
      eventKind: 'game',
      teamId: HAWKS,
      teamName: this.now.names[HAWKS],
      title: null,
      startAt: new Date(BEGAN + 7 * 86_400_000).toISOString(),
      endAt: null,
      timezone: 'UTC',
      venue: 'Demo Park',
      address: '1 Demo Way',
      latitude: null,
      longitude: null,
      status: 'scheduled',
      canManage: false,
      replyUserIds: ids,
      attendanceTeams: [
        { id: HAWKS, name: this.now.names[HAWKS], isParticipant: true }
      ],
      attendees: ids.map(userId => ({
        userId,
        gumboId: null,
        name: named(userId).name,
        response: this.now.replies[userId] ?? null,
        canReply: true,
        isPlayer: false,
        isTeamParticipant: true,
        avatarUrl: null
      }))
    }
  }

  private rosterRow(userId: string): Json {
    const person = named(userId)
    const player = this.now.players.includes(userId)
    return {
      userId,
      gumboId: null,
      shortName: person.name,
      jersey: player ? '7' : null,
      positions: player ? this.now.positions : [],
      ...(player ? this.now.hands : {}),
      avatarUrl: player ? PIXEL : null,
      isPlayer: player,
      role: 'member',
      section: player ? 'player' : 'staff',
      staffRoles: player ? [] : ['coach'],
      inheritedFrom: null
    }
  }

  private profile(kind: string, userId: string, group: string): Json {
    const { now } = this
    const reader =
      this.reader == null ? '' : HERO_WORLD.people[this.reader].userId
    const self = userId === reader
    const manages =
      this.reader === 'manager' || (now.roles[reader] ?? []).includes('coach')
    const section = (level: string, id: string): Json => ({
      level,
      groups: [{ id, name: now.names[id] }],
      roles:
        level === 'team'
          ? (now.roles[userId] ?? [])
          : id === MORNING && now.coaching.includes(userId)
            ? ['coach']
            : [],
      ...(level === 'team'
        ? {
            headCoach: {
              userId: now.headCoach,
              name: named(now.headCoach).name
            }
          }
        : {}),
      member:
        level === 'team' || (id === MORNING && now.coaching.includes(userId)),
      follower: false,
      editable: manages && level === kind,
      player: level === 'team' && now.players.includes(userId)
    })
    return {
      context: {
        kind,
        id: group,
        name: now.names[group]
      },
      person: {
        userId,
        shortName: named(userId).short,
        fullName: named(userId).name,
        avatarUrl: null,
        canHoldRoles: true
      },
      slug: 'tong-3m8r2kpa',
      guardianOf: [],
      sections: [
        section('team', HAWKS),
        section('division', group === MORNING ? MORNING : SPRING),
        section('league', DEMO)
      ],
      viewer: { manages, admin: this.reader === 'manager', self }
    }
  }

  private playerPage(userId: string): Json {
    const { now } = this
    const guards = this.reader === 'relative'
    return {
      userId,
      slug: 'chrm-7k2q9xwd',
      name: this.member ? named(userId).name : named(userId).short,
      guardianInviteAs: guards ? 'guardian' : null,
      avatarUrl: null,
      ...now.hands,
      ...(guards
        ? {
            birthMonth: now.birth,
            ageBand: 'minor'
          }
        : {}),
      teams: [
        {
          teamId: HAWKS,
          teamName: now.names[HAWKS],
          logoUrl: null,
          divisionId: SPRING,
          divisionName: now.names[SPRING],
          divisionYear: 2027,
          jersey: '7',
          positions: now.positions,
          current: true
        }
      ]
    }
  }

  private stats(userId: string, url: URL): Json {
    const year = url.searchParams.get('year')
    const empty = url.searchParams.has('divisionId')
    return {
      userId,
      filter: {
        divisionId: url.searchParams.get('divisionId'),
        teamId: url.searchParams.get('teamId'),
        year: year == null ? null : Number(year)
      },
      games: empty ? 0 : 3,
      batting: empty ? null : batting(userId),
      pitching: null,
      options: {
        divisions: [
          { divisionId: SPRING, name: this.now.names[SPRING], year: 2027 }
        ],
        teams: [{ teamId: HAWKS, name: this.now.names[HAWKS] }],
        years: [2027]
      }
    }
  }

  private account(): Json {
    const { now } = this
    return {
      user: {
        id: at(101),
        displayName: now.names.account,
        email: now.email[0],
        isAdmin: true,
        avatarUrl: now.pictures.account ?? null
      },
      slug: 'babr-4n6t9hje',
      hasPassword: now.hasPassword,
      newPasswordSalt: '00112233445566778899aabbccddeeff',
      emails: now.email.map((email, index) => ({
        id: `uem_${email}`,
        email,
        isPrimary: index === 0,
        isVerified: true
      }))
    }
  }

  private guardians(): Json[] {
    return this.now.guardians.map(([userId, kind]) => ({
      userId,
      name: named(userId).name,
      email: null,
      kind
    }))
  }

  private activity(prefix: string): Json {
    return {
      items: Array.from({ length: 6 }, (_, index) => {
        const person = Object.values(HERO_WORLD.people)[index]
        const when = new Date(Date.now() - index * 3_600_000).toISOString()
        return {
          id: `${prefix}_${index}`,
          at: when,
          userId: person.userId,
          displayName: person.name,
          email: `person${index}@example.test`,
          avatarUrl: null,
          lastActiveAt: when,
          device: 'iPhone',
          appType: 'iOS'
        }
      }),
      nextCursor: null,
      prevCursor: null,
      anchorId: null,
      counts: null
    }
  }

  private table(): Row[] {
    const rows: Row[] = []
    /** `:` in a path is one id or name, handed to the answer. */
    const on = (method: string, path: string, answer: Answer): void => {
      rows.push({
        method,
        path: new RegExp(`^${path.replace(/:(?=\/|$)/g, '([^/]+)')}$`),
        answer
      })
    }
    const page = (items: Json[], anchorId: string | null = null): Json => ({
      items,
      nextCursor: null,
      prevCursor: null,
      anchorId,
      counts: {
        total: 6,
        upcoming: 3,
        withVideo: 1,
        videos: 1,
        newestDivisionId: SPRING
      }
    })
    const setGroup = (id: string, body: any): Json => {
      const { now } = this
      if (body.name != null) now.names[id] = body.name
      if (body.picture !== undefined)
        now.pictures[id] = body.picture.initials === true ? null : PIXEL
      if (body.leagueAgeCutoff !== undefined) now.cutoff = body.leagueAgeCutoff
      if (body.playerNamePrivacy !== undefined)
        now.privacy = body.playerNamePrivacy
      if (body.locality != null) now.city = body.locality.city ?? now.city
      if (body.startsOn != null) now.dates[0] = body.startsOn
      if (body.endsOn != null) now.dates[1] = body.endsOn
      return this.group(id)
    }

    // The shell.
    on('GET', '/auth/me', () => {
      if (this.reader == null)
        throw new Refused(401, 'unauthorized', 'Sign in to continue.')
      const person = HERO_WORLD.people[this.reader]
      // The manager's own is the account that Account changes.
      const own = this.reader === 'manager'
      return {
        id: person.userId,
        displayName: own ? this.now.names.account : person.name,
        email: 'reader@example.test',
        isAdmin: own,
        avatarUrl: own ? (this.now.pictures.account ?? null) : null
      }
    })
    on('GET', '/me/roles', () => ({
      teams:
        this.reader === 'manager'
          ? { [HAWKS]: ['admin'] }
          : this.reader === 'coach'
            ? { [HAWKS]: ['coach', 'songkeeper'] }
            : {},
      guardianOf: this.reader === 'relative' ? [at(104)] : []
    }))
    on('GET', '/chat/conversations', () => [])
    // Nothing is listed; a search finds the groups its words are in.
    on('GET', '/(teams|divisions|leagues)', ([kind], _body, url) => {
      const words = url.searchParams.get('query')?.toLowerCase()
      // The divisions the reader is in, by which a division's own page is found.
      if (words == null && kind === 'divisions' && this.member)
        return [
          {
            id: SPRING,
            leagueId: DEMO,
            name: this.now.names[SPRING],
            year: 2027,
            term: null,
            ageGroup: null,
            teams: this.now.competing.length,
            games: 0,
            videos: 0
          }
        ]
      return words == null
        ? []
        : Object.keys(this.now.names)
            .filter(id => id.includes('_') && id !== SUMMER)
            .map(this.group)
            .filter(
              group =>
                `${String(group.kind)}s` === kind &&
                String(group.name).toLowerCase().includes(words)
            )
    })

    on('GET', '/me/account/age', () => ({
      band: 'adult',
      birthYear: null,
      birthMonth: null,
      isAdult: true,
      ageSource: 'self',
      ageSetAt: '2026-12-20T12:00:00Z'
    }))

    // The Team page.
    on('GET', '/(?:teams|divisions|leagues)/:', ([id]) => this.detail(id))
    on('GET', '/teams/:/games', (_, _body, url) => {
      const games = this.games() as Array<{ id: string; videoCount: number }>
      if (url.searchParams.has('public'))
        return page(
          games.map((game: any) => ({
            ...game,
            homeTeam: { id: HAWKS, name: game.homeTeamName },
            awayTeam: { id: OWLS, name: game.awayTeamName },
            cancellationReason: null,
            withdrawnByTeamId: null
          }))
        )
      return url.searchParams.has('hasVideo')
        ? page(games.filter(game => game.videoCount > 0))
        : page(games, HERO_WORLD.comingGame)
    })
    // The game's own page, as somebody outside both teams reads it.
    on('GET', '/games/:', ([id]) => {
      const game = (this.games() as Array<Record<string, Json>>).find(
        one => one.id === id
      )
      return {
        ...game,
        ingestMessage: null,
        nonMemberView: !this.member,
        replayable: game?.status === 'final',
        videos: []
      }
    })
    on('GET', '/teams/:/stats', (_, _body, url) =>
      url.searchParams.has('kind') ? [] : this.now.players.map(batting)
    )
    on('GET', '/teams/:/roster', () =>
      [at(102), ...this.now.players].map(id => this.rosterRow(id))
    )
    on('GET', '/divisions/:/standings', () =>
      [HAWKS, OWLS].map((teamId, index) => ({
        teamId,
        teamName: this.now.names[teamId],
        w: 2 - index,
        l: 1 + index,
        t: 0,
        runsFor: 12,
        runsAgainst: 9,
        played: 3,
        winningPct: 0.667,
        runDifferential: 3
      }))
    )
    // The Division and League pages, and the group links' search.
    const divisionGames = (url: URL): Array<Record<string, Json>> => {
      const when = url.searchParams.get('when')
      const now = new Date().toISOString()
      return (this.games() as Array<Record<string, any>>)
        .filter(
          game =>
            when == null || (when === 'upcoming') === String(game.startAt) > now
        )
        .map(game => ({
          ...game,
          homeTeamExternal: false,
          awayTeamExternal: false
        }))
    }
    on('GET', '/events', (_, _body, url) => page(divisionGames(url)))
    on('GET', '/divisions/:/games', (_, _body, url) =>
      page(
        divisionGames(url).map(game => ({
          ...game,
          homeTeam: { id: HAWKS, name: game.homeTeamName },
          awayTeam: { id: OWLS, name: game.awayTeamName },
          cancellationReason: null,
          withdrawnByTeamId: null
        }))
      )
    )
    on('GET', '/divisions/:/teams', ([id]) =>
      (id === SPRING ? this.now.competing : (this.now.under[id] ?? [])).map(
        teamId => ({
          id: teamId,
          name: this.now.names[teamId],
          shortName: null,
          logoPath: null,
          logoUrl: null,
          record: null,
          kind: 'full',
          canViewPrivate: true,
          divisionCategory: id === SPRING ? 'inSeason' : 'unscheduled'
        })
      )
    )
    on('GET', '/divisions/:/stats', ([divisionId]) => ({
      divisionId,
      batting: this.now.players.map(batting),
      pitching: []
    }))
    on('GET', '/(?:divisions|leagues)/:/people', ([id]) => ({
      people: (id === MORNING ? this.now.coaching : [at(102)]).map(userId => ({
        ...(this.rosterRow(userId) as Record<string, Json>),
        // Who runs the group reads whole names.
        shortName: named(userId).name
      })),
      manages: true,
      admin: true
    }))
    on('GET', '/seasons', (_, _body, url) => {
      if (url.searchParams.get('league') === DEMO) return demoSeasons(url)
      return {
        seasons:
          url.searchParams.get('league') !== HARBOR
            ? []
            : [
                {
                  ...HERO_WORLD.groups.season,
                  startsOn: '2027-06-01',
                  endsOn: '2027-08-31',
                  timezone: 'UTC',
                  leagueId: HARBOR,
                  divisions: this.now.under[HARBOR].map(id => ({
                    id,
                    name: this.now.names[id],
                    logoUrl: null,
                    leaguePictureUrl: null,
                    teams: this.now.under[id]?.length ?? 0
                  }))
                }
              ],
        more: false
      }
    })
    on('GET', '/me/groups', () =>
      [HAWKS, DEMO, HARBOR, COVE, SPRING, MORNING, EVENING, LONE].map(
        this.group
      )
    )
    on('GET', '/invites', () => ({
      canInvite: this.reader === 'manager',
      invites: []
    }))
    on('GET', '/sponsor-rows', () => [
      {
        id: 'spo_demo',
        leagueId: DEMO,
        logoUrl: PIXEL,
        backgroundUrl: PIXEL,
        title: 'Demo Outfitters',
        message: 'Bats and gloves for the season',
        url: 'https://sponsor.example.test',
        textColor: 'white',
        // Among the games: the last that was played, and the next.
        startsAt: new Date(BEGAN + 3_600_000).toISOString()
      }
    ])
    on('GET', '/me/follows', () =>
      this.now.following ? [this.group(HAWKS)] : []
    )
    on('PUT', '/me/follows/:/:', ([, id]) => {
      this.now.following = true
      return this.group(id)
    })
    on('DELETE', '/me/follows/:/:', ([, id]) => {
      if (id === OWLS) this.now.followsOwls = false
      else this.now.following = false
      return { ok: true }
    })
    on('GET', '/events/:/info', ([id]) => this.eventInfo(id))
    on('PUT', '/events/:/rsvps/:', ([, userId], body) => {
      this.now.replies[userId] = body.response
      return { userId, response: body.response }
    })
    on('POST', '/relationship-requests', () => ({
      id: `rel_${++this.now.requests}`,
      status: 'pending'
    }))
    on('POST', '/relationship-requests/:/:', ([id]) => ({
      id,
      status: 'pending'
    }))

    // The Player page and the person page.
    on('GET', '/players/:', ([id]) => this.playerPage(id))
    on('GET', '/players/:/highlights', () => ({
      highlights: [],
      nextBefore: null,
      withoutVideo: 0
    }))
    on('GET', '/players/:/stats', ([id], _body, url) => this.stats(id, url))
    on('GET', '/chat/dm-reach', () => ({ reach: null }))
    on('PUT', '/teams/:/players/:/settings', ([, userId], body) => {
      const { now } = this
      if (body.positions != null) now.positions = body.positions
      if (body.bats !== undefined) now.hands.bats = body.bats
      if (body.throws !== undefined) now.hands.throws = body.throws
      return this.rosterRow(userId)
    })
    on('PUT', '/people/:/age', ([userId], body) => {
      this.now.birth = `${body.year}-${String(body.month).padStart(2, '0')}`
      return {
        userId,
        band: 'minor',
        birthMonth: this.now.birth,
        isAdult: false
      }
    })
    on('GET', '/teams/:/players/:/guardians', () => this.guardians())
    on('POST', '/teams/:/players/:/guardians', (_, body) => {
      this.now.guardians.push([body.userId ?? at(103), body.kind])
      return { guardians: this.guardians() }
    })
    on('DELETE', '/teams/:/players/:/guardians/:', ([, , id]) => {
      this.now.guardians = this.now.guardians.filter(([one]) => one !== id)
      return { removed: true }
    })
    on('GET', '/(teams|divisions|leagues)/:/people/:', ([kind, id, userId]) =>
      this.profile(kind.slice(0, -1), userId, id)
    )
    const held = (userId: string): Json => ({
      userId,
      roles: this.now.roles[userId] ?? [],
      member: true
    })
    const drop = (userId: string, role: string): Json => {
      const { roles } = this.now
      roles[userId] = (roles[userId] ?? []).filter(one => one !== role)
      return held(userId)
    }
    on('PUT', '/manage/:/:/people/:/roles/:', ([, , userId, role]) => {
      const { now } = this
      if (role === 'headCoach') now.headCoach = userId
      else now.roles[userId] = [...(now.roles[userId] ?? []), role]
      return held(userId)
    })
    on('DELETE', '/manage/:/:/people/:/roles/:', ([, id, userId, role]) => {
      if (id !== MORNING) return drop(userId, role)
      this.now.coaching = this.now.coaching.filter(one => one !== userId)
      return held(userId)
    })
    on('DELETE', '/me/groups/:/:/roles/:', ([, , role]) =>
      drop(HERO_WORLD.people[this.reader!].userId, role)
    )

    // Team, League and Division settings.
    on('GET', '/manage/:/:', ([kind, id]) => ({
      scope: {
        kind,
        id,
        name: this.now.names[id],
        ...(kind === 'league' ? { safesportLao: this.now.safesport } : {})
      },
      tree: { leagues: [], divisions: [], teams: [] },
      people: this.now.players.map(userId => ({
        userId,
        displayName: named(userId).name,
        emails: [],
        teams: [{ id: HAWKS, name: '', role: 'player', isPlayer: true }],
        divisions: [],
        leagues: [],
        adminOf: [],
        createdAt: '2026-12-01T12:00:00Z',
        lastSignInAt: null,
        lastSeenAt: null
      })),
      pending: this.now.pending
        ? [
            {
              inviteId: 'inv_guest',
              email: HERO_WORLD.invited,
              code: 'DEMOCODE',
              invitedAt: '2026-12-20T12:00:00Z',
              requestId: 'rel_guest'
            }
          ]
        : [],
      invites: []
    }))
    on('DELETE', '/invites/:', () => {
      this.now.pending = false
      return { ok: true }
    })
    on('GET', '/game-requests', () => [
      {
        requestId: 'grq_demo',
        gameId: null,
        game: {
          homeTeamId: HAWKS,
          awayTeamId: OWLS,
          divisionId: null,
          startAt: '2027-04-24T17:00:00Z',
          venue: 'Demo Park',
          outsideTournament: null,
          status: 'scheduled'
        },
        previous: null,
        status: 'pending',
        sentAt: '2026-12-20T12:00:00Z',
        canDelete: false,
        version: null
      }
    ])
    on('PUT', '/groups/:/:', ([, id], body) => setGroup(id, body))
    on('DELETE', '/manage/:/:/people/:', ([, , userId]) => {
      this.now.players = this.now.players.filter(one => one !== userId)
      return { removed: true }
    })
    on('DELETE', '/divisions/:/memberships/:', ([, team]) => {
      this.now.competing = this.now.competing.filter(one => one !== team)
      if (team === HAWKS) this.now.inDivision = false
      return { ok: true }
    })
    on('POST', '/parent-previews', (_, { actions }) => ({
      actions,
      effects: actions,
      expected: {},
      explanation: ['Its games stay on the schedule.']
    }))
    on('PUT', '/parent-links', (_, { actions }) => {
      const { now } = this
      for (const { child, parent } of actions)
        if (now.under[parent.id] == null) now.underLeague = false
        else
          now.under[parent.id] = now.under[parent.id].filter(
            one => one !== child.id
          )
      return { ok: true }
    })
    on('GET', '/locations', (_, _body, url) => ({
      suggestions: [
        {
          id: 'geonames:1',
          primary: url.searchParams.get('query') ?? '',
          secondary: 'Demo Region, US'
        }
      ],
      provider: 'geonames',
      attribution: 'GeoNames'
    }))
    on('GET', '/locations/:', () => ({
      place: {
        city: 'Willow Woods',
        region: 'Demo Region',
        country: 'US',
        placeId: 'geonames:1',
        timezone: 'UTC'
      }
    }))
    on('PUT', '/manage/league/:/safesport', (_, body) => {
      this.now.safesport = body.lao
      return { safesportLao: body.lao }
    })
    const umpires = (): Json => ({
      management: this.now.umpires,
      credits: false,
      sort: null
    })
    on('GET', '/leagues/:/umpire-settings', umpires)
    on('PUT', '/leagues/:/umpire-settings', (_, body) => {
      if (body.management != null) this.now.umpires = body.management
      return umpires()
    })
    on('GET', '/leagues/:/umpire-types', () => ({ types: [] }))
    on('GET', '/leagues/:/umpire-levels', () => ({ levels: [] }))

    // Account and User management.
    const account = (): Json => this.account()
    on('GET', '/me/account', account)
    on('GET', '/users/:/account', account)
    on('PUT', '/me/account/name', (_, body) => {
      this.now.names.account = body.displayName
      return account()
    })
    on('PUT', '/me/account/photo', () => {
      this.now.pictures.account = PIXEL
      return account()
    })
    on('DELETE', '/me/account/photo', () => {
      this.now.pictures.account = null
      return account()
    })
    on('DELETE', '/me/account', () => ({ ok: true }))
    on('PUT', '/me/account/password', () => {
      this.now.hasPassword = true
      return account()
    })
    on('PUT', '/me/account/emails/primary', (_, body) => {
      const { now } = this
      const [first] = now.email.filter(one => `uem_${one}` === body.emailId)
      now.email = [first, ...now.email.filter(one => one !== first)]
      return account()
    })
    on('POST', '/me/account/emails/request', (_, body) => {
      this.now.email.push(body.email)
      return { requestId: 'emr_demo' }
    })
    on('POST', '/me/account/emails/confirm', account)
    on('POST', '/me/account/password/reset', () => ({
      requestId: 'pwr_demo',
      email: this.now.email[0]
    }))
    on('GET', '/me/affiliations', () => ({
      groups: [
        {
          kind: 'team',
          id: HAWKS,
          group: this.group(HAWKS),
          roles: ['admin']
        },
        ...(this.now.followsOwls
          ? [
              {
                kind: 'team',
                id: OWLS,
                group: this.group(OWLS),
                roles: [],
                following: true
              }
            ]
          : [])
      ],
      players: []
    }))
    const keys = (): Json[] =>
      this.now.keys.map(name => ({
        id: `key_${name}`,
        name,
        secret: 'demo_key_0123456789abcdef',
        createdAt: '2026-12-20T12:00:00Z',
        permissions: []
      }))
    on('GET', '/me/api-keys', () => ({ keys: keys() }))
    on('POST', '/me/api-keys', (_, body) => {
      this.now.keys.push(body.name)
      return keys().at(-1)
    })
    on('DELETE', '/me/api-keys/:', ([id]) => {
      this.now.keys = this.now.keys.filter(name => `key_${name}` !== id)
      return { ok: true }
    })
    const blocks = (): Json[] =>
      this.now.blocked
        ? [
            {
              userId: at(103),
              shortName: 'Tim R',
              avatarUrl: null,
              userIds: [at(103)],
              createdAt: '2026-12-20T12:00:00Z'
            }
          ]
        : []
    on('GET', '/chat/blocks', blocks)
    on('DELETE', '/chat/blocks/:', () => {
      this.now.blocked = false
      return blocks()
    })
    on('GET', '/users', (_, _body, url) =>
      url.searchParams.get('q') !== 'Betts'
        ? []
        : [
            {
              userId: at(105),
              displayName: 'Mookie Betts',
              avatarUrl: null,
              email: 'mookie@example.test',
              affiliations: 'Demo Hawks'
            }
          ]
    )
    on('GET', '/users/:/administration', ([userId]) => ({
      userId,
      displayName: named(userId).name,
      slug: 'moob-5w8c2dfg',
      avatarUrl: null,
      emails: [
        { email: 'mookie@example.test', isPrimary: true, isVerified: true }
      ],
      lastActiveAt: null,
      affiliations: [
        { kind: 'team', id: HAWKS, name: 'Demo Hawks', roles: ['player'] }
      ]
    }))
    on('GET', '/node/logins', () => this.activity('login'))
    on('GET', '/node/sessions', () => this.activity('session'))
    return rows
  }
}
