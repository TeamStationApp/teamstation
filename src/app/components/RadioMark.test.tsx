import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import Animated from 'react-native-reanimated'

import { propsAbove } from '../../test/fiberProps'
import { statesSeen } from '../../test/statesSeen'
import { byTestId, render, rerender, unmount } from '../../test/tessTestKit'
import { RadioMark } from './RadioMark'

const ring = (): HTMLElement => byTestId('mark')!
/** The dot's opacity as drawn, and `none` without one. */
const dot = (): string =>
  (ring().firstElementChild as HTMLElement | null)?.style.opacity ?? 'none'
const animated = (): boolean => propsAbove(ring(), Animated.View).length > 0
const until = async (met: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 150 && !met(); tries++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
}
const mark = (on: boolean): React.ReactElement => (
  <RadioMark on={on} testID="mark" />
)

describe('a choice’s mark', function () {
  afterEach(unmount)

  it('is a plain ring that animates nothing until it is first chosen, then fades in and out', async function () {
    await render(mark(false))
    expect([dot(), animated()]).deep.equals(['none', false])
    // Drawn again, as each letter of a search draws every row.
    await rerender(mark(false))
    expect(animated()).equals(false)
    const seen = statesSeen(document.body, dot)
    await rerender(mark(true))
    await until(() => dot() === '1')
    expect([dot(), animated()]).deep.equals(['1', true])
    // From nothing, through what is between.
    expect(Number(seen[0])).lessThan(1)
    expect(seen.length).greaterThan(1)
    seen.length = 0
    await rerender(mark(false))
    await until(() => dot() === 'none')
    expect(dot()).equals('none')
    expect(seen.length).greaterThan(1)
  })

  it('stands as it is first drawn when it is the chosen one', async function () {
    await render(mark(true))
    expect(dot()).equals('1')
  })
})
