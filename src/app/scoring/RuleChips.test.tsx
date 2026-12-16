import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import type { GamePlay, GameState } from '../../common/scoring/state'
import { scoringSession } from '../../test/scoringSession'
import { BaseballScreen } from '../field/BaseballScreen'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { RuleChips, ruleChips } from './RuleChips'

let root: Root | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})
async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

const TEAMS = { away: 'VISITORS', home: 'HOSTS' }
function limited(
  away: number | null,
  home: number | null,
  runs?: number
): GameState {
  const session = scoringSession(gameFixture)
  const rules = (
    limit: number | null
  ): (typeof PRESETS)['ipride.C']['rules'] => ({
    ...PRESETS['ipride.C'].rules,
    homeRunLimit: limit,
    runsPerHalfInning:
      runs == null ? null : { runs, innings: 'all', exemptLastAndExtra: false }
  })
  session.gameData.rules = rulesForGame({
    homeRules: { presetId: 'ipride.C', rules: rules(home) },
    awayRules: { presetId: 'ipride.C', rules: rules(away) },
    choices: { homeRuns: 'own' }
  })
  return session
}
const homeRun = (half: 'top' | 'bottom'): GamePlay =>
  ({
    about: { halfInning: half, inning: 1, isComplete: true },
    result: { eventType: 'home_run' },
    runners: [],
    source: {
      system: 'teamstation',
      teamstation: { homeRunKind: 'out-of-park' }
    }
  }) as unknown as GamePlay

describe('the rule chips', () => {
  it('counts each limited team’s home runs, away then home, and the capped half’s runs', () => {
    const state = limited(1, 2, 5)
    state.liveData.plays.allPlays.push(homeRun('bottom'))
    expect(ruleChips(state, TEAMS)).deep.equals([
      'VISITORS HR 0/1',
      'HOSTS HR 1/2',
      'Runs 0/5'
    ])
    expect(ruleChips(limited(null, 3), TEAMS)).deep.equals(['HOSTS HR 0/3'])
  })

  it('has none for Baseball', async () => {
    const state = scoringSession(gameFixture)
    expect(ruleChips(state, TEAMS)).deep.equals([])
    await render(<RuleChips state={state} teams={TEAMS} />)
    expect(document.querySelector('[data-testid="ruleChips"]')).equals(null)
  })

  it('draws status pills that take no touch', async () => {
    await render(<RuleChips state={limited(1, 1)} teams={TEAMS} />)
    const row = document.querySelector<HTMLElement>(
      '[data-testid="ruleChips"]'
    )!
    expect(row.textContent).equals('VISITORS HR 0/1HOSTS HR 0/1')
    expect(getComputedStyle(row).pointerEvents).equals('none')
    expect(row.querySelector('[role="button"]')).equals(null)
  })

  it('sits under the board on the field, and is put away while the instruction toast is up', async () => {
    const state = limited(1, 1)
    const screen = (instruction?: string): React.ReactElement => (
      <BaseballScreen
        boxState={state}
        field={{
          players: [],
          selected: '',
          onSelect: () => undefined,
          view: 'home',
          zoom: 1
        }}
        onMenu={() => undefined}
        onUndo={() => undefined}
        onPitch={() => undefined}
        canPitch
        summary="Game"
        instruction={instruction}
        ruleChips={<RuleChips state={state} teams={TEAMS} />}
      />
    )
    await render(screen())
    const row = document.querySelector<HTMLElement>(
      '[data-testid="ruleChipsRow"]'
    )
    expect(row?.textContent).includes('VISITORS HR 0/1')
    // Under the board, which before it is measured stands 75 from the top.
    expect(Number.parseFloat(row!.style.top)).at.least(75)
    await render(screen('Tap where the ball landed'))
    expect(document.querySelector('[data-testid="ruleChipsRow"]')).equals(null)
  })
})
