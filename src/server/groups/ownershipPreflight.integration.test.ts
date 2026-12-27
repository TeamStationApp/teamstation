import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import { type AccountHarness, accountHarness } from '../../test/accountHarness'
import { atomic } from '../db/atomic'
import {
  analyzeOwnership,
  type ManagedOnly,
  type OwnershipInput,
  ownershipPreflight
} from './ownershipPreflight'
import { addManagement, endParticipation } from './participation'

function fixture(): OwnershipInput {
  return {
    teams: [{ id: 't', kind: 'full' }],
    divisions: [
      { id: 's1', leagueId: 'l' },
      { id: 's2', leagueId: 'l' }
    ],
    leagues: [{ id: 'l' }],
    memberships: [
      { teamId: 't', divisionId: 's1' },
      { teamId: 't', divisionId: 's2' }
    ],
    directAdmins: [
      { kind: 'team', id: 't' },
      { kind: 'division', id: 's1' },
      { kind: 'division', id: 's2' },
      { kind: 'league', id: 'l' }
    ]
  }
}

describe('ownership decisions', () => {
  it('preserves a matching lineage and identifies missing direct administrators', () => {
    expect(analyzeOwnership(fixture())).property('ready', true)
    const input = fixture()
    input.directAdmins = []
    expect(analyzeOwnership(input).conflicts).length(4)
  })
  it('requires a choice for mixed lineages and multiple standalone parents', () => {
    const input = fixture()
    input.divisions[0].leagueId = null
    expect(analyzeOwnership(input).ready).equals(false)
    input.divisions[1].leagueId = null
    expect(analyzeOwnership(input).ready).equals(false)
    const result = analyzeOwnership(input, [
      { teamId: 't', parentDivisionIds: ['s1'] }
    ])
    expect(result.ready).equals(true)
    expect(result.parents).deep.equals([
      { teamId: 't', divisionId: 's1', leagueId: null }
    ])
    expect(
      analyzeOwnership(input, [{ teamId: 't', parentDivisionIds: [] }]).parents
    ).deep.equals([])
  })
  it('rejects duplicate, unrelated and unknown decisions without creating parents', () => {
    for (const choices of [
      [{ teamId: 'missing', parentDivisionIds: [] }],
      [{ teamId: 't', parentDivisionIds: ['s1', 's1'] }],
      [{ teamId: 't', parentDivisionIds: ['other'] }]
    ])
      expect(analyzeOwnership(fixture(), choices).ready).equals(false)
    const input = fixture()
    input.divisions = []
    expect(analyzeOwnership(input).ready).equals(false)
  })
  it('takes the division a team plays in, and one it left only by a choice', () => {
    const input = fixture()
    // It plays in s1 and left s2 of the same season, and s3 of another one.
    input.divisions[0].seasonId = 'spring'
    input.divisions[1].seasonId = 'spring'
    input.divisions.push({ id: 's3', leagueId: 'l', seasonId: 'fall' })
    input.memberships = [
      { teamId: 't', divisionId: 's1', active: true },
      { teamId: 't', divisionId: 's2', active: false },
      { teamId: 't', divisionId: 's3', active: false }
    ]
    const plain = analyzeOwnership(input)
    expect(plain.conflicts).deep.equals([])
    expect(plain.parents.map(row => row.divisionId)).deep.equals(['s1'])
    const choose = (
      ...parentDivisionIds: string[]
    ): ReturnType<typeof analyzeOwnership> =>
      analyzeOwnership(input, [{ teamId: 't', parentDivisionIds }])
    expect(choose('s1', 's3').parents.map(row => row.divisionId)).deep.equals([
      's1',
      's3'
    ])
    expect(choose('s1', 's2').conflicts).deep.equals([
      {
        kind: 'team',
        id: 't',
        reason:
          'Choose one parent division of each season: a team plays in one division of a season'
      }
    ])
    // Chosen where it no longer plays, beside the one it plays in.
    expect(choose('s2', 's3').conflicts).deep.equals([
      {
        kind: 'team',
        id: 't',
        reason:
          'Choose the division the team plays in, or no division of that season'
      }
    ])
    expect(choose('s3').ready).equals(true)
    expect(choose().ready).equals(true)
  })
  it('gives a team that has left every division no parent without a choice, and lists it before the cutover only', () => {
    const input = fixture()
    for (const row of input.memberships) row.active = false
    expect(analyzeOwnership(input)).deep.equals({
      ready: true,
      conflicts: [],
      parents: [],
      leftDivisions: [{ teamId: 't', divisionIds: ['s1', 's2'] }]
    })
    // Listed or not, a team needs an administrator, as any other does.
    const { directAdmins } = input
    input.directAdmins = directAdmins.filter(row => row.kind !== 'team')
    expect(analyzeOwnership(input).conflicts).deep.equals([
      { kind: 'team', id: 't', reason: 'Assign an active administrator' }
    ])
    input.directAdmins = directAdmins
    for (const parentDivisionIds of [[], ['s1'], ['s1', 's2']]) {
      const chosen = analyzeOwnership(input, [
        { teamId: 't', parentDivisionIds }
      ])
      expect(chosen).deep.include({ conflicts: [], leftDivisions: [] })
      expect(chosen.parents.map(row => row.divisionId)).deep.equals(
        parentDivisionIds
      )
    }
    // After it these are the team's parents, which say nothing of play.
    for (const row of input.memberships) row.active = undefined
    const after = analyzeOwnership(input)
    expect(after.parents.map(row => row.divisionId)).deep.equals(['s1', 's2'])
    expect(after.leftDivisions).deep.equals([])
    // A team that never played in a division has none to choose.
    input.memberships = []
    expect(analyzeOwnership(input)).deep.include({
      ready: true,
      parents: [],
      leftDivisions: []
    })
  })
  it('requires external custody without inventing a direct account', () => {
    const input = fixture()
    input.teams = [{ id: 'x', kind: 'external' }]
    expect(analyzeOwnership(input).conflicts[0].reason).includes('custodian')
    input.teams[0].custodianId = 'l'
    input.teams[0].custodianType = 'league'
    expect(analyzeOwnership(input).ready).equals(true)
    input.teams[0].custodianType = 'division'
    input.teams[0].custodianId = 's1'
    expect(analyzeOwnership(input).ready).equals(true)
    input.teams.push({ id: 't', kind: 'full' })
    input.teams[0].custodianType = 'team'
    input.teams[0].custodianId = 't'
    expect(analyzeOwnership(input).ready).equals(true)
    input.teams = [{ id: 't', kind: 'full' }]
    input.memberships = []
    expect(analyzeOwnership(input).parents).deep.equals([])
  })
})

