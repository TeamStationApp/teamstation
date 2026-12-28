import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'

import {
  asGameSummary,
  asTeamSummary,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { NodeAccount } from '../../common/nodeAdministration'
import type { Notification } from '../../common/notifications'
import {
  asGroupDetail,
  asPublicGame,
  asPublicGroup
} from '../../common/publicGroups'
import { asSeasonDetail, type CreateSeason } from '../../common/seasons'
import {
  formatDateRange,
  seasonTimeFrames
} from '../../common/seasonTimeFrames'
import { userIdOfGumbo } from '../../common/userId'
import { copyOf, faintestDuring, seenDuring } from '../../test/fadingCopy'
import { FakeSearchServer } from '../../test/fakeSearchSocket'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  endLeavingDialogs,
  layOutAll,
  preferMotion,
  settle as settleFor
} from '../../test/gameFormDom'
import { reachEnd } from '../../test/PagedListStandIn'
import { pageOf, pageOfGames } from '../../test/pageOf'
import { pageStill } from '../../test/pageStill'
import { visibleOf } from '../../test/revealDom'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { Button, type ButtonProps } from '../components/Button'
import { DateRangePicker } from '../components/DateRangePicker'
import { DateRangeDialog, DateRangeRow } from '../components/DateRangeRow'
import { GroupPictureChooser } from '../components/GroupPictureChooser'
import { Modal } from '../components/Modal'
import { Reveal, type RevealProps } from '../components/Reveal'
import { divisionParticipantDestination } from '../navigation/divisionParticipant'
import { ScopedThemeProvider, ThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { type CreatedGroup, CreateGroupScreen } from './CreateGroupScreen'
import { GroupLinkScreen } from './GroupLinkScreen'
import { GroupScreen } from './GroupScreen'
import { GroupSettingsScreen } from './GroupSettingsScreen'
import { LocationScreen } from './LocationScreen'
import { NodeAdministrationScreen } from './NodeAdministrationScreen'
import {
  NotificationDetailScreen,
  NotificationsScreen
} from './NotificationsScreen'
import { PromoteExternalScreen } from './PromoteExternalScreen'
import { SEARCH_PLACEHOLDER, SearchScreen } from './SearchScreen'

const notices = new ScreenNotices()

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
})
async function mount(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <NoticesProvider notices={notices}>{element}</NoticesProvider>
      </ThemeProvider>
    )
  })
}
async function press(label: string): Promise<void> {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"], [role="radio"]')
  ].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
}
async function fill(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )!
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 280))
  })
}
const group = asPublicGroup({
  id: 'team_demo',
  kind: 'team',
  name: 'Demo Hawks',
  imageUrl: null,
  locality: null
})
const detail = asGroupDetail({
  nonMemberView: false,
  group,
  parents: [],
  children: [],
  participatingDivisions: [],
  competingTeams: [],
  staff: [],
  games: [],
  canManage: true,
  canViewPrivate: true
})
function client(): TeamStationClient {
  const api = new TeamStationClient({ baseUrl: '/api/v1' })
  api.pictures = async () => []
  api.ownGroups = async () => [group]
  api.discoverGroups = async () => [group]
  api.group = async () => detail
  api.publicGamesPage = async (_kind, _id, query) => pageOf([], query)
  return api
}
const notification: Notification = {
  id: 'event_demo',
  requestId: 'request_demo',
  type: 'participation',
  title: 'Demo Hawks invited to Demo Spring',
  description: 'Mike Trout from Demo League invited the Hawks.',
  sentAt: '2026-10-06T12:00:00Z',
  expiresAt: '2026-10-13T12:00:00Z',
  status: 'pending',
  canAct: true,
  canWithdraw: true,
  canResend: true,
  viewed: false
}

