import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import type { GameRequestTerms } from '../../common/gameApprovals'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import { crossDivisionWorld } from '../../test/crossDivisionWorld'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { publicGames } from '../groups/publicSummary'
import {
  managementPeopleTree,
  peopleInScope,
  scopeTree
} from '../invites/people'
import { annotatePending, pendingSchedule } from '../schedule/pendingProjection'
import {
  divisionParticipantCounts,
  divisionParticipants,
  divisionResults
} from '../stats/divisionTeams'
import { teamRecords } from '../stats/records'
import { scheduleOf } from './divisions'

describe('division reader projections and privacy', function () {
  this.timeout(60000)
  let f: GroupFixture
  let exhibitionOnly: string
  let idle: string
  let canceledOnly: string
  let played: string
  let pendingId: string
  let replacementId: string
  before(async () => {
    f = await groupFixture()
    exhibitionOnly = makeId('team')
    idle = makeId('team')
    canceledOnly = makeId('team')
    await f.h.db
      .insertInto('teams')
      .values([
        {
          id: exhibitionOnly,
          name: 'Demo Placeholder',
          kind: 'external',
          custodian_type: 'team',
          custodian_id: f.teamA
        },
        { id: idle, name: 'Demo Idle' },
        { id: canceledOnly, name: 'Demo Historical' }
      ])
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.divisionA, team_id: idle })
      .execute()
    played = makeId('game')
    await f.h.db
      .insertInto('games')
      .values([
        {
          id: played,
          home_team_id: f.teamA,
          away_team_id: f.teamB,
          division_id: f.divisionA,
          start_at: new Date('2027-04-01T19:00:00Z'),
          status: 'final',
          home_score: 3,
          away_score: 1
        },
        {
          id: makeId('game'),
          home_team_id: f.teamA,
          away_team_id: exhibitionOnly,
          division_id: f.divisionA,
          start_at: new Date('2027-04-02T19:00:00Z'),
          status: 'final',
          home_score: 0,
          away_score: 4,
          exhibition: true
        },
        {
          id: makeId('game'),
          home_team_id: f.teamA,
          away_team_id: canceledOnly,
          division_id: f.divisionA,
          start_at: new Date('2027-04-03T19:00:00Z'),
          status: 'cancelled',
          cancellation_reason: 'withdrawal',
          withdrawn_by_team_id: canceledOnly,
          withdrawn_by_user_id: userIdOfGumbo(101),
          withdrawn_at: new Date('2027-04-03T19:00:00Z'),
          home_score: 20,
          away_score: 0
        }
      ])
      .execute()
  })
  after(async () => {
    await f?.h.close()
  })
  const get = async (path: string, userId = 101): Promise<any> => {
    const response = await f.h.request('GET', path, undefined, userId)
    expect(response.status, path).equals(200)
    return await response.json()
  }
  it('returns disjoint competition/game categories including nonmembers, placeholders and canceled history', async () => {
    const rows = await get(`/divisions/${f.divisionA}/teams`)
    const category = (id: string): any => rows.find((row: any) => row.id === id)
    expect(category(f.teamA).divisionCategory).equals('inSeason')
    expect(category(f.teamB).divisionCategory).equals('inSeason')
    expect(category(exhibitionOnly)).deep.include({
      kind: 'external',
      divisionCategory: 'exhibition'
    })
    expect(category(idle).divisionCategory).equals('unscheduled')
    expect(category(canceledOnly).divisionCategory).equals('unscheduled')
    expect(new Set(rows.map((row: any) => row.id)).size).equals(rows.length)
    expect(
      await f.h.db
        .selectFrom('division_teams')
        .selectAll()
        .where('team_id', '=', f.teamB)
        .where('division_id', '=', f.divisionA)
        .execute()
    ).deep.equals([])
  })
  it('lists a flagged team with the exhibition teams whatever its games, and an unflagged one by its games', async () => {
    await f.h.db
      .insertInto('division_team_flags')
      .values([
        { division_id: f.divisionA, team_id: f.teamA, exhibition: true },
        { division_id: f.divisionA, team_id: idle, exhibition: false }
      ])
      .execute()
    try {
      const rows = await get(`/divisions/${f.divisionA}/teams`)
      const category = (id: string): any =>
        rows.find((row: any) => row.id === id)
      expect(category(f.teamA)).deep.include({
        exhibition: true,
        divisionCategory: 'exhibition'
      })
      expect(category(idle)).deep.include({
        exhibition: false,
        divisionCategory: 'unscheduled'
      })
      expect(category(f.teamB)).deep.include({
        exhibition: false,
        divisionCategory: 'inSeason'
      })
    } finally {
      await f.h.db.deleteFrom('division_team_flags').execute()
    }
  })
  it('lists a team just made in the division, which plays there, as Unscheduled until it has a game', async () => {
    const response = await f.h.request(
      'POST',
      '/teams',
      {
        name: 'Demo Owned Idle',
        parent: { kind: 'division', id: f.divisionA },
        idempotencyKey: 'reader-owned-idle',
        locality: {
          city: 'Demo City',
          region: 'Demo Region',
          country: 'US',
          placeId: null,
          timezone: 'UTC'
        }
      },
      101
    )
    expect(response.status, await response.clone().text()).equals(201)
    const { id } = (await response.json()) as { id: string }
    const membershipBefore = await f.h.db
      .selectFrom('division_teams')
      .selectAll()
      .where('division_id', '=', f.divisionA)
      .execute()
    expect(membershipBefore.find(row => row.team_id === id)).property(
      'active',
      true
    )
    expect(
      (await get(`/divisions/${f.divisionA}/teams`)).find(
        (team: any) => team.id === id
      )
    ).deep.include({ divisionCategory: 'unscheduled', record: null })
    const participants = await divisionParticipants(f.h.db, f.divisionA)
    expect(participants.teams.find(team => team.id === id)).deep.include({
      activeMember: true,
      parentMember: true,
      divisionCategory: 'unscheduled',
      playsInDivision: false
    })
    expect(
      (await divisionResults(f.h.db, f.divisionA)).some(
        game => game.homeTeamId === id || game.awayTeamId === id
      )
    ).equals(false)
    expect(
      (
        await get(
          `/divisions/${f.divisionA}/standings?includeExhibitions=false`
        )
      ).find((team: any) => team.teamId === id)
    ).deep.include({ played: 0, winningPct: null, streak: null })
    const division = (await get('/divisions')).find(
      (division: any) => division.id === f.divisionA
    )
    expect(division.teams).equals(participants.teams.length)
    expect(await divisionParticipantCounts(f.h.db, [])).deep.equals(new Map())
    expect(
      await f.h.db
        .selectFrom('division_teams')
        .selectAll()
        .where('division_id', '=', f.divisionA)
        .execute()
    ).deep.equals(membershipBefore)
    expect(
      (
        await f.h.request(
          'GET',
          `/divisions/${f.divisionA}/teams`,
          undefined,
          104
        )
      ).status
    ).equals(404)
  })
  it('validates exhibition selection and preserves the legacy inclusion default with zero-result rows', async () => {
    const regular = await get(
      `/divisions/${f.divisionA}/standings?includeExhibitions=false`
    )
    expect(regular.find((row: any) => row.teamId === f.teamA)).deep.include({
      w: 1,
      l: 0,
      winningPct: 1,
      streak: 'W1'
    })
    expect(regular.some((row: any) => row.teamId === exhibitionOnly)).equals(
      false
    )
    const all = await get(`/divisions/${f.divisionA}/standings`)
    const explicit = await get(
      `/divisions/${f.divisionA}/standings?includeExhibitions=true`
    )
    expect(all).deep.equals(explicit)
    expect(all.find((row: any) => row.teamId === f.teamA)).deep.include({
      w: 1,
      l: 1,
      winningPct: 0.5,
      streak: 'L1'
    })
    expect(all.find((row: any) => row.teamId === idle)).deep.include({
      played: 0,
      winningPct: null,
      gamesBehind: null,
      streak: null
    })
    expect(
      (
        await f.h.request(
          'GET',
          `/divisions/${f.divisionA}/standings?includeExhibitions=no`,
          undefined,
          101
        )
      ).status
    ).equals(400)
  })
  it('preserves canceled scores and withdrawal history without pending annotations', async () => {
    const rows = await get(`/events?division=${f.divisionA}`)
    const canceled = rows.find((row: any) => row.awayTeamId === canceledOnly)
    expect(canceled).deep.include({
      status: 'cancelled',
      pendingApproval: false,
      homeScore: 20,
      cancellationReason: 'withdrawal',
      withdrawnByTeamId: canceledOnly,
      withdrawnByTeamName: 'Demo Historical'
    })
    expect(await get(`/games/${canceled.id}`)).deep.include({
      cancellationReason: 'withdrawal',
      withdrawnByTeamName: 'Demo Historical'
    })
  })
  it('keeps historical record inclusion by default and supports explicit exhibition exclusion', async () => {
    expect(
      (await teamRecords(f.h.db, { divisionId: f.divisionA })).find(
        row => row.teamId === f.teamA
      )
    ).deep.include({ w: 1, l: 1 })
    expect(
      (
        await teamRecords(f.h.db, {
          divisionId: f.divisionA,
          includeExhibitions: false
        })
      ).find(row => row.teamId === f.teamA)
    ).deep.include({ w: 1, l: 0 })
  })
  it('gates division statistics before reading rows and returns typed empty aggregates for authorized readers', async () => {
    expect(await get(`/divisions/${f.divisionA}/stats`)).deep.equals({
      divisionId: f.divisionA,
      statFlags: BASEBALL_STAT_FLAGS,
      batting: [],
      pitching: []
    })
    expect(
      (
        await f.h.request(
          'GET',
          `/divisions/${f.divisionA}/stats`,
          undefined,
          104
        )
      ).status
    ).equals(404)
    const publicPage = await f.h.request(
      'GET',
      `/divisions/${f.divisionA}`,
      undefined,
      104
    )
    expect(publicPage.status).equals(200)
    const page = await publicPage.json()
    expect(page.canViewPrivate).equals(false)
    expect(page).not.has.property('batting')
  })
  it('aggregates batting and pitching from the chosen division only with shortened identities', async () => {
    const foreign = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id: foreign,
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionB,
        start_at: new Date('2027-04-06T19:00:00Z'),
        status: 'final'
      })
      .execute()
    await f.h.db
      .insertInto('game_player_stats')
      .values(
        [played, foreign].map(gameId => ({
          id: makeId('gamePlayerStats'),
          game_id: gameId,
          gumbo_id: 104,
          team_id: f.teamA,
          pa: 4,
          ab: 3,
          h: 2,
          singles: 1,
          doubles: 1,
          bb: 1,
          pitch_bf: 6,
          pitch_outs: 6,
          pitch_h: 1,
          pitch_bb: 1,
          pitch_er: 1
        }))
      )
      .execute()
    const stats = await get(`/divisions/${f.divisionA}/stats`)
    expect(stats.batting).length(1)
    expect(stats.pitching).length(1)
    expect(stats.batting[0]).deep.include({
      userId: userIdOfGumbo(104),
      ab: 3,
      h: 2,
      g: 1
    })
    expect(stats.batting[0].rates.avg).equals(0.667)
    expect(stats.pitching[0]).deep.include({ outs: 6, ip: '2.0', g: 1 })
    expect(stats.pitching[0].rates.era).equals(3)
    expect(stats.batting[0]).not.has.property('firstName')
    expect(stats.batting[0]).not.has.property('lastName')
  })
  it('narrows management people only, preserving the broad tree for other consumers', async () => {
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: f.teamA,
        user_id: userIdOfGumbo(104),
        role: 'member'
      })
      .execute()
    const broad = await scopeTree(f.h.db, 'league', f.leagueA)
    expect(broad?.teams.map(team => team.id)).includes(f.teamA)
    const league = await managementPeopleTree(f.h.db, 'league', f.leagueA)
    const division = await managementPeopleTree(f.h.db, 'division', f.divisionA)
    expect(league?.teams).deep.equals([])
    expect(league?.divisions).deep.equals([])
    expect(division?.teams).deep.equals([])
    expect(
      (await peopleInScope(f.h.db, league!)).some(
        person => person.userId === userIdOfGumbo(104)
      )
    ).equals(false)
    const placeholder = await managementPeopleTree(
      f.h.db,
      'team',
      exhibitionOnly
    )
    expect(
      (await peopleInScope(f.h.db, placeholder!)).some(
        person => person.userId === userIdOfGumbo(104)
      )
    ).equals(true)
    const own = await managementPeopleTree(f.h.db, 'team', f.teamA)
    expect(
      (await peopleInScope(f.h.db, own!)).some(
        person => person.userId === userIdOfGumbo(104)
      )
    ).equals(true)
    const page = await get(`/manage/division/${f.divisionA}`)
    expect(
      page.people.some((person: any) => person.userId === userIdOfGumbo(104))
    ).equals(false)
  })
  it('projects stable pending new identities on global/team/division/public schedules without private terms or scoring access', async () => {
    pendingId = 'req_reader_pending'
    replacementId = makeId('game')
    const terms: GameRequestTerms = {
      kind: 'game',
      game: {
        homeTeamId: f.teamA,
        awayTeamId: f.teamB,
        divisionId: f.divisionA,
        startAt: '2027-04-04T19:00:00Z',
        venue: 'Demo Field',
        outsideTournament: null,
        status: 'scheduled'
      },
      affectedTeamIds: [f.teamA, f.teamB, f.standaloneTeam],
      hostDivisionIds: [f.divisionA],
      gameId: null,
      proposedGameId: replacementId,
      expected: null,
      previous: null
    }
    await f.h.db
      .insertInto('group_requests')
      .values({
        id: pendingId,
        kind: 'game',
        sender_scope_type: 'team',
        sender_scope_id: f.teamA,
        initiating_team_id: f.teamA,
        terms,
        sender_id: userIdOfGumbo(101),
        status: 'pending',
        sent_at: new Date(),
        expires_at: new Date('2090-01-01T00:00:00Z')
      })
      .execute()
    for (const path of [
      '/events',
      `/events?division=${f.divisionA}`,
      `/teams/${f.teamA}/games`
    ]) {
      const rows = await get(path)
      const row = rows.find((row: any) => row.id === replacementId)
      expect(row, path).deep.include({
        pendingApproval: true,
        pendingRequestId: pendingId,
        homeTeamName: 'Demo Hawks',
        homeScore: null,
        videoCount: 0
      })
      expect(row).not.has.property('terms')
      expect(row).not.has.property('previous')
    }
    const publicRows = await publicGames(f.h.db, {
      kind: 'division',
      id: f.divisionA
    })
    expect(publicRows.find(row => row.id === replacementId)).deep.include({
      pendingApproval: true,
      pendingRequestId: null
    })
    expect(
      (await get('/events?scope=run')).some(
        (row: any) => row.id === replacementId
      )
    ).equals(false)
    expect(
      (await f.h.request('GET', `/games/${replacementId}`, undefined, 101))
        .status
    ).equals(404)
    expect(
      (
        await f.h.request(
          'POST',
          `/games/${replacementId}/events`,
          { plays: [] },
          101
        )
      ).status
    ).equals(404)
  })
  it('applies shared time/order/limit filters to projected rows and keeps request access private', async () => {
    const media = {
      space: f.h.space,
      ffmpegPath: 'ffmpeg',
      mediaRoot: '/tmp',
      mediaSecret: 'demo-secret',
      publicUrl: f.h.origin
    }
    const empty = {
      teamIds: new Set<string>(),
      divisionIds: new Set<string>(),
      isAdmin: false
    }
    expect(await scheduleOf(f.h.db, media, { visible: empty })).deep.equals([])
    const removed = {
      teamIds: new Set([f.standaloneTeam]),
      divisionIds: new Set<string>(),
      isAdmin: false
    }
    expect(
      (await scheduleOf(f.h.db, media, { visible: removed })).map(row => row.id)
    ).deep.equals([])
    const visible = {
      teamIds: new Set([f.teamA]),
      divisionIds: new Set<string>(),
      isAdmin: false
    }
    const future = await scheduleOf(f.h.db, media, {
      visible,
      now: new Date('2027-04-03T20:00:00Z'),
      future: true,
      order: 'asc',
      limit: 1
    })
    expect(future.map(row => row.id)).deep.equals([replacementId])
    expect(future[0].pendingRequestId).equals(null)
    for (const ref of [
      { kind: 'team' as const, id: f.teamA },
      { kind: 'league' as const, id: f.leagueA }
    ])
      expect(
        (await publicGames(f.h.db, ref)).some(row => row.id === replacementId)
      ).equals(true)
    expect(
      (await get('/events?when=finished')).some(
        (row: any) => row.id === replacementId
      )
    ).equals(false)
    expect(
      (await get('/events?scope=film')).some(
        (row: any) => row.id === replacementId
      )
    ).equals(false)
    expect(
      (
        await get(
          `/events?since=2027-04-04T19:00:00Z&until=2027-04-05T00:00:00Z&limit=1`
        )
      ).map((row: any) => row.id)
    ).deep.equals([replacementId])
    const own = await scheduleOf(f.h.db, media, {
      visible,
      since: new Date('2027-04-04T19:00:00Z'),
      until: new Date('2027-04-04T19:00:00Z'),
      untilInclusive: true
    })
    expect(own.map(row => row.id)).deep.equals([replacementId])
    expect(
      await scheduleOf(f.h.db, media, { visible, externalIds: ['missing'] })
    ).deep.equals([])
  })
  it('applies time filters before bounded published selection and interleaves pending rows deterministically', async () => {
    const media = {
      space: f.h.space,
      ffmpegPath: 'ffmpeg',
      mediaRoot: '/tmp',
      mediaSecret: 'demo-secret',
      publicUrl: f.h.origin
    }
    const base = {
      home_team_id: f.teamA,
      away_team_id: f.teamB,
      division_id: f.divisionA
    }
    await f.h.db
      .insertInto('games')
      .values([
        {
          ...base,
          id: 'gam_limit_past',
          start_at: new Date('2000-01-01T19:00:00Z'),
          status: 'scheduled'
        },
        {
          ...base,
          id: 'gam_limit_upcoming',
          start_at: new Date('2027-04-30T19:00:00Z'),
          status: 'scheduled'
        },
        {
          ...base,
          id: 'gam_limit_scored',
          start_at: new Date('2027-05-01T19:00:00Z'),
          status: 'final',
          home_score: 3,
          away_score: 1
        }
      ])
      .execute()
    const common = { teamId: f.teamA, limit: 1 }
    expect(
      (
        await scheduleOf(f.h.db, media, {
          ...common,
          future: true,
          order: 'asc'
        })
      ).map(row => row.id)
    ).deep.equals([played])
    expect(
      (await scheduleOf(f.h.db, media, { ...common, upcoming: true })).map(
        row => row.id
      )
    ).deep.equals(['gam_limit_upcoming'])
    await f.h.db
      .insertInto('games')
      .values({
        ...base,
        id: 'gam_limit_far_future',
        start_at: new Date('2027-06-01T19:00:00Z'),
        status: 'scheduled'
      })
      .execute()
    expect(
      (await scheduleOf(f.h.db, media, { ...common, past: true })).map(
        row => row.id
      )
    ).deep.equals(['gam_limit_scored'])
    await f.h.db
      .insertInto('games')
      .values(
        ['gam_limit_A', 'gam_limit_a', 'gam_limit_z'].map(id => ({
          ...base,
          id,
          start_at: new Date('2027-04-04T19:00:00Z'),
          status: 'scheduled' as const
        }))
      )
      .execute()
    for (const order of ['asc', 'desc'] as const) {
      const filter = {
        teamId: f.teamA,
        since: new Date('2027-04-04T19:00:00Z'),
        until: new Date('2027-04-05T00:00:00Z'),
        order
      }
      const full = await scheduleOf(f.h.db, media, filter)
      for (const limit of [1, 2]) {
        const limited = await scheduleOf(f.h.db, media, { ...filter, limit })
        expect(limited.map(row => row.id)).deep.equals(
          full.slice(0, limit).map(row => row.id)
        )
      }
    }
  })
  it('annotates retained matchup once, preserves canceled originals, and clears expired/declined/withdrawn flags', async () => {
    await f.h.db
      .updateTable('group_requests')
      .set({
        terms: {
          kind: 'game',
          game: {
            homeTeamId: f.teamB,
            awayTeamId: f.teamA,
            divisionId: f.divisionA,
            startAt: '2027-05-01T19:00:00Z',
            venue: null,
            outsideTournament: null,
            status: 'scheduled'
          },
          affectedTeamIds: [f.teamA, f.teamB],
          hostDivisionIds: [f.divisionA],
          gameId: played,
          proposedGameId: played,
          expected: 'version',
          previous: null
        }
      })
      .where('id', '=', pendingId)
      .execute()
    const rows = await get(`/events?division=${f.divisionA}`)
    expect(rows.filter((row: any) => row.id === played)).length(1)
    expect(rows.find((row: any) => row.id === played)).deep.include({
      pendingApproval: true,
      homeTeamId: f.teamA,
      startAt: '2027-04-01T19:00:00.000Z',
      homeScore: 3,
      status: 'final'
    })
    const pending = await pendingSchedule(f.h.db)
    expect(
      annotatePending([{ id: played, status: 'cancelled' }], pending)[0]
        .pendingApproval
    ).equals(false)
    for (const status of ['declined', 'cancelled', 'expired'] as const) {
      await f.h.db
        .updateTable('group_requests')
        .set({ status })
        .where('id', '=', pendingId)
        .execute()
      expect(
        (await get('/events')).find((row: any) => row.id === played)
          .pendingApproval
      ).equals(false)
    }
    await f.h.db
      .updateTable('group_requests')
      .set({
        status: 'pending',
        sent_at: new Date('1999-01-01'),
        expires_at: new Date('2000-01-01')
      })
      .where('id', '=', pendingId)
      .execute()
    expect(
      (await get('/events')).find((row: any) => row.id === played)
        .pendingApproval
    ).equals(false)
  })

  it('lists a division’s teams’ games filed in another division of its season on its public page, signed out', async () => {
    const world = await crossDivisionWorld(f.h.db, 'readers')
    const { games } = world
    const response = await f.h.request(
      'GET',
      `/divisions/${world.c}/games?public=1&paged=1&limit=20`,
      undefined,
      null
    )
    expect(response.status).equals(200)
    const listed = (
      (await response.json()) as { items: Array<{ id: string }> }
    ).items.map(game => game.id)
    expect(listed).to.have.members([games.cbInB, games.bcInC, games.cxInC])
    expect(listed).not.include(games.cdInD)
    const detail = await f.h.request(
      'GET',
      `/divisions/${world.c}`,
      undefined,
      null
    )
    expect(detail.status).equals(200)
    const { games: shown } = (await detail.json()) as {
      games: Array<{ id: string }>
    }
    expect(shown.map(game => game.id)).include(games.cbInB)
    expect(shown.map(game => game.id)).not.include(games.cdInD)
  })
})

