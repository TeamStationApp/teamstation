import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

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
  it('requires a choice before the cutover for a team chosen in two divisions of one season', () => {
    const input = fixture()
    input.divisions.push({ id: 's3', leagueId: 'l', seasonId: 'other' })
    input.memberships.push({ teamId: 't', divisionId: 's3', active: true })
    const seasons = (value?: string): void => {
      input.divisions[0].seasonId = value
      input.divisions[1].seasonId = value
    }
    // With no season for them, as after the cutover, or in none: nothing to choose.
    for (const none of [undefined, 'spring'] as const) {
      seasons(none)
      input.memberships[0].active = true
      input.memberships[1].active = false
      expect(analyzeOwnership(input).ready).equals(none == null)
    }
    // It plays in s1 and left s2; both are chosen while nobody chooses.
    expect(analyzeOwnership(input).conflicts).deep.equals([
      {
        kind: 'team',
        id: 't',
        reason:
          'Choose one parent division of each season: a team plays in one division of a season'
      }
    ])
    const choose = (
      ...parentDivisionIds: string[]
    ): ReturnType<typeof analyzeOwnership> =>
      analyzeOwnership(input, [{ teamId: 't', parentDivisionIds }])
    expect(choose('s1', 's3').parents.map(row => row.divisionId)).deep.equals([
      's1',
      's3'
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
  it('holds the cutover until a team with two divisions of one season has a choice', async () => {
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
    const held = await ownershipPreflight(h.db, { dryRun: false })
    expect(held.ready).equals(false)
    expect(held.conflicts.map(row => [row.kind, row.id])).deep.equals([
      ['team', 'tem_account']
    ])
    const refused = await ownershipPreflight(h.db, {
      dryRun: false,
      choices: [{ teamId: 'tem_account', parentDivisionIds: ['s10u'] }]
    })
    expect(refused.ready).equals(false)
    expect(
      await h.db.selectFrom('division_team_parents').selectAll().execute()
    ).length(0)
    const applied = await ownershipPreflight(h.db, {
      dryRun: false,
      choices: [{ teamId: 'tem_account', parentDivisionIds: ['s'] }]
    })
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
    // Neither a merged team nor a placeholder is anybody's to settle.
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
        }
      ])
      .execute()
    await h.db
      .insertInto('division_team_parents')
      .values([
        { team_id: 'tem_merged', division_id: 's' },
        { team_id: 'tem_guest', division_id: 's' }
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
