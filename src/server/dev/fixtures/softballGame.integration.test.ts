import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { ipride } from '../../../test/softballRules'
import { type Database, makeDatabase } from '../../db/database'
import { resolvedGame } from '../../gameRules/loadGameRules'
import { mayScheduleIn, scheduleRights } from '../../schedule/scheduleGames'
import { gumboIdOf } from '../../users/insertUser'
import type { FixtureManifest } from './accounts'
import { makeNonce } from './accounts'
import { runSoftballGame, TEN_FIELDERS } from './softballGame'

/**
 * The softball rules' scoring specs (E6, E7) and the stats spec (E8) seed
 * `softball-game`: its shape is promised to both, so every part of it is
 * checked here, seeded into a database of its own.
 */

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_softball_game_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const GAMES = ['cVsC', 'cVsA', 'aVsB']
const DIVISIONS = ['divisionC', 'divisionA', 'divisionB']
const TEAMS = ['hostsC', 'visitorsC', 'visitorsA', 'bees']
const PEOPLE = ['scorekeeper', 'coach', 'reader', 'leagueAdmin']

describe('the softball-game world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let world: FixtureManifest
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
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    world = await runSoftballGame({
      db,
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('names every game, division, team and person, and the Hosts C leadoff', function () {
    const { ids, accounts } = world
    expect(world.world).equals('softball-game')
    for (const key of [
      ...GAMES,
      ...DIVISIONS,
      ...TEAMS,
      'league',
      'hostsLeadoff'
    ])
      expect(ids[key], key).a('string').and.not.equals('')
    expect(Object.keys(accounts).sort()).deep.equals([...PEOPLE].sort())
    for (const role of PEOPLE)
      expect(accounts[role].userId, role).a('string').and.not.equals('')
  })

  it('puts its three divisions in one term of an iPride league that asks at game start, two with their own limit', async function () {
    const { ids } = world
    const league = await the()
      .selectFrom('leagues')
      .select('game_rules')
      .where('id', '=', ids.league)
      .executeTakeFirstOrThrow()
    expect(league.game_rules).deep.equals({
      set: 'ipride',
      homeRunLimit: 1,
      betweenDivisions: 'choose'
    })
    const divisions = await the()
      .selectFrom('divisions')
      .select(['id', 'name', 'league_id', 'season_id', 'game_rules'])
      .where(
        'id',
        'in',
        DIVISIONS.map(key => ids[key])
      )
      .execute()
    const byId = new Map(divisions.map(row => [row.id, row]))
    expect(byId.get(ids.divisionC)?.game_rules).equals(null)
    expect(byId.get(ids.divisionA)?.game_rules).deep.equals({
      homeRunLimit: 5
    })
    expect(byId.get(ids.divisionB)?.game_rules).deep.equals({
      homeRunLimit: 3
    })
    const terms = new Set(divisions.map(row => row.season_id))
    expect(terms.size, 'one term').equals(1)
    for (const row of divisions) expect(row.league_id).equals(ids.league)
  })

  it('gives every team ten players with gumbo ids, a ten-fielder default lineup and its division', async function () {
    const { ids } = world
    const homes: Record<string, string> = {
      hostsC: ids.divisionC,
      visitorsC: ids.divisionC,
      visitorsA: ids.divisionA,
      bees: ids.divisionB
    }
    for (const key of TEAMS) {
      const players = await the()
        .selectFrom('memberships')
        .select(['user_id', 'jersey', 'positions'])
        .where('team_id', '=', ids[key])
        .where('is_player', '=', true)
        .orderBy('jersey')
        .execute()
      expect(players.length, `${key}'s players`).equals(10)
      const gumbos = ids[`${key}Gumbos`].split(',').map(Number)
      expect(gumbos.length, `${key}'s gumbo ids`).equals(10)
      for (const player of players)
        expect(gumbos, `${key}: ${player.user_id} has a gumbo id`).includes(
          await gumboIdOf(the(), player.user_id)
        )
      const team = await the()
        .selectFrom('teams')
        .select(['name', 'league_id', 'default_lineup'])
        .where('id', '=', ids[key])
        .executeTakeFirstOrThrow()
      expect(team.league_id).equals(ids.league)
      const lineup = (
        team.default_lineup as {
          lineup: {
            batters: Array<{ gumboId: number }>
            defense: Record<string, { gumboId: number }>
          }
        }
      ).lineup
      expect(lineup.batters.map(batter => batter.gumboId)).deep.equals(gumbos)
      // jsonb keeps its keys in its own order, so the ten are compared as a set.
      expect(Object.keys(lineup.defense).sort()).deep.equals(
        [...TEN_FIELDERS].sort()
      )
      expect(lineup.defense.P.gumboId, `${key}'s pitcher`).equals(gumbos[0])
      const listed = await the()
        .selectFrom('division_teams')
        .select('division_id')
        .where('team_id', '=', ids[key])
        .execute()
      expect(listed.map(row => row.division_id)).deep.equals([homes[key]])
    }
    const leadoff = await gumboIdOf(the(), ids.hostsLeadoff)
    expect(leadoff).equals(Number(ids.hostsCGumbos.split(',')[0]))
  })

  it('schedules three unscored games', async function () {
    const { ids } = world
    const games = await the()
      .selectFrom('games')
      .select([
        'id',
        'away_team_id',
        'home_team_id',
        'division_id',
        'status',
        'home_run_rule',
        'locked_at',
        'currentPlay'
      ])
      .where(
        'id',
        'in',
        GAMES.map(key => ids[key])
      )
      .execute()
    const byId = new Map(games.map(game => [game.id, game]))
    const sides: Record<string, [string, string, string]> = {
      cVsC: ['visitorsC', 'hostsC', 'divisionC'],
      cVsA: ['visitorsA', 'hostsC', 'divisionC'],
      aVsB: ['bees', 'visitorsA', 'divisionA']
    }
    for (const key of GAMES) {
      const game = byId.get(ids[key])
      const [away, home, division] = sides[key]
      expect(game, key).not.equals(undefined)
      expect(
        [game?.away_team_id, game?.home_team_id, game?.division_id],
        key
      ).deep.equals([ids[away], ids[home], ids[division]])
      expect(game?.status, key).equals('scheduled')
      expect(game?.locked_at, `${key} is unscored`).equals(null)
      expect(game?.currentPlay, `${key} is unscored`).equals(null)
      expect(game?.home_run_rule, `${key} is unanswered`).equals(null)
    }
  })

  it('resolves each game through its teams’ divisions, and asks between two', async function () {
    const { ids } = world
    for (const [key, home, away, pending] of [
      ['cVsC', 1, 1, []],
      ['cVsA', 1, 5, ['homeRuns']],
      ['aVsB', 5, 3, ['homeRuns']]
    ] as const) {
      const { rules, divisions } = await resolvedGame(the(), ids[key])
      expect(rules, key).deep.equals({
        rules: ipride({ homeRunLimit: home }),
        homeRunLimit: { home, away },
        pending,
        answer: null
      })
      if (key === 'cVsA')
        expect(divisions).deep.equals({
          home: ids.divisionC,
          away: ids.divisionA
        })
    }
  })

  it('gives each person their roles, and only the league admin the right to schedule', async function () {
    const { ids, accounts } = world
    const teamRoles = async (userId: string): Promise<string[]> =>
      (
        await the()
          .selectFrom('scope_roles')
          .select(['scope_id', 'role'])
          .where('user_id', '=', userId)
          .where('scope_type', '=', 'team')
          .execute()
      )
        .map(row => `${row.scope_id} ${row.role}`)
        .sort()
    expect(await teamRoles(accounts.scorekeeper.userId)).deep.equals(
      TEAMS.map(key => `${ids[key]} scorekeeper`).sort()
    )
    expect(await teamRoles(accounts.coach.userId)).deep.equals([
      `${ids.hostsC} coach`
    ])
    expect(await teamRoles(accounts.leagueAdmin.userId)).deep.equals(
      [`${ids.hostsC} scorekeeper`, `${ids.visitorsA} scorekeeper`].sort()
    )
    const leagueAdmin = await the()
      .selectFrom('scope_roles')
      .select(['scope_id', 'role'])
      .where('user_id', '=', accounts.leagueAdmin.userId)
      .where('scope_type', '=', 'league')
      .execute()
    expect(leagueAdmin).deep.equals([{ scope_id: ids.league, role: 'admin' }])
    const readerTeams = await the()
      .selectFrom('memberships')
      .select('team_id')
      .where('user_id', '=', accounts.reader.userId)
      .execute()
    expect(readerTeams.map(row => row.team_id)).deep.equals([ids.hostsC])
    const readerLeagues = await the()
      .selectFrom('league_members')
      .select('league_id')
      .where('user_id', '=', accounts.reader.userId)
      .execute()
    expect(readerLeagues.map(row => row.league_id)).deep.equals([ids.league])

    const schedules = async (role: string): Promise<boolean> => {
      const rights = await scheduleRights(the(), accounts[role].userId, false)
      return (
        mayScheduleIn(rights, ids.hostsC, ids.divisionC) ||
        mayScheduleIn(rights, ids.visitorsC, ids.divisionC)
      )
    }
    expect(await schedules('leagueAdmin'), 'leagueAdmin, ownRules').equals(true)
    expect(await schedules('scorekeeper'), 'scorekeeper, ownRules').equals(
      false
    )
    expect(await schedules('coach'), 'coach, ownRules').equals(false)
  })
})
