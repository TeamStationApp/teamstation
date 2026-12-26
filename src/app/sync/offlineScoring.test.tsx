import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, before, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import type { GameSocketEvent } from '../../common/gameSocket'
import type { ScoringMutation } from '../../common/scoring/scoringMutation'
import { ScoringSession } from '../../common/scoring/session'
import type { Side } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import {
  coachFades,
  coachHeaderBand,
  coachLine,
  coachParts,
  drawCoachFades,
  endCoachFades,
  holdReads,
  layOutCoachHeader,
  shownToast
} from '../../test/coachNotices'
import { type FrameClock, installFrameClock } from '../../test/frameClock'
import {
  fieldServer,
  memoryStorage,
  SERVER_GUMBO
} from '../../test/offlineFieldServer'
import { prepareOffline } from '../../test/offlineSetTesting'
import { scoringSession } from '../../test/scoringSession'
import {
  sql,
  testSqliteExecutor,
  testSqliteReady
} from '../../test/testSqliteExecutor'
import { lstrings } from '../locales/strings'
import { TRY_AGAIN, USE_SERVER_COPY } from '../scoring/HeldGameNotice'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import type { GameChanges } from '../scoring/rosterLive'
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
  PENDING_APPROVAL_MESSAGE
} from './outbox'
import {
  OFFLINE_BANNER,
  PARKED_GAME_MESSAGE,
  SERVER_COPY_PENDING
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

const hasLabel = (label: string): boolean =>
  document.querySelector(`[aria-label="${label}"]`) != null

const status = (): string | null | undefined =>
  document.querySelector('[data-testid="scoringNotice"]')?.textContent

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
    requestDeadlineMs?: number
  ): Promise<{
    client: CachingClient
    net: ReturnType<typeof fieldServer>
    rows: () => Promise<Array<Record<string, unknown>>>
    document: (
      key: string
    ) => Promise<{ body: unknown; pending: number } | undefined>
  }> {
    // The game as the last scorer left it: one pitch in.
    const started = memoryStore()
    const first = ScoringSession.start(
      started,
      'g1',
      scoringSession(gameFixture)
    )
    first.apply({ type: 'pitch', call: 'B' })
    await first.flush()
    const net = fieldServer(started.games.get('g1')!)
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
    socket?: GameChanges
  ): Promise<void> {
    const source = new ServerScoringSource(
      client,
      new ServerClock(async () => await client.serverTime(), memoryStorage())
    )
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
            {...(socket == null ? {} : { socket })}
          />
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

  it("opens the game again when its held edits are given up from the banner's list while a page is over the scorer", async function () {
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
    net.offline = false
    net.stale = true
    client.wakeOutbox(true)
    await act(async () => {
      await client.drainOutbox()
    })
    await settle(50)
    expect((await rows()).map(row => row.state)).deep.equals(['parked'])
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
    expect(status()).equals(OFFLINE_BANNER)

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
      await click('Add Mookie B to Lineup')
      await click('Save Rosters')
      await settle()
      expect(hasLabel('Save Rosters')).equals(false)
      await click('Open scoring menu')
      await click('Set Team Rosters')
      expect(hasLabel('Refreshing game')).equals(false)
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
    expect(shownToast()).deep.equals({
      text: NEWER_LINEUP_MESSAGE,
      error: true
    })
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
    async function openCoach(): Promise<{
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
      let queued: (summary: OutboxSummary) => void = () => undefined
      let signal: (value: boolean) => void = () => undefined
      let noticed: (notice: OutboxNotice) => void = () => undefined
      const heard = new Set<(event: GameSocketEvent) => void>()
      client.outboxSummary = async () => NOTHING
      client.subscribeOutbox = listener => {
        queued = listener
        return () => undefined
      }
      client.subscribeOffline = listener => {
        signal = listener
        return () => undefined
      }
      client.subscribeOutboxNotices = listener => {
        noticed = listener
        return () => undefined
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
                socket={{
                  subscribe: (_gameId, listener) => {
                    heard.add(listener)
                    return () => {
                      heard.delete(listener)
                    }
                  }
                }}
              />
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
            queued(summary)
          })
        },
        offline: async value => {
          await say(() => {
            signal(value)
          })
        },
        tell: async notice => {
          await say(() => {
            noticed(notice)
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
      await settle()
    }
    /** What the line is as a button; none for one that is not pressed. */
    const pressed = (): string | null | undefined =>
      coachHeaderBand()
        .children[1].querySelector('[role="button"]')
        ?.getAttribute('aria-label')

    it('says one thing at a time: held edits, then a swap, then a conflict, then no signal', async function () {
      const phone = await openCoach()
      let retries = 0
      phone.client.retryGame = async () => {
        retries++
      }
      expect(coachLine()).equals('')
      await phone.offline(true)
      expect(coachLine()).equals(OFFLINE_BANNER)
      expect(pressed()).equals(undefined)
      await stage()
      await phone.conflict()
      expect(coachLine()).equals(lstrings.scoring_roster_conflict)
      expect(pressed()).equals(undefined)
      await phone.swap()
      expect(coachLine()).equals(SWAPPED)
      expect(pressed()).equals('Read the game again')
      await phone.queue(REFUSED)
      expect(coachLine()).equals(HELD)
      expect(pressed()).equals('Unsent changes')
      // Try Again reads nothing, and the line that waited shows.
      await click('Unsent changes')
      await click(TRY_AGAIN)
      await settle()
      expect(retries).equals(1)
      await phone.queue(NOTHING)
      expect(coachLine()).equals(SWAPPED)
      expect(phone.rereads()).equals(0)
      await click('Read the game again')
      await settle(300)
      await opened()
      expect(phone.rereads(), 'read once').equals(1)
      expect(coachLine()).equals(OFFLINE_BANNER)
      await phone.offline(false)
      expect(coachLine()).equals('')
    })

    it('ends a waiting read-again line when the server’s copy is taken', async function () {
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
      expect(gaveUp).equals(true)
      expect(phone.rereads()).equals(1)
      expect(coachLine()).equals('')
    })

    for (const asked of ['the server’s copy', 'a queue notice'])
      it(`cross-fades the editor and the spinner as ${asked} reads the game again (U15)`, async function () {
        const undraw = drawCoachFades()
        try {
          const phone = await openCoach()
          const reads = holdReads(phone.client)
          const name = coachHeaderBand().querySelector('[role="heading"]')
          const crossFades = async (
            going: string,
            coming: string
          ): Promise<void> => {
            for (let i = 0; i < 50 && coachFades().coming.length === 0; i++)
              await settle(10)
            expect(coachFades()).deep.equals({
              coming: [coming],
              going: [going]
            })
            await endCoachFades()
            await settle()
            expect(coachParts()).deep.equals([coming])
            expect(coachHeaderBand().querySelector('[role="heading"]')).equals(
              name
            )
          }
          await endCoachFades()
          await settle()
          expect(coachParts()).deep.equals(['editor'])
          if (asked === 'a queue notice') {
            reads.hold()
            await phone.tell({ gameId: 'g1', message: NEWER_LINEUP_MESSAGE })
          } else {
            await phone.queue(REFUSED)
            phone.client.discardGame = async () => true
            await click('Unsent changes')
            reads.hold()
            await click(USE_SERVER_COPY)
          }
          await crossFades('editor', 'spinner')
          if (asked === 'a queue notice') {
            // A read that fails, and the next notice's over its message.
            await reads.release(new Error('unreachable'))
            await crossFades('spinner', 'message')
            reads.hold()
            await phone.tell({ gameId: 'g1', message: NEWER_LINEUP_MESSAGE })
            await crossFades('message', 'spinner')
          }
          await reads.release()
          await crossFades('spinner', 'editor')
        } finally {
          undraw()
        }
      })

    for (const message of [
      NEWER_LINEUP_MESSAGE,
      PENDING_APPROVAL_MESSAGE,
      'Not added: That jersey is taken.'
    ])
      it(`fails in the toast and reads the game again: ${message}`, async function () {
        const phone = await openCoach()
        await stage()
        await phone.swap()
        expect(coachLine()).equals(SWAPPED)
        await phone.tell({ gameId: 'g1', message })
        await opened()
        expect(shownToast()).deep.equals({ text: message, error: true })
        expect(document.body.textContent!.split(message)).has.length(2)
        expect(phone.rereads()).equals(1)
        expect(coachLine(), 'the read it asked for is made').equals('')
      })

    it('holds a failure back while Player Settings is open, and shows it for five seconds as that closes', async function () {
      const phone = await openCoach()
      await click('Roster')
      const player = document.querySelector<HTMLElement>(
        '[data-testid="Edit roster players"] [aria-label$="edit settings"]'
      )!
      await click(player.getAttribute('aria-label')!)
      await phone.tell({ gameId: 'g1', message: NEWER_LINEUP_MESSAGE })
      await opened()
      expect(document.body.textContent).includes('— Settings')
      expect(shownToast()).equals(undefined)
      await click('Cancel')
      const closedAt = Date.now()
      await settle(50)
      expect(document.body.textContent).not.includes('— Settings')
      expect(shownToast()?.text).equals(NEWER_LINEUP_MESSAGE)
      await settle(4500 - (Date.now() - closedAt))
      expect(shownToast()?.text).equals(NEWER_LINEUP_MESSAGE)
      await settle(1000)
      expect(shownToast()).equals(undefined)
    })
  })

  describe('who was told of an existing player added with no signal', function () {
    const TOLD = 'Mookie B was added. Their guardians were notified.'
    const member = userIdOfGumbo(SERVER_GUMBO)
    type Prepared = Awaited<ReturnType<typeof preparedPhone>>

    /** The add as either screen makes it, queued on the phone. */
    async function addOffline({ client, net }: Prepared): Promise<void> {
      net.playerAddNotice = { requestId: 'req_1', told: 'guardians' }
      net.offline = true
      await act(async () => {
        await client.addExistingRosterPlayer(
          'home',
          { userId: member, jersey: null, positions: [] },
          { background: true, deviceNames: { [member]: 'Mookie B' } }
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
    /** The confirmation on show; a failure would not be one. */
    const toast = (): string | undefined => {
      const shown = shownToast()
      expect(shown?.error).not.equals(true)
      return shown?.text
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

    for (const leaving of [true, false])
      it(`comes ${leaving ? 'as the offline line still leaves, turning its bar back' : 'once the offline line has gone, in a bar of its own'}`, async function () {
        const phone = await preparedPhone()
        const { client, net } = phone
        await open(client)
        await addOffline(phone)
        const bar = document.querySelector<HTMLElement>(
          '[data-testid="scoringNotice"]'
        )!
        expect(bar.textContent).equals(OFFLINE_BANNER)
        // The test page prefers reduced motion: the bar fades where it is.
        const solid = (node: HTMLElement): number => Number(node.style.opacity)
        await settle(300)
        expect(solid(bar)).equals(1)
        const clock: FrameClock = installFrameClock(performance.now())
        const pass = async (ms: number): Promise<void> => {
          await act(async () => {
            clock.advance(ms)
          })
          await settle()
        }
        try {
          // The answer starts to arrive, which says the phone is back online.
          let arrive: () => void = () => undefined
          net.holdAddBody = new Promise<void>(resolve => {
            arrive = resolve
          })
          net.offline = false
          client.wakeOutbox(true)
          let draining: Promise<unknown> = Promise.resolve()
          await act(async () => {
            draining = client.drainOutbox()
          })
          await settle(50)
          await pass(48)
          expect(client.offline).equals(false)
          expect(status()).equals(undefined)
          expect(bar.isConnected).equals(true)
          expect(bar.textContent).equals(OFFLINE_BANNER)
          const from = solid(bar)
          expect(from).greaterThan(0).and.lessThan(1)
          if (!leaving) {
            await pass(320)
            expect(bar.isConnected).equals(false)
          }
          expect(document.body.textContent).not.includes('Saving…')
          expect(document.body.textContent).not.includes('was added')

          // The rest of it arrives, and the add lands.
          arrive()
          await act(async () => {
            await draining
          })
          await settle(50)
          expect(status()).equals(TOLD)
          const told = document.querySelector<HTMLElement>(
            '[data-testid="scoringNotice"]'
          )!
          expect(told === bar).equals(leaving)
          expect(solid(told)).equals(leaving ? from : 0)
          await pass(48)
          expect(solid(told)).greaterThan(leaving ? from : 0)
          await pass(320)
          expect(solid(told)).equals(1)
          expect(status()).equals(TOLD)
        } finally {
          clock.restore()
        }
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
      await click('Roster')
      const player = document.querySelector<HTMLElement>(
        '[data-testid="Edit roster players"] [aria-label$="edit settings"]'
      )!
      await click(player.getAttribute('aria-label')!)
      expect(document.body.textContent).includes('— Settings')
      await land(phone)
      await settle(1500)
      expect(toast(), 'behind the open sheet').equals(undefined)
      await click('Cancel')
      const closedAt = Date.now()
      await settle(50)
      expect(document.body.textContent).not.includes('— Settings')
      expect(toast()).equals(TOLD)
      await settle(4500 - (Date.now() - closedAt))
      expect(toast(), 'its five seconds start as the sheet closes').equals(TOLD)
      await settle(1000)
      expect(toast()).equals(undefined)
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
    let tell: ((notice: OutboxNotice) => void) | undefined
    client.subscribeOutboxNotices = listener => {
      tell = listener
      return () => undefined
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
      tell!({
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
      const started = Date.now()
      await open(client)
      // What has nothing stored is waited for a moment at most
      // (DEFAULT_LINEUP_WAIT_MS), never for the deadlines.
      await boardWithin(3000)
      expect(text(), 'opened from the phone, not after the deadlines').includes(
        '1 balls'
      )
      expect(Date.now() - started).lessThan(3000)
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
      const started = Date.now()
      await reopen()
      await boardWithin(3000)
      expect(text()).includes('1 balls')
      expect(Date.now() - started).lessThan(3000)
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
      await click('Cancel')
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
        const tapped = Date.now()
        await click(label)
        expect(hasLabel(label)).equals(false)
        await settle(100)
        expect(homeOf()).equals('Hawks 0 · Owls 0')
        return Date.now() - tapped
      }

      describe("when another device's swap or reset is accepted first (#260)", function () {
        /** A socket the test tells of the game as the server leaves it. */
        function testSocket(): {
          socket: GameChanges
          tell: (data: Record<string, unknown>) => Promise<void>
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
        const tapped = Date.now()
        await act(async () => {
          left = await leave!()
        })
        expect(left).equals(true)
        expect(Date.now() - tapped, 'ms to leave').lessThan(1000)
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
        await input('New tag', 'nice eye')
        const tapped = Date.now()
        await click('Save tag')
        expect(hasLabel('New tag')).equals(false)
        await settle(100)
        expect(Date.now() - tapped, 'ms to the queued tag').lessThan(1000)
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
