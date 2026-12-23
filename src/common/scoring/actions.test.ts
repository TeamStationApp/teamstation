import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rulesForGame } from '../gameRules/forGame'
import { type PresetId, PRESETS } from '../gameRules/presets'
import { GUMBO_EVENT_TYPES } from '../gumboEventTypes'
import {
  ACTION_TYPES,
  actionFromTagSlots,
  BASE_RUNNING_KINDS,
  baseDestination,
  BASES,
  BATTERY_KINDS,
  cleanAction,
  CONTACTS,
  destinationBase,
  DESTINATIONS,
  dictatedAction,
  ERROR_KINDS,
  FOLD_VERSION,
  GAME_FLOW_KINDS,
  GAME_RULES_SINCE,
  HOME_RUN_KINDS,
  type JsonSchema,
  KEEPS_BASES_SINCE,
  keyterms,
  LINEUP_KINDS,
  mapPlayers,
  modelNameOf,
  namesFieldersById,
  OUT_KINDS,
  OVERRIDE_SLOTS_SINCE,
  PITCH_CALLS,
  PRODUCED_EVENT_TYPES,
  promptContext,
  RESULT_TYPES,
  RUNNER_REASONS,
  type ScoringAction,
  shortName,
  SPOKEN_RUNNER_REASONS,
  taggedAction,
  THIRD_OUT_CHOICE_SINCE,
  toolSchema,
  toolsWithoutKeptBases,
  TRAJECTORIES,
  untaggedAction,
  usesGameRules,
  usesKeptBases,
  usesOverrideSlots,
  usesRunnerChain,
  withoutBlankPlayers
} from './actions'
import { storedEventType } from './document'
import { BASEBALL_GAME_RULES, type GameRulesForGame } from './gameRules'
import { PITCH_HEIGHTS, PITCH_SIDES } from './pitchLocation'
import { isPitchTypeCode, PITCH_TYPE_NAMES, pitchTypeOf } from './pitchType'
import { fieldingIds, taggedIds, tagOf } from './playerTags'
import {
  asGameSetup,
  asGameState,
  copyState,
  type GameState,
  type Position,
  POSITIONS,
  setupOf
} from './state'
import { DICTATION_TERMS } from './vocabulary'

/** Nine a side, the home team in the field, a runner on second. */
export function sampleGame(): GameState {
  const players: GameState['gameData']['players'] = {}
  const side = (
    offset: number,
    teamId: string
  ): GameState['liveData']['boxscore']['teams']['away'] => {
    const ids = Array.from({ length: 9 }, (_, i) => offset + i)
    for (const id of ids)
      players[id] = {
        id,

        teamId,
        fullName: `Player ${id}`,
        jersey: String(id),
        bats: 'right',
        throws: 'right',
        positions: [],
        local: false
      }
    return {
      players: ids,
      battingOrder: ids,
      battingIndex: 0,
      defense: Object.fromEntries(
        POSITIONS.map((position, index) => [position, ids[index]])
      ),
      pitchCounts: {}
    }
  }
  const away = side(1, 'team-away')
  const home = side(10, 'team-home')
  const ref = (id: number): { id: number; fullName: string } => ({
    id,
    fullName: `Player ${id}`
  })
  return {
    gamePk: 'g1',
    gameData: {
      teams: {
        away: { id: 'team-away', name: 'Visitors' },
        home: { id: 'team-home', name: 'Hosts' }
      },
      players,
      rules: BASEBALL_GAME_RULES
    },
    liveData: {
      linescore: {
        currentInning: 3,
        currentInningOrdinal: '3rd',
        inningState: 'Top',
        isTopInning: true,
        balls: 1,
        strikes: 2,
        outs: 1,
        teams: {
          away: { runs: 2, hits: 3, errors: 0 },
          home: { runs: 1, hits: 2, errors: 1 }
        },
        offense: { batter: ref(4), first: null, second: ref(3), third: null },
        defense: Object.fromEntries(
          POSITIONS.map((position, index) => [position, ref(10 + index)])
        )
      },
      boxscore: { teams: { away, home } },
      plays: { allPlays: [], currentPlay: null }
    },
    pending: null,
    homeQueue: [],
    recentPitch: null,
    awaitingBatter: null,
    final: false,
    meta: {
      sequence: 0,
      tagOrder: Array.from({ length: 18 }, (_, i) => i + 1)
    }
  }
}

const examples: ScoringAction[] = [
  { type: 'pitch', call: 'B', zone: 12 },
  {
    type: 'ballInPlay',
    contact: 'bunt',
    trajectory: 'ground_ball',
    launchAngle: -10,
    launchAngleDragged: true,
    location: { x: 1, z: -20 },
    fielder: 11,
    landingHeight: 0,
    homeRunKind: 'in-park'
  },
  {
    type: 'result',
    eventType: 'manual_placement',
    base: '2B',
    outBy: 'throw',
    foulCaught: false
  },
  {
    type: 'fieldingPlay',
    fielders: [14, 13],
    error: 13,
    errorKind: 'throwing',
    locations: [{ x: 0, z: 0 }]
  },
  {
    type: 'runnerMovement',
    runner: 3,
    to: 'home',
    out: true,
    reason: 'Out at home',
    fielders: [17, 11],
    locations: [{ x: 1, z: 2 }],
    runnerLocation: { x: 0, z: 1 }
  },
  { type: 'baseRunning', kind: 'steal', runner: 3, to: '3B', fielders: [] },
  {
    type: 'batteryEvent',
    kind: 'wild_pitch',
    advances: [{ runner: 3, to: '3B' }]
  },
  {
    type: 'lineup',
    kind: 'substitute',
    side: 'home',
    position: 'SS',
    player: 18,
    replaces: 14,
    name: 'New Kid',
    jersey: '99',
    batSide: 'L',
    order: [1, 2],
    nextBatter: 2
  },
  {
    type: 'gameFlow',
    kind: 'override',
    runner: 3,
    base: '1B',
    inning: 4,
    top: false,
    awayScore: 1,
    homeScore: 2,
    balls: 0,
    strikes: 0,
    outs: 2,
    batter: 12,
    pitcher: 5,
    bases: [null, 13, null]
  }
]

/** One preset's rules for the home side and another's for the away side. */
function rulesOf(home: PresetId, away: PresetId = home): GameRulesForGame {
  return rulesForGame({
    homeRules: { presetId: home, rules: PRESETS[home].rules },
    awayRules: { presetId: away, rules: PRESETS[away].rules }
  })
}

