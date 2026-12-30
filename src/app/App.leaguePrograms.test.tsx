import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asSessionUser, TeamStationClient } from '../common/api'
import { asGroupDetail } from '../common/publicGroups'
import { asSeasonDetail } from '../common/seasons'
import { userIdOfGumbo } from '../common/userId'
import { fieldExample } from '../test/assessmentExamples'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { FakeSearchServer } from '../test/fakeSearchSocket'
import { buttons, find, press, settle } from '../test/gameFormDom'
import { App, underSeason } from './App'
import { parseRoute, routePath } from './navigation/routes'
import { screenIdentity } from './navigation/screenIdentity'

const SPRING = { id: 'szn_spring', name: 'Spring 2027' }
/** A draft in setup, as its board is read. */
const winter = {
  id: 'winter',
  leagueId: 'league',
  season: SPRING,
  name: 'Winter draft',
  state: 'setup',
  version: 1,
  pickOrder: 'snake',
  canAdmin: true,
  nextTeamId: null,
  teams: [],
  picks: [],
  mappings: [],
  metrics: [],
  players: [],
  editableSources: []
}
const LISTS = '?season=' + SPRING.id

describe('league assessment and draft navigation', () => {
  confirmedChatAgeHooks()
  const proto = TeamStationClient.prototype
  const originals = Object.getOwnPropertyDescriptors(proto)
  let root: Root | undefined
  let host: HTMLElement | undefined
  let originalFetch: typeof fetch | undefined
  /** Record reads that fail, by the end of their address; else they answer. */
  let refused: string[] = []
  /** The draft its address answers. */
  let board: object = winter
  /** Holds each record's read until it is let go. */
  let held: Promise<void> | undefined
  /** Whether the assessment's players have ratings. */
  let rated = true
  /** What was sent to change anything on an assessment, by its method. */
  let writes: string[] = []
  const address = (): string =>
    window.location.pathname + window.location.search
  async function open(path: string, server?: FakeSearchServer): Promise<void> {
    const example = fieldExample()
    example.assessment.season = SPRING
    if (!rated)
      for (const player of example.players)
        for (const observation of player.observations) observation.versions = {}
    proto.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(101),
        displayName: 'League admin',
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
          ...ref,
          name: 'Training league',
          locality: null,
          imageUrl: null
        },
        parents: [],
        children: [],
        competingTeams: [],
        participatingDivisions: [],
        staff: [],
        games: [],
        canManage: true
      })
    proto.seasons = async () => ({ seasons: [], more: false })
    proto.season = async id =>
      asSeasonDetail({
        ...SPRING,
        id,
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC',
        leagueId: 'league',
        divisions: [],
        league: { id: 'league', name: 'Training league', logoUrl: null },
        canManage: true,
        canOpenAssessments: true,
        canOpenDrafts: true
      })
    originalFetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const path = (
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      ).split('?')[0]
      const method = init?.method ?? 'GET'
      if (method !== 'GET' && path.includes('/assessments/'))
        writes.push(method)
      if (/\/(assessments|drafts)\/[^/]+(\/results)?$/.test(path)) {
        await held
        if (refused.some(end => path.endsWith(end)))
          return new Response(JSON.stringify({ error: 'Not found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' }
          })
      }
      const body = path.endsWith('/assessments')
        ? {
            canAdmin: true,
            season: SPRING,
            assessments: [example.assessment]
          }
        : path.endsWith('/assessments/sat')
          ? example.assessment
          : path.endsWith('/assessments/sat/results')
            ? example
            : path.endsWith('/drafts')
              ? { canAdmin: true, season: SPRING, drafts: [] }
              : path.endsWith('/drafts/winter')
                ? board
                : undefined
      return body === undefined
        ? await originalFetch!(input, init)
        : new Response(JSON.stringify(body), {
            headers: { 'Content-Type': 'application/json' }
          })
    }
    window.history.replaceState(null, '', path)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<App searchSocketFactory={server?.factory} />)
    })
    await settle(200)
  }
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    root = undefined
    refused = []
    board = winter
    held = undefined
    rated = true
    writes = []
    if (originalFetch != null) globalThis.fetch = originalFetch
    originalFetch = undefined
    window.history.replaceState(null, '', '/')
    for (const [name, descriptor] of Object.entries(originals))
      Object.defineProperty(proto, name, descriptor)
  })
  it('round trips encoded addresses and keeps the two league lists and every station screen distinct', () => {
    const prefix = '/groups/league/Spring%20League/'
    const paths = [
      'assessments' + LISTS,
      'assessments/Day%201',
      ...[
        'entry',
        'results',
        'rubric',
        'players',
        'assessors',
        'players/add',
        'players/season',
        'assessors/add'
      ].map(page => 'assessments/Day%201/' + page),
      'drafts' + LISTS,
      'drafts/Draft%201'
    ]
    const keys = paths.map(suffix => {
      const path = prefix + suffix
      const [bare, query] = path.split('?')
      const route = parseRoute(bare, query)
      expect(routePath(route)).eq(path)
      if (route.name !== 'leagueAssessments' && route.name !== 'leagueDrafts')
        throw Error('Expected a league program route')
      return screenIdentity(route)
    })
    expect(new Set(keys).size).eq(paths.length)
    expect(routePath(parseRoute(prefix + 'assessments/sat/obsolete', ''))).eq(
      prefix + 'assessments/sat'
    )
    expect(
      routePath(parseRoute(prefix + 'assessments/sat/players/other', ''))
    ).eq(prefix + 'assessments/sat/players')
    expect(routePath(parseRoute(prefix + 'assessments/sat/rubric/add', ''))).eq(
      prefix + 'assessments/sat/rubric'
    )
    expect(parseRoute('/groups/team/team/assessments', '').name).not.eq(
      'leagueAssessments'
    )
  })
  it('opens a season’s assessments from its Season screen, one of them, and its results', async () => {
    await open('/seasons/szn_spring')
    await press('Player Assessments')
    await settle(250)
    expect(address()).eq('/groups/league/league/assessments' + LISTS)
    await press('Saturday tryouts')
    await settle(250)
    expect(window.location.pathname).eq('/groups/league/league/assessments/sat')
    await press('View assessment results')
    await settle(250)
    expect(window.location.pathname).eq(
      '/groups/league/league/assessments/sat/results'
    )
    expect(
      document.querySelector('[aria-label="Assessor ratings for Ted Williams"]')
    ).not.eq(null)
  })
  it('opens a season’s drafts from its Season screen, and nothing from the league', async () => {
    await open('/groups/league/league')
    expect(find('Draft')).eq(undefined)
    expect(find('Player Assessments')).eq(undefined)
    await act(async () => {
      root!.unmount()
    })
    host!.remove()
    globalThis.fetch = originalFetch!
    await open('/seasons/szn_spring')
    await press('Draft')
    await settle(250)
    expect(address()).eq('/groups/league/league/drafts' + LISTS)
    expect(document.body.textContent).contains('No drafts')
  })
  for (const page of ['assessments', 'drafts']) {
    it(`goes back from a ${page} list opened by its address to its season, then the league`, async () => {
      await open(`/groups/league/league/${page}${LISTS}`)
      expect(address()).eq(`/groups/league/league/${page}${LISTS}`)
      await press('Back')
      await settle(250)
      expect(address()).eq('/seasons/szn_spring')
      await press('Back')
      await settle(250)
      expect(window.location.pathname).eq('/groups/league/league')
    })
    it(`opens the league for a ${page} address that names no season`, async () => {
      await open(`/groups/league/league/${page}`)
      expect(window.location.pathname).eq('/groups/league/league')
      expect(document.body.textContent).contains('Training league')
    })
  }
  for (const [record, list] of [
    ['assessments/sat', 'assessments'],
    ['drafts/winter', 'drafts']
  ]) {
    it(`goes back from ${record} opened by its address to its season’s list, the season and the league`, async () => {
      await open('/groups/league/league/' + record)
      expect(window.location.pathname).eq('/groups/league/league/' + record)
      const steps = [
        `/groups/league/league/${list}${LISTS}`,
        '/seasons/szn_spring',
        '/groups/league/league'
      ]
      for (const step of steps) {
        await press('Back')
        await settle(250)
        expect(address().replace(/\?tab=.*/, '')).eq(step)
      }
    })
    it(`goes back from ${record} to the league while it is unread, and when it cannot be`, async () => {
      let letGo: () => void = () => {}
      held = new Promise(resolve => {
        letGo = resolve
      })
      await open('/groups/league/league/' + record)
      await press('Back')
      await settle(250)
      expect(window.location.pathname).eq('/groups/league/league')
      // Its answer, come late, moves nothing.
      await act(async () => {
        letGo()
      })
      await settle(250)
      expect(window.location.pathname).eq('/groups/league/league')
      await act(async () => {
        root!.unmount()
      })
      host!.remove()
      globalThis.fetch = originalFetch!
      held = undefined
      refused = ['/' + record]
      await open('/groups/league/league/' + record)
      expect(window.location.pathname).eq('/groups/league/league/' + record)
      await press('Back')
      await settle(250)
      expect(window.location.pathname).eq('/groups/league/league')
    })
  }
  for (const [page, shows, parent] of [
    ['players', 'Number unnumbered players', 'sat'],
    ['assessors', 'Ozzie Smith', 'sat'],
    ['players/add', 'Add players', 'sat/players'],
    ['players/season', 'Add players from the season', 'sat/players'],
    ['assessors/add', 'Add assessors', 'sat/assessors']
  ])
    it(`restores ${page} on reload, over its parent`, async () => {
      await open(
        '/groups/league/league/assessments/sat/' + page,
        new FakeSearchServer()
      )
      expect(window.location.pathname).eq(
        '/groups/league/league/assessments/sat/' + page
      )
      const shown = document.body.textContent
      expect(shown).contains(shows)
      // An Add page saves with Save; none of them has Done.
      if (page.endsWith('/add')) expect(shown).contains('Save')
      expect(shown?.includes('Done')).eq(false)
      await press('Back')
      await settle(250)
      expect(window.location.pathname).eq(
        '/groups/league/league/assessments/' + parent
      )
    })
  for (const [what, path, name, rows] of [
    [
      'an assessment',
      '/groups/league/league/assessments/sat/players/add',
      'Ted Williams',
      []
    ],
    [
      'a draft',
      '/groups/league/league/drafts/winter',
      'Hank Aaron',
      ['Add player manually']
    ]
  ] as const)
    it(`asks before a Back loses unsaved switches on ${what}’s Add players`, async () => {
      board = {
        ...winter,
        players: [
          {
            userId: 'usr_aaron',
            name: 'Hank Aaron',
            sources: [],
            combined: {},
            notes: []
          }
        ]
      }
      await open(path, new FakeSearchServer())
      for (const row of rows) {
        await press(row)
        await settle(400)
      }
      await act(async () => {
        document
          .querySelector<HTMLElement>(`input[aria-label="Remove ${name}"]`)!
          .click()
      })
      await settle(50)
      await press('Back')
      await settle(400)
      expect(document.body.textContent).contains('Leave without saving?')
      expect(address()).eq(path)
      await press('Keep editing')
      await settle(400)
      expect(document.body.textContent).not.contains('Leave without saving?')
      expect(address()).eq(path)
      await press('Back')
      await settle(400)
      await press('Leave')
      // The dialog goes, then the move is made.
      for (let step = 0; step < 24; step++) await settle(50)
      expect(address()).not.eq(path)
    })
  for (const choice of ['Keep editing', 'Leave'] as const)
    it(`asks alone while a Save reads what to confirm, and ${choice === 'Leave' ? 'writes nothing once left' : 'then confirms'}`, async () => {
      const path = '/groups/league/league/assessments/sat/players/add'
      const removes = 'Remove Ted Williams?'
      const question = 'Leave without saving?'
      // Leave has nothing to confirm: only the answer stands before the write.
      rated = choice !== 'Leave'
      await open(path, new FakeSearchServer())
      await act(async () => {
        document
          .querySelector<HTMLElement>(
            'input[aria-label="Remove Ted Williams"]'
          )!
          .click()
      })
      let letGo = (): void => undefined
      held = new Promise(resolve => {
        letGo = resolve
      })
      // The live Save: a disabled copy, hidden from assistive tech, is under it.
      await act(async () => {
        buttons()
          .find(
            node =>
              node.textContent === 'Save' &&
              node.closest('[aria-hidden="true"]') === null
          )!
          .click()
      })
      await press('Back')
      await settle(400)
      expect(document.body.textContent).contains(question)
      await act(async () => {
        letGo()
      })
      await settle(400)
      // iOS would drop the second of two dialogs, and neither would answer.
      expect(document.body.textContent).contains(question)
      expect(document.body.textContent).not.contains(removes)
      await press(choice)
      for (let step = 0; step < 24; step++) await settle(50)
      expect(document.body.textContent).not.contains(question)
      if (choice === 'Leave') {
        expect(address()).not.eq(path)
        expect(document.body.textContent).not.contains(removes)
      } else {
        expect(address()).eq(path)
        expect(document.body.textContent).contains(removes)
      }
      expect(writes).deep.eq([])
    })
  it('restores the assessment detail as the parent of a cold results link', async () => {
    await open('/groups/league/league/assessments/sat/results')
    expect(
      document.querySelector('[aria-label="Assessor ratings for Ted Williams"]')
    ).not.eq(null)
    await press('Back')
    await settle(250)
    expect(window.location.pathname).eq('/groups/league/league/assessments/sat')
    // The results said which season it is, so its list is beneath the detail.
    await press('Back')
    await settle(250)
    expect(address()).eq('/groups/league/league/assessments' + LISTS)
  })
  it('puts a season and its list only under a record that stands on its league', () => {
    const league = { name: 'group', kind: 'league', id: 'league' } as const
    const record = {
      name: 'leagueAssessments',
      leagueId: 'league',
      recordId: 'sat'
    } as const
    const page = { ...record, page: 'players' } as const
    const draft = {
      name: 'leagueDrafts',
      leagueId: 'league',
      recordId: 'winter'
    } as const
    const season = { name: 'season', seasonId: 'szn_spring' } as const
    const list = {
      name: 'leagueAssessments',
      leagueId: 'league',
      seasonId: 'szn_spring'
    } as const
    expect(underSeason([league, record, page], 'szn_spring')).deep.eq([
      league,
      season,
      list,
      record,
      page
    ])
    for (const stack of [
      // From Home, and from the list itself.
      [record],
      [league, season, list, record],
      // Over a draft, whose own read places its season.
      [league, draft, record],
      // Another league's page beneath, a list, and no program at all.
      [{ ...league, id: 'other' }, record],
      [league, season, list],
      [league],
      []
    ])
      expect(underSeason(stack, 'szn_spring')).eq(stack)
  })
})
