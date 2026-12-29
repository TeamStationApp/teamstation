import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { AppState } from 'react-native'

import {
  asSessionUser,
  type SessionUser,
  TeamStationClient
} from '../common/api'
import { HttpError } from '../common/errors'
import { makeId } from '../common/ids'
import { COALESCE_MS } from '../common/screenScope'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import { fill, mount, press, settle, unmount } from '../test/gameFormDom'
import { App } from './App'
import { setApprovalHoldForTests } from './chat/deviceApprovals'
import { routePath } from './navigation/routes'
import { showRoute } from './navigation/useAddressBar'
import { RELEASE_TIMEOUT_MS } from './platform/pushState'
import type { StoredUser } from './platform/storedUser'
import {
  type DocumentStore,
  NO_PLAYERS_MADE,
  type StoredDocument
} from './sync/cacheStore'
import { HOME_DIVISIONS, HOME_LISTS } from './sync/documentKeys'

const ICHIRO: StoredUser = {
  id: userIdOfGumbo(51),
  displayName: 'Ichiro S',
  isAdmin: true
}

/** The phone's cache files, kept in memory, one per user id. */
function memoryCaches(): {
  open: (userId: string) => Promise<DocumentStore>
  opened: string[]
  destroyed: string[]
  files: Map<string, Map<string, StoredDocument>>
} {
  const files = new Map<string, Map<string, StoredDocument>>()
  const opened: string[] = []
  const destroyed: string[] = []
  return {
    files,
    opened,
    destroyed,
    open: async userId => {
      opened.push(userId)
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
            ...(held?.pending === true
              ? held
              : { ...document, pending: false }),
            serverDigest: document.serverDigest,
            serverBody: document.body
          }
          file.set(key, stored)
          return stored
        },
        close: async () => undefined,
        destroy: async () => {
          destroyed.push(userId)
          files.delete(userId)
        }
      }
    }
  }
}

