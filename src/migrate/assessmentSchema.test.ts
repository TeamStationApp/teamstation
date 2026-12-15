import { expect } from 'chai'
import { describe, it } from 'mocha'

import { migrations } from './migrations'
import { migration134LeagueAssessments } from './migrations/134leagueAssessments'
import { migration140LeagueAssessmentStates } from './migrations/140leagueAssessmentStates'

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
  it('registers 140 after 134, moving completed assessments to open and allowing only setup, open and closed', () => {
    const names = migrations.map(m => m.name)
    expect(
      migrations.filter(m => m.name === migration140LeagueAssessmentStates.name)
    ).deep.equals([migration140LeagueAssessmentStates])
    expect(names.indexOf('140leagueAssessmentStates')).greaterThan(
      names.indexOf('134leagueAssessments')
    )
    const { up, down } = migration140LeagueAssessmentStates
    expect(up).includes(
      "update league_assessments set state = 'open' where state = 'completed'"
    )
    expect(up).includes("check (state in ('setup','open','closed'))")
    expect(down).includes(
      "check (state in ('setup','open','completed','closed'))"
    )
    for (const sql of [up, down])
      expect(sql).includes('drop constraint league_assessments_state_check')
  })
})
