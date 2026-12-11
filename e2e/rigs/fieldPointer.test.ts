import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BASES } from '../../src/app/field/fieldModel'
import { runnerTargets } from '../../src/app/scoring/runnerDrag'
import {
  aimLanding,
  aimLandingAt,
  dropOfferedRunner,
  dropRunner,
  FIELD_SCENE_PROBE,
  type FieldDriver,
  groundPoint,
  installSceneProbe,
  maestroDriver,
  measuredBoard,
  offeredIds,
  placeFielder,
  placeOffered,
  playerAt,
  pointOf,
  RUNNER_TARGET_HEIGHT,
  runnerTargetPoint,
  setTrajectory,
  shownAngle,
  tapFielder,
  tapOffered
} from './fieldPointer'

type Point = [number, number]

/** The field box the fake page draws in, and the canvas inside it. */
const BOX = { x: 10, y: 20, width: 400, height: 600 }

/**
 * A page that answers each of the rig's probes by what it asks for, and
 * records every press and drag.
 */
function fakeField(
  answers: Partial<{
    offered: string[]
    angle: string
    nearestBase: number
    plateVisible: boolean
    point: Point | string | null
  }> = {}
): FieldDriver & {
  taps: Point[]
  drags: Array<[Point, Point]>
  probes: string[]
} {
  const taps: Point[] = []
  const drags: Array<[Point, Point]> = []
  const probes: string[] = []
  const evaluate = async <T>(expression: string): Promise<T> => {
    probes.push(expression)
    const answer = (): unknown => {
      if (expression.includes("getAttribute('data-moving')")) return true
      if (
        expression.includes('Drag where the ball was hit') &&
        !expression.includes('getBoundingClientRect')
      )
        return true
      if (expression.includes('Drag up and down for ball trajectory'))
        return true
      if (expression.includes('[aria-live]')) return answers.angle ?? 'Fly 30°'
      if (expression.includes('vintage-scoreboard'))
        return { top: 40, width: 300 }
      if (expression.includes('memoizedProps.interaction.selectableIds'))
        return answers.offered ?? ['offense-r1']
      if (expression.includes('bases.forEach')) return answers.nearestBase ?? 1
      if (expression.includes('const box = three.gl.domElement'))
        return [200, 300, BOX.x, BOX.y, BOX.width, BOX.height]
      if (expression.includes('data-nameplate][data-position'))
        return answers.plateVisible === false ? null : [90, 100]
      if (expression.includes('const plate = document.querySelector('))
        return answers.point === undefined ? [70, 80] : answers.point
      if (expression.includes("startsWith('player-offense-')")) return [50, 60]
      if (expression.includes('return [r.x, r.y, r.width, r.height]'))
        return [BOX.x, BOX.y, BOX.width, BOX.height]
      if (expression.includes('return [r.x + r.width / 2, r.y + r.height / 2]'))
        return [210, 320]
      if (expression.includes('return project(')) return [5, 6]
      throw new Error(`unexpected probe: ${expression.slice(0, 80)}`)
    }
    return answer() as T
  }
  return {
    evaluate,
    tap: async at => {
      taps.push(at)
    },
    drag: async (from, to) => {
      drags.push([from, to])
    },
    taps,
    drags,
    probes
  }
}

/** A React fiber, as far as the field's probes walk one. */
interface Fiber {
  memoizedProps?: Record<string, unknown> | null
  stateNode?: unknown
  child?: Fiber | null
  sibling?: Fiber | null
  return?: Fiber | null
}

/** Links `children` under `parent`, in order, as React does. */
function tree(parent: Fiber, ...children: Fiber[]): Fiber {
  parent.child = children[0] ?? null
  children.forEach((child, i) => {
    child.return = parent
    child.sibling = children[i + 1] ?? null
  })
  return parent
}

/**
 * A page whose field host still points at a stale fiber (an earlier
 * render's interaction), while the committed tree under its root holds the
 * current one. Each probe runs as page script against it.
 */
function committedField(): FieldDriver {
  const host: Record<string, unknown> = {}
  const committed: Fiber = { stateNode: host }
  const owner = tree(
    {
      memoizedProps: {
        interaction: { selectableIds: ['f-ss', 'f-2b'], kind: 'fielding' },
        players: [{ id: 'f-ss', hasBall: true }, { id: 'f-2b' }]
      }
    },
    committed
  )
  const screen = tree({ memoizedProps: { scoring: true } }, owner)
  const current = tree({}, screen)
  const root: Fiber = { stateNode: { current } }
  const stale = tree(
    { memoizedProps: { interaction: { selectableIds: ['f-old'] } } },
    { stateNode: host }
  )
  root.child = stale
  stale.return = root
  host.__reactFiber$test = stale.child
  const document = {
    querySelector: (selector: string) =>
      selector === '[aria-label="Baseball field"]' ? host : null,
    body: { innerText: 'Who fielded it?' }
  }
  return {
    evaluate: async <T>(expression: string) =>
      runInNewContext(expression, { document }) as T,
    tap: async () => {},
    drag: async () => {}
  }
}

