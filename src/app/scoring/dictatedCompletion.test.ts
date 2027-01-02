import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { SoftballSettings } from '../../common/gameRules/types'
import type {
  DictatedAction as ScoringAction,
  Direction
} from '../../common/scoring/actions'
import { nextDecision } from '../../common/scoring/rules'
import { SELF_PITCH, SELF_PITCH_ID } from '../../common/scoring/state'
import { DrawnField } from '../../test/drawnField'
import { scoringSession } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import { BASES } from '../field/fieldModel'
import {
  answerOf,
  baseOutsSaid,
  completeSentence,
  leadRunnersFirst,
  playDefaults,
  sentenceDefaults,
  sentenceQuestion,
  settleBetween,
  standInFields,
  stealsByBase,
  withoutStandInGuesses
} from './dictatedCompletion'
import { fieldersIn, fielderSpot } from './dictatedGeometry'
import type { DoublePlayKind } from './doublePlay'
import { gameFixture } from './isUnscoredGame.test'
import { describePlay } from './playDescription'
import { atRest, initialScoringState, scoringReducer } from './scoringMachine'
import { playerRef } from './scoringSelectors'
import type { DictationQuestion, ScoringState } from './scoringTypes'

const SS = 14
const FIRST_BASEMAN = 12
const SECOND_BASEMAN = 13
const THIRD_BASEMAN = 15
const LF = 16
const CF = 17
const BATTER = 1

function game(
  bases: { first?: number; second?: number; third?: number } = {}
): ScoringState {
  const state = initialScoringState(scoringSession(gameFixture), false)
  const offense = state.session.liveData.linescore.offense
  for (const key of ['first', 'second', 'third'] as const) {
    const id = bases[key]
    if (id != null) offense[key] = playerRef(state.session, id)
  }
  return state
}
function sayAs(
  transcript: string,
  state: ScoringState,
  ...actions: ScoringAction[]
): ScoringState {
  return scoringReducer(state, { type: 'DICTATED', transcript, actions })
}
function say(state: ScoringState, ...actions: ScoringAction[]): ScoringState {
  return sayAs('said', state, ...actions)
}
/** Plays out whatever the screen is animating. */
function settle(state: ScoringState): ScoringState {
  for (let step = 0; step < 40; step++) {
    const motion = state.motions.find(m => !m.complete && m.held !== true)
    if (motion == null) return state
    state = scoringReducer(state, {
      type: 'MOTION_DONE',
      id: motion.id,
      generation: motion.generation
    })
  }
  return state
}
const grounder: ScoringAction = {
  type: 'ballInPlay',
  contact: 'swing',
  trajectory: 'ground_ball',
  fielder: SS
}
const choice: ScoringAction = { type: 'result', eventType: 'fielders_choice' }
const bases = (state: ScoringState): Array<number | null> => {
  const offense = state.session.liveData.linescore.offense
  return [offense.first, offense.second, offense.third].map(
    ref => ref?.id ?? null
  )
}
/** The screen is waiting on nothing a scorer would have to tap. */
function nothingToTap(state: ScoringState): void {
  expect(['close', 'ready', 'awaitingBatter']).includes(
    nextDecision(state.session)
  )
  expect(atRest(state), state.phase).equals(true)
}

describe('a dictated sentence finishes the play', function () {
  it('puts the batter out at first on a throw-out, thrown by the fielder the ball went to', function () {
    const thrown: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'throw'
    }
    const done = completeSentence(game().session, [grounder, thrown])
    expect('actions' in done && done.actions.at(-1)).deep.equals({
      type: 'runnerMovement',
      runner: BATTER,
      to: '1B',
      out: true,
      reason: 'Ground Out',
      fielders: [SS, FIRST_BASEMAN]
    })
    const state = settle(say(game(), grounder, thrown))
    expect(state.session.liveData.linescore.outs).equals(1)
    const play = state.session.liveData.plays.allPlays.at(-1)
    expect(
      play?.runners.flatMap(runner =>
        (runner.credits ?? []).map(c => `${c.credit} ${c.player?.id}`)
      )
    ).deep.equals([`f_assist ${SS}`, `f_putout ${FIRST_BASEMAN}`])
    nothingToTap(state)
  })

  it('credits the first baseman alone when the ball went to him, and nobody when it went to no one', function () {
    const thrown: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'throw'
    }
    const toFirst = completeSentence(game().session, [
      { ...grounder, fielder: FIRST_BASEMAN },
      thrown
    ])
    expect('actions' in toFirst && toFirst.actions.at(-1)).deep.include({
      fielders: [FIRST_BASEMAN]
    })
    const nobody = completeSentence(game().session, [
      { type: 'ballInPlay', contact: 'swing', trajectory: 'ground_ball' },
      thrown
    ])
    expect('actions' in nobody && nobody.actions.at(-1)).deep.equals({
      type: 'runnerMovement',
      runner: BATTER,
      to: '1B',
      out: true,
      reason: 'Ground Out'
    })
    // An out not said to be thrown is not given a throw.
    const unsaid = completeSentence(game().session, [
      grounder,
      { type: 'result', eventType: 'field_out' }
    ])
    expect('actions' in unsaid && unsaid.actions.at(-1)).not.to.have.property(
      'fielders'
    )
  })

  it('puts the lone runner out on a fielder’s choice and the batter on first', function () {
    const state = settle(say(game({ first: 5 }), grounder, choice))
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(bases(state)).deep.equals([BATTER, null, null])
    expect(state.log.slice(2)).deep.equals([
      { type: 'runnerMovement', runner: 5, to: '2B', out: true },
      { type: 'runnerMovement', runner: BATTER, to: '1B' }
    ])
    expect(state.past).to.have.length(1)
    nothingToTap(state)
  })

  it('only puts the batter on first when the sentence said who was out', function () {
    const state = settle(
      say(game({ first: 5, second: 6 }), grounder, choice, {
        type: 'runnerMovement',
        runner: 6,
        to: '3B',
        out: true
      })
    )
    expect(state.log.at(-1)).deep.equals({
      type: 'runnerMovement',
      runner: BATTER,
      to: '1B'
    })
    expect(state.session.liveData.linescore.outs).equals(1)
    nothingToTap(state)
  })

  it('moves up a forced runner the play did not put out', function () {
    const state = settle(
      say(game({ first: 5, second: 6 }), grounder, choice, {
        type: 'runnerMovement',
        runner: 6,
        to: '3B',
        out: true
      })
    )
    expect(bases(state)).deep.equals([BATTER, 5, null])
    expect(state.log.slice(-2)).deep.equals([
      { type: 'runnerMovement', runner: 5, to: '2B' },
      { type: 'runnerMovement', runner: BATTER, to: '1B' }
    ])
  })

  describe('with two runners on a fielder’s choice', function () {
    const asked = (): ScoringState =>
      say(game({ first: 5, second: 6 }), grounder, choice)

    it('asks which were out, and applies nothing yet', function () {
      const state = asked()
      expect(state.log).deep.equals([])
      const question = state.dictationQuestion!
      expect(question.question).match(/fielder's choice/)
      expect(question.pick!.choices.map(c => c.label)).deep.equals([
        `${state.session.gameData.players[5].fullName} out at second`,
        `${state.session.gameData.players[6].fullName} out at third`
      ])
    })

    it('applies the answer as the sentence, in one Undo step', function () {
      let state = scoringReducer(asked(), {
        type: 'DICTATION_ANSWER',
        picks: [1]
      })
      expect(state.dictationQuestion).equals(undefined)
      state = settle(state)
      expect(bases(state)).deep.equals([BATTER, 5, null])
      expect(state.session.liveData.linescore.outs).equals(1)
      expect(state.past).to.have.length(1)
      nothingToTap(state)
      const undone = scoringReducer(state, { type: 'UNDO' })
      expect(undone.log).deep.equals([])
    })

    it('can put both out, or nobody', function () {
      const both = settle(
        scoringReducer(asked(), {
          type: 'DICTATION_ANSWER',
          picks: [1, 0, 0, 9]
        })
      )
      expect(both.session.liveData.linescore.outs).equals(2)
      const none = settle(
        scoringReducer(asked(), { type: 'DICTATION_ANSWER', picks: [] })
      )
      expect(none.session.liveData.linescore.outs).equals(0)
      nothingToTap(none)
    })

    it('is dropped by a dismissal, the next sentence, a tap, Undo or reset', function () {
      const state = asked()
      expect(
        scoringReducer(state, { type: 'DICTATION_DISMISS' }).dictationQuestion
      ).equals(undefined)
      // A scorer who scores something else has moved on from it.
      const tapped = scoringReducer(state, { type: 'PITCH', kind: 'ball' })
      expect(tapped.session.liveData.linescore.balls).equals(1)
      expect(tapped.dictationQuestion).equals(undefined)
      expect(say(state, { type: 'pitch', call: 'B' }).dictationQuestion).equals(
        undefined
      )
      const after = say(game(), { type: 'pitch', call: 'B' })
      const reasked = say(after, grounder, choice)
      expect(
        scoringReducer(reasked, { type: 'UNDO' }).dictationQuestion
      ).equals(undefined)
      expect(
        scoringReducer(state, {
          type: 'RESET',
          session: state.session,
          log: []
        }).dictationQuestion
      ).equals(undefined)
      // With nothing asked, an answer or a dismissal changes nothing.
      const plain = game()
      expect(scoringReducer(plain, { type: 'DICTATION_DISMISS' })).equals(plain)
      expect(
        scoringReducer(plain, { type: 'DICTATION_ANSWER', option: 0 })
      ).equals(plain)
    })
  })

  it('asks whether the batter made first on a dropped third strike', function () {
    let state = game()
    state = say(
      state,
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'C' }
    )
    state = settle(state)
    const asked = say(state, { type: 'result', eventType: 'strikeout' })
    const question = asked.dictationQuestion!
    expect(question.options!.map(o => o.label)).deep.equals([
      'Safe at first',
      'Out at first'
    ])
    const safe = settle(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', option: 0 })
    )
    expect(bases(safe)[0]).equals(BATTER)
    const out = settle(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', option: 1 })
    )
    expect(out.session.liveData.linescore.outs).equals(1)
    nothingToTap(out)
    // An answer the question does not have changes nothing.
    expect(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', option: 5 })
    ).equals(asked)
    expect(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', picks: [0] })
    ).equals(asked)
  })

  it('charges an error to the fielder named, or asks who', function () {
    const error: ScoringAction = { type: 'result', eventType: 'field_error' }
    const named = settle(say(game(), grounder, error))
    expect(named.log.at(-1)).deep.equals({
      type: 'fieldingPlay',
      fielders: [SS],
      error: SS
    })
    nothingToTap(named)
    const asked = say(game(), { type: 'ballInPlay', contact: 'swing' }, error)
    const question = asked.dictationQuestion!
    expect(question.question).equals('Who made the error?')
    expect(question.options).to.have.length(9)
    expect(question.options![5].label).match(/^3B /)
    const answered = settle(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', option: 5 })
    )
    expect(answered.log.at(-1)).deep.equals({
      type: 'fieldingPlay',
      fielders: [15],
      error: 15
    })
    nothingToTap(answered)
  })

  it('scores a runner the hit sent home', function () {
    const state = settle(
      say(
        game({ third: 5 }),
        { type: 'ballInPlay', contact: 'swing', fielder: LF },
        { type: 'result', eventType: 'single' }
      )
    )
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
    nothingToTap(state)
  })

  it('takes a double steal lead runner first, in whatever order it was said', function () {
    const trail: ScoringAction = {
      type: 'baseRunning',
      kind: 'steal',
      runner: 5,
      to: '2B'
    }
    const lead: ScoringAction = {
      type: 'baseRunning',
      kind: 'steal',
      runner: 6,
      to: '3B'
    }
    const ball: ScoringAction = { type: 'pitch', call: 'B' }
    const before = game({ first: 5, second: 6 })
    expect(leadRunnersFirst(before.session, [ball, trail, lead])).deep.equals([
      ball,
      lead,
      trail
    ])
    const state = settle(say(before, trail, lead))
    expect(state.dictation?.problem).equals(undefined)
    expect(bases(state)).deep.equals([null, 5, 6])
    // Runners moved up between pitches, said trailing runner first.
    const moved = settle(
      say(
        game({ first: 5, second: 6 }),
        { type: 'runnerMovement', runner: 5, to: '2B' },
        { type: 'runnerMovement', runner: 6, to: '3B' }
      )
    )
    expect(bases(moved)).deep.equals([null, 5, 6])
  })

  it('gives a steal to the runner on the base before the one taken', function () {
    const third = (runner: number): ScoringAction => ({
      type: 'baseRunning',
      kind: 'steal',
      runner,
      to: '3B'
    })
    const before = game({ first: 5, second: 6 })
    // Sent for the runner on first, who cannot pass second: the runner on
    // second's.
    expect(stealsByBase(before.session, [third(5)])).deep.equals([third(6)])
    const state = settle(sayAs('And he steals third.', before, third(5)))
    expect(bases(state)).deep.equals([5, null, 6])
    // A steal its runner can take, a runner already moving, and an empty
    // base before it are left as they are.
    expect(stealsByBase(before.session, [third(6)])).deep.equals([third(6)])
    expect(
      stealsByBase(before.session, [third(6), third(5)], 'He steals third.')
    ).deep.equals([third(6), third(5)])
    expect(
      stealsByBase(game({ first: 5 }).session, [third(5)], 'He steals third.')
    ).deep.equals([third(5)])
  })

  describe('fills in what a sentence leaves to be assumed', function () {
    it('leaves a hit with no trajectory word without one, landing where it was sent', function () {
      const [inPlay] = playDefaults(
        game().session,
        [
          { type: 'ballInPlay', contact: 'swing', direction: 'left_center' },
          { type: 'result', eventType: 'single' }
        ],
        'Single to left center.'
      )
      expect(inPlay).deep.include({ direction: 'left_center' })
      expect(inPlay).not.have.property('trajectory')
      const { location } = inPlay as { location: { x: number; z: number } }
      expect(
        Math.round((Math.atan2(location.x, -location.z) * 180) / Math.PI)
      ).equals(-15)
      // A trajectory, an angle and a location said are kept.
      const said: ScoringAction[] = [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'fly_ball',
          direction: 'left',
          location: { x: 1, z: -2 }
        },
        { type: 'result', eventType: 'double' }
      ]
      expect(playDefaults(game().session, said)).deep.equals(said)
    })

    it("takes a hit's trajectory from the words: a liner, or a bloop in the air", function () {
      type InPlay = Extract<ScoringAction, { type: 'ballInPlay' }>
      const hit = (
        transcript: string,
        ball: Partial<InPlay> = {}
      ): ScoringAction => {
        const inPlay: InPlay = {
          type: 'ballInPlay',
          contact: 'swing',
          direction: 'center',
          ...ball
        }
        return playDefaults(
          game().session,
          [inPlay, { type: 'result', eventType: 'single' }],
          transcript
        )[0]
      }
      for (const said of [
        'Line drive single to center.',
        'A liner to center, single.',
        'A drive to center, single.',
        'He ropes one to center for a single.'
      ])
        expect(hit(said), said).deep.include({ trajectory: 'line_drive' })
      expect(hit('Single to deep right center.')).not.have.property(
        'trajectory'
      )
      // A loop is a bloop, and a bloop is in the air.
      expect(hit('Loop single to center.')).deep.include({
        trajectory: 'fly_ball',
        depth: 'bloop'
      })
      expect(
        hit('Loop single to center field.', { trajectory: 'line_drive' })
      ).deep.include({ trajectory: 'fly_ball', depth: 'bloop' })
      // A line drive the words say stays one, bloop or not.
      expect(
        hit('A line drive bloop to center, single.', {
          trajectory: 'line_drive'
        })
      ).deep.include({ trajectory: 'line_drive' })
      // The run a hit drives in is no liner.
      for (const said of [
        'Single to center, drives in Casey.',
        'Single to center, drives home Casey.',
        'Single to center, drives two in.',
        'Single to center, drives him home.',
        'Single to center and it drives in.'
      ])
        expect(hit(said), said).not.have.property('trajectory')
      expect(
        hit('Bloop single to center, drives home a run.', {
          trajectory: 'line_drive'
        })
      ).deep.include({ trajectory: 'fly_ball' })
      expect(
        hit('Bloop single to center, drives in two.', {
          trajectory: 'line_drive'
        })
      ).deep.include({ trajectory: 'fly_ball' })
      // Any other trajectory the model sent is its own.
      expect(
        hit('Single to center.', { trajectory: 'ground_ball' })
      ).deep.include({ trajectory: 'ground_ball' })
    })

    it('makes a caught foul a caught pop-up in foul territory', function () {
      const [inPlay, result] = playDefaults(game().session, [
        { type: 'ballInPlay', contact: 'swing' },
        { type: 'result', eventType: 'field_out', foulCaught: true }
      ])
      expect(result).deep.include({ outBy: 'catch', foulCaught: true })
      expect(inPlay).deep.include({ trajectory: 'popup' })
      const { location } = inPlay as { location: { x: number; z: number } }
      expect(Math.abs(location.x)).greaterThan(-location.z)
      const state = settle(
        say(
          game(),
          { type: 'ballInPlay', contact: 'swing', fielder: 12 },
          { type: 'result', eventType: 'field_out', foulCaught: true }
        )
      )
      expect(state.session.liveData.linescore.outs).equals(1)
      expect(
        state.session.liveData.plays.allPlays.at(-1)?.result.description
      ).equals('Foul ball caught')
    })

    it('throws a runner out at home to the catcher, from the fielder who caught the fly', function () {
      const fly: ScoringAction[] = [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'popup',
          fielder: 17
        },
        { type: 'result', eventType: 'field_out', outBy: 'catch' },
        { type: 'runnerMovement', runner: 7, to: 'home', out: true }
      ]
      expect(playDefaults(game({ third: 7 }).session, fly)[2]).deep.equals({
        type: 'runnerMovement',
        runner: 7,
        to: 'home',
        out: true,
        fielders: [17, 11]
      })
      const state = settle(say(game({ third: 7 }), ...fly))
      expect(state.session.liveData.linescore.outs).equals(2)
      // A chain that ends at the base, a base with two who cover it, and no
      // thrower are left alone.
      const out = (
        to: '1B' | '2B' | 'home',
        fielders?: number[]
      ): ScoringAction => ({
        type: 'runnerMovement',
        runner: BATTER,
        to,
        out: true,
        ...(fielders == null ? {} : { fielders })
      })
      // A chain the model sent is kept as sent: one fielder, whatever the
      // words, made the out himself.
      expect(
        playDefaults(game().session, [out('1B', [SS])], 'Thrown out at first.')
      ).deep.equals([out('1B', [SS])])
      expect(
        playDefaults(
          game().session,
          [out('1B', [10])],
          'He runs over and steps on first himself.'
        )
      ).deep.equals([out('1B', [10])])
      expect(playDefaults(game().session, [out('1B', [SS, 12])])).deep.equals([
        out('1B', [SS, 12])
      ])
      // A chain of two, like a 3-1 play, is left as it was said.
      expect(playDefaults(game().session, [out('1B', [12, 10])])).deep.equals([
        out('1B', [12, 10])
      ])
      expect(playDefaults(game().session, [out('2B', [SS])])).deep.equals([
        out('2B', [SS])
      ])
      expect(playDefaults(game().session, [out('home')])).deep.equals([
        out('home')
      ])
    })
  })

  describe('credits a catch nobody was named for, by the rules the scorer gave', function () {
    const catchOut: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    it('gives a caught foul to the corner infielder away from the batter, ball in play or not', function () {
      const [inPlay, result] = playDefaults(game().session, [
        { type: 'result', eventType: 'field_out', foulCaught: true }
      ])
      expect(inPlay).deep.include({
        type: 'ballInPlay',
        fielder: 12,
        trajectory: 'popup'
      })
      expect(result).deep.include({ outBy: 'catch' })
      const state = settle(
        say(game(), {
          type: 'result',
          eventType: 'field_out',
          foulCaught: true
        })
      )
      expect(state.session.liveData.linescore.outs).equals(1)
    })

    it('gives a caught foul the model credited to the center fielder to the corner infielder away from the batter', function () {
      const credited = (bats: 'R' | 'L'): number | undefined => {
        const state = game()
        state.session.liveData.plays.currentPlay!.matchup.batSide = {
          code: bats
        }
        const [inPlay] = playDefaults(state.session, [
          { type: 'ballInPlay', contact: 'swing', fielder: 17, depth: 'deep' },
          { type: 'result', eventType: 'field_out', foulCaught: true }
        ])
        return inPlay.type === 'ballInPlay' ? inPlay.fielder : undefined
      }
      expect(credited('R'), 'right-handed: the first baseman').equals(12)
      expect(credited('L'), 'left-handed: the third baseman').equals(15)
      // A fair fly is still his.
      const [fly] = playDefaults(game().session, [
        { type: 'ballInPlay', contact: 'swing', fielder: 17 },
        catchOut
      ])
      expect(fly).deep.include({ fielder: 17 })
    })

    it('gives a fly sent a direction to that outfielder, the gaps to center', function () {
      const fielderFor = (
        direction: 'left' | 'left_center' | 'right'
      ): number | undefined => {
        const [inPlay] = playDefaults(game().session, [
          { type: 'ballInPlay', contact: 'swing', direction },
          catchOut
        ])
        return inPlay.type === 'ballInPlay' ? inPlay.fielder : undefined
      }
      expect([
        fielderFor('left'),
        fielderFor('left_center'),
        fielderFor('right')
      ]).deep.equals([16, 17, 18])
      const state = settle(
        say(
          game(),
          { type: 'ballInPlay', contact: 'swing', direction: 'left_center' },
          catchOut
        )
      )
      expect(state.session.liveData.linescore.outs).equals(1)
    })

    it('asks who caught it when nothing says, with the whole sentence in each answer', function () {
      const sentence: ScoringAction[] = [
        { type: 'ballInPlay', contact: 'swing' },
        catchOut
      ]
      const question = sentenceQuestion(game().session, 'Fly out.', sentence)!
      expect(question.question).equals('Who caught it?')
      expect(question.options).to.have.length(9)
      expect(question.options![6].actions).deep.equals([
        { type: 'ballInPlay', contact: 'swing', fielder: 16 },
        catchOut
      ])
      // With no ball in play, the answer brings one.
      expect(
        sentenceQuestion(game().session, 'Fly out.', [catchOut])!.options![7]
          .actions
      ).deep.equals([
        { type: 'ballInPlay', contact: 'swing', fielder: 17 },
        catchOut
      ])
      const asked = say(game(), ...sentence)
      expect(asked.dictationQuestion?.question).equals('Who caught it?')
      const answered = settle(
        scoringReducer(asked, { type: 'DICTATION_ANSWER', option: 7 })
      )
      expect(answered.session.liveData.linescore.outs).equals(1)
    })

    it('does not send the batter out as well as the catch', function () {
      expect(
        playDefaults(game().session, [
          { type: 'ballInPlay', contact: 'swing', fielder: 12 },
          { type: 'result', eventType: 'field_out', foulCaught: true },
          { type: 'runnerMovement', runner: BATTER, to: '1B', out: true }
        ]).map(action => action.type)
      ).deep.equals(['ballInPlay', 'result'])
    })
  })

  it('reorders only a result followed at once by its own ball in play', function () {
    const hbp: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
    const bip: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: 17
    }
    const fly: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    expect(
      playDefaults(game().session, [hbp, bip, fly]).map(action => action.type)
    ).deep.equals(['result', 'ballInPlay', 'result'])
    // The second batter's catch, result first, is put right.
    expect(
      playDefaults(game().session, [hbp, fly, bip]).map(action => action.type)
    ).deep.equals(['result', 'ballInPlay', 'result'])
  })

  it('asks who caught a ball the words name a fielder for but the actions do not', function () {
    const foul: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      foulCaught: true
    }
    const named = playDefaults(
      game().session,
      [foul],
      'He fouled out to the catcher.'
    )
    expect(named[0]).deep.include({ type: 'ballInPlay' })
    expect(named[0]).not.to.have.property('fielder')
    expect(
      sentenceQuestion(game().session, 'He fouled out to the catcher.', named)
        ?.question
    ).equals('Who caught it?')
    const asked = sayAs('He fouled out to the catcher.', game(), foul)
    expect(asked.dictationQuestion?.question).equals('Who caught it?')
    // Nobody named: the corner infielder away from the batter.
    expect(
      playDefaults(game().session, [foul], 'Foul ball caught.')[0]
    ).deep.include({
      fielder: 12
    })
    // A direction with no fielder named in the words is its outfielder's;
    // with one named that the model left out, the screen asks.
    const fly = (words: string): ScoringAction =>
      playDefaults(
        game().session,
        [
          { type: 'ballInPlay', contact: 'swing', direction: 'left' },
          { type: 'result', eventType: 'field_out', outBy: 'catch' }
        ],
        words
      )[0]
    expect(fly('Fly out to left.')).deep.include({ fielder: 16 })
    expect(
      fly('Pop up to shallow left, the shortstop makes the catch.')
    ).not.to.have.property('fielder')
    // A foul's side in the words: "to first" is the first baseman's.
    expect(
      playDefaults(game().session, [foul], 'He fouled out to first.')[0]
    ).deep.include({ fielder: 12 })
  })

  it('puts a ball in play ahead of its result, past runners moving, and leaves an earlier batter alone', function () {
    const hbp: ScoringAction = { type: 'result', eventType: 'hit_by_pitch' }
    const bip: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: 17
    }
    const fly: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const move: ScoringAction = {
      type: 'runnerMovement',
      runner: 7,
      to: 'home'
    }
    const types = (actions: ScoringAction[]): string[] =>
      actions.map(action => action.type)
    expect(types(playDefaults(game().session, [hbp, bip, fly]))).deep.equals([
      'result',
      'ballInPlay',
      'result'
    ])
    expect(types(playDefaults(game().session, [hbp, fly, bip]))).deep.equals([
      'result',
      'ballInPlay',
      'result'
    ])
    expect(
      types(playDefaults(game({ third: 7 }).session, [fly, move, bip]))
    ).deep.equals(['ballInPlay', 'result', 'runnerMovement'])
    const state = settle(say(game({ third: 7 }), fly, move, bip))
    expect(state.session.liveData.linescore.outs).equals(1)
    // Two batters' catches: the second one's own fielder is asked for.
    const second = sentenceQuestion(game().session, 'said', [
      { type: 'ballInPlay', contact: 'swing', fielder: 17 },
      fly,
      { type: 'ballInPlay', contact: 'swing' },
      fly
    ])!
    expect(second.options![7].actions[2]).deep.equals({
      type: 'ballInPlay',
      contact: 'swing',
      fielder: 17
    })
  })

  it('establishes a late fielder choice result without changing relay geometry or crossing play boundaries', function () {
    const bip: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      trajectory: 'ground_ball',
      fielder: 15
    }
    const choice: ScoringAction = {
      type: 'result',
      eventType: 'fielders_choice'
    }
    const move: ScoringAction = {
      type: 'runnerMovement',
      runner: 6,
      to: '2B',
      out: true,
      fielders: [15, 13],
      locations: [
        { x: -10, z: 20 },
        { x: 0, z: 30 }
      ]
    }
    const before = game({ first: 6 }).session
    const expected = playDefaults(before, [bip, choice, move])
    expect(playDefaults(before, [bip, move, choice])).deep.equals(expected)
    // A second ball in play or another result ends the first play's block.
    const single: ScoringAction = { type: 'result', eventType: 'single' }
    for (const boundary of [bip, single]) {
      const normalized = playDefaults(before, [bip, move, boundary, choice])
      expect(normalized.slice(0, 2)).deep.equals([expected[0], expected[2]])
      expect(normalized[2]).deep.equals(boundary)
    }
  })

  it('gives a steal or a caught stealing to the runner who could have tried it', function () {
    const caught = (
      runner: number,
      to: '2B' | '3B',
      fielders?: number[]
    ): ScoringAction => ({
      type: 'baseRunning',
      kind: 'caught_stealing',
      runner,
      to,
      ...(fielders == null ? {} : { fielders })
    })
    const both = game({ first: 5, second: 6 })
    // Sent for the runner on first, into an occupied second: the runner on
    // second's, at third. The fielders guessed for second are dropped, and
    // the catcher's throw to the third baseman is credited.
    expect(stealsByBase(both.session, [caught(5, '2B', [11, 14])])).deep.equals(
      [caught(6, '3B', [11, 15])]
    )
    // Only he could have tried: nothing to ask.
    expect(
      sentenceQuestion(both.session, "Ball, and he's caught stealing.", [
        { type: 'pitch', call: 'B' },
        caught(6, '3B')
      ])
    ).equals(undefined)
    // A pickoff can be of either runner.
    const pickoff = sentenceQuestion(both.session, 'Picked off.', [
      { type: 'baseRunning', kind: 'pickoff', runner: 5, to: '2B' }
    ])!
    expect(pickoff.question).equals('Who was picked off?')
    expect(pickoff.options!.map(option => option.label)).deep.equals([
      `${both.session.gameData.players[6].fullName} picked off second`,
      `${both.session.gameData.players[5].fullName} picked off first`
    ])
  })

  it('lets a second batter’s named catcher leave the first batter’s default alone', function () {
    const sentence = playDefaults(
      game().session,
      [
        { type: 'ballInPlay', contact: 'swing', direction: 'left' },
        { type: 'result', eventType: 'field_out', outBy: 'catch' },
        { type: 'ballInPlay', contact: 'swing', fielder: 13 },
        { type: 'result', eventType: 'field_out', outBy: 'catch' }
      ],
      'Fly out to left. Next batter pops out to the second baseman.'
    )
    expect(sentence[0]).deep.include({ fielder: 16 })
    // A runner who tags up to third names no catcher.
    expect(
      playDefaults(
        game({ second: 6 }).session,
        [
          { type: 'ballInPlay', contact: 'swing', direction: 'right' },
          { type: 'result', eventType: 'field_out', outBy: 'catch' },
          { type: 'runnerMovement', runner: 6, to: '3B' }
        ],
        'Fly out to right, the runner tags up to third.'
      )[0]
    ).deep.include({ fielder: 18 })
  })

  it('settles the first batter’s ground out before the next batter’s play', function () {
    const sentence: ScoringAction[] = [
      grounder,
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      { type: 'ballInPlay', contact: 'swing', fielder: 17 },
      { type: 'result', eventType: 'field_out', outBy: 'catch' }
    ]
    const settled = settleBetween(game().session, sentence).actions
    expect(settled[2]).deep.include({
      type: 'runnerMovement',
      runner: BATTER,
      out: true
    })
    const state = settle(
      sayAs(
        'Grounds out to short. Next batter flies out to center.',
        game(),
        ...sentence
      )
    )
    expect(state.session.liveData.linescore.outs).equals(2)
  })

  it('says whose ball it was when a two-batter sentence asks who caught it', function () {
    const fly: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const question = sentenceQuestion(game().session, 'said', [
      { type: 'ballInPlay', contact: 'swing' },
      fly,
      { type: 'ballInPlay', contact: 'swing', fielder: 17 },
      fly
    ])!
    expect(question.question).equals(
      `Who caught ${game().session.gameData.players[BATTER].fullName}'s ball?`
    )
  })

  it('leaves a ball in play with its own result to the next batter', function () {
    const double: ScoringAction = { type: 'result', eventType: 'double' }
    const bip: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: 17
    }
    const fly: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    expect(
      playDefaults(game().session, [double, bip, fly]).map(
        action => action.type
      )
    ).deep.equals(['result', 'ballInPlay', 'result'])
  })

  it('steals one base at a time unless the words say, and picks off the runner on the base named', function () {
    const both = game({ first: 5, second: 6 })
    const home: ScoringAction = {
      type: 'baseRunning',
      kind: 'steal',
      runner: 5,
      to: 'home'
    }
    // "Double steal" sent as the runner on first going home: one base.
    expect(
      stealsByBase(
        both.session,
        [home, { type: 'baseRunning', kind: 'steal', runner: 6, to: '3B' }],
        "It's a double steal."
      )[0]
    ).deep.equals({ type: 'baseRunning', kind: 'steal', runner: 5, to: '2B' })
    // Said, it stands.
    expect(
      stealsByBase(
        game({ first: 5 }).session,
        [{ type: 'baseRunning', kind: 'steal', runner: 5, to: '3B' }],
        'He steals third.'
      )
    ).deep.equals([{ type: 'baseRunning', kind: 'steal', runner: 5, to: '3B' }])
    expect(
      stealsByBase(
        both.session,
        [{ type: 'baseRunning', kind: 'pickoff', runner: 5, to: '2B' }],
        'Picked off at second.'
      )
    ).deep.equals([
      {
        type: 'baseRunning',
        kind: 'pickoff',
        runner: 6,
        to: '2B',
        fielders: [10, 14]
      }
    ])
  })

  it('moves nobody up when the words name the runner or the base', function () {
    const steal: ScoringAction = {
      type: 'baseRunning',
      kind: 'steal',
      runner: 5,
      to: '2B'
    }
    const both = game({ first: 5, second: 6 })
    expect(
      stealsByBase(
        both.session,
        [steal],
        'Ball, the runner on first steals second.'
      )
    ).deep.equals([steal])
    expect(
      stealsByBase(both.session, [steal], 'Ball, and he steals.')
    ).deep.equals([{ type: 'baseRunning', kind: 'steal', runner: 6, to: '3B' }])
  })

  it('keeps a pickoff’s fielders with the runner at the base they were sent for', function () {
    const both = game({ first: 5, second: 6 })
    const question = sentenceQuestion(
      both.session,
      'Picked off, pitcher to shortstop.',
      [
        {
          type: 'baseRunning',
          kind: 'pickoff',
          runner: 5,
          to: '2B',
          fielders: [10, 14]
        }
      ]
    )!
    const [second, first] = question.options!.map(option => option.actions[0])
    expect(second).deep.include({ runner: 6, fielders: [10, 14] })
    expect(first).not.to.have.property('fielders')
  })

  it('asks how a ball in play ended when nothing says', function () {
    const bip: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: SS
    }
    const home: ScoringAction = {
      type: 'runnerMovement',
      runner: 7,
      to: 'home',
      out: true
    }
    const question = sentenceQuestion(
      game({ third: 7 }).session,
      'Ground ball.',
      [bip, home]
    )!
    expect(question.question).equals('What happened on the play?')
    expect(question.options!.map(option => option.label)).deep.equals([
      'Caught for an out',
      'Thrown out',
      "Fielder's choice",
      'Single',
      'Double',
      'Triple',
      'Home run',
      'Reached on an error'
    ])
    expect(question.options![1].actions).deep.equals([
      bip,
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      home
    ])
  })

  it('asks who stole when the words name no base and no runner, and two could have', function () {
    const first: ScoringAction = {
      type: 'baseRunning',
      kind: 'steal',
      runner: 5,
      to: '2B'
    }
    const on = game({ first: 5, third: 7 })
    const question = sentenceQuestion(on.session, 'He steals.', [first])!
    expect(question.question).equals('Who stole?')
    expect(question.options!.map(option => option.actions)).deep.equals([
      [{ type: 'baseRunning', kind: 'steal', runner: 7, to: 'home' }],
      [first],
      [{ type: 'baseRunning', kind: 'steal', runner: 7, to: 'home' }, first]
    ])
    // With its pitch too, the answer keeps the pitch; "the first pitch"
    // names no base.
    const ball: ScoringAction = { type: 'pitch', call: 'B' }
    const withPitch = sentenceQuestion(
      on.session,
      'Ball, and he steals on the first pitch.',
      [ball, first]
    )!
    expect(withPitch.options![1].actions).deep.equals([ball, first])
    // A runner named by number or as the lead runner is named.
    on.session.gameData.players[5].jersey = '2'
    expect(sentenceQuestion(on.session, 'Number two steals.', [first])).equals(
      undefined
    )
    expect(sentenceQuestion(on.session, '#2 steals.', [first])).equals(
      undefined
    )
    expect(
      sentenceQuestion(on.session, 'The lead runner steals.', [first])
    ).equals(undefined)
    // A base or a runner said, a double steal, an answer, or one runner on:
    // nothing to ask.
    expect(sentenceQuestion(on.session, 'He steals second.', [first])).equals(
      undefined
    )
    const name = on.session.gameData.players[5].fullName.split(' ')[0]
    expect(sentenceQuestion(on.session, `${name} steals.`, [first])).equals(
      undefined
    )
    expect(
      sentenceQuestion(on.session, 'Double steal.', [
        first,
        { type: 'baseRunning', kind: 'steal', runner: 7, to: 'home' }
      ])
    ).equals(undefined)
    expect(sentenceQuestion(on.session, 'He steals.', [first], true)).equals(
      undefined
    )
    expect(
      sentenceQuestion(game({ first: 5 }).session, 'He steals.', [first])
    ).equals(undefined)
    // With first and second on, only the lead runner can steal alone.
    const both = sentenceQuestion(
      game({ first: 5, second: 6 }).session,
      'He steals.',
      [first]
    )!
    expect(
      both.options!.map(option => option.label.split(' steals')[0].length > 0)
    ).to.have.length(2)
  })

  it('puts out the runner an answer names, on the base he was picked off', function () {
    const both = game({ first: 5, second: 6 })
    const asked = sayAs(
      'Ball, and he is picked off.',
      both,
      {
        type: 'pitch',
        call: 'B'
      },
      { type: 'baseRunning', kind: 'pickoff', runner: 5 }
    )
    const question = asked.dictationQuestion!
    expect(question.options!.map(option => option.label)).deep.equals([
      'Player 6 picked off second',
      'Player 5 picked off first'
    ])
    const first = settle(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', option: 1 })
    )
    expect(bases(first)).deep.equals([null, 6, null])
    expect(first.session.liveData.linescore.outs).equals(1)
    // The base is the one the fielder who took the throw plays, over the
    // base sent.
    expect(
      stealsByBase(
        both.session,
        [
          {
            type: 'baseRunning',
            kind: 'pickoff',
            runner: 6,
            to: '2B',
            fielders: [10, 12]
          }
        ],
        'The runner on first is picked off, pitcher to first.'
      )
    ).deep.equals([
      {
        type: 'baseRunning',
        kind: 'pickoff',
        runner: 5,
        to: '1B',
        fielders: [10, 12]
      }
    ])
  })

  it('keeps a steal to one base unless the words say the farther one alone', function () {
    const steal = (
      runner: number,
      to: 'home' | '3B' | '2B'
    ): ScoringAction => ({
      type: 'baseRunning',
      kind: 'steal',
      runner,
      to
    })
    expect(
      stealsByBase(
        game({ first: 5 }).session,
        [steal(5, '3B')],
        'He steals second.'
      )
    ).deep.equals([steal(5, '2B')])
    expect(
      stealsByBase(
        game({ first: 5, second: 6 }).session,
        [steal(6, 'home'), steal(5, '3B')],
        'Double steal, runners to second and third.'
      )
    ).deep.equals([steal(6, '3B'), steal(5, '2B')])
    expect(
      stealsByBase(
        game({ first: 5, second: 6 }).session,
        [
          {
            type: 'baseRunning',
            kind: 'caught_stealing',
            runner: 5,
            to: '2B',
            fielders: [11, 14]
          },
          steal(6, 'home')
        ],
        'Double steal, the runner on first is thrown out at second, catcher to short.'
      )[1]
    ).deep.equals(steal(6, '3B'))
    // Home said, from third.
    expect(
      stealsByBase(
        game({ third: 7 }).session,
        [steal(7, 'home')],
        'He steals home.'
      )
    ).deep.equals([steal(7, 'home')])
  })

  it('asks who caught a ball the words give an infielder, and credits the one they give a foul', function () {
    const caught: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const sent = (direction: 'right' | 'center'): ScoringAction => ({
      type: 'ballInPlay',
      contact: 'swing',
      trajectory: 'popup',
      direction
    })
    for (const [words, direction] of [
      ['Pops out to second.', 'right'],
      ['Lines out to third.', 'center'],
      ['Line drive to short, caught.', 'center'],
      [
        'Fly out to shallow center, the second baseman makes a nice catch.',
        'center'
      ],
      ['Fly out to shallow right, the second baseman grabs it.', 'right']
    ] as const)
      expect(
        playDefaults(game().session, [sent(direction), caught], words)[0],
        words
      ).not.to.have.property('fielder')
    const foul: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'result', eventType: 'field_out', foulCaught: true }
    ]
    expect(
      playDefaults(game().session, foul, 'Foul pop to first.')[0]
    ).deep.include({ fielder: 12 })
    expect(
      playDefaults(
        game().session,
        foul,
        'Foul pop to first, the runner tags up and goes to third.'
      )[0]
    ).deep.include({ fielder: 12 })
    // A runner's "to third" is not the foul's side.
    const away = (
      playDefaults(game().session, foul, 'Foul pop out.')[0] as {
        fielder: number
      }
    ).fielder
    expect(
      playDefaults(
        game({ second: 6 }).session,
        foul,
        'Foul pop out, the runner on second tags up to third.'
      )[0]
    ).deep.include({ fielder: away })
  })

  it('keeps each result-first batted ball with its own result', function () {
    const bip = (direction: 'left' | 'center'): ScoringAction => ({
      type: 'ballInPlay',
      contact: 'swing',
      direction,
      ...(direction === 'left' ? { fielder: LF } : {})
    })
    const said: ScoringAction[] = [
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      bip('left'),
      { type: 'result', eventType: 'single' },
      bip('center')
    ]
    expect(
      playDefaults(game().session, said).map(action =>
        action.type === 'result' ? action.eventType : action.type
      )
    ).deep.equals(['ballInPlay', 'field_out', 'ballInPlay', 'single'])
    const state = settle(
      sayAs('Fly out to left. Next batter singles to center.', game(), ...said)
    )
    expect(state.dictationQuestion).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
  })

  it('puts the batter out on a ground out that moved a runner up, whenever his out is said', function () {
    const toSecond: ScoringAction = {
      type: 'runnerMovement',
      runner: 5,
      to: '2B'
    }
    const thrown: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'throw'
    }
    for (const said of [
      [grounder, thrown, toSecond],
      [
        grounder,
        thrown,
        toSecond,
        { type: 'runnerMovement', runner: BATTER, to: '1B', out: true }
      ]
    ] as ScoringAction[][]) {
      const state = settle(
        sayAs(
          'Ground out to short, the runner moves up to second.',
          game({ first: 5 }),
          ...said
        )
      )
      expect(state.dictation?.problem).equals(undefined)
      expect(state.session.liveData.linescore.outs).equals(1)
      expect(bases(state)).deep.equals([null, 5, null])
      nothingToTap(state)
    }
  })

  it('takes a runner said to reach the base the hit already gave him', function () {
    const state = settle(
      sayAs(
        'Single to left, the runner goes to third. Next batter singles to left, runner scores.',
        game({ second: 7 }),
        { type: 'ballInPlay', contact: 'swing', fielder: LF },
        { type: 'result', eventType: 'single' },
        { type: 'runnerMovement', runner: 7, to: '3B' },
        { type: 'ballInPlay', contact: 'swing', fielder: LF },
        { type: 'result', eventType: 'single' },
        { type: 'runnerMovement', runner: 7, to: 'home' }
      )
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(bases(state)).deep.equals([2, BATTER, null])
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
  })

  it('asks what a first batter’s play needs before the next batter’s, answered as the whole sentence', function () {
    const single: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', fielder: LF },
      { type: 'result', eventType: 'single' }
    ]
    const asked = sayAs(
      "Ground ball to short, he reaches on a fielder's choice. Next batter singles to left.",
      game({ first: 5, second: 6 }),
      grounder,
      choice,
      ...single
    )
    expect(asked.dictation?.problem).equals(undefined)
    expect(asked.dictationQuestion?.question).equals(
      "Which runners were out on the fielder's choice?"
    )
    const answered = settle(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', picks: [0] })
    )
    expect(answered.dictation?.problem).equals(undefined)
    expect(answered.session.liveData.linescore.outs).equals(1)
    expect(answered.past).to.have.length(1)
    const error = sayAs(
      'He reaches on an error. Next batter singles to left.',
      game(),
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'result', eventType: 'field_error' },
      ...single
    )
    expect(error.dictationQuestion?.question).equals('Who made the error?')
    const charged = settle(
      scoringReducer(error, { type: 'DICTATION_ANSWER', option: 5 })
    )
    expect(charged.dictation?.problem).equals(undefined)
    expect(bases(charged)[0]).not.equals(null)
    expect(bases(charged)[1]).not.equals(null)
  })

  it('splits a steal of home into a steal of the next base and the run the words say scored', function () {
    const steal = (
      runner: number,
      to: '2B' | '3B' | 'home'
    ): ScoringAction => ({
      type: 'baseRunning',
      kind: 'steal',
      runner,
      to
    })
    const home: ScoringAction = {
      type: 'runnerMovement',
      runner: 6,
      to: 'home'
    }
    const scores = 'He steals, and scores when the throw gets away.'
    const second = game({ second: 6 })
    expect(
      stealsByBase(second.session, [steal(6, 'home')], scores)
    ).deep.equals([steal(6, '3B'), home])
    const state = settle(sayAs(scores, second, steal(6, 'home')))
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
    expect(state.log[0]).deep.equals(steal(6, '3B'))
    // Sent right, it is left as it is: no second run.
    expect(
      stealsByBase(second.session, [steal(6, '3B'), home], scores)
    ).deep.equals([steal(6, '3B'), home])
    // Only the runner's own words: another runner's score, one said not to
    // have scored, and one out trying are no run.
    const pair = game({ second: 6, third: 7 })
    expect(
      stealsByBase(
        pair.session,
        [steal(7, 'home'), steal(6, 'home')],
        'Double steal, the runner on third scores.'
      )
    ).deep.equals([steal(7, 'home'), steal(6, '3B')])
    for (const words of [
      'He steals, but does not score.',
      'He steals third, but is thrown out trying to score on the overthrow.'
    ])
      expect(
        stealsByBase(second.session, [steal(6, 'home')], words),
        words
      ).deep.equals([steal(6, '3B')])
    expect(
      stealsByBase(
        second.session,
        [steal(6, 'home')],
        'He steals, and races home when the throw gets away.'
      )
    ).deep.equals([steal(6, '3B'), home])
    // Another runner's part between commas is his, not the whole sentence.
    const named = game({ first: 5, second: 6 })
    named.session.gameData.players[5].firstName = 'Sub'
    named.session.gameData.players[6].firstName = 'Bench'
    expect(
      stealsByBase(
        named.session,
        [steal(6, 'home'), steal(5, '2B')],
        'Double steal, Sub takes second, Bench scores on the throw.'
      )
    ).deep.equals([steal(6, '3B'), home, steal(5, '2B')])
    // A part is about the runner it names first.
    expect(
      stealsByBase(
        pair.session,
        [steal(7, 'home'), steal(6, 'home')],
        'Double steal, the runner on second scores right behind the runner on third.'
      )
    ).deep.equals([
      steal(7, 'home'),
      steal(6, '3B'),
      { type: 'runnerMovement', runner: 6, to: 'home' }
    ])
    // Words before any runner is named are the stealing runner's; another
    // runner's piece is his.
    const firstAndSecond = game({ first: 5, second: 6 })
    for (const words of [
      'He steals third and scores on the throw while the runner on first holds.',
      'Double steal, the runner on first takes second as the runner on second scores on the throw.'
    ])
      expect(
        stealsByBase(
          firstAndSecond.session,
          [steal(6, 'home'), steal(5, '2B')],
          words
        ),
        words
      ).deep.equals([steal(6, '3B'), home, steal(5, '2B')])
    expect(
      stealsByBase(
        pair.session,
        [steal(7, 'home'), steal(6, 'home')],
        'Double steal, the runner on second stops at third as the runner on third scores.'
      )
    ).deep.equals([steal(7, 'home'), steal(6, '3B')])
    // Only a "not" or "trying to" about scoring takes the run away.
    for (const words of [
      "He steals third and scores when the third baseman can't handle the throw.",
      "He steals third and scores when the throw isn't caught.",
      'He tries to steal third, the throw gets away, he scores.',
      'He steals third, the throw gets away, he scores.'
    ])
      expect(
        stealsByBase(second.session, [steal(6, 'home')], words),
        words
      ).deep.equals([steal(6, '3B'), home])
    // Nothing said of a run: the steal of third alone.
    expect(
      stealsByBase(second.session, [steal(6, 'home')], 'He steals.')
    ).deep.equals([steal(6, '3B')])
    // From third, a steal of home.
    expect(
      stealsByBase(
        game({ third: 7 }).session,
        [steal(7, 'home')],
        'He steals home.'
      )
    ).deep.equals([steal(7, 'home')])
  })

  it('reads a steal’s bases from its own words, not another runner’s or the throw’s', function () {
    const steal = (
      runner: number,
      to: '2B' | '3B' | 'home'
    ): ScoringAction => ({
      type: 'baseRunning',
      kind: 'steal',
      runner,
      to
    })
    expect(
      stealsByBase(
        game({ first: 5, third: 7 }).session,
        [steal(7, 'home'), steal(5, '3B')],
        'Double steal, the runner on third steals home.'
      )
    ).deep.equals([steal(7, 'home'), steal(5, '2B')])
    const both = game({ first: 5, second: 6 })
    const late = 'Double steal, and the throw to third is late.'
    expect(
      stealsByBase(both.session, [steal(6, 'home'), steal(5, '3B')], late)
    ).deep.equals([steal(6, '3B'), steal(5, '2B')])
    const state = settle(sayAs(late, both, steal(6, 'home'), steal(5, '3B')))
    expect(state.dictation?.problem).equals(undefined)
    expect(bases(state)).deep.equals([null, 5, 6])
    // Another runner's "steals third" does not stretch this runner's steal.
    expect(
      stealsByBase(
        game({ first: 5, second: 6 }).session,
        [steal(6, 'home'), steal(5, '3B')],
        'Double steal, the runner on first takes off as the runner on second steals third.'
      )
    ).deep.equals([steal(6, '3B'), steal(5, '2B')])
    // Another runner by his base in other words is still another runner's.
    for (const words of [
      'Double steal, the runner from third steals home.',
      'Double steal, the runner at 3rd steals home.'
    ])
      expect(
        stealsByBase(
          game({ first: 5, third: 7 }).session,
          [steal(7, 'home'), steal(5, '3B')],
          words
        ),
        words
      ).deep.equals([steal(7, 'home'), steal(5, '2B')])
    // The base a throw went to is not the steal's; other steal words count;
    // never three bases.
    for (const words of [
      'He steals third without a throw.',
      'He swipes third.',
      'Stolen base, third.'
    ])
      expect(
        stealsByBase(game({ first: 5 }).session, [steal(5, '3B')], words),
        words
      ).deep.equals([steal(5, '3B')])
    expect(
      stealsByBase(
        game({ first: 5 }).session,
        [steal(5, 'home')],
        'He steals home.'
      )
    ).deep.equals([steal(5, '2B')])
    // Only the throw's own base is taken out, up to a comma.
    expect(
      stealsByBase(
        game({ first: 5 }).session,
        [steal(5, '3B')],
        'The throw is late, he slides in safe at third, stolen base.'
      )
    ).deep.equals([steal(5, '3B')])
    for (const words of [
      'Double steal, the kid on third steals home.',
      'Double steal, the runner over at third steals home.'
    ])
      expect(
        stealsByBase(
          game({ first: 5, third: 7 }).session,
          [steal(7, 'home'), steal(5, '3B')],
          words
        ),
        words
      ).deep.equals([steal(7, 'home'), steal(5, '2B')])
    // A runner's own words still say how far he went.
    expect(
      stealsByBase(
        game({ first: 5 }).session,
        [steal(5, '3B')],
        'The runner on first steals third.'
      )
    ).deep.equals([steal(5, '3B')])
  })

  it('reads a caught foul’s side only from words said of the foul', function () {
    const righty = (bases: { second?: number } = {}): ScoringState => {
      const state = game(bases)
      state.session.liveData.plays.currentPlay!.matchup.batSide = { code: 'R' }
      return state
    }
    const foul: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'result', eventType: 'field_out', foulCaught: true }
    ]
    const caughtBy = (words: string, bases = {}): unknown =>
      (
        playDefaults(righty(bases).session, foul, words)[0] as {
          fielder?: number
        }
      ).fielder
    expect(
      caughtBy('The runner on second tags up to third on the foul pop out.', {
        second: 6
      })
    ).equals(12)
    expect(
      caughtBy('Foul out and the runner goes to third.', { second: 6 })
    ).equals(12)
    expect(caughtBy('Foul pop to third.')).equals(15)
    expect(caughtBy('Foul ball down the third base line, caught.')).equals(15)
    expect(caughtBy('Fouled out near third.')).equals(15)
    expect(caughtBy('Foul pop-up to first.')).equals(12)
    // A runner's "to third" after "he", a name or a runner's verb is not the
    // foul's, with or without a comma.
    const runnerOn = righty({ second: 6 })
    runnerOn.session.gameData.players[6].firstName = 'Bench'
    for (const words of [
      'On the foul out he tags up to third.',
      'Foul out then Bench goes to third.',
      'Foul pop out, tagging up to third.',
      'Foul out, the throw to third is late.',
      'Foul out, sliding in safe at third.',
      'Foul out, over to third he goes.'
    ])
      expect(
        (playDefaults(runnerOn.session, foul, words)[0] as { fielder?: number })
          .fielder,
        words
      ).equals(12)
    for (const words of [
      'Foul pop, near third, caught.',
      'Foul pop, over by third, caught.',
      'He fouled out, caught near third.',
      'He fouls out to third.',
      'Foul pop fly to third.',
      'Foul popout to third.',
      'He pops out in foul territory near third.',
      'Foul ball caught by the third baseman.'
    ])
      expect(caughtBy(words), words).equals(15)
  })

  it('leaves a play that needs nothing as it is', function () {
    const sentence: ScoringAction[] = [{ type: 'pitch', call: 'B' }]
    expect(completeSentence(game().session, sentence)).deep.equals({
      actions: sentence
    })
  })

  it('reads an answer into the whole sentence it comes to', function () {
    const pick: DictationQuestion = {
      transcript: 't',
      question: 'q',
      pick: {
        choices: [
          { label: 'a', actions: [{ type: 'pitch', call: 'B' }] },
          { label: 'b', actions: [{ type: 'pitch', call: 'C' }] }
        ],
        before: [{ type: 'pitch', call: 'S' }],
        none: [{ type: 'pitch', call: 'F' }]
      }
    }
    expect(
      answerOf(pick, { picks: [1, 0, 1, -1] })!.map(a =>
        a.type === 'pitch' ? a.call : ''
      )
    ).deep.equals(['S', 'B', 'C'])
    expect(answerOf(pick, { picks: [] })!.length).equals(2)
    expect(answerOf(pick, { option: 0 })).equals(undefined)
    expect(answerOf({ transcript: 't', question: 'q' }, { picks: [] })).equals(
      undefined
    )
  })
})

