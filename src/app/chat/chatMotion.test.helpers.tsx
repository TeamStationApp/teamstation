/* eslint-disable @typescript-eslint/unbound-method -- Kept to put them back. */
import { expect } from 'chai'
import { afterEach, beforeEach } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'

import type { ChatPin } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { fakeWindowSize } from '../../test/windowSize'
import { HeaderSlotProvider } from '../components/headerSlot'
import { useMotionPreference } from '../components/useMotionPreference'
import { ThemeProvider } from '../theme/ThemeContext'
import { ChatOverlayHost } from './ChatOverlayHost'
import { message, view } from './chatViews.test.helpers'
import {
  ConversationScreen,
  type ConversationScreenProps
} from './ConversationScreen'
import type { MessageView } from './engine/apply'
import type { ConversationView } from './engine/engine'
import type { ChatEngineListener } from './engine/store'
import type { ChatScreenEngine } from './screenEngine'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener

let root: Root | undefined
let host: HTMLElement | undefined
let restores: Array<() => void> = []

export const VIEWPORT = 844
export const HEADER = 48
/** Between two rows' tops. */
export const STEP = 100
/** What a page lays an element out at, where its words do not say. */
export const sizes: Record<string, number> = {}

type Laid = HTMLElement & {
  __reactLayoutHandler?: (event: unknown) => void
}
/** Reanimated's copy of a view playing its exit. */
export type Leaving = HTMLElement & {
  isDummy?: boolean
  seen?: number
  onanimationend?: (() => void) | null
}

/**
 * A step of the page: time passes, and each exit Reanimated plays ends once
 * its 120 ms are over, as a browser's would; jsdom plays no animation.
 */
export async function step(ms = 10): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
    for (const node of document.body.querySelectorAll<Leaving>('*')) {
      if (node.isDummy !== true) continue
      node.seen ??= Date.now()
      if (Date.now() - node.seen > 120) node.onanimationend?.()
    }
  })
}
/** A wait this long sees a motion out; a shorter one stops on its way. */
const SEES_OUT = 200
/** No more of a step counts: in the rest a busy machine drew nothing. */
const DRAWN = 40
/** What `read` says every 10 ms, for `ms` in which the machine kept drawing. */
export async function watch<T>(read: () => T, ms = 450): Promise<T[]> {
  const seen: T[] = []
  for (let passed = 0; passed < ms;) {
    const from = Date.now()
    seen.push(read())
    await step()
    const took = Date.now() - from
    passed += ms < SEES_OUT ? took : Math.min(took, DRAWN)
  }
  seen.push(read())
  return seen
}
/** The same until something holds, however long the machine takes over it. */
export async function watchUntil<T>(
  read: () => T,
  done: () => boolean
): Promise<T[]> {
  const seen: T[] = []
  const end = Date.now() + 20000
  while (!done()) {
    expect(Date.now(), 'it never came to rest').lessThan(end)
    seen.push(read())
    await step()
  }
  seen.push(read())
  return seen
}

export const all = (id: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)
]
export const find = (id: string): HTMLElement | undefined => all(id)[0]
export const get = (id: string): HTMLElement => {
  const node = find(id)
  expect(node, id).not.equals(undefined)
  return node!
}
export const labelled = (label: string): HTMLElement => {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"],button')
  ].find(
    button =>
      button.closest('[aria-hidden="true"]') == null &&
      (button.getAttribute('aria-label') === label ||
        button.textContent?.trim() === label)
  )
  expect(node, label).not.equals(undefined)
  return node!
}
export async function press(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
  })
  await step()
}
export async function layOut(node: HTMLElement, height: number): Promise<void> {
  await act(async () => {
    ;(node as Laid).__reactLayoutHandler!({
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
    })
  })
}

/** The box of the `Reveal` that holds a view: what grows and shrinks. */
export function reveal(node: Element): HTMLElement {
  let box: HTMLElement | null = node as HTMLElement
  while (box != null && !(box.style.height !== '' && box.style.opacity !== ''))
    box = box.parentElement
  expect(box, 'a Reveal around it').not.equals(null)
  return box!
}
/** The heights a box is drawn at that are neither none nor its own. */
export const partWay = (heights: string[]): number[] =>
  heights.filter(height => height.endsWith('px')).map(parseFloat)

/** No glass is made under a parent at opacity 0: iOS would never draw it. */
export function glassStandsClear(id: string): void {
  let node: HTMLElement | null = get(id)
  while (node != null) {
    expect(node.style.opacity, id).not.equals('0')
    node = node.parentElement
  }
}

export function put(
  target: object,
  key: string,
  descriptor: PropertyDescriptor
): void {
  const before = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, ...descriptor })
  restores.push(() => {
    if (before == null) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, before)
  })
}
export const platform = (os: 'ios' | 'android'): void => {
  put(Platform, 'OS', { value: os })
}

