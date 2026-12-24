import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { userIdOfGumbo } from '../../common/userId'
import { fakeWindowSize } from '../../test/windowSize'
import { HeaderSlotProvider } from '../components/headerSlot'
import { ThemeProvider } from '../theme/ThemeContext'
import type { ChatHistoryHandle } from './chatHistoryListTypes'
import { ChatOverlayHost } from './ChatOverlayHost'
import { message, view } from './chatViews.test.helpers'
import { ChatDraftOwner, newChatWorkspaceState } from './chatWorkspaceModel'
import {
  ConversationScreen,
  JUMP_SCROLL_START_MAX_MS
} from './ConversationScreen'
import type { MessageView } from './engine/apply'
import type { ConversationView } from './engine/engine'
import type { ChatEngineListener } from './engine/store'
import type { ChatScreenEngine } from './screenEngine'

/**
 * The virtualized history in a browser layout: every message row is the
 * list's estimated 64px plus an 8px gap, the content starts below the
 * measured header clearance, and the viewport is 844px tall.
 */
const ROW = 64
/** What a row carries above it, the first from the content's own padding. */
const GAP = 8
const STEP = ROW + GAP

const TOP = 64
const VIEWPORT = 844

let root: Root | undefined
let host: HTMLElement | undefined
const stops: Array<() => void> = []
const wait = async (ms = 30): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
afterEach(async function () {
  if (root != null)
    await act(async () => {
      root!.unmount()
    })
  root = undefined
  host?.remove()
  host = undefined
  for (const stop of stops.splice(0).reverse()) stop()
})

function rect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 360,
    width: 360,
    height,
    toJSON: () => ({})
  }
}

/** The history, kept once found: every rectangle read asks for it again. */
function historyNode(): () => HTMLElement | null {
  let found: HTMLElement | null = null
  return () => {
    if (found?.isConnected !== true)
      found = document.querySelector('[data-testid="chat-message-history"]')
    return found
  }
}

/**
 * Lay out the history as a browser would: each row at its place in the
 * current message order, the content and the viewport around it. Rows the
 * window has not mounted have no element at all.
 */
function browserLayout(order: () => string[]): {
  scrollTop: () => number
  rowTop: (id: string) => number
  header: { height: number }
} {
  const header = { height: 0 }
  const history = historyNode()
  const scrollTop = (): number => history()?.scrollTop ?? 0
  // The content's top padding clears the measured header and pin band.
  const top = (): number => {
    const padding = Number.parseFloat(
      (history()?.firstElementChild as HTMLElement | null)?.style.paddingTop ??
        ''
    )
    return Number.isFinite(padding) ? padding + GAP : TOP
  }
  const rowTop = (id: string): number =>
    top() + header.height + order().indexOf(id) * STEP
  const place = (node: HTMLElement): DOMRect | undefined => {
    // The list's container around a row holds the gap above it.
    const inside = node.firstElementChild as HTMLElement | null
    const child =
      inside?.dataset?.testid ??
      (inside?.firstElementChild as HTMLElement | null)?.dataset?.testid
    const contained = /^chat-message-row-(.+)$/.exec(child ?? '')
    if (contained != null && order().includes(contained[1])) {
      return rect(rowTop(contained[1]) - GAP - scrollTop(), STEP)
    }
    const id = node.dataset?.testid
    if (id == null) return undefined
    if (id === 'chat-viewport' || id === 'chat-message-history')
      return rect(0, VIEWPORT)
    const row = /^chat-(?:message-row|message-body|bubble)-(.+)$/.exec(id)
    if (row != null && order().includes(row[1]))
      return rect(rowTop(row[1]) - scrollTop(), ROW)
    return undefined
  }
  const content = (): number =>
    top() + header.height + order().length * STEP + 200
  const bounds = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'getBoundingClientRect'
  )
  const original = Reflect.get(HTMLElement.prototype, 'getBoundingClientRect')
  HTMLElement.prototype.getBoundingClientRect = function (
    this: HTMLElement
  ): DOMRect {
    if (this === history()?.firstElementChild)
      return rect(-scrollTop(), content())
    return place(this) ?? original.call(this)
  }
  stops.push(() => {
    if (bounds == null)
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    else
      Object.defineProperty(
        HTMLElement.prototype,
        'getBoundingClientRect',
        bounds
      )
  })
  // React Native Web measures a row within the content from its offsets.
  const measured = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'measureLayout'
  )
  Object.defineProperty(HTMLElement.prototype, 'measureLayout', {
    configurable: true,
    set(this: HTMLElement & { rnwMeasureLayout?: unknown }, value: unknown) {
      this.rnwMeasureLayout = value
    },
    get(this: HTMLElement & { rnwMeasureLayout?: unknown }) {
      const id = /^chat-(?:message-row|message-body|bubble)-(.+)$/.exec(
        this.dataset?.testid ?? ''
      )
      if (id == null || !order().includes(id[1])) return this.rnwMeasureLayout
      return (
        _relative: unknown,
        success: (x: number, y: number, width: number, height: number) => void
      ) => {
        success(0, rowTop(id[1]), 360, ROW)
      }
    }
  })
  stops.push(() => {
    if (measured == null)
      Reflect.deleteProperty(HTMLElement.prototype, 'measureLayout')
    else Object.defineProperty(HTMLElement.prototype, 'measureLayout', measured)
  })
  return { scrollTop, rowTop, header }
}

function fixture(initial: ConversationView): {
  engine: ChatScreenEngine
  readonly shown: ConversationView
  readonly reactions: string[]
  setLoad: (work: () => Promise<ConversationView>) => void
  update: (next: ConversationView) => void
} {
  let shown = initial
  const reactions: string[] = []
  let load = async (): Promise<ConversationView> => shown
  const listeners = new Set<ChatEngineListener>()
  const engine: ChatScreenEngine = {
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
    loadEarlier: async () => {
      shown = await load()
      for (const listener of listeners)
        listener({ type: 'conversation', conversationId: 'cnv_1' })
      return shown
    },
    sendText: async () => undefined,
    attach: async () => undefined,
    react: async (_conversation, messageId, emoji, remove) => {
      reactions.push(`${messageId} ${emoji} ${String(remove)}`)
    },
    edit: async () => {},
    deleteMessage: async () => {},
    moderatorDelete: async () => {},
    report: async () => ({ id: 'crp_test', verified: true }),
    markRead: async () => {},
    typing: () => true,
    openAttachment: async () => new Uint8Array([1]),
    approvals: () => [],
    approve: async () => {},
    fillGrants: async () => 0,
    safetyNumber: async () => undefined
  }
  return {
    engine,
    get shown() {
      return shown
    },
    reactions,
    setLoad: work => {
      load = work
    },
    update: next => {
      shown = next
      for (const listener of listeners)
        listener({ type: 'conversation', conversationId: 'cnv_1' })
    }
  }
}

const files = {
  PICK_SOURCES: [],
  pickFiles: async () => [],
  bytesUri: async () => 'data:image/jpeg;base64,AA==',
  releaseUri: async () => {},
  saveFile: async () => {}
}

function history(count: number, first = 100): MessageView[] {
  return Array.from({ length: count }, (_, index) =>
    message({
      id: `msg_${first + index}`,
      seq: first + index,
      body: `Practice note ${first + index}`
    })
  )
}

