import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import type { Kysely, KyselyPlugin } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import WebSocket from 'ws'

import type { PoolCandidatePage } from '../../common/assessmentEnrollment'
import { makeId } from '../../common/ids'
import {
  asSearchResult,
  asSearchServerFrame,
  type Location,
  SEARCH_SOCKET_PATH,
  type SearchAsk,
  type SearchPersonResult,
  type SearchResult
} from '../../common/search/types'
import { type FakeJev, fakeJev } from '../../test/fakeJev'
import {
  actor,
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import {
  fixtureUserId,
  insertFixtureUsers
} from '../../test/insertFixtureUsers'
import { attemptsLeft, recordAttempts } from '../auth/rateLimit'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { slugFor, slugMissLimit, type SlugRef } from '../slugs/slugs'
import {
  type SearchAnswer,
  type SearchDeps,
  searchJev,
  searchOnce
} from './engine'

/**
 * The searches that find a slug, against a real database.
 *
 * 101 administers Demo League A and manages the Slug Tigers, where Freddie
 * Freeman plays. Shohei Ohtani and Mike Piazza play for the Far Falcons and
 * Lou Gehrig holds no player's row: none of the three shares anything with
 * 101.
 */

const READER = 101
const TIGERS = 'tem_slugTigers'
const FALCONS = 'tem_slugFalcons'
/** The shape of a slug that names nothing. */
const NOBODY = 'zzzz-zzzzzzzz'

const farCity: Location = {
  kind: 'city',
  id: 'geonames:990001',
  label: 'Quiet Town, Demo Region',
  city: 'Quiet Town',
  region: 'Demo Region',
  country: 'US',
  latitude: 40,
  longitude: -100
}

const ask = (text: string, more: Partial<SearchAsk> = {}): SearchAsk => ({
  text,
  location: null,
  mode: 'all',
  ...more
})

/** Each row's kind and name. */
const drawn = (answer: SearchAnswer): string[] =>
  answer.results.map(result => `${result.kind} ${result.name}`)

describe('searching by slug', function () {
  this.timeout(120000)

  let f: GroupFixture
  let db: Kysely<Database>
  let jev: FakeJev
  let deps: SearchDeps
  const reader = actor(READER)
  const people: Record<string, string> = {}
  let nextUser = 500

  async function person(name: string, teamId?: string): Promise<string> {
    const id = ++nextUser
    const [first, last] = name.split(' ')
    await insertFixtureUsers(db, {
      id,
      legacyId: `usr_slug_${id}`,
      display_name: name,
      first_name: first,
      last_name: last
    })
    const userId = fixtureUserId(id)
    await db
      .updateTable('users')
      .set({ avatar_path: `faces/${id}` })
      .where('id', '=', userId)
      .execute()
    if (teamId != null) await member(userId, teamId)
    people[name] = userId
    return userId
  }

  async function member(
    userId: string,
    teamId: string,
    more: { is_player?: boolean; role?: 'manager' } = {}
  ): Promise<void> {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: teamId,
        role: more.role ?? 'member',
        is_player: more.is_player ?? true
      })
      .execute()
  }

  const slug = async (ref: SlugRef): Promise<string> => {
    const found = await slugFor(db, ref)
    expect(found, ref.id).not.equals(undefined)
    return found!
  }
  const slugOfPerson = async (name: string): Promise<string> =>
    await slug({ kind: 'user', id: people[name] })
  const slugOfTeam = async (id: string): Promise<string> =>
    await slug({ kind: 'team', id })

  const search = async (
    who: Actor | null,
    text: string,
    more: Partial<SearchAsk> = {},
    on = db
  ): Promise<SearchAnswer> => await searchOnce(on, who, ask(text, more), deps)

  const onePerson = (answer: SearchAnswer): SearchPersonResult => {
    expect(answer.results).length(1)
    const [row] = answer.results
    if (row.kind !== 'person') throw new Error(`Found a ${row.kind}`)
    return row
  }

  before(async () => {
    f = await groupFixture()
    db = f.h.db
    await seasonOfLeagueA(f)
    jev = await fakeJev()
    deps = { space: f.h.space, jevBaseUrl: jev.baseUrl, log: () => undefined }
    await db
      .insertInto('teams')
      .values([
        { id: TIGERS, name: 'Slug Tigers' },
        { id: FALCONS, name: 'Far Falcons' }
      ])
      .execute()
    await member(reader.userId, TIGERS, { role: 'manager', is_player: false })
    await person('Freddie Freeman', TIGERS)
    await person('Shohei Ohtani', FALCONS)
    await person('Mike Piazza', FALCONS)
    await person('Lou Gehrig')
    await db
      .insertInto('system_settings')
      .values({ key: 'jev.apiKey', value: JSON.stringify('ts-slug-key') })
      .execute()
  })
  after(async () => {
    await jev?.close()
    await f?.h.close()
  })
  beforeEach(async () => {
    jev.reset()
    await db.deleteFrom('rate_events').execute()
  })

  describe('in the Search tab', () => {
    it('finds a stranger alone, by the short name, with no picture, no team and no page to open', async () => {
      expect(drawn(await search(reader, 'shohei'))).deep.equals([])
      const typed = await slugOfPerson('Shohei Ohtani')
      const row = onePerson(await search(reader, typed))
      expect(row).deep.equals({
        kind: 'person',
        userId: people['Shohei Ohtani'],
        name: 'Shohei O',
        avatarUrl: null,
        associations: '',
        opens: false
      })
      // However it was typed or copied.
      expect(
        onePerson(await search(reader, ` ${typed.toUpperCase()} `)).userId
      ).equals(row.userId)
      // One character short of it finds nobody.
      expect(drawn(await search(reader, typed.slice(0, -1)))).deep.equals([])
    })

    it('finds a team-mate as a name does, with the picture and a page that opens', async () => {
      const byName = onePerson(await search(reader, 'freddie'))
      const bySlug = onePerson(
        await search(reader, await slugOfPerson('Freddie Freeman'))
      )
      expect(bySlug).deep.equals(byName)
      expect(bySlug.avatarUrl).not.equals(null)
      expect(bySlug.opens).equals(undefined)
    })

    it('finds the reader by their own slug', async () => {
      const row = onePerson(
        await search(reader, await slug({ kind: 'user', id: reader.userId }))
      )
      expect(row.userId).equals(reader.userId)
      expect(row.opens).equals(undefined)
    })

    it('tells nobody signed out of a person, and finds a team for them', async () => {
      expect(
        drawn(await search(null, await slugOfPerson('Shohei Ohtani')))
      ).deep.equals([])
      expect(drawn(await search(null, await slugOfTeam(FALCONS)))).deep.equals([
        'team Far Falcons'
      ])
    })

    it('finds the team or the person whatever place is set', async () => {
      const inCity = { location: farCity }
      expect(drawn(await search(reader, 'falcons', inCity))).deep.equals([])
      expect(
        drawn(await search(reader, await slugOfTeam(FALCONS), inCity))
      ).deep.equals(['team Far Falcons'])
      expect(
        drawn(await search(reader, await slugOfPerson('Shohei Ohtani'), inCity))
      ).deep.equals(['person Shohei O'])
    })

    it('finds a league, a division and a season alone, signed out too, and a season by nothing else', async () => {
      const season = DEMO_SEASON
      const league = (await search(reader, 'Demo League A')).results.find(
        row => row.kind === 'league' && row.id === f.leagueA
      )
      expect(league).not.equals(undefined)
      for (const who of [reader, null]) {
        for (const [kind, id] of [
          ['league', f.leagueA],
          ['division', f.divisionA]
        ] as const) {
          const { results } = await search(who, await slug({ kind, id }))
          expect(results).length(1)
          expect(results[0]).includes({ kind, id })
        }
        const typed = await slug({ kind: 'season', id: season })
        const answer = await search(who, typed, { location: farCity })
        const [row] = answer.results
        expect(answer.results).length(1)
        if (row.kind !== 'season') throw new Error(`Found a ${row.kind}`)
        expect(row).deep.equals({
          kind: 'season',
          id: season,
          name: row.name,
          league: { id: f.leagueA, name: league?.name },
          imageUrl: null,
          associations: league?.name
        })
        expect(
          (await search(who, row.name)).results.filter(
            result => result.kind === 'season'
          )
        ).deep.equals([])
        expect(asSearchResult(row)).deep.equals(row)
      }
    })

    it('finds a league the reader administers where only those are asked for, with whether it has a season, and nothing else', async () => {
      const administered = async (
        who: Actor | null,
        ref: SlugRef
      ): Promise<SearchResult[]> =>
        (await search(who, await slug(ref), { mode: 'adminLeagues' })).results
      const own: SlugRef = { kind: 'league', id: f.leagueA }
      const [row, ...rest] = await administered(reader, own)
      expect(rest).deep.equals([])
      expect(row).includes({ ...own, hasSeason: true })
      for (const [who, ref] of [
        [null, own],
        [reader, { kind: 'league', id: f.leagueB }],
        [reader, { kind: 'division', id: f.divisionA }],
        [reader, { kind: 'team', id: TIGERS }],
        [reader, { kind: 'user', id: people['Freddie Freeman'] }]
      ] as Array<[Actor | null, SlugRef]>)
        expect(await administered(who, ref), ref.id).deep.equals([])
    })

    it('suggests no place and asks Jev nothing', async () => {
      for (const typed of [
        await slug({ kind: 'season', id: DEMO_SEASON }),
        await slugOfTeam(FALCONS),
        await slugOfPerson('Shohei Ohtani')
      ]) {
        const once = await searchOnce(db, reader, ask(typed), deps)
        expect(once.locations).deep.equals([])
        expect(
          await searchJev(db, reader, ask(typed), once.context, deps)
        ).equals(null)
      }
      expect(jev.requests).deep.equals([])
    })

    it('searches for a slug that names nothing as words, and counts it', async () => {
      const left = async (): Promise<number> =>
        await attemptsLeft(db, [slugMissLimit(reader.userId)])
      const before = await left()
      await db
        .insertInto('teams')
        .values({ id: 'tem_slugWords', name: 'Zzzz Zzzzzzzz' })
        .execute()
      expect(drawn(await search(reader, NOBODY))).deep.equals([
        'team Zzzz Zzzzzzzz'
      ])
      expect(await left()).equals(before - 1)
    })

    it('past the limit, finds by slug only whom a name finds, and any team', async () => {
      const limit = slugMissLimit(reader.userId)
      await recordAttempts(db, [limit], limit.limit)
      expect(
        drawn(await search(reader, await slugOfPerson('Shohei Ohtani')))
      ).deep.equals([])
      expect(
        drawn(await search(reader, await slugOfPerson('Freddie Freeman')))
      ).deep.equals(['person Freddie Freeman'])
      expect(
        drawn(await search(reader, await slugOfTeam(FALCONS)))
      ).deep.equals(['team Far Falcons'])
    })

    it('runs no query for a slug on text without a slug’s shape', async () => {
      const read: string[] = []
      // An executor of its own, so nothing else's queries are heard.
      const plugin: KyselyPlugin = {
        transformQuery: args => args.node,
        transformResult: async args => args.result
      }
      const watched = db.withPlugin(plugin)
      const executor = watched.getExecutor()
      const run = executor.executeQuery.bind(executor)
      executor.executeQuery = async (query, options) => {
        read.push(query.sql)
        return await run(query, options)
      }
      const ofSlugs = (): string[] =>
        read.filter(text => /\bslugs\b|rate_events/.test(text))
      for (const text of ['freddie', 'freddie freeman', 'fref', 'fref-7k2'])
        await search(reader, text, {}, watched)
      await search(
        reader,
        'freddie',
        { mode: 'people', forTeam: TIGERS },
        watched
      )
      expect(read.length).greaterThan(0)
      expect(ofSlugs()).deep.equals([])
      await search(reader, NOBODY, {}, watched)
      expect(ofSlugs().length).greaterThan(0)
    })
  })

  describe('in Add Player', () => {
    const forTeam = { mode: 'people', forTeam: TIGERS } as const

    it('offers a player who shares nothing with the reader, alone, on a card with no picture', async () => {
      expect(drawn(await search(reader, 'shohei', forTeam))).deep.equals([])
      const typed = await slugOfPerson('Shohei Ohtani')
      const row = onePerson(await search(reader, typed, forTeam))
      expect(row.userId).equals(people['Shohei Ohtani'])
      expect(row.name).equals('Shohei O')
      expect(row.avatarUrl).equals(null)
      expect(row.associations).equals('')
      expect(row.opens).equals(undefined)
      expect(row.roster).not.equals(undefined)
      // The phone that keeps them finds them again by what was typed.
      expect(row.roster?.matched?.join('')).equals(typed.replace('-', ''))
    })

    it('offers nobody the add refuses, nobody on the team already, and no team', async () => {
      for (const typed of [
        await slugOfPerson('Lou Gehrig'),
        await slugOfPerson('Freddie Freeman'),
        await slugOfTeam(FALCONS)
      ])
        expect(drawn(await search(reader, typed, forTeam)), typed).deep.equals(
          []
        )
    })

    it('past the limit, offers only whom a name offers', async () => {
      const limit = slugMissLimit(reader.userId)
      await recordAttempts(db, [limit], limit.limit)
      expect(
        drawn(
          await search(reader, await slugOfPerson('Shohei Ohtani'), forTeam)
        )
      ).deep.equals([])
    })
  })

  describe('in a league', () => {
    const player = fixtureUserId(106)
    const assessor = fixtureUserId(103)
    const get = async (path: string, as = READER): Promise<Response> =>
      await f.h.request('GET', path, undefined, as)
    const items = async (path: string): Promise<string[]> => {
      const response = await get(path)
      const body = await response.text()
      expect(response.status, body).equals(200)
      return (JSON.parse(body) as PoolCandidatePage).items.map(item => item.id)
    }
    /** What the real search socket answers `who` first. */
    const bySocket = async (
      who: number,
      frame: SearchAsk
    ): Promise<SearchResult[]> => {
      const { port } = f.h.server.address() as AddressInfo
      const ws = new WebSocket(`ws://127.0.0.1:${port}${SEARCH_SOCKET_PATH}`, {
        headers: { authorization: `Bearer ${f.h.tokens.get(who)!}` }
      })
      try {
        return await new Promise((resolve, reject) => {
          ws.once('error', reject)
          ws.once('open', () => {
            ws.send(JSON.stringify({ type: 'search', seq: 1, ...frame }))
          })
          ws.once('message', data => {
            const answer = asSearchServerFrame(
              JSON.parse((data as Buffer).toString('utf8'))
            )
            if (answer.type === 'results') resolve(answer.results)
            else reject(new Error(JSON.stringify(answer)))
          })
        })
      } finally {
        ws.terminate()
      }
    }
    const inLeague = async (
      who: number,
      text: string,
      leagueRole: 'player' | 'assessor'
    ): Promise<string[]> =>
      (
        await bySocket(
          who,
          ask(text, { mode: 'people', forLeague: f.leagueA, leagueRole })
        )
      ).map(row => (row.kind === 'person' ? row.userId : row.id))
    const pool = (role: string, q: string): string =>
      `/users?poolRole=${role}&poolLeague=${f.leagueA}&q=${q}`

    before(async () => {
      await db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: f.teamA })
        .onConflict(oc => oc.doNothing())
        .execute()
      await member(player, f.teamA)
      await db
        .insertInto('league_members')
        .values({
          id: makeId('leagueMember'),
          league_id: f.leagueA,
          user_id: assessor
        })
        .execute()
    })

    it('finds a player of the league by the socket and by the read, and nobody else', async () => {
      const typed = await slug({ kind: 'user', id: player })
      expect(await inLeague(READER, typed, 'player')).deep.equals([player])
      expect(await items(pool('player', typed))).deep.equals([player])
      const outside = await slugOfPerson('Shohei Ohtani')
      expect(await inLeague(READER, outside, 'player')).deep.equals([])
      expect(await items(pool('player', outside))).deep.equals([])
    })

    it('finds an assessor of the league by the socket and by the read, and nobody else', async () => {
      const typed = await slug({ kind: 'user', id: assessor })
      expect(await inLeague(READER, typed, 'assessor')).deep.equals([assessor])
      expect(await items(pool('assessor', typed))).deep.equals([assessor])
      const outside = await slugOfPerson('Shohei Ohtani')
      expect(await inLeague(READER, outside, 'assessor')).deep.equals([])
      expect(await items(pool('assessor', outside))).deep.equals([])
    })

    it('names a player on none of the league’s teams in full, as the search by name does', async () => {
      const id = people['Shohei Ohtani']
      await db
        .insertInto('league_pool_identities')
        .values({ user_id: id, league_id: f.leagueA })
        .execute()
      try {
        for (const q of ['shohei', await slugOfPerson('Shohei Ohtani')]) {
          const response = await get(pool('player', q))
          const { items } = (await response.json()) as PoolCandidatePage
          expect(
            items.map(item => [item.id, item.name]),
            q
          ).deep.equals([[id, 'Shohei Ohtani']])
        }
      } finally {
        await db
          .deleteFrom('league_pool_identities')
          .where('user_id', '=', id)
          .execute()
      }
    })

    it('keeps the read’s other filters', async () => {
      const typed = await slug({ kind: 'user', id: player })
      expect(
        await items(`${pool('player', typed)}&sourceTeam=${f.teamA}`)
      ).deep.equals([player])
      expect(
        await items(`${pool('player', typed)}&sourceTeam=${f.teamB}`)
      ).deep.equals([])
    })

    it('finds a team the draft may hold, and no other', async () => {
      const teams = `/teams?draftLeague=${f.leagueA}&season=${DEMO_SEASON}&q=`
      expect(await items(teams + (await slugOfTeam(f.teamA)))).deep.equals([
        f.teamA
      ])
      expect(await items(teams + (await slugOfTeam(FALCONS)))).deep.equals([])
      expect(await items(teams + NOBODY)).deep.equals([])
    })

    it('answers nobody who does not administer the league, and counts no miss for them', async () => {
      const typed = await slug({ kind: 'user', id: player })
      expect(await inLeague(102, typed, 'player')).deep.equals([])
      for (const path of [
        pool('player', NOBODY),
        pool('assessor', NOBODY),
        `/teams?draftLeague=${f.leagueA}&season=${DEMO_SEASON}&q=${NOBODY}`
      ])
        expect((await get(path, 102)).status, path).equals(403)
      const limit = slugMissLimit(fixtureUserId(102))
      expect(await attemptsLeft(db, [limit])).equals(limit.limit)
    })
  })
})
