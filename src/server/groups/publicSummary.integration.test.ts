import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { gamesFor } from '../../app/screens/whenFilter'
import type { ListCounts } from '../../common/api'
import type { GameRequestTerms } from '../../common/gameApprovals'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import { asGroupDetail } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { groupDetail, publicGames } from './publicSummary'

describe('limited public organization profiles', function () {
  this.timeout(60000)
  let f: GroupFixture
  before(async () => {
    f = await groupFixture()
  })
  after(async () => {
    await f?.h.close()
  })
  it('keeps long provider references in storage while returning localities compatible with installed readers', async () => {
    const locality = {
      city: 'Demo City',
      region: 'Demo Region',
      country: 'US',
      timezone: 'UTC',
      placeId: 'google:' + 'p'.repeat(27)
    }
    await f.h.db
      .updateTable('teams')
      .set({ locality })
      .where('id', '=', f.teamA)
      .execute()
    await f.h.db
      .updateTable('leagues')
      .set({ locality })
      .where('id', '=', f.leagueA)
      .execute()
    for (const [collection, id] of [
      ['teams', f.teamA],
      ['leagues', f.leagueA],
      ['divisions', f.divisionA]
    ]) {
      const response = await f.h.request(
        'GET',
        `/${collection}/${id}`,
        undefined,
        101
      )
      expect(response.status).equals(200)
      const profile = (await response.json()) as {
        group: { locality: typeof locality }
      }
      expect(profile.group.locality).deep.equals({ ...locality, placeId: null })
    }
    const stored = await f.h.db
      .selectFrom('teams')
      .select('locality')
      .where('id', '=', f.teamA)
      .executeTakeFirstOrThrow()
    expect(stored.locality).deep.equals(locality)
    await f.h.db
      .updateTable('teams')
      .set({ locality: { ...locality, placeId: '1234567' } })
      .where('id', '=', f.teamA)
      .execute()
    const response = await f.h.request(
      'GET',
      `/teams/${f.teamA}`,
      undefined,
      101
    )
    const profile = (await response.json()) as {
      group: { locality: typeof locality }
    }
    expect(profile.group.locality.placeId).equals('1234567')
  })
  it('returns every owned division while keeping public discovery capped separately', async () => {
    await f.h.db
      .insertInto('divisions')
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          id: `division_owned_extra_${index}`,
          name: `Demo Extra ${index}`,
          year: 2040,
          league_id: f.leagueA,
          starts_on: '2040-03-01',
          ends_on: '2040-05-31',
          timezone: 'UTC'
        }))
      )
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          id: `role_owned_extra_${index}`,
          scope_type: 'division' as const,
          scope_id: `division_owned_extra_${index}`,
          user_id: userIdOfGumbo(101),
          role: 'admin' as const,
          granted_by: userIdOfGumbo(101),
          granted_at: new Date()
        }))
      )
      .execute()
    const owned = (await (
      await f.h.request('GET', '/me/groups', undefined, 101)
    ).json()) as Array<{ kind: string; id: string }>
    expect(owned.filter(group => group.kind === 'division')).length(53)
    expect(owned.some(group => group.id === f.divisionA)).equals(true)
    const publicRows = (await (
      await f.h.request('GET', '/divisions?view=public', undefined, null)
    ).json()) as unknown[]
    expect(publicRows).length(50)
  })
  it('lets public viewers find all group types and hides private user/team data', async () => {
    const search = await f.h.request(
      'GET',
      '/teams?view=public&query=Demo%20City',
      undefined,
      null
    )
    expect(search.status).equals(200)
    expect(((await search.json()) as unknown[]).length).greaterThan(0)
    const divisionsByCity = await f.h.request(
      'GET',
      '/divisions?view=public&query=Demo%20City',
      undefined,
      null
    )
    expect(((await divisionsByCity.json()) as unknown[]).length).greaterThan(0)
    await f.h.db
      .updateTable('teams')
      .set({ settings: sql`'{"secret":"PRIVATE_TEAM_DATA"}'::jsonb` })
      .where('id', '=', f.teamA)
      .execute()
    const response = await f.h.request(
      'GET',
      `/teams/${f.teamA}`,
      undefined,
      null
    )
    expect(response.status).equals(200)
    const detail = (await response.json()) as {
      staff: Array<{ name: string }>
      canManage: boolean
      parents: unknown[]
      group: unknown
    }
    expect(detail.canManage).equals(false)
    expect(detail.staff[0].name).equals('Babe R.')
    // Staff carry their own account, for their tiles' colours, and nobody
    // else's id is anywhere in the answer.
    const text = JSON.stringify({ ...detail, staff: [] })
    for (const forbidden of [
      'PRIVATE_TEAM_DATA',
      'Morgan',
      'alex@example.com',
      'userId',
      'roster',
      'stats'
    ])
      expect(text).not.includes(forbidden)
    expect(JSON.stringify(detail.staff)).not.includes('alex@example.com')
    // League first, then the division: the order 1.x answered in.
    expect(
      (detail.parents as Array<{ kind: string }>).map(parent => parent.kind)
    ).deep.equals(['league', 'division'])
    expect(
      (await f.h.request('GET', '/leagues?view=public', undefined, null)).status
    ).equals(200)
    expect(
      (await f.h.request('GET', '/divisions?view=public', undefined, null))
        .status
    ).equals(200)
    expect(
      (await f.h.request('GET', `/teams/${f.teamA}/roster`, undefined, null))
        .status
    ).equals(401)
  })
  it('gives public staff their account id, which picks their colour, and nothing more', async () => {
    const response = await f.h.request(
      'GET',
      `/teams/${f.teamA}`,
      undefined,
      null
    )
    expect(response.status).equals(200)
    const detail = (await response.json()) as {
      staff: Array<Record<string, unknown>>
    }
    const babe = detail.staff.find(person => person.name === 'Babe R.')!
    // Everything a staff row said before, and the id alone.
    expect(Object.keys(babe).sort()).deep.equals(
      ['avatarUrl', 'inheritedFrom', 'name', 'roles', 'userId'].sort()
    )
    expect(babe.userId).equals(userIdOfGumbo(101))
    for (const person of detail.staff)
      expect(
        Object.keys(person).filter(
          key =>
            ![
              'avatarUrl',
              'inheritedFrom',
              'isHeadCoach',
              'name',
              'roles',
              'userId'
            ].includes(key)
        )
      ).deep.equals([])
    // The client reads them, and an older server's answer as no id.
    const cleaned = asGroupDetail(detail).staff.find(
      person => person.name === 'Babe R.'
    )!
    expect(cleaned).deep.include({
      userId: userIdOfGumbo(101)
    })
  })
  it("never tells a signed-out reader more of a staffer's name than the row shows", async () => {
    await insertFixtureUsers(f.h.db, [
      {
        id: 441,
        legacyId: 'usr_staff_email_only',
        display_name: 'demo.staff441@example.test',
        first_name: null,
        last_name: null
      },
      {
        id: 442,
        legacyId: 'usr_staff_full_player',
        display_name: 'Roberto Clemente',
        first_name: 'Roberto',
        last_name: 'Clemente'
      }
    ])
    await f.h.db
      .updateTable('users')
      .set({ onboarding_step: 'complete' })
      .where('id', 'in', [userIdOfGumbo(441), userIdOfGumbo(442)])
      .execute()
    // The second also plays on a team that shows its players in full.
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(442),
        team_id: f.teamB,
        role: 'member',
        is_player: true
      })
      .execute()
    await f.h.db
      .updateTable('teams')
      .set({ player_name_privacy: 'full' })
      .where('id', '=', f.teamB)
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values(
        [441, 442].map(id => ({
          id: `role_public_staff_${id}`,
          scope_type: 'team' as const,
          scope_id: f.teamA,
          user_id: userIdOfGumbo(id),
          role: 'scorekeeper' as const,
          granted_by: userIdOfGumbo(101),
          granted_at: new Date()
        }))
      )
      .execute()
    try {
      const response = await f.h.request(
        'GET',
        `/teams/${f.teamA}`,
        undefined,
        null
      )
      expect(response.status).equals(200)
      const text = await response.text()
      expect(text).not.includes('demo.staff441')
      expect(text).not.includes('example.test')
      expect(text).not.includes('Clemente')
      const detail = JSON.parse(text) as {
        staff: Array<{ userId: string; name: string }>
      }
      const row = (id: number): { name: string } =>
        detail.staff.find(person => person.userId === userIdOfGumbo(id))!
      expect(row(441)).deep.include({
        name: 'Staff member'
      })
      expect(row(442)).deep.include({
        name: 'Roberto C.'
      })
      for (const person of detail.staff)
        expect(person).not.have.property('publicName')
    } finally {
      await f.h.db
        .deleteFrom('scope_roles')
        .where('id', 'like', 'role_public_staff_%')
        .execute()
      await f.h.db
        .updateTable('teams')
        .set({ player_name_privacy: null })
        .where('id', '=', f.teamB)
        .execute()
    }
  })

  it('lists the roles staff were given, never the ones those imply', async () => {
    const given = (
      userId: number,
      scopeType: 'division' | 'team',
      scopeId: string,
      role: 'assistant' | 'scorekeeper'
    ): {
      id: string
      scope_type: 'division' | 'team'
      scope_id: string
      user_id: string
      role: 'assistant' | 'scorekeeper'
      granted_by: string
      granted_at: Date
    } => ({
      id: `role_staff_${userId}_${role}`,
      scope_type: scopeType,
      scope_id: scopeId,
      user_id: userIdOfGumbo(userId),
      role,
      granted_by: userIdOfGumbo(101),
      granted_at: new Date()
    })
    await f.h.db
      .insertInto('scope_roles')
      .values([
        given(106, 'team', f.teamA, 'scorekeeper'),
        {
          ...given(104, 'team', f.teamA, 'scorekeeper'),
          role: 'coach',
          is_head_coach: true
        },
        given(103, 'division', f.divisionA, 'assistant')
      ])
      .execute()
    try {
      const detail = (await (
        await f.h.request('GET', `/teams/${f.teamA}`, undefined, null)
      ).json()) as {
        staff: Array<{
          name: string
          roles: string[]
          isHeadCoach?: boolean
          inheritedFrom: { level: string; role: string } | null
        }>
      }
      const byName = Object.fromEntries(
        detail.staff.map(person => [person.name, person.roles])
      )
      // The admin is admin alone, the scorekeeper is not also a songkeeper,
      // and an assistant set on the division is listed on its team.
      expect(
        detail.staff
          .filter(row => row.isHeadCoach === true)
          .map(row => row.roles)
      ).deep.equals([['coach']])
      expect(byName['Babe R.']).deep.equals(['admin'])
      expect(byName['Tim R.']).deep.equals(['scorekeeper'])
      expect(byName['Mike T.']).deep.equals(['assistant'])
      const inherited = Object.fromEntries(
        detail.staff.map(person => [person.name, person.inheritedFrom])
      )
      expect(inherited['Babe R.']).deep.equals({
        level: 'league',
        role: 'admin'
      })
      expect(inherited['Mike T.']).deep.equals({
        level: 'division',
        role: 'assistant'
      })
      expect(inherited['Tim R.']).equals(null)
    } finally {
      await f.h.db
        .deleteFrom('scope_roles')
        .where('id', 'like', 'role_staff_%')
        .execute()
    }
  })
  it('marks a team page as the non-member view for anybody signed in who is not a member, following it or not', async () => {
    const view = async (
      path: string,
      userId: number | null
    ): Promise<{ nonMemberView: boolean; canViewPrivate: boolean }> =>
      (await (await f.h.request('GET', path, undefined, userId)).json()) as {
        nonMemberView: boolean
        canViewPrivate: boolean
      }
    // Nobody signed in reads the public page.
    expect((await view(`/teams/${f.teamA}`, null)).nonMemberView).equals(false)
    // Signed in and following nothing: the non-member view already.
    const unfollowed = await view(`/teams/${f.teamA}`, 103)
    expect(unfollowed.canViewPrivate).equals(false)
    expect(unfollowed.nonMemberView).equals(true)
    await f.h.db
      .insertInto('follows')
      .values([
        { user_id: userIdOfGumbo(103), group_type: 'team', group_id: f.teamA },
        {
          user_id: userIdOfGumbo(103),
          group_type: 'division',
          group_id: f.divisionA
        },
        { user_id: userIdOfGumbo(101), group_type: 'team', group_id: f.teamA }
      ])
      .execute()
    try {
      // Following it changes nothing.
      const followed = await view(`/teams/${f.teamA}`, 103)
      expect(followed.canViewPrivate).equals(false)
      expect(followed.nonMemberView).equals(true)
      // A division or a league page is the same for everybody.
      expect(
        (await view(`/divisions/${f.divisionA}`, 103)).nonMemberView
      ).equals(false)
      expect((await view(`/leagues/${f.leagueA}`, 103)).nonMemberView).equals(
        false
      )
      // A member who follows their own team reads it as a member.
      const own = await view(`/teams/${f.teamA}`, 101)
      expect(own.canViewPrivate).equals(true)
      expect(own.nonMemberView).equals(false)
    } finally {
      await f.h.db
        .deleteFrom('follows')
        .where('user_id', 'in', [userIdOfGumbo(101), userIdOfGumbo(103)])
        .execute()
    }
  })
  it("says who manages a team's roster: its administrators, coaches, assistants and scorekeepers", async () => {
    const rights = async (
      path: string,
      userId: number | null
    ): Promise<{ canManage: boolean; canManageRoster: boolean }> =>
      (await (await f.h.request('GET', path, undefined, userId)).json()) as {
        canManage: boolean
        canManageRoster: boolean
      }
    // The team's creator administers it.
    expect(await rights(`/teams/${f.teamA}`, 101)).to.include({
      canManage: true,
      canManageRoster: true
    })
    // Nobody signed in, and somebody with no role, manage nothing.
    expect((await rights(`/teams/${f.teamA}`, null)).canManageRoster).equals(
      false
    )
    expect((await rights(`/teams/${f.teamA}`, 104)).canManageRoster).equals(
      false
    )
    // Never on a division or a league, even for whoever administers it.
    expect(
      (await rights(`/divisions/${f.divisionA}`, 101)).canManageRoster
    ).equals(false)
    expect((await rights(`/leagues/${f.leagueA}`, 101)).canManageRoster).equals(
      false
    )
    for (const role of ['scorekeeper', 'assistant', 'coach'] as const) {
      const id = makeId('scopeRole')
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id,
          user_id: userIdOfGumbo(104),
          scope_type: 'team',
          scope_id: f.teamA,
          role
        })
        .execute()
      try {
        expect(await rights(`/teams/${f.teamA}`, 104), role).to.include({
          canManage: false,
          canManageRoster: true
        })
      } finally {
        await f.h.db.deleteFrom('scope_roles').where('id', '=', id).execute()
      }
    }
  })
  it("gives a division its league's picture beside its own, and choosing a division picture writes the division's alone", async () => {
    interface Group {
      imageUrl: string | null
      leagueId: string | null
      leaguePictureUrl: string | null
    }
    const read = async (path: string): Promise<Group> =>
      (
        (await (await f.h.request('GET', path, undefined, 101)).json()) as {
          group: Group
        }
      ).group
    const put = async (
      kind: string,
      id: string,
      picture: unknown
    ): Promise<void> => {
      const answer = await f.h.request(
        'PUT',
        `/groups/${kind}/${id}`,
        { picture },
        101
      )
      expect(answer.status, `${kind} picture`).equals(200)
    }
    const logo = async (
      table: 'leagues' | 'divisions',
      id: string
    ): Promise<string | null> =>
      (
        await f.h.db
          .selectFrom(table)
          .select('logo_path')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).logo_path
    await put('league', f.leagueA, { catalogId: 'baseball' })
    await put('division', f.divisionA, { initials: true })
    const leagueLogo = await logo('leagues', f.leagueA)
    try {
      const division = await read(`/divisions/${f.divisionA}`)
      // The division still has no picture of its own; its league's rides beside.
      expect(division.imageUrl).equals(null)
      expect(division.leagueId).equals(f.leagueA)
      expect(division.leaguePictureUrl).includes('/images/catalog/')
      expect((await read(`/leagues/${f.leagueA}`)).leaguePictureUrl).equals(
        null
      )
      expect((await read(`/teams/${f.teamA}`)).leaguePictureUrl).equals(null)
      expect(
        (await read(`/divisions/${f.standaloneDivision}`)).leaguePictureUrl
      ).equals(null)

      // Choosing a picture for the division writes the division's logo only.
      await put('division', f.divisionA, { catalogId: 'basketball' })
      expect(await logo('divisions', f.divisionA)).not.equals(null)
      expect(await logo('leagues', f.leagueA)).equals(leagueLogo)
      const pictured = await read(`/divisions/${f.divisionA}`)
      expect(pictured.imageUrl).includes('/images/catalog/')
      expect(pictured.imageUrl).not.equals(pictured.leaguePictureUrl)
      expect(pictured.leaguePictureUrl).includes('/images/catalog/')
    } finally {
      await put('division', f.divisionA, { initials: true })
      await put('league', f.leagueA, { initials: true })
    }
  })

  it('gives a division its season and whether its dates are its own, and a league or team neither', async () => {
    const detail = async (
      path: string
    ): Promise<ReturnType<typeof asGroupDetail>> =>
      asGroupDetail(
        await (await f.h.request('GET', path, undefined, null)).json()
      )
    // League B's administrators put Demo Tournament in a season of B's.
    const season = 'szn_public_tournament'
    await f.h.db
      .insertInto('seasons')
      .values({
        id: season,
        league_id: f.leagueB,
        name: 'Tournament 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', '=', f.divisionB)
      .execute()
    // Its own end, which the season no longer sets for it.
    await f.h.db
      .updateTable('divisions')
      .set({ ends_on: '2027-06-30', dates_overridden: true })
      .where('id', '=', f.divisionB)
      .execute()
    try {
      const division = await detail(`/divisions/${f.divisionB}`)
      expect(division.group).deep.include({
        season: { id: season, name: 'Tournament 2027' },
        datesOverridden: true,
        endsOn: '2027-06-30'
      })
      // A league division in no season, as every one is made, has none.
      expect((await detail(`/divisions/${f.divisionA}`)).group).deep.include({
        leagueId: f.leagueA,
        season: null
      })
      // Its league, and a division with no league, have no season.
      expect(division.parents[0]).deep.include({
        kind: 'league',
        season: null,
        datesOverridden: false
      })
      expect(
        (await detail(`/divisions/${f.standaloneDivision}`)).group
      ).deep.include({ season: null, datesOverridden: false })
      expect((await detail(`/teams/${f.teamB}`)).group).deep.include({
        season: null,
        datesOverridden: false
      })
    } finally {
      await f.h.db
        .updateTable('divisions')
        .set({ dates_overridden: false })
        .where('id', '=', f.divisionB)
        .execute()
    }
    expect((await detail(`/divisions/${f.divisionB}`)).group).deep.include({
      datesOverridden: false,
      endsOn: '2027-05-31'
    })
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: null })
      .where('id', '=', f.divisionB)
      .execute()
    await f.h.db.deleteFrom('seasons').where('id', '=', season).execute()
  })

  it('lets only a signed-in administrator of a division’s league change its season (canChangeSeason)', async () => {
    const may = async (path: string, user: number | null): Promise<boolean> =>
      asGroupDetail(
        await (await f.h.request('GET', path, undefined, user)).json()
      ).canChangeSeason
    // Ichiro administers Demo Regular alone.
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
    try {
      // League A's administrator, on its division, in a season or not.
      expect(await may(`/divisions/${f.divisionA}`, 101)).equals(true)
      expect(await may(`/divisions/${f.divisionA}`, 104)).equals(false)
      expect(await may(`/divisions/${f.divisionA}`, null)).equals(false)
      // Another league's administrator.
      expect(await may(`/divisions/${f.divisionA}`, 102)).equals(false)
      // A division with no league, read by its own administrator.
      expect(await may(`/divisions/${f.standaloneDivision}`, 103)).equals(false)
      // A team and a league, read by the league's administrator.
      expect(await may(`/teams/${f.teamA}`, 101)).equals(false)
      expect(await may(`/leagues/${f.leagueA}`, 101)).equals(false)
      // An API token of the league's administrator.
      const space = {
        endpoint: '',
        bucket: '',
        region: '',
        secretAccessKey: '',
        accessKeyId: '',
        pathStyle: false
      }
      const ref = { kind: 'division' as const, id: f.divisionA }
      expect(
        (await groupDetail(f.h.db, ref, space, actor(101))).canChangeSeason
      ).equals(true)
      expect(
        (
          await groupDetail(f.h.db, ref, space, {
            ...actor(101),
            apiTokenId: 'atk_public_summary'
          })
        ).canChangeSeason
      ).equals(false)
    } finally {
      await f.h.db
        .deleteFrom('scope_roles')
        .where('user_id', '=', userIdOfGumbo(104))
        .where('scope_id', '=', f.divisionA)
        .execute()
    }
  })

  it('includes aggregate results and parent context without private play events or stats', async () => {
    await f.h.db
      .insertInto('games')
      .values({
        id: 'publicGame',
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionB,
        start_at: new Date(),
        status: 'final',
        home_score: 3,
        away_score: 2
      })
      .execute()
    const body = (await (
      await f.h.request('GET', `/teams/${f.teamA}`, undefined, 106)
    ).json()) as { games: Array<Record<string, unknown>>; canManage: boolean }
    expect(body.games[0]).property('homeScore', 3)
    expect(body.games[0]).not.property('boxscore')
    expect(body.games[0]).not.property('events')
    expect(body.canManage).equals(false)
    const admin = (await (
      await f.h.request('GET', `/teams/${f.teamA}`, undefined, 101)
    ).json()) as { canManage: boolean }
    expect(admin.canManage).equals(true)
    expect(
      (await f.h.request('GET', '/teams/missing', undefined, null)).status
    ).equals(404)
  })
  it("serves a division's forfeit with its official scores and official result, and a played game with its own", async () => {
    const [forfeited, played] = [makeId('game'), makeId('game')]
    await f.h.db
      .insertInto('games')
      .values([
        {
          id: forfeited,
          home_team_id: f.teamA,
          away_team_id: f.teamB,
          division_id: f.playoffs,
          start_at: new Date('2027-04-01T19:00:00Z'),
          status: 'final',
          home_score: 2,
          away_score: 5,
          official_result: 'forfeit',
          forfeiting_team_id: f.teamB,
          official_home_score: 9,
          official_away_score: 0,
          locked_rules: JSON.stringify(BASEBALL_GAME_RULES)
        },
        {
          id: played,
          home_team_id: f.teamB,
          away_team_id: f.teamA,
          division_id: f.playoffs,
          start_at: new Date('2027-04-02T19:00:00Z'),
          status: 'final',
          home_score: 4,
          away_score: 1
        }
      ])
      .execute()
    const games = await publicGames(f.h.db, {
      kind: 'division',
      id: f.playoffs
    })
    const of = (id: string): (typeof games)[number] | undefined =>
      games.find(game => game.id === id)
    expect(of(forfeited)).deep.include({ homeScore: 9, awayScore: 0 })
    expect(of(forfeited)?.officialResult).deep.equals({
      kind: 'forfeit',
      forfeitingTeamId: f.teamB,
      homeScore: 9,
      awayScore: 0,
      doubleForfeit: null
    })
    expect(of(played)).deep.include({
      homeScore: 4,
      awayScore: 1,
      officialResult: null
    })
  })
})