/** Lays every view out in the commit that draws it, as a page does. */
export function layPage(): void {
  const proto = window.HTMLElement.prototype
  put(proto, 'offsetParent', {
    get(this: HTMLElement) {
      return this.parentElement
    }
  })
  put(proto, 'offsetHeight', {
    get(this: HTMLElement) {
      const named = (
        Object.keys(sizes).length === 0
          ? []
          : [this, ...this.querySelectorAll<HTMLElement>('*')]
      )
        .map(node => sizes[node.dataset?.testid ?? ''])
        .find(size => size != null)
      return (
        named ??
        20 * Math.max(1, Math.ceil((this.textContent ?? '').length / 30))
      )
    }
  })
}

function Settle(): null {
  useMotionPreference(true)
  return null
}
export async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    restores.push(fakeWindowSize({ width: 390, height: VIEWPORT }))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <HeaderSlotProvider headerHeight={HEADER} onHandoff={() => {}}>
          <ChatOverlayHost>{element}</ChatOverlayHost>
        </HeaderSlotProvider>
      </ThemeProvider>
    )
  })
  await step()
}
/** Answers Reduce Motion as asked, and lets every view hear it. */
let settles = 0
export async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await render(<Settle key={settles++} />)
  await step()
}

/**
 * Before the shared hook empties the page: a `Modal` still up takes its own
 * place in the page away as it unmounts.
 */
export async function unmount(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
}

/** Empties the page around each case, with motion on. */
export function motionPage(): void {
  beforeEach(async () => {
    for (const id of Object.keys(sizes)) Reflect.deleteProperty(sizes, id)
    await prefer(false)
    layPage()
  })
  afterEach(async () => {
    await unmount()
    host?.remove()
    host = undefined
    for (const restore of restores.reverse()) restore()
    restores = []
    document.body.replaceChildren()
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  })
}

/** A conversation laid out as a browser would: every row a step below the last. */
export const pin = (id: string, day = 1): ChatPin => ({
  messageId: id,
  pinnedAt: `2027-04-0${day}T17:00:00Z`
})
export const posts = (count: number, from = 1): MessageView[] =>
  Array.from({ length: count }, (_, index) =>
    message({
      id: `msg_${from + index}`,
      seq: from + index,
      body: `Post ${from + index}`
    })
  )
