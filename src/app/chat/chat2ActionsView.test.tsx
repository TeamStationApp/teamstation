import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Animated as NativeAnimated,
  BackHandler,
  Keyboard,
  type KeyboardEvent as NativeKeyboardEvent,
  Platform,
  ScrollView
} from 'react-native'

import type { AttachmentRef } from '../../common/chatContent'
import { userIdOfGumbo } from '../../common/userId'
import { FRAME_MS, installFrameClock, runFrames } from '../../test/frameClock'
import { onSteadyClock } from '../../test/steadyClock'
import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { lstrings } from '../locales/strings'
import {
  getTheme,
  ScopedThemeProvider,
  type Theme,
  ThemeProvider
} from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { ChatActionOverlay } from './ChatActionOverlay'
import type { ChatBounds } from './chatInteractionModel'
import type { MessageSource } from './chatMessageSource'
import { ChatOverlayHost } from './ChatOverlayHost'
import { watchReducedTransparency } from './chatTransparency'
import { watchReducedTransparency as watchNativeTransparency } from './chatTransparency.native'
import { chat, member, message, PHONE_ROOM } from './chatViews.test.helpers'
import {
  MessageActionOverlay,
  type MessageActionOverlayProps
} from './MessageActionOverlay'
import {
  besideBubble,
  MessageBubble,
  type MessageBubbleProps
} from './MessageBubble'
import { MessageMenu, type MessageMenuProps } from './MessageMenu'

let root: Root | undefined
let host: HTMLElement | undefined
const stops: Array<() => void> = []
const replaced = [
  [AccessibilityInfo, 'isReduceMotionEnabled'],
  [AccessibilityInfo, 'isReduceTransparencyEnabled'],
  [AccessibilityInfo, 'addEventListener'],
  [BackHandler, 'addEventListener'],
  [Keyboard, 'addListener'],
  [Keyboard, 'metrics'],
  [Keyboard, 'dismiss'],
  [Platform, 'OS'],
  [window, 'visualViewport'],
  [window, 'matchMedia'],
  [window, 'Image'],
  [globalThis, 'matchMedia'],
  [document.documentElement, 'clientWidth'],
  [document.documentElement, 'clientHeight']
] as const
const originals = replaced.map(([target, key]) => ({
  target,
  key,
  descriptor: Object.getOwnPropertyDescriptor(target, key)
}))
/** The React Native props of the View that rendered a DOM node. */
const hostViewProps = (node: HTMLElement): Record<string, unknown> => {
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, FiberNode>)[key]
  while (!('importantForAccessibility' in (fiber.memoizedProps ?? {})))
    fiber = fiber.return!
  return fiber.memoizedProps
}
interface FiberNode {
  elementType?: unknown
  key?: string | null
  memoizedProps: Record<string, unknown>
  return?: FiberNode
  child?: FiberNode | null
  sibling?: FiberNode | null
  stateNode?: unknown
}
/** The props a React Native ScrollView above a DOM node was rendered with. */
const scrollViewProps = (node: HTMLElement): Record<string, unknown> => {
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, FiberNode>)[key]
  while (fiber.elementType !== ScrollView) fiber = fiber.return!
  return fiber.memoizedProps
}
/** A spotlight part's animated layer: its fade and motion live there. */
const layerOf = (part: HTMLElement): HTMLElement =>
  part.firstElementChild as HTMLElement
/** Whether a part's layer is offset toward its source, not at rest. */
const moved = (part: HTMLElement): boolean =>
  /translate[XY]\((?!0px\))/.test(layerOf(part).style.transform)
/** The fiber that rendered a DOM node, and those above it. */
const fiberOf = (node: HTMLElement): FiberNode | undefined => {
  // A DOM node keeps the fiber it was created with, which after an update
  // may be the stale one of React's two: find the committed one from the root.
  const container = host as unknown as Record<string, FiberNode> | undefined
  const key = Object.keys(container ?? {}).find(name =>
    name.startsWith('__reactContainer')
  )
  const root = key == null ? undefined : container![key]
  const pending: Array<FiberNode | null | undefined> = [
    (root?.stateNode as { current?: FiberNode } | undefined)?.current
  ]
  while (pending.length > 0) {
    const fiber = pending.pop()
    if (fiber == null) continue
    if (fiber.stateNode === node) return fiber
    pending.push(fiber.sibling, fiber.child)
  }
  return undefined
}
/** The props of the nearest component above a DOM node that has a prop. */
const propsWith = (
  node: HTMLElement,
  name: string
): Record<string, unknown> | undefined => {
  for (let fiber: FiberNode | undefined = fiberOf(node); fiber != null;) {
    if (name in (fiber.memoizedProps ?? {})) return fiber.memoizedProps
    fiber = fiber.return
  }
  return undefined
}
/** A box's own laid-out number, as Reanimated or React last drew it. */
const px = (node: Element, key: 'height' | 'top' | 'maxHeight'): number =>
  parseFloat((node as HTMLElement).style[key])
/** A layer's opacity as drawn now. */
const opacityOf = (node: Element): number =>
  Number(getComputedStyle(node).opacity)
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
/**
 * Reads a value every 16 ms for a while, with the time since `from` (by
 * default, the call).
 */
async function sample<T>(
  read: () => T,
  ms: number,
  from = performance.now()
): Promise<Array<{ at: number; value: T }>> {
  const samples: Array<{ at: number; value: T }> = []
  while (performance.now() - from < ms) {
    await wait(16)
    samples.push({ at: performance.now() - from, value: read() })
  }
  return samples
}
/** Every sample moves from `from` toward `to`, never past it, and ends there. */
function monotonic(
  values: number[],
  from: number,
  to: number,
  label: string
): void {
  const low = Math.min(from, to) - 0.5
  const high = Math.max(from, to) + 0.5
  for (const [index, value] of values.entries()) {
    expect(value, `${label} ${index}`).within(low, high)
    if (index > 0)
      expect(
        (value - values[index - 1]) * Math.sign(to - from),
        `${label} ${index} turned back`
      ).at.least(-0.5)
  }
  expect(values.at(-1)!, `${label} ends`).closeTo(to, 0.5)
}
/** The props of the nearest element above a DOM node rendered with a key. */
const keyed = (
  node: HTMLElement,
  key: string
): Record<string, unknown> | undefined => {
  for (let fiber: FiberNode | undefined = fiberOf(node); fiber != null;) {
    if (fiber.key === key) return fiber.memoizedProps
    fiber = fiber.return
  }
  return undefined
}
/** The props of the `Reveal` a DOM node is drawn in, if any. */
const revealProps = (
  node: HTMLElement
): Record<string, unknown> | undefined => {
  for (let fiber: FiberNode | undefined = fiberOf(node); fiber != null;) {
    if (fiber.elementType === Reveal) return fiber.memoizedProps
    fiber = fiber.return
  }
  return undefined
}
/** A layer's vertical offset as drawn now. */
const translateYOf = (layer: HTMLElement): number =>
  Number(/translateY\((-?[\d.e+-]+)px\)/.exec(layer.style.transform)?.[1] ?? 0)
/**
 * Has the page lay out the children of each `Reveal` named (by its test id)
 * at the height given, as a browser does; jsdom lays out nothing. The
 * function returned puts jsdom's own back.
 */
function laidOutAsDrawn(heights: Record<string, number>): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  const sizeOf = (node: HTMLElement): number | undefined =>
    heights[node.parentElement?.dataset.testid ?? '']
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return sizeOf(this) == null && heights[this.dataset.testid ?? ''] == null
        ? null
        : document.body
    }
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return sizeOf(this) ?? 0
    }
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', height)
  }
}
let reduced = false

