import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  easeOut,
  hideKeyboard,
  largestMove,
  openPhone,
  type Phone,
  REST,
  showKeyboard,
  type Step
} from './composerLift.test.helpers'

/** The field over a 300-point keyboard, half a gap above it. */
const RAISED = 308
/** Over a drawer opened before any keyboard was measured. */
const GUESSED = 272
/** The most an ease over `distance` moves in one frame. */
const easeStep = (distance: number, duration: number): number =>
  Math.abs(distance) * easeOut(10 / duration) + 0.01

const feet = (steps: Step[]): number[] => steps.map(step => step.foot)

function expectStill(steps: Step[], foot: number, why = ''): void {
  for (const step of steps) expect(step.foot, why).closeTo(foot, 0.01)
}

/** Every step between the two ends, in one direction, some of them inside. */
function expectTravel(steps: Step[], from: number, to: number): void {
  const way = Math.sign(to - from)
  let last = from
  for (const { foot } of steps) {
    expect((foot - last) * way).at.least(-0.01)
    expect((to - foot) * way, 'past its end').at.least(-0.01)
    last = foot
  }
  expect(last).closeTo(to, 0.01)
  expect(
    feet(steps).filter(foot => (foot - from) * way > 1 && (to - foot) * way > 1)
      .length,
    'places in between'
  ).greaterThan(3)
}

/** Reduce Motion: the field changes place only while it cannot be seen. */
function expectUnseen(steps: Step[], to: number): void {
  for (const [at, step] of steps.entries()) {
    const last = steps[at - 1] ?? step
    if (Math.abs(step.foot - last.foot) > 0.01)
      expect(last.opacity, 'moves unseen').at.most(0.2)
  }
  expect(steps.at(-1)).include({ foot: to, opacity: 1 })
}

/** A key bar raises nothing, then a full keyboard comes and sends no frame. */
async function expectMadeUpFromKeyBar(
  phone: Phone,
  reduced: boolean
): Promise<void> {
  for (const time of ['first', 'second']) {
    await phone.keyboard('onStart', 55)
    await phone.set({ keyboard: 55 })
    await phone.keyboard('onEnd', 55)
    expectStill([phone.step()], REST, time)
    await phone.set({ keyboard: 300, dock: 300 })
    const steps = [phone.step(), ...(await phone.run(900))]
    if (reduced) expectUnseen(steps, RAISED)
    else {
      expectTravel(steps, REST, RAISED)
      expect(largestMove(steps), time).at.most(easeStep(245, 150))
    }
    await hideKeyboard(phone)
    expectStill([phone.step()], REST, time)
  }
}

