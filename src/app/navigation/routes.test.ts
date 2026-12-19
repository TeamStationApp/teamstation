import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Pushed } from '../App'
import {
  isCreationRoute,
  legacyDivisionPath,
  parseDevRoute,
  parseRoute,
  type Route,
  routePath,
  safeNext,
  withoutTab
} from './routes'
import { presentationOf, screenIdentity } from './screenIdentity'

/** Every route survives being written down and read back. */
const roundTrip = (route: Route): Route => {
  const [pathname, search] = routePath(route).split('?')
  return parseRoute(pathname ?? '/', search ?? '')
}

describe('addresses', function () {
  it('carries a saved filter’s time zone through the umpire schedule’s address', () => {
    const route = {
      name: 'umpireSchedule',
      id: 'lea_demo',
      pill: 'schedule',
      view: 'umpire',
      priorDivisions: 'true',
      days: '0,1,2,3,4',
      from: '17:00',
      to: '23:59',
      timezone: 'America/Los_Angeles'
    } as const
    expect(routePath(route)).equals(
      '/umpires/lea_demo?pill=schedule&view=umpire&priorDivisions=true&days=0%2C1%2C2%2C3%2C4&from=17%3A00&to=23%3A59&timezone=America%2FLos_Angeles'
    )
    expect(roundTrip(route)).deep.equals(route)
    expect(
      parseRoute('/umpires/lea_demo', 'timezone=America%2FChicago')
    ).deep.equals({
      name: 'umpireSchedule',
      id: 'lea_demo',
      pill: 'schedule',
      view: 'umpire',
      timezone: 'America/Chicago'
    })
    expect(
      routePath({ name: 'umpireSchedule', id: 'lea_demo', days: '5' })
    ).equals('/umpires/lea_demo?days=5')
  })
  it('carries the umpire schedule’s sort for the visit through its address, none included', () => {
    const route = {
      name: 'umpireSchedule',
      id: 'lea_demo',
      pill: 'schedule',
      view: 'league',
      sort: 'date,-division'
    } as const
    expect(routePath(route)).equals(
      '/umpires/lea_demo?pill=schedule&view=league&sort=date%2C-division'
    )
    expect(roundTrip(route)).deep.equals(route)
    const none = { ...route, sort: 'none' } as const
    expect(routePath(none)).equals(
      '/umpires/lea_demo?pill=schedule&view=league&sort=none'
    )
    expect(roundTrip(none)).deep.equals(none)
    // What a hand-edited link holds is carried as it is; the screen reads it.
    expect(parseRoute('/umpires/lea_demo', 'sort=bogus,division')).deep.equals({
      name: 'umpireSchedule',
      id: 'lea_demo',
      pill: 'schedule',
      view: 'umpire',
      sort: 'bogus,division'
    })
    expect(
      routePath({
        name: 'umpireSchedule',
        id: 'lea_demo',
        filter: 'none',
        sort: 'certification'
      })
    ).equals('/umpires/lea_demo?filter=none&sort=certification')
  })
  it('writes and reads Practice Scoring’s two addresses, each a screen of its own', () => {
    expect(routePath({ name: 'practiceSetup' })).equals('/practice-scoring')
    expect(routePath({ name: 'practiceGame' })).equals('/practice-scoring/game')
    for (const route of [
      { name: 'practiceSetup' },
      { name: 'practiceGame' }
    ] as const)
      expect(roundTrip(route)).deep.equals(route)
    // Anything else under it opens setup.
    for (const path of ['/practice-scoring/other', '/practice-scoring/game/x'])
      expect(parseRoute(path)).deep.equals({ name: 'practiceSetup' })

    const game = (start: number): Pushed =>
      ({ name: 'practiceGame', start }) as unknown as Pushed
    expect(screenIdentity({ name: 'practiceSetup' })).equals('practiceSetup')
    // The next Start's game is another screen, not the last one again.
    expect(screenIdentity(game(1))).equals(screenIdentity(game(1)))
    expect(screenIdentity(game(1))).not.equals(screenIdentity(game(2)))
    expect(presentationOf({ name: 'practiceSetup' })).equals('push')
    expect(presentationOf(game(1))).equals('cover')
  })
  it('opens Umpire Management Notifications from its address, a screen of its league', () => {
    const route = { name: 'umpireNotifications', id: 'lea_demo' } as const
    expect(routePath(route)).equals(
      '/groups/league/lea_demo/umpire-notifications'
    )
    expect(roundTrip(route)).deep.equals(route)
    expect(screenIdentity(route)).equals(
      screenIdentity({ name: 'umpireNotifications', id: 'lea_demo' })
    )
    expect(screenIdentity(route)).not.equals(
      screenIdentity({ name: 'umpireNotifications', id: 'lea_other' })
    )
  })
  it('carries the game the umpire schedule opens on through its address', () => {
    const route = {
      name: 'umpireSchedule',
      id: 'lea_demo',
      pill: 'schedule',
      view: 'league',
      game: 'gam_demo'
    } as const
    expect(routePath(route)).equals(
      '/umpires/lea_demo?pill=schedule&view=league&game=gam_demo'
    )
    expect(roundTrip(route)).deep.equals(route)
    expect(
      routePath({ name: 'umpireSchedule', id: 'lea_demo', game: 'gam_demo' })
    ).equals('/umpires/lea_demo?game=gam_demo')
  })
  it('keeps the umpire schedule’s game only when it is a game id, so a bad one opens on the next game (2.harness-review.2)', () => {
    for (const bad of ['abc', 'gam_', 'lea_demo', 'gam_a b', ''])
      expect(
        parseRoute(
          '/umpires/lea_demo',
          `?view=league&game=${encodeURIComponent(bad)}`
        )
      ).deep.equals({
        name: 'umpireSchedule',
        id: 'lea_demo',
        pill: 'schedule',
        view: 'league'
      })
    expect(
      parseRoute('/umpires/lea_demo', '?view=league&game=gam_Ab-9_x')
    ).deep.include({ game: 'gam_Ab-9_x' })
  })
  it('carries the umpire schedule’s chosen no-filter through its address, and nothing else for filter (6.harness-review.3)', () => {
    const route = {
      name: 'umpireSchedule',
      id: 'lea_demo',
      pill: 'schedule',
      view: 'umpire',
      filter: 'none'
    } as const
    expect(routePath(route)).equals(
      '/umpires/lea_demo?pill=schedule&view=umpire&filter=none'
    )
    expect(roundTrip(route)).deep.equals(route)
    expect(parseRoute('/umpires/lea_demo', 'filter=all')).deep.equals({
      name: 'umpireSchedule',
      id: 'lea_demo',
      pill: 'schedule',
      view: 'umpire'
    })
  })
  it('writes and reads User Management, its tabs and another person’s account', () => {
    expect(routePath({ name: 'userManagement' })).equals('/node/users')
    expect(routePath({ name: 'userManagement', tab: 'logins' })).equals(
      '/node/users'
    )
    expect(routePath({ name: 'userManagement', tab: 'sessions' })).equals(
      '/node/users?tab=sessions'
    )
    for (const route of [
      { name: 'userManagement' },
      { name: 'userManagement', tab: 'sessions' },
      { name: 'userManagement', tab: 'users' },
      { name: 'adminAccount', userId: 'usr_1111111111111111111112' }
    ] as const)
      expect(roundTrip(route)).deep.equals(route)
    expect(parseRoute('/node/users', 'tab=logins')).deep.equals({
      name: 'userManagement'
    })
    expect(parseRoute('/node/users', 'tab=elsewhere')).deep.equals({
      name: 'userManagement'
    })
    expect(parseRoute('/node/users/101/account')).deep.equals({
      name: 'adminAccount',
      userId: 'usr_111111111111111111112k'
    })
    expect(parseRoute('/node/users/nobody/account')).deep.equals({
      name: 'userManagement',
      tab: 'users'
    })
    expect(parseRoute('/node')).deep.equals({ name: 'nodeAdministration' })
  })

  it('writes and reads Add People opened by Add Admin, with or without a team return', () => {
    expect(
      routePath({
        name: 'groupAddPeople',
        kind: 'division',
        id: 'sea_regular',
        role: 'admin'
      })
    ).equals('/groups/division/sea_regular/settings/people?role=admin')
    for (const route of [
      {
        name: 'groupAddPeople',
        kind: 'league',
        id: 'lea_a',
        role: 'admin'
      },
      {
        name: 'groupAddPeople',
        kind: 'team',
        id: 'tem_hawks',
        role: 'admin',
        teamReturn: { id: 'tem_hawks', address: 'team', tab: 'team' }
      },
      { name: 'groupAddPeople', kind: 'division', id: 'sea_regular' }
    ] as Route[])
      expect(roundTrip(route)).deep.equals(route)
    // Only admin is a role Add People opens with.
    expect(
      parseRoute('/groups/division/sea_regular/settings/people', 'role=coach')
    ).deep.equals({
      name: 'groupAddPeople',
      kind: 'division',
      id: 'sea_regular'
    })
  })

  it('round-trips team return context on every settings child', () => {
    for (const name of [
      'groupLocation',
      'groupAddPeople',
      'groupInvites'
    ] as const) {
      const route = {
        name,
        kind: 'team' as const,
        id: 'canonical',
        teamReturn: { id: 'alias', address: 'team' as const, tab: 'schedule' }
      }
      expect(roundTrip(route)).deep.equals(route)
    }
  })
  it("writes and reads a team's Add Player, which no division or league has", () => {
    const route: Route = {
      name: 'teamAddPlayer',
      kind: 'team',
      id: 'tem 1',
      teamReturn: { id: 'alias', address: 'group', tab: 'roster' }
    }
    expect(routePath(route).split('?')[0]).equals(
      '/groups/team/tem%201/settings/add-player'
    )
    expect(roundTrip(route)).deep.equals(route)
    for (const kind of ['division', 'league'] as const)
      expect(
        parseRoute(`/groups/${kind}/g1/settings/add-player`, '')
      ).deep.include({ name: 'groupSettings', kind, id: 'g1' })
  })
  it("writes and reads a team's Create Player, which no division or league has", () => {
    const route: Route = {
      name: 'teamCreatePlayer',
      kind: 'team',
      id: 'tem 1',
      teamReturn: { id: 'alias', address: 'team', tab: 'roster' }
    }
    expect(routePath(route).split('?')[0]).equals(
      '/groups/team/tem%201/settings/create-player'
    )
    expect(roundTrip(route)).deep.equals(route)
    expect(
      roundTrip({ name: 'teamCreatePlayer', kind: 'team', id: 'tem1' })
    ).deep.equals({ name: 'teamCreatePlayer', kind: 'team', id: 'tem1' })
    for (const kind of ['division', 'league'] as const)
      expect(
        parseRoute(`/groups/${kind}/g1/settings/create-player`, '')
      ).deep.include({ name: 'groupSettings', kind, id: 'g1' })
  })
  it('opens a division’s settings at the address its date range once had', () => {
    // Older apps and answers still link it; the dates are a row there now.
    expect(
      parseRoute('/groups/division/sea%201/settings/time-frame', '')
    ).deep.equals({ name: 'groupSettings', kind: 'division', id: 'sea 1' })
    // A team return is a team's; a division carries none.
    expect(
      parseRoute('/groups/division/sea1/settings/time-frame', 'team=alias')
    ).deep.equals({ name: 'groupSettings', kind: 'division', id: 'sea1' })
    for (const kind of ['team', 'league'] as const)
      expect(
        parseRoute(`/groups/${kind}/g1/settings/time-frame`, '')
      ).deep.include({ name: 'groupSettings', kind, id: 'g1' })
  })
  it('round-trips a division’s and a team’s Playing Time Rules, which a league has none of', () => {
    for (const kind of ['division', 'team'] as const) {
      const route: Route = { name: 'playingTimeRules', kind, id: 'g 1' }
      expect(routePath(route)).equals(
        `/groups/${kind}/g%201/settings/playing-time`
      )
      expect(roundTrip(route)).deep.equals(route)
    }
    // A team's settings return is the settings' own, not the rules'.
    expect(
      parseRoute(
        '/groups/team/tem1/settings/playing-time',
        'teamId=alias&teamAddress=team'
      )
    ).deep.equals({ name: 'playingTimeRules', kind: 'team', id: 'tem1' })
    expect(
      parseRoute('/groups/league/lea1/settings/playing-time', '')
    ).deep.include({ name: 'groupSettings', kind: 'league', id: 'lea1' })
  })
  it('round-trips each level’s Game Rules, a season’s under its own address', () => {
    for (const kind of ['league', 'division', 'team'] as const) {
      const route: Route = { name: 'gameRules', kind, id: 'g 1' }
      expect(routePath(route)).equals(
        `/groups/${kind}/g%201/settings/game-rules`
      )
      expect(roundTrip(route)).deep.equals(route)
    }
    const season: Route = { name: 'gameRules', kind: 'season', id: 'szn_1' }
    expect(routePath(season)).equals('/seasons/szn_1/settings/game-rules')
    expect(roundTrip(season)).deep.equals(season)
    // `/groups/season/…` is a division's old address.
    expect(
      parseRoute(
        legacyDivisionPath('/groups/season/sea_1/settings/game-rules'),
        ''
      )
    ).deep.equals({ name: 'gameRules', kind: 'division', id: 'sea_1' })
    expect(screenIdentity(season)).not.equals(
      screenIdentity({ name: 'gameRules', kind: 'season', id: 'szn_2' })
    )
    expect(screenIdentity(season)).not.equals(
      screenIdentity({ name: 'gameRules', kind: 'league', id: 'szn_1' })
    )
  })
  it('round-trips team settings return addresses, including aliases and selected sections', () => {
    for (const address of ['team', 'group'] as const)
      for (const tab of [undefined, 'schedule', 'roster']) {
        const route: Route = {
          name: 'groupSettings',
          kind: 'team',
          id: 'canonical',
          teamReturn: {
            id: 'alias / 2',
            address,
            ...(tab == null ? {} : { tab })
          }
        }
        expect(roundTrip(route)).deep.equals(route)
      }
    for (const query of [
      'teamId=a&teamAddress=other',
      'teamId=&teamAddress=team',
      'teamAddress=team'
    ])
      expect(parseRoute('/groups/team/a/settings', query)).deep.equals({
        name: 'groupSettings',
        kind: 'team',
        id: 'a'
      })
    expect(
      parseRoute(
        '/groups/division/a/settings',
        'teamId=a&teamAddress=team&teamTab=stats'
      )
    ).deep.equals({ name: 'groupSettings', kind: 'division', id: 'a' })
    expect(
      routePath({
        name: 'groupSettings',
        kind: 'division',
        id: 'a',
        teamReturn: { id: 'a', address: 'team' }
      })
    ).equals('/groups/division/a/settings')
  })
  it('round-trips the separate game settings screen and the Home division tabs and schedule filters', () => {
    for (const route of [
      { name: 'gameSettings', gameId: 'game one/2' },
      {
        name: 'group',
        kind: 'division',
        id: 'division one/2',
        tab: 'teams',
        when: 'all'
      },
      { name: 'group', kind: 'division', id: 'division one/2', tab: 'stats' }
    ] as const)
      expect(roundTrip(route)).deep.equals(route)
    expect(routePath({ name: 'gameSettings', gameId: 'game_demo' })).equals(
      '/games/game_demo/settings'
    )
  })
  it('preserves bounded OAuth interaction and native approval paths', () => {
    const handle = 'a'.repeat(43)
    for (const route of [
      { name: 'oauthApprove', uid: 'request-1' },
      { name: 'oauthNative', handle }
    ] as const) {
      expect(parseRoute(routePath(route))).deep.equals(route)
    }
    for (const path of [
      '/oauth/unknown/id',
      '/oauth/approve',
      '/oauth/approve/a/b',
      '/oauth/native-approval/short',
      '/oauth/approve/%2f'
    ])
      expect(parseRoute(path)).deep.equals({ name: 'home' })
  })
  it('round-trips creation, public profiles, linking, settings and notifications including parent context', () => {
    const routes: Route[] = [
      { name: 'discover' },
      { name: 'discover', kind: 'division', follow: true },
      { name: 'discover', kind: 'league' },
      { name: 'group', kind: 'team', id: 'team_demo' },
      { name: 'groupSettings', kind: 'division', id: 'division_demo' },
      {
        name: 'createGroup',
        kind: 'team',
        parent: { kind: 'division', id: 'division_demo' }
      },
      {
        name: 'createGroup',
        kind: 'team',
        custodian: { kind: 'league', id: 'league_demo' }
      },
      {
        name: 'groupLink',
        kind: 'team',
        id: 'team_demo',
        targetKind: 'division',
        relationship: 'participation',
        direction: 'parents'
      },
      { name: 'notifications' },
      { name: 'notification', id: 'request_demo' },
      { name: 'promoteExternal', id: 'external_demo' }
    ]
    for (const route of routes) expect(roundTrip(route)).deep.equals(route)
    expect(parseRoute('/create/player')).deep.equals({ name: 'home' })
    expect(parseRoute('/groups/team')).deep.equals({ name: 'home' })
  })
  it('lists the assessments and drafts of one season, and opens the league with none named', () => {
    for (const [name, page] of [
      ['leagueAssessments', 'assessments'],
      ['leagueDrafts', 'drafts']
    ] as const) {
      const address = `/groups/league/lea_1/${page}`
      const list = { name, leagueId: 'lea_1', seasonId: 'szn_1' }
      expect(parseRoute(address, '?season=szn_1')).deep.equals(list)
      expect(routePath(list)).equals(`${address}?season=szn_1`)
      // No season, or a 1.x one, which is a division.
      for (const search of ['', '?season=', '?season=sea_1'])
        for (const path of [address, `${address}/`])
          expect(parseRoute(path, search), path + search).deep.equals({
            name: 'group',
            kind: 'league',
            id: 'lea_1'
          })
      // A record's address names no season, and drops one it is given.
      const record = { name, leagueId: 'lea_1', recordId: 'one' }
      expect(routePath(record)).equals(`${address}/one`)
      expect(parseRoute(`${address}/one`, '?season=szn_1')).deep.equals(record)
      expect(
        new Set([
          screenIdentity(list),
          screenIdentity({ ...list, seasonId: 'szn_2' }),
          screenIdentity(record)
        ]).size
      ).equals(3)
    }
  })
  it('reads and writes a season, its settings and Create Season', () => {
    const routes: Array<[Route, string]> = [
      [{ name: 'season', seasonId: 'szn_1' }, '/seasons/szn_1'],
      [
        { name: 'seasonSettings', seasonId: 'szn_1' },
        '/seasons/szn_1/settings'
      ],
      [{ name: 'seasonPlayers', seasonId: 'szn_1' }, '/seasons/szn_1/players'],
      [
        { name: 'createSeason', leagueId: 'lea_1' },
        '/create/season?league=lea_1'
      ],
      [
        {
          name: 'createGroup',
          kind: 'division',
          parent: { kind: 'league', id: 'lea_1' },
          seasonId: 'szn_1'
        },
        '/create/division?parentKind=league&parentId=lea_1&seasonId=szn_1'
      ],
      [
        {
          name: 'groupLink',
          kind: 'league',
          id: 'lea_1',
          targetKind: 'division',
          relationship: 'parent',
          direction: 'children',
          seasonId: 'szn_1'
        },
        '/groups/league/lea_1/link?target=division&relationship=parent&direction=children&seasonId=szn_1'
      ]
    ]
    for (const [route, path] of routes) {
      expect(routePath(route), path).equals(path)
      expect(roundTrip(route), path).deep.equals(route)
    }
    for (const name of [
      'season',
      'seasonSettings',
      'seasonPlayers',
      'createSeason'
    ])
      expect(isCreationRoute({ name }), name).equals(true)
    // Its dates are a row of its settings: their old address opens them.
    expect(parseRoute('/seasons/szn_1/settings/time-frame')).deep.equals({
      name: 'seasonSettings',
      seasonId: 'szn_1'
    })
    // Anything else under a season is the season.
    expect(parseRoute('/seasons/szn_1/standings')).deep.equals({
      name: 'season',
      seasonId: 'szn_1'
    })
    // Only a season's id: anything else is no season address.
    expect(parseRoute('/seasons/abc123')).deep.equals({ name: 'home' })
    expect(parseRoute('/seasons/abc123/settings')).deep.equals({ name: 'home' })
    expect(parseRoute('/seasons/abc123/players')).deep.equals({ name: 'home' })
    expect(parseRoute('/seasons')).deep.equals({ name: 'home' })
    expect(parseRoute('/create/season', '?league=')).deep.equals({
      name: 'createGroup',
      kind: 'division'
    })
    // A season goes only with a division, and only as a season's id.
    expect(
      parseRoute('/create/team', '?parentKind=league&parentId=l&seasonId=szn_1')
    ).deep.equals({
      name: 'createGroup',
      kind: 'team',
      parent: { kind: 'league', id: 'l' }
    })
    expect(
      parseRoute('/create/division', '?parentKind=league&parentId=l&seasonId=x')
    ).deep.equals({
      name: 'createGroup',
      kind: 'division',
      parent: { kind: 'league', id: 'l' }
    })
    expect(
      parseRoute(
        '/groups/league/l/link',
        '?target=division&relationship=parent&direction=children&seasonId=sea_1'
      )
    ).deep.equals({
      name: 'groupLink',
      kind: 'league',
      id: 'l',
      targetKind: 'division',
      relationship: 'parent',
      direction: 'children'
    })
  })
  it('reads the home screen from the root', function () {
    expect(parseRoute('/')).deep.equals({ name: 'home' })
    expect(parseRoute('')).deep.equals({ name: 'home' })
  })

  it('reads and writes the scoring choices page, retaining old links and the scorer address', function () {
    expect(parseRoute('/games/g1/score-game')).deep.equals({
      name: 'scoreOptions',
      gameId: 'g1'
    })
    expect(parseRoute('/games/g1', 'tab=score')).deep.equals({
      name: 'scoreOptions',
      gameId: 'g1'
    })
    expect(routePath({ name: 'game', gameId: 'g1', tab: 'score' })).equals(
      '/games/g1/score-game'
    )
    expect(roundTrip({ name: 'scoreOptions', gameId: 'g1' })).deep.equals({
      name: 'scoreOptions',
      gameId: 'g1'
    })
    expect(parseRoute('/games/g1/score')).deep.equals({
      name: 'scoreGame',
      gameId: 'g1'
    })
    expect(routePath({ name: 'scoreGame', gameId: 'g1' })).equals(
      '/games/g1/score'
    )
  })

  it("reads and writes a game's replay", function () {
    expect(parseRoute('/games/g1/replay')).deep.equals({
      name: 'gameReplay',
      gameId: 'g1'
    })
    expect(routePath({ name: 'gameReplay', gameId: 'g1' })).equals(
      '/games/g1/replay'
    )
  })

  it('reads and writes a game scoreboard override dashboard', function () {
    expect(parseRoute('/games/g1/scoreboard-override')).deep.equals({
      name: 'scoreboardOverride',
      gameId: 'g1'
    })
    expect(routePath({ name: 'scoreboardOverride', gameId: 'g1' })).equals(
      '/games/g1/scoreboard-override'
    )
    expect(roundTrip({ name: 'scoreboardOverride', gameId: 'g1' })).deep.equals(
      { name: 'scoreboardOverride', gameId: 'g1' }
    )
  })

  it('carries a game, its video and the moment in it', function () {
    expect(parseRoute('/games/gam_1', 'video=vid_2&t=734')).deep.equals({
      name: 'game',
      gameId: 'gam_1',
      tab: 'watch',
      videoId: 'vid_2',
      at: 734
    })
  })

  it('writes that address back exactly', function () {
    expect(
      routePath({
        name: 'game',
        gameId: 'gam_1',
        tab: 'watch',
        videoId: 'vid_2',
        at: 734
      })
    ).equals('/games/gam_1?video=vid_2&t=734')
  })

  it('carries the angles showing at once, in the order they are laid out', function () {
    expect(
      parseRoute('/games/gam_1', 'angles=a,b,c,d&audio=b&zoom=c')
    ).deep.equals({
      name: 'game',
      gameId: 'gam_1',
      tab: 'watch',
      videoId: undefined,
      at: undefined,
      angles: ['a', 'b', 'c', 'd'],
      audio: 'b',
      zoom: 'c'
    })
  })

  it('writes an arrangement back as a link somebody can send', function () {
    expect(
      routePath({
        name: 'game',
        gameId: 'gam_1',
        angles: ['a', 'b', 'c', 'd'],
        audio: 'b',
        zoom: 'c'
      })
    ).equals('/games/gam_1?angles=a%2Cb%2Cc%2Cd&audio=b&zoom=c')
  })

  it('never draws more than four, whatever the address asks for', function () {
    const route = parseRoute('/games/gam_1', 'angles=a,b,c,d,e,f')
    expect(route.name === 'game' ? route.angles : []).deep.equals([
      'a',
      'b',
      'c',
      'd'
    ])
  })

  it('drops empty entries rather than opening a tile with no video', function () {
    const route = parseRoute('/games/gam_1', 'angles=a,,b,')
    expect(route.name === 'game' ? route.angles : []).deep.equals(['a', 'b'])
  })

  it('ignores a sound or a zoom with no angles to apply them to', function () {
    expect(parseRoute('/games/gam_1', 'audio=b&zoom=c')).deep.equals({
      name: 'game',
      gameId: 'gam_1',
      tab: undefined,
      videoId: undefined,
      at: undefined
    })
  })

  it('reads and writes DJ Game at /games/<id>/dj (U28)', function () {
    expect(parseRoute('/games/g1/dj')).deep.equals({
      name: 'djGame',
      gameId: 'g1'
    })
    expect(routePath({ name: 'djGame', gameId: 'g1' })).equals('/games/g1/dj')
  })

  it('reads and writes Coach Game at /games/<id>/coach/<teamId> (U26)', function () {
    expect(parseRoute('/games/g1/coach/tea_1')).deep.equals({
      name: 'coachGame',
      gameId: 'g1',
      teamId: 'tea_1'
    })
    expect(
      routePath({ name: 'coachGame', gameId: 'g1', teamId: 'tea_1' })
    ).equals('/games/g1/coach/tea_1')
    // Without a team it is the game itself.
    expect(parseRoute('/games/g1/coach').name).equals('game')
  })

  it('round-trips every kind of screen', function () {
    const routes: Route[] = [
      { name: 'scoreGame', gameId: 'g1' },
      { name: 'coachGame', gameId: 'g1', teamId: 'tea_1' },
      { name: 'gameReplay', gameId: 'g1' },
      { name: 'djGame', gameId: 'g1' },
      { name: 'home' },
      { name: 'videos', when: 'past' },
      { name: 'videos', when: 'all' },
      { name: 'schedule', when: 'past' },
      { name: 'schedule', when: 'upcoming' },
      { name: 'account' },
      { name: 'team', teamId: 'tea_1', tab: 'stats' },
      { name: 'division', divisionId: 'sea_1', tab: 'standings', when: 'all' },
      { name: 'league', leagueId: 'lea_1' },
      { name: 'join', code: 'demo2026' }
    ]
    for (const route of routes) {
      expect(roundTrip(route), routePath(route)).deep.equals(route)
    }
  })

  it('reads and writes a league’s times for a field beneath the field’s own address', function () {
    const route = {
      name: 'leagueFieldTimes',
      venueId: 'ven/1',
      fieldId: 'fld 1',
      leagueId: 'lea/1'
    } as const
    expect(routePath(route)).equals(
      '/venues/ven%2F1/fields/fld%201/leagues/lea%2F1'
    )
    expect(roundTrip(route)).deep.equals(route)
    // Read ahead of the field's branch, which takes any longer address.
    expect(parseRoute('/venues/ven_1/fields/fld_1/leagues/lea_1')).deep.equals({
      name: 'leagueFieldTimes',
      venueId: 'ven_1',
      fieldId: 'fld_1',
      leagueId: 'lea_1'
    })
    // The field's own address, and one naming no league, open the field.
    for (const path of [
      '/venues/ven_1/fields/fld_1',
      '/venues/ven_1/fields/fld_1/leagues'
    ])
      expect(parseRoute(path), path).deep.equals({
        name: 'venueField',
        venueId: 'ven_1',
        fieldId: 'fld_1'
      })
    expect(
      parseRoute('/venues/ven_1/fields/fld_1', 'leagueId=lea_1')
    ).deep.equals({
      name: 'venueField',
      venueId: 'ven_1',
      fieldId: 'fld_1',
      leagueId: 'lea_1'
    })
    expect(screenIdentity(route)).not.equals(
      screenIdentity({ ...route, leagueId: 'lea_2' })
    )
  })

  it('reads and writes Create API key at /account/api-keys/new', function () {
    expect(parseRoute('/account/api-keys/new')).deep.equals({
      name: 'apiKeyNew'
    })
    expect(routePath({ name: 'apiKeyNew' })).equals('/account/api-keys/new')
    expect(roundTrip({ name: 'apiKeyNew' })).deep.equals({ name: 'apiKeyNew' })
    expect(parseRoute('/account/api-keys')).deep.equals({ name: 'account' })
    expect(parseRoute('/account/api-keys/new/more')).deep.equals({
      name: 'account'
    })
  })

  it('reads and writes Chat devices and linking at /chat/devices and /chat/link', function () {
    expect(parseRoute('/chat/devices')).deep.equals({ name: 'chatDevices' })
    expect(parseRoute('/chat/link')).deep.equals({ name: 'chatLink' })
    expect(routePath({ name: 'chatDevices' })).equals('/chat/devices')
    expect(routePath({ name: 'chatLink' })).equals('/chat/link')
    expect(roundTrip({ name: 'chatDevices' })).deep.equals({
      name: 'chatDevices'
    })
    expect(roundTrip({ name: 'chatLink' })).deep.equals({ name: 'chatLink' })
    expect(parseRoute('/chat/devices/more')).deep.equals({ name: 'home' })
  })

  it('reads and writes the chat list, a chat, its members and a new DM', function () {
    expect(parseRoute('/chat')).deep.equals({ name: 'chat' })
    expect(parseRoute('/chat/new')).deep.equals({ name: 'chatNew' })
    expect(parseRoute('/chat/cnv_abc')).deep.equals({
      name: 'conversation',
      conversationId: 'cnv_abc'
    })
    expect(parseRoute('/chat/cnv_abc/members')).deep.equals({
      name: 'chatMembers',
      conversationId: 'cnv_abc'
    })
    expect(parseRoute('/chat/cnv_abc/info')).deep.equals({
      name: 'chatInfo',
      conversationId: 'cnv_abc'
    })
    expect(routePath({ name: 'chatInfo', conversationId: 'cnv space' })).equals(
      '/chat/cnv%20space/info'
    )
    expect(parseRoute('/chat/new/info')).deep.equals({ name: 'home' })
    expect(parseRoute('/chat/cnv_abc/info/x')).deep.equals({ name: 'home' })
    for (const route of [
      { name: 'chatInfo' as const, conversationId: 'cnv_abc' },
      { name: 'chat' as const },
      { name: 'chatNew' as const },
      { name: 'conversation' as const, conversationId: 'cnv_abc' },
      { name: 'chatMembers' as const, conversationId: 'cnv_abc' }
    ]) {
      expect(roundTrip(route)).deep.equals(route)
    }
    expect(routePath({ name: 'chatMembers', conversationId: 'cnv_x' })).equals(
      '/chat/cnv_x/members'
    )
    // Nothing else under a chat, and no members of the fixed addresses.
    expect(parseRoute('/chat/cnv_abc/other')).deep.equals({ name: 'home' })
    expect(parseRoute('/chat/new/members')).deep.equals({ name: 'home' })
    expect(parseRoute('/chat/devices/members')).deep.equals({ name: 'home' })
    expect(parseRoute('/chat/cnv_abc/members/x')).deep.equals({ name: 'home' })
  })

  it('reads and writes the reported messages at /admin/chat/reports', function () {
    expect(parseRoute('/admin/chat/reports')).deep.equals({
      name: 'chatReports'
    })
    expect(routePath({ name: 'chatReports' })).equals('/admin/chat/reports')
    expect(roundTrip({ name: 'chatReports' })).deep.equals({
      name: 'chatReports'
    })
    for (const other of [
      '/admin',
      '/admin/chat',
      '/admin/chat/other',
      '/admin/other/reports',
      '/admin/chat/reports/x'
    ]) {
      expect(parseRoute(other), other).deep.equals({ name: 'home' })
    }
  })

  it('has no chat bench outside a phone build made for it', function () {
    // The web and the tests read `chatBenchPath.ts`, which has no bench.
    expect(parseRoute('/dev/chat-bench')).deep.equals({ name: 'home' })
    expect(parseRoute('/dev')).deep.equals({ name: 'home' })
    expect(routePath({ name: 'chatBench' })).equals('/')
  })

  it('reads the bench’s address where the build has one', function () {
    const path = '/dev/chat-bench'
    expect(parseDevRoute(['dev', 'chat-bench'], path)).deep.equals({
      name: 'chatBench'
    })
    expect(parseDevRoute(['dev', 'chat-bench'], undefined)).deep.equals({
      name: 'home'
    })
    expect(parseDevRoute(['dev', 'chat-bench', 'x'], path)).deep.equals({
      name: 'home'
    })
    expect(parseDevRoute(['dev', 'other'], path)).deep.equals({
      name: 'home'
    })
  })

  it('reads an invite link at the address PeerTube used', function () {
    // These links are already out there — `app.teamstation.app/i/demo2026` is
    // in mailboxes and on a team sheet — so the path is not ours to change.
    expect(parseRoute('/i/demo2026')).deep.equals({
      name: 'join',
      code: 'demo2026'
    })
    expect(routePath({ name: 'join', code: 'demo2026' })).equals('/i/demo2026')
    // PeerTube's longer form is read as well, because its own sign-in and
    // registration screens sent people through it.
    expect(parseRoute('/c/invite/demo2026')).deep.equals({
      name: 'join',
      code: 'demo2026'
    })
    expect(parseRoute('/video-channels/invite/demo2026')).deep.equals({
      name: 'join',
      code: 'demo2026'
    })
    // And a bare `/i` is not an invitation to anything.
    expect(parseRoute('/i')).deep.equals({ name: 'home' })
  })

  it('keeps the section a team or division link asked for', function () {
    expect(parseRoute('/teams/tea_1', '?tab=stats')).deep.equals({
      name: 'team',
      teamId: 'tea_1',
      tab: 'stats'
    })
    expect(parseRoute('/seasons/sea_1', '?tab=standings')).deep.equals({
      name: 'division',
      divisionId: 'sea_1',
      tab: 'standings',
      when: undefined
    })
    expect(
      parseRoute('/divisions/sea_1', '?tab=schedule&when=upcoming')
    ).deep.equals({
      name: 'division',
      divisionId: 'sea_1',
      tab: 'schedule',
      when: 'upcoming'
    })
    expect(
      routePath({ name: 'division', divisionId: 'sea_1', tab: 'teams' })
    ).equals('/divisions/sea_1?tab=teams')
  })

  it('carries the half of a game screen that is showing', function () {
    // The pill and the home card's button reach the same place, so they must
    // leave the same address behind: one of them wrote it and the other did
    // not, and a box score opened by pill could not be linked or reloaded.
    expect(
      routePath({ name: 'game', gameId: 'gam_1', tab: 'boxScore' })
    ).equals('/games/gam_1?tab=boxScore')
    expect(routePath({ name: 'game', gameId: 'gam_1', tab: 'watch' })).equals(
      '/games/gam_1?tab=watch'
    )
    expect(parseRoute('/games/gam_1', '?tab=boxScore')).deep.equals({
      name: 'game',
      gameId: 'gam_1',
      tab: 'boxScore',
      videoId: undefined,
      at: undefined
    })
  })

  it('carries the Plays tab in the address, and leaves the others as they were', function () {
    expect(routePath({ name: 'game', gameId: 'gam_1', tab: 'plays' })).equals(
      '/games/gam_1?tab=plays'
    )
    expect(parseRoute('/games/gam_1', '?tab=plays')).deep.equals({
      name: 'game',
      gameId: 'gam_1',
      tab: 'plays',
      videoId: undefined,
      at: undefined
    })
    for (const tab of ['recap', 'info', 'boxScore', 'watch'] as const) {
      expect(parseRoute('/games/gam_1', `?tab=${tab}`)).includes({ tab })
      expect(routePath({ name: 'game', gameId: 'gam_1', tab })).equals(
        `/games/gam_1?tab=${tab}`
      )
    }
    expect(parseRoute('/games/gam_1', '?tab=nonsense')).includes({
      tab: undefined
    })
    expect(parseRoute('/games/gam_1', '?tab=plays&video=vid_1')).includes({
      tab: 'plays',
      videoId: 'vid_1'
    })
  })

  it('falls back to the home screen rather than a blank page', function () {
    expect(parseRoute('/nonsense')).deep.equals({ name: 'home' })
    expect(parseRoute('/teams')).deep.equals({ name: 'home' })
  })

  it('opens a schedule on what is coming', function () {
    expect(parseRoute('/schedule')).deep.equals({
      name: 'schedule',
      when: 'upcoming'
    })
    expect(routePath({ name: 'schedule', when: 'upcoming' })).equals(
      '/schedule'
    )
    expect(routePath({ name: 'schedule', when: 'past' })).equals(
      '/schedule?when=past'
    )
    expect(routePath({ name: 'schedule', when: 'all' })).equals(
      '/schedule?when=all'
    )
  })

  it('keeps a filter that was asked for', function () {
    expect(parseRoute('/schedule', 'when=upcoming')).deep.equals({
      name: 'schedule',
      when: 'upcoming'
    })
    expect(parseRoute('/videos', 'when=all')).deep.equals({
      name: 'videos',
      when: 'all'
    })
  })

  it('ignores a filter it does not recognise', function () {
    expect(parseRoute('/videos', 'when=sideways')).deep.equals({
      name: 'videos',
      when: 'past'
    })
    expect(parseRoute('/schedule', 'when=sideways')).deep.equals({
      name: 'schedule',
      when: 'upcoming'
    })
  })
})

