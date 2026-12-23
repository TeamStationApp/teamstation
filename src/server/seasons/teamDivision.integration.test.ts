import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import { type Database, makeDatabase } from '../db/database'
import { teamDivisionForGame } from './teamDivision'

/**
 * Demo League has one season, Demo Spring, of two divisions, Demo Majors and
 * Demo Minors. The Hawks play in Majors, the Owls in Minors and in the
 * league-less Demo Open, the Jays in Demo Fall, a division of a season of
 * its own, and once played in Minors.
 */
describe('a team’s division for a game', function () {
  this.timeout(120000)
  const name = `teamstation_team_division_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(testDatabaseUrlOf(name))
    await the()
      .insertInto('leagues')
      .values({ id: 'lea_td', name: 'Demo League' })
      .execute()
    await the()
      .insertInto('seasons')
      .values({
        id: 'szn_td_spring',
        league_id: 'lea_td',
        name: 'Demo Spring',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    const dates = {
      year: 2027,
      starts_on: '2027-03-01',
      ends_on: '2027-05-31',
      timezone: 'UTC'
    }
    await the()
      .insertInto('divisions')
      .values([
        {
          id: 'sea_td_majors',
          league_id: 'lea_td',
          season_id: 'szn_td_spring',
          name: 'Demo Majors',
          ...dates
        },
        {
          id: 'sea_td_minors',
          league_id: 'lea_td',
          season_id: 'szn_td_spring',
          name: 'Demo Minors',
          ...dates
        },
        // Its own season, which the default-season trigger makes.
        { id: 'sea_td_fall', league_id: 'lea_td', name: 'Demo Fall', ...dates },
        { id: 'sea_td_open', league_id: null, name: 'Demo Open', ...dates }
      ])
      .execute()
    await the()
      .insertInto('teams')
      .values([
        { id: 'tem_td_hawks', name: 'Demo Hawks' },
        { id: 'tem_td_owls', name: 'Demo Owls' },
        { id: 'tem_td_jays', name: 'Demo Jays' }
      ])
      .execute()
    await the()
      .insertInto('division_teams')
      .values([
        { division_id: 'sea_td_majors', team_id: 'tem_td_hawks' },
        { division_id: 'sea_td_minors', team_id: 'tem_td_owls' },
        { division_id: 'sea_td_open', team_id: 'tem_td_owls' },
        { division_id: 'sea_td_fall', team_id: 'tem_td_jays' },
        {
          division_id: 'sea_td_minors',
          team_id: 'tem_td_jays',
          active: false
        }
      ])
      .execute()
  })
  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('finds the team’s active division in the game’s season, whichever division the game is in', async function () {
    expect(
      await teamDivisionForGame(the(), 'sea_td_majors', 'tem_td_hawks')
    ).equals('sea_td_majors')
    // A game of Majors against a Minors team counts for Minors, for them.
    expect(
      await teamDivisionForGame(the(), 'sea_td_majors', 'tem_td_owls')
    ).equals('sea_td_minors')
    expect(
      await teamDivisionForGame(the(), 'sea_td_minors', 'tem_td_hawks')
    ).equals('sea_td_majors')
    // A season of its own: the game's division, when the team plays in it.
    expect(
      await teamDivisionForGame(the(), 'sea_td_fall', 'tem_td_jays')
    ).equals('sea_td_fall')
  })

  it('finds the game’s own division for a league-less one the team plays in', async function () {
    expect(
      await teamDivisionForGame(the(), 'sea_td_open', 'tem_td_owls')
    ).equals('sea_td_open')
  })

  it('finds none when the team plays in no division of the season, or in the league-less division, or there is none', async function () {
    // The Jays left Minors: inactive is not playing.
    expect(
      await teamDivisionForGame(the(), 'sea_td_majors', 'tem_td_jays')
    ).equals(null)
    expect(
      await teamDivisionForGame(the(), 'sea_td_fall', 'tem_td_hawks')
    ).equals(null)
    expect(
      await teamDivisionForGame(the(), 'sea_td_open', 'tem_td_hawks')
    ).equals(null)
    expect(
      await teamDivisionForGame(the(), 'sea_td_missing', 'tem_td_hawks')
    ).equals(null)
    expect(await teamDivisionForGame(the(), null, 'tem_td_hawks')).equals(null)
  })

  it('answers a crossover from its row: its away team’s division where it counts in both, else where it is filed', async function () {
    const between = (
      countsInBoth: boolean
    ): Parameters<typeof teamDivisionForGame>[3] => ({
      away_team_id: 'tem_td_jays',
      cross_division_id: 'sea_td_fall',
      counts_in_both: countsInBoth
    })
    const of = async (
      teamId: string,
      countsInBoth: boolean
    ): Promise<string | null> =>
      await teamDivisionForGame(
        the(),
        'sea_td_majors',
        teamId,
        between(countsInBoth)
      )
    expect(await of('tem_td_hawks', true)).equals('sea_td_majors')
    expect(await of('tem_td_jays', true)).equals('sea_td_fall')
    expect(await of('tem_td_hawks', false)).equals('sea_td_majors')
    expect(await of('tem_td_jays', false)).equals('sea_td_majors')
    // Without its row, as an import asks, the season's rule holds.
    expect(
      await teamDivisionForGame(the(), 'sea_td_majors', 'tem_td_jays')
    ).equals(null)
    // Another game's row changes nothing.
    expect(
      await teamDivisionForGame(the(), 'sea_td_majors', 'tem_td_owls', {
        away_team_id: 'tem_td_owls',
        cross_division_id: null,
        counts_in_both: false
      })
    ).equals('sea_td_minors')
  })
})
