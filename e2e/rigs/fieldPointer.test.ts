import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  advancePlayer,
  BASES,
  createPlayers,
  type FieldPlayer
} from '../../src/app/field/fieldModel'
import { FigureMotion } from '../../src/app/field/figureMotion'
import { runnerTargets } from '../../src/app/scoring/runnerDrag'
import {
  aimLanding,
  aimLandingAt,
  dragFielderTo,
  dropOfferedRunner,
  dropRunner,
  emptySpots,
  expectRunHome,
  FIELD_SCENE_PROBE,
  type FieldDriver,
  fielderPlace,
  type FielderSample,
  groundPoint,
  hideOffBag,
  installSceneProbe,
  leftBag,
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
  tapOffered,
  watchFielder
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

interface ScenePage extends FieldDriver {
  drags: Array<[Point, Point]>
  /** Draws one frame, `at` ms on the page's clock. */
  frame: (at: number) => void
  /** What `document.hidden` read each time the page was told of a change. */
  told: boolean[]
}

/** Where the page's camera stands, looking straight down. */
const EYE = { x: 0, y: 100.7, z: 0 }

/**
 * A camera 100 m above the ground the players stand on, whose page is 200
 * pixels square and shows a metre of that ground as a pixel: ground (x, z)
 * draws at (x + 100, z + 100).
 */
function overhead(): { camera: unknown; gl: unknown } {
  const vector = (x: number, y: number, z: number): any => ({
    x,
    y,
    z,
    clone: () => vector(x, y, z),
    set: vector,
    sub: (from: typeof EYE) => vector(x - from.x, y - from.y, z - from.z),
    project: () => {
      const scale = 100 / (EYE.y - y)
      return vector((x * scale) / 100, (-z * scale) / 100, 0)
    },
    // A point 50 m down the ray through the pointer.
    unproject: () => vector(x * 50, EYE.y - 50, -y * 50)
  })
  const position = vector(EYE.x, EYE.y, EYE.z)
  return {
    camera: { position, getWorldPosition: () => position },
    gl: {
      domElement: {
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 200, height: 200 })
      }
    }
  }
}

/**
 * A page at rest whose scene draws `players` where they are now, with a
 * nameplate for whoever plays `plated`. Each probe runs as page script;
 * `looked` is told as each one reads the scene.
 */
function scenePage(
  players: FieldPlayer[],
  plated?: string,
  looked: () => void = () => {}
): ScenePage {
  const figures = (): any[] =>
    players.map(({ id, team, position }) => ({
      name: team === 'runner' ? `player-offense-${id}` : `player-${id}`,
      getWorldPosition: () => ({ ...position })
    }))
  let clock = 0
  let earlier = 0
  const scene = {
    onAfterRender: () => {
      earlier++
    },
    traverse: (visit: (object: unknown) => void) => {
      looked()
      for (const object of [{ name: 'grass' }, ...figures()]) visit(object)
    },
    getObjectByName: (name: string) => figures().find(one => one.name === name)
  }
  const state = { scene, ...overhead() }
  const atRest: Record<string, string> = {
    'data-moving': '',
    'data-presentation': 'none'
  }
  const told: boolean[] = []
  // A browser's own `hidden` is its prototype's, so a page can cover it.
  const document: any = Object.assign(Object.create({ hidden: false }), {
    dispatchEvent: (event: { type: string }) => {
      expect(event.type).equals('visibilitychange')
      told.push(document.hidden)
    }
  })
  const page = {
    Event: class {
      constructor(readonly type: string) {}
    },
    setTimeout,
    window: {
      qaRoots: [
        { current: { memoizedProps: { value: { getState: () => state } } } }
      ]
    },
    document: Object.assign(document, {
      querySelector: (selector: string) =>
        selector === '[aria-label="Baseball field"]'
          ? { getAttribute: (name: string) => atRest[name] }
          : plated != null && selector.includes(`data-position="${plated}"`)
            ? {
                getAttribute: () => plated,
                getBoundingClientRect: () => {
                  const { position } = players.find(one => one.id === plated)!
                  // His plate is 20 pixels up the page from him.
                  return {
                    x: position.x + 90,
                    y: position.z + 75,
                    width: 20,
                    height: 10
                  }
                }
              }
            : null
    }),
    getComputedStyle: () => ({ visibility: 'visible' }),
    performance: { now: () => clock }
  }
  const drags: Array<[Point, Point]> = []
  return {
    evaluate: async <T>(expression: string) =>
      JSON.parse(JSON.stringify(runInNewContext(expression, page))) as T,
    tap: async () => {},
    drag: async (from, to) => {
      drags.push([from, to])
    },
    drags,
    told,
    frame: at => {
      clock = at
      const before = earlier
      scene.onAfterRender()
      expect(earlier, "the scene's own").equals(before + 1)
    }
  }
}