describe('a dictated throw credits the fielder who covered the base', function () {
  const PITCHER = 10
  const CATCHER = 11
  const CF = 17
  const RF = 18
  const RUNNER = 5
  function credits(state: ScoringState): string[] {
    const { allPlays, currentPlay } = state.session.liveData.plays
    const play =
      (currentPlay?.runners.length ?? 0) > 0 ? currentPlay : allPlays.at(-1)
    return (play?.runners ?? [])
      .flatMap(runner =>
        (runner.credits ?? []).map(c => `${c.credit} ${c.player?.id}`)
      )
      .sort()
  }
  const outAt = (
    runner: number,
    to: '1B' | '2B' | '3B' | 'home',
    fielders?: number[]
  ): ScoringAction => ({
    type: 'runnerMovement',
    runner,
    to,
    out: true,
    ...(fielders == null ? {} : { fielders })
  })

  it('credits the second baseman when the third baseman fields, and the shortstop when the first baseman does', function () {
    const fromThird = settle(
      sayAs(
        'Ground ball to third. The runner is out at second, safe at first.',
        game({ first: RUNNER }),
        { ...grounder, fielder: THIRD_BASEMAN },
        choice,
        outAt(RUNNER, '2B')
      )
    )
    expect(credits(fromThird)).deep.equals(
      [
        `f_assist ${THIRD_BASEMAN}`,
        `f_putout ${SECOND_BASEMAN}`,
        `f_fielded_ball ${THIRD_BASEMAN}`
      ].sort()
    )
    const fromFirst = settle(
      sayAs(
        'Ground ball to first. The runner is out at second, safe at first.',
        game({ first: RUNNER }),
        { ...grounder, fielder: FIRST_BASEMAN },
        choice,
        outAt(RUNNER, '2B')
      )
    )
    expect(credits(fromFirst)).deep.equals(
      [
        `f_assist ${FIRST_BASEMAN}`,
        `f_putout ${SS}`,
        `f_fielded_ball ${FIRST_BASEMAN}`
      ].sort()
    )
    // A chain the model sent is kept, including one the cover rule would not choose.
    const sent = playDefaults(
      game({ first: RUNNER }).session,
      [
        { ...grounder, fielder: THIRD_BASEMAN },
        choice,
        outAt(RUNNER, '2B', [THIRD_BASEMAN, SS])
      ],
      'Ground ball to third, out at second to the shortstop.'
    )
    expect(sent.find(action => action.type === 'runnerMovement')).deep.include({
      fielders: [THIRD_BASEMAN, SS]
    })
  })

  it('credits a player the scorer named at second ahead of the cover', function () {
    const named = game({ first: RUNNER })
    named.session.gameData.players[SECOND_BASEMAN].fullName = 'Fari Cole'
    const toFari = settle(
      sayAs(
        'Ground ball to first, throw to second to Fari, safe at first.',
        named,
        { ...grounder, fielder: FIRST_BASEMAN },
        choice,
        outAt(RUNNER, '2B')
      )
    )
    expect(credits(toFari)).to.include(`f_putout ${SECOND_BASEMAN}`)
    expect(credits(toFari)).to.not.include(`f_putout ${SS}`)
    const john = game({ first: RUNNER })
    john.session.gameData.players[SS].fullName = 'John Hale'
    const threwOn = settle(
      sayAs(
        "Ground ball to third, out at second, but John's throw to first is late.",
        john,
        { ...grounder, fielder: THIRD_BASEMAN },
        choice,
        outAt(RUNNER, '2B')
      )
    )
    expect(credits(threwOn)).to.include(`f_putout ${SS}`)
    expect(credits(threwOn)).to.not.include(`f_putout ${SECOND_BASEMAN}`)
  })

  it('credits the infielder a ground ball was hit to when the play left him off', function () {
    const third = settle(
      sayAs(
        'Grounder to third, thrown out at first.',
        game(),
        { type: 'ballInPlay', contact: 'swing', trajectory: 'ground_ball' },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      )
    )
    expect(credits(third)).deep.equals(
      [`f_assist ${THIRD_BASEMAN}`, `f_putout ${FIRST_BASEMAN}`].sort()
    )
    const short = settle(
      sayAs(
        'Sacrifice bunt to the shortstop, thrown out at first.',
        game(),
        { type: 'ballInPlay', contact: 'bunt', trajectory: 'ground_ball' },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      )
    )
    expect(credits(short)).deep.equals(
      [`f_assist ${SS}`, `f_putout ${FIRST_BASEMAN}`].sort()
    )
  })

  it('credits the center fielder for a gap unless the scorer named someone', function () {
    const caught: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const gap = (fielder: number): ScoringAction => ({
      type: 'ballInPlay',
      contact: 'swing',
      trajectory: 'popup',
      direction: 'right_center',
      fielder
    })
    expect(
      playDefaults(
        game().session,
        [gap(RF), caught],
        'Pop fly to right center, caught.'
      )[0]
    ).deep.include({ fielder: CF })
    const william = game()
    william.session.gameData.players[RF].fullName = 'William Park'
    expect(
      playDefaults(
        william.session,
        [gap(RF), caught],
        'Pop fly to right center, William catches it.'
      )[0]
    ).deep.include({ fielder: RF })
  })

  it('credits the fielder who caught the fly and the one who took the throw, second included', function () {
    const fly = (fielder: number): ScoringAction => ({
      type: 'ballInPlay',
      contact: 'swing',
      trajectory: 'popup',
      fielder
    })
    const caught: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const fromLeft = settle(
      sayAs(
        'Pop fly to left, the runner tags and is thrown out at second.',
        game({ first: RUNNER }),
        fly(LF),
        caught,
        outAt(RUNNER, '2B')
      )
    )
    expect(credits(fromLeft)).deep.equals(
      [`f_putout ${LF}`, `f_assist ${LF}`, `f_putout ${SS}`].sort()
    )
    const fromThird = settle(
      sayAs(
        'Pop up to third, the runner tags and is thrown out at second.',
        game({ first: RUNNER }),
        fly(THIRD_BASEMAN),
        caught,
        outAt(RUNNER, '2B')
      )
    )
    expect(credits(fromThird)).deep.equals(
      [
        `f_putout ${THIRD_BASEMAN}`,
        `f_assist ${THIRD_BASEMAN}`,
        `f_putout ${SECOND_BASEMAN}`
      ].sort()
    )
  })

  it('credits the outfielder for the direction on a hit, and the infielder at the base', function () {
    const state = settle(
      sayAs(
        'Single to right center, the runner is thrown out at second.',
        game({ first: RUNNER }),
        {
          type: 'ballInPlay',
          contact: 'swing',
          direction: 'right_center',
          fielder: RF
        },
        { type: 'result', eventType: 'single' },
        outAt(RUNNER, '2B')
      )
    )
    expect(credits(state)).to.include(`f_assist ${CF}`)
    expect(credits(state)).to.include(`f_putout ${SS}`)
    expect(credits(state)).to.not.include(`f_putout ${CF}`)
    expect(credits(state)).to.not.include(`f_assist ${RF}`)
  })

  it('credits a caught stealing to the catcher and the fielder at the base', function () {
    const third = settle(
      sayAs('He is thrown out at third.', game({ second: 6 }), {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 6,
        to: '3B'
      })
    )
    expect(credits(third)).deep.equals(
      [`f_assist ${CATCHER}`, `f_putout ${THIRD_BASEMAN}`].sort()
    )
    const second = settle(
      sayAs('Caught stealing at second.', game({ first: RUNNER }), {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: RUNNER,
        to: '2B'
      })
    )
    expect(credits(second)).deep.equals(
      [`f_assist ${CATCHER}`, `f_putout ${SS}`].sort()
    )
  })

  it('credits a pickoff that gets the runner to the pitcher, and a safe one to nobody', function () {
    const out = settle(
      sayAs('Picked him off at first.', game({ first: RUNNER }), {
        type: 'baseRunning',
        kind: 'pickoff',
        runner: RUNNER,
        to: '1B'
      })
    )
    expect(credits(out)).deep.equals(
      [`f_assist ${PITCHER}`, `f_putout ${FIRST_BASEMAN}`].sort()
    )
    const snap = settle(
      sayAs('The catcher picks him off at first.', game({ first: RUNNER }), {
        type: 'baseRunning',
        kind: 'pickoff',
        runner: RUNNER,
        to: '1B'
      })
    )
    expect(credits(snap)).deep.equals(
      [`f_assist ${CATCHER}`, `f_putout ${FIRST_BASEMAN}`].sort()
    )
    const safe = settle(
      sayAs('Pickoff attempt at first, safe.', game({ first: RUNNER }), {
        type: 'baseRunning',
        kind: 'pickoff_safe',
        runner: RUNNER,
        to: '1B'
      })
    )
    expect(
      credits(safe).filter(
        line => line.startsWith('f_assist') || line.startsWith('f_putout')
      )
    ).deep.equals([])
  })
})

