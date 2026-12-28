import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  batterActions,
  contextOf,
  type GameSides,
  randomFrom,
  reliefAction
} from '../../../tools/dbLoad/scoredGames'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import type { ReplayGame } from '../../common/replay/replaySource'
import type { ScoringAction } from '../../common/scoring/actions'
import { withReaderNames } from '../../common/scoring/readerNames'
import {
  ScoringSession,
  type SessionContext,
  type StoredGame
} from '../../common/scoring/session'
import type { TeamSetup } from '../../common/scoring/teamRecord'
import { deepFreeze } from '../../test/deepFreeze'
import {
  asImported,
  AWAY_PLAYERS,
  HOME_PLAYERS,
  importedThenScoredGame,
  MemoryStore,
  type Player,
  REPLAY_GAME_ID,
  REPLAY_TEAMS,
  replayContext,
  TEN_FIELDER_RULES
} from '../../test/replayGameFixture'
import { replayBoardTimeline } from '../scoreboard/boardTimeline'
import { historicalStatistics } from './historicalStatistics'
import {
  type KeptReplays,
  type Lane,
  makeKeptReplays,
  type Replay,
  wholeReplay
} from './keptReplays'
import { replayLineTimeline } from './lineTimeline'

const LANES: Lane[] = ['board', 'line', 'box', 'placeholder']

const roster = (players: Player[]): GameSides['away']['players'] =>
  players.map(({ gumboId, first, last, position }) => ({
    gumboId,
    first,
    last,
    ...(position == null ? {} : { position })
  }))
const SIDES: GameSides = {
  away: { ...REPLAY_TEAMS.away, players: roster(AWAY_PLAYERS) },
  home: { ...REPLAY_TEAMS.home, players: roster(HOME_PLAYERS) }
}

/** A game as the server reads it for a replay, and the context of it. */
interface Read {
  stored: StoredGame
  context: SessionContext
}

/** A play's record, as the tests write to it. */
interface StoredRecord {
  setupBefore: TeamSetup
  actions: ScoringAction[]
  actionTimes?: string[]
  playbackTimes?: string[]
}
const recordIn = (play: unknown): StoredRecord =>
  (play as { teamStation: StoredRecord }).teamStation

/** Another copy, as each request parses a game anew. */
const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** A scorer's session, and what the server holds after each save. */
interface Scorer {
  session: ScoringSession
  store: MemoryStore
  take: (...actions: ScoringAction[]) => Promise<Read>
  undo: (count: number) => Promise<Read>
  read: () => Read
}

async function scorer(
  store = new MemoryStore(),
  context = contextOf(REPLAY_GAME_ID, SIDES)
): Promise<Scorer> {
  let clock = Date.parse('2026-09-26T17:00:00Z')
  const session = await ScoringSession.open(store, REPLAY_GAME_ID, context, {
    now: () => new Date((clock += 1000)),
    setTimer: () => null,
    clearTimer: () => undefined
  })
  const read = (): Read =>
    copyOf({ stored: store.stored(), context: { ...context } })
  const applied = ({ problems }: { problems: unknown[] }): void => {
    expect(problems).deep.equals([])
  }
  return {
    session,
    store,
    read,
    take: async (...actions) => {
      for (const action of actions) applied(session.apply(action))
      await session.flush()
      return read()
    },
    undo: async count => {
      for (let i = 0; i < count; i++) applied(session.undo())
      await session.flush()
      return read()
    }
  }
}

/** A game of `batters` plate appearances, the same for the same seed. */
async function longGame(batters: number, seed = 7): Promise<Scorer> {
  const random = randomFrom(seed)
  const one = await scorer()
  for (let i = 0; i < batters; i++) {
    const actions = batterActions(one.session.state, random)
    if (i === 12) actions.unshift(reliefAction(one.session.state, SIDES)!)
    for (const action of actions)
      expect(one.session.apply(action).problems).deep.equals([])
  }
  await one.session.flush()
  return one
}

const PLACEHOLDERS = Object.fromEntries(
  [...AWAY_PLAYERS, ...HOME_PLAYERS].map(({ gumboId }) => [
    gumboId,
    `\u0000${gumboId}`
  ])
)

