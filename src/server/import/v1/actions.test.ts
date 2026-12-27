import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type ScoringAction,
  usesKeptBases
} from '../../../common/scoring/actions'
import { setupToV1 } from '../../../common/scoring/importBody'
import { asGumboId, userIdOfGumbo } from '../../../common/userId'
import {
  IMPORT_TEAMS,
  importContext,
  importRoster
} from '../../../test/importV1Fixture'
import {
  actionFromV1,
  ActionProblem,
  isRosterAction,
  peopleOf,
  refOf,
  setupFromV1
} from './actions'
import frozen from './fixtures/frozenV1Play.json'
import { type ImportDeps, importPlays, ImportRefusal } from './replay'

const people = peopleOf([...importRoster('away'), ...importRoster('home')])
/** The v1 name of session id `id`. */
const v1 = (id: number): { userId: string } => ({
  userId: userIdOfGumbo(asGumboId(id))
})

/** What `raw` maps to, or the code it is refused with. */
function mapped(raw: unknown): ScoringAction | string {
  try {
    return actionFromV1(raw, people)
  } catch (error) {
    if (error instanceof ActionProblem) return error.code
    throw error
  }
}

describe('import v1 actions', function () {
  it("maps every v1 action kind to the engine's action", function () {
    const cases: Array<[Record<string, unknown>, ScoringAction]> = [
      [
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'B' }
      ],
      [
        { type: 'ballInPlay', contact: 'swing', fielder: v1(207) },
        { type: 'ballInPlay', contact: 'swing', fielder: 207 }
      ],
      [
        { type: 'result', eventType: 'single' },
        { type: 'result', eventType: 'single' }
      ],
      [
        { type: 'fieldingPlay', fielders: [v1(204), v1(203)] },
        { type: 'fieldingPlay', fielders: [204, 203] }
      ],
      [
        { type: 'runnerMovement', runner: v1(101), to: '2B' },
        { type: 'runnerMovement', runner: 101, to: '2B' }
      ],
      [
        { type: 'baseRunning', kind: 'steal', runner: v1(101), to: '2B' },
        { type: 'baseRunning', kind: 'steal', runner: 101, to: '2B' }
      ],
      [
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: v1(101), to: '2B' }]
        },
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 101, to: '2B' }]
        }
      ],
      [
        {
          type: 'lineup',
          kind: 'position',
          side: 'home',
          player: v1(203),
          position: 'SS'
        },
        {
          type: 'lineup',
          kind: 'position',
          side: 'home',
          player: 203,
          position: 'SS'
        }
      ],
      [
        { type: 'gameFlow', kind: 'closePlay' },
        { type: 'gameFlow', kind: 'closePlay' }
      ]
    ]
    for (const [raw, engine] of cases)
      expect(mapped(raw), raw.type as string).deep.equals(engine)
  })

  it('maps an override with keepBases and no bases to one that keeps the runners', function () {
    const kept = mapped({
      type: 'gameFlow',
      kind: 'override',
      outs: 2,
      keepBases: true
    })
    expect(kept).deep.equals({
      type: 'gameFlow',
      kind: 'override',
      outs: 2,
      keepBases: true
    })
    expect(usesKeptBases(kept)).equals(true)
    const cleared = mapped({ type: 'gameFlow', kind: 'override', outs: 2 })
    expect(cleared).deep.equals({ type: 'gameFlow', kind: 'override', outs: 2 })
    expect(usesKeptBases(cleared)).equals(false)
  })

  // One case per field `mapPlayers` walks, nested ones included.
  const fields: Array<
    [string, Record<string, unknown>, Record<string, unknown>]
  > = [
    [
      'fielder',
      { type: 'ballInPlay', contact: 'swing', fielder: v1(205) },
      { fielder: 205 }
    ],
    [
      'error',
      { type: 'fieldingPlay', fielders: [], error: v1(205) },
      { error: 205 }
    ],
    [
      'runner',
      { type: 'runnerMovement', runner: v1(102), to: '3B' },
      { runner: 102 }
    ],
    [
      'nextBatter',
      { type: 'lineup', kind: 'substitute', side: 'away', nextBatter: v1(108) },
      { nextBatter: 108 }
    ],
    [
      'player',
      { type: 'lineup', kind: 'substitute', side: 'away', player: v1(108) },
      { player: 108 }
    ],
    [
      'replaces',
      { type: 'lineup', kind: 'substitute', side: 'away', replaces: v1(102) },
      { replaces: 102 }
    ],
    [
      'batter',
      { type: 'gameFlow', kind: 'override', batter: v1(103) },
      { batter: 103 }
    ],
    [
      'pitcher',
      { type: 'gameFlow', kind: 'override', pitcher: v1(201) },
      { pitcher: 201 }
    ],
    [
      'fielders',
      { type: 'fieldingPlay', fielders: [v1(206), v1(202)] },
      { fielders: [206, 202] }
    ],
    [
      'order',
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [v1(101), v1(100)]
      },
      { order: [101, 100] }
    ],
    [
      'bases',
      { type: 'gameFlow', kind: 'override', bases: [null, v1(101), null] },
      { bases: [null, 101, null] }
    ],
    [
      'retainPitchFor',
      { type: 'pitch', call: 'B', retainPitchFor: [v1(101)] },
      { retainPitchFor: [101] }
    ],
    [
      'beforeErrors.runners and .error',
      {
        type: 'pitch',
        call: 'B',
        beforeErrors: [
          { runners: [v1(101)], error: v1(205), reason: 'Throwing Error' }
        ]
      },
      {
        beforeErrors: [{ runners: [101], error: 205, reason: 'Throwing Error' }]
      }
    ],
    [
      'beforeAdvances.runners',
      {
        type: 'pitch',
        call: 'B',
        beforeAdvances: [{ runners: [v1(102)], reason: 'Steal' }]
      },
      { beforeAdvances: [{ runners: [102], reason: 'Steal' }] }
    ],
    [
      'choiceCall.runner',
      {
        type: 'fieldingPlay',
        fielders: [],
        choiceCall: { runner: v1(101), to: 2, location: { x: 1, z: 2 } }
      },
      { choiceCall: { runner: 101, to: 2, location: { x: 1, z: 2 } } }
    ],
    [
      'advances.runner',
      {
        type: 'batteryEvent',
        kind: 'passed_ball',
        advances: [{ runner: v1(103), to: 'home' }]
      },
      { advances: [{ runner: 103, to: 'home' }] }
    ],
    [
      'fieldingRoute.id',
      {
        type: 'runnerMovement',
        runner: v1(101),
        to: '2B',
        fieldingRoute: [{ id: v1(204), point: { x: 0, z: 1 } }]
      },
      { fieldingRoute: [{ id: 204, point: { x: 0, z: 1 } }] }
    ]
  ]
  for (const [field, raw, expected] of fields)
    it(`resolves ${field} from a TeamStation id to the session's id`, function () {
      expect(mapped(raw)).to.deep.include(expected)
    })

  it("resolves a roster action's setup, every field of it", function () {
    const setup = importContext().setup
    // Some pitches thrown, so the counts name players too.
    setup.sides.home.pitchCounts = { 200: 12 }
    const raw = {
      type: 'lineup',
      kind: 'roster',
      setup: setupToV1(setup, v1)
    }
    expect(isRosterAction(raw)).equals(true)
    const action = mapped(raw) as { setup: unknown }
    expect(action.setup).deep.equals(
      JSON.parse(
        JSON.stringify({
          ...setup,
          players: Object.fromEntries(
            Object.entries(setup.players).map(([id, player]) => [
              id,
              { ...player, fullName: '' }
            ])
          )
        })
      )
    )
  })

  it('keeps a fielder field given a position', function () {
    expect(
      mapped({ type: 'ballInPlay', contact: 'swing', fielder: 'SS' })
    ).to.deep.include({ fielder: 'SS' })
    expect(
      mapped({ type: 'fieldingPlay', fielders: ['SS', v1(202)], error: 'LF' })
    ).to.deep.include({ fielders: ['SS', 202], error: 'LF' })
    expect(
      mapped({
        type: 'runnerMovement',
        runner: v1(101),
        to: '2B',
        fieldingRoute: [{ id: 'CF', point: { x: 0, z: 1 } }]
      })
    ).to.deep.include({ fieldingRoute: [{ id: 'CF', point: { x: 0, z: 1 } }] })
  })

  it('refuses an id the game does not hold as unknownPlayer, and a bad name as malformed', function () {
    expect(
      mapped({ type: 'runnerMovement', runner: v1(999), to: '2B' })
    ).equals('unknownPlayer')
    expect(mapped({ type: 'runnerMovement', runner: 101, to: '2B' })).equals(
      'malformed'
    )
    expect(mapped({ type: 'runnerMovement', runner: 'SS', to: '2B' })).equals(
      'malformed'
    )
    expect(mapped({ type: 'dance' })).equals('unknownAction')
    expect(mapped('pitch')).equals('malformed')
    expect(() =>
      setupFromV1({ players: [], tagOrder: [], sides: {} }, people)
    ).to.throw(ActionProblem)
  })

  it('names a session id back by user id, and nobody for one it does not hold', function () {
    expect(refOf(101, people)).deep.equals(v1(101))
    expect(refOf(999, people)).equals(null)
  })

  it('refuses a PUT body whose first action is not a roster action as malformed', async function () {
    const deps: ImportDeps = {
      game: async () => ({
        id: 'g',
        home_team_id: IMPORT_TEAMS.home.id,
        away_team_id: IMPORT_TEAMS.away.id,
        status: 'scheduled'
      }),
      people: async () => people,
      starting: async () => importContext(),
      stored: async () => {
        throw new Error('A PUT never reads the stored plays')
      },
      post: async () => {
        throw new Error('Nothing is written')
      }
    }
    const refused = await importPlays(
      null as never,
      'g',
      {
        importedFrom: { system: 'demo', eventId: 'e' },
        plays: [
          {
            index: 0,
            actions: [{ type: 'pitch', call: 'B' }],
            actionTimes: ['2026-11-05T18:00:00Z']
          }
        ]
      },
      {},
      deps
    ).catch((error: unknown) => error)
    expect(refused).instanceOf(ImportRefusal)
    expect((refused as ImportRefusal).toJSON()).to.deep.include({
      play: 0,
      action: 0,
      code: 'malformed'
    })
  })

  it('still maps a v1 action from a frozen fixture', function () {
    const actions = frozen.play.actions.map(raw => mapped(raw))
    expect(actions).deep.equals([
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 108,
        replaces: 102,
        nextBatter: 108
      },
      { type: 'lineup', kind: 'battingOrder', side: 'away', order: [101, 100] },
      { type: 'gameFlow', kind: 'override', outs: 2, bases: [101, null, null] },
      { type: 'pitch', call: 'S' },
      {
        type: 'ballInPlay',
        contact: 'swing',
        trajectory: 'ground_ball',
        fielder: 'SS'
      },
      { type: 'fieldingPlay', fielders: ['SS', 202] },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      { type: 'gameFlow', kind: 'closePlay' }
    ])
    expect(frozen.play.actionTimes).length(frozen.play.actions.length)
    expect(IMPORT_TEAMS.away.id).equals('tm_owls')
  })
})