describe('a dictated double play', function () {
  const RUNNER = 5
  const thrown: ScoringAction = {
    type: 'result',
    eventType: 'field_out',
    outBy: 'throw'
  }
  const to = (fielder: number): ScoringAction => ({ ...grounder, fielder })
  function credits(state: ScoringState): string[] {
    // The play just dictated: still open while a runner stays on, or else
    // the last one closed.
    const { allPlays, currentPlay } = state.session.liveData.plays
    const play =
      (currentPlay?.runners.length ?? 0) > 0 ? currentPlay : allPlays.at(-1)
    return (play?.runners ?? [])
      .flatMap(runner =>
        (runner.credits ?? []).map(c => `${c.credit} ${c.player?.id}`)
      )
      .sort()
  }
  function turned(
    transcript: string,
    bases: { first?: number; second?: number; third?: number },
    ...actions: ScoringAction[]
  ): ScoringState {
    return settle(sayAs(transcript, game(bases), ...actions))
  }
  /** A double play's credits, in the order `credits` lists them. */
  const dp = (lead: number, pivot: number, end = FIRST_BASEMAN): string[] =>
    (lead === pivot
      ? [`f_putout ${pivot}`, `f_assist ${pivot}`, `f_putout ${end}`]
      : [
          `f_assist ${lead}`,
          `f_putout ${pivot}`,
          `f_assist ${pivot}`,
          `f_putout ${end}`
        ]
    ).sort()

  it('reads the position numbers said, over the fielders the model sent', function () {
    for (const words of [
      'Six four three double play.',
      '6-4-3 double play.',
      '643 double play.',
      'Six to four to three, double play.'
    ]) {
      // Grok 4.3's shape: the runner's out, and the batter's left out.
      const state = turned(
        words,
        { first: RUNNER },
        to(SECOND_BASEMAN),
        thrown,
        {
          type: 'runnerMovement',
          runner: RUNNER,
          to: '2B',
          out: true,
          fielders: [SS]
        }
      )
      expect(state.session.liveData.linescore.outs, words).equals(2)
      expect(bases(state), words).deep.equals([null, null, null])
      expect(credits(state), words).deep.equals(dp(SS, SECOND_BASEMAN))
      nothingToTap(state)
    }
  })

  it('reads two numbers right before the double play: the shortstop unassisted, then to first', function () {
    const state = turned(
      'Six-three double play.',
      { first: RUNNER },
      to(SS),
      thrown
    )
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(credits(state)).deep.equals(dp(SS, SS))
  })

  it('credits the fielders said by where the ball went, the cover at second by rule', function () {
    for (const [fielder, pivot] of [
      [SS, SECOND_BASEMAN],
      [THIRD_BASEMAN, SECOND_BASEMAN],
      [SECOND_BASEMAN, SS],
      [10, SS]
    ]) {
      const state = turned(
        'Ground ball, double play.',
        { first: RUNNER },
        to(fielder),
        thrown
      )
      expect(state.session.liveData.linescore.outs, String(fielder)).equals(2)
      expect(credits(state), String(fielder)).deep.equals(dp(fielder, pivot))
    }
    // 3-6-3: the first baseman starts it and takes the throw back.
    const first = turned(
      'He fields it and they turn two.',
      { first: RUNNER },
      to(FIRST_BASEMAN),
      thrown
    )
    expect(credits(first)).deep.equals(dp(FIRST_BASEMAN, SS))
  })

  it('puts the forced runner out however Claude sent him, and keeps its chain', function () {
    const chain = [SECOND_BASEMAN, SS, FIRST_BASEMAN]
    for (const shape of [
      [{ type: 'runnerMovement', runner: RUNNER, to: 'home', fielders: chain }],
      [
        { type: 'runnerMovement', runner: RUNNER, to: 'home', fielders: chain },
        {
          type: 'runnerMovement',
          runner: BATTER,
          to: '1B',
          out: true,
          fielders: chain
        }
      ],
      [
        {
          type: 'runnerMovement',
          runner: RUNNER,
          to: 'home',
          fielders: [SECOND_BASEMAN, SS]
        },
        {
          type: 'runnerMovement',
          runner: BATTER,
          to: '1B',
          fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
        }
      ]
    ] as ScoringAction[][]) {
      const state = turned(
        'Ground ball to second, they turn two.',
        { first: RUNNER },
        to(SECOND_BASEMAN),
        thrown,
        ...shape
      )
      expect(state.session.liveData.linescore.outs).equals(2)
      expect(state.session.liveData.linescore.teams.away.runs).equals(0)
      expect(credits(state)).deep.equals(dp(SECOND_BASEMAN, SS))
    }
  })

  it('replaces chains that could not be one double play', function () {
    const out = (
      runner: number,
      to: '1B' | '2B',
      fielders: number[]
    ): ScoringAction => ({
      type: 'runnerMovement',
      runner,
      to,
      out: true,
      fielders
    })
    for (const [fielder, shape, lead, pivot] of [
      // Claude: the first baseman taking the throw at second.
      [
        SECOND_BASEMAN,
        [
          out(RUNNER, '2B', [SECOND_BASEMAN, FIRST_BASEMAN]),
          out(BATTER, '1B', [FIRST_BASEMAN])
        ],
        SECOND_BASEMAN,
        SS
      ],
      // Claude: the throw to first not from the pivot.
      [
        SECOND_BASEMAN,
        [
          out(RUNNER, '2B', [SECOND_BASEMAN, SS]),
          out(BATTER, '1B', [SECOND_BASEMAN, FIRST_BASEMAN])
        ],
        SECOND_BASEMAN,
        SS
      ],
      [
        SS,
        [
          out(RUNNER, '2B', [SS, SECOND_BASEMAN]),
          out(BATTER, '1B', [SS, FIRST_BASEMAN])
        ],
        SS,
        SECOND_BASEMAN
      ],
      // Grok 4.3: the shortstop named on both outs.
      [
        SS,
        [out(RUNNER, '2B', [SS]), out(BATTER, '1B', [SS])],
        SS,
        SECOND_BASEMAN
      ],
      // Sol: the second baseman named alone, then to first.
      [
        SECOND_BASEMAN,
        [
          out(RUNNER, '2B', [SECOND_BASEMAN]),
          out(BATTER, '1B', [SECOND_BASEMAN, FIRST_BASEMAN])
        ],
        SECOND_BASEMAN,
        SS
      ]
    ] as Array<[number, ScoringAction[], number, number]>) {
      const state = turned(
        'They turn two.',
        { first: RUNNER },
        to(fielder),
        thrown,
        ...shape
      )
      expect(state.session.liveData.linescore.outs).equals(2)
      expect(credits(state), JSON.stringify(shape)).deep.equals(dp(lead, pivot))
    }
  })

  it('reads the fielder who fielded it, sent alone on the runner’s out, as the usual double play, unless he took the base himself', function () {
    const sent: ScoringAction = {
      type: 'runnerMovement',
      runner: RUNNER,
      to: '2B',
      out: true,
      fielders: [SS]
    }
    const usual = turned(
      'The shortstop fields it, double play.',
      { first: RUNNER },
      to(SS),
      thrown,
      sent
    )
    expect(credits(usual)).deep.equals(dp(SS, SECOND_BASEMAN))
    const himself = turned(
      'The shortstop steps on second and throws to first, double play.',
      { first: RUNNER },
      to(SS),
      thrown,
      sent
    )
    expect(credits(himself)).deep.equals(dp(SS, SS))
  })

  it('keeps two outs the model chained as one double play, and a run that scored', function () {
    const chained = turned(
      'The third baseman throws to the shortstop, who turns two.',
      { first: RUNNER },
      to(THIRD_BASEMAN),
      thrown,
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '2B',
        out: true,
        fielders: [THIRD_BASEMAN, SS]
      },
      {
        type: 'runnerMovement',
        runner: BATTER,
        to: '1B',
        out: true,
        fielders: [SS, FIRST_BASEMAN]
      }
    )
    expect(credits(chained)).deep.equals(dp(THIRD_BASEMAN, SS))
    const scored = turned(
      'Ground ball to second, they turn two, the run scores.',
      { first: RUNNER, third: 7 },
      to(SECOND_BASEMAN),
      thrown,
      { type: 'runnerMovement', runner: 7, to: 'home' }
    )
    expect(scored.session.liveData.linescore.outs).equals(2)
    expect(scored.session.liveData.linescore.teams.away.runs).equals(1)
    expect(credits(scored)).deep.equals(dp(SECOND_BASEMAN, SS))
  })

  it('takes the throw home to the catcher when the runner put out was at home', function () {
    const state = turned(
      'Ground ball to short, home to first, double play.',
      { third: 7 },
      to(SS),
      thrown,
      { type: 'runnerMovement', runner: 7, to: 'home', out: true }
    )
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(state.session.liveData.linescore.teams.away.runs).equals(0)
    expect(credits(state)).deep.equals(dp(SS, 11))
  })

  it('leaves a double play the words say did not happen a fielder’s choice', function () {
    const choiceOut: ScoringAction = {
      type: 'runnerMovement',
      runner: RUNNER,
      to: '2B',
      out: true,
      fielders: [SS, SECOND_BASEMAN]
    }
    for (const words of [
      'Ground ball to short, they couldn’t turn two, the runner is out at second and the batter is safe at first.',
      'Force out at second, no double play.',
      'Six four, they try to turn two but the batter beats the throw.'
    ]) {
      const state = turned(words, { first: RUNNER }, to(SS), choice, choiceOut)
      expect(state.session.liveData.linescore.outs, words).equals(1)
      expect(bases(state), words).deep.equals([BATTER, null, null])
    }
  })

  it('makes a runner out and the batter safe, as the words say, a fielder’s choice', function () {
    const state = turned(
      'Force out at second, no double play.',
      { first: RUNNER },
      to(SS),
      thrown,
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '2B',
        out: true,
        fielders: [SECOND_BASEMAN]
      }
    )
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(bases(state)).deep.equals([BATTER, null, null])
  })

  it('makes up no fielders the words do not name, however the model chains them', function () {
    const state = turned(
      'Ground ball to the first baseman, he throws to second and gets the return throw, double play.',
      { first: RUNNER },
      to(FIRST_BASEMAN),
      thrown,
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '2B',
        out: true,
        fielders: [FIRST_BASEMAN, SECOND_BASEMAN]
      },
      {
        type: 'runnerMovement',
        runner: BATTER,
        to: '1B',
        out: true,
        fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
      }
    )
    expect(credits(state)).deep.equals(dp(FIRST_BASEMAN, SS))
  })

  it('is a double play said with "go for", "try to" or "almost beat the throw"', function () {
    const both: ScoringAction[] = [
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '2B',
        out: true,
        fielders: [SS, SECOND_BASEMAN]
      },
      {
        type: 'runnerMovement',
        runner: BATTER,
        to: '1B',
        out: true,
        fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
      }
    ]
    for (const words of [
      'Ground ball to short, they go for the double play and get it.',
      'Ground ball to short, they try to turn two and they get both.',
      'Six four three double play, the batter almost beat the throw.',
      'Ground ball to short not even close double play'
    ]) {
      const state = turned(words, { first: RUNNER }, to(SS), thrown, ...both)
      expect(state.session.liveData.linescore.outs, words).equals(2)
      expect(credits(state), words).deep.equals(dp(SS, SECOND_BASEMAN))
    }
  })

  it('does not read a runner beating the throw home as the batter safe', function () {
    const home = turned(
      'Fly out to center, the runner on third tags and beats the throw home, and the runner on second is thrown out at third.',
      { second: 6, third: 7 },
      {
        type: 'ballInPlay',
        contact: 'swing',
        trajectory: 'fly_ball',
        fielder: 17
      },
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      { type: 'runnerMovement', runner: 7, to: 'home' },
      {
        type: 'runnerMovement',
        runner: 6,
        to: '3B',
        out: true,
        fielders: [17, THIRD_BASEMAN]
      }
    )
    expect(home.session.liveData.linescore.outs).equals(2)
    expect(home.session.liveData.linescore.teams.away.runs).equals(1)
  })

  it('reads the chain on a chopper and a ball down the line', function () {
    for (const [words, fielder, trajectory, lead] of [
      ['Chopper to short, six four three double play.', SS, 'chopper', SS],
      [
        'Hard ground ball down the third base line, five four three double play.',
        THIRD_BASEMAN,
        'ground_ball',
        THIRD_BASEMAN
      ]
    ] as const) {
      const state = turned(
        words,
        { first: RUNNER },
        { type: 'ballInPlay', contact: 'swing', trajectory, fielder },
        thrown,
        {
          type: 'runnerMovement',
          runner: RUNNER,
          to: '2B',
          out: true,
          fielders: [FIRST_BASEMAN]
        }
      )
      expect(state.session.liveData.linescore.outs, words).equals(2)
      expect(credits(state), words).deep.equals(dp(lead, SECOND_BASEMAN))
    }
  })

  it('credits the fielders the words name taking the throws, over the chains Claude sent', function () {
    const out = (
      runner: number,
      to: '1B' | '2B',
      fielders: number[]
    ): ScoringAction => ({
      type: 'runnerMovement',
      runner,
      to,
      out: true,
      fielders
    })
    for (const [words, fielder, shape, expected] of [
      [
        'Ground ball to third, he throws to the shortstop covering second, on to first, double play.',
        THIRD_BASEMAN,
        [
          out(RUNNER, '2B', [SS, FIRST_BASEMAN]),
          out(BATTER, '1B', [FIRST_BASEMAN])
        ],
        dp(THIRD_BASEMAN, SS)
      ],
      [
        'Comebacker, he throws to the second baseman, on to first, double play.',
        10,
        [
          out(RUNNER, '2B', [SECOND_BASEMAN, FIRST_BASEMAN]),
          out(BATTER, '1B', [FIRST_BASEMAN])
        ],
        dp(10, SECOND_BASEMAN)
      ],
      [
        'Ground ball to first, he throws to second, the pitcher covers first, double play.',
        FIRST_BASEMAN,
        [
          out(RUNNER, '2B', [FIRST_BASEMAN, SECOND_BASEMAN]),
          out(BATTER, '1B', [SECOND_BASEMAN, 10])
        ],
        dp(FIRST_BASEMAN, SS, 10)
      ],
      [
        'Ground ball to the first baseman, he throws to the shortstop, back to the first baseman, double play.',
        FIRST_BASEMAN,
        [],
        dp(FIRST_BASEMAN, SS)
      ]
    ] as Array<[string, number, ScoringAction[], string[]]>) {
      const state = turned(
        words,
        { first: RUNNER },
        to(fielder),
        thrown,
        ...shape
      )
      expect(state.session.liveData.linescore.outs, words).equals(2)
      expect(credits(state), words).deep.equals(expected)
    }
  })

  it('keeps the chain the model sent when the words account for every fielder in it', function () {
    const out = (
      runner: number,
      to: '1B' | '2B',
      fielders: number[]
    ): ScoringAction => ({
      type: 'runnerMovement',
      runner,
      to,
      out: true,
      fielders
    })
    const covering = turned(
      'Ground ball to third, he throws to the shortstop covering second, on to first, double play.',
      { first: RUNNER },
      to(THIRD_BASEMAN),
      thrown,
      out(RUNNER, '2B', [THIRD_BASEMAN, SS]),
      out(BATTER, '1B', [SS, FIRST_BASEMAN])
    )
    expect(credits(covering)).deep.equals(dp(THIRD_BASEMAN, SS))
    const pitcher = turned(
      'Ground ball to first, he throws to second, the pitcher covers first, double play.',
      { first: RUNNER },
      to(FIRST_BASEMAN),
      thrown,
      out(RUNNER, '2B', [FIRST_BASEMAN, SS]),
      out(BATTER, '1B', [SS, 10])
    )
    expect(credits(pitcher)).deep.equals(dp(FIRST_BASEMAN, SS, 10))
  })

  it('leaves a runner who holds where he is, unless another runner was sent to his base', function () {
    const held = turned(
      'Ground ball to short, they turn two, the runner on second holds.',
      { first: RUNNER, second: 6 },
      to(SS),
      thrown,
      { type: 'runnerMovement', runner: 6, to: '2B' }
    )
    expect(bases(held)).deep.equals([null, 6, null])
    const taken = turned(
      'Six four three double play.',
      { first: RUNNER, second: 6, third: 7 },
      to(SS),
      thrown,
      { type: 'runnerMovement', runner: 7, to: '3B' },
      { type: 'runnerMovement', runner: 6, to: '3B' }
    )
    expect(taken.dictation?.problem).equals(undefined)
    expect(bases(taken)).deep.equals([null, null, 6])
  })

  it('puts the runner from first out at second, not at home where the model sent him', function () {
    const state = turned(
      'Ground ball to second, they turn two.',
      { first: RUNNER },
      to(SECOND_BASEMAN),
      thrown,
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: 'home',
        out: true,
        fielders: [SECOND_BASEMAN, SS, FIRST_BASEMAN]
      }
    )
    expect(credits(state)).deep.equals(dp(SECOND_BASEMAN, SS))
  })

  it('leaves a double play the words say failed a fielder’s choice, however it is put', function () {
    const choiceOut: ScoringAction = {
      type: 'runnerMovement',
      runner: RUNNER,
      to: '2B',
      out: true,
      fielders: [SS, SECOND_BASEMAN]
    }
    for (const words of [
      'Ground ball to short, they try to turn two but the relay is late.',
      'Ground ball to second, they almost turned two, the runner is out at second.',
      'Slow roller to short, no chance for a double play, they get the force at second.',
      'Force out at second, the relay is too late for the double play.',
      'Ground ball to short, they go for the double play but only get the lead runner.',
      'Ground ball to short, they try to turn two but the batter is safe.',
      'Ground ball to short, nearly a double play, but the batter beats it out.',
      'Ground ball to short, they get the runner at second, not in time for the double play.'
    ]) {
      const state = turned(words, { first: RUNNER }, to(SS), thrown, choiceOut)
      expect(state.session.liveData.linescore.outs, words).equals(1)
      expect(bases(state), words).deep.equals([BATTER, null, null])
    }
    // The runner's out sent before the result: still the lead runner out
    // and the batter safe.
    for (const shape of [
      [choiceOut, choice],
      [choiceOut, thrown]
    ] as ScoringAction[][]) {
      const state = turned(
        'Ground ball to short, they try to turn two but the relay is late.',
        { first: RUNNER },
        to(SS),
        ...shape
      )
      expect(state.dictation?.problem, JSON.stringify(shape)).equals(undefined)
      expect(state.session.liveData.linescore.outs).equals(1)
      expect(bases(state)).deep.equals([BATTER, null, null])
    }
    // The batter put out, though the words say the relay to him was late:
    // the lead runner was the out.
    const late = turned(
      'Ground ball to short, they try to turn two but the relay is late.',
      { first: RUNNER },
      to(SS),
      thrown,
      { type: 'runnerMovement', runner: RUNNER, to: '2B' }
    )
    expect(late.session.liveData.linescore.outs).equals(1)
    expect(bases(late)).deep.equals([BATTER, null, null])
    // A late relay said without "but", or after a period, is the same.
    for (const words of [
      'Ground ball to short, they try to turn two, the relay is late.',
      'Ground ball to short, they try to turn two. But the relay is late.',
      'Ground ball to second, they go for the double play, too late at first.'
    ]) {
      for (const shape of [
        [thrown, { type: 'runnerMovement', runner: RUNNER, to: '2B' }],
        [thrown, choiceOut]
      ] as ScoringAction[][]) {
        const state = turned(words, { first: RUNNER }, to(SS), ...shape)
        expect(state.session.liveData.linescore.outs, words).equals(1)
        expect(bases(state), words).deep.equals([BATTER, null, null])
      }
    }
    // With no runner put out, the model's one out stands: the words may say
    // it was the batter's.
    const batterOnly = turned(
      'Ground ball to short, no double play, they only get the batter at first.',
      { first: RUNNER },
      to(SS),
      thrown,
      { type: 'runnerMovement', runner: RUNNER, to: '2B' }
    )
    expect(batterOnly.session.liveData.linescore.outs).equals(1)
    expect(bases(batterOnly)).deep.equals([null, RUNNER, null])
    // A real double play said with a try, and "but" for something else.
    const real = turned(
      'Ground ball to short, they go for the double play and get it, but the run scores.',
      { first: RUNNER, third: 7 },
      to(SS),
      thrown,
      { type: 'runnerMovement', runner: 7, to: 'home' },
      choiceOut,
      {
        type: 'runnerMovement',
        runner: BATTER,
        to: '1B',
        out: true,
        fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
      }
    )
    expect(real.session.liveData.linescore.outs).equals(2)
    expect(real.session.liveData.linescore.teams.away.runs).equals(1)
    // The model's own fielder's choice stands, unless numbers were said.
    const sent = turned(
      'Ground ball to short, double play.',
      { first: RUNNER },
      to(SS),
      choice,
      choiceOut
    )
    expect(sent.session.liveData.linescore.outs).equals(1)
    const numbers = turned(
      'Six four three double play.',
      { first: RUNNER },
      to(SS),
      choice,
      choiceOut
    )
    expect(numbers.session.liveData.linescore.outs).equals(2)
  })

  it('reads the pivot only from a fielder named taking or making a throw who could cover a base', function () {
    for (const [words, fielder, lead, pivot] of [
      [
        'Ground ball to third, he throws to second, and the relay to the first baseman gets him, double play.',
        THIRD_BASEMAN,
        THIRD_BASEMAN,
        SECOND_BASEMAN
      ],
      [
        'Ground ball to short, he flips to second, and the second baseman throws to the first baseman, double play.',
        SS,
        SS,
        SECOND_BASEMAN
      ],
      [
        'Shortstop to second, over to the first baseman, double play.',
        SS,
        SS,
        SECOND_BASEMAN
      ],
      [
        'Ground ball close to the third baseman, the shortstop cuts in front and throws to second, on to first, double play.',
        SS,
        SS,
        SECOND_BASEMAN
      ]
    ] as const) {
      const state = turned(words, { first: RUNNER }, to(fielder), thrown)
      expect(state.session.liveData.linescore.outs, words).equals(2)
      expect(credits(state), words).deep.equals(dp(lead, pivot))
    }
  })

  it('keeps the runner from second thrown out at home when the words say home', function () {
    const state = turned(
      'Ground ball to short, he throws home to get the runner from second, catcher to first, double play.',
      { first: RUNNER, second: 6 },
      to(SS),
      thrown,
      {
        type: 'runnerMovement',
        runner: 6,
        to: 'home',
        out: true,
        fielders: [SS, 11]
      },
      {
        type: 'runnerMovement',
        runner: BATTER,
        to: '1B',
        out: true,
        fielders: [11, FIRST_BASEMAN]
      }
    )
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(bases(state)).deep.equals([null, RUNNER, null])
    expect(credits(state)).deep.equals(dp(SS, 11))
  })

  it('moves every other runner the batter forced up a base', function () {
    const second = turned(
      'Six four three double play.',
      { first: RUNNER, second: 6 },
      to(SS),
      thrown
    )
    expect(second.session.liveData.linescore.outs).equals(2)
    expect(bases(second)).deep.equals([null, null, 6])
    const loaded = turned(
      'Six four three double play.',
      { first: RUNNER, second: 6, third: 7 },
      to(SS),
      thrown
    )
    expect(loaded.session.liveData.linescore.teams.away.runs).equals(1)
    expect(bases(loaded)).deep.equals([null, null, 6])
    // "One two three": the force at home, then first.
    const home = turned(
      'One two three double play.',
      { first: RUNNER, second: 6, third: 7 },
      to(10),
      thrown
    )
    expect(home.session.liveData.linescore.outs).equals(2)
    expect(home.session.liveData.linescore.teams.away.runs).equals(0)
    expect(bases(home)).deep.equals([null, RUNNER, 6])
    expect(credits(home)).deep.equals(dp(10, 11))
  })

  it('puts the runner out at a base ahead of him, whatever base the model sent', function () {
    const state = turned(
      '6-4-3 double play.',
      { first: RUNNER },
      to(SS),
      thrown,
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '1B',
        out: true,
        fielders: [SS, SECOND_BASEMAN]
      }
    )
    const play = state.session.liveData.plays.allPlays.at(-1)
    expect(
      play?.runners.find(r => r.details.runner.id === RUNNER)?.movement.end
    ).equals(2)
    expect(credits(state)).deep.equals(dp(SS, SECOND_BASEMAN))
  })

  it('trusts a model chain only when it starts with the fielder who fielded it', function () {
    const state = turned(
      'Comebacker to the pitcher, double play.',
      { first: RUNNER },
      to(10),
      thrown,
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '2B',
        out: true,
        fielders: [SECOND_BASEMAN]
      }
    )
    expect(credits(state)).deep.equals(dp(10, SS))
  })

  it('reads the chain past a count said before it, and a chain alone', function () {
    const counted = turned(
      'On the two-one pitch, six three double play.',
      { first: RUNNER },
      to(SECOND_BASEMAN),
      thrown
    )
    expect(credits(counted)).deep.equals(dp(SS, SS))
    const alone = turned(
      'Ground ball, six-four-three.',
      { first: RUNNER },
      to(SS),
      thrown
    )
    expect(alone.session.liveData.linescore.outs).equals(2)
    expect(credits(alone)).deep.equals(dp(SS, SECOND_BASEMAN))
  })

  it('leaves a ball in the air, and two outs already made, to the rules', function () {
    const liner: ScoringAction[] = [
      {
        type: 'ballInPlay',
        contact: 'swing',
        trajectory: 'line_drive',
        fielder: SS
      },
      { type: 'result', eventType: 'field_out' },
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '1B',
        out: true,
        fielders: [SS, FIRST_BASEMAN]
      }
    ]
    // Kept as sent, the catch placed where the shortstop plays.
    const [caughtBy, ...rest] = playDefaults(
      game({ first: RUNNER }).session,
      liner,
      'Line drive to short, doubled off first, double play.'
    )
    expect(caughtBy).deep.equals({ ...liner[0], location: fielderSpot('SS') })
    expect(rest).deep.equals(liner.slice(1))
    const twoOut = game({ first: RUNNER })
    twoOut.session.liveData.linescore.outs = 2
    expect(
      playDefaults(
        twoOut.session,
        [to(SS), thrown],
        'Six four three double play.'
      )
    ).deep.equals([to(SS), thrown])
  })

  it('leaves the sentence alone with nobody on first and no runner put out', function () {
    const state = turned(
      'Ground ball to short, double play.',
      { second: RUNNER },
      to(SS),
      thrown
    )
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(credits(state)).deep.equals([
      `f_assist ${SS}`,
      `f_putout ${FIRST_BASEMAN}`
    ])
  })

  it('takes the throw to first only from an out on the same ball in play', function () {
    const state = turned(
      'Runner caught stealing, catcher to short. Then ground out to second.',
      { first: RUNNER },
      {
        type: 'runnerMovement',
        runner: RUNNER,
        to: '2B',
        out: true,
        fielders: [11, SS]
      },
      to(SECOND_BASEMAN),
      thrown
    )
    expect(credits(state)).to.include.members([
      `f_assist ${SECOND_BASEMAN}`,
      `f_putout ${FIRST_BASEMAN}`
    ])
    expect(credits(state)).not.to.include(`f_assist ${SS}`)
  })

  it('throws the batter out from the fielder who made the runner’s out, assuming the cover when nobody was named', function () {
    const pivot = turned('said', { first: RUNNER }, to(SS), thrown, {
      type: 'runnerMovement',
      runner: RUNNER,
      to: '2B',
      out: true,
      fielders: [SS, SECOND_BASEMAN]
    })
    expect(credits(pivot)).deep.equals(dp(SS, SECOND_BASEMAN))
    // The shortstop fielded it and the out was at second, so the second
    // baseman took the throw and threw on to first.
    const unsaid = turned('said', { first: RUNNER }, to(SS), thrown, {
      type: 'runnerMovement',
      runner: RUNNER,
      to: '2B',
      out: true
    })
    expect(unsaid.session.liveData.linescore.outs).equals(2)
    expect(credits(unsaid)).deep.equals(dp(SS, SECOND_BASEMAN))
  })
})

