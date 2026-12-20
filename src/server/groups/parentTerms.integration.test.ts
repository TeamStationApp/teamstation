import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { seasonRoutes } from '../routes/seasons'

describe('immutable parent-division invitation time frames', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    // With the season routes, whose date edits reach pending requests too.
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
    })
  })
  afterEach(async () => {
    await f?.h.close()
  })
  it('displays the snapshotted dates/zone, supersedes changed terms and requires fresh recipient consent after resend', async () => {
    const response = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        sender: { kind: 'league', id: f.leagueA },
        kind: 'parent',
        actions: [
          {
            operation: 'attach',
            child: { kind: 'division', id: f.standaloneDivision },
            parent: { kind: 'league', id: f.leagueA }
          }
        ],
        idempotencyKey: 'parent-period-original'
      },
      101
    )
    expect(response.status).equals(201)
    const { id } = (await response.json()) as { id: string }
    const before = (await (
      await f.h.request('GET', `/me/notifications/${id}`, undefined, 103)
    ).json()) as { description: string }
    expect(before.description).includes('2027')
    expect(before.description).includes('UTC')
    expect(
      (
        await f.h.request(
          'PUT',
          `/groups/division/${f.standaloneDivision}`,
          {
            startsOn: '2028-06-01',
            endsOn: '2028-08-31',
            timezone: 'America/New_York'
          },
          103
        )
      ).status
    ).equals(200)
    // A division with no league has no season: its dates are simply its own.
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select(['season_id', 'dates_overridden'])
        .where('id', '=', f.standaloneDivision)
        .executeTakeFirstOrThrow()
    ).deep.equals({ season_id: null, dates_overridden: false })
    const old = await f.h.request(
      'POST',
      `/relationship-requests/${id}/accept`,
      {},
      103
    )
    expect(await old.json()).property('status', 'superseded')
    const resent = await f.h.request(
      'POST',
      `/relationship-requests/${id}/resend`,
      { idempotencyKey: 'parent-period-resent' },
      101
    )
    expect(resent.status).equals(201)
    const next = (await resent.json()) as { id: string }
    const current = (await (
      await f.h.request('GET', `/me/notifications/${next.id}`, undefined, 103)
    ).json()) as { description: string }
    expect(current.description).includes('2028')
    expect(current.description).includes('America/New_York')
    expect(
      (
        await f.h.db
          .selectFrom('divisions')
          .select('league_id')
          .where('id', '=', f.standaloneDivision)
          .executeTakeFirstOrThrow()
      ).league_id
    ).equals(null)
    expect(
      await (
        await f.h.request(
          'POST',
          `/relationship-requests/${next.id}/accept`,
          {},
          103
        )
      ).json()
    ).property('status', 'accepted')
  })
  it('also rejects a stale parent preview when a direct writer changes the division terms without the settings endpoint', async () => {
    const sent = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        sender: { kind: 'league', id: f.leagueA },
        kind: 'parent',
        actions: [
          {
            operation: 'attach',
            child: { kind: 'division', id: f.standaloneDivision },
            parent: { kind: 'league', id: f.leagueA }
          }
        ],
        idempotencyKey: 'parent-direct-period-edit'
      },
      101
    )
    const { id } = (await sent.json()) as { id: string }
    await f.h.db
      .updateTable('divisions')
      .set({ timezone: 'America/New_York' })
      .where('id', '=', f.standaloneDivision)
      .execute()
    const accepted = await f.h.request(
      'POST',
      `/relationship-requests/${id}/accept`,
      {},
      103
    )
    expect(accepted.status).equals(409)
    expect(
      (
        await f.h.db
          .selectFrom('divisions')
          .select('league_id')
          .where('id', '=', f.standaloneDivision)
          .executeTakeFirstOrThrow()
      ).league_id
    ).equals(null)
  })
  it("states a season's dates on a request linking a division into it, and an edit of them, not a rename, supersedes it", async () => {
    const created = await f.h.request(
      'POST',
      '/seasons',
      {
        leagueId: f.leagueA,
        name: 'Fall 2028',
        startsOn: '2028-09-01',
        endsOn: '2028-11-30',
        timezone: 'America/Los_Angeles',
        idempotencyKey: 'parent-terms-fall-2028'
      },
      101
    )
    expect(created.status).equals(201)
    const season = ((await created.json()) as { id: string }).id
    const ask = async (key: string): Promise<string> => {
      const sent = await f.h.request(
        'POST',
        '/relationship-requests',
        {
          sender: { kind: 'league', id: f.leagueA },
          kind: 'parent',
          actions: [
            {
              operation: 'attach',
              child: { kind: 'division', id: f.standaloneDivision },
              parent: { kind: 'league', id: f.leagueA },
              seasonId: season
            }
          ],
          idempotencyKey: key
        },
        101
      )
      expect(sent.status).equals(201)
      return ((await sent.json()) as { id: string }).id
    }
    const status = async (id: string): Promise<string> =>
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).status
    const id = await ask('parent-terms-into-fall')
    // The division takes the season's dates, so those are what it states.
    const shown = (await (
      await f.h.request('GET', `/me/notifications/${id}`, undefined, 103)
    ).json()) as { description: string }
    expect(shown.description).includes('takes Fall 2028’s dates')
    expect(shown.description).includes('2028')
    expect(shown.description).includes('America/Los_Angeles')
    expect(shown.description).not.includes('reference time frame')
    const edit = async (body: object): Promise<void> => {
      expect(
        (await f.h.request('PUT', `/seasons/${season}`, body, 101)).status
      ).equals(200)
    }
    await edit({ name: 'Autumn 2028' })
    expect(await status(id)).equals('pending')
    await edit({ endsOn: '2028-12-15' })
    expect(await status(id)).equals('superseded')
    const old = await f.h.request(
      'POST',
      `/relationship-requests/${id}/accept`,
      {},
      103
    )
    expect(await old.json()).property('status', 'superseded')
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select(['league_id', 'season_id'])
        .where('id', '=', f.standaloneDivision)
        .executeTakeFirstOrThrow()
    ).deep.equals({ league_id: null, season_id: null })
    // The timezone alone counts too; one asked on the new dates is accepted
    // into them.
    const zoned = await ask('parent-terms-into-autumn')
    await edit({ timezone: 'America/Denver' })
    expect(await status(zoned)).equals('superseded')
    const next = await ask('parent-terms-into-autumn-denver')
    expect(
      await (
        await f.h.request(
          'POST',
          `/relationship-requests/${next}/accept`,
          {},
          103
        )
      ).json()
    ).property('status', 'accepted')
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select([
          'season_id',
          'timezone',
          sql<string>`ends_on::text`.as('ends_on')
        ])
        .where('id', '=', f.standaloneDivision)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      season_id: season,
      timezone: 'America/Denver',
      ends_on: '2028-12-15'
    })
  })
  it("sets a league division's override with its own dates, and drops it for the season's", async () => {
    // League A's administrator makes a season on Demo Regular's dates and
    // moves it in: made in no season, it has no season's dates to override.
    const created = await f.h.request(
      'POST',
      '/seasons',
      {
        leagueId: f.leagueA,
        name: 'Spring 2027',
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC',
        idempotencyKey: 'parent-terms-spring-2027'
      },
      101
    )
    expect(created.status).equals(201)
    const season = ((await created.json()) as { id: string }).id
    expect(
      (
        await f.h.request(
          'PUT',
          `/groups/division/${f.divisionA}`,
          { seasonId: season },
          101
        )
      ).status
    ).equals(200)
    const sent = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        sender: { kind: 'division', id: f.divisionA },
        kind: 'parent',
        actions: [
          {
            operation: 'attach',
            child: { kind: 'team', id: f.standaloneTeam },
            parent: { kind: 'division', id: f.divisionA }
          }
        ],
        idempotencyKey: 'parent-season-override'
      },
      101
    )
    expect(sent.status).equals(201)
    const { id } = (await sent.json()) as { id: string }
    const division = async (): Promise<{
      dates_overridden: boolean
      ends_on: string
    }> =>
      await f.h.db
        .selectFrom('divisions')
        .select(['dates_overridden', sql<string>`ends_on::text`.as('ends_on')])
        .where('id', '=', f.divisionA)
        .executeTakeFirstOrThrow()
    expect(
      (
        await f.h.request(
          'PUT',
          `/groups/division/${f.divisionA}`,
          { endsOn: '2027-06-30' },
          101
        )
      ).status
    ).equals(200)
    expect(await division()).deep.equals({
      dates_overridden: true,
      ends_on: '2027-06-30'
    })
    const status = async (): Promise<string> =>
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).status
    expect(await status()).equals('superseded')
    const resent = await f.h.request(
      'POST',
      `/relationship-requests/${id}/resend`,
      { idempotencyKey: 'parent-season-override-resent' },
      101
    )
    expect(resent.status).equals(201)
    const next = ((await resent.json()) as { id: string }).id
    const dropped = await f.h.request(
      'PUT',
      `/groups/division/${f.divisionA}`,
      { datesOverridden: false },
      101
    )
    expect(dropped.status).equals(200)
    expect(await dropped.json()).deep.include({
      datesOverridden: false,
      endsOn: '2027-05-31'
    })
    expect(await division()).deep.equals({
      dates_overridden: false,
      ends_on: '2027-05-31'
    })
    // The resent terms named the overridden end, which no longer applies.
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', next)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('superseded')
  })
})
