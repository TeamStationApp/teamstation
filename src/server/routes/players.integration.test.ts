import type { Server } from 'node:http'

import { expect } from 'chai'
import express from 'express'
import { type Insertable, Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { asPlayerDetail, asRosterEntry } from '../../common/api'
import { storedGuests } from '../../common/guests'
import { makeId } from '../../common/ids'
import { asNewRosterPlayer } from '../../common/playerSettings'
import type { Role } from '../../common/roles'
import { teamsOfRow } from '../../common/teamLists'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { mayEditName } from '../access'
import type { Database, ScopeRolesTable } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { createGuestPlayer } from '../games/guestPlayers'
import type { MediaContext } from '../media/mediaContext'
import { storeWallPoints } from '../media/wallTimeline'
import { withAudit } from '../middleware/withAudit'
import { errorHandler } from '../middleware/withErrors'
import { highlightSettings } from '../settings'
import { meRoutes } from './me'
import { peopleRoutes } from './people'
import { playerRoutes, teamsOf } from './players'
import { teamRoutes } from './teams'

/**
 * Who may read a child's whole name, who may **change** it, and which teams a
 * player has played for.
 *
 * The app draws `Jordan P` for everybody. The whole name, to read and to
 * change, goes to the staff of the child's team — anybody holding a role on
 * it, set there or on its division or league — a parent, the child and a site
 * administrator. It fails silently in the wrong direction — nobody
 * complains that a name was shortened, so a gate that had quietly opened
 * would stay open.
 */
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_players_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const legacyOf = new Map<number, string>()
function mintUser(): number {
  const made = mintUserId(id => legacyOf.has(id))
  legacyOf.set(made.userId, made.legacyId)
  return made.userId
}
function legacyId(userId: number): string {
  const id = legacyOf.get(userId)
  if (id == null) throw new Error(`no legacy id for ${userId}`)
  return id
}

describe('a player, and who may change their name', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database>

  const teamId = makeId('team')
  const otherTeamId = makeId('team')
  const divisionId = makeId('division')
  const childId = mintUser()
  const parentId = mintUser()
  const coachId = mintUser()
  const strangerId = mintUser()
  const divisionAdminId = mintUser()
  const leagueId = makeId('league')
  // One person per flag on the Badgers, a coach of the league above them, a
  // coach of the Legends only, and a site administrator with no role at all.
  const teamCoachId = mintUser()
  const assistantId = mintUser()
  const scorekeeperId = mintUser()
  const songkeeperId = mintUser()
  const videographerId = mintUser()
  const leagueCoachId = mintUser()
  const otherCoachId = mintUser()
  const siteAdminId = mintUser()
  // A player on both teams, and one on the Legends alone, for the settings a
  // coach may change.
  const bothTeamsId = mintUser()
  const legendId = mintUser()
  let server: Server | undefined
  let base = ''

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await admin.query(`create database ${scratchName}`)

    pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })

    await db
      .insertInto('leagues')
      .values({ id: leagueId, name: 'Spring league' })
      .execute()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: divisionId,
        name: 'Spring 2026',
        year: 2026,
        league_id: leagueId
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: teamId, name: 'Badgers' },
        { id: otherTeamId, name: 'Legends' }
      ])
      .execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: divisionId, team_id: teamId })
      .execute()
    // This fixture explicitly models management in addition to competition.
    await db
      .updateTable('teams')
      .set({ league_id: leagueId })
      .where('id', '=', teamId)
      .execute()
    await db
      .insertInto('division_team_parents')
      .values({ division_id: divisionId, team_id: teamId })
      .execute()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(childId),
        legacyId: legacyId(childId),
        display_name: 'Jordan Pacheco',
        first_name: 'Jordan',
        last_name: 'Pacheco',
        bats: 'left'
      },
      ...[
        teamCoachId,
        assistantId,
        scorekeeperId,
        songkeeperId,
        videographerId,
        leagueCoachId,
        otherCoachId,
        siteAdminId
      ].map(id => ({
        id,
        legacyId: legacyId(id),
        display_name: 'A Helper',
        is_admin: id === siteAdminId
      })),
      {
        id: userIdOfGumbo(parentId),
        legacyId: legacyId(parentId),
        display_name: 'A Parent'
      },
      {
        id: userIdOfGumbo(bothTeamsId),
        legacyId: legacyId(bothTeamsId),
        display_name: 'Alfonso Soriano',
        first_name: 'Alfonso',
        last_name: 'Soriano'
      },
      {
        id: userIdOfGumbo(legendId),
        legacyId: legacyId(legendId),
        display_name: 'Lee Smith',
        first_name: 'Lee',
        last_name: 'Smith'
      },
      {
        id: userIdOfGumbo(coachId),
        legacyId: legacyId(coachId),
        display_name: 'A Coach'
      },
      {
        id: userIdOfGumbo(strangerId),
        legacyId: legacyId(strangerId),
        display_name: 'Somebody Else'
      },
      {
        id: userIdOfGumbo(divisionAdminId),
        legacyId: legacyId(divisionAdminId),
        display_name: 'A Division Admin'
      }
    ])
    await db
      .insertInto('memberships')
      .values([
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(childId),
          team_id: teamId,
          is_player: true,
          jersey: '12'
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(coachId),
          team_id: teamId,
          role: 'manager'
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(strangerId),
          team_id: teamId
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(parentId),
          team_id: otherTeamId
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(bothTeamsId),
          team_id: teamId,
          is_player: true,
          jersey: '4',
          positions: ['CF']
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(bothTeamsId),
          team_id: otherTeamId,
          is_player: true,
          jersey: '9',
          positions: ['P']
        },
        {
          id: makeId('membership'),
          user_id: userIdOfGumbo(legendId),
          team_id: otherTeamId,
          is_player: true,
          jersey: '1'
        },
        // Everybody with a flag can see the Badgers, as the manage page
        // leaves them: a member of the team they hold it on.
        ...[
          teamCoachId,
          assistantId,
          scorekeeperId,
          songkeeperId,
          videographerId,
          otherCoachId
        ].map(id => ({
          id: makeId('membership'),
          user_id: userIdOfGumbo(id),
          team_id: teamId
        }))
      ])
      .execute()
    await db
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        user_id: userIdOfGumbo(leagueCoachId),
        league_id: leagueId,
        role: 'member',
        source: 'manual'
      })
      .execute()
    const flag = (
      userId: number,
      scopeType: 'league' | 'division' | 'team',
      scopeId: string,
      role: Role
    ): Insertable<ScopeRolesTable> => ({
      id: makeId('scopeRole'),
      user_id: userIdOfGumbo(userId),
      scope_type: scopeType,
      scope_id: scopeId,
      role,
      granted_by: null,
      granted_at: new Date()
    })
    await db
      .insertInto('scope_roles')
      .values([
        flag(teamCoachId, 'team', teamId, 'coach'),
        flag(assistantId, 'team', teamId, 'assistant'),
        flag(scorekeeperId, 'team', teamId, 'scorekeeper'),
        flag(songkeeperId, 'team', teamId, 'songkeeper'),
        flag(videographerId, 'team', teamId, 'videographer'),
        flag(leagueCoachId, 'league', leagueId, 'coach'),
        flag(otherCoachId, 'team', otherTeamId, 'coach')
      ])
      .execute()

    const media: MediaContext = {
      ffmpegPath: '',
      mediaRoot: '',
      mediaSecret: 'test',
      publicUrl: 'http://localhost',
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: ''
      }
    }
    const app = express()
    app.use((req, _res, next) => {
      const id = req.header('x-test-user')
      if (id != null) {
        req.actor = {
          userId: userIdOfGumbo(Number(id)),
          isAdmin: Number(id) === siteAdminId,
          scopes: []
        }
      }
      next()
    })
    app.use(express.json())
    app.use(withAudit(db))
    app.use(playerRoutes(db, media))
    app.use(teamRoutes(db, media))
    app.use(meRoutes(db, undefined, media))
    app.use(peopleRoutes(db, media))
    app.use(errorHandler)
    server = await new Promise<Server>(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => {
        resolve(listening)
      })
    })
    const bound = server.address()
    if (bound == null || typeof bound === 'string') throw new Error('no port')
    base = `http://127.0.0.1:${bound.port}`
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(parentId),
        related_user_id: userIdOfGumbo(childId),
        kind: 'guardian'
      })
      .execute()
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(divisionAdminId),
        scope_type: 'division',
        scope_id: divisionId
      })
      .execute()
  })

  after(async function () {
    await new Promise<void>(resolve => {
      if (server == null) resolve()
      else
        server.close(() => {
          resolve()
        })
    })
    await pool?.end()
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
  })

  const about = { isAdmin: false }

  it('lets a parent change it', async function () {
    expect(
      await mayEditName(
        db,
        userIdOfGumbo(parentId),
        userIdOfGumbo(childId),
        about
      )
    ).equals(true)
  })

  it('lets a site administrator change it', async function () {
    expect(
      await mayEditName(db, userIdOfGumbo(strangerId), userIdOfGumbo(childId), {
        isAdmin: true
      })
    ).equals(true)
  })

  it('lets a player change their own', async function () {
    expect(
      await mayEditName(
        db,
        userIdOfGumbo(childId),
        userIdOfGumbo(childId),
        about
      )
    ).equals(true)
  })

  // Team admins, coaches, assistants and scorekeepers can see and edit a
  // child's full name: a scorekeeper may be the only person keeping the
  // roster. A songkeeper or videographer, a team-mate, a parent of somebody
  // else and the staff of another team cannot.
  it('lets the roster managers of the child’s team change it, and nobody else', async function () {
    for (const staff of [
      coachId,
      divisionAdminId,
      teamCoachId,
      assistantId,
      scorekeeperId,
      leagueCoachId
    ]) {
      expect(
        await mayEditName(
          db,
          userIdOfGumbo(staff),
          userIdOfGumbo(childId),
          about
        ),
        String(staff)
      ).equals(true)
    }
    for (const outsider of [
      songkeeperId,
      videographerId,
      strangerId,
      otherCoachId
    ]) {
      expect(
        await mayEditName(
          db,
          userIdOfGumbo(outsider),
          userIdOfGumbo(childId),
          about
        ),
        String(outsider)
      ).equals(false)
    }
    // The Legends' coach has the Legends' player, and the Badgers' staff
    // do not.
    expect(
      await mayEditName(
        db,
        userIdOfGumbo(otherCoachId),
        userIdOfGumbo(legendId),
        about
      )
    ).equals(true)
    expect(
      await mayEditName(
        db,
        userIdOfGumbo(teamCoachId),
        userIdOfGumbo(legendId),
        about
      )
    ).equals(false)
    expect(
      await mayEditName(
        db,
        userIdOfGumbo(parentId),
        userIdOfGumbo(legendId),
        about
      )
    ).equals(false)
  })

  const post = async (
    path: string,
    viewer: number | undefined,
    body: unknown
  ): Promise<{ status: number; body: unknown }> => {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(viewer == null ? {} : { 'x-test-user': String(viewer) })
      },
      body: JSON.stringify(body)
    })
    return { status: response.status, body: await response.json() }
  }

  const get = async (
    path: string,
    viewer: number
  ): Promise<{ status: number; body: unknown }> => {
    const response = await fetch(`${base}${path}`, {
      headers: { 'x-test-user': String(viewer) }
    })
    return { status: response.status, body: await response.json() }
  }

  // Everybody who can see the team in this fixture, from a site admin down.
  const everyViewer = (): number[] => [
    teamCoachId,
    assistantId,
    leagueCoachId,
    coachId,
    childId,
    siteAdminId,
    scorekeeperId,
    songkeeperId,
    videographerId,
    strangerId,
    otherCoachId
  ]

  // Who may read the child's whole name (`mayEditName`): the team's roster
  // managers and the coach above it, the child, and a site administrator.
  // A songkeeper, a videographer, a stranger and another team's coach may not.
  const readsInFull = (): number[] => [
    teamCoachId,
    assistantId,
    leagueCoachId,
    coachId,
    childId,
    siteAdminId,
    scorekeeperId
  ]

  it('names the player on their page in full to whoever may read it, and short to everybody else', async function () {
    for (const viewer of everyViewer()) {
      const answer = await get(`/players/${userIdOfGumbo(childId)}`, viewer)
      expect(answer.status, String(viewer)).equals(200)
      const full = readsInFull().includes(viewer)
      expect(asPlayerDetail(answer.body).name, String(viewer)).equals(
        full ? 'Jordan Pacheco' : 'Jordan P'
      )
      if (!full)
        expect(JSON.stringify(answer.body), String(viewer)).not.includes(
          'Pacheco'
        )
      expect(answer.body, String(viewer)).not.have.property('fullName')
    }
    // Their guardian reads them in full too.
    const parent = await get(`/players/${userIdOfGumbo(childId)}`, parentId)
    expect(asPlayerDetail(parent.body).name).equals('Jordan Pacheco')
  })

  it('names the player on the roster in full to whoever may read it, with the public label beside it', async function () {
    for (const viewer of everyViewer()) {
      const answer = await get(`/teams/${teamId}/roster`, viewer)
      expect(answer.status, String(viewer)).equals(200)
      if (!Array.isArray(answer.body)) throw new Error('Expected roster array')
      const child = answer.body
        .map(asRosterEntry)
        .find(entry => entry.userId === userIdOfGumbo(childId))
      if (readsInFull().includes(viewer)) {
        expect(child, String(viewer)).includes({
          shortName: 'Jordan Pacheco',
          compactName: 'Jordan P'
        })
        continue
      }
      expect(child?.shortName, String(viewer)).equals('Jordan P')
      expect(child?.compactName, String(viewer)).equals(undefined)
      expect(JSON.stringify(answer.body), String(viewer)).not.includes(
        'Pacheco'
      )
    }
  })

  it('gives the name field to the roster managers of the team, and to nobody else on it', async function () {
    for (const viewer of [
      teamCoachId,
      assistantId,
      scorekeeperId,
      coachId,
      leagueCoachId
    ]) {
      const answer = await get(
        `/players/${userIdOfGumbo(childId)}/name`,
        viewer
      )
      expect(answer.status, String(viewer)).equals(200)
      expect(answer.body).deep.include({
        firstName: 'Jordan',
        lastName: 'Pacheco'
      })
      const detail = asPlayerDetail(
        (await get(`/players/${userIdOfGumbo(childId)}`, viewer)).body
      )
      expect(detail.canEditName, String(viewer)).equals(true)
    }
    // A parent on another team asks for the name alone.
    expect(
      (await get(`/players/${userIdOfGumbo(childId)}/name`, parentId)).status
    ).equals(200)
    for (const viewer of [
      songkeeperId,
      videographerId,
      strangerId,
      otherCoachId
    ]) {
      const answer = await get(
        `/players/${userIdOfGumbo(childId)}/name`,
        viewer
      )
      expect(answer.status, String(viewer)).equals(404)
      const detail = asPlayerDetail(
        (await get(`/players/${userIdOfGumbo(childId)}`, viewer)).body
      )
      expect(detail.canEditName, String(viewer)).equals(false)
    }
  })

  /**
   * Two rows closed into the child, one into the other, and a parent who can
   * see the team and is linked to the oldest of them alone: what an import
   * leaves when a child's placeholder rows are merged into the real one. Every
   * row it adds is gone again once `check` returns.
   */
  const withClosedRows = async (
    check: (rows: {
      oldest: number
      closer: number
      parent: number
    }) => Promise<void>
  ): Promise<void> => {
    const [oldest, closer, parent] = [mintUser(), mintUser(), mintUser()]
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(closer),
        legacyId: legacyId(closer),
        display_name: 'Jordan P',
        merged_into: userIdOfGumbo(childId)
      },
      {
        id: userIdOfGumbo(oldest),
        legacyId: legacyId(oldest),
        display_name: 'Jordan',
        merged_into: userIdOfGumbo(closer)
      },
      {
        id: userIdOfGumbo(parent),
        legacyId: legacyId(parent),
        display_name: 'Albert Pujols'
      }
    ])
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: teamId,
        user_id: userIdOfGumbo(parent)
      })
      .execute()
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(parent),
        related_user_id: userIdOfGumbo(oldest),
        kind: 'guardian'
      })
      .execute()
    try {
      await check({ oldest, closer, parent })
    } finally {
      await db
        .deleteFrom('users')
        .where('id', 'in', [
          userIdOfGumbo(parent),
          userIdOfGumbo(oldest),
          userIdOfGumbo(closer)
        ])
        .execute()
    }
  }

  it('offers the name field to a parent linked to a row merged into the child', async function () {
    await withClosedRows(async ({ parent }) => {
      const page = await get(`/players/${userIdOfGumbo(childId)}`, parent)
      expect(page.status).equals(200)
      expect(asPlayerDetail(page.body).canEditName).equals(true)
      // No tile label: the page's tile is the id's colour for every reader.
      expect(page.body).not.have.property('publicName')
      const name = await get(`/players/${userIdOfGumbo(childId)}/name`, parent)
      expect(name.status).equals(200)
      expect(name.body).deep.include({ lastName: 'Pacheco' })

      const stranger = await get(
        `/players/${userIdOfGumbo(childId)}`,
        strangerId
      )
      expect(asPlayerDetail(stranger.body).canEditName).equals(false)
      expect(stranger.body).not.have.property('publicName')
    })
  })

  it('sends the name of a merged-away row on to the open row, and answers anybody refused with 404', async function () {
    await withClosedRows(async ({ oldest, closer, parent }) => {
      const ask = async (id: number, viewer: number): Promise<Response> =>
        await fetch(`${base}/players/${userIdOfGumbo(id)}/name`, {
          headers: { 'x-test-user': String(viewer) },
          redirect: 'manual'
        })

      // Straight to the open row, however long the chain: one hop, not one
      // per merge.
      for (const id of [oldest, closer]) {
        for (const viewer of [parent, parentId, teamCoachId]) {
          const answer = await ask(id, viewer)
          expect(answer.status, `${id} ${viewer}`).equals(303)
          expect(answer.headers.get('location')).equals(
            `/api/v1/players/${userIdOfGumbo(childId)}/name`
          )
        }
        for (const viewer of [strangerId, otherCoachId]) {
          expect((await ask(id, viewer)).status, String(viewer)).equals(404)
        }
      }
    })
  })

  it('answers a closed row itself when its chain never reaches an open one', async function () {
    // Two rows closed into each other: bad data, but no reason to send the
    // editor round in circles.
    const [one, two] = [mintUser(), mintUser()]
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(one),
        legacyId: legacyId(one),
        display_name: 'Jordan'
      },
      {
        id: userIdOfGumbo(two),
        legacyId: legacyId(two),
        display_name: 'Jordan P'
      }
    ])
    await db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(two) })
      .where('id', '=', userIdOfGumbo(one))
      .execute()
    await db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(one) })
      .where('id', '=', userIdOfGumbo(two))
      .execute()
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(parentId),
        related_user_id: userIdOfGumbo(one),
        kind: 'guardian'
      })
      .execute()
    try {
      const answer = await fetch(`${base}/players/${userIdOfGumbo(one)}/name`, {
        headers: { 'x-test-user': String(parentId) },
        redirect: 'manual'
      })
      expect(answer.status).equals(200)
      expect(await answer.json()).deep.include({
        userId: userIdOfGumbo(one),
        displayName: 'Jordan'
      })
    } finally {
      await db
        .deleteFrom('users')
        .where('id', 'in', [userIdOfGumbo(one), userIdOfGumbo(two)])
        .execute()
    }
  })

  const put = async (
    path: string,
    viewer: number,
    body: unknown
  ): Promise<{ status: number; body: unknown }> => {
    const response = await fetch(`${base}${path}`, {
      method: 'PUT',
      headers: {
        'x-test-user': String(viewer),
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    return { status: response.status, body: await response.json() }
  }
  const settingsOf = (team: string, player: number): string =>
    `/teams/${team}/players/${userIdOfGumbo(player)}/settings`

  it('lets existing roster managers correct a placeholder name atomically, without broadening permissions', async function () {
    const original = await db
      .selectFrom('users')
      .select([
        'first_name',
        'last_name',
        'display_name',
        'login_enabled',
        'bats_source',
        'bats'
      ])
      .where('id', '=', userIdOfGumbo(childId))
      .executeTakeFirstOrThrow()
    const place = await db
      .selectFrom('memberships')
      .select(['jersey'])
      .where('team_id', '=', teamId)
      .where('user_id', '=', userIdOfGumbo(childId))
      .executeTakeFirstOrThrow()
    const proof = (body: unknown, answer: unknown): void => {
      if (process.env.TS_NAME_API_PROOF === '1')
        console.log('Name Settings PUT', JSON.stringify({ body, answer }))
    }
    try {
      await db
        .updateTable('users')
        .set({ login_enabled: false })
        .where('id', '=', userIdOfGumbo(childId))
        .execute()
      // The player's guardian manages their child, the name included.
      for (const viewer of [
        teamCoachId,
        assistantId,
        scorekeeperId,
        leagueCoachId,
        coachId,
        divisionAdminId,
        siteAdminId,
        parentId
      ]) {
        const body = {
          name: { firstName: ' Mookie ', lastName: ' Betts ' },
          jersey: '14'
        }
        const answer = await put(settingsOf(teamId, childId), viewer, body)
        proof(body, answer)
        expect(answer.status).equals(200)
        const entry = asRosterEntry(answer.body)
        expect(entry.nameDetails).deep.equals({
          firstName: 'Mookie',
          lastName: 'Betts',
          displayName: 'Mookie Betts'
        })
        expect(entry.jersey).equals('14')
        expect(entry.userId).equals(userIdOfGumbo(childId))
      }
      for (const viewer of [
        songkeeperId,
        videographerId,
        strangerId,
        otherCoachId,
        childId
      ]) {
        const body = {
          name: { firstName: 'Mike', lastName: 'Trout' },
          jersey: '99'
        }
        const answer = await put(settingsOf(teamId, childId), viewer, body)
        proof(body, answer)
        expect(answer.status).equals(404)
      }
      const body = { name: { firstName: '', lastName: '' }, jersey: '99' }
      const invalid = await put(
        settingsOf(teamId, childId),
        scorekeeperId,
        body
      )
      proof(body, invalid)
      expect(invalid.status).equals(400)
      const roster = (
        await get(
          `/teams/${teamId}/roster?includeFullNames=true`,
          scorekeeperId
        )
      ).body as unknown[]
      expect(
        roster
          .map(asRosterEntry)
          .find(row => row.userId === userIdOfGumbo(childId))?.jersey
      ).equals('14')
      const saved = await db
        .selectFrom('users')
        .select(['display_name', 'login_enabled', 'bats_source'])
        .where('id', '=', userIdOfGumbo(childId))
        .executeTakeFirstOrThrow()
      expect(saved).deep.equals({
        display_name: 'Mookie Betts',
        login_enabled: false,
        bats_source: original.bats_source
      })
      // The plain roster names the new name in full to the scorekeeper, who
      // may read it, and keeps it from a songkeeper, who may not.
      expect(
        (
          (await get(`/teams/${teamId}/roster`, scorekeeperId))
            .body as unknown[]
        )
          .map(asRosterEntry)
          .find(row => row.userId === userIdOfGumbo(childId))?.shortName
      ).equals('Mookie Betts')
      expect(
        JSON.stringify(
          (await get(`/teams/${teamId}/roster`, songkeeperId)).body
        )
      ).not.includes('Betts')
      const surnameOnly = await put(
        settingsOf(teamId, childId),
        scorekeeperId,
        { name: { firstName: '', lastName: 'Betts' } }
      )
      expect(asRosterEntry(surnameOnly.body).nameDetails?.firstName).equals(
        null
      )
      const firstOnly = await put(settingsOf(teamId, childId), scorekeeperId, {
        name: { firstName: 'Mookie', lastName: '' },
        bats: 'switch'
      })
      expect(asRosterEntry(firstOnly.body).nameDetails?.lastName).equals(null)
      expect(asRosterEntry(firstOnly.body).bats).equals('switch')
    } finally {
      await db
        .updateTable('users')
        .set(original)
        .where('id', '=', userIdOfGumbo(childId))
        .execute()
      await db
        .updateTable('memberships')
        .set({ jersey: place.jersey })
        .where('team_id', '=', teamId)
        .where('user_id', '=', userIdOfGumbo(childId))
        .execute()
    }
  })

  it('lets a coach, an assistant, a scorekeeper or an admin of the team, or the player’s guardian, set a player’s settings', async function () {
    for (const [viewer, jersey] of [
      [parentId, '2'],
      [teamCoachId, '3'],
      [scorekeeperId, '4'],
      [assistantId, '7'],
      [leagueCoachId, '5'],
      [coachId, '6'],
      [divisionAdminId, '8'],
      [siteAdminId, '12']
    ] as const) {
      const answer = await put(settingsOf(teamId, childId), viewer, { jersey })
      expect(answer.status, String(viewer)).equals(200)
      const entry = asRosterEntry(answer.body)
      expect(entry.userId).equals(userIdOfGumbo(childId))
      expect(entry.jersey).equals(jersey)
      // Each of them may read the player's whole name.
      expect(entry, String(viewer)).includes({
        shortName: 'Jordan Pacheco',
        compactName: 'Jordan P'
      })
    }
  })

  it('answers 404 to anybody else, and for anybody who is not a player on the team', async function () {
    for (const viewer of [
      songkeeperId,
      videographerId,
      strangerId,
      otherCoachId,
      childId
    ]) {
      const answer = await put(settingsOf(teamId, childId), viewer, {
        jersey: '99'
      })
      expect(answer.status, String(viewer)).equals(404)
    }
    // A guardian manages their own child, never another player.
    expect(
      (await put(settingsOf(teamId, bothTeamsId), parentId, { jersey: '99' }))
        .status
    ).equals(404)
    // Rights come first: a bad body from somebody with none is still 404.
    expect(
      (await put(settingsOf(teamId, childId), songkeeperId, {})).status
    ).equals(404)
    // A member who does not play, a player on another team, a stranger to
    // both, and a team that does not exist.
    for (const target of [strangerId, coachId, legendId, parentId]) {
      const answer = await put(settingsOf(teamId, target), teamCoachId, {
        jersey: '1'
      })
      expect(answer.status, String(target)).equals(404)
    }
    expect(
      (await put(settingsOf('tem_none', childId), siteAdminId, { jersey: '1' }))
        .status
    ).equals(404)
    expect(
      (await put(`/teams/${teamId}/players/nobody/settings`, siteAdminId, {}))
        .status
    ).equals(400)
    const [row] = await db
      .selectFrom('memberships')
      .select(['jersey'])
      .where('user_id', '=', userIdOfGumbo(childId))
      .where('team_id', '=', teamId)
      .execute()
    expect(row.jersey).equals('12')
  })

  it('lets a scorekeeper create an opponent game guest without granting opponent player edits or roster creation', async function () {
    const gameId = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: teamId,
        away_team_id: otherTeamId,
        start_at: new Date()
      })
      .execute()
    const before = await db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', userIdOfGumbo(legendId))
      .executeTakeFirstOrThrow()
    const membership = await db
      .selectFrom('memberships')
      .selectAll()
      .where('user_id', '=', userIdOfGumbo(legendId))
      .where('team_id', '=', otherTeamId)
      .executeTakeFirstOrThrow()
    const guest = await createGuestPlayer(
      db,
      {
        userId: userIdOfGumbo(scorekeeperId),
        isAdmin: false,
        scopes: []
      },
      gameId,
      'away',
      asNewRosterPlayer(createdPlayer)
    )
    expect(
      await db
        .selectFrom('memberships')
        .selectAll()
        .where('user_id', '=', guest.userId)
        .execute()
    ).deep.equals([])
    for (const body of [
      { jersey: '99', positions: ['C'] },
      { bats: 'left', throws: 'left' },
      { name: { firstName: 'Babe', lastName: 'Ruth' } }
    ]) {
      expect(
        (await put(settingsOf(otherTeamId, legendId), scorekeeperId, body))
          .status
      ).equals(404)
    }
    expect(
      (
        await post(
          `/teams/${otherTeamId}/roster-players`,
          scorekeeperId,
          createdPlayer
        )
      ).status
    ).equals(404)
    expect(
      await db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', before.id)
        .executeTakeFirstOrThrow()
    ).deep.equals(before)
    expect(
      await db
        .selectFrom('memberships')
        .selectAll()
        .where('id', '=', membership.id)
        .executeTakeFirstOrThrow()
    ).deep.equals(membership)
    const guestsRow = await db
      .selectFrom('games')
      .select(['guests', 'home_team_id', 'away_team_id'])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(storedGuests(guestsRow.guests, teamsOfRow(guestsRow))).deep.equals({
      home: [],
      away: [guest.gumboId]
    })
  })

  it('keeps the jersey and positions to this team, and the hands to the player', async function () {
    const answer = await put(settingsOf(teamId, bothTeamsId), teamCoachId, {
      jersey: ' 22 ',
      positions: ['SS', '2B', 'SS', 'DH'],
      bats: 'left',
      throws: 'left'
    })
    expect(answer.status).equals(200)
    const entry = asRosterEntry(answer.body)
    expect(entry.jersey).equals('22')
    expect(entry.positions).deep.equals(['2B', 'SS', 'DH'])
    expect(entry.bats).equals('left')
    expect(entry.throws).equals('left')

    const legends = (await get(`/teams/${otherTeamId}/roster`, siteAdminId))
      .body as unknown[]
    const there = legends
      .map(asRosterEntry)
      .find(row => row.userId === userIdOfGumbo(bothTeamsId))
    expect(there?.jersey).equals('9')
    expect(there?.positions).deep.equals(['P'])
    expect(there?.bats).equals('left')
    expect(there?.throws).equals('left')

    // A field left out is left alone, and an emptied jersey is no number.
    const cleared = asRosterEntry(
      (await put(settingsOf(teamId, bothTeamsId), teamCoachId, { jersey: '' }))
        .body
    )
    expect(cleared.jersey).equals(null)
    expect(cleared.positions).deep.equals(['2B', 'SS', 'DH'])
    expect(cleared.bats).equals('left')
    const nulled = asRosterEntry(
      (
        await put(settingsOf(teamId, bothTeamsId), teamCoachId, {
          jersey: null,
          positions: []
        })
      ).body
    )
    expect(nulled.jersey).equals(null)
    expect(nulled.positions).deep.equals([])
    const user = await db
      .selectFrom('users')
      .select(['bats_source'])
      .where('id', '=', userIdOfGumbo(bothTeamsId))
      .executeTakeFirstOrThrow()
    expect(user.bats_source).equals('manual')
  })

  it('refuses a bad body with 400', async function () {
    for (const body of [
      {},
      [],
      'nothing',
      { jersey: '1234' },
      { jersey: 5 },
      { positions: ['XX'] },
      { positions: 'SS' },
      { bats: 'both' },
      { throws: 'switch' }
    ]) {
      const answer = await put(settingsOf(teamId, childId), teamCoachId, body)
      expect(answer.status, JSON.stringify(body)).equals(400)
    }
  })

  it('audits the change', async function () {
    await put(settingsOf(teamId, legendId), siteAdminId, { jersey: 'x' })
    await put(settingsOf(otherTeamId, legendId), otherCoachId, {
      positions: ['C']
    })
    let audited: Array<{ before: unknown; after: unknown }> = []
    for (let tries = 0; tries < 50 && audited.length < 1; tries++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      audited = await db
        .selectFrom('audit_log')
        .select(['before', 'after'])
        .where('entity_type', '=', 'playerSettings')
        .where('entity_id', '=', userIdOfGumbo(legendId))
        .execute()
    }
    expect(audited).deep.equals([
      {
        before: {
          teamId: otherTeamId,
          jersey: '1',
          positions: [],
          bats: null,
          throws: null
        },
        after: {
          teamId: otherTeamId,
          jersey: '1',
          positions: ['C'],
          bats: null,
          throws: null
        }
      }
    ])
  })

  const handsOf = (player: number | string): string =>
    `/players/${typeof player === 'number' ? userIdOfGumbo(player) : player}/settings`

  it('lets a guardian, a coach of any of the player’s teams or a site admin set how they bat and throw', async function () {
    const mine = await put(handsOf(childId), parentId, {
      bats: 'right',
      throws: 'left'
    })
    expect(mine.status).equals(200)
    expect(mine.body).deep.equals({
      userId: userIdOfGumbo(childId),
      bats: 'right',
      throws: 'left'
    })
    // A field left out is left alone.
    expect(
      (await put(handsOf(childId), teamCoachId, { throws: null })).body
    ).deep.equals({
      userId: userIdOfGumbo(childId),
      bats: 'right',
      throws: null
    })
    const user = await db
      .selectFrom('users')
      .select(['bats', 'throws', 'bats_source'])
      .where('id', '=', userIdOfGumbo(childId))
      .executeTakeFirstOrThrow()
    expect(user).deep.equals({
      bats: 'right',
      throws: null,
      bats_source: 'manual'
    })
    // The Legends' coach, for a player who is on the Legends too; an
    // assistant, a scorekeeper and a coach carried down from the league; a
    // site admin.
    for (const [viewer, bats] of [
      [otherCoachId, 'switch'],
      [assistantId, 'left'],
      [scorekeeperId, 'switch'],
      [leagueCoachId, 'right'],
      [siteAdminId, 'left']
    ] as const) {
      const answer = await put(handsOf(bothTeamsId), viewer, { bats })
      expect(answer.status, String(viewer)).equals(200)
      expect((answer.body as { bats: string }).bats).equals(bats)
    }
    let audited: Array<{ before: unknown; after: unknown }> = []
    for (let tries = 0; tries < 50 && audited.length < 2; tries++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      audited = await db
        .selectFrom('audit_log')
        .select(['before', 'after'])
        .where('entity_type', '=', 'playerSettings')
        .where('entity_id', '=', userIdOfGumbo(childId))
        .where('path', '=', handsOf(childId))
        .orderBy('at')
        .execute()
    }
    expect(audited).deep.equals([
      {
        before: { bats: 'left', throws: null },
        after: { bats: 'right', throws: 'left' }
      },
      {
        before: { bats: 'right', throws: 'left' },
        after: { bats: 'right', throws: null }
      }
    ])
  })

  it('answers 404 to anybody else for a player’s hands, and 400 for a team’s fields', async function () {
    for (const [viewer, player] of [
      [strangerId, childId],
      [songkeeperId, childId],
      [videographerId, childId],
      // The Legends' coach, for a player who is not on the Legends.
      [otherCoachId, childId],
      // A guardian, for somebody else's child.
      [parentId, bothTeamsId],
      [childId, childId]
    ] as const) {
      const answer = await put(handsOf(player), viewer, { bats: 'right' })
      expect(answer.status, `${viewer} ${player}`).equals(404)
    }
    // Rights come first: a bad body from somebody with none is still 404.
    expect((await put(handsOf(childId), strangerId, {})).status).equals(404)
    expect((await put(handsOf('nobody'), siteAdminId, {})).status).equals(400)
    expect(
      (await put(handsOf(mintUser()), siteAdminId, { bats: 'left' })).status
    ).equals(404)
    for (const body of [
      {},
      [],
      { jersey: '7' },
      { positions: ['SS'] },
      { bats: 'left', jersey: '7' },
      { bats: 'both' },
      { throws: 'switch' }
    ]) {
      const answer = await put(handsOf(childId), parentId, body)
      expect(answer.status, JSON.stringify(body)).equals(400)
    }
    const user = await db
      .selectFrom('users')
      .select(['bats'])
      .where('id', '=', userIdOfGumbo(childId))
      .executeTakeFirstOrThrow()
    expect(user.bats).equals('right')
  })

  it('shows a guardian their child’s page, and lists their child in GET /me/roles', async function () {
    const page = await get(`/players/${userIdOfGumbo(childId)}`, parentId)
    expect(page.status).equals(200)
    expect(
      asPlayerDetail(page.body).teams.map(team => team.teamId)
    ).deep.equals([teamId])
    const roles = await get('/me/roles', parentId)
    expect((roles.body as { guardianOf: string[] }).guardianOf).deep.equals([
      userIdOfGumbo(childId)
    ])
    expect(
      ((await get('/me/roles', teamCoachId)).body as { guardianOf: string[] })
        .guardianOf
    ).deep.equals([])
  })

  it('lists coach on the team in GET /me/roles, and keeps the roster a bare array', async function () {
    const roles = await get('/me/roles', teamCoachId)
    expect(roles.status).equals(200)
    expect(
      (roles.body as { teams: Record<string, string[]> }).teams[teamId]
    ).deep.equals(['coach'])
    const assistant = await get('/me/roles', assistantId)
    expect(
      (assistant.body as { teams: Record<string, string[]> }).teams[teamId]
    ).deep.equals(['assistant'])
    const roster = await get(`/teams/${teamId}/roster`, teamCoachId)
    expect(Array.isArray(roster.body)).equals(true)
  })

  it('lists the teams a player has been on, with the division and their number', async function () {
    const teams = await teamsOf(db, [userIdOfGumbo(childId)])
    expect(teams).deep.equals([
      {
        teamId,
        teamName: 'Badgers',
        divisionId,
        divisionName: 'Spring 2026',
        divisionYear: 2026,
        jersey: '12',
        positions: [],
        current: true,
        logoPath: null
      }
    ])
  })

  // A membership that is not a playing one is not a team they played for. The
  // filter on their stats is built from this list, and a division nobody batted
  // in is an option that can only ever answer "nothing".
  it('leaves out a team they are only a spectator on', async function () {
    expect(await teamsOf(db, [userIdOfGumbo(strangerId)])).deep.equals([])
  })

  const createdPlayer = {
    firstName: 'Alex',
    lastName: 'Rodriguez',
    jersey: '7',
    positions: ['SS', 'DH'],
    bats: 'left',
    throws: 'right'
  }

  it('creates a real roster player for a roster manager', async function () {
    const viewers = [
      [teamCoachId, 'Gordon'],
      [assistantId, 'Bregman'],
      [scorekeeperId, 'Cora'],
      [leagueCoachId, 'Verdugo'],
      [siteAdminId, 'Rodriguez']
    ] as const
    for (const [viewer, lastName] of viewers) {
      const answer = await post(`/teams/${teamId}/roster-players`, viewer, {
        ...createdPlayer,
        lastName
      })
      expect(answer.status, String(viewer)).equals(201)
      const entry = asRosterEntry(answer.body)
      expect(entry.isPlayer).equals(true)
      expect(entry.section).equals('player')
      expect(entry.role).equals('member')
      expect(entry.jersey).equals('7')
      expect(entry.positions).deep.equals(['SS', 'DH'])
      expect(entry.bats).equals('left')
      expect(entry.throws).equals('right')
      // A roster manager reads their new player in full.
      expect(entry.shortName).equals(`Alex ${lastName}`)
      expect(entry.compactName).equals(`Alex ${lastName[0]}`)
      expect(entry.nameDetails).deep.equals({
        firstName: 'Alex',
        lastName,
        displayName: `Alex ${lastName}`
      })
      const user = await db
        .selectFrom('users')
        .select(['login_enabled', 'bats_source', 'merged_into', 'display_name'])
        .where('id', '=', entry.userId)
        .executeTakeFirstOrThrow()
      expect(user.login_enabled).equals(false)
      expect(user.bats_source).equals('manual')
      expect(user.merged_into).equals(null)
      expect(user.display_name).equals(`Alex ${lastName}`)
      const email = await db
        .selectFrom('user_emails')
        .select('id')
        .where('user_id', '=', entry.userId)
        .executeTakeFirst()
      expect(email).equals(undefined)
    }
  })

  it('refuses to create a player for someone who does not manage the roster', async function () {
    for (const viewer of [
      songkeeperId,
      videographerId,
      strangerId,
      parentId,
      otherCoachId
    ]) {
      const answer = await post(
        `/teams/${teamId}/roster-players`,
        viewer,
        createdPlayer
      )
      expect(answer.status, String(viewer)).equals(404)
    }
    const signedOut = await post(
      `/teams/${teamId}/roster-players`,
      undefined,
      createdPlayer
    )
    expect(signedOut.status).equals(401)
    const missing = await post(
      '/teams/tem_missing/roster-players',
      siteAdminId,
      createdPlayer
    )
    expect(missing.status).equals(404)
    const blank = await post(`/teams/${teamId}/roster-players`, teamCoachId, {
      ...createdPlayer,
      firstName: ' ',
      lastName: ''
    })
    expect(blank.status).equals(400)
  })

  it("words a player's highlights from his account, and a rename on the next read", async function () {
    const gameId = makeId('game')
    const videoId = makeId('video')
    const start = new Date('2026-05-02T18:00:00.000Z')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: teamId,
        away_team_id: otherTeamId,
        start_at: start,
        status: 'final'
      })
      .execute()
    await db
      .insertInto('videos')
      .values({
        id: videoId,
        game_id: gameId,
        kind: 'program',
        title: 'Badgers vs Legends',
        storage: 'spaces',
        status: 'ready',
        start_at: start,
        duration_sec: 7200
      })
      .execute()
    const playAt = new Date(start.getTime() + 10 * 60_000).toISOString()
    await db
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId,
        startTime: playAt,
        battingTeamId: otherTeamId,
        gumbo: {
          about: {
            atBatIndex: 0,
            inning: 2,
            halfInning: 'top',
            isScoringPlay: false,
            startTime: playAt
          },
          result: { eventType: 'field_out', awayScore: 0, homeScore: 0 },
          credits: [
            {
              eventType: 'field_out',
              head: 'Ground out',
              teamId,
              creditUserId: childId,
              credit: { role: 'fielder', position: 'SS' },
              assists: [
                { creditUserId: null, position: '1B', name: 'Kyle Tucker' }
              ],
              assistWord: 'to'
            }
          ]
        }
      })
      .execute()
    const read = async (): Promise<{
      player: { title: string; outcome: string }
      video: { title: string; description: string }
    }> => {
      const player = await get(
        `/players/${userIdOfGumbo(childId)}/highlights`,
        siteAdminId
      )
      const video = await get(`/videos/${videoId}/highlights`, siteAdminId)
      expect(player.status).equals(200)
      expect(video.status).equals(200)
      const first = (body: unknown): Record<string, string> =>
        (body as { highlights: Array<Record<string, string>> }).highlights[0]
      return {
        player: {
          title: first(player.body).title,
          outcome: first(player.body).outcome
        },
        video: {
          title: first(video.body).title,
          description: first(video.body).description
        }
      }
    }
    const rename = async (
      firstName: string,
      lastName: string
    ): Promise<void> => {
      const answer = await put(settingsOf(teamId, childId), teamCoachId, {
        name: { firstName, lastName }
      })
      expect(answer.status).equals(200)
    }
    const kept = await db
      .selectFrom('users')
      .select(['first_name', 'last_name'])
      .where('id', '=', userIdOfGumbo(childId))
      .executeTakeFirstOrThrow()
    try {
      // The site administrator reads the player in full.
      await rename('Jose', 'Altuve')
      expect(await read()).deep.equals({
        player: {
          title: 'Ground out: Jose Altuve (SS) to Kyle Tucker (1B)',
          outcome: 'Ground out'
        },
        video: {
          title: 'Ground out: Jose Altuve (SS) to Kyle Tucker (1B)',
          description:
            'Top 2nd: Ground out, Jose Altuve (SS) to Kyle Tucker (1B). 0–0'
        }
      })
      await rename('Mookie', 'Betts')
      expect(await read()).deep.equals({
        player: {
          title: 'Ground out: Mookie Betts (SS) to Kyle Tucker (1B)',
          outcome: 'Ground out'
        },
        video: {
          title: 'Ground out: Mookie Betts (SS) to Kyle Tucker (1B)',
          description:
            'Top 2nd: Ground out, Mookie Betts (SS) to Kyle Tucker (1B). 0–0'
        }
      })
    } finally {
      await rename(kept.first_name ?? 'Jordan', kept.last_name ?? 'Pacheco')
    }
  })
  it("places a player's highlight on the recording that covers it, past one with a hole there", async function () {
    const gameId = makeId('game')
    const program = makeId('video')
    const live = makeId('video')
    // Older than every other game of his, so it is last on his page.
    const start = new Date('2026-04-01T18:00:00.000Z')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: teamId,
        away_team_id: otherTeamId,
        start_at: start,
        status: 'final'
      })
      .execute()
    for (const [id, kind] of [
      [program, 'program'],
      [live, 'live']
    ] as const) {
      await db
        .insertInto('videos')
        .values({
          id,
          game_id: gameId,
          kind,
          title: kind,
          storage: 'spaces',
          status: 'ready',
          start_at: start,
          duration_sec: 1260
        })
        .execute()
    }
    const points = (
      from: number,
      to: number,
      offsetMs: number
    ): Parameters<typeof storeWallPoints>[2] =>
      Array.from({ length: (to - from) / 500 }, (_, i) => ({
        mediaMs: from + i * 500,
        wallMs: start.getTime() + from + i * 500 + offsetMs,
        source: 'sei' as const,
        corrected: true
      }))
    // The program file's recording closed a 20 s reconnect five minutes in.
    await storeWallPoints(db, program, [
      ...points(0, 300_000, 0),
      ...points(300_000, 1_200_000, 20_000)
    ])
    await storeWallPoints(db, live, points(0, 1_260_000, 0))
    const { lagSec } = await highlightSettings(db, true)
    const ids = { inHole: makeId('event'), after: makeId('event') }
    for (const [atBatIndex, [id, wallSec]] of [
      [ids.inHole, 310],
      [ids.after, 400]
    ].entries()) {
      const tap = new Date(
        start.getTime() + (Number(wallSec) + lagSec) * 1000
      ).toISOString()
      await db
        .insertInto('events')
        .values({
          id: String(id),
          gameId,
          startTime: tap,
          battingTeamId: otherTeamId,
          gumbo: {
            about: {
              atBatIndex,
              inning: 1,
              halfInning: 'top',
              isScoringPlay: false,
              startTime: tap
            },
            result: { eventType: 'single', awayScore: 0, homeScore: 0 },
            credits: [
              {
                eventType: 'single',
                head: 'Single',
                teamId,
                creditUserId: childId,
                credit: { role: 'batter', position: null },
                assists: [],
                assistWord: 'from'
              }
            ]
          }
        })
        .execute()
    }
    const answer = await get(
      `/players/${userIdOfGumbo(childId)}/highlights?limit=50`,
      siteAdminId
    )
    expect(answer.status).equals(200)
    const rows = (
      answer.body as {
        highlights: Array<{
          eventId: string
          videoId: string
          playOffsetSec: number
        }>
      }
    ).highlights.filter(
      row => row.eventId === ids.inHole || row.eventId === ids.after
    )
    expect(
      rows.map(row => [row.eventId, row.videoId, row.playOffsetSec])
    ).deep.equals([
      // After the reconnect the program file is 20 s behind the wall clock.
      [ids.after, program, 380],
      // In its hole: the live recording beside it has the picture.
      [ids.inHole, live, 310]
    ])
  })
  it('shows a division member to the division’s coach in full, and grants no change', async function () {
    // Mike Trout is a member of Spring and plays on no team of it, but on the
    // Legends, in Fall. Joe Girardi coaches Spring and is a plain member of
    // Fall, so the player page is his to see through the Legends.
    const fall = makeId('division')
    const trout = mintUser()
    const girardi = mintUser()
    await db
      .insertInto('divisions')
      .values({
        starts_on: '2026-09-01',
        ends_on: '2026-11-30',
        id: fall,
        name: 'Fall 2026',
        year: 2026
      })
      .execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: fall, team_id: otherTeamId })
      .execute()
    await db
      .insertInto('division_team_parents')
      .values({ division_id: fall, team_id: otherTeamId })
      .execute()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(trout),
        legacyId: legacyId(trout),
        display_name: 'Mike Trout',
        first_name: 'Mike',
        last_name: 'Trout'
      },
      {
        id: userIdOfGumbo(girardi),
        legacyId: legacyId(girardi),
        display_name: 'Joe Girardi',
        login_enabled: true
      }
    ])
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(trout),
        team_id: otherTeamId,
        is_player: true
      })
      .execute()
    await db
      .insertInto('division_members')
      .values([
        {
          id: makeId('divisionMember'),
          user_id: userIdOfGumbo(trout),
          division_id: divisionId,
          joined_at: new Date()
        },
        {
          id: makeId('divisionMember'),
          user_id: userIdOfGumbo(girardi),
          division_id: fall,
          joined_at: new Date()
        }
      ])
      .execute()
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(girardi),
        scope_type: 'division',
        scope_id: divisionId,
        role: 'coach',
        granted_at: new Date()
      })
      .execute()
    const troutId = userIdOfGumbo(trout)

    const page = await get(`/players/${troutId}`, girardi)
    expect(page.status).equals(200)
    expect(asPlayerDetail(page.body).name).equals('Mike Trout')
    expect(page.body).property('canEditName', false)
    expect((await get(`/players/${troutId}/name`, girardi)).status).equals(404)
    const rename = { name: { firstName: 'Michael', lastName: 'Trout' } }
    expect(
      (await put(settingsOf(otherTeamId, trout), girardi, rename)).status
    ).equals(404)
    // The Legends' coach, whom mayEditNames allows, still changes it.
    expect(
      (await put(settingsOf(otherTeamId, trout), otherCoachId, rename)).status
    ).equals(200)
    await put(settingsOf(otherTeamId, trout), otherCoachId, {
      name: { firstName: 'Mike', lastName: 'Trout' }
    })
    // A settled player of a team in Spring is his to change, as before.
    const child = await get(`/players/${userIdOfGumbo(childId)}`, girardi)
    expect(child.body).property('canEditName', true)

    // Spring's people list and the profile opened from it read him in full.
    const people = await get(`/divisions/${divisionId}/people`, girardi)
    expect(people.status).equals(200)
    expect(JSON.stringify(people.body)).include('"shortName":"Mike Trout"')
    const profile = await get(
      `/divisions/${divisionId}/people/${troutId}`,
      girardi
    )
    expect(profile.status).equals(200)
    expect(profile.body).nested.property('person.fullName').equals('Mike Trout')
  })
})
