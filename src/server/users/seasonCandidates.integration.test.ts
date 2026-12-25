import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { asSeasonCandidatePage } from '../../common/api'
import {
  everyPage,
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import { attemptsLeft } from '../auth/rateLimit'
import { slugFor, slugMissLimit } from '../slugs/slugs'
import { nameCursors } from './namePages'
import { runSpoken } from './readerNames'
import {
  leaguePeopleAmong,
  seasonCandidateQueryOf,
  seasonCandidates
} from './seasonCandidates'

describe('who may be added to a season', function () {
  this.timeout(120000)
  let w: SeasonPlayersWorld
  const cursors = nameCursors('a server secret')

  const read = async (
    query: Record<string, unknown> = {},
    db = w.db
  ): Promise<ReturnType<typeof asSeasonCandidatePage>> =>
    asSeasonCandidatePage(
      await seasonCandidates(
        db,
        w.admin,
        w.league,
        seasonCandidateQueryOf(cursors, { forSeason: w.spring, ...query })
      )
    )
  const found = async (
    query: Record<string, unknown> = {}
  ): Promise<string[]> =>
    (
      await everyPage(
        async after =>
          await read({ ...query, ...(after == null ? {} : { after }) })
      )
    )
      .flat()
      .map(row => row.userId)

  before(async function () {
    w = await seasonPlayersWorld()
  })
  beforeEach(async function () {
    await w.db.deleteFrom('season_players').execute()
    await w.db.deleteFrom('memberships').execute()
    await w.db.deleteFrom('league_pool_identities').execute()
  })
  after(async () => {
    await w?.close()
  })

  it('offers the league’s players past and present and other seasons’ added ones, by name, and nobody else', async function () {
    const [now, past, parented, added, stranger, visitor, staff] =
      await w.people([
        'Mookie Betts',
        'Aaron Judge',
        'Juan Soto',
        'Bobby Witt',
        'Mike Trout',
        'Shohei Ohtani',
        'Gerrit Cole'
      ])
    const fall = await w.team('Demo Hawks', w.league, w.fallDivision)
    const gone = await w.team('Demo Gone', w.league, w.springDivision, false)
    // The league's by its parent, a division of it.
    const child = await w.team('Demo Child', w.league)
    await w.db
      .insertInto('division_team_parents')
      .values({ division_id: w.fallDivision, team_id: child })
      .execute()
    const theirs = await w.team('Demo Theirs', w.otherLeague, w.otherDivision)
    const visiting = await w.team('Demo Visitors', w.otherLeague)
    await w.play(fall, [now])
    await w.play(gone, [past])
    await w.play(child, [parented])
    await w.play(theirs, [stranger])
    await w.play(visiting, [visitor])
    await w.play(fall, [staff], false)
    await w.add(w.fall, [added])
    await w.add(w.otherSeason, [stranger])

    expect(await found()).deep.equals([past, added, parented, now])
    const everybody = [now, past, parented, added, stranger, visitor, staff]
    const known = await leaguePeopleAmong(w.db, w.league, everybody)
    expect([...known].sort()).deep.equals([now, past, parented, added].sort())
    expect((await leaguePeopleAmong(w.db, w.league, [])).size).equals(0)

    // The card Add Player draws, with what was typed when something was.
    const [card] = (await read({ q: 'mook' })).items
    expect(card).deep.include({
      userId: now,
      shortName: 'Mookie Betts',
      tier: 'league',
      matched: ['mook'],
      avatarUrl: null
    })
    expect((await read()).items[0]).not.have.property('matched')
    // Added to another season and on no team: read in full, but by no model.
    const nameOf = async (): Promise<string | undefined> =>
      (await read({ q: 'bobby' })).items[0]?.shortName
    expect(await nameOf()).equals('Bobby Witt')
    expect(await runSpoken(nameOf)).equals('Bobby W')

    // A visiting team brings its players in only while it plays there.
    const visit = async (active: boolean): Promise<void> => {
      await w.db
        .insertInto('division_teams')
        .values({ division_id: w.springDivision, team_id: visiting, active })
        .onConflict(oc =>
          oc.columns(['division_id', 'team_id']).doUpdateSet({ active })
        )
        .execute()
    }
    await visit(true)
    expect(await found()).not.includes(visitor)
    await visit(false)
    expect(await found()).not.includes(visitor)
  })

  it('offers again whoever an assessment or a draft made, once taken out of their only season', async function () {
    const [made, theirs] = await w.people(['Mookie Betts', 'Mike Trout'])
    const old = await w.person('Aaron Judge')
    const kept = await w.person('Aaron Judge')
    await w.merge(old, kept)
    const make = async (id: string, leagueId: string): Promise<void> => {
      await w.db
        .insertInto('league_pool_identities')
        .values({ user_id: id, league_id: leagueId })
        .execute()
    }
    await make(made, w.league)
    await make(old, w.league)
    await make(theirs, w.otherLeague)
    await w.add(w.spring, [made])
    expect(await found()).deep.equals([kept])
    await w.db.deleteFrom('season_players').execute()
    expect(await found()).deep.equals([kept, made])
    const known = await leaguePeopleAmong(w.db, w.league, [
      made,
      old,
      kept,
      theirs
    ])
    expect([...known].sort()).deep.equals([made, old, kept].sort())
  })

  it('leaves out whoever is in the season, under any account of theirs, and closed accounts', async function () {
    const [plays, direct, closed, open, back] = await w.people([
      'Mookie Betts',
      'Aaron Judge',
      'Juan Sotto',
      'Juan Soto',
      'Bobby Witt'
    ])
    const deleted = await w.person('Ronald Acuna', {
      disabled_at: new Date(),
      deleted_at: new Date()
    })
    const fall = await w.team('Demo Hawks', w.league, w.fallDivision)
    const spring = await w.team('Demo Owls', w.league, w.springDivision)
    await w.play(fall, [plays, direct, closed, open, back, deleted])
    await w.play(spring, [plays])
    await w.add(w.spring, [direct, closed])
    await w.merge(closed, open)
    expect(await found()).deep.equals([back])
    expect([
      ...(await leaguePeopleAmong(w.db, w.league, [deleted, closed]))
    ]).deep.equals([closed])
    // Known by a place a closed account holds, and offered as who they are.
    await w.db.deleteFrom('season_players').execute()
    await w.db.deleteFrom('memberships').where('user_id', '=', open).execute()
    expect(await found({ q: 'juan' })).deep.equals([open])
    expect(
      [...(await leaguePeopleAmong(w.db, w.league, [open, closed]))].sort()
    ).deep.equals([open, closed].sort())
  })

  it('finds one of them by a whole slug, alone and at any place in the list, and nobody it does not offer', async function () {
    const [mookie, aaron, inIt, stranger] = await w.people([
      'Mookie Betts',
      'Aaron Judge',
      'Juan Soto',
      'Mike Trout'
    ])
    const old = await w.person('Mookie Betts')
    const oldSlug = await slugFor(w.db, { kind: 'user', id: old })
    await w.merge(old, mookie)
    const slugOf = async (id: string): Promise<string> =>
      (await slugFor(w.db, { kind: 'user', id }))!
    const fall = await w.team('Demo Hawks', w.league, w.fallDivision)
    await w.play(fall, [mookie, aaron, inIt])
    await w.add(w.spring, [inIt])

    const slug = await slugOf(mookie)
    const { items, nextCursor } = await read({ q: ` ${slug.toUpperCase()}` })
    expect(items.map(row => row.userId)).deep.equals([mookie])
    expect(items[0].matched).deep.equals(slug.split('-'))
    expect(nextCursor).equals(null)
    // A merged account's slug still leads to who they are now.
    expect(await found({ q: oldSlug })).deep.equals([mookie])
    // In the season already, or not the league's: nobody, as by name.
    expect(await found({ q: await slugOf(inIt) })).deep.equals([])
    expect(await found({ q: await slugOf(stranger) })).deep.equals([])
    expect(await found({ q: slug.slice(0, -1) })).deep.equals([])
  })

  it('looks for a slug on the first page alone, so a miss counts once', async function () {
    const all = await w.people(['Mookie Betts', 'Aaron Judge'])
    await w.play(await w.team('Demo Hawks', w.league, w.fallDivision), all)
    const { nextCursor } = await read({ limit: '1' })
    const left = async (): Promise<number> =>
      await attemptsLeft(w.db, [slugMissLimit(w.admin.userId)])
    const was = await left()
    const nobody = { q: 'zzzz-7k2q9xwd' }
    await read({ ...nobody, after: nextCursor })
    expect(await left()).equals(was)
    await read(nobody)
    expect(await left()).equals(was - 1)
  })

  it('refuses a query it does not take', function () {
    const refused = (query: Record<string, unknown>): void => {
      expect(
        () =>
          seasonCandidateQueryOf(cursors, { forSeason: 'szn_demo', ...query }),
        JSON.stringify(query)
      )
        .throws()
        .with.property('status', 400)
    }
    for (const query of [
      { forSeason: '' },
      { forSeason: ['szn_a', 'szn_b'] },
      { forSeason: 'x'.repeat(101) },
      { forTeam: 'tem_demo' },
      { externalId: '4' },
      { guardedBy: 'me' },
      { capped: '1' },
      { cursor: 'x' },
      { q: ['a', 'b'] },
      { q: 'x'.repeat(101) },
      { limit: '0' },
      { limit: '101' },
      { limit: '1.5' },
      { limit: 'ten' },
      { after: 'not a cursor' },
      { after: Buffer.from('[1,2]').toString('base64url') },
      { after: Buffer.from('["a","b"]').toString('base64url') },
      { after: Buffer.from('["a\\u0000"]').toString('base64url') }
    ])
      refused(query)
    expect(
      seasonCandidateQueryOf(cursors, { forSeason: 'szn_demo', q: ' mookie ' })
    ).deep.equals({ seasonId: 'szn_demo', q: 'mookie', limit: 50, cursors })
  })

  it('hands on no name in where a page ended', async function () {
    const [betts, judge] = await w.people(['Mookie Betts', 'Aaron Judge'])
    await w.add(w.fall, [betts, judge])
    for (const query of [{ limit: '1' }, { limit: '1', q: 'o' }]) {
      const first = await runSpoken(async () => await read(query))
      const cursor = first.nextCursor ?? ''
      const held = Buffer.from(cursor, 'base64url').toString('utf8')
      if (query.q == null) {
        const next = await read({ ...query, after: cursor })
        expect(next.items.map(one => one.userId)).deep.equals([betts])
      }
      expect(held.toLowerCase()).not.match(/judge|betts/)
    }
  })

  it('pages with no gap or repeat, and runs the same statements for 2,000 people as for 20', async function () {
    const fall = await w.team('Demo Hawks', w.league, w.fallDivision)
    const few = await w.people(
      Array.from({ length: 20 }, (_, i) => `Mookie Demo${i}`)
    )
    await w.play(fall, few)
    const statements = async (
      query: Record<string, unknown>
    ): Promise<number> => {
      w.counted.statements = 0
      expect((await read(query, w.counting)).items).lengthOf(10)
      return w.counted.statements
    }
    const small = [
      await statements({ limit: '10' }),
      await statements({ limit: '10', q: 'mookie' })
    ]
    const many = await w.people(
      Array.from({ length: 1980 }, (_, i) => `Player${i} Demo`)
    )
    await w.play(fall, many)
    expect([
      await statements({ limit: '10' }),
      await statements({ limit: '10', q: 'mookie' })
    ]).deep.equals(small)
    const all = await found({ limit: '100' })
    expect(all).lengthOf(2000)
    expect(new Set(all).size).equals(2000)
  })
})
