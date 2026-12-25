import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import {
  asSeasonPlayerPage,
  type SeasonPlayer,
  type SeasonPlayerChanges,
  type SeasonPlayersSaved
} from '../../common/seasons'
import { userIdOfGumbo } from '../../common/userId'
import { recordStatements } from '../../test/pgStatements'
import {
  everyPage,
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import { slugFor } from '../slugs/slugs'
import { nameAskOf, nameCursors } from '../users/namePages'
import { runSpoken } from '../users/readerNames'
import {
  enrollInSeason,
  inSeason,
  removeFromSeason,
  seasonPeople,
  seasonPlayer,
  seasonPlayerPage
} from './players'
import { saveSeasonPlayers } from './savePlayers'

describe('a season’s players', function () {
  this.timeout(120000)
  let w: SeasonPlayersWorld
  const cursors = nameCursors('a server secret')

  const read = async (
    query: Record<string, unknown> = {},
    db = w.db
  ): Promise<ReturnType<typeof asSeasonPlayerPage>> =>
    asSeasonPlayerPage(
      await seasonPlayerPage(
        db,
        w.admin,
        null,
        w.spring,
        nameAskOf(cursors, query, 'cursor')
      )
    )
  const listed = async (
    query: Record<string, unknown> = {}
  ): Promise<SeasonPlayer[]> =>
    (
      await everyPage(
        async cursor =>
          await read({ ...query, ...(cursor == null ? {} : { cursor }) })
      )
    ).flat()
  const ids = (players: SeasonPlayer[]): string[] =>
    players.map(player => player.userId)
  const add = async (
    userIds: string[],
    seasonId = w.spring
  ): Promise<string[]> =>
    await w.db
      .transaction()
      .execute(async trx => await enrollInSeason(trx, seasonId, userIds))
  const remove = async (userId: string): Promise<Set<string>> =>
    await w.db
      .transaction()
      .execute(async trx => await removeFromSeason(trx, w.spring, [userId]))

  before(async function () {
    w = await seasonPlayersWorld()
  })
  beforeEach(async function () {
    await w.db.deleteFrom('season_players').execute()
    await w.db.deleteFrom('memberships').execute()
  })
  after(async () => {
    await w?.close()
  })

  it('lists who was added, who plays and who does both, each once, by name', async function () {
    const [added, plays, both, twice] = await w.people([
      'Mookie Betts',
      'Aaron Judge',
      'Juan Soto',
      'Bobby Witt'
    ])
    const hawks = await w.team('Demo Hawks', w.league, w.springDivision)
    const [second] = [
      await w.db
        .insertInto('divisions')
        .values({
          id: 'sea_sp_second',
          league_id: w.league,
          season_id: w.spring,
          name: 'Demo Coast',
          year: 2027,
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ]
    const owls = await w.team('Demo Owls', w.league, second.id)
    await w.play(hawks, [plays, both, twice])
    await w.play(owls, [twice])
    await w.add(w.spring, [added, both])

    const page = await read()
    expect(page.total).equals(4)
    expect(page.nextCursor).equals(null)
    expect(
      page.items.map(({ userId, added: direct, teams }) => ({
        userId,
        direct,
        teams: teams.map(team => `${team.name}, ${team.division}`)
      }))
    ).deep.equals([
      { userId: plays, direct: false, teams: ['Demo Hawks, Demo Majors'] },
      {
        userId: twice,
        direct: false,
        teams: ['Demo Hawks, Demo Majors', 'Demo Owls, Demo Coast']
      },
      { userId: both, direct: true, teams: ['Demo Hawks, Demo Majors'] },
      { userId: added, direct: true, teams: [] }
    ])
    // Those on no team of the season alone, which a draft offers.
    const { rows } = await sql<{
      id: string
    }>`select id from (${seasonPeople(w.spring, { rostered: false })}) p`.execute(
      w.db
    )
    expect(rows.map(row => row.id)).deep.equals([added])
    await w.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', owls)
      .execute()
  })

  it('leaves out inactive and merged teams, staff, other seasons, and disabled and deleted accounts', async function () {
    const [inactive, folded, staff, elsewhere, playsFall] = await w.people([
      'Mike Trout',
      'Mookie Betts',
      'Aaron Judge',
      'Juan Soto',
      'Bobby Witt'
    ])
    const disabled = await w.person('Shohei Ohtani', {
      disabled_at: new Date()
    })
    const deleted = await w.person('Ronald Acuna', {
      disabled_at: new Date(),
      deleted_at: new Date()
    })
    const gone = await w.team('Demo Gone', w.league, w.springDivision, false)
    const kept = await w.team('Demo Kept', w.league, w.springDivision)
    const merged = await w.team('Demo Folded', w.league, w.springDivision)
    const fall = await w.team('Demo Fall', w.league, w.fallDivision)
    await w.play(gone, [inactive])
    await w.play(merged, [folded])
    await w.play(kept, [staff], false)
    await w.play(kept, [disabled, deleted])
    await w.play(fall, [playsFall])
    await w.add(w.fall, [elsewhere])
    await w.add(w.spring, [disabled, deleted])
    await w.db
      .updateTable('teams')
      .set({ merged_into: kept })
      .where('id', '=', merged)
      .execute()

    expect((await read()).items).deep.equals([])
    expect((await read()).total).equals(0)
    const everybody = [
      inactive,
      folded,
      staff,
      elsewhere,
      playsFall,
      disabled,
      deleted
    ]
    expect([...(await inSeason(w.db, w.spring, everybody))]).deep.equals([])
    expect([...(await inSeason(w.db, w.fall, everybody))].sort()).deep.equals(
      [elsewhere, playsFall].sort()
    )
  })

  it('knows a person merged twice as one, whichever account holds the row', async function () {
    const [first, second, open] = await w.people([
      'Mookie Bets',
      'Mookie Bettz',
      'Mookie Betts'
    ])
    const hawks = await w.team('Demo Hawks', w.league, w.springDivision)
    await w.add(w.spring, [first])
    await w.play(hawks, [open])
    await w.merge(first, second)
    await w.merge(second, open)

    const players = await listed()
    expect(players).lengthOf(1)
    expect(players[0]).deep.include({
      userId: open,
      added: true
    })
    expect(players[0].teams.map(team => team.name)).deep.equals(['Demo Hawks'])
    // Any id of theirs asks about them, and adds nothing beside their row.
    for (const id of [first, second, open]) {
      expect([...(await inSeason(w.db, w.spring, [id]))]).deep.equals([id])
      expect(await add([id])).deep.equals([])
      expect(
        (await seasonPlayer(w.db, w.admin, null, w.spring, id))?.userId
      ).equals(open)
    }
    // A roster place under a closed account is theirs too.
    await w.db.deleteFrom('season_players').execute()
    await w.db
      .updateTable('memberships')
      .set({ user_id: first })
      .where('user_id', '=', open)
      .execute()
    expect((await listed())[0]).deep.include({ userId: open, added: false })
    expect((await listed())[0].teams).lengthOf(1)
  })

  it('adds each person once under their open account, and removes every account’s row', async function () {
    const [closed, open, plain] = await w.people([
      'Juan Sotto',
      'Juan Soto',
      'Aaron Judge'
    ])
    await w.merge(closed, open)
    expect((await add([closed, open, plain, plain])).sort()).deep.equals(
      [open, plain].sort()
    )
    expect(await add([closed, open, plain])).deep.equals([])
    expect(await add([])).deep.equals([])
    // Rows from before the merge, under both accounts.
    await w.add(w.spring, [closed])
    expect([...(await remove(closed))]).deep.equals([closed])
    expect(ids(await listed())).deep.equals([plain])
    expect((await remove(open)).size).equals(0)
    expect([...(await remove(plain))]).deep.equals([plain])
    // Nobody with an open account is nobody to add, or to show.
    const deleted = await w.person('Ronald Acuna', {
      disabled_at: new Date(),
      deleted_at: new Date()
    })
    expect(await add([deleted, 'usr_nobody'])).deep.equals([])
    expect(await seasonPlayer(w.db, w.admin, null, w.spring, deleted)).equals(
      undefined
    )
    expect((await inSeason(w.db, w.spring, [])).size).equals(0)
  })

  it('saves many adds and removals in the statements of one of each, all or none, removals first', async function () {
    const added = await w.people(
      Array.from({ length: 101 }, (_, i) => `Player${i} Demo`)
    )
    await w.add(w.fall, added)
    const gone = await w.people(
      Array.from({ length: 21 }, (_, i) => `Leaver${i} Demo`)
    )
    await w.add(w.spring, gone)
    const sent = async (
      changes: SeasonPlayerChanges
    ): Promise<{ saved: SeasonPlayersSaved; texts: string[] }> => {
      const { result, sent } = await recordStatements(
        async () => await saveSeasonPlayers(w.db, w.admin, w.spring, changes)
      )
      return { saved: result, texts: sent.map(statement => statement.text) }
    }
    const one = await sent({ add: added.slice(0, 1), remove: gone.slice(0, 1) })
    expect(one.saved).deep.equals({ added: [added[0]], removed: [gone[0]] })
    const many = { add: added.slice(1), remove: gone.slice(1) }
    const all = await sent(many)
    expect(all.saved.added.sort()).deep.equals(many.add.sort())
    expect(all.saved.removed.sort()).deep.equals(many.remove.sort())
    expect(all.texts).deep.equals(one.texts)
    const removal = all.texts.findIndex(text =>
      text.includes('delete from season_players')
    )
    const insert = all.texts.findIndex(text =>
      text.includes('insert into season_players')
    )
    expect(removal).greaterThan(-1).and.lessThan(insert)
    expect(ids(await listed()).sort()).deep.equals([...added].sort())
    // The same Save again writes nothing more.
    expect((await sent(many)).saved).deep.equals({ added: [], removed: [] })
    expect(
      await saveSeasonPlayers(w.db, w.admin, w.spring, { add: [], remove: [] })
    ).deep.equals({ added: [], removed: [] })
    expect(ids(await listed()).sort()).deep.equals([...added].sort())
  })

  it('names whom a Save is refused for, and writes nothing of it', async function () {
    const [ken, frank, lou, ernie, stranger] = await w.people([
      'Ken Griffey',
      'Frank Robinson',
      'Lou Gehrig',
      'Ernie Banks',
      'Mike Trout'
    ])
    await w.play(await w.team('Demo Hawks', w.league, w.springDivision), [
      ken,
      frank
    ])
    await w.add(w.spring, [ken, lou])
    await w.add(w.fall, [ernie])
    await w.add(w.otherSeason, [stranger])
    const refusal = async (changes: SeasonPlayerChanges): Promise<string> =>
      await saveSeasonPlayers(w.db, w.admin, w.spring, changes).then(
        () => 'saved',
        (error: unknown) =>
          error instanceof HttpError ? `${error.status} ${error.message}` : 'x'
      )
    const before = ids(await listed()).sort()
    expect(await refusal({ add: [ernie], remove: [ken, lou, frank] })).equals(
      '409 Frank Robinson: Remove them from their team instead'
    )
    expect(await refusal({ add: [ernie, stranger], remove: [lou] })).match(
      /^404 (Mike [^:]+: )Choose a player of this league$/
    )
    expect(
      await refusal({ add: [userIdOfGumbo(999999)], remove: [lou] })
    ).equals('404 Choose a player of this league')
    expect(ids(await listed()).sort()).deep.equals(before)
    expect((await listed({ q: 'ken' }))[0].added).equals(true)

    // A pick of a draft of the season holds its player there.
    await w.db
      .insertInto('league_drafts')
      .values({
        id: 'save-draft',
        name: 'Spring draft',
        league_id: w.league,
        season_id: w.spring,
        state: 'live'
      })
      .execute()
    const owls = await w.team('Demo Owls', w.league, w.springDivision)
    await w.db
      .insertInto('draft_teams')
      .values({ draft_id: 'save-draft', team_id: owls, position: 0 })
      .execute()
    await w.db
      .insertInto('draft_players')
      .values({ draft_id: 'save-draft', user_id: lou })
      .execute()
    await w.db
      .insertInto('draft_picks')
      .values({
        draft_id: 'save-draft',
        id: 'pick',
        team_id: owls,
        player_id: lou,
        season_id: w.spring,
        turn: 1,
        actor_id: w.admin.userId,
        proxy: false
      })
      .execute()
    expect(await refusal({ add: [ernie], remove: [ken, lou] })).equals(
      '409 Lou Gehrig: Picked in Spring draft. Undo that pick first'
    )
    await w.db
      .updateTable('league_drafts')
      .set({ state: 'published' })
      .where('id', '=', 'save-draft')
      .execute()
    expect(await refusal({ add: [], remove: [lou] })).equals(
      '409 Lou Gehrig: Picked in Spring draft, which is published'
    )
    expect(ids(await listed()).sort()).deep.equals(before)
    for (const table of [
      'draft_picks',
      'draft_players',
      'draft_teams',
      'league_drafts'
    ] as const)
      await w.db.deleteFrom(table).execute()
    // Whoever a team has too stays in the season by that.
    expect(
      await saveSeasonPlayers(w.db, w.admin, w.spring, {
        add: [frank],
        remove: [ken]
      })
    ).deep.equals({ added: [frank], removed: [ken] })
    expect((await listed({ q: 'ken' }))[0].added).equals(false)
  })

  it('finds a player by first name, surname or half of a hyphenated one, and a model by no surname it hides', async function () {
    const [plays, hyphened, hidden] = await w.people([
      'José Ramírez',
      'Isiah Kiner-Falefa',
      'Mookie Betts'
    ])
    const hawks = await w.team('Demo Hawks', w.league, w.springDivision)
    await w.play(hawks, [plays, hyphened])
    await w.add(w.spring, [hidden])
    const found = async (q: string): Promise<string[]> =>
      ids(await listed({ q }))
    expect(await found('jose')).deep.equals([plays])
    expect(await found('Ramirez')).deep.equals([plays])
    expect(await found('jose ram')).deep.equals([plays])
    expect(await found('falefa')).deep.equals([hyphened])
    expect(await found('kiner fal')).deep.equals([hyphened])
    expect(await found('mookie')).deep.equals([hidden])
    // The admin reads somebody on no team in full too, and finds them by it.
    expect((await read({ q: 'mookie' })).items[0].name).equals('Mookie Betts')
    expect(await found('bett')).deep.equals([hidden])
    // A model acting for the admin reads them as everybody does.
    await runSpoken(async () => {
      expect((await read({ q: 'mookie' })).items[0].name).equals('Mookie B')
      expect(await found('bett')).deep.equals([])
      // The stored names typed whole are known already, so they find them.
      expect(await found('mookie betts')).deep.equals([hidden])
      const one = await seasonPlayer(w.db, w.admin, null, w.spring, hidden)
      expect(one!.name).equals('Mookie B')
    })
    const one = await seasonPlayer(w.db, w.admin, null, w.spring, hidden)
    expect(one!.name).equals('Mookie Betts')
    expect(await found('zzz')).deep.equals([])
    expect(await found('%')).deep.equals([])
    // A search says nothing of how many there are.
    expect((await read({ q: 'mookie' })).total).equals(undefined)
  })

  it('finds a player by their whole slug, alone, and nobody outside the list it is asked of', async function () {
    const [mookie, juan, stranger] = await w.people([
      'Mookie Betts',
      'Juan Soto',
      'Mike Trout'
    ])
    await add([mookie, juan])
    const slugOf = async (id: string): Promise<string> =>
      (await slugFor(w.db, { kind: 'user', id }))!
    const page = await read({ q: await slugOf(juan) })
    expect(ids(page.items)).deep.equals([juan])
    expect(page.items[0].name).equals('Juan Soto')
    expect(page).deep.include({ nextCursor: null })
    expect(page.total).equals(undefined)
    expect(ids(await listed({ q: await slugOf(stranger) }))).deep.equals([])
  })

  it('pages with no gap or repeat, players of one name split by id', async function () {
    const names = Array.from({ length: 23 }, (_, i) =>
      i % 3 === 0 ? 'Will Smith' : `Will ${String.fromCharCode(97 + i)}smith`
    )
    const everybody = await w.people(names)
    await w.add(w.spring, everybody)
    for (const q of [undefined, 'will']) {
      const pages = await everyPage(
        async cursor =>
          await read({
            limit: '5',
            ...(q == null ? {} : { q }),
            ...(cursor == null ? {} : { cursor })
          })
      )
      expect(pages.map(page => page.length)).deep.equals([5, 5, 5, 5, 3])
      expect(ids(pages.flat()).sort()).deep.equals([...everybody].sort())
    }
    const second = await read({
      limit: '5',
      cursor: (await read({ limit: '5' })).nextCursor
    })
    expect(second).deep.include({
      prevCursor: null,
      anchorId: null,
      total: undefined
    })
    // A full last page has none after it.
    expect((await read({ limit: '23' })).nextCursor).equals(null)
  })

  it('goes on past the players a hidden surname alone found, and stops at a thousand with a cursor', async function () {
    // A model reads no surname of these, so the words narrow to all of them
    // and the shown names keep none but the last, by first name.
    const hidden = await w.people(
      Array.from({ length: 1205 }, (_, i) => `Abe${i} Zimmerman`)
    )
    const last = await w.person('Zimmerman Demo')
    await w.add(w.spring, [...hidden, last])
    const spoken = async (
      query: Record<string, unknown>
    ): ReturnType<typeof read> => await runSpoken(async () => await read(query))
    const first = await spoken({ q: 'zimmerman' })
    expect(first.items).deep.equals([])
    expect(first.nextCursor).not.equals(null)
    const next = await spoken({ q: 'zimmerman', cursor: first.nextCursor })
    expect(ids(next.items)).deep.equals([last])
    expect(next.nextCursor).equals(null)
    // Past the first two hundred, within one page.
    await w.db
      .deleteFrom('season_players')
      .where('user_id', 'in', hidden.slice(400))
      .execute()
    expect(ids((await spoken({ q: 'zimmerman' })).items)).deep.equals([last])
  })

  it('goes on from where a page ended, whatever its last person is called since', async function () {
    const three = await w.people(['Aaron Judge', 'Juan Soto', 'Mookie Betts'])
    await w.add(w.spring, three)
    for (const renamed of ['Zack Wheeler', 'Aaron Aaron']) {
      const first = await read({ limit: '1' })
      const [last] = first.items
      await w.db
        .updateTable('users')
        .set({ display_name: renamed })
        .where('id', '=', last.userId)
        .execute()
      const next = await read({ cursor: first.nextCursor, limit: '2' })
      expect(ids(next.items).slice(0, 2)).deep.equals(
        three.filter(id => id !== last.userId)
      )
      await w.db
        .updateTable('users')
        .set({ display_name: 'Aaron Judge' })
        .where('id', '=', last.userId)
        .execute()
    }
  })

  it('refuses a cursor made by hand, so it cannot tell where a stranger’s name sorts', async function () {
    const mine = await w.person('Mookie Betts')
    await w.add(w.spring, [mine])
    const stranger = await w.person('Mike Trout')
    const place = JSON.stringify([stranger])
    const madeUp = [
      Buffer.from(place).toString('base64url'),
      Buffer.from(JSON.stringify(['mike', stranger])).toString('base64url'),
      nameCursors('another secret').seal({ sort: 'mike', id: stranger }),
      nameCursors().seal({ sort: 'mike', id: stranger })
    ]
    for (const cursor of madeUp) {
      const refused = await read({ cursor }).catch((error: unknown) => error)
      expect(refused).property('status', 400)
    }
    // Another worker of the same server opens one.
    const mikes = { sort: 'mike', id: stranger }
    expect(
      nameCursors('a server secret').open(cursors.seal(mikes))
    ).deep.equals(mikes)
    // One of the server's own holds neither a name nor its length.
    const [short, long] = ['al', 'christopher long demo'].map(sort =>
      cursors.seal({ sort, id: mine })
    )
    expect(short.length).equals(long.length)
    expect(Buffer.from(long, 'base64url').toString('utf8')).not.contains('demo')
  })

  it('runs the same statements for 1,700 players as for three', async function () {
    const hawks = await w.team('Demo Hawks', w.league, w.springDivision)
    const few = await w.people(['Mookie Betts', 'Aaron Judge', 'Juan Soto'])
    await w.add(w.spring, few.slice(0, 2))
    await w.play(hawks, few.slice(1))
    const statements = async (
      query: Record<string, unknown>
    ): Promise<number> => {
      w.counted.statements = 0
      expect((await read(query, w.counting)).items).not.deep.equals([])
      return w.counted.statements
    }
    const late = async (): Promise<Record<string, unknown>> => {
      const all = await everyPage(
        async cursor =>
          await read({ limit: '100', ...(cursor == null ? {} : { cursor }) })
      )
      const id = all.flat().at(-2)!.userId
      const { rows } = await sql<{ sort: string }>`
        select ts_name_fold(display_name) as sort from users where id = ${id}
      `.execute(w.db)
      return { cursor: cursors.seal({ sort: rows[0].sort, id }), limit: '2' }
    }
    const asked = async (): Promise<number[]> => [
      await statements({ limit: '2' }),
      await statements(await late()),
      await statements({ q: 'mookie', limit: '2' })
    ]
    const small = await asked()
    const many = await w.people(
      Array.from({ length: 1697 }, (_, i) => `Player${i} Demo`)
    )
    // The last by name is on no team, as with three.
    await w.play(hawks, many.slice(0, 900))
    await w.add(w.spring, many.slice(800))
    expect((await read()).total).equals(1700)
    expect(await asked()).deep.equals(small)
  })
})
