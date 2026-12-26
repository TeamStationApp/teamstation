import { readFileSync } from 'node:fs'

import { TeamStationClient } from '../../../src/common/api'
import { makeId } from '../../../src/common/ids'
import { mintUserId } from '../../../src/server/users/mintUserId'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import type { HarnessContext, WebSession } from '../../core/spec'
import { apiToken } from '../media/recordingSeek'
import { stackApi, stackControl } from '../media/stackSpace'
import { insert, stackSql, update } from '../umpires/seed'
import { HeroDriver, type Point } from './heroDriver'
import type { HeroReader, HeroWorld } from './heroMotion'

/**
 * The steps of the hero card's screens (`heroPages.ts`, `heroSettings.ts`,
 * `heroGroups.ts`) on a stack: the groups and people they name, as rows beside a
 * `settings-league` world's accounts, and the Mason browsers that make them,
 * one for each reader, with the fault server's rules on the stack's requests.
 */

const DAY = 86_400_000
const HOUR = 3_600_000
/** The oldest of the Demo League's. */
const FIRST_SEASON = 'Demo First Season'

/** What the steps' groups are called, by the table that holds them. */
const GROUP_NAMES = {
  teams: [
    'Demo Thunderbird Hawks of the Valley',
    'Demo Owls',
    'Demo Gulls',
    'Demo Terns'
  ],
  divisions: [
    'Spring Weekends',
    'Winter Weekends',
    'Morning Weekends',
    'Evening Weekends',
    'Cove Weekends'
  ],
  leagues: ['Demo League', 'Demo Harbor League', 'Demo Cove League']
}

const place = (city: string): string =>
  JSON.stringify({
    city,
    region: 'Demo Region',
    country: 'US',
    placeId: null,
    timezone: 'UTC'
  })

/** A picture the harness keeps for uploads, by the words of `picture` below. */
export type Pictures = Record<'photo' | 'rowLogo' | 'rowBackground', string>

/** Which of the world's accounts is whom. */
const ROLES: Record<HeroReader, string> = {
  manager: 'admin',
  coach: 'coach',
  outsider: 'member',
  player: 'player',
  teammate: 'slugger',
  relative: 'visitor'
}

