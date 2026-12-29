import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { asSessionUser, TeamStationClient } from '../common/api'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import { mount, press, settle, unmount } from '../test/gameFormDom'
import { App } from './App'
import { showRoute } from './navigation/useAddressBar'
import type { StoredUser } from './platform/storedUser'
import { HOME_LIST_EXPANDED_KEY } from './screens/homeListExpanded'
import {
  type DocumentStore,
  NO_PLAYERS_MADE,
  type StoredDocument
} from './sync/cacheStore'

const ALEX: StoredUser = {
  id: userIdOfGumbo(18),
  displayName: 'Alex Lee',
  isAdmin: false
}

/** The phone's cache files, kept in memory, one per user id. */
function memoryCaches(): (userId: string) => Promise<DocumentStore> {
  const files = new Map<string, Map<string, StoredDocument>>()
  return async userId => {
    const file = files.get(userId) ?? new Map<string, StoredDocument>()
    files.set(userId, file)
    return {
      read: async key => file.get(key),
      playersMade: () => NO_PLAYERS_MADE,
      atomically: async () => {
        throw new Error('This file keeps no outbox')
      },
      store: async (key, document) => {
        const held = file.get(key)
        if (held?.pending === true) return held
        const stored = { ...document, pending: false }
        file.set(key, stored)
        return stored
      },
      storeServer: async (key, document) => {
        const held = file.get(key)
        const stored = {
          ...(held?.pending === true ? held : { ...document, pending: false }),
          serverDigest: document.serverDigest,
          serverBody: document.body
        }
        file.set(key, stored)
        return stored
      },
      close: async () => undefined,
      destroy: async () => {
        files.delete(userId)
      }
    }
  }
}

function rememberOpen(): void {
  window.localStorage.setItem(
    HOME_LIST_EXPANDED_KEY,
    JSON.stringify({ teams: true, divisions: true, leagues: false })
  )
}

