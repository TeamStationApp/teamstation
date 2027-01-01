import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import {
  divisionGameCounts,
  divisionParticipantCounts,
  divisionParticipants,
  divisionResults,
  schedulingTeamsOf
} from './divisionTeams'

interface Row {
  division_id: string
  team_id: string
  scheduled?: string
  in_division?: boolean
  plays_in_division?: boolean
}

/** Rows by the table a read names. */
const ROWS: Record<string, Row[]> = {
  'from "division_teams"': [
    { division_id: 'majors', team_id: 'bears' },
    { division_id: 'minors', team_id: 'aces' }
  ],
  'from "division_team_parents"': [
    { division_id: 'majors', team_id: 'aces' },
    { division_id: 'minors', team_id: 'cubs' }
  ],
  'from "division_team_flags"': [{ division_id: 'minors', team_id: 'aces' }],
  'from games': [
    // The visitors play in Majors without being in it.
    {
      division_id: 'majors',
      team_id: 'visitors',
      scheduled: '1',
      in_division: false,
      plays_in_division: false
    },
    {
      division_id: 'majors',
      team_id: 'aces',
      scheduled: '2',
      in_division: true,
      plays_in_division: true
    }
  ]
}
const TEAMS = ['aces', 'bears', 'cubs', 'visitors'].map(id => ({
  id,
  name: id,
  kind: 'team'
}))

/** Answers each read with its table's rows of the divisions it asks for. */
function replies(statements: string[]): (query: CompiledQuery) => unknown[] {
  return ({ sql, parameters }) => {
    statements.push(sql)
    const asked = parameters.flat()
    if (sql.includes('from "teams"'))
      return TEAMS.filter(team => asked.includes(team.id))
    const [, rows] = Object.entries(ROWS).find(([table]) =>
      sql.includes(table)
    )!
    return rows.filter(row => asked.includes(row.division_id))
  }
}

