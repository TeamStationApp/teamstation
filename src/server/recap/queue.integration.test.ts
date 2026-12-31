import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import type { GumboPlay } from '../../common/gumboPlay'
import { NO_OVERRIDES } from '../../common/scoreboard'
import { radarTargets } from '../../common/scoring/radarSpeeds'
import { fixtureUserId } from '../../test/insertFixtureUsers'
import { recordStatements } from '../../test/pgStatements'
import { walkOffGame } from '../../test/recapGames'
import { type RecapWorld, recapWorld } from '../../test/recapWorld'
import { asImportedWithPitches } from '../../test/replayGameFixture'
import { statsDatabase } from '../../test/statsDatabase'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { refoldScoredGames } from '../dev/refoldScoredGames'
import { convertImportedGames } from '../events/convertImportedGames'
import { addPlayEvents } from '../events/playEventTimes'
import { gamePlaysDigest, readPlays } from '../events/postPlays'
import { refreshRadarSpeeds } from '../events/radarSpeeds'
import { swapOrReset } from '../games/resetSwap'
import { logScoreboard } from '../scoreboard/scoreboardLog'
import { askRecap, askRecapAgain, claimRecaps, recapDigest } from './queue'

/** What each write to a game does to its recap: the plan's event table. */
describe('the recap queue', function () {
  this.timeout(120000)
  let world: RecapWorld
  // Before the database's own teardown, which waits for nobody.
  after(async function () {
    await world?.close()
  })
  const fixture = statsDatabase('recapqueue')
  let db: Kysely<Database>
  let plays: GumboPlay[]
  let corrected: GumboPlay[]
  let games = 0
  /** A game of its own for each test. */
  let gameId = ''

  before(async function () {
    db = fixture.db
    world = await recapWorld(db)
    plays = await walkOffGame()
    corrected = await walkOffGame(true)
  })
  beforeEach(async function () {
    gameId = `gam_recap_${(games += 1)}`
    await world.addGame(gameId)
    await world.heard()
  })

  const gameRow = async (id = gameId): Promise<any> =>
    await db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  /** The digest a row for the game's plays as they stand would be given. */
  const digestNow = async (): Promise<string> =>
    recapDigest(await readPlays(db, gameId))
  const recapStatements = async (
    work: () => Promise<unknown>
  ): Promise<number> =>
    (await recordStatements(async () => await work())).sent.filter(({ text }) =>
      text.includes('game_recaps')
    ).length

  it('asks for a finished game’s first recap at once, and once', async function () {
    await world.post(gameId, plays.slice(0, 3))
    expect(await world.row(gameId)).equals(undefined)
    await world.post(gameId, plays)
    const row = await world.row(gameId)
    expect(row).deep.include({
      status: 'pending',
      attempts: 0,
      lease_id: null,
      document: null,
      failure: null,
      plays_digest: await digestNow()
    })
    expect(row!.dueIn).most(0)
    expect(await world.heard()).deep.equals([gameId])

    // The same plays again are the same recap, whatever state it is in.
    await world.post(gameId, plays)
    expect((await world.row(gameId))!.request_id).equals(row!.request_id)
    await world.settle(gameId, 'ready')
    await world.post(gameId, plays)
    expect(await world.row(gameId)).deep.include({
      status: 'ready',
      request_id: row!.request_id
    })
    expect(await world.heard()).deep.equals([])
  })

  it('keeps a finished recap through the speeds and tags the server writes itself, and not through a correction', async function () {
    await world.post(gameId, plays)
    await world.settle(gameId, 'ready')
    const { request_id: requestId } = (await world.row(gameId))!
    await world.heard()
    const stored = async (): Promise<string> =>
      await gamePlaysDigest(db, await gameRow())
    const kept = async (what: string): Promise<void> => {
      for (const recap of ['queue', 'forget'] as const) {
        await world.post(gameId, plays, { recap })
        expect(await world.row(gameId), `${what}, ${recap}`).deep.include({
          status: 'ready',
          request_id: requestId
        })
      }
      expect(await world.heard(), what).deep.equals([])
    }

    // The radar's speed of the first pitch comes after the final post.
    const { at } = (await readPlays(db, gameId)).flatMap(({ gumbo }) =>
      radarTargets(gumbo)
    )[0]
    let before = await stored()
    await logScoreboard(db, {
      gameId,
      version: 1,
      at,
      cause: 'publisher',
      actorId: null,
      publisher: { state: { pitchSpeed: 61 }, receivedAt: at },
      overrides: NO_OVERRIDES,
      radar: { pitchSpeed: 61 }
    })
    await refreshRadarSpeeds(db, gameId)
    expect(await stored(), 'the speed is in the plays').not.equals(before)
    await kept('a speed')

    // Plays without their tag identities are given new ones by the next post.
    await sql`update events set gumbo = gumbo - 'tagTargets'
      where "gameId" = ${gameId}`.execute(db)
    before = await stored()
    await kept('tags')
    expect(await stored(), 'the tags are in the plays').not.equals(before)

    await world.post(gameId, corrected)
    const row = (await world.row(gameId))!
    expect(row.status).equals('pending')
    expect(row.request_id).not.equals(requestId)
    expect(await world.heard()).deep.equals([gameId])
    await world.settle(gameId, 'ready')
    await world.post(gameId, plays, { recap: 'forget' })
    expect(await world.row(gameId)).equals(undefined)
    expect(await world.heard()).deep.equals([gameId])
  })

  it('makes no row for a game whose only play is its final score', async function () {
    await world.post(gameId, plays.slice(-1))
    expect((await gameRow()).status).equals('final')
    expect(await world.row(gameId)).equals(undefined)
    expect(await world.heard()).deep.equals([])
  })

  it('makes one request of five corrections in a row, each moving it on', async function () {
    await world.post(gameId, plays)
    const first = await world.row(gameId)
    await world.settle(gameId, 'ready')
    await world.heard()
    const requests = new Set([first!.request_id])
    for (const version of [corrected, plays, corrected, plays, corrected]) {
      await db
        .updateTable('game_recaps')
        .set({ available_at: sql<Date>`now() + interval '1 second'` })
        .where('game_id', '=', gameId)
        .execute()
      await world.post(gameId, version)
      const row = await world.row(gameId)
      requests.add(row!.request_id)
      expect(row).deep.include({
        status: 'pending',
        attempts: 0,
        document: null,
        context_version: null,
        names_scope: null
      })
      expect(row!.dueIn).within(15, 20)
    }
    expect(requests.size).equals(6)
    // The readers of the old text heard once that it is gone.
    expect(await world.heard()).deep.equals([gameId])
    // Nothing is due while corrections come, and then only the last.
    expect(await claimRecaps(db, 3)).deep.equals([])
    await db
      .updateTable('game_recaps')
      .set({ available_at: sql<Date>`now()` })
      .where('game_id', '=', gameId)
      .execute()
    const claimed = await claimRecaps(db, 3)
    expect(claimed.map(({ requestId }) => requestId)).deep.equals([
      (await world.row(gameId))!.request_id
    ])
  })

  it('writes a corrected game again though its recap had failed', async function () {
    for (const failure of ['game', 'outside'] as const) {
      await world.post(gameId, plays)
      await world.settle(gameId, { failure })
      await world.heard()
      const { request_id: before } = (await world.row(gameId))!
      await world.post(gameId, corrected)
      const row = await world.row(gameId)
      expect(row, failure).deep.include({
        status: 'pending',
        attempts: 0,
        failure: null,
        lease_id: null
      })
      expect(row!.request_id).not.equals(before)
      expect(row!.dueIn).within(15, 20)
      expect(await world.heard()).deep.equals([gameId])
      await world.post(gameId, plays)
    }
  })

  it('drops the recap of a game that is opened again or reset', async function () {
    const last = plays.at(-1)!.about.atBatIndex
    await world.post(gameId, plays)
    await world.settle(gameId, 'ready')
    await world.heard()
    await world.post(gameId, [], { remove: [last] })
    expect((await gameRow()).status).equals('inProgress')
    expect(await world.row(gameId)).equals(undefined)
    expect(await world.heard()).deep.equals([gameId])

    // Finished again, its first recap is due at once.
    await world.post(gameId, plays.slice(-1))
    expect((await world.row(gameId))!.dueIn).most(0)
    await world.heard()
    const game = await gameRow()
    await atomic(db, async trx => {
      const { reset } = await swapOrReset(trx, gameId, fixtureUserId(9101), {
        playsDigest: await gamePlaysDigest(trx, game),
        generation: game.play_generation
      })
      expect(reset).equals(true)
    })
    expect(await world.row(gameId)).equals(undefined)
    expect(await world.heard()).deep.equals([gameId])
  })

  it('asks for nothing when another writer changes a final game, and drops what it had', async function () {
    const imported = plays.map(asImportedWithPitches)
    await world.post(gameId, imported, { system: 'outsideScorer' })
    expect((await gameRow()).status).equals('final')
    expect(await world.row(gameId)).equals(undefined)

    await askRecap(db, gameId, await digestNow())
    await world.heard()
    // The same import again, as a repair may send, leaves it be.
    await world.post(gameId, imported, {
      system: 'outsideScorer',
      replaceFinal: true
    })
    expect(await world.row(gameId)).not.equals(undefined)
    expect(await world.heard()).deep.equals([])
    await world.post(gameId, corrected.map(asImportedWithPitches), {
      system: 'outsideScorer',
      replaceFinal: true
    })
    expect(await world.row(gameId)).equals(undefined)
    expect(await world.heard()).deep.equals([gameId])
  })

  it('makes no request of a refold or an import of several finished games', async function () {
    const several = ['a', 'b', 'c'].map(each => `${gameId}_${each}`)
    for (const id of several) {
      await world.addGame(id)
      await world.post(id, plays, { recap: 'forget' })
      // As an older engine left it: the refold writes this play again.
      await sql`update events set gumbo = jsonb_set(gumbo, '{result,rbi}', '9')
        where "gameId" = ${id} and "atBatIndex" = 1`.execute(db)
    }
    await askRecap(db, several[0], 'digest')
    const report = await refoldScoredGames(db)
    expect(report!.changed.map(each => each.gameId)).includes.members(several)
    for (const id of several) expect(await world.row(id)).equals(undefined)
    for (const id of several) {
      await world.addGame(`${id}_import`)
      await world.post(`${id}_import`, plays.map(asImportedWithPitches), {
        system: 'outsideScorer'
      })
      expect(await world.row(`${id}_import`)).equals(undefined)
    }
  })

  it('drops the recap of an imported game whose events or records are written', async function () {
    const imported = plays.map(asImportedWithPitches)
    await world.post(gameId, imported, { system: 'outsideScorer' })
    await askRecap(db, gameId, await digestNow())
    await world.heard()
    const event = (imported[1].playEvents as object[])[0]
    await addPlayEvents(db, gameId, {
      plays: [
        {
          atBatIndex: 1,
          playEvents: [{ ...event, startTime: '2026-04-18T18:01:00.000Z' }]
        }
      ]
    })
    expect(await world.row(gameId)).equals(undefined)
    expect(await world.heard()).deep.equals([gameId])

    const loseRecords = async (): Promise<void> => {
      await sql`update events set gumbo = gumbo - 'teamStation'
        where "gameId" = ${gameId}`.execute(db)
    }
    await askRecap(db, gameId, await digestNow())
    await loseRecords()
    await world.heard()
    const converted = await convertImportedGames(db, { gameIds: [gameId] })
    expect(converted).deep.include({ games: 1, failed: [] })
    expect(await world.row(gameId)).equals(undefined)
    expect(await world.heard()).deep.equals([gameId])

    // The migration that first made records runs before the table is made.
    await loseRecords()
    await db
      .transaction()
      .execute(async trx => {
        await sql`drop table game_recaps`.execute(trx)
        const early = await convertImportedGames(trx, {
          gameIds: [gameId],
          inTransaction: true
        })
        expect(early).deep.include({ games: 1, failed: [] })
        throw new Error('undone')
      })
      .catch((error: unknown) => {
        expect((error as Error).message).equals('undone')
      })
  })

  it('adds one statement to the post of a final game, and none to a live one', async function () {
    expect(
      await recapStatements(async () => {
        await world.post(gameId, plays.slice(0, 5))
      })
    ).equals(0)
    for (const version of [plays, corrected])
      expect(
        await recapStatements(async () => {
          await world.post(gameId, version)
        })
      ).equals(1)
    expect(
      await recapStatements(async () => {
        await world.post(gameId, plays, { recap: 'forget' })
      })
    ).equals(1)
  })

  it('takes one request from any number of visitors at once', async function () {
    const all = async (ask: () => Promise<void>): Promise<void> => {
      await Promise.all(Array.from({ length: 10 }, ask))
    }
    await world.post(gameId, plays, { recap: 'forget' })
    await all(async () => {
      await askRecap(db, gameId, 'digest')
    })
    const first = (await world.row(gameId))!
    expect(first).deep.include({ status: 'pending', plays_digest: 'digest' })
    expect(await world.heard()).deep.equals([gameId])

    const again = async (status: 'ready' | 'failed'): Promise<string> => {
      const { request_id: requestId } = (await world.row(gameId))!
      await all(async () => {
        await askRecapAgain(db, { gameId, requestId, status })
      })
      const row = (await world.row(gameId))!
      if (row.request_id !== requestId)
        expect(row).deep.include({
          status: 'pending',
          attempts: 0,
          failure: null,
          document: null,
          lease_id: null,
          plays_digest: 'digest'
        })
      return row.request_id === requestId ? 'left' : 'asked'
    }
    await world.settle(gameId, 'ready')
    expect(await again('ready')).equals('asked')
    expect(await world.heard()).deep.equals([gameId])
    await world.settle(gameId, { failure: 'outside', dueIn: 5 })
    expect(await again('failed')).equals('left')
    await world.settle(gameId, { failure: 'game', dueIn: -86400 })
    expect(await again('failed')).equals('left')
    expect(await world.heard()).deep.equals([])
    await world.settle(gameId, { failure: 'outside', dueIn: -1 })
    expect(await again('failed')).equals('asked')
    expect(await world.heard()).deep.equals([gameId])
  })
})
