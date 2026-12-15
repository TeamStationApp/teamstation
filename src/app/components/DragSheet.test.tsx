/* eslint-disable @typescript-eslint/unbound-method -- Preserve and restore API functions in the test harness. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { AccessibilityInfo, Pressable, Text } from 'react-native'

import {
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { DragSheet } from './DragSheet'

const query = AccessibilityInfo.isReduceMotionEnabled
let close: (() => Promise<void>) | undefined
beforeEach(() => {
  // A suite about motion: the test page otherwise prefers reduced motion.
  AccessibilityInfo.isReduceMotionEnabled = async () => false
})
afterEach(async () => {
  await close?.()
  close = undefined
  AccessibilityInfo.isReduceMotionEnabled = query
})

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const sheet = (): HTMLElement & {
  __reactLayoutHandler: (event: unknown) => void
} => document.querySelector('[data-testid="drag-sheet"]')!
/** Where the sheet stands below its resting place, in points. */
const offset = (): number =>
  Number(/translateY\((-?[\d.e-]+)px\)/.exec(sheet().style.transform)![1])

/** A sheet 300 points tall, laid out, with one choice that dismisses it. */
async function mount(): Promise<{ dismissed: () => number }> {
  let dismissed = 0
  close = await mountAssessment(
    <DragSheet
      title="Ratings"
      closeLabel="Close ratings"
      testID="drag-sheet"
      onDismissed={() => {
        dismissed++
      }}
    >
      {dismiss => (
        <Pressable accessibilityRole="button" onPress={dismiss}>
          <Text>Hitting</Text>
        </Pressable>
      )}
    </DragSheet>
  )
  // The sheet hears the motion setting first, as it does on a phone.
  await wait(20)
  await act(async () => {
    sheet().__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 500, width: 390, height: 300 } }
    })
  })
  return { dismissed: () => dismissed }
}
/**
 * The config of the gesture around the element with `testID`, read from the
 * tree React has committed: a host node's own fiber can be a stale copy.
 */
function gestureAbove(testID: string): Record<string, unknown> {
  interface Fiber {
    child: Fiber | null
    sibling: Fiber | null
    memoizedProps: Record<string, unknown> | null
  }
  const host = [...document.body.children].find(node =>
    Object.keys(node).some(key => key.startsWith('__reactContainer'))
  )!
  const key = Object.keys(host).find(k => k.startsWith('__reactContainer'))!
  const root = (
    host as unknown as Record<string, { stateNode: { current: Fiber } }>
  )[key].stateNode.current
  const visit = (
    fiber: Fiber | null,
    around: unknown
  ): { config: Record<string, unknown> } | undefined => {
    for (let f = fiber; f != null; f = f.sibling) {
      const gesture = f.memoizedProps?.gesture ?? around
      if (f.memoizedProps?.testID === testID)
        return gesture as { config: Record<string, unknown> }
      const found = visit(f.child, gesture)
      if (found != null) return found
    }
    return undefined
  }
  return visit(root, undefined)!.config
}
type Handler = (event: Record<string, unknown>) => void
/** A drag of the handle, as gesture handler reports it. */
async function drag(
  translationY: number,
  release: { velocityY?: number; canceled?: boolean } = {}
): Promise<void> {
  const handle = document.querySelector('[data-testid="drag-sheet-handle"]')!
  const config = nativeProp<{ config: Record<string, Handler> }>(
    handle,
    'gesture'
  ).config
  await act(async () => {
    config.onBegin({})
    config.onUpdate({ translationY })
  })
  await wait(20)
  await act(async () => {
    config.onDeactivate({
      translationY,
      velocityY: 0,
      canceled: false,
      ...release
    })
  })
}
async function settled(): Promise<number[]> {
  const seen: number[] = []
  for (let i = 0; i < 40; i++) {
    await wait(16)
    seen.push(offset())
  }
  return seen
}

