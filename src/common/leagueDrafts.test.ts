import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type DraftBoard,
  type DraftPickOrder,
  type DraftTeam,
  mayPickOnTurn,
  teamOnTurn
} from './leagueDrafts'

function turns(teams: string[], picks: number, order: DraftPickOrder): string {
  return Array.from({ length: picks }, (_, i) =>
    teamOnTurn(teams, i, order)
  ).join('')
}

describe('teamOnTurn', function () {
  it('runs every other snake round from the last team back to the first', function () {
    expect(turns(['1', '2', '3', '4'], 10, 'snake')).eq('1234432112')
    expect(turns(['A', 'B', 'C'], 9, 'snake')).eq('ABCCBAABC')
  })

  it('starts every round robin round with the first team', function () {
    expect(turns(['1', '2', '3', '4'], 10, 'round_robin')).eq('1234123412')
    expect(turns(['A', 'B', 'C'], 7, 'round_robin')).eq('ABCABCA')
  })

  it('gives every pick to a single team and none without teams', function () {
    expect(turns(['solo'], 3, 'snake')).eq('solosolosolo')
    expect(teamOnTurn<string>([], 0, 'snake')).eq(undefined)
    expect(teamOnTurn<string>([], 5, 'round_robin')).eq(undefined)
  })
})

describe('mayPickOnTurn', function () {
  type Board = Parameters<typeof mayPickOnTurn>[0]
  function board(
    team: Partial<DraftTeam>,
    more: Partial<Pick<DraftBoard, 'state' | 'canAdmin'>> = {}
  ): Board {
    return {
      state: 'live',
      canAdmin: false,
      nextTeamId: 'hawks',
      teams: [
        {
          teamId: 'eagles',
          name: 'Eagles',
          managerId: 'ed',
          managerName: 'Ed',
          allowProxy: true
        },
        {
          teamId: 'hawks',
          name: 'Hawks',
          managerId: 'lou',
          managerName: 'Lou',
          allowProxy: false,
          ...team
        }
      ],
      ...more
    }
  }
  const manager = { mayPick: true, proxy: false }
  const proxy = { mayPick: true, proxy: true }
  const none = { mayPick: false, proxy: false }

  it('lets the manager of the team on the turn pick for it', function () {
    expect(mayPickOnTurn(board({}), 'lou')).deep.eq(manager)
    // An admin who manages the team picks as its manager, not as a proxy.
    expect(mayPickOnTurn(board({}, { canAdmin: true }), 'lou')).deep.eq(manager)
  })

  it('lets an admin pick as a proxy when the team allows one', function () {
    expect(
      mayPickOnTurn(board({ allowProxy: true }, { canAdmin: true }), 'ada')
    ).deep.eq(proxy)
  })

  it('lets an admin pick as a proxy for a team left without a manager', function () {
    // As after its head coach is removed mid-draft, with no proxy allowed.
    const orphan = { managerId: null, managerName: null }
    expect(mayPickOnTurn(board(orphan, { canAdmin: true }), 'ada')).deep.eq(
      proxy
    )
    expect(mayPickOnTurn(board(orphan), 'ada')).deep.eq(none)
  })

  it('keeps an admin off a team that has its manager and no proxy', function () {
    expect(mayPickOnTurn(board({}, { canAdmin: true }), 'ada')).deep.eq(none)
  })

  it('keeps a non-admin who is not the manager off the turn', function () {
    expect(mayPickOnTurn(board({}), 'ed')).deep.eq(none)
    expect(mayPickOnTurn(board({ allowProxy: true }), 'ada')).deep.eq(none)
  })

  it('offers no pick on a board that is not live or has no turn', function () {
    for (const state of ['setup', 'paused', 'finished', 'published'] as const)
      for (const userId of ['lou', 'ada']) {
        const b = board({ allowProxy: true }, { state, canAdmin: true })
        expect(mayPickOnTurn(b, userId), state + ' ' + userId).deep.eq(none)
      }
    const done = { ...board({}, { canAdmin: true }), nextTeamId: null }
    expect(mayPickOnTurn(done, 'lou')).deep.eq(none)
  })

  it('offers no pick without a signed-in user, even to a team without a manager', function () {
    const orphan = { managerId: null, managerName: null, allowProxy: true }
    expect(mayPickOnTurn(board(orphan), null)).deep.eq(none)
    expect(mayPickOnTurn(board(orphan, { canAdmin: true }), null)).deep.eq(none)
  })
})
