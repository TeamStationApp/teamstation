/**
 * Scoring on the 3D field the way a scorer does: with a pointer. A fielder is
 * dragged to where the ball was fielded (or tapped where he stands), the
 * trajectory is dragged up or down, and a runner is dragged onto Safe or Out.
 *
 * A player is found by his nameplate, which names where he plays
 * (`data-position`), and the field picks the player whose plate a press
 * lands on. Every press and drag is a maestro-d command (`maestroDriver`);
 * the page is only read, through `evalBrowserScript`.
 */
import { expect } from 'chai'

import {
  BASES,
  createPlayers,
  type GroundPoint
} from '../../src/app/field/fieldModel'
import { TERRAIN } from '../../src/app/field/terrain'
import { runnerTargets } from '../../src/app/scoring/runnerDrag'
import { BOARD_BOUNDS, FIELD_SCENE_PROBE, THREE_STATE } from './fieldScene.cjs'
import { scriptLiteral } from './pageScript'

type Point = [number, number]

/** Where each position stands before a play, from the field's own model. */
const HOME_SPOTS = new Map(
  createPlayers().map(player => [player.id, player.position])
)

/** What the field needs of a browser: a probe, a tap and a drag. */
export interface FieldDriver {
  /** The JSON value of `expression`, evaluated in the page. */
  evaluate: <T>(expression: string) => Promise<T>
  tap: (at: Point) => Promise<void>
  drag: (from: Point, to: Point) => Promise<void>
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The parts of a maestro-d device the field uses. */
export interface MaestroField {
  evalBrowserScript: (options: {
    script: string
    output: string
  }) => Promise<unknown>
  vars: () => Promise<Record<string, string>>
  tapOnPoint: (options: { point: string }) => Promise<unknown>
  dragAndDrop: (options: {
    from: { point: string }
    to: { point: string }
    duration?: number
  }) => Promise<unknown>
}

export function maestroDriver(m: MaestroField): FieldDriver {
  const point = ([x, y]: Point): string => `${Math.round(x)},${Math.round(y)}`
  return {
    evaluate: async <T>(expression: string) => {
      await m.evalBrowserScript({
        script: `return JSON.stringify(${expression})`,
        output: 'fieldProbe'
      })
      return JSON.parse((await m.vars()).fieldProbe) as T
    },
    tap: async at => {
      await m.tapOnPoint({ point: point(at) })
    },
    drag: async (from, to) => {
      await m.dragAndDrop({
        from: { point: point(from) },
        to: { point: point(to) },
        duration: 600
      })
    }
  }
}

/** Polls `expression` until it is true, or fails with `what`. */
async function until(
  field: FieldDriver,
  expression: string,
  what: string,
  timeout = 15000
): Promise<void> {
  const end = Date.now() + timeout
  while (!(await field.evaluate<boolean>(expression))) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await pause(100)
  }
}

/** Waits until no player on the field is moving and no play is being shown. */
export async function atRest(field: FieldDriver): Promise<void> {
  await until(
    field,
    `(() => { const f = document.querySelector('[aria-label="Baseball field"]'); return f != null && f.getAttribute('data-moving') === '' && f.getAttribute('data-presentation') === 'none' })()`,
    'the field to come to rest',
    30000
  )
}

/**
 * The centre of the nameplate of whoever plays `position` (P … RF, or R1–R3
 * for a runner at rest), once it stays put: the
 * view moves after an outcome is chosen, and a press at a moving plate
 * misses it. The pitcher wears no plate (the scoreboard names him), nor does
 * a nameless stand-in: they are found in the scene, on a page with the scene
 * probe.
 */
