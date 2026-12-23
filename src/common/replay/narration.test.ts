import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  AWAY_PLAYERS,
  finalGame,
  HOME_PLAYERS,
  rallyGame,
  replayActions,
  replayContext,
  scored
} from '../../test/replayGameFixture'
import {
  after,
  ball,
  close,
  F,
  game,
  single,
  strike,
  strikeout,
  TEAMS,
  walk
} from '../../test/scoringGames'
import { type GameRulesForGame, rulesForGame } from '../gameRules/forGame'
import { type PresetId, PRESETS } from '../gameRules/presets'
import type { GameRules } from '../gameRules/types'
import type { ScoringAction } from '../scoring/actions'
import { applyAction } from '../scoring/apply'
import { freshGame, newSetup } from '../scoring/lineup'
import { withReaderNames } from '../scoring/readerNames'
import type { StoredGame } from '../scoring/session'
import { EMPTY_SPOT, type GameState, setupOf } from '../scoring/state'
import type { Transition } from '../scoring/transitions'
import { userIdOfGumbo } from '../userId'
import {
  direction,
  fit,
  MAX_NARRATION,
  narrateStep,
  narrateTimeline,
  type Narration,
  scorersSentence,
  spoken,
  stepsWithStates
} from './narration'
import { namesOf } from './replayNames'
import { type ReplayStep, replayTimelineOf } from './replayTimeline'

/** What the announcer says for `actions` taken on `state`, as one step. */
function say(state: GameState, ...actions: ScoringAction[]): Narration {
  let now = state
  const transitions: Transition[] = []
  for (const action of actions) {
    const applied = applyAction(now, action)
    expect(applied.problems, JSON.stringify(action)).deep.equals([])
    transitions.push(...applied.transitions)
    now = applied.state
  }
  return narrateStep(state, { actions }, now, transitions)
}

const inPlay = (
  fielder: number,
  launchAngle: number,
  location: { x: number; z: number }
): Extract<ScoringAction, { type: 'ballInPlay' }> => ({
  type: 'ballInPlay',
  contact: 'swing',
  fielder,
  launchAngle,
  location
})