describe('ownership cutover in PostgreSQL', function () {
  this.timeout(60000)
  let h: AccountHarness
  before(async () => {
    h = await accountHarness()
  })
  after(async () => {
    await h?.close()
  })
  it('does not apply until direct administration is explicitly resolved', async () => {
    const missing = await ownershipPreflight(h.db, { dryRun: false })
    expect(missing.ready).equals(false)
    expect(
      await h.db.selectFrom('division_team_parents').selectAll().execute()
    ).length(0)
    await h.db
      .updateTable('memberships')
      .set({ role: 'owner' })
      .where('team_id', '=', 'tem_account')
      .execute()
    await h.db
      .insertInto('leagues')
      .values({ id: 'l', name: 'Demo League' })
      .execute()
    await h.db
      .insertInto('divisions')
      .values({
        starts_on: `2027-03-01`,
        ends_on: `2027-05-31`,
        id: 's',
        name: 'Demo Spring',
        year: 2027,
        league_id: 'l'
      })
      .execute()
    await h.db
      .insertInto('division_teams')
      .values({ team_id: 'tem_account', division_id: 's' })
      .execute()
    await h.db
      .insertInto('scope_roles')
      .values([
        {
          id: 'r1',
          scope_type: 'league',
          scope_id: 'l',
          user_id: userIdOfGumbo(101),
          role: 'admin'
        },
        {
          id: 'r2',
          scope_type: 'division',
          scope_id: 's',
          user_id: userIdOfGumbo(101),
          role: 'admin'
        }
      ])
      .execute()
    const dry = await ownershipPreflight(h.db, { dryRun: true })
    expect(dry.ready).equals(true)
    expect(
      await h.db.selectFrom('division_team_parents').selectAll().execute()
    ).length(0)
    const applied = await ownershipPreflight(h.db, { dryRun: false })
    expect(applied).property('alreadyApplied', false)
    expect(
      (
        await h.db
          .selectFrom('teams')
          .select('league_id')
          .where('id', '=', 'tem_account')
          .executeTakeFirstOrThrow()
      ).league_id
    ).equals('l')
    expect(
      await h.db.selectFrom('division_teams').selectAll().execute()
    ).length(1)
    expect(await ownershipPreflight(h.db, { dryRun: false })).property(
      'alreadyApplied',
      true
    )
    await h.db
      .insertInto('divisions')
      .values({
        starts_on: `2027-03-01`,
        ends_on: `2027-05-31`,
        id: 'guest',
        name: 'Demo Exhibition',
        year: 2027,
        league_id: null
      })
      .execute()
    await h.db
      .insertInto('scope_roles')
      .values({
        id: 'guestAdmin',
        user_id: userIdOfGumbo(102),
        scope_type: 'division',
        scope_id: 'guest',
        role: 'admin'
      })
      .execute()
    await h.db
      .insertInto('division_teams')
      .values({ team_id: 'tem_account', division_id: 'guest' })
      .execute()
    const repeated = await ownershipPreflight(h.db, { dryRun: false })
    expect(repeated).property('alreadyApplied', true)
    expect(repeated.parents.map(parent => parent.divisionId)).deep.equals(['s'])
  })
  it('leaves a team out of the division of the season it left, and refuses a choice of that one', async () => {
    await h.db
      .updateTable('system_settings')
      .set({ value: false })
      .where('key', '=', 'creation.hierarchyReady')
      .execute()
    await h.db.deleteFrom('division_team_parents').execute()
    await h.db
      .deleteFrom('division_teams')
      .where('division_id', '=', 'guest')
      .execute()
    await h.db
      .insertInto('seasons')
      .values({
        id: 'szn_cutover',
        league_id: 'l',
        name: 'Spring 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await h.db
      .insertInto('divisions')
      .values({
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        id: 's10u',
        name: 'Demo 10U',
        year: 2027,
        league_id: 'l'
      })
      .execute()
    await h.db
      .updateTable('divisions')
      .set({ season_id: 'szn_cutover' })
      .where('id', 'in', ['s', 's10u'])
      .execute()
    // It plays in Demo Spring and left Demo 10U of the same season.
    await h.db
      .insertInto('division_teams')
      .values({ team_id: 'tem_account', division_id: 's10u', active: false })
      .execute()
    const refused = await ownershipPreflight(h.db, {
      dryRun: false,
      choices: [{ teamId: 'tem_account', parentDivisionIds: ['s10u'] }]
    })
    expect(refused.ready).equals(false)
    expect(
      await h.db.selectFrom('division_team_parents').selectAll().execute()
    ).length(0)
    const applied = await ownershipPreflight(h.db, { dryRun: false })
    expect(applied).deep.include({ ready: true, alreadyApplied: false })
    expect(
      await h.db
        .selectFrom('division_teams')
        .select(['division_id', 'active'])
        .where('team_id', '=', 'tem_account')
        .orderBy('division_id')
        .execute()
    ).deep.equals([
      { division_id: 's', active: true },
      { division_id: 's10u', active: false }
    ])
    // After it, a team managed by both is reported elsewhere, never here.
    await h.db
      .insertInto('division_team_parents')
      .values({ team_id: 'tem_account', division_id: 's10u' })
      .execute()
    expect(await ownershipPreflight(h.db, { dryRun: true })).deep.include({
      ready: true,
      conflicts: []
    })
  })
  it('lists a managed team that does not play until it is settled, and stays ready', async () => {
    const teamId = 'tem_account'
    const listed = async (): Promise<ManagedOnly[]> => {
      const report = await ownershipPreflight(h.db, { dryRun: true })
      expect(report).deep.include({ ready: true, conflicts: [] })
      return report.managedOnly
    }
    // Both divisions of the season manage it, and it plays in Demo Spring.
    expect(await listed()).deep.equals([
      { teamId, divisionId: 's10u', playsInDivisionIds: ['s'] }
    ])
    // Playing in neither, it is listed for both, with nowhere to end.
    const plays = async (active: boolean): Promise<void> => {
      await h.db
        .updateTable('division_teams')
        .set({ active })
        .where('team_id', '=', teamId)
        .where('division_id', '=', 's')
        .execute()
    }
    await plays(false)
    expect(await listed()).deep.equals([
      { teamId, divisionId: 's', playsInDivisionIds: [] },
      { teamId, divisionId: 's10u', playsInDivisionIds: [] }
    ])
    await plays(true)
    // A division of another season it plays in is not one to end.
    await h.db
      .insertInto('division_teams')
      .values({ team_id: teamId, division_id: 'guest' })
      .execute()
    expect(await listed()).deep.equals([
      { teamId, divisionId: 's10u', playsInDivisionIds: ['s'] }
    ])
    // Neither a merged team nor a placeholder is anybody's to settle, one made
    // for a game's open side, which has a parent, among them.
    await h.db
      .insertInto('teams')
      .values([
        {
          id: 'tem_merged',
          name: 'Demo Merged',
          league_id: 'l',
          merged_into: teamId
        },
        {
          id: 'tem_guest',
          name: 'Demo Guests',
          league_id: 'l',
          kind: 'external',
          custodian_type: 'league',
          custodian_id: 'l'
        },
        {
          id: 'tem_open_side',
          name: 'TBD',
          kind: 'external',
          created_from: 'openSide',
          custodian_type: 'division',
          custodian_id: 's'
        }
      ])
      .execute()
    await h.db
      .insertInto('division_team_parents')
      .values([
        { team_id: 'tem_merged', division_id: 's' },
        { team_id: 'tem_guest', division_id: 's' },
        { team_id: 'tem_open_side', division_id: 's' }
      ])
      .execute()
    expect(await listed()).length(1)
    // Its play in Demo Spring ends, and Demo 10U takes it: settled.
    await atomic(h.db, async trx => {
      await endParticipation(
        trx,
        { teamId, divisionId: 's' },
        userIdOfGumbo(101)
      )
      await addManagement(trx, [{ teamId, divisionId: 's10u' }])
    })
    expect(await listed()).deep.equals([])
    // Applying again reports it the same way.
    expect(await ownershipPreflight(h.db, { dryRun: false })).deep.include({
      alreadyApplied: true,
      managedOnly: []
    })
  })
})

describe('the ownership cutover of teams that have left a division', function () {
  this.timeout(60000)
  const RETIRED = 'tem_retired'
  const RETURNING = 'tem_returning'
  const MOVED = 'tem_moved'
  let h: AccountHarness
  before(async () => {
    h = await accountHarness()
    await h.db
      .updateTable('memberships')
      .set({ role: 'owner' })
      .where('team_id', '=', 'tem_account')
      .execute()
    await h.db
      .insertInto('leagues')
      .values({ id: 'l', name: 'Demo League' })
      .execute()
    const seasons = [
      { id: 'szn_last', starts_on: '2026-03-01', ends_on: '2026-05-31' },
      { id: 'szn_this', starts_on: '2027-03-01', ends_on: '2027-05-31' }
    ]
    await h.db
      .insertInto('seasons')
      .values(
        seasons.map(season => ({
          ...season,
          league_id: 'l',
          name: `Demo ${season.id}`,
          timezone: 'UTC'
        }))
      )
      .execute()
    for (const [id, season] of [
      ['last10u', seasons[0]],
      ['this10u', seasons[1]],
      ['this12u', seasons[1]]
    ] as const)
      await h.db
        .insertInto('divisions')
        .values({
          id,
          name: `Demo ${id}`,
          year: Number(season.starts_on.slice(0, 4)),
          starts_on: season.starts_on,
          ends_on: season.ends_on,
          league_id: 'l',
          season_id: season.id
        })
        .execute()
    await h.db
      .insertInto('teams')
      .values(
        [RETIRED, RETURNING, MOVED].map(id => ({ id, name: `Demo ${id}` }))
      )
      .execute()
    await h.db
      .insertInto('scope_roles')
      .values([
        {
          id: 'leagueAdmin',
          scope_type: 'league',
          scope_id: 'l',
          user_id: userIdOfGumbo(101),
          role: 'admin'
        },
        {
          id: 'retiredAdmin',
          scope_type: 'team',
          scope_id: RETIRED,
          user_id: userIdOfGumbo(102),
          role: 'admin'
        }
      ])
      .execute()
  })
  after(async () => {
    await h?.close()
  })
  // Before the cutover: one team played only last year, one plays this season
  // and played last year, one left a division of this season for the other.
  beforeEach(async () => {
    await h.db
      .deleteFrom('system_settings')
      .where('key', '=', 'creation.hierarchyReady')
      .execute()
    await h.db.deleteFrom('division_team_parents').execute()
    await h.db.deleteFrom('division_teams').execute()
    await h.db.updateTable('teams').set({ league_id: null }).execute()
    await h.db
      .insertInto('division_teams')
      .values([
        { team_id: RETIRED, division_id: 'last10u', active: false },
        { team_id: RETURNING, division_id: 'last10u', active: false },
        { team_id: RETURNING, division_id: 'this10u', active: true },
        { team_id: MOVED, division_id: 'this10u', active: true },
        { team_id: MOVED, division_id: 'this12u', active: false }
      ])
      .execute()
  })

  /** The league the team is in, and what the database holds of its divisions. */
  const state = async (
    teamId: string
  ): Promise<{
    league: string | null
    managed: string[]
    plays: string[]
    left: string[]
  }> => {
    const team = await h.db
      .selectFrom('teams')
      .select('league_id')
      .where('id', '=', teamId)
      .executeTakeFirstOrThrow()
    const parents = await h.db
      .selectFrom('division_team_parents')
      .select('division_id')
      .where('team_id', '=', teamId)
      .orderBy('division_id')
      .execute()
    const places = await h.db
      .selectFrom('division_teams')
      .select(['division_id', 'active'])
      .where('team_id', '=', teamId)
      .orderBy('division_id')
      .execute()
    const ids = (active: boolean): string[] =>
      places.filter(row => row.active === active).map(row => row.division_id)
    return {
      league: team.league_id,
      managed: parents.map(row => row.division_id),
      plays: ids(true),
      left: ids(false)
    }
  }

  it('lists a team that only played in the past, as nothing to settle', async () => {
    const review = await ownershipPreflight(h.db, { dryRun: true })
    expect(review).deep.include({
      ready: true,
      conflicts: [],
      leftDivisions: [{ teamId: RETIRED, divisionIds: ['last10u'] }],
      managedOnly: []
    })
    expect(review.parents).to.have.deep.members(
      [RETURNING, MOVED].map(teamId => ({
        teamId,
        divisionId: 'this10u',
        leagueId: 'l'
      }))
    )
    expect(await state(RETURNING)).deep.equals({
      league: null,
      managed: [],
      plays: ['this10u'],
      left: ['last10u']
    })
  })

  it('makes no team play again where it had left, with no choice for it', async () => {
    const applied = await ownershipPreflight(h.db, { dryRun: false })
    expect(applied).deep.include({
      ready: true,
      alreadyApplied: false,
      leftDivisions: [{ teamId: RETIRED, divisionIds: ['last10u'] }]
    })
    expect(await state(RETIRED)).deep.equals({
      league: null,
      managed: [],
      plays: [],
      left: ['last10u']
    })
    expect(await state(RETURNING)).deep.equals({
      league: 'l',
      managed: ['this10u'],
      plays: ['this10u'],
      left: ['last10u']
    })
    expect(await state(MOVED)).deep.equals({
      league: 'l',
      managed: ['this10u'],
      plays: ['this10u'],
      left: ['this12u']
    })
    // Settled: a report after it asks about no team, whatever it once played.
    expect(await ownershipPreflight(h.db, { dryRun: false })).deep.include({
      ready: true,
      conflicts: [],
      alreadyApplied: true,
      leftDivisions: [],
      managedOnly: []
    })
  })

  it('has a team play again in each division it left that a choice names', async () => {
    const applied = await ownershipPreflight(h.db, {
      dryRun: false,
      choices: [
        { teamId: RETIRED, parentDivisionIds: ['last10u'] },
        { teamId: RETURNING, parentDivisionIds: ['last10u', 'this10u'] }
      ]
    })
    expect(applied).deep.include({
      ready: true,
      alreadyApplied: false,
      managedOnly: []
    })
    expect(await state(RETIRED)).deep.equals({
      league: 'l',
      managed: ['last10u'],
      plays: ['last10u'],
      left: []
    })
    expect(await state(RETURNING)).deep.equals({
      league: 'l',
      managed: ['last10u', 'this10u'],
      plays: ['last10u', 'this10u'],
      left: []
    })
  })
})
