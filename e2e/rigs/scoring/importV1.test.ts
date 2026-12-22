import { expect } from 'chai'
import { describe, it } from 'mocha'

import { memoryStore } from '../../../src/app/scoring/scoringSource'
import type { ScoringAction } from '../../../src/common/scoring/actions'
import { ScoringSession } from '../../../src/common/scoring/session'
import { setupOf } from '../../../src/common/scoring/state'
import {
  ball,
  close,
  game,
  strike,
  TEAMS as GAME_TEAMS
} from '../../../src/test/scoringGames'
import type { Sql } from '../umpires/seed'
import {
  type ApiCall,
  copyRecordings,
  copyScoreboardLog,
  IMPORT_V1,
  importAsV1,
  importBodyFor,
  storedPlays,
  teamPeople
} from './importV1'

interface Query {
  text: string
  values: unknown[]
}

/** A stack's SQL control that answers `select`s from `rows` and counts what it writes. */
function fakeSql(
  answers: Array<[RegExp, Array<Record<string, unknown>>]> = []
): { sql: Sql; queries: Query[] } {
  const queries: Query[] = []
  const sql: Sql = async (text, values = []) => {
    queries.push({ text, values })
    for (const [match, rows] of answers)
      if (match.test(text)) return { rows, rowCount: rows.length }
    return { rows: [], rowCount: 3 }
  }
  return { sql, queries }
}

const AWAY = GAME_TEAMS.away.id
const HOME = GAME_TEAMS.home.id
const TEAMS = { away: { id: AWAY }, home: { id: HOME } }
const TIMES = [
  '2026-12-22T18:02:30.000Z',
  '2026-12-22T18:02:43.000Z',
  '2026-12-22T18:02:56.000Z',
  '2026-12-22T18:03:09.000Z',
  '2026-12-22T18:03:09.000Z',
  '2026-12-22T18:03:22.000Z'
]

/** A strikeout and a ball, scored as the app scores them on its own clock, as the session holds them. */
async function scoredGame(): Promise<{
  setup: ReturnType<typeof setupOf>
  plays: unknown[]
}> {
  const setup = setupOf(game())
  let clock = new Date(TIMES[0])
  const session = await ScoringSession.open(
    memoryStore(),
    'gam_l',
    { gamePk: 'gam_l', teams: GAME_TEAMS, setup },
    { now: () => clock, setTimer: () => null, clearTimer: () => undefined }
  )
  try {
    const actions: ScoringAction[] = [ball, strike, strike, strike, close, ball]
    for (const [i, action] of actions.entries()) {
      clock = new Date(TIMES[i])
      expect(session.apply(action, { time: TIMES[i] }).problems).deep.equals([])
    }
    const picture = session.picture()
    return {
      setup,
      plays: [
        ...picture.plays.values(),
        ...(picture.current == null ? [] : [picture.current])
      ]
    }
  } finally {
    session.close()
  }
}

/** Import v1's people of both teams: each player's account by his team and number. */
function peopleCall(setup: ReturnType<typeof setupOf>): {
  call: ApiCall
  calls: Array<[string, string, unknown]>
} {
  const calls: Array<[string, string, unknown]> = []
  const call: ApiCall = async (method, path, body) => {
    calls.push([method, path, body])
    const people = /\/teams\/([^/]+)\/people$/.exec(path)
    if (method === 'GET' && people != null) {
      const team = people[1] === AWAY ? setup.sides.away : setup.sides.home
      return {
        status: 200,
        json: {
          people: [
            ...team.players.map(id => ({
              userId: `usr_${id}`,
              jersey: setup.players[id].jersey
            })),
            { userId: 'usr_coach', jersey: null }
          ]
        }
      }
    }
    if (method === 'PUT') return { status: 200, json: { plays: [] } }
    return { status: 404, json: null }
  }
  return { call, calls }
}

