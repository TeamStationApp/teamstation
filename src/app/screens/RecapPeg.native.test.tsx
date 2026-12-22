import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'
import { type SharedValue, useSharedValue } from 'react-native-reanimated'

import { mount, settle, unmount } from '../../test/gameFormDom'
import { RecapPeg } from './RecapPeg.native'

const NONE = { top: 0, right: 0, bottom: 0, left: 0 }

const node = (testId: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!

/** Tells a view its height, as a phone's layout does. */
async function laidOut(testId: string, height: number): Promise<void> {
  const view = node(testId)
  const key = Object.keys(view).find(name => name.startsWith('__reactFiber$'))!
  let fiber = (view as unknown as Record<string, any>)[key]
  while (fiber != null && fiber.memoizedProps?.onLayout == null)
    fiber = fiber.return
  await act(async () => {
    fiber.memoizedProps.onLayout({
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height } }
    })
  })
}

describe("a recap's player beside its article on a phone", () => {
  afterEach(async () => {
    await unmount()
  })

  /** How far down its row the player is drawn. */
  const down = (): number =>
    Number(
      /translateY\((-?[\d.]+)px\)/.exec(node('recap-peg').style.transform)?.[1]
    )

  it('moves as far as the pills do, and no further than its row’s end', async () => {
    let shift: SharedValue<number> | undefined
    function Page(): React.ReactElement {
      shift = useSharedValue(0)
      return (
        <RecapPeg
          player={<Text>film</Text>}
          playerWidth={420}
          sideWidth={300}
          top={100}
          shift={shift}
          column={NONE}
          insets={NONE}
        >
          <Text>article</Text>
        </RecapPeg>
      )
    }
    await mount(<Page />)
    await laidOut('recap-columns', 900)
    await laidOut('recap-peg', 240)
    expect(node('recap-peg').style.width).equals('420px')
    expect(node('recap-side').style.width).equals('300px')
    for (const [moved, drawn] of [
      [0, 0],
      [350, 350],
      [2000, 660],
      [120, 120]
    ]) {
      await act(async () => {
        shift!.value = moved
      })
      await settle()
      expect(down()).equals(drawn)
    }
  })

  it('stands still beside an article shorter than it is', async () => {
    let shift: SharedValue<number> | undefined
    function Page(): React.ReactElement {
      shift = useSharedValue(80)
      return (
        <RecapPeg
          player={<Text>film</Text>}
          playerWidth={420}
          sideWidth={300}
          top={100}
          shift={shift}
          column={NONE}
          insets={NONE}
        >
          <Text>article</Text>
        </RecapPeg>
      )
    }
    await mount(<Page />)
    await laidOut('recap-columns', 200)
    await laidOut('recap-peg', 240)
    await settle()
    expect(down()).equals(0)
    expect(shift!.value).equals(80)
  })
})
