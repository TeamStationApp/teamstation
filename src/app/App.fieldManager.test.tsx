import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asSessionUser, TeamStationClient } from '../common/api'
import type { Notification } from '../common/notifications'
import { asGroupDetail } from '../common/publicGroups'
import type { SchedulePreview } from '../common/schedulePreviews'
import { asSeasonDetail, asSeasonSummary } from '../common/seasons'
import { userIdOfGumbo } from '../common/userId'
import type { VenueSummary } from '../common/venues'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { press, settle } from '../test/gameFormDom'
import { venueDetail, venueField } from '../test/venueDom'
import { App } from './App'
import { parseRoute, routePath } from './navigation/routes'

const proto = TeamStationClient.prototype
const originals = Object.getOwnPropertyDescriptors(proto)
let root: Root | undefined
let host: HTMLElement | undefined

const summary = (overrides: Partial<VenueSummary>): VenueSummary => ({
  id: 'ven_demo',
  placeId: 'example-park',
  name: 'Example Park',
  address: '1 Example Way',
  owners: [{ claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }],
  pendingClaim: false,
  claimed: true,
  group: 'yours',
  league: false,
  distanceKm: null,
  ...overrides
})

function signedIn(canManage = true): void {
  proto.whoAmI = async () =>
    asSessionUser({
      id: userIdOfGumbo(101),
      displayName: 'Demo Admin',
      isAdmin: false
    })
  proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
  proto.hasNotifications = async () => false
  proto.teams = async () => []
  proto.home = async () => ({ teams: [], divisions: [], leagues: [] })
  proto.ownGroups = async () => []
  proto.group = async ref =>
    asGroupDetail({
      nonMemberView: false,
      group: {
        id: ref.id,
        kind: ref.kind,
        name: 'Demo League A',
        locality: null,
        imageUrl: null
      },
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage
    })
  proto.leagueBrief = async id => {
    const { group, parents } = await proto.group({ kind: 'league', id })
    return { group, parents, canSeePeople: canManage }
  }
  proto.practiceSettings = async () => ({
    fieldIds: [],
    blocks: [],
    blackouts: [],
    timedBlackouts: [],
    teamPreferences: {},
    selectedFields: []
  })
  // Demo Regular's season in Demo League A, which the Auto-Scheduler is under.
  const regular = asSeasonSummary({
    id: 'szn_a',
    name: 'Demo Regular',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    timezone: 'UTC',
    leagueId: 'lea_a',
    divisions: [
      {
        id: 'sea_a',
        name: 'Demo Regular',
        logoUrl: null,
        leaguePictureUrl: null,
        teams: 2
      }
    ]
  })
  proto.seasons = async () => ({ seasons: [regular], more: false })
  proto.season = async () =>
    asSeasonDetail({
      ...regular,
      league: { id: 'lea_a', name: 'Demo League A', logoUrl: null },
      canManage
    })
  proto.venue = async () => venueDetail({ fields: [venueField()] })
  proto.leagueFieldHours = async (_leagueId, fieldId) => ({
    fieldId,
    windows: null,
    blackouts: [],
    timedBlackouts: []
  })
  // Every league's times for a field: the viewer's league, which owns the
  // venue and keeps the field's times, with blackouts only.
  proto.leagueTimes = async () => ({
    fieldName: 'Field 1',
    venueName: 'Example Park',
    byVenue: false,
    fieldWindows: [],
    leagues: [
      {
        leagueId: 'lea_a',
        name: 'Demo League A',
        imageUrl: null,
        owner: true,
        canEdit: true,
        windows: null,
        blackouts: ['2027-04-17'],
        timedBlackouts: []
      }
    ],
    viewerLeagues: []
  })
  // Opening a league's times goes through their POST: a league that
  // keeps the field's times, with none of its own yet.
  proto.copyLeagueFieldHours = async (_leagueId, fieldId) => ({
    fieldId,
    windows: null,
    blackouts: [],
    timedBlackouts: [],
    stored: false,
    usesFieldTimes: true
  })
  proto.gamesToReschedule = async () => []
  proto.scheduleSetup = async leagueId => ({
    leagueId,
    divisionIds: ['sea_a'],
    fieldIds: [],
    addedFieldIds: [],
    divisions: [
      {
        id: 'sea_a',
        name: 'Demo Regular',
        year: 2027,
        timezone: 'UTC',
        participants: 2,
        teams: [],
        saved: false,
        settings: {
          fieldSize: '60/90',
          gameMinutes: 120,
          bufferMinutes: 15,
          regularGames: 0,
          exhibitionGames: 0,
          doubleheaders: 'ifNecessary',
          startsOn: '2027-03-01',
          endsOn: '2027-05-31',
          blackouts: [],
          windows: []
        }
      }
    ],
    fields: []
  })
  proto.venueForPlace = async placeId =>
    venueDetail({
      id: null,
      placeId,
      name: 'Harbor Field',
      rights: {
        ...venueDetail().rights,
        canClaim: true,
        claimLeagues: [{ id: 'lea_a', name: 'Demo League A' }]
      }
    })
  proto.claimPlace = async () => venueDetail({ id: 'ven_new' })
  proto.usePlace = async () => ({ venueId: 'ven_new', fieldId: 'fld_one' })
}

