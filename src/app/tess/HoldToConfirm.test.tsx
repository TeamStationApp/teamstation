import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import {
  byLabel,
  byTestId,
  fadeOf,
  type ManualClock,
  manualClock,
  type MotionStage,
  motionStage,
  render,
  unmount
} from '../../test/tessTestKit'
import { tsBallpark } from '../theme/tsBallpark'
import { HOLD_MS, HoldToConfirm, pillPerimeter } from './HoldToConfirm'

let clock: ManualClock | undefined
let stage: MotionStage | undefined

/** A press starts 50 ms after the pointer goes down, on the real clock. */
async function pointer(
  type: 'mousedown' | 'mouseup',
  label = 'Hold to confirm'
): Promise<void> {
  await act(async () => {
    byLabel(label).dispatchEvent(
      new window.MouseEvent(type, { bubbles: true, button: 0 })
    )
    await new Promise(resolve => setTimeout(resolve, 80))
  })
}

/** Moves the hold's timers and the frames of its trace on together. */
async function advance(ms: number): Promise<void> {
  await stage!.advance(ms)
  await clock!.advance(ms)
}

function trace(): Element {
  const rect = byTestId('Tess hold')!.querySelectorAll('rect')[1]
  expect(rect, 'the trace').not.equals(undefined)
  return rect
}

/** How much of the outline is drawn, from 0 to 1. */
function traced(): number {
  const rect = trace()
  const perimeter = Number(
    rect.getAttribute('stroke-dasharray')!.split(/[ ,]+/)[0]
  )
  return 1 - Number(rect.getAttribute('stroke-dashoffset')) / perimeter
}

/**
 * The hold's own timers still waiting: none of them is longer than the hold.
 * The clock takes every long timer in the process, so another module's (a
 * request's deadline, say) can be waiting beside them.
 */
function holdTimers(): number[] {
  return clock!.pending().filter(ms => ms <= HOLD_MS)
}

const takesHold = (): boolean =>
  byLabel('Hold to confirm').getAttribute('aria-disabled') !== 'true'

/** Sets what the pill is given besides `onConfirm`. */
let give: (props: Partial<Parameters<typeof HoldToConfirm>[0]>) => void

/** The pill, on a clock that takes every timer of the hold. */
async function holdButton(): Promise<{ confirms: number[] }> {
  const confirms: number[] = []
  stage = await motionStage()
  clock = manualClock(400)
  function Pill(): React.ReactElement {
    const [props, setProps] = useState({})
    give = setProps
    return (
      <HoldToConfirm
        onConfirm={() => {
          confirms.push(1)
          setProps({ busy: true })
        }}
        {...props}
      />
    )
  }
  await render(<Pill />)
  return { confirms }
}

async function given(
  props: Partial<Parameters<typeof HoldToConfirm>[0]>
): Promise<void> {
  await act(async () => {
    give(props)
  })
}