describe('the home list window on this device', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  let originals: PropertyDescriptorMap
  const originalSocket = globalThis.WebSocket
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    const api = TeamStationClient.prototype
    originals = Object.getOwnPropertyDescriptors(api)
    globalThis.WebSocket = fakeSockets().Impl as unknown as typeof WebSocket
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: window.location
    })
    globalThis.fetch = async (url: unknown) => {
      const path = String(url)
      if (path.endsWith('/details'))
        return Response.json({
          clientName: 'Example builds',
          scopes: ['openid'],
          csrfToken: 'proof'
        })
      if (path.endsWith('/me/home'))
        return Response.json({ teams: [], divisions: [], leagues: [] })
      return Response.json({ teams: {} })
    }
    api.whoAmI = async () =>
      asSessionUser({
        id: ALEX.id,
        displayName: ALEX.displayName,
        isAdmin: false
      })
    api.myRoles = async () => ({ teams: {}, guardianOf: [] })
    api.hasNotifications = async () => false
    api.teams = async () => []
    api.home = async () => ({ teams: [], divisions: [], leagues: [] })
    api.divisions = async () => []
    api.ownGroups = async () => []
    api.follows = async () => []
    api.guardedPlayers = async () => []
    api.recentGame = async () => null
    api.liveNow = async () => []
    api.signOut = async function (this: TeamStationClient) {
      this.token = undefined
    }
    window.localStorage.removeItem(HOME_LIST_EXPANDED_KEY)
  })

  afterEach(async () => {
    await unmount()
    Object.defineProperties(TeamStationClient.prototype, originals)
    globalThis.WebSocket = originalSocket
    globalThis.fetch = originalFetch
    delete (globalThis as { location?: unknown }).location
    window.localStorage.removeItem(HOME_LIST_EXPANDED_KEY)
  })

  it('forgets the open sections on sign-out', async () => {
    showRoute({ name: 'account' }, true)
    rememberOpen()
    await mount(
      <App
        initialToken="token-one"
        initialUser={ALEX}
        documentCache={memoryCaches()}
      />
    )
    await settle(50)
    expect(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY)).not.equals(null)
    await press('Sign out')
    await settle(50)
    expect(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY)).equals(null)
    console.log('sign-out home.listExpanded removed')
  })

  it('forgets the open sections when switching accounts', async () => {
    showRoute({ name: 'oauthApprove', uid: 'request' }, true)
    rememberOpen()
    await mount(
      <App
        initialToken="token-one"
        initialUser={ALEX}
        documentCache={memoryCaches()}
      />
    )
    await settle(50)
    expect(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY)).not.equals(null)
    await press('Use a different account')
    await settle(50)
    expect(window.location.pathname).equals('/sign-in')
    expect(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY)).equals(null)
    console.log('switch-account home.listExpanded removed')
  })

  it('opens a started assessment at its entry page and a draft from Home, and a team from the draft', async () => {
    const league = {
      id: 'lea_alta',
      kind: 'league',
      name: 'Alta League',
      imageUrl: null,
      locality: null,
      direct: true,
      source: 'member'
    }
    const home = { teams: [], divisions: [], leagues: [league] }
    TeamStationClient.prototype.home = async () =>
      home as unknown as Awaited<ReturnType<TeamStationClient['home']>>
    const answers: Record<string, unknown> = {
      '/me/home': home,
      '/leagues/lea_alta/assessments': {
        canAdmin: false,
        assessments: [{ ...assessment, assigned: true }]
      },
      '/leagues/lea_alta/assessments/sat': {
        ...assessment,
        rubric: [],
        rubricLocked: false,
        canAdmin: false,
        assigned: true,
        started: false,
        lastPlayerId: null,
        lastRatingId: null,
        players: [],
        assessors: []
      },
      '/leagues/lea_alta/drafts': {
        canAdmin: false,
        drafts: [{ ...draft, state: 'live' }]
      },
      '/leagues/lea_alta/drafts/d_live': {
        ...draft,
        state: 'live',
        canAdmin: false,
        nextTeamId: 'comets',
        teams: [
          { ...draftTeam, teamId: 'comets', name: 'Comets' },
          { ...draftTeam, teamId: 'foxes', name: 'Foxes' }
        ],
        picks: [],
        mappings: [],
        metrics: [],
        players: [],
        editableSources: []
      }
    }
    const read: string[] = []
    const fallback = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = new URL(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        'http://x'
      )
      const path = url.pathname.replace(/^.*\/api\/v1/, '')
      if (path.startsWith('/leagues/')) read.push(path + url.search)
      return path in answers
        ? Response.json(answers[path])
        : await fallback(input, init)
    }
    const sockets = fakeSockets()
    globalThis.WebSocket = sockets.Impl as unknown as typeof WebSocket
    showRoute({ name: 'home' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={ALEX}
        documentCache={memoryCaches()}
      />
    )
    await settle(100)
    // Home reads its lists once the server takes its scope.
    const socket = sockets.latest()
    await act(async () => {
      socket.open()
    })
    const asked = (socket.messages() as Array<Record<string, unknown>>).find(
      frame => frame.type === 'subscribe' && frame.scope === 'home'
    )
    expect(asked, 'the home scope').not.equals(undefined)
    await act(async () => {
      socket.receive({ type: 'subscribed', scope: 'home', id: asked!.id })
    })
    await settle(100)
    // Home's two lists, asking only for what it shows, and no detail read.
    expect(read).deep.equals([
      '/leagues/lea_alta/assessments?state=open',
      '/leagues/lea_alta/drafts?state=live&state=paused'
    ])
    await press('Run Assessment, Saturday tryouts · Spring 2026')
    await settle(100)
    expect(window.location.pathname).equals(
      '/groups/league/lea_alta/assessments/sat/entry'
    )
    await press('Back')
    await settle(100)
    await press('Run Draft, Spring draft · Spring 2026')
    await settle(100)
    expect(window.location.pathname).equals(
      '/groups/league/lea_alta/drafts/d_live'
    )
    const foxes = document.querySelector<HTMLElement>(
      '[aria-label="Open Foxes"]'
    )
    expect(foxes, 'Open Foxes').not.equals(null)
    await act(async () => {
      foxes!.click()
    })
    await settle(100)
    expect(window.location.pathname).equals('/teams/foxes')
  })
})

/** An open assessment as a league's list carries it. */
const assessment = {
  id: 'sat',
  leagueId: 'lea_alta',
  season: { id: 'szn_spring', name: 'Spring 2026' },
  name: 'Saturday tryouts',
  state: 'open',
  version: 1,
  createdAt: '2026-05-01T00:00:00.000Z',
  closedAt: null,
  closedBy: null,
  playerCount: 0,
  assessorCount: 1
}

/** A draft as a league's list carries it. */
const draft = {
  id: 'd_live',
  name: 'Spring draft',
  leagueId: 'lea_alta',
  season: { id: 'szn_spring', name: 'Spring 2026' },
  version: 1,
  pickOrder: 'snake'
}

/** A team in a draft's order, with its manager. */
const draftTeam = {
  managerId: 'usr_manager',
  managerName: 'Randy Johnson',
  allowProxy: false
}
