import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asRosterEntry, type RosterEntry } from '../../common/api'
import { EMPTY_SPOT, SELF_PITCH_ID } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { softballGame } from '../../test/softballRules'
import { createDevelopmentSession } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import { decodeLineupQr, encodeLineupQr } from './lineupQrCodec'
import { lineupQrOf } from './lineupQrExport'
import { packGameId, packPlayerId, packTeamId, unpackId } from './lineupQrIds'
import { applyLineupQr } from './lineupQrImport'
import { addPlayerDraft, emptyPlayerDraft } from './playerDraft'
import type { Position, ScoringSessionState } from './scoringTypes'

const PEOPLE = [
  ['Mookie', 'Betts', '1'],
  ['Mike', 'Trout', '2'],
  ['Shohei', 'Ohtani', '3'],
  ['Aaron', 'Judge', '4'],
  ['Bryce', 'Harper', '5'],
  ['Freddie', 'Freeman', '6'],
  ['Francisco', 'Lindor', '7'],
  ['Juan', 'Soto', '12'],
  ['Bobby', 'Witt', '99'],
  ['Julio', 'Rodriguez', '100']
] as const
const ROSTER: RosterEntry[] = PEOPLE.map(([first, last, jersey], k) =>
  asRosterEntry({
    userId: userIdOfGumbo(100 + k),
    gumboId: 100 + k,
    shortName: `${first} ${last[0]}`,
    jersey,
    bats: null,
    throws: null,
    positions: [],
    isPlayer: true,
    role: 'member',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null
  })
)
/** All ten bat; P C 1B 2B SS 3B LF CF RF are the first nine. */
const session = (): ScoringSessionState =>
  createDevelopmentSession(gameFixture, ROSTER, [])
const codes = (state: ScoringSessionState): number[] =>
  lineupQrOf(state, 'away').h.map(player => player.p)

describe('lineup QR export', function () {
  it('gives each batter the code of his place on the field', function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    team.battingOrder = team.battingOrder.slice(0, 9)
    expect(codes(state)).deep.equals([4, 5, 1, 2, 10, 3, 7, 6, 8])
    const lineup = lineupQrOf(state, 'away')
    expect(lineup.n).deep.equals([])
    expect(lineup.h[0]).deep.include({ f: 'Mookie', l: 'B', n: '1' })
  })

  it('makes a batter with no place the DH of a fielder who does not bat', function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    // The pitcher (Mookie) leaves the order; Julio bats with no place.
    team.battingOrder = team.battingOrder.slice(1)
    const lineup = lineupQrOf(state, 'away')
    expect(lineup.h.map(player => player.p).at(-1)).equals(12)
    expect(lineup.n.map(player => [player.f, player.p])).deep.equals([
      ['Mookie', 104]
    ])
  })

  it('makes the batters with no place EHs when nobody fields without batting', function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    team.defense.RF = null
    expect(codes(state).slice(-2)).deep.equals([11, 11])
  })

  it('names one DH per fielder who does not bat, then EHs', function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    team.battingOrder = team.battingOrder.slice(1)
    team.defense.RF = null
    // Bobby (was RF) and Julio bat with no place; Mookie pitches only.
    expect(codes(state).slice(-2)).deep.equals([12, 11])
  })

  it('leaves the bench out', function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    team.battingOrder = team.battingOrder.slice(0, 9)
    const lineup = lineupQrOf(state, 'away')
    const names = [...lineup.h, ...lineup.n].map(player => player.f)
    expect(names).not.includes('Julio')
    expect(names).has.length(9)
  })

  it('packs each id by its kind', function () {
    const state = session()
    const local = addPlayerDraft(
      state,
      'away',
      {
        ...emptyPlayerDraft(),
        firstName: 'Corey',
        lastName: 'Seager',
        jersey: '5'
      },
      900
    )
    const team = state.liveData.boxscore.teams.away
    team.battingOrder = [team.battingOrder[0], local]
    const lineup = lineupQrOf(state, 'away')
    expect(lineup.t).equals(packTeamId('away'))
    expect(lineup.e).equals(packGameId(state.gamePk))
    expect(lineup.h[0].i).equals(packPlayerId(team.battingOrder[0]))
    expect(lineup.h[1].i).equals(packPlayerId(900))
    expect(unpackId(lineup.h[1].i)).deep.equals({
      kind: 'player',
      payload: 900n
    })
  })

  it('splits a full name with no parts at its last space', function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    const id = team.battingOrder[0]
    Object.assign(state.gameData.players[id], {
      fullName: 'Elly De La Cruz',
      firstName: undefined,
      lastName: undefined,
      jersey: ' 44 '
    })
    state.gameData.players[team.battingOrder[1]].fullName = 'Ichiro'
    const [first, second] = lineupQrOf(state, 'away').h
    expect(first).deep.include({ f: 'Elly De La', l: 'Cruz', n: '44' })
    expect(second).deep.include({ f: 'Ichiro', l: '' })
  })

  it('tells GameChanger the public label of a player named in full only for this reader', function () {
    const state = session()
    const id = state.liveData.boxscore.teams.away.battingOrder[0]
    Object.assign(state.gameData.players[id], {
      fullName: 'Mookie Betts',
      firstName: undefined,
      lastName: undefined,
      nameFormat: 'full',
      compactName: 'Mookie B'
    })
    expect(lineupQrOf(state, 'away').h[0]).deep.include({
      f: 'Mookie',
      l: 'B'
    })
  })

  it('tells GameChanger the public label over full parts a player added in full holds', function () {
    const state = session()
    const [first, second] = state.liveData.boxscore.teams.away.battingOrder
    // Added from a candidate this reader reads in full: full parts beside it.
    Object.assign(state.gameData.players[first], {
      fullName: 'Cliff Lee',
      firstName: 'Cliff',
      lastName: 'Lee',
      nameFormat: 'full',
      compactName: 'Cliff L'
    })
    Object.assign(state.gameData.players[second], {
      fullName: 'Corey Seager',
      firstName: 'Corey',
      lastName: 'Seager',
      nameFormat: 'full',
      compactName: 'C Seager',
      compactFormat: 'initialLast'
    })
    const [lee, seager] = lineupQrOf(state, 'away').h
    expect(lee).deep.include({ f: 'Cliff', l: 'L' })
    expect(seager).deep.include({ f: 'C', l: 'Seager' })
  })

  it('shares an empty side as an empty lineup', function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    team.battingOrder = []
    for (const position of Object.keys(team.defense) as Position[])
      team.defense[position] = null
    const lineup = lineupQrOf(state, 'away')
    expect(lineup.h).deep.equals([])
    expect(lineup.n).deep.equals([])
  })

  it('reads back into another side as the same order and places', async function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    team.battingOrder = team.battingOrder.slice(1)
    const scanned = decodeLineupQr(encodeLineupQr(lineupQrOf(state, 'away')))
    const home = state.liveData.boxscore.teams.home
    home.players = []
    home.battingOrder = []
    for (const position of Object.keys(home.defense) as Position[])
      home.defense[position] = null
    let guest = 1000
    const { draft, benched } = await applyLineupQr(
      state,
      'home',
      scanned,
      [],
      async (_side, player) =>
        asRosterEntry({
          ...ROSTER[0],
          userId: userIdOfGumbo(guest),
          gumboId: guest++,
          shortName: player.firstName
        })
    )
    expect(benched).deep.equals([])
    const name = (id: number): string => draft.gameData.players[id].fullName
    const away = draft.liveData.boxscore.teams.away
    const back = draft.liveData.boxscore.teams.home
    expect(back.battingOrder.map(name)).deep.equals(
      away.battingOrder.map(id => {
        const { firstName, lastName } = draft.gameData.players[id]
        return firstName == null ? name(id) : `${firstName} ${lastName}`
      })
    )
    for (const position of Object.keys(away.defense) as Position[])
      expect(back.defense[position] == null).equals(
        away.defense[position] == null
      )
    expect(back.players).has.length(10)
  })
})

