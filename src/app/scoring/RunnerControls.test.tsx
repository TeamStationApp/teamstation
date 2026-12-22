import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PerspectiveCamera } from 'three'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import { applyAction } from '../../common/scoring/session'
import { asGameState } from '../../common/scoring/state'
import { pass } from '../../test/easedIn'
import { preferMotion, restoreMotion } from '../../test/heldSheets'
import { allOnShow, onShow } from '../../test/onShow'
import { completeMotions } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { steadily } from '../../test/steadyClock'
import { projectBases } from '../field/baseProjection'
import { applyFieldCamera } from '../field/cameraModel'
import type { BaseProjection } from '../field/fieldTypes'
import { gameFixture } from './isUnscoredGame.test'
import { homeDecisionFrame } from './runnerControlLayout'
import { RunnerControls } from './RunnerControls'
import { runnerReasons } from './scoringFlow'
import { initialScoringState, scoringReducer } from './scoringMachine'
import { playerRef } from './scoringSelectors'
import type { ScoringEvent, ScoringState } from './scoringTypes'
/** The gray of a decision's option. */
const OPTION = 'rgb(102, 102, 102)'
let root: Root | undefined
let received: ScoringEvent[] = []
async function render(
  state: ScoringState,
  anchor: { x: number; y: number } | null = null,
  projection?: BaseProjection,
  active = true
): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <RunnerControls
        // A new state each time, as the reducer makes: tests change theirs in place.
        state={{ ...state }}
        anchor={anchor}
        projection={projection}
        active={active}
        dispatch={event => {
          received.push(event)
        }}
      />
    )
  })
}
async function click(label: string): Promise<void> {
  const node = onShow(`[aria-label="${label}"]`)
  expect(node, label).not.equals(null)
  await act(async () => {
    node!.click()
  })
}
function initial(): ScoringState {
  return initialScoringState(scoringSession(gameFixture))
}
describe('runner decisions', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    received = []
  })
  it('separates all three home calls after reopening a preserved batter advance', async function () {
    let state = initial()
    for (const [index, base] of (
      ['first', 'second', 'third'] as const
    ).entries())
      state.session.liveData.linescore.offense[base] = playerRef(
        state.session,
        index + 6
      )
    for (const event of [
      { type: 'OUTCOME', outcome: "Fielder's Choice" },
      { type: 'FIELDER', id: 15, point: { x: 0, z: -25 }, generation: 0 },
      { type: 'TRAJECTORY', angle: 20, generation: 0 }
    ] as ScoringEvent[])
      state = completeMotions(scoringReducer(state, event))
    const applied = applyAction(state.session, {
      type: 'runnerMovement',
      runner: 1,
      to: '3B'
    })
    expect(applied.problems).deep.equals([])
    state = initialScoringState(
      asGameState(JSON.parse(JSON.stringify(applied.state)))
    )
    for (const event of [
      { type: 'THROWER', id: 15, point: { x: 0, z: -25 }, generation: 0 },
      { type: 'DEFENDER', generation: 0 }
    ] as ScoringEvent[])
      state = completeMotions(scoringReducer(state, event))
    expect(state.phase).equals('fieldersChoice')
    expect(
      state.pendingPlay!.fieldersChoice!.runners.map(move => move.to)
    ).deep.equals([4, 4, 4])
    for (const [width, height] of [
      [874, 292],
      [568, 320],
      [402, 579]
    ]) {
      const camera = new PerspectiveCamera()
      applyFieldCamera(camera, {
        width,
        height,
        view: 'home',
        zoom: 1,
        tilt: 0,
        heightOffset: 33,
        bottomExtension: 112
      })
      await render(state, null, projectBases(camera, width, height))
      const groups = allOnShow('[aria-label^="Fielder\'s choice decision for"]')
      expect(groups).length(3)
      expect(groups.every(group => group.style.flexDirection === 'row')).equals(
        true
      )
      const tops = groups
        .map(group => parseFloat(group.style.top))
        .sort((a, b) => a - b)
      expect(tops[1] - tops[0]).at.least(52)
      expect(tops[2] - tops[1]).at.least(52)
      for (const id of [6, 7, 8]) {
        await click(`Safe Player ${id}`)
        expect(received.at(-1)).includes({
          type: 'CHOICE_DECIDE',
          id,
          decision: 'safe'
        })
      }
    }
  })
  it('separates unresolved runners offered the same home destination on a wide field', async () => {
    const state = initial()
    state.phase = 'fieldersChoice'
    state.pendingPlay = {
      outcome: "Fielder's Choice",
      trajectoryAccepted: true,
      fieldersChoice: {
        route: [{ id: 15, point: { x: 0, z: -25 } }],
        runners: [
          { playerId: 7, from: 2, to: 4 },
          { playerId: 8, from: 3, to: 4 }
        ],
        calls: []
      }
    }
    await render(state, null, {
      width: 1200,
      height: 900,
      bases: [0, 1, 2, 3].map(() => ({ x: 600, y: 750 }))
    })
    const cards = allOnShow('[aria-label^="Fielder\'s choice decision for"]')
    expect(cards).length(2)
    expect(cards.every(card => card.style.position === 'absolute')).equals(true)
    expect(
      Math.abs(parseFloat(cards[0].style.top) - parseFloat(cards[1].style.top))
    ).at.least(52)
    expect(
      cards.every(
        card => getComputedStyle(card).backgroundColor === 'rgba(0, 0, 0, 0)'
      )
    ).equals(true)
    await click('Safe Player 7')
    expect(received.at(-1)).deep.equals({
      type: 'CHOICE_DECIDE',
      id: 7,
      decision: 'safe',
      generation: 0
    })
    await click('Out Player 8')
    expect(received.at(-1)).deep.equals({
      type: 'CHOICE_DECIDE',
      id: 8,
      decision: 'out',
      generation: 0
    })
  })
  it('separates distinct runner destinations at the default camera projection', async () => {
    const state = initial()
    state.phase = 'fieldersChoice'
    state.pendingPlay = {
      outcome: "Fielder's Choice",
      trajectoryAccepted: true,
      fieldersChoice: {
        route: [{ id: 15, point: { x: 0, z: -25 } }],
        runners: [6, 7, 8].map((playerId, index) => ({
          playerId,
          from: index + 1,
          to: index + 2
        })),
        calls: []
      }
    }
    const width = 800
    const height = 450
    const camera = new PerspectiveCamera()
    applyFieldCamera(camera, {
      width,
      height,
      view: 'home',
      zoom: 1.25,
      tilt: (-11 * Math.PI) / 180,
      heightOffset: 33,
      bottomExtension: 112
    })
    const projection = projectBases(camera, width, height)
    await render(state, null, projection)
    const cards = allOnShow('[aria-label^="Fielder\'s choice decision for"]')
    expect(cards).length(3)
    expect(cards.every(card => card.style.position === 'absolute')).equals(true)
    expect(parseFloat(cards[0].style.top) + 44).lessThan(projection.heads![2].y)
    expect(parseFloat(cards[1].style.left) + 68).lessThan(projection.feet![3].x)
    expect(cards.every(card => card.textContent === 'SafeOut')).equals(true)
    for (const id of [6, 7, 8]) {
      await click(`Safe Player ${id}`)
      expect(received.at(-1)).includes({ id, decision: 'safe' })
      await click(`Out Player ${id}`)
      expect(received.at(-1)).includes({ id, decision: 'out' })
    }
  })
  it('offers the selected catches for a putout, including the initial fielder and repeated receivers', async () => {
    const state = initial()
    state.phase = 'fieldersChoice'
    state.pendingPlay = {
      outcome: "Fielder's Choice",
      trajectoryAccepted: true,
      fieldersChoice: {
        route: [15, 13, 15].map(id => ({ id, point: { x: 0, z: -25 } })),
        runners: [
          { playerId: 6, from: 1, to: 2 },
          { playerId: 7, from: 2, to: 3 }
        ],
        calls: [],
        choosingPutout: 6
      }
    }
    const fielder = state.session.gameData.players[15].fullName
    const receiver = state.session.gameData.players[13].fullName
    await render(state)
    expect(document.body.textContent).contains('Who put out Player 6?')
    const option = document.querySelector<HTMLElement>(
      `[aria-label="Putout by ${fielder}, fielded ball"]`
    )!
    expect(option.textContent).equals(`${fielder}Fielded the ball`)
    expect(getComputedStyle(option).backgroundColor).equals(OPTION)
    // In a sheet over the field, no longer the whole screen.
    expect(
      getComputedStyle(document.querySelector('[data-testid="Scoring sheet"]')!)
        .maxHeight
    ).equals('80%')
    await click(`Putout by ${fielder}, fielded ball`)
    expect(received.at(-1)).deep.equals({
      type: 'CHOICE_DECIDE',
      id: 6,
      decision: 'out',
      putout: 0,
      generation: 0
    })
    await click(`Putout by ${fielder}, catch 2`)
    expect(received.at(-1)).deep.equals({
      type: 'CHOICE_DECIDE',
      id: 6,
      decision: 'out',
      putout: 2,
      generation: 0
    })
    await click('Cancel')
    expect(received.at(-1)).deep.equals({
      type: 'CHOICE_CANCEL',
      generation: 0
    })
    state.pendingPlay.fieldersChoice!.runners[1] = {
      playerId: 7,
      from: 2,
      to: 3,
      decision: 'out',
      putout: 1
    }
    await render(state)
    expect(onShow(`[aria-label="Putout by ${fielder}, fielded ball"]`)).equals(
      null
    )
    await click(`Putout by ${receiver}, catch 1`)
    expect(received.at(-1)).deep.equals({
      type: 'CHOICE_DECIDE',
      id: 6,
      decision: 'out',
      putout: 1,
      generation: 0
    })
  })
  it('shows independent fielder choice calls for existing runners and none for the safe batter', async () => {
    const state = initial()
    state.phase = 'fieldersChoice'
    state.pendingPlay = {
      outcome: "Fielder's Choice",
      trajectoryAccepted: true,
      fieldersChoice: {
        route: [{ id: 10, point: { x: 0, z: -25 } }],
        runners: [
          { playerId: 6, from: 1, to: 2 },
          { playerId: 7, from: 2, to: 3 },
          { playerId: 8, from: 3, to: 4 }
        ],
        calls: []
      }
    }
    const projection: BaseProjection = {
      width: 1200,
      height: 900,
      bases: [
        { x: 600, y: 700 },
        { x: 750, y: 550 },
        { x: 600, y: 350 },
        { x: 300, y: 550 }
      ]
    }
    await render(state, null, projection)
    const name = (id: number): string =>
      state.session.gameData.players[id].fullName
    expect(allOnShow('[aria-label^="Fielder\'s choice decision for"]')).length(
      3
    )
    for (const id of [6, 7, 8]) {
      await click(`Safe ${name(id)}`)
      expect(received.at(-1)).deep.equals({
        type: 'CHOICE_DECIDE',
        id,
        decision: 'safe',
        generation: 0
      })
      await click(`Out ${name(id)}`)
      expect(received.at(-1)).deep.equals({
        type: 'CHOICE_DECIDE',
        id,
        decision: 'out',
        generation: 0
      })
    }
    expect(onShow(`[aria-label="Out ${name(1)}"]`)).equals(null)
    await render(state, null, {
      width: 1200,
      height: 900,
      bases: [
        { x: 600, y: 700 },
        { x: 750, y: 550 },
        { x: 600, y: 350 },
        { x: 300, y: 550 }
      ]
    })
    const home = onShow(
      `[aria-label="Fielder's choice decision for ${name(8)}"]`
    )!
    expect(parseFloat(home.style.top)).lessThan(700)
    expect(parseFloat(home.style.left)).greaterThan(0)
    await render(state, null, {
      width: 568,
      height: 292,
      bases: [0, 1, 2, 3].map(() => ({ x: 284, y: 146 }))
    })
    expect(allOnShow('[aria-label^="Fielder\'s choice decision for"]')).length(
      3
    )
    await click(`Safe ${name(8)}`)
    expect(received.at(-1)).deep.equals({
      type: 'CHOICE_DECIDE',
      id: 8,
      decision: 'safe',
      generation: 0
    })
    state.pendingPlay.fieldersChoice!.runners[0].decision = 'safe'
    await render(state, null, projection)
    expect(allOnShow('[aria-label^="Fielder\'s choice decision for"]')).length(
      2
    )
    state.phase = 'runnerMovement'
    await render(state)
    expect(allOnShow('[aria-label^="Fielder\'s choice decision for"]')).length(
      0
    )
  })
  it('draws every sheet’s choices as pills, with no End Game among them', async () => {
    const pills = (): string[] => {
      const content = document.querySelector(
        '[data-testid="Scoring sheet content"]'
      )!
      const buttons = [
        ...content.querySelectorAll<HTMLElement>('[role="button"]')
      ]
      for (const button of buttons)
        expect(
          getComputedStyle(button).backgroundColor,
          String(button.textContent)
        ).equals(OPTION)
      expect(document.querySelector('[aria-label="End Game"]')).equals(null)
      return buttons.map(button => String(button.getAttribute('aria-label')))
    }
    // After a pitch, which a passed ball may have been.
    const base = scoringReducer(initial(), { type: 'PITCH', kind: 'ball' })
    base.session.liveData.linescore.offense.first = playerRef(base.session, 2)
    const drop = (decision: 'safe' | 'out'): ScoringState =>
      scoringReducer(base, {
        type: 'RUNNER_DROP',
        id: 2,
        to: 2,
        decision,
        generation: base.generation
      })
    await render(drop('safe'))
    expect(pills()).includes('Passed Ball')
    expect(document.body.textContent).includes('Runner advance')
    await render(drop('out'))
    // A sheet that asks anew swaps the last question's options out.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 200))
    })
    expect(pills()).includes('Caught Stealing')
    expect(document.body.textContent).includes('Runner out')
    await render(
      scoringReducer(drop('safe'), {
        type: 'RUNNER_REASON',
        reason: 'Passed Ball'
      })
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 200))
    })
    expect(pills()).deep.equals(['YES', 'NO'])
  })
  it('draws nothing while it is not active, and takes a sheet that was up away', async () => {
    const state = initial()
    state.phase = 'runnerErrorReuse'
    await render(state, null, undefined, false)
    expect(document.querySelector('[role="button"]')).equals(null)
    await render(state)
    await click('Use previous error')
    expect(received).length(1)
    await render(state, null, undefined, false)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(document.querySelector('[role="button"]')).equals(null)
    // Nor are the calls on the field.
    const home = initial()
    home.phase = 'homeDecision'
    home.session.homeQueue = [2]
    await render(home)
    expect(onShow('[aria-label="Safe"]')).not.equals(null)
    await render(home, null, undefined, false)
    expect(onShow('[aria-label="Safe"]')).equals(null)
  })
  it('offers previous or separate error attribution and cancellation', async () => {
    const state = initial()
    state.phase = 'runnerErrorReuse'
    await render(state)
    expect(document.body.textContent).includes('Was this the same error?')
    await click('Use previous error')
    expect(received.at(-1)).deep.equals({
      type: 'RUNNER_ERROR_REUSE',
      reuse: true
    })
    await click('Record another error')
    expect(received.at(-1)).deep.equals({
      type: 'RUNNER_ERROR_REUSE',
      reuse: false
    })
    await click('Cancel')
    expect(received.at(-1)).deep.equals({ type: 'RUNNER_CANCEL' })
  })
  it('offers the two pitch choices, explains unavailable choices, and cancels error selection', async () => {
    let state = initial()
    state.session.liveData.linescore.offense.first = playerRef(state.session, 2)
    state = scoringReducer(state, {
      type: 'RUNNER_DROP',
      id: 2,
      to: 2,
      decision: 'safe',
      generation: state.generation
    })
    const reason = state
    state = scoringReducer(reason, {
      type: 'RUNNER_REASON',
      reason: 'Wild Pitch'
    })
    await render(state)
    expect(
      document
        .querySelector('[aria-label="Use previous pitch as wild pitch"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    expect(document.body.textContent).includes(
      'No previous ball or strike is available.'
    )
    await click('Add a pitched ball to the count')
    expect(received.at(-1)).deep.equals({ type: 'RUNNER_PITCH', addBall: true })
    await click('Cancel')
    expect(received.at(-1)).deep.equals({ type: 'RUNNER_CANCEL' })
    const pitched = scoringReducer(initial(), { type: 'PITCH', kind: 'called' })
    state.session = pitched.session
    state.runnerAction!.reason = 'Passed Ball'
    await render(state)
    await click('YES')
    await click('NO')
    expect(received.at(-1)).deep.equals({ type: 'RUNNER_PITCH_NEW' })
    await click('YES')
    expect(received.at(-1)).deep.equals({
      type: 'RUNNER_PITCH',
      addBall: false
    })
    await click('Cancel')
    expect(received.at(-1)).deep.equals({ type: 'RUNNER_CANCEL' })
    state.runnerAction!.reason = 'Wild Pitch'
    await render(state)
    await click('Use previous pitch as wild pitch')
    expect(received.at(-1)).deep.equals({
      type: 'RUNNER_PITCH',
      addBall: false
    })
    let walk = initial()
    for (let n = 0; n < 4; n++)
      walk = scoringReducer(walk, { type: 'PITCH', kind: 'ball' })
    state.session = walk.session
    state.runnerAction!.reason = 'Wild Pitch'
    await render(state)
    expect(
      onShow('[aria-label="Add a pitched ball to the count"]')?.getAttribute(
        'aria-disabled'
      )
    ).equals('true')
    expect(document.body.textContent).includes(
      'Finish the current play before adding another pitch.'
    )
    state.runnerAction!.reason = 'Passed Ball'
    await render(state)
    expect(onShow('[aria-label="NO"]')?.getAttribute('aria-disabled')).equals(
      'true'
    )
    expect(document.body.textContent).includes(
      'Finish the current play before adding another pitch.'
    )
    state = scoringReducer(reason, {
      type: 'RUNNER_REASON',
      reason: 'Fielding Error'
    })
    await render(state)
    await click('Cancel')
    expect(received.at(-1)).deep.equals({ type: 'RUNNER_CANCEL' })
  })
  it('offers home Safe/Out and only a validated Back', async function () {
    let state = initial()
    state.session.liveData.linescore.offense.third = playerRef(state.session, 4)
    state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Single' })
    state = scoringReducer(state, {
      type: 'FIELDER',
      id: 10,
      point: { x: 0, z: -30 },
      generation: 0
    })
    state = completeMotions(
      scoringReducer(state, { type: 'TRAJECTORY', angle: 20, generation: 0 })
    )
    await render(state)
    for (const label of ['Safe', 'Out']) {
      const button = onShow(`[aria-label="${label}"]`)!
      expect(button.textContent).equals(label)
    }
    await click('Safe')
    await click('Out')
    await click('Back')
    expect(received).deep.equals([
      { type: 'HOME', decision: 'safe' },
      { type: 'HOME', decision: 'out' },
      { type: 'HOME', decision: 'back' }
    ])
    state.session.pending!.movements.find(move => move.playerId === 4)!.force =
      true
    await render(state)
    expect(onShow('[aria-label="Back"]')).equals(null)
  })
  it('shares transparent home placement with FC while keeping dragged-runner placement unchanged', async function () {
    const projection: BaseProjection = {
      width: 402,
      height: 579,
      bases: [
        { x: 201, y: 403 },
        { x: 300, y: 320 },
        { x: 201, y: 250 },
        { x: 100, y: 320 }
      ]
    }
    const state = initial()
    state.phase = 'homeDecision'
    state.session.homeQueue = [8]
    await render(state, null, projection)
    const home = onShow('[aria-label="Home plate decision for Player 8"]')!
    const frame = homeDecisionFrame(projection, null, false)!
    expect(home.style.left).equals(`${frame.left}px`)
    expect(home.style.top).equals(`${frame.top}px`)
    const homeLeft = home.style.left
    const homeTop = home.style.top
    expect(home.textContent).equals('SafeOut')
    expect(getComputedStyle(home).backgroundColor).equals('rgba(0, 0, 0, 0)')
    state.phase = 'fieldersChoice'
    state.pendingPlay = {
      outcome: "Fielder's Choice",
      trajectoryAccepted: true,
      fieldersChoice: {
        route: [{ id: 15, point: { x: 0, z: -20 } }],
        runners: [{ playerId: 8, from: 3, to: 4 }],
        calls: []
      }
    }
    await render(state, null, projection)
    const choice = onShow(
      '[aria-label="Fielder\'s choice decision for Player 8"]'
    )!
    expect(choice.style.left).equals(homeLeft)
    expect(choice.style.top).equals(homeTop)
    expect(choice.textContent).equals('SafeOut')
    state.phase = 'runnerDecision'
    state.runnerAction = {
      playerId: 8,
      from: 3,
      to: 4,
      origin: 'current',
      returnPhase: 'ready'
    }
    await render(state, null, projection)
    const drag = onShow('[aria-label="Runner decision for Player 8"]')!
    expect(drag.style.width).equals('130px')
    expect(drag.style.left).equals('217px')
    expect(drag.style.top).equals('247px')
    expect(drag.textContent).contains('Player 8')
    expect(onShow('[aria-label="Safe"]')!.textContent).equals('SafeAt Home')
  })
  it('waits for the first field projection rather than displaying floating FC cards', async function () {
    const state = initial()
    state.phase = 'fieldersChoice'
    state.pendingPlay = {
      outcome: "Fielder's Choice",
      trajectoryAccepted: true,
      fieldersChoice: {
        route: [],
        runners: [{ playerId: 6, from: 1, to: 2 }],
        calls: []
      }
    }
    await render(state)
    expect(onShow('[aria-label^="Fielder\'s choice decision for"]')).equals(
      null
    )
  })
  it('identifies each automatic destination below Safe and Out', async () => {
    for (const [base, subtitle] of [
      [1, 'At First'],
      [2, 'At Second'],
      [3, 'At Third']
    ] as const) {
      const state = initial()
      state.phase = 'runnerDecision'
      state.runnerAction = {
        playerId: 1,
        from: 0,
        to: base,
        origin: 'current',
        returnPhase: 'ready',
        purpose: 'droppedThirdStrike'
      }
      await render(state)
      for (const label of ['Safe', 'Out']) {
        const button = onShow(`[aria-label="${label}"]`)!
        expect(button.textContent).equals(label + subtitle)
        expect(getComputedStyle(button.lastElementChild!).fontSize).equals(
          '10.5px'
        )
      }
      await click('Safe')
      expect(received.at(-1)).deep.equals({
        type: 'RUNNER_DECIDE',
        decision: 'safe'
      })
    }
  })
  it('presents stationary pickoff and advance reasons, and keeps an occupied destination disabled', async function () {
    let state = initial()
    state.session.liveData.linescore.offense.first = playerRef(state.session, 2)
    state = scoringReducer(state, { type: 'RUNNER_PROPOSE', id: 2, to: 1 })
    await render(state, { x: 200, y: 300 })
    await click('Safe from Pickoff')
    await click('Out')
    state = scoringReducer(state, { type: 'RUNNER_DECIDE', decision: 'out' })
    await render(state)
    for (const reason of [
      'Picked Off',
      'Offensive Interference',
      'Out on Appeal',
      'Other'
    ])
      await click(reason)
    await click('Cancel')
    expect(received.at(-1)).deep.equals({ type: 'RUNNER_CANCEL' })
    state.phase = 'runnerDecision'
    state.runnerAction!.to = 2
    state.runnerAction!.decision = undefined
    state.session.liveData.linescore.offense.second = playerRef(
      state.session,
      3
    )
    await render(state, { x: 100, y: 100 })
    expect(
      document
        .querySelector('[aria-label="Safe"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    state.session.liveData.linescore.offense.second = null
    state = scoringReducer(state, { type: 'RUNNER_DECIDE', decision: 'safe' })
    await render(state)
    for (const reason of [
      'Steal',
      'Throwing Error',
      'Fielding Error',
      'Defensive Indifference',
      'Other'
    ])
      await click(reason)
    expect(received.at(-1)).deep.equals({
      type: 'RUNNER_REASON',
      reason: 'Other'
    })
    await render(initial())
  })
  it('offers the reasons a game’s rules allow', async function () {
    const chain = {
      presetId: 'ipride.C',
      rules: PRESETS['ipride.C'].rules
    } as const
    const shown = (label: string): boolean =>
      document.querySelector(`[aria-label="${label}"]`) != null
    /** A runner on first, proposed to `to`, in a game under that preset. */
    const proposed = (to: number): ScoringState => {
      const state = initial()
      state.session.gameData.rules = rulesForGame({
        homeRules: chain,
        awayRules: chain
      })
      state.session.liveData.linescore.offense.first = playerRef(
        state.session,
        2
      )
      return scoringReducer(state, { type: 'RUNNER_PROPOSE', id: 2, to })
    }
    await render(
      scoringReducer(proposed(2), { type: 'RUNNER_DECIDE', decision: 'safe' })
    )
    for (const reason of ['Throwing Error', 'Fielding Error', 'Other'])
      expect(shown(reason), reason).equals(true)
    // An advance has exactly these: no steal plays under iPride.
    expect(
      runnerReasons(
        scoringReducer(proposed(2), {
          type: 'RUNNER_DECIDE',
          decision: 'safe'
        })
      )
    ).deep.equals(['Throwing Error', 'Fielding Error', 'Other'])
    for (const reason of [
      'Steal',
      'Wild Pitch',
      'Passed Ball',
      'Defensive Indifference'
    ])
      expect(shown(reason), reason).equals(false)
    await render(
      scoringReducer(proposed(2), { type: 'RUNNER_DECIDE', decision: 'out' })
    )
    for (const reason of [
      'Offensive Interference',
      'Out on Appeal',
      'Left Base Early',
      'Other'
    ])
      expect(shown(reason), reason).equals(true)
    expect(shown('Caught Stealing')).equals(false)
    await click('Left Base Early')
    expect(received.at(-1)).deep.equals({
      type: 'RUNNER_REASON',
      reason: 'Left Base Early'
    })
    await render(
      scoringReducer(proposed(1), { type: 'RUNNER_DECIDE', decision: 'out' })
    )
    expect(shown('Left Base Early'), 'Left Base Early back').equals(true)
    expect(shown('Picked Off')).equals(false)
    await render(initial())
  })
  it('has only Out for a current-play hold and leaves defensive completion to the toast', async function () {
    let state = initial()
    state.session.liveData.linescore.offense.first = playerRef(state.session, 2)
    state = scoringReducer(state, { type: 'RUNNER_PROPOSE', id: 2, to: 1 })
    state.runnerAction!.origin = 'current'
    await render(state)
    expect(onShow('[aria-label="Safe from Pickoff"]')).equals(null)
    await click('Out')
    state = scoringReducer(state, { type: 'RUNNER_DECIDE', decision: 'out' })
    state = scoringReducer(state, {
      type: 'THROWER',
      id: 10,
      point: { x: 0, z: -20 },
      generation: 0
    })
    await render(state)
    expect(onShow('[aria-label="Done"]')).equals(null)
    await render(initial())
    expect(onShow('[aria-label="Done"]')).equals(null)
  })
  for (const homeFirst of [false, true])
    it(`keeps Safe at home available on a ground double play, home answered ${homeFirst ? 'first' : 'last'}`, async function () {
      let state = initial()
      for (const [index, base] of (
        ['first', 'second', 'third'] as const
      ).entries())
        state.session.liveData.linescore.offense[base] = playerRef(
          state.session,
          index + 2
        )
      state = scoringReducer(state, {
        type: 'DOUBLE_PLAY',
        kind: '6-4-3',
        contactKind: 'swing'
      })
      state = completeMotions(
        scoringReducer(state, {
          type: 'TRAJECTORY',
          angle: 5,
          generation: state.generation,
          dragged: true
        })
      )
      for (const choice of homeFirst
        ? ['Safe Player 4', 'Back Player 3']
        : ['Back Player 3', 'Safe Player 4']) {
        expect(state.phase).equals('chainDecision')
        await render(state, null, {
          width: 400,
          height: 720,
          bases: [0, 1, 2, 3].map(() => ({ x: 200, y: 400 }))
        })
        const node = onShow(`[aria-label="${choice}"]`)
        expect(node, choice).not.equals(null)
        expect(node!.getAttribute('aria-disabled'), choice).not.equals('true')
        received = []
        await click(choice)
        expect(received).length(1)
        state = completeMotions(scoringReducer(state, received[0]))
      }
      expect(state.session.liveData.linescore.teams.away.runs).equals(1)
      expect(state.session.liveData.linescore.offense.second?.id).equals(3)
    })

  it('draws a Safe, Out and Back pop-up for each pushed runner at once, Back gated on the runner behind (U6)', async function () {
    let state = initial()
    for (const [index, base] of (
      ['first', 'second', 'third'] as const
    ).entries())
      state.session.liveData.linescore.offense[base] = playerRef(
        state.session,
        index + 2
      )
    state = scoringReducer(state, { type: 'PITCH', kind: 'ball' })
    state = scoringReducer(state, {
      type: 'RUNNER_DROP',
      id: 2,
      to: 2,
      decision: 'safe',
      generation: state.generation
    })
    state = completeMotions(
      scoringReducer(state, { type: 'RUNNER_REASON', reason: 'Steal' })
    )
    expect(state.phase).equals('chainDecision')
    const width = 800
    const height = 450
    const camera = new PerspectiveCamera()
    applyFieldCamera(camera, {
      width,
      height,
      view: 'home',
      zoom: 1.25,
      tilt: (-11 * Math.PI) / 180,
      heightOffset: 33,
      bottomExtension: 112
    })
    const projection = projectBases(camera, width, height)
    // Nothing floats before the field is measured.
    await render(state)
    expect(onShow('[aria-label^="Pushed runner decision for"]')).equals(null)
    await render(state, null, projection)
    const cards = allOnShow('[aria-label^="Pushed runner decision for"]')
    expect(cards).length(2)
    expect(cards.map(card => card.textContent)).deep.equals([
      'SafeOutBack',
      'SafeOutBack'
    ])
    for (const card of cards) {
      expect(parseFloat(card.style.left)).gte(8)
      expect(parseFloat(card.style.left) + parseFloat(card.style.width)).lte(
        width - 8
      )
    }
    const back = (id: number): HTMLElement =>
      onShow(`[aria-label="Back Player ${id}"]`)!
    // The runner behind the runner pushed to 3rd was safe: no Back.
    expect(back(3).getAttribute('aria-disabled')).equals('true')
    expect(back(4).getAttribute('aria-disabled')).equals('true')
    await click('Safe Player 3')
    await click('Out Player 4')
    expect(received).deep.equals([
      {
        type: 'CHAIN_DECIDE',
        id: 3,
        decision: 'safe',
        generation: state.generation
      },
      {
        type: 'CHAIN_DECIDE',
        id: 4,
        decision: 'out',
        generation: state.generation
      }
    ])
    // Once the runner behind him is out, Back is open to the lead runner.
    state.runnerChain!.pushed[0].decision = 'out'
    await render(state, null, projection)
    expect(allOnShow('[aria-label^="Pushed runner decision for"]')).length(1)
    expect(back(4).getAttribute('aria-disabled')).not.equals('true')
    received = []
    await click('Back Player 4')
    expect(received).deep.equals([
      {
        type: 'CHAIN_DECIDE',
        id: 4,
        decision: 'back',
        generation: state.generation
      }
    ])
  })

  const field: BaseProjection = {
    width: 800,
    height: 700,
    bases: [
      { x: 400, y: 500 },
      { x: 600, y: 350 },
      { x: 400, y: 200 },
      { x: 200, y: 350 }
    ]
  }
  /** Every pop-up drawn, on show or leaving. */
  const drawn = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[aria-label*=" decision for "]')
  ]
  it("keeps third's pop-up clear of second's on a phone, and still once second is answered", async function () {
    const state = relay()
    const phone: BaseProjection = {
      width: 375,
      height: 553,
      bases: [
        { x: 187.5, y: 320 },
        { x: 300, y: 286 },
        { x: 187.5, y: 240 },
        { x: 132, y: 286 }
      ]
    }
    await render(state, null, phone)
    const place = (id: number): number[] => {
      const { left, top, width } = onShow(
        `[aria-label="Pushed runner decision for Player ${id}"]`
      )!.style
      return [left, top, width].map(parseFloat)
    }
    const second = place(2)
    const third = place(3)
    expect(second).deep.equals([77.5, 188, 220])
    expect(third).deep.equals([32, 240, 68])
    state.runnerChain!.pushed.find(runner => runner.to === 2)!.decision = 'safe'
    await render(state, null, phone)
    expect(place(3)).deep.equals(third)
  })
  const leaving = (): HTMLElement[] =>
    drawn().filter(node => node.getAttribute('aria-hidden') === 'true')
  /** Where a pop-up grows from, on the field. */
  const origin = (node: HTMLElement): { x: number; y: number } => {
    const [x, y] = (
      node.firstElementChild as HTMLElement
    ).style.transformOrigin.split(' ')
    return {
      x: parseFloat(node.style.left) + parseFloat(x),
      y: parseFloat(node.style.top) + parseFloat(y)
    }
  }
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  /** Both runners of a 1-2-3 waiting to be answered, at 2nd and 3rd. */
  const relay = (): ScoringState => {
    let state = initial()
    for (const [index, base] of (
      ['first', 'second', 'third'] as const
    ).entries())
      state.session.liveData.linescore.offense[base] = playerRef(
        state.session,
        index + 2
      )
    state = scoringReducer(state, {
      type: 'DOUBLE_PLAY',
      kind: '1-2-3',
      contactKind: 'swing'
    })
    state = completeMotions(
      scoringReducer(state, {
        type: 'TRAJECTORY',
        angle: 5,
        generation: state.generation,
        dragged: true
      })
    )
    expect(state.phase).equals('chainDecision')
    return state
  }
  const answer = (
    state: ScoringState,
    id: number,
    decision: 'safe' | 'out' | 'back'
  ): ScoringState =>
    completeMotions(
      scoringReducer(state, {
        type: 'CHAIN_DECIDE',
        id,
        decision,
        generation: state.generation
      })
    )

  it(
    'grows each pop-up from its runner’s base, and lets an answered one leave alone',
    steadily(async function () {
      let state = relay()
      await render(state, null, field)
      expect(
        allOnShow('[aria-label*=" decision for "]').map(origin)
      ).deep.equals([field.bases[2], field.bases[3]])
      // One answered before its first frame was never seen, and just goes.
      await wait(200)
      state = answer(state, 2, 'back')
      await render(state, null, field)
      expect(leaving().map(origin)).deep.equals([field.bases[2]])
      expect(getComputedStyle(leaving()[0]).pointerEvents).equals('none')
      // The other answers while it goes.
      received = []
      await click('Safe Player 3')
      state = answer(state, 3, 'safe')
      expect(state.phase).equals('correctionWindow')
      // The last one leaves after its chain has closed.
      await render(state, null, field)
      expect(allOnShow('[aria-label*=" decision for "]')).length(0)
      expect(leaving().map(origin)).deep.include(field.bases[3])
      await wait(400)
      expect(drawn()).length(0)
    })
  )

  it(
    'shrinks a choice still waiting at home away and grows it in its new place, never jumping',
    steadily(async function () {
      const waiting = initial()
      waiting.phase = 'fieldersChoice'
      waiting.pendingPlay = {
        outcome: "Fielder's Choice",
        trajectoryAccepted: true,
        fieldersChoice: {
          route: [{ id: 15, point: { x: 0, z: -25 } }],
          runners: [
            { playerId: 7, from: 2, to: 4 },
            { playerId: 8, from: 3, to: 4 }
          ],
          calls: []
        }
      }
      const lead = (nodes: HTMLElement[]): HTMLElement[] =>
        nodes.filter(node => node.getAttribute('aria-label')!.endsWith('8'))
      await render(waiting, null, field)
      await wait(200)
      const [before] = lead(drawn())
      const place = { top: before.style.top, width: before.style.width }
      const answered = structuredClone(waiting)
      answered.pendingPlay!.fieldersChoice!.runners[0].decision = 'safe'
      await render(answered, null, field)
      // The one drawn stays where it was as it goes, and another comes.
      expect(leaving()).length(2)
      expect(before.getAttribute('aria-hidden')).equals('true')
      expect({ top: before.style.top, width: before.style.width }).deep.equals(
        place
      )
      const [after, ...others] = lead(
        allOnShow('[aria-label*=" decision for "]')
      )
      expect(others).length(0)
      expect(after.style.width).not.equals(place.width)
      expect(origin(after)).deep.equals(field.bases[0])
      await wait(400)
      expect(drawn()).deep.equals([after])
    })
  )

  it('takes every pop-up away for an Out, and Undo brings the unanswered back', async function () {
    const state = relay()
    await render(state, null, field)
    await wait(200)
    const out = answer(answer(state, 3, 'safe'), 2, 'out')
    await render(out, null, field)
    expect(allOnShow('[aria-label*=" decision for "]')).length(0)
    expect(leaving()).length(2)
    const undone = scoringReducer(out, { type: 'UNDO' })
    await render(undone, null, field)
    expect(allOnShow('[aria-label*=" decision for "]')).length(1)
    expect(onShow('[aria-label="Safe Player 2"]')).not.equals(null)
  })

  it(
    'hides its pop-ups, taking no touch, while something takes over, and returns them',
    steadily(async function () {
      const state = relay()
      await render(state, null, field)
      await wait(200)
      await render(state, null, field, false)
      expect(leaving()).length(2)
      await wait(400)
      expect(drawn()).length(0)
      await render(state, null, field)
      expect(allOnShow('[aria-label*=" decision for "]')).length(2)
    })
  )

  it(
    'grows the floating Cancel from its own centre and lets it leave there',
    steadily(async function () {
      const state = { ...initial(), phase: 'runnerError' as const }
      await render(state)
      const cancel = onShow('[aria-label="Cancel"]')!
      await click('Cancel')
      expect(received.at(-1)).deep.equals({ type: 'RUNNER_CANCEL' })
      await render(initial())
      expect(onShow('[aria-label="Cancel"]')).equals(null)
      const group = cancel.closest<HTMLElement>('[aria-hidden="true"]')!
      expect(getComputedStyle(group).pointerEvents).equals('none')
      expect(
        (group.firstElementChild as HTMLElement).style.transformOrigin
      ).includes('50% 50%')
      await wait(400)
      expect(document.querySelector('[aria-label="Cancel"]')).equals(null)
    })
  )
  it(
    'takes Safe and Out away under who put him out and back on Cancel',
    steadily(async function () {
      preferMotion(false)
      try {
        const asked = (choosingPutout?: number): ScoringState => {
          const state = initial()
          state.phase = 'fieldersChoice'
          state.pendingPlay = {
            outcome: "Fielder's Choice",
            trajectoryAccepted: true,
            fieldersChoice: {
              route: [{ id: 15, point: { x: 0, z: -25 } }],
              runners: [
                { playerId: 6, from: 1, to: 2 },
                { playerId: 7, from: 2, to: 3 }
              ],
              calls: [],
              choosingPutout
            }
          }
          return state
        }
        const group = (): HTMLElement | null =>
          document.querySelector('[aria-label$="decision for Player 6"]')
        const look = (): CSSStyleDeclaration =>
          (group()!.firstElementChild as HTMLElement).style
        const onLeaving = (label: string): HTMLElement =>
          document.querySelector(`[aria-label="${label}"]`)!
        const seen = (): number =>
          look().opacity === '' ? 1 : Number(look().opacity)
        const size = (): number =>
          Number(/scale\(([\d.e-]+)\)/.exec(look().transform)?.[1] ?? 1)
        await render(asked(), null, field)
        await pass(400)
        expect(seen(), 'on show').equals(1)
        expect(size(), 'at full size').equals(1)
        const { left, top } = group()!.style
        const from = origin(group()!)
        expect(from.x, 'grows from second').closeTo(field.bases[2].x, 0.01)
        expect(from.y, 'grows from second').closeTo(field.bases[2].y, 0.01)

        await render(asked(6), null, field)
        expect(group()!.getAttribute('aria-hidden')).equals('true')
        expect(getComputedStyle(group()!).pointerEvents).equals('none')
        const going: Array<{ opacity: number; scale: number }> = []
        for (let frame = 0; frame < 200 && group() != null; frame++) {
          going.push({ opacity: seen(), scale: size() })
          expect(group()!.style.left, 'its place').equals(left)
          expect(group()!.style.top, 'its place').equals(top)
          expect(origin(group()!)).deep.equals(from)
          if (going.length === 1) {
            await act(async () => {
              onLeaving('Out Player 6').click()
            })
            expect(received, 'a press chooses nothing').deep.equals([])
          }
          await pass(8)
        }
        const partWay = going.filter(
          ({ opacity }) => opacity > 0 && opacity < 1
        )
        expect(partWay, JSON.stringify(going)).not.deep.equals([])
        for (const { scale } of partWay)
          expect(scale, 'shrinks to its base').lessThan(1)
        expect(group(), 'away under the sheet').equals(null)

        await render(asked(), null, field)
        expect(seen(), 'as it starts to come').lessThan(1)
        await pass(40)
        expect(seen(), 'on its way in').within(0.01, 0.99)
        expect(size(), 'grows from its base').lessThan(1)
        await pass(400)
        expect(seen()).equals(1)
        expect(group()!.getAttribute('aria-hidden')).not.equals('true')
        await click('Out Player 6')
        expect(received.at(-1)).includes({ id: 6, decision: 'out' })

        // Decided, he has none to come back; the other runner's do.
        await render(asked(6), null, field)
        await pass(400)
        const decided = asked()
        decided.pendingPlay!.fieldersChoice!.runners[0].decision = 'out'
        await render(decided, null, field)
        expect(group()).equals(null)
        expect(onShow('[aria-label="Out Player 7"]')).not.equals(null)
      } finally {
        restoreMotion()
      }
    })
  )
})
