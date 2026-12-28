import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { ROLES } from '../../common/roles'
import { withQueryReplies } from '../../test/queryReplies'
import type { RoleScopes, ScopeSet } from '../access'
import { mayShareGame } from './mayShare'

const game = { homeTeamId: 'tem_home', awayTeamId: 'tem_away' }
const actor = { userId: 'usr_asker', isAdmin: false }

/** What somebody holds: `role`, where given, on `teamId` and nowhere else. */
function holding(
  role?: (typeof ROLES)[number],
  teamId = '',
  isAdmin = false
): RoleScopes {
  const sets = Object.fromEntries(
    ROLES.map((name): [string, ScopeSet] => [
      name,
      {
        leagueIds: new Set(),
        divisionIds: new Set(),
        teamIds: new Set(name === role ? [teamId] : [])
      }
    ])
  ) as Record<(typeof ROLES)[number], ScopeSet>
  return { ...sets, isAdmin }
}

/** The teams each row plays on, and whom each row is guardian of. */
interface World {
  plays?: Record<string, string>
  guards?: Record<string, string>
}

/** Asks with these roles already read, and tells what else was read. */
async function ask(
  roles: RoleScopes,
  world: World = {}
): Promise<{ answer: boolean; tables: string[] }> {
  const tables: string[] = []
  let answer = false
  const wanted = (query: CompiledQuery): string[] =>
    query.parameters.flatMap(each =>
      Array.isArray(each) ? (each as string[]) : []
    )
  await withQueryReplies(
    query => {
      if (query.sql.includes('from "memberships"')) {
        tables.push('memberships')
        return wanted(query).flatMap(userId =>
          world.plays?.[userId] == null
            ? []
            : [{ user_id: userId, team_id: world.plays[userId] }]
        )
      }
      if (query.sql.includes('from "user_links"')) {
        tables.push('user_links')
        return wanted(query).flatMap(userId =>
          world.guards?.[userId] == null
            ? []
            : [{ user_id: userId, related_user_id: world.guards[userId] }]
        )
      }
      // Nobody here has been merged into anybody.
      tables.push('people')
      return wanted(query).map(id => ({ start: id, survivor: id, id }))
    },
    async db => {
      answer = await mayShareGame(db, actor, game, roles)
    }
  )
  return { answer, tables }
}

describe('who may share a game', () => {
  it('answers from the roles alone for whoever holds one on either team', async () => {
    for (const role of ROLES)
      for (const teamId of [game.homeTeamId, game.awayTeamId])
        expect(
          await ask(holding(role, teamId)),
          `${role} ${teamId}`
        ).deep.equals({ answer: true, tables: [] })
    expect(await ask(holding(undefined, '', true))).deep.equals({
      answer: true,
      tables: []
    })
  })

  it('asks where they play, and then where whoever they guard plays', async () => {
    const none = holding('coach', 'tem_other')
    const player = await ask(none, { plays: { usr_asker: 'tem_away' } })
    expect(player.answer).equals(true)
    expect(player.tables).not.includes('user_links')
    const guardian = await ask(none, {
      plays: { usr_asker: 'tem_other', usr_child: 'tem_home' },
      guards: { usr_asker: 'usr_child' }
    })
    expect(guardian.answer).equals(true)
    expect(
      (
        await ask(none, {
          plays: { usr_child: 'tem_other' },
          guards: { usr_asker: 'usr_child' }
        })
      ).answer
    ).equals(false)
    expect((await ask(none)).answer).equals(false)
  })

  it('reads the roles itself when it is given none, and nothing for nobody', async () => {
    let read = 0
    await withQueryReplies(
      () => {
        read += 1
        return []
      },
      async db => {
        expect(await mayShareGame(db, undefined, game)).equals(false)
        expect(read).equals(0)
      }
    )
    await withQueryReplies(
      query =>
        query.sql.includes('from "users"')
          ? [
              {
                id: actor.userId,
                is_admin: true,
                disabled_at: null,
                merged_into: null
              }
            ]
          : [],
      async db => {
        expect(await mayShareGame(db, actor, game)).equals(true)
      }
    )
  })
})
