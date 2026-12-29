import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, before, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { asSessionUser, TeamStationClient } from '../common/api'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import { fill, find, mount, press, settle, unmount } from '../test/gameFormDom'
import legacyChatRecord from '../test/legacyChatKeyRecord.json'
import { nodeSqliteExecutor } from '../test/nodeSqliteExecutor'
import {
  onWasm,
  testSqliteExecutor,
  testSqliteReady
} from '../test/testSqliteExecutor'
import { App } from './App'
import { ensureEnrolled, holdsStore } from './chat/engine/links'
import { recordFromJson } from './chat/keyRecord'
import { keyStore } from './chat/keyStore'
import { FLOATING_BOTTOM_REM, FLOATING_HEIGHT_REM } from './components/AppNav'
import { edgeMarginRem } from './layout/margins'
import { showRoute } from './navigation/useAddressBar'
import type { StoredUser } from './platform/storedUser'
import {
  cacheFileName,
  type DocumentStore,
  openCacheStore
} from './sync/cacheStore'
import { CachingClient, OFFLINE_CREATE_MESSAGE } from './sync/cachingClient'
import { OFFLINE_BANNER } from './sync/useOffline'
import { tsBallpark } from './theme/tsBallpark'

const BETTS: StoredUser = {
  id: userIdOfGumbo(50),
  displayName: 'Mookie B',
  isAdmin: false
}

/** The entry the server makes for the player queued offline. */
const madePlayer = {
  userId: userIdOfGumbo(77),
  gumboId: 77,
  shortName: 'Jackie R',
  nameDetails: {
    firstName: 'Jackie',
    lastName: 'Robinson',
    displayName: 'Jackie Robinson'
  },
  jersey: '42',
  positions: [],
  isPlayer: true,
  role: 'member',
  section: 'player',
  staffRoles: [],
  inheritedFrom: null
}

/** A game's lineups as the server keeps them, neither side set. */
const lineupSide = (teamId: string): Record<string, unknown> => ({
  teamId,
  teamName: teamId,
  start: null,
  changes: [],
  current: null
})
const heldLineups = {
  away: lineupSide('tem_away'),
  home: lineupSide('tem_home'),
  digest: 'D0'
}

const banner = (): HTMLElement | null =>
  document.querySelector('[data-testid="offlineBanner"]')
const bannerText = (): string | undefined =>
  document.querySelector('[data-testid="offlineBannerText"]')?.textContent ??
  undefined
/** The floating capsule: the tab list over the content, not a screen's. */
const capsule = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="tablist"]')].find(
    node => node.parentElement?.dataset.chrome === 'true'
  )
const bottomOf = (node: HTMLElement): string => getComputedStyle(node).bottom

/** Reports the banner's layout, as a phone would once it is drawn. */
async function layOutBanner(height: number): Promise<void> {
  const node = banner() as unknown as {
    __reactLayoutHandler: (event: object) => void
  }
  await act(async () => {
    node.__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height } }
    })
  })
}

/** Sizes the window, as the breakpoint reads it. */
function windowWidth(width: number): () => void {
  const old = Object.getOwnPropertyDescriptor(
    document.documentElement,
    'clientWidth'
  )
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => width
  })
  window.dispatchEvent(new window.Event('resize'))
  return () => {
    if (old != null)
      Object.defineProperty(document.documentElement, 'clientWidth', old)
    else
      delete (document.documentElement as unknown as Record<string, unknown>)
        .clientWidth
    window.dispatchEvent(new window.Event('resize'))
  }
}

/** Whether some element of the page leaves `px` under its last row. */
const anyPaddedBottom = (px: number): boolean =>
  [...document.querySelectorAll<HTMLElement>('div')].some(
    node => getComputedStyle(node).paddingBottom === `${px}px`
  )

const refusal = (): string | undefined =>
  document.querySelector('[data-testid="offlineCreateMessage"]')?.textContent ??
  undefined