export async function playerAt(
  field: FieldDriver,
  position: string,
  bodyHeight = 1
): Promise<Point> {
  const selector = scriptLiteral(
    `[data-nameplate][data-position="${position}"]`
  )
  // Without a plate (the pitcher, or a nameless stand-in at an empty
  // position), the fielder nearest the position's usual spot in the scene.
  const spot = HOME_SPOTS.get(position)
  const plate = `(() => { const n = document.querySelector(${selector}); if (n == null || getComputedStyle(n).visibility !== 'visible') return null; const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
  const read =
    spot == null || position.startsWith('R')
      ? plate
      : `(${plate} || (() => { ${THREE_STATE}; if (three == null) return null; let best; three.scene.traverse(o => { if (!o.name.startsWith('player-') || o.name.startsWith('player-offense-')) return; const at = o.getWorldPosition(three.camera.position.clone()); const d = (at.x - ${spot.x}) ** 2 + (at.z - ${spot.z}) ** 2; if (best == null || d < best.d) best = { d, at } }); return best == null ? null : project(best.at.x, ${bodyHeight}, best.at.z) })())`
  // A press while players still run to their places is lost to the motion.
  await atRest(field)
  try {
    await until(field, `${read} != null`, `the ${position} nameplate`)
  } catch (error) {
    const shown = await field.evaluate<string>(
      `[...document.querySelectorAll('[data-nameplate]')].map(n => n.getAttribute('data-position') + ' ' + n.getAttribute('data-nameplate') + ' ' + getComputedStyle(n).visibility).join('; ')`
    )
    throw new Error(`${String(error)}; plates: ${shown}`)
  }
  let last = await field.evaluate<Point>(read)
  for (let tries = 0; tries < 50; tries++) {
    await pause(100)
    const next = await field.evaluate<Point>(read)
    if (Math.abs(next[0] - last[0]) < 1 && Math.abs(next[1] - last[1]) < 1)
      return next
    last = next
  }
  return last
}

/**
 * Drags the fielder at `position` to where the ball was fielded: `up` pixels
 * up the screen, towards the outfield (negative is towards home), and
 * `right` pixels across.
 */
export async function placeFielder(
  field: FieldDriver,
  position: string,
  up = 12,
  right = 0
): Promise<void> {
  const from = await playerAt(field, position)
  await field.drag(from, [from[0] + right, from[1] - up])
}

/** Taps the fielder at `position`, taking the ball where he stands. */
export async function tapFielder(
  field: FieldDriver,
  position: string
): Promise<void> {
  await field.tap(await playerAt(field, position))
}

const TRAJECTORY = `document.querySelector('[aria-label^="Drag up and down for ball trajectory."]') != null`

/** The angle the trajectory control shows, from the screen's summary. */
export async function shownAngle(field: FieldDriver): Promise<number> {
  const text = await field.evaluate<string>(
    `[...document.querySelectorAll('[aria-live]')].map(n => n.textContent).join(' ')`
  )
  const angle = /(-?\d+)°/.exec(text)
  if (angle == null) throw new Error(`No trajectory angle shown: ${text}`)
  return Number(angle[1])
}

/**
 * Drags the trajectory to `angle` and lets go, which accepts it; with no
 * angle, a tap accepts the one shown. Half a degree a pixel, up for higher.
 */
export async function setTrajectory(
  field: FieldDriver,
  angle?: number
): Promise<void> {
  await until(field, TRAJECTORY, 'the trajectory control')
  const centre = await field.evaluate<Point>(
    `(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
  )
  const up = angle == null ? 0 : (angle - (await shownAngle(field))) * 2
  if (up === 0) await field.tap(centre)
  else await field.drag(centre, [centre[0], centre[1] - up])
}

/** What can run a script in a page before the page's own: a browser tab. */
export interface ScenePreloader {
  evaluateOnNewDocument: (script: string) => Promise<unknown>
}

/**
 * Keeps React's fiber roots on `window.qaRoots`, through a stand-in for the
 * devtools hook (`FIELD_SCENE_PROBE`), so `dropRunner` can read where the
 * bases draw.
 */
export async function installSceneProbe(tab: ScenePreloader): Promise<void> {
  await tab.evaluateOnNewDocument(FIELD_SCENE_PROBE)
}

export { FIELD_SCENE_PROBE }

/** Project the corners of the rendered scoreboard meshes through the mounted camera. */
export async function measuredBoard(
  field: FieldDriver
): Promise<{ top: number; width: number }> {
  return await field.evaluate<{ top: number; width: number }>(`(() => {
    ${THREE_STATE}
    ${BOARD_BOUNDS}
  })()`)
}

/** Where ground point (x, z), `y` up, draws on the page, through the live camera. */
export async function groundPoint(
  field: FieldDriver,
  x: number,
  z: number,
  y = 0
): Promise<Point> {
  return await field.evaluate<Point>(`(() => {
    ${THREE_STATE}
    if (three == null) throw new Error('No field scene: install the scene probe')
    return project(${x}, ${y}, ${z})
  })()`)
}

