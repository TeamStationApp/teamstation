import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import {
  advancedTotals,
  battingLines,
  pitchingLines,
  withAdvancedBatting,
  withAdvancedPitching
} from '../../stats'
import { statRows } from '../../stats/rows'
import type { FixtureManifest } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runStatsTables } from './statsTables'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_stats_tables_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the stats-tables world', function () {
  this.timeout(180000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const seeds: FixtureManifest[] = []
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    adminPool = new Pool({ connectionString: testDatabaseUrl })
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
    for (const nonce of ['statsa', 'statsb'])
      seeds.push(await runStatsTables({ db, mailbox: MAILBOX, nonce }))
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('returns its world, nonce, accounts and every id as a string', function () {
    for (const [index, seed] of seeds.entries()) {
      expect(seed.world).equals('stats-tables')
      expect(seed.nonce).equals(index === 0 ? 'statsa' : 'statsb')
      expect(Object.keys(seed.accounts).sort()).deep.equals([
        'reader',
        'scorer',
        'team',
        'viewer'
      ])
      for (const id of Object.values(seed.ids)) expect(id).a('string')
    }
  })

  it('gives Mookie his stored lines across three divisions, one of them empty', async function () {
    for (const seed of seeds) {
      const rows = await statRows(the(), { userIds: [seed.ids.playerId] })
      const divisions = new Set(rows.map(row => row.divisionId))
      for (const division of [
        'springDivision',
        'fallDivision',
        'summerDivision'
      ])
        expect(divisions.has(seed.ids[division]), division).equals(true)
      const summer = rows.filter(
        row => row.divisionId === seed.ids.summerDivision
      )
      expect(summer).has.length(1)
      expect(battingLines(summer)).deep.equals([])
      expect(pitchingLines(summer)).deep.equals([])
      const hawks = rows.filter(row => row.teamId === seed.ids.hawksSpring)
      expect(hawks).has.length(3)
      // Two of the Spring games share a start.
      expect(
        new Set(hawks.map(row => new Date(row.startAt!).getTime())).size
      ).equals(2)
      const teams = await the()
        .selectFrom('teams')
        .select(['id', 'name'])
        .where('id', 'in', [
          seed.ids.hawksSpring,
          seed.ids.hawksFall,
          seed.ids.ravens,
          seed.ids.owls
        ])
        .execute()
      expect(teams.map(team => team.name).sort()).deep.equals([
        'Hawks',
        'Hawks',
        'Owls',
        'Ravens'
      ])
    }
  })

  it('scores the nine-inning game into the replay division, left in progress', async function () {
    for (const seed of seeds) {
      const game = await the()
        .selectFrom('games')
        .select(['division_id', 'home_team_id', 'away_team_id', 'status'])
        .where('id', '=', seed.ids.nineInnings)
        .executeTakeFirstOrThrow()
      expect(game.division_id).equals(seed.ids.division)
      expect(game.home_team_id).equals(seed.ids.homeTeam)
      expect(game.away_team_id).equals(seed.ids.awayTeam)
      expect(game.status).not.equals('final')
      const events = await the()
        .selectFrom('events')
        .select(['atBatIndex'])
        .where('gameId', '=', seed.ids.nineInnings)
        .execute()
      // Every out of eight and a half innings, and the home run.
      expect(events.length).at.least(52)
      const lines = await statRows(the(), { gameId: seed.ids.nineInnings })
      expect(lines.length).at.least(18)
      const final = await statRows(the(), { gameId: seed.ids.boxScoreGame })
      expect(final.length).at.least(18)
      expect(seed.ids.coachTeam).equals(seed.ids.homeTeam)
    }
  })

  it('makes the reader an administrator who coaches the Valley Pines', async function () {
    for (const seed of seeds) {
      const reader = seed.accounts.reader
      const user = await the()
        .selectFrom('users')
        .select(['is_admin', 'login_enabled'])
        .where('id', '=', reader.userId)
        .executeTakeFirstOrThrow()
      expect(user).deep.equals({ is_admin: true, login_enabled: true })
      const roles = await the()
        .selectFrom('scope_roles')
        .select(['scope_type', 'scope_id', 'role'])
        .where('user_id', '=', reader.userId)
        .execute()
      expect(roles).deep.equals([
        { scope_type: 'team', scope_id: seed.ids.homeTeam, role: 'coach' }
      ])
    }
  })

  it('gives the Guardians their game, with each side in its first appearances’ order', async function () {
    for (const seed of seeds) {
      const rows = await statRows(the(), { gameId: seed.ids.expandedGame })
      const name = (line: { userId: string }): string => {
        const row = rows.find(one => one.userId === line.userId)!
        return `${row.firstName} ${row.lastName}`
      }
      const batting = battingLines(rows)
      // Plate appearances alone would lead each side with its second batter.
      expect(batting.map(name).slice(0, 2).sort()).deep.equals([
        'Jose Ramirez',
        'Salvador Perez'
      ])
      expect(
        [...batting].sort((a, b) => a.firstPa! - b.firstPa!).map(name)
      ).deep.equals([
        'Bobby Witt',
        'Steven Kwan',
        'Salvador Perez',
        'Jose Ramirez'
      ])
      const pitching = pitchingLines(rows)
      expect(pitching.map(name)).deep.equals([
        'Cole Ragans',
        'Tarik Skubal',
        'Casey Mize'
      ])
      expect(pitching.at(-1)!.outs).equals(0)
      expect(pitching.map(name)).not.includes('Steven Kwan')
      for (const key of ['hitter', 'pitcher', 'reliever', 'homePower'])
        expect(
          rows.find(row => row.userId === seed.ids[key])?.teamId,
          key
        ).equals(seed.ids.expandedTeam)
    }
  })

  it('offers the hitter a 2025 with a row and no line', async function () {
    for (const seed of seeds) {
      const rows = await statRows(the(), { userIds: [seed.ids.hitter] })
      const past = rows.filter(
        row => new Date(row.startAt!).getUTCFullYear() === 2025
      )
      expect(past).has.length(1)
      expect(past[0].teamId).equals(seed.ids.expandedTeam)
      expect(battingLines(past)).deep.equals([])
      expect(battingLines(rows)).has.length(1)
      expect(pitchingLines(rows)).deep.equals([])
    }
  })

  it('plays the Comets and the Otters a game with batters up in scoring position', async function () {
    for (const seed of seeds) {
      const { twoWay, rispGame, rispTeam, rispDivision } = seed.ids
      const rows = await statRows(the(), {
        gameId: rispGame,
        advanced: 'both'
      })
      const totals = advancedTotals(rows)
      const lineOf = <T extends { userId: string | null }>(lines: T[]): T =>
        lines.find(line => line.userId === twoWay)!
      const batting = lineOf(battingLines(rows))
      expect([batting.pa, batting.ab, batting.h, batting.bb]).deep.equals([
        2, 1, 1, 1
      ])
      const { advanced: hitting } = withAdvancedBatting(batting, totals)
      expect(hitting).deep.include({ qab: 2, ps: 7, hhb: 1, lob: 0 })
      expect(hitting!.risp).deep.include({
        pa: 2,
        ab: 1,
        h: 1,
        singles: 1,
        bb: 1,
        rbi: 1
      })
      const pitching = lineOf(pitchingLines(rows))
      expect([pitching.bf, pitching.outs, pitching.k]).deep.equals([11, 9, 9])
      const { advanced: throwing } = withAdvancedPitching(pitching, totals)
      expect(throwing).deep.include({
        cleanInnings: 2,
        shortInnings: 2,
        noWalkInnings: 3,
        leadoffOut: 2
      })
      expect(throwing!.risp).deep.include({
        pitches: 11,
        bfPitches: 11,
        bf: 4,
        ab: 4,
        h: 1,
        k: 3
      })
      const his = await statRows(the(), { userIds: [twoWay] })
      expect(his.map(row => [row.teamId, row.divisionId])).deep.equals([
        [rispTeam, rispDivision]
      ])
    }
  })

  it('makes the viewer a plain member of the Guardians', async function () {
    for (const seed of seeds) {
      const viewer = seed.accounts.viewer
      const memberships = await the()
        .selectFrom('memberships')
        .select(['team_id', 'role', 'is_player'])
        .where('user_id', '=', viewer.userId)
        .execute()
      expect(memberships).deep.equals([
        { team_id: seed.ids.expandedTeam, role: 'member', is_player: false }
      ])
      const user = await the()
        .selectFrom('users')
        .select('is_admin')
        .where('id', '=', viewer.userId)
        .executeTakeFirstOrThrow()
      expect(user.is_admin).equals(false)
    }
  })

  it('shares no person or team between two seeds, and writes only test addresses', async function () {
    const [a, b] = seeds
    const people = async (seed: FixtureManifest): Promise<Set<string>> => {
      const teams = await teamsOf(seed)
      const rows = await the()
        .selectFrom('memberships')
        .select('user_id')
        .where('team_id', 'in', [...teams])
        .execute()
      return new Set([
        ...rows.map(row => row.user_id),
        ...Object.values(seed.accounts).map(account => account.userId)
      ])
    }
    const teamsOf = async (seed: FixtureManifest): Promise<Set<string>> =>
      new Set(
        Object.entries(seed.ids)
          .filter(
            ([key]) =>
              key.endsWith('Team') ||
              key.endsWith('Opponent') ||
              ['hawksSpring', 'hawksFall', 'ravens', 'owls'].includes(key)
          )
          .map(([, id]) => id)
      )
    const [teamsA, teamsB] = [await teamsOf(a), await teamsOf(b)]
    expect(teamsA.size).equals(10)
    expect([...teamsA].filter(id => teamsB.has(id))).deep.equals([])
    const [peopleA, peopleB] = [await people(a), await people(b)]
    expect(peopleA.size).at.least(30)
    expect([...peopleA].filter(id => peopleB.has(id))).deep.equals([])
    expect(peopleA.has(a.ids.playerId)).equals(true)
    const emails = await refuseRealAddresses(the(), MAILBOX)
    expect(emails).includes(a.accounts.reader.email)
    expect(emails).includes(b.accounts.viewer.email)
  })
})
