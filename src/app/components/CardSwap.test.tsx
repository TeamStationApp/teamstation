import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { Platform, Text } from 'react-native'

import { copyOf } from '../../test/fadingCopy'
import {
  mount,
  preferMotion,
  redraw,
  settle,
  unmount
} from '../../test/gameFormDom'
import { CardSwap } from './CardSwap'

/** The element reading exactly `words`, if it is drawn. */
const node = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    at => at.textContent === words
  )

const card = (words: string, glass?: boolean): React.ReactElement => (
  <CardSwap holds={words} glass={glass}>
    <Text>{words}</Text>
  </CardSwap>
)

describe('a card whose size follows what it holds', function () {
  const os = Platform.OS
  let undo: () => void = () => undefined
  afterEach(async function () {
    await unmount()
    undo()
    undo = () => undefined
    Platform.OS = os
  })

  it('stays the one as what it holds changes, with motion on', async function () {
    undo = preferMotion(false)
    await mount(card('Two teams'))
    const { view } = copyOf(node('Two teams')!)
    await redraw(card('Three teams'))
    expect(copyOf(node('Three teams')!).view).equals(view)
    expect(node('Two teams')).equals(undefined)
  })

  for (const phone of ['ios', 'android', 'web'] as const)
    it(`with Reduce Motion on, on ${phone}, fades the old card out over ${phone === 'ios' ? 'a new one, there at once when it holds glass' : 'a new one fading in'}`, async function () {
      undo = preferMotion(true)
      Platform.OS = phone
      await mount(card('Two teams', true))
      await redraw(card('Three teams', true))
      expect(copyOf(node('Two teams')!).leaving).equals(true)
      const { opacity } = copyOf(node('Three teams')!)
      if (phone === 'ios') expect(opacity).equals(1)
      else expect(opacity).lessThan(1)
      await settle(400)
      expect(node('Two teams')).equals(undefined)
      // With no glass in it, it fades in on them all.
      await redraw(card('Four teams'))
      expect(copyOf(node('Four teams')!).opacity).lessThan(1)
    })
})