async function render(
  engine: ChatScreenEngine,
  owner: ChatDraftOwner,
  conversationId: string | null = 'cnv_1'
): Promise<HTMLElement> {
  if (root == null) {
    stops.push(fakeWindowSize({ width: 390, height: VIEWPORT }))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <HeaderSlotProvider headerHeight={48} onHandoff={() => {}}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <ChatOverlayHost>
              {/* No conversation: another route, such as its Info page. */}
              {conversationId != null && (
                <ConversationScreen
                  key={conversationId}
                  engine={engine}
                  userId={userIdOfGumbo(1)}
                  conversationId={conversationId}
                  onMembers={() => {}}
                  draftOwner={owner}
                  onDraftChange={next => {
                    owner.write(conversationId, next)
                  }}
                  draft={owner.draft(conversationId)}
                  files={files}
                />
              )}
            </ChatOverlayHost>
          </GestureHandlerRootView>
        </HeaderSlotProvider>
      </ThemeProvider>
    )
    await wait()
  })
  return host!
}

function scroller(): HTMLElement {
  return host!.querySelector<HTMLElement>(
    '[data-testid="chat-message-history"]'
  )!
}

/** A browser scroll element whose extent follows the laid-out history. */
function scrollExtent(order: () => string[]): number[] {
  const node = scroller()
  const moves: number[] = []
  Object.defineProperties(node, {
    clientHeight: { configurable: true, value: VIEWPORT },
    clientWidth: { configurable: true, value: 360 },
    scrollHeight: {
      configurable: true,
      get: () => TOP + order().length * STEP + 200
    },
    scrollWidth: { configurable: true, value: 360 }
  })
  node.scroll = options => {
    const top = (options as ScrollToOptions).top ?? 0
    moves.push(top)
    node.scrollTop = Math.max(
      0,
      Math.min(top, node.scrollHeight - node.clientHeight)
    )
    node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
  }
  return moves
}

async function userScroll(offset: number): Promise<void> {
  const node = scroller()
  await act(async () => {
    node.dispatchEvent(
      new window.WheelEvent('wheel', {
        bubbles: true,
        deltaY: offset - node.scrollTop
      })
    )
    node.scrollTop = offset
    node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    await wait(150)
  })
}

/** Each act scope commits what the screen scheduled, as a browser would. */
async function settle(done: () => boolean): Promise<void> {
  // Bounded generously: a loaded machine delays layout and measurement work.
  for (let tick = 0; tick < 600 && !done(); tick += 1)
    await act(async () => {
      await wait(20)
    })
}

const mounted = (): string[] =>
  [
    ...host!.querySelectorAll<HTMLElement>('[data-testid^="chat-message-row-"]')
  ].map(node => node.dataset.testid!.slice('chat-message-row-'.length))

function topZero(): ChatDraftOwner {
  const workspace = newChatWorkspaceState()
  workspace.drafts.set('cnv_1', {
    text: '',
    picked: [],
    hasScrollPosition: true,
    scrollOffset: 0,
    followNewest: false
  })
  return new ChatDraftOwner(workspace)
}

