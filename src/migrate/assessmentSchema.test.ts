import { expect } from 'chai'
import { describe, it } from 'mocha'

import { migrations } from './migrations'
import { migration134LeagueAssessments } from './migrations/134leagueAssessments'

describe('league assessment migration contract', () => {
  it('registers one reversible migration and keys observations and inclusion to both enrolled identities', () => {
    expect(
      migrations.filter(m => m.name === migration134LeagueAssessments.name)
    ).deep.equals([migration134LeagueAssessments])
    const { up, down } = migration134LeagueAssessments
    for (const table of [
      'league_assessments',
      'assessment_players',
      'assessment_assessors',
      'assessment_entries',
      'assessment_inclusions'
    ]) {
      expect(up).includes('create table ' + table)
      expect(down).includes(table)
    }
    expect(up).includes(
      'primary key (assessment_id, player_id, assessor_id, rating_id)'
    )
    expect(up).includes('unique (assessment_id, number)')
    expect(up).includes('references assessment_players(assessment_id, user_id)')
    expect(up).includes(
      'references assessment_assessors(assessment_id, user_id)'
    )
  })
})