describe('a player', function () {
  it('opens on Videos, with nothing else on the address', function () {
    expect(parseRoute('/players/usr_1111111111111111111112')).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112'
    })
    expect(
      routePath({ name: 'player', userId: 'usr_1111111111111111111112' })
    ).equals('/players/usr_1111111111111111111112')
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'videos'
      })
    ).equals('/players/usr_1111111111111111111112')
  })

  it('carries what the stats are narrowed to, and reads it back', function () {
    const route = {
      name: 'player' as const,
      userId: 'usr_1111111111111111111112',
      tab: 'stats' as const,
      divisionId: 'sea_2',
      teamId: 'tem_3',
      year: 2026
    }
    const path = routePath(route)
    expect(path).equals(
      '/players/usr_1111111111111111111112?tab=stats&division=sea_2&team=tem_3&year=2026'
    )
    const [head, search] = path.split('?')
    expect(parseRoute(head, search)).deep.equals(route)
  })

  // Each tab has a filter of its own, so one tab's narrowing on another's
  // address is a setting no screen honours. Dropped rather than carried.
  it('drops a filter from the tab it does not belong to', function () {
    expect(
      parseRoute(
        '/players/usr_1111111111111111111112',
        'division=sea_2&team=tem_3'
      )
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112'
    })
    expect(
      parseRoute(
        '/players/usr_1111111111111111111112',
        'tab=stats&vdivision=sea_2&vyear=2026'
      )
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112',
      tab: 'stats',
      divisionId: undefined,
      teamId: undefined,
      year: undefined
    })
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'stats',
        videoDivisionId: 'sea_2'
      })
    ).equals('/players/usr_1111111111111111111112?tab=stats')
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'teams',
        divisionId: 'sea_2'
      })
    ).equals('/players/usr_1111111111111111111112?tab=teams')
  })

  it('carries what the videos are narrowed to, and reads it back', function () {
    const route = {
      name: 'player' as const,
      userId: 'usr_1111111111111111111112',
      videoDivisionId: 'sea_2',
      videoTeamId: 'tem_3',
      videoYear: 2026,
      onTeam: 't1'
    }
    const path = routePath(route)
    expect(path).equals(
      '/players/usr_1111111111111111111112?vdivision=sea_2&vteam=tem_3&vyear=2026&onTeam=t1'
    )
    const [head, search] = path.split('?')
    expect(parseRoute(head, search)).deep.equals(route)
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'videos',
        videoYear: 2025
      })
    ).equals('/players/usr_1111111111111111111112?vyear=2025')
    expect(
      parseRoute('/players/usr_1111111111111111111112', 'vyear=soon')
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112'
    })
  })

  it('carries the Teams tab, with or without a team, and reads it back', function () {
    for (const route of [
      {
        name: 'player' as const,
        userId: 'usr_1111111111111111111112',
        tab: 'teams' as const
      },
      {
        name: 'player' as const,
        userId: 'usr_1111111111111111111112',
        tab: 'teams' as const,
        onTeam: 't1'
      }
    ]) {
      const path = routePath(route)
      const [head, search] = path.split('?')
      expect(parseRoute(head, search)).deep.equals(route)
    }
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'teams'
      })
    ).equals('/players/usr_1111111111111111111112?tab=teams')
  })

  it('ignores a year that is not one', function () {
    expect(
      parseRoute('/players/usr_1111111111111111111112', 'tab=stats&year=soon')
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112',
      tab: 'stats',
      divisionId: undefined,
      teamId: undefined,
      year: undefined
    })
  })

  it('falls back to home without an id', function () {
    expect(parseRoute('/players')).deep.equals({ name: 'home' })
  })

  it('carries the team it was opened for to Settings, and reads it back', function () {
    expect(
      parseRoute(
        '/players/usr_1111111111111111111112',
        'tab=settings&onTeam=t1'
      )
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112',
      tab: 'settings',
      onTeam: 't1'
    })
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'settings',
        onTeam: 't1'
      })
    ).equals('/players/usr_1111111111111111111112?tab=settings&onTeam=t1')
  })

  // `onTeam` is the team the page was opened for; `team` is what the Stats
  // filter narrows to. Two things, side by side, and neither moves the other.
  it('keeps the team it was opened for beside the Stats filter', function () {
    const route = {
      name: 'player' as const,
      userId: 'usr_1111111111111111111112',
      tab: 'stats' as const,
      divisionId: undefined,
      teamId: 'tem_3',
      year: undefined,
      onTeam: 't1'
    }
    const path = routePath(route)
    expect(path).equals(
      '/players/usr_1111111111111111111112?tab=stats&team=tem_3&onTeam=t1'
    )
    const [head, search] = path.split('?')
    expect(parseRoute(head, search)).deep.equals(route)
    // And on Videos, which has no filter, it is still written.
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        onTeam: 't1'
      })
    ).equals('/players/usr_1111111111111111111112?onTeam=t1')
    expect(
      parseRoute('/players/usr_1111111111111111111112', 'onTeam=t1')
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112',
      onTeam: 't1'
    })
  })

  it('carries the team it was opened for to Walk-up, and reads it back', function () {
    expect(
      parseRoute('/players/usr_1111111111111111111112', 'tab=walkup&onTeam=t1')
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112',
      tab: 'walkup',
      onTeam: 't1'
    })
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'walkup',
        onTeam: 't1'
      })
    ).equals('/players/usr_1111111111111111111112?tab=walkup&onTeam=t1')
  })

  it('opens Videos for Walk-up with no team whose song it would be', function () {
    expect(
      parseRoute('/players/usr_1111111111111111111112', 'tab=walkup')
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112'
    })
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'walkup'
      })
    ).equals('/players/usr_1111111111111111111112')
  })

  // Away from a team, Settings is how the player bats and throws: still a
  // tab, which the screen offers or not by who is asking.
  it('carries Settings with no team, and reads it back', function () {
    expect(
      parseRoute('/players/usr_1111111111111111111112', 'tab=settings')
    ).deep.equals({
      name: 'player',
      userId: 'usr_1111111111111111111112',
      tab: 'settings'
    })
    expect(
      routePath({
        name: 'player',
        userId: 'usr_1111111111111111111112',
        tab: 'settings'
      })
    ).equals('/players/usr_1111111111111111111112?tab=settings')
  })
})