describe('virtualized chat message history', function () {
  it('mounts only the rows near the reading band and mounts again the rows a reader returns to', async function () {
    const state = fixture(
      view({
        messages: history(80).map(item =>
          item.id === 'msg_179'
            ? {
                ...item,
                reactions: [
                  { emoji: '👍', userIds: [userIdOfGumbo(2)], mine: false }
                ]
              }
            : item
        ),
        // After the last message: the notice follows the virtualized rows.
        safetyChanges: [
          {
            userId: userIdOfGumbo(2),
            name: 'Hank C',
            seq: 180,
            at: Date.parse('2027-04-02T00:00:00.000Z')
          }
        ]
      })
    )
    const order = (): string[] => state.shown.messages.map(item => item.id)
    browserLayout(order)
    await render(state.engine, topZero())
    scrollExtent(order)
    const first = mounted()
    expect(first).includes('msg_100')
    expect(first).not.includes('msg_179')
    expect(first.length, 'Only a window of the 80 rows').lessThan(40)
    const end = TOP + 80 * STEP + 200 - VIEWPORT
    await userScroll(end)
    expect(mounted()).includes('msg_179')
    expect(mounted(), 'The first row left the window').not.includes('msg_100')
    expect(
      host!.querySelector('[data-testid="chat-bubble-msg_179"]'),
      'Mounted rows keep their public bubble'
    ).not.equals(null)
    expect(host!.textContent).contains('Hank C’s safety words changed')
    // A mounted row still offers every action, here the emoji picker.
    await act(async () => {
      host!
        .querySelector<HTMLElement>(
          '[data-testid="chat-message-row-msg_179"] [aria-label="Send an emoji"]'
        )!
        .click()
      await wait()
    })
    expect(host!.querySelector('[aria-label="Emoji"]')).not.equals(null)
    await act(async () => {
      ;[
        ...host!.querySelectorAll<HTMLElement>(
          '[data-testid="chat-message-row-msg_179"] [role="button"]'
        )
      ]
        .find(node => node.textContent === '👍 1')!
        .click()
      await wait()
    })
    expect(state.reactions).deep.equals(['msg_179 👍 false'])
    await userScroll(0)
    expect(mounted()).includes('msg_100')
    expect(mounted()).not.includes('msg_179')
  })

  it('counts an unmounted target below the band and never consumes a target the window did not mount', async function () {
    const messages = history(80).map(item =>
      item.id === 'msg_100' || item.id === 'msg_140' || item.id === 'msg_178'
        ? { ...item, mentions: [userIdOfGumbo(1)] }
        : item
    )
    const state = fixture(
      view({
        conversation: { ...view().conversation, lastSeq: 179 },
        ownReadSeq: 99,
        // A cached row before the visible frontier is never laid out.
        historyBefore: 101,
        messages
      })
    )
    const order = (): string[] =>
      state.shown.messages.filter(item => item.seq >= 101).map(item => item.id)
    browserLayout(order)
    const owner = topZero()
    await render(state.engine, owner)
    scrollExtent(order)
    await userScroll(0)
    expect(mounted()).not.includes('msg_140')
    expect(mounted()).not.includes('msg_178')
    expect(
      host!.querySelector('[data-testid="chat-attention-count"]')?.textContent,
      'Both unmounted targets wait below the reading band'
    ).equals('2')
    // A manual scroll straight past one target: it never mounted.
    await userScroll(TOP + 80 * STEP + 200 - VIEWPORT)
    expect(mounted()).not.includes('msg_140')
    expect(mounted()).includes('msg_178')
    await settle(() => owner.attention('cnv_1')!.seen.has('msg_178'))
    expect(
      owner.attention('cnv_1')!.seen.has('msg_140'),
      'An unmounted row is never viewed'
    ).equals(false)
    expect(
      owner.attention('cnv_1')!.seen.has('msg_178'),
      'The mounted target in the band is viewed'
    ).equals(true)
    await userScroll(0)
    expect(
      host!.querySelector('[data-testid="chat-attention-count"]')?.textContent,
      'The skipped target is still pending below'
    ).equals('1')
  })

  it('mounts a pinned target before measuring and lands it below the overlays', async function () {
    const state = fixture(
      view({
        messages: history(80),
        pins: [{ messageId: 'msg_170', pinnedAt: '2027-04-01T17:00:00.000Z' }]
      })
    )
    const order = (): string[] => state.shown.messages.map(item => item.id)
    const layout = browserLayout(order)
    await render(state.engine, topZero())
    const moves = scrollExtent(order)
    await userScroll(0)
    expect(mounted()).not.includes('msg_170')
    let mountedAtTop = false
    const observer = new MutationObserver(() => {
      if (mounted().includes('msg_170') && scroller().scrollTop === 0)
        mountedAtTop = true
    })
    observer.observe(host!, { childList: true, subtree: true })
    stops.push(() => {
      observer.disconnect()
    })
    await act(async () => {
      host!
        .querySelector<HTMLElement>('[data-testid="chat-pinned-summary"]')!
        .click()
      await wait()
    })
    await settle(() => moves.length > 0)
    expect(mountedAtTop, 'The target mounted before the reader moved').equals(
      true
    )
    expect(moves.length).greaterThan(0)
    const landed = layout.rowTop('msg_170') - scroller().scrollTop
    expect(landed, 'The target sits below the header and pins').greaterThan(48)
    expect(landed).lessThan(VIEWPORT / 2)
    expect(
      host!.querySelector('[data-testid="chat-history-jump-retry"]')
    ).equals(null)
  })

  it('jumps to a message however long the app is busy drawing it', async function () {
    const state = fixture(
      view({
        messages: history(80),
        pins: [{ messageId: 'msg_170', pinnedAt: '2027-04-01T17:00:00.000Z' }]
      })
    )
    const order = (): string[] => state.shown.messages.map(item => item.id)
    browserLayout(order)
    await render(state.engine, topZero())
    const moves = scrollExtent(order)
    await userScroll(0)
    expect(mounted()).not.includes('msg_170')
    // Every look at the clock finds the time it had for the row gone by.
    const clock = Date.now
    let late = 0
    Date.now = () => clock() + (late += 2500)
    try {
      await act(async () => {
        host!
          .querySelector<HTMLElement>('[data-testid="chat-pinned-summary"]')!
          .click()
        await wait()
      })
      await settle(() => moves.length > 0)
    } finally {
      Date.now = clock
    }
    expect(moves.length, 'it goes there').greaterThan(0)
    expect(
      host!.querySelector('[data-testid="chat-history-jump-retry"]')
    ).equals(null)
  })

  it('keeps the reader on the same row when an earlier page arrives above the window', async function () {
    const state = fixture(
      view({ messages: history(40, 200), hasEarlier: true, historyBefore: 200 })
    )
    state.setLoad(async () => ({
      ...state.shown,
      messages: [...history(20, 180), ...state.shown.messages],
      hasEarlier: false,
      historyBefore: 180
    }))
    const order = (): string[] => state.shown.messages.map(item => item.id)
    const layout = browserLayout(order)
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: 600,
      followNewest: false,
      scrollAnchor: { id: 'msg_215', relativeY: 200 }
    })
    await render(state.engine, new ChatDraftOwner(workspace))
    scrollExtent(order)
    const content = scroller().firstElementChild as HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    const contentLayout = async (): Promise<void> => {
      await act(async () => {
        content.__reactLayoutHandler({
          nativeEvent: {
            layout: {
              x: 0,
              y: 0,
              width: 360,
              height: TOP + order().length * STEP + 200
            }
          }
        })
        await wait(60)
      })
    }
    // The earlier-page control above the rows is part of the list's header.
    const control = [
      ...host!.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => node.textContent === 'Load earlier messages')!
    expect(control).not.equals(undefined)
    const headerNode = host!.querySelector(
      '[data-testid="chat-history-header"]'
    )
    const headerLayout = async (height: number): Promise<void> => {
      layout.header.height = height
      await act(async () => {
        ;(
          headerNode as HTMLElement & {
            __reactLayoutHandler: (event: unknown) => void
          }
        ).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
        })
        await wait()
      })
    }
    await headerLayout(48)
    await contentLayout()
    const reading = layout.rowTop('msg_215') - scroller().scrollTop
    expect(reading, 'The saved row-relative anchor is restored').equals(200)
    await act(async () => {
      ;[...host!.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(node => node.textContent === 'Load earlier messages')!
        .click()
      await wait(60)
    })
    expect(state.shown.messages).length(60)
    await headerLayout(0)
    await contentLayout()
    expect(
      layout.rowTop('msg_215') - scroller().scrollTop,
      'The reader did not move'
    ).equals(reading)
    expect(mounted()).includes('msg_215')
  })

  it('keeps the selected message mounted while its actions are open, wherever the reader scrolls', async function () {
    // A touch screen: the selected bubble lifts into the spotlight.
    const media = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false })
    })
    stops.push(() => {
      if (media == null) Reflect.deleteProperty(globalThis, 'matchMedia')
      else Object.defineProperty(globalThis, 'matchMedia', media)
    })
    const state = fixture(view({ messages: history(80) }))
    const order = (): string[] => state.shown.messages.map(item => item.id)
    browserLayout(order)
    await render(state.engine, topZero())
    scrollExtent(order)
    const row = host!.querySelector<HTMLElement>(
      '[data-testid="chat-message-row-msg_101"]'
    )!
    await act(async () => {
      row
        .querySelector<HTMLElement>('[aria-label="More message actions"]')!
        .click()
      await wait()
    })
    await settle(
      () =>
        document.querySelector('[data-testid="chat-message-spotlight"]') != null
    )
    expect(
      document.querySelector('[data-testid="chat-message-spotlight"]')
    ).not.equals(null)
    const end = TOP + 80 * STEP + 200 - VIEWPORT
    await act(async () => {
      scroller().scrollTop = end
      scroller().dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(120)
    })
    expect(mounted()).includes('msg_179')
    expect(mounted(), 'The spotlight source stays mounted off screen').includes(
      'msg_101'
    )
    expect(mounted()).not.includes('msg_102')
    await act(async () => {
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true
        })
      )
      await wait()
    })
    await settle(
      () =>
        document.querySelector('[data-testid="chat-message-spotlight"]') == null
    )
    expect(
      document.querySelector('[data-testid="chat-message-spotlight"]')
    ).equals(null)
    await userScroll(end - 10)
    expect(mounted(), 'Released once its actions close').not.includes('msg_101')
  })

  it('restores a saved row-relative anchor whose row starts outside the rendered window', async function () {
    const state = fixture(view({ messages: history(80) }))
    const order = (): string[] => state.shown.messages.map(item => item.id)
    const layout = browserLayout(order)
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: 5000,
      followNewest: false,
      scrollAnchor: { id: 'msg_170', relativeY: 120 }
    })
    await render(state.engine, new ChatDraftOwner(workspace))
    const moves = scrollExtent(order)
    expect(mounted()).not.includes('msg_170')
    await act(async () => {
      ;(
        scroller() as HTMLElement & {
          __reactLayoutHandler: (event: unknown) => void
        }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 360, height: VIEWPORT } }
      })
      await wait()
    })
    await settle(() => mounted().includes('msg_170'))
    expect(moves.length).greaterThan(0)
    expect(mounted()).includes('msg_170')
    expect(layout.rowTop('msg_170') - scroller().scrollTop).equals(120)
  })
})

/**
 * A browser lays a virtualized row where the list's container puts it (its
 * `top` within the item area) at the row's own height. Rows of the earlier
 * page are taller than the list's estimate, so the list learns their sizes
 * only as they mount and measure.
 */