/** Where the runner standing nearest base `base` draws, through the scene probe. */
export async function runnerAt(
  field: FieldDriver,
  base: number
): Promise<Point> {
  const { x, z } = BASES[base]
  return await field.evaluate<Point>(`(() => {
    ${THREE_STATE}
    if (three == null) throw new Error('No field scene: install the scene probe')
    let best
    three.scene.traverse(o => {
      if (!o.name.startsWith('player-offense-')) return
      const at = o.getWorldPosition(three.camera.position.clone())
      const d = (at.x - ${x}) ** 2 + (at.z - ${z}) ** 2
      if (best == null || d < best.d) best = { d, at }
    })
    if (best == null || best.d > 36) throw new Error('No runner near base ${base}')
    return project(best.at.x, 1, best.at.z)
  })()`)
}

/**
 * How high above the ground the app anchors a runner's Safe and Out targets:
 * `FieldScene`'s `screenAnchor` (src/app/field/FieldScene.tsx) projects a
 * base at `new Vector3(x, 9, z)`, not on the ground. The app keeps it as a
 * literal, so it is named here; change both together.
 */
export const RUNNER_TARGET_HEIGHT = 9

/**
 * The centre of the Safe or Out target a runner dragged towards base `to`
 * is dropped on. The screen lays the targets out beside the base the runner
 * is headed for (`runnerTargets`), in the field's own box, so the point is
 * known before the press: one maestro-d drag from the runner straight onto
 * it carries him past halfway and onto the decision.
 */
export async function runnerTargetPoint(
  field: FieldDriver,
  to: number,
  decision: 'Safe' | 'Out'
): Promise<Point> {
  const { x, z } = BASES[to % 4]
  const [anchorX, anchorY, left, top, width, height] = await field.evaluate<
    [number, number, number, number, number, number]
  >(`(() => {
    ${THREE_STATE}
    if (three == null) throw new Error('No field scene: install the scene probe')
    const box = three.gl.domElement.getBoundingClientRect()
    const at = project(${x}, ${RUNNER_TARGET_HEIGHT}, ${z})
    return [at[0] - box.x, at[1] - box.y, box.x, box.y, box.width, box.height]
  })()`)
  const targets = runnerTargets({ x: anchorX, y: anchorY }, width, height, to)
  const rect = decision === 'Safe' ? targets.safe : targets.out
  return [left + rect.x + rect.width / 2, top + rect.y + rect.height / 2]
}

/**
 * Drags the runner standing at `base` (1–3) towards the next base (`next`)
 * or back (`back`), or holds him where he is (`stay`), and drops him on Safe
 * or Out: one press-hold-drag-release from where he stands onto the target
 * the screen shows for the base he is then headed for.
 * Runners wear no plates in a play, so the page needs the scene probe
 * (`installSceneProbe`).
 */
export async function dropRunner(
  field: FieldDriver,
  base: number,
  decision: 'Safe' | 'Out',
  towards: 'next' | 'stay' | 'back' = 'next'
): Promise<void> {
  const from = await runnerAt(field, base)
  const to =
    towards === 'next' ? base + 1 : towards === 'back' ? base - 1 : base
  await field.drag(from, await runnerTargetPoint(field, to, decision))
  // The screen asks why he moved once he has run there.
  await atRest(field)
}

/**
 * The field host's React pointer may still reference the previous render.
 * Find its interaction owner in the tree that React actually committed.
 */
const currentFieldFiber = `(() => {
  const host = document.querySelector('[aria-label="Baseball field"]')
  if (host == null) return null
  const key = Object.keys(host).find(name => name.startsWith('__reactFiber$'))
  if (key == null) return null
  let root = host[key]
  while (root.return != null) root = root.return
  function find(fiber, owner) {
    if (fiber.memoizedProps != null && fiber.memoizedProps.interaction != null) owner = fiber
    if (fiber.stateNode === host) return owner
    for (let child = fiber.child; child != null; child = child.sibling) {
      const found = find(child, owner)
      if (found != null) return found
    }
    return null
  }
  return find(root.stateNode.current, null)
})()`

/**
 * The players the field offers to be pressed, in its own order: what a
 * scorer may pick at this step (`interaction.selectableIds`).
 */
export async function offeredIds(field: FieldDriver): Promise<string[]> {
  return await field.evaluate<string[]>(
    `(${currentFieldFiber})?.memoizedProps.interaction.selectableIds ?? []`
  )
}

/**
 * Why a field offers nothing: what the screen reads, in short, and the
 * field's own interaction and players, with which hold the ball.
 */
