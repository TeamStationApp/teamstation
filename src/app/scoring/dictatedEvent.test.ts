import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { ScoringAction } from '../../common/scoring/actions'
import { nextDecision } from '../../common/scoring/rules'
import { setupOf } from '../../common/scoring/state'
import { after as played, close, game, strike } from '../../test/scoringGames'
import { completeMotions } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { lstrings } from '../locales/strings'
import { gameFixture } from './isUnscoredGame.test'
import { overrideDraftOf } from './overrideModel'
import {
  initialScoringState,
  resumedScoringState,
  scoringReducer,
  screenOf
} from './scoringMachine'
import { playerRef } from './scoringSelectors'
import type { ScoringPhase, ScoringState } from './scoringTypes'

const FINISH = 'Finish what is on screen, then say it again'

function fresh(): ScoringState {
  return initialScoringState(scoringSession(gameFixture))
}
function say(
  state: ScoringState,
  actions: ScoringAction[],
  transcript = 'said'
): ScoringState {
  return scoringReducer(state, { type: 'DICTATED', transcript, actions })
}
const single: ScoringAction[] = [
  {
    type: 'ballInPlay',
    contact: 'swing',
    launchAngle: 15,
    location: { x: 5, z: -80 },
    fielder: 17
  },
  { type: 'result', eventType: 'single' }
]

