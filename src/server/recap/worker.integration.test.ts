import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import type { GumboPlay } from '../../common/gumboPlay'
import {
  type FakeAnthropic,
  fakeAnthropic,
  fakeRecap
} from '../../test/fakeAnthropic'
import {
  fixtureUserId,
  insertFixtureUsers
} from '../../test/insertFixtureUsers'
import { nodeInstance } from '../../test/nodeInstance'
import { asManual, walkOffGame, withTyped } from '../../test/recapGames'
import { type RecapWorld, recapWorld } from '../../test/recapWorld'
import {
  asImportedWithPitches,
  AWAY_PLAYERS,
  HOME_PLAYERS,
  REPLAY_TEAMS
} from '../../test/replayGameFixture'
import {
  databaseUrlOf,
  openScopeSocket,
  type ScopeSocket
} from '../../test/screenScopeNotices'
import { statsDatabase } from '../../test/statsDatabase'
import { createSession } from '../auth/sessions'
import type { Stoppable } from '../backgroundJobs'
import type { Database } from '../db/database'
import { attachGameSocket } from '../socket/gameSocket'
import {
  RECAP_CONTEXT_TOKENS,
  type RecapOutcome,
  type RecapWriter,
  recapWriter
} from './model'
import { claimRecaps } from './queue'
import { startRecapWorker } from './worker'

type Call = Parameters<RecapWriter>[0]

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
const until = async (
  what: string,
  done: () => boolean | Promise<boolean>
): Promise<void> => {
  const deadline = Date.now() + 10_000
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error(`Never came: ${what}`)
    await wait(10)
  }
}

