import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'

import {
  answeredRules,
  asGameRulesForGame,
  BASEBALL_GAME_RULES
} from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import type { ScoringAction } from '../../common/scoring/actions'
import type { ScoringSession } from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { gameRulesRoutes } from '../../server/routes/gameRules'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { addScorableTeams } from '../../test/scoreboardKit'
import { seedSettingsCleanup3 } from '../../test/settingsCleanup3Fixture'
import { ServerScoringSource } from '../scoring/scoringSource'
import { ServerClock } from '../scoring/serverClock'
import { cacheFileName, openCacheStore } from './cacheStore'
import { CachingClient } from './cachingClient'
import type { OutboxNotice } from './outbox'

/**
 * The question a league leaves to game start, answered on phones against the
 * real server: with no connection, through a closed app, and by two scorers
 * whose answers differ. The home team's limit is 5, the visitors' 3.
 */

const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF']

/** A change before the first pitch, which leaves nothing scored. */
const LINEUP: ScoringAction = {
  type: 'lineup',
  kind: 'batterSide',
  batSide: 'L'
}

interface Phone {
  client: CachingClient
  source: ServerScoringSource
  /** The writes the server answered, in order. */
  writes: Array<{
    method: string
    path: string
    status: number
    /** Why it was refused, where the refusal says. */
    reason?: string
  }>
  notices: OutboxNotice[]
  held: boolean
  /** Reads go through, and writes wait. */
  writesHeld?: boolean
  /** Runs before each request goes, with the body it carries. */
  sending?: (method: string, path: string, body: unknown) => Promise<void>
  /** The phone's file, once it is open. */
  file?: ReturnType<typeof nodeSqliteExecutor>
}

function phoneOn(f: GroupFixture, dir: string, held = false): Phone {
  const fetchThrough = (async (url: string, init: RequestInit) => {
    if (phone.held || (phone.writesHeld === true && init.method !== 'GET'))
      throw new TypeError('Load failed')
    await phone.sending?.(
      String(init.method),
      url.replace(`${f.h.origin}/api/v1`, '').split('?')[0],
      init.body == null ? null : JSON.parse(init.body as string)
    )
    const response = await fetch(url, init)
    if (init.method !== 'GET')
      phone.writes.push({
        method: String(init.method),
        path: url.replace(`${f.h.origin}/api/v1`, '').split('?')[0],
        status: response.status,
        ...(response.ok
          ? {}
          : { reason: JSON.stringify(await response.clone().json()) })
      })
    return response
  }) as unknown as typeof fetch
  const client = new CachingClient({
    baseUrl: `${f.h.origin}/api/v1`,
    token: f.h.tokens.get(101),
    fetch: fetchThrough,
    openCache: async (userId, apiBaseUrl) => {
      phone.file = nodeSqliteExecutor(
        join(
          dir,
          cacheFileName(
            userId,
            new URL(apiBaseUrl, 'https://app.example.test').href
          )
        )
      )
      return await openCacheStore(phone.file)
    },
    outbox: { setTimer: () => 0, clearTimer: () => undefined }
  })
  const kept = new Map<string, string>()
  const phone: Phone = {
    client,
    source: new ServerScoringSource(
      client,
      new ServerClock(async () => Date.now(), {
        getItem: async key => kept.get(key) ?? null,
        setItem: async (key, value) => {
          kept.set(key, value)
        },
        removeItem: async key => {
          kept.delete(key)
        }
      })
    ),
    writes: [],
    notices: [],
    held
  }
  client.openFor(userIdOfGumbo(101))
  client.subscribeOutboxNotices(notice => phone.notices.push(notice))
  return phone
}

/** The game opened for scoring as the scoring screen opens it. */
async function opened(phone: Phone, gameId: string): Promise<ScoringSession> {
  const game = await phone.client.game(gameId)
  return await phone.source.open(
    game,
    await phone.client.roster(game.awayTeamId),
    await phone.client.roster(game.homeTeamId),
    undefined,
    { offlineFirst: true }
  )
}

async function score(
  session: ScoringSession,
  calls: Array<'B' | 'C' | 'F'>
): Promise<void> {
  for (const call of calls) {
    const action: ScoringAction = { type: 'pitch', call }
    expect(session.apply(action).problems).deep.equals([])
    await session.flush()
  }
}

/** A side's batting order, the other way round. */
async function reorder(
  session: ScoringSession,
  side: 'away' | 'home' = 'away'
): Promise<void> {
  const setup = setupOf(session.state)
  setup.sides[side].battingOrder.reverse()
  const { problems } = session.apply({ type: 'lineup', kind: 'roster', setup })
  expect(problems).deep.equals([])
  await session.flush()
}

/** A home run over the fence, by whoever is up, and the play closed. */
async function overFence(session: ScoringSession): Promise<void> {
  for (const action of [
    { type: 'ballInPlay', contact: 'swing', homeRunKind: 'out-of-park' },
    { type: 'result', eventType: 'home_run' },
    { type: 'gameFlow', kind: 'closePlay' }
  ] as ScoringAction[])
    expect(session.apply(action).problems).deep.equals([])
  await session.flush()
}

async function reconnect(phone: Phone): Promise<void> {
  phone.held = false
  // One drain may rebuild a save for the next to send.
  for (let tries = 0; tries < 4; tries++) {
    phone.client.wakeOutbox(true)
    await phone.client.drainOutbox()
  }
}

