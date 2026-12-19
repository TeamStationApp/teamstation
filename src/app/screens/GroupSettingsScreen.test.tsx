import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'
import Animated from 'react-native-reanimated'

import { asManagePage, TeamStationClient } from '../../common/api'
import { resolveGameRules } from '../../common/gameRules/resolve'
import type { GroupRef } from '../../common/groupCreation'
import { DEFAULT_PLAYING_TIME_RULES } from '../../common/playingTimeRules'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import { formatDateRange } from '../../common/seasonTimeFrames'
import { servedGameRules } from '../../common/servedGameRules'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { buttons, filledButtons } from '../../test/filledButtons'
import {
  buttons as pressables,
  endLeavingDialogs,
  fill,
  find,
  finishModals,
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
import { CardDivider } from '../components/Card'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { DateRangeRow } from '../components/DateRangeRow'
import { PickerScene } from '../components/PickerScene'
import { PictureSheet } from '../components/PictureSheet'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SponsorFeaturesCard } from '../sponsors/SponsorFeaturesCard'
import { tsBallpark } from '../theme/tsBallpark'
import { UmpireSettingsCard } from '../umpires/UmpireSettingsCard'
import { noteGameRulesWrite, onGameRulesWrite } from './gameRulesWrites'
import { GroupSettingsScreen } from './GroupSettingsScreen'
import { InvitationsWaiting } from './InvitationsWaiting'
import { SafesportRow } from './SafesportRow'

function fixture(kind: GroupRef['kind'] = 'team'): {
  client: TeamStationClient
  calls: unknown[]
  controls: {
    fail: boolean
    allowed: boolean
    roster: boolean
    external: boolean
  }
} {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const calls: unknown[] = []
  const controls = {
    fail: false,
    allowed: true,
    roster: false,
    external: false
  }
  let group = asGroupDetail({
    group: {
      kind,
      id: 'canonical',
      name: 'Bluebirds',
      imageUrl: null,
      locality:
        kind === 'division'
          ? null
          : {
              city: 'Toronto',
              region: 'Ontario',
              country: 'Canada',
              placeId: null,
              timezone: 'America/Toronto'
            },
      startsOn: kind === 'division' ? '2027-03-01' : null,
      endsOn: kind === 'division' ? '2027-05-31' : null
    },
    parents: [],
    children: [],
    competingTeams: [],
    participatingDivisions: [],
    games: [],
    staff: [],
    canManage: true,
    nonMemberView: false,
    canViewPrivate: true
  })
  client.group = async () => {
    if (controls.fail) throw new Error('Settings unavailable')
    return {
      ...group,
      group: { ...group.group, external: controls.external },
      canManage: controls.allowed,
      canManageRoster: controls.roster
    }
  }
  client.managePage = async (asked, id) =>
    asManagePage({
      scope: { kind: asked, id, name: 'Bluebirds' },
      tree: { leagues: [], divisions: [], teams: [] },
      people: [],
      pending: [],
      invites: []
    })
  client.roster = async () => []
  client.gameProposals = async () => []
  client.updateGroup = async (ref, body) => {
    calls.push([ref, body])
    if (controls.fail) throw new Error('Save unavailable')
    group = {
      ...group,
      group: {
        ...group.group,
        ...body,
        imageUrl:
          body.picture == null
            ? group.group.imageUrl
            : 'https://images.example.test/group.png'
      }
    }
    return group.group
  }
  return { client, calls, controls }
}

/** Division settings' Time frame row, whatever it reads. */
const timeFrameRow = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => node.getAttribute('aria-label')?.startsWith('Time frame: ') === true
  )
const timeFrame = (): string | null | undefined =>
  timeFrameRow()?.getAttribute('aria-label')

