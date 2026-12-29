import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import { type ApiKeyPermission, asApiKey } from '../../common/apiKeys'
import { userIdOfGumbo } from '../../common/userId'
import {
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { closeInto } from '../admin/people'
import { apiKeyRoutes } from '../routes/apiKeys'

describe('private dated league registrations', function () {
  this.timeout(90000)
  let f: GroupFixture
  const player = userIdOfGumbo(106)
  const first = userIdOfGumbo(110)
  const second = userIdOfGumbo(111)
  const client = (n: number): TeamStationClient =>
    new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(n)
    })
  beforeEach(async () => {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'registrations' }))
    })
    await seasonOfLeagueA(f)
    await insertFixtureUsers(
      f.h.db,
      [110, 111, 112].map(id => ({
        id,
        display_name: 'Registration player',
        login_enabled: false
      }))
    )
    // The same synthetic player is independently enrolled in both leagues.
    for (const league of [f.leagueA, f.leagueB]) {
      await f.h.db
        .insertInto('seasons')
        .values({
          id: 'szn_of_' + league,
          league_id: league,
          name: 'Demo Fall',
          starts_on: '2027-09-01',
          ends_on: '2027-11-30',
          timezone: 'UTC'
        })
        .execute()
      await f.h.db
        .insertInto('league_assessments')
        .values({
          id: league,
          league_id: league,
          season_id: 'szn_of_' + league,
          name: 'Registration'
        })
        .execute()
      await f.h.db
        .insertInto('assessment_players')
        .values(
          [player, first, second].map(id => ({
            assessment_id: league,
            user_id: id
          }))
        )
        .execute()
    }
  })
  afterEach(async () => {
    await f?.h.close()
  })
  it('lets another admin correct a player whose only league affiliation is this draft', async () => {
    const who = userIdOfGumbo(112)
    await f.h.db
      .insertInto('user_links')
      .values({
        id: 'registration-guardian',
        user_id: userIdOfGumbo(101),
        related_user_id: who,
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: 'second-registration-admin',
        user_id: userIdOfGumbo(103),
        scope_type: 'league',
        scope_id: f.leagueA,
        role: 'admin'
      })
      .execute()
    const root = '/leagues/' + f.leagueA + '/drafts'
    expect(
      (
        await f.h.request(
          'POST',
          root,
          {
            id: 'registration-pool',
            name: 'Spring draft',
            seasonId: DEMO_SEASON
          },
          101
        )
      ).status
    ).eq(201)
    // The admin's own ward is not associated with the league, so cannot be
    // added by hand; one who joined its draft pool while they were stays.
    expect(
      (
        await f.h.request(
          'PATCH',
          root + '/registration-pool',
          { action: 'addPlayer', userId: who, version: 0 },
          101
        )
      ).status
    ).eq(404)
    await f.h.db
      .insertInto('draft_players')
      .values({ draft_id: 'registration-pool', user_id: who })
      .execute()
    await client(101).updateLeaguePlayerRegistration(f.leagueA, who, {
      version: 0,
      birthDate: '2015-08-16'
    })
    expect(await client(103).leaguePlayerRegistration(f.leagueA, who)).includes(
      { birthDate: '2015-08-16' }
    )
    expect(
      await client(103).updateLeaguePlayerRegistration(f.leagueA, who, {
        version: 1,
        birthDate: '2015-08-15'
      })
    ).includes({ birthDate: '2015-08-15' })
    expect(
      (
        await f.h.request(
          'GET',
          '/leagues/' + f.leagueB + '/player-registrations/' + who,
          undefined,
          102
        )
      ).status
    ).eq(404)
  })
  it('reviews current named draft matches, saves a chosen registration exactly once, and permits an explicit namesake', async () => {
    const root = '/leagues/' + f.leagueA + '/drafts'
    const id = 'registration-review'
    expect(
      (
        await f.h.request(
          'POST',
          root,
          { id, name: 'Spring review', seasonId: DEMO_SEASON },
          101
        )
      ).status
    ).eq(201)
    const name = { firstName: 'Tim', lastName: 'Raines' }
    const query =
      '/users?poolLeague=' +
      f.leagueA +
      '&poolRole=player&registrationFirstName=TIM&registrationLastName=raines'
    const response = await f.h.request('GET', query, undefined, 101)
    expect(response.status).eq(200)
    expect(response.headers.get('cache-control')).contains('no-store')
    const { matches } = (await response.json()) as {
      matches: Array<{
        userId: string
        name: string
        registrationVersion: number
      }>
    }
    expect(matches).length(1)
    expect(matches[0]).to.have.all.keys('userId', 'name', 'registrationVersion')
    expect(matches[0]).includes({ userId: player, registrationVersion: 0 })
    expect((await f.h.request('GET', query, undefined, 103)).status).eq(403)
    for (const invalid of [
      query + '&q=Tim',
      query.replace('player', 'assessor'),
      query.replace('&registrationLastName=raines', ''),
      query.replace('&registrationFirstName=TIM', '')
    ])
      expect((await f.h.request('GET', invalid, undefined, 101)).status).eq(400)
    const body = {
      version: 0,
      action: 'addPlayer',
      operationId: 'choose-name',
      name: { ...name, birthDate: '2015-08-14' }
    }
    const edit = async (
      changes: Record<string, unknown> = {}
    ): Promise<Response> =>
      await f.h.request('PATCH', root + '/' + id, { ...body, ...changes }, 101)
    const pending = await edit()
    expect(pending.status).eq(409)
    expect((await pending.json()).details).deep.eq({ matches })
    for (const [changes, status] of [
      [{ matchUserId: userIdOfGumbo(105) }, 409],
      [{ matchUserId: player }, 400],
      [
        { matchUserId: player, registrationVersion: 0, createDistinct: true },
        400
      ],
      [{ createDistinct: false }, 400],
      [{ registrationVersion: 0 }, 400],
      [{ operationId: null, createDistinct: true }, 400]
    ] as const)
      expect((await edit(changes)).status).eq(status)
    const a = client(101)
    await a.updateLeaguePlayerRegistration(f.leagueA, player, {
      version: 0,
      birthDate: '2014-08-14'
    })
    const stale = await edit({ matchUserId: player, registrationVersion: 0 })
    expect(stale.status).eq(409)
    expect((await stale.json()).details.matches[0].registrationVersion).eq(1)
    expect(
      await f.h.db
        .selectFrom('draft_players')
        .select('user_id')
        .where('draft_id', '=', id)
        .execute()
    ).deep.eq([])
    const selected = { matchUserId: player, registrationVersion: 1 }
    expect(await (await edit(selected)).json()).deep.eq({
      version: 1,
      state: 'setup',
      userId: player
    })
    expect((await edit(selected)).status).eq(200)
    expect(await a.leaguePlayerRegistration(f.leagueA, player)).deep.eq({
      birthDate: '2015-08-14',
      version: 2
    })
    expect((await edit({ createDistinct: true })).status).eq(409)
    expect(
      (
        await edit({
          version: 1,
          operationId: 'existing-without-date',
          name,
          matchUserId: player
        })
      ).status
    ).eq(200)
    expect(await a.leaguePlayerRegistration(f.leagueA, player)).deep.eq({
      birthDate: '2015-08-14',
      version: 2
    })
    const newBody = {
      version: 2,
      operationId: 'distinct-person',
      createDistinct: true
    }
    const newResponse = await edit(newBody)
    expect(newResponse.status).eq(200)
    const other = (await newResponse.json()).userId as string
    expect(other).not.eq(player)
    expect(await a.leaguePlayerRegistration(f.leagueA, other)).deep.eq({
      birthDate: '2015-08-14',
      version: 1
    })
    const all = await (await f.h.request('GET', query, undefined, 101)).json()
    expect(
      all.matches.map((m: { userId: string }) => m.userId)
    ).to.have.members([other, player])
    await f.h.db
      .updateTable('league_drafts')
      .set({ state: 'finished' })
      .where('id', '=', id)
      .execute()
    expect((await (await edit(newBody)).json()).userId).eq(other)
    expect((await (await edit(selected)).json()).userId).eq(player)
    expect((await edit({ ...selected, operationId: 'new-attempt' })).status).eq(
      409
    )
  })
  it('filters namesakes to eligible current identities and keeps simultaneous registrations distinct across drafts only on explicit request', async () => {
    const name = { firstName: 'Rod', lastName: 'Carew' }
    await f.h.db
      .updateTable('users')
      .set({ first_name: name.firstName, last_name: name.lastName })
      .where('id', '=', userIdOfGumbo(112))
      .execute()
    await f.h.db
      .insertInto('league_pool_identities')
      .values({ league_id: f.leagueB, user_id: userIdOfGumbo(112) })
      .execute()
    const query =
      '/users?poolLeague=' +
      f.leagueA +
      '&poolRole=player&registrationFirstName=Rod&registrationLastName=Carew'
    expect(
      await (await f.h.request('GET', query, undefined, 101)).json()
    ).deep.eq({ matches: [] })
    const root = '/leagues/' + f.leagueA + '/drafts'
    const drafts = ['spring-review', 'summer-review']
    for (const id of drafts)
      expect(
        (
          await f.h.request(
            'POST',
            root,
            { id, name: id, seasonId: DEMO_SEASON },
            101
          )
        ).status
      ).eq(201)
    const data = {
      version: 0,
      action: 'addPlayer',
      operationId: 'racing-name',
      name
    }
    const edits = await Promise.all(
      drafts.map(
        async id => await f.h.request('PATCH', root + '/' + id, data, 101)
      )
    )
    expect(edits.map(response => response.status)).to.have.members([200, 409])
    const created = (
      await edits.find(response => response.status === 200)!.json()
    ).userId as string
    expect(
      (await edits.find(response => response.status === 409)!.json()).details
        .matches[0].userId
    ).eq(created)
    const singleName = { firstName: 'Ichiro', lastName: '' }
    expect(
      (
        await f.h.request(
          'PATCH',
          root +
            '/' +
            drafts[edits.findIndex(response => response.status === 409)],
          { ...data, operationId: 'single', name: singleName },
          101
        )
      ).status
    ).eq(200)
    const singleQuery = query.replace('=Rod', '=Ichiro').replace('=Carew', '=')
    expect(
      (await (await f.h.request('GET', singleQuery, undefined, 101)).json())
        .matches
    ).length(1)
    expect(
      (
        await (
          await f.h.request('GET', query.replace('=Rod', '='), undefined, 101)
        ).json()
      ).matches
    ).length(0)
  })
  it('restricts dates to the administering league and keeps them out of global profile data', async () => {
    const league = f.leagueA
    const a = client(101)
    const b = client(102)
    const state = { birthDate: '2015-08-16', version: 1 }
    expect(await a.leaguePlayerRegistration(league, player)).deep.eq({
      birthDate: null,
      version: 0
    })
    expect(
      await a.updateLeaguePlayerRegistration(league, player, {
        ...state,
        version: 0
      })
    ).deep.eq(state)
    expect(await b.leaguePlayerRegistration(f.leagueB, player)).deep.eq({
      birthDate: null,
      version: 0
    })
    expect(
      await b.updateLeaguePlayerRegistration(f.leagueB, player, {
        birthDate: '2014-08-16',
        version: 0
      })
    ).deep.eq({ birthDate: '2014-08-16', version: 1 })
    const path = '/leagues/' + league + '/player-registrations/'
    const read = await f.h.request('GET', path + player, undefined, 101)
    expect(read.headers.get('cache-control')).contains('no-store')
    expect(await read.json()).deep.eq(state)
    const alternate = await f.h.request(
      'GET',
      '/LEAGUES/' +
        league +
        '/PLAYER-REGISTRATIONS/' +
        player +
        '/?view=private',
      undefined,
      101
    )
    expect(alternate.status).eq(200)
    expect(alternate.headers.get('cache-control')).contains('no-store')
    expect(await alternate.json()).deep.eq(state)
    for (const person of [102, 103, 104]) {
      expect(
        (await f.h.request('GET', path + player, undefined, person)).status
      ).eq(403)
      expect(
        (
          await f.h.request(
            'PUT',
            path + player,
            { birthDate: null, version: 1 },
            person
          )
        ).status
      ).eq(403)
    }
    for (const who of ['missing', userIdOfGumbo(105)])
      expect((await f.h.request('GET', path + who, undefined, 101)).status).eq(
        404
      )
    for (const body of [
      { version: 1 },
      { birthDate: null },
      { version: -1, birthDate: null },
      { version: 1, birthDate: '9999-01-01' },
      { version: 1, birthDate: '2015-02-29' }
    ])
      expect((await f.h.request('PUT', path + player, body, 101)).status).eq(
        400
      )
    expect(await a.leaguePlayerRegistration(league, player)).deep.eq(state)
    const global = await f.h.db
      .selectFrom('users')
      .select(['birth_month', 'birth_year'])
      .where('id', '=', player)
      .executeTakeFirstOrThrow()
    expect(global).deep.eq({ birth_month: null, birth_year: null })
  })
  it('gives a key what its owner may do in each league, and no more', async () => {
    const keyOf = async (
      person: number,
      permissions: ApiKeyPermission[]
    ): Promise<string> => {
      const made = await f.h.request(
        'POST',
        '/me/api-keys',
        { name: 'Registrations', permissions },
        person
      )
      expect(made.status, await made.clone().text()).eq(201)
      return asApiKey(await made.json()).secret ?? ''
    }
    const pathIn = (league: string): string =>
      '/leagues/' + league + '/player-registrations/' + player
    const [a, b] = [pathIn(f.leagueA), pathIn(f.leagueB)]
    const saving = { birthDate: '2015-08-16', version: 0 }
    const key = await keyOf(101, ['league:write'])
    const saved = await f.h.request('PUT', a, saving, key)
    expect(saved.status, await saved.clone().text()).eq(200)
    expect(saved.headers.get('cache-control')).contains('no-store')
    const state = { birthDate: '2015-08-16', version: 1 }
    expect(await saved.json()).deep.eq(state)
    const read = await f.h.request('GET', a + '?include=player', undefined, key)
    expect(read.status).eq(200)
    expect(read.headers.get('cache-control')).contains('no-store')
    const signedIn = await f.h.request(
      'GET',
      a + '?include=player',
      undefined,
      101
    )
    expect(await read.json())
      .deep.eq(await signedIn.json())
      .and.include(state)
    // A version already passed is a conflict for a key too.
    expect(
      (await f.h.request('PUT', a, { birthDate: null, version: 0 }, key)).status
    ).eq(409)
    // League B's administrator runs that league alone, and so does his key.
    const other = await keyOf(102, ['league:write'])
    for (const [method, body] of [
      ['GET', undefined],
      ['PUT', { birthDate: null, version: 1 }]
    ] as const) {
      const refused = await f.h.request(method, a, body, other)
      expect(refused.status, method).eq(403)
      expect(await refused.json(), method).deep.eq(
        await (await f.h.request(method, a, body, 102)).json()
      )
      expect((await f.h.request(method, b, body, key)).status, method).eq(403)
    }
    expect((await f.h.request('PUT', b, saving, other)).status).eq(200)
    // Without the league's permission it is refused before the route.
    const team = await keyOf(101, ['team:write'])
    for (const method of ['GET', 'PUT']) {
      const refused = await f.h.request(
        method,
        a,
        method === 'GET' ? undefined : { birthDate: null, version: 1 },
        team
      )
      expect(refused.status, method).eq(403)
      expect(
        ((await refused.json()) as { message: string }).message,
        method
      ).eq('This API key cannot do that')
    }
    expect(
      await client(101).leaguePlayerRegistration(f.leagueA, player)
    ).deep.eq(state)
  })
  it('serializes concurrent changes, tolerates a lost response, and persists a reviewed clear', async () => {
    const path = '/leagues/' + f.leagueA + '/player-registrations/' + player
    const put = async (
      birthDate: string | null,
      version: number
    ): Promise<Response> =>
      await f.h.request('PUT', path, { birthDate, version }, 101)
    const dates = ['2015-08-14', '2015-08-16']
    const raced = await Promise.all(dates.map(async date => await put(date, 0)))
    expect(
      raced.map(response => response.status).sort((a, b) => a - b)
    ).deep.eq([200, 409])
    const won = dates[raced.findIndex(response => response.status === 200)]
    expect(await (await put(won, 0)).json()).deep.eq({
      birthDate: won,
      version: 1
    })
    expect(await (await put(null, 1)).json()).deep.eq({
      birthDate: null,
      version: 2
    })
    expect((await put(won, 1)).status).eq(409)
  })
  it('uses a canonical answer first, inherits agreement, and requires correction for conflicting aliases', async () => {
    const a = client(101)
    const write = async (
      id: string,
      date: string | null,
      version: number
    ): ReturnType<typeof a.updateLeaguePlayerRegistration> =>
      await a.updateLeaguePlayerRegistration(f.leagueA, id, {
        birthDate: date,
        version
      })
    const read = async (
      id: string
    ): ReturnType<typeof a.leaguePlayerRegistration> =>
      await a.leaguePlayerRegistration(f.leagueA, id)
    await write(first, '2015-08-14', 0)
    await write(second, '2015-08-16', 0)
    await closeInto(f.h.db, first, player)
    expect(await read(first)).deep.eq({ birthDate: '2015-08-14', version: 1 })
    await closeInto(f.h.db, second, player)
    expect(await read(second)).deep.eq({ birthDate: null, version: 2 })
    expect(await write(first, '2015-08-15', 2)).deep.eq({
      birthDate: '2015-08-15',
      version: 3
    })
    expect(await read(player)).deep.eq({ birthDate: '2015-08-15', version: 3 })
    await write(second, null, 3)
    // A later merge of another dated identity cannot restore the cleared survivor's date.
    const another = userIdOfGumbo(112)
    await f.h.db
      .insertInto('assessment_players')
      .values({ assessment_id: f.leagueA, user_id: another })
      .execute()
    await write(another, '2015-08-16', 0)
    await closeInto(f.h.db, another, player)
    expect(await read(player)).deep.eq({ birthDate: null, version: 5 })
  })
})
