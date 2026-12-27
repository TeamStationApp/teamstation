import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { cssColor, eachFrame, expectEased, inkOf } from '../../test/easedColors'
import { type FrameClock, installFrameClock } from '../../test/frameClock'
import { mount, redraw, unmount } from '../../test/gameFormDom'
import { changeTheme, useTheme } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { LockableInput, type LockedInk, useLockedInk } from './LockableInput'

const OPEN = cssColor(tsBallpark.inputTextColor)
const SHUT = cssColor(tsBallpark.secondaryTextColor)

/** Two inputs that lock together, and the ink each draw gave them. */
let inks: LockedInk[] = []
function Pair({ locked }: { locked: boolean }): React.ReactElement {
  const ink = useLockedInk(locked, useTheme())
  inks.push(ink)
  return (
    <>
      <LockableInput value="Start" locked={locked} ink={ink} />
      <LockableInput value="End" locked={locked} ink={ink} />
    </>
  )
}

const inputs = (): HTMLInputElement[] => [...document.querySelectorAll('input')]
/** The border style each input names itself; empty where it names none. */
const borders = (): string[] => inputs().map(node => node.style.borderTopStyle)
const colors = (): string[] => inputs().map(inkOf)

describe('an input that locks and unlocks', function () {
  let clock: FrameClock
  beforeEach(() => {
    inks = []
    // No frame is drawn but by hand, so what is read after a mount is what
    // its first render drew.
    clock = installFrameClock(performance.now())
  })
  afterEach(async () => {
    clock.restore()
    await unmount()
    await act(async () => {
      changeTheme(tsBallpark)
    })
  })

  for (const [locked, border, color] of [
    [true, 'dashed', SHUT],
    [false, 'solid', OPEN]
  ] as const)
    it(`is first drawn ${border}, in its own colour, when ${locked ? 'locked' : 'editable'}`, async function () {
      await mount(<Pair locked={locked} />)
      expect(borders()).deep.equals([border, border])
      expect(colors()).deep.equals([color, color])
      const seen = await eachFrame(clock, 20, colors)
      for (const each of seen) expect(each).deep.equals([color, color])
    })

  it('names a solid border again once unlocked, on the same inputs, which ease as one', async function () {
    await mount(<Pair locked={false} />)
    const nodes = inputs()
    for (const [locked, border, from, to] of [
      [true, 'dashed', OPEN, SHUT],
      [false, 'solid', SHUT, OPEN]
    ] as const) {
      await redraw(<Pair locked={locked} />)
      expect(borders()).deep.equals([border, border])
      expect(colors()).deep.equals([from, from])
      const seen = await eachFrame(clock, 20, colors)
      expectEased(
        seen.map(([first]) => first),
        from,
        to
      )
      for (const [first, second] of seen) expect(second).equals(first)
    }
    expect(inputs()).deep.equals(nodes)
    expect(new Set(inks).size, 'one ink for every draw').equals(1)
  })

  it('takes a new theme’s colours', async function () {
    await mount(<Pair locked />)
    await act(async () => {
      changeTheme(tsDark)
    })
    await eachFrame(clock, 20, colors)
    const dark = cssColor(tsDark.secondaryTextColor)
    expect(dark).not.equals(SHUT)
    expect(colors()).deep.equals([dark, dark])
  })
})