describe('import v1 parity', function () {
  it('reads a game’s stored plays in order', async function () {
    const { sql, queries } = fakeSql([
      [/from events/, [{ gumbo: { a: 1 } }, { gumbo: { a: 2 } }]]
    ])
    expect(await storedPlays(sql, 'gam_l')).deep.equals([{ a: 1 }, { a: 2 }])
    expect(queries[0].values).deep.equals(['gam_l'])
    expect(queries[0].text).includes('order by "atBatIndex"')
  })

  it('maps each team’s people by team and number, and says when import v1 refuses', async function () {
    const { setup } = await scoredGame()
    const { call } = peopleCall(setup)
    const people = await teamPeople(call, [AWAY])
    const first = setup.sides.away.players[0]
    expect(people.get(`${AWAY}#${setup.players[first].jersey}`)).equals(
      `usr_${first}`
    )
    expect([...people.values()]).not.to.include('usr_coach')
    const refused: ApiCall = async () => ({ status: 403, json: null })
    expect(
      await teamPeople(refused, [AWAY]).catch((e: unknown) => String(e))
    ).includes(`import v1 people of ${AWAY}: 403`)
  })

  it('opens the body with a roster action of the game’s starting setup and carries the v1 actions, times and importedFrom', async function () {
    const { setup, plays } = await scoredGame()
    const { call } = peopleCall(setup)
    const people = await teamPeople(call, [AWAY, HOME])
    const from = { system: 'teamstation-e2e', eventId: 'gam_l' }
    const body = importBodyFor(plays, setup, people, from, TEAMS)
    expect(body.importedFrom).deep.equals(from)
    expect(body.plays[0].index).equals(0)
    const roster = body.plays[0].actions[0] as {
      type: string
      kind: string
      setup: { players: Array<{ player: { userId: string } }> }
    }
    expect(roster).includes({ type: 'lineup', kind: 'roster' })
    expect(roster.setup.players.map(one => one.player.userId)).deep.equals(
      Object.values(setup.players).map(player => `usr_${player.id}`)
    )
    expect(body.plays[0].actionTimes[0]).equals('2026-12-22T18:02:30.000Z')
    expect(body.plays[0].actions.slice(1, 5)).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' }
    ])
    expect(body.plays[0].actionTimes.slice(1, 5)).deep.equals([
      '2026-12-22T18:02:30.000Z',
      '2026-12-22T18:02:43.000Z',
      '2026-12-22T18:02:56.000Z',
      '2026-12-22T18:03:09.000Z'
    ])
    expect(body.plays.map(play => play.index)).deep.equals(
      body.plays.map((_, i) => i)
    )
    // A player nobody wears the number of, or one the setup does not hold.
    expect(() => importBodyFor(plays, setup, new Map(), from, TEAMS)).throws(
      'Nobody wears'
    )
    const stranger = { ...setup, players: {} }
    expect(() => importBodyFor(plays, stranger, people, from, TEAMS)).throws(
      'No player'
    )
  })

  it('copies the recordings to the other game under new ids, with their anchors and media', async function () {
    const { sql, queries } = fakeSql([
      [
        /^select id, space_secret from videos/,
        [
          { id: 'vid_a', space_secret: 'a'.repeat(32) },
          { id: 'vid_b', space_secret: null }
        ]
      ]
    ])
    const media: Array<[string, string]> = []
    let n = 0
    const copied = await copyRecordings(
      sql,
      'gam_l',
      'gam_i',
      async (from, to) => {
        media.push([from, to])
      },
      () => `vid_new${++n}`,
      () => 'b'.repeat(32)
    )
    expect(copied).deep.equals([
      { from: 'vid_a', to: 'vid_new1' },
      { from: 'vid_b', to: 'vid_new2' }
    ])
    expect(media).deep.equals([
      ['vid_a', 'vid_new1'],
      ['vid_b', 'vid_new2']
    ])
    expect(queries[0].values).deep.equals(['gam_l'])
    const rows = queries.filter(q => q.text.includes('insert into videos'))
    expect(rows.map(q => q.values)).deep.equals([
      ['vid_a', 'vid_new1', 'gam_i', 'b'.repeat(32)],
      ['vid_b', 'vid_new2', 'gam_i', null]
    ])
    expect(rows[0].text).includes("jsonb_build_object('id'")
    const anchors = queries.filter(q =>
      q.text.includes('insert into video_wall_anchors')
    )
    expect(anchors.map(q => q.values)).deep.equals([
      ['vid_a', 'vid_new1'],
      ['vid_b', 'vid_new2']
    ])
    // The anchors of each copy follow its row, and its media its anchors.
    expect(
      queries.map(q => q.text.split(/\s+/).slice(0, 3).join(' '))
    ).deep.equals([
      'select id, space_secret',
      'insert into videos',
      'insert into video_wall_anchors',
      'insert into videos',
      'insert into video_wall_anchors'
    ])
  })

  it('copies every scoreboard_log row with each column unchanged but game_id', async function () {
    const { sql, queries } = fakeSql()
    expect(await copyScoreboardLog(sql, 'gam_l', 'gam_i')).equals(3)
    expect(queries[0].values).deep.equals(['gam_l', 'gam_i'])
    expect(queries[0].text.replace(/\s+/g, ' ')).includes(
      'insert into scoreboard_log (game_id, version, at, cause, actor_id, publisher, overrides, radar) select $2, version, at, cause, actor_id, publisher, overrides, radar from scoreboard_log where game_id = $1'
    )
  })

  it('copies the scoreboard log and the recordings before the PUT, and PUTs the body into the other game', async function () {
    const { setup, plays } = await scoredGame()
    const order: string[] = []
    const { sql: inner } = fakeSql([
      [/from events/, plays.map(gumbo => ({ gumbo }))],
      [
        /^select id, space_secret from videos/,
        [{ id: 'vid_a', space_secret: null }]
      ]
    ])
    const sql: Sql = async (text, values) => {
      order.push(text.trim().split(/\s+/).slice(0, 3).join(' '))
      return await inner(text, values)
    }
    const { call: people } = peopleCall(setup)
    const call: ApiCall = async (method, path, body) => {
      order.push(`${method} ${path}`)
      return await people(method, path, body)
    }
    const imported = await importAsV1(
      {
        sql,
        call,
        copyMedia: async () => {
          order.push('copy media')
        }
      },
      {
        from: 'gam_l',
        to: 'gam_i',
        setup,
        teams: TEAMS,
        importedFrom: { system: 'teamstation-e2e', eventId: 'gam_l' }
      }
    )
    expect(imported.put.status).equals(200)
    expect(imported.logRows).equals(3)
    expect(imported.recordings).length(1)
    expect(imported.body.plays.length).above(0)
    const log = order.indexOf('insert into scoreboard_log')
    const put = order.indexOf(`PUT ${IMPORT_V1}/games/gam_i/plays`)
    expect(log).equals(0)
    expect(order.indexOf('insert into videos')).within(log, put)
    expect(order.indexOf('copy media')).within(log, put)
    expect(put).equals(order.length - 1)
  })
})