function listLayout(heights: Map<string, number>): {
  readerTop: (id: string) => number | undefined
} {
  const history = historyNode()
  const scrollTop = (): number => history()?.scrollTop ?? 0
  /** The row within its container, below the gap it carries above it. */
  const rowIn = (container: Element): HTMLElement | null =>
    (container.firstElementChild?.firstElementChild as HTMLElement | null) ??
    null

  const containerOf = (node: Element): HTMLElement | null => {
    for (let at: Element | null = node; at != null; at = at.parentElement) {
      const row = /^chat-message-row-(.+)$/.exec(
        rowIn(at)?.dataset?.testid ?? ''
      )
      if (row != null && (at as HTMLElement).style.top !== '')
        return at as HTMLElement
    }
    return null
  }
  const idOf = (container: HTMLElement): string =>
    rowIn(container)!.dataset.testid!.slice('chat-message-row-'.length)
  const contentTop = (container: HTMLElement): number =>
    TOP - GAP + Number.parseFloat(container.style.top)
  const rowTop = (container: HTMLElement): number => contentTop(container) + GAP
  const bounds = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'getBoundingClientRect'
  )
  const original = Reflect.get(HTMLElement.prototype, 'getBoundingClientRect')
  HTMLElement.prototype.getBoundingClientRect = function (
    this: HTMLElement
  ): DOMRect {
    const id = this.dataset?.testid
    if (id === 'chat-viewport' || id === 'chat-message-history')
      return rect(0, VIEWPORT)
    const container = containerOf(this)
    if (container == null) return original.call(this)
    const height = heights.get(idOf(container)) ?? ROW
    return container === this
      ? rect(contentTop(container) - scrollTop(), height + GAP)
      : rect(rowTop(container) - scrollTop(), height)
  }
  stops.push(() => {
    if (bounds == null)
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    else
      Object.defineProperty(
        HTMLElement.prototype,
        'getBoundingClientRect',
        bounds
      )
  })
  const measured = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'measureLayout'
  )
  Object.defineProperty(HTMLElement.prototype, 'measureLayout', {
    configurable: true,
    set(this: HTMLElement & { rnwMeasureLayout?: unknown }, value: unknown) {
      this.rnwMeasureLayout = value
    },
    get(this: HTMLElement & { rnwMeasureLayout?: unknown }) {
      const container = containerOf(this)
      if (container == null) return this.rnwMeasureLayout
      return (
        _relative: unknown,
        success: (x: number, y: number, width: number, height: number) => void
      ) => {
        success(0, rowTop(container), 360, heights.get(idOf(container)) ?? ROW)
      }
    }
  })
  stops.push(() => {
    if (measured == null)
      Reflect.deleteProperty(HTMLElement.prototype, 'measureLayout')
    else Object.defineProperty(HTMLElement.prototype, 'measureLayout', measured)
  })
  return {
    readerTop: id => {
      const row = document.querySelector(
        `[data-testid="chat-message-row-${id}"]`
      )
      const container = row == null ? null : containerOf(row)
      return container == null ? undefined : rowTop(container) - scrollTop()
    }
  }
}

/**
 * Holds the wall clock still until the returned release. Legend List keeps
 * the reader's row as its anchor for 300ms of wall time after the data
 * changes, and compensates the rows that measure above it meanwhile. A
 * browser measures a new page's rows a frame or two after it lands; a test
 * machine under load can spend longer than that between two steps of the
 * test, and the list then anchors on another row. Timers still run.
 */
function holdClock(): () => void {
  const now = Date.now
  const at = now()
  Date.now = () => at
  const release = (): void => {
    Date.now = now
  }
  stops.push(release)
  return release
}

describe('virtualized earlier pages in a browser layout', function () {
  async function earlierPage(
    scrollBeforeSize: boolean,
    reader = { id: 'msg_210', relativeY: 120, offset: 600 }
  ): Promise<void> {
    const heights = new Map<string, number>()
    for (const item of history(20, 180)) heights.set(item.id, 150)
    const state = fixture(
      view({ messages: history(40, 200), hasEarlier: true, historyBefore: 200 })
    )
    let release: (() => void) | undefined
    state.setLoad(
      async () =>
        await new Promise<ConversationView>(resolve => {
          release = () => {
            resolve({
              ...state.shown,
              messages: [...history(20, 180), ...state.shown.messages],
              hasEarlier: true,
              historyBefore: 180
            })
          }
        })
    )
    const layout = listLayout(heights)
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: reader.offset,
      followNewest: false,
      scrollAnchor: { id: reader.id, relativeY: reader.relativeY }
    })
    await render(state.engine, new ChatDraftOwner(workspace))
    const node = scroller()
    // The content grows by the page's actual rows once they are laid out.
    const extent = (): number =>
      TOP +
      state.shown.messages.reduce(
        (total, item) => total + (heights.get(item.id) ?? ROW) + 8,
        0
      ) +
      400
    Object.defineProperties(node, {
      clientHeight: { configurable: true, value: VIEWPORT },
      clientWidth: { configurable: true, value: 360 },
      scrollHeight: { configurable: true, get: extent },
      scrollWidth: { configurable: true, value: 360 }
    })
    node.scroll = options => {
      node.scrollTop = (options as ScrollToOptions).top ?? 0
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    }
    const content = node.firstElementChild as HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    const contentLayout = async (): Promise<void> => {
      await act(async () => {
        content.__reactLayoutHandler({
          nativeEvent: {
            layout: { x: 0, y: 0, width: 360, height: extent() }
          }
        })
        await wait(60)
      })
    }
    await contentLayout()
    await settle(() => layout.readerTop(reader.id) === reader.relativeY)
    const reading = layout.readerTop(reader.id)
    expect(reading, 'The saved reader is restored').equals(reader.relativeY)
    // Every position the reader is shown at, at every scroll the list makes.
    const shown: Array<number | undefined> = []
    node.addEventListener('scroll', () => {
      shown.push(layout.readerTop(reader.id))
    })
    await act(async () => {
      ;[...host!.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(item => item.textContent === 'Load earlier messages')!
        .click()
      await wait()
    })
    expect(release, 'The page request is outstanding').not.equals(undefined)
    // From the page landing on, as long as its rows may still measure; a
    // person's own scroll is timed by the real clock.
    const clock = holdClock()
    await act(async () => {
      release!()
      await wait(0)
    })
    expect(
      layout.readerTop(reader.id),
      'The page lands with the reader in place'
    ).equals(reading)
    if (scrollBeforeSize) {
      clock()
      await act(async () => {
        node.dispatchEvent(
          new window.WheelEvent('wheel', { bubbles: true, deltaY: -50 })
        )
        node.scrollTop -= 50
        node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
        await wait(150)
      })
      const chosen = node.scrollTop
      // The content size notification arrives after the person's scroll.
      await contentLayout()
      await act(async () => {
        await wait(300)
      })
      expect(
        node.scrollTop,
        'No late correction replaces the person’s own scroll'
      ).equals(chosen)
      return
    }
    // The browser's content size notification and the new rows' sizes arrive
    // after the page; the reader must not move for either.
    await contentLayout()
    // Rows above measure across frames; a busy machine delays those frames.
    await settle(() => layout.readerTop(reader.id) === reading)
    await act(async () => {
      await wait(300)
    })
    expect(layout.readerTop(reader.id)).equals(reading)
    expect(
      shown.filter(top => top !== undefined && top !== reading),
      'No frame shows the reader elsewhere'
    ).deep.equals([])
    expect(mounted()).includes(reader.id)
  }

  it('keeps the reader row in place while the earlier page measures', async function () {
    await earlierPage(false)
  })

  it('drops a late correction once the person scrolls', async function () {
    await earlierPage(true)
  })

  it('keeps a reader at the top while the page rows above it measure taller than estimated', async function () {
    // The earlier control is in view: the new rows mount just above the
    // held reader and report their real, taller sizes after the page lands.
    await earlierPage(false, { id: 'msg_200', relativeY: TOP, offset: 0 })
  })
})

