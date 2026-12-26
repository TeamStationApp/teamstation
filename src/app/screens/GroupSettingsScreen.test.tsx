import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import { asManagePage, TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { DEFAULT_PLAYING_TIME_RULES } from '../../common/playingTimeRules'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import { formatDateRange } from '../../common/seasonTimeFrames'
import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { heroSlugLines } from '../../test/heroSlugTesting'
import { isLeaving, motionSettled } from '../../test/motionTesting'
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
        kind === 'season'
          ? null
          : {
              city: 'Toronto',
              region: 'Ontario',
              country: 'Canada',
              placeId: null,
              timezone: 'America/Toronto'
            },
      startsOn: kind === 'season' ? '2027-03-01' : null,
      endsOn: kind === 'season' ? '2027-05-31' : null
    },
    parents: [],
    children: [],
    competingTeams: [],
    participatingSeasons: [],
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
      tree: { leagues: [], seasons: [], teams: [] },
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

/** Season settings' Time frame row, whatever it reads. */
const timeFrameRow = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => node.getAttribute('aria-label')?.startsWith('Time frame: ') === true
  )
const timeFrame = (): string | null | undefined =>
  timeFrameRow()?.getAttribute('aria-label')

describe('a season’s time frame', () => {
  afterEach(unmount)
  const season = { kind: 'season' as const, id: 'canonical' }
  async function open(
    f: ReturnType<typeof fixture>,
    onChanged?: () => void
  ): Promise<void> {
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'season', id: 'alias' }}
        onChanged={onChanged}
      />
    )
    await settle()
  }
  async function chooseSeason(label: string): Promise<void> {
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[role="tab"][aria-label="${label}"]`)!
        .click()
    })
  }

  it('saves a season and a custom range as their dates alone, and reads the season again', async () => {
    const f = fixture('season')
    let changed = 0
    await open(f, () => {
      changed++
    })
    expect(timeFrame()).equals('Time frame: Spring 2027')
    expect(text()).includes(
      'Editing this reference time frame does not move scheduled games.'
    )
    await press('Time frame: Spring 2027')
    await chooseSeason('Fall 2027')
    // A season alone saves nothing.
    expect(f.calls).deep.equals([])
    await press('Use this range')
    await settle()
    expect(f.calls).deep.equals([
      [season, { startsOn: '2027-09-01', endsOn: '2027-11-30' }]
    ])
    expect(changed).equals(1)
    expect(timeFrame()).equals('Time frame: Fall 2027')

    await press('Time frame: Fall 2027')
    await press('2027-09-07')
    await press('2027-09-20')
    await press('Use this range')
    await settle()
    expect(f.calls[1]).deep.equals([
      season,
      { startsOn: '2027-09-07', endsOn: '2027-09-20' }
    ])
    expect(changed).equals(2)
    expect(timeFrame()).equals(
      `Time frame: ${formatDateRange('2027-09-07', '2027-09-20')}`
    )
  })

  it('says Not set with no dates', async () => {
    const f = fixture('season')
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
    const f = fixture('season')
    let refuse: () => void = () => undefined
    f.client.updateGroup = async () =>
      await new Promise((_resolve, reject) => {
        refuse = () => {
          reject(new Error('The season could not be saved'))
        }
      })
    let changed = 0
    await open(f, () => {
      changed++
    })
    await press('Time frame: Spring 2027')
    await chooseSeason('Fall 2027')
    await press('Use this range')
    expect(timeFrameRow()!.getAttribute('aria-disabled')).equals('true')
    await press('Time frame: Spring 2027')
    expect(find('Use this range')).equals(undefined)
    await act(async () => {
      refuse()
    })
    await settle()
    // Said under the row it was chosen in, not at the foot of the screen.
    const alerts = document.querySelectorAll('[role="alert"]')
    expect(alerts).length(1)
    expect(alerts[0].textContent).equals('The season could not be saved')
    expect(
      timeFrameRow()!.compareDocumentPosition(alerts[0]) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(text()).includes(
      'The season could not be savedEditing this reference time frame'
    )
    // Inset as the card's content, not against its edge.
    expect(getComputedStyle(alerts[0].parentElement!).paddingLeft).equals(
      '16px'
    )
    expect(find('Retry settings')).equals(undefined)
    expect(timeFrame()).equals('Time frame: Spring 2027')
    expect(timeFrameRow()!.getAttribute('aria-disabled')).not.equals('true')
    expect(changed).equals(0)
    // The next save closes the line it opened.
    await press('Time frame: Spring 2027')
    await chooseSeason('Fall 2027')
    await press('Use this range')
    expect(isLeaving(alerts[0])).equals(true)
    await motionSettled()
    expect(document.querySelectorAll('[role="alert"]')).length(0)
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
    await motionSettled()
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
    await motionSettled()
    await clickId('league-age-cutoff-row')
    await clickId('league-age-cutoff-date')
    await press('Cancel date picker')
    await clickId('league-age-cutoff-date')
    await press('Choose ' + year + '-08-15')
    await press('Use date')
    await clickId('league-age-cutoff-save')
    await motionSettled()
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
    await motionSettled()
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
      ['season', true],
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

  it('offers no player rows on a season, on an external team, or to a viewer', async () => {
    const season = fixture('season')
    season.controls.roster = true
    await mount(
      <GroupSettingsScreen
        client={season.client}
        groupRef={{ kind: 'season', id: 'canonical' }}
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
    expect(
      umpire.parentElement!.parentElement!.previousElementSibling!.textContent
    ).includes('LEAGUE MANAGEMENT')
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
    await motionSettled()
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
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'canonical' }}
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
    expect(text()).not.includes('Name saved')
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
      return <GroupSettingsScreen client={f.client} groupRef={ref} />
    }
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
    expect(text()).not.includes('Name saved')
  })
  it('keeps participation above parents and ends only the chosen participation, with retry', async () => {
    for (const kind of ['team', 'season'] as const) {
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
        kind: kind === 'team' ? 'season' : 'team',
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
        participatingSeasons: kind === 'team' && !ended ? [counterpart] : [],
        competingTeams: kind === 'season' && !ended ? [counterpart] : []
      })
      const calls: unknown[] = []
      f.client.endParticipation = async (season, team) => {
        calls.push([season, team])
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
          ? 'Leave season Spring Bluebirds'
          : 'End participation for Spring Bluebirds'
      if (kind === 'team')
        expect(text().indexOf('SEASON PARTICIPATION')).lessThan(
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
  for (const kind of ['team', 'season', 'league'] as const)
    it(`shows ${kind} identity and saves the name without leaving settings`, async () => {
      const f = fixture(kind)
      const opened: GroupRef[] = []
      let changed = 0
      const notices: string[] = []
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
      // Said over the page: nothing in it moves for it.
      expect(notices).deep.equals(['Name saved'])
      expect(text()).not.includes('Name saved')
      expect(text()).includes('Wrens')
      if (kind === 'season') {
        expect(text()).not.includes('Toronto')
        // The row reads the season, and nothing is open until it is tapped.
        expect(text()).not.includes('Use this range')
        await press('Time frame: Spring 2027')
        expect(text()).includes('Use this range')
        await press('Cancel')
        expect(text()).not.includes('Use this range')
        expect(f.calls.length).equals(1)
      } else {
        expect(timeFrameRow()).equals(undefined)
        await press('Toronto, Ontario, Canada')
        expect(opened).deep.equals([{ kind, id: 'canonical' }])
      }
    })
  it('shows a team its slug, and a league or a season none', async () => {
    for (const kind of ['team', 'season', 'league'] as const) {
      const { client } = fixture(kind)
      const read = client.group.bind(client)
      client.group = async ref => ({
        ...(await read(ref)),
        ...(kind === 'team' && { slug: 'bluebirds-0a1b2c3d4' })
      })
      await mount(
        <GroupSettingsScreen client={client} groupRef={{ kind, id: 'alias' }} />
      )
      await settle()
      expect(text()).includes('Bluebirds')
      expect(heroSlugLines(), kind).deep.equals(
        kind === 'team'
          ? [
              {
                slug: 'bluebirds-0a1b2c3d4',
                copy: 'Copy the slug of Bluebirds',
                first: 'slug'
              }
            ]
          : []
      )
      await unmount()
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
    f.controls.fail = false
    await press('Save name')
    await settle()
    expect(notices).deep.equals(['Name saved'])
    await motionSettled()
    expect(text()).not.includes('Save unavailable')
  })
  it('takes the administrator’s cards away at once with the right to them', async () => {
    const f = fixture()
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'team', id: 'alias' }}
      />
    )
    await fill('Name', 'Wrens')
    f.controls.fail = true
    await press('Save name')
    await settle()
    f.controls.fail = false
    f.controls.allowed = false
    await press('Retry settings')
    await settle(0)
    expect(text()).includes('Only a current administrator')
    expect(find('Save name')).equals(undefined)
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

describe('the Playing Time Rules row on settings', () => {
  afterEach(unmount)
  const set = DEFAULT_PLAYING_TIME_RULES
  const season = { season: { id: 'sea1', name: 'Demo Regular' }, rules: set }

  it('opens a team’s and a season’s rules from a chevron row that says whose apply', async () => {
    for (const [kind, own, inherited, line] of [
      ['team', null, null, 'Off'],
      ['team', null, season, 'Season rules'],
      ['team', set, season, 'Overridden for this team'],
      ['team', set, null, 'Team rules'],
      ['season', null, null, 'Off'],
      ['season', set, null, 'Season rules']
    ] as const) {
      const f = fixture(kind)
      const read = f.client.group.bind(f.client)
      f.client.group = async ref => ({
        ...(await read(ref)),
        playingTimeRules: own,
        seasonPlayingTimeRules: inherited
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
    for (const kind of ['team', 'season'] as const) {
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
        tree: { leagues: [], seasons: [], teams: [] },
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

  it('opens above the cards below it, which stay mounted, and its refusal opens and closes', async () => {
    const { f, failNext } = league(true)
    const page = await f.client.managePage('league', 'canonical')
    let answer: () => void = () => undefined
    f.client.managePage = async () =>
      await new Promise(resolve => {
        answer = () => {
          resolve(page)
        }
      })
    f.client.umpireSettings = async () => ({ management: true, credits: true })
    f.client.umpireTypes = async () => []
    f.client.umpireLevels = async () => []
    await mount(
      <GroupSettingsScreen
        client={f.client}
        groupRef={{ kind: 'league', id: 'canonical' }}
        onUmpires={() => undefined}
      />
    )
    await settle()
    const umpires = document.querySelector(
      '[aria-label="Enable umpire management"]'
    )
    expect(umpires).not.equals(null)
    expect(toggle()).equals(null)
    await act(async () => {
      answer()
    })
    await settle(0)
    expect(toggle()).not.equals(null)
    expect(
      document.querySelector('[aria-label="Enable umpire management"]')
    ).equals(umpires)
    const refusal = (): Element | undefined =>
      [...document.querySelectorAll('[role="alert"], div')].find(
        node =>
          node.childElementCount === 0 &&
          node.textContent?.includes('That didn’t save.') === true
      )
    failNext.value = true
    await flip()
    await settle(0)
    const line = refusal()
    expect(line).not.equals(undefined)
    failNext.value = false
    await flip()
    await settle(0)
    expect(isLeaving(line)).equals(true)
    await motionSettled()
    expect(refusal()).equals(undefined)
  })

  it('is off by default, and asks before it turns on; Cancel leaves it off', async () => {
    const { f, saved } = league(false)
    await show(f)
    expect(toggle()?.checked).equals(false)
    expect(text()).includes(LABEL)
    await flip()
    expect(text()).includes('Turn On SafeSport?')
    expect(text()).includes("won't reopen if you turn it off")
    await press('Cancel')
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

  it('is absent on a team, on a season, and for a league viewer who cannot manage it', async () => {
    for (const kind of ['team', 'season'] as const) {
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
