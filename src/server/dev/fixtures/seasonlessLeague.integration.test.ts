import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { homeSeasons } from '../../../app/screens/homeSeasons'
import { divisionTabEntries } from '../../../app/screens/leagueDivisionRows'
import { leagueTeamRows } from '../../../app/screens/leagueTeamRows'
import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import { groupDetail } from '../../groups/publicSummary'
import { homeLists } from '../../home/homeLists'
import type { SpaceSettings } from '../../media/spacesHls'
import { refuseSeasonConflict } from '../../seasons/divisionConflict'
import { seasonPage } from '../../seasons/seasons'
import type { FixtureManifest, WorldContext } from './accounts'
import { refuseRealAddresses } from './baseline'
import { LAKESIDE_TEAMS, runSeasonlessLeague } from './seasonlessLeague'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_seasonless_league_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

/** No group here has a picture, so nothing is signed. */
const SPACE: SpaceSettings = {
  endpoint: '',
  region: '',
  bucket: '',
  accessKeyId: '',
  secretAccessKey: '',
  pathStyle: true
}

describe('seasonless-league world', function () {
  this.timeout(240000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const context = (nonce: string): WorldContext => ({
    db: the(),
    mailbox: MAILBOX,
    nonce
  })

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
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  /** A league's Divisions tab, as the League page builds it, by name. */
  async function divisionsTab(leagueId: string): Promise<string[]> {
    const seasons = await seasonPage(the(), SPACE, leagueId, {
      limit: 20,
      offset: 0
    })
    const detail = await groupDetail(
      the(),
      { kind: 'league', id: leagueId },
      SPACE
    )
    return divisionTabEntries(
      seasons.seasons,
      detail.children,
      detail.divisionTeams
    ).map(entry =>
      entry.kind === 'season'
        ? `${entry.season.name} (${entry.season.divisions.length})`
        : `${entry.division.name} [${entry.division.teams}]`
    )
  }

  async function expectWorld(manifest: FixtureManifest): Promise<void> {
    const { ids, nonce, accounts } = manifest
    const n = (name: string): string => `${name} ${nonce}`
    // Riverside LL: interleaved by start date, newest first, with team counts.
    expect(await divisionsTab(ids.riverside)).deep.equals([
      `${n('10U')} [1]`,
      'Spring 2027 (1)',
      `${n('Majors')} [0]`,
      `${n('Minors')} [1]`
    ])
    // Lakeside LL: 21 entries, one past a page, Clinic 01 the oldest.
    const lakeside = await divisionsTab(ids.lakeside)
    expect(lakeside).length(21)
    expect(lakeside[0]).equals('Winter 2027 (1)')
    expect(lakeside[5]).equals('Fall 2024 (1)')
    expect(lakeside[6]).equals('Spring 2024 (1)')
    expect(lakeside[7]).equals(`${n('Lakeside Clinic 14')} [0]`)
    expect(lakeside[20]).equals(`${n('Lakeside Clinic 01')} [0]`)
    expect(lakeside.filter(entry => entry.startsWith('Fall 2026'))).deep.equals(
      ['Fall 2026 (2)']
    )
    // Its teams, as the League page's Teams tab lists them.
    const teams = leagueTeamRows(
      await groupDetail(the(), { kind: 'league', id: ids.lakeside }, SPACE)
    )
    expect(teams.map(row => row.team.name)).deep.equals(
      LAKESIDE_TEAMS.map(made => n(made.name))
    )
    expect(
      teams.filter(row => !row.child).map(row => row.team.name)
    ).deep.equals([n('Lakeside Visitors')])
    // 12U takes Spring 2027's dates; the seasonless divisions keep their own.
    const twelve = await the()
      .selectFrom('divisions')
      .select(['season_id', 'starts_on', 'league_id'])
      .where('id', '=', ids.twelveU)
      .executeTakeFirstOrThrow()
    expect(twelve.season_id).equals(ids.spring2027)
    const seasonless = await the()
      .selectFrom('divisions')
      .select(['id', 'season_id', 'league_id'])
      .where('id', 'in', [ids.majors, ids.minors, ids.tenU])
      .execute()
    expect(seasonless.every(row => row.season_id == null)).equals(true)
    expect(seasonless.every(row => row.league_id === ids.riverside)).equals(
      true
    )
    const labor = await the()
      .selectFrom('divisions')
      .select(['league_id', 'season_id', 'name'])
      .where('id', '=', ids.laborDay)
      .executeTakeFirstOrThrow()
    expect(labor).deep.equals({
      league_id: null,
      season_id: null,
      name: n('Labor Day Classic')
    })
    // 10U joining Spring 2027 is refused, naming Owls and 12U.
    let refused: unknown
    try {
      await refuseSeasonConflict(the(), ids.tenU, ids.spring2027)
    } catch (error) {
      refused = error
    }
    expect(String((refused as Error | undefined)?.message)).equals(
      `${n('Owls')} already plays in ${n('12U')} this season`
    )
    // Tigers: Riverside LL's, in 12U and Minors.
    const tigers = await groupDetail(
      the(),
      { kind: 'team', id: ids.tigers },
      SPACE
    )
    expect(
      tigers.parents.filter(p => p.kind === 'league').map(p => p.id)
    ).deep.equals([ids.riverside])
    expect(
      [
        ...tigers.parents.filter(p => p.kind === 'division'),
        ...tigers.participatingDivisions
      ]
        .map(group => group.id)
        .filter((id, i, all) => all.indexOf(id) === i)
        .sort()
    ).deep.equals([ids.twelveU, ids.minors].sort())
    // Roles: the league's admin, Minors' only admin, 12U's and 10U's coach.
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_id', 'role'])
      .where(
        'user_id',
        'in',
        Object.values(accounts).map(account => account.userId)
      )
      .execute()
    const held = (role: string): string[] =>
      roles
        .filter(row => row.user_id === accounts[role].userId)
        .map(row => `${row.role} ${row.scope_id}`)
        .sort()
    expect(held('leagueAdmin')).deep.equals([`admin ${ids.riverside}`])
    expect(held('divisionAdmin')).deep.equals([`admin ${ids.minors}`])
    expect(held('divisionMember')).deep.equals(
      [`coach ${ids.twelveU}`, `coach ${ids.tenU}`].sort()
    )
    expect(held('homeUser')).deep.equals([])
    // Lakeside Reserves 1 has its own admin, so it can leave its league.
    expect(held('classicAdmin')).deep.equals(
      [`admin ${ids.laborDay}`, `admin ${ids.lakesideReserves1}`].sort()
    )
    // Home: six seasons in the divisions' order, the followed one left out.
    const home = await homeLists(the(), accounts.homeUser.userId, SPACE)
    expect(home.divisions).length(8)
    expect(
      homeSeasons(home.divisions as Parameters<typeof homeSeasons>[0]).map(
        season => `${season.name} ${season.divisions}`
      )
    ).deep.equals([
      'Fall 2026 2',
      'Spring 2026 1',
      'Fall 2025 1',
      'Spring 2025 1',
      'Fall 2024 1',
      'Spring 2024 1'
    ])
    // divisionAdmin's Home has no season: Minors has none.
    const admin = await homeLists(the(), accounts.divisionAdmin.userId, SPACE)
    expect(homeSeasons(admin.divisions)).deep.equals([])
  }

  it('seeds Riverside LL, Lakeside LL and their people, twice without a collision', async function () {
    const first = await runSeasonlessLeague(context('e5e5e5e5'))
    const second = await runSeasonlessLeague(context('f6f6f6f6'))
    expect(first.world).equals('seasonless-league')
    for (const manifest of [first, second]) await expectWorld(manifest)
    const users = (m: FixtureManifest): string[] =>
      Object.values(m.accounts).map(account => account.userId)
    expect(users(first).filter(id => users(second).includes(id))).deep.equals(
      []
    )
    await refuseRealAddresses(the(), MAILBOX)
  })
})
