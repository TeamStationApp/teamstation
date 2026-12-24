import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as serverAccess from '../access'
import * as rights from '../groups/rights'
import {
  eligibleAssessor,
  eligibleAssessorOne,
  eligiblePoolPlayerOne,
  seasonAssessmentAccess
} from './access'

const actor = { userId: 'assessor', isAdmin: false, scopes: [] }
const none = (): {
  leagueIds: Set<string>
  divisionIds: Set<string>
  teamIds: Set<string>
} => ({ leagueIds: new Set(), divisionIds: new Set(), teamIds: new Set() })

describe('league association for one user', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('probes the person’s own rows instead of building the league’s association set', async () => {
    await withQueryReplies(
      () => [],
      async db => {
        const one = db
          .selectFrom('users')
          .select('id')
          .where('id', '=', 'assessor')
          .where(eligibleAssessorOne('league'))
          .compile()
        // Correlated on the row asked about, merged rows walked from it.
        expect(one.sql).includes('with recursive person_rows')
        expect(one.sql).includes('select "users"."id"')
        expect(one.sql).includes('"users"."login_enabled"')
        for (const table of [
          'league_members',
          'division_members',
          'scope_roles',
          'memberships',
          'league_pool_identities',
          'assessment_players',
          'draft_players'
        ])
          expect(one.sql).includes(' ' + table + ' ')
        expect(one.sql).not.includes('with recursive owned')
        expect(one.parameters[0]).eq('assessor')
        expect(new Set(one.parameters.slice(1))).deep.eq(new Set(['league']))
        // The set form stays for list filters.
        const set = db
          .selectFrom('users')
          .select('id')
          .where(eligibleAssessor('league'))
          .compile()
        expect(set.sql).includes('with recursive owned')
        // Any alias for the row asked about.
        const pool = db
          .selectFrom('users as u')
          .select('u.id')
          .where(eligiblePoolPlayerOne('league', 'u'))
          .compile()
        expect(pool.sql).includes('select "u"."id"')
        expect(pool.sql).includes('"u"."merged_into" is null')
        expect(pool.sql).not.includes('login_enabled')
      }
    )
  })

  it('answers an assessor’s access with the one-user form', async () => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(rights, 'canAdminister', async () => false)
    mock.method(
      serverAccess,
      'roleScopes',
      async () =>
        ({ coach: none(), assistant: none() }) as unknown as Awaited<
          ReturnType<typeof serverAccess.roleScopes>
        >
    )
    let assigned = [{ user_id: 'assessor' }]
    await withQueryReplies(
      query => {
        expect(query.sql).includes('from "assessment_assessors"')
        expect(query.sql).includes('with recursive person_rows')
        expect(query.sql).not.includes('with recursive owned')
        return assigned
      },
      async db => {
        expect(
          await seasonAssessmentAccess(db, actor, { leagueId: 'league' })
        ).deep.eq({
          admin: false,
          view: true
        })
        assigned = []
        expect(
          await seasonAssessmentAccess(db, actor, { leagueId: 'league' })
        ).deep.eq({
          admin: false,
          view: false
        })
      }
    )
  })
})