describe('a dictated 5-4 or 1-2-3 double play', function () {
  const TWO_ON = { first: 5, second: 6 }
  const LOADED = { first: 5, second: 6, third: 7 }
  type On = Parameters<typeof game>[0]
  const thrown: ScoringAction = {
    type: 'result',
    eventType: 'field_out',
    outBy: 'throw'
  }
  const toThird: ScoringAction = { ...grounder, fielder: THIRD_BASEMAN }
  const outAt = (
    runner: number,
    to: '1B' | '2B' | '3B',
    ...fielders: number[]
  ): ScoringAction => ({
    type: 'runnerMovement',
    runner,
    to,
    out: true,
    fielders
  })
  /** What a model sends for a 5-4, with runners 5 on 1st and 6 on 2nd. */
  const REPLIES: Record<string, ScoringAction[]> = {
    'a ground out': [toThird, thrown],
    'a ground out nobody fielded': [
      { type: 'ballInPlay', contact: 'swing', trajectory: 'ground_ball' },
      thrown
    ],
    'a fielder’s choice with no runners': [toThird, choice],
    'the runner from 2nd and the batter out': [
      toThird,
      thrown,
      outAt(6, '3B', THIRD_BASEMAN),
      outAt(BATTER, '1B', THIRD_BASEMAN, FIRST_BASEMAN)
    ],
    'both runners out': [
      toThird,
      choice,
      outAt(6, '3B', THIRD_BASEMAN),
      outAt(5, '2B', THIRD_BASEMAN, SECOND_BASEMAN)
    ],
    // Off no base: the model's guess at who was out.
    'one runner out who is on no base': [toThird, choice, outAt(9, '2B')],
    'a fielder out at third and the wrong runner at second': [
      toThird,
      choice,
      outAt(THIRD_BASEMAN, '3B'),
      outAt(6, '2B')
    ],
    'a player on no base out at third and the runner from 1st at second': [
      toThird,
      choice,
      outAt(9, '3B'),
      outAt(5, '2B')
    ]
  }
  function start(on: On, outs = 0): ScoringState {
    const state = game(on)
    state.session.liveData.linescore.outs = outs
    return state
  }
  const said = (
    words: string,
    on: On,
    actions: ScoringAction[],
    outs = 0
  ): ScoringState => settle(sayAs(words, start(on, outs), ...actions))
  /** The menu's `kind`, everyone it asks about safe. */
  function menu(kind: DoublePlayKind, on: On, outs = 0): ScoringState {
    let state = scoringReducer(start(on, outs), {
      type: 'DOUBLE_PLAY',
      kind,
      contactKind: 'swing'
    })
    state = settle(
      scoringReducer(state, {
        type: 'TRAJECTORY',
        angle: 5,
        generation: state.generation,
        dragged: true
      })
    )
    for (const { playerId } of state.runnerChain?.pushed ?? [])
      state = settle(
        scoringReducer(state, {
          type: 'CHAIN_DECIDE',
          id: playerId,
          decision: 'safe',
          generation: state.generation
        })
      )
    return state
  }
  interface StoredRunner {
    id: number
    reason: string | undefined
    rbi: boolean | undefined
    movement: { forced?: boolean; end: number | null; isOut: boolean }
    credits: string[]
  }
  /** The play as it is stored, and the game it leaves. */
  function stored(state: ScoringState): {
    result: string | undefined
    rbi: number | undefined
    runners: StoredRunner[]
    outs: number
    top: boolean
    runs: number
    bases: Array<number | null>
  } {
    const { allPlays, currentPlay } = state.session.liveData.plays
    const play =
      (currentPlay?.runners.length ?? 0) > 0 ? currentPlay : allPlays.at(-1)
    const line = state.session.liveData.linescore
    return {
      result: play?.result.eventType,
      rbi: play?.result.rbi,
      runners: (play?.runners ?? [])
        .map(({ details, movement, credits }) => ({
          id: details.runner.id,
          reason: details.movementReason,
          rbi: details.rbi,
          movement,
          credits: credits.map(c => `${c.credit} ${c.player?.id}`)
        }))
        .sort((a, b) => a.id - b.id),
      outs: line.outs,
      top: line.isTopInning,
      runs: line.teams.away.runs,
      bases: bases(state)
    }
  }

  for (const [reply, actions] of Object.entries(REPLIES))
    it(`stores the menu's 5-4 over ${reply}`, function () {
      for (const words of [
        '5-4 double play.',
        'Five four double play.',
        '54 double play.',
        '5-4 double play, batter safe at first.'
      ])
        for (const on of [TWO_ON, LOADED])
          for (const outs of [0, 1]) {
            const state = said(words, on, actions, outs)
            const what = `${words} ${outs} out, ${JSON.stringify(on)}`
            expect(state.dictation?.problem, what).equals(undefined)
            expect(state.dictationQuestion ?? null, what).equals(null)
            expect(stored(state), what).deep.equals(
              stored(menu('5-4', on, outs))
            )
            nothingToTap(state)
          }
    })

  it('leaves two outs, the batter on first and the runner from third in', function () {
    const two = said('5-4 double play.', TWO_ON, REPLIES['a ground out'])
    expect(two.session.liveData.linescore.outs).equals(2)
    expect(bases(two)).deep.equals([BATTER, null, null])
    const loaded = said('5-4 double play.', LOADED, REPLIES['a ground out'])
    expect(loaded.session.liveData.linescore.teams.away.runs).equals(1)
    expect(bases(loaded)).deep.equals([BATTER, null, null])
    const ended = said('5-4 double play.', LOADED, REPLIES['a ground out'], 1)
    expect(ended.session.liveData.linescore.isTopInning).equals(false)
    expect(ended.session.liveData.linescore.teams.away.runs).equals(0)
  })

  it('leaves the runner on third where the words or the model hold him', function () {
    const words = said(
      '5-4 double play, the runner on third holds.',
      LOADED,
      REPLIES['a ground out']
    )
    const sent = said('5-4 double play.', LOADED, [
      ...REPLIES['both runners out'],
      { type: 'runnerMovement', runner: 7, to: '3B' }
    ])
    for (const state of [words, sent]) {
      expect(state.dictation?.problem).equals(undefined)
      expect(state.session.liveData.linescore.outs).equals(2)
      expect(state.session.liveData.linescore.teams.away.runs).equals(0)
      expect(bases(state)).deep.equals([BATTER, null, 7])
    }
  })

  it('makes three outs of a runner from third put out too', function () {
    const state = said('5-4 double play, and the third out at home.', LOADED, [
      ...REPLIES['both runners out'],
      {
        type: 'runnerMovement',
        runner: 7,
        to: 'home',
        out: true,
        fielders: [SECOND_BASEMAN, 11]
      }
    ])
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.isTopInning).equals(false)
    expect(state.session.liveData.linescore.teams.away.runs).equals(0)
  })

  it('keeps a batter the model sent past first', function () {
    const state = said('5-4 double play, the batter takes second.', TWO_ON, [
      ...REPLIES['both runners out'],
      { type: 'runnerMovement', runner: BATTER, to: '2B' }
    ])
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(bases(state)).deep.equals([null, BATTER, null])
  })

  it('is no 5-4 with nobody on second: the batter is out, as before', function () {
    const state = said('5-4 double play.', { first: 5 }, [toThird, thrown])
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(bases(state)).deep.equals([5, null, null])
  })

  // The menu names each force and advance by its cause, and stores the
  // advances under a third out; a dictated ground double play has always left
  // the names to the rules, and those advances out.
  const outcome = (state: ScoringState): unknown => {
    const { runners, ...play } = stored(state)
    return {
      ...play,
      runners: runners
        .filter(
          runner =>
            runner.movement.isOut ||
            state.session.liveData.linescore.isTopInning
        )
        .map(({ reason: _reason, movement, ...runner }) => {
          const { forced: _forced, ...moved } = movement
          return { ...runner, movement: moved }
        })
    }
  }
  it("stores the menu's 1-2-3 however it is said", function () {
    for (const words of [
      '1-2-3 double play.',
      'One two three double play.',
      '123 double play.'
    ])
      for (const outs of [0, 1]) {
        const state = said(
          words,
          LOADED,
          [{ ...grounder, fielder: 10 }, thrown],
          outs
        )
        expect(state.dictation?.problem, words).equals(undefined)
        expect(outcome(state), `${words} ${outs} out`).deep.equals(
          outcome(menu('1-2-3', LOADED, outs))
        )
        nothingToTap(state)
      }
  })

  it('still puts the batter out on a 5-4-3', function () {
    const state = said('5-4-3 double play.', TWO_ON, [toThird, thrown])
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(bases(state)).deep.equals([null, null, 6])
    expect(
      stored(state).runners.map(({ id, movement, credits }) => [
        id,
        movement.isOut,
        credits
      ])
    ).deep.equals([
      [
        BATTER,
        true,
        [`f_assist ${SECOND_BASEMAN}`, `f_putout ${FIRST_BASEMAN}`]
      ],
      [5, true, [`f_assist ${THIRD_BASEMAN}`, `f_putout ${SECOND_BASEMAN}`]],
      [6, false, []]
    ])
  })

  it('scores one out when the words deny the double play', function () {
    for (const words of [
      'No 5-4 double play.',
      'They almost turned the 5-4 double play.',
      'They nearly completed the 5-4 double play.',
      'They try for the 5-4 double play but only get the runner at third.',
      '5-4 double play attempt, the relay is late.'
    ])
      for (const [reply, actions] of Object.entries(REPLIES)) {
        const state = said(words, TWO_ON, actions)
        const what = `${words} ${reply}`
        expect(state.dictation?.problem, what).equals(undefined)
        expect(state.dictationQuestion ?? null, what).equals(null)
        expect(state.session.liveData.linescore.outs, what).equals(1)
      }
    // The runner from 2nd is the one out; the others are safe.
    const late = said(
      '5-4 double play attempt, the relay is late.',
      TWO_ON,
      REPLIES['both runners out']
    )
    expect(bases(late)).deep.equals([BATTER, 5, null])
    const guessed = said(
      '5-4 double play attempt, the relay is late.',
      TWO_ON,
      REPLIES['a fielder out at third and the wrong runner at second']
    )
    expect(bases(guessed)).deep.equals([BATTER, 5, null])
    for (const actions of [
      [grounder, thrown],
      [grounder, thrown, outAt(5, '2B', SS, SECOND_BASEMAN)]
    ])
      expect(
        said(
          'Ground ball to short, no 6-4-3 double play.',
          { first: 5 },
          actions
        ).session.liveData.linescore.outs
      ).equals(1)
  })

  it('scores two outs when the words only say the throw to first was late', function () {
    for (const words of [
      '5-4 double play, not in time at first.',
      '5-4 double play, too late at first.',
      '5-4 double play, the throw to first is late.'
    ])
      for (const [reply, actions] of Object.entries(REPLIES))
        for (const on of [TWO_ON, LOADED]) {
          const state = said(words, on, actions)
          const what = `${words} ${reply} ${JSON.stringify(on)}`
          expect(state.dictation?.problem, what).equals(undefined)
          expect(stored(state), what).deep.equals(stored(menu('5-4', on)))
        }
    // On a play that puts the batter out, the same words deny it.
    const denied = said('6-4-3 double play, too late at first.', { first: 5 }, [
      grounder,
      thrown,
      outAt(5, '2B', SS, SECOND_BASEMAN)
    ])
    expect(denied.session.liveData.linescore.outs).equals(1)
    expect(bases(denied)).deep.equals([BATTER, null, null])
  })

  /** Outs, runs and bases a sentence leaves over each kind of reply. */
  const leaves = (
    sentences: readonly string[],
    on: On,
    expected: { outs: number; runs: number; bases: Array<number | null> },
    before = 0
  ): void => {
    for (const words of sentences)
      for (const [reply, actions] of Object.entries(REPLIES)) {
        const state = said(words, on, actions, before)
        const what = `${words} ${reply} ${JSON.stringify(on)} ${before} out`
        expect(state.dictation?.problem, what).equals(undefined)
        expect(state.dictationQuestion ?? null, what).equals(null)
        const line = state.session.liveData.linescore
        expect(
          { outs: line.outs, runs: line.teams.away.runs, bases: bases(state) },
          what
        ).deep.equals({ ...expected, outs: before + expected.outs })
        nothingToTap(state)
      }
  }
  const named = (id: number): string =>
    game().session.gameData.players[id].fullName
  /** Every way to say a 5-4 was turned, whatever is said beside it. */
  const TURNED = [
    'They turn a 5-4 double play.',
    'With no outs, 5-4 double play.',
    'The batter grounds to third, 5-4 double play.',
    'They go for the 5-4 double play and get both runners, but the batter is safe at first.',
    'They try for the 5-4 double play and get them both, but the throw to first is late.',
    'They go for the 5-4 double play and get two, the batter beats it out.',
    'They go for the 5-4 double play but just miss the batter at first.',
    '5-4 double play but the batter beats the throw.',
    '5-4 double play, batter not in time at first but he is safe.',
    '5-4 double play, the runner from first is out at second.',
    '5-4 double play, the runner is not in time at second.',
    '5-4 double play, the runner from first can’t beat the throw.',
    '5-4 double play, the throw to second is just in time.',
    '5-4 double play, no throw to first.',
    '5-4 double play, everyone else is safe.',
    'The runner is late 5-4 double play.',
    `5-4 double play, ${named(BATTER)} is safe at first.`,
    `5-4 double play, ${named(5)} is out at second.`,
    // Who beat whom, and whose throw it was.
    '5-4 double play, the throw beats the runner at second.',
    '5-4 double play, the second baseman’s throw is late.',
    '5-4 double play, the second baseman’s throw gets away, batter takes second.',
    '5-4 double play, the second baseman doesn’t throw.',
    '5-4 double play, no throw.',
    '5-4 double play, the relay to first is late.',
    // Close is not missed, and a run is not an out.
    '5-4 double play, they just got the runner at second.',
    '5-4 double play, only one run scores.',
    // The pitches, a pickoff and the ball in play are not the play's throws.
    'High ground ball to third, 5-4 double play.',
    'He swings late at strike one, then hits into a 5-4 double play.',
    'Pickoff attempt, the runner is safe at second. Then a 5-4 double play.',
    'The throw to second is late on the 5-4 double play try.',
    'The runner from first breaks up the 5-4 double play.'
  ]
  /**
   * Words that do not plainly say an out was missed: they change nothing, so
   * the two outs stand unless the model's own reading has a runner safe.
   */
  const UNSURE = [
    '5-4 double play attempt, late at second.',
    '5-4 double play attempt, not in time at second.',
    '5-4 double play attempt, the throw isn’t in time.',
    '5-4 double play, but the runner from first beats the throw.',
    '5-4 double play, but the runner beats it to second.',
    'They go for the 5-4 double play but the runner beats it.',
    'They go for the 5-4 double play but they are a step late.',
    '5-4 double play but they only get the force at third.',
    '5-4 double play attempt, they don’t get the runner at second.',
    '5-4 double play attempt, no throw to second.',
    '5-4 double play attempt, the second baseman drops it.',
    '5-4 double play attempt, the throw to second gets away.',
    '5-4 double play attempt, off the bag at second.',
    '5-4 double play attempt, the third baseman misses the bag.',
    '5-4 double play, the runner is safe.'
  ]
  /** Every way to say the throw to second did not get its runner. */
  const TRAIL_SAFE = [
    'They try for the 5-4 double play but the runner is safe at second.',
    '5-4 double play attempt, the throw to second is late.',
    '5-4 double play attempt, the relay is late.',
    '5-4 double play, but the runner from first is safe.',
    'They go for the 5-4 double play but only get one.',
    'They try for the 5-4 double play but only get the runner at third.',
    'They try for the 5-4 double play but just get the lead runner.',
    'They try for the 5-4 double play but only get the force at third.',
    '5-4 double play attempt, they can’t complete it.',
    '5-4 double play attempt, they didn’t turn it.',
    'They attempt a 5-4 double play, the trail runner is safe.',
    'They try for the 5-4 double play, runner safe at second batter safe at first.',
    '5-4 double play attempt, the batter is safe at first and the runner is safe at second.',
    `They try for the 5-4 double play but ${named(5)} is safe at second.`
  ]
  /** Every way to say the runner from second was safe at third. */
  const LEAD_SAFE = [
    '5-4 double play attempt, the runner from second is safe at third.',
    'They try for the 5-4 double play but only get the runner at second.',
    'They try for the 5-4 double play but only get the runner from first.',
    `5-4 double play attempt, but ${named(6)} is safe.`
  ]
  it('turns the 5-4 whatever is said of the batter at first', function () {
    leaves(TURNED, TWO_ON, { outs: 2, runs: 0, bases: [BATTER, null, null] })
    leaves(TURNED, LOADED, { outs: 2, runs: 1, bases: [BATTER, null, null] })
  })
  it('leaves the 5-4 two outs where the words are not plain', function () {
    leaves(UNSURE, TWO_ON, { outs: 2, runs: 0, bases: [BATTER, null, null] })
    leaves(UNSURE, LOADED, { outs: 2, runs: 1, bases: [BATTER, null, null] })
  })
  it('leaves a 5-4 whose throw to second missed one out, at third', function () {
    for (const outs of [0, 1]) {
      const left = { outs: 1, bases: [BATTER, 5, null] }
      leaves(TRAIL_SAFE, TWO_ON, { ...left, runs: 0 }, outs)
      leaves(TRAIL_SAFE, LOADED, { ...left, runs: 1 }, outs)
    }
  })
  it('leaves a 5-4 whose runner was safe at third one out, at second', function () {
    for (const outs of [0, 1]) {
      const left = { outs: 1, bases: [BATTER, null, 6] }
      leaves(LEAD_SAFE, TWO_ON, { ...left, runs: 0 }, outs)
      leaves(LEAD_SAFE, LOADED, { ...left, runs: 1 }, outs)
    }
  })
  for (const words of [
    '5-4 double play, they almost turned it.',
    '5-4 double play, they nearly completed it.',
    '5-4 double play, the relay throw is late.',
    '5-4 double play, the throw is late to second.',
    'They tried a 5-4 double play but only got the lead runner.',
    'They tried the 5-4 double play but only got one.',
    '5-4 double play attempted, they only got the lead runner.',
    '5-4 double play tried, but they only got the runner at third.'
  ])
    it(`leaves one out, at third: "${words}"`, function () {
      for (const outs of [0, 1]) {
        const left = { outs: 1, bases: [BATTER, 5, null] }
        leaves([words], TWO_ON, { ...left, runs: 0 }, outs)
        leaves([words], LOADED, { ...left, runs: 1 }, outs)
      }
    })
  // Near the words that deny a 5-4, and not of it.
  for (const words of [
    '5-4 double play, they couldn’t turn it into a triple play.',
    '5-4 double play, they turned it into a triple play.',
    '5-4 double play, they almost turned it into a triple play.',
    'They couldn’t turn the 5-4 double play into a triple play.',
    'They almost turned the 5-4 double play into a triple play.',
    '5-4 double play, they almost got the batter too.',
    'They turned the 5-4 double play and almost got the batter too.',
    '5-4 double play, the relay throw to first is late.',
    '5-4 double play, late on the relay throw to first.',
    '5-4 double play, the throw is late to first.',
    'The runner tried to steal third, then a 5-4 double play, they only get the runner at third.',
    '5-4 double play, they tried to get the batter but only got the runner at second.'
  ])
    it(`leaves two outs: "${words}"`, function () {
      const left = { outs: 2, bases: [BATTER, null, null] }
      leaves([words], TWO_ON, { ...left, runs: 0 })
      leaves([words], LOADED, { ...left, runs: 1 })
    })
  for (const words of [
    'They try for the 5-4 double play but only get the batter at first, both runners are safe.',
    'They try for the 5-4 double play but only get the batter.',
    '5-4 double play attempted, they only got the batter at first.'
  ])
    it(`puts the batter alone out: "${words}"`, function () {
      for (const outs of [0, 1]) {
        const left = { outs: 1, bases: [null, 5, 6] }
        leaves([words], TWO_ON, { ...left, runs: 0 }, outs)
        leaves([words], LOADED, { ...left, runs: 1 }, outs)
      }
    })
  it('keeps the throw the model sent to first, and every runner behind one who holds, when only the batter is out', function () {
    const only = 'They try for the 5-4 double play but only get the batter'
    const sent = said(`${only}.`, TWO_ON, [
      toThird,
      thrown,
      outAt(BATTER, '1B', SECOND_BASEMAN, FIRST_BASEMAN)
    ])
    const own = said(`${only}.`, TWO_ON, REPLIES['both runners out'])
    for (const [state, thrower] of [
      [sent, SECOND_BASEMAN],
      [own, THIRD_BASEMAN]
    ] as const)
      expect(
        stored(state).runners.find(({ id }) => id === BATTER)?.credits
      ).deep.equals([`f_assist ${thrower}`, `f_putout ${FIRST_BASEMAN}`])
    leaves([`${only}, the runner on third holds.`], LOADED, {
      outs: 1,
      runs: 0,
      bases: [5, 6, 7]
    })
  })
  it('leaves on his base a runner the model keeps there when only the batter is out', function () {
    const stay = (runner: number, to: '1B' | '2B' | '3B'): ScoringAction => ({
      type: 'runnerMovement',
      runner,
      to
    })
    const batterOut = outAt(BATTER, '1B', THIRD_BASEMAN, FIRST_BASEMAN)
    const lead = stay(6, '2B')
    const trail = stay(5, '1B')
    const cases: Array<
      [string, ScoringAction[], On, number, Array<number | null>]
    > = [
      ['both', [lead, trail], TWO_ON, 0, [5, 6, null]],
      ['both, first said first', [trail, lead], TWO_ON, 0, [5, 6, null]],
      ['the lead runner', [lead], TWO_ON, 0, [5, 6, null]],
      // Nobody is moved onto a runner who stays, or past him.
      ['the lead runner', [lead, stay(5, '2B')], TWO_ON, 0, [5, 6, null]],
      ['the lead runner', [lead, stay(5, '3B')], TWO_ON, 0, [5, 6, null]],
      ['the trail runner', [trail], TWO_ON, 0, [5, null, 6]],
      ['both', [lead, trail], LOADED, 1, [5, 6, null]],
      ['the lead runner', [lead], LOADED, 1, [5, 6, null]],
      ['the trail runner', [trail], LOADED, 1, [5, null, 6]],
      ['all three', [stay(7, '3B'), lead, trail], LOADED, 0, [5, 6, 7]]
    ]
    for (const [who, held, on, runs, left] of cases)
      for (const outs of [0, 1])
        for (const reply of [
          [toThird, thrown, batterOut, ...held],
          [toThird, thrown, ...held],
          [toThird, ...held, thrown, batterOut]
        ]) {
          const what = `${who} ${JSON.stringify(reply)} ${outs} out`
          const state = said(
            'They try for the 5-4 double play but only get the batter at first; both runners hold.',
            on,
            reply,
            outs
          )
          expect(state.dictation?.problem, what).equals(undefined)
          expect(state.dictationQuestion ?? null, what).equals(null)
          const line = state.session.liveData.linescore
          expect(line.outs, what).equals(outs + 1)
          expect(line.teams.away.runs, what).equals(runs)
          expect(bases(state), what).deep.equals(left)
          nothingToTap(state)
        }
  })
  it('puts nobody out when everyone was safe on a 5-4', function () {
    const all = [
      'They try for the 5-4 double play but everyone is safe.',
      '5-4 double play attempt, both runners are safe.',
      '5-4 double play, the lead runner is safe and so is the trail runner.'
    ]
    leaves(all, TWO_ON, { outs: 0, runs: 0, bases: [BATTER, 5, 6] })
    leaves(all, LOADED, { outs: 0, runs: 1, bases: [BATTER, 5, 6] })
  })
  it('goes by the model’s reading of a runner the words do not call', function () {
    const leadOut = outAt(6, '3B', THIRD_BASEMAN)
    const trailOut = outAt(5, '2B', THIRD_BASEMAN, SECOND_BASEMAN)
    const batterOut = outAt(BATTER, '1B', SECOND_BASEMAN, FIRST_BASEMAN)
    const safe = (runner: number, to: '2B' | '3B'): ScoringAction => ({
      type: 'runnerMovement',
      runner,
      to
    })
    const cases: Array<
      [string, string, ScoringAction[], number, Array<number | null>]
    > = [
      [
        'the runner from first safe, one man out',
        '5-4 double play.',
        [choice, leadOut, safe(5, '2B')],
        1,
        [BATTER, 5, null]
      ],
      [
        'the runner from first safe past second, one man out',
        '5-4 double play attempt, they are a step late.',
        [choice, leadOut, safe(5, '3B')],
        1,
        [BATTER, null, 5]
      ],
      [
        'the runner from second safe, one man out',
        '5-4 double play.',
        [choice, safe(6, '3B'), trailOut],
        1,
        [BATTER, null, 6]
      ],
      [
        'the runner from first safe, two men out',
        '5-4 double play.',
        [thrown, leadOut, safe(5, '2B'), batterOut],
        2,
        [BATTER, null, null]
      ],
      [
        'the runner from second safe, two men out',
        '5-4 double play.',
        [thrown, safe(6, '3B'), trailOut, batterOut],
        2,
        [BATTER, null, null]
      ],
      [
        'nothing of the runner from first',
        '5-4 double play.',
        [choice, leadOut],
        2,
        [BATTER, null, null]
      ],
      [
        'nothing of the runner from second',
        '5-4 double play.',
        [choice, trailOut],
        2,
        [BATTER, null, null]
      ],
      [
        'both runners safe, nobody out',
        '5-4 double play.',
        [choice, safe(6, '3B'), safe(5, '2B')],
        0,
        [BATTER, 5, 6]
      ],
      [
        'both runners safe, the batter out',
        '5-4 double play.',
        [thrown, safe(6, '3B'), safe(5, '2B'), batterOut],
        1,
        [null, 5, 6]
      ],
      [
        'both runners safe on a ground out',
        '5-4 double play.',
        [thrown, safe(6, '3B'), safe(5, '2B')],
        1,
        [null, 5, 6]
      ],
      [
        'the wrong runner safe, by the words',
        'They try for the 5-4 double play but only get the runner at second.',
        [choice, leadOut, safe(5, '2B')],
        1,
        [BATTER, null, 6]
      ]
    ]
    for (const [reply, words, actions, outs, left] of cases) {
      const state = said(words, TWO_ON, [toThird, ...actions])
      expect(state.dictation?.problem, reply).equals(undefined)
      expect(state.session.liveData.linescore.outs, reply).equals(outs)
      expect(bases(state), reply).deep.equals(left)
    }
  })
  it('sends the runner from third home on a 5-4 unless the words hold him', function () {
    leaves(
      [
        '5-4 double play, the runner on third holds.',
        '5-4 double play, the runner holds at third.',
        '5-4 double play, the runner holds.',
        '5-4 double play, the runner on third doesn’t score.',
        '5-4 double play, the runner on third can’t score.',
        '5-4 double play, no run scores.',
        '5-4 double play, nobody scores.',
        '5-4 double play and the runner is held at third.',
        '5-4 double play and they hold the runner at third.',
        '5-4 double play, the runner stays at third.',
        '5-4 double play, the runner from third stays put.',
        '5-4 double play, he stops at third.',
        '5-4 double play, the batter is safe at first and the runner remains on third.',
        `5-4 double play, ${named(7)} holds.`,
        `5-4 double play, ${named(7)} doesn’t score.`
      ],
      LOADED,
      { outs: 2, runs: 0, bases: [BATTER, null, 7] }
    )
    leaves(
      [
        '5-4 double play, the runner from third scores.',
        '5-4 double play, a run scores.',
        '5-4 double play, the throw home is late.',
        '5-4 double play, the runner is safe at home.',
        '5-4 double play, the batter holds at first.',
        '5-4 double play, the third baseman holds the ball.',
        '5-4 double play, the runner holds at third, then scores.'
      ],
      LOADED,
      { outs: 2, runs: 1, bases: [BATTER, null, null] }
    )
    // The words hold him against a run the model guessed.
    const held = said('5-4 double play, the runner doesn’t score.', LOADED, [
      ...REPLIES['both runners out'],
      { type: 'runnerMovement', runner: 7, to: 'home' }
    ])
    expect(bases(held)).deep.equals([BATTER, null, 7])
  })
  it('keeps each move the model sent of the batter and the runner from third', function () {
    const wild = {
      reason: 'Throwing Error',
      error: SECOND_BASEMAN
    } as const
    const first: ScoringAction = {
      type: 'runnerMovement',
      runner: BATTER,
      to: '1B'
    }
    const errors = (state: ScoringState): number =>
      state.log.filter(
        action =>
          action.type === 'runnerMovement' && action.error === SECOND_BASEMAN
      ).length
    for (const sent of [
      [first, { ...first, to: '2B' as const, ...wild }],
      [{ ...first, to: '2B' as const, ...wild }]
    ])
      for (const on of [TWO_ON, LOADED]) {
        const state = said(
          '5-4 double play, the batter goes to second on the overthrow.',
          on,
          [...REPLIES['both runners out'], ...sent]
        )
        expect(state.dictation?.problem).equals(undefined)
        expect(state.session.liveData.linescore.outs).equals(2)
        expect(bases(state)).deep.equals([null, BATTER, null])
        expect(errors(state)).equals(1)
      }
    // Held at third, then in on the wild throw, with the batter behind him.
    const both = said(
      '5-4 double play, the runner holds at third, then scores on the overthrow, batter to second.',
      LOADED,
      [
        ...REPLIES['both runners out'],
        first,
        { type: 'runnerMovement', runner: 7, to: '3B' },
        { type: 'runnerMovement', runner: 7, to: 'home', ...wild },
        { ...first, to: '2B', ...wild }
      ]
    )
    expect(both.dictation?.problem).equals(undefined)
    expect(bases(both)).deep.equals([null, BATTER, null])
    expect(both.session.liveData.linescore.teams.away.runs).equals(1)
    // Said, and sent by the model nowhere: he is safe at first.
    leaves(
      [
        '5-4 double play, the batter takes second.',
        '5-4 double play, the batter is safe at second on the overthrow.'
      ],
      TWO_ON,
      { outs: 2, runs: 0, bases: [BATTER, null, null] }
    )
    // Thrown out stretching, he is the third out.
    const stretched = said(
      '5-4 double play, the batter is thrown out at second.',
      TWO_ON,
      [
        ...REPLIES['both runners out'],
        first,
        outAt(BATTER, '2B', FIRST_BASEMAN, SS)
      ]
    )
    expect(stretched.dictation?.problem).equals(undefined)
    expect(stretched.session.liveData.linescore.isTopInning).equals(false)
    // With nothing said of it, an out of his is the model's guess.
    const guessed = said('5-4 double play.', TWO_ON, [
      ...REPLIES['both runners out'],
      outAt(BATTER, '2B', SS)
    ])
    expect(bases(guessed)).deep.equals([BATTER, null, null])
  })
  const toLeft: ScoringAction = {
    type: 'ballInPlay',
    contact: 'swing',
    fielder: LF,
    direction: 'left'
  }
  const NEXT = 2
  it('ends a 5-4 where the next batter’s play begins', function () {
    const single: ScoringAction[] = [
      toLeft,
      { type: 'result', eventType: 'single' }
    ]
    const ball: ScoringAction = { type: 'pitch', call: 'B' }
    const walk: ScoringAction[] = [ball, ball, ball, ball]
    const doubled: ScoringAction[] = [
      toLeft,
      { type: 'result', eventType: 'double' }
    ]
    for (const [words, next, left] of [
      ['Next batter singles to left.', single, [NEXT, BATTER, null]],
      ['The next batter walks.', walk, [NEXT, BATTER, null]],
      // Of the next batter's play, not of the 5-4.
      [
        'Next batter singles to left, the runner from first is safe at second.',
        single,
        [NEXT, BATTER, null]
      ],
      [`${named(NEXT)} singles to left.`, single, [NEXT, BATTER, null]],
      [
        'Next batter doubles to left and is safe at second.',
        doubled,
        [null, NEXT, BATTER]
      ]
    ] as const)
      for (const [reply, actions] of Object.entries(REPLIES))
        for (const sentence of [
          `5-4 double play. ${words}`,
          `5-4 double play, and then ${words}`,
          `Grounds out into a 5-4 double play. ${words}`
        ]) {
          const what = `${sentence} ${reply}`
          const state = said(sentence, TWO_ON, [...actions, ...next])
          expect(state.dictation?.problem, what).equals(undefined)
          expect(state.dictationQuestion ?? null, what).equals(null)
          expect(state.session.liveData.linescore.outs, what).equals(2)
          expect(bases(state), what).deep.equals(left)
          expect(
            state.session.liveData.plays.allPlays[0].runners.filter(
              runner => runner.movement.isOut
            ),
            what
          ).has.length(2)
        }
    const missed = said(
      'They try for the 5-4 double play but the throw to second is late. Next batter walks.',
      TWO_ON,
      [...REPLIES['both runners out'], ...walk]
    )
    expect(missed.dictation?.problem).equals(undefined)
    expect(missed.session.liveData.linescore.outs).equals(1)
    expect(bases(missed)).deep.equals([NEXT, BATTER, 5])
  })
  it('reads a 5-4 of the second batter in a sentence as his', function () {
    const state = said(
      'He walks. Next batter hits into a 5-4 double play.',
      { first: 5 },
      [
        ...Array.from({ length: 4 }, (): ScoringAction => ({
          type: 'pitch',
          call: 'B'
        })),
        toThird,
        choice,
        outAt(5, '3B', THIRD_BASEMAN),
        outAt(BATTER, '2B', THIRD_BASEMAN, SECOND_BASEMAN)
      ]
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(bases(state)).deep.equals([NEXT, null, null])
    const struckOut = said(
      'He strikes out. Next batter hits into a 5-4 double play.',
      TWO_ON,
      [
        ...Array.from({ length: 3 }, (): ScoringAction => ({
          type: 'pitch',
          call: 'S'
        })),
        toThird,
        thrown
      ]
    )
    expect(struckOut.dictation?.problem).equals(undefined)
    expect(struckOut.session.liveData.linescore.isTopInning).equals(false)
    expect(
      struckOut.session.liveData.plays.allPlays.map(
        play => play.runners.filter(runner => runner.movement.isOut).length
      )
    ).deep.equals([1, 2])
    const pitched = said('Ball one. 5-4 double play.', TWO_ON, [
      { type: 'pitch', call: 'B' },
      ...REPLIES['both runners out']
    ])
    expect(pitched.dictation?.problem).equals(undefined)
    expect(bases(pitched)).deep.equals([BATTER, null, null])
  })
  it('reads a 5-4 apart from the batter before it', function () {
    for (const words of [
      'He flies out to left. Next batter hits into a 5-4 double play.',
      `He flies out to left and ${named(NEXT)} hits into a 5-4 double play.`
    ]) {
      const state = said(words, TWO_ON, [
        toLeft,
        { type: 'result', eventType: 'field_out', outBy: 'catch' },
        toThird,
        thrown
      ])
      expect(state.dictation?.problem, words).equals(undefined)
      expect(state.session.liveData.linescore.isTopInning, words).equals(false)
      expect(
        state.session.liveData.plays.allPlays.map(
          play => play.runners.filter(runner => runner.movement.isOut).length
        ),
        words
      ).deep.equals([1, 2])
    }
  })
  for (const words of [
    'He grounds out to third. Then a 5-4 double play.',
    'Grounds out. Next batter hits into a 5-4 double play.',
    'Grounds out. Next batter hits into a 5-4 double play. The batter is safe at first.',
    `Grounds out and ${named(2)} hits into a 5-4 double play, ${named(2)} is safe at first.`,
    'He grounds out to third. Then a 5-4 double play. The batter is safe at first.',
    `Grounds out. Then a 5-4 double play, ${named(2)} is safe at first.`,
    '5-4 double play, the batter is safe at first. Next batter grounds out.',
    `Ground ball to third, 5-4 double play. ${named(2)} grounds out to third.`,
    'Grounds into a 5-4 double play. A ground out to third.'
  ])
    it(`keeps the model's reply where two batters could have hit into the 5-4: "${words}"`, function () {
      const first = [
        toThird,
        thrown,
        outAt(BATTER, '1B', THIRD_BASEMAN, FIRST_BASEMAN)
      ]
      const outsOf = (second: ScoringAction[]): [number[], ScoringState] => {
        const state = said(words, TWO_ON, [...first, ...second])
        expect(state.dictation?.problem).equals(undefined)
        const { allPlays, currentPlay } = state.session.liveData.plays
        // The last play is still the current one while the half goes on.
        const plays = [
          ...allPlays,
          ...((currentPlay?.runners.length ?? 0) > 0 ? [currentPlay] : [])
        ]
        return [
          plays.map(
            play =>
              play?.runners.filter(runner => runner.movement.isOut).length ?? 0
          ),
          state
        ]
      }
      const [outs, state] = outsOf([toThird, thrown])
      expect(outs).deep.equals([1, 1])
      expect(state.session.liveData.linescore.outs).equals(2)
      expect(bases(state)).deep.equals([5, 6, null])
      // Two outs the model itself gave the second batter's play stand too.
      expect(outsOf(REPLIES['both runners out'])[0]).deep.equals([1, 2])
    })
  it('scores a 5-4 on the bases a steal of home left', function () {
    const words = 'The runner from third steals home, then a 5-4 double play.'
    for (const [reply, actions] of Object.entries(REPLIES))
      for (const outs of [0, 1]) {
        const what = `${reply} ${outs} out`
        const state = said(
          words,
          LOADED,
          [
            { type: 'baseRunning', kind: 'steal', runner: 7, to: 'home' },
            ...actions
          ],
          outs
        )
        expect(state.dictation?.problem, what).equals(undefined)
        expect(state.dictationQuestion ?? null, what).equals(null)
        const line = state.session.liveData.linescore
        expect(line.teams.away.runs, what).equals(1)
        expect(line.isTopInning, what).equals(outs === 0)
        if (outs > 0) continue
        expect(line.outs, what).equals(2)
        expect(bases(state), what).deep.equals([BATTER, null, null])
        nothingToTap(state)
      }
  })
  it('scores a 5-4 on the bases and outs a pickoff at third left', function () {
    const words = 'The runner on third is picked off, then a 5-4 double play.'
    const pickoffs: ScoringAction[] = [
      { type: 'baseRunning', kind: 'pickoff', runner: 7 },
      // Sent as another runner's: he is the one who stood on third.
      { type: 'baseRunning', kind: 'pickoff', runner: 5, to: '3B' }
    ]
    for (const pickoff of pickoffs)
      for (const [reply, actions] of Object.entries(REPLIES)) {
        const state = said(words, LOADED, [pickoff, ...actions])
        expect(state.dictation?.problem, reply).equals(undefined)
        const line = state.session.liveData.linescore
        expect(line.isTopInning, reply).equals(false)
        expect(line.teams.away.runs, reply).equals(0)
      }
    // With two outs no 5-4 can follow: the reply goes on as it was sent.
    const reply = REPLIES['both runners out']
    const state = said(words, LOADED, [pickoffs[0], ...reply], 1)
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.isTopInning).equals(false)
    expect(state.session.liveData.linescore.teams.away.runs).equals(0)
    expect(
      state.log.find(action => action.type === 'runnerMovement')
    ).deep.include({ runner: 6, to: '3B', out: true })
    expect(
      state.log.some(
        action => action.type === 'runnerMovement' && action.runner === 7
      )
    ).equals(false)
  })
  it('lets a 1-2-3 reply stand where it and the words have the runner safe at home', function () {
    const reply: ScoringAction[] = [
      { ...grounder, fielder: 10 },
      thrown,
      { type: 'runnerMovement', runner: 7, to: 'home' },
      { type: 'runnerMovement', runner: 6, to: '3B' },
      { type: 'runnerMovement', runner: 5, to: '2B' },
      outAt(BATTER, '1B', 11, FIRST_BASEMAN)
    ]
    const after = (words: string): unknown => {
      const state = said(words, LOADED, reply)
      expect(state.dictation?.problem, words).equals(undefined)
      const { outs, teams } = state.session.liveData.linescore
      return { outs, runs: teams.away.runs }
    }
    for (const words of [
      'They try for the 1-2-3 double play but the runner is safe at home.',
      '1-2-3 double play attempt, the runner from third is safe at the plate.',
      `1-2-3 double play attempt, ${named(7)} is safe at home.`
    ])
      expect(after(words), words).deep.equals({ outs: 1, runs: 1 })
    // The reply alone changes nothing.
    for (const words of [
      '1-2-3 double play.',
      '1-2-3 double play, the runner is almost safe at home.',
      '1-2-3 double play, the runner from second is safe at third.',
      'Pickoff attempt, the runner is safe at home. Then a 1-2-3 double play.'
    ])
      expect(after(words), words).deep.equals({ outs: 2, runs: 0 })
  })
  it('scores a 1-2-3 by the words of the older double plays', function () {
    const toPitcher: ScoringAction = { ...grounder, fielder: 10 }
    const home: ScoringAction = {
      type: 'runnerMovement',
      runner: 7,
      to: 'home',
      out: true,
      fielders: [10, 11]
    }
    for (const actions of [
      [toPitcher, thrown],
      [toPitcher, thrown, home, outAt(BATTER, '1B', 11, FIRST_BASEMAN)]
    ])
      for (const [words, outs, left] of [
        ['1-2-3 double play, the throw home beats the runner.', 2, null],
        ['1-2-3 double play attempt, the throw home is late.', 2, null],
        [
          'They try for the 1-2-3 double play but the runner is safe at home.',
          2,
          null
        ],
        [
          '1-2-3 double play attempt, the catcher’s throw to first is late.',
          1,
          BATTER
        ],
        ['1-2-3 double play attempt, the relay is late.', 1, BATTER],
        [
          '1-2-3 double play attempt, the runner from third beats the throw.',
          1,
          BATTER
        ]
      ] as const) {
        const state = said(words, LOADED, actions)
        const what = `${words} ${actions.length}`
        expect(state.dictation?.problem, what).equals(undefined)
        // Denied, with no runner's out sent: the scorer is asked who was out.
        const asks = outs === 1 && actions.length === 2
        expect(state.dictationQuestion != null, what).equals(asks)
        if (asks) continue
        const line = state.session.liveData.linescore
        expect(line.outs, what).equals(outs)
        expect(line.teams.away.runs, what).equals(0)
        expect(bases(state), what).deep.equals([left, 5, 6])
      }
  })

  it('hears a denial across the numbers only from words about the play', function () {
    const outsAfter = (words: string): number =>
      said(words, { first: 5 }, [
        grounder,
        thrown,
        outAt(5, '2B', SS, SECOND_BASEMAN)
      ]).session.liveData.linescore.outs
    for (const about of ['not in time', 'late', 'too late', 'not quick enough'])
      expect(
        outsAfter(
          `Ground ball to short the runner is ${about} 6-4-3 double play`
        ),
        about
      ).equals(2)
    for (const denial of [
      'no',
      'not a',
      'they didn’t turn the',
      'they couldn’t turn the',
      'almost a',
      'they failed to turn the',
      'too late for the'
    ])
      expect(
        outsAfter(`Ground ball to short ${denial} 6-4-3 double play`),
        denial
      ).equals(1)
    // What the 5-4 alone reads as a denial changes no older double play.
    expect(
      outsAfter('Ground ball to short they almost turned the 6-4-3 double play')
    ).equals(2)
  })

  it('keeps the runner from first where the scorer sent him when the 5-4 is denied', function () {
    const state = said(
      'They try for the 5-4 double play but only get the runner at third, and the runner from first goes to third on the throw.',
      TWO_ON,
      [
        toThird,
        choice,
        outAt(6, '3B', THIRD_BASEMAN),
        { type: 'runnerMovement', runner: 5, to: '3B' }
      ]
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(bases(state)).deep.equals([BATTER, null, 5])
  })
})

