import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { propsOf } from '../../test/fiberProps'
import { FRAME_MS, installFrameClock, runFrames } from '../../test/frameClock'
import { mount, settle, unmount } from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
import { Button } from './Button'
import { DangerText } from './DangerText'
import {
  AnimatedPressable,
  EasedHolds,
  HeldPressable,
  HeldRow,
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

/** Five rows of four buttons held together, and one more row with each `add`. */
function Many(): React.ReactElement {
  const [held, setHeld] = React.useState(false)
  const [count, setCount] = React.useState(5)
  hold = setHeld
  add = () => {
    setCount(before => before + 1)
  }
  return (
    <HeldTogether held={held} faint={0.4}>
      {Array.from({ length: count }).map((_, row) => (
        <HeldRow key={row}>
          {[0, 1, 2, 3].map(place => (
            <HeldPressable
              key={place}
              label={`Reject ${row * 4 + place}`}
              pressedTo={0.6}
              style={{ width: 44 }}
              onPress={() => {
                pressed.push(String(row * 4 + place))
              }}
            >
              <Text>x</Text>
            </HeldPressable>
          ))}
        </HeldRow>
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

  it(
    'ease to faint and back in EasedHolds, held at once, and once each',
    steadily(async () => {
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
  )

  it(
    'stand faint in EasedHolds when first drawn held, and answer a press',
    steadily(async () => {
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
  )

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

  it('ease together in HeldTogether by a style for each row, held at once, and a row that comes is as faint and writes to no other', async () => {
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
    const byRow = (count: number): void => {
      const all = styles()
      expect(all).length(count * 4)
      expect(new Set(all).size).equals(count)
      for (const [index, each] of all.entries())
        expect(each).equals(all[index - (index % 4)])
    }
    /** How often Reanimated writes to the buttons there are as a row comes. */
    const writesOfARow = async (): Promise<number> => {
      let writes = 0
      const drawn = buttons() as Array<HTMLElement & { previousStyle?: object }>
      for (const button of drawn) {
        let was = button.previousStyle
        // It keeps what it wrote last there, each time it writes.
        Object.defineProperty(button, 'previousStyle', {
          configurable: true,
          get: () => was,
          set: (now: object) => {
            was = now
            writes++
          }
        })
      }
      await act(async () => {
        add()
      })
      await settle(50)
      for (const button of drawn) {
        const was = button.previousStyle
        Object.defineProperty(button, 'previousStyle', {
          configurable: true,
          writable: true,
          value: was
        })
      }
      return writes
    }
    expect(await writesOfARow()).equals(0)
    byRow(6)
    await clickAll()
    expect(pressed).length(24)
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
      expect(pressed).length(24)
      await act(async () => {
        add()
      })
      expect(opacities()).length(28)
      for (const each of opacities().slice(24)) expect(each).closeTo(0.4, 0.001)
      await setHeld(false)
      check(await frames(), 1)
    } finally {
      clock.restore()
    }
    byRow(7)
  })

  it('ease one of a HeldTogether as it is pressed, and no other, with no view coming, going or standing in it', async () => {
    await mount(<Many />)
    const [first] = buttons()
    // What is drawn stands in the button itself, with no view between the two.
    const inside = (): Element[] => [...first.querySelectorAll('*')]
    const drawn = inside()
    expect(drawn).length(1)
    expect(drawn[0].textContent).equals('x')
    const moved: MutationRecord[] = []
    const watch = new window.MutationObserver(records => {
      moved.push(...records)
    })
    watch.observe(document.body, { childList: true, subtree: true })
    const clock = installFrameClock(performance.now())
    const frames = async (): Promise<number[][]> => {
      const seen: number[][] = []
      for (let frame = 0; frame < 20; frame++) {
        await runFrames(clock, FRAME_MS)
        seen.push(opacities())
      }
      return seen
    }
    try {
      for (const press of [1, 2]) {
        for (const [type, end] of [
          ['mousedown', 0.6],
          ['mouseup', 1]
        ] as const) {
          await mouse(first, type)
          const seen = await frames()
          expect(
            seen.filter(([each]) => each > 0.61 && each < 0.99),
            `${type} ${press}`
          ).lengthOf.least(3)
          expect(seen.at(-1)![0], `${type} ${press}`).closeTo(end, 0.001)
          for (const [, ...others] of seen)
            expect(others.every(opacity => opacity === 1)).equals(true)
        }
      }
      // One that has been pressed still goes faint and back with the rest.
      for (const [held, end] of [
        [true, 0.4],
        [false, 1]
      ] as const) {
        await setHeld(held)
        const seen = await frames()
        for (const [each, ...others] of seen)
          for (const other of others) expect(other).closeTo(each, 0.001)
        expect(seen.at(-1)![0]).closeTo(end, 0.001)
      }
    } finally {
      clock.restore()
    }
    moved.push(...watch.takeRecords())
    watch.disconnect()
    expect(moved).length(0)
    expect(buttons()[0]).equals(first)
    expect(inside()).deep.equals(drawn)
  })
})
