import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  addApiKey,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { hashToken, makeToken } from '../auth/tokens'
import { setScopeRoles } from '../invites/people'
import { createRelationshipRequest } from './requests'

describe('two-sided relationship invitations and shared inbox', function () {
  this.timeout(60000)
  let f: GroupFixture
  before(async () => {
    f = await groupFixture()
  })
  after(async () => {
    await f?.h.close()
  })
  async function participation(key: string, user = 102): Promise<string> {
    const response = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: f.teamA,
        divisionId: f.divisionB,
        sender: { kind: 'division', id: f.divisionB },
        idempotencyKey: key
      },
      user
    )
    expect(response.status).equals(201)
    return ((await response.json()) as { id: string }).id
  }
  it('records sending as consent, accepts once for the other side and creates only competition membership', async () => {
    const id = await participation('participation-first')
    const requests = await f.h.request(
      'GET',
      '/me/notifications',
      undefined,
      101
    )
    expect(requests.status).equals(200)
    const body = (await requests.json()) as {
      items: Array<{ requestId: string; title: string }>
      hasPending: boolean
    }
    expect(body.hasPending).equals(true)
    expect(body.items[0].requestId).equals(id)
    expect(body.items[0].title).includes('Demo Hawks')
    // The sender is named as they are now, the groups as they were sent.
    const read = async (): Promise<{ title: string; description: string }> =>
      (await (
        await f.h.request('GET', `/me/notifications/${id}`, undefined, 101)
      ).json()) as { title: string; description: string }
    const shown = await read()
    expect(shown.description).includes('Lou Gehrig from Demo Tournament')
    const renameBoth = async (person: string, team: string): Promise<void> => {
      await f.h.db
        .updateTable('users')
        .set({ display_name: person })
        .where('id', '=', userIdOfGumbo(102))
        .execute()
      await f.h.db
        .updateTable('teams')
        .set({ name: team })
        .where('id', '=', f.teamA)
        .execute()
    }
    await renameBoth('Ken Griffey', 'Demo Renamed Hawks')
    expect(await read()).deep.include({
      title: shown.title,
      description: shown.description.replace('Lou Gehrig', 'Ken Griffey')
    })
    await renameBoth('Lou Gehrig', 'Demo Hawks')
    expect(
      (await f.h.request('GET', '/me/notifications', undefined, 106)).status
    ).equals(200)
    expect(
      (
        (await (
          await f.h.request('GET', '/me/notifications', undefined, 106)
        ).json()) as { hasPending: boolean }
      ).hasPending
    ).equals(false)
    await f.h.request('PUT', `/me/notifications/${id}/viewed`, {}, 101)
    expect(
      (
        (await (
          await f.h.request('GET', '/me/notifications/summary', undefined, 101)
        ).json()) as { hasPending: boolean }
      ).hasPending
    ).equals(true)
    const accepted = await f.h.request(
      'POST',
      `/relationship-requests/${id}/accept`,
      {},
      101
    )
    expect(((await accepted.json()) as { status: string }).status).equals(
      'accepted'
    )
    expect(
      await f.h.db
        .selectFrom('division_teams')
        .selectAll()
        .where('team_id', '=', f.teamA)
        .where('division_id', '=', f.divisionB)
        .execute()
    ).length(1)
    expect(
      await f.h.db
        .selectFrom('division_team_parents')
        .selectAll()
        .where('team_id', '=', f.teamA)
        .where('division_id', '=', f.divisionB)
        .execute()
    ).length(0)
    expect(
      (
        await f.h.request(
          'POST',
          `/relationship-requests/${id}/accept`,
          {},
          101
        )
      ).status
    ).equals(200)
  })
  it('refuses competition for no full team or no division, and an acceptance once the division’s dates move', async () => {
    const range = {
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'America/New_York'
    }
    const refusal = async (
      who: number,
      sender: { kind: 'division' | 'team'; id: string },
      teamId: string,
      divisionId: string
    ): Promise<unknown> => {
      try {
        await createRelationshipRequest(f.h.db, actor(who), {
          sender,
          terms: { kind: 'participation', teamId, divisionId, range },
          confirmBoth: false,
          idempotencyKey: `participation-refused-${teamId}-${divisionId}`
        })
      } catch (error) {
        return error
      }
      throw new Error('expected a refusal')
    }
    expect(
      await refusal(
        102,
        { kind: 'division', id: f.divisionB },
        'missingTeam',
        f.divisionB
      )
    ).deep.include({
      code: 'notFound',
      message: 'Choose a full TeamStation team for division membership'
    })
    expect(
      await refusal(
        101,
        { kind: 'team', id: f.teamA },
        f.teamA,
        'missingDivision'
      )
    ).deep.include({ code: 'notFound' })
    const id = await participation('participation-moved-dates')
    const division = await f.h.db
      .selectFrom('divisions')
      .select('ends_on')
      .where('id', '=', f.divisionB)
      .executeTakeFirstOrThrow()
    await f.h.db
      .updateTable('divisions')
      .set({ ends_on: '2099-12-31' })
      .where('id', '=', f.divisionB)
      .execute()
    try {
      const accepted = await f.h.request(
        'POST',
        `/relationship-requests/${id}/accept`,
        {},
        101
      )
      expect(accepted.status).equals(409)
      expect(((await accepted.json()) as { message: string }).message).equals(
        'The division time frame changed. Send a fresh invitation.'
      )
    } finally {
      await f.h.db
        .updateTable('divisions')
        .set({ ends_on: division.ends_on })
        .where('id', '=', f.divisionB)
        .execute()
    }
  })
  it('enforces seven days exactly and sender withdrawal/resend invalidates old actions', async () => {
    const id = await participation('boundary-before')
    f.advance(7 * 24 * 3600 * 1000 - 1)
    expect(
      (
        (await (
          await f.h.request(
            'POST',
            `/relationship-requests/${id}/accept`,
            {},
            101
          )
        ).json()) as { status: string }
      ).status
    ).equals('accepted')
    const expired = await participation('boundary-exact')
    f.advance(7 * 24 * 3600 * 1000)
    expect(
      (
        (await (
          await f.h.request(
            'POST',
            `/relationship-requests/${expired}/accept`,
            {},
            101
          )
        ).json()) as { status: string }
      ).status
    ).equals('expired')
    const pending = await participation('withdraw-old')
    const resend = await f.h.request(
      'POST',
      `/relationship-requests/${pending}/resend`,
      { idempotencyKey: 'resend-new-key' },
      102
    )
    expect(resend.status).equals(201)
    expect(
      (
        (await (
          await f.h.request(
            'POST',
            `/relationship-requests/${pending}/accept`,
            {},
            101
          )
        ).json()) as { status: string }
      ).status
    ).equals('cancelled')
    const next = (await resend.json()) as { id: string }
    expect(next.id).not.equals(pending)
    expect(
      (
        await f.h.request(
          'POST',
          `/relationship-requests/${next.id}/withdraw`,
          {},
          101
        )
      ).status
    ).equals(403)
    expect(
      (
        await f.h.request(
          'POST',
          `/relationship-requests/${next.id}/withdraw`,
          {},
          102
        )
      ).status
    ).equals(200)
  })
  it('rejects plain users and conflicting parents while allowing a dual-admin explicit confirmation', async () => {
    expect(
      (
        await f.h.request(
          'POST',
          '/relationship-requests',
          {
            kind: 'participation',
            teamId: f.teamA,
            divisionId: f.divisionB,
            sender: { kind: 'team', id: f.teamA },
            idempotencyKey: 'no-rights-user'
          },
          106
        )
      ).status
    ).equals(403)
    const bad = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'parent',
        actions: [
          {
            operation: 'attach',
            child: { kind: 'team', id: f.teamA },
            parent: { kind: 'division', id: f.divisionB }
          }
        ],
        sender: { kind: 'division', id: f.divisionB },
        idempotencyKey: 'conflicting-parent'
      },
      102
    )
    expect(bad.status).equals(409)
    const response = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'parent',
        actions: [
          {
            operation: 'attach',
            child: { kind: 'team', id: f.teamA },
            parent: { kind: 'division', id: f.playoffs }
          }
        ],
        sender: { kind: 'team', id: f.teamA },
        confirmBoth: true,
        idempotencyKey: 'both-admin-confirm'
      },
      101
    )
    expect(response.status).equals(201)
    expect(((await response.json()) as { status: string }).status).equals(
      'accepted'
    )
  })
  it('declines for every admin, preserves stable paging and refuses lost authority', async () => {
    const first = await participation('ordered-first')
    const second = await participation('ordered-second')
    const page = (await (
      await f.h.request('GET', '/me/notifications?limit=1', undefined, 101)
    ).json()) as {
      items: Array<{ requestId: string }>
      nextCursor: string | null
      hasPending: boolean
    }
    expect(page.items).length(1)
    expect(page.nextCursor).not.equals(null)
    expect(page.hasPending).equals(true)
    const next = (await (
      await f.h.request(
        'GET',
        '/me/notifications?limit=1&cursor=' +
          encodeURIComponent(page.nextCursor!),
        undefined,
        101
      )
    ).json()) as { items: unknown[] }
    expect(next.items).length(1)
    expect(
      (
        await f.h.request(
          'POST',
          `/relationship-requests/${first}/decline`,
          {},
          101
        )
      ).status
    ).equals(200)
    expect(
      (
        (await (
          await f.h.request('GET', `/me/notifications/${first}`, undefined, 101)
        ).json()) as { status: string }
      ).status
    ).equals('declined')
    await setScopeRoles(
      f.h.db,
      'team',
      f.teamA,
      userIdOfGumbo(103),
      { admin: true, flags: [] },
      userIdOfGumbo(101)
    )
    await f.h.db
      .deleteFrom('scope_roles')
      .where('scope_type', '=', 'team')
      .where('scope_id', '=', f.teamA)
      .where('user_id', '=', userIdOfGumbo(101))
      .execute()
    // Still inherited from the real parent league/divisions, so removing one path preserves approval.
    expect(
      (
        await f.h.request(
          'POST',
          `/relationship-requests/${second}/accept`,
          {},
          101
        )
      ).status
    ).equals(200)
    expect(
      (await f.h.request('GET', '/me/notifications?limit=0', undefined, 101))
        .status
    ).equals(400)
    expect(
      (await f.h.request('GET', `/me/notifications/${first}`, undefined, 106))
        .status
    ).equals(404)
  })
})

