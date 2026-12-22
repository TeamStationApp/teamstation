import { expect } from 'chai'
import { describe, it } from 'mocha'

import { emptyAdvancedStats } from '../../common/advancedStats'
import { emptyStatExtras } from '../../common/statExtras'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import { playerSplits } from './playerSplits'

/** A database that answers every query with the one game. */
const oneGame = new Proxy(
  {},
  {
    get(unused, key): unknown {
      if (key === 'execute') {
        return async () => [
          {
            id: 'gam_1',
            homeTeamId: 'tem_home',
            awayTeamId: 'tem_away',
            homeName: 'Hawks',
            awayName: 'Ravens'
          }
        ]
      }
      return () => oneGame
    }
  }
)

const line = (teamId: string, teamName: string): any => ({
  gameId: 'gam_1',
  teamId,
  teamName,
  divisionName: 'Spring',
  startAt: new Date('2026-05-16T18:00:00Z'),
  pa: 4,
  ab: 4,
  h: 1
})

describe('a player’s split rows', function () {
  it('keeps a pool player’s lines for both sides of a game as a row each, labelled by its own side', async function () {
    const splits = await playerSplits(
      oneGame as any,
      [line('tem_home', 'Hawks'), line('tem_away', 'Ravens')],
      'game'
    )
    expect(
      splits.batting.map(({ split }) => [
        split.teamName,
        split.opponentName,
        split.home
      ])
    ).to.have.deep.members([
      ['Hawks', 'Ravens', true],
      ['Ravens', 'Hawks', false]
    ])
    expect(splits.batting.map(row => row.line.ab)).deep.equals([4, 4])
  })

  it('gives each split’s rates its MBA when the flags ask, over that split’s MBA games', async function () {
    const rows = [
      {
        ...line('tem_home', 'Hawks'),
        userId: 'usr_1',
        mbaGame: true,
        extra: { roe: 1 }
      },
      {
        ...line('tem_away', 'Ravens'),
        userId: 'usr_1',
        mbaGame: false,
        extra: { roe: 1 }
      }
    ]
    const flagged = await playerSplits(oneGame as any, rows, 'game', {
      ...BASEBALL_STAT_FLAGS,
      mba: true
    })
    expect(
      flagged.batting.map(row => [row.split.teamName, row.line.rates.mba])
    ).to.have.deep.members([
      ['Hawks', 0.5],
      ['Ravens', undefined]
    ])
    const baseball = await playerSplits(oneGame as any, rows, 'game')
    expect(baseball.batting.map(row => row.line.rates.mba)).deep.equals([
      undefined,
      undefined
    ])
  })

  it('has LBFP on game rows alone, and advanced figures only when asked', async function () {
    const advanced = emptyAdvancedStats()
    advanced.batting.qab = 2
    advanced.pitching.fps = 3
    const row = {
      ...line('tem_home', 'Hawks'),
      userId: 'usr_1',
      ci: 0,
      pitchBf: 5,
      extra: { ...emptyStatExtras(), lbfp: 31 },
      advancedBatting: advanced.batting,
      advancedPitching: advanced.pitching
    }
    const games = await playerSplits(oneGame as any, [row], 'game')
    expect(games.pitching[0].line.lbfp).equals(31)
    expect(games.pitching[0].line).not.has.property('advanced')
    expect(games.batting[0].line).not.has.property('advanced')

    const teams = await playerSplits(
      oneGame as any,
      [row],
      'team',
      BASEBALL_STAT_FLAGS,
      true
    )
    expect(teams.pitching[0].line).not.has.property('lbfp')
    expect(teams.pitching[0].line.advanced?.fps).equals(3)
    expect(teams.batting[0].line.advanced?.qab).equals(2)

    // Merged from two ids who both pitched in the game: one line, no figure.
    const merged = await playerSplits(oneGame as any, [row, row], 'game')
    expect(merged.pitching).to.have.length(1)
    expect(merged.pitching[0].line.lbfp).equals(null)
  })
})
