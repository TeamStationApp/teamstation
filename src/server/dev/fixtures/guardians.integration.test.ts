import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import type { FixtureManifest } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runGuardians, stackSpace, VIDEO_SECONDS } from './guardians'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_guardians_${Date.now()}`

const ACCOUNTS = [
  'admin',
  'asker',
  'assistant',
  'ben',
  'declined',
  'first',
  'follower',
  'guardian',
  'invitee',
  'lapsed',
  'oneTeam',
  'scorekeeper',
  'teamCoach'
]

describe('the guardians world', function () {
  this.timeout(180000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  const seeds: FixtureManifest[] = []
  /** The stills each seed kept, by key. */
  const kept: Array<Map<string, number>> = []
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(admin, scratchName, migrations)
    db = makeDatabase(testDatabaseUrlOf(scratchName))
    for (const nonce of ['aa11bb22', 'cc33dd44']) {
      const stills = new Map<string, number>()
      kept.push(stills)
      seeds.push(
        await runGuardians(
          { db, mailbox: MAILBOX, nonce },
          {
            keepStill: async (key, body) => {
              stills.set(key, body.length)
            }
          }
        )
      )
    }
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, scratchName)
      await admin.end()
    }
  })

  const rolesOf = async (
    userId: string,
    scopeType: 'league' | 'division' | 'team',
    scopeId: string
  ): Promise<string[]> =>
    (
      await the()
        .selectFrom('scope_roles')
        .select('role')
        .where('user_id', '=', userId)
        .where('scope_type', '=', scopeType)
        .where('scope_id', '=', scopeId)
        .execute()
    )
      .map(row => row.role)
      .sort()

  it('makes every account the specs sign in as, on test addresses', function () {
    for (const seed of seeds) {
      expect(seed.world).equals('guardians')
      expect(Object.keys(seed.accounts).sort()).deep.equals(ACCOUNTS)
      for (const account of Object.values(seed.accounts)) {
        expect(account.email).matches(/^testmailbox\+guardians-/)
        expect(account.password).not.equals('')
      }
      expect(seed.accounts.teamCoach.displayName).equals('Ichiro')
    }
  })

  it("verifies every account's address, so one can be added by it at once", async function () {
    for (const seed of seeds) {
      const userIds = Object.values(seed.accounts).map(
        account => account.userId
      )
      const rows = await the()
        .selectFrom('user_emails')
        .select(['user_id', 'verified_at'])
        .where('user_id', 'in', userIds)
        .execute()
      expect(rows).has.length(userIds.length)
      expect(rows.every(row => row.verified_at != null)).equals(true)
    }
  })

  it('names every group with its nonce and keeps the legacy hierarchy', async function () {
    for (const { nonce, ids, accounts } of seeds) {
      const team = async (
        id: string
      ): Promise<{ name: string; league_id: string | null }> =>
        await the()
          .selectFrom('teams')
          .select(['name', 'league_id'])
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      expect(await team(ids.teamA)).deep.equals({
        name: `Demo Hawks ${nonce}`,
        league_id: ids.leagueA
      })
      expect((await team(ids.secondTeam)).name).equals(ids.secondTeamName)
      expect((await team(ids.rookies)).league_id).equals(null)
      expect(ids.teamAName).equals(`Demo Hawks ${nonce}`)
      const divisions = await the()
        .selectFrom('divisions')
        .select(['id', 'year', 'league_id'])
        .where('id', 'in', [ids.divisionA, ids.playoffs])
        .orderBy('year')
        .execute()
      expect(divisions).deep.equals([
        { id: ids.divisionA, year: 2026, league_id: ids.leagueA },
        { id: ids.playoffs, year: 2027, league_id: ids.leagueA }
      ])
      const competing = await the()
        .selectFrom('division_teams')
        .select(['division_id', 'team_id'])
        .where('team_id', 'in', [ids.teamA, ids.secondTeam])
        .orderBy('division_id')
        .execute()
      expect(
        competing.map(row => `${row.division_id}:${row.team_id}`).sort()
      ).deep.equals(
        [
          `${ids.divisionA}:${ids.teamA}`,
          `${ids.playoffs}:${ids.secondTeam}`
        ].sort()
      )
      const babe = accounts.admin.userId
      for (const [kind, id] of [
        ['league', ids.leagueA],
        ['division', ids.divisionA],
        ['team', ids.teamA],
        ['team', ids.secondTeam]
      ] as const)
        expect(await rolesOf(babe, kind, id), id).includes('admin')
      expect(
        await rolesOf(accounts.oneTeam.userId, 'team', ids.rookies)
      ).deep.equals(['admin'])
    }
  })

  it('gives the Hawks six players, their staff, a guardian and the roster’s other people', async function () {
    for (const { ids, accounts } of seeds) {
      const rows = await the()
        .selectFrom('memberships')
        .innerJoin('users', 'users.id', 'memberships.user_id')
        .select([
          'users.display_name as name',
          'memberships.is_player as player',
          'memberships.jersey as jersey',
          'memberships.positions as positions'
        ])
        .where('memberships.team_id', '=', ids.teamA)
        .execute()
      const players = rows
        .filter(row => row.player)
        .map(row => `${row.name} #${row.jersey} ${row.positions.join(' ')}`)
        .sort()
      expect(players).deep.equals([
        'Alfonso Soriano #7 SS 2B',
        'Ben Chapman #12 P 1B',
        'Cody Decker #23 C',
        'Drew Ellis #4 CF LF',
        'Elijah Dukes #15 3B',
        'Frank Thomas #31 RF'
      ])
      expect(
        rows
          .filter(row => !row.player)
          .map(row => row.name)
          .sort()
      ).deep.equals([
        'Gil Hodges',
        'Ichiro',
        'Ivan Rodriguez',
        'Jorge Posada',
        'Nick Punto',
        'Owen Miller'
      ])
      expect(
        await rolesOf(accounts.teamCoach.userId, 'team', ids.teamA)
      ).deep.equals(['coach'])
      expect(
        await rolesOf(accounts.assistant.userId, 'team', ids.teamA)
      ).deep.equals(['assistant'])
      expect(
        await rolesOf(accounts.scorekeeper.userId, 'team', ids.teamA)
      ).deep.equals(['scorekeeper'])
      expect(
        await rolesOf(ids.divisionCoach, 'division', ids.divisionA)
      ).deep.equals(['coach'])
      const link = await the()
        .selectFrom('user_links')
        .select(['user_id', 'kind', 'can_manage'])
        .where('related_user_id', '=', ids.alfonso)
        .executeTakeFirstOrThrow()
      expect(link).deep.equals({
        user_id: accounts.guardian.userId,
        kind: 'guardian',
        can_manage: true
      })
      const guardianTeams = await the()
        .selectFrom('memberships')
        .select('team_id')
        .where('user_id', '=', accounts.guardian.userId)
        .execute()
      expect(guardianTeams).deep.equals([])
      const comets = await the()
        .selectFrom('memberships')
        .select(['user_id', 'jersey', 'positions'])
        .where('team_id', '=', ids.secondTeam)
        .execute()
      expect(comets).deep.equals([
        { user_id: ids.alfonso, jersey: '9', positions: ['P'] }
      ])
      const follows = await the()
        .selectFrom('follows')
        .select('user_id')
        .where('group_id', '=', ids.teamA)
        .execute()
      expect(follows.map(row => row.user_id).sort()).deep.equals(
        [accounts.follower.userId, ids.felipe].sort()
      )
      const divisionMember = await the()
        .selectFrom('division_members')
        .select('division_id')
        .where('user_id', '=', ids.sandy)
        .executeTakeFirstOrThrow()
      expect(divisionMember.division_id).equals(ids.divisionA)
      const leagueMember = await the()
        .selectFrom('league_members')
        .select('league_id')
        .where('user_id', '=', ids.leo)
        .executeTakeFirstOrThrow()
      expect(leagueMember.league_id).equals(ids.leagueA)
      const logins = await the()
        .selectFrom('users')
        .select(['id', 'login_enabled', 'avatar_path'])
        .where('id', 'in', [ids.alfonso, ids.cody, accounts.ben.userId])
        .execute()
      const byId = new Map(logins.map(row => [row.id, row]))
      expect(byId.get(ids.cody)?.login_enabled).equals(false)
      expect(byId.get(accounts.ben.userId)?.login_enabled).equals(true)
      expect(byId.get(ids.alfonso)?.avatar_path).not.equals(null)
      const gumbo = await the()
        .selectFrom('gumbo_ids')
        .select('gumbo_id')
        .where('user_id', '=', ids.alfonso)
        .executeTakeFirstOrThrow()
      expect(String(gumbo.gumbo_id)).equals(ids.alfonsoGumbo)
    }
  })

  it('has two finals with ready videos and credited plays, a Comets game, and kept stills', async function () {
    for (const [at, { ids }] of seeds.entries()) {
      const games = await the()
        .selectFrom('games')
        .select([
          'id',
          'status',
          'division_id',
          'home_score',
          'away_score',
          'linescore'
        ])
        .where('id', 'in', [ids.game1, ids.game2, ids.cometsGame])
        .execute()
      const byId = new Map(games.map(row => [row.id, row]))
      expect(byId.get(ids.game1)).deep.include({
        status: 'final',
        division_id: ids.divisionA,
        home_score: 6,
        away_score: 3
      })
      expect(byId.get(ids.game1)?.linescore).not.equals(null)
      expect(byId.get(ids.game2)).deep.include({ home_score: 2, away_score: 5 })
      expect(byId.get(ids.cometsGame)?.division_id).equals(ids.playoffs)
      const videos = await the()
        .selectFrom('videos')
        .select(['id', 'game_id', 'status', 'duration_sec'])
        .where('id', 'in', [ids.video1, ids.video2])
        .execute()
      expect(
        videos
          .map(row => `${row.game_id}:${row.status}:${row.duration_sec}`)
          .sort()
      ).deep.equals(
        [
          `${ids.game1}:ready:${VIDEO_SECONDS}`,
          `${ids.game2}:ready:${VIDEO_SECONDS}`
        ].sort()
      )
      const events = await the()
        .selectFrom('events')
        .select(['gameId'])
        .where('gameId', 'in', [ids.game1, ids.game2])
        .execute()
      expect(events.filter(row => row.gameId === ids.game1)).has.length(4)
      expect(events.filter(row => row.gameId === ids.game2)).has.length(2)
      // A poster and one still per play moment of each video.
      expect(Number(ids.stillsKept)).equals(8)
      const keys = [...kept[at].keys()]
      expect(keys).has.length(8)
      expect(keys.filter(key => key.includes(ids.video1))).has.length(5)
      expect(keys.every(key => /\/stills\/\d+\.jpg$/.test(key))).equals(true)
      expect([...kept[at].values()].every(size => size > 0)).equals(true)
    }
  })

  it('leaves Jorge three declines from more than a week ago, by those with a say', async function () {
    for (const { ids, accounts } of seeds) {
      const rows = await the()
        .selectFrom('group_requests')
        .select(['status', 'resolved_at', 'resolved_by', 'sender_scope_type'])
        .where('sender_id', '=', accounts.lapsed.userId)
        .where('kind', '=', 'guardian')
        .execute()
      expect(rows).has.length(3)
      const week = 7 * 24 * 3600 * 1000
      for (const row of rows) {
        expect(row.status).equals('declined')
        expect(row.sender_scope_type).equals(null)
        expect(Date.now() - new Date(row.resolved_at!).getTime()).greaterThan(
          week
        )
      }
      expect(rows.map(row => String(row.resolved_by)).sort()).deep.equals(
        [
          accounts.guardian.userId,
          accounts.teamCoach.userId,
          accounts.teamCoach.userId
        ].sort()
      )
      expect(ids.frank).not.equals(undefined)
    }
  })

  it('keeps no still when it is given nowhere to keep one', async function () {
    // `null` is a stack with no Space; the stack's own keeper is left out
    // here, since a developer's server config may name a Space that is down.
    const seed = await runGuardians(
      { db: the(), mailbox: MAILBOX, nonce: 'ee55ff66' },
      { keepStill: null }
    )
    seeds.push(seed)
    expect(seed.ids.stillsKept).equals('0')
  })

  it('shares no person or group between seeds, and holds only test addresses', async function () {
    const [first, second] = seeds
    const people = (seed: FixtureManifest): string[] => [
      ...Object.values(seed.accounts).map(account => account.userId),
      ...[
        'alfonso',
        'cody',
        'drew',
        'elijah',
        'frank',
        'sandy',
        'leo',
        'felipe',
        'divisionCoach',
        'leagueBAdmin'
      ].map(key => seed.ids[key])
    ]
    const groups = (seed: FixtureManifest): string[] =>
      [
        'leagueA',
        'leagueB',
        'divisionA',
        'playoffs',
        'divisionB',
        'standaloneDivision',
        'teamA',
        'teamB',
        'standaloneTeam',
        'secondTeam',
        'rookies',
        'game1',
        'game2',
        'cometsGame',
        'video1',
        'video2'
      ].map(key => seed.ids[key])
    for (const pick of [people, groups]) {
      const ours = pick(first)
      expect(ours.every(id => typeof id === 'string' && id !== '')).equals(true)
      expect(new Set(ours).size).equals(ours.length)
      expect(pick(second).filter(id => ours.includes(id))).deep.equals([])
    }
    expect(await refuseRealAddresses(the(), MAILBOX)).to.be.an('array')
  })
})