/** Whether TeamStation scored anything of a game: else nothing is replayed. */
const isScored = ({ plays, currentPlay }: StoredGame): boolean =>
  [...plays, currentPlay].some(
    play => (play as { teamStation?: unknown } | null)?.teamStation != null
  )

/** What the server reads of a game in each lane, by the functions it uses. */
function readIn(
  lane: Lane,
  { stored, context }: Read,
  replay: Replay
): unknown {
  // A row's own times, which are not the play's.
  const plays = stored.plays.map((gumbo, i) => ({
    atBatIndex: gumbo.about.atBatIndex,
    gumbo,
    startTime: new Date(i * 60_000),
    endTime: new Date(i * 60_000 + 30_000),
    awayScore: gumbo.result.awayScore ?? null,
    homeScore: gumbo.result.homeScore ?? null
  }))
  const read = {
    version: '1',
    stamp: '1',
    game: {
      start_at: new Date(0),
      homeTeam: REPLAY_TEAMS.home.name,
      awayTeam: REPLAY_TEAMS.away.name
    },
    plays,
    stored,
    context: isScored(stored) ? context : null
  }
  if (lane === 'board')
    return replayBoardTimeline(
      REPLAY_GAME_ID,
      { ...read, rows: [], names: () => 'Somebody' },
      undefined,
      replay
    )
  if (lane === 'line')
    return replayLineTimeline(REPLAY_GAME_ID, read, undefined, replay)
  const game: ReplayGame = {
    id: REPLAY_GAME_ID,
    awayTeamId: context.teams.away.id,
    homeTeamId: context.teams.home.id,
    awayTeamName: context.teams.away.name ?? '',
    homeTeamName: context.teams.home.name ?? '',
    fenceDistanceFt: context.fenceDistanceFt,
    rules: context.rules
  }
  return historicalStatistics(
    game,
    lane === 'box' ? stored : withReaderNames(stored, PLACEHOLDERS),
    replay
  )
}

/**
 * Reads a game in every lane, each through what is kept and as a whole
 * replay, which must be the same; then freezes what is kept.
 */
function sameInEveryLane(replays: KeptReplays, read: Read, what: string): void {
  for (const lane of LANES) {
    let compared = 0
    const both: Replay = (...given) => {
      compared++
      const kept = replays.replay(REPLAY_GAME_ID, lane)(...given)
      expect(kept, `${what}: ${lane}, replayed`).deep.equals(
        wholeReplay(...given)
      )
      return kept
    }
    const kept = readIn(lane, copyOf(read), both)
    expect(kept, `${what}: ${lane}`).deep.equals(
      readIn(lane, copyOf(read), wholeReplay)
    )
    expect(compared, `${what}: ${lane}`).equals(isScored(read.stored) ? 1 : 0)
    deepFreeze(replays.kept(REPLAY_GAME_ID, lane))
  }
}

/** The plays kept in a lane whose state after them is kept too. */
const statesIn = (replays: KeptReplays, lane: Lane, id: string): number[] =>
  (replays.kept(id, lane)?.plays ?? []).flatMap((play, i) =>
    play.after === undefined ? [] : [i]
  )

/** Replays a game in a lane and counts the actions it applied for it. */
function applied(
  replays: KeptReplays,
  { stored, context }: Read,
  gameId = REPLAY_GAME_ID,
  lane: Lane = 'line'
): number {
  let count = 0
  const replay = replays.replay(gameId, lane)
  const { plays } = replay(copyOf(stored), context, null, () => state => {
    count++
    return state.liveData.linescore.balls
  })
  expect(plays.flatMap(play => play.steps).length).equals(actionsOf(stored))
  return count
}
const actionsOf = ({ plays, currentPlay }: StoredGame, from = 0): number =>
  [
    ...plays.filter(
      play => play.about.atBatIndex !== currentPlay?.about.atBatIndex
    ),
    currentPlay
  ]
    .slice(from)
    .reduce(
      (sum, play) => sum + (play == null ? 0 : recordIn(play).actions.length),
      0
    )

