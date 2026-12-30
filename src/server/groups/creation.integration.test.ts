import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import {
  asCreateGroup,
  asGroupKind,
  asGroupRef
} from '../../common/groupCreation'
import { userIdOfGumbo } from '../../common/userId'
import { accountTestPicture } from '../../test/accountHarness'
import {
  demoLocality,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { afterCommitsSettled } from '../db/atomic'

describe('minimal group creation HTTP service', function () {
  this.timeout(60000)
  let f: GroupFixture
  before(async () => {
    f = await groupFixture()
  })
  after(async () => {
    await f?.h.close()
  })
  it('has a team made in a division managed by it and playing in it, with explicit fixture administration and independent locality', async () => {
    const { h, teamA, divisionA, leagueA } = f
    expect(
      await h.db
        .selectFrom('division_teams')
        .select(['division_id', 'active'])
        .where('team_id', '=', teamA)
        .execute()
    ).deep.equals([{ division_id: divisionA, active: true }])
    expect(
      await h.db
        .selectFrom('teams')
        .select(['league_id', 'locality'])
        .where('id', '=', teamA)
        .executeTakeFirstOrThrow()
    ).deep.equals({ league_id: leagueA, locality: demoLocality })
    expect(
      await h.db
        .selectFrom('division_team_parents')
        .selectAll()
        .where('team_id', '=', teamA)
        .where('division_id', '=', divisionA)
        .execute()
    ).length(1)
    expect(
      await h.db
        .selectFrom('scope_roles')
        .selectAll()
        .where('scope_id', '=', teamA)
        .where('role', '=', 'admin')
        .execute()
    ).length(1)
  })
  it('releases the picture it uploaded when the creation does not commit', async () => {
    for (const route of ['/leagues', '/teams'] as const) {
      const key = `rolled-back-picture${route.replace('/', '-')}`
      const name = `Demo Rolled Back ${route.slice(1)}`
      const before = new Set(f.h.objects.keys())
      // The same retry key is taken while the picture is uploaded: the
      // creation's last statement fails, and its transaction rolls back.
      f.h.controls.beforePut = async () => {
        await f.h.db
          .insertInto('creation_idempotency')
          .values({
            user_id: userIdOfGumbo(101),
            key,
            body_hash: 'taken',
            response: {}
          })
          .execute()
      }
      const failed = await f.h.request('POST', route, {
        name,
        locality: demoLocality,
        picture: { image: accountTestPicture },
        idempotencyKey: key
      })
      expect(failed.status, await failed.text()).not.lessThan(400)
      expect(f.h.controls.beforePut).equals(undefined)
      await afterCommitsSettled()
      expect(
        [...f.h.objects.keys()].filter(held => !before.has(held))
      ).deep.equals([])
      const table = route === '/leagues' ? 'leagues' : 'teams'
      expect(
        await f.h.db
          .selectFrom(table)
          .select('id')
          .where('name', '=', name)
          .execute()
      ).deep.equals([])
    }
  })
  it('preserves retry identity and rejects changed details, missing locality and unauthorized context', async () => {
    const body = {
      name: 'Demo Retry',
      locality: demoLocality,
      idempotencyKey: 'repeat-create'
    }
    const first = await f.h.request('POST', '/teams', body)
    const again = await f.h.request('POST', '/teams', body)
    expect(await again.json()).deep.equals(await first.json())
    expect(
      (await f.h.request('POST', '/teams', { ...body, name: 'Other' })).status
    ).equals(409)
    expect(
      (
        await f.h.request('POST', '/teams', {
          name: 'Missing',
          idempotencyKey: 'missing-locality'
        })
      ).status
    ).equals(400)
    expect(
      (
        await f.h.request('POST', '/teams', {
          ...body,
          idempotencyKey: 'forbidden-parent',
          parent: { kind: 'division', id: f.divisionB }
        })
      ).status
    ).equals(403)
    expect(
      (
        await f.h.request(
          'POST',
          '/leagues',
          { ...body, idempotencyKey: 'no-session' },
          null
        )
      ).status
    ).equals(401)
  })
  it('lets a placeholder team be created without a location, and nothing else', async () => {
    const placeholder = async (
      name: string,
      locality?: typeof demoLocality
    ): Promise<string> => {
      const response = await f.h.request('POST', '/teams', {
        name,
        idempotencyKey: `placeholder-${name}`,
        external: true,
        custodian: { kind: 'team', id: f.teamA },
        ...(locality == null ? {} : { locality })
      })
      expect(response.status, await response.clone().text()).equals(201)
      return ((await response.json()) as { id: string }).id
    }
    const unplaced = await placeholder('Demo Unplaced')
    const placed = await placeholder('Demo Placed', demoLocality)
    const stored = await f.h.db
      .selectFrom('teams')
      .select(['id', 'locality', 'kind'])
      .where('id', 'in', [unplaced, placed])
      .orderBy('name', 'desc')
      .execute()
    expect(stored).deep.equals([
      { id: unplaced, locality: null, kind: 'external' },
      { id: placed, locality: demoLocality, kind: 'external' }
    ])
    for (const body of [
      { kind: 'team', name: 'Demo Full', idempotencyKey: 'full-no-place' },
      { kind: 'league', name: 'Demo League', idempotencyKey: 'league-no-place' }
    ])
      expect(() => asCreateGroup(body)).throws(TypeError)
    expect(
      asCreateGroup({
        kind: 'team',
        name: 'Demo Unplaced',
        idempotencyKey: 'unplaced-key',
        external: true,
        custodian: { kind: 'team', id: f.teamA }
      })
    ).not.have.property('locality')
  })
  it("creates a division in a season of its league, on the season's dates", async () => {
    const { h, leagueA, divisionB } = f
    await h.db
      .insertInto('seasons')
      .values({
        id: 'szn_creation_fall',
        league_id: leagueA,
        name: 'Fall 2028',
        starts_on: '2028-09-01',
        ends_on: '2028-11-30',
        timezone: 'America/Los_Angeles'
      })
      .execute()
    const create = async (
      body: Record<string, unknown>,
      key: string
    ): Promise<Response> =>
      await h.request(
        'POST',
        '/divisions',
        {
          name: 'Demo Fall Majors',
          locality: demoLocality,
          parent: { kind: 'league', id: leagueA },
          seasonId: 'szn_creation_fall',
          idempotencyKey: `season-division-${key}`,
          ...body
        },
        101
      )
    // The form sends its timezone either way; the season's applies.
    const created = await create({ timezone: 'UTC' }, 'created')
    expect(created.status).equals(201)
    const { id } = (await created.json()) as { id: string }
    expect(
      await h.db
        .selectFrom('divisions')
        .select([
          'league_id',
          'season_id',
          'dates_overridden',
          'timezone',
          'year'
        ])
        .select(eb => [
          eb
            .fn<string>('to_char', ['starts_on', eb.val('YYYY-MM-DD')])
            .as('startsOn'),
          eb
            .fn<string>('to_char', ['ends_on', eb.val('YYYY-MM-DD')])
            .as('endsOn')
        ])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      league_id: leagueA,
      season_id: 'szn_creation_fall',
      dates_overridden: false,
      timezone: 'America/Los_Angeles',
      year: 2028,
      startsOn: '2028-09-01',
      endsOn: '2028-11-30'
    })
    let refusals = 0
    // A season of League B, whose Demo Tournament is in it.
    const otherSeason = 'szn_creation_other'
    await h.db
      .insertInto('seasons')
      .values({
        id: otherSeason,
        league_id: f.leagueB,
        name: 'Tournament 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await h.db
      .updateTable('divisions')
      .set({ season_id: otherSeason })
      .where('id', '=', divisionB)
      .execute()
    for (const [body, message] of [
      [{ parent: undefined }, 'Choose a season of this league'],
      [{ seasonId: otherSeason }, 'Choose a season of this league'],
      [{ seasonId: 'szn_missing' }, 'Choose a season of this league'],
      [{ seasonId: 'sea_x' }, 'Choose a season of this league'],
      [
        { startsOn: '2028-09-01', endsOn: '2028-11-30' },
        "A division in a season takes the season's dates"
      ]
    ] as Array<[Record<string, unknown>, string]>) {
      const refused = await create(body, `refused-${++refusals}`)
      expect(refused.status, JSON.stringify(body)).equals(400)
      expect(await refused.json()).property('message', message)
    }
    expect(
      await h.db
        .selectFrom('divisions')
        .select('id')
        .where('name', '=', 'Demo Fall Majors')
        .execute()
    ).length(1)
    // With a league and no season, the division reports to its league in
    // none, on its own dates, and no season is made; with no league, it has
    // none either.
    const seasons = async (): Promise<number> =>
      (await h.db.selectFrom('seasons').select('id').execute()).length
    const held = await seasons()
    const own = await h.request(
      'POST',
      '/divisions',
      {
        name: 'Demo Own Season',
        locality: demoLocality,
        startsOn: '2027-06-01',
        endsOn: '2027-08-31',
        timezone: 'UTC',
        parent: { kind: 'league', id: leagueA },
        idempotencyKey: 'season-division-own'
      },
      101
    )
    expect(own.status).equals(201)
    const ownId = ((await own.json()) as { id: string }).id
    expect(
      await h.db
        .selectFrom('divisions')
        .select(['league_id', 'season_id', 'dates_overridden'])
        .select(eb =>
          eb
            .fn<string>('to_char', ['starts_on', eb.val('YYYY-MM-DD')])
            .as('startsOn')
        )
        .where('id', '=', ownId)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      league_id: leagueA,
      season_id: null,
      dates_overridden: false,
      startsOn: '2027-06-01'
    })
    expect(await seasons()).equals(held)
    expect(
      (
        await h.db
          .selectFrom('divisions')
          .select('season_id')
          .where('id', '=', f.standaloneDivision)
          .executeTakeFirstOrThrow()
      ).season_id
    ).equals(null)
  })
  it('validates kind, names, dates, timezone, picture and permitted parent kinds', () => {
    expect(() => asGroupKind('player')).throws(TypeError)
    expect(() => asGroupRef({ kind: 'team', id: '' })).throws(TypeError)
    expect(() => asCreateGroup(null)).throws(TypeError)
    const division = {
      kind: 'division',
      name: 'Demo One Day',
      startsOn: '2027-05-01',
      endsOn: '2027-05-01',
      timezone: 'UTC',
      idempotencyKey: 'one-day-division'
    }
    expect(asCreateGroup(division).startsOn).equals('2027-05-01')
    for (const raw of [
      { ...division, startsOn: 'bad' },
      { ...division, startsOn: '2027-02-30' },
      { ...division, endsOn: '2027-04-30' },
      { ...division, timezone: 'Bad/Time' },
      { ...division, parent: { kind: 'division', id: 's' } },
      { ...division, picture: { catalogId: 'baseball', image: {} } },
      { ...division, idempotencyKey: 'x' }
    ])
      expect(() => asCreateGroup(raw)).throws(TypeError)
  })
})
