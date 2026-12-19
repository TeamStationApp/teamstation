import { expect } from 'chai'
import { describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import {
  forgetGameRulesWrites,
  gameRulesReadOptions,
  noteGameRulesMove,
  noteGameRulesWrite,
  onGameRulesWrite
} from './gameRulesWrites'

describe('Game Rules writes', () => {
  it('reads from the server once a write is stored, per client, until the session ends', () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const other = new TeamStationClient({ baseUrl: '/api/v1' })
    expect(gameRulesReadOptions(client)).equals(undefined)
    noteGameRulesWrite(client)
    expect(gameRulesReadOptions(client)).deep.equals({ fromServer: true })
    expect(gameRulesReadOptions(other)).equals(undefined)
    forgetGameRulesWrites(client)
    expect(gameRulesReadOptions(client)).equals(undefined)
  })

  it('tells each listener of a write through its client, until it stops listening', () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const other = new TeamStationClient({ baseUrl: '/api/v1' })
    let heard = 0
    const stop = onGameRulesWrite(client, () => {
      heard++
    })
    noteGameRulesWrite(client)
    noteGameRulesWrite(other)
    expect(heard).equals(1)
    stop()
    noteGameRulesWrite(client)
    expect(heard).equals(1)
  })

  it('tells listeners of a division moved between levels, with reads asking as before', () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    let heard = 0
    const stop = onGameRulesWrite(client, () => {
      heard++
    })
    noteGameRulesMove(client)
    expect(heard).equals(1)
    expect(gameRulesReadOptions(client)).equals(undefined)
    stop()
  })
})