describe('scoring actions', function () {
  it('files the batter on a third-out fielder’s choice from fold 7, and keeps the runners on an override without bases from fold 8', () => {
    expect(THIRD_OUT_CHOICE_SINCE).equals(7)
    expect(KEEPS_BASES_SINCE).equals(8)
    expect(THIRD_OUT_CHOICE_SINCE).lessThan(KEEPS_BASES_SINCE)
    expect(KEEPS_BASES_SINCE).lessThan(GAME_RULES_SINCE)
    expect(OVERRIDE_SLOTS_SINCE).lessThan(THIRD_OUT_CHOICE_SINCE)
  })
  it('identifies stored override-slot semantics without assuming a cleaned action', () => {
    for (const action of [
      null,
      undefined,
      5,
      'override',
      {},
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'override', pitcher: 10 },
      { type: 'lineup', kind: 'roster', setup: {} }
    ])
      expect(usesOverrideSlots(action)).equals(false)
    for (const action of [
      { type: 'gameFlow', kind: 'override' },
      { type: 'gameFlow', kind: 'override', clearPitcher: true, pitcher: 10 },
      { type: 'gameFlow', kind: 'override', batterIndex: 0, pitcher: 10 },
      { type: 'lineup', kind: 'roster', setup: {}, replaces: 1 }
    ])
      expect(usesOverrideSlots(action)).equals(true)
  })
  it('marks a dictated override that leaves out the bases, and only that one', () => {
    const marked = {
      type: 'gameFlow',
      kind: 'override',
      outs: 2,
      keepBases: true
    }
    expect(cleanAction(marked)).deep.equals({ action: marked })
    for (const fields of [
      { outs: 2 },
      { outs: 2, bases: null },
      { outs: 2, keepBases: false }
    ])
      expect(
        dictatedAction('gameFlow', { kind: 'override', ...fields }),
        JSON.stringify(fields)
      ).deep.equals({ action: marked })
    for (const bases of [[], [null, null, null], [null, 13, null]])
      expect(
        dictatedAction('gameFlow', { kind: 'override', bases })
      ).deep.equals({ action: { type: 'gameFlow', kind: 'override', bases } })
    expect(dictatedAction('gameFlow', { kind: 'closePlay' })).deep.equals({
      action: { type: 'gameFlow', kind: 'closePlay' }
    })
  })
  it('identifies a stored override that keeps the runners without assuming a cleaned action', () => {
    const marked = { type: 'gameFlow', kind: 'override', keepBases: true }
    for (const action of [
      null,
      undefined,
      5,
      'override',
      {},
      { type: 'gameFlow', kind: 'override', outs: 2 },
      { ...marked, bases: [] },
      { ...marked, bases: [null, 13, null] },
      { ...marked, keepBases: false },
      { ...marked, kind: 'endHalf' },
      { ...marked, type: 'pitch' }
    ])
      expect(usesKeptBases(action), JSON.stringify(action)).equals(false)
    expect(usesKeptBases(marked)).equals(true)
    expect(usesKeptBases({ ...marked, bases: null })).equals(true)
  })

  it('tells the actions only fold 9 reads, stored or cleaned', function () {
    for (const action of [
      { type: 'pitch', call: 'U' },
      { type: 'result', eventType: 'hit_by_pitch', inZone: true },
      { type: 'result', eventType: 'hit_by_pitch', inZone: false },
      { type: 'batteryEvent', kind: 'illegal_pitch' },
      {
        type: 'runnerMovement',
        runner: 1,
        to: '1B',
        out: true,
        reason: 'Left Base Early'
      }
    ])
      expect(usesGameRules(action), JSON.stringify(action)).equals(true)
    for (const action of [...examples, null, undefined, 'pitch', 6])
      expect(usesGameRules(action), JSON.stringify(action)).equals(false)
    expect(usesGameRules({ type: 'result', eventType: 'hit_by_pitch' })).equals(
      false
    )
    expect(FOLD_VERSION).equals(9)
    expect(GAME_RULES_SINCE).equals(9)
  })

  it('keeps a hit batter’s strike zone', function () {
    const hit = {
      type: 'result',
      eventType: 'hit_by_pitch',
      inZone: true
    } as const
    expect(cleanAction(copyState(hit))).deep.equals({ action: hit })
    expect(
      cleanAction({ type: 'batteryEvent', kind: 'illegal_pitch' })
    ).deep.equals({ action: { type: 'batteryEvent', kind: 'illegal_pitch' } })
  })

  it('round-trips one example of every action through its cleaner', function () {
    expect(examples.map(action => action.type)).deep.equals([...ACTION_TYPES])
    for (const action of examples)
      expect(cleanAction(copyState(action))).deep.equals({ action })
    // An Out at First is a result of its own.
    const outAtFirst = {
      type: 'result',
      eventType: 'field_out',
      outBy: 'first',
      advance: 'ground'
    } as const
    expect(cleanAction(copyState(outAtFirst))).deep.equals({
      action: outAtFirst
    })
    // A batter hit by his own ball is a call the cleaner keeps in any game.
    expect(cleanAction({ type: 'pitch', call: 'U' })).deep.equals({
      action: { type: 'pitch', call: 'U' }
    })
  })

  it('carries a whole setup on a roster change', function () {
    const setup = setupOf(sampleGame())
    const result = cleanAction({ type: 'lineup', kind: 'roster', setup })
    expect(result).deep.equals({
      action: { type: 'lineup', kind: 'roster', setup }
    })
    expect(
      cleanAction({ type: 'lineup', kind: 'roster', setup, shown: true })
    ).deep.equals({
      action: { type: 'lineup', kind: 'roster', setup, shown: true }
    })
  })

  it('answers an unknown or malformed action with a problem, never a throw', function () {
    expect(cleanAction({ type: 'dance' })).deep.equals({
      problem: { code: 'unknownAction', message: 'Unknown action "dance"' }
    })
    expect(cleanAction(null)).deep.equals({
      problem: { code: 'unknownAction', message: 'Unknown action null' }
    })
    const bad = cleanAction({ type: 'pitch', call: 'Z' })
    expect(bad).to.have.property('problem')
    expect((bad as { problem: { code: string } }).problem.code).equals(
      'malformed'
    )
    const thrown = cleanAction({ type: 'runnerMovement', runner: -1, to: '1B' })
    expect((thrown as { problem: { code: string } }).problem.code).equals(
      'malformed'
    )
  })

  it('takes a dictated action from its tool call, never as a dragged angle', function () {
    expect(
      dictatedAction('ballInPlay', {
        contact: 'swing',
        launchAngle: 30,
        launchAngleDragged: true,
        fielder: 18
      })
    ).deep.equals({
      action: {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: 30,
        fielder: 18
      }
    })
    // The tool's name is the type, whatever the input says.
    expect(
      dictatedAction('pitch', { type: 'ballInPlay', call: 'B' })
    ).deep.equals({ action: { type: 'pitch', call: 'B' } })
    expect(dictatedAction('gameFlow', { kind: 'endHalf' })).deep.equals({
      action: { type: 'gameFlow', kind: 'endHalf', keepAtBat: true }
    })
    expect(dictatedAction('result', 'single')).to.have.nested.property(
      'problem.code',
      'malformed'
    )
    expect(dictatedAction('swing', {})).to.have.nested.property(
      'problem.code',
      'unknownAction'
    )
  })

  it('offers exactly one tool per action, with every enum from its list', function () {
    const tools = toolSchema(BASEBALL_GAME_RULES)
    expect(tools.map(tool => tool.name)).deep.equals([...ACTION_TYPES])
    const props = (
      name: string
    ): Record<string, { enum?: readonly unknown[] }> =>
      tools.find(tool => tool.name === name)?.input_schema.properties ?? {}
    // Baseball's calls: a batter hit by his own ball is softball's.
    expect(props('pitch').call.enum).deep.equals(
      PITCH_CALLS.filter(call => call !== 'U')
    )
    expect(props('pitch').call.enum).deep.equals(['B', 'C', 'S', 'F', 'T', 'L'])
    expect(props('ballInPlay').contact.enum).deep.equals(CONTACTS)
    expect(props('ballInPlay').trajectory.enum).deep.equals(TRAJECTORIES)
    expect(props('ballInPlay').homeRunKind.enum).deep.equals(HOME_RUN_KINDS)
    // A dictated angle is an estimate: only the screen says the scorer dragged.
    expect(props('ballInPlay')).have.property('launchAngle')
    expect(props('ballInPlay')).not.have.property('launchAngleDragged')
    expect(props('result').eventType.enum).deep.equals(RESULT_TYPES)
    // Out at First is the scorer's own: dictation says a throw.
    expect(props('result').outBy.enum).deep.equals(
      OUT_KINDS.filter(kind => kind !== 'first')
    )
    expect(OUT_KINDS).includes('first')
    expect(props('result').base.enum).deep.equals(BASES)
    expect(props('fieldingPlay').errorKind.enum).deep.equals(ERROR_KINDS)
    const fielding = toolSchema(BASEBALL_GAME_RULES).find(
      tool => tool.name === 'fieldingPlay'
    )!
    expect(fielding.input_schema.required).deep.equals(['fielders', 'error'])
    expect(fielding.description).match(/only after a result of field_error/)
    const movement = toolSchema(BASEBALL_GAME_RULES).find(
      tool => tool.name === 'runnerMovement'
    )!
    expect(movement.description).match(
      /A hit already moves the batter and every runner/
    )
    expect(props('runnerMovement').to.enum).deep.equals(DESTINATIONS)
    expect(props('runnerMovement').reason.enum).deep.equals(
      SPOKEN_RUNNER_REASONS
    )
    expect(props('runnerMovement').reason.enum).deep.equals(
      RUNNER_REASONS.filter(
        reason =>
          ![
            'Ground Out',
            'Out at First',
            'Tag Out',
            'Left Base Early',
            'Look-Back Violation',
            'Pitch Out of Play',
            'Passed Commitment Line'
          ].includes(reason)
      )
    )
    expect(props('baseRunning').kind.enum).deep.equals(BASE_RUNNING_KINDS)
    // Baseball's kinds: an illegal pitch is softball's.
    expect(props('batteryEvent').kind.enum).deep.equals(
      BATTERY_KINDS.filter(kind => kind !== 'illegal_pitch')
    )
    expect(props('batteryEvent').kind.enum).deep.equals([
      'wild_pitch',
      'passed_ball',
      'balk'
    ])
    // A spot is left empty from the roster, never by voice.
    expect(props('lineup').kind.enum).deep.equals(
      LINEUP_KINDS.filter(kind => kind !== 'vacate')
    )
    expect(props('lineup').position.enum).deep.equals(POSITIONS)
    // The lineup tool offers the positions the game fields.
    const tenFielders = toolSchema({
      ...BASEBALL_GAME_RULES,
      rules: { ...BASEBALL_GAME_RULES.rules, fielders: 10 }
    }).find(tool => tool.name === 'lineup')!
    expect(tenFielders.input_schema.properties!.position.enum).deep.equals([
      ...POSITIONS,
      'SF'
    ])
    expect(props('lineup').base.enum).deep.equals(BASES)
    // Playing on past the run-ahead rule is asked on the screen, never spoken.
    expect(props('gameFlow').kind.enum).deep.equals(
      GAME_FLOW_KINDS.filter(kind => kind !== 'dismissRunAhead')
    )
    // A player is his tag, never a number: not the jersey said, which is
    // how the roster tools beside these take him, and not a base.
    expect(props('ballInPlay').fielder).deep.equals({
      type: 'string',
      description:
        "The fielder who first handled the ball: the player's tag from GAME, like KT4; never a jersey or base number"
    })
    const player = { type: 'string' }
    const players = { type: 'array', items: { type: 'string' } }
    for (const [name, field, shape] of [
      ['ballInPlay', 'fielder', player],
      ['fieldingPlay', 'fielders', players],
      ['fieldingPlay', 'error', player],
      ['runnerMovement', 'runner', player],
      ['runnerMovement', 'fielders', players],
      ['baseRunning', 'runner', player],
      ['baseRunning', 'fielders', players],
      ['lineup', 'order', players],
      ['lineup', 'player', player],
      ['lineup', 'replaces', player],
      ['gameFlow', 'runner', player]
    ] as const) {
      expect(props(name)[field], `${name}.${field}`).deep.include(shape)
      expect(
        (props(name)[field] as { description?: string }).description
      ).match(
        /the player's tag from GAME, like KT4; never a jersey or base number$/
      )
    }
    const battery = tools.find(tool => tool.name === 'batteryEvent')!
    expect(
      battery.input_schema.properties?.advances.items?.properties?.runner
    ).deep.include(player)
    for (const tool of tools) {
      expect(tool.description).not.equals('')
      expect(tool.input_schema.additionalProperties).equals(false)
      for (const required of tool.input_schema.required ?? [])
        expect(tool.input_schema.properties).to.have.property(required)
    }
  })

  it('offers an override the outs and the bases, and says what leaving the bases out means', function () {
    const flow = toolSchema(BASEBALL_GAME_RULES).find(
      tool => tool.name === 'gameFlow'
    )!
    const properties = flow.input_schema.properties!
    expect(Object.keys(properties)).deep.equals([
      'kind',
      'runner',
      'base',
      'outs',
      'bases'
    ])
    expect(flow.input_schema.required).deep.equals(['kind'])
    expect(flow.description).match(
      /An override corrects only the fields it sends; the runners stay unless it sends bases or changes the half inning\.$/
    )
    expect(properties.outs).deep.equals({
      type: 'number',
      enum: [0, 1, 2],
      description: 'For override: the outs there should be'
    })
    expect(properties.bases).deep.equals({
      type: 'array',
      items: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      description:
        'For override, only to change who is on base: the tags of the runners on first, second and third, null for an empty base. Leave it out to keep the runners where they are; [null, null, null] clears them'
    })
  })

  it('offers an app that cannot keep the runners the earlier gameFlow tool, and every other tool as it is', function () {
    const tools = toolSchema(BASEBALL_GAME_RULES)
    const earlier = toolsWithoutKeptBases(tools)
    expect(earlier.map(tool => tool.name)).deep.equals([...ACTION_TYPES])
    for (const [index, tool] of earlier.entries())
      if (tool.name !== 'gameFlow') expect(tool).equals(tools[index])
    expect(earlier.find(tool => tool.name === 'gameFlow')).deep.equals({
      name: 'gameFlow',
      description:
        'Close the play, end the half inning or the game, place a runner, or correct the game state.',
      input_schema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            // Playing on past the run-ahead rule is asked on the screen.
            enum: GAME_FLOW_KINDS.filter(kind => kind !== 'dismissRunAhead'),
            description: 'What to do'
          },
          runner: {
            type: 'string',
            description:
              "For placeRunner: the player's tag from GAME, like KT4; never a jersey or base number"
          },
          base: {
            type: 'string',
            enum: BASES,
            description: 'For placeRunner'
          }
        },
        required: ['kind'],
        additionalProperties: false
      }
    })
    // The tools it was given are left as they were.
    expect(tools).deep.equals(toolSchema(BASEBALL_GAME_RULES))
    expect(toolsWithoutKeptBases([])).deep.equals([])
  })

  it('reads the bases of a dictated override by tag, null for an empty one', function () {
    const override = { type: 'gameFlow', kind: 'override' }
    const game = new Set([3, 13])
    for (const [said, bases] of [
      [
        [null, tagOf(13), null],
        [null, 13, null]
      ],
      [
        [tagOf(3), tagOf(13), null],
        [3, 13, null]
      ],
      [
        [null, null, null],
        [null, null, null]
      ],
      [[], []]
    ])
      expect(untaggedAction({ ...override, bases: said }, game)).deep.equals({
        raw: { ...override, bases }
      })
    const nobody = untaggedAction(
      { ...override, bases: [null, tagOf(4), null] },
      game
    )
    expect(nobody).to.have.nested.property('problem.code', 'unknownPlayer')
  })

  it('offers a batter hit by his own ball only where the rules count it', function () {
    const callOf = (tools: ReturnType<typeof toolSchema>): JsonSchema =>
      tools.find(tool => tool.name === 'pitch')!.input_schema.properties!.call
    const baseball = callOf(toolSchema(BASEBALL_GAME_RULES))
    expect(baseball.enum).not.includes('U')
    expect(baseball.description).equals(
      'B ball, C called strike, S swinging strike, F foul, T foul tip, L foul bunt'
    )
    const ownBall = callOf(
      toolSchema({
        ...BASEBALL_GAME_RULES,
        rules: {
          ...BASEBALL_GAME_RULES.rules,
          ownBallStrikeWithTwoStrikes: true
        }
      })
    )
    expect(ownBall.enum).deep.equals(PITCH_CALLS)
    expect(ownBall.enum).includes('U')
    expect(ownBall.description).match(/, U batter hit by his own batted ball$/)
  })

  it('offers only what a game’s rules allow', function () {
    const tools = toolSchema(rulesOf('ipride.C'))
    const toolOf = (name: string): (typeof tools)[number] | undefined =>
      tools.find(tool => tool.name === name)
    const props = (name: string): Record<string, JsonSchema> =>
      toolOf(name)?.input_schema.properties ?? {}
    expect(props('runnerMovement').reason.enum).deep.equals([
      ...SPOKEN_RUNNER_REASONS.filter(
        reason =>
          ![
            'Steal',
            'Caught Stealing',
            'Defensive Indifference',
            'Picked Off',
            'Safe from Pickoff',
            'Wild Pitch',
            'Passed Ball'
          ].includes(reason) && reason !== 'Other'
      ),
      'Left Base Early',
      'Other'
    ])
    expect(toolOf('baseRunning')).equals(undefined)
    expect(tools.map(tool => tool.name)).deep.equals(
      ACTION_TYPES.filter(type => type !== 'baseRunning')
    )
    const battery = toolOf('batteryEvent')!
    expect(props('batteryEvent').kind.enum).deep.equals(['illegal_pitch'])
    expect(props('batteryEvent')).not.have.property('advances')
    expect(battery.description).equals(
      'An illegal pitch. On an illegal pitch the game adds the ball and moves the runners as the rules say.'
    )
    const result = toolOf('result')!
    expect(props('result').eventType.enum).deep.equals(
      RESULT_TYPES.filter(type => type !== 'strikeout')
    )
    expect(result.description).not.match(/dropped third strike/i)
    expect(result.description).equals(
      'What the plate appearance came to. A strikeout is the pitch that makes strike three, and a walk is the pitch that makes ball four; the game records both from the pitch.'
    )
    expect(Object.keys(props('result'))).deep.equals([
      'eventType',
      'outBy',
      'base',
      'foulCaught',
      'inZone'
    ])
    expect(props('result').inZone.type).equals('boolean')
    expect(props('result').inZone.description).match(/strike zone/)
    expect(props('pitch').call.enum).includes('U')
    // Baseball's result and battery event, offered as they were.
    const baseball = toolSchema(BASEBALL_GAME_RULES)
    const baseballResult = baseball.find(tool => tool.name === 'result')!
    expect(baseballResult.input_schema.properties).not.have.property('inZone')
    expect(baseballResult.description).match(/dropped third strike only/)
    const baseballBattery = baseball.find(tool => tool.name === 'batteryEvent')!
    expect(baseballBattery.description).equals(
      'A wild pitch, a passed ball or a balk, and where each runner went.'
    )
    expect(baseballBattery.input_schema.properties).have.property('advances')

    const noStealing = toolSchema({
      ...BASEBALL_GAME_RULES,
      rules: { ...BASEBALL_GAME_RULES.rules, stealing: false }
    })
    const running = noStealing.find(tool => tool.name === 'baseRunning')!
    expect(running.input_schema.properties!.kind.enum).deep.equals([
      'pickoff',
      'pickoff_safe'
    ])
    // A wild pitch with the illegal pitch: both, and where each runner went.
    const both = toolSchema({
      ...BASEBALL_GAME_RULES,
      rules: { ...BASEBALL_GAME_RULES.rules, infraction: 'illegalPitch' }
    }).find(tool => tool.name === 'batteryEvent')!
    expect(both.input_schema.properties!.kind.enum).deep.equals([
      'wild_pitch',
      'passed_ball',
      'illegal_pitch'
    ])
    expect(both.description).equals(
      'A wild pitch, a passed ball or an illegal pitch, and where each runner went. On an illegal pitch the game adds the ball and moves the runners as the rules say.'
    )
  })

  it('tells a model a game’s rules and the plays they turn off', function () {
    const baseball = promptContext(sampleGame())
    expect(baseball.split('\n')).length(6)
    expect(baseball).not.match(/Rules:|Not in this game/)
    const softball = sampleGame()
    softball.gameData.rules = rulesOf('ipride.C')
    const lines = promptContext(softball).split('\n')
    expect(lines.slice(-2)).deep.equals([
      'Rules: Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders.',
      'Not in this game: Steal, Caught Stealing, Defensive Indifference, Picked Off, Safe from Pickoff, Wild Pitch, Passed Ball, Balk, Dropped Third Strike.'
    ])
    expect(lines.slice(0, 5)).deep.equals(baseball.split('\n').slice(0, 5))
    softball.gameData.rules = rulesOf('ipride.C', 'ipride.A')
    expect(promptContext(softball).split('\n').at(-2)).equals(
      'Rules: Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders. Away team HR limit 5.'
    )
    softball.gameData.rules = rulesOf('ipride.C', 'baseball')
    expect(promptContext(softball).split('\n').at(-2)).equals(
      'Rules: Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders. Away team has no HR limit.'
    )
  })

  it('takes and offers a pitch’s speed, location and zone, thrown or hit', function () {
    const pitchData = {
      speed: 84.5,
      pitchLocation: { height: 'low', side: 'away', inZone: false },
      zone: 14
    } as const
    expect(dictatedAction('pitch', { call: 'B', ...pitchData })).deep.equals({
      action: { type: 'pitch', call: 'B', ...pitchData }
    })
    expect(
      dictatedAction('ballInPlay', { contact: 'swing', ...pitchData })
    ).deep.equals({
      action: { type: 'ballInPlay', contact: 'swing', ...pitchData }
    })
    // A speed or zone out of range is the engine's to drop; a location in
    // other words is no location.
    expect(
      cleanAction({ type: 'pitch', call: 'B', speed: 500, zone: 10 })
    ).to.have.property('action')
    expect(
      cleanAction({
        type: 'pitch',
        call: 'B',
        pitchLocation: { height: 'up', side: 'away', inZone: true }
      })
    ).to.have.nested.property('problem.code', 'malformed')
    const tools = toolSchema(BASEBALL_GAME_RULES)
    for (const name of ['pitch', 'ballInPlay']) {
      const props =
        tools.find(tool => tool.name === name)?.input_schema.properties ?? {}
      expect(props, name).to.include.keys('speed', 'pitchLocation', 'zone')
      expect(props.pitchLocation.properties?.height.enum).deep.equals(
        PITCH_HEIGHTS
      )
      expect(props.pitchLocation.properties?.side.enum).deep.equals(PITCH_SIDES)
    }
  })

  it('takes and offers the kind of pitch, and drops one no one knows', function () {
    expect(
      dictatedAction('pitch', { call: 'S', pitchType: 'curveball' })
    ).deep.equals({
      action: { type: 'pitch', call: 'S', pitchType: 'curveball' }
    })
    for (const name of PITCH_TYPE_NAMES)
      expect(
        cleanAction({ type: 'ballInPlay', contact: 'swing', pitchType: name })
      ).to.have.nested.property('action.pitchType', name)
    // An unknown kind — a code is no name — is dropped, and the pitch stands.
    const unknown = cleanAction({ type: 'pitch', call: 'B', pitchType: 'SL' })
    expect(unknown).deep.equals({ action: { type: 'pitch', call: 'B' } })
    const tools = toolSchema(BASEBALL_GAME_RULES)
    for (const name of ['pitch', 'ballInPlay']) {
      const field = tools.find(tool => tool.name === name)?.input_schema
        .properties?.pitchType
      expect(field?.enum, name).deep.equals(PITCH_TYPE_NAMES)
      expect(field?.description).includes('see THE PITCH')
    }
    expect(pitchTypeOf('knuckleball')).deep.equals({
      code: 'KN',
      description: 'Knuckleball'
    })
    expect(isPitchTypeCode('FT')).equals(false)
  })

  it('tells a model the situation by name, and never the score or an index', function () {
    const text = promptContext(sampleGame())
    expect(text).includes('Top of the 3rd, 1 out, count 1-2.')
    expect(text).includes('Visitors batting, Hosts in the field.')
    // Every player by his tag, and no id.
    expect(text).includes(
      `Batter: Player 4. #4 (tag ${tagOf(3)}). Pitcher: Player 1. #10 (tag ${tagOf(9)}).`
    )
    expect(text).includes(
      `On first: nobody. On second: Player 3. #3 (tag ${tagOf(2)}).`
    )
    expect(text).includes(`Next batter: Player 5. #5 (tag ${tagOf(4)}).`)
    expect(text).includes(`SS Player 1. #14 (tag ${tagOf(13)})`)
    expect([...taggedIds(text)].sort((a, b) => a - b)).deep.equals([
      2, 3, 4, 9, 10, 11, 12, 13, 14, 15, 16, 17
    ])
    expect(text).not.match(/\bid\b/)
    expect(text).not.match(/runs?\b|score|atBatIndex|at-bat/i)

    const bottom = sampleGame()
    const line = bottom.liveData.linescore
    line.isTopInning = false
    line.currentInning = 12
    line.outs = 2
    line.offense.batter = { id: 99, fullName: 'Unlisted' }
    bottom.meta.tagOrder.push(99)
    expect(promptContext(bottom)).includes(
      'Bottom of the 12th, 2 outs, count 1-2.'
    )
    expect(promptContext(bottom)).includes(
      'Hosts batting, Visitors in the field.'
    )
    expect(promptContext(bottom)).includes(
      `Batter: Unlisted (tag ${tagOf(18)}).`
    )
    // A player with no number on the roster is named without one.
    bottom.gameData.players[14].jersey = '  '
    expect(promptContext(bottom)).includes(`SS Player 1. (tag ${tagOf(13)})`)
    // One named in full for this reader is named to the model by the label
    // everyone reads.
    Object.assign(bottom.gameData.players[14], {
      fullName: 'Francisco Lindor',
      nameFormat: 'full',
      compactName: 'Francisco L'
    })
    expect(promptContext(bottom))
      .includes(`SS Francisco L. (tag ${tagOf(13)})`)
      .and.not.include('Lindor')
  })

  it('reads a dictated action’s players back from their tags, and tags them again for the model', function () {
    const game = new Set([1, 2, 3, 5, 11, 12, 13, 14, 18])
    // Each example as a model would call for it: the screen alone drags.
    const said = examples.map(example => {
      const { launchAngleDragged, ...rest } = example as Record<string, unknown>
      return rest as ScoringAction
    })
    const tagged = said.map(taggedAction)
    // Every player field, a battery event's runners and a base's runner too.
    expect(tagged[1]).deep.include({ fielder: tagOf(11) })
    expect(tagged[3]).deep.include({
      fielders: [tagOf(14), tagOf(13)],
      error: tagOf(13)
    })
    expect(tagged[4]).deep.include({
      runner: tagOf(3),
      fielders: [tagOf(17), tagOf(11)]
    })
    expect(tagged[6]).deep.include({
      advances: [{ runner: tagOf(3), to: '3B' }]
    })
    expect(tagged[7]).deep.include({
      player: tagOf(18),
      replaces: tagOf(14),
      order: [tagOf(1), tagOf(2)],
      nextBatter: tagOf(2)
    })
    expect(tagged[8]).deep.include({
      runner: tagOf(3),
      batter: tagOf(12),
      pitcher: tagOf(5),
      bases: [null, tagOf(13), null]
    })
    // Read back, each is the action it was.
    const all = new Set([...game, 17])
    for (const [index, raw] of tagged.entries())
      expect(
        untaggedAction(raw as Record<string, unknown> & { type: string }, all),
        String(index)
      ).deep.equals({ raw: said[index] })
    expect(
      untaggedAction(
        {
          type: 'baseRunning',
          kind: 'steal',
          runner: ` ${tagOf(3).toLowerCase()} `,
          to: '3B'
        },
        game
      )
    ).deep.equals({
      raw: { type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' }
    })
    // As the game writes him, copied whole.
    expect(
      untaggedAction(
        {
          type: 'ballInPlay',
          contact: 'swing',
          fielder: `SS Ian K. #5 (tag ${tagOf(14)})`
        },
        game
      )
    ).deep.equals({
      raw: { type: 'ballInPlay', contact: 'swing', fielder: 14 }
    })
  })

  it('round-trips fielding-route tags and accepts fielding positions without changing points', function () {
    const action: ScoringAction = {
      type: 'runnerMovement',
      runner: 3,
      to: '2B',
      fieldingRoute: [{ id: 14, point: { x: 1, z: 2 } }]
    }
    const tagged = taggedAction(action) as Record<string, unknown> & {
      type: string
    }
    expect(tagged.fieldingRoute).deep.equals([
      { id: tagOf(14), point: { x: 1, z: 2 } }
    ])
    const players = new Set([3, 14])
    expect(untaggedAction(tagged, players)).deep.equals({ raw: action })
    expect(
      untaggedAction(
        {
          ...tagged,
          fieldingRoute: [{ id: 'SS', point: { x: 1, z: 2 } }]
        },
        players,
        new Map([['SS', 14]])
      )
    ).deep.equals({ raw: action })
  })

  it('refuses a dictated player the game gives no tag: a number, a base, a stranger', function () {
    const game = new Set([3, 14])
    const refused = (raw: Record<string, unknown>): string | undefined => {
      const untagged = untaggedAction(
        raw as Record<string, unknown> & { type: string },
        game
      )
      return 'problem' in untagged
        ? `${untagged.problem.code}: ${untagged.problem.message}`
        : undefined
    }
    const steal = { type: 'baseRunning', kind: 'steal', to: '3B' }
    expect(refused({ ...steal, runner: 3 })).equals(
      'unknownPlayer: the steal — the runner 3 is no player in the game'
    )
    for (const runner of ['3', '#3', '3B', 'SS', 'KT', '', tagOf(4)])
      expect(refused({ ...steal, runner }), runner).match(/^unknownPlayer: /)
    expect(
      refused({
        type: 'fieldingPlay',
        fielders: [tagOf(14), 5],
        error: tagOf(14)
      })
    ).equals('unknownPlayer: the error — a fielder 5 is no player in the game')
    expect(
      refused({
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [{ runner: tagOf(5), to: '3B' }]
      })
    ).equals(
      'unknownPlayer: the wild pitch — the runner is no player in the game'
    )
    // A setup names its players by id, which a model never has.
    expect(
      refused({ type: 'lineup', kind: 'roster', setup: { sides: {} } })
    ).equals(
      'malformed: the lineup change — a whole game setup is never dictated'
    )
    // No player at all is nothing to read; an unknown action is the cleaner's.
    expect(refused({ type: 'pitch', call: 'B' })).equals(undefined)
    expect(refused({ type: 'dance', runner: 3 })).equals(undefined)
  })

  it('reads a fielder said by his position as the player the game lists there', function () {
    const game = sampleGame()
    const defense = game.liveData.linescore.defense
    const context = promptContext(game)
    const fielding = fieldingIds(context)
    const ids = taggedIds(context)
    for (const position of POSITIONS) {
      const id = game.meta.tagOrder.indexOf(defense[position]!.id)
      expect(fielding.get(position), position).equals(id)
      expect(
        untaggedAction(
          { type: 'ballInPlay', contact: 'swing', fielder: position },
          ids,
          fielding
        ),
        position
      ).deep.equals({
        raw: { type: 'ballInPlay', contact: 'swing', fielder: id }
      })
    }
    // In the words a scorer uses, in every field that names a fielder.
    const at = (position: Position): number | undefined =>
      game.meta.tagOrder.indexOf(defense[position]!.id)
    expect(
      untaggedAction(
        {
          type: 'fieldingPlay',
          fielders: ['the shortstop', 'First Baseman'],
          error: '1b'
        },
        ids,
        fielding
      )
    ).deep.equals({
      raw: {
        type: 'fieldingPlay',
        fielders: [at('SS'), at('1B')],
        error: at('1B')
      }
    })
    expect(
      untaggedAction(
        {
          type: 'runnerMovement',
          runner: tagOf(3),
          to: 'home',
          out: true,
          fielders: ['left fielder', 'C']
        },
        ids,
        fielding
      )
    ).deep.equals({
      raw: {
        type: 'runnerMovement',
        runner: 3,
        to: 'home',
        out: true,
        fielders: [at('LF'), at('C')]
      }
    })
    expect(
      untaggedAction(
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: tagOf(3),
          to: '2B',
          fielders: ['catcher', 'the second-baseman']
        },
        ids,
        fielding
      )
    ).deep.equals({
      raw: {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 3,
        to: '2B',
        fielders: [at('C'), at('2B')]
      }
    })

    const refused = (raw: Record<string, unknown>): string | undefined => {
      const untagged = untaggedAction(
        raw as Record<string, unknown> & { type: string },
        ids,
        new Map([...fielding].filter(([position]) => position !== 'RF'))
      )
      return 'problem' in untagged
        ? `${untagged.problem.code}: ${untagged.problem.message}`
        : undefined
    }
    // A position nobody plays, and no position at all.
    expect(
      refused({ type: 'ballInPlay', contact: 'swing', fielder: 'RF' })
    ).equals(
      'unknownPlayer: the ball in play — the fielder "RF" is no player in the game'
    )
    for (const [fielder, position] of [
      ['left', 'LF'],
      ['center', 'CF'],
      ['right', 'RF'],
      ['RF.', 'RF'],
      ['the right fielder.', 'RF'],
      ['leftfielder', 'LF'],
      ['3rd', '3B'],
      ['3rd baseman', '3B']
    ] as const)
      expect(
        untaggedAction(
          { type: 'ballInPlay', contact: 'swing', fielder },
          ids,
          fielding
        ),
        fielder
      ).deep.equals({
        raw: { type: 'ballInPlay', contact: 'swing', fielder: at(position) }
      })
    for (const fielder of ['DH', 'the outfield', '9'])
      expect(
        refused({ type: 'ballInPlay', contact: 'swing', fielder }),
        fielder
      ).equals(
        `unknownPlayer: the ball in play — the fielder ${JSON.stringify(fielder)} is no player in the game`
      )
    // A position names only a fielder: never a runner, a batter or a player.
    expect(
      refused({ type: 'baseRunning', kind: 'steal', runner: 'SS', to: '3B' })
    ).equals(
      'unknownPlayer: the steal — the runner "SS" is no player in the game'
    )
    expect(
      refused({
        type: 'batteryEvent',
        kind: 'passed_ball',
        advances: [{ runner: 'the shortstop', to: '3B' }]
      })
    ).equals(
      'unknownPlayer: the passed ball — the runner "the shortstop" is no player in the game'
    )
    expect(
      refused({
        type: 'lineup',
        kind: 'substitute',
        side: 'home',
        position: 'LF',
        player: tagOf(at('LF') ?? 0),
        replaces: 'LF'
      })
    ).equals(
      'unknownPlayer: the lineup change — the player leaving "LF" is no player in the game'
    )
    expect(
      refused({
        type: 'gameFlow',
        kind: 'placeRunner',
        runner: 'C',
        base: '2B'
      })
    ).equals(
      'unknownPlayer: the game change — the runner "C" is no player in the game'
    )
  })

  it('tells the scorer what a dropped call left out, in his words, never a tag', function () {
    const game = new Set([3])
    const message = (raw: Record<string, unknown>): string | undefined => {
      const untagged = untaggedAction(
        raw as Record<string, unknown> & { type: string },
        game
      )
      return 'problem' in untagged ? untagged.problem.message : undefined
    }
    const nobody = tagOf(4)
    const said: Array<[Record<string, unknown>, string]> = [
      [{ type: 'pitch', call: 'B', batter: nobody }, 'the pitch — the batter'],
      [
        { type: 'ballInPlay', contact: 'swing', fielder: nobody },
        'the ball in play — the fielder'
      ],
      [
        { type: 'fieldingPlay', fielders: [nobody], error: tagOf(3) },
        'the error — a fielder'
      ],
      [
        { type: 'fieldingPlay', fielders: [tagOf(3)], error: nobody },
        'the error — the fielder charged with the error'
      ],
      [
        { type: 'runnerMovement', runner: nobody, to: 'home' },
        "the runner's move — the runner"
      ],
      [
        { type: 'baseRunning', kind: 'pickoff', runner: nobody },
        'the pickoff — the runner'
      ],
      [
        { type: 'baseRunning', kind: 'pickoff_safe', runner: nobody },
        'the pickoff throw — the runner'
      ],
      [
        { type: 'baseRunning', kind: 'defensive_indifference', runner: nobody },
        "the runner's advance — the runner"
      ],
      [
        { type: 'baseRunning', kind: 'caught_stealing', runner: nobody },
        'the caught stealing — the runner'
      ],
      [
        { type: 'baseRunning', kind: 'sneak', runner: nobody },
        "the runner's play — the runner"
      ],
      [
        {
          type: 'batteryEvent',
          kind: 'balk',
          advances: [{ runner: nobody, to: '2B' }]
        },
        'the balk — the runner'
      ],
      [
        {
          type: 'batteryEvent',
          advances: [{ runner: nobody, to: '2B' }]
        },
        'the wild pitch, passed ball or balk — the runner'
      ],
      [
        { type: 'lineup', kind: 'battingOrder', order: [tagOf(3), nobody] },
        'the lineup change — a batter in the order'
      ],
      [
        { type: 'lineup', kind: 'position', player: nobody },
        'the lineup change — the player'
      ],
      [
        { type: 'gameFlow', kind: 'override', pitcher: nobody },
        'the game change — the pitcher'
      ],
      [
        { type: 'gameFlow', kind: 'override', bases: [null, nobody] },
        'the game change — a runner on base'
      ],
      [
        { type: 'gameFlow', kind: 'override', nextBatter: nobody },
        'the game change — the next batter'
      ],
      [
        { type: 'result', eventType: 'single', runner: nobody },
        'the result — the runner'
      ]
    ]
    for (const [raw, what] of said)
      expect(message(raw), what).equals(`${what} is no player in the game`)
    // A tag of nobody, copied as the game writes it, and a blank, unshown.
    expect(
      message({
        type: 'ballInPlay',
        contact: 'swing',
        fielder: `Ian K. #5 (tag ${nobody})`
      })
    ).equals('the ball in play — the fielder is no player in the game')
    expect(message({ type: 'baseRunning', kind: 'steal', runner: ' ' })).equals(
      'the steal — the runner is no player in the game'
    )
    expect(
      message({ type: 'baseRunning', kind: 'steal', runner: { id: 3 } })
    ).equals('the steal — the runner is no player in the game')
    for (const text of said.map(([raw]) => message(raw) ?? ''))
      expect(text).not.match(/[A-Z]{2}[0-9]|tag|ballInPlay|baseRunning/)
  })

  it('names a player by first name and last initial, and never by surname', function () {
    expect(
      shortName({ fullName: 'Noah Dean', firstName: 'Noah', lastName: 'Dean' })
    ).equals('Noah D.')
    expect(shortName({ fullName: 'Marcus Semien' })).equals('Marcus S.')
    expect(shortName({ fullName: 'Mary Ann Smith' })).equals('Mary Ann S.')
    expect(shortName({ fullName: "Liam O'Brien" })).equals('Liam O.')
    expect(shortName({ fullName: 'Sam P.' })).equals('Sam P.')
    expect(shortName({ fullName: 'Unlisted' })).equals('Unlisted')
    expect(shortName({ fullName: '  ', firstName: 'Ana' })).equals('Ana')
    expect(shortName({ fullName: '' })).equals('')
    // A label full only for this reader: the public one, shortened.
    const mookie = {
      id: 7,
      fullName: 'Mookie Betts',
      nameFormat: 'full' as const,
      compactName: 'Mookie B'
    }
    expect(shortName(mookie)).equals('Mookie B.')
    expect(modelNameOf({ meta: {} }, mookie)).equals('Mookie B.')

    const game = sampleGame()
    for (const player of Object.values(game.gameData.players)) {
      player.firstName = 'Chase'
      player.lastName = `Utley${player.id}`
      player.fullName = `Chase Utley${player.id}`
    }
    const text = promptContext(game)
    expect(text).includes(`Batter: Chase U. #4 (tag ${tagOf(3)}).`)
    expect(text).not.match(/Utley/)
    expect(keyterms(game).join(' ')).not.match(/Utley/)
  })

  it('biases the recogniser toward who is in the play first', function () {
    const game = sampleGame()
    for (const player of Object.values(game.gameData.players)) {
      player.firstName = `First${player.id}`
      player.lastName = `Last${player.id}`
    }
    const terms = keyterms(game)
    // Batter 4, pitcher 10, runner on second 3, then the fielders.
    expect(terms.slice(0, 3)).deep.equals([
      'First4 L.',
      'First10 L.',
      'First3 L.'
    ])
    expect(terms[3]).equals('First11 L.')
    // Every player once, then the team names, then the scoring words.
    const names = terms.filter(term => /^First\d+ L\.$/.test(term))
    expect(names).to.have.length(18)
    expect(new Set(names).size).equals(18)
    const afterNames = terms.slice(18)
    expect(afterNames.slice(0, 2)).deep.equals(['Visitors', 'Hosts'])
    expect(afterNames.slice(2)).deep.equals([...DICTATION_TERMS])
    expect(terms.length).lessThan(100)
    for (const term of terms) {
      expect(term.length).within(1, 50)
    }
    expect(keyterms(game)).deep.equals(terms)
  })

  it('sends a coach only the players on his side', function () {
    const game = sampleGame()
    for (const player of Object.values(game.gameData.players)) {
      player.firstName = `First${player.id}`
      player.lastName = `Last${player.id}`
    }
    const home = keyterms(game, 'home')
    expect(home.filter(term => /^First\d+ L\.$/.test(term))).deep.equals(
      [10, 11, 12, 13, 14, 15, 16, 17, 18].map(id => `First${id} L.`)
    )
    expect(home.slice(9)).deep.equals(['Hosts', ...DICTATION_TERMS])
    const away = keyterms(game, 'away')
    expect(away.filter(term => /^First\d+ L\.$/.test(term))).deep.equals([
      'First4 L.',
      'First3 L.',
      'First1 L.',
      'First2 L.',
      'First5 L.',
      'First6 L.',
      'First7 L.',
      'First8 L.',
      'First9 L.'
    ])
    expect(away.slice(9)).deep.equals(['Visitors', ...DICTATION_TERMS])
  })

  it('keeps the same terms when a runner only moves', function () {
    const game = sampleGame()
    const before = keyterms(game)
    const line = game.liveData.linescore
    line.offense.third = line.offense.second
    line.offense.second = null
    expect(keyterms(game)).deep.equals(before)
  })

  it('drops an empty or over-long name and repeats nothing', function () {
    const game = sampleGame()
    game.gameData.players[4].fullName = ''
    game.gameData.players[5].fullName = `${'x'.repeat(60)} Y`
    game.gameData.teams.home.name = 'Visitors'
    const terms = keyterms(game)
    expect(terms).not.includes('')
    for (const term of terms) expect(term.length).at.most(50)
    expect(terms.filter(term => term === 'Visitors')).to.have.length(1)
    game.liveData.linescore.offense.batter = {
      id: 777,
      fullName: 'Pinch Hitter'
    }
    expect(keyterms(game)[0]).equals('Pinch H.')
  })

  it('tells a model that result strikeout is a dropped third strike', function () {
    const result = toolSchema(BASEBALL_GAME_RULES).find(
      tool => tool.name === 'result'
    )
    expect(result?.description).match(/dropped third strike/i)
    expect(result?.description).match(/pitch that makes strike three/)
  })

  it('names bases and destinations both ways', function () {
    expect(DESTINATIONS.map(destinationBase)).deep.equals([0, 1, 2, 3, 4])
    expect([0, 1, 2, 3, 4, 7, -1].map(baseDestination)).deep.equals([
      'batter',
      '1B',
      '2B',
      '3B',
      'home',
      'home',
      'batter'
    ])
  })

  it('folds nothing the stored vocabulary does not accept', function () {
    // The document writes each type the engine produces as a listed code.
    const stored: readonly string[] = GUMBO_EVENT_TYPES
    for (const type of PRODUCED_EVENT_TYPES)
      expect(stored, type).to.include(storedEventType(type))
    expect(storedEventType('catcher_interference')).equals('catcher_interf')
    expect(storedEventType('manual_placement')).equals('ts_manual_placement')
    expect(storedEventType('placed_runner')).equals('runner_placed')
    // Other out is a runner's between pitches, and the batter's own is ours.
    expect(storedEventType('other_out')).equals('other_out')
    expect(storedEventType('other_out', 'Batter Out — Other')).equals(
      'ts_batter_out'
    )
  })
})

