import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { type GameDivision, TeamStationClient } from '../../common/api'
import { asGameScheduling } from '../../common/gameApprovals'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import {
  fill,
  find,
  mount as mountElement,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { GameFormScreen, type GameSettingsResult } from './GameFormScreen'

/**
 * Counts in on Game Settings: a game between teams of two divisions counts
 * in either team's division, chosen here until the first pitch, and a saved
 * swap offers to follow the new home team's.
 */

const home = asPublicGroup({
  id: 'team_home',
  kind: 'team',
  name: 'Demo Hawks',
  imageUrl: null,
  locality: {
    city: 'Demo City',
    region: 'Demo Region',
    country: 'US',
    timezone: 'UTC',
    placeId: null
  }
})
const away = asPublicGroup({ ...home, id: 'team_away', name: 'Demo Eagles' })
const north = { divisionId: 'division_north', name: 'Demo North' }
const south = { divisionId: 'division_south', name: 'Demo South' }
const game = {
  homeTeamId: home.id,
  awayTeamId: away.id,
  divisionId: north.divisionId,
  startAt: '2027-03-02T18:00:00.000Z',
  timezone: 'UTC',
  exhibition: false,
  venue: 'Demo Field',
  outsideTournament: null,
  status: 'scheduled' as const
}

/** Where the Hawks-at-home game counts: North, the Hawks', or South. */
function answer(fields: Partial<GameDivision> = {}): GameDivision {
  return {
    divisionId: north.divisionId,
    options: [
      { ...north, teamId: home.id },
      { ...south, teamId: away.id }
    ],
    canMove: true,
    movable: true,
    ...fields
  }
}

interface Fixture {
  client: TeamStationClient
  saved: GameSettingsResult[]
  moves: Array<[string, string]>
  reads: string[]
  swaps: unknown[]
  /** What each read of the division answers, in turn; the last one stays. */
  divisions: Array<GameDivision | Error>
}

function fixture(divisions: Array<GameDivision | Error> = [answer()]): Fixture {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const f: Fixture = {
    client,
    saved: [],
    moves: [],
    reads: [],
    swaps: [],
    divisions
  }
  let scheduled = 0
  client.gameScheduling = async () => {
    scheduled += 1
    return asGameScheduling({
      game,
      version: String(scheduled).repeat(64),
      canPropose: true,
      withdrawTeamIds: [home.id],
      administeredTeamIds: [home.id],
      canSwap: true,
      plays: { atBats: 0, innings: 0, playsDigest: 'digest', generation: 3 }
    })
  }
  client.group = async ref =>
    asGroupDetail({
      nonMemberView: false,
      group: [home, away].find(group => group.id === ref.id) ?? home,
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage: true
    })
  client.ownGroups = async () => [home]
  client.gameDivision = async gameId => {
    f.reads.push(gameId)
    const next = f.divisions.length > 1 ? f.divisions.shift()! : f.divisions[0]
    if (next instanceof Error) throw next
    return next
  }
  client.moveGameDivision = async (gameId, divisionId) => {
    f.moves.push([gameId, divisionId])
    return answer({ divisionId })
  }
  client.swapGameSides = async (_gameId, read) => {
    f.swaps.push(read)
    return {
      homeTeamId: away.id,
      awayTeamId: home.id,
      generation: 3,
      reset: { atBats: 0, innings: 0 },
      lineupsDigest: 'swapped'
    }
  }
  return f
}

async function mount(f: Fixture): Promise<void> {
  await mountElement(
    <GameFormScreen
      client={f.client}
      mode={{ kind: 'edit', gameId: 'game_demo' }}
      onSaved={result => f.saved.push(result)}
      onCancel={() => {}}
    />
  )
  await settle()
}

function choice(name: string): HTMLElement {
  const found = find(`Counts in ${name}`)
  expect(found, name).not.equals(undefined)
  return found!
}
const checked = (name: string): boolean =>
  choice(name).getAttribute('aria-checked') === 'true'
const disabled = (label: string): boolean =>
  find(label)?.getAttribute('aria-disabled') === 'true'

const FIRST_PITCH = 'Counts in can change only before the first pitch.'
const UNSAVED =
  'Save or cancel your changes before changing where this game counts.'
const PROMPT = "Move this game to Demo Eagles's division too?"
const SWAPPED = 'Home and away swapped: Demo Eagles vs Demo Hawks'

describe('Counts in on Game Settings', () => {
  afterEach(unmount)

  it('shows both divisions, the home team’s first, with the game’s selected', async () => {
    const f = fixture()
    await mount(f)
    expect(f.reads).deep.equals(['game_demo'])
    expect(text()).includes('Counts in')
    const radios = [
      ...document.querySelectorAll<HTMLElement>('[role="radio"]')
    ].map(node => node.getAttribute('aria-label'))
    expect(radios).deep.equals(['Counts in Demo North', 'Counts in Demo South'])
    expect(checked('Demo North')).equals(true)
    expect(checked('Demo South')).equals(false)
    expect(disabled('Counts in Demo South')).equals(false)
    expect(text()).not.includes(FIRST_PITCH)
    expect(text()).not.includes(UNSAVED)
  })

  for (const [what, read] of [
    ['one option', answer({ options: [{ ...north, teamId: home.id }] })],
    [
      'both options in one division',
      answer({
        options: [
          { ...north, teamId: home.id },
          { ...north, teamId: away.id }
        ]
      })
    ],
    ['no option', answer({ divisionId: null, options: [] })],
    ['a failed read', new Error('Demo division read failed')]
  ] as const)
    it(`shows no Counts in for ${what}`, async () => {
      const f = fixture([read])
      await mount(f)
      expect(find('Swap home and away')).not.equals(undefined)
      expect(find('Counts in Demo North')).equals(undefined)
      expect(text()).not.includes('Counts in')
      expect(text()).not.includes('Demo division read failed')
    })

  it('moves the game when the other division is chosen, and reloads it', async () => {
    const f = fixture([answer(), answer({ divisionId: south.divisionId })])
    await mount(f)
    // The division it counts in already asks for nothing.
    await press('Counts in Demo North')
    expect(f.moves).length(0)
    await press('Counts in Demo South')
    await settle()
    expect(f.moves).deep.equals([['game_demo', south.divisionId]])
    expect(f.reads).deep.equals(['game_demo', 'game_demo'])
    expect(checked('Demo South')).equals(true)
    expect(checked('Demo North')).equals(false)
    expect(f.saved).length(0)
  })

  it('keeps the choices read-only after the first pitch, and says why', async () => {
    const f = fixture([answer({ movable: false })])
    await mount(f)
    expect(disabled('Counts in Demo South')).equals(true)
    expect(text()).includes(FIRST_PITCH)
    await press('Counts in Demo South')
    expect(f.moves).length(0)
  })

  it('shows a caller who may not move it where it counts, without a hint', async () => {
    const f = fixture([answer({ canMove: false })])
    await mount(f)
    expect(checked('Demo North')).equals(true)
    expect(disabled('Counts in Demo South')).equals(true)
    expect(disabled('Counts in Demo North')).equals(true)
    expect(text()).not.includes(FIRST_PITCH)
    expect(text()).not.includes(UNSAVED)
    await press('Counts in Demo South')
    expect(f.moves).length(0)
  })

  it('waits for an unsaved change to be saved or undone', async () => {
    const f = fixture()
    await mount(f)
    await fill('Date', '2027-03-05')
    expect(disabled('Counts in Demo South')).equals(true)
    expect(text()).includes(UNSAVED)
    await press('Counts in Demo South')
    expect(f.moves).length(0)
    await fill('Date', '2027-03-02')
    expect(disabled('Counts in Demo South')).equals(false)
    expect(text()).not.includes(UNSAVED)
  })

  it('shows a refused move and keeps the selection', async () => {
    const f = fixture()
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      throw new Error(
        'Only an administrator of Demo South may move a game into it'
      )
    }
    await mount(f)
    await press('Counts in Demo South')
    await settle()
    expect(f.moves).length(1)
    expect(text()).includes(
      'Only an administrator of Demo South may move a game into it'
    )
    expect(checked('Demo North')).equals(true)
    expect(f.reads).length(1)
  })

  it('asks after a saved swap whether the game follows the new home team, and moves it', async () => {
    const f = fixture()
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    expect(f.swaps).length(1)
    expect(f.reads).length(2)
    expect(text()).includes(PROMPT)
    expect(find('Move to Demo South')).not.equals(undefined)
    expect(disabled('Save')).equals(true)
    // Counts in waits for the answer.
    expect(disabled('Counts in Demo South')).equals(true)
    expect(f.saved).length(0)
    await press('Move to Demo South')
    await settle()
    expect(f.moves).deep.equals([['game_demo', south.divisionId]])
    expect(f.saved).deep.equals([
      {
        id: 'game_demo',
        status: 'accepted',
        gameId: 'game_demo',
        notice: `${SWAPPED}. Counts in Demo South.`
      }
    ])
  })

  it('closes with the swap’s notice on Not now, and moves nothing', async () => {
    const f = fixture()
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    await press('Not now')
    expect(f.moves).length(0)
    expect(f.saved).deep.equals([
      {
        id: 'game_demo',
        status: 'accepted',
        gameId: 'game_demo',
        notice: SWAPPED
      }
    ])
  })

  for (const [what, fresh] of [
    ['the fresh read fails', new Error('Demo division read failed')],
    [
      'the new home team plays in the game’s division',
      answer({ divisionId: south.divisionId })
    ],
    ['the caller may not move it', answer({ canMove: false })],
    ['the game has begun', answer({ movable: false })]
  ] as const)
    it(`closes right after the swap when ${what}`, async () => {
      const f = fixture([answer(), fresh])
      await mount(f)
      await press('Swap home and away')
      await press('Save')
      await settle()
      expect(f.swaps).length(1)
      expect(f.reads).length(2)
      expect(text()).not.includes(PROMPT)
      expect(f.moves).length(0)
      expect(f.saved).deep.equals([
        {
          id: 'game_demo',
          status: 'accepted',
          gameId: 'game_demo',
          notice: SWAPPED
        }
      ])
    })

  it('keeps Move and Not now after a refused move from the prompt', async () => {
    const f = fixture()
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      throw new Error(
        'A game can move to another division only before the first pitch'
      )
    }
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    await press('Move to Demo South')
    await settle()
    expect(f.moves).length(1)
    expect(text()).includes(
      'A game can move to another division only before the first pitch'
    )
    expect(find('Move to Demo South')).not.equals(undefined)
    expect(find('Not now')).not.equals(undefined)
    expect(f.saved).length(0)
  })

  it('reads nothing of divisions when creating a game', async () => {
    const f = fixture()
    await mountElement(
      <GameFormScreen
        client={f.client}
        mode={{ kind: 'create', source: { kind: 'team', id: home.id } }}
        onSaved={result => f.saved.push(result)}
        onCancel={() => {}}
      />
    )
    await settle()
    expect(text()).includes('Create Game')
    expect(f.reads).length(0)
    expect(text()).not.includes('Counts in')
  })
})