describe('virtualized reader saved under the floating pin band', function () {
  const pinned = {
    messageId: 'msg_170',
    pinnedAt: '2027-04-01T17:00:00.000Z'
  }
  type Layout = ReturnType<typeof browserLayout>
  async function handle(testId: string, height: number): Promise<void> {
    const node = host!.querySelector<
      HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    >(`[data-testid="${testId}"]`)
    expect(node, testId).not.equals(null)
    await act(async () => {
      node!.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
      })
      await wait(60)
    })
  }
  /** A browser lays out a (re)opened history, then its floating pin band. */
  async function open(
    state: ReturnType<typeof fixture>,
    owner: ChatDraftOwner,
    conversationId = 'cnv_1'
  ): Promise<void> {
    await render(state.engine, owner, conversationId)
    scrollExtent(() => state.shown.messages.map(item => item.id))
    await act(async () => {
      ;(
        scroller().firstElementChild as HTMLElement & {
          __reactLayoutHandler: (event: unknown) => void
        }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 6000 } }
      })
      await wait(60)
    })
    await steady()
    // The browser's scroll event acknowledges the restoration before the
    // band has measured, as it can on a busy machine.
    await act(async () => {
      scroller().dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(150)
    })
    if (state.shown.pins != null && state.shown.pins.length > 0)
      await handle('chat-pinned-content', 50)
    await steady()
  }
  /** Until the history has not moved for 300ms: restorations have run. */
  async function steady(): Promise<void> {
    let last = Number.NaN
    let since = Date.now()
    for (let tick = 0; tick < 150; tick += 1) {
      const top = scroller().scrollTop
      if (top !== last) {
        last = top
        since = Date.now()
      } else if (Date.now() - since >= 300) return
      await act(async () => {
        await wait(20)
      })
    }
  }
  const shownAt = (layout: Layout, id: string): number =>
    layout.rowTop(id) - scroller().scrollTop

  async function readAt(layout: Layout, id: string, y: number): Promise<void> {
    await userScroll(layout.rowTop(id) - y)
    expect(shownAt(layout, id)).equals(y)
  }

  it('restores it exactly after Info and Back and after a conversation switch', async function () {
    const state = fixture(view({ messages: history(80), pins: [pinned] }))
    const layout = browserLayout(() =>
      state.shown.messages.map(item => item.id)
    )
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    await open(state, owner)
    // Partly behind the band (header 48 + band 58), as a person left it.
    await readAt(layout, 'msg_130', 70)
    expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
      id: 'msg_130',
      relativeY: 70,
      readableTop: 106
    })
    // Information, then Back: the history mounts again and the band measures
    // from zero.
    await render(state.engine, owner, null)
    await open(state, owner)
    expect(shownAt(layout, 'msg_130'), 'After Info and Back').equals(70)
    // Another conversation, then this one again.
    await render(state.engine, owner, 'cnv_2')
    await open(state, owner)
    expect(shownAt(layout, 'msg_130'), 'After a conversation switch').equals(70)
    expect(owner.draft('cnv_1').scrollAnchor?.relativeY).equals(70)
  })

  it('still clears a reader from a band that genuinely newly covers it', async function () {
    const state = fixture(view({ messages: history(80) }))
    const layout = browserLayout(() =>
      state.shown.messages.map(item => item.id)
    )
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    await open(state, owner)
    await readAt(layout, 'msg_130', 70)
    // A reader saved without pins, reopened, then a pin arrives.
    await render(state.engine, owner, null)
    await open(state, owner)
    expect(shownAt(layout, 'msg_130')).equals(70)
    await act(async () => {
      state.update({ ...state.shown, pins: [pinned] })
      await wait()
    })
    await handle('chat-pinned-content', 50)
    await steady()
    expect(
      shownAt(layout, 'msg_130'),
      'The new band uncovers the row it now covers'
    ).equals(114)
  })
})

describe('virtualized reader reopened onto a longer history', function () {
  it('restores the saved row when the opened view adds taller rows above it', async function () {
    // Rows above the reader are taller than the list's estimate.
    const heights = new Map<string, number>()
    for (const item of history(42, 198)) heights.set(item.id, 150)
    const listed = view({ messages: history(40, 200) })
    const opened = view({ messages: history(42, 198) })
    let open = false
    const state = fixture(listed)
    // The list's cached view shows first; opening adds two earlier rows.
    const engine: ChatScreenEngine = {
      ...state.engine,
      view: () => (open ? opened : listed),
      open: async () => {
        await wait(40)
        open = true
        return opened
      }
    }
    const layout = listLayout(heights)
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: 2000,
      followNewest: false,
      scrollAnchor: { id: 'msg_215', relativeY: 200 }
    })
    await render(engine, new ChatDraftOwner(workspace))
    const node = scroller()
    const extent = (): number =>
      TOP +
      (open ? opened : listed).messages.reduce(
        (total, item) => total + (heights.get(item.id) ?? ROW) + 8,
        0
      ) +
      400
    Object.defineProperties(node, {
      clientHeight: { configurable: true, value: VIEWPORT },
      clientWidth: { configurable: true, value: 360 },
      scrollHeight: { configurable: true, get: extent },
      scrollWidth: { configurable: true, value: 360 }
    })
    node.scroll = options => {
      node.scrollTop = (options as ScrollToOptions).top ?? 0
      node.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    }
    const content = node.firstElementChild as HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    for (let pass = 0; pass < 3; pass += 1)
      await act(async () => {
        content.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 360, height: extent() } }
        })
        await wait(80)
      })
    await settle(() => open && layout.readerTop('msg_215') === 200)
    expect(open).equals(true)
    expect(
      layout.readerTop('msg_215'),
      'The saved row, not the row at its old index'
    ).equals(200)
  })
})

/**
 * A phone's history list may hold a jump's scroll while it settles after a
 * data change, and settles the jump's promise once the scroll is done; a
 * newer scroll request settles the older one at once.
 */
type HeldJump = 'resolves' | 'rejects' | 'superseded'

/**
 * How long the phone list holds a jump's scroll: Legend List's longest hold,
 * past the landing quiet.
 */
const HOLD_MS = 800

/** The jump scrolls the held list was asked for. */
let heldRequests = 0

/**
 * The screen's start cap on a jump the list holds (JUMP_SCROLL_START_MAX_MS),
 * run by the test. Once armed, the next timer of that length the screen sets
 * is kept, not scheduled, and runs only when the test expires it. A drag
 * before `expire` is provably inside the hold, and one after it provably
 * past it, however slow the machine.
 */
function controlStartCap(): {
  arm: () => void
  expire: () => Promise<void>
} {
  const schedule = globalThis.setTimeout
  const cancel = globalThis.clearTimeout
  let armed = false
  let caught = false
  let pending: (() => void) | undefined
  // A handle of the timer's own kind, which nothing else holds.
  const kept = schedule(() => undefined, 0)
  cancel(kept)
  globalThis.setTimeout = ((
    callback: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    if (armed && ms === JUMP_SCROLL_START_MAX_MS) {
      armed = false
      caught = true
      pending = () => {
        callback(...args)
      }
      return kept
    }
    return schedule(callback, ms, ...args)
  }) as typeof setTimeout
  globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
    if (handle === kept) pending = undefined
    else cancel(handle)
  }) as typeof clearTimeout
  stops.push(() => {
    globalThis.setTimeout = schedule
    globalThis.clearTimeout = cancel
  })
  return {
    arm: () => {
      armed = true
      caught = false
    },
    expire: async () => {
      expect(caught, "The screen set its jump's start cap").equals(true)
      const run = pending
      pending = undefined
      await act(async () => {
        run?.()
        await wait()
      })
    }
  }
}

interface HistoryListProps {
  listRef?: React.RefObject<ChatHistoryHandle | null>
  onScroll?: (event: unknown) => void
  onScrollBeginDrag?: (event: unknown) => void
  onScrollEndDrag?: (event: unknown) => void
}

