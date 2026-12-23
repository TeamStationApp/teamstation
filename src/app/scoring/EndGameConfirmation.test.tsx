import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import type { GameState } from '../../common/scoring/state'
import { mount, press, text, unmount } from '../../test/gameFormDom'
import { game, runs, walk } from '../../test/scoringGames'
import { EndGameConfirmation } from './EndGameConfirmation'

const QUESTION = "This league plays until there's a winner. End it tied anyway?"

afterEach(unmount)

/** The game under its rules with `tiesAllowed` set as given. */
function under(state: GameState, tiesAllowed: boolean): GameState {
  const rules = state.gameData.rules
  return {
    ...state,
    gameData: {
      ...state.gameData,
      rules: { ...rules, rules: { ...rules.rules, tiesAllowed } }
    }
  }
}

/** Four walks: the bases loaded, then one forced home. */
function oneRunLead(): GameState {
  const state = walk(walk(walk(walk(game()))))
  expect(runs(state, 'away')).equals(1)
  expect(runs(state, 'home')).equals(0)
  return state
}

/** The game at the start of an inning, regulation after `regulationAfter`. */
function atInning(inning: number, regulationAfter: number | null): GameState {
  const state = under(game(), true)
  const { linescore } = state.liveData
  const { rules } = state.gameData
  return {
    ...state,
    gameData: {
      ...state.gameData,
      rules: { ...rules, rules: { ...rules.rules, regulationAfter } }
    },
    liveData: {
      ...state.liveData,
      linescore: { ...linescore, currentInning: inning }
    }
  }
}

async function sheet(session: GameState): Promise<() => number> {
  let confirmed = 0
  await mount(
    <EndGameConfirmation
      session={session}
      disabled={false}
      onConfirm={() => {
        confirmed++
      }}
    />
  )
  return () => confirmed
}

describe('the End Game sheet’s tie question', () => {
  it('asks first when a league that plays to a winner ends tied, and still ends it', async () => {
    const confirmed = await sheet(under(game(), false))
    expect(text()).includes(QUESTION)
    // Above the button: the question is read before the choice.
    expect(text().indexOf(QUESTION)).lessThan(
      text().indexOf('Confirm End Game')
    )
    await press('Confirm End Game')
    expect(confirmed()).equals(1)
  })

  it('asks nothing when ties are allowed', async () => {
    await sheet(under(game(), true))
    expect(text()).includes('Confirm End Game')
    expect(text()).not.includes(QUESTION)
  })

  it('asks nothing when a side leads by a run', async () => {
    await sheet(under(oneRunLead(), false))
    expect(text()).includes('Visitors 1, Hosts 0')
    expect(text()).not.includes(QUESTION)
  })
})

describe('the End Game sheet’s regulation text', () => {
  it('says whether the game has gone the length its rules ask', async () => {
    await sheet(atInning(5, 5))
    expect(text()).includes('Not yet a regulation game.')
    await unmount()
    await sheet(atInning(6, 5))
    expect(text()).includes('Regulation game.')
  })

  it('says nothing where the rules set no such length', async () => {
    await sheet(atInning(6, null))
    expect(text()).not.match(/regulation/i)
  })
})