describe('strike three in a sentence', function () {
  it('keeps a dropped third strike, said after the pitch, for the screen to ask about', function () {
    const state = settle(
      sayAs(
        'Strike three, but the catcher drops it and the batter beats the throw to first.',
        game(),
        { type: 'pitch', call: 'S' },
        { type: 'pitch', call: 'S' },
        { type: 'pitch', call: 'S' },
        { type: 'result', eventType: 'strikeout' }
      )
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.dictationQuestion?.question).match(/dropped third strike/)
  })

  it('is the strikeout by itself: a strikeout sent after it is dropped too', function () {
    const state = settle(
      sayAs(
        'Foul ball. Swing and a miss. Called strike three.',
        game({ second: 6 }),
        { type: 'pitch', call: 'F' },
        { type: 'pitch', call: 'S' },
        { type: 'pitch', call: 'C' },
        { type: 'result', eventType: 'strikeout' }
      )
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
  })

  it('is the strikeout by itself: an out sent after it is dropped', function () {
    const state = settle(
      sayAs(
        'Foul ball. Swing and a miss. Called strike three.',
        game(),
        { type: 'pitch', call: 'F' },
        { type: 'pitch', call: 'S' },
        { type: 'pitch', call: 'C' },
        {
          type: 'result',
          eventType: 'field_out',
          outBy: 'catch',
          foulCaught: true
        }
      )
    )
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(
      state.session.liveData.plays.allPlays.map(p => p.result.eventType)
    ).deep.equals(['strikeout'])
  })

  it('is the strikeout by itself when the third strike hit the batter: an out sent after it is dropped', function () {
    // Only softball strikes a batter out on his own ball with two strikes.
    const start = game()
    start.session.gameData.rules = softballGame({
      startCount: '0-0',
      fielders: 9
    })
    const state = settle(
      sayAs(
        'Foul ball. Swing and a miss. He hits himself with the ball, strike three.',
        start,
        { type: 'pitch', call: 'F' },
        { type: 'pitch', call: 'S' },
        { type: 'pitch', call: 'U' },
        {
          type: 'result',
          eventType: 'field_out',
          outBy: 'catch',
          foulCaught: true
        }
      )
    )
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(
      state.session.liveData.plays.allPlays.map(p => p.result.eventType)
    ).deep.equals(['strikeout'])
  })
})

describe('a ball a named fielder took, with no place said', function () {
  const PITCHER = 10
  const CATCHER = 11
  const caught: ScoringAction = {
    type: 'result',
    eventType: 'field_out',
    outBy: 'catch'
  }
  const fly = (fielder: number, extra: object = {}): ScoringAction => ({
    type: 'ballInPlay',
    contact: 'swing',
    trajectory: 'fly_ball',
    fielder,
    direction: 'center',
    ...extra
  })
  const landing = (actions: ScoringAction[]): { x: number; z: number } => {
    const inPlay = actions.find(action => action.type === 'ballInPlay')
    if (inPlay?.type !== 'ballInPlay' || inPlay.location == null)
      throw new Error(JSON.stringify(actions))
    return inPlay.location
  }

  it('comes down at the mound for the pitcher, though the model sent center', function () {
    const actions = playDefaults(
      game().session,
      [fly(PITCHER), caught],
      'Fly out to the pitcher'
    )
    expect(landing(actions)).deep.equals({ x: 0, z: -18.44 })
    expect(actions[0]).not.have.property('direction')
    const state = settle(
      sayAs('Fly out to the pitcher', game(), fly(PITCHER), caught)
    )
    const play = state.session.liveData.plays.allPlays.at(-1)
    expect(
      play?.runners.flatMap(runner =>
        (runner.credits ?? []).map(c => `${c.credit} ${c.player?.id}`)
      )
    ).deep.equals([`f_putout ${PITCHER}`])
    nothingToTap(state)
  })

  it('comes down at the mound when the model also sent a depth the words do not say', function () {
    for (const depth of ['infield', 'shallow'] as const)
      expect(
        landing(
          playDefaults(
            game().session,
            [fly(PITCHER, { depth }), caught],
            'Flies out to the pitcher'
          )
        ),
        depth
      ).deep.equals({ x: 0, z: -18.44 })
    expect(
      landing(
        playDefaults(
          game().session,
          [fly(PITCHER, { trajectory: 'line_drive' }), caught],
          'Line drive caught by the pitcher'
        )
      )
    ).deep.equals({ x: 0, z: -18.44 })
  })

  it("comes down at an infielder's spot when the model also sent a depth", function () {
    expect(
      landing(
        playDefaults(
          game().session,
          [fly(SS, { depth: 'shallow' }), caught],
          'Flies out to the shortstop'
        )
      ).x
    ).closeTo(-10.92, 0.1)
  })

  it("comes down just in front of the plate for the catcher's pop", function () {
    const actions = playDefaults(
      game().session,
      [fly(CATCHER, { trajectory: 'popup' }), caught],
      'Pop fly caught by the catcher'
    )
    expect(landing(actions)).deep.equals({ x: 0, z: -4 })
  })

  it("comes down at an outfielder's own spot", function () {
    expect(
      landing(
        playDefaults(
          game().session,
          [fly(LF), caught],
          'Flies out to the left fielder'
        )
      )
    ).deep.equals({ x: -44, z: -69 })
  })

  it('places a ball the model sent with only its fielder, as the prompt asks', function () {
    const bare = (
      fielder: number,
      trajectory: 'fly_ball' | 'popup'
    ): { x: number; z: number } =>
      landing(
        playDefaults(
          game().session,
          [
            { type: 'ballInPlay', contact: 'swing', trajectory, fielder },
            caught
          ],
          'Caught.'
        )
      )
    expect(bare(PITCHER, 'fly_ball')).deep.equals({ x: 0, z: -18.44 })
    expect(bare(SS, 'popup').x).lessThan(0)
    // A placeholder on the plate is no place either.
    expect(
      landing(
        playDefaults(
          game().session,
          [fly(PITCHER, { location: { x: 0, z: 0 } }), caught],
          'Fly out to the pitcher.'
        )
      )
    ).deep.equals({ x: 0, z: -18.44 })
  })

  it('leaves a hit past the fielder the model named its direction', function () {
    const [inPlay] = playDefaults(
      game().session,
      [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'ground_ball',
          fielder: SS,
          direction: 'left'
        },
        { type: 'result', eventType: 'single' }
      ],
      'Ground ball single past the shortstop.'
    )
    expect(inPlay).deep.include({ direction: 'left' })
  })

  describe('a caught foul', function () {
    const foulOut: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch',
      foulCaught: true
    }
    const pop = (fielder: number, direction: Direction): ScoringAction[] => [
      fly(fielder, { trajectory: 'popup', direction, depth: 'shallow' }),
      foulOut
    ]
    /** The play as the Undo line reads it. */
    const line = (
      said: string,
      actions: ScoringAction[]
    ): string | undefined => {
      const before = game()
      const after = settle(sayAs(said, before, ...actions))
      return describePlay(
        before.session,
        after.log.slice(before.log.length),
        after.session
      )?.primary
    }

    it("comes down on his side of foul ground, not where the model's direction sent it", function () {
      // The words and the model's reply from an end-to-end clip.
      const said = 'Foul ball caught by the first baseman.'
      const [inPlay] = playDefaults(
        game().session,
        pop(FIRST_BASEMAN, 'right'),
        said
      )
      expect(inPlay).deep.include({ fielder: FIRST_BASEMAN })
      expect(inPlay).not.have.property('direction')
      const { x, z } = landing([inPlay])
      expect(Math.abs(x)).greaterThan(-z)
      expect(x).greaterThan(0)
      expect(line(said, pop(FIRST_BASEMAN, 'right'))).match(
        / fouls out to first$/
      )
    })

    it("credits a foul nobody placed by the game's rule, not the model's guess", function () {
      // No part of the field, no base and no fielder said: the model's
      // direction and any fielder the words do not name are its guesses. The
      // corner infielder away from the batter catches it (first, for this
      // right-handed batter).
      const said = 'Foul pop up, caught.'
      const guesses: Array<[string, ScoringAction[]]> = [
        [
          'a direction, no fielder',
          [
            {
              type: 'ballInPlay',
              contact: 'swing',
              trajectory: 'popup',
              direction: 'left'
            },
            foulOut
          ]
        ],
        ['a left fielder and his side', pop(LF, 'left')]
      ]
      for (const [what, actions] of guesses) {
        const [inPlay] = playDefaults(game().session, actions, said)
        expect(inPlay, what).deep.include({ fielder: FIRST_BASEMAN })
        expect(inPlay, what).not.have.property('direction')
        expect(line(said, actions), what).match(/ fouls out to first$/)
      }
    })

    it("keeps the catcher's foul pop by the plate, where the words put it", function () {
      // Behind the plate, the backstop and the screen are the catcher's
      // ground: the model's catcher stands, though "catcher" is not said.
      for (const said of [
        'Foul popup behind the plate, caught.',
        'Foul pop back by the backstop, caught.',
        'Popped up foul near the screen, caught.',
        'Foul pop in front of the plate, caught.',
        'Foul pop near home plate, caught.',
        'Popped up foul by home, caught.'
      ]) {
        const [inPlay] = playDefaults(
          game().session,
          [fly(11, { trajectory: 'popup', depth: 'shallow' }), foulOut],
          said
        )
        expect(inPlay, said).deep.include({ fielder: CATCHER })
      }
    })

    it('keeps the fielder a caught foul went to by his base', function () {
      // "To second" names the second baseman, as "the second baseman" does.
      const said = 'He fouls out to second.'
      const actions = [
        fly(SECOND_BASEMAN, { trajectory: 'popup', depth: 'shallow' }),
        foulOut
      ]
      const [inPlay] = playDefaults(game().session, actions, said)
      expect(inPlay).deep.include({ fielder: SECOND_BASEMAN })
    })

    it('drops only an unnamed outfielder from a foul nobody placed, and leaves a foul tip and a said side alone', function () {
      const credited = (
        said: string,
        fielder: number,
        direction: Direction
      ): ScoringAction =>
        playDefaults(game().session, pop(fielder, direction), said)[0]
      // An infielder the model credits is plausibly his: kept, direction
      // dropped.
      const third = credited('Foul pop up, caught.', THIRD_BASEMAN, 'left')
      expect(third).deep.include({ fielder: THIRD_BASEMAN })
      expect(third).not.have.property('direction')
      // A runner crossing the plate places nothing: the model's left fielder
      // is its guess, and the first baseman catches it.
      const runner = credited(
        'Foul popout, the runner on third tags and crosses the plate.',
        LF,
        'left'
      )
      expect(runner).deep.include({ fielder: FIRST_BASEMAN })
      expect(runner).not.have.property('direction')
      // The fielder the scorer names by his name stays.
      expect(
        credited('Foul pop caught by Remy.', SECOND_BASEMAN, 'right')
      ).deep.include({ fielder: SECOND_BASEMAN })
      // A foul tip is the catcher's, as the model sent it.
      expect(credited('Foul tip, caught.', CATCHER, 'left')).deep.include({
        fielder: CATCHER,
        direction: 'left'
      })
      // A side the words say keeps the model's direction on that side.
      expect(
        credited('Foul pop near third, caught by the pitcher.', PITCHER, 'left')
      ).deep.include({ fielder: PITCHER, direction: 'left' })
    })

    it("draws a foul nobody placed where the game's fielder caught it, not where the model put it", function () {
      // The model sent a spot in shallow left and a launch angle with its
      // left fielder: guesses, dropped with him, so the first baseman's
      // catch is drawn on his side of foul ground.
      const [inPlay] = playDefaults(
        game().session,
        [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'popup',
            fielder: LF,
            direction: 'left',
            depth: 'shallow',
            location: { x: -60, z: 40 },
            launchAngle: 70
          },
          foulOut
        ],
        'Foul pop, caught.'
      )
      expect(inPlay).deep.include({ fielder: FIRST_BASEMAN })
      expect(inPlay).not.have.property('launchAngle')
      expect(landing([inPlay]).x).greaterThan(0)
    })

    it('keeps the fielder and side of a foul caught at the wall or the fence', function () {
      for (const said of [
        'Foul fly caught at the wall.',
        'Foul fly caught against the fence.'
      ]) {
        const [inPlay] = playDefaults(
          game().session,
          [
            fly(LF, {
              trajectory: 'fly_ball',
              direction: 'left',
              depth: 'deep'
            }),
            foulOut
          ],
          said
        )
        expect(inPlay, said).deep.include({
          fielder: LF,
          direction: 'left',
          depth: 'deep'
        })
      }
    })

    it("drops the model's distance and an unsaid trajectory for a foul nobody placed", function () {
      // A distance and a fly the words never said would draw the first
      // baseman's catch far out as a fly: it is a popup by his base.
      const [popped] = playDefaults(
        game().session,
        [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'fly_ball',
            fielder: LF,
            direction: 'left',
            distanceFeet: 220
          },
          foulOut
        ],
        'Foul ball, caught.'
      )
      expect(popped).deep.include({
        fielder: FIRST_BASEMAN,
        trajectory: 'popup'
      })
      expect(popped).not.have.property('distanceFeet')
      // Drawn where the same play sent with no distance is.
      const [plain] = playDefaults(
        game().session,
        [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'fly_ball',
            fielder: LF,
            direction: 'left'
          },
          foulOut
        ],
        'Foul ball, caught.'
      )
      expect(landing([popped])).deep.equals(landing([plain]))
      // A trajectory the words say is theirs.
      const [flied] = playDefaults(
        game().session,
        [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'line_drive',
            fielder: LF,
            direction: 'left'
          },
          foulOut
        ],
        'Foul fly, caught.'
      )
      expect(flied).deep.include({
        fielder: FIRST_BASEMAN,
        trajectory: 'fly_ball'
      })
    })

    it('reads foul territory and the foul line as no place for a caught foul', function () {
      // "In foul territory" says it was foul, not which side.
      for (const said of [
        'He flies out in foul territory, foul ball caught.',
        'Foul pop near the foul line, caught.'
      ]) {
        const [inPlay] = playDefaults(
          game().session,
          pop(FIRST_BASEMAN, 'left'),
          said
        )
        expect(inPlay, said).deep.include({ fielder: FIRST_BASEMAN })
        expect(inPlay, said).not.have.property('direction')
      }
    })

    it('keeps a direction the words say', function () {
      for (const [said, fielder, direction] of [
        [
          'Fouls out to the third baseman on the left side.',
          THIRD_BASEMAN,
          'left'
        ],
        [
          'Foul pop caught by the first baseman down the right field line.',
          FIRST_BASEMAN,
          'right'
        ]
      ] as const) {
        const [inPlay] = playDefaults(
          game().session,
          pop(fielder, direction),
          said
        )
        expect(inPlay, said).deep.include({ fielder, direction })
        expect(line(said, pop(fielder, direction)), said).match(
          new RegExp(` fouls out to ${direction}$`)
        )
      }
    })
  })

  it('reads "right" beside the plate or a fielder, and a side retired, as no place', function () {
    for (const said of [
      'Pop up right behind the mound, the pitcher has it.',
      'Popped up right over the plate, the pitcher has it.',
      'Fly out to the pitcher, two left on base.',
      'Fly out to the pitcher, and he retires the side.',
      'Fly out to the pitcher, the runner on first left early.',
      'Fastball down the middle, he pops it up to the pitcher.',
      'Slider on the outside corner, flies out to the pitcher.',
      'Paints the corner, then a fly out to the pitcher.'
    ])
      expect(
        landing(playDefaults(game().session, [fly(PITCHER), caught], said)),
        said
      ).deep.equals({ x: 0, z: -18.44 })
  })

  it('reads "right back to" and "right in front of" as no side', function () {
    expect(
      landing(
        playDefaults(
          game().session,
          [
            fly(PITCHER, { trajectory: 'line_drive', direction: 'right' }),
            caught
          ],
          'Line drive right back to the pitcher'
        )
      )
    ).deep.equals({ x: 0, z: -18.44 })
    expect(
      landing(
        playDefaults(
          game().session,
          [fly(CATCHER, { trajectory: 'popup' }), caught],
          'Pop up right in front of the plate, the catcher has it'
        )
      )
    ).deep.equals({ x: 0, z: -4 })
  })

  it('keeps a place the words say', function () {
    for (const [said, direction] of [
      ['Fly out to left center, caught by the center fielder', 'left_center'],
      ['Single down the line, the third baseman dives', 'left'],
      ['Fly out to the left fielder in left field', 'left'],
      ['Ground ball up the middle, the pitcher knocks it down', 'center'],
      ['Fly out to the right fielder in the corner', 'right'],
      ['Pop fly toward the line, the first baseman has it', 'right'],
      ['Fly out to left on the run, the center fielder makes the catch', 'left']
    ] as const) {
      const [inPlay] = playDefaults(
        game().session,
        [fly(PITCHER, { direction }), caught],
        said
      )
      expect(inPlay, said).deep.include({ direction })
    }
  })

  it("places an infield pop by the depth the words say, on its fielder's bearing", function () {
    const [inPlay] = playDefaults(
      game().session,
      [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'popup',
          fielder: THIRD_BASEMAN,
          depth: 'infield'
        },
        caught
      ],
      'Infield pop to the third baseman, caught.'
    )
    expect(inPlay).deep.include({ depth: 'infield' })
    expect(inPlay).not.have.property('direction')
  })
})

describe('a swing on a wild pitch', function () {
  it('is a swinging strike and the wild pitch moves the runner, with nothing asked', function () {
    const state = settle(
      sayAs(
        "Wild pitch, he steals third, but the batter's swinging",
        game({ second: 6 }),
        { type: 'pitch', call: 'S' },
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 6, to: '3B' }]
        }
      )
    )
    const linescore = state.session.liveData.linescore
    expect([linescore.balls, linescore.strikes]).deep.equals([0, 1])
    expect(bases(state)).deep.equals([null, null, 6])
    expect(state.dictationQuestion).equals(undefined)
    expect(state.dictation?.problem).equals(undefined)
  })
})

