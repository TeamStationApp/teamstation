import { expect } from 'chai'
import { before, describe, it } from 'mocha'

import { asGumboPlay, type GumboPlay } from '../../common/gumboPlay'
import { carriedScore } from '../../common/scoring/reopenEffect'
import { EMPTY_SPOT, SELF_PITCH_ID } from '../../common/scoring/state'
import {
  asManual,
  lopsidedGame,
  recapInputOf,
  tieGame,
  walkOffGame,
  withTyped
} from '../../test/recapGames'
import {
  AWAY_PLAYERS,
  finalGame,
  HOME_PLAYERS,
  MemoryStore,
  rallyActions,
  replaySetup,
  scored
} from '../../test/replayGameFixture'
import { softballGame } from '../../test/softballRules'
import { isRecapPlay } from '../games/scoringActivity'
import type { RecapPlay } from './input'

const SURNAMES = [...AWAY_PLAYERS, ...HOME_PLAYERS].map(({ last }) => last)
/** Every surname found in a value, however deep. */
const surnamesIn = (value: unknown): string[] => {
  const words = JSON.stringify(value)
  return SURNAMES.filter(last => new RegExp(`\\b${last}\\b`, 'i').test(words))
}

/** iPride's rules, over Baseball's fielders and count so its plays fit. */
const SOFTBALL = softballGame({
  fielders: 9,
  startCount: '0-0',
  homeRunLimit: null
})

