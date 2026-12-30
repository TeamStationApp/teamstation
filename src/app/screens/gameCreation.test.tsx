import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { TeamStationClient } from '../../common/api'
import {
  asGameIntent,
  asGameScheduling,
  type GameProposal
} from '../../common/gameApprovals'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import * as dom from '../../test/gameFormDom'
import {
  byId,
  cameIn,
  endModalMotion,
  fadesOut,
  modalUp,
  onPlatform,
  shrinksAway
} from '../../test/motionDom'
import { venueDetail, venueField } from '../../test/venueDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameFormScreen, type GameSettingsResult } from './GameFormScreen'
import { GameSchedulingControls, GroupGameSchedule } from './GroupGameSchedule'

let root: Root | undefined

async function mount(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  await settle()
}
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 280))
  })
}
async function press(label: string): Promise<void> {
  const button = [
    ...document.querySelectorAll<HTMLElement>('[role="button"], [role="radio"]')
  ].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
  expect(button, label).not.equals(undefined)
  await act(async () => {
    button!.click()
  })
}
const team = asPublicGroup({
  id: 'team_demo',
  kind: 'team',
  name: 'Demo Hawks',
  locality: null,
  imageUrl: null
})
const away = asPublicGroup({
  ...team,
  id: 'team_away',
  name: 'Demo Eagles',
  external: true
})
const division = asPublicGroup({
  ...team,
  id: 'division_demo',
  kind: 'division',
  name: 'Demo Spring',
  startsOn: '2027-03-01',
  endsOn: '2027-05-31'
})
const game = asGameIntent({
  homeTeamId: team.id,
  awayTeamId: away.id,
  divisionId: null,
  startAt: '2029-07-01T19:00:00.000Z',
  venue: null,
  outsideTournament: null,
  status: 'scheduled'
})
function api(): TeamStationClient {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.discoverGroups = async () => [team, away]
  client.ownGroups = async () => [division]
  client.group = async ref =>
    asGroupDetail({
      nonMemberView: false,
      group:
        ref.kind === 'division' ? division : ref.id === away.id ? away : team,
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage: true
    })
  client.gameScheduling = async () => ({
    game,
    version: 'a'.repeat(64),
    canPropose: true,
    withdrawTeamIds: [team.id],
    administeredTeamIds: [team.id],
    canSwap: false,
    plays: undefined
  })
  client.gameProposals = async () => []
  return client
}
describe('team game schedule recovery', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    document.body.replaceChildren()
  })
  it('renders pending changes and sender-only declined projection; deletion errors remain retryable', async () => {
    const client = api()
    let opened = ''
    let removed = false
    client.gameProposals = async () => [
      {
        requestId: 'request_demo',
        gameId: 'game_demo',
        game: { ...game, venue: 'Demo Field' },
        previous: game,
        status: 'declined',
        sentAt: game.startAt,
        canDelete: true,
        version: null
      }
    ]
    client.deleteDeclinedGame = async () => {
      throw new Error('Delete offline')
    }
    await mount(
      <GroupGameSchedule
        client={client}
        groupRef={{ kind: 'team', id: team.id }}
        onRequest={id => {
          opened = id
        }}
      />
    )
    await press('Open game proposal')
    expect(opened).equals('request_demo')
    await press('Delete declined entry')
    expect(document.body.textContent).includes('Delete offline')
    client.deleteDeclinedGame = async (_id, scope) => {
      expect(scope).deep.equals({ kind: 'team', id: team.id })
      removed = true
    }
    await press('Delete declined entry')
    expect(removed).equals(true)
    client.gameProposals = async () => {
      throw new Error('Load offline')
    }
    await press('Delete declined entry')
    await press('Retry game proposals')
    expect(document.body.textContent).includes('Load offline')
  })
  it('confirms unilateral withdrawal, retains the confirmation on error and refreshes current rights on success', async () => {
    const client = api()
    let edited = false
    let changed = false
    client.withdrawFromGame = async () => {
      throw new Error('Withdrawal offline')
    }
    await mount(
      <GameSchedulingControls
        client={client}
        gameId="game_demo"
        teamNames={{ [team.id]: team.name }}
        onEdit={() => {
          edited = true
        }}
        onChanged={() => {
          changed = true
        }}
      />
    )
    await press('Propose game change')
    expect(edited).equals(true)
    await press('Withdraw Demo Hawks from game')
    await press('Keep game')
    await press('Withdraw Demo Hawks from game')
    await press('Confirm withdrawal')
    expect(document.body.textContent).includes('Withdrawal offline')
    client.withdrawFromGame = async () => {}
    client.gameScheduling = async () => {
      throw new Error('Lost authority')
    }
    await press('Confirm withdrawal')
    expect(changed).equals(true)
    expect(document.body.textContent).not.includes('Propose game change')
  })
})

