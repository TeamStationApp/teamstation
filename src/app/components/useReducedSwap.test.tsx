import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { AccessibilityInfo } from 'react-native'
import Animated from 'react-native-reanimated'

import { mount, press, settle, unmount } from '../../test/gameFormDom'
import { Button } from './Button'
import { useReducedSwap } from './useReducedSwap'

// eslint-disable-next-line @typescript-eslint/unbound-method -- Put back after each test.
const query = AccessibilityInfo.isReduceMotionEnabled

/** What the view drew, with its opacity as it did. */
let seen: Array<{ drawn: boolean; opacity: number }>

function Sorted(): React.ReactElement {
  const [sorting, setSorting] = React.useState(false)
  const { drawn, fade } = useReducedSwap(sorting, String(sorting))
  React.useLayoutEffect(() => {
    const view = document.querySelector<HTMLElement>('[data-testid="list"]')!
    seen.push({ drawn, opacity: Number(view.style.opacity) })
  }, [drawn])
  return (
    <>
      <Animated.View testID="list" style={fade} />
      <Button
        label="Sort"
        onPress={() => {
          setSorting(on => !on)
        }}
      />
    </>
  )
}

const opacity = (): number =>
  Number(
    document.querySelector<HTMLElement>('[data-testid="list"]')!.style.opacity
  )

describe('a setting that moves what a view holds', () => {
  afterEach(async () => {
    await unmount()
    AccessibilityInfo.isReduceMotionEnabled = query
  })

  it('is drawn at once while motion is on, the view never fading', async () => {
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    seen = []
    await mount(<Sorted />)
    await press('Sort')
    expect(seen).deep.equals([
      { drawn: false, opacity: 1 },
      { drawn: true, opacity: 1 }
    ])
    expect(opacity()).equals(1)
  })

  it('with Reduce Motion, is drawn only once the view has faded out, which then fades back in', async () => {
    AccessibilityInfo.isReduceMotionEnabled = async () => true
    seen = []
    await mount(<Sorted />)
    await press('Sort')
    // A scope for each half: what the first half sets is drawn as it closes.
    await settle(150)
    await settle(150)
    expect(seen.map(at => at.drawn)).deep.equals([false, true])
    expect(seen[1].opacity).lessThan(0.05)
    expect(opacity()).equals(1)
  })

  it('with Reduce Motion, put back before it was drawn, comes back as it was', async () => {
    AccessibilityInfo.isReduceMotionEnabled = async () => true
    seen = []
    await mount(<Sorted />)
    await press('Sort')
    await press('Sort')
    await settle(300)
    expect(seen.at(-1)!.drawn).equals(false)
    expect(opacity()).equals(1)
  })
})
