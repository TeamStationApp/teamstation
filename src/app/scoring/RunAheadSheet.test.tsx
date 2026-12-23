import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import type { GameState } from '../../common/scoring/state'
import { mount, press, text, unmount } from '../../test/gameFormDom'
import { game } from '../../test/scoringGames'
import { runAheadSentence, RunAheadSheet } from './RunAheadSheet'

const step = { afterInning: 5, lead: 10 }

function score(away: number, home: number): GameState {
  const state = game()
  state.liveData.linescore.teams.away.runs = away
  state.liveData.linescore.teams.home.runs = home
  return state
}

describe('the run-ahead question', () => {
  afterEach(unmount)

  it('names the side ahead, its lead and the step it meets', () => {
    expect(runAheadSentence(score(12, 1), step)).equals(
      'Visitors lead by 11. The run-ahead rule ends the game at a lead of 10 after 5 innings.'
    )
    expect(runAheadSentence(score(0, 10), step)).match(/^Hosts lead by 10\./)
  })

  it('ends the game, plays on, or is put away', async () => {
    const said: string[] = []
    await mount(
      <RunAheadSheet
        session={score(12, 1)}
        step={step}
        onEndGame={() => said.push('end')}
        onPlayOn={() => said.push('on')}
        onCancel={() => said.push('later')}
      />
    )
    expect(text()).includes('Run-ahead rule')
    await press('Play On')
    await press('End Game')
    await press('Cancel')
    expect(said).deep.equals(['on', 'end', 'later'])
  })
})
