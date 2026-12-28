import { expect } from 'chai'
import express from 'express'
import { after, before, describe, it } from 'mocha'

import { asBattingRow, asBoxScore, asPitchingRow } from '../../common/api'
import { emptyStatExtras } from '../../common/statExtras'
import { userIdOfGumbo } from '../../common/userId'
import { asUserId } from '../../test/historicalUserIds'
import { statsDatabase } from '../../test/statsDatabase'
import type { MediaContext } from '../media/mediaContext'
import { errorHandler } from '../middleware/withErrors'
import { statSplits } from '../stats/splits'
import { teamsOf } from './players'
import { teamRoutes } from './teams'

const media: MediaContext = {
  ffmpegPath: 'ffmpeg',
  mediaRoot: '/tmp',
  mediaSecret: 'synthetic',
  publicUrl: 'http://example.com',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  }
}

describe('expanded statistics routes', function () {
  this.timeout(60000)
  const fixture = statsDatabase('routes')
  let server: ReturnType<express.Express['listen']>
  let base: string
  const ask = async (path: string, actor = 'admin'): Promise<Response> =>
    await fetch(`${base}${path}`, { headers: { 'x-test-actor': actor } })
  before(async function () {
    const { db, ids } = fixture
    await db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', userIdOfGumbo(ids[0]))
      .execute()
    const app = express()
    app.use((req, _res, next) => {
      const actor = req.header('x-test-actor')
      if (actor !== 'none')
        req.actor = {
          userId: userIdOfGumbo(
            asUserId(String(actor === 'admin' ? ids[0] : ids[1]))
          ),
          isAdmin: actor === 'admin',
          scopes: []
        }
      next()
    })
    app.use(teamRoutes(db, media))
    app.use(errorHandler)
    server = app.listen(0)
    const address = server.address()
    if (address == null || typeof address === 'string')
      throw new Error('Expected port')
    base = `http://127.0.0.1:${address.port}`
    await db
      .insertInto('game_player_stats')
      .values([
        {
          id: 'gps_pitcher',
          game_id: 'gam_demo',
          team_id: 'tem_home',
          gumbo_id: ids[0],
          extra: JSON.stringify({
            ...emptyStatExtras(),
            appeared: true,
            gs: 1,
            pitches: 3,
            pitchAb: 2,
            pitchSb: 1,
            pitchCs: 1
          }),
          pitch_h: 1
        },
        {
          id: 'gps_batter',
          game_id: 'gam_demo',
          team_id: 'tem_home',
          gumbo_id: ids[1],
          pa: 2,
          ab: 2,
          h: 1,
          extra: JSON.stringify({ ...emptyStatExtras(), roe: 1, firstPa: 4 })
        }
      ])
      .execute()
  })
  after(() => server?.close())
  it('keeps the batting array and exposes only actual pitching appearances', async function () {
    const batting = (
      (await (await ask('/teams/tem_home/stats')).json()) as unknown[]
    ).map(asBattingRow)
    expect(batting.map(row => row.userId)).deep.equals(
      [fixture.ids[1]].map(userIdOfGumbo)
    )
    expect(batting[0].roe).equals(1)
    const pitching = (
      (await (
        await ask('/teams/tem_home/stats?kind=pitching&divisionId=sea_demo')
      ).json()) as unknown[]
    ).map(asPitchingRow)
    expect(pitching).has.length(1)
    expect(pitching[0]).includes({
      userId: userIdOfGumbo(fixture.ids[0]),
      ip: '0.0',
      g: 1,
      pitches: 3,
      gs: 1
    })
    expect(pitching[0].rates).includes({ baa: 0.5, sbPct: 0.5 })
    expect(
      await (
        await ask('/teams/tem_home/stats?kind=pitching&divisionId=sea_missing')
      ).json()
    ).deep.equals([])
    // Signed in and not a member: the non-member view, whose figures are
    // kept for members.
    expect(
      (await ask('/teams/tem_home/stats?kind=pitching', 'stranger')).status
    ).equals(403)
    expect(
      (await ask('/teams/tem_home/stats?kind=pitching', 'none')).status
    ).equals(401)
    expect(
      (await teamsOf(fixture.db, [userIdOfGumbo(fixture.ids[0])])).map(team => [
        team.teamId,
        team.divisionId
      ])
    ).deep.equals([['tem_home', 'sea_demo']])
  })
  it('counts a player’s crossover in his team’s own division, by the game and split by the plate appearance', async function () {
    const { db, ids } = fixture
    await db
      .insertInto('divisions')
      .values({
        id: 'sea_visit',
        name: 'Demo Visitors',
        year: 2026,
        starts_on: '2026-03-01',
        ends_on: '2026-05-31'
      })
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: 'sea_demo', team_id: 'tem_home' },
        { division_id: 'sea_visit', team_id: 'tem_away' }
      ])
      .execute()
    const batter = ids[1]
    for (const [name, countsInBoth] of [
      ['both', true],
      ['one', false]
    ] as const) {
      const game = `gam_cross_${name}`
      await db
        .insertInto('games')
        .values({
          id: game,
          start_at: new Date('2026-04-04T17:00:00Z'),
          home_team_id: 'tem_home',
          away_team_id: 'tem_away',
          division_id: 'sea_demo',
          cross_division_id: 'sea_visit',
          counts_in_both: countsInBoth
        })
        .execute()
      await db
        .insertInto('game_player_stats')
        .values({
          id: `gps_cross_${name}`,
          game_id: game,
          team_id: 'tem_away',
          gumbo_id: batter,
          pa: 1,
          ab: 1,
          h: 1
        })
        .execute()
      await db
        .insertInto('plate_appearances')
        .values({
          id: `pap_cross_${name}`,
          game_id: game,
          is_pa: true,
          at_bat_index: 0,
          inning: 1,
          half_inning: 'top',
          batter_gumbo_id: batter,
          pitcher_gumbo_id: null,
          batting_team_id: 'tem_away',
          pitching_team_id: 'tem_home',
          outs_before: 0,
          ab: 1,
          h: 1,
          singles: 1
        })
        .execute()
    }
    const hits = async (division: string): Promise<number[]> =>
      (
        (await (
          await ask(`/teams/tem_away/stats?divisionId=${division}`)
        ).json()) as unknown[]
      )
        .map(asBattingRow)
        .map(row => row.h)
    expect(await hits('sea_visit')).deep.equals([1])
    // A division named with a team keeps the team's lines from games filed
    // there, whichever division those count in.
    expect(await hits('sea_demo')).deep.equals([2])
    const split = async (
      filter: Parameters<typeof statSplits>[2]['filter']
    ): Promise<unknown> =>
      (
        await statSplits(
          db,
          {
            isAdmin: true,
            teamIds: new Set(),
            divisionIds: new Set(),
            gameIds: new Set()
          },
          { perspective: 'batting', groupBy: ['division'], filter, limit: 10 }
        )
      )
        .map(row => [row.divisionId, row.h])
        .sort(([one], [two]) => String(one).localeCompare(String(two)))
    // One hit where the visitors play, and one where the other game is filed.
    expect(await split({ teamId: 'tem_away' })).deep.equals([
      ['sea_demo', 1],
      ['sea_visit', 1]
    ])
    expect(await split({ divisionId: 'sea_visit' })).deep.equals([
      ['sea_visit', 1]
    ])
  })
  it('orders stored appearances and legacy event fallback through merged identities', async function () {
    const { db, ids } = fixture
    await db
      .updateTable('game_player_stats')
      .set({
        pa: 1,
        ab: 1,
        extra: JSON.stringify({
          ...emptyStatExtras(),
          appeared: true,
          firstPa: 9
        })
      })
      .where('id', '=', 'gps_pitcher')
      .execute()
    let box = asBoxScore(await (await ask('/games/gam_demo/box-score')).json())
    expect(box.batting.map(row => row.userId)).deep.equals(
      [ids[1], ids[0]].map(userIdOfGumbo)
    )
    await db.updateTable('game_player_stats').set({ extra: null }).execute()
    await db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(ids[0]) })
      .where('id', '=', userIdOfGumbo(ids[2]))
      .execute()
    await db
      .insertInto('events')
      .values([
        {
          id: 'evt_first',
          gameId: 'gam_demo',
          gumbo: JSON.stringify({
            about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
            result: { eventType: 'single' },
            matchup: { batter: { id: ids[2] } }
          })
        },
        {
          id: 'evt_second',
          gameId: 'gam_demo',
          gumbo: JSON.stringify({
            about: { atBatIndex: 1, inning: 1, halfInning: 'top' },
            result: { eventType: 'single' },
            matchup: { batter: { id: ids[1] } }
          })
        },
        {
          id: 'evt_unnamed',
          gameId: 'gam_demo',
          gumbo: JSON.stringify({
            about: { atBatIndex: 2, inning: 1, halfInning: 'bottom' },
            result: { eventType: 'single' },
            matchup: { batter: {} }
          })
        }
      ])
      .execute()
    box = asBoxScore(await (await ask('/games/gam_demo/box-score')).json())
    expect(box.batting.map(row => row.userId)).deep.equals(
      [ids[0], ids[1]].map(userIdOfGumbo)
    )
  })
})
