import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  describeLogSpans,
  newLogDescriptionCache
} from '../../app/scoring/playDescription'
import { readableFor } from '../../app/scoring/remoteLog'
import {
  initialScoringState,
  scoringReducer
} from '../../app/scoring/scoringMachine'
import { lineupsDigest } from '../../server/events/teamLineups'
import { eventTypeCounts, gameStatLines } from '../../server/stats/gumboStats'
import legacyCrossingRunners from '../../test/fixtures/legacyCrossingRunners.json'
import legacyDroppedThirdStrike from '../../test/fixtures/legacyDroppedThirdStrike.json'
import { F, game, TEAMS } from '../../test/scoringGames'
import {
  NO_SECURE_SOURCE_MESSAGE,
  refusingSource,
  sourceFor,
  uuidAfter,
  withSecureSource
} from '../../test/secureSource'
import { expectNamesRoundTrip } from '../../test/storedNamesRoundTrip'
import { asPostedEdits, liveEventsBody } from '../api'
import { HttpError, updateRequired } from '../errors'
import {
  completedPlayTag,
  historyTargets,
  type TagDocument,
  tagMetadata,
  withTargetTags
} from '../eventTags'
import { asGumboPlay, type CurrentPlay, type GumboPlay } from '../gumboPlay'
import { SecureRandomUnavailable } from '../secureRandom'
import type { ScoringAction } from './actions'
import { comparablePlay } from './comparable'
import { PlayFolder } from './document'
import { recordOf, storedRecordOf } from './gumbo'
import { errorCredits, lineScore } from './linescore'
import { addPlayer } from './lineup'
import { readLineups } from './lineupHistory'
import {
  baseIds,
  nextDecision,
  overrideOf,
  tiebreakerSetupError
} from './rules'
import {
  sameScoringMutation,
  scoringFingerprintInput,
  type ScoringMutation
} from './scoringMutation'
import {
  type EventStore,
  type SaveChange,
  type SaveHandoff,
  ScoringSession,
  type SessionContext,
  storedChange,
  type StoredGame
} from './session'
import {
  asGameState,
  copyState,
  type GameState,
  type Position,
  POSITIONS,
  setupOf,
  type Side
} from './state'
import { namesIn, withNames, withoutNames } from './storedNames'

/**
 * A document as a session sends it: in its stored form, holding none of the
 * names the session sent beside it.
 */
function expectStoredForm(
  document: unknown,
  names: Record<string, string>,
  what: string
): void {
  expect(withoutNames(document), `${what} is sent stored`).deep.equals(document)
  const text = JSON.stringify(document)
  for (const name of Object.values(names))
    if (name !== '') expect(text, `${what} sends ${name}`).not.include(name)
}

/** A server in memory that records every post and can be made to fail. */
class FakeStore implements EventStore {
  plays = new Map<number, { id: string; play: GumboPlay }>()
  current: CurrentPlay | null = null
  posts: SaveChange[] = []
  fail: HttpError | Error | null = null
  gate: Promise<void> | null = null
  private next = 1

  async load(): Promise<StoredGame> {
    return {
      plays: [...this.plays.values()].map(row => row.play),
      currentPlay: this.current
    }
  }

  /** The names the server reads from the players' accounts. */
  names = new Map<number, string>()

  async save(_gameId: string, change: SaveChange): Promise<StoredGame> {
    this.posts.push(JSON.parse(JSON.stringify(change)) as SaveChange)
    // A session posts its documents in their stored form, with the names
    // they carried beside them: the server keeps none, and reads them back
    // from the accounts, as these are named back.
    for (const [id, name] of Object.entries(change.names ?? {}))
      this.names.set(Number(id), name)
    const named = <T extends GumboPlay | CurrentPlay | null | undefined>(
      document: T,
      what: string
    ): T => {
      if (document == null) return document
      expectStoredForm(document, change.names ?? {}, what)
      const back = withNames(document, this.names)
      expectNamesRoundTrip(back, what)
      return back
    }
    const plays = change.plays.map(play => named(play, 'play'))
    const current = named(change.currentPlay, 'current play')
    if (this.gate != null) await this.gate
    if (this.fail != null) throw this.fail
    for (const index of change.remove) this.plays.delete(index)
    for (const play of plays) {
      const index = play.about.atBatIndex
      const id = this.plays.get(index)?.id ?? `evt_${this.next++}`
      this.plays.set(index, { id, play })
    }
    if (current !== undefined) this.current = current
    return await this.load()
  }

  idOf(index: number): string | undefined {
    return this.plays.get(index)?.id
  }
}

/**
 * A server that keeps a digest of the game's lineups, as the real one does,
 * and refuses a save built on lineups somebody else has saved over since.
 * The test moves the digest as another device's save would.
 */
class LineupStore extends FakeStore {
  lineups = 'd0'
  /** The digest the next save accepted leaves, as a lineup change would. */
  moveTo: string | null = null
  refused = 0

  override async load(): Promise<StoredGame> {
    const read = await super.load()
    return {
      ...read,
      playsDigest: JSON.stringify([read.plays, read.currentPlay]),
      lineupsDigest: this.lineups
    }
  }

  override async save(gameId: string, change: SaveChange): Promise<StoredGame> {
    if (
      change.lineupsBase !== undefined &&
      change.lineupsBase !== this.lineups
    ) {
      this.posts.push(JSON.parse(JSON.stringify(change)) as SaveChange)
      this.refused++
      throw new HttpError(
        'conflict',
        'Somebody else changed the lineups since this game was read',
        { stale: true }
      )
    }
    if (this.moveTo != null) this.lineups = this.moveTo
    this.moveTo = null
    const prior = (await this.load()).playsDigest
    return { ...(await super.save(gameId, change)), priorPlaysDigest: prior }
  }
}

/**
 * The digest `lineupsDigest` computes from the stored game. A save moves it
 * when the lineup changes, when someone off the card is added, removed, or
 * edited, when a pinch runner who keeps the order is recorded, and when the
 * batter due changes without any of those.
 */
class HashedLineupStore extends LineupStore {
  constructor() {
    super()
    this.rehash()
  }

  rehash(): string {
    const read = readLineups(
      {
        plays: [...this.plays.values()].map(row => row.play),
        currentPlay: this.current
      },
      context
    )
    this.lineups = lineupsDigest(
      read.sides,
      read.bench,
      read.courtesy,
      read.due
    )
    return this.lineups
  }

  override async save(gameId: string, change: SaveChange): Promise<StoredGame> {
    const saved = await super.save(gameId, change)
    this.rehash()
    return { ...saved, lineupsDigest: this.lineups }
  }
}

/**
 * A server that keeps the accepted scoring identity with the fingerprint of
 * the body that wrote it, and refuses that identity sent again with other
 * content, as postPlays.ts does. A read the test holds takes its picture
 * when it is served and answers only when the test lets it.
 */
class IdentityStore extends FakeStore {
  mutation: ScoringMutation | undefined
  reads = 0
  private fingerprint: string | undefined
  private held: Promise<void> | null = null

  /** Holds the next read's answer; the returned call lets it go. */
  holdNextRead(): () => void {
    let answer!: () => void
    this.held = new Promise<void>(resolve => {
      answer = resolve
    })
    return answer
  }

  override async load(): Promise<StoredGame> {
    this.reads++
    const read = JSON.parse(
      JSON.stringify({
        ...(await super.load()),
        scoringMutation: this.mutation
      })
    ) as StoredGame
    const held = this.held
    this.held = null
    if (held != null) await held
    return read
  }

  override async save(gameId: string, change: SaveChange): Promise<StoredGame> {
    const sent = change.scoringMutation
    const fingerprint = scoringFingerprintInput(liveEventsBody(change))
    const baseMoved =
      change.scoringBase !== undefined &&
      !sameScoringMutation(change.scoringBase, this.mutation)
    const same = sameScoringMutation(sent, this.mutation)
    if (sent != null && (baseMoved || same)) {
      if (same && fingerprint !== this.fingerprint)
        throw new HttpError(
          'conflict',
          'Scoring mutation identity was reused for different content'
        )
      return { ...(await this.load()), superseded: !same }
    }
    const saved = await super.save(gameId, change)
    if (sent != null) {
      this.mutation = { ...sent }
      this.fingerprint = fingerprint
    }
    return { ...saved, scoringMutation: this.mutation }
  }
}

/** Timers the test runs by hand. */
class Clock {
  waiting: Array<{ run: () => void; ms: number }> = []
  options = {
    now: () => new Date('2026-09-25T12:00:00Z'),
    setTimer: (run: () => void, ms: number): unknown => {
      const entry = { run, ms }
      this.waiting.push(entry)
      return entry
    },
    clearTimer: (handle: unknown): void => {
      this.waiting = this.waiting.filter(entry => entry !== handle)
    }
  }

