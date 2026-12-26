import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import {
  fixtureUserId,
  insertFixtureUsers
} from '../../test/insertFixtureUsers'
import { recordAttempts } from '../auth/rateLimit'
import { type ChatFixture, openChatFixture } from '../chat/chatTestFixture'
import type { Database } from '../db/database'
import { followRoutes } from '../routes/follows'
import { umpireRoutes } from '../routes/umpires'
import { slugFor, slugMissLimit, type SlugRef } from './slugs'

/**
 * Every field that looks for teams or people outside the search engine takes
 * a whole slug, and offers by it only whom it may offer.
 *
 * 101 administers Demo League A and its Demo Hawks, and 105 the node. Shohei
 * Ohtani can sign in and shares no group with 101; Mike Piazza cannot sign
 * in.
 */

const READER = 101
const ADMIN = 105
const FALCONS = 'tem_fieldFalcons'
const PLACEHOLDER = 'tem_fieldPlaceholder'
const NOBODY = 'zzzz-zzzzzzzz'

const slugIn = async (
  db: Kysely<Database>,
  kind: SlugRef['kind'],
  id: string
): Promise<string> => {
  const slug = await slugFor(db, { kind, id })
  expect(slug, id).not.equals(undefined)
  return slug!
}

const misses = async (db: Kysely<Database>): Promise<number> =>
  (
    await db
      .selectFrom('rate_events')
      .select('id')
      .where('scope', '=', 'slug.miss')
      .execute()
  ).length

interface Row {
  id?: string
  userId?: string
}
const idOf = (row: Row): string => row.userId ?? row.id ?? ''

