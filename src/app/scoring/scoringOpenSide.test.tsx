import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  type GameDetail,
  type GameLineupsResponse,
  type SaveLineupsBody,
  TeamStationClient
} from '../../common/api'
import { ScoringSession } from '../../common/scoring/session'
import { scoringRoster, scoringSession } from '../../test/scoringSession'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { ScoringScreen } from './ScoringScreen'
import { memoryStore } from './scoringSource'

// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext

async function settle(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const button = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"][role="button"]`)
async function click(label: string): Promise<void> {
  const found = button(label)
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
  })
  await settle()
}
async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await settle(10)
  }
  throw new Error(`Timed out waiting for ${what}`)
}
const shown = (): string => document.body.textContent ?? ''

/** The scoring screen of a game whose away side is still open (TBD). */
describe('scoring a game whose team is TBD', function () {
  let root: Root | undefined
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    HTMLCanvasElement.prototype.getContext = getContext
  })

  it('shows the gate in place of scoring, and opens scoring once Score against TBD fills the side', async function () {
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const live = ScoringSession.start(
      memoryStore(),
      'g1',
      scoringSession(gameFixture)
    )
    const open: GameDetail = {
      ...gameFixture,
      awayTeamId: null,
      awayTeamName: 'TBD'
    }
    let filled = false
    const saved: SaveLineupsBody[] = []
    const opened: string[] = []
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => (filled ? gameFixture : open)
    client.roster = async teamId => scoringRoster(teamId === 'away' ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    client.saveLineups = async (_gameId, body) => {
      saved.push(body)
      filled = true
      return { digest: 'd2' } as unknown as GameLineupsResponse
    }
    const events: string[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            userId={21}
            onExit={() => events.push('exit')}
            onOpenGameSettings={() => events.push('settings')}
            source={{
              persistent: false,
              open: async game => {
                opened.push(String(game.awayTeamId))
                return live
              }
            }}
          />
        </ThemeProvider>
      )
    })
    await waitFor(() => shown().includes('The opponent is TBD'), 'the gate')
    expect(shown()).includes(
      'Choose the team in Game Settings before you score.'
    )
    expect(shown()).not.includes('Unable to load scoring.')
    expect(opened).deep.equals([])
    await click('Choose team')
    await click('Cancel')
    expect(events).deep.equals(['settings', 'exit'])
    expect(saved).deep.equals([])
    await click('Score against TBD')
    await waitFor(() => opened.length > 0, 'scoring to open')
    expect(saved.map(body => body.side)).deep.equals(['away'])
    expect(opened).deep.equals(['away'])
    await waitFor(
      () => !shown().includes('The opponent is TBD'),
      'the gate to go'
    )
  })
})