describe("the guardians world's Space", function () {
  const keys = { accessKeyId: 'key', secretAccessKey: 'secret' }
  const none = {
    endpoint: 'https://sfo3.digitaloceanspaces.com',
    region: 'sfo3',
    bucket: 'media-bucket',
    accessKeyId: '',
    secretAccessKey: ''
  }
  let dir = ''
  const config = (name: string, text: string): string => {
    const file = join(dir, name)
    writeFileSync(file, text)
    return file
  }

  before(function () {
    dir = mkdtempSync(join(tmpdir(), 'guardians-space-'))
  })

  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  it("is this process's own Space when its config has keys", async function () {
    const configured = { ...none, bucket: 'own', ...keys }
    expect(await stackSpace(configured, join(dir, 'missing.json'))).deep.equals(
      configured
    )
  })

  it("is the checkout's Space when this process's config has none", async function () {
    const file = config(
      'stack.json',
      JSON.stringify({
        databaseUrl: 'postgres://elsewhere/db',
        space: { bucket: 'stack-bucket', ...keys }
      })
    )
    const space = await stackSpace(none, file)
    expect(space?.bucket).equals('stack-bucket')
    expect(space?.accessKeyId).equals('key')
    expect(space?.endpoint).equals(none.endpoint)
  })

  it('is null without a Space anywhere', async function () {
    expect(await stackSpace(none, join(dir, 'missing.json'))).equals(null)
    expect(await stackSpace(none, config('broken.json', '{'))).equals(null)
    expect(
      await stackSpace(none, config('plain.json', JSON.stringify({})))
    ).equals(null)
    expect(
      await stackSpace(
        none,
        config('keyless.json', JSON.stringify({ space: { bucket: 'b' } }))
      )
    ).equals(null)
  })
})
