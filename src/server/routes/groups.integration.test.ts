import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { asParentActions } from '../../common/groupLinks'
import { makeId } from '../../common/ids'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { ipride, usaSoftball } from '../../test/softballRules'
import { applyParents, previewParents } from '../groups/relationships'
import { SCREEN_SCOPES_CHANNEL } from '../socket/syncRevision'

/**
 * Game Rules on a league, a division and a team, through
 * `PUT /groups/:kind/:id` and the group reads, on `groupFixture`: Babe Ruth
 * (101) administers Demo League A, its Demo Regular and the Demo Hawks;
 * Ichiro (104) administers none of them.
 */
describe('Game Rules on leagues, divisions and teams', function () {
  this.timeout(60000)
  let f: GroupFixture

  const put = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    body: unknown,
    userId = 101
  ): Promise<Response> =>
    await f.h.request('PUT', `/groups/${kind}/${id}`, body, userId)
  const raw = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    userId = 101
  ): Promise<Record<string, unknown>> => {
    const answer = await f.h.request(
      'GET',
      `/${kind === 'league' ? 'leagues' : kind === 'division' ? 'divisions' : 'teams'}/${id}`,
      undefined,
      userId
    )
    expect(answer.status).equals(200)
    return (await answer.json()) as Record<string, unknown>
  }
  const detail = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    userId = 101
  ): Promise<GroupDetail> => asGroupDetail(await raw(kind, id, userId))
  const stored = async (
    table: 'leagues' | 'divisions' | 'teams',
    id: string
  ): Promise<unknown> =>
    (
      await f.h.db
        .selectFrom(table)
        .select('game_rules')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).game_rules

  let listener: Client | undefined
  const heard: Array<Record<string, unknown>> = []
  /** The games the commits since the last call noted, heard out and then forgotten. */
  const notedGames = async (): Promise<string[]> => {
    const mark = makeId('game')
    await sql`select pg_notify(${SCREEN_SCOPES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
      f.h.db
    )
    while (!heard.some(payload => payload.mark === mark))
      await new Promise(resolve => setTimeout(resolve, 10))
    const noted = heard
      .map(payload => payload.gameId)
      .filter((id): id is string => typeof id === 'string')
    heard.length = 0
    return [...new Set(noted)].sort()
  }

  before(async function () {
    f = await groupFixture()
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    listener = new Client({ connectionString: testDatabaseUrlOf(rows[0].name) })
    await listener.connect()
    listener.on('notification', notice => {
      if (notice.payload != null)
        heard.push(JSON.parse(notice.payload) as Record<string, unknown>)
    })
    await listener.query(`listen ${SCREEN_SCOPES_CHANNEL}`)
  })
  after(async function () {
    await listener?.end()
    await f.h.close()
  })
  beforeEach(async function () {
    for (const table of ['leagues', 'divisions', 'teams'] as const)
      await f.h.db.updateTable(table).set({ game_rules: null }).execute()
  })

  it('stores a league’s, a division’s and a team’s rules exactly as sent, and clears them with null', async function () {
    // The team is in no league and no division, so its rules are its own.
    for (const [kind, table, id, by] of [
      ['league', 'leagues', f.leagueA, 101],
      ['division', 'divisions', f.divisionA, 101],
      ['team', 'teams', f.standaloneTeam, 103]
    ] as const) {
      const answer = await put(
        kind,
        id,
        { gameRules: { set: 'ipride', homeRunLimit: 2 } },
        by
      )
      expect(answer.status, kind).equals(200)
      expect(await stored(table, id), kind).deep.equals({
        set: 'ipride',
        homeRunLimit: 2
      })
      // A bad set, setting or value is refused naming it, and nothing the
      // request sent is stored.
      for (const [gameRules, message] of [
        [{ set: 'cricket' }, 'gameRules.set is not valid'],
        [
          { set: 'ipride', startCount: '2-2' },
          'gameRules.startCount is not valid'
        ],
        [{ fielders: 12 }, 'gameRules.fielders is not valid'],
        [{ unknown: 1 }, 'gameRules.unknown is not a field here']
      ] as const) {
        const refused = await put(
          kind,
          id,
          { name: 'Demo Renamed', gameRules },
          by
        )
        expect(refused.status, `${kind} ${JSON.stringify(gameRules)}`).equals(
          400
        )
        expect(((await refused.json()) as { message: string }).message).equals(
          message
        )
        expect(await stored(table, id), kind).deep.equals({
          set: 'ipride',
          homeRunLimit: 2
        })
      }
      // No field is none set here.
      expect((await put(kind, id, { gameRules: {} }, by)).status).equals(200)
      expect(await stored(table, id), kind).equals(null)
      await put(kind, id, { gameRules: { set: 'usaSoftball' } }, by)
      expect(await stored(table, id), kind).deep.equals({ set: 'usaSoftball' })
      expect((await put(kind, id, { gameRules: null }, by)).status).equals(200)
      expect(await stored(table, id), kind).equals(null)
    }
    // The refused renames stored nothing either.
    expect((await detail('team', f.standaloneTeam, 103)).group.name).not.equals(
      'Demo Renamed'
    )
  })

  /** This many hours from the fixture's now. */
  const hoursFromNow = (hours: number): Date =>
    new Date(f.clock.now().getTime() + hours * 60 * 60 * 1000)
  /** A game of these teams starting at `startAt`, locked when `locked`. */
  const game = async (
    home: string,
    away: string,
    divisionId: string | null,
    startAt: Date,
    locked = false
  ): Promise<string> => {
    const id = makeId('game')
    const now = f.clock.now()
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: divisionId,
        start_at: startAt,
        updated_at: now,
        ...(locked
          ? {
              locked_rules: JSON.stringify(BASEBALL_GAME_RULES),
              locked_at: now
            }
          : {})
      })
      .execute()
    return id
  }

  it('tells the unlocked games around now below a level whose rules change', async function () {
    // The Hawks play for Demo Regular, which manages them.
    const games: string[] = []
    try {
      // Filed in no division, its home side the division's member.
      const member = await game(f.teamA, f.teamB, null, hoursFromNow(2))
      // Filed in the division, neither team its member.
      const filed = await game(
        f.teamB,
        f.standaloneTeam,
        f.divisionA,
        hoursFromNow(-30)
      )
      // Started, so locked: its rules no longer follow the division's.
      const locked = await game(
        f.teamA,
        f.teamB,
        f.divisionA,
        hoursFromNow(-1),
        true
      )
      // Nobody has it open yet.
      const nextWeek = await game(
        f.teamA,
        f.teamB,
        f.divisionA,
        hoursFromNow(24 * 7)
      )
      games.push(member, filed, locked, nextWeek)
      await notedGames()

      expect(
        (
          await put('division', f.divisionA, {
            gameRules: { set: 'ipride' }
          })
        ).status
      ).equals(200)
      expect(await notedGames()).deep.equals([member, filed].sort())
      // The same rules again change nothing a game is served.
      await put('division', f.divisionA, { gameRules: { set: 'ipride' } })
      expect(await notedGames()).deep.equals([])
      // A refused write tells nobody.
      await put('division', f.divisionA, { gameRules: { set: 'cricket' } })
      expect(await notedGames()).deep.equals([])

      const league = await put('league', f.leagueA, {
        gameRules: { overLimit: 'out' }
      })
      expect(league.status).equals(200)
      const byLeague = await notedGames()
      expect(byLeague).to.include.members([member, filed])
      expect(byLeague).not.to.include.members([locked])
      expect(byLeague).not.to.include.members([nextWeek])

      // A team in a division plays by its division's rules, and sets none.
      const own = await put('team', f.teamA, { gameRules: { fielders: 10 } })
      expect(own.status).equals(409)
      expect(await stored('teams', f.teamA)).equals(null)
      expect(await notedGames()).deep.equals([])
    } finally {
      await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
    }
  })

  it('refuses a non-administrator’s rules', async function () {
    for (const [kind, id] of [
      ['league', f.leagueA],
      ['division', f.divisionA],
      ['team', f.teamA]
    ] as const)
      expect(
        (await put(kind, id, { gameRules: { set: 'ipride' } }, 104)).status,
        kind
      ).equals(403)
    expect(await stored('leagues', f.leagueA)).equals(null)
    expect(await stored('divisions', f.divisionA)).equals(null)
    expect(await stored('teams', f.teamA)).equals(null)
  })

  it('serves every reader the rules a group resolves to, with the level each came from', async function () {
    await put('league', f.leagueA, {
      gameRules: { set: 'ipride', homeRunLimit: 1 }
    })
    await put('division', f.divisionA, { gameRules: { homeRunLimit: 2 } })
    const league = await detail('league', f.leagueA, 104)
    expect(league.resolvedGameRules).deep.include({
      rules: ipride({ homeRunLimit: 1 })
    })
    expect(league.resolvedGameRules?.source).deep.include({
      set: 'league',
      homeRunLimit: 'league'
    })

    const division = await detail('division', f.divisionA, 104)
    const served = division.resolvedGameRules!
    expect(served.rules).deep.equals(ipride({ homeRunLimit: 2 }))
    expect(served.source).deep.include({
      set: 'league',
      homeRunLimit: 'division'
    })
    expect(served.summary).contains('HR limit 2')
    // Only an administrator is sent what the levels store.
    expect(division.canManage).equals(false)
    const sent = await raw('division', f.divisionA, 104)
    for (const key of ['gameRules', 'leagueGameRules'])
      expect(Object.hasOwn(sent, key), key).equals(false)

    // A division that sets nothing, in a league that sets nothing: Baseball.
    const other = await detail('division', f.divisionB, 104)
    expect(other.resolvedGameRules).deep.equals({
      summary: 'Baseball rules',
      rules: { set: 'baseball' },
      source: { set: null }
    })
  })

  it('resolves a team through its active division that starts latest, else its league, else its own', async function () {
    // Made by 103, and in league A's hands while it is in that league.
    const team = f.standaloneTeam
    const inLeague = async (leagueId: string | null): Promise<void> => {
      await f.h.db
        .updateTable('teams')
        .set({ league_id: leagueId })
        .where('id', '=', team)
        .execute()
    }
    const rulesOf = async (): Promise<unknown> =>
      (await detail('team', team, 103)).resolvedGameRules?.rules
    const { league_id: leagueBefore } = await f.h.db
      .selectFrom('teams')
      .select('league_id')
      .where('id', '=', team)
      .executeTakeFirstOrThrow()
    const later = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: later,
        league_id: f.leagueA,
        name: 'Demo Later',
        year: 2028,
        starts_on: '2028-03-01',
        ends_on: '2028-05-31'
      })
      .execute()
    try {
      await inLeague(null)
      expect(
        (await put('team', team, { gameRules: { set: 'usaSoftball' } }, 103))
          .status
      ).equals(200)
      expect(await rulesOf()).deep.equals(usaSoftball())

      // In a league, what it stored waits, and it is served neither.
      await inLeague(f.leagueA)
      await put('league', f.leagueA, { gameRules: { set: 'ipride' } })
      expect(await rulesOf()).deep.equals(ipride())
      const sent = await raw('team', team, 101)
      for (const key of ['gameRules', 'leagueGameRules'])
        expect(Object.hasOwn(sent, key), key).equals(false)
      expect((await put('team', team, { gameRules: null })).status).equals(409)

      await f.h.db
        .insertInto('division_teams')
        .values([
          { division_id: f.divisionA, team_id: team, active: true },
          { division_id: later, team_id: team, active: true }
        ])
        .execute()
      await put('division', f.divisionA, { gameRules: { homeRunLimit: 5 } })
      await put('division', later, { gameRules: { homeRunLimit: 1 } })
      expect(await rulesOf()).deep.equals(ipride({ homeRunLimit: 1 }))
      // Once it leaves that division, the other is its own.
      await f.h.db
        .updateTable('division_teams')
        .set({ active: false })
        .where('division_id', '=', later)
        .execute()
      expect(await rulesOf()).deep.equals(ipride({ homeRunLimit: 5 }))
    } finally {
      await f.h.db
        .deleteFrom('division_teams')
        .where('team_id', '=', team)
        .execute()
      await f.h.db.deleteFrom('divisions').where('id', '=', later).execute()
      await inLeague(leagueBefore)
    }
  })

  it('sends an administrator what a group and its league store, and null for nothing', async function () {
    const stores = { set: 'ipride', betweenDivisions: 'lower' }
    await put('league', f.leagueA, { gameRules: stores })
    const league = await detail('league', f.leagueA)
    expect(league.gameRules).deep.equals(stores)
    expect(league.leagueGameRules).equals(null)
    const plain = await detail('division', f.divisionA)
    expect(plain.gameRules).equals(null)
    expect(plain.leagueGameRules).deep.equals(stores)
    // A null lifts an inherited limit, so it is kept.
    await put('division', f.divisionA, { gameRules: { homeRunLimit: null } })
    expect((await detail('division', f.divisionA)).gameRules).deep.equals({
      homeRunLimit: null
    })
    // Whose limit applies between divisions is a league's to say.
    expect(
      (
        await put('division', f.divisionA, {
          gameRules: { betweenDivisions: 'own' }
        })
      ).status
    ).equals(400)
  })

  it('tells the unlocked games around now of a division moved to another season or out of its season, and of a team that joins or leaves a division', async function () {
    const { season_id: seasonBefore } = await f.h.db
      .selectFrom('divisions')
      .select('season_id')
      .where('id', '=', f.playoffs)
      .executeTakeFirstOrThrow()
    // The Hawks start in no division: Demo Regular's management goes first.
    for (const table of ['division_team_parents', 'division_teams'] as const)
      await f.h.db.deleteFrom(table).where('team_id', '=', f.teamA).execute()
    const fall = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values({
        id: fall,
        league_id: f.leagueA,
        name: 'Demo Fall',
        starts_on: '2027-09-01',
        ends_on: '2027-11-30',
        timezone: 'UTC'
      })
      .execute()
    const games: string[] = []
    try {
      // Filed in Demo Playoffs, whose season moves.
      const filed = await game(
        f.teamB,
        f.standaloneTeam,
        f.playoffs,
        hoursFromNow(2)
      )
      const started = await game(
        f.teamB,
        f.standaloneTeam,
        f.playoffs,
        hoursFromNow(-1),
        true
      )
      // The Hawks', filed in no division: its home side resolves through
      // the division the Hawks play for.
      const hawks = await game(f.teamA, f.teamB, null, hoursFromNow(-2))
      const hawksStarted = await game(
        f.teamA,
        f.teamB,
        null,
        hoursFromNow(-1),
        true
      )
      games.push(filed, started, hawks, hawksStarted)
      await notedGames()

      expect(
        (await put('division', f.playoffs, { seasonId: fall })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([filed])
      // Moving it to the season it is in moves nothing.
      expect(
        (await put('division', f.playoffs, { seasonId: fall })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([])
      // Taken out of its season it is told again; taking it out again
      // moves nothing.
      expect(
        (await put('division', f.playoffs, { seasonId: null })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([filed])
      expect(
        (await put('division', f.playoffs, { seasonId: null })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([])

      // The Hawks join Demo Regular: Babe Ruth administers both, and
      // confirms both sides.
      const joined = await f.h.request(
        'POST',
        '/relationship-requests',
        {
          kind: 'participation',
          teamId: f.teamA,
          divisionId: f.divisionA,
          sender: { kind: 'division', id: f.divisionA },
          confirmBoth: true,
          idempotencyKey: `join-${makeId('audit')}`
        },
        101
      )
      expect(joined.status).equals(201)
      expect(((await joined.json()) as { status: string }).status).equals(
        'accepted'
      )
      expect(await notedGames()).deep.equals([hawks])

      // And leave it.
      const left = await f.h.request(
        'DELETE',
        `/divisions/${f.divisionA}/memberships/${f.teamA}`,
        undefined,
        101
      )
      expect(left.status).equals(200)
      expect(await notedGames()).deep.equals([hawks])
    } finally {
      await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
      await f.h.db
        .deleteFrom('division_teams')
        .where('team_id', '=', f.teamA)
        .execute()
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: seasonBefore })
        .where('id', '=', f.playoffs)
        .execute()
      await f.h.db.deleteFrom('seasons').where('id', '=', fall).execute()
    }
  })

  it('tells the unlocked games around now of a team a division starts to manage, where it plays from then on', async function () {
    const joins = await previewParents(
      f.h.db,
      asParentActions([
        {
          operation: 'attach',
          child: { kind: 'team', id: f.teamA },
          parent: { kind: 'division', id: f.playoffs }
        }
      ])
    )
    const games: string[] = []
    try {
      const open = await game(f.teamA, f.teamB, null, hoursFromNow(2))
      games.push(
        open,
        await game(f.teamA, f.teamB, null, hoursFromNow(-1), true),
        await game(f.teamB, f.standaloneTeam, null, hoursFromNow(2))
      )
      await notedGames()
      await applyParents(f.h.db, [actor(101)], joins, f.clock.now())
      expect(await notedGames()).deep.equals([open])
    } finally {
      await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
      for (const table of ['division_teams', 'division_team_parents'] as const)
        await f.h.db
          .deleteFrom(table)
          .where('team_id', '=', f.teamA)
          .where('division_id', '=', f.playoffs)
          .execute()
    }
  })
})
