import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { type GroupFixture, groupFixture } from '../../test/groupFixtures'

describe('immutable parent-division invitation time frames', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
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
  it("sets a league division's override with its own dates, and drops it for the season's", async () => {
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
