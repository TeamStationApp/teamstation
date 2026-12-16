import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { GameLineupsResponse } from '../../common/api'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import { ScoringSession as GameSession } from '../../common/scoring/session'
import { scoringRoster } from '../../test/scoringSession'
import { testCachingClient } from '../../test/testCachingClient'
import { ThemeProvider } from '../theme/ThemeContext'
import { startingSetup, teamsOf } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import { ScoringScreen } from './ScoringScreen'
import { memoryStore } from './scoringSource'

interface Fiber {
  type: unknown
  child: Fiber | null
  sibling: Fiber | null
}

/** A component's name as React holds it, through `memo` and `forwardRef`. */
function nameOf(fiber: Fiber): string | undefined {
  const type = fiber.type as
    | {
        displayName?: string
        name?: string
        type?: { displayName?: string; name?: string }
        render?: { displayName?: string; name?: string }
      }
    | string
    | null
  if (type == null || typeof type === 'string') return undefined
  return (
    type.displayName ??
    type.type?.displayName ??
    type.type?.name ??
    type.render?.displayName ??
    type.render?.name ??
    type.name
  )
}

/** Every fiber under a DOM node's own, in tree order. */
function fibersUnder(node: Element): Fiber[] {
  const key = Object.keys(node).find(each =>
    each.startsWith('__reactContainer$')
  )
  const top = (node as unknown as Record<string, Fiber | undefined>)[key!]
  const found: Fiber[] = []
  const walk = (fiber: Fiber | null): void => {
    for (let at = fiber; at != null; at = at.sibling) {
      found.push(at)
      walk(at.child)
    }
  }
  walk(top ?? null)
  return found
}

let root: Root | undefined
let host: HTMLDivElement | undefined
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  HTMLCanvasElement.prototype.getContext = getContext
})

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })
}

describe('a pitch on a Baseball game', () => {
  it('draws no rules card and no fade, and draws again no pitch button face whose words stay', async () => {
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    client.gameLineups = async () =>
      ({ digest: 'd1' }) as unknown as GameLineupsResponse
    client.gameRules = async () => ({
      locked: false,
      rules: BASEBALL_GAME_RULES,
      summary: 'Baseball',
      divisions: BASEBALL_GAME_RULES.divisions,
      mayEdit: true,
      own: null
    })
    const store = memoryStore()
    const context = {
      gamePk: 'g1',
      teams: teamsOf(gameFixture),
      setup: startingSetup(gameFixture, scoringRoster(1), scoringRoster(10)),
      rules: BASEBALL_GAME_RULES
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            userId="scorer"
            onExit={() => undefined}
            source={{
              persistent: true,
              open: async () => await GameSession.open(store, 'g1', context)
            }}
          />
        </ThemeProvider>
      )
    })
    await settle()
    // What each pitch button's face drew: React keeps the very fibers of a
    // component that was not drawn again, and makes new ones for one that was.
    const faces = (): Array<Fiber | null> =>
      fibersUnder(host!)
        .filter(fiber => /^ControlFace\d*$/.test(nameOf(fiber) ?? ''))
        .map(fiber => fiber.child)
    const before = faces()
    expect(before.length, 'pitch button faces').at.least(4)
    const ball = document.querySelector<HTMLElement>('[aria-label="Ball"]')!
    await act(async () => {
      ball.click()
    })
    await settle()
    expect(document.body.textContent).includes('Pitches 1')
    const names = fibersUnder(host).map(nameOf)
    // Baseball's card never comes up: none of it is drawn.
    expect(names).not.includes('RulesCard')
    // A face whose words never changed has nothing to fade.
    expect(names).not.includes('FadeView')
    expect(names).not.includes('AnimatedComponent(View)')
    // Each face drew what it drew before the pitch: its words stayed, so it
    // was not drawn again.
    const after = faces()
    expect(after).has.length(before.length)
    after.forEach((drawn, index) => {
      expect(drawn, `face ${index}`).equals(before[index])
    })
  })
})
