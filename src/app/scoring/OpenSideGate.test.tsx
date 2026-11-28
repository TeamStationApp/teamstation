import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import {
  type GameDetail,
  type GameLineupsResponse,
  type SaveLineupsBody,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { find, mount, press, text, unmount } from '../../test/gameFormDom'
import { CachingClient } from '../sync/cachingClient'
import { gameFixture } from './isUnscoredGame.test'
import {
  BOTH_SIDES_TBD,
  CHOOSE_TEAM,
  LINEUP_AGAINST_TBD,
  ONE_SIDE_TBD,
  OPEN_SIDE_CANCEL,
  OPEN_SIDE_OFFLINE,
  OPEN_SIDE_TEXT,
  OpenSideGate,
  SCORE_AGAINST_TBD
} from './OpenSideGate'

const awayOpen: GameDetail = {
  ...gameFixture,
  awayTeamId: null,
  awayTeamName: 'TBD'
}
const bothOpen: GameDetail = {
  ...awayOpen,
  homeTeamId: null,
  homeTeamName: 'TBD'
}

const LINEUPS = {
  digest: 'read-digest'
} as unknown as GameLineupsResponse

/**
 * A client whose lineups reads and saves, and game reads, are counted. The
 * server holds the game as `server` until a lineup is saved, and filled
 * after.
 */
function client(
  save?: () => Promise<void>,
  server: GameDetail = awayOpen
): {
  client: TeamStationClient
  calls: string[]
  saved: SaveLineupsBody[]
} {
  const answer = {
    client: new TeamStationClient({ baseUrl: '/api/v1' }),
    calls: [] as string[],
    saved: [] as SaveLineupsBody[]
  }
  answer.client.gameLineups = async gameId => {
    answer.calls.push(`lineups ${gameId}`)
    return LINEUPS
  }
  answer.client.saveLineups = async (gameId, body) => {
    answer.calls.push(`save ${gameId}`)
    answer.saved.push(body)
    await save?.()
    return LINEUPS
  }
  answer.client.game = async gameId => {
    answer.calls.push(`game ${gameId}`)
    return answer.saved.length > 0 ? { ...gameFixture } : server
  }
  return answer
}

const disabled = (label: string): boolean =>
  find(label)?.getAttribute('aria-disabled') === 'true'

describe('the open-side gate', () => {
  afterEach(async () => {
    await unmount()
  })

  it('says the opponent is TBD, and Score against TBD saves the open side’s empty lineup on the digest read', async () => {
    const held = client()
    const events: string[] = []
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="score"
        onChooseTeam={() => events.push('settings')}
        onFilled={() => events.push('filled')}
        onCancel={() => events.push('cancel')}
      />
    )
    expect(text()).includes(ONE_SIDE_TBD)
    expect(text()).not.includes(BOTH_SIDES_TBD)
    expect(text()).includes(OPEN_SIDE_TEXT.score)
    expect(find(LINEUP_AGAINST_TBD)).equals(undefined)
    await press(SCORE_AGAINST_TBD)
    // The game read online first, still open, then filled and read again.
    expect(held.calls).deep.equals([
      'game g1',
      'lineups g1',
      'save g1',
      'game g1'
    ])
    expect(held.saved).deep.equals([
      {
        side: 'away',
        base: 'read-digest',
        players: [],
        battingOrder: [],
        defense: {}
      }
    ])
    expect(events).deep.equals(['filled'])
  })

  it('says both teams are TBD and saves the home side first', async () => {
    const held = client(undefined, bothOpen)
    await mount(
      <OpenSideGate
        client={held.client}
        game={bothOpen}
        purpose="score"
        onFilled={() => undefined}
        onCancel={() => undefined}
      />
    )
    expect(text()).includes(BOTH_SIDES_TBD)
    // Without a way to Game Settings, no Choose team.
    expect(find(CHOOSE_TEAM)).equals(undefined)
    await press(SCORE_AGAINST_TBD)
    expect(held.saved.map(body => body.side)).deep.equals(['home'])
  })

  it('opens Game Settings with Choose team, and leaves with Cancel, writing nothing', async () => {
    const held = client()
    const events: string[] = []
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="score"
        onChooseTeam={() => events.push('settings')}
        onFilled={() => events.push('filled')}
        onCancel={() => events.push('cancel')}
      />
    )
    await press(CHOOSE_TEAM)
    await press(OPEN_SIDE_CANCEL)
    expect(events).deep.equals(['settings', 'cancel'])
    expect(held.calls).deep.equals([])
  })

  it('shows a refusal’s message and does not open the game', async () => {
    const held = client(async () => {
      throw new HttpError(
        'forbidden',
        'Only a scorekeeper of this game may start scoring it'
      )
    })
    const events: string[] = []
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="score"
        onFilled={() => events.push('filled')}
        onCancel={() => undefined}
      />
    )
    await press(SCORE_AGAINST_TBD)
    expect(text()).includes(
      'Only a scorekeeper of this game may start scoring it'
    )
    expect(events).deep.equals([])
    // Pressed again, the write is tried again.
    expect(disabled(SCORE_AGAINST_TBD)).equals(false)
  })

  it('says to retry a failure with no message', async () => {
    const held = client(async () => {
      throw new Error('')
    })
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="score"
        onFilled={() => undefined}
        onCancel={() => undefined}
      />
    )
    await press(SCORE_AGAINST_TBD)
    expect(text()).includes('That did not work. Retry.')
  })

  it('for a lineup, says so and saves the lineup it is given, on the digest read', async () => {
    const held = client()
    const events: string[] = []
    const home: SaveLineupsBody = {
      side: 'home',
      base: '',
      players: [{ gumboId: 201, fullName: 'Hawk 1', jersey: '1' }],
      battingOrder: [0],
      defense: { P: 0 }
    }
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="lineup"
        lineup={async base => ({ ...home, base })}
        onFilled={() => events.push('filled')}
        onCancel={() => undefined}
      />
    )
    expect(text()).includes(OPEN_SIDE_TEXT.lineup)
    expect(find(SCORE_AGAINST_TBD)).equals(undefined)
    await press(LINEUP_AGAINST_TBD)
    expect(held.saved).deep.equals([{ ...home, base: 'read-digest' }])
    expect(events).deep.equals(['filled'])
  })

  it('saves nothing on a game filled or named since this screen read it, and opens it', async () => {
    // Another phone filled it and set its lineups: a lineup saved now, on
    // the digest read now, would replace them.
    const held = client(undefined, { ...gameFixture })
    const events: string[] = []
    await mount(
      <OpenSideGate
        client={held.client}
        game={awayOpen}
        purpose="lineup"
        lineup={async base => {
          events.push('lineup')
          return {
            side: 'home',
            base,
            players: [],
            battingOrder: [],
            defense: {}
          }
        }}
        onFilled={() => events.push('filled')}
        onCancel={() => undefined}
      />
    )
    await press(LINEUP_AGAINST_TBD)
    expect(held.calls).deep.equals(['game g1'])
    expect(held.saved).deep.equals([])
    expect(events).deep.equals(['filled'])
  })

  it('offline, disables the write and says to go online', async () => {
    const held = client()
    const phone = Object.create(CachingClient.prototype) as CachingClient
    Object.defineProperty(phone, 'offline', { value: true })
    phone.subscribeOffline = () => () => undefined
    phone.gameLineups = async () => {
      held.calls.push('lineups')
      return LINEUPS
    }
    await mount(
      <OpenSideGate
        client={phone}
        game={awayOpen}
        purpose="score"
        onFilled={() => undefined}
        onCancel={() => undefined}
      />
    )
    expect(text()).includes(OPEN_SIDE_OFFLINE)
    expect(disabled(SCORE_AGAINST_TBD)).equals(true)
    await press(SCORE_AGAINST_TBD)
    expect(held.calls).deep.equals([])
  })
})