describe('a slug in every other field', function () {
  this.timeout(120000)

  let f: GroupFixture
  let db: Kysely<Database>
  const shohei = fixtureUserId(601)
  const mike = fixtureUserId(602)
  const hank = fixtureUserId(603)

  const get = async (
    path: string,
    as: number | null = READER
  ): Promise<{ status: number; body: any }> => {
    const response = await f.h.request('GET', path, undefined, as)
    return { status: response.status, body: await response.json() }
  }
  const list = async (
    path: string,
    as: number | null = READER
  ): Promise<Row[]> => {
    const { status, body } = await get(path, as)
    expect(status, JSON.stringify(body)).equals(200)
    return Array.isArray(body) ? body : body.people
  }
  const ids = async (
    path: string,
    as: number | null = READER
  ): Promise<string[]> => (await list(path, as)).map(idOf)
  const team = async (id: string): Promise<string> =>
    await slugIn(db, 'team', id)
  const user = async (id: string): Promise<string> =>
    await slugIn(db, 'user', id)

  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', umpireRoutes(db))
      // After the fixture's `/teams/:id`, as in the server.
      app.use('/api/v1', followRoutes(db, media))
    })
    db = f.h.db
    await insertFixtureUsers(
      db,
      (
        [
          [601, 'Shohei Ohtani', true],
          [602, 'Mike Piazza', false],
          [603, 'Hank Aaron', true]
        ] as const
      ).map(([id, name, login]) => ({
        id,
        legacyId: `usr_field_${id}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1],
        login_enabled: login,
        email: `field${id}@fields.example.test`,
        emailId: `email_field_${id}`
      }))
    )
    await db
      .insertInto('teams')
      .values([
        { id: FALCONS, name: 'Far Falcons' },
        { id: PLACEHOLDER, name: 'Far Placeholders', kind: 'external' }
      ])
      .execute()
    await db
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        league_id: f.leagueA,
        user_id: hank,
        role: 'member',
        source: 'manual'
      })
      .execute()
  })
  after(async () => {
    await f?.h.close()
  })
  beforeEach(async () => {
    await db.deleteFrom('rate_events').execute()
  })

  describe('for an opposing team or a group link', () => {
    const found = (text: string): string =>
      `/teams?view=public&query=${encodeURIComponent(text)}`

    it('finds a team as its name does, a placeholder and signed out included', async () => {
      for (const [id, name] of [
        [FALCONS, 'Far Falcons'],
        [PLACEHOLDER, 'Far Placeholders']
      ])
        for (const as of [READER, null]) {
          const bySlug = await list(found(await team(id)), as)
          const byName = await list(found(name), as)
          expect(bySlug, name).deep.equals(byName)
          expect(bySlug.map(idOf)).deep.equals([id])
        }
    })

    it('finds nobody, and no team where a league is looked for', async () => {
      expect(await ids(found(await user(shohei)))).deep.equals([])
      expect(await misses(db)).equals(1)
      expect(
        await ids(`/leagues?view=public&query=${await team(FALCONS)}`)
      ).deep.equals([])
      expect(await misses(db)).equals(2)
    })

    it('finds a league or a division as its name does, signed out too, and only of its kind', async () => {
      for (const [kind, id, path] of [
        ['league', f.leagueA, '/leagues'],
        ['division', f.divisionA, '/divisions']
      ] as const) {
        const typed = await slugIn(db, kind, id)
        const { name } = (await list(`${path}?view=public&query=`, null)).find(
          row => idOf(row) === id
        ) as unknown as { name: string }
        for (const as of [READER, null]) {
          const bySlug = await list(`${path}?view=public&query=${typed}`, as)
          expect(bySlug.map(idOf), kind).deep.equals([id])
          expect(
            await list(
              `${path}?view=public&query=${encodeURIComponent(name)}`,
              as
            )
          ).deep.include(bySlug[0])
        }
        for (const other of ['/leagues', '/divisions', '/teams'])
          if (other !== path)
            expect(
              await ids(`${other}?view=public&query=${typed}`)
            ).deep.equals([])
      }
    })

    it('finds only a league the reader administers among their own', async () => {
      const own = async (id: string, as: number): Promise<string[]> =>
        await ids(`/leagues?query=${await slugIn(db, 'league', id)}`, as)
      expect(await own(f.leagueA, READER)).deep.equals([f.leagueA])
      expect(await own(f.leagueB, READER)).deep.equals([])
      expect(await own(f.leagueB, ADMIN)).deep.equals([f.leagueB])
    })
  })

  it('finds a full team to follow, and no placeholder', async () => {
    const search = '/teams/search?q='
    expect(await list(search + (await team(FALCONS)))).deep.equals(
      await list(search + 'Falcons')
    )
    expect(await ids(search + (await team(FALCONS)))).deep.equals([FALCONS])
    expect(await ids(search + (await team(PLACEHOLDER)))).deep.equals([])
  })

  it('finds an account that can sign in to Add People, past the limit too', async () => {
    const search = `/users?forGroupKind=team&forGroupId=${f.teamA}&q=`
    const byName = await list(search + 'Shohei')
    expect(byName.map(idOf)).deep.equals([shohei])
    expect(await list(search + (await user(shohei)))).deep.equals(byName)
    expect(await ids(search + (await user(mike)))).deep.equals([])
    expect(
      await ids(`${search}${await user(shohei)}&exclude=${shohei}`)
    ).deep.equals([])
    const limit = slugMissLimit(actor(READER).userId)
    await recordAttempts(db, [limit], limit.limit)
    expect(await ids(search + (await user(shohei)))).deep.equals([shohei])
  })

  for (const [field, search] of [
    ['User management', '/users?view=directory&q='],
    ['Node administrators', '/users?view=administration&query=']
  ])
    it(`finds an open account in ${field}, and counts no miss for anybody else`, async () => {
      const byName = await list(search + 'Shohei', ADMIN)
      expect(byName.map(idOf)).deep.equals([shohei])
      expect(await list(search + (await user(shohei)), ADMIN)).deep.equals(
        byName
      )
      expect(await ids(search + (await user(mike)), ADMIN)).deep.equals([])
      expect((await get(search + NOBODY)).status).equals(403)
      expect(await misses(db)).equals(0)
      expect(await ids(search + NOBODY, ADMIN)).deep.equals([])
      expect(await misses(db)).equals(1)
    })

  it('finds only an administrator where only they are listed', async () => {
    const search = '/users?view=administration&nodeAdmin=true&query='
    const admin = fixtureUserId(ADMIN)
    expect(await ids(search + (await user(admin)), ADMIN)).deep.equals([admin])
    expect(await ids(search + (await user(shohei)), ADMIN)).deep.equals([])
  })

  describe('for a league’s umpires', () => {
    const search = (text: string): string =>
      `/leagues/${f.leagueA}/umpire-candidates?q=${text}`

    it('finds somebody of the league, and no stranger', async () => {
      const byName = await list(search('Hank'))
      expect(byName.map(idOf)).deep.equals([hank])
      expect(await list(search(await user(hank)))).deep.equals(byName)
      expect(await ids(search(await user(shohei)))).deep.equals([])
    })

    it('counts no miss for whoever may not search the league', async () => {
      expect((await get(search(NOBODY), 102)).status).equals(403)
      expect(await misses(db)).equals(0)
    })

    it('answers two misses at once, with an old one to clear', async () => {
      const { userId } = actor(READER)
      await recordAttempts(db, [slugMissLimit(userId)])
      await db
        .updateTable('rate_events')
        .set({ at: new Date(Date.now() - 86_400_000) })
        .execute()
      const answers = await Promise.all(
        [0, 1].map(async () => await get(search(NOBODY)))
      )
      expect(answers).deep.equals([
        { status: 200, body: { people: [] } },
        { status: 200, body: { people: [] } }
      ])
      expect(await misses(db), 'the old one is gone').equals(2)
    })
  })

  describe('for one person (`GET /users?slug=`)', () => {
    const search = '/users?slug='

    it('answers a signed-in reader the id and the public short name alone', async () => {
      const typed = await user(shohei)
      expect(await list(search + typed)).deep.equals([
        { userId: shohei, shortName: 'Shohei O' }
      ])
      expect((await get(search + typed, null)).status).equals(401)
    })

    it('answers nobody for a team, a suspended account or a slug nobody holds', async () => {
      expect(await list(search + (await team(FALCONS)))).deep.equals([])
      expect(await list(search + NOBODY)).deep.equals([])
      expect(await misses(db)).equals(2)
      const suspend = async (at: Date | null): Promise<void> => {
        await db
          .updateTable('users')
          .set({ disabled_at: at })
          .where('id', '=', shohei)
          .execute()
      }
      await suspend(new Date())
      try {
        expect(await list(search + (await user(shohei)))).deep.equals([])
      } finally {
        await suspend(null)
      }
    })

    it('refuses anything beside the slug, and an empty one', async () => {
      for (const path of [
        `${search}${NOBODY}&q=hank`,
        search,
        `${search}a&slug=b`
      ])
        expect((await get(path)).status, path).equals(400)
    })

    it('past the limit, answers only whom the reader may open', async () => {
      const limit = slugMissLimit(actor(READER).userId)
      await recordAttempts(db, [limit], limit.limit)
      expect(await list(search + (await user(shohei)))).deep.equals([])
      expect(
        await ids(search + (await user(actor(READER).userId)))
      ).deep.equals([actor(READER).userId])
    })
  })

  describe('on a TV', () => {
    const gehrig = fixtureUserId(102)

    before(async () => {
      await db
        .insertInto('games')
        .values({
          id: 'gam_field_tv',
          home_team_id: 'tem_account',
          away_team_id: PLACEHOLDER,
          start_at: new Date('2026-09-01T00:00:00Z')
        })
        .execute()
      await db
        .insertInto('videos')
        .values({
          id: 'vid_field_tv',
          game_id: 'gam_field_tv',
          title: 'Field',
          kind: 'program',
          storage: 'local',
          status: 'ready',
          created_at: new Date('2026-09-02T00:00:00Z')
        })
        .execute()
      await db
        .insertInto('game_player_stats')
        .values({
          id: 'stat_field_tv',
          game_id: 'gam_field_tv',
          gumbo_id: 102,
          team_id: 'tem_account',
          pa: 1
        })
        .execute()
    })

    it('finds a team whose videos the viewer may watch, and no other', async () => {
      const search = '/teams?hasVideo=1&q='
      const byName = await list(search + 'Hawks')
      expect(byName.map(idOf)).deep.equals(['tem_account'])
      expect(await list(search + (await team('tem_account')))).deep.equals(
        byName
      )
      expect(await ids(search + (await team(FALCONS)))).deep.equals([])
    })

    it('finds a player whose videos the viewer may watch, and no other', async () => {
      const search = '/users?hasVideo=1&q='
      const byName = await list(search + 'Lou')
      expect(byName.map(idOf)).deep.equals([gehrig])
      expect(await list(search + (await user(gehrig)))).deep.equals(byName)
      expect(await ids(search + (await user(shohei)))).deep.equals([])
    })
  })
})

describe('a slug in the chat’s fields', function () {
  this.timeout(120000)
  let fixture: ChatFixture

  before(async function () {
    const opened = await openChatFixture('slug_fields')
    if (opened == null) {
      this.skip()
      return
    }
    fixture = opened
  })
  after(async () => {
    await fixture?.close()
  })

  const keys = async (path: string, query: string): Promise<string[]> => {
    const answer = await fixture.call('Hc', 'GET', path + query)
    expect(answer.status, JSON.stringify(answer.body)).equals(200)
    return (answer.body as Array<{ userId: string }>).map(row =>
      fixture.keyOf(row.userId)
    )
  }
  const slugOf = async (key: string): Promise<string> =>
    await slugIn(fixture.db, 'user', fixture.id(key))

  it('finds whom the reader may message, and nobody else', async () => {
    const path = '/chat/dm-candidates?q='
    await fixture.person('Stranger')
    expect(await keys(path, ''))
      .includes('G1')
      .and.not.includes('Stranger')
    expect(await keys(path, await slugOf('G1'))).deep.equals(['G1'])
    expect(await keys(path, await slugOf('Stranger'))).deep.equals([])
    // Of one person asked for by id, only that person.
    const one = `/chat/dm-candidates?userId=${fixture.id('Ha')}&q=`
    expect(await keys(one, await slugOf('Ha'))).deep.equals(['Ha'])
  })

  it('finds an adult a chat with a minor may include, and nobody else', async () => {
    const path = `/chat/included-adults?playerIds=${fixture.id('P')}&q=`
    expect(await keys(path, ''))
      .includes('G1')
      .and.not.includes('L')
    expect(await keys(path, await slugOf('G1'))).deep.equals(['G1'])
    expect(await keys(path, await slugOf('L'))).deep.equals([])
  })
})