/** Seeds the groups and people the steps name, new for every call. */
export async function heroWorldOn(
  ctx: HarnessContext,
  pictures: Pictures
): Promise<{ hero: HeroWorld; world: FixtureManifest }> {
  const sql = stackSql(ctx)
  // A search finds one person of a name: an earlier call's are renamed.
  await sql(
    `update users set display_name = 'Ken Griffey', first_name = 'Ken', last_name = 'Griffey'
      where display_name = 'Mookie Betts'`
  )
  // So are its groups, each by its id, which no step looks for.
  for (const [table, names] of Object.entries(GROUP_NAMES))
    await sql(
      `update ${table} set name = 'Former ' || id where name = any($1)`,
      [names]
    )
  const world = await ctx.fixture('settings-league')
  const of = (reader: HeroReader): FixtureAccount =>
    world.accounts[ROLES[reader]]
  const id = (reader: HeroReader): string => of(reader).userId

  // He is a minor whose guardian may confirm his birth month, and his name
  // takes one more line once the gear stands beside it.
  await update(
    sql,
    'users',
    {
      display_name: 'Christopher Mathewson',
      first_name: 'Christopher',
      last_name: 'Mathewson',
      bats: 'right',
      throws: 'right',
      birth_year: 2014,
      birth_month: 5,
      is_adult: false,
      age_source: 'guardian'
    },
    { id: id('player') }
  )
  for (const reader of Object.keys(ROLES) as HeroReader[])
    if (reader !== 'player')
      await update(
        sql,
        'users',
        {
          is_adult: true,
          age_source: 'self',
          age_set_at: new Date().toISOString()
        },
        { id: id(reader) }
      )

  const [team, opponent, league, division, quiet] = [
    makeId('team'),
    makeId('team'),
    makeId('league'),
    makeId('division'),
    makeId('division')
  ]
  await insert(sql, 'leagues', {
    id: league,
    name: 'Demo League',
    locality: place('Silverbrook')
  })
  for (const [one, name, year] of [
    [division, 'Spring Weekends', 2027],
    [quiet, 'Winter Weekends', 2026]
  ] as const)
    await insert(sql, 'divisions', {
      id: one,
      name,
      league_id: league,
      year,
      starts_on: `${year}-03-01`,
      ends_on: `${year}-05-31`,
      timezone: 'UTC'
    })
  for (const [one, name, parent] of [
    [team, 'Demo Thunderbird Hawks of the Valley', league],
    [opponent, 'Demo Owls', null]
  ] as const)
    await insert(sql, 'teams', {
      id: one,
      name,
      league_id: parent,
      locality: place('Silverbrook'),
      created_from: 'manual',
      kind: 'full'
    })
  for (const [one, other] of [
    [division, team],
    [division, opponent],
    [quiet, team]
  ])
    await insert(sql, 'division_teams', {
      division_id: one,
      team_id: other,
      active: true
    })

  for (const at of Array.from({ length: 21 }).keys())
    await insert(sql, 'seasons', {
      id: makeId('season'),
      league_id: league,
      name: at === 0 ? FIRST_SEASON : `Demo Season ${2000 + at}`,
      starts_on: `${2000 + at}-03-01`,
      ends_on: `${2000 + at}-05-31`,
      timezone: 'UTC'
    })

  // Two more leagues: one with a season of two divisions, one with none.
  const [harbor, cove, season, morning, evening, lone, gulls, terns] = [
    makeId('league'),
    makeId('league'),
    makeId('season'),
    makeId('division'),
    makeId('division'),
    makeId('division'),
    makeId('team'),
    makeId('team')
  ]
  for (const [one, name] of [
    [harbor, 'Demo Harbor League'],
    [cove, 'Demo Cove League']
  ])
    await insert(sql, 'leagues', {
      id: one,
      name,
      locality: place('Silverbrook')
    })
  const summer = {
    starts_on: '2027-06-01',
    ends_on: '2027-08-31',
    timezone: 'UTC'
  }
  await insert(sql, 'seasons', {
    id: season,
    league_id: harbor,
    name: 'Summer 2027',
    ...summer
  })
  for (const [one, name, parent, within] of [
    [morning, 'Morning Weekends', harbor, season],
    [evening, 'Evening Weekends', harbor, season],
    [lone, 'Cove Weekends', cove, null]
  ] as const)
    await insert(sql, 'divisions', {
      id: one,
      name,
      league_id: parent,
      season_id: within,
      year: 2027,
      ...summer
    })
  for (const [one, name] of [
    [gulls, 'Demo Gulls'],
    [terns, 'Demo Terns']
  ]) {
    await insert(sql, 'teams', {
      id: one,
      name,
      league_id: harbor,
      locality: place('Silverbrook'),
      created_from: 'manual',
      kind: 'full'
    })
    // Its child, and in none of its games: leaving, it is gone from there.
    await insert(sql, 'division_team_parents', {
      team_id: one,
      division_id: morning
    })
  }

  // Somebody a division loses whole: he is a member of it and its coach, and
  // has no other place in it.
  const assistant = mintUserId()
  await insert(sql, 'users', {
    id: assistant,
    display_name: 'Stan Musial',
    first_name: 'Stan',
    last_name: 'Musial',
    is_adult: true,
    age_source: 'self',
    login_enabled: false
  })
  await insert(sql, 'division_members', {
    id: makeId('divisionMember'),
    division_id: morning,
    user_id: assistant
  })
  await insert(sql, 'scope_roles', {
    id: makeId('scopeRole'),
    user_id: assistant,
    scope_type: 'division',
    scope_id: morning,
    role: 'coach',
    is_head_coach: false
  })

  // Who does what.
  const role = async (
    reader: HeroReader,
    kind: string,
    scope: string,
    name: string,
    head = false
  ): Promise<void> => {
    await insert(sql, 'scope_roles', {
      id: makeId('scopeRole'),
      user_id: id(reader),
      scope_type: kind,
      scope_id: scope,
      role: name,
      is_head_coach: head
    })
  }
  await role('manager', 'team', team, 'admin')
  await role('manager', 'team', team, 'coach', true)
  await role('manager', 'division', division, 'admin')
  await role('manager', 'league', league, 'admin')
  await role('manager', 'league', harbor, 'admin')
  await role('manager', 'league', cove, 'admin')
  // A division leaves its league only with an administrator of its own.
  for (const own of [morning, evening, lone])
    await role('manager', 'division', own, 'admin')
  await role('coach', 'league', harbor, 'videographer')
  await role('coach', 'division', morning, 'coach')
  await role('coach', 'team', team, 'coach')
  await role('coach', 'team', team, 'songkeeper')
  await role('relative', 'team', opponent, 'admin')
  for (const reader of ['player', 'teammate'] as const)
    await insert(sql, 'memberships', {
      id: makeId('membership'),
      user_id: id(reader),
      team_id: team,
      role: 'member',
      is_player: true,
      jersey: '7',
      positions: ['P']
    })
  await insert(sql, 'user_links', {
    id: makeId('userLink'),
    user_id: id('relative'),
    related_user_id: id('player'),
    kind: 'guardian',
    can_manage: true
  })
  await insert(sql, 'follows', {
    user_id: id('manager'),
    group_type: 'team',
    group_id: opponent
  })
  await insert(sql, 'chat_user_blocks', {
    blocker_user_id: id('manager'),
    blocked_user_id: id('outsider')
  })

  // Three games played, the last with a video and a replay, and three to come.
  const games = new Map<number, string>()
  for (const [week, scores] of [
    [-3, [2, 5]],
    [-2, [6, 1]],
    [-1, [4, 3]],
    [1, null],
    [2, null],
    [3, null]
  ] as Array<[number, [number, number] | null]>) {
    const game = makeId('game')
    games.set(week, game)
    await insert(sql, 'games', {
      id: game,
      home_team_id: team,
      away_team_id: opponent,
      division_id: division,
      start_at: new Date(Date.now() + week * 7 * DAY).toISOString(),
      timezone: 'UTC',
      venue: 'Demo Park',
      status: scores === null ? 'scheduled' : 'final',
      home_score: scores?.[0] ?? null,
      away_score: scores?.[1] ?? null
    })
  }
  const finished = games.get(-1)!
  await update(
    sql,
    'games',
    { '"currentPlay"': JSON.stringify({ teamStation: {} }) },
    { id: finished }
  )
  await insert(sql, 'videos', {
    id: makeId('video'),
    game_id: finished,
    kind: 'program',
    title: 'Demo Hawks and Demo Owls',
    storage: 'local',
    status: 'ready',
    start_at: new Date(Date.now() - 7 * DAY).toISOString(),
    start_at_source: 'manual',
    duration_sec: 7200
  })
  const { rows } = await sql('select ts_ensure_gumbo_id($1) as id', [
    id('player')
  ])
  await insert(sql, 'game_player_stats', {
    id: makeId('gamePlayerStats'),
    game_id: finished,
    gumbo_id: rows[0].id,
    team_id: team,
    pa: 4,
    ab: 3,
    h: 2,
    singles: 1,
    doubles: 1,
    bb: 1,
    r: 1,
    rbi: 2,
    computed_at: new Date().toISOString()
  })

  // What the app itself stores, through its API.
  const baseUrl = stackApi(ctx)
  const as = async (reader: HeroReader): Promise<TeamStationClient> =>
    new TeamStationClient({
      baseUrl,
      token: await apiToken(baseUrl, of(reader))
    })
  const api = await as('manager')
  const image = {
    contentType: 'image/png',
    base64: readFileSync(pictures.photo).toString('base64')
  }
  await api.setAccountPhoto(image)
  await api.updateGroup({ kind: 'team', id: team }, { picture: { image } })
  await api.createApiKey({ name: 'Demo display', permissions: ['team:read'] })
  const invited = ctx.address('hero-guest')
  await api.addPerson('team', team, invited)
  const opposing = await as('relative')
  await opposing.proposeGame({
    sender: { kind: 'team', id: opponent },
    game: {
      homeTeamId: team,
      awayTeamId: opponent,
      divisionId: null,
      startAt: new Date(Date.now() + 30 * DAY).toISOString(),
      venue: 'Demo Park',
      outsideTournament: null,
      exhibition: false,
      timezone: 'UTC',
      status: 'scheduled'
    },
    idempotencyKey: makeId('game')
  })
  await insert(sql, 'league_sponsor_credits', {
    league_id: league,
    event_slots: 1
  })
  const upload = async (
    purpose: 'rowLogo' | 'rowBackground'
  ): Promise<string> =>
    (
      await api.uploadSponsorMedia(
        league,
        purpose,
        'image/png',
        new Uint8Array(readFileSync(pictures[purpose]))
      )
    ).mediaId
  await api.addSponsorRow(league, {
    logoMediaId: await upload('rowLogo'),
    backgroundMediaId: await upload('rowBackground'),
    title: 'Demo Outfitters',
    message: 'Bats and gloves for the season',
    url: 'https://sponsor.example.test',
    textColor: 'white',
    // Between the last game played and the next.
    startsAt: new Date(Date.now() + HOUR).toISOString()
  })

  // The city Location finds, whatever part of its name is typed.
  for (const query of ['Willow Woods', 'willow woods'])
    await stackControl(ctx).call('PUT', 'places', {
      query,
      answer: {
        id: 'e2e-hero-willow-woods',
        displayName: { text: 'Willow Woods' },
        formattedAddress: 'Willow Woods, Demo Region, US',
        location: { latitude: 30, longitude: -97 },
        addressComponents: [
          { longText: 'Willow Woods', types: ['locality'] },
          { longText: 'Demo Region', types: ['administrative_area_level_1'] },
          { longText: 'US', types: ['country'] }
        ]
      }
    })

  const person = (
    reader: HeroReader,
    name: string
  ): HeroWorld['people'][HeroReader] => {
    const [first, last] = name.split(' ')
    return { userId: id(reader), name, short: `${first} ${last[0]}` }
  }
  return {
    world,
    hero: {
      team: {
        id: team,
        name: 'Demo Thunderbird Hawks of the Valley',
        place: 'Silverbrook, Demo Region, US'
      },
      opponent: { id: opponent, name: 'Demo Owls', place: '' },
      division: {
        id: division,
        name: 'Spring Weekends',
        place: 'Time frame: Spring 2027'
      },
      league: {
        id: league,
        name: 'Demo League',
        place: 'Silverbrook, Demo Region, US'
      },
      groups: {
        harbor: { id: harbor, name: 'Demo Harbor League' },
        season: { id: season, name: 'Summer 2027' },
        morning: { id: morning, name: 'Morning Weekends' },
        evening: { id: evening, name: 'Evening Weekends' },
        gulls: { id: gulls, name: 'Demo Gulls' },
        terns: { id: terns, name: 'Demo Terns' },
        cove: { id: cove, name: 'Demo Cove League' },
        lone: { id: lone, name: 'Cove Weekends' }
      },
      comingGame: games.get(1)!,
      finishedGame: finished,
      people: {
        manager: person('manager', 'Babe Ruth'),
        coach: person('coach', 'Mike Trout'),
        outsider: person('outsider', 'Tim Raines'),
        player: person('player', 'Christopher Mathewson'),
        teammate: person('teammate', 'Mookie Betts'),
        relative: person('relative', 'Lou Gehrig'),
        assistant: { userId: assistant, name: 'Stan Musial', short: 'Stan M' }
      },
      firstSeason: FIRST_SEASON,
      invited,
      noGames: quiet,
      privacyRow: 'Player Name Privacy',
      blocked: 'Tim Raines',
      apiKey: 'Demo display',
      newAddress: ctx.address('hero-second')
    }
  }
}

