import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  IMPORT_ACTIONS,
  IMPORT_TEAMS,
  importTime,
  scoredImportGame
} from '../../test/importV1Fixture'
import { asGumboId, gumboOfUserId, userIdOfGumbo } from '../userId'
import {
  mapPlayers,
  PLAYER_FIELDS,
  PLAYERS_FIELDS,
  type ScoringAction
} from './actions'
import { recordOf } from './gumbo'
import { actionToV1, importBodyOf, setupToV1 } from './importBody'

const FROM = { system: 'demo', eventId: 'event-1' }
const userIdOf = (id: number): string => userIdOfGumbo(asGumboId(id))

/** Every player an action names, wherever `mapPlayers` reads one. */
function named(action: Record<string, unknown>): unknown[] {
  const out: unknown[] = []
  mapPlayers(action, value => {
    out.push(value)
    return value
  })
  return out
}

describe('importBodyOf', function () {
  it("opens with a roster action of the first record's setupBefore", async function () {
    const { plays } = await scoredImportGame()
    const body = importBodyOf(plays, userIdOf, FROM, IMPORT_TEAMS)
    const first = recordOf(plays[0], IMPORT_TEAMS)!
    expect(body.importedFrom).deep.equals(FROM)
    expect(body.plays[0].actions[0]).deep.equals({
      type: 'lineup',
      kind: 'roster',
      setup: setupToV1(first.setupBefore, id => ({ userId: userIdOf(id) }))
    })
    expect(body.plays[0].actionTimes[0]).equals(importTime(0))
  })

  it("carries every record's actions and times in order, plays numbered from 0", async function () {
    const { plays } = await scoredImportGame()
    const body = importBodyOf(plays, userIdOf, FROM, IMPORT_TEAMS)
    expect(body.plays.map(play => play.index)).deep.equals(
      plays.map((_, i) => i)
    )
    const actions = body.plays.flatMap(play => play.actions).slice(1)
    const times = body.plays.flatMap(play => play.actionTimes).slice(1)
    const scored = plays.flatMap(play => recordOf(play, IMPORT_TEAMS)!.actions)
    expect(actions).deep.equals(
      scored.map(action => actionToV1(action, id => ({ userId: userIdOf(id) })))
    )
    expect(times).deep.equals(scored.map((_, i) => importTime(i)))
    expect(scored).deep.equals(IMPORT_ACTIONS.slice(0, scored.length))
  })

  it('names every player by user id, in every field mapPlayers walks, keeping a stand-in position', async function () {
    const { plays } = await scoredImportGame()
    // Every field, on actions of the record's own kinds: what a stored play
    // can hold, a stand-in at shortstop among them.
    const all: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
      { type: 'ballInPlay', contact: 'bunt', fielder: 201 },
      {
        type: 'fieldingPlay',
        fielders: [204, 'SS'],
        error: 205,
        choiceCall: { runner: 101, to: 2, location: { x: 0, z: 0 } }
      },
      {
        type: 'runnerMovement',
        runner: 101,
        to: '2B',
        error: 'SS',
        fielders: [204],
        fieldingRoute: [
          { id: 204, point: { x: 1, z: 1 } },
          { id: 'SS', point: { x: 2, z: 2 } }
        ]
      },
      {
        type: 'pitch',
        call: 'B',
        retainPitchFor: [101],
        beforeErrors: [
          { runners: [101], error: 205, reason: 'Throwing Error' }
        ],
        beforeAdvances: [{ runners: [102], reason: 'Steal' }]
      },
      {
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [{ runner: 101, to: '3B' }]
      },
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 108,
        replaces: 102,
        nextBatter: 108
      },
      { type: 'lineup', kind: 'battingOrder', side: 'away', order: [101, 100] },
      {
        type: 'gameFlow',
        kind: 'override',
        batter: 101,
        pitcher: 200,
        bases: [101, null, 102]
      },
      { type: 'baseRunning', kind: 'steal', runner: 101, fielders: [201] }
    ]
    // Read by sides, as a version 2 record holds it.
    const record = recordOf(plays[0], IMPORT_TEAMS)!
    const edited = {
      ...plays[0],
      teamStation: {
        ...record,
        actions: all,
        actionTimes: all.map((_, i) => importTime(i))
      }
    }
    const body = importBodyOf([edited], userIdOf, FROM, IMPORT_TEAMS)
    const mapped = body.plays[0].actions.slice(1)
    expect(mapped).length(all.length)
    const refs = mapped.flatMap(named)
    // Every one a user id, but the stand-ins, which stay positions.
    expect(refs.filter(ref => ref === 'SS')).length(4)
    for (const ref of refs.filter(ref => ref !== 'SS'))
      expect(gumboOfUserId((ref as { userId: string }).userId)).to.be.a(
        'number'
      )
    // And each id is the one the record held, field by field.
    const back = mapped.map(action =>
      mapPlayers(
        action,
        value => gumboOfUserId((value as { userId: string }).userId),
        { keepPositions: true }
      )
    )
    expect(back).deep.equals(all)
    // Every field mapPlayers walks appears here at least once.
    const fields = new Set<string>()
    for (const action of all)
      mapPlayers(
        action,
        (value, field) => {
          fields.add(field)
          return value
        },
        { keepPositions: true }
      )
    for (const field of [...PLAYER_FIELDS, ...PLAYERS_FIELDS])
      expect([...fields], field).to.include(field)
  })

  it('names the opening setup by user id in all its fields', async function () {
    const { plays } = await scoredImportGame()
    const body = importBodyOf(plays, userIdOf, FROM, IMPORT_TEAMS)
    const setup = (
      body.plays[0].actions[0] as { setup: Record<string, unknown> }
    ).setup as unknown as ReturnType<typeof setupToV1>
    const ids = [
      ...setup.players.map(player => player.player),
      ...setup.tagOrder,
      ...(['away', 'home'] as const).flatMap(side => [
        ...setup.sides[side].players,
        ...setup.sides[side].battingOrder,
        ...Object.values(setup.sides[side].defense),
        ...setup.sides[side].pitchCounts.map(count => count.player)
      ])
    ].filter(ref => ref != null)
    expect(ids.length).greaterThan(18)
    for (const ref of ids) expect(gumboOfUserId(ref.userId)).to.be.a('number')
  })

  it('takes a play’s own time for an action with none, and leaves out a play with no record', async function () {
    const { plays } = await scoredImportGame()
    const record = (
      plays[1] as unknown as { teamStation: Record<string, unknown> }
    ).teamStation
    const { actionTimes: _times, ...untimed } = record
    const body = importBodyOf(
      [
        plays[0],
        { ...plays[1], teamStation: untimed },
        { about: { atBatIndex: 7 } }
      ],
      userIdOf,
      FROM,
      IMPORT_TEAMS
    )
    expect(body.plays).length(2)
    expect(new Set(body.plays[1].actionTimes)).deep.equals(
      new Set([(plays[1].about as { startTime: string }).startTime])
    )
  })

  it('refuses a play with no time at all', async function () {
    const { plays } = await scoredImportGame()
    const record = (
      plays[0] as unknown as { teamStation: Record<string, unknown> }
    ).teamStation
    const { actionTimes: _times, ...untimed } = record
    expect(() =>
      importBodyOf(
        [{ about: { atBatIndex: 0 }, teamStation: untimed }],
        userIdOf,
        FROM,
        IMPORT_TEAMS
      )
    ).to.throw('has no time')
  })
})
