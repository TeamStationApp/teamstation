import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Platform } from 'react-native'

import {
  asHomeLists,
  asRosterEntry,
  type HomeLists,
  type RosterEntry,
  TeamStationClient
} from '../../common/api'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import {
  buttons,
  fill,
  find,
  layOutAll,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { FadingButton } from '../components/FadingButton'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { type PracticeSetup, PracticeSetupScreen } from './PracticeSetupScreen'

const SEARCH = 'Search teams'
const HOME = 'Tap to select team'
const AWAY = 'Tap to select away team'
const PLACEHOLDERS = 'Use placeholder teams'
const START = 'Start Practice Game'

const member = (
  id: string,
  name: string,
  seasonName: string | null = null
): Record<string, unknown> => ({
  id,
  name,
  shortName: null,
  logoPath: null,
  record: seasonName == null ? null : { w: 1, l: 2, t: 0, seasonName },
  direct: true,
  source: 'member'
})
const follow = (id: string, name: string): Record<string, unknown> => ({
  id,
  name,
  kind: 'team',
  imageUrl: null,
  locality: null,
  direct: true,
  source: 'follow'
})
const lists = (...teams: Array<Record<string, unknown>>): HomeLists =>
  asHomeLists({ teams, seasons: [], leagues: [] })

const owls = member('tem_owls', 'Demo Owls', 'Demo Fall')
const herons = member('tem_herons', 'Demo Terns')
const three = lists(owls, herons, follow('tem_hawks', 'Demo Hawks'))

const player: RosterEntry = asRosterEntry({
  userId: userIdOfGumbo(4001),
  gumboId: 4001,
  shortName: 'Mookie Betts',
  nameFormat: 'full',
  avatarUrl: null,
  jersey: '50',
  positions: ['RF'],
  bats: 'right',
  throws: 'right',
  isPlayer: true,
  role: 'member',
  section: 'player',
  staffRoles: [],
  inheritedFrom: null
})

interface Server {
  client: TeamStationClient
  /** How many times Home's feed was read. */
  homes: number
  home: () => Promise<HomeLists>
  stored?: HomeLists
  roster: (id: string) => Promise<RosterEntry[]>
}

function server(answer: HomeLists = three): Server {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const made: Server = {
    client,
    homes: 0,
    home: async () => answer,
    roster: async () => [player]
  }
  client.home = async () => {
    made.homes++
    return await made.home()
  }
  client.cached = async <T,>(): Promise<T | undefined> =>
    made.stored as T | undefined
  client.roster = async id => await made.roster(id)
  client.group = async ref => {
    const league = 'Demo League'
    return asGroupDetail({
      nonMemberView: false,
      group: asPublicGroup({
        id: ref.id,
        kind: 'team',
        name: ref.id === 'tem_owls' ? 'Demo Owls' : 'Demo Terns',
        imageUrl: null,
        locality: null,
        parentNames: [league]
      }),
      parents: [],
      children: [],
      competingTeams: [],
      participatingSeasons: [
        asPublicGroup({
          id: 'sea_fall',
          kind: 'season',
          name: 'Demo Fall',
          imageUrl: null,
          locality: null,
          parentNames: [league]
        })
      ],
      staff: [],
      games: [],
      canManage: false
    })
  }
  return made
}

/** What the app holds, which outlives the screen. */
let held: PracticeSetup = {}
let starts = 0
let showScreen: ((shown: boolean) => void) | undefined

function Shell({ client }: { client: TeamStationClient }): React.ReactElement {
  const [setup, setSetup] = useState<PracticeSetup>({})
  const [shown, setShown] = useState(true)
  held = setup
  showScreen = setShown
  return shown ? (
    <PracticeSetupScreen
      client={client}
      setup={setup}
      onChange={setSetup}
      onStart={() => {
        starts++
      }}
    />
  ) : (
    <></>
  )
}

/** A button on show: not one that is fading out or hidden. */
const live = (label: string): HTMLElement | undefined =>
  buttons().find(
    node =>
      node.closest('[aria-hidden="true"]') == null &&
      (node.getAttribute('aria-label') ?? node.textContent ?? '').startsWith(
        label
      )
  )
const disabled = (label: string): boolean =>
  live(label)?.getAttribute('aria-disabled') === 'true'
async function tap(label: string): Promise<void> {
  const node = live(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
  await settle(0)
}
const cards = (): string[] =>
  [...document.querySelectorAll('[data-testid="group-search-card"]')].map(
    node => node.textContent ?? ''
  )
/** The cards that are not collapsing. */
const standing = (): string[] =>
  [...document.querySelectorAll('[data-testid="group-search-card"]')]
    .filter(node => node.closest('[aria-hidden="true"]') == null)
    .map(node => node.textContent ?? '')

describe('Practice Scoring: the setup screen', function () {
  this.timeout(20000)
  beforeEach(() => {
    held = {}
    starts = 0
  })
  afterEach(unmount)

  it('starts with both sides blank and Start disabled, and starts once both are filled', async function () {
    await mount(<Shell client={server().client} />)
    expect(text()).contains('Practice Scoring')
    expect(live(HOME)).not.equals(undefined)
    expect(live(AWAY)).not.equals(undefined)
    expect(disabled(START)).equals(true)
    expect(disabled(PLACEHOLDERS)).equals(false)
    await tap(START)
    expect(starts).equals(0)

    await tap(PLACEHOLDERS)
    await settle()
    expect(held.home?.name).equals('Pine Valley Herons')
    expect(held.away?.name).equals('Copper Hill Foxes')
    expect(live('Pine Valley Herons')?.textContent).contains('Placeholder team')
    expect(live(HOME)).equals(undefined)
    expect(disabled(PLACEHOLDERS)).equals(true)
    expect(disabled(START)).equals(false)
    await tap(START)
    expect(starts).equals(1)
  })

  it('fills only the blank side with a placeholder', async function () {
    const made = server()
    await mount(<Shell client={made.client} />)
    await tap(AWAY)
    await settle()
    await tap('Demo Owls')
    await settle()
    expect(held.home).equals(undefined)
    expect(held.away?.id).equals('tem_owls')
    expect(disabled(START)).equals(true)
    await tap(PLACEHOLDERS)
    await settle()
    expect(held.home?.placeholder).equals(true)
    expect(held.away?.id).equals('tem_owls')
  })

  it('names a real team’s season and league once each, and replaces it from its row', async function () {
    await mount(<Shell client={server().client} />)
    await tap(HOME)
    await settle()
    await tap('Demo Owls')
    await settle()
    expect(held.home).deep.equals({
      id: 'tem_owls',
      name: 'Demo Owls',
      logoUrl: null,
      affiliations: 'Demo Fall · Demo League',
      placeholder: false,
      roster: [player]
    })
    const row = document.querySelector('[data-testid="practice-home"]')!
    expect(row.textContent).contains('Demo Fall · Demo League')
    await act(async () => {
      row.querySelector<HTMLElement>('[role="button"]')!.click()
    })
    await settle()
    await tap('Demo Terns')
    await settle()
    expect(held.home?.id).equals('tem_herons')
  })

  it('draws two subtitle lines on a filled row and all of the placeholder row’s, which has no chevron', async function () {
    await mount(<Shell client={server().client} />)
    const chevrons = (id: string): number =>
      (
        document
          .querySelector(`[data-testid="${id}"]`)!
          .textContent!.match(/chevron_right/g) ?? []
      ).length
    const lines = (label: string): string => {
      const leaf = [...document.querySelectorAll<HTMLElement>('div')].find(
        node => node.children.length === 0 && node.textContent === label
      )!
      return getComputedStyle(leaf).getPropertyValue('-webkit-line-clamp')
    }
    expect(chevrons('practice-placeholders')).equals(0)
    expect(chevrons('practice-home')).equals(1)
    expect(lines('Fill empty home or away with mock placeholder teams')).equals(
      ''
    )
    await tap(PLACEHOLDERS)
    await settle()
    expect(lines('Placeholder team')).equals('2')
  })
})

describe('Practice Scoring: the button that fades', function () {
  this.timeout(10000)
  afterEach(unmount)

  it('takes a press only while enabled, and is announced once', async function () {
    let presses = 0
    let enable: (on: boolean) => void = () => undefined
    const Demo = (): React.ReactElement => {
      const [on, setOn] = useState(false)
      enable = setOn
      return (
        <FadingButton
          label="Go"
          enabled={on}
          color="#123456"
          onPress={() => {
            presses++
          }}
        />
      )
    }
    await mount(<Demo />)
    const announced = (): HTMLElement[] =>
      buttons().filter(
        node =>
          node.textContent === 'Go' &&
          node.closest('[aria-hidden="true"]') == null
      )
    expect(announced()).length(1)
    await act(async () => {
      announced()[0].click()
    })
    expect(presses).equals(0)
    await act(async () => {
      enable(true)
    })
    await settle()
    expect(announced()).length(1)
    await act(async () => {
      announced()[0].click()
    })
    expect(presses).equals(1)
    // Fading out it keeps its look, rather than dropping to half at once.
    await act(async () => {
      enable(false)
    })
    expect(getComputedStyle(announced()[0]).opacity).equals('1')
    await act(async () => {
      announced()[0].click()
    })
    expect(presses).equals(1)
  })
})

describe('Practice Scoring: the team search', function () {
  this.timeout(30000)
  beforeEach(() => {
    held = {}
  })
  afterEach(unmount)

  it('lists the member’s teams, without those followed or the other side’s', async function () {
    await mount(<Shell client={server().client} />)
    await tap(HOME)
    await settle()
    expect(text()).contains('Select Home Team')
    expect(cards()).length(2)
    expect(cards()[0]).contains('Demo Owls').and.contains('Demo Fall')
    expect(text()).not.contains('Demo Hawks')
    await tap('Demo Owls')
    await settle()
    await tap(AWAY)
    await settle()
    expect(text()).contains('Select Away Team')
    expect(cards().join()).contains('Demo Terns').and.not.contains('Demo Owls')
  })

  it('says so when the only team is on the other side', async function () {
    await mount(<Shell client={server(lists(owls)).client} />)
    await tap(HOME)
    await settle()
    await tap('Demo Owls')
    await settle()
    await tap(AWAY)
    await settle()
    expect(text()).contains('not a member of any other teams')
  })

  it('filters by name, keeping a row until it has collapsed, and says when none match', async function () {
    await mount(<Shell client={server().client} />)
    await tap(HOME)
    await settle()
    await layOutAll()
    await fill(SEARCH, ' owl')
    await settle(20)
    expect(cards()).length(2)
    expect(standing()).length(1)
    await settle(1500)
    expect(cards()).length(1)
    await fill(SEARCH, '')
    await settle(400)
    expect(standing()).length(2)
    await fill(SEARCH, 'zebra')
    await settle(500)
    expect(text()).contains('No teams match "zebra".')
    expect(cards()).length(0)
  })

  it('shows a spinner while it reads, and says when there are no teams', async function () {
    const made = server()
    let answer: (value: HomeLists) => void = () => undefined
    made.home = async () =>
      await new Promise<HomeLists>(resolve => {
        answer = resolve
      })
    await mount(<Shell client={made.client} />)
    await tap(HOME)
    expect(
      document.querySelector('[data-testid="Practice teams loading"]')
    ).not.equals(null)
    await act(async () => {
      answer(lists(follow('tem_hawks', 'Demo Hawks')))
    })
    await settle(500)
    expect(text()).contains('You are not a member of any teams yet.')
    expect(
      document.querySelector('[data-testid="Practice teams loading"]')
    ).equals(null)
  })

  it('offers Retry in the list’s place when nothing could be read', async function () {
    const made = server()
    const works = made.home
    made.home = async () => {
      throw new Error('no signal')
    }
    await mount(<Shell client={made.client} />)
    await tap(HOME)
    await settle(400)
    expect(text()).contains('Could not load your teams.')
    // Closed and opened again, it does not ask by itself.
    await tap('Cancel')
    await tap(HOME)
    await settle(400)
    expect(made.homes).equals(1)
    made.home = works
    await tap('Retry')
    await settle(400)
    expect(made.homes).equals(2)
    expect(standing()).length(2)
  })

  it('paints the stored teams before the answer, and keeps them under a failure', async function () {
    const made = server()
    made.stored = lists(owls)
    let fail: (reason: Error) => void = () => undefined
    made.home = async () =>
      await new Promise<HomeLists>((_resolve, reject) => {
        fail = reject
      })
    await mount(<Shell client={made.client} />)
    await tap(HOME)
    await settle(400)
    expect(standing()).length(1)
    expect(text()).not.contains('Could not load')
    await act(async () => {
      fail(new Error('no signal'))
    })
    await settle()
    expect(standing()).length(1)
    expect(text()).contains('Could not load your teams.')
    made.home = async () => three
    await tap('Retry')
    await settle(1600)
    expect(standing()).length(2)
    expect(text()).not.contains('Could not load')
  })

  it('stays open when a picked team cannot be read, and picks it on Retry', async function () {
    const made = server()
    made.roster = async () => {
      throw new Error('not stored')
    }
    await mount(<Shell client={made.client} />)
    await tap(HOME)
    await settle()
    await tap('Demo Owls')
    await settle()
    expect(text()).contains('Could not load Demo Owls.')
    expect(held.home).equals(undefined)
    // A team with nobody on it can be picked.
    made.roster = async () => []
    await tap('Retry')
    await settle()
    expect(held.home?.roster).deep.equals([])
  })

  it('drops a team that answers after Cancel, and takes one pick at a time', async function () {
    const made = server()
    const asked: string[] = []
    let answer: (value: RosterEntry[]) => void = () => undefined
    made.roster = async id => {
      asked.push(id)
      return await new Promise<RosterEntry[]>(resolve => {
        answer = resolve
      })
    }
    await mount(<Shell client={made.client} />)
    await tap(HOME)
    await settle()
    await tap('Demo Owls')
    expect(document.querySelectorAll('[role="progressbar"]').length).equals(1)
    await tap('Demo Terns')
    expect(asked).deep.equals(['tem_owls'])
    await tap('Cancel')
    await act(async () => {
      answer([player])
    })
    await settle()
    expect(held.home).equals(undefined)
  })

  it('reads Home’s feed once a visit, however often it is opened, with 300 teams', async function () {
    const made = server(
      lists(
        ...Array.from({ length: 300 }, (_, index) =>
          member(`tem_${index}`, `Demo Team ${index}`)
        )
      )
    )
    await mount(<Shell client={made.client} />)
    await tap(PLACEHOLDERS)
    await settle()
    expect(made.homes).equals(0)
    await tap('Pine Valley Herons')
    await settle()
    expect(cards().length).within(1, 60)
    await tap('Cancel')
    await tap('Copper Hill Foxes')
    await settle()
    await tap('Cancel')
    await tap('Pine Valley Herons')
    await settle()
    await tap('Cancel')
    // A game covers the screen, and leaving it draws the screen again.
    await act(async () => {
      showScreen?.(false)
    })
    await act(async () => {
      showScreen?.(true)
    })
    await tap('Pine Valley Herons')
    await settle()
    expect(cards().length).within(1, 60)
    expect(made.homes).equals(1)
    // More than ten rows leave at once: the list fades as one.
    await fill(SEARCH, 'Team 299')
    await settle(500)
    expect(standing()).length(1)
  })

  it('docks its field at the foot of a phone, at the cards’ width', async function () {
    const os = Platform.OS
    ;(Platform as { OS: string }).OS = 'ios'
    try {
      await mount(<Shell client={server().client} />)
      await tap(HOME)
      await settle()
      const dock = document.querySelector('[data-testid="search-dock"]')
      expect(dock?.querySelector(`[aria-label="${SEARCH}"]`)).not.equals(null)
      expect(
        document.querySelector('[data-testid="search-field-clearance"]')
      ).not.equals(null)
    } finally {
      await unmount()
      ;(Platform as { OS: string }).OS = os
    }
  })
})

describe('Practice Scoring: the shared search card', function () {
  this.timeout(10000)
  afterEach(unmount)
  const group = asPublicGroup({
    id: 'tem_owls',
    kind: 'team',
    name: 'Demo Owls',
    imageUrl: null,
    locality: null,
    external: true,
    parentNames: ['Demo League']
  })

  it('draws its own lines and a chevron with neither new prop', async function () {
    await mount(
      <GroupSearchCard
        group={group}
        accessibilityLabel="Owls"
        onPress={() => undefined}
      />
    )
    expect(text()).contains('Parents: Demo League\nPlaceholder team')
    expect(text().match(/chevron_right/g)).length(1)
    expect(find('Owls')).not.equals(undefined)
  })

  it('draws the detail in their place, and a spinner in the chevron’s', async function () {
    await mount(
      <GroupSearchCard
        group={group}
        accessibilityLabel="Owls"
        detail="Demo Fall"
        busy
        onPress={() => undefined}
      />
    )
    expect(text()).contains('Demo Fall').and.not.contains('Demo League')
    expect(text()).not.contains('chevron_right')
    expect(document.querySelector('[role="progressbar"]')).not.equals(null)
    await press('Owls')
  })
})
