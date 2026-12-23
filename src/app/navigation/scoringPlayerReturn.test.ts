import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  isScoringPlayerChild,
  isScoringPlayerReturn,
  originIn,
  sameScoringPlayer,
  stepsToScoring
} from './scoringPlayerReturn'
const origin = { gameId: 'game_fixture', userId: '100', teamId: 'away' }
describe('scoring player visit boundaries', function () {
  it('accepts only the retained game and player/team, including their own tabs and filters', function () {
    expect(
      isScoringPlayerReturn(
        { name: 'scoreGame', gameId: origin.gameId },
        origin
      )
    ).equals(true)
    expect(
      isScoringPlayerReturn({ name: 'scoreGame', gameId: 'other' }, origin)
    ).equals(false)
    expect(isScoringPlayerReturn({ name: 'home' }, origin)).equals(false)
    expect(
      isScoringPlayerReturn({ name: 'scoreGame', gameId: origin.gameId })
    ).equals(false)
    for (const tab of ['settings', 'stats', 'videos', 'walkup'] as const)
      expect(
        isScoringPlayerChild(
          {
            name: 'player',
            userId: '100',
            onTeam: 'away',
            tab,
            teamId: 'other'
          },
          origin
        )
      ).equals(true)
    for (const route of [
      { name: 'player' as const, userId: '100', onTeam: 'home' },
      { name: 'player' as const, userId: '200', onTeam: 'away' },
      { name: 'home' as const }
    ])
      expect(isScoringPlayerChild(route, origin)).equals(false)
    expect(
      isScoringPlayerChild({ name: 'player', userId: '100', onTeam: 'away' })
    ).equals(false)
  })

  it('counts the steps back to scoring, never less than one', function () {
    expect(stepsToScoring(1, 0)).equals(1)
    expect(stepsToScoring(5, 2)).equals(3)
    expect(stepsToScoring(5)).equals(1)
    expect(stepsToScoring(2, 2)).equals(1)
    expect(stepsToScoring(2, 4)).equals(1)
  })

  it("reads an origin only beneath the entry's own index", function () {
    expect(originIn({ tsRouteIndex: 1, tsScoringOrigin: 0 })).equals(0)
    expect(originIn({ tsRouteIndex: 5, tsScoringOrigin: 4 })).equals(4)
    for (const state of [
      null,
      undefined,
      'state',
      {},
      { tsRouteIndex: 3 },
      { tsScoringOrigin: 0 },
      { tsRouteIndex: 3, tsScoringOrigin: '1' },
      { tsRouteIndex: 3, tsScoringOrigin: 1.5 },
      { tsRouteIndex: 3, tsScoringOrigin: -1 },
      { tsRouteIndex: 3, tsScoringOrigin: 3 },
      { tsRouteIndex: 3, tsScoringOrigin: 4 }
    ])
      expect(originIn(state), JSON.stringify(state)).equals(undefined)
  })

  it("knows one player's page on any tab or filter, beside the same team", function () {
    const page = {
      name: 'player' as const,
      userId: '100',
      onTeam: 'away',
      tab: 'settings' as const
    }
    for (const same of [
      page,
      { ...page, tab: undefined },
      { ...page, tab: 'stats' as const, year: 2026, teamId: 'other' }
    ])
      expect(sameScoringPlayer(page, same)).equals(true)
    for (const other of [
      { ...page, userId: '200' },
      { ...page, onTeam: 'home' },
      { ...page, onTeam: undefined },
      { name: 'home' as const }
    ]) {
      expect(sameScoringPlayer(page, other)).equals(false)
      expect(sameScoringPlayer(other, page)).equals(false)
    }
    const teamless = { ...page, onTeam: undefined }
    expect(sameScoringPlayer(teamless, teamless)).equals(false)
  })
})