/** A phone page's end: the bar's top, and one card margin over it. */
const PAGE_END_REM =
  FLOATING_HEIGHT_REM + FLOATING_BOTTOM_REM + edgeMarginRem(tsBallpark, 'phone')
describe('the phone shell offline', () => {
  before(testSqliteReady)
  /**
   * The phone's file between launches: an earlier launch's queue read by the
   * next, or the file read beside the app. On SQLite WASM nothing outlives a
   * database, so these run on node only.
   */
  const PHONE_FILE_CASES = new Set([
    'says it is offline with what waits, keeps Create Team shut, and clears once the queue is sent',
    'draws the banner after the tab bar, on the inset, with the capsule on top of it',
    'keeps the banner on the bottom inset of a wide window, which has no capsule',
    'keeps what was queued through a launch the server refuses, and sends it once the same person signs in',
    'lists a player the server refused from the banner, sends him again, and takes the server’s copy',
    'keeps the line plain offline, where nothing has been refused yet',
    'keeps the file when the scoreboard socket refuses the session (4401), and goes to sign in',
    'asks before Sign Out loses what is queued: Cancel keeps it, Sign Out deletes it',
    'switches OAuth account without revoking the device or wiping its keys',
    'sends nothing of a refused person’s queue under the next person’s token, and sends it once they are back',
    'lists a game whose edits the server refused by name, and takes the server’s copy of it'
  ])
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const originalSocket = globalThis.WebSocket
  const originalFetch = globalThis.fetch
  let dir: string
  let net: {
    offline: boolean
    posts: string[]
    refuseSession?: boolean
    refusePlayers?: boolean
    /** POSTs of a game's lineups answered 403, and the game's reads. */
    refuseLineups?: boolean
    /** Each POST's path and the token it went with. */
    sentWith?: string[]
  }

  const openCache = async (
    userId: string,
    apiBaseUrl: string
  ): Promise<DocumentStore> =>
    await openCacheStore(
      testSqliteExecutor(
        join(
          dir,
          cacheFileName(
            userId,
            new URL(apiBaseUrl, 'https://app.example.test').href
          )
        )
      )
    )

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'teamstation-banner-'))
    net = { offline: false, posts: [] }
    globalThis.WebSocket = fakeSockets().Impl as unknown as typeof WebSocket
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: window.location
    })
    // Every list reads as empty, a new player is made, and with no signal
    // nothing leaves the device.
    globalThis.fetch = async (url: unknown, init?: RequestInit) => {
      if (net.offline) throw new TypeError('Load failed')
      const path = String(url)
      if (net.refuseSession === true)
        return new Response(
          JSON.stringify({ code: 'unauthorized', message: 'Sign in again' }),
          { status: 401 }
        )
      // The app's own counts go out on a timer: no edit, and only a run slow
      // enough sees them.
      if (path.endsWith('/analytics/events'))
        return new Response(null, { status: 204 })
      if (path.endsWith('/games/g1/lineups')) {
        if (init?.method === 'POST' && net.refuseLineups === true)
          return new Response(
            JSON.stringify({
              code: 'forbidden',
              message: 'Only the game’s scorers'
            }),
            { status: 403 }
          )
        net.posts.push(`GET ${path}`)
        return new Response(JSON.stringify(heldLineups), { status: 200 })
      }
      if (init?.method === 'POST' && net.refusePlayers === true)
        return new Response(
          JSON.stringify({
            code: 'forbidden',
            message: 'Only the team’s staff'
          }),
          { status: 403 }
        )
      if (init?.method === 'POST') {
        net.posts.push(path)
        net.sentWith?.push(
          `${path} ${String((init.headers as Record<string, string> | undefined)?.authorization)}`
        )
        return new Response(JSON.stringify(madePlayer), { status: 201 })
      }
      if (path.endsWith('/me/home'))
        return new Response(
          JSON.stringify({ teams: [], divisions: [], leagues: [] }),
          { status: 200 }
        )
      if (path.endsWith('/auth/me'))
        return new Response(JSON.stringify(BETTS), { status: 200 })
      return new Response('[]', { status: 200 })
    }
  })
  beforeEach(function () {
    if (onWasm() && PHONE_FILE_CASES.has(this.currentTest?.title ?? ''))
      this.skip()
  })
  afterEach(async () => {
    await unmount()
    globalThis.WebSocket = originalSocket
    globalThis.fetch = originalFetch
    delete (globalThis as { location?: unknown }).location
    rmSync(dir, { recursive: true, force: true })
  })

  /**
   * What an earlier launch left: Home's lists, read online, and one roster
   * player added with no signal, still queued.
   */
  async function earlierLaunch(): Promise<void> {
    const client = new CachingClient({
      baseUrl: '/api/v1',
      token: 'token-one',
      openCache,
      outbox: { setTimer: () => 0, clearTimer: () => undefined }
    })
    client.openFor(BETTS.id)
    await Promise.all([
      client.home(),
      client.guardedPlayers(),
      client.recentGame()
    ])
    net.offline = true
    await client.createRosterPlayer('tem_hawks', {
      firstName: 'Jackie',
      lastName: 'Robinson',
      jersey: '42',
      positions: [],
      bats: 'right',
      throws: 'right'
    })
    await client.drainOutbox()
    expect((await client.outboxSummary()).count).equals(1)
  }

  it('says it is offline with what waits, keeps Create Team shut, and clears once the queue is sent', async () => {
    await earlierLaunch()
    showRoute({ name: 'home' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={BETTS}
        documentCache={openCache}
      />
    )
    await settle(100)

    expect(banner(), 'the banner is up').not.equals(null)
    expect(bannerText()).equals(`${OFFLINE_BANNER} · 1 edit waiting`)
    expect(refusal()).equals(undefined)

    // Home is painted from the phone, and its create does not open.
    await press('Create Team')
    await settle(50)
    expect(refusal()).equals(OFFLINE_CREATE_MESSAGE)
    expect(
      document.querySelector('[aria-label="Team name"]'),
      'no form'
    ).equals(null)
    expect(find('Create Team'), 'still on Home').not.equals(undefined)
    for (const label of ['Create Division', 'Create League']) {
      await press(label)
      expect(find(label), label).not.equals(undefined)
    }
    expect(refusal()).equals(OFFLINE_CREATE_MESSAGE)

    // The server answers again: the next read succeeds, the queue goes.
    net.offline = false
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="tab"][aria-label="Schedule"]')!
        .click()
    })
    await settle(200)
    expect(net.posts).deep.equals(['/api/v1/teams/tem_hawks/roster-players'])
    expect(banner(), 'nothing to say').equals(null)
  })

  it('draws the banner after the tab bar, on the inset, with the capsule on top of it', async () => {
    await earlierLaunch()
    showRoute({ name: 'home' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={BETTS}
        documentCache={openCache}
      />
    )
    await settle(100)
    await layOutBanner(40)

    const nav = capsule()!
    const strip = banner()!
    expect(
      nav.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the banner follows the tab bar'
    ).not.equals(0)
    expect(
      strip.parentElement?.dataset.chrome,
      'chrome of its own, not in the header layer'
    ).equals('true')
    expect(
      strip.parentElement!.lastElementChild,
      'the last of the chrome'
    ).equals(strip)
    // The safe area's inset is 0 in a browser: the banner sits on it, and the
    // capsule sits on the banner.
    expect(bottomOf(strip)).equals('0px')
    expect(getComputedStyle(strip).position).equals('absolute')
    expect(bottomOf(nav)).equals('40px')
    expect(
      Number(getComputedStyle(strip).zIndex),
      'the banner receives taps above the bar'
    ).to.be.greaterThan(Number(getComputedStyle(nav).zIndex))
    // The screen's last card sits a card margin over the capsule and the banner.
    const clearance = tsBallpark.rem(PAGE_END_REM) + 40
    expect(anyPaddedBottom(clearance), `a ${clearance}px clearance`).equals(
      true
    )

    // The queue goes: no banner, and the capsule is back on its own margin.
    net.offline = false
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="tab"][aria-label="Schedule"]')!
        .click()
    })
    await settle(200)
    expect(banner()).equals(null)
    expect(bottomOf(capsule()!)).equals(
      `${tsBallpark.rem(FLOATING_BOTTOM_REM)}px`
    )
  })

  it('leaves the capsule on its own margin with nothing to say', async () => {
    showRoute({ name: 'home' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={BETTS}
        documentCache={openCache}
      />
    )
    await settle(100)
    expect(banner()).equals(null)
    expect(bottomOf(capsule()!)).equals(
      `${tsBallpark.rem(FLOATING_BOTTOM_REM)}px`
    )
    expect(anyPaddedBottom(tsBallpark.rem(PAGE_END_REM))).equals(true)
  })

  it('keeps the banner on the bottom inset of a wide window, which has no capsule', async () => {
    await earlierLaunch()
    const restore = windowWidth(1440)
    try {
      showRoute({ name: 'home' }, true)
      await mount(
        <App
          initialToken="token-one"
          initialUser={BETTS}
          documentCache={openCache}
        />
      )
      await settle(100)
      await layOutBanner(40)
      expect(bannerText()).equals(`${OFFLINE_BANNER} · 1 edit waiting`)
      expect(bottomOf(banner()!)).equals('0px')
      expect(capsule(), 'no capsule').equals(undefined)
      const clearance = tsBallpark.rem(tsBallpark.spaceLgRem) + 40
      expect(anyPaddedBottom(clearance), `a ${clearance}px clearance`).equals(
        true
      )
    } finally {
      restore()
    }
  })

  it('keeps what was queued through a launch the server refuses, and sends it once the same person signs in', async () => {
    await earlierLaunch()
    // The session ran out while the phone was away.
    net.offline = false
    net.refuseSession = true
    const signIns: string[] = []
    const prototype = TeamStationClient.prototype
    const original = Object.getOwnPropertyDescriptor(
      prototype,
      'signInWithPassword'
    )!
    prototype.signInWithPassword = async function (
      this: TeamStationClient,
      email: string
    ) {
      signIns.push(email)
      net.refuseSession = false
      this.token = 'token-two'
      return { token: 'token-two', expiresAt: '', user: asSessionUser(BETTS) }
    }
    const tokens: Array<string | undefined> = []
    try {
      showRoute({ name: 'home' }, true)
      await mount(
        <App
          initialToken="token-one"
          initialUser={BETTS}
          onToken={token => tokens.push(token)}
          documentCache={openCache}
        />
      )
      await settle(100)
      expect(tokens).deep.equals([undefined])
      expect(net.posts, 'nothing sent on a dead token').deep.equals([])
      await press('Use a password instead')
      await fill('E-mail address', 'mookie@example.test')
      await fill('Password', 'not-a-real-password')
      await press('Sign in')
      await settle(200)
      expect(signIns).deep.equals(['mookie@example.test'])
      expect(net.posts).deep.equals(['/api/v1/teams/tem_hawks/roster-players'])
    } finally {
      Object.defineProperty(prototype, 'signInWithPassword', original)
    }
  })

  /** The banner's line, a button while something is held. */
  const bannerButton = (): HTMLElement | null =>
    document.querySelector('[data-testid="offlineBannerButton"]')
  const heldRow = (kind: string, id: string): HTMLElement | null =>
    document.querySelector(`[data-testid="heldEdit-${kind}-${id}"]`)

  it('lists a player the server refused from the banner, sends him again, and takes the server’s copy', async () => {
    await earlierLaunch()
    net.offline = false
    net.refusePlayers = true
    showRoute({ name: 'home' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={BETTS}
        documentCache={openCache}
      />
    )
    await settle(150)
    expect(bannerText()).equals('1 edit not sent')
    expect(bannerButton()?.getAttribute('aria-label')).equals('Edits not sent')
    // Opening the list and cancelling it changes nothing.
    await act(async () => {
      bannerButton()!.click()
    })
    const row = heldRow('team', 'tem_hawks')
    expect(row?.textContent).includes('A team')
    expect(row?.textContent).includes(
      'A player added in this tab was not saved: Only the team’s staff'
    )
    await press('Cancel')
    expect(heldRow('team', 'tem_hawks')).equals(null)
    expect(bannerButton()).not.equals(null)
    // Sent again and refused again: still held, still listed.
    await act(async () => {
      bannerButton()!.click()
    })
    await press('Try Again, A team')
    await settle(150)
    expect(heldRow('team', 'tem_hawks')).not.equals(null)
    await press("Use Server's Copy, A team")
    await settle(150)
    expect(heldRow('team', 'tem_hawks'), 'the list closed').equals(null)
    expect(banner(), 'nothing left to say').equals(null)
  })

  it('lists a game whose edits the server refused by name, and takes the server’s copy of it', async () => {
    // An earlier launch read the game and its lineups, then saved one with
    // no signal.
    const client = new CachingClient({
      baseUrl: '/api/v1',
      token: 'token-one',
      openCache,
      outbox: { setTimer: () => 0, clearTimer: () => undefined }
    })
    client.openFor(BETTS.id)
    await client.home()
    await client.gameLineups('g1')
    net.offline = true
    await client.saveLineups('g1', {
      side: 'home',
      base: 'D0',
      players: [{ gumboId: 7, fullName: 'Player 0', jersey: '0' }],
      battingOrder: [0],
      defense: { P: 0 }
    })
    await client.drainOutbox()
    net.offline = false
    net.refuseLineups = true
    showRoute({ name: 'home' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={BETTS}
        documentCache={openCache}
      />
    )
    await settle(150)
    expect(bannerText()).equals('1 edit not sent')
    await act(async () => {
      bannerButton()!.click()
    })
    const row = heldRow('game', 'g1')
    expect(row?.textContent).includes('A game')
    expect(row?.textContent).includes('Not sent: Only the game’s scorers')
    const reads = net.posts.length
    await press("Use Server's Copy, A game")
    await settle(150)
    expect(heldRow('game', 'g1')).equals(null)
    expect(banner(), 'nothing left to say').equals(null)
    // The server's copy of the game was read again.
    expect(net.posts.slice(reads)).includes('GET /api/v1/games/g1/lineups')
  })

  it('keeps the line plain offline, where nothing has been refused yet', async () => {
    await earlierLaunch()
    net.offline = true
    showRoute({ name: 'home' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={BETTS}
        documentCache={openCache}
      />
    )
    await settle(150)
    expect(bannerText()).equals(`${OFFLINE_BANNER} · 1 edit waiting`)
    expect(bannerButton()).equals(null)
  })

  /** How many writes the person's file still holds, read beside the app. */
  function queuedOnDisk(): number | undefined {
    const file = join(dir, cacheFileName(BETTS.id, 'https://app.example.test'))
    if (!existsSync(file)) return undefined
    const reader = nodeSqliteExecutor(file)
    try {
      return (
        reader.db.prepare('SELECT count(*) AS n FROM outbox').get() as {
          n: number
        }
      ).n
    } finally {
      reader.db.close()
    }
  }

  it('keeps the file when the scoreboard socket refuses the session (4401), and goes to sign in', async () => {
    await earlierLaunch()
    const sockets = fakeSockets()
    globalThis.WebSocket = sockets.Impl as unknown as typeof WebSocket
    const tokens: Array<string | undefined> = []
    showRoute({ name: 'scoreboardOverride', gameId: 'g1' }, true)
    await mount(
      <App
        initialToken="token-one"
        initialUser={BETTS}
        onToken={token => tokens.push(token)}
        documentCache={openCache}
      />
    )
    await settle(100)
    const board = sockets.sockets.find(socket =>
      socket.url.includes('dashboard')
    )
    expect(board, 'the board’s socket').not.equals(undefined)
    await act(async () => {
      board!.drop(4401)
    })
    await settle(100)
    expect(tokens).deep.equals([undefined])
    expect(document.querySelector('[aria-label="E-mail address"]')).not.equals(
      null
    )
    expect(queuedOnDisk(), 'the queue is kept').equals(1)
  })

  it('asks before Sign Out loses what is queued: Cancel keeps it, Sign Out deletes it', async () => {
    await earlierLaunch()
    const trace: string[] = []
    const saved = JSON.stringify(legacyChatRecord)
    let held: string | undefined = saved
    const original = {
      exists: keyStore.exists,
      load: keyStore.load,
      wipe: keyStore.wipe
    }
    const originalRevoke = Object.getOwnPropertyDescriptor(
      TeamStationClient.prototype,
      'revokeChatDevice'
    )!
    keyStore.exists = async () => {
      trace.push('exists')
      return held != null
    }
    keyStore.load = async () => {
      trace.push('load')
      return held == null ? undefined : recordFromJson(held)
    }
    keyStore.wipe = async () => {
      trace.push('wipe')
      held = undefined
    }
    TeamStationClient.prototype.revokeChatDevice = async () => {
      trace.push('revoke')
      throw new Error('revoke was not expected')
    }
    try {
      showRoute({ name: 'account' }, true)
      await mount(
        <App
          initialToken="token-one"
          initialUser={BETTS}
          documentCache={openCache}
          onToken={token => {
            if (token == null) trace.push('session cleared')
          }}
        />
      )
      await settle(100)
      const startupReads = trace.slice()
      await press('Sign out')
      expect(document.body.textContent).includes(
        '1 change in this tab has not been sent and will be lost.'
      )
      await press('Cancel')
      await settle(50)
      expect(queuedOnDisk()).equals(1)
      expect(held, 'all saved chat key bytes survive cancellation').equals(
        saved
      )
      expect(
        trace,
        'cancellation leaves the approval controller’s initial key reads unchanged'
      ).deep.equals(startupReads)
      trace.length = 0
      expect(find('Sign out'), 'still signed in').not.equals(undefined)
      await press('Sign out')
      await press('Sign Out')
      await settle(100)
      expect(queuedOnDisk(), 'the file is gone').equals(undefined)
      expect(held, 'the chat key bytes stay').equals(saved)
      expect(trace).deep.equals(['session cleared'])
    } finally {
      Object.assign(keyStore, original)
      Object.defineProperty(
        TeamStationClient.prototype,
        'revokeChatDevice',
        originalRevoke
      )
    }
  })
  it('switches OAuth account without revoking the device or wiping its keys', async () => {
    await earlierLaunch()
    const trace: string[] = []
    const saved = JSON.stringify(legacyChatRecord)
    let held: string | undefined = saved
    const original = {
      exists: keyStore.exists,
      load: keyStore.load,
      wipe: keyStore.wipe
    }
    const prototype = TeamStationClient.prototype
    const originalRevoke = Object.getOwnPropertyDescriptor(
      prototype,
      'revokeChatDevice'
    )!
    const originalSignOut = Object.getOwnPropertyDescriptor(
      prototype,
      'signOut'
    )!
    keyStore.exists = async () => held != null
    keyStore.load = async () =>
      held == null ? undefined : recordFromJson(held)
    keyStore.wipe = async () => {
      trace.push('wipe')
      held = undefined
    }
    prototype.revokeChatDevice = async () => {
      trace.push('revoke')
      throw new Error('revoke was not expected')
    }
    prototype.signOut = async function (this: TeamStationClient) {
      expect(holdsStore(keyStore, BETTS.id), 'releaseChat ran first').equals(
        false
      )
      trace.push('signOut')
      this.token = undefined
    }
    // This account owns the store, so sign-out's release is what clears it.
    await ensureEnrolled({
      client: new TeamStationClient({ baseUrl: '/api/v1', token: 'token-one' }),
      store: keyStore,
      userId: BETTS.id,
      device: { name: 'test', platform: 'web' },
      existingOnly: true
    }).catch(() => undefined)
    expect(holdsStore(keyStore, BETTS.id)).equals(true)
    const fetchBefore = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      const address =
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (address.endsWith('/oauth/approve/test-approval/details')) {
        return new Response(
          JSON.stringify({ clientName: 'Fixture app', scopes: ['openid'] }),
          { status: 200 }
        )
      }
      return await fetchBefore(url, init)
    }
    try {
      showRoute({ name: 'oauthApprove', uid: 'test-approval' }, true)
      await mount(
        <App
          initialToken="token-one"
          initialUser={BETTS}
          documentCache={openCache}
          onToken={token => {
            if (token == null) trace.push('session cleared')
          }}
        />
      )
      await settle(100)
      await press('Use a different account')
      await settle(100)
      expect(trace).deep.equals(['signOut', 'session cleared'])
      expect(held).equals(saved)
      expect(
        document.querySelector('[aria-label="E-mail address"]')
      ).not.equals(null)
    } finally {
      Object.assign(keyStore, original)
      Object.defineProperty(prototype, 'revokeChatDevice', originalRevoke)
      Object.defineProperty(prototype, 'signOut', originalSignOut)
      globalThis.fetch = fetchBefore
    }
  })

  it('sends nothing of a refused person’s queue under the next person’s token, and sends it once they are back', async () => {
    await earlierLaunch()
    net.sentWith = []
    const PETE: StoredUser = {
      id: userIdOfGumbo(60),
      displayName: 'Pete A',
      isAdmin: false
    }
    let next: { user: StoredUser; token: string } = {
      user: PETE,
      token: 'token-two'
    }
    const prototype = TeamStationClient.prototype
    const original = Object.getOwnPropertyDescriptor(
      prototype,
      'signInWithPassword'
    )!
    prototype.signInWithPassword = async function (this: TeamStationClient) {
      // The sign-in's own request, which wakes the queue, then its token.
      net.refuseSession = false
      await (
        this as unknown as {
          request: (
            m: string,
            p: string,
            c: (raw: unknown) => unknown
          ) => Promise<unknown>
        }
      ).request('POST', '/auth/password', raw => raw)
      this.token = next.token
      // A drain that the sign-in's request woke, reaching the queue before
      // the shell opens the new person's file.
      await (this as unknown as CachingClient).drainOutbox()
      return {
        token: next.token,
        expiresAt: '',
        user: asSessionUser(next.user)
      }
    }
    const signIn = async (): Promise<void> => {
      await press('Use a password instead')
      await fill('E-mail address', 'someone@example.test')
      await fill('Password', 'not-a-real-password')
      await press('Sign in')
      await settle(200)
    }
    try {
      showRoute({ name: 'home' }, true)
      await mount(
        <App
          initialToken="token-one"
          initialUser={BETTS}
          documentCache={openCache}
        />
      )
      await settle(100)
      // Signal back, and the session refused: back to sign in.
      net.offline = false
      net.refuseSession = true
      await act(async () => {
        document
          .querySelector<HTMLElement>('[role="tab"][aria-label="Schedule"]')!
          .click()
      })
      await settle(150)
      expect(
        document.querySelector('[aria-label="E-mail address"]')
      ).not.equals(null)
      // Somebody else signs in on the phone.
      await signIn()
      const players = (): string[] =>
        net.sentWith!.filter(line => line.includes('/roster-players'))
      expect(players(), 'nothing of the first person’s').deep.equals([])
      // They sign out; the first person signs in again: theirs goes, once.
      await press('Account, Pete A')
      await settle()
      await press('Account')
      await press('Sign out')
      await settle(100)
      next = { user: BETTS, token: 'token-three' }
      await signIn()
      expect(players()).deep.equals([
        '/api/v1/teams/tem_hawks/roster-players Bearer token-three'
      ])
    } finally {
      Object.defineProperty(prototype, 'signInWithPassword', original)
    }
  })
})
