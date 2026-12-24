import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { type DatabaseError, Pool } from 'pg'

import { userIdOfGumbo } from '../../common/userId'
import { migrateDown, migrateUp } from '../runner'
import { type SchemaSnapshot, schemaSnapshot } from '../schemaSnapshot'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration159SeasonDraftsAssessments as migration } from './159seasonDraftsAssessments'
import { migrations as all } from './index'

const at = all.findIndex(m => m.name === migration.name)
const through158 = all.slice(0, at)
const through159 = all.slice(0, at + 1)

/** Its divisions are in a season, in none, and gone to another league. */
const A = 'lea_159_a'
const B = 'lea_159_b'
/** Seasons and no draft: an assessment's day chooses. */
const C = 'lea_159_c'
/** No season: one with a division, one without. */
const D = 'lea_159_d'
const E = 'lea_159_e'
const [mookie, aaron, juan, ada] = [
  userIdOfGumbo(901591),
  userIdOfGumbo(901592),
  userIdOfGumbo(901593),
  userIdOfGumbo(901594)
]

interface Season {
  id: string
  leagueId: string
  name: string
  startsOn: string
  endsOn: string
  timezone: string
}

describe('159: drafts and assessments belong to a season', function () {
  this.timeout(120000)
  const name = `teamstation_season_drafts_159_${process.pid}_${Date.now()}`
  let admin: Pool
  let pool: Pool
  let schema158: SchemaSnapshot
  let schema159: SchemaSnapshot

  const run = async (text: string, values: unknown[] = []): Promise<void> => {
    await pool.query(text, values)
  }
  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await pool.query(text, values)).rows as T[]
  const refusal = async (text: string): Promise<DatabaseError> => {
    try {
      await pool.query(text)
    } catch (error) {
      return error as DatabaseError
    }
    throw new Error(`Not refused: ${text}`)
  }
  const division = async (
    id: string,
    leagueId: string,
    divisionName: string,
    extra: { term?: string; seasonId?: string; timezone?: string } = {}
  ): Promise<void> => {
    await run(
      `insert into divisions
        (id, league_id, name, term, year, starts_on, ends_on, timezone, season_id)
        values ($1, $2, $3, $4, 2027, '2027-03-01', '2027-05-31', $5, $6)`,
      [
        id,
        leagueId,
        divisionName,
        extra.term ?? null,
        extra.timezone ?? 'UTC',
        extra.seasonId ?? null
      ]
    )
  }
  const season = async (
    id: string,
    leagueId: string,
    startsOn: string,
    endsOn: string
  ): Promise<void> => {
    await run(
      `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
        values ($1, $2, $1, $3, $4, 'UTC')`,
      [id, leagueId, startsOn, endsOn]
    )
  }
  const draft = async (
    id: string,
    leagueId: string,
    divisionId: string,
    createdAt: string,
    players: string[] = []
  ): Promise<void> => {
    await run(
      `insert into league_drafts (id, league_id, division_id, name, created_at)
        values ($1, $2, $3, $1, $4)`,
      [id, leagueId, divisionId, createdAt]
    )
    await run(
      `insert into draft_teams (draft_id, team_id, position)
        values ($1, 'tem_159', 0)`,
      [id]
    )
    for (const player of players)
      await run(
        'insert into draft_players (draft_id, user_id) values ($1, $2)',
        [id, player]
      )
  }
  const assessment = async (
    id: string,
    leagueId: string,
    createdAt: string,
    players: string[] = []
  ): Promise<void> => {
    await run(
      `insert into league_assessments (id, league_id, name, created_at)
        values ($1, $2, $1, $3)`,
      [id, leagueId, createdAt]
    )
    for (const player of players)
      await run(
        'insert into assessment_players (assessment_id, user_id) values ($1, $2)',
        [id, player]
      )
  }
  const pick = async (
    draftId: string,
    id: string,
    playerId: string,
    turn: number,
    createdAt: string,
    undone = false
  ): Promise<void> => {
    await run(
      `insert into draft_picks (draft_id, id, player_id, team_id, turn,
          actor_id, proxy, created_at, undone_by, undone_at)
        values ($1, $2, $3, 'tem_159', $4, $5, false, $6::timestamptz, $7,
          case when $7::text is null then null else $6::timestamptz end)`,
      [draftId, id, playerId, turn, ada, createdAt, undone ? ada : null]
    )
  }
  /** The season a draft or an assessment is in. */
  const seasonOf = async (
    table: 'league_drafts' | 'league_assessments',
    id: string
  ): Promise<Season> =>
    (
      await rows<Season>(
        `select s.id, s.league_id as "leagueId", s.name, s.timezone,
          to_char(s.starts_on, 'YYYY-MM-DD') as "startsOn",
          to_char(s.ends_on, 'YYYY-MM-DD') as "endsOn"
        from ${table} t join seasons s on s.id = t.season_id where t.id = $1`,
        [id]
      )
    )[0]
  const divisionSeason = async (id: string): Promise<string | null> =>
    (
      await rows<{ season_id: string | null }>(
        'select season_id from divisions where id = $1',
        [id]
      )
    )[0].season_id
  const enrolled = async (seasonId: string): Promise<string[]> =>
    (
      await rows<{ user_id: string }>(
        'select user_id from season_players where season_id = $1',
        [seasonId]
      )
    )
      .map(row => row.user_id)
      .sort()

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, through158)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    schema158 = await schemaSnapshot(pool)
    await run(
      `insert into leagues (id, name, created_at, updated_at)
        select id, id, now(), now() from unnest($1::text[]) id`,
      [[A, B, C, D, E]]
    )
    await run(
      `insert into users (id, display_name, login_enabled, created_at, updated_at)
        values ($1, 'Mookie Betts', false, now(), now()),
          ($2, 'Aaron Judge', false, now(), now()),
          ($3, 'Juan Soto', false, now(), now()),
          ($4, 'Ada Admin', false, now(), now())`,
      [mookie, aaron, juan, ada]
    )
    await run('update users set merged_into = $2 where id = $1', [aaron, juan])
    await run(
      `insert into teams (id, name, created_at, updated_at)
        values ('tem_159', 'Hawks', now(), now())`
    )

    await season('szn_159_spring', A, '2027-03-01', '2027-05-31')
    await division('sea_159_in', A, 'Majors', { seasonId: 'szn_159_spring' })
    await division('sea_159_term', A, 'Minors', { term: 'Fall' })
    await division('sea_159_bare', A, '10U')
    await division('sea_159_two', A, '12U')
    await division('sea_159_left', B, 'Travel')
    await draft('dft_in', A, 'sea_159_in', '2027-02-10T00:00:00Z', [mookie])
    await draft('dft_term', A, 'sea_159_term', '2027-02-01T00:00:00Z', [mookie])
    await draft('dft_bare', A, 'sea_159_bare', '2027-02-02T00:00:00Z')
    await draft('dft_left', A, 'sea_159_left', '2027-02-03T00:00:00Z', [ada])
    for (const [id, day] of [
      ['dft_two_a', '04'],
      ['dft_two_b', '05']
    ])
      await draft(id, A, 'sea_159_two', `2027-02-${day}T00:00:00Z`, [
        mookie,
        aaron,
        juan,
        ada
      ])

    // Imported by two drafts of different seasons: the earlier decides.
    await assessment('ase_import', A, '2027-04-01T00:00:00Z', [juan])
    for (const id of ['dft_in', 'dft_term'])
      await run(
        `insert into draft_player_sources (draft_id, user_id, assessment_id)
          values ($1, $2, 'ase_import')`,
        [id, mookie]
      )
    await season('szn_159_c_spring', C, '2027-03-01', '2027-05-31')
    await season('szn_159_c_fall', C, '2027-09-01', '2027-11-30')
    await assessment('ase_day', C, '2027-04-10T12:00:00Z')
    await assessment('ase_next', C, '2027-07-01T12:00:00Z')
    await assessment('ase_last', C, '2028-01-01T12:00:00Z')
    await division('sea_159_d', D, 'Majors', {
      timezone: 'America/Los_Angeles'
    })
    // Still 2026 where the league plays.
    await assessment('ase_zone', D, '2027-01-01T03:00:00Z')
    await assessment('ase_utc', E, '2027-01-01T03:00:00Z')
    await assessment('ase_same', E, '2027-06-01T03:00:00Z')

    // Mookie is picked twice, Aaron and Juan are one person, and Ada's pick
    // was undone.
    await pick('dft_two_a', 'pck_1', mookie, 1, '2027-02-06T01:00:00Z')
    await pick('dft_two_b', 'pck_1', mookie, 1, '2027-02-06T02:00:00Z')
    await pick('dft_two_b', 'pck_2', juan, 2, '2027-02-06T03:00:00Z')
    await pick('dft_two_a', 'pck_2', aaron, 2, '2027-02-06T04:00:00Z')
    await pick('dft_two_a', 'pck_3', ada, 3, '2027-02-06T05:00:00Z', true)

    expect((await migrateUp(pool, through159)).applied).deep.equals([
      migration.name
    ])
    schema159 = await schemaSnapshot(pool)
  })
  after(async () => {
    await pool?.end()
    await dropScratchDatabase(admin, name)
    await admin.end()
  })

  it('puts a draft in its division’s season', async () => {
    expect((await seasonOf('league_drafts', 'dft_in')).id).equals(
      'szn_159_spring'
    )
  })

  it('makes a season for a seasonless division, named by its term or its name', async () => {
    for (const [id, divisionId, named] of [
      ['dft_term', 'sea_159_term', 'Fall 2027'],
      ['dft_bare', 'sea_159_bare', '10U 2027']
    ]) {
      const made = await seasonOf('league_drafts', id)
      expect(made).deep.equals({
        id: made.id,
        leagueId: A,
        name: named,
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC'
      })
      expect(made.id).match(/^szn_[0-9a-f]{16}$/)
      expect(await divisionSeason(divisionId)).equals(made.id)
    }
  })

  it('shares a new season between the drafts of one division', async () => {
    const first = await seasonOf('league_drafts', 'dft_two_a')
    expect(await seasonOf('league_drafts', 'dft_two_b')).deep.equals(first)
    expect(first.name).equals('12U 2027')
  })

  it('makes a season in the draft’s league when its division has left', async () => {
    const made = await seasonOf('league_drafts', 'dft_left')
    expect(made).deep.include({ leagueId: A, name: 'Travel 2027' })
    expect(await divisionSeason('sea_159_left')).equals(null)
  })

  it('puts an assessment in the season of the earliest draft that imported it', async () => {
    const term = await seasonOf('league_drafts', 'dft_term')
    expect(await seasonOf('league_assessments', 'ase_import')).deep.equals(term)
    // The later draft, of another season, still reads it.
    expect(
      await rows(
        `select draft_id from draft_player_sources
          where assessment_id = 'ase_import' order by draft_id`
      )
    ).deep.equals([{ draft_id: 'dft_in' }, { draft_id: 'dft_term' }])
  })

  it('puts any other in the season of its day, the next, or the last', async () => {
    for (const [id, expected] of [
      ['ase_day', 'szn_159_c_spring'],
      ['ase_next', 'szn_159_c_fall'],
      ['ase_last', 'szn_159_c_fall']
    ])
      expect((await seasonOf('league_assessments', id)).id, id).equals(expected)
  })

  it('makes a calendar year’s season for a league with none', async () => {
    const zoned = await seasonOf('league_assessments', 'ase_zone')
    expect(zoned).deep.equals({
      id: zoned.id,
      leagueId: D,
      name: '2026 Season',
      startsOn: '2026-01-01',
      endsOn: '2026-12-31',
      timezone: 'America/Los_Angeles'
    })
    const utc = await seasonOf('league_assessments', 'ase_utc')
    expect(utc).deep.include({
      leagueId: E,
      name: '2027 Season',
      timezone: 'UTC'
    })
    expect(await seasonOf('league_assessments', 'ase_same')).deep.equals(utc)
  })

  it('adds everybody in an assessment or a draft to its season', async () => {
    const term = await seasonOf('league_drafts', 'dft_term')
    expect(await enrolled(term.id)).deep.equals([mookie, juan].sort())
    expect(await enrolled('szn_159_spring')).deep.equals([mookie])
    const two = await seasonOf('league_drafts', 'dft_two_a')
    expect(await enrolled(two.id)).deep.equals(
      [mookie, aaron, juan, ada].sort()
    )
  })

  it('lets the earlier of two picks claim a person, merged accounts too', async () => {
    const { id } = await seasonOf('league_drafts', 'dft_two_a')
    expect(
      await rows(
        `select draft_id as draft, id, season_id as claim from draft_picks
          order by draft_id, id`
      )
    ).deep.equals([
      { draft: 'dft_two_a', id: 'pck_1', claim: id },
      { draft: 'dft_two_a', id: 'pck_2', claim: null },
      { draft: 'dft_two_a', id: 'pck_3', claim: null },
      { draft: 'dft_two_b', id: 'pck_1', claim: null },
      { draft: 'dft_two_b', id: 'pck_2', claim: id }
    ])
    const refused = await refusal(
      `update draft_picks set season_id = '${id}'
        where draft_id = 'dft_two_b' and id = 'pck_1'`
    )
    expect(refused).deep.include({
      code: '23505',
      constraint: 'draft_pick_season'
    })
  })

  it('refuses either without a season', async () => {
    for (const table of ['league_drafts', 'league_assessments'])
      expect(
        (await refusal(`update ${table} set season_id = null`)).code,
        table
      ).equals('23502')
  })

  it('goes down over all of it, and up again', async () => {
    // A season of no division, and a league of none, made since.
    await season('szn_159_empty', A, '2028-03-01', '2028-05-31')
    const { id: ofE } = await seasonOf('league_assessments', 'ase_utc')
    for (const [id, leagueId, seasonId] of [
      ['dft_empty', A, 'szn_159_empty'],
      ['dft_nowhere', E, ofE]
    ]) {
      await run(
        `insert into league_drafts (id, league_id, season_id, name)
          values ($1, $2, $3, $1)`,
        [id, leagueId, seasonId]
      )
      await run(
        `insert into draft_teams (draft_id, team_id, position)
          values ($1, 'tem_159', 0)`,
        [id]
      )
      await run(
        'insert into draft_players (draft_id, user_id) values ($1, $2)',
        [id, mookie]
      )
      await pick(id, 'pck_1', mookie, 1, '2027-02-07T01:00:00Z')
      await run(
        `insert into draft_placements (draft_id, pick_id, outcome)
          values ($1, 'pck_1', 'added')`,
        [id]
      )
      await run(
        `insert into draft_announcements (draft_id, pick_id, recipient_id)
          values ($1, 'pck_1', $2)`,
        [id, ada]
      )
    }
    await run(
      `insert into division_umpire_priorities (division_id, position)
        values ('sea_159_term', 1)`
    )

    expect(await migrateDown(pool, through159)).deep.equals([migration.name])
    expect(await schemaSnapshot(pool)).deep.equals(schema158)
    expect(
      await rows('select id, division_id as at from league_drafts order by id')
    ).deep.equals([
      { id: 'dft_bare', at: 'sea_159_bare' },
      // Its league's first division, as the league orders them.
      { id: 'dft_empty', at: 'sea_159_term' },
      { id: 'dft_in', at: 'sea_159_in' },
      { id: 'dft_left', at: 'sea_159_term' },
      { id: 'dft_term', at: 'sea_159_term' },
      { id: 'dft_two_a', at: 'sea_159_two' },
      { id: 'dft_two_b', at: 'sea_159_two' }
    ])
    expect(await rows('select draft_id from draft_announcements')).deep.equals([
      { draft_id: 'dft_empty' }
    ])

    await migrateUp(pool, through159)
    expect(await schemaSnapshot(pool)).deep.equals(schema159)
    expect((await seasonOf('league_drafts', 'dft_in')).id).equals(
      'szn_159_spring'
    )
    expect(
      await rows(
        'select draft_id, id from draft_picks where season_id is not null order by 1, 2'
      )
    ).deep.include({ draft_id: 'dft_two_b', id: 'pck_2' })
  })
})
