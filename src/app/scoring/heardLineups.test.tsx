import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { LineupChange } from '../../common/scoring/lineupHistory'
import { lineupIn } from '../../common/scoring/startingSetup'
import {
  copyState,
  EMPTY_SPOT,
  type GameState,
  SELF_PITCH_ID,
  type Side
} from '../../common/scoring/state'
import { mount, unmount } from '../../test/gameFormDom'
import { scoringSession } from '../../test/scoringSession'
import { lineupKey, sideHeard, useTeamTaken } from './heardLineups'
import { gameFixture } from './isUnscoredGame.test'
import type { HeardLineups, RosterLineups } from './rosterLive'

const SIDES = ['away', 'home'] as const
const game = (): GameState => scoringSession(gameFixture)
const swapped = (side: Side, from = game()): GameState => {
  const next = copyState(from)
  const order = next.liveData.boxscore.teams[side].battingOrder
  ;[order[0], order[1]] = [order[1], order[0]]
  return next
}
/** The server's lineups of `state`, or of a game nobody has saved. */
function lineups(
  state: GameState | null,
  more: Partial<RosterLineups['away']> = {}
): RosterLineups {
  const side = (which: Side): RosterLineups['away'] => ({
    teamId: which,
    teamName: which,
    start: null,
    changes: [],
    current: state == null ? null : lineupIn(state, which),
    unshown: null,
    ...more
  })
  return { away: side('away'), home: side('home'), digest: 'd' }
}
const substitution: LineupChange = {
  atBatIndex: 1,
  inning: 1,
  half: 'top',
  side: 'away',
  eventType: 'offensive_substitution',
  player: { gumboId: 2, name: 'Mookie Betts', jersey: '2' },
  position: 'PH',
  battingOrder: '101',
  replaced: { gumboId: 1, name: 'Will Smith', jersey: '1' },
  description: ''
}

describe('whose lineup another device changed, as it was heard', function () {
  /** What is said of each side, away first. */
  const said = (
    was: RosterLineups | undefined,
    now: RosterLineups,
    base = game()
  ): Array<boolean | undefined> =>
    SIDES.map(side => sideHeard({ was, now }, base, side))

  it('tells the team changed from the one left alone', function () {
    const before = lineups(game())
    expect(said(before, lineups(swapped('home')))).deep.equals([false, true])
    expect(said(before, lineups(swapped('away')))).deep.equals([true, false])
  })

  it('tells them of the game’s first save', function () {
    const none = lineups(null)
    expect(said(none, lineups(swapped('home')))).deep.equals([false, true])
    expect(said(none, none)).deep.equals([false, false])
  })

  it('counts a team heard as the edit has it as unchanged, and one the server had before', function () {
    const mine = swapped('away')
    // This device's own save, heard back.
    expect(said(lineups(game()), lineups(mine), mine)).deep.equals([
      false,
      false
    ])
    // The server has not this device's order yet.
    expect(said(lineups(game()), lineups(game()), mine)).deep.equals([
      false,
      false
    ])
  })

  it('tells an empty spot, a short fielder and a team pitching to itself from the lineup without', function () {
    const having = (
      change: (team: GameState['liveData']['boxscore']['teams'][Side]) => void
    ): GameState => {
      const state = game()
      change(state.liveData.boxscore.teams.home)
      return state
    }
    for (const state of [
      having(team => team.battingOrder.push(EMPTY_SPOT)),
      having(team => {
        team.defense.SF = 10
      }),
      having(team => {
        team.defense.P = SELF_PITCH_ID
      })
    ]) {
      expect(said(lineups(game()), lineups(state))).deep.equals([false, true])
      expect(said(lineups(state), lineups(game()), state)).deep.equals([
        false,
        true
      ])
      expect(said(lineups(state), lineups(state), state)).deep.equals([
        false,
        false
      ])
    }
    // A tenth position nobody plays is no change, named or not.
    const ten = having(team => {
      team.defense.SF = null
    })
    expect(said(lineups(game()), lineups(ten))).deep.equals([false, false])
    // A placeholder with no name yet bats; an empty spot does not.
    const unnamed = { gumboId: null, name: '', jersey: '' }
    expect(lineupKey({ batters: [unnamed], defense: {} })).not.equals(
      lineupKey({ batters: [{ ...unnamed, empty: true }], defense: {} })
    )
  })

  it('counts a substitution announced, whatever else it was', function () {
    const now = lineups(swapped('away'), { changes: [substitution] })
    expect(said(lineups(swapped('away')), now)).deep.equals([true, false])
  })

  it('cannot tell without the lineups before, what no lineup shows, or what names no team', function () {
    const now = lineups(swapped('home'))
    const unknown = [undefined, undefined]
    expect(said(undefined, now)).deep.equals(unknown)
    const named: Partial<RosterLineups> = lineups(swapped('home'))
    delete named.away
    delete named.home
    expect(said(lineups(game()), named as RosterLineups)).deep.equals(unknown)
    expect(said(lineups(game()), lineups(null))).deep.equals(unknown)
    const other = lineups(game(), { unshown: 'other' })
    expect(said(lineups(game()), other)).deep.equals(unknown)
    const older = lineups(game(), { unshown: undefined })
    expect(said(older, older)).deep.equals(unknown)
  })
})

