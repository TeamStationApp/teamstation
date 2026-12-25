import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'
import type { LayoutAnimationFunction } from 'react-native-reanimated'

import { type ReopenConfirmed, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { asGameScheduling, type GameProposal } from '../../common/gameApprovals'
import type { CreateGroup } from '../../common/groupCreation'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import type { SwapEffect } from '../../common/scoring/playsLost'
import type { ReopenEffect } from '../../common/scoring/reopenEffect'
import { pressSchedule, typeSchedule } from '../../test/eventScheduleDom'
import {
  fill,
  find,
  mount as mountElement,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { laidOut } from '../../test/laidOut'
import { CachingClient, OFFLINE_CREATE_MESSAGE } from '../sync/cachingClient'
import { GameFormScreen, type GameSettingsResult } from './GameFormScreen'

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
const replacement = asPublicGroup({
  ...home,
  id: 'team_replacement',
  name: 'Demo Comets'
})
const league = asPublicGroup({
  ...home,
  id: 'league_demo',
  name: 'Demo League',
  kind: 'league'
})
const game = {
  homeTeamId: home.id,
  awayTeamId: away.id,
  seasonId: 'season_demo',
  startAt: '2027-03-02T18:00:00.000Z',
  timezone: 'UTC',
  exhibition: false,
  venue: 'Demo Field',
  outsideTournament: null,
  status: 'scheduled' as const
}
function fixture(managed = [home.id, away.id, replacement.id]): {
  client: TeamStationClient
  sent: GameProposal[]
  created: CreateGroup[]
  saved: GameSettingsResult[]
  withdrawn: string[]
  anchors: Array<{ teamId?: string; seasonId?: string }>
} {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const sent: GameProposal[] = []
  const created: CreateGroup[] = []
  const saved: GameSettingsResult[] = []
  const withdrawn: string[] = []
  const anchors: Array<{ teamId?: string; seasonId?: string }> = []
  client.gameScheduling = async () =>
    asGameScheduling({
      game,
      version: 'a'.repeat(64),
      canPropose: true,
      withdrawTeamIds: [home.id],
      administeredTeamIds: [home.id]
    })
  client.group = async ref => {
    const group =
      [home, away, replacement, league].find(group => group.id === ref.id) ??
      home
    return asGroupDetail({
      nonMemberView: false,
      group,
      parents: [],
      children: [],
      competingTeams: [],
      participatingSeasons: [],
      staff: [],
      games: [],
      canManage: managed.includes(group.id) || group.id === league.id
    })
  }
  client.relatedTeams = async anchor => {
    anchors.push(anchor)
    return [home, away, replacement]
  }
  client.discoverGroups = async () => [home, away, replacement]
  client.ownGroups = async () => [home, league]
  client.createGroup = async body => {
    created.push(body)
    return {
      id: 'team_placeholder',
      name: body.name,
      kind: 'team',
      imageUrl: null
    }
  }
  client.proposeGame = async body => {
    sent.push(body)
    return {
      id: 'request_demo',
      status: 'accepted',
      gameId: 'game_demo',
      proposedGameId: 'game_demo',
      replacesGameId: null
    }
  }
  client.withdrawFromGame = async (_id, id) => {
    withdrawn.push(id)
  }
  return { client, sent, created, saved, withdrawn, anchors }
}
async function mount(
  f: ReturnType<typeof fixture>,
  onCancel = (): void => {}
): Promise<void> {
  await mountElement(
    <GameFormScreen
      client={f.client}
      mode={{ kind: 'edit', gameId: 'game_demo' }}
      onSaved={result => f.saved.push(result)}
      onCancel={onCancel}
    />
  )
  await settle()
}
function button(label: string): HTMLElement {
  const found = find(label)
  expect(found, label).not.equals(undefined)
  return found!
}
const disabled = (label: string): boolean =>
  button(label).getAttribute('aria-disabled') === 'true'
/** Opens the selector for the side holding this team, and waits for its list. */
async function change(team: string): Promise<void> {
  await press(`${team}, ${team === 'Demo Hawks' ? 'Home' : 'Away'}`)
  await settle()
}
async function placeholder(name: string): Promise<void> {
  await press('Create Placeholder Team')
  await fill('Team name', name)
  await press('Continue')
  await press('Skip')
  await press('Skip')
}
const venue = (): string =>
  document.querySelector<HTMLInputElement>(
    'input[aria-label="Venue name (optional)"]'
  )!.value

describe('game settings in the shared game scene', () => {
  afterEach(unmount)
  for (const status of ['declined', 'expired', 'withdrawn', 'superseded'])
    it(`keeps the draft and refuses success feedback when a lost-response retry finds its proposal ${status}`, async () => {
      const f = fixture([home.id])
      f.client.proposeGame = async body => {
        f.sent.push(body)
        if (f.sent.length === 1) throw new Error('Response connection lost')
        return {
          id: 'request_demo',
          status,
          gameId: null,
          proposedGameId: 'game_reserved',
          replacesGameId: null
        }
      }
      await mount(f)
      await fill('Venue name (optional)', 'Demo Retry Field')
      await press('Save')
      await press('Save')
      expect(f.sent[0].idempotencyKey).equals(f.sent[1].idempotencyKey)
      expect(f.saved).length(0)
      expect(text()).includes('This proposal is closed.')
      expect(venue()).equals('Demo Retry Field')
    })
  it('keeps a new placeholder with an administered participating team even when a league is listed first', async () => {
    const f = fixture()
    f.client.ownGroups = async () => [league, home]
    await mount(f)
    await change('Demo Eagles')
    await press('Create Placeholder Team')
    expect(text()).includes('Kept by Demo Hawks')
    await fill('Team name', 'Demo Default Opponent')
    await press('Continue')
    await press('Skip')
    await press('Skip')
    await press('Save')
    expect(f.created[0].custodian).deep.equals({ kind: 'team', id: home.id })
  })
  it('refuses a viewer edit without claiming the scheduled game is canceled', async () => {
    const f = fixture([])
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game,
        version: 'a'.repeat(64),
        canPropose: false,
        withdrawTeamIds: [],
        administeredTeamIds: []
      })
    await mount(f)
    expect(disabled('Save')).equals(true)
    expect(disabled('Swap home and away')).equals(true)
    // Neither team row opens the selector.
    expect(find('Demo Eagles, Away')).equals(undefined)
    expect(text()).includes(
      'You need administrator access to change this game.'
    )
    expect(text()).not.includes('This canceled game')
    expect(text()).not.includes('Withdraw Demo')
    await press('Save')
    expect(f.sent).length(0)
    expect(f.created).length(0)
  })
  /** A scorekeeper's scheduling answer: the swap, and the plays it resets. */
  const scorer = (
    plays: {
      atBats: number
      innings: number
      resets?: boolean
      swap?: SwapEffect
    } = {
      atBats: 0,
      innings: 0
    },
    canPropose = false
  ): ReturnType<typeof asGameScheduling> =>
    asGameScheduling({
      game,
      version: 'a'.repeat(64),
      canPropose,
      withdrawTeamIds: canPropose ? [home.id] : [],
      administeredTeamIds: canPropose ? [home.id] : [],
      canSwap: plays.swap !== 'scoredElsewhere' && plays.swap !== 'withdrawn',
      plays: { ...plays, playsDigest: 'digest', generation: 3 }
    })
  const swapsOf = (f: ReturnType<typeof fixture>): unknown[] => {
    const asked: unknown[] = []
    f.client.swapGameSides = async (_gameId, read) => {
      asked.push(read)
      return {
        homeTeamId: away.id,
        awayTeamId: home.id,
        generation: 3,
        reset: { atBats: 0, innings: 0 }
      }
    }
    return asked
  }

  it('leaves a scorekeeper only the swap and Save, and says so (F6)', async () => {
    const f = fixture([])
    f.client.gameScheduling = async () => scorer()
    await mount(f)
    expect(disabled('Swap home and away')).equals(false)
    // Nothing to save until the sides are swapped, and again once swapped back.
    expect(disabled('Save')).equals(true)
    await press('Swap home and away')
    expect(disabled('Save')).equals(false)
    await press('Swap home and away')
    expect(disabled('Save')).equals(true)
    expect(find('Demo Eagles, Away')).equals(undefined)
    const field = document.querySelector<HTMLInputElement>(
      'input[aria-label="Venue name (optional)"]'
    )!
    expect(field.disabled || field.readOnly).equals(true)
    expect(text()).includes(
      "As this game's scorekeeper you can swap home and away."
    )
    expect(text()).not.includes('You need administrator access')
  })

  it('saves a swap-only draft as a swap, asking first when it resets plays (F7)', async () => {
    const f = fixture([])
    f.client.gameScheduling = async () => scorer()
    const asked = swapsOf(f)
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    expect(f.sent).length(0)
    expect(asked).deep.equals([
      {
        homeTeamId: home.id,
        awayTeamId: away.id,
        generation: 3,
        playsDigest: 'digest'
      }
    ])
    expect(f.saved[0]).deep.include({
      status: 'accepted',
      notice: 'Home and away swapped: Demo Eagles vs Demo Hawks'
    })
    await unmount()

    const begun = fixture([])
    begun.client.gameScheduling = async () => scorer({ atBats: 5, innings: 2 })
    const reset = swapsOf(begun)
    await mount(begun)
    await press('Swap home and away')
    await press('Save')
    expect(reset).length(0)
    expect(text()).includes(
      'Resets all game plays: 5 at-bats in 2 innings will be lost.'
    )
    await press('Reset and Swap')
    expect(reset).length(1)
    expect(begun.sent).length(0)
  })

  it('on a phone, still sends its swap to the server and reports the server’s answer', async () => {
    const f = fixture([])
    f.client.gameScheduling = async () => scorer()
    const posts: Array<{ url: string; body: unknown }> = []
    const phone = new CachingClient({
      baseUrl: '/api/v1',
      openCache: async () => {
        throw new Error('No cache in this test')
      },
      outbox: { setTimer: () => 0, clearTimer: () => undefined },
      fetch: (async (url: unknown, init: RequestInit) => {
        if (init.method === 'POST')
          posts.push({
            url: String(url),
            body: JSON.parse(init.body as string) as unknown
          })
        return new Response(
          JSON.stringify({
            homeTeamId: away.id,
            awayTeamId: home.id,
            generation: 3,
            reset: { atBats: 0, innings: 0 }
          })
        )
      }) as unknown as typeof fetch
    })
    phone.openFor('usr_settings')
    // The fixture's server, but the swap itself, which goes out as it is.
    for (const [name, value] of Object.entries(f.client))
      if (typeof value === 'function' && name in TeamStationClient.prototype)
        (phone as unknown as Record<string, unknown>)[name] = value
    await mount({ ...f, client: phone })
    await press('Swap home and away')
    await press('Save')
    expect(posts).deep.equals([
      {
        url: '/api/v1/games/game_demo/swap-sides',
        body: {
          homeTeamId: home.id,
          awayTeamId: away.id,
          generation: 3,
          playsDigest: 'digest'
        }
      }
    ])
    expect((await phone.outboxSummary()).count).equals(0)
    expect(f.saved[0]).deep.include({
      status: 'accepted',
      notice: 'Home and away swapped: Demo Eagles vs Demo Hawks'
    })
  })

  it('asks before a swap that resets the game though it loses no at-bat', async () => {
    const f = fixture([])
    f.client.gameScheduling = async () =>
      scorer({ atBats: 0, innings: 0, resets: true })
    const asked = swapsOf(f)
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    expect(asked).length(0)
    expect(text()).includes('Resets all game plays. Demo Hawks will bat first')
    await press('Reset and Swap')
    expect(asked).length(1)
  })

  it('offers no swap of a game scored outside TeamStation, and says why', async () => {
    for (const canPropose of [false, true]) {
      const f = fixture([])
      f.client.gameScheduling = async () =>
        scorer(
          { atBats: 0, innings: 0, resets: false, swap: 'scoredElsewhere' },
          canPropose
        )
      await mount(f)
      expect(disabled('Swap home and away'), String(canPropose)).equals(true)
      expect(text()).includes(
        'This game was scored outside TeamStation, so home and away cannot be swapped here.'
      )
      expect(text()).not.includes("As this game's scorekeeper")
      // Beside the hint of what else this person may not change.
      if (!canPropose)
        expect(text()).includes(
          'You need administrator access to change this game.'
        )
      await unmount()
    }
  })

  it('drops the reset it asked about once the draft changes more than the sides', async () => {
    const f = fixture()
    f.client.gameScheduling = async () =>
      scorer({ atBats: 5, innings: 2 }, true)
    const asked = swapsOf(f)
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    expect(find('Reset and Swap')).not.equals(undefined)
    await fill('Venue name (optional)', 'Demo New Field')
    expect(find('Reset and Swap')).equals(undefined)
    expect(text()).not.includes('Resets all game plays')
    await press('Save')
    expect(asked).length(0)
    expect(f.sent).length(1)
  })

  it('sends staff a proposal for a swap with another change, and saves a swap alone as a swap (F8)', async () => {
    const f = fixture()
    f.client.gameScheduling = async () => scorer(undefined, true)
    const asked = swapsOf(f)
    await mount(f)
    await press('Swap home and away')
    await fill('Venue name (optional)', 'Demo New Field')
    await press('Save')
    expect(f.sent).length(1)
    expect(asked).length(0)
    await unmount()

    const alone = fixture()
    alone.client.gameScheduling = async () => scorer(undefined, true)
    const swapped = swapsOf(alone)
    await mount(alone)
    await press('Swap home and away')
    await press('Save')
    expect(swapped).length(1)
    expect(alone.sent).length(0)
  })

  it('ignores an older search result after the query has changed', async () => {
    const f = fixture()
    let resolveOld!: (groups: Array<typeof home>) => void
    f.client.discoverGroups = async (_kind, query) =>
      query === 'Comets'
        ? [replacement]
        : await new Promise(resolve => {
            resolveOld = resolve
          })
    await mount(f)
    await change('Demo Eagles')
    await fill('Search all teams', 'Co')
    await settle()
    await fill('Search all teams', 'Comets')
    await settle()
    expect(button('Choose Demo Comets')).not.equals(null)
    await act(async () => {
      resolveOld([home])
    })
    expect(text()).not.includes('Choose Demo Hawks')
    expect(f.sent).length(0)
  })
  it('ignores a team detail response after its selector has closed', async () => {
    const f = fixture()
    const normalGroup = f.client.group.bind(f.client)
    let resolveChoice!: (
      detail: Awaited<ReturnType<TeamStationClient['group']>>
    ) => void
    f.client.group = async ref =>
      ref.id === replacement.id
        ? await new Promise(resolve => {
            resolveChoice = resolve
          })
        : await normalGroup(ref)
    await mount(f)
    await change('Demo Eagles')
    await press('Choose Demo Comets')
    await press('Cancel team selector')
    await act(async () => {
      resolveChoice(await normalGroup({ kind: 'team', id: replacement.id }))
    })
    expect(button('Demo Eagles, Away')).not.equals(null)
    expect(text()).not.includes('Demo Comets')
    expect(f.sent).length(0)
  })
  it('keeps a failed team selection retryable in the open selector', async () => {
    const f = fixture()
    const normalGroup = f.client.group.bind(f.client)
    let failed = false
    f.client.group = async ref => {
      if (ref.id === replacement.id && !failed) {
        failed = true
        throw new Error('Selected team is unavailable')
      }
      return await normalGroup(ref)
    }
    await mount(f)
    await change('Demo Eagles')
    await press('Choose Demo Comets')
    expect(text()).includes('Selected team is unavailable')
    await press('Choose Demo Comets')
    expect(button('Demo Comets, Away')).not.equals(null)
    expect(f.sent).length(0)
  })
  it('suggests around the side that stays, and the game’s season', async () => {
    const f = fixture()
    await mount(f)
    await change('Demo Eagles')
    expect(f.anchors.at(-1)).deep.equals({
      teamId: home.id,
      seasonId: 'season_demo'
    })
    // The team that stays is never offered for the other side.
    expect(find('Choose Demo Hawks')).equals(undefined)
    await press('Cancel team selector')
    await change('Demo Hawks')
    expect(f.anchors.at(-1)).deep.equals({
      teamId: away.id,
      seasonId: 'season_demo'
    })
  })
  it('offers no placeholder when the managing groups cannot load', async () => {
    const f = fixture([home.id])
    f.client.ownGroups = async () => {
      throw new Error('Managing groups unavailable')
    }
    await mount(f)
    await change('Demo Eagles')
    // Not loading is not the same as managing nothing.
    expect(text()).includes(
      'Who may keep a placeholder could not load. Cancel and open this again to retry.'
    )
    expect(text()).not.includes('You need to manage a team or season')
    expect(f.created).length(0)
  })
  it('asks again for the managing groups when the selector reopens after a failure', async () => {
    const f = fixture([home.id])
    let asked = 0
    f.client.ownGroups = async () => {
      asked++
      // At mount, and again as the selector first opens.
      if (asked <= 2) throw new Error('Managing groups unavailable')
      return [home, league]
    }
    await mount(f)
    await change('Demo Eagles')
    expect(text()).includes('could not load')
    await press('Cancel team selector')
    await settle(400)
    await change('Demo Eagles')
    expect(asked).equals(3)
    expect(text()).not.includes('could not load')
    expect(disabled('Create Placeholder Team')).equals(false)
  })

  it('retries withdrawal after an error without submitting the unsaved draft', async () => {
    const f = fixture()
    let attempts = 0
    f.client.withdrawFromGame = async (_id, teamId) => {
      attempts++
      if (attempts === 1) throw new Error('Withdrawal unavailable')
      f.withdrawn.push(teamId)
    }
    await mount(f)
    await fill('Venue name (optional)', 'Unsaved Field')
    await press('Withdraw Demo Hawks')
    await press('Confirm withdrawal')
    expect(text()).includes('Withdrawal unavailable')
    expect(f.saved).length(0)
    await press('Confirm withdrawal')
    expect(f.withdrawn).deep.equals([home.id])
    expect(f.sent).length(0)
    expect(f.saved[0].status).equals('withdrawn')
  })

  it('reloads a stale edit before permitting a new proposal against the new version', async () => {
    const f = fixture()
    f.client.proposeGame = async body => {
      f.sent.push(body)
      throw new Error('The game changed. Review the current schedule.')
    }
    await mount(f)
    await fill('Venue name (optional)', 'Stale Field')
    await press('Save')
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game: { ...game, venue: 'Latest Field' },
        version: 'b'.repeat(64),
        canPropose: true,
        withdrawTeamIds: [home.id],
        administeredTeamIds: [home.id]
      })
    await press('Reload game settings')
    await settle()
    expect(venue()).equals('Latest Field')
    await press('Save')
    expect(f.sent[1].expected).equals('b'.repeat(64))
    expect(f.sent[1].idempotencyKey).not.equals(f.sent[0].idempotencyKey)
  })
  it('shows a failed reload with its retry instead of the stale form', async () => {
    const f = fixture()
    f.client.proposeGame = async body => {
      f.sent.push(body)
      throw new Error('The game changed. Review the current schedule.')
    }
    await mount(f)
    await press('Save')
    f.client.gameScheduling = async () => {
      throw new Error('Game unavailable')
    }
    await press('Reload game settings')
    await settle()
    expect(text()).includes('Game unavailable')
    expect(find('Save')).equals(undefined)
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game: { ...game, venue: 'Latest Field' },
        version: 'b'.repeat(64),
        canPropose: true,
        withdrawTeamIds: [home.id],
        administeredTeamIds: [home.id]
      })
    await press('Retry game settings')
    await settle()
    expect(venue()).equals('Latest Field')
    expect(disabled('Save')).equals(false)
  })
  it('loads saved values and swaps only the local draft until Save', async () => {
    const f = fixture()
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game: { ...game, exhibition: true },
        version: 'a'.repeat(64),
        canPropose: true,
        withdrawTeamIds: [home.id],
        administeredTeamIds: [home.id]
      })
    await mount(f)
    expect(
      document.querySelector('[role="heading"], [aria-level]')?.textContent
    ).equals('Game Settings')
    expect(text()).not.includes('Choose a different season')
    expect(
      document.querySelector('[data-testid="event-schedule-time"]')?.textContent
    ).includes(
      new Intl.DateTimeFormat('en', {
        hour: 'numeric',
        minute: '2-digit'
      }).format(new Date(game.startAt))
    )
    const exhibition = document.querySelector<HTMLInputElement>(
      'input[aria-label="Exhibition"]'
    )!
    expect(exhibition.checked).equals(true)
    await press('Swap home and away')
    expect(f.sent).length(0)
    expect(button('Demo Eagles, Home')).not.equals(null)
    expect(button('Demo Hawks, Away')).not.equals(null)
    await fill('Venue name (optional)', 'Demo New Field')
    await act(async () => {
      exhibition.click()
    })
    await press('Save')
    expect(f.sent).length(1)
    expect(f.sent[0].game).includes({
      homeTeamId: away.id,
      awayTeamId: home.id,
      exhibition: false,
      venue: 'Demo New Field',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
    })
    expect(f.sent[0]).includes({
      expected: 'a'.repeat(64),
      gameId: 'game_demo',
      initiatingTeamId: home.id
    })
    expect(f.sent[0].sender).deep.equals({ kind: 'team', id: home.id })
    expect(f.saved[0].status).equals('accepted')
  })
  it('sends address and exact unchanged off-grid start/end instants through game approval', async () => {
    const f = fixture()
    const startAt = '2027-04-11T06:32:42.123Z'
    const endAt = '2027-04-11T09:32:42.123Z'
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game: {
          ...game,
          startAt,
          endAt,
          address: '1 Demo Way',
          latitude: 0,
          longitude: 0
        },
        version: 'a'.repeat(64),
        canPropose: true,
        withdrawTeamIds: [home.id],
        administeredTeamIds: [home.id]
      })
    await mount(f)
    await fill('Venue address (optional)', '2 Demo Way')
    await press('Save')
    expect(f.sent[0].game).includes({
      startAt,
      endAt,
      address: '2 Demo Way',
      latitude: null,
      longitude: null
    })
  })
  it('adds an end time to a future game on its loaded local start date', async () => {
    const f = fixture()
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game: {
          ...game,
          startAt: '2037-07-02T02:00:00.000Z',
          timezone: 'America/Los_Angeles'
        },
        version: 'a'.repeat(64),
        canPropose: true,
        withdrawTeamIds: [home.id],
        administeredTeamIds: [home.id]
      })
    await mount(f)
    await press('Set end time')
    expect(
      document.querySelector('[data-testid="event-schedule-endTime"]')
    ).not.equals(null)
    await press('Save')
    expect(f.sent[0].game.startAt).equals('2037-07-02T02:00:00.000Z')
    expect(f.sent[0].game.endAt).equals('2037-07-02T05:00:00.000Z')
  })
  it('Cancel discards every draft without creating a team or proposing a game', async () => {
    const f = fixture()
    let canceled = 0
    await mount(f, () => canceled++)
    await fill('Date', '2027-03-05')
    await press('Swap home and away')
    await press('Demo Hawks, Away')
    await settle()
    await placeholder('Demo Nomads')
    await press('Cancel')
    expect(canceled).equals(1)
    expect(f.sent).length(0)
    expect(f.created).length(0)
  })
  it('uses replacement current permissions and names the required approving team', async () => {
    const f = fixture([home.id, away.id])
    f.client.proposeGame = async body => {
      f.sent.push(body)
      return {
        id: 'request_pending',
        status: 'pending',
        gameId: 'game_demo',
        proposedGameId: 'game_demo',
        replacesGameId: null
      }
    }
    await mount(f)
    await change('Demo Eagles')
    await press('Choose Demo Comets')
    expect(text()).includes(
      'An administrator, coach or assistant of Demo Comets must approve changes.'
    )
    expect(f.sent).length(0)
    await press('Save')
    expect(f.sent[0].game.awayTeamId).equals(replacement.id)
    expect(f.saved[0].status).equals('pending')
  })
  it('prevents invalid times before any mutation', async () => {
    const f = fixture()
    await mount(f)
    await pressSchedule('[data-testid="event-schedule-date"]')
    await typeSchedule('Year', 'invalid')
    expect(document.querySelector('[role="alert"]')).not.equals(null)
    expect(f.sent).length(0)
    expect(f.created).length(0)
    await pressSchedule('Cancel date picker')
  })
  it('preserves drafts on error and reuses the identical retry key', async () => {
    const f = fixture()
    f.client.proposeGame = async body => {
      f.sent.push(body)
      if (f.sent.length === 1) throw new Error('Temporary game error')
      return {
        id: 'request_retry',
        status: 'accepted',
        gameId: 'game_demo',
        proposedGameId: 'game_demo',
        replacesGameId: null
      }
    }
    await mount(f)
    await fill('Venue name (optional)', 'Demo Retry Field')
    await press('Save')
    expect(f.saved).length(0)
    expect(text()).includes('Temporary game error')
    expect(venue()).equals('Demo Retry Field')
    await press('Save')
    expect(f.sent[0].idempotencyKey).equals(f.sent[1].idempotencyKey)
    expect(f.saved).length(1)
  })
  it('blocks a duplicate submit while the first request is in flight', async () => {
    const f = fixture()
    let resolveRequest!: (
      value: Awaited<ReturnType<TeamStationClient['proposeGame']>>
    ) => void
    f.client.proposeGame = async body => {
      f.sent.push(body)
      return await new Promise(resolve => {
        resolveRequest = resolve
      })
    }
    await mount(f)
    const save = button('Save')
    await press('Save')
    await act(async () => {
      save.click()
    })
    expect(f.sent).length(1)
    await act(async () => {
      resolveRequest({
        id: 'request_demo',
        status: 'accepted',
        gameId: 'game_demo',
        proposedGameId: 'game_demo',
        replacesGameId: null
      })
    })
    expect(f.saved).length(1)
  })
  it('does not navigate a later screen when submission finishes after unmount', async () => {
    const f = fixture()
    let resolveRequest!: (
      value: Awaited<ReturnType<TeamStationClient['proposeGame']>>
    ) => void
    f.client.proposeGame = async () =>
      await new Promise(resolve => {
        resolveRequest = resolve
      })
    await mount(f)
    await press('Save')
    await unmount()
    await act(async () => {
      resolveRequest({
        id: 'request_demo',
        status: 'accepted',
        gameId: 'game_demo',
        proposedGameId: 'game_demo',
        replacesGameId: null
      })
    })
    expect(f.saved).length(0)
  })
  it('creates a staged placeholder only on Save, kept automatically by a team in the game', async () => {
    const f = fixture()
    await mount(f)
    await change('Demo Eagles')
    await placeholder('Demo Nomads')
    expect(f.created).length(0)
    expect(f.sent).length(0)
    expect(button('Demo Nomads, Away · Placeholder')).not.equals(null)
    // A placeholder not made yet is never what the other side suggests around.
    await change('Demo Hawks')
    expect(f.anchors.at(-1)).deep.equals({
      teamId: home.id,
      seasonId: 'season_demo'
    })
    await press('Cancel team selector')
    await press('Save')
    expect(f.created).length(1)
    expect(f.created[0]).includes({ name: 'Demo Nomads', external: true })
    expect(f.created[0].custodian).deep.equals({ kind: 'team', id: home.id })
    expect(f.created[0]).not.have.property('locality')
    expect(f.sent[0].game.awayTeamId).equals('team_placeholder')
  })
  it('retains the created placeholder when game submission must be retried', async () => {
    const f = fixture()
    f.client.proposeGame = async body => {
      f.sent.push(body)
      throw new Error('Retry the game')
    }
    await mount(f)
    await change('Demo Eagles')
    await placeholder('Demo Retry Opponent')
    await press('Save')
    await press('Save')
    expect(f.created).length(1)
    expect(f.sent).length(2)
    expect(f.sent[0].idempotencyKey).equals(f.sent[1].idempotencyKey)
  })
  it('requires only a placeholder name; a location is optional', async () => {
    const f = fixture()
    await mount(f)
    await change('Demo Hawks')
    await press('Create Placeholder Team')
    expect(disabled('Continue')).equals(true)
    await fill('Team name', 'Demo Location Team')
    await press('Continue')
    await press('Skip')
    await press('Skip')
    await press('Save')
    expect(f.created[0].name).equals('Demo Location Team')
    expect(f.created[0]).not.have.property('locality')
  })
  it('keeps a team lookup failure recoverable without touching the game', async () => {
    const f = fixture()
    f.client.relatedTeams = async () => {
      throw new Error('Lookup offline')
    }
    await mount(f)
    await change('Demo Eagles')
    expect(text()).includes('Teams could not load.')
    await press('Cancel team selector')
    expect(f.sent).length(0)
  })
  it('makes load failures retryable and refuses edits on a canceled game', async () => {
    const f = fixture()
    f.client.gameScheduling = async () => {
      throw new Error('Game unavailable')
    }
    await mount(f)
    expect(text()).includes('Game unavailable')
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game: { ...game, status: 'cancelled' },
        version: 'a'.repeat(64),
        canPropose: false,
        withdrawTeamIds: [home.id],
        administeredTeamIds: [home.id]
      })
    await press('Retry game settings')
    await settle()
    expect(disabled('Save')).equals(true)
    expect(text()).includes('This canceled game cannot be changed.')
  })
  it('withdraws only after confirmation, with small withdrawal labels, without proposing draft changes', async () => {
    const f = fixture()
    await mount(f)
    const label = [
      ...button('Withdraw Demo Hawks').querySelectorAll('div')
    ].find(node => node.textContent === 'Withdraw Demo Hawks')!
    expect(getComputedStyle(label).fontSize).equals('14px')
    await fill('Venue name (optional)', 'Unsaved Field')
    await press('Withdraw Demo Hawks')
    expect(f.withdrawn).length(0)
    await press('Keep game')
    expect(f.withdrawn).length(0)
    await press('Withdraw Demo Hawks')
    await press('Confirm withdrawal')
    expect(f.withdrawn).deep.equals([home.id])
    expect(f.sent).length(0)
    expect(f.saved[0].status).equals('withdrawn')
  })
})