describe('the Android composer’s lift', function () {
  let phone: Phone
  afterEach(async function () {
    await phone.unmount()
    phone.restore()
  })
  const end = (): number =>
    (phone.lift().history as { end: { value: number } }).end.value
  const expectEnd = (): void => {
    expect(end() - phone.step().foot).closeTo(52 + 16, 0.01)
  }

  for (const [name, state, foot] of [
    ['a phone with a tab bar', {}, 308],
    ['a wide window with none', { rest: 16 }, 308],
    ['a frame that ends above the window’s foot', { under: 40 }, 268]
  ] as const)
    it(`ends the full ride where React puts the composer: ${name}`, async function () {
      phone = await openPhone({ state })
      expect(phone.lift().bandBottom).equals(8)
      expect(phone.step().foot).equals('rest' in state ? state.rest : REST)
      await showKeyboard(phone)
      expect(phone.step().foot).closeTo(foot, 0.01)
      expectEnd()
    })

  it('rides at every height as keyboard-controller’s own list does', async function () {
    phone = await openPhone()
    const { dockShift } = await import('../screens/SearchDock.native')
    const offset = REST - 8
    for (const height of [0, 75, 150, 225, 300]) {
      const step = await phone.keyboard('onMove', height, height / 300)
      // `getEffectiveHeight`: [0, target] onto [0, target - offset].
      const effective = (height / 300) * (300 - offset)
      expect(step.foot - REST).closeTo(effective, 0.01)
      expect(-dockShift(-height, height / 300, offset)).closeTo(effective, 0.01)
    }
    expect((await phone.keyboard('onMove', 150, 0.5)).foot)
      .greaterThan(REST)
      .and.lessThan(RAISED)
    expect((await phone.keyboard('onEnd', 55, 1)).foot, 'a key bar').equals(
      REST
    )
  })

  it('opens and closes on the keyboard’s own frames, not on React’s news of it', async function () {
    phone = await openPhone()
    const opening = await showKeyboard(phone)
    expect(opening[0].foot, 'the start carries the end’s height').equals(REST)
    expect(opening[1].foot, 'React’s commit').equals(REST)
    expect(opening[2].foot).closeTo(REST + 20.8, 0.01)
    expectTravel(opening, REST, RAISED)
    const closing = await hideKeyboard(phone)
    expect(closing[1].foot, 'React’s commit').closeTo(RAISED, 0.01)
    expectTravel(closing, RAISED, REST)
    expect((await phone.keyboard('onInteractive', 150, 0.5)).foot).closeTo(
      204,
      0.01
    )
  })

  it('holds the field from the keyboard to the drawer and back', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    await phone.set({ panel: true, handoff: true })
    expectStill([phone.step()], RAISED, 'the commit that opens it')
    expect(phone.step().panelTop).closeTo(RAISED, 0.01)
    expectStill(await hideKeyboard(phone), RAISED, 'behind the drawer')
    expectStill(await phone.run(300), RAISED)

    phone.lift().expectKeyboard()
    await phone.set({ panel: false, returning: true })
    const back = [phone.step(), await phone.keyboard('onStart', 300)]
    await phone.set({ keyboard: 300 })
    back.push(...(await phone.slide(0, 300, false)))
    back.push(await phone.keyboard('onEnd', 300))
    expect(phone.step().leaving, 'React still draws it').equals(false)
    await phone.set({ returning: false })
    back.push(phone.step(), ...(await phone.run(50)))
    expectStill(back, RAISED)
    expect(phone.step()).include({ leaving: false, drawer: 0 })
    expectEnd()
    // The keyboard has it again.
    expectTravel(await hideKeyboard(phone), RAISED, REST)
  })

  for (const [name, from, to] of [
    ['rising', 0, 300],
    ['closing', 300, 0]
  ] as const)
    it(`goes on from where the field is when the drawer opens over a ${name} keyboard`, async function () {
      phone = await openPhone()
      if (from === 300) await showKeyboard(phone)
      await phone.keyboard('onStart', to)
      await phone.set({ keyboard: 300, dock: 300 })
      await phone.keyboard('onMove', 150, 0.5)
      const start = phone.step()
      expect(start.foot).closeTo(204, 0.01)
      await phone.set({ panel: true, handoff: true })
      const steps = [phone.step()]
      expect(steps[0].foot).closeTo(204, 0.01)
      await phone.set({ keyboard: undefined })
      for (const height of [120, 80, 40, 0])
        steps.push(await phone.keyboard('onMove', height, height / 300))
      steps.push(await phone.keyboard('onEnd', 0), ...(await phone.run(250)))
      expectTravel(steps, 204, RAISED)
      expect(largestMove(steps)).at.most(easeStep(104, 200))
      expect(steps[1].panelTop, 'the drawer eases too').lessThan(steps[1].foot)
      expect(phone.step().panelTop).closeTo(RAISED, 0.01)
    })

  it('goes on from where the drawer was after a first frame that came late', async function () {
    phone = await openPhone({ state: { dock: 300 } })
    for (const [panel, from, duration] of [
      [true, REST, 200],
      [false, RAISED, 150]
    ] as const) {
      await phone.set({ panel })
      const first = await phone.frame(120)
      expect(Math.abs(first.foot - from))
        .above(1)
        .and.at.most(208 * easeOut(17 / duration) + 0.01)
      await phone.run(400)
    }
    expect(phone.step().foot).closeTo(REST, 0.01)
  })

  it('slides a drawer up with no keyboard, and holds it for the keyboard it measured', async function () {
    phone = await openPhone({ state: { dock: 300 } })
    await phone.set({ panel: true })
    const steps = [phone.step(), ...(await phone.run(250))]
    expect(steps[0].foot).equals(REST)
    expect(steps[0].panelTop, 'from the screen’s edge').at.most(0)
    expectTravel(steps, REST, RAISED)
    expect(largestMove(steps)).at.most(easeStep(RAISED - REST, 200))
    expectEnd()

    phone.lift().expectKeyboard()
    await phone.set({ panel: false, returning: true })
    const back = [phone.step(), await phone.keyboard('onStart', 300)]
    await phone.set({ keyboard: 300, returning: false })
    expect(phone.step()).include({ leaving: true, drawer: 300 })
    back.push(phone.step(), ...(await phone.slide(0, 300)))
    back.push(...(await phone.run(700)))
    expectStill(back, RAISED)
    expect(phone.step().leaving).equals(false)
  })

  for (const height of [300, 340, 240])
    it(`meets a ${height}-point keyboard from a drawer whose height was a guess`, async function () {
      phone = await openPhone()
      await phone.set({ panel: true })
      await phone.run(250)
      expect(phone.step().foot).closeTo(GUESSED, 0.01)
      phone.lift().expectKeyboard()
      await phone.set({ panel: false })
      expect(phone.step()).include({ leaving: true, drawer: 264 })
      await phone.keyboard('onStart', height)
      await phone.set({ keyboard: height, dock: height })
      const steps = [phone.step()]
      for (let at = 1; at <= 10; at++) {
        const edge = (height * at) / 10
        steps.push(await phone.keyboard('onMove', edge, at / 10))
        expect(phone.step().foot).closeTo(Math.max(GUESSED, edge + 8), 0.01)
      }
      expect(largestMove(steps)).at.most(height / 10 + 0.01)
      const over = [
        phone.step(),
        await phone.keyboard('onEnd', height),
        ...(await phone.run(200))
      ]
      if (height > 264) expectStill(over, height + 8)
      else expectTravel(over, GUESSED, height + 8)
      expect(phone.step()).include({ leaving: false, drawer: 0 })
      expectEnd()
    })

  it('slides the drawer down when nothing takes its place, and draws it until it is gone', async function () {
    phone = await openPhone()
    await phone.set({ panel: true })
    await phone.run(250)
    const readable = phone.lift().contentBottom
    await phone.set({ panel: false })
    expect(phone.lift().contentBottom, 'final at once').equals(readable - 172)
    const steps = [phone.step()]
    while (phone.step().leaving) {
      expect(phone.step().drawer).equals(264)
      steps.push(...(await phone.run()))
    }
    expectTravel(steps, GUESSED, REST)
    expect(steps.length).within(15, 18)
    expect(steps.at(-1)!.panelTop, 'below the screen’s edge').at.most(0)
    expect(phone.step().drawer).equals(0)
    expect(phone.lift().contentBottom).equals(readable - 172)
  })

  it('opens again from where it is, and is not ended by the earlier close', async function () {
    phone = await openPhone()
    await phone.set({ panel: true })
    await phone.run(250)
    await phone.set({ panel: false })
    await phone.run(50)
    const from = phone.step().foot
    expect(from).greaterThan(REST).and.lessThan(GUESSED)
    await phone.set({ panel: true })
    expectTravel([phone.step(), ...(await phone.run(250))], from, GUESSED)
    // The guessed drawer grows and shrinks at once with its layout.
    await phone.set({ under: 0, dock: 200 })
    expect(phone.step().foot).closeTo(208, 0.01)
    // One resized as it eases goes on to the new place.
    await phone.set({ panel: false })
    await phone.run(200)
    await phone.set({ panel: true })
    await phone.run(50)
    await phone.set({ dock: 280 })
    await phone.run(250)
    expect(phone.step().foot).closeTo(288, 0.01)
  })

  it('goes with the conversation’s own reasons to stop taking files', async function () {
    phone = await openPhone()
    await phone.set({ panel: true })
    await phone.run(250)
    await phone.set({ canAttach: false })
    expect(phone.step().leaving).equals(true)
    expectTravel([phone.step(), ...(await phone.run(200))], GUESSED, REST)
    expect(phone.step().leaving).equals(false)
  })

  it('gives up on a keyboard that never comes', async function () {
    phone = await openPhone({ state: { dock: 300 } })
    await phone.set({ panel: true })
    await phone.run(250)
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    expectStill(await phone.run(490), RAISED, 'held')
    expectTravel([phone.step(), ...(await phone.run(200))], RAISED, REST)
    // A frame puts the wait off.
    await phone.set({ panel: true })
    await phone.run(250)
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    await phone.run(300)
    await phone.keyboard('onStart', 300)
    expectStill(await phone.run(400), RAISED)
    await phone.run(400)
    expect(phone.step().foot).closeTo(REST, 0.01)
    // A return React has timed out already waited.
    await phone.set({ panel: true })
    await phone.run(250)
    phone.lift().expectKeyboard()
    await phone.set({ panel: false, returning: true })
    expectStill(await phone.run(500), RAISED)
    await phone.set({ returning: false })
    await phone.run()
    expect(phone.step().foot).lessThan(RAISED)
  })

  it('waits for the keyboard to stop before the floor goes', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    await phone.set({ panel: true, handoff: true })
    await phone.keyboard('onStart', 0)
    await phone.set({ keyboard: undefined })
    await phone.keyboard('onMove', 240, 0.8)
    // Closed by a tap on the history while the keyboard still goes.
    await phone.set({ panel: false })
    const steps = [phone.step()]
    for (let at = 23; at >= 0; at--)
      steps.push(await phone.keyboard('onMove', at * 10, at / 30))
    expect(phone.step(), 'no end yet').include({ leaving: true })
    steps.push(await phone.keyboard('onEnd', 0), ...(await phone.run(30)))
    expectTravel(steps, RAISED, REST)
    expect(phone.step().leaving).equals(false)
    // Over a keyboard coming up, the drawer closed for nothing stays put.
    await phone.keyboard('onStart', 300)
    await phone.set({ panel: true })
    await phone.run(250)
    await phone.set({ panel: false })
    expectStill(await phone.slide(0, 300), RAISED)
    expect(phone.step().leaving).equals(false)
  })

  it('cross-fades with Reduce Motion, and still rides the keyboard', async function () {
    phone = await openPhone({ reduced: true })
    const change = async (panel: boolean): Promise<void> => {
      const from = phone.step().foot
      await phone.set({ panel })
      const steps = [phone.step(), ...(await phone.run(200))]
      const to = steps.at(-1)!.foot
      expect(to).not.closeTo(from, 1)
      for (const [at, step] of steps.entries()) {
        expect(
          [from, to].some(foot => Math.abs(foot - step.foot) < 0.01)
        ).equals(true)
        expect(step.historyOpacity).equals(step.opacity)
        if (at > 0 && step.foot !== steps[at - 1].foot)
          expect(step.opacity, 'unseen').equals(0)
      }
      expect(steps.at(-1)!.opacity).equals(1)
      expect(
        steps.some(step => step.opacity > 0.1 && step.opacity < 0.9)
      ).equals(true)
    }
    await change(true)
    await change(false)
    const opening = await showKeyboard(phone)
    expectTravel(opening, REST, RAISED)
    expect(opening.every(step => step.opacity === 1)).equals(true)
    // Closed with no frames: made up while nothing shows.
    await phone.set({ keyboard: undefined })
    const steps = await phone.run(800)
    expect(new Set(feet(steps).map(Math.round))).deep.equals(
      new Set([RAISED, REST])
    )
    expect(steps.at(-1)).include({ foot: REST, opacity: 1 })
    // Opened again as it fades out for a close: one fade, to the open place.
    await phone.set({ panel: true })
    await phone.run(200)
    const place = phone.step().foot
    await phone.set({ panel: false })
    await phone.run(30)
    await phone.set({ panel: true })
    expectStill(await phone.run(250), place)
  })

  it('takes React’s numbers while the conversation is not active', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    // Given up with its keyboard up, whose close sends no frames.
    await phone.set({ active: false, keyboard: undefined })
    await phone.run(900)
    expect(phone.step().foot).equals(REST)
    // A picker's own keyboard, with the controller off.
    await phone.set({ keyboard: 300 })
    expect(phone.step().foot).equals(RAISED)
    await phone.set({ active: true })
    expect(phone.step().foot, 'the settled place').equals(RAISED)
    expectStill(await phone.run(700), RAISED)
    await phone.set({ active: false })
    await phone.run(700)
    await phone.set({ keyboard: undefined })
    expect(phone.step().foot).equals(REST)
    await phone.set({ active: true })
    expectStill([phone.step(), ...(await phone.run(700))], REST)
  })

  it('keeps the frames of a keyboard that is moving as the conversation returns', async function () {
    phone = await openPhone({ state: { active: false } })
    await phone.keyboard('onStart', 300)
    await phone.keyboard('onMove', 150, 0.5)
    expect(phone.step().foot, 'not followed').equals(REST)
    await phone.set({ active: true, keyboard: 300, dock: 300 })
    expect(phone.step().foot).closeTo(204, 0.01)
    await phone.keyboard('onMove', 225, 0.75)
    expect(phone.step().foot).closeTo(256, 0.01)
  })

  for (const active of [true, false])
    it(`makes up a keyboard whose frames never came, ${active ? 'active' : 'inactive'}`, async function () {
      phone = await openPhone()
      await showKeyboard(phone)
      await phone.set({ keyboard: undefined, active })
      const steps = [phone.step(), ...(await phone.run(900))]
      expectStill(steps.slice(0, 55), RAISED, 'before the check')
      expectTravel(steps, RAISED, REST)
      expect(largestMove(steps)).at.most(easeStep(208, 150))
      if (!active) return
      // One that opened so, taken over by a frame.
      await phone.set({ keyboard: 300 })
      await phone.run(650)
      const midway = phone.step().foot
      expect(midway).greaterThan(REST).and.lessThan(RAISED)
      expect((await phone.keyboard('onMove', 150, 0.5)).foot).closeTo(204, 0.01)
      expectStill(await phone.run(100), 204)
    })

  for (const reduced of [false, true])
    it(`eases from a key bar to a keyboard whose frames never came${reduced ? ', with Reduce Motion' : ''}`, async function () {
      phone = await openPhone({ reduced })
      await expectMadeUpFromKeyBar(phone, reduced)
    })

  it('leaves a keyboard that is still sending frames alone', async function () {
    phone = await openPhone()
    await phone.keyboard('onStart', 300)
    await phone.set({ keyboard: 300, dock: 300 })
    for (let at = 0; at < 100; at++) {
      const step = await phone.keyboard('onMove', 30, 0.1)
      expect(step.foot).closeTo(REST + 20.8, 0.01)
    }
    await phone.keyboard('onEnd', 300)
    expect(phone.step().foot).closeTo(RAISED, 0.01)
    expectStill(await phone.run(700), RAISED)
    // One that is slow to leave its end still has the field.
    await phone.keyboard('onStart', 0)
    await phone.set({ keyboard: undefined })
    for (let at = 0; at < 25; at++) {
      await phone.keyboard('onMove', 300, 1)
      expectStill(await phone.run(60), RAISED)
    }
  })

  it('moves with the clearance only at rest', async function () {
    phone = await openPhone()
    await phone.set({ rest: 140 })
    expect(phone.step().foot).equals(140)
    await phone.set({ panel: true })
    await phone.run(250)
    await phone.set({ rest: REST })
    expectStill([phone.step(), ...(await phone.run(50))], GUESSED)
    await phone.set({ panel: false })
    await phone.run(50)
    // It changes as the drawer leaves: the ease goes to the new rest.
    await phone.set({ rest: 120 })
    await phone.run(200)
    expect(phone.step().foot).closeTo(120, 0.01)
    await showKeyboard(phone)
    await phone.set({ rest: REST })
    expect(phone.step().foot).closeTo(RAISED, 0.01)
  })

  it('stays on the keyboard’s edge when the frame changes under it', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    await phone.set({ under: 40, rest: 60 })
    expect(phone.step().foot).closeTo(268, 0.01)
    expectEnd()
    await phone.keyboard('onStart', 0)
    await phone.keyboard('onMove', 150, 0.5)
    await phone.set({ under: 0, rest: REST })
    expect(phone.step().foot).closeTo(204, 0.01)
    expectEnd()
  })

  it('brings the composer down with the keyboard of a conversation being left', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    const steps = await hideKeyboard(phone, 300, { active: false })
    expect(steps[1].foot, 'not ahead of its frames').closeTo(RAISED, 0.01)
    expectTravel(steps, RAISED, REST)
    await phone.set({ active: true })
    await showKeyboard(phone)
    await phone.set({ active: false })
    expectStill([phone.step(), ...(await phone.run(700))], RAISED)
  })

  it('holds for a reply that takes the field straight from the drawer', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    await phone.set({ panel: true, handoff: true })
    await hideKeyboard(phone)
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    const steps = [phone.step(), await phone.keyboard('onStart', 300)]
    await phone.set({ keyboard: 300 })
    steps.push(...(await phone.slide(0, 300, false)))
    expect(phone.step().leaving).equals(true)
    steps.push(await phone.keyboard('onEnd', 300))
    expectStill(steps, RAISED)
    expect(phone.step().leaving).equals(false)
  })

  it('does not take the end of the old keyboard for the one it waits for', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    await phone.set({ panel: true, handoff: true })
    await phone.keyboard('onStart', 0)
    await phone.set({ keyboard: undefined })
    await phone.keyboard('onMove', 240, 0.8)
    // A reply while the keyboard is still on its way behind the drawer.
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    const steps = [phone.step()]
    for (const height of [120, 0])
      steps.push(await phone.keyboard('onMove', height, height / 300))
    steps.push(await phone.keyboard('onEnd', 0), ...(await phone.run(50)))
    await phone.set({ keyboard: 300 })
    steps.push(...(await phone.slide(0, 300)))
    expectStill(steps, RAISED)
    expect(phone.step().leaving).equals(false)
  })

  it('keeps one expectKeyboard, which asks nothing with no drawer drawn', async function () {
    phone = await openPhone()
    const ask = phone.lift().expectKeyboard
    ask()
    await phone.set({ panel: true })
    expect(phone.lift().expectKeyboard).equals(ask)
    await phone.run(250)
    await phone.set({ panel: false })
    await phone.run()
    expect(phone.step().foot, 'the early ask is forgotten').lessThan(GUESSED)
  })

  // React holds a commit for 100 ms, from just before the keyboard starts or
  // the drawer eases, then mounts it with the places it began with.
  const heldRide = async (module?: 'missing' | 'refuses'): Promise<Step[]> => {
    phone = await openPhone({ module })
    phone.hold()
    const steps = [await phone.keyboard('onStart', 300)]
    for (let at = 1; at <= 9; at++)
      steps.push(await phone.keyboard('onMove', at * 20, at / 15))
    steps.push(phone.release())
    for (let at = 10; at <= 15; at++)
      steps.push(await phone.keyboard('onMove', at * 20, at / 15))
    steps.push(await phone.keyboard('onEnd', 300))
    return steps
  }

  it('keeps the field, the controls and the rows on the keyboard’s edge while React holds a commit', async function () {
    const steps = await heldRide()
    const offset = REST - 8
    const heights = [
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 10, 11, 12, 13, 14, 15, 15
    ]
    expect(steps).length(heights.length)
    heights.forEach((at, index) => {
      const step = steps[index]
      const foot = REST + Math.max(0, at * 20 - (offset * at) / 15)
      expect(step.foot, `field ${index}`).closeTo(foot, 0.01)
      expect(step.controls - step.foot, `controls ${index}`).closeTo(68, 0.01)
      expect(step.rows - step.foot, `rows ${index}`).closeTo(68, 0.01)
    })
  })

  for (const module of ['missing', 'refuses'] as const)
    it(`goes by the styles and scrollTo when the module is or does: ${module}`, async function () {
      const steps = await heldRide(module)
      // Nine fifteenths of the way: the field's style does not wait for
      // React's commit, the history's inset does.
      const foot = REST + 180 - ((REST - 8) * 9) / 15
      expect(steps[9].foot, 'the field keeps up').closeTo(foot, 0.01)
      expect(steps[9].rows, 'the rows fall behind').lessThan(foot + 60)
      expect(steps.at(-1)!.foot, 'and lets them go').closeTo(RAISED, 0.01)
      expect(steps.at(-1)!.rows).closeTo(RAISED + 68, 0.01)
      expect(phone.native.holds()).equals(false)
      expect(phone.native.calls.length > 0).equals(module === 'refuses')
    })

  for (const [way, from, to, last] of [
    ['up', 0, 300, RAISED],
    ['down', 300, 0, REST]
  ] as const)
    it(`leaves the field in place when a commit begun on the way ${way} mounts after it, with no module`, async function () {
      phone = await openPhone({ module: 'missing' })
      if (from > 0) await showKeyboard(phone)
      await phone.keyboard('onStart', to)
      const move = async (at: number): Promise<Step> => {
        const height = from + ((to - from) * at) / 10
        return await phone.keyboard('onMove', height, height / 300)
      }
      for (let at = 1; at <= 8; at++) await move(at)
      phone.hold()
      await move(9)
      await move(10)
      await phone.keyboard('onEnd', to)
      await phone.run(50)
      expect(phone.step().foot, 'the commit is still held').closeTo(last, 0.01)
      phone.release()
      for (const step of await phone.run(50)) {
        expect(step.foot).closeTo(last, 0.01)
        expect(step.controls).closeTo(last + 68, 0.01)
        expect(step.rows).closeTo(last + 68, 0.01)
      }
    })

  it('leaves the field on its drawer when a commit begun as it eased mounts after it, with no module', async function () {
    phone = await openPhone({ module: 'missing' })
    await phone.set({ panel: true })
    await phone.run(100)
    phone.hold()
    await phone.run(200)
    phone.release()
    for (const step of await phone.run(50)) {
      expect(step.foot).closeTo(GUESSED, 0.01)
      expect(step.panelTop).closeTo(GUESSED, 0.01)
      expect(step.rows).closeTo(GUESSED + 68, 0.01)
    }
  })

  it('holds the last places until the styles have caught up, then lets go', async function () {
    phone = await openPhone()
    await phone.keyboard('onStart', 300)
    for (let at = 1; at <= 8; at++)
      await phone.keyboard('onMove', at * 30, at / 10)
    phone.hold()
    const steps = [
      await phone.keyboard('onMove', 270, 0.9),
      await phone.keyboard('onMove', 300, 1),
      await phone.keyboard('onEnd', 300)
    ].slice(1)
    steps.push(...(await phone.run(50)))
    expect(
      phone.native.holds(),
      'the motion is over, the styles are not'
    ).equals(true)
    // The commit mounts the places of 80 per cent of the way.
    steps.push(phone.release())
    expect(phone.native.holds()).equals(true)
    steps.push(...(await phone.run()))
    expect(phone.native.holds()).equals(false)
    const told = phone.native.calls.length
    steps.push(...(await phone.run(100)))
    for (const step of steps) {
      expect(step.foot).closeTo(RAISED, 0.01)
      expect(step.controls).closeTo(RAISED + 68, 0.01)
      expect(step.rows).closeTo(RAISED + 68, 0.01)
    }
    expect(phone.native.calls, 'nothing is told at rest').length(told)
  })

  it('has the marker commit once a motion, after the list’s room is there', async function () {
    phone = await openPhone()
    const motions: Array<[string, () => Promise<Step[]>]> = [
      ['up', async () => await showKeyboard(phone)],
      ['down', async () => await hideKeyboard(phone)],
      [
        'drawer',
        async () => {
          await phone.set({ panel: true })
          return await phone.run(300)
        }
      ]
    ]
    for (const [name, move] of motions) {
      await phone.run(50)
      const marks = phone.native.marks()
      await move()
      await phone.run(50)
      expect(phone.native.marks() - marks, name).equals(1)
      expect(phone.native.holds(), name).equals(false)
    }
    // The room's own commit is held as the motion ends: so is the module.
    await phone.set({ panel: false })
    await phone.run(100)
    phone.hold()
    await phone.run(200)
    expect(phone.native.holds()).equals(true)
    const { foot } = phone.step()
    expect(phone.native.room()).closeTo(foot + 52 + 16, 0.01)
    phone.release()
    await phone.run(50)
    expect(phone.native.holds()).equals(false)
    expect(phone.native.room()).closeTo(foot + 52 + 16, 0.01)
  })

  it('asks nothing of the module at rest, and has it hold nothing once left', async function () {
    phone = await openPhone()
    const opened = phone.native.calls.length
    await phone.run(100)
    expect(phone.native.calls).length(opened)
    expect(phone.native.holds()).equals(false)
    await showKeyboard(phone)
    // Left with its keyboard up, the composer still comes down with it.
    await phone.set({ active: false })
    let told = phone.native.calls.length
    const down = await hideKeyboard(phone)
    expect(phone.native.calls.length).greaterThan(told)
    expectTravel(down, RAISED, REST)
    expect(phone.native.holds()).equals(false)
    await phone.run(30)
    told = phone.native.calls.length
    phone.hold()
    await phone.set({ rest: REST + 30 })
    expect(phone.native.calls.length, 'told, and written').greaterThan(told)
    expect(phone.native.holds(), 'with nothing kept for a frame').equals(false)
    expect(phone.step().foot).equals(REST + 30)
    phone.release()
    await phone.run(30)
    expect(phone.step().foot).equals(REST + 30)
    told = phone.native.calls.length
    await phone.set({ active: true })
    await phone.run()
    await phone.set({ rest: REST })
    await phone.run()
    expect(phone.native.calls.length, 'and again on return').greaterThan(told)
  })

  it('has the module hold nothing for a conversation that is not on screen', async function () {
    phone = await openPhone({ state: { active: false } })
    phone.hold()
    await phone.set({ rest: REST + 30 })
    expect(phone.native.holds()).equals(false)
    await phone.run(50)
    expect(phone.native.holds()).equals(false)
  })

  it('leaves nothing at a place React never mounted and would not take back', async function () {
    phone = await openPhone()
    phone.hold()
    await phone.set({ rest: REST + 30 })
    await phone.run()
    expect(phone.step().foot).equals(REST + 30)
    await phone.set({ active: false })
    await phone.run(50)
    // Back where the last mount had it, while the ride still holds.
    await phone.set({ rest: REST })
    await phone.run()
    phone.release()
    await phone.run(50)
    expect(phone.native.holds()).equals(false)
    expect(phone.step().foot).equals(REST)
    expect(phone.step().controls).equals(REST + 68)
    expect(phone.step().rows).closeTo(REST + 68, 0.01)
  })

  it('lets go when the conversation is unmounted', async function () {
    phone = await openPhone()
    phone.hold()
    await phone.keyboard('onStart', 300)
    await phone.keyboard('onMove', 150, 0.5)
    expect(phone.native.holds()).equals(true)
    await phone.unmount()
    expect(phone.native.calls.at(-1)).equals('release')
    expect(phone.native.holds()).equals(false)
  })

  it('looks the module up by its name, once, on Android only', async function () {
    phone = await openPhone()
    await showKeyboard(phone)
    expect(phone.native.looked).eql(['TSComposerRide'])
    await phone.unmount()
    phone.restore()
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    await hideKeyboard(phone)
    await phone.set({ panel: true })
    await phone.run(250)
    expect(phone.native.looked).eql([])
    expect(phone.native.calls).eql([])
  })

  it('keeps the module out of what the browser loads', async function () {
    phone = await openPhone()
    const ride = require.resolve('./composerRide.native')
    const web = require.resolve('./ComposerLift.tsx')
    const lift = require.cache[web]
    const native = require.cache[ride]
    const { looked } = phone.native
    looked.length = 0
    Reflect.deleteProperty(require.cache, web)
    Reflect.deleteProperty(require.cache, ride)
    try {
      const { useComposerLift } = require('./ComposerLift.tsx')
      const { plainLift } = await import('./composerLiftModel')
      expect(useComposerLift).equals(plainLift)
      expect(require.cache[ride]).equals(undefined)
      expect(looked).eql([])
    } finally {
      if (lift == null) Reflect.deleteProperty(require.cache, web)
      else require.cache[web] = lift
      if (native != null) require.cache[ride] = native
    }
  })

  it('eases a drawer in one piece while React holds a commit', async function () {
    phone = await openPhone()
    await phone.set({ panel: true })
    phone.hold()
    const steps = await phone.run(100)
    steps.push(phone.release(), ...(await phone.run(150)))
    for (const step of steps) {
      expect(step.controls - step.foot).closeTo(68, 0.01)
      expect(step.rows - step.foot).closeTo(68, 0.01)
    }
    expect(largestMove(steps)).at.most(easeStep(GUESSED - REST, 200))
    expect(steps[8].foot, 'moves while it is held').greaterThan(REST + 50)
    expect(steps.at(-1)!.foot).closeTo(GUESSED, 0.01)
  })

  it('has React commit once, a frame after each motion, and never during one or at rest', async function () {
    phone = await openPhone()
    const id = (): string | undefined => phone.nativeId('band')
    let before = id()
    expect(before).match(/^lifted-\d+$/)
    const landsOnce = async (): Promise<void> => {
      await phone.run(30)
      const after = id()
      const count = (one?: string): number => Number(one?.split('-')[1])
      expect(count(after) - count(before)).equals(1)
      await phone.run(700)
      expect(id()).equals(after)
      before = after
    }
    await phone.keyboard('onStart', 300)
    await phone.set({ keyboard: 300, dock: 300 })
    for (const height of [100, 200, 300]) {
      await phone.keyboard('onMove', height, height / 300)
      expect(id(), 'riding').equals(before)
    }
    await phone.keyboard('onEnd', 300)
    await landsOnce()
    await phone.keyboard('onStart', 0)
    await phone.set({ keyboard: undefined })
    for (const height of [200, 100, 0])
      await phone.keyboard('onMove', height, height / 300)
    await phone.keyboard('onEnd', 0)
    await landsOnce()
    for (const panel of [true, false]) {
      await phone.set({ panel })
      await phone.run(100)
      expect(id(), 'easing').equals(before)
      await phone.run(150)
      await landsOnce()
    }
  })

  it('clears its timers when the conversation goes', async function () {
    phone = await openPhone()
    await phone.set({ panel: true })
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    expect(phone.timers()).equals(2)
    await phone.unmount()
    expect(phone.timers()).equals(0)
  })
})

