import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { statRows } from './rows'
import { statSplits } from './splits'

describe('statistics’ lines', () => {
  it('count a crossover’s in each team’s division from the game’s row, reading no subquery for each line', async () => {
    const statements: Array<{ sql: string; parameters: readonly unknown[] }> =
      []
    const read = async (
      filter: Parameters<typeof statRows>[1]
    ): Promise<{ sql: string; parameters: readonly unknown[] }> => {
      statements.length = 0
      await withQueryReplies(
        query => {
          statements.push(query)
          return []
        },
        async db => {
          expect(await statRows(db, filter)).deep.equals([])
        }
      )
      const lines = statements.filter(({ sql }) =>
        sql.includes('from "game_player_stats"')
      )
      expect(lines).length(1)
      return lines[0]
    }
    const all = await read({ divisionId: 'east' })
    const selected = all.sql.split('from "game_player_stats"')[0]
    for (const column of ['name', 'year'])
      expect(selected).includes(
        `when games.counts_in_both and "game_player_stats"."team_id" = games.away_team_id then "line_cross"."${column}"`
      )
    expect(selected).includes(
      'when games.counts_in_both and "game_player_stats"."team_id" = games.away_team_id then "games"."cross_division_id"'
    )
    // Columns and joins alone: no line asks the database again.
    expect(selected).not.includes('(select')
    expect(all.sql).includes(
      'left join "divisions" as "line_cross" on "line_cross"."id" = "games"."cross_division_id"'
    )
    // An exhibition is one flagged so or locked under rules that say so.
    const exhibitionsLeft = 'not (coalesce(games.exhibition or'
    expect(all.sql).not.includes(exhibitionsLeft)
    for (const [filter, asked] of [
      [{ divisionId: 'east', includeExhibitions: false }, true],
      [{ userIds: ['usr_a'], includeExhibitions: false }, true],
      [{ divisionId: 'east', includeExhibitions: true }, false]
    ] as Array<[Parameters<typeof statRows>[1], boolean]>)
      expect((await read(filter)).sql.includes(exhibitionsLeft)).equals(asked)
  })

  it('split by division as they are listed: a crossover’s in each team’s own', async () => {
    const scopes = {
      isAdmin: true,
      leagueIds: new Set<string>(),
      divisionIds: new Set<string>(),
      teamIds: new Set<string>()
    }
    for (const [perspective, team] of [
      ['batting', 'batting_team_id'],
      ['pitching', 'pitching_team_id']
    ] as const) {
      const read: string[] = []
      await withQueryReplies(
        ({ sql }) => {
          read.push(sql)
          return []
        },
        async db => {
          expect(
            await statSplits(db, scopes, {
              perspective,
              groupBy: ['division'],
              limit: 10
            })
          ).deep.equals([])
        }
      )
      const lines = read.filter(sql => sql.includes('from "plate_appearances"'))
      expect(lines).lengthOf(1)
      expect(lines[0]).includes('games.away_team_id')
      expect(lines[0]).includes('cross_division_id')
      expect(lines[0]).includes(`"plate_appearances"."${team}"`)
    }
  })
})
