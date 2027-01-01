import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { scoringSession } from '../../test/scoringSession'
import { onSteadyClock } from '../../test/steadyClock'
import {
  createModalPresence,
  DISMISS_MS,
  ModalPresenceProvider
} from '../components/modalPresence'
import { EXIT_MS } from '../components/stateMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { RunnerControls } from './RunnerControls'
import { initialScoringState } from './scoringMachine'
import type { ScoringEvent, ScoringState } from './scoringTypes'

/** How long a question takes to give way to the next in the same sheet. */
const SWAP_MS = EXIT_MS + 220

let root: Root | undefined
/**
 * jsdom never says a modal's slide has ended, so the count lets go of one at
 * four of these, which has to come before its sheet is taken away.
 */
let presence = createModalPresence(150)
let sent: ScoringEvent[] = []
const dispatch = (event: ScoringEvent): void => {
  sent.push(event)
}

/** What is asked of `state`, or, with none, nothing any more. */
async function draw(state: ScoringState | undefined): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    presence = createModalPresence(150)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ModalPresenceProvider presence={presence}>
          <RunnerControls
            active={state != null}
            state={state ?? initial()}
            anchor={null}
            dispatch={dispatch}
          />
        </ModalPresenceProvider>
      </ThemeProvider>
    )
  })
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
/** The control with `label` that is not on its way out. */
const control = (label: string): HTMLElement | undefined =>
  Array.from(
    document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
  ).find(node => node.closest('[aria-hidden="true"]') == null)
async function press(label: string): Promise<void> {
  expect(control(label), label).not.equals(undefined)
  await act(async () => {
    control(label)!.click()
  })
}
const text = (): string => String(document.body.textContent)
const modals = (): Element[] => [
  ...document.querySelectorAll('[aria-modal="true"]')
]

const initial = (): ScoringState =>
  initialScoringState(scoringSession(gameFixture))
function asking(
  phase: ScoringState['phase'],
  reason?: string,
  decision: 'safe' | 'out' = 'safe'
): ScoringState {
  const state = initial()
  state.phase = phase
  state.runnerAction = {
    runner: 1,
    from: 1,
    to: 2,
    decision,
    reason
  } as unknown as ScoringState['runnerAction']
  return state
}
/** A fielder's choice asking who put out the runner from 1st. */
function putout(): ScoringState {
  const state = initial()
  state.phase = 'fieldersChoice'
  state.pendingPlay = {
    outcome: "Fielder's Choice",
    fieldersChoice: {
      choosingPutout: 6,
      route: [{ id: 15 }, { id: 16 }],
      runners: [{ playerId: 6, from: 1, to: 2 }]
    }
  } as unknown as ScoringState['pendingPlay']
  return state
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  sent = []
  document.body.innerHTML = ''
})

describe('the decision sheet of the scoring screen', function () {
  onSteadyClock()
  it('opens for each of the five questions, and slides out showing it', async function () {
    for (const [state, title, answer] of [
      [putout(), 'Who put out', undefined],
      [
        asking('runnerErrorReuse'),
        'Was this the same error?',
        'Use previous error'
      ],
      [asking('runnerPitch', 'Passed Ball'), 'Was the passed ball', 'YES'],
      [asking('runnerPitch', 'Wild Pitch'), 'Wild Pitch', 'Cancel'],
      [asking('runnerReason'), 'Runner advance', 'Cancel'],
      [asking('runnerReason', undefined, 'out'), 'Runner out', 'Cancel']
    ] as const) {
      await draw(state)
      expect(text(), title).includes(title)
      expect(modals(), title).has.length(1)
      if (answer != null)
        expect(control(answer), `${title}: ${answer}`).not.equals(undefined)
      await draw(undefined)
      // Still up, with what it asked, and nothing it draws answers now.
      expect(text(), `${title} leaving`).includes(title)
      sent = []
      await act(async () => {
        document
          .querySelector<HTMLElement>('[aria-label="Dismiss sheet"]')
          ?.click()
      })
      expect(sent, `${title} leaving`).deep.equals([])
      await wait(DISMISS_MS + 60)
      expect(modals(), `${title} gone`).has.length(0)
    }
  })

  it('leads from a reason to the pitch question in the same sheet', async function () {
    for (const reason of ['Wild Pitch', 'Passed Ball']) {
      await draw(asking('runnerReason'))
      const [modal] = modals()
      await draw(asking('runnerPitch', reason))
      expect(modals()).deep.equals([modal])
      await wait(SWAP_MS)
      expect(modals()).deep.equals([modal])
      expect(text()).not.includes('Runner advance')
      expect(text().toLowerCase()).includes(reason.toLowerCase())
    }
  })

  it('swaps a question of another kind into the same sheet', async function () {
    await draw(asking('runnerErrorReuse'))
    const [modal] = modals()
    await draw(putout())
    expect(modals()).deep.equals([modal])
    expect(control('Use previous error')).equals(undefined)
    await wait(SWAP_MS)
    expect(text()).includes('Who put out')
    expect(text()).not.includes('Was this the same error?')
  })
})

describe('the runner boxes on the field of the scoring screen', function () {
  onSteadyClock()
  it('stay drawn as something else takes the field, and take no press', async function () {
    const state = initial()
    state.phase = 'runnerError'
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const show = async (active: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <RunnerControls
              active={active}
              state={state}
              anchor={null}
              dispatch={dispatch}
            />
          </ThemeProvider>
        )
      })
    }
    await show(true)
    await press('Cancel')
    expect(sent).deep.equals([{ type: 'RUNNER_CANCEL' }])
    await show(false)
    expect(document.querySelector('[aria-label="Cancel"]')).not.equals(null)
    expect(control('Cancel')).equals(undefined)
    await wait(EXIT_MS + 40)
    expect(document.querySelector('[aria-label="Cancel"]')).equals(null)
  })
})