describe('the composer’s lift, on either phone', function () {
  let phone: Phone
  afterEach(async function () {
    await phone.unmount()
    phone.restore()
  })

  for (const os of ['android', 'ios'] as const) {
    it(`begins no worklet again as the screen renders: ${os}`, async function () {
      phone = await openPhone({ os, compiled: true })
      const starts = phone.starts()
      expect(starts).greaterThan(10)
      await phone.set({ controls: 72 })
      await phone.set({ controls: 52 })
      expect(phone.starts()).equals(starts)
      // Built this way it is still the same composer.
      const up = await showKeyboard(phone)
      // UIKit carries an iPhone's, from the one place it is given.
      if (os === 'android') expectTravel(up, REST, RAISED)
      expect(up.at(-1)!.foot).closeTo(RAISED, 0.01)
    })

    it(`gives the reader the clearance the composer has, over a keyboard of any height: ${os}`, async function () {
      phone = await openPhone({ os })
      // A keyboard that floats, a key bar, and one that docks.
      for (const height of [0, 55, 300]) {
        await phone.keyboard('onStart', height)
        await phone.set({ keyboard: height, dock: 300 })
        await phone.keyboard('onEnd', height)
        await phone.run(50)
        const { foot } = phone.step()
        expect(foot).closeTo(height === 300 ? RAISED : REST, 0.01)
        expect(phone.lift().contentBottom, `${height} high`).closeTo(
          foot + 52 + 16,
          0.01
        )
      }
      await phone.set({ panel: true, handoff: true })
      expect(phone.lift().contentBottom, 'the drawer').closeTo(376, 0.01)
    })
  }

  /** Where the last row ends, above the composer's own foot. */
  const rowsOver = (steps: Step[]): number[] =>
    steps.map(step => step.rows - step.foot)
  for (const os of ['android', 'ios'] as const) {
    it(`eases the rows to a step of the composer’s height, on from one still under way: ${os}`, async function () {
      phone = await openPhone({ os })
      const [apart] = rowsOver([phone.step()])
      await phone.set({ controls: 112 })
      const up = rowsOver([phone.step(), ...(await phone.run(60))])
      await phone.set({ controls: 92 })
      const on = rowsOver([phone.step(), ...(await phone.run(300))])
      const all = [apart, ...up, ...on]
      const moves = all.slice(1).map((at, index) => at - all[index])
      expect(Math.max(...moves.map(Math.abs)), 'in one frame').lessThan(20)
      expect(up.at(-1)).within(apart + 20, apart + 60)
      expect(on.at(-1)).closeTo(apart + 40, 0.05)
      expect(phone.insets.at(-1)).closeTo(phone.lift().contentBottom, 0.05)
    })

    it(`takes a large step, and any with Reduce Motion on, at once: ${os}`, async function () {
      phone = await openPhone({ os })
      const [apart] = rowsOver([phone.step()])
      await phone.set({ controls: 252 })
      expect(rowsOver(await phone.run(30)).at(-1)).closeTo(apart + 200, 0.05)
      await phone.reduce(true)
      await phone.set({ controls: 172 })
      expect(rowsOver(await phone.run(30)).at(-1)).closeTo(apart + 120, 0.05)
    })

    it(`keeps a sent draft’s room until it is given up, which moves no row: ${os}`, async function () {
      phone = await openPhone({ os })
      const [apart] = rowsOver([phone.step()])
      await phone.set({ controls: 152 })
      await phone.run(300)
      const { holdRoom, giveUpRoom } = phone.history()
      holdRoom!()
      for (const controls of [120, 80, 52]) {
        await phone.set({ controls })
        for (const at of rowsOver(await phone.run(20)))
          expect(at, 'held').closeTo(apart + 100, 0.05)
      }
      // The message has ridden to where the smaller composer has it.
      const { offset } = phone
      const at = offset()
      await phone.set({ content: 2000 + 100 })
      await phone.drag(at)
      await phone.run(20)
      expect(offset(), 'ridden').closeTo(at, 0.05)
      giveUpRoom!()
      for (let step = 0; step < 30; step++) {
        await phone.run()
        expect(offset(), 'given up').closeTo(at, 0.05)
      }
      expect(phone.insets.at(-1)).closeTo(phone.lift().contentBottom, 0.05)
      giveUpRoom!()
      await phone.run(50)
      expect(offset(), 'once').closeTo(at, 0.05)
      // One that grows past the room is followed as ever.
      holdRoom!()
      await phone.set({ controls: 92 })
      await phone.run(300)
      expect(phone.insets.at(-1)).closeTo(phone.lift().contentBottom, 0.05)
    })

    it(`has the rows over a bar that grows step by step under a keyboard on its way: ${os}`, async function () {
      phone = await openPhone({ os })
      const [apart] = rowsOver([phone.step()])
      await phone.keyboard('onStart', 300)
      await phone.set({ keyboard: 300, dock: 300 })
      for (const [step, controls] of [56, 68, 80, 90, 97, 102].entries()) {
        await phone.keyboard('onMove', 50 * (step + 1), (step + 1) / 6)
        await phone.set({ controls })
      }
      await phone.keyboard('onEnd', 300)
      await phone.run(500)
      expect(phone.step().foot).closeTo(RAISED, 0.01)
      expect(rowsOver([phone.step()])[0]).closeTo(apart + 50, 0.05)
    })
  }

  it('asks nothing of Android’s keyboard or a browser’s, which come at once', async function () {
    phone = await openPhone({ os: 'android' })
    let asked = 0
    const ask = (): void => {
      asked += 1
    }
    phone.lift().beforeKeyboard(ask)
    expect(asked).equals(1)
    const { plainLift } = await import('./composerLiftModel')
    const viewport: object = {}
    plainLift({
      viewport: viewport as never,
      size: { height: 0, drawer: 0 },
      drawn: false,
      active: true
    }).beforeKeyboard(ask)
    expect(asked).equals(2)
  })
})

