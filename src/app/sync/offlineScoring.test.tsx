import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, before, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import type { Lineup, RosterEntry, StoredChange } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GamePlan } from '../../common/gamePlan'
import type { GameSocketEvent } from '../../common/gameSocket'
import { EMPTY_PLAN_SAME_DAY } from '../../common/planWarnings'
import type { ScoringAction } from '../../common/scoring/actions'
import type { ScoringMutation } from '../../common/scoring/scoringMutation'
import { ScoringSession } from '../../common/scoring/session'
import {
  type GameState,
  POSITIONS,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { playForWire } from '../../common/scoring/wireRecord'
import { userIdOfGumbo } from '../../common/userId'
import {
  coachColumn,
  coachLine,
  coachLineButton,
  coachNoticePlace,
  expectColumnStands,
  expectFailed,
  layOutCoachHeader,
  shownToast
} from '../../test/coachNotices'
import { preferMotion } from '../../test/gameFormDom'
import { measureBoxes } from '../../test/measureBoxes'
import {
  fieldServer,
  memoryStorage,
  SERVER_GUMBO
} from '../../test/offlineFieldServer'
import { prepareOffline } from '../../test/offlineSetTesting'
import { scoringRoster, scoringSession } from '../../test/scoringSession'
import {
  installSteadyClock,
  onSteadyClock,
  steadily
} from '../../test/steadyClock'
import {
  sql,
  testSqliteExecutor,
  testSqliteReady
} from '../../test/testSqliteExecutor'
import {
  createModalPresence,
  type ModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { noticeCovers } from '../components/noticeCovers'
import { lstrings } from '../locales/strings'
import { TRY_AGAIN, USE_SERVER_COPY } from '../scoring/HeldGameNotice'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import type { GameChanges } from '../scoring/rosterLive'
import {
  RotateToPortrait as AppCover,
  usePhoneLandscape as useAppLandscape
} from '../scoring/RotateToPortrait.native'
import { ScoringScreen } from '../scoring/ScoringScreen'
import { memoryStore, ServerScoringSource } from '../scoring/scoringSource'
import { ServerClock } from '../scoring/serverClock'
import { CoachGameScreen } from '../screens/CoachGameScreen'
import { GameScreen } from '../screens/GameScreen'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  cacheFileName,
  type DocumentStore,
  openCacheStore,
  type SqlExecutor
} from './cacheStore'
import { CachingClient } from './cachingClient'
import {
  documentKeyOf,
  eventsKey,
  fullRosterKey,
  lineupsKey,
  OFFLINE_SET,
  rosterKey
} from './documentKeys'
import {
  NEWER_LINEUP_MESSAGE,
  type OutboxNotice,
  type OutboxSummary,
  PENDING_APPROVAL_MESSAGE,
  PLAYS_CHANGED
} from './outbox'
import {
  OFFLINE_BANNER,
  PARKED_GAME_MESSAGE,
  SERVER_COPY_PENDING,
  useOutboxNotice
} from './useOffline'

// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
let root: Root | undefined

async function click(label: string): Promise<void> {
  const nodes = document.querySelectorAll<HTMLElement>(
    `[aria-label="${label}"]`
  )
  const node = nodes.item(nodes.length - 1)
  expect(node, label).not.equals(null)
  await act(async () => {
    node.click()
  })
}

async function input(label: string, value: string): Promise<void> {
  const node = document.querySelector<HTMLInputElement>(
    `[aria-label="${label}"]`
  )
  expect(node, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(node, value)
    node!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

async function settle(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/**
 * How long `work` takes by the timers the app sets during it, in ms, and not
 * how long this machine takes to draw, which on a busy one can pass any limit.
 * A wait on a request sent before `work` began may not show in it: that
 * request's deadline is on the machine's clock, so check that it is still out.
 * A timer still due when `work` ends never fires, so what comes after must wake
 * the queue itself.
 */
async function msOfItsTimers(work: () => Promise<void>): Promise<number> {
  const restore = installSteadyClock()
  try {
    const began = Date.now()
    await work()
    return Date.now() - began
  } finally {
    restore()
  }
}

const hasLabel = (label: string): boolean =>
  document.querySelector(`[aria-label="${label}"]`) != null

/** The bar's words, without those still fading out under the new ones. */
const status = (): string | null | undefined => {
  const bar = document
    .querySelector('[data-testid="scoringNotice"]')
    ?.cloneNode(true) as Element | undefined
  for (const gone of bar?.querySelectorAll('[aria-hidden="true"]') ?? [])
    gone.remove()
  return bar?.textContent
}

interface Fiber {
  type?: { name?: string } | string | null
  memoizedProps?: unknown
  child?: Fiber | null
  sibling?: Fiber | null
  memoizedState?: { memoizedState?: unknown; next?: Fiber['memoizedState'] }
  stateNode?: { current?: Fiber }
}
function findFiber(
  fiber: Fiber | null | undefined,
  name: string
): Fiber | undefined {
  for (let node = fiber; node != null; node = node.sibling) {
    if (typeof node.type === 'function' || typeof node.type === 'object')
      if (node.type?.name === name) return node
    const inside = findFiber(node.child, name)
    if (inside != null) return inside
  }
  return undefined
}
/** The component `name` as React rendered it last under `host`. */
function rendered(host: HTMLElement, name: string): Fiber {
  const key = Object.keys(host).find(key =>
    key.startsWith('__reactContainer$')
  )!
  const fiber = (host as unknown as Record<string, Fiber>)[key]
  const found = findFiber(fiber.stateNode?.current ?? fiber, name)
  if (found == null) throw new Error(`${name} has not rendered`)
  return found
}
/** The props the screen gave `name`: the 3D field's, here. */
function panelProps(host: HTMLElement, name: string): unknown {
  return rendered(host, name).memoizedProps
}
/** Says `transcript` to the scoring screen, as dictation hands it on. */
function dictateTo(
  host: HTMLElement,
  transcript: string,
  actions: unknown[],
  roster: unknown[]
): void {
  const panel = rendered(host, 'ScoringPanel')
  for (let hook = panel.memoizedState; hook != null; hook = hook.next) {
    const ref = hook.memoizedState as
      | {
          current?: {
            onActions?: (t: string, a: unknown[], r: unknown[]) => void
          }
        }
      | undefined
    if (typeof ref?.current?.onActions === 'function') {
      ref.current.onActions(transcript, actions, roster)
      return
    }
  }
  throw new Error('Missing dictated scoring callback')
}

/** Counts the reads of default lineups, which a screen makes as it opens a game. */
function opensOf(client: CachingClient): { count: number } {
  const opens = { count: 0 }
  const read = client.defaultLineup.bind(client)
  client.defaultLineup = async (...args) => {
    opens.count++
    return await read(...args)
  }
  return opens
}

describe('scoring an upcoming game on the phone with no signal (S6)', function () {
  let dir: string
  let executors: SqlExecutor[]

  before(testSqliteReady)

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'teamstation-field-'))
    executors = []
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    HTMLCanvasElement.prototype.getContext = getContext
    // A test that opens another account has closed its file already.
    for (const executor of executors)
      try {
        await executor.close()
      } catch {
        // Closed by the client already.
      }
    rmSync(dir, { recursive: true, force: true })
  })

  /** A phone that read ahead for `g1` while it had signal. */
  async function preparedPhone(
    /** How long a request may go unanswered before the phone gives it up. */
    requestDeadlineMs?: number,
    /** Whether the game has begun: one pitch in, as its last scorer left it. */
    pitched = true
  ): Promise<{
    client: CachingClient
    net: ReturnType<typeof fieldServer>
    /** The game on the server, as its last scorer holds it. */
    first: ScoringSession
    stored: ReturnType<typeof memoryStore>
    rows: () => Promise<Array<Record<string, unknown>>>
    document: (
      key: string
    ) => Promise<{ body: unknown; pending: number } | undefined>
  }> {
    const started = memoryStore()
    const first = ScoringSession.start(
      started,
      'g1',
      scoringSession(gameFixture)
    )
    if (pitched) {
      first.apply({ type: 'pitch', call: 'B' })
      await first.flush()
    }
    const net = fieldServer(
      started.games.get('g1') ?? { plays: [], currentPlay: null }
    )
    const openCache = async (
      userId: string,
      apiBaseUrl: string
    ): Promise<DocumentStore> => {
      const executor = testSqliteExecutor(
        join(
          dir,
          cacheFileName(
            userId,
            new URL(apiBaseUrl, 'https://app.example.test').href
          )
        )
      )
      executors.push(executor)
      return await openCacheStore(executor)
    }
    const client = new CachingClient({
      baseUrl: 'http://x/api/v1',
      token: 'token-1',
      fetch: net.fetch,
      openCache,
      ...(requestDeadlineMs == null ? {} : { requestDeadlineMs }),
      outbox: { setTimer: () => 0, clearTimer: () => undefined }
    })
    client.openFor('usr_scorer')
    await prepareOffline(client)
    return {
      client,
      net,
      first,
      stored: started,
      rows: async () =>
        await sql(executors.at(-1)!, 'SELECT * FROM outbox ORDER BY seq'),
      document: async key => {
        const [row] = (await sql(
          executors.at(-1)!,
          'SELECT body, pending FROM documents WHERE key = ?',
          [key]
        )) as Array<{ body: string; pending: number }>
        return row == null
          ? undefined
          : { body: JSON.parse(row.body), pending: row.pending }
      }
    }
  }

  async function open(
    client: CachingClient,
    socket?: GameChanges,
    /** Counts the sheets on show, as the app's shell does. */
    presence?: ModalPresence,
    swapNoticeMs?: number
  ): Promise<void> {
    const source = new ServerScoringSource(
      client,
      new ServerClock(async () => await client.serverTime(), memoryStorage())
    )
    const screen = (
      <ScoringScreen
        client={client}
        gameId="g1"
        userId="usr_scorer"
        source={source}
        onExit={() => undefined}
        {...(socket == null ? {} : { socket })}
        {...(swapNoticeMs == null ? {} : { swapNoticeMs })}
      />
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          {presence == null ? (
            screen
          ) : (
            <ModalPresenceProvider presence={presence}>
              {screen}
            </ModalPresenceProvider>
          )}
        </ThemeProvider>
      )
    })
    await settle(50)
  }

  it('keeps its choice across a restart, lets an earlier build’s read-ahead go once, and holds a game opened twice until both close', async function () {
    const { client, document: stored } = await preparedPhone()
    const file = executors.at(-1)!
    // What an earlier build read ahead: every game it listed, one not chosen.
    const near = documentKeyOf('/events?when=all&lookbackHours=6')!
    const old = documentKeyOf('/games/g-old')!
    for (const [key, body] of [
      [near, JSON.stringify([{ id: 'g-old' }, { id: 'g1' }])],
      [old, JSON.stringify({ id: 'g-old' })]
    ])
      await sql(
        file,
        'INSERT OR REPLACE INTO documents (key, body, revision, pending) VALUES (?, ?, ?, 0)',
        [key, body, '0']
      )
    // The kept state as that build left it: never upgraded.
    const kept = (await stored(OFFLINE_SET))!.body as Record<string, unknown>
    await sql(file, 'UPDATE documents SET body = ? WHERE key = ?', [
      JSON.stringify({ ...kept, upgraded: false }),
      OFFLINE_SET
    ])
    const set = await prepareOffline(client)
    expect(client.offlineGames).equals(set)
    expect(await stored(old), 'the game not chosen').equals(undefined)
    expect(await stored('game.g1'), 'the chosen game').not.equals(undefined)
    expect(
      ((await stored(OFFLINE_SET))!.body as { upgraded: boolean }).upgraded
    ).equals(true)
    // Opened twice, the game is held until the second closes too.
    const first = client.holdGame('g1')
    const second = client.holdGame('g1')
    second()
    second()
    first()
    first()
    // Another account's file: the set goes with the account it was for.
    client.openFor('usr_other')
    expect(client.offlineGames, 'stopped for another account').equals(undefined)
  })

  it('opens the game, adds a named player, puts him in the lineup and records a play, all from the phone, then sends them once', async function () {
    const { client, net, rows, document: stored } = await preparedPhone()
    for (const key of [
      'game.g1',
      eventsKey('g1'),
      'lineups.g1',
      'me.roles',
      rosterKey('away'),
      fullRosterKey('away'),
      rosterKey('home'),
      'defaultLineup.away'
    ])
      expect(await stored(key), key).not.equals(undefined)

    // No signal from here on.
    net.offline = true
    const before = net.posts.length
    await open(client)
    expect(document.body.textContent).includes('Owls 0 · Hawks 0')
    expect(document.body.textContent).includes('1 balls')
    expect(status()).equals(OFFLINE_BANNER)

    // Add a named player to the batting team's roster, and into its lineup:
    // a pitch is in, so nobody is taken out; he bats at its end.
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await click('Create Player')
    await input('First Name', 'Mookie')
    await input('Last Name', 'Betts')
    await click('Create Player')
    await settle()
    await click('Lineup')
    await click('Add Mookie B to Lineup')
    await click('Save Rosters')
    await settle()
    // And one play.
    await click('Ball')
    await settle(50)
    expect(document.body.textContent).includes('2 balls')
    expect(status()).equals(OFFLINE_BANNER)
    expect(net.posts.length, 'nothing left the phone').equals(before)

    // The phone holds the player, the lineup with him in it, and the play.
    const local = (
      (await stored(fullRosterKey('away')))!.body as Array<{
        gumboId: number
        shortName: string
      }>
    ).find(entry => entry.shortName === 'Mookie B')
    expect(local, 'on the roster the phone shows').not.equals(undefined)
    expect(
      (
        (await stored(rosterKey('away')))!.body as Array<{ gumboId: number }>
      ).some(entry => entry.gumboId === local!.gumboId)
    ).equals(true)
    const events = (await stored(eventsKey('g1')))!
    expect(events.pending).equals(1)
    expect(JSON.stringify(events.body)).includes(String(local!.gumboId))
    // The phone's copy names its players, him too; what it will send names
    // nobody, and keeps their names beside it.
    expect(JSON.stringify(events.body)).includes('Mookie B')
    const queued = await rows()
    for (const row of queued.slice(1)) {
      expect(String(row.body)).not.includes('Mookie')
      expect(String(row.body)).not.includes('"fullName"')
    }
    expect(
      queued.slice(1).some(row => String(row.names).includes('Mookie B'))
    ).equals(true)
    expect(queued.map(row => row.chain)).deep.equals([
      'team:away',
      ...queued.slice(1).map(() => 'game:g1')
    ])
    expect(queued.length).greaterThan(1)
    for (const row of queued.slice(1))
      expect(JSON.parse(String(row.depends_on))).deep.equals([queued[0].id])

    // The server is back: the player is made first, and the plays name him
    // by the id the server gave him, once each.
    net.offline = false
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    expect(await rows()).deep.equals([])
    const sent = net.posts.slice(before)
    expect(sent.map(post => post.path)).deep.equals([
      '/teams/away/roster-players',
      ...sent.slice(1).map(() => '/games/g1/events')
    ])
    expect(sent.filter(post => post.path.includes('roster'))).length(1)
    // The phone keeps the whole game it is answered with: it asks for no
    // answer, so every play comes back.
    for (const post of sent.slice(1)) expect(post.query).equals('')
    for (const post of sent.slice(1)) {
      const body = JSON.stringify(post.body)
      expect(body).not.includes(String(local!.gumboId))
      expect(body).not.includes('"fullName"')
      expect(post.body).not.have.property('names')
      expect(post.body.lineupsBase).not.match(/^local-/)
    }
    // The server's game holds him, under the server's id, and the ball.
    const served = await (
      await net.fetch('http://x/api/v1/games/g1/events')
    ).text()
    expect(served).includes(String(SERVER_GUMBO))
    expect(served).not.includes(String(local!.gumboId))
    expect((await stored(eventsKey('g1')))!.pending).equals(0)
  })

  it('puts the offline line in the bottom strip, says nothing of a tap, and Saving… only while the queue goes out', async function () {
    const { client, net, rows } = await preparedPhone()
    net.offline = true
    await open(client)
    expect(status()).equals(OFFLINE_BANNER)
    const rect = (id: string): string =>
      document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.style
        .cssText
    const frame = document.querySelector<HTMLElement>(
      '[data-testid="scoringNotice"]'
    )!
    const strip = document.querySelector<HTMLElement>(
      '[data-testid="scoring-notice-strip"]'
    )!
    expect(frame.style.top).equals(strip.style.top)
    expect(frame.style.height).equals(strip.style.height)
    expect(frame.style.left).equals('0px')
    const deck = rect('scoring-deck')
    await click('Ball')
    await settle(50)
    await click('Ball')
    await settle(50)
    expect(status()).equals(OFFLINE_BANNER)
    expect(document.body.textContent).not.includes('Saving…')
    expect(
      (await rows()).filter(row => row.chain === 'game:g1').length
    ).greaterThan(0)

    // Another game's write the server refused, held on this phone.
    await sql(
      executors.at(-1)!,
      `INSERT INTO outbox (id, idempotency_key, seq, chain, method, path, body, depends_on, state, attempts, lease_until, game_id, message)
         VALUES ('other', 'other-key', 0, 'game:g2', 'POST', '/games/g2/events', '{}', '[]', 'dead', 1, NULL, 'g2', 'Refused')`
    )

    // Back online, with this game's plays answered only when let go.
    let release: () => void = () => undefined
    net.holdPlays = new Promise<void>(resolve => {
      release = resolve
    })
    net.offline = false
    // Any request that reaches the server again says so, as the phone's own
    // reads do the moment it has signal.
    client.offline = false
    client.wakeOutbox(true)
    const draining = client.drainOutbox()
    await settle(50)
    expect(status()).equals('Saving…')
    expect(rect('scoring-deck')).equals(deck)
    expect(
      document.querySelector('[data-testid="scoringSaveStatus"]')?.textContent
    ).equals('Saving…')
    release()
    await act(async () => {
      await draining
      await client.drainOutbox()
    })
    await settle(50)
    expect((await rows()).filter(row => row.chain === 'game:g1')).deep.equals(
      []
    )
    // g2's refused write is still on the phone; it keeps nothing busy here.
    expect((await rows()).some(row => row.chain === 'game:g2')).equals(true)
    expect(hasLabel('Save status')).equals(false)
    expect(rect('scoring-deck')).equals(deck)
  })

  it("says the server copy moved on over a parked game, and gives the phone's innings up for it once confirmed", async function () {
    const { client, net, rows, document: stored } = await preparedPhone()
    net.offline = true
    await open(client)
    await click('Ball')
    await settle(50)
    expect(document.body.textContent).includes('2 balls')
    // The server is back, and another device's lineup made the post stale.
    net.offline = false
    net.stale = true
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    await settle(50)
    const message = (): string | null | undefined =>
      document.querySelector('[data-testid="heldGameMessage"]')?.textContent
    expect(message()).equals(PARKED_GAME_MESSAGE)
    expect((await rows()).map(row => row.state)).deep.equals(['parked'])

    // Opening the choice, and cancelling it, changes nothing.
    await click('Unsent changes')
    expect(hasLabel(USE_SERVER_COPY)).equals(true)
    expect(
      hasLabel(TRY_AGAIN),
      'offered, though a stale lineup parks again'
    ).equals(true)
    await click('Cancel')
    // The sheet slides out first.
    for (let i = 0; i < 100 && hasLabel(USE_SERVER_COPY); i++) await settle()
    expect(hasLabel(USE_SERVER_COPY)).equals(false)
    expect(await rows()).length(1)

    await click('Unsent changes')
    await click(USE_SERVER_COPY)
    await settle(100)
    expect(await rows()).deep.equals([])
    expect((await stored(eventsKey('g1')))!.pending).equals(0)
    expect(message()).equals(undefined)
    // The server's copy: the one ball it had.
    expect(document.body.textContent).includes('1 balls')
  })

  for (const swapped of [false, true])
    it(`opens the game again when its held edits${swapped ? ', a Reset and Swap of a moment ago with them,' : ''} are given up from the banner's list while a page is over the scorer`, async function () {
      const { client, net, rows } = await preparedPhone()
      net.offline = true
      const source = new ServerScoringSource(
        client,
        new ServerClock(async () => await client.serverTime(), memoryStorage())
      )
      let cover: (covered: boolean) => void = () => undefined
      const Host = (): React.ReactElement => {
        const [covered, setCovered] = React.useState(false)
        cover = setCovered
        return (
          <ThemeProvider>
            <ScoringScreen
              client={client}
              gameId="g1"
              userId="usr_scorer"
              source={source}
              active={!covered}
              onExit={() => undefined}
            />
          </ThemeProvider>
        )
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Host />)
      })
      await settle(50)
      await click('Ball')
      await settle(50)
      expect(document.body.textContent).includes('2 balls')
      if (swapped) {
        await click('Open scoring menu')
        await click('Swap Home and Away')
        await settle()
        await click('Reset and Swap')
        await settle(100)
        expect(document.body.textContent).includes('Home and away were swapped')
      }
      net.offline = false
      net.stale = true
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(50)
      expect((await rows()).map(row => row.state)).deep.equals(
        swapped ? ['parked', 'parked'] : ['parked']
      )
      // A player's page opened from the scorer covers it, and the banner's
      // list gives the game's edits up there, not the scorer's own notice.
      await act(async () => {
        cover(true)
      })
      await act(async () => {
        expect(await client.discardGame('g1')).equals(true)
      })
      await settle(100)
      await act(async () => {
        cover(false)
      })
      await settle(100)
      expect(await rows()).deep.equals([])
      // Back on the scorer: the server's copy, the one ball it had.
      expect(document.body.textContent).includes('1 balls')
      expect(document.body.textContent).not.includes('were swapped')
    })

  it("says the server's copy has not arrived when it gave the phone's innings up with no signal", async function () {
    const { client, net } = await preparedPhone()
    net.offline = true
    await open(client)
    await click('Ball')
    await settle(50)
    net.offline = false
    net.stale = true
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    await settle(50)
    // The signal goes again just as the person gives the innings up.
    net.offline = true
    await click('Unsent changes')
    await click(USE_SERVER_COPY)
    await settle(100)
    expect(document.body.textContent).includes(SERVER_COPY_PENDING)
    expect(document.body.textContent).not.includes('2 balls')
    net.offline = false
    await click('Retry loading scoring')
    await settle(100)
    expect(document.body.textContent).includes('1 balls')
  })

  it("shows the server's message over a game whose queued write it refused", async function () {
    const { client } = await preparedPhone()
    client.outboxSummary = async () => ({
      count: 1,
      chains: { 'game:g1': 1 },
      games: { g1: { state: 'dead', message: 'That inning is closed.' } },
      teams: {}
    })
    const asked: string[] = []
    client.retryGame = async gameId => {
      asked.push(`retry ${gameId}`)
    }
    await open(client)
    expect(
      document.querySelector('[data-testid="heldGameMessage"]')?.textContent
    ).equals('Not sent: That inning is closed.')
    await click('Unsent changes')
    await click(TRY_AGAIN)
    await settle()
    expect(asked).deep.equals(['retry g1'])
    expect(hasLabel(TRY_AGAIN), 'closed').equals(false)
  })

  it('offers Coach Game the same way out of a refused game', async function () {
    const { client } = await preparedPhone()
    let held = true
    client.outboxSummary = async (): Promise<OutboxSummary> => ({
      count: held ? 1 : 0,
      chains: held ? { 'game:g1': 1 } : {},
      games: held
        ? { g1: { state: 'dead', message: 'Only the head coach.' } }
        : {},
      teams: {}
    })
    let reads = 0
    const game = client.game.bind(client)
    client.game = async gameId => {
      reads++
      return await game(gameId)
    }
    client.discardGame = async () => {
      held = false
      return true
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <GestureHandlerRootView>
            <CoachGameScreen
              client={client}
              gameId="g1"
              teamId="home"
              onExit={() => undefined}
            />
          </GestureHandlerRootView>
        </ThemeProvider>
      )
    })
    for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++) await settle(10)
    await layOutCoachHeader()
    expect(
      document.querySelector('[data-testid="heldGameMessage"]')?.textContent
    ).equals('Not sent: Only the head coach.')
    expect(coachLine()).equals('Not sent: Only the head coach.')
    const before = reads
    await click('Unsent changes')
    await click(USE_SERVER_COPY)
    await settle(100)
    expect(held).equals(false)
    expect(reads, 'the game is read again').greaterThan(before)
  })
  it('opens Coach Game from the phone and queues his lineup save until the server answers', async function () {
    const { client, net, rows, document: stored } = await preparedPhone()
    net.offline = true
    const before = net.posts.length
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <GestureHandlerRootView>
            <CoachGameScreen
              client={client}
              gameId="g1"
              teamId="home"
              onExit={() => undefined}
            />
          </GestureHandlerRootView>
        </ThemeProvider>
      )
    })
    for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++) await settle(10)
    expect(hasLabel('Save Rosters'), 'the roster screen').equals(true)
    await layOutCoachHeader()
    expect(coachLine()).equals(OFFLINE_BANNER)

    await click('Lineup')
    // A pitch is in: no removal, so he moves his leadoff man down a place.
    expect(document.querySelector('[aria-label^="Remove "]')).equals(null)
    const leadoff = document.querySelector<HTMLElement>(
      '[aria-label^="Reorder "]'
    )!
    for (const key of ['Enter', 'ArrowDown', 'Enter'])
      await act(async () => {
        leadoff.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await settle()
    await click('Save Rosters')
    await settle(50)
    expect(net.posts.length, 'nothing left the phone').equals(before)
    expect((await rows()).map(row => [row.chain, row.path])).deep.equals([
      ['game:g1', '/games/g1/lineups']
    ])
    expect((await stored(lineupsKey('g1')))!.pending).equals(1)
    expect(document.body.textContent).not.includes('could not')

    net.offline = false
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    expect(await rows()).deep.equals([])
    const sent = net.posts.slice(before)
    expect(sent.map(post => post.path)).deep.equals(['/games/g1/lineups'])
    expect(sent[0].body.base).equals('lineups-1')
    expect(sent[0].body.side).equals('home')
  })

  for (const network of ['held', 'offline'] as const)
    it(`shows lineup, defense and roster changes at once with the server ${network === 'held' ? 'holding every request' : 'out of reach'} (U38)`, async function () {
      const { client, net, rows } = await preparedPhone()
      await open(client)
      expect(document.body.textContent).includes('1 balls')
      // From here nothing the server is asked comes back.
      let release!: () => void
      if (network === 'held')
        net.hold = new Promise<void>(resolve => {
          release = resolve
        })
      else net.offline = true
      const before = net.posts.length
      await click('Open scoring menu')
      await click('Set Team Rosters')
      // The editor, at once: no spinner while the game is read behind it.
      expect(hasLabel('Refreshing game')).equals(false)
      expect(hasLabel('Save Rosters')).equals(true)
      // A roster change: a player made on the phone, listed at once.
      await click('Create Player')
      await input('First Name', 'Mookie')
      await input('Last Name', 'Betts')
      await click('Create Player')
      await settle()
      // A lineup change: he bats at the end, saved and shown at once.
      await click('Lineup')
      await click('Add Mookie B to Lineup')
      await click('Save Rosters')
      await settle()
      expect(hasLabel('Save Rosters')).equals(false)
      await click('Open scoring menu')
      await click('Set Team Rosters')
      expect(hasLabel('Refreshing game')).equals(false)
      await click('Lineup')
      expect(hasLabel('Add Mookie B to Lineup')).equals(false)
      expect(document.body.textContent).includes('Mookie B')
      // A defense change: the whole defense cleared, and the field waits
      // for a pitcher at once.
      await click('Home Team')
      await click('Defense')
      await click('Clear Defense')
      await click('Save Rosters')
      await settle()
      expect(
        document.body.textContent,
        document.body.textContent ?? ''
      ).includes('Assign a pitcher')
      expect(net.posts.length, 'nothing has landed').equals(before)
      expect((await rows()).length).greaterThan(0)
      if (network === 'held') {
        release()
        net.hold = undefined
      } else net.offline = false
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(50)
      expect(await rows()).deep.equals([])
      expect(net.posts.slice(before).map(post => post.path)[0]).equals(
        '/teams/away/roster-players'
      )
    })

  it('shows a coach’s lineup save at once while the server holds it (U40)', async function () {
    const { client, net, rows, document: stored } = await preparedPhone()
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <GestureHandlerRootView>
            <CoachGameScreen
              client={client}
              gameId="g1"
              teamId="home"
              onExit={() => undefined}
            />
          </GestureHandlerRootView>
        </ThemeProvider>
      )
    })
    for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++) await settle(10)
    let release!: () => void
    net.hold = new Promise<void>(resolve => {
      release = resolve
    })
    await click('Lineup')
    const leadoff = document.querySelector<HTMLElement>(
      '[aria-label^="Reorder "]'
    )!
    const moved = leadoff.getAttribute('aria-label')
    for (const key of ['Enter', 'ArrowDown', 'Enter'])
      await act(async () => {
        leadoff.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await settle()
    await click('Save Rosters')
    await settle(50)
    // Saved on screen: the editor clean over the new order, the save queued.
    expect(
      document
        .querySelector('[aria-label="Save Rosters"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    expect(
      document
        .querySelectorAll('[aria-label^="Reorder "]')
        .item(1)
        .getAttribute('aria-label')
    ).equals(moved)
    expect((await rows()).map(row => row.path)).deep.equals([
      '/games/g1/lineups'
    ])
    expect((await stored(lineupsKey('g1')))!.pending).equals(1)
    const body = JSON.parse(String((await rows())[0].body)) as {
      changedAt?: string
    }
    expect(Number.isNaN(Date.parse(body.changedAt ?? ''))).equals(false)
    release()
    net.hold = undefined
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    await settle(50)
    expect(await rows()).deep.equals([])
  })
  it('says on Coach Game when another device changed the lineup later, and shows theirs (newer)', async function () {
    const { client, net, rows } = await preparedPhone()
    const opens = opensOf(client)
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <GestureHandlerRootView>
            <CoachGameScreen
              client={client}
              gameId="g1"
              teamId="home"
              onExit={() => undefined}
            />
          </GestureHandlerRootView>
        </ThemeProvider>
      )
    })
    for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++) await settle(10)
    net.offline = true
    await click('Lineup')
    const leadoff = document.querySelector<HTMLElement>(
      '[aria-label^="Reorder "]'
    )!
    for (const key of ['Enter', 'ArrowDown', 'Enter'])
      await act(async () => {
        leadoff.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await settle()
    await click('Save Rosters')
    await settle(50)
    expect(document.body.textContent).not.includes(NEWER_LINEUP_MESSAGE)
    const before = opens.count
    net.offline = false
    net.newer = true
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    await settle(100)
    expect(await rows()).deep.equals([])
    expectFailed(NEWER_LINEUP_MESSAGE)
    expect(opens.count, 'the game is read again').greaterThan(before)
  })

  describe('what Coach Game says over its header, and in its toast', function () {
    this.timeout(20000)
    const NOTHING: OutboxSummary = {
      count: 0,
      chains: {},
      games: {},
      teams: {}
    }
    const REFUSED: OutboxSummary = {
      count: 1,
      chains: { 'game:g1': 1 },
      games: { g1: { state: 'dead', message: 'Only the head coach.' } },
      teams: {}
    }
    const HELD = 'Not sent: Only the head coach.'
    const SWAPPED =
      'Home and away were swapped. Tap to read the game again; unsaved changes are dropped.'

    /** Coach Game on a phone whose queue, signal and socket a test speaks for. */
    async function openCoach(offline = false): Promise<{
      client: CachingClient
      /** How many times the game was read again since it opened. */
      rereads: () => number
      queue: (summary: OutboxSummary) => Promise<void>
      offline: (value: boolean) => Promise<void>
      tell: (notice: OutboxNotice) => Promise<void>
      swap: () => Promise<void>
      conflict: () => Promise<void>
    }> {
      const { client } = await preparedPhone()
      const opens = opensOf(client)
      // The screen and what it holds each listen for themselves.
      const queued = new Set<(summary: OutboxSummary) => void>()
      const signal = new Set<(value: boolean) => void>()
      const noticed = new Set<(notice: OutboxNotice) => void>()
      const heard = new Set<(event: GameSocketEvent) => void>()
      // Known before the screen opens, whatever its own requests then say.
      if (offline)
        Object.defineProperty(client, 'offline', {
          get: () => true,
          set: () => undefined
        })
      client.outboxSummary = async () => NOTHING
      client.subscribeOutbox = listener => {
        queued.add(listener)
        return () => {
          queued.delete(listener)
        }
      }
      client.subscribeOffline = listener => {
        signal.add(listener)
        return () => {
          signal.delete(listener)
        }
      }
      client.subscribeOutboxNotices = listener => {
        noticed.add(listener)
        return () => {
          noticed.delete(listener)
        }
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GestureHandlerRootView>
              <ModalPresenceProvider presence={createModalPresence(20)}>
                <CoachGameScreen
                  client={client}
                  gameId="g1"
                  teamId="home"
                  onExit={() => undefined}
                  socket={{
                    subscribe: (_gameId, listener) => {
                      heard.add(listener)
                      return () => {
                        heard.delete(listener)
                      }
                    }
                  }}
                />
              </ModalPresenceProvider>
            </GestureHandlerRootView>
          </ThemeProvider>
        )
      })
      await opened()
      await layOutCoachHeader()
      const once = opens.count
      // After the bar has eased, and any read it asked for has answered.
      const say = async (work: () => void): Promise<void> => {
        await act(async () => {
          work()
        })
        await settle(300)
      }
      const change = async (kind: string, data: object): Promise<void> => {
        await say(() => {
          for (const listener of [...heard])
            listener({
              type: 'change',
              gameId: 'g1',
              kind,
              at: '2026-10-23T12:00:00Z',
              data
            } as unknown as GameSocketEvent)
        })
      }
      return {
        client,
        rereads: () => opens.count / once - 1,
        queue: async summary => {
          await say(() => {
            for (const listener of [...queued]) listener(summary)
          })
        },
        offline: async value => {
          await say(() => {
            for (const listener of [...signal]) listener(value)
          })
        },
        tell: async notice => {
          await say(() => {
            for (const listener of [...noticed]) listener(notice)
          })
        },
        swap: async () => {
          await change('game', {
            status: 'scheduled',
            awayScore: null,
            homeScore: null,
            homeTeamId: 'away',
            awayTeamId: 'home'
          })
        },
        conflict: async () => {
          await change('lineups', { digest: 'theirs' })
        }
      }
    }
    async function opened(): Promise<void> {
      for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++)
        await settle(10)
      expect(hasLabel('Save Rosters'), 'the roster screen').equals(true)
    }
    /** His leadoff man moved down a place: a change staged. */
    async function stage(): Promise<void> {
      await click('Lineup')
      const leadoff = document.querySelector<HTMLElement>(
        '[aria-label^="Reorder "]'
      )!
      for (const key of ['Enter', 'ArrowDown', 'Enter'])
        await act(async () => {
          leadoff.dispatchEvent(
            new window.KeyboardEvent('keydown', { key, bubbles: true })
          )
        })
      await settle(300)
    }

    it(
      'says one thing at a time, and moves nothing: held edits, then a swap, then a conflict, then no signal (U10, U11)',
      steadily(async () => {
        const restore = preferMotion(false)
        try {
          const phone = await openCoach()
          let retries = 0
          phone.client.retryGame = async () => {
            retries++
          }
          await stage()
          const column = coachColumn()
          const says = (line: string, button?: string): void => {
            expect(coachLine()).equals(line)
            expect(coachLineButton() ?? undefined).equals(button)
            expectColumnStands(column)
          }
          says('')
          await phone.offline(true)
          says(OFFLINE_BANNER)
          await phone.conflict()
          says(lstrings.scoring_roster_conflict)
          await phone.swap()
          says(SWAPPED, 'Read the game again')
          await phone.queue(REFUSED)
          says(HELD, 'Unsent changes')
          // Try Again reads nothing, and the line that waited shows.
          await click('Unsent changes')
          await click(TRY_AGAIN)
          await settle(300)
          expect(retries).equals(1)
          await phone.queue(NOTHING)
          says(SWAPPED, 'Read the game again')
          expect(phone.rereads()).equals(0)
          await click('Read the game again')
          await settle(300)
          await opened()
          expect(phone.rereads(), 'read once').equals(1)
          expect(coachLine()).equals(OFFLINE_BANNER)
          await phone.offline(false)
          expect(coachLine()).equals('')
        } finally {
          restore()
        }
      })
    )

    it(
      'keeps the held line until its sheet has gone, also past the end of the hold (U14)',
      steadily(async () => {
        const phone = await openCoach()
        await phone.queue(REFUSED)
        await click('Unsent changes')
        await settle(50)
        const sheet = (): Element | null =>
          document.querySelector('[aria-modal="true"]')
        expect(sheet()?.textContent).includes(HELD)
        await phone.offline(true)
        await phone.queue(NOTHING)
        expect(sheet(), 'the sheet, the hold over').not.equals(null)
        expect(coachLine()).equals(HELD)
        await click('Cancel')
        expect(coachLine(), 'as the sheet goes').equals(HELD)
        for (let i = 0; i < 50 && sheet() != null; i++) await settle(20)
        expect(sheet()).equals(null)
        await settle(300)
        expect(coachLine()).equals(OFFLINE_BANNER)
      })
    )

    it(
      'ends a waiting read-again line when the server’s copy is taken (U12, U14)',
      steadily(async () => {
        const phone = await openCoach()
        await stage()
        await phone.swap()
        await phone.queue(REFUSED)
        let gaveUp = false
        phone.client.discardGame = async () => {
          gaveUp = true
          return true
        }
        await click('Unsent changes')
        await click(USE_SERVER_COPY)
        await phone.queue(NOTHING)
        await opened()
        await settle(300)
        expect(gaveUp).equals(true)
        expect(phone.rereads()).equals(1)
        expect(coachLine()).equals('')
      })
    )

    it(
      'has a line there as Coach Game opens stand in its place at the first frame (U15)',
      steadily(async () => {
        const restore = preferMotion(false)
        try {
          await openCoach(true)
          expect(coachLine()).equals(OFFLINE_BANNER)
          const bar = coachNoticePlace().firstElementChild as HTMLElement
          expect(bar.style.transform).equals('translateY(0px)')
          expect(bar.style.opacity).equals('1')
        } finally {
          restore()
        }
      })
    )

    for (const message of [
      NEWER_LINEUP_MESSAGE,
      PENDING_APPROVAL_MESSAGE,
      'Not added: That jersey is taken.'
    ])
      it(
        `fails in the toast and reads the game again: ${message} (U12, U13)`,
        steadily(async () => {
          const phone = await openCoach()
          await stage()
          await phone.swap()
          expect(coachLine()).equals(SWAPPED)
          await phone.tell({ gameId: 'g1', message })
          await opened()
          expectFailed(message)
          expect(phone.rereads()).equals(1)
          expect(coachLine(), 'the read it asked for is made').equals('')
        })
      )

    /** Add Existing Player, over Coach Game for `ms`, and gone again. */
    async function coveredFor(
      client: CachingClient,
      ms: number
    ): Promise<void> {
      client.rosterCandidates = async () => []
      await click('Roster')
      await click('Add Existing Player')
      expect(document.querySelector('[aria-modal="true"]')).not.equals(null)
      await settle(ms)
      await click('Cancel')
      for (let i = 0; i < 100; i++) {
        if (document.querySelector('[aria-modal="true"]') == null) return
        await settle(20)
      }
      throw new Error('The sheet stayed open')
    }

    it(
      'keeps a failure through a sheet over it, for its five seconds in sight (U18)',
      steadily(async () => {
        const phone = await openCoach()
        await phone.tell({ gameId: 'g1', message: NEWER_LINEUP_MESSAGE })
        await opened()
        expectFailed(NEWER_LINEUP_MESSAGE)
        await coveredFor(phone.client, 7000)
        expect(shownToast()).deep.equals({
          text: NEWER_LINEUP_MESSAGE,
          error: true
        })
        await settle(5200)
        expect(shownToast()).equals(undefined)
      })
    ).timeout(30000)

    it(
      'keeps a failure for its five seconds before an added notice takes its place',
      steadily(async () => {
        const phone = await openCoach()
        const toldAt = Date.now()
        await phone.tell({ gameId: 'g1', message: NEWER_LINEUP_MESSAGE })
        await opened()
        await phone.tell({
          gameId: 'g1',
          teamId: 'home',
          added: true,
          message: 'Mookie B was added.'
        })
        await settle(4990 - (Date.now() - toldAt))
        expectFailed(NEWER_LINEUP_MESSAGE)
        expect(Date.now() - toldAt, 'just under five').equals(4990)
        await settle(60)
        expect(shownToast()).deep.equals({
          text: 'Mookie B was added.',
          error: false
        })
      })
    ).timeout(30000)

    it(
      'gives a second added notice its place once the first was seen three seconds (U18)',
      steadily(async () => {
        const phone = await openCoach()
        const added = (name: string): OutboxNotice => ({
          gameId: 'g1',
          teamId: 'home',
          added: true,
          message: `${name} was added.`
        })
        await phone.tell(added('Mookie B'))
        await phone.tell(added('Shohei O'))
        expect(shownToast()?.text).equals('Mookie B was added.')
        await coveredFor(phone.client, 7000)
        expect(shownToast()?.text, 'as the sheet has gone').equals(
          'Mookie B was added.'
        )
        await settle(3200)
        expect(shownToast()?.text).equals('Shohei O was added.')
      })
    ).timeout(30000)
  })

  describe('who was told of an existing player added with no signal', function () {
    const TOLD = 'Mookie B was added. Their guardians were notified.'
    const member = userIdOfGumbo(SERVER_GUMBO)
    type Prepared = Awaited<ReturnType<typeof preparedPhone>>

    const observers: MutationObserver[] = []
    afterEach(function () {
      for (const observer of observers.splice(0)) observer.disconnect()
    })

    /** The add as either screen makes it, queued on the phone. */
    async function addOffline(
      { client, net }: Prepared,
      team = 'home',
      name = 'Mookie B'
    ): Promise<void> {
      net.playerAddNotice = { requestId: 'req_1', told: 'guardians' }
      net.offline = true
      await act(async () => {
        await client.addExistingRosterPlayer(
          team,
          { userId: member, jersey: null, positions: [] },
          { background: true, deviceNames: { [member]: name } }
        )
        await client.drainOutbox()
      })
      await settle(50)
    }
    /** The signal is back, and the add lands. */
    async function land({ client, net, rows }: Prepared): Promise<void> {
      net.offline = false
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(50)
      expect(await rows()).deep.equals([])
    }
    async function openCoachGame(client: CachingClient): Promise<void> {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GestureHandlerRootView>
              <ModalPresenceProvider presence={createModalPresence(20)}>
                <CoachGameScreen
                  client={client}
                  gameId="g1"
                  teamId="home"
                  onExit={() => undefined}
                />
              </ModalPresenceProvider>
            </GestureHandlerRootView>
          </ThemeProvider>
        )
      })
      for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++)
        await settle(10)
    }
    /** The confirmation on show; a failure would not be one. */
    const toast = (): string | undefined => {
      const shown = shownToast()
      expect(shown?.error).not.equals(true)
      return shown?.text
    }
    async function openSettings(): Promise<void> {
      await click('Roster')
      const player = document.querySelector<HTMLElement>(
        '[data-testid="Edit roster players"] [aria-label$="edit settings"]'
      )!
      await click(player.getAttribute('aria-label')!)
      expect(document.body.textContent).includes('— Settings')
    }
    /** Waits, for two seconds at most, for `done`. */
    async function until(done: () => boolean): Promise<void> {
      for (let i = 0; i < 100 && !done(); i++) await settle(20)
      expect(done()).equals(true)
    }
    /**
     * Every line the scoring bar shows from now on. One that stands for a
     * moment is kept, where a look now and then could miss it.
     */
    function linesShown(): Array<string | null | undefined> {
      const lines = [status()]
      const observer = new window.MutationObserver(() => {
        const line = status()
        if (line !== lines[lines.length - 1]) lines.push(line)
      })
      observer.observe(document.body, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true
      })
      observers.push(observer)
      return lines
    }
    /** Opens Add Existing Player, which finds nobody. */
    async function searchAgain(client: CachingClient): Promise<void> {
      client.rosterCandidates = async () => []
      await click('Add Existing Player')
      expect(hasLabel('Cancel')).equals(true)
    }

    it('is said on the scoring screen once the add lands, with nothing read again', async function () {
      const phone = await preparedPhone()
      const opens = opensOf(phone.client)
      await open(phone.client)
      const before = opens.count
      expect(before, 'opening reads the default lineups').greaterThan(0)
      await addOffline(phone)
      expect(status()).equals(OFFLINE_BANNER)
      expect(document.body.textContent).not.includes('was added')
      await land(phone)
      expect(status()).equals(TOLD)
      expect(opens.count).equals(before)
    })

    it('is a confirmation on Coach Game, and leaves a staged lineup alone', async function () {
      const phone = await preparedPhone()
      const opens = opensOf(phone.client)
      await openCoachGame(phone.client)
      await click('Lineup')
      const order = (): Array<string | null> =>
        [...document.querySelectorAll('[aria-label^="Reorder "]')].map(node =>
          node.getAttribute('aria-label')
        )
      const leadoff = document.querySelector<HTMLElement>(
        '[aria-label^="Reorder "]'
      )!
      for (const key of ['Enter', 'ArrowDown', 'Enter'])
        await act(async () => {
          leadoff.dispatchEvent(
            new window.KeyboardEvent('keydown', { key, bubbles: true })
          )
        })
      await settle()
      const staged = order()
      const before = opens.count
      await addOffline(phone)
      expect(toast()).equals(undefined)
      await land(phone)
      expect(toast()).equals(TOLD)
      expect(opens.count, 'the game is not read again').equals(before)
      expect(order()).deep.equals(staged)
      expect(
        document
          .querySelector('[aria-label="Save Rosters"]')
          ?.getAttribute('aria-disabled')
      ).not.equals('true')
    })

    it('waits for Player Settings to close on Coach Game, and stands five seconds from then', async function () {
      this.timeout(20000)
      const phone = await preparedPhone()
      await openCoachGame(phone.client)
      await addOffline(phone)
      await openSettings()
      await land(phone)
      await settle(1500)
      expect(toast(), 'behind the open sheet').equals(undefined)
      await click('Cancel')
      const closedAt = Date.now()
      await until(() => toast() === TOLD)
      await settle(4500 - (Date.now() - closedAt))
      expect(toast(), 'its five seconds start as the sheet closes').equals(TOLD)
      await settle(1500)
      expect(toast()).equals(undefined)
    })

    it(
      'outlasts a sheet opened over it on Coach Game, for five seconds in sight, and is said once (U18)',
      steadily(async () => {
        const phone = await preparedPhone()
        await openCoachGame(phone.client)
        await addOffline(phone)
        await land(phone)
        expect(toast()).equals(TOLD)
        const pill = document.querySelector('[data-testid="notice-toast"]')
        await openSettings()
        await settle(10000)
        await click('Cancel')
        await until(() => document.querySelector('[aria-modal="true"]') == null)
        const closedAt = Date.now()
        expect(toast(), 'as the sheet has gone').equals(TOLD)
        expect(
          document.querySelector('[data-testid="notice-toast"]') === pill,
          'the same notice'
        ).equals(true)
        // It was seen for a moment before the sheet, too.
        await settle(3500 - (Date.now() - closedAt))
        expect(toast()).equals(TOLD)
        await settle(2000)
        expect(toast()).equals(undefined)
      })
    ).timeout(30000)

    it('waits for Add Existing Player, opened again, to close on Coach Game', async function () {
      this.timeout(20000)
      const phone = await preparedPhone()
      await openCoachGame(phone.client)
      await addOffline(phone)
      await click('Roster')
      await searchAgain(phone.client)
      await land(phone)
      await settle(600)
      expect(toast(), 'behind the open sheet').equals(undefined)
      await click('Cancel')
      await until(() => toast() === TOLD)
    })

    it('shows over Set Team Rosters, and waits for a sheet over that to close', async function () {
      this.timeout(20000)
      const phone = await preparedPhone()
      await open(phone.client, undefined, createModalPresence(20))
      await click('Open scoring menu')
      await click('Set Team Rosters')
      await until(() => hasLabel('Add Existing Player'))
      await addOffline(phone)
      await searchAgain(phone.client)
      await land(phone)
      await settle(600)
      expect(status(), 'behind the open sheet').not.equals(TOLD)
      await click('Cancel')
      await until(() => status() === TOLD)
      expect(hasLabel('Save Rosters'), 'the rosters still open').equals(true)
    })

    it('waits for any other sheet over the field to close', async function () {
      this.timeout(20000)
      const phone = await preparedPhone()
      await open(phone.client, undefined, createModalPresence(20))
      await addOffline(phone)
      await click('Open scoring menu')
      await click('Settings')
      await until(() => hasLabel('Done'))
      await land(phone)
      await settle(600)
      expect(status(), 'behind the open sheet').not.equals(TOLD)
      await click('Done')
      await until(() => status() === TOLD)
      await until(() => !hasLabel('Done'))
    })

    it('waits for a page opened over the scoring screen to close', async function () {
      this.timeout(20000)
      const phone = await preparedPhone()
      const { client } = phone
      const source = new ServerScoringSource(
        client,
        new ServerClock(async () => await client.serverTime(), memoryStorage())
      )
      let cover: (covered: boolean) => void = () => undefined
      const Host = (): React.ReactElement => {
        const [covered, setCovered] = React.useState(false)
        cover = setCovered
        return (
          <ThemeProvider>
            <ModalPresenceProvider presence={createModalPresence(20)}>
              <ScoringScreen
                client={client}
                gameId="g1"
                userId="usr_scorer"
                source={source}
                active={!covered}
                swapNoticeMs={400}
                onExit={() => undefined}
              />
            </ModalPresenceProvider>
          </ThemeProvider>
        )
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Host />)
      })
      await settle(50)
      await click('Open scoring menu')
      await click('Set Team Rosters')
      await until(() => hasLabel('Add Existing Player'))
      await addOffline(phone)
      const shown = linesShown()
      await act(async () => {
        cover(true)
      })
      await land(phone)
      await settle(900)
      expect(shown, 'behind the page').not.includes(TOLD)
      await act(async () => {
        cover(false)
      })
      await until(() => shown.includes(TOLD))
      expect(hasLabel('Save Rosters'), 'the rosters still open').equals(true)
    })

    it('waits for a phone turned sideways to be turned back', async function () {
      this.timeout(20000)
      const sized = (width: number, height: number): void => {
        for (const [on, key, value] of [
          [window, 'innerWidth', width],
          [window, 'innerHeight', height],
          [window.screen, 'width', width],
          [window.screen, 'height', height]
        ] as const)
          Object.defineProperty(on, key, { configurable: true, value })
      }
      const { innerWidth, innerHeight } = window
      try {
        sized(390, 844)
        const phone = await preparedPhone()
        await open(phone.client)
        await addOffline(phone)
        sized(844, 390)
        await act(async () => {
          window.dispatchEvent(new window.Event('resize'))
        })
        await land(phone)
        await settle(300)
        expect(status(), 'behind the cover').not.equals(TOLD)
        sized(390, 844)
        await act(async () => {
          window.dispatchEvent(new window.Event('resize'))
        })
        await until(() => status() === TOLD)
      } finally {
        sized(innerWidth, innerHeight)
        Reflect.deleteProperty(window.screen, 'width')
        Reflect.deleteProperty(window.screen, 'height')
      }
    })

    it('waits for a held game’s message when it lands as the game opens', async function () {
      this.timeout(20000)
      const { client } = await preparedPhone()
      const summary = (held: boolean): OutboxSummary => ({
        count: held ? 1 : 0,
        chains: held ? { 'game:g1': 1 } : {},
        games: held ? { g1: { state: 'dead', message: 'Refused.' } } : {},
        teams: {}
      })
      const changed = new Set<(summary: OutboxSummary) => void>()
      client.outboxSummary = async () => summary(true)
      client.subscribeOutbox = listener => {
        changed.add(listener)
        return () => {
          changed.delete(listener)
        }
      }
      const told = new Set<(notice: OutboxNotice) => void>()
      client.subscribeOutboxNotices = listener => {
        told.add(listener)
        return () => {
          told.delete(listener)
        }
      }
      let release: () => void = () => undefined
      const until200 = new Promise<void>(resolve => {
        release = resolve
      })
      const events = client.gameEvents.bind(client)
      client.gameEvents = async (...args) => {
        await until200
        return await events(...args)
      }
      await open(client, undefined, undefined, 300)
      expect(hasLabel('Loading game')).equals(true)
      const shown = linesShown()
      await act(async () => {
        for (const listener of [...told])
          listener({ teamId: 'home', message: TOLD, added: true })
      })
      await act(async () => {
        release()
      })
      await until(
        () => document.querySelector('[data-testid="heldGameMessage"]') != null
      )
      await settle(800)
      expect(shown, 'behind the message').not.includes(TOLD)
      await act(async () => {
        for (const listener of [...changed]) listener(summary(false))
      })
      await until(() => shown.includes(TOLD))
    })

    describe('the hook that gives it', function () {
      const NOTE = { message: 'Mookie B', teamId: 'home', added: true } as const
      const AGAIN = { message: 'Aaron J', teamId: 'home', added: true } as const
      interface Shown {
        say: (notice: OutboxNotice) => Promise<void>
        /** Draws it again with other teams, or something else in its place. */
        draw: (next: {
          teams?: readonly string[] | null
          place?: object
        }) => Promise<void>
        presence: ModalPresence
        given: () => string | undefined
        /**
         * Puts the notice given in the screen's place, as a screen does, or
         * has `instead` take the place before that is drawn.
         */
        take: (instead?: object) => Promise<object>
        draws: () => number
      }
      async function show(teams: readonly string[] | null): Promise<Shown> {
        const { client } = await preparedPhone()
        const listeners = new Set<(notice: OutboxNotice) => void>()
        client.subscribeOutboxNotices = listener => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        }
        const presence = createModalPresence(0)
        const covers = noticeCovers(presence)
        let at: { teams?: readonly string[] | null; place?: object } = { teams }
        let last: ReturnType<typeof useOutboxNotice>
        let count = 0
        const Reader = (props: typeof at): null => {
          count++
          last = useOutboxNotice(
            client,
            'g1',
            props.teams ?? undefined,
            covers,
            props.place
          )
          return null
        }
        root = createRoot(document.createElement('div'))
        const draw: Shown['draw'] = async next => {
          at = { ...at, ...next }
          await act(async () => {
            root!.render(<Reader {...at} />)
          })
        }
        await draw({})
        return {
          say: async notice => {
            await act(async () => {
              for (const listener of [...listeners]) listener(notice)
            })
          },
          draw,
          presence,
          given: () => last?.text,
          take: async instead => {
            const place = {}
            at = { ...at, place: instead ?? place }
            await act(async () => {
              root!.render(<Reader {...at} />)
              last!.dismiss(place)
            })
            return place
          },
          draws: () => count
        }
      }

      it('keeps what waits when home and away swap', async function () {
        const shown = await show(['away', 'home'])
        const close = shown.presence.show()
        await shown.say(NOTE)
        await shown.draw({ teams: ['home', 'away'] })
        expect(shown.given()).equals(undefined)
        await act(async () => {
          close()
        })
        expect(shown.given()).equals(NOTE.message)
      })

      it('keeps an add that lands while the game opens, if it is of its teams', async function () {
        const shown = await show(null)
        await shown.say({ ...NOTE, teamId: 'elsewhere' })
        await shown.say({ message: 'Refused', teamId: 'home' })
        await shown.say(NOTE)
        expect(shown.given()).equals(undefined)
        await shown.draw({ teams: ['away', 'home'] })
        expect(shown.given()).equals(NOTE.message)
        await shown.take()
        expect(shown.given()).equals(undefined)
      })

      it('gives a refusal at once while the game opens again, and an add after', async function () {
        const shown = await show(['away', 'home'])
        await shown.draw({ teams: null })
        await shown.say(NOTE)
        expect(shown.given()).equals(undefined)
        await shown.say({ message: 'Refused', teamId: 'home' })
        expect(shown.given()).equals('Refused')
      })

      it(
        'waits for what the screen says itself to have stood three seconds',
        steadily(async function () {
          const shown = await show(['away', 'home'])
          await shown.draw({ place: {} })
          await settle(500)
          await shown.say(NOTE)
          expect(shown.given()).equals(undefined)
          await settle(1500)
          expect(shown.given()).equals(undefined)
          await settle(1300)
          expect(shown.given()).equals(NOTE.message)
        })
      )

      it(
        'gives an add’s again when it is replaced before it has stood that long',
        steadily(async function () {
          const shown = await show(['away', 'home'])
          await shown.say(NOTE)
          await shown.say(AGAIN)
          await shown.take()
          await shown.draw({ place: {} })
          expect(shown.given()).equals(undefined)
          await settle(3200)
          expect(shown.given()).equals(NOTE.message)
          await shown.take()
          await settle(3200)
          expect(shown.given()).equals(AGAIN.message)
          // This one stood its while, so nothing gives it again.
          await shown.take()
          await settle(3200)
          await shown.draw({ place: {} })
          await settle(3200)
          expect(shown.given()).equals(undefined)
        })
      )

      it(
        'counts only the time the place could be seen',
        steadily(async function () {
          const shown = await show(['away', 'home'])
          const close = shown.presence.show()
          await shown.draw({ place: {} })
          await shown.say(NOTE)
          await settle(3200)
          await act(async () => {
            close()
          })
          expect(shown.given(), 'just uncovered').equals(undefined)
          await settle(1000)
          const again = shown.presence.show()
          await settle(2500)
          await act(async () => {
            again()
          })
          expect(shown.given(), 'seen one second').equals(undefined)
          await settle(1500)
          expect(shown.given(), 'seen under three').equals(undefined)
          await settle(700)
          expect(shown.given()).equals(NOTE.message)
        })
      )

      it(
        'gives an add’s again when it is replaced before it was drawn',
        steadily(async function () {
          const shown = await show(['away', 'home'])
          await shown.draw({ place: {} })
          await settle(3200)
          await shown.say(NOTE)
          await settle(50)
          expect(shown.given()).equals(NOTE.message)
          await shown.take({})
          expect(shown.given()).equals(undefined)
          await settle(3200)
          expect(shown.given()).equals(NOTE.message)
        })
      )

      it('waits for a modal that claims the screen, and for a hidden tab', async function () {
        const shown = await show(['away', 'home'])
        const release = shown.presence.claim()
        await shown.say(NOTE)
        expect(shown.given()).equals(undefined)
        const hidden = (value: string): void => {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value
          })
        }
        try {
          hidden('hidden')
          await act(async () => {
            release()
          })
          expect(shown.given(), 'the tab is hidden').equals(undefined)
          hidden('visible')
          await act(async () => {
            document.dispatchEvent(new window.Event('visibilitychange'))
          })
          expect(shown.given()).equals(NOTE.message)
        } finally {
          Reflect.deleteProperty(document, 'visibilityState')
        }
      })

      it(
        'draws nothing again when no add waits',
        steadily(async function () {
          const shown = await show(null)
          expect(shown.draws()).equals(1)
          await shown.draw({ teams: ['away', 'home'] })
          expect(shown.draws()).equals(2)
          await shown.say(NOTE)
          await shown.take()
          const after = shown.draws()
          await act(async () => {
            shown.presence.show()()
          })
          await settle(3200)
          expect(shown.draws()).equals(after)
        })
      )
    })

    it('has no sideways phone to wait for in the apps, which hold it upright', async function () {
      const read: boolean[] = []
      const Reader = (): React.ReactElement => {
        read.push(useAppLandscape())
        return <AppCover />
      }
      const host = document.createElement('div')
      root = createRoot(host)
      await act(async () => {
        root!.render(<Reader />)
      })
      expect(new Set(read)).deep.equals(new Set([false]))
      expect(host.childNodes).lengthOf(0)
    })

    it('waits for a message the bar puts before it to be over', async function () {
      this.timeout(20000)
      const phone = await preparedPhone()
      const { client } = phone
      const listeners = new Set<(summary: OutboxSummary) => void>()
      const summary = (held: boolean): OutboxSummary => ({
        count: held ? 1 : 0,
        chains: held ? { 'game:g1': 1 } : {},
        games: held ? { g1: { state: 'dead', message: 'Refused.' } } : {},
        teams: {}
      })
      client.outboxSummary = async () => summary(true)
      client.subscribeOutbox = listener => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
      await open(client)
      await addOffline(phone)
      await land(phone)
      await settle(300)
      expect(
        document.querySelector('[data-testid="heldGameMessage"]')?.textContent
      ).equals('Not sent: Refused.')
      expect(status(), 'behind the message').not.equals(TOLD)
      await act(async () => {
        for (const listener of [...listeners]) listener(summary(false))
      })
      await until(() => status() === TOLD)
    })

    for (const [screen, said] of [
      ['the scoring screen', status],
      ['Coach Game', toast]
    ] as const)
      it(`names each of two added together in turn on ${screen}`, async function () {
        this.timeout(20000)
        const phone = await preparedPhone()
        await (said === status ? open : openCoachGame)(phone.client)
        await addOffline(phone)
        await addOffline(phone, 'away', 'Aaron J')
        await land(phone)
        expect(said()).equals(TOLD)
        await settle(2500)
        expect(said(), 'long enough to read').equals(TOLD)
        await until(
          () => said() === 'Aaron J was added. Their guardians were notified.'
        )
      })

    for (const [device, width, os] of [
      ['a wide window', 1280, 'web'],
      ['a phone’s window', 402, 'web'],
      ['an iPhone', 402, 'ios'],
      ['an Android phone', 402, 'android']
    ] as const)
      it(
        `stands clear of the editor’s footer on Coach Game in ${device}`,
        steadily(async () => {
          const page = document.documentElement
          const web = Platform.OS
          Object.defineProperty(page, 'clientWidth', {
            configurable: true,
            value: width
          })
          try {
            window.dispatchEvent(new window.Event('resize'))
            const phone = await preparedPhone()
            await openCoachGame(phone.client)
            await addOffline(phone)
            Object.defineProperty(Platform, 'OS', {
              configurable: true,
              value: os
            })
            await land(phone)
            const foot = document.querySelector<HTMLElement>(
              '[data-testid="notice-toast"]'
            )!.style.bottom
            // The screen's own 8 points, the microphone's 48, the editor's line
            // over it with its gap, 23, and a rem over them.
            expect(foot).equals('95px')
          } finally {
            Object.defineProperty(Platform, 'OS', {
              configurable: true,
              value: web
            })
            Reflect.deleteProperty(page, 'clientWidth')
            window.dispatchEvent(new window.Event('resize'))
          }
        })
      )
  })

  describe('around a save of rosters still in the queue', function () {
    const EVENTS = '/games/g1/events'

    interface Gate {
      wait: Promise<void>
      open: () => void
    }
    function gate(): Gate {
      let open: () => void = () => undefined
      const wait = new Promise<void>(resolve => {
        open = resolve
      })
      return { wait, open }
    }

    /** The game's socket, as a test makes it speak. */
    function gameSocket(): GameChanges & {
      plays: () => Promise<void>
      /** Another device saved a lineup. */
      lineups: (digest: string) => Promise<void>
      /** Another device saved the Hawks' plan. */
      plan: () => Promise<void>
      /** The socket was down, and is back. */
      resync: () => Promise<void>
    } {
      const listeners = new Set<(event: GameSocketEvent) => void>()
      const tell = async (event: object): Promise<void> => {
        await act(async () => {
          for (const listener of [...listeners])
            listener(event as unknown as GameSocketEvent)
        })
      }
      return {
        subscribe: (_gameId, listener) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        plays: async () => {
          await tell({
            type: 'change',
            gameId: 'g1',
            kind: 'playEdits',
            at: '2026-10-22T18:00:00Z',
            data: { digest: 'another' }
          })
        },
        lineups: async digest => {
          await tell({
            type: 'change',
            gameId: 'g1',
            kind: 'lineups',
            at: '2026-10-22T18:00:00Z',
            data: { digest }
          })
        },
        plan: async () => {
          await tell({
            type: 'change',
            gameId: 'g1',
            kind: 'plans',
            at: '2026-10-22T18:00:00Z',
            data: { teamId: 'home' }
          })
        },
        resync: async () => {
          await tell({ type: 'resync', gameId: 'g1' })
        }
      }
    }

    const order = (): string =>
      [...document.querySelectorAll('[aria-label^="Reorder "]')]
        .map(row => row.getAttribute('aria-label')!.slice('Reorder '.length))
        .join(' ')

    /** Every batting order drawn while `during` runs, however briefly. */
    async function ordersDrawn(during: () => Promise<void>): Promise<string[]> {
      const drawn: string[] = []
      const note = (): void => {
        const now = order()
        if (now !== '' && now !== drawn.at(-1)) drawn.push(now)
      }
      const watch = new window.MutationObserver(note)
      watch.observe(document.body, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true
      })
      note()
      await during()
      note()
      watch.disconnect()
      return drawn
    }

    /** Moves the leadoff man down a place, and answers the order this makes. */
    async function moveLeadoff(): Promise<string> {
      const before = order()
      const leadoff = document.querySelector<HTMLElement>(
        '[aria-label^="Reorder "]'
      )!
      for (const key of ['Enter', 'ArrowDown', 'Enter'])
        await act(async () => {
          leadoff.dispatchEvent(
            new window.KeyboardEvent('keydown', { key, bubbles: true })
          )
        })
      await settle()
      expect(order(), 'the leadoff man moved').not.equals(before)
      return order()
    }

    interface CoachedPhone {
      client: CachingClient
      net: ReturnType<typeof fieldServer>
      rows: () => Promise<Array<Record<string, unknown>>>
      socket: ReturnType<typeof gameSocket>
      /** The next save waits on it at the server, when set. */
      hold: (until: Promise<void> | undefined) => void
      /** How often the game's plays were asked for since `from`. */
      reads: (from?: number) => number
      /** The queue sent as far as it goes, and what it leads to drawn. */
      drain: () => Promise<void>
      /** Another device scores `next`, and the server has it. */
      elsewhere: (next: ScoringAction) => Promise<void>
      /** The game as the server has it. */
      game: () => GameState
      /** The next pitch, a ball, scored on another device. */
      pitch: () => Promise<void>
    }

    /** A server that keeps the lineups it is sent. */
    async function keepingPhone(pitched = true): Promise<CoachedPhone> {
      const { client, net, rows, first, stored } = await preparedPhone(
        undefined,
        pitched
      )
      const elsewhere = async (next: ScoringAction): Promise<void> => {
        expect(first.apply(next).problems).deep.equals([])
        await first.flush()
        const { plays, currentPlay } = stored.games.get('g1')!
        const answer = await net.fetch(`http://x/api/v1${EVENTS}`, {
          method: 'POST',
          body: JSON.stringify({ plays, currentPlay, remove: [] })
        })
        expect(answer.status).equals(200)
      }
      let until: Promise<void> | undefined
      net.lineupSaved = async body => {
        await until
        const players = body.players as Array<{ gumboId: number }>
        expect(
          first.apply({
            type: 'lineup',
            kind: 'battingOrder',
            side: body.side as Side,
            order: (body.battingOrder as number[]).map(
              at => players[at].gumboId
            )
          }).problems
        ).deep.equals([])
        await first.flush()
        return stored.games.get('g1')!
      }
      return {
        client,
        net,
        rows,
        socket: gameSocket(),
        hold: next => {
          until = next
        },
        reads: (from = 0) =>
          net.requested.slice(from).filter(path => path === EVENTS).length,
        drain: async () => {
          client.wakeOutbox(true)
          await act(async () => {
            await client.drainOutbox()
          })
          await settle(100)
        },
        elsewhere,
        game: () => first.state,
        pitch: async () => {
          await elsewhere({ type: 'pitch', call: 'B' })
        }
      }
    }

    /** The coach's screen, on its Lineup tab. */
    async function coached(pitched = true): Promise<CoachedPhone> {
      const phone = await keepingPhone(pitched)
      await openCoach(phone)
      return phone
    }

    async function openCoach(phone: CoachedPhone): Promise<void> {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GestureHandlerRootView>
              <CoachGameScreen
                client={phone.client}
                gameId="g1"
                teamId="home"
                socket={phone.socket}
                onExit={() => undefined}
              />
            </GestureHandlerRootView>
          </ThemeProvider>
        )
      })
      for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++)
        await settle(10)
      await layOutCoachHeader()
      await click('Lineup')
    }

    it('never draws the order a coach’s save replaced, and reads the game once the server has it', async function () {
      const { net, rows, hold, reads, drain } = await coached()
      const mine = await moveLeadoff()
      const server = gate()
      hold(server.wait)
      const from = net.requested.length
      const drawn = await ordersDrawn(async () => {
        await click('Save Rosters')
        await settle(100)
        expect(
          net.posts.filter(post => post.path === '/games/g1/lineups')
        ).has.length(1)
        expect(await rows(), 'the save still out').has.length(1)
        expect(reads(from), 'read before the server has it').equals(0)
        server.open()
        await drain()
        expect(await rows()).deep.equals([])
      })
      expect(reads(from), 'read after it').greaterThan(0)
      expect(drawn).deep.equals([mine])
    })

    it('waits for a save the phone is slow to queue, with plays heard while it was edited', async function () {
      const { client, net, socket, hold, reads, drain } = await coached()
      const mine = await moveLeadoff()
      await socket.plays()
      const file = gate()
      const saveLineups = client.saveLineups.bind(client)
      client.saveLineups = async (...args) => {
        await file.wait
        return await saveLineups(...args)
      }
      const server = gate()
      hold(server.wait)
      const from = net.requested.length
      const drawn = await ordersDrawn(async () => {
        await click('Save Rosters')
        await settle(100)
        expect(reads(from), 'read before it is queued').equals(0)
        file.open()
        await settle(100)
        expect(reads(from), 'read before the server has it').equals(0)
        server.open()
        await drain()
      })
      expect(reads(from), 'read after it').greaterThan(0)
      expect(drawn).deep.equals([mine])
    })

    it('draws nothing of a read asked before a save and answered while it is out', async function () {
      const { net, rows, hold, reads, drain } = await coached()
      const late = gate()
      await moveLeadoff()
      net.lateRead = { path: EVENTS, until: late.wait }
      const from = net.requested.length
      // Cancel reads the game again, whatever is staged meanwhile.
      await click('Cancel')
      await settle(50)
      expect(reads(from), 'the early read').equals(1)
      net.lateRead = undefined
      const mine = await moveLeadoff()
      const server = gate()
      hold(server.wait)
      const drawn = await ordersDrawn(async () => {
        await click('Save Rosters')
        await settle(50)
        late.open()
        await settle(100)
        expect(await rows(), 'the save still out').has.length(1)
        server.open()
        await drain()
      })
      expect(drawn).deep.equals([mine])
    })

    it('keeps the later of two saves on screen as each is sent', async function () {
      const { rows, hold, drain } = await coached()
      const server = gate()
      hold(server.wait)
      await moveLeadoff()
      await click('Save Rosters')
      await settle(50)
      const mine = await moveLeadoff()
      const drawn = await ordersDrawn(async () => {
        await click('Save Rosters')
        await settle(50)
        expect(await rows()).has.length(2)
        server.open()
        await drain()
        expect(await rows()).deep.equals([])
      })
      expect(drawn).deep.equals([mine])
    })

    for (const signal of [false, true])
      it(`keeps a change staged while a save ${signal ? 'is out' : 'waits for the signal'}, and comes to the saved order once it is cancelled`, async function () {
        const { net, rows, hold, reads, drain } = await coached()
        const server = gate()
        hold(server.wait)
        net.offline = !signal
        const saved = await moveLeadoff()
        const from = net.requested.length
        await click('Save Rosters')
        await settle(50)
        const staged = await moveLeadoff()
        expect(staged).not.equals(saved)
        const drawn = await ordersDrawn(async () => {
          net.offline = false
          server.open()
          await drain()
          expect(await rows()).deep.equals([])
          expect(reads(from), 'the game read back').greaterThan(0)
        })
        expect(drawn).deep.equals([staged])
        expect(
          document
            .querySelector('[aria-label="Save Rosters"]')
            ?.getAttribute('aria-disabled')
        ).not.equals('true')
        await click('Cancel')
        await settle(100)
        expect(order()).equals(saved)
      })

    it('keeps a coach’s save in view with no signal, and once it is sent', async function () {
      const { net, rows, drain } = await coached()
      net.offline = true
      const mine = await moveLeadoff()
      const drawn = await ordersDrawn(async () => {
        await click('Save Rosters')
        await settle(200)
        expect(await rows()).has.length(1)
        net.offline = false
        await drain()
        expect(await rows()).deep.equals([])
      })
      expect(drawn).deep.equals([mine])
    })

    const REFUSAL = 'Only the team’s head coach'
    const heldMessage = (): string | null | undefined =>
      document.querySelector('[data-testid="heldGameMessage"]')?.textContent

    /** A coach whose save the server has refused, and the order he saved. */
    async function refusedCoach(
      pitched = true,
      prepare: (phone: CoachedPhone) => void = () => undefined
    ): Promise<CoachedPhone & { served: string; mine: string }> {
      const phone = await keepingPhone(pitched)
      prepare(phone)
      await openCoach(phone)
      const served = order()
      phone.net.refuseLineups = REFUSAL
      const mine = await moveLeadoff()
      await click('Save Rosters')
      await phone.drain()
      expect((await phone.rows()).map(row => row.state)).deep.equals(['dead'])
      expect(heldMessage()).equals(`Not sent: ${REFUSAL}`)
      return { ...phone, served, mine }
    }

    /** The screen left, and opened again on its Lineup tab. */
    async function openAgain(phone: CoachedPhone): Promise<void> {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      document.body.replaceChildren()
      await openCoach(phone)
      await settle(100)
    }

    /** `among` without `name`: the order once he is out of it. */
    const without = (among: string, name: string): string => {
      const left = among
        .split(/ (?=Player )/)
        .filter(each => !new RegExp(`^${name}(?! ?\\d)`).test(each))
        .join(' ')
      expect(left, `${name} was in it`).not.equals(among)
      return left
    }
    /** Turns a player's switch for this game, on the Roster tab. */
    async function flip(gumboId: number): Promise<void> {
      await click('Roster')
      await act(async () => {
        document
          .querySelector<HTMLElement>(
            `[data-testid="Rostered ${userIdOfGumbo(gumboId)}"] input`
          )!
          .click()
      })
      await settle(100)
      await click('Lineup')
      await settle(400)
    }
    /** The next pitch, heard and read. */
    async function play(phone: CoachedPhone): Promise<void> {
      const from = phone.net.requested.length
      await phone.pitch()
      await phone.socket.plays()
      await settle(400)
      expect(phone.reads(from), 'the play read').greaterThan(0)
    }

    it('keeps a batter switched off under a refused lineup out of it as plays are read, on the bench once he is on again, and out of the next save', async function () {
      const phone = await refusedCoach()
      const left = without(phone.mine, 'Player 5')
      await flip(14)
      expect(order()).equals(left)
      const drawn = await ordersDrawn(async () => {
        await play(phone)
      })
      expect(drawn).deep.equals([left])
      await moveLeadoff()
      await click('Save Rosters')
      await settle(100)
      const lineups = (await phone.rows()).filter(row =>
        String(row.path).endsWith('/lineups')
      )
      expect(lineups).has.length(2)
      const { players } = JSON.parse(String(lineups[1].body)) as {
        players: Array<{ gumboId: number }>
      }
      expect(players.map(each => each.gumboId)).not.includes(14)
      expect(players).has.length(8)
      const saved = order()
      await flip(14)
      await play(phone)
      expect(order()).equals(saved)
      expect(hasLabel('Add Player 5 to Lineup')).equals(true)
    })

    it('puts a batter switched off and on again before the next play on the bench, not back in the refused lineup', async function () {
      const phone = await refusedCoach()
      const left = without(phone.mine, 'Player 5')
      await flip(14)
      await flip(14)
      const drawn = await ordersDrawn(async () => {
        await play(phone)
      })
      expect(drawn).deep.equals([left])
    })

    for (const who of ['a roster player', 'a game-only player'])
      it(`leaves ${who} taken off elsewhere out of a refused lineup at the next play`, async function () {
        let gone = false
        const guest: RosterEntry = {
          ...scoringRoster(10)[0],
          userId: userIdOfGumbo(30),
          gumboId: 30,
          shortName: 'Player 30',
          jersey: '30'
        }
        const phone = await refusedCoach(true, ({ client }) => {
          const game = client.game.bind(client)
          const roster = client.roster.bind(client)
          if (who === 'a roster player')
            client.roster = async (...asked) =>
              (await roster(...asked)).filter(
                row => !gone || row.gumboId !== 14
              )
          else
            client.game = async (...asked) => ({
              ...(await game(...asked)),
              guestPlayers: { away: [], home: gone ? [] : [guest] }
            })
        })
        let mine = phone.mine
        if (who === 'a game-only player') {
          await click('Add Player 30 to Lineup')
          await settle(400)
          await click('Save Rosters')
          await phone.drain()
          mine = order()
          expect(mine).includes('Player 30')
        }
        gone = true
        await play(phone)
        expect(order()).equals(
          without(mine, who === 'a roster player' ? 'Player 5' : 'Player 30')
        )
      })

    it('numbers a roster player as the game now does under a refused lineup, and saves him so', async function () {
      const phone = await refusedCoach()
      const setup = setupOf(phone.game())
      setup.players[14].jersey = '50'
      await phone.elsewhere({ type: 'lineup', kind: 'roster', setup })
      await phone.socket.plays()
      await settle(400)
      expect(order()).equals(phone.mine)
      await moveLeadoff()
      await click('Save Rosters')
      await settle(100)
      const { players } = JSON.parse(
        String((await phone.rows()).at(-1)!.body)
      ) as { players: Array<{ gumboId: number; jersey: string }> }
      expect(players.find(each => each.gumboId === 14)?.jersey).equals('50')
    })

    async function chooseServerCopy(): Promise<void> {
      await click('Unsent changes')
      await click(USE_SERVER_COPY)
      await settle(400)
      await click('Lineup')
      await settle(50)
    }

    it('keeps the coach’s lineup on screen when the server refuses it', async function () {
      const { net, drain } = await coached()
      net.refuseLineups = REFUSAL
      const mine = await moveLeadoff()
      const drawn = await ordersDrawn(async () => {
        await click('Save Rosters')
        await drain()
        await settle(600)
      })
      expect(heldMessage()).equals(`Not sent: ${REFUSAL}`)
      expect(drawn).deep.equals([mine])
    })

    it('draws nothing over a refused lineup for a play, another device’s lineup, a resync or the signal back', async function () {
      const { net, socket, mine, drain, pitch, reads } = await refusedCoach()
      const from = net.requested.length
      const drawn = await ordersDrawn(async () => {
        await pitch()
        await socket.plays()
        await settle(50)
        expect(reads(from), 'the play read').greaterThan(0)
        await socket.lineups('another-device')
        await settle(50)
        await socket.resync()
        await settle(50)
        net.offline = true
        await socket.plays()
        await settle(50)
        net.offline = false
        await drain()
      })
      expect(drawn).deep.equals([mine])
    })

    it('comes back to the refused lineup when an edit over it is cancelled', async function () {
      const { socket, mine } = await refusedCoach()
      const staged = await moveLeadoff()
      await socket.lineups('another-device')
      const drawn = await ordersDrawn(async () => {
        await click('Cancel')
        await settle(200)
      })
      expect(drawn).deep.equals([staged, mine])
    })

    it('keeps the latest save made behind a refused one, and draws it once Try Again lands', async function () {
      const { net, rows, reads, drain } = await refusedCoach()
      const latest = await moveLeadoff()
      const drawn = await ordersDrawn(async () => {
        await click('Save Rosters')
        await drain()
        expect(await rows()).has.length(2)
        await moveLeadoff()
        await click('Cancel')
        await settle(100)
      })
      expect(order()).equals(latest)
      expect(drawn[0]).equals(latest)
      expect(drawn).has.length(3)
      net.refuseLineups = undefined
      const from = net.requested.length
      const sent = await ordersDrawn(async () => {
        await click('Unsent changes')
        await click(TRY_AGAIN)
        await drain()
      })
      expect(await rows()).deep.equals([])
      expect(reads(from), 'the server’s copy read').greaterThan(0)
      expect(sent).deep.equals([latest])
    })

    it('keeps the lineup when Try Again is refused again, and reads the server’s copy once it lands', async function () {
      const { net, rows, reads, mine, drain } = await refusedCoach()
      let from = 0
      const drawn = await ordersDrawn(async () => {
        await click('Unsent changes')
        await click(TRY_AGAIN)
        await drain()
        expect((await rows()).map(row => row.state)).deep.equals(['dead'])
        net.refuseLineups = undefined
        from = net.requested.length
        await click('Unsent changes')
        await click(TRY_AGAIN)
        await drain()
      })
      expect(await rows()).deep.equals([])
      expect(reads(from), 'the server’s copy read').greaterThan(0)
      expect(drawn).deep.equals([mine])
    })

    it('shows the server’s lineup once Use Server’s Copy is chosen', async function () {
      const { rows, served, mine } = await refusedCoach()
      expect(order()).equals(mine)
      await chooseServerCopy()
      expect(await rows()).deep.equals([])
      expect(order()).equals(served)
    })

    it('draws the game as read when the screen is opened again over a refused lineup', async function () {
      const phone = await refusedCoach()
      await openAgain(phone)
      expect(heldMessage()).equals(`Not sent: ${REFUSAL}`)
      expect(order()).equals(phone.served)
      const drawn = await ordersDrawn(async () => {
        await phone.socket.plays()
        await settle(100)
      })
      expect(drawn).deep.equals([phone.served])
      await chooseServerCopy()
      expect(await phone.rows()).deep.equals([])
      expect(order()).equals(phone.served)
    })

    /** Another device's plan: the first two Hawks trade P and C in inning 1. */
    async function planSwapping(phone: CoachedPhone): Promise<void> {
      const { client, socket } = phone
      const plan: GamePlan = {
        enabled: true,
        innings: 6,
        rows: scoringRoster(10).map((row, at) => ({
          player: {
            gumboId: row.gumboId!,
            fullName: row.shortName,
            jersey: row.jersey ?? ''
          },
          cells: [
            (['C', 'P', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as const)[at],
            '',
            '',
            '',
            '',
            ''
          ]
        }))
      }
      const home = {
        teamId: 'home',
        plan,
        rules: null,
        sameDay: EMPTY_PLAN_SAME_DAY
      }
      client.gamePlans = async () => ({ away: null, home })
      client.saveGamePlan = async (_gameId, _teamId, saved) => ({
        ...home,
        plan: saved
      })
      await socket.plan()
      await settle(50)
    }
    /** Who the `at`th queued lineup has at P and C, by gumbo id. */
    async function battery(
      phone: CoachedPhone,
      at: number
    ): Promise<Array<number | undefined>> {
      const body = JSON.parse(String((await phone.rows())[at].body)) as {
        players: Array<{ gumboId: number }>
        defense: Record<string, number>
      }
      return ['P', 'C'].map(
        position => body.players[body.defense[position]]?.gumboId
      )
    }

    for (const heard of ['a play', 'a resync'] as const)
      it(`sets no defence from the plan’s inning 1 once ${heard} says the game began under a refused lineup`, async function () {
        const phone = await refusedCoach(false)
        const { rows, socket, mine, pitch } = phone
        const before = await battery(phone, 0)
        const drawn = await ordersDrawn(async () => {
          await planSwapping(phone)
          await pitch()
          await (heard === 'a play' ? socket.plays() : socket.resync())
          await settle(100)
        })
        expect(drawn, 'the lineup on screen').deep.equals([mine])
        await moveLeadoff()
        await click('Save Rosters')
        await settle(100)
        expect(await rows()).has.length(2)
        expect(await battery(phone, 1)).deep.equals(before)
      })

    it('sets the plan’s inning 1 in a lineup saved over a refused one before the first pitch', async function () {
      const phone = await refusedCoach(false)
      const before = await battery(phone, 0)
      await planSwapping(phone)
      await moveLeadoff()
      await click('Save Rosters')
      await settle(100)
      expect(await battery(phone, 1)).deep.equals([...before].reverse())
    })

    for (const [when, waits] of [
      ['gives way to the reason his lineup was dropped, still on show', 0],
      ['is given once that reason has had its five seconds', 5300]
    ] as const)
      it(
        `says the plan was saved after the lineup sent with it was: it ${when}`,
        steadily(async () => {
          const phone = await coached(false)
          const { client, net, drain } = phone
          await planSwapping(phone)
          const save = client.saveGamePlan.bind(client)
          let answer: () => void = () => undefined
          client.saveGamePlan = async (...asked) => {
            await new Promise<void>(resolve => {
              answer = resolve
            })
            return await save(...asked)
          }
          await moveLeadoff()
          net.offline = true
          await click('Save Rosters')
          await settle(100)
          net.offline = false
          net.newer = true
          await drain()
          await settle(100)
          expectFailed(NEWER_LINEUP_MESSAGE)
          await settle(waits)
          await act(async () => {
            answer()
          })
          await settle(100)
          if (waits > 0) {
            expect(shownToast()).deep.equals({
              text: lstrings.coach_plan_saved_defense,
              error: false
            })
            return
          }
          expectFailed(NEWER_LINEUP_MESSAGE)
          await settle(5200)
          expect(shownToast()).equals(undefined)
        })
      ).timeout(30000)

    it('keeps a player added here in view once his create lands under a refused lineup, once', async function () {
      const phone = await coached(false)
      const { net, socket, drain } = phone
      net.offline = true
      await click('Roster')
      await click('Create Player')
      await input('First Name', 'Mookie')
      await input('Last Name', 'Betts')
      await click('Create Player')
      await settle(400)
      await click('Lineup')
      const add = document.querySelector<HTMLElement>(
        '[aria-label^="Add Mookie"]'
      )!
      await act(async () => {
        add.click()
      })
      await settle(400)
      expect(order()).includes('Mookie')
      await click('Save Rosters')
      await settle(100)
      net.offline = false
      net.refuseLineups = REFUSAL
      await drain()
      expect(heldMessage()).equals(`Not sent: ${REFUSAL}`)
      await socket.plays()
      await settle(100)
      expect(order()).includes('Mookie')
      const players = [...document.querySelectorAll('[aria-label*="Mookie"]')]
        .map(each => each.getAttribute('aria-label')!)
        .filter(label => /^(Add|Remove) /.test(label))
      expect(players).has.length(1)
      expect(players[0]).match(/^Remove /)
    })

    it(
      'keeps the batting order when anybody is switched off under a refused lineup that names a player by both his ids, and puts him back on the bench once (U5)',
      steadily(async () => {
        const phone = await coached(false)
        const { net, socket, drain } = phone
        net.offline = true
        await click('Roster')
        await click('Create Player')
        await input('First Name', 'Mookie')
        await input('Last Name', 'Betts')
        await click('Create Player')
        await settle(400)
        await click('Lineup')
        await click('Add Mookie B to Lineup')
        await settle(400)
        await click('Save Rosters')
        await settle(100)
        net.offline = false
        net.refuseLineups = REFUSAL
        await drain()
        expect(heldMessage()).equals(`Not sent: ${REFUSAL}`)
        await socket.plays()
        await settle(100)
        const mine = order()
        expect(mine).includes('Mookie')
        await flip(14)
        const left = without(mine, 'Player 5')
        expect(order()).equals(left)
        await flip(SERVER_GUMBO)
        const gone = left.replace(/ Mookie [^P]*$/, '')
        expect(gone, left).not.equals(left)
        expect(order()).equals(gone)
        expect(document.querySelector('[aria-label^="Add Mookie"]')).equals(
          null
        )
        await flip(SERVER_GUMBO)
        expect(order()).equals(gone)
        expect(
          document.querySelectorAll('[aria-label^="Add Mookie"]')
        ).has.length(1)
      })
    )

    it('reads the game as it is once its own lineup has landed, though the other side’s is refused', async function () {
      const phone = await coached()
      const { client, net, rows, socket, drain } = phone
      // His own save is taken, and every one after it refused.
      const taken = net.lineupSaved!
      net.lineupSaved = async body => {
        net.refuseLineups = REFUSAL
        return await taken(body)
      }
      net.offline = true
      await moveLeadoff()
      await click('Save Rosters')
      await settle(50)
      await act(async () => {
        await client.saveLineups(
          'g1',
          {
            side: 'away',
            base: 'lineups-1',
            players: [{ gumboId: 1, fullName: 'Player 1', jersey: '1' }],
            battingOrder: [0],
            defense: { P: 0 },
            changedAt: '2026-10-22T18:00:00.000Z'
          },
          { background: true }
        )
      })
      expect(await rows()).has.length(2)
      net.offline = false
      await drain()
      expect((await rows()).map(row => row.state)).deep.equals(['dead'])
      // Another device changes this side's order, and the server has it.
      const theirs = [
        ...phone.game().liveData.boxscore.teams.home.battingOrder
      ].reverse()
      await phone.elsewhere({
        type: 'lineup',
        kind: 'battingOrder',
        side: 'home',
        order: theirs
      })
      const before = order()
      await socket.lineups('another-device')
      await settle(100)
      expect(order()).not.equals(before)
      expect(order().startsWith(`Player ${theirs[0] - 9} `)).equals(true)
    })

    it('lights no Save for the coach’s own lineup while the server refuses it', async function () {
      const phone = await keepingPhone(false)
      const { client, net, drain } = phone
      const rows = [...scoringRoster(10)].reverse()
      const person = (
        row: RosterEntry
      ): { gumboId: number; name: string; jersey: string } => ({
        gumboId: row.gumboId!,
        name: row.shortName,
        jersey: row.jersey ?? ''
      })
      client.defaultLineup = async () => ({
        lineup: {
          batters: rows.map(person),
          defense: Object.fromEntries(
            POSITIONS.map((position, at) => [position, person(rows[at])])
          ) as Lineup['defense']
        },
        fromGameId: 'earlier',
        setAt: '2026-01-01T00:00:00.000Z'
      })
      await phone.elsewhere({
        type: 'lineup',
        kind: 'roster',
        setup: setupOf(phone.game()),
        unseen: ['home']
      })
      await openCoach(phone)
      const lit = (): boolean =>
        document
          .querySelector('[aria-label="Save Rosters"]')
          ?.getAttribute('aria-disabled') !== 'true'
      expect(lit(), 'his default waits').equals(true)
      net.refuseLineups = REFUSAL
      await click('Save Rosters')
      await drain()
      expect(heldMessage()).equals(`Not sent: ${REFUSAL}`)
      await phone.socket.plays()
      await settle(100)
      expect(lit(), 'saved already').equals(false)
    })

    /** How often the screen asked for the game's lineups, from now on. */
    function lineupReads(client: CachingClient): () => number {
      let count = 0
      const gameLineups = client.gameLineups.bind(client)
      client.gameLineups = async (...asked) => {
        count++
        return await gameLineups(...asked)
      }
      return () => count
    }

    it('reads the game once for all the saves and Cancels that waited for the signal', async function () {
      const { client, net, rows, drain } = await coached()
      net.offline = true
      for (let save = 0; save < 3; save++) {
        await moveLeadoff()
        await click('Save Rosters')
        await settle(50)
      }
      await moveLeadoff()
      await click('Cancel')
      await settle(50)
      expect(await rows()).has.length(3)
      const mine = order()
      const reads = lineupReads(client)
      net.offline = false
      const drawn = await ordersDrawn(drain)
      expect(await rows()).deep.equals([])
      expect(reads()).equals(1)
      expect(drawn).deep.equals([mine])
    })

    it('reads the game no more than once for a play and once for the Cancels, after edits under a waiting save', async function () {
      const { client, net, socket, drain } = await coached()
      net.offline = true
      const mine = await moveLeadoff()
      await click('Save Rosters')
      await settle(50)
      await socket.plays()
      for (let edit = 0; edit < 2; edit++) {
        await moveLeadoff()
        await click('Cancel')
        await settle(50)
      }
      const reads = lineupReads(client)
      net.offline = false
      await drain()
      expect(reads()).equals(2)
      expect(order()).equals(mine)
    })

    it('still reads the game when a player is added while the read waits', async function () {
      const { client, hold, drain } = await coached()
      const server = gate()
      hold(server.wait)
      await moveLeadoff()
      await click('Save Rosters')
      await settle(50)
      const reads = lineupReads(client)
      await click('Roster')
      await click('Create Player')
      await input('First Name', 'Mookie')
      await input('Last Name', 'Betts')
      await click('Create Player')
      await settle(50)
      expect(reads(), 'read before the server has it').equals(0)
      server.open()
      await drain()
      expect(reads(), 'read after it').greaterThan(0)
    })

    it('reads nothing for a screen left while its save waits', async function () {
      const { net, rows, reads, drain } = await coached()
      net.offline = true
      await moveLeadoff()
      await click('Save Rosters')
      await settle(50)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      net.offline = false
      const from = net.requested.length
      await drain()
      expect(await rows()).deep.equals([])
      expect(reads(from)).equals(0)
    })

    it('stages nothing again of a dictated lineup change cancelled before the server’s game is read behind it', async function () {
      const { client, net, socket, elsewhere } = await keepingPhone()
      await open(client, socket)
      const late = gate()
      net.lateRead = { path: EVENTS, until: late.wait }
      // Another device's order, so that read differs from this screen's game.
      await elsewhere({
        type: 'lineup',
        kind: 'battingOrder',
        side: 'home',
        order: [11, 10, 12, 13, 14, 15, 16, 17, 18]
      })
      const lit = (): boolean =>
        document
          .querySelector('[aria-label="Save Rosters"]')
          ?.getAttribute('aria-disabled') !== 'true'
      await act(async () => {
        dictateTo(
          [...document.body.querySelectorAll<HTMLElement>('div')].find(host =>
            Object.keys(host).some(key => key.startsWith('__reactContainer$'))
          )!,
          'Number 2 pitches',
          [],
          [
            {
              type: 'setPositions',
              places: [{ player: { jersey: '2' }, position: 'P' }]
            }
          ]
        )
      })
      await settle(400)
      expect(lit(), 'staged').equals(true)
      await click('Cancel')
      await settle(400)
      expect(lit(), 'cancelled').equals(false)
      late.open()
      await settle(400)
      expect(lit(), 'after the late read').equals(false)
    })

    it('never draws the order a scorer’s Save Rosters replaced, for plays heard while it is out', async function () {
      const { client, net, socket, reads, drain } = await keepingPhone()
      const lineup = async (): Promise<void> => {
        await click('Open scoring menu')
        await click('Set Team Rosters')
        await click('Lineup')
      }
      await open(client, socket)
      await lineup()
      const mine = await moveLeadoff()
      const server = gate()
      net.holdPlays = server.wait
      await click('Save Rosters')
      await settle(50)
      const from = net.requested.length
      const drawn = await ordersDrawn(async () => {
        await lineup()
        await socket.plays()
        await settle(100)
        server.open()
        await drain()
        await socket.plays()
        await settle(100)
      })
      expect(reads(from), 'the game read meanwhile').greaterThan(0)
      expect(drawn).deep.equals([mine])
    })
  })

  describe('a player made on this phone, by whichever of his ids', function () {
    onSteadyClock()
    const landedId = userIdOfGumbo(SERVER_GUMBO)
    const NOT_THERE = 'This player is not on this team’s roster.'
    const NO_GUARDIANS = 'Cannot load the guardians.'
    type Prepared = Awaited<ReturnType<typeof preparedPhone>>

    /** His cards on the Roster tab, by their labels. */
    const cards = (): string[] =>
      [
        ...document.querySelectorAll(
          '[data-testid="Edit roster players"] [aria-label^="Mookie B"]'
        )
      ].map(node => node.getAttribute('aria-label')!)
    /** The one badge of his card, which stays the same view. */
    const badge = (): Element => {
      expect(cards()).has.length(1)
      const card = document.querySelector(`[aria-label="${cards()[0]}"]`)!
      return card.querySelector('[data-testid^="Jersey badge "]')!
    }
    const rows = (label: string): number =>
      document.querySelectorAll(`[aria-label="${label}"]`).length

    async function create(): Promise<void> {
      await click('Roster')
      await click('Create Player')
      await input('First Name', 'Mookie')
      await input('Last Name', 'Betts')
      await input('Jersey Number', '7')
      await click('Create Player')
      await settle(400)
      expect(cards()).has.length(1)
    }
    async function land({ client, net, rows }: Prepared): Promise<void> {
      net.offline = false
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(100)
      expect(await rows()).deep.equals([])
    }

    interface Scorer {
      /** Whom each card opened: his id, his name and his team. */
      edits: string[][]
      /** Player Settings closed on the screen: the rosters are read again. */
      refresh: () => Promise<void>
      /** Another page over the screen, or gone from it. */
      cover: (covered: boolean) => Promise<void>
    }
    async function scorer({ client }: Prepared): Promise<Scorer> {
      const source = new ServerScoringSource(
        client,
        new ServerClock(async () => await client.serverTime(), memoryStorage())
      )
      const edits: string[][] = []
      let reread: () => void = () => undefined
      const onRefresh = (refresh: () => void): (() => void) => {
        reread = refresh
        return () => undefined
      }
      let setCover: (covered: boolean) => void = () => undefined
      const Host = (): React.ReactElement => {
        const [covered, setCovered] = React.useState(false)
        setCover = setCovered
        return (
          <ThemeProvider>
            <ScoringScreen
              client={client}
              gameId="g1"
              userId="usr_scorer"
              source={source}
              active={!covered}
              onExit={() => undefined}
              onEditPlayer={(...asked) => {
                edits.push(asked)
              }}
              onSettingsRefresh={onRefresh}
            />
          </ThemeProvider>
        )
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Host />)
      })
      await settle(50)
      return {
        edits,
        refresh: async () => {
          await act(async () => {
            reread()
          })
          await settle(500)
        },
        cover: async covered => {
          await act(async () => {
            setCover(covered)
          })
          await settle(500)
        }
      }
    }
    async function rosters(): Promise<void> {
      await click('Open scoring menu')
      await click('Set Team Rosters')
      await settle(50)
    }

    /** Add Existing Player finds him, by the server's id, and somebody else. */
    function findable(client: CachingClient): void {
      client.rosterCandidates = async () =>
        [
          [SERVER_GUMBO, 'Mookie B'],
          [77, 'Aaron J']
        ].map(([gumboId, shortName]) => ({
          userId: userIdOfGumbo(Number(gumboId)),
          gumboId: Number(gumboId),
          externalIds: [],
          shortName: String(shortName),
          shortParts: { first: String(shortName).slice(0, -2), last: 'B' },
          avatarUrl: null,
          bats: null,
          throws: null,
          teams: [],
          affiliations: '',
          tier: 'mine' as const
        }))
    }

    async function coach({ client }: Prepared): Promise<void> {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GestureHandlerRootView>
              <CoachGameScreen
                client={client}
                gameId="g1"
                teamId="home"
                onExit={() => undefined}
              />
            </GestureHandlerRootView>
          </ThemeProvider>
        )
      })
      for (let i = 0; i < 100 && !hasLabel('Save Rosters'); i++)
        await settle(10)
    }

    it('opens from his card on the scoring screen by the id the server knows, once it has one, in one card that stays (U5, U6)', async function () {
      const phone = await preparedPhone()
      const { client, net } = phone
      net.offline = true
      const { edits, refresh } = await scorer(phone)
      await rosters()
      await create()
      const his = badge()
      await click(cards()[0])
      const [[temporary, name, team]] = edits
      expect([name, team]).deep.equals(['Mookie B', 'away'])
      expect(temporary).not.equals(landedId)
      await land(phone)
      await click(cards()[0])
      expect(edits[1]).deep.equals([landedId, 'Mookie B', 'away'])
      expect(badge()).equals(his)
      // A page opened before he landed saves him by the phone's id still.
      await act(async () => {
        await client.setPlayerSettings('away', temporary, { jersey: '42' })
      })
      await refresh()
      expect(cards()).has.length(1)
      expect(cards()[0]).includes('jersey 42')
      expect(badge()).equals(his)

      // Add Existing Player leaves him out: he is in the game.
      findable(client)
      const restoreRects = measureBoxes()
      try {
        await click('Add Existing Player')
        await settle(500)
        expect(hasLabel('Choose Aaron J')).equals(true)
        expect(hasLabel('Choose Mookie B')).equals(false)
        await click('Cancel')
        await settle(400)
      } finally {
        restoreRects()
      }

      // Every tab has him once, with the jersey read.
      await click('Lineup')
      const labels = (start: string): string[] =>
        [...document.querySelectorAll(`[aria-label^="${start}"]`)].map(node =>
          node.getAttribute('aria-label')!
        )
      expect(labels('Add Mookie')).has.length(1)
      await click(labels('Add Mookie')[0])
      await settle(400)
      expect(labels('Reorder Mookie')).has.length(1)
      expect(labels('Add Mookie')).deep.equals([])
      const batting = [
        ...document.querySelectorAll('[data-roster-target^="lineup-"]')
      ].filter(node => String(node.textContent).includes('Mookie'))
      expect(batting).has.length(1)
      expect(batting[0].textContent).includes('#42')
      const from = net.posts.length
      await click('Save Rosters')
      await settle()
      await act(async () => {
        await client.drainOutbox()
      })
      const sent = JSON.stringify(net.posts.slice(from))
      expect(sent).includes(String(SERVER_GUMBO))
      expect(sent).not.includes(temporary)
    })

    it('keeps his one card on the scoring screen through Cancel, a page over it, and the rosters opened again, and loses it once he is off the team (U6)', async function () {
      const phone = await preparedPhone()
      phone.net.offline = true
      const { refresh, cover } = await scorer(phone)
      await rosters()
      await create()
      const his = badge()
      await click('Cancel')
      await settle(400)
      await click('Roster')
      expect(cards()).has.length(1)
      expect(badge(), 'after Cancel').equals(his)
      await land(phone)
      expect(badge(), 'landed').equals(his)
      await cover(true)
      await cover(false)
      expect(badge(), 'back from a page').equals(his)
      await click('Back')
      await settle(400)
      await rosters()
      await click('Roster')
      expect(cards(), 'opened again').has.length(1)
      phone.net.playersLeft = true
      await refresh()
      await settle(500)
      expect(cards(), 'off the team').deep.equals([])
    })

    it('keeps the one card of an existing player added on the scoring screen through Cancel and as his add lands, and offers him no more (U6)', async function () {
      const phone = await preparedPhone()
      const { client, net } = phone
      const { edits } = await scorer(phone)
      await rosters()
      await click('Roster')
      findable(client)
      const restoreRects = measureBoxes()
      try {
        await click('Add Existing Player')
        await settle(500)
        await click('Choose Mookie B')
        await settle(400)
        net.offline = true
        await input('Jersey Number', '7')
        await click('Add to Roster')
        await settle(500)
      } finally {
        restoreRects()
      }
      const his = badge()
      expect(cards()[0]).includes('jersey 7')
      // Cancel takes the draft back; he is on the team all the same.
      await click('Cancel')
      await settle(400)
      await click('Roster')
      expect(badge(), 'after Cancel').equals(his)
      await click(cards()[0])
      await land(phone)
      expect(badge(), 'landed').equals(his)
      await click(cards()[0])
      expect(edits).deep.equals([
        [landedId, 'Mookie B', 'away'],
        [landedId, 'Mookie B', 'away']
      ])
      const again = measureBoxes()
      try {
        await click('Add Existing Player')
        await settle(500)
        expect(hasLabel('Choose Aaron J')).equals(true)
        expect(hasLabel('Choose Mookie B')).equals(false)
      } finally {
        again()
      }
    })

    it('reads his guardians as he lands with his settings open on Coach Game, and keeps the jersey typed', async function () {
      const phone = await preparedPhone(undefined, false)
      phone.net.offline = true
      await coach(phone)
      await create()
      await click(cards()[0])
      await settle(400)
      expect(document.body.textContent).includes(NO_GUARDIANS)
      await input('Jersey number', '42')
      await land(phone)
      await settle(400)
      expect(document.body.textContent).not.includes(NO_GUARDIANS)
      expect(document.body.textContent).includes('Nobody is linked yet.')
      expect(
        document.querySelector<HTMLInputElement>(
          '[aria-label="Jersey number"]'
        )!.value
      ).equals('42')
    })

    it('shows on his card what was saved on Coach Game while he waited, though he lands before the save is answered', async function () {
      const phone = await preparedPhone(undefined, false)
      const { client, net } = phone
      net.offline = true
      await coach(phone)
      await create()
      await click(cards()[0])
      await settle(400)
      const save = client.setPlayerSettings.bind(client)
      let send: () => void = () => undefined
      const held = new Promise<void>(resolve => {
        send = resolve
      })
      client.setPlayerSettings = async (...asked) => {
        await held
        return await save(...asked)
      }
      await input('Jersey number', '42')
      await click('Save')
      await land(phone)
      expect(cards()[0], 'as he landed').includes('jersey 7')
      send()
      await settle(100)
      expect(document.body.textContent).includes('Saved.')
      await click('Cancel')
      await settle(400)
      expect(cards()).has.length(1)
      expect(cards()[0]).includes('jersey 42')
    })

    describe('in Coach Game’s plan', function () {
      /** The plan's cells of inning 1, in batting order. */
      const firstInning = (): HTMLElement[] => [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid^="Plan cell "][data-testid$="-1"]'
        )
      ]
      /** What a cell says, without what still fades out under it. */
      const said = (cell: HTMLElement): string => {
        const drawn = cell.cloneNode(true) as HTMLElement
        for (const gone of drawn.querySelectorAll('[aria-hidden="true"]'))
          gone.remove()
        return drawn.textContent ?? ''
      }
      async function type(cell: HTMLElement, key: string): Promise<void> {
        await act(async () => {
          cell.click()
        })
        await settle()
        const grid = document.querySelector<HTMLElement>(
          '[data-testid="Plan grid"]'
        )!
        await act(async () => {
          grid.dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key,
              bubbles: true,
              cancelable: true
            })
          )
        })
        await act(async () => {
          grid.blur()
        })
        await settle()
      }
      /**
       * Puts him last in the order, and in the plan's inning 1 at RF, with the
       * leadoff pitching: a plan with no pitcher sets no defence.
       */
      async function planHim(): Promise<void> {
        await click('Lineup')
        await click('Add Mookie B to Lineup')
        await settle(400)
        await click('Plan')
        await settle(400)
        await type(firstInning()[0], 'p')
        await type(firstInning().at(-1)!, 'r')
      }
      const saveIsOff = (): boolean =>
        document
          .querySelector('[aria-label="Save Rosters"]')!
          .getAttribute('aria-disabled') === 'true'
      /** His rows of the last plan the server took: his id and inning 1. */
      const hisRows = ({ net }: Prepared): unknown[] =>
        net.plans
          .at(-1)!
          .rows.filter(({ player }) => player.fullName.startsWith('Mookie'))
          .map(({ player, cells }) => [player.gumboId, cells[0]])
      /** Who the last lineup the server took has at RF. */
      const atRightField = ({ net }: Prepared): number => {
        const { body } = net.posts
          .filter(post => post.path.endsWith('/lineups'))
          .at(-1)!
        return (body.players as Array<{ gumboId: number }>)[
          (body.defense as Record<string, number>).RF
        ].gumboId
      }
      /** Makes him with no signal before the screen opens, and lands him. */
      async function madeEarlier(phone: Prepared): Promise<void> {
        phone.net.offline = true
        await phone.client.createRosterPlayer(
          'home',
          {
            firstName: 'Mookie',
            lastName: 'Betts',
            jersey: '7',
            bats: 'right',
            throws: 'right',
            positions: []
          },
          { background: true }
        )
        await land(phone)
      }
      async function drained({ client }: Prepared): Promise<void> {
        await act(async () => {
          await client.drainOutbox()
        })
        await settle(100)
      }

      it('is saved by the server’s id where he was created and planned in one opening and has landed', async function () {
        const phone = await preparedPhone(undefined, false)
        phone.net.offline = true
        await coach(phone)
        await create()
        await planHim()
        await land(phone)
        // The plan typed before he landed keeps his cell.
        expect(saveIsOff()).equals(false)
        await click('Save Rosters')
        await settle(100)
        await drained(phone)
        expect(phone.net.plans).has.length(1)
        expect(hisRows(phone)).deep.equals([[SERVER_GUMBO, 'RF']])
        expect(atRightField(phone)).equals(SERVER_GUMBO)
        expect(saveIsOff(), 'nothing left to save').equals(true)
      })

      it('is saved by the server’s id where he landed earlier and is switched on in a game that never held him', async function () {
        const phone = await preparedPhone(undefined, false)
        const { client, net } = phone
        net.takeSwitches = true
        await madeEarlier(phone)
        await client.setRostered(
          'g1',
          { side: 'home', userId: landedId, rostered: false },
          { background: true }
        )
        await drained(phone)
        await coach(phone)
        await click('Roster')
        const control = document.querySelector<HTMLInputElement>(
          `[data-testid="Rostered ${landedId}"] input`
        )!
        expect(control.checked, 'as it opens').equals(false)
        await act(async () => {
          control.click()
        })
        await settle(50)
        await drained(phone)
        await planHim()
        await click('Save Rosters')
        await settle(100)
        await drained(phone)
        expect(hisRows(phone)).deep.equals([[SERVER_GUMBO, 'RF']])
        expect(atRightField(phone)).equals(SERVER_GUMBO)
        expect(saveIsOff(), 'nothing left to save').equals(true)
      })

      it('is not sent while his create still waits, says so, and is saved once he has landed', async function () {
        const phone = await preparedPhone(undefined, false)
        const { net } = phone
        net.offline = true
        await coach(phone)
        await create()
        await planHim()
        let take: () => void = () => undefined
        net.holdCreates = new Promise<void>(resolve => {
          take = resolve
        })
        net.offline = false
        // The server here lists no saved lineup: with the read again refused,
        // the order stays as he saved it.
        net.refused.set('/games/g1/lineups', 503)
        await click('Save Rosters')
        await settle(100)
        expect(net.plans).deep.equals([])
        expectFailed(lstrings.coach_save_failed)
        expect(saveIsOff(), 'still to be saved').equals(false)
        take()
        await land(phone)
        await click('Save Rosters')
        await settle(100)
        await drained(phone)
        expect(hisRows(phone)).deep.equals([[SERVER_GUMBO, 'RF']])
        expect(saveIsOff(), 'nothing left to save').equals(true)
      })

      it('comes to the plan just saved where Cancel is pressed while that save is out, over one stored by his id on the phone', async function () {
        const phone = await preparedPhone(undefined, false)
        const { client, net } = phone
        await madeEarlier(phone)
        const [phoneId] = client.playersMade().keys()
        expect(phoneId).not.equals(SERVER_GUMBO)
        net.plans.push({
          enabled: true,
          innings: 5,
          rows: [
            {
              player: {
                gumboId: phoneId,
                fullName: 'Mookie Betts',
                jersey: '7'
              },
              cells: ['RF', '', '', '', '']
            }
          ]
        })
        const save = client.saveGamePlan.bind(client)
        let send: () => void = () => undefined
        const held = new Promise<void>(resolve => {
          send = resolve
        })
        client.saveGamePlan = async (...asked) => {
          await held
          return await save(...asked)
        }
        await coach(phone)
        await click('Plan')
        await settle(400)
        await type(firstInning()[0], 's')
        await click('Save Rosters')
        await click('Cancel')
        await settle(50)
        expect(said(firstInning()[0]), 'cancelled').equals('')
        send()
        await settle(100)
        expect(net.plans).has.length(2)
        expect(said(firstInning()[0]), 'as saved').equals('SS')
        expect(saveIsOff(), 'nothing left to save').equals(true)
      })
    })

    it('draws his settings though the roster asked for before he landed is answered without him after', async function () {
      const phone = await preparedPhone(undefined, false)
      const { net, document: stored } = phone
      net.offline = true
      await coach(phone)
      await create()
      net.offline = false
      let answer: () => void = () => undefined
      const path = '/teams/home/roster?includeFullNames=true'
      net.lateRead = {
        path,
        until: new Promise<void>(resolve => {
          answer = resolve
        })
      }
      await click(cards()[0])
      await settle(50)
      // That read alone: any other is answered as it comes.
      net.lateRead = undefined
      await land(phone)
      const listed = async (): Promise<boolean> =>
        (
          (await stored(fullRosterKey('home')))!.body as Array<{
            userId: string
          }>
        ).some(row => row.userId === landedId)
      expect(await listed(), 'as he landed').equals(true)
      answer()
      await settle(100)
      expect(await listed(), 'under the late answer').equals(false)
      expect(document.body.textContent).not.includes(NOT_THERE)
      await settle(1500)
      expect(document.body.textContent).not.includes(NOT_THERE)
      expect(rows('Jersey number')).equals(1)
      expect(await listed(), 'asked again').equals(true)
    })

    it('opens from his card on Coach Game while he waits and once he has landed, and is saved, switched and batted as one player (U5, U6)', async function () {
      const phone = await preparedPhone(undefined, false)
      const { client, net } = phone
      net.takeSwitches = true
      net.offline = true
      await coach(phone)
      await create()
      const his = badge()
      const open = async (): Promise<void> => {
        await click(cards()[0])
        await settle(400)
        expect(document.body.textContent).includes('— Settings')
        expect(document.body.textContent).not.includes(NOT_THERE)
        expect(rows('Jersey number')).equals(1)
      }
      await open()
      await click('Cancel')
      await settle(400)
      await land(phone)
      await open()
      await input('Jersey number', '42')
      await click('Save')
      await settle(400)
      await click('Cancel')
      await settle(400)
      expect(cards()).has.length(1)
      expect(cards()[0]).includes('jersey 42')
      expect(badge()).equals(his)

      const control = (): HTMLInputElement =>
        document.querySelector<HTMLInputElement>(
          `[data-testid="Rostered ${landedId}"] input`
        )!
      const flip = async (on: boolean): Promise<void> => {
        await act(async () => {
          control().click()
        })
        await settle(50)
        expect(control().checked, 'at once').equals(on)
        await act(async () => {
          await client.drainOutbox()
        })
        await settle(100)
        expect(control().checked, 'as answered').equals(on)
      }
      await flip(false)
      await click('Lineup')
      expect(rows('Add Mookie B to Lineup'), 'off').equals(0)
      await click('Roster')
      await flip(true)
      await click('Lineup')
      expect(rows('Add Mookie B to Lineup'), 'on again').equals(1)
      await click('Add Mookie B to Lineup')
      await settle(400)
      // Kept on the phone meanwhile: the server here lists no saved lineup.
      net.offline = true
      await click('Save Rosters')
      await settle(100)
      await click('Box Score')
      await settle(400)
      const box = document.querySelector('[data-testid="Coach box score"]')!
      expect(String(box.textContent).split('Mookie').length - 1).equals(1)
      await land(phone)
      const saved = net.posts.filter(post => post.path.endsWith('/lineups'))
      expect(
        (saved.at(-1)!.body.players as Array<{ gumboId: number }>).filter(
          player => player.gumboId === SERVER_GUMBO
        )
      ).has.length(1)
    })
  })

  it('says on the scoring screen when another device changed a lineup queued here later (newer)', async function () {
    const { client, net } = await preparedPhone()
    await open(client)
    net.offline = true
    await client.saveLineups(
      'g1',
      {
        side: 'home',
        base: 'lineups-1',
        players: [{ gumboId: 10, fullName: 'Player 10', jersey: '10' }],
        battingOrder: [0],
        defense: { P: 0 },
        changedAt: '2026-10-22T18:00:00.000Z'
      },
      { background: true }
    )
    net.offline = false
    net.newer = true
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    await settle(50)
    expect(document.body.textContent).includes(NEWER_LINEUP_MESSAGE)
  })
  it('reconciles a mounted scorer after the rejected offline queue finally lands', async () => {
    const { client, net, rows } = await preparedPhone()
    await open(client)
    net.offline = true
    await click('Called Strike')
    await settle(80)
    expect(await rows()).has.length.greaterThan(0)
    expect(document.body.textContent).includes('1 balls 1 strikes')
    // Reconnect reads can still see the optimistic document. No peer write
    // or reload follows the rejection; the landing must wake the screen.
    expect((await client.gameEvents('g1')).currentPlay?.count).deep.include({
      strikes: 1
    })
    net.offline = false
    net.superseded = true
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    await settle(100)
    expect(await rows()).has.length(0)
    expect(document.body.textContent).includes('1 balls 0 strikes')
  })

  describe('Reset and Swap once another scorer scored (#920)', function () {
    const swapRow = async (
      rows: () => Promise<Array<Record<string, unknown>>>
    ): Promise<unknown[]> =>
      (await rows()).map(row => [row.path, row.state, row.message])
    const HELD = [['/games/g1/swap-sides', 'dead', PLAYS_CHANGED]]

    /** Another scorer's strike is taken, with nothing said to this phone. */
    async function peerStrikes(
      phone: Awaited<ReturnType<typeof preparedPhone>>
    ): Promise<void> {
      const { first, stored, net } = phone
      first.apply({ type: 'pitch', call: 'C' })
      await first.flush()
      const { offline } = net
      net.offline = false
      const answer = await net.fetch('http://x/api/v1/games/g1/events', {
        method: 'POST',
        body: JSON.stringify({
          plays: [],
          remove: [],
          currentPlay: playForWire(stored.games.get('g1')!.currentPlay, {
            away: { id: gameFixture.awayTeamId },
            home: { id: gameFixture.homeTeamId }
          }),
          scoringMutation: { at: 5, id: 'peer', revision: 0, frontier: 0 }
        })
      })
      expect(answer.status).equals(200)
      net.offline = offline
    }
    async function openSwap(): Promise<void> {
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
    }
    async function signalBack(client: CachingClient): Promise<void> {
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(100)
    }
    /** Held with nothing sent; Use Server's Copy then shows their strike. */
    async function expectHeld(
      phone: Awaited<ReturnType<typeof preparedPhone>>
    ): Promise<void> {
      const { net, rows } = phone
      expect(await swapRow(rows)).deep.equals(HELD)
      expect(net.writes).not.includes('POST /games/g1/swap-sides')
      expect(
        document.querySelector('[data-testid="heldGameMessage"]')?.textContent
      ).equals(`Not sent: ${PLAYS_CHANGED}`)
      await click('Unsent changes')
      await click(USE_SERVER_COPY)
      for (let i = 0; i < 100 && hasLabel(USE_SERVER_COPY); i++) await settle()
      await settle(200)
      expect(await rows()).deep.equals([])
      expect(document.body.textContent).includes('1 balls 1 strikes')
    }

    it('keeps their strike when it was made while this phone had no signal, and says why', async function () {
      const phone = await preparedPhone()
      const { client, net } = phone
      await open(client)
      net.offline = true
      await openSwap()
      await click('Reset and Swap')
      await settle(100)
      await peerStrikes(phone)
      net.offline = false
      await signalBack(client)
      await expectHeld(phone)
    })

    it('keeps their strike when it beat this phone’s pitch with the sheet open, and the screen had not shown it', async function () {
      const phone = await preparedPhone()
      const { client, net, rows } = phone
      await open(client)
      net.offline = true
      await click('Ball')
      await settle(80)
      await openSwap()
      await peerStrikes(phone)
      net.offline = false
      net.superseded = true
      await signalBack(client)
      expect(await rows()).deep.equals([])
      net.superseded = false
      await click('Reset and Swap')
      await settle(100)
      await signalBack(client)
      await expectHeld(phone)
    })

    for (const signal of [true, false])
      it(`goes through ${signal ? 'at once' : 'with the signal back'} when nobody else scored`, async function () {
        const { client, net, rows } = await preparedPhone()
        await open(client)
        await click('Ball')
        await settle(80)
        net.offline = !signal
        await openSwap()
        await click('Reset and Swap')
        await settle(100)
        net.offline = false
        await signalBack(client)
        expect(await rows()).deep.equals([])
        expect(net.writes.at(-1)).equals('POST /games/g1/swap-sides')
        expect(
          await (await net.fetch('http://x/api/v1/games/g1')).json()
        ).deep.include({ homeTeamId: 'away', generation: 1 })
      })
  })

  for (const reopen of [false, true])
    for (const rename of [false, true, 'refused'])
      it(`releases an unfinished thrower decision when its queued input loses (reopen=${reopen}, rename=${rename})`, async () => {
        const { client, net, rows } = await preparedPhone()
        await open(client)
        net.offline = true
        await click('More')
        await click('Batter Out — Other')
        await settle(80)
        expect(await rows()).has.length.greaterThan(0)
        if (rename !== false)
          await act(async () => {
            await client.renameGuestPlayer(
              'g1',
              userIdOfGumbo(1),
              { firstName: 'Mookie', lastName: 'Betts' },
              1
            )
          })
        expect(
          document
            .querySelector('[aria-label="Ball"]')
            ?.getAttribute('aria-disabled')
        ).equals('true')
        if (reopen) {
          await act(async () => {
            root!.unmount()
          })
          document.body.replaceChildren()
          await open(client)
          await settle(100)
        }
        net.offline = false
        net.superseded = true
        net.refuseRenames = rename === 'refused'
        client.wakeOutbox(true)
        await act(async () => {
          await client.drainOutbox()
        })
        await settle(100)
        expect(await rows()).has.length(0)
        expect(document.body.textContent).includes('1 balls 0 strikes')
        expect(
          document
            .querySelector('[aria-label="Ball"]')
            ?.getAttribute('aria-disabled')
        ).not.equals('true')
      })

  it('keeps a newer local decision when an older rejected-input notice arrives', async () => {
    const { client, net, rows } = await preparedPhone()
    const listeners = new Set<(notice: OutboxNotice) => void>()
    client.subscribeOutboxNotices = listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
    await open(client)
    net.offline = true
    await click('Called Strike')
    await settle(80)
    const rejected = (
      JSON.parse((await rows())[0].body as string) as {
        scoringMutation: ScoringMutation
      }
    ).scoringMutation
    await click('More')
    await click('Batter Out — Other')
    await settle(80)
    let reads = 0
    const events = client.gameEvents.bind(client)
    client.gameEvents = async (...args) => {
      reads++
      return await events(...args)
    }
    await act(async () => {
      for (const listener of listeners)
        listener({
          gameId: 'g1',
          message: '',
          reconcileScoring: true,
          rejectedScoring: rejected
        })
    })
    await settle(100)
    expect(reads).equals(0)
    expect(
      document
        .querySelector('[aria-label="Ball"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
  })

  it('opens the game again on the scoring screen when writes naming a player the server did not take were dropped', async function () {
    const { client } = await preparedPhone()
    const listeners = new Set<(notice: OutboxNotice) => void>()
    client.subscribeOutboxNotices = listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
    let reads = 0
    const events = client.gameEvents.bind(client)
    client.gameEvents = async (...args) => {
      reads++
      return await events(...args)
    }
    await open(client)
    const before = reads
    await act(async () => {
      for (const listener of [...listeners])
        listener({
          teamId: 'home',
          message: PENDING_APPROVAL_MESSAGE,
          reread: true
        })
    })
    await settle(100)
    expect(document.body.textContent).includes(PENDING_APPROVAL_MESSAGE)
    expect(reads, 'the game is read again').greaterThan(before)
  })

  describe('with every request held (#237)', function () {
    /** Holds every request the phone makes until `release`. */
    function holdAll(
      net: ReturnType<typeof fieldServer>,
      /** A request held is lost when let go: the phone gave it up. */
      lost = false
    ): () => void {
      let release: () => void = () => undefined
      net.dropHeld = lost
      net.hold = new Promise<void>(resolve => {
        release = resolve
      })
      return () => {
        net.hold = undefined
        release()
      }
    }
    /**
     * A phone on a link that takes every request and answers none: a write
     * sent at once is given up at the request deadline (here 20 ms) and
     * queued, and every later one queues behind it.
     */
    async function stalledPhone(): Promise<
      Awaited<ReturnType<typeof preparedPhone>> & { release: () => void }
    > {
      const phone = await preparedPhone(20)
      return { ...phone, release: holdAll(phone.net, true) }
    }
    const text = (): string => document.body.textContent ?? ''
    const disabled = (label: string): boolean => {
      const nodes = document.querySelectorAll(`[aria-label="${label}"]`)
      return (
        nodes.item(nodes.length - 1)?.getAttribute('aria-disabled') === 'true'
      )
    }
    /** Waits up to `ms` for the scoring board's count. */
    const boardWithin = async (ms: number): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end && !/\d balls/.test(text())) await settle(50)
    }
    const homeOf = (): string | undefined =>
      /Owls \d+ · Hawks \d+|Hawks \d+ · Owls \d+/.exec(text())?.[0]

    it('opens on what the phone stored, and takes pitches, undo, an override, the end of a half and a lineup change at once, each after the last', async function () {
      const { client, net, rows, release } = await stalledPhone()
      const before = net.writes.length
      await open(client)
      // Every read the open waits on is held: it opened from the phone.
      expect(text()).includes('Owls 0 · Hawks 0')
      expect(text()).includes('1 balls')
      await click('Ball')
      expect(text()).includes('2 balls')
      await click('Called Strike')
      expect(text()).includes('1 strikes')
      const undo = document
        .querySelector('[aria-label^="Undo "]')
        ?.getAttribute('aria-label')
      expect(undo).to.be.a('string')
      await click(undo!)
      expect(text()).not.includes('1 strikes')
      await click('Open scoring menu')
      await click('Overrides')
      await click('Apply Override')
      expect(hasLabel('Apply Override')).equals(false)
      await click('Open scoring menu')
      await click('End Half Inning')
      await click('Confirm End Half Inning')
      expect(hasLabel('Confirm End Half Inning')).equals(false)
      await click('Open scoring menu')
      await click('Set Team Rosters')
      expect(disabled('Create Player')).equals(false)
      await click('Create Player')
      await input('First Name', 'Mookie')
      await input('Last Name', 'Betts')
      await click('Create Player')
      await settle()
      await click('Lineup')
      await click('Add Mookie B to Lineup')
      await click('Save Rosters')
      await settle()
      expect(hasLabel('Save Rosters')).equals(false)
      await click('Ball')
      await settle(50)
      expect(text()).includes('1 balls')
      // Nothing reached the server; all of it is queued, in order.
      expect(net.writes.length).equals(before)
      const queued = await rows()
      expect(queued.length).greaterThan(3)
      release()
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(50)
      expect(await rows()).deep.equals([])
      const events = 'POST /games/g1/events'
      const queuedWrites = queued.map(
        row => `${String(row.method)} ${String(row.path)}`
      )
      const create = queuedWrites.indexOf('POST /teams/home/roster-players')
      expect(create).greaterThan(0)
      expect(new Set(queuedWrites.slice(0, create))).deep.equals(
        new Set([events])
      )
      // In order: the saves of plays queued before the player's create, each
      // on the one before, go together; the lineup change and the pitch
      // after it go alone.
      expect(net.writes.slice(before)).deep.equals([
        events,
        ...queuedWrites.slice(create)
      ])
    })

    it('opens again at once, with every request held, though the opponent’s default lineup was never stored (#358)', async function () {
      // The opponent is a team this person may not see: its default lineup
      // is refused (the server's 404, here a 403), and the phone forgets
      // what it stored of it.
      const { client, net } = await preparedPhone(3000)
      net.refused.set('/teams/away/default-lineup', 403)
      await open(client)
      expect(text()).includes('1 balls')
      await act(async () => {
        root?.unmount()
      })
      document.body.replaceChildren()
      const release = holdAll(net)
      const took = await msOfItsTimers(async () => {
        await open(client)
        // What has nothing stored is waited for a moment at most
        // (DEFAULT_LINEUP_WAIT_MS), never for the deadlines.
        await boardWithin(3000)
      })
      expect(text(), 'opened from the phone, not after the deadlines').includes(
        '1 balls'
      )
      expect(took, 'ms to open').lessThan(3000)
      release()
    })

    it('keeps a side’s lineup when its roster is not on the phone, opening at once with every request held (#358)', async function () {
      const { client, net, document: stored } = await preparedPhone(3000)
      const awayOrder = (): number[] =>
        (
          panelProps(
            document.body.firstElementChild as HTMLElement,
            'ScoringPanel'
          ) as { game: ScoringSession }
        ).game.state.liveData.boxscore.teams.away.battingOrder
      const reopen = async (): Promise<void> => {
        await act(async () => {
          root?.unmount()
        })
        document.body.replaceChildren()
        await open(client)
      }
      await open(client)
      const order = awayOrder()
      expect(order.length).greaterThan(0)
      // The away team's rosters are refused from here: the reads behind the
      // next open, and the next read ahead, forget what the phone stored.
      net.refused.set('/teams/away/roster', 403)
      net.refused.set('/teams/away/roster?includeFullNames=true', 403)
      await reopen()
      // A refused read forgets what the phone stored.
      await client.roster('away').catch(() => undefined)
      await client
        .roster('away', { includeFullNames: true })
        .catch(() => undefined)
      await settle(100)
      expect(await stored(rosterKey('away')), 'not on the phone').equals(
        undefined
      )
      expect(await stored(fullRosterKey('away'))).equals(undefined)
      const release = holdAll(net)
      const took = await msOfItsTimers(async () => {
        await reopen()
        await boardWithin(3000)
      })
      expect(text()).includes('1 balls')
      expect(took, 'ms to open').lessThan(3000)
      expect(awayOrder(), 'the lineup its records hold').deep.equals(order)
      release()
    })

    it('opens a swap of the screen’s own with a stand-in side on its new side (2.harness-review.2)', async function () {
      const { client, net } = await preparedPhone(3000)
      const reopen = async (): Promise<void> => {
        await act(async () => {
          root?.unmount()
        })
        document.body.replaceChildren()
        await open(client)
      }
      await open(client)
      // The away team's roster is not on the phone from here.
      net.refused.set('/teams/away/roster', 403)
      net.refused.set('/teams/away/roster?includeFullNames=true', 403)
      await reopen()
      // A refused read forgets what the phone stored.
      await client.roster('away').catch(() => undefined)
      await client
        .roster('away', { includeFullNames: true })
        .catch(() => undefined)
      await settle(100)
      const release = holdAll(net)
      const opens: Array<Side[] | undefined> = []
      const sourceOpen = Object.getOwnPropertyDescriptor(
        ServerScoringSource.prototype,
        'open'
      )!
      const original = sourceOpen.value as ServerScoringSource['open']
      ServerScoringSource.prototype.open = async function (
        this: ServerScoringSource,
        ...args: Parameters<ServerScoringSource['open']>
      ) {
        opens.push(args[4]?.standInSides)
        return await original.apply(this, args)
      }
      try {
        await reopen()
        await boardWithin(3000)
        await click('Open scoring menu')
        await click('Swap Home and Away')
        await settle()
        await click(
          hasLabel('Confirm Swap') ? 'Confirm Swap' : 'Reset and Swap'
        )
        await settle(100)
        expect(homeOf()).equals('Hawks 0 · Owls 0')
      } finally {
        Object.defineProperty(ServerScoringSource.prototype, 'open', sourceOpen)
        release()
      }
      // Opened on its records at away, then, swapped, at home.
      expect(opens).deep.equals([['away'], ['home']])
    })

    it('shows a pitch whose save is on its way when scoring opens again (#358)', async function () {
      const { client, net } = await preparedPhone()
      await open(client)
      expect(text()).includes('1 balls')
      let answer: () => void = () => undefined
      net.holdPlays = new Promise<void>(resolve => {
        answer = resolve
      })
      await click('Ball')
      expect(text()).includes('2 balls')
      await act(async () => {
        root?.unmount()
      })
      document.body.replaceChildren()
      await open(client)
      expect(text(), 'the pitch on its way').includes('2 balls')
      await click('Called Strike')
      expect(text()).includes('1 strikes')
      net.holdPlays = undefined
      answer()
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(50)
      expect(text()).includes('2 balls')
      expect(text()).includes('1 strikes')
    })

    /** A phone that has never opened g1: nothing of it stored. */
    async function neverStored(
      requestDeadlineMs?: number
    ): Promise<Awaited<ReturnType<typeof preparedPhone>>> {
      const phone = await preparedPhone(requestDeadlineMs)
      await sql(executors.at(-1)!, 'DELETE FROM documents')
      return phone
    }
    const loading = (): boolean =>
      document.querySelector('[aria-label="Loading game"]') != null

    it('reads a game never stored on this phone first: Loading game while the server is held, then the board once it answers (#358)', async function () {
      const { client, net } = await neverStored(3000)
      const release = holdAll(net)
      await open(client)
      await settle(100)
      expect(loading(), 'the one allowed wait').equals(true)
      expect(text()).not.includes('balls')
      release()
      await boardWithin(3000)
      expect(text()).includes('1 balls')
    })

    it('says "Unable to load scoring." with Retry for a game never stored on this phone, offline (#358)', async function () {
      const { client, net } = await neverStored()
      net.offline = true
      const started = Date.now()
      await open(client)
      const end = Date.now() + 3000
      while (Date.now() < end && !text().includes('Unable to load scoring.'))
        await settle(50)
      expect(text()).includes('Unable to load scoring.')
      expect(Date.now() - started, 'no deadline waited').lessThan(3000)
      expect(hasLabel('Retry loading scoring')).equals(true)
      net.offline = false
      await click('Retry loading scoring')
      await boardWithin(3000)
      expect(text()).includes('1 balls')
    })

    it('closes Confirm Swap at once, shows the exchanged sides and takes the next pitch, and sends the pitches and the swap in order once let go', async function () {
      const { client, net, rows } = await preparedPhone()
      const release = holdAll(net)
      const before = net.writes.length
      await open(client)
      expect(homeOf()).equals('Owls 0 · Hawks 0')
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      // A pitch is in: the swap resets the game.
      expect(disabled('Reset and Swap')).equals(false)
      await click('Reset and Swap')
      expect(hasLabel('Reset and Swap')).equals(false)
      await settle(100)
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      expect(text()).includes(
        'Home and away were swapped and the game was reset.'
      )
      expect(text()).includes('0 balls')
      await click('Ball')
      await settle(50)
      expect(text()).includes('1 balls')
      // Then a second swap, before the first pitch on the new sides counts.
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      const label = hasLabel('Confirm Swap') ? 'Confirm Swap' : 'Reset and Swap'
      await click(label)
      expect(hasLabel(label)).equals(false)
      await settle(100)
      expect(homeOf()).equals('Owls 0 · Hawks 0')
      await click('Ball')
      await settle(50)
      expect(net.writes.length).equals(before)
      const queued = (await rows()).map(row => String(row.path))
      expect(queued.filter(path => path.endsWith('/swap-sides'))).length(2)
      release()
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(100)
      expect(await rows()).deep.equals([])
      // In the order they were entered, each swap behind the plays before it.
      expect(net.writes.slice(before)).deep.equals(
        queued.map(path => `POST ${path}`)
      )
      expect(
        await (await net.fetch('http://x/api/v1/games/g1')).json()
      ).deep.include({ homeTeamId: 'home' })
    })

    it("keeps Set Team Rosters open when the server tells of the phone's own swap while a later one is still queued", async function () {
      const { client, release } = await stalledPhone()
      const listeners: Array<(event: GameSocketEvent) => void> = []
      const socket: GameChanges = {
        subscribe: (_gameId, listener) => {
          listeners.push(listener)
          return () => undefined
        }
      }

      await open(client, socket)
      expect(homeOf()).equals('Owls 0 · Hawks 0')
      // Two swaps, each behind a pitch: both queued on the phone.
      for (const expected of ['Hawks 0 · Owls 0', 'Owls 0 · Hawks 0']) {
        await click('Ball')
        await settle(50)
        await click('Open scoring menu')
        await click('Swap Home and Away')
        await settle()
        await click(
          hasLabel('Confirm Swap') ? 'Confirm Swap' : 'Reset and Swap'
        )
        await settle(100)
        expect(homeOf()).equals(expected)
      }
      await click('Open scoring menu')
      await click('Set Team Rosters')
      await settle(50)
      expect(hasLabel('Save Rosters')).equals(true)
      // The server took the first swap: it tells of the game as that left
      // it, one generation on, while the second is still on the phone.
      const firstSwapLanded: GameSocketEvent = {
        type: 'change',
        gameId: 'g1',
        kind: 'game',
        at: new Date().toISOString(),
        data: {
          status: 'inProgress',
          awayScore: 0,
          homeScore: 0,
          homeTeamId: 'away',
          awayTeamId: 'home',
          generation: 1
        }
      }
      await act(async () => {
        for (const listener of listeners) listener(firstSwapLanded)
      })
      await settle(100)
      expect(hasLabel('Save Rosters')).equals(true)
      expect(text()).not.includes('This game was reset')
      release()
    })

    /** `client.game` answered only after `ms`, as a phone's slow open would. */
    function slowGame(client: CachingClient, ms: number): void {
      const original = client.game.bind(client)
      ;(client as unknown as { game: typeof client.game }).game = async (
        ...args: Parameters<typeof client.game>
      ) => {
        await new Promise(resolve => setTimeout(resolve, ms))
        return await original(...args)
      }
    }
    /**
     * What the screen shows after each change to the page, however briefly:
     * whether the swap sheet is up, the score line, the balls, and whether
     * it says Loading game.
     */
    function watchDraws(): {
      draws: Array<{
        sheet: boolean
        home?: string
        balls?: string
        loading: boolean
      }>
      stop: () => void
    } {
      const draws: ReturnType<typeof watchDraws>['draws'] = []
      const take = (): void => {
        draws.push({
          sheet: hasLabel('Reset and Swap'),
          home: homeOf(),
          balls: /\d+ balls/.exec(text())?.[0],
          loading: hasLabel('Loading game')
        })
      }
      const observer = new MutationObserver(take)
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true
      })
      return {
        draws,
        stop: () => {
          if (observer.takeRecords().length > 0) take()
          observer.disconnect()
        }
      }
    }
    /** The plays and writes the server holds once the phone has sent all. */
    async function drained(
      client: CachingClient,
      net: ReturnType<typeof fieldServer>,
      release: () => void
    ): Promise<{ plays: number; writes: string[] }> {
      release()
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(50)
      const events = (await (
        await net.fetch('http://x/api/v1/games/g1/events')
      ).json()) as { plays: unknown[]; currentPlay: unknown }
      return {
        plays: events.plays.length + (events.currentPlay == null ? 0 : 1),
        writes: net.writes
      }
    }

    it('draws the swapped game in the same draw that takes the sheet away, with every request held and the game read slow: never Loading game, never an empty stage', async function () {
      const { client, net } = await preparedPhone()
      holdAll(net)
      const before = net.writes.length
      await open(client)
      expect(homeOf()).equals('Owls 0 · Hawks 0')
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      // A read of the game would hold the reopen for most of a second.
      slowGame(client, 800)
      const watched = watchDraws()
      try {
        await click('Reset and Swap')
        await settle(100)
      } finally {
        watched.stop()
      }
      const gone = watched.draws.findIndex(draw => !draw.sheet)
      expect(gone, 'the sheet went').not.equals(-1)
      // The first draw without the sheet is the swapped game, and every
      // draw from the tap on has a scoreboard and no loading view.
      expect(watched.draws[gone].home).equals('Hawks 0 · Owls 0')
      expect(watched.draws.filter(draw => draw.loading)).deep.equals([])
      expect(watched.draws.filter(draw => draw.home == null)).deep.equals([])
      expect(watched.draws.slice(gone).map(draw => draw.home)).deep.equals(
        watched.draws.slice(gone).map(() => 'Hawks 0 · Owls 0')
      )
      // Well before the slow read could have answered.
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      await click('Ball')
      await settle(50)
      expect(text()).includes('1 balls')
      // Not one request answered: the swap and the reopen are the phone's.
      expect(net.writes.length).equals(before)
    })

    it('keeps the field and its scoreboard mounted through Confirm Swap, and draws the exchanged sides on that same field', async function () {
      const { client, net } = await preparedPhone()
      holdAll(net)
      await open(client)
      const host = document.body.firstElementChild as HTMLElement
      // The field as the screen opened it: with no WebGL here, the canvas's
      // own stand-in, which a field drawn again would replace.
      const fieldNode = (): Element | undefined =>
        [...document.querySelectorAll('div')].find(
          node =>
            node.childElementCount === 0 &&
            node.textContent === 'This browser cannot start 3D'
        )
      const before = fieldNode()
      expect(before, 'the field').not.equals(undefined)
      const teams = (): { away: string; home: string } => {
        const { teams } = panelProps(host, 'FieldCanvas') as {
          teams: { away: { name: string }; home: { name: string } }
        }
        return { away: teams.away.name, home: teams.home.name }
      }
      expect(teams()).deep.equals({ away: 'Owls', home: 'Hawks' })
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      await click('Reset and Swap')
      await settle(100)
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      // The same field, not one made again, and its scoreboard's teams are
      // the exchanged ones.
      expect(before!.isConnected, 'the field stayed').equals(true)
      expect(fieldNode()).equals(before)
      expect(teams()).deep.equals({ away: 'Hawks', home: 'Owls' })
      await click('Ball')
      await settle(50)
      expect(text()).includes('1 balls')
      expect(fieldNode()).equals(before)
    })

    it('opens the game a phone swap leaves with each team’s own lineup on its new side, from Reset and Swap and from Confirm Swap', async function () {
      const { client, net, document: stored } = await preparedPhone()
      holdAll(net)
      await open(client)
      const host = document.body.firstElementChild as HTMLElement
      /** Who leads off, and each side's batting order, as the screen has them. */
      const lineups = (): {
        batter: number | undefined
        away: number[]
        home: number[]
      } => {
        const { state } = (
          panelProps(host, 'ScoringPanel') as { game: ScoringSession }
        ).game
        return {
          batter: state.liveData.linescore.offense.batter?.id,
          away: state.liveData.boxscore.teams.away.battingOrder,
          home: state.liveData.boxscore.teams.home.battingOrder
        }
      }
      const owls = [1, 2, 3, 4, 5, 6, 7, 8, 9]
      const hawks = [10, 11, 12, 13, 14, 15, 16, 17, 18]
      expect(lineups()).deep.equals({ batter: 1, away: owls, home: hawks })
      // The phone holds the plays as the API carries them: by side.
      const held = (await stored(eventsKey('g1')))!.body as {
        currentPlay: { teamStation: { version: number } }
      }
      expect(held.currentPlay.teamStation.version).equals(2)
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      await click('Reset and Swap')
      await settle(100)
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      // The Hawks, away now, lead off with their own nine.
      expect(lineups()).deep.equals({ batter: 10, away: hawks, home: owls })
      // Before the first pitch on the new sides: only the sides move.
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      await click('Confirm Swap')
      await settle(100)
      expect(homeOf()).equals('Owls 0 · Hawks 0')
      expect(lineups()).deep.equals({ batter: 1, away: owls, home: hawks })
    })

    describe('a new game opened before the visitors’ roster and default lineup are read', function () {
      const BACKWARDS = [9, 8, 7, 6, 5, 4, 3, 2, 1]
      const LISTED = [1, 2, 3, 4, 5, 6, 7, 8, 9]
      const visitors: Lineup = {
        batters: BACKWARDS.map(id => ({
          gumboId: id,
          name: `Player ${id}`,
          jersey: String(id)
        })),
        defense: {
          ...(Object.fromEntries(
            POSITIONS.map(position => [position, null])
          ) as Lineup['defense']),
          P: { gumboId: 5, name: 'Player 5', jersey: '5' }
        }
      }
      interface LateGame {
        client: CachingClient
        net: ReturnType<typeof fieldServer>
        /** Which of the visitors' reads answer: the screen's, the session's. */
        answers: (which: 'none' | 'screen' | 'session' | 'all') => void
        /** Says the rosters came back from the server, and waits. */
        landed: () => Promise<void>
        /** The visitors' batting order and pitcher, and their side. */
        owls: () => { side: Side; order: number[]; pitcher: number | null }
        swap: () => Promise<void>
      }
      async function openedLate(): Promise<LateGame> {
        const { client, net } = await preparedPhone(3000, false)
        let answering: 'none' | 'screen' | 'session' | 'all' = 'none'
        let told: ((change: StoredChange) => void) | undefined
        const roster = client.roster.bind(client)
        const defaultLineup = client.defaultLineup.bind(client)
        client.roster = async (teamId, options) => {
          // The session's own reads name no options; the screen's do.
          const answered =
            answering === 'all' ||
            answering === (options == null ? 'session' : 'screen')
          if (teamId === 'away' && !answered)
            throw new HttpError('notStored', 'Not on this device yet')
          return await roster(teamId, options)
        }
        client.defaultLineup = async (teamId, options) => {
          if (teamId !== 'away') return await defaultLineup(teamId, options)
          if (answering !== 'all' && answering !== 'session')
            throw new HttpError('notStored', 'Not on this device yet')
          return { lineup: visitors, fromGameId: null, setAt: null }
        }
        client.onStoredChanged = (_gameId, listener) => {
          told = listener
          return () => undefined
        }
        await open(client)
        await boardWithin(3000)
        const teams = (): GameState['liveData']['boxscore']['teams'] =>
          (
            panelProps(
              document.body.firstElementChild as HTMLElement,
              'ScoringPanel'
            ) as { game: ScoringSession }
          ).game.state.liveData.boxscore.teams
        return {
          client,
          net,
          answers: which => {
            answering = which
          },
          landed: async () => {
            await act(async () => {
              told!('details')
            })
            await settle(100)
          },
          owls: () => {
            const side = homeOf()?.startsWith('Owls') === true ? 'away' : 'home'
            const { battingOrder, defense } = teams()[side]
            return { side, order: battingOrder, pitcher: defense.P }
          },
          swap: async () => {
            await click('Open scoring menu')
            await click('Swap Home and Away')
            await settle()
            await click('Confirm Swap')
            await settle(100)
          }
        }
      }

      it('keeps their default order and pitcher on their new side when home and away swap once they are filled (U7)', async function () {
        const { net, answers, landed, owls, swap } = await openedLate()
        expect(owls()).deep.equals({ side: 'away', order: [], pitcher: null })
        answers('all')
        await landed()
        const filled = { order: BACKWARDS, pitcher: 5 }
        expect(owls()).deep.equals({ side: 'away', ...filled })
        const release = holdAll(net)
        await swap()
        expect(owls()).deep.equals({ side: 'home', ...filled })
        release()
      })

      it('keeps them through two swaps when only the session has read their roster', async function () {
        const { net, answers, landed, owls, swap } = await openedLate()
        answers('session')
        await landed()
        const filled = { order: BACKWARDS, pitcher: 5 }
        expect(owls()).deep.equals({ side: 'away', ...filled })
        const release = holdAll(net)
        await swap()
        expect(owls()).deep.equals({ side: 'home', ...filled })
        await swap()
        expect(owls()).deep.equals({ side: 'away', ...filled })
        release()
      })

      for (const swaps of [1, 2])
        it(`fills them from their default on the next read after ${swaps === 1 ? 'a swap' : 'two swaps'} made before they were filled (U8)`, async function () {
          const { client, net, answers, landed, owls, swap } =
            await openedLate()
          // The screen's own read lists the roster; the session's fails.
          answers('screen')
          await landed()
          expect(owls().order).deep.equals([])
          const release = holdAll(net)
          for (let made = 0; made < swaps; made++) await swap()
          const side = swaps === 1 ? 'home' : 'away'
          expect(owls()).deep.equals({ side, order: LISTED, pitcher: 1 })
          answers('all')
          release()
          client.wakeOutbox(true)
          await act(async () => {
            await client.drainOutbox()
          })
          await landed()
          expect(owls()).deep.equals({ side, order: BACKWARDS, pitcher: 5 })
        })
    })

    it('leaves scoring for the event screen, painted at once from the phone, with every request held', async function () {
      const { client, net } = await preparedPhone()
      holdAll(net)
      const source = new ServerScoringSource(
        client,
        new ServerClock(async () => await client.serverTime(), memoryStorage())
      )
      function Phone(): React.ReactElement {
        const [scoring, setScoring] = React.useState(true)
        return scoring ? (
          <ScoringScreen
            client={client}
            gameId="g1"
            userId="usr_scorer"
            source={source}
            onExit={() => {
              setScoring(false)
            }}
          />
        ) : (
          <GameScreen
            client={client}
            gameId="g1"
            signedIn
            onScoreGame={() => undefined}
          />
        )
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GestureHandlerRootView>
              <Phone />
            </GestureHandlerRootView>
          </ThemeProvider>
        )
      })
      await settle(50)
      expect(homeOf()).equals('Owls 0 · Hawks 0')
      await click('Open scoring menu')
      await click('Exit Current Game')
      await settle(50)
      // The event screen, its game the phone's: no read has answered.
      expect(
        document.querySelector('[role="button"][aria-label="Score"]'),
        'the event screen, with its Score'
      ).not.equals(null)
      expect(text()).includes('Owls')
      expect(text()).includes('Hawks')
    })

    it('refuses a pitch tapped in the same tick as Confirm Swap: never shown, so never lost', async function () {
      const { client, net, rows } = await preparedPhone()
      const release = holdAll(net)
      await open(client)
      expect(text()).includes('1 balls')
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      const swap = [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-label="Reset and Swap"]'
        )
      ].at(-1)!
      const watched = watchDraws()
      try {
        await act(async () => {
          swap.click()
          // The old scorer is still on the page: its Ball takes nothing.
          ;[...document.querySelectorAll<HTMLElement>('[aria-label="Ball"]')]
            .at(-1)!
            .click()
        })
        await settle(100)
      } finally {
        watched.stop()
      }
      expect(watched.draws.some(draw => draw.balls === '2 balls')).equals(false)
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      expect(text()).not.includes('1 balls')
      expect(
        (await rows()).map(row => `${String(row.method)} ${String(row.path)}`)
      ).deep.equals(['POST /games/g1/swap-sides'])
      const server = await drained(client, net, release)
      expect(server).deep.equals({
        plays: 0,
        writes: ['POST /games/g1/swap-sides']
      })
    })

    it('queues a pitch tapped just before Confirm Swap, its save not yet made, ahead of the swap, and the server takes both in that order', async function () {
      const { client, net, rows, release } = await stalledPhone()
      await open(client)
      // The pitch, then straight to the swap: no time for its save to go.
      await click('Ball')
      expect(text()).includes('2 balls')
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await click('Reset and Swap')
      await settle(100)
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      expect(
        (await rows()).map(row => `${String(row.method)} ${String(row.path)}`)
      ).deep.equals(['POST /games/g1/events', 'POST /games/g1/swap-sides'])
      // The reset the scorer confirmed takes the pitch with the rest.
      const server = await drained(client, net, release)
      expect(server).deep.equals({
        plays: 0,
        writes: ['POST /games/g1/events', 'POST /games/g1/swap-sides']
      })
    })

    it('takes a pitch tapped as the swapped game opens on the swapped game, and sends it behind the swap', async function () {
      const { client, net, rows } = await preparedPhone()
      const release = holdAll(net)
      await open(client)
      await click('Open scoring menu')
      await click('Swap Home and Away')
      await settle()
      slowGame(client, 800)
      await click('Reset and Swap')
      await settle(20)
      // No wait on the slow read: the swapped game is the one tapped.
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      await click('Ball')
      await settle(50)
      expect(text()).includes('1 balls')
      await settle(1000)
      expect(homeOf()).equals('Hawks 0 · Owls 0')
      expect(text()).includes('1 balls')
      expect(
        (await rows()).map(row => `${String(row.method)} ${String(row.path)}`)
      ).deep.equals(['POST /games/g1/swap-sides', 'POST /games/g1/events'])
      const server = await drained(client, net, release)
      expect(server).deep.equals({
        plays: 1,
        writes: ['POST /games/g1/swap-sides', 'POST /games/g1/events']
      })
    })

    it('saves an event tag with the editor closing at once, and shows the held-game notice when the server refuses it', async function () {
      const { client, net, rows, release } = await stalledPhone()
      await open(client)
      await click('Ball')
      await settle(50)
      const undo = document.querySelector<HTMLElement>(
        '[aria-label="Undo Ball"]'
      )!
      await act(async () => {
        undo.dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
        )
        await new Promise(resolve => setTimeout(resolve, 1700))
      })
      await act(async () => {
        document.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
        )
      })
      await click('Tag event: Ball')
      // The editor comes once the history has gone.
      await settle(300)
      // The stored choices, read before, show with their read held.
      await input('New tag', 'nice eye')
      await click('Save tag')
      expect(hasLabel('New tag')).equals(false)
      await settle(50)
      expect((await rows()).map(row => String(row.method))).includes('PUT')
      expect(net.writes).deep.equals([])
      // Let go, the server refuses the tag: the game is held, and says so.
      net.refuseTags = true
      release()
      client.wakeOutbox(true)
      await act(async () => {
        await client.drainOutbox()
      })
      await settle(50)
      expect((await rows()).map(row => [row.method, row.state])).deep.equals([
        ['PUT', 'dead']
      ])
      expect(
        document.querySelector('[data-testid="heldGameMessage"]')?.textContent
      ).equals('Not sent: No such event.')
    })

    it('keeps every control on through the defensive Refresh and a dictated substitution, and leaves without waiting', async function () {
      const { client, net } = await preparedPhone()
      const release = holdAll(net)
      let exits = 0
      const source = new ServerScoringSource(
        client,
        new ServerClock(async () => await client.serverTime(), memoryStorage())
      )
      let leave: (() => Promise<boolean>) | undefined
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <ScoringScreen
              client={client}
              gameId="g1"
              userId="usr_scorer"
              source={source}
              onExit={() => {
                exits++
              }}
              onBeforeLeave={check => {
                leave = check
                return () => undefined
              }}
            />
          </ThemeProvider>
        )
      })
      await settle(50)
      // The defense sheet over a fielder, whose Refresh reads the game with
      // the read held: once it is closed, the field takes the next pitch.
      const field = (): {
        tapIds?: string[]
        onPlayerTap?: (id: string) => void
      } => (panelProps(host, 'BaseballScreen') as { field: never }).field
      const tapped = field().tapIds?.[0]
      expect(tapped, 'a fielder to tap').to.be.a('string')
      await act(async () => {
        field().onPlayerTap?.(tapped!)
      })
      await settle()
      await click('Create Player')
      await click('Cancel')
      await settle()
      // The Refresh's read is still out.
      expect(hasLabel('Defensive roster')).equals(true)
      await click('Cancel')
      await settle()
      expect(hasLabel('Defensive roster')).equals(false)
      expect(disabled('Ball')).equals(false)
      await click('Ball')
      expect(text()).includes('2 balls')
      // A substitution said aloud opens the rosters at once, over the game
      // as the phone holds it, with the read behind it held.
      await act(async () => {
        dictateTo(
          host,
          'Number 2 pitches',
          [],
          [
            {
              type: 'setPositions',
              places: [{ player: { jersey: '2' }, position: 'P' }]
            }
          ]
        )
      })
      await settle(50)
      expect(hasLabel('Save Rosters')).equals(true)
      expect(disabled('Save Rosters')).equals(false)
      // Cancel drops what was said and stays; Back leaves the rosters.
      await click('Cancel')
      await settle()
      await click('Back')
      await settle()

      expect(disabled('Ball')).equals(false)
      let left: boolean | undefined
      await act(async () => {
        left = await leave!()
      })
      expect(left).equals(true)
      expect(exits).equals(0)
      release()
    })

    describe('with the pitch before it sent at once and its answer held', function () {
      /** Holds the answer to every post of plays until the function it answers. */
      function holdPlays(net: ReturnType<typeof fieldServer>): () => void {
        let letGo: () => void = () => undefined
        net.holdPlays = new Promise<void>(resolve => {
          letGo = resolve
        })
        return () => {
          net.holdPlays = undefined
          letGo()
        }
      }
      const states = async (
        rows: () => Promise<Array<Record<string, unknown>>>
      ): Promise<string[][]> =>
        (await rows()).map(row => [String(row.path), String(row.state)])
      /** A pitch scored, its post out to the server and its answer held. */
      async function pitchOut(
        client: CachingClient,
        net: ReturnType<typeof fieldServer>,
        rows: () => Promise<Array<Record<string, unknown>>>
      ): Promise<() => void> {
        const letGo = holdPlays(net)
        await click('Ball')
        await settle(50)
        expect(text()).includes('2 balls')
        // Sent at once, as develop sends a write with nothing ahead of it: its
        // row holds the game's place until the server answers.
        expect(await states(rows)).deep.equals([
          ['/games/g1/events', 'inflight']
        ])
        expect(net.writes).deep.equals(['POST /games/g1/events'])
        return letGo
      }
      /** Taps Confirm Swap (or Reset and Swap): answers how long it took to close. */
      async function confirmSwap(): Promise<number> {
        await click('Open scoring menu')
        await click('Swap Home and Away')
        await settle()
        const label = hasLabel('Confirm Swap')
          ? 'Confirm Swap'
          : 'Reset and Swap'
        return await msOfItsTimers(async () => {
          await click(label)
          expect(hasLabel(label)).equals(false)
          await settle(100)
          expect(homeOf()).equals('Hawks 0 · Owls 0')
        })
      }

      describe("when another device's swap or reset is accepted first (#260)", function () {
        /** A socket the test tells of the game as the server leaves it. */
        function testSocket(): {
          socket: GameChanges
          tell: (data: Record<string, unknown>) => Promise<void>
          /** The socket is back, and may have missed anything. */
          resync: () => Promise<void>
        } {
          const listeners: Array<(event: GameSocketEvent) => void> = []
          return {
            socket: {
              subscribe: (_gameId, listener) => {
                listeners.push(listener)
                return () => undefined
              }
            },
            tell: async data => {
              const event: GameSocketEvent = {
                type: 'change',
                gameId: 'g1',
                kind: 'game',
                at: new Date().toISOString(),
                data: {
                  status: 'inProgress',
                  awayScore: 0,
                  homeScore: 0,
                  ...data
                }
              }
              await act(async () => {
                for (const listener of listeners) listener(event)
              })
            },
            resync: async () => {
              await act(async () => {
                for (const listener of listeners)
                  listener({ type: 'resync', gameId: 'g1' })
              })
            }
          }
        }
        /** Another device's swap (or reset and swap), as the server takes it. */
        async function otherDeviceSwaps(
          net: ReturnType<typeof fieldServer>,
          reset: boolean
        ): Promise<void> {
          const plays = reset
            ? ((await (
                await net.fetch('http://x/api/v1/games/g1/events')
              ).json()) as { playsDigest: string })
            : undefined
          const answer = await net.fetch(
            'http://x/api/v1/games/g1/swap-sides',
            {
              method: 'POST',
              body: JSON.stringify({
                homeTeamId: 'home',
                awayTeamId: 'away',
                ...(plays == null ? {} : { playsDigest: plays.playsDigest })
              })
            }
          )
          expect(answer.status).equals(200)
        }
        const eventPosts = (net: ReturnType<typeof fieldServer>): number =>
          net.writes.filter(write => write === 'POST /games/g1/events').length

        /** The events posts that reached the server, each with its scoring mutation. */
        const mutations = (net: ReturnType<typeof fieldServer>): unknown[] =>
          net.posts
            .filter(post => post.path === '/games/g1/events')
            .map(post => (post.body.scoringMutation as { id?: unknown })?.id)

        for (const reset of [false, true])
          it(`with a pitch out and another made behind it, waits for the pitch, sends nothing more, gives what is left up, and says so (${reset ? 'reset' : 'swap'})`, async function () {
            const { client, net, rows } = await preparedPhone()
            net.staleOnSwap = true
            const { socket, tell } = testSocket()
            await open(client, socket)
            const letGo = await pitchOut(client, net, rows)
            // A second pitch while the first is out.
            await click('Ball')
            await settle(50)
            expect(text()).includes('3 balls')
            expect(eventPosts(net)).equals(1)
            const [out] = mutations(net)

            await otherDeviceSwaps(net, reset)
            await tell({
              homeTeamId: 'away',
              awayTeamId: 'home',
              generation: reset ? 1 : 0
            })
            await settle(100)
            // The pitch out is answered first: the game is not opened again,
            // and nothing is given up, before.
            expect(await states(rows)).deep.equals([
              ['/games/g1/events', 'inflight']
            ])
            expect(text()).not.includes('swapped')
            expect(homeOf()).equals('Owls 0 · Hawks 0')
            await act(async () => {
              client.wakeOutbox(true)
              await client.drainOutbox()
            })
            expect(eventPosts(net), 'nothing sent behind the pitch').equals(1)

            // The server refuses the pitch: it was built on the old sides,
            // or on the plays the reset deleted.
            letGo()
            await settle(200)
            expect(await rows()).deep.equals([])
            // Both pitches were of the at-bat on screen: one change.
            expect(
              document
                .querySelector('[data-testid="scoringNotice"] [aria-label]')
                ?.getAttribute('aria-label')
            ).includes(
              reset
                ? 'Home and away were swapped and the game was reset, so 1 change not yet saved before the reset was not kept.'
                : 'Home and away were swapped, so changes not yet saved before the swap were not kept.'
            )
            expect(homeOf()).equals('Hawks 0 · Owls 0')
            await act(async () => {
              client.wakeOutbox(true)
              await client.drainOutbox()
            })
            await settle(50)
            // Only the pitch that was out went to the server (and, refused,
            // once more with its full history, as develop retries a
            // definitive refusal once); none was taken under the swapped
            // sides.
            expect(new Set(mutations(net))).deep.equals(new Set([out]))
            const kept = (await (
              await net.fetch('http://x/api/v1/games/g1/events')
            ).json()) as { currentPlay: { count?: { balls: number } } | null }
            expect(kept.currentPlay?.count?.balls ?? 0).equals(reset ? 0 : 1)
          })

        const heldText = (): string | undefined =>
          document.querySelector('[data-testid="heldGameMessage"]')
            ?.textContent ?? undefined
        const noticeText = (): string =>
          document
            .querySelector('[data-testid="scoringNotice"] [aria-label]')
            ?.getAttribute('aria-label') ?? ''
        /** The game as the server has it before this phone's swap. */
        const oldSides = {
          homeTeamId: 'home',
          awayTeamId: 'away',
          generation: 0
        }
        const newSides = (reset: boolean): Record<string, unknown> => ({
          homeTeamId: 'away',
          awayTeamId: 'home',
          generation: reset ? 1 : 0
        })
        async function drained(client: CachingClient): Promise<void> {
          await settle(50)
          await act(async () => {
            client.wakeOutbox(true)
            await client.drainOutbox()
          })
          await settle(100)
        }
        /** A choice of the held game's sheet, taken and settled. */
        async function choose(label: string): Promise<void> {
          await click('Unsent changes')
          await click(label)
          for (let i = 0; i < 100 && hasLabel(label); i++) await settle()
          expect(hasLabel(label)).equals(false)
          await settle(200)
        }
        const heldPaths = async (
          rows: () => Promise<Array<Record<string, unknown>>>
        ): Promise<unknown[]> => (await rows()).map(row => row.path)
        const EVENTS = '/games/g1/events'
        const SWAP = '/games/g1/swap-sides'
        /** Swaps from the menu, with every timer running on, its notice's too. */
        async function ownSwap(): Promise<void> {
          await click('Open scoring menu')
          await click('Swap Home and Away')
          await settle()
          await click(
            hasLabel('Confirm Swap') ? 'Confirm Swap' : 'Reset and Swap'
          )
          await settle(100)
        }
        /** How long word of a swap stays, long enough to be read here. */
        const OWN_NOTICE_MS = 1000
        /** The server's plays; its digest counts every post, refused ones too. */
        const playsOnServer = async (
          net: ReturnType<typeof fieldServer>
        ): Promise<unknown> => {
          const answer = await net.fetch('http://x/api/v1/games/g1/events')
          const { plays, currentPlay, generation } =
            (await answer.json()) as Record<string, unknown>
          return { plays, currentPlay, generation }
        }

        /**
         * A pitch on its way, a swap of this phone's own behind it, and a
         * pitch on the new sides behind that; the first pitch then refused
         * by the server, but for `held` false. With `soon` word of the swap
         * is still up, behind that of the refusal.
         */
        async function ownSwapBehind(
          held = true,
          soon = false
        ): Promise<{
          phone: Awaited<ReturnType<typeof preparedPhone>>
          tell: ReturnType<typeof testSocket>['tell']
          resync: ReturnType<typeof testSocket>['resync']
          letGo: () => void
        }> {
          const phone = await preparedPhone()
          const { client, net, rows } = phone
          const { socket, tell, resync } = testSocket()
          await open(client, socket, undefined, soon ? 20000 : OWN_NOTICE_MS)
          const letGo = await pitchOut(client, net, rows)
          await ownSwap()
          // Word of this phone's own swap goes first: what is said after it
          // is of another's.
          if (!soon)
            for (let i = 0; i < 40 && noticeText() !== ''; i++)
              await settle(100)
          expect(noticeText()).equals(
            soon ? 'Home and away were swapped and the game was reset.' : ''
          )
          await click('Ball')
          await settle(50)
          expect(text()).includes('1 balls')
          expect(await heldPaths(rows)).deep.equals([EVENTS, SWAP, EVENTS])
          if (held) {
            net.refusePlays = true
            letGo()
            await drained(client)
            expect(await heldPaths(rows)).deep.equals([EVENTS, SWAP, EVENTS])
            expect(heldText()).includes("Another scorer's change came first.")
            expect(net.writes).not.includes(`POST ${SWAP}`)
          }
          return { phone, tell, resync, letGo }
        }
        /** The phone's rows, sides and count are its own still. */
        async function expectKept(
          rows: () => Promise<Array<Record<string, unknown>>>
        ): Promise<void> {
          expect(await heldPaths(rows)).deep.equals([EVENTS, SWAP, EVENTS])
          expect(homeOf()).equals('Hawks 0 · Owls 0')
          expect(text()).includes('1 balls')
          expect(noticeText()).equals('')
        }

        for (const held of [false, true])
          it(`keeps this phone's own waiting swap and the pitch after it when a notice, or a read after a reconnection, names the old sides, ${held ? 'the pitch ahead of it refused' : 'nothing refused (control)'}`, async function () {
            const { phone, tell, resync, letGo } = await ownSwapBehind(held)
            const { client, net, rows } = phone
            await tell(oldSides)
            await settle(200)
            await expectKept(rows)
            await resync()
            await settle(200)
            await expectKept(rows)
            expect(heldText() != null).equals(held)
            net.refusePlays = false
            if (held) await choose(TRY_AGAIN)
            else letGo()
            await drained(client)
            expect(await rows()).deep.equals([])
            expect(net.writes.slice(-2)).deep.equals([
              `POST ${SWAP}`,
              `POST ${EVENTS}`
            ])
            expect(homeOf()).equals('Hawks 0 · Owls 0')
          })

        for (const first of ['lineup', 'new player'] as const)
          it(`keeps this phone's own waiting swap and its pitches behind a refused ${first} when a notice names the old sides`, async function () {
            const { client, net, rows } = await preparedPhone()
            const { socket, tell } = testSocket()
            await open(client, socket, undefined, OWN_NOTICE_MS)
            net.offline = true
            net.refuseLineups = 'This lineup was not taken'
            if (first === 'lineup')
              await client.saveLineups(
                'g1',
                {
                  side: 'home',
                  base: 'lineups-1',
                  players: [],
                  battingOrder: [],
                  defense: {}
                },
                { background: true }
              )
            else
              await client.createGuestPlayer(
                'g1',
                'home',
                {
                  firstName: 'Mookie',
                  lastName: 'Betts',
                  jersey: null,
                  positions: [],
                  bats: 'right',
                  throws: 'right'
                },
                'home',
                { background: true }
              )
            await click('Ball')
            await settle(50)
            await ownSwap()
            for (let i = 0; i < 40 && noticeText() !== ''; i++)
              await settle(100)
            await click('Ball')
            await settle(50)
            net.offline = false
            await drained(client)
            const waiting = [
              first === 'lineup'
                ? '/games/g1/lineups'
                : '/games/g1/guest-players',
              EVENTS,
              SWAP,
              EVENTS
            ]
            expect(await heldPaths(rows)).deep.equals(waiting)
            expect(heldText()).includes('Not sent')
            await tell(oldSides)
            await settle(200)
            expect(await heldPaths(rows)).deep.equals(waiting)
            expect(homeOf()).equals('Hawks 0 · Owls 0')
            expect(text()).includes('1 balls')
            expect(noticeText()).equals('')
          })

        for (const reset of [false, true])
          it(`keeps a held game with its own swap waiting when another device really ${reset ? 'resets and swaps' : 'swaps'} it, sends nothing onto its sides, and shows the server's game when asked`, async function () {
            const { phone, tell } = await ownSwapBehind()
            const { client, net, rows } = phone
            net.refusePlays = false
            net.staleOnSwap = true
            await otherDeviceSwaps(net, reset)
            await tell(newSides(reset))
            await settle(200)
            await expectKept(rows)
            const before = await playsOnServer(net)
            const swaps = net.writes.filter(write => write === `POST ${SWAP}`)
            await choose(TRY_AGAIN)
            await drained(client)
            await expectKept(rows)
            // The refused pitch was built on lineups or plays since gone.
            expect(heldText()).equals(PARKED_GAME_MESSAGE)
            expect(
              net.writes.filter(write => write === `POST ${SWAP}`)
            ).deep.equals(swaps)
            expect(await playsOnServer(net)).deep.equals(before)
            await choose(USE_SERVER_COPY)
            expect(await rows()).deep.equals([])
            expect(homeOf()).equals('Hawks 0 · Owls 0')
            expect(noticeText()).equals('')
          })

        for (const reset of [false, true])
          it(`gives up a held game's pitch with no swap of its own waiting, and says how much, when another device ${reset ? 'resets and swaps' : 'swaps'} it`, async function () {
            const { client, net, rows } = await preparedPhone()
            const { socket, tell } = testSocket()
            await open(client, socket)
            net.offline = true
            await click('Ball')
            await settle(50)
            net.offline = false
            net.refusePlays = true
            await drained(client)
            expect(await states(rows)).deep.equals([[EVENTS, 'dead']])
            await otherDeviceSwaps(net, reset)
            await tell(newSides(reset))
            await settle(200)
            expect(await rows()).deep.equals([])
            expect(noticeText()).includes('not kept')
            expect(homeOf()).equals('Hawks 0 · Owls 0')
          })

        // How often the plays are asked for in all: no more for a late answer.
        for (const [then, reads] of [
          ['the signal stays', 3],
          ['the signal goes as it lands', 3],
          ['two more swaps land behind it', 5]
        ] as const)
          for (const late of [false, true])
            it(`goes on scoring when the plays asked for while its own Reset and Swap was on its way are answered ${late ? 'after it, as they were before it' : 'before it (control)'}, and ${then}`, async function () {
              const phone = await preparedPhone()
              const { client, net, rows, first, document: kept } = phone
              // An order changed in play names its side's own players, so these
              // plays cannot be read on the other sides.
              expect(
                first.apply({
                  type: 'lineup',
                  kind: 'battingOrder',
                  side: 'home',
                  order: [11, 10, 12, 13, 14, 15, 16, 17, 18]
                }).problems
              ).deep.equals([])
              await first.flush()
              const { plays, currentPlay } = phone.stored.games.get('g1')!
              await net.fetch(`http://x/api/v1${EVENTS}`, {
                method: 'POST',
                body: JSON.stringify({ plays, currentPlay, remove: [] })
              })
              net.writes.length = 0
              await prepareOffline(client)
              const { socket, resync } = testSocket()
              await open(client, socket, undefined, OWN_NOTICE_MS)
              await settle(200)
              net.offline = true
              await ownSwap()
              if (then === 'two more swaps land behind it') {
                await ownSwap()
                await ownSwap()
              }
              let take: () => void = () => undefined
              net.holdSwaps = new Promise<void>(resolve => {
                take = resolve
              })
              net.offline = false
              client.wakeOutbox(true)
              const drain = client.drainOutbox()
              for (
                let i = 0;
                i < 100 && !net.writes.includes(`POST ${SWAP}`);
                i++
              )
                await settle(20)
              expect(net.writes).includes(`POST ${SWAP}`)
              let answer: () => void = () => undefined
              net.lateRead = {
                path: EVENTS,
                until: new Promise<void>(resolve => {
                  answer = resolve
                })
              }
              const asked = net.requested.length
              await resync()
              await settle(200)
              net.lateRead = undefined
              const playsAsked = (): number =>
                net.requested.slice(asked).filter(path => path === EVENTS)
                  .length
              expect(playsAsked()).equals(1)
              if (!late) {
                answer()
                await settle(200)
              }
              const goes = then === 'the signal goes as it lands'
              if (goes) net.offline = true
              take()
              await act(async () => {
                await drain
              })
              expect(await rows()).deep.equals([])
              const before = (await kept('events.g1'))!.body
              answer()
              await settle(goes ? 50 : 500)
              if (goes) {
                // The late answer is not kept.
                expect((await kept('events.g1'))!.body).deep.equals(before)
              }
              await settle(500)
              expect(text()).not.includes('could not be read back')
              expect(homeOf()).equals('Hawks 0 · Owls 0')
              expect(text()).includes('0 balls')
              expect(playsAsked()).equals(reads)
              net.offline = false
              await click('Ball')
              await drained(client)
              expect(text()).includes('1 balls')
              expect(await rows()).deep.equals([])
            })

        it('answers no plays, rather than those from before its own swap, when the phone has no copy of its own', async function () {
          const { client, net, rows } = await preparedPhone(undefined, false)
          net.offline = true
          await client.queueSwap('g1', 'swap')
          let take: () => void = () => undefined
          net.holdSwaps = new Promise<void>(resolve => {
            take = resolve
          })
          net.offline = false
          client.wakeOutbox(true)
          const drain = client.drainOutbox()
          for (let i = 0; i < 100 && !net.writes.includes(`POST ${SWAP}`); i++)
            await settle(20)
          let answer: () => void = () => undefined
          net.lateRead = {
            path: EVENTS,
            until: new Promise<void>(resolve => {
              answer = resolve
            })
          }
          const read = client.gameEvents('g1').then(
            () => 'plays',
            (error: unknown) => (error as HttpError).code
          )
          await settle(50)
          net.lateRead = undefined
          net.offline = true
          take()
          await drain
          expect(await rows()).deep.equals([])
          await sql(
            executors.at(-1)!,
            "DELETE FROM documents WHERE key = 'events.g1'"
          )
          answer()
          expect(await read).equals('offline')
          expect(
            await sql(
              executors.at(-1)!,
              "SELECT key FROM documents WHERE key = 'events.g1'"
            )
          ).deep.equals([])
        })

        it('asks for the plays as often as before while a scorer with a signal goes on scoring', async function () {
          const { client, net, rows } = await preparedPhone()
          const { socket, resync } = testSocket()
          await open(client, socket, undefined, OWN_NOTICE_MS)
          await settle(200)
          const asked = net.requested.length
          for (const pitch of ['Ball', 'Called Strike', 'Ball']) {
            await click(pitch)
            await resync()
            await drained(client)
          }
          expect(await rows()).deep.equals([])
          const reads = net.requested
            .slice(asked)
            .filter(path => path === EVENTS).length
          expect(reads).equals(3)
        })

        /** A pitch the server refused, with no swap of this phone's behind it. */
        async function heldPitch(
          phone: Awaited<ReturnType<typeof preparedPhone>>
        ): Promise<void> {
          const { client, net, rows } = phone
          net.offline = true
          await click('Ball')
          await settle(50)
          net.offline = false
          net.refusePlays = true
          await drained(client)
          expect(await states(rows)).deep.equals([[EVENTS, 'dead']])
          expect(heldText()).includes('Not sent')
        }

        it("says that another device swapped while the server's copy of a held game with no swap of its own was on its way", async function () {
          const phone = await preparedPhone()
          const { client, net, rows } = phone
          const { socket, tell } = testSocket()
          await open(client, socket, undefined, 20000)
          await heldPitch(phone)
          let arrive: () => void = () => undefined
          net.lateRead = {
            path: EVENTS,
            until: new Promise<void>(resolve => {
              arrive = resolve
            })
          }
          await click('Unsent changes')
          await click(USE_SERVER_COPY)
          await settle(100)
          expect(await rows()).deep.equals([])
          await otherDeviceSwaps(net, false)
          await tell(newSides(false))
          // The phone has the new sides before the game opens again.
          await act(async () => {
            await client.game('g1')
          })
          net.lateRead = undefined
          arrive()
          for (let i = 0; i < 100 && hasLabel(USE_SERVER_COPY); i++)
            await settle()
          await settle(200)
          expect(homeOf()).equals('Hawks 0 · Owls 0')
          expect(noticeText()).includes('Home and away were swapped')
        })

        it("keeps word of another device's swap, up behind a pitch refused since, when the server's copy is taken", async function () {
          const phone = await preparedPhone()
          const { client, net, rows } = phone
          const { socket, tell } = testSocket()
          await open(client, socket, undefined, 20000)
          await otherDeviceSwaps(net, false)
          await tell(newSides(false))
          await settle(200)
          expect(noticeText()).equals('Home and away were swapped.')
          await heldPitch(phone)
          await choose(USE_SERVER_COPY)
          expect(await rows()).deep.equals([])
          expect(homeOf()).equals('Hawks 0 · Owls 0')
          expect(noticeText()).equals('Home and away were swapped.')
        })

        for (const soon of [false, true])
          it(`shows the server's game when asked with its own swap waiting${soon ? ', made a moment ago' : ''}, announces no swap nobody made, and still notices the next one`, async function () {
            const { phone, tell } = await ownSwapBehind(true, soon)
            const { net, rows } = phone
            net.refusePlays = false
            // The game opens again some time after the rows have gone.
            let arrive: () => void = () => undefined
            net.lateRead = {
              path: '/games/g1/events',
              until: new Promise<void>(resolve => {
                arrive = resolve
              })
            }
            const said: string[] = []
            const watch = new window.MutationObserver(() => {
              said.push(noticeText())
            })
            watch.observe(document.body, {
              subtree: true,
              childList: true,
              attributes: true
            })
            await click('Unsent changes')
            await click(USE_SERVER_COPY)
            await settle(200)
            expect(await rows()).deep.equals([])
            net.lateRead = undefined
            arrive()
            for (let i = 0; i < 100 && hasLabel(USE_SERVER_COPY); i++)
              await settle()
            await settle(200)
            watch.disconnect()
            expect(said.filter(words => words !== '')).deep.equals([])
            expect(homeOf()).equals('Owls 0 · Hawks 0')

            await otherDeviceSwaps(net, false)
            await tell(newSides(false))
            await settle(200)
            expect(noticeText()).includes('Home and away were swapped')
            expect(homeOf()).equals('Hawks 0 · Owls 0')
          })

        it("keeps its rows and says why when the server's copy cannot be taken, and compares its sides again", async function () {
          const { phone, tell } = await ownSwapBehind()
          const { client, net, rows } = phone
          const discard = client.discardGame.bind(client)
          client.discardGame = async () => {
            client.discardGame = discard
            throw new Error('The file is closed')
          }
          await click('Unsent changes')
          await click(USE_SERVER_COPY)
          await settle(100)
          expect(text()).includes('The file is closed')
          await click('Cancel')
          await settle(100)
          await expectKept(rows)
          // Its own swap goes, and another device's after it is noticed.
          net.refusePlays = false
          await choose(TRY_AGAIN)
          await drained(client)
          expect(await rows()).deep.equals([])
          await net.fetch('http://x/api/v1/games/g1/swap-sides', {
            method: 'POST',
            body: JSON.stringify({ homeTeamId: 'away', awayTeamId: 'home' })
          })
          await tell({ ...oldSides, generation: 1 })
          await settle(200)
          expect(noticeText()).includes('Home and away were swapped')
        })

        it('keeps every row, and announces nothing, when a pitch with its own swap behind it is refused because the game was reset', async function () {
          const { phone, letGo } = await ownSwapBehind(false)
          const { client, net, rows } = phone
          net.staleOnSwap = true
          await otherDeviceSwaps(net, true)
          letGo()
          await drained(client)
          await expectKept(rows)
          expect(heldText()).equals(PARKED_GAME_MESSAGE)
        })
      })

      it('closes Confirm Swap at once and shows the exchanged sides, the swap queued behind the pitch, and sends them in that order once answered', async function () {
        const { client, net, rows } = await preparedPhone()
        await open(client)
        const letGo = await pitchOut(client, net, rows)
        expect(await confirmSwap(), 'ms to the exchanged sides').lessThan(1000)
        expect(await states(rows)).deep.equals([
          ['/games/g1/events', 'inflight'],
          ['/games/g1/swap-sides', 'pending']
        ])
        // Nothing passes the pitch still out.
        await act(async () => {
          await client.drainOutbox()
        })
        expect(net.writes).deep.equals(['POST /games/g1/events'])
        letGo()
        await settle(50)
        client.wakeOutbox(true)
        await act(async () => {
          await client.drainOutbox()
        })
        await settle(50)
        expect(await rows()).deep.equals([])
        expect(net.writes).deep.equals([
          'POST /games/g1/events',
          'POST /games/g1/swap-sides'
        ])
        expect(
          await (await net.fetch('http://x/api/v1/games/g1')).json()
        ).deep.include({ homeTeamId: 'away' })
      })

      it('closes Confirm Swap at once with a second pitch made while the first is out: the first is let go to the queue, the second goes behind it, and the swap behind both', async function () {
        const { client, net, rows } = await preparedPhone()
        await open(client)
        const letGo = await pitchOut(client, net, rows)
        await click('Called Strike')
        await settle(50)
        expect(text()).includes('1 strikes')
        expect(await confirmSwap(), 'ms to the exchanged sides').lessThan(1000)
        // The first, let go, is sent again from the queue under its key.
        expect(await states(rows)).deep.equals([
          ['/games/g1/events', 'inflight'],
          ['/games/g1/events', 'pending'],
          ['/games/g1/swap-sides', 'pending']
        ])
        letGo()
        await settle(50)
        client.wakeOutbox(true)
        await act(async () => {
          await client.drainOutbox()
        })
        await settle(50)
        expect(await rows()).deep.equals([])
        expect(net.writes.at(-1)).equals('POST /games/g1/swap-sides')
        expect(
          net.writes
            .slice(0, -1)
            .every(write => write === 'POST /games/g1/events')
        ).equals(true)
      })

      it('holds the swap behind the pitch when the server refuses the pitch, as a refused write holds its game', async function () {
        const { client, net, rows } = await preparedPhone()
        await open(client)
        const letGo = await pitchOut(client, net, rows)
        expect(await confirmSwap()).lessThan(1000)
        net.refusePlays = true
        letGo()
        await settle(50)
        client.wakeOutbox(true)
        await act(async () => {
          await client.drainOutbox()
        })
        await settle(50)
        // The pitch the server refused holds the game, the swap behind it.
        expect(await states(rows)).deep.equals([
          ['/games/g1/events', 'dead'],
          ['/games/g1/swap-sides', 'pending']
        ])
        // Only the pitch went (refused, it is sent once more with its full
        // history, as develop's client does): never the swap.
        expect(new Set(net.writes)).deep.equals(
          new Set(['POST /games/g1/events'])
        )
        expect(
          document.querySelector('[data-testid="heldGameMessage"]')?.textContent
        ).equals("Not sent: Another scorer's change came first.")
      })

      it('leaves at once', async function () {
        const { client, net, rows } = await preparedPhone()
        const source = new ServerScoringSource(
          client,
          new ServerClock(
            async () => await client.serverTime(),
            memoryStorage()
          )
        )
        let leave: (() => Promise<boolean>) | undefined
        const host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <ScoringScreen
                client={client}
                gameId="g1"
                userId="usr_scorer"
                source={source}
                onExit={() => undefined}
                onBeforeLeave={check => {
                  leave = check
                  return () => undefined
                }}
              />
            </ThemeProvider>
          )
        })
        await settle(50)
        const letGo = await pitchOut(client, net, rows)
        let left: boolean | undefined
        const took = await msOfItsTimers(async () => {
          await act(async () => {
            left = await leave!()
          })
        })
        expect(left).equals(true)
        expect(took, 'ms to leave').lessThan(1000)
        // Nor was the pitch waited for: it would have been given up by then.
        expect(await states(rows)).deep.equals([
          ['/games/g1/events', 'inflight']
        ])
        letGo()
      })

      it('closes the tag editor at once and queues the tag behind the pitch', async function () {
        const { client, net, rows } = await preparedPhone()
        await open(client)
        const letGo = await pitchOut(client, net, rows)
        const undo = document.querySelector<HTMLElement>(
          '[aria-label="Undo Ball"]'
        )!
        await act(async () => {
          undo.dispatchEvent(
            new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
          )
          await new Promise(resolve => setTimeout(resolve, 1700))
        })
        await act(async () => {
          document.dispatchEvent(
            new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
          )
        })
        await click('Tag event: Ball')
        // The editor comes once the history has gone.
        await settle(300)
        await input('New tag', 'nice eye')
        const took = await msOfItsTimers(async () => {
          await click('Save tag')
          // The sheet goes on a timer of its own once it is closed.
          await settle(100)
          expect(hasLabel('New tag')).equals(false)
        })
        expect(took, 'ms to the queued tag').lessThan(1000)
        expect(
          (await rows()).map(row => [String(row.method), String(row.state)])
        ).deep.equals([
          ['POST', 'inflight'],
          ['PUT', 'pending']
        ])
        expect(text()).not.includes('Save the scoring event before')
        letGo()
        await settle(50)
        client.wakeOutbox(true)
        await act(async () => {
          await client.drainOutbox()
        })
        await settle(50)
        expect(await rows()).deep.equals([])
        expect(net.writes.at(-1)).match(/^PUT \/games\/g1\/tags\//)
      })
    })
  })
})