/** The steps' page on a stack: a browser for each reader, opened when needed. */
export class HeroStack extends HeroDriver {
  private readonly browsers = new Map<HeroReader | null, WebSession>()
  private reader: HeroReader | null | undefined
  /** Called before a reader's page is left for another's. */
  leaving?: () => Promise<void>
  /** When the last code was asked for, so that an older one is not read. */
  private since = Date.now()

  constructor(
    private readonly ctx: HarnessContext,
    private readonly size: { width: number; height: number },
    /** Reads the last code mailed to an address since a time. */
    private readonly mailed: (address: string, since: number) => Promise<string>
  ) {
    super(20_000)
  }

  /** The browser on show. */
  get web(): WebSession {
    const web = this.browsers.get(this.reader ?? null)
    if (web === undefined) throw new Error('No page is open yet')
    return web
  }

  protected async evaluate<A extends unknown[], R>(
    fn: (...args: A) => R,
    ...args: A
  ): Promise<Awaited<R>> {
    return await this.web.web.evaluate(fn, ...args)
  }

  protected async press({ x, y }: Point): Promise<void> {
    await this.web.m.tapOnPoint({ point: `${Math.round(x)},${Math.round(y)}` })
  }

  protected async drag(from: Point, to: Point): Promise<void> {
    await this.web.m.dragPath({
      points: [from, to].map(
        ({ x, y }) => `${Math.round(x)}, ${Math.round(y)}`
      ),
      duration: 500
    })
  }