describe('the recap worker', function () {
  this.timeout(120000)
  let world: RecapWorld
  // Before the database's own teardown, which waits for nobody.
  after(async function () {
    await world?.close()
  })
  const fixture = statsDatabase('recapworker')
  let db: Kysely<Database>
  let model: FakeAnthropic
  let plays: GumboPlay[]
  let corrected: GumboPlay[]
  let games = 0
  let clock = 0
  let logged: string[] = []
  const workers: Stoppable[] = []

  before(async function () {
    db = fixture.db
    world = await recapWorld(db)
    model = await fakeAnthropic()
    plays = await walkOffGame()
    corrected = await walkOffGame(true)
  })
  after(async function () {
    await model?.close()
  })
  beforeEach(async function () {
    await db.deleteFrom('game_recaps').execute()
    clock = 0
    logged = []
    model.setRecap()
    model.calls.length = 0
    await world.heard()
  })
  afterEach(async function () {
    model.setRecap()
    await Promise.all(
      workers.splice(0).map(async each => {
        await each.stop()
      })
    )
  })

  const work = (write: RecapWriter, database = db): Stoppable => {
    const worker = startRecapWorker({
      db: database,
      write,
      log: line => logged.push(line),
      now: () => clock,
      tickMs: 10
    })
    workers.push(worker)
    return worker
  }
  const writer = (
    key: string | null = 'test-key',
    baseUrl = model.baseUrl
  ): RecapWriter =>
    recapWriter(key == null ? null : { apiKey: key, baseUrl }, {
      log: line => logged.push(line)
    })
  /** A finished game whose recap is due. */
  const due = async (scored = plays): Promise<string> => {
    const gameId = `gam_work_${(games += 1)}`
    await world.addGame(gameId)
    await world.post(gameId, scored)
    return gameId
  }
  const status = async (gameId: string): Promise<string | undefined> =>
    (await world.row(gameId))?.status
  const comeDue = async (gameId: string): Promise<void> => {
    await db
      .updateTable('game_recaps')
      .set({ available_at: sql<Date>`now()` })
      .where('game_id', '=', gameId)
      .execute()
  }
  const written = ({ input }: Call): RecapOutcome => ({
    kind: 'written',
    document: fakeRecap(input) as never
  })
  /** A writer whose calls wait to be answered one by one. */
  const byHand = (): {
    calls: Array<Call & { answer: (outcome: RecapOutcome) => void }>
    write: RecapWriter
  } => {
    const calls: Array<Call & { answer: (outcome: RecapOutcome) => void }> = []
    return {
      calls,
      write: async call =>
        await new Promise(resolve => {
          calls.push({ ...call, answer: resolve })
          call.signal?.addEventListener('abort', () => {
            resolve({ kind: 'failed', cause: 'outside', reason: 'stopped' })
          })
        })
    }
  }

  it('writes a due recap, which a post never waits for', async function () {
    model.setRecap({ hold: true })
    work(writer())
    const gameId = await due()
    // The post has answered, and the model has not.
    await until('the request', () => model.calls.length === 1)
    expect(await world.row(gameId)).deep.include({
      status: 'pending',
      attempts: 1
    })
    // A post while it is out is answered as ever.
    await world.post(gameId, plays)
    model.setRecap()
    await until('the recap', async () => (await status(gameId)) === 'ready')
    const row = (await world.row(gameId))!
    expect(row).deep.include({
      attempts: 1,
      lease_id: null,
      failure: null,
      document: fakeRecap(model.calls[0].recap!)
    })
    expect(row.context_version).match(/^[0-9a-f]{64}$/)
    const scope = row.names_scope as { ids: number[]; teams: unknown[] }
    expect(scope.ids).includes.members([9101, 9201])
    // Ids and teams, and nobody's name.
    expect(JSON.stringify(scope)).not.match(/Judge|Aaron/)
    expect(await world.heard()).deep.equals([gameId, gameId])
  })

  it('asks for the model set through another server process, from the next recap on', async function () {
    const provider = { apiKey: 'test-key', baseUrl: model.baseUrl }
    const other = await nodeInstance(await databaseUrlOf(db), {
      tess: provider,
      recap: provider
    })
    try {
      await insertFixtureUsers(db, {
        id: 9401,
        display_name: 'Demo Admin',
        login_enabled: true,
        is_admin: true
      })
      const { token } = await createSession(db, fixtureUserId(9401), 'admin')
      // The worker runs before, during and after the change.
      work(writer())
      const askedOf = async (): Promise<string | undefined> => {
        const gameId = await due()
        await until('the recap', async () => (await status(gameId)) === 'ready')
        return model.calls.filter(({ recap }) => recap != null).at(-1)?.model
      }
      expect(await askedOf()).equals('claude-sonnet-5-6')
      for (const [recapSlug, asked] of [
        ['claude-demo-1', 'claude-demo-1'],
        [null, 'claude-sonnet-5-6']
      ]) {
        const change = { recapSlug }
        const saved = await other.request(
          'PUT',
          '/node/model-settings',
          change,
          token
        )
        expect(saved.status).equals(200)
        expect(await askedOf()).equals(asked)
      }
    } finally {
      await other.close()
      await db.deleteFrom('system_settings').execute()
    }
  })

  it('sends the model no surname and no part of a typed name', async function () {
    await db.updateTable('teams').set({ player_name_privacy: 'full' }).execute()
    const typed = withTyped(plays, ['Judge', 'Glasnow']).map(
      asImportedWithPitches
    )
    const manual = asManual(typed[2], 'Rizzo waves at strike three')
    const gameId = `gam_work_${(games += 1)}`
    await world.addGame(gameId)
    await world.post(
      gameId,
      [...typed.slice(0, 2), manual, ...typed.slice(3)],
      {
        system: 'outsideScorer',
        recap: 'queue'
      }
    )
    expect(await status(gameId)).equals('pending')
    work(writer())
    await until('the recap', async () => (await status(gameId)) === 'ready')
    await db.updateTable('teams').set({ player_name_privacy: null }).execute()
    const sent = JSON.stringify(model.calls[0])
    for (const { last } of [...AWAY_PLAYERS, ...HOME_PLAYERS])
      expect(sent).not.match(new RegExp(`\\b${last}\\b`))
    expect(sent).not.match(/\b(Aaron|Tyler)\b|strike three/)
    expect(sent).includes('Juan S')
  })

  it('tells the writer which game is softball', async function () {
    const hand = byHand()
    work(hand.write)
    for (const set of ['baseball', 'ipride'] as const) {
      await db
        .updateTable('teams')
        .set({
          game_rules: set === 'baseball' ? null : JSON.stringify({ set })
        })
        .where('id', 'in', [REPLAY_TEAMS.home.id, REPLAY_TEAMS.away.id])
        .execute()
      const gameId = await due()
      await until('its call', () => hand.calls.length === 1)
      const [call] = hand.calls.splice(0)
      expect(call, set).deep.include({ gameId, softball: set === 'ipride' })
      call.answer(written(call))
      await until('the recap', async () => (await status(gameId)) === 'ready')
    }
    await db.updateTable('teams').set({ game_rules: null }).execute()
  })

  it('has three requests open at most, however many are due', async function () {
    const all: string[] = []
    for (let i = 0; i < 8; i++) all.push(await due())
    const hand = byHand()
    work(hand.write)
    await until('three calls', () => hand.calls.length === 3)
    await wait(100)
    expect(hand.calls).lengthOf(3)
    // Only what it can write now is taken, the longest due first.
    expect(hand.calls.map(({ gameId }) => gameId).sort()).deep.equals(
      all.slice(0, 3).sort()
    )
    for (let answered = 0; answered < 8; answered++) {
      await until('the next call', () => hand.calls.length > answered)
      hand.calls[answered].answer(written(hand.calls[answered]))
    }
    for (const gameId of all)
      await until(gameId, async () => (await status(gameId)) === 'ready')
    expect(hand.calls).lengthOf(8)
  })

  it('shares due rows between two workers, never one row twice', async function () {
    for (let i = 0; i < 6; i++) await due()
    const hands = [byHand(), byHand()]
    for (const { write } of hands) work(write)
    await until(
      'six calls',
      () => hands[0].calls.length + hands[1].calls.length === 6
    )
    await wait(50)
    const taken = hands.flatMap(({ calls }) => calls.map(call => call.gameId))
    expect(new Set(taken).size).equals(6)
    expect(taken).lengthOf(6)
    for (const { calls } of hands)
      for (const call of calls) call.answer(written(call))
  })

  it('gives a busy provider’s attempt back, and takes nothing until it said to', async function () {
    const [first, second] = [await due(), await due()]
    model.setRecap({ fail: 429, retryAfterSec: 90 })
    work(writer())
    await until('both given back', async () => {
      const rows = [await world.row(first), await world.row(second)]
      return rows.every(row => row!.dueIn > 0 && row!.lease_id == null)
    })
    const asked = model.calls.length
    for (const gameId of [first, second]) {
      const row = (await world.row(gameId))!
      expect(row.status).equals('pending')
      expect(row.dueIn).within(80, 90)
      await comeDue(gameId)
    }
    model.setRecap()
    clock = 89_000
    await wait(100)
    expect(model.calls.length).equals(asked)
    clock = 90_000
    for (const gameId of [first, second])
      await until(gameId, async () => (await status(gameId)) === 'ready')
    expect((await world.row(first))!.attempts).equals(1)
  })

  it('waits longer each time a busy provider names no time, up to ten minutes', async function () {
    const [one, two] = [await due(), await due()]
    const hand = byHand()
    work(hand.write)
    const busy = async (
      call: (typeof hand.calls)[number],
      retryAfterMs: number | null = null
    ): Promise<number> => {
      call.answer({ kind: 'busy', status: 529, retryAfterMs })
      await until(
        'the attempt back',
        async () => (await world.row(call.gameId))!.lease_id == null
      )
      return Math.round((await world.row(call.gameId))!.dueIn / 30) * 30
    }
    // Two calls out together, both answered busy: one pause.
    await until('two calls', () => hand.calls.length === 2)
    const [a, b] = hand.calls.splice(0)
    expect([await busy(a), await busy(b)]).deep.equals([30, 30])
    await db.deleteFrom('game_recaps').where('game_id', '=', two).execute()
    const waits: number[] = []
    const next = async (
      afterSec: number
    ): Promise<(typeof hand.calls)[number]> => {
      clock += afterSec * 1000
      await comeDue(one)
      await until('the next call', () => hand.calls.length === 1)
      return hand.calls.splice(0)[0]
    }
    let last = 30
    for (let i = 0; i < 6; i++) {
      last = await busy(await next(last))
      waits.push(last)
    }
    expect(waits).deep.equals([60, 120, 240, 480, 600, 600])
    // It answered, if badly: the next pause is a first one again.
    ;(await next(600)).answer({
      kind: 'failed',
      cause: 'outside',
      reason: 'HTTP 500'
    })
    await until(
      'the failure',
      async () => (await world.row(one))!.lease_id == null
    )
    expect(await busy(await next(0))).equals(30)
    // No provider is waited for longer than a day.
    expect(await busy(await next(30), 1e12)).equals(86_400)
  })

  it('gives back unasked what it took as the provider turned busy', async function () {
    const first = await due()
    const hand = byHand()
    // Holds the second game's reading until the first one's answer is in.
    let letRead = (): void => undefined
    const reading = new Promise<void>(resolve => {
      letRead = resolve
    })
    let snapshots = 0
    const slow = new Proxy(db, {
      get: (target, key) => {
        if (key === 'transaction' && ++snapshots === 2)
          return () => ({
            setIsolationLevel: (level: 'repeatable read') => ({
              execute: async (read: never) => {
                await reading
                return await target
                  .transaction()
                  .setIsolationLevel(level)
                  .execute(read)
              }
            })
          })
        const value = Reflect.get(target, key) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
    work(hand.write, slow)
    await until('the first call', () => hand.calls.length === 1)
    const second = await due()
    await until('the second taken', () => snapshots === 2)
    hand.calls[0].answer({ kind: 'busy', status: 429, retryAfterMs: 60_000 })
    await wait(20)
    letRead()
    for (const gameId of [first, second])
      await until(
        gameId,
        async () => (await world.row(gameId))!.lease_id == null
      )
    expect(hand.calls).lengthOf(1)
    expect(await world.row(second)).deep.include({
      status: 'pending',
      attempts: 0
    })
    expect((await world.row(second))!.dueIn).within(50, 60)
  })

  it('takes again a row whose worker died, and fails it after a third', async function () {
    const gameId = await due()
    for (const attempt of [1, 2, 3]) {
      const [claimed] = await claimRecaps(db, 3)
      expect(claimed).deep.include({ gameId, attempt })
      expect((await world.row(gameId))!.dueIn).within(350, 360)
      expect(await claimRecaps(db, 3)).deep.equals([])
      await comeDue(gameId)
    }
    await world.heard()
    expect(await claimRecaps(db, 3)).deep.equals([])
    const row = await world.row(gameId)
    expect(row).deep.include({
      status: 'failed',
      failure: 'outside',
      attempts: 3,
      lease_id: null
    })
    expect(row!.dueIn).within(590, 600)
    expect(await world.heard()).deep.equals([gameId])
    // A failed row is nobody's to take, however old.
    await comeDue(gameId)
    expect(await claimRecaps(db, 3)).deep.equals([])
  })

  it('tries at 10 and 60 seconds, then stores whose failure it was', async function () {
    const closed = createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
    const { port } = closed.address() as AddressInfo
    await new Promise(resolve => closed.close(resolve))
    const long = Array.from({ length: 401 }, () => 'word').join(' ')
    const document = fakeRecap({ date: 'x', away: {}, home: {} }) as object
    const countOver: RecapWriter = recapWriter(
      { apiKey: 'test-key', baseUrl: model.baseUrl },
      {
        log: line => logged.push(line),
        fetch: async () =>
          Response.json({ input_tokens: RECAP_CONTEXT_TOKENS + 1 })
      }
    )
    const cases: Array<
      [string, 'game' | 'outside', RecapWriter, (() => void)?]
    > = [
      ['no key', 'outside', writer(null)],
      ...[401, 403, 404, 500].map(
        (fail): [string, 'game' | 'outside', RecapWriter, (() => void)?] => [
          String(fail),
          'outside',
          writer(),
          () => {
            model.setRecap({ fail })
          }
        ]
      ),
      [
        'a refused connection',
        'outside',
        writer('test-key', `http://127.0.0.1:${port}/v1`)
      ],
      [
        'a refusal',
        'game',
        writer(),
        () => {
          model.setRecap({ fail: 'refusal' })
        }
      ],
      [
        'an invalid document',
        'game',
        writer(),
        () => {
          model.setRecap({ document: { headline: 'Only this' } })
        }
      ],
      [
        'a document over its length',
        'game',
        writer(),
        () => {
          model.setRecap({
            document: {
              ...document,
              dateLine: 'April 18, 2026',
              paragraphs: [[{ text: long, kind: 'summary', plays: [] }]]
            }
          })
        }
      ],
      [
        'an input over the limit',
        'game',
        async call =>
          await countOver({
            ...call,
            input: {
              ...call.input,
              venue: 'x'.repeat(RECAP_CONTEXT_TOKENS * 2)
            }
          })
      ]
    ]
    for (const [what, failure, write, script] of cases) {
      model.setRecap()
      script?.()
      const gameId = await due()
      await world.heard()
      const worker = work(write)
      for (const [attempt, seconds] of [
        [1, 10],
        [2, 60]
      ] as const) {
        await until(`${what}, attempt ${attempt}`, async () => {
          const row = (await world.row(gameId))!
          return row.attempts === attempt && row.lease_id == null
        })
        const row = (await world.row(gameId))!
        expect(row, what).deep.include({ status: 'pending', failure: null })
        expect(row.dueIn, what).within(seconds - 5, seconds)
        await comeDue(gameId)
      }
      await until(what, async () => (await status(gameId)) === 'failed')
      const row = (await world.row(gameId))!
      expect(row, what).deep.include({ failure, attempts: 3, document: null })
      if (failure === 'outside') expect(row.dueIn, what).within(590, 600)
      // Only the last of them is news.
      expect(await world.heard(), what).deep.equals([gameId])
      // Nothing takes a failed row, whatever its time says.
      await comeDue(gameId)
      await wait(40)
      expect(await status(gameId), what).equals('failed')
      await worker.stop()
    }
  })

  it('drops what it wrote of a game that has moved on', async function () {
    const last = plays.at(-1)!.about.atBatIndex
    const hand = byHand()
    work(hand.write)
    const answered = async (
      change: (gameId: string) => Promise<void>
    ): Promise<string> => {
      const gameId = await due()
      await until('its call', () => hand.calls.length === 1)
      const [call] = hand.calls.splice(0)
      await change(gameId)
      const before = await world.row(gameId)
      const said = logged.length
      call.answer(written(call))
      await until('the drop', () => logged.length > said)
      expect(logged.at(-1)).equals(
        `recap ${gameId}: dropped, its game has moved on`
      )
      // What the change left is untouched.
      const strip = ({ dueIn: _due, ...row }: any): unknown => row
      expect(before == null ? before : strip(before)).deep.equals(
        before == null
          ? await world.row(gameId)
          : strip(await world.row(gameId))
      )
      return gameId
    }
    const superseded = await answered(async gameId => {
      await world.post(gameId, corrected)
    })
    expect(await world.row(superseded)).deep.include({
      status: 'pending',
      attempts: 0
    })
    const reopened = await answered(async gameId => {
      await world.post(gameId, [], { remove: [last] })
    })
    expect(await world.row(reopened)).equals(undefined)
    const cancelled = await answered(async gameId => {
      await db
        .updateTable('games')
        .set({ status: 'cancelled' })
        .where('id', '=', gameId)
        .execute()
    })
    // Its lease runs out, and the next look finds nothing to write.
    await comeDue(cancelled)
    await until(
      'the row to go',
      async () => (await world.row(cancelled)) == null
    )
    expect(hand.calls).lengthOf(0)
  })

  it('retries a game that would not read, saying where and never what', async function () {
    const gameId = await due()
    const garbled = db.withPlugin({
      transformQuery: ({ node }) => {
        if (JSON.stringify(node).includes('home_league'))
          throw new RangeError('Judge singles')
        return node
      },
      transformResult: async ({ result }) => result
    })
    work(writer(), garbled)
    await until('the failure', async () => {
      const row = (await world.row(gameId))!
      return row.attempts === 1 && row.lease_id == null
    })
    expect(model.calls).lengthOf(0)
    expect(logged).lengthOf(1)
    expect(logged[0]).match(
      new RegExp(`^recap ${gameId}: its game would not read: \\w*Error at `)
    )
    expect(logged[0]).not.includes('Judge')
  })

  it('gives its attempts back when it stops, and leaves the rest', async function () {
    const gameId = await due()
    model.setRecap({ hold: true })
    const worker = work(writer())
    await until('the request', () => model.calls.length === 1)
    await worker.stop()
    const row = (await world.row(gameId))!
    expect(row).deep.include({
      status: 'pending',
      attempts: 0,
      lease_id: null
    })
    expect(row.dueIn).most(0)
    model.setRecap()
    await wait(50)
    expect(model.calls).lengthOf(1)
  })

  it('says so and goes on when the database fails it', async function () {
    const gameId = await due()
    const hand = byHand()
    let failing: string | undefined = 'claim'
    const flaky = db.withPlugin({
      transformQuery: ({ node }) => {
        const text = JSON.stringify(node)
        if (failing === 'claim' && text.includes('skip locked'))
          throw new TypeError('Judge')
        if (failing === 'finish' && text.includes("status = 'ready'"))
          throw new TypeError('Judge')
        return node
      },
      transformResult: async ({ result }) => result
    })
    work(hand.write, flaky)
    await until('the claim to fail', () => logged.length > 0)
    expect(logged[0]).match(/^recaps: none taken: TypeError at /)
    failing = 'finish'
    await until('its call', () => hand.calls.length === 1)
    logged = []
    hand.calls[0].answer(written(hand.calls[0]))
    await until('the finish to fail', () => logged.length > 0)
    expect(logged[0]).match(
      new RegExp(`^recap ${gameId}: left to its lease: TypeError at `)
    )
    expect(await world.row(gameId)).deep.include({
      status: 'pending',
      attempts: 1
    })
  })

  describe('told on the socket', function () {
    let server: Server
    let handle: ReturnType<typeof attachGameSocket>
    const sockets: ScopeSocket[] = []
    before(async function () {
      server = createServer()
      handle = attachGameSocket(server, db, await databaseUrlOf(db), {
        pingMs: 60_000,
        stopSignals: null,
        log: () => undefined,
        screenNoticeSpreadMs: 0,
        fanout: { log: () => undefined },
        screenScopes: { log: () => undefined }
      })
      await handle.fanout.listening
      await handle.screenScopes.listening
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      await insertFixtureUsers(db, {
        id: 9301,
        display_name: 'Casey Fan',
        login_enabled: true
      })
      await db
        .insertInto('memberships')
        .values({
          id: 'mem_recap_fan',
          user_id: fixtureUserId(9301),
          team_id: REPLAY_TEAMS.home.id,
          role: 'member'
        })
        .execute()
    })
    after(async function () {
      for (const each of sockets) each.close()
      await handle?.close()
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
        server.closeAllConnections()
      })
    })

    it('reaches a socket that holds the game, once the recap can be read, and no screen', async function () {
      const gameId = await due()
      await db
        .updateTable('games')
        .set({ division_id: 'sea_demo' })
        .where('id', '=', gameId)
        .execute()
      await world.heard()
      const { token } = await createSession(db, fixtureUserId(9301), 'recap')
      const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket`
      const open = async (ask: object): Promise<ScopeSocket> => {
        const socket = await openScopeSocket(url, token)
        sockets.push(socket)
        expect(
          await socket.ask({ type: 'subscribe', ...ask }),
          JSON.stringify(ask)
        ).deep.include({ type: 'subscribed' })
        return socket
      }
      const game = await open({ gameId })
      const screens = [
        await open({ scope: 'home' }),
        await open({ scope: 'schedule' }),
        await open({ scope: 'team', teamId: REPLAY_TEAMS.home.id }),
        await open({ scope: 'event', gameId }),
        await open({ scope: 'group', kind: 'division', groupId: 'sea_demo' })
      ]
      // Whatever the post itself said has been heard by now.
      await wait(400)
      const before = [game, ...screens].map(({ frames }) => frames.length)
      const statuses: Array<string | undefined> = []
      const write: RecapWriter = async call => {
        statuses.push(await status(gameId))
        return written(call)
      }
      work(write)
      await until('the frame', () => game.frames.length > before[0])
      expect(await status(gameId)).equals('ready')
      expect(statuses).deep.equals(['pending'])
      await wait(400)
      const [frame, ...more] = game.frames.slice(before[0]) as any[]
      expect(more).deep.equals([])
      const { at, ...rest } = frame
      expect(rest).deep.equals({
        type: 'change',
        gameId,
        kind: 'recap',
        data: {}
      })
      expect(Date.parse(at)).greaterThan(0)
      screens.forEach(({ frames }, i) => {
        expect(frames).lengthOf(before[i + 1])
      })
    })
  })
})
