import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { asGameScheduling, type GameProposal } from '../../common/gameApprovals'
import type { CreateGroup } from '../../common/groupCreation'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import type { SwapEffect } from '../../common/scoring/playsLost'
import { pressSchedule, typeSchedule } from '../../test/eventScheduleDom'
import {
  fill,
  find,
  layOutAll,
  mount as mountElement,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  byId,
  cameIn,
  endModalMotion,
  fadesOut,
  frame,
  modalUp,
  shrinksAway,
  tap,
  wentOut
} from '../../test/motionDom'
import { CachingClient } from '../sync/cachingClient'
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
  divisionId: 'division_demo',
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
  anchors: Array<{ teamId?: string; divisionId?: string }>
} {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const sent: GameProposal[] = []
  const created: CreateGroup[] = []
  const saved: GameSettingsResult[] = []
  const withdrawn: string[] = []
  const anchors: Array<{ teamId?: string; divisionId?: string }> = []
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
      participatingDivisions: [],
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
  describe('on a crossover, which takes an administrator of both its divisions', () => {
    /**
     * The Hawks' game with the Eagles, who play in the Hawks' division too
     * unless `north` leaves them out.
     */
    const crossover = (
      administers: string[],
      cross: { crossDivisionId?: string } = {
        crossDivisionId: 'division_south'
      },
      north = [home, away, replacement]
    ): ReturnType<typeof fixture> => {
      const f = fixture([])
      f.client.gameScheduling = async () =>
        asGameScheduling({
          game: { ...game, divisionId: 'division_north' },
          version: 'a'.repeat(64),
          canPropose: true,
          withdrawTeamIds: [home.id],
          administeredTeamIds: [home.id],
          ...cross
        })
      const teams = f.client.group.bind(f.client)
      f.client.group = async ref =>
        ref.kind !== 'division'
          ? await teams(ref)
          : asGroupDetail({
              nonMemberView: false,
              group: { ...home, id: ref.id, kind: 'division' },
              parents: [],
              children: [],
              competingTeams: ref.id === 'division_north' ? north : [away],
              participatingDivisions: [],
              staff: [],
              games: [],
              canManage: administers.includes(ref.id)
            })
      return f
    }
    const MUST = 'must approve changes.'

    it('says the other side must approve to an admin of the home division alone', async () => {
      await mount(crossover(['division_north']))
      expect(text()).includes(MUST)
    })

    it('says so to an admin of the away division alone', async () => {
      await mount(crossover(['division_south']))
      expect(text()).includes(MUST)
    })

    it('asks nobody of an admin of both, whichever side each team is on', async () => {
      await mount(
        crossover(['division_north', 'division_south'], undefined, [home])
      )
      expect(text()).not.includes(MUST)
      await press('Swap home and away')
      expect(text()).not.includes(MUST)
    })

    it('asks nobody for a side left as TBD, which is of no other division', async () => {
      const f = crossover(['division_north'], {})
      const read = f.client.gameScheduling.bind(f.client)
      f.client.gameScheduling = async id => {
        const state = await read(id)
        return { ...state, game: { ...state.game, awayTeamId: null } }
      }
      await mount(f)
      expect(text()).includes('TBD')
      expect(text()).not.includes(MUST)
    })

    it('goes by its own division once it no longer keeps its teams, as an ordinary game does', async () => {
      await mount(crossover(['division_north'], {}))
      expect(text()).not.includes(MUST)
      await unmount()
      await mount(crossover(['division_north']))
      await change('Demo Eagles')
      await press('Choose Demo Comets')
      await settle()
      expect(text()).not.includes(MUST)
    })
  })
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

  it('gives a scorekeeper no swap of a game with an open side, and says an administrator must change it', async () => {
    const f = fixture([])
    f.client.gameScheduling = async () =>
      asGameScheduling({ ...scorer(), game: { ...game, awayTeamId: null } })
    const asked = swapsOf(f)
    await mount(f)
    expect(disabled('Swap home and away')).equals(true)
    expect(disabled('Save')).equals(true)
    expect(text()).not.includes("As this game's scorekeeper")
    expect(text()).includes(
      'You need administrator access to change this game.'
    )
    expect(asked).length(0)
  })

  it('lets a division’s host give the open side a team, and opens nothing on the team they do not administer', async () => {
    const f = fixture([])
    f.client.ownGroups = async () => [league]
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game: { ...game, awayTeamId: null },
        version: 'a'.repeat(64),
        canPropose: true,
        withdrawTeamIds: [],
        administeredTeamIds: []
      })
    await mount(f)
    // The server refuses a host who takes out the named team, so its row
    // opens no selector and no placeholder is made for it.
    expect(find('Demo Hawks, Home')).equals(undefined)
    await press('TBD, Away · Team to be decided')
    await settle()
    await placeholder('Riverside Owls')
    expect(find('Demo Hawks, Home')).equals(undefined)
    expect(f.created).length(0)
    await press('Save')
    expect(f.created).length(1)
    expect(f.sent[0].game).deep.include({
      homeTeamId: home.id,
      awayTeamId: 'team_placeholder'
    })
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
    await settle(600)
    await fill('Search all teams', 'Comets')
    await settle(600)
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
    await endModalMotion()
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
  it('suggests around the side that stays, and the game’s division', async () => {
    const f = fixture()
    await mount(f)
    await change('Demo Eagles')
    expect(f.anchors.at(-1)).deep.equals({
      teamId: home.id,
      divisionId: 'division_demo'
    })
    // The team that stays is never offered for the other side.
    expect(find('Choose Demo Hawks')).equals(undefined)
    await press('Cancel team selector')
    await change('Demo Hawks')
    expect(f.anchors.at(-1)).deep.equals({
      teamId: away.id,
      divisionId: 'division_demo'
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
    expect(text()).not.includes('You need to manage a team or division')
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
    expect(text()).not.includes('Choose a different division')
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
  it('names who keeps a placeholder as the one to ask, and a team’s own people beside them', async () => {
    /** Demo Eagles as a placeholder that Demo Hawks keep. */
    const kept = (managed: string[]): ReturnType<typeof fixture> => {
      const f = fixture(managed)
      const own = f.client.group.bind(f.client)
      f.client.group = async ref => ({
        ...(await own(ref)),
        ...(ref.id === away.id ? { custodian: home } : {})
      })
      return f
    }
    await mount(kept([]))
    expect(text()).includes(
      'An administrator, coach or assistant of Demo Hawks and an administrator of Demo Hawks must approve changes.'
    )
    await unmount()
    // Demo Hawks' coach may answer for them, and not for what they keep.
    await mount(kept([home.id]))
    expect(text()).includes('An administrator of Demo Hawks must approve')
    expect(text()).not.includes('of Demo Eagles must approve')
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
      divisionId: 'division_demo'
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

  describe('as it changes', () => {
    let still: (() => void) | undefined
    let restoreTops: (() => void) | undefined
    afterEach(async () => {
      still?.()
      restoreTops?.()
      still = undefined
      restoreTops = undefined
    })

    /** Lays the two side rows out one under the other, 50 points apart. */
    function stackRows(): void {
      const proto = window.HTMLElement.prototype
      const saved = Object.getOwnPropertyDescriptor(proto, 'offsetTop')!
      Object.defineProperty(proto, 'offsetTop', {
        configurable: true,
        get(this: HTMLElement) {
          return this.dataset.testid === 'game-side-away' ? 50 : 0
        }
      })
      restoreTops = () => {
        Object.defineProperty(proto, 'offsetTop', saved)
      }
    }
    const sides = (homeId: string | null, awayId: string | null) => async () =>
      asGameScheduling({
        game: { ...game, homeTeamId: homeId ?? '', awayTeamId: awayId ?? '' },
        version: 'a'.repeat(64),
        canPropose: true,
        withdrawTeamIds: [home.id, away.id],
        administeredTeamIds: [home.id]
      })
    /** How far the row is drawn from its place. */
    const travelled = (side: 'home' | 'away'): number => {
      const found = /translateY\((-?[\d.]+)/.exec(
        byId(`game-side-${side}`)!.style.transform
      )
      return found == null ? 0 : Number(found[1])
    }
    const words = (side: 'home' | 'away', said: string): Element =>
      [...byId(`game-side-${side}`)!.querySelectorAll('[dir]')].find(
        node => node.textContent === said
      )!

    it('moves each row from the other’s place on a swap, its words fading on the way', async () => {
      still = preferMotion(false)
      stackRows()
      const f = fixture()
      f.client.gameScheduling = sides(home.id, null)
      await mount(f)
      const [first, second] = [byId('game-side-home'), byId('game-side-away')]
      const subtitle = words('away', 'Away · Team to be decided')
      // Where the commit that swaps them draws them, read before any frame.
      const drawn: number[] = []
      const watching = new window.MutationObserver(() => {
        if (byId('game-side-away') === first && drawn.length === 0)
          drawn.push(travelled('away'), travelled('home'))
      })
      for (const row of [first!, second!])
        watching.observe(row, { attributes: true })
      await act(async () => {
        button('Swap home and away').click()
      })
      watching.disconnect()
      // The same rows, drawn where they were in the frame that swaps them.
      expect(byId('game-side-away')).equals(first)
      expect(byId('game-side-home')).equals(second)
      expect(drawn).deep.equals([-50, 50])
      expect(subtitle.isConnected).equals(false)
      await settle(500)
      expect([travelled('home'), travelled('away')]).deep.equals([0, 0])
      expect(cameIn(words('home', 'Home · Team to be decided'))).equals(true)
      expect(cameIn(words('home', 'TBD'))).equals(false)
    })

    it('ends on the right rows when it is swapped again on the way', async () => {
      still = preferMotion(false)
      stackRows()
      const f = fixture()
      await mount(f)
      await act(async () => {
        button('Swap home and away').click()
      })
      await settle(60)
      // On its way a row opens no selector: it would be the other side's.
      expect(await tap(button('Demo Hawks, Away'))).equals(false)
      await act(async () => {
        button('Swap home and away').click()
      })
      // From where the row is, not from the other's place.
      expect(Math.abs(travelled('away'))).lessThan(50)
      await settle(500)
      expect([travelled('home'), travelled('away')]).deep.equals([0, 0])
      expect(button('Demo Eagles, Away')).not.equals(null)
      expect(await tap(button('Demo Hawks, Home'))).equals(true)
      expect(text()).includes('Choose Home Team')
    })

    it('moves nothing when both sides are TBD, and only fades with Reduce Motion on', async () => {
      stackRows()
      still = preferMotion(false)
      const open = fixture()
      open.client.gameScheduling = sides(null, null)
      await mount(open)
      const first = byId('game-side-home')
      await press('Swap home and away')
      expect(byId('game-side-home')).equals(first)
      expect([travelled('home'), travelled('away')]).deep.equals([0, 0])
      await unmount()
      still()

      still = preferMotion(true)
      const f = fixture()
      await mount(f)
      const [home1, away1] = [byId('game-side-home'), byId('game-side-away')]
      // The whole of each row gives way, its tile, words and chevron with it,
      // so that nothing in a row that stands is laid out anew.
      const row = (side: string): Element =>
        byId(`game-side-${side}`)!.querySelector('[role="button"]')!
      const went = [row('home'), row('away')].map(each => ({
        view: each.parentElement!,
        drawn: each.innerHTML
      }))
      await press('Swap home and away')
      expect([travelled('home'), travelled('away')]).deep.equals([0, 0])
      await frame()
      for (const { view, drawn } of went) {
        expect(wentOut(view)).equals(true)
        const { dummyClone } = view as HTMLElement & {
          dummyClone?: HTMLElement
        }
        expect(dummyClone!.querySelector('[role="button"]')!.innerHTML).equals(
          drawn
        )
      }
      expect([byId('game-side-home'), byId('game-side-away')]).deep.equals([
        home1,
        away1
      ])
      for (const [side, name] of [
        ['home', 'Demo Eagles'],
        ['away', 'Demo Hawks']
      ] as const) {
        expect(row(side).contains(words(side, name)), name).equals(true)
        expect(cameIn(row(side).parentElement), name).equals(true)
      }
    })

    for (const reduced of [false, true])
      it(`gives the focus back to a side’s row once a team or TBD is chosen for it, with Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
        still = preferMotion(reduced)
        const f = fixture()
        f.client.gameScheduling = sides(home.id, null)
        await mount(f)
        const row = button('TBD, Away · Team to be decided')
        for (const [held, choice, next] of [
          [
            'TBD, Away · Team to be decided',
            'Choose Demo Comets',
            'Demo Comets, Away'
          ],
          [
            'Demo Comets, Away',
            'TBD, Choose the team later',
            'TBD, Away · Team to be decided'
          ]
        ]) {
          button(held).focus()
          await press(held)
          await settle()
          await press(choice)
          await endModalMotion()
          await settle(100)
          expect(button(next), next).equals(row)
          expect(document.activeElement, next).equals(row)
        }
        // A swap still moves the rows, each with what it holds.
        const kept = byId('game-side-away')
        await press('Swap home and away')
        expect(byId('game-side-home') === kept).equals(!reduced)
      })

    it('keeps the side rows as they are while it saves and after a refusal, only disabled', async () => {
      const f = fixture()
      let refuse!: (error: Error) => void
      f.client.proposeGame = async () =>
        await new Promise((_resolve, reject) => {
          refuse = reject
        })
      await mount(f)
      const row = button('Demo Eagles, Away')
      const drawn = row.innerHTML
      await press('Save')
      expect(button('Demo Eagles, Away')).equals(row)
      expect(row.getAttribute('aria-disabled')).equals('true')
      expect(row.innerHTML).equals(drawn)
      await act(async () => {
        refuse(new Error('Not now'))
      })
      expect(text()).includes('Not now')
      expect(button('Demo Eagles, Away')).equals(row)
      expect(row.getAttribute('aria-disabled')).not.equals('true')
      expect(row.innerHTML).equals(drawn)
    })

    it('shrinks away its approval, its error and its withdrawal question, their words kept', async () => {
      still = preferMotion(false)
      const f = fixture([home.id, away.id])
      f.client.proposeGame = async () => {
        throw new Error('Refused for now')
      }
      f.client.gameScheduling = sides(home.id, null)
      await mount(f)
      const pick = async (row: string, choice: string): Promise<void> => {
        await press(row)
        await settle()
        await press(choice)
        await endModalMotion()
        await settle(300)
      }
      await pick('TBD, Away · Team to be decided', 'Choose Demo Comets')
      expect(byId('game-approval-line')!.textContent).includes('Demo Comets')
      await shrinksAway('game-approval-line', async () => {
        await press('Demo Comets, Away')
        await settle()
        await press('TBD, Choose the team later')
      })
      await endModalMotion()
      await press('Save')
      await settle(300)
      expect(byId('game-form-error')!.textContent).includes(
        'Reload game settings'
      )
      await shrinksAway('game-form-error', async () => {
        await press('TBD, Away · Team to be decided')
        await settle()
        await press('Choose Demo Eagles')
      })
      await endModalMotion()
      expect(byId(`game-withdraw-${home.id}`)).not.equals(null)
      await press('Withdraw Demo Hawks')
      await settle(300)
      await fadesOut(
        byId('game-withdrawal')!.querySelector('[role="button"]'),
        async () => {
          await press('Withdraw team')
        }
      )
      expect(text()).includes('Withdraw this team? The game stays')
      await shrinksAway('game-withdrawal', async () => {
        await press('Keep game')
      })
    })

    it('turns Save to Reset and Swap in place, and takes the warning away with it', async () => {
      still = preferMotion(false)
      const f = fixture([])
      f.client.gameScheduling = async () => scorer({ atBats: 5, innings: 2 })
      await mount(f)
      expect(byId('game-change-refused')).not.equals(null)
      await press('Swap home and away')
      await fadesOut(find('Save')!.parentElement, async () => {
        await press('Save')
      })
      expect(cameIn(find('Reset and Swap')!.parentElement)).equals(true)
      await shrinksAway('game-reset-warning', async () => {
        await press('Swap home and away')
      })
      expect(cameIn(find('Save')!.parentElement)).equals(true)
    })

    it('gives the form up to its loading line on Reload, and to a failed load', async () => {
      const f = fixture()
      f.client.proposeGame = async () => {
        throw new Error('Stale')
      }
      await mount(f)
      expect(byId('game-form-game')!.style.animationName).equals('FadeIn')
      await press('Save')
      let fail!: (error: Error) => void
      f.client.gameScheduling = async () =>
        await new Promise((_resolve, reject) => {
          fail = reject
        })
      const heading = document.querySelector('[role="heading"]')
      const page = byId('game-form-page')!
      await layOutAll(900)
      expect(page.style.minHeight).equals('')
      await fadesOut(byId('game-form-game'), async () => {
        await press('Reload game settings')
      })
      expect(byId('game-form-loading')!.style.animationName).equals('FadeIn')
      // A page scrolled down the form stays where it was.
      expect(getComputedStyle(page).minHeight).equals('900px')
      await fadesOut(byId('game-form-loading'), async () => {
        await act(async () => {
          fail(new Error('Game unavailable'))
        })
      })
      expect(byId('game-form-failed')!.textContent).includes('Game unavailable')
      expect(getComputedStyle(page).minHeight).not.equals('900px')
      expect(document.querySelector('[role="heading"]')).equals(heading)
    })

    it('sends a named game’s swap by the team ids it loaded', async () => {
      const f = fixture()
      f.client.gameScheduling = async () => scorer(undefined, true)
      const asked = swapsOf(f)
      await mount(f)
      await press('Swap home and away')
      await press('Save')
      expect(asked).length(1)
      expect(asked[0]).deep.include({
        homeTeamId: home.id,
        awayTeamId: away.id
      })
    })

    it('keeps a closed selector drawn until it has gone, and lets it choose nothing', async () => {
      const f = fixture()
      await mount(f)
      await change('Demo Eagles')
      await press('Cancel team selector')
      expect(modalUp(byId('team-selector'))).equals(false)
      await frame()
      expect(byId('team-selector')).not.equals(null)
      await endModalMotion()
      expect(byId('team-selector')).equals(null)
    })
  })
})
