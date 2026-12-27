import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { asPostEventsBody } from '../../common/gumboPlay'
import {
  addGame,
  addPerson,
  addTeam,
  type Person,
  scratchDatabase
} from '../../test/scoreboardKit'
import type { Database } from '../db/database'
import { IMPORTS_MOVED, postGamePlays } from '../events/postPlays'
import { jsonBody } from '../jsonBody'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { eventRoutes } from '../routes/events'
import { storeLegacyGame } from './legacyGame'

/**
 * A stored legacy game, for fixtures: `storeLegacyGame` keeps an outside
 * body as the importer's posts were kept before import v1, while the same
 * body anywhere else is told to use import v1, and nothing of it is written.
 */
describe('a stored legacy game', function () {
  this.timeout(60000)
  let db: Kysely<Database>
  let drop: () => Promise<void>
  let server: Server
  let base = ''
  let scorer: Person
  let pitcher: Person
  let home = ''
  let away = ''

  /** An outside scorer's play: a typed batter and a pitcher by his id. */
  const outsideBody = (): Record<string, unknown> => ({
    mode: 'replace',
    source: { system: 'gameChanger' },
    plays: [
      {
        about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
        result: { eventType: 'single', awayScore: 0, homeScore: 0 },
        count: { outs: 0 },
        matchup: {
          batter: { fullName: 'Rowan Quill' },
          pitcher: { id: pitcher.gumboId, fullName: 'Typed Over' }
        },
        credits: [
          {
            eventType: 'single',
            teamId: 'away',
            creditUserId: null,
            credit: { name: 'Rowan Quill', role: 'batter', position: null }
          }
        ]
      }
    ]
  })

  /** Everything a post could write of a game: its row and its plays. */
  const written = async (gameId: string): Promise<unknown> => ({
    game: await db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow(),
    events: await db
      .selectFrom('events')
      .selectAll()
      .where('gameId', '=', gameId)
      .execute()
  })

  before(async function () {
    ;({ db, drop } = await scratchDatabase('legacy_game'))
    home = await addTeam(db, 'Legacy Hosts')
    away = await addTeam(db, 'Legacy Visitors')
    scorer = await addPerson(db, 'legacy-scorer', { owns: home })
    pitcher = await addPerson(db, 'legacy-pitcher', { owns: home })
    const app = express()
    app.use(withActor(db))
    app.use(jsonBody)
    app.use('/api/v1', eventRoutes(db))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async function () {
    server?.closeAllConnections()
    server?.close()
    await drop?.()
  })

  it('stores an outside body as external plays with its typed names', async function () {
    const gameId = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date()
    })
    await storeLegacyGame(db, gameId, outsideBody())
    const rows = await db
      .selectFrom('events')
      .select(['id', 'source', 'gumbo'])
      .where('gameId', '=', gameId)
      .execute()
    expect(rows).length(1)
    expect(rows[0].source).equals('external')
    const gumbo = rows[0].gumbo as {
      teamStation?: unknown
      matchup: { batter: Record<string, unknown>; pitcher: unknown }
      credits: Array<{ credit: Record<string, unknown> }>
    }
    // No record: the legacy read path reads it from its document.
    expect(gumbo.teamStation).equals(undefined)
    // The typed name of a man with no id is kept; one with an id is not.
    expect(gumbo.matchup.batter).deep.equals({ fullName: 'Rowan Quill' })
    expect(gumbo.matchup.pitcher).deep.equals({ id: pitcher.gumboId })
    expect(gumbo.credits[0].credit).deep.equals({
      name: 'Rowan Quill',
      role: 'batter',
      position: null
    })
    const credits = await db
      .selectFrom('eventCredits')
      .select(['typedName', 'creditGumboId', 'teamId'])
      .where('eventId', '=', rows[0].id)
      .execute()
    expect(credits).deep.equals([
      { typedName: 'Rowan Quill', creditGumboId: null, teamId: away }
    ])
    const game = await db
      .selectFrom('games')
      .select(['scoringOwner', 'imported_from'])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(game.scoringOwner).not.equals('teamstation')
    expect(game.imported_from).equals(null)
  })

  it('answers the same body through postGamePlays without the option, and through the route, with the 400, and writes nothing', async function () {
    const gameId = await addGame(db, {
      homeTeamId: home,
      awayTeamId: away,
      startAt: new Date()
    })
    const before = await written(gameId)
    const refused = await postGamePlays(
      db,
      gameId,
      asPostEventsBody(outsideBody())
    ).then(
      () => undefined,
      (error: unknown) => error
    )
    expect(refused).to.include({ code: 'badRequest', message: IMPORTS_MOVED })
    expect(await written(gameId)).deep.equals(before)

    const answer = await fetch(`${base}/games/${gameId}/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        authorization: `Bearer ${scorer.token}`
      },
      body: JSON.stringify(outsideBody())
    })
    expect(answer.status).equals(400)
    expect(((await answer.json()) as { message: string }).message).equals(
      IMPORTS_MOVED
    )
    expect(await written(gameId)).deep.equals(before)
  })
})
