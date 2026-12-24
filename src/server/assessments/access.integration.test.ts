import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import {
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import {
  eligibleAssessor,
  eligibleAssessorOne,
  leagueAssociated,
  leagueAssociatedOne,
  seasonAssessmentAccess
} from './access'

const people = [
  [201, 'Hank Aaron'],
  [202, 'Willie Mays'],
  [203, 'Ted Williams'],
  [204, 'Ernie Banks'],
  [205, 'Roberto Clemente'],
  [206, 'Sandy Koufax'],
  [207, 'Jackie Robinson'],
  [208, 'Yogi Berra'],
  [209, 'Johnny Bench'],
  [210, 'Cal Ripken']
] as const
const id = (gumbo: number): string => userIdOfGumbo(gumbo)

describe('league association asked about one user', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    await seasonOfLeagueA(f)
    for (const [gumbo, name] of people)
      await insertFixtureUsers(f.h.db, {
        id: gumbo,
        legacyId: `usr_access_${gumbo}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1],
        login_enabled: gumbo !== 210
      })
    const db = f.h.db
    await db
      .insertInto('league_assessments')
      .values({
        id: 'access-assessment',
        league_id: f.leagueA,
        season_id: DEMO_SEASON,
        name: 'Spring'
      })
      .execute()
    await db
      .insertInto('league_drafts')
      .values({
        id: 'access-draft',
        league_id: f.leagueA,
        season_id: DEMO_SEASON,
        name: 'Spring draft'
      })
      .execute()
    await db
      .insertInto('league_pool_identities')
      .values([
        { user_id: id(201), league_id: f.leagueA },
        { user_id: id(206), league_id: f.leagueB }
      ])
      .execute()
    await db
      .insertInto('assessment_players')
      .values([
        { assessment_id: 'access-assessment', user_id: id(202), number: 1 },
        { assessment_id: 'access-assessment', user_id: id(204), number: 2 }
      ])
      .execute()
    await db
      .insertInto('draft_players')
      .values([
        { draft_id: 'access-draft', user_id: id(205) },
        { draft_id: 'access-draft', user_id: id(207) }
      ])
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: 'access-other-league',
        user_id: id(206),
        team_id: f.teamB,
        is_player: true,
        joined_at: new Date('2027-03-01T12:00:00Z')
      })
      .execute()
    await db
      .insertInto('league_members')
      .values({ id: 'access-member', league_id: f.leagueA, user_id: id(210) })
      .execute()
    // An assessment player merged once, and a draft player merged twice.
    for (const [from, into] of [
      [202, 203],
      [207, 208],
      [208, 209]
    ])
      await db
        .updateTable('users')
        .set({ merged_into: id(into) })
        .where('id', '=', id(from))
        .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  it('agrees with the league-wide set for every user: a merged survivor, a pool identity, an assessment and a draft player', async () => {
    const rows = await f.h.db
      .selectFrom('users')
      .select([
        'id',
        leagueAssociated(f.leagueA).as('set'),
        leagueAssociatedOne(f.leagueA).as('one'),
        eligibleAssessor(f.leagueA).as('assessorSet'),
        eligibleAssessorOne(f.leagueA).as('assessorOne')
      ])
      .execute()
    for (const row of rows) {
      expect(row.one, row.id).eq(row.set)
      expect(row.assessorOne, row.id).eq(row.assessorSet)
    }
    const associated = new Set(rows.filter(r => r.one).map(r => r.id))
    for (const gumbo of [201, 203, 204, 205, 209, 210])
      expect(associated.has(id(gumbo)), String(gumbo)).eq(true)
    // Merged rows answer as their survivor; another league's people are out.
    for (const gumbo of [202, 206, 207, 208])
      expect(associated.has(id(gumbo)), String(gumbo)).eq(false)
    // A member who cannot sign in is associated but assesses nothing.
    expect(rows.find(r => r.id === id(210))?.assessorOne).eq(false)
  })

  it('lets the survivor of a merged assessment player assess when assigned', async () => {
    await f.h.db
      .insertInto('assessment_assessors')
      .values({ assessment_id: 'access-assessment', user_id: id(203) })
      .execute()
    const actor = { userId: id(203), isAdmin: false, scopes: [] }
    expect(
      await seasonAssessmentAccess(f.h.db, actor, { leagueId: f.leagueA })
    ).deep.eq({
      admin: false,
      view: true
    })
    expect(
      await seasonAssessmentAccess(f.h.db, actor, { leagueId: f.leagueB })
    ).deep.eq({
      admin: false,
      view: false
    })
  })
})
