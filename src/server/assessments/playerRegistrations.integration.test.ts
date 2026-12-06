import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { closeInto } from '../admin/people'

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
    f = await groupFixture()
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
        .insertInto('league_assessments')
        .values({ id: league, league_id: league, name: 'Registration' })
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