describe('recap input', function () {
  let walkOff: GumboPlay[]
  let tie: GumboPlay[]

  before(async function () {
    walkOff = await walkOffGame()
    tie = await tieGame()
  })

  const playIn = (
    plays: RecapPlay[],
    found: (play: RecapPlay) => boolean
  ): RecapPlay => {
    const play = plays.find(found)
    if (play == null) throw new Error('No such play in the input')
    return play
  }

  it('gives the header, and every play with its half, people, pitches and score', function () {
    const input = recapInputOf(walkOff)
    expect(input).deep.include({
      date: 'April 18, 2026',
      weekday: 'Saturday',
      venue: 'Riverside Park Field 2',
      home: { name: 'Valley Pines', score: 5 },
      away: { name: 'Harbor Hawks', score: 4 }
    })
    expect(input.plays[1]).deep.include({
      play: 1,
      inning: 'top 1',
      event: 'double',
      batter: 'Aaron J',
      pitcher: 'Tyler G',
      pitches: 'ball, in play',
      score: { away: 1, home: 0 }
    })
    expect(input.plays[1].text).contains('Aaron J doubles')
    expect(input.plays[1].runners).deep.include({
      who: 'Aaron J',
      to: '2nd'
    })
    expect(
      input.plays[1].runners?.some(
        ({ who, to }) => who === 'Juan S' && to === 'scored'
      )
    ).equals(true)
    expect(input.plays.at(-1)).deep.include({
      event: 'double',
      batter: 'Will S',
      score: { away: 4, home: 5 }
    })
  })

  it('tells of a steal of home during a strikeout', function () {
    const play = playIn(
      recapInputOf(walkOff).plays,
      ({ during = [] }) => during.length > 0
    )
    expect(play).deep.include({
      event: 'strikeout',
      batter: 'Rowan P',
      score: { away: 4, home: 3 }
    })
    expect(play.runners).deep.include({ who: 'Rowan P', to: 'out' })
    expect(play.during?.map(({ event }) => event)).deep.equals([
      'stolen_base_2b',
      'stolen_base_3b',
      'stolen_base_home'
    ])
    expect(play.during?.at(-1)?.text).contains('Teoscar H')
    const home = play.runners?.find(({ to }) => to === 'scored')
    expect(home).deep.include({ who: 'Teoscar H', from: '3rd' })
    expect(home?.how).match(/stolen base/i)
  })

  it('tells of a wild pitch by its pitcher and where the runner went', function () {
    const play = playIn(
      recapInputOf(tie).plays,
      ({ during = [] }) => during.length > 0
    )
    expect(play.during).lengthOf(1)
    expect(play.during![0].event).equals('wild_pitch')
    expect(play.during![0].text).match(/Gerrit C.*Teoscar H.*2nd/)
  })

  it('names the team that made an error, and nobody', function () {
    const play = playIn(
      recapInputOf(walkOff).plays,
      ({ event }) => event === 'field_error'
    )
    expect(play.errors).deep.equals(['Fielding error by Valley Pines'])
    expect(JSON.stringify(play)).not.contains('Mookie')
    expect(play.batter).equals('Luis G')
  })

  it('gives placeholders by role and team, and no box score for a team of them', function () {
    const input = recapInputOf(tie, {
      placeholders: HOME_PLAYERS.map(({ last }) => last)
    })
    expect(JSON.stringify(input)).not.match(/VLLY|PNS/)
    expect(input.facts.boxScore.home).equals(undefined)
    expect(input.facts.boxScore.away?.batting).lengthOf(9)
    expect(input.plays[0].pitcher).equals('a pitcher for Valley Pines')
    expect(
      playIn(input.plays, ({ inning }) => inning === 'bottom 1')
    ).deep.include({
      batter: 'a batter for Valley Pines',
      pitcher: 'Gerrit C'
    })
    expect(JSON.stringify(input.plays)).contains('a runner for Valley Pines')
  })

  /** How the walk-off's second play names its batter, stored as given. */
  const batterStored = (first: string, last: string): string | undefined =>
    recapInputOf(walkOff, { stored: { Judge: [first, last] } }).plays[1].batter

  it('names a player stored in capitals whose name no stand-in could have', function () {
    for (const [first, last, told] of [
      // A surname of two letters, further on than any team's stand-ins go.
      ['ANDY', 'WU', 'ANDY W'],
      ['KIM', 'NG', 'KIM N'],
      // More than a shortened team name keeps.
      ['CHRISTOPHER', 'B', 'CHRISTOPHER B'],
      ['JEAN-LUC', 'B', 'JEAN-LUC B'],
      ['JOSÉ', 'B', 'JOSÉ B'],
      ['Mookie', 'B', 'Mookie B']
    ])
      expect(batterStored(first, last), `${first} ${last}`).equals(told)
  })

  it('never tells a stand-in as a person, for a team renamed since too', function () {
    for (const [first, last] of [
      // The team's present name, in the capitals of today or as typed once.
      ['HHWKS', 'A'],
      ['HHwks', 'A'],
      ['HHWKS', 'BA'],
      // A name it had before.
      ['HERONS', 'A'],
      ['10U OWLS', 'C'],
      ['HERONS', 'AB'],
      // A player who reads as one is told as one.
      ['MOOKIE', 'B']
    ])
      expect(batterStored(first, last), `${first} ${last}`).equals(
        'a batter for Harbor Hawks'
      )
  })

  it('gives a typed player by role and team, wherever the play holds them', async function () {
    const typed = ['Judge', 'Glasnow', 'Garcia', 'Outman']
    const plays = withTyped(walkOff, typed)
    // They are in what is stored, so their absence below means something.
    expect(surnamesIn(plays)).includes.members(typed)
    const input = recapInputOf(plays)
    expect(surnamesIn(input)).deep.equals([])
    for (const [first] of [['Aaron'], ['Tyler'], ['James']])
      expect(JSON.stringify(input), first).not.contains(first)
    expect(input.plays[1]).deep.include({
      batter: 'a batter for Harbor Hawks',
      pitcher: 'a pitcher for Valley Pines'
    })
    const flown = playIn(
      input.plays,
      ({ event, inning }) => event === 'field_out' && inning === 'top 3'
    )
    expect(JSON.stringify(flown.credits)).contains(
      'a fielder (CF) for Valley Pines'
    )
    expect(
      input.plays.some(({ runners = [] }) =>
        runners.some(({ who }) => who === 'a runner for Harbor Hawks')
      )
    ).equals(true)
  })

  it('sends none of a typed play’s own words', function () {
    const words = 'Judge crushes one past Zimmerman'
    const plays = walkOff.map((play, at) =>
      at === 1 ? asManual(play, words) : play
    )
    const [told] = recapInputOf(plays).plays.slice(1, 2)
    expect(JSON.stringify(told)).not.match(/crushes|Zimmerman|Judge/)
    expect(told).deep.include({
      event: 'double',
      batter: 'Aaron J',
      score: { away: 1, home: 0 }
    })
    expect(told.text).contains('Aaron J doubles')
    expect(told.runners).not.equals(undefined)
  })

  it('holds no surname, however a team shows its players', async function () {
    const games = [
      walkOff,
      tie,
      await lopsidedGame(),
      (await finalGame()).plays
    ]
    for (const format of ['full', 'initialLast', 'firstLastInitial'] as const)
      for (const plays of games) {
        const input = recapInputOf(plays, { format })
        expect(surnamesIn(input), format).deep.equals([])
        expect(input.facts.boxScore.away?.batting.length).greaterThan(0)
      }
    expect(
      recapInputOf(walkOff, { format: 'initialLast' }).plays[1].batter
    ).match(/^A\W*J\W*$/)
  })

  it('leaves the "Game over" row and lineup changes out of everything', async function () {
    const { plays } = await finalGame()
    const over = asGumboPlay({
      about: { atBatIndex: 99, inning: 7, halfInning: 'bottom' },
      result: { eventType: 'final_score', awayScore: 2, homeScore: 3 }
    })
    const change = asGumboPlay({
      about: { atBatIndex: 98, inning: 7, halfInning: 'top' },
      result: { eventType: 'pitching_substitution' }
    })
    expect([over, change].map(isRecapPlay)).deep.equals([false, false])
    const without = recapInputOf(plays.filter(isRecapPlay))
    // The loader drops the row itself; a lineup change goes here.
    const withChange = recapInputOf([...plays.filter(isRecapPlay), change])
    expect(withChange.plays).deep.equals(without.plays)
    expect(withChange.facts.lastPlay).equals(without.facts.lastPlay)
    expect(withChange.facts.runsByInning).deep.equals(
      without.facts.runsByInning
    )
  })

  it('tells only what came after the score a game was reopened with', function () {
    const halves = carriedScore({
      linescore: {
        innings: [{ num: 1, away: { runs: 2 }, home: { runs: 1 } }]
      },
      awayScore: 2,
      homeScore: 1
    })
    const later = walkOff.map(play => ({
      ...play,
      about: {
        ...play.about,
        atBatIndex: play.about.atBatIndex + halves.length,
        inning: (play.about.inning ?? 1) + 1
      },
      result: {
        ...play.result,
        awayScore: (play.result.awayScore ?? 0) + 2,
        homeScore: (play.result.homeScore ?? 0) + 1
      }
    }))
    const input = recapInputOf([...halves, ...later])
    const whole = recapInputOf(walkOff)
    expect(whole.facts.boxScore.away).not.equals(undefined)
    expect(input.plays.map(play => play.event)).deep.equals(
      whole.plays.map(play => play.event)
    )
    expect(input.plays[0].play).equals(whole.plays[0].play + halves.length)
    // The runs it was reopened with are its first inning's; the players'
    // lines, of the plays after them alone, are left out.
    expect(input.facts.runsByInning.away[0]).equals(2)
    expect(input.facts.runsByInning.home[0]).equals(1)
    expect(input.facts.boxScore).deep.equals({})
  })

  it('keeps the players’ lines of a whole import that opens with a correction', function () {
    const [opening] = carriedScore({
      linescore: null,
      awayScore: 0,
      homeScore: 0
    })
    const { carried: _, ...correction } = opening.result
    const input = recapInputOf([
      asGumboPlay({ about: opening.about, result: correction }),
      ...walkOff.map(play => ({
        ...play,
        about: { ...play.about, atBatIndex: play.about.atBatIndex + 1 }
      }))
    ])
    expect(input.facts.boxScore).deep.equals(
      recapInputOf(walkOff).facts.boxScore
    )
  })

  it('counts an intentional walk as a play, and takes a missing score from it', function () {
    const walk = asGumboPlay({
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'intent_walk', awayScore: 1, homeScore: 0 }
    })
    expect(isRecapPlay(walk)).equals(true)
    const input = recapInputOf([walk], { score: null })
    expect(input.plays).lengthOf(1)
    expect(input.away.score).equals(null)
    expect(input.facts.winner).equals('Harbor Hawks')
    // It has no people, runners or pitches, and says none.
    expect(Object.keys(input.plays[0]).sort()).deep.equals([
      'event',
      'inning',
      'play',
      'score',
      'text'
    ])
  })

  it('words sparse, imported and unknown entries without inventing any', function () {
    const play = {
      about: { atBatIndex: 4 },
      result: { eventType: 'field_out', awayScore: 0, homeScore: 0 },
      matchup: { batter: { fullName: 'Aaron Judge' } },
      runners: [
        {
          movement: { start: '1B', end: null, isOut: true, outBase: '2B' },
          details: {
            runner: { id: 9101, fullName: 'Juan Soto' },
            movementReason: 'r_doubled_off'
          },
          credits: [
            { player: { id: 9201 }, credit: 'f_throwing_error' },
            { player: { id: 9201 }, credit: 'f_throwing_error' },
            { player: { id: 9201 }, credit: 'f_putout' }
          ]
        },
        { movement: { start: '2B', end: null }, details: {} }
      ],
      playEvents: [
        {
          isPitch: true,
          details: { call: { code: 'X' } },
          hitData: { trajectory: 'line_drive' }
        },
        { isPitch: true, details: { isStrike: true } },
        { isPitch: true, details: {} },
        { isPitch: false, details: { eventType: 'stolen_base_2b' }, index: 2 },
        { isPitch: false, details: { eventType: 'mound_visit' } }
      ],
      credits: [
        { eventType: 'field_out', label: 'Judge lines out' },
        {
          eventType: 'field_out',
          creditUserId: 9105,
          credit: { name: 'Anthony Volpe', role: 'fielder', position: 'SS' },
          assists: [{ creditUserId: 9203, position: 'nowhere' }],
          assistWord: 'to'
        },
        { eventType: 'fielding_error' }
      ]
    } as unknown as GumboPlay
    const [told] = recapInputOf([play]).plays
    expect(told).deep.equals({
      play: 4,
      inning: '',
      event: 'field_out',
      text: told.text,
      batter: 'a batter',
      credits: [
        'Line out',
        'Line out: Anthony V (SS) to Shohei O',
        told.credits![2]
      ],
      runners: [
        { who: 'Juan S', from: '1st', to: 'out at 2nd', how: 'doubled off' },
        { who: 'a runner', from: '2nd', to: 'left the bases' }
      ],
      pitches: 'in play, strike',
      during: [{ event: 'stolen_base_2b' }],
      errors: ['Throwing error'],
      score: { away: 0, home: 0 }
    })
    expect(surnamesIn(told)).deep.equals([])
  })
  it('says a short fielder, and a batter hit by a ball of their own', function () {
    const play = {
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'field_out', awayScore: 0, homeScore: 0 },
      matchup: {},
      runners: [],
      playEvents: [{ isPitch: true, details: { call: { code: 'U' } } }],
      credits: [
        {
          eventType: 'field_out',
          creditUserId: 9105,
          credit: { name: 'Anthony Volpe', role: 'fielder', position: 'SF' }
        }
      ]
    } as unknown as GumboPlay
    const [told] = recapInputOf([play]).plays
    expect(told.pitches).equals('hit by own batted ball')
    expect(told.credits).deep.equals(['Out: Anthony V (SF)'])
  })

  it('gives no pitcher for a team that pitched to itself', async function () {
    const setup = replaySetup(undefined, SOFTBALL.rules)
    setup.sides.home.defense.P = SELF_PITCH_ID
    const { plays } = await scored(
      rallyActions(),
      setup,
      new MemoryStore(),
      SOFTBALL
    )
    const input = recapInputOf(plays)
    const strikeouts = input.plays.filter(play => play.event === 'strikeout')
    expect(strikeouts.length).equals(3)
    for (const play of strikeouts)
      expect(play.credits).deep.equals(['Strikeout'])
    for (const play of input.plays) {
      expect(play).not.have.property('pitcher')
      expect(play).have.property('batter')
    }
    expect(JSON.stringify(input.plays)).not.match(/a pitcher|\bTeam\b/)
  })

  it('moves the runners on a wild pitch nobody threw, and names no pitcher', async function () {
    const setup = replaySetup(undefined, SOFTBALL.rules)
    setup.sides.home.defense.P = SELF_PITCH_ID
    const { plays } = await scored(
      [
        ...rallyActions().slice(0, 5),
        rallyActions()[0],
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: AWAY_PLAYERS[0].gumboId, to: '2B' }]
        },
        ...rallyActions().slice(-5, -1)
      ],
      setup,
      new MemoryStore(),
      SOFTBALL
    )
    const during = recapInputOf(plays).plays.flatMap(play => play.during ?? [])
    expect(during).deep.equals([
      { event: 'wild_pitch', text: 'Juan S to 2nd.' }
    ])
  })

  it('gives no batter for an empty spot’s automatic out', async function () {
    const setup = replaySetup(undefined, SOFTBALL.rules)
    setup.sides.away.battingOrder[3] = EMPTY_SPOT
    const { plays } = await scored(
      [...rallyActions().slice(0, 15), ...rallyActions().slice(0, 5)],
      setup,
      new MemoryStore(),
      SOFTBALL
    )
    const told = recapInputOf(plays).plays
    const out = playIn(told, play => play.event === 'ts_automatic_out')
    expect(out).not.have.property('batter')
    expect(out).not.have.property('runners')
    expect(playIn(told, play => play.event === 'walk')).have.property('pitcher')
  })
})
