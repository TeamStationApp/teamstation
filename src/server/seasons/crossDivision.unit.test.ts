import { expect } from 'chai'
import { sql } from 'kysely'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import {
  countedDivision,
  countedIn,
  crossFor,
  elsewhereDivisions,
  gameTeamDivisions,
  type GameTeamsRow,
  listedIn,
  listedInDivision,
  statDivision,
  statDivisionJoin,
  statDivisionOn
} from './crossDivision'

/** Hawks at home to Rays, filed in Westside's division. */
const crossover = (countsInBoth: boolean): GameTeamsRow => ({
  home_team_id: 'hawks',
  away_team_id: 'rays',
  division_id: 'west',
  cross_division_id: 'east',
  counts_in_both: countsInBoth
})
const ordinary: GameTeamsRow = {
  ...crossover(false),
  cross_division_id: null
}

describe('where a crossover counts', () => {
  it('is each team’s own division, or where it is filed for both', () => {
    expect(crossFor(crossover(true), 'rays')).equals('east')
    expect(crossFor(crossover(true), 'hawks')).equals(null)
    for (const team of ['hawks', 'rays'])
      expect(crossFor(crossover(false), team)).equals('west')
    expect(crossFor(ordinary, 'rays')).equals(null)
  })

  it('is read from the game’s row before its team’s season', async () => {
    const statements: string[] = []
    await withQueryReplies(
      ({ sql: text }) => {
        statements.push(text)
        return []
      },
      async db => {
        await db
          .selectFrom('games')
          .select(statDivision(sql.ref('games.away_team_id')).as('division'))
          .execute()
        await elsewhereDivisions(db, { divisionId: 'west' })
        const team = sql.ref('lines.team_id')
        await db
          .selectFrom('games')
          .leftJoin(statDivisionJoin([], 'own'), join =>
            join.on(statDivisionOn('own', team))
          )
          .select(countedDivision('own', team).as('division'))
          .execute()
      }
    )
    const row = `case when games.cross_division_id is null then null
    when not games.counts_in_both then games.division_id
    when "games"."away_team_id" = games.away_team_id then games.cross_division_id end`
    expect(statements[0]).includes(`coalesce(${row}, (select`)
    // The read over many lines: columns of the game's own row, and one join.
    const [, batched] = statements[2].split('select ')
    expect(batched).includes('case when games.cross_division_id is null')
    expect(batched).includes(
      'when not games.counts_in_both then "games"."division_id"'
    )
    expect(batched).includes(
      'when "lines"."team_id" = games.away_team_id then "games"."cross_division_id"'
    )
    expect(statements[2].match(/select/g)).length(2)
  })

  it('names each team’s division and every one the game counts in', async () => {
    for (const [game, home, away] of [
      [crossover(true), null, 'east'],
      [crossover(false), 'west', 'west'],
      [ordinary, null, null]
    ] as Array<[GameTeamsRow, string | null, string | null]>)
      await withQueryReplies(
        ({ sql: text, parameters }) => {
          // The row is given, so the statement reads no `games`.
          expect(text).not.includes('games.')
          expect([parameters[0], parameters[4]]).deep.equals([home, away])
          return [{ home: home ?? 'west', away: away ?? 'west' }]
        },
        async db => {
          expect(await gameTeamDivisions(db, game)).deep.equals({
            home: home ?? 'west',
            away: away ?? 'west'
          })
          expect(await countedIn(db, game)).deep.equals(
            away === 'east' ? ['west', 'east'] : ['west']
          )
        }
      )
  })

  it('lists a crossover in its other division only where it counts in both', async () => {
    const statements: Array<{ sql: string; parameters: readonly unknown[] }> =
      []
    await withQueryReplies(
      query => {
        statements.push(query)
        return query.sql.includes('from divisions listed_division')
          ? [{ seasonDivisions: ['west', 'west b'], teams: ['hawks'] }]
          : []
      },
      async db => {
        await db
          .selectFrom('games')
          .select('id')
          .where(listedIn(['west', 'east']))
          .execute()
        await db
          .selectFrom('games')
          .select('id')
          .where(await listedInDivision(db, 'west'))
          .execute()
      }
    )
    const [many, , one] = statements
    expect(many.sql).includes(
      'or (games.cross_division_id = any($2::text[]) and games.counts_in_both)'
    )
    expect(one.sql).includes(
      'or (games.cross_division_id = $2 and games.counts_in_both)'
    )
    // A division's season lists no crossover that counts where it is filed.
    for (const { sql: text } of [many, one])
      expect(text).includes(
        'and (games.cross_division_id is null or games.counts_in_both)'
      )
    expect(one.parameters.slice(0, 3)).deep.equals([
      'west',
      'west',
      ['west', 'west b']
    ])
  })
})