describe('replacement schedule participant visibility', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  const get = async (path: string, userId: number): Promise<any> => {
    const response = await f.h.request('GET', path, undefined, userId)
    expect(response.status, path).equals(200)
    return await response.json()
  }
  const original = async (): Promise<string> => {
    const id = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionA,
        start_at: new Date('2027-04-10T19:00:00Z'),
        venue: 'Demo Original Field',
        status: 'scheduled'
      })
      .execute()
    return id
  }
  const replace = async (id: string, key: string): Promise<any> => {
    const scheduling = await get(`/games/${id}/scheduling`, 101)
    const response = await f.h.request(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'team', id: f.teamA },
        gameId: id,
        expected: scheduling.version,
        game: {
          ...scheduling.game,
          awayTeamId: f.standaloneTeam,
          venue: 'Demo Proposed Field'
        },
        idempotencyKey: key
      },
      101
    )
    expect(response.status, await response.clone().text()).equals(201)
    return await response.json()
  }

  it('keeps a removed team on its canceled original while proposed participants and the host see the new pending game', async () => {
    const oldId = await original()
    const proposal = await replace(oldId, 'reader-unmanaged-replacement')
    expect(proposal).deep.include({
      status: 'pending',
      gameId: null,
      replacesGameId: oldId
    })
    expect(proposal.proposedGameId).not.equals(oldId)
    const newId = proposal.proposedGameId
    for (const path of [`/teams/${f.teamB}/games`, '/events']) {
      const removed = await get(path, 102)
      expect(removed.find((row: any) => row.id === oldId)).deep.include({
        status: 'cancelled',
        cancellationReason: 'replacement',
        pendingApproval: false,
        awayTeamId: f.teamB
      })
      expect(
        removed.some((row: any) => row.id === newId),
        path
      ).equals(false)
    }
    const removedPublic = await publicGames(f.h.db, {
      kind: 'team',
      id: f.teamB
    })
    expect(removedPublic.find(row => row.id === oldId)).deep.include({
      status: 'cancelled',
      pendingApproval: false
    })
    expect(removedPublic.some(row => row.id === newId)).equals(false)
    for (const [path, user] of [
      [`/teams/${f.teamA}/games`, 101],
      [`/teams/${f.standaloneTeam}/games`, 103],
      [`/events?division=${f.divisionA}`, 101],
      ['/events', 103]
    ] as const) {
      const rows = await get(path, user)
      expect(
        rows.find((row: any) => row.id === newId),
        path
      ).deep.include({
        pendingApproval: true,
        homeTeamId: f.teamA,
        awayTeamId: f.standaloneTeam
      })
    }
    for (const ref of [
      { kind: 'team' as const, id: f.teamA },
      { kind: 'team' as const, id: f.standaloneTeam },
      { kind: 'division' as const, id: f.divisionA }
    ]) {
      const rows = await publicGames(f.h.db, ref)
      expect(rows.find(row => row.id === newId)).deep.include({
        pendingApproval: true,
        pendingRequestId: null
      })
    }
  })

  it('keeps a managed original matchup pending for its original teams until acceptance updates that same ID', async () => {
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(101),
        scope_type: 'team',
        scope_id: f.teamB,
        role: 'admin',
        granted_by: userIdOfGumbo(105)
      })
      .execute()
    const oldId = await original()
    const proposal = await replace(oldId, 'reader-managed-replacement')
    expect(proposal).deep.include({
      status: 'pending',
      gameId: oldId,
      proposedGameId: oldId,
      replacesGameId: null
    })
    const removed = await get(`/teams/${f.teamB}/games`, 102)
    expect(removed.filter((row: any) => row.id === oldId)).length(1)
    expect(removed.find((row: any) => row.id === oldId)).deep.include({
      status: 'scheduled',
      pendingApproval: true,
      homeTeamId: f.teamA,
      awayTeamId: f.teamB,
      venue: 'Demo Original Field'
    })
    const publicOriginal = await publicGames(f.h.db, {
      kind: 'team',
      id: f.teamB
    })
    expect(publicOriginal.find(row => row.id === oldId)).deep.include({
      pendingApproval: true,
      venue: 'Demo Original Field'
    })
    expect(
      (await get(`/teams/${f.standaloneTeam}/games`, 103)).some(
        (row: any) => row.id === oldId
      )
    ).equals(false)
    const accepted = await f.h.request(
      'POST',
      `/game-requests/${proposal.id}/accept`,
      {},
      103
    )
    expect(accepted.status, await accepted.clone().text()).equals(200)
    expect(await accepted.json()).deep.include({ gameId: oldId })
    expect(
      (await get(`/teams/${f.teamB}/games`, 102)).some(
        (row: any) => row.id === oldId
      )
    ).equals(false)
    expect(
      (await get(`/teams/${f.standaloneTeam}/games`, 103)).find(
        (row: any) => row.id === oldId
      )
    ).deep.include({
      pendingApproval: false,
      awayTeamId: f.standaloneTeam,
      venue: 'Demo Proposed Field'
    })
  })
})