  async tick(): Promise<void> {
    const due = this.waiting
    this.waiting = []
    for (const entry of due) entry.run()
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

const context = { gamePk: 'g1', teams: TEAMS, setup: setupOf(game()) }
const ball: ScoringAction = { type: 'pitch', call: 'B' }
const strike: ScoringAction = { type: 'pitch', call: 'C' }

async function open(
  store = new FakeStore(),
  clock = new Clock()
): Promise<{ session: ScoringSession; store: FakeStore; clock: Clock }> {
  const session = await ScoringSession.open(store, 'g1', context, clock.options)
  return { session, store, clock }
}

describe('a scoring session', function () {
  it('reads a store with no authorship as an unattributed confirmed history', async () => {
    const { session: writer, store } = await open()
    for (const action of [ball, strike]) writer.apply(action)
    await writer.flush()
    const { session } = await open(store)
    expect(session.accepted!.actions).lengthOf(2)
    expect(session.accepted!.authors).deep.equals([null, null])
    expect(session.accepted!.removals).deep.equals([])
    expect(session.accepted!.names).deep.equals({})
    expect(session.accepted!.state).equals(session.state)
  })
  it('reuses remote log replay states through real reload adoption', async () => {
    const { session: writer, store } = await open()
    for (const action of [strike, strike, strike]) writer.apply(action)
    writer.apply({ type: 'gameFlow', kind: 'closePlay' })
    await writer.flush()
    const { session: observer } = await open(store)
    const cache = newLogDescriptionCache()
    const spans = (
      cached?: ReturnType<typeof newLogDescriptionCache>
    ): ReturnType<typeof describeLogSpans> =>
      describeLogSpans(
        observer.opening,
        observer.actions,
        observer.actions.map(() => null),
        readableFor(observer.state).readable,
        cached
      )
    spans(cache)
    const opening = observer.opening
    const checkpoint = cache.runs!.find(run => run.to === 4)?.after
    expect(checkpoint).not.equals(undefined)
    writer.apply(ball)
    await writer.flush()
    expect(await observer.reload()).equals(true)
    expect(observer.opening).not.equals(opening)
    expect(spans(cache)).deep.equals(spans())
    expect(cache.runs!.find(run => run.to === 4)?.after).equals(checkpoint)
  })
  it('orders later local inputs after an observed version despite downward clock calibration', async () => {
    let now = 2000
    const clock = new Clock()
    clock.options.now = () => new Date(now)
    const { session, store } = await open(new FakeStore(), clock)
    session.apply(ball)
    await session.flush()
    const first = store.posts.at(-1)!.scoringMutation!
    now = 1000
    session.apply(strike)
    await session.flush()
    const second = store.posts.at(-1)!.scoringMutation!
    expect(second.at).greaterThan(first.at)
    const input = session.captureScoringAction()
    expect(input.at).greaterThan(second.at)
    expect(
      session.sync([...session.actions, ball], [], false, input)
    ).deep.equals([])
    await session.flush()
    expect(store.posts.at(-1)!.scoringMutation?.at).equals(input.at)
  })

  it('gives an identity captured earlier the time of its use, after what came between, and asks for none', async () => {
    let now = 1000
    const clock = new Clock()
    clock.options.now = () => new Date(now)
    const { session } = await open(new FakeStore(), clock)
    const made = session.captureScoringAction()
    now = 2000
    const between = session.captureScoringAction()
    await withSecureSource(refusingSource, () => {
      expect(session.captureScoringAction(undefined, made)).deep.equals({
        ...made,
        at: between.at + 1
      })
      now = 3000
      expect(session.captureScoringAction(undefined, made)).deep.equals({
        ...made,
        at: 3000
      })
    })
    expect(made.at).equals(1000)
  })

  it('retains captured Undo authorship through delayed saved-history cuts', async () => {
    let now = 1000
    const clock = new Clock()
    clock.options.now = () => new Date(now)
    const { session, store } = await open(new FakeStore(), clock)
    session.apply(ball)
    session.apply(strike)
    await session.flush()
    now = 2000
    const tap = session.captureScoringAction()
    now = 4000
    expect(session.undo(tap).problems).deep.equals([])
    await session.flush()
    const first = store.posts.at(-1)!.scoringMutation!
    expect(first.at).equals(2000)
    expect(first.id).equals(tap.id)
    now = 5000
    expect(session.undo(tap).problems).deep.equals([])
    await session.flush()
    const last = store.posts.at(-1)!.scoringMutation!
    expect(last.at).equals(2000)
    expect(last.id).equals(tap.id)
    expect(last.revision).greaterThan(first.revision)
  })

  it('keeps the initiating input time through automatic defensive completion', async () => {
    let now = 1000
    const clock = new Clock()
    clock.options.now = () => new Date(now)
    const { session, store } = await open(new FakeStore(), clock)
    let screen = initialScoringState(game(), true)
    for (const event of [
      { type: 'OUTCOME', outcome: 'Out at First' },
      { type: 'FIELDER', id: F.SS, point: { x: -20, z: -40 } },
      { type: 'TRAJECTORY', angle: -10 }
    ] as const)
      screen = scoringReducer(
        screen,
        event.type === 'OUTCOME'
          ? event
          : {
              ...event,
              generation: screen.generation
            }
      )
    const authored = session.captureScoringAction()
    now = 1500
    expect(session.sync(screen.log, [], false, authored)).deep.equals([])
    await session.flush()
    const first = store.posts.at(-1)!.scoringMutation!
    expect(first.at).equals(1000)
    now = 2000
    for (let i = 0; i < 10 && screen.presentation != null; i++) {
      const { id, generation, stage } = screen.presentation
      screen = scoringReducer(screen, {
        type: 'PRESENTATION_DONE',
        id,
        generation,
        stage
      })
    }
    expect(screen.session.liveData.linescore.outs).equals(1)
    expect(session.sync(screen.log, [], false, authored)).deep.equals([])
    await session.flush()
    const last = store.posts.at(-1)!.scoringMutation!
    expect(last.at).equals(first.at)
    expect(last.id).equals(first.id)
    expect(last.revision).greaterThan(first.revision)
  })

  it('persists tiebreaker runners and outs with each action independently undoable after reopening', async () => {
    const { session, store } = await open()
    const runners = session.state.liveData.boxscore.teams.away.battingOrder
    const first = runners[1]
    const second = runners[2]
    expect(
      session.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: first,
        base: '2B'
      }).problems
    ).deep.equals([])
    const before = JSON.parse(JSON.stringify(session.state.liveData.boxscore))
    const draft = overrideOf(session.state)
    expect(
      session.apply({
        type: 'gameFlow',
        kind: 'override',
        ...draft,
        batter: draft.batter ?? undefined,
        pitcher: draft.pitcher ?? undefined,
        outs: 2
      }).problems
    ).deep.equals([])
    expect(
      session.apply({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: second,
        base: '1B'
      }).problems
    ).deep.equals([])
    await session.flush()
    const again = await open(store)
    expect(baseIds(again.session.state)).deep.equals([second, first, null])
    expect(again.session.state.liveData.linescore.outs).equals(2)
    expect(tiebreakerSetupError(again.session.state)).equals(undefined)
    expect(again.session.state.liveData.boxscore).deep.equals(before)
    expect(again.session.undo().problems).deep.equals([])
    expect(baseIds(again.session.state)).deep.equals([null, first, null])
    expect(again.session.undo().problems).deep.equals([])
    expect(again.session.state.liveData.linescore.outs).equals(0)
    expect(baseIds(again.session.state)).deep.equals([null, first, null])
    expect(again.session.undo().problems).deep.equals([])
    expect(baseIds(again.session.state)).deep.equals([null, null, null])
    await again.session.flush()
    expect((await open(store)).session.state.liveData.linescore.outs).equals(0)
  })

  it('saves its plays with no names in them, and their names beside them', async () => {
    const { session, store } = await open()
    for (const action of [strike, strike, strike])
      expect(session.apply(action).problems).deep.equals([])
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    await session.flush()
    const post = store.posts.find(change => change.plays.length > 0)!
    const batter = session.state.liveData.plays.allPlays[0].matchup.batter
    expect(post.names?.[String(batter.id)]).equals(batter.fullName)
    expect(batter.fullName).not.equals('')
    expect(JSON.stringify(post.plays)).not.include(batter.fullName)
    expect(post.plays[0].matchup?.batter).deep.equals({ id: batter.id })
  })

  it('sends the stored form of a play it decided changed, worked out once', async () => {
    const { session } = await open()
    for (const action of [strike, strike, strike])
      expect(session.apply(action).problems).deep.equals([])
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    const play = session.picture().plays.get(0)!
    const change = { plays: [play], remove: [] }
    const sent = storedChange(change).plays[0]
    expect(sent).deep.equals(withoutNames(play))
    // The same play sends the very stored form its save was decided on.
    expect(storedChange(change).plays[0]).equals(sent)
  })

  describe('a read that reconciles the team rosters', function () {
    /**
     * A session whose reads reconcile the game with team rosters the test
     * grows: once `grow()` is called, the home team has a bench player more.
     */
    async function reconciling(
      store = new FakeStore(),
      grownAtOpen = false,
      now = new Clock().options.now
    ): Promise<{
      session: ScoringSession
      store: FakeStore
      grow: () => void
    }> {
      let grown = grownAtOpen
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options,
        now,
        reconcileSetup: setup => {
          if (!grown || setup.sides.home.players.includes(9001)) return setup
          const next = copyState(setup)
          const like = next.players[next.sides.home.players[0]]
          next.players[9001] = {
            ...like,
            id: 9001,
            fullName: 'Bench Player',
            jersey: '99'
          }
          next.sides.home.players.push(9001)
          next.tagOrder.push(9001)
          return next
        }
      })
      return {
        session,
        store,
        grow: () => {
          grown = true
        }
      }
    }
    const rosterActions = (session: ScoringSession): number =>
      session.actions.filter(
        action => action.type === 'lineup' && action.kind === 'roster'
      ).length

    it('keeps what was scored here, and adds only the read’s own roster', async () => {
      const { session, grow } = await reconciling()
      expect(session.apply(ball).problems).deep.equals([])
      await session.flush()
      expect(session.scoredActions).deep.equals([ball])
      grow()
      // Nobody else saved: the read only reconciles the rosters.
      expect(await session.reload()).equals(true)
      expect(session.scoredActions).deep.equals([ball])
      expect(session.actions).has.length(2)
      expect(rosterActions(session)).equals(1)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
      // The read's roster is nobody's play: Undo takes back the Ball.
      expect(session.pending).equals(0)
      expect(session.undo().problems).deep.equals([])
      expect(session.scoredActions).deep.equals([])
      // Read again with the rosters as they are, nothing changes.
      await session.flush()
      expect(await session.reload()).equals(false)
    })

    it('answers its log without a roster only the read added at its end', async () => {
      const store = new FakeStore()
      const { session: writer } = await reconciling(store)
      writer.apply(ball)
      await writer.flush()
      const { session, grow } = await reconciling(store)
      grow()
      expect(await session.reload()).equals(true)
      expect(session.scoredActions).deep.equals([ball])
      // Scored on top of it, the read's roster is the game's.
      session.apply(strike)
      expect(session.scoredActions).deep.equals(session.actions)
      expect(rosterActions(session)).equals(1)
    })

    it('holds the read while a play is under way, and takes it up once it is over', async () => {
      const { session, grow } = await reconciling()
      const award: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
      expect(session.apply(award).problems).deep.equals([])
      await session.flush()
      expect(session.playUnderWay).equals(true)
      grow()
      // Put after the award, the read's roster would close it: the read
      // brings nothing else, and the roster waits for the award.
      expect(await session.reload()).equals(false)
      expect(session.holdsRead).equals(false)
      expect(session.playUnderWay).equals(true)
      expect(rosterActions(session)).equals(0)
      // The scorer's close brings it in, from the rosters the device holds.
      session.apply({ type: 'gameFlow', kind: 'closePlay' })
      expect(session.playUnderWay).equals(false)
      expect(rosterActions(session)).equals(1)
      await session.flush()
      // Read again, the game is the one this session holds: nothing new.
      expect(await session.reload()).equals(false)
      expect(session.scoredActions).deep.equals([
        award,
        { type: 'gameFlow', kind: 'closePlay' }
      ])
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('leaves a play a screen takes back into open, and reconciles the rosters again once it is over, offline too', async () => {
      const store = new FakeStore()
      const { session, grow } = await reconciling(store)
      const award: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
      const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
      session.apply(award)
      session.apply(close)
      await session.flush()
      grow()
      expect(await session.reload()).equals(true)
      expect(rosterActions(session)).equals(1)
      // Offline from here: every read fails.
      store.load = async () => {
        throw new Error('Temporary connection loss')
      }
      // The screen's Undo takes the close back: the award waits for it again,
      // and a roster put after it now would close it.
      expect(session.sync([award])).deep.equals([])
      expect(session.playUnderWay).equals(true)
      expect(rosterActions(session)).equals(0)
      // The close ends the play, and the rosters the device holds are
      // reconciled again with no read.
      expect(session.sync([award, close])).deep.equals([])
      expect(session.playUnderWay).equals(false)
      expect(rosterActions(session)).equals(1)
      expect(session.holdsRead).equals(false)
      expect(session.scoredActions).deep.equals([award, close])
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('reconciles a roster read it held mid-play once the play is over, offline too', async () => {
      const store = new FakeStore()
      const { session, grow } = await reconciling(store)
      const award: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
      session.apply(award)
      await session.flush()
      grow()
      expect(await session.reload()).equals(false)
      expect(rosterActions(session)).equals(0)
      // Offline before the close: no read can bring the roster.
      store.load = async () => {
        throw new Error('Temporary connection loss')
      }
      expect(
        session.sync([award, { type: 'gameFlow', kind: 'closePlay' }])
      ).deep.equals([])
      expect(session.playUnderWay).equals(false)
      expect(rosterActions(session)).equals(1)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('keeps rosters it holds for a play when it takes up another scorer’s play still under way', async () => {
      const store = new FakeStore()
      const { session, grow } = await reconciling(store)
      const award: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
      const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
      session.apply(award)
      session.apply(close)
      await session.flush()
      grow()
      expect(await session.reload()).equals(true)
      // The screen takes the close back: the rosters wait for the award.
      expect(session.sync([award])).deep.equals([])
      await session.flush()
      expect(rosterActions(session)).equals(0)
      // Another scorer replaces the award with a ball in play, its result
      // still to come: read in, the play is still under way, and the read
      // reconciled the rosters as it opened.
      const peer = await ScoringSession.open(
        store,
        'g1',
        context,
        new Clock().options
      )
      expect(peer.undo().problems).deep.equals([])
      peer.apply({ type: 'ballInPlay', contact: 'swing' })
      await peer.flush()
      expect(await session.reload()).equals(true)
      expect(session.playUnderWay).equals(true)
      // Once the play is over, the rosters stand, once.
      expect(
        session.sync([
          { type: 'ballInPlay', contact: 'swing' },
          { type: 'result', eventType: 'single' },
          close
        ])
      ).deep.equals([])
      expect(session.playUnderWay).equals(false)
      expect(rosterActions(session)).equals(1)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('opens over another scorer’s award without closing it, and reconciles once its scorer closes it, offline too', async () => {
      const store = new FakeStore()
      const award: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
      const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
      const { session: scorer } = await reconciling(store)
      scorer.apply(award)
      await scorer.flush()
      // A coach has added a bench player; another device opens the game.
      const { session: opened } = await reconciling(store, true)
      expect(opened.playUnderWay).equals(true)
      expect(opened.state.pending).not.equals(null)
      expect(rosterActions(opened)).equals(0)
      // Nothing of it is saved: the award stays pending for its scorer.
      await opened.flush()
      const server = await ScoringSession.open(
        store,
        'g1',
        context,
        new Clock().options
      )
      expect(server.playUnderWay).equals(true)
      expect(server.scoredActions).deep.equals([award])
      // Offline from here; the award's close brings the coach's player in.
      store.load = async () => {
        throw new Error('Temporary connection loss')
      }
      expect(opened.sync([award, close])).deep.equals([])
      expect(opened.playUnderWay).equals(false)
      expect(rosterActions(opened)).equals(1)
      expect(opened.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('leaves an award an Undo takes back open, and reconciles once it is closed again', async () => {
      const { session, grow } = await reconciling()
      const award: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
      const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
      session.apply(award)
      session.apply(close)
      await session.flush()
      grow()
      expect(await session.reload()).equals(true)
      expect(rosterActions(session)).equals(1)
      // A saved-history Undo takes the close back: the award waits for it.
      expect(session.undo().problems).deep.equals([])
      expect(session.playUnderWay).equals(true)
      expect(session.scoredActions).deep.equals([award])
      expect(rosterActions(session)).equals(0)
      session.apply(close)
      expect(session.playUnderWay).equals(false)
      expect(rosterActions(session)).equals(1)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('brings held rosters in with the action that ends the play, tells its listeners, and not with a refused one', async () => {
      const store = new FakeStore()
      const award: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
      const { session: scorer } = await reconciling(store)
      scorer.apply(award)
      await scorer.flush()
      const { session } = await reconciling(store, true)
      expect(session.playUnderWay).equals(true)
      // A refused action ends nothing and brings nothing in.
      expect(
        session.apply({
          type: 'baseRunning',
          kind: 'steal',
          runner: 9,
          to: 'home'
        }).problems
      ).not.deep.equals([])
      expect(rosterActions(session)).equals(0)
      let heard = 0
      session.subscribe(() => {
        heard++
      })
      const closed = session.apply({ type: 'gameFlow', kind: 'closePlay' })
      expect(closed.problems).deep.equals([])
      expect(rosterActions(session)).equals(1)
      expect(closed.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
      expect(closed.play).equals(session.state.liveData.plays.currentPlay)
      expect(heard).greaterThan(1)
    })

    it('keeps a ball in play its own through a roster change while its result is still to come, after leaving and offline', async () => {
      const store = new FakeStore()
      const inPlay: ScoringAction = { type: 'ballInPlay', contact: 'swing' }
      const { session: before } = await reconciling(store)
      before.apply(inPlay)
      await before.flush()
      // The scorer leaves with the result still to come; a coach adds a
      // player; the scorer comes back to the game.
      const { session } = await reconciling(store, true)
      expect(session.playUnderWay).equals(true)
      expect(session.scoredActions).deep.equals([inPlay])
      expect(rosterActions(session)).equals(0)
      // Offline from here: the result and the close bring the player in.
      store.load = async () => {
        throw new Error('Temporary connection loss')
      }
      expect(
        session.sync([
          inPlay,
          { type: 'result', eventType: 'single' },
          { type: 'gameFlow', kind: 'closePlay' }
        ])
      ).deep.equals([])
      expect(session.playUnderWay).equals(false)
      expect(session.scoredActions).deep.equals([
        inPlay,
        { type: 'result', eventType: 'single' },
        { type: 'gameFlow', kind: 'closePlay' }
      ])
      expect(rosterActions(session)).equals(1)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('keeps the read’s roster when a screen takes back its own play by sync', async () => {
      const { session, grow } = await reconciling()
      expect(session.apply(ball).problems).deep.equals([])
      await session.flush()
      grow()
      expect(await session.reload()).equals(true)
      // The screen's Undo hands back its log before the Ball, which ends
      // before the roster the read added after it.
      expect(session.sync([])).deep.equals([])
      expect(session.scoredActions).deep.equals([])
      expect(rosterActions(session)).equals(1)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('offers no Undo of a read’s roster stored under a pitch once the game is opened again', async () => {
      const store = new FakeStore()
      const { session: writer } = await reconciling(store, true)
      expect(writer.apply(ball).problems).deep.equals([])
      await writer.flush()
      const { session } = await reconciling(store, true)
      // The roster is the log's now, not this read's.
      expect(session.actions).has.length(2)
      expect(session.scoredActions).deep.equals(session.actions)
      expect(session.undo().problems).deep.equals([])
      expect(session.state.liveData.linescore.balls).equals(0)
      expect(
        session.undo().problems.map(problem => problem.message)
      ).deep.equals(['Nothing to undo'])
      expect(rosterActions(session)).equals(1)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    it('still counts a stored roster as the log’s once the game is opened again, and reads it the same twice', async () => {
      const store = new FakeStore()
      const { session: writer } = await reconciling(store, true)
      expect(writer.apply(ball).problems).deep.equals([])
      await writer.flush()
      expect(writer.undo().problems).deep.equals([])
      await writer.flush()
      const { session } = await reconciling(store, true)
      expect(rosterActions(session)).equals(1)
      expect(session.scoredActions).deep.equals(session.actions)
      await session.reload()
      expect(await session.reload()).equals(false)
      expect(session.scoredActions).deep.equals(session.actions)
      expect(session.scoredActions).has.length(1)
    })

    it('takes back the pitch under a read’s roster stored after it, once the game is opened again', async () => {
      const store = new FakeStore()
      const { session: writer, grow } = await reconciling(store)
      for (const action of [ball, ball])
        expect(writer.apply(action).problems).deep.equals([])
      await writer.flush()
      grow()
      expect(await writer.reload()).equals(true)
      expect(writer.undo().problems).deep.equals([])
      await writer.flush()
      const { session } = await reconciling(store, true)
      expect(session.actions).has.length(2)
      expect(session.actions[0]).deep.equals(ball)
      expect(session.actions[1]).deep.include({ kind: 'roster' })
      expect(session.undo().problems).deep.equals([])
      expect(session.state.liveData.linescore.balls).equals(0)
      expect(session.state.gameData.players[9001]?.fullName).equals(
        'Bench Player'
      )
    })

    for (const stored of [false, true])
      it(`gives the pitch that corrects an old one its time under a ${stored ? 'stored' : 'read’s'} roster, and the next its own`, async () => {
        const store = new FakeStore()
        let ms = Date.parse('2026-09-25T12:00:00Z')
        const now = (): Date => new Date(ms)
        const taken = now().toISOString()
        let { session, grow } = await reconciling(store, false, now)
        session.apply(ball)
        ms += 120_000
        if (stored) session.apply(ball)
        await session.flush()
        grow()
        expect(await session.reload()).equals(true)
        if (stored) {
          expect(session.undo().problems).deep.equals([])
          await session.flush()
          ;({ session } = await reconciling(store, true, now))
        }
        expect(session.actions).has.length(2)
        expect(session.actionStamps[0]).equals(taken)
        ms += 600_000
        expect(session.undo().problems).deep.equals([])
        expect(rosterActions(session)).equals(1)
        expect(session.apply(strike).problems).deep.equals([])
        expect(session.actionStamps.at(-1)).equals(taken)
        ms += 20_000
        expect(session.apply(strike).problems).deep.equals([])
        expect(session.actionStamps.slice(-2)).deep.equals([
          taken,
          now().toISOString()
        ])
      })
  })

  it('posts nothing when a player is renamed between its load and its save', async () => {
    const { session, store } = await open()
    for (const action of [strike, strike, strike])
      expect(session.apply(action).problems).deep.equals([])
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    session.apply(ball)
    await session.flush()
    const posts = store.posts.length
    const batter = store.plays.get(0)!.play.matchup!.batter!.id!
    // Every read names the batter anew, as the server does after a rename.
    const renamed = <T>(document: T): T => {
      const names = namesIn(document)
      return withNames(document, id =>
        id === batter ? 'Ichiro S' : names.get(id)
      )
    }
    for (const row of store.plays.values()) row.play = renamed(row.play)
    store.current = renamed(store.current)
    expect(await session.reload()).equals(true)
    expect(session.state.gameData.players[batter].fullName).equals('Ichiro S')
    await session.flush()
    expect(store.posts).has.length(posts)
    // The next pitch posts the at-bat it changes, and no play renamed.
    session.apply(ball)
    await session.flush()
    expect(store.posts).has.length(posts + 1)
    expect(store.posts.at(-1)!.plays).deep.equals([])
  })

  it('coalesces the real hit-by-pitch event and retains its tag on completion', async () => {
    const { session, store } = await open()
    expect(
      session.apply({ type: 'result', eventType: 'hit_by_pitch' }).problems
    ).deep.equals([])
    const pitch = session.eventTargets[0]
    expect(session.setEventTag(pitch.id, 'tough batter')).equals(true)
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    await session.flush()
    const play = store.plays.get(0)!.play
    expect(
      (play.playEvents as Array<{ details: { code: string } }>).at(-1)?.details
        .code
    ).equals('H')
    expect(historyTargets(play)).has.length(1)
    expect(historyTargets(play)[0].id).equals(pitch.id)
    expect(completedPlayTag(play)).equals('tough batter')
  })

  it('declines a remote read when local input claims the screen before adoption', async () => {
    const { session, store } = await open()
    const { session: peer } = await open(store)
    peer.apply(ball)
    await peer.flush()
    const load = store.load.bind(store)
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    store.load = async () => {
      const snapshot = await load()
      await held
      return snapshot
    }
    let allowed = true
    const reading = session.reload(() => allowed)
    allowed = false
    release()
    expect(await reading).equals(false)
    expect(session.actions).deep.equals([])
    allowed = true
    expect(await session.reload(() => allowed)).equals(true)
    expect(session.actions).deep.equals([ball])
  })

  it("takes up the server's word on what a swap does from every read, the plays unchanged or not", async () => {
    class SwapStore extends FakeStore {
      swap: StoredGame['swap'] = 'swap'
      async load(): Promise<StoredGame> {
        return { ...(await super.load()), swap: this.swap }
      }
    }
    const store = new SwapStore()
    const { session } = await open(store)
    expect(session.serverSwap).equals('swap')
    let told = 0
    session.subscribe(() => {
      told++
    })
    // Withdrawn meanwhile: nothing else about the game moved.
    store.swap = 'withdrawn'
    expect(await session.reload()).equals(false)
    expect(session.serverSwap).equals('withdrawn')
    expect(told).equals(1)
    expect(await session.reload()).equals(false)
    expect(told).equals(1)
    // And with plays somebody else saved.
    store.swap = 'reset'
    store.current = (
      await (async () => {
        const other = await open(new FakeStore())
        other.session.apply(ball)
        await other.session.flush()
        return other.store
      })()
    ).current
    expect(await session.reload()).equals(true)
    expect(session.serverSwap).equals('reset')
  })

  it('reads authoritative tags without replacing pending scoring or local annotations', async () => {
    const { session, store } = await open()
    session.apply(ball)
    await session.flush()
    const target = session.eventTargets[0]
    const version = session.tagSnapshotVersion
    session.setEventTag(target.id, 'local label')
    expect(session.tagSnapshotVersion).equals(version + 1)
    store.current = withTargetTags(
      store.current!,
      new Map([[target.id, 'peer label']])
    )
    session.apply(strike)
    const pending = session.pending
    expect(await session.readEventTag(target.id)).equals('peer label')
    expect(await session.readEventTag('missing_target')).equals(undefined)
    expect(session.eventTargets[0].tag).equals('local label')
    expect(session.pending).equals(pending)
    expect(session.actions).has.length(2)
    session.undo()
    expect(session.pending).equals(0)
    expect(await session.reload()).equals(true)
    expect(session.tagSnapshotVersion).equals(version + 2)
    expect(session.eventTargets[0].tag).equals('peer label')
    expect(await session.reload()).equals(false)
    expect(session.tagSnapshotVersion).equals(version + 2)
    session.apply({ type: 'result', eventType: 'hit_by_pitch' })
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    await session.flush()
    const completed = session.eventTargets.find(
      item => item.completed === true
    )!
    expect(await session.readEventTag(completed.id)).equals(null)
  })

  it('reads again when a save is accepted during a read served before it, never authoring that save twice', async () => {
    let now = Date.parse('2026-09-25T12:00:00Z')
    const clock = new Clock()
    clock.options.now = () => new Date(now)
    const store = new IdentityStore()
    const { session } = await open(store, clock)
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    for (let pitch = 0; pitch < 4; pitch++) {
      now += 365
      session.apply(ball)
      await session.flush()
    }
    const walk = store.mutation!
    expect(walk.revision).equals(0)
    // A read is served now, the walk not yet closed, and answers late.
    const answer = store.holdNextRead()
    const reloading = session.reload()
    await new Promise(resolve => setTimeout(resolve, 0))
    // The walk closes itself meanwhile: its close is saved and accepted.
    now += 1200
    session.apply(close)
    await session.flush()
    expect(store.mutation).deep.include({ id: walk.id, revision: 1 })
    const reads = store.reads
    answer()
    const changed = await reloading
    // The screen still shows the close, and leaves it as it is.
    now += 50
    expect(session.sync([ball, ball, ball, ball, close])).deep.equals([])
    await session.flush()
    expect(session.problem).equals(null)
    expect(session.readOnly).equals(false)
    expect(store.mutation).deep.include({ id: walk.id, revision: 1 })
    // Read once more, the session kept the close the server holds.
    expect(changed).equals(false)
    expect(store.reads - reads).equals(1)
    expect(session.actions).deep.equals([ball, ball, ball, ball, close])
  })

  for (const peer of [false, true])
    it(`refreshes a reload snapshot overtaken by a tag acknowledgment${peer ? ' and peer write' : ''}`, async () => {
      const { session, store } = await open()
      session.apply(ball)
      await session.flush()
      const target = session.eventTargets[0]
      const load = store.load.bind(store)
      let release!: () => void
      let started!: () => void
      let reads = 0
      const reading = new Promise<void>(resolve => {
        started = resolve
      })
      store.load = async () => {
        const result = await load()
        if (++reads === 1) {
          started()
          await new Promise<void>(resolve => {
            release = resolve
          })
        }
        return result
      }
      const reloading = session.reload()
      await reading
      store.current = withTargetTags(
        store.current!,
        new Map([[target.id, 'great pitch']])
      )
      expect(session.setEventTag(target.id, 'great pitch')).equals(true)
      if (peer)
        store.current = withTargetTags(
          store.current,
          new Map([[target.id, 'peer label']])
        )
      release()
      expect(await reloading).equals(peer)
      expect(reads).equals(2)
      expect(session.eventTargets[0].tag).equals(
        peer ? 'peer label' : 'great pitch'
      )
      expect(session.pending).equals(0)
      expect(session.actions).has.length(1)
      expect(session.undo().problems).deep.equals([])
      expect(session.actions).has.length(0)
    })

  it('does not acknowledge newer scoring when a tag save completes later', async () => {
    const { session, store } = await open()
    session.apply(ball)
    await session.flush()
    const target = session.eventTargets[0]
    session.apply(strike)
    expect(session.pending).greaterThan(0)
    session.setEventTag(target.id, 'great pitch')
    expect(session.pending).greaterThan(0)
    await session.flush()
    expect(store.current!.playEvents).has.length(2)
    expect(session.pending).equals(0)
  })
  for (const failure of [
    new HttpError('offline', 'Reply unavailable'),
    new TypeError('Invalid successful reply'),
    new HttpError('unavailable', 'Reply unavailable')
  ])
    it(`keeps an ambiguous scoring request unchanged when a tag acknowledgment arrives (${failure.name}: ${failure.message})`, async () => {
      const { session, store } = await open()
      session.apply(ball)
      await session.flush()
      const target = session.eventTargets[0]
      session.apply(strike)
      store.fail = failure
      await session.flush()
      const attempted = store.posts.at(-1)
      expect(session.setEventTag(target.id, 'great pitch')).equals(true)
      store.fail = null
      await session.flush()
      expect(store.posts).length(3)
      expect(store.posts.at(-1)).deep.equals(attempted)
      expect(session.actions).deep.equals([ball, strike])
      expect(session.eventTargets[0].tag).equals('great pitch')
      expect(session.pending).equals(0)
      expect(session.readOnly).equals(false)
      session.close()
    })

  it('resolves an ambiguous save before an Undo back to its acknowledged picture', async () => {
    const { session, store } = await open()
    session.apply(ball)
    await session.flush()
    store.fail = new HttpError('offline', 'Reply unavailable')
    session.apply(strike)
    await session.flush()
    const attempted = store.posts.at(-1)
    session.undo()
    expect(session.pending).greaterThan(0)
    expect(await session.reload()).equals(false)
    store.fail = null
    await session.flush()
    expect(store.posts).length(4)
    expect(store.posts[2]).deep.equals(attempted)
    expect(store.current?.count).deep.equals({ balls: 1, strikes: 0, outs: 0 })
    expect(session.actions).deep.equals([ball])
    expect(session.pending).equals(0)
    expect(session.offline).equals(false)
    session.close()
  })

  it('preserves event tags across scoring, reload and metadata-only reload without changing Undo', async () => {
    const { session, store, clock } = await open()
    session.apply(ball)
    session.apply(strike)
    await session.flush()
    const first = session.eventTargets[0]
    const second = session.eventTargets[1]
    expect(session.setEventTag(first.id, 'great pitch')).equals(true)
    expect(session.pending).equals(0)
    expect(session.setEventTag('missing_target', 'tag')).equals(false)
    session.apply(ball)
    expect(session.eventTargets[0].id).equals(first.id)
    expect(session.eventTargets[0].tag).equals('great pitch')
    await session.flush()
    const reopened = (await open(store, clock)).session
    expect(reopened.eventTargets[0]).deep.equals(session.eventTargets[0])
    store.current = withTargetTags(
      store.current!,
      new Map([[first.id, 'new label']])
    )
    expect(await reopened.reload()).equals(true)
    expect(reopened.eventTargets[0].tag).equals('new label')
    reopened.undo()
    reopened.undo()
    reopened.apply(strike)
    expect(reopened.eventTargets[1].id).not.equals(second.id)
    expect(reopened.eventTargets[0].tag).equals('new label')
    expect(reopened.actions).has.length(2)
  })

  it('opens an unscored game and posts nothing until something happens', async function () {
    const { session, store } = await open()
    expect(session.pending).equals(0)
    await session.flush()
    expect(store.posts).deep.equals([])
    expect(session.state.liveData.linescore.offense.batter!.id).equals(1)
  })

  it('plays the game to the fence its context gives, and stores distances on it', async function () {
    const hit: ScoringAction[] = [
      {
        type: 'ballInPlay',
        contact: 'swing',
        location: { x: 0, z: -118 },
        fielder: F.CF
      },
      { type: 'result', eventType: 'double' },
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    const distanceOn = async (
      fenceDistanceFt: number | undefined
    ): Promise<unknown> => {
      const store = new FakeStore()
      const session = await ScoringSession.open(
        store,
        'g1',
        { ...context, fenceDistanceFt },
        new Clock().options
      )
      expect(session.state.gameData.venue?.fieldInfo).deep.equals({
        leftLine: fenceDistanceFt ?? 200,
        center: fenceDistanceFt ?? 200,
        rightLine: fenceDistanceFt ?? 200
      })
      for (const action of hit)
        expect(session.apply(action).problems).deep.equals([])
      await session.flush()
      // Each post says the fence its plays were sized by.
      expect(store.posts).not.have.length(0)
      for (const post of store.posts)
        expect(post.fenceDistanceFt).equals(fenceDistanceFt ?? 200)
      // Read back, the game keeps its fence.
      const again = await ScoringSession.open(store, 'g1', {
        ...context,
        fenceDistanceFt
      })
      expect(again.state.gameData.venue?.fieldInfo.center).equals(
        fenceDistanceFt ?? 200
      )
      const events = store.plays.get(0)!.play.playEvents as Array<{
        hitData?: { totalDistance?: number }
      }>
      return events.find(event => event.hitData != null)?.hitData?.totalDistance
    }
    expect(await distanceOn(undefined)).equals(200)
    expect(await distanceOn(310)).equals(310)
  })

  it('reads a game kept before fences had sizes', function () {
    const older = game() as { gameData: { venue?: unknown } }
    delete older.gameData.venue
    expect(asGameState(older).gameData).not.have.property('venue')
    expect(asGameState(game()).gameData.venue?.fieldInfo.center).equals(200)
  })

  it('posts the default fence for a game kept before fences had sizes', async function () {
    const { session, store } = await open()
    // As a game read back from a copy saved without one would be.
    const kept = session as unknown as { game: GameState; base: GameState }
    for (const state of [kept.game, kept.base]) delete state.gameData.venue
    expect(session.apply(ball).problems).deep.equals([])
    await session.flush()
    expect(session.state.gameData).not.have.property('venue')
    expect(store.posts).not.have.length(0)
    for (const post of store.posts) expect(post.fenceDistanceFt).equals(200)
  })

  it('posts a lineup set before the first pitch as the current play', async function () {
    const { session, store } = await open()
    session.apply({
      type: 'lineup',
      kind: 'battingOrder',
      side: 'away',
      order: [2, 1, 3, 4, 5, 6, 7, 8, 9]
    })
    expect(session.pending).equals(1)
    await session.flush()
    expect(store.posts).length(1)
    expect(store.posts[0].plays).deep.equals([])
    expect(store.posts[0].remove).deep.equals([])
    const record = storedRecordOf(store.current)!
    expect(record.actions).length(1)
    expect(store.current!.about).deep.include({
      atBatIndex: 0,
      isComplete: false
    })
    expect(session.pending).equals(0)
  })

  it('re-posts the current play on a pitch, and posts the play that ends with the next batter', async function () {
    const { session, store } = await open()
    session.apply(ball)
    await session.flush()
    session.apply({ type: 'result', eventType: 'single' })
    session.apply(ball)
    await session.flush()
    expect(store.posts).length(2)
    const second = store.posts[1]
    expect(second.plays.map(play => play.about.atBatIndex)).deep.equals([0])
    expect(second.plays[0].result.eventType).equals('single')
    expect(second.plays[0].about).deep.include({
      startTime: '2026-09-25T12:00:00.000Z',
      endTime: '2026-09-25T12:00:00.000Z'
    })
    expect(second.currentPlay!.about.atBatIndex).equals(1)
    expect(storedRecordOf(store.plays.get(0)!.play)!.actions).deep.equals([
      ball,
      { type: 'result', eventType: 'single' }
    ])
  })

  it('saves by itself once an action lands', async function () {
    const { session, store, clock } = await open()
    let heard = 0
    const stop = session.subscribe(() => heard++)
    session.apply(ball)
    expect(heard).equals(1)
    expect(clock.waiting).length(1)
    await clock.tick()
    expect(store.posts).length(1)
    // Told of the acknowledgment, and again once the save has stopped.
    expect(heard).equals(3)
    stop()
    session.apply(ball)
    expect(heard).equals(3)
  })

  it('folds two changes made during one post into one follow-up post', async function () {
    const { session, store } = await open()
    let release = (): void => undefined
    store.gate = new Promise(resolve => {
      release = resolve
    })
    session.apply(ball)
    const first = session.flush()
    session.apply(ball)
    session.apply(strike)
    const second = session.flush()
    release()
    store.gate = null
    await first
    await second
    expect(store.posts).length(2)
    const followUp = store.posts[1].currentPlay as unknown as {
      playEvents: unknown[]
    }
    expect(followUp.playEvents).length(3)
  })

  it('tells its listeners once more when a save stops, and is idle then', async function () {
    const { session, store } = await open()
    const heard: Array<{ saving: boolean; pending: number }> = []
    session.subscribe(() => {
      heard.push({ saving: session.saving, pending: session.pending })
    })
    session.apply(ball)
    heard.length = 0
    expect(session.saving).equals(false)
    const saved = session.flush()
    expect(session.saving).equals(true)
    await saved
    // The save's own notice comes while it still runs; the last is idle.
    expect(heard).deep.equals([
      { saving: true, pending: 0 },
      { saving: false, pending: 0 }
    ])
    expect(store.posts).length(1)
    // Another scorer's post lands just after this one. A reload asked for in
    // the save's own notice declines; in the last it takes that post up.
    const other = await open(store)
    const save = store.save.bind(store)
    let landed = false
    store.save = async (gameId, change) => {
      const answer = await save(gameId, change)
      if (!landed) {
        landed = true
        other.session.apply(strike)
        await other.session.flush()
      }
      return answer
    }
    const reloads: Array<Promise<boolean>> = []
    session.subscribe(() => {
      reloads.push(session.reload())
    })
    session.apply(ball)
    reloads.length = 0
    await session.flush()
    // The reload that took it up tells too, and finds nothing more.
    expect(await Promise.all(reloads)).deep.equals([false, true, false])
    expect(session.actions).deep.equals([ball, strike])
  })

  it('takes a log read back with its keys in another order as the same, keeping its plays and their tag ids', async function () {
    const { session, store } = await open()
    const roster: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(game())
    }
    const actions = [roster, strike, strike, strike, ball]
    for (const action of actions) session.apply(action)
    await session.flush()
    const targets = session.eventTargets.map(target => target.id)
    const posts = store.posts.length
    // The same actions with every object's keys reversed, as a copy read
    // back from the server can list them.
    const reversed = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reversed)
        : value != null && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([key, item]) => [key, reversed(item)])
            )
          : value
    const readBack = actions.map(reversed) as ScoringAction[]
    expect(JSON.stringify(readBack)).not.equals(JSON.stringify(actions))
    expect(session.sync(readBack)).deep.equals([])
    expect(session.pending).equals(0)
    expect(session.eventTargets.map(target => target.id)).deep.equals(targets)
    // Taken as the screen's own objects, they compare at once next time.
    expect(
      session.actions.every((action, index) => action === readBack[index])
    ).equals(true)
    session.apply(ball)
    await session.flush()
    expect(
      session.eventTargets.map(target => target.id).slice(0, targets.length)
    ).deep.equals(targets)
    expect(store.posts.length).equals(posts + 1)
  })

  it('keeps the changes while offline, says so, and saves them once the signal is back', async function () {
    const { session, store, clock } = await open()
    store.fail = new HttpError('offline', 'The request never left the device')
    session.apply(ball)
    await session.flush()
    expect(session.offline).equals(true)
    expect(session.pending).equals(1)
    expect(session.problem).equals(null)
    session.apply(strike)
    expect(session.pending).equals(1)
    store.fail = null
    const retry =
      clock.waiting.find(entry => entry.ms === 0) ?? clock.waiting[0]
    expect(retry).not.equals(undefined)
    await clock.tick()
    expect(session.offline).equals(false)
    expect(session.pending).equals(0)
    const last = store.current as unknown as { playEvents: unknown[] }
    expect(last.playEvents).length(2)
  })

  it('stops retrying a consistently malformed save reply after three attempts', async () => {
    const { session, store, clock } = await open()
    store.fail = new TypeError('Invalid successful reply')
    session.apply(ball)
    await session.flush()
    await clock.tick()
    await clock.tick()
    expect(store.posts).length(3)
    expect(
      store.posts.every(
        post => JSON.stringify(post) === JSON.stringify(store.posts[0])
      )
    ).equals(true)
    expect(clock.waiting).deep.equals([])
    expect(session.pending).greaterThan(0)
    session.close()
  })

  it('gives unknown replies their own retry budget after network failures and new input', async () => {
    const { session, store, clock } = await open()
    session.apply(ball)
    store.fail = new HttpError('offline', 'Offline')
    await session.flush()
    for (let i = 0; i < 4; i++) await clock.tick()
    store.fail = new TypeError('Invalid reply')
    await clock.tick()
    expect(clock.waiting).length(1)
    await clock.tick()
    store.fail = new HttpError('unavailable', 'Try again')
    await clock.tick()
    store.fail = new TypeError('Invalid reply')
    await clock.tick()
    await clock.tick()
    expect(clock.waiting).length(1)
    await clock.tick()
    expect(clock.waiting).length(0)
    session.apply(strike)
    await session.flush()
    expect(clock.waiting).length(1)
    store.fail = null
    await clock.tick()
    expect(session.pending).equals(0)
    expect(session.actions).deep.equals([ball, strike])
    session.close()
  })

  it('blocks a local rebase failure instead of resending an accepted post', async () => {
    const clock = new Clock()
    let reads = 0
    let posts = 0
    const session = await ScoringSession.open(
      {
        load: async () => {
          if (++reads > 1) throw new TypeError('Invalid local rebase')
          return { plays: [], currentPlay: null }
        },
        save: async () => {
          posts++
          return { plays: [], currentPlay: null, superseded: true }
        }
      },
      'g1',
      context,
      clock.options
    )
    session.apply(ball)
    await session.flush()
    expect(posts).equals(1)
    expect(clock.waiting).deep.equals([])
    expect(session.problem).equals('Invalid local rebase')
    session.close()
  })

  for (const answer of ['stale', 'superseded'] as const)
    it(`reads nothing to rebase once closed, and counts what it held as lost to the swap (${answer}, 9.harness-review.1)`, async () => {
      const clock = new Clock()
      let reads = 0
      let release!: () => void
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      const session = await ScoringSession.open(
        {
          load: async () => {
            // The rebase's read, on a stalled link, never settles.
            if (++reads > 1) return await new Promise<never>(() => undefined)
            return { plays: [], currentPlay: null }
          },
          save: async () => {
            await held
            if (answer === 'stale')
              throw new HttpError('conflict', 'The lineups changed', {
                stale: true
              })
            return { plays: [], currentPlay: null, superseded: true }
          }
        },
        'g1',
        context,
        clock.options
      )
      session.apply(ball)
      const saving = session.flush()
      expect(session.saving).equals(true)
      // Another device swapped the game: the screen closes the session.
      session.close()
      release()
      await saving
      expect(reads).equals(1)
      expect(session.saving).equals(false)
      expect(session.lostToSwap).greaterThan(0)
      expect(session.pending).equals(0)
      expect(clock.waiting).deep.equals([])
    })

  it('backs off a retry after a server error', async function () {
    const { session, store, clock } = await open()
    store.fail = new HttpError('internal', 'Something broke')
    session.apply(ball)
    await session.flush()
    expect(session.problem).equals('Something broke')
    expect(session.saveFailure).equals('Something broke')
    expect(session.offline).equals(false)
    expect(clock.waiting.map(entry => entry.ms)).deep.equals([1000])
    await clock.tick()
    expect(clock.waiting.map(entry => entry.ms)).deep.equals([2000])
    // Saved at last, it no longer says the save failed.
    store.fail = null
    await session.flush()
    expect(session.saveFailure).equals(null)
  })

  for (const peerAdvances of [false, true])
    it(`recognizes its accepted lost acknowledgment without replacing a later peer (peer ${peerAdvances})`, async () => {
      const memory = new FakeStore()
      let accepted: StoredGame = { plays: [], currentPlay: null }
      let loseReply = true
      const store: EventStore = {
        load: async () => accepted,
        save: async (id, change) => {
          if (
            JSON.stringify(change.scoringBase ?? null) !==
            JSON.stringify(accepted.scoringMutation ?? null)
          )
            return { ...accepted, superseded: true }
          accepted = {
            ...(await memory.save(id, change)),
            scoringMutation: change.scoringMutation
          }
          if (loseReply) {
            loseReply = false
            throw new HttpError('offline', 'Accepted reply was lost')
          }
          return accepted
        }
      }
      const clock = new Clock()
      const ours = await ScoringSession.open(
        store,
        'g1',
        context,
        clock.options
      )
      ours.apply(ball)
      await ours.flush()
      expect(ours.offline).equals(true)
      if (peerAdvances) {
        const peer = await ScoringSession.open(
          store,
          'g1',
          context,
          clock.options
        )
        peer.apply({ type: 'pitch', call: 'S' })
        await peer.flush()
        peer.close()
      }
      ours.apply(strike)
      await ours.flush()
      expect(ours.actions).deep.equals([
        ball,
        peerAdvances ? { type: 'pitch', call: 'S' } : strike
      ])
      expect(ours.pending).equals(0)
      expect(ours.problem).equals(null)
      ours.close()
    })

  for (const failure of ['read', 'post'] as const)
    it(`recovers a superseded score after an offline ${failure} through its scheduled retry`, async function () {
      const peerClock = new Clock()
      peerClock.options.now = () => new Date(2000)
      const peer = await open(new FakeStore(), peerClock)
      peer.session.apply(strike)
      await peer.session.flush()
      const winner: StoredGame = {
        ...(await peer.store.load()),
        scoringMutation: peer.store.posts.at(-1)!.scoringMutation
      }
      let reads = 0
      const posts: SaveChange[] = []
      const clock = new Clock()
      clock.options.now = () => new Date(1000)
      const session = await ScoringSession.open(
        {
          load: async () => {
            reads++
            if (reads === 1) return { plays: [], currentPlay: null }
            if (failure === 'read' && reads === 2)
              throw new HttpError('offline', 'Winner read interrupted')
            return winner
          },
          save: async (_id, change) => {
            posts.push(change)
            if (failure === 'post' && posts.length === 1)
              throw new HttpError('offline', 'Score post interrupted')
            return { ...winner, superseded: true }
          }
        },
        'g1',
        context,
        clock.options
      )
      session.apply(ball)
      await session.flush()
      expect(session.pending).equals(1)
      expect(session.offline).equals(true)
      expect(session.problem).equals(null)
      expect(clock.waiting.map(entry => entry.ms)).deep.equals([1000])
      await clock.tick()
      expect(session.actions).deep.equals([strike])
      expect(session.pending).equals(0)
      expect(session.offline).equals(false)
      expect(session.problem).equals(null)
      expect(clock.waiting).deep.equals([])
      expect(posts).length(2)
      expect(posts[1].scoringMutation).deep.equals(posts[0].scoringMutation)
    })

  for (const code of ['conflict', 'forbidden'] as const)
    it(`goes read-only on ${code} and stops posting`, async function () {
      const { session, store } = await open()
      store.fail = new HttpError(code, `Refused: ${code}`)
      session.apply(ball)
      await session.flush()
      expect(session.readOnly).equals(true)
      expect(session.problem).equals(`Refused: ${code}`)
      const refused = session.apply(ball)
      expect(refused.problems[0].message).equals(`Refused: ${code}`)
      expect(session.undo().problems[0].message).equals(`Refused: ${code}`)
      store.fail = null
      await session.flush()
      expect(store.posts).length(1)
    })

  it('keeps the changes of a signed-out scorer and saves them once signed in again', async function () {
    const { session, store, clock } = await open()
    session.apply(ball)
    await session.flush()
    store.fail = new HttpError('unauthorized', 'Sign in to continue')
    session.apply(strike)
    session.apply(strike)
    await session.flush()
    expect(session.readOnly).equals(false)
    expect(session.problem).equals('Sign in to continue')
    expect(session.actions).deep.equals([ball, strike, strike])
    expect(session.pending).equals(1)
    expect(clock.waiting.map(entry => entry.ms)).deep.equals([1000])
    store.fail = null
    await clock.tick()
    expect(session.problem).equals(null)
    expect(session.pending).equals(0)
    expect(store.current?.playEvents).length(3)
  })

  it('picks a game left with a ball in play up at the pitch before it, saving nothing', async function () {
    const { session, store } = await open()
    session.apply(ball)
    session.apply({ type: 'ballInPlay', contact: 'swing' })
    session.apply({ type: 'ballInPlay', contact: 'swing', fielder: F.SS })
    await session.flush()
    const posts = store.posts.length
    const resumed = session.resumable()
    expect(resumed.actions).deep.equals([ball])
    expect(resumed.state.liveData.plays.currentPlay?.playEvents).length(1)
    expect(session.actions).length(3)
    expect(session.pending).equals(0)
    await session.flush()
    expect(store.posts).length(posts)
    session.apply({ type: 'result', eventType: 'single' })
    expect(session.resumable().actions).deep.equals(session.actions)
    expect(session.resumable().state).equals(session.state)
  })

  it('goes back to the game the server acknowledged when a save is refused', async function () {
    const { session, store } = await open()
    session.apply(ball)
    await session.flush()
    session.apply(strike)
    session.apply(strike)
    store.fail = new HttpError('forbidden', 'Not yours')
    await session.flush()
    expect(session.readOnly).equals(true)
    expect(session.actions).deep.equals([ball])
    expect(session.state.liveData.plays.currentPlay?.count).includes({
      balls: 1,
      strikes: 0
    })
    expect(session.pending).equals(0)
  })

  it('keeps its whole log beside each save, with when each action was taken', async function () {
    const { session, store } = await open()
    session.apply(ball)
    await session.flush()
    session.apply(strike, { time: '2026-11-09T18:00:00.000Z' })
    await session.flush()
    expect(store.posts.map(post => post.log?.actions)).deep.equals([
      [ball],
      [ball, strike]
    ])
    const times = store.posts[1].log!.times
    expect(times).length(2)
    expect(times[1]).equals('2026-11-09T18:00:00.000Z')
    expect(
      times.every(time => time === null || typeof time === 'string')
    ).equals(true)
  })

  it('answers the whole game it folds, with every stored index the log no longer makes', async function () {
    const { session, store } = await open()
    for (const action of [ball, ball, ball, ball, strike]) session.apply(action)
    await session.flush()
    const whole = session.wholeChange()
    expect(whole.plays.map(play => play.about.atBatIndex)).deep.equals([0])
    expect(whole.currentPlay?.about.atBatIndex).equals(1)
    expect(whole.remove).deep.equals([])
    expect(whole.names).not.equals(undefined)
    // Undone back into the walk, its play is the at-bat in progress again,
    // and keeps its stored row, as a save leaves it.
    session.undo()
    session.undo()
    expect(session.wholeChange().plays).deep.equals([])
    expect(session.wholeChange().remove).deep.equals([])
    expect(session.wholeChange().currentPlay?.about.atBatIndex).equals(0)
    expect(
      store.posts.at(-1)?.plays.map(play => play.about.atBatIndex)
    ).deep.equals([0])
  })

  it('keeps what is not saved, and sends nothing more, once refused as too old', async function () {
    const { session, store, clock } = await open()
    session.apply(ball)
    await session.flush()
    store.fail = updateRequired('Update TeamStation to keep scoring games.')
    session.apply(strike)
    session.apply(strike)
    await session.flush()
    expect(session.readOnly).equals(false)
    expect(session.problem).equals('Update TeamStation to keep scoring games.')
    expect(session.actions).deep.equals([ball, strike, strike])
    expect(session.pending).equals(1)
    expect(clock.waiting).deep.equals([])
    const posts = store.posts.length
    session.apply(ball)
    await session.flush()
    expect(session.actions).deep.equals([ball, strike, strike, ball])
    expect(store.posts).length(posts)
  })

  it('goes back to the game it opened on when its first save is refused', async function () {
    const store = new FakeStore()
    const first = (await open(store)).session
    first.apply(ball)
    await first.flush()
    const { session } = await open(store)
    session.apply(strike)
    store.fail = new HttpError('forbidden', 'Not yours')
    await session.flush()
    expect(session.actions).deep.equals([ball])
    expect(session.state.liveData.plays.currentPlay?.count).includes({
      balls: 1,
      strikes: 0
    })
  })

  it('reports a bad request once and waits for the next change', async function () {
    const { session, store, clock } = await open()
    store.fail = new HttpError('badRequest', 'play 0: bad')
    session.apply(ball)
    await session.flush()
    expect(session.problem).equals('play 0: bad')
    expect(session.readOnly).equals(false)
    expect(clock.waiting).deep.equals([])
    await session.flush()
    expect(store.posts).length(1)
    store.fail = null
    session.apply(ball)
    await session.flush()
    expect(store.posts).length(2)
    expect(session.problem).equals(null)
  })

  it('opens a game with plays and an at-bat in progress where it was left', async function () {
    const { session, store } = await open()
    session.apply({ type: 'lineup', kind: 'batterSide', batSide: 'L' })
    session.apply({ type: 'result', eventType: 'double' })
    session.apply(ball)
    session.apply(strike)
    await session.flush()
    const again = await open(store)
    expect(again.session.state).deep.equals(session.state)
    expect(again.session.actions).deep.equals(session.actions)
    expect(again.session.pending).equals(0)
    expect(again.session.state.liveData.linescore.balls).equals(1)
  })

  it('opens a game stored before the runners were Gumbo without posting it again, and undoes', async function () {
    const { session, store } = await open()
    session.apply({ type: 'result', eventType: 'single' })
    session.apply(strike)
    await session.flush()
    // The play as it was stored before: numeric bases, the engine's labels.
    const old = store.plays.get(0)!.play as unknown as {
      runners: Array<{ movement: unknown; details: unknown }>
    }
    old.runners = [
      {
        movement: { originBase: 0, start: 0, end: 1, isOut: false },
        details: { runner: { fullName: 'Player 1' }, movementReason: 'Single' }
      }
    ]
    const again = await open(store)
    expect(again.session.pending).equals(0)
    await again.session.flush()
    expect(store.posts).length(1)
    // Undoing the strike reopens the single, stored in Gumbo's shape.
    again.session.undo()
    await again.session.flush()
    const current = store.current as unknown as {
      about: { atBatIndex: number }
      runners: Array<{ movement: { start: unknown; end: unknown } }>
    }
    expect(current.about.atBatIndex).equals(0)
    expect(current.runners.map(r => r.movement)).deep.equals([
      {
        originBase: null,
        start: null,
        end: '1B',
        outBase: null,
        isOut: false,
        outNumber: null
      }
    ])
  })

  it('undoes the action that ended a play and keeps its row until it ends again', async function () {
    const { session, store } = await open()
    session.apply(ball)
    session.apply({ type: 'result', eventType: 'single' })
    session.apply(strike)
    await session.flush()
    const id = store.idOf(0)!
    // The strike closed the single before it was thrown, so undoing it opens
    // play 0 again: its row stays.
    session.undo()
    await session.flush()
    expect(store.posts.at(-1)!.remove).deep.equals([])
    expect(store.current!.about.atBatIndex).equals(0)
    session.undo()
    await session.flush()
    expect(store.posts.at(-1)!.remove).deep.equals([])
    expect(store.idOf(0)).equals(id)
    expect(store.current!.about.atBatIndex).equals(0)
    // Scored again, it keeps its row.
    session.apply({ type: 'result', eventType: 'double' })
    session.apply(ball)
    await session.flush()
    expect(store.idOf(0)).equals(id)
    expect(store.plays.get(0)!.play.result.eventType).equals('double')
  })

  it('removes a reopened play once its first action is undone too', async function () {
    const { session, store } = await open()
    session.apply(ball)
    session.apply({ type: 'result', eventType: 'single' })
    session.apply(strike)
    await session.flush()
    session.undo()
    session.undo()
    session.undo()
    await session.flush()
    expect(store.posts.at(-1)!.remove).deep.equals([0])
    expect(store.plays.size).equals(0)
    expect(session.state.liveData.plays.currentPlay!.playEvents).length(0)
    expect(session.undo().problems[0].message).equals('Nothing to undo')
  })

  it('removes a reopened play undone back to the close of the play before it', async function () {
    const { session, store } = await open()
    session.apply({ type: 'result', eventType: 'single' })
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    await session.flush()
    const before = await store.load()
    session.apply({ type: 'batteryEvent', kind: 'balk' })
    session.apply({ type: 'result', eventType: 'intent_walk' })
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    await session.flush()
    expect([...store.plays.keys()]).deep.equals([0, 1])
    // Undone, the walk's play is open again with the balk, and keeps its row.
    session.undo()
    session.undo()
    await session.flush()
    expect([...store.plays.keys()]).deep.equals([0, 1])
    // With the balk undone too it holds only the close of the single.
    session.undo()
    await session.flush()
    expect(store.posts.at(-1)!.remove).deep.equals([1])
    const now = await store.load()
    expect(now.plays).deep.equals(before.plays)
    // Only the times the at-bat was open differ.
    expect(comparablePlay(now.currentPlay)).deep.equals(
      comparablePlay(before.currentPlay)
    )
  })

  it('counts an at-bat open from its first action, not from the close before it', async function () {
    const { session } = await open()
    expect(session.atBatOpen).equals(false)
    session.apply({ type: 'result', eventType: 'single' })
    expect(session.atBatOpen).equals(true)
    session.apply({ type: 'gameFlow', kind: 'closePlay' })
    expect(session.atBatOpen).equals(false)
    session.apply(ball)
    expect(session.atBatOpen).equals(true)
    session.undo()
    expect(session.atBatOpen).equals(false)
    expect(
      session.apply({ type: 'gameFlow', kind: 'endGame' }).problems
    ).deep.equals([])
    expect(session.atBatOpen).equals(false)
  })
  it('reads another scorer’s saved changes again, but never over its own unsaved ones', async function () {
    const store = new FakeStore()
    const mine = (await open(store)).session
    const theirs = (await open(store)).session
    expect(await mine.reload()).equals(false)
    theirs.apply(ball)
    theirs.apply(ball)
    await theirs.flush()
    expect(await mine.reload()).equals(true)
    expect(mine.actions).deep.equals([ball, ball])
    expect(mine.state.liveData.plays.currentPlay?.count.balls).equals(2)
    expect(mine.pending).equals(0)
    store.gate = new Promise(() => undefined)
    mine.apply(strike)
    theirs.apply(ball)
    expect(await mine.reload()).equals(false)
    expect(mine.actions).deep.equals([ball, ball, strike])
  })

  it('goes read-only when another scorer’s saved plays cannot be read back', async function () {
    const store = new FakeStore()
    const mine = (await open(store)).session
    const theirs = (await open(store)).session
    for (const action of [strike, strike, strike, ball]) theirs.apply(action)
    await theirs.flush()
    const first = store.plays.get(0)!.play as unknown as {
      teamStation: { actions: unknown[] }
    }
    first.teamStation.actions.unshift({
      type: 'fieldingPlay',
      fielders: [F.SS],
      error: F.SS
    })
    const stored = JSON.stringify(await store.load())
    const posts = store.posts.length
    expect(await mine.reload()).equals(true)
    expect(mine.readOnly).equals(true)
    expect(mine.problem).match(/^Some saved plays could not be read back: /)
    expect(mine.pending).equals(0)
    expect(mine.removals).deep.equals([])
    expect(mine.apply(ball).problems).deep.equals([
      { code: 'notNow', message: mine.problem }
    ])
    await mine.flush()
    expect(store.posts.length).equals(posts)
    expect(JSON.stringify(await store.load())).equals(stored)
  })

  it('ends the game at 9999 and takes it back on undo', async function () {
    const { session, store } = await open()
    session.apply({ type: 'result', eventType: 'home_run' })
    session.apply({ type: 'gameFlow', kind: 'endGame' })
    await session.flush()
    const final = store.plays.get(9999)!.play
    expect(final.result).includes({ eventType: 'final_score', awayScore: 1 })
    expect(store.current).equals(null)
    session.undo()
    await session.flush()
    expect(store.posts.at(-1)!.remove).deep.equals([9999])
    expect(store.plays.has(9999)).equals(false)
    expect(store.current).not.equals(null)
  })

  const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
  const out = [strike, strike, strike, close]
  const applyAll = (
    session: ScoringSession,
    actions: ScoringAction[]
  ): void => {
    for (const action of actions)
      expect(session.apply(action).problems, action.type).deep.equals([])
  }
  describe('ending the game', function () {
    const end: ScoringAction = { type: 'gameFlow', kind: 'endGame' }
    const half: ScoringAction = {
      type: 'gameFlow',
      kind: 'endHalf',
      keepAtBat: true
    }
    const batted: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: F.SS
    }

    async function endAndReopen(
      session: ScoringSession,
      store: FakeStore
    ): Promise<void> {
      const actions = [...session.actions]
      const live = copyState(session.state)
      applyAll(session, [end])
      expect(session.state.final).equals(true)
      expect(session.apply(end).problems[0].code).equals('gameOver')
      await session.flush()
      expect(store.current).equals(null)
      const { session: again } = await open(store)
      expect(again.state.final).equals(true)
      expect(again.state.liveData.linescore).deep.equals(
        session.state.liveData.linescore
      )
      expect(again.actions).deep.equals([...actions, end])
      expect(again.state.liveData.plays.allPlays).deep.equals(
        session.state.liveData.plays.allPlays
      )
      expect(again.undo().problems).deep.equals([])
      expect(again.state.final).equals(false)
      expect(again.actions).deep.equals(actions)
      expect(copyState(again.state)).deep.equals(live)
    }

    it('ends the game after the third out, a roster save, and the next half', async function () {
      const { session, store } = await open()
      applyAll(session, [half, ...out, ...out])
      expect(session.state.liveData.linescore.outs).equals(2)
      applyAll(session, [strike, strike, strike])
      const roster: ScoringAction = {
        type: 'lineup',
        kind: 'roster',
        setup: setupOf(session.state),
        keepSlot: true
      }
      applyAll(session, [close, roster, half])
      expect(recordOf(session.picture().current, TEAMS)!.actions).deep.equals([
        close,
        roster,
        half
      ])
      expect(session.atBatOpen).equals(true)
      const current = session.state.liveData.plays.currentPlay!
      expect(current.about).includes({ inning: 2, halfInning: 'bottom' })
      expect(current.runners).deep.equals([])
      expect(current.playEvents).deep.equals([])
      expect(baseIds(session.state)).deep.equals([null, null, null])
      const score = session.state.liveData.linescore.teams
      expect([score.away.runs, score.home.runs]).deep.equals([0, 0])
      await session.flush()
      const completed = [...store.plays.values()]
      expect(completed).length(3)
      await endAndReopen(session, store)
      expect([...store.plays.keys()]).deep.equals([0, 1, 2, 9999])
      expect([...store.plays.values()].slice(0, 3)).deep.equals(completed)
      expect(store.plays.get(9999)!.play.result).includes({
        awayScore: 0,
        homeScore: 0
      })
    })

    it('omits an unresolved batted ball and restores the pitches of both pitchers on Undo', async function () {
      const { session, store } = await open()
      applyAll(session, [...out, ball])
      const setup = setupOf(session.state)
      const defense = setup.sides.home.defense
      ;[defense.P, defense.SS] = [defense.SS, defense.P]
      applyAll(session, [{ type: 'lineup', kind: 'roster', setup }, batted])
      await endAndReopen(session, store)
      expect([...store.plays.keys()]).deep.equals([0, 9999])
      const pitches = session.state.liveData.boxscore.teams.home.pitchCounts
      expect(pitches[F.P]).equals(3)
      expect(pitches[F.SS] ?? 0).equals(0)
    })

    for (const kind of ['steal', 'caught_stealing'] as const) {
      it(`restores the walked runner to first after omitting ${kind === 'steal' ? 'a steal' : 'a caught stealing'}`, async function () {
        const { session, store } = await open()
        applyAll(session, [ball, ball, ball, ball, close])
        const before = copyState(session.state.liveData.linescore.offense)
        applyAll(session, [
          {
            type: 'baseRunning',
            kind,
            runner: 1,
            to: '2B',
            fielders: [F.C, F.SS]
          },
          batted
        ])
        await endAndReopen(session, store)
        expect(session.state.liveData.linescore.offense).deep.equals(before)
        expect(session.state.liveData.linescore.outs).equals(0)
        expect([...store.plays.keys()]).deep.equals([0, 9999])
      })
    }

    it('restores the placed runner’s charge when his putout is omitted after a pitching change', async function () {
      const { session, store } = await open()
      applyAll(session, [
        { type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' },
        ball,
        ball,
        ball,
        ball,
        close
      ])
      const offense = copyState(session.state.liveData.linescore.offense)
      expect(offense.reachedOnError?.second).equals(true)
      const setup = setupOf(session.state)
      const defense = setup.sides.home.defense
      ;[defense.P, defense.SS] = [defense.SS, defense.P]
      applyAll(session, [{ type: 'lineup', kind: 'roster', setup }])
      const errorless = copyState(
        session.state.liveData.linescore.errorlessOuts
      )
      applyAll(session, [
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: 9,
          to: '3B',
          fielders: [F.C, F.SS]
        },
        batted
      ])
      await endAndReopen(session, store)
      expect(session.state.liveData.linescore.offense).deep.equals(offense)
      expect(session.state.liveData.linescore.errorlessOuts).deep.equals(
        errorless
      )
    })

    for (const kind of ['runner', 'pinchRunner'] as const) {
      it(`keeps the ${kind === 'runner' ? 'courtesy' : 'pinch'} runner on first when his advances are omitted`, async function () {
        const { session, store } = await open()
        applyAll(session, [
          {
            type: 'lineup',
            kind: 'addPlayer',
            side: 'away',
            player: 19,
            name: 'Away Bench'
          },
          ball,
          ball,
          ball,
          ball,
          close,
          { type: 'baseRunning', kind: 'steal', runner: 1, to: '2B' },
          { type: 'lineup', kind, side: 'away', base: '2B', player: 19 },
          { type: 'baseRunning', kind: 'steal', runner: 19, to: '3B' },
          batted
        ])
        await endAndReopen(session, store)
        expect(baseIds(session.state)).deep.equals([19, null, null])
        expect([...store.plays.keys()]).deep.equals([0, 9999])
      })
    }

    it('keeps both walked runners when a balk and a subsequent putout are omitted', async function () {
      const { session, store } = await open()
      const walk = [ball, ball, ball, ball, close]
      applyAll(session, [
        ...walk,
        ...walk,
        { type: 'batteryEvent', kind: 'balk' },
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: 1,
          to: 'home',
          fielders: [F.C]
        },
        batted
      ])
      expect(baseIds(session.state)).deep.equals([null, 2, null])
      await endAndReopen(session, store)
      expect(baseIds(session.state)).deep.equals([2, 1, null])
      expect(session.state.liveData.linescore.outs).equals(0)
      expect([...store.plays.keys()]).deep.equals([0, 1, 9999])
    })

    it('keeps a placed runner on his assigned base and retains his charge when a later advance is omitted', async function () {
      const { session, store } = await open()
      applyAll(session, [
        { type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' },
        { type: 'baseRunning', kind: 'steal', runner: 9, to: '3B' },
        { type: 'gameFlow', kind: 'placeRunner', runner: 8, base: '1B' },
        batted
      ])
      await endAndReopen(session, store)
      expect(baseIds(session.state)).deep.equals([8, 9, null])
      expect(
        session.state.liveData.linescore.offense.reachedOnError
      ).deep.equals({
        first: true,
        second: true,
        third: false
      })
      expect([...store.plays.keys()]).deep.equals([9999])
    })

    it('honors the overridden outs and bases across omitted runner movements on either side of the override', async function () {
      const { session, store } = await open()
      const walk = [ball, ball, ball, ball, close]
      applyAll(session, [
        ...walk,
        ...walk,
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: 1,
          to: '3B',
          fielders: [F.C, F.SS]
        },
        { type: 'gameFlow', kind: 'override', bases: [2, null, 9], outs: 2 },
        { type: 'baseRunning', kind: 'steal', runner: 2, to: '2B' },
        batted
      ])
      await endAndReopen(session, store)
      expect(baseIds(session.state)).deep.equals([2, null, 9])
      expect(session.state.liveData.linescore.outs).equals(2)
      expect([...store.plays.keys()]).deep.equals([0, 1, 9999])
    })

    it('keeps the steal of home when the next batted ball is omitted', async function () {
      const { session, store } = await open()
      applyAll(session, [
        { type: 'result', eventType: 'triple' },
        close,
        strike,
        { type: 'baseRunning', kind: 'steal', runner: 1, to: 'home' },
        ball,
        batted
      ])
      await endAndReopen(session, store)
      const saved = store.plays.get(1)!.play
      expect(saved.result).includes({
        eventType: 'stolen_base_home',
        awayScore: 1
      })
      expect(saved.pitchIndex).deep.equals([])
      expect(saved.playEvents).length(1)
      expect(saved.runners).length(1)
      expect(saved.runners![0].details).includes({
        eventType: 'stolen_base_home',
        playIndex: 0
      })
      expect(store.plays.get(9999)!.play.result.awayScore).equals(1)
    })

    it('files pitches as an interrupted at-bat and restores the open count', async function () {
      const { session, store } = await open()
      applyAll(session, [ball, strike])
      await endAndReopen(session, store)
      const saved = store.plays.get(0)!.play
      expect(saved.result.eventType).equals('ts_at_bat_ended')
      expect(eventTypeCounts(saved.result.eventType)?.pa).equals(false)
      expect(saved.pitchIndex).deep.equals([0, 1])
      expect(saved.matchup?.batter?.id).equals(1)
    })

    it('files the recorded runner out with its credits and the open pitches', async function () {
      const { session, store } = await open()
      applyAll(session, [
        ball,
        ball,
        ball,
        ball,
        close,
        strike,
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: 1,
          to: '2B',
          fielders: [F.C, F.SS]
        }
      ])
      await endAndReopen(session, store)
      const saved = session.state.liveData.plays.allPlays.at(-1)!
      expect(saved.result.eventType).equals('caught_stealing_2b')
      expect(saved.playEvents.filter(event => event.isPitch)).length(1)
      const putout = saved.runners.find(runner => runner.movement.isOut)!
      expect(putout.credits.map(credit => credit.credit)).deep.equals([
        'f_assist',
        'f_putout'
      ])
    })

    for (const [decision, eventType] of [
      ['batterOut', 'field_out'],
      ['resolveBatter', 'fielders_choice'],
      ['errorAttribution', 'field_error'],
      ['homeDecision', 'triple']
    ] as const) {
      it(`files the chosen result with the ${decision} decision unanswered`, async function () {
        const { session, store } = await open()
        applyAll(session, [
          ball,
          ball,
          ball,
          ball,
          close,
          batted,
          { type: 'result', eventType }
        ])
        expect(nextDecision(session.state)).equals(decision)
        const before = session.state.liveData.plays.currentPlay!
        const outs = session.state.liveData.linescore.outs
        await endAndReopen(session, store)
        const saved = session.state.liveData.plays.allPlays.at(-1)!
        expect(saved.result.eventType).equals(eventType)
        const filed = store.plays.get(before.about.atBatIndex)!.play
        expect(filed.result).includes({ eventType, isOut: false })
        expect(filed.runners).length(before.runners.length)
        expect(saved.runners).deep.equals(copyState(before.runners))
        expect(saved.playEvents).deep.equals(copyState(before.playEvents))
        expect(session.state.liveData.linescore.outs).equals(outs)
        expect(store.plays.get(9999)!.play.result.awayScore).equals(0)
      })
    }

    for (const eventType of ['field_out', 'fielders_choice'] as const)
      it(`builds stats for a saved ${eventType} with the batter still undecided`, async function () {
        const { session, store } = await open()
        const caught = eventType === 'field_out'
        applyAll(session, [ball, ball, ball, ball, close])
        if (caught)
          applyAll(session, [
            {
              type: 'baseRunning',
              kind: 'caught_stealing',
              runner: 1,
              to: '2B',
              fielders: [F.C, F.SS]
            }
          ])
        applyAll(session, [batted, { type: 'result', eventType }])
        if (!caught)
          applyAll(session, [{ type: 'runnerMovement', runner: 1, to: '2B' }])
        await endAndReopen(session, store)
        const play = store.plays.get(1)!.play
        expect(play.result).includes({ eventType, isOut: false })
        expect(play.runners).length(1)
        const runner = play.runners![0]
        expect(runner.details?.runner?.id).equals(1)
        expect(play.about.hasOut).equals(caught)
        expect(runner.movement).includes(
          caught ? { isOut: true } : { start: '1B', end: '2B', isOut: false }
        )
        expect(baseIds(session.state)).deep.equals([
          null,
          caught ? null : 1,
          null
        ])
        const stats = gameStatLines(
          (await store.load()).plays,
          { awayTeamId: TEAMS.away.id, homeTeamId: TEAMS.home.id },
          new Set([1, 2, F.P, F.C, F.SS])
        )
        if (stats.kind !== 'lines') throw new Error(stats.detail)
        const lines = new Map(stats.lines.map(line => [line.gumboId, line]))
        expect(lines.get(1)).includes({ pa: 1, bb: 1, cs: caught ? 1 : 0 })
        expect(lines.get(2)).includes({ pa: 1, ab: 1, h: 0 })
        expect(lines.get(F.P)).includes({
          pitch_bf: 2,
          pitch_bb: 1,
          pitch_outs: caught ? 1 : 0
        })
      })

    for (const onFirst of [false, true])
      it(`files the dropped third strike without the undecided batter on base ${onFirst ? 'after a forced advance' : 'with the bases empty'}`, async function () {
        const { session, store } = await open()
        if (onFirst)
          applyAll(session, [...out, ...out, ball, ball, ball, ball, close])
        applyAll(session, [
          strike,
          strike,
          { type: 'result', eventType: 'strikeout' }
        ])
        const batter = onFirst ? 4 : 1
        const forced = onFirst ? 3 : null
        expect(baseIds(session.state)).deep.equals([batter, forced, null])
        expect(nextDecision(session.state)).equals('resolveBatter')

        await endAndReopen(session, store)
        const play = store.plays.get(batter - 1)!.play
        expect(play.result).includes({ eventType: 'strikeout', isOut: false })
        expect(play.runners!.map(row => row.details?.runner?.id)).deep.equals(
          forced == null ? [] : [forced]
        )
        expect(session.state.liveData.linescore.outs).equals(onFirst ? 2 : 0)
        expect(baseIds(session.state)).deep.equals([null, forced, null])
      })

    it('reopens a published final whose trailing runner reached occupied third before the lead runner was called home', async function () {
      const store = new FakeStore()
      for (const row of legacyCrossingRunners) {
        const play = asGumboPlay(row)
        store.plays.set(play.about.atBatIndex, {
          id: String(play.about.atBatIndex),
          play
        })
      }
      const { session } = await open(store)
      expect(session.readOnly).equals(false)
      expect(session.state.final).equals(true)
      expect(session.state.liveData.linescore.teams.away.runs).equals(0)
      const saved = session.picture().plays
      expect([...saved.keys()]).deep.equals([0, 1, 2, 9999])
      for (const [index, row] of store.plays)
        expect(comparablePlay(saved.get(index))).deep.equals(
          comparablePlay(row.play)
        )
    })

    it('refolds the published 0–0 dropped-third-strike final and retains its old advance through an edit', async function () {
      // These three rows were scored and folded by the released version 3 writer.
      const store = new FakeStore()
      for (const row of legacyDroppedThirdStrike) {
        const play = asGumboPlay(row)
        store.plays.set(play.about.atBatIndex, {
          id: String(play.about.atBatIndex),
          play
        })
      }
      const { session } = await open(store)
      expect(session.state.final).equals(true)
      expect(session.state.liveData.linescore.teams.away.runs).equals(0)
      for (const [index, row] of store.plays)
        expect(comparablePlay(session.picture().plays.get(index))).deep.equals(
          comparablePlay(row.play)
        )
      // Retain the runner's historical call and replace the batter's call.
      for (let i = 0; i < 3; i++)
        expect(session.undo().problems).deep.equals([])
      applyAll(session, [
        { type: 'runnerMovement', runner: 2, to: '1B' },
        close,
        end
      ])
      await session.flush()
      expect(storedRecordOf(store.plays.get(1)!.play)!.version).equals(5)
      const { session: mixed } = await open(store)
      expect(mixed.state.final).equals(true)
      expect(mixed.state.liveData.linescore.teams.away.runs).equals(0)
      expect(mixed.picture().plays.get(9999)!.result.awayScore).equals(0)
    })

    for (const to of ['3B', 'home'] as const)
      it(`keeps the confirmed advance to ${to} on a dropped third strike through End Game, Undo and ordinary close`, async function () {
        const { session, store } = await open()
        applyAll(session, [
          { type: 'result', eventType: 'double' },
          close,
          strike,
          strike,
          { type: 'result', eventType: 'strikeout' },
          { type: 'runnerMovement', runner: 1, to }
        ])
        const home = to === 'home'
        const runs = home ? 1 : 0
        const third = home ? null : 1
        const live = session.state.liveData
        expect(nextDecision(session.state)).equals('resolveBatter')
        expect(session.state.homeQueue).deep.equals([])
        expect(baseIds(session.state)).deep.equals([2, null, third])
        expect(live.linescore.teams.away.runs).equals(runs)
        const advances = copyState(live.plays.currentPlay!.runners)
        expect(advances).length(1)
        expect(advances[0].details.runner.id).equals(1)
        expect(advances[0].movement).includes({
          start: 2,
          end: home ? 4 : 3,
          runScored: home
        })

        await endAndReopen(session, store)
        expect(baseIds(session.state)).deep.equals([null, null, third])
        expect(session.state.liveData.plays.allPlays[1].runners).deep.equals(
          advances
        )
        expect(store.plays.get(1)!.play.result.awayScore).equals(runs)
        expect(store.plays.get(9999)!.play.result.awayScore).equals(runs)

        expect(session.undo().problems).deep.equals([])
        applyAll(session, [
          { type: 'runnerMovement', runner: 2, to: '1B' },
          close
        ])
        expect(baseIds(session.state)).deep.equals([2, null, third])
        const play = session.state.liveData.plays.allPlays[1]
        expect(play.result.awayScore).equals(runs)
        expect(play.runners).length(2)
        expect(play.runners[0]).deep.equals(advances[0])
        expect(play.runners[1].details.runner.id).equals(2)
      })

    it('retains the answered relay putout after reopening the final and returns to the unanswered runner on Undo', async function () {
      const { session, store } = await open()
      const walk = [ball, ball, ball, ball, close]
      applyAll(session, [
        ...walk,
        ...walk,
        batted,
        { type: 'result', eventType: 'fielders_choice' },
        {
          type: 'fieldingPlay',
          fielders: [F.SS, F['3B'], F['2B']],
          locations: [
            { x: 1, z: 2 },
            { x: 3, z: 4 },
            { x: 5, z: 6 }
          ],
          choiceCall: { runner: 1, to: 3, putout: 1, location: { x: 4, z: 5 } }
        }
      ])
      await endAndReopen(session, store)
      const stored = store.plays.get(2)!.play
      expect(stored.result.eventType).equals('fielders_choice')
      expect(stored.about.hasOut).equals(true)
      expect(stored.runners).length(1)
      expect(stored.runners![0].details?.runner?.id).equals(1)
      expect(stored.runners![0].movement).includes({
        isOut: true,
        outNumber: 1
      })
      const credits = stored.runners![0].credits
      expect(credits).to.have.length(2)
      expect(credits).to.have.nested.property('[0].credit', 'f_assist')
      expect(credits).to.have.nested.property('[0].player.id', F.SS)
      expect(credits).to.have.nested.property('[1].credit', 'f_putout')
      expect(credits).to.have.nested.property('[1].player.id', F['3B'])
      expect(session.state.liveData.linescore.outs).equals(1)
      expect(baseIds(session.state)).deep.equals([2, null, null])
      const { session: reopened } = await open(store)
      expect(reopened.undo().problems).deep.equals([])
      const screen = initialScoringState(reopened.state, false, {
        following: true
      })
      expect(screen.phase).equals('fieldersChoice')
      const choice = screen.pendingPlay!.fieldersChoice!
      expect(choice.calls).deep.equals([1])
      expect(choice.runners.find(runner => runner.playerId === 1)).includes({
        decision: 'out',
        putout: 1
      })
      expect(
        choice.runners.find(runner => runner.playerId === 2)!.decision
      ).equals(undefined)
      const completed = scoringReducer(screen, {
        type: 'CHOICE_DECIDE',
        id: 2,
        decision: 'safe',
        generation: screen.generation
      })
      expect(completed.session.liveData.linescore.outs).equals(1)
    })

    const walk = [ball, ball, ball, ball, close]
    const relay = {
      type: 'fieldingPlay' as const,
      fielders: [F.SS, F['3B'], F['2B']],
      locations: [
        { x: 1, z: 2 },
        { x: 3, z: 4 },
        { x: 5, z: 6 }
      ]
    }
    const thirdBaseCall: ScoringAction = {
      ...relay,
      choiceCall: { runner: 1, to: 3, putout: 1, location: { x: 4, z: 5 } }
    }
    for (const finish of ['partial', 'close'] as const)
      it(`keeps a relay putout and a different runner's advance through ${finish} filing and reopen`, async function () {
        const { session, store } = await open()
        applyAll(session, [
          ...walk,
          ...walk,
          batted,
          { type: 'result', eventType: 'fielders_choice' },
          thirdBaseCall,
          { type: 'runnerMovement', runner: 2, to: '2B' }
        ])
        const screen = initialScoringState(session.state, false, {
          following: true
        })
        expect(screen.phase).equals('chooseDefender')
        const resumed = scoringReducer(screen, {
          type: 'DEFENDER',
          generation: screen.generation
        })
        expect(resumed.session.liveData.linescore.outs).equals(1)
        expect(baseIds(resumed.session)).deep.equals([3, 2, null])
        if (finish === 'close')
          applyAll(session, [
            { type: 'runnerMovement', runner: 3, to: '1B' },
            close
          ])
        await endAndReopen(session, store)
        const play = session.state.liveData.plays.allPlays[2]
        expect(
          play.runners.map(row => row.details.runner.id).sort((a, b) => a - b)
        ).deep.equals(finish === 'partial' ? [1, 2] : [1, 2, 3])
        const lead = play.runners.find(row => row.details.runner.id === 1)!
        expect(lead.movement).includes({
          start: 2,
          end: 3,
          isOut: true,
          outNumber: 1
        })
        expect(
          lead.credits.map(credit => [credit.credit, credit.player?.id])
        ).deep.equals([
          ['f_assist', F.SS],
          ['f_putout', F['3B']]
        ])
        const trailing = play.runners.find(row => row.details.runner.id === 2)!
        expect(trailing.movement).includes({ start: 1, end: 2, isOut: false })
        expect(session.state.liveData.linescore.outs).equals(1)
        expect(baseIds(session.state)).deep.equals([
          finish === 'partial' ? null : 3,
          2,
          null
        ])
      })

    it('files a relay putout before a different runner’s ordinary putout with its force, events and credits', async function () {
      const { session, store } = await open()
      applyAll(session, [
        ...walk,
        ...walk,
        batted,
        { type: 'result', eventType: 'fielders_choice' },
        thirdBaseCall,
        {
          type: 'runnerMovement',
          runner: 2,
          to: '2B',
          out: true,
          fielders: [F['2B']]
        }
      ])
      await endAndReopen(session, store)
      const play = session.state.liveData.plays.allPlays[2]
      expect(
        play.runners.map(row => [
          row.details.runner.id,
          row.movement.outNumber,
          row.movement.forceOut
        ])
      ).deep.equals([
        [1, 1, true],
        [2, 2, true]
      ])
      expect(
        play.runners.map(row => row.credits.map(credit => credit.player?.id))
      ).deep.equals([[F.SS, F['3B']], [F['2B']]])
      const events = play.playEvents.filter(
        event => event.details.runnerEntry != null
      )
      expect(
        events.map(event => [
          event.player.id,
          event.count.outs,
          event.details.runnerEntry
        ])
      ).deep.equals([
        [1, 1, 0],
        [2, 2, 1]
      ])
      expect(
        play.source.teamstation.runnerActions!.map(action => action.runner.id)
      ).deep.equals([1, 2])
    })

    it('replaces only the corrected relay call and retains the fielders on the next putout', async function () {
      const { session, store } = await open()
      applyAll(session, [
        ...walk,
        ...walk,
        ...walk,
        batted,
        { type: 'result', eventType: 'fielders_choice' },
        {
          ...relay,
          choiceCall: { runner: 1, to: 4, putout: 1, location: { x: 4, z: 5 } }
        },
        {
          ...relay,
          choiceCall: { runner: 2, to: 3, putout: 2, location: { x: 6, z: 7 } }
        },
        { type: 'runnerMovement', runner: 1, to: 'home' }
      ])
      await endAndReopen(session, store)
      const play = session.state.liveData.plays.allPlays[3]
      expect(play.runners).length(1)
      expect(play.runners[0].details.runner.id).equals(2)
      expect(
        play.runners[0].credits.map(credit => credit.player?.id)
      ).deep.equals([F['3B'], F['2B']])
      expect(session.state.liveData.linescore.outs).equals(1)
      expect(play.result.awayScore).equals(0)
    })

    it('retains a confirmed home crossing when a different runner advances', async function () {
      const { session, store } = await open()
      applyAll(session, [
        ...walk,
        ...walk,
        ...walk,
        batted,
        { type: 'result', eventType: 'fielders_choice' },
        {
          ...relay,
          choiceCall: { runner: 1, to: 4, location: { x: 4, z: 5 } }
        },
        { type: 'runnerMovement', runner: 2, to: '3B' }
      ])
      await endAndReopen(session, store)
      const play = session.state.liveData.plays.allPlays[3]
      expect(
        play.runners.map(row => [row.details.runner.id, row.movement.end])
      ).deep.equals([
        [1, 4],
        [2, 3]
      ])
      expect(play.result.awayScore).equals(1)
      expect(store.plays.get(9999)!.play.result.awayScore).equals(1)
    })

    it('scores a confirmed home crossing before a different runner makes a tag third out', async function () {
      const { session, store } = await open()
      applyAll(session, [
        ...out,
        ...out,
        ...walk,
        ...walk,
        ...walk,
        batted,
        { type: 'result', eventType: 'fielders_choice' },
        {
          ...relay,
          choiceCall: { runner: 3, to: 4, location: { x: 4, z: 5 } }
        },
        {
          type: 'runnerMovement',
          runner: 4,
          to: 'home',
          out: true,
          fielders: [F.C]
        }
      ])
      await endAndReopen(session, store)
      const play = session.state.liveData.plays.allPlays[5]
      expect(
        play.runners.map(row => [
          row.details.runner.id,
          row.movement.runScored,
          row.movement.outNumber
        ])
      ).deep.equals([
        [3, true, undefined],
        [4, false, 3],
        [6, false, undefined]
      ])
      expect(store.plays.get(9999)!.play.result.awayScore).equals(1)
    })

    it('places the confirmed choice advances while the batter and the crossing at home are undecided', async function () {
      const { session, store } = await open()
      const walk = [ball, ball, ball, ball, close]
      applyAll(session, [
        ...walk,
        ...walk,
        ...walk,
        batted,
        { type: 'result', eventType: 'fielders_choice' },
        { type: 'runnerMovement', runner: 1, to: 'home' },
        { type: 'runnerMovement', runner: 2, to: '3B' },
        { type: 'runnerMovement', runner: 3, to: '2B' }
      ])
      expect(nextDecision(session.state)).equals('resolveBatter')
      await endAndReopen(session, store)
      const play = store.plays.get(3)!.play
      const moves = new Map(
        play.runners!.map(row => [row.details?.runner?.id, row.movement])
      )
      expect(play.runners).length(2)
      expect(moves.get(2)).includes({ start: '2B', end: '3B' })
      expect(moves.get(3)).includes({ start: '1B', end: '2B' })
      expect(baseIds(session.state)).deep.equals([null, 3, 2])
      expect(play.result.awayScore).equals(0)
    })

    it('keeps the choice batter’s existing advance once while a runner is headed home', async function () {
      const { session, store } = await open()
      applyAll(session, [
        { type: 'result', eventType: 'triple' },
        close,
        batted,
        { type: 'result', eventType: 'fielders_choice' },
        { type: 'runnerMovement', runner: 1, to: 'home' },
        { type: 'runnerMovement', runner: 2, to: '1B' }
      ])
      expect(nextDecision(session.state)).equals('homeDecision')
      const before = copyState(
        session.state.liveData.plays.currentPlay!.runners
      )
      await endAndReopen(session, store)
      expect(store.plays.get(1)!.play.runners).length(1)
      expect(session.state.liveData.plays.allPlays[1].runners).deep.equals(
        before
      )
      expect(baseIds(session.state)).deep.equals([2, null, null])
    })

    for (const priorError of [false, true])
      it(`counts the unattributed error in both final linescores ${priorError ? 'with' : 'without'} an earlier charged error`, async function () {
        const { session, store } = await open()
        applyAll(session, [ball, ball, ball, ball, close])
        if (priorError)
          applyAll(session, [
            {
              type: 'runnerMovement',
              runner: 1,
              to: '2B',
              reason: 'Fielding Error',
              error: F.SS
            }
          ])
        applyAll(session, [
          batted,
          { type: 'result', eventType: 'field_error' }
        ])
        await endAndReopen(session, store)
        const play = store.plays.get(1)!.play
        const credits = priorError ? 1 : 0
        expect(errorCredits(play)).equals(credits)
        const totals = session.state.liveData.linescore.teams
        expect(totals.home.errors).equals(credits + 1)
        expect(lineScore([play], [], 0, 0).teams.home.errors).equals(
          totals.home.errors
        )
      })

    it('files the decided result once when only close remains', async function () {
      const { session, store } = await open()
      applyAll(session, [batted, { type: 'result', eventType: 'single' }])
      expect(nextDecision(session.state)).equals('close')
      await endAndReopen(session, store)
      expect([...store.plays.keys()]).deep.equals([0, 9999])
      expect(store.plays.get(0)!.play.result.eventType).equals('single')
    })

    it('files no appearance when only a tiebreaker runner has been placed', async function () {
      const { session, store } = await open()
      applyAll(session, [
        { type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' }
      ])
      await endAndReopen(session, store)
      expect([...store.plays.keys()]).deep.equals([9999])
    })
  })

  /** Each stored play's lineup changes, by index: `0 pitching_substitution`. */
  const changes = (store: FakeStore): Record<number, string[]> =>
    Object.fromEntries(
      [
        ...[...store.plays.values()].map(row => row.play),
        ...(store.current == null ? [] : [store.current])
      ].map(play => [
        play.about.atBatIndex,
        (
          (play.playEvents ?? []) as Array<{
            index: number
            isSubstitution?: boolean
            details: Record<string, unknown>
          }>
        )
          .filter(event => event.isSubstitution === true)
          .map(event => `${event.index} ${String(event.details.eventType)}`)
      ])
    )

  describe('a change the side at bat makes to its fielders', function () {
    const swap = (session: ScoringSession, side: Side): ScoringAction => {
      const setup = setupOf(session.state)
      const defense = setup.sides[side].defense
      ;[defense.P, defense.SS] = [defense.SS, defense.P]
      return { type: 'lineup', kind: 'roster', setup, keepSlot: true }
    }

    it('is written first in the play that side next fields, through undo and a reopened game', async function () {
      const { session, store } = await open()
      session.apply(ball)
      const swapped = swap(session, 'away')
      const log = [ball, swapped, ...out, ...out, ...out, ball]
      applyAll(session, log.slice(1))
      await session.flush()
      const carried = {
        0: [],
        1: [],
        2: [],
        3: ['0 pitching_substitution', '1 defensive_switch']
      }
      expect(changes(store)).deep.equals(carried)
      const written = await store.load()
      // Opened again in the middle of that play, it writes the same.
      const again = await open(store)
      expect(again.session.actions).deep.equals(log)
      applyAll(again.session, [strike])
      await again.session.flush()
      expect(again.store.posts.at(-1)!.plays).deep.equals([])
      expect(changes(store)).deep.equals(carried)
      // Undone back past the change and played again without it, nothing
      // is carried; played with it again, the stored plays are as before.
      expect(
        again.session.sync(log.filter(action => action !== swapped))
      ).deep.equals([])
      await again.session.flush()
      expect(changes(store)).deep.equals({ 0: [], 1: [], 2: [], 3: [] })
      expect(again.session.sync(log)).deep.equals([])
      await again.session.flush()
      const replayed = await store.load()
      expect(replayed.plays.map(comparablePlay)).deep.equals(
        written.plays.map(comparablePlay)
      )
      expect(comparablePlay(replayed.currentPlay)).deep.equals(
        comparablePlay(written.currentPlay)
      )
    })

    it('is written nowhere when the game ends before that side fields again', async function () {
      const { session, store } = await open()
      applyAll(session, [...out, ...out, ...out, ball])
      const swapped = swap(session, 'home')
      applyAll(session, [
        swapped,
        ...out,
        { type: 'gameFlow', kind: 'endGame' }
      ])
      await session.flush()
      expect(store.current).equals(null)
      expect(changes(store)).deep.equals({
        0: [],
        1: [],
        2: [],
        3: [],
        9999: []
      })
      // The lineup changed all the same.
      expect(session.state.liveData.boxscore.teams.home.defense.P).equals(F.SS)
    })

    it('is written as its net change, the same through undo and a reopened game', async function () {
      const { session, store } = await open()
      session.apply(ball)
      const swapped = swap(session, 'away')
      applyAll(session, [swapped, ...out, ...out, ...out])
      // Swapped back at the break, before the first pitch: nothing changed.
      const back = swap(session, 'away')
      applyAll(session, [back, ball])
      await session.flush()
      expect(changes(store)).deep.equals({ 0: [], 1: [], 2: [], 3: [] })
      // Opened again, it writes the same.
      const again = await open(store)
      applyAll(again.session, [strike])
      await again.session.flush()
      expect(changes(store)).deep.equals({ 0: [], 1: [], 2: [], 3: [] })
      // Undone to before the swap back, the swap is announced again.
      again.session.undo()
      again.session.undo()
      again.session.undo()
      await again.session.flush()
      expect(changes(store)).deep.equals({
        0: [],
        1: [],
        2: [],
        3: ['0 pitching_substitution', '1 defensive_switch']
      })
    })
  })

  describe('a pinch hitter sent in before his turn', function () {
    // Away Bench and Away Two come off the bench as 19 and 20.
    const bench = (name: string, side: Side = 'away'): ScoringAction => ({
      type: 'lineup',
      kind: 'addPlayer',
      player: name === 'Away Two' ? 20 : 19,
      side,
      name
    })
    const sub = (
      player: number,
      replaces: number,
      side: Side = 'away'
    ): ScoringAction => ({
      type: 'lineup',
      kind: 'substitute',
      side,
      player,
      replaces
    })
    const K = [strike, strike, strike, close]
    const outs = (times: number): ScoringAction[] =>
      Array.from({ length: times }, () => K).flat()
    const logs = {
      // For Away 2 on deck, while Away 1 bats: he bats next, then fields.
      onDeck: [bench('Away Bench'), ball, sub(19, 2), ...K, ...outs(5)],
      // For Away 3, and replaced by Away Two before his turn.
      replaced: [
        bench('Away Bench'),
        bench('Away Two'),
        ball,
        sub(19, 3),
        ...K,
        ball,
        sub(20, 19),
        ...K,
        ...outs(4)
      ],
      // For Away 4 on deck, when Away 3 makes the third out.
      fieldsFirst: [
        bench('Away Bench'),
        ...outs(2),
        ball,
        sub(19, 4),
        ...K,
        ...outs(4)
      ],
      // For Away 2 on deck, and Away 2 put back before his turn.
      putBack: [
        bench('Away Bench'),
        ball,
        sub(19, 2),
        sub(2, 19),
        ...K,
        ...outs(5)
      ]
    }
    // Top 2: for Away 3, who made the last out, then placed on second.
    const placed = [
      bench('Away Bench'),
      ...outs(6),
      sub(19, 3),
      {
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 19,
        base: '2B'
      } satisfies ScoringAction,
      ...outs(4)
    ]
    const straight = async (log: ScoringAction[]): Promise<FakeStore> => {
      const { session, store } = await open()
      applyAll(session, log)
      await session.flush()
      return store
    }
    const written = (store: FakeStore): unknown => ({
      plays: [...store.plays.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, row]) => comparablePlay(row.play)),
      current: comparablePlay(store.current)
    })

    it('is announced when he bats or is placed on base, as a fielder when his side fields first, and not when put back', async function () {
      expect(changes(await straight(logs.onDeck))).deep.equals({
        0: [],
        1: ['0 offensive_substitution'],
        2: [],
        3: ['0 defensive_switch'],
        4: [],
        5: [],
        6: []
      })
      expect(changes(await straight(logs.replaced))).deep.equals({
        0: [],
        1: [],
        2: ['0 offensive_substitution'],
        3: ['0 defensive_switch'],
        4: [],
        5: [],
        6: []
      })
      expect(changes(await straight(logs.fieldsFirst))).deep.equals({
        0: [],
        1: [],
        2: [],
        3: ['0 defensive_substitution'],
        4: [],
        5: [],
        6: [],
        7: []
      })
      expect(
        Object.values(changes(await straight(logs.putBack))).flat()
      ).deep.equals([])
      const extra = changes(await straight(placed))
      expect(extra[6]).deep.equals(['1 offensive_substitution'])
      expect(extra[9]).deep.equals(['0 defensive_switch'])
      expect(Object.values(extra).flat()).has.length(2)
    })

    it('writes the same after any undo, redo or reopening', async function () {
      this.timeout(60000)
      for (const [name, log] of Object.entries(logs)) {
        const prefixes: unknown[] = []
        for (let at = 0; at <= log.length; at++)
          prefixes.push(written(await straight(log.slice(0, at))))
        const full = prefixes[log.length]
        for (let undone = 1; undone < log.length; undone++) {
          const { session, store } = await open()
          applyAll(session, log)
          for (let i = 0; i < undone; i++) session.undo()
          await session.flush()
          expect(written(store), `${name} undo ${undone}`).deep.equals(
            prefixes[log.length - undone]
          )
          applyAll(session, log.slice(log.length - undone))
          await session.flush()
          expect(written(store), `${name} redo ${undone}`).deep.equals(full)
        }
        for (let at = 0; at <= log.length; at++) {
          const again = await open(await straight(log.slice(0, at)))
          applyAll(again.session, log.slice(at))
          await again.session.flush()
          expect(written(again.store), `${name} reopened at ${at}`).deep.equals(
            full
          )
        }
      }
    })

    it('is written nowhere, nor is a pitching change, once undone', async function () {
      const undone = async (
        before: ScoringAction[],
        change: ScoringAction,
        rest: ScoringAction[]
      ): Promise<void> => {
        const { session, store } = await open()
        applyAll(session, [...before, change])
        session.undo()
        applyAll(session, rest)
        await session.flush()
        expect(written(store)).deep.equals(
          written(await straight([...before, ...rest]))
        )
        expect(Object.values(changes(store)).flat()).deep.equals([])
      }
      // For the batter, for the man on deck, and a pitcher in the field.
      await undone([bench('Away Bench'), ...K, ball], sub(19, 2), [
        ...K,
        ...outs(4)
      ])
      await undone([bench('Away Bench'), ...K, ball], sub(19, 3), [
        ...K,
        ...outs(4)
      ])
      await undone(
        [bench('Home Bench', 'home'), ...K, ball],
        sub(19, F.P, 'home'),
        [...K, ...outs(4)]
      )
    })
  })

  it('folds every play of a game in one pass, however long the game', async function () {
    // Each save folds the whole game (`picture`); who has been announced is
    // carried from play to play, not rebuilt from the first play for each.
    const folded = async (
      halves: number
    ): Promise<{ steps: number; plays: number }> => {
      const { session } = await open()
      applyAll(session, Array.from({ length: halves * 3 }, () => out).flat())
      const before = PlayFolder.steps
      const picture = session.picture()
      return { steps: PlayFolder.steps - before, plays: picture.plays.size }
    }
    const nine = await folded(18)
    const eighteen = await folded(36)
    expect(nine.plays).equals(54)
    expect(eighteen.plays).equals(108)
    // Each completed play once, and the at-bat in progress.
    expect(nine.steps).equals(55)
    expect(eighteen.steps).equals(109)
  })

  it('posts an undo and a redo made while offline as one net change', async function () {
    const { session, store } = await open()
    session.apply({ type: 'result', eventType: 'single' })
    session.apply(ball)
    await session.flush()
    store.fail = new HttpError('offline', 'offline')
    session.undo()
    session.undo()
    session.undo()
    session.apply({ type: 'result', eventType: 'single' })
    session.apply(ball)
    await session.flush()
    store.fail = null
    await session.flush()
    const last = store.posts.at(-1)!
    expect(last.remove).deep.equals([])
    expect(store.plays.has(0)).equals(true)
    session.apply({ type: 'gameFlow', kind: 'endGame' })
    await session.flush()
    store.fail = new HttpError('offline', 'offline')
    session.undo()
    session.apply({ type: 'gameFlow', kind: 'endGame' })
    store.fail = null
    await session.flush()
    expect(store.posts.at(-1)!.remove).deep.equals([])
    expect(store.plays.has(9999)).equals(true)
  })

  describe('saved over by another device’s lineups', function () {
    /** Another device saves the lineups, as a coach saves his side. */
    async function coachSaves(
      store: LineupStore,
      change: (setup: ReturnType<typeof setupOf>) => void
    ): Promise<ScoringAction> {
      const coach = (await open(store)).session
      const setup = setupOf(coach.state)
      change(setup)
      const roster: ScoringAction = { type: 'lineup', kind: 'roster', setup }
      expect(coach.apply(roster).problems).deep.equals([])
      store.moveTo = 'coach'
      await coach.flush()
      expect(store.lineups).equals('coach')
      return roster
    }
    const swapLeadoff = (setup: ReturnType<typeof setupOf>): void => {
      const [first, second, ...rest] = setup.sides.home.battingOrder
      setup.sides.home.battingOrder = [second, first, ...rest]
    }
    const swapAwayLeadoff = (setup: ReturnType<typeof setupOf>): void => {
      const [first, second, ...rest] = setup.sides.away.battingOrder
      setup.sides.away.battingOrder = [second, first, ...rest]
    }
    const reverseAway = (setup: ReturnType<typeof setupOf>): void => {
      setup.sides.away.battingOrder = [
        ...setup.sides.away.battingOrder
      ].reverse()
    }
    const addHomeBench = (setup: ReturnType<typeof setupOf>): void => {
      const sample = setup.players[setup.sides.home.battingOrder[0]]
      const id = Math.max(...setup.tagOrder) + 1
      setup.players[id] = {
        id,

        teamId: sample.teamId,
        fullName: 'Home Bench',
        jersey: '99',
        bats: 'right',
        throws: null,
        positions: [],
        local: true
      }
      setup.sides.home.players.push(id)
      setup.tagOrder.push(id)
    }
    const addAwayBench = (setup: ReturnType<typeof setupOf>): void => {
      const sample = setup.players[setup.sides.away.battingOrder[0]]
      const id = Math.max(...setup.tagOrder) + 1
      setup.players[id] = {
        id,

        teamId: sample.teamId,
        fullName: 'Away Bench',
        jersey: '98',
        bats: 'right',
        throws: null,
        positions: [],
        local: true
      }
      setup.sides.away.players.push(id)
      setup.tagOrder.push(id)
    }

    it('names the generation it opened on, and on a refusal naming another is replaced rather than rebased (A8)', async function () {
      /** A server whose game a reset moved to generation 1 after it was read. */
      class ResetStore extends LineupStore {
        generation = 0
        override async load(): Promise<StoredGame> {
          return { ...(await super.load()), generation: this.generation }
        }

        override async save(
          gameId: string,
          change: SaveChange
        ): Promise<StoredGame> {
          if (
            change.generation !== undefined &&
            change.generation !== this.generation
          ) {
            this.posts.push(JSON.parse(JSON.stringify(change)) as SaveChange)
            throw new HttpError(
              'conflict',
              'This game was reset since it was read',
              { stale: true, generation: this.generation }
            )
          }
          return await super.save(gameId, change)
        }
      }
      const store = new ResetStore()
      const { session } = await open(store)
      expect(session.generation).equals(0)
      session.apply(ball)
      await session.flush()
      expect(store.posts.at(-1)!.generation).equals(0)
      expect(session.replaced).equals(false)
      store.generation = 1
      let told = 0
      session.subscribe(() => told++)
      session.apply(strike)
      await session.flush()
      expect(session.replaced).equals(true)
      expect(told).above(0)
      // Neither taken up under the reset game nor sent again.
      const posts = store.posts.length
      session.apply(ball)
      await session.flush()
      expect(store.posts.length).equals(posts)
      expect(session.pending).above(0)
      expect(session.rebases).equals(0)
    })

    it('names the digest each answer and each read leaves as the next base', async function () {
      const store = new LineupStore()
      const { session } = await open(store)
      session.apply(ball)
      // Its own lineup change moves the digest; the answer says so.
      store.moveTo = 'mine'
      await session.flush()
      session.apply(strike)
      await session.flush()
      expect(store.posts.map(post => post.lineupsBase)).deep.equals([
        'd0',
        'mine'
      ])
      // Read again, it takes the server's digest up, changed game or not.
      store.lineups = 'read'
      expect(await session.reload()).equals(false)
      session.apply(ball)
      await session.flush()
      expect(store.posts.at(-1)!.lineupsBase).equals('read')
      expect(store.refused).equals(0)
    })

    it('holds only the latest digests, and none of the plays once a save finds another’s', async function () {
      const store = new LineupStore()
      const { session } = await open(store)
      const opened = (await store.load()).playsDigest!
      expect(session.holdsPlays(opened)).equals(true)
      expect(session.holdsLineups('d0')).equals(true)
      session.apply(ball)
      store.moveTo = 'mine'
      await session.flush()
      const mine = (await store.load()).playsDigest!
      expect(session.holdsPlays(mine)).equals(true)
      expect(session.holdsPlays(opened)).equals(false)
      expect(session.holdsLineups('mine')).equals(true)
      expect(session.holdsLineups('d0')).equals(false)
      // Another scorer's pitch lands before this one's.
      const theirs = (await open(store)).session
      theirs.apply(strike)
      await theirs.flush()
      session.apply(ball)
      await session.flush()
      expect(session.holdsPlays((await store.load()).playsDigest!)).equals(
        false
      )
      expect(session.holdsPlays(mine)).equals(false)
      // Read again, it holds what it read, the same game or not.
      await session.reload()
      expect(session.holdsPlays((await store.load()).playsDigest!)).equals(true)
    })

    it('holds the same digests from a save that answers only them, and takes none from one that answers none (M4)', async function () {
      const store = new LineupStore()
      let bare = false
      // A server's edits answer: the digests and the generation, no plays.
      const edits: EventStore = {
        load: async () => await store.load(),
        save: async (gameId, change) => {
          const whole = await store.save(gameId, change)
          return bare
            ? asPostedEdits({ plays: [], currentPlay: null })
            : asPostedEdits(whole)
        }
      }
      const session = await ScoringSession.open(
        edits,
        'g1',
        context,
        new Clock().options
      )
      const opened = (await store.load()).playsDigest!
      session.apply(ball)
      store.moveTo = 'mine'
      await session.flush()
      const mine = (await store.load()).playsDigest!
      expect(session.holdsPlays(mine)).equals(true)
      expect(session.holdsPlays(opened)).equals(false)
      expect(session.holdsLineups('mine')).equals(true)
      expect(store.posts.at(-1)!.lineupsBase).equals('d0')
      session.apply(strike)
      await session.flush()
      expect(store.posts.at(-1)!.lineupsBase).equals('mine')
      expect(session.holdsPlays((await store.load()).playsDigest!)).equals(true)
      // An answer with no digests, as a mocked server or the phone's own
      // copy gives, leaves what it holds as it was.
      bare = true
      const before = (await store.load()).playsDigest!
      session.apply(ball)
      await session.flush()
      expect(session.holdsPlays(before)).equals(true)
      expect(session.holdsPlays((await store.load()).playsDigest!)).equals(
        false
      )
      expect(session.problem).equals(null)
      expect(session.pending).equals(0)
    })

    /** A session whose clock reads `at`. */
    async function openAt(
      store: LineupStore,
      at: string | (() => string)
    ): Promise<ScoringSession> {
      const clock = new Clock()
      clock.options.now = () => new Date(typeof at === 'string' ? at : at())
      return (await open(store, clock)).session
    }
    const reverseHome = (setup: ReturnType<typeof setupOf>): void => {
      setup.sides.home.battingOrder = [
        ...setup.sides.home.battingOrder
      ].reverse()
    }
    /** `session` changes the home order as `change` does, unsaved. */
    function stage(
      session: ScoringSession,
      change: (setup: ReturnType<typeof setupOf>) => void
    ): number[] {
      const setup = setupOf(session.state)
      change(setup)
      expect(
        session.apply({ type: 'lineup', kind: 'roster', setup }).problems
      ).deep.equals([])
      return setup.sides.home.battingOrder
    }

    it('keeps the later lineup change of a side, whichever device saves first (U41)', async function () {
      // Ours made first, theirs later and saved first: theirs stands.
      {
        const store = new LineupStore()
        let oursAt = '2026-09-25T12:00:10.000Z'
        const ours = await openAt(store, () => oursAt)
        const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
        stage(ours, reverseHome)
        const kept = stage(theirs, swapLeadoff)
        store.moveTo = 'theirs'
        await theirs.flush()
        // Ours goes out after theirs was stored.
        oursAt = '2026-09-25T12:00:30.000Z'
        await ours.flush()
        expect(ours.rebases).equals(1)
        expect(
          ours.state.liveData.boxscore.teams.home.battingOrder
        ).deep.equals(kept)
        expect(ours.problem).includes(
          'another device changed that lineup later'
        )
        const read = await openAt(store, '2026-09-25T12:01:00.000Z')
        expect(
          read.state.liveData.boxscore.teams.home.battingOrder
        ).deep.equals(kept)
      }
      // Theirs made first and saved first, ours later: ours stands.
      {
        const store = new LineupStore()
        const ours = await openAt(store, '2026-09-25T12:00:20.000Z')
        const theirs = await openAt(store, '2026-09-25T12:00:10.000Z')
        stage(theirs, swapLeadoff)
        store.moveTo = 'theirs'
        await theirs.flush()
        const kept = stage(ours, reverseHome)
        await ours.flush()
        expect(ours.rebases).equals(1)
        expect(ours.problem).equals(null)
        const read = await openAt(store, '2026-09-25T12:01:00.000Z')
        expect(
          read.state.liveData.boxscore.teams.home.battingOrder
        ).deep.equals(kept)
      }
      // Theirs later, but of the other side: ours is put back on top.
      {
        const store = new LineupStore()
        const ours = await openAt(store, '2026-09-25T12:00:10.000Z')
        const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
        const before = setupOf(ours.state)
        stage(theirs, swapAwayLeadoff)
        store.moveTo = 'theirs'
        await theirs.flush()
        // Our roster names the away side as it was, unchanged by us.
        const setup = copyState(before)
        reverseHome(setup)
        expect(
          ours.apply({ type: 'lineup', kind: 'roster', setup }).problems
        ).deep.equals([])
        await ours.flush()
        expect(ours.problem).equals(null)
        expect(
          ours.state.liveData.boxscore.teams.home.battingOrder
        ).deep.equals(setup.sides.home.battingOrder)
      }
    })

    it('stamps an action with the time it was made when one is given', async function () {
      const store = new LineupStore()
      const session = await openAt(store, '2026-09-25T12:00:30.000Z')
      const setup = setupOf(session.state)
      swapLeadoff(setup)
      session.apply(
        { type: 'lineup', kind: 'roster', setup },
        { time: '2026-09-25T12:00:05.000Z' }
      )
      session.apply(ball)
      expect(session.actionStamps.slice(-2)).deep.equals([
        '2026-09-25T12:00:05.000Z',
        '2026-09-25T12:00:30.000Z'
      ])
    })

    it('keeps the time an unsaved pitch was taken when it puts the pitch back on the lineups', async function () {
      const store = new LineupStore()
      const clock = new Clock()
      let at = '2026-09-25T12:00:00.000Z'
      clock.options.now = () => new Date(at)
      const { session } = await open(store, clock)
      session.apply(ball)
      await session.flush()
      await coachSaves(store, swapLeadoff)
      at = '2026-09-25T12:00:20.000Z'
      session.apply(strike)
      // The save, its refusal and the rebase all come later than the pitch.
      at = '2026-09-25T12:00:45.000Z'
      await session.flush()
      expect(session.rebases).equals(1)
      const stored = (await store.load()).currentPlay as unknown as {
        teamStation: { actions: ScoringAction[]; actionTimes: string[] }
      }
      expect(stored.teamStation.actions.at(-1)).deep.equals(strike)
      expect(stored.teamStation.actionTimes[0]).equals(
        '2026-09-25T12:00:00.000Z'
      )
      expect(stored.teamStation.actionTimes.at(-1)).equals(
        '2026-09-25T12:00:20.000Z'
      )
      expect(stored.teamStation.actionTimes).length(
        stored.teamStation.actions.length
      )
    })

    it('weighs another device’s lineup change no later than the rebase read it, so a clock that runs ahead does not win', async function () {
      const store = new LineupStore()
      // Their phone runs 30 minutes fast; ours is right.
      const theirs = await openAt(store, '2026-09-25T12:30:00.000Z')
      const ours = await openAt(store, '2026-09-25T12:00:10.000Z')
      stage(theirs, swapLeadoff)
      store.moveTo = 'theirs'
      await theirs.flush()
      // Ours, made after theirs reached the server, saves over it.
      const kept = stage(ours, reverseHome)
      await ours.flush()
      expect(ours.rebases).equals(1)
      expect(ours.problem).equals(null)
      expect(ours.state.liveData.boxscore.teams.home.battingOrder).deep.equals(
        kept
      )
    })

    it('weighs a roster after a substitution only for the side it changes, in a rebase', async function () {
      const store = new LineupStore()
      const ours = await openAt(store, '2026-09-25T12:00:10.000Z')
      const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
      // Ours: the home second baseman to short, then the away order reversed.
      expect(
        ours.apply({
          type: 'lineup',
          kind: 'position',
          side: 'home',
          position: 'SS',
          player: F['2B']
        }).problems
      ).deep.equals([])
      const setup = setupOf(ours.state)
      setup.sides.away.battingOrder = [
        ...setup.sides.away.battingOrder
      ].reverse()
      expect(
        ours.apply({ type: 'lineup', kind: 'roster', setup }).problems
      ).deep.equals([])
      // Theirs, later and saved first, changes home only.
      stage(theirs, reverseHome)
      store.moveTo = 'theirs'
      await theirs.flush()
      await ours.flush()
      expect(ours.rebases).equals(1)
      // Our home change is older than theirs and goes; our away one stays.
      expect(ours.state.liveData.boxscore.teams.away.battingOrder).deep.equals(
        setup.sides.away.battingOrder
      )
      expect(ours.state.liveData.boxscore.teams.home.battingOrder).deep.equals(
        theirs.state.liveData.boxscore.teams.home.battingOrder
      )
    })

    it('keeps the independent side of a full roster when the other side loses to a newer coach edit', async function () {
      const store = new LineupStore()
      let at = '2026-09-25T12:00:10.000Z'
      const ours = await openAt(store, () => at)
      const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
      stage(ours, setup => {
        reverseHome(setup)
        setup.sides.away.battingOrder.reverse()
      })
      const away = [...setupOf(ours.state).sides.away.battingOrder]
      const home = stage(theirs, swapLeadoff)
      store.moveTo = 'theirs'
      await theirs.flush()
      at = '2026-09-25T12:00:30.000Z'
      await ours.flush()
      expect(ours.rebases).equals(1)
      const final = setupOf((await open(store)).session.state)
      expect(final.sides.away.battingOrder).deep.equals(away)
      expect(final.sides.home.battingOrder).deep.equals(home)
    })

    it('keeps a player another device added to a side when ours adds players to it by themselves', async function () {
      const store = new LineupStore()
      const ours = await openAt(store, '2026-09-25T12:00:30.000Z')
      const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
      const add = (player: number, name: string): ScoringAction => ({
        type: 'lineup',
        kind: 'addPlayer',
        side: 'home',
        player,
        name,
        jersey: ''
      })
      expect(theirs.apply(add(9001, 'Julio Rodriguez')).problems).deep.equals(
        []
      )
      store.moveTo = 'theirs'
      await theirs.flush()
      // Ours, later, adds two placeholders over the roster it read before.
      for (const [id, name] of [
        [9002, 'Hawks A'],
        [9003, 'Hawks B']
      ] as const)
        expect(ours.apply(add(id, name)).problems).deep.equals([])
      await ours.flush()
      expect(ours.rebases).equals(1)
      expect(ours.problem).equals(null)
      const home = setupOf((await open(store)).session.state).sides.home.players
      expect(home).include.members([9001, 9002, 9003])
    })

    it('keeps a player another device added to the other side under our later whole roster', async function () {
      const store = new LineupStore()
      const ours = await openAt(store, '2026-09-25T12:00:30.000Z')
      const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
      expect(
        theirs.apply({
          type: 'lineup',
          kind: 'addPlayer',
          side: 'away',
          player: 9001,
          name: 'Julio Rodriguez',
          jersey: ''
        }).problems
      ).deep.equals([])
      store.moveTo = 'theirs'
      await theirs.flush()
      const home = stage(ours, reverseHome)
      await ours.flush()
      expect(ours.rebases).equals(1)
      const final = setupOf((await open(store)).session.state)
      expect(final.sides.away.players).include(9001)
      expect(final.sides.home.battingOrder).deep.equals(home)
    })

    it('keeps a player another device added to a side under our later whole roster of it', async function () {
      // The defensive sheet's placeholders are such a roster: made over the
      // side as this device last read it, before the other device's player.
      const store = new LineupStore()
      const ours = await openAt(store, '2026-09-25T12:00:30.000Z')
      const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
      expect(
        theirs.apply({
          type: 'lineup',
          kind: 'addPlayer',
          side: 'home',
          player: 9001,
          name: 'Julio Rodriguez',
          jersey: ''
        }).problems
      ).deep.equals([])
      store.moveTo = 'theirs'
      await theirs.flush()
      const home = stage(ours, reverseHome)
      await ours.flush()
      expect(ours.rebases).equals(1)
      const final = setupOf((await open(store)).session.state)
      expect(final.sides.home.players).include(9001)
      expect(final.players[9001].fullName).equals('Julio Rodriguez')
      // Ours is the later change of the side, and its order stands.
      expect(final.sides.home.battingOrder).deep.equals(home)
    })

    it('keeps a player our later roster left out off the side when the other device only pitched', async function () {
      // Only a player another device brought onto the side is kept against
      // our roster: one our roster leaves out, whom nobody else added, stays
      // off, as an open roster sheet shows the side.
      const store = new LineupStore()
      const ours = await openAt(store, '2026-09-25T12:00:30.000Z')
      expect(
        ours.apply({
          type: 'lineup',
          kind: 'addPlayer',
          side: 'home',
          player: 9001,
          name: 'Bench Player',
          jersey: ''
        }).problems
      ).deep.equals([])
      await ours.flush()
      const theirs = await openAt(store, '2026-09-25T12:00:20.000Z')
      expect(theirs.apply({ type: 'pitch', call: 'B' }).problems).deep.equals(
        []
      )
      store.moveTo = 'theirs'
      await theirs.flush()
      stage(ours, setup => {
        setup.sides.home.players = setup.sides.home.players.filter(
          id => id !== 9001
        )
        delete setup.players[9001]
      })
      await ours.flush()
      expect(ours.rebases).greaterThan(0)
      const final = setupOf((await open(store)).session.state)
      expect(final.sides.home.players).not.include(9001)
    })

    it('keeps our lineup change through a rebase whose read reconciles a roster mismatch', async function () {
      const store = new LineupStore()
      let at = '2026-09-25T12:00:10.000Z'
      let mismatch = false
      const clock = new Clock()
      clock.options.now = () => new Date(at)
      // The phone's roster has the home side's last batter sitting, which the
      // stored setup does not: a read reconciles it with a roster action.
      let sitting = 0
      const ours = await ScoringSession.open(store, 'g1', context, {
        ...clock.options,
        reconcileSetup: setup => {
          if (!mismatch) return setup
          const next = copyState(setup)
          next.sides.home.battingOrder = next.sides.home.battingOrder.filter(
            id => id !== sitting
          )
          return next
        }
      })
      sitting = ours.state.liveData.boxscore.teams.home.battingOrder.at(-1)!
      await coachSaves(store, swapAwayLeadoff)
      const setup = setupOf(ours.state)
      reverseHome(setup)
      expect(
        ours.apply({ type: 'lineup', kind: 'roster', setup }).problems
      ).deep.equals([])
      // The refused save's reread comes later, and reconciles at that time.
      at = '2026-09-25T12:00:30.000Z'
      mismatch = true
      await ours.flush()
      expect(ours.rebases).equals(1)
      expect(ours.problem).equals(null)
      expect(ours.state.liveData.boxscore.teams.home.battingOrder).deep.equals(
        setup.sides.home.battingOrder
      )
    })

    it('keeps both sides’ lineups through rebases over a roster a read brought in, stored under its pitch', async function () {
      const store = new LineupStore()
      let at = '2026-09-25T12:00:10.000Z'
      let grown = false
      const clock = new Clock()
      clock.options.now = () => new Date(at)
      const ours = await ScoringSession.open(store, 'g1', context, {
        ...clock.options,
        reconcileSetup: setup => {
          if (!grown || setup.sides.home.players.includes(9001)) return setup
          const next = copyState(setup)
          const like = next.players[next.sides.home.players[0]]
          next.players[9001] = { ...like, id: 9001, jersey: '99' }
          next.sides.home.players.push(9001)
          next.tagOrder.push(9001)
          return next
        }
      })
      grown = true
      expect(await ours.reload()).equals(true)
      expect(ours.scoredActions).deep.equals([])
      expect(ours.apply(ball).problems).deep.equals([])
      await ours.flush()
      // Twice, so the second weighs what the first took up.
      for (const [index, [theirs, mine]] of (
        [
          [swapAwayLeadoff, reverseHome],
          [reverseAway, swapLeadoff]
        ] as const
      ).entries()) {
        const coach = await openAt(store, `2026-09-25T12:0${index + 1}:20.000Z`)
        stage(coach, theirs)
        const away = setupOf(coach.state).sides.away.battingOrder
        at = `2026-09-25T12:0${index + 1}:10.000Z`
        const home = stage(ours, mine)
        store.moveTo = `coach ${index}`
        await coach.flush()
        at = `2026-09-25T12:0${index + 1}:30.000Z`
        await ours.flush()
        expect(ours.rebases).equals(index + 1)
        expect(ours.problem).equals(null)
        const kept = setupOf((await openAt(store, at)).state)
        for (const setup of [setupOf(ours.state), kept]) {
          expect(setup.sides.away.battingOrder).deep.equals(away)
          expect(setup.sides.home.battingOrder).deep.equals(home)
          expect(setup.sides.home.players).includes(9001)
        }
      }
    })

    it("puts back another device's stored run after a third out, as stored", async function () {
      const store = new LineupStore()
      const { session } = await open(store)
      const runner = session.state.liveData.boxscore.teams.away.battingOrder[1]
      const draft = overrideOf(session.state)
      expect(
        session.apply({
          type: 'gameFlow',
          kind: 'override',
          ...draft,
          batter: draft.batter ?? undefined,
          pitcher: draft.pitcher ?? undefined,
          outs: 2
        }).problems
      ).deep.equals([])
      expect(
        session.apply({
          type: 'gameFlow',
          kind: 'placeRunner',
          runner,
          base: '3B'
        }).problems
      ).deep.equals([])
      session.apply(ball)
      await session.flush()
      // Undone here, while another device scores the catch for the third out.
      session.undo()
      const other = (await open(store)).session
      const leftFielder = other.state.liveData.linescore.defense.LF!.id
      const catchOut: ScoringAction[] = [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'fly_ball',
          fielder: leftFielder
        },
        { type: 'result', eventType: 'field_out', outBy: 'catch' }
      ]
      for (const action of catchOut)
        expect(other.apply(action).problems).deep.equals([])
      await other.flush()
      // An older build saved the runner scoring after that catch, as such
      // builds did.
      const run: ScoringAction = { type: 'runnerMovement', runner, to: 'home' }
      const stored = [
        ...[...store.plays.values()].map(row => row.play),
        store.current
      ]
      for (const play of stored) {
        const record = (
          play as unknown as {
            teamStation?: { actions: ScoringAction[] }
          } | null
        )?.teamStation
        const at = record?.actions.findIndex(
          action => action.type === 'result' && action.outBy === 'catch'
        )
        if (record != null && at != null && at >= 0)
          record.actions.splice(at + 1, 0, run)
      }
      await coachSaves(store, swapLeadoff)
      await session.flush()
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      expect(session.actions).deep.includes(run)
    })

    it('leaves a server action that had no time without one when it puts it back', async function () {
      const store = new LineupStore()
      const clock = new Clock()
      const { session } = await open(store, clock)
      session.apply(ball)
      await session.flush()
      // Undone here, while another device saves a lineup after the ball.
      session.undo()
      await coachSaves(store, swapLeadoff)
      // That device's app is older: its actions carry no times.
      const current = store.current as unknown as {
        teamStation: { actionTimes?: string[] }
      }
      delete current.teamStation.actionTimes
      clock.options.now = () => new Date('2026-09-25T12:05:00.000Z')
      await session.flush()
      expect(session.rebases).equals(1)
      const stored = (await store.load()).currentPlay as unknown as {
        teamStation: { actions: ScoringAction[]; actionTimes?: string[] }
      }
      expect(stored.teamStation.actions).length.greaterThan(0)
      expect(stored.teamStation.actionTimes).equals(undefined)
    })

    it('reads the lineups again under its unsaved pitch, and saves the pitch on top', async function () {
      const store = new LineupStore()
      const { session } = await open(store)
      session.apply(ball)
      await session.flush()
      const roster = await coachSaves(store, swapLeadoff)
      const order = setupOf((await open(store)).session.state).sides.home
        .battingOrder
      // The scorer, mid-entry, pitches on the game he read before it.
      const heard: number[] = []
      session.subscribe(() => heard.push(session.rebases))
      session.apply(strike)
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(heard).includes(1)
      expect(session.readOnly).equals(false)
      expect(session.problem).equals(null)
      expect(session.pending).equals(0)
      expect(session.actions).deep.equals([ball, roster, strike])
      expect(store.posts.at(-1)!.lineupsBase).equals('coach')
      const stored = (await open(store)).session
      expect(stored.actions).deep.equals([ball, roster, strike])
      expect(setupOf(stored.state).sides.home.battingOrder).deep.equals(order)
      expect(stored.state.liveData.plays.currentPlay?.count).includes({
        balls: 1,
        strikes: 1
      })
    })

    it('drops a change the game no longer takes, and says so', async function () {
      const store = new LineupStore()
      // As the scoring screen opens it: a pitch needs a pitcher.
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options,
        requireCurrentSetup: true
      })
      session.apply(ball)
      await session.flush()
      // The coach leaves the mound empty: no pitch can follow until it is
      // filled.
      const roster = await coachSaves(store, setup => {
        setup.sides.home.defense.P = null
      })
      session.apply(strike)
      await session.flush()
      expect(session.readOnly).equals(false)
      expect(session.actions).deep.equals([ball, roster])
      expect(session.problem).equals(
        "A change could not follow another device's lineup change: Missing pitcher"
      )
      expect(session.pending).equals(0)
      // The scorer's next change clears it.
      const pitcher = setupOf(session.state).sides.home.battingOrder[0]
      expect(
        session.apply({
          type: 'lineup',
          kind: 'position',
          side: 'home',
          position: 'P',
          player: pitcher
        }).problems
      ).deep.equals([])
      expect(session.problem).equals(null)
    })

    it('leaves the visitors coach order when the first pitch was built on the shown default', async function () {
      const store = new LineupStore()
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options,
        requireCurrentSetup: true
      })
      const blind = setupOf(session.state)
      const placeholder: ScoringAction = {
        type: 'lineup',
        kind: 'roster',
        setup: blind,
        unseen: ['away'],
        confirmed: ['home']
      }
      expect(session.apply(placeholder).problems).deep.equals([])
      await session.flush()
      expect(store.lineups).equals('d0')
      const coachRoster = await coachSaves(store, swapAwayLeadoff)
      const coachOrder = setupOf((await open(store)).session.state).sides.away
        .battingOrder
      const shown = setupOf(session.state)
      reverseAway(shown)
      const snapshot: ScoringAction = {
        type: 'lineup',
        kind: 'roster',
        setup: shown,
        confirmed: ['away'],
        shown: true
      }
      expect(session.apply(snapshot).problems).deep.equals([])
      expect(session.apply(ball).problems).deep.equals([])
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      expect(session.actions).deep.equals([placeholder, coachRoster, ball])
      expect(setupOf(session.state).sides.away.battingOrder).deep.equals(
        coachOrder
      )
      expect(
        session.state.liveData.plays.currentPlay?.matchup.batter.id
      ).equals(coachOrder[0])
      expect(session.state.liveData.plays.currentPlay?.count).includes({
        balls: 1,
        strikes: 0
      })
      const stored = (await open(store)).session
      expect(stored.actions).deep.equals([placeholder, coachRoster, ball])
      expect(setupOf(stored.state).sides.away.battingOrder).deep.equals(
        coachOrder
      )
    })

    it('keeps the home coach order and scores the visitors default', async function () {
      const store = new LineupStore()
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options,
        requireCurrentSetup: true
      })
      const blind = setupOf(session.state)
      expect(
        session.apply({
          type: 'lineup',
          kind: 'roster',
          setup: blind,
          unseen: ['away'],
          confirmed: ['home']
        }).problems
      ).deep.equals([])
      await session.flush()
      await coachSaves(store, swapLeadoff)
      const homeOrder = setupOf((await open(store)).session.state).sides.home
        .battingOrder
      const shown = setupOf(session.state)
      reverseAway(shown)
      expect(
        session.apply({
          type: 'lineup',
          kind: 'roster',
          setup: shown,
          confirmed: ['away'],
          shown: true
        }).problems
      ).deep.equals([])
      expect(session.apply(ball).problems).deep.equals([])
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      expect(setupOf(session.state).sides.home.battingOrder).deep.equals(
        homeOrder
      )
      expect(setupOf(session.state).sides.away.battingOrder).deep.equals(
        shown.sides.away.battingOrder
      )
      expect(
        session.state.liveData.plays.currentPlay?.matchup.batter.id
      ).equals(shown.sides.away.battingOrder[0])
      const stored = (await open(store)).session
      expect(setupOf(stored.state).sides.home.battingOrder).deep.equals(
        homeOrder
      )
      expect(setupOf(stored.state).sides.away.battingOrder).deep.equals(
        shown.sides.away.battingOrder
      )
    })

    async function coachPosts(
      store: HashedLineupStore,
      change: (setup: ReturnType<typeof setupOf>) => void
    ): Promise<ScoringAction> {
      const coach = (await open(store)).session
      const setup = setupOf(coach.state)
      change(setup)
      const roster: ScoringAction = { type: 'lineup', kind: 'roster', setup }
      expect(coach.apply(roster).problems).deep.equals([])
      await coach.flush()
      return roster
    }

    it('keeps a bench player the home coach added and scores the visitors default', async function () {
      const store = new HashedLineupStore()
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options,
        requireCurrentSetup: true
      })
      const blind = setupOf(session.state)
      expect(
        session.apply({
          type: 'lineup',
          kind: 'roster',
          setup: blind,
          unseen: ['away'],
          confirmed: ['home']
        }).problems
      ).deep.equals([])
      await session.flush()
      const before = store.lineups
      await coachPosts(store, addHomeBench)
      const read = readLineups(
        {
          plays: [...store.plays.values()].map(row => row.play),
          currentPlay: store.current
        },
        context
      )
      expect(store.lineups).equals(lineupsDigest(read.sides, read.bench))
      expect(lineupsDigest(read.sides)).equals(before)
      expect(store.lineups).not.equals(before)
      const server = setupOf((await open(store)).session.state)
      const bench = server.sides.home.players.find(
        id => !blind.sides.home.players.includes(id)
      )
      expect(bench).a('number')
      const shown = setupOf(session.state)
      reverseAway(shown)
      expect(
        session.apply({
          type: 'lineup',
          kind: 'roster',
          setup: shown,
          confirmed: ['away'],
          shown: true
        }).problems
      ).deep.equals([])
      expect(session.apply(ball).problems).deep.equals([])
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      expect(session.state.gameData.players[bench!].fullName).equals(
        'Home Bench'
      )
      expect(session.state.liveData.boxscore.teams.home.players).includes(bench)
      expect(setupOf(session.state).sides.home.battingOrder).deep.equals(
        server.sides.home.battingOrder
      )
      expect(setupOf(session.state).sides.away.battingOrder).deep.equals(
        shown.sides.away.battingOrder
      )
      expect(
        session.state.liveData.plays.currentPlay?.matchup.batter.id
      ).equals(shown.sides.away.battingOrder[0])
      const stored = (await open(store)).session
      expect(stored.state.gameData.players[bench!].fullName).equals(
        'Home Bench'
      )
      expect(stored.state.liveData.boxscore.teams.home.players).includes(bench)
      expect(setupOf(stored.state).sides.away.battingOrder).deep.equals(
        shown.sides.away.battingOrder
      )
    })

    it('keeps the home bench player when the visitors default leads off with a placeholder', async function () {
      const store = new HashedLineupStore()
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options,
        requireCurrentSetup: true
      })
      const blind = setupOf(session.state)
      expect(
        session.apply({
          type: 'lineup',
          kind: 'roster',
          setup: blind,
          unseen: ['away'],
          confirmed: ['home']
        }).problems
      ).deep.equals([])
      await session.flush()
      await coachPosts(store, addHomeBench)
      const server = setupOf((await open(store)).session.state)
      const bench = server.sides.home.players.find(
        id => !blind.sides.home.players.includes(id)
      )
      expect(bench).a('number')
      const shown = setupOf(session.state)
      const draft = {
        gameData: { teams: TEAMS, players: shown.players },
        liveData: { boxscore: { teams: shown.sides } },
        meta: { tagOrder: shown.tagOrder }
      }
      const guest = addPlayer(draft, 'away', 9000000, 'Guest', '0')
      expect(guest).not.equals(bench)
      const order = [...shown.sides.away.battingOrder]
      order[0] = guest
      shown.sides.away.battingOrder = order
      expect(
        session.apply({
          type: 'lineup',
          kind: 'roster',
          setup: shown,
          confirmed: ['away'],
          shown: true
        }).problems
      ).deep.equals([])
      expect(session.apply(ball).problems).deep.equals([])
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      const lead = setupOf(session.state).sides.away.battingOrder[0]
      expect(lead).not.equals(bench)
      expect(session.state.gameData.players[lead].fullName).equals('Guest')
      expect(session.state.gameData.players[bench!].fullName).equals(
        'Home Bench'
      )
      expect(session.state.liveData.boxscore.teams.home.players).includes(bench)
      expect(
        session.state.liveData.boxscore.teams.away.battingOrder
      ).not.includes(bench)
      expect(
        session.state.liveData.plays.currentPlay?.matchup.batter.id
      ).equals(lead)
      const stored = (await open(store)).session
      expect(stored.state.gameData.players[bench!].fullName).equals(
        'Home Bench'
      )
      expect(stored.state.liveData.plays.currentPlay?.matchup.batter.id).equals(
        lead
      )
      expect(stored.state.gameData.players[lead].fullName).equals('Guest')
    })

    it('keeps a courtesy runner on base when the in-flight pitch was built before him', async function () {
      const store = new HashedLineupStore()
      const scored = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options
      })
      expect(
        scored.apply({ type: 'result', eventType: 'single' }).problems
      ).deep.equals([])
      await scored.flush()
      await coachPosts(store, addAwayBench)
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options
      })
      const onFirst = baseIds(session.state)[0]
      const bench = session.state.liveData.boxscore.teams.away.players.find(
        id => session.state.gameData.players[id]?.fullName === 'Away Bench'
      )
      expect(onFirst).a('number')
      expect(bench).a('number')
      expect(bench).not.equals(onFirst)
      const order = [...setupOf(session.state).sides.away.battingOrder]
      const defense = setupOf(session.state).sides.away.defense
      const before = store.lineups
      expect(session.apply(ball).problems).deep.equals([])
      const coach = (await open(store)).session
      const runner: ScoringAction = {
        type: 'lineup',
        kind: 'runner',
        side: 'away',
        base: '1B',
        player: bench!
      }
      expect(coach.apply(runner).problems).deep.equals([])
      await coach.flush()
      const read = readLineups(
        {
          plays: [...store.plays.values()].map(row => row.play),
          currentPlay: store.current
        },
        context
      )
      expect(lineupsDigest(read.sides, read.bench)).equals(before)
      expect(store.lineups).equals(
        lineupsDigest(read.sides, read.bench, read.courtesy)
      )
      expect(store.lineups).not.equals(before)
      expect(read.courtesy).length(1)
      expect([
        ...read.sides.away.changes,
        ...read.sides.home.changes
      ]).deep.equals([])
      expect(setupOf(session.state).sides.away.battingOrder).deep.equals(order)
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      expect(baseIds(session.state)[0]).equals(bench)
      expect(session.state.gameData.players[bench!].fullName).equals(
        'Away Bench'
      )
      expect(setupOf(session.state).sides.away.battingOrder).deep.equals(order)
      expect(setupOf(session.state).sides.away.defense).deep.equals(defense)
      expect(session.state.liveData.plays.currentPlay?.count).includes({
        balls: 1,
        strikes: 0
      })
      const stored = (await open(store)).session
      expect(baseIds(stored.state)[0]).equals(bench)
      expect(stored.state.gameData.players[bench!].fullName).equals(
        'Away Bench'
      )
      expect(stored.state.liveData.plays.currentPlay?.count).includes({
        balls: 1,
        strikes: 0
      })
    })

    it('keeps the chosen next batter at the plate when the in-flight pitch was built before that save', async function () {
      const store = new HashedLineupStore()
      const session = await ScoringSession.open(store, 'g1', context, {
        ...new Clock().options
      })
      const closePlay: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
      for (let walks = 0; walks < 3; walks++) {
        for (let thrown = 0; thrown < 4; thrown++)
          expect(session.apply(ball).problems).deep.equals([])
        expect(session.apply(closePlay).problems).deep.equals([])
      }
      expect(
        session.apply({
          type: 'lineup',
          kind: 'battingOrder',
          side: 'away',
          order: [4, 1, 2, 3, 5, 6, 7, 8, 9]
        }).problems
      ).deep.equals([])
      await session.flush()
      expect(session.state.liveData.linescore.offense.batter?.id).equals(4)
      expect(session.apply(ball).problems).deep.equals([])
      const other = (await open(store)).session
      for (let thrown = 0; thrown < 3; thrown++)
        expect(other.apply(strike).problems).deep.equals([])
      expect(other.apply(closePlay).problems).deep.equals([])
      await other.flush()
      expect(other.state.awaitingBatter?.duePlayerId).equals(1)
      const before = store.lineups
      const storedGame = (): {
        plays: GumboPlay[]
        currentPlay: CurrentPlay | null
      } => ({
        plays: [...store.plays.values()].map(row => row.play),
        currentPlay: store.current
      })
      const readBefore = readLineups(storedGame(), context)
      const server = setupOf(other.state)
      const coach = (await open(store)).session
      const chosen = 5
      expect(
        coach.apply({
          type: 'lineup',
          kind: 'roster',
          setup: setupOf(coach.state),
          nextBatter: chosen
        }).problems
      ).deep.equals([])
      await coach.flush()
      const read = readLineups(storedGame(), context)
      expect(readBefore.due?.awaiting).equals(true)
      expect(read.due).deep.equals({
        awaiting: false,
        player: {
          gumboId: chosen,
          name: session.state.gameData.players[chosen].fullName,
          jersey: session.state.gameData.players[chosen].jersey
        }
      })
      expect(lineupsDigest(read.sides, read.bench, read.courtesy)).equals(
        lineupsDigest(readBefore.sides, readBefore.bench, readBefore.courtesy)
      )
      expect(store.lineups).equals(
        lineupsDigest(read.sides, read.bench, read.courtesy, read.due)
      )
      expect(store.lineups).not.equals(before)
      const after = setupOf((await open(store)).session.state)
      expect(after.sides.away.battingOrder).deep.equals(
        server.sides.away.battingOrder
      )
      expect(after.sides.away.defense).deep.equals(server.sides.away.defense)
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      expect(session.state.liveData.linescore.offense.batter?.id).equals(chosen)
      expect(session.state.liveData.plays.currentPlay?.count).includes({
        balls: 1,
        strikes: 0
      })
      const stored = (await open(store)).session
      expect(stored.state.liveData.linescore.offense.batter?.id).equals(chosen)
      expect(stored.state.liveData.plays.currentPlay?.count).includes({
        balls: 1,
        strikes: 0
      })
    })

    it('replays a roster saved from the sheet over the coach order', async function () {
      const store = new LineupStore()
      const { session } = await open(store)
      const blind = setupOf(session.state)
      const placeholder: ScoringAction = {
        type: 'lineup',
        kind: 'roster',
        setup: blind,
        unseen: ['away'],
        confirmed: ['home']
      }
      expect(session.apply(placeholder).problems).deep.equals([])
      await session.flush()
      const coachRoster = await coachSaves(store, swapAwayLeadoff)
      const sheet = setupOf(session.state)
      reverseAway(sheet)
      const roster: ScoringAction = {
        type: 'lineup',
        kind: 'roster',
        setup: sheet,
        confirmed: ['away', 'home']
      }
      expect(session.apply(roster).problems).deep.equals([])
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.rebases).equals(1)
      expect(session.problem).equals(null)
      expect(session.actions).deep.equals([placeholder, coachRoster, roster])
      expect(setupOf(session.state).sides.away.battingOrder).deep.equals(
        sheet.sides.away.battingOrder
      )
    })

    it('puts an undo of its own saved pitch under the coach’s change', async function () {
      const store = new LineupStore()
      const { session } = await open(store)
      session.apply(ball)
      session.apply(strike)
      await session.flush()
      const roster = await coachSaves(store, swapLeadoff)
      session.undo()
      session.apply(ball)
      await session.flush()
      expect(session.actions).deep.equals([ball, roster, ball])
      expect((await open(store)).session.actions).deep.equals([
        ball,
        roster,
        ball
      ])
    })

    it('keeps trying, never read-only, while the lineups keep moving', async function () {
      const store = new LineupStore()
      const { session, clock } = await open(store)
      const load = store.load.bind(store)
      store.load = async () => {
        const read = await load()
        store.lineups = `${store.lineups}+`
        return read
      }
      store.lineups = 'moved'
      session.apply(ball)
      await session.flush()
      expect(store.refused).equals(4)
      expect(session.readOnly).equals(false)
      expect(session.problem).equals(
        'Somebody else changed the lineups since this game was read'
      )
      expect(session.actions).deep.equals([ball])
      expect(clock.waiting.map(entry => entry.ms)).deep.equals([1000])
      store.load = load
      await clock.tick()
      expect(session.problem).equals(null)
      expect(session.pending).equals(0)
    })

    it('goes read-only when the read it takes up cannot be read back', async function () {
      const store = new LineupStore()
      const { session } = await open(store)
      session.apply(ball)
      await session.flush()
      store.lineups = 'moved'
      const load = store.load.bind(store)
      store.load = async () => {
        throw new HttpError('forbidden', 'Not yours')
      }
      session.apply(strike)
      await session.flush()
      expect(session.readOnly).equals(true)
      expect(session.problem).equals('Not yours')
      store.load = load
    })
  })

  it('syncs to the log a screen keeps, undoing back to where they agree', async function () {
    const { session } = await open()
    expect(session.sync([ball, strike, ball])).deep.equals([])
    expect(session.actions).length(3)
    session.sync([ball, ball])
    expect(session.actions).deep.equals([ball, ball])
    expect(session.state.liveData.linescore.balls).equals(2)
    const problems = session.sync([
      ball,
      ball,
      { type: 'fieldingPlay', fielders: [F.SS], error: F.SS }
    ])
    expect(problems[0].message).equals('No error is waiting to be charged')
  })

  it('refuses an action the game cannot take without logging it', async function () {
    const { session } = await open()
    const refused = session.apply({ type: 'gameFlow', kind: 'closePlay' })
    expect(refused.problems[0].message).equals('The play is not decided yet')
    expect(session.actions).length(0)
  })

  it('says when saved actions no longer apply', async function () {
    const store = new FakeStore()
    const { session } = await open(store)
    session.apply(ball)
    await session.flush()
    const broken = JSON.parse(JSON.stringify(store.current)) as {
      teamStation: { actions: unknown[] }
    }
    broken.teamStation.actions.push({
      type: 'fieldingPlay',
      fielders: [F.SS],
      error: F.SS
    })
    store.current = broken as unknown as CurrentPlay
    const again = await open(store)
    expect(again.session.problem).includes('could not be read back')
    expect(again.session.actions).length(1)
  })

  it('shows a game it could not read back in full and never writes to it', async function () {
    const store = new FakeStore()
    const { session } = await open(store)
    for (const action of [strike, strike, strike, ball, ball])
      session.apply(action)
    await session.flush()
    expect([...store.plays.keys()]).deep.equals([0])
    // The first play's log now holds an action that no longer applies, so
    // neither it nor anything after it can be read back.
    const first = store.plays.get(0)!.play as unknown as {
      teamStation: { actions: unknown[] }
    }
    first.teamStation.actions.unshift({
      type: 'fieldingPlay',
      fielders: [F.SS],
      error: F.SS
    })
    const stored = JSON.stringify(await store.load())
    const posts = store.posts.length
    const { session: shown } = await open(store)
    const message = shown.problem!
    expect(message).match(/^Some saved plays could not be read back: /)
    expect(shown.readOnly).equals(true)
    expect(shown.pending).equals(0)
    expect(shown.removals).deep.equals([])
    const refused = [{ code: 'notNow', message }]
    expect(shown.apply(ball).problems).deep.equals(refused)
    expect(shown.undo().problems).deep.equals(refused)
    expect(shown.sync([ball])).deep.equals(refused)
    await shown.flush()
    expect(store.posts).length(posts)
    expect(JSON.stringify(await store.load())).equals(stored)
  })

  it('never writes or removes a play it did not score', async function () {
    const store = new FakeStore()
    store.plays.set(0, {
      id: 'evt_imported',
      play: {
        about: {
          atBatIndex: 0,
          inning: 1,
          halfInning: 'top',
          isComplete: true
        },
        result: { eventType: 'strikeout', awayScore: 0, homeScore: 0 },
        count: { outs: 1 }
      } as unknown as GumboPlay
    })
    const { session } = await open(store)
    expect(session.state.meta.derived).equals(true)
    expect(session.state.liveData.plays.currentPlay!.about.atBatIndex).equals(1)
    session.apply(ball)
    await session.flush()
    expect(store.posts[0].remove).deep.equals([])
    expect(store.idOf(0)).equals('evt_imported')
  })

  it('shows a tag put on a play it did not score', async function () {
    const store = new FakeStore()
    store.plays.set(0, {
      id: 'evt_imported',
      play: {
        about: {
          atBatIndex: 0,
          inning: 1,
          halfInning: 'top',
          isComplete: true
        },
        result: { eventType: 'strikeout', awayScore: 0, homeScore: 0 },
        count: { outs: 1 }
      } as unknown as GumboPlay
    })
    const { session } = await open(store)
    const [target] = session.historyTargets
    expect(target.atBatIndex).equals(0)
    expect(target.tag ?? null).equals(null)
    expect(session.setEventTag(target.id, 'great pitch')).equals(true)
    const [tagged] = session.historyTargets
    expect(tagged.id).equals(target.id)
    expect(tagged.tag).equals('great pitch')
    expect(session.pending).equals(0)
  })

  it('uses real timers and the clock when none are given', async function () {
    const store = new FakeStore()
    const session = await ScoringSession.open(store, 'g1', context)
    session.apply(ball)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(store.posts).length(1)
    expect(session.pending).equals(0)
  })
  it('undoes and syncs from the newest play it finished, to the same game as a replay from the start', async function () {
    const { session } = await open()
    const walk = [ball, ball, ball, ball, close]
    const log = Array.from({ length: 30 }, (_, index) =>
      index % 3 === 0 ? walk : out
    ).flat()
    applyAll(session, [...log, ball, strike])
    // Scoring state excludes opaque annotations and times: a play an Undo
    // reopens keeps the time it ended, as it always has.
    const seen = (from: ScoringSession): string => {
      const { plays, current } = from.picture()
      const timeless = (play: { about: object } | null): unknown =>
        play == null
          ? null
          : { ...play, about: { ...play.about, startTime: 0, endTime: 0 } }
      return JSON.stringify(
        [
          from.state,
          [...plays].map(([index, play]) => [index, timeless(play)]),
          timeless(current)
        ],
        (key, value) => (key === 'tagTargets' ? undefined : value)
      )
    }
    const replayed = async (actions: ScoringAction[]): Promise<string> => {
      const fresh = (await open()).session
      applyAll(fresh, actions)
      return seen(fresh)
    }
    // Back across plays it finished, one step at a time.
    for (let step = 1; step <= 9; step++) {
      session.undo()
      expect(session.actions).length(log.length + 2 - step)
      expect(seen(session)).equals(
        await replayed([...log, ball, strike].slice(0, log.length + 2 - step))
      )
    }
    // A screen's shorter log, then its longer one again.
    session.sync(log.slice(0, 40))
    expect(seen(session)).equals(await replayed(log.slice(0, 40)))
    session.sync(log)
    expect(seen(session)).equals(await replayed(log))
  })

  it('folds only the plays completed since it last folded, as folding them all again would', async function () {
    const store = new FakeStore()
    const { session } = await open(store)
    // What the session folds, and the same folded again from nothing.
    const check = (): number => {
      const before = PlayFolder.steps
      const picture = session.picture()
      const steps = PlayFolder.steps - before
      // Its caches, emptied for the second fold and put back after.
      const inner = session as unknown as {
        folded: unknown
        foldedPlays: unknown
      }
      const held = { ...inner }
      inner.folded = null
      inner.foldedPlays = null
      const again = session.picture()
      inner.folded = held.folded
      inner.foldedPlays = held.foldedPlays
      expect(JSON.stringify([...picture.plays])).equals(
        JSON.stringify([...again.plays])
      )
      expect(JSON.stringify(picture.current)).equals(
        JSON.stringify(again.current)
      )
      return steps
    }
    const walk = [ball, ball, ball, ball, close]
    const bench: ScoringAction = {
      type: 'lineup',
      kind: 'addPlayer',
      player: 19,
      side: 'away',
      name: 'Away Bench'
    }
    const sub: ScoringAction = {
      type: 'lineup',
      kind: 'substitute',
      side: 'away',
      player: 19,
      replaces: 2
    }
    const log = [
      ...Array.from({ length: 24 }, (_, index) =>
        index % 2 === 0 ? walk : out
      ).flat(),
      bench,
      ball,
      sub,
      ...out,
      ...walk,
      ...out
    ]
    const most: number[] = []
    for (const action of log) {
      expect(session.apply(action).problems).deep.equals([])
      const steps = check()
      // A change of players folds the game again; nothing else does.
      if (action !== bench && action !== sub) most.push(steps)
    }
    expect(Math.max(...most)).lessThan(4)
    // A player renamed changes every play he was in, so all are folded again.
    const renamed = setupOf(session.state)
    renamed.players[2] = { ...renamed.players[2], fullName: 'Renamed Two' }
    expect(
      session.apply({ type: 'lineup', kind: 'roster', setup: renamed }).problems
    ).deep.equals([])
    expect(session.state.gameData.players[2].fullName).equals('Renamed Two')
    expect(check()).greaterThan(20)
    // Including the plays he was in before.
    const first = [...session.picture().plays.values()].find(play =>
      JSON.stringify(play).includes('Renamed Two')
    )
    expect(first?.about.atBatIndex).lessThan(5)
    // Back across plays it finished, and on again.
    for (let step = 0; step < 12; step++) {
      session.undo()
      check()
    }
    expect(session.sync(log)).deep.equals([])
    check()
    session.apply({ type: 'lineup', kind: 'roster', setup: renamed })
    check()
    // Another scorer's pitch, read again, folds as the server holds it.
    await session.flush()
    const other = (await open(store)).session
    other.apply(ball)
    await other.flush()
    expect(await session.reload()).equals(true)
    check()
    session.apply(ball)
    expect(check()).lessThan(4)
  })

  it('folds the game once per change, however often it is asked', async function () {
    const { session } = await open()
    applyAll(session, [...out, ...out, ball])
    const first = session.picture()
    const steps = PlayFolder.steps
    expect(session.picture()).equals(first)
    expect(session.pending).greaterThan(0)
    expect(PlayFolder.steps).equals(steps)
    session.apply(strike)
    const next = session.picture()
    expect(next).not.equals(first)
    expect(next.current).not.deep.equals(first.current)
  })

  describe('a game swapped under it', function () {
    /** The server after a swap: the record on its new sides, and a context. */
    class SwappingStore extends FakeStore {
      context: SessionContext | undefined
      staleOnce = false

      override async load(): Promise<StoredGame> {
        const stored = await super.load()
        return this.context == null
          ? stored
          : { ...stored, context: this.context }
      }

      override async save(
        gameId: string,
        change: SaveChange
      ): Promise<StoredGame> {
        if (this.staleOnce) {
          this.staleOnce = false
          throw new HttpError('conflict', 'Somebody else changed the lineups', {
            stale: true
          })
        }
        return await super.save(gameId, change)
      }

      swap(): void {
        this.current = {
          ...this.current!,
          teamStation: (this.current as { teamStation?: unknown }).teamStation
        }
        this.context = {
          ...context,
          teams: { home: TEAMS.away, away: TEAMS.home },
          setup: {
            ...context.setup,
            sides: {
              home: context.setup.sides.away,
              away: context.setup.sides.home
            }
          }
        }
      }
    }
    const roster: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(game()),
      confirmed: ['away', 'home']
    }

    it('reloads on the context its store gives, and keeps it', async function () {
      const store = new SwappingStore()
      const { session } = await open(store)
      session.apply(roster)
      await session.flush()
      store.swap()
      expect(await session.reload()).equals(true)
      expect(session.readOnly).equals(false)
      expect(session.state.gameData.teams.home.id).equals(TEAMS.away.id)
      expect(session.state.liveData.linescore.offense.batter?.id).equals(10)
      // The store gives no context on the next read: the one it gave holds.
      store.context = undefined
      await session.reload()
      expect(session.readOnly).equals(false)
      expect(session.state.gameData.teams.home.id).equals(TEAMS.away.id)
    })

    it('reloads on the context it was opened with when its store gives none, its record read by team', async function () {
      const store = new SwappingStore()
      const { session } = await open(store)
      session.apply(roster)
      await session.flush()
      store.swap()
      store.context = undefined
      await session.reload()
      expect(session.state.gameData.teams.home.id).equals(TEAMS.home.id)
      expect(session.problem).equals(null)
      expect(session.readOnly).equals(false)
    })

    it('rebases on the context its store gives after a stale save, dropping its own actions from before the swap', async function () {
      const store = new SwappingStore()
      const { session } = await open(store)
      session.apply(roster)
      await session.flush()
      store.swap()
      store.staleOnce = true
      expect(session.apply(ball).problems).deep.equals([])
      await session.flush()
      expect(session.readOnly).equals(false)
      expect(session.state.gameData.teams.home.id).equals(TEAMS.away.id)
      // The ball was thrown at the old sides: it is not put back, and the
      // scorer is told.
      expect(session.problem).equals(
        'Home and away were swapped, so a change not yet saved before the swap was not kept.'
      )
      expect(store.current?.playEvents).deep.equals([])
      expect(session.state.liveData.linescore.offense.batter?.id).equals(10)
    })
  })
})

