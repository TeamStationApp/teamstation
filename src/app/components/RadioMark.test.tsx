import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { AccessibilityInfo } from 'react-native'
import Animated from 'react-native-reanimated'

import { propsOf } from '../../test/fiberProps'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { RadioMark } from './RadioMark'
import { Reveal } from './Reveal'

let choose: (on: boolean) => void

function Host({ initial }: { initial: boolean }): React.ReactElement {
  const [on, setOn] = React.useState(initial)
  choose = setOn
  return (
    <>
      {/* Hears the viewer's setting, as any screen with motion does. */}
      <Reveal>{null}</Reveal>
      <RadioMark on={on} testID="mark" />
    </>
  )
}

const ring = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-testid="mark"]')!
const dot = (): HTMLElement | null =>
  ring().querySelector<HTMLElement>(':scope > *')
const animated = (): number => propsOf(Animated.View).length
const scaleOf = (node: HTMLElement): number =>
  Number(/scale\(([\d.e-]+)\)/.exec(node.style.transform)?.[1] ?? 1)

async function turn(on: boolean, wait: number): Promise<void> {
  await React.act(async () => {
    choose(on)
  })
  await settle(wait)
}

/** The dot's opacity and scale over `ms`, every few milliseconds. */
async function watch(ms: number): Promise<Array<[number, number]>> {
  const seen: Array<[number, number]> = []
  for (let at = 0; at < ms; at += 10) {
    await settle(10)
    const node = dot()
    if (node != null) seen.push([Number(node.style.opacity), scaleOf(node)])
  }
  return seen
}

describe('RadioMark', () => {
  onSteadyClock()
  let putBack: (() => void) | undefined
  afterEach(async () => {
    await unmount()
    putBack?.()
    putBack = undefined
  })

  it('stands at its first draw, on or off, in plain views', async () => {
    await mount(<RadioMark on testID="mark" />)
    expect(dot()).not.equals(null)
    expect(animated()).equals(0)
    await unmount()
    await mount(<RadioMark on={false} testID="mark" />)
    expect(dot()).equals(null)
    expect(animated()).equals(0)
  })

  it('grows its dot in as it is chosen, and never past its size', async () => {
    putBack = preferMotion(false)
    await mount(<Host initial={false} />)
    await turn(true, 0)
    const seen = await watch(300)
    expect(seen.some(([, scale]) => scale > 0.02 && scale < 0.98)).equals(true)
    expect(seen.every(([, scale]) => scale <= 1)).equals(true)
    expect(seen.at(-1)).deep.equals([1, 1])
  })

  it('takes its dot away once it has shrunk out', async () => {
    putBack = preferMotion(false)
    await mount(<Host initial />)
    await turn(false, 0)
    expect(dot()).not.equals(null)
    const seen = await watch(260)
    expect(seen.some(([, scale]) => scale > 0.02 && scale < 0.98)).equals(true)
    expect(dot()).equals(null)
  })

  it('keeps its dot when it is chosen again as it goes', async () => {
    putBack = preferMotion(false)
    await mount(<Host initial />)
    await turn(false, 30)
    await turn(true, 300)
    expect(dot()!.style.opacity).equals('1')
  })

  it('only fades its dot, at its full size, with Reduce Motion on', async () => {
    putBack = preferMotion(true)
    await mount(<Host initial={false} />)
    await turn(true, 0)
    const seen = await watch(300)
    expect(seen.some(([opacity]) => opacity > 0.02 && opacity < 0.98)).equals(
      true
    )
    expect(seen.every(([, scale]) => scale === 1)).equals(true)
  })

  it('listens for nothing, however many are drawn', async () => {
    putBack = preferMotion(false)
    let listeners = 0
    AccessibilityInfo.addEventListener = () => {
      listeners++
      return { remove: () => undefined }
    }
    await mount(
      <>
        {Array.from({ length: 400 }, (_, index) => (
          <RadioMark key={index} on={index === 7} />
        ))}
      </>
    )
    expect(listeners).equals(0)
    expect(animated()).equals(0)
  })
})
