import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  type GameLineupsResponse,
  liveEventsBody,
  REQUEST_DEADLINE_MS,
  type RosterEntry,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { PlanCell } from '../../common/gamePlan'
import type { GameChangeData, GameSocketEvent } from '../../common/gameSocket'
import { cleanAction, type ScoringAction } from '../../common/scoring/actions'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/scoring/gameRules'
import {} from '../../common/scoring/gumbo'
import { readLineups } from '../../common/scoring/lineupHistory'
import { overrideOf } from '../../common/scoring/rules'
import {
  sameScoringMutation,
  scoringFingerprintInput,
  type ScoringMutation
} from '../../common/scoring/scoringMutation'
import {
  type EventStore,
  type SaveChange,
  ScoringSession as GameSession,
  type SessionContext,
  type StoredGame
} from '../../common/scoring/session'
import { appearedIn, reconcileRoster } from '../../common/scoring/startingSetup'
import { EMPTY_SPOT, setupOf, type Side } from '../../common/scoring/state'
import {
  namesIn,
  withNames,
  withoutNames
} from '../../common/scoring/storedNames'
import { dictatingHealth, FakeDictationSocket } from '../../test/dictationFakes'
import { pass, untilGone } from '../../test/easedIn'
import { candidate } from '../../test/fakeCandidateClient'
import { measureBoxes } from '../../test/measureBoxes'
import { mintedRosterEntry } from '../../test/mintedRosterEntry'
import { cancelRosters, leaveRosters } from '../../test/rosterSheet'
import { PLAN_SWAPPED } from '../../test/scoringPlans'
import { scoringRoster } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import { steadily } from '../../test/steadyClock'
import { testCachingClient } from '../../test/testCachingClient'
import type { BaseballScreen } from '../field/BaseballScreen'
import { lstrings } from '../locales/strings'
import { CachingClient } from '../sync/cachingClient'
import { ThemeProvider } from '../theme/ThemeContext'
import { startingSetup, teamsOf } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import type { GameChanges } from './rosterLive'
import { ScoringFollow } from './scoringFollow'
import { isRefreshedLog, sameActions, ScoringScreen } from './ScoringScreen'
import { memoryStore, type ScoringSource } from './scoringSource'
import { POSITIONS } from './scoringTypes'

/** The app's game socket, as the screen hears it: the test says what arrives. */
class FakeChanges implements GameChanges {
  readonly listeners = new Set<(event: GameSocketEvent) => void>()

  subscribe(
    gameId: string,
    listener: (event: GameSocketEvent) => void
  ): () => void {
    expect(gameId).equals('g1')
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async emit(event: GameSocketEvent): Promise<void> {
    await act(async () => {
      for (const listener of [...this.listeners]) listener(event)
    })
    await settle()
  }

  /**
   * A `playEdits` notice leaving the plays at `digest`; with none, one that
   * says only to read the game again.
   */
  async plays(digest?: string): Promise<void> {
    const data: GameChangeData['playEdits'] =
      digest == null
        ? {
            generation: 0,
            fromDigest: null,
            digest: null,
            namesDigest: null,
            edits: null
          }
        : {
            generation: 0,
            fromDigest: 'before',
            digest,
            namesDigest: 'names',
            edits: [],
            currentPlay: null
          }
    await this.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'playEdits',
      at: '2026-10-12T12:00:00Z',
      data
    })
  }

  /**
   * A `playEdits` notice saying to read the game again, naming the digest a
   * post left, as a post bringing in a newcomer sends: with none, as other
   * writers send.
   */
  async reread(digest?: string): Promise<void> {
    await this.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'playEdits',
      at: '2026-10-12T12:00:00Z',
      data: {
        generation: 0,
        fromDigest: null,
        digest: digest ?? null,
        namesDigest: null,
        edits: null
      }
    })
  }

  /** A `lineups` change; without `sides`, one that names no lineup. */
  async lineups(
    digest: string,
    sides: Partial<GameLineupsResponse> = {}
  ): Promise<void> {
    await this.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'lineups',
      at: '2026-10-12T12:00:00Z',
      data: { ...sides, digest } as unknown as GameLineupsResponse
    })
  }
}

let root: Root | undefined
/** What the scoring screen hands the field and its controls. */
function screen(): Parameters<typeof BaseballScreen>[0] {
  interface Fiber {
    type?: { name?: string }
    memoizedProps?: Parameters<typeof BaseballScreen>[0]
    child?: Fiber
    sibling?: Fiber
  }
  const find = (fiber?: Fiber): Fiber | undefined => {
    for (let node = fiber; node != null; node = node.sibling) {
      if (node.type?.name === 'BaseballScreen') return node
      const child = find(node.child)
      if (child != null) return child
    }
    return undefined
  }
  return find(
    (root as unknown as { _internalRoot: { current: Fiber } })._internalRoot
      .current
  )!.memoizedProps!
}
// Drive the exact field callbacks used by a canceled physical runner drag.
function field(): NonNullable<Parameters<typeof BaseballScreen>[0]['field']> {
  return screen().field
}
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
}
async function unmount(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
}
afterEach(async function () {
  await unmount()
  HTMLCanvasElement.prototype.getContext = getContext
})
async function click(label: string): Promise<void> {
  const element = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(element, label).not.equals(null)
  await act(async () => {
    element?.click()
  })
}
/** Whether the screen offers it: one fading away, hidden, is not offered. */
const shown = (label: string): boolean =>
  [...document.querySelectorAll(`[aria-label="${label}"]`)].some(
    node => node.closest('[aria-hidden="true"]') == null
  )
/** The batting order the roster sheet shows, by name. */
const order = (): string[] =>
  [...document.querySelectorAll('[aria-label^="Reorder "]')].map(
    node => node.getAttribute('aria-label')?.slice('Reorder '.length) ?? ''
  )

/** Lets the field finish every move it is drawing. */
async function finishMoves(): Promise<void> {
  for (;;) {
    const animated = field()
    const moving = (
      animated as unknown as {
        players: Array<{ motion?: { id: string; generation: number } }>
      }
    ).players.flatMap(player => (player.motion == null ? [] : [player.motion]))
    if (moving.length === 0) return
    for (const motion of moving)
      await act(async () => {
        animated.onMovementComplete?.(motion.id, motion.generation)
      })
    await settle()
  }
}

/**
 * Makes `store` keep the accepted scoring identity with the fingerprint of
 * the body that wrote it, and refuse that identity sent again with other
 * content, as postPlays.ts does. A read the test holds takes its picture
 * when it is served and answers only when the test lets it.
 */
function checkingIdentity(store: ReturnType<typeof memoryStore>): {
  accepted: () => ScoringMutation | undefined
  holdNextRead: () => () => void
} {
  const { load, save } = store
  let mutation: ScoringMutation | undefined
  let fingerprint: string | undefined
  let held: Promise<void> | null = null
  const read = async (gameId: string): Promise<StoredGame> =>
    JSON.parse(
      JSON.stringify({ ...(await load(gameId)), scoringMutation: mutation })
    ) as StoredGame
  store.load = async gameId => {
    const answer = await read(gameId)
    const hold = held
    held = null
    if (hold != null) await hold
    return answer
  }
  store.save = async (gameId, change) => {
    const sent = change.scoringMutation
    const print = scoringFingerprintInput(liveEventsBody(change))
    const baseMoved =
      change.scoringBase !== undefined &&
      !sameScoringMutation(change.scoringBase, mutation)
    const same = sameScoringMutation(sent, mutation)
    if (sent != null && (baseMoved || same)) {
      if (same && print !== fingerprint)
        throw new HttpError(
          'conflict',
          'Scoring mutation identity was reused for different content'
        )
      return { ...(await read(gameId)), superseded: !same }
    }
    await save(gameId, change)
    if (sent != null) {
      mutation = { ...sent }
      fingerprint = print
    }
    return await read(gameId)
  }
  return {
    accepted: () => mutation,
    holdNextRead: () => {
      let answer!: () => void
      held = new Promise<void>(resolve => {
        answer = resolve
      })
      return answer
    }
  }
}

/**
 * `value` with each roster's players named by `firstName` and `lastName`, as
 * the server reads them back, in place of the form a scorer wrote.
 */
function namedInParts<T>(value: T): T {
  if (Array.isArray(value)) return value.map(namedInParts) as T
  if (value == null || typeof value !== 'object') return value
  const out = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, namedInParts(item)])
  ) as Record<string, unknown>
  const setup = out.setup as
    { players?: Record<string, { fullName: string }> } | undefined
  if (out.type !== 'lineup' || setup?.players == null) return out as T
  const players = Object.fromEntries(
    Object.entries(setup.players).map(([id, player]) => {
      const {
        compactName: _compact,
        nameFormat: _format,
        compactFormat: _compactFormat,
        ...rest
      } = player as Record<string, unknown>
      const [first, ...last] = player.fullName.split(' ')
      return [id, { ...rest, firstName: first, lastName: last.join(' ') }]
    })
  )
  const named: unknown = { ...out, setup: { ...setup, players } }
  return named as T
}

/**
 * A scoring screen on a saved game, with a second scorer on the same server
 * and the game socket in the test's hands. `reloads` records, for each
 * reload the screen asks of its session, whether a save was out.
 */
async function scoring(
  options: {
    readsChanged?: boolean
    lineups?: { value: string }
    digests?: boolean
    /** What every read says a swap does. */
    swap?: { value: StoredGame['swap'] }
    /** The home side's column every inning download answers, if any. */
    homeColumn?: { value: readonly PlanCell[] | null }
    dictation?: boolean
    /**
     * The team rosters a read reconciles the game with, as the app's source
     * does (`reconcileSetup`): the test can change them between reads.
     */
    rosters?: { value: Record<Side, RosterEntry[]> }
    /** The game's guests, whom each read reconciles beside those rosters. */
    guests?: { value: Record<Side, RosterEntry[]> }
    /**
     * Every read names the roster's players by `firstName` and `lastName`,
     * as the server answers them, whatever form the screen wrote them in.
     */
    namesInParts?: boolean
    /** The session's clock. */
    now?: () => Date
    /** The source saves tags, so holding Undo opens the history. */
    tags?: boolean
    /** The rules every read gives the game; Baseball's unless given. */
    rules?: { value: GameRulesForGame }
  } = {}
): Promise<{
  /** Each inning column the screen downloaded, as `team inning`. */
  inningReads: string[]
  changes: FakeChanges
  client: CachingClient
  store: ReturnType<typeof memoryStore>
  other: () => Promise<GameSession>
  session: () => GameSession
  reloads: boolean[]
  /** Whether each of those reloads took up a game that had changed. */
  adopted: boolean[]
  digest: { value: string }
  /** Each tag the screen saved, when it saves tags. */
  tagged: Array<string | null>
  /** Leaves the scoring screen and opens it again, as a scorer coming back. */
  reopen: () => Promise<void>
}> {
  const store = memoryStore()
  // A server that keeps a digest of the lineups, as the real one does, and
  // refuses a save built on lineups saved over since.
  // With digests, of the plays as well: the plays as JSON stand for theirs.
  const lineups = options.lineups
  if (lineups != null || options.digests === true) {
    const { load, save } = store
    const digestOf = (stored: StoredGame): string =>
      JSON.stringify([stored.plays, stored.currentPlay])
    const kept = (): { lineupsDigest?: string } =>
      lineups == null ? {} : { lineupsDigest: lineups.value }
    store.load = async gameId => {
      const read = await load(gameId)
      return { ...read, playsDigest: digestOf(read), ...kept() }
    }
    store.save = async (gameId, change) => {
      if (lineups != null && change.lineupsBase !== lineups.value)
        throw new HttpError('conflict', 'The lineups changed', { stale: true })
      const prior = digestOf(await load(gameId))
      // The memory store answers the whole game it keeps.
      const saved = (await save(gameId, change)) as StoredGame
      return {
        ...saved,
        playsDigest: digestOf(saved),
        priorPlaysDigest: prior,
        ...kept()
      }
    }
  }
  const swap = options.swap
  if (swap != null) {
    const { load } = store
    store.load = async gameId => ({ ...(await load(gameId)), swap: swap.value })
  }
  if (options.namesInParts === true) {
    const { load } = store
    store.load = async gameId => namedInParts(await load(gameId))
  }
  const rules = options.rules
  const contextOf = (): SessionContext => ({
    gamePk: 'g1',
    teams: teamsOf(gameFixture),
    setup: startingSetup(gameFixture, scoringRoster(1), scoringRoster(10)),
    rules: rules?.value ?? BASEBALL_GAME_RULES
  })
  if (rules != null) {
    const { load } = store
    store.load = async gameId => ({
      ...(await load(gameId)),
      context: contextOf()
    })
  }
  const reloads: boolean[] = []
  const adopted: boolean[] = []
  const tagged: Array<string | null> = []
  let opened: GameSession | undefined
  const rosters = options.rosters
  const guests = options.guests ?? { value: { away: [], home: [] } }
  const clock = options.now == null ? {} : { now: options.now }
  const open = async (): Promise<GameSession> =>
    await GameSession.open(
      store,
      'g1',
      contextOf(),
      rosters == null
        ? clock
        : {
            ...clock,
            reconcileSetup: (setup, state) =>
              reconcileRoster(
                setup,
                teamsOf(gameFixture),
                rosters.value,
                guests.value,
                { away: [], home: [] },
                appearedIn(state)
              )
          }
    )
  const source: ScoringSource = {
    persistent: true,
    ...(options.tags === true
      ? {
          saveTag: async (_game, targetId, tag) => {
            tagged.push(tag)
            return { targetId, tag, revision: '1' }
          }
        }
      : {}),
    open: async () => {
      const session = await open()
      const reload = session.reload.bind(session)
      session.reload = async canAdopt => {
        reloads.push(session.saving)
        const changed = await reload(canAdopt)
        adopted.push(changed)
        // The server's copy can read back with its players in another order,
        // so a read after a save finds the game changed.
        return options.readsChanged === true || changed
      }
      opened = session
      return session
    }
  }
  const digest = { value: 'd1' }
  const client = testCachingClient()
  if (options.dictation === true) client.health = dictatingHealth
  client.game = async () =>
    options.guests == null
      ? gameFixture
      : { ...gameFixture, guestPlayers: guests.value }
  client.roster = async teamId => {
    const away = teamId === gameFixture.awayTeamId
    return (
      rosters?.value[away ? 'away' : 'home'] ?? scoringRoster(away ? 1 : 10)
    )
  }
  // Rosters are read for those who manage them, which the scorekeeper does.
  if (rosters != null)
    client.myRoles = async () => ({
      teams: {
        [gameFixture.awayTeamId]: ['scorekeeper'],
        [gameFixture.homeTeamId]: ['scorekeeper']
      },
      guardianOf: []
    })
  client.gameLineups = async () =>
    ({ digest: digest.value }) as unknown as GameLineupsResponse
  const inningReads: string[] = []
  client.gamePlans = async () => {
    throw new Error('The scoring screen reads no whole plan')
  }
  client.planInning = async (_gameId, teamId, inning) => {
    inningReads.push(`${teamId} ${inning}`)
    const cells = teamId === 'home' ? options.homeColumn?.value : null
    return {
      teamId,
      inning,
      column: (cells ?? []).map((cell, at) => ({
        player: {
          gumboId: 10 + at,
          fullName: `Player ${at + 1}`,
          jersey: String(at + 1)
        },
        cell
      }))
    }
  }
  const changes = new FakeChanges()
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
  const render = async (): Promise<void> => {
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            userId="scorer"
            onExit={() => undefined}
            source={source}
            socket={changes}
          />
        </ThemeProvider>
      )
    })
    await settle()
    if (shown('OK')) await click('OK')
  }
  await render()
  return {
    inningReads,
    changes,
    client,
    store,
    other: open,
    session: () => opened!,
    reloads,
    adopted,
    digest,
    tagged,
    reopen: async () => {
      await unmount()
      await render()
    }
  }
}

describe('comparing logs', function () {
  it('finds an action read back in its cleaner’s order the same', function () {
    const tapped: ScoringAction = {
      type: 'lineup',
      kind: 'runner',
      side: 'away',
      base: '2B',
      player: 3
    }
    const read = cleanAction(JSON.parse(JSON.stringify(tapped)))
    if (!('action' in read)) throw new Error(read.problem.message)
    expect(JSON.stringify(read.action)).not.equals(JSON.stringify(tapped))
    expect(sameActions([tapped], [read.action], 'ignored')).equals(true)
    expect(sameActions([tapped], [read.action], 'exact')).equals(true)
    expect(
      sameActions([tapped], [{ ...tapped, base: '3B' }], 'ignored')
    ).equals(false)
    expect(sameActions([tapped], [], 'ignored')).equals(false)
  })

  it('finds a roster read back with its players named by first and last name the same', function () {
    const setup = startingSetup(
      gameFixture,
      scoringRoster(1),
      scoringRoster(10)
    )
    const id = Object.keys(setup.players)[0]
    const player = setup.players[Number(id)]
    // The screen holds the name as written; the server answers its parts.
    const written: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: {
        ...setup,
        players: {
          ...setup.players,
          [id]: { ...player, compactName: 'Player 3', nameFormat: 'full' }
        }
      }
    }
    const read: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: {
        ...setup,
        players: {
          ...setup.players,
          [id]: { ...player, firstName: 'Player', lastName: '3' }
        }
      }
    }
    expect(sameActions([written], [read], 'ignored')).equals(true)
    // Compared exactly, the names' forms differ: the screen takes the read's.
    expect(sameActions([written], [read], 'exact')).equals(false)
    expect(sameActions([written], [written], 'exact')).equals(true)
    // Another player in his place is another roster.
    const other: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: {
        ...setup,
        players: { ...setup.players, [id]: { ...player, id: 999_999 } }
      }
    }
    expect(sameActions([written], [other], 'ignored')).equals(false)
    // The screen syncs a log that names its players otherwise than the read
    // it was reset to, so the session holds the screen's names.
    expect(isRefreshedLog([written], [read])).equals(false)
    expect(isRefreshedLog([written], [written])).equals(true)
    expect(isRefreshedLog([written], undefined)).equals(false)
  })

  it('finds a player added by id and read back under his account’s label the same', function () {
    // The scorer typed a name; the server answers the label his account gives.
    const typed: ScoringAction = {
      type: 'lineup',
      kind: 'addPlayer',
      side: 'home',
      player: 30,
      name: 'Bench Player',
      jersey: '30'
    }
    const read: ScoringAction = { ...typed, name: 'B. Player' }
    expect(sameActions([typed], [read], 'ignored')).equals(true)
    expect(sameActions([typed], [read], 'exact')).equals(false)
    // Another player, or a jersey of his own, is another addition.
    expect(sameActions([typed], [{ ...read, player: 31 }], 'ignored')).equals(
      false
    )
    expect(sameActions([typed], [{ ...read, jersey: '31' }], 'ignored')).equals(
      false
    )
    // Added by name alone, with no id yet, the name is all there is of him.
    const { player: _player, ...byName } = typed
    expect(
      sameActions([byName], [{ ...byName, name: 'B. Player' }], 'ignored')
    ).equals(false)
  })
})