describe('a team pitching to itself in a lineup QR code', function () {
  it('is left out of a shared code, and a scanned pitcher replaces it with nobody benched', async function () {
    const state = session()
    const team = state.liveData.boxscore.teams.away
    const pitcher = team.defense.P!
    const lineup = lineupQrOf(state, 'away')
    team.defense.P = SELF_PITCH_ID
    const shared = lineupQrOf(state, 'away')
    expect(shared.h).has.length(team.battingOrder.length)
    expect(shared.n).deep.equals([])
    expect(shared.h.map(player => player.p)).not.includes(4)
    const scan = await applyLineupQr(state, 'away', lineup, ROSTER, undefined)
    expect(scan.draft.liveData.boxscore.teams.away.defense.P).equals(pitcher)
    expect(scan.benched).deep.equals([])
  })
  it('goes on through a scanned code that names no pitcher', async function () {
    const state = session()
    state.liveData.boxscore.teams.away.defense.P = SELF_PITCH_ID
    const shared = decodeLineupQr(encodeLineupQr(lineupQrOf(state, 'away')))
    const scan = await applyLineupQr(state, 'away', shared, ROSTER, undefined)
    expect(scan.draft.liveData.boxscore.teams.away.defense.P).equals(
      SELF_PITCH_ID
    )
  })
})

describe('an empty spot in a lineup QR code', function () {
  const short = (missingBatter: 'out' | 'skipped'): ScoringSessionState => {
    const state = session()
    state.gameData.rules = softballGame({ missingBatter, fielders: 9 })
    return state
  }
  it('comes back as one where the rules take an automatic out, and closes up elsewhere', async function () {
    const state = short('out')
    const team = state.liveData.boxscore.teams.away
    const [first, , third] = team.battingOrder
    team.battingOrder = [first, EMPTY_SPOT, third, EMPTY_SPOT]
    const lineup = decodeLineupQr(encodeLineupQr(lineupQrOf(state, 'away')))
    expect(lineup.h.map(player => player.f)).deep.equals([
      'Mookie',
      'Empty',
      'Shohei',
      'Empty'
    ])
    const back = await applyLineupQr(state, 'away', lineup, ROSTER, undefined)
    expect(back.draft.liveData.boxscore.teams.away.battingOrder).deep.equals(
      team.battingOrder
    )
    expect(back.added).deep.equals([])
    // A lineup it is read over keeps nobody in an empty spot.
    const over = await applyLineupQr(
      short('out'),
      'away',
      lineup,
      ROSTER,
      undefined
    )
    expect(
      over.draft.liveData.boxscore.teams.away.battingOrder.slice(0, 4)
    ).deep.equals(team.battingOrder)
    const closed = await applyLineupQr(
      short('skipped'),
      'away',
      lineup,
      ROSTER,
      undefined
    )
    expect(
      closed.draft.liveData.boxscore.teams.away.battingOrder.slice(0, 2)
    ).deep.equals([first, third])
    expect(closed.draft.liveData.boxscore.teams.away.battingOrder).not.includes(
      EMPTY_SPOT
    )
  })
})
