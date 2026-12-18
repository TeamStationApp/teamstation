import { AssertionError } from 'node:assert'

import { expect } from 'chai'

import { userIdOfGumbo } from '../../../../src/common/userId'
import { isWaitTimeout } from '../../../core/masonPage'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { showsInOrder } from '../../../rigs/app-shell/homeLogic'

/**
 * Home's five-row window, on the stack's own web build with the API
 * answered by maestro-d's network mocks, as `app-shell/lists/list-screens`
 * does: five rows and More, Less again, an open section kept across a
 * reload, and no More when a list is not longer.
 */

const DESKTOP = { width: 1440, height: 900 }

const TEAM_NAMES = [
  'North',
  'East',
  'South',
  'West',
  'Harbor',
  'Island',
  'Valley'
]
const DIVISION_NAMES = [
  'Spring One',
  'Spring Two',
  'Spring Three',
  'Spring Four',
  'Spring Five',
  'Spring Six'
]
const LEAGUE_NAMES = [
  'League One',
  'League Two',
  'League Three',
  'League Four',
  'League Five',
  'League Six'
]

const USER = {
  id: userIdOfGumbo(8),
  gumboId: 8,
  displayName: 'Alex Lee',
  email: 'alex@example.test',
  isAdmin: false
}

function memberTeam(name: string, index: number): Record<string, unknown> {
  return {
    id: `tem_${index}`,
    name,
    shortName: null,
    logoPath: null,
    logoUrl: null,
    record: null,
    direct: index < 4,
    source: 'member'
  }
}

function memberDivision(name: string, index: number): Record<string, unknown> {
  return {
    id: `sea_${index}`,
    leagueId: null,
    name,
    year: 2026,
    term: null,
    ageGroup: null,
    teams: 1,
    games: 0,
    videos: 0,
    logoUrl: null,
    direct: true,
    source: 'member'
  }
}

function memberLeague(name: string, index: number): Record<string, unknown> {
  return {
    id: `lea_${index}`,
    kind: 'league',
    name,
    imageUrl: null,
    locality: null,
    direct: true,
    source: 'member'
  }
}

interface HomeBody {
  teams: Array<Record<string, unknown>>
  divisions: Array<Record<string, unknown>>
  leagues: Array<Record<string, unknown>>
}

function fullHome(): HomeBody {
  return {
    teams: TEAM_NAMES.map(memberTeam),
    divisions: DIVISION_NAMES.map(memberDivision),
    leagues: LEAGUE_NAMES.map(memberLeague)
  }
}

function fiveHome(): HomeBody {
  return {
    teams: TEAM_NAMES.slice(0, 5).map(memberTeam),
    divisions: [],
    leagues: []
  }
}

/**
 * A browser at the desktop size whose API answers come from the mocks: the
 * signed-in person, `home` as Home's lists, no roles, an empty list for any
 * other read and `{}` for any write. Home opened.
 */