async function screenText(field: FieldDriver): Promise<string> {
  return await field.evaluate<string>(`(() => {
    const text = document.body.innerText.replace(/\\s+/g, ' ').slice(0, 600)
    const fiber = ${currentFieldFiber}
    if (fiber != null) {
      const props = fiber.memoizedProps
      const { selectableIds, ...interaction } = props.interaction
      const presentation = props.presentation == null ? 'none'
        : props.presentation.id + ' ' + props.presentation.stage +
          (props.presentationPaused ? ' paused' : '')
      const players = (props.players || []).map(player =>
        player.id + (player.hasBall ? '*' : '') + (player.emptyPosition ? '?' : ''))
      // The screens above: each one's props that are true, and whether the
      // scoring screen counts itself obscured (a menu or an overlay open).
      const above = []
      for (let up = fiber.return, depth = 0; up != null && depth < 40; up = up.return, depth++) {
        const own = up.memoizedProps
        if (own == null || typeof own !== 'object') continue
        const set = Object.keys(own).filter(name => own[name] === true)
        if (own.remoteUpdates != null && own.remoteUpdates.obscured) set.push('obscured')
        if (set.length > 0) above.push(set.join(','))
      }
      return text + ' | interaction ' + JSON.stringify(interaction) +
        ' | players ' + players.join(' ') + ' | presentation ' + presentation +
        ' | above ' + above.join(' / ')
    }
    return text + ' (no interaction)'
  })()`)
}

/**
 * The first player the field offers that `wanted` accepts, once it offers
 * him: a step that has just begun may not have drawn its choices yet.
 */
async function offeredWhere(
  field: FieldDriver,
  wanted: (ids: string[]) => string | undefined,
  what: string
): Promise<string> {
  const end = Date.now() + 10000
  for (;;) {
    await atRest(field)
    const ids = await offeredIds(field)
    const id = wanted(ids)
    if (id != null) return id
    if (Date.now() > end)
      throw new Error(
        `The field offers no ${what}; it offers ${JSON.stringify(ids)}; the screen reads: ${await screenText(field)}`
      )
    await pause(100)
  }
}

/** The `index`-th player the field offers, once it offers him. */
async function offered(field: FieldDriver, index: number): Promise<string> {
  return await offeredWhere(field, ids => ids[index], `player ${index}`)
}

/**
 * Where the player with field id `id` draws and a scorer can press him: his
 * nameplate, or his figure through the scene probe when he wears none (the
 * pitcher, runners) or a control covers the plate. A player both covered
 * fails, naming the control on top, rather than pressing it, once he has had
 * three seconds to come out from under it: the field still moving, as it
 * can be for longer on a machine that draws slowly.
 */
export async function pointOf(field: FieldDriver, id: string): Promise<Point> {
  const end = Date.now() + 3000
  for (;;) {
    const at = await pointNow(field, id)
    if (typeof at !== 'string' || Date.now() > end) {
      if (at == null) throw new Error(`Player ${id} is not on the field`)
      if (typeof at === 'string')
        throw new Error(`Player ${id} is covered by "${at}"`)
      return at
    }
    await pause(100)
  }
}

/** `pointOf`'s one look: a point, the control covering him, or nothing. */
async function pointNow(
  field: FieldDriver,
  id: string
): Promise<Point | string | null> {
  return await field.evaluate<Point | string | null>(`(() => {
    const field = document.querySelector('[aria-label="Baseball field"]')
    const plate = document.querySelector(${JSON.stringify(`[data-nameplate="${id}"]`)})
    // What is on top at a point, when it is not the field or this plate.
    const cover = (x, y) => {
      const top = document.elementFromPoint(x, y)
      if (top == null || field.contains(top) || (plate != null && plate.contains(top))) return null
      const named = top.closest('[aria-label]')
      return named == null ? top.tagName : named.getAttribute('aria-label')
    }
    let covered = null
    if (plate != null && getComputedStyle(plate).visibility === 'visible') {
      const r = plate.getBoundingClientRect()
      const centre = [r.x + r.width / 2, r.y + r.height / 2]
      covered = cover(...centre)
      if (covered == null) return centre
    }
    ${THREE_STATE}
    if (three == null) return covered
    const figure = three.scene.getObjectByName(${JSON.stringify(`player-${id}`)})
    if (figure == null) return covered
    const world = figure.getWorldPosition(three.camera.position.clone())
    const point = project(world.x, 1, world.z)
    const over = cover(...point)
    return over == null ? point : over
  })()`)
}

