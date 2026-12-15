import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { type LayoutChangeEvent, Text } from 'react-native'
import Animated from 'react-native-reanimated'

import { mountAssessment } from '../../test/assessmentUiHarness'
import {
  RosterDragGroup,
  type RosterPageScroll,
  useRosterPageScroll
} from './RosterDragContext'

let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})

const pause = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** A page of the hook's, holding a drag group, that hands the page out. */
function Page({
  onPage
}: {
  onPage: (page: RosterPageScroll) => void
}): React.ReactElement {
  const page = useRosterPageScroll('test-page')
  onPage(page)
  return (
    <Animated.ScrollView {...page.scrollProps} testID="test-page">
      <RosterDragGroup pageScroll={page}>
        <Text>Rows</Text>
      </RosterDragGroup>
      <Text style={{ height: 2000 }}>Below</Text>
    </Animated.ScrollView>
  )
}

describe('a drag list’s page scroll', function () {
  async function mount(): Promise<{
    page: () => RosterPageScroll
    node: HTMLElement
  }> {
    let latest: RosterPageScroll | undefined
    close = await mountAssessment(
      <Page
        onPage={page => {
          latest = page
        }}
      />
    )
    const node = document.querySelector<HTMLElement>(
      '[data-testid="test-page"]'
    )!
    // JSDOM lays nothing out: the page is 500 px tall, its content 2000.
    Object.defineProperty(node, 'scrollHeight', { value: 2000 })
    Object.defineProperty(node, 'clientHeight', { value: 500 })
    const layout = {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 500 } }
    }
    await act(async () => {
      latest!.scrollProps.onLayout(layout as unknown as LayoutChangeEvent)
      latest!.scrollProps.onContentSizeChange(390, 2000)
    })
    return { page: () => latest!, node }
  }

  it('measures the page, and steps it within its content', async function () {
    const { page, node } = await mount()
    expect(await page().scroll.measure()).deep.equals({
      x: 0,
      y: 0,
      width: 0,
      height: 0
    })
    expect(page().scroll.edge).equals('past')
    page().scroll.scroll(120)
    expect(page().scroll.offset?.()).equals(120)
    expect(node.scrollTop).equals(120)
    page().scroll.scroll(-500)
    expect(page().scroll.offset?.()).equals(0)
    page().scroll.scroll(5000)
    // The content's end: 2000 less the 500 in view.
    expect(page().scroll.offset?.()).equals(1500)
  })

  it('reads where the page stands, though no scroll was heard', async function () {
    const { page, node } = await mount()
    node.scrollTop = 300
    expect(page().scroll.offset?.()).equals(300)
    await act(async () => {
      page().setHeld(true)
    })
    expect(page().scroll.offset?.()).equals(300)
    await act(async () => {
      page().setHeld(false)
    })
  })

  it('glides at the speed it is given only while a row is held, and stops on letting go', async function () {
    const { page, node } = await mount()
    expect(page().scrollProps.scrollEnabled).equals(true)
    page().scroll.setVelocity?.(150)
    await pause(200)
    // Not held: no frame moves it.
    expect(page().scroll.offset?.()).equals(0)
    await act(async () => {
      page().setHeld(true)
    })
    expect(page().scrollProps.scrollEnabled).equals(false)
    page().scroll.setVelocity?.(150)
    await pause(400)
    const glided = page().scroll.offset?.() ?? 0
    expect(glided).greaterThan(10)
    expect(glided).lessThan(150)
    expect(Math.abs(node.scrollTop - glided)).lessThan(1)
    // Upward, back to the top and no further.
    page().scroll.setVelocity?.(-150)
    await pause(600)
    expect(page().scroll.offset?.()).equals(0)
    page().scroll.setVelocity?.(150)
    await act(async () => {
      page().setHeld(false)
    })
    const left = page().scroll.offset?.() ?? 0
    await pause(200)
    expect(page().scroll.offset?.()).equals(left)
    expect(page().scrollProps.scrollEnabled).equals(true)
  })
})