describe('the answer at game start against the server', function () {
  this.timeout(60000)
  let f: GroupFixture
  let dir: string
  /** `mate` plays in the home team's division, `away` in another. */
  let teams: { home: string; away: string; mate: string }
  /** The division `away` plays in. */
  let minors: string

  /** A game of the two, or of the home team's division alone. */
  const makeGame = async (
    away = teams.away,
    home = teams.home
  ): Promise<string> => {
    const id = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: f.divisionA,
        start_at: new Date()
      })
      .execute()
    return id
  }
  const stored = async (
    gameId: string
  ): Promise<{ answer: string | null; locked: unknown }> => {
    const row = await f.h.db
      .selectFrom('games')
      .select(['home_run_rule', 'locked_rules'])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
    return { answer: row.home_run_rule, locked: row.locked_rules }
  }
  const newDir = (): string => mkdtempSync(join(dir, 'phone-'))

  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', gameRulesRoutes(db))
    })
    await seedSettingsCleanup3(f)
    dir = mkdtempSync(join(tmpdir(), 'teamstation-rules-choice-'))
    await f.h.db
      .updateTable('leagues')
      .set({
        game_rules: JSON.stringify({
          set: 'ipride',
          homeRunLimit: 5,
          fielders: 9,
          betweenDivisions: 'choose'
        })
      })
      .where('id', '=', f.leagueA)
      .execute()
    // Only this division: its teams play in the fixture's other one too.
    const season = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values({
        id: season,
        league_id: f.leagueA,
        name: 'Demo Spring',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', '=', f.divisionA)
      .execute()
    minors = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: minors,
        league_id: f.leagueA,
        season_id: season,
        name: 'Demo Minors',
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        game_rules: JSON.stringify({ homeRunLimit: 3 })
      })
      .execute()
    const made = await addScorableTeams(f.h.db, { home: 'Owls', away: 'Gulls' })
    const more = await addScorableTeams(f.h.db, {
      home: 'Larks',
      away: 'Wrens'
    })
    teams = {
      home: made.teams.home.id,
      away: made.teams.away.id,
      mate: more.teams.home.id
    }
    await f.h.db
      .insertInto('division_teams')
      .values([
        { division_id: f.divisionA, team_id: teams.home, active: true },
        { division_id: f.divisionA, team_id: teams.mate, active: true },
        { division_id: minors, team_id: teams.away, active: true }
      ])
      .execute()
    for (const [teamId, { players }] of [
      [teams.home, made.setup.sides.home],
      [teams.away, made.setup.sides.away],
      [teams.mate, more.setup.sides.home]
    ] as const)
      await f.h.db
        .insertInto('memberships')
        .values(
          players.map((gumboId, index) => ({
            id: makeId('membership'),
            user_id: userIdOfGumbo(gumboId),
            team_id: teamId,
            role: 'member' as const,
            is_player: true,
            jersey: String(index + 1),
            positions: [POSITIONS[index]],
            joined_at: new Date()
          }))
        )
        .execute()
  })
  after(async () => {
    rmSync(dir, { recursive: true, force: true })
    await f?.h.close()
  })

  it('keeps an answer and the plays scored with no connection, through a closed app, and stores both', async () => {
    const gameId = await makeGame()
    const own = newDir()
    const first = phoneOn(f, own)
    const asking = await opened(first, gameId)
    expect((await first.client.game(gameId)).rules?.pending).deep.equals([
      'homeRuns'
    ])
    asking.close()
    first.held = true
    const answer = await first.client.answerHomeRunRule(gameId, 'lower')
    expect(answer.rules).deep.include({ pending: [], answer: 'lower' })
    const session = await opened(first, gameId)
    await score(session, ['B', 'C'])
    session.close()
    await first.client.sessionRefused()

    // The app closed, and opened again, still with no connection.
    const again = phoneOn(f, own, true)
    expect((await again.client.game(gameId)).rules).deep.equals(answer.rules)
    const resumed = await opened(again, gameId)
    await score(resumed, ['B'])
    const count = resumed.state.liveData.plays.currentPlay?.count
    // One started at 1-1, a strike and two balls more.
    expect(count).deep.include({ balls: 3, strikes: 2 })
    expect(await stored(gameId)).deep.equals({ answer: null, locked: null })

    await reconnect(again)
    expect((await again.client.outboxSummary()).count).equals(0)
    expect(again.writes.map(write => write.path)[0]).equals(
      `/games/${gameId}/rules/choices`
    )
    expect(again.writes.map(write => write.status)).satisfies((all: number[]) =>
      all.every(status => status === 200)
    )
    const kept = await stored(gameId)
    expect(kept.answer).equals('lower')
    expect(asGameRulesForGame(kept.locked)).deep.equals(answer.rules)
    const reader = phoneOn(f, newDir())
    expect(
      (await reader.client.gameEvents(gameId)).currentPlay?.count
    ).deep.include({ balls: 3, strikes: 2 })
    expect(again.notices.map(notice => notice.message)).deep.equals([''])
    resumed.close()
    await again.client.sessionRefused()
    await reader.client.sessionRefused()
  })

  it('asks nothing again of a scorer who answered with no connection and opens the game anew before a pitch', async () => {
    const gameId = await makeGame()
    const own = newDir()
    const first = phoneOn(f, own)
    ;(await opened(first, gameId)).close()
    // The scoring screen reads the rules by themselves too: the second copy.
    expect((await first.client.gameRules(gameId)).rules.pending).deep.equals([
      'homeRuns'
    ])
    first.held = true
    const answer = await first.client.answerHomeRunRule(gameId, 'lower')
    await first.client.sessionRefused()
    const again = phoneOn(f, own, true)
    expect((await again.client.game(gameId)).rules).deep.equals(answer.rules)
    expect(await again.client.gameRules(gameId)).deep.equals(answer)
    await reconnect(again)
    expect((await again.client.gameRules(gameId)).rules).deep.equals(
      answer.rules
    )
    expect((await stored(gameId)).answer).equals('lower')
    await again.client.sessionRefused()
  })

  it('takes a lineup changed before the answer on a game another scorer answered first', async () => {
    const gameId = await makeGame()
    const ours = phoneOn(f, newDir())
    const theirs = phoneOn(f, newDir())
    const session = await opened(ours, gameId)
    ours.held = true
    const lineup = session.apply(LINEUP)
    expect(lineup.problems).deep.equals([])
    await session.flush()
    expect((await ours.client.outboxSummary()).count).greaterThan(0)
    await ours.client.answerHomeRunRule(gameId, 'higher')
    await theirs.client.answerHomeRunRule(gameId, 'lower')

    await reconnect(ours)
    expect(await ours.client.outboxSummary()).deep.include({
      count: 0,
      games: {}
    })
    expect((await stored(gameId)).answer).equals('lower')
    expect(
      (await theirs.client.gameEvents(gameId)).currentPlay
    ).to.have.nested.property('matchup.batSide.code', 'L')
    session.close()
    await ours.client.sessionRefused()
    await theirs.client.sessionRefused()
  })

  it('holds plays that score differently under the first answer, and keeps them as scored', async () => {
    const gameId = await makeGame()
    const own = newDir()
    const ours = phoneOn(f, own)
    const theirs = phoneOn(f, newDir())
    ;(await opened(ours, gameId)).close()
    ours.held = true
    // Five each here; three each there, where the fourth is an out.
    await ours.client.answerHomeRunRule(gameId, 'higher')
    const session = await opened(ours, gameId)
    for (let hit = 0; hit < 4; hit++) await overFence(session)
    expect(session.state.liveData.linescore.teams.away.runs).equals(4)
    await theirs.client.answerHomeRunRule(gameId, 'lower')

    await reconnect(ours)
    const { games } = await ours.client.outboxSummary()
    expect(games[gameId]?.state).equals('parked')
    expect((await theirs.client.gameEvents(gameId)).plays).deep.equals([])
    expect((await stored(gameId)).locked).equals(null)
    expect((await ours.client.scoredRules(gameId))?.answer).equals('higher')
    // Read again, and opened again: still the plays and rules it was scored by.
    await session.reload()
    session.close()
    const again = await opened(ours, gameId)
    for (const { state } of [session, again]) {
      expect(state.gameData.rules?.answer).equals('higher')
      expect(state.liveData.linescore.teams.away.runs).equals(4)
    }
    again.close()
    await ours.client.sessionRefused()
    await theirs.client.sessionRefused()
  })

  it('keeps every play of a scorer whose answer came second, told of the first', async () => {
    const gameId = await makeGame()
    const ours = phoneOn(f, newDir())
    const theirs = phoneOn(f, newDir())
    ;(await opened(ours, gameId)).close()
    ours.held = true
    await ours.client.answerHomeRunRule(gameId, 'higher')
    const session = await opened(ours, gameId)
    await score(session, ['B', 'C'])
    expect(
      (await theirs.client.answerHomeRunRule(gameId, 'lower')).rules.answer
    ).equals('lower')

    await reconnect(ours)
    expect(await ours.client.outboxSummary()).deep.include({ count: 0 })
    expect(ours.notices[0].message).equals(
      'Another scorer chose the home run limit first; theirs is used.'
    )
    const kept = await stored(gameId)
    expect(kept.answer).equals('lower')
    expect(asGameRulesForGame(kept.locked)?.homeRunLimit).deep.equals({
      home: 3,
      away: 3
    })
    expect(
      (await theirs.client.gameEvents(gameId)).currentPlay?.count
    ).deep.include({ balls: 2, strikes: 2 })
    session.close()
    await ours.client.sessionRefused()
    await theirs.client.sessionRefused()
  })

  for (const [title, first, limit] of [
    ['comes to the same limits', 'home', 5],
    ['comes to other limits', 'lower', 3]
  ] as const)
    it(`counts by the first answer on both phones when the second ${title}: a home run over its limit is an out on each`, async () => {
      const gameId = await makeGame()
      const ours = phoneOn(f, newDir())
      const theirs = phoneOn(f, newDir())
      ;(await opened(ours, gameId)).close()
      ours.held = true
      // The higher limit is the home team's, 5.
      await ours.client.answerHomeRunRule(gameId, 'higher')
      const session = await opened(ours, gameId)
      await score(session, ['B'])
      await theirs.client.answerHomeRunRule(gameId, first)
      // Read while its play still waits, the screen keeps the rules it was
      // scored under.
      expect((await ours.client.scoredRules(gameId))?.answer).equals('higher')

      await reconnect(ours)
      expect(await ours.client.outboxSummary()).deep.include({
        count: 0,
        games: {}
      })
      expect(ours.notices[0].message).equals(
        'Another scorer chose the home run limit first; theirs is used.'
      )
      expect(await ours.client.scoredRules(gameId)).equals(undefined)
      const kept = await stored(gameId)
      expect(kept.answer).equals(first)
      const locked = asGameRulesForGame(kept.locked)
      expect(locked?.answer).equals(first)
      expect(locked?.homeRunLimit).deep.equals({ home: limit, away: limit })

      await session.reload()
      expect(session.state.gameData.rules).deep.equals(locked)
      for (let hit = 0; hit <= limit; hit++) await overFence(session)
      expect(session.problem).equals(null)
      const other = await opened(theirs, gameId)
      await other.reload()
      for (const { state } of [session, other]) {
        expect(state.gameData.rules).deep.equals(locked)
        // As many runs as the limit; the next is the out that ends the half.
        expect(state.liveData.linescore.teams.away.runs).equals(limit)
        expect(state.liveData.plays.allPlays).has.length(limit + 1)
        expect(
          state.liveData.plays.allPlays.at(-1)?.result.eventType
        ).not.equals('home_run')
      }
      session.close()
      other.close()
      await ours.client.sessionRefused()
      await theirs.client.sessionRefused()
    })

  it('leaves the scoring the server took first where both scored', async () => {
    const gameId = await makeGame()
    const ours = phoneOn(f, newDir())
    const theirs = phoneOn(f, newDir())
    ;(await opened(ours, gameId)).close()
    ours.held = true
    await ours.client.answerHomeRunRule(gameId, 'higher')
    const session = await opened(ours, gameId)
    await score(session, ['B', 'B'])
    await theirs.client.answerHomeRunRule(gameId, 'lower')
    const winner = await opened(theirs, gameId)
    await score(winner, ['C'])

    await reconnect(ours)
    expect(await ours.client.outboxSummary()).deep.include({
      count: 0,
      games: {}
    })
    expect(ours.notices[0].message).equals(
      'Another scorer chose the home run limit first; theirs is used.'
    )
    expect((await stored(gameId)).answer).equals('lower')
    expect(
      (await theirs.client.gameEvents(gameId)).currentPlay?.count
    ).deep.include({ balls: 1, strikes: 2 })
    session.close()
    winner.close()
    await ours.client.sessionRefused()
    await theirs.client.sessionRefused()
  })

  for (const [title, first, scored] of [
    ['made before any answer', 'lineup', false],
    ['made with the losing answer', 'answer', false],
    ['made with the losing answer, and a pitch after it', 'answer', true]
  ] as const)
    it(`puts a lineup change ${title} on the plays of the scorer the server took first`, async () => {
      const gameId = await makeGame()
      const ours = phoneOn(f, newDir())
      const theirs = phoneOn(f, newDir())
      ;(await opened(ours, gameId)).close()
      ours.held = true
      const answer = async (): Promise<unknown> =>
        await ours.client.answerHomeRunRule(gameId, 'higher')
      if (first === 'answer') await answer()
      const session = await opened(ours, gameId)
      await reorder(session, 'home')
      const { battingOrder } = session.state.liveData.boxscore.teams.home
      if (scored) await score(session, ['B'])
      session.close()
      if (first === 'lineup') await answer()
      await theirs.client.answerHomeRunRule(gameId, 'lower')
      const winner = await opened(theirs, gameId)
      await score(winner, ['C'])

      await reconnect(ours)
      expect(await ours.client.outboxSummary()).deep.include({
        count: 0,
        games: {}
      })
      // Refused for the lineups that moved, as on develop, never for its rules.
      expect(ours.writes.map(write => write.reason).join()).not.contains(
        'rulesChanged'
      )
      const { currentPlay } = await theirs.client.gameEvents(gameId)
      expect(currentPlay?.count).deep.include({ balls: 1, strikes: 2 })
      const kept = await stored(gameId)
      expect(asGameRulesForGame(kept.locked)?.answer).equals('lower')
      const reader = phoneOn(f, newDir())
      const read = await opened(reader, gameId)
      expect(read.state.liveData.boxscore.teams.home.battingOrder).deep.equals(
        battingOrder
      )
      read.close()
      await reader.client.sessionRefused()
      winner.close()
      await ours.client.sessionRefused()
      await theirs.client.sessionRefused()
    })

  it('answers a scorer whose question still shows with the answer that came first', async () => {
    const gameId = await makeGame()
    const ours = phoneOn(f, newDir())
    const theirs = phoneOn(f, newDir())
    ;(await opened(ours, gameId)).close()
    await theirs.client.answerHomeRunRule(gameId, 'lower')
    // What the screen reads when it hears of it, and what a tap made first
    // is answered with.
    expect((await ours.client.gameRules(gameId)).rules.answer).equals('lower')
    const late = await ours.client.answerHomeRunRule(gameId, 'higher')
    expect(late.rules.answer).equals('lower')
    expect((await ours.client.game(gameId)).rules).deep.equals(late.rules)
    expect((await stored(gameId)).answer).equals('lower')
    expect(late.rules).not.deep.equals(BASEBALL_GAME_RULES)
    await ours.client.sessionRefused()
    await theirs.client.sessionRefused()
  })

  it('sends a pitch the other scorer’s answer refused, though the batting order set before it landed by itself', async () => {
    const gameId = await makeGame()
    const ours = phoneOn(f, newDir())
    const theirs = phoneOn(f, newDir())
    ;(await opened(ours, gameId)).close()
    ours.held = true
    await ours.client.answerHomeRunRule(gameId, 'higher')
    const session = await opened(ours, gameId)
    await reorder(session)
    await score(session, ['B'])
    const { battingOrder } = session.state.liveData.boxscore.teams.away
    session.close()
    await theirs.client.answerHomeRunRule(gameId, 'lower')
    await reconnect(ours)
    expect(await ours.client.outboxSummary()).deep.include({
      count: 0,
      games: {}
    })
    const reader = phoneOn(f, newDir())
    const read = await opened(reader, gameId)
    expect(read.state.liveData.boxscore.teams.away.battingOrder).deep.equals(
      battingOrder
    )
    expect(read.state.liveData.plays.currentPlay?.count.balls).equals(2)
    expect(read.state.gameData.rules?.answer).equals('lower')
    read.close()
    for (const { client } of [ours, theirs, reader])
      await client.sessionRefused()
  })

  describe('a pitch scored around a rebuild of a phone’s waiting saves', () => {
    /** What a save leaves out, as the build that queued it did. */
    type LeftOut = 'nothing' | 'rules' | 'identity'

    /** The waiting saves of plays, or the last alone, without `left`. */
    const leaveOut = (phone: Phone, left: LeftOut, lastOnly = false): void => {
      if (left === 'nothing') return
      const { db } = phone.file!
      const saves = db
        .prepare(
          "SELECT id, body FROM outbox WHERE path LIKE '%/events' ORDER BY seq"
        )
        .all() as Array<{ id: string; body: string }>
      for (const { id, body } of lastOnly ? saves.slice(-1) : saves) {
        const kept = JSON.parse(body) as Record<string, unknown>
        delete kept.rules
        if (left === 'identity') {
          delete kept.scoringBase
          delete kept.scoringMutation
          delete kept.scoringHistory
        }
        db.prepare('UPDATE outbox SET body = ? WHERE id = ?').run(
          JSON.stringify(kept),
          id
        )
      }
    }
    /** The phone's copy of the plays as such a build wrote it. */
    const copyWithoutIdentity = (phone: Phone): void => {
      const { db } = phone.file!
      const copies = db
        .prepare("SELECT key, body FROM documents WHERE key LIKE '%events%'")
        .all() as Array<{ key: string; body: string }>
      for (const { key, body } of copies) {
        const { scoringMutation: _identity, ...kept } = JSON.parse(
          body
        ) as Record<string, unknown>
        db.prepare('UPDATE documents SET body = ? WHERE key = ?').run(
          JSON.stringify(kept),
          key
        )
      }
    }
    const callsOf = (session: ScoringSession): string =>
      session.actions
        .flatMap(action => (action.type === 'pitch' ? [action.call] : []))
        .join('')
    const homeOrder = (session: ScoringSession): number[] =>
      setupOf(session.state).sides.home.battingOrder

    interface Case {
      /** What rebuilds them: other rules locked first, or this build. */
      by: 'an answer that came first' | 'an update of the app'
      moment: 'during the rebuild' | 'as the rebuilt save is sent' | 'landed'
      /** What the waiting saves left out, and the third pitch's. */
      waiting?: LeftOut
      third?: LeftOut
      lineup?: boolean
      /** Undoes the second pitch first, and scores a foul. */
      undo?: boolean
    }
    const ANSWER = 'an answer that came first'
    const UPDATE = 'an update of the app'
    const DURING = 'during the rebuild'
    const SENT = 'as the rebuilt save is sent'
    const older = { by: UPDATE, waiting: 'rules' } as const
    const bare = { by: UPDATE, waiting: 'identity' } as const
    const cases: Case[] = [
      { by: ANSWER, moment: DURING },
      { by: ANSWER, moment: SENT },
      { ...older, moment: DURING },
      { ...older, moment: DURING, third: 'rules' },
      { ...older, moment: SENT },
      { ...older, moment: SENT, third: 'rules' },
      { by: ANSWER, moment: SENT, lineup: true },
      { ...older, moment: DURING, lineup: true },
      { ...older, moment: SENT, lineup: true },
      { ...bare, moment: DURING },
      { ...bare, moment: SENT },
      { ...bare, moment: DURING, lineup: true },
      { ...bare, moment: SENT, lineup: true },
      { by: ANSWER, moment: 'landed' },
      { ...older, moment: 'landed' },
      { ...bare, moment: 'landed' },
      { by: ANSWER, moment: DURING, undo: true },
      { by: ANSWER, moment: SENT, undo: true },
      { by: ANSWER, moment: 'landed', undo: true },
      { by: ANSWER, moment: SENT, lineup: true, undo: true },
      { ...older, moment: SENT, undo: true },
      { ...bare, moment: 'landed', undo: true }
    ]
    for (const {
      by,
      moment,
      waiting = 'nothing',
      third,
      lineup,
      undo
    } of cases) {
      const name = [
        `is stored once, rebuilt for ${by}`,
        moment === 'landed' ? 'after the rebuilt save landed' : moment,
        ...(waiting === 'identity' ? ['saves with no scoring identity'] : []),
        ...(third === 'rules' ? ['its own save naming no rules'] : []),
        ...(lineup === true ? ['a lineup change the last of them'] : []),
        ...(undo === true ? ['after an Undo'] : [])
      ].join(', ')
      const kept = undo === true ? 'BF' : 'BCB'
      it(`${name}, and both scorers end with the same game`, async () => {
        const answered = by === ANSWER
        const gameId = await makeGame(answered ? teams.away : teams.mate)
        const ours = phoneOn(f, newDir())
        const theirs = phoneOn(f, newDir())
        ;(await opened(ours, gameId)).close()
        ours.held = true
        if (answered) await ours.client.answerHomeRunRule(gameId, 'higher')
        let session = await opened(ours, gameId)
        await score(session, ['B', 'C'])
        const before = homeOrder(session)
        if (lineup === true) await reorder(session, 'home')
        leaveOut(ours, waiting)
        if (waiting === 'identity') {
          copyWithoutIdentity(ours)
          session.close()
          session = await opened(ours, gameId)
        }
        if (answered) await theirs.client.answerHomeRunRule(gameId, 'lower')

        const act = async (): Promise<void> => {
          if (undo === true) {
            expect(session.undo().problems).deep.equals([])
            await session.flush()
          }
          await score(session, [undo === true ? 'F' : 'B'])
        }
        let scored = false
        let posts = 0
        const rebuilt = (body: unknown): boolean =>
          !answered ||
          asGameRulesForGame((body as { rules?: unknown }).rules)?.answer ===
            'lower'
        ours.sending = async (method, path, body) => {
          if (!path.endsWith('/events')) return
          if (method === 'POST') posts++
          const now =
            moment === DURING
              ? method === 'GET' && (!answered || posts > 0)
              : moment === SENT && method === 'POST' && rebuilt(body)
          if (!now || scored) return
          scored = true
          await act()
          leaveOut(ours, third ?? 'nothing', true)
        }
        await reconnect(ours)
        await reconnect(ours)
        if (moment === 'landed') {
          expect((await ours.client.outboxSummary()).count).equals(0)
          // With no signal an Undo waits, to be refused for its rules.
          ours.held = undo === true
          await act()
          scored = true
          await reconnect(ours)
        }
        expect(scored).equals(true)
        expect(await ours.client.outboxSummary()).deep.include({
          count: 0,
          games: {}
        })

        const order = homeOrder(session)
        const other = await opened(theirs, gameId)
        expect(callsOf(other)).equals(kept)
        await score(other, ['F'])
        await reconnect(theirs)
        // The phone keeps what it read before until it reads the game again.
        await ours.client.gameEvents(gameId)
        const again = await opened(ours, gameId)
        expect(callsOf(again)).equals(kept + 'F')
        expect(callsOf(other)).equals(kept + 'F')
        expect(await ours.client.gameEvents(gameId)).deep.equals(
          await theirs.client.gameEvents(gameId)
        )
        for (const each of [again, other])
          expect(homeOrder(each)).deep.equals(
            undo === true
              ? order
              : lineup === true
                ? before.toReversed()
                : before
          )
        for (const each of [session, other, again]) each.close()
        for (const { client } of [ours, theirs]) await client.sessionRefused()
      })
    }
  })

  describe('home and away swapped with no connection', function () {
    const league = async (rules: Record<string, unknown>): Promise<void> => {
      await f.h.db
        .updateTable('leagues')
        .set({
          game_rules: JSON.stringify({
            set: 'ipride',
            homeRunLimit: 5,
            fielders: 9,
            betweenDivisions: 'choose',
            ...rules
          })
        })
        .where('id', '=', f.leagueA)
        .execute()
    }
    const visitors = async (rules: Record<string, unknown>): Promise<void> => {
      await f.h.db
        .updateTable('divisions')
        .set({ game_rules: JSON.stringify(rules) })
        .where('id', '=', minors)
        .execute()
    }
    afterEach(async () => {
      await league({})
      await visitors({ homeRunLimit: 3 })
    })

    /** Swaps on the phone, and scores on the copy the swap wrote. */
    const swap = async (
      phone: Phone,
      gameId: string,
      effect: 'swap' | 'reset' = 'swap'
    ): Promise<ScoringSession> => {
      const { swapped } = await phone.client.queueSwap(gameId, effect)
      if (swapped == null) throw new Error('The game is not on the phone')
      const { game, events } = swapped
      return await phone.source.open(
        game,
        await phone.client.roster(game.awayTeamId),
        await phone.client.roster(game.homeTeamId),
        { events, defaults: {} }
      )
    }
    /** What the scorer sees of a game: what the server must hold after. */
    const seen = ({ state }: ScoringSession): unknown => ({
      rules: state.gameData.rules,
      score: state.liveData.linescore.teams,
      inning: state.liveData.linescore.currentInning,
      top: state.liveData.linescore.isTopInning,
      outs: state.liveData.linescore.outs,
      count: state.liveData.plays.currentPlay?.count,
      plays: state.liveData.plays.allPlays.map(play => play.result.eventType)
    })
    const readBack = async (gameId: string): Promise<unknown> => {
      const reader = phoneOn(f, newDir())
      const session = await opened(reader, gameId)
      const read = seen(session)
      session.close()
      await reader.client.sessionRefused()
      return read
    }

    for (const [title, across, limits] of [
      ['one division', false, { home: 5, away: 5 }],
      ['two with different limits', true, { home: 3, away: 5 }]
    ] as const)
      it(`scores on under the right rules, stored as the scorer saw them: ${title}`, async () => {
        await league({ betweenDivisions: 'own' })
        const gameId = await makeGame(across ? teams.away : teams.mate)
        const phone = phoneOn(f, newDir())
        ;(await opened(phone, gameId)).close()
        phone.held = true
        const session = await swap(phone, gameId)
        expect(session.state.gameData.rules?.homeRunLimit).deep.equals(limits)
        expect(session.state.gameData.teams.away.id).equals(teams.home)
        // A walk from 1-1, then a foul with two strikes: one free, then out.
        await score(session, ['B', 'B', 'B', 'C', 'F'])
        expect(session.state.liveData.linescore.outs).equals(0)
        await score(session, ['F'])
        expect(session.state.liveData.linescore.outs).equals(1)
        // The visitors, the home team until now, keep their own limit of 5:
        // the next one ends the half.
        for (let hit = 0; hit < 6; hit++) await overFence(session)
        expect(session.problem).equals(null)
        expect(
          session.state.liveData.plays.allPlays
            .slice(0, 2)
            .map(play => play.result.eventType)
        ).deep.equals(['walk', 'strikeout'])
        expect(session.state.liveData.linescore.teams.away.runs).equals(6)
        expect(session.state.liveData.linescore.isTopInning).equals(false)
        const shown = seen(session)

        await reconnect(phone)
        expect(await phone.client.outboxSummary()).deep.include({
          count: 0,
          games: {}
        })
        expect(phone.writes[0].path).equals(`/games/${gameId}/swap-sides`)
        expect(await readBack(gameId)).deep.equals(shown)
        expect(asGameRulesForGame((await stored(gameId)).locked)).deep.equals(
          session.state.gameData.rules
        )
        expect(phone.notices.map(notice => notice.message)).deep.equals([''])
        session.close()
        await phone.client.sessionRefused()
      })

    it('scores on under the other division’s own set and settings', async () => {
      await league({ betweenDivisions: 'own' })
      await visitors({ set: 'usaSoftball', homeRunLimit: 1, startCount: '0-0' })
      const gameId = await makeGame()
      const phone = phoneOn(f, newDir())
      ;(await opened(phone, gameId)).close()
      const before = await phone.client.game(gameId)
      expect(before.rules?.rules.set).equals('ipride')
      phone.held = true
      const session = await swap(phone, gameId)
      const { rules } = session.state.gameData
      expect(rules).deep.equals(before.swappedRules)
      expect(rules?.rules).deep.include({
        set: 'usaSoftball',
        startCount: '0-0'
      })
      expect(rules?.homeRunLimit).deep.equals({ home: 1, away: 5 })
      await score(session, ['B', 'C'])
      expect(session.state.liveData.plays.currentPlay?.count).deep.include({
        balls: 1,
        strikes: 1
      })
      const shown = seen(session)
      await reconnect(phone)
      expect((await phone.client.outboxSummary()).count).equals(0)
      expect(await readBack(gameId)).deep.equals(shown)
      session.close()
      await phone.client.sessionRefused()
    })

    it('asks where only the new order leaves the limit open, and no more once swapped back', async () => {
      await visitors({ set: 'baseball' })
      const gameId = await makeGame(teams.home, teams.away)
      const phone = phoneOn(f, newDir())
      ;(await opened(phone, gameId)).close()
      const open = async (): Promise<string[] | undefined> =>
        (await phone.client.game(gameId)).rules?.pending
      expect(await open()).deep.equals([])
      phone.held = true
      ;(await swap(phone, gameId)).close()
      expect(await open()).deep.equals(['homeRuns'])
      expect((await phone.client.gameRules(gameId)).rules.pending).deep.equals([
        'homeRuns'
      ])
      ;(await swap(phone, gameId)).close()
      expect((await phone.client.game(gameId)).rules).deep.equals(
        BASEBALL_GAME_RULES
      )
      ;(await swap(phone, gameId)).close()
      const { rules } = await phone.client.answerHomeRunRule(gameId, 'home')
      expect(rules.homeRunLimit).deep.equals({ home: 5, away: 5 })
      await reconnect(phone)
      expect((await phone.client.outboxSummary()).count).equals(0)
      expect((await stored(gameId)).answer).equals('home')
      expect((await phone.client.gameRules(gameId)).rules).deep.equals(rules)
      await phone.client.sessionRefused()
    })

    it('holds plays ahead of a swap that score differently under the first answer, and leaves those behind it as they are', async () => {
      const gameId = await makeGame()
      const ours = phoneOn(f, newDir())
      const theirs = phoneOn(f, newDir())
      ;(await opened(ours, gameId)).close()
      ours.held = true
      await ours.client.answerHomeRunRule(gameId, 'higher')
      const session = await opened(ours, gameId)
      // Five each here; three each there, where the fourth is an out.
      for (let hit = 0; hit < 4; hit++) await overFence(session)
      session.close()
      const swapped = await swap(ours, gameId, 'reset')
      await score(swapped, ['C', 'B'])
      const shown = seen(swapped)
      swapped.close()
      const { count } = await ours.client.outboxSummary()
      await theirs.client.answerHomeRunRule(gameId, 'lower')

      await reconnect(ours)
      const summary = await ours.client.outboxSummary()
      expect(summary.games[gameId]?.state).equals('parked')
      // Only the answer went: nothing scored is dropped or sent.
      expect(summary.count).equals(count - 1)
      expect((await theirs.client.gameEvents(gameId)).plays).deep.equals([])
      expect((await stored(gameId)).locked).equals(null)
      const again = await opened(ours, gameId)
      expect(seen(again)).deep.equals(shown)
      again.close()
      await ours.client.sessionRefused()
      await theirs.client.sessionRefused()
    })

    for (const answer of ['own', 'home', 'lower', 'higher'] as const)
      it(`gives an answer of ${answer} to the game whichever way round the teams are, before the swap and after it`, async () => {
        const HOME = {
          own: [3, 5],
          home: [3, 3],
          lower: [3, 3],
          higher: [5, 5]
        }
        const [home, away] = HOME[answer]
        for (const first of ['answer', 'swap']) {
          const gameId = await makeGame()
          const phone = phoneOn(f, newDir())
          ;(await opened(phone, gameId)).close()
          // Both copies on the phone, as the scoring screen leaves them.
          const before = (await phone.client.gameRules(gameId)).rules
          expect(before.homeRunLimit).deep.equals({ home: 5, away: 3 })
          phone.held = true
          if (first === 'answer')
            await phone.client.answerHomeRunRule(gameId, answer)
          ;(await swap(phone, gameId)).close()
          if (first === 'swap') {
            // The question's sheet reads this copy: each limit by its team.
            const asked = (await phone.client.gameRules(gameId)).rules
            expect(asked.pending).deep.equals(['homeRuns'])
            expect(asked.homeRunLimit).deep.equals({ home: 3, away: 5 })
            await phone.client.answerHomeRunRule(gameId, answer)
          }
          const { rules } = await phone.client.game(gameId)
          expect(rules, first).deep.include({
            answer,
            pending: [],
            homeRunLimit: { home, away }
          })
          expect((await phone.client.gameRules(gameId)).rules).deep.equals(
            rules
          )
          // Swapped back, and once more: each order as it was.
          ;(await swap(phone, gameId)).close()
          expect((await phone.client.game(gameId)).rules).deep.equals(
            answeredRules(before, answer)
          )
          ;(await swap(phone, gameId)).close()
          expect((await phone.client.game(gameId)).rules).deep.equals(rules)

          await reconnect(phone)
          expect((await phone.client.outboxSummary()).count).equals(0)
          expect((await stored(gameId)).answer).equals(answer)
          // What the server resolves for the game as swapped.
          expect((await phone.client.gameRules(gameId)).rules).deep.equals(
            rules
          )
          const landed = await phone.client.game(gameId)
          expect(landed.homeTeamId).equals(teams.away)
          expect(landed.rules).deep.equals(rules)
          await phone.client.sessionRefused()
        }
      })

    it('goes on under the right rules after a reset with a swap, and swapped back', async () => {
      await league({ betweenDivisions: 'own' })
      const gameId = await makeGame()
      const phone = phoneOn(f, newDir())
      const begun = await opened(phone, gameId)
      await score(begun, ['B'])
      const locked = begun.state.gameData.rules
      begun.close()
      const { swappedRules } = await phone.client.game(gameId)
      expect(swappedRules?.homeRunLimit).deep.equals({ home: 3, away: 5 })
      phone.held = true
      const swapped = await swap(phone, gameId, 'reset')
      expect(swapped.state.gameData.rules?.homeRunLimit).deep.equals({
        home: 3,
        away: 5
      })
      await score(swapped, ['C'])
      expect(swapped.state.liveData.plays.currentPlay?.count).deep.include({
        balls: 1,
        strikes: 2
      })
      swapped.close()
      const back = await swap(phone, gameId, 'reset')
      expect(back.state.gameData.rules).deep.equals(locked)
      await score(back, ['B', 'B'])
      const shown = seen(back)

      await reconnect(phone)
      expect(await phone.client.outboxSummary()).deep.include({
        count: 0,
        games: {}
      })
      expect(await readBack(gameId)).deep.equals(shown)
      expect(asGameRulesForGame((await stored(gameId)).locked)).deep.equals(
        locked
      )
      back.close()
      await phone.client.sessionRefused()
    })

    for (const [title, first, effect] of [
      ['a pitch thrown', 'pitch', 'reset'],
      ['a lineup changed', 'lineup', 'swap']
    ] as const)
      it(`opens the game anew under its own rules with ${title} waiting ahead of the swap`, async () => {
        await league({ betweenDivisions: 'own' })
        const gameId = await makeGame()
        const own = newDir()
        const phone = phoneOn(f, own)
        const session = await opened(phone, gameId)
        phone.held = true
        if (first === 'pitch') await score(session, ['B'])
        else {
          expect(session.apply(LINEUP).problems).deep.equals([])
          await session.flush()
        }
        session.close()
        ;(await swap(phone, gameId, effect)).close()
        await phone.client.sessionRefused()
        const again = phoneOn(f, own, true)
        expect(await again.client.scoredRules(gameId)).equals(undefined)
        const resumed = await opened(again, gameId)
        expect(resumed.state.gameData.rules?.homeRunLimit).deep.equals({
          home: 3,
          away: 5
        })
        await score(resumed, ['C'])
        const shown = seen(resumed)
        await reconnect(again)
        expect(await again.client.outboxSummary()).deep.include({
          count: 0,
          games: {}
        })
        expect(await readBack(gameId)).deep.equals(shown)
        resumed.close()
        await again.client.sessionRefused()
      })

    it('keeps the answer over a lineup saved before it, neither sent, when the game is opened anew', async () => {
      const gameId = await makeGame()
      const own = newDir()
      const phone = phoneOn(f, own)
      const session = await opened(phone, gameId)
      phone.held = true
      expect(session.apply(LINEUP).problems).deep.equals([])
      await session.flush()
      session.close()
      const { rules } = await phone.client.answerHomeRunRule(gameId, 'lower')
      await phone.client.sessionRefused()
      const again = phoneOn(f, own, true)
      const resumed = await opened(again, gameId)
      expect(resumed.state.gameData.rules).deep.equals(rules)
      await score(resumed, ['B'])
      await reconnect(again)
      expect((await again.client.outboxSummary()).count).equals(0)
      const kept = await stored(gameId)
      expect(kept.answer).equals('lower')
      expect(asGameRulesForGame(kept.locked)).deep.equals(rules)
      resumed.close()
      await again.client.sessionRefused()
    })

    for (const [title, lineup] of [
      ['a pitch', false],
      ['a batting order and a pitch', true]
    ] as const)
      it(`leaves the plays after a swap as they are when ${title} ahead of it is refused for another scorer’s answer`, async () => {
        const gameId = await makeGame()
        const ours = phoneOn(f, newDir())
        const theirs = phoneOn(f, newDir())
        ;(await opened(ours, gameId)).close()
        ours.held = true
        await ours.client.answerHomeRunRule(gameId, 'higher')
        const session = await opened(ours, gameId)
        // Each side's players are its own team's: played on the sides the swap
        // left, a batting order is refused.
        if (lineup) await reorder(session)
        await score(session, ['B'])
        session.close()
        const swapped = await swap(ours, gameId, 'reset')
        await score(swapped, ['C', 'F'])
        const shown = swapped.state.liveData.plays.currentPlay?.count
        expect(shown).deep.include({ balls: 1, strikes: 2 })
        await theirs.client.answerHomeRunRule(gameId, 'lower')

        await reconnect(ours)
        expect(await ours.client.outboxSummary()).deep.include({
          count: 0,
          games: {}
        })
        const kept = await stored(gameId)
        expect(kept.answer).equals('lower')
        // The new order's rules, under the answer that came first.
        const locked = asGameRulesForGame(kept.locked)
        expect(locked?.homeRunLimit).deep.equals({ home: 3, away: 3 })
        expect(locked?.answer).equals('lower')
        const reader = phoneOn(f, newDir())
        const game = await reader.client.game(gameId)
        expect(game.homeTeamId).equals(teams.away)
        expect(
          (await reader.client.gameEvents(gameId)).currentPlay?.count
        ).deep.equals(shown)
        swapped.close()
        for (const { client } of [ours, theirs, reader])
          await client.sessionRefused()
      })

    for (const queued of ['a swap', 'an answer'] as const)
      it(`shows the phone's own rules while ${queued} waits, though the server answers a read first`, async () => {
        const gameId = await makeGame()
        const phone = phoneOn(f, newDir())
        // Kept for offline scoring: the game's copy, and none of its rules'.
        ;(await opened(phone, gameId)).close()
        phone.held = true
        if (queued === 'a swap') (await swap(phone, gameId)).close()
        else await phone.client.answerHomeRunRule(gameId, 'home')
        const { rules } = await phone.client.game(gameId)
        phone.held = false
        phone.writesHeld = true
        const read = await phone.client.gameRules(gameId)
        expect(read.rules).deep.equals(rules)
        expect(read.rules).deep.include(
          queued === 'a swap'
            ? { pending: ['homeRuns'], homeRunLimit: { home: 3, away: 5 } }
            : { pending: [], homeRunLimit: { home: 5, away: 5 } }
        )
        phone.writesHeld = false
        await reconnect(phone)
        expect((await phone.client.outboxSummary()).count).equals(0)
        expect((await phone.client.gameRules(gameId)).rules).deep.equals(rules)
        await phone.client.sessionRefused()
      })

    it('stores the plays under the rules they were scored under, though the league changed its own meanwhile', async () => {
      await league({ betweenDivisions: 'own' })
      const gameId = await makeGame()
      const phone = phoneOn(f, newDir())
      ;(await opened(phone, gameId)).close()
      phone.held = true
      const session = await swap(phone, gameId)
      await score(session, ['B'])
      const shown = seen(session)
      expect(session.state.liveData.plays.currentPlay?.count).deep.include({
        balls: 2,
        strikes: 1
      })
      await league({ betweenDivisions: 'own', startCount: '0-0' })

      await reconnect(phone)
      expect(await phone.client.outboxSummary()).deep.include({
        count: 0,
        games: {}
      })
      expect(await readBack(gameId)).deep.equals(shown)
      session.close()
      await phone.client.sessionRefused()
    })
  })
})
