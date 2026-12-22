import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import {
  allByTestId,
  byTestId,
  fadeOf,
  type MotionStage,
  motionStage,
  render,
  rerender,
  unmount
} from '../../test/tessTestKit'
import { TessMicButton } from './TessMicButton'
import type { TessMicrophone } from './useTessMicrophone'

function button(state: TessMicrophone['state']): React.ReactElement {
  const nothing = (): void => undefined
  return (
    <TessMicButton
      mic={{
        available: true,
        state,
        message: null,
        press: nothing,
        lift: nothing,
        cancel: nothing,
        toggle: nothing,
        levels: { subscribe: () => nothing }
      }}
    />
  )
}

describe("Tess's microphone button, as it changes", function () {
  let stage: MotionStage | undefined

  afterEach(async () => {
    await unmount()
    stage?.restore()
    stage = undefined
  })

  /** Each look drawn: its fill, what it holds, and how it fades. */
  const faces = (): string[] =>
    allByTestId('Tess mic face')
      .map(face =>
        [
          getComputedStyle(face).backgroundColor,
          face.querySelector('[role="progressbar"]') == null
            ? 'mic'
            : 'spinner',
          fadeOf(face)
        ].join(' ')
      )
      .sort()

  it('fades its red fill in over its own, and the spinner over that, in the one button', async function () {
    stage = await motionStage()
    await render(button('idle'))
    const node = byTestId('Tess mic')
    const [still] = faces()
    expect(still).includes('mic').and.not.includes(' in')
    const plain = getComputedStyle(byTestId('Tess mic face')!).backgroundColor
    await rerender(button('recording'))
    await stage.advance(16)
    const red = getComputedStyle(
      allByTestId('Tess mic face').find(face => fadeOf(face) === 'in')!
    ).backgroundColor
    expect(red).not.equals(plain)
    expect(faces()).deep.equals([`${plain} mic out`, `${red} mic in`].sort())
    // Its looks take no press: the button has them all, whatever it shows.
    expect(getComputedStyle(node!.firstElementChild!).pointerEvents).equals(
      'none'
    )
    await rerender(button('transcribing'))
    await stage.advance(16)
    expect(faces()).includes(`${plain} spinner in`)
    expect(faces()).includes(`${red} mic out`)
    expect(byTestId('Tess mic')).equals(node)
  })

  it('keeps its own fill whole as it opens, gives up and is done, dimming it and changing only its mark', async function () {
    stage = await motionStage()
    await render(button('idle'))
    const face = byTestId('Tess mic face')!
    const dimmed = byTestId('Tess mic')!.firstElementChild as HTMLElement
    /** The one face drawn, and its opacity. */
    const dim = (): number => {
      expect(allByTestId('Tess mic face')).deep.equals([face])
      expect(fadeOf(face)).equals(undefined)
      return Number(getComputedStyle(dimmed).opacity)
    }
    expect(dim()).equals(1)
    for (const [state, from, to] of [
      ['opening', 1, 0.7],
      ['idle', 0.7, 1]
    ] as const) {
      await rerender(button(state))
      expect(dim()).equals(from)
      await stage.advance(48)
      expect(dim()).greaterThan(0.7).and.lessThan(1)
      await stage.advance(200)
      expect(dim()).equals(to)
    }
    // The words worked out: the spinner gives way on the same fill.
    await rerender(button('transcribing'))
    await stage.advance(16)
    const spinner = (): HTMLElement =>
      document.body.querySelector<HTMLElement>('[role="progressbar"]')!
    expect(dim()).equals(1)
    expect(fadeOf(spinner())).equals('in')
    await rerender(button('idle'))
    await stage.advance(16)
    expect(dim()).equals(1)
    expect(fadeOf(spinner())).equals('out')
  })
})