describe('a parent request that puts a division in a league season', function () {
  this.timeout(60000)
  const FALL = 'szn_link_fall'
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
  })
  afterEach(async () => {
    await f?.h.close()
  })
  /** League A asks for the standalone division, into `seasonId` or not. */
  const ask = async (key: string, seasonId?: string): Promise<string> => {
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
            parent: { kind: 'league', id: f.leagueA },
            ...(seasonId == null ? {} : { seasonId })
          }
        ],
        idempotencyKey: key
      },
      101
    )
    expect(response.status).equals(201)
    return ((await response.json()) as { id: string }).id
  }
  const accept = async (id: string): Promise<Response> =>
    await f.h.request('POST', `/relationship-requests/${id}/accept`, {}, 103)
  const status = async (id: string): Promise<string> =>
    (
      await f.h.db
        .selectFrom('group_requests')
        .select('status')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).status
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

  it('puts the division in the season, on its dates, and supersedes what was asked on its own, the accepted request ending accepted', async () => {
    const id = await ask('season-link-accepted', FALL)
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('terms')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).terms
    ).nested.property(
      `preview.expected.season:${FALL}`,
      // Held at its league and the dates the division takes.
      JSON.stringify([
        f.leagueA,
        '2028-09-01',
        '2028-11-30',
        'America/Los_Angeles'
      ])
    )
    const dated = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: f.teamB,
        divisionId: f.standaloneDivision,
        sender: { kind: 'division', id: f.standaloneDivision },
        idempotencyKey: 'season-link-dated'
      },
      103
    )
    expect(dated.status).equals(201)
    const datedId = ((await dated.json()) as { id: string }).id
    const accepted = await accept(id)
    expect(accepted.status).equals(200)
    expect(await accepted.json()).property('status', 'accepted')
    expect(await status(id)).equals('accepted')
    expect(await standalone()).deep.equals({
      league_id: f.leagueA,
      season_id: FALL,
      dates_overridden: false,
      timezone: 'America/Los_Angeles',
      startsOn: '2028-09-01',
      endsOn: '2028-11-30'
    })
    expect(await status(datedId)).equals('superseded')
  })

  it('answers a team already playing in another division of the season with the 409, and changes nothing', async () => {
    // League A's administrators put Demo Regular in Fall 2028.
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: FALL })
      .where('id', '=', f.divisionA)
      .execute()
    // The Hawks play in Demo Regular already, which manages them.
    await f.h.db
      .insertInto('division_teams')
      .values({
        team_id: f.teamA,
        division_id: f.standaloneDivision,
        active: true
      })
      .execute()
    const id = await ask('season-link-conflict', FALL)
    const before = await standalone()
    const refused = await accept(id)
    expect(refused.status).equals(409)
    // The team and the division it already plays in, by name.
    expect(await refused.json()).property(
      'message',
      'Demo Hawks already plays in Demo Regular this season'
    )
    expect(await status(id)).equals('pending')
    expect(await standalone()).deep.equals(before)
    expect(before).property('league_id', null)
  })

  it('still accepts a request stored with no season, which leaves the division in none', async () => {
    const id = await ask('season-link-none')
    const terms = (
      await f.h.db
        .selectFrom('group_requests')
        .select('terms')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).terms as { preview: { actions: object[]; expected: object } }
    // As a request sent before seasons is stored.
    expect(terms.preview.actions[0]).not.have.property('seasonId')
    expect(
      Object.keys(terms.preview.expected).some(key => key.startsWith('season:'))
    ).equals(false)
    const seasons = async (): Promise<number> =>
      (await f.h.db.selectFrom('seasons').select('id').execute()).length
    const held = await seasons()
    expect(
      await accept(id).then(async response => await response.json())
    ).property('status', 'accepted')
    // In the league, in no season, on its own dates; no season is made.
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select(['league_id', 'season_id', 'dates_overridden', 'timezone'])
        .select(eb =>
          eb
            .fn<string>('to_char', ['divisions.ends_on', eb.val('YYYY-MM-DD')])
            .as('endsOn')
        )
        .where('divisions.id', '=', f.standaloneDivision)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      league_id: f.leagueA,
      season_id: null,
      dates_overridden: false,
      timezone: 'UTC',
      endsOn: '2027-05-31'
    })
    expect(await seasons()).equals(held)
  })
})

