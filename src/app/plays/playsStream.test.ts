import { expect } from 'chai'
import { before, describe, it } from 'mocha'

import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import { isTurnAtBat } from '../../common/scoring/importedRecord'
import { carriedScore } from '../../common/scoring/reopenEffect'
import type { StoredGame } from '../../common/scoring/session'
import {
  asImported,
  finalGame,
  inProgressGame,
  REPLAY_TEAMS
} from '../../test/replayGameFixture'
import {
  type HalfInning,
  type PitchRow,
  type PlayLine,
  playsStream
} from './playsStream'

const TEAMS = { away: REPLAY_TEAMS.away, home: REPLAY_TEAMS.home }

function stream(
  plays: GumboPlay[],
  options: { currentPlay?: CurrentPlay | null; final?: boolean } = {}
): HalfInning[] {
  return playsStream({
    plays,
    currentPlay: options.currentPlay ?? null,
    ...TEAMS,
    final: options.final ?? true
  })
}

/** The turns at bat, without the lines of lineup changes and notes. */
function lines(halves: HalfInning[]): PlayLine[] {
  return halves.flatMap(half => half.lines).filter(one => one.kind === 'atBat')
}

/** The turn at bat of an index, or the change stored at it. */
function lineAt(halves: HalfInning[], atBatIndex: number): PlayLine {
  const all = halves.flatMap(half => half.lines)
  const line =
    all.find(one => one.atBatIndex === atBatIndex && one.kind === 'atBat') ??
    all.find(one => one.atBatIndex === atBatIndex)
  if (line == null) throw new Error(`no line ${atBatIndex}`)
  return line
}

function copy<T>(value: T): T {
  return structuredClone(value)
}

type Events = Array<Record<string, any>>

function eventsOf(play: GumboPlay): Events {
  return play.playEvents as Events
}

/** A lineup change stored as a play of its own, ahead of a first pitch. */
function change(
  atBatIndex: number,
  inning: number,
  halfInning: 'top' | 'bottom',
  extra: Record<string, unknown> = {}
): GumboPlay {
  return {
    about: { atBatIndex, inning, halfInning, isComplete: true },
    result: { eventType: 'pitching_substitution', awayScore: 0, homeScore: 0 },
    count: { outs: 0 },
    ...extra
  } as unknown as GumboPlay
}

/** The plays after `from`, moved up one at-bat to make room. */
function shifted(plays: GumboPlay[], from: number): GumboPlay[] {
  return plays.map(play => {
    if (play.about.atBatIndex < from || play.about.atBatIndex === 9999)
      return play
    const moved = copy(play)
    moved.about.atBatIndex += 1
    return moved
  })
}