/** The props the screen gives its history list, read from its fiber. */
function historyListProps(): HistoryListProps {
  interface Fiber {
    memoizedProps?: HistoryListProps
    return?: Fiber
  }
  const node = scroller() as unknown as Record<string, Fiber | undefined>
  let fiber =
    node[Object.keys(node).find(key => key.startsWith('__reactFiber$'))!]
  while (fiber != null && fiber.memoizedProps?.listRef == null)
    fiber = fiber.return
  expect(fiber, 'history list props').not.equals(undefined)
  return fiber!.memoizedProps!
}

/**
 * Wraps the history handle's jump as a phone list: it starts the scroll
 * `startMs` after the request and settles 900 ms later, or, with `settles`
 * false, only when a newer request supersedes it (the scroll still flying).
 */
function holdJumps(
  outcome: Exclude<HeldJump, 'superseded'>,
  startMs = HOLD_MS,
  settles = true
): void {
  const handle = historyListProps().listRef?.current
  expect(handle, 'history list handle').not.equals(undefined)
  const jump = handle!.scrollToJump
  let settleOlder: (() => void) | undefined
  heldRequests = 0
  handle!.scrollToJump = async options => {
    heldRequests += 1
    await new Promise<void>((resolve, reject) => {
      settleOlder?.()
      const start = setTimeout(() => {
        jump(options).catch(() => undefined)
      }, startMs)
      const done = settles
        ? setTimeout(() => {
            settleOlder = undefined
            if (outcome === 'rejects') reject(new Error('scroll interrupted'))
            else resolve()
          }, startMs + 900)
        : undefined
      settleOlder = () => {
        clearTimeout(start)
        clearTimeout(done)
        resolve()
      }
    })
  }
}

/**
 * A phone reader's drag to `offset`, as the history list reports it: the
 * screen owns these events only off the web.
 */
async function nativeDrag(offset: number): Promise<void> {
  const props = historyListProps()
  const node = scroller()
  const event = {
    nativeEvent: {
      contentOffset: { x: 0, y: offset },
      layoutMeasurement: { width: 360, height: VIEWPORT },
      contentSize: { width: 360, height: node.scrollHeight }
    }
  }
  const original = Platform.OS
  try {
    Platform.OS = 'android'
    await act(async () => {
      props.onScrollBeginDrag?.(event)
      node.scrollTop = offset
      props.onScroll?.(event)
      props.onScrollEndDrag?.(event)
      await wait(150)
    })
  } finally {
    Platform.OS = original
  }
}

/**
 * A pinned jump from the end of the history to its first row, whose smooth
 * scroll passes three unread mentions. The reported landing frame is the
 * browser's; a throttled Android stream may leave it out. With `held`, a
 * phone list holds the jump's scroll past the landing quiet, and the pinned
 * row is a mention too, which the reader views once the jump has landed.
 */
async function jumpPastTargets(
  reportLanding: boolean,
  held?: HeldJump,
  drag?: 'near-end' | 'near-end-native' | 'into-targets' | 'after-window'
): Promise<void> {
  // Three mentions sit just above the band of a reader at the end, inside
  // the draw distance; the pinned row is the first one.
  const targets = ['msg_208', 'msg_209', 'msg_210']
  const mentions = held == null ? targets : ['msg_100', ...targets]
  const state = fixture(
    view({
      conversation: { ...view().conversation, lastSeq: 219 },
      ownReadSeq: 99,
      messages: history(120).map(item =>
        mentions.includes(item.id)
          ? { ...item, mentions: [userIdOfGumbo(1)] }
          : item
      ),
      pins: [{ messageId: 'msg_100', pinnedAt: '2027-04-01T17:00:00.000Z' }]
    })
  )
  const order = (): string[] => state.shown.messages.map(item => item.id)
  const layout = browserLayout(order)
  const end = TOP + 120 * STEP + 200 - VIEWPORT
  const workspace = newChatWorkspaceState()
  workspace.drafts.set('cnv_1', {
    text: '',
    picked: [],
    hasScrollPosition: true,
    scrollOffset: end,
    followNewest: false
  })
  const owner = new ChatDraftOwner(workspace)
  await render(state.engine, owner)
  const moves = scrollExtent(order)
  const instant = scroller().scroll.bind(scroller())
  // A smooth scroll reports frames on its way: one with the targets in
  // the reading band, held long enough for any attention measurement.
  let flown = false
  let flying = false
  scroller().scroll = (options?: ScrollToOptions | number) => {
    const smooth = (options as ScrollToOptions).behavior === 'smooth'
    if (!smooth) {
      instant(options as ScrollToOptions)
      return
    }
    const passing = layout.rowTop('msg_209') - VIEWPORT / 2
    const land = (): void => {
      if (reportLanding) instant(options as ScrollToOptions)
      else {
        const node = scroller()
        node.scrollTop = Math.max(
          0,
          Math.min(
            (options as ScrollToOptions).top ?? 0,
            node.scrollHeight - node.clientHeight
          )
        )
      }
    }
    flying = true
    instant({ top: passing })
    // A flight the reader drags over is theirs from there, as a browser's
    // smooth scroll is: it never lands on its own, and the test ends first.
    if (drag === 'into-targets' || drag === 'after-window') return
    setTimeout(() => {
      flown = true
      land()
    }, 400)
  }
  await act(async () => {
    ;(
      scroller() as HTMLElement & {
        __reactLayoutHandler: (event: unknown) => void
      }
    ).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: VIEWPORT } }
    })
    await wait()
  })
  await settle(() => moves.length > 0 && scroller().scrollTop === end)
  await settle(() => mounted().includes('msg_208'))
  expect(mounted(), 'The targets are mounted above the band').includes(
    'msg_208'
  )
  expect(layout.rowTop('msg_210') - scroller().scrollTop).lessThan(0)
  // Where the reader drags against the list's hold, the test runs the
  // screen's start cap, so the drag is provably inside it or past it.
  const cap =
    drag === 'near-end' || drag === 'near-end-native' || drag === 'after-window'
      ? controlStartCap()
      : undefined
  cap?.arm()
  if (held != null)
    holdJumps(
      held === 'superseded' ? 'resolves' : held,
      // The list starts this jump's scroll early, and it is still flying
      // once the list can no longer be holding it.
      drag === 'after-window' ? JUMP_SCROLL_START_MAX_MS - 200 : HOLD_MS,
      drag !== 'after-window'
    )
  const pinned = async (): Promise<void> => {
    await act(async () => {
      host!
        .querySelector<HTMLElement>('[data-testid="chat-pinned-summary"]')!
        .click()
      await wait()
    })
  }
  await pinned()
  // A second jump before the first one's scroll starts settles the first.
  if (held === 'superseded') await pinned()
  // The reader drags a little while the phone list still holds the jump.
  if (drag === 'near-end' || drag === 'near-end-native') {
    await settle(() => heldRequests > 0)
    if (drag === 'near-end') await userScroll(end - 40)
    else await nativeDrag(end - 40)
    // The cap ends once the list has started the scroll, as it would.
    await settle(() => flying)
    await cap!.expire()
  }
  if (drag === 'into-targets' || drag === 'after-window') {
    // A drag during a flight the list is no longer holding takes the reader
    // over: the rows they drag to count as they read them, as before.
    await settle(() => flying)
    expect(flying, 'The list started the jump scroll').equals(true)
    if (drag === 'after-window') await cap!.expire()
    await userScroll(layout.rowTop('msg_209') - VIEWPORT / 2 + 8)
    await settle(() => owner.attention('cnv_1')!.seen.has('msg_209'))
    expect(
      owner.attention('cnv_1')!.seen.has('msg_209'),
      'A drag ends the landing: the reader views where they dragged'
    ).equals(true)
    return
  }
  await settle(() => flown)
  expect(flown, 'The jump scrolled smoothly past the targets').equals(true)
  await settle(
    () =>
      host!.querySelector('[data-testid="chat-attention-count"]')
        ?.textContent === '3' &&
      // On a slow machine the pass that counts can lose the body it views.
      (held == null || owner.attention('cnv_1')!.seen.has('msg_100'))
  )
  expect(layout.rowTop('msg_100') - scroller().scrollTop).lessThan(VIEWPORT / 2)
  for (const id of targets)
    expect(
      owner.attention('cnv_1')!.seen.has(id),
      'A row the jump flew past is not viewed: ' + id
    ).equals(false)
  expect(
    host!.querySelector('[data-testid="chat-attention-count"]')?.textContent,
    'Every target waits below the landed reader'
  ).equals('3')
  if (held != null)
    expect(
      owner.attention('cnv_1')!.seen.has('msg_100'),
      'The jump landed: the reader views the pinned mention'
    ).equals(true)
}

