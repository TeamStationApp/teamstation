import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { asSessionUser, TeamStationClient } from '../common/api'
import { GAME_SOCKET_PROTOCOL } from '../common/gameSocket'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { type FakeSocket, fakeSockets } from '../test/fakeScoreboardSocket'
import { mount, settle, unmount } from '../test/gameFormDom'
import { pageOf } from '../test/pageOf'
import { App, screenScopeOf } from './App'
import { showRoute } from './navigation/useAddressBar'
import { gameFixture } from './scoring/isUnscoredGame.test'

/** The screen-scope frames the app sent on one socket. */
function scopeFrames(socket: FakeSocket): Array<Record<string, unknown>> {
  return (socket.messages() as Array<Record<string, unknown>>).filter(
    frame => 'scope' in frame
  )
}

/** The server registers the scope the app asked for last. */
function acknowledge(socket: FakeSocket): void {
  const asked = scopeFrames(socket).filter(frame => frame.type === 'subscribe')
  const last = asked.at(-1)
  if (last == null) throw new Error('no scope was asked for')
  socket.receive({ type: 'subscribed', scope: last.scope, id: last.id })
}

describe('the scope the visible route holds', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  let originals: PropertyDescriptorMap
  const originalSocket = globalThis.WebSocket
  const originalFetch = globalThis.fetch
  const originalIndexedDB = Object.getOwnPropertyDescriptor(
    globalThis,
    'indexedDB'
  )
  let sockets: ReturnType<typeof fakeSockets>
  let reads: string[]

  beforeEach(() => {
    const api = TeamStationClient.prototype
    originals = Object.getOwnPropertyDescriptors(api)
    sockets = fakeSockets()
    reads = []
    // Exercise the approval poll with a readable, empty key store. Without
    // IndexedDB it stops early and can hide a missing background API stub.
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: new IDBFactory()
    })
    globalThis.fetch = async () => {
      throw new TypeError('fetch failed')
    }
    globalThis.WebSocket = sockets.Impl as unknown as typeof WebSocket
    // The page the socket's address is found from, as a browser has one.
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: window.location
    })
    api.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(101),
        displayName: 'Babe Ruth',
        isAdmin: false
      })
    api.myRoles = async () => ({ teams: {}, guardianOf: [] })
    api.umpireLeagues = async () => []
    // A server without Tess: the shell asks once someone is signed in.
    api.health = async () => ({
      status: 'ok',
      version: '1',
      database: 'ok',
      migrations: 1,
      dictation: false,
      dictationModels: []
    })
    api.hasNotifications = async () => false
    // The shell loads its chat list and approvals before a scope is acknowledged.
    // Keep those background requests online; a missing fetch stub otherwise
    // marks the caching client offline and bypasses the scope's wait.
    api.chatConversations = async () => []
    api.chatLinks = async () => []
    api.chatBlocks = async () => []
    api.home = async () => {
      reads.push('home')
      return { teams: [], divisions: [], leagues: [] }
    }
    api.guardedPlayers = async () => []
    api.recentGame = async () => null
    api.liveNow = async () => []
    api.gamesPage = async () => {
      reads.push('games')
      return pageOf([])
    }
    api.sponsorRows = async () => []
    api.game = async () => {
      reads.push('game')
      return { ...gameFixture, canScore: false, videos: [] }
    }
    api.highlights = async () => ({
      withheld: null,
      droppedCount: 0,
      highlights: []
    })
    api.gameScheduling = async () => {
      throw new Error('not a scheduler')
    }
  })
  afterEach(async () => {
    await unmount()
    Object.defineProperties(TeamStationClient.prototype, originals)
    globalThis.WebSocket = originalSocket
    globalThis.fetch = originalFetch
    if (originalIndexedDB == null)
      delete (globalThis as { indexedDB?: unknown }).indexedDB
    else Object.defineProperty(globalThis, 'indexedDB', originalIndexedDB)
    delete (globalThis as { location?: unknown }).location
  })

  const tab = async (label: string): Promise<void> => {
    const node = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]')
    ].find(button => button.getAttribute('aria-label') === label)
    expect(node, label).not.equals(undefined)
    await act(async () => {
      node!.click()
    })
    await settle(50)
  }

  it('holds home, then schedule, and keeps schedule on Videos, reading each after its ack', async () => {
    showRoute({ name: 'home' }, true)
    await mount(<App initialToken="token-one" />)
    const socket = sockets.latest()
    expect(socket.headers).deep.equals({ Authorization: 'Bearer token-one' })
    await act(async () => {
      socket.open()
    })
    await settle(50)
    expect(scopeFrames(socket)).deep.equals([
      {
        type: 'subscribe',
        scope: 'home',
        id: (scopeFrames(socket)[0] as { id: string }).id,
        protocol: GAME_SOCKET_PROTOCOL
      }
    ])
    expect(reads, 'Home reads nothing before the ack').deep.equals([])
    await act(async () => {
      acknowledge(socket)
    })
    await settle(50)
    expect(reads).deep.equals(['home'])

    await tab('Schedule')
    expect(scopeFrames(socket).at(-1)).deep.include({
      type: 'subscribe',
      scope: 'schedule',
      protocol: GAME_SOCKET_PROTOCOL
    })
    expect(reads).deep.equals(['home'])
    await act(async () => {
      acknowledge(socket)
    })
    await settle(50)
    expect(reads).deep.equals(['home', 'games'])

    const before = scopeFrames(socket).length
    await tab('Videos')
    // Videos lists the same games: it keeps Schedule's scope, already
    // acknowledged, and reads its list once.
    expect(scopeFrames(socket).slice(before)).deep.equals([])
    expect(reads).deep.equals(['home', 'games', 'games'])
  })

  it('holds the event for a pushed game', async () => {
    showRoute({ name: 'game', gameId: 'g1' }, true)
    await mount(<App initialToken="token-one" />)
    // Read once before anybody is known to be signed in, with no socket.
    expect(reads).includes('game')
    reads = []
    const socket = sockets.latest()
    await act(async () => {
      socket.open()
    })
    await settle(50)
    expect(
      scopeFrames(socket).map(({ type, scope, gameId, protocol }) => ({
        type,
        scope,
        gameId,
        protocol
      }))
    ).deep.equals([
      {
        type: 'subscribe',
        scope: 'event',
        gameId: 'g1',
        protocol: GAME_SOCKET_PROTOCOL
      }
    ])
    expect(reads).not.includes('game')
    await act(async () => {
      acknowledge(socket)
    })
    await settle(50)
    expect(reads).includes('game')
  })

  it('stops the scope when a REST call is refused for its session', async () => {
    const asked: string[] = []
    globalThis.fetch = (async (input: string) => {
      asked.push(input)
      // Refuse the scoped read, not unrelated shell or analytics requests.
      if (!input.endsWith('/me/home'))
        return new Response('{}', { status: 404 })
      return new Response('{"error":"unauthorized","message":"Sign in"}', {
        status: 401
      })
    }) as unknown as typeof fetch
    // Home goes to the server, and the server refuses the session. The
    // web's session is its cookie, with no token: a refusal stops the scope
    // and leaves the shell as it is. (A token's session, the phone's, ends
    // too: `sessionRefusedOnPhone` in `App.tsx`.)
    Object.defineProperty(TeamStationClient.prototype, 'home', originals.home)
    showRoute({ name: 'home' }, true)
    await mount(<App />)
    const socket = sockets.latest()
    await act(async () => {
      socket.open()
    })
    await settle(50)
    await act(async () => {
      acknowledge(socket)
    })
    await settle(50)
    expect(asked.some(url => url.endsWith('/me/home'))).equals(true)
    expect(scopeFrames(socket).at(-1)).deep.include({
      type: 'unsubscribe',
      scope: 'home'
    })
    // The shell's chat listener still owns the shared socket. Only the
    // refused screen scope stops; it must not subscribe again on a notice.
    expect(socket.readyState).equals(1)
    const stopped = scopeFrames(socket)
    await act(async () => {
      socket.receive({ type: 'changed', scope: 'home' })
    })
    await settle(1200)
    expect(scopeFrames(socket)).deep.equals(stopped)
    expect(sockets.sockets).has.lengthOf(1)
  })
})