const DAY = 24 * 60 * 60 * 1000

interface Row {
  id: string
  startAt: string
  divisionId: string | null
  videoCount: number
  homeScore: number | null
  awayScore: number | null
}

interface Answer {
  items: Row[]
  nextCursor: string | null
  prevCursor: string | null
  anchorId: string | null
  counts: ListCounts | null
}

describe('public games a page at a time', function () {
  this.timeout(60000)
  let f: GroupFixture
  let tied: string[]
  let filmed: string
  let merged: string
  const rescheduled = makeId('game')
  const proposed = makeId('game')

  before(async () => {
    f = await groupFixture()
    const now = Math.floor(Date.now() / 1000) * 1000
    const at = (offset: number): Date => new Date(now + offset)
    const game = (
      offset: number,
      fields: Record<string, unknown> = {}
    ): any => ({
      id: makeId('game'),
      home_team_id: f.teamA,
      away_team_id: f.teamB,
      division_id: f.divisionA,
      start_at: at(offset),
      status: offset < 0 ? 'final' : 'scheduled',
      home_score: offset < 0 ? 3 : null,
      away_score: offset < 0 ? 1 : null,
      ...fields
    })
    const rows = Array.from({ length: 16 }, (_, index) =>
      game((index - 8) * 2 * DAY + DAY / 2)
    )
    const ties = Array.from({ length: 5 }, () => game(-3 * DAY))
    tied = ties.map(row => row.id)
    rows.push(
      ...ties,
      // Scored ahead of its date, so not upcoming.
      game(5 * DAY, { home_score: 2, away_score: 0, status: 'final' }),
      game(7 * DAY, { status: 'cancelled' }),
      game(4 * DAY, {
        id: rescheduled,
        status: 'cancelled',
        cancellation_reason: 'rescheduled'
      }),
      // The newest game with a division is in another of the team's divisions.
      game(90 * DAY, { division_id: null }),
      game(80 * DAY, { division_id: f.playoffs }),
      game(-1 * DAY, {
        home_team_id: f.standaloneTeam,
        away_team_id: f.standaloneTeam,
        division_id: f.standaloneDivision
      })
    )
    await f.h.db.insertInto('games').values(rows).execute()

    filmed = rows[2].id
    const video = (id: string, gameId: string, fields = {}): any => ({
      id,
      game_id: gameId,
      kind: 'program',
      storage: 'spaces',
      status: 'ready',
      title: 'Demo game video',
      start_at: new Date(now),
      duration_sec: 3600,
      ...fields
    })
    await f.h.db
      .insertInto('videos')
      .values([
        video('vid_public_one', filmed),
        video('vid_public_two', filmed),
        video('vid_public_three', rows[9].id),
        video('vid_public_hidden', rows[4].id, { hidden: true }),
        video('vid_public_stub', rows[5].id, {
          status: 'unavailable',
          duration_sec: 0
        })
      ])
      .execute()

    await f.h.db
      .insertInto('team_events')
      .values({
        id: 'tev_public_private',
        team_id: f.teamA,
        title: 'Private practice',
        event_type: 'practice',
        start_at: at(DAY),
        timezone: 'UTC',
        venue: 'Demo Practice Field'
      })
      .execute()

    const terms: GameRequestTerms = {
      kind: 'game',
      game: {
        homeTeamId: f.teamB,
        awayTeamId: f.teamA,
        divisionId: f.divisionA,
        // As a request stores it: not the spelling the database gives back.
        startAt: at(9 * DAY)
          .toISOString()
          .replace(/\.\d+Z$/, 'Z'),
        venue: 'Demo Field',
        outsideTournament: null,
        status: 'scheduled'
      },
      affectedTeamIds: [f.teamA, f.teamB],
      hostDivisionIds: [f.divisionA],
      gameId: null,
      proposedGameId: proposed,
      expected: null,
      previous: null
    }
    await f.h.db
      .insertInto('group_requests')
      .values({
        id: 'req_public_new',
        kind: 'game',
        sender_scope_type: 'team',
        sender_scope_id: f.teamB,
        initiating_team_id: f.teamB,
        terms,
        sender_id: userIdOfGumbo(102),
        status: 'pending',
        sent_at: new Date(),
        expires_at: new Date('2090-01-01T00:00:00Z')
      })
      .execute()

    merged = makeId('team')
    await f.h.db
      .insertInto('teams')
      .values({ id: merged, name: 'Demo Merged', merged_into: f.teamA })
      .execute()
  })

  after(async () => {
    await f?.h.close()
  })

  const read = async (
    path: string,
    status = 200,
    userId: number | null = null
  ): Promise<any> => {
    const response = await f.h.request('GET', path, undefined, userId)
    expect(response.status, path).equals(status)
    // A path nothing answers has no JSON to give, as today.
    return status === 404 ? null : await response.json()
  }

  const lists = (): string[] => [
    `/teams/${f.teamA}/games`,
    `/divisions/${f.divisionA}/games`
  ]

  const details = (list: string): string => list.replace(/\/games$/, '')

  const withCursor = (path: string, cursor: string): string =>
    `${path}&cursor=${encodeURIComponent(cursor)}`

  const walk = async (
    path: string,
    limit: number,
    userId: number | null = null
  ): Promise<{ rows: Row[]; pages: Answer[] }> => {
    const paged = `${path}${path.includes('?') ? '&' : '?'}public=1&paged=1&limit=${limit}`
    const pages: Answer[] = [await read(paged, 200, userId)]
    while (pages.at(-1)?.nextCursor != null) {
      const page: Answer = await read(
        withCursor(paged, pages.at(-1)?.nextCursor ?? ''),
        200,
        userId
      )
      pages.push(page)
      expect(pages.length, 'a walk ends').lessThan(100)
    }
    for (const page of pages) expect(page.items.length, path).most(limit)
    return { rows: pages.flatMap(page => page.items), pages }
  }

  const ids = (rows: Row[]): string[] => rows.map(row => row.id)

  describe('what a page holds (U7)', function () {
    it('walks to the rows of publicGames, in its order', async () => {
      for (const list of lists()) {
        const whole: Row[] = (await read(details(list))).games
        expect(whole.length, list).greaterThan(10)
        const { rows } = await walk(`${list}?order=asc`, 4)
        expect(ids(rows), list).deep.equals(ids(whole))
      }
    })

    it('walks to the rows of each pill of a division, in its order', async () => {
      for (const list of lists()) {
        const whole: Row[] = (await read(details(list))).games
        for (const [when, order] of [
          ['upcoming', 'asc'],
          ['past', 'desc'],
          ['all', 'desc']
        ] as const) {
          const { rows } = await walk(`${list}?when=${when}&order=${order}`, 5)
          const pill = gamesFor(whole, when)
          expect(ids(rows).toSorted(), `${list} ${when}`).deep.equals(
            ids(pill).toSorted()
          )
          // Rows of one instant run by id, where the pill leaves them be.
          expect(
            rows.map(row => row.startAt),
            `${list} ${when}`
          ).deep.equals(pill.map(row => row.startAt))
        }
      }
    })

    it('holds rows of one instant across a page break', async () => {
      const { rows } = await walk(`/teams/${f.teamA}/games?order=asc`, 1)
      const walked = ids(rows).filter(id => tied.includes(id))
      expect(walked).deep.equals(tied.toSorted())
    })

    it('reads in the order its cursor carries, and refuses another', async () => {
      const list = `/teams/${f.teamA}/games?public=1&paged=1&limit=3`
      const first: Answer = await read(`${list}&order=asc`)
      const on: Answer = await read(withCursor(list, first.nextCursor ?? ''))
      const whole: Row[] = (await read(`/teams/${f.teamA}`)).games
      expect(ids([...first.items, ...on.items])).deep.equals(
        ids(whole.slice(0, 6))
      )
      const refusal = await read(
        `${withCursor(list, first.nextCursor ?? '')}&order=desc`,
        400
      )
      expect(refusal.message).equals('order must be asc with this cursor')
    })

    it('walks back through a page to the same rows', async () => {
      const list = `/teams/${f.teamA}/games?public=1&paged=1&limit=4&order=asc`
      const first: Answer = await read(list)
      const second: Answer = await read(
        withCursor(list, first.nextCursor ?? '')
      )
      const back: Answer = await read(withCursor(list, second.prevCursor ?? ''))
      expect(ids(back.items)).deep.equals(ids(first.items))
      expect(back.prevCursor).equals(null)
    })

    it('keeps only games with a video that is not hidden, across pages', async () => {
      for (const list of lists()) {
        const { rows } = await walk(`${list}?hasVideo=1`, 1)
        expect(
          rows.map(row => row.videoCount).toSorted((a, b) => a - b),
          list
        ).deep.equals([1, 2])
        expect(ids(rows), list).includes(filmed)
      }
    })

    it('holds a proposal, and leaves out a private event and a rescheduled game', async () => {
      for (const userId of [null, 101]) {
        const { rows } = await walk(`/teams/${f.teamA}/games`, 50, userId)
        expect(ids(rows)).includes(proposed)
        expect(ids(rows)).not.includes('tev_public_private')
        expect(ids(rows)).not.includes(rescheduled)
      }
    })

    it('has counts on a first page only, for all a public viewer may see', async () => {
      const list = `/teams/${f.teamA}/games`
      const whole: Row[] = (await read(`/teams/${f.teamA}`)).games
      const want: ListCounts = {
        total: whole.length,
        upcoming: gamesFor(whole, 'upcoming').length,
        withVideo: 2,
        videos: 3,
        newestDivisionId: f.playoffs
      }
      for (const query of [
        'when=past',
        'when=upcoming',
        'hasVideo=1',
        'order=asc'
      ]) {
        const { pages } = await walk(`${list}?${query}`, 2)
        expect(pages[0].counts, query).deep.equals(want)
        for (const page of pages.slice(1))
          expect(page.counts, query).equals(null)
      }
      const division: Answer = await read(
        `/divisions/${f.divisionA}/games?public=1&paged=1&limit=1`
      )
      expect(division.counts?.newestDivisionId).equals(f.divisionA)
      expect(division.anchorId).equals(null)
    })

    it('names the division a crossover’s away team counts it in, one its own page shows', async () => {
      const newest = async (team: string): Promise<unknown> => {
        const { counts }: Answer = await read(
          `/teams/${team}/games?public=1&paged=1&limit=1`
        )
        return counts?.newestDivisionId
      }
      const crossover = makeId('game')
      const joined = await f.h.db
        .insertInto('division_teams')
        .values({ team_id: f.teamA, division_id: f.divisionA, active: true })
        .onConflict(oc => oc.columns(['team_id', 'division_id']).doNothing())
        .returning('team_id')
        .execute()
      try {
        for (const countsInBoth of [true, false]) {
          await f.h.db
            .insertInto('games')
            .values({
              id: crossover,
              home_team_id: f.teamB,
              away_team_id: f.teamA,
              division_id: f.divisionB,
              cross_division_id: f.divisionA,
              counts_in_both: countsInBoth,
              start_at: new Date(Date.now() + 120 * DAY),
              status: 'scheduled'
            })
            .execute()
          const own = countsInBoth ? f.divisionA : f.divisionB
          expect(await newest(f.teamA), String(countsInBoth)).equals(own)
          // The team it was merged into answers for it.
          expect(await newest(merged), String(countsInBoth)).equals(own)
          expect(await newest(f.teamB), String(countsInBoth)).equals(
            f.divisionB
          )
          await f.h.db.deleteFrom('games').where('id', '=', crossover).execute()
        }
        // Nothing a guest is not shown already: the team's page names its
        // division, whose own page opens to anybody.
        const page = await read(`/teams/${f.teamA}`)
        expect(
          page.participatingDivisions.map((group: { id: string }) => group.id)
        ).includes(f.divisionA)
        await read(`/divisions/${f.divisionA}`)
      } finally {
        await f.h.db.deleteFrom('games').where('id', '=', crossover).execute()
        if (joined.length > 0)
          await f.h.db
            .deleteFrom('division_teams')
            .where('team_id', '=', f.teamA)
            .where('division_id', '=', f.divisionA)
            .execute()
      }
    })

    it('reads a merged team as the team it became, and a missing group as 404', async () => {
      const { rows } = await walk(`/teams/${merged}/games?order=asc`, 50)
      expect(ids(rows)).deep.equals(
        ids((await read(`/teams/${f.teamA}`)).games)
      )
      await read('/teams/tem_gone/games?public=1&paged=1', 404)
      await read('/divisions/sea_gone/games?public=1&paged=1', 404)
    })
  })

  describe('who may read it (U8)', function () {
    it('admits a guest only with public', async () => {
      for (const list of lists()) await read(`${list}?public=1&paged=1`)
      await read(`/teams/${f.teamA}/games`, 401)
      await read(`/teams/${f.teamA}/games?paged=1`, 401)
      await read(`/divisions/${f.divisionA}/games`, 404)
      await read(`/divisions/${f.divisionA}/games?paged=1`, 404)
    })

    it('answers anybody signed in the same public rows', async () => {
      const guest = await walk(`/teams/${f.teamA}/games`, 50)
      for (const userId of [101, 103]) {
        const signedIn = await walk(`/teams/${f.teamA}/games`, 50, userId)
        expect(ids(signedIn.rows)).deep.equals(ids(guest.rows))
      }
    })

    it("leaves a member's own list as it was without public", async () => {
      const rows: Row[] = await read(`/teams/${f.teamA}/games`, 200, 101)
      expect(ids(rows)).includes('tev_public_private')
      await read(`/divisions/${f.divisionA}/games`, 404, 101)
    })

    it('refuses what a public read cannot be, naming the parameter', async () => {
      for (const list of lists()) {
        const says = async (query: string): Promise<string> =>
          (await read(`${list}?${query}`, 400)).message
        expect(await says('public=1')).equals('public needs paged')
        expect(await says('public=2&paged=1')).equals(
          'public must be 1 or true'
        )
        expect(await says('public=1&paged=1&around=next')).equals(
          'around does not apply with public'
        )
        expect(await says('public=1&paged=1&cursor=abc')).equals(
          'cursor is not a cursor this list gave'
        )
        expect(await says('public=1&paged=1&limit=101')).includes('limit')
      }
    })
  })
})
