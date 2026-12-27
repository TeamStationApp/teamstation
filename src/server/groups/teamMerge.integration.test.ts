import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { SCORING_FEATURES } from '../../common/scoring/actions'
import { userIdOfGumbo } from '../../common/userId'
import {
  demoLocality,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { actor } from '../../test/groupFixtures'
import { mergeTeams } from '../admin/mergeTeams'
import { fillOpenSides } from '../games/openSides'
import { withdrawFromGame } from '../schedule/gameApprovals'
import { mergeParents } from './teamMerge'

describe('parent-safe team identity merging', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  async function rejects(work: Promise<unknown>, code: string): Promise<void> {
    let error: unknown
    try {
      await work
    } catch (caught) {
      error = caught
    }
    expect(error).property('code', code)
  }
  for (const duplicate of [false, true])
    it(`preserves withdrawal and approved references through identity merging${duplicate ? ' with a richer duplicate fixture' : ''}`, async () => {
      const stub = 'withdrawMergeExternal'
      await f.h.db
        .insertInto('teams')
        .values({
          id: stub,
          name: 'Demo Duplicate Opponent',
          kind: 'external',
          custodian_type: 'division',
          custodian_id: f.divisionB
        })
        .execute()
      const startAt = '2029-07-01T19:00:00.000Z'
      const sent = await f.h.request(
        'POST',
        '/game-requests',
        {
          sender: { kind: 'division', id: f.divisionB },
          game: {
            homeTeamId: f.teamB,
            awayTeamId: stub,
            divisionId: f.divisionB,
            startAt,
            venue: null,
            outsideTournament: null,
            status: 'scheduled'
          },
          idempotencyKey: 'merge-withdrawal-game'
        },
        102
      )
      const request = (await sent.json()) as { id: string; gameId: string }
      expect(sent.status).equals(201)
      const withdrawn = await withdrawFromGame(
        f.h.db,
        actor(102),
        request.gameId,
        stub,
        f.clock
      )
      if (duplicate)
        await f.h.db
          .insertInto('games')
          .values({
            id: 'richCanonical',
            home_team_id: f.teamB,
            away_team_id: f.teamA,
            division_id: f.divisionB,
            start_at: new Date(startAt),
            status: 'final',
            home_score: 3,
            away_score: 2
          })
          .execute()
      await mergeTeams(f.h.db, {
        fromTeamId: stub,
        intoTeamId: f.teamA,
        apply: true
      })
      const id = duplicate ? 'richCanonical' : request.gameId
      const retained = await f.h.db
        .selectFrom('games')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      expect(retained.status).equals('cancelled')
      expect(retained.cancellation_reason).equals('withdrawal')
      expect(retained.withdrawn_by_team_id).equals(f.teamA)
      expect(retained.withdrawn_by_user_id).equals(userIdOfGumbo(102))
      expect(retained.withdrawn_at!.getTime()).equals(
        withdrawn.withdrawn_at!.getTime()
      )
      expect(
        (
          await f.h.db
            .selectFrom('group_requests')
            .select('game_id')
            .where('id', '=', request.id)
            .executeTakeFirstOrThrow()
        ).game_id
      ).equals(id)
      if (duplicate) {
        expect(retained.home_score).equals(3)
        expect(retained.away_score).equals(2)
      }
    })
  it('refuses conflicting lineages, merging a full team into a placeholder and creating a self opponent', async () => {
    await rejects(
      mergeTeams(f.h.db, {
        fromTeamId: f.teamA,
        intoTeamId: f.teamB,
        apply: true
      }),
      'conflict'
    )
    await f.h.db
      .insertInto('teams')
      .values({
        id: 'mergeExternal',
        name: 'Demo External',
        kind: 'external',
        custodian_type: 'division',
        custodian_id: f.divisionB
      })
      .execute()
    await rejects(mergeParents(f.h.db, f.teamA, 'mergeExternal'), 'conflict')
    await f.h.db
      .insertInto('games')
      .values({
        id: 'selfOpponent',
        home_team_id: 'mergeExternal',
        away_team_id: f.teamA,
        start_at: new Date()
      })
      .execute()
    await rejects(mergeParents(f.h.db, 'mergeExternal', f.teamA), 'conflict')
    await rejects(mergeParents(f.h.db, 'missing', f.teamA), 'notFound')
    expect(
      (
        await f.h.db
          .selectFrom('teams')
          .select('merged_into')
          .where('id', '=', f.teamA)
          .executeTakeFirstOrThrow()
      ).merged_into
    ).equals(null)
  })
  it('refuses to join two teams parented by different divisions of no league', async () => {
    await f.h.db
      .insertInto('divisions')
      .values({
        id: 'mergeOtherStandalone',
        name: 'Demo Other Standalone',
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        league_id: null
      })
      .execute()
    await f.h.db
      .insertInto('teams')
      .values([
        { id: 'mergeUnleaguedA', name: 'Demo Unleagued A', kind: 'full' },
        { id: 'mergeUnleaguedB', name: 'Demo Unleagued B', kind: 'full' }
      ])
      .execute()
    await f.h.db
      .insertInto('division_team_parents')
      .values([
        { division_id: f.standaloneDivision, team_id: 'mergeUnleaguedA' },
        { division_id: 'mergeOtherStandalone', team_id: 'mergeUnleaguedB' }
      ])
      .execute()
    await rejects(
      mergeParents(f.h.db, 'mergeUnleaguedA', 'mergeUnleaguedB', true),
      'conflict'
    )
    expect(
      await f.h.db
        .selectFrom('division_team_parents')
        .select(['division_id', 'team_id'])
        .where('team_id', 'in', ['mergeUnleaguedA', 'mergeUnleaguedB'])
        .orderBy('team_id')
        .execute()
    ).deep.equals([
      { division_id: f.standaloneDivision, team_id: 'mergeUnleaguedA' },
      { division_id: 'mergeOtherStandalone', team_id: 'mergeUnleaguedB' }
    ])
  })
  it('counts a division that manages a team as one it plays in, in the dry run too', async () => {
    await seasonOfLeagueA(f)
    const made = await f.h.request(
      'POST',
      '/teams',
      {
        name: 'Demo Same Identity',
        locality: demoLocality,
        parent: { kind: 'division', id: f.playoffs },
        idempotencyKey: 'managed-counts'
      },
      101
    )
    const other = ((await made.json()) as { id: string }).id
    // Managed by Demo Playoffs and playing nowhere: made before management
    // meant playing, and left so by the upgrade. No route makes it now.
    await f.h.db
      .deleteFrom('division_teams')
      .where('team_id', '=', other)
      .execute()
    const refusal = async (
      fromTeamId: string,
      intoTeamId: string,
      apply: boolean
    ): Promise<unknown> =>
      await mergeTeams(f.h.db, { fromTeamId, intoTeamId, apply }).then(
        () => null,
        (error: unknown) => error
      )
    for (const apply of [false, true]) {
      // Demo Hawks play in Demo Regular, of the same season.
      expect(await refusal(f.teamA, other, apply)).deep.include({
        status: 409,
        message: 'This team already plays in Demo Playoffs this season'
      })
      expect(await refusal(other, f.teamA, apply)).deep.include({
        status: 409,
        message: 'This team already plays in Demo Regular this season'
      })
    }
    // A survivor in that state by itself is for an administrator to settle.
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: other, division_id: f.divisionA })
      .execute()
    await f.h.db
      .insertInto('teams')
      .values({
        id: 'mergeSpare',
        name: 'Demo Spare',
        kind: 'external',
        custodian_type: 'division',
        custodian_id: f.divisionA
      })
      .execute()
    for (const apply of [false, true])
      expect(await refusal('mergeSpare', other, apply)).property('status', 409)
    expect(
      (
        await f.h.db
          .selectFrom('teams')
          .select('id')
          .where('merged_into', 'is not', null)
          .execute()
      ).map(row => row.id)
    ).deep.equals([])
  })
  it('unions compatible parents, direct roles and overlapping active competition without dropping administration', async () => {
    const response = await f.h.request(
      'POST',
      '/teams',
      {
        name: 'Demo Same Identity',
        locality: demoLocality,
        parent: { kind: 'division', id: f.playoffs },
        idempotencyKey: 'compatible-merge-team'
      },
      101
    )
    const into = ((await response.json()) as { id: string }).id
    await f.h.db
      .insertInto('memberships')
      .values([
        {
          id: 'mergeOwner',
          user_id: userIdOfGumbo(101),
          team_id: f.teamA,
          role: 'owner'
        },
        {
          id: 'mergeMember',
          user_id: userIdOfGumbo(101),
          team_id: into,
          role: 'member'
        }
      ])
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values([
        { division_id: f.divisionB, team_id: f.teamA, active: true },
        { division_id: f.divisionB, team_id: into, active: false }
      ])
      .execute()
    const report = await mergeTeams(f.h.db, {
      fromTeamId: f.teamA,
      intoTeamId: into,
      apply: true
    })
    expect(report.applied).equals(true)
    const canonical = (await (
      await f.h.request('GET', `/teams/${f.teamA}`, undefined, null)
    ).json()) as { group: { id: string } }
    expect(canonical.group.id).equals(into)
    expect(
      (
        await f.h.db
          .selectFrom('division_team_parents')
          .select('division_id')
          .where('team_id', '=', into)
          .execute()
      )
        .map(row => row.division_id)
        .sort()
    ).deep.equals([f.divisionA, f.playoffs].sort())
    expect(
      (
        await f.h.db
          .selectFrom('memberships')
          .select('role')
          .where('team_id', '=', into)
          .where('user_id', '=', userIdOfGumbo(101))
          .executeTakeFirstOrThrow()
      ).role
    ).equals('owner')
    expect(
      (
        await f.h.db
          .selectFrom('division_teams')
          .select('active')
          .where('team_id', '=', into)
          .where('division_id', '=', f.divisionB)
          .executeTakeFirstOrThrow()
      ).active
    ).equals(true)
    expect(
      await f.h.db
        .selectFrom('scope_roles')
        .select('user_id')
        .where('scope_type', '=', 'team')
        .where('scope_id', '=', into)
        .where('role', '=', 'admin')
        .execute()
    ).deep.equals([{ user_id: userIdOfGumbo(101) }])
    await rejects(mergeParents(f.h.db, f.teamA, into), 'conflict')
  })
  for (const occupied of [true, false]) {
    it(`merges manager designations into a ${occupied ? 'managed' : 'vacant'} team`, async () => {
      const made = await f.h.request(
        'POST',
        '/teams',
        {
          name: 'Demo Combined',
          locality: demoLocality,
          parent: { kind: 'division', id: f.divisionA },
          idempotencyKey: 'manager-merge'
        },
        101
      )
      const into = ((await made.json()) as { id: string }).id
      await f.h.db
        .insertInto('scope_roles')
        .values([
          {
            id: 'sourceCoach',
            scope_type: 'team',
            scope_id: f.teamA,
            role: 'coach',
            user_id: userIdOfGumbo(103),
            is_head_coach: true
          },
          {
            id: 'existingCoach',
            scope_type: 'team',
            scope_id: into,
            role: 'coach',
            user_id: userIdOfGumbo(103),
            is_head_coach: false
          },
          {
            id: 'destinationCoach',
            scope_type: 'team',
            scope_id: into,
            role: 'coach',
            user_id: userIdOfGumbo(104),
            is_head_coach: occupied
          }
        ])
        .execute()
      await mergeTeams(f.h.db, {
        fromTeamId: f.teamA,
        intoTeamId: into,
        apply: true
      })
      const coaches = await f.h.db
        .selectFrom('scope_roles')
        .select(['user_id', 'is_head_coach'])
        .where('role', '=', 'coach')
        .where('scope_id', '=', into)
        .execute()
      expect(coaches.length).equals(2)
      expect(
        coaches.filter(c => c.is_head_coach).map(c => c.user_id)
      ).deep.equals([userIdOfGumbo(occupied ? 104 : 103)])
    })
  }
  for (const destinationCoach of [true, false]) {
    it(`retains a placeholder's manager designation only on an existing Coach grant: ${destinationCoach}`, async () => {
      const stub = 'managerPlaceholder'
      const userId = userIdOfGumbo(103)
      await f.h.db
        .insertInto('teams')
        .values({
          id: stub,
          name: 'Demo Placeholder',
          kind: 'external',
          custodian_type: 'division',
          custodian_id: f.divisionB
        })
        .execute()
      const teams = destinationCoach ? [stub, f.teamA] : [stub]
      await f.h.db
        .insertInto('scope_roles')
        .values(
          teams.map(team => ({
            id: `role_${team}`,
            user_id: userId,
            scope_type: 'team' as const,
            scope_id: team,
            role: 'coach' as const
          }))
        )
        .execute()
      expect(
        (
          await f.h.request(
            'PUT',
            `/manage/team/${stub}/people/${userId}/roles/headCoach`,
            {},
            102
          )
        ).status
      ).equals(200)
      await mergeTeams(f.h.db, {
        fromTeamId: stub,
        intoTeamId: f.teamA,
        apply: true
      })
      const rows = await f.h.db
        .selectFrom('scope_roles')
        .select('is_head_coach')
        .where('scope_id', '=', f.teamA)
        .where('user_id', '=', userId)
        .where('role', '=', 'coach')
        .execute()
      expect(rows).deep.equals(
        destinationCoach ? [{ is_head_coach: true }] : []
      )
    })
  }
  it('keeps the full team lineage when an external duplicate is resolved and closes old placeholder requests', async () => {
    await f.h.db
      .insertInto('teams')
      .values({
        id: 'mergePlaceholder',
        name: 'Demo Duplicate',
        kind: 'external',
        custodian_type: 'division',
        custodian_id: f.divisionB
      })
      .execute()
    const sent = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'promotion',
        teamId: 'mergePlaceholder',
        recipientUserId: userIdOfGumbo(103),
        sender: { kind: 'team', id: 'mergePlaceholder' },
        idempotencyKey: 'merge-placeholder-invite'
      },
      102
    )
    const request = (await sent.json()) as { id: string }
    await mergeTeams(f.h.db, {
      fromTeamId: 'mergePlaceholder',
      intoTeamId: f.teamA,
      apply: true
    })
    expect(
      (
        await f.h.db
          .selectFrom('teams')
          .select('league_id')
          .where('id', '=', f.teamA)
          .executeTakeFirstOrThrow()
      ).league_id
    ).equals(f.leagueA)
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', request.id)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('superseded')
    expect(
      await f.h.db
        .selectFrom('scope_roles')
        .select('id')
        .where('scope_id', '=', f.teamA)
        .where('user_id', '=', userIdOfGumbo(102))
        .execute()
    ).length(0)
  })

  it('merges a TBD placeholder of a league’s division into a team with a division of its own', async () => {
    await f.h.db
      .insertInto('division_team_parents')
      .values({ division_id: f.standaloneDivision, team_id: f.standaloneTeam })
      .execute()
    const gameId = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: f.teamA,
        away_team_id: null,
        division_id: f.divisionA,
        start_at: new Date(Date.now() + 86_400_000)
      })
      .execute()
    const filled = await fillOpenSides(
      f.h.db,
      gameId,
      actor(101),
      undefined,
      SCORING_FEATURES
    )
    const placeholder = filled!.after.away
    await mergeTeams(f.h.db, {
      fromTeamId: placeholder,
      intoTeamId: f.standaloneTeam,
      apply: true
    })
    expect(
      await f.h.db
        .selectFrom('division_team_parents')
        .select(['division_id', 'team_id'])
        .where('team_id', 'in', [placeholder, f.standaloneTeam])
        .execute()
    ).deep.equals([
      { division_id: f.standaloneDivision, team_id: f.standaloneTeam }
    ])
    expect(
      (
        await f.h.db
          .selectFrom('games')
          .select('away_team_id')
          .where('id', '=', gameId)
          .executeTakeFirstOrThrow()
      ).away_team_id
    ).equals(f.standaloneTeam)
  })

  /** A TBD placeholder of a game of `divisionId`, `day` days from now. */
  const placeholderOf = async (
    divisionId: string,
    day: number
  ): Promise<string> => {
    const gameId = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: f.teamA,
        away_team_id: null,
        division_id: divisionId,
        start_at: new Date(Date.now() + day * 86_400_000)
      })
      .execute()
    const filled = await fillOpenSides(
      f.h.db,
      gameId,
      actor(101),
      undefined,
      SCORING_FEATURES
    )
    return filled!.after.away
  }
  /** The divisions over `teamId`, and those it has a row of playing in. */
  const placesOf = async (
    teamId: string
  ): Promise<{ parents: string[]; plays: string[] }> => {
    const read = async (
      table: 'division_team_parents' | 'division_teams'
    ): Promise<string[]> =>
      (
        await f.h.db
          .selectFrom(table)
          .select('division_id')
          .where('team_id', '=', teamId)
          .execute()
      ).map(row => row.division_id)
    return {
      parents: await read('division_team_parents'),
      plays: await read('division_teams')
    }
  }

  it('merges a TBD placeholder into a team another division of the season manages, which goes on playing in that one alone', async () => {
    await seasonOfLeagueA(f)
    const made = await f.h.request(
      'POST',
      '/teams',
      {
        name: 'Demo Named Later',
        locality: demoLocality,
        parent: { kind: 'division', id: f.divisionA },
        idempotencyKey: 'named-later'
      },
      101
    )
    const into = ((await made.json()) as { id: string }).id
    const placeholder = await placeholderOf(f.playoffs, 1)
    expect(await placesOf(placeholder)).deep.equals({
      parents: [f.playoffs],
      plays: []
    })
    // Its division counts in neither the dry run nor the merge.
    for (const apply of [false, true])
      await mergeTeams(f.h.db, {
        fromTeamId: placeholder,
        intoTeamId: into,
        apply
      })
    expect(await placesOf(into)).deep.equals({
      parents: [f.divisionA],
      plays: [f.divisionA]
    })
    expect(await placesOf(placeholder)).deep.equals({ parents: [], plays: [] })
  })

  it('merges two TBD placeholders of one season into one that plays in no division', async () => {
    await seasonOfLeagueA(f)
    const from = await placeholderOf(f.divisionA, 1)
    const into = await placeholderOf(f.playoffs, 2)
    for (const apply of [false, true])
      await mergeTeams(f.h.db, { fromTeamId: from, intoTeamId: into, apply })
    expect(await placesOf(into)).deep.equals({
      parents: [f.playoffs],
      plays: []
    })
    expect(await placesOf(from)).deep.equals({ parents: [], plays: [] })
  })
})