describe('the iPhone composer’s lift', function () {
  let phone: Phone
  afterEach(async function () {
    await phone.unmount()
    phone.restore()
  })
  /** One event, which must place the field in the call itself. */
  const tell = async (
    event: 'onStart' | 'onMove' | 'onInteractive' | 'onEnd',
    height: number,
    foot: number,
    progress?: number
  ): Promise<void> => {
    const step = await phone.keyboard(event, height, progress)
    expect(phone.told(), `in the call: ${event} ${height}`).closeTo(foot, 0.01)
    expect(step.foot, `a frame later: ${event} ${height}`).closeTo(foot, 0.01)
  }

  it('is at the keyboard’s end from the call that starts it, and is not moved again', async function () {
    phone = await openPhone({ os: 'ios' })
    expect(phone.lift()).include({ bandBottom: 8, controlsBottom: 76 })
    expect(phone.step()).include({ foot: REST, controls: REST + 68 })
    for (const [to, keyboard, foot] of [
      [300, 300, RAISED],
      [0, undefined, REST]
    ] as const) {
      await tell('onStart', to, foot)
      // React's news of it, then guesses at where the keyboard has got to.
      await phone.set({ keyboard, dock: 300 })
      const steps = [phone.step()]
      for (const height of [40, 150, 260])
        steps.push(await phone.keyboard('onMove', height, height / 300))
      steps.push(await phone.keyboard('onEnd', to), ...(await phone.run(700)))
      expectStill(steps, foot)
      for (const step of steps)
        expect(step.controls - step.foot).closeTo(68, 0.01)
      expect(phone.lift().bandBottom, 'the band itself rests').equals(8)
    }
  })

  it('does not wait for a commit React holds, nor step when it mounts', async function () {
    phone = await openPhone({ os: 'ios' })
    phone.hold()
    await tell('onStart', 300, RAISED)
    expectStill([phone.release(), ...(await phone.run(50))], RAISED)
  })

  it('has React commit once the keyboard has landed, so a press is measured there', async function () {
    phone = await openPhone({ os: 'ios' })
    await phone.keyboard('onStart', 300)
    await phone.set({ keyboard: 300, dock: 300 })
    const riding = phone.nativeId('band')
    await phone.run(50)
    expect(phone.nativeId('band'), 'not on its way').equals(riding)
    await phone.keyboard('onEnd', 300)
    await phone.run(20)
    const landed = phone.nativeId('band')
    expect(landed).not.equals(riding)
    // Not under a finger that holds the keyboard part of the way down.
    await phone.keyboard('onInteractive', 150, 0.5)
    await phone.run(100)
    expect(phone.nativeId('band')).equals(landed)
    await phone.keyboard('onStart', 0)
    await phone.set({ keyboard: undefined })
    await phone.keyboard('onEnd', 0)
    await phone.run(20)
    const closed = phone.nativeId('band')
    expect(closed).not.equals(landed)
    await phone.set({ panel: true })
    await phone.run(100)
    expect(phone.nativeId('band'), 'the drawer on its way').equals(closed)
    await phone.run(200)
    expect(phone.nativeId('band')).not.equals(closed)
  })

  it('follows a finger that takes the keyboard down, or changes its mind', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    await tell('onInteractive', 240, 266.4, 0.8)
    await tell('onInteractive', 150, 204, 0.5)
    // Let go: UIKit takes it the rest of the way.
    await tell('onStart', 0, REST)
    await phone.set({ keyboard: undefined })
    await phone.keyboard('onEnd', 0)
    await showKeyboard(phone)
    await tell('onInteractive', 150, 204, 0.5)
    await tell('onStart', 300, RAISED)
  })

  it('goes with a keyboard that changes height while it is open', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    for (const height of [345, 300]) {
      await tell('onStart', height, height + 8)
      await phone.set({ keyboard: height, dock: height })
      await phone.keyboard('onEnd', height)
      expectStill(await phone.run(700), height + 8)
    }
  })

  it('stays at rest for a key bar shorter than its clearance', async function () {
    phone = await openPhone({ os: 'ios' })
    const readable = phone.lift().contentBottom
    await tell('onStart', 55, REST)
    await phone.set({ keyboard: 55 })
    await phone.keyboard('onEnd', 55)
    expectStill(await phone.run(700), REST)
    expect(phone.lift().contentBottom).equals(readable)
  })

  it('stays at rest for a keyboard that floats, once React has said so', async function () {
    phone = await openPhone({ os: 'ios' })
    // The first one: only its height is known where the field moves.
    await phone.keyboard('onStart', 254)
    expect(phone.step().foot).closeTo(262, 0.01)
    await phone.set({ floating: 254 })
    const down = [phone.step(), ...(await phone.run(50))]
    down.push(await phone.keyboard('onEnd', 254), ...(await phone.run(200)))
    expectTravel(down, 262, REST)
    // Dragged about, closed, and opened again.
    await tell('onInteractive', 400, REST, 1.5)
    await tell('onStart', 0, REST)
    await tell('onStart', 254, REST)
    await tell('onEnd', 254, REST)
    // Docked again.
    await tell('onStart', 300, RAISED)
  })

  it('comes down from a docked keyboard that starts to float', async function () {
    phone = await openPhone({ os: 'ios', state: { floating: 254 } })
    await showKeyboard(phone)
    await tell('onStart', 254, REST)
    await phone.set({ keyboard: undefined })
    await tell('onEnd', 254, REST)
    expectStill(await phone.run(700), REST)
  })

  for (const reduced of [false, true])
    it(`rises to a docked keyboard as tall as the one known to float${reduced ? ', with Reduce Motion' : ''}`, async function () {
      phone = await openPhone({ os: 'ios', reduced, state: { floating: 300 } })
      await tell('onStart', 300, REST)
      await phone.set({ keyboard: 300, dock: 300, floating: undefined })
      await phone.run(200)
      expect(phone.step().foot, 'before it has landed').closeTo(RAISED, 0.01)
      expectStill(
        [await phone.keyboard('onEnd', 300), ...(await phone.run(100))],
        RAISED
      )
      await tell('onStart', 0, REST)
      await phone.set({ keyboard: undefined })
      await tell('onEnd', 0, REST)
      await tell('onStart', 300, RAISED)
    })

  for (const reduced of [false, true])
    it(`eases to where a keyboard is found to be, known too high or too low${reduced ? ', with Reduce Motion' : ''}`, async function () {
      for (const [before, after] of [
        [0, 60],
        [60, 0]
      ]) {
        await phone?.unmount()
        phone?.restore()
        phone = await openPhone({
          os: 'ios',
          reduced,
          state: { under: before }
        })
        for (const time of ['first', 'second']) {
          const from = RAISED - before
          const to = RAISED - after
          await phone.set({ under: before })
          await phone.keyboard('onStart', 300)
          expect(phone.step().foot, time).closeTo(from, 0.01)
          await phone.set({ keyboard: 300, dock: 300, under: after })
          const steps = [phone.step(), ...(await phone.run(100))]
          steps.push(await phone.keyboard('onEnd', 300))
          steps.push(...(await phone.run(200)))
          if (reduced) expectUnseen(steps, to)
          else {
            expectTravel(steps, from, to)
            expect(largestMove(steps), time).at.most(easeStep(60, 150))
          }
          await tell('onStart', 0, REST)
          await phone.set({ keyboard: undefined })
          await tell('onEnd', 0, REST)
        }
      }
    })

  it('holds the field from the keyboard to the drawer and back', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    await phone.set({ panel: true, handoff: true })
    // As it mounts, before the event that sends the keyboard away: UIKit would
    // carry in whatever moved there.
    expect(phone.step()).include({ foot: RAISED, panelTop: RAISED })
    expect(await phone.frame(10)).include({ foot: RAISED, panelTop: RAISED })
    await tell('onStart', 0, RAISED)
    await phone.set({ keyboard: undefined })
    await tell('onEnd', 0, RAISED)
    phone.lift().expectKeyboard()
    await phone.set({ panel: false, returning: true })
    await tell('onStart', 300, RAISED)
    await phone.set({ keyboard: 300 })
    expectStill([phone.step()], RAISED)
    await tell('onEnd', 300, RAISED)
    await phone.set({ returning: false, handoff: false })
    expectStill([phone.step(), ...(await phone.run(700))], RAISED)
    expect(phone.step()).include({ leaving: false, drawer: 0 })
    await tell('onStart', 0, REST)
  })

  /** The last row is as far from the field in every step as at rest. */
  const expectRows = (steps: Step[], why = ''): void => {
    let low = 0
    for (const { rows, foot, listTop } of steps) {
      expect(rows - foot, `the rows with the field ${why}`).closeTo(68, 0.05)
      // The list takes its step the frame after it hears of the drawer closing;
      // until then its top edge is that much lower, mostly under the header.
      low = listTop > 60 ? low + 1 : 0
      expect(low, `no strip that stays above the list ${why}`).at.most(1)
    }
  }
  /** The list is the library's again, its room the composer's at rest. */
  const expectHandedBack = (): void => {
    expect(phone.list().freeze.value).equals(false)
    expect(phone.list().contentInsetEndAdjustment.value).closeTo(168, 0.02)
    expect(phone.step().listTop).closeTo(0, 0.05)
  }

  it('eases the drawer up and down, field, panel and rows in one piece', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    expectRows([phone.step()])
    await phone.set({ panel: true })
    const up = [phone.step(), ...(await phone.run(400))]
    expect(up[0].foot).equals(REST)
    expectTravel(up, REST, RAISED)
    expectRows(up, 'on the way up')
    expect(largestMove(up)).at.most(easeStep(208, 200))
    expect(phone.step()).include({ drawer: 300, listTop: 0 })
    await phone.set({ panel: false })
    expect(phone.step()).include({ leaving: true, drawer: 300 })
    const down = [phone.step(), ...(await phone.run(400))]
    expectTravel(down, RAISED, REST)
    expectRows(down, 'on the way down')
    expect(largestMove(down)).at.most(easeStep(208, 150))
    expect(phone.step()).include({ leaving: false, drawer: 0 })
    expectHandedBack()
  })

  /** Opens or closes the drawer over frames of a real phone's length. */
  const toggle = async (panel: boolean, first: number): Promise<Step[]> => {
    await phone.set({ panel })
    const steps = [phone.step(), await phone.frame(first)]
    for (let at = 0; at < 24; at++) steps.push(await phone.frame(1000 / 60))
    return steps
  }

  // The list hears of a drawer with the ease's first step already made: a few
  // points or all of the way, as late as the first frame is.
  for (const first of [1, 28.8, 120, 400])
    it(`has the rows on the field from the first eased frame, ${first} ms in, each time`, async function () {
      // An iPhone 15's travel: 173.2 points.
      phone = await openPhone({ os: 'ios', state: { dock: 265.2 } })
      for (const time of ['first', 'second']) {
        const up = await toggle(true, first)
        expectRows(up, `opening, ${time}`)
        expect(up.at(-1)!.foot - REST).closeTo(173.2, 0.01)
        expect(up.at(-1)!.listTop).closeTo(0, 0.05)
        const down = await toggle(false, first)
        expectRows(down, `closing, ${time}`)
        expect(down.at(-1)!.foot).closeTo(REST, 0.01)
        expectHandedBack()
      }
    })

  it('has the rows on the field after messages came, before and while the drawer is open', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    const messages = async (content: number): Promise<void> => {
      await phone.set({ content })
      await phone.drag(Infinity)
      await phone.run(50)
      expectRows([phone.step()], `at ${content}`)
    }
    await messages(2300)
    expectRows(await toggle(true, 28.8), 'opening')
    await messages(2420)
    expectRows(await toggle(false, 28.8), 'closing')
    expectHandedBack()
    await messages(2500)
    expectRows(await toggle(true, 28.8), 'opening again')
  })

  it('takes the list’s step and the rows’ own in one frame while Reanimated’s display link runs', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    phone.busy(true)
    for (const panel of [true, false])
      expectRows(await toggle(panel, 28.8), `open: ${panel}`)
  })

  it('eases the drawer in one piece while React holds a commit', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    for (const [panel, from, to] of [
      [true, REST, RAISED],
      [false, RAISED, REST]
    ] as const) {
      await phone.set({ panel })
      phone.hold()
      const steps = await phone.run(300)
      steps.push(phone.release(), ...(await phone.run(300)))
      expectRows(steps, `held, open: ${panel}`)
      expect(steps[29].foot).closeTo(to, 0.01)
      expect(Math.abs(steps[5].foot - from)).greaterThan(50)
    }
    expectHandedBack()
  })

  it('leaves a reader who scrolled up where they are', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    await phone.drag(400)
    const { rows } = phone.step()
    for (const [panel, from, to] of [
      [true, REST, RAISED],
      [false, RAISED, REST]
    ] as const) {
      await phone.set({ panel })
      const steps = [phone.step(), ...(await phone.run(400))]
      expectTravel(steps, from, to)
      for (const step of steps) expect(step.rows).equals(rows)
    }
    expect(phone.offset()).equals(400)
    expectHandedBack()
  })

  it('turns back from where it is when the drawer is closed as it opens, and opened as it closes', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    const steps: Step[] = [phone.step()]
    for (const [panel, ms] of [
      [true, 60],
      [false, 50],
      [true, 400],
      [false, 40],
      [true, 30],
      [false, 400]
    ] as const) {
      await phone.set({ panel })
      steps.push(phone.step(), ...(await phone.run(ms)))
    }
    expectRows(steps)
    expect(largestMove(steps)).at.most(easeStep(208, 150))
    expect(phone.step().foot).closeTo(REST, 0.01)
    expectHandedBack()
  })

  it('moves a history shorter than the screen only as far as it has to', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300, content: 700 } })
    const { rows } = phone.step()
    await phone.set({ panel: true })
    const up = [phone.step(), ...(await phone.run(400))]
    // 100 points of screen were free below its last row, less the composer.
    expect(up.at(-1)!.rows).closeTo(376, 0.05)
    await phone.set({ panel: false })
    const down = [phone.step(), ...(await phone.run(400))]
    expect(down.at(-1)!.rows).closeTo(rows, 0.05)
    for (const { rows: at, foot } of [...up, ...down])
      expect(at - foot, 'never under the field').at.least(67.9)
  })

  it('cross-fades the drawer with Reduce Motion, the rows too', async function () {
    phone = await openPhone({ os: 'ios', reduced: true, state: { dock: 300 } })
    for (const panel of [true, false]) {
      await phone.set({ panel })
      const steps = [phone.step(), ...(await phone.run(400))]
      expectRows(steps, `faded, open: ${panel}`)
      const moved = steps.findIndex(
        (step, at) => at > 0 && Math.abs(step.foot - steps[at - 1].foot) > 1
      )
      expect(steps[moved].opacity).at.most(0.4)
      for (const step of steps) expect(step.historyOpacity).equals(step.opacity)
      expect(feet(steps).filter(foot => foot > 101 && foot < 307)).deep.equals(
        []
      )
      expect(steps.at(-1)!.opacity).equals(1)
    }
  })

  it('holds field and rows for a keyboard that takes over from the drawer', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    await phone.set({ panel: true })
    await phone.run(400)
    phone.lift().expectKeyboard()
    await phone.set({ panel: false, returning: true })
    const { contentBottom } = phone.lift()
    await tell('onStart', 300, RAISED)
    // React hears of a keyboard still below the drawer, which stays as it is.
    await phone.set({ keyboard: 300 })
    const held = { foot: RAISED, panelTop: RAISED, drawer: 300 }
    expect(phone.step()).include(held)
    expect(phone.lift().contentBottom).equals(contentBottom)
    for (const height of [100, 200, 290])
      expect(await phone.keyboard('onMove', height)).include(held)
    await tell('onEnd', 300, RAISED)
    expect(phone.step(), 'until it is covered').include(held)
    await phone.set({ returning: false })
    await phone.run(20)
    expect(phone.step()).include({ leaving: false, drawer: 0 })
    const steps = [phone.step(), ...(await phone.run(700))]
    expectStill(steps, RAISED)
    expectRows(steps)
    expectHandedBack()
    // The library has the rows again: down with this keyboard, and up.
    for (const [height, foot] of [
      [0, REST],
      [300, RAISED]
    ] as const) {
      await tell('onStart', height, foot)
      await phone.set({ keyboard: height > 0 ? height : undefined })
      await phone.keyboard('onEnd', height)
      expectRows([phone.step()], `keyboard at ${height}`)
    }
  })

  it('has the next drawer come from the foot once the keyboard has gone', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    await hideKeyboard(phone)
    await phone.set({ panel: true })
    expect(phone.step().panelTop).closeTo(0, 0.01)
    await phone.run(400)
    expect(phone.step()).include({ foot: RAISED, panelTop: RAISED })
    // A key bar has no field up, so it covers no drawer either.
    await phone.set({ panel: false })
    await phone.run(400)
    await phone.keyboard('onStart', 55)
    await phone.keyboard('onEnd', 55)
    await phone.set({ panel: true })
    expect(phone.step().panelTop).closeTo(0, 0.01)
  })

  /** `count` frames of a phone at 60 a second. */
  const frames = async (count: number): Promise<void> => {
    for (let at = 0; at < count; at++) await phone.frame(1000 / 60)
  }
  const expectAtRest = (why: string): void => {
    const { rows, foot } = phone.step()
    expect(rows - foot, why).closeTo(68, 0.05)
  }

  for (const reduced of [false, true])
    for (const late of [0, 1])
      for (const panel of [true, false])
        it(`follows a message in every frame of the ease of a drawer that ${panel ? 'opens' : 'closes'}, its scroll ${late} frames late${reduced ? ', with Reduce Motion' : ''}`, async function () {
          for (let at = 0; at <= 16; at++) {
            if (at > 0) {
              await phone.unmount()
              phone.restore()
            }
            phone = await openPhone({
              os: 'ios',
              reduced,
              state: { dock: 300 }
            })
            if (!panel) {
              await phone.set({ panel: true })
              await frames(40)
            }
            await phone.set({ panel })
            await frames(at)
            await phone.set({ content: 2060 })
            await frames(late)
            phone.handle().scrollToEnd({ animated: false })
            await frames(40)
            const when = `open: ${panel}, frame ${at}`
            expectAtRest(when)
            if (panel) continue
            await showKeyboard(phone)
            expectAtRest(`${when}, over the next keyboard`)
          }
        })

  it('takes a reader who sends from further up to the end while the drawer moves', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    for (const panel of [true, false]) {
      await phone.drag(400)
      await phone.run(200)
      await phone.set({ panel })
      await frames(4)
      await phone.set({ content: panel ? 2060 : 2120 })
      phone.handle().scrollToEnd({ animated: false })
      await frames(40)
      expectAtRest(`open: ${panel}`)
    }
    expectHandedBack()
  })

  for (const reduced of [false, true])
    it(`lifts the rows with a keyboard that starts as the drawer has gone${reduced ? ', with Reduce Motion' : ''}`, async function () {
      for (let at = 0; at <= 18; at++) {
        if (at > 0) {
          await phone.unmount()
          phone.restore()
        }
        phone = await openPhone({ os: 'ios', reduced, state: { dock: 300 } })
        await phone.set({ panel: true })
        await frames(40)
        await phone.set({ panel: false })
        await frames(at)
        await showKeyboard(phone)
        await frames(40)
        expectAtRest(`started in frame ${at}`)
        await hideKeyboard(phone)
        await frames(40)
        expectAtRest(`started in frame ${at}, and gone`)
        expectHandedBack()
        await showKeyboard(phone)
        expectAtRest(`started in frame ${at}, and the next`)
      }
    })

  it('lifts the rows with a keyboard that starts as a drawer that replaced one has gone', async function () {
    for (let at = 0; at <= 18; at++) {
      if (at > 0) {
        await phone.unmount()
        phone.restore()
      }
      phone = await openPhone({ os: 'ios' })
      await showKeyboard(phone)
      phone.history().holdKeyboardInset!()
      await phone.run()
      await phone.set({ panel: true, handoff: true })
      await hideKeyboard(phone)
      await frames(40)
      await phone.set({ panel: false, handoff: false })
      await frames(at)
      await showKeyboard(phone)
      await frames(40)
      expectAtRest(`started in frame ${at}`)
      await hideKeyboard(phone)
      await frames(40)
      expectAtRest(`started in frame ${at}, and gone`)
      expectHandedBack()
    }
  })

  it('lets the rows down with a keyboard that goes just after it took over from the drawer', async function () {
    for (let at = 0; at <= 8; at++) {
      if (at > 0) {
        await phone.unmount()
        phone.restore()
      }
      phone = await openPhone({ os: 'ios', state: { dock: 300 } })
      await phone.set({ panel: true })
      await frames(40)
      phone.lift().expectKeyboard()
      await phone.set({ panel: false, returning: true })
      await phone.keyboard('onStart', 300)
      await phone.set({ keyboard: 300 })
      await phone.keyboard('onEnd', 300)
      await phone.set({ returning: false })
      await frames(at)
      await hideKeyboard(phone)
      await frames(40)
      expectAtRest(`gone in frame ${at}`)
      expectHandedBack()
      await showKeyboard(phone)
      expectAtRest(`gone in frame ${at}, and the next`)
    }
  })

  const again = async (
    options: Parameters<typeof openPhone>[0]
  ): Promise<void> => {
    await phone?.unmount()
    phone?.restore()
    phone = await openPhone({ os: 'ios', ...options })
  }
  const jump = (y: number): void => {
    phone
      .handle()
      .scrollToJump({ y, animated: true })
      .catch(() => undefined)
  }
  /** From the tap on: the rows go one way, to the message, and stay there. */
  const expectJumped = async (y: number, why: string): Promise<void> => {
    let last = phone.step().rows
    for (let at = 0; at < 60; at++) {
      const { rows } = await phone.frame(1000 / 60)
      expect(rows - last, `${why}: one way`).at.most(0.02)
      last = rows
    }
    expect(phone.offset(), why).closeTo(y, 0.01)
    expect(phone.step().listTop, `${why}: in its place`).closeTo(0, 0.01)
  }
  /** The next keyboard and drawer, for a reader who came back to the end. */
  const expectNext = async (why: string): Promise<void> => {
    await phone.drag(9999)
    await frames(10)
    expectAtRest(`${why}: back at the end`)
    await showKeyboard(phone)
    await frames(40)
    expectAtRest(`${why}: over the next keyboard`)
    await hideKeyboard(phone)
    await frames(40)
    expectAtRest(`${why}: and gone`)
    for (const panel of [true, false]) {
      await phone.set({ panel })
      expectRows(
        [phone.step(), ...(await phone.run(500))],
        `${why}: the next drawer, open: ${panel}`
      )
    }
    expectHandedBack()
  }

  for (const reduced of [false, true])
    for (const panel of [true, false])
      for (const y of [1250, 900, 300])
        for (const [from, to] of [
          [-6, 7],
          [8, 22]
        ])
          it(`leaves the list to a jump in every frame of a drawer that ${panel ? 'opens' : 'closes'}, to ${y}, frames ${from} to ${to}${reduced ? ', with Reduce Motion' : ''}`, async function () {
            // Nearer than this the library, and so the app, counts it as the end.
            const away = y + 800 < 2000 - 20
            for (let at = from; at <= to; at++) {
              await again({ reduced, state: { dock: 300 } })
              if (!panel) {
                await phone.set({ panel: true })
                await frames(40)
              }
              const when = `to ${y}, frame ${at}`
              if (at < 0) {
                jump(y)
                await frames(-at)
                await phone.set({ panel })
              } else {
                await phone.set({ panel })
                await frames(at)
                jump(y)
              }
              await expectJumped(y, when)
              expect(phone.step().foot, when).closeTo(
                panel ? RAISED : REST,
                0.01
              )
              if (panel) {
                await phone.set({ panel: false })
                await frames(40)
                if (away)
                  expect(phone.offset(), `${when}, closed`).closeTo(y, 0.01)
              }
              expectHandedBack()
              await showKeyboard(phone)
              if (away)
                expect(phone.offset(), `${when}, a keyboard`).closeTo(y, 0.01)
              await hideKeyboard(phone)
              if (at % 4 === 0) await expectNext(when)
            }
          })

  it('has the next keyboard after jumps that left a drawer which replaced one, however often', async function () {
    for (const times of [1, 2, 3]) {
      await again({})
      await showKeyboard(phone)
      phone.history().holdKeyboardInset!()
      await phone.run()
      await phone.set({ panel: true, handoff: true })
      await hideKeyboard(phone)
      await frames(40)
      await phone.set({ panel: false, handoff: false })
      for (let time = 1; time <= times; time++) {
        await frames(4)
        jump(900 - time)
        await expectJumped(900 - time, `time ${time} of ${times}`)
        if (time === times) break
        await phone.set({ panel: true })
        await frames(40)
        await phone.set({ panel: false })
      }
      await expectNext(`${times} times`)
    }
  })

  for (const [name, change] of [
    ['closed as it opens', [true, false]],
    ['opened as it closes', [false, true]],
    ['for a keyboard', [false]]
  ] as const)
    it(`keeps out of a jump as its drawer turns back or a keyboard takes over: ${name}`, async function () {
      for (let at = 1; at <= 12; at++) {
        await again({ state: { dock: 300 } })
        if (!change[0]) {
          await phone.set({ panel: true })
          await frames(40)
        }
        const keyboard = name === 'for a keyboard'
        if (keyboard) phone.lift().expectKeyboard()
        await phone.set({ panel: change[0] })
        await frames(4)
        jump(900)
        await frames(at)
        if (keyboard) {
          await phone.keyboard('onStart', 300)
          await phone.set({ keyboard: 300 })
          await phone.keyboard('onEnd', 300)
        } else await phone.set({ panel: change[1] })
        const when = `${name}, ${at} frames in`
        await expectJumped(900, when)
        if (keyboard) await hideKeyboard(phone)
        else await phone.set({ panel: false })
        await frames(40)
        expect(phone.offset(), when).closeTo(900, 0.01)
        await expectNext(when)
      }
    })

  it('has the list again after a jump that a jump, a send or a finger ended', async function () {
    for (const panel of [true, false])
      for (const at of [0, 2, 6, 11]) {
        const start = async (): Promise<string> => {
          await again({ state: { dock: 300 } })
          if (!panel) {
            await phone.set({ panel: true })
            await frames(40)
          }
          await phone.set({ panel })
          await frames(at)
          jump(300)
          await frames(4)
          return `open: ${panel}, frame ${at}`
        }
        const close = async (): Promise<void> => {
          await phone.set({ panel: false })
          await frames(40)
        }
        let when = await start()
        jump(700)
        await frames(40)
        expect(phone.offset(), `${when}, another jump`).closeTo(700, 0.01)
        await close()
        await expectNext(`${when}, another jump`)
        when = await start()
        await phone.set({ content: 2060 })
        phone.handle().scrollToEnd({ animated: false })
        await frames(40)
        expectAtRest(`${when}, a send`)
        await close()
        expectAtRest(`${when}, a send, closed`)
        await expectNext(`${when}, a send`)
        // Legend List never settles this one: its scroll did not arrive.
        when = await start()
        phone.list().onScrollBeginDrag({})
        await phone.drag(9999)
        finger.lift()
        await frames(4)
        await close()
        await expectNext(`${when}, a finger`)
      }
  })

  const latest = (): void => {
    phone.history().scrollToEnd(phone.handle(), true)
  }
  const finger = {
    begin: () => {
      phone.list().onScrollBeginDrag({})
    },
    /** The finger goes, and the list comes to rest at `to`. */
    lift: (to = phone.offset()) => {
      const nativeEvent = { targetContentOffset: { x: 0, y: to } }
      phone.list().onScrollEndDrag({ nativeEvent })
    },
    /** `count` frames in each of which only the reader moves the list. */
    move: async (count: number, by: number, why: string) => {
      for (let at = 0; at < count; at++) {
        const to = phone.offset() + by
        await phone.drag(to)
        expect(phone.offset(), `${why}: the reader's`).closeTo(to, 0.01)
      }
    }
  }
  /** Begins `act` in frame `at` of a drawer's way, or before it. */
  const beside = async (
    panel: boolean,
    at: number,
    act: () => void
  ): Promise<void> => {
    if (at < 0) {
      act()
      await frames(-at)
      await phone.set({ panel })
      return
    }
    await phone.set({ panel })
    await frames(at)
    act()
  }
  const openAt = async (
    panel: boolean,
    reduced = false,
    up = 0
  ): Promise<void> => {
    await again({ reduced, state: { dock: 300 } })
    if (!panel) {
      await phone.set({ panel: true })
      await frames(40)
    }
    if (up === 0) return
    await phone.drag(phone.offset() - up)
    await frames(8)
  }

  for (const reduced of [false, true])
    for (const panel of [true, false])
      for (const up of [150, 600, 1400])
        for (const [from, to] of [
          [-18, 6],
          [7, 22]
        ])
          it(`takes a reader to the latest message in every frame of a drawer that ${panel ? 'opens' : 'closes'}, from ${up} up, frames ${from} to ${to}${reduced ? ', with Reduce Motion' : ''}`, async function () {
            for (let at = from; at <= to; at += at < -4 ? 3 : 1) {
              await openAt(panel, reduced, up)
              const when = `from ${up} up, frame ${at}`
              await beside(panel, at, latest)
              await frames(70)
              expectAtRest(when)
              expect(phone.step().listTop, when).closeTo(0, 0.01)
              if (at % 4 !== 0) continue
              // Once more, twice within the scroll.
              await phone.drag(phone.offset() - up)
              await frames(8)
              await phone.set({ panel: !panel })
              await frames(3)
              latest()
              await frames(3)
              latest()
              await frames(70)
              expectAtRest(`${when}, and back`)
              await phone.set({ panel: false })
              await frames(40)
              expectHandedBack()
              await expectNext(when)
            }
          })

  for (const reduced of [false, true])
    for (const panel of [true, false])
      for (const flick of [true, false])
        for (const [from, to] of [
          [-5, 8],
          [9, 22]
        ])
          it(`leaves the list to ${flick ? 'a flick' : 'a finger'} in every frame of a drawer that ${panel ? 'opens' : 'closes'}, frames ${from} to ${to}${reduced ? ', with Reduce Motion' : ''}`, async function () {
            for (let at = from; at <= to; at++) {
              await openAt(panel, reduced)
              const when = `${flick ? 'a flick' : 'a finger'}, frame ${at}`
              if (at < 0) {
                finger.begin()
                await finger.move(-at, -2, when)
                await phone.set({ panel })
              } else {
                await phone.set({ panel })
                await frames(at)
                finger.begin()
              }
              await finger.move(5, -2, when)
              if (flick) {
                finger.lift(phone.offset() - 180)
                await finger.move(12, -15, `${when}, let go`)
              } else finger.lift()
              const left = phone.offset()
              await frames(70)
              const last = panel ? 1576 : 1368
              if (flick)
                expect(phone.offset(), when).closeTo(Math.min(left, last), 0.01)
              // Near the end they are at the end, wherever it is by now.
              else
                expect(last - phone.offset(), when)
                  .at.least(-0.01)
                  .and.at.most(20.01)
              expect(phone.step().listTop, when).closeTo(0, 0.01)
              await phone.set({ panel: false })
              await frames(40)
              expectHandedBack()
              if (at % 4 === 0) await expectNext(when)
            }
          })

  it('leaves the list to a finger that takes it while its step is still due', async function () {
    for (const twice of [false, true]) {
      await openAt(false)
      // The list has its step in hand, and makes it in the next frame.
      await phone.set({ panel: false })
      await frames(1)
      for (let time = 0; time < (twice ? 2 : 1); time++) finger.begin()
      phone.writes.length = 0
      await finger.move(30, -3, `twice: ${twice}`)
      expect(phone.writes).deep.equals([])
      finger.lift()
      await frames(40)
      expectHandedBack()
      await expectNext(`twice: ${twice}`)
    }
  })

  const owners = {
    'a jump': () => {
      jump(355)
    },
    'Go to latest': latest,
    'a finger': () => {
      finger.begin()
    },
    'a send': () => {
      phone.handle().scrollToEnd({ animated: false })
    }
  }
  for (const reduced of [false, true])
    for (const panel of [true, false])
      for (const [first, begin] of Object.entries(owners))
        for (const wait of [0, 1])
          it(`has the list again however soon another of its owners takes it from ${first}, open: ${panel}, ${wait} frames later${reduced ? ', with Reduce Motion' : ''}`, async function () {
            for (const [second, take] of Object.entries(owners))
              for (const at of [0, 1, 5, 13]) {
                await openAt(panel, reduced)
                await beside(panel, at, begin)
                await frames(wait)
                take()
                const when = `${first}, then ${second}, frame ${at}, ${wait} later`
                if (second === 'a finger') {
                  await finger.move(6, -10, when)
                  finger.lift()
                }
                await frames(90)
                expect(phone.step().listTop, when).closeTo(0, 0.05)
                if (second === 'a jump')
                  expect(phone.offset(), when).closeTo(355, 0.01)
                else if (second !== 'a finger') expectAtRest(when)
                await phone.set({ panel: false })
                await frames(40)
                expect(
                  phone.list().contentInsetEndAdjustment.value,
                  when
                ).closeTo(168, 0.02)
                expect(phone.list().freeze.value, when).equals(false)
              }
          })

  it('has the list again from a finger that never says it has gone', async function () {
    for (const panel of [true, false]) {
      await openAt(panel)
      await phone.set({ panel })
      await frames(3)
      finger.begin()
      await finger.move(6, -2, `open: ${panel}`)
      await frames(120)
      expect(phone.step().listTop).closeTo(0, 0.01)
      await phone.set({ panel: false })
      await frames(40)
      expectHandedBack()
      await expectNext(`open: ${panel}`)
    }
  })

  for (const panel of [true, false])
    for (const first of [undefined, latest])
      it(`leaves a reader where the screen puts them, ${first == null ? 'nothing' : 'Go to latest'} on its way, open: ${panel}`, async function () {
        for (let at = 0; at <= 16; at++) {
          await openAt(panel)
          await beside(panel, at, () => first?.())
          phone.handle().scrollTo({ y: 700, animated: false })
          await frames(70)
          const when = `open: ${panel}, frame ${at}, after a scroll: ${first != null}`
          expect(phone.offset(), when).closeTo(700, 0.01)
          expect(phone.step().listTop, when).closeTo(0, 0.01)
          await phone.set({ panel: false })
          await frames(40)
          expectHandedBack()
        }
      })

  for (const os of ['android', 'ios'] as const)
    it(`goes by where a second list in the same screen opened: ${os}`, async function () {
      for (const opener of ['drawer', 'keyboard'] as const)
        for (const times of [1, 2]) {
          await again({ os, silent: true, state: { dock: 300 } })
          // The first list has told of a scroll.
          await phone.drag(1000)
          await frames(3)
          for (let time = 0; time < times; time++) {
            await phone.set({ shown: false })
            await frames(2)
            await phone.set({ shown: true, content: 2600 + 400 * time })
          }
          const when = `${os}, ${opener}, ${times} times`
          expectAtRest(when)
          if (opener === 'drawer') await phone.set({ panel: true })
          else await showKeyboard(phone)
          await frames(40)
          expectAtRest(`${when}, open`)
          if (opener === 'drawer') await phone.set({ panel: false })
          else await hideKeyboard(phone)
          await frames(40)
          expectAtRest(`${when}, closed`)
        }
    })

  it('takes a jump as over that something else stopped, which nothing tells of', async function () {
    await again({ state: { dock: 300 } })
    jump(300)
    await frames(3)
    phone.handle().scrollTo({ y: 1300, animated: false })
    await phone.set({ panel: true })
    await frames(40)
    await phone.set({ panel: false })
    await frames(40)
    await expectNext('stopped')
  })

  it('has the inset change once for each way of a drawer, at any height', async function () {
    // The lift taken off a sum that holds it leaves other last digits.
    for (const [controls, dock] of [
      [52, 300],
      [54.3, 265.2],
      [61.7, 291.4]
    ]) {
      await again({ state: { dock, controls } })
      await frames(10)
      for (const panel of [true, false, true, false]) {
        const from = phone.insets.length
        await phone.set({ panel })
        await frames(8)
        const easing = phone.insets.length - from
        await frames(40)
        expect(easing, `${controls} high, easing`).at.most(1)
        // The room, and the nudge as the library has the list back.
        expect(phone.insets.length - from, `${controls} high`).equals(
          panel ? 1 : 2
        )
      }
    }
  })

  it('eases a drawer away at once that was picked again before its keyboard came', async function () {
    for (const os of ['android', 'ios'] as const)
      for (const twice of [false, true]) {
        await again({ os, state: { dock: 300 } })
        await phone.set({ panel: true })
        await phone.run(400)
        for (let time = 0; time < (twice ? 2 : 1); time++) {
          phone.lift().expectKeyboard()
          await phone.set({ panel: false, returning: true })
          await phone.run(30)
          await phone.set({ panel: true })
          await phone.run(30)
          await phone.set({ returning: false })
          expectStill(await phone.run(600), RAISED, 'picked again')
        }
        await phone.set({ panel: false })
        await phone.run(30)
        expect(phone.step().foot, `${os}: on its way`).below(RAISED - 20)
        await phone.run(300)
        expect(phone.step().foot).closeTo(REST, 0.01)
        // A keyboard that is expected still has the drawer hold for it.
        await phone.set({ panel: true })
        await phone.run(400)
        phone.lift().expectKeyboard()
        await phone.set({ panel: false })
        expectStill(await phone.run(300), RAISED, `${os}: expected`)
      }
  })

  it('eases a drawer away that took over from a keyboard, and rides the next one', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    expectRows([phone.step()], 'over the keyboard')
    phone.history().holdKeyboardInset!()
    // React has the drawer to draw before it puts the keyboard away.
    await phone.run()
    await phone.set({ panel: true, handoff: true })
    await tell('onStart', 0, RAISED)
    await phone.set({ keyboard: undefined })
    await phone.keyboard('onMove', 0)
    await tell('onEnd', 0, RAISED)
    expectRows([phone.step(), ...(await phone.run(100))], 'over the drawer')
    await phone.set({ panel: false, handoff: false })
    const down = [phone.step(), ...(await phone.run(400))]
    expectTravel(down, RAISED, REST)
    expectRows(down, 'on the way down')
    expectHandedBack()
    await tell('onStart', 300, RAISED)
    expectRows([phone.step()], 'over the next keyboard')
  })

  it('goes with a composer that grows over its drawer', async function () {
    phone = await openPhone({ os: 'ios', state: { dock: 300 } })
    await phone.set({ panel: true })
    await phone.run(400)
    await phone.set({ controls: 92 })
    await phone.run(30)
    expect(phone.step().rows - phone.step().foot).closeTo(108, 0.05)
    await phone.set({ panel: false })
    for (const step of await phone.run(400))
      expect(step.rows - step.foot).closeTo(108, 0.05)
  })

  /** The composer's height changes and asks for the keyboard in one commit. */
  const ask = async (
    change: Parameters<Phone['set']>[0]
  ): Promise<{ count: () => number }> => {
    let count = 0
    await phone.set({
      ...change,
      ask: () => {
        count += 1
      }
    })
    return { count: () => count }
  }
  /** The keyboard starts in the first frame that asks for it. */
  const rideOnceAsked = async (asked: {
    count: () => number
  }): Promise<void> => {
    for (let at = 0; at < 20 && asked.count() === 0; at++) await phone.run()
    expect(asked.count()).equals(1)
    await phone.keyboard('onStart', 300)
    await phone.keyboard('onEnd', 300)
    await phone.run(300)
    expect(phone.step().foot).closeTo(RAISED, 0.01)
  }

  // A bar comes or goes. React may have a commit in hand meanwhile, and the
  // list's scroll waits for that.
  for (const [from, to] of [
    [52, 102],
    [102, 52],
    [52, 60]
  ])
    for (const late of [0, 1, 2, 5])
      it(`has the keyboard come once the list has room for a composer that goes from ${from} to ${to}, ${late} frames late`, async function () {
        phone = await openPhone({ os: 'ios', state: { controls: from } })
        const apart = phone.step().rows - phone.step().foot
        const start = phone.offset()
        if (late > 0) phone.hold()
        const asked = await ask({ controls: to })
        for (let at = 0; at < late; at++) {
          expect(asked.count(), `${at} frames in`).equals(0)
          await phone.run()
        }
        if (late > 0) phone.release()
        await rideOnceAsked(asked)
        const { rows, foot } = phone.step()
        expect(rows - foot).closeTo(apart + to - from, 0.05)
        expect(phone.offset()).closeTo(start + to - from + 208, 0.05)
      })

  it('waits for the last of two changes that come one after the other', async function () {
    phone = await openPhone({ os: 'ios' })
    const apart = phone.step().rows - phone.step().foot
    phone.hold()
    const first = await ask({ controls: 102 })
    await phone.run()
    const second = await ask({ controls: 120 })
    await phone.run()
    phone.release()
    await rideOnceAsked(second)
    expect(first.count(), 'the older one is dropped').equals(0)
    expect(phone.step().rows - phone.step().foot).closeTo(apart + 68, 0.05)
  })

  it('leaves an older ask alone that is answered as a newer one comes', async function () {
    phone = await openPhone({ os: 'ios' })
    phone.hold()
    const first = await ask({ controls: 102 })
    await phone.run(150)
    const second = await ask({ controls: 120 })
    await phone.run(150)
    expect([first.count(), second.count()]).deep.equals([0, 0])
    await phone.run(100)
    expect([first.count(), second.count()]).deep.equals([0, 1])
    phone.release()
  })

  it('has the keyboard come back only once there is room, while it still goes', async function () {
    phone = await openPhone({ os: 'ios' })
    const apart = phone.step().rows - phone.step().foot
    await showKeyboard(phone)
    await phone.keyboard('onStart', 0)
    await phone.set({ keyboard: undefined })
    phone.hold()
    const asked = await ask({ controls: 102 })
    await phone.run()
    expect(asked.count(), 'before there is room').equals(0)
    phone.release()
    await rideOnceAsked(asked)
    expect(phone.step().rows - phone.step().foot).closeTo(apart + 50, 0.05)
  })

  it('waits as long for the list on a screen of 120 frames a second', async function () {
    phone = await openPhone({ os: 'ios' })
    const apart = phone.step().rows - phone.step().foot
    phone.hold()
    const asked = await ask({ controls: 102 })
    for (let at = 0; at < 18; at++) await phone.frame(1000 / 120)
    expect(asked.count(), '150 ms in').equals(0)
    phone.release()
    await rideOnceAsked(asked)
    expect(phone.step().rows - phone.step().foot).closeTo(apart + 50, 0.05)
  })

  for (const [why, open, change] of [
    ['nothing changed', {}, {}],
    ['the height differs in its last bits', {}, { controls: 52 + 1e-13 }],
    ['a drawer holds the field', { panel: true, dock: 300 }, { controls: 102 }]
  ] as const)
    it(`has the keyboard come at once where ${why}`, async function () {
      phone = await openPhone({ os: 'ios' })
      await phone.set(open)
      await phone.run(400)
      expect((await ask(change)).count()).equals(1)
    })

  it('has the keyboard come at once for a reader further up, and leaves them there', async function () {
    phone = await openPhone({ os: 'ios' })
    await phone.drag(300)
    expect((await ask({ controls: 102 })).count()).equals(1)
    await phone.keyboard('onStart', 300)
    await phone.run(300)
    expect(phone.offset()).equals(300)
  })

  it('has the keyboard come at once where it is up already', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    const apart = phone.step().rows - phone.step().foot
    expect((await ask({ controls: 102 })).count()).equals(1)
    await phone.run(300)
    expect(phone.step().rows - phone.step().foot).closeTo(apart + 50, 0.05)
  })

  it('does not wait for ever for a list that never scrolls', async function () {
    phone = await openPhone({ os: 'ios' })
    phone.hold()
    const asked = await ask({ controls: 102 })
    await phone.run(100)
    expect(asked.count()).equals(0)
    await phone.run(100)
    expect(asked.count()).equals(1)
    phone.release()
  })

  for (const first of ['the bar', 'the keyboard'])
    it(`comes to rest on the composer when bar and keyboard go, ${first} first`, async function () {
      phone = await openPhone({ os: 'ios' })
      const apart = phone.step().rows - phone.step().foot
      await phone.set({ controls: 102 })
      await phone.run(30)
      await showKeyboard(phone)
      phone.hold()
      if (first === 'the bar') await phone.set({ controls: 52 })
      await phone.keyboard('onStart', 0)
      if (first === 'the keyboard') await phone.set({ controls: 52 })
      await phone.run()
      phone.release()
      await phone.set({ keyboard: undefined })
      await phone.keyboard('onEnd', 0)
      await phone.run(300)
      expect(phone.step().foot).closeTo(REST, 0.01)
      expect(phone.step().rows - phone.step().foot).closeTo(apart, 0.05)
    })

  // The two ways a drawer closes for a keyboard with no return in React: no
  // docked keyboard was measured yet, or the reader swiped to reply or edits.
  for (const [why, dock, place] of [
    ['no keyboard measured yet', undefined, GUESSED],
    ['a reply or an edit', 300, RAISED]
  ] as const)
    for (const reduced of [false, true])
      it(`holds field, drawer and rows until the keyboard starts, whenever that is: ${why}${reduced ? ', with Reduce Motion' : ''}`, async function () {
        for (const at of [-1, 0, 1, 2, 4, 6, 20]) {
          if (at >= 0) {
            await phone.unmount()
            phone.restore()
          }
          phone = await openPhone({ os: 'ios', reduced, state: { dock } })
          await phone.set({ panel: true })
          await frames(40)
          const { drawer } = phone.step()
          const when = `started ${at} frames after the commit`
          const expectHeld = (steps: Step[], foot: number): void => {
            for (const step of steps) {
              expect(step.foot, when).closeTo(foot, 0.01)
              expect(step.panelTop, when).closeTo(foot, 0.01)
              expect(step, when).include({
                drawer,
                opacity: 1,
                historyOpacity: 1
              })
            }
            expectRows(steps, when)
          }
          phone.lift().expectKeyboard()
          if (at < 0) await tell('onStart', 300, RAISED)
          await phone.set({ panel: false })
          expectHeld([phone.step()], at < 0 ? RAISED : place)
          for (let frame = 0; frame < at; frame++)
            expectHeld([await phone.frame(1000 / 60)], place)
          if (at >= 0) await tell('onStart', 300, RAISED)
          await phone.set({ keyboard: 300, dock: 300 })
          const rising = [phone.step()]
          for (const height of [40, 150, 260])
            rising.push(await phone.keyboard('onMove', height, height / 300))
          expectHeld(rising, RAISED)
          await tell('onEnd', 300, RAISED)
          const landed = await phone.run(300)
          expectStill(landed, RAISED)
          expectRows(landed, when)
          expect(phone.step(), when).include({ leaving: false, drawer: 0 })
          expectHandedBack()
          await hideKeyboard(phone)
          await frames(40)
          expectAtRest(`${when}, and gone`)
        }
      })

  for (const first of ['the commit', 'the keyboard'])
    it(`keeps the rows on the field when a drawer goes for a keyboard as soon as it opens, ${first} first`, async function () {
      for (let at = 0; at <= 16; at++) {
        if (at > 0) {
          await phone.unmount()
          phone.restore()
        }
        phone = await openPhone({ os: 'ios' })
        await phone.set({ panel: true })
        await frames(at)
        phone.lift().expectKeyboard()
        if (first === 'the commit') {
          await phone.set({ panel: false })
          await showKeyboard(phone)
        } else {
          await phone.keyboard('onStart', 300)
          await phone.set({ panel: false, keyboard: 300, dock: 300 })
          await phone.keyboard('onEnd', 300)
        }
        await frames(40)
        expectAtRest(`closed in frame ${at}`)
        expectHandedBack()
        await hideKeyboard(phone)
        await frames(40)
        expectAtRest(`closed in frame ${at}, and the keyboard gone`)
      }
    })

  it('waits half a second for a keyboard it expects, not at all for none, and meets a later one', async function () {
    phone = await openPhone({ os: 'ios' })
    for (const expected of [false, true]) {
      await phone.set({ panel: true })
      await phone.run(400)
      expect(phone.step().foot).closeTo(GUESSED, 0.01)
      if (expected) phone.lift().expectKeyboard()
      await phone.set({ panel: false })
      if (expected) expectStill(await phone.run(490), GUESSED)
      const steps = await phone.run(60)
      expect(steps.at(-1)!.foot).lessThan(GUESSED - 20)
      expectRows(steps)
      if (!expected) await phone.run(400)
    }
    await tell('onStart', 300, RAISED)
    await phone.set({ keyboard: 300, dock: 300 })
    await phone.run(200)
    await phone.keyboard('onMove', 300)
    await tell('onEnd', 300, RAISED)
    await phone.run(200)
    expectRows([phone.step()])
    expectHandedBack()
  })

  it('keeps the drawer’s place until a keyboard already rising has landed', async function () {
    phone = await openPhone({ os: 'ios' })
    await phone.set({ panel: true })
    await phone.run(400)
    phone.lift().expectKeyboard()
    await tell('onStart', 240, GUESSED)
    await phone.set({ panel: false, keyboard: 240, dock: 240 })
    expect(phone.step().foot).closeTo(GUESSED, 0.01)
    await phone.keyboard('onMove', 240)
    const down = [await phone.keyboard('onEnd', 240), ...(await phone.run(400))]
    expectTravel(down, GUESSED, 248)
    expectRows(down)
    expectHandedBack()
  })

  it('stands where the keyboard is on a conversation left and returned to', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    await phone.set({ active: false })
    expectStill([phone.step(), ...(await phone.run(700))], RAISED)
    // Its keyboard goes with another screen's field, and is back on return.
    await tell('onStart', 0, REST)
    await phone.set({ keyboard: undefined })
    await phone.keyboard('onEnd', 0)
    await phone.set({ keyboard: 300 })
    await phone.run(200)
    await phone.set({ active: true })
    expectStill(await phone.run(700), RAISED)
    await tell('onStart', 0, REST)
  })

  it('makes up a keyboard it was not told of, as when the app comes back', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    await phone.set({ keyboard: undefined })
    const steps = [phone.step(), ...(await phone.run(900))]
    expectTravel(steps, RAISED, REST)
    expect(largestMove(steps)).at.most(easeStep(208, 150))
  })

  for (const reduced of [false, true])
    it(`eases from a key bar to a keyboard it was not told of${reduced ? ', with Reduce Motion' : ''}`, async function () {
      phone = await openPhone({ os: 'ios', reduced })
      await expectMadeUpFromKeyBar(phone, reduced)
    })

  it('stays on the keyboard’s edge as the phone is turned', async function () {
    phone = await openPhone({ os: 'ios' })
    await showKeyboard(phone)
    await tell('onStart', 200, 208)
    await phone.set({ keyboard: 200, dock: 200, rest: 60 })
    await phone.keyboard('onEnd', 200)
    expectStill([phone.step(), ...(await phone.run(700))], 208)
    await tell('onStart', 0, 60)
  })

  it('rides the keyboard with Reduce Motion as without it', async function () {
    phone = await openPhone({ os: 'ios', reduced: true })
    await tell('onStart', 300, RAISED)
    await phone.set({ keyboard: 300, dock: 300 })
    await tell('onEnd', 300, RAISED)
    expect(phone.step().opacity).equals(1)
    await tell('onStart', 0, REST)
  })

  it('leaves the history to its own list, and clears its timers', async function () {
    phone = await openPhone({ os: 'ios' })
    expectHandedBack()
    const { contentBottom } = phone.lift()
    await showKeyboard(phone)
    expect(phone.lift().contentBottom - contentBottom).equals(RAISED - REST)
    await phone.set({ keyboard: undefined })
    expect(phone.timers()).greaterThan(0)
    await phone.unmount()
    expect(phone.timers()).equals(0)
  })
})
