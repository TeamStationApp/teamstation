import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import { asParentActions, type ParentAction } from '../../common/groupLinks'
import { makeId } from '../../common/ids'
import { formatDateRange } from '../../common/seasonTimeFrames'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { roleScopes, visibleScopes } from '../access'
import { requirements } from '../umpires/admin'
import { applyParents, previewParents } from './relationships'

describe('management parents independent of competition and games', function () {
  this.timeout(60000)
  let f: GroupFixture
  before(async () => {
    f = await groupFixture()
  })
  after(async () => {
    await f?.h.close()
  })
  it('previews a link though somebody makes a team while the groups are read', async () => {
    const reads = new Set<unknown>()
    let made = false
    const raced = f.h.db.withPlugin({
      transformQuery(args) {
        // The last of the groups' reads.
        if (
          args.node.kind === 'SelectQueryNode' &&
          JSON.stringify(args.node.from).includes('"division_team_parents"')
        )
          reads.add(args.queryId)
        return args.node
      },
      async transformResult(args) {
        if (!made && reads.has(args.queryId)) {
          made = true
          await f.h.db
            .insertInto('teams')
            .values({ id: 'madeMeanwhile', name: 'Demo Made Meanwhile' })
            .execute()
        }
        return args.result
      }
    })
    try {
      const preview = await previewParents(
        raced,
        asParentActions([
          {
            operation: 'detach',
            child: { kind: 'team', id: f.teamA },
            parent: { kind: 'division', id: f.divisionA }
          }
        ])
      )
      expect(made).equals(true)
      expect(preview.effects.map(effect => effect.child.id)).deep.equals([
        f.teamA
      ])
    } finally {
      await f.h.db
        .deleteFrom('teams')
        .where('id', '=', 'madeMeanwhile')
        .execute()
    }
  })
  it('supports matching regular/playoff parents and rejects conflicting league or two standalone parents', async () => {
    const actions = asParentActions([
      {
        operation: 'attach',
        child: { kind: 'team', id: f.teamA },
        parent: { kind: 'division', id: f.playoffs }
      }
    ])
    const preview = await previewParents(f.h.db, actions)
    await applyParents(f.h.db, [actor(101)], preview)
    expect(
      await f.h.db
        .selectFrom('division_team_parents')
        .selectAll()
        .where('team_id', '=', f.teamA)
        .execute()
    ).length(2)
    const conflicting = await previewParents(
      f.h.db,
      asParentActions([
        {
          operation: 'attach',
          child: { kind: 'team', id: f.teamA },
          parent: { kind: 'division', id: f.divisionB }
        }
      ])
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(conflicting).property('code', 'conflict')
    const first = await previewParents(
      f.h.db,
      asParentActions([
        {
          operation: 'attach',
          child: { kind: 'team', id: f.standaloneTeam },
          parent: { kind: 'division', id: f.standaloneDivision }
        }
      ])
    )
    await applyParents(f.h.db, [actor(103)], first)
    await f.h.db
      .insertInto('divisions')
      .values({
        starts_on: `2027-03-01`,
        ends_on: `2027-05-31`,
        id: 'anotherStandalone',
        name: 'Demo Other Standalone',
        year: 2027,
        league_id: null
      })
      .execute()
    expect(
      await previewParents(
        f.h.db,
        asParentActions([
          {
            operation: 'attach',
            child: { kind: 'team', id: f.standaloneTeam },
            parent: { kind: 'division', id: 'anotherStandalone' }
          }
        ])
      ).then(
        () => null,
        (error: unknown) => error
      )
    ).property('code', 'conflict')
    expect(() => asParentActions([])).throws(TypeError)
    expect(() =>
      asParentActions([
        {
          operation: 'attach',
          child: { kind: 'league', id: f.leagueA },
          parent: { kind: 'league', id: f.leagueB }
        }
      ])
    ).throws(TypeError)
  })
  it('allows either endpoint admin to break only the permission edges', async () => {
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamA, division_id: f.divisionB })
      .execute()
    await f.h.db
      .insertInto('games')
      .values({
        id: 'fixture-history',
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionB,
        start_at: new Date()
      })
      .execute()
    const beforeMembership = await f.h.db
      .selectFrom('division_teams')
      .selectAll()
      .where('team_id', '=', f.teamA)
      .execute()
    const beforeGames = await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', 'fixture-history')
      .execute()
    const preview = await previewParents(
      f.h.db,
      asParentActions([
        {
          operation: 'detach',
          child: { kind: 'team', id: f.teamA },
          parent: { kind: 'league', id: f.leagueA }
        }
      ])
    )
    expect(
      preview.effects.filter(effect => effect.parent.kind === 'division')
    ).length(2)
    // The changes lead, one line per effect, ahead of what is preserved.
    const changes = preview.explanation.slice(0, preview.effects.length)
    expect(changes).length(3)
    for (const line of changes)
      expect(line).matches(/^Remove .+ as parent of Demo Hawks$/)
    expect(
      changes.some(line => line.startsWith('Remove Demo League A '))
    ).equals(true)
    expect(preview.explanation[preview.effects.length]).matches(
      /^Only management permissions change/
    )
    expect(
      await applyParents(f.h.db, [actor(106)], preview).then(
        () => null,
        (error: unknown) => error
      )
    ).property('code', 'forbidden')
    await applyParents(f.h.db, [actor(101)], preview)
    expect(
      await f.h.db
        .selectFrom('division_team_parents')
        .selectAll()
        .where('team_id', '=', f.teamA)
        .execute()
    ).length(0)
    expect(
      await f.h.db
        .selectFrom('division_teams')
        .selectAll()
        .where('team_id', '=', f.teamA)
        .execute()
    ).deep.equals(beforeMembership)
    expect(
      await f.h.db
        .selectFrom('games')
        .selectAll()
        .where('id', '=', 'fixture-history')
        .execute()
    ).deep.equals(beforeGames)
  })
  it('never widens private scopes through competition, even with spectator settings', async () => {
    await f.h.db
      .updateTable('divisions')
      .set({ spectator_access: 'division' })
      .where('id', '=', f.divisionB)
      .execute()
    await f.h.db
      .updateTable('leagues')
      .set({ spectator_access: 'league' })
      .where('id', '=', f.leagueB)
      .execute()
    const scopes = await visibleScopes(f.h.db, userIdOfGumbo(101), false)
    expect(scopes.teamIds.has(f.teamB)).equals(false)
    expect(scopes.divisionIds.has(f.divisionB)).equals(false)
    const rights = await roleScopes(f.h.db, userIdOfGumbo(101), false)
    expect(rights.admin.teamIds.has(f.teamB)).equals(false)
    expect(rights.admin.teamIds.has(f.teamA)).equals(true) // direct creator grant survives unlink.
  })
  it('rejects stale previews and validates either-side rights without implicit ownership moves', async () => {
    const actions = asParentActions([
      {
        operation: 'attach',
        child: { kind: 'team', id: f.teamA },
        parent: { kind: 'league', id: f.leagueA }
      }
    ])
    const preview = await previewParents(f.h.db, actions)
    await applyParents(f.h.db, [actor(101)], preview)
    expect(
      await applyParents(f.h.db, [actor(101)], preview).then(
        () => null,
        (error: unknown) => error
      )
    ).property('code', 'conflict')
    const detachDivision = await previewParents(
      f.h.db,
      asParentActions([
        {
          operation: 'detach',
          child: { kind: 'division', id: f.divisionA },
          parent: { kind: 'league', id: f.leagueA }
        }
      ])
    )
    await applyParents(f.h.db, [actor(101)], detachDivision)
    expect(
      (
        await f.h.db
          .selectFrom('divisions')
          .select('league_id')
          .where('id', '=', f.divisionA)
          .executeTakeFirstOrThrow()
      ).league_id
    ).equals(null)
  })
  it('applies removals before additions for team and division moves in both identity sort directions', async () => {
    const memberships = await f.h.db
      .selectFrom('division_teams')
      .selectAll()
      .execute()
    const games = await f.h.db.selectFrom('games').selectAll().execute()
    await applyParents(
      f.h.db,
      [actor(101)],
      await previewParents(
        f.h.db,
        asParentActions([
          {
            operation: 'attach',
            child: { kind: 'division', id: f.divisionA },
            parent: { kind: 'league', id: f.leagueA }
          }
        ])
      )
    )
    for (const [from, to] of [
      [f.leagueA, f.leagueB],
      [f.leagueB, f.leagueA]
    ]) {
      const children = [
        { kind: 'team' as const, id: f.teamA },
        { kind: 'division' as const, id: f.divisionA }
      ]
      const preview = await previewParents(
        f.h.db,
        asParentActions([
          ...children.map(child => ({
            operation: 'detach',
            child,
            parent: { kind: 'league', id: from }
          })),
          ...children.map(child => ({
            operation: 'attach',
            child,
            parent: { kind: 'league', id: to }
          }))
        ])
      )
      await applyParents(f.h.db, [actor(101), actor(102)], preview)
      for (const child of children)
        expect(
          (
            await f.h.db
              .selectFrom(child.kind === 'team' ? 'teams' : 'divisions')
              .select('league_id')
              .where('id', '=', child.id)
              .executeTakeFirstOrThrow()
          ).league_id
        ).equals(to)
    }
    expect(
      await f.h.db.selectFrom('division_teams').selectAll().execute()
    ).deep.equals(memberships)
    expect(await f.h.db.selectFrom('games').selectAll().execute()).deep.equals(
      games
    )
  })
  it('drops a moved division’s place in its old league’s division order', async () => {
    await f.h.db
      .insertInto('division_umpire_priorities')
      .values([
        { division_id: f.divisionA, position: 1 },
        { division_id: f.playoffs, position: 2 },
        { division_id: f.divisionB, position: 1 }
      ])
      .execute()
    const move = async (from: string, to: string): Promise<void> => {
      const children = [
        { kind: 'team' as const, id: f.teamA },
        { kind: 'division' as const, id: f.divisionA }
      ]
      await applyParents(
        f.h.db,
        [actor(101), actor(102)],
        await previewParents(
          f.h.db,
          asParentActions([
            ...children.map(child => ({
              operation: 'detach',
              child,
              parent: { kind: 'league', id: from }
            })),
            ...children.map(child => ({
              operation: 'attach',
              child,
              parent: { kind: 'league', id: to }
            }))
          ])
        )
      )
    }
    try {
      await move(f.leagueA, f.leagueB)
      expect(
        await f.h.db
          .selectFrom('division_umpire_priorities')
          .select(['division_id', 'position'])
          .orderBy('position')
          .execute()
      ).deep.equals([
        { division_id: f.divisionB, position: 1 },
        { division_id: f.playoffs, position: 2 }
      ])
      // League B lists it after its own division, with no priority.
      expect(
        (await requirements(f.h.db, f.leagueB, Date.now())).map(division => [
          division.id,
          division.priority
        ])
      ).deep.equals([
        [f.divisionB, 1],
        [f.divisionA, null]
      ])
    } finally {
      await move(f.leagueB, f.leagueA)
      await f.h.db.deleteFrom('division_umpire_priorities').execute()
    }
  })
})

