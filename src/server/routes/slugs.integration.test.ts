import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Client } from 'pg'

import { asGroupDetail } from '../../common/publicGroups'
import { asPersonAdministration } from '../../common/userManagement'
import {
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import {
  fixtureUserId,
  insertFixtureUsers
} from '../../test/insertFixtureUsers'
import { hashToken, makeToken } from '../auth/tokens'
import { TESS_HEADER } from '../middleware/withAuth'
import { slugFor } from '../slugs/slugs'
import { seasonRoutes } from './seasons'

/**
 * Each read behind a page with a hero card carries the slug of the one group
 * or person the page is about, to whoever it answers, and nothing else does.
 *
 * 101 administers Demo League A and its Demo Hawks, 103 has no tie to either,
 * 104 is a member of the Hawks who holds no role, and 105 runs the node.
 * Mookie Betts plays for the Hawks.
 */

const COACH = 101
const OUTSIDER = 103
const MEMBER = 104
const NODE = 105

describe('the slug a page’s read carries', function () {
  this.timeout(120000)

  let f: GroupFixture
  const mookie = fixtureUserId(611)
  const hank = fixtureUserId(612)
  let mookieSlug = ''
  let hawksSlug = ''
  const machine = makeToken()

  interface Answer {
    status: number
    body: any
    text: string
  }
  const read = async (
    path: string,
    as: number | string | null,
    headers: Record<string, string> = {}
  ): Promise<Answer> => {
    const token = typeof as === 'number' ? f.h.tokens.get(as) : as
    const response = await fetch(`${f.h.origin}/api/v1${path}`, {
      headers: {
        ...(token == null ? {} : { authorization: `Bearer ${token}` }),
        ...headers
      }
    })
    const text = await response.text()
    return { status: response.status, body: JSON.parse(text), text }
  }
  const tess = { [TESS_HEADER]: '1' }

  /** The statements `act` sends the database. */
  const statements = async (act: () => Promise<unknown>): Promise<string[]> => {
    const sent: string[] = []
    const query = Reflect.get(Client.prototype, 'query') as (
      ...args: any[]
    ) => any
    Reflect.set(
      Client.prototype,
      'query',
      function (this: Client, ...args: any[]) {
        sent.push(typeof args[0] === 'string' ? args[0] : String(args[0]?.text))
        return query.apply(this, args)
      }
    )
    try {
      await act()
    } finally {
      Reflect.set(Client.prototype, 'query', query)
    }
    return sent
  }

  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
    })
    const { db } = f.h
    await insertFixtureUsers(
      db,
      (
        [
          [611, 'Mookie', 'Betts'],
          [612, 'Hank', 'Aaron']
        ] as const
      ).map(([id, first, last]) => ({
        id,
        legacyId: `usr_hero_${id}`,
        display_name: `${first} ${last}`,
        first_name: first,
        last_name: last,
        login_enabled: true,
        email: `hero${id}@fields.example.test`,
        emailId: `email_hero_${id}`
      }))
    )
    await db
      .insertInto('memberships')
      .values([
        {
          id: 'mem_heroMookie',
          user_id: mookie,
          team_id: f.teamA,
          role: 'member',
          is_player: true
        },
        {
          id: 'mem_heroMember',
          user_id: fixtureUserId(MEMBER),
          team_id: f.teamA,
          role: 'member',
          is_player: false
        }
      ])
      .execute()
    await db
      .insertInto('api_tokens')
      .values({
        id: 'api_heroMachine',
        user_id: fixtureUserId(COACH),
        label: 'fixture',
        token_hash: hashToken(machine)
      })
      .execute()
    mookieSlug = (await slugFor(db, { kind: 'user', id: mookie }))!
    hawksSlug = (await slugFor(db, { kind: 'team', id: f.teamA }))!
    expect(mookieSlug).matches(/^moob-/)
    expect(hawksSlug).matches(/^demohawks-/)
  })
  after(async () => {
    await f?.h.close()
  })

  it('gives a team’s to everybody, signed out included, and beside no other team in the answer', async () => {
    for (const as of [null, OUTSIDER, MEMBER, COACH, NODE]) {
      const { status, body, text } = await read(`/teams/${f.teamA}`, as)
      expect(status, String(as)).equals(200)
      expect(asGroupDetail(body).slug, String(as)).equals(hawksSlug)
      expect(text.match(/"slug"/g), String(as)).length(1)
    }
    // A model may be told a team's: it is no part of anybody's name.
    expect((await read(`/teams/${f.teamA}`, COACH, tess)).body.slug).equals(
      hawksSlug
    )
  })

  it('gives a merged team’s survivor’s', async () => {
    const { db } = f.h
    await db
      .insertInto('teams')
      .values({ id: 'tem_heroMerged', name: 'Demo Owls', merged_into: f.teamB })
      .execute()
    expect((await read('/teams/tem_heroMerged', null)).body.slug).equals(
      await slugFor(db, { kind: 'team', id: f.teamB })
    )
  })

  it('gives a league’s, a division’s and a season’s to everybody, and none of what they list', async () => {
    const { db } = f.h
    const season = await seasonOfLeagueA(f)
    for (const [kind, id, path, first] of [
      ['league', f.leagueA, `/leagues/${f.leagueA}`, /^demo/],
      ['division', f.divisionA, `/divisions/${f.divisionA}`, /-/],
      ['division', f.divisionA, `/divisions/${f.divisionA}?view=brief`, /-/],
      ['season', season, `/seasons/${season}`, /-/]
    ] as const) {
      const slug = await slugFor(db, { kind, id })
      expect(slug, path).matches(first)
      for (const [as, headers] of [
        [null, {}],
        [OUTSIDER, {}],
        [COACH, {}],
        [COACH, tess],
        [machine, {}]
      ] as const) {
        const { status, body, text } = await read(path, as, headers)
        expect(status, path).equals(200)
        expect(body.slug, path).equals(slug)
        expect(text.match(/"slug"/g), path).length(1)
      }
    }
    for (const [path, listed] of [
      [`/seasons?league=${f.leagueA}`, season],
      [`/divisions?view=public&league=${f.leagueA}`, f.divisionA],
      ['/leagues?view=public', f.leagueA]
    ]) {
      const { status, text } = await read(path, COACH)
      expect(status, path).equals(200)
      expect(text, path).includes(listed)
      expect(text, path).not.includes('"slug"')
    }
  })

  it('gives a player’s to whoever may open their page, short name or whole', async () => {
    const path = `/players/${mookie}?forTeam=${f.teamA}`
    for (const as of [MEMBER, COACH, NODE]) {
      const { status, body } = await read(path, as)
      expect(status, String(as)).equals(200)
      expect(body.slug, String(as)).equals(mookieSlug)
    }
    expect((await read(path, MEMBER)).body.name).equals('Mookie B')
  })

  it('gives a person’s with their page at a team, a division and a league', async () => {
    for (const path of [
      `/teams/${f.teamA}`,
      `/divisions/${f.divisionA}`,
      `/leagues/${f.leagueA}`
    ]) {
      const { status, body } = await read(`${path}/people/${mookie}`, COACH)
      expect(status, path).equals(200)
      expect(body.slug, path).equals(mookieSlug)
    }
  })

  it('gives an account’s to its person, and to a node administrator in both of theirs', async () => {
    const own = await slugFor(f.h.db, {
      kind: 'user',
      id: fixtureUserId(COACH)
    })
    expect((await read('/me/account', COACH)).body.slug).equals(own)
    for (const path of ['account', 'administration']) {
      const { status, body } = await read(`/users/${mookie}/${path}`, NODE)
      expect(status, path).equals(200)
      expect(body.slug, path).equals(mookieSlug)
    }
  })

  it('has none in any refusal', async () => {
    for (const [path, as, wanted] of [
      [`/players/${mookie}`, null, 401],
      [`/players/${mookie}`, OUTSIDER, 404],
      [`/teams/${f.teamA}/people/${mookie}`, null, 401],
      [`/teams/${f.teamA}/people/${mookie}`, OUTSIDER, 404],
      [`/leagues/${f.leagueA}/people/${mookie}`, OUTSIDER, 404],
      ['/me/account', null, 401],
      [`/users/${mookie}/account`, COACH, 403],
      [`/users/${mookie}/administration`, COACH, 403],
      ['/teams/tem_heroNobody', null, 404]
    ] as const) {
      const { status, text } = await read(path, as)
      expect(status, path).equals(wanted)
      expect(text, path).not.includes('"slug"')
      expect(text, path).not.includes(mookieSlug)
    }
  })

  it('has none in any list', async () => {
    for (const [path, as] of [
      ['/teams', COACH],
      ['/teams?view=public&query=Demo', null],
      ['/leagues?view=public&query=Demo', null],
      [`/teams/${f.teamA}/roster`, COACH],
      [`/divisions/${f.divisionA}/people`, COACH],
      [`/leagues/${f.leagueA}/people`, COACH],
      [`/users?forGroupKind=team&forGroupId=${f.teamA}&q=Mookie`, COACH],
      ['/users?view=directory&q=Mookie', NODE]
    ] as const) {
      const { status, text } = await read(path, as)
      expect(status, `${path}: ${text}`).equals(200)
      expect(text, path).not.includes('"slug"')
      expect(text, path).not.includes(mookieSlug)
    }
  })

  it('gives a person’s to no machine: not to Tess, nor to a service token', async () => {
    for (const [as, headers, path, wanted] of [
      [COACH, tess, `/players/${mookie}`, 200],
      [COACH, tess, `/teams/${f.teamA}/people/${mookie}`, 200],
      [machine, {}, `/players/${mookie}`, 200],
      [machine, {}, `/teams/${f.teamA}/people/${mookie}`, 403]
    ] as const) {
      const { status, text } = await read(path, as, headers)
      expect(status, path).equals(wanted)
      expect(text, path).not.includes('slug')
      expect(text, path).not.includes(mookieSlug)
    }
    // An account is read by its person, or by Tess for them, and another's by
    // an administrator signed in themselves.
    for (const [path, as, headers] of [
      ['/me/account', machine, {}],
      [`/users/${mookie}/account`, NODE, tess],
      [`/users/${mookie}/administration`, NODE, tess]
    ] as const) {
      const { status, text } = await read(path, as, headers)
      expect(status, path).equals(403)
      expect(text, path).not.includes('slug')
    }
    const account = await read('/me/account', COACH, tess)
    expect(account.status).equals(200)
    expect(account.text).not.includes('slug')
  })

  it('has none for somebody who deleted their account', async () => {
    await f.h.db
      .updateTable('users')
      .set({ deleted_at: new Date(), disabled_at: new Date() })
      .where('id', '=', hank)
      .execute()
    const { status, body } = await read(`/users/${hank}/administration`, NODE)
    expect(status).equals(200)
    expect(asPersonAdministration(body).slug).equals(undefined)
  })

  it('costs each read one query', async () => {
    for (const [path, as, wanted] of [
      [`/teams/${f.teamA}`, null, 1],
      [`/teams/${f.teamA}`, COACH, 1],
      [`/leagues/${f.leagueA}`, COACH, 1],
      [`/divisions/${f.divisionA}`, COACH, 1],
      [`/divisions/${f.divisionA}?view=brief`, COACH, 1],
      [`/players/${mookie}`, COACH, 1],
      [`/teams/${f.teamA}/people/${mookie}`, COACH, 1],
      ['/me/account', COACH, 1],
      [`/users/${mookie}/account`, NODE, 1],
      [`/users/${mookie}/administration`, NODE, 1]
    ] as const) {
      const sent = await statements(async () => {
        expect((await read(path, as)).status, path).equals(200)
      })
      expect(sent.length, `${path} is heard`).greaterThan(1)
      expect(
        sent.filter(sql => /\bslugs\b/.test(sql)),
        path
      ).length(wanted)
    }
  })
})