describe('game state and setup', function () {
  it('round-trips a game and its setup through their cleaners', function () {
    const game = sampleGame()
    expect(asGameState(copyState(game))).deep.equals(game)
    const setup = setupOf(game)
    expect(asGameSetup(copyState(setup))).deep.equals(setup)
    expect(setup.sides.home.defense.SS).equals(14)
    expect(setup.players[4].id).equals(4)
  })

  it('keeps a setup apart from the game it came from', function () {
    const game = sampleGame()
    const setup = setupOf(game)
    setup.sides.away.battingOrder.reverse()
    setup.players[1].fullName = 'Changed'
    expect(game.liveData.boxscore.teams.away.battingOrder[0]).equals(1)
    expect(game.gameData.players[1].fullName).equals('Player 1')
  })

  it('refuses a game with a malformed pending play', function () {
    const game = sampleGame() as unknown as Record<string, unknown>
    game.pending = { outcome: 'Single', movements: 'no' }
    expect(() => asGameState(game)).to.throw()
  })
})

describe('withoutBlankPlayers', function () {
  it('takes a blank player as none, and drops a blank fielder from a chain', function () {
    expect(
      withoutBlankPlayers({
        type: 'fieldingPlay',
        fielders: ['A1', ' ', 'B2'],
        error: ''
      })
    ).deep.equals({ type: 'fieldingPlay', fielders: ['A1', 'B2'] })
  })

  it('leaves out a chain of fielders that is all blanks', function () {
    expect(
      withoutBlankPlayers({
        type: 'runnerMovement',
        runner: 'A1',
        to: '2B',
        out: true,
        fielders: ['']
      })
    ).deep.equals({ type: 'runnerMovement', runner: 'A1', to: '2B', out: true })
  })

  it('keeps a blank slot in a batting order, for the unknown-player check', function () {
    const order = ['A1', '', 'B2']
    expect(
      withoutBlankPlayers({ type: 'lineup', kind: 'battingOrder', order })
    ).deep.equals({ type: 'lineup', kind: 'battingOrder', order })
  })
})