describe('a division joining a season of its new league', function () {
  this.timeout(60000)
  const FALL = 'szn_relationships_fall'
  let f: GroupFixture
  before(async () => {
    f = await groupFixture()
  })
  after(async () => {
    await f?.h.close()
  })
  const joinFall = (seasonId: string | null = FALL): ParentAction[] =>
    asParentActions([
      {
        operation: 'attach',
        child: { kind: 'division', id: f.standaloneDivision },
        parent: { kind: 'league', id: f.leagueA },
        seasonId
      }
    ])
  const fall = async (): Promise<void> => {
    await f.h.db
      .insertInto('seasons')
      .values({
        id: FALL,
        league_id: f.leagueA,
        name: 'Fall 2028',
        starts_on: '2028-09-01',
        ends_on: '2028-11-30',
        timezone: 'America/Los_Angeles'
      })
      .execute()
  }

  it('holds the season at its league and dates in the preview, and answers its deletion before the apply as a changed graph', async () => {
    await fall()
    const preview = await previewParents(f.h.db, joinFall())
    expect(preview.actions).deep.equals(joinFall())
    expect(preview.actions[0]).property('seasonId', FALL)
    expect(preview.expected).property(
      `season:${FALL}`,
      JSON.stringify([
        f.leagueA,
        '2028-09-01',
        '2028-11-30',
        'America/Los_Angeles'
      ])
    )
    expect(preview.expected).property(`division:${f.standaloneDivision}`)
    // It states the dates accepting gives the division: the season's.
    expect(preview.explanation).includes(
      `Demo Standalone takes Fall 2028’s dates: ${formatDateRange('2028-09-01', '2028-11-30')} (America/Los_Angeles).`
    )
    expect(
      preview.explanation.some(line =>
        line.startsWith('Demo Standalone reference time frame')
      )
    ).equals(false)
    expect(preview.effects).deep.equals([
      {
        child: { kind: 'division', id: f.standaloneDivision },
        parent: { kind: 'league', id: f.leagueA },
        operation: 'attach'
      }
    ])
    // Without a season the preview is what it always was.
    const own = await previewParents(f.h.db, joinFall(null))
    expect(own.actions[0]).not.have.property('seasonId')
    expect(
      Object.keys(own.expected).some(key => key.startsWith('season:'))
    ).equals(false)
    expect(
      own.explanation.some(line =>
        line.startsWith('Demo Standalone reference time frame: ')
      )
    ).equals(true)
    await f.h.db.deleteFrom('seasons').where('id', '=', FALL).execute()
    const stale = await applyParents(
      f.h.db,
      [actor(101), actor(103)],
      preview
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(stale).property('code', 'conflict')
    expect(stale).property(
      'message',
      'The parent relationships changed. Review a fresh invitation or preview.'
    )
    // Deleted, it is not there: not another league's.
    const missing = await previewParents(f.h.db, joinFall()).then(
      () => null,
      (error: unknown) => error
    )
    expect(missing).property('code', 'notFound')
    expect(missing).property('message', 'Choose a season of this league')
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select(['league_id', 'season_id'])
        .where('id', '=', f.standaloneDivision)
        .executeTakeFirstOrThrow()
    ).deep.equals({ league_id: null, season_id: null })
  })

  it('answers an edit of the season’s dates before the apply as a changed graph, and a rename not', async () => {
    await fall()
    try {
      const preview = await previewParents(f.h.db, joinFall())
      await f.h.db
        .updateTable('seasons')
        .set({ name: 'Autumn 2028' })
        .where('id', '=', FALL)
        .execute()
      // Renamed, its dates still hold: the preview stands.
      expect((await previewParents(f.h.db, joinFall())).expected).deep.equals(
        preview.expected
      )
      await f.h.db
        .updateTable('seasons')
        .set({ ends_on: '2028-12-15' })
        .where('id', '=', FALL)
        .execute()
      const stale = await applyParents(
        f.h.db,
        [actor(101), actor(103)],
        preview
      ).then(
        () => null,
        (error: unknown) => error
      )
      expect(stale).property('code', 'conflict')
      expect(stale).property(
        'message',
        'The parent relationships changed. Review a fresh invitation or preview.'
      )
      expect(
        await f.h.db
          .selectFrom('divisions')
          .select(['league_id', 'season_id'])
          .where('id', '=', f.standaloneDivision)
          .executeTakeFirstOrThrow()
      ).deep.equals({ league_id: null, season_id: null })
    } finally {
      await f.h.db.deleteFrom('seasons').where('id', '=', FALL).execute()
    }
  })

  it("refuses another league's season in the preview", async () => {
    const other = 'szn_relationships_other'
    await f.h.db
      .insertInto('seasons')
      .values({
        id: other,
        league_id: f.leagueB,
        name: 'Tournament 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    try {
      const refused = await previewParents(f.h.db, joinFall(other)).then(
        () => null,
        (error: unknown) => error
      )
      expect(refused).property('code', 'conflict')
      expect(refused).property(
        'message',
        'That season belongs to another league'
      )
    } finally {
      await f.h.db.deleteFrom('seasons').where('id', '=', other).execute()
    }
  })

  it('refuses a season on a team, on a detach, and anything but a season id', () => {
    const refused = (raw: unknown): string => {
      try {
        asParentActions([raw])
      } catch (error) {
        return (error as Error).message
      }
      return 'accepted'
    }
    expect(
      refused({
        operation: 'attach',
        child: { kind: 'team', id: f.teamA },
        parent: { kind: 'league', id: f.leagueA },
        seasonId: FALL
      })
    ).equals('A season applies only to a division joining a league')
    expect(
      refused({
        operation: 'attach',
        child: { kind: 'team', id: f.standaloneTeam },
        parent: { kind: 'division', id: f.divisionA },
        seasonId: FALL
      })
    ).equals('A season applies only to a division joining a league')
    expect(
      refused({
        operation: 'detach',
        child: { kind: 'division', id: f.divisionA },
        parent: { kind: 'league', id: f.leagueA },
        seasonId: FALL
      })
    ).equals('A season applies only to a division joining a league')
    for (const seasonId of ['sea_x', 7, 'szn_'.padEnd(101, 'x')])
      expect(
        refused({
          operation: 'attach',
          child: { kind: 'division', id: f.standaloneDivision },
          parent: { kind: 'league', id: f.leagueA },
          seasonId
        })
      ).equals('Choose a season of this league')
  })

  it("joins the season at the caller's time, superseding what its old dates were asked on", async () => {
    await fall()
    const asked = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: f.teamB,
        divisionId: f.standaloneDivision,
        sender: { kind: 'division', id: f.standaloneDivision },
        idempotencyKey: 'relationships-season-dated'
      },
      103
    )
    expect(asked.status).equals(201)
    const { id } = (await asked.json()) as { id: string }
    const at = new Date('2027-01-02T03:04:05.000Z')
    await applyParents(
      f.h.db,
      [actor(101), actor(103)],
      await previewParents(f.h.db, joinFall()),
      at
    )
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select(['league_id', 'season_id', 'dates_overridden', 'timezone'])
        .where('id', '=', f.standaloneDivision)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      league_id: f.leagueA,
      season_id: FALL,
      dates_overridden: false,
      timezone: 'America/Los_Angeles'
    })
    const request = await f.h.db
      .selectFrom('group_requests')
      .select(['status', 'resolved_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(request.status).equals('superseded')
    expect(request.resolved_at?.toISOString()).equals(at.toISOString())
  })

  it('supersedes what was asked on its dates when only the timezone changes, and nothing when none does', async () => {
    const join = async (
      division: string,
      season: string,
      timezone: string
    ): Promise<string> => {
      await f.h.db
        .insertInto('seasons')
        .values({
          id: season,
          league_id: f.leagueA,
          name: season,
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone
        })
        .execute()
      const asked = await f.h.request(
        'POST',
        '/relationship-requests',
        {
          kind: 'participation',
          teamId: f.teamB,
          divisionId: division,
          sender: { kind: 'division', id: division },
          idempotencyKey: `relationships-${season}`
        },
        103
      )
      expect(asked.status).equals(201)
      await applyParents(
        f.h.db,
        [actor(101), actor(103)],
        await previewParents(
          f.h.db,
          asParentActions([
            {
              operation: 'attach',
              child: { kind: 'division', id: division },
              parent: { kind: 'league', id: f.leagueA },
              seasonId: season
            }
          ])
        )
      )
      const { id } = (await asked.json()) as { id: string }
      return (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).status
    }
    // Two more league-less divisions of 103's, on the fixture's dates in UTC.
    for (const id of ['sea_relationships_zone', 'sea_relationships_same'])
      await f.h.db
        .insertInto('divisions')
        .values({
          id,
          name: id,
          year: 2027,
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        })
        .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values(
        ['sea_relationships_zone', 'sea_relationships_same'].map(id => ({
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(103),
          scope_type: 'division' as const,
          scope_id: id,
          role: 'admin' as const,
          granted_by: userIdOfGumbo(103)
        }))
      )
      .execute()
    expect(
      await join(
        'sea_relationships_zone',
        'szn_relationships_zone',
        'America/New_York'
      )
    ).equals('superseded')
    expect(
      await join('sea_relationships_same', 'szn_relationships_same', 'UTC')
    ).equals('pending')
  })
})