describe('the phone session with no signal', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  let originals: PropertyDescriptorMap
  const originalSocket = globalThis.WebSocket
  const originalFetch = globalThis.fetch
  const originalListen = AppState.addEventListener.bind(AppState)
  let sockets: ReturnType<typeof fakeSockets>
  let answer: () => Promise<SessionUser | null>
  let fetched: string[]
  let foreground: Array<(state: string) => void>
  let refuseReads = false
  let netDown = false

  beforeEach(() => {
    // The bell's notice reads this device's approvals too; these tests are
    // about the session, not the web's two-second hold before that read.
    setApprovalHoldForTests(0)
    const api = TeamStationClient.prototype
    originals = Object.getOwnPropertyDescriptors(api)
    sockets = fakeSockets()
    fetched = []
    foreground = []
    globalThis.WebSocket = sockets.Impl as unknown as typeof WebSocket
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: window.location
    })
    // What the prefetch reads, which goes through `request` itself.
    refuseReads = false
    netDown = false
    globalThis.fetch = async (url: unknown) => {
      fetched.push(String(url))
      if (netDown) throw new TypeError('Load failed')
      return refuseReads
        ? new Response(
            JSON.stringify({ code: 'unauthorized', message: 'Sign in again' }),
            { status: 401 }
          )
        : new Response('[]', { status: 200 })
    }
    AppState.addEventListener = ((
      type: 'change',
      listener: (state: string) => void
    ) => {
      foreground.push(listener)
      return originalListen(type, listener)
    }) as typeof AppState.addEventListener
    answer = async () => {
      throw new HttpError('offline', 'Cannot reach TeamStation.')
    }
    api.whoAmI = async () => await answer()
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
  })
  afterEach(async () => {
    await unmount()
    setApprovalHoldForTests(undefined)
    Object.defineProperties(TeamStationClient.prototype, originals)
    globalThis.WebSocket = originalSocket
    globalThis.fetch = originalFetch
    AppState.addEventListener = originalListen
    delete (globalThis as { location?: unknown }).location
  })

  it('keeps the token and opens on the stored user when whoAmI cannot leave the device', async () => {
    showRoute({ name: 'home' }, true)
    const caches = memoryCaches()
    const tokens: Array<string | undefined> = []
    const users: Array<StoredUser | undefined> = []
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        onToken={token => tokens.push(token)}
        onUser={user => users.push(user)}
        documentCache={caches.open}
      />
    )
    await settle(50)
    // Signed in as the stored user: Home holds its scope with the kept token.
    expect(sockets.latest().headers).deep.equals({
      Authorization: 'Bearer token-one'
    })
    expect(tokens, 'the token is kept').deep.equals([])
    expect(users, 'the stored user is kept').deep.equals([])
    expect(caches.opened).deep.equals([ICHIRO.id])
    expect(caches.destroyed).deep.equals([])
  })

  it('opens a link to a division from the phone’s own list with no signal, and asks once with one', async () => {
    const division = {
      id: makeId('division'),
      leagueId: makeId('league'),
      name: 'Majors',
      year: 2027,
      term: null,
      ageGroup: null,
      teams: 2,
      games: 0,
      videos: 0
    }
    // The client's own read, through the phone's store.
    TeamStationClient.prototype.divisions = originals.divisions.value
    const listed = (): number =>
      fetched.filter(url => url.endsWith('/divisions')).length
    const link = { name: 'division' as const, divisionId: division.id }
    const caches = memoryCaches()
    const app = (): React.ReactElement => (
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        documentCache={caches.open}
      />
    )
    caches.files.set(
      ICHIRO.id,
      new Map([
        [
          HOME_DIVISIONS,
          {
            body: JSON.stringify([division]),
            revision: '0',
            serverDigest: null,
            pending: false
          }
        ]
      ])
    )
    netDown = true
    showRoute(link, true)
    await mount(app())
    await settle(50)
    expect(
      window.location.pathname,
      'the address is still the division’s'
    ).equals(routePath(link))
    expect(document.body.textContent).contains('Majors')
    await unmount()

    // With a signal the list answers before the session does: asked once.
    netDown = false
    fetched = []
    globalThis.fetch = async (url: unknown) => {
      fetched.push(String(url))
      return String(url).endsWith('/divisions')
        ? new Response(JSON.stringify([division]), { status: 200 })
        : new Response('[]', { status: 200 })
    }
    answer = async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      return asSessionUser({ ...ICHIRO })
    }
    showRoute(link, true)
    await mount(app())
    await settle(80)
    expect(document.body.textContent).contains('Majors')
    expect(listed(), 'the list is asked for once').equals(1)
  })

  it('looks a division’s link up a second time at most, not again after signing out and in', async () => {
    const api = TeamStationClient.prototype
    const division = {
      id: makeId('division'),
      leagueId: makeId('league'),
      name: 'Majors',
      year: 2027,
      term: null,
      ageGroup: null,
      teams: 2,
      games: 0,
      videos: 0,
      logoUrl: null,
      leaguePictureUrl: null,
      leagueName: null,
      season: null,
      endsOn: null
    }
    // Each lookup by the link, and none of the lists other screens read.
    let looked = 0
    api.divisions = async options => {
      if (options?.offlineFirst !== true) return []
      looked++
      throw new HttpError('offline', 'Cannot reach TeamStation.')
    }
    api.signInWithPassword = async function (this: TeamStationClient) {
      this.token = 'token-two'
      return {
        token: 'token-two',
        expiresAt: '',
        user: asSessionUser({ ...ICHIRO, id: userIdOfGumbo(52) })
      }
    }
    showRoute({ name: 'division', divisionId: division.id }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        documentCache={memoryCaches().open}
      />
    )
    await settle(50)
    expect(looked, 'before the session is known, and once it is').equals(2)
    // The picture's menu, and Account in it.
    await press('Account')
    await settle(50)
    await press('Account')
    await settle(400)
    await press('Sign out')
    await settle(50)
    api.divisions = async options => {
      if (options?.offlineFirst === true) looked++
      return [division]
    }
    await press('Use a password instead')
    await fill('E-mail address', 'mookie@example.test')
    await fill('Password', 'not-a-real-password')
    await press('Sign in')
    await settle(100)
    expect(looked).equals(2)
    expect(document.body.textContent).not.contains('Majors')
  })

  it('opens a link to a division from Home’s stored rows with no signal, whether the phone has no list or an old one', async () => {
    const division = {
      id: makeId('division'),
      leagueId: makeId('league'),
      name: 'Majors',
      year: 2027,
      term: null,
      ageGroup: null,
      teams: 2,
      games: 0,
      videos: 0
    }
    TeamStationClient.prototype.divisions = originals.divisions.value
    const stored = (value: unknown): StoredDocument => ({
      body: JSON.stringify(value),
      revision: '0',
      serverDigest: null,
      pending: false
    })
    const home = stored({
      teams: [],
      divisions: [{ ...division, direct: true, source: 'member' }],
      leagues: []
    })
    const link = { name: 'division' as const, divisionId: division.id }
    netDown = true
    const none: Array<[string, StoredDocument]> = []
    const old: Array<[string, StoredDocument]> = [[HOME_DIVISIONS, stored([])]]
    for (const list of [none, old]) {
      const caches = memoryCaches()
      caches.files.set(ICHIRO.id, new Map([[HOME_LISTS, home], ...list]))
      showRoute(link, true)
      await mount(
        <App
          initialToken="token-one"
          initialUser={ICHIRO}
          documentCache={caches.open}
        />
      )
      await settle(50)
      expect(
        window.location.pathname,
        'the address is still the division’s'
      ).equals(routePath(link))
      expect(document.body.textContent).contains('Majors')
      await unmount()
    }
  })

  it('starts the phone’s offline scoring set once signed in: it asks which games to keep', async () => {
    showRoute({ name: 'home' }, true)
    const caches = memoryCaches()
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        documentCache={caches.open}
      />
    )
    await settle(50)
    expect(
      fetched.filter(url => url.includes('/me/offline-scoring')),
      'the set reads its manifest'
    ).length.greaterThan(0)
  })

  it('clears the token and the stored user when the server says nobody, and keeps their file', async () => {
    showRoute({ name: 'home' }, true)
    answer = async () => null
    const caches = memoryCaches()
    caches.files.set(ICHIRO.id, new Map())
    const tokens: Array<string | undefined> = []
    const users: Array<StoredUser | undefined> = []
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        onToken={token => tokens.push(token)}
        onUser={user => users.push(user)}
        documentCache={caches.open}
      />
    )
    await settle(50)
    expect(tokens).deep.equals([undefined])
    expect(users).deep.equals([undefined])
    // What they queued sends once they sign in again; only signing out
    // deletes it.
    expect(caches.destroyed).deep.equals([])
    expect(sockets.sockets, 'nobody is signed in').length(0)
  })

  it('leaves the web signed out when whoAmI cannot reach the server', async () => {
    showRoute({ name: 'home' }, true)
    const caches = memoryCaches()
    await mount(<App documentCache={caches.open} />)
    await settle(50)
    expect(sockets.sockets).length(0)
    expect(caches.opened).deep.equals([])
  })

  it('keeps who answered, opens their file, reads nothing ahead after Home or on foreground, and deletes it on sign-out', async () => {
    showRoute({ name: 'account' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: false
      })
    const caches = memoryCaches()
    const users: Array<StoredUser | undefined> = []
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        onUser={user => users.push(user)}
        documentCache={caches.open}
      />
    )
    await settle(50)
    expect(users).deep.equals([{ ...ICHIRO, isAdmin: false }])
    expect(caches.opened).deep.equals([ICHIRO.id])

    const before = fetched.length
    await act(async () => {
      for (const listener of foreground) listener('active')
    })
    await settle(50)
    expect(
      fetched.slice(before).filter(url => url.includes('lookbackHours')),
      'nothing read ahead'
    ).deep.equals([])

    await press('Sign out')
    await settle(50)
    expect(caches.destroyed).deep.equals([ICHIRO.id])
    expect(users.at(-1)).equals(undefined)
  })
  it('deletes the push registration on sign-out, and unsubscribes even when the server cannot be told', async () => {
    showRoute({ name: 'account' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: false
      })
    const api = TeamStationClient.prototype
    const trace: string[] = []
    api.webPushKey = async () => Buffer.alloc(65, 4).toString('base64url')
    api.registerPush = async () => 'psh_phone'
    api.unregisterPush = async function (this: TeamStationClient, id) {
      trace.push(`delete ${id} with ${this.token ?? 'no token'}`)
      throw new HttpError('offline', 'Cannot reach TeamStation.')
    }
    api.signOut = async function (this: TeamStationClient) {
      trace.push('logout')
      throw new HttpError('offline', 'Cannot reach TeamStation.')
    }
    // A browser allowed to notify, with its subscription.
    const subscription = {
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint: 'https://push.example.test/1' }),
      unsubscribe: async () => {
        trace.push('unsubscribe')
        return true
      }
    }
    const pushManager = {
      getSubscription: async () => subscription,
      subscribe: async () => subscription
    }
    Object.assign(globalThis, {
      Notification: {
        permission: 'granted',
        requestPermission: async () => 'granted'
      }
    })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: async () => ({}),
        ready: Promise.resolve({ pushManager }),
        getRegistration: async () => ({
          getNotifications: async () => [],
          pushManager
        })
      }
    })
    try {
      await mount(
        <App
          initialToken="token-one"
          initialUser={ICHIRO}
          documentCache={memoryCaches().open}
        />
      )
      await settle(50)
      await press('Sign out')
      await settle(50)
      // The delete goes first, with the session; the logout after it. Both
      // fail, and the browser has let go of its subscription all the same.
      expect(trace).deep.equals([
        'delete psh_phone with token-one',
        'unsubscribe',
        'logout'
      ])
    } finally {
      Reflect.deleteProperty(globalThis, 'Notification')
      Reflect.deleteProperty(navigator, 'serviceWorker')
    }
  })

  it('takes the session cookie out of the phone’s jar before the logout, so a logout that never lands leaves nothing to sign in on', async () => {
    showRoute({ name: 'account' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: false
      })
    const api = TeamStationClient.prototype
    const trace: string[] = []
    // The jar the API's sign-in left its cookie in, and the kept token.
    const jar = new Set(['ts_session'])
    let kept: string | undefined = 'token-one'
    api.signOut = async function (this: TeamStationClient) {
      trace.push(`logout with ${this.token ?? 'no token'}`)
      // No signal: never answers, so no `Max-Age=0` comes back.
      await new Promise<void>(() => {})
    }
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        documentCache={memoryCaches().open}
        onToken={token => {
          kept = token
        }}
        forgetSessionCookie={async () => {
          trace.push('cookie forgotten')
          jar.delete('ts_session')
        }}
      />
    )
    await settle(50)
    await press('Sign out')
    await settle(50)
    expect(trace).deep.equals(['cookie forgotten', 'logout with token-one'])
    // What a cold launch would sign in on: neither.
    expect(jar.size).equals(0)
    expect(kept).equals(undefined)
    expect(document.body.textContent).includes('Use a password instead')
  })

  it('signs out when the jar will not let go, and when there is no jar', async () => {
    for (const forget of [
      async () => {
        throw new Error('no cookie jar')
      },
      undefined
    ]) {
      showRoute({ name: 'account' }, true)
      answer = async () =>
        asSessionUser({
          id: ICHIRO.id,
          displayName: ICHIRO.displayName,
          isAdmin: false
        })
      const trace: string[] = []
      TeamStationClient.prototype.signOut = async function (
        this: TeamStationClient
      ) {
        trace.push(`logout with ${this.token ?? 'no token'}`)
        this.token = undefined
      }
      await mount(
        <App
          initialToken="token-one"
          initialUser={ICHIRO}
          documentCache={memoryCaches().open}
          {...(forget == null ? {} : { forgetSessionCookie: forget })}
        />
      )
      await settle(50)
      await press('Sign out')
      await settle(50)
      expect(trace).deep.equals(['logout with token-one'])
      await unmount()
    }
  })

  it('takes the session cookie out of the jar before an account switch’s logout', async () => {
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: false
      })
    const trace: string[] = []
    TeamStationClient.prototype.signOut = async function (
      this: TeamStationClient
    ) {
      trace.push(`logout with ${this.token ?? 'no token'}`)
      throw new HttpError('offline', 'Cannot reach TeamStation.')
    }
    const fetchBefore = globalThis.fetch
    globalThis.fetch = async (url, init) =>
      (typeof url === 'string'
        ? url
        : url instanceof URL
          ? url.href
          : url.url
      ).endsWith('/oauth/approve/switch-approval/details')
        ? new Response(
            JSON.stringify({ clientName: 'Fixture app', scopes: ['openid'] }),
            { status: 200 }
          )
        : await fetchBefore(url, init)
    showRoute({ name: 'oauthApprove', uid: 'switch-approval' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        documentCache={memoryCaches().open}
        onToken={token => {
          if (token == null) trace.push('token dropped')
        }}
        forgetSessionCookie={async () => {
          trace.push('cookie forgotten')
        }}
      />
    )
    await settle(100)
    await press('Use a different account')
    await settle(100)
    expect(trace).deep.equals([
      'cookie forgotten',
      'logout with token-one',
      'token dropped'
    ])
    expect(document.querySelector('[aria-label="E-mail address"]')).not.equals(
      null
    )
  })

  /**
   * A browser allowed to notify, with its subscription, whose unsubscribing
   * is in `trace` (and which never answers when `hangs`), for `body`'s
   * length.
   */
  async function inBrowserAllowed(
    trace: string[],
    body: () => Promise<void>,
    hangs = false
  ): Promise<void> {
    const subscription = {
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint: 'https://push.example.test/1' }),
      unsubscribe: async () => {
        trace.push('unsubscribe')
        if (hangs) await new Promise<void>(() => {})
        return true
      }
    }
    const pushManager = {
      getSubscription: async () => subscription,
      subscribe: async () => subscription
    }
    Object.assign(globalThis, {
      Notification: {
        permission: 'granted',
        requestPermission: async () => 'granted'
      }
    })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: async () => ({}),
        ready: Promise.resolve({ pushManager }),
        getRegistration: async () => ({
          getNotifications: async () => [],
          pushManager
        })
      }
    })
    try {
      await body()
    } finally {
      Reflect.deleteProperty(globalThis, 'Notification')
      Reflect.deleteProperty(navigator, 'serviceWorker')
    }
  }

  it('signs out a few seconds after a delete that never answers, having let go at once', async function () {
    this.timeout(10_000)
    showRoute({ name: 'account' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: false
      })
    const api = TeamStationClient.prototype
    const trace: string[] = []
    api.webPushKey = async () => Buffer.alloc(65, 4).toString('base64url')
    api.registerPush = async () => 'psh_phone'
    api.unregisterPush = async function (this: TeamStationClient, id) {
      trace.push(`delete ${id}`)
      await new Promise<void>(() => {})
    }
    api.signOut = async function (this: TeamStationClient) {
      trace.push(`logout with ${this.token ?? 'no token'}`)
      this.token = undefined
    }
    await inBrowserAllowed(trace, async () => {
      await mount(
        <App
          initialToken="token-one"
          initialUser={ICHIRO}
          documentCache={memoryCaches().open}
        />
      )
      await settle(50)
      await press('Sign out')
      await settle(50)
      expect(trace).deep.equals(['delete psh_phone', 'unsubscribe'])
      await settle(RELEASE_TIMEOUT_MS)
      expect(trace).deep.equals([
        'delete psh_phone',
        'unsubscribe',
        'logout with token-one'
      ])
    })
  })

  it('signs out a few seconds after a delete and an unsubscribe that never answer, and a sign-in after still registers', async function () {
    this.timeout(10_000)
    showRoute({ name: 'account' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: false
      })
    const api = TeamStationClient.prototype
    const trace: string[] = []
    api.webPushKey = async () => Buffer.alloc(65, 4).toString('base64url')
    api.registerPush = async function (this: TeamStationClient) {
      trace.push(`register with ${this.token ?? 'no token'}`)
      return 'psh_phone'
    }
    api.unregisterPush = async function (this: TeamStationClient, id) {
      trace.push(`delete ${id}`)
      await new Promise<void>(() => {})
    }
    api.signOut = async function (this: TeamStationClient) {
      trace.push(`logout with ${this.token ?? 'no token'}`)
      this.token = undefined
    }
    api.signInWithPassword = async function (this: TeamStationClient) {
      this.token = 'token-two'
      return {
        token: 'token-two',
        expiresAt: '',
        user: asSessionUser({
          id: userIdOfGumbo(52),
          displayName: 'Mookie B',
          isAdmin: false
        })
      }
    }
    await inBrowserAllowed(
      trace,
      async () => {
        await mount(
          <App
            initialToken="token-one"
            initialUser={ICHIRO}
            documentCache={memoryCaches().open}
          />
        )
        await settle(50)
        await press('Sign out')
        await settle(50)
        expect(trace).deep.equals([
          'register with token-one',
          'delete psh_phone',
          'unsubscribe'
        ])
        await settle(RELEASE_TIMEOUT_MS)
        expect(trace).deep.equals([
          'register with token-one',
          'delete psh_phone',
          'unsubscribe',
          'logout with token-one'
        ])
        await press('Use a password instead')
        await fill('E-mail address', 'mookie@example.test')
        await fill('Password', 'not-a-real-password')
        await press('Sign in')
        await settle(100)
        expect(trace.at(-1)).equals('register with token-two')
      },
      true
    )
  })

  it('never signs out a session begun while the last sign-out’s delete was still out', async function () {
    showRoute({ name: 'account' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: false
      })
    const api = TeamStationClient.prototype
    const trace: string[] = []
    let answerDelete: (() => void) | undefined
    api.webPushKey = async () => Buffer.alloc(65, 4).toString('base64url')
    api.registerPush = async function (this: TeamStationClient) {
      trace.push(`register with ${this.token ?? 'no token'}`)
      return 'psh_phone'
    }
    api.unregisterPush = async function (this: TeamStationClient, id) {
      trace.push(`delete ${id} with ${this.token ?? 'no token'}`)
      await new Promise<void>(resolve => {
        answerDelete = resolve
      })
    }
    api.signOut = async function (this: TeamStationClient) {
      trace.push(`logout with ${this.token ?? 'no token'}`)
      this.token = undefined
    }
    api.signInWithPassword = async function (this: TeamStationClient) {
      this.token = 'token-two'
      return {
        token: 'token-two',
        expiresAt: '',
        user: asSessionUser({
          id: userIdOfGumbo(52),
          displayName: 'Mookie B',
          isAdmin: false
        })
      }
    }
    await inBrowserAllowed(trace, async () => {
      await mount(
        <App
          initialToken="token-one"
          initialUser={ICHIRO}
          documentCache={memoryCaches().open}
        />
      )
      await settle(50)
      await press('Sign out')
      await settle(50)
      await press('Use a password instead')
      await fill('E-mail address', 'mookie@example.test')
      await fill('Password', 'not-a-real-password')
      await press('Sign in')
      await settle(100)
      // The old delete answers only now, long after the new sign-in.
      answerDelete?.()
      await settle(50)
      expect(trace).deep.equals([
        'register with token-one',
        'delete psh_phone with token-one',
        'unsubscribe',
        'register with token-two'
      ])
    })
  })

  for (const [code, why] of [
    ['internal', 'a 502 while the server restarts'],
    ['unavailable', 'a 503'],
    ['rateLimited', 'a 429']
  ] as const)
    it(`keeps the session and the queued file on ${why} at launch`, async () => {
      showRoute({ name: 'home' }, true)
      answer = async () => {
        throw new HttpError(code, 'The server is busy')
      }
      const caches = memoryCaches()
      caches.files.set(ICHIRO.id, new Map())
      const tokens: Array<string | undefined> = []
      const users: Array<StoredUser | undefined> = []
      await mount(
        <App
          initialToken="token-one"
          initialUser={ICHIRO}
          onToken={token => tokens.push(token)}
          onUser={user => users.push(user)}
          documentCache={caches.open}
        />
      )
      await settle(50)
      expect(tokens, 'the token is kept').deep.equals([])
      expect(users, 'the stored user is kept').deep.equals([])
      expect(caches.opened).deep.equals([ICHIRO.id])
      expect(caches.destroyed, 'nothing queued is lost').deep.equals([])
      expect(sockets.latest().headers).deep.equals({
        Authorization: 'Bearer token-one'
      })
    })

  it('asks again once the server answers, and keeps who it says', async () => {
    showRoute({ name: 'home' }, true)
    const caches = memoryCaches()
    const users: Array<StoredUser | undefined> = []
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        onUser={user => users.push(user)}
        documentCache={caches.open}
      />
    )
    await settle(50)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: 'Ichiro Suzuki',
        isAdmin: false
      })
    // The socket connecting again asks once more.
    await act(async () => {
      sockets.latest().open()
    })
    await settle(50)
    expect(users).deep.equals([
      {
        id: ICHIRO.id,
        displayName: 'Ichiro Suzuki',
        isAdmin: false
      }
    ])
    // Settled: nothing asks again, the foreground least of all.
    let asked = 0
    answer = async () => {
      asked++
      return null
    }
    await act(async () => {
      for (const listener of foreground) listener('active')
    })
    await act(async () => {
      sockets.latest().drop(1006)
    })
    await settle(50)
    expect(asked).equals(0)
  })

  it('sends a restored session refused once the server answers to sign in, keeping its file', async () => {
    showRoute({ name: 'home' }, true)
    const caches = memoryCaches()
    const tokens: Array<string | undefined> = []
    const users: Array<StoredUser | undefined> = []
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        onToken={token => tokens.push(token)}
        onUser={user => users.push(user)}
        documentCache={caches.open}
      />
    )
    await settle(50)
    answer = async () => null
    await act(async () => {
      sockets.latest().open()
    })
    await settle(50)
    expect(tokens).deep.equals([undefined])
    expect(users).deep.equals([undefined])
    expect(caches.destroyed, 'the queue waits for the same person').deep.equals(
      []
    )
    expect(document.querySelector('[aria-label="E-mail address"]')).not.equals(
      null
    )
  })

  it('sends a session the server refuses mid-use to sign in, keeping its file', async () => {
    showRoute({ name: 'home' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: true
      })
    const caches = memoryCaches()
    const tokens: Array<string | undefined> = []
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        onToken={token => tokens.push(token)}
        documentCache={caches.open}
      />
    )
    await settle(50)
    expect(tokens).deep.equals([])
    // The next read, the bell's on its notice, is answered 401.
    refuseReads = true
    const socket = sockets.latest()
    await act(async () => {
      socket.open()
    })
    const bell = socket
      .messages()
      .find(
        (frame): frame is { id: string } =>
          (frame as { topic?: string }).topic === 'badge'
      )!
    await act(async () => {
      socket.receive({ type: 'subscribed', topic: 'badge', id: bell.id })
      socket.receive({ type: 'userChanged', topic: 'badge' })
    })
    await settle(50)
    expect(tokens).deep.equals([undefined])
    expect(caches.destroyed).deep.equals([])
    expect(document.querySelector('[aria-label="E-mail address"]')).not.equals(
      null
    )
  })
  it('reads nothing ahead after Home, on Home’s notices, or when the server answers after no signal', async () => {
    showRoute({ name: 'home' }, true)
    answer = async () =>
      asSessionUser({
        id: ICHIRO.id,
        displayName: ICHIRO.displayName,
        isAdmin: true
      })
    let homeReads = 0
    TeamStationClient.prototype.home = async () => {
      homeReads++
      return { teams: [], divisions: [], leagues: [] }
    }
    await mount(
      <App
        initialToken="token-one"
        initialUser={ICHIRO}
        documentCache={memoryCaches().open}
      />
    )
    await settle(50)
    const ahead = (): number =>
      fetched.filter(url => url.includes('lookbackHours')).length
    const socket = sockets.latest()
    await act(async () => {
      socket.open()
    })
    const asked = socket
      .messages()
      .find(
        (frame): frame is { id: string } =>
          (frame as { scope?: string }).scope === 'home'
      )!
    await act(async () => {
      socket.receive({ type: 'subscribed', scope: 'home', id: asked.id })
    })
    await settle(50)
    const reads = homeReads
    expect(ahead(), 'nothing after Home').equals(0)
    // Somebody scores: a team's notice reads Home's lists again, and
    // nothing ahead.
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        socket.receive({ type: 'changed', scope: 'home' })
      })
      await settle(50)
    }
    await settle(COALESCE_MS)
    expect(homeReads).greaterThan(reads)
    expect(ahead()).equals(0)
    // No signal, then the server answers again: still nothing ahead.
    netDown = true
    await act(async () => {
      for (const listener of foreground) listener('active')
    })
    await settle(50)
    netDown = false
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="tab"][aria-label="Schedule"]')!
        .click()
    })
    await settle(100)
    expect(ahead()).equals(0)
  })
})
