import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import { Text, View } from 'react-native'

import {
  mount,
  preferMotion,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { HeaderSlotProvider } from './headerSlot'
import { useHeldScroll } from './useHeldScroll'

/** The page's own measures: its header, what is in view of it, all of it. */
const HEADER = 60
const SHOWN = 600
const LENGTH = 1500
const END = LENGTH - SHOWN
/** Longer than a page takes to count as at rest, and well short of it. */
const RESTED_MS = 200
const MOVING_MS = 40

let page: ReturnType<typeof useHeldScroll>
let removeRow: () => void

function Page(): React.ReactElement {
  const [rows, setRows] = React.useState(['Babe Ruth', 'Hank Aaron'])
  removeRow = () => {
    setRows(['Babe Ruth'])
  }
  page = useHeldScroll()
  return (
    <View testID="page" style={page.contentStyle}>
      {rows.map(row => (
        <Text key={row}>{row}</Text>
      ))}
    </View>
  )
}

async function open(): Promise<void> {
  await mount(
    <HeaderSlotProvider headerHeight={HEADER} onHandoff={() => undefined}>
      <Page />
    </HeaderSlotProvider>
  )
}

/** The page is seen at `y`, and `ms` go by. */
async function scroll(y: number, ms = RESTED_MS): Promise<void> {
  await act(async () => {
    page.onScroll!({
      nativeEvent: {
        contentOffset: { x: 0, y },
        contentSize: { width: 402, height: LENGTH },
        layoutMeasurement: { width: 402, height: SHOWN }
      }
    } as unknown as NativeSyntheticEvent<NativeScrollEvent>)
  })
  await settle(ms)
}

/** How long the page is kept, its header included; undefined when it is not. */
function kept(): number | undefined {
  const { minHeight } = document.querySelector<HTMLElement>(
    '[data-testid="page"]'
  )!.style
  return minHeight === '' ? undefined : parseFloat(minHeight) + HEADER
}

/** Gives the window another size, as a phone being turned does. */
async function resize(width: number, height: number): Promise<void> {
  const root = document.documentElement
  Object.defineProperty(root, 'clientWidth', {
    configurable: true,
    value: width
  })
  Object.defineProperty(root, 'clientHeight', {
    configurable: true,
    value: height
  })
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
}

describe('a page held where it rests', () => {
  let restore: () => void = () => undefined
  afterEach(async () => {
    await unmount()
    restore()
    Reflect.deleteProperty(document.documentElement, 'clientWidth')
    Reflect.deleteProperty(document.documentElement, 'clientHeight')
    window.dispatchEvent(new window.Event('resize'))
  })

  it('with Reduce Motion on, stays as long as it was when a row leaves at its end', async () => {
    restore = preferMotion(true)
    await open()
    expect(kept()).equals(undefined)
    await scroll(END)
    expect(kept()).equals(LENGTH)
    await act(async () => {
      removeRow()
    })
    expect(text()).equals('Babe Ruth')
    expect(kept()).equals(LENGTH)
  })

  it('lets go of the room at its end as the reader scrolls up from it, and of all of it at the top', async () => {
    restore = preferMotion(true)
    await open()
    await scroll(END)
    await scroll(END - 250)
    expect(kept()).equals(LENGTH - 250)
    await scroll(0)
    expect(kept()).equals(undefined)
  })

  it('changes nothing while it is moving, only once it has come to rest', async () => {
    restore = preferMotion(true)
    await open()
    // Longer in all than a rest, with no pause in it as long as one.
    for (let step = 5; step >= 0; step--) {
      await scroll(END - step * 10, MOVING_MS)
      expect(kept()).equals(undefined)
    }
    await settle(RESTED_MS)
    expect(kept()).equals(LENGTH)
  })

  it('pulled past its end, is kept no longer than it is', async () => {
    restore = preferMotion(true)
    await open()
    await scroll(END + 80)
    expect(kept()).equals(LENGTH)
  })

  it('is laid out anew once the window is turned, and held again where it next rests', async () => {
    restore = preferMotion(true)
    await resize(402, 874)
    await open()
    await scroll(END)
    expect(kept()).equals(LENGTH)
    await resize(874, 402)
    expect(kept()).equals(undefined)
    await scroll(300)
    expect(kept()).equals(300 + SHOWN)
  })

  it('with motion on, is not held: what leaves shrinks, and the page with it', async () => {
    restore = preferMotion(false)
    await open()
    expect(page.onScroll).equals(undefined)
    expect(kept()).equals(undefined)
  })
})