describe('what a batch of parent changes does to who plays where', function () {
  this.timeout(60000)
  const UMPIRES =
    'Changing a division’s league clears its umpire requirements, assignments, credits and custom umpire notes.'
  const KEPT = 'Rosters, games and results are preserved.'
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  const team = (
    operation: 'attach' | 'detach',
    teamId: string,
    divisionId: string
  ): ParentAction => ({
    operation,
    child: { kind: 'team', id: teamId },
    parent: { kind: 'division', id: divisionId }
  })
  const league = (
    operation: 'attach' | 'detach',
    divisionId: string,
    seasonId?: string
  ): ParentAction => ({
    operation,
    child: { kind: 'division', id: divisionId },
    parent: { kind: 'league', id: f.leagueA },
    ...(seasonId == null ? {} : { seasonId })
  })
  /** Applies the batch; answers what its review said after its effects. */
  const save = async (actions: ParentAction[]): Promise<string[]> => {
    const preview = await previewParents(f.h.db, actions)
    await applyParents(f.h.db, [actor(101), actor(103)], preview)
    return preview.explanation.slice(preview.effects.length)
  }
  /** Each division the team is in: whether it is managed, and plays, there. */
  const places = async (teamId: string): Promise<Record<string, string>> => {
    const found: Record<string, string> = {}
    for (const row of await f.h.db
      .selectFrom('division_team_parents')
      .select('division_id')
      .where('team_id', '=', teamId)
      .execute())
      found[row.division_id] = 'managed'
    for (const row of await f.h.db
      .selectFrom('division_teams')
      .select(['division_id', 'active'])
      .where('team_id', '=', teamId)
      .execute())
      found[row.division_id] = [
        found[row.division_id],
        row.active ? 'plays' : 'left'
      ]
        .filter(word => word != null)
        .join(' ')
    return found
  }

  it('says a team also plays in the division it joins, and keeps the time frames', async () => {
    const said = await save([team('attach', f.teamA, f.playoffs)])
    expect(said[0]).equals('Demo Hawks also plays in Demo Playoffs.')
    expect(said[1]).equals(KEPT)
    expect(
      said.slice(2).map(line => line.split(' reference time frame: ')[0])
    ).to.have.members(['Demo Regular', 'Demo Playoffs'])
    expect(await places(f.teamA)).deep.equals({
      [f.divisionA]: 'managed plays',
      [f.playoffs]: 'managed plays'
    })
    // Attached once more, it changes nothing and says so as it always did.
    expect((await save([team('attach', f.teamA, f.playoffs)]))[0]).equals(
      'Only management permissions change. Competition memberships, rosters, games and results are preserved.'
    )
  })

  it('keeps the umpire warning before it when the batch also changes a division’s league', async () => {
    const said = await save([
      league('attach', f.standaloneDivision),
      team('attach', f.standaloneTeam, f.standaloneDivision)
    ])
    expect(said.slice(0, 3)).deep.equals([
      UMPIRES,
      'Demo Visitors also plays in Demo Standalone.',
      KEPT
    ])
    expect(said[3]).matches(/^Demo Standalone reference time frame: /)
    // A batch that changes only the league keeps its one line, word for word.
    expect((await save([league('detach', f.standaloneDivision)]))[0]).equals(
      `${UMPIRES} Competition memberships, rosters, games and results are preserved.`
    )
  })

  it('moves a team between two divisions of a season: it stops in one and starts in the other', async () => {
    await seasonOfLeagueA(f)
    const said = await save([
      team('detach', f.teamA, f.divisionA),
      team('attach', f.teamA, f.playoffs)
    ])
    expect(said.slice(0, 3)).deep.equals([
      'Demo Hawks stops playing in Demo Regular.',
      'Demo Hawks also plays in Demo Playoffs.',
      KEPT
    ])
    expect(await places(f.teamA)).deep.equals({
      [f.divisionA]: 'left',
      [f.playoffs]: 'managed plays'
    })
    // Back again, in the other order of the two actions.
    expect(
      (
        await save([
          team('attach', f.teamA, f.divisionA),
          team('detach', f.teamA, f.playoffs)
        ])
      ).slice(0, 2)
    ).deep.equals([
      'Demo Hawks stops playing in Demo Playoffs.',
      'Demo Hawks also plays in Demo Regular.'
    ])
  })

  for (const played of [false, true])
    it(`moves a team into a division that enters the season in the same batch${played ? ', where it played already' : ''}`, async () => {
      const season = await seasonOfLeagueA(f)
      if (played)
        await f.h.db
          .insertInto('division_teams')
          .values({ team_id: f.teamA, division_id: f.standaloneDivision })
          .execute()
      const said = await save([
        team('detach', f.teamA, f.divisionA),
        league('attach', f.standaloneDivision, season),
        team('attach', f.teamA, f.standaloneDivision)
      ])
      expect(said.slice(0, played ? 3 : 4)).deep.equals([
        UMPIRES,
        'Demo Hawks stops playing in Demo Regular.',
        ...(played ? [] : ['Demo Hawks also plays in Demo Standalone.']),
        KEPT
      ])
      expect(await places(f.teamA)).deep.equals({
        [f.divisionA]: 'left',
        [f.standaloneDivision]: 'managed plays'
      })
      expect(
        await f.h.db
          .selectFrom('divisions')
          .select('season_id')
          .where('id', '=', f.standaloneDivision)
          .executeTakeFirstOrThrow()
      ).property('season_id', season)
    })

  it('leaves participation where it was when management alone ends, or another season is joined', async () => {
    await seasonOfLeagueA(f)
    const only =
      'Only management permissions change. Competition memberships, rosters, games and results are preserved.'
    expect((await save([team('detach', f.teamA, f.divisionA)]))[0]).equals(only)
    expect(await places(f.teamA)).deep.equals({ [f.divisionA]: 'plays' })
    // Demo Playoffs in no season: leaving Demo Regular is no move into it.
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: null })
      .where('id', '=', f.playoffs)
      .execute()
    await save([team('attach', f.teamA, f.divisionA)])
    const said = await save([
      team('detach', f.teamA, f.divisionA),
      team('attach', f.teamA, f.playoffs)
    ])
    expect(said.slice(0, 2)).deep.equals([
      'Demo Hawks also plays in Demo Playoffs.',
      KEPT
    ])
    expect(await places(f.teamA)).deep.equals({
      [f.divisionA]: 'plays',
      [f.playoffs]: 'managed plays'
    })
  })

  it('ends no play that the review of a move did not name', async () => {
    const season = await seasonOfLeagueA(f)
    const place = async (id: string, to: string | null): Promise<void> => {
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: to })
        .where('id', '=', id)
        .execute()
    }
    const move = [
      team('detach', f.teamA, f.divisionA),
      team('attach', f.teamA, f.playoffs)
    ]
    const plays = async (active: boolean): Promise<void> => {
      await f.h.db
        .updateTable('division_teams')
        .set({ active })
        .where('team_id', '=', f.teamA)
        .where('division_id', '=', f.divisionA)
        .execute()
    }
    const answer = async (
      reviewed: Awaited<ReturnType<typeof previewParents>>
    ): Promise<string> =>
      await applyParents(f.h.db, [actor(101), actor(103)], reviewed).then(
        () => 'applied',
        (error: unknown) => (error as Error).message
      )
    const stale =
      'Which teams stop playing has changed. Review the updated consequences.'
    const before = await places(f.teamA)
    // Either of the two outside the season as it is reviewed, dates unchanged.
    for (const id of [f.divisionA, f.playoffs]) {
      await place(id, null)
      const reviewed = await previewParents(f.h.db, move)
      expect(reviewed.explanation.join(' ')).not.includes('stops playing')
      await place(id, season)
      expect(await answer(reviewed)).equals(stale)
      expect(await places(f.teamA)).deep.equals(before)
    }
    // It began to play in the one it leaves only after the review.
    await plays(false)
    const idle = await previewParents(f.h.db, move)
    expect(idle.explanation.join(' ')).not.includes('stops playing')
    await plays(true)
    expect(await answer(idle)).equals(stale)
    expect(await places(f.teamA)).deep.equals(before)
    // The review names the end, and it no longer comes.
    const named = await previewParents(f.h.db, move)
    expect(named.explanation.join(' ')).includes('stops playing')
    await place(f.playoffs, null)
    expect(await answer(named)).equals(stale)
    await place(f.playoffs, season)
    // A request stored before reviews held what ends says nothing of it.
    const { [`stopsPlaying:${f.teamA}:${f.divisionA}`]: end, ...older } =
      named.expected
    expect(end).equals('yes')
    expect(await answer({ ...named, expected: older })).equals(stale)
    expect(await places(f.teamA)).deep.equals(before)
    // A link that ends no play stands, whatever season its division joins.
    await place(f.playoffs, null)
    await place(f.divisionA, null)
    const joins = await previewParents(f.h.db, move.slice(1))
    await place(f.playoffs, season)
    await applyParents(f.h.db, [actor(101), actor(103)], joins)
    expect(await places(f.teamA)).deep.equals({
      ...before,
      [f.playoffs]: 'managed plays'
    })
  })

  it('writes nothing for an attach that a later action undoes', async () => {
    const before = await places(f.teamA)
    for (const undo of [
      team('detach', f.teamA, f.playoffs),
      // Out of its league, it stops managing the teams that stay in it.
      league('detach', f.playoffs)
    ]) {
      const said = await save([team('attach', f.teamA, f.playoffs), undo])
      expect(said.join(' ')).not.includes('plays in')
      expect(said[0]).includes('Competition memberships, rosters')
      expect(await places(f.teamA)).deep.equals(before)
    }
  })
})