describe('creation and organization interface behavior', () => {
  // Moving, a step turns at once; with Reduce Motion on, once faded out.
  let putBack = (): void => {}
  beforeEach(() => {
    putBack = preferMotion(false)
  })
  afterEach(() => {
    putBack()
  })

  it('labels a division by kind and league in search, and by its dates in group linking', async () => {
    const api = client()
    const division = {
      ...group,
      kind: 'division' as const,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31'
    }
    api.discoverGroups = async () => [division]
    api.ownGroups = async () => [division]
    const server = new FakeSearchServer(() => ({
      results: [
        {
          kind: 'division',
          id: division.id,
          name: division.name,
          imageUrl: null,
          cityLine: 'Demo City, Demo Region',
          associations: 'Demo League',
          follow: null
        }
      ]
    }))
    await mount(
      <SearchScreen
        client={api}
        signedIn
        onOpenGroup={() => {}}
        onOpenPerson={() => {}}
        searchSocketFactory={server.factory}
      />
    )
    await settle()
    await fill(SEARCH_PLACEHOLDER, 'Demo')
    await settle()
    const row = document.querySelector('[data-testid="search-result-row"]')!
    expect(row.textContent).includes('Division')
    expect(row.textContent).includes('Demo City, Demo Region')
    expect(row.textContent).includes('Demo League')
    await act(async () => {
      root!.unmount()
    })
    document.body.replaceChildren()
    await mount(
      <GroupLinkScreen
        client={api}
        choice={{
          subject: { kind: 'league', id: 'league_demo' },
          targetKind: 'division',
          direction: 'children',
          relationship: 'parent'
        }}
        onSent={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
    expect(document.body.textContent).includes('Spring 2027')
  })
  it('forwards Home-linked Teams and Standings permissions to the shared participant opener', async () => {
    const api = client()
    const participants = [
      asTeamSummary({
        id: 'tem_owned',
        name: 'Owned participant',
        shortName: null,
        logoPath: null,
        canViewPrivate: true
      }),
      asTeamSummary({
        id: 'tem_guest',
        name: 'Visiting participant',
        shortName: null,
        logoPath: null,
        canViewPrivate: false
      }),
      asTeamSummary({
        id: 'tem_placeholder',
        name: 'Custodied placeholder',
        shortName: null,
        logoPath: null,
        kind: 'external',
        canViewPrivate: false
      })
    ]
    api.group = async () => ({
      ...detail,
      group: { ...group, kind: 'division', id: 'sea_demo' }
    })
    api.divisionGamesPage = async (_id, query) => pageOfGames([], query)
    api.divisionTeams = async () => participants
    api.standings = async () =>
      participants.map(item => ({
        teamId: item.id,
        teamName: item.name,
        w: 0,
        l: 0,
        t: 0,
        played: 0,
        winningPct: null,
        runsFor: 0,
        runsAgainst: 0,
        runDifferential: 0,
        logoUrl: null,
        teamKind: item.kind,
        gamesBehind: null,
        streak: null,
        home: { w: 0, l: 0, t: 0 },
        away: { w: 0, l: 0, t: 0 }
      }))
    const destinations: unknown[] = []
    await mount(
      <GroupScreen
        client={api}
        groupRef={{ kind: 'division', id: 'sea_demo' }}
        initialTab="teams"
        onOpen={() => {
          throw new Error(
            'Division participant bypassed its permission-aware opener'
          )
        }}
        onOpenTeam={team =>
          destinations.push(divisionParticipantDestination(team))
        }
        onCreate={() => {}}
        onSettings={() => {}}
        onLink={() => {}}
        onPrivate={() => {}}
      />
    )
    await settle()
    for (const item of participants) await press('Open ' + item.name)
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find(node => node.textContent === 'Standings')!
        .click()
    })
    for (const item of participants) await press('Open ' + item.name)
    expect(destinations).deep.equals(
      [...participants, ...participants].map(item =>
        item.canViewPrivate
          ? { name: 'team', team: item }
          : { name: 'group', kind: 'team', id: item.id }
      )
    )
  })
  it('preserves canceled public history without granting private game access', async () => {
    const api = client()
    const base = {
      homeTeam: { id: group.id, name: group.name },
      awayTeam: { id: 'tem_guest', name: 'Demo Guest' },
      divisionId: 'sea_host',
      startAt: '2027-03-02T18:00:00Z',
      venue: 'Demo Field',
      homeScore: 4,
      awayScore: 1,
      withdrawnByTeamId: null,
      pendingApproval: false,
      pendingRequestId: null
    }
    const games = [
      {
        ...base,
        id: 'gam_approved',
        status: 'final',
        cancellationReason: null
      },
      {
        ...base,
        id: 'gam_withdrawn',
        status: 'cancelled',
        cancellationReason: 'withdrawal',
        withdrawnByTeamName: 'Demo Guest'
      },
      {
        ...base,
        id: 'gam_replaced',
        status: 'cancelled',
        cancellationReason: 'replacement',
        homeScore: null,
        awayScore: null
      }
    ]
    api.group = async () =>
      asGroupDetail({
        ...detail,
        canViewPrivate: false,
        canManage: false,
        games
      })
    api.publicGamesPage = async (_kind, _id, query) =>
      pageOf(games.map(asPublicGame), query)
    const opened: Array<{ id: string; options: unknown }> = []
    await mount(
      <GroupScreen
        client={api}
        groupRef={{ kind: 'team', id: group.id }}
        initialTab="schedule"
        onOpen={() => undefined}
        onCreate={() => undefined}
        onSettings={() => undefined}
        onLink={() => undefined}
        onPrivate={() => undefined}
        onOpenGame={(id, _title, options) => opened.push({ id, options })}
      />
    )
    expect(document.body.textContent).includes('1–4')
    expect(document.body.textContent).includes(
      'Withdrawal — Demo Guest withdrew'
    )
    expect(document.body.textContent!.match(/Canceled/g)).has.lengthOf(2)
    expect(opened).deep.equals([])
    expect(document.body.textContent).not.includes('Open game')
  })
  it('opens an authorized hosted proposal without granting private access to the visiting team', async () => {
    const api = client()
    // Signed in and not a member: the team's own page in the non-member
    // view, whose schedule carries the request the caller may answer.
    api.group = async () =>
      asGroupDetail({
        ...detail,
        canManage: false,
        canViewPrivate: false,
        nonMemberView: true
      })
    api.teamGamesPage = async (_id, query) =>
      pageOfGames(
        [
          asGameSummary({
            id: 'gam_reserved',
            homeTeamId: group.id,
            awayTeamId: 'tem_guest',
            homeTeamName: group.name,
            awayTeamName: 'Demo Guest',
            divisionId: 'sea_host',
            startAt: '2027-03-02T18:00:00Z',
            venue: null,
            status: 'scheduled',
            homeScore: null,
            awayScore: null,
            ingestStatus: 'pending',
            videoCount: 0,
            pendingApproval: true,
            pendingRequestId: 'req_host'
          })
        ],
        query
      )
    api.roster = async () => []
    api.standings = async () => []
    api.follows = async () => []
    const asked: string[] = []
    for (const method of ['teamStats', 'teamPitchingStats'] as const)
      api[method] = async () => {
        asked.push(method)
        throw new Error('Kept for members')
      }
    const opened: Array<{ id: string; options: unknown }> = []
    await mount(
      <GroupScreen
        client={api}
        groupRef={{ kind: 'team', id: group.id }}
        initialTab="schedule"
        onOpen={() => undefined}
        onCreate={() => undefined}
        onSettings={() => undefined}
        onLink={() => undefined}
        onPrivate={() => undefined}
        onOpenGame={(id, _title, options) => opened.push({ id, options })}
      />
    )
    await settle()
    expect(document.body.textContent).includes('Pending approval')
    const row = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node =>
      (node.getAttribute('aria-label') ?? '').includes('Demo Guest')
    )
    expect(row).not.equals(undefined)
    await act(async () => {
      row!.click()
    })
    expect(opened).deep.equals([
      { id: 'gam_reserved', options: { pendingRequestId: 'req_host' } }
    ])
    expect(asked).deep.equals([])
  })
  it('continues an incompatible single parent choice into a reviewed multi-party batch and sends exactly the reviewed actions', async () => {
    const api = client()
    const league = {
      ...group,
      kind: 'league' as const,
      id: 'league_other',
      name: 'Demo Other League'
    }
    api.ownGroups = async () => [group, league]
    api.discoverGroups = async () => [group, league]
    api.group = async ref => ({
      ...detail,
      group: ref.kind === 'team' ? group : { ...league, id: ref.id }
    })
    api.parentPreview = async changes => {
      if (changes.length < 2)
        throw new HttpError('conflict', 'Review an explicit compatible batch')
      return {
        actions: changes,
        effects: changes,
        expected: {},
        explanation: ['Reviewed both changes; games preserved']
      }
    }
    let sent: unknown
    api.inviteRelationship = async body => {
      sent = body
      return { id: 'request_batch', status: 'pending' }
    }
    await mount(
      <GroupLinkScreen
        client={api}
        choice={{
          subject: { kind: 'league', id: 'league_demo' },
          targetKind: 'team',
          direction: 'children',
          relationship: 'parent'
        }}
        onSent={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
    await press('Choose Demo Hawks')
    expect(document.body.textContent).includes(
      'Review an explicit compatible batch'
    )
    await press('Add another parent change')
    await settle()
    await press('Remove parent')
    await press('Choose change Demo Hawks')
    await settle()
    await press('Choose change Demo Other League')
    await press('Review all parent changes')
    expect(document.body.textContent).includes('Reviewed both changes')
    await press('Save')
    expect(sent)
      .property('actions')
      .deep.equals([
        {
          operation: 'detach',
          child: { kind: 'team', id: group.id },
          parent: { kind: 'league', id: league.id }
        },
        {
          operation: 'attach',
          child: { kind: 'team', id: group.id },
          parent: { kind: 'league', id: 'league_demo' }
        }
      ])
  })
  it('resolves parent locality on a fresh creation form and requires confirming the team suggestion', async () => {
    const api = client()
    const locality = {
      city: 'Demo Parent Town',
      region: 'Demo Region',
      country: 'US',
      placeId: null,
      timezone: 'America/New_York'
    }
    api.group = async () => ({
      ...detail,
      group: { ...group, kind: 'league', id: 'league_parent', locality }
    })
    let saved: unknown
    api.createGroup = async body => {
      saved = body
      return {
        id: 'team_new',
        kind: body.kind,
        name: body.name,
        imageUrl: null
      }
    }
    await mount(
      <CreateGroupScreen
        client={api}
        kind="team"
        parent={{ kind: 'league', id: 'league_parent' }}
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Team name', 'Demo New Hawks')
    await press('Continue')
    expect(document.body.textContent).includes('Demo Parent Town')
    const next = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(
      node =>
        (node.getAttribute('aria-label') ?? node.textContent) === 'Continue'
    )!
    expect(next.getAttribute('aria-disabled')).not.equals('true')
    await press('Continue')
    await press('Use initials')
    await press('Create Team')
    expect(saved).property('locality').deep.equals(locality)
  })
  it('uses a league confirmed timezone for a division created through a reloaded parent reference', async () => {
    const api = client()
    api.group = async () => ({
      ...detail,
      group: {
        ...group,
        kind: 'league',
        id: 'league_parent',
        locality: {
          city: 'Demo City',
          region: 'Demo Region',
          country: 'US',
          placeId: null,
          timezone: 'America/New_York'
        }
      }
    })
    let zone = ''
    api.createGroup = async body => {
      zone = body.timezone ?? ''
      return {
        id: 'division_new',
        kind: body.kind,
        name: body.name,
        imageUrl: null
      }
    }
    await mount(
      <CreateGroupScreen
        client={api}
        kind="division"
        parent={{ kind: 'league', id: 'league_parent' }}
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Division name', 'Demo New Division')
    await press('Continue')
    // Made in its league, it asks for no photo: the dates are the last step.
    await press(seasonTimeFrames()[1].label)
    await press('Create Division')
    expect(zone).equals('America/New_York')
  })
  it("creates a season of a league from its name and dates, in the league's timezone", async () => {
    const api = client()
    api.group = async () => ({
      ...detail,
      group: {
        ...group,
        kind: 'league',
        id: 'league_parent',
        locality: {
          city: 'Demo City',
          region: 'Demo Region',
          country: 'US',
          placeId: null,
          timezone: 'America/New_York'
        }
      }
    })
    const sent: CreateSeason[] = []
    let fail = true
    api.createSeason = async body => {
      sent.push(body)
      if (fail) throw new Error('Season offline')
      return asSeasonDetail({
        ...body,
        id: 'szn_new',
        divisions: [],
        league: { id: 'league_parent', name: 'Demo League', logoUrl: null },
        canManage: true
      })
    }
    const created: CreatedGroup[] = []
    await mount(
      <CreateGroupScreen
        client={api}
        kind="season"
        parent={{ kind: 'league', id: 'league_parent' }}
        onCreated={made => created.push(made)}
        onCancel={() => {}}
      />
    )
    expect(document.body.textContent).includes('Create Season')
    await fill('Season name', 'Spring 2027')
    await press('Continue')
    // The dates are the last step, with no timezone and no photo: a preset
    // or dates of its own, which games may still be scheduled outside, as
    // every date range is chosen.
    expect(document.body.textContent).includes('Choose a reference time frame.')
    expect(document.body.textContent).not.includes('Use initials')
    expect(document.body.textContent!.toLowerCase()).not.includes('time zone')
    const preset = seasonTimeFrames()[1]
    await press(preset.label)
    await press('Create Season')
    expect(document.body.textContent).includes('Season offline')
    expect(created).deep.equals([])
    fail = false
    await press('Create Season')
    // Retry sends the same details under the same retry key, so a season
    // made whose answer was lost is answered, not made twice.
    const key = sent[0].idempotencyKey
    expect(key.length).within(8, 120)
    const body = {
      leagueId: 'league_parent',
      name: 'Spring 2027',
      startsOn: preset.startsOn,
      endsOn: preset.endsOn,
      timezone: 'America/New_York',
      idempotencyKey: key
    }
    expect(sent).deep.equals([body, body])
    expect(created).deep.equals([{ kind: 'season', id: 'szn_new' }])
  })
  it('sends a season changed after a failed create under a new retry key', async () => {
    const api = client()
    api.group = async () => ({
      ...detail,
      group: { ...group, kind: 'league', id: 'league_parent' }
    })
    const sent: CreateSeason[] = []
    api.createSeason = async body => {
      sent.push(body)
      throw new Error('Season offline')
    }
    await mount(
      <CreateGroupScreen
        client={api}
        kind="season"
        parent={{ kind: 'league', id: 'league_parent' }}
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Season name', 'Spring 2027')
    await press('Continue')
    const [first, second] = seasonTimeFrames()
    await press(first.label)
    await press('Create Season')
    await press(second.label)
    await press('Create Season')
    expect(sent.map(body => body.startsOn)).deep.equals([
      first.startsOn,
      second.startsOn
    ])
    expect(sent[1].idempotencyKey).not.equals(sent[0].idempotencyKey)
  })
  it("creates a division in a season with no date step, the season's sent with it", async () => {
    const api = client()
    api.group = async () => ({
      ...detail,
      group: { ...group, kind: 'league', id: 'league_parent' }
    })
    const sent: Array<Record<string, unknown>> = []
    api.createGroup = async body => {
      sent.push(body as unknown as Record<string, unknown>)
      return {
        id: 'division_new',
        kind: body.kind,
        name: body.name,
        imageUrl: null
      }
    }
    const created: CreatedGroup[] = []
    await mount(
      <CreateGroupScreen
        client={api}
        kind="division"
        parent={{ kind: 'league', id: 'league_parent' }}
        seasonId="szn_spring"
        onCreated={made => created.push(made)}
        onCancel={() => {}}
      />
    )
    await fill('Division name', 'C')
    // The name is the only step: the season holds the dates, and the
    // league's picture stands for it until one is chosen.
    expect(document.body.textContent).not.includes('Custom time frame')
    expect(document.body.textContent).not.includes('Use initials')
    await press('Create Division')
    expect(sent).length(1)
    expect(sent[0].picture).equals(undefined)
    expect(sent[0]).deep.include({
      kind: 'division',
      name: 'C',
      parent: { kind: 'league', id: 'league_parent' },
      seasonId: 'szn_spring'
    })
    expect(sent[0].startsOn).equals(undefined)
    expect(sent[0].endsOn).equals(undefined)
    expect(created).deep.equals([{ kind: 'division', id: 'division_new' }])
  })
  it('retains loaded invitation details offline, disables decisions and clears them on an explicit access refusal', async () => {
    const api = client()
    let decisions = 0
    api.notification = async () => notification
    api.viewNotification = async () => {}
    api.decideRelationship = async () => {
      decisions++
      return { id: notification.requestId, status: 'accepted' }
    }
    await mount(
      <NotificationDetailScreen
        client={api}
        id={notification.requestId}
        onChanged={() => {}}
      />
    )
    await pageStill()
    api.notification = async () => {
      throw new HttpError('offline', 'Offline read')
    }
    await notices.notify()
    await pageStill()
    expect(document.body.textContent).includes(notification.description)
    expect(document.body.textContent).includes('Showing the saved invitation')
    await press('Accept invitation')
    expect(decisions).equals(0)
    api.notification = async () => notification
    await press('Retry invitation')
    await pageStill()
    await press('Accept invitation')
    expect(decisions).equals(1)
    api.notification = async () => {
      throw new HttpError('forbidden', 'Access removed')
    }
    await notices.notify()
    await pageStill()
    expect(document.body.textContent).not.includes(notification.description)
  })
  it('does not show or submit a previous invitation while a different route is loading or offline', async () => {
    const api = client()
    let resolveNext!: (value: Notification) => void
    api.notification = async id =>
      id === notification.requestId
        ? notification
        : await new Promise(resolve => {
            resolveNext = resolve
          })
    api.viewNotification = async () => {}
    const decisions: string[] = []
    api.decideRelationship = async id => {
      decisions.push(id)
      return { id, status: 'accepted' }
    }
    await mount(
      <NotificationDetailScreen
        client={api}
        id={notification.requestId}
        onChanged={() => {}}
      />
    )
    await pageStill()
    expect(document.body.textContent).includes(notification.title)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <NotificationDetailScreen
              client={api}
              id="request_next"
              onChanged={() => {}}
            />
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    await pageStill()
    expect(document.body.textContent).not.includes(notification.title)
    expect(document.body.textContent).not.includes('Accept invitation')
    expect(decisions).deep.equals([])
    const next = {
      ...notification,
      requestId: 'request_next',
      id: 'event_next',
      title: 'Demo Next Invite'
    }
    await act(async () => {
      resolveNext(next)
    })
    await pageStill()
    api.notification = async () => next
    await press('Accept invitation')
    expect(decisions).deep.equals(['request_next'])
  })
  it('retains the loaded inbox on transport failure and clears it on authoritative permission loss', async () => {
    const api = client()
    api.notifications = async () => ({
      items: [notification],
      nextCursor: null,
      hasPending: true
    })
    await mount(<NotificationsScreen client={api} onOpen={() => {}} />)
    await settle()
    api.notifications = async () => {
      throw new HttpError('offline', 'Offline read')
    }
    await notices.notify()
    await settle()
    expect(document.body.textContent).includes(notification.title)
    api.notifications = async () => {
      throw new HttpError('forbidden', 'Access removed')
    }
    await notices.notify()
    await settle()
    expect(document.body.textContent).not.includes(notification.title)
  })
  it('discards an older private invitation response after a newer refusal and preserves resend retry identity', async () => {
    const api = client()
    let resolveOld!: (value: Notification) => void
    let calls = 0
    api.notification = async () => {
      if (++calls === 1)
        return await new Promise(resolve => {
          resolveOld = resolve
        })
      throw new HttpError('forbidden', 'Permission removed')
    }
    api.viewNotification = async () => {}
    await mount(
      <NotificationDetailScreen
        client={api}
        id="request_demo"
        onChanged={() => {}}
      />
    )
    await pageStill()
    await notices.notify()
    await pageStill()
    expect(document.body.textContent).includes('Permission removed')
    await act(async () => {
      resolveOld(notification)
    })
    await pageStill()
    expect(document.body.textContent).not.includes(notification.title)
    await act(async () => {
      root!.unmount()
    })
    api.notification = async () => notification
    const keys: Array<string | undefined> = []
    api.decideRelationship = async (id, action, key) => {
      keys.push(key)
      throw new Error('Resend offline')
    }
    await mount(
      <NotificationDetailScreen
        client={api}
        id="request_demo"
        onChanged={() => {}}
      />
    )
    await pageStill()
    await press('Submit again')
    await press('Submit again')
    expect(keys[0]).equals(keys[1])
    expect(document.body.textContent).includes('Resend offline')
  })
  it('keeps the account list when account mail cannot load', async () => {
    const api = client()
    const account: NodeAccount = {
      userId: userIdOfGumbo(106),
      displayName: 'Demo Keeper',
      email: 'keeper@example.com',
      isNodeAdmin: false,
      suspended: false,
      loginEnabled: true,
      canRemoveNodeRole: true
    }
    api.nodeAccounts = async () => [account]
    api.accountMail = async () => {
      throw new Error('Mail offline')
    }
    await mount(<NodeAdministrationScreen client={api} onChanged={() => {}} />)
    expect(document.body.textContent).includes('Demo Keeper')
    expect(document.body.textContent).includes('Mail offline')
  })
  it('does not report a mail refresh failure after an account change has been saved', async () => {
    const api = client()
    const account: NodeAccount = {
      userId: userIdOfGumbo(106),
      displayName: 'Demo Keeper',
      email: 'keeper@example.com',
      isNodeAdmin: false,
      suspended: false,
      loginEnabled: true,
      canRemoveNodeRole: true
    }
    api.nodeAccounts = async () => [account]
    let reads = 0
    api.accountMail = async () => {
      if (++reads > 1) throw new Error('Mail offline')
      return { accountMessages: false }
    }
    api.setAccountMail = async () => {}
    let changed = ''
    api.changeNodeAccount = async () => {}
    await mount(
      <NodeAdministrationScreen
        client={api}
        onChanged={id => {
          changed = id
        }}
      />
    )
    await fill('Find an account', 'Demo Keeper')
    await press('Add Demo Keeper')
    expect(changed).equals(userIdOfGumbo(106))
    expect(document.body.textContent).includes('Demo Keeper')
    expect(document.body.textContent).not.includes('Mail offline')
  })
  it('retries an external-team administrator email invitation without claiming ownership until acceptance', async () => {
    const api = client()
    let sent = ''
    let cancelled = false
    api.inviteRelationship = async () => {
      throw new Error('Verify your email first')
    }
    await mount(
      <PromoteExternalScreen
        client={api}
        teamId={group.id}
        onSent={id => {
          sent = id
        }}
        onCancel={() => {
          cancelled = true
        }}
      />
    )
    await fill('Administrator email', 'recipient@example.com')
    await press('Send administrator invitation')
    expect(document.body.textContent).includes('Verify your email first')
    api.inviteRelationship = async () => ({
      id: 'promotion_request',
      status: 'pending'
    })
    await press('Send administrator invitation')
    expect(sent).equals('promotion_request')
    await press('Cancel')
    expect(cancelled).equals(true)
  })
  it('selects inclusive calendar ranges, resets reversed selection, and supports cancellation and month navigation', async () => {
    let chosen: unknown
    let cancelled = false
    await mount(
      <DateRangePicker
        now={new Date(2028, 1, 1)}
        onChoose={range => {
          chosen = range
        }}
        onCancel={() => {
          cancelled = true
        }}
      />
    )
    await press('Previous month')
    await press('Next month')
    await press('2028-02-29')
    await press('2028-02-28')
    await press('2028-02-28')
    await press('Use this range')
    expect(chosen).deep.equals({ startsOn: '2028-02-28', endsOn: '2028-02-28' })
    await press('Cancel')
    expect(cancelled).equals(true)
  })
  it('keeps gallery loading and canceled album selection retryable while allowing a default picture', async () => {
    const api = client()
    api.pictures = async () => {
      throw new Error('Offline')
    }
    let changed: unknown
    await mount(
      <GroupPictureChooser
        client={api}
        name="Demo Profile"
        person={{ userId: 'usr_profile' }}
        allowCatalog
        value={{ image: { contentType: 'image/png', base64: 'AAAA' } }}
        onChange={value => {
          changed = value
        }}
      />
    )
    expect(document.body.textContent).includes('could not load')
    api.pictures = async () => [
      {
        id: 'baseball',
        label: 'Baseball',
        kind: 'photo',
        prefix: 'images/catalog/baseball',
        sha256: '',
        width: 192,
        height: 192,
        url: 'data:image/png;base64,AAAA'
      }
    ]
    await press('Retry pictures')
    await press('Baseball')
    expect(changed).deep.equals({ catalogId: 'baseball' })
    await press('Add Photo')
    document
      .querySelector('input[type="file"]')!
      .dispatchEvent(new window.Event('cancel'))
    await act(async () => {
      await Promise.resolve()
    })
    await press('Use initials')
    expect(changed).deep.equals({ initials: true })
  })
  it('keeps division creation retryable, preserves its name, and supports previous step and custom cancellation', async () => {
    const api = client()
    let saved = ''
    let completed = false
    api.createGroup = async () => {
      throw new Error('Save offline')
    }
    await mount(
      <CreateGroupScreen
        client={api}
        kind="division"
        onCreated={() => {
          completed = true
        }}
        onCancel={() => {}}
      />
    )
    // Its name's examples are the divisions a league plays.
    expect(
      document
        .querySelector('input[aria-label="Division name"]')!
        .getAttribute('placeholder')
    ).equals('Majors, Minors, AAA, AA, 10U, 11U')
    await fill('Division name', 'Demo Classic')
    await press('Continue')
    await press('Dates: Not set')
    await press('Cancel')
    await press(seasonTimeFrames()[0].label)
    await press('Continue')
    // Made from Home, with no league to show, it asks for its picture.
    await press('Use initials')
    await press('Create Division')
    expect(document.body.textContent).includes('Save offline')
    await press('Previous step')
    await press('Previous step')
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Division name"]'
      )!.value
    ).equals('Demo Classic')
    api.createGroup = async fields => {
      saved = fields.name
      return {
        id: 'division_demo',
        kind: 'division',
        name: fields.name,
        imageUrl: null
      }
    }
    await press('Continue')
    await press('Continue')
    await press('Create Division')
    expect(saved).equals('Demo Classic')
    expect(completed).equals(true)
  })
  it('gives a new division a time frame by a preset or its Dates row, reading the range once', async () => {
    const api = client()
    const created: unknown[] = []
    api.createGroup = async fields => {
      created.push([fields.startsOn, fields.endsOn])
      return {
        id: 'division_demo',
        kind: 'division',
        name: fields.name,
        imageUrl: null
      }
    }
    await mount(
      <CreateGroupScreen
        client={api}
        kind="division"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Division name', 'Demo Classic')
    await press('Continue')
    const named = (label: string): HTMLElement | undefined =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[role="button"], [role="radio"]'
        )
      ].find(
        node => (node.getAttribute('aria-label') ?? node.textContent) === label
      )
    const chosen = (): string[] =>
      [...document.querySelectorAll('[role="radio"][aria-checked="true"]')].map(
        node => node.textContent ?? ''
      )
    const body = (): string => document.body.textContent ?? ''
    expect(body()).includes(
      'Choose a reference time frame. Games can still be scheduled outside it.'
    )
    const presets = seasonTimeFrames()
    for (const { label } of presets)
      expect(named(label)?.getAttribute('role')).equals('radio')
    expect(chosen()).deep.equals([])
    expect(named('Custom time frame')).equals(undefined)
    expect(named('Continue')!.getAttribute('aria-disabled')).equals('true')

    // A preset's range, read once, in the row under the presets.
    const [preset] = presets
    await press(preset.label)
    expect(chosen()).deep.equals([preset.label])
    // Continue is the step's one filled button.
    expect(
      propsOf<ButtonProps>(Button)
        .filter(({ kind }) => kind == null || kind === 'primary')
        .map(({ label }) => label)
    ).deep.equals(['Continue'])
    const range = formatDateRange(preset.startsOn, preset.endsOn)
    expect(named(`Dates: ${range}`)).not.equals(undefined)
    // Its card fades from one range to the next, so its height is not eased too.
    expect(
      propsOf<{ settles?: boolean }>(DateRangeRow).map(({ settles }) => settles)
    ).deep.equals([true])
    expect(body().split(range).length - 1).equals(1)
    expect(body().split(preset.label).length - 1).equals(1)
    const page = [...document.querySelectorAll('*')]
    expect(page.indexOf(named(`Dates: ${range}`)!)).greaterThan(
      page.indexOf(named(presets[3].label)!)
    )

    // Its calendar opens on the range's first month, over the step.
    await press(`Dates: ${range}`)
    const month = preset.startsOn.slice(0, 8)
    await press(`${month}05`)
    await press(`${month}20`)
    await press('Use this range')
    const custom = formatDateRange(`${month}05`, `${month}20`)
    expect(named(`Dates: ${custom}`)).not.equals(undefined)
    expect(chosen()).deep.equals([])
    // The old range has gone once it has faded out.
    await settle()
    expect(body()).not.includes(range)
    await press('Continue')
    await press('Use initials')
    await press('Create Division')
    expect(created).deep.equals([[`${month}05`, `${month}20`]])
  })
  it('keeps a new division’s Dates card readable on a dark theme, and its calendar in the screen’s own', async () => {
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <CreateGroupScreen
          client={client()}
          kind="division"
          onCreated={() => {}}
          onCancel={() => {}}
        />
      </ScopedThemeProvider>
    )
    await fill('Division name', 'Demo Classic')
    await press('Continue')
    // The step before, and its Cancel, have faded out.
    await settle()
    const dates = [...document.querySelectorAll<HTMLElement>('*')].find(
      node => node.children.length === 0 && node.textContent === 'Dates'
    )!
    // The card's own light surface, under its dark text.
    expect(getComputedStyle(dates).color).equals('rgb(31, 36, 24)')
    // A card's gap stands between the presets' card and its own.
    expect(
      getComputedStyle(
        document.querySelector('[role="radiogroup"]')!.parentElement!
      ).gap
    ).equals('16px')
    await press('Dates: Not set')
    const month = document
      .querySelector('[aria-label="Next month"]')!
      .previousElementSibling!.querySelector('[dir="auto"]')!
    const [red, green, blue] = [1, 3, 5].map(at =>
      parseInt(tsDark.primaryTextColor.slice(at, at + 2), 16)
    )
    expect(getComputedStyle(month).color).equals(
      `rgb(${red}, ${green}, ${blue})`
    )
    await press('Cancel')
    // It fades out, then goes.
    expect(visibleOf(DateRangeDialog)).deep.equals([false])
    await endLeavingDialogs()
    expect(document.querySelector('[aria-label="Next month"]')).equals(null)
  })
  it('holds a division back until its league’s details load, and retries them', async () => {
    const api = client()
    let reads = 0
    api.group = async () => {
      reads++
      if (reads === 1) throw new Error('League offline')
      return detail
    }
    await mount(
      <CreateGroupScreen
        client={api}
        kind="division"
        parent={{ kind: 'league', id: 'league_demo' }}
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Division name', 'Demo Classic')
    const alert = (): string | null | undefined =>
      document.querySelector('[role="alert"]')?.textContent
    const next = (): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.textContent === 'Continue'
      )!
    expect(alert()).equals('League offline')
    expect(next().getAttribute('aria-disabled')).equals('true')
    await press('Retry parent details')
    expect(reads).equals(2)
    expect(alert()).equals(undefined)
    expect(next().getAttribute('aria-disabled')).not.equals('true')
  })
  it('recovers search after the connection returns and opens only the selected public group', async () => {
    const api = client()
    let opened = ''
    const server = new FakeSearchServer(frame => ({
      results:
        frame.text === 'No match'
          ? []
          : [
              {
                kind: 'team',
                id: group.id,
                name: group.name,
                imageUrl: null,
                cityLine: null,
                associations: '',
                follow: null
              }
            ]
    }))
    server.online = false
    await mount(
      <SearchScreen
        client={api}
        signedIn
        onOpenGroup={ref => {
          opened = ref.id
        }}
        onOpenPerson={() => {}}
        searchSocketFactory={server.factory}
      />
    )
    await settle()
    expect(document.body.textContent).includes('Search needs a connection.')
    await fill(SEARCH_PLACEHOLDER, 'Demo')
    server.online = true
    // The socket tries again a second after it failed.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1100))
    })
    await settle()
    expect(document.body.textContent).not.includes('Search needs a connection.')
    await press('Open Demo Hawks')
    expect(opened).equals('team_demo')
    await fill(SEARCH_PLACEHOLDER, 'No match')
    await settle()
    expect(document.body.textContent).includes('Nothing matches.')
  })
  it('keeps new group actions bound to their route after a previous foreground response arrives', async () => {
    // A tab's page is there at once, rather than sliding in.
    putBack()
    putBack = preferMotion(true)
    const api = client()
    const league = {
      ...group,
      kind: 'league' as const,
      id: 'league_old',
      name: 'Demo Old League'
    }
    const division = {
      ...group,
      kind: 'division' as const,
      id: 'division_current',
      name: 'Demo Current Division'
    }
    let resolveOld!: (value: typeof detail) => void
    let resolveNew!: (value: typeof detail) => void
    let hold = false
    api.group = async ref =>
      ref.id === league.id
        ? hold
          ? await new Promise(resolve => {
              resolveOld = resolve
            })
          : { ...detail, group: league }
        : await new Promise(resolve => {
            resolveNew = resolve
          })
    let parent: unknown
    const screen = (ref: {
      kind: 'league' | 'division'
      id: string
    }): React.ReactElement => (
      <GroupScreen
        client={api}
        groupRef={ref}
        onOpen={() => {}}
        onCreate={(_kind, selected) => {
          parent = selected
        }}
        onSettings={() => {}}
        onLink={() => {}}
        onPrivate={() => {}}
      />
    )
    await mount(screen(league))
    hold = true
    await notices.notify()
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            {screen(division)}
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    expect(document.body.textContent).not.includes(league.name)
    expect(document.body.textContent).not.includes('Create Team')
    await act(async () => {
      resolveNew({ ...detail, group: division })
    })
    await act(async () => {
      resolveOld({ ...detail, group: league })
    })
    expect(document.body.textContent).includes(division.name)
    expect(document.body.textContent).not.includes(league.name)
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find(node => node.textContent === 'Teams')!
        .click()
    })
    await press('Create team')
    expect(parent).deep.equals({ kind: 'division', id: division.id })
  })
  it('does not restore an older group refresh after a newer access refusal', async () => {
    const api = client()
    let resolveOld!: (value: typeof detail) => void
    await mount(
      <GroupScreen
        client={api}
        groupRef={{ kind: 'team', id: group.id }}
        onOpen={() => {}}
        onCreate={() => {}}
        onSettings={() => {}}
        onLink={() => {}}
        onPrivate={() => {}}
      />
    )
    api.group = async () =>
      await new Promise(resolve => {
        resolveOld = resolve
      })
    await notices.notify()
    api.group = async () => {
      throw new HttpError('forbidden', 'Group access removed')
    }
    await notices.notify()
    await act(async () => {
      resolveOld(detail)
    })
    expect(document.body.textContent).includes('Group access removed')
    expect(document.body.textContent).not.includes(group.name)
    expect(document.body.textContent).not.includes('Manage people')
  })
  it('renders public team tabs and exposes authorized management only through the gear', async () => {
    const api = client()
    let managed = ''
    api.group = async () => ({
      ...detail,
      canManage: false,
      canViewPrivate: false
    })
    const render = (): React.ReactElement => (
      <GroupScreen
        client={api}
        groupRef={{ kind: 'team', id: group.id }}
        onOpen={() => {}}
        onCreate={() => {}}
        onSettings={ref => {
          managed = ref.id
        }}
        onLink={() => {}}
        onPrivate={() => {}}
      />
    )
    await mount(render())
    expect(document.body.textContent).includes(
      'No game has a video attached yet.'
    )
    expect(document.body.textContent).not.includes('Manage people')
    await act(async () => {
      root!.unmount()
    })
    api.group = async () => ({
      ...detail,
      canManage: true,
      canViewPrivate: false
    })
    await mount(render())
    await press('Team settings')
    expect(managed).equals('team_demo')
    expect(document.body.textContent).not.includes('Group settings')
    expect(document.body.textContent).not.includes('Open team videos and stats')
  })
  it('preserves a direct action selection and both-side authority across a saving error', async () => {
    const api = client()
    let sent = false
    api.parentPreview = async actions => ({
      actions,
      effects: actions,
      expected: {},
      explanation: ['Permissions only']
    })
    api.inviteRelationship = async () => {
      throw new Error('Sending offline')
    }
    await mount(
      <GroupLinkScreen
        client={api}
        choice={{
          subject: { kind: 'league', id: 'league_demo' },
          targetKind: 'team',
          direction: 'children',
          relationship: 'parent'
        }}
        onSent={() => {
          sent = true
        }}
        onCancel={() => {}}
      />
    )
    await settle()
    await press('Choose Demo Hawks')
    await press('Save')
    expect(document.body.textContent).includes('Sending offline')
    api.inviteRelationship = async () => ({
      id: 'request_demo',
      status: 'accepted'
    })
    await press('Save')
    expect(sent).equals(true)
    await press('Choose another group')
    await press('Retry candidates')
    await settle()
  })
  it('keeps settings errors retryable, names the kind of settings and has no relationship controls', async () => {
    const api = client()
    let saved = false
    api.group = async () => ({
      ...detail,
      parents: [{ ...group, kind: 'league', id: 'league_demo' }]
    })
    api.updateGroup = async () => {
      throw new Error('Settings offline')
    }
    await mount(
      <GroupSettingsScreen
        client={api}
        groupRef={{ kind: 'team', id: group.id }}
        onChanged={() => {
          saved = true
        }}
      />
    )
    const text = document.body.textContent
    expect(text).includes('Team Settings')
    expect(text).not.includes('Group settings')
    expect(text).not.includes('Parent relationships')
    expect(text).not.includes('Break relationship')
    expect(text).not.includes('Add parent league')
    await fill('Name', 'Wrens')
    await press('Save name')
    expect(document.body.textContent).includes('Settings offline')
    api.updateGroup = async () => group
    await press('Save name')
    expect(saved).equals(true)
    await press('Add picture')
    await press('Use initials')
    await press('Save photo')
  })
  it('titles league and division settings by their kind', async () => {
    for (const kind of ['league', 'division'] as const) {
      const api = client()
      api.group = async () => ({
        ...detail,
        group: { ...group, kind, id: `${kind}_demo` },
        children: [{ ...group, kind: 'team', id: 'child_demo' }]
      })
      await mount(
        <GroupSettingsScreen
          client={api}
          groupRef={{ kind, id: `${kind}_demo` }}
        />
      )
      const text = document.body.textContent
      expect(text).includes(
        kind === 'league' ? 'League Settings' : 'Division Settings'
      )
      expect(text).not.includes('Child relationships')
      expect(text).not.includes('Break parent relationship')
      await act(async () => root?.unmount())
      document.body.replaceChildren()
    }
  })
  it('separates viewing, shared decisions and resend navigation and clears detail on permission loss', async () => {
    const api = client()
    let current = notification
    let replacement = ''
    api.notification = async () => current
    api.viewNotification = async () => {}
    api.decideRelationship = async (_id, action) => {
      if (action === 'resend') return { id: 'request_new', status: 'pending' }
      current = {
        ...current,
        status:
          action === 'decline'
            ? 'declined'
            : action === 'withdraw'
              ? 'cancelled'
              : 'accepted',
        canAct: false,
        canWithdraw: false
      }
      return { id: current.requestId, status: current.status }
    }
    await mount(
      <NotificationDetailScreen
        client={api}
        id={notification.requestId}
        onChanged={id => {
          replacement = id ?? ''
        }}
      />
    )
    await pageStill()
    expect(document.body.textContent).includes(
      'Opening this invitation does not approve it'
    )
    await press('Submit again')
    expect(replacement).equals('request_new')
    await press('Accept invitation')
    await pageStill()
    expect(document.body.textContent).includes('Accepted')
    api.notification = async () => {
      throw new HttpError('notFound', 'Not found')
    }
    await notices.notify()
    await pageStill()
    expect(document.body.textContent).not.includes(notification.description)
  })
  it('paginates shared notifications and retries loading while keeping pending separate from sent and history', async () => {
    const api = client()
    let opened = ''
    api.notifications = async () => {
      throw new Error('Inbox offline')
    }
    await mount(
      <NotificationsScreen
        client={api}
        onOpen={id => {
          opened = id
        }}
      />
    )
    await pageStill()
    expect(document.body.textContent).includes('Inbox offline')
    api.notifications = async options => ({
      items:
        options?.cursor == null
          ? [notification]
          : [
              {
                ...notification,
                id: 'event_next',
                requestId: 'request_next',
                title: 'Next invitation'
              }
            ],
      hasPending: true,
      nextCursor: options?.cursor == null ? 'next' : null
    })
    await press('Retry notifications')
    await settle()
    await act(async () => {
      reachEnd()
    })
    await notices.notify()
    expect(document.body.textContent).includes('Next invitation')
    // The second page's approval is decided on its card, not opened.
    expect(
      document.querySelector('[aria-label="Accept Next invitation"]')
    ).not.equals(null)
    expect(
      document.querySelector('[role="button"][aria-label="Next invitation"]')
    ).equals(null)
    expect(opened).equals('')
    await press('Sent')
    await press('History')
  })
})