describe('a division’s time frame', () => {
  afterEach(unmount)
  const division = { kind: 'division' as const, id: 'canonical' }
  async function open(
    f: ReturnType<typeof fixture>,
    onChanged?: () => void
  ): Promise<void> {
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'division', id: 'alias' }}
        onChanged={onChanged}
      />
    )
    await settle()
  }
  async function chooseDivision(label: string): Promise<void> {
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[role="radio"][aria-label="${label}"]`)!
        .click()
    })
  }

  it('saves a division and a custom range as their dates alone, and reads the division again', async () => {
    const f = fixture('division')
    let changed = 0
    await open(f, () => {
      changed++
    })
    expect(timeFrame()).equals('Time frame: Spring 2027')
    expect(text()).includes(
      'Editing this reference time frame does not move scheduled games.'
    )
    await press('Time frame: Spring 2027')
    await chooseDivision('Fall 2027')
    // A division alone saves nothing.
    expect(f.calls).deep.equals([])
    await press('Use this range')
    await settle()
    await finishModals()
    expect(f.calls).deep.equals([
      [division, { startsOn: '2027-09-01', endsOn: '2027-11-30' }]
    ])
    expect(changed).equals(1)
    expect(timeFrame()).equals('Time frame: Fall 2027')

    await press('Time frame: Fall 2027')
    await press('2027-09-07')
    await press('2027-09-20')
    await press('Use this range')
    await settle()
    await finishModals()
    expect(f.calls[1]).deep.equals([
      division,
      { startsOn: '2027-09-07', endsOn: '2027-09-20' }
    ])
    expect(changed).equals(2)
    expect(timeFrame()).equals(
      `Time frame: ${formatDateRange('2027-09-07', '2027-09-20')}`
    )
  })

  it('says Not set with no dates', async () => {
    const f = fixture('division')
    const group = f.client.group.bind(f.client)
    f.client.group = async ref => {
      const detail = await group(ref)
      return {
        ...detail,
        group: { ...detail.group, startsOn: null, endsOn: null }
      }
    }
    await open(f)
    expect(timeFrame()).equals('Time frame: Not set')
  })

  it('is locked while its save is out, and keeps the stored dates when it is refused', async () => {
    const f = fixture('division')
    let refuse: () => void = () => undefined
    f.client.updateGroup = async () =>
      await new Promise((_resolve, reject) => {
        refuse = () => {
          reject(new Error('The division could not be saved'))
        }
      })
    let changed = 0
    await open(f, () => {
      changed++
    })
    const dividers = drawnProps(CardDivider).length
    await press('Time frame: Spring 2027')
    await chooseDivision('Fall 2027')
    await press('Use this range')
    await finishModals()
    expect(timeFrameRow()!.getAttribute('aria-disabled')).equals('true')
    await endLeavingDialogs()
    await press('Time frame: Spring 2027')
    expect(find('Use this range')).equals(undefined)
    await act(async () => {
      refuse()
    })
    await settle()
    // Said under the row it was chosen in, not at the foot of the screen.
    const alerts = document.querySelectorAll('[role="alert"]')
    expect(alerts).length(1)
    expect(alerts[0].textContent).equals('The division could not be saved')
    expect(
      timeFrameRow()!.compareDocumentPosition(alerts[0]) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    // The row's own note stays, above the alert.
    expect(text()).includes(
      'Editing this reference time frame does not move scheduled games.'
    )
    // Inset as the card's content, not against its edge.
    expect(getComputedStyle(alerts[0].parentElement!).paddingLeft).equals(
      '16px'
    )
    // In the row's own place in the card: no divider, and no second gap.
    expect(getComputedStyle(alerts[0].parentElement!).paddingTop).equals('0px')
    expect(drawnProps(CardDivider).length).equals(dividers)
    expect(find('Retry settings')).equals(undefined)
    expect(timeFrame()).equals('Time frame: Spring 2027')
    expect(timeFrameRow()!.getAttribute('aria-disabled')).not.equals('true')
    expect(changed).equals(0)
  })
})

describe('the league age cutoff in settings', () => {
  afterEach(unmount)

  async function clickId(id: string): Promise<void> {
    const button = document.querySelector<HTMLElement>(
      '[data-testid="' + id + '"]'
    )
    expect(button, id).not.eq(null)
    await act(async () => {
      button!.click()
    })
    await settle(0)
  }

  it('saves four-digit civil years before 1900 and observes the lower bound', async () => {
    const { client, calls } = fixture('league')
    const ref = { kind: 'league' as const, id: 'canonical' }
    await mount(<GroupSettingsScreen client={client} groupRef={ref} />)
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-date')
    await fill('Year', '0000')
    expect(text()).includes('Enter a year from 0001')
    await fill('Year', '0004')
    await press('Choose month: August')
    await press('February')
    await press('Choose 0004-02-29')
    await press('Use date')
    await clickId('league-age-cutoff-save')
    expect(calls).deep.includes([ref, { leagueAgeCutoff: '0004-02-29' }])
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-date')
    await fill('Year', '0005')
    await press('Use date')
    await clickId('league-age-cutoff-save')
    expect(calls).deep.includes([ref, { leagueAgeCutoff: '0005-02-28' }])
  })

  it('changes only the suggested cutoff year without having to reselect August 31', async () => {
    const { client, calls } = fixture('league')
    const ref = { kind: 'league' as const, id: 'canonical' }
    await mount(<GroupSettingsScreen client={client} groupRef={ref} />)
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-date')
    await fill('Year', '2029')
    await press('Use date')
    await clickId('league-age-cutoff-save')
    expect(calls).deep.eq([[ref, { leagueAgeCutoff: '2029-08-31' }]])
  })

  it('saves the explicit suggestion, a custom date, and a cleared cutoff to the same league', async () => {
    const { client, calls } = fixture('league')
    const ref = { kind: 'league' as const, id: 'canonical' }
    const year = new Date().getUTCFullYear()
    await mount(<GroupSettingsScreen client={client} groupRef={ref} />)
    await clickId('league-age-cutoff-row')
    expect(text()).includes('Not set')
    await clickId('league-age-cutoff-suggest')
    expect(calls).length(0)
    await clickId('league-age-cutoff-save')
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-date')
    await press('Cancel date picker')
    await clickId('league-age-cutoff-date')
    await press('Choose ' + year + '-08-15')
    await press('Use date')
    await clickId('league-age-cutoff-save')
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-clear')
    await press('Cancel')
    expect(text()).includes(year + '-08-15')
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-clear')
    await clickId('league-age-cutoff-save')
    expect(calls).deep.eq([
      [ref, { leagueAgeCutoff: year + '-08-31' }],
      [ref, { leagueAgeCutoff: year + '-08-15' }],
      [ref, { leagueAgeCutoff: null }]
    ])
    expect(text()).includes('Not set')
  })

  it('keeps an unsuccessfully saved cutoff available for correction and retry', async () => {
    const { client, controls, calls } = fixture('league')
    await mount(
      <GroupSettingsScreen
        client={client}
        groupRef={{ kind: 'league', id: 'canonical' }}
      />
    )
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-suggest')
    controls.fail = true
    await clickId('league-age-cutoff-save')
    expect(text()).includes('Save unavailable')
    controls.fail = false
    await clickId('league-age-cutoff-save')
    expect(calls).length(2)
    expect(text()).not.includes('Suggested baseball cutoff')
  })

  it('only offers the editor on a managed league', async () => {
    for (const [kind, admin] of [
      ['team', true],
      ['division', true],
      ['league', false]
    ] as const) {
      const f = fixture(kind)
      f.controls.allowed = admin
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind, id: 'canonical' }}
        />
      )
      expect(
        document.querySelector('[data-testid="league-age-cutoff-row"]')
      ).eq(null)
      await unmount()
    }
  })
})

describe('a refused save, with motion', () => {
  let putBack: (() => void) | undefined
  afterEach(async () => {
    await unmount()
    putBack?.()
    putBack = undefined
  })

  it(
    'grows the page’s error and its Retry in as one, and collapses them out together',
    steadily(async () => {
      putBack = preferMotion(false)
      const f = fixture()
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind: 'team', id: 'canonical' }}
        />
      )
      await settle()
      f.controls.fail = true
      await fill('Name', 'Demo Owls')
      await press('Save name')
      await settle()
      const alert = document.querySelector('[role="alert"]')!
      const words = alert.textContent
      const holding = (): RevealProps[] =>
        [alert, find('Retry settings')!].map(
          node => propsAbove<RevealProps>(node, Reveal)[0]
        )
      expect(holding().map(props => props.shown)).deep.equals([true, true])
      expect(holding()[0]).equals(holding()[1])
      await layOutAll()
      await settle(300)
      f.controls.fail = false
      await press('Save name')
      expect(holding()[0].shown).equals(false)
      expect(alert.textContent, 'it goes with its words').equals(words)
      await settle(500)
      expect(document.querySelector('[role="alert"]')).equals(null)
      expect(find('Retry settings')).equals(undefined)
    })
  )
})

describe("team management's player rows", () => {
  afterEach(unmount)
  /** Where each row's title first shows in the page, in order. */
  const order = (titles: string[]): number[] =>
    titles.map(title => text().indexOf(title))

  it('lists Add Player and Create Player after the administrator rows, and opens each for the team', async () => {
    const f = fixture()
    f.controls.roster = true
    const opened: string[] = []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'canonical' }}
        onAddPeople={() => undefined}
        onInvites={() => undefined}
        onAddPlayer={id => opened.push(`add ${id}`)}
        onCreatePlayer={id => opened.push(`create ${id}`)}
      />
    )
    await settle()
    const at = order([
      'Add Person to Team',
      'Create Invite Link',
      'Add Player',
      'Create Player'
    ])
    expect(at.every(index => index >= 0)).equals(true)
    expect([...at].sort((a, b) => a - b)).deep.equals(at)
    await press('Add Player')
    await press('Create Player')
    expect(opened).deep.equals(['add canonical', 'create canonical'])
  })

  it('shows a roster manager who is not an administrator only the two player rows', async () => {
    const f = fixture()
    f.controls.allowed = false
    f.controls.roster = true
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'canonical' }}
        onAddPlayer={() => undefined}
        onCreatePlayer={() => undefined}
      />
    )
    await settle()
    expect(text()).includes('TEAM MANAGEMENT')
    expect(find('Add Player')).not.equals(undefined)
    expect(find('Create Player')).not.equals(undefined)
    expect(text()).not.includes('Add Person to Team')
    expect(text()).not.includes('Create Invite Link')
    expect(text()).includes('Only a current administrator')
    expect(find('Save name')).equals(undefined)
  })

  it('offers no player rows on a division, on an external team, or to a viewer', async () => {
    const division = fixture('division')
    division.controls.roster = true
    await mount(
      <GroupSettingsScreen
        client={division.client}
        groupRef={{ kind: 'division', id: 'canonical' }}
        onAddPlayer={() => undefined}
        onCreatePlayer={() => undefined}
      />
    )
    await settle()
    expect(find('Add Player')).equals(undefined)
    await unmount()
    const external = fixture()
    external.controls.roster = true
    external.controls.external = true
    await mount(
      <GroupSettingsScreen
        client={external.client}
        groupRef={{ kind: 'team', id: 'canonical' }}
        onAddPlayer={() => undefined}
        onCreatePlayer={() => undefined}
      />
    )
    await settle()
    expect(find('Create Player')).equals(undefined)
    await unmount()
    const viewer = fixture()
    viewer.controls.allowed = false
    await mount(
      <GroupSettingsScreen
        client={viewer.client}
        groupRef={{ kind: 'team', id: 'canonical' }}
        onAddPlayer={() => undefined}
        onCreatePlayer={() => undefined}
      />
    )
    await settle()
    expect(text()).not.includes('TEAM MANAGEMENT')
  })
})

describe('group settings identity and individual saves', () => {
  afterEach(unmount)
  it('places umpire settings after league management with the same section gap', async () => {
    const f = fixture('league')
    f.client.umpireSettings = async () => ({ management: true, credits: true })
    f.client.umpireTypes = async () => [
      { id: 'uty_demo', name: 'Ump', position: 0, inUse: false }
    ]
    f.client.umpireLevels = async () => [
      { id: 'aa', name: 'AA', position: 0, inUse: false }
    ]
    const opened: string[] = []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'league', id: 'canonical' }}
        onUmpires={n => opened.push(n)}
      />
    )
    const headings = [...document.querySelectorAll<HTMLElement>('[dir="auto"]')]
    const umpire = headings.find(n => n.textContent === 'UMPIRE MANAGEMENT')!
    const details = headings.find(n => n.textContent === 'LEAGUE DETAILS')!
    expect(umpire, text()).not.equals(undefined)
    expect(headings.indexOf(umpire)).greaterThan(
      headings.indexOf(
        headings.find(n => n.textContent === 'LEAGUE MANAGEMENT')!
      )
    )
    expect(getComputedStyle(umpire.parentElement!.parentElement!).gap).equals(
      getComputedStyle(details.parentElement!.parentElement!).gap
    )
    // The view that moves it for the card above is its place in the page.
    const place = umpire.parentElement!.parentElement!.parentElement!
    expect(place.children.length).equals(1)
    expect(place.previousElementSibling!.textContent).includes(
      'LEAGUE MANAGEMENT'
    )
    await press('Manage Umpires')
    expect(opened).deep.equals(['leagueUmpires'])
    expect(text().indexOf('Umpire schedule')).lessThan(
      text().indexOf('Enable Team Credits')
    )
  })
  it('keeps invitation failures recoverable and removes the empty section after retry', async () => {
    const f = fixture('league')
    const load = f.client.managePage.bind(f.client)
    f.client.managePage = async () => {
      throw new Error('Offline')
    }
    await mount(
      <InvitationsWaiting
        client={f.client}
        scopeKind="league"
        scopeId="canonical"
      />
    )
    expect(text()).includes('People could not load')
    f.client.managePage = load
    await press('Retry people')
    expect(text()).not.includes('People could not load')
    expect(find('Retry people')).equals(undefined)
  })
  it('releases an invalidated name save when a parent removal refreshes the same group', async () => {
    const f = fixture()
    const own = await f.client.group({ kind: 'team', id: 'canonical' })
    let removed = false
    f.client.group = async () => ({
      ...own,
      parents: removed
        ? []
        : [
            asPublicGroup({
              kind: 'league',
              id: 'harbor',
              name: 'Harbor League',
              imageUrl: null,
              locality: null
            })
          ]
    })
    f.client.parentPreview = async actions => ({
      actions,
      effects: actions,
      expected: {},
      explanation: []
    })
    f.client.changeParents = async () => {
      removed = true
    }
    let finish: (() => void) | undefined
    f.client.updateGroup = async () => {
      await new Promise<void>(resolve => {
        finish = resolve
      })
      return own.group
    }
    const notices: string[] = []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'canonical' }}
        onNotice={message => {
          notices.push(message)
        }}
      />
    )
    await fill('Name', 'Wrens')
    await press('Save name')
    await press('Leave Harbor League')
    await act(async () => {
      const confirm = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ]
        .filter(
          node =>
            (node.getAttribute('aria-label') ?? node.textContent) ===
            'Leave Harbor League'
        )
        .at(-1)
      expect(confirm).not.equals(undefined)
      confirm!.click()
    })
    await settle()
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.disabled
    ).equals(false)
    expect(find('Save name')!.getAttribute('aria-disabled')).not.equals('true')
    await act(async () => {
      finish!()
    })
    expect(notices).deep.equals([])
  })
  it('loads a new visit instead of carrying its predecessor’s draft or pending save', async () => {
    const f = fixture()
    const original = await f.client.group({ kind: 'team', id: 'canonical' })
    f.client.group = async ref => ({
      ...original,
      group: {
        ...original.group,
        kind: ref.kind,
        id: ref.id,
        name: ref.id === 'first' ? 'Bluebirds' : 'Wrens'
      }
    })
    let finish: (() => void) | undefined
    f.client.updateGroup = async ref => {
      await new Promise<void>(resolve => {
        finish = resolve
      })
      return (await f.client.group(ref)).group
    }
    let visit: (ref: GroupRef) => void = () => {}
    function Visit(): React.ReactElement {
      const [ref, setRef] = React.useState<GroupRef>({
        kind: 'team',
        id: 'first'
      })
      visit = setRef
      return (
        <GroupSettingsScreen
          client={f.client}
          groupRef={ref}
          onNotice={message => {
            notices.push(message)
          }}
        />
      )
    }
    const notices: string[] = []
    await mount(<Visit />)
    await fill('Name', 'Unsaved Bluebirds')
    await press('Save name')
    await act(async () => {
      visit({ kind: 'league', id: 'second' })
    })
    await settle()
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.value
    ).equals('Wrens')
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.disabled
    ).equals(false)
    await act(async () => {
      finish!()
    })
    expect(notices).deep.equals([])
  })
  it('keeps participation above parents and ends only the chosen participation, with retry', async () => {
    for (const kind of ['team', 'division'] as const) {
      const f = fixture(kind)
      const own = await f.client.group({ kind, id: 'canonical' })
      const parent = asPublicGroup({
        kind: 'league',
        id: 'harbor',
        name: 'Harbor League',
        locality: null,
        imageUrl: null
      })
      const counterpart = asPublicGroup({
        kind: kind === 'team' ? 'division' : 'team',
        id: 'participant',
        name: 'Spring Bluebirds',
        locality: null,
        imageUrl: null
      })
      let ended = false
      let fail = true
      f.client.group = async () => ({
        ...own,
        parents: [parent],
        participatingDivisions: kind === 'team' && !ended ? [counterpart] : [],
        competingTeams: kind === 'division' && !ended ? [counterpart] : []
      })
      const calls: unknown[] = []
      f.client.endParticipation = async (division, team) => {
        calls.push([division, team])
        if (fail) throw new Error('Participation unavailable')
        ended = true
      }
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind, id: 'alias' }}
          onRequest={() => {}}
        />
      )
      const label =
        kind === 'team'
          ? 'Leave division Spring Bluebirds'
          : 'End participation for Spring Bluebirds'
      if (kind === 'team')
        expect(text().indexOf('DIVISION PARTICIPATION')).lessThan(
          text().indexOf('PARENT ORGANIZATIONS')
        )
      await press(label)
      expect(calls).length(0)
      await press(
        kind === 'team' ? 'Leave Spring Bluebirds' : 'Confirm end participation'
      )
      expect(text()).includes('Participation unavailable')
      fail = false
      await press(
        kind === 'team' ? 'Leave Spring Bluebirds' : 'Confirm end participation'
      )
      await settle()
      expect(calls[1]).deep.equals(
        kind === 'team'
          ? ['participant', 'canonical']
          : ['canonical', 'participant']
      )
      expect(text()).not.includes(label)
      await unmount()
    }
  })
  for (const kind of ['team', 'division', 'league'] as const)
    it(`shows ${kind} identity and saves the name without leaving settings`, async () => {
      const f = fixture(kind)
      const opened: GroupRef[] = []
      const notices: string[] = []
      let changed = 0
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind, id: 'alias' }}
          onNotice={message => {
            notices.push(message)
          }}
          onLocation={ref => {
            opened.push(ref)
          }}
          onChanged={() => {
            changed++
          }}
        />
      )
      await settle()
      expect(
        document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.value
      ).equals('Bluebirds')
      expect(text())
        .includes(`${kind.toUpperCase()} DETAILS`)
        .and.not.includes('Save settings')
      expect(find('Add picture')).not.equals(undefined)
      expect(find('Save name')?.getAttribute('aria-disabled')).equals('true')
      await fill('Name', 'Wrens')
      await press('Save name')
      await settle()
      expect(f.calls).deep.equals([
        [{ kind, id: 'canonical' }, { name: 'Wrens' }]
      ])
      expect(changed).equals(1)
      // Said over the page by the shell, not in a line that pushes the rows.
      expect(notices).deep.equals(['Name saved'])
      expect(text()).not.includes('Name saved')
      expect(text()).includes('Wrens')
      if (kind === 'division') {
        expect(text()).not.includes('Toronto')
        // The row reads the division, and nothing is open until it is tapped.
        expect(text()).not.includes('Use this range')
        await press('Time frame: Spring 2027')
        expect(text()).includes('Use this range')
        await press('Cancel')
        await endLeavingDialogs()
        expect(text()).not.includes('Use this range')
        expect(f.calls.length).equals(1)
      } else {
        expect(timeFrameRow()).equals(undefined)
        await press('Toronto, Ontario, Canada')
        expect(opened).deep.equals([{ kind, id: 'canonical' }])
      }
    })
  it('saves pictures through the sheet and preserves an unsaved name', async () => {
    const f = fixture()
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'alias' }}
      />
    )
    await settle()
    await fill('Name', 'Unsaved Bluebirds')
    await press('Add picture')
    await press('Use initials')
    await press('Save photo')
    await settle()
    expect(f.calls[0]).deep.equals([
      { kind: 'team', id: 'canonical' },
      { picture: { initials: true } }
    ])
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.value
    ).equals('Unsaved Bluebirds')
  })
  it('keeps failed name saves recoverable and refuses blank names', async () => {
    const f = fixture()
    const notices: string[] = []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'alias' }}
        onNotice={message => {
          notices.push(message)
        }}
      />
    )
    await settle()
    await fill('Name', '')
    expect(find('Save name')?.getAttribute('aria-disabled')).equals('true')
    await fill('Name', 'Wrens')
    f.controls.fail = true
    await press('Save name')
    await settle()
    expect(text()).includes('Save unavailable')
    expect(notices).deep.equals([])
    f.controls.fail = false
    await press('Save name')
    await settle()
    expect(notices).deep.equals(['Name saved'])
  })
  it('does not expose administrative controls to a viewer and retries loading errors', async () => {
    const f = fixture()
    f.controls.fail = true
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'alias' }}
      />
    )
    await settle()
    expect(text()).includes('Settings unavailable')
    f.controls.fail = false
    f.controls.allowed = false
    await press('Retry settings')
    await settle()
    expect(text()).includes('Only a current administrator')
    expect(find('Save name')).equals(undefined)
  })
  it('blocks competing saves and does not navigate on a stale completion', async () => {
    const f = fixture()
    let finish: (() => void) | undefined
    let changed = 0
    f.client.updateGroup = async () => {
      await new Promise<void>(resolve => {
        finish = resolve
      })
      return (await f.client.group({ kind: 'team', id: 'canonical' })).group
    }
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'alias' }}
        onChanged={() => {
          changed++
        }}
      />
    )
    await settle()
    await fill('Name', 'Wrens')
    await press('Save name')
    expect(find('Save name')?.getAttribute('aria-disabled')).equals('true')
    await unmount()
    await act(async () => {
      finish!()
    })
    expect(changed).equals(0)
  })
})

describe("a division's Time frame row", () => {
  afterEach(unmount)
  it('says its dates are from the season until it overrides them, and takes them back', async () => {
    for (const [season, overridden, hint, takeBack] of [
      [{ id: 'szn_1', name: 'Spring 2027' }, false, true, false],
      [{ id: 'szn_1', name: 'Spring 2027' }, true, false, true],
      [null, false, false, false]
    ] as const) {
      const f = fixture('division')
      const read = f.client.group.bind(f.client)
      f.client.group = async ref => {
        const detail = await read(ref)
        return {
          ...detail,
          group: { ...detail.group, season, datesOverridden: overridden }
        }
      }
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind: 'division', id: 'canonical' }}
        />
      )
      await settle()
      // The row is the division's own Dates row in every case.
      expect(timeFrame()).equals('Time frame: Spring 2027')
      expect(text().includes('From the season.')).equals(hint)
      const back = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(
        node =>
          node
            .getAttribute('aria-label')
            ?.startsWith('Use the season’s dates') === true
      )
      expect(back != null).equals(takeBack)
      if (back != null) {
        await act(async () => {
          back.click()
        })
        await settle()
        expect(f.calls).deep.equals([
          [{ kind: 'division', id: 'canonical' }, { datesOverridden: false }]
        ])
      }
      await unmount()
    }
  })
})

describe('the row that takes the season’s dates back', () => {
  afterEach(unmount)
  it('keeps its chevron while a save is out, and does not press', async () => {
    const f = fixture('division')
    const read = f.client.group.bind(f.client)
    f.client.group = async ref => {
      const detail = await read(ref)
      return {
        ...detail,
        group: {
          ...detail.group,
          season: { id: 'szn_1', name: 'Spring 2027' },
          datesOverridden: true
        }
      }
    }
    let asked = 0
    f.client.updateGroup = async () => {
      asked++
      return await new Promise(() => {})
    }
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'division', id: 'canonical' }}
      />
    )
    await settle()
    const row = (): HTMLElement =>
      document.querySelector<HTMLElement>(
        '[role="button"][aria-label^="Use the season’s dates"]'
      )!
    expect(row().textContent).includes('chevron_right')
    for (let press = 0; press < 2; press++)
      await act(async () => {
        row().click()
      })
    expect(asked).equals(1)
    expect(row().getAttribute('aria-disabled')).equals('true')
    expect(row().textContent).includes('chevron_right')
  })
})

describe('the Playing Time Rules row on settings', () => {
  afterEach(unmount)
  const set = DEFAULT_PLAYING_TIME_RULES
  const division = {
    division: { id: 'sea1', name: 'Demo Regular' },
    rules: set
  }

  it('opens a team’s and a division’s rules from a chevron row that says whose apply', async () => {
    for (const [kind, own, inherited, line] of [
      ['team', null, null, 'Off'],
      ['team', null, division, 'Division rules'],
      ['team', set, division, 'Overridden for this team'],
      ['team', set, null, 'Team rules'],
      ['division', null, null, 'Off'],
      ['division', set, null, 'Division rules']
    ] as const) {
      const f = fixture(kind)
      const read = f.client.group.bind(f.client)
      f.client.group = async ref => ({
        ...(await read(ref)),
        playingTimeRules: own,
        divisionPlayingTimeRules: inherited
      })
      const opened: unknown[] = []
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind, id: 'canonical' }}
          onOpenPlayingTime={ref => opened.push(ref)}
        />
      )
      await settle()
      // In the Details card, below Player Name Privacy.
      expect(text().indexOf('Playing Time Rules')).greaterThan(
        text().indexOf('Player Name Privacy')
      )
      expect(find('Playing Time Rules')?.getAttribute('aria-label')).equals(
        `Playing Time Rules, ${line}`
      )
      await press('Playing Time Rules')
      expect(opened, `${kind} ${line}`).deep.equals([{ kind, id: 'canonical' }])
      await unmount()
    }
  })

  it('has no row on a league, or for somebody who cannot change the settings', async () => {
    const league = fixture('league')
    await mount(
      <GroupSettingsScreen
        client={league.client}
        groupRef={{ kind: 'league', id: 'canonical' }}
        onOpenPlayingTime={() => undefined}
      />
    )
    await settle()
    expect(text()).includes('Player Name Privacy')
    expect(text()).not.includes('Playing Time Rules')
    await unmount()
    for (const kind of ['team', 'division'] as const) {
      const viewer = fixture(kind)
      viewer.controls.allowed = false
      await mount(
        <GroupSettingsScreen
          client={viewer.client}
          groupRef={{ kind, id: 'canonical' }}
          onOpenPlayingTime={() => undefined}
        />
      )
      await settle()
      expect(text()).includes('Only a current administrator')
      expect(text()).not.includes('Playing Time Rules')
      await unmount()
    }
  })
})

describe('the Game Rules row on settings', () => {
  afterEach(unmount)
  const resolved = servedGameRules(
    resolveGameRules([{ level: 'league', stored: { preset: 'ipride.C' } }])
  )

  it('opens each level’s rules with the seed the settings hold', async () => {
    for (const [kind, line] of [
      ['league', 'iPride · Division C — set here'],
      ['division', 'iPride · Division C — from League'],
      ['team', 'iPride · Division C — from League']
    ] as const) {
      const f = fixture(kind)
      const read = f.client.group.bind(f.client)
      const own = kind === 'league' ? { preset: 'ipride.C' as const } : null
      f.client.group = async ref => ({
        ...(await read(ref)),
        gameRules: own,
        resolvedGameRules: resolved
      })
      const opened: unknown[] = []
      const playing: unknown[] = []
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind, id: 'canonical' }}
          onOpenGameRules={(ref, seed) => opened.push([ref, seed])}
          onOpenPlayingTime={ref => playing.push(ref)}
        />
      )
      await settle()
      expect(find('Game Rules')?.getAttribute('aria-label')).equals(
        `Game Rules, ${line}`
      )
      expect(text().indexOf('Game Rules')).greaterThan(
        text().indexOf('Player Name Privacy')
      )
      await press('Game Rules')
      expect(opened, kind).deep.equals([
        [
          { kind, id: 'canonical' },
          { gameRules: own, resolvedGameRules: resolved, canManage: true }
        ]
      ])
      if (kind !== 'league') {
        await press('Playing Time Rules')
        expect(playing).deep.equals([{ kind, id: 'canonical' }])
      }
      await unmount()
    }
  })

  it('opens Game Rules from the read under way while it reads again, and with no seed after a failed read', async () => {
    const f = fixture('division')
    const read = f.client.group.bind(f.client)
    const reads: { hold?: Promise<void>; count: number; fail: boolean } = {
      count: 0,
      fail: false
    }
    /** What the next read answers: another level's save changes it. */
    let answered = resolved
    f.client.group = async ref => {
      reads.count++
      const answer = {
        ...(await read(ref)),
        gameRules: null,
        resolvedGameRules: answered
      }
      await reads.hold
      if (reads.fail) throw new Error('Settings did not load')
      return answer
    }
    const opened: unknown[] = []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'division', id: 'canonical' }}
        onOpenGameRules={(ref, seed) => opened.push([ref, seed])}
      />
    )
    await settle()
    expect(reads.count).equals(1)
    // A save reads the group again: until that read lands, what the row
    // holds may be older than Game Rules' last save, so it hands that read.
    let land: () => void = () => undefined
    reads.hold = new Promise(resolve => {
      land = resolve
    })
    const newer = servedGameRules(
      resolveGameRules([{ level: 'league', stored: { preset: 'ipride.B' } }])
    )
    answered = newer
    await fill('Name', 'Wrens')
    await press('Save name')
    expect(reads.count).equals(2)
    await press('Game Rules')
    expect(opened).has.length(1)
    const [ref, seed] = opened[0] as [unknown, unknown]
    expect(ref).deep.equals({ kind: 'division', id: 'canonical' })
    expect(seed).instanceOf(Promise)
    let handed: unknown
    await act(async () => {
      land()
      handed = await seed
    })
    expect(handed).deep.equals({
      gameRules: null,
      resolvedGameRules: newer,
      canManage: true
    })
    // Only the settings' read: the open read nothing of its own.
    expect(reads.count).equals(2)
    await settle()
    await press('Game Rules')
    expect(opened.at(-1)).deep.equals([
      { kind: 'division', id: 'canonical' },
      { gameRules: null, resolvedGameRules: newer, canManage: true }
    ])
    // A read again that fails after the row was tapped hands its failure
    // on, for Game Rules to show.
    reads.hold = new Promise(resolve => {
      land = resolve
    })
    reads.fail = true
    await fill('Name', 'Larks')
    await press('Save name')
    expect(reads.count).equals(3)
    await press('Game Rules')
    const failed = (opened.at(-1) as [unknown, Promise<unknown>])[1]
    expect(failed).instanceOf(Promise)
    let refused: unknown
    await act(async () => {
      land()
      await failed.catch((caught: unknown) => {
        refused = caught
      })
    })
    expect(String(refused)).includes('Settings did not load')
    await settle()
    // Once failed, the row hands neither that failure nor what it shows,
    // which may predate a Game Rules save: Game Rules reads for itself.
    expect(text()).includes('Settings did not load')
    await press('Game Rules')
    expect(opened.at(-1)).deep.equals([
      { kind: 'division', id: 'canonical' },
      undefined
    ])
    await press('Game Rules')
    expect(opened.at(-1)).deep.equals([
      { kind: 'division', id: 'canonical' },
      undefined
    ])
    expect(reads.count).equals(3)
    // A read that lands again hands what it read.
    reads.hold = undefined
    reads.fail = false
    await fill('Name', 'Finches')
    await press('Save name')
    await settle()
    await press('Game Rules')
    expect(opened.at(-1)).deep.equals([
      { kind: 'division', id: 'canonical' },
      { gameRules: null, resolvedGameRules: newer, canManage: true }
    ])
  })

  it('reads from the server once this phone stored a Game Rules write, and offline hands no seed from its copy', async () => {
    const f = fixture('team')
    const read = f.client.group.bind(f.client)
    /** The phone's copy, from before the Game Rules save. */
    const copy = {
      ...(await read({ kind: 'team', id: 'canonical' })),
      gameRules: null,
      resolvedGameRules: resolved
    }
    let offline = false
    const asked: unknown[] = []
    f.client.group = async (ref, options) => {
      asked.push(options)
      if (!offline) return copy
      // As CachingClient: no signal answers the copy, unless from the server.
      if (options?.fromServer === true) throw new Error('No signal')
      return copy
    }
    const opened: unknown[] = []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'canonical' }}
        onOpenGameRules={(ref, seed) => opened.push([ref, seed])}
      />
    )
    expect(asked).deep.equals([undefined])
    // Game Rules saved Stealing on this phone; the signal drops after.
    noteGameRulesWrite(f.client)
    offline = true
    await fill('Name', 'Wrens')
    await press('Save name')
    await settle()
    expect(asked.at(-1)).deep.equals({ fromServer: true })
    expect(text()).includes('No signal')
    // What is shown stays, but Game Rules is handed none of it.
    expect(find('Game Rules')).not.equals(undefined)
    await press('Game Rules')
    expect(opened.at(-1)).deep.equals([
      { kind: 'team', id: 'canonical' },
      undefined
    ])
  })

  it('gives a non-administrator a read-only row in its own Rules card', async () => {
    const f = fixture('division')
    f.controls.allowed = false
    const read = f.client.group.bind(f.client)
    f.client.group = async ref => ({
      ...(await read(ref)),
      resolvedGameRules: resolved
    })
    const opened: unknown[] = []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'division', id: 'canonical' }}
        onOpenGameRules={(ref, seed) => opened.push([ref, seed])}
      />
    )
    await settle()
    expect(text()).includes('RULES')
    expect(text().indexOf('Game Rules')).lessThan(
      text().indexOf('Only a current administrator')
    )
    await press('Game Rules')
    expect(opened).deep.equals([
      [
        { kind: 'division', id: 'canonical' },
        { gameRules: null, resolvedGameRules: resolved, canManage: false }
      ]
    ])
  })

  it('has no row when the answer carries no Game Rules', async () => {
    for (const allowed of [true, false]) {
      const f = fixture('team')
      f.controls.allowed = allowed
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind: 'team', id: 'canonical' }}
        />
      )
      await settle()
      expect(text()).not.includes('Game Rules')
      await unmount()
    }
  })
})

describe('a league’s SafeSport switch', () => {
  afterEach(unmount)
  const LABEL = 'SafeSport Local Affiliated Organization'
  const toggle = (): HTMLInputElement | null =>
    document.querySelector<HTMLInputElement>(
      `input[type="checkbox"][aria-label="${LABEL}"]`
    )
  const flip = async (): Promise<void> => {
    await act(async () => {
      toggle()!.click()
    })
    await settle(0)
  }
  /** A league fixture whose manage page says `lao`, and the saves it took. */
  const league = (
    lao: boolean | undefined
  ): {
    f: ReturnType<typeof fixture>
    saved: boolean[]
    failNext: { value: boolean }
  } => {
    const f = fixture('league')
    const saved: boolean[] = []
    const failNext = { value: false }
    f.client.managePage = async (asked, id) =>
      asManagePage({
        scope: {
          kind: asked,
          id,
          name: 'Bluebirds',
          ...(lao == null ? {} : { safesportLao: lao })
        },
        tree: { leagues: [], divisions: [], teams: [] },
        people: [],
        pending: [],
        invites: []
      })
    f.client.setSafesport = async (_leagueId, next) => {
      saved.push(next)
      if (failNext.value) throw new Error('Offline')
      return next
    }
    return { f, saved, failNext }
  }
  const show = async (f: ReturnType<typeof fixture>): Promise<void> => {
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'league', id: 'canonical' }}
      />
    )
    await settle()
  }

  it('is hidden when the manage page does not say, or cannot be read', async () => {
    await show(league(undefined).f)
    expect(toggle()).equals(null)
    expect(text()).not.includes(LABEL)
    await unmount()
    const refused = league(false).f
    refused.client.managePage = async () => {
      throw new Error('Not found')
    }
    await show(refused)
    expect(toggle()).equals(null)
  })

  it('is off by default, and asks before it turns on; Cancel leaves it off', async () => {
    const { f, saved } = league(false)
    await show(f)
    expect(toggle()?.checked).equals(false)
    expect(text()).includes(LABEL)
    await flip()
    expect(text()).includes('Turn On SafeSport?')
    expect(text()).includes("won't reopen if you turn it off")
    // Turn On is its one filled pill; Cancel is blue words beneath it.
    expect(filledButtons()).includes('Turn On').and.not.includes('Cancel')
    const cancel = buttons().find(({ label }) => label === 'Cancel')!
    expect(cancel.kind).equals('text')
    expect(cancel.textColor).equals(tsBallpark.linkTextColor)
    expect(
      document.querySelector('[data-testid="safesport-confirm-cancel"]')
    ).not.equals(null)
    await press('Cancel')
    // Closing, it is still drawn, and Turn On no longer answers.
    expect(text()).includes('Turn On SafeSport?')
    await press('Turn On')
    await finishModals()
    expect(text()).not.includes('Turn On SafeSport?')
    expect(toggle()?.checked).equals(false)
    expect(saved).deep.equals([])
  })

  it('saves on once confirmed, and off without asking', async () => {
    const { f, saved } = league(false)
    await show(f)
    await flip()
    await press('Turn On')
    await settle(0)
    expect(saved).deep.equals([true])
    expect(toggle()?.checked).equals(true)
    await finishModals()
    await flip()
    await settle(0)
    expect(text()).not.includes('Turn On SafeSport?')
    expect(saved).deep.equals([true, false])
    expect(toggle()?.checked).equals(false)
  })

  it('puts the switch back and says so when a save fails', async () => {
    const { f, saved, failNext } = league(true)
    await show(f)
    expect(toggle()?.checked).equals(true)
    failNext.value = true
    await flip()
    await settle(0)
    expect(saved).deep.equals([false])
    expect(toggle()?.checked).equals(true)
    expect(text()).includes('That didn’t save.')
  })

  it(
    'grows the refused save’s line in, and collapses it as the next one starts',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const { f, failNext } = league(true)
        await show(f)
        failNext.value = true
        await flip()
        const line = document.querySelector('[role="alert"]')!
        const held = (): RevealProps => propsAbove<RevealProps>(line, Reveal)[0]
        expect(held().shown).equals(true)
        await layOutAll()
        await settle(300)
        failNext.value = false
        await flip()
        expect(held().shown).equals(false)
        expect(line.textContent).includes('That didn’t save.')
        await settle(500)
        expect(document.querySelector('[role="alert"]')).equals(null)
      } finally {
        putBack()
      }
    })
  )

  it('with Reduce Motion, cross-fades the cards below as its line or the umpires’ comes and goes', async () => {
    const { f, failNext } = league(true)
    f.client.umpireSettings = async () => ({ management: true, credits: true })
    f.client.umpireLevels = async () => []
    f.client.umpireTypes = async () => []
    f.client.setUmpireSettings = async () => {
      throw new Error('Umpires offline')
    }
    // Each render's `layout` of the view around a card.
    const given = { umpires: 0, sponsors: 0 }
    const moves = (): typeof given => {
      const around = (type: unknown): number =>
        propsOf<{ layout?: unknown; children?: React.ReactElement }>(
          Animated.View
        ).filter(props => props.children?.type === type && props.layout != null)
          .length
      return {
        umpires: around(UmpireSettingsCard),
        sponsors: around(SponsorFeaturesCard)
      }
    }
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'league', id: 'canonical' }}
        onUmpires={() => undefined}
        onSponsors={() => undefined}
      />
    )
    await settle(500)
    expect(moves()).deep.equals(given)
    failNext.value = true
    await flip()
    expect(text()).includes('That didn’t save.')
    expect(moves()).deep.equals({ umpires: 1, sponsors: 1 })
    await settle(500)
    await press('Enable Team Credits')
    await settle(0)
    expect(text()).includes('Umpires offline')
    expect(moves().sponsors).equals(1)
  })

  it('starts afresh on another league while a save is still out', async () => {
    const { f } = league(false)
    f.client.setSafesport = async () => await new Promise<boolean>(() => {})
    let switchTo: (id: string) => void = () => undefined
    function Switcher(): React.ReactElement {
      const [id, setId] = React.useState('one')
      switchTo = setId
      return <SafesportRow client={f.client} leagueId={id} />
    }
    await mount(<Switcher />)
    await flip()
    await press('Turn On')
    await settle(0)
    expect(toggle()?.disabled).equals(true)
    await act(async () => {
      switchTo('two')
    })
    await settle()
    expect(toggle()?.checked).equals(false)
    expect(toggle()?.disabled).equals(false)
  })
})

describe('U13 a league’s Sponsor features row', () => {
  afterEach(unmount)
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', os)
  })

  for (const platform of ['ios', 'android', 'web'] as const)
    it(`shows for a league administrator on ${platform}, with the Premium pill, and opens the sponsor menu`, async () => {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        get: () => platform
      })
      const f = fixture('league')
      const opened: string[] = []
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind: 'league', id: 'canonical' }}
          onSponsors={() => opened.push('sponsors')}
        />
      )
      expect(text()).includes('SPONSORS')
      expect(text()).includes('Sponsor features')
      expect(
        document.querySelector('[data-testid="sponsor-premium-pill"]')
      ).not.equals(null)
      // The pill is its own target, and does nothing yet.
      await press('Premium (coming soon)')
      expect(opened).deep.equals([])
      await act(async () => {
        document
          .querySelector<HTMLElement>('[data-testid="sponsor-features-row"]')
          ?.click()
      })
      expect(opened).deep.equals(['sponsors'])
    })

  it('is absent on a team, on a division, and for a league viewer who cannot manage it', async () => {
    for (const kind of ['team', 'division'] as const) {
      const f = fixture(kind)
      await mount(
        <GroupSettingsScreen
          client={f.client}
          groupRef={{ kind, id: 'canonical' }}
          onSponsors={() => undefined}
        />
      )
      expect(text(), kind).not.includes('Sponsor features')
      await unmount()
    }
    const viewer = fixture('league')
    viewer.controls.allowed = false
    await mount(
      <GroupSettingsScreen
        client={viewer.client}
        groupRef={{ kind: 'league', id: 'canonical' }}
        onSponsors={() => undefined}
      />
    )
    expect(text()).not.includes('Sponsor features')
  })
})

/** The parts of a React fiber these cases read. */
interface Fiber {
  elementType: unknown
  memoizedProps: Record<string, unknown>
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
}

/** Every fiber drawn of each mounted root, in page order. */
function fibers(): Fiber[] {
  const found: Fiber[] = []
  for (const host of document.body.children) {
    const key = Object.keys(host).find(name =>
      name.startsWith('__reactContainer')
    )
    if (key == null) continue
    const root = (host as unknown as Record<string, { stateNode: unknown }>)[
      key
    ]
    const stack: Fiber[] = [
      (root.stateNode as { current: Fiber } | null)?.current ??
        (root as unknown as Fiber)
    ]
    while (stack.length > 0) {
      const fiber = stack.pop()!
      found.push(fiber)
      if (fiber.sibling != null) stack.push(fiber.sibling)
      if (fiber.child != null) stack.push(fiber.child)
    }
  }
  return found
}
/** The props of each `component` drawn. */
const drawnProps = (component: unknown): Array<Record<string, unknown>> =>
  fibers()
    .filter(fiber => fiber.elementType === component)
    .map(fiber => fiber.memoizedProps)
/** The DOM node a component draws first: its first host fiber's. */
function hostNode(fiber: Fiber): Element | undefined {
  let at: Fiber | null = fiber
  while (at != null && typeof at.elementType !== 'string') at = at.child
  return (at as unknown as { stateNode?: Element } | null)?.stateNode
}
/** Dividers in the page's cards that meet with nothing drawn between them. */
function stackedDividers(): number {
  const dividers = new Set(
    fibers()
      .filter(fiber => fiber.elementType === CardDivider)
      .map(hostNode)
  )
  return [...dividers].filter(
    node =>
      node?.nextElementSibling != null && dividers.has(node.nextElementSibling)
  ).length
}

describe('a division moved into and out of a season', () => {
  afterEach(unmount)
  const SPRING = {
    id: 'szn_spring',
    name: 'Spring 2027',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    timezone: 'America/Toronto',
    leagueId: 'riverside',
    divisions: []
  }
  /** A league division whose season, change rights and seasons read the case sets. */
  function seasonFixture(
    options: { canChangeSeason?: boolean; inSeason?: boolean } = {}
  ): ReturnType<typeof fixture> & {
    seasonReads: Array<{
      resolve: (seasons: Array<typeof SPRING>) => void
      reject: () => void
    }>
    refuse: { message: string | undefined }
  } {
    const f = fixture('division')
    let season: { id: string; name: string } | null =
      options.inSeason === true ? { id: SPRING.id, name: SPRING.name } : null
    const read = f.client.group.bind(f.client)
    f.client.group = async ref => {
      const detail = await read(ref)
      return {
        ...detail,
        canChangeSeason: options.canChangeSeason ?? true,
        group: {
          ...detail.group,
          leagueId: 'riverside',
          season,
          datesOverridden: false
        }
      }
    }
    const refuse: { message: string | undefined } = { message: undefined }
    f.client.updateGroup = async (ref, body) => {
      f.calls.push([ref, body])
      if (refuse.message != null) throw new Error(refuse.message)
      if (body.seasonId === null) season = null
      else if (body.seasonId != null)
        season = { id: body.seasonId, name: SPRING.name }
      return (await f.client.group(ref)).group
    }
    const seasonReads: Array<{
      resolve: (seasons: Array<typeof SPRING>) => void
      reject: () => void
    }> = []
    f.client.seasons = async () =>
      await new Promise((resolve, reject) => {
        seasonReads.push({
          resolve: seasons => {
            resolve({ seasons, more: false })
          },
          reject: () => {
            reject(new Error('down'))
          }
        })
      })
    return { ...f, seasonReads, refuse }
  }
  async function open(f: ReturnType<typeof fixture>): Promise<void> {
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'division', id: 'canonical' }}
      />
    )
    await settle()
  }
  // Remove from season's sheet and Add to season's picker, both kept drawn.
  const leaving = (): Record<string, unknown> | undefined =>
    drawnProps(ChoiceSheet)[0]
  const sheet = (): Record<string, unknown> | undefined =>
    drawnProps(PickerScene)[0]
  const alerts = (): string[] =>
    [...document.querySelectorAll('[role="alert"]')].map(
      node => node.textContent ?? ''
    )
  /** Whether the alert reading `message` comes after `row` and before the Time frame row. */
  const underSeasonRow = (message: string, row: string): boolean => {
    const alert = [...document.querySelectorAll('[role="alert"]')].find(
      node => node.textContent === message
    )!
    const seasonRow = find(row)!
    return (
      (seasonRow.compareDocumentPosition(alert) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0 &&
      (alert.compareDocumentPosition(timeFrameRow()!) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
    )
  }

  it('offers neither row to whoever may not change its season', async () => {
    await open(seasonFixture({ canChangeSeason: false }))
    expect(find('Add to season')).equals(undefined)
    expect(find('Remove from season')).equals(undefined)
    expect(sheet()).equals(undefined)
    await unmount()
    await open(seasonFixture({ canChangeSeason: false, inSeason: true }))
    expect(find('Remove from season')).equals(undefined)
  })

  it('reads the league’s seasons into the picker it keeps, and moves the division into the one chosen', async () => {
    const f = seasonFixture()
    await open(f)
    expect(find('Add to season')!.getAttribute('aria-label')).equals(
      'Add to season, Reports to its league with no season'
    )
    // Kept, lowered, before it is asked for.
    expect(sheet()!.visible).equals(false)
    await press('Add to season')
    expect(sheet()!.visible).equals(true)
    expect(sheet()!.title).equals('Add to season')
    expect(text()).includes('Loading seasons…')
    expect(f.seasonReads).length(1)
    await act(async () => {
      f.seasonReads[0].resolve([
        SPRING,
        { ...SPRING, id: 'szn_ball', name: 'Spring Ball' }
      ])
    })
    expect(text()).includes('takes Spring Ball’s dates: Spring 2027')
    // Said before the tap: the season's dates replace the division's own.
    // The season's name says them, so they are not said again.
    expect(text()).includes('takes Spring 2027’s dates')
    expect(text()).not.includes('takes Spring 2027’s dates:')
    await press('Spring 2027')
    await settle()
    expect(f.calls).deep.equals([
      [{ kind: 'division', id: 'canonical' }, { seasonId: SPRING.id }]
    ])
    // Down, and still drawn, so it leaves the way it came.
    expect(sheet()!.visible).equals(false)
    expect(find('Remove from season')!.getAttribute('aria-label')).equals(
      'Remove from season, Spring 2027 • Season'
    )
    expect(text()).includes('From the season.')
  })

  it('says when the league has no seasons, and Cancel closes the picker it keeps', async () => {
    const f = seasonFixture()
    await open(f)
    await press('Add to season')
    await act(async () => {
      f.seasonReads[0].resolve([])
    })
    expect(text()).includes('No seasons in this league yet')
    await press('Cancel')
    expect(sheet()!.visible).equals(false)
    expect(f.calls).deep.equals([])
  })

  /** Taps the confirming choice, not the row that opened the sheet. */
  async function confirm(): Promise<void> {
    const choice = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => node.getAttribute('aria-label') === 'Remove from season')
    expect(choice).not.equals(undefined)
    await act(async () => {
      choice!.click()
    })
    await settle()
  }

  it('reads a division’s Game Rules from its league with no season, and cross-fades the row when it joins one and leaves it', async () => {
    const f = seasonFixture()
    // The league sets iPride C; Spring 2027 sets iPride B over it.
    const read = f.client.group.bind(f.client)
    f.client.group = async ref => {
      const detail = await read(ref)
      return {
        ...detail,
        gameRules: null,
        resolvedGameRules: servedGameRules(
          resolveGameRules([
            { level: 'league', stored: { preset: 'ipride.C' } },
            ...(detail.group.season == null
              ? []
              : [
                  {
                    level: 'season' as const,
                    stored: { preset: 'ipride.B' as const }
                  }
                ]),
            { level: 'division', stored: null }
          ])
        )
      }
    }
    const rows = (): string[] =>
      pressables()
        .map(row => row.getAttribute('aria-label') ?? '')
        .filter(label => label.startsWith('Game Rules, '))
    // Each move tells App, whose held Game Rules seeds it may outdate.
    let moves = 0
    const stop = onGameRulesWrite(f.client, () => {
      moves++
    })
    await open(f)
    expect(rows()).deep.equals([
      'Game Rules, iPride · Division C — from League'
    ])
    expect(moves).equals(0)
    await press('Add to season')
    await act(async () => {
      f.seasonReads[0].resolve([SPRING])
    })
    await press('Spring 2027')
    await settle()
    // The new words fade in where the old fade out.
    expect(rows()).includes('Game Rules, iPride · Division B — from Season')
    await settle(400)
    expect(rows()).deep.equals([
      'Game Rules, iPride · Division B — from Season'
    ])
    expect(moves).equals(1)
    await press('Remove from season')
    await confirm()
    await settle(400)
    expect(rows()).deep.equals([
      'Game Rules, iPride · Division C — from League'
    ])
    expect(moves).equals(2)
    stop()
  })

  it('asks before it takes the division out of its season, and Cancel changes nothing', async () => {
    const f = seasonFixture({ inSeason: true })
    await open(f)
    expect(text()).includes('From the season.')
    await press('Remove from season')
    expect(leaving()!.visible).equals(true)
    expect(leaving()!.title).match(/^Remove .+ from Spring 2027\?$/)
    expect(f.calls).deep.equals([])
    await press('Cancel')
    expect(leaving()!.visible).equals(false)
    expect(f.calls).deep.equals([])
    await press('Remove from season, Spring 2027 • Season')
    expect(leaving()!.visible).equals(true)
    await confirm()
    expect(f.calls).deep.equals([
      [{ kind: 'division', id: 'canonical' }, { seasonId: null }]
    ])
    expect(find('Add to season')).not.equals(undefined)
    await settle(400)
    expect(text()).not.includes('From the season.')
  })

  it('says a refusal under the season row, not under the Time frame, and lets it go', async () => {
    const f = seasonFixture()
    await open(f)
    const dividers = drawnProps(CardDivider).length
    f.refuse.message = 'Owls already plays in 12U this season'
    await press('Add to season')
    await act(async () => {
      f.seasonReads[0].resolve([SPRING])
    })
    await press('Spring 2027')
    await settle()
    expect(alerts()).deep.equals(['Owls already plays in 12U this season'])
    expect(
      underSeasonRow('Owls already plays in 12U this season', 'Add to season')
    ).equals(true)
    // In the season row's own place in the card, with no divider between.
    expect(drawnProps(CardDivider).length).equals(dividers)
    // The next change clears it.
    f.refuse.message = undefined
    await press('Add to season')
    expect(alerts()).deep.equals([])
    await settle(500)
    expect(drawnProps(CardDivider).length).equals(dividers)
    expect(stackedDividers()).equals(0)
  })

  it('says in the picker when the seasons cannot load, and Retry reads them again', async () => {
    const f = seasonFixture()
    await open(f)
    await press('Add to season')
    await act(async () => {
      f.seasonReads[0].reject()
    })
    await settle()
    expect(sheet()!.visible).equals(true)
    expect(alerts()).deep.equals(['The seasons could not load.'])
    await press('Retry')
    expect(f.seasonReads).length(2)
    await act(async () => {
      f.seasonReads[1].resolve([SPRING])
    })
    await press('Spring 2027')
    await settle()
    expect(f.calls).deep.equals([
      [{ kind: 'division', id: 'canonical' }, { seasonId: SPRING.id }]
    ])
  })

  it('says a time frame refusal in the row’s own place in the card, until the next good save', async () => {
    const f = seasonFixture()
    await open(f)
    const dividers = drawnProps(CardDivider).length
    f.refuse.message = 'The division could not be saved'
    await press('Time frame: Spring 2027')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="radio"][aria-label="Fall 2027"]')!
        .click()
    })
    await press('Use this range')
    await settle()
    await finishModals()
    expect(alerts()).deep.equals(['The division could not be saved'])
    // No divider between the row and why it was refused.
    expect(drawnProps(CardDivider).length).equals(dividers)
    // The next good save clears it.
    f.refuse.message = undefined
    await press('Time frame: Spring 2027')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="radio"][aria-label="Fall 2027"]')!
        .click()
    })
    await press('Use this range')
    await settle(500)
    await finishModals()
    expect(alerts()).deep.equals([])
    expect(drawnProps(CardDivider).length).equals(dividers)
    expect(stackedDividers()).equals(0)
  })

  it('draws the season’s note in the Time frame row, in a Reveal of its own', async () => {
    await open(seasonFixture({ inSeason: true }))
    const words = (props: Record<string, unknown>): unknown => {
      const child = props.children
      return React.isValidElement<{ children?: unknown }>(child)
        ? child.props.children
        : undefined
    }
    let at = fibers().find(
      fiber =>
        fiber.elementType === Reveal &&
        words(fiber.memoizedProps) ===
          'From the season. Dates chosen here are this division’s own.'
    )!
    expect(at.memoizedProps.shown).equals(true)
    // Inside the row, not around it.
    while (at.elementType !== DateRangeRow) at = at.return!
    expect(at.memoizedProps.title).equals('Time frame')
  })

  it('keeps the photo sheet drawn, raised from the hero and lowered on close', async () => {
    const f = seasonFixture()
    await open(f)
    expect(drawnProps(PictureSheet).map(props => props.visible)).deep.equals([
      false
    ])
    await press('Add picture')
    expect(drawnProps(PictureSheet)[0].visible).equals(true)
    await press('Cancel')
    expect(drawnProps(PictureSheet).map(props => props.visible)).deep.equals([
      false
    ])
  })
})
