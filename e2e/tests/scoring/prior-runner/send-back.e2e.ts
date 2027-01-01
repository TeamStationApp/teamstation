import { writeFileSync } from 'node:fs'

import { expect } from 'chai'
import { PerspectiveCamera } from 'three'

import { projectBases } from '../../../../src/app/field/baseProjection'
import {
  applyFieldCamera,
  SCORING_BOTTOM_EXTENSION,
  SCORING_CAMERA
} from '../../../../src/app/field/cameraModel'
import { topLift } from '../../../../src/app/field/fieldSafeArea'
import { scoringFrame } from '../../../../src/app/field/scoringFrame'
import { runnerTargets } from '../../../../src/app/scoring/runnerDrag'
import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { filmed } from '../../../rigs/scoring/motionSteps'
import {
  apiAs,
  type Bounds,
  type Node,
  openPhoneScorer,
  type PhoneScorer,
  type Proof,
  proofOf,
  replayStored,
  scorePath,
  sleep,
  until
} from '../../../rigs/scoring/phoneScorer'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * Sending a runner back to the base he held before the prior play, on the
 * native scoring field of an iPhone. Each scenario opens a game the
 * `prior-runner` world scored to where it starts:
 *
 * - first, second, timed: a drag of Mookie back sends him to the base he
 *   held, says so, and keeps the count and every pitch's time; the timed
 *   single is entered through the field and closed by the real Done timer,
 *   and the return survives reopening;
 * - pitched: after pitches the return asks first, Cancel leaves the game as
 *   it was, Yes sends him back; reopening keeps it, Undo takes it back and
 *   the next pitch counts;
 * - home: an optional advance from third stays scored;
 * - occupied: a retreat onto a held base does nothing;
 * - open: on a play still open, the return and a new advance are immediate.
 *
 * What the screen saved is read from the server, the stored game replayed
 * as the app's session opens it. Every point on the field is where a base
 * draws, projected as the scoring screen's own camera frames the field
 * (`landmarksOf`), so no point is fixed to one phone's layout.
 */

/**
 * An iPhone's portrait insets, under its 59-point island: the real scoring
 * screen reports no projection of its bases (only a fixture page could pass
 * `onBaseProjection`), so the frame is worked out from these.
 */
const INSETS = { top: 59, bottom: 34, left: 0, right: 0 }

interface Point {
  x: number
  y: number
  duration?: number
}

/** Where the bases draw, home to third, and the Safe chip at third. */
interface Landmarks {
  feet: Point[]
  bodies: Point[]
  safe: Point
}

/**
 * The bases a `width` × `height` window's scoring field draws, in window
 * points: `scoringFrame`, the field's camera and `projectBases`, as the
 * screen and its canvas run them. The canvas spans the field column and
 * rises `topLift` above the window's top (`fieldHolderStyle`).
 */
function landmarksOf(width: number, height: number): Landmarks {
  const frame = scoringFrame({
    width,
    height,
    insets: INSETS,
    platform: 'ios'
  })
  const lift = topLift(INSETS.top, 'ios')
  const canvas = {
    x: 0,
    y: -lift,
    width: frame.fieldWidth,
    height: height + lift
  }
  const camera = new PerspectiveCamera()
  applyFieldCamera(camera, {
    width: canvas.width,
    height: canvas.height,
    view: 'home',
    zoom: SCORING_CAMERA.zoom,
    tilt: SCORING_CAMERA.cameraTilt,
    heightOffset: SCORING_CAMERA.cameraHeight,
    bottomExtension: SCORING_BOTTOM_EXTENSION,
    frame: frame.camera
  })
  const projection = projectBases(camera, canvas.width, canvas.height)
  const inWindow = (p: Point): Point => ({
    x: p.x + canvas.x,
    y: p.y + canvas.y
  })
  const feet = projection.feet!.map(inWindow)
  const bodies = feet.map((foot, i) => ({
    x: foot.x,
    y: (foot.y + inWindow(projection.heads![i]).y) / 2
  }))
  const { safe } = runnerTargets(
    projection.bases[3],
    projection.width,
    projection.height,
    3
  )
  return {
    feet,
    bodies,
    safe: inWindow({ x: safe.x + safe.width / 2, y: safe.y + safe.height / 2 })
  }
}

