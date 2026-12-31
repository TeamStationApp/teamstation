import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PerspectiveCamera } from 'three'

import { asRosterEntry } from '../../common/api'
import type { ScoringAction } from '../../common/scoring/actions'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import {
  applyAction as applyStoredAction,
  ScoringSession
} from '../../common/scoring/session'
import {
  copyState,
  EMPTY_SPOT,
  SELF_PITCH_ID,
  setupOf
} from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { guestCreator } from '../../test/guestPlayers'
import { completeMotions } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { ipride, softballGame } from '../../test/softballRules'
import { projectPlayerLabel } from '../field/playerPresentation'
import {
  assignDefender,
  assignSelfPitch,
  battingWarningKey,
  changedSides,
  defensiveRosterLabel,
  emptyDefensePlayers,
  emptyPositions,
  fielderRefOf,
  followedSides,
  heldSides,
  lineupCountMessage,
  missingDefense,
  setupEditable,
  shortPlayerNames,
  sideChangedSince,
  withRosterDetails,
  withUnchangedSidesFrom
} from './currentSetup'
import { gameFixture } from './isUnscoredGame.test'
import { addPlaceholderPlayers } from './placeholderPlayers'
import { initialScoringState, scoringReducer } from './scoringMachine'
import { memoryStore } from './scoringSource'
import {
  type Position,
  POSITIONS,
  type ScoringPlayer,
  type ScoringSessionState
} from './scoringTypes'

const applyAction = (
  state: ScoringSessionState,
  action: ScoringAction
): ReturnType<typeof applyStoredAction> =>
  applyStoredAction(state, action, { requireCurrentSetup: true })
const game = (): ReturnType<typeof scoringSession> =>
  scoringSession(gameFixture)
