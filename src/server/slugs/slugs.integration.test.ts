import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { slugOf } from '../../common/slug'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import { attemptsLeft, recordAttempts } from '../auth/rateLimit'
import type { Actor } from '../auth/sessions'
import { type Database, makeDatabase } from '../db/database'
import { insertUser } from '../users/insertUser'
import { findSlug, slugFor, slugMissLimit, type SlugRef } from './slugs'

const EITHER = ['team', 'user'] as const
const COLUMN = {
  user: 'user_id',
  team: 'team_id',
  league: 'league_id',
  division: 'division_id',
  season: 'season_id'
} as const

describe('slugs', function () {
  this.timeout(120000)
  const name = `teamstation_slug_lookup_${process.pid}_${Date.now()}`
  let admin: Pool
  let db: Kysely<Database>
  let teams = 0

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(testDatabaseUrlOf(name))
  })
  after(async () => {
    await db?.destroy()
    await dropScratchDatabase(admin, name)
    await admin.end()
  })

  const person = async (
    first: string | null,
    last: string | null = null,
    on = db
  ): Promise<SlugRef> => ({
    kind: 'user',
    id: await insertUser(on, {
      display_name:
        first == null
          ? 'New account'
          : [first, last].filter(part => part != null).join(' '),
      first_name: first,
      last_name: last
    })
  })
  const team = async (called: string, on = db): Promise<SlugRef> => {
    const id = `tem_slugs_${++teams}`
    await on.insertInto('teams').values({ id, name: called }).execute()
    return { kind: 'team', id }
  }
  /** A league, a season of it and a division in that season. */
  const groups = async (): Promise<SlugRef[]> => {
    const n = ++teams
    const [league, season, division] = [`lge_${n}`, `szn_${n}`, `div_${n}`]
    const dates = {
      starts_on: '2027-03-01',
      ends_on: '2027-06-01',
      timezone: 'America/Los_Angeles'
    }
    await db
      .insertInto('leagues')
      .values({ id: league, name: 'Las Vegas Softball' })
      .execute()
    await db
      .insertInto('seasons')
      .values({ id: season, league_id: league, name: 'Spring 2027', ...dates })
      .execute()
    await db
      .insertInto('divisions')
      .values({
        id: division,
        league_id: league,
        season_id: season,
        name: '12U Majors',
        year: 2027,
        ...dates
      })
      .execute()
    return [
      { kind: 'league', id: league },
      { kind: 'season', id: season },
      { kind: 'division', id: division }
    ]
  }
  const held = async (ref: SlugRef): Promise<string> => {
    const slug = await slugFor(db, ref)
    expect(slug, ref.id).not.equals(undefined)
    return slug!
  }
  const rename = async (
    ref: SlugRef,
    display: string,
    first: string | null,
    last: string | null
  ): Promise<void> => {
    await db
      .updateTable('users')
      .set({ display_name: display, first_name: first, last_name: last })
      .where('id', '=', ref.id)
      .execute()
  }
  /** The names and mark `deleteAccount` writes in one update. */
  const remove = async (ref: SlugRef): Promise<void> => {
    await db
      .updateTable('users')
      .set({
        display_name: 'Deleted user',
        first_name: 'Deleted user',
        last_name: null,
        login_enabled: false,
        disabled_at: new Date(),
        deleted_at: new Date()
      })
      .where('id', '=', ref.id)
      .execute()
  }
  const rows = async (ref: SlugRef): Promise<number> =>
    (
      await db
        .selectFrom('slugs')
        .select('slug')
        .where(COLUMN[ref.kind], '=', ref.id)
        .execute()
    ).length
  const reader = async (): Promise<Actor> => ({
    userId: (await person('Lou', 'Gehrig')).id,
    isAdmin: false,
    scopes: []
  })

  it('gives two rows written at once a slug each', async () => {
    const both = await Promise.all([
      person('Mookie', 'Betts'),
      person('Mookie', 'Betts'),
      team('San Diego Padres'),
      team('San Diego Padres')
    ])
    const slugs = await Promise.all(both.map(held))
    expect(new Set(slugs).size).equals(4)
    expect(slugs.map(slug => slug.split('-')[0])).deep.equals([
      'moob',
      'moob',
      'sandiego',
      'sandiego'
    ])
    for (const slug of slugs) expect(slugOf(slug)).equals(slug)
  })

  it('draws again when a person and a team come out alike', async () => {
    await db
      .transaction()
      .execute(async trx => {
        await sql`create sequence slug_draws`.execute(trx)
        await sql`create or replace function ts_slug_suffix(size int) returns text
        language sql volatile as $$
          select case when n <= 3 then repeat('a', size)
                      else left(md5(n::text), size) end
            from (select nextval('slug_draws') as n) draw
        $$`.execute(trx)
        const pair = [
          await person('Tig', 'Ers', trx),
          await team('tige', trx),
          await person('Tig', 'Ers', trx)
        ]
        const slugs = await Promise.all(
          pair.map(async ref => await slugFor(trx, ref))
        )
        expect(slugs[0]).equals('tige-aaaaaaaa')
        expect(new Set(slugs).size).equals(3)
        for (const slug of slugs) expect(slug).match(/^tige-[a-f0-9]{8}$/)
        throw new Error('put the draw back')
      })
      .catch((error: unknown) => {
        expect((error as Error).message).equals('put the draw back')
      })
  })

  it('refuses a slug that names two owners, or none', async () => {
    const [who, what] = [await person('Aaron', 'Judge'), await team('Cubs')]
    for (const values of [
      { slug: 'both-7k2q9xwd', user_id: who.id, team_id: what.id },
      { slug: 'pair-7k2q9xwd', team_id: what.id, league_id: what.id },
      { slug: 'none-7k2q9xwd', user_id: null, team_id: null }
    ]) {
      const refused = await db
        .insertInto('slugs')
        .values(values)
        .execute()
        .then(
          () => undefined,
          (error: unknown) => (error as { constraint?: string }).constraint
        )
      expect(refused).equals('slugs_one_owner')
    }
  })

  it('replaces the placeholder’s slug at the first name, and keeps it through a rename', async () => {
    const who = await person(null)
    const before = await held(who)
    expect(before.startsWith('newa-')).equals(true)
    // Nothing of the name changed yet.
    await rename(who, 'New account', null, null)
    expect(await held(who)).equals(before)
    await rename(who, 'Mookie Betts', 'Mookie', 'Betts')
    const named = await held(who)
    expect(named.startsWith('moob-')).equals(true)
    await rename(who, 'Bo Bichette', 'Bo', 'Bichette')
    expect(await held(who)).equals(named)
    expect(await rows(who)).equals(1)
    expect(await findSlug(db, await reader(), before, EITHER)).equals(undefined)
  })

  it('removes the slug of a deleted person, named or not, and gives them no other', async () => {
    for (const who of [await person('Mookie', 'Betts'), await person(null)]) {
      const slug = await held(who)
      await remove(who)
      expect(await rows(who)).equals(0)
      expect(await slugFor(db, who)).equals(undefined)
      expect(await findSlug(db, await reader(), slug, EITHER)).equals(undefined)
      await rename(who, 'New account', null, null)
      await rename(who, 'Mookie Betts', 'Mookie', 'Betts')
      expect(await rows(who)).equals(0)
    }
  })

  it('goes with its row', async () => {
    const [who, what] = [await person('Aaron', 'Judge'), await team('Cubs')]
    await db.deleteFrom('users').where('id', '=', who.id).execute()
    await db.deleteFrom('teams').where('id', '=', what.id).execute()
    expect([await rows(who), await rows(what)]).deep.equals([0, 0])
    expect(await slugFor(db, who)).equals(undefined)
    expect(await slugFor(db, what)).equals(undefined)
  })

  it('finds a team or person by the whole slug, of the kinds asked for', async () => {
    const actor = await reader()
    const [who, what] = [await person('Mookie', 'Betts'), await team('Cubs')]
    const [person_, team_] = [await held(who), await held(what)]
    expect(
      await findSlug(db, actor, ` ${person_.toUpperCase()} `, EITHER)
    ).deep.equals({ ...who, pastLimit: false })
    expect(await findSlug(db, actor, team_, EITHER)).deep.equals({
      ...what,
      pastLimit: false
    })
    expect(await findSlug(db, actor, person_, ['team'])).equals(undefined)
    expect(await findSlug(db, actor, team_, ['user'])).equals(undefined)
    expect(await findSlug(db, actor, person_.slice(0, -1), EITHER)).equals(
      undefined
    )
    // Signed out: the team, and never the person.
    expect(await findSlug(db, null, team_, EITHER)).deep.equals({
      ...what,
      pastLimit: false
    })
    expect(await findSlug(db, null, person_, EITHER)).equals(undefined)
  })

  it('finds a league, a season and a division, each only where it is looked for, signed out too', async () => {
    const actor = await reader()
    const found = await groups()
    for (const [index, ref] of found.entries()) {
      const slug = await held(ref)
      expect(slug.split('-')[0]).equals(
        ['lasvegas', 'spring2027', '12umajors'][index]
      )
      for (const as of [actor, null]) {
        expect(await findSlug(db, as, slug, [ref.kind])).deep.equals({
          ...ref,
          pastLimit: false
        })
        const others = found
          .filter(other => other !== ref)
          .map(other => other.kind)
        expect(await findSlug(db, as, slug, [...others, ...EITHER])).equals(
          undefined
        )
      }
    }
    for (const [index, table] of [
      [2, 'divisions'],
      [1, 'seasons'],
      [0, 'leagues']
    ] as const) {
      await db.deleteFrom(table).where('id', '=', found[index].id).execute()
      expect(await rows(found[index])).equals(0)
      expect(await slugFor(db, found[index])).equals(undefined)
    }
  })

  it('leads from a merged row to the one it became', async () => {
    const actor = await reader()
    const people = [
      await person('Mookie', 'Betts'),
      await person('Markus', 'Betts'),
      await person('Mookie', 'Betts')
    ]
    const clubs = [await team('Cubs'), await team('Tigers'), await team('Reds')]
    const slugs = await Promise.all([...people, ...clubs].map(held))
    for (const [table, chain] of [
      ['users', people],
      ['teams', clubs]
    ] as const)
      for (const [index, ref] of chain.slice(0, -1).entries())
        await db
          .updateTable(table)
          .set({ merged_into: chain[index + 1].id })
          .where('id', '=', ref.id)
          .execute()
    for (const [index, slug] of slugs.entries()) {
      const chain = index < 3 ? people : clubs
      expect(await findSlug(db, actor, slug, EITHER)).deep.equals({
        ...chain[2],
        pastLimit: false
      })
      expect(await held(chain[index % 3])).equals(slugs[index < 3 ? 2 : 5])
    }
    // Nobody is reached through a row merged into a deleted person.
    await remove(people[2])
    expect(await findSlug(db, actor, slugs[0], EITHER)).equals(undefined)
    expect(await slugFor(db, people[0])).equals(undefined)
  })

  it('counts what an account misses, and says when it has none left', async () => {
    const actor = await reader()
    const rules = [slugMissLimit(actor.userId)]
    const [who, what] = [await person('Mookie', 'Betts'), await team('Cubs')]
    const [person_, team_] = [await held(who), await held(what)]
    const left = async (): Promise<number> => await attemptsLeft(db, rules)

    expect(await left()).equals(60)
    // A find, and text that is no slug, cost nothing.
    await findSlug(db, actor, person_, EITHER)
    await findSlug(db, actor, 'jean-pierre', EITHER)
    expect(await left()).equals(60)
    // Nobody there, and somebody this field does not look for.
    await findSlug(db, actor, 'zzzz-7k2q9xwd', EITHER)
    await findSlug(db, actor, person_, ['team'])
    expect(await left()).equals(58)
    // Nothing is counted for a signed-out reader.
    const events = async (): Promise<number> =>
      (await db.selectFrom('rate_events').select('id').execute()).length
    const before = await events()
    await findSlug(db, null, 'zzzz-7k2q9xwd', EITHER)
    expect(await events()).equals(before)

    await recordAttempts(db, rules, 58)
    expect(await findSlug(db, actor, person_, EITHER)).deep.equals({
      ...who,
      pastLimit: true
    })
    expect(await findSlug(db, actor, team_, EITHER)).deep.equals({
      ...what,
      pastLimit: false
    })
    // Past the limit a miss is no longer written down.
    const full = await events()
    await findSlug(db, actor, 'zzzz-7k2q9xwd', EITHER)
    expect(await events()).equals(full)
    // Another account has its own.
    expect(
      (await findSlug(db, await reader(), person_, EITHER))?.pastLimit
    ).equals(false)

    // Ten minutes later they are forgotten, and pruned by the next miss.
    await db
      .updateTable('rate_events')
      .set({ at: new Date(Date.now() - 601_000) })
      .where('key', '=', actor.userId)
      .execute()
    expect(await left()).equals(60)
    expect((await findSlug(db, actor, person_, EITHER))?.pastLimit).equals(
      false
    )
    await findSlug(db, actor, 'zzzz-7k2q9xwd', EITHER)
    expect(await left()).equals(59)
    expect(await events()).equals(before - 1)
  })
})
