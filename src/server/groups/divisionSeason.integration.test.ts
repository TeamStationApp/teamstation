import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { seasonRoutes } from '../routes/seasons'
import { supersedeDatedRequests } from '../seasons/dates'
import { SCREEN_SCOPES_CHANNEL } from '../socket/syncRevision'

/** A division's season and the dates that apply to it. */
interface Placed {
  seasonId: string | null
  datesOverridden: boolean
  startsOn: string
  endsOn: string
  timezone: string
  year: number
}

const FALL = 'szn_fall2028'
const SPRING = 'szn_spring2027'
const PLAYOFFS = 'szn_playoffs2027'
const TOURNAMENT = 'szn_tournament2027'

/**
 * League A's divisions are made in no season, as every league division is;
 * here its administrators have put Demo Regular in Spring 2027 and Demo
 * Playoffs in a season holding it alone and named as it is, both on the
 * divisions' own dates, and League B's Demo Tournament in a season of B's.
 */
describe("a division's season and its dates", function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
    })
    for (const [id, leagueId, name, divisionId] of [
      [SPRING, f.leagueA, 'Spring 2027', f.divisionA],
      [PLAYOFFS, f.leagueA, 'Demo Playoffs', f.playoffs],
      [TOURNAMENT, f.leagueB, 'Tournament 2027', f.divisionB]
    ]) {
      await f.h.db
        .insertInto('seasons')
        .values({
          id,
          league_id: leagueId,
          name,
          starts_on: '2027-03-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        })
        .execute()
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: id })
        .where('id', '=', divisionId)
        .execute()
    }
    // A second season of League A, later and elsewhere.
    await f.h.db
      .insertInto('seasons')
      .values({
        id: FALL,
        league_id: f.leagueA,
        name: 'Fall 2028',
        starts_on: '2028-09-01',
        ends_on: '2028-11-30',
        timezone: 'America/Los_Angeles'
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  const placed = async (divisionId: string): Promise<Placed> =>
    await f.h.db
      .selectFrom('divisions')
      .select(eb => [
        'season_id as seasonId',
        'dates_overridden as datesOverridden',
        eb
          .fn<string>('to_char', ['starts_on', eb.val('YYYY-MM-DD')])
          .as('startsOn'),
        eb
          .fn<string>('to_char', ['ends_on', eb.val('YYYY-MM-DD')])
          .as('endsOn'),
        'timezone',
        'year'
      ])
      .where('id', '=', divisionId)
      .executeTakeFirstOrThrow()
  const put = async (
    divisionId: string,
    body: Record<string, unknown>,
    user = 101
  ): Promise<Response> =>
    await f.h.request('PUT', `/groups/division/${divisionId}`, body, user)
  const status = async (id: string): Promise<string> =>
    (
      await f.h.db
        .selectFrom('group_requests')
        .select('status')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).status
  /**
   * A team asked into the division, and a team asked under it as a parent:
   * both terms carry its dates, so both are superseded when they change.
   */
  const pendingRequests = async (divisionId: string): Promise<string[]> => {
    const ids: string[] = []
    for (const body of [
      {
        kind: 'participation',
        teamId: f.teamB,
        divisionId,
        sender: { kind: 'division', id: divisionId }
      },
      {
        kind: 'parent',
        sender: { kind: 'division', id: divisionId },
        actions: [
          {
            operation: 'attach',
            child: { kind: 'team', id: f.standaloneTeam },
            parent: { kind: 'division', id: divisionId }
          }
        ]
      }
    ]) {
      const response = await f.h.request(
        'POST',
        '/relationship-requests',
        { ...body, idempotencyKey: `dated-${makeId('audit')}` },
        101
      )
      expect(response.status).equals(201)
      ids.push(((await response.json()) as { id: string }).id)
    }
    for (const id of ids) expect(await status(id)).equals('pending')
    return ids
  }
  const activeIn = async (
    teamId: string,
    divisionId: string
  ): Promise<void> => {
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: teamId, division_id: divisionId, active: true })
      .execute()
  }

  it('moves a division into another season of its league, which gives it its dates, and leaves the old season empty', async () => {
    const before = await placed(f.playoffs)
    expect(before).deep.include({
      datesOverridden: false,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC'
    })
    const requests = await pendingRequests(f.playoffs)
    const regular = await pendingRequests(f.divisionA)
    const moved = await put(f.playoffs, { seasonId: FALL })
    expect(moved.status).equals(200)
    expect(await moved.json()).deep.include({
      id: f.playoffs,
      season: { id: FALL, name: 'Fall 2028' },
      datesOverridden: false,
      startsOn: '2028-09-01',
      endsOn: '2028-11-30',
      timezone: 'America/Los_Angeles'
    })
    expect(await placed(f.playoffs)).deep.equals({
      seasonId: FALL,
      datesOverridden: false,
      startsOn: '2028-09-01',
      endsOn: '2028-11-30',
      timezone: 'America/Los_Angeles',
      year: 2028
    })
    // Its old season stays, with nothing in it, until somebody deletes it.
    expect(
      await f.h.db
        .selectFrom('seasons')
        .leftJoin('divisions', 'divisions.season_id', 'seasons.id')
        .select(['seasons.name', 'divisions.id as divisionId'])
        .where('seasons.id', '=', before.seasonId!)
        .execute()
    ).deep.equals([{ name: 'Demo Playoffs', divisionId: null }])
    // What was asked on its old dates no longer stands; its neighbor's does.
    for (const id of requests) expect(await status(id)).equals('superseded')
    for (const id of regular) expect(await status(id)).equals('pending')
    // Moving it to the season it is in changes nothing.
    expect((await put(f.playoffs, { seasonId: FALL })).status).equals(200)
    expect((await placed(f.playoffs)).seasonId).equals(FALL)
  })

  it('renames a division and never its season, even one that holds it alone and shares its name', async () => {
    const seasonName = async (seasonId: string): Promise<string> =>
      (
        await f.h.db
          .selectFrom('seasons')
          .select('name')
          .where('id', '=', seasonId)
          .executeTakeFirstOrThrow()
      ).name
    expect(await seasonName(PLAYOFFS)).equals('Demo Playoffs')
    const renamed = await put(f.playoffs, { name: 'Demo Finals' })
    expect(renamed.status).equals(200)
    expect(await renamed.json()).deep.include({
      name: 'Demo Finals',
      season: { id: PLAYOFFS, name: 'Demo Playoffs' }
    })
    expect(await seasonName(PLAYOFFS)).equals('Demo Playoffs')
    expect((await put(f.divisionA, { name: 'Demo Majors' })).status).equals(200)
    expect(await seasonName(SPRING)).equals('Spring 2027')
  })

  it('moves an overridden division with its own dates, its override and its pending requests', async () => {
    expect(
      (
        await put(f.playoffs, {
          startsOn: '2027-04-01',
          endsOn: '2027-06-30'
        })
      ).status
    ).equals(200)
    const requests = await pendingRequests(f.playoffs)
    const moved = await put(f.playoffs, { seasonId: FALL })
    expect(moved.status).equals(200)
    expect(await moved.json()).deep.include({
      season: { id: FALL, name: 'Fall 2028' },
      datesOverridden: true,
      startsOn: '2027-04-01',
      endsOn: '2027-06-30',
      timezone: 'UTC'
    })
    for (const id of requests) expect(await status(id)).equals('pending')
    // Using the season's dates then takes the new season's.
    const dropped = await put(f.playoffs, { datesOverridden: false })
    expect(dropped.status).equals(200)
    expect(await dropped.json()).deep.include({
      datesOverridden: false,
      startsOn: '2028-09-01',
      endsOn: '2028-11-30',
      timezone: 'America/Los_Angeles'
    })
    for (const id of requests) expect(await status(id)).equals('superseded')
  })

  it('refuses a move that would put a team in two divisions of one season, and changes nothing', async () => {
    // Demo Regular manages Demo Hawks, so they play there already.
    await activeIn(f.teamA, f.playoffs)
    const regular = (await placed(f.divisionA)).seasonId!
    const before = await placed(f.playoffs)
    const requests = await pendingRequests(f.playoffs)
    const refused = await put(f.playoffs, {
      seasonId: regular,
      name: 'Renamed'
    })
    expect(refused.status).equals(409)
    // The team and the division it already plays in, by name.
    expect(await refused.json()).property(
      'message',
      'Demo Hawks already plays in Demo Regular this season'
    )
    expect(await placed(f.playoffs)).deep.equals(before)
    expect(
      (
        await f.h.db
          .selectFrom('divisions')
          .select('name')
          .where('id', '=', f.playoffs)
          .executeTakeFirstOrThrow()
      ).name
    ).equals('Demo Playoffs')
    for (const id of requests) expect(await status(id)).equals('pending')
    // A team that has left the other division no longer stands in the way.
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .where('division_id', '=', f.divisionA)
      .execute()
    expect((await put(f.playoffs, { seasonId: regular })).status).equals(200)
    expect((await placed(f.playoffs)).seasonId).equals(regular)
  })

  it("refuses another league's season, an unknown one, a league-less division and a division's own administrator", async () => {
    const other = (await placed(f.divisionB)).seasonId!
    const before = await placed(f.divisionA)
    const elsewhere = await put(f.divisionA, { seasonId: other })
    expect(elsewhere.status).equals(409)
    expect(await elsewhere.json()).property(
      'message',
      'That season belongs to another league'
    )
    for (const [body, message] of [
      [{ seasonId: 'sea_x' }, 'Choose a season of this league'],
      [{ seasonId: 7 }, 'Choose a season of this league'],
      [{ seasonId: 'szn_missing' }, 'Choose a season of this league']
    ] as const) {
      const refused = await put(f.divisionA, body)
      expect(refused.status).equals(400)
      expect(await refused.json()).property('message', message)
    }
    expect(await placed(f.divisionA)).deep.equals(before)

    const leagueless = await put(f.standaloneDivision, { seasonId: FALL }, 103)
    expect(leagueless.status).equals(400)
    expect(await leagueless.json()).property(
      'message',
      'Add this division to a league first'
    )
    expect((await placed(f.standaloneDivision)).seasonId).equals(null)

    const notDivision = await f.h.request(
      'PUT',
      `/groups/league/${f.leagueA}`,
      { seasonId: FALL },
      101
    )
    expect(notDivision.status).equals(400)
    expect(await notDivision.json()).property(
      'message',
      'Only a division belongs to a season'
    )

    // An administrator of the division alone arranges its dates, not where
    // it sits among the league's seasons.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(104),
        scope_type: 'division',
        scope_id: f.playoffs,
        role: 'admin',
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    const own = await placed(f.playoffs)
    expect((await put(f.playoffs, { seasonId: FALL }, 104)).status).equals(403)
    expect(await placed(f.playoffs)).deep.equals(own)
    expect(
      (await put(f.playoffs, { startsOn: '2027-03-02' }, 104)).status
    ).equals(200)
  })

  it("sets a season division's override with its dates, drops it, and supersedes only what its dates changed", async () => {
    const requests = await pendingRequests(f.divisionA)
    // The same dates are its own from now on, but nothing agreed changes.
    const same = await put(f.divisionA, {
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC'
    })
    expect(same.status).equals(200)
    expect(await same.json()).deep.include({ datesOverridden: true })
    for (const id of requests) expect(await status(id)).equals('pending')
    // Dropping the override takes the same dates back.
    expect((await put(f.divisionA, { datesOverridden: false })).status).equals(
      200
    )
    expect((await placed(f.divisionA)).datesOverridden).equals(false)
    for (const id of requests) expect(await status(id)).equals('pending')

    const changed = await put(f.divisionA, { endsOn: '2027-06-30' })
    expect(changed.status).equals(200)
    expect(await changed.json()).deep.include({
      datesOverridden: true,
      startsOn: '2027-03-01',
      endsOn: '2027-06-30'
    })
    for (const id of requests) expect(await status(id)).equals('superseded')
    // The season's own dates are where they were.
    const season = await f.h.db
      .selectFrom('seasons')
      .select(eb =>
        eb.fn<string>('to_char', ['ends_on', eb.val('YYYY-MM-DD')]).as('endsOn')
      )
      .where('id', '=', (await placed(f.divisionA)).seasonId!)
      .executeTakeFirstOrThrow()
    expect(season.endsOn).equals('2027-05-31')

    const again = await pendingRequests(f.divisionA)
    const dropped = await put(f.divisionA, { datesOverridden: false })
    expect(dropped.status).equals(200)
    expect(await dropped.json()).deep.include({
      datesOverridden: false,
      endsOn: '2027-05-31'
    })
    for (const id of again) expect(await status(id)).equals('superseded')
  })

  it('refuses an override with nothing to override with, or with the season’s dates asked for too', async () => {
    const before = await placed(f.divisionA)
    for (const [body, message] of [
      [{ datesOverridden: true }, 'Choose the dates to override with'],
      [{ datesOverridden: 'yes' }, 'Choose the dates to override with'],
      [
        { datesOverridden: false, endsOn: '2027-06-30' },
        "Choose the season's dates or dates of its own"
      ]
    ] as const) {
      const refused = await put(f.divisionA, body)
      expect(refused.status).equals(400)
      expect(await refused.json()).property('message', message)
    }
    expect(await placed(f.divisionA)).deep.equals(before)
    // True with dates is what the dates say anyway.
    expect(
      (
        await put(f.divisionA, {
          datesOverridden: true,
          startsOn: '2027-04-01'
        })
      ).status
    ).equals(200)
    expect(await placed(f.divisionA)).deep.include({
      datesOverridden: true,
      startsOn: '2027-04-01'
    })
  })

  it('supersedes the dated requests of each division named once, and of none when none is named', async () => {
    const requests = await pendingRequests(f.divisionA)
    await supersedeDatedRequests(f.h.db, [], new Date())
    for (const id of requests) expect(await status(id)).equals('pending')
    const at = new Date('2027-02-03T04:05:06.000Z')
    await supersedeDatedRequests(f.h.db, [f.divisionA, f.divisionA], at)
    for (const id of requests) {
      const request = await f.h.db
        .selectFrom('group_requests')
        .select(['status', 'resolved_at'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      expect(request.status).equals('superseded')
      expect(request.resolved_at?.toISOString()).equals(at.toISOString())
    }
  })

  it('edits a league-less division’s dates as its own, with no season to follow', async () => {
    const response = await put(
      f.standaloneDivision,
      { startsOn: '2027-04-01', datesOverridden: false },
      103
    )
    expect(response.status).equals(400)
    const edited = await put(
      f.standaloneDivision,
      { startsOn: '2027-04-01', timezone: 'America/New_York' },
      103
    )
    expect(edited.status).equals(200)
    expect(await edited.json()).deep.include({
      season: null,
      datesOverridden: false,
      startsOn: '2027-04-01',
      timezone: 'America/New_York'
    })
    expect(
      (await put(f.standaloneDivision, { datesOverridden: false }, 103)).status
    ).equals(200)
    expect(await placed(f.standaloneDivision)).deep.equals({
      seasonId: null,
      datesOverridden: false,
      startsOn: '2027-04-01',
      endsOn: '2027-05-31',
      timezone: 'America/New_York',
      year: 2027
    })
  })

  it('takes a division out of its season for its league’s administrator, keeping the season’s dates as its own', async () => {
    // The season's dates differ from the division's first dates.
    const edited = await f.h.request(
      'PUT',
      `/seasons/${SPRING}`,
      {
        startsOn: '2027-02-15',
        endsOn: '2027-06-15',
        timezone: 'America/Chicago'
      },
      101
    )
    expect(edited.status).equals(200)
    const inSeason = {
      startsOn: '2027-02-15',
      endsOn: '2027-06-15',
      timezone: 'America/Chicago',
      year: 2027
    }
    expect(await placed(f.divisionA)).deep.equals({
      seasonId: SPRING,
      datesOverridden: false,
      ...inSeason
    })
    const requests = await pendingRequests(f.divisionA)
    const removed = await put(f.divisionA, { seasonId: null })
    expect(removed.status).equals(200)
    expect(await removed.json()).deep.include({
      id: f.divisionA,
      leagueId: f.leagueA,
      season: null,
      datesOverridden: false,
      startsOn: '2027-02-15',
      endsOn: '2027-06-15',
      timezone: 'America/Chicago'
    })
    // Its dates, the season's until now, stay as its own, so nothing agreed
    // on them changes.
    expect(await placed(f.divisionA)).deep.equals({
      seasonId: null,
      datesOverridden: false,
      ...inSeason
    })
    for (const id of requests) expect(await status(id)).equals('pending')
    // A later edit of the season's dates leaves it.
    expect(
      (
        await f.h.request(
          'PUT',
          `/seasons/${SPRING}`,
          { startsOn: '2027-01-10', endsOn: '2027-07-31', timezone: 'UTC' },
          101
        )
      ).status
    ).equals(200)
    expect(await placed(f.divisionA)).deep.equals({
      seasonId: null,
      datesOverridden: false,
      ...inSeason
    })
    // The season stays, holding nothing.
    expect(
      await f.h.db
        .selectFrom('divisions')
        .select('id')
        .where('season_id', '=', SPRING)
        .execute()
    ).deep.equals([])
    // In no season, it answers 200 and nothing changes.
    const again = await put(f.divisionA, { seasonId: null })
    expect(again.status).equals(200)
    expect(await again.json()).deep.include({ season: null })
    expect(await placed(f.divisionA)).deep.equals({
      seasonId: null,
      datesOverridden: false,
      ...inSeason
    })
    // And its dates edited now are simply its own, with no override.
    expect((await put(f.divisionA, { endsOn: '2027-06-20' })).status).equals(
      200
    )
    expect(await placed(f.divisionA)).deep.include({
      seasonId: null,
      datesOverridden: false,
      endsOn: '2027-06-20'
    })
  })

  it('takes an overridden division out with its own dates, the override gone', async () => {
    expect(
      (await put(f.playoffs, { startsOn: '2027-04-01', endsOn: '2027-06-30' }))
        .status
    ).equals(200)
    expect(await placed(f.playoffs)).deep.include({
      seasonId: PLAYOFFS,
      datesOverridden: true
    })
    const removed = await put(f.playoffs, { seasonId: null })
    expect(removed.status).equals(200)
    expect(await placed(f.playoffs)).deep.equals({
      seasonId: null,
      datesOverridden: false,
      startsOn: '2027-04-01',
      endsOn: '2027-06-30',
      timezone: 'UTC',
      year: 2027
    })
  })

  it('refuses taking a division out of its season to its own administrator, and a season on a team or a league', async () => {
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
    const before = await placed(f.divisionA)
    expect((await put(f.divisionA, { seasonId: null }, 104)).status).equals(403)
    expect(await placed(f.divisionA)).deep.equals(before)
    for (const ref of [`team/${f.teamA}`, `league/${f.leagueA}`]) {
      const refused = await f.h.request(
        'PUT',
        `/groups/${ref}`,
        { seasonId: null },
        101
      )
      expect(refused.status, ref).equals(400)
      expect(await refused.json()).property(
        'message',
        'Only a division belongs to a season'
      )
    }
  })

  it('notes the division when it leaves its season, so its screens, its old Season screen and its League page hear of it', async () => {
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    const listener = new Client({
      connectionString: testDatabaseUrlOf(rows[0].name)
    })
    const heard: Array<Record<string, unknown>> = []
    await listener.connect()
    try {
      listener.on('notification', notice => {
        if (notice.payload != null)
          heard.push(JSON.parse(notice.payload) as Record<string, unknown>)
      })
      await listener.query(`listen ${SCREEN_SCOPES_CHANNEL}`)
      expect((await put(f.divisionA, { seasonId: null })).status).equals(200)
      const mark = makeId('game')
      await sql`select pg_notify(${SCREEN_SCOPES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
        f.h.db
      )
      while (!heard.some(payload => payload.mark === mark))
        await new Promise(resolve => setTimeout(resolve, 10))
      // One of the division itself, not of its games: its open pages read it.
      expect(heard).deep.include({ divisionId: f.divisionA })
    } finally {
      await listener.end()
    }
  })
})