describe('a fielder named by an empty position (U13)', function () {
  it('cleans a stand-in in every field that names a fielder, and nowhere else', function () {
    const cleaned = (raw: Record<string, unknown>): unknown => {
      const result = cleanAction(raw)
      return 'problem' in result ? result.problem.code : result.action
    }
    expect(
      cleaned({ type: 'ballInPlay', contact: 'swing', fielder: 'SS' })
    ).deep.equals({ type: 'ballInPlay', contact: 'swing', fielder: 'SS' })
    expect(
      cleaned({ type: 'fieldingPlay', fielders: ['SS', 12], error: 'SS' })
    ).deep.equals({ type: 'fieldingPlay', fielders: ['SS', 12], error: 'SS' })
    const route = {
      type: 'runnerMovement',
      runner: 3,
      to: '2B',
      out: true,
      fielders: [14, '2B'],
      error: '1B',
      fieldingRoute: [{ id: 'CF', point: { x: 1, z: 2 } }]
    }
    expect(cleaned(route)).deep.equals(route)
    // A position is no runner, and no other word is a fielder.
    expect(cleaned({ ...route, runner: 'SS' })).equals('malformed')
    expect(
      cleaned({ type: 'ballInPlay', contact: 'swing', fielder: 'DH' })
    ).equals('malformed')
  })

  it('passes a stand-in through a stored id mapping, and only with keepPositions', function () {
    const action = {
      type: 'runnerMovement',
      runner: 3,
      to: '1B',
      out: true,
      fielder: 'SS',
      error: '2B',
      fielders: [6, '1B'],
      fieldingRoute: [
        { id: 'SS', point: { x: 1, z: 2 } },
        { id: 6, point: { x: 3, z: 4 } }
      ]
    }
    const seen: unknown[] = []
    const mapped = mapPlayers(
      action,
      value => {
        seen.push(value)
        return Number(value) * 10
      },
      { keepPositions: true }
    )
    expect(mapped).deep.equals({
      ...action,
      runner: 30,
      fielders: [60, '1B'],
      fieldingRoute: [
        { id: 'SS', point: { x: 1, z: 2 } },
        { id: 60, point: { x: 3, z: 4 } }
      ]
    })
    expect(seen).deep.equals([3, 6, 6])
    // Without it every value is the callback's, as dictation needs.
    expect(mapPlayers({ fielder: 'SS' }, () => 7)).deep.equals({ fielder: 7 })
    // A tag slot never names a stand-in, but keeps one stored.
    expect(
      actionFromTagSlots(
        { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
        [5]
      )
    ).deep.equals({ type: 'ballInPlay', contact: 'swing', fielder: 'SS' })
  })

  it('maps the players of a saved pre-pitch error and takes pre-pitch choices only from the scorer', function () {
    const pitch = {
      type: 'pitch',
      call: 'B',
      retainPitchFor: [2],
      beforeErrors: [
        { runners: [1, 2], error: 3, reason: 'Throwing Error', event: 1 },
        { runners: [0], error: 'SS', reason: 'Fielding Error' }
      ]
    } as const
    const cleaned = cleanAction(pitch)
    if ('problem' in cleaned) throw Error(cleaned.problem.message)
    expect(actionFromTagSlots(cleaned.action, [10, 11, 12, 13])).deep.equals({
      ...pitch,
      retainPitchFor: [12],
      beforeErrors: [
        { ...pitch.beforeErrors[0], runners: [11, 12], error: 13 },
        { ...pitch.beforeErrors[1], runners: [10] }
      ]
    })
    expect(dictatedAction('pitch', pitch)).deep.equals({
      action: { type: 'pitch', call: 'B' }
    })
  })

  it('requires chain-aware replay for an explicit between-pitches origin and omits it from dictation', function () {
    const ordinary = {
      type: 'runnerMovement',
      runner: 1,
      to: '2B',
      out: true,
      reason: 'Caught Stealing'
    }
    const chain = { ...ordinary, betweenPitches: true }
    expect(usesRunnerChain([ordinary])).equals(false)
    expect(usesRunnerChain([chain])).equals(true)
    expect(cleanAction(chain)).deep.equals({ action: chain })
    expect(dictatedAction('runnerMovement', chain)).deep.equals({
      action: ordinary
    })
  })

  it('still reads a dictated position as whoever plays it, and nobody at an empty one', function () {
    const game = new Set([3, 14])
    expect(
      untaggedAction(
        { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
        game,
        new Map([['SS', 14]])
      )
    ).deep.equals({
      raw: { type: 'ballInPlay', contact: 'swing', fielder: 14 }
    })
    const empty = untaggedAction(
      { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
      game,
      new Map()
    )
    expect('problem' in empty && empty.problem.code).equals('unknownPlayer')
  })

  it('tells a dictated action from one that names a stand-in', function () {
    expect(
      namesFieldersById({ type: 'ballInPlay', contact: 'swing', fielder: 14 })
    ).equals(true)
    expect(
      namesFieldersById({ type: 'ballInPlay', contact: 'swing', fielder: 'SS' })
    ).equals(false)
    expect(
      namesFieldersById({
        type: 'runnerMovement',
        runner: 3,
        to: '1B',
        fieldingRoute: [{ id: 'SS', point: { x: 0, z: 0 } }]
      })
    ).equals(false)
    expect(
      namesFieldersById({ type: 'fieldingPlay', fielders: [1], error: 'C' })
    ).equals(false)
    expect(namesFieldersById({ type: 'pitch', call: 'B' })).equals(true)
  })
})