describe('division standings with official results', function () {
  this.timeout(60000)
  let f: GroupFixture
  let hawks = ''
  let robins = ''
  let wrens = ''
  before(async () => {
    f = await groupFixture()
    hawks = makeId('team')
    robins = makeId('team')
    wrens = makeId('team')
    await f.h.db
      .insertInto('teams')
      .values([
        { id: hawks, name: 'Demo Official Hawks' },
        { id: robins, name: 'Demo Official Robins' },
        { id: wrens, name: 'Demo Official Wrens' }
      ])
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values(
        [hawks, robins, wrens].map(teamId => ({
          division_id: f.playoffs,
          team_id: teamId,
          active: true
        }))
      )
      .execute()
    const baseball = JSON.stringify(BASEBALL_GAME_RULES)
    const game = (
      day: number,
      home: string,
      away: string,
      values: Record<string, unknown>
    ): Record<string, unknown> => ({
      id: makeId('game'),
      home_team_id: home,
      away_team_id: away,
      division_id: f.playoffs,
      start_at: new Date(`2026-04-0${day}T19:00:00Z`),
      status: 'final',
      ...values
    })
    await f.h.db
      .insertInto('games')
      .values([
        // The Hawks beat the Robins 4–2.
        game(1, hawks, robins, { home_score: 4, away_score: 2 }),
        // The Hawks forfeit to the Robins, Baseball's 9–0, with no plays.
        game(2, hawks, robins, {
          official_result: 'forfeit',
          forfeiting_team_id: hawks,
          official_home_score: 0,
          official_away_score: 9,
          locked_rules: baseball
        }),
        // Both the Robins and the Wrens forfeit: a loss for both.
        game(3, robins, wrens, {
          official_result: 'doubleForfeit',
          official_home_score: 0,
          official_away_score: 0,
          locked_rules: baseball
        }),
        // The Wrens beat the Hawks 5–1.
        game(4, wrens, hawks, { home_score: 5, away_score: 1 }),
        // A pair exhibition, flagged only in its locked rules: Hawks 10–0.
        game(5, hawks, wrens, {
          home_score: 10,
          away_score: 0,
          locked_rules: JSON.stringify({
            ...BASEBALL_GAME_RULES,
            exhibition: true
          })
        })
      ] as never)
      .execute()
  })
  after(async () => {
    await f?.h.close()
  })
  const standings = async (query = ''): Promise<any[]> => {
    const response = await f.h.request(
      'GET',
      `/divisions/${f.playoffs}/standings${query}`,
      undefined,
      101
    )
    expect(response.status).equals(200)
    return ((await response.json()) as any[]).map(row => ({
      teamId: row.teamId,
      w: row.w,
      l: row.l,
      t: row.t,
      runsFor: row.runsFor,
      runsAgainst: row.runsAgainst,
      played: row.played,
      streak: row.streak,
      gamesBehind: row.gamesBehind
    }))
  }
  it('counts a forfeit and a lossForBoth double forfeit in the W/L, runs, streak and order the arithmetic gives', async () => {
    expect(await standings()).deep.equals([
      {
        teamId: hawks,
        w: 2,
        l: 2,
        t: 0,
        runsFor: 15,
        runsAgainst: 16,
        played: 4,
        streak: 'W1',
        gamesBehind: 0
      },
      {
        teamId: robins,
        w: 1,
        l: 2,
        t: 0,
        runsFor: 11,
        runsAgainst: 4,
        played: 3,
        streak: 'L1',
        gamesBehind: 0.5
      },
      {
        teamId: wrens,
        w: 1,
        l: 2,
        t: 0,
        runsFor: 5,
        runsAgainst: 11,
        played: 3,
        streak: 'L1',
        gamesBehind: 0.5
      }
    ])
  })
  it('counts a forfeit entered ahead of its start only once that start has passed', async () => {
    const counted = await standings()
    // The Wrens forfeit to the Robins two days ahead: not played yet.
    const ahead = makeId('game')
    const aheadRow: Record<string, unknown> = {
      id: ahead,
      home_team_id: robins,
      away_team_id: wrens,
      division_id: f.playoffs,
      start_at: new Date(Date.now() + 2 * 86_400_000),
      status: 'final',
      official_result: 'forfeit',
      forfeiting_team_id: wrens,
      official_home_score: 9,
      official_away_score: 0,
      locked_rules: JSON.stringify(BASEBALL_GAME_RULES)
    }
    await f.h.db
      .insertInto('games')
      .values(aheadRow as never)
      .execute()
    try {
      expect(await standings()).deep.equals(counted)
      expect(
        (await teamRecords(f.h.db, { teamIds: [robins, wrens] })).map(row => [
          row.teamId,
          row.w + row.l + row.t
        ])
      ).to.have.deep.members([
        [robins, 3],
        [wrens, 3]
      ])
      // Its start passes: now it is a win for the Robins and a loss for the
      // Wrens, one more game played for each.
      await f.h.db
        .updateTable('games')
        .set({ start_at: new Date(Date.now() - 60_000) })
        .where('id', '=', ahead)
        .execute()
      const after = await standings()
      const of = (rows: any[], teamId: string): any =>
        rows.find(row => row.teamId === teamId)
      expect(of(after, robins)).deep.include({
        w: of(counted, robins).w + 1,
        l: of(counted, robins).l,
        played: of(counted, robins).played + 1,
        runsFor: of(counted, robins).runsFor + 9
      })
      expect(of(after, wrens)).deep.include({
        w: of(counted, wrens).w,
        l: of(counted, wrens).l + 1,
        played: of(counted, wrens).played + 1,
        runsAgainst: of(counted, wrens).runsAgainst + 9
      })
      expect(
        (await teamRecords(f.h.db, { teamIds: [robins, wrens] })).map(row => [
          row.teamId,
          row.w + row.l + row.t
        ])
      ).to.have.deep.members([
        [robins, 4],
        [wrens, 4]
      ])
    } finally {
      await f.h.db.deleteFrom('games').where('id', '=', ahead).execute()
    }
  })
  it('leaves out a pair-exhibition game with includeExhibitions=false', async () => {
    expect(await standings('?includeExhibitions=false')).deep.equals([
      {
        teamId: wrens,
        w: 1,
        l: 1,
        t: 0,
        runsFor: 5,
        runsAgainst: 1,
        played: 2,
        streak: 'W1',
        gamesBehind: 0
      },
      {
        teamId: robins,
        w: 1,
        l: 2,
        t: 0,
        runsFor: 11,
        runsAgainst: 4,
        played: 3,
        streak: 'L1',
        gamesBehind: 0.5
      },
      {
        teamId: hawks,
        w: 1,
        l: 2,
        t: 0,
        runsFor: 5,
        runsAgainst: 16,
        played: 3,
        streak: 'L2',
        gamesBehind: 0.5
      }
    ])
  })
})
