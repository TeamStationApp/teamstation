import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, describe, it } from 'mocha'

import type { LevelPeople, PersonProfile, RosterEntry } from '../../common/api'
import { HttpError } from '../../common/errors'
import { makeId } from '../../common/ids'
import type { GroupDetail } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { canKeepSongs, roleScopes } from '../access'
import { type Actor, createSession } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { rolesAt } from '../invites/people'
import { notificationDetail } from '../notifications/inbox'
import { personProfile } from '../teams/personProfile'
import { onPeopleList, peopleAt, teamRoster } from '../teams/teamRoster'

/**
 * People at a team, a division and a league, through the real routes: who may
 * give and take away which role, leaving and stepping down, the division's and
 * league's people lists, and the person profile.
 *
 * One fixture for the suite, built up case by case: Demo Hawks (the creator,
 * 101, administers it, Demo Regular above it and Demo League A above that),
 * and around it a coach, an assistant, a scorekeeper, a member, a player and
 * their guardian, somebody who cannot sign in, a follower, and members of
 * the division and the league.
 */
describe('people at a team, a division and a league', function () {
  this.timeout(60000)
  let f: GroupFixture
  const COACH = 104
  const ASSISTANT = 106
  const MEMBER = 103
  const SCOREKEEPER = 201
  const PLAYER = 202
  const GUARDIAN = 203
  const NO_LOGIN = 204
  const FOLLOWER = 205
  const DIVISION_MEMBER = 206
  const LEAGUE_MEMBER = 207
  /** Plays on the Hawks and is a member of their league. */
  const PLAYING_MEMBER = 221
  /** Plays on the Hawks and keeps score for their division. */
  const PLAYING_STAFF = 222

  before(async () => {
    f = await groupFixture()
    const db = f.h.db
    const person = async (
      id: number,
      first: string,
      last: string,
      login = true
    ): Promise<void> => {
      await insertFixtureUsers(db, {
        id,
        legacyId: `usr_people_${id}`,
        display_name: `${first} ${last}`,
        first_name: first,
        last_name: last,
        login_enabled: login
      })
      if (!login) return
      await db
        .insertInto('user_emails')
        .values({
          id: makeId('userEmail'),
          user_id: userIdOfGumbo(id),
          email: `people${id}@example.com`,
          is_primary: true,
          verified_at: new Date()
        })
        .execute()
      f.h.tokens.set(
        id,
        (await createSession(db, userIdOfGumbo(id), 'people')).token
      )
    }
    await person(SCOREKEEPER, 'Sandy', 'Koufax')
    await person(PLAYER, 'Alex', 'Young')
    await person(GUARDIAN, 'Pat', 'Neshek')
    await person(NO_LOGIN, 'Nolan', 'Ryan', false)
    await person(FOLLOWER, 'Frank', 'Francisco')
    await person(DIVISION_MEMBER, 'Sam', 'Fuld')
    await person(LEAGUE_MEMBER, 'Lee', 'Smith')
    await person(PLAYING_MEMBER, 'Pete', 'Rose')
    await person(PLAYING_STAFF, 'Paul', 'Molitor')
    const role = async (
      userId: number,
      kind: 'team' | 'division' | 'league',
      id: string,
      given: 'coach' | 'assistant' | 'scorekeeper'
    ): Promise<void> => {
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(userId),
          scope_type: kind,
          scope_id: id,
          role: given
        })
        .execute()
    }
    const member = async (userId: number, player = false): Promise<void> => {
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(userId),
          team_id: f.teamA,
          role: 'member',
          is_player: player
        })
        .execute()
    }
    await role(COACH, 'team', f.teamA, 'coach')
    await member(COACH)
    await role(ASSISTANT, 'team', f.teamA, 'assistant')
    await member(ASSISTANT)
    await role(SCOREKEEPER, 'team', f.teamA, 'scorekeeper')
    await member(SCOREKEEPER)
    await member(MEMBER)
    await member(PLAYER, true)
    await member(PLAYING_MEMBER, true)
    await member(PLAYING_STAFF, true)
    await role(PLAYING_STAFF, 'division', f.divisionA, 'scorekeeper')
    await member(NO_LOGIN)
    await db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(GUARDIAN),
        related_user_id: userIdOfGumbo(PLAYER),
        kind: 'guardian',
        created_at: new Date()
      })
      .execute()
    await db
      .insertInto('follows')
      .values({
        user_id: userIdOfGumbo(FOLLOWER),
        group_type: 'team',
        group_id: f.teamA
      })
      .execute()
    await db
      .insertInto('follows')
      .values({
        user_id: userIdOfGumbo(FOLLOWER),
        group_type: 'division',
        group_id: f.divisionA
      })
      .execute()
    await db
      .insertInto('division_members')
      .values({
        id: makeId('divisionMember'),
        user_id: userIdOfGumbo(DIVISION_MEMBER),
        division_id: f.divisionA
      })
      .execute()
    for (const leagueMember of [LEAGUE_MEMBER, PLAYING_MEMBER])
      await db
        .insertInto('league_members')
        .values({
          id: makeId('leagueMember'),
          user_id: userIdOfGumbo(leagueMember),
          league_id: f.leagueA
        })
        .execute()
    // The Hawks are in the playoffs too: two divisions above one team.
    await db
      .insertInto('division_team_parents')
      .values({ division_id: f.playoffs, team_id: f.teamA })
      .execute()
  })
  after(async () => {
    await f?.h.close()
  })

  const call = async (
    method: string,
    path: string,
    user: number,
    body?: unknown
  ): Promise<{ status: number; body: any }> => {
    const response = await f.h.request(method, path, body, user)
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? null : JSON.parse(text)
    }
  }
  const role = async (
    method: 'PUT' | 'DELETE',
    userId: number,
    given: string,
    actor: number,
    kind = 'team',
    id = f.teamA
  ): Promise<{ status: number; body: any }> =>
    await call(
      method,
      `/manage/${kind}/${id}/people/${userIdOfGumbo(userId)}/roles/${given}`,
      actor,
      method === 'PUT' ? {} : undefined
    )

  it('matches the listed people when checking a single person at each level', async () => {
    const viewer = { userId: userIdOfGumbo(101), isAdmin: false }
    // Everybody here who plays, all on the Hawks, which both levels reach.
    const players = new Set(
      [PLAYER, PLAYING_MEMBER, PLAYING_STAFF].map(userIdOfGumbo)
    )
    const candidates = [
      101,
      102,
      105,
      COACH,
      ASSISTANT,
      MEMBER,
      SCOREKEEPER,
      PLAYER,
      GUARDIAN,
      NO_LOGIN,
      FOLLOWER,
      DIVISION_MEMBER,
      LEAGUE_MEMBER,
      PLAYING_MEMBER,
      PLAYING_STAFF
    ].map(userIdOfGumbo)
    for (const ref of [
      { kind: 'team', id: f.teamA },
      { kind: 'division', id: f.divisionA },
      { kind: 'league', id: f.leagueA }
    ] as const) {
      const listed = new Set(
        (await peopleAt(f.h.db, undefined, ref, viewer))!.map(row => row.userId)
      )
      for (const id of candidates)
        expect(
          await onPeopleList(f.h.db, ref, id, viewer),
          `${ref.kind} ${id}`
        ).equals(listed.has(id) || (ref.kind !== 'team' && players.has(id)))
      // Somebody who only plays is left off a division's or league's list,
      // and their profile still opens from it.
      if (ref.kind !== 'team')
        expect(listed.has(userIdOfGumbo(PLAYER))).equals(false)
    }
  })
  it('returns the same not-found error when clearing an unlisted ordinary or protected person', async () => {
    for (const id of [102, 105]) {
      const result = await call(
        'DELETE',
        `/manage/team/${f.teamA}/people/${userIdOfGumbo(id)}/roles/headCoach`,
        101
      )
      expect(result.status).equals(404)
      expect(result.body.code).equals('notFound')
    }
  })

  it('assigns and replaces only the team head coach with current confirmation', async () => {
    const target = 102
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: f.teamA,
        user_id: userIdOfGumbo(target)
      })
      .execute()
    const path = (id: number): string =>
      `/manage/team/${f.teamA}/people/${userIdOfGumbo(id)}/roles/headCoach`
    const profile = async (
      id: number
    ): Promise<{ roles: string[]; headCoach?: { userId: string } }> =>
      (await call('GET', `/teams/${f.teamA}/people/${userIdOfGumbo(id)}`, 101))
        .body.sections[0]
    expect((await role('PUT', target, 'headCoach', target)).status).not.equals(
      200
    )
    expect(
      (await role('PUT', target, 'headCoach', 101, 'division', f.divisionA))
        .status
    ).equals(400)
    expect((await call('PUT', path(COACH), 101, {})).status).equals(200)
    expect((await profile(COACH)).headCoach?.userId).equals(
      userIdOfGumbo(COACH)
    )
    expect((await call('PUT', path(target), 101, {})).status).equals(409)
    expect((await profile(target)).roles).not.includes('coach')
    await f.h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', userIdOfGumbo(COACH))
      .execute()
    try {
      expect(
        (
          await call('PUT', path(target), 101, {
            expectedHeadCoach: userIdOfGumbo(COACH)
          })
        ).status
      ).equals(403)
      expect((await profile(COACH)).headCoach?.userId).equals(
        userIdOfGumbo(COACH)
      )
      expect((await profile(target)).roles).not.includes('coach')
    } finally {
      await f.h.db
        .updateTable('users')
        .set({ is_admin: false })
        .where('id', '=', userIdOfGumbo(COACH))
        .execute()
    }

    expect(
      (
        await call('PUT', path(target), 101, {
          expectedHeadCoach: userIdOfGumbo(COACH)
        })
      ).status
    ).equals(200)
    expect((await profile(target)).roles).includes('coach')
    expect((await profile(COACH)).roles).includes('coach')
    expect(
      (
        await call('PUT', path(ASSISTANT), 101, {
          expectedHeadCoach: userIdOfGumbo(COACH)
        })
      ).status
    ).equals(409)
    expect((await call('DELETE', path(target), 101)).status).equals(200)
    expect((await profile(target)).headCoach).equals(undefined)
    expect((await profile(target)).roles).includes('coach')
    const first = await Promise.all(
      [COACH, target].map(async id => await call('PUT', path(id), 101, {}))
    )
    expect(first.map(r => r.status).sort((a, b) => a - b)).deep.equals([
      200, 409
    ])
    const flag = await f.h.db
      .selectFrom('scope_roles')
      .select('user_id')
      .where('scope_id', '=', f.teamA)
      .where('is_head_coach', '=', true)
      .executeTakeFirstOrThrow()
    expect(
      (
        await call(
          'DELETE',
          `/manage/team/${f.teamA}/people/${flag.user_id}/roles/headCoach`,
          101
        )
      ).status
    ).equals(200)
    await role('DELETE', target, 'member', 101)
  })

  for (const self of [false, true]) {
    it(`preserves a queued appointment when removing Assistant (self=${self})`, async () => {
      await role('PUT', ASSISTANT, 'assistant', 101)
      const target = userIdOfGumbo(ASSISTANT)
      const requests: Array<ReturnType<typeof role>> = []
      try {
        await f.h.db.transaction().execute(async trx => {
          await lockKeys(trx, ['creation:parent-graph'])
          for (let i = 0; i < 2; ++i) {
            requests.push(
              i === 0
                ? role('PUT', ASSISTANT, 'headCoach', 101)
                : self
                  ? call(
                      'DELETE',
                      `/me/groups/team/${f.teamA}/roles/assistant`,
                      ASSISTANT
                    )
                  : role('DELETE', ASSISTANT, 'assistant', 101)
            )
            const deadline = Date.now() + 5000
            while (true) {
              const state = await sql<{
                n: number
              }>`select count(*)::int as n from pg_locks where locktype='advisory' and not granted and database = (select oid from pg_database where datname=current_database())`.execute(
                trx
              )
              if (state.rows[0].n >= i + 1) break
              if (Date.now() >= deadline)
                throw new Error('Role request did not queue')
              await new Promise(resolve => setTimeout(resolve, 10))
            }
          }
        })
        const [appointment, removal] = await Promise.all(requests)
        expect(appointment.status).equals(200)
        expect(removal.status).equals(200)
        expect(removal.body.roles).deep.equals(['coach'])
        const grant = await f.h.db
          .selectFrom('scope_roles')
          .select('is_head_coach')
          .where('scope_id', '=', f.teamA)
          .where('user_id', '=', target)
          .where('role', '=', 'coach')
          .executeTakeFirst()
        expect(grant?.is_head_coach).equals(true)
      } finally {
        await Promise.allSettled(requests)
        await role('DELETE', ASSISTANT, 'coach', 101)
        await role('PUT', ASSISTANT, 'assistant', 101)
      }
    })
  }

  it('refuses to appoint a coach suspended while the request waits', async () => {
    let appointment: ReturnType<typeof role> | undefined
    const target = userIdOfGumbo(MEMBER)
    try {
      await f.h.db.transaction().execute(async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        await trx
          .updateTable('users')
          .set({ disabled_at: new Date() })
          .where('id', '=', target)
          .execute()
        appointment = role('PUT', MEMBER, 'headCoach', 101)
        const deadline = Date.now() + 5000
        while (Date.now() < deadline) {
          const waiting = await sql<{ waiting: boolean }>`select exists(
            select 1 from pg_stat_activity where datname = current_database()
            and wait_event = 'advisory') as waiting`.execute(trx)
          if (waiting.rows[0].waiting) return
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error('The appointment did not wait for the suspension')
      })
      expect((await appointment)?.status).equals(409)
      expect(await rolesAt(f.h.db, 'team', f.teamA, target)).not.includes(
        'coach'
      )
    } finally {
      await f.h.db
        .updateTable('users')
        .set({ disabled_at: null })
        .where('id', '=', target)
        .execute()
    }
  })

  describe('who may change roles', function () {
    it('persists explicit staff assignments beside Admin and removes only the selected role', async () => {
      for (const flag of [
        'coach',
        'assistant',
        'scorekeeper',
        'songkeeper',
        'videographer'
      ]) {
        const added = await role('PUT', 101, flag, 101)
        expect(added.status, flag).equals(200)
        expect(added.body.roles, flag).deep.equals(['admin', flag])
        const read = await call(
          'GET',
          `/teams/${f.teamA}/people/${userIdOfGumbo(101)}`,
          101
        )
        expect(read.body.sections[0].roles, flag).deep.equals(['admin', flag])
        const removed = await role('DELETE', 101, flag, 101)
        expect(removed.status, flag).equals(200)
        expect(removed.body.roles, flag).deep.equals(['admin'])
        expect(removed.body.member, flag).equals(true)
      }
    })

    it('lets a coach or an assistant add and remove every role but Admin, at once', async () => {
      const added = await role('PUT', MEMBER, 'videographer', COACH)
      expect(added.status).equals(200)
      expect(added.body).deep.equals({
        userId: userIdOfGumbo(MEMBER),
        roles: ['videographer'],
        member: true
      })
      const assisted = await role('PUT', MEMBER, 'songkeeper', ASSISTANT)
      expect(assisted.body.roles).deep.equals(['songkeeper', 'videographer'])
      const removed = await role('DELETE', MEMBER, 'videographer', ASSISTANT)
      expect(removed.body.roles).deep.equals(['songkeeper'])
      // A peer's coaching too: everything but Admin.
      expect(
        (await role('DELETE', ASSISTANT, 'assistant', COACH)).status
      ).equals(200)
      expect(
        await rolesAt(f.h.db, 'team', f.teamA, userIdOfGumbo(ASSISTANT))
      ).deep.equals([])
      expect((await role('PUT', ASSISTANT, 'assistant', COACH)).status).equals(
        200
      )
    })

    it('tells somebody each role they are given, and mails them only when they join the level', async () => {
      const notices = await f.h.db
        .selectFrom('notification_events')
        .select(['id', 'metadata', 'recorded_recipients'])
        .where('source_type', '=', 'grant')
        .where(eb =>
          eb(
            eb.val(userIdOfGumbo(MEMBER)),
            '=',
            eb.fn.any('recorded_recipients')
          )
        )
        .orderBy('created_at')
        .execute()
      // Each stores what was given and reads with who gave it.
      expect(notices.map(row => row.metadata)).deep.equals([
        { scope: { kind: 'team', id: f.teamA }, roles: ['videographer'] },
        { scope: { kind: 'team', id: f.teamA }, roles: ['songkeeper'] }
      ])
      const reader = {
        userId: userIdOfGumbo(MEMBER),
        isAdmin: false,
        scopes: []
      }
      expect(
        await Promise.all(
          notices.map(
            async row =>
              (await notificationDetail(f.h.db, reader, row.id)).title
          )
        )
      ).deep.equals([
        'Ichiro added you as Videographer of Demo Hawks',
        'Tim Raines added you as Songkeeper of Demo Hawks'
      ])
      // Already a member, so no mail.
      expect(f.h.invitations.has(`fixture${MEMBER}@example.com`)).equals(false)
      // A follower made a member of the team hears of it by mail as well.
      const joined = await role('PUT', FOLLOWER, 'member', COACH)
      expect(joined.body).deep.equals({
        userId: userIdOfGumbo(FOLLOWER),
        roles: [],
        member: true
      })
      expect(f.h.invitations.get(`people${FOLLOWER}@example.com`)).deep.include(
        {
          addedBy: 'Ichiro',
          scopeName: 'Demo Hawks',
          roles: ''
        }
      )
      expect(
        (await role('DELETE', FOLLOWER, 'member', COACH)).body.member
      ).equals(false)
    })

    it('keeps Admin to administrators', async () => {
      const refused = await role('PUT', MEMBER, 'admin', COACH)
      expect(refused.status).equals(403)
      expect(refused.body.message).includes('Only an administrator')
      expect((await role('PUT', MEMBER, 'admin', 101)).status).equals(200)
      // Nor may a coach take Admin away, or take an administrator out.
      expect((await role('DELETE', MEMBER, 'admin', COACH)).status).equals(403)
      expect((await role('DELETE', MEMBER, 'member', COACH)).status).equals(403)
      expect(
        (await role('DELETE', MEMBER, 'admin', 101)).body.roles
      ).deep.equals(['songkeeper'])
      // And the whole-set route says the same.
      const set = await call(
        'PUT',
        `/manage/team/${f.teamA}/people/${userIdOfGumbo(MEMBER)}/roles`,
        COACH,
        { admin: true, flags: [] }
      )
      expect(set.status).equals(403)
      const flags = await call(
        'PUT',
        `/manage/team/${f.teamA}/people/${userIdOfGumbo(MEMBER)}/roles`,
        COACH,
        { admin: false, flags: ['coach'] }
      )
      expect(flags.body.roles).deep.equals(['coach'])
      expect(
        (
          await call(
            'PUT',
            `/manage/team/${f.teamA}/people/${userIdOfGumbo(MEMBER)}/roles`,
            COACH,
            { admin: false, flags: [] }
          )
        ).status
      ).equals(200)
    })

    it('turns away a scorekeeper, a member and anybody at another level', async () => {
      expect((await role('PUT', MEMBER, 'coach', SCOREKEEPER)).status).equals(
        404
      )
      expect((await role('PUT', COACH, 'videographer', MEMBER)).status).equals(
        404
      )
      expect((await role('DELETE', COACH, 'coach', PLAYER)).status).equals(404)
      // A team's coach holds nothing over its division: the server checks
      // authority at the role's level, whatever page the app is on.
      expect(
        (
          await role(
            'PUT',
            DIVISION_MEMBER,
            'coach',
            COACH,
            'division',
            f.divisionA
          )
        ).status
      ).equals(404)
      expect(
        (
          await role(
            'PUT',
            DIVISION_MEMBER,
            'coach',
            101,
            'division',
            f.divisionA
          )
        ).status
      ).equals(200)
      expect(
        (
          await role(
            'DELETE',
            DIVISION_MEMBER,
            'coach',
            101,
            'division',
            f.divisionA
          )
        ).status
      ).equals(200)
      // Nor a role on a team that is not theirs.
      expect(
        (await role('PUT', MEMBER, 'coach', COACH, 'team', f.teamB)).status
      ).equals(404)
    })

    it('gives a role only to somebody who can sign in, and nothing to anybody off the list', async () => {
      const refused = await role('PUT', NO_LOGIN, 'coach', COACH)
      expect(refused.status).equals(409)
      expect(refused.body.message).includes('can sign in')
      expect((await role('PUT', NO_LOGIN, 'member', COACH)).status).equals(200)
      // Ichiro's division member is not on the Eagles' list.
      expect(
        (await role('PUT', DIVISION_MEMBER, 'member', 102, 'team', f.teamB))
          .status
      ).equals(404)
      expect((await role('PUT', MEMBER, 'umpire', COACH)).status).equals(400)
      expect((await role('PUT', 999999, 'member', COACH)).status).equals(404)
    })
    it('refuses a player made so while the removal waits, and takes a member who does not play off the team', async () => {
      const LATE = 209
      const db = f.h.db
      await insertFixtureUsers(db, {
        id: userIdOfGumbo(LATE),
        legacyId: `usr_people_${LATE}`,
        display_name: 'Riley Greene',
        first_name: 'Riley',
        last_name: 'Greene',
        login_enabled: false
      })
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(LATE),
          team_id: f.teamA,
          role: 'member',
          is_player: false
        })
        .execute()
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userIdOfGumbo(LATE),
          scope_type: 'team',
          scope_id: f.teamA,
          role: 'videographer'
        })
        .execute()
      // A roster edit makes them a player and holds the row while the
      // removal, past every check before its delete, waits on it.
      let removal: Promise<{ status: number; body: any }> | undefined
      await db.transaction().execute(async trx => {
        await trx
          .updateTable('memberships')
          .set({ is_player: true })
          .where('team_id', '=', f.teamA)
          .where('user_id', '=', userIdOfGumbo(LATE))
          .execute()
        removal = role('DELETE', LATE, 'member', COACH)
        const deadline = Date.now() + 5000
        while (true) {
          const waiting = await sql<{
            n: number
          }>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(
            db
          )
          if (waiting.rows[0].n > 0) break
          if (Date.now() > deadline)
            throw new Error('The removal did not wait on the roster edit')
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      })
      const refused = await removal
      expect(refused?.status).equals(409)
      expect(refused?.body.message).equals(
        'Riley Greene plays for Demo Hawks, so stays a member while on its roster.'
      )
      // Nothing changed: the membership and the role stay.
      expect(
        await rolesAt(db, 'team', f.teamA, userIdOfGumbo(LATE))
      ).deep.equals(['videographer'])
      const membership = db
        .selectFrom('memberships')
        .select('is_player')
        .where('team_id', '=', f.teamA)
        .where('user_id', '=', userIdOfGumbo(LATE))
      expect((await membership.executeTakeFirst())?.is_player).equals(true)

      // Off the roster again, they are an ordinary member, and leave.
      await db
        .updateTable('memberships')
        .set({ is_player: false })
        .where('team_id', '=', f.teamA)
        .where('user_id', '=', userIdOfGumbo(LATE))
        .execute()
      const removed = await role('DELETE', LATE, 'member', COACH)
      expect(removed.status).equals(200)
      expect(removed.body).deep.equals({
        userId: userIdOfGumbo(LATE),
        roles: [],
        member: false
      })
      expect(await membership.executeTakeFirst()).equals(undefined)
      expect(
        await rolesAt(db, 'team', f.teamA, userIdOfGumbo(LATE))
      ).deep.equals([])
    })

    it('takes a player off the team only through its roster, never by their membership', async () => {
      for (const actor of [COACH, 101]) {
        const refused = await role('DELETE', PLAYER, 'member', actor)
        expect(refused.status).equals(409)
        expect(refused.body.message).equals(
          'Alex Young plays for Demo Hawks, so stays a member while on its roster.'
        )
      }
      const still = await f.h.db
        .selectFrom('memberships')
        .select('is_player')
        .where('team_id', '=', f.teamA)
        .where('user_id', '=', userIdOfGumbo(PLAYER))
        .executeTakeFirst()
      expect(still?.is_player).equals(true)
      // Somebody without a say hears nothing of who plays.
      expect((await role('DELETE', PLAYER, 'member', MEMBER)).status).equals(
        404
      )
    })

    it('takes Songkeeper away with Scorekeeper unless it was given as well', async () => {
      const KEEPER = 208
      const db = f.h.db
      await insertFixtureUsers(db, {
        id: userIdOfGumbo(KEEPER),
        legacyId: `usr_people_${KEEPER}`,
        display_name: 'Kevin Kiermaier',
        first_name: 'Kevin',
        last_name: 'Kiermaier',
        login_enabled: true
      })
      await db
        .insertInto('user_emails')
        .values({
          id: makeId('userEmail'),
          user_id: userIdOfGumbo(KEEPER),
          email: `people${KEEPER}@example.com`,
          is_primary: true,
          verified_at: new Date()
        })
        .execute()
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(KEEPER),
          team_id: f.teamA,
          role: 'member',
          is_player: false
        })
        .execute()
      const keepsSongs = async (): Promise<boolean> =>
        canKeepSongs(
          await roleScopes(db, userIdOfGumbo(KEEPER), false),
          f.teamA
        )
      expect(
        (await role('PUT', KEEPER, 'scorekeeper', COACH)).body.roles
      ).deep.equals(['scorekeeper'])
      expect(await keepsSongs()).equals(true)
      expect(
        (await role('DELETE', KEEPER, 'scorekeeper', COACH)).body.roles
      ).deep.equals([])
      expect(await keepsSongs()).equals(false)
      // Given both, Songkeeper outlasts Scorekeeper.
      await role('PUT', KEEPER, 'songkeeper', COACH)
      await role('PUT', KEEPER, 'scorekeeper', COACH)
      expect(
        (await role('DELETE', KEEPER, 'scorekeeper', COACH)).body.roles
      ).deep.equals(['songkeeper'])
      expect(await keepsSongs()).equals(true)
      expect((await role('DELETE', KEEPER, 'member', COACH)).status).equals(200)
    })
  })

  describe('leaving and stepping down', function () {
    it('steps down from one role and keeps the rest', async () => {
      await role('PUT', SCOREKEEPER, 'videographer', COACH)
      const down = await call(
        'DELETE',
        `/me/groups/team/${f.teamA}/roles/scorekeeper`,
        SCOREKEEPER
      )
      expect(down.body).deep.equals({
        userId: userIdOfGumbo(SCOREKEEPER),
        roles: ['videographer'],
        member: true
      })
      // A role they do not hold changes nothing.
      expect(
        (
          await call(
            'DELETE',
            `/me/groups/team/${f.teamA}/roles/coach`,
            SCOREKEEPER
          )
        ).body.roles
      ).deep.equals(['videographer'])
      expect(
        (
          await call(
            'DELETE',
            `/me/groups/team/${f.teamA}/roles/umpire`,
            SCOREKEEPER
          )
        ).status
      ).equals(400)
    })

    it('leaves a team, every role there with it, and leaves what a level above gives', async () => {
      await role('PUT', DIVISION_MEMBER, 'member', COACH)
      await role('PUT', DIVISION_MEMBER, 'coach', COACH)
      const gone = await call(
        'DELETE',
        `/me/groups/team/${f.teamA}`,
        DIVISION_MEMBER
      )
      expect(gone.body).deep.equals({ removed: true })
      expect(
        await rolesAt(f.h.db, 'team', f.teamA, userIdOfGumbo(DIVISION_MEMBER))
      ).deep.equals([])
      // The division's membership is the division's, left where it was given.
      const division = await f.h.db
        .selectFrom('division_members')
        .select('id')
        .where('user_id', '=', userIdOfGumbo(DIVISION_MEMBER))
        .where('division_id', '=', f.divisionA)
        .execute()
      expect(division).length(1)
      expect(
        (await call('DELETE', `/me/groups/team/${f.teamA}`, DIVISION_MEMBER))
          .body
      ).deep.equals({ removed: false })
      expect(
        (await call('DELETE', '/me/groups/team/tem_nowhere', MEMBER)).status
      ).equals(404)
    })

    it('allows an administrator covered by a parent to leave or step down', async () => {
      expect(
        (await call('DELETE', `/me/groups/team/${f.teamA}`, 101)).status
      ).equals(200)
      expect(
        (await call('DELETE', `/me/groups/team/${f.teamA}/roles/admin`, 101))
          .status
      ).equals(200)
    })
  })

  describe('a division’s and a league’s people', function () {
    const sectionOf = (
      people: RosterEntry[],
      userId: number
    ): string | undefined =>
      people.find(person => person.userId === userIdOfGumbo(userId))?.section

    it('lists a division’s people in the roster’s sections, the league’s with their pill', async () => {
      const answer = await call('GET', `/divisions/${f.divisionA}/people`, 101)
      expect(answer.status).equals(200)
      const { people, manages, admin } = answer.body as LevelPeople
      expect({ manages, admin }).deep.equals({ manages: true, admin: true })
      expect(sectionOf(people, 101)).equals('admin')
      // Nobody is listed for playing: who only plays is left out, and a
      // player with another tie is in its section, still a player.
      expect(people.some(person => person.section === 'player')).equals(false)
      expect(sectionOf(people, PLAYER)).equals(undefined)
      const playingMember = people.find(
        person => person.userId === userIdOfGumbo(PLAYING_MEMBER)
      )
      expect(playingMember).includes({ section: 'spectator', isPlayer: true })
      expect(playingMember?.teamNames).deep.equals(['Demo Hawks'])
      expect(
        people.find(person => person.userId === userIdOfGumbo(PLAYING_STAFF))
      ).includes({ section: 'staff', isPlayer: true })
      // A guardian of a child who only plays is still family, naming them.
      const guardian = people.find(
        person => person.userId === userIdOfGumbo(GUARDIAN)
      )
      expect(guardian?.section).equals('family')
      expect(guardian?.guardianOf).deep.equals(['Alex Young'])
      expect(sectionOf(people, DIVISION_MEMBER)).equals('spectator')
      const leagueMember = people.find(
        person => person.userId === userIdOfGumbo(LEAGUE_MEMBER)
      )
      expect(leagueMember?.section).equals('spectator')
      expect(leagueMember?.inheritedFrom).deep.equals({
        level: 'league',
        role: 'member'
      })
      expect(sectionOf(people, FOLLOWER)).equals('follower')
      // Team staff hold nothing over the division.
      expect(sectionOf(people, COACH)).equals(undefined)
    })

    it('marks the signed-in person on a team, a division and a league', async () => {
      const team = await call('GET', `/teams/${f.teamA}/roster`, SCOREKEEPER)
      expect(team.status).equals(200)
      const rows = team.body as RosterEntry[]
      expect(
        rows.find(row => row.userId === userIdOfGumbo(SCOREKEEPER))?.self
      ).equals(true)
      expect(
        rows.find(row => row.userId === userIdOfGumbo(COACH))?.self
      ).equals(false)
      // A team's roster still lists its players.
      expect(
        rows.find(row => row.userId === userIdOfGumbo(PLAYER))?.section
      ).equals('player')

      const division = await call(
        'GET',
        `/divisions/${f.divisionA}/people`,
        DIVISION_MEMBER
      )
      const divisionPeople = (division.body as LevelPeople).people
      expect(
        divisionPeople.find(
          row => row.userId === userIdOfGumbo(DIVISION_MEMBER)
        )?.self
      ).equals(true)
      expect(
        divisionPeople.find(row => row.userId === userIdOfGumbo(GUARDIAN))?.self
      ).equals(false)

      const league = await call(
        'GET',
        `/leagues/${f.leagueA}/people`,
        LEAGUE_MEMBER
      )
      const leaguePeople = (league.body as LevelPeople).people
      expect(
        leaguePeople.find(row => row.userId === userIdOfGumbo(LEAGUE_MEMBER))
          ?.self
      ).equals(true)
      expect(
        leaguePeople.find(row => row.userId === userIdOfGumbo(101))?.self
      ).equals(false)
    })

    it('lists a league’s people, and keeps both lists from anybody outside them', async () => {
      const league = await call(
        'GET',
        `/leagues/${f.leagueA}/people`,
        LEAGUE_MEMBER
      )
      expect(league.status).equals(200)
      const { people, manages } = league.body as LevelPeople
      expect(manages).equals(false)
      expect(sectionOf(people, 101)).equals('admin')
      expect(sectionOf(people, LEAGUE_MEMBER)).equals('spectator')
      expect(
        people.find(person => person.userId === userIdOfGumbo(LEAGUE_MEMBER))
          ?.inheritedFrom
      ).equals(null)
      expect(people.some(person => person.section === 'player')).equals(false)
      expect(sectionOf(people, PLAYER)).equals(undefined)
      expect(sectionOf(people, PLAYING_MEMBER)).equals('spectator')
      expect(sectionOf(people, GUARDIAN)).equals('family')
      expect(sectionOf(people, DIVISION_MEMBER)).equals(undefined)
      // A division member reads its division, and the league member reads both.
      expect(
        (await call('GET', `/divisions/${f.divisionA}/people`, DIVISION_MEMBER))
          .status
      ).equals(200)
      expect(
        (await call('GET', `/divisions/${f.divisionA}/people`, LEAGUE_MEMBER))
          .status
      ).equals(200)
      expect(
        (await call('GET', `/leagues/${f.leagueA}/people`, DIVISION_MEMBER))
          .status
      ).equals(404)
      // A team's coach is not in the division.
      expect(
        (await call('GET', `/divisions/${f.divisionA}/people`, COACH)).status
      ).equals(404)
      expect(
        (await call('GET', `/leagues/${f.leagueB}/people`, LEAGUE_MEMBER))
          .status
      ).equals(404)
      expect(
        (await call('GET', '/divisions/sea_nowhere/people', 105)).status
      ).equals(404)
    })

    it('says on each group who manages its people and who reads them', async () => {
      const detail = async (path: string, user: number): Promise<GroupDetail> =>
        (await call('GET', path, user)).body as GroupDetail
      expect(await detail(`/teams/${f.teamA}`, COACH)).includes({
        canManage: false,
        canManagePeople: true,
        canSeePeople: true
      })
      expect(await detail(`/teams/${f.teamA}`, MEMBER)).includes({
        canManagePeople: false,
        canSeePeople: true
      })
      expect(
        await detail(`/divisions/${f.divisionA}`, DIVISION_MEMBER)
      ).includes({
        canManagePeople: false,
        canSeePeople: true
      })
      expect(await detail(`/leagues/${f.leagueA}`, COACH)).includes({
        canManagePeople: false,
        canSeePeople: false
      })
      expect(await detail(`/leagues/${f.leagueA}`, 101)).includes({
        canManage: true,
        canManagePeople: true,
        canSeePeople: true
      })
    })
  })

  describe('an umpire’s league card', function () {
    const card = async (
      userId: number,
      viewer: number
    ): Promise<{ status: number; body: PersonProfile }> =>
      await call(
        'GET',
        `/leagues/${f.leagueA}/people/${userIdOfGumbo(userId)}`,
        viewer
      )
    before(async () => {
      // Demo Hawks plays in Demo Regular, which makes its members accepted.
      await f.h.db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: f.teamA, active: true })
        .onConflict(oc => oc.doNothing())
        .execute()
      await f.h.db
        .updateTable('leagues')
        .set({ umpire_management: true })
        .where('id', '=', f.leagueA)
        .execute()
      await f.h.db
        .insertInto('league_umpires')
        .values({
          league_id: f.leagueA,
          user_id: userIdOfGumbo(DIVISION_MEMBER),
          granted_by: userIdOfGumbo(101)
        })
        .execute()
    })
    after(async () => {
      await f.h.db
        .deleteFrom('league_umpires')
        .where('league_id', '=', f.leagueA)
        .where('user_id', '=', userIdOfGumbo(DIVISION_MEMBER))
        .execute()
      await f.h.db
        .updateTable('leagues')
        .set({ umpire_management: false })
        .where('id', '=', f.leagueA)
        .execute()
    })

    it('shows a member of the league the umpire alone: no sections, no family', async () => {
      const { status, body } = await card(DIVISION_MEMBER, MEMBER)
      expect(status).equals(200)
      expect(body.person.userId).equals(userIdOfGumbo(DIVISION_MEMBER))
      expect(body.context).includes({ kind: 'league', id: f.leagueA })
      expect(body.sections).deep.equals([])
      expect(body.guardianOf).deep.equals([])
      expect(body.viewer).deep.equals({
        manages: false,
        admin: false,
        self: false
      })
    })

    it('answers 404 for somebody who is not an umpire, and to a reader outside the league', async () => {
      expect((await card(LEAGUE_MEMBER, MEMBER)).status).equals(404)
      // A follower of a team in the league is not accepted into it.
      expect((await card(DIVISION_MEMBER, FOLLOWER)).status).equals(404)
    })

    it('shows a league coach, who manages its people, an umpire off its list as the card alone', async () => {
      const role = makeId('scopeRole')
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: role,
          user_id: userIdOfGumbo(ASSISTANT),
          scope_type: 'league',
          scope_id: f.leagueA,
          role: 'coach',
          granted_by: userIdOfGumbo(101),
          granted_at: new Date()
        })
        .execute()
      try {
        const { status, body } = await card(DIVISION_MEMBER, ASSISTANT)
        expect(status).equals(200)
        expect(body.viewer.manages).equals(false)
        expect(body.person.userId).equals(userIdOfGumbo(DIVISION_MEMBER))
        // Not the administrator's read: no family, no role sections.
        expect(body.sections).deep.equals([])
        expect(body.guardianOf).deep.equals([])
      } finally {
        await f.h.db.deleteFrom('scope_roles').where('id', '=', role).execute()
      }
    })

    it('opens no card while the league does not manage umpires, but keeps the administrator’s read', async () => {
      await f.h.db
        .updateTable('leagues')
        .set({ umpire_management: false })
        .where('id', '=', f.leagueA)
        .execute()
      try {
        expect((await card(DIVISION_MEMBER, MEMBER)).status).equals(404)
        const admin = await card(DIVISION_MEMBER, 101)
        expect(admin.status).equals(200)
        // No saved filter while the league does not manage umpires, for its
        // administrator or the umpire themselves.
        expect(admin.body).not.to.have.property('umpireAvailability')
        const own = await card(DIVISION_MEMBER, DIVISION_MEMBER)
        expect(own.status).equals(200)
        expect(own.body).not.to.have.property('umpireAvailability')
      } finally {
        await f.h.db
          .updateTable('leagues')
          .set({ umpire_management: true })
          .where('id', '=', f.leagueA)
          .execute()
      }
    })

    it('opens no card for Tess, reading for somebody accepted into the league', async () => {
      const tess: Actor = {
        userId: userIdOfGumbo(MEMBER),
        isAdmin: false,
        viaTess: true,
        scopes: []
      }
      const failure = await personProfile(
        f.h.db,
        undefined,
        tess,
        { kind: 'league', id: f.leagueA },
        userIdOfGumbo(DIVISION_MEMBER)
      ).then(
        () => undefined,
        (error: unknown) => error
      )
      expect(failure).instanceOf(HttpError)
      expect((failure as HttpError).status).equals(404)
    })

    it('keeps the administrator’s read as it was: the role sections, read only', async () => {
      const { status, body } = await card(DIVISION_MEMBER, 101)
      expect(status).equals(200)
      expect(body.sections.length).greaterThan(0)
      expect(body.viewer.manages).equals(false)
    })

    it('carries the umpire’s saved availability to themselves and the league’s administrators alone', async () => {
      const umpire = userIdOfGumbo(DIVISION_MEMBER)
      // Null before one is saved, for the person and for an administrator.
      expect((await card(DIVISION_MEMBER, DIVISION_MEMBER)).body).deep.include({
        umpireAvailability: null
      })
      expect((await card(DIVISION_MEMBER, 101)).body).deep.include({
        umpireAvailability: null
      })
      await f.h.db
        .insertInto('umpire_availability')
        .values({
          user_id: umpire,
          league_id: f.leagueA,
          days: [0, 2],
          from_time: '17:00',
          to_time: '21:00',
          timezone: 'America/Chicago'
        })
        .execute()
      const saved = {
        levels: [],
        days: [0, 2],
        from: '17:00',
        to: '21:00',
        timezone: 'America/Chicago'
      }
      const role = makeId('scopeRole')
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: role,
          user_id: userIdOfGumbo(ASSISTANT),
          scope_type: 'league',
          scope_id: f.leagueA,
          role: 'coach',
          granted_by: userIdOfGumbo(101),
          granted_at: new Date()
        })
        .execute()
      await f.h.db
        .insertInto('league_umpires')
        .values({
          league_id: f.leagueA,
          user_id: userIdOfGumbo(LEAGUE_MEMBER),
          granted_by: userIdOfGumbo(101)
        })
        .execute()
      try {
        for (const viewer of [DIVISION_MEMBER, 101]) {
          const { status, body } = await card(DIVISION_MEMBER, viewer)
          expect(status, String(viewer)).equals(200)
          expect(body.umpireAvailability).deep.equals(saved)
        }
        // A coach, an accepted member, a guardian, another umpire and an
        // administrator of another league read no filter.
        for (const viewer of [
          ASSISTANT,
          MEMBER,
          GUARDIAN,
          LEAGUE_MEMBER,
          102
        ]) {
          const { status, body } = await card(DIVISION_MEMBER, viewer)
          if (status === 200)
            expect(body, String(viewer)).not.to.have.property(
              'umpireAvailability'
            )
          else expect(status, String(viewer)).equals(404)
        }
        // A division or team profile never carries it.
        for (const path of [
          `/divisions/${f.divisionA}/people/${umpire}`,
          `/teams/${f.teamA}/people/${userIdOfGumbo(COACH)}`
        ]) {
          const { status, body } = await call('GET', path, 101)
          expect(status, path).equals(200)
          expect(body, path).not.to.have.property('umpireAvailability')
        }
        // Once the role is gone, the administrator reads it no more: off the
        // list the profile is gone, and on it (a league member) the field
        // is. The person still reads their own.
        await f.h.db
          .insertInto('umpire_availability')
          .values({
            user_id: userIdOfGumbo(LEAGUE_MEMBER),
            league_id: f.leagueA,
            timezone: 'America/Chicago',
            days: [5]
          })
          .execute()
        expect(
          (await card(LEAGUE_MEMBER, 101)).body.umpireAvailability
        ).deep.include({ days: [5] })
        await f.h.db
          .deleteFrom('league_umpires')
          .where('league_id', '=', f.leagueA)
          .where('user_id', 'in', [umpire, userIdOfGumbo(LEAGUE_MEMBER)])
          .execute()
        expect((await card(DIVISION_MEMBER, 101)).status).equals(404)
        const admin = await card(LEAGUE_MEMBER, 101)
        expect(admin.status).equals(200)
        expect(admin.body).not.to.have.property('umpireAvailability')
        expect(
          (await card(DIVISION_MEMBER, DIVISION_MEMBER)).body
        ).deep.include({
          umpireAvailability: saved
        })
      } finally {
        await f.h.db.deleteFrom('scope_roles').where('id', '=', role).execute()
        await f.h.db
          .deleteFrom('league_umpires')
          .where('league_id', '=', f.leagueA)
          .where('user_id', '=', userIdOfGumbo(LEAGUE_MEMBER))
          .execute()
        await f.h.db
          .insertInto('league_umpires')
          .values({
            league_id: f.leagueA,
            user_id: umpire,
            granted_by: userIdOfGumbo(101)
          })
          .onConflict(oc => oc.doNothing())
          .execute()
        await f.h.db
          .deleteFrom('umpire_availability')
          .where('user_id', 'in', [umpire, userIdOfGumbo(LEAGUE_MEMBER)])
          .execute()
      }
    })
  })

  describe('the person profile', function () {
    const profile = async (
      kind: string,
      id: string,
      userId: number,
      viewer: number
    ): Promise<{ status: number; body: PersonProfile }> =>
      await call(
        'GET',
        `/${kind}s/${id}/people/${userIdOfGumbo(userId)}`,
        viewer
      )

    it('shows a team’s profile: the guardian’s child there, and Team, one Division and League sections', async () => {
      const { status, body } = await profile('team', f.teamA, GUARDIAN, COACH)
      expect(status).equals(200)
      expect(body.context).deep.equals({
        kind: 'team',
        id: f.teamA,
        name: 'Demo Hawks'
      })
      expect(body.person).includes({
        userId: userIdOfGumbo(GUARDIAN),
        shortName: 'Pat Neshek',
        // Read in full; the tile hashes the label everyone reads.
        fullName: 'Pat Neshek',
        canHoldRoles: true
      })
      // The coach manages the team's people, so reads the parent on its list
      // in full (`mayViewFullNames`), and the child, their player, too.
      expect(body.guardianOf).deep.equals([
        {
          userId: userIdOfGumbo(PLAYER),
          shortName: 'Alex Young',
          avatarUrl: null,
          teamId: f.teamA
        }
      ])
      const player = await profile('team', f.teamA, PLAYER, COACH)
      expect(player.body.person).includes({
        shortName: 'Alex Young',
        fullName: 'Alex Young'
      })
      expect(body.sections.map(section => section.level)).deep.equals([
        'team',
        'division',
        'league'
      ])
      // One Division section for both of the team's divisions.
      expect(body.sections[1].groups.map(group => group.name)).deep.equals([
        'Demo Playoffs',
        'Demo Regular'
      ])
      expect(body.sections.map(section => section.editable)).deep.equals([
        true,
        false,
        false
      ])
      expect(body.viewer).deep.equals({
        manages: true,
        admin: false,
        self: false
      })
    })

    it('says when the profile is the signed-in person, and when a team membership is a player', async () => {
      const own = await profile('team', f.teamA, SCOREKEEPER, SCOREKEEPER)
      expect(own.status).equals(200)
      expect(own.body.viewer).deep.equals({
        manages: false,
        admin: false,
        self: true
      })
      expect(
        own.body.sections.find(section => section.level === 'team')?.player
      ).equals(false)

      const asCoach = await profile('team', f.teamA, SCOREKEEPER, COACH)
      expect(asCoach.body.viewer).deep.equals({
        manages: true,
        admin: false,
        self: false
      })

      const player = await profile('team', f.teamA, PLAYER, COACH)
      expect(
        player.body.sections.find(section => section.level === 'team')?.player
      ).equals(true)
      expect(
        player.body.sections.find(section => section.level === 'division')
          ?.player
      ).equals(false)

      const alias = 210
      await insertFixtureUsers(f.h.db, {
        id: alias,
        legacyId: 'usr_people_210',
        display_name: 'Sandy Alias',
        first_name: 'Sandy',
        last_name: 'Alias',
        login_enabled: false
      })
      await f.h.db
        .updateTable('users')
        .set({ merged_into: userIdOfGumbo(SCOREKEEPER) })
        .where('id', '=', userIdOfGumbo(alias))
        .execute()
      const kept = (
        await teamRoster(f.h.db, undefined, f.teamA, false, {
          userId: userIdOfGumbo(alias),
          isAdmin: false
        })
      ).find(row => row.userId === userIdOfGumbo(SCOREKEEPER))
      expect(kept?.self).equals(true)
    })

    it('reads what is held at each level, and a follower as a follower', async () => {
      const coach = await profile('team', f.teamA, COACH, 101)
      expect(coach.body.sections[0]).includes({ member: true, follower: false })
      expect(coach.body.sections[0].roles).deep.equals(['coach'])
      expect(coach.body.viewer).deep.equals({
        manages: true,
        admin: true,
        self: false
      })
      const admin = await profile('team', f.teamA, 101, COACH)
      // The earlier leave removed the direct team grant; parent roles remain.
      expect(admin.body.sections.map(section => section.roles)).deep.equals([
        [],
        ['admin'],
        ['admin']
      ])
      const follower = await profile('division', f.divisionA, FOLLOWER, 101)
      expect(follower.body.sections.map(section => section.level)).deep.equals([
        'division',
        'league'
      ])
      expect(follower.body.sections[0]).includes({
        follower: true,
        member: false
      })
      expect(
        follower.body.sections.map(section => section.editable)
      ).deep.equals([true, false])
      const quiet = await profile('team', f.teamA, NO_LOGIN, COACH)
      expect(quiet.body.person.canHoldRoles).equals(false)
    })

    it('finds a guardian’s child on any team of the division or the league', async () => {
      const division = await profile('division', f.divisionA, GUARDIAN, 101)
      expect(division.body.guardianOf.map(child => child.userId)).deep.equals(
        [PLAYER].map(userIdOfGumbo)
      )
      const league = await profile('league', f.leagueA, GUARDIAN, 101)
      expect(league.body.sections.map(section => section.level)).deep.equals([
        'league'
      ])
      expect(league.body.guardianOf.map(child => child.teamId)).deep.equals([
        f.teamA
      ])
      // Not in another league's.
      await f.h.db
        .insertInto('league_members')
        .values({
          id: makeId('leagueMember'),
          user_id: userIdOfGumbo(GUARDIAN),
          league_id: f.leagueB
        })
        .execute()
      const elsewhere = await profile('league', f.leagueB, GUARDIAN, 102)
      expect(elsewhere.status).equals(200)
      expect(elsewhere.body.guardianOf).deep.equals([])
    })

    it('opens only for the level’s administrators, coaches and assistants, and the person', async () => {
      expect((await profile('team', f.teamA, GUARDIAN, MEMBER)).status).equals(
        404
      )
      expect(
        (await profile('team', f.teamA, GUARDIAN, SCOREKEEPER)).status
      ).equals(404)
      expect(
        (await profile('division', f.divisionA, GUARDIAN, COACH)).status
      ).equals(404)
      const own = await profile('team', f.teamA, MEMBER, MEMBER)
      expect(own.status).equals(200)
      expect(own.body.viewer.manages).equals(false)
      expect(own.body.sections.every(section => !section.editable)).equals(true)
      // Somebody on no list of the team.
      expect((await profile('team', f.teamA, 102, COACH)).status).equals(404)
      expect((await profile('team', f.teamA, 999999, COACH)).status).equals(404)
      expect((await profile('team', 'tem_nowhere', MEMBER, 105)).status).equals(
        404
      )
    })
  })

  describe('taking somebody off a team', function () {
    const teamRoles = async (userId: number): Promise<string[]> =>
      (
        await f.h.db
          .selectFrom('scope_roles')
          .select('role')
          .where('user_id', '=', userIdOfGumbo(userId))
          .where('scope_type', '=', 'team')
          .where('scope_id', '=', f.teamA)
          .execute()
      )
        .map(row => row.role)
        .sort()
    const onTeam = async (userId: number): Promise<boolean> =>
      (await f.h.db
        .selectFrom('memberships')
        .select('id')
        .where('team_id', '=', f.teamA)
        .where('user_id', '=', userIdOfGumbo(userId))
        .executeTakeFirst()) != null

    // Last in the suite: Alex leaves the Hawks.
    it('lets only the team’s administrators take off a player who can sign in, with every role they hold there', async () => {
      expect((await role('PUT', PLAYER, 'scorekeeper', 101)).status).equals(200)
      expect((await role('PUT', PLAYER, 'videographer', COACH)).status).equals(
        200
      )
      expect(await teamRoles(PLAYER)).deep.equals([
        'scorekeeper',
        'videographer'
      ])
      const remove = async (
        actor: number
      ): Promise<{ status: number; body: any }> =>
        await call(
          'DELETE',
          `/manage/team/${f.teamA}/people/${userIdOfGumbo(PLAYER)}`,
          actor
        )
      // Not the team's coach or assistant, nor anybody else on it.
      for (const actor of [COACH, ASSISTANT, SCOREKEEPER, MEMBER, GUARDIAN])
        expect((await remove(actor)).status, String(actor)).equals(404)
      expect(await onTeam(PLAYER)).equals(true)
      // A manager's membership makes an administrator of the team.
      await f.h.db
        .updateTable('memberships')
        .set({ role: 'manager' })
        .where('team_id', '=', f.teamA)
        .where('user_id', '=', userIdOfGumbo(MEMBER))
        .execute()
      const gone = await remove(MEMBER)
      expect(gone.status).equals(200)
      expect(gone.body).deep.equals({ removed: true })
      expect(await onTeam(PLAYER)).equals(false)
      expect(await teamRoles(PLAYER)).deep.equals([])
      // Off the roster.
      const roster = await call('GET', `/teams/${f.teamA}/roster`, 101)
      expect(
        (roster.body as RosterEntry[]).map(entry => entry.userId)
      ).not.includes(userIdOfGumbo(PLAYER))
      // Their guardian still guards them; that is not the team's.
      const links = await f.h.db
        .selectFrom('user_links')
        .select('user_id')
        .where('related_user_id', '=', userIdOfGumbo(PLAYER))
        .execute()
      expect(links.map(link => link.user_id)).deep.equals(
        [GUARDIAN].map(userIdOfGumbo)
      )
      expect((await remove(101)).body).deep.equals({ removed: false })
    })
  })
})