const walk: ScoringAction[] = [
  ball,
  ball,
  ball,
  ball,
  { type: 'gameFlow', kind: 'closePlay' }
]

describe('the ids a scoring session gives its plays and events', function () {
  const idsIn = (documents: TagDocument[]): string[] =>
    documents.map(tagMetadata).flatMap(({ play, events }) => [
      // A play in progress has none of its own yet.
      ...(play == null ? [] : [play.id]),
      ...events.map(event => event.id)
    ])
  const idsOf = (session: ScoringSession): string[] => {
    const { plays, current } = session.picture()
    return idsIn([...plays.values(), ...(current == null ? [] : [current])])
  }
  const form = new RegExp(
    `^(${uuidAfter('tag_').source.slice(1, -1)})_[1-9][0-9]*$`
  )
  /** What each of `ids` begins with, once each. */
  const stems = (ids: string[]): string[] => [
    ...new Set(
      ids.map(id => {
        expect(id).match(form)
        return form.exec(id)![1]
      })
    )
  ]
  const apply = (session: ScoringSession, actions: ScoringAction[]): void => {
    for (const action of actions)
      expect(session.apply(action).problems).deep.equals([])
  }
  const distinct = (ids: string[]): void => {
    expect(ids).length.greaterThan(0)
    expect(new Set(ids).size).equals(ids.length)
  }

  it('begins all of one session alike and no two sessions, also of one game', async () => {
    const { session: first, store } = await open()
    apply(first, [...walk, ...walk, ball])
    const ours = idsOf(first)
    distinct(ours)
    expect(stems(ours)).has.length(1)
    await first.flush()

    // The same game opened again, and once more beside it, as in two tabs.
    const opened = await Promise.all([open(store), open(store)])
    const added = opened.map(({ session }) => {
      expect(idsOf(session)).deep.equals(ours)
      apply(session, [ball, strike])
      return idsOf(session).filter(id => !ours.includes(id))
    })
    // A game that is only practised.
    const practice = ScoringSession.start(new FakeStore(), 'g1', game())
    apply(practice, walk)
    const all = [ours, ...added, idsOf(practice)]
    distinct(all.flat())
    expect(new Set(all.flatMap(stems)).size).equals(4)
  })

  it('never gives an id an Undo removed to another play or event', async () => {
    const { session } = await open()
    const seen = new Set<string>()
    const removed = new Set<string>()
    for (const actions of [[ball, strike], walk, [ball], walk, [strike]]) {
      apply(session, actions)
      const held = idsOf(session)
      distinct(held)
      for (const id of held) {
        expect(removed.has(id), id).equals(false)
        seen.add(id)
      }
      while (session.actions.length > 0) session.undo()
      const left = new Set(idsOf(session))
      for (const id of seen) if (!left.has(id)) removed.add(id)
    }
    expect(removed.size).greaterThan(10)
  })

  it('gives no id twice in a rebase that holds plays of two sessions', async () => {
    const store = new LineupStore()
    const { session: theirs } = await open(store)
    apply(theirs, [...walk, ...walk])
    await theirs.flush()
    const { session: ours } = await open(store)
    apply(ours, [...walk, ball])
    apply(theirs, [...walk, strike])
    store.moveTo = 'theirs'
    await theirs.flush()
    await ours.flush()
    expect(ours.rebases).equals(1)
    expect(ours.pending).equals(0)
    const held = idsOf(ours)
    distinct(held)
    expect(stems(held).length).greaterThan(1)
    apply(ours, [ball])
    await ours.flush()
    distinct(idsOf(ours))
    const read = await store.load()
    distinct(
      idsIn([
        ...read.plays,
        ...(read.currentPlay == null ? [] : [read.currentPlay])
      ])
    )
  })

  it('keeps the ids earlier versions stored', async () => {
    const { session: writer, store } = await open()
    apply(writer, [...walk, ball, strike])
    await writer.flush()
    const made = idsOf(writer)
    const old = made.map((_id, at) =>
      at % 2 === 0
        ? `tag_lz1_${at}_abc`
        : `tag_00000000-0000-4000-8000-${String(at).padStart(12, '0')}`
    )
    const renamed = <T>(document: T): T =>
      JSON.parse(
        made.reduce(
          (text, id, at) => text.replaceAll(`"${id}"`, `"${old[at]}"`),
          JSON.stringify(document)
        )
      ) as T
    for (const row of store.plays.values()) row.play = renamed(row.play)
    store.current = renamed(store.current)

    const { session } = await open(store)
    expect(idsOf(session)).deep.equals(old)
    apply(session, [ball])
    expect(idsOf(session).slice(0, old.length)).deep.equals(old)
    session.undo()
    expect(idsOf(session)).deep.equals(old)
    apply(session, [strike])
    await session.flush()
    expect(idsOf((await open(store)).session).slice(0, old.length)).deep.equals(
      old
    )
  })
})

