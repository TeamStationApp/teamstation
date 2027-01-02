import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { propsOf } from '../../test/fiberProps'
import { FRAME_MS, installFrameClock, runFrames } from '../../test/frameClock'
import { mount, settle, unmount } from '../../test/gameFormDom'
import { Button } from './Button'
import { DangerText } from './DangerText'
import {
  AnimatedPressable,
  EasedHolds,
  HeldPressable,
  HeldTogether
} from './EasedHolds'

let hold: (held: boolean) => void = () => undefined
let pressed: string[] = []

/** A button and a red text action, held and let go together by `hold`. */
function Pair({ held = false }: { held?: boolean }): React.ReactElement {
  const [disabled, setDisabled] = React.useState(held)
  hold = setDisabled
  return (
    <>
      <Button
        label="Add"
        disabled={disabled}
        onPress={() => {
          pressed.push('Add')
        }}
      />
      <DangerText
        label="Remove"
        disabled={disabled}
        onPress={() => {
          pressed.push('Remove')
        }}
      />
    </>
  )
}

let add: () => void = () => undefined

/** Twenty buttons held together, and one more with each `add`. */
function Many(): React.ReactElement {
  const [held, setHeld] = React.useState(false)
  const [count, setCount] = React.useState(20)
  hold = setHeld
  add = () => {
    setCount(before => before + 1)
  }
  return (
    <HeldTogether held={held} faint={0.4}>
      {Array.from({ length: count }).map((_, index) => (
        <HeldPressable
          key={index}
          label={`Reject ${index}`}
          pressedTo={0.6}
          style={{ width: 44 }}
          onPress={() => {
            pressed.push(String(index))
          }}
        >
          <Text>x</Text>
        </HeldPressable>
      ))}
    </HeldTogether>
  )
}

const buttons = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="button"]')
]
const opacityOf = (node: Element): number => {
  const { opacity } = getComputedStyle(node)
  return opacity === '' ? 1 : Number(opacity)
}
const opacities = (): number[] => buttons().map(opacityOf)
const heldNow = (): boolean[] =>
  buttons().map(node => node.getAttribute('aria-disabled') === 'true')

async function setHeld(held: boolean): Promise<void> {
  await act(async () => {
    hold(held)
  })
}
async function clickAll(): Promise<void> {
  await act(async () => {
    for (const node of buttons()) node.click()
  })
}
async function mouse(
  node: HTMLElement,
  type: 'mousedown' | 'mouseup'
): Promise<void> {
  await act(async () => {
    node.dispatchEvent(
      new window.MouseEvent(type, { bubbles: true, buttons: 1 })
    )
    await new Promise(resolve => setTimeout(resolve, 60))
  })
}