export interface Chat {
  engine: ChatScreenEngine
  update: (next: Partial<ConversationView>) => Promise<void>
  props: Partial<ConversationScreenProps>
  show: (next?: Partial<ConversationScreenProps>) => Promise<void>
  place: (id: string) => number
  history: () => HTMLElement
  scrollTo: (top: number) => Promise<void>
  /** Room past the rows, and what the list's header takes above them. */
  extent: { more: number; header: number }
  /** The height of a row that differs from the others'. */
  heights: Record<string, number>
}
export function conversation(
  initial: Partial<ConversationView>,
  /** The real engine, and the messages its screen draws. */
  real?: { engine: ChatScreenEngine; drawn: () => MessageView[] }
): Chat {
  let shown = view({
    ...initial,
    conversation: {
      ...view().conversation,
      lastSeq: initial.messages?.at(-1)?.seq ?? 0
    },
    ownReadSeq: initial.messages?.at(-1)?.seq ?? 0
  })
  const listeners = new Set<ChatEngineListener>()
  const messages = (): MessageView[] => real?.drawn() ?? shown.messages
  const engine: ChatScreenEngine = real?.engine ?? {
    start: async () => 'ready',
    refresh: async () => [shown.conversation],
    conversations: () => [shown.conversation],
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    open: async () => shown,
    close: () => {},
    view: () => shown,
    loadEarlier: async () => shown,
    sendText: async () => undefined,
    attach: async () => undefined,
    react: async () => {},
    edit: async () => {},
    deleteMessage: async () => {},
    moderatorDelete: async () => {},
    report: async () => ({ id: 'crp_test', verified: true }),
    markRead: async () => {},
    typing: () => true,
    openAttachment: async () => new Uint8Array(),
    approvals: () => [],
    approve: async () => {},
    fillGrants: async () => 0,
    safetyNumber: async () => undefined
  }
  const extent = { more: 0, header: 0 }
  const heights: Record<string, number> = {}
  const heightOf = (id: string): number => heights[id] ?? STEP
  const tall = (upTo: readonly MessageView[]): number =>
    upTo.reduce((sum, { id }) => sum + heightOf(id), 0)
  const history = (): HTMLElement => get('chat-message-history')
  // Every rectangle read asks for these: found once, not by a search each time.
  const held: Record<string, HTMLElement | undefined> = {}
  const known = (id: string): HTMLElement | undefined => {
    if (held[id]?.isConnected !== true) held[id] = find(id)
    return held[id]
  }
  /** The list's own padding at one edge; none before it is drawn. */
  const padding = (edge: 'paddingTop' | 'paddingBottom'): number => {
    const inner = known('chat-message-history')?.firstElementChild
    const size = parseFloat((inner as HTMLElement | null)?.style[edge] ?? '')
    return Number.isFinite(size) ? size : 0
  }
  // A row carries 8 points above it, the first of them out of the padding.
  const top = (): number => padding('paddingTop') + 8 + extent.header

  const bottom = (): number => padding('paddingBottom')
  const content = (): number =>
    top() + tall(messages()) + extent.more + bottom()
  const shift = (): number =>
    Number(
      /translateY\((-?[\d.]+)px\)/.exec(
        known('chat-history-frame')?.style.transform ?? ''
      )?.[1] ?? 0
    )
  const rowTop = (id: string): number =>
    top() +
    tall(
      messages().slice(
        0,
        messages().findIndex(item => item.id === id)
      )
    )
  const proto = window.HTMLElement.prototype
  const box = (y: number, height: number): DOMRect =>
    new window.DOMRect(0, y, 360, height)
  put(proto, 'getBoundingClientRect', {
    value(this: HTMLElement) {
      const scroller = known('chat-message-history')
      const at = scroller?.scrollTop ?? 0
      if (this === scroller) return box(shift(), VIEWPORT)
      if (this === scroller?.firstElementChild)
        return box(shift() - at, content())
      const id = this.dataset?.testid ?? ''
      if (id === 'chat-viewport') return box(0, VIEWPORT)
      const contained = /^chat-(?:message-row|message-body|bubble)-(.+)$/.exec(
        id
      )
      const inside = this.firstElementChild as HTMLElement | null
      const held = /^chat-message-row-(.+)$/.exec(
        inside?.dataset?.testid ??
          (inside?.firstElementChild as HTMLElement | null)?.dataset?.testid ??
          ''
      )
      const row = contained?.[1] ?? held?.[1]
      if (row != null) return box(shift() + rowTop(row) - at, heightOf(row))
      return box(0, this.offsetHeight)
    }
  })
  for (const [key, read] of [
    ['clientHeight', () => VIEWPORT],
    ['scrollHeight', () => Math.max(VIEWPORT, content())],
    ['clientWidth', () => 360]
  ] as const)
    put(window.Element.prototype, key, {
      get(this: HTMLElement) {
        if (this === document.documentElement)
          return key === 'clientWidth' ? 390 : VIEWPORT
        return this.dataset?.testid === 'chat-message-history' ? read() : 0
      }
    })
  put(window.Element.prototype, 'scroll', {
    value(this: HTMLElement, options: ScrollToOptions) {
      this.scrollTop = Math.min(
        Math.max(0, options.top ?? 0),
        Math.max(0, content() - VIEWPORT)
      )
    }
  })
  const chat: Chat = {
    engine,
    extent,
    heights,
    history,
    props: {},
    place: id => shift() + rowTop(id) - history().scrollTop,
    update: async next => {
      await act(async () => {
        shown = { ...shown, ...next }
        for (const listener of listeners)
          listener({ type: 'conversation', conversationId: 'cnv_1' })
      })
    },
    show: async (next = {}) => {
      chat.props = { ...chat.props, ...next }
      await render(
        <ConversationScreen
          engine={engine}
          userId={userIdOfGumbo(1)}
          conversationId="cnv_1"
          onMembers={() => {}}
          swipe={false}
          files={{
            PICK_SOURCES: ['files'],
            pickFiles: async () => [],
            bytesUri: async () => 'blob:photo',
            releaseUri: async () => {},
            saveFile: async () => {}
          }}
          {...chat.props}
        />
      )
    },
    scrollTo: async at => {
      await act(async () => {
        history().dispatchEvent(
          new window.WheelEvent('wheel', { bubbles: true, deltaY: -1 })
        )
        history().scrollTop = at
        history().dispatchEvent(new window.Event('scroll', { bubbles: true }))
      })
      await step(20)
    }
  }
  return chat
}
/** The page and its band measured, and the reader at a first position. */
export async function open(chat: Chat): Promise<void> {
  await chat.show()
  // A browser keeps the offset within the content.
  let offset = chat.history().scrollTop
  Object.defineProperty(chat.history(), 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      offset = Math.min(offset, Math.max(0, this.scrollHeight - VIEWPORT))
      return offset
    },
    set(this: HTMLElement, next: number) {
      offset = Math.min(
        Math.max(0, next),
        Math.max(0, this.scrollHeight - VIEWPORT)
      )
    }
  })
  await layOut(chat.history(), VIEWPORT)
  await layOut(chat.history().firstElementChild as HTMLElement, 5000)
  if (find('chat-pinned-content') != null)
    await layOut(get('chat-pinned-content'), 56)
  await watch(() => undefined, 350)
}