describe('an address with no tab', function () {
  it('takes out the tab and keeps the rest of the query', function () {
    expect(withoutTab('/divisions/s1?tab=standings')).equals('/divisions/s1')
    expect(withoutTab('/divisions/s1?tab=schedule&when=upcoming')).equals(
      '/divisions/s1?when=upcoming'
    )
    expect(withoutTab('/groups/league/l1?when=all')).equals(
      '/groups/league/l1?when=all'
    )
    expect(withoutTab('/teams/t1')).equals('/teams/t1')
  })
})

const PLAYER = 'usr_1111111111111111111112'
/** Each address 1.x wrote for a season, and the 2.0 address it opens. */
const OLD_DIVISION_ADDRESSES: Array<[string, string]> = [
  ['/seasons/sea_1', '/divisions/sea_1'],
  [
    '/seasons/sea_1?tab=standings&when=past#top',
    '/divisions/sea_1?tab=standings&when=past#top'
  ],
  [`/seasons/sea_1/people/${PLAYER}`, `/divisions/sea_1/people/${PLAYER}`],
  ['/seasons/sea_1/manage', '/divisions/sea_1/manage'],
  ['/groups/season/sea_1', '/groups/division/sea_1'],
  ['/groups/season/sea_1?tab=chats', '/groups/division/sea_1?tab=chats'],
  ['/groups/season/sea_1/settings', '/groups/division/sea_1/settings'],
  [
    '/groups/season/sea_1/settings/people?role=admin',
    '/groups/division/sea_1/settings/people?role=admin'
  ],
  [
    '/groups/season/sea_1/settings/invites',
    '/groups/division/sea_1/settings/invites'
  ],
  [
    '/groups/season/sea_1/settings/time-frame',
    '/groups/division/sea_1/settings/time-frame'
  ],
  [
    '/groups/season/sea_1/settings/playing-time',
    '/groups/division/sea_1/settings/playing-time'
  ],
  [
    '/groups/season/sea_1/settings/game-rules',
    '/groups/division/sea_1/settings/game-rules'
  ],
  [
    '/groups/season/sea_1/create-game?game=gam_1',
    '/groups/division/sea_1/create-game?game=gam_1'
  ],
  [
    '/groups/season/sea_1/link?target=season&relationship=parent&direction=parents',
    '/groups/division/sea_1/link?target=division&relationship=parent&direction=parents'
  ],
  [
    '/groups/league/lea_1/link?target=season&relationship=parent&direction=children',
    '/groups/league/lea_1/link?target=division&relationship=parent&direction=children'
  ],
  [
    '/groups/league/lea_1/scheduler/seasons/sea_1',
    '/groups/league/lea_1/scheduler/divisions/sea_1'
  ],
  [
    '/create/season?parentKind=league&parentId=lea_1',
    '/create/division?parentKind=league&parentId=lea_1'
  ],
  [
    '/create/team?parentKind=season&parentId=sea_1&custodianKind=season&custodianId=sea_1',
    '/create/team?parentKind=division&parentId=sea_1&custodianKind=division&custodianId=sea_1'
  ],
  ['/discover?kind=season&follow=1', '/discover?kind=division&follow=1'],
  [
    '/groups/league/lea_1/umpire-requirements/edit?seasons=sea_1%2Csea_2',
    '/groups/league/lea_1/umpire-requirements/edit?divisions=sea_1%2Csea_2'
  ],
  [
    `/players/${PLAYER}?tab=stats&season=sea_1&team=tem_1&year=2026`,
    `/players/${PLAYER}?tab=stats&division=sea_1&team=tem_1&year=2026`
  ],
  [
    `/players/${PLAYER}?vseason=sea_1&vyear=2026`,
    `/players/${PLAYER}?vdivision=sea_1&vyear=2026`
  ],
  [
    '/umpires/lea_1?pill=schedule&priorSeasons=true&sort=date%2C-seasonPriority',
    '/umpires/lea_1?pill=schedule&priorDivisions=true&sort=date%2C-divisionPriority'
  ],
  ['/umpires/lea_1?sort=season', '/umpires/lea_1?sort=division'],
  [
    '/umpires/lea_1?sort=-season%2Cdate',
    '/umpires/lea_1?sort=-division%2Cdate'
  ],
  ['/umpires/lea_1?sort=seasonPriority', '/umpires/lea_1?sort=divisionPriority']
]

