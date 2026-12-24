import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'

describe('one division per team per season when a request is accepted', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    // Demo Eagles play in Demo Regular, and League A's administrators have
    // put Demo Regular and Demo Playoffs in one season.
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamB, division_id: f.divisionA, active: true })
      .execute()
    await f.h.db
      .insertInto('seasons')
      .values({
        id: 'szn_conflict_spring',
        league_id: f.leagueA,
        name: 'Spring 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: 'szn_conflict_spring' })
      .where('id', 'in', [f.divisionA, f.playoffs])
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  /** Demo Playoffs asks Demo Eagles in. */
  const ask = async (
    key: string,
    user = 101,
    sender: { kind: 'division' | 'team'; id: string } = {
      kind: 'division',
      id: f.playoffs
    },
    confirmBoth = false
  ): Promise<Response> =>
    await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: f.teamB,
        divisionId: f.playoffs,
        sender,
        confirmBoth,
        idempotencyKey: key
      },
      user
    )
  const memberships = async (): Promise<unknown[]> =>
    await f.h.db
      .selectFrom('division_teams')
      .select(['division_id', 'active'])
      .where('team_id', '=', f.teamB)
      .orderBy('division_id')
      .execute()

  it('answers the accept with the 409 and leaves the request pending', async () => {
    const sent = await ask('conflict-accept')
    expect(sent.status).equals(201)
    const { id } = (await sent.json()) as { id: string }
    const before = await memberships()
    const refused = await f.h.request(
      'POST',
      `/relationship-requests/${id}/accept`,
      {},
      102
    )
    expect(refused.status).equals(409)
    expect(await refused.json()).deep.include({
      code: 'conflict',
      message: 'This team already plays in Demo Regular this season'
    })
    expect(await memberships()).deep.equals(before)
    const request = await f.h.db
      .selectFrom('group_requests')
      .select('status')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(request.status).equals('pending')
    expect(
      await f.h.db
        .selectFrom('group_request_sides')
        .select('approved_by')
        .where('request_id', '=', id)
        .where('scope_type', '=', 'team')
        .executeTakeFirstOrThrow()
    ).property('approved_by', null)
    // Once the team has left Demo Regular, the same request is accepted.
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamB)
      .where('division_id', '=', f.divisionA)
      .execute()
    const accepted = await f.h.request(
      'POST',
      `/relationship-requests/${id}/accept`,
      {},
      102
    )
    expect(await accepted.json()).property('status', 'accepted')
    expect(await memberships()).deep.include({
      division_id: f.playoffs,
      active: true
    })
  })

  it('refuses a team back into a division it had left, keeping its row as it was', async () => {
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamB, division_id: f.playoffs, active: false })
      .execute()
    const sent = await ask('conflict-rejoin')
    const { id } = (await sent.json()) as { id: string }
    const before = await memberships()
    const refused = await f.h.request(
      'POST',
      `/relationship-requests/${id}/accept`,
      {},
      102
    )
    expect(refused.status).equals(409)
    expect(await memberships()).deep.equals(before)
  })

  it('refuses a request both sides confirm at once, storing nothing', async () => {
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(102),
        scope_type: 'division',
        scope_id: f.playoffs,
        role: 'admin',
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    const before = await memberships()
    const refused = await ask(
      'conflict-confirm-both',
      102,
      { kind: 'team', id: f.teamB },
      true
    )
    expect(refused.status).equals(409)
    expect(await refused.json()).property(
      'message',
      'This team already plays in Demo Regular this season'
    )
    expect(await memberships()).deep.equals(before)
    expect(
      await f.h.db
        .selectFrom('creation_idempotency')
        .select('key')
        .where('key', '=', 'conflict-confirm-both')
        .execute()
    ).length(0)
  })
})