describe('the plays stream', function () {
  let final: StoredGame
  let live: StoredGame

  before(async function () {
    final = await finalGame()
    live = await inProgressGame()
  })

  it('gives no halves for a game with no plays', function () {
    expect(stream([])).deep.equals([])
    expect(stream([], { final: false })).deep.equals([])
  })

  it('groups the plays by half-inning in play order, labelled, with the team at bat', function () {
    const halves = stream(final.plays)
    expect(
      halves.map(half => [half.key, half.label, half.battingTeam])
    ).deep.equals([
      ['top-1', 'Top 1st', 'Harbor Hawks'],
      ['bottom-1', 'Bottom 1st', 'Valley Pines'],
      ['top-2', 'Top 2nd', 'Harbor Hawks'],
      ['bottom-2', 'Bottom 2nd', 'Valley Pines'],
      ['top-3', 'Top 3rd', 'Harbor Hawks']
    ])
    expect(halves[1].inning).equals(1)
    expect(halves[1].half).equals('bottom')
  })

  it('gives one line per turn at bat, oldest first, and none for the final score', function () {
    const all = lines(stream(final.plays))
    expect(all.map(line => line.atBatIndex)).deep.equals(
      Array.from({ length: 21 }, (_, index) => index)
    )
    expect(all.every(line => !line.inProgress)).equals(true)
    expect(all[0].batter).deep.equals({ gumboId: 9101, name: 'Juan Soto' })
  })

  it('leaves out a play with no half-inning', function () {
    const plays = copy(final.plays)
    plays[0].about.halfInning = null
    expect(lines(stream(plays))[0].atBatIndex).equals(1)
  })

  it('says an empty spot’s automatic out with nobody as its batter', function () {
    const plays = copy(final.plays)
    plays[0].result.eventType = 'ts_automatic_out'
    plays[0].matchup = {}
    const line = lineAt(stream(plays), 0)
    expect(line.sentence).equals('Empty spot — automatic out.')
    // Bold, as every finished play's headline.
    expect(line.lead).equals(line.sentence)
  })

  it('says each play from the side at bat: the batter, then each runner', function () {
    const halves = stream(final.plays)
    expect(lineAt(halves, 2).sentence).equals(
      'Anthony Rizzo singles on a line drive. Juan Soto steals 2nd and scores.'
    )
    expect(lineAt(halves, 9).sentence).equals(
      'Luis Garcia singles on a ground ball. Anthony Volpe to 3rd.'
    )
    expect(lineAt(halves, 19).sentence).equals('Aaron Judge pops out.')
    expect(lineAt(halves, 3).sentence).equals(
      'Gleyber Torres grounds into a double play. Anthony Rizzo out at 2nd.'
    )
    // No ball in play, so no trajectory.
    expect(lineAt(halves, 0).sentence).equals('Juan Soto walks.')
    // The batter strikes out; the pitcher is in the detail, not the headline.
    expect(lineAt(halves, 1).sentence).equals('Aaron Judge strikes out.')
  })

  it('names the result in the pill, by the play’s own name or its type’s', function () {
    const plays = copy(final.plays)
    delete (plays[4].result as Record<string, unknown>).event
    const halves = stream(plays)
    expect(lineAt(halves, 3).outcome).equals('Grounded Into DP')
    expect(lineAt(halves, 19).outcome).equals('Pop Out')
    expect(lineAt(halves, 4).outcome).equals('Home run')
  })

  it('names who fielded the out and whom they threw to, and the pitcher only on a strikeout', function () {
    const halves = stream(final.plays)
    expect(lineAt(halves, 3).detail).equals(
      'Mookie Betts (SS) to Rowan Pell (2B) to Freddie Freeman (1B)'
    )
    expect(lineAt(halves, 19).detail).equals('Rowan Pell (2B)')
    expect(lineAt(halves, 1).detail).equals('Tyler Glasnow (P)')
    // A hit or a walk names no fielder and no pitcher.
    expect(lineAt(halves, 2).detail).equals(null)
    expect(lineAt(halves, 0).detail).equals(null)
  })

  it('names the pitcher on a strikeout whose batter a feed credits to the catcher, unless another out was made', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const judge = plays[1].matchup.batter
    const smith = (credit: string): Record<string, unknown> => ({
      credit,
      player: { fullName: 'Will Smith' },
      position: { abbreviation: 'C' }
    })
    const struckOut = {
      movement: { start: null, end: null, outBase: '1B', isOut: true },
      details: { runner: judge, movementReason: null, playIndex: 3 },
      credits: [smith('f_putout')]
    }
    plays[1].runners = [struckOut]
    expect(lineAt(stream(plays as GumboPlay[]), 1).detail).equals(
      'Tyler Glasnow (P)'
    )

    // Caught stealing on the same pitch: that out's fielders are named.
    plays[1].runners = [
      struckOut,
      {
        movement: { start: '1B', end: null, outBase: '2B', isOut: true },
        details: {
          runner: { id: 9101, fullName: 'Juan Soto' },
          movementReason: 'r_caught_stealing_2b',
          playIndex: 3
        },
        credits: [
          smith('f_assist'),
          {
            credit: 'f_putout',
            player: { fullName: 'Mookie Betts' },
            position: { abbreviation: 'SS' }
          }
        ]
      }
    ]
    expect(lineAt(stream(plays as GumboPlay[]), 1).detail).equals(
      'Will Smith (C) to Mookie Betts (SS)'
    )
  })

  it('names a fielder the play does not name by position alone', function () {
    const plays = copy(final.plays)
    const runners = (plays[3] as Record<string, any>).runners
    for (const runner of runners)
      for (const credit of runner.credits) delete credit.player
    expect(lineAt(stream(plays), 3).detail).equals('SS to 2B to 1B')
  })

  it('reads the fielders from the credits’ labels when the play has no runners', function () {
    const plays = copy(final.plays)
    delete (plays[3] as Record<string, unknown>).runners
    expect(lineAt(stream(plays), 3).detail).equals(
      'Mookie Betts (SS) to Rowan Pell (2B) to Freddie Freeman (1B)'
    )
  })
  it('says a bunt as a bunt, and leaves out a trajectory it has no words for', function () {
    const plays = copy(final.plays)
    const bunt = eventsOf(plays[9]).findLast(e => e.details?.isInPlay === true)
    bunt!.hitData.trajectory = 'bunt_grounder'
    const odd = eventsOf(plays[13]).findLast(e => e.details?.isInPlay === true)
    odd!.hitData.trajectory = 'sideways'
    const halves = stream(plays)
    expect(lineAt(halves, 9).sentence).equals(
      'Luis Garcia singles on a bunt. Anthony Volpe to 3rd.'
    )
    expect(lineAt(halves, 13).sentence).equals('Max Muncy singles.')
  })

  it('says an out by the flight of the ball when the play does not name it', function () {
    const plays = copy(final.plays)
    delete (plays[19].result as Record<string, unknown>).event
    expect(lineAt(stream(plays), 19).sentence).equals('Aaron Judge pops out.')
  })
  it('names a batter the matchup does not name by the play’s batter credit', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const { id } = plays[19].matchup.batter
    plays[19].matchup.batter = { id: null }
    for (const move of plays[19].runners ?? [])
      if (move.details.runner.id === id)
        move.details.runner = { id: null, fullName: 'Aaron Judge' }
    plays[19].credits.push({
      eventType: 'field_out',
      label: 'Batter: Aaron Judge',
      credit: { name: 'Aaron Judge', role: 'batter', position: null }
    })
    const line = lineAt(stream(plays as GumboPlay[]), 19)
    expect(line.sentence).equals('Aaron Judge pops out.')
    expect(line.lead).equals('Aaron Judge pops out.')
    expect(line.batter.name).equals('Aaron Judge')
  })

  it('does not say again that a home run’s batter scores, named by credit alone', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const homer = plays.find(play => play.result.eventType === 'home_run')!
    const { id, fullName } = homer.matchup.batter
    homer.matchup.batter = { id: null }
    homer.credits.push({
      eventType: 'home_run',
      label: `Batter: ${fullName}`,
      credit: { name: fullName, role: 'batter', position: null }
    })
    for (const move of homer.runners)
      if (move.details.runner.id === id) move.details.runner.id = null
    const { sentence } = lineAt(
      stream(plays as GumboPlay[]),
      homer.about.atBatIndex
    )
    expect(sentence.startsWith(`${fullName} homers`)).equals(true)
    expect(sentence).not.includes(`${fullName} scores`)
  })

  it('says the kind of out from the credit’s label when the play names neither it nor a flight', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    delete plays[19].result.event
    delete eventsOf(plays[19] as GumboPlay).findLast(
      e => e.details?.isInPlay === true
    )!.hitData.trajectory
    plays[19].credits = [
      {
        eventType: 'field_out',
        label: 'Fly out: Shohei Ohtani (LF)',
        credit: { name: 'Shohei Ohtani', role: 'fielder', position: 'LF' }
      }
    ]
    expect(lineAt(stream(plays as GumboPlay[]), 19).sentence).equals(
      'Aaron Judge flies out.'
    )
  })

  it('says a home run over the limit as the batter’s out, crediting no fielder', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    plays[19].result.eventType = 'ts_hr_over_limit'
    plays[19].result.event = 'Home Run Over Limit'
    // The engine gives the catcher the putout, as an automatic out.
    plays[19].runners[0].credits = [
      {
        player: { id: 1, fullName: 'Will Smith' },
        credit: 'f_putout',
        position: {
          code: '2',
          name: 'Catcher',
          type: 'Catcher',
          abbreviation: 'C'
        }
      }
    ]
    const line = lineAt(stream(plays as GumboPlay[]), 19)
    expect(line.sentence).equals(
      'Aaron Judge homers over the limit and is out.'
    )
    expect(line.lead).equals(line.sentence)
    expect(line.detail).equals(null)
  })

  it('says an out of a batter the play does not name from the batter’s side', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const strikeout = plays.find(play => play.result.eventType === 'strikeout')!
    const { id } = strikeout.matchup.batter
    strikeout.matchup.batter = { id: null }
    for (const move of strikeout.runners ?? [])
      if (move.details.runner.id === id) move.details.runner = { id: null }
    const line = lineAt(
      stream(plays as GumboPlay[]),
      strikeout.about.atBatIndex
    )
    expect(line.sentence.startsWith('Strikes out.')).equals(true)
    expect(line.lead).equals('Strikes out.')
    expect(line.sentence).not.includes('strikes out the batter')
  })

  it('names the runners who score from the run credits when the play does not name them', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const scoring = plays.find(
      play =>
        play.result.eventType === 'single' &&
        (play.runners ?? []).some(
          (move: any) => move.movement.end === 'score'
        ) === true
    )!
    const batterId = scoring.matchup.batter.id
    const scorers: string[] = []
    for (const move of scoring.runners) {
      if (move.details.runner.id === batterId) continue
      if (move.movement.end === 'score')
        scorers.push(move.details.runner.fullName)
      move.details.runner = { id: null }
    }
    scoring.credits = [
      ...scoring.credits.filter((c: any) => c.credit?.role !== 'runner'),
      ...scorers.map(name => ({
        eventType: 'run',
        label: `Run: ${name}`,
        credit: { name, role: 'runner', position: null }
      }))
    ]
    const { sentence } = lineAt(
      stream(plays as GumboPlay[]),
      scoring.about.atBatIndex
    )
    expect(scorers.length).greaterThan(0)
    for (const name of scorers) expect(sentence).includes(`${name} scores`)
  })

  it('says a runner who steals and then moves up on the play', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const runner = { id: 777, fullName: 'Jazz Chisholm' }
    plays[9].runners = [
      ...plays[9].runners,
      {
        movement: { start: '1B', end: '2B' },
        details: { runner, movementReason: 'r_stolen_base_2b' }
      },
      {
        movement: { start: '2B', end: '3B' },
        details: { runner, movementReason: 'r_adv_play' }
      }
    ]
    expect(lineAt(stream(plays as GumboPlay[]), 9).sentence).includes(
      'Jazz Chisholm steals 2nd and advances to 3rd.'
    )
  })

  it('says a hit from the batter’s side, with its trajectory, when it names no batter', function () {
    const plays = copy(final.plays)
    plays[9].credits = []
    delete (plays[9].matchup as Record<string, unknown>).batter
    const line = lineAt(stream(plays), 9)
    expect(line.sentence).equals(
      'Singles on a ground ball. Anthony Volpe to 3rd.'
    )
    expect(line.lead).equals('Singles on a ground ball.')
  })
  it('tells a runner’s out between pitches as the runner’s, not the batter’s, and keeps its count', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const volpe = plays[9].runners[0].details.runner
    plays[9].result = {
      ...plays[9].result,
      eventType: 'other_out',
      event: 'Runner Out'
    }
    plays[9].runners = [
      {
        movement: { start: '1B', end: null, outBase: '2B', isOut: true },
        details: { runner: volpe, movementReason: 'r_thrown_out' }
      }
    ]
    const line = lineAt(stream(plays as GumboPlay[]), 9)
    expect(line.sentence).equals('Anthony Volpe out at 2nd.')
    expect(line.lead).equals('Anthony Volpe out at 2nd.')
    // An at-bat stored unfinished keeps the count on its last pitch.
    const last = (line.rows as PitchRow[]).at(-1)!
    expect(last.balls).not.equals(undefined)
    expect(last.strikes).not.equals(undefined)
    expect(
      (lineAt(stream(final.plays), 9).rows as PitchRow[]).at(-1)
    ).not.to.have.any.keys('balls', 'strikes')
  })

  it('tells a runner’s base taken on an error between pitches, and a placed runner, as the runner’s', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const volpe = plays[9].runners[0].details.runner
    plays[9].result = { ...plays[9].result, eventType: 'error', event: 'Error' }
    plays[9].runners = [
      {
        movement: { start: '1B', end: '2B' },
        details: { runner: volpe, movementReason: 'r_adv_play' }
      }
    ]
    plays[10].result = {
      ...plays[10].result,
      eventType: 'runner_placed',
      event: 'Runner Placed On Base'
    }
    plays[10].runners = [
      {
        movement: { start: null, end: '2B' },
        details: { runner: volpe, movementReason: 'r_adv_play' }
      }
    ]
    const halves = stream(plays as GumboPlay[])
    expect(lineAt(halves, 9).sentence).equals(
      'Anthony Volpe to 2nd on an error.'
    )
    expect(lineAt(halves, 10).sentence).equals(
      'Anthony Volpe is placed on 2nd.'
    )
  })

  it('orders a play’s runner moves by the event each belongs to', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    // A feed lists the moves on the ball in play before the steal before it.
    const [steal, ...rest] = plays[2].runners
    plays[2].runners = [...rest, steal]
    expect(lineAt(stream(plays as GumboPlay[]), 2).sentence).equals(
      'Anthony Rizzo singles on a line drive. Juan Soto steals 2nd and scores.'
    )
  })

  it('tells a runner who steals and is put out on the same play', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const soto = plays[2].runners[0].details.runner
    plays[2].runners = [
      plays[2].runners[0],
      {
        movement: { start: '2B', end: null, outBase: '3B', isOut: true },
        details: { runner: soto, movementReason: 'r_thrown_out', playIndex: 2 }
      },
      plays[2].runners[2]
    ]
    expect(lineAt(stream(plays as GumboPlay[]), 2).sentence).equals(
      'Anthony Rizzo singles on a line drive. Juan Soto steals 2nd and is out at 3rd.'
    )
  })

  it('tells the runner placed to start a half, who advances, scores or is put out on its first at-bat', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const garcia = plays[9].matchup.batter
    const soto = { id: 9101, fullName: 'Juan Soto' }
    const placed = {
      movement: { start: null, end: '2B' },
      details: { runner: soto, movementReason: 'r_adv_play', playIndex: 0 }
    }
    const batterTo = (
      end: string | null,
      isOut = false
    ): Record<string, unknown> => ({
      movement: isOut
        ? { start: null, end: null, outBase: '1B', isOut: true }
        : { start: null, end },
      details: { runner: garcia, movementReason: null, playIndex: 1 }
    })
    const soto2 = (
      end: string | null,
      outBase?: string
    ): Record<string, unknown> => ({
      movement:
        outBase == null
          ? { start: '2B', end }
          : { start: '2B', end: null, outBase, isOut: true },
      details: { runner: soto, movementReason: 'r_adv_play', playIndex: 1 }
    })
    const at = (play: Record<string, any>): string =>
      lineAt(stream(plays as GumboPlay[]), play.about.atBatIndex).sentence

    plays[9].result = {
      ...plays[9].result,
      eventType: 'field_out',
      event: 'Groundout'
    }
    plays[9].runners = [placed, batterTo(null, true), soto2('3B')]
    expect(at(plays[9])).equals('Luis Garcia grounds out. Juan Soto to 3rd.')

    plays[9].result = {
      ...plays[9].result,
      eventType: 'single',
      event: 'Single'
    }
    plays[9].runners = [placed, batterTo('1B'), soto2('score')]
    expect(at(plays[9])).equals(
      'Luis Garcia singles on a ground ball. Juan Soto scores.'
    )

    plays[9].result = {
      ...plays[9].result,
      eventType: 'fielders_choice_out',
      event: 'Fielders Choice Out'
    }
    plays[9].runners = [placed, batterTo('1B'), soto2(null, '3B')]
    expect(at(plays[9])).equals(
      "Luis Garcia reaches on a fielder's choice. Juan Soto out at 3rd."
    )

    // Placed and nothing more: his placement is no part of the play.
    plays[9].result = { ...plays[9].result, eventType: 'walk', event: 'Walk' }
    plays[9].runners = [placed, batterTo('1B')]
    expect(at(plays[9])).equals('Luis Garcia walks.')
  })

  it('does not take the placed runner for a batter the play names by neither id nor name', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const soto = { id: 9101, fullName: 'Juan Soto' }
    const placed = {
      movement: { start: null, end: '2B' },
      details: {
        runner: soto,
        movementReason: 'r_adv_play',
        eventType: 'runner_placed',
        playIndex: 0
      }
    }
    for (const play of [plays[1], plays[9]]) {
      play.credits = []
      delete play.matchup.batter
    }

    plays[1].runners = [
      placed,
      {
        movement: { start: null, end: null, outBase: '1B', isOut: true },
        details: { movementReason: null, playIndex: 3 }
      }
    ]
    expect(lineAt(stream(plays as GumboPlay[]), 1).sentence).equals(
      'Strikes out.'
    )

    plays[9].runners = [
      placed,
      {
        movement: { start: null, end: '1B' },
        details: { movementReason: null, playIndex: 1 }
      },
      {
        movement: { start: '2B', end: '3B' },
        details: { runner: soto, movementReason: 'r_adv_play', playIndex: 1 }
      }
    ]
    expect(lineAt(stream(plays as GumboPlay[]), 9).sentence).equals(
      'Singles on a ground ball. Juan Soto to 3rd.'
    )
  })

  it('tells what the batter did after his result: put out past it, or taking a base more', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const garcia = plays[9].matchup.batter
    const [volpeTo2, volpeTo3] = plays[9].runners
    const garciaTo1 = plays[9].runners[2]
    const at = (): PlayLine => lineAt(stream(plays as GumboPlay[]), 9)

    // Thrown out stretching a single.
    plays[9].runners = [
      volpeTo2,
      volpeTo3,
      garciaTo1,
      {
        movement: { start: '1B', end: null, outBase: '2B', isOut: true },
        details: { runner: garcia, movementReason: null, playIndex: 2 }
      }
    ]
    expect(at().sentence).equals(
      'Luis Garcia singles on a ground ball. Anthony Volpe to 3rd. Luis Garcia out at 2nd.'
    )
    expect(at().lead).equals('Luis Garcia singles on a ground ball.')

    // The same, as an imported play lists it: one move from home.
    plays[9].runners = [
      volpeTo2,
      volpeTo3,
      {
        movement: { start: null, end: null, outBase: '2B', isOut: true },
        details: { runner: garcia, movementReason: null, playIndex: 2 }
      }
    ]
    expect(at().sentence).equals(
      'Luis Garcia singles on a ground ball. Anthony Volpe to 3rd. Luis Garcia out at 2nd.'
    )

    // Taking 2nd on the throw.
    plays[9].runners = [
      volpeTo2,
      volpeTo3,
      garciaTo1,
      {
        movement: { start: '1B', end: '2B' },
        details: { runner: garcia, movementReason: null, playIndex: 2 }
      }
    ]
    expect(at().sentence).equals(
      'Luis Garcia singles on a ground ball. Anthony Volpe to 3rd. Luis Garcia to 2nd.'
    )
    expect(at().lead).equals('Luis Garcia singles on a ground ball.')

    // Thrown out at the plate stretching a triple, in one move from home:
    // the plate is written `4B`.
    plays[9].result = {
      ...plays[9].result,
      eventType: 'triple',
      event: 'Triple'
    }
    plays[9].runners = [
      {
        movement: { start: null, end: null, outBase: '4B', isOut: true },
        details: { runner: garcia, movementReason: null, playIndex: 2 }
      }
    ]
    expect(at().sentence).equals(
      'Luis Garcia triples on a ground ball. Luis Garcia out at home.'
    )
  })

  it('tells a dropped third strike the batter reaches on, and where he goes after', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    const judge = plays[1].matchup.batter
    const reaches = {
      movement: { start: null, end: '1B' },
      details: { runner: judge, movementReason: null, playIndex: 2 }
    }
    plays[1].runners = [reaches]
    let line = lineAt(stream(plays as GumboPlay[]), 1)
    expect(line.sentence).equals(
      'Aaron Judge strikes out and reaches on a dropped third strike.'
    )
    expect(line.lead).equals(line.sentence)
    plays[1].runners = [
      reaches,
      {
        movement: { start: '1B', end: '2B' },
        details: { runner: judge, movementReason: null, playIndex: 2 }
      }
    ]
    line = lineAt(stream(plays as GumboPlay[]), 1)
    expect(line.sentence).equals(
      'Aaron Judge strikes out and reaches on a dropped third strike. Aaron Judge to 2nd.'
    )
    expect(line.lead).equals(
      'Aaron Judge strikes out and reaches on a dropped third strike.'
    )
  })

  it('keeps a runner named by neither id nor name put out at home on a dropped third strike apart from the unnamed batter who reaches', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    plays[1].credits = []
    delete plays[1].matchup.batter
    // Neither the batter nor the runner thrown out at the plate is named:
    // each is followed by his own path, so the runner's out is not taken
    // for the batter's.
    plays[1].runners = [
      {
        movement: { start: null, end: '1B' },
        details: { movementReason: null, playIndex: 2 }
      },
      {
        movement: { start: '3B', end: null, outBase: '4B', isOut: true },
        details: { movementReason: null, playIndex: 2 }
      }
    ]
    const line = lineAt(stream(plays as GumboPlay[]), 1)
    expect(line.sentence).equals(
      'Strikes out and reaches on a dropped third strike.'
    )
    expect(line.lead).equals(line.sentence)
  })

  it('does not throw on a play whose unchecked fields hold the wrong kind of value', function () {
    const plays = copy(final.plays) as Array<Record<string, any>>
    plays[9].runners[0].details.movementReason = 42
    plays[19].result.event = 7
    plays[3].runners[0].credits = 'f_putout'
    plays[3].runners[1].credits = [null, ...plays[3].runners[1].credits]
    plays[2].playEvents = { 0: 'ball' }
    const halves = stream(plays as GumboPlay[])
    expect(lineAt(halves, 9).sentence).equals(
      'Luis Garcia singles on a ground ball. Anthony Volpe to 3rd.'
    )
    expect(lineAt(halves, 19).sentence).equals('Aaron Judge pops out.')
    expect(lineAt(halves, 19).outcome).equals('Out')
    expect(lineAt(halves, 3).detail).equals(
      'Rowan Pell (2B) to Freddie Freeman (1B)'
    )
    expect(lineAt(halves, 2).rows).deep.equals([])
  })

  it('gives the outs after each play, and marks only the plays that made one', function () {
    const halves = stream(final.plays)
    expect([lineAt(halves, 0).outs, lineAt(halves, 0).newOuts]).deep.equals([
      0,
      null
    ])
    expect([lineAt(halves, 1).outs, lineAt(halves, 1).newOuts]).deep.equals([
      1, 1
    ])
    expect([lineAt(halves, 2).outs, lineAt(halves, 2).newOuts]).deep.equals([
      1,
      null
    ])
    expect([lineAt(halves, 3).outs, lineAt(halves, 3).newOuts]).deep.equals([
      3, 3
    ])
  })
  it('marks an out only against the last count the half knows, and none on a line whose count is unknown', function () {
    const plays = copy(final.plays)
    plays[2].count!.outs = null
    plays[3].count!.outs = 1
    const halves = stream(plays)
    expect([lineAt(halves, 2).outs, lineAt(halves, 2).newOuts]).deep.equals([
      null,
      null
    ])
    // Still 1 out, as after the at-bat before the unknown one: none made.
    expect(lineAt(halves, 3).newOuts).equals(null)
    // A half's first line counts from none.
    plays[0].count!.outs = 1
    expect(lineAt(stream(plays), 0).newOuts).equals(1)
  })
  it('gives the score after a scoring play, and none after any other', function () {
    const halves = stream(final.plays)
    expect(lineAt(halves, 2).score).equals('Harbor Hawks 1, Valley Pines 0')
    expect(lineAt(halves, 2).scoreSides).deep.equals([
      { name: 'Harbor Hawks', runs: 1, scored: true },
      { name: 'Valley Pines', runs: 0, scored: false }
    ])
    expect(lineAt(halves, 14).score).equals('Harbor Hawks 2, Valley Pines 3')
    expect(lineAt(halves, 14).scoreSides!.map(side => side.scored)).deep.equals(
      [false, true]
    )
    expect(lineAt(halves, 0)).not.to.have.property('score')
    expect(lineAt(halves, 5)).not.to.have.property('score')
  })
  it('lists the pitches in order with the call and the count after each but the last', function () {
    expect(lineAt(stream(final.plays), 0).rows).deep.equals([
      { kind: 'pitch', pitchNumber: 1, call: 'Ball', balls: 1, strikes: 0 },
      { kind: 'pitch', pitchNumber: 2, call: 'Ball', balls: 2, strikes: 0 },
      {
        kind: 'pitch',
        pitchNumber: 3,
        call: 'Called Strike',
        balls: 2,
        strikes: 1
      },
      { kind: 'pitch', pitchNumber: 4, call: 'Ball', balls: 3, strikes: 1 },
      { kind: 'pitch', pitchNumber: 5, call: 'Ball' }
    ])
  })

  it('reads a call from the description when there is no call, and numbers an unnumbered pitch', function () {
    const plays = copy(final.plays)
    const first = eventsOf(plays[0])[0]
    delete first.details.call
    first.details.description = 'Pitchout'
    delete first.pitchNumber
    const row = lineAt(stream(plays), 0).rows[0] as PitchRow
    expect([row.pitchNumber, row.call]).deep.equals([1, 'Pitchout'])
  })

  it('gives the speed and the pitch type when the pitch has them, and leaves them out when not', function () {
    const plays = copy(final.plays)
    const first = eventsOf(plays[0])[0]
    first.pitchData = { startSpeed: 71.4 }
    first.details.type = { code: 'FF', description: 'Four-Seam Fastball' }
    const rows = lineAt(stream(plays), 0).rows as PitchRow[]
    expect(rows[0].speed).equals(71.4)
    expect(rows[0].pitchType).equals('Four-Seam Fastball')
    expect(rows[1]).not.to.have.any.keys('speed', 'pitchType')
  })

  it('reads the exit velocity from the in-play pitch, never from the play', function () {
    const plays = copy(final.plays)
    const inPlay = eventsOf(plays[4]).findLast(
      e => e.details?.isInPlay === true
    )
    inPlay!.hitData.launchSpeed = 94.2
    ;(plays[4] as Record<string, unknown>).hitData = { launchSpeed: 101 }
    ;(plays[13] as Record<string, unknown>).hitData = { launchSpeed: 99 }
    // A speed on a pitch not put in play is no exit velocity.
    eventsOf(plays[4])[0].hitData = { launchSpeed: 80 }
    const halves = stream(plays)
    const rows = lineAt(halves, 4).rows as PitchRow[]
    expect(rows.map(row => row.exitVelocity)).deep.equals([undefined, 94.2])
    expect(
      (lineAt(halves, 13).rows as PitchRow[]).some(
        row => row.exitVelocity != null
      )
    ).equals(false)
  })

  it('puts an action among the pitches where it happened', function () {
    const plays = copy(final.plays)
    eventsOf(plays[0]).splice(2, 0, {
      type: 'action',
      isPitch: false,
      details: { description: 'Mound visit.', eventType: 'mound_visit' }
    })
    // Markers and events with nothing to say are not rows.
    eventsOf(plays[0]).push(
      { type: 'inning_ended', isPitch: false, details: { description: 'x' } },
      { type: 'action', isPitch: false, details: {} },
      null as unknown as Record<string, any>
    )
    const halves = stream(plays)
    expect(
      lineAt(halves, 0).rows.map(row =>
        row.kind === 'pitch' ? row.pitchNumber : row.description
      )
    ).deep.equals([1, 2, 'Mound visit.', 3, 4, 5])
    expect(
      lineAt(halves, 2).rows.map(row =>
        row.kind === 'pitch' ? row.pitchNumber : row.description
      )
    ).deep.equals([1, 'Juan Soto steals second.', 2])
  })

  it('shows a lineup change as a line of its own, labelled, where it happened', function () {
    const plays = shifted(final.plays, 5)
    plays.push(
      change(5, 1, 'bottom', {
        playEvents: [
          {
            type: 'action',
            isPitch: false,
            details: {
              description: 'Luis Gil replaces Gerrit Cole.',
              eventType: 'pitching_substitution'
            }
          }
        ]
      })
    )
    const halves = stream(plays)
    const line = lineAt(halves, 5)
    expect([line.kind, line.label, line.icon, line.sentence]).deep.equals([
      'change',
      'Pitching change',
      'swap_horiz',
      'Luis Gil replaces Gerrit Cole.'
    ])
    expect(line.expandable).equals(false)
    // The fixture's own change during the at-bat at 8 comes just before it.
    expect(halves[1].lines.map(one => [one.atBatIndex, one.kind])).deep.equals([
      [4, 'atBat'],
      [5, 'change'],
      [6, 'atBat'],
      [7, 'atBat'],
      [8, 'change'],
      [8, 'atBat']
    ])
    expect(lineAt(halves, 6).rows.every(row => row.kind === 'pitch')).equals(
      true
    )
  })
  it('makes a line of each lineup change a stored play holds, labelled by its type', function () {
    const plays = shifted(final.plays, 5)
    plays.push(
      change(5, 1, 'bottom', {
        playEvents: [
          {
            type: 'action',
            isPitch: false,
            details: {
              description: 'Luis Gil replaces Gerrit Cole.',
              event: 'Pitching Substitution',
              eventType: 'pitching_substitution'
            }
          },
          {
            type: 'action',
            isPitch: false,
            details: {
              description: 'Giancarlo Stanton moves to left field.',
              event: 'Defensive Switch',
              eventType: 'defensive_switch'
            }
          }
        ]
      })
    )
    const changes = stream(plays)[1].lines.filter(line => line.atBatIndex === 5)
    expect(
      changes.map(line => [line.key, line.kind, line.label, line.sentence])
    ).deep.equals([
      ['5', 'change', 'Pitching change', 'Luis Gil replaces Gerrit Cole.'],
      [
        '5.1',
        'change',
        'Defensive switch',
        'Giancarlo Stanton moves to left field.'
      ]
    ])
  })
  it('shows a stored play of a change type as a change, though it counts as a turn at bat', function () {
    const plays = [
      ...final.plays,
      change(21, 3, 'top', {
        result: { eventType: 'injury', description: 'Injury delay.' }
      })
    ]
    expect(isTurnAtBat(plays.at(-1)!)).equals(true)
    const line = lineAt(stream(plays), 21)
    expect([line.kind, line.icon, line.sentence]).deep.equals([
      'change',
      'mic',
      'Injury delay.'
    ])
  })
  it('shows a lineup change before the at-bat in progress', function () {
    const current = copy(live.currentPlay!)
    current.about.atBatIndex += 1
    const plays = [
      ...live.plays,
      change(13, 2, 'bottom', {
        result: {
          eventType: 'offensive_substitution',
          description: 'Rowan Pell pinch-hits.'
        }
      })
    ]
    const halves = stream(plays, { currentPlay: current, final: false })
    const [stored, during, last] = halves[halves.length - 1].lines.slice(-3)
    expect([stored.kind, stored.sentence]).deep.equals([
      'change',
      'Rowan Pell pinch-hits.'
    ])
    // A change made during the at-bat in progress comes just before it too.
    expect([during.kind, during.key]).deep.equals(['change', '14.0'])
    expect(last.inProgress).equals(true)
  })

  it('shows a scorekeeper’s note as a line of its own, with the microphone', function () {
    const plays = [
      ...final.plays,
      change(21, 3, 'top', {
        result: { eventType: 'game_advisory', description: 'Injury delay.' }
      })
    ]
    const halves = stream(plays)
    expect([lineAt(halves, 21).kind, lineAt(halves, 21).icon]).deep.equals([
      'change',
      'mic'
    ])
    expect(lineAt(halves, 21).label).equals('Scorekeeper note')
  })
  it('says a change with no description of its own by its type', function () {
    const plays = shifted(final.plays, 8)
    plays.push(change(8, 1, 'bottom'))
    expect(lineAt(stream(plays), 8).sentence).equals('Pitching change.')
  })

  it('says a change whose description is empty by its type', function () {
    const plays = shifted(final.plays, 8)
    plays.push(
      change(8, 1, 'bottom', {
        result: {
          eventType: 'pitching_substitution',
          description: '',
          awayScore: 0,
          homeScore: 0
        }
      })
    )
    expect(lineAt(stream(plays), 8).sentence).equals('Pitching change.')
  })
  it('starts the half a lineup change is made in, before its first turn at bat', function () {
    const plays = [...final.plays, change(21, 3, 'bottom')]
    const halves = stream(plays)
    const last = halves[halves.length - 1]
    expect(last.key).equals('bottom-3')
    expect(last.lines.map(line => line.kind)).deep.equals(['change'])
    // No one batted in it, so it has no summary of an inning never played.
    expect(last.summary).equals(undefined)
    // The half before it has ended, with the summary it has without it.
    const played = stream(final.plays)
    expect(halves[halves.length - 2].summary)
      .deep.equals(played[played.length - 1].summary)
      .and.not.equals(undefined)
  })
  it('shows an imported play with no pitches as a line that does not open', function () {
    const halves = stream(final.plays.map(asImported))
    const line = lineAt(halves, 2)
    expect(line.rows).deep.equals([])
    expect(line.expandable).equals(false)
    expect(line.sentence).equals(
      'Anthony Rizzo singles. Juan Soto steals 2nd and scores.'
    )
    expect(line.outs).equals(1)
    expect(lineAt(stream(final.plays), 2).expandable).equals(true)
  })
  it('ends with the at-bat in progress and its pitches so far', function () {
    const halves = stream(live.plays, {
      currentPlay: live.currentPlay,
      final: false
    })
    const last = halves[halves.length - 1]
    expect(last.key).equals('bottom-2')
    const line = last.lines[last.lines.length - 1]
    expect(last.lines.at(-2)).deep.include({
      kind: 'change',
      key: '13.0',
      sentence: 'Giancarlo Stanton remains in the game as the center fielder.',
      icon: 'swap_horiz',
      // Labelled by its type, as a stored change is, not by MLB's name.
      label: 'Defensive switch'
    })
    expect(line).deep.equals({
      kind: 'atBat',
      key: '13',
      atBatIndex: 13,
      batter: { gumboId: 9205, name: 'Max Muncy' },
      outcome: null,
      sentence: 'Max Muncy batting, 1-0, 0 outs',
      detail: null,
      outs: 0,
      newOuts: null,
      rows: [
        { kind: 'pitch', pitchNumber: 1, call: 'Ball', balls: 1, strikes: 0 }
      ],
      expandable: true,
      inProgress: true
    })
  })

  it('shows an at-bat reopened by an undo once, as the at-bat in progress', function () {
    const reopened = copy(live.currentPlay!)
    const undone = copy(
      live.plays.filter(play => isTurnAtBat(play)).at(-1)!
    ) as Record<string, any>
    undone.about = { ...reopened.about, isComplete: true }
    const halves = stream([...live.plays, undone as GumboPlay], {
      currentPlay: reopened,
      final: false
    })
    const thirteen = lines(halves).filter(line => line.atBatIndex === 13)
    expect(thirteen).to.have.length(1)
    expect(thirteen[0].inProgress).equals(true)
    expect(thirteen[0].sentence).equals('Max Muncy batting, 1-0, 0 outs')
    expect(lines(halves).at(-1)).equals(thirteen[0])
  })

  it('says one out in the singular, and an at-bat with no pitch yet does not open', function () {
    const current = copy(live.currentPlay!) as Record<string, any>
    current.count = { balls: 0, strikes: 0, outs: 1 }
    current.playEvents = []
    const halves = stream(live.plays, {
      currentPlay: current as CurrentPlay,
      final: false
    })
    const line = halves.at(-1)!.lines.at(-1)!
    expect(line.sentence).equals('Max Muncy batting, 0-0, 1 out')
    expect(line.expandable).equals(false)
  })

  it('starts a new half for the at-bat in progress, and ignores one with no half', function () {
    const current = copy(live.currentPlay!)
    current.about.inning = 3
    current.about.halfInning = 'top'
    const plays = live.plays.filter(play => play.about.atBatIndex < 13)
    const halves = stream(plays, { currentPlay: current, final: false })
    expect(halves.map(half => half.key)).deep.equals([
      'top-1',
      'bottom-1',
      'top-2',
      'top-3'
    ])
    // The 2nd's top has ended now that the 3rd has begun.
    expect(halves[2].summary).not.equals(undefined)
    expect(halves[3].summary).equals(undefined)

    const nowhere = copy(live.currentPlay!)
    nowhere.about.halfInning = null
    const without = stream(live.plays, { currentPlay: nowhere, final: false })
    expect(lines(without).some(line => line.inProgress)).equals(false)
  })

  it('makes no line, and no half, for a current play with no batter: no at-bat could open', function () {
    // The engine's placeholder at the start of a half whose fielding side
    // set no pitcher: its place in the game, and no matchup.
    const placeholder = {
      about: {
        atBatIndex: 13,
        inning: 3,
        halfInning: 'top',
        isTopInning: true,
        isComplete: false,
        hasOut: false,
        hasReview: false
      }
    } as unknown as CurrentPlay
    const plays = live.plays.filter(play => play.about.atBatIndex < 13)
    const halves = stream(plays, { currentPlay: placeholder, final: false })
    expect(halves.map(half => half.key)).not.to.include('top-3')
    expect(lines(halves).some(line => line.inProgress)).equals(false)
    expect(lines(halves).map(line => line.atBatIndex)).deep.equals(
      lines(stream(plays, { currentPlay: null, final: false })).map(
        line => line.atBatIndex
      )
    )
  })

  it('sums up each half that has ended, and not the one still being played', function () {
    const halves = stream(live.plays, {
      currentPlay: live.currentPlay,
      final: false
    })
    expect(halves.map(half => half.summary)).deep.equals([
      { runs: 1, hits: 1, errors: 0, leftOnBase: 0 },
      { runs: 1, hits: 1, errors: 0, leftOnBase: 0 },
      { runs: 1, hits: 1, errors: 1, leftOnBase: 1 },
      undefined
    ])
  })

  it('sums up the last half once the game is final', function () {
    const halves = stream(final.plays)
    expect(halves.map(half => half.summary)).deep.equals([
      { runs: 1, hits: 1, errors: 0, leftOnBase: 0 },
      { runs: 1, hits: 1, errors: 0, leftOnBase: 0 },
      { runs: 1, hits: 1, errors: 1, leftOnBase: 1 },
      { runs: 2, hits: 2, errors: 0, leftOnBase: 0 },
      { runs: 0, hits: 0, errors: 0, leftOnBase: 0 }
    ])
    expect(stream(final.plays, { final: false }).at(-1)!.summary).equals(
      undefined
    )
  })

  it('keeps a reopened game’s carried score out of the runs of the halves scored after it', function () {
    // Away 4 and home 9, one of them in the bottom of the 2nd.
    const carried = carriedScore({
      linescore: { away: { runs: [4, 0] }, home: { runs: [8, 1] } },
      awayScore: 4,
      homeScore: 9
    })
    const out = (
      atBatIndex: number,
      inning: number,
      halfInning: 'top' | 'bottom',
      runs: number
    ): GumboPlay => {
      const play = copy(asImported(final.plays[0]))
      return {
        ...play,
        about: {
          ...play.about,
          atBatIndex,
          inning,
          halfInning,
          isTopInning: halfInning === 'top'
        },
        result: { ...play.result, awayScore: 4 + runs, homeScore: 9 }
      }
    }
    const plays = [
      ...carried,
      out(4, 2, 'bottom', 0),
      out(5, 3, 'top', 0),
      out(6, 4, 'top', 2)
    ]
    const runs = (final: boolean): Array<number | undefined> =>
      stream(plays, { final })
        .filter(half => half.lines.some(line => line.kind === 'atBat'))
        .map(half => half.summary?.runs)
    expect(runs(false)).deep.equals([1, 0, undefined])
    expect(runs(true)).deep.equals([1, 0, 2])
  })

  it('gives a half played again only its own runs, while the next half the carried score holds is played', function () {
    // Away 1, 0 and 2; back to the 2nd, where the visitors score once more.
    const carried = carriedScore({
      linescore: { away: { runs: [1, 0, 2] }, home: { runs: [0, 0, 1] } },
      awayScore: 3,
      homeScore: 1
    })
    const scored = (
      atBatIndex: number,
      inning: number,
      halfInning: 'top' | 'bottom'
    ): GumboPlay => {
      const play = copy(asImported(final.plays[0]))
      return {
        ...play,
        about: {
          ...play.about,
          atBatIndex,
          inning,
          halfInning,
          isTopInning: halfInning === 'top'
        },
        result: { ...play.result, awayScore: 4, homeScore: 1 }
      }
    }
    const at = carried.length
    const plays = [
      ...carried,
      scored(at, 2, 'top'),
      scored(at + 1, 2, 'bottom'),
      scored(at + 2, 3, 'top')
    ]
    const summaries = stream(plays, { final: false })
      .filter(half => half.lines.some(line => line.kind === 'atBat'))
      .map(half => half.summary?.runs)
    expect(summaries).deep.equals([1, 0, undefined])
  })

  it('leaves a run scored in an inning entered by mistake out of the half gone back to', function () {
    const carried = carriedScore({
      linescore: { away: { runs: [1, 3] }, home: { runs: [0, 9] } },
      awayScore: 4,
      homeScore: 9
    })
    const scored = (
      atBatIndex: number,
      inning: number,
      halfInning: 'top' | 'bottom',
      awayScore: number
    ): GumboPlay => {
      const play = copy(asImported(final.plays[0]))
      return {
        ...play,
        about: {
          ...play.about,
          atBatIndex,
          inning,
          halfInning,
          isTopInning: halfInning === 'top'
        },
        result: { ...play.result, awayScore, homeScore: 9 }
      }
    }
    const at = carried.length
    // The 3rd without a run, one in the top of the 4th, then the 3rd again.
    const plays = [
      ...carried,
      scored(at, 3, 'top', 4),
      scored(at + 1, 3, 'bottom', 4),
      scored(at + 2, 4, 'top', 5),
      scored(at + 3, 3, 'top', 5)
    ]
    const runs = stream(plays, { final: true })
      .filter(half => half.lines.some(line => line.kind === 'atBat'))
      .map(half => half.summary?.runs)
    expect(runs).deep.equals([0, 0, 1])
    const third = stream(plays, { final: false }).find(
      half => half.inning === 3 && half.half === 'top'
    )
    expect(third?.summary?.runs).equals(0)
  })

  it('leaves a figure the line score cannot say out of the summary', function () {
    const halves = stream(final.plays.map(asImported))
    // Imported plays list no runners left on base.
    expect(halves[0].summary).deep.equals({ runs: 1, hits: 1, errors: 0 })
    expect(halves[0].summary).not.to.have.property('leftOnBase')
  })
})