/** Types in the Field Manager's search, and waits for its answer. */
async function search(words: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    '[aria-label="Search venues"]'
  )!
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, words)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await settle(500)
}

async function open(path: string): Promise<void> {
  window.history.replaceState(null, '', path)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<App />)
  })
  await settle(150)
}

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  host?.remove()
  root = undefined
  window.history.replaceState(null, '', '/')
  for (const [name, descriptor] of Object.entries(originals))
    Object.defineProperty(proto, name, descriptor)
})

describe('the Auto-Scheduler and Field Manager in the app', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('parses and writes the scheduler and venue addresses', () => {
    for (const path of [
      '/groups/league/lea_a/scheduler',
      '/groups/league/lea_a/scheduler/fields',
      '/groups/league/lea_a/scheduler/divisions/sea_a/practices',
      '/groups/league/lea_a/scheduler/divisions/sea_a',
      '/groups/league/lea_a/scheduler/previews/spv_a',
      '/groups/league/lea_a/scheduler/practice-previews/ppv_a',
      '/venues/ven_a',
      '/venues/place/harbor-field',
      '/venues/ven_a/fields/fld_one'
    ])
      expect(routePath(parseRoute(path, ''))).equals(path)
    expect(parseRoute('/groups/division/sea_a/scheduler', '').name).not.equals(
      'autoScheduler'
    )
    expect(
      parseRoute('/groups/league/lea_a/scheduler/divisions/', '')
    ).deep.equals({ name: 'autoScheduler', leagueId: 'lea_a' })
    for (const path of [
      '/venues/ven_a',
      '/venues/place/harbor-field',
      '/venues/ven_a/fields/fld_one'
    ]) {
      const search = '?leagueId=league%2Fdemo'
      expect(routePath(parseRoute(path, search))).equals(path + search)
    }
    expect(parseRoute('/venues/ven_a/fields/fld_one', '')).deep.equals({
      name: 'venueField',
      venueId: 'ven_a',
      fieldId: 'fld_one'
    })
    expect(parseRoute('/venues/place/harbor-field', '')).deep.equals({
      name: 'venuePlace',
      placeId: 'harbor-field'
    })
    expect(parseRoute('/venues', '')).deep.equals({ name: 'home' })
    expect(parseRoute('/venues/place', '')).deep.equals({ name: 'home' })
  })

  it('opens the Auto-Scheduler from a season, then the Field Manager, a venue and a field', async () => {
    signedIn()
    const searches: unknown[] = []
    proto.venues = async options => {
      searches.push(options)
      return options?.query === 'Harbor'
        ? [
            summary({
              id: null,
              placeId: 'harbor-field',
              name: 'Harbor Field',
              owners: [],
              claimed: false,
              group: 'unclaimed'
            })
          ]
        : [
            summary({ league: true }),
            summary({
              id: 'ven_other',
              name: 'Example Field',
              group: 'claimed',
              pendingClaim: true,
              owners: [],
              distanceKm: 2.4
            })
          ]
    }
    const labelled = (label: string): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.getAttribute('aria-label') === label
      )
    // The League page has none: it is on each of the league's seasons.
    await open('/groups/league/lea_a')
    expect(document.body.textContent).includes('Demo Regular')
    expect(
      labelled('Auto-Scheduler, Fields, division settings and schedules')
    ).equals(undefined)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    await open('/seasons/szn_a')
    // The Season screen's last card, below its division rows.
    const row = labelled(
      'Auto-Scheduler, Fields, division settings and schedules'
    )!
    expect(
      labelled('Open Demo Regular')!.compareDocumentPosition(row) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await press('Auto-Scheduler, Fields, division settings and schedules')
    await settle()
    expect(window.location.pathname).equals('/groups/league/lea_a/scheduler')
    expect(window.location.search).equals('?seasonId=szn_a')
    await press('Demo Regular: Set constraints')
    await settle(200)
    expect(window.location.pathname).equals(
      '/groups/league/lea_a/scheduler/divisions/sea_a'
    )
    expect(document.body.textContent).includes(
      'No date windows. No games can be scheduled.'
    )
    expect(window.location.search).equals('?seasonId=szn_a')
    await press('Schedule practices')
    await settle(250)
    expect(window.location.pathname).equals(
      '/groups/league/lea_a/scheduler/divisions/sea_a/practices'
    )
    expect(window.location.search).equals('?seasonId=szn_a')
    expect(document.body.textContent).includes('Preferred practice times')
    window.history.back()
    await settle(300)
    window.history.back()
    await settle(300)
    expect(window.location.pathname).equals('/groups/league/lea_a/scheduler')
    await press('Demo League A, 0 fields')
    await settle(400)
    expect(window.location.pathname).equals(
      '/groups/league/lea_a/scheduler/fields'
    )
    // The league's own venues alone, until a search.
    expect(document.body.textContent).includes('Demo League A venues')
    expect(document.body.textContent).not.includes('Claimed venues')
    expect(document.body.textContent).not.includes('Allow location access')
    await search('Example')
    const body = document.body.textContent!
    expect(body).includes('Claimed venues')
    expect(body).includes('Claim pending')
    expect(body).includes('2.4 km')
    await press('Open Example Park')
    await settle(200)
    expect(window.location.pathname).equals('/venues/ven_demo')
    await press('Open Field 1')
    await settle(200)
    expect(window.location.pathname).equals('/venues/ven_demo/fields/fld_one')
    expect(window.location.search).equals('?leagueId=lea_a')
    expect(document.body.textContent).includes('League time windows')
    expect(searches[0]).deep.equals({
      query: '',
      near: undefined,
      leagueIds: ['lea_a']
    })
  })

  it('opens a league’s times for a field by their address over the field and its venue, and from the field’s list', async () => {
    signedIn()
    const league = '/venues/ven_demo/fields/fld_one/leagues/lea_a'
    const row = 'Demo League A, Owner, The field’s date windows'
    await open(league)
    expect(window.location.pathname).equals(league)
    expect(document.body.textContent).includes(
      'Times for Field 1 at Example Park'
    )
    // Back goes to the field, then its venue.
    await press('Back')
    await settle(300)
    expect(window.location.pathname).equals('/venues/ven_demo/fields/fld_one')
    expect(document.body.textContent).not.includes(
      'Times for Field 1 at Example Park'
    )
    expect(document.body.textContent).includes('League time windows')
    // The field's row for the league opens its times again.
    await press(row)
    await settle(300)
    expect(window.location.pathname).equals(league)
    expect(document.body.textContent).includes(
      'Times for Field 1 at Example Park'
    )
    expect(document.body.textContent).includes('Use league hours')
    await press('Back')
    await settle(300)
    expect(window.location.pathname).equals('/venues/ven_demo/fields/fld_one')
    await press('Back')
    await settle(300)
    expect(window.location.pathname).equals('/venues/ven_demo')
  })

  it('goes back from practices opened by their address to their division, then the Auto-Scheduler', async () => {
    signedIn()
    await open('/groups/league/lea_a/scheduler/divisions/sea_a/practices')
    expect(document.body.textContent).includes('Preferred practice times')
    await press('Back')
    await settle(300)
    expect(window.location.pathname).equals(
      '/groups/league/lea_a/scheduler/divisions/sea_a'
    )
    expect(document.body.textContent).includes('Step 4: Schedule practices')
    await press('Back')
    await settle(300)
    expect(window.location.pathname).equals('/groups/league/lea_a/scheduler')
  })

  it('searches and opens a Google place, and shows an empty search and a failure', async () => {
    signedIn()
    let fail = true
    proto.venues = async options => {
      if (fail) throw new Error('down')
      return options?.query === 'Harbor'
        ? [
            summary({
              id: null,
              placeId: 'harbor-field',
              name: 'Harbor Field',
              owners: [],
              claimed: false,
              group: 'unclaimed'
            })
          ]
        : []
    }
    await open('/groups/league/lea_a/scheduler/fields')
    expect(document.body.textContent).includes('Venues could not load')
    fail = false
    await press('Retry')
    await settle(200)
    expect(document.body.textContent).includes('No claimed venues yet')
    await search('Nothing')
    expect(document.body.textContent).includes('No venues match')
    await search('Harbor')
    expect(document.body.textContent).includes('Unclaimed venues')
    await press('Open Harbor Field')
    await settle(200)
    expect(window.location.pathname).equals('/venues/place/harbor-field')
    expect(document.body.textContent).includes('Harbor Field')
    await press('Claim')
    await settle(200)
    expect(window.location.pathname).equals('/venues/ven_new')
    expect(window.location.search).equals('?leagueId=lea_a')
  })

  it('keeps a place’s own screen through a use or a claim, one Back from the Field Manager', async () => {
    const button = (label: string): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => (node.getAttribute('aria-label') ?? node.textContent) === label
      )
    for (const by of ['use', 'claim'] as const) {
      signedIn()
      const place = proto.venueForPlace.bind(proto)
      const use = { leagueId: 'lea_a', leagueName: 'Demo League A' }
      proto.venueForPlace = async placeId => ({
        ...(await place(placeId)),
        uses: [{ ...use, fieldIds: [] }]
      })
      const loads: string[] = []
      proto.venue = async id => {
        loads.push(id)
        // Held a moment, so a second screen would show its spinner.
        await new Promise(resolve => setTimeout(resolve, 60))
        return venueDetail({
          id,
          placeId: 'harbor-field',
          name: 'Harbor Field',
          fields: [venueField()],
          uses: [{ ...use, fieldIds: ['fld_one'] }]
        })
      }
      proto.venues = async () => [
        summary({
          id: null,
          placeId: 'harbor-field',
          name: 'Harbor Field',
          owners: [],
          claimed: false,
          group: 'unclaimed'
        })
      ]
      await open('/groups/league/lea_a/scheduler/fields')
      await search('Harbor')
      await press('Open Harbor Field')
      await settle(300)
      expect(window.location.pathname).equals('/venues/place/harbor-field')
      const steps = window.history.length
      const map = document.querySelector('iframe[data-testid="pin-map"]')
      expect(map).not.equals(null)
      if (by === 'use')
        await act(async () => {
          document
            .querySelector<HTMLInputElement>(
              'input[aria-label="Use this venue for scheduling"]'
            )!
            .click()
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      else {
        await press('Claim')
        await settle(20)
      }
      expect(window.location.pathname, by).equals('/venues/ven_new')
      expect(window.location.search).equals('?leagueId=lea_a')
      // The same view, on show while the venue loads.
      const same = (): boolean =>
        document.querySelector('iframe[data-testid="pin-map"]') === map
      expect(same(), by).equals(true)
      expect(document.querySelector('[aria-label="Loading venue"]')).equals(
        null
      )
      await settle(300)
      expect(loads).deep.equals(['ven_new'])
      expect(same(), by).equals(true)
      expect(window.history.length).equals(steps)
      // The field's Back returns to that screen, and one more leaves it.
      await act(async () => {
        button('Open Field 1')!.click()
      })
      await settle(300)
      expect(window.location.pathname).equals('/venues/ven_new/fields/fld_one')
      window.history.back()
      await settle(400)
      expect(window.location.pathname).equals('/venues/ven_new')
      expect(same(), `${by}, after the field`).equals(true)
      window.history.back()
      await settle(400)
      expect(window.location.pathname, by).equals(
        '/groups/league/lea_a/scheduler/fields'
      )
      await act(async () => {
        root?.unmount()
      })
      host?.remove()
      root = undefined
    }
  })

  /** The map frames in the page, and the scene each is in. */
  const maps = (): Array<[string | null | undefined, Element]> =>
    [...document.querySelectorAll('iframe')].map(iframe => [
      iframe.closest('[data-scene-role]')?.getAttribute('data-scene-role'),
      iframe
    ])
  /** The scenes that keep space for a map they have not started. */
  const held = (): Array<string | null | undefined> =>
    [...document.querySelectorAll('[data-testid="pin-map-held"]')].map(box =>
      box.closest('[data-scene-role]')?.getAttribute('data-scene-role')
    )

  it('starts the venue’s map when Back first shows it, and leaves it as it stood after that', async () => {
    signedIn()
    await open('/venues/ven_demo/fields/fld_one')
    await settle(300)
    expect(maps().map(([scene]) => scene)).deep.equals(['top'])
    expect(held()).deep.equals(['covered'])
    await press('Back')
    await settle(400)
    expect(window.location.pathname).equals('/venues/ven_demo')
    expect(maps().map(([scene]) => scene)).deep.equals(['top'])
    expect(held()).deep.equals([])
    const [[, venue]] = maps()
    await press('Open Field 1')
    await settle(400)
    expect(window.location.pathname).equals('/venues/ven_demo/fields/fld_one')
    expect(maps().map(([scene]) => scene)).has.members(['top', 'covered'])
    await press('Back')
    await settle(400)
    expect(maps()).deep.equals([['top', venue]])
  })

  it('held map: starts none beneath a screen that has no map, and one at a time on the way back', async () => {
    signedIn()
    await open('/venues/ven_demo/fields/fld_one/leagues/lea_a')
    await settle(300)
    expect(maps()).deep.equals([])
    await press('Back')
    await settle(400)
    expect(window.location.pathname).equals('/venues/ven_demo/fields/fld_one')
    expect(maps().map(([scene]) => scene)).deep.equals(['top'])
    await press('Back')
    await settle(400)
    expect(window.location.pathname).equals('/venues/ven_demo')
    expect(maps().map(([scene]) => scene)).deep.equals(['top'])
  })

  it('opens no screen of the Auto-Scheduler by its address for a league with no season', async () => {
    for (const rest of [
      '',
      '/fields',
      '/leagues',
      '/seasons/lea_b',
      '/ranks/games/lea_a',
      '/divisions/sea_a',
      '/divisions/sea_a/practices',
      '/previews/spv_a',
      '/practice-previews/ppv_a'
    ]) {
      signedIn()
      proto.seasons = async () => ({ seasons: [], more: false })
      let setups = 0
      proto.scheduleSetup = async () => {
        setups++
        throw new Error('read')
      }
      await open(`/groups/league/lea_a/scheduler${rest}`)
      expect(document.body.textContent, rest).includes(
        'This league needs a season first.'
      )
      expect(setups, rest).equals(0)
      await act(async () => {
        root?.unmount()
      })
      host?.remove()
      root = undefined
    }
  })

  it('offers no Auto-Scheduler to someone who does not run the league', async () => {
    signedIn(false)
    await open('/groups/league/lea_a')
    expect(document.body.textContent).not.includes('Auto-Scheduler')
  })

  it('builds and discards a practice preview from the league scheduler', async () => {
    signedIn()
    const preview = {
      id: 'ppv_b',
      leagueId: 'lea_a',
      status: 'open' as const,
      practices: [],
      shortfalls: [],
      teamNames: {},
      divisionNames: {},
      fieldNames: {},
      timezones: {}
    }
    const discarded: string[] = []
    proto.practicePreview = async () => preview
    proto.buildPracticePreview = async () => preview
    proto.discardPracticePreview = async id => {
      discarded.push(id)
    }
    await open('/groups/league/lea_a/scheduler')
    await press('Build practices')
    await settle(200)
    expect(window.location.pathname).equals(
      '/groups/league/lea_a/scheduler/practice-previews/ppv_b'
    )
    expect(document.body.textContent).includes('0 practices')
    await press('Discard preview')
    await settle(200)
    expect(discarded).deep.equals(['ppv_b'])
    expect(window.location.pathname).equals('/groups/league/lea_a/scheduler')
  })
  it('opens a preview, and a recalculated one takes its place', async () => {
    signedIn()
    const preview = (id: string): SchedulePreview => ({
      id,
      leagueId: 'lea_a',
      mode: 'full',
      existing: 'workAround',
      status: 'open',
      createdAt: '2026-10-22T12:00:00.000Z',
      options: [
        {
          games: [
            {
              key: 'g1',
              divisionId: 'sea_a',
              homeTeamId: 'tem_a',
              awayTeamId: 'tem_b',
              exhibition: false,
              fieldId: 'fld_one',
              size: '50/70',
              startAt: '2027-04-17T14:00:00.000Z',
              endAt: '2027-04-17T15:30:00.000Z'
            }
          ],
          fairness: [],
          reasons: [],
          unmet: [],
          score: [0]
        }
      ],
      blocking: null,
      provenOptimal: true,
      edits: { option: 0, rejectedGameKeys: ['g0'], addedGames: [] },
      replacing: 0,
      publishedOption: null,
      publishedAt: null,
      published: [],
      teams: [
        { id: 'tem_a', name: 'Demo Hawks' },
        { id: 'tem_b', name: 'Demo Owls' }
      ],
      divisions: [
        {
          id: 'sea_a',
          name: 'Demo Regular',
          timezone: 'UTC',
          gameMinutes: 90,
          startsOn: '2027-03-01',
          participants: ['tem_a', 'tem_b']
        }
      ],
      fields: [
        {
          id: 'fld_one',
          name: 'Field 1',
          venueName: 'Example Park',
          byVenue: false,
          sizes: ['50/70'],
          timezone: 'America/New_York'
        }
      ]
    })
    proto.schedulePreview = async id => preview(id)
    proto.buildSchedulePreview = async () => preview('spv_b')
    await open('/groups/league/lea_a/scheduler/previews/spv_a')
    expect(document.body.textContent).includes('Demo Hawks')
    expect(document.body.textContent).includes('Demo Owls @')
    await press('Recalculate')
    await settle(200)
    expect(window.location.pathname).equals(
      '/groups/league/lea_a/scheduler/previews/spv_b'
    )
  })

  it('opens what a scheduling notice names', async () => {
    const notice = (overrides: Partial<Notification>): Notification => ({
      id: 'aud_1',
      requestId: 'aud_1',
      type: 'venueClaim',
      title: 'Demo League A claimed Example Park',
      description: 'Approve or reject within 7 days.',
      sentAt: '2027-04-01T00:00:00.000Z',
      expiresAt: '2027-04-01T00:00:00.000Z',
      status: 'accepted',
      canAct: false,
      canWithdraw: false,
      canResend: false,
      viewed: false,
      leave: null,
      ...overrides
    })
    for (const [item, path] of [
      [notice({ venueId: 'ven_demo' }), '/venues/ven_demo'],
      [notice({ type: 'fieldWarning', gameId: 'gam_1' }), '/games/gam_1'],
      [
        notice({ type: 'scheduleNeedsAttention', leagueId: 'lea_a' }),
        '/groups/league/lea_a/scheduler'
      ],
      [
        notice({ type: 'schedulePublished', divisionId: 'sea_a' }),
        '/groups/division/sea_a'
      ],
      [
        notice({ type: 'schedulePublished', teamId: 'tem_a' }),
        '/groups/team/tem_a'
      ]
    ] as const) {
      signedIn()
      const viewed: string[] = []
      proto.notifications = async () => ({
        items: [item],
        hasPending: true,
        nextCursor: null
      })
      proto.viewNotification = async id => {
        viewed.push(id)
      }
      await open('/notifications')
      await press(item.title)
      await settle(200)
      expect(window.location.pathname, item.type).equals(path)
      expect(viewed).deep.equals(['aud_1'])
      await act(async () => {
        root?.unmount()
      })
      host?.remove()
      root = undefined
    }
  })
})