/** `/a/b?c=d#e` as `parseRoute` is handed it, without the fragment. */
const parsed = (address: string): Route => {
  const [path, search = ''] = address.split('#')[0].split('?')
  return parseRoute(path, search)
}

describe('an old division address', function () {
  it('is the 2.0 address, the rest of its path, query and fragment kept', function () {
    for (const [old, now] of OLD_DIVISION_ADDRESSES) {
      expect(legacyDivisionPath(old), old).equals(now)
      expect(legacyDivisionPath(now), now).equals(now)
    }
  })

  it('opens the screen the 2.0 address opens', function () {
    for (const [old, now] of OLD_DIVISION_ADDRESSES)
      expect(parsed(old), old).deep.equals(parsed(now))
    expect(parseRoute('/seasons/sea_1', '?tab=standings')).deep.equals({
      name: 'division',
      divisionId: 'sea_1',
      tab: 'standings',
      when: undefined
    })
    expect(
      parseRoute('/umpires/lea_1', 'priorSeasons=true&sort=-season')
    ).deep.equals({
      name: 'umpireSchedule',
      id: 'lea_1',
      pill: 'schedule',
      view: 'umpire',
      priorDivisions: 'true',
      sort: '-division'
    })
  })

  it('leaves every other address as it came', function () {
    for (const address of [
      '/seasons/szn_1',
      '/seasons/szn_1/standings?tab=x',
      '/seasons/szn_1/settings/time-frame',
      // The League page's Seasons tab, and Create Season, are 2.0's.
      '/groups/league/lea_1?tab=seasons',
      '/create/season?league=lea_1',
      '/divisions/sea_1?tab=standings',
      '/teams/tem_1?tab=season-recap',
      '/games/gam_1?season=sea_1',
      '/groups/team/tem_1?tab=seasons',
      '/discover?kind=team',
      '/umpires/lea_1?sort=date%2C-certification',
      '/schedule?when=past'
    ])
      expect(legacyDivisionPath(address), address).equals(address)
  })

  it('is a league season’s address when its id is a season’s', function () {
    expect(parseRoute('/seasons/szn_1')).deep.equals({
      name: 'season',
      seasonId: 'szn_1'
    })
    expect(parseRoute('/seasons')).deep.equals({ name: 'home' })
    expect(parseRoute('/groups/league/lea_1', '?tab=seasons')).deep.equals({
      name: 'group',
      kind: 'league',
      id: 'lea_1',
      tab: 'seasons'
    })
    expect(parseRoute('/create/season', '?league=lea_1')).deep.equals({
      name: 'createSeason',
      leagueId: 'lea_1'
    })
  })
})

