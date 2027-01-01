import { expect } from 'chai'

import { PLACEHOLDER_HOME } from '../../../src/app/practice/placeholderTeams'
import { starters, writesGameData } from './practiceGame'

const row = (
  method: string,
  path: string
): Parameters<typeof writesGameData>[0] => ({
  at: 1,
  method,
  path
})

describe('e2e practice game', function () {
  it('counts every write to the API but the page views', function () {
    expect(writesGameData(row('POST', '/api/v1/games/1/events'))).equals(true)
    expect(writesGameData(row('PUT', '/api/v1/teams/1/roster'))).equals(true)
    expect(writesGameData(row('DELETE', '/api/v1/games/1'))).equals(true)
    expect(writesGameData(row('GET', '/api/v1/teams/1/roster'))).equals(false)
    expect(writesGameData(row('POST', '/api/v1/analytics/events'))).equals(
      false
    )
    expect(writesGameData(row('POST', '/elsewhere'))).equals(false)
  })
  it('stands a team’s first nine each where his own positions say', function () {
    for (const { spot, name } of starters(PLACEHOLDER_HOME)) {
      const player = PLACEHOLDER_HOME.roster.find(
        each => each.shortName === name
      )
      expect(player?.positions, name).includes(spot)
    }
  })
})
