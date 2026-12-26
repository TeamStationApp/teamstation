import { expect } from 'chai'
import { act } from 'react'

/** Lets `ms` pass, and what they bring be drawn. */
export async function pass(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** Waits for what `label` names to have left the page, its way out included. */
export async function untilGone(label: string): Promise<void> {
  const there = (): Element | null =>
    document.querySelector(`[aria-label="${label}"]`)
  for (let turn = 0; turn < 200 && there() != null; turn++) await pass(20)
  expect(there(), `${label} gone`).equals(null)
}

/**
 * Lays every element out `height` tall, as a browser does and jsdom does not:
 * what grows in then has a height to grow to. The function returned puts
 * jsdom's own back.
 */
export function layOutAll(height = 40): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const tall = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get: () => height
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', tall)
  }
}

/**
 * Ends the fade a node is drawn leaving with, as a browser does and jsdom
 * does not: Reanimated draws a copy of what left until its fade has ended.
 */
export function endFades(leaving: Element | null): void {
  // jsdom knows no `onanimationend`, so an event sent there is not heard.
  for (let node = leaving; node != null;) {
    const over: Element | null = node.parentElement
    const { onanimationend } = node as HTMLElement
    onanimationend?.call(
      node as HTMLElement,
      new window.Event('animationend') as AnimationEvent
    )
    node = over
  }
}

/** The `Reveal` around a node that carries this gap on that side. */
export function revealOf(
  node: Element,
  side: 'marginTop' | 'marginBottom',
  gap: number
): HTMLElement {
  let over = node.parentElement
  while (over != null && over.style[side] !== `-${gap}px`)
    over = over.parentElement
  expect(over, `a Reveal carrying ${gap}`).not.equals(null)
  return over!
}

/**
 * Expects what `show` brings and `hide` takes away to grow in and shrink out
 * with its column's gap or, `reduced`, only to fade. On its way out it takes
 * no taps. Everything must be laid out (`layOutAll`).
 */
export async function expectEases({
  find,
  side,
  gap,
  reduced,
  show,
  hide
}: {
  find: () => Element | null
  side: 'marginTop' | 'marginBottom'
  gap: number
  reduced: boolean
  show: () => Promise<void>
  hide: () => Promise<void>
}): Promise<void> {
  expect(find(), 'not there yet').equals(null)
  await show()
  const coming = revealOf(find()!, side, gap)
  if (reduced) expect(coming.style.height).equals('')
  else expect(parseFloat(coming.style.height)).lessThan(40)
  await pass(350)
  if (!reduced) expect(coming.style.height).equals('auto')
  await hide()
  const going = find()
  if (!reduced) {
    expect(going, 'on its way out').not.equals(null)
    const box = revealOf(going!, side, gap)
    expect(box.getAttribute('aria-hidden')).equals('true')
    expect(window.getComputedStyle(box).pointerEvents).equals('none')
  }
  await pass(350)
  // One inside another fades as a copy of its own: the inner ends first.
  if (reduced) for (let nested = 0; nested < 3; nested++) endFades(find())
  expect(find(), 'gone').equals(null)
}

/**
 * Expects `change` to take a look (a colour, an opacity) to another by way of
 * one between them, never in one frame. On a steady clock.
 */
export async function expectCrosses(
  look: () => string,
  change: () => Promise<void>
): Promise<void> {
  const from = look()
  await change()
  await pass(48)
  const midway = look()
  await pass(300)
  const to = look()
  expect(to, 'changed').not.equals(from)
  expect(midway, 'part-way').not.equals(from)
  expect(midway, 'part-way').not.equals(to)
}
