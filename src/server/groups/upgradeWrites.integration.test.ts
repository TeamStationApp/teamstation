import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { accountTestPicture } from '../../test/accountHarness'
import {
  demoLocality,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'

describe('unresolved cutover gates new hierarchy writes while retained routes remain usable', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    await f.h.db
      .insertInto('teams')
      .values({
        id: 'tem_demo_unresolved_owner',
        name: 'Demo unresolved owner'
      })
      .execute()
    await f.h.db
      .updateTable('system_settings')
      .set({ value: false })
      .where('key', '=', 'creation.hierarchyReady')
      .execute()
    await f.h.db
      .insertInto('memberships')
      .values({
        id: 'mem_demo_legacy_player',
        team_id: f.teamA,
        user_id: userIdOfGumbo(106),
        role: 'member',
        is_player: true
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  it('permits retained song deletion, team logo and player headshot in production router order', async () => {
    expect(
      (
        await f.h.request(
          'DELETE',
          `/teams/${f.teamA}/players/${userIdOfGumbo(106)}/walk-up-song`,
          undefined,
          101
        )
      ).status
    ).equals(204)
    for (const path of [
      `/teams/${f.teamA}/logo`,
      `/teams/${f.teamA}/players/${userIdOfGumbo(106)}/avatar`
    ]) {
      const response = await f.h.request(
        'PUT',
        path,
        { image: accountTestPicture, source: 'upload' },
        101
      )
      expect(response.status, path).equals(200)
      expect(await response.json()).property('stored', true)
    }
    expect(
      (
        await f.h.db
          .selectFrom('system_settings')
          .select('value')
          .where('key', '=', 'creation.hierarchyReady')
          .executeTakeFirstOrThrow()
      ).value
    ).equals(false)
  })
  it('still blocks every new creation route, including Express case and trailing-slash variants', async () => {
    for (const path of [
      '/teams',
      '/Teams/',
      '/leagues',
      '/Leagues/',
      '/divisions',
      '/Divisions/'
    ]) {
      const response = await f.h.request(
        'POST',
        path,
        {
          name: 'Demo blocked creation',
          locality: demoLocality,
          startsOn: '2027-03-01',
          endsOn: '2027-05-31',
          timezone: 'UTC',
          idempotencyKey: 'blocked-' + path
        },
        101
      )
      expect(response.status, path).equals(503)
    }
    expect(
      (
        await f.h.request(
          'POST',
          '/parent-previews',
          {
            actions: [
              {
                operation: 'detach',
                parent: { kind: 'division', id: f.divisionA },
                child: { kind: 'team', id: f.teamA }
              }
            ]
          },
          101
        )
      ).status
    ).equals(503)
    expect(
      (
        await f.h.request(
          'DELETE',
          `/divisions/${f.divisionB}/memberships/${f.teamA}`,
          undefined,
          101
        )
      ).status
    ).equals(503)
  })
})

describe('a division linked to a league through PUT /parent-links', function () {
  this.timeout(60000)
  const FALL = 'szn_upgrade_fall'
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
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
    // League A's administrator runs the standalone division too, so one
    // person links the two.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(101),
        scope_type: 'division',
        scope_id: f.standaloneDivision,
        role: 'admin',
        granted_by: userIdOfGumbo(103)
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  const action = (
    operation: 'attach' | 'detach',
    seasonId?: string
  ): Record<string, unknown> => ({
    operation,
    child: { kind: 'division', id: f.standaloneDivision },
    parent: { kind: 'league', id: f.leagueA },
    ...(seasonId == null ? {} : { seasonId })
  })
  /** Previews the actions, then links them as previewed. */
  const link = async (
    actions: Array<Record<string, unknown>>
  ): Promise<Response> => {
    const preview = await f.h.request(
      'POST',
      '/parent-previews',
      { actions },
      101
    )
    if (preview.status !== 200) return preview
    const { expected } = (await preview.json()) as { expected: unknown }
    return await f.h.request('PUT', '/parent-links', { actions, expected }, 101)
  }
  const standalone = async (): Promise<Record<string, unknown>> =>
    await f.h.db
      .selectFrom('divisions')
      .select(['league_id', 'season_id', 'dates_overridden', 'timezone'])
      .select(eb => [
        eb
          .fn<string>('to_char', ['starts_on', eb.val('YYYY-MM-DD')])
          .as('startsOn'),
        eb.fn<string>('to_char', ['ends_on', eb.val('YYYY-MM-DD')]).as('endsOn')
      ])
      .where('id', '=', f.standaloneDivision)
      .executeTakeFirstOrThrow()
  const datedRequest = async (key: string): Promise<string> => {
    const response = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: f.teamB,
        divisionId: f.standaloneDivision,
        sender: { kind: 'division', id: f.standaloneDivision },
        idempotencyKey: key
      },
      103
    )
    expect(response.status).equals(201)
    return ((await response.json()) as { id: string }).id
  }
  const status = async (id: string): Promise<string> =>
    (
      await f.h.db
        .selectFrom('group_requests')
        .select('status')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).status

  it("puts the division in the season named, on the season's dates", async () => {
    const asked = await datedRequest('upgrade-season-dated')
    const linked = await link([action('attach', FALL)])
    expect(linked.status).equals(200)
    expect(await standalone()).deep.equals({
      league_id: f.leagueA,
      season_id: FALL,
      dates_overridden: false,
      timezone: 'America/Los_Angeles',
      startsOn: '2028-09-01',
      endsOn: '2028-11-30'
    })
    expect(await status(asked)).equals('superseded')
    const detail = (await (
      await f.h.request('GET', `/divisions/${f.standaloneDivision}`)
    ).json()) as { group: Record<string, unknown> }
    expect(detail.group).deep.include({
      season: { id: FALL, name: 'Fall 2028' },
      datesOverridden: false,
      endsOn: '2028-11-30'
    })
  })

  it("refuses another league's season, one there is not, and a team already in another division of the season, changing nothing", async () => {
    // A season of League B, and League A's Demo Regular put in Fall 2028.
    await f.h.db
      .insertInto('seasons')
      .values({
        id: 'szn_upgrade_other',
        league_id: f.leagueB,
        name: 'Tournament 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: FALL })
      .where('id', '=', f.divisionA)
      .execute()
    const before = await standalone()
    const elsewhere = await link([action('attach', 'szn_upgrade_other')])
    expect(elsewhere.status).equals(409)
    expect(await elsewhere.json()).property(
      'message',
      'That season belongs to another league'
    )
    const missing = await link([action('attach', 'szn_missing')])
    expect(missing.status).equals(404)
    expect(await missing.json()).property(
      'message',
      'Choose a season of this league'
    )
    // The Hawks play in Demo Regular already, which manages them.
    await f.h.db
      .insertInto('division_teams')
      .values({
        team_id: f.teamA,
        division_id: f.standaloneDivision,
        active: true
      })
      .execute()
    const asked = await datedRequest('upgrade-season-conflict')
    const twice = await link([action('attach', FALL)])
    expect(twice.status).equals(409)
    // The team and the division it already plays in, by name.
    expect(await twice.json()).property(
      'message',
      'Demo Hawks already plays in Demo Regular this season'
    )
    expect(await standalone()).deep.equals(before)
    expect(await status(asked)).equals('pending')
  })

  it('leaves a division linked with no season in none, and a detach clears a season and its override and keeps the dates', async () => {
    const seasons = async (): Promise<number> =>
      (await f.h.db.selectFrom('seasons').select('id').execute()).length
    const held = await seasons()
    expect((await link([action('attach')])).status).equals(200)
    expect(await standalone()).deep.equals({
      league_id: f.leagueA,
      season_id: null,
      dates_overridden: false,
      timezone: 'UTC',
      startsOn: '2027-03-01',
      endsOn: '2027-05-31'
    })
    expect(await seasons()).equals(held)
    expect((await link([action('detach')])).status).equals(200)
    // Linked into Fall 2028, then its own end: away from the league, its
    // season and override go and its dates stay its own.
    expect((await link([action('attach', FALL)])).status).equals(200)
    expect(
      (
        await f.h.request(
          'PUT',
          `/groups/division/${f.standaloneDivision}`,
          { endsOn: '2028-12-15' },
          101
        )
      ).status
    ).equals(200)
    expect(await standalone()).deep.include({
      season_id: FALL,
      dates_overridden: true
    })
    expect((await link([action('detach')])).status).equals(200)
    expect(await standalone()).deep.equals({
      league_id: null,
      season_id: null,
      dates_overridden: false,
      timezone: 'America/Los_Angeles',
      startsOn: '2028-09-01',
      endsOn: '2028-12-15'
    })
  })
})
