import type { Server } from 'node:http'

import { expect } from 'chai'
import express from 'express'
import { Kysely, PostgresDialect } from 'kysely'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'
import { Pool } from 'pg'

import {
  asBoxScore,
  asGameDetail,
  asGameSummary,
  asHighlightsResponse,
  asRosterEntry,
  asTeamSummary,
  type RosterEntry
} from '../../common/api'
import { makeId } from '../../common/ids'
import type { Role } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import {
  type GuardianFixture,
  guardianFixture
} from '../../test/guardianFixture'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { guardiansOf } from '../access'
import type { Database } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { errorHandler } from '../middleware/withErrors'
import { teamRoutes } from '../routes/teams'

const adminUrl =
  process.env.TS_TEST_DATABASE_URL ?? 'postgres://localhost:5433/postgres'
const name = `AppDb_scoringUiUpdates_roster_${Date.now()}`
const url = new URL(adminUrl)
url.pathname = `/${name}`
describe('scoring roster HTTP contract', function () {
  this.timeout(60000)
  let admin: Pool
  let db: Kysely<Database> | undefined
  let server: Server | undefined
  let address: string
  let created = false
  const team = makeId('team')
  const division = makeId('division')
  const opponent = makeId('team')
  const game = makeId('game')
  const video = makeId('video')
  const child = 1
  const coach = 2
  const divisionMember = 3
  const outsider = 4
  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    await admin.query(`create database "${name}"`)
    created = true
    const pool = new Pool({ connectionString: url.href })
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
    await migrateUp(pool, migrations)
    await db
      .insertInto('teams')
      .values([
        { id: team, name: 'Owls' },
        { id: opponent, name: 'Hawks' }
      ])
      .execute()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: division,
        name: 'Fall',
        year: 2026
      })
      .execute()
    await db
      .insertInto('division_teams')
      .values({ team_id: team, division_id: division })
      .execute()
    // This fixture explicitly models management in addition to competition.

    await db
      .insertInto('division_team_parents')
      .values({ team_id: team, division_id: division })
      .execute()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(child),
        legacyId: 'usr_child',
        display_name: 'Jordan Pacheco',
        first_name: 'Jordan',
        last_name: 'Pacheco',
        bats: 'switch',
        throws: 'left'
      },
      {
        id: userIdOfGumbo(coach),
        legacyId: 'usr_coach',
        display_name: 'Alex Cora',
        bats: null,
        throws: null
      },
      {
        id: userIdOfGumbo(divisionMember),
        legacyId: 'usr_division_member',
        display_name: 'Frank Francisco',
        bats: 'left',
        throws: 'right'
      },
      {
        id: userIdOfGumbo(outsider),
        legacyId: 'usr_outsider',
        display_name: 'Outsider'
      }
    ])
    await db
      .insertInto('memberships')
      .values([
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(child),
          team_id: team,
          is_player: true,
          jersey: '00',
          positions: ['P', 'SS']
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(coach),
          team_id: team,
          role: 'manager'
        }
      ])
      .execute()
    await db
      .insertInto('division_members')
      .values([
        {
          id: 'membership-division-member',
          division_id: division,
          user_id: userIdOfGumbo(divisionMember)
        },
        {
          id: 'membership-child',
          division_id: division,
          user_id: userIdOfGumbo(child)
        }
      ])
      .execute()
    await db
      .insertInto('games')
      .values({
        id: game,
        home_team_id: opponent,
        away_team_id: team,
        division_id: division,
        start_at: new Date('2026-09-22T10:00:00Z'),
        ingest_status: 'ok'
      })
      .execute()
    await db
      .insertInto('videos')
      .values({
        id: video,
        game_id: game,
        kind: 'program',
        title: 'Game',
        storage: 'peertube',
        status: 'unavailable',
        duration_sec: 120,
        start_at: new Date('2026-09-22T10:00:00Z')
      })
      .execute()
    await db
      .insertInto('game_player_stats')
      .values({
        id: 'stat-child',
        game_id: game,
        gumbo_id: child,
        team_id: team,
        pa: 2,
        ab: 2,
        h: 1,
        singles: 1,
        pitch_bf: 4,
        pitch_outs: 3,
        pitch_h: 1
      })
      .execute()
    await db
      .insertInto('events')
      .values({
        id: 'event-single',
        gameId: game,
        startTime: new Date('2026-09-22T10:00:30Z'),
        battingTeamId: team,
        titleOverride: 'Single: Jordan P',
        gumbo: JSON.stringify({
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'single', description: 'Jordan singles.' }
        })
      })
      .execute()
    const app = express()
    app.use((req, _res, next) => {
      const id = req.header('x-test-user')
      if (id != null)
        req.actor = {
          userId: userIdOfGumbo(Number(id)),
          isAdmin: false,
          scopes: []
        }
      next()
    })
    app.use(
      teamRoutes(db, {
        mediaRoot: '',
        ffmpegPath: '',
        mediaSecret: 'test',
        publicUrl: 'http://localhost',
        space: {
          endpoint: '',
          region: '',
          bucket: '',
          accessKeyId: '',
          secretAccessKey: ''
        }
      })
    )
    app.use(errorHandler)
    server = await new Promise<Server>(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => {
        resolve(listening)
      })
    })
    const bound = server.address()
    if (bound == null || typeof bound === 'string')
      throw new Error('Missing test port')
    address = `http://127.0.0.1:${bound.port}/teams/${team}/roster`
  })
  after(async function () {
    await new Promise<void>((resolve, reject) => {
      if (server == null) {
        resolve()
        return
      }
      server.close(error => {
        if (error != null) reject(error)
        else resolve()
      })
    })
    await db?.destroy()
    if (created) await admin.query(`drop database "${name}"`)
    await admin?.end()
  })
  it('returns handedness and exact ids for the team\u2019s members and its division\u2019s, the manager first', async function () {
    const response = await fetch(address, {
      headers: { 'x-test-user': String(coach) }
    })
    expect(response.status).equals(200)
    const raw: unknown = await response.json()
    if (!Array.isArray(raw)) throw new Error('Expected roster array')
    const roster = raw.map(asRosterEntry)
    expect(roster.map(row => row.section)).deep.equals([
      'admin',
      'player',
      'spectator'
    ])
    // A player who is a member of the division too is a player.
    expect(roster[1].inheritedFrom).equals(null)
    // The coach reads their player in full, beside the public label.
    expect(roster[1]).includes({
      userId: userIdOfGumbo(child),
      shortName: 'Jordan Pacheco',
      compactName: 'Jordan P',
      jersey: '00',
      bats: 'switch',
      throws: 'left',
      isPlayer: true
    })
    expect(roster[1].positions).deep.equals(['P', 'SS'])
    // A member of the division is a member of its teams, with no place on them.
    expect(roster[2]).includes({
      userId: userIdOfGumbo(divisionMember),
      gumboId: divisionMember,
      shortName: 'Frank F',
      bats: 'left',
      throws: 'right',
      isPlayer: false,
      role: 'member',
      jersey: null
    })
    expect(roster[2].compactName).equals(undefined)
    expect(roster[2].inheritedFrom).deep.equals({
      level: 'division',
      role: 'member'
    })
    expect(roster[0]).includes({ bats: null, throws: null })
    // The people match. `self` and the names follow whoever is reading: the
    // coach reads themselves and their player in full, the division's member
    // only themselves. Somebody in neither the team nor its division reads the
    // same people in the non-member view, every name and no face.
    const asMember = await fetch(address, {
      headers: { 'x-test-user': String(divisionMember) }
    })
    expect(asMember.status).equals(200)
    const memberRoster = ((await asMember.json()) as unknown[]).map(
      asRosterEntry
    )
    const asideFromReader = (
      rows: typeof roster
    ): Array<
      Omit<
        (typeof roster)[number],
        'self' | 'shortName' | 'nameFormat' | 'compactName'
      >
    > =>
      rows.map(
        ({
          self: _self,
          shortName: _shortName,
          nameFormat: _nameFormat,
          compactName: _compactName,
          ...row
        }) => row
      )
    expect(asideFromReader(memberRoster)).deep.equals(asideFromReader(roster))
    expect(roster.map(row => [row.shortName, row.compactName])).deep.equals([
      ['Alex Cora', 'Alex C'],
      ['Jordan Pacheco', 'Jordan P'],
      ['Frank F', undefined]
    ])
    expect(
      memberRoster.map(row => [row.shortName, row.compactName])
    ).deep.equals([
      ['Alex C', undefined],
      ['Jordan P', undefined],
      ['Frank Francisco', 'Frank F']
    ])
    expect(roster[0].self).equals(true)
    expect(roster[2].self).equals(false)
    expect(memberRoster[2].self).equals(true)
    expect(memberRoster[0].self).equals(false)
    const outsideResponse = await fetch(address, {
      headers: { 'x-test-user': String(outsider) }
    })
    expect(outsideResponse.status).equals(200)
    const outside = ((await outsideResponse.json()) as unknown[]).map(
      asRosterEntry
    )
    expect(outside.map(row => row.userId)).deep.equals(
      roster.map(row => row.userId)
    )
    expect(outside.every(row => row.avatarUrl === null)).equals(true)
  })
  it('includes private names only for players in an authorized management read', async function () {
    const response = await fetch(address + '?includeFullNames=true', {
      headers: { 'x-test-user': String(coach) }
    })
    expect(response.status).equals(200)
    const rows = ((await response.json()) as unknown[]).map(asRosterEntry)
    expect(
      rows.find(row => row.userId === userIdOfGumbo(child))?.nameDetails
    ).not.equals(undefined)
    expect(
      rows
        .filter(row => !row.isPlayer)
        .every(row => row.nameDetails === undefined)
    ).equals(true)
  })
  it('keeps existing team/game/video/box-score reads working after roster extraction', async function () {
    const origin = new URL(address).origin
    const get = async (path: string): Promise<unknown> => {
      const response = await fetch(origin + path, {
        headers: { 'x-test-user': String(coach) }
      })
      expect(response.status, path).equals(200)
      return await response.json()
    }
    const teams = await get('/teams')
    if (!Array.isArray(teams)) throw new Error('Expected team list')
    expect(teams.map(asTeamSummary).map(row => row.id)).deep.equals([team])
    const games = await get(`/teams/${team}/games`)
    if (!Array.isArray(games)) throw new Error('Expected game list')
    const listed = games.map(asGameSummary)
    expect(listed[0]).includes({
      id: game,
      homeTeamName: 'Hawks',
      awayTeamName: 'Owls',
      videoCount: 1
    })
    const raw = await get(`/games/${game}`)
    expect(raw).to.have.property('scoringOwner', null)
    const detail = asGameDetail(raw)
    expect(detail.scoringOwner).equals(null)
    expect(detail.videos[0]).includes({ id: video, status: 'unavailable' })
    const box = asBoxScore(await get(`/games/${game}/box-score`))
    // The coach reads his player in full, as on the roster.
    expect(box.batting[0]).includes({
      userId: userIdOfGumbo(child),
      shortName: 'Jordan Pacheco',
      h: 1,
      ab: 2,
      divisionAvg: 0.5
    })
    expect(box.pitching[0]).includes({
      userId: userIdOfGumbo(child),
      ip: '1.0'
    })
    const stats = await get(`/teams/${team}/stats?divisionId=${division}`)
    expect(stats).is.an('array')
    const highlights = asHighlightsResponse(
      await get(`/videos/${video}/highlights`)
    )
    expect(highlights.highlights).is.an('array')
    // Somebody signed in who is not a member reads the non-member view: the
    // game, the schedule and the highlights, and 403 for what is kept for
    // members.
    for (const [path, status] of [
      [`/games/${game}`, 200],
      [`/games/${game}/box-score`, 403],
      [`/teams/${team}/games`, 200],
      [`/teams/${team}/stats`, 403],
      [`/videos/${video}/highlights`, 200]
    ] as const) {
      expect(
        (
          await fetch(origin + path, {
            headers: { 'x-test-user': String(outsider) }
          })
        ).status,
        path
      ).equals(status)
    }
  })
  it('carries each player\u2019s walk-up song on this team, and no other team\u2019s', async function () {
    const song = {
      provider: 'appleMusic' as const,
      provider_id: '1440857781',
      isrc: null,
      title: 'Centerfield',
      artist: 'John Fogerty',
      album: null,
      artwork_url: null,
      duration_ms: 230000,
      start_ms: 10000,
      end_ms: 25000,
      set_by: userIdOfGumbo(coach)
    }
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(child),
        team_id: opponent,
        is_player: true
      })
      .execute()
    await db!
      .insertInto('walk_up_songs')
      .values([
        { ...song, team_id: team, user_id: userIdOfGumbo(child) },
        {
          ...song,
          team_id: opponent,
          user_id: userIdOfGumbo(child),
          provider: 'localFile',
          provider_id: 'lf:0123456789abcdef',
          title: 'Walkup Fixture',
          artist: 'TeamStation'
        }
      ])
      .execute()
    const read = async (path: string): Promise<unknown> => {
      const response = await fetch(new URL(address).origin + path, {
        headers: { 'x-test-user': String(child) }
      })
      expect(response.status, path).equals(200)
      return await response.json()
    }
    const here = await read(`/teams/${team}/roster`)
    // Still a bare array.
    if (!Array.isArray(here)) throw new Error('Expected roster array')
    const roster = here.map(asRosterEntry)
    const byUser = new Map(roster.map(row => [row.userId, row.walkUpSong]))
    expect(byUser.get(userIdOfGumbo(child))).deep.equals({
      provider: 'appleMusic',
      providerId: '1440857781',
      isrc: null,
      title: 'Centerfield',
      artist: 'John Fogerty',
      album: null,
      artworkUrl: null,
      durationMs: 230000,
      startMs: 10000,
      endMs: 25000
    })
    expect(byUser.get(userIdOfGumbo(coach))).equals(null)
    expect(byUser.get(userIdOfGumbo(divisionMember))).equals(null)
    const there = await read(`/teams/${opponent}/roster`)
    if (!Array.isArray(there)) throw new Error('Expected roster array')
    const theirs = there.map(asRosterEntry)
    expect(
      theirs.find(row => row.userId === userIdOfGumbo(child))?.walkUpSong
    ).to.include({
      provider: 'localFile',
      providerId: 'lf:0123456789abcdef',
      title: 'Walkup Fixture'
    })
  })
  it('refuses nobody signed in, and shows an outsider names without faces, or 404 for a team that is not there', async function () {
    expect((await fetch(address)).status).equals(401)
    const outside = await fetch(address, {
      headers: { 'x-test-user': String(outsider) }
    })
    expect(outside.status).equals(200)
    expect(
      ((await outside.json()) as unknown[])
        .map(asRosterEntry)
        .every(row => row.avatarUrl === null)
    ).equals(true)
    expect(
      (
        await fetch(address.replace(`/teams/${team}/`, '/teams/tem_missing/'), {
          headers: { 'x-test-user': String(outsider) }
        })
      ).status
    ).equals(404)
  })
})