describe('which scope a route holds', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  type Top = Parameters<typeof screenScopeOf>[1]
  it('holds home and schedule (Videos too) as tabs, an event for a game, its scoring and Coach Game, a team, a division or league, and nothing else', () => {
    expect(screenScopeOf('home', undefined, false)).deep.equals({
      scope: 'home'
    })
    expect(screenScopeOf('schedule', undefined, false)).deep.equals({
      scope: 'schedule'
    })
    expect(screenScopeOf('videos', undefined, false)).deep.equals({
      scope: 'schedule'
    })
    expect(screenScopeOf('search', undefined, false)).equals(undefined)
    const tops: Top[] = [
      { name: 'game', gameId: 'g1', title: 'Game' },
      { name: 'scoreGame', gameId: 'g1' },
      { name: 'coachGame', gameId: 'g1', teamId: 't1' }
    ]
    for (const top of tops)
      expect(screenScopeOf('videos', top, true), top?.name).deep.equals({
        scope: 'event',
        gameId: 'g1'
      })
    // DJ Game is its own screen on an iPhone, and the game's page elsewhere.
    const dj: Top = { name: 'djGame', gameId: 'g1' }
    expect(screenScopeOf('home', dj, true)).equals(undefined)
    expect(screenScopeOf('home', dj, false)).deep.equals({
      scope: 'event',
      gameId: 'g1'
    })
    expect(
      screenScopeOf('home', { name: 'scoreOptions', gameId: 'g1' }, false)
    ).equals(undefined)
    expect(screenScopeOf('home', { name: 'account' }, false)).equals(undefined)
    // A team, a division and a league hold their own.
    expect(
      screenScopeOf(
        'home',
        { name: 'team', team: { id: 't1' } } as unknown as Top,
        false
      )
    ).deep.equals({ scope: 'team', teamId: 't1' })
    expect(
      screenScopeOf('home', { name: 'group', kind: 'team', id: 't2' }, false)
    ).deep.equals({ scope: 'team', teamId: 't2' })
    expect(
      screenScopeOf('home', { name: 'group', kind: 'league', id: 'l1' }, false)
    ).deep.equals({ scope: 'group', kind: 'league', id: 'l1' })
    expect(
      screenScopeOf(
        'home',
        { name: 'division', division: { id: 's1' } } as unknown as Top,
        false
      )
    ).deep.equals({ scope: 'group', kind: 'division', id: 's1' })
  })
})
