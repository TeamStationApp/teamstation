/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text, View } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import { HeldBox, useHeldTurn } from './HeldBox'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
const proto = window.HTMLElement.prototype
const kept = (['offsetParent', 'offsetHeight'] as const).map(
  key => [key, Object.getOwnPropertyDescriptor(proto, key)!] as const
)
let root: Root | undefined
let host: HTMLDivElement
/** The height the card's rows take, which its text says as they are drawn. */
let natural = 100
const rows = (view: HTMLElement): number => Number(view.textContent)
/** Whether its screen is laid out. */
let laid = true
let told: ((reduced: boolean) => void) | undefined
/** How often it was held, and whether it is out of sight. */
let held = 0
/** How much shorter it last said it gets. */
let by = 0
/** The presses that reached what the card holds. */
let presses = 0
let unseen = false

beforeEach(() => {
  natural = 100
  laid = true
  held = 0
  presses = 0
  unseen = false
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => (laid ? document.body : null)
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      const own = parseFloat(this.style.height)
      return Number.isNaN(own) ? rows(this) : own
    }
  })
  // Asked on the phones, of the view inside, which nothing holds.
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      return new window.DOMRect(0, 0, 9, rows(this))
    }
  })
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
  Object.defineProperty(Platform, 'OS', os)
  for (const [key, own] of kept) Object.defineProperty(proto, key, own)
  Reflect.deleteProperty(proto, 'getBoundingClientRect')
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
})

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

function Page({ told = true }: { told?: boolean }): React.ReactElement {
  const { fade, hold } = useHeldTurn(() => unseen)
  const faded = useAnimatedStyle(() => ({ opacity: fade.value }))
  const onHold = (shorter: number): boolean => {
    by = shorter
    const holds = hold()
    if (holds) held++
    return holds
  }
  return (
    <>
      <HeldBox testID="card" onHold={told ? onHold : undefined}>
        <View
          testID="row"
          onStartShouldSetResponder={() => true}
          onResponderGrant={() => {
            if (Platform.OS !== 'web') presses++
          }}
          {...{
            onClick: () => {
              if (Platform.OS === 'web') presses++
            }
          }}
        >
          <Text>{natural}</Text>
        </View>
      </HeldBox>
      <Animated.View testID="below" style={faded} />
    </>
  )
}

/** Draws the page with a card whose rows take `height`. */
async function draw(height: number, told = true): Promise<void> {
  natural = height
  await act(async () => {
    root!.render(<Page told={told} />)
  })
}

async function start(on: 'web' | 'ios', reduced = true): Promise<void> {
  Object.defineProperty(Platform, 'OS', { ...os, value: on })
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = ((
    _name: string,
    listener: (now: boolean) => void
  ) => {
    told = listener
    return { remove: () => undefined }
  }) as unknown as typeof subscribe
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await draw(natural)
  await wait(60)
}

const find = (testID: string): HTMLElement =>
  host.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!
/** The height that what is below the card stands at: its own, or in px. */
const stands = (): string => {
  const card = find('card')
  return (Platform.OS === 'web' ? card : card.parentElement!).style.height
}
/** Begins a press on what the card holds, then ends it. */
const down = (): void => {
  for (const type of ['pointerdown', 'mousedown'])
    find('row').dispatchEvent(
      new window.MouseEvent(type, { bubbles: true, buttons: 1 })
    )
}
const up = (): void => {
  for (const type of ['mouseup', 'click'])
    find('row').dispatchEvent(
      new window.MouseEvent(type, { bubbles: true, detail: 1 })
    )
}
/** Whether what the card holds takes a press. */
function takesTap(): boolean {
  const before = presses
  down()
  up()
  return presses === before + 1
}
const seen = (): number => Number(find('below').style.opacity)

/** At rest: as tall as its rows, taking taps, with all below it on show. */
function atRest(height: number): void {
  expect(stands()).oneOf(Platform.OS === 'web' ? ['', 'auto'] : [`${height}px`])
  expect(seen()).equals(1)
  expect(takesTap()).equals(true)
}

/** Tells the card, on a phone, of a height it was laid out at. */
async function layOut(height: number): Promise<void> {
  const card = find('card') as HTMLElement & {
    __reactLayoutHandler?: (event: unknown) => void
  }
  await act(async () => {
    card.__reactLayoutHandler?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 9, height } }
    })
  })
  await wait(10)
}

