import { mock } from 'node:test'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { umpireLevelHint, umpireLevelName } from '../../common/umpires'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import {
  fixtureCounts,
  fixturePositions,
  seedUmpireTypes
} from '../../test/umpireTypes'
import * as access from '../access'
import { atomic } from '../db/atomic'
import { umpireRoutes } from '../routes/umpires'
import { reorderDivisions } from '../seasons/order'
import { grant, people, requirements } from './admin'

describe('umpire levels, needs and certification', function () {
  this.timeout(60000)
  let f: GroupFixture
  let major: string
  let minor: string
  const person = userIdOfGumbo(101)
  const request = async (
    method: string,
    suffix: string,
    body?: unknown
  ): Promise<Response> =>
    await f.h.request(method, `/leagues/${f.leagueA}/${suffix}`, body, 101)
  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', umpireRoutes(db))
    })
    await seedUmpireTypes(f.h.db, f.leagueA)
  })
  before(async () => {
    await f.h.db
      .insertInto('league_members')
      .values({
        id: 'lmb_umpire_admin',
        league_id: f.leagueA,
        user_id: person,
        role: 'member',
        source: 'manual'
      })
      .execute()
  })
  after(async () => {
    await f?.h.close()
  })
  it('cycles hints and validates names without changing capitalization', () => {
    expect(umpireLevelHint([])).equals('majors')
    expect(umpireLevelHint(['MAJORS'])).equals('minors')
    expect(umpireLevelHint(['majors', 'minors', 'aa'])).equals('AAA')
    expect(umpireLevelHint(['custom'])).equals('majors')
    expect(
      umpireLevelHint([
        'majors',
        'minors',
        'aa',
        'aaa',
        'intermediate',
        'juniors',
        'high school',
        'college'
      ])
    ).equals('Level name')
    for (const name of ['', ' ', null, 'x'.repeat(101)])
      expect(() => umpireLevelName(name, [])).throws()
    expect(() => umpireLevelName('MAJORS', ['majors'])).throws()
    expect(umpireLevelName('  Juniors ', [])).equals('Juniors')
    expect(fixturePositions(false, 0).map(p => p.slot)).deep.equals([])
    expect(fixturePositions(true, 2).map(p => p.slot)).deep.equals([
      'uty_plate:1',
      'uty_field:1',
      'uty_field:2'
    ])
  })
  it('adds unique levels, lists upcoming divisions, and refuses cross-league or malformed needs', async () => {
    major = (
      await (await request('POST', 'umpire-levels', { name: 'majors' })).json()
    ).id
    minor = (
      await (await request('POST', 'umpire-levels', { name: 'minors' })).json()
    ).id
    expect(
      (await request('POST', 'umpire-levels', { name: 'MAJORS' })).status
    ).equals(400)
    expect(
      (await request('POST', 'umpire-levels', { name: ' ' })).status
    ).equals(400)
    expect(
      (await (await request('GET', 'umpire-levels')).json()).levels
    ).length(2)
    expect(
      (
        await (await request('GET', 'umpire-requirements')).json()
      ).divisions.some(
        (s: any) => s.id === f.divisionA && s.requirement == null
      )
    ).equals(true)
    for (const body of [
      {},
      {
        divisionIds: [f.divisionB],
        levelId: major,
        types: fixtureCounts(true, 1)
      },
      {
        divisionIds: [f.divisionA],
        levelId: major,
        types: fixtureCounts(true, 7)
      }
    ])
      expect((await request('PUT', 'umpire-requirements', body)).status).equals(
        400
      )
    expect(
      (
        await request('PUT', 'umpire-requirements', {
          divisionIds: [f.divisionA],
          levelId: 'missing',
          types: fixtureCounts(true, 1)
        })
      ).status
    ).equals(404)
    expect(
      (
        await request('PUT', 'umpire-requirements', {
          divisionIds: [f.divisionA],
          levelId: major,
          types: fixtureCounts(true, 2)
        })
      ).status
    ).equals(200)
    const usage = (await (await request('GET', 'umpire-levels')).json()).levels
    expect(usage.find((l: any) => l.id === major).inUse).equals(true)
    expect(usage.find((l: any) => l.id === minor).inUse).equals(false)
    const rows = (await (await request('GET', 'umpire-requirements')).json())
      .divisions
    // Each division carries its league, whose colour and picture its tile takes.
    for (const division of rows) {
      expect(division.leagueId).equals(f.leagueA)
      expect(division.leaguePictureUrl).equals(null)
    }
    expect(rows.find((s: any) => s.id === f.divisionA).requirement).deep.equals(
      {
        levelId: major,
        levelName: 'majors',
        types: fixtureCounts(true, 2)
      }
    )
  })
  it("signs each division's league picture, for a division with none of its own", async () => {
    await f.h.db
      .updateTable('leagues')
      .set({ logo_path: 'fixtures/league-a' })
      .where('id', '=', f.leagueA)
      .execute()
    try {
      const divisions = await requirements(f.h.db, f.leagueA, Date.now(), {
        mediaRoot: '/tmp',
        ffmpegPath: 'ffmpeg',
        mediaSecret: 'secret',
        publicUrl: 'http://127.0.0.1',
        space: {
          endpoint: 'https://media.example.test',
          region: 'test',
          bucket: 'synthetic-images',
          accessKeyId: '00000000000000000000',
          secretAccessKey: '0000000000000000000000000000000000000000',
          pathStyle: true
        }
      })
      expect(divisions.length).greaterThan(0)
      for (const division of divisions) {
        expect(division.leagueId).equals(f.leagueA)
        const picture = new URL(String(division.leaguePictureUrl))
        expect(picture.hostname).equals('media.example.test')
        expect(picture.pathname.endsWith('/fixtures/league-a-96.png')).equals(
          true
        )
      }
      // Without media to sign with, nothing is signed.
      expect(
        (await requirements(f.h.db, f.leagueA, Date.now())).every(
          division => division.leaguePictureUrl == null
        )
      ).equals(true)
    } finally {
      await f.h.db
        .updateTable('leagues')
        .set({ logo_path: null })
        .where('id', '=', f.leagueA)
        .execute()
    }
  })

  it('searches affiliations, grants canonical people, and preserves certifications on revoke', async () => {
    expect(
      (await (await request('GET', 'umpire-candidates?q=')).json()).people
    ).deep.equals([])
    const candidates = (
      await (await request('GET', 'umpire-candidates?q=Babe')).json()
    ).people
    expect(candidates.some((p: any) => p.id === person)).equals(true)
    // No tile label beside the name: the tile's colour is the id's.
    expect(candidates.find((p: any) => p.id === person)).not.have.property(
      'publicName'
    )
    expect(
      (await request('POST', 'umpires', { userId: person })).status
    ).equals(200)
    expect(
      (await request('POST', 'umpires', { userId: person })).status
    ).equals(200)
    expect(
      (await request('POST', 'umpires', { userId: 'missing' })).status
    ).equals(404)
    expect((await request('POST', 'umpires', {})).status).equals(400)
    expect(
      (
        await request('PUT', `umpires/${person}/certifications`, {
          levelId: major,
          typeId: 'uty_plate',
          enabled: true
        })
      ).status
    ).equals(200)
    expect(
      (await request('PUT', `umpires/${person}/certifications`, {})).status
    ).equals(400)
    expect(
      (await (await request('GET', 'umpires')).json()).people[0].certifications
    ).deep.equals([{ levelId: major, typeId: 'uty_plate', enabled: true }])
    expect(
      (await (await request('GET', 'umpire-candidates?q=Babe')).json()).people
    ).deep.equals([])
    expect((await request('DELETE', `umpires/${person}`)).status).equals(200)
    expect(
      await f.h.db
        .selectFrom('umpire_certifications')
        .selectAll()
        .where('user_id', '=', person)
        .execute()
    ).length(1)
    expect(
      (
        await request('PUT', `umpires/${person}/certifications`, {
          levelId: major,
          typeId: 'uty_plate',
          enabled: true
        })
      ).status
    ).equals(400)
    expect(
      (await request('POST', 'umpires', { userId: person })).status
    ).equals(200)
    expect(
      (await (await request('GET', 'umpires')).json()).people[0]
        .certifications[0].enabled
    ).equals(true)
  })
  it('loads candidate identities in a bounded number of queries', async () => {
    let queries = 0
    const db = f.h.db.withPlugin({
      transformQuery({ node }) {
        queries += 1
        return node
      },
      async transformResult({ result }) {
        return result
      }
    })
    await people(db, f.leagueA, 'Babe')
    expect(queries).lessThan(12)
  })
  it('shrinks only obsolete slots, preserves slots on level change, and clears used levels', async () => {
    await f.h.db
      .insertInto('games')
      .values({
        id: 'gam_needs',
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionA,
        start_at: new Date()
      })
      .execute()
    await f.h.db
      .insertInto('umpire_assignments')
      .values(
        ['uty_plate:1', 'uty_field:1', 'uty_field:2'].map((slot, i) => ({
          game_id: 'gam_needs',
          slot,
          user_id: userIdOfGumbo(101 + i),
          assigned_by: person,
          credit_team_id: f.teamA
        }))
      )
      .execute()
    await request('PUT', 'umpire-requirements', {
      divisionIds: [f.divisionA],
      levelId: minor,
      types: fixtureCounts(false, 1)
    })
    expect(
      (
        await f.h.db.selectFrom('umpire_assignments').select('slot').execute()
      ).map(r => r.slot)
    ).deep.equals(['uty_field:1'])
    await request('DELETE', `umpire-levels/${major}`)
    expect(
      await f.h.db.selectFrom('umpire_certifications').selectAll().execute()
    ).length(0)
    await request('DELETE', `umpire-levels/${minor}`)
    expect(
      await f.h.db.selectFrom('umpire_assignments').selectAll().execute()
    ).length(0)
    expect(
      await f.h.db
        .selectFrom('division_umpire_requirements')
        .selectAll()
        .execute()
    ).length(0)
    expect((await request('DELETE', `umpire-levels/${minor}`)).status).equals(
      404
    )
  })
  it('finds a candidate by a surname only where the administrator reads it', async () => {
    const member = userIdOfGumbo(131)
    const relative = userIdOfGumbo(132)
    for (const [id, name] of [
      [131, 'Hank Aaron'],
      [132, 'Eddie Mathews']
    ] as const)
      await insertFixtureUsers(f.h.db, {
        id,
        legacyId: `usr_umpire_search_${id}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1]
      })
    const added = [makeId('leagueMember'), makeId('userLink')]
    await f.h.db
      .insertInto('league_members')
      .values({
        id: added[0],
        league_id: f.leagueA,
        user_id: member,
        role: 'member',
        source: 'manual'
      })
      .execute()
    // A relative of a member is in the pool, and on no list of the league's.
    await f.h.db
      .insertInto('user_links')
      .values({
        id: added[1],
        user_id: member,
        related_user_id: relative,
        kind: 'family'
      })
      .execute()
    try {
      const found = async (q: string): Promise<Array<[string, string]>> =>
        (
          (await (await request('GET', `umpire-candidates?q=${q}`)).json())
            .people as Array<{ id: string; name: string }>
        ).map(p => [p.id, p.name])
      expect(await found('Mathews')).deep.equals([])
      expect(await found('Eddie')).deep.equals([[relative, 'Eddie M']])
      expect(await found('Aaron')).deep.equals([[member, 'Hank Aaron']])
      // Who reads in full (`mayViewFullNames`, behind `fullNamesFor`) is
      // asked first by the search, only of the rows it matched by label or
      // stored name, never of the league's whole pool; the lines then ask
      // only of the family they name.
      let asked: string[][] = []
      const original = access.mayViewFullNames
      const spy = mock.method(
        access,
        'mayViewFullNames',
        async (...args: Parameters<typeof original>) => {
          asked.push([...args[2]])
          return await original(...args)
        }
      )
      try {
        for (const [q, rows] of [
          ['Aaron', [member]],
          ['Mathews', [relative]],
          ['Eddie', [relative]]
        ] as const) {
          asked = []
          await found(q)
          expect(asked[0], q).deep.equals(rows)
          expect(asked.flat(), q).not.includes(person)
        }
      } finally {
        spy.mock.restore()
      }
    } finally {
      await f.h.db.deleteFrom('user_links').where('id', '=', added[1]).execute()
      await f.h.db
        .deleteFrom('league_members')
        .where('id', '=', added[0])
        .execute()
    }
  })

  it('finds whoever holds a role on the league, its divisions or its teams, but not their relatives through them', async () => {
    const holders = [
      [141, 'Lena Leaguer', 'league', f.leagueA, 'admin'],
      [142, 'Sal Divisioner', 'division', f.divisionA, 'scorekeeper'],
      [143, 'Tom Teamer', 'team', f.teamA, 'coach']
    ] as const
    const relative = userIdOfGumbo(144)
    const stranger = userIdOfGumbo(145)
    for (const [id, name] of [
      ...holders.map(([id, name]) => [id, name] as const),
      [144, 'Rita Relative'],
      [145, 'Stan Stranger']
    ] as const)
      await insertFixtureUsers(f.h.db, {
        id,
        legacyId: `usr_umpire_role_${id}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1]
      })
    const roles = holders.map(() => makeId('scopeRole'))
    const link = makeId('userLink')
    await f.h.db
      .insertInto('scope_roles')
      .values(
        holders.map(([id, , scopeType, scopeId, role], i) => ({
          id: roles[i],
          user_id: userIdOfGumbo(id),
          scope_type: scopeType,
          scope_id: scopeId,
          role,
          granted_by: person,
          granted_at: new Date()
        }))
      )
      .execute()
    await f.h.db
      .insertInto('user_links')
      .values({
        id: link,
        user_id: userIdOfGumbo(141),
        related_user_id: relative,
        kind: 'family'
      })
      .execute()
    try {
      const found = async (q: string): Promise<string[]> =>
        (await people(f.h.db, f.leagueA, q)).map(p => p.id)
      // By the first name: the reader may not read the whole one.
      for (const [id, name] of holders)
        expect(await found(name.split(' ')[0]), name).deep.equals([
          userIdOfGumbo(id)
        ])
      expect(await found('Rita')).deep.equals([])
      expect(await found('Stan')).deep.equals([])
      expect(stranger).not.equals(relative)
      // The league administrator grants themselves.
      await f.h.db.transaction().execute(async trx => {
        await grant(trx, f.leagueA, userIdOfGumbo(141), userIdOfGumbo(141))
      })
      expect(
        await f.h.db
          .selectFrom('league_umpires')
          .select('user_id')
          .where('league_id', '=', f.leagueA)
          .where('user_id', '=', userIdOfGumbo(141))
          .execute()
      ).length(1)
    } finally {
      await f.h.db
        .deleteFrom('league_umpires')
        .where('user_id', '=', userIdOfGumbo(141))
        .execute()
      await f.h.db.deleteFrom('user_links').where('id', '=', link).execute()
      await f.h.db.deleteFrom('scope_roles').where('id', 'in', roles).execute()
    }
  })

  it('lines each person up with the league teams and family the administrator may see', async () => {
    const child = userIdOfGumbo(106)
    const parent = userIdOfGumbo(103)
    const added = [
      makeId('membership'),
      makeId('membership'),
      makeId('userLink')
    ]
    await f.h.db
      .insertInto('memberships')
      .values([
        {
          id: added[0],
          team_id: f.teamA,
          user_id: child,
          role: 'member',
          is_player: true
        },
        {
          id: added[1],
          team_id: f.teamB,
          user_id: child,
          role: 'member',
          is_player: true
        }
      ])
      .execute()
    await f.h.db
      .insertInto('user_links')
      .values({
        id: added[2],
        user_id: parent,
        related_user_id: child,
        kind: 'guardian'
      })
      .execute()
    try {
      const lineOf = async (q: string): Promise<unknown> =>
        (
          (await (await request('GET', `umpire-candidates?q=${q}`)).json())
            .people as Array<{ affiliations: string }>
        ).map(p => p.affiliations)
      // The league's administrator manages Tim's team and so reads him and
      // his guardian in full; Demo Eagles is another league's team.
      expect(await lineOf('Mike')).deep.equals([
        'Guardian of Tim Raines · Demo Hawks'
      ])
      expect(await lineOf('Tim')).deep.equals([
        'Guardians: Mike Trout · Demo Hawks'
      ])
      // Read with nobody's scopes, as the save and the schedule read it,
      // nothing private is listed.
      expect(
        (await people(f.h.db, f.leagueA, 'Mike')).map(p => p.affiliations)
      ).deep.equals([''])
    } finally {
      await f.h.db.deleteFrom('user_links').where('id', '=', added[2]).execute()
      await f.h.db
        .deleteFrom('memberships')
        .where('id', 'in', added.slice(0, 2))
        .execute()
    }
  })
  it('orders the divisions by the league’s priority, which administrators save', async () => {
    const ended = 'sea_admin_priority_ended'
    const later = 'sea_admin_priority_later'
    const listed = async (): Promise<Array<[string, number | null]>> =>
      (
        (await (await request('GET', 'umpire-requirements')).json()) as {
          divisions: Array<{ id: string; priority: number | null }>
        }
      ).divisions.map(s => [s.id, s.priority])
    const save = async (divisionIds: unknown, as = 101): Promise<Response> =>
      await f.h.request(
        'PUT',
        `/leagues/${f.leagueA}/umpire-division-priority`,
        { divisionIds },
        as
      )
    const endedPosition = async (): Promise<number | undefined> =>
      (
        await f.h.db
          .selectFrom('division_umpire_priorities')
          .select('position')
          .where('division_id', '=', ended)
          .executeTakeFirst()
      )?.position
    // An ended division of the league, which holds a priority from before.
    await f.h.db
      .insertInto('divisions')
      .values({
        id: ended,
        league_id: f.leagueA,
        name: 'Demo Ended',
        year: 2025,
        starts_on: '2025-03-01',
        ends_on: '2025-05-31',
        timezone: 'UTC'
      })
      .execute()
    await f.h.db
      .insertInto('division_umpire_priorities')
      .values({ division_id: ended, position: 1 })
      .execute()
    try {
      // None saved: by name.
      expect(await listed()).deep.equals([
        [f.playoffs, null],
        [f.divisionA, null]
      ])
      const saved = await save([f.divisionA, f.playoffs])
      expect(saved.status).equals(200)
      const answer = (await saved.json()) as {
        divisions: Array<{ id: string; priority: number | null }>
      }
      // New slots after the league's last, which the ended division holds.
      expect(answer.divisions.map(s => [s.id, s.priority])).deep.equals([
        [f.divisionA, 2],
        [f.playoffs, 3]
      ])
      expect(await listed()).deep.equals([
        [f.divisionA, 2],
        [f.playoffs, 3]
      ])
      // The ended division keeps its position.
      expect(
        await f.h.db
          .selectFrom('division_umpire_priorities')
          .select(['division_id', 'position'])
          .where('division_id', '=', ended)
          .execute()
      ).deep.equals([{ division_id: ended, position: 1 }])
      // Someone who does not administer the league cannot.
      expect((await save([f.playoffs, f.divisionA], 102)).status).equals(403)
      for (const divisionIds of [
        [],
        [f.divisionA, f.divisionA],
        [f.divisionB],
        [ended],
        ['missing'],
        [7],
        f.divisionA
      ]) {
        const refused = await save(divisionIds)
        expect(refused.status, JSON.stringify(divisionIds)).equals(400)
        expect(((await refused.json()) as { message: string }).message).equals(
          'Choose this league’s current and upcoming divisions'
        )
      }
      expect(await listed()).deep.equals([
        [f.divisionA, 2],
        [f.playoffs, 3]
      ])
      // A division of the list that ended since it was read is left out, and
      // the rest saves: the two swap the slots they held.
      const stale = await save([f.playoffs, ended, f.divisionA])
      expect(stale.status).equals(200)
      expect(
        (
          (await stale.json()) as { divisions: Array<{ id: string }> }
        ).divisions.map(s => s.id)
      ).deep.equals([f.playoffs, f.divisionA])
      expect(await listed()).deep.equals([
        [f.playoffs, 2],
        [f.divisionA, 3]
      ])
      expect(await endedPosition()).equals(1)
      expect((await save([f.divisionA, f.playoffs])).status).equals(200)
      // A division created after the save has none, and lists last.
      await f.h.db
        .insertInto('divisions')
        .values({
          id: later,
          league_id: f.leagueA,
          name: 'Demo Added',
          year: 2027,
          starts_on: '2027-01-01',
          ends_on: '2027-05-31',
          timezone: 'UTC'
        })
        .execute()
      expect(await listed()).deep.equals([
        [f.divisionA, 2],
        [f.playoffs, 3],
        [later, null]
      ])
      // A save of part of the list keeps the rest.
      expect((await save([later])).status).equals(200)
      expect(await listed()).deep.equals([
        [f.divisionA, 2],
        [f.playoffs, 3],
        [later, 4]
      ])
      expect(await endedPosition()).equals(1)
    } finally {
      await f.h.db.deleteFrom('division_umpire_priorities').execute()
      await f.h.db
        .deleteFrom('divisions')
        .where('id', 'in', [ended, later])
        .execute()
    }
  })

  it('lists the league’s divisions with no position by start date, newest first, then by name, and keeps an ended season’s order through a save', async () => {
    const winter = 'sea_admin_priority_winter'
    const endedSeason = 'szn_admin_priority_ended'
    const endedOne = 'sea_admin_priority_ended_one'
    const endedTwo = 'sea_admin_priority_ended_two'
    const listed = async (): Promise<Array<[string, number | null]>> =>
      (
        (await (await request('GET', 'umpire-requirements')).json()) as {
          divisions: Array<{ id: string; priority: number | null }>
        }
      ).divisions.map(s => [s.id, s.priority])
    const positions = async (): Promise<Array<[string, number]>> =>
      (
        await f.h.db
          .selectFrom('division_umpire_priorities')
          .select(['division_id', 'position'])
          .where('division_id', 'in', [endedOne, endedTwo])
          .orderBy('position')
          .execute()
      ).map(row => [row.division_id, row.position])
    // A current division in no season, starting after the other two, which
    // start together, and ending with them.
    await f.h.db
      .insertInto('divisions')
      .values({
        id: winter,
        league_id: f.leagueA,
        name: 'Demo Winter',
        year: 2027,
        starts_on: '2027-04-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    // An ended season of the league with two divisions.
    await f.h.db
      .insertInto('seasons')
      .values({
        id: endedSeason,
        league_id: f.leagueA,
        name: 'Demo Ended Season',
        starts_on: '2025-03-01',
        ends_on: '2025-05-31',
        timezone: 'UTC'
      })
      .execute()
    for (const [id, name] of [
      [endedOne, 'Demo Ended One'],
      [endedTwo, 'Demo Ended Two']
    ])
      await f.h.db
        .insertInto('divisions')
        .values({
          id,
          league_id: f.leagueA,
          season_id: endedSeason,
          name,
          year: 2025,
          starts_on: '2025-03-01',
          ends_on: '2025-05-31',
          timezone: 'UTC'
        })
        .execute()
    try {
      // None has a position: the newest start first, not the name, then
      // those that start together by name.
      expect(await listed()).deep.equals([
        [winter, null],
        [f.playoffs, null],
        [f.divisionA, null]
      ])
      // The ended season is sorted, as its Season screen does.
      await atomic(f.h.db, async trx => {
        await reorderDivisions(trx, f.leagueA, [endedTwo, endedOne])
      })
      expect(await positions()).deep.equals([
        [endedTwo, 1],
        [endedOne, 2]
      ])
      const saved = await f.h.request(
        'PUT',
        `/leagues/${f.leagueA}/umpire-division-priority`,
        { divisionIds: [f.divisionA, f.playoffs] },
        101
      )
      expect(saved.status).equals(200)
      expect(await listed()).deep.equals([
        [f.divisionA, 3],
        [f.playoffs, 4],
        [winter, null]
      ])
      // The ended season's positions, and their order, hold.
      expect(await positions()).deep.equals([
        [endedTwo, 1],
        [endedOne, 2]
      ])
    } finally {
      await f.h.db.deleteFrom('division_umpire_priorities').execute()
      await f.h.db
        .deleteFrom('divisions')
        .where('id', 'in', [winter, endedOne, endedTwo])
        .execute()
      await f.h.db.deleteFrom('seasons').where('id', '=', endedSeason).execute()
    }
  })
})
