import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { scheduleSetup, schedulingTeams } from './setup'

/** Replies by the table each query reads: one division, one flagged team. */
function replies(query: CompiledQuery): unknown[] {
  const { sql } = query
  if (sql.includes('from "divisions"'))
    return [
      {
        id: 'div_a',
        name: 'Majors',
        year: 2027,
        timezone: 'America/Los_Angeles',
        league_id: 'lg_a',
        starts_on: '2027-03-01',
        ends_on: '2027-06-30'
      }
    ]
  if (sql.includes('from "division_teams"'))
    return [{ team_id: 'tem_a' }, { team_id: 'tem_b' }, { team_id: 'tem_x' }]
  if (sql.includes('from "division_team_flags"')) return [{ team_id: 'tem_x' }]
  if (sql.includes('from "teams"'))
    return [
      { id: 'tem_a', name: 'Aces', kind: 'team' },
      { id: 'tem_b', name: 'Bears', kind: 'team' },
      { id: 'tem_x', name: 'Visitors', kind: 'team' }
    ]
  return []
}

describe('schedule setup participants', () => {
  it('lists a flagged team among the teams the scheduler gives games', async () => {
    await withQueryReplies(replies, async db => {
      expect(await schedulingTeams(db, 'div_a')).deep.equals([
        { id: 'tem_a', name: 'Aces', exhibition: false },
        { id: 'tem_b', name: 'Bears', exhibition: false },
        { id: 'tem_x', name: 'Visitors', exhibition: true }
      ])
    })
  })

  it('counts a flagged team as a participant and still counts the flag', async () => {
    await withQueryReplies(replies, async db => {
      const setup = await scheduleSetup(db, 'lg_a')
      expect(setup.divisions).has.length(1)
      const [division] = setup.divisions
      expect(division.participants).equals(3)
      expect(division.exhibitionTeams).equals(1)
      expect(division.teams.map(team => team.id)).deep.equals([
        'tem_a',
        'tem_b',
        'tem_x'
      ])
      expect(division.settings.fieldSize).equals('46/60')
    })
  })
})