describe('HoldToConfirm', function () {
  afterEach(async () => {
    await unmount()
    clock?.restore()
    clock = undefined
    stage?.restore()
    stage = undefined
  })

  it('draws the outline as a pill: a rect whose corner radius is half its height', async function () {
    await holdButton()
    const rect = trace()
    const height = Number(rect.getAttribute('height'))
    const width = Number(rect.getAttribute('width'))
    expect(Number(rect.getAttribute('rx'))).equals(height / 2)
    expect(Number(rect.getAttribute('ry'))).equals(height / 2)
    expect(height).closeTo(tsBallpark.rem(3) - 3, 0.001)
    expect(
      Number(rect.getAttribute('stroke-dasharray')!.split(/[ ,]+/)[0])
    ).closeTo(pillPerimeter(width, height), 0.001)
    expect(traced()).closeTo(0, 0.001)
  })

  it('holds for two seconds', function () {
    expect(HOLD_MS).equals(2000)
  })

  it('runs nothing when released at 1,900 ms, and runs the trace back to its start', async function () {
    const { confirms } = await holdButton()
    await pointer('mousedown')
    expect(clock!.pending()).includes(HOLD_MS)
    await advance(1000)
    // Round at an even pace: half of it at half the time.
    expect(traced()).closeTo(0.5, 0.03)
    await advance(900)
    await pointer('mouseup')
    expect(confirms).deep.equals([])
    expect(holdTimers()).deep.equals([])
    const from = traced()
    expect(from).greaterThan(0.9)
    await advance(48)
    expect(traced()).greaterThan(0).and.lessThan(from)
    await advance(240)
    expect(traced()).closeTo(0, 0.001)
    await advance(1000)
    expect(confirms).deep.equals([])
  })

  it('takes a new hold from where the trace is on its way back, and still confirms after two seconds', async function () {
    const { confirms } = await holdButton()
    await pointer('mousedown')
    await advance(1000)
    await pointer('mouseup')
    await advance(32)
    const from = traced()
    expect(from).greaterThan(0).and.lessThan(0.5)
    await pointer('mousedown')
    await advance(16)
    expect(traced()).greaterThanOrEqual(from - 0.01)
    await advance(HOLD_MS - 17)
    expect(confirms).deep.equals([])
    await advance(1)
    expect(confirms).deep.equals([1])
  })

  it('runs once after a 2,000 ms hold, and keeps the trace whole while the changes run', async function () {
    const { confirms } = await holdButton()
    await pointer('mousedown')
    await advance(1999)
    expect(confirms).deep.equals([])
    await advance(1)
    expect(confirms).deep.equals([1])
    await advance(16)
    expect(traced()).closeTo(1, 0.001)
    await pointer('mouseup', 'Confirming…')
    await advance(5000)
    expect(confirms).deep.equals([1])
    expect(traced()).closeTo(1, 0.001)
  })

  it('runs a whole trace back once no change runs, takes no hold until it is at its start, and then a second hold takes two seconds', async function () {
    const { confirms } = await holdButton()
    await pointer('mousedown')
    await advance(HOLD_MS)
    // Another change could be held for, while one still runs.
    await given({ busy: false, running: true })
    await advance(500)
    expect(traced()).closeTo(1, 0.001)
    expect(takesHold()).equals(false)
    await given({ running: false })
    await advance(48)
    expect(traced()).greaterThan(0).and.lessThan(1)
    expect(takesHold()).equals(false)
    await advance(240)
    expect(traced()).closeTo(0, 0.001)
    expect(takesHold()).equals(true)
    await pointer('mouseup')
    await pointer('mousedown')
    await advance(1000)
    expect(traced()).closeTo(0.5, 0.03)
    await advance(999)
    expect(confirms).deep.equals([1])
    await advance(1)
    expect(confirms).deep.equals([1, 1])
  })

  it('lets go when the press is taken away', async function () {
    const { confirms } = await holdButton()
    await pointer('mousedown')
    await advance(1000)
    expect(traced()).greaterThan(0)
    // The page's context menu takes the press away from the button.
    await act(async () => {
      byLabel('Hold to confirm').dispatchEvent(
        new window.Event('contextmenu', { bubbles: true })
      )
    })
    expect(holdTimers()).deep.equals([])
    await advance(3000)
    expect(confirms).deep.equals([])
    expect(traced()).closeTo(0, 0.001)
  })

  it('cross-fades its label in place as its changes start to run', async function () {
    await holdButton()
    const labels = (): Array<[string, string | undefined]> =>
      [...document.body.querySelectorAll('div')]
        .filter(
          node =>
            node.childElementCount === 0 &&
            /^(Hold to confirm|Confirming…)$/.test(node.textContent ?? '')
        )
        .map(node => [node.textContent ?? '', fadeOf(node)])
    expect(labels()).deep.equals([['Hold to confirm', undefined]])
    await given({ busy: true })
    await advance(16)
    expect(labels()).deep.equals([
      ['Confirming…', 'in'],
      ['Hold to confirm', 'out']
    ])
  })

  it('says Confirming… and takes no hold while the change runs', async function () {
    const { confirms } = await holdButton()
    await given({ busy: true })
    const button = byLabel('Confirming…')
    expect(button.textContent).equals('Confirming…')
    await pointer('mousedown', 'Confirming…')
    expect(holdTimers()).deep.equals([])
    await advance(HOLD_MS)
    expect(confirms).deep.equals([])
  })

  it('takes no hold while turned off, keeping its label, and lets go of a hold under way when it is', async function () {
    const { confirms } = await holdButton()
    await pointer('mousedown')
    await advance(1000)
    await given({ disabled: true })
    await advance(48)
    expect(traced()).greaterThan(0).and.lessThan(0.5)
    expect(takesHold()).equals(false)
    await advance(HOLD_MS)
    expect(traced()).closeTo(0, 0.001)
    expect(confirms).deep.equals([])
    await pointer('mouseup')
    await pointer('mousedown')
    expect(holdTimers()).deep.equals([])
    await advance(HOLD_MS)
    expect(confirms).deep.equals([])

    await given({ disabled: false })
    await pointer('mouseup')
    await pointer('mousedown')
    await advance(HOLD_MS)
    expect(confirms).deep.equals([1])
  })
})