interface Field {
  app: PhoneScorer
  m: any
  world: FixtureManifest
  runner: number
  proof: () => Promise<Proof>
  open: (scenario: string) => Promise<void>
  gesture: (points: Point[], hold?: number) => Promise<void>
  tap: (text: string) => Promise<void>
  shot: (name: string) => Promise<void>
  /** Measures the landmarks itself unless given them, which saves a read. */
  runnerPlate: (name: string, known?: Landmarks) => Promise<Bounds | undefined>
  landmarks: () => Promise<Landmarks>
  screenHas: (fragment: string) => Promise<boolean>
  lines: string[]
}

async function openField(ctx: HarnessContext): Promise<Field> {
  const world = await ctx.fixture('prior-runner')
  const api = await apiAs(ctx, world.accounts.scorer)
  const app = await openPhoneScorer(ctx, 'scorer')
  const { m } = app
  let current = ''
  const nodes = async (): Promise<Node[]> => await app.nodes()
  // The screen's bounds, read once per opened game: a full hierarchy call
  // before each gesture spent the open play's five-second window (L97).
  let screen: Bounds | undefined
  const window = async (): Promise<Bounds> => {
    if (screen != null) return screen
    const root = (await m.hierarchy()) as Node
    if (root.bounds == null) throw new Error('The screen has no bounds')
    screen = root.bounds
    return screen
  }
  const landmarks = async (): Promise<Landmarks> => {
    const size = await window()
    return landmarksOf(size.width, size.height)
  }
  return {
    app,
    m,
    world,
    runner: Number(world.ids.runner),
    lines: [],
    proof: async () =>
      await proofOf(
        await replayStored(
          await api.client.gameEvents(world.ids[current]),
          world.ids[current],
          world.ids.context
        )
      ),
    open: async scenario => {
      current = scenario
      screen = undefined
      await app.open(scorePath(world.ids[scenario]))
      await m.assertVisible({ id: 'field-nameplate', timeout: 15000 })
      await sleep(1500)
    },
    gesture: async (points, hold = 500) => {
      const size = await window()
      for (const p of points)
        expect(
          p.x >= 0 && p.x < size.width && p.y >= 0 && p.y < size.height,
          JSON.stringify({ p, size })
        ).to.equal(true)
      if (points.length === 1) {
        await m.tapOnPoint({ ...tapPoint(points[0]), duration: hold })
        return
      }
      if (points.length > 2) {
        // One unbroken stroke: press, move through each point, lift.
        await m.dragPath({
          points: points.map(p => `${Math.round(p.x)},${Math.round(p.y)}`),
          holdDuration: hold,
          duration: points
            .slice(1)
            .reduce((sum, p) => sum + (p.duration ?? 850), 0)
        })
        return
      }
      await m.dragAndDrop({
        from: {
          point: `${Math.round(points[0].x)},${Math.round(points[0].y)}`
        },
        to: { point: `${Math.round(points[1].x)},${Math.round(points[1].y)}` },
        holdDuration: hold,
        duration: points[1].duration ?? 850
      })
    },
    tap: async text => {
      await m.tapOn({ text: `^${text}$`, timeout: 10000 })
    },
    shot: async name => {
      await m.takeScreenshot({ path: ctx.artifact(`${name}.png`) })
    },
    landmarks,
    // The field plate is the short label on the dirt. The lineup card and
    // the play toast sit outside this band.
    runnerPlate: async (name, known) => {
      const { feet, bodies } = known ?? (await landmarks())
      const found = (await nodes()).filter(node => {
        const bounds = node.bounds
        return (
          node.text?.toLowerCase().includes(name.toLowerCase()) === true &&
          bounds != null &&
          bounds.height <= 40 &&
          bounds.width <= 120 &&
          bounds.y >= Math.min(...bodies.map(p => p.y)) - 20 &&
          bounds.y <= Math.max(...feet.map(p => p.y)) + 40
        )
      })
      return found.sort((a, b) => b.bounds!.y - a.bounds!.y)[0]?.bounds
    },
    screenHas: async fragment =>
      (await nodes()).some(node => node.text?.includes(fragment) === true)
  }
}