/**
 * One reader through the whole jump-landing path, as a phone's list holds and
 * runs scrolls: a quote jump the list holds, dragged inside the hold; a pin
 * jump the list starts early, dragged once it can no longer be holding it;
 * and a pin jump the list never holds. Each smooth scroll flies past a band
 * of rows before it lands, and every row named here mentions the reader.
 */
async function jumpSequence(): Promise<void> {
  const flownPast = ['msg_208', 'msg_209', 'msg_210']
  // The reply at the end quotes msg_120 and shows it, so the row after it
  // stands for the landing; the history opens at its top before the saved
  // place is restored, so no mention sits in the first screenful.
  const mentions = [
    ...flownPast,
    'msg_121',
    'msg_150',
    'msg_170',
    'msg_185',
    'msg_200'
  ]
  const messages = history(120).map(item =>
    mentions.includes(item.id)
      ? { ...item, mentions: [userIdOfGumbo(1)] }
      : item
  )
  messages[messages.length - 1] = {
    ...messages[messages.length - 1],
    quote: {
      id: 'msg_120',
      authorId: messages[20].senderUserId,
      authorName: messages[20].senderName,
      snippet: 'Practice note 120',
      status: 'ok'
    }
  }
  const pinned = (id: string): ConversationView['pins'] => [
    { messageId: id, pinnedAt: '2027-04-01T17:00:00.000Z' }
  ]
  const state = fixture(
    view({
      conversation: { ...view().conversation, lastSeq: 219 },
      ownReadSeq: 99,
      messages,
      pins: pinned('msg_170')
    })
  )
  const order = (): string[] => state.shown.messages.map(item => item.id)
  const layout = browserLayout(order)
  const end = TOP + 120 * STEP + 200 - VIEWPORT
  const workspace = newChatWorkspaceState()
  workspace.drafts.set('cnv_1', {
    text: '',
    picked: [],
    hasScrollPosition: true,
    scrollOffset: end,
    followNewest: false
  })
  const owner = new ChatDraftOwner(workspace)
  const seen = (id: string): boolean => owner.attention('cnv_1')!.seen.has(id)
  await render(state.engine, owner)
  const moves = scrollExtent(order)
  const instant = scroller().scroll.bind(scroller())
  // Each smooth scroll shows the band around `passing` first, then lands.
  let passing = 0
  // A flight with no `flightMs` lands only when the test lands it.
  let flightMs: number | undefined = 400
  let landFlight: (() => void) | undefined
  let landings = 0
  scroller().scroll = (options?: ScrollToOptions | number) => {
    if ((options as ScrollToOptions).behavior !== 'smooth') {
      instant(options as ScrollToOptions)
      return
    }
    instant({ top: passing })
    landFlight = () => {
      landFlight = undefined
      instant(options as ScrollToOptions)
      landings += 1
    }
    if (flightMs != null) setTimeout(landFlight, flightMs)
  }
  await act(async () => {
    ;(
      scroller() as HTMLElement & {
        __reactLayoutHandler: (event: unknown) => void
      }
    ).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: VIEWPORT } }
    })
    await wait()
  })
  await settle(() => moves.length > 0 && scroller().scrollTop === end)
  await settle(() => mounted().includes('msg_208'))
  // The phone list: `startMs` after each request it starts the scroll, and
  // it settles the scroll's promise 900 ms after that; `plain` never holds.
  const handle = historyListProps().listRef!.current!
  const plain = handle.scrollToJump
  let startMs: number | undefined
  let requestedAt = 0
  let started = 0
  handle.scrollToJump = async options => {
    requestedAt = Date.now()
    if (startMs == null) {
      await plain(options)
      return
    }
    const held = startMs
    await new Promise<void>(resolve => {
      setTimeout(() => {
        started += 1
        plain(options).catch(() => undefined)
        setTimeout(resolve, 900)
      }, held)
    })
  }
  const press = async (selector: string): Promise<void> => {
    requestedAt = 0
    await act(async () => {
      host!.querySelector<HTMLElement>(selector)!.click()
      await wait()
    })
    await settle(() => requestedAt > 0)
  }
  for (const id of mentions)
    expect(seen(id), 'Nothing is viewed before the jumps: ' + id).equals(false)
  // The test runs the screen's start cap on the held jumps below.
  const cap = controlStartCap()

  // 1. A quote jump the list holds; the reader drags inside the hold.
  startMs = HOLD_MS
  passing = layout.rowTop('msg_209') - VIEWPORT / 2
  cap.arm()
  await press('[data-testid="chat-message-row-msg_219"] [aria-label^="Jump"]')
  await userScroll(end - 40)
  await settle(() => started === 1)
  await cap.expire()
  await settle(() => landings === 1 && seen('msg_121'))
  expect(seen('msg_121'), 'The quote jump landed on its original').equals(true)
  for (const id of flownPast)
    expect(seen(id), 'The held quote jump only flew past ' + id).equals(false)

  // 2. A pin jump the list starts early; the reader drags once the list can
  // no longer be holding it, while it still flies.
  startMs = JUMP_SCROLL_START_MAX_MS - 200
  flightMs = undefined
  // The flight stays among the rows mounted around the reader, so no row
  // mounting under it moves the reader onto the target early.
  passing = layout.rowTop('msg_128') - VIEWPORT / 2
  cap.arm()
  await press('[data-testid="chat-pinned-summary"]')
  await settle(() => started === 2)
  expect(started, 'The list started the pin jump').equals(2)
  await cap.expire()
  expect(landings, 'The pin jump is still flying').equals(1)
  await userScroll(layout.rowTop('msg_150') - VIEWPORT / 2 + 8)
  await settle(() => seen('msg_150') || landings === 2)
  expect(seen('msg_150'), 'The reader views where they dragged').equals(true)
  expect(landings, 'at once, while the jump still flies').equals(1)
  await act(async () => {
    landFlight?.()
    await wait()
  })
  await settle(() => landings === 2 && seen('msg_170'))
  expect(seen('msg_170'), 'The pin jump landed').equals(true)
  for (const id of flownPast)
    expect(seen(id), 'Still only flown past: ' + id).equals(false)

  // 3. A pin jump the list never holds.
  startMs = undefined
  flightMs = 400
  await act(async () => {
    state.update({ ...state.shown, pins: pinned('msg_200') })
    await wait()
  })
  passing = layout.rowTop('msg_185') - VIEWPORT / 2
  await press('[data-testid="chat-pinned-summary"]')
  await settle(() => landings === 3 && seen('msg_200'))
  expect(landings, 'The unheld pin jump ended').equals(3)
  expect(seen('msg_200'), 'The unheld pin jump landed').equals(true)
  expect(seen('msg_185'), 'The unheld pin jump only flew past it').equals(false)
}