describe('roster sections', function () {
  this.timeout(60000)
  let f: GuardianFixture
  beforeEach(async () => {
    f = await guardianFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  const read = async (): Promise<{
    raw: Array<Record<string, unknown>>
    roster: RosterEntry[]
  }> => {
    const response = await f.h.request(
      'GET',
      `/teams/${f.teamA}/roster`,
      undefined,
      f.people.admin
    )
    expect(response.status).equals(200)
    const raw = (await response.json()) as Array<Record<string, unknown>>
    return { raw, roster: raw.map(asRosterEntry) }
  }
  /** Each entry as `[userId, section, inheritedFrom]`, in roster order. */
  const placed = (
    roster: RosterEntry[]
  ): Array<[string, string, RosterEntry['inheritedFrom']]> =>
    roster.map(row => [row.userId, row.section, row.inheritedFrom])
  const user = async (
    id: number,
    name: string,
    mergedInto: number | null = null
  ): Promise<void> => {
    const [first, last] = name.split(' ')
    await insertFixtureUsers(f.h.db, {
      id,
      legacyId: `usr_roster_${id}`,
      display_name: name,
      first_name: first,
      last_name: last,
      merged_into: mergedInto == null ? null : userIdOfGumbo(mergedInto)
    })
  }
  const link = async (guardian: number, player: number): Promise<void> => {
    await f.h.db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(guardian),
        related_user_id: userIdOfGumbo(player),
        kind: 'guardian',
        can_manage: true,
        created_at: new Date()
      })
      .execute()
  }
  /** A division member: listed there, as nobody is only for playing. */
  const divisionMember = async (userId: number): Promise<void> => {
    await f.h.db
      .insertInto('division_members')
      .values({
        id: makeId('divisionMember'),
        user_id: userIdOfGumbo(userId),
        division_id: f.divisionA
      })
      .execute()
  }
  const give = async (
    userId: number,
    scopeType: 'league' | 'division' | 'team',
    scopeId: string,
    role: Role
  ): Promise<void> => {
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(userId),
        scope_type: scopeType,
        scope_id: scopeId,
        role,
        granted_by: userIdOfGumbo(f.people.admin),
        granted_at: new Date()
      })
      .execute()
  }

  it('orders identical roster labels by canonical id while retaining section priority', async function () {
    const ids = [35, 34, 33]
    for (const id of ids) {
      await user(id, 'Mookie Betts')
      await f.h.db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(id),
          team_id: f.teamA,
          is_player: true
        })
        .execute()
    }
    const { roster } = await read()
    const added = roster.filter(row =>
      ids.map(userIdOfGumbo).includes(row.userId)
    )
    expect(added.map(row => row.userId)).deep.equals(
      [33, 34, 35].map(userIdOfGumbo)
    )
    expect(new Set(added.map(row => row.shortName)).size).equals(1)
    expect(added.every(row => row.section === 'player')).equals(true)
    expect(roster.findIndex(row => row.section === 'admin')).lessThan(
      roster.findIndex(row => row.userId === userIdOfGumbo(33))
    )
  })

  it('lists admins, staff, players, family, spectators and followers, each once', async function () {
    // A member who neither plays nor holds a role.
    await user(230, 'Pat Neshek')
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(230),
        team_id: f.teamA,
        role: 'member',
        is_player: false
      })
      .execute()
    await f.h.db
      .updateTable('users')
      .set({ bats: 'left', throws: 'right' })
      .where('id', '=', userIdOfGumbo(f.people.guardian))
      .execute()

    const { raw, roster } = await read()
    const { admin, divisionCoach, teamCoach, assistant, scorekeeper } = f.people
    expect(placed(roster)).deep.equals(
      [
        [admin, 'admin', { level: 'league', role: 'admin' }],
        // The team's own staff by name, then the division's.
        [teamCoach, 'staff', null],
        [scorekeeper, 'staff', null],
        [assistant, 'staff', null],
        [divisionCoach, 'staff', { level: 'division', role: 'coach' }],
        [201, 'player', null],
        [202, 'player', null],
        [203, 'player', null],
        [204, 'player', null],
        [205, 'player', null],
        [f.people.guardian, 'family', null],
        [230, 'spectator', null],
        [f.people.follower, 'follower', null]
      ].map(([id, ...rest]) => [userIdOfGumbo(id as number), ...rest])
    )
    const byUser = new Map(roster.map(row => [row.userId, row]))
    expect(byUser.get(userIdOfGumbo(teamCoach))?.staffRoles).deep.equals([
      'coach'
    ])
    expect(byUser.get(userIdOfGumbo(assistant))?.staffRoles).deep.equals([
      'assistant'
    ])
    expect(byUser.get(userIdOfGumbo(scorekeeper))?.staffRoles).deep.equals([
      'scorekeeper'
    ])
    expect(byUser.get(userIdOfGumbo(divisionCoach))?.staffRoles).deep.equals([
      'coach'
    ])
    expect(byUser.get(userIdOfGumbo(admin))?.staffRoles).deep.equals([])
    // The league's admin reads its players in full.
    expect(byUser.get(userIdOfGumbo(201))).to.include({
      shortName: 'Alfonso Soriano',
      compactName: 'Alfonso S',
      jersey: '7',
      isPlayer: true
    })
    // A guardian, a division coach and a follower have no place on the team.
    for (const id of [f.people.guardian, divisionCoach, f.people.follower])
      expect(byUser.get(userIdOfGumbo(id))).to.include({
        role: 'member',
        isPlayer: false,
        jersey: null,
        walkUpSong: null
      })
    // The league's admin manages the team's people, and reads the family on
    // its list in full too (`mayViewFullNames`), the public label beside it.
    expect(byUser.get(userIdOfGumbo(f.people.guardian))).to.include({
      shortName: 'Tim Raines',
      compactName: 'Tim R',
      bats: 'left',
      throws: 'right'
    })
    expect(byUser.get(userIdOfGumbo(f.people.guardian))?.positions).deep.equals(
      []
    )
    expect(byUser.get(userIdOfGumbo(230))?.staffRoles).deep.equals([])
    for (const entry of raw) expect(entry).not.to.have.property('group')
  })

  it('lists the members of the team\u2019s division and league as spectators after its own, pilled with the level', async function () {
    const member = async (
      userId: number,
      level: 'division' | 'league'
    ): Promise<void> => {
      if (level === 'division')
        await f.h.db
          .insertInto('division_members')
          .values({
            id: makeId('divisionMember'),
            user_id: userIdOfGumbo(userId),
            division_id: f.divisionA
          })
          .execute()
      else
        await f.h.db
          .insertInto('league_members')
          .values({
            id: makeId('leagueMember'),
            user_id: userIdOfGumbo(userId),
            league_id: f.leagueA
          })
          .execute()
    }
    // One of the team's own, and a member of each level above it.
    await user(230, 'Pat Neshek')
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(230),
        team_id: f.teamA,
        role: 'member'
      })
      .execute()
    await user(250, 'Sid Fernandez')
    await member(250, 'division')
    await user(251, 'Lou Limmer')
    await member(251, 'league')
    // Both: the league is the higher.
    await user(252, 'Brett Butler')
    await member(252, 'division')
    await member(252, 'league')
    // Through a row since closed into the one they sign in as.
    await user(254, 'Cy Young')
    await user(253, 'Cy Young', 254)
    await member(253, 'division')
    // A disabled member is nobody's spectator.
    await user(255, 'Don Drysdale')
    await member(255, 'division')
    await f.h.db
      .updateTable('users')
      .set({ disabled_at: new Date() })
      .where('id', '=', userIdOfGumbo(255))
      .execute()
    // A player, a guardian and a coach keep the place they had.
    for (const id of [201, f.people.guardian, f.people.teamCoach])
      await member(id, 'division')

    const { roster } = await read()
    expect(
      placed(roster.filter(row => row.section === 'spectator'))
    ).deep.equals(
      [
        [230, 'spectator', null],
        // Then by name: Brett B, Cy Y, Lou L, Sid F.
        [252, 'spectator', { level: 'league', role: 'member' }],
        [254, 'spectator', { level: 'division', role: 'member' }],
        [251, 'spectator', { level: 'league', role: 'member' }],
        [250, 'spectator', { level: 'division', role: 'member' }]
      ].map(([id, ...rest]) => [userIdOfGumbo(id as number), ...rest])
    )
    const byUser = new Map(roster.map(row => [row.userId, row]))
    expect(byUser.get(userIdOfGumbo(201))).to.include({
      section: 'player',
      inheritedFrom: null
    })
    expect(byUser.get(userIdOfGumbo(f.people.guardian))).to.include({
      section: 'family',
      inheritedFrom: null
    })
    // Under a family member, the players here they guard, by the names the
    // list gives them; nobody else carries the field.
    expect(
      byUser.get(userIdOfGumbo(f.people.guardian))?.guardianOf
    ).deep.equals(['Alfonso Soriano'])
    expect(byUser.get(userIdOfGumbo(201))?.guardianOf).equals(undefined)
    expect(byUser.get(userIdOfGumbo(f.people.teamCoach))).to.include({
      section: 'staff',
      inheritedFrom: null
    })
    for (const id of [253, 255])
      expect(byUser.has(userIdOfGumbo(id)), String(id)).equals(false)
    expect(byUser.get(userIdOfGumbo(250))).to.include({
      role: 'member',
      isPlayer: false,
      jersey: null,
      walkUpSong: null
    })
  })

  it('names a player in full to whoever may read it, with the public label beside it, and short to everybody else', async function () {
    const as = async (reader: number): Promise<Map<string, RosterEntry>> => {
      const response = await f.h.request(
        'GET',
        `/teams/${f.teamA}/roster`,
        undefined,
        reader
      )
      expect(response.status).equals(200)
      const raw = (await response.json()) as unknown[]
      return new Map(
        raw.map(asRosterEntry).map(row => [row.userId, row] as const)
      )
    }
    const named = (
      roster: Map<string, RosterEntry>,
      id: number
    ): Pick<RosterEntry, 'shortName' | 'nameFormat' | 'compactName'> => {
      const { shortName, nameFormat, compactName } = roster.get(
        userIdOfGumbo(id)
      )!
      return { shortName, nameFormat, compactName }
    }
    const coach = await as(f.people.teamCoach)
    expect(named(coach, 201)).deep.equals({
      shortName: 'Alfonso Soriano',
      nameFormat: 'full',
      compactName: 'Alfonso S'
    })
    // The coach manages the team's people, so reads a follower on its list
    // in full too, though they may not change the name.
    expect(named(coach, f.people.follower)).deep.equals({
      shortName: 'Grant Hartwig',
      nameFormat: 'full',
      compactName: 'Grant H'
    })
    // A guardian reads their own child in full, and another child short.
    const guardian = await as(f.people.guardian)
    expect(named(guardian, 201)).deep.equals({
      shortName: 'Alfonso Soriano',
      nameFormat: 'full',
      compactName: 'Alfonso S'
    })
    expect(named(guardian, 202)).deep.equals({
      shortName: 'Ben C',
      nameFormat: undefined,
      compactName: undefined
    })
    // A follower reads everybody short, with no second label.
    const follower = await as(f.people.follower)
    for (const id of [201, 202])
      expect(named(follower, id).compactName).equals(undefined)
    expect(named(follower, 201).shortName).equals('Alfonso S')
    expect(
      guardian.get(userIdOfGumbo(f.people.guardian))?.guardianOf
    ).deep.equals(['Alfonso Soriano'])
  })

  it('gives a player on two teams of different formats one id and no label on both rosters and the level list', async function () {
    const alfonso = userIdOfGumbo(201)
    const comets = (
      await f.h.db
        .selectFrom('memberships')
        .select('team_id')
        .where('user_id', '=', alfonso)
        .where('team_id', '<>', f.teamA)
        .executeTakeFirstOrThrow()
    ).team_id
    // Each team writes his name its own way.
    await f.h.db
      .updateTable('teams')
      .set({ player_name_privacy: 'initialLast' })
      .where('id', '=', f.teamA)
      .execute()
    await f.h.db
      .updateTable('teams')
      .set({ player_name_privacy: 'initials' })
      .where('id', '=', comets)
      .execute()
    const row = async (
      path: string,
      reader: number
    ): Promise<RosterEntry & Record<string, unknown>> => {
      const response = await f.h.request('GET', path, undefined, reader)
      expect(response.status, path).equals(200)
      const body = (await response.json()) as unknown
      const rows = (
        Array.isArray(body) ? body : (body as { people: unknown[] }).people
      ) as Array<RosterEntry & Record<string, unknown>>
      return rows.find(entry => entry.userId === alfonso)!
    }
    const hawks = await row(`/teams/${f.teamA}/roster`, f.people.admin)
    const other = await row(`/teams/${comets}/roster`, f.people.admin)
    // A player is on the division's list only through another tie there.
    await divisionMember(201)
    const division = await row(
      `/divisions/${f.divisionA}/people`,
      f.people.admin
    )
    // A reader who sees his full name and one who reads his team's format
    // get the one id, which alone colours his tile.
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(f.people.follower),
        team_id: f.teamA,
        role: 'member',
        is_player: false
      })
      .execute()
    const member = await row(`/teams/${f.teamA}/roster`, f.people.follower)
    expect(member.shortName).equals('A Soriano')
    expect(hawks.shortName).equals('Alfonso Soriano')
    for (const entry of [hawks, other, division, member]) {
      expect(entry.userId).equals(alfonso)
      expect(entry).not.have.property('publicName')
    }
  })

  it('lines each person up on the team’s roster with only that team’s family, and with the teams on a division’s list', async function () {
    // Tim also guards a player of a team nobody here may see.
    await user(230, 'Willie Mays')
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(230),
        team_id: f.rookies,
        role: 'member',
        is_player: true
      })
      .execute()
    await link(f.people.guardian, 230)
    const lines = async (reader: number): Promise<Map<string, string>> => {
      const response = await f.h.request(
        'GET',
        `/teams/${f.teamA}/roster`,
        undefined,
        reader
      )
      expect(response.status).equals(200)
      return new Map(
        ((await response.json()) as unknown[])
          .map(asRosterEntry)
          .map(row => [row.userId, row.affiliations] as const)
      )
    }
    const tim = userIdOfGumbo(f.people.guardian)
    const alfonso = userIdOfGumbo(201)
    // The team is the page: no team is named, nor Willie, who is not on it.
    const coach = await lines(f.people.teamCoach)
    expect(coach.get(tim)).equals('Guardian of Alfonso Soriano')
    expect(coach.get(alfonso)).equals('Guardians: Tim Raines')
    expect(coach.get(userIdOfGumbo(202))).equals('')
    // Somebody outside the team sees none of its players, so no family of
    // one, though he sees Willie on his own team.
    const outsider = await lines(f.people.oneTeam)
    expect(outsider.get(alfonso)).equals('')
    expect(outsider.get(tim)).equals('')
    // A plain member of the team reads the public names.
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(f.people.follower),
        team_id: f.teamA,
        role: 'member',
        is_player: false
      })
      .execute()
    const member = await lines(f.people.follower)
    expect(member.get(tim)).equals('Guardian of Alfonso S')
    expect(member.get(alfonso)).equals('Guardians: Tim R')
    // A division's list names the teams the reader may see: the league's
    // administrator sees both of Alfonso's, and not Willie's. Alfonso is on
    // it as a member of the division, as nobody is there only for playing.
    await divisionMember(201)
    const division = await f.h.request(
      'GET',
      `/divisions/${f.divisionA}/people`,
      undefined,
      f.people.admin
    )
    expect(division.status).equals(200)
    const people = (
      (await division.json()) as { people: unknown[] }
    ).people.map(asRosterEntry)
    expect(people.find(row => row.userId === tim)?.affiliations).equals(
      'Guardian of Alfonso Soriano · Demo Comets, Demo Hawks'
    )
    expect(people.find(row => row.userId === alfonso)?.affiliations).equals(
      'Guardians: Tim Raines · Demo Comets, Demo Hawks'
    )
  })

  it('keeps the public label beside a name read in full only, and none beside a teammate who shares its short form', async function () {
    for (const [id, name] of [
      [61, 'Chris Sale'],
      [62, 'Chris Sabo']
    ] as const) {
      await user(id, name)
      await f.h.db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(id),
          team_id: f.teamA,
          is_player: true
        })
        .execute()
    }
    await link(f.people.guardian, 61)
    const as = async (reader: number): Promise<Map<string, RosterEntry>> => {
      const response = await f.h.request(
        'GET',
        `/teams/${f.teamA}/roster`,
        undefined,
        reader
      )
      expect(response.status).equals(200)
      const raw = (await response.json()) as unknown[]
      return new Map(
        raw.map(asRosterEntry).map(row => [row.userId, row] as const)
      )
    }
    const named = (
      roster: Map<string, RosterEntry>,
      id: number
    ): Pick<RosterEntry, 'shortName' | 'nameFormat' | 'compactName'> => {
      const { shortName, nameFormat, compactName } = roster.get(
        userIdOfGumbo(id)
      )!
      return { shortName, nameFormat, compactName }
    }
    // The public reads the two the same: each name in its format alone.
    const follower = await as(f.people.follower)
    expect([named(follower, 61), named(follower, 62)]).deep.equals([
      { shortName: 'Chris S', nameFormat: undefined, compactName: undefined },
      { shortName: 'Chris S', nameFormat: undefined, compactName: undefined }
    ])
    // Sale's guardian reads him in full, beside the label everyone else
    // reads; Sabo reads as the public reads him, with nothing beside.
    const guardian = await as(f.people.guardian)
    expect([named(guardian, 61), named(guardian, 62)]).deep.equals([
      {
        shortName: 'Chris Sale',
        nameFormat: 'full',
        compactName: 'Chris S'
      },
      { shortName: 'Chris S', nameFormat: undefined, compactName: undefined }
    ])
  })

  it('lists followers last, through a team merged into this one, never twice and never a disabled one', async function () {
    const follow = async (
      userId: number,
      groupId: string,
      groupType: 'league' | 'division' | 'team' = 'team'
    ): Promise<void> => {
      await f.h.db
        .insertInto('follows')
        .values({
          user_id: userIdOfGumbo(userId),
          group_type: groupType,
          group_id: groupId
        })
        .execute()
    }
    await user(260, 'Freddie Freeman')
    await follow(260, f.teamA)
    // A follow of a team since merged into this one.
    await f.h.db
      .insertInto('teams')
      .values({ id: 'tem_roster_old', name: 'Old Hawks', merged_into: f.teamA })
      .execute()
    await user(261, 'Mo Vaughn')
    await follow(261, 'tem_roster_old')
    // A member who follows too is a spectator, and a player a player.
    await user(230, 'Pat Neshek')
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(230),
        team_id: f.teamA,
        role: 'member'
      })
      .execute()
    await follow(230, f.teamA)
    await follow(201, f.teamA)
    // Nobody disabled, no closed row, and no follower of the division alone.
    await user(262, 'Dizzy Dean')
    await follow(262, f.teamA)
    await f.h.db
      .updateTable('users')
      .set({ disabled_at: new Date() })
      .where('id', '=', userIdOfGumbo(262))
      .execute()
    await user(264, 'Gus Triandos')
    await user(263, 'Gus Triandos', 264)
    await follow(263, f.teamA)
    await user(265, 'Sammy Sosa')
    await follow(265, f.divisionA, 'division')

    const { roster } = await read()
    // By name: Freddie F, Grant H, Mo V; and last.
    expect(placed(roster.slice(-3))).deep.equals(
      [
        [260, 'follower', null],
        [f.people.follower, 'follower', null],
        [261, 'follower', null]
      ].map(([id, ...rest]) => [userIdOfGumbo(id as number), ...rest])
    )
    expect(roster.filter(row => row.section === 'follower')).to.have.length(3)
    expect(
      roster.filter(row => row.userId === userIdOfGumbo(230))
    ).to.have.length(1)
    expect(
      roster.find(row => row.userId === userIdOfGumbo(230))?.section
    ).equals('spectator')
    expect(
      roster.filter(row => row.userId === userIdOfGumbo(201))
    ).to.have.length(1)
    expect(
      roster.find(row => row.userId === userIdOfGumbo(201))?.section
    ).equals('player')
    for (const id of [262, 263, 264, 265])
      expect(
        roster.some(row => row.userId === userIdOfGumbo(id)),
        String(id)
      ).equals(false)

    // Somebody who is not a member reads the followers too, with no faces.
    const response = await f.h.request(
      'GET',
      `/teams/${f.teamA}/roster`,
      undefined,
      f.people.oneTeam
    )
    expect(response.status).equals(200)
    const outside = ((await response.json()) as unknown[]).map(asRosterEntry)
    expect(outside.map(row => [row.userId, row.section])).deep.equals(
      roster.map(row => [row.userId, row.section])
    )
    expect(outside.every(row => row.avatarUrl === null)).equals(true)
  })

  it('lists a coach who is also a guardian once, under Staff', async function () {
    await link(f.people.teamCoach, 202)
    const { roster } = await read()
    const coach = roster.filter(
      row => row.userId === userIdOfGumbo(f.people.teamCoach)
    )
    expect(coach).to.have.length(1)
    expect(coach[0]).to.include({ section: 'staff', inheritedFrom: null })
    expect(
      roster.filter(row => row.section === 'family').map(row => row.userId)
    ).deep.equals([f.people.guardian].map(userIdOfGumbo))
  })

  it('pills the highest level holding the placing role, and only that role', async function () {
    const { teamCoach, assistant, scorekeeper, divisionCoach } = f.people
    // A team coach who coaches the whole league too.
    await give(teamCoach, 'league', f.leagueA, 'coach')
    // An assistant of the team who keeps score for the league: the
    // assistant flag places them, and that is the team's.
    await give(assistant, 'league', f.leagueA, 'scorekeeper')
    const { roster } = await read()
    expect(placed(roster.filter(row => row.section === 'staff'))).deep.equals(
      [
        [scorekeeper, 'staff', null],
        [assistant, 'staff', null],
        [teamCoach, 'staff', { level: 'league', role: 'coach' }],
        [divisionCoach, 'staff', { level: 'division', role: 'coach' }]
      ].map(([id, ...rest]) => [userIdOfGumbo(id as number), ...rest])
    )
    const byUser = new Map(roster.map(row => [row.userId, row]))
    expect(byUser.get(userIdOfGumbo(assistant))?.staffRoles).deep.equals([
      'assistant',
      'scorekeeper'
    ])
    expect(byUser.get(userIdOfGumbo(teamCoach))?.staffRoles).deep.equals([
      'coach'
    ])
  })

  it('lists a player\u2019s guardians across merged rows, by the row each signs in as', async function () {
    // A guardian whose link was made from a row since closed into another.
    await user(241, 'Randy Myers')
    await user(240, 'Randy Myers', 241)
    await link(240, 203)
    // A link to a row of Drew's that was closed into him.
    await user(243, 'Sam Fuld')
    await user(242, 'Drew Ellis', 204)
    await link(243, 242)
    // A row of Eli's linked to Eli is Eli, not a parent of his.
    await user(244, 'Elijah Dukes', 205)
    await link(244, 205)

    const { roster } = await read()
    // By name: Randy M, Sam F, Tim R.
    expect(
      roster.filter(row => row.section === 'family').map(row => row.userId)
    ).deep.equals([241, 243, f.people.guardian].map(userIdOfGumbo))
    for (const id of [240, 242, 244])
      expect(roster.some(row => row.userId === userIdOfGumbo(id))).equals(false)
    expect(
      await guardiansOf(f.h.db, [
        userIdOfGumbo(205),
        userIdOfGumbo(204),
        userIdOfGumbo(203),
        userIdOfGumbo(204)
      ])
    ).deep.equals([241, 243].map(userIdOfGumbo))
  })

  it('leaves out a disabled guardian or inherited staff member, and keeps a disabled member', async function () {
    const { guardian, divisionCoach, scorekeeper } = f.people
    const disable = async (id: number): Promise<void> => {
      await f.h.db
        .updateTable('users')
        .set({ disabled_at: new Date() })
        .where('id', '=', userIdOfGumbo(id))
        .execute()
    }
    const before = (await read()).roster.map(row => row.userId)
    for (const id of [guardian, divisionCoach, scorekeeper])
      expect(before, String(id)).includes(userIdOfGumbo(id))
    await disable(guardian)
    await disable(divisionCoach)
    await disable(scorekeeper)

    const { roster } = await read()
    // Neither is on the team: their account was all that listed them.
    expect(roster.some(row => row.userId === userIdOfGumbo(guardian))).equals(
      false
    )
    expect(
      roster.some(row => row.userId === userIdOfGumbo(divisionCoach))
    ).equals(false)
    expect(roster.filter(row => row.section === 'family')).deep.equals([])
    // A member stays, as before, though the role no longer counts.
    expect(
      roster.some(row => row.userId === userIdOfGumbo(scorekeeper))
    ).equals(true)
    expect(await guardiansOf(f.h.db, [userIdOfGumbo(201)])).deep.equals([])
  })
})