/** Create Game and Game Settings with a side left TBD. */
describe('a game whose team is TBD, created and changed', () => {
  afterEach(dom.unmount)

  const eagles = asPublicGroup({
    ...team,
    id: 'team_eagles',
    name: 'Demo Eagles'
  })
  interface Tbd {
    client: TeamStationClient
    sent: GameProposal[]
    saved: GameSettingsResult[]
    groups: string[]
    swaps: unknown[]
    created: number
  }
  function tbdApi(): Tbd {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const f: Tbd = {
      client,
      sent: [],
      saved: [],
      groups: [],
      swaps: [],
      created: 0
    }
    client.ownGroups = async () => [division, team]
    client.relatedTeams = async () => [team, eagles]
    client.discoverGroups = async () => [team, eagles]
    client.group = async ref => {
      f.groups.push(ref.id)
      if (ref.kind === 'team' && ![team.id, eagles.id].includes(ref.id))
        throw new Error(`No team ${ref.id}`)
      return asGroupDetail({
        nonMemberView: false,
        group:
          ref.kind === 'division'
            ? division
            : ref.id === eagles.id
              ? eagles
              : team,
        parents: [],
        children: [],
        competingTeams: ref.kind === 'division' ? [team, eagles] : [],
        participatingDivisions: [],
        staff: [],
        games: [],
        canManage: ref.id !== eagles.id
      })
    }
    client.createGroup = async () => {
      f.created++
      throw new Error('No placeholder is made for TBD')
    }
    client.proposeGame = async body => {
      f.sent.push(body)
      return {
        id: 'request_tbd',
        status: 'accepted',
        gameId: 'game_tbd',
        proposedGameId: 'game_tbd',
        replacesGameId: null
      }
    }
    client.swapGameSides = async (_gameId, read) => {
      f.swaps.push(read)
      throw new Error('An open game is never swapped alone')
    }
    return f
  }
  /** The scheduling answer of a game whose sides are as given, `''` open. */
  const scheduling = (
    homeTeamId: string,
    awayTeamId: string,
    rights: { canPropose: boolean; canSwap: boolean; withdraw: string[] }
  ): ReturnType<typeof asGameScheduling> =>
    asGameScheduling({
      game: {
        ...game,
        homeTeamId,
        awayTeamId,
        divisionId: division.id,
        startAt: '2029-07-01T19:00:00.000Z'
      },
      version: 'b'.repeat(64),
      canPropose: rights.canPropose,
      withdrawTeamIds: rights.withdraw,
      administeredTeamIds: rights.withdraw,
      canSwap: rights.canSwap,
      plays: { atBats: 0, innings: 0, playsDigest: 'digest', generation: 1 }
    })
  async function create(
    f: Tbd,
    source: { kind: 'team' | 'division'; id: string }
  ): Promise<void> {
    await dom.mount(
      <GameFormScreen
        client={f.client}
        mode={{ kind: 'create', source }}
        onSaved={result => f.saved.push(result)}
        onCancel={() => undefined}
      />
    )
    await dom.settle()
  }
  async function edit(f: Tbd): Promise<void> {
    await dom.mount(
      <GameFormScreen
        client={f.client}
        mode={{ kind: 'edit', gameId: 'game_tbd' }}
        onSaved={result => f.saved.push(result)}
        onCancel={() => undefined}
      />
    )
    await dom.settle()
  }
  const tbdRow = (): Element | null =>
    document.querySelector('[data-testid="team-tbd"]')
  const saveDisabled = (): boolean =>
    dom.find('Save')!.getAttribute('aria-disabled') === 'true'
  async function pick(side: string, label: string): Promise<void> {
    await dom.press(side)
    await dom.settle()
    await dom.press(label)
    await dom.settle()
  }

  it('saves a team page’s game with the opponent TBD, making no team, and names it in the notice', async () => {
    const f = tbdApi()
    await create(f, { kind: 'team', id: team.id })
    // The team's own side opens no selector, so it is never TBD.
    expect(dom.find('Demo Hawks, Home')).equals(undefined)
    expect(saveDisabled()).equals(true)
    await dom.press('Choose Away Team')
    await dom.settle()
    expect(tbdRow()).not.equals(null)
    await dom.press('TBD, Choose the team later')
    await dom.settle()
    expect(dom.find('TBD, Away · Team to be decided')).not.equals(undefined)
    expect(saveDisabled()).equals(false)
    await dom.press('Save')
    await dom.settle()
    expect(f.created).equals(0)
    expect(f.sent).length(1)
    expect(f.sent[0].sender).deep.equals({ kind: 'team', id: team.id })
    expect(f.sent[0].game).deep.include({
      homeTeamId: team.id,
      awayTeamId: null
    })
    expect(f.saved.map(result => result.notice)).deep.equals([
      'Game scheduled: Demo Hawks vs TBD'
    ])
  })

  it('replaces a TBD opponent with a team before Save', async () => {
    const f = tbdApi()
    await create(f, { kind: 'team', id: team.id })
    await pick('Choose Away Team', 'TBD, Choose the team later')
    await pick('TBD, Away · Team to be decided', 'Choose Demo Eagles')
    expect(dom.find('Demo Eagles, Away')).not.equals(undefined)
    await dom.press('Save')
    await dom.settle()
    expect(f.sent[0].game).deep.include({ awayTeamId: eagles.id })
  })

  it('saves a division page’s game with both sides TBD, as the division', async () => {
    const f = tbdApi()
    await create(f, { kind: 'division', id: division.id })
    // Not before both sides are chosen: a side not chosen yet is no TBD.
    const both = 'You can schedule this game for both division participants.'
    const each = 'Each team must approve unless you can approve for it.'
    expect(dom.text()).includes(each).and.not.includes(both)
    await pick('Choose Home Team', 'TBD, Choose the team later')
    expect(dom.text()).includes(each).and.not.includes(both)
    await pick('Choose Away Team', 'TBD, Choose the team later')
    expect(dom.text()).includes(both)
    await dom.press('Save')
    await dom.settle()
    expect(f.created).equals(0)
    expect(f.sent[0].sender).deep.equals({ kind: 'division', id: division.id })
    expect(f.sent[0].game).deep.include({
      homeTeamId: null,
      awayTeamId: null,
      divisionId: division.id
    })
    expect(f.saved[0].notice).equals(
      'Game scheduled: TBD vs TBD in Demo Spring'
    )
  })

  it('loads an open side as TBD in Game Settings, offers TBD only there, and sends the team assigned to it', async () => {
    const f = tbdApi()
    f.client.gameScheduling = async () =>
      scheduling(team.id, '', {
        canPropose: true,
        canSwap: true,
        withdraw: [team.id]
      })
    await edit(f)
    // Only the named side's team is read; nothing asks for a team ''.
    expect(f.groups.filter(id => id !== division.id)).deep.equals([team.id])
    expect(dom.find('TBD, Away · Team to be decided')).not.equals(undefined)
    expect(saveDisabled()).equals(false)
    await dom.press('Demo Hawks, Home')
    await dom.settle()
    expect(tbdRow()).equals(null)
    await dom.press('Cancel team selector')
    await dom.settle()
    await pick('TBD, Away · Team to be decided', 'Choose Demo Eagles')
    // Eagles is no team this person manages: it approves the change.
    expect(dom.text()).includes('Demo Eagles')
    await dom.press('Save')
    await dom.settle()
    expect(f.sent).length(1)
    expect(f.sent[0]).deep.include({
      sender: { kind: 'team', id: team.id },
      gameId: 'game_tbd'
    })
    expect(f.sent[0].game).deep.include({
      homeTeamId: team.id,
      awayTeamId: eagles.id
    })
    expect(f.saved[0].notice).equals(
      'Game changes saved: Demo Hawks vs Demo Eagles'
    )
  })

  it('sends a swap of an open game as a proposal, never a swap alone, and leaves a swapper without proposal rights no Save', async () => {
    const f = tbdApi()
    f.client.gameScheduling = async () =>
      scheduling(team.id, '', {
        canPropose: true,
        canSwap: true,
        withdraw: [team.id]
      })
    await edit(f)
    await dom.press('Swap home and away')
    await dom.settle()
    expect(dom.find('TBD, Home · Team to be decided')).not.equals(undefined)
    await dom.press('Save')
    await dom.settle()
    expect(f.swaps).length(0)
    expect(f.sent).length(1)
    expect(f.sent[0].game).deep.include({
      homeTeamId: null,
      awayTeamId: team.id
    })
    expect(f.saved[0].notice).equals('Game changes saved: TBD vs Demo Hawks')
    await dom.unmount()

    const scorer = tbdApi()
    scorer.client.gameScheduling = async () =>
      scheduling(team.id, '', {
        canPropose: false,
        canSwap: true,
        withdraw: []
      })
    await edit(scorer)
    expect(saveDisabled()).equals(true)
    await dom.press('Swap home and away')
    await dom.settle()
    expect(saveDisabled()).equals(true)
    expect(scorer.swaps).length(0)
    expect(scorer.sent).length(0)
  })

  it('changes a both-open division game as its division, and names one side', async () => {
    const f = tbdApi()
    f.client.gameScheduling = async () =>
      scheduling('', '', { canPropose: true, canSwap: false, withdraw: [] })
    await edit(f)
    expect(f.groups.filter(id => id !== division.id)).deep.equals([])
    await pick('TBD, Home · Team to be decided', 'Choose Demo Hawks')
    await dom.press('Save')
    await dom.settle()
    expect(f.sent[0].sender).deep.equals({ kind: 'division', id: division.id })
    expect(f.sent[0]).not.have.property('initiatingTeamId')
    expect(f.sent[0].game).deep.include({
      homeTeamId: team.id,
      awayTeamId: null
    })
    expect(f.saved[0].notice).equals('Game changes saved: Demo Hawks vs TBD')
  })

  describe('as it changes', () => {
    let still: (() => void) | undefined
    let web: (() => void) | undefined
    afterEach(() => {
      still?.()
      web?.()
      still = undefined
      web = undefined
    })
    const searched = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(
        '[aria-label="Search all teams"]'
      )!

    it('shows a choice at once, and draws the selector until it has gone', async () => {
      const f = tbdApi()
      await create(f, { kind: 'division', id: division.id })
      await dom.press('Choose Home Team')
      await dom.settle()
      await dom.fill('Search all teams', 'Haw')
      await dom.press('TBD, Choose the team later')
      expect(dom.find('TBD, Home · Team to be decided')).not.equals(undefined)
      expect(modalUp(byId('team-selector'))).equals(false)
      // The other side's, opened as this one leaves, starts empty.
      await dom.press('Choose Away Team')
      expect(modalUp(byId('team-selector'))).equals(true)
      expect(searched().value).equals('')
      expect(dom.text()).includes('Choose Away Team')
      await dom.press('Cancel team selector')
      await endModalMotion()
      expect(byId('team-selector')).equals(null)
    })

    it('lets the selector go at once on Android, which reports no end', async () => {
      const f = tbdApi()
      await create(f, { kind: 'division', id: division.id })
      web = onPlatform('android')
      await dom.press('Choose Home Team')
      await dom.settle()
      await dom.press('TBD, Choose the team later')
      expect(byId('team-selector')).equals(null)
    })

    it('moves a team and an unchosen side on a swap, and neither of two unchosen', async () => {
      still = dom.preferMotion(false)
      const f = tbdApi()
      await create(f, { kind: 'team', id: team.id })
      const [home, open] = [byId('game-side-home'), byId('game-side-away')]
      const title = [...open!.querySelectorAll('[dir]')].find(
        node => node.textContent === 'Choose Away Team'
      )!
      await fadesOut(title, async () => {
        await dom.press('Swap home and away')
      })
      expect(byId('game-side-away')).equals(home)
      expect(byId('game-side-home')).equals(open)
      expect(dom.find('Choose Home Team')).not.equals(undefined)
      await dom.unmount()

      await create(tbdApi(), { kind: 'division', id: division.id })
      const first = byId('game-side-home')
      await dom.press('Swap home and away')
      expect(byId('game-side-home')).equals(first)
    })

    it('grows and shrinks the date warning, its division line kept', async () => {
      still = dom.preferMotion(false)
      await create(tbdApi(), { kind: 'division', id: division.id })
      expect(byId('game-division-line')!.textContent).includes(
        'In Demo Spring.'
      )
      await dom.fill('Date', '2031-01-05')
      expect(byId('game-date-warning')).not.equals(null)
      await dom.settle(300)
      await shrinksAway('game-date-warning', async () => {
        await dom.press('Dismiss date warning')
      })
    })

    it('says who may create a game here on a line of its own', async () => {
      const f = tbdApi()
      const group = f.client.group.bind(f.client)
      f.client.group = async ref => ({
        ...(await group(ref)),
        canManage: false
      })
      await create(f, { kind: 'division', id: division.id })
      expect(byId('game-create-refused')!.textContent).equals(
        'You need administrator access to create a game here.'
      )
    })

    it('picks and clears a field, the picker drawn until it has gone', async () => {
      still = dom.preferMotion(false)
      const f = tbdApi()
      const summary = {
        id: 'ven_harbor',
        placeId: 'harbor-field',
        name: 'Harbor Field',
        address: '1 Demo Way, Demo City',
        owners: [],
        pendingClaim: false,
        claimed: false,
        group: 'unclaimed' as const,
        league: false,
        distanceKm: null
      }
      f.client.venues = async () => [summary]
      f.client.venue = async () =>
        venueDetail({
          ...summary,
          fields: [
            venueField({
              id: 'fld_a',
              name: 'Harbor Diamond',
              sizes: ['60/90']
            })
          ]
        })
      await create(f, { kind: 'division', id: division.id })
      const row = byId('game-field')!
      await dom.press('Field: none chosen')
      await dom.press('Cancel field picker')
      expect(modalUp(byId('field-picker'))).equals(false)
      await endModalMotion()
      expect(byId('field-picker')).equals(null)
      const none = [...row.querySelectorAll('[dir]')].find(
        node => node.textContent === 'Choose a field from the registry'
      )!
      await dom.press('Field: none chosen')
      await dom.settle(50)
      await fadesOut(none, async () => {
        await dom.press('Harbor Field, 1 Demo Way, Demo City')
        await dom.settle(20)
      })
      expect(modalUp(byId('field-picker'))).equals(false)
      await endModalMotion()
      expect(byId('game-field')).equals(row)
      expect(row.textContent).includes('Harbor Diamond')
      expect(byId('place-locked-note')).not.equals(null)
      await dom.settle(300)
      await shrinksAway('game-clear-field', async () => {
        await dom.press('Clear field')
      })
      expect(byId('place-locked-note')).equals(null)
      expect(dom.text()).includes('Choose a field from the registry')
    })

    it('gives the game form up to a practice’s and back, the draft and the Title field with it', async () => {
      const f = tbdApi()
      await create(f, { kind: 'team', id: team.id })
      const title = document.querySelector('[role="heading"]')
      expect(title!.textContent).equals('Create Game')
      const types = byId('game-form-types')
      await fadesOut(byId('game-form-game'), async () => {
        await dom.press('Practice')
      })
      expect(title!.isConnected).equals(false)
      expect(byId('game-form-types')).equals(types)
      expect(byId('game-form-event')!.style.animationName).equals('FadeIn')
      expect(byId('event-title')).equals(null)
      await dom.fill('Notes (optional)', 'Bring water')
      await dom.press('Other')
      await dom.settle(40)
      expect(byId('event-title')!.style.animationName).equals('FadeIn')
      await fadesOut(byId('event-title'), async () => {
        await dom.press('Practice')
      })
      await fadesOut(byId('game-form-event'), async () => {
        await dom.press('Game')
      })
      await dom.press('Practice')
      expect(
        document.querySelector<HTMLTextAreaElement>(
          '[aria-label="Notes (optional)"]'
        )!.value
      ).equals('Bring water')
      await dom.settle(40)
      expect(cameIn(document.querySelector('[role="heading"]'))).equals(true)
    })
  })
})
