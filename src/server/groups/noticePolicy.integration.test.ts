import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import express from 'express'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { makeId } from '../../common/ids'
import type { PlayerAddTerms } from '../../common/notifications'
import { placeholderTeamName } from '../../common/placeholderNames'
import { newSetup } from '../../common/scoring/lineup'
import type { GameSetup } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import {
  mayEditName,
  mayManagePlayer,
  mayViewFullName,
  openAdds,
  openAddsOf,
  openAddTeams,
  settledTeams
} from '../access'
import { closeInto, MERGE_LOCK } from '../admin/people'
import { hashToken } from '../auth/tokens'
import { audienceOf, teamGuardianRows } from '../chat/audiences'
import { DmFacts } from '../chat/dms'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import { readEventInfo } from '../events/eventInfo'
import { guestGameOpen } from '../games/guestChecks'
import { gameAvailability } from '../games/rosterAvailability'
import { peopleInScope } from '../invites/people'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { inbox as inbox_ } from '../notifications/inbox'
import {
  playerRemovedWords,
  type PlayerRemover
} from '../notifications/requestInformation'
import { maySeeAge } from '../people/guardians'
import { chatRoutes } from '../routes/chat'
import { groupRoutes } from '../routes/groups'
import { guardianRoutes } from '../routes/guardians'
import { manageRoutes } from '../routes/manage'
import { notificationRoutes } from '../routes/notifications'
import { peopleRoutes } from '../routes/people'
import { playerRoutes, teamsOf } from '../routes/players'
import { statsRoutes } from '../routes/stats'
import { teamMemberRoutes } from '../routes/teamMembers'
import { teamRoutes } from '../routes/teams'
import { resolveScoringGame } from '../scoring/openRow'
import { battingLines } from '../stats'
import { statRows } from '../stats/rows'
import { addByPolicy } from '../teams/addExistingPlayer'
import { personProfile } from '../teams/personProfile'
import { levelPeople, onPeopleList, teamRoster } from '../teams/teamRoster'
import { ensureGumboId, insertUser } from '../users/insertUser'
import {
  booksOver,
  gameNames,
  gameNamesDigest,
  modelNames
} from '../users/nameBook'
import { hasTie, rosterCandidates } from '../users/rosterCandidates'
import {
  applyPlayerAdd,
  decidePlayerAdd,
  lockPlayerAdds,
  mayAnswerPlayerAdd,
  NOTICE_DAYS,
  playerAddApprovers,
  playerAddPolicy,
  recordPlayerAdd,
  rejoinedSince,
  supersededPlayerAdd
} from './noticePolicy'
import { guardianInviteAs } from './requests'

/**
 * Adds made with a notice, through the real routers.
 *
 * Mookie Betts plays for the Owls and has a guardian. Freddie Freeman plays
 * for the Owls with no guardian and signs in himself. Tony Kemp plays for the
 * Bears with neither, and the Bears' coach stands in. The coach coaches the
 * Falcons, who play the Herons in this division.
 */
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_notices_${process.pid}_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)
const DAY = 86_400_000

const TOKENS = {
  admin: 'tok_notice_admin_00000000000000000000',
  coach: 'tok_notice_coach_00000000000000000000',
  guardian: 'tok_notice_guardian_00000000000000000',
  freeman: 'tok_notice_freeman_000000000000000000',
  bearsCoach: 'tok_notice_bears_00000000000000000000',
  falcon: 'tok_notice_falcon_0000000000000000000',
  owl: 'tok_notice_owl_0000000000000000000000',
  muncy: 'tok_notice_muncy_00000000000000000000'
} as const

const TEAM = {
  falcons: 'tem_noticeFalcons',
  herons: 'tem_noticeHerons',
  owls: 'tem_noticeOwls',
  bears: 'tem_noticeBears',
  cubs: 'tem_noticeCubs'
}
const DIVISION = 'sea_noticeFall'