/** The centre of the target `runnerTargets` lays out for an anchor in the box. */
function centre(to: number, key: 'safe' | 'out'): Point {
  const rect = runnerTargets({ x: 200, y: 300 }, BOX.width, BOX.height, to)[key]
  return [BOX.x + rect.x + rect.width / 2, BOX.y + rect.y + rect.height / 2]
}

describe('fieldPointer', function () {
  it('drives a maestro-d device: a probe through evalBrowserScript, a tap, a held drag', async function () {
    const calls: Array<[string, unknown]> = []
    const field = maestroDriver({
      evalBrowserScript: async options => {
        calls.push(['eval', options])
        return undefined
      },
      vars: async () => ({ fieldProbe: '[1,2]' }),
      tapOnPoint: async options => {
        calls.push(['tap', options])
        return undefined
      },
      dragAndDrop: async options => {
        calls.push(['drag', options])
        return undefined
      }
    })
    expect(await field.evaluate<number[]>('[1, 2]')).deep.equals([1, 2])
    await field.tap([1.4, 2.6])
    await field.drag([1, 2], [3.2, 4.7])
    expect(calls).deep.equals([
      [
        'eval',
        { script: 'return JSON.stringify([1, 2])', output: 'fieldProbe' }
      ],
      ['tap', { point: '1,3' }],
      ['drag', { from: { point: '1,2' }, to: { point: '3,5' }, duration: 600 }]
    ])
  })

  it('reads a ground point through the live camera', async function () {
    expect(await groundPoint(fakeField(), 1, 2)).deep.equals([5, 6])
  })

  it('finds the Safe and Out targets beside the base the runner heads for', async function () {
    const field = fakeField()
    expect(await runnerTargetPoint(field, 2, 'Safe')).deep.equals(
      centre(2, 'safe')
    )
    expect(await runnerTargetPoint(field, 3, 'Out')).deep.equals(
      centre(3, 'out')
    )
    // Home is base 0 as well as 4.
    expect(await runnerTargetPoint(field, 4, 'Out')).deep.equals(
      centre(0, 'out')
    )
    // The base is projected where the app anchors its targets, 9 m up.
    const anchors = field.probes.filter(probe =>
      probe.includes('const box = three.gl.domElement')
    )
    expect(anchors).has.length(3)
    const { x, z } = BASES[2]
    expect(anchors[0]).contains(`project(${x}, ${RUNNER_TARGET_HEIGHT}, ${z})`)
    expect(RUNNER_TARGET_HEIGHT).equals(9)
  })

  it('drags a runner onto the target of the base he goes to, stays at or goes back to', async function () {
    const field = fakeField()
    await dropRunner(field, 1, 'Safe')
    await dropRunner(field, 2, 'Out', 'stay')
    await dropRunner(field, 3, 'Safe', 'back')
    expect(field.drags).deep.equals([
      [[50, 60], centre(2, 'safe')],
      [[50, 60], centre(2, 'out')],
      [[50, 60], centre(2, 'safe')]
    ])
  })

  it('drops the runner the field offers, from the base he is nearest', async function () {
    const field = fakeField({ offered: ['f-ss', 'offense-r2'], nearestBase: 2 })
    await dropOfferedRunner(field, 'Out', true)
    await dropOfferedRunner(field, 'Safe')
    expect(field.drags).deep.equals([
      [[50, 60], centre(3, 'out')],
      [[50, 60], centre(2, 'safe')]
    ])
  })

  it('aims a home run from the middle of the field to a ground point or a fraction of it', async function () {
    const field = fakeField()
    await aimLandingAt(field, 0, 100)
    await aimLanding(field, 0.5, 0.25)
    const middle: Point = [BOX.x + BOX.width / 2, BOX.y + BOX.height / 2]
    expect(field.drags).deep.equals([
      [middle, [5, 6]],
      [middle, [BOX.x + BOX.width * 0.5, BOX.y + BOX.height * 0.25]]
    ])
  })

  it('places, taps and offers players, and sets the trajectory', async function () {
    const field = fakeField({ offered: ['f-cf'] })
    expect(await playerAt(field, 'SS')).deep.equals([90, 100])
    await placeFielder(field, 'SS', 10, 2)
    await tapFielder(field, 'SS')
    expect(await pointOf(field, 'f-cf')).deep.equals([70, 80])
    await placeOffered(field)
    await tapOffered(field)
    expect(await shownAngle(field)).equals(30)
    await setTrajectory(field)
    await setTrajectory(field, 40)
    expect(field.drags).deep.equals([
      [
        [90, 100],
        [92, 90]
      ],
      [
        [70, 80],
        [70, 68]
      ],
      [
        [210, 320],
        [210, 300]
      ]
    ])
    expect(field.taps).deep.equals([
      [90, 100],
      [70, 80],
      [210, 320]
    ])
  })

  it('names a player not on the field, or the control covering him', async function () {
    this.timeout(10000)
    const gone = await pointOf(fakeField({ point: null }), 'f-cf').catch(
      (caught: unknown) => caught
    )
    expect(String(gone)).contains('Player f-cf is not on the field')
    const covered = await pointOf(fakeField({ point: 'Menu' }), 'f-cf').catch(
      (caught: unknown) => caught
    )
    expect(String(covered)).contains('Player f-cf is covered by "Menu"')
  })

  it('names the angle missing when the summary shows none', async function () {
    const error = await shownAngle(fakeField({ angle: 'no angle' })).catch(
      (caught: unknown) => caught
    )
    expect(String(error)).contains('No trajectory angle shown')
  })

  it('installs the scene probe before the page loads', async function () {
    const scripts: string[] = []
    await installSceneProbe({
      evaluateOnNewDocument: async (script: string) => {
        scripts.push(script)
        return { identifier: '1' }
      }
    })
    expect(scripts).deep.equals([FIELD_SCENE_PROBE])
    expect(scripts[0]).contains('window.qaRoots = []')
  })

  it('finds an unplated fielder at his body height in the scene', async function () {
    const field = fakeField()
    expect(await playerAt(field, 'P', 5)).deep.equals([90, 100])
    await playerAt(field, 'C')
    const scene = field.probes.filter(probe =>
      probe.includes("startsWith('player-offense-')")
    )
    expect(scene.some(probe => probe.includes('project(best.at.x, 5,'))).equals(
      true
    )
    expect(scene.some(probe => probe.includes('project(best.at.x, 1,'))).equals(
      true
    )
  })

  it('names the nameplates shown when the one asked for never shows', async function () {
    this.timeout(5000)
    const field = fakeField({ plateVisible: false })
    const evaluate = field.evaluate
    field.evaluate = async <T>(expression: string): Promise<T> =>
      expression.includes("querySelectorAll('[data-nameplate]')")
        ? ('P f-p hidden' as T)
        : await evaluate<T>(expression)
    const now = Date.now
    let clock = now()
    Date.now = () => (clock += 1000)
    try {
      const error = await playerAt(field, 'SS').catch(
        (caught: unknown) => caught
      )
      expect(String(error)).contains('Timed out waiting for the SS nameplate')
      expect(String(error)).contains('plates: P f-p hidden')
    } finally {
      Date.now = now
    }
  })

  it('measures the scoreboard through the field driver', async function () {
    const field = fakeField()
    expect(await measuredBoard(field)).deep.equals({ top: 40, width: 300 })
    expect(field.probes.at(-1)).contains('const project = (x, y, z)')
  })

  it("reads what the field offers from React's committed tree, not the host's stale fiber", async function () {
    expect(await offeredIds(committedField())).deep.equals(['f-ss', 'f-2b'])
  })

  it('offers nothing when there is no field', async function () {
    const field: FieldDriver = {
      evaluate: async <T>(expression: string) =>
        runInNewContext(expression, {
          document: { querySelector: () => null }
        }) as T,
      tap: async () => {},
      drag: async () => {}
    }
    expect(await offeredIds(field)).deep.equals([])
  })

  it('says what the screen and the committed field show when it offers no one wanted', async function () {
    const field = committedField()
    const evaluate = field.evaluate
    field.evaluate = async <T>(expression: string): Promise<T> =>
      expression.includes("getAttribute('data-moving')")
        ? (true as T)
        : await evaluate<T>(expression)
    const now = Date.now
    let clock = now()
    Date.now = () => (clock += 6000)
    try {
      const error = await tapOffered(field, 5).catch(
        (caught: unknown) => caught
      )
      expect(String(error)).contains(
        'The field offers no player 5; it offers ["f-ss","f-2b"]'
      )
      expect(String(error)).contains('the screen reads: Who fielded it?')
      expect(String(error)).contains('interaction {"kind":"fielding"}')
      expect(String(error)).contains('players f-ss* f-2b')
      expect(String(error)).contains('above scoring')
    } finally {
      Date.now = now
    }
  })
})
