import type { AddressInfo } from 'node:net'

import express from 'express'
import type { Kysely } from 'kysely'
import { after, before } from 'mocha'

import { asPostEventsBody } from '../common/gumboPlay'
import { makeId } from '../common/ids'
import { userIdOfGumbo } from '../common/userId'
import type { Database } from '../server/db/database'
import { postGamePlays } from '../server/events/postPlays'
import type { MediaContext } from '../server/media/mediaContext'
import { withActor } from '../server/middleware/withAuth'
import { errorHandler } from '../server/middleware/withErrors'
import { statsRoutes } from '../server/routes/stats'
import { teamRoutes } from '../server/routes/teams'
import { drain } from '../server/statsBuilder/builder'
import { BARE_GAME, FULL_GAME, game } from './advancedGames'
import { addGame, addPerson, addTeam, scratchDatabase } from './scoreboardKit'

export interface AdvancedWorld {
  readonly db: Kysely<Database>
  readonly home: string
  readonly away: string
  /** The division and year of each game: `full` 2026's, `bare` 2025's. */
  readonly divisions: { full: string; bare: string }
  readonly games: { full: string; bare: string }
  /** The user a number in the games stands for. */
  readonly userId: (player: number) => string
  /** What a route answers a site administrator, or somebody on no team. */
  readonly ask: (
    path: string,
    reader?: 'admin' | 'stranger'
  ) => Promise<{ status: number; body: any }>
}

/**
 * Two games between the same teams, posted as an outside scorer's and built,
 * with the team and player routes served over them.
 */
export function advancedWorld(label: string): AdvancedWorld {
  let db: Kysely<Database>
  let drop: (() => Promise<void>) | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  let home = ''
  let away = ''
  const divisions = { full: makeId('division'), bare: makeId('division') }
  const games = { full: '', bare: '' }
  const tokens = { admin: '', stranger: '' }
  const players = new Map<number, number>()

  before(async function () {
    ;({ db, drop } = await scratchDatabase(label))
    home = await addTeam(db, 'Demo Hawks')
    away = await addTeam(db, 'Demo Owls')
    tokens.admin = (await addPerson(db, 'admin', { isAdmin: true })).token
    tokens.stranger = (await addPerson(db, 'stranger')).token
    for (const player of Array.from({ length: 9 }, (_, i) => i + 1))
      for (const id of [player, player + 10])
        players.set(id, (await addPerson(db, `player${id}`)).gumboId)
    for (const [key, year, halves] of [
      ['full', 2026, FULL_GAME],
      ['bare', 2025, BARE_GAME]
    ] as const) {
      await db
        .insertInto('divisions')
        .values({
          id: divisions[key],
          name: `Demo ${year}`,
          year,
          starts_on: `${year}-03-01`,
          ends_on: `${year}-05-31`
        })
        .execute()
      games[key] = await addGame(db, {
        homeTeamId: home,
        awayTeamId: away,
        startAt: new Date(`${year}-05-02T18:00:00Z`)
      })
      await db
        .updateTable('games')
        .set({ division_id: divisions[key] })
        .where('id', '=', games[key])
        .execute()
      await postGamePlays(
        db,
        games[key],
        asPostEventsBody({
          mode: 'replace',
          source: { system: 'external' },
          plays: game(halves, 0, player => players.get(player)!)
        })
      )
      // Final once posted, so the builder leaves no gap between its builds.
      await db
        .updateTable('games')
        .set({ status: 'final' })
        .where('id', '=', games[key])
        .execute()
    }
    await drain(db, () => new Date())

    const app = express()
    app.use(withActor(db))
    app.use('/api/v1', teamRoutes(db, Object.create(null) as MediaContext))
    app.use('/api/v1', statsRoutes(db))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })
  after(async function () {
    server?.closeAllConnections()
    server?.close()
    await drop?.()
  })

  return {
    get db() {
      return db
    },
    get home() {
      return home
    },
    get away() {
      return away
    },
    divisions,
    games,
    userId: player => userIdOfGumbo(players.get(player)!),
    ask: async (path, reader = 'admin') => {
      const response = await fetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${tokens[reader]}` }
      })
      return { status: response.status, body: await response.json() }
    }
  }
}