describe('the scoring screen on the game socket', function () {
  for (const kind of ['endHalf', 'endGame'] as const)
    it(`closes the defensive player form after another scorer's ${kind}`, async function () {
      const { changes, other } = await scoring()
      const pitcher = field().players.find(player => player.label === 'P')!
      await act(async () => field().onPlayerTap?.(pitcher.id))
      await settle()
      await click('Create Player')
      expect(document.querySelector('[aria-label="First Name"]')).not.equals(
        null
      )

      const peer = await other()
      expect(peer.apply({ type: 'gameFlow', kind }).problems).deep.equals([])
      await peer.flush()
      await changes.plays()

      expect(document.querySelector('[aria-label="Defensive roster"]')).equals(
        null
      )
      expect(document.querySelector('[aria-label="First Name"]')).equals(null)
      expect((await other()).actions).deep.equals([{ type: 'gameFlow', kind }])
    })

  it('accepts a pitch immediately after its own echoed save without waiting for a read', async function () {
    const { changes, store, other, reloads } = await scoring({ digests: true })
    await click('Ball')
    await settle()
    const digest = (await store.load('g1')).playsDigest!
    await act(async () => {
      for (const listener of changes.listeners)
        listener({
          type: 'change',
          gameId: 'g1',
          kind: 'playEdits',
          at: '2026-11-05T12:00:00Z',
          data: {
            generation: 0,
            fromDigest: 'before',
            namesDigest: 'names',
            edits: [],
            currentPlay: null,
            digest
          }
        })
      document
        .querySelector<HTMLElement>('[aria-label="Called Strike"]')!
        .click()
    })
    await settle()
    // Once the new pitch saves, the older notice needs a canonical read:
    // the same digest could also have been restored by another scorer.
    expect(reloads).deep.equals([false])
    expect(document.body.textContent).not.includes(
      'Check the play and try again'
    )
    expect((await other()).actions).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' }
    ])
  })

  it('keeps a local appearance editable while an older read finishes', async function () {
    const { changes, other, store } = await scoring()
    await click('Ball')
    await settle()
    const load = store.load
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let first = true
    store.load = async id => {
      const snapshot = await load(id)
      if (first) {
        first = false
        await held
      }
      return snapshot
    }
    await changes.plays()
    await click('Ball')
    release()
    await settle()
    expect(document.body.textContent).includes('2 balls 0 strikes')
    expect((await other()).actions).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' }
    ])
  })

  it('accepts the first local pitch while an older peer read is pending', async function () {
    const { changes, other, store } = await scoring()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    const load = store.load
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let first = true
    store.load = async id => {
      const snapshot = await load(id)
      if (first) {
        first = false
        await held
      }
      return snapshot
    }
    await changes.plays()
    await click('Called Strike')
    expect(document.body.textContent).includes('0 balls 1 strikes')
    release()
    await settle()
    expect(document.body.textContent).includes('0 balls 1 strikes')
    expect((await other()).actions).deep.equals([{ type: 'pitch', call: 'C' }])
  })

  it('hands off on the first tap after displaying a peer pitch even while another read is pending', async function () {
    const { changes, other, store } = await scoring()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.plays()
    expect(document.body.textContent).includes('1 balls 0 strikes')
    const load = store.load
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let first = true
    store.load = async id => {
      const snapshot = await load(id)
      if (first) {
        first = false
        await held
      }
      return snapshot
    }
    const save = store.save
    let saves = 0
    store.save = async (id, change) => {
      saves++
      return await save(id, change)
    }
    await changes.plays()
    await click('Called Strike')
    expect(document.body.textContent).includes('1 balls 1 strikes')
    release()
    await settle()
    expect(document.body.textContent).includes('1 balls 1 strikes')
    expect(saves).equals(1)
    expect((await other()).actions).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' }
    ])
  })

  it('retries a failed remote read once the network is back, without waiting for another pitch', async function () {
    const { changes, other, store } = await scoring()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    const load = store.load
    let fail = true
    store.load = async id => {
      if (fail) {
        fail = false
        throw new Error('Temporary connection loss')
      }
      return await load(id)
    }
    await changes.plays()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1100))
    })
    await settle()
    expect(document.body.textContent, 'nothing on a timer').not.includes(
      '1 balls 0 strikes'
    )
    await act(async () => {
      window.dispatchEvent(new window.Event('online'))
    })
    await settle()
    expect(document.body.textContent).includes('1 balls 0 strikes')
  })

  it('follows a winning unfinished award after its own pitch is superseded', async () => {
    const { other, store, session } = await scoring()
    const peer = await other()
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const save = store.save
    let saves = 0
    store.save = async () => {
      saves++
      await held
      return { ...(await store.load('g1')), superseded: true }
    }
    await click('Ball')
    peer.apply({ type: 'result', eventType: 'hit_by_pitch' })
    // Save the peer independently while the screen's earlier request is held.
    store.save = save
    await peer.flush()
    const stored = store.games.get('g1')!
    stored.scoringMutation = {
      at: Date.now() + 1000,
      id: 'peer-award',
      revision: 0,
      frontier: 0
    }
    store.save = async () => {
      saves++
      return await store.load('g1')
    }
    const before = JSON.stringify(await store.load('g1'))
    release()
    await settle()
    expect(session().rebaseFollowsPeer).equals(true)
    expect(saves).equals(1)
    expect(JSON.stringify(await store.load('g1'))).equals(before)
    expect(
      session().actions.some(
        action => action.type === 'gameFlow' && action.kind === 'closePlay'
      )
    ).equals(false)
  })

  it('keeps a peer award passive after a roster-only Undo rebases', async () => {
    const { other, store, session } = await scoring()
    await click('Ball')
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const last = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reorder "]')
    ].at(-1)!
    for (const key of ['Enter', 'ArrowUp', 'Enter'])
      await act(async () => {
        last.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await click('Save Rosters')
    await settle()
    const peer = await other()
    const save = store.save
    let entered = false
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    store.save = async () => {
      entered = true
      await held
      throw new HttpError('conflict', 'Scoring changed', { stale: true })
    }
    await click('Undo Set team roster')
    for (let i = 0; i < 50; i++) {
      if (entered) break
      await settle()
    }
    expect(entered).equals(true)
    store.save = save
    peer.apply({ type: 'result', eventType: 'hit_by_pitch' })
    await peer.flush()
    const posts: SaveChange[] = []
    store.save = async (id, change) => {
      posts.push(change)
      return await save(id, change)
    }
    release()
    await settle()
    expect(session().rebases).equals(1)
    expect(session().rebaseFollowsPeer).equals(true)
    expect(
      session().actions.some(
        action => action.type === 'gameFlow' && action.kind === 'closePlay'
      )
    ).equals(false)
    expect(
      posts.every(
        post => post.scoringMutation == null && post.plays.length === 0
      )
    ).equals(true)
    const stored = await other()
    expect(stored.state.pending).not.equals(null)
  })

  it('never saves a close synthesized while displaying a remote award', async function () {
    const { changes, other, store } = await scoring()
    const peer = await other()
    peer.apply({ type: 'result', eventType: 'hit_by_pitch' })
    await peer.flush()
    const before = JSON.stringify(await store.load('g1'))
    await changes.plays()
    await settle()
    expect(JSON.stringify(await store.load('g1'))).equals(before)
  })

  it(
    'holds an out-at-home selection against peer updates while choosing the thrower',
    steadily(async () => {
      const { changes, other, session } = await scoring()
      const peer = await other()
      peer.apply({ type: 'result', eventType: 'triple' })
      peer.apply({ type: 'gameFlow', kind: 'closePlay' })
      peer.apply({ type: 'ballInPlay', contact: 'swing' })
      peer.apply({ type: 'result', eventType: 'single' })
      await peer.flush()
      await changes.plays()
      expect(
        document.querySelector('[aria-label^="Home plate decision"]')
      ).not.equals(null)
      await click('Out')
      // What the peer's plays and the press replaced fades out first.
      await pass(600)
      const before = session().actions
      const choosing = document.body.textContent
      peer.apply({
        type: 'runnerMovement',
        runner: peer.state.homeQueue[0],
        to: 'home'
      })
      peer.apply({ type: 'gameFlow', kind: 'closePlay' })
      peer.apply({ type: 'pitch', call: 'B' })
      await peer.flush()
      await changes.plays()
      await pass(600)
      expect(session().actions).deep.equals(before)
      expect(document.body.textContent).equals(choosing)
    })
  )

  it('keeps following after refused dictation on a peer’s unfinished play', async () => {
    const originalSocket = globalThis.WebSocket
    const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const sockets: FakeDictationSocket[] = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
    try {
      const { changes, other, session } = await scoring({ dictation: true })
      const peer = await other()
      peer.apply({ type: 'ballInPlay', contact: 'swing' })
      peer.apply({ type: 'result', eventType: 'single' })
      await peer.flush()
      await changes.plays()
      const press = async (type: string): Promise<void> => {
        await act(async () => {
          document
            .querySelector('[aria-label="Dictation"]')!
            .dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
        })
      }
      await press('pointerdown')
      await press('pointerup')
      await settle()
      await act(async () => {
        sockets.at(-1)!.open()
      })
      await press('pointerdown')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      const start = sockets.at(-1)!.frames.at(-1)!
      expect(start.kind).equals('start')
      await press('pointerup')
      const before = session().actions
      await act(async () => {
        sockets.at(-1)!.reply({
          kind: 'actions',
          id: start.id,
          transcript: 'Runner steals home',
          actions: [
            {
              type: 'baseRunning',
              kind: 'steal',
              runner: 9,
              to: 'home'
            }
          ],
          roster: [],
          dropped: []
        })
      })
      await settle()
      expect(session().actions).deep.equals(before)
      expect(document.body.textContent).includes('That runner is not on base')
      peer.apply({ type: 'gameFlow', kind: 'closePlay' })
      peer.apply({ type: 'pitch', call: 'B' })
      await peer.flush()
      await changes.plays()
      expect(document.body.textContent).includes('1 balls 0 strikes 0 outs')
      expect(session().actions).deep.equals(peer.actions)
    } finally {
      globalThis.WebSocket = originalSocket
      if (devices == null)
        delete (navigator as { mediaDevices?: unknown }).mediaDevices
      else Object.defineProperty(navigator, 'mediaDevices', devices)
    }
  })
  it('keeps a dictated question asked after an Undo that took back a read’s roster', async () => {
    const originalSocket = globalThis.WebSocket
    const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const sockets: FakeDictationSocket[] = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
    try {
      const rosters = {
        value: { away: scoringRoster(1), home: scoringRoster(10) }
      }
      const { changes, session } = await scoring({ dictation: true, rosters })
      await click('Ball')
      await session().flush()
      // A read only reconciles the rosters: the screen keeps its history.
      rosters.value = grownRosters()
      await changes.plays()
      expect(shown('Undo Ball')).equals(true)
      const press = async (type: string): Promise<void> => {
        await act(async () => {
          document
            .querySelector('[aria-label="Dictation"]')!
            .dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
        })
      }
      await press('pointerdown')
      await press('pointerup')
      await settle()
      await act(async () => {
        sockets.at(-1)!.open()
      })
      await press('pointerdown')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      const start = sockets.at(-1)!.frames.at(-1)!
      expect(start.kind).equals('start')
      await press('pointerup')
      // "Undo, fly out": the Undo takes back the Ball, the rest asks who
      // caught it.
      await act(async () => {
        sockets.at(-1)!.reply({
          kind: 'actions',
          id: start.id,
          transcript: 'Undo, fly out',
          actions: [
            { type: 'ballInPlay', contact: 'swing' },
            { type: 'result', eventType: 'field_out', outBy: 'catch' }
          ],
          roster: [],
          dropped: [],
          undo: true
        })
      })
      await settle()
      expect(document.body.textContent).includes('Who caught it?')
      expect(document.body.textContent).includes('Undid Ball')
      expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    } finally {
      globalThis.WebSocket = originalSocket
      if (devices == null)
        delete (navigator as { mediaDevices?: unknown }).mediaDevices
      else Object.defineProperty(navigator, 'mediaDevices', devices)
    }
  })
  it('holds together through a roster read mid-walk, the network dropping before its close, an offline Undo, a dictated play and another read', async () => {
    const originalSocket = globalThis.WebSocket
    const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const sockets: FakeDictationSocket[] = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
    try {
      const rosters = {
        value: { away: scoringRoster(1), home: scoringRoster(10) }
      }
      const { changes, session, other, store } = await scoring({
        dictation: true,
        rosters
      })
      const scoredOf = (actions: readonly ScoringAction[]): ScoringAction[] =>
        actions.filter(action => action.type !== 'lineup')
      const ball: ScoringAction = { type: 'pitch', call: 'B' }
      const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
      const coachsPlayer = (): string | undefined =>
        session().state.gameData.players[30]?.fullName
      // A walk: the fourth ball saved, the walk not yet closed, and a coach
      // adds a player meanwhile. The read waits for the walk.
      for (let pitch = 1; pitch <= 4; pitch++) {
        await click('Ball')
        if (pitch < 4) await settle()
      }
      await session().flush()
      rosters.value = grownRosters()
      await changes.plays()
      expect(session().state.gameData.players[30]).equals(undefined)
      // The network drops before the walk closes. The walk closes by itself
      // offline, and the coach's player comes in from the rosters the device
      // holds.
      const { load, save } = store
      let online = false
      store.load = async id => {
        if (!online) throw new Error('Temporary connection loss')
        return await load(id)
      }
      store.save = async (id, change) => {
        if (!online) throw new Error('Temporary connection loss')
        return await save(id, change)
      }
      await finishMoves()
      await settle()
      expect(coachsPlayer()).equals('Player 30')
      expect(scoredOf(session().actions)).deep.equals([
        ball,
        ball,
        ball,
        ball,
        close
      ])
      // Still offline, the scorer takes the fourth ball back and enters it
      // again; the coach's player stays throughout.
      await click('Undo Ball')
      await settle()
      expect(document.body.textContent).includes('3 balls 0 strikes')
      expect(coachsPlayer()).equals('Player 30')
      await click('Ball')
      await settle()
      await finishMoves()
      await settle()
      expect(coachsPlayer()).equals('Player 30')
      expect(scoredOf(session().actions)).deep.equals([
        ball,
        ball,
        ball,
        ball,
        close
      ])
      // Back online: what was scored offline reaches the server.
      online = true
      await act(async () => {
        window.dispatchEvent(new window.Event('online'))
      })
      await settle()
      await session().flush()
      await settle()
      expect(session().holdsRead).equals(false)
      expect(scoredOf((await other()).actions)).deep.equals(
        scoredOf(session().actions)
      )
      // A dictated pitch to the next batter.
      const press = async (type: string): Promise<void> => {
        await act(async () => {
          document
            .querySelector('[aria-label="Dictation"]')!
            .dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
        })
      }
      await press('pointerdown')
      await press('pointerup')
      await settle()
      await act(async () => {
        sockets.at(-1)!.open()
      })
      await press('pointerdown')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      const start = sockets.at(-1)!.frames.at(-1)!
      expect(start.kind).equals('start')
      await press('pointerup')
      await act(async () => {
        sockets.at(-1)!.reply({
          kind: 'actions',
          id: start.id,
          transcript: 'Called strike',
          actions: [{ type: 'pitch', call: 'C' }],
          roster: [],
          dropped: []
        })
      })
      await settle()
      await finishMoves()
      await session().flush()
      await settle()
      expect(document.body.textContent).includes('0 balls 1 strikes')
      // Another read names the players otherwise: the screen keeps its
      // history, and nothing is cut, held or lost.
      store.load = async id =>
        JSON.parse(
          JSON.stringify(await load(id)).replace(
            /"fullName":"Player (\d+)"/g,
            '"fullName":"P $1"'
          )
        ) as StoredGame
      await changes.plays()
      await settle()
      await session().flush()
      expect(session().holdsRead).equals(false)
      expect(session().pending).equals(0)
      const scored = [
        ball,
        ball,
        ball,
        ball,
        close,
        { type: 'pitch', call: 'C' }
      ]
      expect(scoredOf(session().actions)).deep.equals(scored)
      expect(scoredOf((await other()).actions)).deep.equals(scored)
      expect(session().state.gameData.players[30]).not.equals(undefined)
      expect(
        [...document.querySelectorAll('[aria-label^="Undo"]')].length
      ).greaterThan(0)
    } finally {
      globalThis.WebSocket = originalSocket
      if (devices == null)
        delete (navigator as { mediaDevices?: unknown }).mediaDevices
      else Object.defineProperty(navigator, 'mediaDevices', devices)
    }
  })
  it('keeps local ownership after Undo during an accepted dictation reel', async () => {
    // Observe the actual ownership transition, independently of whether a
    // later peer read is safe once the scorer returns to a between-pitch state.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const adopt = ScoringFollow.prototype.adopt
    let adoptions = 0
    ScoringFollow.prototype.adopt = function (generation) {
      adoptions++
      return adopt.call(this, generation)
    }
    const originalSocket = globalThis.WebSocket
    const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const sockets: FakeDictationSocket[] = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
    try {
      const { changes, other, session } = await scoring({ dictation: true })
      const peer = await other()
      peer.apply({ type: 'pitch', call: 'B' })
      await peer.flush()
      await changes.plays()
      const press = async (type: string): Promise<void> => {
        await act(async () => {
          document
            .querySelector('[aria-label="Dictation"]')!
            .dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
        })
      }
      await press('pointerdown')
      await press('pointerup')
      await settle()
      await act(async () => {
        sockets.at(-1)!.open()
      })
      await press('pointerdown')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      const start = sockets.at(-1)!.frames.at(-1)!
      expect(start.kind).equals('start')
      await press('pointerup')
      const before = [...session().actions]
      await act(async () => {
        sockets.at(-1)!.reply({
          kind: 'actions',
          id: start.id,
          transcript: 'Single',
          actions: [
            { type: 'ballInPlay', contact: 'swing' },
            { type: 'result', eventType: 'single' }
          ],
          roster: [],
          dropped: []
        })
      })
      await settle()
      await session().flush()
      expect(session().actions).not.deep.equals(before)
      // The mounted field has not delivered its animation completion.
      expect(field().players.some(player => player.motion != null)).equals(true)
      adoptions = 0
      await act(async () => {
        document
          .querySelector('[aria-label^="Undo "]')!
          .dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      })
      await settle()
      await session().flush()
      expect(session().actions).deep.equals(before)
      expect(adoptions).equals(0)
      expect(document.body.textContent).includes('1 balls 0 strikes 0 outs')
    } finally {
      ScoringFollow.prototype.adopt = adopt
      globalThis.WebSocket = originalSocket
      if (devices == null)
        delete (navigator as { mediaDevices?: unknown }).mediaDevices
      else Object.defineProperty(navigator, 'mediaDevices', devices)
    }
  })
  it('preserves a dictated question while following, then resumes after dismissal', async () => {
    const originalSocket = globalThis.WebSocket
    const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const sockets: FakeDictationSocket[] = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
    try {
      const { changes, other, session } = await scoring({ dictation: true })
      const peer = await other()
      for (let i = 0; i < 2; i++) {
        peer.apply({ type: 'result', eventType: 'hit_by_pitch' })
        peer.apply({ type: 'gameFlow', kind: 'closePlay' })
      }
      await peer.flush()
      await changes.plays()
      const press = async (type: string): Promise<void> => {
        await act(async () => {
          document
            .querySelector('[aria-label="Dictation"]')!
            .dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
        })
      }
      await press('pointerdown')
      await press('pointerup')
      await settle()
      await act(async () => {
        sockets.at(-1)!.open()
      })
      await press('pointerdown')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 350))
      })
      const start = sockets.at(-1)!.frames.at(-1)!
      expect(start.kind).equals('start')
      await press('pointerup')
      const before = session().actions
      await act(async () => {
        sockets.at(-1)!.reply({
          kind: 'actions',
          id: start.id,
          transcript: 'Ground ball, fielders choice',
          actions: [
            {
              type: 'ballInPlay',
              contact: 'swing',
              trajectory: 'ground_ball',
              fielder: setupOf(peer.state).sides.home.defense.SS
            },
            { type: 'result', eventType: 'fielders_choice' }
          ],
          roster: [],
          dropped: []
        })
      })
      await settle()
      expect(session().actions).deep.equals(before)
      expect(shown(lstrings.dictation_dismiss_question)).equals(true)
      peer.apply({ type: 'pitch', call: 'B' })
      await peer.flush()
      await changes.plays()
      expect(shown(lstrings.dictation_dismiss_question)).equals(true)
      expect(session().actions).deep.equals(before)
      await click(lstrings.dictation_dismiss_question)
      await settle()
      expect(shown(lstrings.dictation_dismiss_question)).equals(false)
      expect(document.body.textContent).includes('1 balls 0 strikes 0 outs')
      expect(session().actions).deep.equals(peer.actions)
    } finally {
      globalThis.WebSocket = originalSocket
      if (devices == null)
        delete (navigator as { mediaDevices?: unknown }).mediaDevices
      else Object.defineProperty(navigator, 'mediaDevices', devices)
    }
  })
  it('keeps following after adopting a peer’s unfinished single', async function () {
    const { changes, other, session } = await scoring()
    const peer = await other()
    peer.apply({ type: 'ballInPlay', contact: 'swing' })
    peer.apply({ type: 'result', eventType: 'single' })
    await peer.flush()
    await changes.plays()
    expect(shown('Finish at-bat')).equals(true)
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    expect(document.body.textContent).includes('0 balls 0 strikes 0 outs')
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.plays()
    expect(document.body.textContent).includes('1 balls 0 strikes 0 outs')
    expect(session().actions).deep.equals(peer.actions)
  })

  for (const notice of ['plans', 'resync'] as const)
    it(`keeps following an unfinished single through a ${notice} notice, holding a coach’s column until the play is closed`, async () => {
      const { changes, other, session, store, inningReads } = await scoring({
        homeColumn: { value: PLAN_SWAPPED }
      })
      const peer = await other()
      peer.apply({ type: 'ballInPlay', contact: 'swing' })
      peer.apply({ type: 'result', eventType: 'single' })
      await peer.flush()
      await changes.plays()
      expect(shown('Finish at-bat')).equals(true)
      const saved = JSON.stringify(await store.load('g1'))
      await changes.emit(
        notice === 'resync'
          ? { type: 'resync', gameId: 'g1' }
          : {
              type: 'change',
              gameId: 'g1',
              kind: 'plans',
              at: '2026-10-12T12:00:00Z',
              data: { teamId: 'home', inning: 1 }
            }
      )
      // A coach's change is downloaded, and changes nothing mid-play.
      expect(inningReads).deep.equals(notice === 'plans' ? ['home 1'] : [])
      expect(JSON.stringify(await store.load('g1'))).equals(saved)
      peer.apply({ type: 'gameFlow', kind: 'closePlay' })
      await peer.flush()
      await changes.plays()
      let scorer = peer
      if (notice === 'plans') {
        // At rest, the coach's column held through the play is applied.
        await session().flush()
        const after = session().actions.slice(peer.actions.length)
        expect(session().actions.slice(0, peer.actions.length)).deep.equals(
          peer.actions
        )
        expect(after).has.length(1)
        expect(after[0]).to.include({ type: 'lineup', kind: 'roster' })
        scorer = await other()
      } else expect(session().actions).deep.equals(peer.actions)
      scorer.apply({ type: 'pitch', call: 'B' })
      await scorer.flush()
      await changes.plays()
      expect(document.body.textContent).includes('1 balls 0 strikes 0 outs')
      expect(session().actions).deep.equals(scorer.actions)
    })

  it('adopts a peer Undo that restores one of its earlier saved digests', async () => {
    const { changes, other, session, store } = await scoring({ digests: true })
    await click('Ball')
    await session().flush()
    const earlier = (await store.load('g1')).playsDigest!
    await click('Called Strike')
    await session().flush()
    expect(session().holdsPlays(earlier)).equals(false)
    const peer = await other()
    expect(peer.undo().problems).deep.equals([])
    await peer.flush()
    expect((await store.load('g1')).playsDigest).equals(earlier)
    await changes.plays(earlier)
    expect(session().actions).deep.equals(peer.actions)
    expect(document.body.textContent).includes('1 balls 0 strikes')
  })

  it('reads a delayed older echo without rolling back the current score or Undo', async () => {
    const { changes, session, store } = await scoring({ digests: true })
    await click('Ball')
    await session().flush()
    const earlier = (await store.load('g1')).playsDigest!
    await click('Called Strike')
    await session().flush()
    await changes.plays(earlier)
    expect(document.body.textContent).includes('1 balls 1 strikes')
    await click('Undo Called Strike')
    await session().flush()
    expect(document.body.textContent).includes('1 balls 0 strikes')
  })

  it('adopts a peer Undo while its own third-out presentation is still running', async () => {
    const { changes, other, session } = await scoring()
    const setup = await other()
    const initial = overrideOf(setup.state)
    expect(
      setup.apply({
        type: 'gameFlow',
        kind: 'override',
        ...initial,
        batter: initial.batter ?? undefined,
        pitcher: initial.pitcher ?? undefined,
        outs: 2
      }).problems
    ).deep.equals([])
    setup.apply({ type: 'pitch', call: 'C' })
    setup.apply({ type: 'pitch', call: 'C' })
    await setup.flush()
    await changes.plays()
    await click('Called Strike')
    await session().flush()
    const animated = field()
    const motion = (
      animated as unknown as {
        players: Array<{ motion?: { id: string; generation: number } }>
      }
    ).players.find(player => player.motion != null)?.motion
    expect(motion).not.equals(undefined)
    const peer = await other()
    expect(peer.undo().problems).deep.equals([])
    while (peer.state.liveData.linescore.outs === 3)
      expect(peer.undo().problems).deep.equals([])
    await peer.flush()
    await changes.plays()
    expect(session().actions).deep.equals(peer.actions)
    expect(document.body.textContent).includes('0 balls 2 strikes 2 outs')
    await act(async () => {
      animated.onMovementComplete?.(motion!.id, motion!.generation)
    })
    await session().flush()
    expect(session().actions).deep.equals(peer.actions)
  })

  it('keeps following peer completion after a canceled runner drag', async () => {
    const { changes, other, session } = await scoring()
    const peer = await other()
    peer.apply({ type: 'ballInPlay', contact: 'swing' })
    peer.apply({ type: 'result', eventType: 'single' })
    await peer.flush()
    await changes.plays()
    expect(shown('Finish at-bat')).equals(true)
    await act(async () => {
      field().onGestureActive?.(true)
    })
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    expect(shown('Finish at-bat')).equals(true)
    await act(async () => {
      field().onGestureActive?.(false)
    })
    await settle()
    expect(session().actions).deep.equals(peer.actions)
    await untilGone('Finish at-bat')
  })

  it('resumes peer following after Undo cancels an uncommitted runner out', async () => {
    const { changes, other, session } = await scoring()
    const peer = await other()
    peer.apply({ type: 'ballInPlay', contact: 'swing' })
    peer.apply({ type: 'result', eventType: 'single' })
    await peer.flush()
    await changes.plays()
    const before = [...session().actions]
    await act(async () => {
      const view = field()
      const runner = view.players.find(
        player =>
          player.playerId === peer.state.liveData.linescore.offense.first?.id
      )!
      view.onRunnerDrop!(runner.id, 2, 'out', view.interaction!.generation)
    })
    expect(document.body.textContent).includes('Tap or drag a player')
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    expect(session().actions).deep.equals(before)
    await click(
      document
        .querySelector('[aria-label^="Undo "]')!
        .getAttribute('aria-label')!
    )
    await settle()
    expect(session().actions).deep.equals(peer.actions)
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.plays()
    expect(document.body.textContent).includes('1 balls 0 strikes 0 outs')
  })

  /**
   * The runner on first dropped on Safe at second by this scorer, who has
   * "Runner advance" open while another scorer records `theirs`, then picks
   * Steal. The clock stands from the pick on.
   */
  async function stealBehind(...theirs: ScoringAction[]): Promise<
    Awaited<ReturnType<typeof scoring>> & {
      runner: number
      /** The bar's words, while it stands. */
      words: () => string | null | undefined
      /** What the server's game holds since the runner reached first. */
      stored: () => Promise<ScoringAction[]>
    }
  > {
    const run = await scoring({ tags: true })
    const { changes, other, session, store } = run
    checkingIdentity(store)
    const peer = await other()
    const record = async (...actions: ScoringAction[]): Promise<void> => {
      for (const action of actions)
        expect(peer.apply(action).problems).deep.equals([])
      await peer.flush()
      await changes.plays()
      await settle()
    }
    await record(
      { type: 'result', eventType: 'hit_by_pitch' },
      { type: 'gameFlow', kind: 'closePlay' }
    )
    await finishMoves()
    const runner = peer.state.liveData.linescore.offense.first!.id
    await act(async () => {
      const view = field()
      const player = view.players.find(each => each.playerId === runner)!
      view.onRunnerDrop!(player.id, 2, 'safe', view.interaction!.generation)
      view.onGestureActive?.(false)
    })
    await settle()
    expect(shown('Steal')).equals(true)
    await record(
      ...theirs.map(action =>
        action.type === 'runnerMovement' ? { ...action, runner } : action
      )
    )
    // The sheet stays up over the game as it was.
    expect(shown('Steal')).equals(true)
    mock.timers.enable({ apis: ['setTimeout'] })
    await click('Steal')
    for (let i = 0; i < 4; i++)
      await act(async () => {
        await session().flush()
      })
    return {
      ...run,
      runner,
      words: () =>
        document.querySelector('[data-testid="scoringNotice"]')?.textContent,
      stored: async () => (await other()).actions.slice(2)
    }
  }

  it('records a steal picked after another scorer’s pitch arrived, once (U13)', async function () {
    try {
      const ball: ScoringAction = { type: 'pitch', call: 'B' }
      const { session, stored, runner, words } = await stealBehind(ball)
      const steal = {
        type: 'runnerMovement',
        runner,
        to: '2B',
        reason: 'Steal'
      }
      expect(await stored()).deep.equals([ball, steal])
      expect(session().actions.slice(2)).deep.equals([ball, steal])
      expect(session().state.liveData.linescore.offense.second?.id).equals(
        runner
      )
      expect(session().unhanded).equals(0)
      expect(words()).equals(undefined)
    } finally {
      mock.timers.reset()
    }
  })

  it('tells for eight seconds that the play moved on from a steal, an event still tagged meanwhile (U13)', async function () {
    try {
      const moved: ScoringAction = {
        type: 'runnerMovement',
        runner: 0,
        to: '2B',
        reason: 'Other'
      }
      const run = await stealBehind(moved)
      const { session, stored, runner, words, tagged } = run
      const told = 'The play moved on, so the steal was not recorded.'
      expect(await stored()).deep.equals([{ ...moved, runner }])
      expect(session().actions.slice(2)).deep.equals([{ ...moved, runner }])
      expect(words()).equals(told)
      expect(session().problem).equals(null)
      // Nothing is unsaved, so a tag is taken while the words stand, once the
      // runner's sheet has gone.
      await act(async () => {
        mock.timers.tick(1000)
      })
      const target = session().eventTargets.at(-1)!
      await act(async () => {
        screen().onTagSelect!(target)
      })
      await act(async () => {
        mock.timers.tick(1000)
      })
      expect(shown('New tag')).equals(true)
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="New tag"]'
      )!
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(input, 'great jump')
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      await click('Save tag')
      for (let i = 0; i < 4; i++) await act(async () => undefined)
      expect(tagged).deep.equals(['great jump'])
      expect(words()).equals(told)
      await act(async () => {
        mock.timers.tick(5999)
      })
      expect(words()).equals(told)
      await act(async () => {
        mock.timers.tick(1)
      })
      expect(words()).equals(undefined)
    } finally {
      mock.timers.reset()
    }
  })

  it('keeps following after a same-base Safe drop and its batched gesture release', async () => {
    const { changes, other, session } = await scoring()
    const peer = await other()
    peer.apply({ type: 'ballInPlay', contact: 'swing' })
    peer.apply({ type: 'result', eventType: 'single' })
    await peer.flush()
    await changes.plays()
    await act(async () => {
      field().onGestureActive?.(true)
    })
    await act(async () => {
      const view = field()
      const runner = view.players.find(
        player =>
          player.playerId === peer.state.liveData.linescore.offense.first?.id
      )!
      view.onRunnerDrop!(runner.id, 1, 'safe', view.interaction!.generation)
      view.onGestureActive?.(false)
    })
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    expect(session().actions).deep.equals(peer.actions)
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.plays()
    expect(document.body.textContent).includes('1 balls 0 strikes 0 outs')
  })

  it('keeps a committed runner advance locally owned through gesture release', async () => {
    const { changes, other, session } = await scoring()
    const peer = await other()
    peer.apply({ type: 'ballInPlay', contact: 'swing' })
    peer.apply({ type: 'result', eventType: 'single' })
    await peer.flush()
    await changes.plays()
    await act(async () => {
      const view = field()
      const runner = view.players.find(
        player =>
          player.playerId === peer.state.liveData.linescore.offense.first?.id
      )!
      view.onRunnerDrop!(runner.id, 2, 'safe', view.interaction!.generation)
      view.onGestureActive?.(false)
    })
    await session().flush()
    const authored = [...session().actions]
    expect(authored.at(-1)).deep.includes({ type: 'runnerMovement', to: '2B' })
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    expect(session().actions).deep.equals(authored)
  })

  it('authors the explicit Finish tap after following an unfinished play', async function () {
    const { changes, other, session, store } = await scoring()
    const peer = await other()
    peer.apply({ type: 'result', eventType: 'hit_by_pitch' })
    await peer.flush()
    await changes.plays()
    const posts: SaveChange[] = []
    const save = store.save.bind(store)
    store.save = async (id, change) => {
      posts.push(change)
      return await save(id, change)
    }
    const before = Date.now()
    await click('Finish at-bat')
    await session().flush()
    expect(posts).has.length(1)
    expect(posts[0].scoringMutation?.at).within(before, Date.now())
    expect(posts[0].plays).has.length(1)
  })

  it('keeps a saved-history Undo of a peer play open for local correction', async () => {
    const { changes, other, session } = await scoring()
    const peer = await other()
    peer.apply({ type: 'ballInPlay', contact: 'swing' })
    peer.apply({ type: 'result', eventType: 'single' })
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    await click('Undo Last play')
    await session().flush()
    const undone = session().actions
    expect(shown('Finish at-bat')).equals(true)
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.plays()
    expect(session().actions).deep.equals(undone)
    expect(shown('Finish at-bat')).equals(true)
  })

  it('passes the original Undo tap identity into saved history', async () => {
    const { changes, other, session, store } = await scoring()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.plays()
    const tap = {
      at: Date.now() - 1000,
      id: 'undo-input',
      revision: 0,
      frontier: 0
    }
    session().captureScoringAction = () => tap
    const posts: SaveChange[] = []
    const save = store.save.bind(store)
    store.save = async (id, change) => {
      posts.push(change)
      return await save(id, change)
    }
    await click('Undo Last play')
    await session().flush()
    expect(posts).has.length(1)
    expect(posts[0].scoringMutation).includes({ at: tap.at, id: tap.id })
    expect(document.body.textContent).includes('0 balls 0 strikes')
  })

  for (const dropped of [false, true])
    it(`follows ${dropped ? 'dropped' : 'ordinary'} third strike through the next batter`, async () => {
      const { changes, other, session } = await scoring()
      const peer = await other()
      const publish = async (): Promise<void> => {
        await peer.flush()
        await changes.plays()
      }
      peer.apply({ type: 'pitch', call: 'C' })
      peer.apply({ type: 'pitch', call: 'C' })
      await publish()
      if (dropped) {
        peer.apply({ type: 'result', eventType: 'strikeout' })
        await publish()
        const batter = peer.state.liveData.plays.currentPlay!.matchup.batter.id
        peer.apply({ type: 'runnerMovement', runner: batter, to: '1B' })
      } else peer.apply({ type: 'pitch', call: 'C' })
      await publish()
      peer.apply({ type: 'gameFlow', kind: 'closePlay' })
      await publish()
      peer.apply({ type: 'pitch', call: 'B' })
      await publish()
      expect(document.body.textContent).includes('1 balls 0 strikes')
      expect(session().actions).deep.equals(peer.actions)
    })

  it('reads another scorer’s plays in at rest, starting again from them', async function () {
    const { changes, other, reloads } = await scoring()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    await changes.plays()
    expect(document.body.textContent).includes('2 balls 0 strikes')
    expect(reloads).deep.equals([false])
    // The next pitch goes on top of theirs.
    await click('Called Strike')
    await settle()
    const again = await other()
    expect(again.actions).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' }
    ])
  })

  it('keeps its Undo when its own save comes back', async function () {
    const { changes, reloads } = await scoring({ readsChanged: true })
    await click('Ball')
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    // A pitch is in: the last two batters change places.
    const last = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reorder "]')
    ].at(-1)!
    for (const key of ['Enter', 'ArrowUp', 'Enter'])
      await act(async () => {
        last.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await click('Save Rosters')
    await settle()
    expect(shown('Undo Set team roster')).equals(true)
    const asked = reloads.length
    await changes.plays()
    expect(reloads).length(asked + 1)
    expect(shown('Undo Set team roster')).equals(true)
    await click('Undo Set team roster')
    await click('Undo Ball')
    expect(document.body.textContent).includes('0 balls 0 strikes')
  })

  /** The fixture's rosters, the home side's with a player added to it. */
  const grownRosters = (): Record<Side, RosterEntry[]> => {
    const home = scoringRoster(10)
    return {
      away: scoringRoster(1),
      home: [...home, { ...home[8], gumboId: 30, shortName: 'Player 30' }]
    }
  }

  it('keeps its Undo when a read only reconciles the team rosters', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { changes, other, session } = await scoring({ rosters })
    await click('Ball')
    await session().flush()
    expect(shown('Undo Ball')).equals(true)
    // The home team takes on a player: a read reconciles the game with him.
    rosters.value = grownRosters()
    await changes.plays()
    expect(shown('Undo Ball')).equals(true)
    expect(shown('Undo Last play')).equals(false)
    expect(document.body.textContent).includes('1 balls 0 strikes')
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    await click('Undo Ball')
    expect(document.body.textContent).includes('0 balls 0 strikes')
    await settle()
    await session().flush()
    const saved = await other()
    expect(
      saved.actions.filter(action => action.type !== 'lineup')
    ).deep.equals([])
    // The Undo takes back the Ball, not the player the read brought in.
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    expect(saved.state.gameData.players[30]?.fullName).equals('Player 30')
  })

  it('takes the read’s roster back into its own log after an Undo, so the next pitch goes on top of it', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { changes, session } = await scoring({ rosters })
    await click('Ball')
    await session().flush()
    rosters.value = grownRosters()
    await changes.plays()
    await click('Undo Ball')
    await settle()
    // What the screen hands the session from here on is its own log.
    const handed: ScoringAction[][] = []
    const sync = session().sync.bind(session())
    session().sync = (target, ...rest) => {
      handed.push([...target])
      return sync(target, ...rest)
    }
    await click('Called Strike')
    await settle()
    await session().flush()
    const kinds = (actions: readonly ScoringAction[]): string[] =>
      actions.map(action =>
        action.type === 'lineup' ? `lineup:${action.kind}` : action.type
      )
    // The pitch went on top of the roster the read brought: nothing was cut.
    expect(kinds(handed.at(-1)!)).deep.equals(['lineup:roster', 'pitch'])
    expect(kinds(session().actions)).deep.equals(['lineup:roster', 'pitch'])
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  it('offers no Undo of a roster only a read brought in, before a pitch or after its Undo', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { changes, session } = await scoring({ rosters })
    expect(shown('Nothing to undo')).equals(true)
    rosters.value = grownRosters()
    await changes.plays()
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    expect(shown('Nothing to undo')).equals(true)
    expect(shown('Undo Last play')).equals(false)
    expect(document.body.textContent).not.includes('Roster changed')
    await click('Ball')
    expect(shown('Undo Ball')).equals(true)
    await click('Undo Ball')
    await settle()
    expect(shown('Nothing to undo')).equals(true)
    expect(shown('Undo Last play')).equals(false)
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  it('offers no Undo of a roster a read brought in once a pitch saved with it is read back and undone', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    // The server names the stored roster's players in its own form, so the
    // read after the save is taken up.
    const { adopted, changes, session } = await scoring({
      rosters,
      namesInParts: true
    })
    rosters.value = grownRosters()
    await changes.plays()
    expect(shown('Nothing to undo')).equals(true)
    await click('Ball')
    await settle()
    await session().flush()
    await changes.plays()
    expect(adopted.at(-1)).equals(true)
    expect(shown('Undo Ball')).equals(true)
    await click('Undo Ball')
    await settle()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    expect(shown('Nothing to undo')).equals(true)
    expect(shown('Undo Last play')).equals(false)
    expect(session().scoredActions).deep.equals([])
    expect(session().state.gameData.players[30]).not.equals(undefined)
  })

  it('recovers no lineup in the save after a read that took up a roster nobody scored, and does in the one after a roster save', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { adopted, changes, session, store } = await scoring({
      rosters,
      namesInParts: true
    })
    const sent: SaveChange[] = []
    const { save } = store
    store.save = async (gameId, change) => {
      sent.push(change)
      return await save(gameId, change)
    }
    rosters.value = grownRosters()
    await changes.plays()
    await click('Ball')
    await settle()
    await session().flush()
    await changes.plays()
    expect(adopted.at(-1)).equals(true)
    const before = sent.length
    await click('Called Strike')
    await settle()
    await session().flush()
    expect(sent.length).greaterThan(before)
    for (const change of sent.slice(before)) {
      expect(change.scoringMutation).not.equals(undefined)
      expect(change.deviceLineupRecovery).equals(undefined)
    }
    // Undone, the roster is no more a change of this device's than it was.
    const undone = sent.length
    await click('Undo Called Strike')
    await settle()
    await session().flush()
    expect(sent.length).greaterThan(undone)
    for (const change of sent.slice(undone))
      expect(change.deviceLineupRecovery).equals(undefined)
    // One somebody scored here is sent with what recovers it.
    const scored = sent.length
    await saveRosters(session)
    expect(
      sent.slice(scored).some(change => change.deviceLineupRecovery != null)
    ).equals(true)
  })

  it('still offers the Undo of a roster saved here over one a read brought in, once both are read back', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { adopted, changes, other, session } = await scoring({
      rosters,
      namesInParts: true
    })
    rosters.value = grownRosters()
    await changes.plays()
    await click('Ball')
    await settle()
    await session().flush()
    const orders = (): number[][] => {
      const { away, home } = setupOf(session().state).sides
      return [away.battingOrder, home.battingOrder]
    }
    const before = orders()
    await saveRosters(session)
    expect(shown('Undo Set team roster')).equals(true)
    const saved = orders()
    expect(saved).not.deep.equals(before)
    // Another device's pitch has the whole log read back over ours.
    const peer = await other()
    expect(peer.apply({ type: 'pitch', call: 'C' }).problems).deep.equals([])
    await peer.flush()
    await changes.plays()
    expect(adopted.at(-1)).equals(true)
    expect(document.body.textContent).includes('1 balls 1 strikes')
    expect(session().scoredActions).length(4)
    await click('Undo Last play')
    await settle()
    expect(document.body.textContent).includes('1 balls 0 strikes')
    expect(document.body.textContent).includes('Roster changed')
    expect(orders()).deep.equals(saved)
    await click('Undo Last play')
    await settle()
    expect(orders()).deep.equals(before)
    await click('Undo Last play')
    await settle()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    expect(shown('Nothing to undo')).equals(true)
  })

  it('still offers the Undo of a roster another device saved over one a read brought in', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { changes, other, session } = await scoring({
      rosters,
      namesInParts: true
    })
    rosters.value = grownRosters()
    await changes.plays()
    expect(shown('Nothing to undo')).equals(true)
    const coach = await other()
    const setup = setupOf(coach.state)
    const [first, second, ...rest] = setup.sides.home.battingOrder
    setup.sides.home.battingOrder = [second, first, ...rest]
    expect(
      coach.apply({ type: 'lineup', kind: 'roster', side: 'home', setup })
        .problems
    ).deep.equals([])
    await coach.flush()
    await changes.plays()
    // Read once more: what is marked now came through a read already.
    await changes.plays()
    expect(setupOf(session().state).sides.home.battingOrder).deep.equals(
      setup.sides.home.battingOrder
    )
    expect(session().scoredActions).length(2)
    expect(shown('Undo Last play')).equals(true)
    expect(document.body.textContent).includes('Roster changed')
    await click('Undo Last play')
    await settle()
    expect(setupOf(session().state).sides.home.battingOrder).deep.equals([
      first,
      second,
      ...rest
    ])
    expect(shown('Nothing to undo')).equals(true)
  })

  it('names the pitch an Undo takes back when the game opens with a roster read in after it', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { session, reopen } = await scoring({ rosters })
    await click('Ball')
    await session().flush()
    rosters.value = grownRosters()
    await reopen()
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    expect(shown('Undo Last play')).equals(true)
    expect(document.body.textContent).not.includes('Roster changed')
    await click('Undo Last play')
    await settle()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    expect(shown('Nothing to undo')).equals(true)
  })

  it('keeps the Undo of its roster save when a read reconciles the team rosters', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { changes, session } = await scoring({ rosters })
    await click('Ball')
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const last = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reorder "]')
    ].at(-1)!
    for (const key of ['Enter', 'ArrowUp', 'Enter'])
      await act(async () => {
        last.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await click('Save Rosters')
    await settle()
    await session().flush()
    expect(shown('Undo Set team roster')).equals(true)
    rosters.value = grownRosters()
    await changes.plays()
    expect(shown('Undo Set team roster')).equals(true)
    await click('Undo Set team roster')
    await click('Undo Ball')
    expect(document.body.textContent).includes('0 balls 0 strikes')
  })

  /** What the Undo strip says of the step it takes back. */
  const undoDetail = (): string | null | undefined =>
    document.querySelector(
      '[aria-label^="Undo "] [data-testid="scoring-control-label"]'
    )?.textContent
  const expectNothingToUndo = (): void => {
    expect(shown('Nothing to undo')).equals(true)
    expect(shown('Undo Last play')).equals(false)
  }
  const pitch: ScoringAction = { type: 'pitch', call: 'B' }
  const strike: ScoringAction = { type: 'pitch', call: 'C' }
  const strikeout: ScoringAction[] = [
    strike,
    strike,
    strike,
    { type: 'gameFlow', kind: 'closePlay' }
  ]
  /** Taps Hit by Pitch, as a step of the screen's own. */
  async function hitBatterHere(): Promise<void> {
    const more = screen().moreControl as React.ReactElement<{
      onChoose: (input: unknown) => void
    }>
    await act(async () => {
      more.props.onChoose({ action: 'Hit by Pitch' })
    })
    await settle()
    await finishMoves()
    await settle()
  }
  const fixtureRosters = (): { value: Record<Side, RosterEntry[]> } => ({
    value: { away: scoringRoster(1), home: scoringRoster(10) }
  })
  /**
   * A screen opened again on a game that stores a roster only a read added,
   * under no pitch or on top of one step: a Ball, a strikeout, or outs set
   * to 2. The read
   * finds the rosters as `stored`, the home side's with a player added unless
   * said; they become `later` between the save and the opening.
   */
  async function onStoredRoster(
    under: 'nothing' | 'a Ball' | 'a strikeout' | 'set outs',
    options: {
      dictation?: boolean
      tags?: boolean
      stored?: Record<Side, RosterEntry[]>
      later?: Record<Side, RosterEntry[]>
    } = {}
  ): Promise<Awaited<ReturnType<typeof scoring>>> {
    const rosters = fixtureRosters()
    const run = await scoring({
      rosters,
      dictation: options.dictation,
      tags: options.tags
    })
    const writer = await run.other()
    const { batter, pitcher, ...setup } = overrideOf(writer.state)
    const setOuts: ScoringAction = {
      type: 'gameFlow',
      kind: 'override',
      ...setup,
      batter: batter ?? undefined,
      pitcher: pitcher ?? undefined,
      outs: 2
    }
    const kept = {
      nothing: [],
      'a Ball': [pitch],
      'a strikeout': strikeout,
      'set outs': [setOuts]
    }[under]
    for (const action of [...kept, pitch])
      expect(writer.apply(action).problems).deep.equals([])
    await writer.flush()
    rosters.value = options.stored ?? grownRosters()
    expect(await writer.reload()).equals(true)
    expect(writer.undo().problems).deep.equals([])
    await writer.flush()
    rosters.value = options.later ?? rosters.value
    await run.reopen()
    // The first roster is the stored one; the rosters since may add another.
    expect(
      run
        .session()
        .actions.slice(0, kept.length + 1)
        .map(action => (action.type === 'lineup' ? action.kind : action.type))
    ).deep.equals([...kept.map(action => action.type), 'roster'])
    return run
  }

  it('offers nothing to undo once its Undo leaves only a read’s roster', async function () {
    const rosters = fixtureRosters()
    const { changes, session } = await scoring({ rosters })
    await click('Ball')
    await session().flush()
    rosters.value = grownRosters()
    await changes.plays()
    await click('Undo Ball')
    await settle()
    expectNothingToUndo()
    await click('Ball')
    await settle()
    await session().flush()
    await click('Undo Ball')
    await settle()
    expectNothingToUndo()
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  it('offers the pitch on top of a stored read’s roster, then nothing, however often it is reopened', async function () {
    const rosters = { value: grownRosters() }
    const { session, reopen } = await scoring({ rosters })
    await click('Ball')
    await settle()
    await session().flush()
    await reopen()
    expect(shown('Undo Last play')).equals(true)
    expect(undoDetail()).equals('Ball')
    await click('Undo Last play')
    await settle()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    expectNothingToUndo()
    await session().flush()
    await reopen()
    expectNothingToUndo()
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  it('describes and takes back the pitch under a stored read’s roster', async function () {
    const { session } = await onStoredRoster('a Ball')
    expect(shown('Undo Last play')).equals(true)
    expect(undoDetail()).equals('Ball')
    expect(document.body.textContent).includes('1 balls 0 strikes')
    await click('Undo Last play')
    await settle()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    expectNothingToUndo()
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  /** The fixture's rosters without one player, as a coach marks him out. */
  const rostersWithout = (gumboId: number): Record<Side, RosterEntry[]> => {
    const { away, home } = fixtureRosters().value
    const others = (entries: RosterEntry[]): RosterEntry[] =>
      entries.filter(entry => entry.gumboId !== gumboId)
    return { away: others(away), home: others(home) }
  }

  for (const [who, gumboId] of [
    ['pitcher', 10],
    ['batter due', 1]
  ] as const)
    it(`describes outs set before a stored roster that leaves the ${who} out`, async function () {
      const { session } = await onStoredRoster('set outs', {
        stored: rostersWithout(gumboId)
      })
      const { batter, pitcher } = overrideOf(session().state)
      expect(who === 'pitcher' ? pitcher : batter).not.equals(gumboId)
      expect(shown('Undo Last play')).equals(true)
      expect(undoDetail()).equals('Set outs to 2')
    })

  it('keeps the scorer’s own roster save an Undo step once the game is reopened', async function () {
    const { session, reopen } = await scoring({ rosters: fixtureRosters() })
    const batters = (): number[] => [
      ...session().state.liveData.boxscore.teams.away.battingOrder,
      ...session().state.liveData.boxscore.teams.home.battingOrder
    ]
    const before = batters()
    await saveRosters(session)
    const swapped = batters()
    expect(swapped).not.deep.equals(before)
    await reopen()
    expect(batters()).deep.equals(swapped)
    expect(shown('Undo Last play')).equals(true)
    expect(undoDetail()).equals('Roster changed')
    await click('Undo Last play')
    await settle()
    expect(batters()).deep.equals(before)
    expectNothingToUndo()
  })

  it('describes the pitch in the held-open history as the strip does, under a stored read’s roster', async function () {
    await onStoredRoster('a Ball', { tags: true })
    // Held past the 500 ms that open the history.
    await act(async () => {
      document
        .querySelector('[aria-label="Undo Last play"]')!
        .dispatchEvent(
          new window.MouseEvent('mousedown', { bubbles: true, button: 0 })
        )
      await new Promise(resolve => setTimeout(resolve, 650))
    })
    await act(async () => {
      document.dispatchEvent(
        new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
      )
    })
    await settle()
    expect(shown('Dismiss scoring history')).equals(true)
    const { historyRows, historyDetail, tagHistoryDetail } = screen()
    expect(historyRows).has.length(1)
    expect(historyDetail?.primary).equals('Ball')
    expect(historyRows![0].display).deep.equals(historyDetail)
    expect(tagHistoryDetail).deep.equals(historyDetail)
  })

  /**
   * Runs `during` on the screen `open` draws, its microphone at hand: each
   * `sayUndo` dictates "Undo" and answers the line the log then ends with.
   */
  async function dictating(
    open: () => Promise<Awaited<ReturnType<typeof scoring>>>,
    during: (
      run: Awaited<ReturnType<typeof scoring>>,
      sayUndo: () => Promise<void>
    ) => Promise<void>
  ): Promise<void> {
    const originalSocket = globalThis.WebSocket
    const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const sockets: FakeDictationSocket[] = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
    try {
      const run = await open()
      const press = async (type: string): Promise<void> => {
        await act(async () => {
          document
            .querySelector('[aria-label="Dictation"]')!
            .dispatchEvent(new window.MouseEvent(type, { bubbles: true }))
        })
      }
      await press('pointerdown')
      await press('pointerup')
      await settle()
      await act(async () => {
        sockets.at(-1)!.open()
      })
      await during(run, async () => {
        await press('pointerdown')
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 350))
        })
        const start = sockets.at(-1)!.frames.at(-1)!
        expect(start.kind).equals('start')
        await press('pointerup')
        await act(async () => {
          sockets.at(-1)!.reply({
            kind: 'actions',
            id: start.id,
            transcript: 'Undo',
            actions: [],
            roster: [],
            dropped: [],
            undo: true
          })
        })
        await settle()
      })
    } finally {
      globalThis.WebSocket = originalSocket
      if (devices == null)
        delete (navigator as { mediaDevices?: unknown }).mediaDevices
      else Object.defineProperty(navigator, 'mediaDevices', devices)
    }
  }
  /** Fails unless the dictation log says `line` of what an Undo took back. */
  function expectUndid(line: string): void {
    const said = document.body.textContent ?? ''
    const from = said.indexOf('Undid ')
    expect(said.slice(from, from + line.length)).equals(line)
  }

  it('says what a dictated Undo took back under a stored read’s roster', async () => {
    await dictating(
      async () => await onStoredRoster('a Ball', { dictation: true }),
      async ({ session }, sayUndo) => {
        await sayUndo()
        expectUndid('Undid Ball')
        expect(session().state.liveData.linescore.balls).equals(0)
        await sayUndo()
        expect(document.body.textContent).includes('Nothing to undo')
        expectNothingToUndo()
      }
    )
  })

  it('says a dictated Undo of the batter who was up, though the stored roster leaves him out', async () => {
    await dictating(
      async () =>
        await onStoredRoster('a strikeout', {
          dictation: true,
          stored: rostersWithout(1)
        }),
      async ({ session }, sayUndo) => {
        const detail = undoDetail()
        expect(detail).contains('Player 1')
        await sayUndo()
        expectUndid(`Undid ${detail}`)
        const { outs, strikes } = session().state.liveData.linescore
        expect({ outs, strikes }).deep.equals({ outs: 0, strikes: 2 })
      }
    )
  })

  it('says a dictated Undo of outs set before the pitcher was marked out and back in', async () => {
    await dictating(
      async () =>
        await onStoredRoster('set outs', {
          dictation: true,
          stored: rostersWithout(10),
          later: fixtureRosters().value
        }),
      async (_run, sayUndo) => {
        expect(undoDetail()).equals('Set outs to 2')
        await sayUndo()
        expectUndid('Undid Set outs to 2')
        expectNothingToUndo()
      }
    )
  })

  /** Sets the outs to 2 from the scoring menu, as a step of the screen's own. */
  async function setOutsHere(): Promise<void> {
    await click('Open scoring menu')
    await click('Overrides')
    await click('Outs 2')
    await click('Apply Override')
    await settle()
  }

  it('says a dictated Undo of the screen’s own step, not of the roster a read put on it', async () => {
    const rosters = fixtureRosters()
    await dictating(
      async () => await scoring({ rosters, dictation: true }),
      async ({ changes, session }, sayUndo) => {
        await setOutsHere()
        await session().flush()
        rosters.value = grownRosters()
        await changes.plays()
        await sayUndo()
        expectUndid('Undid Set outs to 2')
        expect(session().state.liveData.linescore.outs).equals(0)
        expectNothingToUndo()
      }
    )
  })

  for (const [step, take, label] of [
    ['a result', hitBatterHere, 'Undo Hit by Pitch'],
    ['an override', setOutsHere, 'Undo Override game state']
  ] as const)
    it(`keeps describing ${step} of its own once a read puts a roster on it`, async function () {
      const rosters = fixtureRosters()
      const { changes, session } = await scoring({ rosters })
      await take()
      await session().flush()
      const detail = undoDetail()
      expect(detail).not.equals('Roster changed')
      rosters.value = grownRosters()
      await changes.plays()
      expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
      expect(shown(label), label).equals(true)
      expect(undoDetail()).equals(detail)
      await click(label)
      await settle()
      expectNothingToUndo()
      expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    })

  it('takes back the pitch only, for two Undo taps in one tick over a stored read’s roster', async function () {
    const { session } = await onStoredRoster('a Ball')
    const undo = document.querySelector<HTMLElement>(
      '[aria-label="Undo Last play"]'
    )!
    await act(async () => {
      undo.click()
      undo.click()
    })
    await settle()
    expect(document.body.textContent).includes('0 balls 0 strikes')
    expectNothingToUndo()
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  for (const [change, later] of [
    [
      'a player listed ahead of him joins',
      () => {
        const { away, home } = grownRosters()
        const added = { ...home[8], gumboId: 31, shortName: 'Babe Ruth' }
        return { away, home: [added, ...home] }
      }
    ],
    [
      'his jersey is corrected',
      () => {
        const { away, home } = grownRosters()
        return {
          away,
          home: home.map(entry =>
            entry.gumboId === 30 ? { ...entry, jersey: '77' } : entry
          )
        }
      }
    ],
    ['he leaves the team', () => fixtureRosters().value]
  ] as Array<[string, () => Record<Side, RosterEntry[]>]>) {
    it(`offers nothing to undo over a stored read’s roster alone when ${change} before it is reopened`, async function () {
      await onStoredRoster('nothing', { later: later() })
      expectNothingToUndo()
    })

    it(`takes back the pitch under a stored read’s roster when ${change} before it is reopened`, async function () {
      await onStoredRoster('a Ball', { later: later() })
      expect(shown('Undo Last play')).equals(true)
      expect(undoDetail()).equals('Ball')
      await click('Undo Last play')
      await settle()
      expect(document.body.textContent).includes('0 balls 0 strikes')
      expectNothingToUndo()
    })
  }

  /** Saves the rosters with the last two batters changed places. */
  async function saveRosters(session: () => GameSession): Promise<void> {
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const last = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reorder "]')
    ].at(-1)!
    for (const key of ['Enter', 'ArrowUp', 'Enter'])
      await act(async () => {
        last.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await click('Save Rosters')
    await settle()
    await session().flush()
  }

  /** The names of the first player of each roster the session's log saves. */
  const rosterNames = (session: GameSession): unknown[] =>
    session.actions.flatMap(action => {
      if (action.type !== 'lineup' || !('setup' in action)) return []
      const player = Object.values(action.setup?.players ?? {})[0]
      return [{ firstName: player?.firstName, lastName: player?.lastName }]
    })

  it('takes up the names a read gives its roster once, keeping its Undo', async function () {
    const { changes, session, adopted } = await scoring({
      namesInParts: true
    })
    await click('Ball')
    await saveRosters(session)
    // The server answers the roster's players by first and last name: the
    // screen takes that form up, and its Undo history with it.
    await changes.plays()
    expect(adopted.at(-1)).equals(true)
    expect(shown('Undo Set team roster')).equals(true)
    expect(shown('Undo Last play')).equals(false)
    // The same read again changes nothing.
    await changes.plays()
    expect(adopted.at(-1)).equals(false)
    // The next pitch saves the roster as the server named it, so the read
    // after it is the session's game already, and is not taken up again.
    await click('Called Strike')
    await settle()
    await session().flush()
    expect(rosterNames(session())).deep.equals([
      { firstName: 'Player', lastName: '1' }
    ])
    await changes.plays()
    expect(adopted.at(-1)).equals(false)
    expect(shown('Undo Called Strike')).equals(true)
    await click('Undo Called Strike')
    await click('Undo Set team roster')
    await click('Undo Ball')
    expect(document.body.textContent).includes('0 balls 0 strikes')
  })

  it('keeps the times of a correction made after a read that named its roster’s players', async function () {
    let ms = Date.parse('2026-09-25T12:00:00Z')
    const { changes, session } = await scoring({
      namesInParts: true,
      now: () => new Date(ms)
    })
    /** Taps `label`, saves it, and reads the game back, a second on. */
    const tap = async (label: string): Promise<void> => {
      ms += 1000
      await click(label)
      await settle()
      await session().flush()
      await changes.plays()
    }
    await tap('Ball')
    ms += 1000
    await saveRosters(session)
    await changes.plays()
    for (const label of ['Called Strike', 'Ball', 'Called Strike'])
      await tap(label)
    const times = [...session().actionStamps]
    // A minute and a half on, the scorer takes the pitches back to the first
    // and enters them again, the first of them corrected.
    ms += 90_000
    for (const label of ['Called Strike', 'Ball', 'Called Strike'])
      await tap(`Undo ${label}`)
    for (const label of ['Ball', 'Ball', 'Called Strike']) await tap(label)
    expect([...session().actionStamps]).deep.equals(times)
  })

  it('closes its own third out when a read during it labels the roster’s players otherwise', async function () {
    const { changes, session, store, adopted } = await scoring({
      namesInParts: true
    })
    await saveRosters(session)
    // The server labels each player as his account gives it (`withNames`),
    // here as the public format writes him, not as the scorer's roster did.
    const { load } = store
    store.load = async gameId =>
      JSON.parse(
        JSON.stringify(await load(gameId)).replace(
          /"fullName":"Player (\d+)"/g,
          '"fullName":"P $1"'
        )
      ) as StoredGame
    for (let pitch = 1; pitch <= 9; pitch++) {
      await click('Called Strike')
      await settle()
      await session().flush()
      // Read while the third out is still drawn: the screen's own plays,
      // only labelled otherwise, which it takes up without following.
      if (pitch === 9) await changes.plays()
      await finishMoves()
      await session().flush()
    }
    expect(adopted.at(-1)).equals(true)
    expect(shown('Finish at-bat')).equals(false)
    expect(document.body.textContent).includes('Bottom 1st')
    expect(shown('Undo Last play')).equals(false)
  })

  it('starts again from another scorer’s plays when a read also reconciles the rosters', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { changes, other, session } = await scoring({ rosters })
    await click('Ball')
    await session().flush()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'C' })
    await peer.flush()
    rosters.value = grownRosters()
    await changes.plays()
    expect(document.body.textContent).includes('1 balls 1 strikes')
    // The screen starts again from the server's game: its Ball is history.
    expect(shown('Undo Ball')).equals(false)
    expect(
      session()
        .actions.filter(action => action.type !== 'lineup')
        .map(action => action)
    ).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' }
    ])
  })

  /**
   * The scorer's walk: four balls entered and saved, the walk not yet
   * closed, and a read that only reconciles the rosters held meanwhile.
   */
  const walkWithReadHeld = async (
    options: Parameters<typeof scoring>[0] = {}
  ): Promise<
    Awaited<ReturnType<typeof scoring>> & {
      rosters: { value: Record<Side, RosterEntry[]> }
    }
  > => {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const scored = await scoring({ ...options, rosters })
    for (let pitch = 1; pitch <= 4; pitch++) {
      await click('Ball')
      if (pitch < 4) await settle()
    }
    await scored.session().flush()
    expect(scored.session().playUnderWay).equals(true)
    rosters.value = grownRosters()
    await scored.changes.plays()
    expect(scored.session().state.gameData.players[30]).equals(undefined)
    return { ...scored, rosters }
  }
  const walked: ScoringAction[] = [
    { type: 'pitch', call: 'B' },
    { type: 'pitch', call: 'B' },
    { type: 'pitch', call: 'B' },
    { type: 'pitch', call: 'B' },
    { type: 'gameFlow', kind: 'closePlay' }
  ]
  const scoredOf = (actions: readonly ScoringAction[]): ScoringAction[] =>
    actions.filter(action => action.type !== 'lineup')

  it('closes its own walk by itself when a read during it only reconciles the rosters, then brings the coach’s player in', async function () {
    const { session, reloads, other } = await walkWithReadHeld()
    // Held, the read changes nothing on the screen, and nothing reads again
    // while the walk is under way.
    const read = reloads.length
    await settle()
    expect(document.body.textContent).includes('4 balls 0 strikes')
    expect(reloads).length(read)
    await finishMoves()
    await session().flush()
    await settle()
    // The walk's close brings the coach's player in, with no further read.
    expect(reloads).length(read)
    expect(session().holdsRead).equals(false)
    expect(scoredOf(session().actions)).deep.equals(walked)
    expect(shown('Undo Ball')).equals(true)
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    expect(scoredOf((await other()).actions)).deep.equals(walked)
  })

  it('brings the coach’s player in before the next pitch when its walk closes by itself, so he can bat next', async function () {
    const { session } = await walkWithReadHeld()
    // The correction window runs out: the walk closes on its own, and that
    // close is saved by itself.
    await finishMoves()
    await session().flush()
    await settle()
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    await click('Ball')
    await settle()
    await session().flush()
    const kinds = session().actions.map(action =>
      action.type === 'lineup' ? `lineup:${action.kind}` : action.type
    )
    // The roster stands between the walk's close and the next pitch.
    expect(kinds.slice(-3)).deep.equals(['gameFlow', 'lineup:roster', 'pitch'])
  })

  it('takes up another scorer’s plays read during its own walk, as any read', async function () {
    const { changes, session, other, adopted, rosters } =
      await walkWithReadHeld()
    // Another scorer, who opened the game before the rosters grew, closes
    // the walk.
    const grown = rosters.value
    rosters.value = { away: scoringRoster(1), home: scoringRoster(10) }
    const peer = await other()
    rosters.value = grown
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    await settle()
    expect(adopted.at(-1)).equals(true)
    expect(session().holdsRead).equals(false)
    expect(scoredOf(session().actions)).deep.equals(walked)
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  it('keeps its walk and the coach’s player when the scorer leaves during the walk and comes back', async function () {
    const { session, other, reopen } = await walkWithReadHeld()
    await reopen()
    await settle()
    await finishMoves()
    // Opened again, the walk is the scorer's still: the reconciled rosters
    // never close it, though the screen draws it over.
    expect(session().playUnderWay).equals(true)
    expect(scoredOf(session().actions)).deep.equals(walked.slice(0, 4))
    expect(session().state.gameData.players[30]).equals(undefined)
    expect(document.body.textContent).includes('0 balls 0 strikes')
    // The scorer's next pitch saves the walk's close, and the coach's player
    // comes in with it.
    await click('Ball')
    await settle()
    await session().flush()
    await settle()
    expect(session().playUnderWay).equals(false)
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    const saved = scoredOf((await other()).actions)
    expect(saved).deep.equals([...walked, { type: 'pitch', call: 'B' }])
  })

  it('keeps its walk and the coach’s player when the network drops during the walk', async function () {
    const { session, other, store } = await walkWithReadHeld()
    const { load, save } = store
    let online = false
    store.load = async id => {
      if (!online) throw new Error('Temporary connection loss')
      return await load(id)
    }
    store.save = async (id, change) => {
      if (!online) throw new Error('Temporary connection loss')
      return await save(id, change)
    }
    await finishMoves()
    await settle()
    // Offline, the walk closes on the screen all the same.
    expect(scoredOf(session().actions)).deep.equals(walked)
    online = true
    await act(async () => {
      window.dispatchEvent(new window.Event('online'))
    })
    await settle()
    await session().flush()
    await settle()
    expect(scoredOf((await other()).actions)).deep.equals(walked)
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
  })

  it('authors nothing of another scorer’s decided play when a read following it only labels the players otherwise', async function () {
    const { changes, other, session, store } = await scoring({
      namesInParts: true
    })
    // The rosters saved, so the log names the players in its setup.
    await saveRosters(session)
    const peer = await other()
    peer.apply({ type: 'result', eventType: 'hit_by_pitch' })
    await peer.flush()
    await changes.plays()
    expect(shown('Finish at-bat')).equals(true)
    const scored = (actions: readonly ScoringAction[]): ScoringAction[] =>
      actions.filter(action => action.type !== 'lineup')
    const posts: SaveChange[] = []
    const save = store.save.bind(store)
    store.save = async (id, change) => {
      posts.push(change)
      return await save(id, change)
    }
    // The server labels each player as his account gives it (`withNames`).
    const { load } = store
    store.load = async gameId =>
      JSON.parse(
        JSON.stringify(await load(gameId)).replace(
          /"fullName":"Player (\d+)"/g,
          '"fullName":"P $1"'
        )
      ) as StoredGame
    await changes.plays()
    await settle()
    await finishMoves()
    await session().flush()
    // Following, the screen takes up the read and enters nothing of its own:
    // the other scorer finishes the hit by pitch.
    expect(posts).deep.equals([])
    expect(scored(session().actions)).deep.equals(scored(peer.actions))
    expect(scored((await other()).actions)).deep.equals(scored(peer.actions))
    expect(shown('Finish at-bat')).equals(true)
  })

  it('holds a read that only reconciles the rosters over another scorer’s award, and saves nothing of it', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { changes, other, session, store } = await scoring({ rosters })
    const peer = await other()
    peer.apply({ type: 'result', eventType: 'hit_by_pitch' })
    await peer.flush()
    await changes.plays()
    expect(shown('Finish at-bat')).equals(true)
    const posts: SaveChange[] = []
    const save = store.save.bind(store)
    store.save = async (id, change) => {
      posts.push(change)
      return await save(id, change)
    }
    // A coach adds a bench player: put after the award, his roster would
    // close it on this device, which would then save that close.
    rosters.value = grownRosters()
    await changes.plays()
    await settle()
    await session().flush()
    expect(session().state.gameData.players[30]).equals(undefined)
    expect(posts).deep.equals([])
    expect(shown('Finish at-bat')).equals(true)
    // The other scorer finishes it; that read brings the coach's player too.
    store.save = save
    peer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await peer.flush()
    await changes.plays()
    await settle()
    expect(session().holdsRead).equals(false)
    expect(session().pending).equals(0)
    expect(session().state.gameData.players[30]?.fullName).equals('Player 30')
    expect(
      session().actions.filter(action => action.type !== 'lineup')
    ).deep.equals([
      { type: 'result', eventType: 'hit_by_pitch' },
      { type: 'gameFlow', kind: 'closePlay' }
    ])
  })

  it('keeps its walk its own when another device opens the game after a coach’s roster change', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const { other, session, store } = await scoring({ rosters })
    // The fourth ball saved, the walk not yet closed.
    for (let pitch = 1; pitch <= 4; pitch++) {
      await click('Ball')
      if (pitch < 4) await settle()
    }
    await session().flush()
    expect(session().playUnderWay).equals(true)
    const posts: SaveChange[] = []
    const save = store.save.bind(store)
    store.save = async (id, change) => {
      posts.push(change)
      return await save(id, change)
    }
    // A coach adds a bench player; another device opens the game and saves
    // what it holds.
    rosters.value = grownRosters()
    const opened = await other()
    expect(opened.playUnderWay).equals(true)
    await opened.flush()
    expect(posts).deep.equals([])
    // The walk is still the scorer's to close.
    const server = await other()
    expect(server.playUnderWay).equals(true)
    store.save = save
    // The walk closes by itself, as the scorer's own award does.
    expect(shown('Finish at-bat')).equals(false)
    await finishMoves()
    await settle()
    await session().flush()
    await settle()
    expect(session().playUnderWay).equals(false)
    expect(
      (await other()).actions.filter(action => action.type !== 'lineup')
    ).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'closePlay' }
    ])
  })

  it('waits for rest: a play being entered, or a sheet open', async function () {
    const { changes, other, reloads } = await scoring()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await click('Open scoring menu')
    await click('Settings')
    await changes.plays()
    expect(reloads).deep.equals([])
    await click('Done')
    await settle()
    expect(reloads).deep.equals([false])
    expect(document.body.textContent).includes('1 balls 0 strikes')
    // Nor is a play's outcome being picked.
    await click('Swing in Play')
    expect(shown('Batter Out')).equals(true)
    const asked = reloads.length
    await changes.plays()
    expect(reloads).length(asked)
    await click('Dismiss outcomes')
    await settle()
    expect(reloads.length).greaterThan(asked)
  })

  it('defers a remote read that finishes after More opens, then follows when it closes', async function () {
    const { changes, other, store } = await scoring()
    const peer = await other()
    peer.apply({ type: 'ballInPlay', contact: 'swing' })
    peer.apply({ type: 'result', eventType: 'single' })
    await peer.flush()
    const load = store.load
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let first = true
    store.load = async id => {
      const snapshot = await load(id)
      if (first) {
        first = false
        await held
      }
      return snapshot
    }
    await changes.plays()
    await click('More')
    expect(shown('More scoring actions')).equals(true)
    release()
    await settle()
    expect(shown('More scoring actions')).equals(true)
    expect(shown('Finish at-bat')).equals(false)
    await click('Dismiss More')
    await settle()
    expect(shown('Finish at-bat')).equals(true)
    expect((await other()).actions).deep.equals(peer.actions)
  })

  it('follows once its own save has stopped, not while it is out', async function () {
    const { changes, store, other, reloads } = await scoring()
    // This scorer's ball is held on its way; the other scorer's two strikes
    // land just after it.
    let release = (): void => undefined
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const peer = await other()
    const save = store.save
    store.save = async (gameId, change) => {
      store.save = save
      await gate
      const answer = await save(gameId, change)
      peer.apply({ type: 'pitch', call: 'C' })
      peer.apply({ type: 'pitch', call: 'C' })
      await peer.flush()
      return answer
    }
    await click('Ball')
    await settle()
    await changes.plays()
    expect(reloads).deep.equals([])
    expect(document.body.textContent).includes('1 balls 0 strikes')
    release()
    await settle()
    expect(reloads).deep.equals([false])
    expect(document.body.textContent).includes('0 balls 2 strikes')
  })

  it('reads again when its walk’s close is accepted during a read served before it, and keeps scoring', async function () {
    const { changes, session, store } = await scoring()
    const server = checkingIdentity(store)
    for (let pitch = 1; pitch <= 3; pitch++) {
      await click('Ball')
      await settle()
      await finishMoves()
      await session().flush()
    }
    // The fourth Ball is saved while the batter is still walking.
    await click('Ball')
    await settle()
    await session().flush()
    const walk = server.accepted()!
    expect(walk.revision).equals(0)
    // A notice: the server serves the read now, the walk not closed, but
    // its answer comes late.
    const answer = server.holdNextRead()
    await changes.reread()
    // The batter reaches first: the screen closes the walk, and that close
    // is saved and accepted.
    await finishMoves()
    await session().flush()
    await settle()
    expect(server.accepted()).deep.include({ id: walk.id, revision: 1 })
    answer()
    await settle()
    await finishMoves()
    await session().flush()
    await settle()
    expect(session().problem).equals(null)
    expect(session().readOnly).equals(false)
    expect(server.accepted()).deep.include({ id: walk.id, revision: 1 })
  })

  it('puts its pitch on top of a coach’s lineup saved between its read and the pitch', async function () {
    const lineups = { value: 'd0' }
    const { other } = await scoring({ lineups })
    await click('Ball')
    await settle()
    // A coach saves his side's order; this screen has not heard of it yet.
    const coach = await other()
    const setup = setupOf(coach.state)
    const [first, second, ...rest] = setup.sides.home.battingOrder
    setup.sides.home.battingOrder = [second, first, ...rest]
    const roster: ScoringAction = { type: 'lineup', kind: 'roster', setup }
    expect(coach.apply(roster).problems).deep.equals([])
    await coach.flush()
    lineups.value = 'coach'
    await click('Called Strike')
    await settle()
    // Refused as stale, it read the game again and saved its pitch on top.
    expect(document.body.textContent).includes('1 balls 1 strikes')
    expect(document.body.textContent).not.includes('Not saved')
    const stored = await other()
    expect(stored.actions).deep.equals([
      { type: 'pitch', call: 'B' },
      roster,
      { type: 'pitch', call: 'C' }
    ])
    expect(setupOf(stored.state).sides.home.battingOrder).deep.equals(
      setup.sides.home.battingOrder
    )
    // The screen started again from that log: its next pitch follows it.
    await click('Ball')
    await settle()
    expect((await other()).actions).deep.equals([
      { type: 'pitch', call: 'B' },
      roster,
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'B' }
    ])
  })

  it('passes over its own save’s echo, and reads another device’s plays', async function () {
    const lineups = { value: 'd0' }
    const { changes, store, other, reloads, session } = await scoring({
      lineups
    })
    await click('Ball')
    await settle()
    const echo = (await store.load('g1')).playsDigest!
    await changes.plays(echo)
    await changes.lineups('d0')
    expect(reloads).deep.equals([])
    // An echo that arrives before its save has answered is passed over too.
    let release = (): void => undefined
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const save = store.save
    store.save = async (gameId, change) => {
      store.save = save
      await gate
      return await save(gameId, change)
    }
    await click('Called Strike')
    await settle()
    expect(session().saving).equals(true)
    // As the store will answer the at-bat: kept unnamed, read back named.
    const current = session().picture().current
    const late = JSON.stringify([
      (await store.load('g1')).plays,
      current == null
        ? current
        : withNames(withoutNames(current), namesIn(current))
    ])
    await changes.plays(late)
    release()
    await settle()
    expect(session().holdsPlays(late)).equals(true)
    expect(reloads).deep.equals([])
    // Another scorer's pitch, and somebody else's lineups, are read in.
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.plays((await store.load('g1')).playsDigest)
    expect(reloads).deep.equals([false])
    expect(document.body.textContent).includes('2 balls 1 strikes')
    await changes.lineups('elsewhere')
    expect(reloads).deep.equals([false, false])
  })

  it('passes over its own post’s re-read echo, which names the digest it wrote, as when the post brought in a newcomer', async function () {
    const { changes, store, reloads } = await scoring({
      lineups: { value: 'd0' }
    })
    await click('Ball')
    await settle()
    const echo = (await store.load('g1')).playsDigest!
    await changes.reread(echo)
    expect(reloads).deep.equals([])
    // One naming no digest is read, as another writer's.
    await changes.reread()
    expect(reloads).deep.equals([false])
  })

  it('reads in after a save that found another device’s plays, even on its own echo', async function () {
    const { changes, store, other, reloads } = await scoring({ digests: true })
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    // Unheard of here, the peer's ball is under this screen's strike.
    await click('Called Strike')
    await settle()
    await changes.plays((await store.load('g1')).playsDigest)
    expect(reloads).deep.equals([false])
  })

  it('downloads a coach’s change on a screen that read in another device’s change and has scored nothing, and applies it', async function () {
    const scorer = await scoring({ homeColumn: { value: PLAN_SWAPPED } })
    const peer = await scorer.other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await scorer.changes.plays()
    expect(document.body.textContent).includes('1 balls')
    await scorer.changes.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'plans',
      at: '2026-10-12T12:00:00Z',
      data: { teamId: 'home', inning: 1 }
    })
    expect(scorer.inningReads).deep.equals(['home 1'])
    await scorer.session().flush()
    const rosters = scorer
      .session()
      .actions.filter(
        action => action.type === 'lineup' && action.kind === 'roster'
      )
    expect(rosters).has.length(1)
  })

  it('downloads the inning in play on a plans change naming it, nothing on a song, a resync or another inning, and each inning entered', async function () {
    const { changes, inningReads } = await scoring({
      homeColumn: { value: PLAN_SWAPPED }
    })
    expect(inningReads).deep.equals([])
    const coach = async (inning: number): Promise<void> => {
      await changes.emit({
        type: 'change',
        gameId: 'g1',
        kind: 'plans',
        at: '2026-10-12T12:00:00Z',
        data: { teamId: 'home', inning }
      })
    }
    await coach(1)
    expect(inningReads).deep.equals(['home 1'])
    await coach(2)
    await changes.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'walkUpSong',
      at: '2026-10-12T12:00:00Z',
      data: { teamId: 'home', userId: 'u1', song: null }
    })
    await changes.emit({ type: 'resync', gameId: 'g1' })
    expect(inningReads).deep.equals(['home 1'])
    for (let half = 0; half < 2; half++) {
      await click('Open scoring menu')
      await click('End Half Inning')
      await click('Confirm End Half Inning')
      await settle()
    }
    expect(inningReads).deep.equals(['home 1', 'away 2', 'home 2'])
    expect(document.body.textContent).not.includes('plan applied')
  })

  it('reads in again after the socket reconnects, and stops hearing on unmount', async function () {
    const { changes, other } = await scoring()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await changes.emit({ type: 'resync', gameId: 'g1' })
    expect(document.body.textContent).includes('1 balls 0 strikes')
    expect(changes.listeners.size).greaterThan(0)
    await unmount()
    expect(changes.listeners.size).equals(0)
  })
})