describe('where sign-in sends you afterwards', function () {
  it('accepts a path on this site', function () {
    expect(safeNext('/games/gam_1')).equals('/games/gam_1')
  })

  it('refuses another site', function () {
    // `//evil.example` is a protocol-relative URL: without this, somebody who
    // has just typed their password is sent somewhere else entirely.
    expect(safeNext('//evil.example')).equals(undefined)
    expect(safeNext('https://evil.example')).equals(undefined)
    expect(safeNext('javascript:alert(1)')).equals(undefined)
    expect(safeNext('/\\evil.example')).equals(undefined)
  })

  it('refuses nothing at all', function () {
    expect(safeNext(null)).equals(undefined)
    expect(safeNext('')).equals(undefined)
  })
})

describe('a league’s field priorities', () => {
  it('have an address of their own under the Auto-Scheduler’s, for games and for practices', () => {
    for (const kind of ['games', 'practices'] as const) {
      const route = {
        name: 'schedulerRanks' as const,
        leagueId: 'lea 1',
        rankLeagueId: 'lea/2',
        kind
      }
      const path = `/groups/league/lea%201/scheduler/ranks/${kind}/lea%2F2`
      expect(routePath(route)).equals(path)
      expect(parseRoute(path)).deep.equals(route)
    }
    for (const rest of ['', '/games', '/games/', '/umpires/lea_1'])
      expect(
        parseRoute(`/groups/league/lea_1/scheduler/ranks${rest}`)
      ).deep.equals({ name: 'autoScheduler', leagueId: 'lea_1' })
  })
})

