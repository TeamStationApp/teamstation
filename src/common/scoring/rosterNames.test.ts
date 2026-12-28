import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  caughtFoulPlayers,
  caughtFoulRoster
} from '../../test/dictationCaughtFouls'
import { TEAMS } from '../../test/scoringGames'
import { userIdOfGumbo } from '../userId'
import { promptContext } from './actions'
import { freshGame, newSetup, type RosterPlayer } from './lineup'
import { rosterPrompt } from './rosterCommands'
import {
  type ListedPlayer,
  namePatterns,
  playersNamed,
  rosterNames
} from './rosterNames'
import type { GameState } from './state'

function game(): GameState {
  const roster = (players: ListedPlayer[], first: number): RosterPlayer[] =>
    players.map(({ name, jersey }, i) => ({
      userId: userIdOfGumbo(first + i),
      gumboId: first + i,
      shortName: name,
      jersey
    }))
  return freshGame(
    'g1',
    TEAMS,
    newSetup(TEAMS, {
      away: roster(caughtFoulRoster.away, 1),
      home: roster(caughtFoulRoster.home, 21)
    })
  )
}

const row = (name: string, jersey = ''): ListedPlayer => ({ name, jersey })
/** The names of whom each mention in the words may be. */
const said = (words: string, names: ListedPlayer[]): string[][] =>
  playersNamed(words, names).map(({ players }) =>
    players.map(({ name }) => name)
  )

describe('the players a roster lists', function () {
  it('reads back every player of both teams, with and without a number', function () {
    expect(rosterNames(rosterPrompt(game(), ['away', 'home']))).deep.equals(
      caughtFoulPlayers
    )
  })

  it('reads the same players from the context they are sent in', function () {
    const state = game()
    expect(
      rosterNames(
        `${promptContext(state)}\nROSTERS\n${rosterPrompt(state, ['away', 'home'])}`
      )
    ).deep.equals(caughtFoulPlayers)
  })

  it('gives none for a context with no ROSTERS', function () {
    expect(rosterNames(promptContext(game()))).deep.equals([])
    expect(rosterNames('')).deep.equals([])
    expect(rosterNames('  Remy C. #20 — bench')).deep.equals([])
  })
})

describe('the ways words name a player', function () {
  const names = (
    words: string,
    firsts: string[],
    jersey: string
  ): string | undefined =>
    namePatterns(firsts, jersey)
      .map(pattern => new RegExp(pattern, 'i').exec(words)?.[0])
      .find(match => match != null)

  it('finds him by first name, "#20", "number 20" and "number twenty"', function () {
    expect(names('caught by remy', ['Remy'], '20')).equals('remy')
    expect(names('caught by #20', ['Remy'], '20')).equals('#20')
    expect(names('caught by number 20', ['Remy'], '20')).equals('number 20')
    expect(names('caught by number twenty', ['Remy'], '20')).equals(
      'number twenty'
    )
    expect(names('number ninety-six has it', ['Casey'], '96')).equals(
      'number ninety-six'
    )
    expect(names('number ninety six has it', ['Casey'], '96')).equals(
      'number ninety six'
    )
  })

  it('never finds him inside another word or another number', function () {
    expect(names('Solid contact', ['Sol'], '')).equals(undefined)
    expect(names('an unremyed fly', ['Remy'], '')).equals(undefined)
    expect(names('Joséph has it', ['José'], '')).equals(undefined)
    expect(names('José has it', ['José'], '')).equals('José')
    for (const words of ['#200', 'number 201', 'number twenty-one', '20'])
      expect(names(words, ['Remy'], '20'), words).equals(undefined)
    expect(names('number two hundred', [''], '200')).equals(undefined)
    expect(names('number', ['Remy'], '')).equals(undefined)
  })
})

describe('who the words name', function () {
  it('finds "Leo De La C." by "Leo" and by "Leo De La Cruz"', function () {
    const names = [row('Leo De La C.', '33')]
    expect(said('caught by Leo', names)).deep.equals([['Leo De La C.']])
    expect(said('caught by Leo De La Cruz', names)).deep.equals([
      ['Leo De La C.']
    ])
  })

  it('takes the longest name said at one place, and "Mary" alone as either', function () {
    const names = [row('Mary A.', '7'), row('Mary Ann S.', '14')]
    expect(said('caught by Mary Ann', names)).deep.equals([['Mary Ann S.']])
    expect(said('caught by Mary', names)).deep.equals([
      ['Mary A.', 'Mary Ann S.']
    ])
  })

  it('finds each player in order, by any name the roster writes', function () {
    const names = [row('Remy Cho', '20'), row('Kai'), row('D’Angelo R.')]
    expect(
      said("Kai pops out to Remy, then D'Angelo and #20", names)
    ).deep.equals([['Kai'], ['Remy Cho'], ['D’Angelo R.'], ['Remy Cho']])
  })

  it('gives one player for two rows of the same name and number', function () {
    expect(
      said('caught by Remy', [row('Remy C.', '20'), row('Remy C.', '20')])
    ).deep.equals([['Remy C.']])
  })

  it('takes no initial and no ordinary word for a name', function () {
    expect(said('a pop up', [row('A.', ''), row('A L.', '')])).deep.equals([])
    expect(said('he will catch it', [row('Will C.')])).deep.equals([])
    expect(said('Will has it', [row('Will C.')])).deep.equals([['Will C.']])
  })
})