describe('HeldBox', function () {
  for (const on of ['web', 'ios'] as const)
    describe(on === 'web' ? 'on the web' : 'on a phone', function () {
      it('keeps the height it had until all below it has faded out', async function () {
        await start(on)
        expect(held).equals(0)
        const drawn: Array<{ height: string; opacity: number }> = []
        const watch = new MutationObserver(() => {
          drawn.push({ height: stands(), opacity: seen() })
        })
        watch.observe(host, { attributeFilter: ['style'], subtree: true })
        await draw(60)
        expect(stands()).equals('100px')
        expect(held).equals(1)
        expect(by).equals(40)
        await wait(400)
        watch.disconnect()
        const moved = drawn.findIndex(({ height }) => height !== '100px')
        expect(
          drawn
            .slice(0, moved)
            .some(({ opacity }) => opacity > 0 && opacity < 1)
        ).equals(true)
        expect(drawn[moved].opacity).lessThan(0.5)
        atRest(60)
      })

      it('ends at its rows’ height when they change again while it is held', async function () {
        await start(on)
        await draw(60)
        await wait(30)
        await draw(40)
        expect(stands()).equals('100px')
        expect(held).equals(2)
        await wait(400)
        atRest(40)
        // And is held for a height it was held for before.
        await draw(100)
        await wait(400)
        atRest(100)
        await draw(40)
        expect(stands()).equals('100px')
        await wait(400)
        atRest(40)
      })

      it('ends at its rows’ height when they take their old one again while it is held', async function () {
        await start(on)
        await draw(60)
        await wait(30)
        await draw(100)
        await wait(400)
        atRest(100)
      })

      it('is let go once for one change, however often it is drawn', async function () {
        await start(on)
        await draw(60)
        await wait(30)
        await draw(60)
        expect(stands()).equals('100px')
        expect(held).equals(1)
        await wait(400)
        atRest(60)
      })

      it('takes no tap while it is held, and every other', async function () {
        await start(on)
        expect(takesTap()).equals(true)
        await draw(60)
        expect(takesTap()).equals(false)
        // Begun while it was held, and ended after.
        down()
        await wait(400)
        up()
        expect(presses).equals(1)
        // From a keyboard, after a press that came to nothing.
        if (on === 'web') {
          find('row').click()
          expect(presses).equals(2)
        }
        atRest(60)
      })

      it('is let go while its screen is hidden', async function () {
        await start(on)
        await draw(60)
        laid = false
        await draw(60)
        await wait(400)
        laid = true
        await draw(60)
        atRest(60)
        expect(held).equals(1)
      })

      it('is let go when Reduce Motion is turned off while it is held', async function () {
        await start(on)
        await draw(60)
        await act(async () => {
          told?.(false)
        })
        await wait(400)
        expect(stands()).oneOf(['', 'auto'])
        expect(seen()).equals(1)
        expect(takesTap()).equals(true)
        await draw(100)
        expect(stands()).oneOf(['', 'auto'])
        expect(held).equals(1)
      })

      it('takes its rows’ height at once out of sight', async function () {
        await start(on)
        unseen = true
        await draw(60)
        await wait(20)
        expect(held).equals(0)
        atRest(60)
      })

      it('moving, follows its rows', async function () {
        await start(on, false)
        await draw(60)
        expect(stands()).oneOf(['', 'auto'])
        expect(held).equals(0)
      })

      it('goes while it is held', async function () {
        await start(on)
        await draw(60)
        await act(async () => {
          root!.render(null)
        })
        await wait(200)
        expect(host.childElementCount).equals(0)
      })
    })

  it('on the web grows at once, and is held only for one who is told', async function () {
    await start('web')
    await draw(140)
    atRest(140)
    expect(held).equals(0)
    await draw(60, false)
    atRest(60)
  })

  it('on a phone is held as it grows too, and takes at once a height that no render gave it', async function () {
    await start('ios')
    await draw(140)
    expect(stands()).equals('100px')
    expect(by).equals(-40)
    await wait(400)
    atRest(140)
    find('row').textContent = '180'
    await layOut(180)
    atRest(180)
    // Its screen is hidden.
    await layOut(0)
    atRest(180)
    expect(held).equals(1)
  })

  it('on a phone stays held when the layout of the render before is reported late', async function () {
    await start('ios')
    await draw(140)
    await wait(20)
    await draw(180)
    // The phone tells of each in turn, both after the second was drawn.
    for (const height of [140, 180]) {
      await layOut(height)
      expect(stands(), `told of ${height}`).equals('100px')
    }
    await wait(400)
    atRest(180)
    expect(held).equals(2)
  })
})
