import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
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
  Math.abs(distance) * (1 - (1 - 10 / duration) ** 3) + 0.01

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

  it('clears its timers when the conversation goes', async function () {
    phone = await openPhone()
    await phone.set({ panel: true })
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    expect(phone.timers()).equals(2)
    await phone.unmount()
    expect(phone.timers()).equals(0)
  })

  it('leaves iOS where the viewport puts it', async function () {
    phone = await openPhone({ os: 'ios' })
    const { LiftedView } = phone.modules.ComposerLift
    const { View } = await import('react-native')
    expect(LiftedView).equals(View)
    await phone.set({ keyboard: 300, dock: 300 })
    const lift = phone.lift()
    expect(lift).include({
      bandBottom: 308,
      contentBottom: 308 + 52 + 16,
      controlsBottom: 308 + 52 + 16,
      drawerHeight: 0,
      drawerLeaving: false,
      raised: undefined,
      panel: undefined,
      fade: undefined,
      history: undefined
    })
    lift.expectKeyboard()
    await phone.set({ panel: true })
    await phone.set({ panel: false })
    expect(phone.lift().drawerLeaving).equals(false)
    expect(phone.timers()).equals(0)
  })
})
