import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asGameDetail,
  type GameLineupsResponse,
  type TeamLineups,
  type TeamStationClient
} from '../../common/api'
import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import { freshGame } from '../../common/scoring/lineup'
import { lineupOf } from '../../common/scoring/lineupHistory'
import { lineupsOf } from '../../common/scoring/state'
import { nativeStatistics } from '../../test/gameStatisticsFixture'
import { finalGame, replayContext } from '../../test/replayGameFixture'
import {
  lineOf,
  readTvStatistics,
  startingBox,
  statisticsAt
} from './replayStatistics'

const context = replayContext()
const game = asGameDetail({
  id: context.gamePk,
  status: 'scheduled',
  awayTeamId: context.teams.away.id,
  homeTeamId: context.teams.home.id,
  awayTeamName: 'Visitors',
  homeTeamName: 'Hosts',
  awayLogoUrl: null,
  homeLogoUrl: null,
  nonMemberView: false,
  divisionId: null,
  startAt: null,
  venue: null,
  homeScore: null,
  awayScore: null,
  ingestStatus: 'none',
  ingestMessage: null,
  videos: []
})
const initial = freshGame(
  game.id,
  context.teams,
  context.setup,
  undefined,
  BASEBALL_GAME_RULES
)
const side = (which: 'away' | 'home'): TeamLineups => ({
  teamId: context.teams[which].id,
  teamName: game[which === 'away' ? 'awayTeamName' : 'homeTeamName'],
  start: null,
  current: lineupOf(lineupsOf(initial), which, initial.gameData.players),
  changes: []
})
const lineups: GameLineupsResponse = {
  away: side('away'),
  home: side('home'),
  digest: '',
  generation: 1
}
const empty = { plays: [], currentPlay: null, generation: 1 }

describe('TV replay statistics source', () => {
  it('reads only the shared resource and preserves its initial and historical boxes', async () => {
    const stored = await finalGame()
    const data = nativeStatistics(game, stored)
    const calls: string[] = []
    const client = {
      gameStatistics: async (id: string) => {
        calls.push(id)
        return data
      }
    } as unknown as TeamStationClient
    const actual = await readTvStatistics(client, game.id)
    expect(calls).deep.equals([game.id])
    expect(statisticsAt(actual, 0).box).deep.equals(data.initial)
    expect(statisticsAt(actual, Infinity).box).deep.equals(
      data.boxes.at(-1)?.box
    )
    expect(statisticsAt(actual, 0).box).deep.equals(data.initial)
    // The board, the line and the teams are the player's hooks' to read.
    expect(actual).has.all.keys('boxes', 'message', 'failed')
    expect(actual.failed).equals(false)
    const box = data.initial!
    expect(lineOf(box).away.r).equals(box.away.runs)
    expect(lineOf(box).home.innings).deep.equals(box.home.innings)
  })
  it('says why at the moments whose player statistics are incomplete', async () => {
    const data = nativeStatistics(game, empty)
    data.boxes = [
      {
        at: 100,
        position: null,
        box: null,
        message: 'Incomplete imported players'
      }
    ]
    const client = {
      gameStatistics: async () => data
    } as unknown as TeamStationClient
    const actual = await readTvStatistics(client, game.id)
    expect(statisticsAt(actual, 99)).deep.equals({
      box: undefined,
      message: 'Statistics begin with the first recorded play.'
    })
    expect(statisticsAt(actual, 100)).deep.equals({
      box: undefined,
      message: 'Incomplete imported players'
    })
    expect(
      statisticsAt({ boxes: [], message: 'Loading statistics…' }, null).message
    ).equals('Loading statistics…')
    expect(statisticsAt({ boxes: [], message: null }, null).message).equals(
      null
    )
  })
  it('distinguishes unavailable data from denied and failed requests', async () => {
    const client = {
      gameStatistics: async () => nativeStatistics(game, empty)
    } as unknown as TeamStationClient
    expect((await readTvStatistics(client, game.id)).message).contains(
      'not available'
    )
    for (const status of [401, 403]) {
      client.gameStatistics = async () => {
        throw Object.assign(new Error('Denied'), { status })
      }
      const denied = await readTvStatistics(client, game.id)
      expect(denied.message).contains('do not have access')
      expect(denied.boxes).deep.equals([])
      expect(denied.failed).equals(false)
    }
    for (const error of [
      Object.assign(new Error('Unavailable'), { status: 503 }),
      new Error('Offline')
    ]) {
      client.gameStatistics = async () => {
        throw error
      }
      const failed = await readTvStatistics(client, game.id)
      expect(failed.message).contains('could not load')
      expect(failed.boxes).deep.equals([])
      expect(failed.failed).equals(true)
    }
    client.gameStatistics = async () =>
      nativeStatistics(game, await finalGame())
    expect((await readTvStatistics(client, game.id)).message).equals(null)
  })
  it('preserves zero-stat starting lineups without inventing past results', async () => {
    const box = startingBox(game, lineups)!
    expect(box.away.batting.map(row => row.id)).deep.equals(
      lineups.away.current!.batters.map(person => person.gumboId)
    )
    expect(box.away.runs).equals(0)
    expect(
      startingBox(game, {
        ...lineups,
        away: { ...lineups.away, current: null },
        home: { ...lineups.home, current: null }
      })
    ).equals(null)
  })
  it('fields the starters its rules name: a tenth fielder at SF keeps his place in the box', () => {
    const ten = rulesForGame({
      homeRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules },
      awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
    })
    const tenth = { gumboId: 9110, name: 'Tenth Fielder', jersey: '' }
    const withSf = structuredClone(lineups)
    withSf.away.current!.batters.push(tenth)
    withSf.away.current!.defense.SF = tenth
    const box = startingBox({ ...game, rules: ten }, withSf)!
    expect(box.away.batting.map(row => row.id)).deep.equals([
      ...lineups.away.current!.batters.map(person => person.gumboId),
      9110
    ])
    // A detail with no rules folds as Baseball, as one serving Baseball does.
    expect(
      startingBox({ ...game, rules: BASEBALL_GAME_RULES }, withSf)
    ).deep.equals(startingBox(game, withSf))
    expect(
      startingBox({ ...game, rules: BASEBALL_GAME_RULES }, lineups)
    ).deep.equals(startingBox(game, lineups))
  })
  it('gives an empty spot in a starting order no row', () => {
    const short = structuredClone(lineups)
    const { batters } = short.away.current!
    const present = batters.map(person => person.gumboId)
    batters.splice(1, 0, { gumboId: null, name: '', jersey: '', empty: true })
    expect(
      startingBox(game, short)!.away.batting.map(row => row.id)
    ).deep.equals(present)
  })
  it('keeps explicitly named unregistered starters without inventing an account', () => {
    const lineup = structuredClone(lineups)
    const batter = lineup.away.current!.batters[0]
    batter.gumboId = null
    const pitcher = lineup.home.current!.defense.P!
    pitcher.gumboId = null
    const box = startingBox(game, lineup)!
    expect(box.away.batting[0]).includes({ name: batter.name, ab: 0, h: 0 })
    expect(box.away.batting[0].id).lessThan(0)
    expect(box.home.pitching[0]).includes({
      name: pitcher.name,
      pc: 0,
      ip: '0.0'
    })
    expect(lineup.away.current!.batters[0].gumboId).equals(null)
  })
})