describe('buttons held by a write', () => {
  afterEach(async () => {
    await unmount()
    pressed = []
  })

  it('go faint and back at once everywhere but in EasedHolds, drawn as they were', async () => {
    await mount(<Pair />)
    // Styled by classes alone: nothing an animation wrote.
    const plain = (): void => {
      for (const node of buttons())
        expect(node.getAttribute('style')).equals(null)
    }
    expect(opacities()).deep.equals([1, 1])
    plain()
    await setHeld(true)
    expect(opacities()).deep.equals([0.5, 0.5])
    expect(heldNow()).deep.equals([true, true])
    plain()
    await setHeld(false)
    expect(opacities()).deep.equals([1, 1])
    plain()
    const [add, remove] = buttons()
    await mouse(remove, 'mousedown')
    expect(opacities()).deep.equals([1, 0.5])
    await mouse(remove, 'mouseup')
    expect(opacities()).deep.equals([1, 1])
    const fill = getComputedStyle(add).backgroundColor
    await mouse(add, 'mousedown')
    expect(getComputedStyle(add).backgroundColor).not.equals(fill)
    await mouse(add, 'mouseup')
  })

  it('ease to faint and back in EasedHolds, held at once, and once each', async () => {
    await mount(
      <EasedHolds>
        <Pair />
      </EasedHolds>
    )
    const [add] = buttons()
    await clickAll()
    expect(pressed).deep.equals(['Add', 'Remove'])
    await settle(250)
    expect(opacities()).deep.equals([1, 1])
    await setHeld(true)
    expect(heldNow()).deep.equals([true, true])
    await clickAll()
    expect(pressed).length(2)
    await settle(50)
    for (const opacity of opacities()) expect(opacity).within(0.51, 0.99)
    await settle(250)
    for (const opacity of opacities()) expect(opacity).closeTo(0.5, 0.001)
    // Nothing around or in a button fades it a second time.
    for (const node of document.querySelectorAll<HTMLElement>('body *'))
      if (!buttons().includes(node)) expect(opacityOf(node)).equals(1)
    await setHeld(false)
    expect(heldNow()).deep.equals([false, false])
    await settle(250)
    for (const opacity of opacities()) expect(opacity).closeTo(1, 0.001)
    // The same button all along.
    expect(buttons()[0]).equals(add)
  })

  it('stand faint in EasedHolds when first drawn held, and answer a press', async () => {
    await mount(
      <EasedHolds>
        <Pair held />
      </EasedHolds>
    )
    expect(opacities()).deep.equals([0.5, 0.5])
    await setHeld(false)
    await settle(250)
    const [add, remove] = buttons()
    const fill = getComputedStyle(add).backgroundColor
    await mouse(add, 'mousedown')
    expect(getComputedStyle(add).backgroundColor).not.equals(fill)
    await mouse(add, 'mouseup')
    expect(getComputedStyle(add).backgroundColor).equals(fill)
    await mouse(remove, 'mousedown')
    await settle(250)
    expect(opacities()[1]).closeTo(0.5, 0.001)
    await mouse(remove, 'mouseup')
    await settle(250)
    expect(opacities()[1]).closeTo(1, 0.001)
  })

  it('run no frame for one drawn standing still, held or free', async () => {
    const clock = installFrameClock()
    try {
      await mount(
        <EasedHolds>
          <Pair />
          <Pair held />
        </EasedHolds>
      )
      // What Reanimated asks as a style is made, and no more.
      await runFrames(clock, 48)
      expect(clock.waiting()).equals(0)
      await setHeld(false)
      await runFrames(clock, 48)
      expect(clock.waiting()).greaterThan(0)
      await runFrames(clock, 400)
      expect(clock.waiting()).equals(0)
      for (const opacity of opacities()) expect(opacity).closeTo(1, 0.001)
    } finally {
      await unmount()
      clock.restore()
    }
  })

  it('ease by one style in HeldTogether, held at once, and one that comes meanwhile is as faint', async () => {
    await mount(<Many />)
    const styles = (): unknown[] =>
      propsOf<{ style: unknown[] }>(AnimatedPressable).flatMap(({ style }) =>
        style.filter(
          each =>
            typeof each === 'object' &&
            each != null &&
            'viewDescriptors' in each
        )
      )
    expect(styles()).length(20)
    expect(new Set(styles()).size).equals(1)
    await clickAll()
    expect(pressed).length(20)
    const clock = installFrameClock(performance.now())
    /** How faint they are in each frame of the next 320 ms. */
    const frames = async (): Promise<number[][]> => {
      const seen: number[][] = []
      for (let frame = 0; frame < 20; frame++) {
        await runFrames(clock, FRAME_MS)
        seen.push(opacities())
      }
      return seen
    }
    const check = (seen: number[][], end: number): void => {
      for (const [first, ...rest] of seen)
        for (const each of rest) expect(each).equals(first)
      expect(
        seen.filter(([first]) => first > 0.41 && first < 0.99)
      ).lengthOf.least(3)
      expect(seen.at(-1)![0]).closeTo(end, 0.001)
    }
    try {
      await setHeld(true)
      expect(heldNow().every(held => held)).equals(true)
      check(await frames(), 0.4)
      await clickAll()
      expect(pressed).length(20)
      await act(async () => {
        add()
      })
      expect(opacities()).length(21)
      expect(opacities()[20]).closeTo(0.4, 0.001)
      await setHeld(false)
      check(await frames(), 1)
    } finally {
      clock.restore()
    }
    expect(new Set(styles()).size).equals(1)
  })

  it('ease what one of a HeldTogether draws as it is pressed, and nothing of the others', async () => {
    await mount(<Many />)
    const drawn = (index: number): number =>
      opacityOf(buttons()[index].firstElementChild!)
    const [first] = buttons()
    const glyph = first.firstElementChild
    const clock = installFrameClock(performance.now())
    try {
      for (const press of [1, 2]) {
        for (const [type, end] of [
          ['mousedown', 0.6],
          ['mouseup', 1]
        ] as const) {
          await mouse(first, type)
          const seen: number[] = []
          for (let frame = 0; frame < 20; frame++) {
            await runFrames(clock, FRAME_MS)
            seen.push(drawn(0))
          }
          expect(
            seen.filter(each => each > 0.61 && each < 0.99),
            `${type} ${press}`
          ).lengthOf.least(3)
          expect(seen.at(-1), `${type} ${press}`).closeTo(end, 0.001)
          expect(drawn(1)).equals(1)
        }
      }
    } finally {
      clock.restore()
    }
    // The view under the pointer is the same one all along.
    expect(first.firstElementChild).equals(glyph)
    expect(opacities().every(opacity => opacity === 1)).equals(true)
  })
})