const bodyOf = (plate: Bounds): Point => ({
  x: Math.round(plate.x + plate.width / 2),
  y: Math.round(plate.y - 14)
})

/** Whether `plate` stands over the foot of base `base` (0 home … 3 third). */
const plateOn = (plate: Bounds, feet: Point[], base: number): boolean =>
  Math.hypot(
    plate.x + plate.width / 2 - feet[base].x,
    plate.y - feet[base].y
  ) <= 30

/** Waits until Mookie's plate stands still at third, after a play. */
async function stillAtThird(f: Field, message: string): Promise<void> {
  await until(
    async () => {
      const plate = await f.runnerPlate('Mookie')
      if (plate == null || !plateOn(plate, (await f.landmarks()).feet, 3))
        return false
      await sleep(400)
      const settled = await f.runnerPlate('Mookie')
      return (
        settled != null &&
        Math.abs(settled.x - plate.x) < 2 &&
        Math.abs(settled.y - plate.y) < 2
      )
    },
    message,
    20000
  )
}

/** A drag back to `to` (1 or 2), said and saved, with count and times kept. */
async function returned(
  f: Field,
  scenario: string,
  before: Proof,
  to: number,
  /** Taps the notice away, which else goes by itself after five seconds. */
  dismiss = false
): Promise<Proof> {
  await f.shot(`${scenario}-return-after`)
  const notice = `Runner did not advance on prior play. Sent back to ${['', '1st', '2nd', '3rd'][to]}.`
  await f.m.assertVisible({ text: notice, timeout: 3000 })
  if (dismiss) {
    await f.m.tapOn({ text: notice, timeout: 2000 })
    await f.m.assertNotVisible({ text: notice, timeout: 2000 })
  }
  await until(
    async () => (await f.proof()).bases[to - 1] === f.runner,
    `The server never had Mookie back on base ${to}`,
    15000,
    500
  )
  const after = await f.proof()
  expect(after.bases[to - 1]).to.equal(f.runner)
  expect(after.count).to.deep.equal(before.count)
  expect(
    after.times,
    'Every current pitch retains its original time'
  ).to.deep.equal(before.times)
  f.lines.push(`${scenario} return, current count and original times verified`)
  return after
}

/**
 * Drags Mookie from the base he stands on, `base`, back to the one before,
 * once his plate has settled over it.
 */
async function dragBack(f: Field, base: number): Promise<void> {
  await until(async () => {
    const plate = await f.runnerPlate('Mookie')
    if (plate == null) return false
    const { feet } = await f.landmarks()
    return Math.abs(plate.x + plate.width / 2 - feet[base].x) < 6
  }, 'Mookie did not settle at his starting base')
  const plate = await f.runnerPlate('Mookie')
  expect(plate, 'The runner has an on-screen nameplate').to.not.equal(undefined)
  const { feet } = await f.landmarks()
  await f.gesture([bodyOf(plate!), feet[base - 1]])
}

/** Reopens the game: what it shows is what the server kept. */
async function reopen(f: Field, scenario: string): Promise<void> {
  await f.open(scenario)
}

async function run(
  ctx: HarnessContext,
  work: (f: Field) => Promise<void>
): Promise<void> {
  const f = await openField(ctx)
  try {
    await work(f)
  } finally {
    writeFileSync(ctx.artifact('prior-runner.log'), f.lines.join('\n') + '\n')
  }
}

