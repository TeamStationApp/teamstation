import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text, View } from 'react-native'

import { mount, unmount } from '../../test/gameFormDom'
import {
  cameIn,
  copyAround,
  frame,
  leftNoCopy,
  wentOut
} from '../../test/motionDom'
import { Fading, FadingReveal, FadingText } from './FadingText'

let say: (words: [string, string]) => void
let go: () => void

/** Two texts in one column, which change together, in a part that goes. */
function Lines(): React.ReactElement {
  const [words, setWords] = React.useState<[string, string]>(['Ravens', 'Home'])
  const [there, setThere] = React.useState(true)
  say = setWords
  go = () => {
    setThere(false)
  }
  return (
    <Fading id={there ? 'lines' : 'other'}>
      {there && (
        <View testID="column">
          <FadingText>{words[0]}</FadingText>
          <FadingText>{words[1]}</FadingText>
        </View>
      )}
    </Fading>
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
    offsetHeight: { configurable: true, get: () => 44 },
    offsetWidth: { configurable: true, get: () => 200 }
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

  it('holds what it stands in at its size while the copies that fade are placed, and lets it go', async function () {
    const sizes: string[][] = []
    const inside = column()
    const append = inside.appendChild.bind(inside)
    inside.appendChild = node => {
      if ((node as unknown as { isDummy?: boolean }).isDummy === true)
        sizes.push([inside.style.width, inside.style.height])
      return append(node)
    }
    const [name, side] = [line('Ravens'), line('Home')]
    await change(['Choose Home Team', 'Away'])
    expect(sizes).deep.equals([
      ['200px', '44px'],
      ['200px', '44px']
    ])
    expect([inside.style.width, inside.style.height]).deep.equals(['', ''])
    await frame()
    expect([wentOut(name), wentOut(side)]).deep.equals([true, true])
    expect(cameIn(line('Away'))).equals(true)
  })

  it('has let it go by the time the Reveal around it measures its new height', async function () {
    await unmount()
    let next: () => void
    const Steps = (): React.ReactElement => {
      const [step, setStep] = React.useState('name')
      next = () => {
        setStep('location')
      }
      return (
        <FadingReveal testID="step" id={step}>
          <Text>{step}</Text>
        </FadingReveal>
      )
    }
    await mount(<Steps />)
    const inner = document.querySelector('[data-testid="step"]')!
      .firstElementChild as HTMLElement
    const measured: string[] = []
    Object.defineProperty(inner, 'offsetHeight', {
      configurable: true,
      get: () => {
        measured.push(inner.style.height)
        return 44
      }
    })
    await act(async () => {
      next()
    })
    expect(inner.textContent).includes('location')
    expect(measured.length).greaterThan(1)
    expect(new Set(measured)).deep.equals(new Set(['']))
  })

  it('goes with what in it has faded in standing, not fading in again', async function () {
    await change(['Hawks', 'Home'])
    await frame()
    const name = line('Hawks')
    expect(name.style.animationName).equals('FadeIn')
    await act(async () => {
      go()
    })
    await frame()
    expect(copyAround(name)).not.equals(undefined)
    expect(name.style.animationName).equals('')
  })

  it('leaves no copy when it goes with the screen around it', async function () {
    const name = line('Ravens')
    const inside = column()
    await unmount()
    expect(leftNoCopy(name)).equals(true)
    expect(inside.style.height).equals('')
  })
})
