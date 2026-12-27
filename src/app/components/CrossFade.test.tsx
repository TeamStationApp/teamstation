import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { Text } from 'react-native'
import { Easing } from 'react-native-reanimated'

import {
  type MotionStage,
  motionStage,
  render,
  rerender,
  unmount
} from '../../test/tessTestKit'
import { CrossFade } from './CrossFade'
import { GivesWay } from './GivesWay'

/** The boxes drawn with these words in them, each the one that would fade. */
function boxesOf(words: string): HTMLElement[] {
  return Array.from(document.body.querySelectorAll('*'))
    .filter(node => node.childElementCount === 0 && node.textContent === words)
    .map(node => node.parentElement!.parentElement!)
}

/** What Reanimated gives the browser to play on a box. */
function fadeOf(box: HTMLElement): { name: string; seconds: number } {
  const { animationName, animationDuration } = box.style
  return { name: animationName, seconds: parseFloat(animationDuration) }
}

/** The four numbers of the curve the browser plays a box's fade on. */
function curveOf(box: HTMLElement): number[] {
  const timing = box.style.animationTimingFunction
  const numbers = /^cubic-bezier\((.*)\)$/.exec(timing)?.[1].split(',')
  if (numbers?.length !== 4) throw new Error(`No curve: "${timing}"`)
  return numbers.map(Number)
}

/** The box's fade slows to a stop, on the app's own fade curve. */
function expectEasedToStop(box: HTMLElement): void {
  const curve = curveOf(box)
  ;[1 / 3, 2 / 3, 2 / 3, 1].forEach((number, at) => {
    expect(curve[at]).closeTo(number, 1e-6)
  })
  const [x1, y1, x2, y2] = curve
  const played = Easing.bezierFn(x1, y1, x2, y2)
  const places = Array.from({ length: 9 }, (_, step) => played(step / 8))
  const steps = places.slice(1).map((place, at) => place - places[at])
  steps.slice(1).forEach((step, at) => {
    expect(step).lessThan(steps[at])
  })
  expect(steps[7]).lessThan(steps[0] / 4)
  expect(Math.max(...places)).at.most(1)
}

describe('what takes another’s place', () => {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  const inPlace = {
    CrossFade: (of: string, words: string) => (
      <CrossFade of={of}>
        <Text>{words}</Text>
      </CrossFade>
    ),
    GivesWay: (of: string, words: string) => (
      <GivesWay id={of}>
        <Text>{words}</Text>
      </GivesWay>
    )
  }

  for (const [name, draw] of Object.entries(inPlace))
    for (const reduced of [false, true])
      it(`fades in as the last fades out, each slowing to a stop: ${name}, Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
        stage = await motionStage({ reduced })
        await render(draw('one', 'First'))
        await rerender(draw('two', 'Second'))
        await stage.advance(17)
        const [[going, ...olds], [coming, ...news]] = [
          boxesOf('First'),
          boxesOf('Second')
        ]
        expect([...olds, ...news]).length(0)
        expect(fadeOf(coming)).deep.equals({ name: 'FadeIn', seconds: 0.16 })
        expect(fadeOf(going)).deep.equals({ name: 'FadeOut', seconds: 0.12 })
        expectEasedToStop(coming)
        expectEasedToStop(going)
      })

  it('stands at once as it is first drawn', async () => {
    stage = await motionStage()
    await render(inPlace.CrossFade('one', 'First'))
    await stage.advance(17)
    const [box] = boxesOf('First')
    expect(box.style.animationName).equals('')
    expect(box.style.opacity).not.equals('0')
  })

  it('changes with no fade what it draws under the same name', async () => {
    stage = await motionStage()
    await render(inPlace.CrossFade('one', 'First'))
    const [box] = boxesOf('First')
    await rerender(inPlace.CrossFade('one', 'Second'))
    await stage.advance(17)
    expect(boxesOf('First')).length(0)
    expect(boxesOf('Second')).deep.equals([box])
    expect(box.style.animationName).equals('')
  })

  it('leaves nothing of the last but the copy that fades', async () => {
    stage = await motionStage()
    const host = await render(inPlace.CrossFade('one', 'First'))
    await rerender(inPlace.CrossFade('two', 'Second'))
    await stage.advance(17)
    // The stage has the copies drawn in the page, not in the tree.
    expect(host.textContent).equals('Second')
    expect(boxesOf('First').map(box => fadeOf(box).name)).deep.equals([
      'FadeOut'
    ])
  })
})