describe('creation and organization interface behavior, moving', () => {
  let putBack: (() => void) | undefined
  afterEach(() => {
    putBack?.()
    putBack = undefined
  })
  /** The smallest element that reads `words`. */
  const leaf = (words: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('*')].find(
      node => node.children.length === 0 && node.textContent === words
    )
  /** Whether the `Reveal` that holds `node` shows it; none, and it stands. */
  const revealed = (node: Element | null | undefined): boolean | undefined => {
    const above = node == null ? [] : propsAbove<RevealProps>(node, Reveal)
    return above.length === 0 ? undefined : above[0].shown !== false
  }
  const button = (label: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node => node.textContent === label
    )!
  const input = (label: string): Element | null =>
    document.querySelector(`input[aria-label="${label}"]`)
  const settled = async (): Promise<void> => {
    await settle()
    await settle()
  }
  const team = async (api: TeamStationClient): Promise<void> => {
    putBack = preferMotion(false)
    await mount(
      <CreateGroupScreen
        client={api}
        kind="team"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
  }

  it('gives one step’s place to the next, its button’s words and focus going on', async () => {
    putBack = preferMotion(false)
    await mount(
      <CreateGroupScreen
        client={client()}
        kind="division"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
    await fill('Division name', 'Demo Classic')
    await layOutAll()
    // The old step is drawn as it goes, while the new one comes.
    const words = (): HTMLElement | undefined => leaf('Previous step')
    const seen = await seenDuring(
      async () => {
        await press('Continue')
      },
      () => ({
        going: revealed(input('Division name')) === false,
        coming:
          revealed(document.querySelector('[role="radiogroup"]')) === true,
        faded: words() != null && copyOf(words()!).opacity < 1
      })
    )
    expect(seen.some(at => at.going && at.coming)).equals(true)
    expect(seen.some(at => at.faded)).equals(true)
    await settled()
    expect(input('Division name')).equals(null)
    await press(seasonTimeFrames()[0].label)
    await press('Continue')
    await press('Use initials')
    // At rest first: called back before its fade out had begun, "Continue"
    // would stand as it was, and not fade in.
    await settled()
    // Back a step, "Create Division" gives way to "Continue" under the focus.
    button('Create Division').focus()
    const faintest = await faintestDuring(
      async () => {
        await press('Previous step')
      },
      () => leaf('Continue')
    )
    expect(faintest).lessThan(1)
    expect(document.activeElement).equals(button('Continue'))
  })

  it('with Reduce Motion on, turns to the next step while the card is faded out, the focus going on', async () => {
    putBack = preferMotion(true)
    await mount(
      <CreateGroupScreen
        client={client()}
        kind="division"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
    await fill('Division name', 'Demo Classic')
    button('Continue').focus()
    const was = button('Continue')
    await act(async () => {
      was.click()
    })
    // Still the step it was, on its way out.
    expect(input('Division name')).not.equals(null)
    await settleFor(200)
    // Drawn anew, with nothing of the old step left to fade over the new.
    expect(input('Division name')).equals(null)
    expect(document.querySelector('[role="radiogroup"]')).not.equals(null)
    expect(button('Continue')).not.equals(was)
    expect(document.activeElement).equals(button('Continue'))
    expect(leaf('Previous step')).not.equals(undefined)
    // And back, from the other button.
    button('Previous step').focus()
    await act(async () => {
      button('Previous step').click()
    })
    await settleFor(200)
    expect((input('Division name') as HTMLInputElement).value).equals(
      'Demo Classic'
    )
    expect(document.activeElement).equals(button('Cancel'))
  })

  it('with Reduce Motion on, makes presses inside one fade in turn, passing no step unchecked', async () => {
    putBack = preferMotion(true)
    await mount(
      <CreateGroupScreen
        client={client()}
        kind="division"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
    /** Presses each of the buttons now drawn, before the card has faded out. */
    const quickly = async (...labels: string[]): Promise<void> => {
      for (const label of labels)
        await act(async () => {
          button(label).click()
        })
      await settleFor(200)
      await settle()
    }
    const step = (): string =>
      input('Division name') != null
        ? 'name'
        : document.querySelector('[role="radiogroup"]') != null
          ? 'range'
          : 'photo'
    await fill('Division name', 'Demo Classic')
    await quickly('Continue', 'Continue')
    expect(step()).equals('range')
    await press(seasonTimeFrames()[0].label)
    await settle()
    button('Previous step').focus()
    await quickly('Continue', 'Previous step')
    expect(step(), 'on, and back').equals('range')
    expect(document.activeElement).equals(button('Previous step'))
    await quickly('Continue')
    expect(step()).equals('photo')
    await quickly('Previous step', 'Previous step', 'Previous step')
    expect(step(), 'back no further than the first').equals('name')
    // The last step's button goes back to it, rather than creating.
    await quickly('Continue')
    await quickly('Continue')
    await press('Use initials')
    await settle()
    await quickly('Previous step', 'Create Division')
    expect(step()).equals('photo')
  })

  it('reads its parent’s details once, though its host gives the parent anew each time it draws', async () => {
    const api = client()
    const asked: string[] = []
    api.group = async ({ id }) => {
      asked.push(id)
      return detail
    }
    putBack = preferMotion(false)
    let draw = (_id: string): void => {}
    function Host(): React.ReactElement {
      const [id, setId] = React.useState('league_a')
      const [, again] = React.useState(0)
      draw = next => {
        setId(next)
        again(count => count + 1)
      }
      return (
        <CreateGroupScreen
          client={api}
          kind="season"
          parent={{ kind: 'league', id }}
          onCreated={() => {}}
          onCancel={() => {}}
        />
      )
    }
    await mount(<Host />)
    for (let times = 0; times < 3; times++)
      await act(async () => {
        draw('league_a')
      })
    expect(asked).deep.equals(['league_a'])
    await act(async () => {
      draw('league_b')
    })
    expect(asked).deep.equals(['league_a', 'league_b'])
  })

  for (const { reduced, reading } of [
    { reduced: true, reading: true },
    { reduced: false, reading: true },
    { reduced: true, reading: false }
  ])
    it(`on a phone, ${reading ? 'moves a screen reader to' : 'with no screen reader on, tells it nothing of'} the button drawn in place of the one pressed${reduced ? ', with Reduce Motion' : ''}`, async () => {
      putBack = preferMotion(reduced)
      const info = AccessibilityInfo as unknown as Record<string, unknown>
      const { sendAccessibilityEvent: send, isScreenReaderEnabled: asks } = info
      const os = Platform.OS
      const sent: unknown[] = []
      info.isScreenReaderEnabled = async () => reading
      info.sendAccessibilityEvent = (node: unknown, event: string) => {
        sent.push([event, node])
      }
      Platform.OS = 'ios'
      try {
        await mount(
          <CreateGroupScreen
            client={client()}
            kind="division"
            onCreated={() => {}}
            onCancel={() => {}}
          />
        )
        await settle()
        await fill('Division name', 'Demo Classic')
        const go = async (label: string): Promise<void> => {
          await act(async () => {
            button(label).click()
          })
          await settled()
        }
        await go('Continue')
        // Moving, a button whose words stay is the same one: it has the reader.
        const first = reading && reduced ? [['focus', button('Continue')]] : []
        expect(sent).deep.equals(first)
        sent.length = 0
        await go('Previous step')
        expect(sent).deep.equals(reading ? [['focus', button('Cancel')]] : [])
      } finally {
        await act(async () => root?.unmount())
        root = undefined
        Platform.OS = os
        info.sendAccessibilityEvent = send
        info.isScreenReaderEnabled = asks
      }
    })

  it('with Reduce Motion on, takes a new range while its card is faded out, the choice made at once', async () => {
    putBack = preferMotion(true)
    await mount(
      <CreateGroupScreen
        client={client()}
        kind="season"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
    await fill('Season name', 'Demo Classic')
    await press('Continue')
    await settleFor(200)
    const [preset] = seasonTimeFrames()
    await act(async () => {
      document.querySelectorAll<HTMLElement>('[role="radio"]')[0].click()
    })
    expect(
      document.querySelector('[role="radio"][aria-checked="true"]')?.textContent
    ).equals(preset.label)
    const dates = (): string | null =>
      document
        .querySelector('[role="button"][aria-label^="Dates"]')!
        .getAttribute('aria-label')
    expect(dates()).equals('Dates: Not set')
    await settleFor(300)
    expect(dates()).equals(
      `Dates: ${formatDateRange(preset.startsOn, preset.endsOn)}`
    )
  })

  it('grows its loading line, its error with Retry and a refused create in and out', async () => {
    const api = client()
    let answer: (error?: Error) => void = () => {}
    api.group = async () =>
      await new Promise((resolve, reject) => {
        answer = error => {
          if (error == null) resolve(detail)
          else reject(error)
        }
      })
    let refused = true
    api.createGroup = async fields => {
      if (refused) throw new Error('Save offline')
      return { id: 'd', kind: 'division', name: fields.name, imageUrl: null }
    }
    putBack = preferMotion(false)
    await mount(
      <CreateGroupScreen
        client={api}
        kind="division"
        parent={{ kind: 'league', id: 'league_demo' }}
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await settle()
    expect(revealed(leaf('Loading parent details…'))).equals(true)
    await layOutAll()
    await settled()
    await act(async () => {
      answer(new Error('League offline'))
    })
    expect(revealed(leaf('Loading parent details…'))).equals(false)
    expect(revealed(leaf('League offline'))).equals(true)
    expect(revealed(button('Retry parent details'))).equals(true)
    await layOutAll()
    await settled()
    await press('Retry parent details')
    // It goes with the words it had, as the loading line takes its place.
    expect(revealed(leaf('League offline'))).equals(false)
    expect(revealed(leaf('Loading parent details…'))).equals(true)
    await layOutAll()
    await settled()
    await act(async () => {
      answer()
    })
    expect(revealed(leaf('Loading parent details…'))).equals(false)
    await settled()
    expect(leaf('League offline')).equals(undefined)

    await fill('Division name', 'Demo Classic')
    await press('Continue')
    await press(seasonTimeFrames()[0].label)
    await settled()
    // In a league it has no photo to ask for: this is the last step.
    await press('Create Division')
    expect(revealed(leaf('Save offline'))).equals(true)
    refused = false
    await layOutAll()
    await settled()
    await press('Previous step')
    expect(revealed(leaf('Save offline'))).equals(false)
  })

  it('keeps the location sheet drawn as it slides away, and presses nothing then', async () => {
    await team(client())
    await fill('Team name', 'Demo Hawks')
    await press('Continue')
    await settled()
    const sheet = (): { visible?: boolean } | undefined =>
      propsOf<{ visible?: boolean; animationType?: string }>(Modal).find(
        props => props.animationType === 'slide'
      )
    const location = (): React.ComponentProps<typeof LocationScreen> =>
      propsOf<React.ComponentProps<typeof LocationScreen>>(LocationScreen)[0]
    expect(sheet()).equals(undefined)
    const open = async (): Promise<void> => {
      const row = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node =>
        // Named for the city once one is saved.
        /location|Demo City/i.test(
          node.getAttribute('aria-label') ?? node.textContent ?? ''
        )
      )!
      await act(async () => {
        row.click()
      })
    }
    await open()
    expect(sheet()!.visible).equals(true)
    const { onSave, onCancel } = location()
    await act(async () => {
      onCancel()
    })
    expect(sheet()!.visible).equals(false)
    await open()
    expect(sheet()!.visible).equals(true)
    const place = {
      city: 'Demo City',
      region: 'Demo Region',
      country: 'US',
      placeId: null,
      timezone: 'America/New_York'
    }
    await act(async () => {
      await location().onSave(place)
    })
    expect(sheet()!.visible).equals(false)
    expect(document.body.textContent).includes('Demo City')
    // Leaving, it reads as it did, and takes no second choice.
    const leaving = location()
    if (leaving != null) expect(leaving.current).equals(null)
    if (leaving != null)
      await act(async () => {
        await leaving.onSave({ ...place, city: 'Other City' })
      })
    expect(document.body.textContent).not.includes('Other City')
    // Opened again, it reads the city saved.
    await open()
    expect(location().current).deep.equals(place)
    expect(onSave).not.equals(undefined)
  })

  it('fades the location sheet in with Reduce Motion on, rather than sliding it', async () => {
    putBack = preferMotion(true)
    await mount(
      <CreateGroupScreen
        client={client()}
        kind="team"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    )
    await settled()
    await fill('Team name', 'Demo Hawks')
    await press('Continue')
    await settled()
    const row = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => /location/i.test(node.getAttribute('aria-label') ?? ''))!
    await act(async () => {
      row.click()
    })
    expect(
      propsOf<{ animationType?: string }>(Modal).map(
        props => props.animationType
      )
    ).includes('fade')
  })

  for (const animated of [true, false])
    it(`${animated ? 'moves' : 'swaps at once'} the photo, the initials and the photo error`, async () => {
      putBack = preferMotion(false)
      const heard: string[] = []
      let pick: () => Promise<{
        contentType: 'image/png'
        base64: string
      }> = async () => ({ contentType: 'image/png', base64: 'AAAA' })
      function Host(): React.ReactElement {
        const [value, setValue] =
          React.useState<
            React.ComponentProps<typeof GroupPictureChooser>['value']
          >()
        return (
          <GroupPictureChooser
            client={client()}
            name="Demo Hawks"
            group={{ kind: 'team', id: null }}
            animated={animated}
            value={value}
            onChange={setValue}
            onError={error => heard.push(error)}
            pickPhoto={async () => await pick()}
          />
        )
      }
      await mount(<Host />)
      await settle()
      const image = (): Element | null =>
        document.querySelector('[aria-label="Your selected photo"]')
      await press('Use initials')
      expect(revealed(leaf('Initials selected.'))).equals(
        animated ? true : undefined
      )
      await layOutAll()
      const seen = await seenDuring(
        async () => {
          await press('Add Photo')
        },
        () => revealed(leaf('Initials selected.'))
      )
      expect(revealed(image())).equals(animated ? true : undefined)
      // The initials go as the photo comes; without motion they have gone.
      if (animated) expect(seen).includes(false)
      else expect(leaf('Initials selected.')).equals(undefined)
      await settled()
      const first = animated ? copyOf(image()!).view : undefined
      pick = async () => ({ contentType: 'image/png', base64: 'BBBB' })
      if (animated) {
        const faintest = await faintestDuring(async () => {
          await press('Add Photo')
        }, image)
        expect(copyOf(image()!).view).not.equals(first)
        expect(faintest).lessThan(1)
      } else {
        await press('Add Photo')
        expect(propsOf(Reveal)).deep.equals([])
      }
      pick = async () => {
        throw new Error('That file is not a photo')
      }
      await press('Add Photo')
      expect(revealed(leaf('That file is not a photo'))).equals(
        animated ? true : undefined
      )
      expect(heard.at(-1)).equals('That file is not a photo')
    })
})
