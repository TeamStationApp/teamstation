import { expect } from 'chai'
import { asArray, asObject } from 'cleaners'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import { TeamStationClient } from '../../common/api'
import { makeId } from '../../common/ids'
import { asPublicGroup } from '../../common/publicGroups'
import {
  asSeasonDetail,
  asSeasonPage,
  asSeasonPlayer,
  asSeasonPlayerMatch,
  asSeasonPlayerPage,
  SEASON_CHOICE_MAX,
  type SeasonDetail,
  type SeasonPlayer,
  type SeasonPlayerMatch
} from '../../common/seasons'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import {
  demoLocality,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { createSession } from '../auth/sessions'
import { searchOnce } from '../search/engine'
import { SCREEN_SCOPES_CHANNEL } from '../socket/syncRevision'
import { groupRoutes } from './groups'
import { seasonRoutes } from './seasons'
import { umpireRoutes } from './umpires'

const DAY = 86400000

/**
 * The season routes on `groupFixture`: Babe Ruth (101) administers Demo
 * League A, whose Demo Regular and Demo Playoffs are made in no season, as
 * every league division is, and then each put in a season named as it is;
 * 102 administers Demo League B, whose Demo Tournament is put in one the
 * same way; Ichiro (104) is made an administrator of Demo Regular alone; 105
 * administers the node.
 */
describe('a league’s seasons', function () {
  this.timeout(120000)
  let f: GroupFixture
  let listener: Client | undefined
  const heard: Array<Record<string, unknown>> = []
  let key = 0
  /** The queries the counted group routes have made. */
  let counted = 0

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    user: number | null = 101
  ): Promise<Response> => await f.h.request(method, path, body, user)
  const status = async (
    method: string,
    path: string,
    body?: unknown,
    user: number | null = 101
  ): Promise<number> => (await call(method, path, body, user)).status
  const message = async (response: Response): Promise<string> =>
    ((await response.json()) as { message: string }).message
  const detail = async (response: Response): Promise<SeasonDetail> =>
    asSeasonDetail(await response.json())
  const read = async (
    seasonId: string,
    user: number | null = 101
  ): Promise<SeasonDetail> =>
    await detail(await call('GET', `/seasons/${seasonId}`, undefined, user))
  const names = (season: SeasonDetail): string[] =>
    season.divisions.map(division => division.name)

  /** A season of `leagueId` made through the route, answered whole. */
  const makeSeason = async (
    seasonName: string,
    startsOn: string,
    endsOn: string,
    leagueId = f.leagueA
  ): Promise<SeasonDetail> => {
    const made = await call('POST', '/seasons', {
      leagueId,
      name: seasonName,
      startsOn,
      endsOn,
      timezone: 'UTC',
      idempotencyKey: `create-${makeId('season')}`
    })
    expect(made.status, seasonName).equals(201)
    return await detail(made)
  }
  /** A division put straight into a season, which takes its dates. */
  const addDivision = async (
    season: SeasonDetail,
    divisionName: string,
    extra: Record<string, unknown> = {}
  ): Promise<string> => {
    const id = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id,
        league_id: season.leagueId,
        season_id: season.id,
        name: divisionName,
        year: Number(season.startsOn.slice(0, 4)),
        starts_on: season.startsOn,
        ends_on: season.endsOn,
        timezone: season.timezone,
        ...extra
      })
      .execute()
    return id
  }
  const addTeams = async (
    divisionId: string,
    count: number,
    active = true
  ): Promise<string[]> => {
    const ids: string[] = []
    for (let i = 0; i < count; i++) {
      const id = makeId('team')
      await f.h.db
        .insertInto('teams')
        .values({ id, name: `Demo Team ${++key}` })
        .execute()
      await f.h.db
        .insertInto('division_teams')
        .values({ division_id: divisionId, team_id: id, active })
        .execute()
      ids.push(id)
    }
    return ids
  }
  const seasonOf = async (divisionId: string): Promise<string | null> =>
    (
      await f.h.db
        .selectFrom('divisions')
        .select('season_id')
        .where('id', '=', divisionId)
        .executeTakeFirstOrThrow()
    ).season_id
  /** A pending request whose terms name a division, as one sent for it does. */
  const pending = async (
    kind: 'participation' | 'parent',
    divisionId: string
  ): Promise<string> => {
    const id = `grq_season_${++key}`
    await f.h.db
      .insertInto('group_requests')
      .values({
        id,
        kind,
        sender_id: userIdOfGumbo(101),
        sender_scope_type: 'division',
        sender_scope_id: divisionId,
        terms: JSON.stringify(
          kind === 'participation'
            ? { divisionId }
            : { preview: { expected: { [`division:${divisionId}`]: 'held' } } }
        ),
        expires_at: new Date(Date.now() + 7 * DAY)
      })
      .execute()
    return id
  }
  const statusOf = async (requestId: string): Promise<string> =>
    (
      await f.h.db
        .selectFrom('group_requests')
        .select('status')
        .where('id', '=', requestId)
        .executeTakeFirstOrThrow()
    ).status
  /** What the commits so far announced, heard out and then forgotten. */
  const forgetHeard = async (): Promise<void> => {
    const mark = makeId('game')
    await sql`select pg_notify(${SCREEN_SCOPES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
      f.h.db
    )
    while (!heard.some(payload => payload.mark === mark))
      await new Promise(resolve => setTimeout(resolve, 10))
    heard.length = 0
  }
  /** The divisions the writes since `forgetHeard` noted. */
  const notedDivisions = async (): Promise<string[]> => {
    const mark = makeId('game')
    await sql`select pg_notify(${SCREEN_SCOPES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
      f.h.db
    )
    while (!heard.some(payload => payload.mark === mark))
      await new Promise(resolve => setTimeout(resolve, 10))
    const noted = heard
      .map(payload => payload.divisionId)
      .filter((id): id is string => typeof id === 'string')
    heard.length = 0
    return [...new Set(noted)].sort()
  }

  before(async function () {
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
      app.use('/api/v1', umpireRoutes(db, media))
      // The group routes again, on a handle that counts every query.
      const countingDb = db.withPlugin({
        transformQuery(args) {
          counted++
          return args.node
        },
        async transformResult(args) {
          return args.result
        }
      })
      app.use('/api/v1/counted', groupRoutes(countingDb, media))
    })
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(104),
        scope_type: 'division',
        scope_id: f.divisionA,
        role: 'admin',
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    // Each division of the fixture in no season, until put in one here.
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select('id')
        .where('season_id', 'is not', null)
        .execute()
    ).deep.equals([])
    for (const [divisionId, leagueId, seasonName] of [
      [f.divisionA, f.leagueA, 'Demo Regular'],
      [f.playoffs, f.leagueA, 'Demo Playoffs'],
      [f.divisionB, f.leagueB, 'Demo Tournament']
    ]) {
      const seasonId = makeId('season')
      await f.h.db
        .insertInto('seasons')
        .values({
          id: seasonId,
          league_id: leagueId,
          name: seasonName,
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        })
        .execute()
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: seasonId })
        .where('id', '=', divisionId)
        .execute()
    }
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
  after(async () => {
    await listener?.end()
    await f?.h.close()
  })

  it('leaves a league division made with no season in none, making no season, and a league-less one none', async function () {
    expect(await seasonOf(f.standaloneDivision)).equals(null)
    const seasons = async (): Promise<number> =>
      (await f.h.db.selectFrom('seasons').select('id').execute()).length
    const held = await seasons()
    // Made now, through POST /divisions, in a league or not: in none.
    for (const parent of [{ kind: 'league', id: f.leagueA }, undefined]) {
      const made = await call('POST', '/divisions', {
        name: 'Demo Made',
        idempotencyKey: `season-division-${++key}`,
        locality: demoLocality,
        startsOn: '2027-06-01',
        endsOn: '2027-08-31',
        timezone: 'UTC',
        parent
      })
      expect(made.status).equals(201)
      const { id } = (await made.json()) as { id: string }
      expect(await seasonOf(id), JSON.stringify(parent)).equals(null)
    }
    expect(await seasons()).equals(held)
  })

  it('lists every division of a league, in a season or in none, as the league’s divisions read, in one query', async function () {
    // Demo Made, from the case before, is in no season.
    const held = await f.h.db
      .selectFrom('divisions')
      .select('id')
      .where('league_id', '=', f.leagueA)
      .execute()
    expect(held.length).greaterThan(2)
    counted = 0
    const asked = (rest: string): string => `/divisions?view=public${rest}`
    const answer = await call(
      'GET',
      `/counted${asked(`&league=${f.leagueA}`)}`,
      undefined,
      null
    )
    expect(answer.status).equals(200)
    expect(counted).equals(1)
    const read = asArray(asPublicGroup)(await answer.json())
    // Every one of the league's, and no other league's.
    expect(read.map(division => division.id).sort()).deep.equals(
      held.map(row => row.id).sort()
    )
    // Each as the group read gives it, its season with it.
    for (const division of read) {
      const { group } = asObject({ group: asPublicGroup })(
        await (
          await call('GET', `/divisions/${division.id}`, undefined, null)
        ).json()
      )
      expect(division, division.name).deep.equals(group)
    }
    const regular = read.find(one => one.id === f.divisionA)!
    expect(regular).deep.include({
      kind: 'division',
      parentNames: ['Demo League A'],
      leagueId: f.leagueA,
      season: { id: await seasonOf(f.divisionA), name: 'Demo Regular' }
    })
    // The app's client reads the same.
    const client = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(101)!
    })
    expect(await client.leagueDivisions(f.leagueA)).deep.equals(read)
    const made = read.find(one => one.name === 'Demo Made')!
    expect(made).deep.include({ season: null, startsOn: '2027-06-01' })
    // Newest start first.
    const starts = read.map(one => one.startsOn ?? '')
    expect(starts).deep.equals(starts.toSorted().reverse())
    // A league holding no division, one there is not, and none named.
    await f.h.db
      .insertInto('leagues')
      .values({ id: 'lea_season_empty', name: 'Demo Empty League' })
      .execute()
    expect(
      await (
        await call('GET', asked('&league=lea_season_empty'), undefined, null)
      ).json()
    ).deep.equals([])
    expect(
      await status('GET', asked('&league=lea_missing'), undefined, null)
    ).equals(404)
    for (const rest of [
      '&league=',
      `&league=${'x'.repeat(101)}`,
      `&league=${f.leagueA}&league=${f.leagueB}`,
      `&league=${f.leagueA}&query=demo`
    ])
      expect(await status('GET', asked(rest), undefined, null), rest).equals(
        400
      )
    // The filter is the public view's: the private list refuses it, and the
    // public one without it is the discovery it always was.
    expect(await status('GET', `/divisions?league=${f.leagueA}`)).equals(400)
    const every = asArray(asPublicGroup)(
      await (await call('GET', asked(''), undefined, null)).json()
    )
    expect(every.some(one => one.leagueId === f.leagueB)).equals(true)
  })

  it('answers a team alone with view=brief, as the whole read has it, in as many queries however many games it has', async function () {
    const divisionId = await addDivision(
      await makeSeason('Demo Team Brief', '2029-03-01', '2029-05-31'),
      'Demo Team Brief Division'
    )
    const [teamId, other] = await addTeams(divisionId, 2)
    await f.h.db
      .updateTable('teams')
      .set({ league_id: f.leagueA })
      .where('id', '=', teamId)
      .execute()
    const asked = `/teams/${teamId}?view=brief`
    const answered = async (
      path: string,
      user: number | null
    ): Promise<Record<string, unknown>> => {
      const answer = await call('GET', path, undefined, user)
      expect(answer.status, `${path} ${user}`).equals(200)
      return (await answer.json()) as Record<string, unknown>
    }
    const cost = async (user: number | null): Promise<number> => {
      counted = 0
      await answered(`/counted${asked}`, user)
      return counted
    }
    // Its league's administrator, somebody of another league, and a guest.
    const readers = [101, 102, null]
    const before: number[] = []
    for (const user of readers) before.push(await cost(user))
    const games = Array.from({ length: 12 }, () => makeId('game'))
    await f.h.db
      .insertInto('games')
      .values(
        games.map(id => ({
          id,
          home_team_id: teamId,
          away_team_id: other,
          start_at: new Date()
        }))
      )
      .execute()
    const after: number[] = []
    for (const user of readers) after.push(await cost(user))
    expect(after).deep.equals(before)
    for (const user of readers) {
      const whole = await answered(`/teams/${teamId}`, user)
      expect(whole.games, String(user)).length(12)
      expect(await answered(asked, user), String(user)).deep.equals({
        group: whole.group,
        parents: whole.parents,
        participatingDivisions: whole.participatingDivisions,
        canSeePeople: whole.canSeePeople
      })
    }
    // The app's client reads the same.
    const client = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(101)!
    })
    const brief = await client.teamBrief(teamId)
    expect(brief.parents.map(parent => parent.id)).deep.equals([f.leagueA])
    expect(
      brief.participatingDivisions.map(division => division.name)
    ).deep.equals(['Demo Team Brief Division'])
    expect(
      await status('GET', '/teams/tem_missing?view=brief', undefined, null)
    ).equals(404)
    await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
    await f.h.db
      .deleteFrom('division_teams')
      .where('division_id', '=', divisionId)
      .execute()
    await f.h.db
      .deleteFrom('teams')
      .where('id', 'in', [teamId, other])
      .execute()
    await f.h.db.deleteFrom('divisions').where('id', '=', divisionId).execute()
    await f.h.db
      .deleteFrom('seasons')
      .where('name', '=', 'Demo Team Brief')
      .execute()
  })

  it('answers a division or a league alone with view=brief, as the whole read has it, in as many queries however many teams it holds', async function () {
    const divisionId = await addDivision(
      await makeSeason('Demo Brief', '2029-03-01', '2029-05-31'),
      'Demo Brief Division'
    )
    const asked = `/divisions/${divisionId}?view=brief`
    const answered = async (
      path: string,
      user: number | null
    ): Promise<Record<string, unknown>> => {
      const answer = await call('GET', path, undefined, user)
      expect(answer.status, `${path} ${user}`).equals(200)
      return (await answer.json()) as Record<string, unknown>
    }
    const cost = async (user: number | null, path = asked): Promise<number> => {
      counted = 0
      await answered(`/counted${path}`, user)
      return counted
    }
    const league = `/leagues/${f.leagueA}`
    // Its league's administrator, somebody of another league, and a guest.
    const readers = [101, 102, null]
    const empty: number[] = []
    for (const user of readers) empty.push(await cost(user))
    const teams = await addTeams(divisionId, 12)
    await f.h.db
      .updateTable('teams')
      .set({ league_id: f.leagueA })
      .where('id', 'in', teams)
      .execute()
    await f.h.db
      .insertInto('division_team_parents')
      .values(teams.map(id => ({ division_id: divisionId, team_id: id })))
      .execute()
    const full: number[] = []
    for (const user of readers) full.push(await cost(user))
    expect(full).deep.equals(empty)
    // A guest's: the division, its league and season, its place, the league.
    expect(full[2]).equals(4)
    // A league's is the league.
    expect(await cost(null, `${league}?view=brief`)).equals(1)
    // The same words the whole answer has, and no more.
    for (const user of readers) {
      const brief = await answered(asked, user)
      const whole = await answered(`/divisions/${divisionId}`, user)
      expect(whole.competingTeams).length(12)
      expect(brief, String(user)).deep.equals({
        group: whole.group,
        parents: whole.parents,
        canSeePeople: whole.canSeePeople
      })
      expect(brief.canSeePeople, String(user)).equals(user === 101)
    }
    // A division of no league names none.
    expect(
      (await answered(`/divisions/${f.standaloneDivision}?view=brief`, null))
        .parents
    ).deep.equals([])
    // The app's client reads the same.
    const client = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(101)!
    })
    const brief = await client.divisionBrief(divisionId)
    expect(brief.group.season?.name).equals('Demo Brief')
    expect(brief.parents.map(parent => parent.id)).deep.equals([f.leagueA])
    expect(brief.canSeePeople).equals(true)
    // A league answers the same three, with no parents, and as the whole
    // answer has them, for a reader who may not read its people too.
    for (const user of readers) {
      const whole = await answered(league, user)
      const { group, canSeePeople } = whole
      expect(
        await answered(`${league}?view=brief`, user),
        String(user)
      ).deep.equals({ group, parents: [], canSeePeople })
      expect(whole.parents).deep.equals([])
    }
    expect((await client.leagueBrief(f.leagueA)).group.id).equals(f.leagueA)
    expect(
      await status('GET', '/leagues/lea_missing?view=brief', undefined, null)
    ).equals(404)
    expect(
      await status('GET', `${league}?view=public`, undefined, null)
    ).equals(400)
    // One there is not, and any other view.
    expect(
      await status('GET', '/divisions/sea_missing?view=brief', undefined, null)
    ).equals(404)
    for (const view of ['public', '', 'brief&view=brief'])
      expect(
        await status(
          'GET',
          `/divisions/${divisionId}?view=${view}`,
          undefined,
          null
        ),
        view
      ).equals(400)
    // Nothing of it is left for the lists below.
    for (const table of ['division_team_parents', 'division_teams'] as const)
      await f.h.db
        .deleteFrom(table)
        .where('division_id', '=', divisionId)
        .execute()
    await f.h.db.deleteFrom('teams').where('id', 'in', teams).execute()
    await f.h.db.deleteFrom('divisions').where('id', '=', divisionId).execute()
    await f.h.db
      .deleteFrom('seasons')
      .where('name', '=', 'Demo Brief')
      .execute()
  })

  it('lists a league’s seasons newest-ending first, a page at a time, each with its divisions in order', async function () {
    const next = await makeSeason('Demo Next', '2028-03-01', '2028-05-31')
    expect(next).deep.include({
      name: 'Demo Next',
      leagueId: f.leagueA,
      canManage: true,
      divisions: []
    })
    await makeSeason('Demo Past', '2026-03-01', '2026-05-31')
    const majors = await addDivision(next, 'Demo Majors')
    const minors = await addDivision(next, 'Demo Minors')
    const coach = await addDivision(next, 'Demo Coach Pitch')
    await addTeams(majors, 2)
    await addTeams(majors, 1, false)
    await addTeams(minors, 1)
    // Minors holds a position; the others, none, follow by name.
    expect(
      await status('PUT', `/seasons/${next.id}/division-order`, {
        divisionIds: [minors, coach, majors]
      })
    ).equals(200)
    await f.h.db
      .deleteFrom('division_umpire_priorities')
      .where('division_id', 'in', [coach, majors])
      .execute()

    // Anybody reads the list, signed in or not.
    const list = await call(
      'GET',
      `/seasons?league=${f.leagueA}`,
      undefined,
      null
    )
    expect(list.status).equals(200)
    const page = asSeasonPage(await list.json())
    expect(page.more).equals(false)
    // Demo Playoffs and Demo Regular end on a date between.
    expect(page.seasons.map(season => season.name)).deep.equals([
      'Demo Next',
      'Demo Playoffs',
      'Demo Regular',
      'Demo Past'
    ])
    const [first] = page.seasons
    expect(first).deep.include({
      id: next.id,
      startsOn: '2028-03-01',
      endsOn: '2028-05-31',
      timezone: 'UTC',
      leagueId: f.leagueA
    })
    expect(first.divisions).deep.equals([
      {
        id: minors,
        name: 'Demo Minors',
        logoUrl: null,
        leaguePictureUrl: null,
        teams: 1
      },
      {
        id: coach,
        name: 'Demo Coach Pitch',
        logoUrl: null,
        leaguePictureUrl: null,
        teams: 0
      },
      {
        id: majors,
        name: 'Demo Majors',
        logoUrl: null,
        leaguePictureUrl: null,
        teams: 2
      }
    ])
    expect(page.seasons[2].divisions.map(division => division.id)).deep.equals([
      f.divisionA
    ])

    // Pages: `more` while seasons remain after it.
    const pageOf = async (query: string): Promise<[string[], boolean]> => {
      const answer = asSeasonPage(
        await (
          await call('GET', `/seasons?league=${f.leagueA}&${query}`)
        ).json()
      )
      return [answer.seasons.map(season => season.name), answer.more]
    }
    expect(await pageOf('limit=2')).deep.equals([
      ['Demo Next', 'Demo Playoffs'],
      true
    ])
    expect(await pageOf('limit=3&offset=1')).deep.equals([
      ['Demo Playoffs', 'Demo Regular', 'Demo Past'],
      false
    ])
    expect(await pageOf('limit=2&offset=3')).deep.equals([['Demo Past'], false])
    expect(await pageOf('offset=4')).deep.equals([[], false])
    expect(await pageOf('limit=50')).deep.include.members([false])

    // A league with none, and a league there is not.
    const empty = asSeasonPage(
      await (await call('GET', `/seasons?league=${f.leagueB}`)).json()
    )
    expect(empty.seasons.map(season => season.name)).deep.equals([
      'Demo Tournament'
    ])
    expect(await status('GET', '/seasons?league=lea_missing')).equals(404)
    for (const query of [
      '',
      '?league=',
      `?league=${f.leagueA}&limit=0`,
      `?league=${f.leagueA}&limit=51`,
      `?league=${f.leagueA}&limit=two`,
      `?league=${f.leagueA}&offset=-1`,
      `?league=${f.leagueA}&league=${f.leagueB}`
    ])
      expect(await status('GET', `/seasons${query}`), query).equals(400)
  })

  it('reads one season, its league, and whether the reader manages it', async function () {
    const regular = (await seasonOf(f.divisionA))!
    const anybody = await read(regular, null)
    expect(anybody).deep.include({
      id: regular,
      name: 'Demo Regular',
      leagueId: f.leagueA,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      canManage: false
    })
    expect(anybody.league).deep.equals({
      id: f.leagueA,
      name: 'Demo League A',
      logoUrl: null
    })
    expect(names(anybody)).deep.equals(['Demo Regular'])
    expect((await read(regular, 101)).canManage).equals(true)
    expect((await read(regular, 105)).canManage).equals(true)
    for (const user of [102, 103, 104])
      expect((await read(regular, user)).canManage, String(user)).equals(false)
    expect(await status('GET', '/seasons/szn_missing', undefined, null)).equals(
      404
    )
  })

  it('makes a season in a league its administrator names, and refuses anything else', async function () {
    const body = {
      leagueId: f.leagueA,
      name: '  Demo   Summer ',
      startsOn: '2027-06-01',
      endsOn: '2027-08-31',
      timezone: 'America/Chicago',
      idempotencyKey: 'create-demo-summer'
    }
    // Without a league, it is no 2.0 season: the 1.x filter's, and 400 here.
    const { leagueId: _, ...leagueless } = body
    const refused = await call('POST', '/seasons', leagueless)
    expect(refused.status).equals(400)
    expect(await message(refused)).equals('Choose a league')
    for (const [change, words] of [
      [{ name: '' }, 'Enter a name between 1 and 120 characters'],
      [{ endsOn: '2027-05-01' }, 'End date must not precede start date'],
      [{ startsOn: undefined }, 'A season needs a start and an end'],
      [{ timezone: 'Mars/Base' }, 'Choose a valid timezone'],
      [{ idempotencyKey: undefined }, 'Creation needs a retry key']
    ] as const) {
      const answer = await call('POST', '/seasons', { ...body, ...change })
      expect(answer.status, words).equals(400)
      expect(await message(answer)).equals(words)
    }
    expect(
      await status('POST', '/seasons', { ...body, leagueId: f.leagueB })
    ).equals(403)
    expect(
      await status('POST', '/seasons', { ...body, leagueId: 'lea_missing' })
    ).equals(404)
    expect(await status('POST', '/seasons', body, null)).equals(401)
    expect(await status('POST', '/seasons', body, 104)).equals(403)
    const made = await call('POST', '/seasons', body)
    expect(made.status).equals(201)
    const season = await detail(made)
    expect(season).deep.include({
      name: 'Demo Summer',
      startsOn: '2027-06-01',
      endsOn: '2027-08-31',
      timezone: 'America/Chicago',
      leagueId: f.leagueA,
      canManage: true,
      divisions: []
    })
    // Sent again, as a Retry after a lost answer is, it answers the season it
    // made and makes no other; the same key with other details is refused.
    const again = await call('POST', '/seasons', body)
    expect(again.status).equals(201)
    expect((await detail(again)).id).equals(season.id)
    const other = await call('POST', '/seasons', {
      ...body,
      name: 'Demo Autumn'
    })
    expect(other.status).equals(409)
    expect(await message(other)).equals(
      'This retry key already belongs to different season details'
    )
    expect(
      await f.h.db
        .selectFrom('seasons')
        .select('id')
        .where('league_id', '=', f.leagueA)
        .where('name', 'in', ['Demo Summer', 'Demo Autumn'])
        .execute()
    ).deep.equals([{ id: season.id }])
  })

  it('edits a season’s name and dates with a division’s date checks', async function () {
    const season = await makeSeason('Demo Edit', '2029-03-01', '2029-05-31')
    const edit = async (body: unknown, user = 101): Promise<Response> =>
      await call('PUT', `/seasons/${season.id}`, body, user)
    expect(await detail(await edit({ name: 'Demo Edited' }))).deep.include({
      name: 'Demo Edited',
      startsOn: '2029-03-01',
      endsOn: '2029-05-31'
    })
    // A date sent alone keeps the stored other one.
    expect(await detail(await edit({ startsOn: '2029-04-01' }))).deep.include({
      startsOn: '2029-04-01',
      endsOn: '2029-05-31'
    })
    for (const [body, words] of [
      [{ endsOn: '2029-03-15' }, 'End date precedes start date'],
      [{ startsOn: '2029-06-01' }, 'End date precedes start date'],
      [
        { startsOn: '2029-06-01', endsOn: '2029-05-01' },
        'End date must not precede start date'
      ],
      [{ startsOn: null }, 'A season needs a start and an end'],
      [{ endsOn: '2029-02-30' }, 'Choose a valid calendar date'],
      [{ timezone: 'Mars/Base' }, 'Choose a valid timezone'],
      [{ name: ' ' }, 'Enter a name between 1 and 120 characters'],
      [[], 'Enter the season details']
    ] as const) {
      const answer = await edit(body)
      expect(answer.status, JSON.stringify(body)).equals(400)
      expect(await message(answer)).equals(words)
    }
    expect(await detail(await edit({}))).deep.include({
      name: 'Demo Edited',
      startsOn: '2029-04-01',
      endsOn: '2029-05-31',
      timezone: 'UTC'
    })
    expect(
      await detail(
        await edit({
          startsOn: '2029-02-01',
          endsOn: '2029-02-28',
          timezone: 'America/Denver'
        })
      )
    ).deep.include({
      startsOn: '2029-02-01',
      endsOn: '2029-02-28',
      timezone: 'America/Denver'
    })
    expect(await status('PUT', '/seasons/szn_missing', { name: 'X' })).equals(
      404
    )
  })

  it('lets its league’s administrators manage a season, an administrator of one of its divisions not, and anybody read it', async function () {
    const regular = (await seasonOf(f.divisionA))!
    const writes: Array<[string, string, unknown]> = [
      ['PUT', `/seasons/${regular}`, { name: 'Demo Regular' }],
      ['DELETE', `/seasons/${regular}`, undefined],
      [
        'POST',
        `/seasons/${regular}/copy-divisions`,
        { fromSeasonId: (await seasonOf(f.playoffs))! }
      ],
      [
        'PUT',
        `/seasons/${regular}/division-order`,
        { divisionIds: [f.divisionA] }
      ]
    ]
    for (const [method, path, body] of writes) {
      // Ichiro administers Demo Regular, not its league.
      for (const user of [104, 102, 103])
        expect(
          await status(method, path, body, user),
          `${user} ${method} ${path}`
        ).equals(403)
      expect(await status(method, path, body, null), path).equals(401)
    }
    expect(await status('GET', `/seasons/${regular}`, undefined, 104)).equals(
      200
    )
    expect(
      await status('PUT', `/seasons/${regular}`, { name: 'Demo Regular' }, 105)
    ).equals(200)
    expect(
      await status('PUT', `/seasons/${regular}`, { name: 'Demo Regular' })
    ).equals(200)
    for (const [method, path] of [
      ['PUT', '/seasons/szn_missing'],
      ['DELETE', '/seasons/szn_missing'],
      ['PUT', '/seasons/szn_missing/division-order']
    ])
      expect(await status(method, path, { divisionIds: [] }), path).equals(404)
  })

  it('deletes a season once it holds no division', async function () {
    const season = await makeSeason('Demo Doomed', '2031-03-01', '2031-05-31')
    const held = await addDivision(season, 'Demo Held')
    const refused = await call('DELETE', `/seasons/${season.id}`)
    expect(refused.status).equals(409)
    expect(await message(refused)).equals('Move or remove its divisions first')
    expect(await status('GET', `/seasons/${season.id}`)).equals(200)
    // Its division moved to another season, it is empty, and goes.
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: (await seasonOf(f.divisionA))! })
      .where('id', '=', held)
      .execute()
    expect(await status('DELETE', `/seasons/${season.id}`)).equals(204)
    expect(await status('GET', `/seasons/${season.id}`)).equals(404)
    expect(await status('DELETE', `/seasons/${season.id}`)).equals(404)
    await f.h.db.deleteFrom('divisions').where('id', '=', held).execute()
  })

  it('copies another season’s divisions, their settings and their schedule settings, and nothing else', async function () {
    const source = await makeSeason('Demo Source', '2032-03-01', '2032-05-31')
    const rules = { measuredIn: 'innings' }
    const majors = await addDivision(source, 'Demo Source Majors', {
      age_group: '12U',
      logo_path: 'catalog/sports/demo-majors',
      logo_sha256: 'a'.repeat(64),
      logo_source: 'upload',
      logo_updated_at: new Date('2032-01-01T00:00:00Z'),
      picture_catalog_id: 'demo-majors',
      term: 'Spring',
      playing_time_rules: JSON.stringify(rules),
      fence_distance_ft: 200,
      era_innings: 6,
      spectator_access: 'division',
      player_name_privacy: 'initials'
    })
    const minors = await addDivision(source, 'Demo Source Minors')
    await f.h.db
      .insertInto('division_schedule_settings')
      .values({
        division_id: majors,
        field_ids: ['fld_demo_copy'],
        field_size: '50/70',
        game_minutes: 90,
        buffer_minutes: 15,
        regular_games: 12,
        exhibition_games: 2,
        doubleheaders: 'allowed',
        max_games_on_weekdays: 2,
        max_games_on_weekend: 3,
        prefer_game_on: 'weekdays',
        starts_on: '2032-03-01',
        ends_on: '2032-05-31',
        blackouts: ['2032-04-01'],
        windows: JSON.stringify([{ from: '2032-03-01', hours: [] }])
      })
      .execute()
    await addTeams(majors, 2)
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(103),
        scope_type: 'division',
        scope_id: majors,
        role: 'admin',
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    // Minors before Majors in the source.
    expect(
      await status('PUT', `/seasons/${source.id}/division-order`, {
        divisionIds: [minors, majors]
      })
    ).equals(200)
    const target = await makeSeason('Demo Target', '2033-03-01', '2033-05-31')
    const lastBefore = await f.h.db
      .selectFrom('division_umpire_priorities')
      .select(eb => eb.fn.max('position').as('last'))
      .executeTakeFirstOrThrow()

    await forgetHeard()
    const copied = await call('POST', `/seasons/${target.id}/copy-divisions`, {
      fromSeasonId: source.id
    })
    expect(copied.status).equals(200)
    const answer = await detail(copied)
    expect(names(answer)).deep.equals([
      'Demo Source Minors',
      'Demo Source Majors'
    ])
    const [minorsCopy, majorsCopy] = answer.divisions.map(
      division => division.id
    )
    expect([minorsCopy, majorsCopy]).not.include.members([minors, majors])
    expect(answer.divisions.map(division => division.teams)).deep.equals([0, 0])
    // The copies are noted, so the league's League page reads again.
    expect(await notedDivisions()).deep.equals([minorsCopy, majorsCopy].sort())

    const row = await f.h.db
      .selectFrom('divisions')
      .selectAll()
      .select(sql<string>`to_char(starts_on, 'YYYY-MM-DD')`.as('startsOn'))
      .select(sql<string>`to_char(ends_on, 'YYYY-MM-DD')`.as('endsOn'))
      .where('id', '=', majorsCopy)
      .executeTakeFirstOrThrow()
    expect(row).deep.include({
      name: 'Demo Source Majors',
      league_id: f.leagueA,
      season_id: target.id,
      age_group: '12U',
      logo_path: 'catalog/sports/demo-majors',
      logo_sha256: 'a'.repeat(64),
      logo_source: 'upload',
      picture_catalog_id: 'demo-majors',
      term: 'Spring',
      fence_distance_ft: 200,
      era_innings: 6,
      spectator_access: 'division',
      player_name_privacy: 'initials',
      dates_overridden: false,
      startsOn: '2033-03-01',
      endsOn: '2033-05-31',
      year: 2033,
      timezone: 'UTC'
    })
    expect(row.playing_time_rules).deep.equals(rules)
    expect(row.logo_updated_at?.toISOString()).equals(
      '2032-01-01T00:00:00.000Z'
    )
    const schedule = await f.h.db
      .selectFrom('division_schedule_settings')
      .select([
        'field_ids',
        'field_size',
        'game_minutes',
        'buffer_minutes',
        'regular_games',
        'exhibition_games',
        'doubleheaders',
        'max_games_on_weekdays',
        'max_games_on_weekend',
        'prefer_game_on',
        'blackouts',
        'windows'
      ])
      .select(sql<string>`to_char(starts_on, 'YYYY-MM-DD')`.as('startsOn'))
      .select(sql<string>`to_char(ends_on, 'YYYY-MM-DD')`.as('endsOn'))
      .where('division_id', '=', majorsCopy)
      .executeTakeFirstOrThrow()
    expect(schedule).deep.equals({
      field_ids: ['fld_demo_copy'],
      field_size: '50/70',
      game_minutes: 90,
      buffer_minutes: 15,
      regular_games: 12,
      exhibition_games: 2,
      doubleheaders: 'allowed',
      max_games_on_weekdays: 2,
      max_games_on_weekend: 3,
      prefer_game_on: 'weekdays',
      blackouts: [],
      windows: [],
      startsOn: '2033-03-01',
      endsOn: '2033-05-31'
    })
    // A division with no schedule settings gets none; no copy gets teams or
    // roles.
    expect(
      await f.h.db
        .selectFrom('division_schedule_settings')
        .select('division_id')
        .where('division_id', '=', minorsCopy)
        .execute()
    ).deep.equals([])
    for (const table of ['division_teams', 'division_team_parents'] as const)
      expect(
        await f.h.db
          .selectFrom(table)
          .select('team_id')
          .where('division_id', 'in', [minorsCopy, majorsCopy])
          .execute(),
        table
      ).deep.equals([])
    expect(
      await f.h.db
        .selectFrom('scope_roles')
        .select('id')
        .where('scope_id', 'in', [minorsCopy, majorsCopy])
        .execute()
    ).deep.equals([])
    // They join the end of the league's order, in the source's order.
    const last = Number(lastBefore.last)
    expect(
      await f.h.db
        .selectFrom('division_umpire_priorities')
        .select(['division_id', 'position'])
        .where('division_id', 'in', [minorsCopy, majorsCopy])
        .orderBy('position')
        .execute()
    ).deep.equals([
      { division_id: minorsCopy, position: last + 1 },
      { division_id: majorsCopy, position: last + 2 }
    ])
    // The source is as it was.
    expect(names(await read(source.id))).deep.equals([
      'Demo Source Minors',
      'Demo Source Majors'
    ])

    // Only another season of the same league.
    const elsewhere = (await seasonOf(f.divisionB))!
    const crossed = await call('POST', `/seasons/${target.id}/copy-divisions`, {
      fromSeasonId: elsewhere
    })
    expect(crossed.status).equals(409)
    expect(await message(crossed)).equals(
      'That season belongs to another league'
    )
    // One there is not, deleted since the sheet was read, is not there.
    const missing = await call('POST', `/seasons/${target.id}/copy-divisions`, {
      fromSeasonId: 'szn_missing'
    })
    expect(missing.status).equals(404)
    expect(await message(missing)).equals('Choose a season of this league')
    for (const [fromSeasonId, code] of [
      ['szn_missing', 404],
      [target.id, 400],
      [undefined, 400],
      [7, 400]
    ] as const)
      expect(
        await status('POST', `/seasons/${target.id}/copy-divisions`, {
          fromSeasonId
        }),
        String(fromSeasonId)
      ).equals(code)
    expect(names(await read(target.id))).deep.equals([
      'Demo Source Minors',
      'Demo Source Majors'
    ])
  })

  it('gives a copy a place in the order only when its division has one, so a league never sorted stays newest first', async function () {
    await f.h.db.deleteFrom('division_umpire_priorities').execute()
    const source = await makeSeason(
      'Demo Unsorted Source',
      '2040-03-01',
      '2040-05-31'
    )
    const ten = await addDivision(source, 'Demo Unsorted 10U')
    const twelve = await addDivision(source, 'Demo Unsorted 12U')
    const target = await makeSeason(
      'Demo Unsorted Target',
      '2041-09-01',
      '2041-11-30'
    )
    await addDivision(target, 'Demo Unsorted 8U')
    const copied = await call('POST', `/seasons/${target.id}/copy-divisions`, {
      fromSeasonId: source.id
    })
    expect(copied.status).equals(200)
    // Beside the season's own, by name: the copies are not put first.
    const inTarget = await detail(copied)
    expect(names(inTarget)).deep.equals([
      'Demo Unsorted 8U',
      'Demo Unsorted 10U',
      'Demo Unsorted 12U'
    ])
    const placed = async (): Promise<string[]> =>
      (
        await f.h.db
          .selectFrom('division_umpire_priorities')
          .select('division_id')
          .orderBy('position')
          .execute()
      ).map(row => row.division_id)
    expect(await placed()).deep.equals([])
    // A source sorted in part: only the copies of those sorted are placed.
    await f.h.db
      .insertInto('division_umpire_priorities')
      .values({ division_id: twelve, position: 1 })
      .execute()
    const next = await makeSeason(
      'Demo Unsorted Next',
      '2042-03-01',
      '2042-05-31'
    )
    const again = await call('POST', `/seasons/${next.id}/copy-divisions`, {
      fromSeasonId: source.id
    })
    expect(again.status).equals(200)
    const [first, second] = (await detail(again)).divisions
    expect([first.name, second.name]).deep.equals([
      'Demo Unsorted 12U',
      'Demo Unsorted 10U'
    ])
    expect(await placed()).deep.equals([twelve, first.id])
    expect([ten, twelve]).not.include.members([first.id, second.id])
    await f.h.db.deleteFrom('division_umpire_priorities').execute()
  })

  it('replays a copy sent again with its retry key, copying nothing twice', async function () {
    const source = await makeSeason(
      'Demo Retry Source',
      '2034-03-01',
      '2034-05-31'
    )
    await addDivision(source, 'Demo Retry Majors')
    await addDivision(source, 'Demo Retry Minors')
    const target = await makeSeason(
      'Demo Retry Target',
      '2035-03-01',
      '2035-05-31'
    )
    const other = await makeSeason(
      'Demo Retry Other',
      '2036-03-01',
      '2036-05-31'
    )
    const copy = async (
      into: SeasonDetail,
      body: Record<string, unknown>
    ): Promise<Response> =>
      await call('POST', `/seasons/${into.id}/copy-divisions`, {
        fromSeasonId: source.id,
        ...body
      })
    const first = await copy(target, { idempotencyKey: 'copy-retry-once' })
    expect(first.status).equals(200)
    const made = (await detail(first)).divisions.map(division => division.id)
    expect(made).length(2)
    // Its answer lost, the same copy sent again answers the season, and makes
    // nothing new.
    const again = await copy(target, { idempotencyKey: 'copy-retry-once' })
    expect(again.status).equals(200)
    expect((await detail(again)).divisions.map(d => d.id)).deep.equals(made)
    const held = async (seasonId: string): Promise<number> =>
      (
        await f.h.db
          .selectFrom('divisions')
          .select('id')
          .where('season_id', '=', seasonId)
          .execute()
      ).length
    expect(await held(target.id)).equals(2)
    // The key is the copy's: into another season it is 409, and nothing is
    // copied there.
    const reused = await copy(other, { idempotencyKey: 'copy-retry-once' })
    expect(reused.status).equals(409)
    expect(await message(reused)).equals(
      'This retry key already belongs to another copy'
    )
    expect(await held(other.id)).equals(0)
    // So is a create's key.
    const created = await call('POST', '/seasons', {
      leagueId: f.leagueA,
      name: 'Demo Retry Season',
      startsOn: '2037-03-01',
      endsOn: '2037-05-31',
      timezone: 'UTC',
      idempotencyKey: 'copy-retry-created'
    })
    expect(created.status).equals(201)
    expect(
      (await copy(other, { idempotencyKey: 'copy-retry-created' })).status
    ).equals(409)
    // A key that is not one is refused; none at all copies, as before keys.
    for (const idempotencyKey of ['short', 7, 'k'.repeat(121)]) {
      const refused = await copy(other, { idempotencyKey })
      expect(refused.status, String(idempotencyKey)).equals(400)
      expect(await message(refused)).equals('Creation needs a retry key')
    }
    expect(await held(other.id)).equals(0)
    expect((await copy(other, {})).status).equals(200)
    expect((await copy(other, {})).status).equals(200)
    expect(await held(other.id)).equals(4)
    // Another user's key of the same name is theirs.
    const elsewhere = await makeSeason(
      'Demo Retry Elsewhere',
      '2038-03-01',
      '2038-05-31'
    )
    expect(
      (
        await call(
          'POST',
          `/seasons/${elsewhere.id}/copy-divisions`,
          { fromSeasonId: source.id, idempotencyKey: 'copy-retry-once' },
          105
        )
      ).status
    ).equals(200)
    expect(await held(elsewhere.id)).equals(2)
  })

  it('sorts a season’s divisions, which the umpire priority screen lists in the same order', async function () {
    const season = await makeSeason('Demo Sorted', '2027-01-01', '2027-12-31')
    const ids = [
      await addDivision(season, 'Demo Alpha'),
      await addDivision(season, 'Demo Bravo'),
      await addDivision(season, 'Demo Charlie')
    ]
    const [alpha, bravo, charlie] = ids
    // None sorted: by name, on both screens.
    const umpireOrder = async (): Promise<string[]> =>
      (
        (await (
          await call('GET', `/leagues/${f.leagueA}/umpire-requirements`)
        ).json()) as { divisions: Array<{ id: string }> }
      ).divisions
        .map(division => division.id)
        .filter(id => ids.includes(id))
    expect((await read(season.id)).divisions.map(d => d.id)).deep.equals([
      alpha,
      bravo,
      charlie
    ])
    expect(await umpireOrder()).deep.equals([alpha, bravo, charlie])

    for (const divisionIds of [
      [],
      [alpha, bravo],
      [alpha, bravo, charlie, f.divisionA],
      [alpha, alpha, bravo, charlie],
      [alpha, bravo, 7],
      alpha,
      undefined
    ]) {
      const refused = await call(
        'PUT',
        `/seasons/${season.id}/division-order`,
        { divisionIds }
      )
      expect(refused.status, JSON.stringify(divisionIds)).equals(400)
      expect(await message(refused)).equals(
        'List every division of this season once'
      )
    }

    await forgetHeard()
    const sorted = await call('PUT', `/seasons/${season.id}/division-order`, {
      divisionIds: [charlie, alpha, bravo]
    })
    expect(sorted.status).equals(200)
    expect((await detail(sorted)).divisions.map(d => d.id)).deep.equals([
      charlie,
      alpha,
      bravo
    ])
    expect(await notedDivisions()).deep.equals([alpha, bravo, charlie].sort())
    expect(await umpireOrder()).deep.equals([charlie, alpha, bravo])
    // Sorted again, they swap the slots they hold.
    const slots = async (): Promise<number[]> =>
      (
        await f.h.db
          .selectFrom('division_umpire_priorities')
          .select('position')
          .where('division_id', 'in', ids)
          .orderBy('position')
          .execute()
      ).map(row => row.position)
    const held = await slots()
    expect(
      await status('PUT', `/seasons/${season.id}/division-order`, {
        divisionIds: [bravo, charlie, alpha]
      })
    ).equals(200)
    expect(await slots()).deep.equals(held)
    expect(await umpireOrder()).deep.equals([bravo, charlie, alpha])
  })

  it('supersedes the requests of the divisions a season date edit changes, and notes them', async function () {
    const season = await makeSeason('Demo Dated', '2034-03-01', '2034-05-31')
    const takes = await addDivision(season, 'Demo Takes')
    const own = await addDivision(season, 'Demo Own', {
      dates_overridden: true,
      starts_on: '2034-04-01',
      ends_on: '2034-04-30',
      year: 2034
    })
    const takesJoin = await pending('participation', takes)
    const takesParent = await pending('parent', takes)
    const ownJoin = await pending('participation', own)
    const ownParent = await pending('parent', own)
    const elsewhere = await pending('participation', f.divisionA)

    // A rename changes no division's dates, and notes none.
    await forgetHeard()
    expect(
      await status('PUT', `/seasons/${season.id}`, { name: 'Demo Dated Too' })
    ).equals(200)
    // The same dates sent again change none either.
    expect(
      await status('PUT', `/seasons/${season.id}`, {
        startsOn: '2034-03-01',
        endsOn: '2034-05-31',
        timezone: 'UTC'
      })
    ).equals(200)
    expect(await notedDivisions()).deep.equals([])
    for (const id of [takesJoin, takesParent, ownJoin, ownParent])
      expect(await statusOf(id)).equals('pending')

    const moved = await call('PUT', `/seasons/${season.id}`, {
      endsOn: '2034-06-15'
    })
    expect(moved.status).equals(200)
    expect(await detail(moved)).deep.include({
      startsOn: '2034-03-01',
      endsOn: '2034-06-15'
    })
    expect(await notedDivisions()).deep.equals([takes])
    expect(await statusOf(takesJoin)).equals('superseded')
    expect(await statusOf(takesParent)).equals('superseded')
    // The overridden division keeps its dates, and its requests stay pending.
    expect(await statusOf(ownJoin)).equals('pending')
    expect(await statusOf(ownParent)).equals('pending')
    expect(await statusOf(elsewhere)).equals('pending')
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select(['id', 'dates_overridden'])
        .select(sql<string>`to_char(ends_on, 'YYYY-MM-DD')`.as('endsOn'))
        .where('id', 'in', [takes, own])
        .orderBy('name', 'desc')
        .execute()
    ).deep.equals([
      { id: takes, dates_overridden: false, endsOn: '2034-06-15' },
      { id: own, dates_overridden: true, endsOn: '2034-04-30' }
    ])

    // A new first day moves the season on Home: its open Homes hear of it
    // through the division with dates of its own as well, whose requests stay.
    await forgetHeard()
    expect(
      await status('PUT', `/seasons/${season.id}`, { startsOn: '2034-02-01' })
    ).equals(200)
    expect(await notedDivisions()).deep.equals([takes, own].sort())
    expect(await statusOf(ownJoin)).equals('pending')
    expect(await statusOf(ownParent)).equals('pending')
  })

  it('notes no division for a season made, renamed or deleted', async function () {
    await forgetHeard()
    const season = await makeSeason('Demo Quiet', '2035-03-01', '2035-05-31')
    expect(
      await status('PUT', `/seasons/${season.id}`, { name: 'Demo Quieter' })
    ).equals(200)
    expect(await status('DELETE', `/seasons/${season.id}`)).equals(204)
    expect(heard.filter(payload => payload.mark == null)).deep.equals([])
    expect(await notedDivisions()).deep.equals([])
  })

  describe('its players', () => {
    let spring: string
    let client: TeamStationClient
    /** Another season of the league, whose added people the league knows. */
    let fall: string
    const id = userIdOfGumbo
    const players = (userId?: string): string =>
      `/seasons/${spring}/players${userId == null ? '' : `/${userId}`}`
    const list = async (query = ''): Promise<SeasonPlayer[]> => {
      const response = await call('GET', `${players()}${query}`)
      expect(response.status).equals(200)
      return asSeasonPlayerPage(await response.json()).items
    }
    const rows = async (seasonId = spring): Promise<string[]> =>
      (
        await f.h.db
          .selectFrom('season_players')
          .select('user_id')
          .where('season_id', '=', seasonId)
          .orderBy('user_id')
          .execute()
      ).map(row => row.user_id)
    const post = async (userId: string): Promise<number> =>
      await status('POST', players(), { userId })
    const inFall = async (userIds: string[]): Promise<void> => {
      await f.h.db
        .insertInto('season_players')
        .values(userIds.map(userId => ({ season_id: fall, user_id: userId })))
        .execute()
    }
    const person = async (
      gumbo: number,
      display: string,
      extra: Record<string, unknown> = {}
    ): Promise<string> => {
      const [first, ...last] = display.split(' ')
      await insertFixtureUsers(f.h.db, {
        id: gumbo,
        display_name: display,
        first_name: first,
        last_name: last.join(' '),
        login_enabled: false,
        ...extra
      })
      return id(gumbo)
    }
    const play = async (userId: string): Promise<void> => {
      await f.h.db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: f.teamA,
          is_player: true
        })
        .execute()
    }

    before(async function () {
      spring = (await seasonOf(f.divisionA))!
      fall = (await makeSeason('Demo Later', '2036-09-01', '2036-11-30')).id
      client = new TeamStationClient({
        baseUrl: `${f.h.origin}/api/v1`,
        token: f.h.tokens.get(101)!
      })
      await f.h.db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: f.teamA })
        .onConflict(oc => oc.doNothing())
        .execute()
    })
    beforeEach(async function () {
      await f.h.db.deleteFrom('season_players').execute()
    })

    it('adds somebody the league knows, once, under the account that is open', async function () {
      const open = await person(3101, 'Mookie Betts')
      const closed = await person(3102, 'Mookie Bets', { merged_into: open })
      const stranger = await person(3103, 'Mike Trout')
      expect(await post(stranger)).equals(404)
      expect(await post('usr_nobody')).equals(400)
      expect(await post(id(3199))).equals(404)
      expect(await rows()).deep.equals([])
      await inFall([closed])

      const candidates = await client.seasonCandidates(spring)
      expect(candidates.items.map(row => row.userId)).includes(open)
      const made = await call('POST', players(), { userId: closed })
      expect(made.status).equals(201)
      expect(asSeasonPlayer(await made.json())).deep.equals({
        userId: open,
        name: 'Mookie Betts',
        avatarUrl: null,
        teams: [],
        added: true
      })
      expect(await post(open)).equals(200)
      expect(await post(closed)).equals(200)
      expect(await rows()).deep.equals([open])
      expect((await list()).map(row => row.userId)).deep.equals([open])
      expect(
        (await client.seasonCandidates(spring, { q: 'mook' })).items
      ).deep.equals([])
    })

    it('adds somebody there only through a roster, who stays listed when that is taken back', async function () {
      const plays = await person(3111, 'Aaron Judge')
      await play(plays)
      const [before] = await list('?q=aaron')
      expect(before).deep.include({ userId: plays, added: false })
      expect(before.teams).deep.equals([
        { id: f.teamA, name: 'Demo Hawks', division: 'Demo Regular' }
      ])
      const refused = await call('DELETE', players(plays))
      expect(refused.status).equals(409)
      expect(await message(refused)).equals(
        'Remove them from their team instead'
      )
      expect(await post(plays)).equals(201)
      expect((await list('?q=aaron'))[0].added).equals(true)
      await client.removeSeasonPlayer(spring, plays)
      expect((await list('?q=aaron'))[0].added).equals(false)
    })

    it('removes every account’s row, and again does nothing', async function () {
      const open = await person(3121, 'Juan Soto')
      const closed = await person(3122, 'Juan Sotto', { merged_into: open })
      await f.h.db
        .insertInto('season_players')
        .values(
          [open, closed].map(userId => ({
            season_id: spring,
            user_id: userId
          }))
        )
        .execute()
      expect(await status('DELETE', players(open))).equals(204)
      expect(await rows()).deep.equals([])
      expect(await status('DELETE', players(open))).equals(204)
      expect(await status('DELETE', players('usr_nobody'))).equals(204)
    })

    it('reads pages through the client, and refuses what it does not take', async function () {
      const added = [
        await person(3131, 'Bobby Witt'),
        await person(3132, 'Bobby Wittier')
      ]
      await inFall(added)
      for (const userId of added)
        expect((await client.addSeasonPlayer(spring, userId)).added).equals(
          true
        )
      const first = await client.seasonPlayers(spring, { q: 'bobby', limit: 1 })
      expect(first.items.map(row => row.userId)).deep.equals([added[0]])
      const second = await client.seasonPlayers(spring, {
        q: 'bobby',
        limit: 1,
        cursor: first.nextCursor!
      })
      expect(second.items.map(row => row.userId)).deep.equals([added[1]])
      expect(second.nextCursor).equals(null)
      expect((await client.seasonPlayers(spring)).total).at.least(2)
      await f.h.db
        .deleteFrom('season_players')
        .where('season_id', '=', spring)
        .execute()
      const offered = await client.seasonCandidates(spring, {
        q: 'bobby',
        limit: 1
      })
      expect(offered.items).length(1)
      expect(
        (
          await client.seasonCandidates(spring, {
            q: 'bobby',
            limit: 1,
            after: offered.nextCursor!
          })
        ).items.map(row => row.userId)
      ).deep.equals([added[1]])
      for (const query of ['?limit=0', '?cursor=x', '?after=x', '?q=a&q=b'])
        expect(await status('GET', `${players()}${query}`), query).equals(400)
      for (const query of ['&forTeam=x', '&externalId=1', '&hasVideo=1'])
        expect(
          await status('GET', `/users?forSeason=${spring}${query}`),
          query
        ).equals(400)
      for (const [method, path] of [
        ['GET', '/seasons/szn_none/players'],
        ['POST', '/seasons/szn_none/players'],
        ['DELETE', `/seasons/szn_none/players/${added[0]}`],
        ['GET', '/users?forSeason=szn_none']
      ])
        expect(
          await status(
            method,
            path,
            method === 'POST' ? { userId: added[0] } : undefined
          ),
          `${method} ${path}`
        ).equals(404)
    })

    describe('made by name', () => {
      let next = 0
      const operation = (): string => `season-form-${++next}`
      const make = async (
        player: Record<string, unknown>,
        user: number | null = 101
      ): Promise<Response> => await call('POST', players(), player, user)
      const made = async (
        player: Record<string, unknown>,
        expected = 201
      ): Promise<SeasonPlayer> => {
        const response = await make(player)
        expect(response.status, await response.clone().text()).equals(expected)
        return asSeasonPlayer(await response.json())
      }
      const matchesOf = async (
        response: Response
      ): Promise<SeasonPlayerMatch[]> => {
        expect(response.status).equals(409)
        const { details } = (await response.json()) as {
          details: { matches: unknown }
        }
        return asArray(asSeasonPlayerMatch)(details.matches)
      }
      const birthDate = async (
        userId: string
      ): Promise<Record<string, unknown>> => {
        const response = await call(
          'GET',
          `/leagues/${f.leagueA}/player-registrations/${userId}`
        )
        expect(response.status).equals(200)
        return (await response.json()) as Record<string, unknown>
      }

      it('makes one player for each operation id, with the birth date in the league’s registration', async function () {
        const name = { firstName: 'Roberto', lastName: 'Clemente' }
        const plain = { name, operationId: operation() }
        const first = await made(plain)
        expect(first).deep.include({
          name: 'Roberto Clemente',
          teams: [],
          added: true
        })
        expect(await birthDate(first.userId)).deep.equals({
          birthDate: null,
          version: 0
        })
        expect(await made(plain, 200)).deep.equals(first)
        const reused = await make({
          ...plain,
          name: { ...name, lastName: 'Alomar' }
        })
        expect(reused.status).equals(409)
        expect(await message(reused)).includes('another player name')

        const dated = {
          name: {
            firstName: 'Honus',
            lastName: 'Wagner',
            birthDate: '2014-08-16'
          },
          operationId: operation()
        }
        // Pressed twice at the same moment.
        const both = await Promise.all([make(dated), make(dated)])
        expect(
          both.map(answer => answer.status).sort((a, b) => a - b)
        ).deep.equals([200, 201])
        const [one, two] = await Promise.all(
          both.map(async answer => asSeasonPlayer(await answer.json()))
        )
        expect(one).deep.equals(two)
        expect(await birthDate(one.userId)).deep.equals({
          birthDate: '2014-08-16',
          version: 1
        })
        expect(await rows()).deep.equals([first.userId, one.userId].sort())
        // Taken back since, a retry still answers them and adds nobody.
        await client.removeSeasonPlayer(spring, one.userId)
        expect((await made(dated, 200)).added).equals(false)
        expect(await rows()).deep.equals([first.userId])
      })

      it('answers the league’s players of that name first, and takes the one chosen or makes another', async function () {
        const outside = await person(3301, 'Walter Johnson')
        const inside = await person(3302, 'walter johnson')
        await person(3303, 'Walter Johnson')
        await inFall([outside, inside])
        expect(await post(inside)).equals(201)
        const name = { firstName: 'Walter', lastName: 'Johnson' }
        const operationId = operation()
        const dated = { ...name, birthDate: '2013-07-04' }
        const matches = await matchesOf(
          await make({ name: dated, operationId })
        )
        expect(
          matches.map(({ userId, registrationVersion, enrolled }) => ({
            userId,
            registrationVersion,
            enrolled
          }))
        ).to.have.deep.members([
          { userId: outside, registrationVersion: 0, enrolled: false },
          { userId: inside, registrationVersion: 0, enrolled: true }
        ])
        expect(matches.every(match => match.sources != null)).equals(true)
        // Nobody was made or enrolled by the question.
        expect(await rows()).deep.equals([inside])

        // A version read before somebody saved a date asks again.
        const chosen = {
          name: dated,
          operationId,
          matchUserId: outside,
          registrationVersion: 0
        }
        expect(
          (await make({ ...chosen, registrationVersion: undefined })).status
        ).equals(400)
        await call(
          'PUT',
          `/leagues/${f.leagueA}/player-registrations/${outside}`,
          { birthDate: '2013-01-01', version: 0 }
        )
        const stale = await matchesOf(await make(chosen))
        expect(stale.find(match => match.userId === outside)).deep.include({
          registrationVersion: 1,
          enrolled: false
        })
        expect((await birthDate(outside)).birthDate).equals('2013-01-01')
        expect(
          (await made({ ...chosen, registrationVersion: 1 })).userId
        ).equals(outside)
        expect(await birthDate(outside)).deep.equals({
          birthDate: '2013-07-04',
          version: 2
        })

        // One in the season already is answered, not added twice.
        expect(
          (
            await made(
              { name, operationId: operation(), matchUserId: inside },
              200
            )
          ).userId
        ).equals(inside)
        expect(await rows()).deep.equals([inside, outside].sort())
        expect(
          (
            await matchesOf(
              await make({
                name,
                operationId: operation(),
                matchUserId: id(3303)
              })
            )
          ).map(match => match.userId)
        ).not.includes(id(3303))

        const other = await made({
          name,
          operationId: operation(),
          createDistinct: true
        })
        expect([outside, inside]).not.includes(other.userId)
        expect(await rows()).deep.equals([inside, outside, other.userId].sort())
      })

      it('writes no name or birth date to a log', async function () {
        const name = {
          firstName: 'Cristobal',
          lastName: 'Torriente',
          birthDate: '2012-02-29'
        }
        const body = { name, operationId: operation() }
        const logged: string[] = []
        const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
        const originals = { ...console }
        for (const method of methods)
          console[method] = (...line: unknown[]) => {
            logged.push(line.map(String).join(' '))
          }
        try {
          expect((await make({ ...body, userId: id(101) })).status).equals(400)
          expect((await make({ name })).status).equals(400)
          const child = await made(body)
          await made(body, 200)
          await matchesOf(await make({ ...body, operationId: operation() }))
          expect((await make(body, 102)).status).equals(403)
          expect(await birthDate(child.userId)).deep.include({
            birthDate: name.birthDate
          })
        } finally {
          Object.assign(console, originals)
        }
        const audit = JSON.stringify(
          await f.h.db.selectFrom('audit_log').selectAll().execute()
        )
        for (const secret of ['Cristobal', 'Torriente', '2012-02-29']) {
          expect(logged.join('\n')).not.includes(secret)
          expect(audit).not.includes(secret)
        }
      })
    })

    it('saves adds and removals through the client, and refuses too many or an id in both', async function () {
      const [stays, comes, goes] = [
        await person(3401, 'Sandy Koufax'),
        await person(3402, 'Bob Gibson'),
        await person(3403, 'Whitey Ford')
      ]
      await inFall([stays, comes, goes])
      for (const userId of [stays, goes]) expect(await post(userId)).equals(201)
      const changes = { add: [comes, stays], remove: [goes] }
      expect(await client.saveSeasonPlayers(spring, changes)).deep.equals({
        added: [comes],
        removed: [goes]
      })
      expect(await client.saveSeasonPlayers(spring, changes)).deep.equals({
        added: [],
        removed: []
      })
      const save = async (body: unknown): Promise<Response> =>
        await call('PATCH', players(), body)
      const many = await save({
        add: Array.from({ length: SEASON_CHOICE_MAX + 1 }, (_, i) => id(i + 1)),
        remove: []
      })
      expect(many.status).equals(400)
      expect(await message(many)).equals(
        'Choose at most 5,000 players at a time'
      )
      expect((await save({ add: [comes], remove: [comes] })).status).equals(400)
      expect((await save({ add: [comes] })).status).equals(400)
      expect(
        (await call('PATCH', '/seasons/szn_none/players', changes)).status
      ).equals(404)
      expect(await rows()).deep.equals([stays, comes].sort())
    })

    it('answers a Save sent again under its key as it first was, for somebody a team has too', async function () {
      const [both, other] = [
        await person(3411, 'Tony Gwynn'),
        await person(3412, 'Rod Carew')
      ]
      await play(both)
      await inFall([other])
      const taken = { add: [], remove: [both] }
      const refusal = async (
        changes: typeof taken,
        key?: string
      ): Promise<string> =>
        await client.saveSeasonPlayers(spring, changes, key).then(
          () => 'saved',
          (error: unknown) => (error as Error).message
        )
      // Refused, it keeps no key: there by the team alone, as yet.
      expect(await refusal(taken, 'save-1')).matches(
        /Remove them from their team instead$/
      )
      expect(await post(both)).equals(201)
      const saved = { added: [], removed: [both] }
      for (let sent = 0; sent < 2; sent++)
        expect(
          await client.saveSeasonPlayers(spring, taken, 'save-1')
        ).deep.equals(saved)
      expect(await rows()).deep.equals([])
      // The rule stands for a request of its own, with a key or without.
      for (const key of [undefined, 'save-2'])
        expect(await refusal(taken, key)).matches(
          /Remove them from their team instead$/
        )
      expect(
        await client
          .saveSeasonPlayers(spring, { add: [other], remove: [] }, 'save-1')
          .then(
            () => 'saved',
            (error: unknown) => (error as Error).message
          )
      ).equals('This Idempotency-Key was already sent with another request')
      // Two at once: one writes, and both are answered as it was.
      expect(await post(both)).equals(201)
      expect(
        await Promise.all(
          [0, 1].map(
            async () => await client.saveSeasonPlayers(spring, taken, 'save-3')
          )
        )
      ).deep.equals([saved, saved])
      expect(await rows()).deep.equals([])
    })

    it('leaves no row and no error when the season goes beside an add', async function () {
      const added = await person(3141, 'Gerrit Cole')
      await inFall([added])
      for (let round = 0; round < 5; round++) {
        const going = await makeSeason('Demo Going', '2037-03-01', '2037-05-31')
        const [add, remove] = await Promise.all([
          status('POST', `/seasons/${going.id}/players`, { userId: added }),
          status('DELETE', `/seasons/${going.id}`)
        ])
        expect([201, 404]).includes(add)
        expect(remove).equals(204)
        expect(await rows(going.id)).deep.equals([])
      }
    })

    it('who may read a season’s players: its league’s administrators, and nobody else hears of them or how many', async function () {
      const child = await person(3151, 'Satchel Paige')
      const only = await person(3152, 'Rickey Henderson')
      const plays = await person(3153, 'Cal Ripken', {
        login_enabled: true
      })
      await play(child)
      await play(plays)
      await f.h.db
        .insertInto('user_links')
        .values({
          id: makeId('userLink'),
          user_id: id(106),
          related_user_id: child,
          kind: 'guardian'
        })
        .execute()
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: id(103),
          scope_type: 'team',
          scope_id: f.teamA,
          role: 'coach',
          granted_by: id(101)
        })
        .execute()
      f.h.tokens.set(
        3153,
        (await createSession(f.h.db, plays, 'season-players')).token
      )
      const readers: Array<[string, number | null]> = [
        ['signed out', null],
        ['a parent', 106],
        ['a player in the season', 3153],
        ['a coach', 103],
        ['an admin of one of its divisions', 104],
        ['another league’s admin', 102]
      ]
      const asked = [
        `/seasons/${spring}`,
        `/seasons?league=${f.leagueA}`,
        `/leagues/${f.leagueA}`,
        `/leagues/${f.leagueA}/people`,
        `/divisions/${f.divisionA}`,
        `/divisions/${f.divisionA}/people`,
        `/divisions?view=public&league=${f.leagueA}`,
        `/divisions`,
        `/teams/${f.teamA}`,
        `/teams?division=${f.divisionA}`,
        `/users?forTeam=${f.teamA}`
      ]
      const everything = async (): Promise<Map<string, string>> => {
        const held = new Map<string, string>()
        for (const [reader, user] of readers) {
          for (const path of asked) {
            const response = await call('GET', path, undefined, user)
            held.set(
              `${reader} ${path}`,
              // A picture's link is signed for the second it is read in.
              `${response.status} ${(await response.text()).replace(
                /X-Amz-(Date|Signature)=\w+/g,
                'X-Amz-$1='
              )}`
            )
          }
          for (const text of ['rickey', 'henderson', 'Demo Regular'])
            held.set(
              `${reader} search ${text}`,
              JSON.stringify(
                (
                  await searchOnce(
                    f.h.db,
                    user == null
                      ? null
                      : { userId: id(user), isAdmin: false, scopes: [] },
                    { text, location: null, mode: 'all' },
                    {
                      space: f.h.space,
                      jevBaseUrl: 'http://jev.example.test'
                    }
                  )
                ).results
              )
            )
        }
        return held
      }
      const before = await everything()
      await forgetHeard()
      await inFall([only])
      expect(await post(only)).equals(201)
      const more: string[] = []
      for (let i = 0; i < 20; i++)
        more.push(await person(3160 + i, `Ozzie Smith${i}`))
      await inFall(more)
      for (const userId of more) expect(await post(userId)).equals(201)
      expect(await status('DELETE', players(more[0]))).equals(204)
      // No screen is told that they came or went.
      expect(await notedDivisions()).deep.equals([])

      const now = await everything()
      expect(now.size).equals(before.size)
      for (const [read, answer] of now) {
        expect(answer === before.get(read), `${read} is as it was`).equals(true)
        for (const secret of ['Rickey', 'Ozzie', only, more[1]])
          expect(answer.includes(secret), `${read}: ${secret}`).equals(false)
      }
      for (const [reader, user] of readers)
        for (const [method, path, body] of [
          ['GET', players(), undefined],
          ['POST', players(), { userId: only }],
          [
            'POST',
            players(),
            {
              name: { firstName: 'Rickey', lastName: 'Henderson' },
              operationId: 'not-theirs'
            }
          ],
          ['PATCH', players(), { add: [], remove: [only] }],
          ['DELETE', players(only), undefined],
          ['GET', `/users?forSeason=${spring}`, undefined]
        ] as const) {
          const refused = await call(method, path, body, user)
          expect(refused.status, `${reader} ${method} ${path}`).equals(
            user == null ? 401 : 403
          )
          expect(await refused.text()).not.includes('Rickey')
        }
      expect(await rows()).includes(only)
    })
  })

  describe('Game Rules and division pairs', function () {
    const pair = (
      a: string,
      b: string,
      homeRuns = 'lower'
    ): Record<string, unknown> => ({
      a,
      b,
      homeRuns,
      runLimit: { runs: 5 },
      exhibition: false
    })
    const storedPairs = async (seasonId: string): Promise<unknown> =>
      (
        await f.h.db
          .selectFrom('seasons')
          .select('division_pairs')
          .where('id', '=', seasonId)
          .executeTakeFirstOrThrow()
      ).division_pairs

    it('saves a season’s rules and pairs for its administrators, and serves every reader what it resolves to', async function () {
      const season = await makeSeason('Demo Rules', '2036-03-01', '2036-05-31')
      const a = await addDivision(season, 'Demo Rules A')
      const b = await addDivision(season, 'Demo Rules B')
      await f.h.db
        .updateTable('leagues')
        .set({ game_rules: JSON.stringify({ preset: 'ipride.C' }) })
        .where('id', '=', f.leagueA)
        .execute()
      try {
        // Rules or pairs that do not clean exactly are refused, naming
        // what, and the season keeps what it stored.
        for (const [body, refusal] of [
          [
            { gameRules: { overrides: { homeRunLimit: 3, unknown: true } } },
            'gameRules.overrides.unknown is not a switch'
          ],
          [
            { gameRules: { choices: { homeRuns: 'own' } } },
            'gameRules.choices is not a field here'
          ],
          [
            { divisionPairs: [{ ...pair(a, b), homeRuns: 'most' }] },
            'divisionPairs[0].homeRuns is not valid'
          ],
          [
            { name: 'Demo Renamed', divisionPairs: [pair(a, b), pair(b, a)] },
            'divisionPairs[1] joins divisions an earlier pair joins'
          ]
        ] as const) {
          const refused = await call('PUT', `/seasons/${season.id}`, body)
          expect(refused.status, JSON.stringify(body)).equals(400)
          expect(await message(refused)).equals(refusal)
        }
        expect(await storedPairs(season.id)).equals(null)
        expect((await read(season.id)).name).equals('Demo Rules')
        const saved = await call('PUT', `/seasons/${season.id}`, {
          gameRules: { overrides: { homeRunLimit: 3 } },
          divisionPairs: [pair(a, b)]
        })
        expect(saved.status).equals(200)
        const answer = await detail(saved)
        expect(answer.gameRules).deep.equals({
          overrides: { homeRunLimit: 3 }
        })
        expect(answer.divisionPairs).deep.equals([pair(a, b)])
        const back = await read(season.id)
        expect(back.gameRules).deep.equals({ overrides: { homeRunLimit: 3 } })
        expect(back.divisionPairs).deep.equals([pair(a, b)])
        expect(back.resolvedGameRules?.presetId).equals('ipride.C')
        expect(back.resolvedGameRules?.rules.homeRunLimit).equals(3)
        expect(back.resolvedGameRules?.source.homeRunLimit).deep.equals({
          level: 'season',
          kind: 'override'
        })
        expect(back.resolvedGameRules?.source.twoStrikeFoul).deep.equals({
          level: 'league',
          kind: 'preset'
        })
        // A reader gets the resolved rules and neither stored field.
        for (const user of [null, 104] as const) {
          const raw = (await (
            await call('GET', `/seasons/${season.id}`, undefined, user)
          ).json()) as Record<string, unknown>
          expect(Object.hasOwn(raw, 'gameRules'), String(user)).equals(false)
          expect(Object.hasOwn(raw, 'divisionPairs'), String(user)).equals(
            false
          )
          expect(
            asSeasonDetail(raw).resolvedGameRules?.rules.homeRunLimit
          ).equals(3)
        }
        // A division administrator alone may not.
        expect(
          await status('PUT', `/seasons/${season.id}`, { gameRules: null }, 104)
        ).equals(403)
        // Null clears both.
        const cleared = await detail(
          await call('PUT', `/seasons/${season.id}`, {
            gameRules: null,
            divisionPairs: null
          })
        )
        expect(cleared.gameRules).equals(null)
        expect(cleared.divisionPairs).equals(null)
        expect(await storedPairs(season.id)).equals(null)
      } finally {
        await f.h.db
          .updateTable('leagues')
          .set({ game_rules: null })
          .where('id', '=', f.leagueA)
          .execute()
      }
    })

    it('keeps only the pairs whose two divisions are in the season, and refuses none', async function () {
      const season = await makeSeason('Demo Pairs', '2037-03-01', '2037-05-31')
      const a = await addDivision(season, 'Demo Pairs A')
      const b = await addDivision(season, 'Demo Pairs B')
      const saved = await call('PUT', `/seasons/${season.id}`, {
        divisionPairs: [pair(a, b), pair(a, f.divisionA), pair(f.playoffs, b)]
      })
      expect(saved.status).equals(200)
      expect((await detail(saved)).divisionPairs).deep.equals([pair(a, b)])
      expect((await read(season.id)).divisionPairs).deep.equals([pair(a, b)])
      expect(await storedPairs(season.id)).deep.equals([pair(a, b)])
      // Pairs that leave nothing store none.
      expect(
        await status('PUT', `/seasons/${season.id}`, {
          divisionPairs: [pair(a, f.divisionA)]
        })
      ).equals(200)
      expect(await storedPairs(season.id)).equals(null)
      expect((await read(season.id)).divisionPairs).equals(null)
    })

    it('tells the unlocked games around now of its divisions when its rules or pairs change', async function () {
      const season = await makeSeason('Demo Told', '2036-03-01', '2036-05-31')
      const a = await addDivision(season, 'Demo Told A')
      const b = await addDivision(season, 'Demo Told B')
      const [home] = await addTeams(a, 1)
      const [away] = await addTeams(b, 1)
      const now = f.clock.now().getTime()
      const game = async (startAt: number, locked = false): Promise<string> => {
        const id = makeId('game')
        await f.h.db
          .insertInto('games')
          .values({
            id,
            home_team_id: home,
            away_team_id: away,
            division_id: a,
            start_at: new Date(startAt),
            ...(locked
              ? {
                  locked_rules: JSON.stringify({ presetId: 'baseball' }),
                  locked_at: new Date(now)
                }
              : {})
          })
          .execute()
        return id
      }
      const open = await game(now + 60 * 60 * 1000)
      await game(now - 60 * 60 * 1000, true)
      await game(now + 10 * DAY)
      await forgetHeard()
      const noted = async (): Promise<string[]> => {
        const mark = makeId('game')
        await sql`select pg_notify(${SCREEN_SCOPES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
          f.h.db
        )
        while (!heard.some(payload => payload.mark === mark))
          await new Promise(resolve => setTimeout(resolve, 10))
        const games = heard
          .map(payload => payload.gameId)
          .filter((id): id is string => typeof id === 'string')
        heard.length = 0
        return [...new Set(games)]
      }

      expect(
        await status('PUT', `/seasons/${season.id}`, {
          divisionPairs: [pair(a, b)]
        })
      ).equals(200)
      expect(await noted()).deep.equals([open])
      expect(
        await status('PUT', `/seasons/${season.id}`, {
          gameRules: { preset: 'ipride.C' }
        })
      ).equals(200)
      expect(await noted()).deep.equals([open])
      // The same rules and pairs again, or a new name, change no game.
      expect(
        await status('PUT', `/seasons/${season.id}`, {
          name: 'Demo Told Again',
          gameRules: { preset: 'ipride.C' },
          divisionPairs: [pair(a, b)]
        })
      ).equals(200)
      expect(await noted()).deep.equals([])
    })

    it('neither serves nor keeps a pair whose division has left the season', async function () {
      const season = await makeSeason('Demo Leave', '2038-03-01', '2038-05-31')
      const other = await makeSeason(
        'Demo Elsewhere',
        '2038-03-01',
        '2038-05-31'
      )
      const a = await addDivision(season, 'Demo Leave A')
      const b = await addDivision(season, 'Demo Leave B')
      const c = await addDivision(season, 'Demo Leave C')
      expect(
        await status('PUT', `/seasons/${season.id}`, {
          divisionPairs: [pair(a, b), pair(a, c, 'higher')]
        })
      ).equals(200)
      // B moves to another season of the league; the season it left stays.
      expect(
        await status('PUT', `/groups/division/${b}`, { seasonId: other.id })
      ).equals(200)
      const served = (await read(season.id)).divisionPairs
      expect(served).deep.equals([pair(a, c, 'higher')])
      // The admin writes back what was read: only A–C is stored.
      expect(
        await status('PUT', `/seasons/${season.id}`, {
          divisionPairs: served
        })
      ).equals(200)
      expect(await storedPairs(season.id)).deep.equals([pair(a, c, 'higher')])
      // C leaves the league, which clears its season.
      await f.h.db
        .updateTable('divisions')
        .set({ league_id: null })
        .where('id', '=', c)
        .execute()
      expect(await seasonOf(c)).equals(null)
      expect((await read(season.id)).divisionPairs).equals(null)
    })

    it('copies each division’s rules and the pairs of two copied divisions', async function () {
      const source = await makeSeason(
        'Demo Rules Source',
        '2039-03-01',
        '2039-05-31'
      )
      const majors = await addDivision(source, 'Demo Rules Majors', {
        game_rules: JSON.stringify({ preset: 'ipride.A' })
      })
      const minors = await addDivision(source, 'Demo Rules Minors')
      const target = await makeSeason(
        'Demo Rules Target',
        '2040-03-01',
        '2040-05-31'
      )
      const t1 = await addDivision(target, 'Demo Rules Kept 1')
      const t2 = await addDivision(target, 'Demo Rules Kept 2')
      // A pair whose division is not the source's (it left) is not carried.
      await f.h.db
        .updateTable('seasons')
        .set({
          division_pairs: JSON.stringify([
            pair(majors, minors, 'choose'),
            pair(majors, f.divisionA)
          ])
        })
        .where('id', '=', source.id)
        .execute()
      expect(
        await status('PUT', `/seasons/${target.id}`, {
          divisionPairs: [pair(t1, t2)]
        })
      ).equals(200)
      const copied = await call(
        'POST',
        `/seasons/${target.id}/copy-divisions`,
        { fromSeasonId: source.id }
      )
      expect(copied.status).equals(200)
      const answer = await detail(copied)
      const copyOf = (name: string): string =>
        answer.divisions.find(division => division.name === name)!.id
      const majorsCopy = copyOf('Demo Rules Majors')
      const minorsCopy = copyOf('Demo Rules Minors')
      expect(answer.divisionPairs).deep.equals([
        pair(t1, t2),
        pair(majorsCopy, minorsCopy, 'choose')
      ])
      const rules = await f.h.db
        .selectFrom('divisions')
        .select(['id', 'game_rules'])
        .where('id', 'in', [majorsCopy, minorsCopy])
        .execute()
      expect(rules.find(row => row.id === majorsCopy)?.game_rules).deep.equals({
        preset: 'ipride.A'
      })
      expect(rules.find(row => row.id === minorsCopy)?.game_rules).equals(null)
    })
  })
})