describe('relationship requests by an API key', function () {
  this.timeout(60000)
  let f: GroupFixture
  before(async () => {
    f = await groupFixture()
  })
  after(async () => {
    await f?.h.close()
  })
  const post = async (
    path: string,
    body: unknown,
    user: number | string
  ): Promise<{ status: number; body: any }> => {
    const response = await f.h.request(
      'POST',
      `/relationship-requests${path}`,
      body,
      user
    )
    return { status: response.status, body: await response.json() }
  }
  let sent = 0
  /** Demo Hawks asks to play in League B's division. */
  const asking = (): unknown => ({
    kind: 'participation',
    teamId: f.teamA,
    divisionId: f.divisionB,
    sender: { kind: 'team', id: f.teamA },
    idempotencyKey: `request-by-key-${++sent}`
  })
  const answering = (): unknown => ({
    idempotencyKey: `answer-by-key-${++sent}`
  })

  it('sends, withdraws, resends, declines and accepts what its owner may, and records the key', async () => {
    const hawks = await addApiKey(f, 101, ['people:write'])
    const league = (await addApiKey(f, 102, ['people:write'])).secret
    const first = await post('', asking(), hawks.secret)
    expect(first.status, JSON.stringify(first.body)).equals(201)
    expect(first.body.status).equals('pending')
    expect(
      await post(`/${first.body.id}/withdraw`, answering(), hawks.secret)
    ).deep.equals({
      status: 200,
      body: { id: first.body.id, status: 'cancelled' }
    })
    const second = (await post('', asking(), hawks.secret)).body.id
    const again = await post(`/${second}/resend`, answering(), hawks.secret)
    expect(again.status, JSON.stringify(again.body)).equals(201)
    expect(again.body.id).not.equals(second)
    expect(
      (await post(`/${again.body.id}/decline`, answering(), league)).body.status
    ).equals('declined')
    const last = (await post('', asking(), hawks.secret)).body.id
    expect(
      (await post(`/${last}/accept`, answering(), league)).body
    ).deep.equals({ id: last, status: 'accepted' })
    expect(
      await f.h.db
        .selectFrom('division_teams')
        .select('active')
        .where('team_id', '=', f.teamA)
        .where('division_id', '=', f.divisionB)
        .execute()
    ).deep.equals([{ active: true }])
    let audit: Array<{ actor_user_id: string | null }> = []
    for (let i = 0; i < 100 && audit.length < 5; i++) {
      audit = await f.h.db
        .selectFrom('audit_log')
        .select('actor_user_id')
        .where('user_api_key_id', '=', hawks.id)
        .where('path', 'like', '/api/v1/relationship-requests%')
        .execute()
      if (audit.length < 5)
        await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(audit.map(row => row.actor_user_id)).deep.equals(
      Array.from({ length: 5 }, () => userIdOfGumbo(101))
    )
  })

  it('is refused before the route without people write, and by the route when its owner may not', async () => {
    const pending = (await post('', asking(), 101)).body.id
    const reader = await addApiKey(f, 101, ['people:read'])
    const elsewhere = await addApiKey(f, 101, ['league:write', 'team:write'])
    // Ichiro administers neither side.
    const outsider = await addApiKey(f, 104, ['people:write'])
    const token = makeToken()
    await f.h.db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: userIdOfGumbo(101),
        label: 'Distributor',
        token_hash: hashToken(token)
      })
      .execute()
    for (const path of [
      '',
      `/${pending}/accept`,
      `/${pending}/decline`,
      `/${pending}/withdraw`,
      `/${pending}/resend`
    ]) {
      const body = path === '' ? asking() : answering()
      for (const { secret } of [reader, elsewhere]) {
        const refused = await post(path, body, secret)
        expect(refused.status, path).equals(403)
        expect(refused.body.message, path).equals('This API key cannot do that')
      }
      const signedIn = await post(path, body, 104)
      expect(signedIn.status, path).equals(403)
      expect(await post(path, body, outsider.secret), path).deep.equals(
        signedIn
      )
      expect(
        (await post(path, body, token)).status,
        `${path} by a machine`
      ).equals(403)
    }
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', pending)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('pending')
  })
})