describe('the scoring menu’s swap on the game socket', function () {
  const MENU = 'Open scoring menu'
  const SWAP = 'Swap Home and Away'
  const row = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[aria-label="${SWAP}"]`)
  const game = async (
    changes: FakeChanges,
    data: Partial<GameChangeData['game']>
  ): Promise<void> => {
    await changes.emit({
      type: 'change',
      gameId: 'g1',
      kind: 'game',
      at: '2026-10-12T12:00:00Z',
      data: {
        status: 'scheduled',
        awayScore: null,
        homeScore: null,
        ...data
      }
    })
  }

  it('offers no swap once a team withdraws, though the menu is open and nothing else moved', async function () {
    const swap = { value: 'swap' as StoredGame['swap'] }
    const { changes, reloads } = await scoring({ swap })
    await click(MENU)
    expect(row()?.getAttribute('aria-disabled')).not.equals('true')
    swap.value = 'withdrawn'
    await game(changes, { status: 'cancelled', withdrawn: true })
    expect(reloads).length(1)
    expect(row()?.getAttribute('aria-disabled')).equals('true')
    expect(row()?.textContent).includes('game was withdrawn')
    // The same status again reads nothing more.
    await game(changes, { status: 'cancelled', withdrawn: true })
    expect(reloads).length(1)
  })

  it('offers the swap again once a game called scored elsewhere for its status is unmarked', async function () {
    const swap = { value: 'scoredElsewhere' as StoredGame['swap'] }
    const { changes, reloads } = await scoring({ swap })
    await click(MENU)
    expect(row()?.getAttribute('aria-disabled')).equals('true')
    swap.value = 'swap'
    await game(changes, { status: 'scheduled', withdrawn: false })
    expect(reloads).length(1)
    expect(row()?.getAttribute('aria-disabled')).not.equals('true')
    // Read once for that status, not on every notice after.
    await game(changes, { status: 'scheduled', withdrawn: false })
    expect(reloads).length(1)
  })
})

describe('the scorekeeper’s roster sheet on the game socket', function () {
  /** The other scorer swaps the away team's first two batters. */
  async function swapLeadoff(peer: GameSession): Promise<string[]> {
    const setup = setupOf(peer.state)
    const [first, second, ...rest] = setup.sides.away.battingOrder
    setup.sides.away.battingOrder = [second, first, ...rest]
    expect(
      peer.apply({ type: 'lineup', kind: 'roster', setup }).problems
    ).deep.equals([])
    await peer.flush()
    return setup.sides.away.battingOrder.map(
      id => peer.state.gameData.players[id].fullName
    )
  }

  it('opens over another scorer’s plays not yet heard of', async function () {
    const { other, reloads } = await scoring()
    const peer = await other()
    peer.apply({ type: 'pitch', call: 'B' })
    await peer.flush()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    // Reading the digest does not hold up reading the game.
    expect(reloads).deep.equals([false])
    await leaveRosters()
    await settle()
    expect(document.body.textContent).includes('1 balls 0 strikes')
  })

  it('reads a clean draft in again, with no warning', async function () {
    const { changes, other, digest } = await scoring()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const before = order()
    expect(before).length(9)
    const theirs = await swapLeadoff(await other())
    expect(theirs).not.deep.equals(before)
    digest.value = 'd2'
    await changes.plays()
    await changes.lineups('d2')
    expect(order()).deep.equals(theirs)
    expect(shown('Save Rosters')).equals(true)
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
    // Its echo, heard again, changes nothing.
    await changes.lineups('d2')
    expect(order()).deep.equals(theirs)
    await leaveRosters()
  })

  it('refreshes a clean roster when its first remote reload is deferred', async () => {
    const { changes, other, digest, session } = await scoring()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const before = order()
    const theirs = await swapLeadoff(await other())
    expect(theirs).not.deep.equals(before)
    const reload = session().reload.bind(session())
    let first = true
    session().reload = async guard => {
      if (first) {
        first = false
        return false
      }
      return await reload(guard)
    }
    digest.value = 'd2'
    await changes.lineups('d2')
    await settle()
    expect(
      session().state.liveData.boxscore.teams.away.battingOrder.map(
        id => session().state.gameData.players[id].fullName
      )
    ).deep.equals(theirs)
    expect(order()).deep.equals(theirs)
  })

  it('keeps a Create Player sheet open over another device’s lineups, and reads them in once it closes', async function () {
    const { changes, other, digest } = await scoring()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const before = order()
    // A scorer without roster rights makes placeholders from Create Player.
    const sheet = 'Number of placeholder players'
    await click('Create Player')
    await settle()
    expect(shown(sheet)).equals(true)
    const theirs = await swapLeadoff(await other())
    digest.value = 'd2'
    await changes.lineups('d2')
    await settle()
    // The scorer's sheet stays, over the order it opened on.
    expect(shown(sheet)).equals(true)
    expect(order()).deep.equals(before)
    // Closed with nothing made, the editor holds nothing: theirs is read in.
    const cancels = document.querySelectorAll<HTMLElement>(
      '[aria-label="Cancel"]'
    )
    await act(async () => {
      cancels.item(cancels.length - 1).click()
    })
    await settle()
    expect(shown(sheet)).equals(false)
    expect(order()).deep.equals(theirs)
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
  })

  it('reads the rosters again on Cancel, so that a player made on the sheet is on its roster', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    await scoring({ rosters })
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    // Made since the sheet opened: the server's roster has him.
    const made = { ...scoringRoster(40)[0], shortName: 'Shohei O' }
    rosters.value = {
      away: [...rosters.value.away, made],
      home: [...rosters.value.home, made]
    }
    const rows = (): string =>
      document.querySelector('[data-testid="Edit roster players"]')!
        .textContent!
    expect(rows()).not.includes('Shohei O')
    await click('Lineup')
    await settle()
    await click(`Remove ${order()[8]}`)
    await cancelRosters()
    await settle()
    expect(rows()).includes('Shohei O')
  })

  it('warns over a dirty draft and keeps it; Cancel takes theirs', async function () {
    const { changes, other, digest, reloads } = await scoring()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const removed = order()[8]
    await click(`Remove ${removed}`)
    const mine = order()
    expect(mine).length(8)
    const theirs = await swapLeadoff(await other())
    digest.value = 'd2'
    await changes.plays()
    await changes.lineups('d2')
    expect(order()).deep.equals(mine)
    expect(
      document.querySelector('[data-testid="scoringNotice"]')?.textContent
    ).equals(lstrings.scoring_roster_conflict)
    expect(document.querySelector('[data-testid="Roster conflict"]')).equals(
      null
    )
    expect(document.querySelectorAll('[data-testid="scoringNotice"]')).length(1)
    expect(
      document.querySelector(
        '[aria-modal="true"] [data-testid="scoringNotice"]'
      )
    ).not.equals(null)
    expect(lstrings.scoring_roster_conflict).equals(
      'Someone else edited this roster. Saving may overwrite their changes. Cancel takes theirs.'
    )
    // The sheet stays open, on the order the other device saved, with one
    // more read of the server at most.
    const reads = reloads.length
    await cancelRosters()
    await settle()
    expect(shown('Save Rosters')).equals(true)
    expect(order()).deep.equals(theirs)
    expect(reloads.length).lessThan(reads + 2)
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
    // An edit after it goes on top of the new order.
    const benched = order()[8]
    await click(`Remove ${benched}`)
    await click('Save Rosters')
    await settle()
    const stored = await other()
    expect(
      stored.state.liveData.boxscore.teams.away.battingOrder.map(
        id => stored.state.gameData.players[id].fullName
      )
    ).deep.equals(theirs.filter(each => each !== benched))
  })

  it('shows theirs on Cancel when it was read in under a dirty draft with no conflict shown', async function () {
    const { changes, other, digest } = await scoring()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    await click(`Remove ${order()[8]}`)
    const mine = order()
    const theirs = await swapLeadoff(await other())
    digest.value = 'd2'
    // Read with the plays: no lineups notice names it.
    await changes.plays()
    await settle()
    expect(order()).deep.equals(mine)
    expect(document.querySelector('[data-testid="scoringNotice"]')).equals(null)
    await cancelRosters()
    await settle()
    expect(shown('Save Rosters')).equals(true)
    expect(order()).deep.equals(theirs)
  })

  it('saves over theirs from a dirty draft: the last save wins', async function () {
    const { changes, other, digest } = await scoring()
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click('Lineup')
    await settle()
    const removed = order()[8]
    await click(`Remove ${removed}`)
    const mine = order()
    await swapLeadoff(await other())
    digest.value = 'd2'
    await changes.lineups('d2')
    expect(document.querySelector('[data-testid="scoringNotice"]')).not.equals(
      null
    )
    await click('Save Rosters')
    await settle()
    const stored = await other()
    expect(
      stored.state.liveData.boxscore.teams.away.battingOrder.map(
        id => stored.state.gameData.players[id].fullName
      )
    ).deep.equals(mine)
  })

  /** Another device saves `side` with its first two batters swapped. */
  async function swapFirstTwo(peer: GameSession, side: Side): Promise<void> {
    const setup = setupOf(peer.state)
    const [first, second, ...rest] = setup.sides[side].battingOrder
    setup.sides[side].battingOrder = [second, first, ...rest]
    await saveSetup(peer, setup)
  }
  async function saveSetup(
    peer: GameSession,
    setup: ReturnType<typeof setupOf>
  ): Promise<void> {
    expect(
      peer.apply({ type: 'lineup', kind: 'roster', setup }).problems
    ).deep.equals([])
    await peer.flush()
  }
  /** The roster sheet open on this team's Lineup tab. */
  async function openLineup(side: Side): Promise<void> {
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await settle()
    await click(side === 'away' ? 'Away Team' : 'Home Team')
    await click('Lineup')
    await settle()
  }
  /** The scorer moves the last batter shown up one place, and saves nothing. */
  async function moveLastUp(): Promise<void> {
    const last = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reorder "]')
    ].at(-1)!
    for (const key of ['Enter', 'ArrowUp', 'Enter'])
      await act(async () => {
        last.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    await settle()
  }
  /** Both batting orders, by player id, in the game as it is stored. */
  const orders = async (
    other: () => Promise<GameSession>
  ): Promise<Record<Side, number[]>> => {
    const { away, home } = (await other()).state.liveData.boxscore.teams
    return { away: away.battingOrder, home: home.battingOrder }
  }
  const AWAY = [1, 2, 3, 4, 5, 6, 7, 8, 9]
  const HOME = AWAY.map(id => id + 9)
  const lastUp = (order: number[]): number[] => [
    ...order.slice(0, -2),
    ...order.slice(-2).reverse()
  ]
  const firstSwapped = ([first, second, ...rest]: number[]): number[] => [
    second,
    first,
    ...rest
  ]

  for (const mine of ['away', 'home'] as const)
    it(`keeps another device's ${mine === 'away' ? 'home' : 'away'} lineup, heard under an unsaved ${mine} change, when that is saved`, async function () {
      const { changes, other, digest, session } = await scoring()
      await openLineup(mine)
      await moveLastUp()
      await swapFirstTwo(await other(), mine === 'away' ? 'home' : 'away')
      digest.value = 'd2'
      await changes.plays()
      await changes.lineups('d2')
      await click('Save Rosters')
      await settle()
      await session().flush()
      expect(await orders(other)).deep.equals(
        mine === 'away'
          ? { away: lastUp(AWAY), home: firstSwapped(HOME) }
          : { away: firstSwapped(AWAY), home: lastUp(HOME) }
      )
    })

  it('keeps both teams’ lineups after the first pitch', async function () {
    const { changes, other, session } = await scoring()
    await click('Ball')
    await settle()
    await session().flush()
    await openLineup('away')
    await moveLastUp()
    await swapFirstTwo(await other(), 'home')
    await changes.plays()
    await click('Save Rosters')
    await settle()
    await session().flush()
    expect(await orders(other)).deep.equals({
      away: lastUp(AWAY),
      home: firstSwapped(HOME)
    })
  })

  it('keeps both teams’ lineups when the other device’s save was not heard of', async function () {
    const lineups = { value: 'd1' }
    const { other, reloads, session } = await scoring({ lineups })
    await openLineup('away')
    await moveLastUp()
    const reads = reloads.length
    await swapFirstTwo(await other(), 'home')
    lineups.value = 'd2'
    await click('Save Rosters')
    await settle()
    await session().flush()
    // Nothing had it read in before the save, which was refused as stale.
    expect(reloads.length).equals(reads)
    expect(await orders(other)).deep.equals({
      away: lastUp(AWAY),
      home: firstSwapped(HOME)
    })
  })

  it('keeps the other team’s new lineup beside a next batter chosen here', async function () {
    const { changes, other, reopen, session } = await scoring()
    const scorer = await other()
    const setup = setupOf(scorer.state)
    setup.sides.away.battingOrder = [1]
    await saveSetup(scorer, setup)
    for (let ball = 0; ball < 4; ball++)
      scorer.apply({ type: 'pitch', call: 'B' })
    scorer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await scorer.flush()
    // The only batter is on base: the game waits for the next one.
    expect(scorer.state.awaitingBatter).to.include({ duePlayerId: 1 })
    await reopen()
    await openLineup('away')
    await click('Add Player 2 to Lineup')
    await click('Next batter Player 2')
    await swapFirstTwo(await other(), 'home')
    await changes.plays()
    await click('Save Rosters')
    await settle()
    await session().flush()
    expect(await orders(other)).deep.equals({
      away: [1, 2],
      home: firstSwapped(HOME)
    })
    const { offense } = (await other()).state.liveData.linescore
    expect(offense.batter?.id).equals(2)
  })

  it('sends no name another device corrected on the other team', async function () {
    const { changes, client, other, reopen, session, store } = await scoring({
      namesInParts: true
    })
    const guest = 500
    client.game = async () => ({
      ...gameFixture,
      guestPlayers: { away: [], home: [scoringRoster(guest)[0]] }
    })
    const sent: unknown[] = []
    client.renameGuestPlayer = async (...rename) => {
      sent.push(rename)
      return scoringRoster(guest)[0]
    }
    const peer = await other()
    const setup = setupOf(peer.state)
    setup.players[guest] = {
      ...setup.players[10],
      id: guest,
      fullName: 'Shohei Otani',
      local: true
    }
    setup.sides.home.players.push(guest)
    setup.tagOrder.push(guest)
    await saveSetup(peer, setup)
    await reopen()
    await openLineup('away')
    await moveLastUp()
    const again = await other()
    const corrected = setupOf(again.state)
    Object.assign(corrected.players[guest], {
      fullName: 'Shohei Ohtani',
      firstName: 'Shohei',
      lastName: 'Ohtani'
    })
    await saveSetup(again, corrected)
    // The server names him from his account, which the correction changed.
    store.names.get('g1')!.set(guest, 'Shohei Ohtani')
    await changes.plays()
    const named = (game: GameSession): unknown =>
      game.state.gameData.players[guest].lastName
    expect(named(session())).equals('Ohtani')
    await click('Save Rosters')
    await settle()
    await session().flush()
    expect(sent).deep.equals([])
    expect(named(await other())).equals('Ohtani')
    expect((await orders(other)).away).deep.equals(lastUp(AWAY))
  })

  it('leaves off a player another device took off the other team', async function () {
    const { changes, other, session } = await scoring()
    await openLineup('away')
    await moveLastUp()
    const peer = await other()
    const setup = setupOf(peer.state)
    const { home } = setup.sides
    const gone = 18
    home.players = home.players.filter(id => id !== gone)
    home.battingOrder = home.battingOrder.filter(id => id !== gone)
    for (const position of POSITIONS)
      if (home.defense[position] === gone) home.defense[position] = null
    await saveSetup(peer, setup)
    await changes.plays()
    await click('Save Rosters')
    await settle()
    await session().flush()
    const { state } = await other()
    const stored = state.liveData.boxscore.teams
    expect(stored.home.players).deep.equals(home.players)
    expect(stored.home.battingOrder).deep.equals(home.battingOrder)
    expect(stored.home.defense).deep.equals(home.defense)
    expect(stored.away.battingOrder).deep.equals(lastUp(AWAY))
  })

  type Live = Awaited<ReturnType<typeof scoring>>
  const conflict = lstrings.scoring_roster_conflict
  /** What the scorekeeper is told now, once anything leaving has gone. */
  const told = async (): Promise<string | undefined> => {
    await pass(350)
    return (
      document.querySelector('[data-testid="scoringNotice"]')?.textContent ??
      undefined
    )
  }
  /** Another device's save reaches the screen: its plays, and its lineups. */
  let heard = 1
  async function hear({ changes, digest }: Live): Promise<void> {
    digest.value = `d${++heard}`
    await changes.plays()
    await changes.lineups(digest.value)
    await settle()
  }
  async function showTeam(side: Side): Promise<void> {
    await click(side === 'away' ? 'Away Team' : 'Home Team')
    await pass(350)
  }
  const rowsShown = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>(
      '[data-roster-target^="lineup-"][data-roster-player]'
    )
  ]
  /** The batting order shown, by player id. */
  const lineupShown = (): number[] =>
    rowsShown().map(row => Number(row.dataset.rosterPlayer))
  const saveRosters = async ({ session }: Live): Promise<void> => {
    await click('Save Rosters')
    await settle()
    await session().flush()
  }
  /** Clicks the last control of this name: the topmost sheet's. */
  async function clickLast(label: string): Promise<void> {
    const found = document.querySelectorAll<HTMLElement>(
      `[aria-label="${label}"]`
    )
    expect(found.length, label).greaterThan(0)
    await act(async () => {
      found.item(found.length - 1).click()
    })
    await settle()
  }
  async function type(label: string, value: string): Promise<void> {
    const input = document.querySelector(`[aria-label="${label}"]`)
    expect(input, label).not.equals(null)
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, value)
      input!.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  /** Applies one device's actions, each of which must stand, and saves them. */
  async function play(
    peer: GameSession,
    ...actions: ScoringAction[]
  ): Promise<void> {
    for (const action of actions)
      expect(peer.apply(action).problems, action.type).deep.equals([])
    await peer.flush()
  }
  const ball: ScoringAction = { type: 'pitch', call: 'B' }
  const strike: ScoringAction = { type: 'pitch', call: 'C' }
  const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
  const walk = [ball, ball, ball, ball, close]
  const strikeout = [strike, strike, strike, close]
  /** Another device saves the visitors' order, naming who bats if it must. */
  async function saveAway(
    peer: GameSession,
    order: number[],
    nextBatter?: number
  ): Promise<void> {
    const setup = setupOf(peer.state)
    setup.sides.away.battingOrder = order
    await play(peer, {
      type: 'lineup',
      kind: 'roster',
      setup,
      ...(nextBatter == null ? {} : { keepSlot: true, nextBatter })
    })
  }

  it('shows another device’s save of the other team under an unsaved change, and an edit of it starts from there', async function () {
    const live = await scoring()
    await openLineup('away')
    await moveLastUp()
    await swapFirstTwo(await live.other(), 'home')
    await hear(live)
    expect(lineupShown()).deep.equals(lastUp(AWAY))
    await showTeam('home')
    expect(lineupShown()).deep.equals(firstSwapped(HOME))
    expect(await told()).equals(undefined)
    await moveLastUp()
    expect(lineupShown()).deep.equals(lastUp(firstSwapped(HOME)))
    expect(await told()).equals(undefined)
    await saveRosters(live)
    expect(await orders(live.other)).deep.equals({
      away: lastUp(AWAY),
      home: lastUp(firstSwapped(HOME))
    })
  })

  /** Another device saves a side with its last batter's spot left empty. */
  async function emptyLast(peer: GameSession, side: Side): Promise<void> {
    const setup = setupOf(peer.state)
    setup.sides[side].battingOrder[8] = EMPTY_SPOT
    await play(peer, { type: 'lineup', kind: 'roster', setup })
  }
  const spotShown = (): boolean =>
    document.body.textContent!.includes(lstrings.scoring_empty_spot)

  it('keeps an empty spot taken out of one team, and the other team as another device saves it', async function () {
    const live = await scoring({ rules: { value: softballGame() } })
    await emptyLast(await live.other(), 'away')
    await live.reopen()
    await openLineup('away')
    expect(spotShown()).equals(true)
    await click('Remove empty spot 9')
    await pass(350)
    expect(spotShown()).equals(false)
    await swapFirstTwo(await live.other(), 'home')
    await hear(live)
    expect(spotShown()).equals(false)
    await showTeam('home')
    expect(lineupShown()).deep.equals(firstSwapped(HOME))
    expect(await told()).equals(undefined)
    await saveRosters(live)
    expect(await orders(live.other)).deep.equals({
      away: AWAY.slice(0, 8),
      home: firstSwapped(HOME)
    })
  })

  it('shows an empty spot another device saves for the other team, and saves it back as it is', async function () {
    const live = await scoring({ rules: { value: softballGame() } })
    await openLineup('away')
    await moveLastUp()
    await emptyLast(await live.other(), 'home')
    await hear(live)
    expect(spotShown()).equals(false)
    await showTeam('home')
    expect(spotShown()).equals(true)
    expect(lineupShown()).deep.equals(HOME.slice(0, 8))
    expect(await told()).equals(undefined)
    await saveRosters(live)
    expect(await orders(live.other)).deep.equals({
      away: lastUp(AWAY),
      home: [...HOME.slice(0, 8), EMPTY_SPOT]
    })
  })

  it('takes the rules another device gives the game under an unsaved change, which is saved under them', async function () {
    const rules = { value: softballGame() }
    const live = await scoring({ rules })
    await emptyLast(await live.other(), 'away')
    await live.reopen()
    await openLineup('away')
    await moveLastUp()
    expect(spotShown()).equals(true)
    rules.value = BASEBALL_GAME_RULES
    await hear(live)
    await pass(350)
    // Baseball takes no out for a missing batter.
    expect(spotShown()).equals(false)
    const his = lastUp(AWAY.slice(0, 8))
    expect(lineupShown()).deep.equals(his)
    expect(await told()).equals(undefined)
    await saveRosters(live)
    expect(await orders(live.other)).deep.equals({ away: his, home: HOME })
  })

  it('shows the server’s lineups for both teams on Cancel', async function () {
    const live = await scoring()
    await openLineup('away')
    await moveLastUp()
    await swapFirstTwo(await live.other(), 'home')
    await hear(live)
    await cancelRosters()
    await settle()
    expect(lineupShown()).deep.equals(AWAY)
    await showTeam('home')
    expect(lineupShown()).deep.equals(firstSwapped(HOME))
  })

  it('follows the other team once an open Create Player sheet closes, and not under it', async function () {
    const live = await scoring()
    await openLineup('away')
    await moveLastUp()
    await showTeam('home')
    await click('Create Player')
    await settle()
    await swapFirstTwo(await live.other(), 'home')
    await hear(live)
    expect(shown('Number of placeholder players')).equals(true)
    expect(lineupShown()).deep.equals(HOME)
    await clickLast('Cancel')
    await pass(350)
    expect(shown('Number of placeholder players')).equals(false)
    expect(lineupShown()).deep.equals(firstSwapped(HOME))
    await showTeam('away')
    expect(lineupShown()).deep.equals(lastUp(AWAY))
    expect(await told()).equals(undefined)
  })

  type Hold = 'mouse' | 'touch' | 'keyboard'
  /**
   * Has the page lay each player's card out where a browser would: the rows
   * of the order down the left, 50 tall, and any other card below them all.
   */
  function layOutCards(): () => void {
    const proto = window.HTMLElement.prototype
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement) {
        const card = this.closest<HTMLElement>('[data-roster-player]')
        const at = card == null ? -1 : rowsShown().indexOf(card)
        const [y, height] =
          card == null ? [0, 5000] : [at < 0 ? 4000 : at * 50, 50]
        const box = { x: 0, y, left: 0, top: y, width: 400, height }
        return { ...box, right: 400, bottom: y + height }
      }
    })
    return () => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    }
  }
  /** Holds a card, and answers how it is let go: at this height, or dropped back. */
  async function hold(
    card: HTMLElement,
    how: Hold,
    from: number
  ): Promise<{
    drop: (y: number) => Promise<void>
    cancel: () => Promise<void>
  }> {
    const key = async (name: string, on: EventTarget): Promise<void> => {
      await act(async () => {
        on.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: name, bubbles: true })
        )
      })
      await settle()
    }
    if (how === 'keyboard') {
      await key('Enter', card)
      return {
        drop: async y => {
          const by = Math.round((y - from) / 50)
          for (let row = 0; row < Math.abs(by); row++)
            await key(by < 0 ? 'ArrowUp' : 'ArrowDown', card)
          await key('Enter', card)
        },
        cancel: async () => {
          await key('Escape', card)
        }
      }
    }
    const send = async (name: string, y: number): Promise<void> => {
      const touch = how === 'touch'
      const event = touch
        ? new window.Event(name, { bubbles: true, cancelable: true })
        : new window.MouseEvent(name, {
            bubbles: true,
            button: 0,
            clientX: 200,
            clientY: y
          })
      const point = { identifier: 1, clientX: 200, clientY: y }
      const up = name === 'touchend'
      Object.defineProperties(
        event,
        touch
          ? {
              touches: { value: up ? [] : [point] },
              changedTouches: { value: [point] }
            }
          : { pointerType: { value: 'mouse' }, pointerId: { value: 1 } }
      )
      await act(async () => {
        card.dispatchEvent(event)
      })
      await settle()
    }
    const [down, move, up] =
      how === 'touch'
        ? ['touchstart', 'touchmove', 'touchend']
        : ['pointerdown', 'pointermove', 'pointerup']
    await send(down, from)
    await pass(520)
    return {
      drop: async y => {
        await send(move, y)
        await send(up, y)
      },
      cancel: async () => {
        await key('Escape', window)
        await send(up, from)
      }
    }
  }

  for (const how of ['mouse', 'touch', 'keyboard'] as const) {
    it(`follows the other team once a row held by ${how} is let go, a drop first`, async function () {
      const live = await scoring()
      await openLineup('away')
      await moveLastUp()
      await showTeam('home')
      const restore = layOutCards()
      try {
        // Held as the save comes: nothing moves under it.
        const cancelled = await hold(rowsShown()[8], how, 425)
        await swapFirstTwo(await live.other(), 'home')
        await hear(live)
        expect(lineupShown()).deep.equals(HOME)
        await cancelled.cancel()
        await pass(350)
        expect(lineupShown()).deep.equals(firstSwapped(HOME))
        expect(await told()).equals(undefined)
        // Dropped, he moves on the order shown, which is then changed here.
        const dropped = await hold(rowsShown()[8], how, 425)
        await swapFirstTwo(await live.other(), 'home')
        await hear(live)
        expect(lineupShown()).deep.equals(firstSwapped(HOME))
        await dropped.drop(355)
        await pass(350)
        expect(lineupShown()).deep.equals(lastUp(firstSwapped(HOME)))
        expect(await told()).equals(conflict)
      } finally {
        restore()
        document.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true })
        )
      }
    })

    it(`keeps a drop by ${how} on the changed team, and then follows the other`, async function () {
      const live = await scoring()
      await openLineup('away')
      await moveLastUp()
      const restore = layOutCards()
      try {
        const held = await hold(rowsShown()[8], how, 425)
        await swapFirstTwo(await live.other(), 'home')
        await hear(live)
        await held.drop(355)
        await pass(350)
        // Moved back up: the visitors are as they were, and nothing is
        // unsaved, so both teams are the server's.
        expect(lineupShown()).deep.equals(AWAY)
        await showTeam('home')
        expect(lineupShown()).deep.equals(firstSwapped(HOME))
        expect(await told()).equals(undefined)
      } finally {
        restore()
        document.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true })
        )
      }
    })
  }

  it('takes the other device’s order once a change to that team is put back by hand', async function () {
    const live = await scoring()
    await openLineup('away')
    await moveLastUp()
    await showTeam('home')
    await moveLastUp()
    await swapFirstTwo(await live.other(), 'home')
    await hear(live)
    expect(await told()).equals(conflict)
    expect(lineupShown()).deep.equals(lastUp(HOME))
    const reads = live.reloads.length
    await moveLastUp()
    await pass(350)
    expect(lineupShown()).deep.equals(firstSwapped(HOME))
    expect(await told()).equals(undefined)
    // Nothing was read again for it.
    expect(live.reloads.length).equals(reads)
    await showTeam('away')
    expect(lineupShown()).deep.equals(lastUp(AWAY))
  })

  it('leaves both teams at the server’s lineups once the last change is put back by hand', async function () {
    const live = await scoring()
    await openLineup('away')
    await moveLastUp()
    const peer = await live.other()
    await swapFirstTwo(peer, 'away')
    await swapFirstTwo(peer, 'home')
    await hear(live)
    expect(await told()).equals(conflict)
    await moveLastUp()
    await pass(350)
    expect(await told()).equals(undefined)
    expect(lineupShown()).deep.equals(firstSwapped(AWAY))
    await showTeam('home')
    expect(lineupShown()).deep.equals(firstSwapped(HOME))
  })

  /** Runs `body` with a dictation socket and microphone of the test's own. */
  async function dictating(
    body: (
      say: (transcript: string, roster: object[]) => Promise<void>
    ) => Promise<void>
  ): Promise<void> {
    const originalSocket = globalThis.WebSocket
    const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    const sockets: FakeDictationSocket[] = []
    globalThis.WebSocket = class extends FakeDictationSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    } as unknown as typeof WebSocket
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => await new Promise(() => {}) }
    })
    const press = async (name: string): Promise<void> => {
      const mics = document.querySelectorAll('[aria-label="Dictation"]')
      await act(async () => {
        mics
          .item(mics.length - 1)
          .dispatchEvent(new window.MouseEvent(name, { bubbles: true }))
      })
    }
    let on = false
    try {
      await body(async (transcript, roster) => {
        if (!on) {
          await press('pointerdown')
          await press('pointerup')
          await settle()
          await act(async () => {
            sockets.at(-1)!.open()
          })
          on = true
        }
        await press('pointerdown')
        await pass(350)
        const start = sockets.at(-1)!.frames.at(-1)!
        expect(start.kind).equals('start')
        await press('pointerup')
        await act(async () => {
          sockets.at(-1)!.reply({
            kind: 'actions',
            id: start.id,
            transcript,
            actions: [],
            roster,
            dropped: []
          })
        })
        await settle()
      })
    } finally {
      globalThis.WebSocket = originalSocket
      if (devices == null)
        delete (navigator as { mediaDevices?: unknown }).mediaDevices
      else Object.defineProperty(navigator, 'mediaDevices', devices)
    }
  }

  it('waits for a dictated sentence creating a player, and keeps both his team and the other device’s', async function () {
    await dictating(async say => {
      const rosters = {
        value: { away: scoringRoster(1), home: scoringRoster(10) }
      }
      const live = await scoring({ dictation: true, rosters })
      const made: RosterEntry = {
        ...scoringRoster(40)[0],
        shortName: 'Shohei O',
        jersey: '17'
      }
      let answer!: () => void
      live.client.createRosterPlayer = async () => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return made
      }
      await openLineup('away')
      await moveLastUp()
      await showTeam('home')
      await say('Add Shohei Ohtani, number 17', [
        {
          type: 'addPlayer',
          side: 'away',
          name: 'Shohei Ohtani',
          jersey: '17'
        }
      ])
      expect(answer, 'the player asked for').a('function')
      await swapFirstTwo(await live.other(), 'home')
      await hear(live)
      expect(lineupShown()).deep.equals(HOME)
      rosters.value = {
        ...rosters.value,
        away: [...rosters.value.away, made]
      }
      await act(async () => {
        answer()
      })
      await pass(350)
      await click('Lineup')
      await showTeam('home')
      expect(lineupShown()).deep.equals(firstSwapped(HOME))
      expect(await told()).equals(undefined)
      await saveRosters(live)
      expect(await orders(live.other)).deep.equals({
        away: lastUp(AWAY),
        home: firstSwapped(HOME)
      })
      const { teams } = (await live.other()).state.liveData.boxscore
      expect(teams.away.players).includes(40)
    })
  })

  /** Adds Betts to the team shown, by the search and Add to Roster. */
  async function addExisting(): Promise<void> {
    await click('Roster')
    await settle()
    // The list of those found draws only the rows its height holds.
    const restore = measureBoxes()
    try {
      await clickLast('Add Existing Player')
      // The search asks once typing has rested.
      for (let turn = 0; turn < 60 && !shown('Choose Mookie B'); turn++)
        await pass(50)
      await clickLast('Choose Mookie B')
      await clickLast('Add to Roster')
      await pass(350)
    } finally {
      restore()
    }
    expect(shown('Add to Roster')).equals(false)
  }
  const betts = candidate('Mookie Betts', { bats: 'right', throws: 'right' })
  /** Has the client find Betts, and answer adding him under this id. */
  function findsBetts({ client }: Live, gumboId: number): void {
    client.rosterCandidates = async () => [betts]
    client.addExistingRosterPlayer = async () => ({
      entry: {
        ...scoringRoster(gumboId)[0],
        userId: betts.userId,
        shortName: 'Mookie B'
      },
      noticeId: null
    })
  }

  it('goes on saying who was added through a follow', async function () {
    const rosters = {
      value: { away: scoringRoster(1), home: scoringRoster(10) }
    }
    const live = await scoring({ rosters })
    findsBetts(live, 50)
    await openLineup('away')
    await addExisting()
    const added = 'Mookie B was added.'
    expect(document.body.textContent).includes(added)
    await swapFirstTwo(await live.other(), 'home')
    await hear(live)
    await pass(350)
    expect(document.body.textContent).includes(added)
    // It was followed: the other tab has the order.
    await click('Lineup')
    await showTeam('home')
    expect(lineupShown()).deep.equals(firstSwapped(HOME))
  })

  /** A game whose visitors bat eight, with their ninth man free to come in. */
  async function runnerOnFirst(live: Live): Promise<void> {
    const peer = await live.other()
    await saveAway(peer, AWAY.slice(0, 8))
    await play(peer, ...walk)
    await live.reopen()
  }
  const runsForHim = [
    { type: 'pinchRunner', player: { name: 'Player 9' }, base: '1B' }
  ]

  it('goes on saying why a save was refused through a follow', async function () {
    await dictating(async say => {
      const live = await scoring({ dictation: true })
      await runnerOnFirst(live)
      await openLineup('away')
      await say('Player 9 runs for the runner on first', runsForHim)
      // He steals second meanwhile, so there is nobody on first to run for.
      const peer = await live.other()
      await play(peer, {
        type: 'baseRunning',
        kind: 'steal',
        runner: 1,
        to: '2B'
      })
      await live.changes.plays()
      await settle()
      await click('Save Rosters')
      await pass(350)
      const why = 'Nobody is on 1B'
      expect(document.body.textContent).includes(why)
      await swapFirstTwo(peer, 'home')
      await hear(live)
      await pass(350)
      expect(document.body.textContent).includes(why)
      await showTeam('home')
      expect(lineupShown()).deep.equals(firstSwapped(HOME))
    })
  })

  /** The cards of Choose Next Batter, by name, none on its way out. */
  const nextBatters = (): string[] =>
    [
      ...document.querySelectorAll(
        '[aria-label^="Next batter "]:not([aria-label^="Next batter is"])'
      )
    ]
      .filter(card => card.closest('[aria-hidden="true"]') == null)
      .map(card =>
        card.getAttribute('aria-label')!.slice('Next batter '.length)
      )
  /**
   * The visitors bat four, two are on base with two out, and the first of
   * them is due: the game waits for its next batter.
   */
  async function waitingForBatter(live: Live): Promise<void> {
    const peer = await live.other()
    await saveAway(peer, [1, 2, 3, 4])
    await play(peer, ...walk, ...strikeout, ...strikeout, ...walk)
    expect(peer.state.awaitingBatter).to.include({ duePlayerId: 1 })
    await live.reopen()
  }
  const chooseAnother =
    'Choose a next batter in the lineup who is not already on base.'
  const saveDims = (): boolean =>
    document
      .querySelector('[aria-label="Save Rosters"]')!
      .getAttribute('aria-disabled') === 'true'

  it('lists the next batters in his own order as he changes it, and says when the one chosen has gone from it', async function () {
    const live = await scoring()
    await waitingForBatter(live)
    await openLineup('away')
    expect(nextBatters()).deep.equals([1, 2, 3, 4].map(n => `Player ${n}`))
    await click('Next batter Player 2')
    await settle()
    expect(saveDims()).equals(false)
    const restore = layOutCards()
    try {
      // The third onto the second's row: they swap.
      await (await hold(rowsShown()[2], 'mouse', 125)).drop(75)
      await pass(350)
      expect(lineupShown()).deep.equals([1, 3, 2, 4])
      expect(nextBatters()).deep.equals([1, 3, 2, 4].map(n => `Player ${n}`))
      expect(document.body.textContent).not.includes(chooseAnother)
      // A bench player onto the row of the batter chosen.
      const bench = document.querySelector<HTMLElement>(
        '[data-roster-player="5"]'
      )!
      await (await hold(bench, 'mouse', 4025)).drop(125)
      await pass(350)
    } finally {
      restore()
      document.dispatchEvent(
        new window.MouseEvent('mouseup', { bubbles: true })
      )
    }
    expect(lineupShown()).deep.equals([1, 3, 5, 4])
    expect(nextBatters()).deep.equals([1, 3, 5, 4].map(n => `Player ${n}`))
    expect(document.body.textContent).includes(chooseAnother)
    expect(saveDims()).equals(true)
    // Another device's save ends the wait the message is about.
    await saveAway(await live.other(), [1, 2, 3, 4], 3)
    await hear(live)
    await pass(350)
    expect(nextBatters()).deep.equals([])
    expect(document.body.textContent).not.includes(chooseAnother)
  })

  it('closes Choose Next Batter when another device names him, and keeps a change to the fielding team beside it', async function () {
    const live = await scoring()
    await waitingForBatter(live)
    await openLineup('home')
    await moveLastUp()
    expect(nextBatters()).has.length(4)
    await saveAway(await live.other(), [1, 3, 2, 4], 3)
    await hear(live)
    expect(await told()).equals(undefined)
    expect(nextBatters()).deep.equals([])
    expect(lineupShown()).deep.equals(lastUp(HOME))
    await saveRosters(live)
    expect(await orders(live.other)).deep.equals({
      away: [1, 3, 2, 4],
      home: lastUp(HOME)
    })
    const { offense } = (await live.other()).state.liveData.linescore
    expect(offense.batter?.id).equals(3)
  })

  describe('and its warning, each read naming the players in parts', function () {
    const open = async (
      more: Parameters<typeof scoring>[0] = {}
    ): Promise<Live> => await scoring({ namesInParts: true, ...more })

    for (const [theirs, warned] of [
      [['home'], false],
      [['away'], true],
      [['away', 'home'], true]
    ] as Array<[Side[], boolean]>)
      it(`${warned ? 'warns' : 'says nothing'} when an away change is unsaved and another device saves ${theirs.join(' and ')}`, async function () {
        const live = await open()
        await openLineup('away')
        await moveLastUp()
        const peer = await live.other()
        for (const side of theirs) await swapFirstTwo(peer, side)
        await hear(live)
        expect(await told()).equals(warned ? conflict : undefined)
        // Its lineups are saved now, and read back so; another save for the
        // other team, and the plays that go on after it, change nothing.
        const again = await live.other()
        await swapFirstTwo(again, 'home')
        await hear(live)
        await play(again, ...walk, ball)
        await live.changes.plays()
        expect(await told()).equals(warned ? conflict : undefined)
      })

    for (const [what, warned, save] of [
      [
        'a runner for that base',
        true,
        async peer => {
          await play(peer, {
            type: 'lineup',
            kind: 'runner',
            side: 'away',
            base: '1B',
            player: 9
          })
        }
      ],
      [
        'a runner for that base in his place in the order',
        true,
        async peer => {
          await saveAway(peer, [9, ...AWAY.slice(1, 8)])
        }
      ],
      [
        'the fielding team',
        false,
        async peer => {
          await swapFirstTwo(peer, 'home')
        }
      ]
    ] as Array<[string, boolean, (peer: GameSession) => Promise<void>]>)
      it(`${warned ? 'warns' : 'says nothing'} when a runner is staged and another device saves ${what}`, async function () {
        await dictating(async say => {
          const live = await open({ dictation: true })
          await runnerOnFirst(live)
          await openLineup('away')
          await say('Player 9 runs for the runner on first', runsForHim)
          expect(saveDims()).equals(false)
          expect(await told()).equals(undefined)
          await save(await live.other())
          await hear(live)
          expect(await told()).equals(warned ? conflict : undefined)
          // Taken back, he leaves the visitors to the other device.
          await cancelRosters()
          expect(await told()).equals(undefined)
          expect(lineupShown()).deep.equals((await orders(live.other)).away)
        })
      })

    it('warns when a next batter is chosen and another device names one, who stays up', async function () {
      const live = await open()
      await waitingForBatter(live)
      await openLineup('away')
      await click('Next batter Player 2')
      await saveAway(await live.other(), [1, 2, 3, 4], 3)
      await hear(live)
      expect(await told()).equals(conflict)
      expect(nextBatters()).deep.equals([])
      await saveRosters(live)
      const { offense } = (await live.other()).state.liveData.linescore
      expect(offense.batter?.id).equals(3)
    })

    for (const side of ['away', 'home'] as const)
      it(`${side === 'away' ? 'warns' : 'says nothing'} when another device’s lineup held until the play ends names the ${side} team`, async function () {
        const live = await open()
        const peer = await live.other()
        await play(peer, ball)
        await live.reopen()
        await openLineup('away')
        await moveLastUp()
        const setup = setupOf(peer.state)
        const [first, second, ...rest] = setup.sides[side].battingOrder
        setup.sides[side].battingOrder = [second, first, ...rest]
        await play(peer, {
          type: 'lineup',
          kind: 'roster',
          setup,
          effectiveAtBat: 1,
          effectiveSides: [side]
        })
        expect(peer.state.deferredLineups).has.length(1)
        await hear(live)
        expect(await told()).equals(side === 'away' ? conflict : undefined)
      })

    /** Puts a player on the visitors, as the client's queue answers it. */
    const makes: Array<
      [string, (live: Live, id: number) => Promise<void>, 'rosters' | 'guests']
    > = [
      [
        'a roster player',
        async (live, id) => {
          live.client.createRosterPlayer = async (_team, player) =>
            mintedRosterEntry(player, id)
          await clickLast('Create Player')
          await type('First Name', 'Shohei')
          await clickLast('Create Player')
        },
        'rosters'
      ],
      [
        'a guest',
        async (live, id) => {
          live.client.createGuestPlayer = async (_game, _side, player) =>
            mintedRosterEntry(player, id)
          await clickLast('Create Player')
          await clickLast('Create Placeholder Player')
          await clickLast('Create')
        },
        'guests'
      ],
      [
        'an existing player',
        async (live, id) => {
          findsBetts(live, id)
          await addExisting()
        },
        'rosters'
      ]
    ]
    for (const [who, make, listed] of makes)
      for (const cancels of [false, true])
        it(`says nothing when he adds ${who}${cancels ? ', cancels and changes that team again,' : ''} and another device saves the other team`, async function () {
          const none: Record<Side, RosterEntry[]> = { away: [], home: [] }
          const lists = {
            rosters: {
              value: { away: scoringRoster(1), home: scoringRoster(10) }
            },
            guests: { value: none }
          }
          const live = await open(lists)
          await openLineup('away')
          await make(live, 9001)
          await pass(350)
          // Later reads list him by the id the server gave him.
          const his = lists[listed]
          his.value = {
            ...his.value,
            away: [...his.value.away, { ...scoringRoster(701)[0] }]
          }
          if (cancels) {
            await cancelRosters()
            await settle()
          }
          await click('Lineup')
          await settle()
          if (cancels) await moveLastUp()
          await swapFirstTwo(await live.other(), 'home')
          await hear(live)
          expect(saveDims()).equals(false)
          expect(await told()).equals(undefined)
          await showTeam('home')
          expect(lineupShown()).deep.equals(firstSwapped(HOME))
        })

    it('says nothing when another device only adds a player to the changed team, whom the next read after the save lists', async function () {
      const rosters = {
        value: { away: scoringRoster(1), home: scoringRoster(10) }
      }
      const live = await open({ rosters })
      await openLineup('away')
      await moveLastUp()
      rosters.value = {
        ...rosters.value,
        away: [...rosters.value.away, scoringRoster(701)[0]]
      }
      const peer = await live.other()
      expect(peer.state.liveData.boxscore.teams.away.players).includes(701)
      await saveSetup(peer, setupOf(peer.state))
      await hear(live)
      expect(await told()).equals(undefined)
      await saveRosters(live)
      const { away } = (await live.other()).state.liveData.boxscore.teams
      expect(away.battingOrder).deep.equals(lastUp(AWAY))
      expect(away.players).includes(701)
    })

    /** Both sides' lineups as the server now answers them. */
    const served = async ({ store }: Live): Promise<GameLineupsResponse> => {
      const teams = teamsOf(gameFixture)
      const { sides, unshown } = readLineups(await store.load('g1'), {
        gamePk: 'g1',
        teams,
        rules: BASEBALL_GAME_RULES
      })
      const side = (which: Side): GameLineupsResponse['away'] => ({
        ...sides[which],
        unshown: unshown?.[which],
        teamId: teams[which].id,
        teamName: teams[which].name
      })
      return {
        away: side('away'),
        home: side('home'),
        digest: JSON.stringify(sides)
      }
    }
    /** The screen with its lineups answered whole, an away change unsaved. */
    const answering = async (live: Live): Promise<void> => {
      const first = await served(live)
      live.client.gameLineups = async () => first
      await openLineup('away')
      await moveLastUp()
    }

    for (const side of ['away', 'home'] as const)
      for (const named of [true, false])
        it(`${side === 'away' || !named ? 'warns' : 'says nothing'} when the read of another device’s ${side} save${named ? '' : ', which names no team,'} fails, and ${side === 'away' ? 'still does' : 'does not'} once it lands`, async function () {
          const live = await open()
          await answering(live)
          await swapFirstTwo(await live.other(), side)
          const now = await served(live)
          const { load } = live.store
          live.store.load = async () => {
            throw new Error('Temporary connection loss')
          }
          await live.changes.lineups('d2', named ? now : {})
          expect(await told()).equals(
            side === 'away' || !named ? conflict : undefined
          )
          live.store.load = load
          await act(async () => {
            window.dispatchEvent(new window.Event('online'))
          })
          await settle()
          expect(await told()).equals(side === 'away' ? conflict : undefined)
        })

    it('still warns of a change whose read failed after Cancel, once that team is edited again', async function () {
      const live = await open()
      await answering(live)
      await swapFirstTwo(await live.other(), 'away')
      const now = await served(live)
      live.store.load = async () => {
        throw new Error('Temporary connection loss')
      }
      await live.changes.lineups('d2', now)
      await cancelRosters()
      await settle()
      expect(await told()).equals(undefined)
      await moveLastUp()
      expect(await told()).equals(conflict)
    })

    for (const side of ['away', 'home'] as const)
      it(`${side === 'away' ? 'warns' : 'says nothing'} while another device’s ${side} save is being read`, async function () {
        const live = await open()
        await answering(live)
        await swapFirstTwo(await live.other(), side)
        const now = await served(live)
        const { load } = live.store
        let release = (): void => undefined
        const gate = new Promise<void>(resolve => {
          release = resolve
        })
        live.store.load = async id => {
          await gate
          return await load(id)
        }
        await live.changes.lineups('d2', now)
        expect(await told()).equals(side === 'away' ? conflict : undefined)
        // One that names no team waits for the read.
        await live.changes.lineups('d3')
        expect(await told()).equals(undefined)
        release()
        await settle()
        expect(await told()).equals(side === 'away' ? conflict : undefined)
      })

    for (const side of ['away', 'home'] as const)
      it(`${side === 'away' ? 'warns' : 'says nothing'} of another device’s ${side} save while its read waits for this one’s own`, async function () {
        const live = await open()
        await answering(live)
        const { save } = live.store
        let release = (): void => undefined
        const gate = new Promise<void>(resolve => {
          release = resolve
        })
        const mine = live.session()
        live.store.save = async (gameId, change) => {
          live.store.save = save
          await gate
          return await save(gameId, change)
        }
        await click('Save Rosters')
        await settle()
        expect(mine.saving).equals(true)
        await openLineup('away')
        await moveLastUp()
        await swapFirstTwo(await live.other(), side)
        const reads = live.reloads.length
        await live.changes.lineups('d2', await served(live))
        expect(live.reloads.length).equals(reads)
        expect(await told()).equals(side === 'away' ? conflict : undefined)
        release()
        await settle()
      })

    it('warns when only the phone’s own copy answers the read', async function () {
      const lineups = { value: 'd1' }
      const live = await open({ lineups })
      await answering(live)
      await live.changes.lineups('d2')
      expect(await told()).equals(conflict)
      // The server's answer holds what was heard.
      lineups.value = 'd2'
      await live.changes.plays()
      expect(await told()).equals(undefined)
    })

    it('warns when another device puts a new player in the changed team’s order', async function () {
      const rosters = {
        value: { away: scoringRoster(1), home: scoringRoster(10) }
      }
      const live = await open({ rosters })
      await openLineup('away')
      await moveLastUp()
      rosters.value = {
        ...rosters.value,
        away: [...rosters.value.away, scoringRoster(701)[0]]
      }
      const peer = await live.other()
      await saveAway(peer, [...AWAY, 701])
      await hear(live)
      expect(await told()).equals(conflict)
    })
  })
})

