import { expect } from 'chai'
import { describe, it } from 'mocha'

import { cleanGameRules } from '../../common/gameRules/types'
import { BASEBALL_GAME_RULES, rulesOf } from '../../common/scoring/gameRules'
import type { ScoringSession } from '../../common/scoring/session'
import { POSITIONS } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { ipride } from '../../test/softballRules'
import { PLACEHOLDER_AWAY, PLACEHOLDER_HOME } from './placeholderTeams'
import { PracticeClient } from './practiceClient'
import { PRACTICE_GAME_ID, type PracticeTeam } from './practiceGame'
import { PracticeScoringSource } from './practiceSource'

const APP = { baseUrl: 'https://api.example.test/api/v1', token: 'session' }
const REAL: PracticeTeam = {
  id: 'team-real',
  name: 'Ridgeview Dodgers',
  logoUrl: null,
  affiliations: 'Fall 2026',
  placeholder: false,
  roster: PLACEHOLDER_AWAY.roster.slice(0, 10).map((entry, index) => ({
    ...entry,
    userId: userIdOfGumbo(7001 + index),
    gumboId: 7001 + index
  }))
}

/** Opens a new practice game, as Start does. */
async function start(
  away: PracticeTeam,
  home: PracticeTeam
): Promise<ScoringSession> {
  const client = new PracticeClient(APP, away, home)
  return await new PracticeScoringSource().open(
    await client.game(PRACTICE_GAME_ID),
    await client.roster(away.id),
    await client.roster(home.id)
  )
}

describe('Practice Scoring game', function () {
  const teams: Array<[string, PracticeTeam]> = [
    ['a placeholder team', PLACEHOLDER_AWAY],
    ['a real roster', REAL],
    ['an empty roster', { ...REAL, roster: [] }]
  ]
  for (const [title, away] of teams)
    it(`opens in the top of the 1st with everybody of ${title} on the bench`, async function () {
      const { state } = await start(away, PLACEHOLDER_HOME)
      expect(state.liveData.linescore).includes({
        currentInning: 1,
        isTopInning: true
      })
      expect(state.liveData.plays.allPlays).deep.equals([])
      const { teams } = state.liveData.boxscore
      for (const side of [teams.away, teams.home]) {
        expect(side.battingOrder).deep.equals([])
        for (const position of POSITIONS)
          expect(side.defense[position], position).equals(null)
      }
      expect(teams.away.players).lengthOf(away.roster.length)
      expect(teams.home.players).lengthOf(PLACEHOLDER_HOME.roster.length)
      const players = Object.values(state.gameData.players)
      expect(players).lengthOf(
        away.roster.length + PLACEHOLDER_HOME.roster.length
      )
      expect(players.every(player => player.local)).equals(true)
    })

  it('is played by each team’s own rules, and a team with none by the other’s', async function () {
    const slow = { ...REAL, rules: ipride({ homeRunLimit: 3, fielders: 10 }) }
    const other = {
      ...REAL,
      id: 'team-other',
      rules: ipride({ homeRunLimit: 5, fielders: 10 })
    }
    const between = rulesOf((await start(slow, other)).state)
    expect(between.homeRunLimit).deep.equals({ home: 5, away: 3 })
    // Nothing waits for an answer before the first pitch.
    expect(between.pending).deep.equals([])

    const { state } = await start(slow, PLACEHOLDER_HOME)
    expect(rulesOf(state).homeRunLimit).deep.equals({ home: 3, away: 3 })
    for (const side of ['away', 'home'] as const) {
      const { battingOrder, defense } = state.liveData.boxscore.teams[side]
      expect(battingOrder, 'no spot of it, empty ones included').deep.equals([])
      expect(defense).has.property('SF').that.equals(null)
    }

    expect(
      rulesOf((await start(PLACEHOLDER_AWAY, PLACEHOLDER_HOME)).state)
    ).deep.equals(BASEBALL_GAME_RULES)
    // What the roster sheet offers a player's positions by.
    const client = new PracticeClient(APP, slow, PLACEHOLDER_HOME)
    for (const team of [slow, PLACEHOLDER_HOME])
      expect((await client.teamRules(team.id)).rules).deep.equals(
        cleanGameRules(slow.rules)
      )
  })

  for (const [title, gumboId] of [
    ['with a number of his own', 7001],
    ['who has none', null]
  ] as const)
    it(`leaves somebody on both rosters, ${title}, out of both sides`, async function () {
      const both = { ...REAL.roster[0], gumboId, shortName: 'On Both' }
      const [, ...others] = REAL.roster
      const away = { ...REAL, roster: [both, ...others] }
      const home = {
        ...PLACEHOLDER_HOME,
        roster: [both, ...PLACEHOLDER_HOME.roster]
      }
      const { state } = await start(away, home)
      const { teams } = state.liveData.boxscore
      expect(teams.away.players).lengthOf(others.length)
      expect(teams.home.players).lengthOf(PLACEHOLDER_HOME.roster.length)
      expect(JSON.stringify(state.gameData.players)).not.includes('On Both')
    })

  it('starts the next game from the teams as they were', async function () {
    const before = JSON.stringify([PLACEHOLDER_AWAY, PLACEHOLDER_HOME])
    const first = await start(PLACEHOLDER_AWAY, PLACEHOLDER_HOME)
    const opened = JSON.stringify(first.state.gameData.players)
    for (const player of Object.values(first.state.gameData.players)) {
      player.fullName = 'Changed'
      player.positions?.push('C')
    }
    const second = await start(PLACEHOLDER_AWAY, PLACEHOLDER_HOME)
    expect(JSON.stringify(second.state.gameData.players)).equals(opened)
    expect(JSON.stringify([PLACEHOLDER_AWAY, PLACEHOLDER_HOME])).equals(before)
  })

  it('keeps what a save carries, and answers none of the game back', async function () {
    const source = new PracticeScoringSource()
    const play = Object.assign(Object.create(null), {
      about: { atBatIndex: 0 }
    })
    const answer = await source.store.save(PRACTICE_GAME_ID, {
      plays: [play],
      remove: [],
      currentPlay: null
    })
    expect(answer).deep.equals({})
    expect(source.store.games.get(PRACTICE_GAME_ID)?.plays).deep.equals([play])
  })
})