describe('the addresses of a run', () => {
  const both = (address: string, route: Route): void => {
    const [path, search] = address.split('?')
    expect(routePath(route), address).equals(address)
    expect(
      parseRoute(path, search == null ? '' : `?${search}`),
      address
    ).deep.equals(route)
  }

  it('keep the season the Auto-Scheduler was opened on, and take no other id for one', () => {
    both('/groups/league/L/scheduler?seasonId=szn_S', {
      name: 'autoScheduler',
      leagueId: 'L',
      seasonId: 'szn_S'
    })
    both('/groups/league/L/scheduler', { name: 'autoScheduler', leagueId: 'L' })
    expect(
      parseRoute('/groups/league/L/scheduler', '?seasonId=sea_1')
    ).deep.equals({ name: 'autoScheduler', leagueId: 'L' })
  })

  it('keep the run’s season on every screen of it', () => {
    const run = { leagueId: 'W', runSeasonId: 'szn_S' }
    const at = (rest: string): string =>
      `/groups/league/W/scheduler/${rest}?seasonId=szn_S`
    both(at('leagues'), { name: 'schedulerLeagues', ...run })
    both(at('seasons/lea_E'), {
      name: 'schedulerSeasons',
      seasonLeagueId: 'lea_E',
      ...run
    })
    both(at('groups'), { name: 'schedulerGroups', ...run })
    both(at('ranks/games/lea_E'), {
      name: 'schedulerRanks',
      rankLeagueId: 'lea_E',
      kind: 'games',
      ...run
    })
    both(at('fields'), { name: 'fieldManager', ...run })
    both(at('divisions/d'), {
      name: 'scheduleDivision',
      divisionId: 'd',
      ...run
    })
    both(at('divisions/d/practices'), {
      name: 'divisionPractices',
      divisionId: 'd',
      ...run
    })
    both(at('previews/p'), { name: 'schedulePreview', previewId: 'p', ...run })
    both(at('practice-previews/p'), {
      name: 'practicePreview',
      previewId: 'p',
      ...run
    })
    // With none, as before.
    both('/groups/league/W/scheduler/leagues', {
      name: 'schedulerLeagues',
      leagueId: 'W'
    })
    // A league's seasons need a league.
    expect(parseRoute('/groups/league/W/scheduler/seasons', '')).deep.equals({
      name: 'autoScheduler',
      leagueId: 'W'
    })
  })

  it('name another league of the run beside it, and leave its own alone', () => {
    const run = { leagueId: 'E', runLeagueId: 'W', runSeasonId: 'szn_S' }
    both('/groups/league/W/scheduler/fields?seasonId=szn_S&fieldsLeagueId=E', {
      name: 'fieldManager',
      ...run
    })
    both(
      '/groups/league/W/scheduler/divisions/d?seasonId=szn_S&divisionLeagueId=E',
      { name: 'scheduleDivision', divisionId: 'd', ...run }
    )
    both(
      '/groups/league/W/scheduler/divisions/d/practices?seasonId=szn_S&divisionLeagueId=E',
      { name: 'divisionPractices', divisionId: 'd', ...run }
    )
    both('/groups/league/E/scheduler/fields', {
      name: 'fieldManager',
      leagueId: 'E'
    })
    for (const other of ['', 'W'])
      expect(
        parseRoute(
          '/groups/league/W/scheduler/fields',
          `?fieldsLeagueId=${other}`
        )
      ).deep.equals({ name: 'fieldManager', leagueId: 'W' })
  })
})
