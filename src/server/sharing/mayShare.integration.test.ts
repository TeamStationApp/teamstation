import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { type Role, ROLES } from '../../common/roles'
import { userIdOfGumbo } from '../../common/userId'
import {
  type GuardianFixture,
  guardianFixture
} from '../../test/guardianFixture'
import { recordStatements } from '../../test/pgStatements'
import { roleScopes } from '../access'
import { atomic } from '../db/atomic'
import { grantGame } from './gameAccess'
import { mayShareGame } from './mayShare'

/**
 * Who may share a game, on `guardianFixture`'s `guardian-game-1`: Demo Hawks,
 * in Demo Regular of Demo League A, at home to Demo Visitors, who stand alone.
 * Hank Majeski (208) runs another team and nothing here, so whatever he is
 * given is all he has. Alfonso (201) plays for the Hawks, and Tim Raines (106)
 * is his guardian.
 */
describe('who may share a game', function () {
  this.timeout(120000)

  const SOMEBODY = 208
  const somebody = userIdOfGumbo(SOMEBODY)
  const PLAYER = 201
  let f: GuardianFixture
  let game: { id: string; homeTeamId: string; awayTeamId: string }

  before(async function () {
    f = await guardianFixture()
    game = {
      id: f.games[0].id,
      homeTeamId: f.teamA,
      awayTeamId: f.standaloneTeam
    }
  })
  after(async function () {
    await f?.h.close()
  })

  const may = async (id: number, isAdmin = false): Promise<boolean> =>
    await mayShareGame(f.h.db, { userId: userIdOfGumbo(id), isAdmin }, game)
  const offered = async (id: number | null): Promise<unknown> => {
    const answer = await f.h.request('GET', `/games/${game.id}`, undefined, id)
    expect(answer.status).equals(200)
    return ((await answer.json()) as { canShare: unknown }).canShare
  }
  /** Whether he may while a member of this team, and is offered it. */
  const withMembership = async (
    teamId: string,
    isPlayer: boolean
  ): Promise<[boolean, unknown]> => {
    const id = makeId('membership')
    await f.h.db
      .insertInto('memberships')
      .values({
        id,
        user_id: somebody,
        team_id: teamId,
        role: 'member',
        is_player: isPlayer
      })
      .execute()
    try {
      return [await may(SOMEBODY), await offered(SOMEBODY)]
    } finally {
      await f.h.db.deleteFrom('memberships').where('id', '=', id).execute()
    }
  }
  const withRole = async (
    scopeType: 'league' | 'division' | 'team',
    scopeId: string,
    role: Role
  ): Promise<[boolean, unknown]> => {
    const id = makeId('scopeRole')
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id,
        user_id: somebody,
        scope_type: scopeType,
        scope_id: scopeId,
        role,
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    try {
      return [await may(SOMEBODY), await offered(SOMEBODY)]
    } finally {
      await f.h.db.deleteFrom('scope_roles').where('id', '=', id).execute()
    }
  }

  it('lets everybody who holds any role on either team, however it reaches them', async function () {
    for (const role of ROLES)
      for (const [type, id] of [
        ['team', f.teamA],
        ['division', f.divisionA],
        ['league', f.leagueA],
        ['team', f.standaloneTeam]
      ] as const)
        expect(
          await withRole(type, id, role),
          `${role} of ${type}`
        ).deep.equals([true, true])
    // A role somewhere else is a role on neither team.
    expect(await withRole('division', f.playoffs, 'admin')).deep.equals([
      false,
      false
    ])
  })

  it('lets a site administrator, a player of either team and a player’s guardian', async function () {
    expect(await may(f.people.siteAdmin, true)).equals(true)
    expect(await offered(f.people.siteAdmin)).equals(true)
    expect(await may(PLAYER)).equals(true)
    for (const team of [f.teamA, f.standaloneTeam])
      expect(await withMembership(team, true)).deep.equals([true, true])
    expect(await may(f.people.guardian)).equals(true)
    expect(await offered(f.people.guardian)).equals(true)
  })

  it('lets nobody who only watches: a spectator, a follower, a former player, somebody let into the game, or signed out', async function () {
    expect(await withMembership(f.teamA, false)).deep.equals([false, false])
    const id = makeId('membership')
    await f.h.db
      .insertInto('division_members')
      .values({
        id,
        user_id: somebody,
        division_id: f.divisionA,
        joined_at: new Date().toISOString()
      })
      .execute()
    try {
      expect(await may(SOMEBODY)).equals(false)
      expect(await offered(SOMEBODY)).equals(false)
    } finally {
      await f.h.db.deleteFrom('division_members').where('id', '=', id).execute()
    }
    expect(await may(f.people.follower)).equals(false)
    expect(await offered(f.people.follower)).equals(false)
    // Who plays on another team of the division, and so sees the game, does
    // not play in it.
    expect(await withMembership(f.teamB, true)).deep.equals([false, false])
    expect(await may(SOMEBODY)).equals(false)
    await atomic(f.h.db, async trx => await grantGame(trx, game.id, somebody))
    try {
      expect(await may(SOMEBODY)).equals(false)
      expect(await offered(SOMEBODY)).equals(false)
    } finally {
      await f.h.db
        .deleteFrom('game_access')
        .where('user_id', '=', somebody)
        .execute()
    }
    expect(await mayShareGame(f.h.db, undefined, game)).equals(false)
    expect(await offered(null)).equals(false)
  })

  it('stops at a guardian whose player has left', async function () {
    const played = await f.h.db
      .selectFrom('memberships')
      .select('id')
      .where('user_id', '=', userIdOfGumbo(PLAYER))
      .where('team_id', '=', f.teamA)
      .executeTakeFirstOrThrow()
    const plays = async (isPlayer: boolean): Promise<void> => {
      await f.h.db
        .updateTable('memberships')
        .set({ is_player: isPlayer })
        .where('id', '=', played.id)
        .execute()
    }
    await plays(false)
    try {
      expect(await may(PLAYER)).equals(false)
      expect(await may(f.people.guardian)).equals(false)
    } finally {
      await plays(true)
    }
    expect(await may(f.people.guardian)).equals(true)
  })

  it('reads no more than it needs: staff cost the game’s page nothing', async function () {
    const extra = async (id: number): Promise<number> => {
      const userId = userIdOfGumbo(id)
      const roles = await roleScopes(f.h.db, userId, false)
      const { result, sent } = await recordStatements(
        async () =>
          await mayShareGame(f.h.db, { userId, isAdmin: false }, game, roles)
      )
      expect(result).equals(true)
      return sent.length
    }
    expect(await extra(f.people.teamCoach)).equals(0)
    // His own rows, and his teams.
    expect(await extra(PLAYER)).equals(2)
    // And whom he guards, their rows, and their teams.
    expect(await extra(f.people.guardian)).equals(5)
  })
})
