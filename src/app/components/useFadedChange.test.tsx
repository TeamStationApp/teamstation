import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'
import Animated from 'react-native-reanimated'

import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { useFadedChange } from './useFadedChange'

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('useFadedChange', function () {
  let root: Root | undefined
  let host: HTMLElement
  /** Whether the last render was given a style. */
  let styled = false
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    await restoreMotion()
  })

  function Probe(props: {
    value: string
    of?: string
    is?: string
  }): React.ReactElement {
    const { value, of, is = value } = props
    const drawn = useFadedChange(value, is, of)
    styled = drawn.style != null
    return (
      <Animated.View testID="held" style={drawn.style}>
        <Text>{`${drawn.key}: ${drawn.value}`}</Text>
      </Animated.View>
    )
  }
  async function draw(value: string, of?: string, is?: string): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(<Probe value={value} of={of} is={is} />)
    })
  }
  const held = (): HTMLElement => host.querySelector('[data-testid="held"]')!
  const drawn = (): string => held().textContent ?? ''
  const opacity = (): number =>
    held().style.opacity === '' ? 1 : Number(held().style.opacity)
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await delay(ms)
    })
  }

  it('with motion on, answers a new value at once and gives no style', async function () {
    await preferMotion(false)
    await draw('simple', 'stats')
    expect(styled).equals(false)
    await draw('advanced', 'stats')
    expect(drawn()).equals('advanced: advanced')
    expect(styled).equals(false)
    expect(opacity()).equals(1)
  })

  it('with Reduce Motion on, answers the old value until it has faded out, then the new one as the same view fades in', async function () {
    await preferMotion(true)
    await draw('simple')
    const view = held()
    expect(opacity()).equals(1)
    await draw('advanced')
    expect(drawn()).equals('simple: simple')
    await wait(60)
    expect(drawn()).equals('simple: simple')
    expect(opacity()).lessThan(1)
    await wait(190)
    expect(drawn()).equals('advanced: advanced')
    await wait(300)
    expect(opacity()).equals(1)
    expect(held()).equals(view)
  })

  it('answers a new value under the same key at once', async function () {
    await preferMotion(true)
    await draw('.300', undefined, 'simple')
    await draw('.310', undefined, 'simple')
    expect(drawn()).equals('simple: .310')
    expect(opacity()).equals(1)
    await wait(60)
    expect(opacity()).equals(1)
  })

  it('goes back to what it drew when the key comes back before it has gone', async function () {
    await preferMotion(true)
    await draw('simple')
    await draw('advanced')
    await wait(50)
    await draw('simple')
    expect(drawn()).equals('simple: simple')
    await wait(400)
    expect(drawn()).equals('simple: simple')
    expect(opacity()).equals(1)
  })

  it('draws the last of two changes made on the way out', async function () {
    await preferMotion(true)
    await draw('one')
    await draw('two')
    await wait(40)
    await draw('three')
    expect(drawn()).equals('one: one')
    await wait(250)
    expect(drawn()).equals('three: three')
    await wait(300)
    expect(opacity()).equals(1)
  })

  it('fades out again, from the opacity it has, for a change made on the way in', async function () {
    await preferMotion(true)
    await draw('one')
    await draw('two')
    await wait(200)
    await wait(90)
    expect(drawn()).equals('two: two')
    expect(opacity()).greaterThan(0).and.lessThan(1)
    await draw('three')
    expect(drawn()).equals('two: two')
    await wait(250)
    expect(drawn()).equals('three: three')
    await wait(300)
    expect(opacity()).equals(1)
  })

  it('answers a change that comes with something else on show at once, wholly seen, even on its way out', async function () {
    await preferMotion(true)
    await draw('batting', 'stats')
    await draw('games', 'schedule')
    expect(drawn()).equals('games: games')
    await wait(30)
    expect(opacity()).equals(1)
    // On its way out, the other tab is chosen.
    await draw('fewer games', 'schedule')
    await wait(60)
    expect(opacity()).lessThan(1)
    await draw('batting', 'stats')
    expect(drawn()).equals('batting: batting')
    await wait(50)
    expect(opacity()).equals(1)
    // The next change of what is there fades again.
    await draw('pitching', 'stats')
    expect(drawn()).equals('batting: batting')
  })

  it('keeps its style until it is whole again when motion is turned back on as it fades', async function () {
    await preferMotion(true)
    await draw('one')
    await draw('two')
    await wait(60)
    await preferMotion(false)
    await wait(300)
    await wait(350)
    expect(opacity()).equals(1)
    expect(drawn()).equals('two: two')
  })
})
