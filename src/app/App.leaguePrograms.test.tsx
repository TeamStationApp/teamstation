import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asSessionUser, TeamStationClient } from '../common/api'
import { asGroupDetail } from '../common/publicGroups'
import { userIdOfGumbo } from '../common/userId'
import { fieldExample } from '../test/assessmentExamples'
import { clickPill, confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { FakeSearchServer } from '../test/fakeSearchSocket'
import { press, settle } from '../test/gameFormDom'
import { App } from './App'
import { parseRoute, routePath } from './navigation/routes'
import { screenIdentity } from './navigation/screenIdentity'

describe('league assessment and draft navigation', () => {
  confirmedChatAgeHooks()
  const proto = TeamStationClient.prototype
  const originals = Object.getOwnPropertyDescriptors(proto)
  let root: Root | undefined
  let host: HTMLElement | undefined
  let originalFetch: typeof fetch | undefined
  async function open(path: string, server?: FakeSearchServer): Promise<void> {
    const example = fieldExample()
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
      const body = path.endsWith('/assessments')
        ? { canAdmin: true, assessments: [example.assessment] }
        : path.endsWith('/assessments/sat')
          ? example.assessment
          : path.endsWith('/assessments/sat/results')
            ? example
            : path.endsWith('/drafts')
              ? { canAdmin: true, drafts: [] }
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
    if (originalFetch != null) globalThis.fetch = originalFetch
    originalFetch = undefined
    window.history.replaceState(null, '', '/')
    for (const [name, descriptor] of Object.entries(originals))
      Object.defineProperty(proto, name, descriptor)
  })
  it('round trips encoded addresses and keeps the two league lists and every station screen distinct', () => {
    const prefix = '/groups/league/Spring%20League/'
    const paths = [
      'assessments',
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
      'drafts',
      'drafts/Draft%201'
    ]
    const keys = paths.map(suffix => {
      const path = prefix + suffix
      const route = parseRoute(path, '')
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
  it('opens a league assessment from the Divisions tab and navigates into its results', async () => {
    await open('/groups/league/league')
    await act(async () => {
      clickPill('Divisions')
    })
    await settle(250)
    await press('Player Assessments')
    await settle(250)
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
  it('opens the independent draft list from the league', async () => {
    await open('/groups/league/league')
    await act(async () => {
      clickPill('Divisions')
    })
    await settle(250)
    await press('Draft')
    await settle(250)
    expect(window.location.pathname).eq('/groups/league/league/drafts')
    expect(document.body.textContent).contains('No drafts')
  })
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
  it('restores the assessment detail as the parent of a cold results link', async () => {
    await open('/groups/league/league/assessments/sat/results')
    expect(
      document.querySelector('[aria-label="Assessor ratings for Ted Williams"]')
    ).not.eq(null)
    await press('Back')
    await settle(250)
    expect(window.location.pathname).eq('/groups/league/league/assessments/sat')
  })
})