describe('adds made with a notice', function () {
  this.timeout(60000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  let now = new Date()
  const clock = { now: () => now }
  const ids: Record<string, string> = {}
  const gumbo: Record<string, number> = {}
  let gameNumber = 0

  async function person(
    name: string,
    options: {
      teamId?: string
      login?: boolean
      admin?: boolean
      /** Fourteen, by a birth month; an adult by `is_adult` otherwise. */
      minor?: boolean
    } = {}
  ): Promise<string> {
    const [first, ...rest] = name.split(' ')
    const now = new Date()
    const userId = await insertUser(db!, {
      display_name: name,
      first_name: first,
      last_name: rest.join(' '),
      login_enabled: options.login ?? false,
      is_admin: options.admin ?? false,
      ...(options.minor === true
        ? { birth_year: now.getUTCFullYear() - 15, birth_month: 1 }
        : { is_adult: true })
    })
    gumbo[name] = await ensureGumboId(db!, userId)
    if (options.teamId != null)
      await db!
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: options.teamId,
          role: 'member',
          is_player: true
        })
        .execute()
    ids[name] = userId
    return userId
  }

  async function role(
    userId: string,
    teamId: string,
    held: 'coach' | 'admin'
  ): Promise<void> {
    await db!
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: 'team',
        scope_id: teamId,
        role: held
      })
      .execute()
  }

  async function game(
    options: { startedAt?: Date; current?: boolean } = {}
  ): Promise<string> {
    const id = `gam_notice${++gameNumber}`
    await db!
      .insertInto('games')
      .values({
        id,
        home_team_id: TEAM.falcons,
        away_team_id: TEAM.herons,
        division_id: DIVISION,
        start_at: options.startedAt ?? now,
        status: 'scheduled',
        ...(options.current === true
          ? {
              currentPlay: JSON.stringify({
                about: { atBatIndex: 0 },
                playEvents: [{ isPitch: true }]
              })
            }
          : {})
      })
      .execute()
    return id
  }

  /** A line in a game for a side: two at-bats, one hit. */
  async function line(
    gameId: string,
    name: string,
    teamId: string
  ): Promise<void> {
    await db!
      .insertInto('game_player_stats')
      .values({
        id: makeId('gamePlayerStats'),
        game_id: gameId,
        gumbo_id: gumbo[name],
        team_id: teamId,
        pa: 2,
        ab: 2,
        h: 1,
        singles: 1
      })
      .execute()
  }

  /** A credited play for a person in a game: what their plays and clips read. */
  async function play(
    gameId: string,
    name: string,
    teamId: string
  ): Promise<void> {
    await db!
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId,
        startTime: now,
        battingTeamId: teamId,
        gumbo: {
          about: {
            atBatIndex: gameNumber * 10,
            inning: 1,
            halfInning: 'top',
            isScoringPlay: false,
            startTime: now
          },
          matchup: { batter: { id: gumbo[name] } },
          result: { eventType: 'single', awayScore: 0, homeScore: 0 },
          credits: [
            {
              eventType: 'single',
              label: `Single: ${name}`,
              teamId,
              creditUserId: gumbo[name],
              credit: { name, role: 'batter', position: null }
            }
          ]
        }
      })
      .execute()
  }

  /** What the M3 writes do: the policy, then the add and its record. */
  async function add(
    mode: 'roster' | 'pool',
    name: string,
    extra: Partial<PlayerAddTerms> = {}
  ): Promise<{ policy: 'notice' | 'approval'; requestId: string | null }> {
    return await atomic(db!, async trx => {
      const terms: PlayerAddTerms = {
        kind: 'playerAdd',
        mode,
        userId: ids[name],
        teamId: TEAM.falcons,
        jersey: '50',
        positions: ['RF'],
        teamName: 'Ridgeview Falcons',
        ...extra
      }
      const policy = await playerAddPolicy(trx, terms.userId, terms.teamId)
      if (policy === 'approval')
        return {
          policy,
          requestId: await recordPlayerAdd(
            trx,
            { userId: ids.coach, isAdmin: false, scopes: [] },
            terms,
            'pending',
            clock
          )
        }
      const applied = await applyPlayerAdd(trx, terms)
      return {
        policy,
        requestId: await recordPlayerAdd(
          trx,
          { userId: ids.coach, isAdmin: false, scopes: [] },
          applied,
          'applied',
          clock
        )
      }
    })
  }

  async function call(
    token: string,
    method: string,
    path: string,
    body: object = {}
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? null : JSON.parse(text)
    }
  }
  const inbox = async (token: string, history = false): Promise<any> =>
    (
      await call(
        token,
        'GET',
        `/me/notifications${history ? '?history=1' : ''}`
      )
    ).body
  const request = async (id: string): Promise<any> =>
    await db!
      .selectFrom('group_requests')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  const membership = async (name: string, teamId: string): Promise<any> =>
    await db!
      .selectFrom('memberships')
      .selectAll()
      .where('user_id', '=', ids[name])
      .where('team_id', '=', teamId)
      .executeTakeFirst()

  before(async function () {
    adminPool = new Pool({ connectionString: adminUrl })
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    await adminPool.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    try {
      await migrateUp(pool, migrations)
    } finally {
      await pool.end()
    }
    db = makeDatabase(scratchUrl)
    const d = db
    await d
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: JSON.stringify(true) })
      .execute()
    await d
      .insertInto('leagues')
      .values({ id: 'lea_notice', name: 'Ridgeview' })
      .execute()
    await d
      .insertInto('divisions')
      .values({
        id: DIVISION,
        league_id: 'lea_notice',
        name: 'Fall',
        year: 2026,
        starts_on: '2026-01-01',
        ends_on: '2099-12-31'
      })
      .execute()
    await d
      .insertInto('teams')
      .values([
        {
          id: TEAM.falcons,
          name: 'Ridgeview Falcons',
          league_id: 'lea_notice',
          default_lineup: JSON.stringify({
            lineup: { batters: [], defense: {} }
          })
        },
        { id: TEAM.herons, name: 'Lakeside Herons', league_id: 'lea_notice' },
        { id: TEAM.owls, name: 'Ridgeview Owls', league_id: 'lea_notice' },
        { id: TEAM.bears, name: 'Valley Bears', league_id: 'lea_notice' },
        { id: TEAM.cubs, name: 'Little Cubs', league_id: 'lea_notice' }
      ])
      .execute()
    await d
      .insertInto('division_teams')
      .values(
        [TEAM.falcons, TEAM.herons].map(teamId => ({
          division_id: DIVISION,
          team_id: teamId
        }))
      )
      .execute()

    await person('Site Admin', { login: true, admin: true })
    await person('Dave Roberts', { login: true })
    ids.coach = ids['Dave Roberts']
    await role(ids.coach, TEAM.falcons, 'coach')
    await role(ids.coach, TEAM.falcons, 'admin')
    await person('Mookie Betts', { teamId: TEAM.owls })
    await person('Mookie Guardian', { login: true })
    await d
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Mookie Guardian'],
        related_user_id: ids['Mookie Betts'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await person('Freddie Freeman', { teamId: TEAM.owls, login: true })
    await person('Tony Kemp', { teamId: TEAM.bears })
    await person('Bears Coach', { login: true })
    await role(ids['Bears Coach'], TEAM.bears, 'coach')
    await person('Lonely Cub', { teamId: TEAM.cubs })
    await person('Falcon Fan', { login: true })
    await d
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Falcon Fan'],
        team_id: TEAM.falcons,
        role: 'member'
      })
      .execute()
    await person('Owl Fan', { login: true })
    await d
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Owl Fan'],
        team_id: TEAM.owls,
        role: 'member'
      })
      .execute()

    const sessions: Array<[string, string]> = [
      [TOKENS.admin, ids['Site Admin']],
      [TOKENS.coach, ids.coach],
      [TOKENS.guardian, ids['Mookie Guardian']],
      [TOKENS.freeman, ids['Freddie Freeman']],
      [TOKENS.bearsCoach, ids['Bears Coach']],
      [TOKENS.falcon, ids['Falcon Fan']],
      [TOKENS.owl, ids['Owl Fan']]
    ]
    await d
      .insertInto('auth_sessions')
      .values(
        sessions.map(([token, userId]) => ({
          id: makeId('authSession'),
          user_id: userId,
          token_hash: hashToken(token),
          created_at: new Date(),
          expires_at: new Date(Date.now() + 365 * DAY)
        }))
      )
      .execute()

    const media: MediaContext = {
      mediaRoot: mkdtempSync(join(tmpdir(), 'tsNotices-')),
      ffmpegPath: 'ffmpeg',
      mediaSecret: 'secret',
      publicUrl: 'http://127.0.0.1',
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: '',
        pathStyle: true
      }
    }
    const app = express()
    app.use(withActor(db))
    app.use(jsonBody)
    app.use('/api/v1', groupRoutes(db, media, clock))
    app.use('/api/v1', notificationRoutes(db, clock))
    app.use('/api/v1', statsRoutes(db, media))
    app.use('/api/v1', playerRoutes(db, media))
    app.use('/api/v1', teamRoutes(db, media))
    app.use('/api/v1', teamMemberRoutes(db, media))
    app.use('/api/v1', chatRoutes(db, media, clock.now))
    app.use('/api/v1', peopleRoutes(db, media))
    app.use('/api/v1', manageRoutes(db, { sendInvite: async () => undefined }))
    app.use(
      '/api/v1',
      guardianRoutes(db, { sendInvite: async () => undefined })
    )
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async function () {
    const listening = server
    if (listening != null)
      await new Promise(resolve => listening.close(resolve))
    if (db != null) await db.destroy()
    if (adminPool != null) {
      await adminPool.query(
        `drop database if exists ${scratchName} with (force)`
      )
      await adminPool.end()
    }
  })

  it('tells the guardian, the player, or the coaches of their other teams, in that order', async function () {
    expect(
      await playerAddApprovers(db!, ids['Mookie Betts'], TEAM.falcons)
    ).deep.equals({
      userIds: [ids['Mookie Guardian']],
      standIn: false,
      told: 'guardians'
    })
    expect(
      await playerAddApprovers(db!, ids['Freddie Freeman'], TEAM.falcons)
    ).deep.equals({
      userIds: [ids['Freddie Freeman']],
      standIn: false,
      told: 'player'
    })
    expect(
      await playerAddApprovers(db!, ids['Tony Kemp'], TEAM.falcons)
    ).deep.equals({
      userIds: [ids['Bears Coach']],
      standIn: true,
      told: 'coaches'
    })
    // On no other team: nobody, and the add simply applies.
    expect(
      await playerAddApprovers(db!, ids['Lonely Cub'], TEAM.falcons)
    ).deep.equals({ userIds: [], standIn: false, told: null })
    const cub = await add('roster', 'Lonely Cub')
    expect(cub).deep.equals({ policy: 'notice', requestId: null })
    expect((await membership('Lonely Cub', TEAM.falcons))?.is_player).equals(
      true
    )
    // Nobody is told of their own add: the Bears' coach adding Kemp, whose
    // only stand-in they are, records no notice.
    const own = await atomic(
      db!,
      async trx =>
        await recordPlayerAdd(
          trx,
          { userId: ids['Bears Coach'], isAdmin: false, scopes: [] },
          {
            kind: 'playerAdd',
            mode: 'roster',
            userId: ids['Tony Kemp'],
            teamId: TEAM.falcons,
            jersey: null,
            positions: [],
            teamName: 'Ridgeview Falcons'
          },
          'applied',
          clock
        )
    )
    expect(own).equals(null)
  })

  it('adds a player with a notice their guardian may reject, which undoes it and makes the next add ask first', async function () {
    const first = await add('roster', 'Mookie Betts')
    expect(first.policy).equals('notice')
    const held = await membership('Mookie Betts', TEAM.falcons)
    expect(held).to.include({ is_player: true, jersey: '50' })
    expect(held.positions).deep.equals(['RF'])
    const stored = await request(first.requestId!)
    expect(stored).to.include({
      kind: 'playerAdd',
      status: 'applied',
      initiating_team_id: TEAM.falcons
    })
    expect(stored.expires_at.getTime() - stored.sent_at.getTime()).equals(
      NOTICE_DAYS * DAY
    )

    // The guardian sees it as news, with Reject and no Accept, and their
    // child by their whole name.
    const pending = await inbox(TOKENS.guardian)
    expect(pending.hasPending).equals(true)
    const card = pending.items.find(
      (item: any) => item.requestId === first.requestId
    )
    expect(card).to.include({
      status: 'applied',
      canAct: false,
      canReject: true,
      title: 'Dave Roberts added Mookie Betts to Ridgeview Falcons'
    })
    expect(card.rejectUntil).equals(stored.expires_at.toISOString())
    expect(
      (await inbox(TOKENS.guardian, true)).items.map(
        (item: any) => item.requestId
      )
    ).not.includes(first.requestId)
    // Accepting a change already made is refused.
    expect(
      (
        await call(
          TOKENS.guardian,
          'POST',
          `/relationship-requests/${first.requestId}/accept`
        )
      ).status
    ).equals(409)
    // Nobody else may decide it.
    expect(
      (
        await call(
          TOKENS.owl,
          'POST',
          `/relationship-requests/${first.requestId}/decline`
        )
      ).status
    ).equals(403)

    // In the Falcons' default lineup, batting and at right field.
    const betts = { gumboId: gumbo['Mookie Betts'], name: 'Mookie B' }
    const other = { gumboId: gumbo['Dave Roberts'], name: 'Dave R' }
    await db!
      .updateTable('teams')
      .set({
        default_lineup: JSON.stringify({
          lineup: {
            batters: [betts, other],
            defense: { RF: betts, C: other }
          }
        })
      })
      .where('id', '=', TEAM.falcons)
      .execute()
    const rejected = await call(
      TOKENS.guardian,
      'POST',
      `/relationship-requests/${first.requestId}/decline`
    )
    expect(rejected.body).deep.equals({
      id: first.requestId,
      status: 'declined'
    })
    expect(await membership('Mookie Betts', TEAM.falcons)).equals(undefined)
    const lineup = await db!
      .selectFrom('teams')
      .select('default_lineup')
      .where('id', '=', TEAM.falcons)
      .executeTakeFirstOrThrow()
    expect(lineup.default_lineup).deep.equals({
      lineup: { batters: [other], defense: { RF: null, C: other } }
    })
    const told = await db!
      .selectFrom('notification_events')
      .selectAll()
      .where('source_type', '=', 'playerAddRejected')
      .where('source_id', '=', first.requestId!)
      .executeTakeFirstOrThrow()
    expect(told.recorded_recipients).includes(ids.coach)
    // It keeps ids, not the player's name: the card reads it from `users`.
    expect(JSON.stringify(told.metadata)).not.includes('Mookie')
    // It waits in the coach's Pending, lighting the bell, until dismissed,
    // naming the player short: they are no longer the coach's to read whole.
    const coachInbox = (await call(TOKENS.coach, 'GET', '/me/notifications'))
      .body
    expect(coachInbox.hasPending).equals(true)
    expect(
      coachInbox.items.find((item: any) => item.requestId === told.id)
    ).to.include({
      type: 'playerAddRejected',
      canAct: false,
      title: 'A guardian removed Mookie B from Ridgeview Falcons',
      description: 'Mookie B is no longer on it.'
    })
    // A rename shows on the card already sent.
    const was = await db!
      .selectFrom('users')
      .select(['first_name', 'display_name'])
      .where('id', '=', ids['Mookie Betts'])
      .executeTakeFirstOrThrow()
    const rename = async (
      first: string | null,
      display: string
    ): Promise<void> => {
      await db!
        .updateTable('users')
        .set({ first_name: first, display_name: display })
        .where('id', '=', ids['Mookie Betts'])
        .execute()
    }
    await rename('Markus', 'Markus Betts')
    const renamed = (await call(TOKENS.coach, 'GET', '/me/notifications')).body
      .items as any[]
    await rename(was.first_name, was.display_name)
    expect(renamed.find(item => item.requestId === told.id)?.title).equals(
      'A guardian removed Markus B from Ridgeview Falcons'
    )
    await call(TOKENS.coach, 'PUT', `/me/notifications/${told.id}/dismissed`)
    expect(
      (await call(TOKENS.coach, 'GET', '/me/notifications')).body.items.some(
        (item: any) => item.requestId === told.id
      )
    ).equals(false)

    // The one automatic add is used: the next asks, and changes nothing.
    const second = await add('roster', 'Mookie Betts')
    expect(second.policy).equals('approval')
    expect((await request(second.requestId!)).status).equals('pending')
    // The sender cannot submit a player add again from Sent: it is asked
    // again by adding the player again.
    const sent = (await call(TOKENS.coach, 'GET', '/me/notifications?sent=1'))
      .body
    const asked = sent.items.find(
      (item: any) => item.requestId === second.requestId
    )
    expect(asked, 'the pending add in Sent').not.equals(undefined)
    expect(asked.canResend).equals(false)
    expect(await membership('Mookie Betts', TEAM.falcons)).equals(undefined)
    const asking = (await inbox(TOKENS.guardian)).items.find(
      (item: any) => item.requestId === second.requestId
    )
    expect(asking).to.include({
      status: 'pending',
      canAct: true,
      title: 'Dave Roberts asks to add Mookie Betts to Ridgeview Falcons'
    })
    // Another team's first add still goes through with a notice.
    expect(await playerAddPolicy(db!, ids['Mookie Betts'], TEAM.herons)).equals(
      'notice'
    )

    expect(
      (
        await call(
          TOKENS.guardian,
          'POST',
          `/relationship-requests/${second.requestId}/accept`
        )
      ).body.status
    ).equals('accepted')
    expect(await membership('Mookie Betts', TEAM.falcons)).to.include({
      is_player: true,
      jersey: '50'
    })
  })

  it('turns the games already played into a placeholder off the player’s own record', async function () {
    // Freeman plays two Owls games and two Falcons games in the division.
    const owlsGames = [await game(), await game()]
    for (const id of owlsGames) {
      await db!
        .updateTable('games')
        .set({ home_team_id: TEAM.owls })
        .where('id', '=', id)
        .execute()
      await line(id, 'Freddie Freeman', TEAM.owls)
      await play(id, 'Freddie Freeman', TEAM.owls)
    }
    const added = await add('roster', 'Freddie Freeman', {
      jersey: '5',
      positions: []
    })
    const falconsGames = [await game(), await game()]
    for (const id of falconsGames) {
      await line(id, 'Freddie Freeman', TEAM.falcons)
      await play(id, 'Freddie Freeman', TEAM.falcons)
    }
    // A third is under way: he has batted, and no stat line is built yet.
    const live = await game({ current: true })
    await play(live, 'Freddie Freeman', TEAM.falcons)
    // A game he sat out entirely is not his.
    const other = await game({ current: true })
    await play(other, 'Mookie Betts', TEAM.falcons)
    // Nor is a game against the Falcons he played for the other team.
    const across = await game()
    await line(across, 'Freddie Freeman', TEAM.herons)
    await play(across, 'Freddie Freeman', TEAM.herons)
    const totalsBefore = battingLines(
      await statRows(db!, { divisionId: DIVISION })
    ).reduce((sum, each) => sum + each.h, 0)
    // As a Falcon he is visible to the Falcons' members.
    expect(
      (await call(TOKENS.falcon, 'GET', `/players/${ids['Freddie Freeman']}`))
        .status
    ).equals(200)

    // He decides for himself: no guardian, and he signs in.
    expect(
      (
        await call(
          TOKENS.freeman,
          'POST',
          `/relationship-requests/${added.requestId}/decline`
        )
      ).body.status
    ).equals('declined')
    const withdrawn = await db!
      .selectFrom('game_withdrawn_players')
      .selectAll()
      .orderBy('game_id')
      .execute()
    const falconsLabel = `${placeholderTeamName('Ridgeview Falcons')} A`
    expect(falconsLabel).equals('RFLCNS A')
    expect(
      withdrawn.map(row => [row.game_id, row.side, row.label])
    ).deep.equals(
      [...falconsGames, live].sort().map(id => [id, 'home', falconsLabel])
    )
    const told = await db!
      .selectFrom('notification_events')
      .selectAll()
      .where('source_type', '=', 'playerAddRejected')
      .where('source_id', '=', added.requestId!)
      .executeTakeFirstOrThrow()
    expect(told.metadata).to.include({ games: 3, mode: 'roster' })
    expect(
      playerRemovedWords(told.metadata as any, 'Freddie F').description
    ).includes('3 games already played now read a placeholder')

    // The division keeps both lines apart, and its totals.
    const division = await call(
      TOKENS.admin,
      'GET',
      `/divisions/${DIVISION}/stats`
    )
    const mine = division.body.batting.filter(
      (row: any) => row.userId === ids['Freddie Freeman']
    )
    const gone = division.body.batting.filter(
      (row: any) => row.shortName === falconsLabel
    )
    // The two Owls games and the one against the Falcons for the Herons.
    expect(mine.map((row: any) => row.h)).deep.equals([3])
    // One line a game: the placeholder never adds up into one person.
    expect(gone.map((row: any) => [row.h, row.userId])).deep.equals([
      [1, null],
      [1, null]
    ])
    expect(
      battingLines(await statRows(db!, { divisionId: DIVISION })).reduce(
        (sum, each) => sum + each.h,
        0
      )
    ).equals(totalsBefore)
    const team = await call(TOKENS.admin, 'GET', `/teams/${TEAM.falcons}/stats`)
    expect(
      team.body
        .filter((row: any) => row.shortName === falconsLabel)
        .map((row: any) => row.userId)
    ).deep.equals([null, null])
    expect(team.body.map((row: any) => row.userId)).not.includes(
      ids['Freddie Freeman']
    )
    const box = await call(
      TOKENS.admin,
      'GET',
      `/games/${falconsGames[0]}/box-score`
    )
    expect(
      box.body.batting.map((row: any) => [row.shortName, row.userId])
    ).deep.equals([[falconsLabel, null]])
    // The line names the batter it stands in for in this game, and no other
    // line names anybody that way.
    expect(box.body.batting[0].standsFor).equals(gumbo['Freddie Freeman'])

    // His own record leaves the Falcons games out, for anybody asking.
    const own = await statRows(db!, { userId: ids['Freddie Freeman'] })
    const byGame = (a: Array<string | null>, b: Array<string | null>): number =>
      String(a[0]).localeCompare(String(b[0]))
    expect(own.map(row => [row.gameId, row.teamId]).sort(byGame)).deep.equals(
      [...owlsGames.map(id => [id, TEAM.owls]), [across, TEAM.herons]].sort(
        byGame
      )
    )
    for (const token of [TOKENS.freeman, TOKENS.admin]) {
      const plays = await call(
        token,
        'GET',
        `/players/${ids['Freddie Freeman']}/plays`
      )
      expect(plays.status).equals(200)
      expect(JSON.stringify(plays.body)).not.includes(falconsGames[0])
      expect(JSON.stringify(plays.body)).includes(owlsGames[0])
      const clips = await call(
        token,
        'GET',
        `/players/${ids['Freddie Freeman']}/highlights`
      )
      expect(clips.status).equals(200)
      for (const id of falconsGames)
        expect(JSON.stringify(clips.body)).not.includes(id)
    }
    // The Falcons are not a team he played for, so a Falcon cannot open him;
    // an Owl still can.
    expect(
      (await teamsOf(db!, [ids['Freddie Freeman']])).map(row => row.teamId)
    ).not.includes(TEAM.falcons)
    expect(
      (await call(TOKENS.falcon, 'GET', `/players/${ids['Freddie Freeman']}`))
        .status
    ).equals(404)
    expect(
      (await call(TOKENS.owl, 'GET', `/players/${ids['Freddie Freeman']}`))
        .status
    ).equals(200)
  })

  it('takes a pool player out of a game not yet played, and keeps a played one under a placeholder', async function () {
    const fresh = await game()
    // Evening in Los Angeles is already the next day in UTC: the notice
    // names the game's own day.
    await db!
      .updateTable('games')
      .set({
        timezone: 'America/Los_Angeles',
        start_at: new Date('2026-10-29T02:30:00Z')
      })
      .where('id', '=', fresh)
      .execute()
    const kemp = await add('pool', 'Tony Kemp', {
      gameId: fresh,
      side: 'away',
      teamId: TEAM.herons,
      teamName: 'Lakeside Herons'
    })
    const details = await db!
      .selectFrom('game_guest_details')
      .selectAll()
      .where('game_id', '=', fresh)
      .executeTakeFirstOrThrow()
    expect(details).to.include({ pool: true, jersey: '50' })
    const guests = async (id: string): Promise<unknown> =>
      (
        (
          await db!
            .selectFrom('games')
            .select('guests')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        ).guests as Record<string, unknown>
      )[TEAM.herons]
    expect(await guests(fresh)).deep.equals([gumbo['Tony Kemp']])
    // The Bears' coach stands in for a guardian, and is told why. They
    // read their player in full.
    const card = (await inbox(TOKENS.bearsCoach)).items.find(
      (item: any) => item.requestId === kemp.requestId
    )
    expect(card.title).equals(
      'Dave Roberts added Tony Kemp to Lakeside Herons for the game on Oct 28'
    )
    // Stored once and kept: it says only what stays true.
    expect(card.description).match(
      /^Tony Kemp was added to play for Lakeside Herons\. /
    )
    expect(card.description).includes('has no guardian on TeamStation')
    // How long a Reject holds is the card's own line, not the stored text,
    // which outlives it.
    expect(card.description).not.includes('until')
    expect(card.description).not.includes('removes')
    // The game's sides swap before its first pitch: the Herons, who took him
    // on the away side, are at home now, and the reject still finds him.
    await db!
      .updateTable('games')
      .set(eb => ({
        home_team_id: eb.ref('away_team_id'),
        away_team_id: eb.ref('home_team_id')
      }))
      .where('id', '=', fresh)
      .execute()
    expect(card.rejectUntil).to.be.a('string')
    await call(
      TOKENS.bearsCoach,
      'POST',
      `/relationship-requests/${kemp.requestId}/decline`
    )
    // Decided, the card still carries both fields of the shape.
    const decided = (await inbox(TOKENS.bearsCoach, true)).items.find(
      (item: any) => item.requestId === kemp.requestId
    )
    expect(decided).to.include({ canReject: false, rejectUntil: null })
    // The roster managers hear that a coach stood in, not a guardian.
    const removal = await db!
      .selectFrom('notification_events')
      .select('metadata')
      .where('source_type', '=', 'playerAddRejected')
      .where('source_id', '=', kemp.requestId!)
      .executeTakeFirstOrThrow()
    expect(removal.metadata).to.include({ remover: 'coach', mode: 'pool' })
    expect(playerRemovedWords(removal.metadata as any, 'Tony K').title).equals(
      "A coach of another of their teams removed Tony K from Lakeside Herons's game"
    )
    expect(await guests(fresh)).deep.equals([])
    expect(
      await db!
        .selectFrom('game_guest_details')
        .selectAll()
        .where('game_id', '=', fresh)
        .execute()
    ).deep.equals([])

    // Under way: he stays in the record, as a placeholder.
    const started = await game({ current: true })
    await db!
      .updateTable('memberships')
      .set({ is_player: true })
      .where('user_id', '=', ids['Tony Kemp'])
      .execute()
    await db!
      .deleteFrom('group_requests')
      .where('kind', '=', 'playerAdd')
      .where('initiating_team_id', '=', TEAM.herons)
      .execute()
    const again = await add('pool', 'Tony Kemp', {
      gameId: started,
      side: 'away',
      teamId: TEAM.herons,
      teamName: 'Lakeside Herons'
    })
    await line(started, 'Tony Kemp', TEAM.herons)
    // The side already has a placeholder guest named as its first one.
    const herons = placeholderTeamName('Lakeside Herons')
    await person(`${herons} A`)
    const held = await db!
      .selectFrom('games')
      .select('guests')
      .where('id', '=', started)
      .executeTakeFirstOrThrow()
    const lists = held.guests as Record<string, number[]>
    await db!
      .updateTable('games')
      .set({
        guests: JSON.stringify({
          ...lists,
          [TEAM.herons]: [...(lists[TEAM.herons] ?? []), gumbo[`${herons} A`]]
        })
      })
      .where('id', '=', started)
      .execute()
    const digestBefore = await gameNamesDigest(db!, started)
    await call(
      TOKENS.bearsCoach,
      'POST',
      `/relationship-requests/${again.requestId}/decline`
    )
    expect(await guests(started)).deep.equals([
      gumbo['Tony Kemp'],
      gumbo[`${herons} A`]
    ])
    const withdrawn = await db!
      .selectFrom('game_withdrawn_players')
      .selectAll()
      .where('game_id', '=', started)
      .execute()
    // The side's first placeholder name is taken, so his is the next free.
    expect(withdrawn.map(row => [row.side, row.label])).deep.equals([
      ['away', `${herons} B`]
    ])
    // Every surface of that game reads him so: its guests, its names and the
    // digest whatever caches them is keyed by.
    const game_ = await db!
      .selectFrom('games')
      .selectAll()
      .where('id', '=', started)
      .executeTakeFirstOrThrow()
    expect(
      (
        await gameAvailability(db!, game_, { roster: false })
      ).guestPlayers.away.map(row => row.shortName)
    ).includes(`${herons} B`)
    const book = (await gameNames(db!, [started])).get(started)!
    expect(book.nameOf(gumbo['Tony Kemp'])).equals(`${herons} B`)
    expect(await gameNamesDigest(db!, started)).not.equals(digestBefore)
    const named = await resolveScoringGame(
      db!,
      {
        plays: [],
        currentPlay: {
          teamStation: {
            setupBefore: {
              players: {
                [gumbo['Tony Kemp']]: { id: gumbo['Tony Kemp'] }
              }
            }
          }
        } as any
      },
      { gameId: started }
    )
    expect(JSON.stringify(named)).includes(`${herons} B`)
  })

  it('lets a notice be rejected for 90 days, from the inbox or after dismissing it, and not after', async function () {
    const started = new Date(now)
    const owlsAdd = await atomic(db!, async trx => {
      await trx
        .deleteFrom('group_requests')
        .where('kind', '=', 'playerAdd')
        .where('initiating_team_id', '=', TEAM.owls)
        .execute()
      return null
    })
    expect(owlsAdd).equals(null)
    await person('Clayton Kershaw', { teamId: TEAM.bears, login: true })
    const first = await add('roster', 'Clayton Kershaw')
    await person('Walker Buehler', { teamId: TEAM.bears, login: true })
    const second = await add('roster', 'Walker Buehler')
    const token = async (name: string): Promise<string> => {
      const value = `tok_notice_${name.replace(/\W/g, '')}`.padEnd(37, '0')
      await db!
        .insertInto('auth_sessions')
        .values({
          id: makeId('authSession'),
          user_id: ids[name],
          token_hash: hashToken(value),
          created_at: new Date(),
          expires_at: new Date(Date.now() + 365 * DAY)
        })
        .execute()
      return value
    }
    const kershaw = await token('Clayton Kershaw')
    const buehler = await token('Walker Buehler')

    now = new Date(started.getTime() + 89 * DAY)
    // Dismissed, it leaves the inbox for History, still rejectable there.
    expect(
      (
        await call(
          kershaw,
          'PUT',
          `/me/notifications/${first.requestId}/dismissed`
        )
      ).status
    ).equals(204)
    const inboxNow = await inbox(kershaw)
    expect(inboxNow.items.map((item: any) => item.requestId)).not.includes(
      first.requestId
    )
    expect(inboxNow.hasPending).equals(false)
    const history = (await inbox(kershaw, true)).items.find(
      (item: any) => item.requestId === first.requestId
    )
    expect(history).to.include({ canReject: true, status: 'applied' })
    expect(
      (
        await call(
          kershaw,
          'POST',
          `/relationship-requests/${first.requestId}/decline`
        )
      ).body.status
    ).equals('declined')

    now = new Date(started.getTime() + 90 * DAY)
    const late = await call(
      buehler,
      'POST',
      `/relationship-requests/${second.requestId}/decline`
    )
    expect(late.status).equals(409)
    expect(JSON.stringify(late.body)).includes(
      'This can no longer be rejected.'
    )
    expect(
      (await membership('Walker Buehler', TEAM.falcons))?.is_player
    ).equals(true)
    const final = (await inbox(buehler, true)).items.find(
      (item: any) => item.requestId === second.requestId
    )
    expect(final).to.include({ canReject: false, status: 'applied' })
    expect(
      (await inbox(buehler)).items.map((item: any) => item.requestId)
    ).not.includes(second.requestId)
    now = new Date()
  })

  it('lets a pending pool add expire once its game is over, and a declined pending add stays declined', async function () {
    await db!
      .deleteFrom('group_requests')
      .where('kind', '=', 'playerAdd')
      .where('initiating_team_id', '=', TEAM.falcons)
      .execute()
    const over = await game()
    await db!
      .insertInto('group_requests')
      .values({
        id: 'inv_noticeDeclined',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          userId: ids['Mookie Betts'],
          teamId: TEAM.falcons,
          jersey: null,
          positions: [],
          teamName: 'Ridgeview Falcons'
        }),
        status: 'declined',
        sent_at: now,
        expires_at: new Date(now.getTime() + DAY),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    const pending = await add('pool', 'Mookie Betts', {
      gameId: over,
      side: 'home'
    })
    expect(pending.policy).equals('approval')
    await db!
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', '=', over)
      .execute()
    expect(
      (
        await call(
          TOKENS.guardian,
          'POST',
          `/relationship-requests/${pending.requestId}/accept`
        )
      ).body.status
    ).equals('expired')
    expect(
      await db!
        .selectFrom('game_guest_details')
        .selectAll()
        .where('game_id', '=', over)
        .execute()
    ).deep.equals([])
    // Accepted after he joined the game another way: it can never apply.
    const open = await game()
    const twice = await add('pool', 'Mookie Betts', {
      gameId: open,
      side: 'home'
    })
    await db!
      .updateTable('games')
      .set({
        guests: JSON.stringify({ [TEAM.herons]: [gumbo['Mookie Betts']] })
      })
      .where('id', '=', open)
      .execute()
    expect(
      (
        await call(
          TOKENS.guardian,
          'POST',
          `/relationship-requests/${twice.requestId}/accept`
        )
      ).body.status
    ).equals('expired')
    expect(
      (
        await db!
          .selectFrom('games')
          .select('guests')
          .where('id', '=', open)
          .executeTakeFirstOrThrow()
      ).guests
    ).deep.equals({ [TEAM.herons]: [gumbo['Mookie Betts']] })
    const declined = await add('roster', 'Mookie Betts')
    expect(
      (
        await call(
          TOKENS.guardian,
          'POST',
          `/relationship-requests/${declined.requestId}/decline`
        )
      ).body.status
    ).equals('declined')
    // Decided already, a second answer changes nothing.
    expect(
      (
        await call(
          TOKENS.guardian,
          'POST',
          `/relationship-requests/${declined.requestId}/accept`
        )
      ).body.status
    ).equals('declined')
  })
  it('makes an existing member a player and, rejected, only a member again', async function () {
    // He held a jersey and a position on the team before.
    await db!
      .updateTable('memberships')
      .set({ jersey: '7', positions: ['LF'] })
      .where('user_id', '=', ids['Owl Fan'])
      .where('team_id', '=', TEAM.owls)
      .execute()
    const owl = await add('roster', 'Owl Fan', {
      teamId: TEAM.owls,
      teamName: 'Ridgeview Owls',
      jersey: '12',
      positions: ['SS']
    })
    expect(await membership('Owl Fan', TEAM.owls)).to.include({
      is_player: true,
      jersey: '12'
    })
    await call(
      TOKENS.owl,
      'POST',
      `/relationship-requests/${owl.requestId}/decline`
    )
    const back = await membership('Owl Fan', TEAM.owls)
    expect(back).to.include({ is_player: false, jersey: '7' })
    expect(back.positions).deep.equals(['LF'])
  })

  it('keeps a withdrawn pitcher apart on the team’s pitching table', async function () {
    const pitched = await game()
    await person('Walker Buehler Jr', { teamId: TEAM.bears, login: true })
    const added = await add('roster', 'Walker Buehler Jr')
    await db!
      .insertInto('game_player_stats')
      .values({
        id: makeId('gamePlayerStats'),
        game_id: pitched,
        gumbo_id: gumbo['Walker Buehler Jr'],
        team_id: TEAM.falcons,
        pitch_bf: 3,
        pitch_outs: 3
      })
      .execute()
    const value = 'tok_notice_buehlerjr'.padEnd(37, '0')
    await db!
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: ids['Walker Buehler Jr'],
        token_hash: hashToken(value),
        created_at: new Date(),
        expires_at: new Date(Date.now() + 365 * DAY)
      })
      .execute()
    await call(
      value,
      'POST',
      `/relationship-requests/${added.requestId}/decline`
    )
    const pitching = await call(
      TOKENS.admin,
      'GET',
      `/teams/${TEAM.falcons}/stats?kind=pitching`
    )
    expect(pitching.status).equals(200)
    const pitchers = pitching.body.map((row: any) => row.userId)
    expect(pitchers).includes(null)
    expect(pitchers).not.includes(ids['Walker Buehler Jr'])
  })

  it('lets a pending add lapse once its 90 days pass', async function () {
    await db!
      .deleteFrom('group_requests')
      .where('kind', '=', 'playerAdd')
      .where('initiating_team_id', '=', TEAM.falcons)
      .execute()
    await db!
      .insertInto('group_requests')
      .values({
        id: 'inv_noticeLapsed',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          userId: ids['Mookie Betts'],
          teamId: TEAM.falcons,
          jersey: null,
          positions: [],
          teamName: 'Ridgeview Falcons'
        }),
        status: 'declined',
        sent_at: now,
        expires_at: new Date(now.getTime() + DAY),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    const asked = await add('roster', 'Mookie Betts')
    expect(asked.policy).equals('approval')
    const started = now
    now = new Date(started.getTime() + (NOTICE_DAYS + 1) * DAY)
    const late = await call(
      TOKENS.guardian,
      'POST',
      `/relationship-requests/${asked.requestId}/accept`
    )
    now = new Date()
    expect(late.body.status).equals('expired')
  })

  /** The player deciding for themselves, as the route would. */
  async function decide(
    name: string,
    requestId: string,
    decision: 'accept' | 'decline'
  ): Promise<string> {
    return await atomic(db!, async trx => {
      const decided = await decidePlayerAdd(
        trx,
        { userId: ids[name], isAdmin: false, scopes: [] },
        await request(requestId),
        decision,
        clock
      )
      return decided.status
    })
  }

  it('keeps a game they played as an approved pool player when a later roster add is rejected', async function () {
    await person('Corey Seager', { login: true })
    // Yesterday he played one Falcons game as a pool player, and nobody
    // rejected that.
    const pooled = await game({
      startedAt: new Date(now.getTime() - 12 * 3_600_000)
    })
    const pool = await add('pool', 'Corey Seager', {
      gameId: pooled,
      side: 'home'
    })
    expect(pool.policy).equals('notice')
    await line(pooled, 'Corey Seager', TEAM.falcons)
    await play(pooled, 'Corey Seager', TEAM.falcons)
    // Today the Falcons put him on their roster, and he plays for them.
    const roster = await add('roster', 'Corey Seager')
    const after = await game()
    await line(after, 'Corey Seager', TEAM.falcons)
    await play(after, 'Corey Seager', TEAM.falcons)

    expect(await decide('Corey Seager', roster.requestId!, 'decline')).equals(
      'declined'
    )
    // Only the game the roster add covers reads a placeholder.
    const withdrawn = await db!
      .selectFrom('game_withdrawn_players')
      .select('game_id')
      .where('user_id', '=', ids['Corey Seager'])
      .execute()
    expect(withdrawn.map(row => row.game_id)).deep.equals([after])
    const own = await statRows(db!, { userId: ids['Corey Seager'] })
    expect(own.map(row => row.gameId)).deep.equals([pooled])
    // And he is still that game's pool player.
    expect(
      await db!
        .selectFrom('game_guest_details')
        .select('pool')
        .where('game_id', '=', pooled)
        .where('user_id', '=', ids['Corey Seager'])
        .executeTakeFirst()
    ).deep.equals({ pool: true })
  })

  it('lets only the latest add of a person to a team be rejected', async function () {
    await person('Max Muncy', { login: true })
    const first = await add('roster', 'Max Muncy')
    // The coach takes him off, then adds him again a moment later.
    await db!
      .deleteFrom('memberships')
      .where('user_id', '=', ids['Max Muncy'])
      .where('team_id', '=', TEAM.falcons)
      .execute()
    now = new Date(now.getTime() + 60_000)
    const second = await add('roster', 'Max Muncy', { jersey: '13' })
    expect(second.policy).equals('notice')
    now = new Date()
    expect(
      await supersededPlayerAdd(db!, await request(first.requestId!))
    ).equals(true)
    expect(
      await supersededPlayerAdd(db!, await request(second.requestId!))
    ).equals(false)
    // Only the newer notice offers Reject, in his own Notifications.
    await db!
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: ids['Max Muncy'],
        token_hash: hashToken(TOKENS.muncy),
        created_at: new Date(),
        expires_at: new Date(Date.now() + 365 * DAY)
      })
      .execute()
    const card = async (id: string): Promise<any> =>
      [
        ...(await inbox(TOKENS.muncy)).items,
        ...(await inbox(TOKENS.muncy, true)).items
      ].find((item: any) => item.requestId === id)
    const pending = async (id: string): Promise<boolean> =>
      (await inbox(TOKENS.muncy)).items.some(
        (item: any) => item.requestId === id
      )
    expect(await card(first.requestId!)).to.include({ canReject: false })
    // Nothing to do on it, so it waits in History, not Pending.
    expect(await pending(first.requestId!)).equals(false)
    expect(await pending(second.requestId!)).equals(true)
    expect(await card(second.requestId!)).to.include({ canReject: true })
    // Rejecting the older one is refused and changes nothing.
    let refused: unknown
    try {
      await decide('Max Muncy', first.requestId!, 'decline')
    } catch (error) {
      refused = error
    }
    expect(String((refused as Error)?.message)).includes(
      'They were added again since'
    )
    expect(await membership('Max Muncy', TEAM.falcons)).to.include({
      is_player: true,
      jersey: '13'
    })
    expect((await request(first.requestId!)).status).equals('applied')
    // The newer one rejects as ever.
    expect(await decide('Max Muncy', second.requestId!, 'decline')).equals(
      'declined'
    )
    expect(await membership('Max Muncy', TEAM.falcons)).equals(undefined)
    // With the newer add undone, the older one is the latest again: its own
    // games are his to take off his record too.
    expect(await card(first.requestId!)).to.include({ canReject: true })
  })

  it('ends a hold with the row it landed on, and a rejection of anybody back another way', async function () {
    await person('Back Again', { login: true })
    const added = await add('roster', 'Back Again')
    const backAgain = ids['Back Again']
    const stored = await request(added.requestId!)
    const row = (stored.terms as PlayerAddTerms).membershipId!
    expect(row).to.be.a('string')
    expect(await openAdds(db!, TEAM.falcons)).includes(backAgain)
    expect((await openAddsOf(db!, [TEAM.falcons])).get(TEAM.falcons)).includes(
      backAgain
    )
    expect(await settledTeams(db!, [backAgain])).deep.equals([])
    // A coach takes them off the team: nothing holds them, and with no row
    // the rejection may still take the add's games off their record.
    await db!.deleteFrom('memberships').where('id', '=', row).execute()
    expect(await openAdds(db!, TEAM.falcons)).not.includes(backAgain)
    expect(await rejoinedSince(db!, stored.terms as PlayerAddTerms)).equals(
      false
    )
    // Back by an invitation, on a row the add never made: not held, and a
    // rejection is refused and leaves the row.
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: backAgain,
        team_id: TEAM.falcons,
        role: 'member',
        is_player: true
      })
      .execute()
    expect(await openAdds(db!, TEAM.falcons)).not.includes(backAgain)
    expect(await settledTeams(db!, [backAgain])).deep.equals([TEAM.falcons])
    let refused: unknown
    try {
      await decide('Back Again', added.requestId!, 'decline')
    } catch (error) {
      refused = error
    }
    expect(String((refused as Error)?.message)).includes(
      'on the team another way'
    )
    expect(await membership('Back Again', TEAM.falcons)).to.include({
      is_player: true
    })
  })

  it('still rejects an add whose person is off the team, games and all', async function () {
    await person('Gone Off', { login: true })
    const added = await add('roster', 'Gone Off')
    const stored = await request(added.requestId!)
    await db!
      .deleteFrom('memberships')
      .where('id', '=', (stored.terms as PlayerAddTerms).membershipId!)
      .execute()
    expect(await decide('Gone Off', added.requestId!, 'decline')).equals(
      'declined'
    )
  })

  it('holds somebody the team had in another role, once a player by the add', async function () {
    await person('Team Parent', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Team Parent'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    const added = await add('roster', 'Team Parent')
    const stored = await request(added.requestId!)
    expect((stored.terms as PlayerAddTerms).createdMembership).equals(false)
    expect(await openAdds(db!, TEAM.falcons)).includes(ids['Team Parent'])
  })

  it('finds a hold by every row of somebody merged since', async function () {
    await person('Merged After', { login: true })
    await person('Kept After', { login: true })
    const added = await add('roster', 'Merged After')
    const stored = await request(added.requestId!)
    await closeInto(db!, ids['Merged After'], ids['Kept After'])
    const open = await openAdds(db!, TEAM.falcons)
    expect(open).includes(ids['Kept After'])
    expect(await openAddTeams(db!, [ids['Kept After']])).deep.equals([
      TEAM.falcons
    ])
    expect(await rejoinedSince(db!, stored.terms as PlayerAddTerms)).equals(
      false
    )
  })

  it('leaves the row a merged account already held when its add is rejected', async function () {
    await person('Duplicate', { login: true })
    await person('Long Player', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Long Player'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: true
      })
      .execute()
    const added = await add('roster', 'Duplicate')
    await closeInto(db!, ids.Duplicate, ids['Long Player'])
    expect(await openAdds(db!, TEAM.falcons)).not.includes(ids['Long Player'])
    let refused: unknown
    try {
      await decide('Long Player', added.requestId!, 'decline')
    } catch (error) {
      refused = error
    }
    expect(String((refused as Error)?.message)).includes(
      'on the team another way'
    )
    expect(await membership('Long Player', TEAM.falcons)).to.include({
      is_player: true
    })
  })

  it('waits behind a merge holding the parent graph, rather than deadlock with it', async function () {
    await person('Lock Holder', { login: true })
    const added = await add('roster', 'Lock Holder')
    let decided: Promise<string> | undefined
    // As a merge and an account deletion do: the graph, then the merge lock.
    await atomic(db!, async trx => {
      await lockKeys(trx, ['creation:parent-graph'])
      decided = decide('Lock Holder', added.requestId!, 'decline')
      await new Promise(resolve => setTimeout(resolve, 300))
      await sql`set local lock_timeout = '5s'`.execute(trx)
      await sql`select pg_advisory_xact_lock(hashtextextended(${MERGE_LOCK}, 0))`.execute(
        trx
      )
    })
    expect(await decided).equals('declined')
  })

  it('withdraws a game under way that holds them with no line yet: pitching, or due up', async function () {
    const under = async (): Promise<string> => {
      const id = await game()
      await db!
        .updateTable('games')
        .set({ status: 'inProgress' })
        .where('id', '=', id)
        .execute()
      return id
    }
    await person('Only Pitching', { login: true })
    const pitching = await add('roster', 'Only Pitching')
    const mound = await under()
    const event = makeId('event')
    await db!
      .insertInto('events')
      .values({
        id: event,
        gameId: mound,
        startTime: new Date(),
        battingTeamId: TEAM.herons,
        gumbo: JSON.stringify({ about: { atBatIndex: 0 } })
      })
      .execute()
    await db!
      .insertInto('event_players')
      .values({
        id: makeId('eventPlayer'),
        event_id: event,
        gumbo_id: gumbo['Only Pitching'],
        team_id: TEAM.falcons,
        role: 'pitcher',
        position: null
      })
      .execute()
    await decide('Only Pitching', pitching.requestId!, 'decline')

    await person('Due Up', { login: true })
    const waiting = await add('roster', 'Due Up')
    const order = await under()
    const teams = {
      away: { id: TEAM.herons, name: 'Lakeside Herons' },
      home: { id: TEAM.falcons, name: 'Ridgeview Falcons' }
    }
    const setup = newSetup(
      teams,
      {
        away: [],
        home: [
          {
            gumboId: gumbo['Due Up'],
            shortName: 'Due U'
          }
        ]
      },
      false
    )
    setup.sides.home.battingOrder = [gumbo['Due Up']]
    await db!
      .updateTable('games')
      .set({
        currentPlay: JSON.stringify({
          about: { atBatIndex: 0 },
          teamStation: { version: 2, setupBefore: setup, actions: [] }
        })
      })
      .where('id', '=', order)
      .execute()
    await decide('Due Up', waiting.requestId!, 'decline')

    const rows = await db!
      .selectFrom('game_withdrawn_players')
      .select('game_id')
      .where('game_id', 'in', [mound, order])
      .orderBy('game_id')
      .execute()
    expect(rows.map(row => row.game_id).sort()).deep.equals(
      [mound, order].sort()
    )
    await db!
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', 'in', [mound, order])
      .execute()
  })

  it('leaves a role given since the add when it is rejected', async function () {
    await person('Now Coaching', { login: true })
    const added = await add('roster', 'Now Coaching')
    await role(ids['Now Coaching'], TEAM.falcons, 'coach')
    await decide('Now Coaching', added.requestId!, 'decline')
    expect(await membership('Now Coaching', TEAM.falcons)).to.include({
      is_player: false
    })
  })

  it('finds the ask already waiting under an account merged since', async function () {
    await person('Merged Asker', { login: true })
    const first = await add('roster', 'Merged Asker')
    await decide('Merged Asker', first.requestId!, 'decline')
    const terms = (userId: string): PlayerAddTerms => ({
      kind: 'playerAdd',
      mode: 'roster',
      userId,
      teamId: TEAM.falcons,
      jersey: null,
      positions: [],
      teamName: 'Ridgeview Falcons'
    })
    const actor = { userId: ids['Dave Roberts'], isAdmin: false, scopes: [] }
    const ask = async (userId: string): Promise<unknown> =>
      await atomic(
        db!,
        async trx => await addByPolicy(trx, actor, terms(userId), clock)
      )
    const asked = (await ask(ids['Merged Asker'])) as { requestId: string }
    await person('Kept Asker', { login: true })
    await db!
      .updateTable('users')
      .set({ merged_into: ids['Kept Asker'] })
      .where('id', '=', ids['Merged Asker'])
      .execute()
    expect(await ask(ids['Kept Asker'])).to.include({
      kind: 'pending',
      requestId: asked.requestId
    })
  })

  it('reads who removed a player in their own words', function () {
    const words = (remover: PlayerRemover): string =>
      playerRemovedWords(
        {
          teamId: TEAM.falcons,
          userId: 'usr_any',
          teamName: 'Ridgeview Falcons',
          mode: 'roster',
          games: 0,
          remover
        },
        'Mookie B'
      ).title
    expect(words('self')).equals(
      'Mookie B removed themselves from Ridgeview Falcons'
    )
    expect(words('guardian')).equals(
      'A guardian removed Mookie B from Ridgeview Falcons'
    )
    expect(words('coach')).equals(
      'A coach of another of their teams removed Mookie B from Ridgeview Falcons'
    )
  })

  it('answers to the player’s side as it is now, not as it was at the add', async function () {
    await person('Side Changes')
    await person('First Guardian', { login: true })
    await person('Next Guardian', { login: true })
    const link = async (guardian: string): Promise<void> => {
      await db!
        .insertInto('user_links')
        .values({
          id: makeId('userLink'),
          user_id: ids[guardian],
          related_user_id: ids['Side Changes'],
          kind: 'guardian',
          can_manage: true
        })
        .execute()
    }
    await link('First Guardian')
    const added = await add('roster', 'Side Changes')
    const stored = await request(added.requestId!)
    const may = async (name: string): Promise<boolean> =>
      await mayAnswerPlayerAdd(
        db!,
        { userId: ids[name], isAdmin: false, scopes: [] },
        stored
      )
    expect(await may('First Guardian')).equals(true)
    // One guardian leaves and another joins, after the add.
    await db!
      .deleteFrom('user_links')
      .where('user_id', '=', ids['First Guardian'])
      .where('related_user_id', '=', ids['Side Changes'])
      .execute()
    await link('Next Guardian')
    expect(await may('First Guardian')).equals(false)
    expect(await may('Next Guardian')).equals(true)
    let refused: unknown
    try {
      await decide('First Guardian', added.requestId!, 'decline')
    } catch (error) {
      refused = error
    }
    expect(String(refused)).includes('side')
    expect(await decide('Next Guardian', added.requestId!, 'decline')).equals(
      'declined'
    )
  })

  it('keeps a game with only setup plays unbegun for a pool add', async function () {
    const fresh = await game()
    await db!
      .updateTable('games')
      .set({
        currentPlay: JSON.stringify({
          about: { atBatIndex: 0 },
          playEvents: [{ details: { eventType: 'defensive_switch' } }]
        })
      })
      .where('id', '=', fresh)
      .execute()
    await person('Setup Only', { login: true })
    const pool = await add('pool', 'Setup Only', {
      gameId: fresh,
      side: 'home'
    })
    await decide('Setup Only', pool.requestId!, 'decline')
    const withdrawn = await db!
      .selectFrom('game_withdrawn_players')
      .select('game_id')
      .where('game_id', '=', fresh)
      .execute()
    expect(withdrawn).deep.equals([])
  })

  it('keeps the name and hands of somebody held by an open add from the team', async function () {
    await person('Open Add', { login: true })
    const added = await add('roster', 'Open Add')
    const settings = async (body: object): Promise<number> =>
      (
        await fetch(
          `${base}/teams/${TEAM.falcons}/players/${ids['Open Add']}/settings`,
          {
            method: 'PUT',
            headers: {
              authorization: `Bearer ${TOKENS.coach}`,
              'content-type': 'application/json'
            },
            body: JSON.stringify(body)
          }
        )
      ).status
    expect(await settings({ throws: 'left' })).equals(403)
    expect(
      await settings({ name: { firstName: 'Changed', lastName: 'Name' } })
    ).equals(404)
    // The team's own fields stay the team's.
    expect(await settings({ jersey: '7' })).equals(200)
    const roster = await teamRoster(db!, undefined, TEAM.falcons, true)
    const entry = roster.find(row => row.userId === ids['Open Add'])!
    expect(entry.ownIdentity).equals(true)
    expect(entry.nameDetails).equals(undefined)
    // Nor by the routes with no team in them, or anywhere else it is read.
    const coach = { userId: ids.coach, isAdmin: false, scopes: [] }
    expect(await mayManagePlayer(db!, coach, ids['Open Add'], null)).equals(
      false
    )
    expect(
      await mayManagePlayer(db!, coach, ids['Open Add'], TEAM.falcons)
    ).equals(true)
    expect(await maySeeAge(db!, coach, ids['Open Add'])).equals(false)
    expect(await mayEditName(db!, ids.coach, ids['Open Add'], coach)).equals(
      false
    )
    const detail = (
      await call(TOKENS.coach, 'GET', `/players/${ids['Open Add']}`)
    ).body
    expect(detail.openAddTeams).deep.equals([TEAM.falcons])
    const profile = await personProfile(
      db!,
      undefined,
      coach,
      { kind: 'team', id: TEAM.falcons },
      ids['Open Add']
    )
    expect(profile.person.fullName).equals(null)
    // Past its window the add stands, and the team may maintain them.
    await db!
      .updateTable('group_requests')
      .set({ sent_at: new Date(0), expires_at: new Date(1) })
      .where('id', '=', added.requestId!)
      .execute()
    expect(await settings({ throws: 'left' })).equals(200)
    expect(await mayManagePlayer(db!, coach, ids['Open Add'], null)).equals(
      true
    )
  })

  it('keeps the player’s side from a team holding them only by an open add', async function () {
    await person('Held Child', { minor: true })
    await person('Held Parent', { login: true })
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Held Parent'],
        related_user_id: ids['Held Child'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    const added = await add('roster', 'Held Child')
    const path = `/teams/${TEAM.falcons}/players/${ids['Held Child']}/guardians`
    expect((await call(TOKENS.coach, 'GET', path)).status).equals(404)
    expect((await call(TOKENS.coach, 'POST', path)).status).equals(404)
    expect(
      (await call(TOKENS.coach, 'DELETE', `${path}/${ids['Held Parent']}`))
        .status
    ).equals(404)
    // The parent is still theirs to answer it.
    expect(
      await mayAnswerPlayerAdd(
        db!,
        { userId: ids['Held Parent'], isAdmin: false, scopes: [] },
        await request(added.requestId!)
      )
    ).equals(true)
    const coach = { userId: ids.coach, isAdmin: false, scopes: [] }
    expect(await guardianInviteAs(db!, coach, ids['Held Child'])).equals(null)
    // The team is not their staff in chat: no private line to somebody's
    // child, and their parents join none of its chats.
    const facts = new DmFacts(db!, new Date())
    expect([...(await facts.staffOf(ids['Held Child']))]).not.includes(
      ids.coach
    )
    expect(await facts.mayName(ids.coach, ids['Held Child'])).equals(false)
    expect(await teamGuardianRows(db!, [TEAM.falcons])).not.includes(
      ids['Held Parent']
    )
    // Their family is not listed to the team, and Manage shows a short name.
    const roster = await teamRoster(db!, undefined, TEAM.falcons)
    expect(roster.map(row => row.userId)).not.includes(ids['Held Parent'])
    const people = await peopleInScope(db!, {
      teams: [{ id: TEAM.falcons, name: 'Ridgeview Falcons' }],
      divisions: [],
      leagues: []
    })
    expect(people.find(each => each.userId === ids['Held Child'])).to.include({
      displayName: 'Held C',
      lastSignInAt: null
    })
  })

  it('counts no team holding them only by an open add as their side, or a tie', async function () {
    // On the Bears, whose coach stands in, and added to the Falcons by notice.
    await person('Held Twice', { teamId: TEAM.bears })
    const added = await add('roster', 'Held Twice')
    expect(added.policy).equals('notice')
    const held = await playerAddApprovers(db!, ids['Held Twice'], TEAM.herons)
    expect(held.userIds).includes(ids['Bears Coach'])
    expect(held.userIds).not.includes(ids.coach)
    // Settled, the Falcons are a team they play for.
    await db!
      .updateTable('group_requests')
      .set({ sent_at: new Date(0), expires_at: new Date(1) })
      .where('id', '=', added.requestId!)
      .execute()
    expect(
      (await playerAddApprovers(db!, ids['Held Twice'], TEAM.herons)).userIds
    ).includes(ids.coach)
  })

  it('keeps a player held by an open add, and their parent, out of the team’s chat', async function () {
    await person('Chat Teen', { login: true })
    await person('Chat Parent', { login: true })
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Chat Parent'],
        related_user_id: ids['Chat Teen'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    const added = await add('roster', 'Chat Teen')
    const members = async (): Promise<Set<string>> =>
      await audienceOf(db!, 'teamMembers', TEAM.falcons, new Date())
    const held = await members()
    expect(held.has(ids['Chat Teen'])).equals(false)
    expect(held.has(ids['Chat Parent'])).equals(false)
    // Once it stands they both join, together.
    await db!
      .updateTable('group_requests')
      .set({ sent_at: new Date(0), expires_at: new Date(1) })
      .where('id', '=', added.requestId!)
      .execute()
    const settled = await members()
    expect(settled.has(ids['Chat Teen'])).equals(true)
    expect(settled.has(ids['Chat Parent'])).equals(true)
  })

  /** A player with a guardian, added by notice; the add, and how to settle it. */
  async function heldWithParent(
    child: string,
    parent: string,
    token: string
  ): Promise<{ requestId: string; settle: () => Promise<void> }> {
    await person(child, { login: true, minor: true })
    await person(parent, { login: true })
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids[parent],
        related_user_id: ids[child],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await db!
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: ids[parent],
        token_hash: hashToken(token),
        created_at: new Date(),
        expires_at: new Date(Date.now() + 365 * DAY)
      })
      .execute()
    const added = await add('roster', child)
    return {
      requestId: added.requestId!,
      settle: async () => {
        await db!
          .updateTable('group_requests')
          .set({ sent_at: new Date(0), expires_at: new Date(1) })
          .where('id', '=', added.requestId!)
          .execute()
      }
    }
  }

  it('keeps a held player’s picture, family link and roles from the team', async function () {
    const held = await heldWithParent(
      'Held Picture',
      'Picture Parent',
      'tok_notice_picture_parent_00000000000'
    )
    const child = ids['Held Picture']
    expect(
      (
        await call(
          TOKENS.coach,
          'PUT',
          `/teams/${TEAM.falcons}/players/${child}/avatar`,
          { image: 'x' }
        )
      ).status
    ).equals(403)
    // A role would keep them on the team through a rejection.
    const roles = `/manage/team/${TEAM.falcons}/people/${child}/roles`
    const coachRole = { admin: false, flags: ['coach'] }
    expect((await call(TOKENS.coach, 'PUT', roles, coachRole)).status).equals(
      403
    )
    await held.settle()
    expect((await call(TOKENS.coach, 'PUT', roles, coachRole)).status).equals(
      200
    )
    expect(
      (
        await db!
          .selectFrom('scope_roles')
          .select('role')
          .where('user_id', '=', child)
          .where('scope_id', '=', TEAM.falcons)
          .execute()
      ).map(row => row.role)
    ).deep.equals(['coach'])
  })

  it('links no adult by an import to a player the team holds', async function () {
    await person('Held Import', { login: true })
    const player = ids['Held Import']
    const added = await add('roster', 'Held Import')
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'user',
        entity_id: player,
        system: 'otherLeague',
        kind: 'player',
        external_id: 'held-import'
      })
      .execute()
    const adult = {
      firstName: 'Import',
      lastName: 'Adult',
      externalId: { system: 'otherLeague', kind: 'member', id: 'adult-1' },
      guardianOf: [{ system: 'otherLeague', kind: 'player', id: 'held-import' }]
    }
    const path = `/teams/${TEAM.falcons}/adults`
    const refused = await call(TOKENS.coach, 'POST', path, { adults: [adult] })
    expect(refused.status).equals(200)
    expect(refused.body.counts).to.include({
      guardianLinks: 0,
      guardiansRefused: 1
    })
    await db!
      .updateTable('group_requests')
      .set({ sent_at: new Date(0), expires_at: new Date(1) })
      .where('id', '=', added.requestId!)
      .execute()
    const linked = await call(TOKENS.coach, 'POST', path, { adults: [adult] })
    expect(linked.body.counts).to.include({ guardianLinks: 1 })
  })

  it('lets a guardian clear a held player’s hand', async function () {
    await heldWithParent(
      'Held Hand',
      'Hand Parent',
      'tok_notice_hand_parent_00000000000000'
    )
    const child = ids['Held Hand']
    const path = `/teams/${TEAM.falcons}/players/${child}/settings`
    expect(
      (
        await call('tok_notice_hand_parent_00000000000000', 'PUT', path, {
          bats: null
        })
      ).status
    ).equals(200)
    expect(
      (await call(TOKENS.coach, 'PUT', path, { bats: null })).status
    ).equals(403)
  })

  it('names a hold on a player’s page only to those who can see the team', async function () {
    await person('Held Page', { login: true, teamId: TEAM.owls })
    await add('roster', 'Held Page')
    const page = `/players/${ids['Held Page']}`
    expect(
      (await call(TOKENS.coach, 'GET', page)).body.openAddTeams
    ).deep.equals([TEAM.falcons])
    expect((await call(TOKENS.owl, 'GET', page)).body.openAddTeams).deep.equals(
      []
    )
  })

  it('keeps a held player’s family and name at a division as at a team', async function () {
    const held = await heldWithParent(
      'Held Division',
      'Division Parent',
      'tok_notice_division_parent_000000000000'
    )
    await db!
      .insertInto('division_team_parents')
      .values({ division_id: DIVISION, team_id: TEAM.falcons })
      .execute()
    const level = { kind: 'division', id: DIVISION } as const
    const listed = async (): Promise<string[]> =>
      (await levelPeople(db!, undefined, level))!.map(row => row.userId)
    // Nobody is on a division's list only for playing: the held player's
    // name is read from their profile there, which still opens.
    expect(await listed()).not.includes(ids['Held Division'])
    expect(await listed()).not.includes(ids['Division Parent'])
    await db!
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: ids['Bears Coach'],
        scope_type: 'division',
        scope_id: DIVISION,
        role: 'admin'
      })
      .execute()
    const profile = async (): Promise<string | null> =>
      (
        await personProfile(
          db!,
          undefined,
          { userId: ids['Bears Coach'], isAdmin: false, scopes: [] },
          level,
          ids['Held Division']
        )
      ).person.fullName
    expect(await profile()).equals(null)
    await held.settle()
    expect(await listed()).includes(ids['Division Parent'])
    expect(await listed()).not.includes(ids['Held Division'])
    expect(await profile()).equals('Held Division')
  })

  it('keeps a held player’s family, name and details from a division people manager off the holding team', async function () {
    const held = await heldWithParent(
      'Javier Baez',
      'Anthony Rizzo',
      'tok_notice_baez_parent_00000000000000'
    )
    const parented = await db!
      .selectFrom('division_team_parents')
      .select('team_id')
      .where('division_id', '=', DIVISION)
      .where('team_id', '=', TEAM.falcons)
      .executeTakeFirst()
    if (parented == null)
      await db!
        .insertInto('division_team_parents')
        .values({ division_id: DIVISION, team_id: TEAM.falcons })
        .execute()
    await person('Joe Girardi', { login: true })
    await db!
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: ids['Joe Girardi'],
        scope_type: 'division',
        scope_id: DIVISION,
        role: 'coach'
      })
      .execute()
    const manager = { userId: ids['Joe Girardi'], isAdmin: false }
    const child = ids['Javier Baez']
    const parent = ids['Anthony Rizzo']
    const team = { kind: 'team', id: TEAM.falcons } as const
    const gameId = await game()
    const lists = async (): Promise<{
      roster: Array<{ userId: string; shortName: string }>
      listed: boolean
      attendees: string[]
      person: Record<string, unknown> | undefined
    }> => ({
      roster: await teamRoster(
        db!,
        undefined,
        TEAM.falcons,
        false,
        manager,
        undefined,
        manager
      ),
      listed: await onPeopleList(db!, team, parent, manager),
      attendees: (
        await readEventInfo(
          db!,
          { ...manager, scopes: [] },
          gameId,
          { space: undefined } as unknown as MediaContext,
          TEAM.falcons
        )
      ).attendees.map(row => row.userId),
      person: (
        await peopleInScope(
          db!,
          {
            teams: [{ id: TEAM.falcons, name: 'Ridgeview Falcons' }],
            divisions: [],
            leagues: []
          },
          manager
        )
      ).find(each => each.userId === child) as
        Record<string, unknown> | undefined
    })
    const before = await lists()
    expect(before.roster.map(row => row.userId)).not.includes(parent)
    expect(before.roster.find(row => row.userId === child)?.shortName).equals(
      'Javier B'
    )
    expect(before.listed).equals(false)
    expect(before.attendees).not.includes(parent)
    expect(before.person).to.deep.include({
      displayName: 'Javier B',
      emails: [],
      lastSignInAt: null,
      lastSeenAt: null
    })
    expect(await mayViewFullName(db!, manager.userId, child, manager)).equals(
      false
    )
    // Once the add stands, the division's coach manages his team's people.
    await held.settle()
    const after = await lists()
    expect(after.roster.map(row => row.userId)).includes(parent)
    expect(after.roster.find(row => row.userId === child)?.shortName).equals(
      'Javier Baez'
    )
    expect(after.listed).equals(true)
    expect(after.attendees).includes(parent)
    expect(after.person).property('displayName', 'Javier Baez')
  })

  it('lets no follow or league membership of a held player give the holding team their name or family', async function () {
    const follower = await heldWithParent(
      'Kris Bryant',
      'Ben Zobrist',
      'tok_notice_bryant_parent_000000000000'
    )
    const member = await heldWithParent(
      'Kyle Schwarber',
      'Jon Lester',
      'tok_notice_schwarber_parent_000000000'
    )
    await db!
      .insertInto('follows')
      .values({
        user_id: ids['Kris Bryant'],
        group_type: 'team',
        group_id: TEAM.falcons
      })
      .execute()
    await db!
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        user_id: ids['Kyle Schwarber'],
        league_id: 'lea_notice'
      })
      .execute()
    const coach = { userId: ids.coach, isAdmin: false, scopes: [] }
    const team = { kind: 'team', id: TEAM.falcons } as const
    const gameId = await game()
    const held: Array<[string, string, string, string]> = [
      ['Kris Bryant', 'Ben Zobrist', 'Kris B', 'Kris Bryant'],
      ['Kyle Schwarber', 'Jon Lester', 'Kyle S', 'Kyle Schwarber']
    ]
    const read = async (): Promise<void> => {
      const roster = await teamRoster(
        db!,
        undefined,
        TEAM.falcons,
        false,
        coach,
        undefined,
        coach
      )
      const attendees = (
        await readEventInfo(
          db!,
          coach,
          gameId,
          { space: undefined } as unknown as MediaContext,
          TEAM.falcons
        )
      ).attendees
      const people = await peopleInScope(
        db!,
        {
          teams: [{ id: TEAM.falcons, name: 'Ridgeview Falcons' }],
          divisions: [],
          leagues: []
        },
        coach
      )
      for (const [child, parent, short] of held) {
        expect(
          await mayViewFullName(db!, coach.userId, ids[child], coach),
          child
        ).equals(false)
        expect(
          roster.find(row => row.userId === ids[child])?.shortName,
          child
        ).equals(short)
        expect(
          roster.map(row => row.userId),
          parent
        ).not.includes(ids[parent])
        const profile = await personProfile(
          db!,
          undefined,
          coach,
          team,
          ids[child]
        )
        expect(profile.person.fullName, child).equals(null)
        expect(profile.person.shortName, child).equals(short)
        expect(
          await onPeopleList(db!, team, ids[parent], coach),
          parent
        ).equals(false)
        expect(
          attendees.map(row => row.userId),
          parent
        ).not.includes(ids[parent])
        const attendee = attendees.find(row => row.userId === ids[child])
        if (attendee != null) expect(attendee.name, child).equals(short)
        expect(
          people.find(each => each.userId === ids[child]),
          child
        ).to.deep.include({ displayName: short, emails: [] })
        expect(
          people.map(each => each.userId),
          parent
        ).not.includes(ids[parent])
      }
    }
    await read()
    // Once the adds stand, the coach manages his team's people.
    await follower.settle()
    await member.settle()
    for (const [child, , , full] of held) {
      expect(
        await mayViewFullName(db!, coach.userId, ids[child], coach),
        child
      ).equals(true)
      const profile = await personProfile(
        db!,
        undefined,
        coach,
        team,
        ids[child]
      )
      expect(profile.person.fullName, child).equals(full)
    }
  })

  it('leaves a coach the team open-adds as a player whole to its other managers', async function () {
    // One already on the team in another role, and one who holds a coach's
    // role on it alone, so the add makes their membership.
    await person('Kirk Gibson', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Kirk Gibson'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    await role(ids['Kirk Gibson'], TEAM.falcons, 'coach')
    await person('Orel Hershiser', { login: true })
    await role(ids['Orel Hershiser'], TEAM.falcons, 'coach')
    for (const name of ['Kirk Gibson', 'Orel Hershiser'])
      await add('roster', name)
    const held = await openAdds(db!, TEAM.falcons)
    const coach = { userId: ids.coach, isAdmin: false, scopes: [] }
    const team = { kind: 'team', id: TEAM.falcons } as const
    for (const name of ['Kirk Gibson', 'Orel Hershiser']) {
      expect(held, name).includes(ids[name])
      expect(
        await mayViewFullName(db!, coach.userId, ids[name], coach),
        name
      ).equals(true)
      const profile = await personProfile(
        db!,
        undefined,
        coach,
        team,
        ids[name]
      )
      expect(profile.person.fullName, name).equals(name)
    }
  })

  it('leaves the parent of a settled player the team open-adds whole to its managers', async function () {
    // One already on the team, and one there only as the player's parent,
    // whom the add makes a member.
    for (const [child, parent, member] of [
      ['Corey Seager', 'Jeff Bagwell', true],
      ['Kyle Seager', 'Jody Davis', false]
    ] as const) {
      await person(child, { teamId: TEAM.falcons })
      await person(parent, { login: true })
      await db!
        .insertInto('user_links')
        .values({
          id: makeId('userLink'),
          user_id: ids[parent],
          related_user_id: ids[child],
          kind: 'guardian',
          can_manage: true
        })
        .execute()
      if (member)
        await db!
          .insertInto('memberships')
          .values({
            id: makeId('membership'),
            user_id: ids[parent],
            team_id: TEAM.falcons,
            role: 'member',
            is_player: false
          })
          .execute()
      await add('roster', parent)
    }
    const held = await openAdds(db!, TEAM.falcons)
    const coach = { userId: ids.coach, isAdmin: false, scopes: [] }
    const team = { kind: 'team', id: TEAM.falcons } as const
    for (const parent of ['Jeff Bagwell', 'Jody Davis']) {
      expect(held, parent).includes(ids[parent])
      expect(await onPeopleList(db!, team, ids[parent], coach), parent).equals(
        true
      )
      expect(
        await mayViewFullName(db!, coach.userId, ids[parent], coach),
        parent
      ).equals(true)
      const profile = await personProfile(
        db!,
        undefined,
        coach,
        team,
        ids[parent]
      )
      expect(profile.person.fullName, parent).equals(parent)
    }
  })

  it('answers a roster by who reads it, while the team stays held', async function () {
    await heldWithParent(
      'Held Reader',
      'Reader Parent',
      'tok_notice_reader_parent_000000000000'
    )
    const entry = async (viewer?: {
      userId: string
      isAdmin: boolean
    }): Promise<any> =>
      (await teamRoster(db!, undefined, TEAM.falcons, true, viewer)).find(
        row => row.userId === ids['Held Reader']
      )
    const coach = await entry({ userId: ids.coach, isAdmin: false })
    expect(coach.ownIdentity).equals(true)
    expect(coach.nameDetails).equals(undefined)
    for (const viewer of [
      { userId: ids['Reader Parent'], isAdmin: false },
      { userId: ids['Site Admin'], isAdmin: true }
    ]) {
      const read = await entry(viewer)
      expect(read).not.has.property('ownIdentity')
      expect(read.nameDetails).to.include({ firstName: 'Held' })
    }
    // The parent is on the list for a reader the hold does not keep out.
    const asParent = await teamRoster(db!, undefined, TEAM.falcons, false, {
      userId: ids['Reader Parent'],
      isAdmin: false
    })
    expect(asParent.map(row => row.userId)).includes(ids['Reader Parent'])
  })

  it('keeps the parents of a player settled on one team of a game', async function () {
    const parent = 'Event Parent'
    await person('Event Both', { teamId: TEAM.herons })
    await person(parent, { login: true })
    await person('Event Held', {})
    await person('Held Parent Two', { login: true })
    await db!
      .insertInto('user_links')
      .values(
        [
          [parent, 'Event Both'],
          ['Held Parent Two', 'Event Held']
        ].map(([from, to]) => ({
          id: makeId('userLink'),
          user_id: ids[from],
          related_user_id: ids[to],
          kind: 'guardian' as const,
          can_manage: true
        }))
      )
      .execute()
    // Held by the Falcons, settled on the Herons.
    await db!
      .updateTable('memberships')
      .set({ team_id: TEAM.falcons })
      .where('user_id', '=', ids['Event Both'])
      .execute()
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Event Both'],
        team_id: TEAM.herons,
        role: 'member',
        is_player: true
      })
      .execute()
    await db!
      .insertInto('group_requests')
      .values({
        id: 'grq_notice_event_both',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          teamId: TEAM.falcons,
          userId: ids['Event Both']
        }),
        status: 'applied',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + 86400000),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    await add('roster', 'Event Held')
    const gameId = await game()
    const list = async (
      actor: { userId: string; isAdmin: boolean },
      teamId: string
    ): Promise<string[]> =>
      (
        await readEventInfo(
          db!,
          { ...actor, scopes: [] },
          gameId,
          { space: undefined } as unknown as MediaContext,
          teamId
        )
      ).attendees.map(row => row.userId)
    // On the team they are settled on, their parents are listed.
    const herons = await list(
      { userId: ids['Site Admin'], isAdmin: true },
      TEAM.herons
    )
    expect(herons).includes(ids[parent])
    // On the team holding them, not for a reader the hold keeps out.
    const falcons = await list(
      { userId: ids.coach, isAdmin: false },
      TEAM.falcons
    )
    expect(falcons).not.includes(ids[parent])
    expect(falcons).not.includes(ids['Held Parent Two'])
    // The settled team's list holds nothing back from an ordinary reader.
    await person('Heron Reader', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Heron Reader'],
        team_id: TEAM.herons,
        role: 'member',
        is_player: false
      })
      .execute()
    expect(
      await list({ userId: ids['Heron Reader'], isAdmin: false }, TEAM.herons)
    ).includes(ids[parent])
    // Nor does the holding team's list from those the add took nothing from:
    // their guardian, and a coach of the team they are settled on.
    expect(
      await list({ userId: ids[parent], isAdmin: false }, TEAM.falcons)
    ).includes(ids[parent])
    await person('Herons And Falcons', { login: true })
    await role(ids['Herons And Falcons'], TEAM.herons, 'coach')
    await role(ids['Herons And Falcons'], TEAM.falcons, 'coach')
    expect(
      await list(
        { userId: ids['Herons And Falcons'], isAdmin: false },
        TEAM.falcons
      )
    ).includes(ids[parent])
  })

  it('opens no chat for a held player until the add settles, by the routes', async function () {
    const held = await heldWithParent(
      'Chat Held',
      'Chat Held Parent',
      'tok_notice_chat_parent_00000000000000'
    )
    const child = ids['Chat Held']
    await person('Second Adult', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Second Adult'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    const candidates = async (): Promise<string[]> =>
      (
        await call(TOKENS.coach, 'GET', `/chat/dm-candidates?userId=${child}`)
      ).body.map((row: { userId: string }) => row.userId)
    expect(await candidates()).deep.equals([])
    const adults = `/chat/included-adults?playerIds=${child}`
    expect((await call(TOKENS.coach, 'GET', adults)).status).equals(403)
    expect(
      (
        await call(TOKENS.coach, 'POST', '/chat/dms', {
          userIds: [child, ids['Chat Held Parent']]
        })
      ).status
    ).equals(403)
    await held.settle()
    expect(await candidates()).deep.equals([child])
    const included = await call(TOKENS.coach, 'GET', adults)
    expect(included.status).equals(200)
    expect(included.body.map((row: { userId: string }) => row.userId)).includes(
      ids['Chat Held Parent']
    )
  })

  it('serializes an accept with every other add of that person', async function () {
    await person('Both Sides', { login: true })
    const first = await add('roster', 'Both Sides')
    await decide('Both Sides', first.requestId!, 'decline')
    const asked = await add('roster', 'Both Sides')
    expect(asked.policy).equals('approval')
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let acquired = (): void => undefined
    const taken = new Promise<void>(resolve => {
      acquired = resolve
    })
    const holding = atomic(db!, async trx => {
      await lockPlayerAdds(trx, ids['Both Sides'])
      acquired()
      await held
    })
    await taken
    let finished = false
    const accepted = decide('Both Sides', asked.requestId!, 'accept').finally(
      () => {
        finished = true
      }
    )
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(finished).equals(false)
    release()
    await holding
    expect(await accepted).equals('accepted')
  })

  it('lists an add to whoever may answer it now', async function () {
    await person('Lost Guardian', { login: true })
    await person('Late Guardian', { login: true })
    const link = makeId('userLink')
    await db!
      .insertInto('user_links')
      .values({
        id: link,
        user_id: ids['Late Guardian'],
        related_user_id: ids['Lost Guardian'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    const added = await add('roster', 'Lost Guardian')
    await db!.deleteFrom('user_links').where('id', '=', link).execute()
    const token = 'tok_notice_lost_guardian_000000000000'
    await db!
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: ids['Lost Guardian'],
        token_hash: hashToken(token),
        created_at: new Date(),
        expires_at: new Date(Date.now() + 365 * DAY)
      })
      .execute()
    // Told through a guardian who has gone: the player answers it now.
    const card = (await inbox(token)).items.find(
      (item: any) => item.requestId === added.requestId
    )
    expect(card).to.include({ canReject: true })
    // A stand-in who joined their other team since.
    await person('Stand Late', { teamId: TEAM.bears })
    await db!
      .insertInto('group_requests')
      .values({
        id: 'grq_notice_stand_in',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          teamId: TEAM.falcons,
          userId: ids['Stand Late'],
          jersey: null,
          positions: [],
          teamName: 'Ridgeview Falcons'
        }),
        status: 'applied',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + DAY),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    const standing = (await inbox(TOKENS.bearsCoach)).items.find(
      (item: any) => item.requestId === 'grq_notice_stand_in'
    )
    expect(standing).to.include({ canReject: true })
  })

  /** Sets a team's name format, and puts it back when `run` is done. */
  async function withFormat(
    format: 'full' | 'initialLast',
    run: () => Promise<void>
  ): Promise<void> {
    await db!
      .updateTable('teams')
      .set({ player_name_privacy: format })
      .where('id', '=', TEAM.falcons)
      .execute()
    try {
      await run()
    } finally {
      await db!
        .updateTable('teams')
        .set({ player_name_privacy: null })
        .where('id', '=', TEAM.falcons)
        .execute()
    }
  }

  for (const format of ['full', 'initialLast'] as const)
    it(`keeps the name of a held player and a pool guest from a team on ${format}`, async function () {
      const held = `Held ${format}`
      await person(held, { login: true })
      await add('roster', held)
      const pooled = `Pool ${format}`
      await person(pooled, { login: true })
      const gameId = await game()
      await add('pool', pooled, { gameId, side: 'home' })
      await person(`Own ${format}`, { teamId: TEAM.falcons })
      await withFormat(format, async () => {
        const roster = await teamRoster(db!, undefined, TEAM.falcons, true)
        const short = (name: string): string | undefined =>
          roster.find(row => row.userId === ids[name])?.shortName
        expect(short(held)).equals(`Held ${format[0]}`)
        // The team's own players read as it says.
        expect(short(`Own ${format}`)).not.equals(`Own ${format[0]}`)
        const detail = await call(
          TOKENS.coach,
          'GET',
          `/players/${ids[held]}?forTeam=${TEAM.falcons}`
        )
        expect(detail.body.name).equals(`Held ${format[0]}`)
        const row = await db!
          .selectFrom('games')
          .selectAll()
          .where('id', '=', gameId)
          .executeTakeFirstOrThrow()
        const names = (
          await gameAvailability(db!, row, { roster: false })
        ).guestPlayers.home.map(guest => guest.shortName)
        expect(names).deep.equals([`Pool ${format[0]}`])
        const books = await booksOver(
          db!,
          new Map([
            [
              gameId,
              {
                ids: [gumbo[pooled]],
                teams: new Map([[gumbo[pooled], TEAM.falcons]])
              }
            ]
          ])
        )
        const book = books.get(gameId)!
        expect(book.formatOf(gumbo[pooled])).not.equals(format)
      })
    })

  it('ends a hold once their side accepts a later add of them', async function () {
    await person('Accepted Later', { login: true })
    const row = makeId('membership')
    await db!
      .insertInto('memberships')
      .values({
        id: row,
        user_id: ids['Accepted Later'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    const first = await add('roster', 'Accepted Later')
    expect(await openAdds(db!, TEAM.falcons)).includes(ids['Accepted Later'])
    // Off the roster, on the same row, and asked for again.
    await db!
      .updateTable('memberships')
      .set({ is_player: false })
      .where('id', '=', row)
      .execute()
    await db!
      .insertInto('group_requests')
      .values({
        id: 'grq_notice_accepted_later',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          teamId: TEAM.falcons,
          userId: ids['Accepted Later'],
          jersey: null,
          positions: [],
          teamName: 'Ridgeview Falcons'
        }),
        status: 'accepted',
        sent_at: new Date(Date.now() + 1000),
        expires_at: new Date(Date.now() + DAY),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    await db!
      .updateTable('memberships')
      .set({ is_player: true })
      .where('id', '=', row)
      .execute()
    expect(first.requestId).to.be.a('string')
    expect(await openAdds(db!, TEAM.falcons)).not.includes(
      ids['Accepted Later']
    )
  })

  it('keeps somebody already on the team in its chat and people list', async function () {
    await person('Team Adult', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Team Adult'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    const before = await audienceOf(
      db!,
      'teamMembers',
      TEAM.falcons,
      new Date()
    )
    expect(before.has(ids['Team Adult'])).equals(true)
    await add('roster', 'Team Adult')
    const after = await audienceOf(db!, 'teamMembers', TEAM.falcons, new Date())
    expect(after.has(ids['Team Adult'])).equals(true)
    // What is theirs stays held from the team.
    expect(await openAdds(db!, TEAM.falcons)).includes(ids['Team Adult'])
    const coach = { userId: ids.coach, isAdmin: false, scopes: [] }
    expect(await mayEditName(db!, ids.coach, ids['Team Adult'], coach)).equals(
      false
    )
  })

  it('keeps a rejection of a later approver in their History', async function () {
    await person('Later Teen', { login: true })
    await person('Later Parent', { login: true })
    const added = await add('roster', 'Later Teen')
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Later Parent'],
        related_user_id: ids['Later Teen'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    const token = 'tok_notice_later_parent_00000000000000'
    await db!
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: ids['Later Parent'],
        token_hash: hashToken(token),
        created_at: new Date(),
        expires_at: new Date(Date.now() + 365 * DAY)
      })
      .execute()
    await db!
      .deleteFrom('user_links')
      .where('user_id', '=', ids['Later Parent'])
      .execute()
    expect(await decide('Later Teen', added.requestId!, 'decline')).equals(
      'declined'
    )
    const teen = 'tok_notice_later_teen_00000000000000000'
    await db!
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: ids['Later Teen'],
        token_hash: hashToken(teen),
        created_at: new Date(),
        expires_at: new Date(Date.now() + 365 * DAY)
      })
      .execute()
    expect(
      (await inbox(teen, true)).items.map((item: any) => item.requestId)
    ).includes(added.requestId)
  })

  it('withdraws a pool guest named by a stored play with no pitch in it', async function () {
    await person('Walked Guest', { login: true })
    const gameId = await game()
    const added = await add('pool', 'Walked Guest', { gameId, side: 'home' })
    const eventId = makeId('event')
    await db!
      .insertInto('events')
      .values({
        id: eventId,
        gameId,
        startTime: now,
        battingTeamId: TEAM.falcons,
        gumbo: {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'intent_walk' },
          matchup: { batter: { id: gumbo['Walked Guest'] } }
        }
      })
      .execute()
    expect(await decide('Walked Guest', added.requestId!, 'decline')).equals(
      'declined'
    )
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).has.length(1)
  })

  it('reads no guardian of a held player on a profile the team opens', async function () {
    await heldWithParent(
      'Held Sibling',
      'Sibling Parent',
      'tok_notice_sibling_parent_00000000000'
    )
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Sibling Parent'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    const profile = await personProfile(
      db!,
      undefined,
      { userId: ids.coach, isAdmin: false, scopes: [] },
      { kind: 'team', id: TEAM.falcons },
      ids['Sibling Parent']
    )
    expect(profile.guardianOf).deep.equals([])
  })

  it('refuses a held player a role by every writer', async function () {
    await person('Held Staff', { login: true })
    await add('roster', 'Held Staff')
    const path = `/manage/team/${TEAM.falcons}/people/${ids['Held Staff']}/role`
    expect(
      (await call(TOKENS.coach, 'PUT', path, { role: 'admin' })).status
    ).equals(403)
    await db!
      .insertInto('user_emails')
      .values({
        id: makeId('userEmail'),
        user_id: ids['Held Staff'],
        email: 'held-staff@example.test'
      })
      .execute()
    const adults = await call(
      TOKENS.coach,
      'POST',
      `/teams/${TEAM.falcons}/adults`,
      {
        adults: [
          {
            firstName: 'Held',
            lastName: 'Staff',
            email: 'held-staff@example.test',
            externalId: {
              system: 'otherLeague',
              kind: 'member',
              id: 'held-staff'
            },
            staff: true
          }
        ]
      }
    )
    expect(adults.status).equals(200)
    expect(adults.body.results[0].rolesRefused).equals(true)
    expect(adults.body.counts.rolesRefused).equals(1)
    expect(
      await db!
        .selectFrom('scope_roles')
        .select('role')
        .where('user_id', '=', ids['Held Staff'])
        .execute()
    ).deep.equals([])
  })

  it('keeps the parents of a held player out, though the child was on the team', async function () {
    await person('Sat Child', { login: true })
    await person('Sat Parent', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Sat Child'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Sat Parent'],
        related_user_id: ids['Sat Child'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await add('roster', 'Sat Child')
    const members = await audienceOf(
      db!,
      'teamMembers',
      TEAM.falcons,
      new Date()
    )
    expect(members.has(ids['Sat Child'])).equals(true)
    expect(members.has(ids['Sat Parent'])).equals(false)
  })

  it('moves a hold onto the row an account merge keeps, and undoes the playing alone', async function () {
    await person('Merged Away', { login: true })
    await person('Kept Member', { login: true })
    const kept = makeId('membership')
    await db!
      .insertInto('memberships')
      .values({
        id: kept,
        user_id: ids['Kept Member'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false,
        jersey: '7'
      })
      .execute()
    const added = await add('roster', 'Merged Away')
    await closeInto(db!, ids['Merged Away'], ids['Kept Member'])
    const terms = (await request(added.requestId!)).terms as PlayerAddTerms
    expect(terms.membershipId).equals(kept)
    expect(terms.createdMembership).equals(undefined)
    expect(await openAdds(db!, TEAM.falcons)).includes(ids['Kept Member'])
    expect(await rejoinedSince(db!, terms)).equals(false)
    expect(await decide('Kept Member', added.requestId!, 'decline')).equals(
      'declined'
    )
    expect(await membership('Kept Member', TEAM.falcons)).to.include({
      is_player: false,
      jersey: '7'
    })
  })

  it('ends a hold on a later accept across an account merge', async function () {
    await person('Closed Once', { login: true })
    await person('Survived Once', { login: true })
    await add('roster', 'Closed Once')
    await closeInto(db!, ids['Closed Once'], ids['Survived Once'])
    expect(await openAdds(db!, TEAM.falcons)).includes(ids['Survived Once'])
    await db!
      .insertInto('group_requests')
      .values({
        id: 'grq_notice_accepted_merged',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          teamId: TEAM.falcons,
          userId: ids['Survived Once'],
          jersey: null,
          positions: [],
          teamName: 'Ridgeview Falcons'
        }),
        status: 'accepted',
        sent_at: new Date(Date.now() + 1000),
        expires_at: new Date(Date.now() + DAY),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    expect(await openAdds(db!, TEAM.falcons)).not.includes(ids['Survived Once'])
  })

  it('lets those the roster shows the family to read it by the route', async function () {
    await person('Moved Across', { login: true, teamId: TEAM.owls })
    await role(ids.coach, TEAM.owls, 'coach')
    await add('roster', 'Moved Across')
    const path = `/teams/${TEAM.falcons}/players/${ids['Moved Across']}/guardians`
    expect((await call(TOKENS.coach, 'GET', path)).status).equals(200)
    await db!
      .deleteFrom('scope_roles')
      .where('user_id', '=', ids.coach)
      .where('scope_id', '=', TEAM.owls)
      .execute()
    expect((await call(TOKENS.coach, 'GET', path)).status).equals(404)
  })

  it('keeps a held player among the fans of a team', async function () {
    await person('Fan Added', { login: true })
    await db!
      .insertInto('team_follows')
      .values({ user_id: ids['Fan Added'], team_id: TEAM.herons })
      .execute()
    const fans = async (): Promise<Set<string>> =>
      await audienceOf(db!, 'teamFans', TEAM.herons, new Date())
    expect((await fans()).has(ids['Fan Added'])).equals(true)
    const added = await add('roster', 'Fan Added')
    expect((await fans()).has(ids['Fan Added'])).equals(true)
    // Settled, a player of the Falcons is no fan.
    await db!
      .updateTable('group_requests')
      .set({ sent_at: new Date(0), expires_at: new Date(1) })
      .where('id', '=', added.requestId!)
      .execute()
    expect((await fans()).has(ids['Fan Added'])).equals(false)
  })

  it('gives a team its format back once a former pool guest plays for it', async function () {
    await person('Once Pool', { login: true })
    const gameId = await game()
    await add('pool', 'Once Pool', { gameId, side: 'home' })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Once Pool'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: true
      })
      .execute()
    await withFormat('full', async () => {
      const roster = await teamRoster(db!, undefined, TEAM.falcons, true)
      expect(
        roster.find(row => row.userId === ids['Once Pool'])?.shortName
      ).equals('Once Pool')
    })
  })

  it('holds one fan out of a team’s players, and no other', async function () {
    await person('Herons Fan', { login: true })
    await person('Herons Player', { login: true, teamId: TEAM.herons })
    await db!
      .insertInto('team_follows')
      .values(
        ['Herons Fan', 'Herons Player'].map(name => ({
          user_id: ids[name],
          team_id: TEAM.herons
        }))
      )
      .execute()
    await add('roster', 'Herons Fan', { teamId: TEAM.herons })
    const fans = await audienceOf(db!, 'teamFans', TEAM.herons, new Date())
    expect(fans.has(ids['Herons Fan'])).equals(true)
    expect(fans.has(ids['Herons Player'])).equals(false)
  })

  it('refuses a held player a role by the single-role route and by address', async function () {
    await person('Held Grant', { login: true })
    await add('roster', 'Held Grant')
    const held = ids['Held Grant']
    const coachRole = `/manage/team/${TEAM.falcons}/people/${held}/roles/coach`
    expect((await call(TOKENS.coach, 'PUT', coachRole)).status).equals(403)
    await db!
      .insertInto('user_emails')
      .values({
        id: makeId('userEmail'),
        user_id: held,
        email: 'held-grant@example.test',
        verified_at: new Date()
      })
      .execute()
    expect(
      (
        await call(
          TOKENS.coach,
          'POST',
          `/manage/team/${TEAM.falcons}/people`,
          {
            email: 'held-grant@example.test',
            flags: ['coach']
          }
        )
      ).status
    ).equals(403)
    expect(
      await db!
        .selectFrom('scope_roles')
        .select('role')
        .where('user_id', '=', held)
        .execute()
    ).deep.equals([])
  })

  it('ends an add when an account merge folds it into a settled player’s row', async function () {
    await person('Settled Falcon', { teamId: TEAM.falcons })
    await person('Added Duplicate', { login: true })
    const added = await add('roster', 'Added Duplicate')
    await closeInto(db!, ids['Settled Falcon'], ids['Added Duplicate'])
    expect((await request(added.requestId!)).status).equals('superseded')
    expect(await openAdds(db!, TEAM.falcons)).not.includes(
      ids['Added Duplicate']
    )
    expect(await membership('Added Duplicate', TEAM.falcons)).to.include({
      is_player: true
    })
  })

  it('keeps the later of two adds answerable when an account merge folds their rows', async function () {
    await person('Add One', { login: true })
    await person('Add Two', { login: true })
    const first = await add('roster', 'Add One')
    now = new Date(now.getTime() + 1000)
    const second = await add('roster', 'Add Two')
    await closeInto(db!, ids['Add Two'], ids['Add One'])
    const later = await request(second.requestId!)
    const earlier = await request(first.requestId!)
    expect(await rejoinedSince(db!, later.terms)).equals(false)
    expect(await supersededPlayerAdd(db!, later)).equals(false)
    expect(await supersededPlayerAdd(db!, earlier)).equals(true)
  })

  it('leaves a guardian request’s sides where its terms name them', async function () {
    await person('Asked Child', { login: true })
    await person('Asked Merged', { login: true })
    const id = 'grq_notice_guardian_side'
    await db!
      .insertInto('group_requests')
      .values({
        id,
        kind: 'guardian',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'guardian',
          playerUserId: ids['Asked Child'],
          guardian: { userId: ids.coach }
        }),
        status: 'pending',
        sent_at: new Date(),
        expires_at: new Date(Date.now() + DAY)
      })
      .execute()
    await db!
      .insertInto('group_request_sides')
      .values({
        request_id: id,
        scope_type: 'user',
        scope_id: ids['Asked Child']
      })
      .execute()
    await closeInto(db!, ids['Asked Child'], ids['Asked Merged'])
    expect(
      await db!
        .selectFrom('group_request_sides')
        .select('scope_id')
        .where('request_id', '=', id)
        .execute()
    ).deep.equals([{ scope_id: ids['Asked Child'] }])
  })

  it('answers a manager of both teams the whole name on the people list', async function () {
    await person('Moved Twice', { login: true, teamId: TEAM.owls })
    await role(ids.coach, TEAM.owls, 'coach')
    await add('roster', 'Moved Twice')
    const tree = {
      teams: [{ id: TEAM.falcons, name: 'Ridgeview Falcons' }],
      divisions: [],
      leagues: []
    }
    const read = async (userId?: string): Promise<any> =>
      (await peopleInScope(db!, tree, { isAdmin: false, userId })).find(
        each => each.userId === ids['Moved Twice']
      )
    expect((await read(ids.coach)).displayName).equals('Moved Twice')
    expect((await read(ids['Bears Coach'])).displayName).equals('Moved T')
    await db!
      .deleteFrom('scope_roles')
      .where('user_id', '=', ids.coach)
      .where('scope_id', '=', TEAM.owls)
      .execute()
  })

  it('takes neither hands nor a way back from an import', async function () {
    await person('Imported Held', { login: true })
    await add('roster', 'Imported Held')
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'user',
        entity_id: ids['Imported Held'],
        system: 'otherLeague',
        kind: 'player',
        external_id: 'imported-held'
      })
      .execute()
    const row = {
      firstName: 'Imported',
      lastName: 'Held',
      bats: 'left',
      throws: 'left',
      externalId: {
        system: 'otherLeague',
        kind: 'player',
        id: 'imported-held'
      }
    }
    const path = `/teams/${TEAM.falcons}/players`
    const held = await call(TOKENS.coach, 'POST', path, { players: [row] })
    expect(held.body.results[0].result).equals('unchanged')
    const hands = await db!
      .selectFrom('users')
      .select(['bats', 'throws'])
      .where('id', '=', ids['Imported Held'])
      .executeTakeFirstOrThrow()
    expect(hands.throws).not.equals('left')
    // Rejected, an import does not bring them back.
    const added = (
      await db!
        .selectFrom('group_requests')
        .select('id')
        .where('kind', '=', 'playerAdd')
        .where(sql<string>`terms->>'userId'`, '=', ids['Imported Held'])
        .executeTakeFirstOrThrow()
    ).id
    await decide('Imported Held', added, 'decline')
    const refused = await call(TOKENS.coach, 'POST', path, { players: [row] })
    expect(refused.body.results[0].result).equals('error')
    expect(await membership('Imported Held', TEAM.falcons)).equals(undefined)
  })

  it('never lets the sender answer their own add after their account merges', async function () {
    await person('Sent By', { login: true })
    await person('Sender Kept', { login: true })
    await role(ids['Sent By'], TEAM.bears, 'coach')
    await person('Sent Player', { teamId: TEAM.bears })
    await db!
      .updateTable('users')
      .set({ login_enabled: false })
      .where('id', '=', ids['Sent Player'])
      .execute()
    const added = await atomic(db!, async trx => {
      const terms: PlayerAddTerms = {
        kind: 'playerAdd',
        mode: 'roster',
        userId: ids['Sent Player'],
        teamId: TEAM.falcons,
        jersey: null,
        positions: [],
        teamName: 'Ridgeview Falcons'
      }
      return await recordPlayerAdd(
        trx,
        { userId: ids['Bears Coach'], isAdmin: false, scopes: [] },
        await applyPlayerAdd(trx, terms),
        'applied',
        clock
      )
    })
    await db!
      .updateTable('group_requests')
      .set({ sender_id: ids['Sent By'] })
      .where('id', '=', added!)
      .execute()
    await closeInto(db!, ids['Sent By'], ids['Sender Kept'])
    expect(
      await mayAnswerPlayerAdd(
        db!,
        { userId: ids['Sender Kept'], isAdmin: false, scopes: [] },
        await request(added!)
      )
    ).equals(false)
  })

  it('imports somebody who exists as any add: a notice, or a row that waits', async function () {
    const external = async (name: string, id: string): Promise<void> => {
      await db!
        .insertInto('external_ids')
        .values({
          id: makeId('externalId'),
          entity_type: 'user',
          entity_id: ids[name],
          system: 'otherLeague',
          kind: 'player',
          external_id: id
        })
        .execute()
    }
    const row = (id: string): object => ({
      firstName: 'Some',
      lastName: 'Body',
      bats: 'left',
      throws: 'left',
      externalId: { system: 'otherLeague', kind: 'player', id }
    })
    const path = `/teams/${TEAM.falcons}/players`
    // With a tie: on the team at once, held, and their side told.
    await person('Tied Import', { login: true, teamId: TEAM.owls })
    await external('Tied Import', 'tied-import')
    const tied = await call(TOKENS.coach, 'POST', path, {
      players: [row('tied-import')]
    })
    expect(tied.body.results[0].result).equals('joined')
    expect(await openAdds(db!, TEAM.falcons)).includes(ids['Tied Import'])
    // With none: nothing changes until their side says so.
    await db!
      .insertInto('teams')
      .values({ id: 'tem_noticeFar', name: 'Far Gulls' })
      .execute()
    await person('Far Import', { login: true, teamId: 'tem_noticeFar' })
    await external('Far Import', 'far-import')
    const far = await call(TOKENS.coach, 'POST', path, {
      players: [row('far-import')]
    })
    expect(far.body.results[0].result).equals('error')
    expect(far.body.results[0].error.message).includes('must accept')
    expect(await membership('Far Import', TEAM.falcons)).equals(undefined)
    expect(
      (
        await db!
          .selectFrom('users')
          .select('throws')
          .where('id', '=', ids['Far Import'])
          .executeTakeFirstOrThrow()
      ).throws
    ).not.equals('left')
  })

  it('takes no place on the team an add did not make, across an account merge', async function () {
    await person('Long Member', { login: true })
    await person('Added Copy', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Long Member'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false,
        jersey: '7'
      })
      .execute()
    const added = await add('roster', 'Added Copy')
    await closeInto(db!, ids['Long Member'], ids['Added Copy'])
    const terms = (await request(added.requestId!)).terms as PlayerAddTerms
    expect(terms.createdMembership).equals(undefined)
    expect(terms.previous).to.include({ jersey: '7' })
    expect(await decide('Added Copy', added.requestId!, 'decline')).equals(
      'declined'
    )
    expect(await membership('Added Copy', TEAM.falcons)).to.include({
      is_player: false,
      jersey: '7'
    })
  })

  it('keeps the older place when a later add on a duplicate folds into it', async function () {
    await person('Old Place', { login: true })
    await person('New Copy', { login: true })
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Old Place'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false,
        jersey: '4'
      })
      .execute()
    await add('roster', 'Old Place')
    now = new Date(now.getTime() + 1000)
    const later = await add('roster', 'New Copy')
    await closeInto(db!, ids['New Copy'], ids['Old Place'])
    expect(await decide('Old Place', later.requestId!, 'decline')).equals(
      'declined'
    )
    expect(await membership('Old Place', TEAM.falcons)).to.include({
      is_player: false,
      jersey: '4'
    })
  })

  it('withdraws the add’s games from somebody back as anything but a player', async function () {
    await person('Back Member', { login: true })
    const added = await add('roster', 'Back Member')
    const stored = await request(added.requestId!)
    const played = await game({
      startedAt: new Date(now.getTime() - 3_600_000)
    })
    await line(played, 'Back Member', TEAM.falcons)
    await db!
      .deleteFrom('memberships')
      .where('id', '=', (stored.terms as PlayerAddTerms).membershipId!)
      .execute()
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Back Member'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: false
      })
      .execute()
    expect(await rejoinedSince(db!, stored.terms as PlayerAddTerms)).equals(
      false
    )
    expect(await decide('Back Member', added.requestId!, 'decline')).equals(
      'declined'
    )
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', played)
        .execute()
    ).has.length(1)
    expect(await membership('Back Member', TEAM.falcons)).to.include({
      is_player: false
    })
  })

  it('finds a parent’s tie to their child across a merge of the parent', async function () {
    await person('Merged Parent', { login: true })
    await person('Kept Parent', { login: true })
    await db!
      .insertInto('teams')
      .values({ id: 'tem_noticeAway', name: 'Far Terns' })
      .execute()
    await person('Far Child', { teamId: 'tem_noticeAway' })
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Merged Parent'],
        related_user_id: ids['Far Child'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await closeInto(db!, ids['Merged Parent'], ids['Kept Parent'])
    await role(ids['Kept Parent'], TEAM.falcons, 'coach')
    await role(ids['Kept Parent'], TEAM.falcons, 'admin')
    expect(
      await hasTie(
        db!,
        { userId: ids['Kept Parent'], isAdmin: false, scopes: [] },
        TEAM.falcons,
        undefined,
        [ids['Far Child']]
      )
    ).equals(true)
  })

  it('withdraws a roster add from a game whose only play holds no pitch', async function () {
    await person('Walked Past', { login: true })
    const added = await add('roster', 'Walked Past')
    const gameId = await game()
    const setup = newSetup(
      {
        away: { id: TEAM.herons, name: 'Ridgeview Herons' },
        home: { id: TEAM.falcons, name: 'Ridgeview Falcons' }
      },
      {
        away: [],
        home: [
          {
            gumboId: gumbo['Walked Past'],
            shortName: 'Walked P'
          }
        ]
      },
      false
    )
    setup.sides.home.battingOrder = [gumbo['Walked Past']]
    await db!
      .updateTable('games')
      .set({
        currentPlay: JSON.stringify({
          about: { atBatIndex: 1 },
          teamStation: { version: 2, setupBefore: setup, actions: [] }
        })
      })
      .where('id', '=', gameId)
      .execute()
    await db!
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId,
        startTime: now,
        battingTeamId: TEAM.herons,
        gumbo: {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'intent_walk' }
        }
      })
      .execute()
    const lineup = async (): Promise<unknown> =>
      (
        await db!
          .selectFrom('games')
          .select('currentPlay')
          .where('id', '=', gameId)
          .executeTakeFirstOrThrow()
      ).currentPlay
    const before = await lineup()
    expect(await decide('Walked Past', added.requestId!, 'decline')).equals(
      'declined'
    )
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).has.length(1)
    // A game past reconciling keeps its lineup: the placeholder stands in it.
    expect(await lineup()).deep.equals(before)
  })

  it('tells a model a held player’s name as their own team has it', async function () {
    await db!
      .updateTable('teams')
      .set({ player_name_privacy: 'initials' })
      .where('id', '=', TEAM.owls)
      .execute()
    try {
      await person('Strict Person', { login: true, teamId: TEAM.owls })
      await add('roster', 'Strict Person')
      const names = await modelNames(db!, [TEAM.falcons])
      expect(names[String(gumbo['Strict Person'])]).not.includes('Strict')
    } finally {
      await db!
        .updateTable('teams')
        .set({ player_name_privacy: null })
        .where('id', '=', TEAM.owls)
        .execute()
    }
  })

  it('reads nothing more for an add nobody can answer any longer', async function () {
    // A coach of the player's own team, and of nothing else.
    await db!
      .insertInto('teams')
      .values({ id: 'tem_noticeClosed', name: 'Closed Kites' })
      .execute()
    await person('Kites Coach', { login: true })
    await role(ids['Kites Coach'], 'tem_noticeClosed', 'coach')
    let queries = 0
    const watched = db!.withPlugin({
      transformQuery: args => {
        queries += 1
        return args.node
      },
      transformResult: async args => await Promise.resolve(args.result)
    })
    const actor = { userId: ids['Kites Coach'], isAdmin: false, scopes: [] }
    await person('Closed Long Ago', {
      login: true,
      teamId: 'tem_noticeClosed'
    })
    await inbox_(watched, actor)
    const before = queries
    await db!
      .insertInto('group_requests')
      .values({
        id: 'grq_notice_closed',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          teamId: TEAM.falcons,
          userId: ids['Closed Long Ago'],
          jersey: null,
          positions: [],
          teamName: 'Ridgeview Falcons'
        }),
        status: 'applied',
        sent_at: new Date(0),
        expires_at: new Date(1),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    queries = 0
    await inbox_(watched, actor)
    expect(queries).equals(before)
  })

  it('ends a waiting ask when a known add of the same person lands', async function () {
    await person('Asked Twice', { login: true })
    const asked = await atomic(db!, async trx => {
      const terms: PlayerAddTerms = {
        kind: 'playerAdd',
        mode: 'roster',
        userId: ids['Asked Twice'],
        teamId: TEAM.falcons,
        jersey: '7',
        positions: [],
        teamName: 'Ridgeview Falcons'
      }
      const id = await recordPlayerAdd(
        trx,
        { userId: ids.coach, isAdmin: false, scopes: [] },
        terms,
        'pending',
        clock
      )
      await addByPolicy(
        trx,
        { userId: ids['Site Admin'], isAdmin: true, scopes: [] },
        { ...terms, jersey: '12' },
        clock
      )
      return id
    })
    expect((await request(asked!)).status).equals('superseded')
    expect(await membership('Asked Twice', TEAM.falcons)).to.include({
      is_player: true,
      jersey: '12'
    })
  })

  it('lapses an ask of somebody on the roster by the time it is accepted', async function () {
    await person('Asked Late', { login: true })
    const asked = await atomic(
      db!,
      async trx =>
        await recordPlayerAdd(
          trx,
          { userId: ids.coach, isAdmin: false, scopes: [] },
          {
            kind: 'playerAdd',
            mode: 'roster',
            userId: ids['Asked Late'],
            teamId: TEAM.falcons,
            jersey: '7',
            positions: [],
            teamName: 'Ridgeview Falcons'
          },
          'pending',
          clock
        )
    )
    await db!
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: ids['Asked Late'],
        team_id: TEAM.falcons,
        role: 'member',
        is_player: true,
        jersey: '12'
      })
      .execute()
    expect(await decide('Asked Late', asked!, 'accept')).equals('expired')
    expect(await membership('Asked Late', TEAM.falcons)).to.include({
      jersey: '12'
    })
  })

  it('answers a withdrawn guest with no account and no hands', async function () {
    await person('Hidden Guest', { login: true })
    const gameId = await game({
      startedAt: new Date(now.getTime() - 3_600_000),
      current: true
    })
    const added = await add('pool', 'Hidden Guest', { gameId, side: 'home' })
    await line(gameId, 'Hidden Guest', TEAM.falcons)
    await decide('Hidden Guest', added.requestId!, 'decline')
    const row = await db!
      .selectFrom('games')
      .selectAll()
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
    const [guest] = (await gameAvailability(db!, row, { roster: false }))
      .guestPlayers.home
    expect(guest.userId).not.equals(ids['Hidden Guest'])
    // Not made from the gumbo id: before the cutover that is the account.
    expect(guest.userId).not.equals(userIdOfGumbo(gumbo['Hidden Guest']))
    expect(
      (await gameAvailability(db!, row, { roster: false })).guestPlayers.home[0]
        .userId
    ).equals(guest.userId)
    expect(guest.bats).equals(null)
    expect(guest.throws).equals(null)
    expect(guest.gumboId).equals(gumbo['Hidden Guest'])
  })

  it('takes a pool guest out of a game with only a stored lineup change', async function () {
    await person('Setup Guest', { login: true })
    const gameId = await game()
    const added = await add('pool', 'Setup Guest', { gameId, side: 'home' })
    await db!
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId,
        startTime: now,
        battingTeamId: TEAM.herons,
        gumbo: {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'defensive_switch' }
        }
      })
      .execute()
    await decide('Setup Guest', added.requestId!, 'decline')
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).deep.equals([])
    expect(
      await db!
        .selectFrom('game_guest_details')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).deep.equals([])
  })

  it('clears what an add put on a row kept for a role', async function () {
    await person('Role Keeper', { login: true })
    await role(ids['Role Keeper'], TEAM.falcons, 'coach')
    const added = await add('roster', 'Role Keeper', {
      jersey: '12',
      positions: ['C']
    })
    await decide('Role Keeper', added.requestId!, 'decline')
    const row = await membership('Role Keeper', TEAM.falcons)
    expect(row).to.include({ is_player: false, jersey: null })
    expect(row.positions).deep.equals([])
  })

  it('lists a guarded child after a merge of the child, nearest first', async function () {
    await db!
      .insertInto('teams')
      .values({ id: 'tem_noticeGuardedFar', name: 'Far Plovers' })
      .execute()
    await person('Guarded Old', { teamId: 'tem_noticeGuardedFar' })
    await person('Guarded New', {})
    await person('Guarded Coach', { login: true })
    await role(ids['Guarded Coach'], TEAM.falcons, 'admin')
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Guarded Coach'],
        related_user_id: ids['Guarded Old'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await closeInto(db!, ids['Guarded Old'], ids['Guarded New'])
    const search = async (q: string): Promise<string[]> =>
      (
        await rosterCandidates(
          db!,
          { userId: ids['Guarded Coach'], isAdmin: false, scopes: [] },
          { teamId: TEAM.falcons, q, limit: 30 }
        )
      ).map(row => row.userId)
    expect(await search('')).includes(ids['Guarded New'])
    expect(await search('guarded')).includes(ids['Guarded New'])
    // A stranger, on a team the coach has no tie to, is found by no words:
    // typing his short names whole once found him, and no longer does.
    await db!
      .insertInto('teams')
      .values({ id: 'tem_noticeOutsiders', name: 'Far Terns' })
      .execute()
    await person('Bo Li', { teamId: 'tem_noticeOutsiders' })
    expect(await search('Bo Li')).not.includes(ids['Bo Li'])
    expect(await search('Bo')).not.includes(ids['Bo Li'])
  })

  it('names a family member who rejects as family, not a coach', async function () {
    await person('Family Child', {})
    await person('Family Aunt', { login: true })
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Family Aunt'],
        related_user_id: ids['Family Child'],
        kind: 'family',
        can_manage: true
      })
      .execute()
    const added = await add('roster', 'Family Child')
    await decide('Family Aunt', added.requestId!, 'decline')
    const event = await db!
      .selectFrom('notification_events')
      .select('metadata')
      .where('source_type', '=', 'playerAddRejected')
      .where(sql<string>`metadata->>'userId'`, '=', ids['Family Child'])
      .executeTakeFirstOrThrow()
    expect(event.metadata).to.include({ remover: 'guardian' })
  })

  it('lets an import bring back a player of its own with nobody to ask', async function () {
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'user',
        entity_id: await person('Own Import'),
        system: 'otherLeague',
        kind: 'player',
        external_id: 'own-import'
      })
      .execute()
    const posted = await call(
      TOKENS.coach,
      'POST',
      `/teams/${TEAM.falcons}/players`,
      {
        players: [
          {
            firstName: 'Own',
            lastName: 'Import',
            externalId: {
              system: 'otherLeague',
              kind: 'player',
              id: 'own-import'
            }
          }
        ]
      }
    )
    expect(posted.body.results[0].result).equals('joined')
    expect(await membership('Own Import', TEAM.falcons)).to.include({
      is_player: true
    })
  })

  it('refuses an import of somebody nobody answers for who is on the other side', async function () {
    await person('Guest Elsewhere')
    await db!
      .insertInto('external_ids')
      .values({
        id: makeId('externalId'),
        entity_type: 'user',
        entity_id: ids['Guest Elsewhere'],
        system: 'otherLeague',
        kind: 'player',
        external_id: 'guest-elsewhere'
      })
      .execute()
    const gameId = await game()
    await db!
      .updateTable('games')
      .set({
        guests: JSON.stringify({
          [TEAM.herons]: [gumbo['Guest Elsewhere']],
          [TEAM.falcons]: []
        })
      })
      .where('id', '=', gameId)
      .execute()
    const posted = await call(
      TOKENS.coach,
      'POST',
      `/teams/${TEAM.falcons}/players`,
      {
        players: [
          {
            firstName: 'Guest',
            lastName: 'Elsewhere',
            externalId: {
              system: 'otherLeague',
              kind: 'player',
              id: 'guest-elsewhere'
            }
          }
        ]
      }
    )
    expect(posted.body.results[0].result).equals('error')
    expect(await membership('Guest Elsewhere', TEAM.falcons)).equals(undefined)
  })

  it('opens a held player’s parent for a reader the roster shows them to', async function () {
    await person('Both Teams Kid', { login: true, teamId: TEAM.owls })
    await person('Both Teams Parent', { login: true })
    await db!
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: ids['Both Teams Parent'],
        related_user_id: ids['Both Teams Kid'],
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await add('roster', 'Both Teams Kid')
    await role(ids.coach, TEAM.owls, 'coach')
    const coach = { userId: ids.coach, isAdmin: false, scopes: [] }
    const open = async (): Promise<unknown> =>
      await personProfile(
        db!,
        undefined,
        coach,
        { kind: 'team', id: TEAM.falcons },
        ids['Both Teams Parent']
      )
    try {
      expect(await open()).to.be.an('object')
    } finally {
      await db!
        .deleteFrom('scope_roles')
        .where('user_id', '=', ids.coach)
        .where('scope_id', '=', TEAM.owls)
        .execute()
    }
    let refused: unknown
    try {
      await open()
    } catch (error) {
      refused = error
    }
    expect((refused as { status?: number })?.status).equals(404)
  })

  it('serializes a rejection with the next add of that person', async function () {
    await person('Reject Race', { login: true })
    const added = await add('roster', 'Reject Race')
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let acquired = (): void => undefined
    const taken = new Promise<void>(resolve => {
      acquired = resolve
    })
    const holding = atomic(db!, async trx => {
      await lockPlayerAdds(trx, ids['Reject Race'])
      acquired()
      await held
    })
    await taken
    let finished = false
    const rejected = decide('Reject Race', added.requestId!, 'decline').finally(
      () => {
        finished = true
      }
    )
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(finished).equals(false)
    release()
    await holding
    expect(await rejected).equals('declined')
  })

  it('opens no guardian request by a team holding them only by an open add', async function () {
    await person('Held Self Asked', { login: true })
    const added = await add('roster', 'Held Self Asked')
    const asked = {
      kind: 'guardian' as const,
      playerUserId: ids['Held Self Asked'],
      guardian: { userId: ids['Falcon Fan'] }
    }
    const ask = async (): Promise<number> =>
      (
        await call(TOKENS.falcon, 'POST', '/relationship-requests', {
          ...asked,
          idempotencyKey: makeId('invite')
        })
      ).status
    expect(await ask()).equals(404)
    // A site administrator may send any of them, as on the team's route.
    const fromAdmin = await call(
      TOKENS.admin,
      'POST',
      '/relationship-requests',
      {
        ...asked,
        guardian: { userId: ids['Site Admin'] },
        idempotencyKey: makeId('invite')
      }
    )
    expect(fromAdmin.status).equals(201)
    await db!
      .updateTable('group_requests')
      .set({ sent_at: new Date(0), expires_at: new Date(1) })
      .where('id', '=', added.requestId!)
      .execute()
    expect(await ask()).equals(201)
  })

  it('counts no stored lineup change as a game a rejected player played', async function () {
    await person('Named In A Change', { login: true })
    const added = await add('roster', 'Named In A Change')
    const gameId = await game()
    await db!
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId,
        startTime: now,
        battingTeamId: TEAM.falcons,
        gumbo: {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'defensive_switch' },
          matchup: { batter: { id: gumbo['Named In A Change'] } }
        }
      })
      .execute()
    // Placed by that change, in a game no pitch has been thrown in.
    const placed = newSetup(
      {
        away: { id: TEAM.herons, name: 'Lakeside Herons' },
        home: { id: TEAM.falcons, name: 'Ridgeview Falcons' }
      },
      {
        away: [],
        home: [
          {
            gumboId: gumbo['Named In A Change'],
            shortName: 'Named I'
          }
        ]
      },
      false
    )
    placed.sides.home.battingOrder = [gumbo['Named In A Change']]
    await db!
      .updateTable('games')
      .set({
        currentPlay: JSON.stringify({
          about: { atBatIndex: 1 },
          teamStation: { version: 2, setupBefore: placed, actions: [] }
        })
      })
      .where('id', '=', gameId)
      .execute()
    await decide('Named In A Change', added.requestId!, 'decline')
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).deep.equals([])
  })

  it('withdraws a game from somebody placed by a lineup change in the at-bat under way', async function () {
    await person('Placed Late', { login: true })
    const added = await add('roster', 'Placed Late')
    const gameId = await game()
    await db!
      .updateTable('games')
      .set({ status: 'inProgress' })
      .where('id', '=', gameId)
      .execute()
    const teams = {
      away: { id: TEAM.herons, name: 'Lakeside Herons' },
      home: { id: TEAM.falcons, name: 'Ridgeview Falcons' }
    }
    const before = newSetup(teams, { away: [], home: [] }, false)
    const after = newSetup(
      teams,
      {
        away: [],
        home: [{ gumboId: gumbo['Placed Late'], shortName: 'Placed L' }]
      },
      false
    )
    after.sides.home.battingOrder = [gumbo['Placed Late']]
    await db!
      .updateTable('games')
      .set({
        currentPlay: JSON.stringify({
          about: { atBatIndex: 0 },
          teamStation: {
            version: 2,
            setupBefore: before,
            actions: [{ type: 'lineup', kind: 'roster', setup: after }]
          }
        })
      })
      .where('id', '=', gameId)
      .execute()
    await decide('Placed Late', added.requestId!, 'decline')
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).has.length(1)
  })

  /** Nine for each side, with `name` fielding seventh for the hosts. */
  async function fullSetup(name: string): Promise<GameSetup> {
    const nine = async (
      side: string
    ): Promise<Array<{ gumboId: number; shortName: string }>> => {
      const fills = []
      for (let index = 0; index < 9; ++index) {
        const fill = `${name} ${side} ${index}`
        await person(fill)
        fills.push({ gumboId: gumbo[fill], shortName: `Fill ${index}` })
      }
      return fills
    }
    const hosts = await nine('Host')
    hosts[6] = { gumboId: gumbo[name], shortName: 'Held H' }
    return newSetup(
      {
        away: { id: TEAM.herons, name: 'Lakeside Herons' },
        home: { id: TEAM.falcons, name: 'Ridgeview Falcons' }
      },
      { away: await nine('Visitor'), home: hosts }
    )
  }

  it('withdraws a game under way from somebody who fielded and was replaced', async function () {
    await person('Fielded Then Left', { login: true })
    await person('Late Fill')
    const added = await add('roster', 'Fielded Then Left')
    const gameId = await game()
    await db!
      .updateTable('games')
      .set({
        status: 'inProgress',
        currentPlay: JSON.stringify({
          about: { atBatIndex: 0 },
          teamStation: {
            version: 2,
            setupBefore: await fullSetup('Fielded Then Left'),
            actions: [
              { type: 'pitch', call: 'B' },
              {
                type: 'lineup',
                kind: 'addPlayer',
                side: 'home',
                player: gumbo['Late Fill'],
                name: 'Late Fill'
              },
              {
                type: 'lineup',
                kind: 'substitute',
                side: 'home',
                player: gumbo['Late Fill'],
                replaces: gumbo['Fielded Then Left']
              }
            ]
          }
        })
      })
      .where('id', '=', gameId)
      .execute()
    await decide('Fielded Then Left', added.requestId!, 'decline')
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).has.length(1)
  })

  it('reads the stored setups of a game under way that no longer replays', async function () {
    await person('Past The Stop', { login: true })
    const added = await add('roster', 'Past The Stop')
    const gameId = await game()
    const teams = {
      away: { id: TEAM.herons, name: 'Lakeside Herons' },
      home: { id: TEAM.falcons, name: 'Ridgeview Falcons' }
    }
    await db!
      .updateTable('games')
      .set({
        status: 'inProgress',
        currentPlay: JSON.stringify({
          about: { atBatIndex: 0 },
          teamStation: {
            version: 2,
            setupBefore: newSetup(teams, { away: [], home: [] }, false),
            actions: [
              // Nobody is up, so the replay stops here.
              { type: 'pitch', call: 'B' },
              {
                type: 'lineup',
                kind: 'roster',
                setup: await fullSetup('Past The Stop')
              }
            ]
          }
        })
      })
      .where('id', '=', gameId)
      .execute()
    await decide('Past The Stop', added.requestId!, 'decline')
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).has.length(1)
    // Nobody joins a game that far gone.
    const refused = await guestGameOpen(
      db!,
      await db!
        .selectFrom('games')
        .selectAll()
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
    ).catch((error: unknown) => error)
    expect((refused as Error).message).equals(
      'Finish the current play before creating a player'
    )
  })

  it('answers a rejection from a game whose history no longer resolves', async function () {
    await person('Lost History', { login: true })
    const added = await add('roster', 'Lost History')
    const teams = {
      away: { id: TEAM.herons, name: 'Lakeside Herons' },
      home: { id: TEAM.falcons, name: 'Ridgeview Falcons' }
    }
    const setup = newSetup(
      teams,
      {
        away: [],
        home: [
          { gumboId: gumbo['Lost History'], shortName: 'Lost H' },
          { gumboId: 912345678, shortName: 'Nobody Now' }
        ]
      },
      false
    )
    setup.sides.home.battingOrder = [gumbo['Lost History']]
    const record = JSON.stringify({
      about: { atBatIndex: 0 },
      teamStation: { version: 2, setupBefore: setup, actions: [] }
    })
    const underWay = await game()
    const scheduled = await game()
    await db!
      .updateTable('games')
      .set({ currentPlay: record })
      .where('id', 'in', [underWay, scheduled])
      .execute()
    await db!
      .updateTable('games')
      .set({ status: 'inProgress' })
      .where('id', '=', underWay)
      .execute()
    expect(await decide('Lost History', added.requestId!, 'decline')).equals(
      'declined'
    )
    expect(
      await db!
        .selectFrom('game_withdrawn_players')
        .select('game_id')
        .where('game_id', 'in', [underWay, scheduled])
        .execute()
    ).deep.equals([{ game_id: underWay }])
  })

  it('expires a pending pool add once its player has played for the other team', async function () {
    await person('Crossed Over', { login: true })
    await db!
      .insertInto('group_requests')
      .values({
        id: 'inv_noticeCrossedOver',
        kind: 'playerAdd',
        sender_id: ids.coach,
        sender_scope_type: 'team',
        sender_scope_id: TEAM.falcons,
        terms: JSON.stringify({
          kind: 'playerAdd',
          mode: 'roster',
          userId: ids['Crossed Over'],
          teamId: TEAM.falcons,
          jersey: null,
          positions: [],
          teamName: 'Ridgeview Falcons'
        }),
        status: 'declined',
        sent_at: now,
        expires_at: new Date(now.getTime() + DAY),
        initiating_team_id: TEAM.falcons
      })
      .execute()
    const gameId = await game()
    const pending = await add('pool', 'Crossed Over', {
      gameId,
      side: 'home'
    })
    expect(pending.policy).equals('approval')
    await db!
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId,
        startTime: now,
        battingTeamId: TEAM.herons,
        gumbo: {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'single' },
          matchup: { batter: { id: gumbo['Crossed Over'] } }
        }
      })
      .execute()
    expect(await decide('Crossed Over', pending.requestId!, 'accept')).equals(
      'expired'
    )
    expect(
      await db!
        .selectFrom('game_guest_details')
        .select('user_id')
        .where('game_id', '=', gameId)
        .execute()
    ).deep.equals([])
  })
})