/** The second baseman on second base, and his own place. */
const BAG = BASES[2]
const atSecond = (): {
  player: FieldPlayer
  home: { x: number; z: number }
} => {
  const player = createPlayers().find(one => one.id === '2B')!
  const home = player.position
  return { player: { ...player, position: { ...BAG } }, home }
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

  it('drags a fielder by his plate until he stands on a ground point', async function () {
    const home = atSecond().home
    const field = scenePage(createPlayers(), '2B')
    await dragFielderTo(field, '2B', BAG)
    const [[from, to]] = field.drags
    expect(from[0]).closeTo(home.x + 100, 0.001)
    expect(from[1]).closeTo(home.z + 80, 0.001)
    // The pointer stays as far from him as it was on his plate.
    expect(to[0]).closeTo(BAG.x + 100, 0.001)
    expect(to[1]).closeTo(BAG.z + 80, 0.001)
  })

  it("names the spots with no fielder on them, never a runner's", async function () {
    const players = createPlayers()
    const fielders = players.filter(player => player.team === 'defense')
    expect(await emptySpots(scenePage(fielders))).deep.equals([])
    const second = players.find(player => player.id === '2B')!
    second.position = { ...BAG }
    expect(await emptySpots(scenePage(players))).deep.equals(['2B'])
  })

  it('waits for the fielders to stand still before it looks for an empty spot', async function () {
    const { player, home } = atSecond()
    const fielders = createPlayers().filter(
      one => one.team === 'defense' && one.id !== '2B'
    )
    let looks = 0
    const field = scenePage([...fielders, player], undefined, () => {
      looks++
      if (looks === 2) player.position = { x: 5, z: -42 }
      if (looks === 3) player.position = { ...home }
    })
    expect(await emptySpots(field)).deep.equals([])
    expect(looks).equals(4)
  })

  it('says when the fielders never stand still', async function () {
    const { player } = atSecond()
    const field = scenePage([player], undefined, () => {
      player.position = { x: player.position.x + 1, z: player.position.z }
    })
    const now = Date.now
    let clock = now()
    Date.now = () => (clock += 20000)
    try {
      const error = await emptySpots(field).catch((caught: unknown) => caught)
      expect(String(error)).contains(
        'Timed out waiting for the fielders to stand still'
      )
    } finally {
      Date.now = now
    }
  })

  it('samples a fielder in every frame drawn until it is read, found by his plate or by his spot', async function () {
    for (const plated of ['2B', undefined]) {
      const players = createPlayers()
      const second = players.find(player => player.id === '2B')!
      // His plate finds him away from his spot; without one he is at it.
      if (plated != null) second.position = { ...BAG }
      const start = { ...second.position }
      const field = scenePage(players, plated)
      const read = await watchFielder(field, '2B')
      field.frame(10)
      second.position = { x: 3, z: -40 }
      field.frame(26)
      expect(await read()).deep.equals([
        { at: 10, ...start },
        { at: 26, x: 3, z: -40 }
      ])
      field.frame(42)
      expect(await read(), 'sampling goes on').length(2)
    }
  })

  it('hides the page once a fielder leaves the bag, and shows it again', async function () {
    const players = createPlayers()
    const second = players.find(player => player.id === '2B')!
    const field = scenePage(players, '2B')
    const tab = await hideOffBag(field, '2B', BAG)
    const hidden = tab.hidden()
    // Away from the bag before he has been on it, on it, and a tag's move.
    for (const x of [BAG.x + 9, BAG.x, BAG.x + 0.9]) {
      second.position = { x, z: BAG.z }
      field.frame(0)
      expect(await field.evaluate('document.hidden'), `${x}`).equals(false)
    }
    second.position = { x: BAG.x + 2, z: BAG.z }
    field.frame(16)
    await hidden
    expect(field.told).deep.equals([true])
    expect(await fielderPlace(field, '2B')).deep.equals(second.position)
    await tab.show()
    expect(field.told).deep.equals([true, false])
    // Shown again, it stays so.
    second.position = { ...BAG }
    field.frame(32)
    second.position = { x: BAG.x + 2, z: BAG.z }
    field.frame(48)
    expect(await field.evaluate('document.hidden')).equals(false)
  })

  it('says when the fielder never left the bag', async function () {
    const tab = await hideOffBag(scenePage(createPlayers()), '2B', BAG)
    const now = Date.now
    let clock = now()
    Date.now = () => (clock += 20000)
    try {
      const error = await tab.hidden().catch((caught: unknown) => caught)
      expect(String(error)).contains('The 2B never left the bag')
    } finally {
      Date.now = now
    }
  })

  it('has no fielder to watch on an empty field', async function () {
    const error = await watchFielder(scenePage([]), '2B').catch(
      (caught: unknown) => caught
    )
    expect(String(error)).contains('No fielder at 2B')
  })

  describe('a fielder leaving the bag', function () {
    const sample = (at: number, x: number, z = BAG.z): FielderSample => ({
      at,
      x,
      z
    })
    /** He stands on the bag for two frames, then goes home as the app's run draws him. */
    const run = (): FielderSample[] => {
      const { player, home } = atSecond()
      const samples = [sample(0, BAG.x), sample(16, BAG.x)]
      player.target = { ...home }
      for (let at = 32; at < 3000; at += 16) {
        advancePlayer(player, 0.016)
        samples.push({ at, ...player.position })
      }
      return samples
    }
    /** The same, slid home as the app draws any other change of place. */
    const slide = (): FielderSample[] => {
      const { player, home } = atSecond()
      const motion = new FigureMotion()
      const samples: FielderSample[] = []
      for (let at = 0; at < 3000; at += 16) {
        if (at === 32) player.position = { ...home }
        const [figure] = motion.figures([player])
        motion.step(0.016, { reducedMotion: false, follows: () => false })
        const { x, z } = motion.look(figure.key, player)
        samples.push({ at, x, z })
      }
      return samples
    }

    it('starts at the first frame more than 1 m off it', function () {
      const samples = [
        sample(0, 9),
        sample(16, 4),
        sample(32, 0.5),
        sample(48, -0.9),
        sample(64, 1.2),
        sample(80, 6)
      ]
      expect(leftBag(samples, BAG)).equals(samples[4])
      // He ran onto it and only moved there, or never came to it.
      expect(leftBag(samples.slice(0, 4), BAG)).equals(undefined)
      expect(leftBag(samples.slice(0, 2), BAG)).equals(undefined)
    })

    it('passes the run home', function () {
      expectRunHome(run(), '2B', BAG)
    })

    it('fails a slide, which is over in 250 ms', function () {
      expect(() => {
        expectRunHome(slide(), '2B', BAG)
      }).throws('metres the 2B has left to run after')
    })

    it('fails a fielder who stays, turns back, stops short or is not seen for long enough', function () {
      const samples = run()
      const fails = (seen: FielderSample[], why: string): void => {
        expect(() => {
          expectRunHome(seen, '2B', BAG)
        }).throws(why)
      }
      fails(samples.slice(0, 2), 'The 2B never left the bag in 2 frames')
      fails(samples.slice(0, 12), 'a frame 250 ms after the 2B left the bag')
      fails(samples.slice(0, 24), 'metres the 2B ended from his spot')
      fails([...samples, sample(3000, BAG.x)], 'metres from his spot')
    })
  })
})