export default defineHarness({
  id: 'scoring/prior-runner/send-back',
  title: 'A runner dragged back returns to the base he held before the play',
  kind: 'e2e',
  covers: [
    'src/app/scoring/priorRunnerCorrection.tsx',
    'src/app/scoring/runnerDrag.ts',
    'src/app/field/fieldSafeArea.ts',
    'src/app/field/FieldCanvas.native.tsx'
  ],
  stack: 'isolated',
  fixtures: ['prior-runner'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      // The native field draws in 3D: a GPU, so a physical iPhone.
      devices: [
        { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'back-to-first': async ctx => {
      await run(ctx, async f => {
        await f.open('first')
        const before = await f.proof()
        await dragBack(f, 2)
        await returned(f, 'first', before, 1)
      })
    },

    'back-to-second': async ctx => {
      await run(ctx, async f => {
        await f.open('second')
        const before = await f.proof()
        await dragBack(f, 3)
        await returned(f, 'second', before, 2)
      })
    },

    'after-pitches-asks-first': async ctx => {
      await run(ctx, async f => {
        await f.open('pitched')
        const before = await f.proof()
        await dragBack(f, 2)
        await f.m.assertVisible({
          text: 'Yes, send back runner',
          timeout: 5000
        })
        await f.shot('pitch-confirmation-after')
        expect(await f.proof(), 'Proposal is read-only').to.deep.equal(before)
        await f.tap('Cancel')
        expect(
          await f.proof(),
          'Cancel retains the full game state'
        ).to.deep.equal(before)
        await f.m.assertNotVisible({ text: '^Yes, send back runner$' })
        await f.m.waitForAnimationToEnd()
        const back = await f.runnerPlate('Mookie')
        expect(back, 'The runner is back on second after Cancel').to.not.equal(
          undefined
        )
        await f.gesture([bodyOf(back!), (await f.landmarks()).feet[1]])
        // The sheet slides down as the notice fades in, and a tap fades it out.
        let after = before
        await f.m.assertVisible({
          text: 'Yes, send back runner',
          timeout: 5000
        })
        await filmed(ctx, f.m, 'field-notice-motion.mp4', async () => {
          await f.tap('Yes, send back runner')
          after = await returned(f, 'pitched', before, 1, true)
        })
        await reopen(f, 'pitched')
        expect(
          await f.proof(),
          'Reopen keeps the corrected game'
        ).to.deep.equal(after)
        await f.m.tapOn({ text: 'Undo.*', timeout: 5000 })
        await until(
          async () => (await f.proof()).count?.balls === 1,
          'Undo never reached the server',
          15000,
          500
        )
        const undone = await f.proof()
        expect(undone.bases[0]).to.equal(f.runner)
        expect(undone.count?.balls).to.equal(1)
        await f.tap('Ball')
        await sleep(2000)
        await until(
          async () => (await f.proof()).count?.balls === 2,
          'The next pitch never reached the server',
          15000,
          500
        )
        expect((await f.proof()).count?.balls).to.equal(2)
        f.lines.push('reopen, Undo and next pitch verified')
      })
    },

    'home-stays-scored': async ctx => {
      await run(ctx, async f => {
        await f.open('home')
        const before = await f.proof()
        expect(before.score).to.equal(1)
        expect(before.bases.includes(f.runner)).to.equal(false)
        expect(before.bases[2]).to.equal(null)
        await f.shot('home-stays-scored')
        f.lines.push(
          'Optional advance from third stays scored; the plate call is not dragged back'
        )
      })
    },

    'timed-single-return': async ctx => {
      await run(ctx, async f => {
        await f.open('timed')
        await f.tap('Swing in Play')
        await f.tap('Single')
        await f.tap('Juan S')
        const { feet, bodies } = await f.landmarks()
        // One tap places the fielder. The next tap, with no vertical
        // travel, accepts the trajectory the play started at.
        await f.gesture([feet[2]])
        // The five-second countdown can open and close between two reads of
        // a phone's screen, so a single the server already holds closed,
        // with Mookie on third, also shows it ran.
        const ranOut = async (): Promise<boolean> => {
          const proof = await f.proof()
          return !proof.open && proof.bases[2] === f.runner
        }
        await until(
          async () =>
            (await f.screenHas('Drag up and down for ball trajectory')) ||
            (await f.screenHas('Time to edit play')) ||
            (await ranOut()),
          'The single never offered a trajectory',
          20000
        )
        if (await f.screenHas('Drag up and down for ball trajectory'))
          await f.gesture([bodies[2]], 80)
        await until(
          async () =>
            (await f.screenHas('Time to edit play')) || (await ranOut()),
          'The Done countdown never opened',
          30000
        )
        await until(
          async () => !(await f.screenHas('Time to edit play')),
          'The real Done countdown did not close',
          15000
        )
        await stillAtThird(f, 'Mookie never stood still at third')
        const before = await f.proof()
        expect(
          before.open,
          'The real Done countdown closed the single'
        ).to.equal(false)
        const plate = await f.runnerPlate('Mookie')
        expect(plate, 'Mookie is on the field').to.not.equal(undefined)
        await f.gesture([bodyOf(plate!), (await f.landmarks()).feet[2]])
        const after = await returned(f, 'timed', before, 2)
        await reopen(f, 'timed')
        expect(
          await f.proof(),
          'The timed-play return survives reopening'
        ).to.deep.equal(after)
        f.lines.push(
          'Single entered through native controls, real Done timer and saved return verified'
        )
      })
    },

    'occupied-retreat-inert': async ctx => {
      await run(ctx, async f => {
        await f.open('occupied')
        const { feet, bodies } = await f.landmarks()
        const occupied = await f.proof()
        await f.gesture([bodies[2], feet[1]])
        await sleep(2000)
        expect(await f.proof(), 'Occupied retreat is inert').to.deep.equal(
          occupied
        )
        f.lines.push('occupied target rejected')
      })
    },

    'open-play-return-and-advance': async ctx => {
      await run(ctx, async f => {
        await f.open('open')
        const { feet, bodies, safe } = await f.landmarks()
        expect(
          (await f.proof()).open,
          'The game is still an open play'
        ).to.equal(true)
        await until(
          async () => {
            const plate = await f.runnerPlate('Mookie')
            return (
              (await f.proof()).bases[2] === f.runner &&
              plate != null &&
              plateOn(plate, feet, 3)
            )
          },
          'Mookie never arrived at third on the open play',
          20000
        )
        const arrived = await f.runnerPlate('Mookie')
        expect(arrived, 'Mookie is on the field').to.not.equal(undefined)
        await f.gesture([bodyOf(arrived!), feet[2]])
        // The return reopened the open play's five-second window. The saved
        // base is read while the plate is watched, not before it (L97: the
        // two waits in turn left 5.6 s from the retreat to the re-advance),
        // and each plate poll reads the screen once, with the landmarks
        // measured above.
        const returned = Date.now()
        await Promise.all([
          until(
            async () => (await f.proof()).bases[1] === f.runner,
            'The open play did not send Mookie back to second',
            15000,
            500
          ),
          // Forward again only counts when the finger finishes on Safe. That
          // chip sits on the calibrated third-base point, so wait until he
          // is standing on the calibrated second-base point and use that
          // path.
          until(
            async () => {
              const plate = await f.runnerPlate('Mookie', {
                feet,
                bodies,
                safe
              })
              if (plate == null) return false
              const body = bodyOf(plate)
              return (
                Math.hypot(body.x - bodies[2].x, body.y - bodies[2].y) <= 30
              )
            },
            'Mookie never settled back on second',
            15000
          )
        ])
        // The window is measured from the forward stroke: how long after the
        // return it began is what the app's window judges.
        const stroke = Date.now() - returned
        f.lines.push(`forward stroke began ${stroke} ms after the return`)
        await f.gesture([bodies[2], feet[3], safe])
        await until(
          async () => (await f.proof()).bases[2] === f.runner,
          `The re-advance never reached the server (its stroke began ${stroke} ms after the return)`,
          15000,
          500
        )
        await f.shot('open-return-forward-after')
        f.lines.push('open return and re-advance remain immediate')
      })
    }
  }
})