/** Baseball's rules but for one, which no play of these games turns on. */
const FOUL_OUTS: GameRulesForGame = {
  ...BASEBALL_GAME_RULES,
  rules: {
    ...BASEBALL_GAME_RULES.rules,
    foulOutIsStrikeout: !BASEBALL_GAME_RULES.rules.foulOutIsStrikeout
  }
}

const ball: ScoringAction = { type: 'pitch', call: 'B' }
const strike: ScoringAction = { type: 'pitch', call: 'C' }
const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }

/** The first two pitches of a play called the other way round. */
const corrected = (read: Read, play: number): Read => {
  const next = copyOf(read)
  const { actions } = recordIn(next.stored.plays[play])
  const at = actions.findIndex(action => action.type === 'pitch')
  expect(actions[at]).not.deep.equals(actions[at + 1])
  actions.splice(at, 2, actions[at + 1], actions[at])
  return next
}

describe('replays that go on from what is kept', function () {
  this.timeout(120_000)

  it('gives what a whole replay does after every kind of change (U5)', async () => {
    const replays = makeKeptReplays(100_000)
    const one = await longGame(40)
    const seen: string[] = []
    const same = (what: string, read: Read): Read => {
      sameInEveryLane(replays, read, what)
      seen.push(what)
      return read
    }
    const first = same('a game', one.read())
    expect(first.stored.plays.length).equals(40)
    same('the same game again', first)
    same('a pitch', await one.take(ball))
    same('two more', await one.take(strike, strike))
    const closed = same('a play closed', await one.take(strike, close, ball))
    expect(closed.stored.plays.length).equals(41)
    same('an undo', await one.undo(1))
    // The close and the third strike come back off play 40.
    const reopened = same('an undo into the play before', await one.undo(2))
    expect(reopened.stored.currentPlay?.about.atBatIndex).equals(40)
    const played = same('that play closed', await one.take(strike, close, ball))
    same('a correction of the last play', corrected(played, 40))
    same('a correction of the 3rd', corrected(played, 2))
    same('a correction of the 30th', corrected(played, 29))

    // Another batting order before the first pitch, which the first scored
    // play's record alone says.
    const reordered = copyOf(played)
    const { setupBefore } = recordIn(reordered.stored.plays[0])
    const order = setupBefore.teams[REPLAY_TEAMS.away.id].battingOrder
    order.splice(4, 2, order[5], order[4])
    same('another batting order at the start', reordered)

    // The first strikeout an out no more: every half after it moves.
    const walked = copyOf(played)
    const outs = walked.stored.plays.findIndex(
      play => play.result.eventType === 'strikeout'
    )
    Object.assign(recordIn(walked.stored.plays[outs]), {
      actions: [ball, ball, ball, ball, close],
      actionTimes: undefined
    })
    same('a strikeout made a walk', walked)
    same('and back', played)

    const relief = reliefAction(one.session.state, SIDES)
    const relieved = same('a substitution', await one.take(relief!))
    for (const [id, name] of one.store.names)
      if (id === AWAY_PLAYERS[0].gumboId) one.store.names.set(id, `${name} Jr`)
    const renamed = same('a player renamed', one.read())
    expect(renamed.stored).not.deep.equals(relieved.stored)

    const timed = copyOf(renamed)
    for (const play of timed.stored.plays.slice(20, 23)) {
      const record = recordIn(play)
      record.playbackTimes = record.actions.map((_, i) =>
        new Date(Date.parse('2026-09-26T18:00:00Z') + i * 1000).toISOString()
      )
    }
    same('playback times added', timed)
    same('other rules', {
      ...renamed,
      context: { ...renamed.context, rules: TEN_FIELDER_RULES }
    })
    same('another fence distance', {
      ...renamed,
      context: { ...renamed.context, fenceDistanceFt: 200 }
    })
    const { away, home } = renamed.context.teams
    same('the sides swapped', {
      ...renamed,
      context: { ...renamed.context, teams: { away: home, home: away } }
    })
    same('and swapped back', renamed)

    const broken = copyOf(renamed)
    const { actions } = recordIn(broken.stored.plays[24])
    actions.splice(1, 0, {
      type: 'fieldingPlay',
      fielders: [HOME_PLAYERS[0].gumboId],
      error: HOME_PLAYERS[0].gumboId
    })
    delete recordIn(broken.stored.plays[24]).actionTimes
    same('an action that no longer applies', broken)
    for (const lane of LANES)
      expect(
        replays.kept(REPLAY_GAME_ID, lane)?.plays.length,
        'neither the play it is in nor any after it is kept'
      ).equals(24)
    same('the same again', broken)
    same('its repair', renamed)

    const removed = copyOf(renamed)
    removed.stored.plays.splice(-3)
    removed.stored.currentPlay = null
    same('plays removed', removed)
    same('all of them removed', {
      ...renamed,
      stored: { plays: [], currentPlay: null }
    })
    same('the game back', renamed)
    same('an older game after a newer', first)
    same('and the newer', renamed)
    console.log(`the same as a whole replay in ${LANES.join(', ')}:`)
    for (const what of seen) console.log(`  ${what}`)
  })

  it('gives what a whole replay does in a game imported first (U5)', async () => {
    const replays = makeKeptReplays(100_000)
    const context = replayContext()
    const read = copyOf({ stored: await importedThenScoredGame(), context })
    const same = (what: string, stored: StoredGame): void => {
      sameInEveryLane(replays, { stored, context }, what)
    }
    same('a game', read.stored)
    const imported = read.stored.plays.filter(
      play => (play as { teamStation?: unknown }).teamStation == null
    )
    expect(imported.length).above(10)
    const fixed = copyOf(read.stored)
    fixed.plays[2].result.homeScore = 4
    fixed.plays[2].result.eventType = 'double'
    same('an imported play corrected', fixed)
    const another = copyOf(read.stored)
    another.plays[3].matchup!.batter = another.plays[4].matchup!.batter
    same('an imported play’s batter changed', another)
    const later = copyOf(read.stored)
    const scored = later.plays.findIndex(play => !imported.includes(play))
    later.plays[scored] = asImported(later.plays[scored])
    same('a scored play imported again', later)
    same('and the game back', read.stored)
    same('nothing scored here', { plays: imported, currentPlay: null })
  })

  it('replays only what changed (U6)', async () => {
    const replays = makeKeptReplays(100_000)
    const one = await longGame(300)
    const game = await one.take(ball)
    const plays = game.stored.plays.length
    expect(plays).equals(300)
    const all = actionsOf(game.stored)
    expect(all).above(1500)
    const rows: Array<[string, number]> = [
      ['a game not seen before', applied(replays, game)]
    ]
    expect(rows[0][1]).equals(all)
    const note = (what: string, count: number): number => {
      rows.push([what, count])
      return count
    }
    expect(note('the same game', applied(replays, game))).equals(0)
    // The at-bat in progress holds the close before it, the ball and this.
    const pitch = await one.take(strike)
    expect(note('one more pitch', applied(replays, pitch))).equals(3)
    // The states of the last 8 plays, the at-bat in progress among them.
    for (const play of [plays - 1, plays - 6])
      expect(
        note(
          `a correction of play ${play + 1}`,
          applied(replays, corrected(pitch, play))
        )
      ).equals(actionsOf(pitch.stored, play))
    applied(replays, pitch)
    for (const play of [2, 29, 49, 50, 170, 290]) {
      const count = note(
        `a correction of play ${play + 1}`,
        applied(replays, corrected(pitch, play))
      )
      expect(count).least(actionsOf(pitch.stored, play))
      expect(count).most(actionsOf(pitch.stored, Math.max(0, play - 25)))
      applied(replays, pitch)
    }
    expect(
      note(
        'other rules',
        applied(replays, {
          ...pitch,
          context: { ...pitch.context, rules: FOUL_OUTS }
        })
      )
    ).equals(actionsOf(pitch.stored))
    console.log(`actions applied, of ${actionsOf(pitch.stored)} in the game:`)
    for (const [what, count] of rows) console.log(`  ${what}: ${count}`)
  })

  it('keeps no more than its limit, the games used last (U7)', async () => {
    const small = (await longGame(9)).read()
    const other = (await longGame(9, 11)).read()
    const steps = actionsOf(small.stored)
    const others = actionsOf(other.stored)
    const limit = steps * 3 + others - 1
    const replays = makeKeptReplays(limit)
    const held = (): string[] =>
      ['a', 'b', 'c', 'd'].filter(id => replays.kept(id, 'line') != null)
    applied(replays, small, 'a')
    applied(replays, other, 'b')
    applied(replays, small, 'c')
    expect(held()).deep.equals(['a', 'b', 'c'])
    expect(replays.steps()).equals(steps * 2 + others)
    // A fourth is one step too many: `a`, used again, outlives `b`.
    expect(applied(replays, small, 'a')).equals(0)
    applied(replays, small, 'd')
    expect(held()).deep.equals(['a', 'c', 'd'])
    expect(replays.steps()).equals(steps * 3)

    // One over the limit stands alone, until another game is kept.
    const long = (await longGame(60)).read()
    expect(actionsOf(long.stored)).above(limit)
    applied(replays, long, 'b')
    expect(held()).deep.equals(['b'])
    expect(replays.steps()).equals(actionsOf(long.stored))
    expect(applied(replays, long, 'b')).equals(0)
    // A game that shrinks gives its room back.
    const shorter = copyOf(long)
    shorter.stored.plays.splice(5)
    shorter.stored.currentPlay = null
    expect(applied(replays, shorter, 'b')).equals(0)
    expect(replays.steps()).equals(actionsOf(shorter.stored))
    applied(replays, small, 'a')
    expect(held()).deep.equals(['a', 'b'])

    replays.clear()
    expect(held()).deep.equals([])
    expect(replays.steps()).equals(0)
    expect(applied(replays, small, 'a')).equals(steps)
  })

  it('keeps each lane and each game apart (U7)', async () => {
    const replays = makeKeptReplays(100_000)
    const small = (await longGame(9)).read()
    const other = (await longGame(9, 11)).read()
    const steps = actionsOf(small.stored)
    // The same play indexes in two lanes, and in two games.
    expect(applied(replays, small, 'a', 'line')).equals(steps)
    expect(applied(replays, small, 'a', 'board')).equals(steps)
    expect(applied(replays, other, 'b', 'line')).equals(actionsOf(other.stored))
    expect(replays.steps()).equals(steps * 2 + actionsOf(other.stored))
    expect(replays.kept('a', 'line')).not.equals(replays.kept('a', 'board'))
    expect(replays.kept('a', 'box')).equals(undefined)
    expect(applied(replays, small, 'a', 'line')).equals(0)
    expect(applied(replays, other, 'b', 'line')).equals(0)
  })

  it('keeps the states of the last 8 plays, and of every 25th', async () => {
    const replays = makeKeptReplays(100_000)
    const one = await longGame(60)
    applied(replays, one.read())
    const last = (count: number): number[] =>
      Array.from({ length: 8 }, (_, i) => count - 8 + i)
    // The at-bat in progress, which the last close began, is one of them.
    expect(statesIn(replays, 'line', REPLAY_GAME_ID)).deep.equals([
      24,
      49,
      ...last(61)
    ])
    // One more play, and the oldest of the eight goes.
    applied(replays, await one.take(ball, ball, ball, ball, close))
    expect(statesIn(replays, 'line', REPLAY_GAME_ID)).deep.equals([
      24,
      49,
      ...last(62)
    ])
  })

  it('leaves what was kept as it was when a step throws', async () => {
    const replays = makeKeptReplays(100_000)
    const one = await longGame(9)
    const { context } = one.read()
    applied(replays, one.read())
    const kept = replays.kept(REPLAY_GAME_ID, 'line')
    const next = await one.take(ball)
    expect(() =>
      replays.replay(REPLAY_GAME_ID, 'line')(
        next.stored,
        context,
        null,
        () => () => {
          throw new Error('lost')
        }
      )
    ).throws('lost')
    expect(replays.kept(REPLAY_GAME_ID, 'line')).equals(kept)
    expect(applied(replays, next)).equals(2)
  })
})
