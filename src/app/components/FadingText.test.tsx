import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { View } from 'react-native'

import { mount, unmount } from '../../test/gameFormDom'
import { cameIn, frame, leftNoCopy, wentOut } from '../../test/motionDom'
import { FadingText } from './FadingText'

let say: (words: [string, string]) => void

/** Two texts in one column, which change together. */
function Lines(): React.ReactElement {
  const [words, setWords] = React.useState<[string, string]>(['Ravens', 'Home'])
  say = setWords
  return (
    <View testID="column">
      <FadingText>{words[0]}</FadingText>
      <FadingText>{words[1]}</FadingText>
    </View>
  )
}

describe('FadingText', function () {
  const column = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="column"]')!
  const line = (words: string): HTMLElement =>
    [...column().querySelectorAll<HTMLElement>('div')].find(
      node => node.textContent === words
    )!
  const change = async (words: [string, string]): Promise<void> => {
    await act(async () => {
      say(words)
    })
  }
  /** jsdom lays nothing out: a view stands in its parent, 44 tall. */
  const layout = {
    offsetParent: {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement
      }
    },
    offsetHeight: { configurable: true, get: () => 44 }
  }
  const saved = Object.keys(layout).map(
    name =>
      [
        name,
        Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, name)!
      ] as const
  )

  beforeEach(async function () {
    Object.defineProperties(window.HTMLElement.prototype, layout)
    await mount(<Lines />)
  })
  afterEach(async function () {
    await unmount()
    for (const [name, was] of saved)
      Object.defineProperty(window.HTMLElement.prototype, name, was)
  })

  it('holds what it stands in at its height while the copies that fade are placed, and lets it go', async function () {
    const heights: string[] = []
    const inside = column()
    const append = inside.appendChild.bind(inside)
    inside.appendChild = node => {
      if ((node as unknown as { isDummy?: boolean }).isDummy === true)
        heights.push(inside.style.height)
      return append(node)
    }
    const [name, side] = [line('Ravens'), line('Home')]
    await change(['Choose Home Team', 'Away'])
    expect(heights).deep.equals(['44px', '44px'])
    expect(inside.style.height).equals('')
    await frame()
    expect([wentOut(name), wentOut(side)]).deep.equals([true, true])
    expect(cameIn(line('Away'))).equals(true)
  })

  it('leaves no copy when it goes with the screen around it', async function () {
    const name = line('Ravens')
    const inside = column()
    await unmount()
    expect(leftNoCopy(name)).equals(true)
    expect(inside.style.height).equals('')
  })
})