describe('what a game’s rules do on their own', function () {
  const short = (
    order: number[],
    change: Partial<GameRules> = {}
  ): GameState => {
    const chain = {
      presetId: 'baseball' as const,
      rules: {
        ...PRESETS.baseball.rules,
        shortLineup: 'automaticOut' as const,
        ...change
      }
    }
    const state = game()
    state.gameData.rules = rulesForGame({ homeRules: chain, awayRules: chain })
    return after(state, {
      type: 'lineup',
      kind: 'battingOrder',
      side: 'away',
      order
    })
  }
  const E = EMPTY_SPOT
  const ONE: ScoringAction[] = [
    { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
    { type: 'result', eventType: 'single' }
  ]
  const OUT: ScoringAction[] = [strike, strike, strike]
  const endHalf: ScoringAction = { type: 'gameFlow', kind: 'endHalf' }

  it('says an empty spot’s out before the first pitch, and after the play before it', function () {
    expect(say(short([E, 2, 3]), ball).text).match(
      /^An empty spot in the order is an automatic out\. One out\. .*Ball one/
    )
    expect(say(after(short([1, E, 3]), ...ONE), close).text).equals(
      'An empty spot in the order is an automatic out. One out.'
    )
  })

  it('says it before the pitch that closes the play ahead of it', function () {
    expect(say(after(short([1, E, 3]), ...OUT), ball).text).match(
      /^An empty spot in the order is an automatic out\. Two outs\. .* steps in\. .*Ball one/
    )
  })

  it('says the third out once, as the half ends', function () {
    const two = after(short([1, 2, E, 4]), ...OUT, ...OUT)
    expect(say(two, close).text).match(
      /^An empty spot in the order is an automatic out\. That's three outs\. Middle of the 1st/
    )
  })

  it('says who starts the inning on second, then the empty spot after him', function () {
    const state = short([1, 2, 3, E], { extraInningRunner: { fromInning: 1 } })
    state.liveData.boxscore.teams.away.battingIndex = 3
    expect(say(after(state, endHalf), endHalf).text).match(
      /End of the 1st.* starts the inning on second\. An empty spot in the order is an automatic out\. One out\.$/
    )
  })
})

describe('a dictated hit whose words name no flight', function () {
  it('is told plainly, never as a grounder or a liner', function () {
    const text = say(
      game(),
      {
        type: 'ballInPlay',
        contact: 'swing',
        direction: 'left_center',
        location: { x: -20, z: -70 }
      },
      { type: 'result', eventType: 'single' }
    ).text
    expect(text).not.match(/grounds|lines/)
    expect(text).match(/single/)
    // A catch with no flight is a fly out.
    expect(
      say(
        game(),
        {
          type: 'ballInPlay',
          contact: 'swing',
          fielder: F.CF,
          direction: 'center'
        },
        { type: 'result', eventType: 'field_out', outBy: 'catch' }
      ).text
    ).match(/flies out/)
    // An out with no flight is still a ground out.
    expect(
      say(
        game(),
        { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
        { type: 'result', eventType: 'field_out', outBy: 'throw' },
        {
          type: 'runnerMovement',
          runner: 1,
          to: '1B',
          out: true,
          fielders: [F.SS, F['1B']]
        }
      ).text
    ).match(/grounds out/)
  })
})

describe('runners who score together', function () {
  this.timeout(20000)

  it('names them in one sentence, in the order they crossed the plate', function () {
    expect(scorersSentence(['Player 1'])).equals('Player 1 scores!')
    expect(scorersSentence(['Player 1', 'Player 2'])).equals(
      'Player 1 and Player 2 score!'
    )
    expect(scorersSentence(['Player 1', 'Player 2', 'Player 3'])).equals(
      'Player 1, Player 2 and Player 3 all score!'
    )
    expect(scorersSentence(['Player 1', null])).equals(
      'Player 1 and a runner score!'
    )
    expect(scorersSentence([null])).equals('A runner scores!')
    expect(scorersSentence([])).equals('')
    expect(scorersSentence([null, 'Player 2'])).equals(
      'A runner and Player 2 score!'
    )
  })

  it('calls a grand slam with its three runners together, and not the batter', async function () {
    const stored = await rallyGame()
    const timeline = replayTimelineOf(stored, replayContext())
    const narrations = narrateTimeline(timeline)
    const texts = timeline.steps.map(
      step => narrations.get(step.key)?.text ?? ''
    )
    const slam = texts.find(text => text.includes('grand slam'))
    expect(slam).match(/A grand slam! \w+ \w, \w+ \w and \w+ \w all score! /)
    expect(slam).not.match(/scores!/)
    for (const text of texts) expect(text.split('score').length).lessThan(3)
  })
})

describe('replay narration of a whole game', function () {
  this.timeout(20000)

  async function narrations(): Promise<Map<string, Narration>> {
    return narrateTimeline(replayTimelineOf(await finalGame(), replayContext()))
  }

  it('calls every pitch with the count, and names each batter on their first pitch', async function () {
    const said = await narrations()
    expect(said.get('0-0')).deep.equals({
      text: 'Juan S steps in. Ball one, one and oh.',
      emphasis: 'calm'
    })
    expect(said.get('0-2')?.text).equals('Called strike one, two and one.')
    expect(said.get('0-4')?.text).equals('Ball four, Juan S walks.')
    expect(said.get('1-3')?.text).equals(
      'Strike three called! Aaron J is out looking.'
    )
    expect(said.get('5-3')?.text).equals(
      'Foul tip, strike three! Freddie F strikes out.'
    )
    expect(said.get('11-4')?.text).equals(
      'Swing and a miss, strike three! Giancarlo S strikes out.'
    )
  })

  it('tells each ball in play, its runners, the score and the end of each half', async function () {
    const said = await narrations()
    expect(said.get('2-1')?.text).equals(
      'Anthony R steps in. Ball one, one and oh. Juan S steals second!'
    )
    expect(said.get('2-3')).deep.equals({
      text: 'Anthony R lines a single to left field. Juan S scores! Harbor Hawks lead one to nothing.',
      emphasis: 'excited'
    })
    expect(said.get('3-2')?.text).equals(
      "Gleyber T grounds into a double play, short to second to first! That's three outs. Middle of the 1st: Harbor Hawks one, Valley Pines nothing."
    )
    expect(said.get('4-2')).deep.equals({
      text: 'Mookie B hits it deep to left-center, that ball is gone! A solo home run. That ties it at one.',
      emphasis: 'excited'
    })
    expect(said.get('6-1')?.text).equals('Shohei O flies out to center.')
    expect(said.get('7-1')?.text).equals(
      'Now pitching for the Harbor Hawks, Luis G.'
    )
    expect(said.get('8-1')?.text).equals(
      'Anthony V reaches on an error by the shortstop.'
    )
    expect(said.get('9-1')?.text).equals(
      'Luis G steps in. Ball one, one and oh. Wild pitch, Anthony V moves up to second.'
    )
    expect(said.get('10-1')?.text).equals(
      'Jose T lifts a sacrifice fly to center. Anthony V scores! Harbor Hawks lead two to one.'
    )
    expect(said.get('11-1')?.text).equals(
      'Giancarlo S pinch-hits for Harrison B.'
    )
    expect(said.get('13-1')?.text).equals('Giancarlo S moves to center field.')
    expect(said.get('14-1')?.text).equals(
      'Teoscar H drives it to right-center and races around the bases, an inside-the-park home run! Max M scores! Valley Pines lead three to two.'
    )
    expect(said.get('19-1')?.text).equals('Aaron J pops out to second.')
    // The last out is called with excitement and no half's summary; the end
    // of the game has the final word.
    expect(said.get('20-3')).deep.equals({
      text: 'Swing and a miss, strike three! Anthony R strikes out.',
      emphasis: 'excited'
    })
    expect(said.get('9999-1')).deep.equals({
      text: "That's the ballgame! Valley Pines win, three to two.",
      emphasis: 'excited'
    })
  })

  it('walks a long game without copying the plays already finished, and leaves each state as it was', async function () {
    const timeline = replayTimelineOf(await finalGame(), replayContext())
    const steps = [...stepsWithStates(timeline)]
    const last = steps.at(-1)!
    expect(last.after.liveData.plays.allPlays.length).greaterThan(10)
    // Later states hold the first finished play as the same object, copied
    // again only now and then: a game of 200 steps does not copy every
    // finished play at every step.
    const holding = steps
      .map(({ after }) => after.liveData.plays.allPlays[0])
      .filter(play => play != null)
    expect(holding.length).greaterThan(steps.length / 2)
    expect(new Set(holding).size).lessThan(holding.length / 4)
    // Each step's `before` is the game as the previous step left it.
    const snapshot = JSON.stringify(steps[5].after)
    expect(JSON.stringify(steps[6].before)).equals(snapshot)
    expect(JSON.stringify(steps[5].after)).equals(snapshot)
  })

  it('narrates a longer copy of a game on from where the last one ended, keeping every sentence before', async function () {
    const actions = replayActions()
    const context = replayContext()
    const full = replayTimelineOf(await finalGame(), context)
    const whole = narrateTimeline(full)
    for (const count of [12, 40, actions.length - 1]) {
      const shorter = replayTimelineOf(
        await scored(actions.slice(0, count)),
        context
      )
      const earlier = narrateTimeline(shorter)
      const longer = narrateTimeline(full, {
        timeline: shorter,
        narrations: earlier
      })
      expect([...longer], String(count)).deep.equals([...whole])
      // Only the last two steps it had are narrated again, however long the
      // game: every sentence before them is the one already written.
      const kept = shorter.steps.slice(0, -2)
      expect(kept.length).greaterThan(0)
      for (const { key } of kept)
        expect(longer.get(key), key).equals(earlier.get(key))
    }
    // A copy that is not the same game so far is narrated afresh.
    const other = replayTimelineOf(await scored(actions.slice(0, 30)), context)
    const fresh = narrateTimeline(other, {
      timeline: full,
      narrations: whole
    })
    expect([...fresh]).deep.equals([...narrateTimeline(other)])
    expect(fresh.get(other.steps[0].key)).not.equals(
      whole.get(other.steps[0].key)
    )
  })

  it('names players only by first name and last initial, two alike the same', async function () {
    const texts = [...(await narrations()).values()].map(said => said.text)
    for (const player of [...AWAY_PLAYERS, ...HOME_PLAYERS])
      for (const text of texts)
        expect(text, player.last).not.match(new RegExp(`\\b${player.last}\\b`))
    expect(texts.join(' '))
      .includes('Luis G')
      .and.not.match(/\bLuis G[a-z]/)
    for (const text of texts) expect(text.length).lessThanOrEqual(MAX_NARRATION)
  })

  it('narrates the card from the public labels for a reader who reads a player in full, as the announcer does', async function () {
    // The game as the public reads it, and as a reader who may read Mookie
    // Betts in full reads it: the announcer's audio is the public one.
    const shared = JSON.parse(
      JSON.stringify(await finalGame()).replaceAll('Mookie Betts', 'Mookie B')
    ) as StoredGame
    const read = withReaderNames(shared, { 9201: 'Mookie Betts' })
    const readTimeline = replayTimelineOf(read, replayContext())
    expect(namesOf(readTimeline.end).get(9201)).equals('Mookie Betts')
    const card = narrateTimeline(readTimeline)
    const audio = narrateTimeline(replayTimelineOf(shared, replayContext()))
    expect([...card.keys()]).deep.equals([...audio.keys()])
    for (const [key, said] of audio)
      expect(card.get(key)?.text, key).equals(said.text)
    const texts = [...card.values()].map(said => said.text).join(' ')
    expect(texts).includes('Mookie B').and.not.includes('Betts')
  })

  it('narrates a grown step whole, and a ball in play saved before its result as in play', async function () {
    const actions = replayActions()
    const hit = actions.findIndex(action => action.type === 'ballInPlay')
    const early = narrateTimeline(
      replayTimelineOf(await scored(actions.slice(0, hit + 1)), replayContext())
    )
    expect([...early.values()].at(-1)?.text).equals(
      'Anthony R puts it in play to left field.'
    )
    const grown = narrateTimeline(
      replayTimelineOf(await scored(actions.slice(0, hit + 4)), replayContext())
    )
    expect([...grown.values()].at(-1)?.text).equals(
      'Anthony R lines a single to left field. Juan S scores! Harbor Hawks lead one to nothing.'
    )
  })
})

describe('replay narration of single plays', function () {
  it('calls balls, strikes, fouls and the count', function () {
    expect(say(game(), ball).text).equals(
      'Player 1 steps in. Ball one, one and oh.'
    )
    const two = after(game(), strike, strike)
    expect(say(two, { type: 'pitch', call: 'F' }).text).equals(
      'Fouled off, still oh and two.'
    )
    expect(say(after(game(), ball), { type: 'pitch', call: 'S' }).text).equals(
      'Swing and a miss, one and one.'
    )
    expect(say(after(game(), ball), { type: 'pitch', call: 'T' }).text).equals(
      'Foul tip, one and one.'
    )
    expect(say(after(game(), ball), { type: 'pitch', call: 'L' }).text).equals(
      'Bunted foul, one and one.'
    )
  })

  it('calls ball four a walk before the scorer closes it, as a live view first gets it', function () {
    const three = after(game(), ball, ball, ball)
    expect(say(three, ball).text).equals('Ball four, Player 1 walks.')
    // Closed in the same step, as a finished game has it.
    expect(say(three, ball, close).text).equals('Ball four, Player 1 walks.')
  })

  it('says who is hit by a pitch and who is walked on purpose', function () {
    expect(
      say(game(), { type: 'result', eventType: 'hit_by_pitch' }, close).text
    ).equals('Player 1 is hit by a pitch.')
    expect(
      say(game(), { type: 'result', eventType: 'intent_walk' }, close).text
    ).equals('Player 1 is walked intentionally.')
  })

  it('tells hits by how they were struck, and where', function () {
    expect(
      say(game(), inPlay(F.LF, -5, { x: -40, z: -60 }), {
        type: 'result',
        eventType: 'double'
      }).text
    ).equals('Player 1 grounds a double to left field.')
    expect(
      say(game(), inPlay(F.CF, 30, { x: 0, z: -100 }), {
        type: 'result',
        eventType: 'triple'
      }).text
    ).equals('Player 1 lines a triple to center field.')
    expect(
      say(game(), inPlay(F.CF, 40, { x: 2, z: -100 }), {
        type: 'result',
        eventType: 'single'
      }).text
    ).equals('Player 1 singles to center field.')
  })

  it('tells outs by their flight, and a fielder’s choice', function () {
    expect(
      say(game(), inPlay(F.SS, 55, { x: -10, z: -35 }), {
        type: 'result',
        eventType: 'field_out',
        outBy: 'catch'
      }).text
    ).equals('Player 1 pops out to short.')
    expect(
      say(game(), inPlay(F.CF, 20, { x: 0, z: -80 }), {
        type: 'result',
        eventType: 'field_out',
        outBy: 'catch'
      }).text
    ).equals('Player 1 lines out to center.')
    const onFirst = single(game())
    expect(
      say(
        onFirst,
        inPlay(F.SS, -5, { x: -10, z: -30 }),
        { type: 'result', eventType: 'fielders_choice' },
        {
          type: 'runnerMovement',
          runner: 1,
          to: '2B',
          out: true,
          fielders: [F.SS, F['2B']]
        }
      ).text
    ).equals("Player 2 reaches on a fielder's choice to short.")
  })

  it('says a grand slam, and a line drive doubled off', function () {
    let loaded = game()
    for (let i = 0; i < 3; i++) loaded = walk(loaded)
    const slam = say(
      loaded,
      { ...inPlay(F.LF, 30, { x: -40, z: -130 }), homeRunKind: 'out-of-park' },
      { type: 'result', eventType: 'home_run' },
      close
    )
    expect(slam.text).match(
      /^Player 4 hits it deep to left-center, that ball is gone! A grand slam! Player 1, Player 2 and Player 3 all score!/
    )
    expect(slam.emphasis).equals('excited')
    const doubled = say(
      single(game()),
      inPlay(F.SS, 12, { x: -10, z: -35 }),
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      {
        type: 'runnerMovement',
        runner: 1,
        to: '1B',
        out: true,
        fielders: [F.SS, F['1B']]
      },
      close
    )
    expect(doubled.text).equals('Player 2 lines into a double play to short!')
  })

  it('tells runner events between pitches', function () {
    const onFirst = single(game())
    expect(
      say(onFirst, {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 1,
        to: '2B',
        fielders: [F.C, F.SS]
      }).text
    ).equals('Player 1 is caught stealing.')
    expect(
      say(onFirst, {
        type: 'baseRunning',
        kind: 'pickoff',
        runner: 1,
        fielders: [F.P, F['1B']]
      }).text
    ).equals('Player 1 is picked off.')
    expect(
      say(onFirst, {
        type: 'baseRunning',
        kind: 'defensive_indifference',
        runner: 1,
        to: '2B'
      }).text
    ).equals('Player 1 takes second on defensive indifference.')
    expect(
      say(after(onFirst, ball), {
        type: 'batteryEvent',
        kind: 'passed_ball',
        advances: [{ runner: 1, to: '2B' }]
      }).text
    ).equals('Passed ball, Player 1 moves up to second.')
    expect(say(onFirst, { type: 'batteryEvent', kind: 'balk' }).text).match(
      /^Balk/
    )
  })

  it('announces lineup changes', function () {
    const onFirst = single(game())
    const bench = after(onFirst, {
      type: 'lineup',
      kind: 'addPlayer',
      side: 'away',
      player: 30,
      name: 'Bench Runner',
      jersey: '30'
    })
    const added = bench.liveData.boxscore.teams.away.players.at(-1)!
    expect(
      say(bench, {
        type: 'lineup',
        kind: 'pinchRunner',
        side: 'away',
        player: added,
        base: '1B'
      }).text
    ).equals('Bench R comes in to run for Player 1.')
    const homeBench = after(game(), {
      type: 'lineup',
      kind: 'addPlayer',
      side: 'home',
      player: 31,
      name: 'Glove Man',
      jersey: '31'
    })
    const glove = homeBench.liveData.boxscore.teams.home.players.at(-1)!
    expect(
      say(homeBench, {
        type: 'lineup',
        kind: 'substitute',
        side: 'home',
        player: glove,
        replaces: F.SS
      }).text
    ).equals('Glove M comes in for Player 5.')
  })

  it('says a tie at the end, and nothing for a lone close', function () {
    const decided = after(game(), ball, ball, ball, ball)
    expect(say(decided, close)).deep.equals({ text: '', emphasis: 'calm' })
    const tied = say(game(), { type: 'gameFlow', kind: 'endGame' })
    expect(tied.text).equals("That's the ballgame, tied at nothing.")
  })
})

describe('replay narration helpers', function () {
  it('says counts and numbers as an announcer does', function () {
    expect(spoken(0, 'oh')).equals('oh')
    expect(spoken(0)).equals('nothing')
    expect(spoken(3)).equals('three')
    expect(spoken(25)).equals('25')
  })

  it('places a ball by its angle from the plate', function () {
    expect(direction({ x: -100, z: -10 })).equals(
      'foul down the left-field line'
    )
    expect(direction({ x: 100, z: -10 })).equals(
      'foul down the right-field line'
    )
    expect(direction({ x: -60, z: -80 })).equals('left field')
    expect(direction({ x: -25, z: -90 })).equals('left-center')
    expect(direction({ x: 0, z: -90 })).equals('center field')
    expect(direction({ x: 25, z: -90 })).equals('right-center')
    expect(direction({ x: 60, z: -80 })).equals('right field')
  })

  it('keeps whole sentences under the limit', function () {
    const long = 'x'.repeat(200)
    expect(fit([`${long}.`, `${long}.`])).equals(`${long}.`)
    expect(fit(['y'.repeat(300)])).length(MAX_NARRATION)
    expect(fit(['', 'One.', 'Two.'])).equals('One. Two.')
  })
})

describe('a stored run after the third out', function () {
  it('is narrated and rewound as the record holds it, and the next half follows', function () {
    // Bases loaded and two out; the record scores the runner from third after
    // the catch, as games scored before the third out was enforced do.
    const start = strikeout(strikeout(walk(walk(walk(game())))))
    const atBat = start.liveData.plays.allPlays.length
    const steps: ReplayStep[] = [
      {
        key: `${atBat}-0`,
        atBatIndex: atBat,
        actionStart: 0,
        kind: 'inPlay',
        actions: [
          {
            type: 'ballInPlay',
            contact: 'swing',
            trajectory: 'popup',
            fielder: F.LF
          },
          { type: 'result', eventType: 'field_out', outBy: 'catch' },
          { type: 'runnerMovement', runner: 1, to: 'home' }
        ]
      },
      {
        key: `${atBat + 1}-0`,
        atBatIndex: atBat + 1,
        actionStart: 0,
        kind: 'pitch',
        actions: [ball]
      }
    ]
    const walked = [
      ...stepsWithStates({ start, steps, end: start, derived: 0 })
    ]
    expect(walked).length(2)
    expect(walked[0].after.liveData.linescore.teams.away.runs).equals(
      start.liveData.linescore.teams.away.runs + 1
    )
    const next = walked[1].after.liveData.linescore
    expect(next.isTopInning).equals(false)
    expect(next.balls).equals(1)
  })
})

describe('narrating a stand-in at an empty position (U48)', function () {
  it('names the position he played, as for anyone there', function () {
    const start = game()
    const setup = setupOf(start)
    setup.sides.home.defense.SS = null
    setup.sides.home.defense['1B'] = null
    const shortHanded = after(start, { type: 'lineup', kind: 'roster', setup })
    expect(
      say(
        shortHanded,
        {
          type: 'ballInPlay',
          contact: 'swing',
          fielder: 'SS',
          launchAngle: 55,
          location: { x: -10, z: -35 }
        },
        { type: 'result', eventType: 'field_out', outBy: 'catch' }
      ).text
    ).equals('Player 1 pops out to short.')
    const grounder = say(
      shortHanded,
      {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: 'SS',
        launchAngle: -10,
        location: { x: -10, z: -35 }
      },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      {
        type: 'runnerMovement',
        runner: 1,
        to: '1B',
        out: true,
        fielders: ['SS', '1B']
      }
    ).text
    expect(grounder).equals('Player 1 grounds out to short.')
  })
})

describe('narrating after an override that leaves out the bases', function () {
  it('tells the plays after it from the runners it kept, or from the bases it cleared', function () {
    const twoOn = walk(walk(strikeout(game())))
    const override: ScoringAction = {
      type: 'gameFlow',
      kind: 'override',
      outs: 2
    }
    const homer: ScoringAction[] = [
      inPlay(F.CF, 30, { x: 0, z: -130 }),
      { type: 'result', eventType: 'home_run' }
    ]
    const both = scorersSentence(['Player 2', 'Player 3'])
    const kept = after(twoOn, { ...override, keepBases: true })
    expect(kept.liveData.linescore.outs).equals(2)
    expect(say(kept, ...homer).text).includes(both)
    expect(say(after(twoOn, override), ...homer).text).not.includes(both)
  })
})

/** The kit's nine a side under `rules`, as the scoring library tests build it. */
function gameUnder(rules: GameRulesForGame): GameState {
  const side = (
    start: number
  ): Array<{
    userId: string
    gumboId: number
    shortName: string
    jersey: string
  }> =>
    Array.from({ length: 9 }, (_, i) => ({
      userId: userIdOfGumbo(start + i),
      gumboId: start + i,
      shortName: `Player ${i + 1}`,
      jersey: String(i + 1)
    }))
  const setup = newSetup(
    TEAMS,
    { away: side(1), home: side(10) },
    false,
    rules.rules
  )
  return freshGame('g1', TEAMS, setup, undefined, rules)
}

/** A preset's rules on both sides, with `change` over its switches. */
function rulesFor(
  presetId: PresetId,
  change: Partial<GameRules> = {}
): GameRulesForGame {
  const chain = { presetId, rules: { ...PRESETS[presetId].rules, ...change } }
  return rulesForGame({ homeRules: chain, awayRules: chain })
}

describe('narration under a game’s rules', function () {
  const IPRIDE_C = rulesFor('ipride.C')
  const pitch = (call: 'B' | 'C' | 'S' | 'F' | 'U'): ScoringAction => ({
    type: 'pitch',
    call
  })
  const overFence: ScoringAction[] = [
    { type: 'ballInPlay', contact: 'swing', homeRunKind: 'out-of-park' },
    { type: 'result', eventType: 'home_run' }
  ]

  it('under iPride C, an illegal pitch: “Illegal pitch.”', function () {
    const onFirst = after(gameUnder(IPRIDE_C), ball, ball, ball, close)
    expect(
      say(onFirst, { type: 'batteryEvent', kind: 'illegal_pitch' }).text
    ).equals('Illegal pitch.')
  })

  it('under iPride C, a foul after the courtesy foul: “Foul ball, he’s out.”', function () {
    // iPride starts 1-1: one strike more is two.
    const two = after(gameUnder(IPRIDE_C), strike)
    expect(say(two, pitch('F')).text).equals('Fouled off, still one and two.')
    const used = after(two, pitch('F'))
    expect(say(used, pitch('F')).text).equals("Foul ball, he's out.")
    // Closed in the same step, as a finished game has it.
    expect(say(used, pitch('F'), close).text).equals("Foul ball, he's out.")
  })

  it('under iPride C, a two-strike own ball: “Hit by his own ball, he’s out.”', function () {
    const start = gameUnder(IPRIDE_C)
    expect(say(after(start, ball), pitch('U')).text).equals(
      'Hit by his own ball, two and two.'
    )
    expect(say(after(start, strike), pitch('U')).text).equals(
      "Hit by his own ball, he's out."
    )
  })

  it('under iPride C, a bunt: “Illegal bunt, he’s out.”', function () {
    const said = say(
      gameUnder(IPRIDE_C),
      {
        type: 'ballInPlay',
        contact: 'bunt',
        fielder: 15,
        trajectory: 'ground_ball'
      },
      { type: 'result', eventType: 'single' }
    )
    expect(said.text).equals("Illegal bunt, he's out.")
  })

  it('under iPride C with two strikes for an out, a strikeout: “Strike two called! Player 1 is out looking.”', function () {
    const two = gameUnder(rulesFor('ipride.C', { strikesForOut: 2 }))
    expect(say(after(two, ball), pitch('C')).text).equals(
      'Strike two called! Player 1 is out looking.'
    )
    expect(say(after(two, ball), pitch('S')).text).equals(
      'Swing and a miss, strike two! Player 1 strikes out.'
    )
  })

  it('under iPride C, a home run over the limit: “Over the limit — Player 2 is out.” and “Over the home-run limit, inning over.”', function () {
    // Player 1 uses the one home run, Player 2 is over the limit.
    const used = after(gameUnder(IPRIDE_C), ...overFence, close)
    const said = say(used, ...overFence)
    expect(said.text).equals('Over the limit — Player 2 is out.')
    expect(said.emphasis).equals('calm')
    const over = after(used, ...overFence)
    expect(say(over, close).text).match(
      /^Over the home-run limit, inning over\. Middle of the 1st: /
    )
  })

  it('under iPride C with a 5-run limit, the fifth run: “Run limit reached.”', function () {
    const limited = rulesFor('ipride.C', {
      homeRunLimit: null,
      runsPerHalfInning: { runs: 5, innings: 'all', exemptLastAndExtra: false }
    })
    let state = gameUnder(limited)
    for (let i = 0; i < 4; i++) state = after(state, ...overFence, close)
    const said = say(state, ...overFence, close)
    expect(said.text).match(/Run limit reached\. Middle of the 1st: /)
    expect(said.text).not.include("That's three outs.")
  })
})