describe('a dictated sentence', function () {
  it('applies every action in order as one undo step, labelled with what was said', function () {
    const before = fresh()
    const actions: ScoringAction[] = [
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'C' },
      ...single
    ]
    const after = say(before, actions, 'ball, strike, single to center')
    expect(after.log).deep.equals(actions)
    expect(after.past).to.have.length(1)
    expect(after.past[0].label).equals('ball, strike, single to center')
    expect(after.dictation).deep.equals({
      transcript: 'ball, strike, single to center'
    })
    expect(after.motions.length).greaterThan(0)
    const settled = completeMotions(after)
    expect(nextDecision(settled.session)).equals('close')
    expect(settled.phase).equals('correctionWindow')

    const undone = scoringReducer(after, { type: 'UNDO' })
    expect(undone.log).deep.equals([])
    expect(undone.past).to.have.length(0)
    expect(undone.dictation).equals(undefined)
  })

  it('is refused whole when the rules engine refuses any action, with its reason', function () {
    const before = say(fresh(), [{ type: 'pitch', call: 'B' }])
    const after = say(before, [
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      // Nobody is on second to steal third.
      { type: 'baseRunning', runner: 3, kind: 'steal', to: '3B' }
    ])
    expect(after.log).equals(before.log)
    expect(after.session).equals(before.session)
    expect(after.past).equals(before.past)
    expect(after.dictation?.transcript).equals('said')
    expect(after.dictation?.problem?.code).oneOf([
      'illegal',
      'notNow',
      'unknownPlayer'
    ])
    expect(after.dictation?.problem?.message).is.a('string').and.not.equal('')
  })

  it('returns the very same state for an empty sentence', function () {
    const state = fresh()
    state.phase = 'correctionWindow'
    expect(say(state, [])).equals(state)
  })

  it('is refused on a read-only screen with the read-only reason', function () {
    const state = { ...fresh(), readOnly: true }
    const after = say(state, [{ type: 'pitch', call: 'B' }])
    expect(after.log).deep.equals([])
    expect(after.dictation?.problem).deep.equals({
      code: 'notNow',
      message: 'Scoring is read-only'
    })
  })

  describe('applies only with the screen at rest', function () {
    const drawing: ScoringPhase[] = [
      'locateFielder',
      'locateLanding',
      'trajectory',
      'runnerDecision'
    ]
    for (const phase of drawing)
      it(`is refused in ${phase}`, function () {
        const state = { ...fresh(), phase }
        const after = say(state, [{ type: 'pitch', call: 'B' }])
        expect(after.log).deep.equals([])
        expect(after.session).equals(state.session)
        expect(after.dictation?.problem?.message).equals(FINISH)
      })

    it('is refused while a runner is being dragged', function () {
      const base = fresh()
      const state = {
        ...base,
        runnerDraft: {
          historyLength: 0,
          logLength: base.log.length,
          screen: screenOf(base)
        }
      }
      expect(
        say(state, [{ type: 'pitch', call: 'B' }]).dictation?.problem?.message
      ).equals(FINISH)
    })

    it('is refused under a wild-pitch draft, which sits in ready', function () {
      let walked = fresh()
      for (let n = 0; n < 4; n++)
        walked = scoringReducer(walked, { type: 'PITCH', kind: 'ball' })
      walked = scoringReducer(completeMotions(walked), { type: 'CLOSE_PLAY' })
      const drafting = scoringReducer(walked, {
        type: 'MORE',
        input: { action: 'Wild Pitch' }
      })
      expect(drafting.moreDraft).not.equal(undefined)
      expect(drafting.phase).equals('ready')
      const after = say(drafting, [{ type: 'pitch', call: 'B' }])
      expect(after.log).equals(drafting.log)
      expect(after.dictation?.problem?.message).equals(FINISH)
    })

    it('is refused while a pitch animates, and the animation still finishes', function () {
      const base = { ...fresh(), presentationEnabled: true }
      const pitching = scoringReducer(base, { type: 'PITCH', kind: 'ball' })
      const sequence = pitching.presentation
      expect(sequence).not.equal(null)
      const after = say(pitching, [{ type: 'pitch', call: 'B' }])
      expect(after.log).equals(pitching.log)
      expect(after.dictation?.problem?.message).equals(FINISH)
      const done = scoringReducer(after, {
        type: 'PRESENTATION_DONE',
        id: sequence!.id,
        generation: sequence!.generation,
        stage: sequence!.stage
      })
      expect(done.presentation).equals(null)
      expect(done.log).to.have.length(1)
    })

    it('applies in ready and in the correction window', function () {
      expect(say(fresh(), [{ type: 'pitch', call: 'B' }]).log).to.have.length(1)
      const decided = completeMotions(say(fresh(), single))
      expect(decided.phase).equals('correctionWindow')
      expect(say(decided, [{ type: 'pitch', call: 'B' }]).log).to.have.length(3)
    })

    it('lets the rules engine decide in awaitingBatter', function () {
      const state = fresh()
      const session = state.session
      session.liveData.boxscore.teams.away.battingOrder = [1]
      session.liveData.linescore.offense.first = playerRef(session, 1)
      session.liveData.plays.currentPlay = null
      session.liveData.linescore.offense.batter = null
      session.awaitingBatter = {
        teamId: session.gameData.teams.away.id,
        dueIndex: 0,
        duePlayerId: 1
      }
      state.phase = 'awaitingBatter'
      const after = say(state, [{ type: 'pitch', call: 'B' }])
      expect(after.dictation?.problem?.message).equals(
        'The batter due is on base: change the lineup first'
      )
    })
  })

  describe('a correction of the outs right after the third out', function () {
    const strikeouts = (count: number): ScoringAction[] =>
      Array.from({ length: count }, () => [
        strike,
        strike,
        strike,
        close
      ]).flat()
    const scored = (...actions: ScoringAction[]): ScoringState =>
      resumedScoringState(played(game(), ...actions), actions)
    const setsOuts = (
      outs: number,
      more: Partial<ScoringAction & { type: 'gameFlow' }> = {}
    ): ScoringAction => ({
      type: 'gameFlow',
      kind: 'override',
      outs,
      keepBases: true,
      ...more
    })
    const outsOf = (state: ScoringState): number =>
      state.session.liveData.linescore.outs

    it('is not applied to the half that follows, and says to undo the play', function () {
      const closed = strikeouts(3)
      // The play closed, or decided and about to close; either half.
      for (const actions of [
        closed,
        closed.slice(0, -1),
        [...closed, ...strikeouts(3)]
      ]) {
        const before = scored(...actions)
        const said = say(before, [setsOuts(2)], "That's two outs, fix it.")
        expect(said.dictation).deep.equals({
          transcript: "That's two outs, fix it.",
          problem: { code: 'notNow', message: lstrings.dictation_half_over }
        })
        expect(said.log).deep.equals(before.log)
        expect(said.past).has.length(0)
        expect(said.session).deep.equals(before.session)
      }
    })

    it('is applied to a half that is not over, or that has begun', function () {
      const over = strikeouts(3)
      const applied = (state: ScoringState, action: ScoringAction): number => {
        const said = say(state, [action])
        expect(said.dictation?.problem).equals(undefined)
        return outsOf(said)
      }
      expect(applied(scored(), setsOuts(1))).equals(1)
      expect(applied(scored(...strikeouts(1)), setsOuts(2))).equals(2)
      expect(applied(scored(...over, strike), setsOuts(2))).equals(2)
      expect(applied(scored(...over, ...strikeouts(1)), setsOuts(2))).equals(2)
      // The new half's outs were set by hand: it is the one corrected.
      expect(applied(scored(...over, setsOuts(1)), setsOuts(2))).equals(2)
      // One that names its half means it.
      expect(applied(scored(...over), setsOuts(2, { top: false }))).equals(2)
    })

    it('is applied once the new half was corrected or given its runner', function () {
      const over = strikeouts(3)
      const corrects = (
        more: Partial<ScoringAction & { type: 'gameFlow' }>
      ): ScoringAction => ({ type: 'gameFlow', kind: 'override', ...more })
      const since: Array<[string, ScoringAction]> = [
        ['bases', corrects({ bases: [11, null, null] })],
        ['bases emptied', corrects({ bases: [null, null, null] })],
        [
          'tiebreaker runner',
          { type: 'gameFlow', kind: 'placeRunner', runner: 18, base: '2B' }
        ],
        ['score', corrects({ homeScore: 1, keepBases: true })],
        ['batter', corrects({ batter: 12, keepBases: true })],
        ['pitcher', corrects({ pitcher: 2, keepBases: true })],
        ['no outs', setsOuts(0)]
      ]
      for (const [name, action] of since) {
        const before = scored(...over, action)
        const said = say(before, [setsOuts(1)], 'There should be one out.')
        expect(said.dictation?.problem, name).equals(undefined)
        expect(outsOf(said), name).equals(1)
        const { offense, teams } = said.session.liveData.linescore
        const had = before.session.liveData.linescore
        expect(offense, name).deep.equals(had.offense)
        expect(teams, name).deep.equals(had.teams)
      }
      // One sentence may do both, and so may two said one after the other.
      const both = say(scored(...over), [since[0][1], setsOuts(1)])
      expect(both.dictation?.problem).equals(undefined)
      expect(outsOf(both)).equals(1)
      const first = say(scored(...over), [since[0][1]])
      expect(outsOf(say(first, [setsOuts(1)]))).equals(1)
      // The correction undone, the play is the last thing scored again.
      const undone = scoringReducer(first, { type: 'UNDO' })
      expect(say(undone, [setsOuts(1)]).dictation?.problem?.message).equals(
        lstrings.dictation_half_over
      )
    })

    it('is not applied right after the half was ended by hand or by voice', function () {
      const endHalf: ScoringAction = {
        type: 'gameFlow',
        kind: 'endHalf',
        keepAtBat: true
      }
      const refusal = lstrings.dictation_half_ended
      const two = scored(...strikeouts(2))
      const byButton = scoringReducer(two, { type: 'END_HALF' })
      expect(byButton.log.at(-1)).deep.equals(endHalf)
      const byVoice = say(two, [endHalf], 'End the half.')
      const setup = setupOf(byButton.session)
      const lineup: ScoringAction = { type: 'lineup', kind: 'roster', setup }
      for (const before of [
        byButton,
        byVoice,
        scored(...strikeouts(2), endHalf, lineup)
      ]) {
        const said = say(before, [setsOuts(1)], 'There should be one out.')
        expect(said.dictation?.problem).deep.equals({
          code: 'notNow',
          message: refusal
        })
        expect(said.log).deep.equals(before.log)
        expect(outsOf(said)).equals(0)
        expect(say(before, [setsOuts(0)]).dictation?.problem).equals(undefined)
      }
      // Undone, the half goes on, and it is the one corrected.
      const undone = scoringReducer(byButton, { type: 'UNDO' })
      const said = say(undone, [setsOuts(1)])
      expect(said.dictation?.problem).equals(undefined)
      expect(outsOf(said)).equals(1)
      // Played, corrected or given its runner, the new half is the one meant.
      for (const since of [
        strike,
        setsOuts(0),
        { type: 'gameFlow', kind: 'placeRunner', runner: 18, base: '2B' }
      ] as ScoringAction[]) {
        const begun = scored(...strikeouts(2), endHalf, since)
        const corrected = say(begun, [setsOuts(1)])
        expect(corrected.dictation?.problem, JSON.stringify(since)).equals(
          undefined
        )
        expect(outsOf(corrected)).equals(1)
      }
      // So it is when one sentence ends the half and says the outs.
      const both = say(two, [endHalf, setsOuts(1)])
      expect(both.dictation?.problem).equals(undefined)
      expect(outsOf(both)).equals(1)
    })

    it('is not applied after a lineup change alone', function () {
      const over = strikeouts(3)
      const setup = setupOf(played(game(), ...over))
      const before = scored(...over, { type: 'lineup', kind: 'roster', setup })
      expect(say(before, [setsOuts(2)]).dictation?.problem?.message).equals(
        lstrings.dictation_half_over
      )
    })

    it('never refuses zero outs, which the new half has', function () {
      const before = scored(...strikeouts(3))
      const alone = say(before, [setsOuts(0)], 'Nobody out, fix it.')
      expect(alone.dictation?.problem).equals(undefined)
      expect(outsOf(alone)).equals(0)
      const { keepBases: _keep, ...placed } = setsOuts(0, {
        bases: [null, 11, null]
      }) as ScoringAction & { type: 'gameFlow' }
      const said = say(
        before,
        [placed],
        'Fix the bases, nobody out, runner on second.'
      )
      expect(said.dictation?.problem).equals(undefined)
      expect(outsOf(said)).equals(0)
      expect(said.session.liveData.linescore.offense.second?.id).equals(11)
    })

    it('leaves a correction of the bases, and the Overrides sheet, alone', function () {
      const before = scored(...strikeouts(3))
      const { keepBases: _keep, ...bases } = setsOuts(0, {
        outs: undefined,
        bases: [11, null, null]
      }) as ScoringAction & { type: 'gameFlow' }
      const said = say(before, [bases])
      expect(said.dictation?.problem).equals(undefined)
      expect(said.session.liveData.linescore.offense.first?.id).equals(11)
      const sheet = scoringReducer(before, {
        type: 'OVERRIDE',
        draft: { ...overrideDraftOf(before.session), outs: 2 }
      })
      expect(outsOf(sheet)).equals(2)
    })

    it('is applied once the play is undone', function () {
      const before = say(
        scored(...strikeouts(2)),
        [strike, strike, strike],
        'Strike three.'
      )
      const settled = completeMotions(before)
      expect(say(settled, [setsOuts(1)]).dictation?.problem?.message).equals(
        lstrings.dictation_half_over
      )
      const undone = scoringReducer(settled, { type: 'UNDO' })
      const said = say(undone, [setsOuts(1)])
      expect(said.dictation?.problem).equals(undefined)
      expect(outsOf(said)).equals(1)
    })
  })

  describe('a correction while the batter up is in the order twice', function () {
    const order = [1, 2, 3, 4, 1, 5, 6, 7, 8]
    const override = (
      more: Partial<ScoringAction & { type: 'gameFlow' }>
    ): ScoringAction => ({ type: 'gameFlow', kind: 'override', ...more })
    const strikeout = [strike, strike, strike]
    const upAt = (batterIndex: number): ScoringState => {
      const state = game()
      state.liveData.boxscore.teams.away.battingOrder = [...order]
      return initialScoringState(
        played(state, override({ batter: order[batterIndex], batterIndex }))
      )
    }
    const placeOf = (state: ScoringState): number =>
      state.session.liveData.boxscore.teams.away.battingIndex
    const batterOf = (state: ScoringState): number | undefined =>
      state.session.liveData.linescore.offense.batter?.id

    it('keeps his place, with the runners kept or set', function () {
      for (const action of [
        override({ outs: 1, keepBases: true }),
        override({ outs: 1, bases: [2, null, null] })
      ]) {
        const said = say(upAt(4), [action])
        expect(said.dictation?.problem).equals(undefined)
        expect(said.session.liveData.linescore.outs).equals(1)
        expect([placeOf(said), batterOf(said)]).deep.equals([4, 1])
        expect(said.log.at(-1)).deep.equals({ ...action, batterIndex: 4 })
        const next = completeMotions(say(said, strikeout))
        const after = say(next, [{ type: 'pitch', call: 'B' }])
        expect([placeOf(after), batterOf(after)]).deep.equals([5, 5])
      }
    })

    it('keeps the place of the batter a play in the same sentence brought up', function () {
      const said = say(upAt(3), [
        ...strikeout,
        override({ outs: 2, keepBases: true })
      ])
      expect(said.dictation?.problem).equals(undefined)
      expect([placeOf(said), batterOf(said)]).deep.equals([4, 1])
      expect(said.session.liveData.linescore.outs).equals(2)
    })

    it('names no place where none is needed: his first, a named batter, another half', function () {
      const added = (state: ScoringState, action: ScoringAction): void => {
        const said = say(state, [action])
        expect(said.dictation?.problem).equals(undefined)
        expect(said.log.at(-1)).deep.equals(action)
      }
      added(upAt(0), override({ outs: 1, keepBases: true }))
      added(upAt(4), override({ batter: 2, keepBases: true }))
      added(
        upAt(4),
        override({ top: false, batter: 10, pitcher: 2, keepBases: true })
      )
      const later = say(upAt(4), [override({ inning: 2, keepBases: true })])
      expect(later.log.at(-1)).not.property('batterIndex')
    })

    it('leaves a stored override without a place to replay as it did', function () {
      const { session } = upAt(4)
      for (const stored of [
        override({ outs: 1 }),
        override({ outs: 1, keepBases: true })
      ])
        expect(
          played(session, stored).liveData.boxscore.teams.away.battingIndex
        ).equals(0)
    })
  })

  it('clears the last reason at the next sentence, and on reset', function () {
    const refused = say({ ...fresh(), phase: 'trajectory' }, [
      { type: 'pitch', call: 'B' }
    ])
    expect(refused.dictation?.problem).not.equal(undefined)
    const next = say(
      { ...refused, phase: 'ready' },
      [{ type: 'pitch', call: 'B' }],
      'ball'
    )
    expect(next.dictation).deep.equals({ transcript: 'ball' })
    expect(next.past[0].screen.dictation).equals(undefined)
    const reset = scoringReducer(refused, {
      type: 'RESET',
      session: refused.session,
      log: refused.log
    })
    expect(reset.dictation).equals(undefined)
  })

  it('closes the decided play itself when the next sentence begins', function () {
    const decided = completeMotions(say(fresh(), single, 'single to center'))
    expect(nextDecision(decided.session)).equals('close')
    const plays = decided.session.liveData.plays.allPlays.length
    const next = say(decided, [{ type: 'pitch', call: 'B' }], 'ball')
    expect(next.session.liveData.plays.allPlays.length).equals(plays + 1)
    expect(next.log.at(-1)).deep.equals({ type: 'pitch', call: 'B' })
    const settled = completeMotions(next)
    expect(settled.phase).oneOf(['ready', 'awaitingBatter'])
    expect(settled.session.liveData.linescore.balls).equals(1)
  })

  it('refuses an explicit close of an undecided play, whole', function () {
    const after = say(fresh(), [
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'closePlay' }
    ])
    expect(after.log).deep.equals([])
    expect(after.dictation?.problem?.message).equals(
      'The play is not decided yet'
    )
  })
})
