import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { Dimensions, Platform, Text } from 'react-native'

import {
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  unmount
} from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
import { RisingSheet } from './RisingSheet'
import { Sheet } from './Sheet'
import { EXIT_MS } from './stateMotion'

const os = Platform.OS
const screen = Object.getOwnPropertyDescriptor(Dimensions, 'get')!
let restore: (() => void) | undefined
afterEach(async () => {
  await unmount()
  Platform.OS = os
  Object.defineProperty(Dimensions, 'get', screen)
  restore?.()
  restore = undefined
})

/** Open draws the sheet, as its modal does, and Turn turns it over. */
function Sheeted(): React.ReactElement {
  const [drawn, setDrawn] = React.useState(false)
  const [up, setUp] = React.useState(true)
  return (
    <>
      <Text
        accessibilityRole="button"
        onPress={() => {
          setDrawn(true)
        }}
      >
        Open
      </Text>
      <Text
        accessibilityRole="button"
        onPress={() => {
          setUp(held => !held)
        }}
      >
        Turn
      </Text>
      {drawn && (
        <RisingSheet up={up} testID="sheet">
          <Text>Remove Owls?</Text>
        </RisingSheet>
      )}
    </>
  )
}

/** A `Sheet` a screen keeps while it closes. */
function Closing(): React.ReactElement {
  const [open, setOpen] = React.useState(true)
  return (
    <>
      <Text
        accessibilityRole="button"
        onPress={() => {
          setOpen(false)
        }}
      >
        Close
      </Text>
      <Sheet visible={open} onClose={() => {}} closeLabel="Shut" testID="sheet">
        <Text>Columns</Text>
      </Sheet>
    </>
  )
}

const sheet = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-testid="sheet"]')!
/** How far down it stands, in percent of its own height. */
const down = (): number =>
  Number(/translateY\((-?[\d.]+)%\)/.exec(sheet().style.transform)?.[1])

describe('a rising sheet', function () {
  it('is kept in a browser for its slide down, timed from the frame that starts it, which a busy page draws late', async function () {
    restore = preferMotion(false)
    await mount(<Closing />)
    await settle(400)
    const asked = globalThis.requestAnimationFrame
    const frames: FrameRequestCallback[] = []
    globalThis.requestAnimationFrame = frame => frames.push(frame)
    try {
      await press('Close')
      // The slide's own time is over with no frame drawn: it is still there.
      await settle(EXIT_MS + 100)
      expect(down()).eq(100)
      for (const frame of frames.splice(0)) frame(performance.now())
      await settle(EXIT_MS / 2)
      expect(sheet()).not.eq(null)
      await settle(EXIT_MS / 2 + 40)
      expect(sheet()).eq(null)
    } finally {
      globalThis.requestAnimationFrame = asked
    }
  })

  it('rests where its layout puts it, and slides back out of sight', async function () {
    restore = preferMotion(false)
    await mount(<Sheeted />)
    await press('Open')
    await settle(400)
    expect(down()).eq(0)
    expect(sheet().getAttribute('aria-hidden')).not.eq('true')
    await press('Turn')
    expect(sheet().getAttribute('aria-hidden')).eq('true')
    await settle(300)
    expect(down()).eq(100)
    await press('Turn')
    await settle(400)
    expect(down()).eq(0)
  })

  it('fades in place under Reduce Motion', async function () {
    restore = preferMotion(true)
    await mount(<Sheeted />)
    await press('Open')
    await settle(300)
    expect(down()).eq(0)
    expect(Number(sheet().style.opacity)).eq(1)
    await press('Turn')
    await settle(300)
    expect(down()).eq(0)
    expect(Number(sheet().style.opacity)).eq(0)
  })

  it(
    'waits on Android for its window’s full size, or a short while',
    steadily(async function () {
      restore = preferMotion(false)
      Platform.OS = 'android'
      Dimensions.get = () => ({
        width: 400,
        height: 800,
        scale: 1,
        fontScale: 1
      })
      await mount(<Sheeted />)
      await press('Open')
      // Reduce Motion's answer has come, and well within the longest wait.
      await settle(50)
      expect(Number(sheet().style.opacity)).eq(0)
      expect(down()).eq(100)
      // Laid out once, short of the window: it waits on.
      await layOutAll(700)
      await settle(20)
      expect(Number(sheet().style.opacity)).eq(0)
      await layOutAll(800)
      await settle(50)
      expect(Number(sheet().style.opacity)).eq(1)
      // Sliding up, not there at once.
      expect(down()).within(0.01, 99.99)
      await settle(400)
      expect(down()).eq(0)
      await unmount()

      // A window whose size never changes.
      await mount(<Sheeted />)
      await press('Open')
      await settle(300)
      await settle(400)
      expect(Number(sheet().style.opacity)).eq(1)
      expect(down()).eq(0)
    })
  )
})