/**
 * Drags the `index`-th player the field offers `up` pixels up the screen
 * and `right` across: where he took the ball, or the relay's next defender.
 */
export async function placeOffered(
  field: FieldDriver,
  index = 0,
  up = 12,
  right = 0
): Promise<void> {
  const id = await offered(field, index)
  const from = await pointOf(field, id)
  await field.drag(from, [from[0] + right, from[1] - up])
}

/** Taps the `index`-th player the field offers, where he stands. */
export async function tapOffered(field: FieldDriver, index = 0): Promise<void> {
  const id = await offered(field, index)
  await field.tap(await pointOf(field, id))
}

/**
 * The base the last runner the field offers stands nearest, once it offers
 * one. The page needs the scene probe.
 */
export async function offeredRunnerBase(field: FieldDriver): Promise<number> {
  const id = await offeredWhere(
    field,
    ids => {
      const last = ids.at(-1)
      return last?.startsWith('offense-') === true ? last : undefined
    },
    'runner'
  )
  const base = await field.evaluate<number>(`(() => {
    ${THREE_STATE}
    const figure = three.scene.getObjectByName(${JSON.stringify(`player-${id}`)})
    const at = figure.getWorldPosition(three.camera.position.clone())
    const bases = ${JSON.stringify(BASES)}
    let best = 0
    bases.forEach((b, i) => { if ((b.x - at.x) ** 2 + (b.z - at.z) ** 2 < (bases[best].x - at.x) ** 2 + (bases[best].z - at.z) ** 2) best = i })
    return best
  })()`)
  return Number(base)
}

/**
 * Drags the last runner the field offers towards the next base, or holds
 * him on his own, and drops him on Safe or Out. The page needs the scene
 * probe.
 */
export async function dropOfferedRunner(
  field: FieldDriver,
  decision: 'Safe' | 'Out',
  advance = false
): Promise<void> {
  const base = await offeredRunnerBase(field)
  await dropRunner(field, base, decision, advance ? 'next' : 'stay')
}

/**
 * Drags where the ball was hit, for a home run, from the middle of the field
 * to (`x`, `y`): fractions of the field's width and height from its top
 * left. A press let go without moving places nothing.
 */
export async function aimLanding(
  field: FieldDriver,
  x: number,
  y: number
): Promise<void> {
  await until(
    field,
    `document.querySelector('[aria-label^="Drag where the ball was hit"]') != null`,
    'the landing prompt'
  )
  const rect = await field.evaluate<[number, number, number, number]>(
    `(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`
  )
  await field.drag(
    [rect[0] + rect[2] / 2, rect[1] + rect[3] / 2],
    [rect[0] + rect[2] * x, rect[1] + rect[3] * y]
  )
}

/**
 * Drags where the ball was hit, for a home run, onto ground point (`x`, `z`)
 * through the live camera. The page needs the scene probe.
 */
export async function aimLandingAt(
  field: FieldDriver,
  x: number,
  z: number
): Promise<void> {
  await until(
    field,
    `document.querySelector('[aria-label^="Drag where the ball was hit"]') != null`,
    'the landing prompt'
  )
  const rect = await field.evaluate<[number, number, number, number]>(
    `(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`
  )
  await field.drag(
    [rect[0] + rect[2] / 2, rect[1] + rect[3] / 2],
    await groundPoint(field, x, z)
  )
}

/**
 * Page script that leaves `three`, `place` (where an object is drawn on the
 * ground) and `name`, the scene's name for the fielder at `position`: the one
 * his nameplate names wherever he stands, or without a plate the fielder
 * nearest the position's usual spot.
 */
function findFielder(position: string): string {
  const spot = HOME_SPOTS.get(position)!
  return `
    ${THREE_STATE}
    if (three == null) throw new Error('No field scene: install the scene probe')
    const place = o => {
      const { x, z } = o.getWorldPosition(three.camera.position.clone())
      return { x, z }
    }
    const plate = document.querySelector(${scriptLiteral(`[data-nameplate][data-position="${position}"]`)})
    let name = plate == null ? undefined : 'player-' + plate.getAttribute('data-nameplate')
    if (name == null) {
      let nearest = Infinity
      three.scene.traverse(o => {
        if (!o.name.startsWith('player-') || o.name.startsWith('player-offense-')) return
        const at = place(o)
        const d = (at.x - ${spot.x}) ** 2 + (at.z - ${spot.z}) ** 2
        if (d < nearest) { nearest = d; name = o.name }
      })
    }
    if (name == null) throw new Error('No fielder at ' + ${scriptLiteral(position)})
  `
}