describe('the teams of several divisions', () => {
  it('are read in five statements for any number of divisions, each division’s own by name', async () => {
    for (const divisionIds of [
      ['majors'],
      ['majors', 'minors'],
      ['majors', 'minors', ...Array.from({ length: 40 }, (_, i) => `old_${i}`)]
    ]) {
      const statements: string[] = []
      await withQueryReplies(replies(statements), async db => {
        const teams = await schedulingTeamsOf(db, divisionIds)
        expect([...teams.keys()]).deep.equals(divisionIds)
        expect(teams.get('majors')).deep.equals([
          { id: 'aces', name: 'aces', exhibition: false },
          { id: 'bears', name: 'bears', exhibition: false }
        ])
        if (divisionIds.length > 1)
          expect(teams.get('minors')).deep.equals([
            { id: 'aces', name: 'aces', exhibition: true },
            { id: 'cubs', name: 'cubs', exhibition: false }
          ])
        for (const id of divisionIds.slice(2))
          expect(teams.get(id)).deep.equals([])
      })
      expect(statements).length(5)
    }
  })

  it('reads nothing for no division', async () => {
    await withQueryReplies([], async db => {
      expect((await schedulingTeamsOf(db, [])).size).equals(0)
    })
  })

  it('leaves a crossover’s visitors to their own division, and counts its result there too', async () => {
    const statements: string[] = []
    await withQueryReplies(
      query => {
        statements.push(query.sql)
        return query.sql.startsWith('select "id"') ||
          query.sql.includes('from "games"')
          ? []
          : replies([])(query)
      },
      async db => {
        await schedulingTeamsOf(db, ['majors'])
        const games = statements.find(sql => sql.includes('from games'))!
        const [home, away, visitors] = games.split('union all')
        expect(home).not.includes('cross_division_id')
        expect(away).includes('and cross_division_id is null')
        // In their own division, where the game counts in both.
        expect(visitors).includes('select cross_division_id, away_team_id')
        expect(visitors).includes('and counts_in_both')

        statements.length = 0
        await divisionParticipantCounts(db, ['majors', 'minors'])
        expect(statements.join('\n')).includes('"cross_division_id" is null')
        expect(statements.join('\n')).includes('"counts_in_both" = ')

        statements.length = 0
        await divisionResults(db, 'majors')
        expect(statements[0]).includes(
          '("division_id" = $1 or ("cross_division_id" = $2 and "counts_in_both" = $3))'
        )
      }
    )
  })

  it('answers which side of each crossover plays in the division, in one read', async () => {
    const row = (
      id: string,
      filedIn: string,
      crossDivisionId: string | null,
      countsInBoth: boolean
    ): Record<string, unknown> => ({
      id,
      homeTeamId: 'aces',
      awayTeamId: 'bears',
      startAt: new Date('2027-04-01T12:00:00Z'),
      status: 'final',
      homeScore: 5,
      awayScore: 3,
      exhibition: false,
      official_result: null,
      forfeiting_team_id: null,
      official_home_score: null,
      official_away_score: null,
      filedIn,
      crossDivisionId,
      countsInBoth
    })
    let reads = 0
    await withQueryReplies(
      () => {
        reads++
        return [
          row('own', 'majors', null, false),
          // Its other division is gone.
          row('left', 'majors', null, true),
          row('filedHere', 'majors', 'minors', true),
          row('filedThere', 'minors', 'majors', true),
          row('homeOnly', 'majors', 'minors', false)
        ]
      },
      async db => {
        const results = await divisionResults(db, 'majors')
        expect(results.map(({ id, side }) => [id, side])).deep.equals([
          ['own', null],
          ['left', null],
          ['filedHere', 'home'],
          ['filedThere', 'away'],
          ['homeOnly', null]
        ])
        // The divisions themselves are not passed on.
        expect(results[2]).deep.equals({
          id: 'filedHere',
          homeTeamId: 'aces',
          awayTeamId: 'bears',
          startAt: '2027-04-01T12:00:00.000Z',
          status: 'final',
          homeScore: 5,
          awayScore: 3,
          exhibition: false,
          officialResult: null,
          side: 'home'
        })
      }
    )
    expect(reads).equals(1)
  })

  it('counts a division’s games and videos with the crossovers that count in it, in one read', async () => {
    const rows = [
      { divisionId: 'majors', crossDivisionId: null, videoCount: '2' },
      { divisionId: 'west', crossDivisionId: 'majors', videoCount: '1' },
      { divisionId: 'majors', crossDivisionId: 'minors', videoCount: '0' }
    ]
    let reads = 0
    await withQueryReplies(
      ({ sql }) => {
        reads++
        expect(sql).includes(
          'case when games.counts_in_both then games.cross_division_id end'
        )
        expect(sql).matches(
          /"games"\."cross_division_id" in \(\$\d+, \$\d+, \$\d+\) and "games"\."counts_in_both" = \$\d+/
        )
        return rows
      },
      async db => {
        expect(
          await divisionGameCounts(db, ['majors', 'minors', 'empty'])
        ).deep.equals(
          new Map([
            ['majors', { games: 3, videos: 3 }],
            ['minors', { games: 1, videos: 0 }]
          ])
        )
        expect(reads).equals(1)
        expect((await divisionGameCounts(db, [])).size).equals(0)
        expect(reads).equals(1)
      }
    )
  })

  it('keeps a team that only plays there among the division’s participants, with each team’s part in it', async () => {
    await withQueryReplies(replies([]), async db => {
      const { teams } = await divisionParticipants(db, 'majors')
      expect(
        teams.map(team => [
          team.id,
          team.activeMember,
          team.parentMember,
          team.divisionCategory,
          team.playsInDivision
        ])
      ).deep.equals([
        ['aces', false, true, 'inSeason', true],
        ['bears', true, false, 'unscheduled', false],
        ['visitors', false, false, 'exhibition', false]
      ])
    })
  })
})