describe('current scoring setup', function () {
  it('retains lineup acceptance through queued sentences and question answers', function () {
    const initial = game()
    initial.liveData.boxscore.teams.home.battingOrder.pop()
    const oldKey = battingWarningKey(initial)
    const half = applyStoredAction(initial, {
      type: 'gameFlow',
      kind: 'endHalf'
    }).state
    const state = initialScoringState(half)
    const actions = [{ type: 'pitch' as const, call: 'B' as const }]
    const queued = scoringReducer(
      {
        ...state,
        queuedDictation: [
          { transcript: 'Ball', actions, acceptedLineup: oldKey }
        ]
      },
      { type: 'PRESENTATION', enabled: false }
    )
    expect(queued.session.liveData.linescore.balls).equals(0)
    expect(queued.dictation?.problem?.message).includes(
      'Accept the current batting lineup'
    )
    const answered = scoringReducer(
      {
        ...state,
        dictationQuestion: {
          transcript: 'Ball',
          question: 'Confirm?',
          acceptedLineup: oldKey,
          options: [{ label: 'Ball', actions }]
        }
      },
      { type: 'DICTATION_ANSWER', option: 0 }
    )
    expect(answered.session.liveData.linescore.balls).equals(0)
    expect(answered.dictation?.problem?.message).includes(
      'Accept the current batting lineup'
    )
  })
  it('closes and persists the valid dictated third-out prefix before blocking next defense', function () {
    const initial = game()
    initial.liveData.boxscore.teams.away.defense.P = null
    let state = initialScoringState(initial)
    for (let i = 0; i < 8; i++)
      state = completeMotions(
        scoringReducer(state, { type: 'PITCH', kind: 'called' })
      )
    const next = completeMotions(
      scoringReducer(
        { ...state, presentationEnabled: false },
        {
          type: 'DICTATED',
          transcript: 'Strike then Ball',
          acceptedLineup: null,
          actions: [
            { type: 'pitch', call: 'C' },
            { type: 'pitch', call: 'B' }
          ]
        }
      )
    )
    expect(next.session.liveData.plays.allPlays).has.length(3)
    expect(next.session.liveData.linescore.isTopInning).equals(false)
    expect(next.session.liveData.linescore.balls).equals(0)
    expect(
      next.log.some(action => action.type === 'pitch' && action.call === 'B')
    ).equals(false)
    expect(next.dictation?.problem?.message).equals('Missing pitcher')
  })
  it('preserves an automatically closed third out before rejecting the next incomplete half pitch', async function () {
    const initial = game()
    const store = memoryStore()
    const session = ScoringSession.start(store, 'g1', initial, {
      requireCurrentSetup: true
    })
    const setup = setupOf(initial)
    setup.sides.away.defense.P = null
    let screen = scoringReducer(initialScoringState(initial), {
      type: 'ROSTER',
      draft: applyStoredAction(initial, {
        type: 'lineup',
        kind: 'roster',
        setup
      }).state
    })
    for (let i = 0; i < 9; i++)
      screen = completeMotions(
        scoringReducer(screen, { type: 'PITCH', kind: 'called' })
      )
    session.sync(screen.log)
    expect(session.state.liveData.linescore.isTopInning).equals(false)
    expect(session.state.liveData.plays.allPlays).has.length(3)
    expect(
      session.apply({ type: 'pitch', call: 'B' }).problems[0].message
    ).equals('Missing pitcher')
    expect(session.state.liveData.plays.allPlays).has.length(3)
    await session.flush()
    expect(store.games.get('g1')!.plays).has.length(3)
  })
  it('finishes an old partial-defense ball in play and lets the next appearance pitch with the catcher still empty', async function () {
    const initial = game()
    const setup = setupOf(initial)
    const store = memoryStore()
    setup.sides.home.defense.C = null
    const legacy = ScoringSession.start(
      store,
      'g1',
      applyStoredAction(initial, { type: 'lineup', kind: 'roster', setup })
        .state
    )
    expect(
      legacy.apply({
        type: 'ballInPlay',
        contact: 'swing',
        fielder: initial.liveData.boxscore.teams.home.defense.RF!,
        location: { x: 20, z: -60 },
        launchAngle: 15
      }).problems
    ).deep.equals([])
    await legacy.flush()
    const live = await ScoringSession.open(
      store,
      'g1',
      {
        gamePk: 'g1',
        teams: initial.gameData.teams,
        setup: setupOf(initial),
        rules: BASEBALL_GAME_RULES
      },
      { requireCurrentSetup: true }
    )
    expect(setupEditable(initialScoringState(live.state))).equals(false)
    expect(
      live.apply({ type: 'result', eventType: 'single' }).problems
    ).deep.equals([])
    expect(
      live.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    expect(live.state.liveData.plays.allPlays).has.length(1)
    // Only a pitcher is needed: a stand-in plays the empty catcher's spot.
    expect(live.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await live.flush()
    expect(live.state.liveData.linescore.balls).equals(1)
  })
  it('blocks the next pitch after two balls and a defender move, while preserving the count', function () {
    const initial = game()
    let pitched = applyAction(initial, { type: 'pitch', call: 'B' }).state
    pitched = applyAction(pitched, { type: 'pitch', call: 'B' }).state
    const moved = assignDefender(
      pitched,
      'C',
      pitched.liveData.boxscore.teams.home.defense.P!
    )
    const changed = applyAction(pitched, {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(moved)
    })
    expect(changed.problems).deep.equals([])
    const next = applyAction(changed.state, { type: 'pitch', call: 'B' })
    expect(next.problems[0].message).equals('Missing pitcher')
    expect(next.state.liveData.linescore.balls).equals(2)
  })
  it('reports current setup problems consistently for dictation: only a missing pitcher', function () {
    for (const slot of ['C', 'P'] as const) {
      const initial = game()
      const setup = setupOf(initial)
      setup.sides.home.defense[slot] = null
      const missing = applyStoredAction(initial, {
        type: 'lineup',
        kind: 'roster',
        setup
      }).state
      const state = initialScoringState(missing)
      const next = scoringReducer(state, {
        type: 'DICTATED',
        transcript: 'Ball',
        actions: [{ type: 'pitch', call: 'B' }]
      })
      // A stand-in plays an empty catcher's spot; nobody pitches for an
      // empty mound.
      expect(next.dictation?.problem?.message).equals(
        slot === 'P' ? 'Missing pitcher' : undefined
      )
      expect(next.session.liveData.linescore.balls).equals(slot === 'P' ? 0 : 1)
    }
  })
  it('moves defenders uniquely, keeps the full roster and leaves the original untouched', function () {
    const original = game()
    const { P: pitcher, C: catcher } =
      original.liveData.boxscore.teams.home.defense
    const moved = assignDefender(original, 'P', catcher!)
    expect(moved.liveData.boxscore.teams.home.defense.P).equals(catcher)
    expect(missingDefense(moved)).deep.equals([])
    expect(emptyPositions(moved)).deep.equals(['C'])
    expect(original.liveData.boxscore.teams.home.defense.P).equals(pitcher)
    expect(JSON.stringify(assignDefender(original, 'P', -1))).equals(
      JSON.stringify(original)
    )
    expect(JSON.stringify(assignDefender(original, 'P', pitcher!))).equals(
      JSON.stringify(original)
    )
    expect(moved.liveData.boxscore.teams.home.players).deep.equals(
      original.liveData.boxscore.teams.home.players
    )
  })
  it('puts the team at P, which leaves the pitcher on the bench, until a player pitches', function () {
    const original = game()
    const before = original.liveData.boxscore.teams.home
    const { P: pitcher, C: catcher } = before.defense
    const itself = assignSelfPitch(original)
    const team = itself.liveData.boxscore.teams.home
    expect(team.defense).deep.equals({ ...before.defense, P: SELF_PITCH_ID })
    expect(team.players).deep.equals(before.players)
    expect(team.battingOrder).deep.equals(before.battingOrder)
    expect(missingDefense(itself)).deep.equals([])
    expect(before.defense.P).equals(pitcher)
    expect(
      assignDefender(itself, 'P', catcher!).liveData.boxscore.teams.home.defense
    ).deep.equals({ ...before.defense, P: catcher, C: null })
  })
  it('formats actual lineup counts, stable acceptance keys and roster names', function () {
    const baseball = BASEBALL_GAME_RULES.rules
    const told = (count: number): string => lineupCountMessage(count, baseball)
    expect(told(0)).equals('No players in lineup')
    expect(told(1)).equals('Only one player in lineup')
    expect(told(8)).equals('Only eight players in lineup')
    expect(told(10)).equals('Only 10 players in lineup')
    const softball = ipride()
    expect(lineupCountMessage(0, softball)).equals('No players in lineup')
    expect(lineupCountMessage(9, softball)).equals(
      'Only nine players in lineup. The empty spot is an automatic out.'
    )
    expect(lineupCountMessage(8, softball)).equals(
      'Only eight players in lineup. The 2 empty spots are automatic outs.'
    )
    const session = game()
    const player = session.gameData.players[1]
    expect(
      defensiveRosterLabel({
        ...player,
        fullName: 'Mookie Betts',
        jersey: '00'
      })
    ).equals('#00 Mookie B')
    expect(
      defensiveRosterLabel({
        ...player,
        fullName: '  Mike  Trout ',
        jersey: ''
      })
    ).equals('Mike T')
    expect(
      defensiveRosterLabel({ ...player, fullName: 'Shohei', jersey: '7' })
    ).equals('#7 Shohei')
    expect(
      defensiveRosterLabel({ ...player, fullName: '', jersey: '7' })
    ).equals('#7 ?')
    expect(
      defensiveRosterLabel({
        ...player,
        local: false,

        firstName: 'Cliff',
        lastName: 'Lee',
        fullName: 'Cliff L',
        jersey: '7'
      })
    ).equals('#7 Cliff L')
    expect(
      defensiveRosterLabel({
        ...player,
        local: false,

        firstName: undefined,
        lastName: undefined,
        fullName: 'Luis Ga',
        jersey: ''
      })
    ).equals('Luis Ga')
    const key = battingWarningKey(session)
    session.liveData.boxscore.teams.home.battingOrder = []
    expect(battingWarningKey(session)).equals(key)
    session.liveData.linescore.isTopInning = false
    expect(battingWarningKey(session)).not.equals(key)
  })
  it('preserves hydrated roster labels even when name parts remain', () => {
    const original = game()
    const ids = original.liveData.boxscore.teams.home.players.slice(0, 2)
    const rows = ids.map((id, index) => {
      const firstName = 'Luis'
      const lastName = index === 0 ? 'Garcia' : 'Gonzalez'
      original.gameData.players[id] = {
        ...original.gameData.players[id],
        local: false,

        firstName,
        lastName,
        fullName: `${firstName} ${lastName}`,
        jersey: ''
      }
      return asRosterEntry({
        userId: userIdOfGumbo(200 + index),
        gumboId: id,
        shortName: index === 0 ? 'Luis G' : 'L Gonzalez',
        ...(index === 0 ? {} : { nameFormat: 'initialLast' }),
        jersey: null,
        positions: [],
        isPlayer: true,
        role: 'member',
        section: 'player',
        staffRoles: [],
        inheritedFrom: null
      })
    })
    const shown = withRosterDetails(original, {
      [original.gameData.teams.home.id]: rows
    })
    expect(
      ids.map(id => defensiveRosterLabel(shown.gameData.players[id]))
    ).deep.equals(['Luis G', 'L Gonzalez'])
    expect(shown.gameData.players[ids[0]].lastName).equals('Garcia')
    expect(shown.gameData.players[ids[1]].lastName).equals('Gonzalez')
  })
  it('keeps the public label beside a roster name full only for its reader, and drops it when the roster does', function () {
    const original = game()
    const player = original.gameData.players[1]
    player.local = false
    player.fullName = 'Mookie B'
    const entry = asRosterEntry({
      userId: userIdOfGumbo(101),
      gumboId: 1,
      shortName: 'Mookie Betts',
      nameFormat: 'full',
      compactName: 'Mookie B',
      jersey: '50',
      positions: [],
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
    const shown = withRosterDetails(original, { [player.teamId]: [entry] })
    expect(shown.gameData.players[1]).include({
      fullName: 'Mookie Betts',
      nameFormat: 'full',
      compactName: 'Mookie B'
    })
    // The field draws the public label; the lineup the full one.
    expect(
      shortPlayerNames(Object.values(shown.gameData.players)).get(1)
    ).equals('Mookie B')
    expect(defensiveRosterLabel(shown.gameData.players[1])).equals(
      '#50 Mookie Betts'
    )
    expect(withRosterDetails(shown, { [player.teamId]: [entry] })).equals(shown)
    const { nameFormat: _f, compactName: _c, ...plain } = entry
    const public_ = withRosterDetails(shown, {
      [player.teamId]: [{ ...plain, shortName: 'Mookie B' }]
    })
    expect(public_.gameData.players[1].fullName).equals('Mookie B')
    expect(public_.gameData.players[1]).not.have.property('compactName')
    // A roster with no label keeps the game's, and the public one beside it.
    const unnamed = withRosterDetails(shown, {
      [player.teamId]: [{ ...plain, shortName: ' ', jersey: '5' }]
    })
    expect(unnamed.gameData.players[1]).include({
      fullName: 'Mookie Betts',
      compactName: 'Mookie B'
    })
  })
  it('displays current team jerseys without changing saved setup or placeholders', function () {
    const original = game()
    const player = original.gameData.players[1]
    player.local = false
    player.fullName = 'Mookie B'
    player.jersey = ''
    const before = JSON.stringify(original)
    const entry = asRosterEntry({
      userId: userIdOfGumbo(101),
      gumboId: 1,
      shortName: 'Mookie B',
      jersey: '00',
      positions: [],
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
    const otherTeam = original.gameData.teams.home.id
    expect(withRosterDetails(original, { [otherTeam]: [entry] })).equals(
      original
    )
    const shown = withRosterDetails(original, { [player.teamId]: [entry] })
    expect(defensiveRosterLabel(shown.gameData.players[1])).equals(
      '#00 Mookie B'
    )
    expect(shown.gameData.players[2]).equals(original.gameData.players[2])
    expect(shown.liveData).equals(original.liveData)
    expect(JSON.stringify(original)).equals(before)
    const withoutNumber = withRosterDetails(shown, {
      [player.teamId]: [{ ...entry, jersey: null }]
    })
    expect(defensiveRosterLabel(withoutNumber.gameData.players[1])).equals(
      'Mookie B'
    )
    expect(withRosterDetails(original, {})).equals(original)
  })
  it('uses all nine centered square placeholders with visible edge bounds', function () {
    const session = game()
    for (const slot of POSITIONS)
      session.liveData.boxscore.teams.home.defense[slot] = null
    const players = emptyDefensePlayers(session)
    expect(players.map(player => player.label)).deep.equals(POSITIONS)
    const camera = new PerspectiveCamera(43, 390 / 844, 0.1, 1000)
    camera.position.set(0, 100, 114)
    camera.lookAt(0, 0, -25)
    camera.updateMatrixWorld()
    for (const player of players) {
      const plate = projectPlayerLabel(player, camera, 390, 844)
      expect([
        plate.width,
        plate.height,
        plate.anchorX,
        plate.anchorY
      ]).deep.equals([48, 48, 0.5, 0.5])
      expect(plate.x).within(26, 364)
      expect(plate.y).within(26, 818)
      expect(plate.emptyPosition).equals(true)
    }
  })
  it('edits only at rest and keeps active-play interactions intact', function () {
    const state = initialScoringState(game())
    expect(setupEditable(state)).equals(true)
    expect(
      setupEditable({ ...state, session: { ...state.session, final: true } })
    ).equals(false)
    expect(setupEditable({ ...state, phase: 'awaitingBatter' })).equals(true)
    expect(setupEditable({ ...state, phase: 'locateFielder' })).equals(false)
    const begun = scoringReducer(state, { type: 'OUTCOME', outcome: 'Single' })
    expect(setupEditable(begun)).equals(false)
    expect(scoringReducer(begun, { type: 'ROSTER', draft: game() })).equals(
      begun
    )
  })
  it('persists a temporarily vacated pitcher, blocks pitching, restores setup and Undo', async function () {
    const initial = game()
    const store = memoryStore()
    const session = ScoringSession.start(store, 'g1', initial, {
      requireCurrentSetup: true
    })
    const pitcher = initial.liveData.boxscore.teams.home.defense.P!
    const moved = assignDefender(initial, 'C', pitcher)
    expect(
      session.apply({ type: 'lineup', kind: 'roster', setup: setupOf(moved) })
        .problems
    ).deep.equals([])
    expect(
      session.apply({ type: 'pitch', call: 'B' }).problems[0].message
    ).equals('Missing pitcher')
    await session.flush()
    const opened = await ScoringSession.open(store, 'g1', {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    })
    expect(missingDefense(opened.state)).deep.equals(['P'])
    const fixed = assignDefender(
      opened.state,
      'P',
      initial.liveData.boxscore.teams.home.defense.C!
    )
    expect(
      opened.apply({ type: 'lineup', kind: 'roster', setup: setupOf(fixed) })
        .problems
    ).deep.equals([])
    expect(opened.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    const screen = initialScoringState(initial)
    const next = scoringReducer(screen, { type: 'ROSTER', draft: moved })
    expect(scoringReducer(next, { type: 'UNDO' }).session).deep.equals(
      screen.session
    )
  })
  it('accepts zero current batting order safely and reopens an appearance after a batter is added', async function () {
    const initial = game()
    const setup = setupOf(initial)
    setup.sides.away.battingOrder = []
    const empty = applyAction(initial, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(empty.problems).deep.equals([])
    const pitched = applyAction(initial, { type: 'pitch', call: 'B' }).state
    expect(
      applyAction(pitched, { type: 'lineup', kind: 'roster', setup })
        .problems[0].message
    ).includes('Finish the at-bat')
    expect(empty.state.liveData.plays.currentPlay).equals(null)
    expect(
      applyAction(empty.state, { type: 'pitch', call: 'B' }).problems[0].message
    ).equals('No players in lineup')
    const store = memoryStore()
    const session = ScoringSession.start(store, 'g1', initial)
    session.apply({ type: 'lineup', kind: 'roster', setup })
    await session.flush()
    const reopened = await ScoringSession.open(store, 'g1', {
      gamePk: 'g1',
      teams: initial.gameData.teams,
      setup: setupOf(initial),
      rules: BASEBALL_GAME_RULES
    })
    expect(
      reopened.state.liveData.boxscore.teams.away.battingOrder
    ).deep.equals([])
    setup.sides.away.battingOrder = [1]
    const restored = applyAction(reopened.state, {
      type: 'lineup',
      kind: 'roster',
      setup
    })
    expect(restored.problems).deep.equals([])
    expect(restored.state.liveData.plays.currentPlay?.matchup.batter.id).equals(
      1
    )
    expect(
      applyAction(restored.state, { type: 'pitch', call: 'B' }).problems
    ).deep.equals([])
  })
  it('does not evaluate next-half readiness until that half becomes current', function () {
    const original = game()
    const draft = copyState(original)
    draft.liveData.boxscore.teams.home.battingOrder = []
    draft.liveData.boxscore.teams.away.defense.P = null
    const changed = applyAction(original, {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(draft)
    })
    expect(changed.problems).deep.equals([])
    expect(
      applyAction(changed.state, { type: 'pitch', call: 'B' }).problems
    ).deep.equals([])
    const half = applyAction(changed.state, {
      type: 'gameFlow',
      kind: 'endHalf'
    })
    expect(half.problems).deep.equals([])
    expect(missingDefense(half.state)).deep.equals(['P'])
    expect(
      applyAction(half.state, { type: 'pitch', call: 'B' }).problems[0].message
    ).equals('Missing pitcher')
  })
  it('preserves awaiting-batter state on defense-only edits and placeholder creation, including Undo', async function () {
    const initial = game()
    initial.liveData.boxscore.teams.away.battingOrder = [1]
    initial.liveData.linescore.offense.first = {
      id: 1,
      fullName: initial.gameData.players[1].fullName
    }
    initial.awaitingBatter = {
      teamId: initial.gameData.teams.away.id,
      dueIndex: 0,
      duePlayerId: 1
    }
    initial.liveData.plays.currentPlay = null
    initial.liveData.linescore.offense.batter = null
    const state = initialScoringState(initial)
    const draft = assignDefender(
      initial,
      'C',
      initial.liveData.boxscore.teams.home.defense.P!
    )
    await addPlaceholderPlayers(draft, 'home', 2, guestCreator())
    const next = scoringReducer(state, { type: 'ROSTER', draft })
    expect(next.phase).equals('awaitingBatter')
    expect(next.session.awaitingBatter).deep.equals(initial.awaitingBatter)
    expect(next.session.liveData.plays.currentPlay).equals(null)
    expect(next.session.liveData.boxscore.teams.home.players).has.length(11)
    expect(scoringReducer(next, { type: 'UNDO' }).session).deep.equals(initial)
    const unsafe = copyState(draft)
    unsafe.liveData.boxscore.teams.away.battingOrder.push(2)
    expect(
      applyAction(initial, {
        type: 'lineup',
        kind: 'roster',
        setup: setupOf(unsafe)
      }).problems
    ).has.length(1)
  })
})

describe('the sides a roster edit changed', function () {
  type Teams = ScoringSessionState['liveData']['boxscore']['teams']
  const edited = (
    change: (teams: Teams, draft: ScoringSessionState) => void
  ): ScoringSessionState => {
    const draft = game()
    change(draft.liveData.boxscore.teams, draft)
    return draft
  }

  it('counts a side’s order, defense, players and their details, and not its place in the order', function () {
    const opened = game()
    expect(changedSides(opened, game())).deep.equals([])
    const cases: Array<[ScoringSessionState, string[]]> = [
      [edited(teams => teams.away.battingOrder.reverse()), ['away']],
      [
        edited(teams => {
          teams.home.defense.C = null
        }),
        ['home']
      ],
      // Out and back in, and a short fielder put in and taken out, by hand.
      [
        edited(({ away: { defense } }) => {
          const { C: catcher } = defense
          delete defense.C
          defense.C = catcher
          defense.SF = null
        }),
        []
      ],
      [edited(teams => teams.away.players.pop()), ['away']],
      [
        edited((teams, draft) => {
          draft.gameData.players[teams.home.players[0]].jersey = '77'
        }),
        ['home']
      ],
      [
        edited(teams => {
          teams.away.battingIndex = 4
          teams.home.battingIndex = 2
        }),
        []
      ],
      [
        edited(teams => {
          teams.away.battingOrder.reverse()
          teams.home.battingOrder.pop()
        }),
        ['away', 'home']
      ]
    ]
    for (const [draft, sides] of cases)
      expect(changedSides(opened, draft)).deep.equals(sides)
  })

  it('counts an empty spot put in, moved or taken out, a short fielder, and a team at P', function () {
    const spots = (...at: number[]): ScoringSessionState =>
      edited(teams => {
        for (const slot of at)
          teams.home.battingOrder.splice(slot, 0, EMPTY_SPOT)
      })
    expect(changedSides(spots(), spots(9))).deep.equals(['home'])
    expect(changedSides(spots(9), spots(3))).deep.equals(['home'])
    expect(changedSides(spots(3, 9), spots(3))).deep.equals(['home'])
    expect(changedSides(spots(3, 9), spots(3, 9))).deep.equals([])
    const short = edited(teams => {
      teams.away.defense.SF = teams.away.players[0]
    })
    expect(changedSides(game(), short)).deep.equals(['away'])
    // The hosts field first, and the team pitching to itself is the fielding
    // one: their opponent’s side is as it was.
    expect(changedSides(game(), assignSelfPitch(game()))).deep.equals(['home'])
  })
})

describe('the sides an open roster edit holds', function () {
  const runner = { base: '1B' as const, player: 9 }

  it('holds a side it changed, and the side at bat for a staged runner or next batter', function () {
    const opened = game()
    expect(heldSides(opened, game())).deep.equals([])
    const home = game()
    home.liveData.boxscore.teams.home.battingOrder.reverse()
    expect(heldSides(opened, home)).deep.equals(['home'])
    // The visitors bat first.
    expect(heldSides(opened, game(), [runner])).deep.equals(['away'])
    expect(heldSides(opened, game(), [], 9)).deep.equals(['away'])
    expect(heldSides(opened, home, [runner], 9)).deep.equals(['away', 'home'])
    const away = game()
    away.liveData.boxscore.teams.away.battingOrder.reverse()
    expect(heldSides(opened, away, [runner])).deep.equals(['away'])
  })

  it('has every other side follow the game, in the draft and in what it is compared with', function () {
    const base = game()
    const draft = game()
    draft.liveData.boxscore.teams.away.battingOrder.reverse()
    const now = game()
    now.liveData.boxscore.teams.home.battingOrder.reverse()
    now.gameData.players[now.liveData.boxscore.teams.home.players[0]].jersey =
      '77'
    now.liveData.linescore.balls = 2
    const next = followedSides(draft, base, now, ['away'])!
    for (const session of [next.draft, next.base]) {
      expect(session.liveData.boxscore.teams.home).deep.equals(
        now.liveData.boxscore.teams.home
      )
      const [first] = now.liveData.boxscore.teams.home.players
      expect(session.gameData.players[first].jersey).equals('77')
      // The plays stay as the edit was opened over them.
      expect(session.liveData.linescore.balls).equals(0)
    }
    expect(next.draft.liveData.boxscore.teams.away).deep.equals(
      draft.liveData.boxscore.teams.away
    )
    expect(next.base.liveData.boxscore.teams.away).deep.equals(
      base.liveData.boxscore.teams.away
    )
    // Followed, there is nothing left to take.
    expect(followedSides(next.draft, next.base, now, ['away'])).equals(
      undefined
    )
    expect(followedSides(draft, base, now, ['away', 'home'])).equals(undefined)
  })

  it('takes a pitch for no lineup, and the next batter’s place for one, the same for the draft and its base', function () {
    const base = game()
    const draft = game()
    draft.liveData.boxscore.teams.away.battingOrder.reverse()
    const now = game()
    const hosts = now.liveData.boxscore.teams.home
    const pitcher = hosts.defense.P!
    hosts.pitchCounts[pitcher] = 1
    expect(followedSides(draft, base, now, ['away'])).equals(undefined)
    hosts.battingIndex = 1
    const next = followedSides(draft, base, now, ['away'])!
    for (const session of [next.draft, next.base])
      expect(session.liveData.boxscore.teams.home).deep.equals(hosts)
    expect(changedSides(next.base, next.draft)).deep.equals(['away'])
    // One of them at the game's lineup already, they still take one count.
    hosts.pitchCounts[pitcher] = 2
    hosts.battingOrder.reverse()
    const ahead = copyState(next.draft)
    ahead.liveData.boxscore.teams.home.battingOrder.reverse()
    const both = followedSides(ahead, next.base, now, ['away'])!
    for (const session of [both.draft, both.base])
      expect(session.liveData.boxscore.teams.home).deep.equals(hosts)
  })

  it('copies none of the plays to follow a side', function () {
    const base = game()
    const draft = game()
    const now = game()
    now.liveData.boxscore.teams.home.battingOrder.reverse()
    const next = followedSides(draft, base, now, ['away'])!
    expect(next.draft.liveData.plays).equals(draft.liveData.plays)
    expect(next.base.liveData.plays).equals(base.liveData.plays)
    expect(next.draft.liveData.boxscore.teams.home.battingOrder).not.equals(
      now.liveData.boxscore.teams.home.battingOrder
    )
  })

  it('brings another device’s empty spots and short fielder with the side they are on', function () {
    const draft = game()
    draft.liveData.boxscore.teams.away.battingOrder[8] = EMPTY_SPOT
    const now = game()
    const { home } = now.liveData.boxscore.teams
    home.defense.SF = home.battingOrder[8]
    home.battingOrder[8] = EMPTY_SPOT
    const next = followedSides(draft, game(), now, heldSides(game(), draft))!
    for (const session of [next.draft, next.base])
      expect(session.liveData.boxscore.teams.home).deep.equals(home)
    expect(changedSides(next.base, next.draft)).deep.equals(['away'])
    expect(next.draft.liveData.boxscore.teams.away).deep.equals(
      draft.liveData.boxscore.teams.away
    )
  })

  it('takes the rules the game has been given since, whoever holds a side', function () {
    const draft = game()
    draft.liveData.boxscore.teams.away.battingOrder.reverse()
    const now = game()
    now.gameData.rules = softballGame()
    for (const held of [['away'], ['away', 'home']] as const) {
      const next = followedSides(draft, game(), now, held)!
      expect(next.draft.gameData.rules).deep.equals(now.gameData.rules)
      expect(next.base.gameData.rules).deep.equals(now.gameData.rules)
      expect(setupOf(next.draft)).deep.equals(setupOf(draft))
      expect(setupOf(next.base)).deep.equals(setupOf(game()))
      // The same rules, read again, are nothing to take.
      now.gameData.rules = { ...now.gameData.rules }
      expect(followedSides(next.draft, next.base, now, held)).equals(undefined)
    }
  })

  it('leaves out of a side he holds what the game’s new rules do not allow, and keeps his change', function () {
    const softball = (): ScoringSessionState => {
      const state = game()
      state.gameData.rules = softballGame()
      const { away } = state.liveData.boxscore.teams
      away.battingOrder[8] = EMPTY_SPOT
      away.defense.SF = 9
      away.defense.P = SELF_PITCH_ID
      return state
    }
    const draft = softball()
    const order = draft.liveData.boxscore.teams.away.battingOrder
    ;[order[0], order[1]] = [order[1], order[0]]
    order.push(EMPTY_SPOT)
    const now = game()
    const { away } = now.liveData.boxscore.teams
    away.battingOrder.pop()
    away.defense.P = null
    const held = heldSides(softball(), draft)
    expect(held).deep.equals(['away'])
    const next = followedSides(draft, softball(), now, held)!
    const his = next.draft.liveData.boxscore.teams.away
    expect(his.battingOrder).deep.equals([2, 1, 3, 4, 5, 6, 7, 8])
    expect(his.defense).deep.equals(away.defense)
    // Nobody else changed the side: a save of it warns of nothing.
    expect(sideChangedSince(next.base, now, 'away')).equals(false)
    expect(changedSides(next.base, next.draft)).deep.equals(['away'])
  })
})

describe('a side somebody else changed', function () {
  type Teams = ScoringSessionState['liveData']['boxscore']['teams']
  const SIDES = ['away', 'home'] as const
  const other = { away: 'home', home: 'away' } as const
  const edited = (
    change: (teams: Teams, state: ScoringSessionState) => void
  ): ScoringSessionState => {
    const state = game()
    change(state.liveData.boxscore.teams, state)
    return state
  }
  /** `side` changed between the two reads, and the other side did not. */
  const expectOnly = (
    base: ScoringSessionState,
    now: ScoringSessionState,
    side: 'away' | 'home',
    said: string
  ): void => {
    expect(sideChangedSince(base, now, side), said).equals(true)
    expect(sideChangedSince(base, now, other[side]), said).equals(false)
  }
  const expectNeither = (
    base: ScoringSessionState,
    now: ScoringSessionState,
    said: string
  ): void => {
    for (const side of SIDES)
      expect(sideChangedSince(base, now, side), `${said}, ${side}`).equals(
        false
      )
  }

  it('is changed by its order, its defense and a player gone from it', function () {
    for (const side of SIDES) {
      expectOnly(
        game(),
        edited(teams => teams[side].battingOrder.reverse()),
        side,
        'order'
      )
      expectOnly(
        game(),
        edited(teams => {
          const { defense } = teams[side]
          ;[defense.SS, defense.C] = [defense.C, defense.SS]
        }),
        side,
        'defense'
      )
      expectOnly(
        edited((teams, state) => {
          const [first] = teams[side].players
          state.gameData.players[987651] = {
            ...state.gameData.players[first],
            id: 987651
          }
          teams[side].players.push(987651)
        }),
        game(),
        side,
        'gone'
      )
    }
  })

  it('is changed by an empty spot put in, moved or taken out, its short fielder, and the team at P', function () {
    for (const side of SIDES) {
      const spots = (...at: number[]): ScoringSessionState =>
        edited(teams => {
          for (const slot of at)
            teams[side].battingOrder.splice(slot, 0, EMPTY_SPOT)
        })
      expectOnly(spots(), spots(9), side, 'put in')
      expectOnly(spots(9), spots(3), side, 'moved')
      expectOnly(spots(9), spots(), side, 'taken out')
      expectNeither(spots(3, 9), spots(3, 9), 'the same spots')
      const short = (id: number | null): ScoringSessionState =>
        edited(teams => {
          teams[side].defense.SF = id
        })
      expectOnly(short(null), short(1), side, 'short fielder')
      // Rules with ten fielders leave the tenth empty: nobody put him there.
      expectNeither(game(), short(null), 'ten fielders')
      expectOnly(
        game(),
        edited(teams => {
          teams[side].defense.P = SELF_PITCH_ID
        }),
        side,
        'pitching to itself'
      )
    }
  })

  it('is not changed by a player only added to it, and is by one given a place', function () {
    for (const side of SIDES) {
      const add = (teams: Teams, state: ScoringSessionState): void => {
        state.gameData.players[987651] = {
          ...state.gameData.players[teams[side].players[0]],
          id: 987651
        }
        teams[side].players.push(987651)
      }
      expectNeither(game(), edited(add), 'added')
      expectOnly(
        game(),
        edited((teams, state) => {
          add(teams, state)
          teams[side].battingOrder.push(987651)
        }),
        side,
        'batting'
      )
      expectOnly(
        game(),
        edited((teams, state) => {
          add(teams, state)
          teams[side].defense.RF = 987651
        }),
        side,
        'fielding'
      )
    }
  })

  it('counts a game-only player’s jersey, hands and positions, and not a roster player’s', function () {
    const details: Array<Partial<ScoringPlayer>> = [
      { jersey: '77' },
      { bats: 'switch' },
      { throws: 'left' },
      { positions: ['SS', 'C'] }
    ]
    for (const side of SIDES)
      for (const local of [true, false])
        for (const detail of details) {
          const having = (more: Partial<ScoringPlayer>): ScoringSessionState =>
            edited((teams, state) => {
              Object.assign(state.gameData.players[teams[side].players[0]], {
                bats: 'right',
                throws: 'right',
                positions: ['SS'],
                ...more,
                local
              })
            })
          const said = `${JSON.stringify(detail)} ${local ? 'local' : 'roster'}`
          if (local) expectOnly(having({}), having(detail), side, said)
          else expectNeither(having({}), having(detail), said)
        }
    const places = (positions: Position[]): ScoringSessionState =>
      edited((teams, state) => {
        Object.assign(state.gameData.players[teams.away.players[0]], {
          positions,
          local: true
        })
      })
    expectNeither(places(['SS', 'C']), places(['C', 'SS']), 'their order')
  })

  it('is not changed by a player’s name, or by his place among the players', function () {
    expectNeither(
      game(),
      edited((teams, state) => {
        for (const side of SIDES) teams[side].players.reverse()
        for (const player of Object.values(state.gameData.players))
          Object.assign(player, {
            fullName: 'Mookie Betts',
            firstName: 'Mookie',
            lastName: 'Betts',
            nameFormat: 'full',
            compactName: 'Mookie B',
            compactFormat: 'full'
          })
      }),
      'names'
    )
  })

  it('is not changed by pitches, a finished play or a new half', function () {
    let state = game()
    const seen = [state]
    const play = (action: ScoringAction): void => {
      state = applyStoredAction(state, action).state
      seen.push(state)
    }
    play({ type: 'pitch', call: 'B' })
    for (let ball = 0; ball < 3; ball++) play({ type: 'pitch', call: 'B' })
    play({ type: 'gameFlow', kind: 'closePlay' })
    play({ type: 'gameFlow', kind: 'endHalf' })
    expect(state.liveData.plays.allPlays.length).greaterThan(0)
    expect(state.liveData.linescore.isTopInning).equals(false)
    for (const now of seen) expectNeither(game(), now, 'plays')
  })

  it('is changed by its pinch runners, by who they are and not how they are named', function () {
    /** The visitors’ leadoff batter walked, and `runner` ran for him. */
    const ran = (
      runner?: number,
      name = 'Mookie Betts'
    ): ScoringSessionState => {
      let state = game()
      const add = 9
      state.liveData.boxscore.teams.away.battingOrder =
        state.liveData.boxscore.teams.away.battingOrder.filter(id => id < 7)
      state.gameData.players[add].fullName = name
      state.gameData.players[8].fullName = name
      const play = (action: ScoringAction): void => {
        const applied = applyStoredAction(state, action)
        expect(applied.problems).deep.equals([])
        state = applied.state
      }
      for (let ball = 0; ball < 4; ball++) play({ type: 'pitch', call: 'B' })
      play({ type: 'gameFlow', kind: 'closePlay' })
      if (runner != null)
        play({
          type: 'lineup',
          kind: 'runner',
          side: 'away',
          base: '1B',
          player: runner
        })
      return state
    }
    expectOnly(ran(), ran(9), 'away', 'a runner')
    expectOnly(ran(8), ran(9), 'away', 'another runner')
    expectNeither(ran(9), ran(9, 'Shohei Ohtani'), 'his name')
  })

  it('is changed when the wait for its batter ends', function () {
    const waiting = (): ScoringSessionState =>
      edited((_teams, state) => {
        state.awaitingBatter = {
          teamId: state.gameData.teams.away.id,
          duePlayerId: 1
        } as unknown as ScoringSessionState['awaitingBatter']
      })
    expectOnly(waiting(), game(), 'away', 'chosen')
    expectNeither(waiting(), waiting(), 'still waiting')
    expectNeither(game(), waiting(), 'a wait begun')
  })

  it('is changed by a lineup held until the play ends that names it, and not by its names', function () {
    type Held = NonNullable<ScoringSessionState['deferredLineups']>[number]
    const holding = (
      more: Partial<Held>,
      change: (setup: ReturnType<typeof setupOf>) => void = () => undefined
    ): ScoringSessionState =>
      edited((_teams, state) => {
        const setup = setupOf(state)
        change(setup)
        const held: Held = { type: 'lineup', kind: 'roster', setup, ...more }
        state.deferredLineups = [held]
      })
    for (const side of SIDES) {
      expectOnly(game(), holding({ effectiveSides: [side] }), side, 'effective')
      expectOnly(game(), holding({ side }), side, 'named')
      expectOnly(holding({ side }), game(), side, 'applied')
      expectOnly(
        holding({ side }),
        holding({ side }, setup => setup.sides[side].battingOrder.reverse()),
        side,
        'another'
      )
      expectNeither(
        holding({ side }),
        holding({ side }, setup => {
          setup.tagOrder.reverse()
          setup.sides[side].players.reverse()
          for (const player of Object.values(setup.players))
            Object.assign(player, { firstName: 'Mookie', lastName: 'Betts' })
        }),
        'names'
      )
    }
    for (const side of SIDES) {
      expect(sideChangedSince(game(), holding({}), side)).equals(true)
      // One that names both sides, changed for one of them.
      expectOnly(
        holding({}),
        holding({}, setup => setup.sides[side].battingOrder.reverse()),
        side,
        'its own part'
      )
    }
  })
})

describe('a roster edit saved after another device changed the game', function () {
  /** The game with `side` changed: its order, a detail and a new player. */
  const changedBy = (
    side: 'away' | 'home',
    addedId: number
  ): ScoringSessionState => {
    const state = game()
    const team = state.liveData.boxscore.teams[side]
    const [first] = team.players
    state.gameData.players[addedId] = {
      ...state.gameData.players[first],
      id: addedId
    }
    state.gameData.players[first].jersey = String(addedId % 100)
    team.players.push(addedId)
    team.battingOrder = [addedId, ...team.battingOrder.slice(1).reverse()]
    team.battingIndex = 3
    state.meta.tagOrder.push(addedId)
    return state
  }

  it('takes the side he left alone whole, with its players and their details', function () {
    for (const [mine, theirs] of [
      ['away', 'home'],
      ['home', 'away']
    ] as const) {
      const draft = changedBy(mine, 987651)
      const now = changedBy(theirs, 987652)
      const saved = withUnchangedSidesFrom(draft, game(), now)
      const teams = saved.liveData.boxscore.teams
      expect(teams[mine]).deep.equals(draft.liveData.boxscore.teams[mine])
      expect(teams[theirs]).deep.equals(now.liveData.boxscore.teams[theirs])
      for (const id of teams[mine].players)
        expect(saved.gameData.players[id]).deep.equals(
          draft.gameData.players[id]
        )
      for (const id of teams[theirs].players)
        expect(saved.gameData.players[id]).deep.equals(now.gameData.players[id])
      expect(saved.meta.tagOrder).to.include.members([987651, 987652])
      expect(new Set(saved.meta.tagOrder).size).equals(
        saved.meta.tagOrder.length
      )
      // Neither the draft nor the game is written to.
      expect(draft).deep.equals(changedBy(mine, 987651))
      expect(now).deep.equals(changedBy(theirs, 987652))
    }
  })

  it('leaves out a player the other device took off the side', function () {
    const draft = game()
    draft.liveData.boxscore.teams.away.battingOrder.reverse()
    const now = game()
    const home = now.liveData.boxscore.teams.home
    const gone = home.players.pop()!
    home.battingOrder = home.battingOrder.filter(id => id !== gone)
    for (const position of POSITIONS)
      if (home.defense[position] === gone) home.defense[position] = null
    Reflect.deleteProperty(now.gameData.players, gone)
    now.meta.tagOrder = now.meta.tagOrder.filter(id => id !== gone)
    const saved = withUnchangedSidesFrom(draft, game(), now)
    expect(saved.liveData.boxscore.teams.home).deep.equals(home)
    expect(saved.gameData.players).not.to.have.property(String(gone))
    expect(saved.meta.tagOrder).not.includes(gone)
  })

  it('answers the draft itself when both sides are his, or nothing differs', function () {
    const both = changedBy('away', 987651)
    both.liveData.boxscore.teams.home.battingOrder.reverse()
    expect(
      withUnchangedSidesFrom(both, game(), changedBy('home', 987652))
    ).equals(both)
    const one = changedBy('away', 987651)
    expect(withUnchangedSidesFrom(one, game(), game())).equals(one)
  })
})

describe('a roster edit saved after a late side was filled', function () {
  /** The game with nobody batting, fielding or listed for the visitors. */
  const withoutAway = (): ScoringSessionState => {
    const state = game()
    const away = state.liveData.boxscore.teams.away
    for (const id of away.players)
      Reflect.deleteProperty(state.gameData.players, id)
    state.meta.tagOrder = state.meta.tagOrder.filter(
      id => !away.players.includes(id)
    )
    away.players = []
    away.battingOrder = []
    for (const position of POSITIONS) away.defense[position] = null
    return state
  }

  it('takes the filled side, and keeps the change to the other', function () {
    const opened = withoutAway()
    const draft = copyState(opened)
    draft.liveData.boxscore.teams.home.battingOrder.reverse()
    const now = game()
    const saved = withUnchangedSidesFrom(draft, opened, now)
    expect(saved.liveData.boxscore.teams.away).deep.equals(
      now.liveData.boxscore.teams.away
    )
    expect(saved.liveData.boxscore.teams.home).deep.equals(
      draft.liveData.boxscore.teams.home
    )
    for (const id of now.liveData.boxscore.teams.away.players) {
      expect(saved.gameData.players).to.have.property(String(id))
      expect(saved.meta.tagOrder).includes(id)
    }
    // Neither the draft nor the game is written to.
    expect(draft.liveData.boxscore.teams.away.battingOrder).deep.equals([])
    expect(now).deep.equals(game())
  })

  it('keeps a player the scorer added to the side', function () {
    const opened = withoutAway()
    const draft = copyState(opened)
    const now = game()
    const [first] = now.liveData.boxscore.teams.away.players
    const added = { ...now.gameData.players[first], id: 987654 }
    draft.gameData.players[added.id] = added
    draft.liveData.boxscore.teams.away.players.push(added.id)
    draft.meta.tagOrder.push(added.id)
    const saved = withUnchangedSidesFrom(draft, opened, now)
    expect(saved.liveData.boxscore.teams.away.players).deep.equals([
      ...now.liveData.boxscore.teams.away.players,
      added.id
    ])
    expect(saved.liveData.boxscore.teams.away.battingOrder).deep.equals(
      now.liveData.boxscore.teams.away.battingOrder
    )
    expect(saved.gameData.players[added.id]).deep.equals(added)
  })

  it('leaves a side the scorer set, emptied, or that is still empty', function () {
    const full = game()
    const empty = withoutAway()
    // Set by hand while the roster was late.
    const set = game()
    set.liveData.boxscore.teams.away.battingOrder.reverse()
    expect(withUnchangedSidesFrom(set, empty, full)).equals(set)
    // Set to an empty spot, which holds no player.
    const spot = withoutAway()
    spot.liveData.boxscore.teams.away.battingOrder = [EMPTY_SPOT]
    expect(withUnchangedSidesFrom(spot, empty, full)).equals(spot)
    // Emptied in the edit itself.
    expect(withUnchangedSidesFrom(empty, full, full)).equals(empty)
    // Nothing came.
    expect(withUnchangedSidesFrom(empty, empty, withoutAway())).equals(empty)
  })
})
describe('names drawn on the field', function () {
  const player = (
    id: number,
    fullName: string,
    parts?: { firstName: string; lastName: string }
  ): ScoringPlayer => ({
    id,

    teamId: 'home',
    fullName,
    firstName: parts?.firstName,
    lastName: parts?.lastName,
    jersey: '',
    bats: 'right',
    throws: 'right',
    positions: [],
    local: parts != null
  })

  it('draws a whole surname as a first name and last initial', function () {
    const names = shortPlayerNames([
      player(1, 'Alex Rivera', { firstName: 'Alex', lastName: 'Rivera' }),
      player(2, 'Daniel M')
    ])
    expect(names.get(1)).equals('Alex R')
    expect(names.get(2)).equals('Daniel M')
  })

  it('draws the public label of a player named in full only for this reader', function () {
    const names = shortPlayerNames([
      {
        ...player(1, 'Mookie Betts'),
        nameFormat: 'full',
        compactName: ' Mookie B '
      },
      player(2, 'Daniel M')
    ])
    expect(names.get(1)).equals('Mookie B')
    expect(names.get(2)).equals('Daniel M')
  })

  it('draws a typed player who shares a public label by that same label (Q7)', function () {
    const names = shortPlayerNames([
      {
        ...player(1, 'Mookie Betts'),
        nameFormat: 'full',
        compactName: 'Mookie B'
      },
      player(2, 'Mookie Bell', { firstName: 'Mookie', lastName: 'Bell' })
    ])
    expect(names.get(1)).equals('Mookie B')
    expect(names.get(2)).equals('Mookie B')
  })

  it('keeps an initial that already has its period', function () {
    expect(shortPlayerNames([player(1, 'Jordan K.')]).get(1)).equals(
      'Jordan K.'
    )
  })

  it('draws two players whose names share a short form the same', function () {
    const names = shortPlayerNames([
      player(1, 'Josh Smith', { firstName: 'Josh', lastName: 'Smith' }),
      player(2, 'Josh Staumont', { firstName: 'Josh', lastName: 'Staumont' })
    ])
    expect(names.get(1)).equals('Josh S')
    expect(names.get(2)).equals('Josh S')
  })
  it('waits only for a pitcher, and still draws every empty position to fill (U11)', function () {
    const session = game()
    const defense = session.liveData.boxscore.teams.home.defense
    for (const slot of POSITIONS) if (slot !== 'P') defense[slot] = null
    expect(missingDefense(session)).deep.equals([])
    expect(emptyPositions(session)).deep.equals(
      POSITIONS.filter(slot => slot !== 'P')
    )
    expect(emptyDefensePlayers(session).map(plate => plate.id)).deep.equals(
      POSITIONS.filter(slot => slot !== 'P').map(slot => `empty-${slot}`)
    )
    defense.P = null
    expect(missingDefense(session)).deep.equals(['P'])
    expect(emptyDefensePlayers(session)).has.length(9)
  })
  it('names a stand-in by the position whose plate was tapped', function () {
    expect(fielderRefOf({ id: 'defense-14', playerId: 14 })).equals(14)
    expect(fielderRefOf({ id: 'empty-SS' })).equals('SS')
    expect(fielderRefOf({ id: 'empty-1B', standIn: '1B' })).equals('1B')
    expect(fielderRefOf({ id: 'empty-DH' })).equals(undefined)
    expect(fielderRefOf({ id: 'offense-3', playerId: 3 })).equals(3)
  })
})