describe('a game swapped under the scoring screen on the socket', function () {
  const UNLOADED = 'Unable to load scoring.'
  const UNREAD = 'could not be read back'
  /**
   * A scoring screen on a game whose lineups are saved, and the server's
   * swap of its home and away teams, as a test makes it.
   */
  async function swappable(
    options: {
      /** The swap commits just after the screen first reads the game. */
      swapAfterFirstRead?: boolean
      /** Saves wait until the test releases them. */
      holdSaves?: boolean
      /** The held save is refused as stale once released. */
      staleOnRelease?: boolean
      /** The held save is refused once released: the game was reset. */
      resetOnRelease?: boolean
      /** That reset swapped home and away too, as Reset and Swap does. */
      swapOnReset?: boolean
      /** A phone, whose outbox holds this many writes per chain. */
      phone?: Record<string, number>
      /** How long the swap notice stays up once drawn. */
      swapNoticeMs?: number
      /** A test can hold the reads of the replacement game until it is ready. */
      beforeReopen?: Promise<void>
      /**
       * Once the held save is released, a read of the game's plays before
       * the game opens again never settles: a rebase's, on a stalled link.
       */
      rebaseReadsHang?: boolean
    } = {}
  ): Promise<{
    changes: FakeChanges
    opens: () => number
    reloads: () => number
    /** The reads `rebaseReadsHang` held, which never settle. */
    rebaseReads: () => number
    session: () => GameSession
    release: () => void
    /** The games whose queued writes were given up. */
    discarded: string[]
    /** The opened sessions' listeners still subscribed. */
    listening: () => number
    swap: () => void
    /** The server's reset: the plays gone, the next generation. */
    reset: () => void
    notice: (teams: {
      homeTeamId?: string
      awayTeamId?: string
      generation?: number
    }) => Promise<void>
  }> {
    const store = memoryStore()
    let game = gameFixture
    const context = (
      detail: typeof gameFixture
    ): Parameters<typeof GameSession.open>[2] => ({
      gamePk: 'g1',
      teams: teamsOf(detail),
      setup: startingSetup(
        detail,
        scoringRoster(detail.awayTeamId === 'away' ? 1 : 10),
        scoringRoster(detail.homeTeamId === 'home' ? 10 : 1)
      ),
      rules: BASEBALL_GAME_RULES
    })
    const seed = await GameSession.open(store, 'g1', context(game))
    seed.apply({
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(seed.state),
      confirmed: ['away', 'home']
    })
    await seed.flush()
    const pregame = store.games.get('g1')!
    let opens = 0
    let reloads = 0
    let rebaseReads = 0
    let listening = 0
    let opened: GameSession | undefined
    // As the server source does: every read gives the context for the
    // game's teams as they stand.
    let released = false
    const reads: EventStore = {
      load: async gameId => {
        if (options.rebaseReadsHang === true && released && opens < 2) {
          rebaseReads++
          return await new Promise<never>(() => undefined)
        }
        return {
          ...(await store.load(gameId)),
          context: context(game)
        }
      },
      save: async (gameId, change) => await store.save(gameId, change)
    }
    const source: ScoringSource = {
      persistent: true,
      open: async detail => {
        opens++
        const session = await GameSession.open(reads, 'g1', context(detail))
        const subscribe = session.subscribe.bind(session)
        session.subscribe = listener => {
          listening++
          const stop = subscribe(listener)
          let stopped = false
          return () => {
            if (!stopped) listening--
            stopped = true
            stop()
          }
        }
        const reload = session.reload.bind(session)
        session.reload = async canAdopt => {
          reloads++
          return await reload()
        }
        opened = session
        return session
      }
    }
    const swap = (): void => {
      game = {
        ...gameFixture,
        homeTeamId: gameFixture.awayTeamId,
        awayTeamId: gameFixture.homeTeamId,
        homeTeamName: gameFixture.awayTeamName,
        awayTeamName: gameFixture.homeTeamName
      }
      const stored = store.games.get('g1')!
      store.games.set('g1', {
        ...stored,
        currentPlay: {
          ...stored.currentPlay!,
          teamStation: (stored.currentPlay as { teamStation?: unknown })
            .teamStation
        }
      })
    }
    const reset = (): void => {
      game = { ...game, generation: game.generation + 1 }
      store.games.set('g1', pregame)
    }
    let release = (): void => undefined
    if (options.holdSaves === true) {
      const held = new Promise<void>(resolve => {
        release = () => {
          released = true
          resolve()
        }
      })
      const save = store.save.bind(store)
      let refused = options.staleOnRelease !== true
      store.save = async (gameId, change) => {
        await held
        if (options.resetOnRelease === true) {
          if (options.swapOnReset === true) swap()
          reset()
          throw new HttpError(
            'conflict',
            'This game was reset since it was read',
            {
              stale: true,
              generation: game.generation
            }
          )
        }
        if (!refused) {
          refused = true
          throw new HttpError('conflict', 'The lineups changed', {
            stale: true
          })
        }
        return await save(gameId, change)
      }
    }
    let gameReads = 0
    const discarded: string[] = []
    const queued = options.phone
    const client: TeamStationClient =
      queued == null
        ? testCachingClient()
        : Object.assign(
            new CachingClient({
              baseUrl: '/api/v1',
              openCache: async () => {
                throw new Error('No cache in this test')
              },
              outbox: { setTimer: () => 0, clearTimer: () => undefined }
            }),
            {
              drainOutbox: async () => undefined,
              outboxSummary: async () => ({
                count: Object.values(queued).reduce((sum, n) => sum + n, 0),
                chains: discarded.length > 0 ? {} : queued,
                games: {},
                teams: {}
              }),
              discardGame: async (gameId: string) => {
                discarded.push(gameId)
                return true
              },
              giveUpGame: async (gameId: string) => {
                const count = queued[`game:${gameId}`] ?? 0
                if (count > 0) discarded.push(gameId)
                return { lost: count, unsure: 0 }
              }
            }
          )
    client.game = async () => {
      if (gameReads > 0 && options.beforeReopen != null)
        await options.beforeReopen
      const read = game
      if (options.swapAfterFirstRead === true && gameReads === 0) swap()
      gameReads++
      return read
    }
    client.roster = async teamId => scoringRoster(teamId === 'away' ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    const changes = new FakeChanges()
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            userId="scorer"
            onExit={() => undefined}
            source={source}
            socket={changes}
            swapNoticeMs={options.swapNoticeMs}
          />
        </ThemeProvider>
      )
    })
    await settle()
    if (shown('OK')) await click('OK')
    return {
      changes,
      opens: () => opens,
      reloads: () => reloads,
      rebaseReads: () => rebaseReads,
      session: () => opened!,
      release,
      discarded,
      listening: () => listening,
      swap,
      reset,
      notice: async teams => {
        await changes.emit({
          type: 'change',
          gameId: 'g1',
          kind: 'game',
          at: '2026-10-23T12:00:00Z',
          data: {
            status: 'scheduled',
            awayScore: null,
            homeScore: null,
            ...teams
          }
        })
      }
    }
  }

  it('opens the game again on its new sides when a notice names swapped teams', async function () {
    const screen = await swappable()
    expect(screen.opens()).equals(1)
    expect(screen.session().state.liveData.linescore.offense.batter?.id).equals(
      1
    )
    const geometry = (): string[] =>
      [
        '[data-testid="scoring-field-holder"]',
        '[aria-label="Open scoring menu"]',
        '[data-testid="scoring-deck"]',
        '[data-testid="scoring-log-band"]',
        '[data-testid="scoring-notice-strip"]'
      ].map(id => document.querySelector<HTMLElement>(id)!.style.cssText)
    const before = geometry()
    screen.swap()
    await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
    await settle()
    expect(screen.opens()).equals(2)
    expect(geometry()).deep.equals(before)
    expect(
      document.querySelector('[data-testid="scoringNotice"]')?.textContent
    ).equals('Home and away were swapped.')
    expect(
      [...document.querySelectorAll<HTMLElement>('div')].some(
        n => n.style.top === '30%'
      )
    ).equals(false)
    const state = screen.session().state
    expect(state.gameData.teams.home.id).equals('away')
    expect(state.gameData.teams.away.id).equals('home')
    // The hosts, away now, bat first.
    expect(state.liveData.linescore.offense.batter?.id).equals(10)
    expect(document.body.textContent).not.includes(UNLOADED)
    expect(document.body.textContent).not.includes(UNREAD)
    expect(shown('Called Strike')).equals(true)
  })

  it('passes over a notice naming the teams it opened, as its own saves’ echoes do', async function () {
    const screen = await swappable()
    await screen.notice({ homeTeamId: 'home', awayTeamId: 'away' })
    await settle()
    expect(screen.opens()).equals(1)
    expect(screen.reloads()).equals(0)
  })

  it('passes over a notice from an older server, naming no teams', async function () {
    const screen = await swappable()
    screen.swap()
    await screen.notice({})
    await settle()
    expect(screen.opens()).equals(1)
    expect(screen.reloads()).equals(0)
  })

  it('opens the game again when the swap came while it was opening, its notice unheard', async function () {
    const screen = await swappable({ swapAfterFirstRead: true })
    await settle()
    expect(screen.opens()).equals(2)
    const state = screen.session().state
    expect(state.gameData.teams.home.id).equals('away')
    expect(state.liveData.linescore.offense.batter?.id).equals(10)
    expect(document.body.textContent).not.includes(UNREAD)
    expect(document.body.textContent).includes('Home and away were swapped.')
  })

  it('waits for a save on its way before opening the game again, and says why', async function () {
    const screen = await swappable({ holdSaves: true })
    await click('Called Strike')
    await settle()
    expect(screen.session().saving).equals(true)
    screen.swap()
    await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
    await settle()
    expect(screen.opens()).equals(1)
    screen.release()
    await settle()
    await settle()
    expect(screen.opens()).equals(2)
    // The pitch was saved before the swap and went with it: nothing lost.
    expect(document.body.textContent).includes('Home and away were swapped.')
    expect(document.body.textContent).not.includes('were not kept')
  })

  it('tells the scorer of changes a stale save lost to the swap', async function () {
    const screen = await swappable({ holdSaves: true, staleOnRelease: true })
    await click('Called Strike')
    await settle()
    expect(screen.session().saving).equals(true)
    screen.swap()
    await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
    screen.release()
    await settle()
    await settle()
    expect(screen.opens()).equals(2)
    expect(
      document
        .querySelector('[data-testid="scoringNotice"] [aria-label]')
        ?.getAttribute('aria-label')
    ).includes(
      'Home and away were swapped, so changes not yet saved before the swap were not kept.'
    )
    expect(screen.session().state.gameData.teams.home.id).equals('away')
  })

  /**
   * The screen's `REQUEST_DEADLINE_MS` timers, held for the test to run;
   * every other timer runs as it would.
   */
  function deadlineTimers(): {
    pending: () => number
    run: () => void
    restore: () => void
  } {
    const real = globalThis.setTimeout
    const realClear = globalThis.clearTimeout
    const held = new Map<number, () => void>()
    let next = 0
    globalThis.setTimeout = ((run: () => void, ms?: number) => {
      if (ms !== REQUEST_DEADLINE_MS) return real(run, ms)
      const id = --next
      held.set(id, run)
      return id
    }) as typeof setTimeout
    globalThis.clearTimeout = ((
      id: Parameters<typeof clearTimeout>[0] | number
    ) => {
      if (typeof id === 'number' && held.delete(id)) return
      realClear(id)
    }) as typeof clearTimeout
    return {
      pending: () => held.size,
      run: () => {
        const runs = [...held.values()]
        held.clear()
        for (const run of runs) run()
      },
      restore: () => {
        globalThis.setTimeout = real
        globalThis.clearTimeout = realClear
      }
    }
  }

  it('reopens with the notice when a save on its way is refused as stale, reading nothing for the closed session (9.harness-review.1)', async function () {
    const timers = deadlineTimers()
    try {
      const screen = await swappable({
        holdSaves: true,
        staleOnRelease: true,
        rebaseReadsHang: true
      })
      await click('Called Strike')
      await settle()
      expect(screen.session().saving).equals(true)
      screen.swap()
      await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
      await settle()
      expect(screen.opens()).equals(1)
      screen.release()
      await settle()
      await settle()
      // No rebase read is begun for the closed session, and the screen does
      // not wait for one: it reopens at once, the pitch counted as lost.
      expect(screen.rebaseReads()).equals(0)
      expect(screen.opens()).equals(2)
      expect(
        document
          .querySelector('[data-testid="scoringNotice"] [aria-label]')
          ?.getAttribute('aria-label')
      ).includes(
        'Home and away were swapped, so changes not yet saved before the swap were not kept.'
      )
      expect(screen.session().state.gameData.teams.home.id).equals('away')
      // Its wait was stopped with it.
      expect(timers.pending()).equals(0)
    } finally {
      timers.restore()
    }
  })

  it('waits for a save on its way no longer than a request, then reopens and says its changes may not have been kept (9.harness-review.1)', async function () {
    const timers = deadlineTimers()
    try {
      const screen = await swappable({ holdSaves: true })
      await click('Called Strike')
      await settle()
      screen.swap()
      await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
      await settle()
      expect(screen.opens()).equals(1)
      expect(timers.pending()).equals(1)
      // The save is never answered: the request deadline passes.
      await act(async () => {
        timers.run()
      })
      await settle()
      expect(screen.opens()).equals(2)
      expect(
        document
          .querySelector('[data-testid="scoringNotice"] [aria-label]')
          ?.getAttribute('aria-label')
      ).includes(
        'Home and away were swapped, so changes not yet saved before the swap may not have been kept.'
      )
      expect(screen.session().state.gameData.teams.home.id).equals('away')
      // Its late answer opens nothing more.
      screen.release()
      await settle()
      expect(screen.opens()).equals(2)
    } finally {
      timers.restore()
    }
  })

  it('on a phone, gives up the writes queued for the game before the swap', async function () {
    const screen = await swappable({ phone: { 'game:g1': 1 } })
    const before = screen.session()
    screen.swap()
    await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
    await settle()
    expect(screen.discarded).deep.equals(['g1'])
    expect(screen.opens()).equals(2)
    expect(screen.session()).not.equals(before)
    expect(screen.session().readOnly).equals(false)
    expect(
      document
        .querySelector('[data-testid="scoringNotice"] [aria-label]')
        ?.getAttribute('aria-label')
    ).includes('changes not yet saved before the swap were not kept')
  })

  it('on a phone with nothing queued, gives up nothing on another device’s swap', async function () {
    const screen = await swappable({ phone: {} })
    screen.swap()
    await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
    await settle()
    expect(screen.discarded).deep.equals([])
    expect(screen.opens()).equals(2)
    expect(document.body.textContent).includes('Home and away were swapped.')
    expect(document.body.textContent).not.includes('were not kept')
  })

  it('stops waiting for a save on its way when the screen goes', async function () {
    const screen = await swappable({ holdSaves: true })
    await click('Called Strike')
    await settle()
    screen.swap()
    await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    expect(screen.listening()).equals(0)
    screen.release()
    await settle()
    expect(screen.opens()).equals(1)
  })

  it('opens the game again when a swap made while the socket was down comes to light on resync', async function () {
    const screen = await swappable()
    screen.swap()
    await screen.changes.emit({ type: 'resync', gameId: 'g1' })
    await settle()
    expect(screen.opens()).equals(2)
    expect(screen.session().state.gameData.teams.home.id).equals('away')
    expect(document.body.textContent).includes('Home and away were swapped.')
  })

  it('opens the game again, and says it was reset, when a notice names another generation (A6)', async function () {
    const screen = await swappable()
    await click('Called Strike')
    await settle()
    expect(
      screen.session().state.liveData.plays.currentPlay?.count.strikes
    ).equals(1)
    await screen.notice({
      homeTeamId: 'home',
      awayTeamId: 'away',
      generation: 0
    })
    await settle()
    expect(screen.opens()).equals(1)
    screen.reset()
    await screen.notice({
      homeTeamId: 'home',
      awayTeamId: 'away',
      generation: 1
    })
    await settle()
    expect(screen.opens()).equals(2)
    expect(document.body.textContent).includes('This game was reset.')
    const state = screen.session().state
    expect(state.liveData.plays.currentPlay?.count.strikes ?? 0).equals(0)
    expect(state.gameData.teams.home.id).equals('home')
  })

  it('waits for a save on its way, and counts what a reset left unsaved (A6)', async function () {
    const waits = await swappable({ holdSaves: true })
    await click('Called Strike')
    await settle()
    waits.reset()
    await waits.notice({
      homeTeamId: 'home',
      awayTeamId: 'away',
      generation: 1
    })
    await settle()
    expect(waits.opens()).equals(1)
    waits.release()
    await settle()
    await settle()
    expect(waits.opens()).equals(2)
    await act(async () => {
      root?.unmount()
    })
    root = undefined

    // The save itself is refused: the plays it was made on are gone.
    const refused = await swappable({ holdSaves: true, resetOnRelease: true })
    await click('Called Strike')
    await settle()
    refused.release()
    await settle()
    await settle()
    expect(refused.opens()).equals(2)
    expect(
      document
        .querySelector('[data-testid="scoringNotice"] [aria-label]')
        ?.getAttribute('aria-label')
    ).includes(
      'This game was reset, so 1 change not yet saved before the reset was not kept.'
    )
  })

  it('says home and away were swapped too when the refused save comes before any notice (A6)', async function () {
    const screen = await swappable({
      holdSaves: true,
      resetOnRelease: true,
      swapOnReset: true
    })
    await click('Called Strike')
    await settle()
    screen.release()
    await settle()
    await settle()
    expect(screen.opens()).equals(2)
    expect(
      document
        .querySelector('[data-testid="scoringNotice"] [aria-label]')
        ?.getAttribute('aria-label')
    ).includes(
      'Home and away were swapped and the game was reset, so 1 change not yet saved before the reset was not kept.'
    )
    expect(screen.session().state.gameData.teams.home.id).equals('away')
  })

  it('on a phone, gives up the writes queued before a reset (A7)', async function () {
    const screen = await swappable({ phone: { 'game:g1': 1 } })
    screen.reset()
    await screen.notice({
      homeTeamId: 'home',
      awayTeamId: 'away',
      generation: 1
    })
    await settle()
    expect(screen.discarded).deep.equals(['g1'])
    expect(screen.opens()).equals(2)
    expect(
      document
        .querySelector('[data-testid="scoringNotice"] [aria-label]')
        ?.getAttribute('aria-label')
    ).includes(
      'This game was reset, so 1 change not yet saved before the reset was not kept.'
    )
  })

  it('keeps the notice up for its time once the slow reopen is drawn', async function () {
    let release!: () => void
    const beforeReopen = new Promise<void>(resolve => {
      release = resolve
    })
    const screen = await swappable({ swapNoticeMs: 100, beforeReopen })
    screen.swap()
    await screen.notice({ homeTeamId: 'away', awayTeamId: 'home' })
    // Leave the replacement unread for longer than the notice lasts.
    await new Promise(resolve => setTimeout(resolve, 150))
    const report = (): string | null | undefined =>
      document.querySelector('[data-testid="scoringNotice"]')?.textContent
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      await act(async () => {
        release()
      })
      expect(screen.opens()).equals(2)
      expect(report()).includes('Home and away were swapped.')
      await act(async () => {
        mock.timers.tick(99)
      })
      expect(report()).includes('Home and away were swapped.')
      await act(async () => {
        mock.timers.tick(1)
      })
      expect(report()).equals(undefined)
    } finally {
      mock.timers.reset()
    }
  })
})
