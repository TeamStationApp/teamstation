import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { before, describe, it } from 'mocha'

import type { GumboPlay } from '../../common/gumboPlay'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { walkOffGame } from '../../test/recapGames'
import { AWAY_PLAYERS, HOME_PLAYERS } from '../../test/replayGameFixture'
import { statsDatabase } from '../../test/statsDatabase'
import type { Database } from '../db/database'
import { GAME_OVER_TYPE, hasRecapPlaysSql } from '../games/scoringActivity'
import { recapHeader, recapMaterial } from './input'

const GAME = 'gam_demo'

describe('recap input from the database', function () {
  this.timeout(60000)
  const fixture = statsDatabase('recapinput')
  let db: Kysely<Database>
  let plays: GumboPlay[]

  /** Stores these documents as the game's only plays. */
  async function store(documents: unknown[]): Promise<void> {
    await db.deleteFrom('events').where('gameId', '=', GAME).execute()
    if (documents.length > 0)
      await db
        .insertInto('events')
        .values(
          documents.map((gumbo, at) => ({
            id: `evt_recap_${at}`,
            gameId: GAME,
            gumbo: JSON.stringify(gumbo)
          }))
        )
        .execute()
  }
  const hasPlays = async (): Promise<boolean> =>
    (
      await db
        .selectFrom('games')
        .select(hasRecapPlaysSql.as('has'))
        .where('id', '=', GAME)
        .executeTakeFirstOrThrow()
    ).has
  /** The statements `read` makes. */
  async function statementsOf(
    read: (counted: Kysely<Database>) => Promise<unknown>
  ): Promise<number> {
    let statements = 0
    await read(
      db.withPlugin({
        transformQuery: ({ node }) => {
          statements += 1
          return node
        },
        transformResult: async ({ result }) => result
      })
    )
    return statements
  }

  before(async function () {
    db = fixture.db
    plays = await walkOffGame()
    await insertFixtureUsers(
      db,
      [...AWAY_PLAYERS, ...HOME_PLAYERS].map(({ gumboId, first, last }) => ({
        id: gumboId,
        display_name: `${first} ${last}`,
        first_name: first,
        last_name: last
      }))
    )
    await db
      .insertInto('leagues')
      .values({
        id: 'lea_recap',
        name: 'Demo League',
        locality: JSON.stringify({ timezone: 'America/Denver' })
      })
      .execute()
    await db
      .updateTable('teams')
      .set({ league_id: 'lea_recap' })
      .where('id', '=', 'tem_away')
      .execute()
    await db
      .updateTable('games')
      .set({
        start_at: new Date('2026-04-19T02:00:00Z'),
        status: 'final',
        venue: ' Riverside Park Field 2 ',
        away_score: 4,
        home_score: 5
      })
      .where('id', '=', GAME)
      .execute()
  })

  it('heads a game with its teams, scores, venue and own evening, in one query', async function () {
    const header = {
      date: 'April 18, 2026',
      weekday: 'Saturday',
      venue: 'Riverside Park Field 2',
      home: { name: 'Demo Hawks', score: 5 },
      away: { name: 'Demo Owls', score: 4 }
    }
    expect(await recapHeader(db, GAME)).deep.equals(header)
    expect(
      await statementsOf(async counted => await recapHeader(counted, GAME))
    ).equals(1)
    expect(await recapHeader(db, 'gam_none')).equals(null)

    // The venue of its field comes before the league's zone.
    await db
      .insertInto('venues')
      .values({
        id: 'ven_recap',
        google_place_id: 'place_recap',
        name: 'Riverside Park',
        address: '1 Example Way',
        latitude: 35.67,
        longitude: 139.65,
        timezone: 'Asia/Tokyo'
      })
      .execute()
    await db
      .insertInto('venue_fields')
      .values({
        id: 'vfd_recap',
        venue_id: 'ven_recap',
        name: 'Field 2',
        sizes: ['50/70']
      })
      .execute()
    await db
      .updateTable('games')
      .set({ field_id: 'vfd_recap', field_size: '50/70', venue: '' })
      .where('id', '=', GAME)
      .execute()
    const { venue: _venue, ...unplaced } = header
    expect(await recapHeader(db, GAME)).deep.equals({
      ...unplaced,
      date: 'April 19, 2026',
      weekday: 'Sunday'
    })
    await db
      .updateTable('games')
      .set({ field_id: null, field_size: null, venue: header.venue })
      .where('id', '=', GAME)
      .execute()
  })

  it('has nothing to tell of a game without a play, by the one rule in both forms', async function () {
    const row = (atBatIndex: number, eventType?: string): unknown => ({
      about: { atBatIndex, inning: 1, halfInning: 'top' },
      result: { eventType, awayScore: 0, homeScore: 0 }
    })
    const cases: Array<[unknown[], boolean]> = [
      [[], false],
      [[row(0, GAME_OVER_TYPE)], false],
      [[row(0, 'pitching_substitution'), row(1, GAME_OVER_TYPE)], false],
      [[row(0, 'intent_walk'), row(1, GAME_OVER_TYPE)], true],
      [[row(0)], true]
    ]
    for (const [documents, has] of cases) {
      await store(documents)
      expect(await hasPlays(), JSON.stringify(documents)).equals(has)
      expect((await recapMaterial(db, GAME)) != null).equals(has)
    }
    expect(await recapMaterial(db, 'gam_none')).equals(null)
  })

  it('reads a game under spoken names, whatever its teams show', async function () {
    await store(plays)
    for (const [format, judge] of [
      [null, 'Aaron J'],
      ['full', 'Aaron J'],
      ['initialLast', undefined]
    ] as const) {
      await db
        .updateTable('teams')
        .set({ player_name_privacy: format })
        .where('id', 'in', ['tem_home', 'tem_away'])
        .execute()
      const material = await recapMaterial(db, GAME)
      const words = JSON.stringify(material?.input)
      for (const { last } of [...AWAY_PLAYERS, ...HOME_PLAYERS])
        expect(words, String(format)).not.match(new RegExp(`\\b${last}\\b`))
      const { input, scope } = material!
      if (judge != null) expect(input.plays[1].batter).equals(judge)
      expect(input.facts).deep.include({ winner: 'Demo Hawks', walkOff: true })
      expect(input.facts.boxScore.home?.batting).lengthOf(9)
      expect(input.plays.map(({ play }) => play)).deep.equals(
        plays
          .filter(({ result }) => result.eventType !== GAME_OVER_TYPE)
          .map(({ about }) => about.atBatIndex)
      )
      expect(scope.ids).includes.members([9101, 9201])
    }
  })

  it('makes the same number of queries however long the game', async function () {
    const count = async (): Promise<number> =>
      await statementsOf(async counted => await recapMaterial(counted, GAME))
    await store(plays)
    const whole = await count()
    await store(plays.slice(0, 2))
    expect(await count()).equals(whole)
    expect(whole).lessThan(20)
  })
})
