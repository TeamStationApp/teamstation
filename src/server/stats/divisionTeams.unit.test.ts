import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { divisionParticipants, schedulingTeamsOf } from './divisionTeams'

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