/**
 * Drags the fielder at `position` onto ground point `point`, through the live
 * camera. A mouse keeps a fielder as far from the ground under it as where it
 * took hold of him (`beginMove`), and it takes him by his nameplate, above
 * his head: it lets go that far from `point`. The page needs its scene found
 * (`installSceneProbe`, or a driver that finds it).
 */
export async function dragFielderTo(
  field: FieldDriver,
  position: string,
  point: GroundPoint
): Promise<void> {
  const from = await playerAt(field, position)
  const held = await field.evaluate<GroundPoint>(`(() => {
    ${findFielder(position)}
    const { camera, gl } = three
    const box = gl.domElement.getBoundingClientRect()
    const eye = camera.getWorldPosition(camera.position.clone())
    const ray = camera.position.clone().set(
      ((${from[0]} - box.x) / box.width) * 2 - 1,
      1 - ((${from[1]} - box.y) / box.height) * 2,
      0.5
    ).unproject(camera).sub(eye)
    const along = (${TERRAIN.players} - eye.y) / ray.y
    const at = place(three.scene.getObjectByName(name))
    return { x: eye.x + ray.x * along - at.x, z: eye.z + ray.z * along - at.z }
  })()`)
  await field.drag(
    from,
    await groundPoint(
      field,
      point.x + held.x,
      point.z + held.z,
      TERRAIN.players
    )
  )
}

const apart = (a: GroundPoint, b: GroundPoint): number =>
  Math.hypot(a.x - b.x, a.z - b.z)

/** The nine positions a defense stands at: `HOME_SPOTS` has the runners' too. */
const DEFENSE = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF']

/** Where every defensive figure is drawn on the ground, by its name. */
async function fielders(
  field: FieldDriver
): Promise<Record<string, GroundPoint>> {
  return await field.evaluate<Record<string, GroundPoint>>(`(() => {
    ${THREE_STATE}
    if (three == null) throw new Error('No field scene: install the scene probe')
    const places = {}
    three.scene.traverse(o => {
      if (!o.name.startsWith('player-') || o.name.startsWith('player-offense-')) return
      const at = o.getWorldPosition(three.camera.position.clone())
      places[o.name] = { x: at.x, z: at.z }
    })
    return places
  })()`)
}

/**
 * The fielding positions with nobody on their spot once the field is still.
 * `data-moving` names runners alone, so the fielders are still once none of
 * them has moved between two looks.
 */
export async function emptySpots(field: FieldDriver): Promise<string[]> {
  await atRest(field)
  const end = Date.now() + 30000
  let places = await fielders(field)
  for (;;) {
    await pause(250)
    const last = places
    places = await fielders(field)
    const names = Object.keys(places)
    const still =
      names.length === Object.keys(last).length &&
      names.every(
        name => last[name] != null && apart(places[name], last[name]) < 0.01
      )
    if (still) break
    if (Date.now() > end)
      throw new Error('Timed out waiting for the fielders to stand still')
  }
  const points = Object.values(places)
  return DEFENSE.filter(position => {
    const spot = HOME_SPOTS.get(position)!
    return !points.some(point => apart(point, spot) < 0.5)
  })
}

/** Where a fielder was drawn in one frame, `at` ms on the page's own clock. */
export interface FielderSample extends GroundPoint {
  at: number
}

/**
 * Notes where the fielder at `position` is in every frame the field draws,
 * inside the page, from now until the function it answers is called, which
 * answers the samples. It notes them as the scene is drawn: between two
 * frames a figure can already be where the game has him, and not yet where
 * the next frame draws him. He is found as `findFielder` says.
 */
export async function watchFielder(
  field: FieldDriver,
  position: string
): Promise<() => Promise<FielderSample[]>> {
  const key = scriptLiteral(position)
  await field.evaluate<boolean>(`(() => {
    ${findFielder(position)}
    const { scene } = three
    const samples = []
    const before = scene.onAfterRender
    scene.onAfterRender = function (...drawn) {
      before.apply(this, drawn)
      const figure = scene.getObjectByName(name)
      if (figure != null) samples.push({ at: performance.now(), ...place(figure) })
    }
    const read = () => {
      scene.onAfterRender = before
      return samples
    }
    window.qaWatched = { ...window.qaWatched, [${key}]: read }
    return true
  })()`)
  return async () =>
    await field.evaluate<FielderSample[]>(`window.qaWatched[${key}]()`)
}