describe('a scoring session without a secure source', function () {
  const unmade = (run: () => unknown): void => {
    expect(run).throws(SecureRandomUnavailable)
  }

  it('opens a game whose every identity is stored, and not one with a play that has none', async () => {
    const { session: writer, store } = await open()
    for (const action of [ball, strike]) writer.apply(action)
    await writer.flush()
    await withSecureSource(refusingSource, async () => {
      const { session } = await open(store)
      expect(session.actions).deep.equals(writer.actions)
    })
    delete (store.current as { tagTargets?: unknown }).tagTargets
    await withSecureSource(refusingSource, async () => {
      const refused = await open(store).then(
        () => undefined,
        (error: unknown) => error
      )
      expect(refused).instanceOf(SecureRandomUnavailable)
    })
    expect((await open(store)).session.actions).deep.equals(writer.actions)
  })

  it('leaves the game as it was when no change can be identified, and takes the same change after', async () => {
    const { session, store } = await open()
    session.apply(ball)
    await session.flush()
    const held = (): string =>
      JSON.stringify([
        session.actions,
        session.state.liveData.linescore,
        [...session.picture().plays],
        session.picture().current,
        session.pending,
        store.posts.length
      ])
    const before = held()
    await withSecureSource(refusingSource, async () => {
      unmade(() => session.apply(strike))
      unmade(() => session.undo())
      unmade(() => session.sync([ball, strike]))
      unmade(() => session.sync([]))
      await session.flush()
    })
    expect(held()).equals(before)

    expect(session.apply(strike).problems).deep.equals([])
    expect(session.sync([ball, strike, ball])).deep.equals([])
    expect(session.undo().problems).deep.equals([])
    await session.flush()
    expect(session.actions).deep.equals([ball, strike])
    expect((await open(store)).session.actions).deep.equals([ball, strike])
  })

  it('takes a change whole and saves it, or not at all, wherever the source gives out', async () => {
    let refused = 0
    for (let draws = 0; draws <= 4; draws++) {
      const { session, store } = await open()
      await withSecureSource(sourceFor(draws), () => {
        try {
          session.sync([ball, strike])
        } catch (error: unknown) {
          expect(error).instanceOf(SecureRandomUnavailable)
          refused++
          expect(session.actions, `${draws} draws`).deep.equals([])
          expect(session.picture().current?.playEvents ?? []).deep.equals([])
          expect(session.pending).equals(0)
        }
      })
      const held = [...session.actions]
      await session.flush()
      expect((await open(store)).session.actions, `${draws} draws`).deep.equals(
        held
      )
    }
    expect(refused).equals(2)
  })

  it('takes a long sentence whole or not at all, wherever the source gives out', async () => {
    const walks = Array.from({ length: 10 }, () => walk).flat()
    const held: number[] = []
    for (let draws = 0; draws <= 3; draws++) {
      const { session, store } = await open()
      await withSecureSource(sourceFor(draws), () => {
        try {
          session.sync(walks)
        } catch (error: unknown) {
          expect(error).instanceOf(SecureRandomUnavailable)
          expect(session.actions, `${draws} draws`).deep.equals([])
        }
      })
      held.push(session.actions.length)
      await session.flush()
      expect((await open(store)).session.actions, `${draws} draws`).deep.equals(
        session.actions
      )
    }
    // One for the ids of its plays and events, one for the change itself.
    expect(held).deep.equals([0, 0, walks.length, walks.length])
  })

  it('puts every play of a stale save back and saves it', async () => {
    const store = new LineupStore()
    const { session } = await open(store)
    const scored = Array.from({ length: 12 }, () => walk).flat()
    for (const action of scored)
      expect(session.apply(action).problems).deep.equals([])
    store.lineups = 'theirs'
    await withSecureSource(refusingSource, async () => {
      await session.flush()
    })
    expect(store.refused).equals(1)
    expect(session.rebases).equals(1)
    expect(session.problem).equals(null)
    expect(session.pending).equals(0)
    expect(session.actions).deep.equals(scored)
    expect((await open(store)).session.actions).deep.equals(scored)
  })

  it('keeps every play of a stale save whose read needs an id, says why, and saves them once one can be made', async () => {
    const store = new LineupStore()
    const { session, clock } = await open(store)
    for (const action of walk) session.apply(action)
    await session.flush()
    // A play stored before plays carried ids.
    delete (store.plays.get(0)!.play as { tagTargets?: unknown }).tagTargets
    const scored = Array.from({ length: 12 }, () => walk).flat()
    for (const action of scored.slice(walk.length))
      expect(session.apply(action).problems).deep.equals([])
    const pending = session.pending
    expect(pending).greaterThan(8)
    store.lineups = 'theirs'
    await withSecureSource(refusingSource, async () => {
      await session.flush()
      expect(store.refused).equals(1)
      expect(session.actions).deep.equals(scored)
      expect(session.pending).equals(pending)
      expect(session.problem).equals(NO_SECURE_SOURCE_MESSAGE)
    })
    // The retry it set itself, with nothing more scored.
    await clock.tick()
    await session.flush()
    expect(session.problem).equals(null)
    expect(session.pending).equals(0)
    expect(session.actions).deep.equals(scored)
    expect((await open(store)).session.actions).deep.equals(scored)
  })

  it('leaves a play open that would close by itself, and closes it after', async () => {
    const { session: writer, store } = await open()
    const struckOut = [strike, strike, strike]
    for (const action of struckOut) writer.apply(action)
    await writer.flush()
    const { session } = await open(store)
    const closed = [
      ...session.actions,
      { type: 'gameFlow', kind: 'closePlay' } as const
    ]
    await withSecureSource(refusingSource, () => {
      unmade(() => session.sync(closed))
    })
    expect(session.actions).deep.equals(struckOut)
    expect(session.pending).equals(0)
    expect(session.sync(closed)).deep.equals([])
    await session.flush()
    expect((await open(store)).session.actions).deep.equals(closed)
  })

  it('compares an earlier state with the game without an id of its own', async () => {
    const { session } = await open()
    session.apply(ball)
    const { session: other } = await open()
    other.apply(strike)
    await withSecureSource(refusingSource, () => {
      const [target] = session.historyTargetsFor(other.state)
      expect(target).not.equals(undefined)
      expect(target.id).not.equals(session.historyTargets[0].id)
    })
  })
})

