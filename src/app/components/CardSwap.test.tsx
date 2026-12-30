import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { Platform, Text } from 'react-native'

import { copyOf } from '../../test/fadingCopy'
import { mount, preferMotion, redraw, unmount } from '../../test/gameFormDom'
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
})