describe('chat message presentation', function () {
  // Its tests read fades, eases and exits part-way, and wait them out.
  onSteadyClock()

  beforeEach(function () {
    reduced = false
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false })
    })
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: 390
    })
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      value: 844
    })
    window.dispatchEvent(new window.Event('resize'))
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.isReduceTransparencyEnabled = async () => false
    AccessibilityInfo.addEventListener = () => ({ remove: () => {} })
  })
  afterEach(async function () {
    for (const stop of stops.splice(0)) stop()
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    host = undefined
    for (const { target, key, descriptor } of originals) {
      if (descriptor == null) Reflect.deleteProperty(target, key)
      else Object.defineProperty(target, key, descriptor)
    }
    window.dispatchEvent(new window.Event('resize'))
  })
  async function render(element: React.ReactElement): Promise<HTMLElement> {
    if (root == null) {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(<ThemeProvider>{element}</ThemeProvider>)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 25))
    })
    return host!
  }
  const bounds: ChatBounds = { x: 42, y: 300, width: 210, height: 90 }
  const source: MessageSource = {
    bounds,
    measure: accept => {
      accept(bounds)
      return () => {}
    }
  }
  const fileOps = {
    bytesUri: async () => 'blob:fixture',
    releaseUri: async () => {},
    saveFile: async () => {}
  }
  const bubble = (
    over: Partial<MessageBubbleProps> = {}
  ): MessageBubbleProps => ({
    message: message({ senderName: 'Trea Turner' }),
    conversation: chat(),
    members: [member(userIdOfGumbo(2), 'Trea Turner')],
    engine: { openAttachment: async () => new Uint8Array() },
    files: fileOps,
    maxWidth: 210,
    media: PHONE_ROOM,
    swipe: false,
    onLongPress: () => {},
    onReply: () => {},
    onToggleReaction: () => {},
    ...over
  })
  const menu = (over: Partial<MessageMenuProps> = {}): MessageMenuProps => ({
    message: message({ senderName: 'Trea Turner' }),
    actions: ['reply', 'react', 'copy', 'pin', 'deleteForEveryone'],
    source,
    onReply: () => {},
    onReact: () => {},
    onMoreEmoji: () => {},
    onCopy: async () => {},
    onPin: () => {},
    onDelete: () => {},
    onClose: () => {},
    ...over
  })
  function button(label: string): HTMLElement {
    const found = [
      ...host!.querySelectorAll<HTMLElement>('[role="button"],button')
    ].find(
      value =>
        value.getAttribute('aria-label') === label ||
        (value.getAttribute('aria-label') == null &&
          value.textContent?.endsWith(label) === true)
    )
    expect(found, label).not.equals(undefined)
    return found!
  }
  function keyboardEvent(screenY: number): NativeKeyboardEvent {
    const coordinates = {
      screenX: 0,
      screenY,
      width: 390,
      height: 844 - screenY
    }
    return {
      duration: 0,
      easing: 'keyboard',
      startCoordinates: coordinates,
      endCoordinates: coordinates,
      isEventFromThisApp: true
    }
  }
  function keyboardListeners(): Map<
    string,
    (event: NativeKeyboardEvent) => void
  > {
    const callbacks = new Map<string, (event: NativeKeyboardEvent) => void>()
    Object.defineProperty(Keyboard, 'addListener', {
      configurable: true,
      writable: true,
      value: (event: string, accept: (event: NativeKeyboardEvent) => void) => {
        callbacks.set(event, accept)
        return {
          remove: () => {
            callbacks.delete(event)
          }
        }
      }
    })
    return callbacks
  }
  async function press(label: string): Promise<void> {
    await act(async () => {
      button(label).click()
      await new Promise(resolve => setTimeout(resolve, 10))
    })
  }
  /** Waits out the spotlight's entrance or exit. */
  async function finish(): Promise<void> {
    await wait(240)
    await act(async () => {
      await Promise.resolve()
    })
  }
  /** Waits out the boxes' 200 ms ease to their new lengths. */
  async function settle(): Promise<void> {
    await wait(240)
  }
  const overlay = (
    over: Partial<MessageActionOverlayProps> = {}
  ): MessageActionOverlayProps => ({
    selected: <div>Selected words</div>,
    children: <button aria-label="Allowed action">Allowed action</button>,
    reactions: <button aria-label="Reaction">Reaction</button>,
    source,
    mine: false,
    label: 'Message actions',
    closing: false,
    onClose: () => {},
    onClosed: () => {},
    ...over
  })

  describe('chat incoming avatar lane and safe selected clone', function () {
    it('reuses the displayed picture while the original owns its one URI and invalidates stale snapshots', async function () {
      const ImageConstructor = window.Image
      Object.defineProperty(window, 'Image', {
        configurable: true,
        value: function () {
          const image = new ImageConstructor()
          Object.defineProperty(image, 'src', {
            configurable: true,
            get: () => image.getAttribute('src') ?? '',
            set: (value: string) => {
              image.setAttribute('src', value)
              setTimeout(() => image.onload?.(new window.Event('load')), 0)
            }
          })
          return image
        }
      })
      const photo = {
        id: 'cat_photo',
        key: 'A'.repeat(43),
        digest: 'A'.repeat(43),
        size: 1,
        contentType: 'image/jpeg',
        fileName: 'photo.jpg',
        width: 640,
        height: 480
      }
      let opens = 0
      let urls = 0
      const released: string[] = []
      let captured: MessageSource | undefined
      const original = bubble({
        message: message({ attachments: [photo] }),
        engine: {
          openAttachment: async () => {
            opens += 1
            return new Uint8Array([1])
          }
        },
        files: {
          ...fileOps,
          bytesUri: async () => {
            urls += 1
            return 'blob:displayed-photo'
          },
          releaseUri: async uri => {
            released.push(uri)
          }
        },
        onLongPress: (_message, _anchor, origin) => {
          captured = origin
        }
      })
      let node = await render(
        <>
          <MessageBubble key="original" {...original} />
        </>
      )
      const target = node.querySelector('[data-testid="chat-bubble-msg_1"]')!
      Object.defineProperty(target, 'measureInWindow', {
        configurable: true,
        value: (
          accept: (x: number, y: number, w: number, h: number) => void
        ) => {
          accept(42, 300, 210, 90)
        }
      })
      await press('More message actions')
      const snapshot = captured!.pictures!()
      expect(snapshot!.get(photo.id)?.valid()).equals(true)
      node = await render(
        <>
          <MessageBubble key="original" {...original} />
          <MessageBubble
            key="selected"
            {...original}
            selected
            actions={[]}
            pictures={snapshot}
          />
        </>
      )
      expect(
        [...node.querySelectorAll('img')].filter(
          image => image.src === 'blob:displayed-photo'
        )
      ).length(2)
      expect(opens).equals(1)
      expect(urls).equals(1)
      expect(released).deep.equals([])
      expect(node.querySelector('video,audio')).equals(null)
      await render(
        <>
          <MessageBubble
            key="original"
            {...original}
            message={message({ attachments: [] })}
          />
          <MessageBubble
            key="selected"
            {...original}
            selected
            actions={[]}
            pictures={snapshot}
          />
        </>
      )
      // It stays for the next one to open it.
      expect(released).deep.equals([])
      // A second render observes the original's completed snapshot teardown.
      node = await render(
        <MessageBubble
          {...original}
          selected
          actions={[]}
          pictures={snapshot}
        />
      )
      expect(node.querySelector('img')).equals(null)
      expect(opens).equals(1)
      expect(urls).equals(1)
    })
    it('reserves the same incoming lane and places only the final run avatar beside the text bubble', async function () {
      let node = await render(
        <MessageBubble {...bubble({ showSenderAvatar: false })} />
      )
      const lane = node.querySelector<HTMLElement>(
        '[data-testid="chat-avatar-lane-msg_1"]'
      )!
      expect(getComputedStyle(lane).width).equals('28px')
      expect(lane.querySelector('[data-testid="chat-avatar"]')).equals(null)
      expect(node.textContent).contains('Trea Turner')
      node = await render(
        <MessageBubble {...bubble({ showSenderAvatar: true })} />
      )
      expect(
        node
          .querySelector('[data-testid="chat-avatar-lane-msg_1"]')!
          .querySelector('[aria-label="Trea Turner"]')
      ).not.equals(null)
      expect(
        getComputedStyle(
          node.querySelector('[data-testid="chat-bubble-msg_1"]')!
            .parentElement!
        ).alignItems
      ).equals('flex-end')
      node = await render(<MessageBubble {...bubble({ members: [] })} />)
      expect(
        node.querySelector('[data-testid="chat-avatar-lane-msg_1"]')!
          .textContent
      ).contains('FM')
      node = await render(
        <MessageBubble {...bubble({ message: message({ mine: true }) })} />
      )
      expect(node.querySelector('[data-testid^="chat-avatar-lane"]')).equals(
        null
      )
    })

    it('captures the bubble itself before opening and refuses a late result after scrolling', async function () {
      const captures: Array<MessageSource | undefined> = []
      const generation = { current: 0 }
      const node = await render(
        <MessageBubble
          {...bubble({
            gestureGeneration: generation,
            onLongPress: (_message, _anchor, origin) => captures.push(origin)
          })}
        />
      )
      const target = node.querySelector('[data-testid="chat-bubble-msg_1"]')!
      let deliver:
        | ((x: number, y: number, width: number, height: number) => void)
        | undefined
      Object.defineProperty(target, 'measureInWindow', {
        configurable: true,
        value: (accept: typeof deliver) => {
          deliver = accept
        }
      })
      await press('More message actions')
      expect(captures).deep.equals([])
      await act(async () => {
        deliver?.(42, 300, 210, 90)
      })
      expect(captures[0]?.bounds).deep.equals(bounds)
      await press('More message actions')
      generation.current += 1
      await act(async () => {
        deliver?.(42, 300, 210, 90)
      })
      expect(captures).length(1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      let reverse: ChatBounds | undefined = bounds
      captures[0]!.measure(value => {
        reverse = value
      })()
      expect(reverse).equals(undefined)
    })

    it('never opens attachments, creates media URLs or mounts playback for the sharp clone', async function () {
      let opens = 0
      let urls = 0
      const node = await render(
        <MessageBubble
          {...bubble({
            selected: true,
            actions: [],
            engine: {
              openAttachment: async () => {
                opens += 1
                return new Uint8Array()
              }
            },
            files: {
              ...fileOps,
              bytesUri: async () => {
                urls += 1
                return 'blob:fixture'
              }
            },
            message: message({
              attachments: [
                {
                  id: 'cat_photo',
                  key: 'A'.repeat(43),
                  digest: 'A'.repeat(43),
                  size: 1,
                  contentType: 'image/jpeg',
                  fileName: 'image.jpg',
                  width: 640,
                  height: 480
                },
                {
                  id: 'cat_clip',
                  key: 'A'.repeat(43),
                  digest: 'A'.repeat(43),
                  size: 1,
                  contentType: 'video/mp4',
                  fileName: 'clip.mp4',
                  width: 640,
                  height: 360
                }
              ]
            })
          })}
        />
      )
      expect(opens).equals(0)
      expect(urls).equals(0)
      expect(node.querySelector('video,audio')).equals(null)
      expect(node.querySelector('[data-testid^="chat-avatar-lane"]')).equals(
        null
      )
      expect(node.textContent).contains('image.jpg')
      expect(node.textContent).contains('clip.mp4')
    })
  })

  describe('the tiles of a message', function () {
    const media = (count: number, contentType = 'image/png'): AttachmentRef[] =>
      Array.from({ length: count }, (_, at) => ({
        id: `cat_${contentType}_${at}`,
        key: 'A'.repeat(43),
        digest: 'A'.repeat(43),
        size: 2048,
        contentType,
        fileName: `${at}.${contentType.split('/')[1]}`,
        width: 640,
        height: 480
      }))
    const sides = (node: Element): string[] =>
      [...node.querySelectorAll<HTMLElement>('[aria-label]')]
        .filter(at => /^(Open )?\d\.(png|mp4)$/.test(at.ariaLabel ?? ''))
        .map(at => (at.style.width === '' ? at.parentElement! : at).style.width)
    const rowsOf = (node: Element, name: string): number =>
      [
        ...node.querySelector(`[aria-label="${name}"]`)!.parentElement!
          .parentElement!.children
      ].length

    it('stand two to a row in a phone’s bubble, whatever else is in it', async function () {
      const node = await render(
        <MessageBubble
          {...bubble({
            maxWidth: 273,
            message: message({
              attachments: [...media(4), ...media(1, 'application/pdf')]
            })
          })}
        />
      )
      expect(sides(node)).deep.equals(['121px', '121px', '121px', '121px'])
      expect(rowsOf(node, '0.png')).equals(2)
      const column = node.querySelector('[aria-label="0.png"]')!.parentElement!
        .parentElement!.parentElement!
      expect(getComputedStyle(column).alignSelf).equals('flex-start')
      expect(column.lastElementChild?.textContent).contains('0.pdf')
    })

    it('take the whole grid at once in a message that was locked', async function () {
      const locked = message({ mine: true, status: 'locked', body: '' })
      const node = await render(
        <MessageBubble {...bubble({ message: locked })} />
      )
      expect(sides(node)).deep.equals([])
      await render(
        <MessageBubble
          {...bubble({
            message: message({ mine: true, attachments: media(4) })
          })}
        />
      )
      expect(sides(node)).deep.equals(['122px', '122px', '122px', '122px'])
    })

    it('are lifted as they stand, a failed one and one still loading too', async function () {
      const attachments = [...media(3), ...media(1, 'video/mp4')]
      const node = await render(
        <MessageBubble
          {...bubble({
            selected: true,
            maxWidth: 210,
            message: message({ attachments }),
            pictures: new Map([
              [
                attachments[0].id,
                {
                  attachment: attachments[0],
                  uri: 'blob:one',
                  valid: () => true
                }
              ],
              [
                attachments[1].id,
                { attachment: attachments[1], valid: () => true }
              ]
            ])
          })}
        />
      )
      expect(node.querySelectorAll('img')).has.length(1)
      expect(
        node.textContent?.split(lstrings.chat_attachment_failed)
      ).has.length(2)
      expect(
        [...node.querySelectorAll('[role="button"],button')].some(
          at => at.textContent === lstrings.common_retry
        )
      ).equals(false)
      expect(
        [...node.querySelectorAll<HTMLElement>('*')].filter(
          at => at.style.width === '121px' && at.style.height === '121px'
        ).length
      ).at.least(4)
    })

    it('and a file’s row are filled apart from the bubble, on either side, lifted or not', async function () {
      const attachments = [
        ...media(1, 'video/mp4'),
        ...media(1, 'application/pdf')
      ]
      const fills: Record<string, string[]> = {}
      const words: string[] = []
      for (const selected of [false, true])
        for (const mine of [false, true]) {
          const node = await render(
            <MessageBubble
              key={`${selected}${mine}`}
              {...bubble({ selected, message: message({ mine, attachments }) })}
            />
          )
          const fill = (at: Element | null | undefined): string =>
            getComputedStyle(at!).backgroundColor
          const name = [...node.querySelectorAll('*')].find(
            at => at.childElementCount === 0 && at.textContent === '0.pdf'
          )!
          const row = name.parentElement!.parentElement!
          words.push(row.textContent ?? '')
          fills[mine ? 'sent' : 'received'] = [
            ...(fills[mine ? 'sent' : 'received'] ?? []),
            fill(node.querySelector('[data-testid="chat-tile-backdrop"]')),
            fill(row)
          ]
        }
      const white = 'rgb(255, 255, 255)'
      const cream = 'rgb(237, 242, 231)'
      expect(fills.sent).deep.equals([white, white, white, white])
      expect(fills.received).deep.equals([cream, cream, cream, cream])
      expect(new Set(words), 'the same row, lifted or not').has.length(1)
      expect(words[0]).not.contains(lstrings.chat_file)
    })

    it('leave the row the room it needs beside them', function () {
      const theme = { rem: (size: number) => size * 16 } as unknown as Theme
      const pointer = (matches: boolean): void => {
        Object.defineProperty(globalThis, 'matchMedia', {
          configurable: true,
          value: () => ({ matches })
        })
      }
      pointer(true)
      const fine = besideBubble(theme, true, 1)
      expect(besideBubble(theme, false, 1) - fine).equals(32)
      pointer(false)
      expect(besideBubble(theme, true, 1)).lessThan(fine)
      expect(besideBubble(theme, true, 2)).greaterThan(
        besideBubble(theme, true, 1)
      )
    })
  })

  describe('chat spotlight lifetime and accessibility', function () {
    it('fades a partially offscreen tall bubble at a bounded preview instead of lifting invisible content', async function () {
      const clipped = { x: 42, y: -2000, width: 210, height: 2400 }
      const tallSource: MessageSource = {
        bounds: clipped,
        measure: accept => {
          accept(clipped)
          return () => {}
        }
      }
      const node = await render(
        <ChatOverlayHost>
          <div data-testid="tall-history" style={{ overflow: 'scroll' }}>
            History
          </div>
          <MessageActionOverlay
            {...overlay({
              source: tallSource,
              selected: <div>{'Long message words '.repeat(500)}</div>
            })}
          />
        </ChatOverlayHost>
      )
      const history = node.querySelector<HTMLElement>(
        '[data-testid="tall-history"]'
      )!
      history.scrollTop = 137
      const preview = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight-preview"]'
      )!
      const controls = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight-controls"]'
      )!
      expect(moved(preview)).equals(false)
      expect(opacityOf(layerOf(preview))).lessThan(1)
      expect(
        parseFloat(getComputedStyle(controls).top) +
          parseFloat(getComputedStyle(controls).height)
      ).at.most(844)
      expect(node.querySelector('[aria-label="Allowed action"]')).not.equals(
        null
      )
      expect(
        node.querySelectorAll('[data-testid="chat-message-spotlight-preview"]')
      ).length(1)
      expect(history.closest('[aria-hidden="true"]')).not.equals(null)
      await finish()
      expect(getComputedStyle(layerOf(preview)).opacity).equals('1')
      expect(history.scrollTop).equals(137)
    })

    it('lets a touch beside a long message reach the closing backdrop', async function () {
      // Seen in iOS E5: the controls covered the whole width, so a touch
      // beside a long preview reached nothing and only the status bar strip
      // was left to close the actions.
      const clipped = { x: 42, y: -2000, width: 210, height: 2400 }
      const tallSource: MessageSource = {
        bounds: clipped,
        measure: accept => {
          accept(clipped)
          return () => {}
        }
      }
      const node = await render(
        <ChatOverlayHost>
          <MessageActionOverlay
            {...overlay({
              source: tallSource,
              selected: <div>{'Long message words '.repeat(500)}</div>
            })}
          />
        </ChatOverlayHost>
      )
      const pointer = (id: string): string =>
        getComputedStyle(
          node.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
        ).pointerEvents
      expect(pointer('chat-message-spotlight-controls')).equals('none')
      expect(pointer('chat-message-spotlight-preview')).not.equals('none')
      expect(pointer('chat-message-spotlight-reactions')).not.equals('none')
      expect(
        node.querySelector('[role="button"][aria-label="Cancel"]')
      ).not.equals(null)
    })

    it('fades the return when a previously visible source becomes horizontally clipped', async function () {
      const returning: MessageSource = {
        bounds,
        measure: accept => {
          accept({ ...bounds, x: -40 })
          return () => {}
        }
      }
      let closed = 0
      const props = overlay({
        source: returning,
        onClosed: () => {
          closed += 1
        }
      })
      const node = await render(<MessageActionOverlay {...props} />)
      const preview = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight-preview"]'
      )!
      expect(moved(preview)).equals(true)
      await finish()
      await render(<MessageActionOverlay {...props} closing />)
      expect(moved(preview)).equals(false)
      // Fading out where it stands: 42 ms into the exit, as `render` waits 25,
      // so that a frame has moved it whichever moment it began at.
      await wait(17)
      expect(opacityOf(layerOf(preview))).within(0.01, 0.99)
      await finish()
      expect(getComputedStyle(layerOf(preview)).opacity).equals('0')
      expect(closed).equals(1)
    })

    it('keeps reactions and every action in the compact scroll panel, remeasures without dismissing the keyboard or moving history', async function () {
      const callbacks = keyboardListeners()
      let dismissed = 0
      Keyboard.dismiss = () => {
        dismissed += 1
      }
      Keyboard.metrics = () => ({
        screenX: 0,
        screenY: 64,
        width: 390,
        height: 780
      })
      const node = await render(
        <ChatOverlayHost>
          <div data-testid="short-history" style={{ overflow: 'scroll' }}>
            History
          </div>
          <MessageActionOverlay
            {...overlay({
              children: (
                <>
                  <button aria-label="First action">First action</button>
                  <button aria-label="Last action">Last action</button>
                </>
              )
            })}
          />
        </ChatOverlayHost>
      )
      const history = node.querySelector<HTMLElement>(
        '[data-testid="short-history"]'
      )!
      history.scrollTop = 137
      const panel = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight-panel"]'
      )!
      expect(getComputedStyle(panel).height).equals('64px')
      expect(
        node.querySelector('[data-testid="chat-message-spotlight-preview"]')
      ).equals(null)
      expect(panel.querySelectorAll('[aria-label="Reaction"]')).length(1)
      expect(panel.querySelector('[aria-label="Last action"]')).not.equals(null)
      expect(
        [...panel.querySelectorAll('div')].some(
          value => getComputedStyle(value).overflowY === 'auto'
        )
      ).equals(true)
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'End',
          bubbles: true,
          cancelable: true
        })
      )
      expect(document.activeElement?.getAttribute('aria-label')).equals(
        'Last action'
      )
      await act(async () => {
        ;[...callbacks.values()][1](keyboardEvent(844))
      })
      expect(
        node.querySelector('[data-testid="chat-message-spotlight-preview"]')
      ).not.equals(null)
      expect(node.querySelectorAll('[aria-label="Reaction"]')).length(1)
      expect(history.scrollTop).equals(137)
      expect(dismissed).equals(0)
    })

    it('reports an exhausted band honestly, keeps safe dismissal, and reveals controls after an ordinary keyboard change', async function () {
      const callbacks = keyboardListeners()
      let close = 0
      Keyboard.metrics = () => ({
        screenX: 0,
        screenY: 0,
        width: 390,
        height: 844
      })
      BackHandler.addEventListener = () => {
        throw new Error('Web overlays must not register Android hardware Back')
      }
      const node = await render(
        <MessageActionOverlay
          {...overlay({
            onClose: () => {
              close += 1
            }
          })}
        />
      )
      expect(
        getComputedStyle(
          node.querySelector<HTMLElement>(
            '[data-testid="chat-message-spotlight-controls"]'
          )!
        ).height
      ).equals('0px')
      expect(
        node.querySelector('[data-testid="chat-message-spotlight-panel"]')
      ).equals(null)
      expect(node.querySelector('[aria-label="Allowed action"]')).equals(null)
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true
        })
      )
      await press('Cancel')
      expect(close).equals(2)
      await act(async () => {
        ;[...callbacks.values()][0](keyboardEvent(96))
      })
      expect(
        getComputedStyle(
          node.querySelector<HTMLElement>(
            '[data-testid="chat-message-spotlight-panel"]'
          )!
        ).height
      ).equals('96px')
      expect(node.querySelector('[aria-label="Allowed action"]')).not.equals(
        null
      )
    })
    describe('actions panel above a keyboard', function () {
      const rem = (value: number): number => getTheme().rem(value)
      // Five 48 dp action rows and the gaps between them.
      const fiveRows = 5 * 48 + 4 * rem(0.25)
      const rows = (
        <>
          {['Reply', 'Edit', 'Copy', 'Pin', 'Delete'].map(label => (
            <button key={label} aria-label={label}>
              {label}
            </button>
          ))}
        </>
      )
      /** Leaves a 417 dp band above the keyboard, as the Galaxy S23's does. */
      function tallKeyboard(): void {
        keyboardListeners()
        Keyboard.metrics = () => ({
          screenX: 0,
          screenY: 417,
          width: 390,
          height: 844 - 417
        })
      }
      function panelBox(node: HTMLElement): HTMLElement {
        return node.querySelector<HTMLElement>(
          '[data-testid="chat-message-spotlight-panel"]'
        )!
      }
      /** The panel's scroll node, with its flashes counted. */
      function countFlashes(node: HTMLElement): {
        scroll: HTMLElement
        flashes: () => number
      } {
        const scroll = [
          ...panelBox(node).querySelectorAll<HTMLElement>('*')
        ].find(element => 'flashScrollIndicators' in element)!
        let count = 0
        Object.defineProperty(scroll, 'flashScrollIndicators', {
          configurable: true,
          value: () => {
            count += 1
          }
        })
        return { scroll, flashes: () => count }
      }
      /** The panel's measured actions and its scroll content report heights. */
      async function measurePanel(
        node: HTMLElement,
        actions: number,
        content = actions + rem(1)
      ): Promise<void> {
        const measured = node.querySelector<HTMLElement>(
          '[aria-label="Reply"]'
        )!.parentElement!
        const layout = (element: HTMLElement, height: number): void => {
          ;(
            element as HTMLElement & {
              __reactLayoutHandler?: (event: unknown) => void
            }
          ).__reactLayoutHandler?.({
            nativeEvent: { layout: { x: 0, y: 0, width: 200, height } }
          })
        }
        await act(async () => {
          layout(measured, actions)
          layout(measured.parentElement!, content)
          await Promise.resolve()
        })
      }

      it('V1 shows all five actions in a panel as tall as its content with borders, without flashing or dismissing', async function () {
        tallKeyboard()
        let dismissed = 0
        Keyboard.dismiss = () => {
          dismissed += 1
        }
        const node = await render(
          <MessageActionOverlay {...overlay({ mine: true, children: rows })} />
        )
        const { flashes } = countFlashes(node)
        await finish()
        await measurePanel(node, fiveRows)
        await settle()
        const panel = panelBox(node)
        expect(panel.style.height).equals(`${fiveRows + rem(1) + 2}px`)
        for (const label of ['Reply', 'Edit', 'Copy', 'Pin', 'Delete'])
          expect(
            panel.querySelector(`[aria-label="${label}"]`),
            label
          ).not.equals(null)
        expect(flashes()).equals(0)
        expect(dismissed).equals(0)
      })

      it('V2 draws its own scroll bar on Android in the card detail colour, and themes the iOS indicator', async function () {
        for (const dark of [false, true]) {
          const element = (
            <MessageActionOverlay {...overlay({ children: rows })} />
          )
          const node = await render(
            dark ? (
              <ScopedThemeProvider theme={tsDark}>
                {element}
              </ScopedThemeProvider>
            ) : (
              element
            )
          )
          const { scroll } = countFlashes(node)
          expect(scrollViewProps(scroll), String(dark)).includes({
            showsVerticalScrollIndicator: true,
            indicatorStyle: dark ? 'white' : 'black'
          })
          expect(
            node.querySelector('[data-testid="scroll-thumb"]'),
            'no bar of its own off Android'
          ).equals(null)
          await act(async () => {
            root?.unmount()
          })
          root = undefined
        }
        // Android's own bar takes the phone's theme, not the app's: a dark
        // phone draws a light bar, which a light card hides.
        Object.defineProperty(Platform, 'OS', {
          configurable: true,
          value: 'android'
        })
        for (const dark of [false, true]) {
          tallKeyboard()
          const element = (
            <MessageActionOverlay {...overlay({ children: rows })} />
          )
          const node = await render(
            dark ? (
              <ScopedThemeProvider theme={tsDark}>
                {element}
              </ScopedThemeProvider>
            ) : (
              element
            )
          )
          const { scroll } = countFlashes(node)
          expect(scrollViewProps(scroll), String(dark)).includes({
            showsVerticalScrollIndicator: false
          })
          expect(scrollViewProps(scroll).persistentScrollbar).equals(undefined)
          const thumb = panelBox(node).querySelector<HTMLElement>(
            '[data-testid="scroll-thumb"]'
          )!
          expect(thumb, 'the panel draws its own bar').not.equals(null)
          expect(propsWith(thumb, 'pointerEvents')?.pointerEvents).equals(
            'none'
          )
          // #5C6B55 and #575D54, each at least 5:1 on its theme's card.
          expect(getComputedStyle(thumb).backgroundColor).equals(
            dark ? 'rgb(87, 93, 84)' : 'rgb(92, 107, 85)'
          )
          await finish()
          // Actions that fit show no bar.
          await measurePanel(node, fiveRows)
          await settle()
          expect(opacityOf(thumb), `${dark} fits`).equals(0)
          // Taller than the band: the bar fades in, shorter than the panel.
          await measurePanel(node, 584)
          await wait(48)
          expect(opacityOf(thumb), `${dark} fades in`).within(0.01, 0.99)
          await settle()
          const panel = px(panelBox(node), 'height')
          expect(opacityOf(thumb), `${dark} overflows`).equals(1)
          const length = px(thumb, 'height')
          expect(length).greaterThan(rem(2) - 0.01)
          expect(length).lessThan(panel - 2 * rem(0.75))
          expect(translateYOf(thumb)).closeTo(rem(0.75), 0.01)
          // Scrolled to the end, it reaches the bottom of its track.
          await act(async () => {
            Object.defineProperty(scroll, 'scrollTop', {
              configurable: true,
              value: 584 + rem(1) + 2 - panel
            })
            scroll.dispatchEvent(new window.Event('scroll'))
            await new Promise(resolve => setTimeout(resolve, 50))
          })
          expect(translateYOf(thumb), `${dark} scrolled`).closeTo(
            panel - rem(0.75) - length,
            0.5
          )
          // Fitting again, it fades out.
          await measurePanel(node, fiveRows)
          await wait(48)
          expect(opacityOf(thumb), `${dark} fades out`).within(0.01, 0.99)
          await settle()
          expect(opacityOf(thumb), `${dark} fits again`).equals(0)
          await act(async () => {
            root?.unmount()
          })
          root = undefined
        }
      })

      it('V3 flashes the indicator once when the entrance ends on actions that overflow, and again only after they fit', async function () {
        tallKeyboard()
        const element = (
          <MessageActionOverlay {...overlay({ children: rows })} />
        )
        const node = await render(element)
        const { flashes } = countFlashes(node)
        // The measured actions arrive during the fade, taller than the band.
        await measurePanel(node, 584)
        expect(flashes()).equals(0)
        await finish()
        expect(flashes()).equals(1)
        await render(element)
        expect(flashes()).equals(1)
        await measurePanel(node, fiveRows)
        expect(flashes()).equals(1)
        await measurePanel(node, 584)
        expect(flashes()).equals(2)
        // Content that fits to the border, or to half a point past it, does not.
        await measurePanel(node, fiveRows, fiveRows + rem(1) + 0.5)
        expect(flashes()).equals(2)
      })

      it('V4 flashes neither before the entrance ends nor while closing', async function () {
        tallKeyboard()
        let node = await render(
          <MessageActionOverlay {...overlay({ children: rows })} />
        )
        let counted = countFlashes(node)
        await measurePanel(node, 584)
        await render(
          <MessageActionOverlay
            {...overlay({ children: rows, closing: true })}
          />
        )
        await finish()
        expect(counted.flashes()).equals(0)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        node = await render(
          <MessageActionOverlay {...overlay({ children: rows })} />
        )
        counted = countFlashes(node)
        await finish()
        await measurePanel(node, fiveRows)
        await render(
          <MessageActionOverlay
            {...overlay({ children: rows, closing: true })}
          />
        )
        await measurePanel(node, 584)
        expect(counted.flashes()).equals(0)
      })

      /** A spotlight box by its test id's last part. */
      function box(node: HTMLElement, id: string): HTMLElement | null {
        return node.querySelector<HTMLElement>(
          `[data-testid="chat-message-spotlight-${id}"]`
        )
      }
      /** A box's top and height as drawn, or none while it is not. */
      function lengths(
        node: HTMLElement
      ): Record<string, { top: number; height: number } | undefined> {
        const out: Record<string, { top: number; height: number } | undefined> =
          {}
        for (const id of ['controls', 'reactions', 'preview', 'panel']) {
          const part = box(node, id)
          out[id] =
            part == null
              ? undefined
              : {
                  top: Number.isNaN(px(part, 'top')) ? 0 : px(part, 'top'),
                  height: px(part, 'height')
                }
        }
        return out
      }
      /** A button with this label inside an element. */
      function within(parent: HTMLElement, label: string): HTMLElement {
        const found = [
          ...parent.querySelectorAll<HTMLElement>('[role="button"],button')
        ].find(
          value =>
            value.getAttribute('aria-label') === label ||
            value.textContent?.endsWith(label) === true
        )
        expect(found, label).not.equals(undefined)
        return found!
      }

      it('V5 eases the panel, its scroll view and the preview to a new measured height after the entrance, and sets them at once before it', async function () {
        tallKeyboard()
        const node = await render(
          <MessageActionOverlay {...overlay({ mine: true, children: rows })} />
        )
        // Before the entrance has finished, a measure is drawn in its render.
        await measurePanel(node, fiveRows)
        expect(px(panelBox(node), 'height')).equals(fiveRows + rem(1) + 2)
        await finish()
        const { scroll } = countFlashes(node)
        const preview = box(node, 'preview')!
        const from = {
          panel: px(panelBox(node), 'height'),
          preview: px(preview, 'height')
        }
        // Four rows: the panel shrinks, and the preview takes its own height.
        const fourRows = 4 * 48 + 3 * rem(0.25)
        const to = { panel: fourRows + rem(1) + 2, preview: bounds.height }
        expect(to.preview).greaterThan(from.preview)
        const start = performance.now()
        await measurePanel(node, fourRows)
        // Drawn where it was in the render that changed it: it eases from there.
        expect(px(panelBox(node), 'height')).equals(from.panel)
        const frames = await sample(
          () => ({
            panel: px(panelBox(node), 'height'),
            scroll: px(scroll, 'height'),
            preview: px(preview, 'height')
          }),
          320,
          start
        )
        monotonic(
          frames.map(({ value }) => value.panel),
          from.panel,
          to.panel,
          'panel'
        )
        monotonic(
          frames.map(({ value }) => value.preview),
          from.preview,
          to.preview,
          'preview'
        )
        for (const { at, value } of frames)
          expect(value.scroll, `scroll at ${at}`).closeTo(value.panel, 0.01)
        expect(
          frames.some(
            ({ value }) =>
              value.panel < from.panel - 0.5 && value.panel > to.panel + 0.5
          ),
          'the panel passes through its way'
        ).equals(true)
        const arrived = frames.find(
          ({ value }) => Math.abs(value.panel - to.panel) < 0.5
        )!.at
        expect(arrived).within(100, 320)
      })

      /**
       * Each box's place on screen (its frame's top and its own), height and
       * fade as drawn now, or none while it is not.
       */
      function drawnBoxes(
        node: HTMLElement
      ): Record<
        string,
        { top: number; height: number; opacity: number } | undefined
      > {
        const controls = box(node, 'controls')!
        const out: Record<
          string,
          { top: number; height: number; opacity: number } | undefined
        > = {}
        for (const id of ['reactions', 'preview', 'panel']) {
          const part = box(node, id)
          const own = part == null ? NaN : px(part, 'top')
          out[id] =
            part == null
              ? undefined
              : {
                  top: px(controls, 'top') + (Number.isNaN(own) ? 0 : own),
                  height: px(part, 'height'),
                  opacity: opacityOf(layerOf(part))
                }
        }
        return out
      }
      /**
       * Makes a change and samples the boxes while they settle: each fades
       * out where it stands before it is drawn anywhere else, is drawn in its
       * new place faint and fades in there, and a box that does not change
       * stays at full opacity.
       */
      async function crossFades(
        node: HTMLElement,
        change: () => void,
        label: string
      ): Promise<Record<string, boolean>> {
        const before = drawnBoxes(node)
        const start = performance.now()
        flushSync(change)
        const frames = [
          drawnBoxes(node),
          ...(await sample(() => drawnBoxes(node), 480, start)).map(
            ({ value }) => value
          )
        ]
        const changed: Record<string, boolean> = {}
        const same = (
          x: { top: number; height: number } | undefined,
          y: { top: number; height: number } | undefined
        ): boolean =>
          x != null &&
          y != null &&
          Math.abs(x.top - y.top) < 0.5 &&
          Math.abs(x.height - y.height) < 0.5
        const partWay = (now: { opacity: number } | undefined): boolean =>
          now != null && now.opacity > 0.01 && now.opacity < 0.99
        for (const id of ['reactions', 'preview', 'panel']) {
          const from = before[id]
          const seen = frames.map(frame => frame[id])
          const at = seen.findIndex(now => !same(now, from))
          changed[id] = at >= 0
          if (at < 0) {
            for (const [index, now] of seen.entries())
              expect(now!.opacity, `${label} ${id} still ${index}`).at.least(
                0.99
              )
            continue
          }
          if (from != null && at > 0)
            expect(
              seen[at - 1]!.opacity,
              `${label} ${id} faded out where it stood`
            ).at.most(0.3)
          else if (from != null)
            expect.fail(`${label} ${id} left its place in the change's render`)
          if (from != null)
            expect(
              seen.slice(0, at).some(partWay),
              `${label} ${id} seen fading out`
            ).equals(true)
          const arrived = seen[at]
          if (arrived != null)
            expect(
              arrived.opacity,
              `${label} ${id} drawn in its new place ${JSON.stringify({ from, arrived })}`
            ).at.most(0.6)
          for (const now of seen.slice(at))
            expect(
              now == null ? undefined : { top: now.top, height: now.height },
              `${label} ${id} drawn in one new place`
            ).deep.equals(
              arrived == null
                ? undefined
                : { top: arrived.top, height: arrived.height }
            )
          if (arrived != null) {
            expect(
              seen.slice(at).some(partWay),
              `${label} ${id} seen fading in`
            ).equals(true)
            expect(seen.at(-1)!.opacity, `${label} ${id} faded in`).equals(1)
          }
        }
        return changed
      }

      it('V6 under Reduce Motion fades a box out where it stands and in where it goes, and no box has a layout transition', async function () {
        reduced = true
        const callbacks = keyboardListeners()
        Keyboard.metrics = () => ({
          screenX: 0,
          screenY: 417,
          width: 390,
          height: 844 - 417
        })
        const fourRows = 4 * 48 + 3 * rem(0.25)
        const noLayout = (node: HTMLElement, when: string): void => {
          for (const id of ['controls', 'reactions', 'preview', 'panel'])
            expect(
              propsWith(box(node, id)!, 'layout')?.layout,
              `${when} ${id}`
            ).equals(undefined)
        }
        // On a phone no box has a layout transition, whose cross-fade would
        // fade it out and back: a measure that arrives after the 80 ms fade,
        // while a full entrance would still be measuring, is drawn in place.
        for (const os of ['ios', 'android']) {
          Object.defineProperty(Platform, 'OS', {
            configurable: true,
            value: os
          })
          const phone = await render(
            <MessageActionOverlay {...overlay({ children: rows })} />
          )
          noLayout(phone, `${os} open`)
          await measurePanel(phone, fiveRows)
          await wait(110)
          const late = performance.now()
          await measurePanel(phone, fourRows)
          expect(px(panelBox(phone), 'height'), `${os} late measure`).equals(
            fourRows + rem(1) + 2
          )
          noLayout(phone, `${os} late measure`)
          for (const { value } of await sample(
            () => drawnBoxes(phone),
            60,
            late
          ))
            for (const id of ['reactions', 'preview', 'panel'])
              expect(value[id]!.opacity, `${os} late ${id}`).at.least(0.99)
          await finish()
          noLayout(phone, `${os} after`)
          await act(async () => {
            root?.unmount()
          })
          root = undefined
        }
        Object.defineProperty(Platform, 'OS', {
          configurable: true,
          value: 'web'
        })
        const node = await render(
          <MessageActionOverlay {...overlay({ children: rows })} />
        )
        // Before the entrance has finished, a measure is drawn in its render.
        await measurePanel(node, fiveRows)
        expect(px(panelBox(node), 'height')).equals(fiveRows + rem(1) + 2)
        // The 80 ms fade has ended, but a full entrance's measuring has not:
        // a late measure is drawn in place, and no box fades out and back.
        await wait(110)
        const late = performance.now()
        await measurePanel(node, fourRows)
        expect(px(panelBox(node), 'height'), 'late measure').equals(
          fourRows + rem(1) + 2
        )
        for (const { value } of await sample(() => drawnBoxes(node), 60, late))
          for (const id of ['reactions', 'preview', 'panel'])
            expect(value[id]!.opacity, `late measure ${id}`).at.least(0.99)
        await finish()
        for (const id of ['reactions', 'preview'])
          expect(propsWith(box(node, id)!, 'exiting')?.exiting, id).equals(
            undefined
          )
        // The Delete swap: the strip leaves, and the preview and the actions
        // move up to where it was.
        const swap = await crossFades(
          node,
          () => {
            root!.render(
              <ThemeProvider>
                <MessageActionOverlay
                  {...overlay({ children: rows, reactions: undefined })}
                />
              </ThemeProvider>
            )
          },
          'strip'
        )
        expect(swap.reactions, 'the strip left').equals(true)
        expect(box(node, 'reactions')).equals(null)
        // The confirmation's shorter rows: the panel shrinks.
        const confirmation = await crossFades(
          node,
          () => {
            const measured = node.querySelector<HTMLElement>(
              '[aria-label="Reply"]'
            )!.parentElement as HTMLElement & {
              __reactLayoutHandler?: (event: unknown) => void
            }
            measured.__reactLayoutHandler?.({
              nativeEvent: {
                layout: {
                  x: 0,
                  y: 0,
                  width: 200,
                  height: 3 * 48 + 2 * rem(0.25)
                }
              }
            })
          },
          'confirmation'
        )
        expect(confirmation.panel, 'the panel shrank').equals(true)
        // The keyboard closes: the band grows, and the boxes go down.
        const closed = await crossFades(
          node,
          () => {
            callbacks.get('keyboardDidHide')!(keyboardEvent(844))
          },
          'keyboard'
        )
        expect(
          closed.preview || closed.panel,
          'the keyboard moved a box'
        ).equals(true)
      })

      it('V7 opens in 200 ms and leaves in 160 ms on Reanimated, with no React Native Animated view', async function () {
        let closed = 0
        const props = overlay({
          children: rows,
          onClosed: () => {
            closed += 1
          }
        })
        // From a whole millisecond, so that ten frames are 160 ms exactly: from
        // a fraction they can add up to 159.99999999999818.
        const clock = installFrameClock(Math.ceil(performance.now()))
        stops.push(clock.restore)
        const opened = clock.now()
        const node = await render(<MessageActionOverlay {...props} />)
        const nativeAnimated = new Set<unknown>([
          NativeAnimated.View,
          NativeAnimated.ScrollView,
          NativeAnimated.Text,
          NativeAnimated.Image
        ])
        for (const element of node.querySelectorAll<HTMLElement>('*'))
          for (
            let fiber: FiberNode | undefined = fiberOf(element);
            fiber != null;
            fiber = fiber.return
          )
            expect(nativeAnimated.has(fiber.elementType)).equals(false)
        const fade = async (
          ms: number,
          from: number
        ): Promise<Array<{ at: number; value: number }>> => {
          const samples: Array<{ at: number; value: number }> = []
          while (clock.now() - from < ms) {
            await runFrames(clock, FRAME_MS)
            samples.push({
              at: clock.now() - from,
              value: opacityOf(layerOf(panelBox(node)))
            })
          }
          return samples
        }
        const entrance = await fade(320, opened)
        const closing = clock.now()
        await render(<MessageActionOverlay {...props} closing />)
        const exit = await fade(280, closing)
        // On a frame clock the test turns: each animation's length in frames,
        // to the frame (16 ms), whatever else the runner did meanwhile.
        const opensAt = entrance.find(({ value }) => value === 1)!.at
        const closesAt = exit.find(({ value }) => value === 0)!.at
        expect(
          entrance.some(({ value }) => value > 0.01 && value < 0.99),
          'the entrance fades'
        ).equals(true)
        expect(
          exit.some(({ value }) => value > 0.01 && value < 0.99),
          'the exit fades'
        ).equals(true)
        expect(opensAt).within(200, 232)
        expect(closesAt).within(160, 192)
        expect(closesAt).lessThan(opensAt)
        expect(closed).equals(1)
      })

      it('V8 keeps what a compact band drops drawn while it shrinks and fades, grows it back after, and holds every length while closing', async function () {
        const restore = laidOutAsDrawn({
          'chat-message-spotlight-panel-reactions': 48
        })
        stops.push(restore)
        const callbacks = keyboardListeners()
        let node = await render(
          <MessageActionOverlay {...overlay({ children: rows })} />
        )
        await finish()
        await measurePanel(node, fiveRows)
        await settle()
        const full = {
          reactions: px(box(node, 'reactions')!, 'height'),
          preview: px(box(node, 'preview')!, 'height')
        }
        const read = (): Record<string, number> => {
          const out: Record<string, number> = {}
          for (const id of ['reactions', 'preview'] as const) {
            const part = box(node, id)
            out[id] = part == null ? Number.NaN : px(part, 'height')
            out[`${id}Fade`] =
              part == null ? Number.NaN : opacityOf(layerOf(part))
          }
          return out
        }
        const between = (value: number, low: number, high: number): boolean =>
          value > low + 0.01 && value < high - 0.01
        // The band turns compact.
        let start = performance.now()
        await act(async () => {
          ;[...callbacks.values()][0](keyboardEvent(96))
        })
        expect(
          box(node, 'reactions')!.querySelector('[aria-label="Reaction"]'),
          'the strip keeps its reactions'
        ).not.equals(null)
        let frames = await sample(read, 320, start)
        for (const id of ['reactions', 'preview'] as const) {
          expect(
            frames.some(({ value }) => between(value[id], 0, full[id])),
            `${id} shrinks`
          ).equals(true)
          expect(
            frames.some(({ value }) => between(value[`${id}Fade`], 0, 1)),
            `${id} fades`
          ).equals(true)
          expect(box(node, id), `${id} gone`).equals(null)
        }
        const inner = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-spotlight-panel-reactions"]'
        )!
        expect(revealProps(inner)?.shown).equals(true)
        // And stops being compact: they grow back from nothing.
        start = performance.now()
        await act(async () => {
          ;[...callbacks.values()][1](keyboardEvent(844))
        })
        expect(revealProps(inner)?.shown).equals(false)
        expect(inner.querySelector('[aria-label="Reaction"]')).not.equals(null)
        frames = await sample(read, 320, start)
        for (const id of ['reactions', 'preview'] as const) {
          monotonic(
            frames.map(({ value }) => value[id]),
            0,
            full[id],
            id
          )
          expect(
            frames.some(({ value }) => between(value[id], 0, full[id])),
            `${id} grows`
          ).equals(true)
          expect(
            frames.some(({ value }) => between(value[`${id}Fade`], 0, 1)),
            `${id} fades in`
          ).equals(true)
        }
        await act(async () => {
          root?.unmount()
        })
        root = undefined

        // Closing: the bubble is now lower (the keyboard closed under it),
        // while the band the exit started in is held.
        Keyboard.metrics = () => ({
          screenX: 0,
          screenY: 600,
          width: 390,
          height: 244
        })
        const lower = { ...bounds, y: bounds.y + 120 }
        const returning: MessageSource = {
          bounds,
          measure: accept => {
            accept(lower)
            return () => {}
          }
        }
        const closingProps = overlay({ source: returning })
        node = await render(<MessageActionOverlay {...closingProps} />)
        await finish()
        const preview = box(node, 'preview')!
        expect(translateYOf(layerOf(preview))).equals(0)
        start = performance.now()
        await render(<MessageActionOverlay {...closingProps} closing />)
        const held = lengths(node)
        await act(async () => {
          ;[...callbacks.values()][1](keyboardEvent(844))
        })
        const exit = await sample(
          () => ({ lengths: lengths(node), y: translateYOf(layerOf(preview)) }),
          150,
          start
        )
        for (const { at, value } of exit) {
          expect(value.lengths, `lengths at ${at}`).deep.equals(held)
          // Toward where the bubble is now, never where it was.
          expect(value.y, `offset at ${at}`).at.least(0)
        }
        monotonic(
          exit.map(({ value }) => value.y),
          0,
          exit.at(-1)!.value.y,
          'offset'
        )
        expect(exit.at(-1)!.value.y).greaterThan(0)
        await finish()
        await act(async () => {
          root?.unmount()
        })
        root = undefined

        // Closing from an open layout nothing clamped, the bubble lower now:
        // the boxes stay where they stood, and the preview ends on the bubble.
        Keyboard.metrics = () => undefined
        const below = { ...bounds, y: bounds.y + 120 }
        const sliding = overlay({
          source: {
            bounds,
            measure: accept => {
              accept(below)
              return () => {}
            }
          }
        })
        node = await render(<MessageActionOverlay {...sliding} />)
        await finish()
        /** The preview's top in the frame, as drawn, its offset left out. */
        const previewAt = (): number => {
          const at = lengths(node)
          return at.controls!.top + at.preview!.top
        }
        expect(previewAt(), 'the open layout is unclamped').closeTo(
          bounds.y,
          0.5
        )
        await render(<MessageActionOverlay {...sliding} closing />)
        await finish()
        expect(previewAt(), 'the boxes stay where they stood').closeTo(
          bounds.y,
          0.5
        )
        expect(
          previewAt() + translateYOf(layerOf(box(node, 'preview')!)),
          'the preview ends on the moved bubble'
        ).closeTo(below.y, 0.5)
        await act(async () => {
          root?.unmount()
        })
        root = undefined

        // A return source now clipped fades where it stands.
        const clipped: MessageSource = {
          bounds,
          measure: accept => {
            accept({ ...bounds, x: -40 })
            return () => {}
          }
        }
        const fading = overlay({ source: clipped })
        node = await render(<MessageActionOverlay {...fading} />)
        await finish()
        start = performance.now()
        await render(<MessageActionOverlay {...fading} closing />)
        const still = await sample(
          () => moved(box(node, 'preview')!),
          180,
          start
        )
        for (const { at, value } of still)
          expect(value, `moved at ${at}`).equals(false)
      })

      it('V9 fades the actions into the Delete confirmation while the strip leaves, keeps the desktop rows plain, and reveals a failed Copy', async function () {
        let closes = 0
        let node = await render(
          <MessageMenu
            {...menu({
              onClose: () => {
                closes += 1
              }
            })}
          />
        )
        await finish()
        const actions = keyed(button('Reply'), 'actions')!
        expect(actions.exiting).equals(FADE_OUT)
        expect(actions.entering).equals(undefined)
        /** Whether an element holds a quick reaction. */
        const reacts = (element: Element): boolean =>
          [...element.querySelectorAll('[aria-label]')].some(
            value =>
              value.getAttribute('aria-label')?.startsWith('React with') ===
              true
          )
        const strip = box(node, 'reactions')!
        expect(reacts(strip), 'the strip holds the reactions').equals(true)
        expect(getComputedStyle(strip).pointerEvents).not.equals('none')
        const stripFrom = px(strip, 'height')
        let start = performance.now()
        await press('Delete')
        expect(box(node, 'reactions'), 'the strip stays drawn').equals(strip)
        const confirm = [...panelBox(node).querySelectorAll<HTMLElement>('*')]
          .filter(element => element.children.length === 0)
          .find(
            element =>
              element.textContent ===
              'This message will be removed for everyone.'
          )!
        const confirmation = keyed(confirm, 'confirmation')!
        expect(confirmation.entering).equals(FADE_IN)
        expect(confirmation.exiting).equals(undefined)
        expect(reacts(strip), 'the strip keeps its last reactions').equals(true)
        // Leaving, it takes no touch and is hidden from assistive technology:
        // a tap where it stood posts no reaction in place of the confirmation.
        expect(getComputedStyle(strip).pointerEvents, 'the strip').equals(
          'none'
        )
        expect(strip.getAttribute('aria-hidden')).equals('true')
        expect(getComputedStyle(panelBox(node)).pointerEvents).not.equals(
          'none'
        )
        const stripFrames = await sample(
          () => (box(node, 'reactions') == null ? 0 : px(strip, 'height')),
          320,
          start
        )
        expect(
          stripFrames.some(
            ({ value }) => value > 0.01 && value < stripFrom - 0.01
          ),
          'the strip eases to nothing'
        ).equals(true)
        expect(box(node, 'reactions')).equals(null)
        // Cancel leaves along the entrance's path, in the shorter exit.
        start = performance.now()
        await act(async () => {
          within(panelBox(node), 'Cancel').click()
        })
        const backdrop = (): number =>
          opacityOf(
            node.querySelector('[data-testid="chat-message-spotlight"]')
              ?.firstElementChild ?? document.body
          )
        const exit = await sample(
          () => (closes > 0 ? 0 : backdrop()),
          300,
          start
        )
        expect(exit.find(({ value }) => value === 0)!.at).within(100, 260)
        expect(closes).equals(1)
        await act(async () => {
          root?.unmount()
        })
        root = undefined

        // In a compact band the reactions inside the panel go the same way.
        const restore = laidOutAsDrawn({
          'chat-message-spotlight-panel-reactions': 48,
          'chat-message-copy-failed': 20
        })
        stops.push(restore)
        keyboardListeners()
        Keyboard.metrics = () => ({
          screenX: 0,
          screenY: 96,
          width: 390,
          height: 748
        })
        node = await render(<MessageMenu {...menu()} />)
        await finish()
        const inner = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-spotlight-panel-reactions"]'
        )!
        expect(revealProps(inner)?.shown).equals(true)
        start = performance.now()
        await press('Delete')
        expect(revealProps(inner)?.shown).equals(false)
        expect(reacts(inner), 'the inner reactions keep their last').equals(
          true
        )
        const innerFrames = await sample(
          () => ({
            height: parseFloat(inner.style.height),
            fade: inner.style.opacity === '' ? 1 : Number(inner.style.opacity)
          }),
          200,
          start
        )
        expect(
          innerFrames.some(
            ({ value }) => value.height > 0.01 && value.height < 47.99
          ),
          'the inner reactions shrink'
        ).equals(true)
        expect(
          innerFrames.some(
            ({ value }) => value.fade > 0.01 && value.fade < 0.99
          ),
          'the inner reactions fade'
        ).equals(true)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        Keyboard.metrics = () => undefined

        type Laid = HTMLElement & {
          __reactLayoutHandler?: (event: unknown) => void
        }
        // Under Reduce Motion the panel fades out to move into the
        // confirmation: it takes no touches meanwhile, but stays exposed to
        // assistive technology around Cancel, which has the focus.
        reduced = true
        node = await render(<MessageMenu {...menu()} />)
        await finish()
        await press('Delete')
        const cancel = within(panelBox(node), 'Cancel')
        expect(document.activeElement, 'Cancel has the focus').equals(cancel)
        // The confirmation's shorter column is measured: the panel shrinks.
        let confirmColumn: Laid | null = cancel.parentElement
        while (
          confirmColumn != null &&
          confirmColumn.__reactLayoutHandler == null
        )
          confirmColumn = confirmColumn.parentElement
        expect(confirmColumn, 'the measured column').not.equals(null)
        await act(async () => {
          confirmColumn!.__reactLayoutHandler?.({
            nativeEvent: {
              layout: { x: 0, y: 0, width: 200, height: 3 * 48 + 2 * rem(0.25) }
            }
          })
          await Promise.resolve()
        })
        expect(
          getComputedStyle(panelBox(node)).pointerEvents,
          'the panel fades to move'
        ).equals('none')
        expect(
          cancel.closest('[aria-hidden="true"]'),
          'nothing hides the focused Cancel'
        ).equals(null)
        // The strip, gone or still fading, is hidden.
        const goingStrip = box(node, 'reactions')
        expect(
          goingStrip == null ? 'true' : goingStrip.getAttribute('aria-hidden'),
          'the leaving strip is hidden'
        ).equals('true')
        await settle()
        expect(document.activeElement, 'Cancel keeps the focus').equals(cancel)
        expect(cancel.closest('[aria-hidden="true"]')).equals(null)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        reduced = false

        // Cancel while the panel shrinks into the confirmation: the exit
        // fades it from the height it is drawn at, never its end height.
        /** The column the panel measures, above a control in it. */
        const columnOf = (control: HTMLElement): Laid => {
          let found: Laid | null = control.parentElement
          while (found != null && found.__reactLayoutHandler == null)
            found = found.parentElement
          expect(found, 'the measured column').not.equals(null)
          return found!
        }
        const layColumn = async (
          column: Laid,
          height: number
        ): Promise<void> => {
          await act(async () => {
            column.__reactLayoutHandler?.({
              nativeEvent: { layout: { x: 0, y: 0, width: 200, height } }
            })
            await Promise.resolve()
          })
        }
        node = await render(<MessageMenu {...menu()} />)
        await finish()
        const actionRows = 4 * 48 + 3 * rem(0.25)
        await layColumn(columnOf(button('Reply')), actionRows)
        await settle()
        const tall = px(panelBox(node), 'height')
        await press('Delete')
        const confirmRows = 3 * 48 + 2 * rem(0.25)
        await layColumn(columnOf(within(panelBox(node), 'Cancel')), confirmRows)
        const goal = tall - actionRows + confirmRows
        await wait(60)
        const mid = px(panelBox(node), 'height')
        expect(mid, 'the panel shrinks').lessThan(tall - 0.5)
        expect(mid).greaterThan(goal + 0.5)
        await act(async () => {
          within(panelBox(node), 'Cancel').click()
        })
        expect(
          px(panelBox(node), 'height'),
          'closing keeps the panel as drawn'
        ).greaterThan(goal + 0.5)
        await finish()
        await act(async () => {
          root?.unmount()
        })
        root = undefined

        // A failed Copy's line fades in and out where it stands in a still
        // Reveal, the spotlight open, while the panel's height eases for it:
        // the measured column reports each new height once, not per frame.
        let attempt = 0
        node = await render(
          <MessageMenu
            {...menu({
              onCopy: async () => {
                attempt += 1
                if (attempt === 1) throw new Error('denied')
                await new Promise<void>(() => {})
              }
            })}
          />
        )
        await finish()
        await press('Copy')
        const failed = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-copy-failed"]'
        )!
        expect(revealProps(failed)?.shown).equals(true)
        expect(revealProps(failed)?.still).equals(true)
        expect(failed.textContent).equals('Could not copy this message.')
        // The column the panel measures, around the keyed actions.
        let column: Laid | null = failed.parentElement
        while (column != null && column.__reactLayoutHandler == null)
          column = column.parentElement
        expect(column, 'the measured column').not.equals(null)
        const lay = async (height: number): Promise<void> => {
          await act(async () => {
            column!.__reactLayoutHandler?.({
              nativeEvent: { layout: { x: 0, y: 0, width: 200, height } }
            })
            await Promise.resolve()
          })
        }
        const rowsTall = 4 * 48 + 3 * rem(0.25)
        await lay(rowsTall)
        await settle()
        const short = px(panelBox(node), 'height')
        await lay(rowsTall + rem(0.25) + 20)
        const grown = await sample(() => px(panelBox(node), 'height'), 240)
        expect(
          grown.some(
            ({ value }) =>
              value > short + 0.01 && value < short + rem(0.25) + 19.99
          ),
          'the panel grows for the failure line'
        ).equals(true)
        expect(grown.at(-1)!.value).closeTo(short + rem(0.25) + 20, 0.01)
        await press('Copy')
        // Still, it leaves at once on the web, its copy faded out over the
        // panel; drawn on, it is no longer shown.
        const leftLine = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-copy-failed"]'
        )
        expect(
          leftLine == null ? false : revealProps(leftLine)?.shown,
          'the failure line goes'
        ).equals(false)
        await lay(rowsTall)
        const shrunk = await sample(() => px(panelBox(node), 'height'), 240)
        expect(
          shrunk.some(
            ({ value }) =>
              value > short + 0.01 && value < short + rem(0.25) + 19.99
          ),
          'the panel shrinks back'
        ).equals(true)
        expect(shrunk.at(-1)!.value).closeTo(short, 0.01)
        expect(
          getComputedStyle(
            node.querySelector('[data-testid="chat-message-spotlight"]')!
          ).pointerEvents,
          'the spotlight stays open'
        ).not.equals('none')
        await act(async () => {
          root?.unmount()
        })
        root = undefined

        // The desktop menu keeps its plain rows, and eases its line in.
        const anchor = document.createElement('button')
        document.body.append(anchor)
        stops.push(() => {
          anchor.remove()
        })
        await render(
          <MessageMenu
            {...menu({
              desktop: true,
              anchor,
              onCopy: async () => {
                throw new Error('denied')
              }
            })}
          />
        )
        const copy = button('Copy text')
        expect(keyed(copy, 'actions')).equals(undefined)
        await press('Copy text')
        const line = [...host!.querySelectorAll<HTMLElement>('*')]
          .filter(element => element.children.length === 0)
          .find(
            element => element.textContent === 'Could not copy this message.'
          )!
        expect(revealProps(line)?.shown).equals(true)
      })

      it('V9 under Reduce Motion, a close during the fade into the Delete confirmation keeps the panel as drawn and never brings it back', async function () {
        type Laid = HTMLElement & {
          __reactLayoutHandler?: (event: unknown) => void
        }
        reduced = true
        const node = await render(<MessageMenu {...menu()} />)
        await finish()
        await press('Delete')
        const cancel = within(panelBox(node), 'Cancel')
        let column: Laid | null = cancel.parentElement
        while (column != null && column.__reactLayoutHandler == null)
          column = column.parentElement
        expect(column, 'the measured column').not.equals(null)
        // The confirmation's shorter column: the panel fades out to move.
        await act(async () => {
          column!.__reactLayoutHandler?.({
            nativeEvent: {
              layout: { x: 0, y: 0, width: 200, height: 3 * 48 + 2 * rem(0.25) }
            }
          })
          await Promise.resolve()
        })
        await wait(40)
        const read = (): { height: number; fade: number } => ({
          height: px(panelBox(node), 'height'),
          fade: opacityOf(layerOf(panelBox(node)))
        })
        const before = read()
        expect(before.fade, 'the panel is part-way through its fade').within(
          0.01,
          0.99
        )
        // Tap the backdrop.
        const start = performance.now()
        await act(async () => {
          ;(
            node.querySelector('[data-testid="chat-message-spotlight"]')!
              .children[1] as HTMLElement
          ).click()
        })
        const frames = await sample(read, 120, start)
        let last = before.fade
        for (const { at, value } of frames) {
          expect(value.height, `height at ${at}`).closeTo(before.height, 0.5)
          expect(value.fade, `opacity at ${at}`).at.most(last + 0.01)
          last = value.fade
        }
      })

      it('V9 removed without its own exit, the spotlight leaves no action fading over the chat', async function () {
        const node = await render(<MessageMenu {...menu()} />)
        await finish()
        const spotlight = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-spotlight"]'
        )!
        expect(keyed(button('Reply'), 'actions')!.exiting).equals(FADE_OUT)
        // The actions' own exit is skipped when the whole spotlight goes.
        expect(propsWith(spotlight, 'skipExiting')?.skipExiting).equals(true)
        // A permission change or an inactive pane drops the menu, not closing.
        await render(<div />)
        expect(
          document.querySelector('[data-testid="chat-message-spotlight"]')
        ).equals(null)
        expect(
          [...document.querySelectorAll('[role="button"],button')].some(
            value => value.textContent?.endsWith('Reply') === true
          ),
          'no action row is left drawn'
        ).equals(false)
      })
    })

    it('sets the entrance as finished only when it finishes, not after an interrupted one', async function () {
      // Reduce Motion is answered late: the 80 ms entrance it began with is
      // interrupted by the 200 ms one, whose end alone counts.
      // Every view that asks hears the one late answer.
      const asked: Array<(enabled: boolean) => void> = []
      AccessibilityInfo.isReduceMotionEnabled = async (): Promise<boolean> =>
        await new Promise<boolean>(resolve => {
          asked.push(resolve)
        })
      const resolveMotion = (enabled: boolean): void => {
        for (const answer of asked) answer(enabled)
      }
      const node = await render(
        <ChatOverlayHost>
          <MessageActionOverlay {...overlay()} />
        </ChatOverlayHost>
      )
      await act(async () => {
        resolveMotion(false)
        await Promise.resolve()
      })
      const panel = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight-panel"]'
      )!
      const measured = node.querySelector<HTMLElement>(
        '[aria-label="Allowed action"]'
      )!.parentElement as HTMLElement & {
        __reactLayoutHandler?: (event: unknown) => void
      }
      const layOut = async (height: number): Promise<void> => {
        await act(async () => {
          measured.__reactLayoutHandler?.({
            nativeEvent: { layout: { x: 0, y: 0, width: 200, height } }
          })
          await Promise.resolve()
        })
      }
      // Past the end of the interrupted entrance: not finished, so a new
      // height is drawn in the render that sets it.
      await wait(80)
      const before = px(panel, 'height')
      await layOut(100)
      expect(px(panel, 'height')).not.equals(before)
      await finish()
      // Finished: the next one eases from where it was.
      const fitted = px(panel, 'height')
      await layOut(160)
      expect(px(panel, 'height')).equals(fitted)
      await wait(48)
      const midway = px(panel, 'height')
      expect(midway).greaterThan(fitted)
      await settle()
      expect(px(panel, 'height')).greaterThan(midway)
    })
    it('keeps every faded layer on one frame however its part is measured', async function () {
      // iOS re-applies a view's own opacity when its frame changes and then
      // ignores the native driver's value; a part re-measured after the fade
      // stayed invisible. Only constant-frame layers may carry the fade.
      for (const variant of ['short', 'tall', 'compact'] as const) {
        const windowHeight = variant === 'compact' ? 120 : 844
        Object.defineProperty(document.documentElement, 'clientHeight', {
          configurable: true,
          value: windowHeight
        })
        window.dispatchEvent(new window.Event('resize'))
        const node = await render(
          <ChatOverlayHost>
            <MessageActionOverlay
              {...overlay(
                variant === 'tall'
                  ? {
                      source: {
                        ...source,
                        bounds: { ...source.bounds, height: 900 }
                      }
                    }
                  : {}
              )}
            />
          </ChatOverlayHost>
        )
        // Partway into the 200 ms entrance: three frames after the 25 ms that
        // `render` waits.
        await wait(48)
        const parts = (): HTMLElement[] =>
          [
            'chat-message-spotlight-reactions',
            'chat-message-spotlight-preview',
            'chat-message-spotlight-panel'
          ].flatMap(id => [
            ...node.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)
          ])
        const frames = (): string[] => {
          // One shared fade: every layer is partway, and all at one value.
          const fades = parts().map(part => opacityOf(layerOf(part)))
          for (const fade of fades) expect(fade, variant).within(0.01, 0.99)
          expect(new Set(fades).size, variant).equals(1)
          return parts().map(part => {
            const layer = layerOf(part)
            expect(getComputedStyle(part).opacity, variant).equals('1')
            expect(layer.style.position, variant).equals('absolute')
            return [
              layer.style.top,
              layer.style.left,
              layer.style.width,
              layer.style.height
            ].join(' ')
          })
        }
        const before = frames()
        expect(before.length, variant).equals(variant === 'compact' ? 1 : 3)
        for (const frame of before)
          expect(frame, variant).match(
            new RegExp(`^0px 0px \\d+px ${windowHeight}px$`)
          )
        // Every part reports its measured content, as a device does late.
        const heights: Record<string, string> = {}
        for (const part of parts())
          heights[part.dataset.testid!] = part.style.height
        await act(async () => {
          for (const element of node.querySelectorAll<HTMLElement>('*')) {
            const handler = (
              element as HTMLElement & {
                __reactLayoutHandler?: (event: unknown) => void
              }
            ).__reactLayoutHandler
            if (
              element.closest(
                '[data-testid="chat-message-spotlight-controls"]'
              ) != null
            )
              handler?.({
                nativeEvent: { layout: { x: 0, y: 0, width: 200, height: 37 } }
              })
          }
          await Promise.resolve()
        })
        expect(
          parts().some(
            part => part.style.height !== heights[part.dataset.testid!]
          ),
          variant + ' measured parts resized'
        ).equals(variant !== 'compact')
        expect(frames(), variant).deep.equals(before)
        await act(async () => {
          root?.unmount()
        })
        root = undefined
      }
    })
    it('keeps the selected preview on the coordinated fade when motion resolves after the entrance begins', async function () {
      // Every view that asks hears the one late answer.
      const asked: Array<(enabled: boolean) => void> = []
      AccessibilityInfo.isReduceMotionEnabled = async (): Promise<boolean> =>
        await new Promise<boolean>(resolve => {
          asked.push(resolve)
        })
      const resolveMotion = (enabled: boolean): void => {
        for (const answer of asked) answer(enabled)
      }
      let closed = 0
      const props = overlay({
        onClosed: () => {
          closed += 1
        }
      })
      const scene = (closing = false): React.ReactElement => (
        <ChatOverlayHost>
          <div data-testid="history" style={{ overflow: 'scroll' }}>
            History
          </div>
          <MessageActionOverlay {...props} closing={closing} />
        </ChatOverlayHost>
      )
      const node = await render(scene())
      const history = node.querySelector<HTMLElement>(
        '[data-testid="history"]'
      )!
      history.scrollTop = 137
      const preview = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight-preview"]'
      )!
      const panel = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight-panel"]'
      )!
      // Reduce Motion is assumed until it is answered: a fade, no move.
      expect(opacityOf(layerOf(preview))).lessThan(1)
      expect(moved(preview)).equals(false)
      await act(async () => {
        resolveMotion(false)
        await Promise.resolve()
      })
      // Answered: the same entrance goes on as the full one, from where the
      // fade had got to, with the preview coming from its source.
      await wait(20)
      expect(moved(preview)).equals(true)
      const fades = [preview, panel].map(part => opacityOf(layerOf(part)))
      expect(fades[0]).within(0.01, 0.99)
      expect(fades[1]).equals(fades[0])
      await finish()
      expect(opacityOf(layerOf(preview))).equals(1)
      expect(opacityOf(layerOf(panel))).equals(1)
      const start = performance.now()
      await render(scene(true))
      await wait(30)
      // Partway back, the preview is on its way to the source.
      expect(moved(preview)).equals(true)
      const back = [preview, panel].map(part => opacityOf(layerOf(part)))
      expect(back[0]).within(0.01, 0.99)
      expect(back[1]).equals(back[0])
      expect(closed).equals(0)
      const rest = await sample(() => opacityOf(layerOf(preview)), 260, start)
      expect(rest.at(-1)!.value).equals(0)
      expect(opacityOf(layerOf(panel))).equals(0)
      expect(closed).equals(1)
      expect(history.scrollTop).equals(137)
    })
    it('coordinates the entrance and the shorter reverse exit without changing the background position', async function () {
      let closed = 0
      const scene = (closing: boolean): React.ReactElement => (
        <ChatOverlayHost>
          <div data-testid="history" style={{ overflow: 'scroll' }}>
            History
          </div>
          <MessageActionOverlay
            {...overlay({
              closing,
              focusHandoff: closing,
              onClosed: () => {
                closed += 1
              }
            })}
          />
        </ChatOverlayHost>
      )
      const opened = performance.now()
      const node = await render(scene(false))
      const history = node.querySelector('[data-testid="history"]')!
      history.scrollTop = 137
      expect(history.closest('[aria-hidden="true"]')).not.equals(null)
      const backdrop = (): number =>
        opacityOf(
          node.querySelector('[data-testid="chat-message-spotlight"]')!
            .firstElementChild!
        )
      const entrance = await sample(backdrop, 450, opened)
      const closing = performance.now()
      await render(scene(true))
      expect(history.closest('[aria-hidden="true"]')).equals(null)
      const exit = await sample(backdrop, 420, closing)
      // Each eases to a stop: it never passes its end and comes back.
      monotonic(
        entrance.map(({ value }) => value),
        0,
        1,
        'entrance'
      )
      monotonic(
        exit.map(({ value }) => value),
        1,
        0,
        'exit'
      )
      const opensAt = entrance.find(({ value }) => value === 1)!.at
      const closesAt = exit.find(({ value }) => value === 0)!.at
      // About 200 ms in, about 160 ms out.
      for (const { at, value } of entrance)
        if (at < 170) expect(value, `entrance at ${at}`).lessThan(1)
      expect(opensAt).within(170, 420)
      expect(closesAt).within(130, 380)
      expect(closesAt).lessThan(opensAt)
      expect(closed).equals(1)
      expect(history.scrollTop).equals(137)
    })

    it('uses a short fade for reduced motion and fades safely when the original is gone', async function () {
      reduced = true
      let closed = 0
      const props = overlay({
        onClosed: () => {
          closed += 1
        }
      })
      const opened = performance.now()
      let node = await render(<MessageActionOverlay {...props} />)
      const layer = (): number =>
        opacityOf(
          layerOf(
            node.querySelector<HTMLElement>(
              '[data-testid="chat-message-spotlight-preview"]'
            )!
          )
        )
      const entrance = await sample(layer, 240, opened)
      // An 80 ms fade, with no move and no lift: done well before a 200 ms
      // one could be, and not at once.
      expect(entrance.find(({ value }) => value === 1)!.at).within(80, 144)
      for (const id of ['preview', 'panel'])
        expect(
          moved(
            node.querySelector<HTMLElement>(
              `[data-testid="chat-message-spotlight-${id}"]`
            )!
          ),
          id
        ).equals(false)
      expect(
        node.querySelector<HTMLElement>(
          '[data-testid="chat-message-spotlight-preview"]'
        )!.style.transform
      ).equals('')
      const closing = performance.now()
      await render(<MessageActionOverlay {...props} closing />)
      const exit = await sample(layer, 200, closing)
      // A 60 ms fade back, done before a 160 ms one could be.
      expect(exit.find(({ value }) => value === 0)!.at).within(60, 108)
      expect(closed).equals(1)
      reduced = false
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      const missing: MessageSource = {
        bounds,
        measure: accept => {
          accept(undefined)
          return () => {}
        }
      }
      node = await render(
        <MessageActionOverlay
          {...overlay({ closing: true, source: missing })}
        />
      )
      expect(
        node.querySelector<HTMLElement>(
          '[data-testid="chat-message-spotlight-preview"]'
        )!.style.transform
      ).equals('')
    })

    it('cancels an in-flight entrance, source callback and final callback after unmount', async function () {
      let closed = 0
      let cancelled = 0
      let deliver: ((value: ChatBounds | undefined) => void) | undefined
      const delayed: MessageSource = {
        bounds,
        measure: accept => {
          deliver = accept
          return () => {
            cancelled += 1
          }
        }
      }
      await render(
        <MessageActionOverlay
          {...overlay({
            source: delayed,
            closing: true,
            onClosed: () => {
              closed += 1
            }
          })}
        />
      )
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      deliver?.(bounds)
      expect(cancelled).equals(1)
      expect(closed).equals(0)
    })

    it('handles Android Back during entrance and keeps it owned through exit', async function () {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'android'
      })
      let close = 0
      let back: (() => boolean | undefined) | undefined
      let removed = 0
      BackHandler.addEventListener = (_event, accept) => {
        back = () => accept({ type: 'hardwareBackPress', timeStamp: 1 })
        return {
          remove: () => {
            removed += 1
          }
        }
      }
      await render(
        <MessageActionOverlay
          {...overlay({
            onClose: () => {
              close += 1
            }
          })}
        />
      )
      expect(back?.()).equals(true)
      expect(close).equals(1)
      await render(<MessageActionOverlay {...overlay({ closing: true })} />)
      expect(removed).equals(0)
      expect(back?.()).equals(true)
      expect(close).equals(1)
      expect(
        host!
          .querySelector('[data-testid="chat-message-spotlight"]')!
          .getAttribute('aria-hidden')
      ).not.equals('true')
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      expect(removed).equals(1)
    })

    it('observes an already-open keyboard, follows keyboard geometry changes and removes ownership', async function () {
      const callbacks = keyboardListeners()
      Keyboard.metrics = () => ({
        screenX: 0,
        screenY: 420,
        width: 390,
        height: 424
      })
      await render(<MessageActionOverlay {...overlay()} />)
      expect(callbacks.size).equals(2)
      await act(async () => {
        ;[...callbacks.values()][0](keyboardEvent(360))
      })
      await act(async () => {
        ;[...callbacks.values()][1](keyboardEvent(844))
      })
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      expect(callbacks.size).equals(0)
    })
  })

  for (const platform of ['web', 'android'] as const)
    it(`closes the conversation action overlay with ${platform === 'android' ? 'hardware Back' : 'Escape'}`, async function () {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: platform
      })
      let close = 0
      let removed = 0
      let back: (() => boolean | undefined) | undefined
      BackHandler.addEventListener = (_event, accept) => {
        back = () => accept({ type: 'hardwareBackPress', timeStamp: 1 })
        return {
          remove: () => {
            removed++
          }
        }
      }
      await render(
        <ChatActionOverlay
          label="Conversation"
          onClose={() => {
            close++
          }}
        >
          {null}
        </ChatActionOverlay>
      )
      if (platform === 'android') expect(back?.()).equals(true)
      else {
        expect(back).equals(undefined)
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        )
      }
      expect(close).equals(1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      expect(removed).equals(platform === 'android' ? 1 : 0)
    })

  describe('chat message action ownership', function () {
    /**
     * Early in the 200 ms entrance: 42 ms after it is drawn, as `render` has
     * waited 25 ms of them. A tap this early counts too. The entrance's clock
     * starts at the first of its frames, and one more is drawn in any 17 ms;
     * in 16 the next may fall due as the wait ends, and a close before it has
     * nothing to fade out.
     */
    async function startEntrance(): Promise<void> {
      await wait(17)
    }
    /** Three frames into the 160 ms exit: one that ends at once has ended. */
    async function startExit(): Promise<void> {
      await wait(48)
    }
    for (const platform of ['web', 'ios', 'android'] as const)
      it(`refuses touches beneath the ${platform} host modal without re-parenting or disabling a focused composer`, async function () {
        Object.defineProperty(Platform, 'OS', {
          configurable: true,
          value: platform
        })
        const node = await render(
          <ChatOverlayHost>
            <input aria-label="Native composer" />
            <MessageMenu {...menu({})} />
          </ChatOverlayHost>
        )
        const content = node
          .querySelector('[aria-label="Native composer"]')!
          .closest<HTMLElement>('[aria-hidden="true"]')!
        expect(content).not.equals(null)
        expect(getComputedStyle(content).pointerEvents).equals(
          platform === 'web' ? 'none' : 'auto'
        )
        expect(
          getComputedStyle(
            node.querySelector('[aria-label="Native composer"]')!
          ).pointerEvents
        ).equals('none')
        expect(
          hostViewProps(content).collapsable,
          'A flattened chat view would be re-parented when it turns modal'
        ).equals(false)
      })

    it('releases the native host modal before replying once after exit', async function () {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'ios'
      })
      const calls: Array<{ hidden: boolean }> = []
      let closed = 0
      function Scene(): React.ReactElement {
        const [open, setOpen] = useState(true)
        return (
          <ChatOverlayHost>
            <input aria-label="Native composer" />
            {open && (
              <MessageMenu
                {...menu({
                  onReply: () => {
                    const composer = host!.querySelector<HTMLInputElement>(
                      '[aria-label="Native composer"]'
                    )!
                    const hidden =
                      composer.closest('[aria-hidden="true"]') != null
                    calls.push({ hidden })
                    if (!hidden) composer.focus()
                  },
                  onClose: () => {
                    closed += 1
                    setOpen(false)
                  }
                })}
              />
            )}
          </ChatOverlayHost>
        )
      }
      const node = await render(<Scene />)
      const composer = node.querySelector<HTMLInputElement>(
        '[aria-label="Native composer"]'
      )!
      expect(composer.closest('[aria-hidden="true"]')).not.equals(null)
      await startEntrance()
      const reply = button('Reply')
      await act(async () => {
        reply.click()
        reply.click()
      })
      // From the press itself, not from some frame of the exit.
      expect(composer.closest('[aria-hidden="true"]')).equals(null)
      await startExit()
      expect(calls, 'Native focus must wait for the host handoff').deep.equals(
        []
      )
      expect(closed).equals(0)
      await finish()
      expect(calls).deep.equals([{ hidden: false }])
      expect(closed).equals(1)
      expect(document.activeElement).equals(composer)
      expect(
        node.querySelector('[data-testid="chat-message-spotlight"]')
      ).equals(null)
    })

    for (const [label, change] of [
      ['Report', 'permission'],
      ['Block', 'status'],
      ['More emoji', 'status']
    ] as const)
      it(`drops a deferred ${label} when the message's ${change} changes during the exit, and closes once`, async function () {
        const safety: string[] = []
        let moreEmoji = 0
        let closed = 0
        function Scene({
          changed = false
        }: {
          changed?: boolean
        }): React.ReactElement {
          const [open, setOpen] = useState(true)
          return (
            <ChatOverlayHost>
              {open && (
                <MessageMenu
                  {...menu({
                    message: message({
                      senderName: 'Trea Turner',
                      status: changed && change === 'status' ? 'removed' : 'ok'
                    }),
                    actions:
                      changed && change === 'permission'
                        ? ['react', 'copy']
                        : ['react', 'copy', 'report', 'block'],
                    onMoreEmoji: () => {
                      moreEmoji += 1
                    },
                    onSafetyAction: action => {
                      safety.push(action)
                    },
                    onClose: () => {
                      closed += 1
                      setOpen(false)
                    }
                  })}
                />
              )}
            </ChatOverlayHost>
          )
        }
        await render(<Scene />)
        await finish()
        await press(label)
        await startExit()
        expect(closed, 'the exit is still playing').equals(0)
        await render(<Scene changed />)
        expect(closed, 'the exit is not cut short').equals(0)
        await finish()
        expect(safety).deep.equals([])
        expect(moreEmoji).equals(0)
        expect(closed).equals(1)
        expect(
          host!.querySelector('[data-testid="chat-message-spotlight"]')
        ).equals(null)
      })

    it('still runs a deferred Report when the message is unchanged at the exit', async function () {
      const safety: string[] = []
      await render(
        <ChatOverlayHost>
          <MessageMenu
            {...menu({
              actions: ['react', 'copy', 'report'],
              onSafetyAction: action => {
                safety.push(action)
              }
            })}
          />
        </ChatOverlayHost>
      )
      await finish()
      await press('Report')
      await startExit()
      expect(safety).deep.equals([])
      await finish()
      expect(safety).deep.equals(['report'])
    })

    for (const platform of ['ios', 'android'] as const) {
      for (const change of [
        'permission',
        'target',
        'status',
        'unmount'
      ] as const)
        it(`cancels deferred ${platform} Reply after ${change}`, async function () {
          Object.defineProperty(Platform, 'OS', {
            configurable: true,
            value: platform
          })
          let replies = 0
          function Scene({
            changed = false
          }: {
            changed?: boolean
          }): React.ReactElement {
            const [open, setOpen] = useState(true)
            return (
              <ChatOverlayHost>
                <input aria-label="Native composer" />
                {open && !(changed && change === 'unmount') && (
                  <MessageMenu
                    {...menu({
                      message: message({
                        id:
                          changed && change === 'target'
                            ? 'msg_replaced'
                            : 'msg_1',
                        status:
                          changed && change === 'status' ? 'removed' : 'ok'
                      }),
                      actions:
                        changed && change === 'permission'
                          ? ['copy']
                          : ['reply', 'copy'],
                      onReply: () => {
                        replies += 1
                      },
                      onClose: () => {
                        setOpen(false)
                      }
                    })}
                  />
                )}
              </ChatOverlayHost>
            )
          }
          await render(<Scene />)
          await startEntrance()
          await press('Reply')
          await startExit()
          expect(replies).equals(0)
          await render(<Scene changed />)
          await finish()
          expect(replies).equals(0)
          expect(
            host!.querySelector('[data-testid="chat-message-spotlight"]')
          ).equals(null)
        })

      it(`uses the latest ${platform} Reply callback once after a successful handoff`, async function () {
        Object.defineProperty(Platform, 'OS', {
          configurable: true,
          value: platform
        })
        const calls: string[] = []
        function Scene({ revision }: { revision: string }): React.ReactElement {
          const [open, setOpen] = useState(true)
          return (
            <ChatOverlayHost>
              <input aria-label="Native composer" />
              {open && (
                <MessageMenu
                  {...menu({
                    onReply: () => {
                      calls.push(revision)
                    },
                    onClose: () => {
                      setOpen(false)
                    }
                  })}
                />
              )}
            </ChatOverlayHost>
          )
        }
        await render(<Scene revision="before" />)
        await startEntrance()
        const reply = button('Reply')
        await press('Reply')
        await startExit()
        await render(<Scene revision="current" />)
        await act(async () => {
          reply.click()
        })
        expect(calls).deep.equals([])
        await finish()
        expect(calls).deep.equals(['current'])
      })
    }

    it('keeps the exact filtered mobile set and focuses Reply synchronously through exit without restoring the trigger', async function () {
      let closed = 0
      function Scene(): React.ReactElement {
        const [open, setOpen] = useState(true)
        return (
          <ChatOverlayHost>
            <input aria-label="Composer" />
            <button aria-label="Trigger">Trigger</button>
            {open && (
              <MessageMenu
                {...menu({
                  onReply: () => {
                    document
                      .querySelector<HTMLElement>('[aria-label="Composer"]')!
                      .focus()
                  },
                  onClose: () => {
                    closed += 1
                    setOpen(false)
                  }
                })}
              />
            )}
          </ChatOverlayHost>
        )
      }
      const node = await render(<Scene />)
      for (const excluded of [
        'Forward',
        'Select',
        'Speak',
        'Info',
        'Edit',
        'Report'
      ])
        expect(
          [...node.querySelectorAll('[role="button"],button')].some(
            value => value.textContent === excluded
          )
        ).equals(false)
      await startEntrance()
      const reply = button('Reply')
      await act(async () => {
        reply.click()
        expect(document.activeElement?.getAttribute('aria-label')).equals(
          'Composer'
        )
      })
      // From the press itself, not from some frame of the exit.
      expect(
        node
          .querySelector('[aria-label="Composer"]')!
          .closest('[aria-hidden="true"]')
      ).equals(null)
      await startExit()
      expect(closed).equals(0)
      await finish()
      expect(closed).equals(1)
      expect(document.activeElement?.getAttribute('aria-label')).equals(
        'Composer'
      )
    })

    describe('desktop message menu opener ownership', function () {
      async function mountMenu(): Promise<{
        composer: HTMLTextAreaElement
        trigger: HTMLElement
        history: HTMLElement
        removeSource: () => void
      }> {
        Object.defineProperty(globalThis, 'matchMedia', {
          configurable: true,
          value: () => ({ matches: true })
        })
        let removeSource = (): void => {}
        function Scene(): React.ReactElement {
          const [anchor, setAnchor] = useState<unknown>(undefined)
          const [showSource, setShowSource] = useState(true)
          removeSource = () => {
            setShowSource(false)
          }
          return (
            <ChatOverlayHost>
              <textarea aria-label="Composer" defaultValue="Unsent draft" />
              <div aria-label="Reader">
                {showSource && (
                  <MessageBubble
                    {...bubble({
                      actions: ['reply', 'copy'],
                      onLongPress: (_message, target) => {
                        setAnchor(target)
                      }
                    })}
                  />
                )}
              </div>
              {anchor != null && (
                <MessageMenu
                  {...menu({
                    desktop: true,
                    anchor,
                    actions: ['reply', 'copy'],
                    onReply: () => {
                      document
                        .querySelector<HTMLElement>('[aria-label="Composer"]')!
                        .focus()
                    },
                    onClose: () => {
                      setAnchor(undefined)
                    }
                  })}
                />
              )}
            </ChatOverlayHost>
          )
        }
        const node = await render(<Scene />)
        const composer = node.querySelector<HTMLTextAreaElement>(
          '[aria-label="Composer"]'
        )!
        const history = node.querySelector<HTMLElement>(
          '[aria-label="Reader"]'
        )!
        history.scrollTop = 200
        return {
          composer,
          trigger: button('More message actions'),
          history,
          removeSource: () => {
            removeSource()
          }
        }
      }
      async function escapeMenu(): Promise<void> {
        await act(async () => {
          document.dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'Escape',
              bubbles: true,
              cancelable: true
            })
          )
          await new Promise(resolve => setTimeout(resolve, 25))
        })
      }
      for (const focusedTrigger of [false, true]) {
        it(`returns Escape to the actual More opener when trigger focus is ${String(focusedTrigger)}`, async function () {
          const { composer, trigger, history } = await mountMenu()
          await act(async () => {
            composer.focus()
            if (focusedTrigger) trigger.focus()
          })
          await press('More message actions')
          expect(trigger.closest('[aria-hidden="true"]')).not.equals(null)
          expect(document.activeElement).equals(button('Copy text'))
          await escapeMenu()
          expect(
            host!.querySelector('[aria-label="Message from Trea Turner"]')
          ).equals(null)
          expect(trigger.closest('[aria-hidden="true"]')).equals(null)
          expect(
            document.activeElement,
            'The actual More opener owns dismissal focus'
          ).equals(trigger)
          expect(composer.value).equals('Unsent draft')
          expect(history.scrollTop).equals(200)
        })
      }
      it('preserves an explicit later focus handoff to the composer', async function () {
        const { composer, trigger } = await mountMenu()
        await act(async () => {
          composer.focus()
        })
        await press('More message actions')
        await act(async () => {
          composer.focus()
        })
        await escapeMenu()
        expect(document.activeElement).equals(composer)
        expect(trigger.closest('[aria-hidden="true"]')).equals(null)
        expect(
          host!.querySelector('[aria-label="Message from Trea Turner"]')
        ).equals(null)
      })
      it('retires a disconnected More opener without focusing it', async function () {
        const { composer, trigger, removeSource } = await mountMenu()
        await act(async () => {
          composer.focus()
        })
        await press('More message actions')
        let focused = 0
        trigger.addEventListener('focus', () => {
          focused += 1
        })
        await act(async () => {
          removeSource()
          await new Promise(resolve => setTimeout(resolve, 25))
        })
        expect(trigger.isConnected).equals(false)
        expect(focused).equals(0)
        expect(
          host!.querySelector('[aria-label="Message from Trea Turner"]')
        ).equals(null)
      })
    })

    it('filters desktop More and revalidates permission changes while a copy promise is pending', async function () {
      let closed = 0
      let complete: (() => void) | undefined
      const anchor = document.createElement('button')
      document.body.append(anchor)
      const props = menu({
        desktop: true,
        anchor,
        actions: ['copy', 'unpin'],
        onCopy: async () => {
          await new Promise<void>(resolve => {
            complete = resolve
          })
        },
        onClose: () => {
          closed += 1
        }
      })
      await render(<MessageMenu {...props} />)
      expect(button('Copy text')).not.equals(undefined)
      expect(button('Unpin')).not.equals(undefined)
      expect(host!.querySelector('[aria-label="Reply"]')).equals(null)
      expect(host!.querySelector('[aria-label^="React with"]')).equals(null)
      await press('Copy text')
      await render(<MessageMenu {...props} actions={[]} />)
      expect(closed).equals(1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      complete?.()
      await Promise.resolve()
      expect(closed).equals(1)
    })

    it('saves and downloads photos as it closes, once, and takes no press in a hold', async function () {
      const calls: string[] = []
      const props = menu({
        actions: ['reply', 'copy', 'savePhotos', 'downloadPhotos', 'pin'],
        onSavePhotos: () => calls.push('save'),
        onDownloadPhotos: () => calls.push('download'),
        onClose: () => calls.push('closed')
      })
      await render(<MessageMenu {...props} />)
      await finish()
      const words = [
        ...host!.querySelectorAll<HTMLElement>(
          '[data-testid="chat-message-spotlight-panel"] [role="button"]'
        )
      ].map(node => node.textContent)
      expect(words).deep.equals([
        'Reply',
        'Copy',
        'Save to Photos',
        'Download',
        'Pin'
      ])
      await render(<MessageMenu {...props} held />)
      await press('Save to Photos')
      expect(calls).deep.equals([])
      await render(<MessageMenu {...props} />)
      await press('Save to Photos')
      await press('Save to Photos')
      expect(calls, 'at once').deep.equals(['save'])
      await finish()
      expect(calls).deep.equals(['save', 'closed'])
      calls.length = 0
      await render(<MessageMenu key="again" {...props} />)
      await finish()
      await press('Download')
      await finish()
      expect(calls).deep.equals(['download', 'closed'])
    })

    it('eases in the line of a photo that was not copied, and leaves Copy text its own', async function () {
      const anchor = document.createElement('button')
      document.body.append(anchor)
      stops.push(() => {
        anchor.remove()
      })
      stops.push(laidOutAsDrawn({ 'chat-message-copy-failed': 20 }))
      let refuses = true
      let closed = 0
      const props = menu({
        desktop: true,
        anchor,
        actions: ['copy', 'copyPhoto', 'downloadPhotos', 'pin'],
        onCopy: async () => {
          throw new Error('denied')
        },
        onCopyPhoto: async () => {
          if (refuses) throw new Error('denied')
        },
        onClose: () => {
          closed += 1
        }
      })
      await render(<MessageMenu {...props} />)
      const line = (): HTMLElement =>
        host!.querySelector<HTMLElement>(
          '[data-testid="chat-message-copy-failed"]'
        )!
      const start = performance.now()
      await press('Copy photo')
      const heights = await sample(
        () => parseFloat(line().style.height),
        320,
        start
      )
      expect(
        heights.some(({ value }) => value > 0.5 && value < 19.5),
        'it grows in'
      ).equals(true)
      expect(line().textContent).equals('Could not copy this photo.')
      await press('Copy text')
      await wait(320)
      expect(line().textContent).equals('Could not copy this message.')
      expect(closed).equals(0)
      refuses = false
      await press('Copy photo')
      expect(closed).equals(1)
      await render(
        <MessageMenu key="none" {...props} onCopyPhoto={undefined} />
      )
      await press('Copy photo')
      expect(line().textContent).equals('Could not copy this photo.')
    })

    it('defers the emoji picker until exit, runs permitted reactions and pin changes once, and confirms deletes', async function () {
      const calls: string[] = []
      const props = menu({
        onMoreEmoji: () => calls.push('more'),
        onReact: emoji => calls.push(emoji),
        onPin: value => calls.push(`pin:${String(value)}`),
        onDeleteForEveryone: () => calls.push('moderate')
      })
      let instance = 0
      const fresh = async (): Promise<void> => {
        await render(<MessageMenu key={++instance} {...props} />)
      }
      await fresh()
      await startEntrance()
      await press('More emoji')
      await startExit()
      expect(calls).deep.equals([])
      await finish()
      expect(calls).deep.equals(['more'])
      await fresh()
      await press('React with 👍')
      await press('React with 👍')
      expect(calls).deep.equals(['more', '👍'])
      await fresh()
      await press('Pin')
      expect(calls.at(-1)).equals('pin:true')
      await fresh()
      await press('Delete')
      expect(calls).not.contains('moderate')
      expect(document.activeElement?.textContent).contains('Cancel')
      await press('Delete')
      expect(calls.at(-1)).equals('moderate')
    })
  })

  describe('chat reduced transparency settings', function () {
    it('uses the readable shared fallback when the browser has no transparency preference API', function () {
      Reflect.deleteProperty(window, 'matchMedia')
      const values: boolean[] = []
      watchReducedTransparency(value => values.push(value))()
      expect(values).deep.equals([false])
    })
    it('observes browser changes and detaches its listener', function () {
      let changed: (() => void) | undefined
      let removed = 0
      const query = {
        matches: true,
        addEventListener: (_event: string, accept: () => void) => {
          changed = accept
        },
        removeEventListener: () => {
          removed += 1
        }
      }
      window.matchMedia = (() => query) as unknown as typeof window.matchMedia
      const values: boolean[] = []
      const stop = watchReducedTransparency(value => values.push(value))
      query.matches = false
      changed?.()
      stop()
      expect(values).deep.equals([true, false])
      expect(removed).equals(1)
    })

    it('lets live native settings win a delayed initial query and ignores completion after teardown', async function () {
      let initial: ((value: boolean) => void) | undefined
      let changed: ((value: boolean) => void) | undefined
      let removed = 0
      AccessibilityInfo.isReduceTransparencyEnabled = async () =>
        await new Promise<boolean>(resolve => {
          initial = resolve
        })
      Object.defineProperty(AccessibilityInfo, 'addEventListener', {
        configurable: true,
        writable: true,
        value: (event: string, accept: (value: boolean) => void) => {
          expect(event).equals('reduceTransparencyChanged')
          changed = accept
          return {
            remove: () => {
              removed += 1
            }
          }
        }
      })
      const values: boolean[] = []
      const stop = watchNativeTransparency(value => values.push(value))
      changed?.(true)
      initial?.(false)
      await Promise.resolve()
      stop()
      changed?.(false)
      expect(values).deep.equals([true])
      expect(removed).equals(1)
      const stopSecond = watchNativeTransparency(value => values.push(value))
      stopSecond()
      initial?.(false)
      await Promise.resolve()
      expect(values).deep.equals([true])
    })
  })
})
