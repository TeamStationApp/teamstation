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
    offsetWidth: { configurable: true, get: () => 200 },
    getBoundingClientRect: {
      configurable: true,
      value: () => ({ width: 200.39, height: 44 })
    }
  }
  const saved = Object.keys(layout).map(
    name =>
      [
        name,
        Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, name)
      ] as const
  )

  beforeEach(async function () {
    Object.defineProperties(window.HTMLElement.prototype, layout)
    await mount(<Lines />)
  })
  afterEach(async function () {
    await unmount()
    for (const [name, was] of saved)
      if (was != null)
        Object.defineProperty(window.HTMLElement.prototype, name, was)
      else Reflect.deleteProperty(window.HTMLElement.prototype, name)
  })

  it('holds what it stands in at its size while the copies that fade are placed, and lets it go', async function () {
    const sizes: string[][] = []
    const inside = column()
    const append = inside.appendChild.bind(inside)
    inside.appendChild = node => {
      if ((node as unknown as { isDummy?: boolean }).isDummy === true)
        sizes.push([
          inside.style.width,
          inside.style.height,
          inside.style.contain
        ])
      return append(node)
    }
    const [name, side] = [line('Ravens'), line('Home')]
    await change(['Choose Home Team', 'Away'])
    expect(sizes).deep.equals([
      ['200.39px', '44px', 'paint'],
      ['200.39px', '44px', 'paint']
    ])
    expect([
      inside.style.width,
      inside.style.height,
      inside.style.contain
    ]).deep.equals(['', '', ''])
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

  it('keeps no fade once it is in, so what scales it away brings nothing in again', async function () {
    await change(['Hawks', 'Home'])
    await frame()
    const name = line('Hawks')
    expect(name.style.animationName).equals('FadeIn')
    // One of something in it is not its own.
    const inner = name.appendChild(document.createElement('b'))
    const fadedIn = (): Event =>
      Object.assign(new window.Event('animationend', { bubbles: true }), {
        animationName: 'FadeIn'
      })
    inner.dispatchEvent(fadedIn())
    expect(name.style.animationName).equals('FadeIn')
    name.dispatchEvent(fadedIn())
    expect(name.style.animationName).equals('')
  })

  it('keeps what goes where it stood across, though what it stands in narrows from the right', async function () {
    const name = line('Ravens')
    // The column's left edge moves 42.5 to the right once the next is in.
    let edge = 200
    Object.defineProperty(
      window.HTMLElement.prototype,
      'getBoundingClientRect',
      {
        configurable: true,
        value(this: HTMLElement) {
          const across = Number.parseFloat(this.style.left)
          const left = edge + (Number.isNaN(across) ? 0 : across)
          return { left, width: 91, height: 18 }
        }
      }
    )
    const inside = column()
    const append = inside.appendChild.bind(inside)
    inside.appendChild = node => {
      const added = append(node)
      if ((node as unknown as { isDummy?: boolean }).isDummy === true)
        edge = 242.5
      return added
    }
    await change(['Final', 'Home'])
    const { dummyClone } = name as HTMLElement & { dummyClone?: HTMLElement }
    expect(dummyClone!.getBoundingClientRect().left).equals(200)
  })

  it('changed again on the way, goes from the strength it had and comes back from its own', async function () {
    const real = performance.now.bind(performance)
    let clock = 1000
    performance.now = () => clock
    try {
      const copyOf = (view: HTMLElement): HTMLElement =>
        (view as HTMLElement & { dummyClone?: HTMLElement }).dummyClone!
      const first = line('Ravens')
      await change(['Choose Home Team', 'Home'])
      await frame()
      const second = line('Choose Home Team')
      expect(copyOf(first).style.animationDelay).equals('0s')
      expect(second.style.animationDelay).equals('0s')
      const curve = second.style.animationTimingFunction
      expect(curve).match(/^cubic-bezier/)
      clock += 48
      await change(['Ravens', 'Home'])
      // What came for 48 ms, on the fades' curve, is 0.51 strong: 34 ms into
      // the 120 of its way out.
      expect(copyOf(second).style.animationName).equals('FadeOut')
      expect(parseFloat(copyOf(second).style.animationDelay)).closeTo(
        -0.0343,
        0.001
      )
      expect(copyOf(second).style.animationTimingFunction).equals(curve)
      // What had gone for 48 ms is 0.36 strong: 32 ms into the 160 of its way in.
      await frame()
      const back = line('Ravens')
      expect(back.style.animationName).equals('FadeIn')
      expect(parseFloat(back.style.animationDelay)).closeTo(-0.032, 0.001)
      expect(back.style.animationTimingFunction).equals(curve)
      expect(copyOf(first).style.visibility).equals('hidden')
      // At rest again, the next change starts whole.
      clock += 1000
      await change(['Hawks', 'Home'])
      expect(copyOf(back).style.animationDelay).equals('0s')
    } finally {
      performance.now = real
    }
  })

  it('leaves no copy when it goes with the screen around it', async function () {
    const name = line('Ravens')
    const inside = column()
    await unmount()
    expect(leftNoCopy(name)).equals(true)
    expect(inside.style.height).equals('')
  })
})