  protected async install(
    kind: string,
    action: 'defer' | 'fail' | 'hold-then-fail'
  ): Promise<string> {
    const { rule } = (await stackControl(this.ctx).call('PUT', 'rules', {
      class: kind,
      action
    })) as { rule: { id: string } }
    return rule.id
  }

  protected async holds(id: string): Promise<number> {
    const { rules } = (await stackControl(this.ctx).call('GET', 'rules')) as {
      rules: Array<{ id: string; held: number }>
    }
    return rules.find(one => one.id === id)?.held ?? 0
  }

  protected async clearRule(id: string): Promise<void> {
    await stackControl(this.ctx).call('DELETE', `rules/${id}`)
  }

  async open(path: string, reader: HeroReader | null): Promise<void> {
    const origin = this.ctx.stack.origin.replace(/\/+$/, '')
    // The page left behind asks for nothing that a rule could take.
    if (this.reader !== undefined && this.reader !== reader) {
      await this.leaving?.()
      await this.web.m.openLink({ link: 'about:blank' })
    }
    this.reader = reader
    if (!this.browsers.has(reader)) {
      const web = await this.ctx.browser(this.size)
      this.browsers.set(reader, web)
      if (reader !== null) {
        await web.m.openLink({ link: `${origin}/sign-in` })
        const account = await this.ctx.signIn(ROLES[reader], web.m)
        // The manager signs in by mailed codes: Account offers to set a
        // password, where the world's own have one to sign in with.
        if (reader === 'manager')
          await update(
            stackSql(this.ctx),
            'users',
            { password_hash: null },
            { id: account.userId }
          )
      }
    }
    await this.web.m.openLink({ link: `${origin}${path}` })
    // This browser gives a scroll bar 15 points of the page, so one that comes
    // or goes moves everything; a phone's lies over it, and so do a Mac's.
    await this.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = '* { scrollbar-width: none !important }'
      document.head.append(style)
    })
    this.since = Date.now()
  }

  async codeFor(address: string): Promise<string> {
    return await this.mailed(address, this.since)
  }

  /** Lets every request go and closes the browsers. */
  async close(): Promise<void> {
    await this.clear()
    for (const web of this.browsers.values()) await web.close()
    this.browsers.clear()
    this.reader = undefined
  }
}