describe('draggable bottom sheet', () => {
  it('slides up from below and eases to rest without passing it', async () => {
    await mount()
    const seen = await settled()
    expect(
      seen.some(y => y > 1 && y < 299),
      String(seen)
    ).eq(true)
    for (let i = 1; i < seen.length; i++) expect(seen[i]).at.most(seen[i - 1])
    expect(seen.every(y => y >= 0)).eq(true)
    expect(seen.at(-1)).eq(0)
    expect(document.body.textContent).contains('Ratings')
  })
  it('springs back from a short drag, never above where it rests', async () => {
    const { dismissed } = await mount()
    await settled()
    await drag(60, { velocityY: -1500 })
    const seen = await settled()
    expect(seen.every(y => y >= 0)).eq(true)
    expect(seen.at(-1)).eq(0)
    expect(dismissed()).eq(0)
  })
  it('follows the finger down and leaves once dragged past a third, then reports it', async () => {
    const { dismissed } = await mount()
    await settled()
    await drag(120)
    expect(offset()).within(120, 300)
    expect(dismissed()).eq(0)
    await settled()
    expect(offset()).eq(300)
    expect(dismissed()).eq(1)
  })
  it('leaves on a downward fling, however short the drag', async () => {
    const { dismissed } = await mount()
    await settled()
    await drag(20, { velocityY: 1500 })
    await settled()
    expect(dismissed()).eq(1)
  })
  it('settles back when the system cancels the drag', async () => {
    const { dismissed } = await mount()
    await settled()
    await drag(200, { canceled: true })
    await settled()
    expect(offset()).eq(0)
    expect(dismissed()).eq(0)
  })
  it('leaves after a choice, the backdrop or Back, once only', async () => {
    let state = await mount()
    await settled()
    await click('Hitting')
    expect(state.dismissed()).eq(0)
    await click('Hitting')
    await drag(200)
    await settled()
    expect(state.dismissed()).eq(1)
    await close!()
    state = await mount()
    await click('Close ratings')
    await settled()
    expect(state.dismissed()).eq(1)
    await close!()
    state = await mount()
    await act(async () => {
      nativeProp<() => void>(sheet(), 'onRequestClose')()
    })
    await settled()
    expect(state.dismissed()).eq(1)
  })
  it("drags on the UI thread and keeps the handle's gesture across renders", async () => {
    const { dismissed } = await mount()
    await settled()
    const handle = gestureAbove('drag-sheet-handle')
    expect(handle.runOnJS).not.eq(true)
    expect(gestureAbove('drag-sheet-body').runOnJS).not.eq(true)
    // The body's room changes, which renders the sheet again.
    const body = document.querySelector<
      HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    >('[data-testid="drag-sheet-body"]')!
    await act(async () => {
      body.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 120 } }
      })
    })
    expect(gestureAbove('drag-sheet-handle')).eq(handle)
    // A drag that began and is let go only once the sheet has started to
    // leave moves nothing more.
    const config = handle as Record<string, Handler>
    await act(async () => {
      config.onBegin({})
      config.onUpdate({ translationY: 30 })
    })
    await click('Hitting')
    const leaving = offset()
    await act(async () => {
      config.onUpdate({ translationY: 10 })
      config.onDeactivate({ translationY: 10, velocityY: 0, canceled: false })
    })
    expect(offset()).at.least(leaving)
    await settled()
    expect(dismissed()).eq(1)
  })
  it('lets a list that scrolls keep its drags, and leaves at once under reduced motion', async () => {
    AccessibilityInfo.isReduceMotionEnabled = async () => true
    const { dismissed } = await mount()
    expect(offset()).eq(0)
    const body = document.querySelector<
      HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    >('[data-testid="drag-sheet-body"]')!
    const enabled = (): unknown => gestureAbove('drag-sheet-body').enabled
    expect(enabled()).eq(true)
    const content = body.firstElementChild as HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    await act(async () => {
      body.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 200 } }
      })
      content.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 900 } }
      })
    })
    expect(enabled()).eq(false)
    await click('Hitting')
    expect(dismissed()).eq(1)
  })
})