describe('a scoring session that waits only for a pitcher (U15)', function () {
  const fielding = (positions: readonly Position[]): SessionContext => {
    const setup = setupOf(game())
    for (const position of POSITIONS)
      if (!positions.includes(position))
        setup.sides.home.defense[position] = null
    return { gamePk: 'g1', teams: TEAMS, setup }
  }

  it('takes a pitch with only a pitcher on the field', async () => {
    const session = await ScoringSession.open(
      new FakeStore(),
      'g1',
      fielding(['P']),
      { ...new Clock().options, requireCurrentSetup: true }
    )
    expect(session.apply(ball).problems).deep.equals([])
    expect(session.state.liveData.linescore.balls).equals(1)
  })

  it('refuses a pitch with nobody on the mound', async () => {
    const session = await ScoringSession.open(
      new FakeStore(),
      'g1',
      fielding(['C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']),
      { ...new Clock().options, requireCurrentSetup: true }
    )
    expect(session.apply(ball).problems).deep.equals([
      { code: 'notNow', message: 'Missing pitcher' }
    ])
    expect(session.state.liveData.linescore.balls).equals(0)
  })
})

describe('a scoring session after the defense is cleared (U35)', function () {
  it('refuses every pitch until a pitcher is assigned again', async () => {
    const setup = setupOf(game())
    const pitcher = setup.sides.home.defense.P
    const session = await ScoringSession.open(
      new FakeStore(),
      'g1',
      { gamePk: 'g1', teams: TEAMS, setup },
      { ...new Clock().options, requireCurrentSetup: true }
    )
    const cleared = setupOf(game())
    for (const position of POSITIONS)
      cleared.sides.home.defense[position] = null
    expect(
      session.apply({ type: 'lineup', kind: 'roster', setup: cleared }).problems
    ).deep.equals([])
    expect(session.apply(ball).problems).deep.equals([
      { code: 'notNow', message: 'Missing pitcher' }
    ])
    expect(session.state.liveData.linescore.balls).equals(0)
    const restored = setupOf(game())
    for (const position of POSITIONS)
      restored.sides.home.defense[position] = null
    restored.sides.home.defense.P = pitcher
    expect(
      session.apply({ type: 'lineup', kind: 'roster', setup: restored })
        .problems
    ).deep.equals([])
    expect(session.apply(ball).problems).deep.equals([])
    expect(session.state.liveData.linescore.balls).equals(1)
  })
})