/**
 * One reader through every change at the live edge: following an arriving
 * message, a mention below an older reader, the badge's jump to it at the
 * end, a pin of that newest message, a tall arrival, and Latest. Go to
 * latest shows only away from the end, and the badge sits above it, or in
 * its place when it hides.
 */
async function liveEdgeSequence(): Promise<void> {
  const state = fixture(
    view({
      conversation: { ...view().conversation, lastSeq: 129 },
      ownReadSeq: 129,
      messages: history(30)
    })
  )
  const order = (): string[] => state.shown.messages.map(item => item.id)
  const layout = browserLayout(order)
  // An attention jump measures the mention's body in the window.
  const inWindow = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'measureInWindow'
  )
  Object.defineProperty(HTMLElement.prototype, 'measureInWindow', {
    configurable: true,
    set(this: HTMLElement & { rnwMeasureInWindow?: unknown }, value: unknown) {
      this.rnwMeasureInWindow = value
    },
    get(this: HTMLElement & { rnwMeasureInWindow?: unknown }) {
      const id = /^chat-(?:message-row|message-body|bubble)-(.+)$/.exec(
        this.dataset?.testid ?? ''
      )
      if (id == null || !order().includes(id[1])) return this.rnwMeasureInWindow
      return (
        done: (x: number, y: number, width: number, height: number) => void
      ) => {
        done(0, layout.rowTop(id[1]) - scroller().scrollTop, 360, ROW)
      }
    }
  })
  stops.push(() => {
    if (inWindow == null)
      Reflect.deleteProperty(HTMLElement.prototype, 'measureInWindow')
    else
      Object.defineProperty(HTMLElement.prototype, 'measureInWindow', inWindow)
  })
  const end = (): number => TOP + order().length * STEP + 200 - VIEWPORT
  const workspace = newChatWorkspaceState()
  workspace.drafts.set('cnv_1', {
    text: '',
    picked: [],
    hasScrollPosition: true,
    scrollOffset: end(),
    followNewest: true
  })
  const owner = new ChatDraftOwner(workspace)
  await render(state.engine, owner)
  scrollExtent(order)
  await act(async () => {
    ;(
      scroller() as HTMLElement & {
        __reactLayoutHandler: (event: unknown) => void
      }
    ).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: VIEWPORT } }
    })
    await wait()
  })
  const content = scroller().firstElementChild as HTMLElement & {
    __reactLayoutHandler: (event: unknown) => void
  }
  const contentLayout = async (): Promise<void> => {
    await act(async () => {
      content.__reactLayoutHandler({
        nativeEvent: {
          layout: {
            x: 0,
            y: 0,
            width: 360,
            height: TOP + order().length * STEP + 200
          }
        }
      })
      await wait(60)
    })
  }
  await contentLayout()
  const latest = (): HTMLElement | null =>
    host!.querySelector<HTMLElement>('[data-testid="chat-jump-latest"]')
  const badge = (): HTMLElement | null =>
    host!.querySelector<HTMLElement>('[data-testid="chat-attention-count"]')
  /** Where the badge sits above the controls' bottom, after any motion. */
  const badgeBottom = (): number => {
    let frame = badge()!
    while (frame.style.bottom === '') frame = frame.parentElement!
    const moved = /translateY\((-?[\d.]+)px\)/.exec(frame.style.transform)
    return parseFloat(frame.style.bottom) - Number(moved?.[1] ?? 0)
  }
  const arrive = async (messages: MessageView[]): Promise<void> => {
    await act(async () => {
      state.update({
        ...state.shown,
        conversation: {
          ...state.shown.conversation,
          lastSeq: messages.at(-1)!.seq
        },
        messages: [...state.shown.messages, ...messages]
      })
      await wait()
    })
    await contentLayout()
  }

  // 1. At the newest message.
  await settle(() => scroller().scrollTop === end())
  expect(latest(), '1: at the newest message').equals(null)

  // 2. A message arrives; the following reader follows it.
  await arrive(history(1, 130))
  await settle(() => scroller().scrollTop === end())
  expect(scroller().scrollTop, '2: followed to the new end').equals(end())
  expect(latest(), '2: still at the live edge').equals(null)

  // 3. The reader reads a little above the end; a mention arrives below.
  await userScroll(end() - 400)
  await settle(() => latest() != null)
  expect(latest(), '3: away from the end').not.equals(null)
  await arrive([
    {
      ...history(1, 131)[0],
      mentions: [userIdOfGumbo(1)]
    }
  ])
  await settle(() => badge()?.textContent === '1')
  expect(badge()?.textContent, '3: the mention waits below').equals('1')
  expect(badgeBottom(), '3: the badge sits above Go to latest').equals(32)

  // 4. The badge jumps to the mention: the newest message, at the end.
  await act(async () => {
    badge()!.click()
    await wait()
  })
  await settle(() => latest() == null && badge() == null)
  expect(scroller().scrollTop, '4: the jump ends at the end').equals(end())
  expect(latest(), '4: nothing to go to after the jump').equals(null)
  expect(badge(), '4: the mention was read').equals(null)

  // 5. The newest message is pinned (from the reader's other device).
  await act(async () => {
    state.update({
      ...state.shown,
      pins: [{ messageId: 'msg_131', pinnedAt: '2027-04-01T17:00:00.000Z' }]
    })
    await wait()
  })
  await act(async () => {
    await wait(80)
  })
  expect(latest(), '5: the pin leaves the reader at the end').equals(null)

  // 6. A tall arrival; the reader came here by a jump and did not follow.
  const held = scroller().scrollTop
  await arrive(history(5, 132))
  await settle(() => latest() != null)
  expect(scroller().scrollTop, '6: the reader stays put').equals(held)
  expect(latest(), '6: newer content below the reader').not.equals(null)

  // 7. Latest.
  await act(async () => {
    latest()!.click()
    await wait()
  })
  await settle(() => latest() == null)
  expect(scroller().scrollTop, '7: at the end').equals(end())
  expect(latest(), '7: back at the live edge').equals(null)
}

describe('virtualized live edge', function () {
  it('shows Go to latest only away from the end through a whole visit', async function () {
    await liveEdgeSequence()
  })
})

describe('virtualized jump past unread targets', function () {
  it('never counts a target an animated jump only flew past as viewed', async function () {
    await jumpPastTargets(true)
  })

  it('counts the jump landed when the scroll stops reporting before its last frame', async function () {
    await jumpPastTargets(false)
  })

  it('holds the landing while a phone list holds the jump scroll', async function () {
    await jumpPastTargets(true, 'resolves')
  })

  it('counts the jump landed when a held jump scroll rejects', async function () {
    // No landing frame: only the quiet after the rejected scroll lands it.
    await jumpPastTargets(false, 'rejects')
  })

  it('ignores the settling of a jump a newer jump superseded', async function () {
    await jumpPastTargets(true, 'superseded')
  })

  it('keeps a held jump landing through a drag until the list runs the jump', async function () {
    await jumpPastTargets(true, 'resolves', 'near-end')
  })

  it('ends the landing when the reader drags during a jump the list already runs', async function () {
    await jumpPastTargets(true, undefined, 'into-targets')
  })

  it("keeps a held jump landing through a phone reader's own drag", async function () {
    await jumpPastTargets(true, 'resolves', 'near-end-native')
  })

  it('ends the landing on a drag once the list can no longer be holding the jump', async function () {
    await jumpPastTargets(true, 'resolves', 'after-window')
  })

  it('counts only where the reader lands or drags through held, late and plain jumps', async function () {
    // Every kind of jump one after another, each past whole screens of rows:
    // half a minute, and over a whole one while its coverage is measured.
    this.timeout(180000)
    await jumpSequence()
  })
})