async function openHome(
  ctx: HarnessContext,
  home: HomeBody
): Promise<WebSession> {
  const session = await ctx.browser(DESKTOP)
  const { m } = session
  const json = (body: unknown): Record<string, unknown> => ({
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  // A mock matches the first pattern that fits, so the routes go first.
  const routes: Array<[string, unknown]> = [
    ['*/api/v1/auth/me', USER],
    ['*/api/v1/me/home', home],
    ['*/api/v1/me/roles', { teams: {}, guardianOf: [] }]
  ]
  for (const [url, body] of routes)
    await m.mockNetwork({ url, method: 'GET', response: json(body) })
  await m.mockNetwork({ url: '*/api/*', method: 'GET', response: json([]) })
  await m.mockNetwork({ url: '*/api/*', response: json({}) })
  await m.openLink({ link: `${ctx.stack.origin}/` })
  return session
}

async function textOf(session: WebSession): Promise<string> {
  const text = await session.web.evaluate(() => document.body.textContent)
  return text ?? ''
}

async function waitForText(session: WebSession, needle: string): Promise<void> {
  try {
    await session.web.waitFor(
      (text: string) => {
        const body = document.body.textContent
        // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- Sucrase would compile `?.` to a helper the browser does not have.
        return body != null && body.includes(text)
      },
      { timeout: 15000 },
      needle
    )
  } catch (error) {
    // Only the wait running out on a page that answers is a check that failed.
    if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
    const body = await session.web.evaluate(() =>
      document.body.innerText.slice(0, 1500)
    )
    throw new AssertionError({
      message: `${needle} did not appear\n${body}`
    })
  }
}

async function waitForNoText(
  session: WebSession,
  needle: string
): Promise<void> {
  await session.web.waitFor(
    (text: string) => {
      const body = document.body.textContent
      // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- Sucrase would compile `?.` to a helper the browser does not have.
      return body == null || !body.includes(text)
    },
    { timeout: 15000 },
    needle
  )
}

/** Whether an element with this accessible name is on the page. */
async function hasLabel(session: WebSession, label: string): Promise<boolean> {
  return await session.web.evaluate(
    (name: string) => document.querySelector(`[aria-label="${name}"]`) != null,
    label
  )
}

async function press(session: WebSession, label: string): Promise<void> {
  await session.m.tapOn({ css: `[aria-label="${label}"]`, timeout: 15000 })
}

export default defineHarness({
  id: 'app-shell/lists/home-window',
  title:
    'Home shows five rows of a longer list, with More and Less, kept across a reload',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/homeListExpanded.ts',
    'src/common/homeList.ts'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['hidden-element', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'seven-teams': async ctx => {
      const session = await openHome(ctx, fullHome())
      await waitForText(session, 'Harbor')
      let text = await textOf(session)
      showsInOrder(text, TEAM_NAMES.slice(0, 5))
      expect(text).not.includes('Island')
      expect(text).not.includes('Valley')
      expect(await hasLabel(session, 'More teams')).equals(true)
      expect(await hasLabel(session, 'Less teams')).equals(false)
      await ctx.checkpoint('teams-window', {
        expect: [{ text: 'Harbor' }, { text: 'Valley', absent: true }]
      })

      await press(session, 'More teams')
      await waitForText(session, 'Valley')
      text = await textOf(session)
      showsInOrder(text, TEAM_NAMES)
      expect(await hasLabel(session, 'Less teams')).equals(true)
      await ctx.checkpoint('teams-expanded', {
        expect: [{ text: 'Valley' }]
      })

      await press(session, 'Less teams')
      await waitForNoText(session, 'Valley')
      text = await textOf(session)
      showsInOrder(text, TEAM_NAMES.slice(0, 5))
      expect(text).not.includes('Valley')

      await press(session, 'More teams')
      await session.web.waitFor(
        () => {
          const raw = window.localStorage.getItem('home.listExpanded')
          return raw != null && JSON.parse(raw).teams === true
        },
        { timeout: 15000 }
      )
      // The same page again, as a reload: what was open stays open.
      await session.m.openLink({ link: `${ctx.stack.origin}/` })
      await waitForText(session, 'Valley')
      expect(await hasLabel(session, 'Less teams')).equals(true)

      text = await textOf(session)
      showsInOrder(text, DIVISION_NAMES.slice(0, 5))
      expect(text).not.includes('Spring Six')
      await ctx.checkpoint('reload-keeps-teams-open', {
        expect: [{ text: 'Valley' }, { text: 'Spring Six', absent: true }]
      })

      await press(session, 'More divisions')
      await waitForText(session, 'Spring Six')
      text = await textOf(session)
      expect(text).includes('Valley')
      expect(await hasLabel(session, 'Less teams')).equals(true)
      showsInOrder(text, DIVISION_NAMES)

      showsInOrder(text, LEAGUE_NAMES.slice(0, 5))
      expect(text).not.includes('League Six')
      await press(session, 'More leagues')
      await waitForText(session, 'League Six')
      await ctx.checkpoint('leagues-expanded', {
        expect: [{ text: 'League Six' }]
      })
    },

    'five-teams': async ctx => {
      const session = await openHome(ctx, fiveHome())
      await waitForText(session, 'Harbor')
      const text = await textOf(session)
      showsInOrder(text, TEAM_NAMES.slice(0, 5))
      expect(text).not.includes('Island')
      expect(await hasLabel(session, 'More teams')).equals(false)
      await ctx.checkpoint('five-teams', {
        expect: [{ text: 'Harbor' }]
      })
    }
  }
})
