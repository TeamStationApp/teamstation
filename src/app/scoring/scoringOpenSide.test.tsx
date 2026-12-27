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
import { cameIn, copyAround, frame, wentOut } from '../../test/motionDom'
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

  /** The scoring screen of the open game, once its sheet is up. */
  async function asked(): Promise<{
    client: TeamStationClient
    events: string[]
    saved: SaveLineupsBody[]
    opened: string[]
    /** Lets scoring open, once its side is filled. */
    open: () => void
    socket: { listeners: number }
  }> {
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const live = ScoringSession.start(
      memoryStore(),
      'g1',
      scoringSession(gameFixture)
    )
    const unfilled: GameDetail = {
      ...gameFixture,
      awayTeamId: null,
      awayTeamName: 'TBD'
    }
    const saved: SaveLineupsBody[] = []
    const opened: string[] = []
    const events: string[] = []
    const socket = { listeners: 0 }
    let open: () => void = () => undefined
    const opening = new Promise<void>(resolve => {
      open = resolve
    })
    let answer: () => void = () => undefined
    const answered = new Promise<void>(resolve => {
      answer = resolve
    })
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => {
      await answered
      return saved.length > 0 ? gameFixture : unfilled
    }
    client.roster = async teamId => scoringRoster(teamId === 'away' ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    client.saveLineups = async (_gameId, body) => {
      saved.push(body)
      return { digest: 'd2' } as unknown as GameLineupsResponse
    }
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
            socket={{
              subscribe: () => {
                socket.listeners++
                return () => {
                  socket.listeners--
                }
              }
            }}
            source={{
              persistent: false,
              open: async game => {
                opened.push(String(game.awayTeamId))
                await opening
                return live
              }
            }}
          />
        </ThemeProvider>
      )
    })
    expect(loading()!.closest('[aria-hidden="true"]')).equals(null)
    await act(async () => {
      answer()
    })
    await waitFor(() => shown().includes('The opponent is TBD'), 'the sheet')
    return { client, events, saved, opened, open, socket }
  }
  const loading = (): Element | null =>
    document.querySelector('[aria-label="Loading game"]')
  const field = (): Element | null =>
    document.querySelector('[data-testid="scoring-field-holder"]')

  it('asks in a sheet over an empty background, and opens scoring once Score against TBD fills the side (U7)', async function () {
    const held = await asked()
    expect(shown()).includes(
      'Choose the team in Game Settings before you score.'
    )
    expect(shown()).not.includes('Unable to load scoring.')
    // Its loading view gives way to the sheet, the background standing: it
    // takes no tap as it dims, and then is gone.
    const dimming = loading()!.closest('[aria-hidden="true"]')!
    expect(getComputedStyle(dimming).pointerEvents).equals('none')
    await settle(300)
    expect(loading()).equals(null)
    expect(button('Exit Current Game')).equals(null)
    expect(
      document.querySelector('[data-testid="scoring-loading"]')
    ).not.equals(null)
    expect(held.opened).deep.equals([])
    expect(held.saved).deep.equals([])
    expect(held.socket.listeners).equals(1)
    await click('Score against TBD')
    await waitFor(() => held.opened.length > 0, 'scoring to open')
    expect(held.saved.map(body => body.side)).deep.equals(['away'])
    expect(held.opened).deep.equals(['away'])
    expect(shown()).not.includes('The opponent is TBD')
    // The loading view is back while the game opens, over no field yet.
    expect(loading()!.closest('[aria-hidden="true"]')).equals(null)
    expect(button('Exit Current Game')).not.equals(null)
    expect(field()).equals(null)
    const view = document.querySelector<HTMLElement>(
      '[data-testid="scoring-loading"]'
    )!
    const spinner = view.querySelector<HTMLElement>(
      '[aria-label="Loading game"]'
    )!
    // As the game opened with the screen, it stood there at once.
    expect(cameIn(view)).equals(false)
    held.open()
    await waitFor(() => field() != null, 'the field')
    const mounted = field()
    expect(document.querySelector('[data-testid="scoring-loading"]')).equals(
      null
    )
    await frame()
    // The spinner goes with what stands under it, not by a fade of its own,
    // which would take its room away and move the rest.
    expect(wentOut(view)).equals(true)
    expect(
      copyAround(spinner)!.querySelector('[aria-label="Exit Current Game"]')
    ).not.equals(null)
    await settle(300)
    expect(field()).equals(mounted)
  })

  it('opens scoring though the stored game it reads again at once still has the open side (U7)', async function () {
    const held = await asked()
    held.open()
    let stale = 0
    held.client.game = async (_gameId, options) =>
      held.saved.length === 0 ||
      (options?.storedFirst === true && stale++ === 0)
        ? { ...gameFixture, awayTeamId: null, awayTeamName: 'TBD' }
        : gameFixture
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const acting = environment.IS_REACT_ACT_ENVIRONMENT
    // Drawn as the app draws it, not by `act`, which draws the screen
    // without a sheet before the read can answer.
    try {
      environment.IS_REACT_ACT_ENVIRONMENT = false
      button('Score against TBD')!.click()
      for (let i = 0; i < 300 && held.opened.length === 0; i++)
        await new Promise(resolve => setTimeout(resolve, 10))
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = acting
    }
    expect(stale).greaterThan(1)
    expect(held.opened).deep.equals(['away'])
    expect(held.saved).has.length(1)
    await waitFor(() => field() != null, 'the field')
  })

  for (const [label, event] of [
    ['Choose team', 'settings'],
    ['Cancel', 'exit']
  ] as const)
    it(`leaves by ${label}, saving nothing (U7)`, async function () {
      const held = await asked()
      await click(label)
      expect(held.events).deep.equals([event])
      expect(held.saved).deep.equals([])
      expect(held.opened).deep.equals([])
    })
})