describe('whether an open roster edit would overwrite another device’s change', function () {
  afterEach(async () => {
    await unmount()
  })
  type Asked = Parameters<typeof useTeamTaken>[0]
  let taken: boolean | undefined
  let ask: (next: Partial<Asked>) => Promise<void>
  async function open(first: Asked): Promise<void> {
    function Screen(): React.ReactElement {
      const [asked, setAsked] = React.useState(first)
      ask = async next => {
        await act(async () => {
          setAsked(held => ({ ...held, ...next }))
        })
      }
      taken = useTeamTaken(asked)
      return <></>
    }
    await mount(<Screen />)
  }
  const edit = (base = game()): NonNullable<Asked['edit']> => ({
    base,
    draft: swapped('away', base),
    side: 'away',
    mode: 'lineup'
  })
  const heard = (now: RosterLineups, was?: RosterLineups): HeardLineups => ({
    was,
    now
  })

  it('counts a change that cannot be told apart once its read is held up, until it is read', async function () {
    await open({
      heard: undefined,
      readIn: false,
      heldUp: true,
      edit: edit(),
      session: game()
    })
    expect(taken, 'nothing heard').equals(false)
    await ask({ heard: heard(lineups(swapped('home'))), heldUp: false })
    expect(taken, 'its read on its way').equals(false)
    await ask({ heldUp: true })
    expect(taken, 'held up').equals(true)
    await ask({ readIn: true })
    expect(taken, 'read').equals(false)
    await ask({ edit: undefined })
    expect(taken, 'no edit').equals(false)
  })

  it('says at once whose team it was when what was heard tells', async function () {
    await open({
      heard: heard(lineups(swapped('away')), lineups(game())),
      readIn: false,
      heldUp: false,
      edit: edit(),
      session: game()
    })
    expect(taken).equals(true)
    await ask({
      heard: heard(lineups(swapped('home')), lineups(game())),
      heldUp: true
    })
    expect(taken).equals(false)
  })

  it('looks through the plays once for an edit, and not as its list scrolls', async function () {
    const session = game()
    let looks = 0
    const { allPlays } = session.liveData.plays
    Object.defineProperty(session.liveData.plays, 'allPlays', {
      get: () => {
        looks++
        return allPlays
      }
    })
    const edited = edit()
    await open({
      heard: heard(lineups(swapped('home')), lineups(game())),
      readIn: true,
      heldUp: false,
      edit: edited,
      session
    })
    expect(looks).greaterThan(0)
    looks = 0
    for (const away of [10, 20, 30])
      await ask({ edit: { ...edited, scrollOffsets: { away } } })
    expect(looks).equals(0)
    await ask({ edit: { ...edited, draft: swapped('away', edited.draft) } })
    await ask({ edit: { ...edited, draft: swapped('home', edited.draft) } })
    expect(looks).greaterThan(0)
  })
})