/** Where the fielder at `position` is drawn now, found as `findFielder` says. */
export async function fielderPlace(
  field: FieldDriver,
  position: string
): Promise<GroundPoint> {
  return await field.evaluate<GroundPoint>(`(() => {
    ${findFielder(position)}
    return place(three.scene.getObjectByName(name))
  })()`)
}

/** A page hidden as the fielder left the bag: `hideOffBag`. */
export interface HiddenPage {
  /** Waits until he has left the bag and the page is hidden. */
  hidden: () => Promise<void>
  /** Shows the page again. */
  show: () => Promise<void>
}

/**
 * Hides the page, as another tab in front of it does, once a frame has drawn
 * the fielder at `position` more than 1 m from `bag` after one within 1 m of
 * it: on his way from it. Asked from outside the page, his run of half a
 * second could be over first.
 */
export async function hideOffBag(
  field: FieldDriver,
  position: string,
  bag: GroundPoint
): Promise<HiddenPage> {
  await field.evaluate<boolean>(`(() => {
    ${findFielder(position)}
    const { scene } = three
    const before = scene.onAfterRender
    const tell = () => {
      document.dispatchEvent(new Event('visibilitychange'))
    }
    let reached = false
    scene.onAfterRender = function (...drawn) {
      before.apply(this, drawn)
      const figure = scene.getObjectByName(name)
      if (figure == null) return
      const at = place(figure)
      const off = Math.hypot(at.x - ${bag.x}, at.z - ${bag.z})
      if (off <= 1) reached = true
      if (!reached || off <= 1) return
      scene.onAfterRender = before
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      // The page redraws for it, which a frame under way cannot.
      setTimeout(tell, 0)
    }
    window.qaShowPage = () => {
      delete document.hidden
      tell()
      return true
    }
    return true
  })()`)
  return {
    hidden: async () => {
      const end = Date.now() + 30000
      while (!(await field.evaluate<boolean>('document.hidden'))) {
        if (Date.now() > end)
          throw new Error(`The ${position} never left the bag`)
        await pause(100)
      }
    },
    show: async () => {
      await field.evaluate<boolean>('window.qaShowPage()')
    }
  }
}

/**
 * The first sample more than 1 m from `bag` after one within 1 m of it: the
 * fielder leaving it. Neither his way onto the bag nor the small move of a
 * tag on it counts. Nothing when he never reached it, or never left.
 */
export function leftBag(
  samples: FielderSample[],
  bag: GroundPoint
): FielderSample | undefined {
  const on = samples.findIndex(sample => apart(sample, bag) <= 1)
  return on === -1
    ? undefined
    : samples.slice(on).find(sample => apart(sample, bag) > 1)
}

/**
 * Fails unless the fielder at `position` ran from `bag` to his spot: still
 * more than 1 m from it 250 ms after he left the bag, when a figure sliding
 * to a new place (`MOVE_MS`) would be there, and never farther from it in a
 * later frame.
 */
export function expectRunHome(
  samples: FielderSample[],
  position: string,
  bag: GroundPoint
): void {
  const spot = HOME_SPOTS.get(position)!
  const left = leftBag(samples, bag)
  if (left == null)
    expect.fail(
      `The ${position} never left the bag in ${samples.length} frames`
    )
  const run = samples.slice(samples.indexOf(left))
  const later = run.find(sample => sample.at >= left.at + 250)
  expect(later, `a frame 250 ms after the ${position} left the bag`).not.equals(
    undefined
  )
  expect(
    apart(later!, spot),
    `metres the ${position} has left to run after ${Math.round(later!.at - left.at)} ms`
  ).greaterThan(1)
  run.slice(1).forEach((sample, i) => {
    expect(
      apart(sample, spot),
      `metres from his spot, ${Math.round(sample.at - left.at)} ms after the ${position} left the bag`
    ).most(apart(run[i], spot) + 0.01)
  })
  expect(
    apart(run.at(-1)!, spot),
    `metres the ${position} ended from his spot`
  ).lessThan(0.5)
}