describe('a runner who holds', function () {
  const holdSaid =
    'Double to left center, and the runner on second holds at third'
  const toLeftCenter: ScoringAction = {
    type: 'ballInPlay',
    contact: 'swing',
    direction: 'left_center'
  }
  const double: ScoringAction = { type: 'result', eventType: 'double' }
  const holdsAtThird: ScoringAction = {
    type: 'runnerMovement',
    runner: 6,
    to: '3B'
  }
  for (const [when, actions] of [
    ['after the double', [toLeftCenter, double, holdsAtThird]],
    ['before the double', [holdsAtThird, toLeftCenter, double]],
    ['between the ball and the double', [toLeftCenter, holdsAtThird, double]],
    ['not at all', [toLeftCenter, double]]
  ] as const)
    it(`stays on third on a double, the hold sent ${when}`, function () {
      const state = settle(sayAs(holdSaid, game({ second: 6 }), ...actions))
      expect(state.session.liveData.linescore.teams.away.runs).equals(0)
      expect(bases(state)).deep.equals([null, BATTER, 6])
      nothingToTap(state)
    })

  it('is held by name, or as the only runner on', function () {
    for (const said of [
      'Double to left center, and number 6 holds at third.',
      'Double to left center, the runner holds at third.',
      'Double to left center, the runner on second is held up at third.'
    ]) {
      const state = settle(
        sayAs(said, game({ second: 6 }), toLeftCenter, double)
      )
      expect(state.session.liveData.linescore.teams.away.runs, said).equals(0)
      expect(bases(state), said).deep.equals([null, BATTER, 6])
    }
  })

  it('is held by his whole name or his last', function () {
    for (const said of [
      'Double to left center, Casey Jones holds at third.',
      'Double to left center, Jones holds at third.'
    ]) {
      const start = game({ second: 6 })
      const player = start.session.gameData.players[6]
      player.fullName = 'Casey Jones'
      player.lastName = 'Jones'
      const state = settle(sayAs(said, start, toLeftCenter, double))
      expect(state.session.liveData.linescore.teams.away.runs, said).equals(0)
      expect(bases(state), said).deep.equals([null, BATTER, 6])
    }
  })

  it('leaves out a hold the bases cannot take, and scores the rest', function () {
    // The double sends the runner from first to third: the runner from
    // second cannot be held there too.
    for (const actions of [
      [toLeftCenter, double, holdsAtThird],
      [holdsAtThird, toLeftCenter, double],
      [toLeftCenter, double]
    ]) {
      const state = settle(
        sayAs(
          'Double to left center, the runner on second holds at third',
          game({ first: 5, second: 6 }),
          ...actions
        )
      )
      expect(state.dictation?.problem).equals(undefined)
      expect(bases(state)).deep.equals([null, BATTER, 5])
      expect(state.session.liveData.linescore.teams.away.runs).equals(1)
    }
  })

  it('names one runner of two by his base', function () {
    const state = settle(
      sayAs(
        'Double to left center, and the runner on second holds at third.',
        game({ second: 6, third: 7 }),
        toLeftCenter,
        double
      )
    )
    expect(bases(state)).deep.equals([null, BATTER, 6])
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
    nothingToTap(state)
  })

  it('leaves a runner who took a base before the pitch to the hit', function () {
    const before: ScoringAction[] = [
      { type: 'pitch', call: 'B' },
      {
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [{ runner: 6, to: '3B' }]
      },
      { type: 'runnerMovement', runner: 6, to: 'home' }
    ]
    const said =
      'Wild pitch, he takes third and scores, then a double to left center.'
    const done = completeSentence(
      game({ second: 6 }).session,
      [...before, toLeftCenter, double],
      said
    )
    expect(
      'actions' in done && done.actions.slice(0, 4).map(a => a.type)
    ).deep.equals(['pitch', 'batteryEvent', 'runnerMovement', 'ballInPlay'])
    const state = settle(
      sayAs(said, game({ second: 6 }), ...before, toLeftCenter, double)
    )
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
    expect(bases(state)).deep.equals([null, BATTER, null])
  })

  it('holds a runner at his own base against the hit', function () {
    const state = settle(
      sayAs(
        'Single to right, number 7 stays at third.',
        game({ third: 7 }),
        { type: 'ballInPlay', contact: 'swing', direction: 'right' },
        { type: 'result', eventType: 'single' }
      )
    )
    expect(state.session.liveData.linescore.teams.away.runs).equals(0)
    expect(bases(state)).deep.equals([BATTER, null, 7])
  })

  it('leaves a move from his own steal or a throw before the hit where it was', function () {
    const single: ScoringAction = { type: 'result', eventType: 'single' }
    const toRight: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      direction: 'right'
    }
    const state = settle(
      sayAs(
        'He steals second and takes third when the throw gets away, then a single to right.',
        game({ first: 5 }),
        { type: 'baseRunning', runner: 5, kind: 'steal', to: '2B' },
        {
          type: 'runnerMovement',
          runner: 5,
          to: '3B',
          reason: 'Throwing Error'
        },
        toRight,
        single
      )
    )
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
    expect(bases(state)).deep.equals([BATTER, null, null])
    const stole = playDefaults(
      game({ second: 6 }).session,
      [
        { type: 'runnerMovement', runner: 6, to: '3B', reason: 'Steal' },
        toLeftCenter,
        double
      ],
      'He steals third, then a double to left center.'
    )
    expect(stole.map(action => action.type)).deep.equals([
      'runnerMovement',
      'ballInPlay',
      'result'
    ])
  })

  it('holds a runner a wild pitch moved earlier in the sentence', function () {
    const state = settle(
      sayAs(
        'Swing and a miss, wild pitch, he takes second. Next pitch, double to left center, he holds at third.',
        game({ first: 5 }),
        { type: 'pitch', call: 'S' },
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 5, to: '2B' }]
        },
        { type: 'runnerMovement', runner: 5, to: '3B' },
        toLeftCenter,
        double
      )
    )
    expect(state.session.liveData.linescore.teams.away.runs).equals(0)
    expect(bases(state)).deep.equals([null, BATTER, 5])
  })

  it("leaves the batter's own hold to the batter", function () {
    for (const said of [
      'Double to left, he holds at second.',
      'Double to left, the batter-runner holds at second.'
    ])
      expect(
        playDefaults(
          game({ first: 5 }).session,
          [
            { type: 'ballInPlay', contact: 'swing', direction: 'left' },
            { type: 'result', eventType: 'double' }
          ],
          said
        ).filter(
          action => action.type === 'runnerMovement' && action.runner === 5
        ),
        said
      ).deep.equals([])
  })

  it('does not add a hold the words do not say, nor one on an out', function () {
    const said = (
      transcript: string,
      ...actions: ScoringAction[]
    ): ScoringAction[] =>
      playDefaults(game({ second: 6 }).session, actions, transcript)
    expect(
      said('Double to left center, he scores.', toLeftCenter, double).filter(
        action => action.type === 'runnerMovement'
      )
    ).deep.equals([])
    expect(
      said(
        'Ground out to short, the runner on second holds at third.',
        grounder,
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      ).filter(
        action => action.type === 'runnerMovement' && action.runner === 6
      )
    ).deep.equals([])
  })

  it('stays on third on a single, which would otherwise send him home', function () {
    const state = settle(
      sayAs(
        'Line drive single to left, the runner holds at third.',
        game({ third: 6 }),
        { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
        { type: 'result', eventType: 'single' },
        { type: 'runnerMovement', runner: 6, to: '3B' }
      )
    )
    expect(state.session.liveData.linescore.teams.away.runs).equals(0)
    expect(bases(state)).deep.equals([BATTER, null, 6])
    nothingToTap(state)
  })

  it('stays on third when the hold is said before the single', function () {
    const state = settle(
      sayAs(
        'Single to left, the runner holds at third.',
        game({ third: 6 }),
        { type: 'runnerMovement', runner: 6, to: '3B' },
        { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
        { type: 'result', eventType: 'single' }
      )
    )
    expect(state.session.liveData.linescore.teams.away.runs).equals(0)
    expect(bases(state)).deep.equals([BATTER, null, 6])
  })

  it('is not moved, and the rest of the sentence stands', function () {
    const state = settle(
      sayAs(
        'Ground out to short, the runner holds.',
        game({ second: 6 }),
        grounder,
        {
          type: 'result',
          eventType: 'field_out',
          outBy: 'throw'
        },
        { type: 'runnerMovement', runner: 6, to: '2B' }
      )
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(bases(state)).deep.equals([null, 6, null])
    nothingToTap(state)
  })
})

describe('a base an infielder took for the out', function () {
  function at(
    outs: number,
    bases: { first?: number; second?: number; third?: number }
  ): ScoringState {
    const state = game(bases)
    state.session.liveData.linescore.outs = outs
    return state
  }
  const to = (fielder: number): ScoringAction => ({
    type: 'ballInPlay',
    contact: 'swing',
    trajectory: 'ground_ball',
    fielder
  })
  const thrownOut: ScoringAction = {
    type: 'result',
    eventType: 'field_out',
    outBy: 'throw'
  }
  const runs = (state: ScoringState): number =>
    state.session.liveData.linescore.teams.away.runs
  const outsOf = (state: ScoringState): number =>
    state.session.liveData.linescore.outs
  const half = (state: ScoringState): boolean =>
    state.session.liveData.linescore.isTopInning
  /** Each out, without the spots the field gives its throws. */
  const outsIn = (actions: readonly ScoringAction[]): ScoringAction[] =>
    actions.flatMap(action => {
      if (action.type !== 'runnerMovement' || action.out !== true) return []
      const { locations: _spots, ...out } = action
      return [out]
    })
  const shortstop = game().session.gameData.players[SS].fullName

  it("reads the base a fielder took, and never a runner's", function () {
    const bases = (words: string): string[] =>
      baseOutsSaid(words).map(out => out.base)
    expect(
      bases("Grounder to short, who tags second for fielder's choice.")
    ).deep.equals(['2B'])
    expect(bases('He steps on third.')).deep.equals(['3B'])
    expect(bases('Paul takes third base for the out.')).deep.equals(['3B'])
    expect(
      bases('Grounder to third, he tags. Third base for the out.')
    ).deep.equals(['3B'])
    expect(bases('Force at home.')).deep.equals(['home'])
    expect(bases('The runner is forced at second.')).deep.equals(['2B'])
    expect(
      bases('The third baseman takes third base for the out.')
    ).deep.equals(['3B'])
    expect(bases('He throws to second for the out.')).deep.equals(['2B'])
    expect(bases('He throws home for the force.')).deep.equals(['home'])
    for (const words of [
      'The runner tags up and scores.',
      'He tagged first.',
      'Casey takes second on the throw.',
      'Single, and Remy gets to third.',
      'The third baseman takes third.',
      'Sacrifice bunt to the shortstop, and Player 6 takes third.',
      'Ground ball to short, out at first, and the runner takes third.',
      'Fly ball to the center fielder, caught, and the runner tags up and takes home.',
      'Ground out, second to first. The runner touches third and stays.',
      'Line drive to second base for the out.',
      'Ground ball to third base for the out.'
    ])
      expect(bases(words), words).deep.equals([])
    expect(baseOutsSaid('The shortstop steps on second.')[0].by).equals('SS')
    expect(baseOutsSaid('He throws to second for the out.')[0].thrown).equals(
      true
    )
  })

  it("puts the runner out at second, with the shortstop, on a fielder's choice the model left without him", function () {
    const words =
      "And it's a grounder to the shortstop. Who tags second for fielder's choice."
    const sentence = playDefaults(
      at(1, { first: 7 }).session,
      [to(SS), choice],
      words
    )
    expect(sentence.slice(0, 2)).deep.equals([to(SS), choice])
    expect(outsIn(sentence)).deep.equals([
      {
        type: 'runnerMovement',
        runner: 7,
        to: '2B',
        out: true,
        reason: 'Force Out',
        fielders: [SS]
      }
    ])
    const after = settle(sayAs(words, at(1, { first: 7 }), to(SS), choice))
    expect(outsOf(after)).equals(2)
    expect(bases(after)).deep.equals([BATTER, null, null])
    nothingToTap(after)
  })

  for (const outs of [0, 2])
    it(`makes "takes third base for the out" the runner forced at third, not the batter at first (${outs} out)`, function () {
      const words =
        'Grounder to third, and the third baseman takes third base for the out.'
      const sentence = playDefaults(
        at(outs, { first: 7, second: 8 }).session,
        [to(THIRD_BASEMAN), thrownOut],
        words
      )
      expect(sentence.filter(action => action.type === 'result')).deep.equals([
        choice
      ])
      expect(outsIn(sentence)).deep.equals([
        {
          type: 'runnerMovement',
          runner: 8,
          to: '3B',
          out: true,
          reason: 'Force Out',
          fielders: [THIRD_BASEMAN]
        }
      ])
      const after = settle(
        sayAs(
          words,
          at(outs, { first: 7, second: 8 }),
          to(THIRD_BASEMAN),
          thrownOut
        )
      )
      if (outs === 2) {
        expect(outsOf(after)).equals(0)
        expect(half(after)).equals(false)
      } else {
        expect(outsOf(after)).equals(1)
        expect(bases(after)).deep.equals([BATTER, 7, null])
      }
    })

  it('credits a throw to the base to its cover, a runner not forced as thrown out, and leaves a base nobody could be put out at', function () {
    const thrown = playDefaults(
      at(0, { first: 7 }).session,
      [to(THIRD_BASEMAN), choice],
      'Grounder to third, he throws to second for the out.'
    )
    expect(outsIn(thrown)).deep.equals([
      {
        type: 'runnerMovement',
        runner: 7,
        to: '2B',
        out: true,
        reason: 'Force Out',
        fielders: [THIRD_BASEMAN, SECOND_BASEMAN]
      }
    ])
    const tagged = playDefaults(
      at(0, { second: 8 }).session,
      [to(THIRD_BASEMAN), choice],
      'Grounder to third, and he tags third for the out.'
    )
    expect(outsIn(tagged)).deep.equals([
      {
        type: 'runnerMovement',
        runner: 8,
        to: '3B',
        out: true,
        reason: 'Ground Out',
        fielders: [THIRD_BASEMAN]
      }
    ])
    const empty = [to(THIRD_BASEMAN), thrownOut]
    expect(
      playDefaults(at(0, {}).session, empty, 'He steps on third for the out.')
    ).deep.equals(playDefaults(at(0, {}).session, empty, 'Grounder to third.'))
  })

  it('keeps the batter out at first when the words put him out there too, and a double play at second', function () {
    const both = playDefaults(
      at(0, { first: 7, second: 8 }).session,
      [to(THIRD_BASEMAN), thrownOut],
      'Grounder to third, he steps on third and throws to first, double play.'
    )
    expect(both.find(action => action.type === 'result')).deep.equals(thrownOut)
    expect(outsIn(both)[0]).deep.includes({
      runner: 8,
      to: '3B',
      fielders: [THIRD_BASEMAN]
    })
    const pivot = playDefaults(
      at(0, { first: 7, second: 8 }).session,
      [to(THIRD_BASEMAN), thrownOut],
      'Grounder to third, he tags. Third base for the out, and double play at second.'
    )
    expect(pivot.find(action => action.type === 'result')).deep.equals(choice)
    expect(
      outsIn(pivot).map(
        out => out.type === 'runnerMovement' && [out.runner, out.to]
      )
    ).deep.equals([
      [8, '3B'],
      [7, '2B']
    ])
  })

  describe('a force and an overthrow at first', function () {
    const words =
      "And it's a grounder to the shortstop, he tags second for the out, but overthrows first. For an error, and batter is safe."
    const force: ScoringAction = {
      type: 'runnerMovement',
      runner: 7,
      to: '2B',
      out: true,
      reason: 'Force Out'
    }
    const error: ScoringAction = {
      type: 'fieldingPlay',
      fielders: [SS],
      error: SS,
      errorKind: 'throwing'
    }
    const bare: ScoringAction = {
      type: 'fieldingPlay',
      fielders: [SS],
      error: SS
    }
    const errorResult: ScoringAction = {
      type: 'result',
      eventType: 'field_error'
    }
    const forms: Array<[string, ScoringAction[]]> = [
      ['the out before the error', [to(SS), force, errorResult, error]],
      ['the error before the out', [to(SS), errorResult, error, force]],
      ['no errorKind', [to(SS), force, errorResult, bare]],
      ['no fieldingPlay', [to(SS), force, errorResult]],
      ['no result', [to(SS), error, force]]
    ]
    for (const [form, said] of forms)
      it(`charges the throw to first after the force (${form})`, function () {
        expect(
          playDefaults(at(0, { first: 7 }).session, said, words)
        ).deep.equals([
          to(SS),
          errorResult,
          {
            type: 'fieldingPlay',
            fielders: [SS, FIRST_BASEMAN],
            error: SS,
            errorKind: 'throwing'
          },
          { ...force, fielders: [SS] }
        ])
        const after = settle(sayAs(words, at(0, { first: 7 }), ...said))
        expect(outsOf(after)).equals(1)
        expect(after.session.liveData.linescore.teams.home.errors).equals(1)
        expect(bases(after)).deep.equals([BATTER, null, null])
        expect(after.dictation?.problem).equals(undefined)
      })

    for (const [form, said] of forms)
      it(`ends the half on the force with two out, leaving the error out (${form})`, function () {
        const done = sentenceDefaults(at(2, { first: 7 }).session, said, words)
        expect(done.actions).deep.equals([
          to(SS),
          choice,
          { ...force, fielders: [SS] }
        ])
        expect(done.leftOut).deep.equals([`the error by ${shortstop}`])
        const after = settle(sayAs(words, at(2, { first: 7 }), ...said))
        expect(half(after)).equals(false)
        expect(after.session.liveData.linescore.teams.home.errors).equals(0)
        expect(after.dictation?.note).equals(
          `Left out after the third out: the error by ${shortstop}`
        )
      })

    for (const wild of [
      'Grounder to short, he steps on second, but his throw sails past first.',
      'Grounder to short, he steps on second, then an errant throw to first.',
      'Grounder to short, he steps on second, and throws it past the first baseman.'
    ])
      it(`leaves out an error any wild throw's words put after the third out: ${wild}`, function () {
        const after = settle(
          sayAs(wild, at(2, { first: 7 }), to(SS), thrownOut)
        )
        expect(after.dictation?.problem).equals(undefined)
        expect(half(after)).equals(false)
        expect(after.session.liveData.linescore.teams.home.errors).equals(0)
        expect(after.dictation?.note).match(/the error by/)
      })
  })

  describe('a run after the third out', function () {
    const popup: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      trajectory: 'popup',
      fielder: LF
    }
    const caught: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const home: ScoringAction = {
      type: 'runnerMovement',
      runner: 8,
      to: 'home'
    }

    for (const [words, said] of [
      [
        "Pop fly to left field. And it's caught for the out, but the runner tags up and takes home.",
        [popup, caught, home]
      ],
      [
        'Pop fly to left, the runner tags and scores, and the left fielder makes the catch for the third out.',
        [popup, caught, home]
      ],
      [
        'Pop fly to left, the runner tags and scores, and the left fielder makes the catch for the third out.',
        [popup, home, caught]
      ],
      [
        'Pop fly to left, the runner tags and scores, and the left fielder makes the catch for the third out.',
        [home, popup, caught]
      ]
    ] as Array<[string, ScoringAction[]]>)
      it(`scores nothing after a catch makes it: ${said.map(action => action.type).join(', ')}`, function () {
        const after = settle(
          sayAs(words, at(2, { second: 7, third: 8 }), ...said)
        )
        expect(runs(after)).equals(0)
        expect(half(after)).equals(false)
        expect(after.dictation?.note).equals(
          'Left out after the third out: Player 8 scoring'
        )
      })

    it('scores nothing before a ground out at first makes it', function () {
      const after = settle(
        sayAs(
          'Grounder to short, the runner scores, and he throws him out at first.',
          at(2, { third: 8 }),
          to(SS),
          home,
          thrownOut
        )
      )
      expect(runs(after)).equals(0)
      expect(half(after)).equals(false)
    })

    it('keeps a run scored on a wild pitch before the catch', function () {
      const done = sentenceDefaults(
        at(2, { first: 7, third: 8 }).session,
        [
          { type: 'pitch', call: 'B' },
          {
            type: 'batteryEvent',
            kind: 'wild_pitch',
            advances: [{ runner: 8, to: 'home' }]
          },
          popup,
          caught
        ],
        'Wild pitch, the runner on third scores. Then a fly out to left for the third out.'
      )
      expect(done.leftOut).deep.equals([])
    })

    it('keeps a run sent on its own before the ball, said before it', function () {
      const done = sentenceDefaults(
        at(2, { first: 7, third: 8 }).session,
        [
          { type: 'pitch', call: 'B' },
          {
            type: 'batteryEvent',
            kind: 'wild_pitch',
            advances: [{ runner: 7, to: '2B' }]
          },
          home,
          popup,
          caught
        ],
        'Wild pitch, the runner on first takes second and the runner on third scores. Then a fly out to left for the third out.'
      )
      expect(done.leftOut).deep.equals([])
      expect(done.actions).deep.includes(home)
    })

    it('counts an out the sentence made before the ball toward the third', function () {
      const after = settle(
        sayAs(
          'Player 7 caught stealing second. Then a fly out to left, and Player 8 tags and scores.',
          at(1, { first: 7, third: 8 }),
          {
            type: 'baseRunning',
            kind: 'caught_stealing',
            runner: 7,
            to: '2B'
          },
          popup,
          caught,
          home
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(runs(after)).equals(0)
      expect(half(after)).equals(false)
      expect(after.dictation?.note).match(/scoring/)
    })

    it('drops nothing when the third out ends the sentence, or the outs stay under three', function () {
      const words =
        "Pop fly to left. And it's caught for the out, but the runner tags up and takes home."
      for (const outs of [0, 1])
        expect(
          sentenceDefaults(
            at(outs, { third: 8 }).session,
            [popup, caught, home],
            words
          ).leftOut
        ).deep.equals([])
      expect(
        sentenceDefaults(
          at(2, { third: 8 }).session,
          [popup, caught],
          'Caught for the third out.'
        ).leftOut
      ).deep.equals([])
    })

    it("counts a run the words put before a runner's third out, sent after it", function () {
      const words =
        'Single to left, the runner scores, and the batter is thrown out going to second.'
      const single: ScoringAction[] = [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'line_drive',
          fielder: LF
        },
        { type: 'result', eventType: 'single' }
      ]
      const out: ScoringAction = {
        type: 'runnerMovement',
        runner: BATTER,
        to: '2B',
        out: true,
        reason: 'Ground Out',
        fielders: [LF, SECOND_BASEMAN]
      }
      const done = sentenceDefaults(
        at(2, { third: 8 }).session,
        [...single, out, home],
        words
      )
      expect(done.leftOut).deep.equals([])
      expect(done.actions.indexOf(home)).lessThan(done.actions.indexOf(out))
      const after = settle(
        sayAs(words, at(2, { third: 8 }), ...single, out, home)
      )
      expect(runs(after)).equals(1)
      expect(half(after)).equals(false)
    })
  })

  it("leaves a fielder's choice's calls after its third out to the rules", function () {
    const said: ScoringAction[] = [
      to(THIRD_BASEMAN),
      choice,
      {
        type: 'runnerMovement',
        runner: 8,
        to: 'home',
        out: true,
        fielders: [THIRD_BASEMAN]
      },
      { type: 'runnerMovement', runner: 7, to: '3B' }
    ]
    const done = sentenceDefaults(
      at(2, { second: 7, third: 8 }).session,
      said,
      "Ground ball to the third baseman for a fielder's choice. He tags the runner from third out himself at home. The runner from second is safe at third."
    )
    expect(done.leftOut).deep.equals([])
    expect(
      done.actions.some(
        action => action.type === 'runnerMovement' && action.runner === 7
      )
    ).equals(true)
  })

  it('puts the base out on the runner there, not on a player the model guessed who is on no base', function () {
    const pitcher = 10
    const sentence = playDefaults(
      at(0, { first: 7, second: 8 }).session,
      [
        to(THIRD_BASEMAN),
        choice,
        {
          type: 'runnerMovement',
          runner: pitcher,
          to: '3B',
          out: true,
          reason: 'Force Out'
        }
      ],
      'Grounder to third, and the third baseman takes third base for the out.'
    )
    expect(
      outsIn(sentence).map(out => out.type === 'runnerMovement' && out.runner)
    ).deep.equals([8])
  })
  it('puts the base out on the runner forced there, not on another runner the model named', function () {
    const sentence = playDefaults(
      at(0, { first: 7, second: 8 }).session,
      [
        to(THIRD_BASEMAN),
        {
          type: 'runnerMovement',
          runner: 7,
          to: '3B',
          out: true,
          reason: 'Force Out',
          fielders: [THIRD_BASEMAN]
        },
        choice
      ],
      'Grounder to third, and the third baseman takes third base for the out.'
    )
    expect(
      outsIn(sentence).map(out => out.type === 'runnerMovement' && out.runner)
    ).deep.equals([8])
  })

  describe('words that are no base out', function () {
    it("leaves out a run the words put after a runner's third out", function () {
      const after = settle(
        sayAs(
          'Single to right, Player 7 is thrown out at third for the third out, and then Player 8 scores.',
          at(2, { second: 7, third: 8 }),
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'line_drive',
            fielder: 18,
            direction: 'right'
          },
          { type: 'result', eventType: 'single' },
          {
            type: 'runnerMovement',
            runner: 7,
            to: '3B',
            out: true,
            reason: 'Ground Out',
            fielders: [18, THIRD_BASEMAN]
          },
          { type: 'runnerMovement', runner: 8, to: 'home' }
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(runs(after)).equals(0)
      expect(half(after)).equals(false)
      expect(after.dictation?.note).match(/scoring/)
    })

    it('keeps the double play when the words throw to 1st or to the first baseman', function () {
      for (const words of [
        'Grounder to short, he steps on second and throws to 1st.',
        'Grounder to short, he steps on second and throws to the first baseman.',
        'Grounder to short, he steps on second and fires it over to the first baseman, two outs.'
      ]) {
        const after = settle(
          sayAs(words, at(0, { first: 7 }), to(SS), thrownOut)
        )
        expect(after.dictation?.problem, words).equals(undefined)
        expect(outsOf(after), words).equals(2)
        expect(bases(after), words).deep.equals([null, null, null])
      }
      // The ball to the first baseman is where it went.
      const choice = settle(
        sayAs(
          'Grounder to the first baseman, he throws to second for the force.',
          at(0, { first: 7 }),
          to(FIRST_BASEMAN),
          thrownOut
        )
      )
      expect(outsOf(choice)).equals(1)
      expect(bases(choice)).deep.equals([BATTER, null, null])
    })

    it('holds a runner said to move after the third out at the base the hit forced him to', function () {
      const single: ScoringAction[] = [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'line_drive',
          fielder: 18,
          direction: 'right'
        },
        { type: 'result', eventType: 'single' },
        {
          type: 'runnerMovement',
          runner: 8,
          to: 'home',
          out: true,
          reason: 'Ground Out',
          fielders: [18, 11]
        }
      ]
      // Named as scorers name them: by first name.
      const named = (): ScoringState => {
        const state = at(2, { first: 7, second: 8 })
        state.session.gameData.players[7].firstName = 'Casey'
        state.session.gameData.players[8].firstName = 'Drew'
        return state
      }
      for (const [base, words, left] of [
        ['3B', 'Casey goes to third.', true],
        ['2B', 'Casey goes to second.', false]
      ] as const) {
        const said = `Single to right, Drew is thrown out at home for the third out, and ${words}`
        const after = settle(
          sayAs(said, named(), ...single, {
            type: 'runnerMovement',
            runner: 7,
            to: base
          })
        )
        expect(after.dictation?.problem, said).equals(undefined)
        expect(runs(after), said).equals(0)
        expect(half(after), said).equals(false)
        expect(after.dictation?.note != null, said).equals(left)
      }
    })

    it('leaves a wild throw to second, after a force at third, as the model sent it', function () {
      const words =
        'Grounder to third, he steps on third for the force, then throws it away at second, and the batter is safe at first.'
      const force: ScoringAction = {
        type: 'runnerMovement',
        runner: 8,
        to: '3B',
        out: true,
        fielders: [THIRD_BASEMAN]
      }
      const safe: ScoringAction[] = [
        { type: 'runnerMovement', runner: 7, to: '2B' },
        { type: 'runnerMovement', runner: BATTER, to: '1B' }
      ]
      // The words throw it away at second: no overthrow of first.
      const after = settle(
        sayAs(
          words,
          at(0, { first: 7, second: 8 }),
          to(THIRD_BASEMAN),
          choice,
          force,
          ...safe
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(after.session.liveData.linescore.teams.home.errors).equals(0)
      expect(outsOf(after)).equals(1)
      // The model's own error on the throw to second is not made one to first.
      const sent = sentenceDefaults(
        at(0, { first: 7, second: 8 }).session,
        [
          to(THIRD_BASEMAN),
          choice,
          force,
          {
            type: 'fieldingPlay',
            fielders: [THIRD_BASEMAN, SECOND_BASEMAN],
            error: THIRD_BASEMAN,
            errorKind: 'throwing'
          },
          ...safe
        ],
        'Grounder to third, he steps on third for the force, then throws it away. The batter is safe.'
      ).actions
      expect(
        sent.some(
          action =>
            action.type === 'result' && action.eventType === 'field_error'
        )
      ).equals(false)
      expect(sent).deep.includes({
        type: 'fieldingPlay',
        fielders: [THIRD_BASEMAN, SECOND_BASEMAN],
        error: THIRD_BASEMAN,
        errorKind: 'throwing'
      })
    })

    it('never moves a runner back to hold him after a third out', function () {
      const named = (): ScoringState => {
        const state = at(2, { second: 8 })
        state.session.gameData.players[8].firstName = 'Drew'
        return state
      }
      const ball: ScoringAction = {
        type: 'ballInPlay',
        contact: 'swing',
        trajectory: 'line_drive',
        fielder: 18,
        direction: 'right'
      }
      const batterOut: ScoringAction = {
        type: 'runnerMovement',
        runner: BATTER,
        to: '2B',
        out: true,
        reason: 'Ground Out',
        fielders: [18, SS]
      }
      for (const [said, actions] of [
        [
          'Single to right, the batter is thrown out trying for second for the third out, and then Drew scores.',
          [
            ball,
            { type: 'result', eventType: 'single' },
            batterOut,
            { type: 'runnerMovement', runner: 8, to: 'home' }
          ]
        ],
        [
          'Single to right, Drew goes to third, the batter is thrown out trying for second for the third out, and then Drew scores.',
          [
            ball,
            { type: 'result', eventType: 'single' },
            { type: 'runnerMovement', runner: 8, to: '3B' },
            batterOut,
            { type: 'runnerMovement', runner: 8, to: 'home' }
          ]
        ]
      ] as Array<[string, ScoringAction[]]>) {
        const after = settle(sayAs(said, named(), ...actions))
        expect(after.dictation?.problem, said).equals(undefined)
        expect(runs(after), said).equals(0)
        expect(half(after), said).equals(false)
        expect(
          after.log.some(
            action =>
              action.type === 'runnerMovement' &&
              action.runner === 8 &&
              action.to === '2B'
          ),
          said
        ).equals(false)
      }
    })

    it('takes a throw to first the batter beat, or none, as no out at first', function () {
      for (const words of [
        'Grounder to short, he steps on second, and the batter is safe at first.',
        'Grounder to short, he steps on second, but the batter beats the throw to first.',
        'Grounder to short, he steps on second, but his throw to first is late.',
        'Grounder to short, he steps on second, no throw to first.'
      ]) {
        const after = settle(
          sayAs(words, at(0, { first: 7 }), to(SS), thrownOut)
        )
        expect(after.dictation?.problem, words).equals(undefined)
        expect(outsOf(after), words).equals(1)
        expect(bases(after), words).deep.equals([BATTER, null, null])
      }
    })

    it('takes a wild throw the first baseman saved as no error', function () {
      for (const [words, extra] of [
        [
          'Grounder to short, he steps on second, bad throw to first but the first baseman scoops it, double play.',
          []
        ],
        [
          'Grounder to short, he steps on second, a bad throw to first but the first baseman digs it out for the double play.',
          [
            {
              type: 'runnerMovement',
              runner: 7,
              to: '2B',
              out: true,
              reason: 'Force Out'
            }
          ]
        ]
      ] as Array<[string, ScoringAction[]]>) {
        const after = settle(
          sayAs(words, at(0, { first: 7 }), to(SS), thrownOut, ...extra)
        )
        expect(after.dictation?.problem, words).equals(undefined)
        expect(outsOf(after), words).equals(2)
        expect(
          after.session.liveData.linescore.teams.home.errors,
          words
        ).equals(0)
      }
    })

    it('takes "the runner at first" as where he stood, not the batter out', function () {
      const after = settle(
        sayAs(
          'Grounder to short, the runner at first is forced at second.',
          at(0, { first: 7 }),
          to(SS),
          thrownOut
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(outsOf(after)).equals(1)
      expect(bases(after)).deep.equals([BATTER, null, null])
    })

    it('reads a base out from where a steal before the ball left the runner', function () {
      const after = settle(
        sayAs(
          'Player 7 steals second. Grounder to third, and the third baseman takes third base for the out.',
          at(0, { first: 7 }),
          { type: 'baseRunning', kind: 'steal', runner: 7, to: '2B' },
          to(THIRD_BASEMAN),
          thrownOut
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(outsOf(after)).equals(1)
      expect(bases(after)).deep.equals([BATTER, null, null])
    })

    it('credits the throw to first to the fielder who tagged the runner himself', function () {
      const after = settle(
        sayAs(
          'Grounder to short, he throws to third, the third baseman tags third, then throws to first to get the batter.',
          at(0, { second: 7 }),
          to(SS),
          thrownOut
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      const batterOut = after.log.find(
        action =>
          action.type === 'runnerMovement' &&
          action.runner === BATTER &&
          action.out === true
      )
      expect(
        batterOut?.type === 'runnerMovement' ? batterOut.fielders : undefined
      ).deep.equals([THIRD_BASEMAN, FIRST_BASEMAN])
    })

    it('adds no second out at second when the model sent the double play there', function () {
      const after = settle(
        sayAs(
          'Grounder to third, he steps on third and throws to second, double play at second.',
          at(0, { first: 7, second: 8 }),
          to(THIRD_BASEMAN),
          choice,
          {
            type: 'runnerMovement',
            runner: 7,
            to: '2B',
            out: true,
            fielders: [THIRD_BASEMAN, SECOND_BASEMAN]
          }
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(outsOf(after)).equals(2)
      expect(bases(after)).deep.equals([BATTER, null, null])
    })

    it('reads no force from a runner doubled off after a catch, then a wild throw', function () {
      const after = settle(
        sayAs(
          'Line drive caught by the shortstop, he steps on second to double off the runner, then throws it away at first.',
          at(0, { first: 7 }),
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'line_drive',
            fielder: SS
          },
          { type: 'result', eventType: 'field_out', outBy: 'catch' },
          {
            type: 'runnerMovement',
            runner: 7,
            to: '2B',
            out: true,
            fielders: [SS]
          }
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(outsOf(after)).equals(2)
      expect(after.session.liveData.linescore.teams.home.errors).equals(0)
    })

    it('takes a grounder to first as where the ball went, not the batter out', function () {
      const after = settle(
        sayAs(
          'Grounder to first, he throws to second for the force.',
          at(0, { first: 7 }),
          to(FIRST_BASEMAN),
          thrownOut
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(outsOf(after)).equals(1)
      expect(bases(after)).deep.equals([BATTER, null, null])
    })

    it("keeps a runner's own advance after an out at first, and a sacrifice fly's run", function () {
      const advance = settle(
        sayAs(
          'Ground ball to short, out at first, and the runner takes third.',
          at(0, { second: 8 }),
          to(SS),
          thrownOut,
          { type: 'runnerMovement', runner: 8, to: '3B' }
        )
      )
      expect(advance.dictation?.problem).equals(undefined)
      expect(outsOf(advance)).equals(1)
      expect(bases(advance)).deep.equals([null, null, 8])
      const fly = settle(
        sayAs(
          'Fly ball to the center fielder, caught, and the runner tags up and takes home.',
          at(1, { third: 8 }),
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'fly_ball',
            fielder: 17
          },
          { type: 'result', eventType: 'field_out', outBy: 'catch' },
          { type: 'runnerMovement', runner: 8, to: 'home' }
        )
      )
      expect(fly.dictation?.problem).equals(undefined)
      expect(runs(fly)).equals(1)
      expect(outsOf(fly)).equals(2)
    })

    it('keeps a caught liner one out, whatever base it went to', function () {
      const after = settle(
        sayAs(
          'Line drive to second base for the out.',
          at(0, { first: 7 }),
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'line_drive',
            fielder: SECOND_BASEMAN
          },
          { type: 'result', eventType: 'field_out', outBy: 'catch' }
        )
      )
      expect(outsOf(after)).equals(1)
      expect(bases(after)).deep.equals([7, null, null])
    })

    it("counts a run the words put before a runner's later third out", function () {
      const after = settle(
        sayAs(
          'Fly out to right, the runner on third tags and scores, and the runner on first is thrown out at second for the third out.',
          at(1, { first: 7, third: 8 }),
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'fly_ball',
            fielder: 18
          },
          { type: 'result', eventType: 'field_out', outBy: 'catch' },
          { type: 'runnerMovement', runner: 8, to: 'home' },
          {
            type: 'runnerMovement',
            runner: 7,
            to: '2B',
            out: true,
            fielders: [18, SS]
          }
        )
      )
      expect(runs(after)).equals(1)
      expect(half(after)).equals(false)
      expect(after.dictation?.note).equals(undefined)
    })

    for (const [words, out] of [
      [
        'Fly out to right, the runner on third tags and scores, and the runner on first is thrown out trying for second for the third out.',
        {
          type: 'runnerMovement',
          runner: 7,
          to: '2B',
          out: true,
          fielders: [18, SS]
        }
      ],
      [
        'Fly out to right, the runner on third tags and scores, and the runner on first is doubled off first for the third out.',
        {
          type: 'runnerMovement',
          runner: 7,
          to: '1B',
          out: true,
          fielders: [18, FIRST_BASEMAN]
        }
      ]
    ] as Array<[string, ScoringAction]>)
      for (const order of ['run first', 'out first', 'catch last'] as const)
        it(`keeps the run before a runner's third out, however worded or sent (${order}): ${words.slice(53, 95)}`, function () {
          const fly: ScoringAction = {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'fly_ball',
            fielder: 18
          }
          const catchOut: ScoringAction = {
            type: 'result',
            eventType: 'field_out',
            outBy: 'catch'
          }
          const run: ScoringAction = {
            type: 'runnerMovement',
            runner: 8,
            to: 'home'
          }
          const sent =
            order === 'run first'
              ? [fly, catchOut, run, out]
              : order === 'out first'
                ? [fly, catchOut, out, run]
                : [fly, out, run, catchOut]
          const after = settle(
            sayAs(words, at(1, { first: 7, third: 8 }), ...sent)
          )
          expect(after.dictation?.problem).equals(undefined)
          expect(runs(after)).equals(1)
          expect(half(after)).equals(false)
          expect(after.dictation?.note).equals(undefined)
        })

    it('leaves a force throw dropped for an error to the error', function () {
      const after = settle(
        sayAs(
          'Grounder to short, he throws to second for the force, but the second baseman drops the ball for an error, and everyone is safe.',
          at(0, { first: 7 }),
          to(SS),
          { type: 'result', eventType: 'field_error' },
          {
            type: 'fieldingPlay',
            fielders: [SS, SECOND_BASEMAN],
            error: SECOND_BASEMAN,
            errorKind: 'fielding'
          }
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(outsOf(after)).equals(0)
      expect(bases(after)).deep.equals([BATTER, 7, null])
    })

    it('reads a fielder who beats the runner to the base for the force', function () {
      const after = settle(
        sayAs(
          'Grounder to the shortstop, he beats the runner to second for the force.',
          at(1, { first: 7 }),
          to(SS),
          thrownOut
        )
      )
      expect(outsOf(after)).equals(2)
      expect(bases(after)).deep.equals([BATTER, null, null])
    })

    it("leaves a runner's own touch of a base his, however far from his name", function () {
      for (const words of [
        'Grounder to the pitcher, thrown out at first. The runner on second, running hard, steps on third and comes home.',
        'Sacrifice bunt, pitcher to first. Player 8, running all the way, touches third and scores on the play.',
        'Ground ball to the second baseman, thrown out at first, and the runner from second goes hard, touches third and scores.',
        'The runner from second runs hard and touches third safely.'
      ])
        expect(
          baseOutsSaid(words, at(1, { second: 8 }).session).map(
            out => out.base
          ),
          words
        ).deep.equals([])
      const after = settle(
        sayAs(
          'Grounder to the pitcher, thrown out at first. The runner on second, running hard, steps on third and comes home.',
          at(1, { second: 8 }),
          to(10),
          thrownOut,
          { type: 'runnerMovement', runner: 8, to: 'home' }
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(outsOf(after)).equals(2)
      expect(runs(after)).equals(1)
    })

    it("keeps a run before a runner thrown out at home after the batter's out at first", function () {
      const after = settle(
        sayAs(
          'Grounder to short, he throws to first for the out, the runner from third scores, and the runner from second is thrown out at home trying to score for the third out.',
          at(1, { second: 7, third: 8 }),
          to(SS),
          thrownOut,
          { type: 'runnerMovement', runner: 8, to: 'home' },
          {
            type: 'runnerMovement',
            runner: 7,
            to: 'home',
            out: true,
            reason: 'Ground Out',
            fielders: [FIRST_BASEMAN, 11]
          }
        )
      )
      expect(runs(after)).equals(1)
      expect(half(after)).equals(false)
      expect(after.dictation?.note).equals(undefined)
    })

    it('leaves a runner\'s touch his when "he", a comma or a fielder comes between', function () {
      for (const words of [
        'Ground ball to short. The runner on second sees the shortstop throw to first, touches third, then heads home.',
        'Grounder to second, thrown out at first, and the runner on second, after the throw to the first baseman, touches third, and scores.',
        'Ground out to first. The runner on second takes off, he touches third, rounds it, and scores.'
      ]) {
        expect(
          baseOutsSaid(words, at(1, { second: 8 }).session).map(
            out => out.base
          ),
          words
        ).deep.equals([])
        const after = settle(
          sayAs(words, at(1, { second: 8 }), to(SS), thrownOut, {
            type: 'runnerMovement',
            runner: 8,
            to: 'home'
          })
        )
        expect(after.dictation?.problem, words).equals(undefined)
        expect(outsOf(after), words).equals(2)
        expect(runs(after), words).equals(1)
      }
    })

    it('takes no base out from a runner the model sent on past that base', function () {
      // "He" is the shortstop here, but the model sent the runner home.
      const after = settle(
        sayAs(
          'Grounder to short, he touches third, and the runner from second comes around to score.',
          at(1, { second: 8 }),
          to(SS),
          thrownOut,
          { type: 'runnerMovement', runner: 8, to: 'home' }
        )
      )
      expect(after.dictation?.problem).equals(undefined)
      expect(runs(after)).equals(1)
    })

    it('counts the batter out last when the throw to first relays a runner out', function () {
      // Z12: the runner from second is out at third, and the relay gets the
      // batter for the third out before he reaches first: no run counts.
      const relayed = settle(
        sayAs(
          'Grounder to short, the runner from third scores, the shortstop throws to third to get the runner from second, and the relay to first gets the batter for the double play.',
          at(1, { second: 7, third: 8 }),
          to(SS),
          thrownOut,
          { type: 'runnerMovement', runner: 8, to: 'home' },
          {
            type: 'runnerMovement',
            runner: 7,
            to: '3B',
            out: true,
            fielders: [SS, THIRD_BASEMAN]
          },
          {
            type: 'runnerMovement',
            runner: BATTER,
            to: '1B',
            out: true,
            fielders: [THIRD_BASEMAN, FIRST_BASEMAN]
          }
        )
      )
      expect(relayed.dictation?.problem).equals(undefined)
      expect(runs(relayed)).equals(0)
      expect(half(relayed)).equals(false)
      // Z16: he tags the runner himself, then throws to first.
      const tagged = settle(
        sayAs(
          'Grounder to third, he tags the runner from second coming over, then throws to first for the third out, and the runner from third scores.',
          at(1, { second: 7, third: 8 }),
          to(THIRD_BASEMAN),
          thrownOut,
          {
            type: 'runnerMovement',
            runner: 7,
            to: '3B',
            out: true,
            fielders: [THIRD_BASEMAN]
          },
          { type: 'runnerMovement', runner: 8, to: 'home' }
        )
      )
      expect(tagged.dictation?.problem).equals(undefined)
      expect(runs(tagged)).equals(0)
      expect(half(tagged)).equals(false)
    })

    it("does not list the batter's recorded out at first as left out of an inning-ending double play", function () {
      const done = sentenceDefaults(
        at(1, { first: 7, third: 8 }).session,
        [
          to(SS),
          thrownOut,
          {
            type: 'runnerMovement',
            runner: 7,
            to: '2B',
            out: true,
            reason: 'Force Out',
            fielders: [SS, SECOND_BASEMAN]
          },
          {
            type: 'runnerMovement',
            runner: BATTER,
            to: '1B',
            out: true,
            fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
          },
          { type: 'runnerMovement', runner: 8, to: 'home' }
        ],
        'Grounder to short, flips to second, on to first, double play. The runner from third scores.'
      )
      expect(done.leftOut).deep.equals([
        'Player 8 scoring'.replace(
          'Player 8',
          game().session.gameData.players[8].fullName
        )
      ])
    })

    it('names in the note no run a runner on no base could have made', function () {
      const done = sentenceDefaults(
        at(1, { first: 7, third: 8 }).session,
        [
          to(SS),
          thrownOut,
          {
            type: 'runnerMovement',
            runner: 7,
            to: '2B',
            out: true,
            reason: 'Force Out',
            fielders: [SS, SECOND_BASEMAN]
          },
          {
            type: 'runnerMovement',
            runner: BATTER,
            to: '1B',
            out: true,
            fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
          },
          // The model's run for the pitcher, a fielder on no base.
          { type: 'runnerMovement', runner: 10, to: 'home' }
        ],
        'Grounder to short, flips to second, on to first, double play. The runner from third scores.'
      )
      expect(done.leftOut).deep.equals([])
      expect(
        done.actions.some(
          action => action.type === 'runnerMovement' && action.to === 'home'
        )
      ).equals(false)
    })

    it('credits "throws home" to the catcher who took it', function () {
      const sentence = playDefaults(
        at(0, { first: 6, second: 7, third: 8 }).session,
        [
          to(SS),
          choice,
          {
            type: 'runnerMovement',
            runner: 8,
            to: 'home',
            out: true,
            reason: 'Force Out'
          }
        ],
        'Grounder to short, he throws home for the force.'
      )
      expect(outsIn(sentence)).deep.equals([
        {
          type: 'runnerMovement',
          runner: 8,
          to: 'home',
          out: true,
          reason: 'Force Out',
          fielders: [SS, 11]
        }
      ])
    })
  })

  it('takes an error the model charged before its result', function () {
    const words =
      'Sky high pop fly, center field, but the center fielder drops it, and it is an error. And everyone advances.'
    const after = settle(
      sayAs(
        words,
        at(2, { first: 7 }),
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'popup',
          fielder: 17,
          direction: 'center'
        },
        {
          type: 'fieldingPlay',
          fielders: [17],
          error: 17,
          errorKind: 'fielding'
        },
        { type: 'result', eventType: 'field_error' }
      )
    )
    expect(after.dictation?.problem).equals(undefined)
    expect(after.session.liveData.linescore.teams.home.errors).equals(1)
    expect(bases(after)[0]).equals(BATTER)
  })

  it('keeps the note of a sentence queued behind a reel, and of one answered', function () {
    const words =
      "Pop fly to left field. And it's caught for the out, but the runner tags up and takes home."
    const popup: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      trajectory: 'popup',
      fielder: LF
    }
    const caught: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const home: ScoringAction = {
      type: 'runnerMovement',
      runner: 8,
      to: 'home'
    }
    const note = 'Left out after the third out: Player 8 scoring'
    const answered = sayAs(words, at(2, { third: 8 }), popup, caught, home)
    expect(answered.dictation?.note).equals(note)
    const plain = sayAs('Grounder to short.', at(0, {}), to(SS), thrownOut)
    expect(plain.dictation?.note).equals(undefined)
    const question: DictationQuestion = {
      transcript: words,
      note,
      question: 'Who caught it?',
      options: [{ label: 'Left fielder', actions: [popup, caught] }]
    }
    const asked: ScoringState = {
      ...at(2, { third: 8 }),
      dictationQuestion: question
    }
    const done = scoringReducer(asked, { type: 'DICTATION_ANSWER', option: 0 })
    expect(done.dictation?.note).equals(note)
    expect(runs(done)).equals(0)
  })
})

describe('a sentence counted by the game’s rules', function () {
  /** The kit's game under iPride C, with `change` over its switches, at `count`. */
  function iprideGame(
    count: [number, number] = [1, 1],
    courtesyFoulsUsed = 0,
    change: Partial<SoftballSettings> = {}
  ): ScoringState {
    const state = game()
    state.session.gameData.rules = softballGame({ homeRunLimit: 1, ...change })
    const line = state.session.liveData.linescore
    line.balls = count[0]
    line.strikes = count[1]
    line.courtesyFoulsUsed = courtesyFoulsUsed
    return state
  }
  const pitch = (call: 'F' | 'S' | 'U'): ScoringAction => ({
    type: 'pitch',
    call
  })
  const invented: ScoringAction = {
    type: 'result',
    eventType: 'field_out',
    outBy: 'catch',
    foulCaught: true
  }
  const filed = (state: ScoringState): string[] =>
    state.session.liveData.plays.allPlays.map(p => p.result.eventType)

  it('under iPride C, a foul-out sentence: “foul ball, he’s out” keeps no invented field_out for the next batter', function () {
    const start = iprideGame([1, 2], 1)
    const transcript = "Foul ball, he's out."
    expect(
      sentenceDefaults(start.session, [pitch('F'), invented], transcript)
        .actions
    ).deep.equals([pitch('F')])
    const state = settle(sayAs(transcript, start, pitch('F'), invented))
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(filed(state)).deep.equals(['strikeout'])
    expect(state.session.liveData.linescore.strikes).equals(1)
  })

  it('under iPride C, a strikeout after the courtesy foul: “foul ball, foul ball, strike three”', function () {
    const start = iprideGame([1, 2])
    const said: ScoringAction[] = [
      pitch('F'),
      pitch('F'),
      { type: 'result', eventType: 'strikeout' }
    ]
    expect(
      sentenceDefaults(
        start.session,
        said,
        'Foul ball. Foul ball, strike three.'
      ).actions
    ).deep.equals([pitch('F'), pitch('F')])
    const state = settle(
      sayAs('Foul ball. Foul ball, strike three.', start, ...said)
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(filed(state)).deep.equals(['strikeout'])
  })

  it('under iPride C, a two-strike U: “he hits himself with the ball” is the strikeout, and the out sent after it is dropped', function () {
    const start = iprideGame([1, 2])
    const state = settle(
      sayAs('He hits himself with the ball.', start, pitch('U'), invented)
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(filed(state)).deep.equals(['strikeout'])
  })
})

describe('a corner outfielder drawn nearer the middle than he plays', function () {
  it('takes a baseball by its distance where he plays, not where he is drawn', function () {
    for (const [fielder, side] of [
      [LF, -1],
      [18, 1]
    ]) {
      const [ball] = playDefaults(
        game().session,
        [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'fly_ball',
            fielder,
            distanceFeet: 289
          },
          { type: 'result', eventType: 'field_out', outBy: 'catch' }
        ],
        `Fly ball, 289 feet, caught by the ${side < 0 ? 'left' : 'right'} fielder`
      )
      const { location } = ball as Extract<
        ScoringAction,
        { type: 'ballInPlay' }
      >
      expect(location!.x / -location!.z).closeTo((side * 44) / 69, 1e-3)
      // A caught ball stays inside the outfield.
      expect(Math.hypot(location!.x, location!.z)).closeTo(118, 0.05)
    }
  })

  it('throws from where he plays', function () {
    const actions = playDefaults(
      game({ first: 9 }).session,
      [
        { type: 'ballInPlay', contact: 'swing', fielder: LF },
        { type: 'result', eventType: 'single' },
        {
          type: 'runnerMovement',
          runner: 9,
          to: '3B',
          out: true,
          locations: [{ x: -27, z: -27 }]
        }
      ],
      'Single to the left fielder, he throws the runner out at third'
    )
    const out = actions.find(action => action.type === 'runnerMovement')
    expect(
      out?.type === 'runnerMovement' ? out.locations?.[0] : undefined
    ).deep.equals({ x: -44, z: -69 })
  })
})

describe('a short fielder said', function () {
  const SHORT_FIELDER = 19
  const ten = (): ScoringState => {
    const state = game({ first: 9 })
    state.session.gameData.rules = softballGame()
    const { teams } = state.session.gameData
    state.session.gameData.players[SHORT_FIELDER] = {
      ...state.session.gameData.players[LF],
      id: SHORT_FIELDER,
      teamId: teams.home.id
    }
    state.session.liveData.linescore.defense.SF = playerRef(
      state.session,
      SHORT_FIELDER
    )
    return state
  }

  it('is not read as the shortstop', function () {
    const [ball] = playDefaults(
      ten().session,
      [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'ground_ball'
        },
        { type: 'result', eventType: 'fielders_choice' }
      ],
      'Grounder to the short fielder, he steps on second for the out'
    )
    expect(ball.type === 'ballInPlay' && ball.fielder).equals(SHORT_FIELDER)
  })

  it('is the shortstop where nobody plays there, and never the man of a fielder’s choice', function () {
    const fielderOf = (start: ScoringState, words: string): unknown => {
      const [ball] = playDefaults(
        start.session,
        [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'ground_ball'
          },
          { type: 'result', eventType: 'fielders_choice' }
        ],
        words
      )
      return ball.type === 'ballInPlay' && ball.fielder
    }
    const choice = [
      "Ground ball to short fielder's choice, runner out at second",
      'Ground ball to short fielder’s choice, runner out at second',
      'Ground ball to short fielders choice, runner out at second',
      "Ground ball to short fielders' choice, runner out at second",
      'Ground ball to short fielder choice, runner out at second'
    ]
    for (const words of choice) {
      expect(fielderOf(game({ first: 9 }), words), words).equals(SS)
      expect(fielderOf(ten(), words), words).equals(SS)
    }
    expect(
      fielderOf(
        game({ first: 9 }),
        'Grounder to the short fielder, runner out at second'
      )
    ).equals(SS)
  })

  it('keeps the catch the words give him, and gives it to nobody else when the play left him out', function () {
    const caught = (fielder?: number): unknown => {
      const [ball] = playDefaults(
        ten().session,
        [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'fly_ball',
            direction: 'left_center',
            fielder
          },
          { type: 'result', eventType: 'field_out', outBy: 'catch' }
        ],
        'Fly to left center, caught by the short fielder'
      )
      return ball.type === 'ballInPlay' && ball.fielder
    }
    expect(caught(SHORT_FIELDER)).equals(SHORT_FIELDER)
    // Asked for, not the center fielder's.
    expect(caught()).equals(undefined)
  })
})

describe('softball’s hit batter in a dictated sentence', function () {
  it('counts as the pitch it is: strike three in his zone ends the at-bat, and an out sent after it is dropped', function () {
    const start = game()
    start.session.gameData.rules = softballGame()
    start.session.liveData.linescore.strikes = 2
    const hit = (inZone: boolean): ScoringAction => ({
      type: 'result',
      eventType: 'hit_by_pitch',
      inZone
    })
    const out: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'catch'
    }
    const kept = (...said: ScoringAction[]): unknown[] =>
      sentenceDefaults(start.session, said, 'hit by the pitch').actions.map(
        action => (action.type === 'result' ? action.eventType : action.type)
      )
    expect(kept(hit(true), out)).deep.equals(['hit_by_pitch'])
    expect(kept(hit(false), { type: 'pitch', call: 'S' }, out)).deep.equals([
      'hit_by_pitch',
      'pitch'
    ])
  })
})

describe('a sentence while a softball team pitches to itself', function () {
  const selfPitched = (): ScoringState => {
    const state = game()
    state.session.gameData.rules = softballGame({ fielders: 9 })
    state.session.liveData.boxscore.teams.home.defense.P = SELF_PITCH_ID
    state.session.liveData.linescore.defense.P = SELF_PITCH
    state.session.liveData.plays.currentPlay!.matchup.pitcher = SELF_PITCH
    return state
  }
  const ball: ScoringAction = {
    type: 'ballInPlay',
    contact: 'swing',
    trajectory: 'ground_ball'
  }

  it('scores the out on a grounder to the pitcher, whom nobody is', function () {
    const state = settle(
      sayAs('Grounder to the pitcher, out at first.', selfPitched(), ball, {
        type: 'result',
        eventType: 'field_out',
        outBy: 'throw'
      })
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(JSON.stringify(state.log)).not.contain('"fielder":0')
    nothingToTap(state)
  })

  it('offers every fielder but the stand-in for an error and for a catch', function () {
    const asked = (...actions: ScoringAction[]): string[] => {
      const { dictationQuestion } = say(selfPitched(), ...actions)
      return dictationQuestion!.options!.map(option =>
        option.label.replace(/ .*/, '')
      )
    }
    const fielders = ['C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']
    const batted: ScoringAction = { type: 'ballInPlay', contact: 'swing' }
    expect(
      asked(batted, { type: 'result', eventType: 'field_error' })
    ).has.members(fielders)
    expect(
      asked(batted, { type: 'result', eventType: 'field_out', outBy: 'catch' })
    ).has.members(fielders)
  })

  /** Every credit of the plays, by runner: "14 f_putout", or "P" for nobody. */
  const credits = (state: ScoringState): string[] => {
    const { allPlays, currentPlay } = state.session.liveData.plays
    return [...allPlays, currentPlay]
      .flatMap(play => play?.runners ?? [])
      .map(runner =>
        runner.credits
          .map(({ player, position, credit }) => {
            expect(player?.id).not.equals(SELF_PITCH.id)
            return `${player?.id ?? position} ${credit}`
          })
          .join(', ')
      )
      .filter(line => line !== '')
  }
  const errors = (state: ScoringState): number =>
    state.session.liveData.linescore.teams.home.errors
  const groundOut: ScoringAction = { type: 'result', eventType: 'field_out' }
  const caughtOut: ScoringAction = {
    type: 'result',
    eventType: 'field_out',
    outBy: 'catch'
  }

  it('credits the shortstop and the first baseman on “one six three double play”', function () {
    for (const words of [
      'One six three double play.',
      'Grounder to the pitcher, he throws to the shortstop, on to first, double play.',
      'Grounder to the pitcher, double play.'
    ]) {
      const start = selfPitched()
      start.session.liveData.linescore.offense.first = playerRef(
        start.session,
        9
      )
      const state = settle(sayAs(words, start, ball, groundOut))
      expect(state.dictation?.problem, words).equals(undefined)
      expect(state.session.liveData.linescore.outs, words).equals(2)
      expect(credits(state), words).has.members([
        `${SS} f_putout`,
        `${SS} f_assist, ${FIRST_BASEMAN} f_putout`
      ])
      nothingToTap(state)
    }
  })

  it('credits nobody where the stand-in took the last throw of a double play', function () {
    const start = selfPitched()
    start.session.liveData.linescore.offense.first = playerRef(start.session, 9)
    const state = settle(
      sayAs(
        'Three six one double play.',
        start,
        { ...ball, fielder: FIRST_BASEMAN },
        groundOut
      )
    )
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(credits(state)).deep.equals([
      `${FIRST_BASEMAN} f_assist, ${SS} f_putout`
    ])
  })

  it('gives the first baseman his putout on a grounder to the pitcher', function () {
    const state = settle(
      sayAs('Grounder to the pitcher, out at first.', selfPitched(), ball, {
        type: 'result',
        eventType: 'field_out',
        outBy: 'throw'
      })
    )
    expect(credits(state)).deep.equals([`${FIRST_BASEMAN} f_putout`])
  })

  it('records a catch by the pitcher as the out, nobody credited and nothing asked', function () {
    for (const batted of [
      { type: 'ballInPlay', contact: 'swing' },
      { type: 'ballInPlay', contact: 'swing', direction: 'center' }
    ] satisfies ScoringAction[]) {
      const state = settle(
        sayAs('Pops out to the pitcher.', selfPitched(), batted, caughtOut)
      )
      expect(state.dictationQuestion).equals(undefined)
      expect(state.dictation?.problem).equals(undefined)
      expect(state.session.liveData.linescore.outs).equals(1)
      expect(credits(state)).deep.equals(['P f_putout'])
      nothingToTap(state)
    }
  })

  it('records an error by the pitcher, charged to nobody and nothing asked', function () {
    const state = settle(
      sayAs('Grounder to the pitcher, error.', selfPitched(), ball, {
        type: 'result',
        eventType: 'field_error'
      })
    )
    expect(state.dictationQuestion).equals(undefined)
    expect(state.dictation?.problem).equals(undefined)
    expect(errors(state)).equals(1)
    expect(bases(state)).deep.equals([BATTER, null, null])
    expect(credits(state)).deep.equals(['P f_fielded_ball, P f_fielding_error'])
    nothingToTap(state)
  })

  it('keeps his catch through the answer to a question about the next batter’s ball', function () {
    const batted: ScoringAction = { type: 'ballInPlay', contact: 'swing' }
    const asked = sayAs(
      'Pops out to the pitcher. Next batter flies out.',
      selfPitched(),
      batted,
      caughtOut,
      batted,
      caughtOut
    )
    expect(asked.dictationQuestion?.question).match(/^Who caught /)
    const option = asked.dictationQuestion!.options!.findIndex(({ label }) =>
      label.startsWith('LF ')
    )
    const state = settle(
      scoringReducer(asked, { type: 'DICTATION_ANSWER', option })
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(credits(state)).deep.equals(['P f_putout', `${LF} f_putout`])
  })

  // The stand-in has no tag for the model to send, so it may send anybody's.
  for (const [who, guess] of [
    ['a batter', BATTER],
    ['a fielder', LF]
  ] as const)
    describe(`with ${who} guessed for the pitcher`, function () {
      const guessed: ScoringAction = { ...ball, fielder: guess }

      it('credits nobody with his catch', function () {
        const state = settle(
          sayAs(
            'Pops out to the pitcher.',
            selfPitched(),
            { type: 'ballInPlay', contact: 'swing', fielder: guess },
            caughtOut
          )
        )
        expect(state.dictation?.problem).equals(undefined)
        expect(credits(state)).deep.equals(['P f_putout'])
      })

      it('charges nobody with his error, sent before or after the result', function () {
        const result: ScoringAction = {
          type: 'result',
          eventType: 'field_error'
        }
        const charged: ScoringAction = {
          type: 'fieldingPlay',
          fielders: [guess],
          error: guess
        }
        for (const [words, kind] of [
          ['Grounder to the pitcher, error on the pitcher.', 'fielding'],
          ['Grounder to the pitcher, throwing error.', 'throwing']
        ])
          for (const sent of [
            [guessed, charged, result],
            [guessed, result, charged]
          ]) {
            const state = settle(sayAs(words, selfPitched(), ...sent))
            expect(state.dictation?.problem, words).equals(undefined)
            expect(state.dictationQuestion, words).equals(undefined)
            expect(errors(state), words).equals(1)
            expect(credits(state), words).deep.equals([
              `P f_fielded_ball, P f_${kind}_error`
            ])
          }
      })

      it('gives his throw to first to the first baseman alone', function () {
        const thrownOut: ScoringAction = {
          type: 'result',
          eventType: 'field_out',
          outBy: 'throw'
        }
        for (const sent of [
          [guessed, thrownOut],
          [
            guessed,
            thrownOut,
            {
              type: 'runnerMovement',
              runner: BATTER,
              to: '1B',
              out: true,
              fielders: [guess, FIRST_BASEMAN]
            }
          ]
        ] satisfies ScoringAction[][]) {
          const state = settle(
            sayAs(
              'Grounder to the pitcher, thrown out at first.',
              selfPitched(),
              ...sent
            )
          )
          expect(state.dictation?.problem).equals(undefined)
          expect(credits(state)).deep.equals([`${FIRST_BASEMAN} f_putout`])
        }
      })

      it('takes nothing from the ball of the batter after him', function () {
        const state = settle(
          sayAs(
            'Pops out to the pitcher. Next batter flies out to left.',
            selfPitched(),
            { type: 'ballInPlay', contact: 'swing', fielder: guess },
            caughtOut,
            { type: 'ballInPlay', contact: 'swing', fielder: LF },
            caughtOut
          )
        )
        expect(state.dictation?.problem).equals(undefined)
        expect(credits(state)).deep.equals(['P f_putout', `${LF} f_putout`])
      })
    })

  it('charges the first baseman the words name, on a grounder to the pitcher', function () {
    const state = settle(
      sayAs(
        'Grounder to the pitcher, the first baseman drops the throw, error.',
        selfPitched(),
        ball,
        { type: 'result', eventType: 'field_error' },
        {
          type: 'fieldingPlay',
          fielders: [FIRST_BASEMAN],
          error: FIRST_BASEMAN
        }
      )
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(credits(state).join()).contains(`${FIRST_BASEMAN} f_fielding_error`)
  })

  const fieldError: ScoringAction = {
    type: 'result',
    eventType: 'field_error'
  }
  const liner: ScoringAction = {
    type: 'ballInPlay',
    contact: 'swing',
    trajectory: 'line_drive'
  }

  it('reads his ball however it is said, whoever was sent for it', function () {
    const outs: ReadonlyArray<[string, string]> = [
      ['Grounds out to the pitcher.', 'throw'],
      ['Grounded out to the pitcher.', 'throw'],
      ['Groundout to the pitcher.', 'throw'],
      ['Comebacker to the pitcher, out at first.', 'throw'],
      ['Dribbler to the pitcher, out at first.', 'throw'],
      ['Hit back to the pitcher, out at first.', 'throw'],
      ['The pitcher throws him out at first.', 'throw'],
      ['Comebacker, out at first.', 'throw'],
      ['Ground out, 1-3.', 'throw'],
      ['Popout to the pitcher.', 'catch'],
      ['Popped up to the pitcher.', 'catch'],
      ['Pop up, pitcher caught it.', 'catch'],
      ['Pop up toward first, the pitcher catches it.', 'catch'],
      ['Line drive right back to the pitcher, caught.', 'catch'],
      ['Line drive, right at the pitcher, caught.', 'catch']
    ]
    for (const [words, outBy] of outs)
      for (const fielder of [undefined, LF]) {
        const state = settle(
          sayAs(
            words,
            selfPitched(),
            {
              type: 'ballInPlay',
              contact: 'swing',
              trajectory: outBy === 'throw' ? 'ground_ball' : 'popup',
              ...(fielder == null ? {} : { fielder })
            },
            {
              type: 'result',
              eventType: 'field_out',
              outBy: outBy as 'throw' | 'catch'
            }
          )
        )
        expect(state.dictationQuestion, words).equals(undefined)
        expect(state.dictation?.problem, words).equals(undefined)
        expect(credits(state), words).deep.equals([
          outBy === 'throw' ? `${FIRST_BASEMAN} f_putout` : 'P f_putout'
        ])
      }
  })

  it('leaves a ball past the pitcher to the fielder it was sent for', function () {
    for (const [words, fielder] of [
      ['Line drive past the pitcher, caught in center field.', CF],
      ['Line drive past the pitcher to second, caught.', SECOND_BASEMAN]
    ] as const) {
      const state = settle(
        sayAs(words, selfPitched(), { ...liner, fielder }, caughtOut)
      )
      expect(credits(state), words).deep.equals([`${fielder} f_putout`])
    }
  })

  it('charges the first baseman where the words put the error on his base, sent or not', function () {
    const charged: ScoringAction = {
      type: 'fieldingPlay',
      fielders: [FIRST_BASEMAN],
      error: FIRST_BASEMAN
    }
    for (const sent of [
      [ball, fieldError, charged],
      [ball, fieldError]
    ]) {
      const state = settle(
        sayAs(
          'Grounder to the pitcher, bad throw to first, error on first base.',
          selfPitched(),
          ...sent
        )
      )
      expect(state.dictationQuestion).equals(undefined)
      expect(errors(state)).equals(1)
      expect(credits(state)).deep.equals([
        `P f_fielded_ball, ${FIRST_BASEMAN} f_fielding_error`
      ])
    }
  })

  it('charges his wild throw to nobody, with no question', function () {
    for (const words of [
      'Grounder to the pitcher, throws it past the first baseman, error.',
      'Grounder to the pitcher, throws it past the first baseman for an error.',
      'Grounder to the pitcher, throwing error at first.',
      'Grounder to the pitcher, throwing error to first.',
      'Grounder to the pitcher, bad throw to first, error.'
    ]) {
      const state = settle(sayAs(words, selfPitched(), ball, fieldError))
      expect(state.dictationQuestion, words).equals(undefined)
      expect(errors(state), words).equals(1)
      expect(credits(state), words).deep.equals([
        'P f_fielded_ball, P f_throwing_error'
      ])
    }
  })

  it('charges him with an error on a ball somebody else fielded', function () {
    const state = settle(
      sayAs(
        'Grounder to short, error on the pitcher.',
        selfPitched(),
        { ...ball, fielder: SS },
        fieldError
      )
    )
    expect(state.dictationQuestion).equals(undefined)
    expect(credits(state)).deep.equals([
      `${SS} f_fielded_ball, P f_fielding_error`
    ])
  })

  it('finds his ball among sentences of several, whoever was sent for it', function () {
    for (const fielder of [undefined, LF]) {
      const state = settle(
        sayAs(
          'Single to left. Pops out to the pitcher. Runner holds.',
          selfPitched(),
          { type: 'ballInPlay', contact: 'swing', fielder: LF },
          { type: 'result', eventType: 'single' },
          {
            type: 'ballInPlay',
            contact: 'swing',
            ...(fielder == null ? {} : { fielder })
          },
          caughtOut
        )
      )
      expect(state.dictationQuestion).equals(undefined)
      expect(state.dictation?.problem).equals(undefined)
      expect(credits(state)).deep.equals([`${LF} f_fielded_ball`, 'P f_putout'])
    }
  })

  it('knows who pitches in the half a sentence goes on into', function () {
    const words = 'Strike three looking. Next batter pops out to the pitcher.'
    const read = (
      side: 'home' | 'away',
      fielder?: number
    ): ReturnType<typeof standInFields> => {
      const { session } = game()
      session.gameData.rules = softballGame({ fielders: 9 })
      const { boxscore, linescore } = session.liveData
      boxscore.teams[side].defense.P = SELF_PITCH_ID
      if (side === 'home') linescore.defense.P = SELF_PITCH
      linescore.outs = 2
      linescore.strikes = 2
      const popped: ScoringAction = {
        type: 'ballInPlay',
        contact: 'swing',
        ...(fielder == null ? {} : { fielder })
      }
      const sent: ScoringAction[] = [
        { type: 'pitch', call: 'C' },
        popped,
        caughtOut
      ]
      return standInFields(
        session,
        withoutStandInGuesses(session, sent, words),
        words
      )
    }
    const fielders = (actions: ReturnType<typeof read>): unknown[] =>
      actions.flatMap(action =>
        action.type === 'ballInPlay' ? [action.fielder] : []
      )
    // The home team pitches to itself, and the visitors' pitcher is a player.
    const pitcher = game().session.liveData.boxscore.teams.away.defense.P!
    expect(fielders(read('home', pitcher))).deep.equals([pitcher])
    // The visitors do, and the home pitcher struck the last batter out.
    expect(fielders(read('away'))).deep.equals(['P'])
    expect(fielders(read('away', pitcher))).deep.equals(['P'])
  })

  it('finds his ball after a sentence with no ball in it', function () {
    const state = settle(
      sayAs(
        'Strike one. Pops out to the pitcher. Single to left.',
        selfPitched(),
        { type: 'pitch', call: 'C' },
        { type: 'ballInPlay', contact: 'swing', fielder: CF },
        caughtOut,
        { type: 'ballInPlay', contact: 'swing', fielder: LF },
        { type: 'result', eventType: 'single' }
      )
    )
    expect(state.dictationQuestion).equals(undefined)
    expect(credits(state)).deep.equals(['P f_putout', `${LF} f_fielded_ball`])
  })

  it('parts his ball from one bounced to somebody else', function () {
    const state = settle(
      sayAs(
        'Pops out to the pitcher. Two outs. Betts bounces out to short.',
        selfPitched(),
        { type: 'ballInPlay', contact: 'swing', fielder: CF },
        caughtOut,
        { ...ball, fielder: SS },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      )
    )
    expect(state.dictationQuestion).equals(undefined)
    expect(credits(state)).deep.equals([
      'P f_putout',
      `${SS} f_assist, ${FIRST_BASEMAN} f_putout`
    ])
  })

  it('leaves a ball another fielder took and threw to the pitcher', function () {
    const state = settle(
      sayAs(
        'Grounds to first, flip to the pitcher covering, out.',
        selfPitched(),
        { ...ball, fielder: FIRST_BASEMAN },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      )
    )
    expect(credits(state)).deep.equals([
      `${FIRST_BASEMAN} f_assist, P f_putout`
    ])
  })

  it('gives his position the putout on a runner thrown out to him', function () {
    for (const fielders of [undefined, [LF], [LF, 11]]) {
      const start = selfPitched()
      start.session.liveData.linescore.offense.second = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          'Single to left, throw to the pitcher covering home, runner out.',
          start,
          { type: 'ballInPlay', contact: 'swing', fielder: LF },
          { type: 'result', eventType: 'single' },
          {
            type: 'runnerMovement',
            runner: 9,
            to: 'home',
            out: true,
            ...(fielders == null ? {} : { fielders })
          }
        )
      )
      expect(state.dictation?.problem).equals(undefined)
      expect(state.session.liveData.linescore.outs).equals(1)
      expect(credits(state)).includes(`${LF} f_assist, P f_putout`)
    }
  })

  it('leaves an out to its fielders when he only gets the ball after it', function () {
    const thrownOut = settle(
      sayAs(
        'Grounder to short, throws him out at first, ball back to the pitcher.',
        selfPitched(),
        { ...ball, fielder: SS },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      )
    )
    expect(credits(thrownOut)).deep.equals([
      `${SS} f_assist, ${FIRST_BASEMAN} f_putout`
    ])
    const start = selfPitched()
    start.session.liveData.linescore.offense.first = playerRef(start.session, 9)
    const forced = settle(
      sayAs(
        'Grounder to first, gets the runner at second, throw back to the pitcher covering first is late.',
        start,
        { ...ball, fielder: FIRST_BASEMAN },
        { type: 'result', eventType: 'fielders_choice' },
        {
          type: 'runnerMovement',
          runner: 9,
          to: '2B',
          out: true,
          fielders: [FIRST_BASEMAN, SS]
        }
      )
    )
    // A play with a throw to him in it, late or not, puts the out to nobody.
    expect(credits(forced)).includes(`${FIRST_BASEMAN} f_assist, P f_putout`)
  })

  it('reads a throw to him by what is said of it, not of another runner', function () {
    const credited = (words: string): string[] =>
      credits(
        settle(
          sayAs(
            words,
            selfPitched(),
            { ...ball, fielder: FIRST_BASEMAN },
            { type: 'result', eventType: 'field_out', outBy: 'throw' }
          )
        )
      )
    for (const words of [
      'Grounder to first, flips to the pitcher covering, batter out.',
      'Grounder to first, flips the ball to the pitcher, batter out.',
      'Grounder to first, flips to the pitcher at first, out.',
      'Grounder to first, back to the pitcher covering, batter out.',
      'Grounder to first, flips to the pitcher covering, batter out, runner safe at second.',
      'Grounder to first flips to the pitcher covering batter out runner safe at second.',
      'Grounder to first, flips to the pitcher covering, runner safe at second, batter out.',
      'Grounder to first, flips to the pitcher, runner at third holds, batter out.',
      'Grounder to first, flips to the pitcher covering, runners safe at second and third.',
      'Grounder to first, flips to the pitcher covering first, other runners safe.',
      'Grounder to first, flips to the pitcher covering, Betts safe at second, batter out.',
      // The out told first, then who made it.
      'Grounder to first, out at first, pitcher covering.',
      'Grounder to first batter out at first pitcher covers.',
      'Grounder to first, out at first, pitcher takes the throw.',
      'Grounder to first, batter thrown out, pitcher covering.',
      'Grounder to first, out at first on the flip to the pitcher.',
      'Grounder to first, feeds the pitcher, out.',
      'Grounder to first, fires to the pitcher, out.',
      'Grounder to first, over to the pitcher, out.',
      'Batter out at first, first baseman to the pitcher.',
      'Ground ball to the first baseman, out at first, first baseman to the pitcher.',
      "He's out at first, first baseman flips to the pitcher.",
      'Grounder to first, out at first, to the pitcher covering.',
      // An out that is not this one.
      'With one out, Betts grounds to first, flips to the pitcher.',
      'Nobody out. Ground ball to first, flips to the pitcher. Runner moves to second.',
      'Grounder to first, flips to the pitcher, one out.',
      'Rolls out to first, flips to the pitcher.',
      'Ground ball out to first, flips to the pitcher.',
      'Grounder to first, flips to the pitcher, third out.',
      'Foul back to the pitcher, then grounder to first, flips to the pitcher.',
      'Grounder to first, too far to take it himself, flips to the pitcher.',
      'Grounder to first, batter thrown out, first baseman to the pitcher.',
      'Grounder to first, flips to the pitcher, who beats the batter to the bag.',
      // An out told first counts for nothing: nothing is read from the order.
      'Grounder to first, gets the out, tosses the ball to the pitcher.',
      'Grounder to first, batter out, then tosses it to the pitcher.',
      'Grounder to first, batter out, throws to the pitcher covering home, runner safe.'
    ])
      expect(credited(words), words).deep.equals([
        `${FIRST_BASEMAN} f_assist, P f_putout`
      ])
    for (const words of [
      'Grounder to first, steps on the bag, batter out, ball back to the pitcher.',
      'Grounder to first, steps on the bag for the out, tosses it to the pitcher.',
      'Grounder to first steps on the bag batter out tosses it to the pitcher.',
      'Grounder to first, steps on the bag, first baseman throws to the pitcher.',
      'Grounder to first, steps on the bag, throws to the pitcher, third out.',
      'Grounder to first, tags the batter out, tosses it to the pitcher.',
      'Grounder to first, touches first for the out, throws it to the pitcher.'
    ])
      expect(credited(words), words).deep.equals([`${FIRST_BASEMAN} f_putout`])
  })

  it('gives nobody the putout where the first baseman threw the ball on to him', function () {
    for (const words of [
      'Grounder to short, throws to first, ball to the pitcher.',
      'Grounder to short throws to first ball to the pitcher.',
      'Grounder to short, throws to first, batter out, tosses it to the pitcher.',
      'Grounder to short, throws to first for the out, tosses it to the pitcher.',
      'Grounder to short, throws to first, tosses it to the pitcher, one out.',
      'Grounder to short, batter out at first, first baseman throws to the pitcher.',
      'Grounds out to short, first baseman throws it to the pitcher.'
    ]) {
      const state = settle(
        sayAs(
          words,
          selfPitched(),
          { ...ball, fielder: SS },
          { type: 'result', eventType: 'field_out', outBy: 'throw' }
        )
      )
      expect(credits(state), words).deep.equals([`${SS} f_assist, P f_putout`])
    }
  })

  it('ends the chain of a runner’s out with him, however the throw is said', function () {
    const thrownHome = (words: string, fielders?: number[]): string => {
      const start = selfPitched()
      start.session.liveData.linescore.offense.second = playerRef(
        start.session,
        9
      )
      return credits(
        settle(
          sayAs(
            words,
            start,
            { type: 'ballInPlay', contact: 'swing', fielder: LF },
            { type: 'result', eventType: 'single' },
            {
              type: 'runnerMovement',
              runner: 9,
              to: 'home',
              out: true,
              ...(fielders == null ? {} : { fielders })
            }
          )
        )
      ).join()
    }
    const name = playerRef(selfPitched().session, SS)!.fullName
    for (const words of [
      'Single to left, shortstop relays to the pitcher covering home, runner out, batter safe at second.',
      `Single to left, ${name} relays to the pitcher, runner out at home.`,
      'Single to left, 7-6-1, runner out at home.'
    ])
      expect(thrownHome(words, [LF, SS]), words).contains(
        `${LF} f_assist, ${SS} f_assist, P f_putout`
      )
    for (const words of [
      'Single to left, runner thrown out at home, throw to the pitcher covering the plate.',
      'Single to left, runner out at home on a throw to the pitcher.',
      'Single to left, runner out at the plate, pitcher tags him.',
      'Single to left, throws home to the pitcher, batter safe, runner out.',
      'Single to left, runner out at home, left fielder to the pitcher.',
      'Single to left, runner out at home, throw to the pitcher.',
      'Single to left, runner thrown out at home, left fielder to the pitcher.'
    ])
      expect(thrownHome(words), words).contains(`${LF} f_assist, P f_putout`)
    // However he came by the ball; a catcher named has an assist.
    expect(
      thrownHome(
        'Single to left, runner thrown out at home, then throws to the pitcher, batter safe at second.'
      )
    ).contains(`${LF} f_assist, P f_putout`)
    const catcher = fieldersIn(selfPitched().session).C!.id
    for (const words of [
      'Single to left, throws home, runner out, catcher throws to the pitcher.',
      'Single to left, runner out at home, catcher throws it to the pitcher.',
      'Single to left, throws to the catcher, runner out at home, throw to the pitcher covering first, batter safe.'
    ])
      expect(thrownHome(words), words).contains(
        `${LF} f_assist, ${catcher} f_assist, P f_putout`
      )
  })

  it('gives the out at second to nobody in a play with a throw to him', function () {
    for (const words of [
      'Grounder to first, runner out at second, pitcher covering, batter safe at first.',
      'Grounder to first, runner out at second, back to the pitcher covering, batter safe at first.',
      'Grounder to first, throws to second for the out, pitcher covering, batter safe at first.',
      'Grounder to first, runner out at second, back to the pitcher covering, batter beats the throw.'
    ]) {
      const start = selfPitched()
      start.session.liveData.linescore.offense.first = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          words,
          start,
          { ...ball, fielder: FIRST_BASEMAN },
          { type: 'result', eventType: 'fielders_choice' },
          {
            type: 'runnerMovement',
            runner: 9,
            to: '2B',
            out: true,
            fielders: [FIRST_BASEMAN, SS]
          }
        )
      )
      expect(credits(state), words).includes(
        `${FIRST_BASEMAN} f_assist, P f_putout`
      )
    }
  })

  it('gives the out at second to nobody on a ball to short thrown on to him', function () {
    for (const words of [
      'Grounder to short, throws to second for the out, tosses it to the pitcher.',
      'Grounder to short, flips to second, out, throws to the pitcher.'
    ]) {
      const start = selfPitched()
      start.session.liveData.linescore.offense.first = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          words,
          start,
          { ...ball, fielder: SS },
          { type: 'result', eventType: 'fielders_choice' },
          {
            type: 'runnerMovement',
            runner: 9,
            to: '2B',
            out: true,
            fielders: [SS, SECOND_BASEMAN]
          }
        )
      )
      expect(credits(state), words).includes(`${SS} f_assist, P f_putout`)
    }
  })

  it('reads no throw to him in a fielder’s choice on his ball (15.harness-review.1)', function () {
    const start = selfPitched()
    start.session.liveData.linescore.offense.first = playerRef(start.session, 9)
    const state = settle(
      sayAs(
        'Fielder’s choice to the pitcher, runner out at second, batter safe at first.',
        start,
        ball,
        { type: 'result', eventType: 'fielders_choice' },
        {
          type: 'runnerMovement',
          runner: 9,
          to: '2B',
          out: true,
          fielders: [SS]
        }
      )
    )
    expect(credits(state)).deep.equals([`${SS} f_putout`])
  })

  it('gives nobody the batter’s out alone where a runner was put out first (15.harness-review.2)', function () {
    const atSecond: ScoringAction = {
      type: 'runnerMovement',
      runner: 9,
      to: '2B',
      out: true,
      fielders: [SS, SECOND_BASEMAN]
    }
    const atFirst: ScoringAction = {
      type: 'runnerMovement',
      runner: BATTER,
      to: '1B',
      out: true,
      fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
    }
    // The batter's out left to the rules, and sent.
    for (const outs of [[atSecond], [atSecond, atFirst]]) {
      const start = selfPitched()
      start.session.liveData.linescore.offense.first = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          'Grounder to short, throws to second, runner out, throws to the pitcher covering first, batter out.',
          start,
          { ...ball, fielder: SS },
          { type: 'result', eventType: 'field_out', outBy: 'throw' },
          ...outs
        )
      )
      expect(state.session.liveData.linescore.outs).equals(2)
      expect(credits(state)).has.members([
        `${SS} f_assist, ${SECOND_BASEMAN} f_putout`,
        `${SECOND_BASEMAN} f_assist, P f_putout`
      ])
    }
  })

  it('keeps a throw to him after a runner tags up or touches a base (15.harness-review.3)', function () {
    for (const [words, trajectory, result] of [
      [
        'Fly out to left, runner on third tags up, left fielder throws home to the pitcher, runner out.',
        'fly_ball',
        caughtOut
      ],
      [
        'Single to left, runner touches third and heads home, throw home to the pitcher, runner out.',
        'line_drive',
        { type: 'result', eventType: 'single' }
      ]
    ] as const) {
      const start = selfPitched()
      start.session.liveData.linescore.offense.third = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          words,
          start,
          { type: 'ballInPlay', contact: 'swing', trajectory, fielder: LF },
          result,
          { type: 'runnerMovement', runner: 9, to: 'home', out: true }
        )
      )
      expect(credits(state), words).includes(`${LF} f_assist, P f_putout`)
    }
  })

  it('leaves a fielder his own tag of a batter or runner “tagged out” (16.harness-review.2)', function () {
    const batter = settle(
      sayAs(
        'Grounder to first, batter tagged out, tosses it to the pitcher.',
        selfPitched(),
        { ...ball, fielder: FIRST_BASEMAN },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      )
    )
    expect(credits(batter)).deep.equals([`${FIRST_BASEMAN} f_putout`])

    const start = selfPitched()
    start.session.liveData.linescore.offense.second = playerRef(
      start.session,
      9
    )
    const runner = settle(
      sayAs(
        'Grounder to third, runner tagged out at third, tosses it to the pitcher.',
        start,
        { ...ball, fielder: THIRD_BASEMAN },
        { type: 'result', eventType: 'fielders_choice' },
        {
          type: 'runnerMovement',
          runner: 9,
          to: '3B',
          out: true,
          fielders: [THIRD_BASEMAN]
        }
      )
    )
    expect(credits(runner)).deep.equals([
      `${THIRD_BASEMAN} f_putout`,
      `${THIRD_BASEMAN} f_fielded_ball`
    ])
  })

  it('keeps a throw to him after a runner named by his base tags or touches one (16.harness-review.3)', function () {
    for (const [words, base, to] of [
      [
        'Fly out to left, runner on third tags, left fielder throws home to the pitcher, runner out.',
        'third',
        caughtOut
      ],
      [
        'Fly out to left, runner on third tags and goes, left fielder throws home to the pitcher, runner out.',
        'third',
        caughtOut
      ],
      [
        'Single to left, runner from second touches third and heads home, left fielder throws home to the pitcher, runner out.',
        'second',
        { type: 'result', eventType: 'single' }
      ]
    ] as const) {
      const start = selfPitched()
      start.session.liveData.linescore.offense[base] = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          words,
          start,
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: to === caughtOut ? 'fly_ball' : 'line_drive',
            fielder: LF
          },
          to,
          { type: 'runnerMovement', runner: 9, to: 'home', out: true }
        )
      )
      expect(credits(state), words).includes(`${LF} f_assist, P f_putout`)
    }
  })

  it('throws to him as he covers first, after a step on a base or a tag (16.harness-review.4)', function () {
    for (const [words, fielder] of [
      [
        'Grounder to short, steps on second, runner out, throws to the pitcher covering first, batter out.',
        SS
      ],
      [
        'Grounder to second, tags the runner, throws to the pitcher covering first, batter out.',
        SECOND_BASEMAN
      ]
    ] as const) {
      const start = selfPitched()
      start.session.liveData.linescore.offense.first = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          words,
          start,
          { ...ball, fielder },
          { type: 'result', eventType: 'field_out', outBy: 'throw' },
          {
            type: 'runnerMovement',
            runner: 9,
            to: '2B',
            out: true,
            fielders: [fielder]
          }
        )
      )
      expect(state.session.liveData.linescore.outs).equals(2)
      expect(credits(state), words).has.members([
        `${fielder} f_putout`,
        `${fielder} f_assist, P f_putout`
      ])
    }
  })

  it('reads “feeds” and “fires” to him as throws where no fielder is named (16.harness-review.6)', function () {
    const credited = (words: string): string[] =>
      credits(
        settle(
          sayAs(words, selfPitched(), ball, {
            type: 'result',
            eventType: 'field_out',
            outBy: 'throw'
          })
        )
      )
    for (const [said, as] of [
      [
        'Ground ball, feeds the pitcher covering first, out.',
        'Ground ball, flips to the pitcher covering first, out.'
      ],
      [
        'Grounder to the right side, fires to the pitcher covering first, out.',
        'Grounder to the right side, tosses it to the pitcher covering first, out.'
      ]
    ])
      expect(credited(said), said).deep.equals(credited(as))
  })

  it('reads each batter’s throw by his own words', function () {
    const thrownOut: ScoringAction = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'throw'
    }
    const state = settle(
      sayAs(
        'Grounder to first, flips to the pitcher. Next batter grounds to short, out at first.',
        selfPitched(),
        { ...ball, fielder: FIRST_BASEMAN },
        thrownOut,
        { ...ball, fielder: SS },
        thrownOut
      )
    )
    expect(credits(state)).deep.equals([
      `${FIRST_BASEMAN} f_assist, P f_putout`,
      `${SS} f_assist, ${FIRST_BASEMAN} f_putout`
    ])
  })

  it('keeps the relay man of a throw he took', function () {
    const start = selfPitched()
    start.session.liveData.linescore.offense.second = playerRef(
      start.session,
      9
    )
    const state = settle(
      sayAs(
        'Single to left, shortstop relays to the pitcher covering home, runner out.',
        start,
        { type: 'ballInPlay', contact: 'swing', fielder: LF },
        { type: 'result', eventType: 'single' },
        {
          type: 'runnerMovement',
          runner: 9,
          to: 'home',
          out: true,
          fielders: [LF, SS]
        }
      )
    )
    expect(credits(state)).includes(
      `${LF} f_assist, ${SS} f_assist, P f_putout`
    )
  })

  it('gives the shortstop his putout on a double play the stand-in ends', function () {
    const start = selfPitched()
    start.session.liveData.linescore.offense.first = playerRef(start.session, 9)
    const state = settle(
      sayAs(
        'Grounder to first, throws to the shortstop, back to the pitcher covering first, double play.',
        start,
        { ...ball, fielder: FIRST_BASEMAN },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      )
    )
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(credits(state)).deep.equals([
      `${FIRST_BASEMAN} f_assist, ${SS} f_putout`
    ])
  })

  it('credits nobody at first however a double play that ends with him is said', function () {
    const turned = (words: string, fielder?: number): ScoringState => {
      const start = selfPitched()
      start.session.liveData.linescore.offense.first = playerRef(
        start.session,
        9
      )
      const state = settle(
        sayAs(
          words,
          start,
          fielder == null ? ball : { ...ball, fielder },
          groundOut
        )
      )
      expect(state.session.liveData.linescore.outs, words).equals(2)
      return state
    }
    for (const words of [
      'Grounder to first, throws to the shortstop, back to the pitcher, double play.',
      'Grounder to first, throws to the shortstop, back to the pitcher covering, double play.',
      'Grounder to first, throws to the shortstop, back to the pitcher, who covers first, double play.',
      'Grounder to first, throws to the shortstop, pitcher takes the throw at first, double play.',
      'Grounder to first, throws to the shortstop, pitcher covering, double play.',
      'Grounder to first, throws to second, back to the pitcher, double play.',
      'Grounder to first throws to second back to the pitcher covering double play.',
      'Double play, grounder to first, throws to second, back to the pitcher.',
      'Grounder to first, throws to second, back to first, pitcher covering, double play.',
      'Grounder to first, throws down to second, back to the pitcher, double play.',
      'Double play, first baseman to shortstop to pitcher.',
      'Grounder to first, feeds the shortstop, who feeds the pitcher, double play.',
      'Grounder to first, fires to second, fires back to the pitcher, double play.'
    ])
      expect(credits(turned(words, FIRST_BASEMAN)), words).deep.equals([
        `${FIRST_BASEMAN} f_assist, ${SS} f_putout`
      ])
    expect(
      credits(
        turned(
          'Grounder to the pitcher, throws to the shortstop, back to the pitcher covering first, double play.'
        )
      )
    ).deep.equals([`${SS} f_putout`])
    // A throw to him anywhere in the play, and the last putout is nobody's.
    for (const words of [
      'Double play, grounder to third, throws to the shortstop, on to first, pitcher covering home.',
      'Grounder to third, throws to the shortstop, on to first, double play, throws it to the pitcher.'
    ])
      expect(credits(turned(words, THIRD_BASEMAN)), words).deep.equals([
        `${THIRD_BASEMAN} f_assist, ${SS} f_putout`
      ])
    // On to the first baseman, it is his, whoever gets the ball back.
    for (const words of [
      'Grounder to third, throws to the shortstop, on to the first baseman, double play.',
      'Grounder to third, throws to the shortstop, on to the first baseman, double play, ball back to the pitcher.',
      'Double play, grounder to third, throws to the shortstop, on to first, ball back to the pitcher.'
    ])
      expect(credits(turned(words, THIRD_BASEMAN)), words).deep.equals([
        `${THIRD_BASEMAN} f_assist, ${SS} f_putout`,
        `${SS} f_assist, ${FIRST_BASEMAN} f_putout`
      ])
  })

  it('charges him with a throw he drops', function () {
    for (const words of [
      'Grounder to first, flip to the pitcher covering, he drops it, error.',
      'Grounder to first, the pitcher drops the throw, error.'
    ]) {
      const state = settle(
        sayAs(
          words,
          selfPitched(),
          { ...ball, fielder: FIRST_BASEMAN },
          fieldError
        )
      )
      expect(state.dictationQuestion, words).equals(undefined)
      expect(credits(state), words).deep.equals([
        `${FIRST_BASEMAN} f_fielded_ball, P f_fielding_error`
      ])
    }
  })

  it('gives no outfielder an assist when a runner is doubled off his catch', function () {
    const start = selfPitched()
    start.session.liveData.linescore.offense.first = playerRef(start.session, 9)
    const state = settle(
      sayAs(
        'Lines out to the pitcher, runner doubled off first.',
        start,
        { ...liner, direction: 'center' },
        caughtOut,
        { type: 'runnerMovement', runner: 9, to: '1B', out: true }
      )
    )
    expect(state.dictation?.problem).equals(undefined)
    expect(state.session.liveData.linescore.outs).equals(2)
    expect(credits(state).join()).contains('P f_putout')
    expect(credits(state).join()).not.contain(`${CF} `)
  })

  it('still credits a pitcher who is a player', function () {
    const pitcher = game().session.liveData.linescore.defense.P!.id
    const state = settle(
      sayAs(
        'Pops out to the pitcher.',
        game(),
        { type: 'ballInPlay', contact: 'swing', fielder: pitcher },
        caughtOut
      )
    )
    expect(credits(state)).deep.equals([`${pitcher} f_putout`])
  })
})