/**
 * A store that holds a save on the device before the server answers it, as
 * a phone's queue does: it says so at once (`SaveHandoff.taken`), and holds
 * the answer until `answer` is called, or answers from the device once the
 * session lets the save go.
 */
class HandingStore extends FakeStore {
  held: Array<{
    change: SaveChange
    answer: (failure?: HttpError) => void
    released: boolean
  }> = []

  override async save(
    gameId: string,
    change: SaveChange,
    handoff?: SaveHandoff
  ): Promise<StoredGame> {
    let answer!: (failure?: HttpError) => void
    const answered = new Promise<HttpError | undefined>(resolve => {
      answer = resolve
    })
    const entry = { change, answer, released: false }
    this.held.push(entry)
    handoff?.taken()
    const released = handoff?.release.then(() => {
      entry.released = true
    })
    const failure = await Promise.race([answered, released])
    if (failure != null) {
      this.posts.push(JSON.parse(JSON.stringify(change)) as SaveChange)
      throw failure
    }
    return await super.save(gameId, change)
  }
}

describe('a scoring session handing its saves to a store that keeps them', function () {
  /** Lets the promises queued so far run. */
  const turn = async (): Promise<void> => {
    for (let i = 0; i < 5; i++)
      await new Promise(resolve => setImmediate(resolve))
  }

  it('is handed off once the store holds its last save, before the server answers, and still takes the answer when it comes', async function () {
    const { session, store } = await open(new HandingStore())
    session.apply(ball)
    let handed = false
    const handing = session.handedOff().then(() => {
      handed = true
    })
    await turn()
    expect(handed, 'handed off before any answer').equals(true)
    await handing
    expect(session.pending).equals(1)
    expect(session.unhanded).equals(0)
    const held = store as HandingStore
    expect(held.held).length(1)
    expect(held.held[0].released).equals(false)
    // The server refuses it: the session takes the refusal as before.
    held.held[0].answer(new HttpError('conflict', 'Refused by the server'))
    await session.flush()
    expect(session.problem).equals('Refused by the server')
    expect(session.state.liveData.linescore.balls).equals(0)
  })

  it('names the last scored change it shows: its own until the server answers it, none of one undone before it was saved, and the server’s after', async function () {
    const { session, store } = await open(new HandingStore())
    const held = store as HandingStore
    const before = session.observedScoringMutation
    expect(session.shownScoringMutation).deep.equals(before)
    session.apply(ball)
    const own = session.shownScoringMutation
    expect(own).not.equals(undefined)
    expect(own).not.deep.equals(before)
    await session.handedOff()
    expect(held.held[0].change.scoringMutation).deep.include({
      at: own!.at,
      id: own!.id,
      revision: own!.revision
    })
    // Out, and not answered: still its own.
    expect(session.observedScoringMutation).deep.equals(before)
    expect(session.shownScoringMutation).deep.equals(own)
    held.held[0].answer()
    await session.flush()
    const saved = session.shownScoringMutation
    // A pitch undone at once leaves nothing to save.
    session.apply(strike)
    expect(session.shownScoringMutation).not.deep.equals(saved)
    session.undo()
    expect(session.shownScoringMutation).deep.equals(saved)
    session.close()
  })

  it('names the change of a save on its way when one made behind it was undone', async function () {
    const { session, store } = await open(new HandingStore())
    const held = store as HandingStore
    session.apply(ball)
    const own = session.shownScoringMutation
    const saving = session.flush()
    await turn()
    session.apply(strike)
    expect(session.shownScoringMutation).not.deep.equals(own)
    session.undo()
    expect(session.shownScoringMutation).deep.equals(own)
    expect(await session.handedOffShown()).deep.equals(own)
    held.held[0].answer()
    await saving
    // Nothing else was ever sent.
    expect(held.held).length(1)
    expect(session.pending).equals(0)
    session.close()
  })

  for (const [why, code] of [
    ['cannot store', 'badRequest'],
    ['turns away', 'forbidden'],
    ['takes only once signed in again', 'unauthorized']
  ] as const)
    it(`answers the last change the server has when it hands over one the server ${why}`, async function () {
      const { session, store } = await open()
      session.apply(ball)
      await session.flush()
      const saved = session.shownScoringMutation
      store.fail = new HttpError(code, 'Not taken')
      session.apply(strike)
      expect(session.shownScoringMutation).not.deep.equals(saved)
      expect(await session.handedOffShown()).deep.equals(saved)
      session.close()
    })

  for (const peer of [false, true])
    it(`answers ${peer ? 'the change it was made on, never another scorer’s,' : 'its own change under the revision it went as'} when it is put back on a newer lineup while handed over`, async function () {
      const clock = new Clock()
      const at = 1_000
      const first = { at, id: 'first', revision: 0, frontier: 0 }
      let served: StoredGame = {
        plays: [],
        currentPlay: null,
        lineupsDigest: 'd0',
        scoringMutation: first
      }
      let release!: () => void
      const reading = new Promise<void>(resolve => {
        release = resolve
      })
      let reads = 0
      const sent: SaveChange[] = []
      const session = await ScoringSession.open(
        {
          load: async () => {
            if (++reads > 1) await reading
            return served
          },
          save: async (_id, change) => {
            sent.push(change)
            if (change.lineupsBase !== 'd1')
              throw new HttpError('conflict', 'The lineups changed', {
                stale: true
              })
            served = { ...served, scoringMutation: change.scoringMutation }
            return served
          }
        },
        'g1',
        context,
        clock.options
      )
      session.apply(ball)
      const shown = session.shownScoringMutation
      const saving = session.flush()
      await turn()
      expect(reads, 'the read of the newer lineup is out').equals(2)
      const handed = session.handedOffShown()
      const theirs = { at: at + 1, id: 'theirs', revision: 0, frontier: 0 }
      served = {
        ...served,
        lineupsDigest: 'd1',
        scoringMutation: peer ? theirs : first
      }
      release()
      const seen = await handed
      await saving
      if (peer) expect(seen).deep.equals(first)
      else {
        expect(seen).deep.include({ at: shown!.at, id: shown!.id, revision: 1 })
        expect(seen).deep.equals(served.scoringMutation)
        expect(sent).length(2)
      }
      session.close()
    })

  it('lets a save it holds go when changes are made behind it, so they are handed off at once too', async function () {
    const { session, store } = await open(new HandingStore())
    const held = store as HandingStore
    session.apply(ball)
    const saving = session.flush()
    await turn()
    expect(held.held).length(1)
    // A second pitch while the first save is out: not yet the store's.
    session.apply(strike)
    expect(session.unhanded).greaterThan(0)
    let handed = false
    const handing = session.handedOff().then(() => {
      handed = true
    })
    await turn()
    // The first save was let go and answered from the device; the second,
    // covering both pitches, is the store's.
    expect(held.held[0].released).equals(true)
    expect(held.held).length(2)
    expect(handed).equals(true)
    await handing
    expect(session.unhanded).equals(0)
    held.held[1].answer()
    await saving
    await session.flush()
    expect(session.pending).equals(0)
    // Both went, in order: the one let go, then the one behind it.
    expect(store.posts).length(2)
    expect((await store.load()).currentPlay?.count).deep.include({
      balls: 1,
      strikes: 1
    })
  })

  it('waits for the answer, as a flush does, from a store that keeps nothing', async function () {
    const store = new FakeStore()
    let open_!: () => void
    store.gate = new Promise<void>(resolve => {
      open_ = resolve
    })
    const { session } = await open(store)
    session.apply(ball)
    let handed = false
    const handing = session.handedOff().then(() => {
      handed = true
    })
    await turn()
    expect(handed).equals(false)
    expect(session.unhanded).equals(1)
    open_()
    await handing
    expect(session.pending).equals(0)
    // Nothing to save: handed off at once.
    await session.handedOff()
  })
})