describe('reopening from the game settings in the shared game scene', () => {
  let restores: Array<() => void> = []
  afterEach(async () => {
    await unmount()
    for (const restore of restores) restore()
    restores = []
  })

  const QUESTION =
    'Reopen this game? Its result leaves the standings until the game is ended again.'
  /** A finished game's scheduling answer, for whoever may score it. */
  const finished = (
    effect: ReopenEffect | null,
    who: { canPropose?: boolean; canSwap?: boolean } = {}
  ): ReturnType<typeof asGameScheduling> =>
    asGameScheduling({
      game,
      version: 'a'.repeat(64),
      canPropose: who.canPropose ?? false,
      withdrawTeamIds: who.canPropose === true ? [home.id, away.id] : [],
      administeredTeamIds: who.canPropose === true ? [home.id] : [],
      canSwap: who.canSwap ?? false,
      plays: { atBats: 5, innings: 2, playsDigest: 'digest', generation: 3 },
      ...(effect == null ? {} : { reopen: { effect, atBats: 5, innings: 2 } })
    })
  interface Asked {
    gameId: string
    confirmed: ReopenConfirmed
    key: string | undefined
  }
  /** The settings of a finished game, and what they asked of the server. */
  async function open(
    scheduling: ReturnType<typeof asGameScheduling>,
    answer: () => Promise<void> = async () => undefined
  ): Promise<{
    asked: Asked[]
    reopened: string[]
    client: TeamStationClient
  }> {
    const f = fixture([])
    f.client.gameScheduling = async () => scheduling
    const asked: Asked[] = []
    const reopened: string[] = []
    f.client.reopenGame = async (gameId, confirmed, key) => {
      asked.push({ gameId, confirmed, key })
      await answer()
      return { status: 'inProgress', generation: 3, reopened: true }
    }
    await mountElement(
      <GameFormScreen
        client={f.client}
        mode={{ kind: 'edit', gameId: 'game_demo' }}
        onSaved={result => f.saved.push(result)}
        onReopened={id => reopened.push(id)}
        onCancel={() => undefined}
      />
    )
    await settle()
    return { asked, reopened, client: f.client }
  }
  /** The view that shows or hides the card with this button. */
  const cardOf = (label: string): HTMLElement => {
    let node = button(label)
    while (node.parentElement != null && node.style.marginTop === '')
      node = node.parentElement
    return node
  }
  const going = (label: string): boolean =>
    button(label).closest('[aria-hidden="true"]') != null

  it('offers it to a scorer of a finished game, whether or not they schedule it, and to nobody else', async () => {
    for (const canPropose of [false, true]) {
      await open(finished('undo', { canPropose }))
      expect(disabled('Reopen game'), String(canPropose)).equals(false)
      const labels = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].map(node => node.getAttribute('aria-label') ?? node.textContent)
      expect(labels.slice(labels.indexOf('Cancel'))).deep.equals([
        'Cancel',
        'Reopen game',
        ...(canPropose ? ['Withdraw Demo Hawks', 'Withdraw Demo Eagles'] : [])
      ])
      await unmount()
      await open(finished(null, { canPropose }))
      expect(find('Reopen game'), String(canPropose)).equals(undefined)
      await unmount()
    }
  })

  it('tells a scorekeeper what they may do there: swap, reopen or both', async () => {
    for (const [effect, canSwap, hint] of [
      [
        'undo',
        true,
        "As this game's scorekeeper you can swap home and away, or reopen it."
      ],
      ['undo', false, "As this game's scorekeeper you can reopen it."],
      [null, true, "As this game's scorekeeper you can swap home and away."],
      [null, false, 'You need administrator access to change this game.']
    ] as const) {
      await open(finished(effect, { canSwap }))
      expect(text()).includes(hint)
      await unmount()
    }
  })

  for (const [effect, question] of [
    ['undo', QUESTION],
    ['scoreOnly', `${QUESTION} Hits, errors and other totals start again.`],
    [
      'deletePlays',
      `${QUESTION} Hits, errors and other totals start again. The imported plays, 5 at-bats in 2 innings, will be deleted. The score is kept.`
    ]
  ] as const)
    it(`asks first, saying all that ${effect} takes away, and sends what it showed`, async () => {
      const { asked, reopened } = await open(finished(effect))
      expect(text()).not.includes(QUESTION)
      await press('Reopen game')
      expect(text()).includes(`${question}Confirm reopen`)
      await press('Keep final')
      expect(find('Confirm reopen')).equals(undefined)
      expect(asked).length(0)
      await press('Reopen game')
      await press('Confirm reopen')
      expect(asked).length(1)
      expect(asked[0]).deep.include({
        gameId: 'game_demo',
        confirmed: { effect, playsDigest: 'digest', generation: 3 }
      })
      expect(asked[0].key).match(/^game-/)
      expect(reopened).deep.equals(['game_demo'])
    })

  it('sends one call for a double tap, and leaves a screen closed meanwhile alone', async () => {
    let answer = (): void => undefined
    const { asked, reopened } = await open(finished('undo'), async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
    })
    await press('Reopen game')
    const confirm = button('Confirm reopen')
    await act(async () => {
      confirm.click()
      confirm.click()
    })
    expect(asked).length(1)
    expect(disabled('Keep final')).equals(true)
    await unmount()
    await act(async () => {
      answer()
    })
    expect(reopened).deep.equals([])
  })

  it('shows each failure in the form with the card still open, and sends the same confirmation again under one key', async () => {
    const failures = [
      new HttpError('conflict', "This game's plays changed. Open it again."),
      new Error('The server is busy.'),
      'nothing to say'
    ]
    const { asked, reopened } = await open(finished('undo'), async () => {
      const failure = failures.shift()
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- What is no Error has no words of its own to show.
      if (failure != null) throw failure
    })
    await press('Reopen game')
    for (const said of [
      "This game's plays changed. Open it again.",
      'The server is busy.',
      'The game could not be reopened. Retry.'
    ]) {
      await press('Confirm reopen')
      await settle(200)
      const alerts = [...document.querySelectorAll('[role="alert"]')]
      expect(alerts.map(node => node.textContent)).deep.equals([said])
      expect(disabled('Reload game settings')).equals(false)
      expect(disabled('Confirm reopen')).equals(false)
    }
    // It is done, which leaves the form: the last reason goes with it.
    await press('Confirm reopen')
    expect(reopened).deep.equals(['game_demo'])
    expect(asked).length(4)
    expect(new Set(asked.map(({ key }) => key)).size).equals(1)
    // Asked for anew, it is another confirmation.
    await press('Keep final')
    await press('Reopen game')
    await press('Confirm reopen')
    expect(asked[4].key).not.equals(asked[0].key)
  })

  it('offline, says so and sends nothing', async () => {
    const f = fixture([])
    let sent = 0
    const phone = new CachingClient({
      baseUrl: '/api/v1',
      openCache: async () => {
        throw new Error('No cache in this test')
      },
      outbox: { setTimer: () => 0, clearTimer: () => undefined },
      fetch: async () => {
        sent++
        throw new TypeError('Network request failed')
      }
    })
    phone.openFor('usr_settings')
    f.client.gameScheduling = async () => finished('undo')
    for (const [name, value] of Object.entries(f.client))
      if (typeof value === 'function' && name in TeamStationClient.prototype)
        (phone as unknown as Record<string, unknown>)[name] = value
    await mount({ ...f, client: phone })
    // The phone finds out that it is offline from a request that fails.
    await phone.serverTime().catch(() => undefined)
    expect(phone.offline).equals(true)
    sent = 0
    await press('Reopen game')
    await press('Confirm reopen')
    expect(text()).includes(OFFLINE_CREATE_MESSAGE)
    expect(disabled('Confirm reopen')).equals(false)
    expect(sent).equals(0)
    expect((await phone.outboxSummary()).count).equals(0)
  })

  it('keeps one confirmation open, each growing in with its gap as the last shrinks away', async () => {
    restores.push(laidOut(), preferMotion(false))
    await open(finished('undo', { canPropose: true }))
    const cards = [
      ['Reopen game', 'Confirm reopen'],
      ['Withdraw Demo Hawks', 'Demo Hawks'],
      ['Withdraw Demo Eagles', 'Demo Eagles'],
      ['Reopen game', 'Confirm reopen']
    ] as const
    // Nothing comes or goes as the form is first drawn.
    expect(document.querySelector('[aria-hidden="true"]')).equals(null)
    const openCards = (): string[] =>
      [...document.querySelectorAll('[role="button"]')]
        .filter(node => (node.textContent ?? '').startsWith('Confirm '))
        .filter(node => node.closest('[aria-hidden="true"]') == null)
        .map(node => node.parentElement!.textContent ?? '')
    let last: string | undefined
    for (const [label, said] of cards) {
      await press(label)
      expect(openCards()).length(1)
      expect(openCards()[0]).includes(said)
      const leaving = [
        ...document.querySelectorAll<HTMLElement>('[aria-hidden="true"]')
      ].filter(node => (node.textContent ?? '').includes('Confirm '))
      expect(leaving).length(last == null ? 0 : 1)
      if (last != null) expect(leaving[0].textContent).includes(last)
      last = said
      await settle(350)
    }
    // It pays back the column's gap, which comes and goes with it.
    expect(cardOf('Confirm reopen').style.marginTop).equals('-20px')
    await press('Keep final')
    expect(going('Confirm reopen')).equals(true)
    await settle(350)
    expect(find('Confirm reopen')).equals(undefined)
  })

  it('scrolls a page read to its end so that a confirmation stands whole above the tab bar', async () => {
    restores.push(preferMotion(false))
    // A form 1000 px long in a window of 600, and 200 px of confirmation.
    const FORM = 1000
    const CARD = 200
    const WINDOW = 600
    const proto = window.HTMLElement.prototype
    const isPage = (node: HTMLElement): boolean => 'getInnerViewRef' in node
    const page = (): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('div')].find(
        node => isPage(node) && node.contains(button('Reopen game'))
      )!
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const words = this.textContent ?? ''
      const [top, height] = isPage(this)
        ? [0, WINDOW]
        : words.startsWith(QUESTION)
          ? [FORM - page().scrollTop, CARD]
          : [-page().scrollTop, FORM]
      return new window.DOMRect(0, top, 300, height)
    }
    restores.push(() => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    })
    await open(finished('undo', { canPropose: true }))
    page().scrollTop = FORM - WINDOW
    await press('Reopen game')
    await settle(500)
    const cardEnd = FORM + CARD - page().scrollTop
    expect(cardEnd).lessThan(WINDOW)
    // No further than the margin a page's last card keeps.
    expect(cardEnd).greaterThan(WINDOW - 150)
    // Nor back again as it closes.
    const at = page().scrollTop
    await press('Keep final')
    await settle(500)
    expect(page().scrollTop).equals(at)
  })

  it('grows the failure in above Save, keeps it while the next attempt runs and changes its words in place', async () => {
    restores.push(laidOut(), preferMotion(false))
    const answers: Array<() => void> = []
    const { reopened } = await open(finished('undo'), async () => {
      const failure = ['First refusal.', 'Second refusal.', 'Second refusal.'][
        answers.length
      ]
      await new Promise<void>((resolve, reject) => {
        answers.push(() => {
          if (failure == null) resolve()
          else reject(new Error(failure))
        })
      })
    })
    const answer = async (): Promise<void> => {
      await act(async () => {
        answers.at(-1)!()
      })
    }
    const block = (): HTMLElement => cardOf('Reload game settings')
    await press('Reopen game')
    await settle(350)
    await press('Confirm reopen')
    await answer()
    expect(block().style.marginTop).equals('-20px')
    expect(going('Reload game settings')).equals(false)
    expect(block().style.height).equals('0px')
    await settle(350)
    expect(block().style.height).equals('auto')
    await press('Confirm reopen')
    // It stands until the attempt is answered.
    await settle(350)
    expect(going('Reload game settings')).equals(false)
    expect(block().style.height).equals('auto')
    await answer()
    const words = (): string[] =>
      [...block().querySelectorAll('[role="alert"]')].map(
        node =>
          `${node.closest('[aria-hidden="true"]') == null ? 'on' : 'going'} ${node.textContent}`
      )
    expect(words()).deep.equals(['going First refusal.', 'on Second refusal.'])
    await settle(350)
    expect(words()).deep.equals(['on Second refusal.'])
    // The same refusal again changes nothing.
    await press('Confirm reopen')
    await answer()
    expect(words()).deep.equals(['on Second refusal.'])
    expect(reopened).deep.equals([])
    await press('Confirm reopen')
    await answer()
    expect(words()).deep.equals(['on Second refusal.'])
    expect(reopened).deep.equals(['game_demo'])
  })

  it('with Reduce Motion on fades them where they stand, and what follows from its old place to its new one', async () => {
    restores.push(laidOut(), preferMotion(true))
    // A page where the failure, while it holds its room, is 60 px tall.
    const proto = window.HTMLElement.prototype
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const failure = document.querySelector('[role="alert"]')
      const above =
        failure != null &&
        failure.closest('[aria-hidden="true"]') == null &&
        (failure.compareDocumentPosition(this) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
      const top = above ? 60 : 0
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        width: 300,
        height: 20,
        right: 300,
        bottom: top + 20,
        toJSON: () => ({})
      }
    }
    restores.push(() => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    })
    await open(finished('undo'), async () => {
      throw new Error('Refused.')
    })
    /** How far from its place the view that moves a button draws it. */
    const drawnFrom = (label: string): string => {
      for (
        let node: HTMLElement | null = button(label);
        node != null;
        node = node.parentElement
      ) {
        const by = /translateY\((-?\d+)px\)/.exec(node.style.transform)
        if (by != null) return by[1]
      }
      return 'its place'
    }
    await press('Reopen game')
    for (const node of document.querySelectorAll<HTMLElement>('div'))
      expect(node.style.height).not.equals('0px')
    await settle(200)
    expect(drawnFrom('Save')).equals('its place')
    await press('Confirm reopen')
    for (const label of ['Save', 'Cancel', 'Reopen game', 'Confirm reopen'])
      expect(drawnFrom(label), label).equals('-60')
    await settle(300)
    for (const label of ['Save', 'Confirm reopen'])
      expect(drawnFrom(label), label).equals('its place')
  })

  it('on a phone with Reduce Motion on has the open card itself fade to where a failure moves it, and not only what stands in it', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    restores.push(preferMotion(true), () => {
      Object.defineProperty(Platform, 'OS', os)
    })
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    await open(finished('undo'))
    await press('Reopen game')
    interface Drawn {
      return: Drawn | null
      memoizedProps: { layout?: LayoutAnimationFunction } | null
    }
    const node = button('Confirm reopen') as unknown as Record<string, Drawn>
    const own = Object.keys(node).find(key => key.startsWith('__reactFiber'))!
    const down = {
      currentOriginX: 0,
      currentOriginY: 0,
      targetOriginX: 0,
      targetOriginY: 60
    } as unknown as Parameters<LayoutAnimationFunction>[0]
    const fading = new Set<string>()
    let depth = 0
    for (let at: Drawn | null = node[own]; at != null; at = at.return) {
      const layout = at.memoizedProps?.layout
      const above = at.return?.memoizedProps?.layout
      // The innermost of those a view hands its `layout` down through.
      if (typeof layout === 'function' && layout !== above)
        if ('opacity' in layout(down).animations) fading.add(String(depth))
      depth++
    }
    // The card's view, which moves, and the one in it a browser moves.
    expect(fading.size).equals(2)
  })

  it('with Reduce Motion on leaves the buttons in their place when a failure is answered with another before they have moved', async () => {
    restores.push(laidOut(), preferMotion(true))
    /** How far the views around a node draw it from its place. */
    const drawnBy = (from: Element | null): number => {
      let by = 0
      for (let node = from; node != null; node = node.parentElement) {
        const { transform } = (node as HTMLElement).style
        by += Number(/translateY\((-?\d+)px\)/.exec(transform)?.[1] ?? 0)
      }
      return by
    }
    // The failure, while it holds its room, is 60 px tall; each node is
    // measured where it is drawn.
    const proto = window.HTMLElement.prototype
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const above = Array.from(
        document.querySelectorAll('[role="alert"]')
      ).some(
        failure =>
          failure.closest('[aria-hidden="true"]') == null &&
          (failure.compareDocumentPosition(this) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0
      )
      const top = (above ? 60 : 0) + drawnBy(this)
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        width: 300,
        height: 20,
        right: 300,
        bottom: top + 20,
        toJSON: () => ({})
      }
    }
    restores.push(() => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    })
    let refuse = (): void => undefined
    let refusals = 0
    const { client } = await open(finished('undo', { canPropose: true }))
    client.proposeGame = async () => {
      refusals++
      if (refusals === 1) throw new Error('Refused.')
      return await new Promise<never>((_resolve, reject) => {
        refuse = () => {
          reject(new Error('Refused again.'))
        }
      })
    }
    await fill('Venue name (optional)', 'Another Field')
    await settle(300)
    await press('Save')
    await settle(300)
    expect(drawnBy(button('Cancel')), 'at rest').equals(0)
    // The next attempt takes the failure's room, and is refused at once.
    await press('Save')
    expect(drawnBy(button('Cancel'))).equals(60)
    await act(async () => {
      refuse()
    })
    const drawn: number[] = []
    for (const wait of [0, 30, 30, 300]) {
      await settle(wait)
      drawn.push(drawnBy(button('Cancel')))
    }
    expect(drawn).deep.equals([0, 0, 0, 0])
  })

  it('with Reduce Motion on fades the whole form to where the page scrolls it when it gets shorter', async () => {
    restores.push(laidOut(), preferMotion(true))
    // Read to its end, the page comes down by the 90 px of a card that goes.
    const proto = window.HTMLElement.prototype
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const top = find('Keep final') == null || going('Keep final') ? 90 : 0
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        width: 300,
        height: 20,
        right: 300,
        bottom: top + 20,
        toJSON: () => ({})
      }
    }
    restores.push(() => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    })
    await open(finished('undo'))
    await press('Reopen game')
    await settle(300)
    /** Each place a view around a button is drawn away from its own. */
    const drawnFrom = (label: string): string[] => {
      const by: string[] = []
      for (
        let node: HTMLElement | null = button(label);
        node != null;
        node = node.parentElement
      ) {
        const [, y] = /translateY\((-?\d+)px\)/.exec(node.style.transform) ?? []
        if (y != null) by.push(y)
      }
      return by
    }
    expect(drawnFrom('Save')).deep.equals([])
    await press('Keep final')
    // Once for the form and all in it.
    for (const label of ['Swap home and away', 'Save'])
      expect(drawnFrom(label), label).deep.equals(['-90'])
    await settle(300)
    expect(drawnFrom('Save')).deep.equals([])
  })
})