describe('a choice’s relay said after an out between pitches', function () {
  it('throws from where the second baseman stands, not from the earlier out’s bag (U6)', function () {
    const field = new DrawnField(game({ first: 5, third: 7 }))
    field.send({ type: 'PITCH', kind: 'ball' }).play()
    field.tapOut(5, 2, 'Caught Stealing', [
      { id: 11, point: field.places.get(11)! },
      { id: SECOND_BASEMAN, point: BASES[2] }
    ])
    const earlier = JSON.parse(
      JSON.stringify(
        field.play().state.session.liveData.plays.currentPlay!.source
          .teamstation.runnerActions![0]
      )
    )
    const open = settle(
      say(field.state, grounder, choice, {
        type: 'runnerMovement',
        runner: 7,
        to: 'home',
        out: true,
        fielders: [SS, 11]
      })
    )
    expect(open.session.pending?.outcome).equals("Fielder's Choice")
    const done = completeSentence(open.session, [
      {
        type: 'runnerMovement',
        runner: BATTER,
        to: '1B',
        fielders: [SECOND_BASEMAN, FIRST_BASEMAN]
      }
    ])
    if (!('actions' in done)) throw new Error('asked a question')
    // The sentence says no place for the throw: the field gives it one.
    expect(
      done.actions.some(
        action => action.type === 'runnerMovement' && action.locations != null
      )
    ).equals(false)
    const home = field.places.get(SECOND_BASEMAN)
    const said = settle(say(open, ...(done.actions as ScoringAction[])))
    expect(said.dictation?.problem).equals(undefined)
    const plays = said.session.liveData.plays
    const { runnerActions, fieldingRoute } = (
      plays.currentPlay ?? plays.allPlays.at(-1)!
    ).source.teamstation
    expect(runnerActions![0]).deep.equals(earlier)
    expect(
      fieldingRoute!
        .filter(hop => hop.player?.id === SECOND_BASEMAN)
        .map(hop => hop.location)
    ).deep.equals([BASES[2], home])
  })
})
