import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Keyboard, Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { userIdOfGumbo } from '../../common/userId'
import {
  type KeyboardFrame,
  KeyboardListeners
} from '../../test/keyboardListeners'
import { onSteadyClock } from '../../test/steadyClock'
import { fakeWindowSize } from '../../test/windowSize'
import { HeaderSlotProvider } from '../components/headerSlot'
import { lstrings } from '../locales/strings'
import {
  ScopedThemeProvider,
  type Theme,
  ThemeProvider
} from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { ChatAttentionControl } from './ChatAttentionControl'
import { ChatConversationIdentity } from './ChatConversationIdentity'
import * as HistoryList from './ChatHistoryList'
import { NO_HOLD } from './chatHold'
import { ChatInfoScreen } from './ChatInfoScreen'
import { ChatListScreen } from './ChatListScreen'
import { ChatOverlayHost } from './ChatOverlayHost'
import { message, untilGone, view } from './chatViews.test.helpers'
import { ChatWorkspace } from './ChatWorkspace'
import { ChatDraftOwner, newChatWorkspaceState } from './chatWorkspaceModel'
import { ConversationScreen, OPEN_TRIES } from './ConversationScreen'
import type { ConversationView } from './engine/engine'
import type { ChatEngineListener } from './engine/store'
import { MentionPicker } from './MentionPicker'
import { MessageMenu } from './MessageMenu'
import { PinnedMessageSummary } from './PinnedMessageSummary'
import type { ChatScreenEngine } from './screenEngine'

let root: Root | undefined
let host: HTMLElement | undefined
let restore: (() => void) | undefined
let restorePlatform: (() => void) | undefined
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
  restore?.()
  restore = undefined
  restorePlatform?.()
  restorePlatform = undefined
})
async function render(
  element: React.ReactElement,
  theme: Theme = tsBallpark
): Promise<HTMLElement> {
  restore ??= fakeWindowSize({ width: 390, height: 844 })
  if (root == null) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ScopedThemeProvider theme={theme}>
          <HeaderSlotProvider headerHeight={48} onHandoff={() => {}}>
            <GestureHandlerRootView style={{ flex: 1 }}>
              <ChatOverlayHost>{element}</ChatOverlayHost>
            </GestureHandlerRootView>
          </HeaderSlotProvider>
        </ScopedThemeProvider>
      </ThemeProvider>
    )
    await wait()
  })
  return host!
}
async function click(id: string): Promise<void> {
  await act(async () => {
    host!.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
    await wait()
  })
}
function fixture(initial: ConversationView): {
  engine: ChatScreenEngine
  update: (next: ConversationView) => void
  readonly reads: number
  readonly loads: number
  readonly opens: number
  setOpen: (work: () => Promise<ConversationView>) => void
  setLoad: (work: () => Promise<ConversationView>) => void
} {
  let shown = initial
  let reads = 0
  let loads = 0
  let opens = 0
  let open = async (): Promise<ConversationView> => shown
  let load = async (): Promise<ConversationView> => shown
  const listeners = new Set<ChatEngineListener>()
  const update = (next: ConversationView): void => {
    shown = next
    for (const listener of listeners)
      listener({ type: 'conversation', conversationId: next.conversation.id })
  }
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
    open: async () => await open(),
    close: () => {},
    view: () => shown,
    loadEarlier: async () => {
      loads += 1
      return await load()
    },
    sendText: async () => undefined,
    attach: async () => undefined,
    react: async () => {},
    edit: async () => {},
    deleteMessage: async () => {},
    moderatorDelete: async () => {},
    report: async () => ({ id: 'crp_test', verified: true }),
    markRead: async () => {
      reads += 1
    },
    typing: () => true,
    openAttachment: async () => {
      opens += 1
      return new Uint8Array([1])
    },
    approvals: () => [],
    approve: async () => {},
    fillGrants: async () => 0,
    safetyNumber: async () => undefined
  }
  return {
    engine,
    update,
    get reads() {
      return reads
    },
    get loads() {
      return loads
    },
    get opens() {
      return opens
    },
    setOpen: work => {
      open = work
    },
    setLoad: work => {
      load = work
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
function screen(
  engine: ChatScreenEngine,
  owner?: ChatDraftOwner,
  active = true
): React.ReactElement<React.ComponentProps<typeof ConversationScreen>> {
  return (
    <ConversationScreen
      engine={engine}
      userId={userIdOfGumbo(1)}
      conversationId="cnv_1"
      onMembers={() => {}}
      active={active}
      draftOwner={owner}
      onDraftChange={
        owner == null
          ? undefined
          : next => {
              owner.write('cnv_1', next)
            }
      }
      draft={owner?.draft('cnv_1')}
      files={files}
    />
  )
}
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
async function layout(
  node: HTMLElement,
  y: number,
  height: number,
  width = 360
): Promise<void> {
  await act(async () => {
    ;(
      node as HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    ).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y, width, height } }
    })
    await wait()
  })
}
async function measureBodies(
  positions: Record<string, number>,
  height = 844
): Promise<void> {
  const frame = host!.querySelector<HTMLElement>(
    '[data-testid="chat-viewport"]'
  )!
  frame.getBoundingClientRect = () => rect(0, height)
  for (const [id, top] of Object.entries(positions)) {
    const node = host!.querySelector<HTMLElement>(
      `[data-testid="chat-message-body-${id}"]`
    )
    if (node != null) {
      node.getBoundingClientRect = () => rect(top, 2000)
      await layout(node, 0, 2000)
    }
  }
}
const luminance = (hex: string): number => {
  const values = [1, 3, 5].map(start => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722
}
/** The frame that places the badge in the controls' corner, and moves it. */
function badgeFrame(badge: HTMLElement): CSSStyleDeclaration {
  let frame = badge
  while (frame.style.bottom === '') frame = frame.parentElement!
  return frame.style
}
describe('attention controls and synchronized reading visits', function () {
  for (const theme of [tsBallpark, tsDark])
    it(`keeps distinct native-safe targets and a fixed latest position in ${theme.isDark ? 'dark' : 'light'} presentation`, async function () {
      let latest = 0
      let next = 0
      let retry = 0
      const props = {
        latest: true,
        count: 2,
        loading: false,
        failed: false,
        disabled: false,
        bottom: 144,
        right: 16,
        onLatest: () => {
          latest += 1
        },
        onNext: () => {
          next += 1
        },
        onRetry: () => {
          retry += 1
        }
      }
      const node = await render(
        <ChatAttentionControl hold={NO_HOLD} from={undefined} {...props} />,
        theme
      )
      const outer = node.querySelector<HTMLElement>(
        '[data-testid="chat-attention-controls"]'
      )!
      const badge = node.querySelector<HTMLElement>(
        '[data-testid="chat-attention-count"]'
      )!
      const corner = badgeFrame(badge)
      expect(
        parseFloat(outer.style.height) -
          parseFloat(corner.bottom) -
          parseFloat(badge.style.minHeight)
      ).at.least(0)
      expect(
        parseFloat(outer.style.width) -
          parseFloat(corner.right) -
          parseFloat(badge.style.minWidth)
      ).at.least(0)
      const color = badge.firstElementChild as HTMLElement
      expect(color.style.backgroundColor).equals('rgb(0, 101, 209)')
      expect(
        [...color.querySelectorAll<HTMLElement>('*')].find(
          part => part.style.color !== ''
        )!.style.color
      ).equals('rgb(255, 255, 255)')
      expect(
        (luminance(theme.chatAttentionTextColor) + 0.05) /
          (luminance(theme.chatAttentionBackgroundColor) + 0.05)
      ).at.least(4.5)
      expect(
        badge.contains(node.querySelector('[data-testid="chat-jump-latest"]'))
      ).equals(false)
      await click('chat-attention-count')
      await click('chat-jump-latest')
      expect([next, latest]).deep.equals([1, 1])
      const surface = (): string =>
        node.querySelector<HTMLElement>('[data-testid="chat-latest-surface"]')!
          .style.cssText
      const fixed = surface()
      await render(
        <ChatAttentionControl
          hold={NO_HOLD}
          from={undefined}
          {...props}
          loading
        />,
        theme
      )
      expect(surface()).equals(fixed)
      expect(
        node.querySelector('[data-testid="chat-attention-loading"]')
      ).not.equals(null)
      await render(
        <ChatAttentionControl
          hold={NO_HOLD}
          from={undefined}
          {...props}
          failed
        />,
        theme
      )
      expect(surface()).equals(fixed)
      await click('chat-attention-retry')
      expect(retry).equals(1)
      await render(
        <ChatAttentionControl
          hold={NO_HOLD}
          from={undefined}
          {...props}
          disabled
        />,
        theme
      )
      await click('chat-attention-count')
      expect(next).equals(1)
      await render(
        <ChatAttentionControl
          hold={NO_HOLD}
          from={undefined}
          {...props}
          count={0}
        />,
        theme
      )
      expect(node.querySelector('[data-testid="chat-attention-count"]')).equals(
        null
      )
      expect(surface()).equals(fixed)
    })
  describe('the attention badge at the live edge', function () {
    const props = {
      latest: false,
      count: 2,
      loading: false,
      failed: false,
      disabled: false,
      bottom: 144,
      right: 16,
      onLatest: () => {},
      onNext: () => {},
      onRetry: () => {}
    }
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
    const reduceMotion = AccessibilityInfo.isReduceMotionEnabled
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
    const subscribe = AccessibilityInfo.addEventListener
    /** The motion setting the next view hears, with no later change. */
    const motion = (reduced: boolean): void => {
      AccessibilityInfo.isReduceMotionEnabled = async () => reduced
      AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
    }
    afterEach(function () {
      AccessibilityInfo.isReduceMotionEnabled = reduceMotion
      AccessibilityInfo.addEventListener = subscribe
    })
    /** Where the badge sits above the controls' bottom, after any motion. */
    const badgeBottom = (): number => {
      const badge = host!.querySelector<HTMLElement>(
        '[data-testid="chat-attention-count"]'
      )!
      const frame = badgeFrame(badge)
      const moved = /translateY\((-?[\d.]+)px\)/.exec(frame.transform)
      return parseFloat(frame.bottom) - Number(moved?.[1] ?? 0)
    }
    const unmountControls = async (): Promise<void> => {
      if (root != null)
        await act(async () => {
          root!.unmount()
        })
      root = undefined
      host?.remove()
      host = undefined
    }
    const until = async (done: () => boolean): Promise<void> => {
      for (let tick = 0; tick < 100 && !done(); tick += 1)
        await act(async () => {
          await wait(20)
        })
    }

    it("takes Go to latest's place while that button is hidden", async function () {
      await render(
        <ChatAttentionControl hold={NO_HOLD} from={undefined} {...props} />
      )
      expect(
        host!.querySelector('[data-testid="chat-jump-latest"]'),
        'no Go to latest at the live edge'
      ).equals(null)
      const badge = host!.querySelector<HTMLElement>(
        '[data-testid="chat-attention-count"]'
      )!
      expect(badgeBottom(), "the hidden button's bottom inset").equals(2)
      expect(parseFloat(badgeFrame(badge).right)).equals(2)
      expect(parseFloat(badge.style.minWidth)).equals(44)
      expect(parseFloat(badge.style.minHeight)).equals(44)
      await render(
        <ChatAttentionControl
          hold={NO_HOLD}
          from={undefined}
          {...props}
          latest
        />
      )
      await until(() => badgeBottom() === 32)
      expect(badgeBottom(), 'above Go to latest once it shows').equals(32)
    })

    it('eases to its new place instead of jumping, and with reduced motion fades out, moves unseen and fades in', async function () {
      const opacity = (): number => {
        const value = badgeFrame(
          host!.querySelector<HTMLElement>(
            '[data-testid="chat-attention-count"]'
          )!
        ).opacity
        return value === '' ? 1 : Number(value)
      }
      const watch = async (): Promise<
        Array<{ bottom: number; opacity: number }>
      > => {
        const seen = []
        for (let tick = 0; tick < 40; tick += 1) {
          await act(async () => {
            await wait(10)
          })
          seen.push({ bottom: badgeBottom(), opacity: opacity() })
        }
        return seen
      }
      motion(false)
      await render(
        <ChatAttentionControl
          hold={NO_HOLD}
          from={undefined}
          {...props}
          latest
        />
      )
      await until(() => badgeBottom() === 32)
      await render(
        <ChatAttentionControl hold={NO_HOLD} from={undefined} {...props} />
      )
      const eased = await watch()
      expect(eased.some(at => at.bottom > 2 && at.bottom < 32)).equals(true)
      expect(eased.every(at => at.opacity === 1)).equals(true)
      expect(eased.at(-1)!.bottom).equals(2)

      motion(true)
      await unmountControls()
      await render(
        <ChatAttentionControl hold={NO_HOLD} from={undefined} {...props} />
      )
      await render(
        <ChatAttentionControl
          hold={NO_HOLD}
          from={undefined}
          {...props}
          latest
        />
      )
      const faded = await watch()
      expect(faded.every(at => at.bottom === 2 || at.bottom === 32)).equals(
        true
      )
      expect(faded.some(at => at.opacity < 1)).equals(true)
      expect(faded.at(-1)).deep.equals({ bottom: 32, opacity: 1 })
    })
  })
  it('waits for this visit fresh read synchronization despite an old cached ready view, and preserves a real zero', async function () {
    const state = fixture(
      view({
        readsReady: true,
        ownReadSeq: 900,
        messages: [message({ seq: 220 })]
      })
    )
    let finish!: (value: ConversationView) => void
    state.setOpen(
      async () =>
        await new Promise(resolve => {
          finish = resolve
        })
    )
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const node = await render(screen(state.engine, owner))
    const input = node.querySelector<HTMLElement>(
      '[data-testid="chat-composer"]'
    )!
    await act(async () => {
      input.focus()
      await wait()
    })
    expect(state.reads).equals(0)
    expect(owner.attention('cnv_1')).equals(undefined)
    await act(async () => {
      finish(
        view({
          ownReadSeq: 0,
          readsReady: true,
          messages: [message({ seq: 220 })]
        })
      )
      await wait()
    })
    expect(owner.attention('cnv_1')!.boundary).equals(0)
    expect(state.reads).greaterThan(0)
    state.update(view({ ownReadSeq: 999, messages: [message({ seq: 220 })] }))
    await render(screen(state.engine, owner))
    expect(owner.attention('cnv_1')!.boundary).equals(0)
    owner.invalidate()
    expect(owner.attention('cnv_1')).equals(undefined)
  })
  it('counts below-body targets, consumes actual leading bodies once, excludes occluded bodies and retains the chevron at zero away from the live edge', async function () {
    const targets = [
      message({ id: 'msg_one', seq: 210, mentions: [userIdOfGumbo(1)] }),
      message({ id: 'msg_two', seq: 220, mentions: [userIdOfGumbo(1)] })
    ]
    const state = fixture(view({ ownReadSeq: 200, messages: targets }))
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: 0,
      followNewest: false
    })
    const owner = new ChatDraftOwner(workspace)
    await render(screen(state.engine, owner))
    await measureBodies({ msg_one: 900, msg_two: 1200 })
    expect(
      host!.querySelector('[data-testid="chat-attention-count"]')?.textContent
    ).equals('2')
    await measureBodies({ msg_one: 30, msg_two: 1200 })
    expect(owner.attention('cnv_1')!.seen.has('msg_one')).equals(false)
    await measureBodies({ msg_one: 130, msg_two: 1200 })
    expect(owner.attention('cnv_1')!.seen.has('msg_one')).equals(true)
    expect(
      host!.querySelector('[data-testid="chat-attention-count"]')?.textContent
    ).equals('1')
    await measureBodies({ msg_one: 900, msg_two: 130 })
    expect(host!.querySelector('[data-testid="chat-attention-count"]')).equals(
      null
    )
    expect(owner.attention('cnv_1')!.seen.size).equals(2)
    await click('chat-jump-latest')
    // Latest puts the reader at the live edge, where it is not offered.
    await untilGone(() =>
      host!.querySelector('[data-testid="chat-jump-latest"]')
    )
    expect(host!.querySelector('[data-testid="chat-jump-latest"]')).equals(null)
  })
  it('does not open a hidden photo while discovering an old original, then ordinary Load earlier reveals cached rows after exhaustion', async function () {
    const reply = message({
      id: 'msg_reply',
      seq: 220,
      quote: {
        id: 'msg_original',
        authorId: userIdOfGumbo(1),
        authorName: 'Aaron Judge',
        snippet: '',
        status: 'unavailable'
      }
    })
    const initial = view({
      ownReadSeq: 200,
      historyBefore: 201,
      hasEarlier: true,
      messages: [reply]
    })
    const state = fixture(initial)
    const photo = message({
      id: 'msg_photo',
      seq: 100,
      attachments: [
        {
          id: 'cat_test',
          key: 'A'.repeat(43),
          digest: 'A'.repeat(43),
          size: 1,
          contentType: 'image/jpeg',
          fileName: 'photo.jpg',
          width: 640,
          height: 480
        }
      ]
    })
    const loaded = view({
      ...initial,
      hasEarlier: false,
      historyBefore: 20,
      messages: [
        message({
          id: 'msg_original',
          seq: 20,
          mine: true,
          senderUserId: userIdOfGumbo(1)
        }),
        photo,
        reply
      ]
    })
    state.setLoad(async () => {
      state.update(loaded)
      return loaded
    })
    await render(screen(state.engine))
    await act(async () => {
      await wait(120)
    })
    expect(state.loads).equals(1)
    expect(state.opens).equals(0)
    expect(
      host!.querySelector('[data-testid="chat-message-body-msg_photo"]')
    ).equals(null)
    expect(host!.textContent).contains('Load earlier')
    const earlier = [
      ...host!.querySelectorAll<HTMLElement>('[role="button"],button')
    ].find(
      node => node.textContent?.endsWith('Load earlier messages') === true
    )!
    await act(async () => {
      earlier.click()
      await wait(120)
    })
    expect(
      state.loads,
      'Cached reveal does not need another server page'
    ).equals(1)
    expect(
      host!.querySelector('[data-testid="chat-message-body-msg_photo"]')
    ).not.equals(null)
    expect(state.opens).equals(1)
  })
})

describe('a jump past rows the attention discovery held back', function () {
  it('loads a further page after revealing them, rather than reporting the message unavailable', async function () {
    const reply = message({
      id: 'msg_reply',
      seq: 220,
      quote: {
        id: 'msg_original',
        authorId: userIdOfGumbo(1),
        authorName: 'Aaron Judge',
        snippet: '',
        status: 'unavailable'
      }
    })
    const initial = view({
      ownReadSeq: 200,
      historyBefore: 201,
      hasEarlier: true,
      messages: [reply],
      pins: [{ messageId: 'msg_ancient', pinnedAt: '2027-04-01T17:00:00.000Z' }]
    })
    const state = fixture(initial)
    const original = message({
      id: 'msg_original',
      seq: 20,
      mine: true,
      senderUserId: userIdOfGumbo(1)
    })
    // Discovery's page: the original and a row it keeps out of the history.
    const discovered = view({
      ...initial,
      historyBefore: 20,
      messages: [original, message({ id: 'msg_held', seq: 100 }), reply]
    })
    const ancient = message({ id: 'msg_ancient', seq: 5 })
    const exhausted = view({
      ...discovered,
      hasEarlier: false,
      historyBefore: 5,
      messages: [ancient, ...discovered.messages]
    })
    const pages = [discovered, exhausted]
    state.setLoad(async () => {
      const next = pages.shift() ?? exhausted
      state.update(next)
      return next
    })
    await render(screen(state.engine))
    for (let tries = 0; tries < 50 && state.loads < 1; tries++)
      await act(async () => {
        await wait(40)
      })
    expect(state.loads, 'Discovery read one page').equals(1)
    expect(
      host!.querySelector('[data-testid="chat-message-body-msg_held"]'),
      'Discovery keeps its page out of the history'
    ).equals(null)
    await click('chat-pinned-summary')
    for (
      let tries = 0;
      tries < 100 &&
      host!.querySelector('[data-testid="chat-bubble-msg_ancient"]') == null &&
      host!.querySelector('[data-testid="chat-history-jump-retry"]') == null;
      tries++
    )
      await act(async () => {
        await wait(40)
      })
    expect(
      host!.querySelector('[data-testid="chat-history-jump-retry"]'),
      'The jump does not stop at the held-back rows'
    ).equals(null)
    expect(state.loads, 'It read the page with the pinned message').equals(2)
    expect(
      host!.querySelector('[data-testid="chat-bubble-msg_ancient"]')
    ).not.equals(null)
    expect(
      host!.querySelector('[data-testid="chat-message-body-msg_held"]'),
      'The held-back rows are revealed on the way'
    ).not.equals(null)
  })
})

describe('attention discovery longer than one page budget', function () {
  this.timeout(20000)
  const target = message({
    id: 'msg_mention',
    seq: 1450,
    mentions: [userIdOfGumbo(1)]
  })
  /** A first visit (no read cursor yet: 0) to 1,500 envelopes. */
  const at = (historyBefore: number): ConversationView =>
    view({
      conversation: { ...view().conversation, lastSeq: 1500 },
      readsReady: true,
      ownReadSeq: 0,
      historyBefore,
      hasEarlier: true,
      messages: [target]
    })
  const shown = (id: string): boolean =>
    host!.querySelector(`[data-testid="${id}"]`) != null
  async function settle(done: () => boolean): Promise<void> {
    for (let tries = 0; tries < 100 && !done(); tries++)
      await act(async () => {
        await wait(40)
      })
  }

  it('keeps loading through further batches and ends with a count and no Retry', async function () {
    const state = fixture(at(1401))
    const during: Array<{ loading: boolean; retry: boolean }> = []
    state.setLoad(async () => {
      during.push({
        loading: shown('chat-attention-loading'),
        retry: shown('chat-attention-retry')
      })
      const next = at(1401 - 100 * state.loads)
      state.update(next)
      return next
    })
    // A reader above the newest message, so the mention below it counts.
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: 0,
      followNewest: false
    })
    const owner = new ChatDraftOwner(workspace)
    await render(screen(state.engine, owner))
    await settle(
      () => owner.attention('cnv_1')?.complete === true && state.loads >= 14
    )
    // 14 pages back to the boundary: more than the 12 one batch may load.
    expect(state.loads).equals(14)
    expect(during).length(14)
    expect(
      during.every(seen => seen.loading && !seen.retry),
      'Every page loads under the loading indication, never the failed state'
    ).equals(true)
    expect(owner.attention('cnv_1')!.boundary).equals(0)
    expect(owner.attention('cnv_1')!.complete).equals(true)
    expect(shown('chat-attention-retry')).equals(false)
    expect(shown('chat-attention-loading')).equals(false)
    await measureBodies({ msg_mention: 900 })
    expect(
      host!.querySelector('[data-testid="chat-attention-count"]')?.textContent
    ).equals('1')
  })

  it('still offers Retry when a page does not move the cursor back', async function () {
    const state = fixture(at(1401))
    state.setLoad(async () => {
      const next = at(1401)
      state.update(next)
      return next
    })
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    await render(screen(state.engine, owner))
    await settle(() => shown('chat-attention-retry'))
    expect(shown('chat-attention-retry')).equals(true)
    expect(shown('chat-attention-loading')).equals(false)
    expect(state.loads).equals(1)
    expect(owner.attention('cnv_1')!.complete).equals(false)
  })
})

describe('attention history measured page ownership', function () {
  it('waits for delayed mounted quote layout before requesting another raw page and preserves the same physical reader', async function () {
    const current = message({
      id: 'msg_current',
      seq: 300,
      body: 'Reader stays here'
    })
    const initial = view({
      conversation: { ...view().conversation, lastSeq: 300 },
      ownReadSeq: 200,
      historyBefore: 280,
      hasEarlier: true,
      messages: [current]
    })
    const state = fixture(initial)
    let first!: (value: ConversationView) => void
    state.setLoad(
      async () =>
        await new Promise(resolve => {
          first = resolve
        })
    )
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: 'Keep this draft',
      picked: [],
      scrollOffset: 300,
      hasScrollPosition: true,
      followNewest: false,
      scrollAnchor: { id: current.id, relativeY: 100 }
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(screen(state.engine, owner))
    const nativeRow = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-row-msg_current"]'
    )! as HTMLElement & { measureLayout: (...args: unknown[]) => void }
    const callbacks: Array<() => void> = []
    let hold = true
    const original = nativeRow.measureLayout
    Object.defineProperty(nativeRow, 'measureLayout', {
      configurable: true,
      get:
        () =>
        (...args: unknown[]) => {
          const success = args[1] as (
            x: number,
            y: number,
            width: number,
            height: number
          ) => void
          if (hold)
            callbacks.push(() => {
              success(0, 460, 360, 100)
            })
          else success(0, 460, 360, 100)
        },
      set: () => {}
    })
    try {
      expect(state.loads).equals(1)
      const second = { ...initial, historyBefore: 240 }
      state.setLoad(async () => {
        const terminal = { ...initial, historyBefore: 190, hasEarlier: false }
        state.update(terminal)
        return terminal
      })
      await act(async () => {
        state.update(second)
        first(second)
        await wait(70)
      })
      await until(() => callbacks.length > 0)
      expect(
        callbacks.length,
        'A mounted reader measurement is pending'
      ).greaterThan(0)
      expect(
        state.loads,
        'A second page cannot replace unsettled restoration ownership'
      ).equals(1)
      await act(async () => {
        hold = false
        for (const callback of callbacks.splice(0)) callback()
        await wait(100)
      })
      await until(() => state.loads === 2)
      expect(state.loads).equals(2)
      expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
        id: current.id,
        relativeY: 100
      })
      expect(owner.draft('cnv_1').scrollOffset).equals(360)
      expect(owner.draft('cnv_1').text).equals('Keep this draft')
      await until(
        () =>
          node.querySelector('[data-testid="chat-attention-loading"]') == null
      )
      expect(
        node.querySelector('[data-testid="chat-attention-loading"]')
      ).equals(null)
    } finally {
      Object.defineProperty(nativeRow, 'measureLayout', {
        configurable: true,
        writable: true,
        value: original
      })
    }
  })
})

/** The app has no theme chooser; mounted scoped themes prove these changed surfaces. */
describe('changed chat surfaces in scoped light and dark themes', function () {
  for (const theme of [tsBallpark, tsDark])
    it(`renders shared identity, history, information, pins, actions and mentions in ${theme.isDark ? 'dark' : 'light'}`, async function () {
      const current = view({
        conversation: {
          ...view().conversation,
          title: 'Harbor Members',
          scopeName: 'Harbor'
        },
        messages: [
          message({ body: 'Current verified words', senderName: 'Aaron Judge' })
        ]
      })
      const state = fixture(current)
      const css = (color: string): string => {
        const node = document.createElement('span')
        node.style.color = color
        return node.style.color
      }
      const text = (value: string, within: ParentNode = host!): HTMLElement => {
        const found = [...within.querySelectorAll<HTMLElement>('*')].find(
          node => node.textContent === value && node.childElementCount === 0
        )
        expect(found, value).not.equals(undefined)
        return found!
      }
      let node = await render(
        <ChatConversationIdentity
          conversation={current.conversation}
          onPress={() => {}}
        />,
        theme
      )
      expect(getComputedStyle(text('Harbor', node)).color).equals(
        css(theme.headerTextColor)
      )
      node = await render(
        <ChatListScreen
          engine={state.engine}
          onOpen={() => {}}
          onNewMessage={() => {}}
        />,
        theme
      )
      expect(getComputedStyle(text('Harbor', node)).color).equals(
        css(theme.primaryTextColor)
      )
      node = await render(screen(state.engine), theme)
      expect(
        getComputedStyle(text('Current verified words', node)).color
      ).equals(css(theme.primaryTextColor))
      const input = node.querySelector<HTMLTextAreaElement>(
        '[data-testid="chat-composer"]'
      )!
      expect(getComputedStyle(input).color).equals(css(theme.inputTextColor))
      expect(
        node.querySelector('[data-testid="chat-composer-band"]')
      ).not.equals(null)
      node = await render(
        <ChatInfoScreen
          engine={state.engine}
          client={{ leaveDm: async () => ({ closed: false }) }}
          userId={userIdOfGumbo(1)}
          conversationId="cnv_1"
          onLeft={() => {}}
        />,
        theme
      )
      expect(
        getComputedStyle(
          text('Harbor', node.querySelector('[data-testid="chat-info-hero"]')!)
        ).color
      ).equals(css(theme.primaryTextColor))
      node = await render(
        <PinnedMessageSummary
          hold={NO_HOLD}
          from={undefined}
          pins={[{ messageId: 'msg_1', pinnedAt: '2027-04-01T00:00:00Z' }]}
          messages={current.messages}
          onJump={() => {}}
          onOpenList={() => {}}
        />,
        theme
      )
      expect(
        getComputedStyle(text('Current verified words', node)).color
      ).equals(css(theme.primaryTextColor))
      node = await render(
        <MessageMenu
          message={current.messages[0]}
          actions={['reply', 'copy']}
          desktop
          onClose={() => {}}
          onReply={() => {}}
          onReact={() => {}}
          onMoreEmoji={() => {}}
          onDelete={() => {}}
        />,
        theme
      )
      expect(getComputedStyle(text('Copy text', node)).color).equals(
        css(theme.activeColor)
      )
      node = await render(
        <MentionPicker
          members={[{ ...current.members[0], shortName: 'Shohei Ohtani' }]}
          onSelect={() => {}}
          onClose={() => {}}
        />,
        theme
      )
      expect(getComputedStyle(text('Shohei Ohtani', node)).color).equals(
        css(theme.primaryTextColor)
      )
      expect(getComputedStyle(text('Cancel', node)).color).equals(
        css(theme.dangerColor)
      )
    })
})

async function until(ready: () => boolean, timeout = 1800): Promise<void> {
  const deadline = Date.now() + timeout
  while (!ready() && Date.now() < deadline)
    await act(async () => {
      await wait(20)
    })
  expect(ready(), 'Expected public layout or request transition').equals(true)
}
interface NativeReadingCallbacks {
  onContentSizeChange: (width: number, height: number) => void
  onScrollBeginDrag: () => void
  onMomentumScrollBegin: () => void
  onScroll: (event: unknown) => void
  onScrollEndDrag: (event: unknown) => void
  onMomentumScrollEnd: (event: unknown) => void
}
/** Observe the rendered native ScrollView callbacks for a mounted unit test. */
function readingCallbacks(node: HTMLElement): NativeReadingCallbacks {
  interface Fiber {
    memoizedProps?: NativeReadingCallbacks & { onContentSizeChange?: unknown }
    return?: Fiber
  }
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'))!
  let fiber = (node as unknown as Record<string, Fiber | undefined>)[key]
  while (fiber != null) {
    if (typeof fiber.memoizedProps?.onContentSizeChange === 'function')
      return fiber.memoizedProps
    fiber = fiber.return
  }
  throw new Error('Mounted message ScrollView missing')
}
function nativeEvent(offset: number): unknown {
  return {
    nativeEvent: {
      contentOffset: { x: 0, y: offset },
      contentSize: { width: 360, height: 3000 },
      layoutMeasurement: { width: 360, height: 844 }
    }
  }
}
describe('attention gestures, long quotes and retry intent', function () {
  it('consumes a skipped leading body exactly once during native drag and momentum callbacks', async function () {
    const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    restorePlatform = () => {
      Object.defineProperty(Platform, 'OS', saved)
    }
    const target = message({
      id: 'msg_native',
      seq: 220,
      mentions: [userIdOfGumbo(1)]
    })
    const state = fixture(view({ ownReadSeq: 200, messages: [target] }))
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const node = await render(screen(state.engine, owner))
    await measureBodies({ msg_native: 1200 })
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const callbacks = readingCallbacks(history)
    const body = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-body-msg_native"]'
    )!
    await act(async () => {
      callbacks.onScrollBeginDrag()
      await wait()
    })
    expect(owner.attention('cnv_1')!.seen.size).equals(0)
    await act(async () => {
      body.getBoundingClientRect = () => rect(-80, 2000)
      callbacks.onScroll(nativeEvent(1300))
      await wait(60)
    })
    expect(
      owner.attention('cnv_1')!.seen.has(target.id),
      'One authoritative native event retains manual-past visibility'
    ).equals(true)
    await act(async () => {
      callbacks.onScrollEndDrag(nativeEvent(1300))
      callbacks.onMomentumScrollBegin()
      callbacks.onMomentumScrollEnd(nativeEvent(1400))
      await wait()
    })
    expect(owner.attention('cnv_1')!.seen.size).equals(1)
    expect(node.querySelector('[data-testid="chat-attention-count"]')).equals(
      null
    )
  })
  for (const failMeasurement of [false, true])
    it(`anchors a long-quote attention jump through resize and ${failMeasurement ? 'failed measurement then Retry' : 'direct measurement'}`, async function () {
      const original = message({
        id: 'msg_original',
        seq: 20,
        senderUserId: userIdOfGumbo(1),
        mine: true
      })
      const target = message({
        id: 'msg_quoted',
        seq: 220,
        quote: {
          id: original.id,
          authorId: userIdOfGumbo(1),
          authorName: 'Aaron Judge',
          snippet: 'A long verified quote',
          status: 'ok'
        }
      })
      const initial = view({
        ownReadSeq: 200,
        historyBefore: 20,
        messages: [original, target]
      })
      const state = fixture(initial)
      const workspace = newChatWorkspaceState()
      workspace.drafts.set('cnv_1', {
        text: '',
        picked: [],
        scrollOffset: 0,
        hasScrollPosition: true,
        followNewest: false
      })
      const owner = new ChatDraftOwner(workspace)
      const node = await render(screen(state.engine, owner))
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const content = history.firstElementChild as HTMLElement
      const frame = node.querySelector<HTMLElement>(
        '[data-testid="chat-viewport"]'
      )!
      frame.getBoundingClientRect = () => rect(0, 844)
      history.getBoundingClientRect = () => rect(0, 844)
      content.getBoundingClientRect = () => rect(-history.scrollTop, 3000)
      Object.defineProperties(history, {
        clientHeight: { configurable: true, value: 844 },
        scrollHeight: { configurable: true, value: 3000 }
      })
      history.scroll = options => {
        history.scrollTop = Math.min(
          (options as ScrollToOptions).top ?? 0,
          history.scrollHeight - history.clientHeight
        )
      }
      const row = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-row-msg_quoted"]'
      )!
      const body = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-body-msg_quoted"]'
      )!
      // The rows sit below the content's own top padding, as in a browser.
      const opened = parseFloat(content.style.paddingTop)
      const lower = (): number => parseFloat(content.style.paddingTop) - opened
      row.getBoundingClientRect = () =>
        rect(600 + lower() - history.scrollTop, 2400)
      body.getBoundingClientRect = () =>
        rect(1200 + lower() - history.scrollTop, 1800)
      for (const [element, parent, top, height] of [
        [content, history, 0, 3000],
        [row, content, 600, 2400],
        [body, content, 1200, 1800]
      ] as const) {
        Object.defineProperties(element, {
          offsetParent: { configurable: true, value: parent },
          offsetTop: {
            configurable: true,
            get: () => (element === content ? top : top + lower())
          },
          offsetWidth: { configurable: true, value: 360 },
          offsetHeight: { configurable: true, value: height }
        })
      }

      await layout(history, 0, 844)
      await layout(content, 0, 3000)
      await layout(row, 600, 2400)
      await layout(body, 600, 1800)
      await until(
        () => node.querySelector('[data-testid="chat-attention-count"]') != null
      )
      const measureDescriptor = Object.getOwnPropertyDescriptor(
        row,
        'measureLayout'
      )!
      if (failMeasurement)
        Object.defineProperty(row, 'measureLayout', {
          configurable: true,
          get:
            () =>
            (
              _content: unknown,
              success: (
                x: number,
                y: number,
                width: number,
                height: number
              ) => void
            ) => {
              success(0, 0, 0, 0)
            },
          set: () => {}
        })
      await click('chat-attention-count')
      if (failMeasurement) {
        expect(
          node.querySelector('[data-testid="chat-history-jump-cancel"]')
        ).not.equals(null)
        expect(owner.attention('cnv_1')!.seen.has(target.id)).equals(false)
        await until(
          () =>
            node.querySelector('[data-testid="chat-history-jump-retry"]') !=
            null,
          2800
        )
        expect(owner.attention('cnv_1')!.seen.has(target.id)).equals(false)
        Object.defineProperty(row, 'measureLayout', measureDescriptor)
        await click('chat-history-jump-retry')
      }
      await until(() => history.scrollTop === 1144)
      expect(
        node.querySelector('[data-testid="chat-jump-latest"]'),
        'The jump left the reader above the end of the history'
      ).not.equals(null)
      expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
        id: target.id,
        relativeY: -544,
        bodyInset: 600
      })
      expect(body.getBoundingClientRect().top).equals(56)
      await layout(
        node.querySelector<HTMLElement>('[data-testid="chat-composer-band"]')!,
        0,
        120
      )
      await act(async () => {
        await wait(60)
      })
      expect(body.getBoundingClientRect().top).equals(56)
      // Adding the first personal pin grows the measured top band.
      await act(async () => {
        state.update({
          ...initial,
          pins: [{ messageId: target.id, pinnedAt: '2027-04-01T00:00:00Z' }]
        })
        await wait()
      })
      await layout(
        node.querySelector<HTMLElement>('[data-testid="chat-pinned-content"]')!,
        0,
        56
      )
      await until(() => body.getBoundingClientRect().top === 120)
      expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
        id: target.id,
        relativeY: -480,
        bodyInset: 600
      })
      const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'ios'
      })
      restorePlatform = () => {
        Object.defineProperty(Platform, 'OS', savedPlatform)
      }
      await act(async () => {
        const callbacks = readingCallbacks(history)
        callbacks.onScrollBeginDrag()
        history.scrollTop = 2130
        callbacks.onScroll(nativeEvent(2130))
        await wait()
      })
      expect(owner.draft('cnv_1').scrollOffset).equals(2130)
      expect(
        owner.draft('cnv_1').followNewest,
        'Within the ordinary 48px follow threshold'
      ).equals(true)
      // The live edge offers no Latest.
      await untilGone(
        () => node.querySelector('[data-testid="chat-jump-latest"]'),
        'Go to latest'
      )
      await act(async () => {
        const callbacks = readingCallbacks(history)
        callbacks.onScrollBeginDrag()
        history.scrollTop = 2000
        callbacks.onScroll(nativeEvent(2000))
        await wait()
      })
      expect(owner.draft('cnv_1').followNewest).equals(false)
      await click('chat-jump-latest')
      expect(history.scrollTop, 'Latest reaches the exact end').equals(2156)
      await untilGone(
        () => node.querySelector('[data-testid="chat-jump-latest"]'),
        'Go to latest'
      )
    })
  it('queues Retry while a cancelled old discovery response still owns the history coordinator', async function () {
    const initial = view({
      conversation: { ...view().conversation, lastSeq: 300 },
      ownReadSeq: 200,
      historyBefore: 280,
      hasEarlier: true,
      messages: []
    })
    const state = fixture(initial)
    let finish!: (value: ConversationView) => void
    state.setLoad(
      async () =>
        await new Promise(resolve => {
          finish = resolve
        })
    )
    const node = await render(screen(state.engine))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    expect(state.loads).equals(1)
    await act(async () => {
      history.dispatchEvent(
        new window.WheelEvent('wheel', { deltaY: 100, bubbles: true })
      )
      await wait()
    })
    expect(
      node.querySelector('[data-testid="chat-attention-retry"]')
    ).not.equals(null)
    await click('chat-attention-retry')
    expect(state.loads, 'Retry never launches a parallel page').equals(1)
    state.setLoad(async () => {
      const terminal = { ...initial, historyBefore: 190, hasEarlier: false }
      state.update(terminal)
      return terminal
    })
    await act(async () => {
      const next = { ...initial, historyBefore: 240 }
      state.update(next)
      finish(next)
      await wait()
    })
    await until(() => state.loads === 2)
    await until(
      () => node.querySelector('[data-testid="chat-attention-loading"]') == null
    )
    expect(node.querySelector('[data-testid="chat-attention-retry"]')).equals(
      null
    )
  })
})

describe('attention cancellation preserves the current follow intent', function () {
  for (const manual of [false, true, 'end'] as const)
    it(
      manual === 'end'
        ? 'keeps follow-end on a no-motion wheel at the actual end before the first content callback'
        : `keeps ${manual ? 'a newer manual reader' : 'initial follow-end'} while a non-arriving history page precedes the first content callback`,
      async function () {
        const current = message({
          id: 'msg_initial_reader',
          seq: 290,
          mentions: [userIdOfGumbo(1)]
        })
        const tail = message({
          id: 'msg_initial_tail',
          seq: 300,
          senderUserId: userIdOfGumbo(1)
        })
        const initial = view({
          conversation: { ...view().conversation, lastSeq: 300 },
          ownReadSeq: 200,
          historyBefore: 280,
          hasEarlier: true,
          messages: [current, tail]
        })
        const state = fixture(initial)
        let opened!: (next: ConversationView) => void
        let finish!: (next: ConversationView) => void
        state.setOpen(
          async () =>
            await new Promise(resolve => {
              opened = resolve
            })
        )
        state.setLoad(
          async () =>
            await new Promise(resolve => {
              finish = resolve
            })
        )
        const owner = new ChatDraftOwner(newChatWorkspaceState())
        const node = await render(screen(state.engine, owner))
        const history = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-history"]'
        )!
        let extent = 3000
        Object.defineProperties(history, {
          clientHeight: { configurable: true, value: 844 },
          scrollHeight: { configurable: true, get: () => extent }
        })
        history.getBoundingClientRect = () => rect(0, 844)
        history.scrollTop = manual === 'end' ? 2156 : 61
        history.scroll = options => {
          history.scrollTop = Math.min(
            (options as ScrollToOptions).top ?? 0,
            extent - 844
          )
          readingCallbacks(history).onScroll(nativeEvent(history.scrollTop))
        }
        for (const [id, y] of [
          [current.id, 200],
          [tail.id, 2500]
        ] as const) {
          const row = node.querySelector<HTMLElement>(
            `[data-testid="chat-message-row-${id}"]`
          )!
          row.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
          Object.defineProperty(row, 'measureLayout', {
            configurable: true,
            get:
              () =>
              (
                _parent: unknown,
                done: (
                  x: number,
                  y: number,
                  width: number,
                  height: number
                ) => void
              ) => {
                done(0, y, 360, 100)
              },
            set: () => {}
          })
          const body = node.querySelector<HTMLElement>(
            `[data-testid="chat-message-body-${id}"]`
          )!
          body.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
          await layout(row, y, 100)
        }
        await layout(history, 0, 844)
        await act(async () => {
          opened(initial)
          await wait()
        })
        await until(() => state.loads === 1)
        if (manual === true)
          await act(async () => {
            history.dispatchEvent(
              new window.WheelEvent('wheel', { deltaY: 239, bubbles: true })
            )
            history.scrollTop = 300
            history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
            await wait()
          })
        if (manual === 'end') {
          await act(async () => {
            history.dispatchEvent(
              new window.WheelEvent('wheel', { deltaY: 1, bubbles: true })
            )
            await wait()
          })
          expect(
            history.scrollTop,
            'The outward wheel has no physical motion'
          ).equals(2156)
          extent = 3500
        }
        const expected = manual === true ? 300 : extent - 844
        await act(async () => {
          readingCallbacks(history).onContentSizeChange(360, extent)
          await wait()
        })
        expect(
          history.scrollTop,
          'The first content callback follows only the still-owned end'
        ).equals(expected)
        await act(async () => {
          const next = { ...initial, historyBefore: 190, hasEarlier: false }
          state.update(next)
          finish(next)
          await wait()
        })
        await until(
          () =>
            node.querySelector('[data-testid="chat-attention-loading"]') == null
        )
        expect(
          history.scrollTop,
          'Completing old history cannot reinstate the initially captured top over active follow intent'
        ).equals(expected)
        if (manual !== true)
          expect(owner.attention('cnv_1')!.seen.has(current.id)).equals(false)
        expect(state.loads).equals(1)
      }
    )

  it('follows an arrival after explicit Latest while an older discovery response remains pending', async function () {
    const initial = view({
      conversation: { ...view().conversation, lastSeq: 300 },
      ownReadSeq: 200,
      historyBefore: 280,
      hasEarlier: true,
      messages: [message({ id: 'msg_reader', seq: 300 })]
    })
    const state = fixture(initial)
    let finish!: (value: ConversationView) => void
    state.setLoad(
      async () =>
        await new Promise(resolve => {
          finish = resolve
        })
    )
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: 'Unsent words',
      picked: [],
      hasScrollPosition: true,
      followNewest: false,
      scrollOffset: 100
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(screen(state.engine, owner))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    let extent = 3000
    Object.defineProperties(history, {
      clientHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, get: () => extent }
    })
    history.scroll = options => {
      history.scrollTop = Math.min(
        (options as ScrollToOptions).top ?? 0,
        history.scrollHeight - history.clientHeight
      )
    }
    await layout(history, 0, 844)
    await layout(history.firstElementChild as HTMLElement, 0, extent)
    expect(state.loads).equals(1)
    await click('chat-jump-latest')
    expect(history.scrollTop).equals(2156)
    const arrived = {
      ...initial,
      conversation: { ...initial.conversation, lastSeq: 301 },
      messages: [
        ...initial.messages,
        message({ id: 'msg_arrival', seq: 301, mentions: [userIdOfGumbo(1)] })
      ]
    }
    await act(async () => {
      extent = 3500
      state.update(arrived)
      await wait()
    })
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, extent)
      await wait()
    })
    expect(
      history.scrollTop,
      'The arriving extent follows the current Latest intent'
    ).equals(2656)
    await act(async () => {
      const next = { ...arrived, historyBefore: 190, hasEarlier: false }
      state.update(next)
      finish(next)
      await wait()
    })
    await until(
      () => node.querySelector('[data-testid="chat-attention-loading"]') == null
    )
    expect(history.scrollTop).equals(2656)
    expect(owner.draft('cnv_1').text).equals('Unsent words')
  })
})

describe('new web reader initial follow acknowledgement', function () {
  it('acknowledges a populated short reader at its actual end without a scroll event', async function () {
    const current = message({
      id: 'msg_short_current',
      seq: 220,
      mentions: [userIdOfGumbo(1)]
    })
    const initial = view({
      messages: [current],
      ownReadSeq: 200,
      hasEarlier: false
    })
    const state = fixture(initial)
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const node = await render(screen(state.engine, owner))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const frame = node.querySelector<HTMLElement>(
      '[data-testid="chat-viewport"]'
    )!
    const row = node.querySelector<HTMLElement>(
      `[data-testid="chat-message-row-${current.id}"]`
    )!
    const body = node.querySelector<HTMLElement>(
      `[data-testid="chat-message-body-${current.id}"]`
    )!
    frame.getBoundingClientRect = () => rect(0, 844)
    history.getBoundingClientRect = () => rect(0, 844)
    row.getBoundingClientRect = () => rect(200, 100)
    body.getBoundingClientRect = () => rect(200, 100)
    Object.defineProperties(history, {
      clientWidth: { configurable: true, value: 360 },
      clientHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, value: 844 }
    })
    let scrollEvents = 0
    history.addEventListener('scroll', () => {
      scrollEvents++
    })
    history.scroll = () => {
      history.scrollTop = 0
    }
    await layout(row, 200, 100)
    await layout(history, 0, 844)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, 844)
      await wait()
    })
    await until(() => owner.attention('cnv_1')!.seen.has(current.id))
    expect(owner.attention('cnv_1')!.seen.has(current.id)).equals(true)
    expect(history.scrollTop).equals(0)
    expect(scrollEvents).equals(0)
    expect(owner.draft('cnv_1').followNewest).equals(true)
  })

  for (const contract of ['follow', 'visibility', 'manual'])
    it(`keeps ${contract} ownership across empty content, deferred history and a late zero acknowledgement`, async function () {
      const current = message({
        id: 'msg_cold_current',
        seq: 290,
        mentions: [userIdOfGumbo(1)]
      })
      const end = message({
        id: 'msg_cold_end',
        seq: 299,
        mentions: [userIdOfGumbo(1)]
      })
      const tail = message({
        id: 'msg_cold_tail',
        seq: 300,
        senderUserId: userIdOfGumbo(1)
      })
      const empty = view({
        conversation: { ...view().conversation, lastSeq: 300 },
        ownReadSeq: 200,
        historyBefore: 280,
        hasEarlier: true,
        messages: []
      })
      const populated = { ...empty, messages: [current, end, tail] }
      const state = fixture(empty)
      let opened!: (next: ConversationView) => void
      let finish!: (next: ConversationView) => void
      state.setOpen(
        async () =>
          await new Promise(resolve => {
            opened = resolve
          })
      )
      state.setLoad(
        async () =>
          await new Promise(resolve => {
            finish = resolve
          })
      )
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      const node = await render(screen(state.engine, owner))
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const frame = node.querySelector<HTMLElement>(
        '[data-testid="chat-viewport"]'
      )!
      let extent = 844
      const moves: number[] = []
      history.getBoundingClientRect = () => rect(0, 844)
      frame.getBoundingClientRect = () => rect(0, 844)
      Object.defineProperties(history, {
        clientWidth: { configurable: true, value: 360 },
        clientHeight: { configurable: true, value: 844 },
        scrollHeight: { configurable: true, get: () => extent }
      })
      history.scroll = options => {
        const y = Math.min((options as ScrollToOptions).top ?? 0, extent - 844)
        moves.push(y)
        history.scrollTop = y
        // Browser geometry changes before its throttled ScrollView acknowledgement.
      }
      await layout(history, 0, 844)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, extent)
        await wait()
      })
      expect(moves).contains(0)
      await act(async () => {
        extent = 3000
        state.update(populated)
        opened(populated)
        await wait()
      })
      await until(() => state.loads === 1)
      await until(
        () =>
          node.querySelector(`[data-testid="chat-message-row-${tail.id}"]`) !=
          null
      )
      for (const [id, y] of [
        [current.id, 300],
        [end.id, 2700],
        [tail.id, 2850]
      ] as const) {
        const row = node.querySelector<HTMLElement>(
          `[data-testid="chat-message-row-${id}"]`
        )!
        const body = node.querySelector<HTMLElement>(
          `[data-testid="chat-message-body-${id}"]`
        )!
        row.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
        body.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
        Object.defineProperty(row, 'measureLayout', {
          configurable: true,
          get:
            () =>
            (
              _parent: unknown,
              done: (
                x: number,
                y: number,
                width: number,
                height: number
              ) => void
            ) => {
              done(0, y, 360, 100)
            },
          set: () => {}
        })
        await layout(row, y, 100)
      }
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, extent)
        await wait()
      })
      if (contract === 'manual')
        await act(async () => {
          history.dispatchEvent(
            new window.WheelEvent('wheel', { deltaY: -2056, bubbles: true })
          )
          history.scrollTop = 100
          history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
          await wait()
        })
      await act(async () => {
        const next =
          contract === 'manual'
            ? { ...populated, historyBefore: 250 }
            : {
                ...populated,
                historyBefore: 190,
                hasEarlier: false,
                messages: [
                  message({
                    id: 'msg_cold_original',
                    seq: 190,
                    senderUserId: userIdOfGumbo(1)
                  }),
                  ...populated.messages
                ]
              }
        state.update(next)
        finish(next)
        await wait()
      })
      await until(
        () =>
          node.querySelector('[data-testid="chat-attention-loading"]') == null
      )
      if (contract === 'follow') {
        expect(
          moves,
          'A fresh pane retains the end request after the empty first extent'
        ).contains(2156)
        expect(history.scrollTop).equals(2156)
      } else if (contract === 'visibility') {
        expect(
          owner.attention('cnv_1')!.seen.has(current.id),
          'Provisional first-page bodies are not consumed'
        ).equals(false)
        expect(
          owner.attention('cnv_1')!.seen.has(end.id),
          'Even actual end autoack waits for current positioning proof'
        ).equals(false)
      } else {
        expect(
          history.scrollTop,
          'A newer genuine reader cancels initial follow'
        ).equals(100)
        expect(owner.draft('cnv_1').followNewest).equals(false)
        expect(owner.draft('cnv_1').scrollOffset).equals(100)
      }
      await act(async () => {
        // A delayed zero packet must acknowledge current physical geometry, not replay old offset0.
        readingCallbacks(history).onScroll(nativeEvent(0))
        await wait()
      })
      if (contract === 'manual') {
        expect(history.scrollTop).equals(100)
        expect(owner.draft('cnv_1').scrollOffset).equals(100)
        await until(
          () =>
            node.querySelector('[data-testid="chat-attention-retry"]') != null
        )
        expect(owner.attention('cnv_1')!.complete).equals(false)
        expect(owner.attention('cnv_1')!.seen.has(current.id)).equals(false)
        state.setLoad(async () => {
          const complete = {
            ...populated,
            historyBefore: 190,
            hasEarlier: false,
            messages: [
              message({
                id: 'msg_cold_original',
                seq: 190,
                senderUserId: userIdOfGumbo(1)
              }),
              ...populated.messages
            ]
          }
          state.update(complete)
          return complete
        })
        await click('chat-attention-retry')
        await until(
          () =>
            owner.attention('cnv_1')!.complete &&
            owner.attention('cnv_1')!.seen.has(current.id)
        )
        expect(owner.attention('cnv_1')!.seen.has(current.id)).equals(true)
        expect(history.scrollTop).equals(100)
        expect(owner.draft('cnv_1').scrollOffset).equals(100)
      } else {
        expect(history.scrollTop).equals(2156)
        expect(owner.draft('cnv_1').followNewest).equals(true)
        await until(() => owner.attention('cnv_1')!.seen.has(end.id))
        expect(owner.attention('cnv_1')!.seen.has(current.id)).equals(false)
      }
    })
})

describe('conversation information navigation reader ownership', function () {
  for (const { deferred, offset, following, label, gutter = false } of [
    {
      deferred: false,
      offset: 550,
      following: false,
      label: 'immediate reader'
    },
    { deferred: true, offset: 550, following: false, label: 'deferred reader' },
    { deferred: true, offset: 0, following: false, label: 'explicit zero' },
    { deferred: true, offset: 2156, following: true, label: 'follow-end' },
    {
      deferred: false,
      offset: 550,
      following: false,
      label: 'scrollbar gutter immediate',
      gutter: true
    },
    {
      deferred: true,
      offset: 550,
      following: false,
      label: 'scrollbar gutter deferred',
      gutter: true
    }
  ])
    it(`captures ${label} before information navigation without a physical scroll gesture`, async function () {
      restore = fakeWindowSize({ width: 1200, height: 844 })
      const current = message({ id: 'msg_info_reader', seq: 300 })
      const state = fixture(view({ messages: [current] }))
      const workspace = newChatWorkspaceState()
      const picked = {
        fileName: 'notes.pdf',
        contentType: 'application/pdf',
        bytes: new Uint8Array([1])
      }
      workspace.drafts.set('cnv_1', {
        text: 'Unsent information draft',
        replyTo: current,
        picked: [{ ...picked, stagedId: 'staged' }],
        hasScrollPosition: true,
        followNewest: following,
        scrollOffset: 0
      })
      let leave: (() => void) | undefined
      let captured: ReturnType<ChatDraftOwner['draft']> | undefined
      function Routes(): React.ReactElement {
        const [information, setInformation] = useState(false)
        return information ? (
          <>
            <button
              data-testid="reading-test-back"
              onClick={() => {
                setInformation(false)
              }}
            >
              Back
            </button>
            <ChatInfoScreen
              engine={state.engine}
              client={{ leaveDm: async () => ({ closed: false }) }}
              conversationId="cnv_1"
              userId={userIdOfGumbo(1)}
              onLeft={() => {}}
            />
          </>
        ) : (
          <ChatWorkspace
            engine={state.engine}
            userId={userIdOfGumbo(1)}
            state={workspace}
            conversationId="cnv_1"
            onOpen={() => {}}
            onMembers={() => {
              captured = workspace.drafts.get('cnv_1')
              const change = (): void => {
                setInformation(true)
              }
              if (deferred) leave = change
              else change()
            }}
            onNewMessage={() => {}}
            onTitle={() => {}}
          />
        )
      }
      const node = await render(<Routes />)
      const contentWidth = gutter ? 885 : 900
      const rowWidth = contentWidth - 48
      const scrollEvent = (top: number): unknown => ({
        nativeEvent: {
          contentOffset: { x: 0, y: top },
          contentSize: { width: contentWidth, height: 3000 },
          layoutMeasurement: { width: contentWidth, height: 844 }
        }
      })
      async function measuredReader(): Promise<{
        history: HTMLElement
        row: HTMLElement
      }> {
        const history = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-history"]'
        )!
        const row = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-row-msg_info_reader"]'
        )!
        history.getBoundingClientRect = () => new window.DOMRect(0, 0, 900, 844)
        ;(history.firstElementChild as HTMLElement).getBoundingClientRect =
          () => new window.DOMRect(0, -history.scrollTop, contentWidth, 3000)
        row.getBoundingClientRect = () =>
          new window.DOMRect(24, 1000 - history.scrollTop, rowWidth, 100)
        Object.defineProperties(history, {
          clientHeight: { configurable: true, value: 844 },
          clientWidth: { configurable: true, value: contentWidth },
          scrollHeight: { configurable: true, value: 3000 }
        })
        history.scroll = options => {
          history.scrollTop = Math.min(
            (options as ScrollToOptions).top ?? 0,
            2156
          )
          readingCallbacks(history).onScroll(scrollEvent(history.scrollTop))
        }
        Object.defineProperty(row, 'measureLayout', {
          configurable: true,
          value: (
            _parent: unknown,
            done: (x: number, y: number, width: number, height: number) => void
          ) => {
            done(24, 1000, rowWidth, 100)
          }
        })
        await layout(row, 1000, 100, rowWidth)
        await layout(history, 0, 844, 900)
        await act(async () => {
          readingCallbacks(history).onContentSizeChange(contentWidth, 3000)
          await wait()
        })
        return { history, row }
      }
      const before = await measuredReader()
      await act(async () => {
        // Public anchoring can move the DOM without a wheel/touch/key owner.
        before.history.scrollTop = offset
        readingCallbacks(before.history).onScroll(scrollEvent(offset))
        await wait()
      })
      const top = before.row.getBoundingClientRect().top
      expect(top).equals(1000 - offset)
      expect(workspace.drafts.get('cnv_1')?.scrollOffset).equals(
        following ? 2156 : 0
      )
      await click('chat-conversation-identity')
      if (deferred)
        await act(async () => {
          // The list may finish its navigation capture after another layout.
          readingCallbacks(before.history).onContentSizeChange(
            contentWidth,
            3000
          )
          await wait()
          leave!()
          await wait()
        })
      expect(node.querySelector('[data-testid="chat-info-hero"]')).not.equals(
        null
      )
      await click('reading-test-back')
      const returned = await measuredReader()
      expect(
        Math.abs(returned.row.getBoundingClientRect().top - top),
        'Row-relative reader anchor must survive information navigation'
      ).at.most(3)
      expect(captured?.scrollOffset).equals(offset)
      expect(captured?.scrollAnchor).deep.equals(
        offset === 0
          ? undefined
          : {
              id: current.id,
              relativeY: 1000 - offset,
              // Saved partly under the header and band it was read under.
              ...(1000 - offset < 104 ? { readableTop: 104 } : {})
            }
      )
      expect(captured?.followNewest).equals(following)
      expect(workspace.drafts.get('cnv_1')?.text).equals(
        'Unsent information draft'
      )
      expect(workspace.drafts.get('cnv_1')?.replyTo?.id).equals(current.id)
      expect(workspace.drafts.get('cnv_1')?.picked).deep.equals([
        { ...picked, stagedId: 'staged' }
      ])
    })

  for (const answered of [true, false])
    it(`measures a phone reader where the keyboard left it before information navigation (${answered ? 'measured' : 'measurement never answers'})`, async function () {
      restore = fakeWindowSize({ width: 1200, height: 844 })
      const current = message({ id: 'msg_keyboard_reader', seq: 300 })
      const state = fixture(view({ messages: [current] }))
      const workspace = newChatWorkspaceState()
      workspace.drafts.set('cnv_1', {
        text: '',
        picked: [],
        hasScrollPosition: true,
        followNewest: false,
        scrollOffset: 0
      })
      let members = 0
      let captured: ReturnType<ChatDraftOwner['draft']> | undefined
      const node = await render(
        <ChatWorkspace
          engine={state.engine}
          userId={userIdOfGumbo(1)}
          state={workspace}
          conversationId="cnv_1"
          onOpen={() => {}}
          onMembers={() => {
            members += 1
            captured = workspace.drafts.get('cnv_1')
          }}
          onNewMessage={() => {}}
          onTitle={() => {}}
        />
      )
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const row = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-row-msg_keyboard_reader"]'
      )!
      const scrollEvent = (top: number): unknown => ({
        nativeEvent: {
          contentOffset: { x: 0, y: top },
          contentSize: { width: 900, height: 3000 },
          layoutMeasurement: { width: 900, height: 844 }
        }
      })
      history.getBoundingClientRect = () => new window.DOMRect(0, 0, 900, 844)
      ;(history.firstElementChild as HTMLElement).getBoundingClientRect = () =>
        new window.DOMRect(0, -history.scrollTop, 900, 3000)
      row.getBoundingClientRect = () =>
        new window.DOMRect(24, 1000 - history.scrollTop, 852, 100)
      Object.defineProperties(history, {
        clientHeight: { configurable: true, value: 844 },
        clientWidth: { configurable: true, value: 900 },
        scrollHeight: { configurable: true, value: 3000 }
      })
      history.scroll = options => {
        history.scrollTop = Math.min(
          (options as ScrollToOptions).top ?? 0,
          2156
        )
        readingCallbacks(history).onScroll(scrollEvent(history.scrollTop))
      }
      Object.defineProperty(row, 'measureLayout', {
        configurable: true,
        value: (
          _parent: unknown,
          done: (x: number, y: number, width: number, height: number) => void
        ) => {
          done(24, 1000, 852, 100)
        }
      })
      await layout(row, 1000, 100, 852)
      await layout(history, 0, 844, 900)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(900, 3000)
        history.scrollTop = 550
        readingCallbacks(history).onScroll(scrollEvent(550))
        await wait()
      })
      // The keyboard leaving moved the content 47 lower without a scroll
      // event. Only a window measurement sees where the row is now.
      type Measure = (
        done: (x: number, y: number, width: number, height: number) => void
      ) => void
      const windowAt = (
        node: HTMLElement,
        top: number,
        height: number
      ): void => {
        Object.defineProperty(node, 'measureInWindow', {
          configurable: true,
          get: (): Measure => done => {
            if (answered) done(24, top, 852, height)
          },
          set: () => {}
        })
      }
      windowAt(row, 40 + 450 + 47, 100)
      windowAt(history, 40, 844)
      const identity = node.querySelector<HTMLElement>(
        '[data-testid="chat-conversation-identity"]'
      )!
      const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      await act(async () => {
        Object.defineProperty(Platform, 'OS', { ...saved, value: 'ios' })
        try {
          identity.click()
        } finally {
          Object.defineProperty(Platform, 'OS', saved)
        }
        await wait()
      })
      await until(() => members > 0)
      expect(members).equals(1)
      expect(
        captured?.scrollAnchor,
        answered
          ? 'Back restores where the person last saw the row'
          : 'A phone that never answers keeps the remembered reader'
      ).deep.equals({
        id: current.id,
        relativeY: answered ? 497 : 450
      })
      expect(captured?.scrollOffset).equals(550)
    })
})

describe('conversation width reflow reader ownership', function () {
  it('keeps a genuine reader through transient widths and rejects a delayed old-width row measurement', async function () {
    const windowSize = { width: 1200, height: 844 }
    restore = fakeWindowSize(windowSize)
    const current = message({ id: 'msg_width_reader', seq: 300 })
    const state = fixture(view({ messages: [current] }))
    const workspace = newChatWorkspaceState()
    const picked = {
      fileName: 'notes.pdf',
      contentType: 'application/pdf',
      bytes: new Uint8Array([1])
    }
    workspace.drafts.set('cnv_1', {
      text: 'Unsent width draft',
      replyTo: current,
      picked: [{ ...picked, stagedId: 'staged' }],
      scrollOffset: 600,
      hasScrollPosition: true,
      followNewest: false,
      scrollAnchor: { id: current.id, relativeY: 100 }
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(screen(state.engine, owner))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const content = history.firstElementChild as HTMLElement
    const row = node.querySelector<HTMLElement>(
      `[data-testid="chat-message-row-${current.id}"]`
    )!
    let paneWidth = 900
    let rowY = 700
    let extent = 3000
    let hold = false
    const moves: number[] = []
    const held: Array<() => void> = []
    const box = (top: number, height: number): DOMRect =>
      new window.DOMRect(0, top, paneWidth, height)
    history.getBoundingClientRect = () => box(0, 844)
    content.getBoundingClientRect = () => box(-history.scrollTop, extent)
    row.getBoundingClientRect = () => box(rowY - history.scrollTop, 100)
    Object.defineProperties(history, {
      clientHeight: { configurable: true, value: 844 },
      clientWidth: { configurable: true, get: () => paneWidth },
      scrollHeight: { configurable: true, get: () => extent }
    })
    history.scroll = options => {
      const top = Math.min((options as ScrollToOptions).top ?? 0, extent - 844)
      moves.push(top)
      history.scrollTop = top
      readingCallbacks(history).onScroll(nativeEvent(top))
    }
    Object.defineProperty(row, 'measureLayout', {
      configurable: true,
      get:
        () =>
        (
          _parent: unknown,
          done: (x: number, y: number, width: number, height: number) => void
        ) => {
          const y = rowY
          const width = paneWidth
          const deliver = (): void => {
            done(0, y, width, 100)
          }
          if (hold) held.push(deliver)
          else deliver()
        },
      set: () => {}
    })
    await layout(row, rowY, 100, paneWidth)
    await layout(history, 0, 844, paneWidth)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(paneWidth, extent)
      await wait()
    })
    await until(() => moves.includes(600))
    await act(async () => {
      history.dispatchEvent(
        new window.WheelEvent('wheel', { deltaY: 50, bubbles: true })
      )
      history.scrollTop = 650
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait()
    })
    expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
      id: current.id,
      relativeY: 50
    })
    moves.length = 0
    await act(async () => {
      windowSize.width = 390
      window.dispatchEvent(new window.Event('resize'))
      await wait()
    })
    paneWidth = 70
    rowY = 26000
    extent = 30000
    hold = true
    await layout(row, rowY, 100, paneWidth)
    await layout(history, 0, 844, paneWidth)
    expect(
      moves,
      'New-width rows cannot be clamped against old-width content'
    ).deep.equals([])
    expect(
      owner.draft('cnv_1').scrollAnchor,
      'Reflow cannot replace the owned reader with a transient row coordinate'
    ).deep.equals({ id: current.id, relativeY: 50 })
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(paneWidth, extent)
      await wait()
    })
    await until(() => held.length > 0)
    paneWidth = 390
    rowY = 3000
    extent = 5000
    hold = false
    await act(async () => {
      ;(
        history as HTMLElement & {
          __reactLayoutHandler: (event: unknown) => void
        }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: paneWidth, height: 844 } }
      })
      readingCallbacks(history).onContentSizeChange(paneWidth, extent)
      for (const deliver of held.splice(0)) deliver()
      await wait()
    })
    await until(() => history.scrollTop === 2950)
    expect(
      moves,
      'An old70px measurement never promotes its obsolete coordinate'
    ).not.contains(25950)
    expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
      id: current.id,
      relativeY: 50
    })
    await act(async () => {
      windowSize.width = 1200
      window.dispatchEvent(new window.Event('resize'))
      await wait()
    })
    paneWidth = 900
    rowY = 700
    extent = 3000
    await layout(row, rowY, 100, paneWidth)
    await layout(history, 0, 844, paneWidth)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(paneWidth, extent)
      await wait()
    })
    await until(() => history.scrollTop === 650)
    expect(row.getBoundingClientRect().y).equals(50)
    expect(owner.draft('cnv_1').text).equals('Unsent width draft')
    expect(owner.draft('cnv_1').replyTo?.id).equals(current.id)
    expect(owner.draft('cnv_1').picked).deep.equals([
      { ...picked, stagedId: 'staged' }
    ])
    expect(owner.draft('cnv_1').followNewest).equals(false)
    await act(async () => {
      windowSize.width = 390
      window.dispatchEvent(new window.Event('resize'))
      await wait()
    })
    paneWidth = 390
    rowY = 3000
    extent = 5000
    hold = true
    await layout(row, rowY, 100, paneWidth)
    await layout(history, 0, 844, paneWidth)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(paneWidth, extent)
      await wait()
    })
    await until(() => held.length > 0)
    moves.length = 0
    await act(async () => {
      history.dispatchEvent(
        new window.WheelEvent('wheel', { deltaY: 100, bubbles: true })
      )
      history.scrollTop = 2600
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      hold = false
      for (const deliver of held.splice(0)) deliver()
      await wait()
    })
    expect(
      moves,
      'A newer genuine reader cancels pending width restoration'
    ).deep.equals([])
    expect(owner.draft('cnv_1').scrollOffset).equals(2600)
    expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
      id: current.id,
      relativeY: 400
    })
  })

  for (const snapshot of ['scroll', 'content'])
    it(`keeps a current physical row anchor through a later ${snapshot} snapshot with stale same-size layout`, async function () {
      const windowSize = { width: 1200, height: 844 }
      restore = fakeWindowSize(windowSize)
      const current = message({ id: 'msg_position_only', seq: 300 })
      const state = fixture(view({ messages: [current] }))
      const workspace = newChatWorkspaceState()
      workspace.drafts.set('cnv_1', {
        text: 'Keep the physical reader',
        picked: [],
        scrollOffset: 650,
        hasScrollPosition: true,
        followNewest: false,
        scrollAnchor: { id: current.id, relativeY: 56 }
      })
      const owner = new ChatDraftOwner(workspace)
      const node = await render(screen(state.engine, owner))
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const content = history.firstElementChild as HTMLElement
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${current.id}"]`
      )!
      let paneWidth = 900
      let rowY = 706
      let extent = 3000
      const box = (top: number, height: number): DOMRect =>
        new window.DOMRect(0, top, paneWidth, height)
      history.getBoundingClientRect = () => box(0, 844)
      content.getBoundingClientRect = () => box(-history.scrollTop, extent)
      row.getBoundingClientRect = () => box(rowY - history.scrollTop, 100)
      Object.defineProperties(history, {
        clientHeight: { configurable: true, value: 844 },
        clientWidth: { configurable: true, get: () => paneWidth },
        scrollHeight: { configurable: true, get: () => extent }
      })
      history.scroll = options => {
        history.scrollTop = Math.min(
          (options as ScrollToOptions).top ?? 0,
          extent - 844
        )
        readingCallbacks(history).onScroll(nativeEvent(history.scrollTop))
      }
      Object.defineProperty(row, 'measureLayout', {
        configurable: true,
        get:
          () =>
          (
            _parent: unknown,
            done: (x: number, y: number, width: number, height: number) => void
          ) => {
            done(0, rowY, paneWidth, 100)
          },
        set: () => {}
      })
      await layout(row, rowY, 100, paneWidth)
      await layout(history, 0, 844, paneWidth)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(paneWidth, extent)
        await wait()
      })
      await until(() => history.scrollTop === 650)
      // A content inset can move a same-size row without a ResizeObserver event.
      rowY += 61
      extent += 61
      await act(async () => {
        history.dispatchEvent(
          new window.WheelEvent('wheel', { deltaY: 50, bubbles: true })
        )
        history.scrollTop = 700
        history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
        await wait()
      })
      expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
        id: current.id,
        relativeY: 67
      })
      await act(async () => {
        if (snapshot === 'scroll')
          readingCallbacks(history).onScroll(nativeEvent(history.scrollTop))
        else readingCallbacks(history).onContentSizeChange(paneWidth, extent)
        await wait()
      })
      expect(
        owner.draft('cnv_1').scrollAnchor,
        'A later snapshot cannot replace current DOM67 with cached6'
      ).deep.equals({ id: current.id, relativeY: 67 })
      const before = row.getBoundingClientRect().y
      await act(async () => {
        windowSize.width = 390
        window.dispatchEvent(new window.Event('resize'))
        await wait()
      })
      paneWidth = 390
      rowY = 1600
      extent = 5000
      await layout(row, rowY, 100, paneWidth)
      await layout(history, 0, 844, paneWidth)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(paneWidth, extent)
        await wait()
      })
      await until(() => history.scrollTop === 1533)
      await act(async () => {
        windowSize.width = 1200
        window.dispatchEvent(new window.Event('resize'))
        await wait()
      })
      paneWidth = 900
      rowY = 767
      extent = 3061
      await layout(row, rowY, 100, paneWidth)
      await layout(history, 0, 844, paneWidth)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(paneWidth, extent)
        await wait()
      })
      await until(() => history.scrollTop === 700)
      expect(Math.abs(row.getBoundingClientRect().y - before)).at.most(3)
      expect(owner.draft('cnv_1').text).equals('Keep the physical reader')
      expect(owner.draft('cnv_1').followNewest).equals(false)
    })

  for (const following of [false, true])
    it(`retains ${following ? 'follow-end' : 'explicit zero'} through width changes`, async function () {
      const windowSize = { width: 1200, height: 844 }
      restore = fakeWindowSize(windowSize)
      const state = fixture(view({ messages: [message({ seq: 300 })] }))
      const workspace = newChatWorkspaceState()
      workspace.drafts.set('cnv_1', {
        text: '',
        picked: [],
        scrollOffset: 0,
        hasScrollPosition: true,
        followNewest: following
      })
      const owner = new ChatDraftOwner(workspace)
      const node = await render(screen(state.engine, owner))
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      let extent = 3000
      Object.defineProperties(history, {
        clientHeight: { configurable: true, value: 844 },
        scrollHeight: { configurable: true, get: () => extent }
      })
      history.scroll = options => {
        history.scrollTop = Math.min(
          (options as ScrollToOptions).top ?? 0,
          extent - 844
        )
        readingCallbacks(history).onScroll(nativeEvent(history.scrollTop))
      }
      await layout(history, 0, 844, 900)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(900, extent)
        await wait()
      })
      expect(history.scrollTop).equals(following ? 2156 : 0)
      await act(async () => {
        windowSize.width = 390
        window.dispatchEvent(new window.Event('resize'))
        await wait()
      })
      extent = 4000
      await layout(history, 0, 844, 390)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(390, extent)
        await wait()
      })
      expect(history.scrollTop).equals(following ? 3156 : 0)
    })
})

describe('attention public browser scroll ordering', function () {
  it('retains manual pass intent when capturing wheel and bubbling ScrollView notifications describe the same offset', async function () {
    const first = message({
      id: 'msg_web_pass',
      seq: 220,
      mentions: [userIdOfGumbo(1)]
    })
    const state = fixture(view({ ownReadSeq: 200, messages: [first] }))
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: 'Keep the web draft',
      picked: [],
      hasScrollPosition: true,
      followNewest: false,
      scrollOffset: 0
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(screen(state.engine, owner))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const frame = node.querySelector<HTMLElement>(
      '[data-testid="chat-viewport"]'
    )!
    frame.getBoundingClientRect = () => rect(0, 844)
    history.getBoundingClientRect = () => rect(0, 844)
    Object.defineProperties(history, {
      clientHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, value: 3000 },
      offsetHeight: { configurable: true, value: 844 },
      offsetWidth: { configurable: true, value: 360 }
    })
    const body = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-body-msg_web_pass"]'
    )!
    body.getBoundingClientRect = () => rect(1200 - history.scrollTop, 1000)
    await layout(history, 0, 844)
    await layout(history.firstElementChild as HTMLElement, 0, 3000)
    await layout(body, 0, 1000)
    await until(
      () => node.querySelector('[data-testid="chat-attention-count"]') != null
    )
    await act(async () => {
      history.dispatchEvent(
        new window.WheelEvent('wheel', { deltaY: 1500, bubbles: true })
      )
      history.scrollTop = 1500
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(160)
    })
    expect(
      owner.attention('cnv_1')!.seen.has(first.id),
      'The bubbling programmatic notification cannot erase the capturing manual pass'
    ).equals(true)
    expect(node.querySelector('[data-testid="chat-attention-count"]')).equals(
      null
    )
    expect(owner.draft('cnv_1').text).equals('Keep the web draft')
    // A programmatic skip alone cannot claim that its leading body was viewed.
    const next = message({
      id: 'msg_programmatic',
      seq: 230,
      mentions: [userIdOfGumbo(1)]
    })
    await act(async () => {
      history.scrollTop = 0
      state.update(view({ ownReadSeq: 230, messages: [next] }))
      await wait()
    })
    const nextBody = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-body-msg_programmatic"]'
    )!
    nextBody.getBoundingClientRect = () => rect(1200 - history.scrollTop, 1000)
    await layout(nextBody, 0, 1000)
    await act(async () => {
      history.scrollTop = 1500
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(160)
    })
    expect(owner.attention('cnv_1')!.seen.has(next.id)).equals(false)
    await act(async () => {
      history.scrollTop = 1070
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(160)
    })
    expect(
      owner.attention('cnv_1')!.seen.has(next.id),
      'A programmatic move that actually exposes the body still counts'
    ).equals(true)
  })
  it('keeps a reader who wheels up from the live edge in place when the content resizes before the scroll lands', async function () {
    const earlier = message({
      id: 'msg_wheel_earlier',
      seq: 290,
      senderUserId: userIdOfGumbo(1)
    })
    const tail = message({
      id: 'msg_wheel_tail',
      seq: 300,
      senderUserId: userIdOfGumbo(1)
    })
    const mention = message({
      id: 'msg_wheel_mention',
      seq: 310,
      mentions: [userIdOfGumbo(1)]
    })
    const initial = view({
      conversation: { ...view().conversation, lastSeq: 300 },
      ownReadSeq: 300,
      messages: [earlier, tail]
    })
    const state = fixture(initial)
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const node = await render(screen(state.engine, owner))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const frame = node.querySelector<HTMLElement>(
      '[data-testid="chat-viewport"]'
    )!
    let extent = 3000
    Object.defineProperties(history, {
      clientHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, get: () => extent }
    })
    frame.getBoundingClientRect = () => rect(0, 844)
    history.getBoundingClientRect = () => rect(0, 844)
    history.scroll = options => {
      history.scrollTop = Math.min(
        (options as ScrollToOptions).top ?? 0,
        extent - 844
      )
      readingCallbacks(history).onScroll(nativeEvent(history.scrollTop))
    }
    const place = async (id: string, y: number): Promise<void> => {
      // It arrives, with Reduce Motion on, as the history fades.
      await until(
        () =>
          node.querySelector(`[data-testid="chat-message-row-${id}"]`) != null
      )
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${id}"]`
      )!
      row.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
      Object.defineProperty(row, 'measureLayout', {
        configurable: true,
        get:
          () =>
          (
            _parent: unknown,
            done: (x: number, y: number, width: number, height: number) => void
          ) => {
            done(0, y, 360, 100)
          },
        set: () => {}
      })
      const body = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-body-${id}"]`
      )!
      body.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
      await layout(row, y, 100)
    }
    await place(earlier.id, 2000)
    await place(tail.id, 2800)
    await layout(history, 0, 844)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, extent)
      await wait()
    })
    expect(history.scrollTop, 'The reader opens at the live edge').equals(2156)
    await act(async () => {
      // The wheel is read before it moves the history, still at the edge.
      history.dispatchEvent(
        new window.WheelEvent('wheel', { deltaY: -320, bubbles: true })
      )
      // A card grows before the browser delivers the wheel's scroll.
      extent = 3020
      history.scrollTop = 1856
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(160)
    })
    expect(
      extent - 844 - history.scrollTop,
      'The wheel lands well above the live edge'
    ).to.be.at.least(260)
    expect(owner.draft('cnv_1').followNewest).equals(false)
    extent = 3120
    await act(async () => {
      state.update(
        view({
          conversation: { ...view().conversation, lastSeq: 310 },
          ownReadSeq: 300,
          messages: [earlier, tail, mention]
        })
      )
      await wait()
    })
    await place(mention.id, 2950)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, extent)
      await wait(160)
    })
    expect(
      history.scrollTop,
      'The new message does not pull the reader back to the live edge'
    ).equals(1856)
    expect(owner.attention('cnv_1')!.seen.has(mention.id)).equals(false)
    await until(
      () =>
        node.querySelector('[data-testid="chat-attention-count"]')
          ?.textContent === '1'
    )
  })

  // Only the end padding shrinks, which no content size callback reports,
  // and the browser clamps the offset up by as much.
  for (const [change, shrink] of [
    ['the keyboard closes at phone width', 300],
    ['a reply chip over 48 tall is cancelled', 60]
  ] as const)
    it(`keeps a reader at the live edge following when ${change}`, async function () {
      const earlier = message({
        id: 'msg_clearance_earlier',
        seq: 290,
        senderUserId: userIdOfGumbo(1)
      })
      const tail = message({
        id: 'msg_clearance_tail',
        seq: 300,
        senderUserId: userIdOfGumbo(1)
      })
      const arriving = message({
        id: 'msg_clearance_arriving',
        seq: 310,
        senderUserId: userIdOfGumbo(1)
      })
      const initial = view({
        conversation: { ...view().conversation, lastSeq: 300 },
        ownReadSeq: 300,
        messages: [earlier, tail]
      })
      const state = fixture(initial)
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      const node = await render(screen(state.engine, owner))
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const frame = node.querySelector<HTMLElement>(
        '[data-testid="chat-viewport"]'
      )!
      let extent = 3000
      Object.defineProperties(history, {
        clientHeight: { configurable: true, value: 844 },
        offsetHeight: { configurable: true, value: 844 },
        scrollHeight: { configurable: true, get: () => extent }
      })
      frame.getBoundingClientRect = () => rect(0, 844)
      history.getBoundingClientRect = () => rect(0, 844)
      history.scroll = options => {
        history.scrollTop = Math.min(
          (options as ScrollToOptions).top ?? 0,
          extent - 844
        )
        history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      }
      const place = async (id: string, y: number): Promise<void> => {
        // It arrives, with Reduce Motion on, as the history fades.
        await until(
          () =>
            node.querySelector(`[data-testid="chat-message-row-${id}"]`) != null
        )
        const row = node.querySelector<HTMLElement>(
          `[data-testid="chat-message-row-${id}"]`
        )!
        row.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
        Object.defineProperty(row, 'measureLayout', {
          configurable: true,
          get:
            () =>
            (
              _parent: unknown,
              done: (
                x: number,
                y: number,
                width: number,
                height: number
              ) => void
            ) => {
              done(0, y, 360, 100)
            },
          set: () => {}
        })
        const body = node.querySelector<HTMLElement>(
          `[data-testid="chat-message-body-${id}"]`
        )!
        body.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
        await layout(row, y, 100)
      }
      await place(earlier.id, 2000)
      await place(tail.id, 2800)
      await layout(history, 0, 844)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, extent)
        await wait()
      })
      expect(history.scrollTop, 'The reader opens at the live edge').equals(
        2156
      )
      await act(async () => {
        extent = 3000 - shrink
        history.scrollTop = 2156 - shrink
        history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      })
      await until(() => owner.draft('cnv_1').scrollOffset === 2156 - shrink)
      expect(
        node.querySelector('[data-testid="chat-jump-latest"]'),
        'Still at the live edge'
      ).equals(null)
      extent = 3000
      await act(async () => {
        state.update(
          view({
            conversation: { ...view().conversation, lastSeq: 310 },
            ownReadSeq: 300,
            messages: [earlier, tail, arriving]
          })
        )
        await wait()
      })
      await place(arriving.id, 2800)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, extent)
        await wait()
      })
      await until(() => history.scrollTop === 2156)
    })
})

describe('a browser reader at the live edge as its end clearance changes', function () {
  // Phone width: the history's 844 point viewport, a 300 point keyboard
  // clearance kept as content padding. A padding-only change reaches no
  // content size callback; the browser clamps the offset itself.
  const KEYBOARD = 300
  async function livePane(extentAtOpen: number): Promise<{
    node: HTMLElement
    history: HTMLElement
    owner: ChatDraftOwner
    arrive: (seq: number, extent: number, settles?: boolean) => Promise<void>
    resize: (extent: number, top: number) => Promise<void>
    scrollTo: (top: number) => Promise<void>
    setExtent: (extent: number) => void
    latestShown: () => boolean
    badgeShown: () => boolean
  }> {
    const rows = [
      message({ id: 'msg_edge_290', seq: 290, senderUserId: userIdOfGumbo(1) }),
      message({ id: 'msg_edge_300', seq: 300, senderUserId: userIdOfGumbo(1) })
    ]
    const state = fixture(
      view({
        conversation: { ...view().conversation, lastSeq: 300 },
        ownReadSeq: 300,
        messages: rows
      })
    )
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const node = await render(screen(state.engine, owner))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const frame = node.querySelector<HTMLElement>(
      '[data-testid="chat-viewport"]'
    )!
    let extent = extentAtOpen
    Object.defineProperties(history, {
      clientHeight: { configurable: true, value: 844 },
      offsetHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, get: () => extent }
    })
    frame.getBoundingClientRect = () => rect(0, 844)
    history.getBoundingClientRect = () => rect(0, 844)
    history.scroll = options => {
      history.scrollTop = Math.min(
        (options as ScrollToOptions).top ?? 0,
        extent - 844
      )
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    }
    const place = async (id: string, y: number): Promise<void> => {
      // It arrives, with Reduce Motion on, as the history fades.
      await until(
        () =>
          node.querySelector(`[data-testid="chat-message-row-${id}"]`) != null
      )
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${id}"]`
      )!
      row.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
      Object.defineProperty(row, 'measureLayout', {
        configurable: true,
        get:
          () =>
          (
            _parent: unknown,
            done: (x: number, y: number, width: number, height: number) => void
          ) => {
            done(0, y, 360, 100)
          },
        set: () => {}
      })
      const body = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-body-${id}"]`
      )!
      body.getBoundingClientRect = () => rect(y - history.scrollTop, 100)
      await layout(row, y, 100)
    }
    let last = 2800
    await place(rows[0].id, 2000)
    await place(rows[1].id, last)
    await layout(history, 0, 844)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, extent)
      await wait()
    })
    await until(() => history.scrollTop === extent - 844)
    const shown = { rows }
    return {
      node,
      history,
      owner,
      arrive: async (seq, grown, settles = false) => {
        const next = message({
          id: `msg_edge_${seq}`,
          seq,
          senderUserId: userIdOfGumbo(1)
        })
        shown.rows = [...shown.rows, next]
        extent = grown
        await act(async () => {
          state.update(
            view({
              conversation: { ...view().conversation, lastSeq: seq },
              ownReadSeq: 300,
              messages: shown.rows
            })
          )
          await wait()
        })
        last += 100
        await place(next.id, last)
        // The browser's scroll settles (react-native-web reports the last
        // scroll again 100 ms after it), reading the grown extent before the
        // list's content size callback.
        if (settles)
          await act(async () => {
            history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
            await wait()
          })
        await act(async () => {
          readingCallbacks(history).onContentSizeChange(360, extent)
          await wait()
        })
      },
      resize: async (grown, top) => {
        await act(async () => {
          extent = grown
          history.scrollTop = top
          history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
        })
        await until(() => owner.draft('cnv_1').scrollOffset === top)
      },
      scrollTo: async top => {
        await act(async () => {
          history.scrollTop = top
          history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
        })
        await until(() => owner.draft('cnv_1').scrollOffset === top)
      },
      setExtent: grown => {
        extent = grown
      },
      latestShown: () =>
        node.querySelector('[data-testid="chat-jump-latest"]') != null,
      badgeShown: () =>
        node.querySelector('[data-testid="chat-attention-count"]') != null
    }
  }

  it('keeps following through a keyboard that closes after a message, a swipe up and back to the end', async function () {
    // The keyboard is open: its clearance is in the content.
    const pane = await livePane(3000)
    const step = async (name: string, following: boolean): Promise<void> => {
      expect(pane.owner.draft('cnv_1').followNewest, name).equals(following)
      if (following) await untilGone(pane.latestShown, `${name}: Go to latest`)
      expect(pane.latestShown(), `${name}: Go to latest`).equals(!following)
      expect(pane.badgeShown(), `${name}: no badge`).equals(false)
    }
    await step('Opened at the live edge', true)
    await pane.arrive(310, 3100)
    await until(() => pane.history.scrollTop === 3100 - 844)
    await step('A message arrives and is followed', true)
    // The keyboard is dismissed: the clearance shrinks, the browser clamps.
    await pane.resize(3100 - KEYBOARD, 3100 - 844 - KEYBOARD)
    await step('The keyboard closes at the live edge', true)
    // A screen up, then back to the real end.
    await pane.scrollTo(3100 - 844 - KEYBOARD - 844)
    await step('A screen up', false)
    await pane.scrollTo(3100 - 844 - KEYBOARD)
    await step('Back at the live edge', true)
    await pane.arrive(320, 3100 - KEYBOARD + 100)
    await until(() => pane.history.scrollTop === 3100 - KEYBOARD + 100 - 844)
    await step('The next message is followed', true)
  })

  it('keeps following a reader back at the end when the scroll settles after a message grew it', async function () {
    const pane = await livePane(3000)
    const end = 3000 - 844
    await pane.scrollTo(end - 844)
    expect(pane.owner.draft('cnv_1').followNewest, 'A screen up').equals(false)
    await pane.scrollTo(end)
    expect(pane.owner.draft('cnv_1').followNewest, 'Back at the end').equals(
      true
    )
    // A message lands before the reader's scroll has settled.
    await pane.arrive(310, 3100, true)
    await until(() => pane.history.scrollTop === 3100 - 844)
    expect(pane.owner.draft('cnv_1').followNewest).equals(true)
    expect(pane.latestShown(), 'Go to latest').equals(false)
  })

  it('keeps a reader above the end from following when the keyboard opens before they scroll down', async function () {
    // The keyboard is closed; the reader is a screen above the end.
    const pane = await livePane(3000 - KEYBOARD)
    const end = 3000 - KEYBOARD - 844
    await pane.scrollTo(end - 844)
    expect(pane.owner.draft('cnv_1').followNewest, 'A screen up').equals(false)
    // The keyboard opens: the clearance grows with no content size callback.
    // Near the old end the reader is still a keyboard above the real one.
    pane.setExtent(3000)
    await pane.scrollTo(end - 20)
    expect(
      pane.owner.draft('cnv_1').followNewest,
      'A keyboard above the end'
    ).equals(false)
    expect(pane.latestShown()).equals(true)
  })

  it('stops following a reader above the end once the keyboard has opened', async function () {
    // The keyboard is closed at the live edge.
    const pane = await livePane(3000 - KEYBOARD)
    const end = 3000 - KEYBOARD - 844
    // It opens: the clearance grows with no content size callback, and the
    // reader, now a keyboard above the real end, moves a little up.
    pane.setExtent(3000)
    await pane.scrollTo(end - 26)
    expect(
      pane.owner.draft('cnv_1').followNewest,
      'A keyboard and more above the end'
    ).equals(false)
    expect(pane.latestShown()).equals(true)
    await pane.arrive(310, 3100)
    expect(
      pane.history.scrollTop,
      'The next message does not pull the reader down'
    ).equals(end - 26)
  })
})

describe('attention composer overlay visibility', function () {
  it('keeps an exposed target unseen while emoji covers the conversation and consumes it after ordinary dismissal', async function () {
    const target = message({
      id: 'msg_overlay',
      seq: 220,
      mentions: [userIdOfGumbo(1)]
    })
    const state = fixture(view({ ownReadSeq: 200, messages: [target] }))
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: 0,
      followNewest: false
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(screen(state.engine, owner))
    await measureBodies({ msg_overlay: 1200 })
    expect(
      node.querySelector('[data-testid="chat-attention-count"]')?.textContent
    ).equals('1')
    await act(async () => {
      node.querySelector<HTMLElement>('[aria-label="Emoji"]')!.click()
      await wait()
    })
    await measureBodies({ msg_overlay: 130 })
    expect(owner.attention('cnv_1')!.seen.has(target.id)).equals(false)
    await act(async () => {
      node.querySelector<HTMLElement>('[aria-label="Cancel"]')!.click()
      await wait()
    })
    await until(() => owner.attention('cnv_1')!.seen.has(target.id))
    expect(node.querySelector('[data-testid="chat-attention-count"]')).equals(
      null
    )
  })
})

/**
 * A phone that answers a measure late, or never. The clock is the steady one,
 * so every time here is exact.
 */
describe('attention measured late', function () {
  onSteadyClock()

  type Measure = (
    done: (x: number, y: number, width: number, height: number) => void
  ) => void

  /**
   * A chat with one message for the reader, `msg_late`, below the reading area
   * until `reach` moves it. `answers` is how long each measure takes, in ms,
   * undefined for one that never answers; `calls` when each was asked for.
   */
  async function pane(more: Partial<ConversationView> = {}): Promise<{
    node: HTMLElement
    owner: ChatDraftOwner
    state: ReturnType<typeof fixture>
    history: HTMLElement
    answers: { frame?: number; body?: number }
    calls: { frame: number[]; body: number[] }
    at: { top: number; none?: 'frame' | 'body' }
    place: (top: number) => Promise<void>
    reach: () => Promise<void>
    begin: (ms?: number) => Promise<void>
    count: () => string | undefined
    viewed: () => boolean
  }> {
    const target = message({
      id: 'msg_late',
      seq: 220,
      mentions: [userIdOfGumbo(1)]
    })
    const state = fixture(
      view({ ownReadSeq: 200, messages: [target], ...more })
    )
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      followNewest: false,
      scrollOffset: 0
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(screen(state.engine, owner))
    const find = (id: string): HTMLElement =>
      node.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
    const answers: { frame?: number; body?: number } = { frame: 0, body: 0 }
    const calls: { frame: number[]; body: number[] } = { frame: [], body: [] }
    const at: { top: number; none?: 'frame' | 'body' } = { top: 1200 }
    const late = (
      name: 'frame' | 'body',
      el: HTMLElement,
      top: () => number,
      height: number
    ): void => {
      Object.defineProperty(el, 'measureInWindow', {
        configurable: true,
        get: (): Measure => done => {
          calls[name].push(performance.now())
          const ms = answers[name]
          const was = top()
          const tall = at.none === name ? 0 : height
          if (ms == null) return
          if (ms === 0) done(0, was, 360, tall)
          else
            setTimeout(() => {
              done(0, was, 360, tall)
            }, ms)
        },
        set: () => {}
      })
    }
    const history = find('chat-message-history')
    const body = find('chat-message-body-msg_late')
    late('frame', find('chat-viewport'), () => 0, 844)
    late('body', body, () => at.top - history.scrollTop, 1000)
    /** Where the list places the row: under a header this tall. */
    const place = async (top: number): Promise<void> => {
      await layout(find('chat-history-header'), 0, top)
    }
    await place(at.top)
    /** A pass, begun as a body's layout begins one, and `ms` after it. */
    const begin = async (ms = 0): Promise<void> => {
      await layout(body, 0, 1000)
      await act(async () => {
        await wait(ms)
      })
    }
    return {
      node,
      owner,
      state,
      history,
      answers,
      calls,
      at,
      place,
      reach: async () => {
        at.top = 300
        await place(at.top)
      },
      begin,
      count: () =>
        node.querySelector('[data-testid="chat-attention-count"]')
          ?.textContent ?? undefined,
      viewed: () => owner.attention('cnv_1')!.seen.has('msg_late')
    }
  }

  const gaps = (times: number[]): number[] =>
    times.slice(1).map((t, i) => t - times[i])

  for (const which of ['frame', 'body'] as const)
    it(`counts a mention below when the ${which} always answers in 200 ms`, async function () {
      const p = await pane()
      p.answers[which] = 200
      await p.begin(1000)
      expect(p.count()).equals('1')
    })

  it('marks a message viewed when its body always answers in 200 ms', async function () {
    const p = await pane()
    p.at.top = 300
    p.answers.body = 200
    await p.begin(1000)
    expect(p.viewed()).equals(true)
  })

  for (const which of ['frame', 'body'] as const)
    it(`asks five times, each longer apart, when the ${which} never answers`, async function () {
      const p = await pane()
      p.answers[which] = undefined
      p.calls[which].length = 0
      await p.begin(20000)
      expect(gaps(p.calls[which])).deep.equals([150, 300, 600, 1200])
    })

  it('lets a newer pass go first, and asks no more for the older', async function () {
    const p = await pane()
    p.answers.frame = undefined
    await p.begin(1500)
    p.answers.frame = 0
    p.calls.frame.length = 0
    await p.begin(10000)
    expect(p.count()).equals('1')
    expect(p.calls.frame).has.length(1)
  })

  it('views a message the reader scrolled past once its late body answers a later pass', async function () {
    const p = await pane()
    await p.begin(100)
    expect(p.count()).equals('1')
    p.answers.body = undefined
    p.history.getBoundingClientRect = () => rect(0, 844)
    Object.defineProperties(p.history, {
      clientHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, value: 3000 },
      offsetHeight: { configurable: true, value: 844 },
      offsetWidth: { configurable: true, value: 360 }
    })
    await act(async () => {
      p.history.dispatchEvent(
        new window.WheelEvent('wheel', { deltaY: 1500, bubbles: true })
      )
      p.history.scrollTop = 1500
      p.history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(1000)
    })
    p.answers.body = 0
    await p.begin(0)
    expect(p.viewed()).equals(true)
  })

  it('asks no more once the screen is gone', async function () {
    const p = await pane()
    p.answers.frame = undefined
    p.calls.frame.length = 0
    await p.begin(200)
    const asked = p.calls.frame.length
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    await wait(20000)
    expect(p.calls.frame).has.length(asked)
  })

  it('asks no more once the pane is inactive', async function () {
    const p = await pane()
    p.answers.frame = undefined
    p.calls.frame.length = 0
    await p.begin(200)
    const asked = p.calls.frame.length
    await render(screen(p.state.engine, p.owner, false))
    await act(async () => {
      await wait(20000)
    })
    expect(p.calls.frame).has.length(asked)
  })

  it('keeps a count that shows while its message’s body is late', async function () {
    const p = await pane()
    await p.begin(100)
    p.answers.body = 500
    await p.begin()
    const seen: Array<string | undefined> = []
    for (let ms = 0; ms < 1500; ms += 50) {
      await act(async () => {
        await wait(50)
      })
      seen.push(p.count())
    }
    expect([...new Set(seen)]).deep.equals(['1'])
  })

  it('keeps a count while only the row above its late body has been reached', async function () {
    const p = await pane()
    // The sender's name and a quote fill the row down to the body.
    await p.place(300)
    await p.begin(100)
    expect(p.count()).equals('1')
    p.answers.body = 200
    await p.begin()
    const seen: Array<string | undefined> = []
    for (let ms = 0; ms < 1000; ms += 50) {
      await act(async () => {
        await wait(50)
      })
      seen.push(p.count())
    }
    expect([...new Set(seen)]).deep.equals(['1'])
  })

  it('lets go of a message the reader has reached while its body is late', async function () {
    const p = await pane()
    await p.begin(100)
    expect(p.count()).equals('1')
    await p.reach()
    p.answers.body = 500
    await p.begin(200)
    expect(p.count()).equals(undefined)
    expect(p.viewed()).equals(false)
    await act(async () => {
      await wait(1000)
    })
    expect(p.count()).equals(undefined)
    expect(p.viewed()).equals(true)
  })

  it('gives up a count once its message’s body has missed the last limit', async function () {
    const p = await pane()
    await p.begin(100)
    p.answers.body = undefined
    await p.begin(4600)
    expect(p.count()).equals('1')
    await act(async () => {
      await wait(100)
    })
    expect(p.count()).equals(undefined)
  })

  it('does not bring back a count that loading older messages took away', async function () {
    const p = await pane()
    await p.begin(100)
    expect(p.count()).equals('1')
    const [target] = p.state.engine.view('cnv_1')!.messages
    const reply = message({
      id: 'msg_reply',
      seq: 221,
      quote: {
        id: 'msg_original',
        authorId: userIdOfGumbo(2),
        authorName: 'Aaron Judge',
        snippet: '',
        status: 'unavailable'
      }
    })
    const next = view({
      ownReadSeq: 200,
      hasEarlier: true,
      messages: [target, reply]
    })
    let loaded: (page: ConversationView) => void = () => {}
    p.state.setLoad(
      async () =>
        await new Promise(resolve => {
          loaded = resolve
        })
    )
    await act(async () => {
      p.state.update(next)
      await wait(50)
    })
    expect(p.state.loads).equals(1)
    expect(p.count()).equals(undefined)
    // The reader reaches the message meanwhile, and its body is late.
    p.at.top = 300
    p.answers.body = 500
    const page = {
      ...next,
      hasEarlier: false,
      messages: [message({ id: 'msg_original', seq: 90 }), target, reply]
    }
    await act(async () => {
      p.state.update(page)
      loaded(page)
      await wait(10)
    })
    const seen: Array<string | undefined> = []
    for (let ms = 0; ms < 1500; ms += 50) {
      await act(async () => {
        await wait(50)
      })
      seen.push(p.count())
    }
    expect([...new Set(seen)]).deep.equals([undefined])
    expect(p.viewed()).equals(true)
  })

  it('keeps a newer pass’s answer when an older one’s comes after it', async function () {
    const p = await pane()
    p.at.top = 300
    p.answers.body = 500
    await p.begin(700)
    expect(p.viewed()).equals(false)
    p.at.top = 1200
    p.answers.body = 0
    p.calls.body.length = 0
    await p.begin(10000)
    expect(p.viewed()).equals(false)
    expect(p.count()).equals('1')
    expect(p.calls.body).has.length(1)
  })

  for (const which of ['frame', 'body'] as const)
    it(`asks once when the ${which} has nothing to measure`, async function () {
      const p = await pane()
      await p.begin(100)
      p.at.none = which
      p.calls.frame.length = 0
      p.calls.body.length = 0
      await p.begin(5000)
      expect(p.calls.frame).has.length(1)
      expect(p.calls.body).has.length(which === 'body' ? 1 : 0)
    })

  it('ends the repeats when the emoji picker covers the chat', async function () {
    const p = await pane()
    p.answers.frame = undefined
    await p.begin(200)
    await act(async () => {
      p.node.querySelector<HTMLElement>('[aria-label="Emoji"]')!.click()
      await wait()
    })
    p.at.top = 130
    p.answers.frame = 0
    p.calls.frame.length = 0
    await act(async () => {
      await wait(10000)
    })
    expect(p.viewed()).equals(false)
    expect(p.calls.frame).has.length(0)
  })

  it('ends the repeats when a jump begins', async function () {
    const p = await pane({
      hasEarlier: true,
      historyBefore: 150,
      pins: [{ messageId: 'msg_old', pinnedAt: '2027-04-01T17:00:00.000Z' }]
    })
    p.state.setLoad(async () => await new Promise(() => {}))
    p.answers.frame = undefined
    await p.begin(200)
    const pin = p.node.querySelector<HTMLElement>(
      '[data-testid="chat-pinned-summary"]'
    )
    expect(pin, 'pin').not.equals(null)
    await act(async () => {
      pin!.click()
      await wait()
    })
    p.at.top = 300
    p.answers.frame = 0
    p.calls.frame.length = 0
    await act(async () => {
      await wait(10000)
    })
    expect(p.viewed()).equals(false)
    expect(p.calls.frame).has.length(0)
  })
})

describe('foreground history reading visit ownership', function () {
  for (const rejectOld of [false, true])
    it(`discards ${rejectOld ? 'rejected' : 'resolved'} retained and queued old-visit pages without changing the returned reader`, async function () {
      const recent = message({ id: 'msg_visit_recent', seq: 220 })
      const initial = view({
        ownReadSeq: 220,
        historyBefore: 220,
        hasEarlier: true,
        messages: [recent]
      })
      const state = fixture(initial)
      let finish!: (value: ConversationView) => void
      let fail!: (error: Error) => void
      state.setLoad(
        async () =>
          await new Promise((resolve, reject) => {
            finish = resolve
            fail = reject
          })
      )
      const workspace = newChatWorkspaceState()
      workspace.drafts.set('cnv_1', {
        text: 'Draft across visits',
        picked: [],
        scrollOffset: 0,
        hasScrollPosition: true,
        followNewest: false
      })
      const owner = new ChatDraftOwner(workspace)
      let node = await render(screen(state.engine, owner))
      const earlier = (): HTMLElement =>
        [...node.querySelectorAll<HTMLElement>('[role="button"],button')].find(
          button => button.textContent === 'Load earlier messages'
        )!
      await act(async () => {
        earlier().click()
        earlier().click()
        await wait()
      })
      expect(state.loads).equals(1)
      await render(screen(state.engine, owner, false))
      const older = message({ id: 'msg_visit_old', seq: 20 })
      const loaded = {
        ...initial,
        hasEarlier: false,
        historyBefore: 20,
        messages: [older, recent]
      }
      await act(async () => {
        state.update(loaded)
        await wait()
      })
      node = await render(screen(state.engine, owner, true))
      await act(async () => {
        state.update(loaded)
        await wait()
      })
      expect(
        node.querySelector('[data-testid="chat-message-body-msg_visit_old"]')
      ).equals(null)
      await act(async () => {
        if (rejectOld) fail(new Error('History unavailable'))
        else finish(loaded)
        await wait(80)
      })
      expect(state.loads, 'The queued old-visit request never starts').equals(1)
      expect(
        node.querySelector('[data-testid="chat-message-body-msg_visit_old"]')
      ).equals(null)
      expect(owner.draft('cnv_1').text).equals('Draft across visits')
      expect(owner.draft('cnv_1').scrollOffset).equals(0)
      expect(node.textContent).not.contains('Could not send')
      await act(async () => {
        earlier().click()
        await wait(80)
      })
      expect(
        state.loads,
        'A current explicit reveal uses already verified cache'
      ).equals(1)
      expect(
        node.querySelector('[data-testid="chat-message-body-msg_visit_old"]')
      ).not.equals(null)
    })
})

describe('attention unresolved arrivals after explicit navigation', function () {
  it('withholds a completed total and offers Retry for a new unresolved reply after Latest', async function () {
    const initial = view({
      conversation: { ...view().conversation, lastSeq: 300 },
      ownReadSeq: 200,
      historyBefore: 201,
      hasEarlier: true,
      messages: [message({ id: 'msg_reader', seq: 300 })]
    })
    const state = fixture(initial)
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      hasScrollPosition: true,
      scrollOffset: 0,
      followNewest: false
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(screen(state.engine, owner))
    expect(owner.attention('cnv_1')!.complete).equals(true)
    expect(state.loads).equals(0)
    await click('chat-jump-latest')
    const reply = message({
      id: 'msg_new_reply',
      seq: 301,
      mentions: [userIdOfGumbo(1)],
      quote: {
        id: 'msg_old_original',
        authorId: userIdOfGumbo(1),
        authorName: 'Aaron Judge',
        snippet: '',
        status: 'unavailable'
      }
    })
    const arrived = {
      ...initial,
      conversation: { ...initial.conversation, lastSeq: 301 },
      messages: [...initial.messages, reply]
    }
    await act(async () => {
      state.update(arrived)
      await wait()
    })
    await measureBodies({ msg_new_reply: 900 })
    expect(state.loads, 'Latest preserves paused discovery intent').equals(0)
    expect(
      node.querySelector('[data-testid="chat-attention-count"]'),
      'Unresolved references cannot produce a completed numeric total'
    ).equals(null)
    expect(owner.attention('cnv_1')!.complete).equals(false)
    expect(
      node.querySelector('[data-testid="chat-attention-retry"]')
    ).not.equals(null)
    state.setLoad(async () => {
      const loaded = {
        ...arrived,
        historyBefore: 20,
        hasEarlier: false,
        messages: [
          message({
            id: 'msg_old_original',
            seq: 20,
            mine: true,
            senderUserId: userIdOfGumbo(1)
          }),
          ...arrived.messages
        ]
      }
      state.update(loaded)
      return loaded
    })
    await click('chat-attention-retry')
    await until(() => owner.attention('cnv_1')!.complete)
    await measureBodies({ msg_new_reply: 900 })
    expect(state.loads).equals(1)
    expect(
      node.querySelector('[data-testid="chat-message-body-msg_old_original"]')
    ).equals(null)
    expect(
      node.querySelector('[data-testid="chat-attention-count"]')?.textContent
    ).equals('1')
    expect(node.querySelector('[data-testid="chat-attention-retry"]')).equals(
      null
    )
  })
})

describe('older pin navigation leaves newest following', function () {
  for (const outcome of ['failed', 'empty'] as const)
    it(`keeps a current end reader when an older pin returns ${outcome} and error chrome grows`, async function () {
      const current = message({ id: 'msg_pin_current', seq: 300 })
      const initial = view({
        conversation: { ...view().conversation, lastSeq: 300 },
        messages: [current],
        historyBefore: 290,
        hasEarlier: true,
        pins: [
          {
            messageId: 'msg_pin_outside_page',
            pinnedAt: '2027-04-01T00:00:00Z'
          }
        ]
      })
      const state = fixture(initial)
      let finish!: (next: ConversationView) => void
      let fail!: (error: Error) => void
      state.setLoad(
        async () =>
          await new Promise((resolve, reject) => {
            finish = resolve
            fail = reject
          })
      )
      const workspace = newChatWorkspaceState()
      const draft = {
        text: '@Aaron Judge keep terminal draft',
        mentionTokens: [
          { userId: userIdOfGumbo(2), start: 0, end: 12, label: '@Aaron Judge' }
        ],
        picked: [],
        scrollOffset: 0
      }
      workspace.drafts.set('cnv_1', draft)
      const owner = new ChatDraftOwner(workspace)
      const node = await render(screen(state.engine, owner))
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const frame = node.querySelector<HTMLElement>(
        '[data-testid="chat-viewport"]'
      )!
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${current.id}"]`
      )!
      const body = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-body-${current.id}"]`
      )!
      const composer = node.querySelector<HTMLElement>(
        '[data-testid="chat-composer-band"]'
      )!
      let extent = 3000
      let rowY = 2381
      frame.getBoundingClientRect = () => rect(0, 844)
      history.getBoundingClientRect = () => rect(0, 844)
      row.getBoundingClientRect = () => rect(rowY - history.scrollTop, 619)
      body.getBoundingClientRect = () => rect(rowY - history.scrollTop, 619)
      Object.defineProperties(history, {
        clientWidth: { configurable: true, value: 360 },
        clientHeight: { configurable: true, value: 844 },
        scrollHeight: { configurable: true, get: () => extent }
      })
      Object.defineProperty(row, 'measureLayout', {
        configurable: true,
        get:
          () =>
          (
            _parent: unknown,
            done: (x: number, y: number, width: number, height: number) => void
          ) => {
            done(0, rowY, 360, 619)
          },
        set: () => {}
      })
      const moves: number[] = []
      history.scroll = options => {
        const top = Math.min(
          (options as ScrollToOptions).top ?? 0,
          extent - 844
        )
        moves.push(top)
        history.scrollTop = top
      }
      await layout(row, rowY, 619)
      await layout(history, 0, 844)
      await layout(composer, 0, 64)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, extent)
        readingCallbacks(history).onScroll(nativeEvent(history.scrollTop))
        await wait()
      })
      await until(() => owner.draft('cnv_1').followNewest === true)
      expect(history.scrollTop).equals(2156)
      expect(body.getBoundingClientRect().top).equals(225)
      const reads = state.reads
      const seen = [...owner.attention('cnv_1')!.seen]
      await click('chat-pinned-summary')
      await until(() => state.loads === 1)
      if (outcome === 'failed') {
        await act(async () => {
          fail(new Error('Synthetic older page failure'))
          await wait()
        })
      } else {
        await act(async () => {
          const terminal = { ...initial, hasEarlier: false, historyBefore: 1 }
          // The empty page removes the ordinary paging header above this row.
          rowY -= 48
          extent -= 48
          state.update(terminal)
          finish(terminal)
          await wait()
        })
        await layout(row, rowY, 619)
        await act(async () => {
          readingCallbacks(history).onContentSizeChange(360, extent)
          await wait()
        })
      }
      await until(
        () =>
          node.querySelector('[data-testid="chat-history-jump-retry"]') != null,
        3000
      )
      // Actual error/Retry controls add 66px to the composer below the reader.
      extent += 66
      moves.length = 0
      await layout(composer, 0, 130)
      await act(async () => {
        await wait(80)
      })
      expect(
        body.getBoundingClientRect().top,
        'Failed navigation must retain the leading message body'
      ).equals(225)
      expect(
        moves,
        'Error chrome must not follow the newest edge'
      ).not.contains(extent - 844)
      expect(owner.draft('cnv_1').followNewest).equals(false)
      expect(owner.draft('cnv_1').text).equals(draft.text)
      expect(owner.draft('cnv_1').mentionTokens).deep.equals(
        draft.mentionTokens
      )
      expect(state.reads).equals(reads)
      expect([...owner.attention('cnv_1')!.seen]).deep.equals(seen)
      expect(state.loads).equals(1)
    })
})

describe('terminal older pin with late measured pinned clearance', function () {
  for (const acknowledgement of [
    'before pin',
    'during pending page',
    'retained header'
  ] as const) {
    const title =
      acknowledgement === 'retained header'
        ? 'preserves the physical tall reader with a retained header and stale browser extent'
        : `preserves the physical tall reader with an end acknowledgement ${acknowledgement}`
    it(title, async function () {
      restore = fakeWindowSize({ width: 1440, height: 1000 })
      const first = message({ id: 'msg_late_pin_first', seq: 290 })
      const tall = message({
        id: 'msg_late_pin_tall',
        seq: 300,
        body: 'Synthetic tall reader. '.repeat(100)
      })
      const tails = [301, 302, 303].map(seq =>
        message({ id: 'msg_late_pin_tail_' + seq, seq })
      )
      const initial = view({
        conversation: { ...view().conversation, lastSeq: 303 },
        messages: [first, tall, ...tails],
        historyBefore: 290,
        hasEarlier: true,
        pins: [
          { messageId: 'msg_late_pin_old', pinnedAt: '2027-04-01T00:00:00Z' },
          { messageId: first.id, pinnedAt: '2027-03-31T00:00:00Z' }
        ]
      })
      const state = fixture(initial)
      let finish!: (next: ConversationView) => void
      state.setLoad(
        async () =>
          await new Promise(resolve => {
            finish = resolve
          })
      )
      const workspace = newChatWorkspaceState()
      const draft = {
        text: '@Aaron Judge keep terminal draft',
        mentionTokens: [
          { userId: userIdOfGumbo(2), start: 0, end: 12, label: '@Aaron Judge' }
        ],
        picked: [],
        scrollOffset: 0
      }
      workspace.drafts.set('cnv_1', draft)
      const owner = new ChatDraftOwner(workspace)
      const node = await render(
        React.cloneElement(screen(state.engine, owner), { paneHeader: true })
      )
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const content = history.firstElementChild as HTMLElement
      const frame = node.querySelector<HTMLElement>(
        '[data-testid="chat-viewport"]'
      )!
      const composer = node.querySelector<HTMLElement>(
        '[data-testid="chat-composer-band"]'
      )!
      const pins = node.querySelector<HTMLElement>(
        '[data-testid="chat-pinned-content"]'
      )!
      const body = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-body-${tall.id}"]`
      )!
      let earlierHeight = 48
      const padding = (edge: 'paddingTop' | 'paddingBottom'): number =>
        Number.parseFloat(getComputedStyle(content)[edge])
      const extent = (): number =>
        10420 + earlierHeight + padding('paddingTop') + padding('paddingBottom')
      const contentY = (base: number): number =>
        base + earlierHeight + padding('paddingTop')
      frame.getBoundingClientRect = () => new window.DOMRect(0, 0, 1105, 1000)
      history.getBoundingClientRect = () => new window.DOMRect(0, 0, 1105, 1000)
      content.getBoundingClientRect = () =>
        new window.DOMRect(0, -history.scrollTop, 1105, extent())
      Object.defineProperties(history, {
        clientWidth: { configurable: true, value: 1105 },
        clientHeight: { configurable: true, value: 1000 },
        scrollHeight: { configurable: true, get: extent }
      })
      const moves: number[] = []
      history.scroll = options => {
        const top = Math.min(
          Math.max(0, (options as ScrollToOptions).top ?? 0),
          extent() - 1000
        )
        moves.push(top)
        history.scrollTop = top
        // Browser geometry changes before RNW's throttled scroll acknowledgement.
      }
      const geometry = [
        { item: first, base: 8, height: 100 },
        { item: tall, base: 8494, height: 1420 },
        { item: tails[0], base: 9922, height: 96 },
        { item: tails[1], base: 10094, height: 80 },
        { item: tails[2], base: 10194, height: 80 }
      ]
      for (const { item, base, height } of geometry) {
        const row = node.querySelector<HTMLElement>(
          `[data-testid="chat-message-row-${item.id}"]`
        )!
        row.getBoundingClientRect = () =>
          new window.DOMRect(
            0,
            contentY(base) - history.scrollTop,
            1057,
            height
          )
        Object.defineProperty(row, 'measureLayout', {
          configurable: true,
          get:
            () =>
            (
              _parent: unknown,
              done: (
                x: number,
                y: number,
                width: number,
                height: number
              ) => void
            ) => {
              done(0, contentY(base), 1057, height)
            },
          set: () => {}
        })
        await layout(row, contentY(base), height, 1057)
      }
      body.getBoundingClientRect = () =>
        new window.DOMRect(
          717,
          contentY(8494) + 8 - history.scrollTop,
          328,
          1386
        )
      await layout(history, 0, 1000, 1105)
      await layout(composer, 0, 64, 1072)
      const packet = (offset: number): unknown => ({
        nativeEvent: {
          contentOffset: { x: 0, y: offset },
          contentSize: { width: 1105, height: extent() },
          layoutMeasurement: { width: 1105, height: 1000 }
        }
      })
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(1105, extent())
        readingCallbacks(history).onScroll(packet(history.scrollTop))
        await wait()
      })
      await until(() => owner.draft('cnv_1').followNewest === true)
      const beforePinPadding = padding('paddingTop')
      // Pin dimensions arrive after the rows' own ResizeObserver notifications.
      // Only content padding changes: those unchanged rows do not resize.
      await layout(pins, 104, 50, 1072)
      expect(padding('paddingTop') - beforePinPadding).equals(58)
      await act(async () => {
        if (acknowledgement === 'retained header')
          // The physical scroll acknowledgement arrives before RNW observes
          // the added padding height. Its cached row positions stay unchanged.
          readingCallbacks(history).onScroll(packet(history.scrollTop))
        else readingCallbacks(history).onContentSizeChange(1105, extent())
        await wait()
      })
      const queuedOffset = history.scrollTop
      const before = body.getBoundingClientRect().top
      expect(before).equals(-1014)
      if (acknowledgement === 'retained header') {
        expect(history.scrollTop).equals(9734)
        expect(extent()).equals(10734)
        expect(owner.draft('cnv_1').scrollOffset).equals(9734)
        expect(owner.draft('cnv_1').scrollAnchor).deep.equals({
          id: tails[0].id,
          relativeY: 406
        })
      }
      if (acknowledgement === 'before pin')
        await act(async () => {
          readingCallbacks(history).onScroll(packet(queuedOffset))
          await wait()
        })
      await click('chat-pinned-summary')
      await click('chat-pin-msg_late_pin_old')
      await until(() => state.loads === 1)
      // Opening/closing the actual two-pin list can repeat the ordinary read acknowledgement.
      // The terminal response and error geometry must not add another read or seen item.
      const reads = state.reads
      const seen = [...owner.attention('cnv_1')!.seen]
      if (acknowledgement === 'retained header')
        await layout(composer, 0, 112, 1072)
      if (acknowledgement === 'during pending page')
        await act(async () => {
          readingCallbacks(history).onScroll(packet(queuedOffset))
          await wait()
        })
      await act(async () => {
        if (acknowledgement !== 'retained header') earlierHeight = 0
        // A no-progress projected page can retain the ordinary paging control.
        const terminal =
          acknowledgement === 'retained header'
            ? initial
            : { ...initial, hasEarlier: false, historyBefore: 1 }
        state.update(terminal)
        finish(terminal)
        await wait(80)
        if (acknowledgement !== 'retained header')
          readingCallbacks(history).onContentSizeChange(1105, extent())
        await wait(80)
      })
      const afterHeader = body.getBoundingClientRect().top
      await until(
        () =>
          node.querySelector('[data-testid="chat-history-jump-retry"]') != null,
        3500
      )
      moves.length = 0
      await layout(composer, 0, 128, 1072)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(1105, extent())
        await wait(80)
      })
      const afterError = body.getBoundingClientRect().top
      expect(owner.draft('cnv_1').text).equals(draft.text)
      expect(owner.draft('cnv_1').mentionTokens).deep.equals(
        draft.mentionTokens
      )
      expect(state.reads).equals(reads)
      expect([...owner.attention('cnv_1')!.seen]).deep.equals(seen)
      expect(
        owner.draft('cnv_1').followNewest,
        `Explicit old-pin navigation must retain reader ownership; header=${afterHeader}, error=${afterError}, baseline=${before}`
      ).equals(false)
      expect(state.loads).equals(1)
      expect(
        moves,
        'Error chrome must not follow the newest edge'
      ).not.contains(extent() - 1000)
      expect(
        Math.abs(afterError - before),
        `Physical tall reader must survive empty/error geometry; header=${afterHeader}, error=${afterError}, baseline=${before}`
      ).at.most(3)
    })
  }
})

describe('a chat that could not be opened', function () {
  it('opens on the engine’s word after its timed tries are spent', async function () {
    const state = fixture(view({ messages: [message({ seq: 1 })] }))
    let tries = 0
    let refuse = true
    const opened = state.engine.view('cnv_1')!
    state.setOpen(async () => {
      tries += 1
      if (refuse) throw new Error('offline')
      return opened
    })
    // The timed tries, quickly.
    const realInterval = globalThis.setInterval
    globalThis.setInterval = ((run: () => void) =>
      realInterval(run, 1)) as typeof setInterval
    try {
      await render(screen(state.engine))
      await act(async () => {
        await wait(150)
      })
      expect(tries, 'every timed try, and no more').equals(OPEN_TRIES)
      refuse = false
      await act(async () => {
        state.update(opened)
        await wait()
      })
      expect(tries, 'the engine’s word tries again').equals(OPEN_TRIES + 1)
      await act(async () => {
        await wait(50)
      })
      expect(tries, 'opened: nothing more').equals(OPEN_TRIES + 1)
    } finally {
      globalThis.setInterval = realInterval
    }
  })
})

describe('Go to latest at the live edge', function () {
  const latest = (): HTMLElement | null =>
    host!.querySelector<HTMLElement>('[data-testid="chat-jump-latest"]')
  /** A browser history of 3000px in an 844px pane, scrolled by `scroll`. */
  async function mountHistory(
    owner: ChatDraftOwner,
    initial = view({
      ownReadSeq: 230,
      messages: [
        message({ id: 'msg_old', seq: 210 }),
        message({ id: 'msg_mid', seq: 220 }),
        message({ id: 'msg_new', seq: 230 })
      ]
    })
  ): Promise<{
    history: HTMLElement
    state: ReturnType<typeof fixture>
    wheel: (y: number) => Promise<void>
  }> {
    const state = fixture(initial)
    const node = await render(screen(state.engine, owner))
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const content = history.firstElementChild as HTMLElement
    const frame = node.querySelector<HTMLElement>(
      '[data-testid="chat-viewport"]'
    )!
    frame.getBoundingClientRect = () => rect(0, 844)
    history.getBoundingClientRect = () => rect(0, 844)
    content.getBoundingClientRect = () => rect(-history.scrollTop, 3000)
    // The rows measure in the window where the history shows them.
    const inWindow = (
      target: HTMLElement,
      top: () => number,
      height: number
    ): void => {
      Object.defineProperty(target, 'measureInWindow', {
        configurable: true,
        get:
          () =>
          (done: (x: number, y: number, w: number, h: number) => void) => {
            done(0, top(), 360, height)
          },
        set: () => {}
      })
    }
    inWindow(content, () => -history.scrollTop, 3000)
    Object.defineProperties(history, {
      clientWidth: { configurable: true, value: 360 },
      clientHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, value: 3000 }
    })
    history.scroll = options => {
      history.scrollTop = Math.min(
        (options as ScrollToOptions).top ?? 0,
        history.scrollHeight - history.clientHeight
      )
      history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    }
    for (const [id, y] of [
      ['msg_old', 0],
      ['msg_mid', 1000],
      ['msg_new', 2000]
    ] as const) {
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${id}"]`
      )
      if (row == null) continue
      row.getBoundingClientRect = () => rect(y - history.scrollTop, 1000)
      inWindow(row, () => y - history.scrollTop, 1000)
      Object.defineProperties(row, {
        offsetParent: { configurable: true, value: content },
        offsetTop: { configurable: true, value: y },
        offsetWidth: { configurable: true, value: 360 },
        offsetHeight: { configurable: true, value: 1000 }
      })
      await layout(row, y, 1000)
    }
    await layout(history, 0, 844)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, 3000)
      await wait()
    })
    const wheel = async (y: number): Promise<void> => {
      await act(async () => {
        history.dispatchEvent(
          new window.WheelEvent('wheel', {
            deltaY: y - history.scrollTop,
            bubbles: true
          })
        )
        history.scrollTop = y
        history.dispatchEvent(new window.Event('scroll', { bubbles: true }))
        readingCallbacks(history).onScroll(nativeEvent(y))
        await wait()
      })
    }
    return { history, state, wheel }
  }

  it('hides Latest at the newest message, offers it once the reader scrolls away, and hides it again after Latest', async function () {
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const { history, wheel } = await mountHistory(owner)
    expect(history.scrollTop, 'a fresh pane follows the newest').equals(2156)
    expect(latest(), 'nothing to go to at the live edge').equals(null)
    expect(
      host!.querySelector(`[aria-label="${lstrings.chat_latest}"]`),
      'not exposed to accessibility either'
    ).equals(null)
    expect(
      host!.querySelector('[data-testid="chat-latest-surface"]'),
      'no invisible surface left to intercept clicks'
    ).equals(null)

    await wheel(1500)
    expect(owner.draft('cnv_1').followNewest).equals(false)
    expect(latest(), 'scrolled away from the newest').not.equals(null)

    await click('chat-jump-latest')
    expect(history.scrollTop).equals(2156)
    await untilGone(latest, 'Go to latest')

    await wheel(2130)
    expect(
      latest(),
      'within the ordinary follow threshold is still the live edge'
    ).equals(null)
  })

  it("keeps Latest hidden while a following reader's end catches up with a grown message", async function () {
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const { history } = await mountHistory(owner)
    expect(latest()).equals(null)
    // A tall message grows the history; the end scroll that follows it lands
    // after a scroll report from before the growth.
    const instant = history.scroll.bind(history)
    const pending: Array<() => void> = []
    history.scroll = options => {
      pending.push(() => {
        instant(options as ScrollToOptions)
      })
    }
    Object.defineProperty(history, 'scrollHeight', {
      configurable: true,
      value: 4000
    })
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, 4000)
      await wait()
    })
    await act(async () => {
      readingCallbacks(history).onScroll({
        nativeEvent: {
          contentOffset: { x: 0, y: history.scrollTop },
          contentSize: { width: 360, height: 4000 },
          layoutMeasurement: { width: 360, height: 844 }
        }
      })
      await wait()
    })
    expect(
      latest(),
      'a following reader stays at the live edge while its end catches up'
    ).equals(null)
    history.scroll = instant
    await act(async () => {
      for (const run of pending) run()
      await wait()
    })
    expect(latest()).equals(null)
  })

  it('offers Latest to a reader restored away from the newest message', async function () {
    const workspace = newChatWorkspaceState()
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      scrollOffset: 400,
      hasScrollPosition: true,
      followNewest: false,
      scrollAnchor: { id: 'msg_old', relativeY: -400 }
    })
    const owner = new ChatDraftOwner(workspace)
    await mountHistory(owner)
    expect(latest()).not.equals(null)
  })
})

/** A browser's history with a phone list's end: an inset outside the rows. */
const noEndPadding = (): number => 0
function usePhoneKeyboard(
  options: Parameters<typeof HistoryList.useChatHistoryKeyboard>[0]
): ReturnType<typeof HistoryList.useChatHistoryKeyboard> {
  return {
    ...HistoryList.useChatHistoryKeyboard(options),
    managesEndInset: true,
    endPadding: noEndPadding
  }
}
describe('an Android wheel or trackpad above the list’s own end inset', function () {
  // The phone's list keeps the composer and tab bar clearance as its own
  // scroll inset: a scroll event's content size is the rows alone, and the
  // scroll range reaches the inset past them. At 390×844 with a 300 point
  // composer band the screen measures that clearance as 415.
  const ROWS = 2600
  const INSET = 415
  async function insetPane(os: 'android' | 'ios' = 'android'): Promise<{
    history: HTMLElement
    owner: ChatDraftOwner
    end: number
    inset: number
    wheel: (top: number) => Promise<void>
    closeKeyboard: (by: number, steps: number[]) => Promise<void>
    openDrawer: (by: number) => Promise<void>
    ease: (top: number) => Promise<void>
    dragTo: (top: number) => Promise<void>
    arrive: () => Promise<void>
    /** The last row, measured. */
    taller: (by: number) => Promise<void>
    moves: number[]
    latestShown: () => boolean
    badgeShown: () => boolean
  }> {
    const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: os
    })
    restorePlatform = () => {
      Object.defineProperty(Platform, 'OS', savedPlatform)
    }
    restore = fakeWindowSize({ width: 390, height: 844 })
    const current = message({ id: 'msg_inset_last', seq: 300 })
    const state = fixture(view({ messages: [current] }))
    const owner = new ChatDraftOwner(newChatWorkspaceState())
    const node = await render(
      React.cloneElement(screen(state.engine, owner), {
        historyKeyboard: usePhoneKeyboard
      })
    )
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const composer = node.querySelector<HTMLElement>(
      '[data-testid="chat-composer-band"]'
    )!
    let rows = ROWS
    let inset = INSET
    Object.defineProperties(history, {
      clientHeight: { configurable: true, value: 844 },
      offsetHeight: { configurable: true, value: 844 },
      scrollHeight: { configurable: true, get: () => rows + inset }
    })
    const packet = (top: number): unknown => ({
      nativeEvent: {
        contentOffset: { x: 0, y: top },
        contentSize: { width: 360, height: rows },
        layoutMeasurement: { width: 360, height: 844 }
      }
    })
    const moves: number[] = []
    history.scroll = options => {
      // The scroll view clamps a request to its range.
      const top = Math.min(
        Math.max(0, (options as ScrollToOptions).top ?? 0),
        rows + inset - 844
      )
      moves.push(top)
      history.scrollTop = top
      setTimeout(() => {
        if (history.isConnected) readingCallbacks(history).onScroll(packet(top))
      }, 0)
    }
    await layout(composer, 0, 300)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, rows)
      await wait()
    })
    await layout(history, 0, 844)
    const end = ROWS + INSET - 844
    await until(() => history.scrollTop === end)
    return {
      history,
      owner,
      end,
      inset: INSET,
      moves,
      // Android sends a wheel's offset first, then its momentum begin; no drag.
      wheel: async top => {
        await act(async () => {
          history.scrollTop = top
          readingCallbacks(history).onScroll(packet(top))
          readingCallbacks(history).onMomentumScrollBegin()
          await wait()
        })
      },
      // The list scrolls the end up a frame at a time as the keyboard closes,
      // with no momentum, while the screen still holds the open clearance;
      // the clearance shrinks once the keyboard has hidden.
      closeKeyboard: async (by, steps) => {
        for (const shift of steps)
          await act(async () => {
            history.scrollTop = end - shift
            readingCallbacks(history).onScroll(packet(end - shift))
            await wait()
          })
        inset -= by
        await layout(composer, 0, 300 - by)
      },
      // The band grows by the drawer at once; the list's end eases up after.
      openDrawer: async by => {
        inset += by
        await layout(composer, 0, 300 + by)
      },
      ease: async top => {
        await act(async () => {
          history.scrollTop = top
          readingCallbacks(history).onScroll(packet(top))
          await wait()
        })
      },
      dragTo: async top => {
        await act(async () => {
          const callbacks = readingCallbacks(history)
          callbacks.onScrollBeginDrag()
          history.scrollTop = top
          callbacks.onScroll(packet(top))
          callbacks.onScrollEndDrag(packet(top))
          await wait()
        })
      },
      arrive: async () => {
        rows += 100
        await act(async () => {
          state.update(
            view({
              messages: [current, message({ id: 'msg_inset_next', seq: 310 })]
            })
          )
          await wait()
          readingCallbacks(history).onContentSizeChange(360, rows)
          await wait()
        })
      },
      taller: async by => {
        rows += by
        await act(async () => {
          readingCallbacks(history).onContentSizeChange(360, rows)
          await wait()
        })
      },
      latestShown: () =>
        node.querySelector('[data-testid="chat-jump-latest"]') != null,
      badgeShown: () =>
        node.querySelector('[data-testid="chat-attention-count"]') != null
    }
  }

  for (const band of ['within the inset', 'past the inset'] as const)
    it(`stops following a reader who wheels up ${band}, and follows again back at the end`, async function () {
      const pane = await insetPane()
      const step = async (name: string, following: boolean): Promise<void> => {
        expect(pane.owner.draft('cnv_1').followNewest, name).equals(following)
        if (following)
          await untilGone(pane.latestShown, `${name}: Go to latest`)
        expect(pane.latestShown(), `${name}: Go to latest`).equals(!following)
        expect(pane.badgeShown(), `${name}: no badge`).equals(false)
      }
      await step('At the end', true)
      const notch = band === 'within the inset' ? 100 : pane.inset + 100
      await pane.wheel(pane.end - notch)
      await step('Wheeled up', false)
      const before = pane.moves.length
      await pane.arrive()
      expect(
        pane.moves.length,
        'The next message does not pull the reader down'
      ).equals(before)
      await pane.wheel(pane.end + 100)
      await step('Back at the end', true)
    })

  it('keeps following through the keyboard closing at the end', async function () {
    const pane = await insetPane()
    const step = (name: string): void => {
      expect(pane.latestShown(), `${name}: Go to latest`).equals(false)
      expect(pane.badgeShown(), `${name}: no badge`).equals(false)
    }
    step('At the end, the keyboard open')
    const closing = [20, 60, 120, 200]
    for (const [index, shift] of closing.entries()) {
      await pane.closeKeyboard(0, [shift])
      step(`The keyboard closing, frame ${index + 1}`)
    }
    await pane.closeKeyboard(200, [])
    step('The keyboard hidden')
    const before = pane.moves.length
    await pane.arrive()
    await until(() => pane.moves.length > before)
    step('The next message is followed')
  })

  const DRAWER = 200
  const expectFollows = async (
    pane: Awaited<ReturnType<typeof insetPane>>,
    follows: boolean
  ): Promise<void> => {
    // It fades as it goes.
    if (follows) await untilGone(pane.latestShown, 'Go to latest')
    expect(pane.latestShown(), 'Go to latest').equals(!follows)
    const before = pane.moves.length
    await pane.arrive()
    if (follows) await until(() => pane.moves.length > before)
    else expect(pane.moves.length).equals(before)
  }

  it('keeps following while the end eases up with a drawer', async function () {
    const pane = await insetPane()
    // Up and back to the end first, as a reader does.
    await pane.dragTo(pane.end - 300)
    expect(pane.latestShown()).equals(true)
    await pane.dragTo(pane.end)
    await untilGone(pane.latestShown, 'Go to latest')
    await pane.openDrawer(DRAWER)
    for (const short of [180, 120, 60]) {
      await pane.ease(pane.end + DRAWER - short)
      expect(pane.latestShown(), `${short} short of the new end`).equals(false)
    }
    await expectFollows(pane, true)
  })

  for (const os of ['android', 'ios'] as const) {
    it(`follows a message that arrives before the list has moved for a drawer: ${os}`, async function () {
      const pane = await insetPane(os)
      // An iPhone's list takes its one step last, as the drawer has landed.
      await pane.openDrawer(DRAWER)
      await expectFollows(pane, true)
      expect(pane.history.scrollTop, 'the newest message').equals(
        pane.end + DRAWER + 100
      )
      expect(pane.latestShown()).equals(false)
    })

    /** The list still has its old room, and stops every scroll there. */
    const oldRoom = (
      pane: Awaited<ReturnType<typeof insetPane>>
    ): { end: number } => {
      const room = { end: pane.end }
      const scroll = pane.history.scroll.bind(pane.history)
      pane.history.scroll = ((options: ScrollToOptions) => {
        scroll({ ...options, top: Math.min(options.top ?? 0, room.end) })
      }) as typeof pane.history.scroll
      return room
    }
    /** The rows grow, and the scroll that follows lands and is heard. */
    const grow = async (
      pane: Awaited<ReturnType<typeof insetPane>>,
      room: { end: number },
      why: string,
      by?: number
    ): Promise<void> => {
      room.end += by ?? 100
      const before = pane.moves.length
      if (by == null) await pane.arrive()
      else await pane.taller(by)
      await until(() => pane.moves.length > before)
      await act(async () => {
        await wait()
        await wait()
      })
      expect(pane.history.scrollTop, `${why}: at the old end`).equals(room.end)
      expect(pane.latestShown(), `${why}: Go to latest`).equals(false)
    }

    it(`keeps following message after message until the list has moved for a drawer: ${os}`, async function () {
      const pane = await insetPane(os)
      await pane.openDrawer(DRAWER)
      const room = oldRoom(pane)
      await grow(pane, room, 'a message')
      await grow(pane, room, 'one more')
      await grow(pane, room, 'measured taller than its estimate', 60)
      // The list's step lands.
      room.end = Infinity
      await pane.ease(pane.end + 260 + DRAWER)
      expect(pane.latestShown(), 'landed').equals(false)
      if (os === 'android') return
      // The mark is gone: a tap on the status bar scrolls with no drag.
      await pane.ease(0)
      await expectFollows(pane, false)
    })

    it(`stops following a reader who scrolls up before the list has moved for a drawer: ${os}`, async function () {
      const pane = await insetPane(os)
      await pane.openDrawer(DRAWER)
      await grow(pane, oldRoom(pane), 'a message')
      await pane.dragTo(pane.end - 300)
      await expectFollows(pane, false)
    })

    it(`follows on at the old end when the drawer goes before the list has moved: ${os}`, async function () {
      const pane = await insetPane(os)
      await pane.openDrawer(DRAWER)
      await grow(pane, oldRoom(pane), 'a message')
      await pane.openDrawer(-DRAWER)
      expect(pane.latestShown()).equals(false)
      await expectFollows(pane, true)
      if (os === 'android') return
      await pane.ease(0)
      await expectFollows(pane, false)
    })

    it(`does not follow a reader who had scrolled away as a drawer opens: ${os}`, async function () {
      const pane = await insetPane(os)
      await pane.dragTo(pane.end - 300)
      await pane.openDrawer(DRAWER)
      await expectFollows(pane, false)
    })
  }

  for (const [name, short, follows] of [
    ['leaves the end', 260, false],
    ['ends within reach of the new end', 40, true]
  ] as const)
    it(`takes a drag during the ease that ${name}`, async function () {
      const pane = await insetPane()
      await pane.openDrawer(DRAWER)
      await pane.ease(pane.end + 80)
      await pane.dragTo(pane.end - 60)
      expect(pane.latestShown()).equals(true)
      await pane.dragTo(pane.end + DRAWER - short)
      await expectFollows(pane, follows)
    })

  it('keeps following a wheel notch smaller than the threshold at the end', async function () {
    const pane = await insetPane()
    await pane.wheel(pane.end - 30)
    expect(pane.owner.draft('cnv_1').followNewest).equals(true)
    expect(pane.latestShown()).equals(false)
    const before = pane.moves.length
    await pane.arrive()
    await until(() => pane.moves.length > before)
  })
})

describe('a phone reader restored near the end before its end clearance', function () {
  // Android reports offsets in device pixels over the density, a fraction
  // off the offset the screen asked for.
  for (const reportedOff of [0, 0.38, 0.6, -0.38])
    it(`reaches its saved place once the list’s own end inset lands (reported ${reportedOff} px off)`, async function () {
      // The phone's list keeps the composer and tab bar clearance as its own
      // scroll inset, which reaches the range after the rows themselves.
      const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'android'
      })
      restorePlatform = () => {
        Object.defineProperty(Platform, 'OS', savedPlatform)
      }
      restore = fakeWindowSize({ width: 390, height: 844 })
      const current = message({ id: 'msg_near_end_reader', seq: 300 })
      const state = fixture(view({ messages: [current] }))
      const workspace = newChatWorkspaceState()
      // Within one end clearance of the last row, as the person left it.
      const rowY = 2280
      const saved = { id: current.id, relativeY: 300 }
      workspace.drafts.set('cnv_1', {
        text: '',
        picked: [],
        scrollOffset: rowY - saved.relativeY,
        hasScrollPosition: true,
        followNewest: false,
        scrollAnchor: saved
      })
      const owner = new ChatDraftOwner(workspace)
      const node = await render(
        React.cloneElement(screen(state.engine, owner), {
          historyKeyboard: usePhoneKeyboard
        })
      )
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const content = history.firstElementChild as HTMLElement
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${current.id}"]`
      )!
      const composer = node.querySelector<HTMLElement>(
        '[data-testid="chat-composer-band"]'
      )!
      // The rows alone; the end inset is outside the scroll content.
      const rows = 2600
      type Measure = (
        done: (x: number, y: number, width: number, height: number) => void
      ) => void
      const windowAt = (target: HTMLElement, top: () => number): void => {
        Object.defineProperty(target, 'measureInWindow', {
          configurable: true,
          get: (): Measure => done => {
            done(0, top(), 360, 100)
          },
          set: () => {}
        })
      }
      windowAt(row, () => rowY - history.scrollTop)
      windowAt(content, () => -history.scrollTop)
      const moves: number[] = []
      history.scroll = options => {
        const top = Math.max(0, (options as ScrollToOptions).top ?? 0)
        moves.push(top)
        history.scrollTop = top
        // A phone reports the scroll after the restoration that asked for it,
        // the held-short one a fraction off.
        const reported = top < rowY - saved.relativeY ? top + reportedOff : top
        setTimeout(() => {
          if (history.isConnected)
            readingCallbacks(history).onScroll(nativeEvent(reported))
        }, 0)
      }
      await layout(row, rowY, 100)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, rows)
        await wait()
      })
      await layout(history, 0, 844)
      await until(() => moves.length > 0 && history.scrollTop < rowY - 300)
      const capped = history.scrollTop
      expect(
        capped,
        'Restored before the composer is measured: short of the saved place'
      ).lessThan(rowY - saved.relativeY)
      const near = (
        anchor: { id: string; relativeY: number } | undefined
      ): boolean =>
        anchor?.id === saved.id &&
        Math.abs(anchor.relativeY - saved.relativeY) <= 1
      expect(
        near(owner.draft('cnv_1').scrollAnchor),
        'Held short, the reader keeps its saved place'
      ).equals(true)
      // The composer is measured: the end clearance arrives.
      await layout(composer, 0, 300)
      await until(
        () => Math.abs(history.scrollTop - (rowY - saved.relativeY)) <= 1
      )
      expect(history.scrollTop).closeTo(rowY - saved.relativeY, 1)
      expect(near(owner.draft('cnv_1').scrollAnchor)).equals(true)
      expect(owner.draft('cnv_1').followNewest).equals(false)
    })

  for (const outcome of ['lands', 'dragged', 'never lands'] as const)
    it(
      outcome === 'lands'
        ? 'reaches its saved place when the list applies its end inset after cutting the restore short'
        : outcome === 'dragged'
          ? 'leaves a reader who drags where they are while the list’s end inset is awaited'
          : 'stops checking a restore the list never lets reach its saved place',
      async function () {
        const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
        Object.defineProperty(Platform, 'OS', {
          configurable: true,
          value: 'android'
        })
        restorePlatform = () => {
          Object.defineProperty(Platform, 'OS', savedPlatform)
        }
        restore = fakeWindowSize({ width: 390, height: 844 })
        const current = message({ id: 'msg_near_end_reader', seq: 300 })
        const state = fixture(view({ messages: [current] }))
        const workspace = newChatWorkspaceState()
        const rowY = 2280
        const saved = { id: current.id, relativeY: 300 }
        const place = rowY - saved.relativeY
        workspace.drafts.set('cnv_1', {
          text: '',
          picked: [],
          scrollOffset: place,
          hasScrollPosition: true,
          followNewest: false,
          scrollAnchor: saved
        })
        const owner = new ChatDraftOwner(workspace)
        const node = await render(
          React.cloneElement(screen(state.engine, owner), {
            historyKeyboard: usePhoneKeyboard
          })
        )
        const history = node.querySelector<HTMLElement>(
          '[data-testid="chat-message-history"]'
        )!
        const content = history.firstElementChild as HTMLElement
        const row = node.querySelector<HTMLElement>(
          `[data-testid="chat-message-row-${current.id}"]`
        )!
        const composer = node.querySelector<HTMLElement>(
          '[data-testid="chat-composer-band"]'
        )!
        const rows = 2600
        type Measure = (
          done: (x: number, y: number, width: number, height: number) => void
        ) => void
        const windowAt = (target: HTMLElement, top: () => number): void => {
          Object.defineProperty(target, 'measureInWindow', {
            configurable: true,
            get: (): Measure => done => {
              done(0, top(), 360, 100)
            },
            set: () => {}
          })
        }
        windowAt(row, () => rowY - history.scrollTop)
        windowAt(content, () => -history.scrollTop)
        // The scroll view itself, for a row measured against the viewport.
        windowAt(history, () => 0)
        // The list applies its end inset on its own thread: until then it
        // ends at its rows, whatever the screen has measured.
        let inset = 0
        const moves: number[] = []
        history.scroll = options => {
          const asked = Math.max(0, (options as ScrollToOptions).top ?? 0)
          const top = Math.min(asked, rows + inset - 844)
          moves.push(asked)
          history.scrollTop = top
          setTimeout(() => {
            if (history.isConnected)
              readingCallbacks(history).onScroll(nativeEvent(top))
          }, 0)
        }
        // The composer is measured before the rows: the screen already
        // counts the end clearance when it restores.
        await layout(composer, 0, 300)
        await layout(row, rowY, 100)
        await act(async () => {
          readingCallbacks(history).onContentSizeChange(360, rows)
          await wait()
        })
        await layout(history, 0, 844)
        await until(() => moves.includes(place))
        expect(history.scrollTop, 'Cut short at the rows’ end').equals(
          rows - 844
        )
        if (outcome === 'lands') {
          // The inset lands, with no event to say so.
          inset = 300
          await until(() => Math.abs(history.scrollTop - place) <= 1)
          expect(owner.draft('cnv_1').scrollAnchor?.id).equals(saved.id)
          expect(owner.draft('cnv_1').followNewest).equals(false)
          return
        }
        if (outcome === 'dragged') {
          const dragged = rows - 844 - 400
          await act(async () => {
            readingCallbacks(history).onScrollBeginDrag()
            history.scrollTop = dragged
            readingCallbacks(history).onScroll(nativeEvent(dragged))
            readingCallbacks(history).onScrollEndDrag(nativeEvent(dragged))
            await wait()
          })
          inset = 300
          const asked = moves.length
          await act(async () => {
            await wait(700)
          })
          expect(moves.length, 'No restore after the drag').equals(asked)
          expect(history.scrollTop).equals(dragged)
          return
        }
        // The inset never lands: the checks end.
        await until(() => moves.length >= 3)
        await act(async () => {
          await wait(1500)
        })
        const settled = moves.length
        await act(async () => {
          await wait(700)
        })
        expect(moves.length, 'The checks have ended').equals(settled)
        expect(settled).lessThan(12)
      }
    )

  for (const closing of ['keyboard', 'drawer'] as const)
    it(`leaves a held reader where it is when the ${closing} closes`, async function () {
      const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'android'
      })
      const listen = Object.getOwnPropertyDescriptor(Keyboard, 'addListener')!
      const keyboard = new KeyboardListeners()
      Object.defineProperty(Keyboard, 'addListener', {
        configurable: true,
        value: keyboard.add
      })
      restorePlatform = () => {
        Object.defineProperty(Platform, 'OS', savedPlatform)
        Object.defineProperty(Keyboard, 'addListener', listen)
      }
      restore = fakeWindowSize({ width: 390, height: 844 })
      const current = message({ id: 'msg_near_end_reader', seq: 300 })
      const state = fixture(view({ messages: [current] }))
      const workspace = newChatWorkspaceState()
      const rowY = 2280
      const saved = { id: current.id, relativeY: 300 }
      workspace.drafts.set('cnv_1', {
        text: '',
        picked: [],
        scrollOffset: rowY - saved.relativeY,
        hasScrollPosition: true,
        followNewest: false,
        scrollAnchor: saved
      })
      const owner = new ChatDraftOwner(workspace)
      const node = await render(
        React.cloneElement(screen(state.engine, owner), {
          historyKeyboard: usePhoneKeyboard,
          files: { ...files, PICK_SOURCES: ['photos', 'files'] }
        })
      )
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const content = history.firstElementChild as HTMLElement
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${current.id}"]`
      )!
      const pressLabel = async (label: string): Promise<void> => {
        await act(async () => {
          node.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
          await wait(50)
        })
      }
      type Measure = (
        done: (x: number, y: number, width: number, height: number) => void
      ) => void
      const windowAt = (target: HTMLElement, top: () => number): void => {
        Object.defineProperty(target, 'measureInWindow', {
          configurable: true,
          get: (): Measure => done => {
            done(0, top(), 360, 100)
          },
          set: () => {}
        })
      }
      windowAt(row, () => rowY - history.scrollTop)
      windowAt(content, () => -history.scrollTop)
      // The chat's frame ends at the keyboard's top while it shows.
      let frameHeight = 844
      Object.defineProperty(
        node.querySelector<HTMLElement>('[data-testid="chat-viewport"]')!,
        'measureInWindow',
        {
          configurable: true,
          get: (): Measure => done => {
            done(0, 0, 390, frameHeight)
          },
          set: () => {}
        }
      )
      const moves: number[] = []
      history.scroll = options => {
        const top = Math.max(0, (options as ScrollToOptions).top ?? 0)
        moves.push(top)
        history.scrollTop = top
        setTimeout(() => {
          if (history.isConnected)
            readingCallbacks(history).onScroll(nativeEvent(top))
        }, 0)
      }
      await layout(row, rowY, 100)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, 2600)
        await wait()
      })
      await layout(history, 0, 844)
      await until(() => moves.length > 0 && history.scrollTop < rowY - 300)
      const held = history.scrollTop
      const keyEvent = (
        screenY: number,
        height: number
      ): {
        endCoordinates: { screenY: number; width: number; height: number }
      } => ({
        endCoordinates: { screenY, width: 390, height }
      })
      if (closing === 'keyboard')
        await act(async () => {
          frameHeight = 530
          keyboard.get('keyboardDidShow')!(keyEvent(530, 314))
          await wait(50)
        })
      else await pressLabel(lstrings.chat_attach)
      const opened = moves.length
      if (closing === 'keyboard')
        await act(async () => {
          frameHeight = 844
          keyboard.get('keyboardDidHide')!(keyEvent(844, 0))
          await wait(80)
        })
      else await pressLabel(lstrings.chat_close_attachments)
      expect(
        moves.slice(opened),
        'closing it lifts the end on its own; the held reader stays'
      ).deep.equals([])
      expect(history.scrollTop).equals(held)
    })

  it('leaves a held reader where it is when a message arrives and the inset never grows', async function () {
    const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: 'android'
    })
    restorePlatform = () => {
      Object.defineProperty(Platform, 'OS', savedPlatform)
    }
    restore = fakeWindowSize({ width: 390, height: 844 })
    const current = message({ id: 'msg_near_end_reader', seq: 300 })
    const state = fixture(view({ messages: [current] }))
    const workspace = newChatWorkspaceState()
    const rowY = 2280
    const saved = { id: current.id, relativeY: 300 }
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      scrollOffset: rowY - saved.relativeY,
      hasScrollPosition: true,
      followNewest: false,
      scrollAnchor: saved
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(
      React.cloneElement(screen(state.engine, owner), {
        historyKeyboard: usePhoneKeyboard
      })
    )
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const content = history.firstElementChild as HTMLElement
    const row = node.querySelector<HTMLElement>(
      `[data-testid="chat-message-row-${current.id}"]`
    )!
    type Measure = (
      done: (x: number, y: number, width: number, height: number) => void
    ) => void
    const windowAt = (target: HTMLElement, top: () => number): void => {
      Object.defineProperty(target, 'measureInWindow', {
        configurable: true,
        get: (): Measure => done => {
          done(0, top(), 360, 100)
        },
        set: () => {}
      })
    }
    windowAt(row, () => rowY - history.scrollTop)
    windowAt(content, () => -history.scrollTop)
    const moves: number[] = []
    history.scroll = options => {
      const top = Math.max(0, (options as ScrollToOptions).top ?? 0)
      moves.push(top)
      history.scrollTop = top
      setTimeout(() => {
        if (history.isConnected)
          readingCallbacks(history).onScroll(nativeEvent(top))
      }, 0)
    }
    await layout(row, rowY, 100)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, 2600)
      await wait()
    })
    await layout(history, 0, 844)
    await until(() => moves.length > 0 && history.scrollTop < rowY - 300)
    const held = history.scrollTop
    await act(async () => {
      await wait(80)
    })
    // A message arrives below; the end inset that held the reader short never
    // grows (the reader left with the keyboard open, say).
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, 2800)
      await wait(80)
    })
    expect(
      history.scrollTop,
      'the arriving message does not move the held reader'
    ).equals(held)
  })

  it("drops a held reader's saved place when it jumps to a quoted message", async function () {
    const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: 'android'
    })
    restorePlatform = () => {
      Object.defineProperty(Platform, 'OS', savedPlatform)
    }
    restore = fakeWindowSize({ width: 390, height: 844 })
    const quoted = message({ id: 'msg_quoted_above', seq: 290 })
    const current = message({
      id: 'msg_near_end_reader',
      seq: 300,
      quote: {
        id: quoted.id,
        authorId: quoted.senderUserId,
        authorName: quoted.senderName,
        snippet: quoted.body,
        status: 'ok'
      }
    })
    const state = fixture(view({ messages: [quoted, current] }))
    const workspace = newChatWorkspaceState()
    const rowY = 2280
    const quotedY = 1500
    const saved = { id: current.id, relativeY: 300 }
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      scrollOffset: rowY - saved.relativeY,
      hasScrollPosition: true,
      followNewest: false,
      scrollAnchor: saved
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(
      React.cloneElement(screen(state.engine, owner), {
        historyKeyboard: usePhoneKeyboard
      })
    )
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const content = history.firstElementChild as HTMLElement
    type Measure = (
      done: (x: number, y: number, width: number, height: number) => void
    ) => void
    const windowAt = (target: HTMLElement, top: () => number): void => {
      Object.defineProperty(target, 'measureInWindow', {
        configurable: true,
        get: (): Measure => done => {
          done(0, top(), 360, 100)
        },
        set: () => {}
      })
    }
    const rowOf = (id: string): HTMLElement =>
      node.querySelector<HTMLElement>(`[data-testid="chat-message-row-${id}"]`)!
    windowAt(rowOf(current.id), () => rowY - history.scrollTop)
    windowAt(rowOf(quoted.id), () => quotedY - history.scrollTop)
    windowAt(content, () => -history.scrollTop)
    const moves: number[] = []
    history.scroll = options => {
      const top = Math.max(0, (options as ScrollToOptions).top ?? 0)
      moves.push(top)
      history.scrollTop = top
      setTimeout(() => {
        if (history.isConnected)
          readingCallbacks(history).onScroll(nativeEvent(top))
      }, 0)
    }
    await layout(rowOf(quoted.id), quotedY, 100)
    await layout(rowOf(current.id), rowY, 100)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, 2600)
      await wait()
    })
    await layout(history, 0, 844)
    await until(() => moves.length > 0 && history.scrollTop < rowY - 300)
    expect(
      owner.draft('cnv_1').scrollAnchor?.id,
      'held short: the draft keeps the saved place'
    ).equals(current.id)
    await act(async () => {
      node
        .querySelector<HTMLElement>(
          `[data-testid="chat-message-row-${current.id}"] [aria-label^="Jump"]`
        )!
        .click()
      await wait(80)
    })
    await until(() => owner.draft('cnv_1').scrollAnchor?.id === quoted.id)
    expect(
      owner.draft('cnv_1').scrollAnchor?.id,
      'the draft saves the jump target'
    ).equals(quoted.id)
  })

  for (const before of [
    'pin band',
    'pin band with the inset',
    'layout pass'
  ] as const)
    it(`reaches its saved place once the inset lands after a ${before} restores the held row`, async function () {
      const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'android'
      })
      restorePlatform = () => {
        Object.defineProperty(Platform, 'OS', savedPlatform)
      }
      restore = fakeWindowSize({ width: 390, height: 844 })
      const current = message({ id: 'msg_near_end_reader', seq: 300 })
      const state = fixture(
        view({
          messages: [current],
          pins: [
            { messageId: current.id, pinnedAt: '2027-04-01T17:00:00.000Z' }
          ]
        })
      )
      const workspace = newChatWorkspaceState()
      const rowY = 2280
      const saved = { id: current.id, relativeY: 300 }
      workspace.drafts.set('cnv_1', {
        text: '',
        picked: [],
        scrollOffset: rowY - saved.relativeY,
        hasScrollPosition: true,
        followNewest: false,
        scrollAnchor: saved
      })
      const owner = new ChatDraftOwner(workspace)
      const node = await render(
        React.cloneElement(screen(state.engine, owner), {
          historyKeyboard: usePhoneKeyboard
        })
      )
      const history = node.querySelector<HTMLElement>(
        '[data-testid="chat-message-history"]'
      )!
      const content = history.firstElementChild as HTMLElement
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-message-row-${current.id}"]`
      )!
      type Measure = (
        done: (x: number, y: number, width: number, height: number) => void
      ) => void
      const windowAt = (target: HTMLElement, top: () => number): void => {
        Object.defineProperty(target, 'measureInWindow', {
          configurable: true,
          get: (): Measure => done => {
            done(0, top(), 360, 100)
          },
          set: () => {}
        })
      }
      windowAt(row, () => rowY - history.scrollTop)
      windowAt(content, () => -history.scrollTop)
      const moves: number[] = []
      history.scroll = options => {
        const top = Math.max(0, (options as ScrollToOptions).top ?? 0)
        moves.push(top)
        history.scrollTop = top
        setTimeout(() => {
          if (history.isConnected)
            readingCallbacks(history).onScroll(nativeEvent(top))
        }, 0)
      }
      await layout(row, rowY, 100)
      await act(async () => {
        readingCallbacks(history).onContentSizeChange(360, 2600)
        await wait()
      })
      await layout(history, 0, 844)
      await until(() => moves.length > 0 && history.scrollTop < rowY - 300)
      await act(async () => {
        await wait(80)
      })
      const handler = (target: Element): ((event: unknown) => void) =>
        (target as HTMLElement & { __reactLayoutHandler: (e: unknown) => void })
          .__reactLayoutHandler
      const band = node.querySelector<HTMLElement>(
        '[data-testid="chat-pinned-content"]'
      )!
      const composer = node.querySelector<HTMLElement>(
        '[data-testid="chat-composer-band"]'
      )!
      const at = (y: number, height: number): unknown => ({
        nativeEvent: { layout: { x: 0, y, width: 360, height } }
      })
      if (before === 'pin band') {
        await layout(band, 0, 56)
        await act(async () => {
          await wait(80)
        })
        await layout(composer, 0, 300)
      } else if (before === 'pin band with the inset')
        await act(async () => {
          handler(band)(at(0, 56))
          handler(composer)(at(0, 300))
          await wait(80)
        })
      else {
        await layout(history, 0, 844)
        await act(async () => {
          await wait(80)
        })
        await layout(composer, 0, 300)
      }
      await until(
        () => Math.abs(history.scrollTop - (rowY - saved.relativeY)) <= 1
      )
      expect(history.scrollTop, 'the saved place').closeTo(
        rowY - saved.relativeY,
        1
      )
    })

  it('keeps a held reader’s saved place through a whole visit until the inset lands, then follows its jump', async function () {
    const savedPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: 'android'
    })
    const listen = Object.getOwnPropertyDescriptor(Keyboard, 'addListener')!
    const keyboard = new KeyboardListeners()
    Object.defineProperty(Keyboard, 'addListener', {
      configurable: true,
      value: keyboard.add
    })
    restorePlatform = () => {
      Object.defineProperty(Platform, 'OS', savedPlatform)
      Object.defineProperty(Keyboard, 'addListener', listen)
    }
    restore = fakeWindowSize({ width: 390, height: 844 })
    const quoted = message({ id: 'msg_quoted_above', seq: 290 })
    const current = message({
      id: 'msg_near_end_reader',
      seq: 300,
      quote: {
        id: quoted.id,
        authorId: quoted.senderUserId,
        authorName: quoted.senderName,
        snippet: quoted.body,
        status: 'ok'
      }
    })
    const state = fixture(
      view({
        messages: [quoted, current],
        pins: [{ messageId: current.id, pinnedAt: '2027-04-01T17:00:00.000Z' }]
      })
    )
    const workspace = newChatWorkspaceState()
    const rowY = 2280
    const quotedY = 1500
    const saved = { id: current.id, relativeY: 300 }
    const place = rowY - saved.relativeY
    workspace.drafts.set('cnv_1', {
      text: '',
      picked: [],
      scrollOffset: place,
      hasScrollPosition: true,
      followNewest: false,
      scrollAnchor: saved
    })
    const owner = new ChatDraftOwner(workspace)
    const node = await render(
      React.cloneElement(screen(state.engine, owner), {
        historyKeyboard: usePhoneKeyboard
      })
    )
    const history = node.querySelector<HTMLElement>(
      '[data-testid="chat-message-history"]'
    )!
    const content = history.firstElementChild as HTMLElement
    type Measure = (
      done: (x: number, y: number, width: number, height: number) => void
    ) => void
    const windowAt = (
      target: HTMLElement,
      top: () => number,
      height = 100
    ): void => {
      Object.defineProperty(target, 'measureInWindow', {
        configurable: true,
        get: (): Measure => done => {
          done(0, top(), 360, height)
        },
        set: () => {}
      })
    }
    const rowOf = (id: string): HTMLElement =>
      node.querySelector<HTMLElement>(`[data-testid="chat-message-row-${id}"]`)!
    windowAt(rowOf(current.id), () => rowY - history.scrollTop)
    windowAt(rowOf(quoted.id), () => quotedY - history.scrollTop)
    windowAt(content, () => -history.scrollTop)
    // The chat's frame ends at the keyboard's top while it shows.
    let frameHeight = 844
    windowAt(
      node.querySelector<HTMLElement>('[data-testid="chat-viewport"]')!,
      () => 0,
      844
    )
    Object.defineProperty(
      node.querySelector<HTMLElement>('[data-testid="chat-viewport"]')!,
      'measureInWindow',
      {
        configurable: true,
        get: (): Measure => done => {
          done(0, 0, 390, frameHeight)
        },
        set: () => {}
      }
    )
    const moves: number[] = []
    history.scroll = options => {
      const top = Math.max(0, (options as ScrollToOptions).top ?? 0)
      moves.push(top)
      history.scrollTop = top
      setTimeout(() => {
        if (history.isConnected)
          readingCallbacks(history).onScroll(nativeEvent(top))
      }, 0)
    }
    const savedAnchor = (): { id: string; relativeY: number } | undefined =>
      owner.draft('cnv_1').scrollAnchor
    const keyEvent = (screenY: number, height: number): KeyboardFrame => ({
      endCoordinates: { screenY, width: 390, height }
    })

    // 1. Reopened before the composer is measured: cut short, held.
    await layout(rowOf(quoted.id), quotedY, 100)
    await layout(rowOf(current.id), rowY, 100)
    await act(async () => {
      readingCallbacks(history).onContentSizeChange(360, 2600)
      await wait()
    })
    await layout(history, 0, 844)
    await until(() => moves.length > 0 && history.scrollTop < place)
    const short = history.scrollTop
    expect(short, '1: short of the saved place').lessThan(place)
    expect(savedAnchor(), '1: held, the saved place is kept').deep.equals(saved)

    // 2. The pin band measures.
    await layout(
      node.querySelector<HTMLElement>('[data-testid="chat-pinned-content"]')!,
      0,
      56
    )
    await act(async () => {
      await wait(80)
    })
    expect(history.scrollTop, '2: still short').equals(short)
    expect(savedAnchor()?.id, '2: still held').equals(saved.id)
    expect(savedAnchor()?.relativeY).closeTo(saved.relativeY, 1)

    // 3. The restoration's settle checks run.
    await act(async () => {
      await wait(600)
    })
    expect(history.scrollTop, '3: nothing to settle while held').equals(short)
    expect(savedAnchor()?.id, '3: still held').equals(saved.id)

    // 4. The keyboard opens and closes.
    await act(async () => {
      frameHeight = 530
      keyboard.get('keyboardDidShow')!(keyEvent(530, 314))
      await wait(50)
    })
    await act(async () => {
      frameHeight = 844
      keyboard.get('keyboardDidHide')!(keyEvent(844, 0))
      await wait(80)
    })
    expect(history.scrollTop, '4: the keyboard does not move it').equals(short)
    expect(savedAnchor()?.id, '4: still held').equals(saved.id)

    // 5. The composer is measured: the end inset lands.
    await layout(
      node.querySelector<HTMLElement>('[data-testid="chat-composer-band"]')!,
      0,
      300
    )
    await until(() => Math.abs(history.scrollTop - place) <= 1)
    expect(history.scrollTop, '5: at the saved place').closeTo(place, 1)
    expect(savedAnchor()?.id, '5: the saved row').equals(saved.id)
    expect(savedAnchor()?.relativeY).closeTo(saved.relativeY, 1)

    // 6. A jump to the quoted message.
    await act(async () => {
      node
        .querySelector<HTMLElement>(
          `[data-testid="chat-message-row-${current.id}"] [aria-label^="Jump"]`
        )!
        .click()
      await wait(80)
    })
    await until(() => savedAnchor()?.id === quoted.id)
    expect(savedAnchor()?.id, '6: the draft saves the jump target').equals(
      quoted.id
    )
    expect(history.scrollTop, '6: the reader moved to it').lessThan(short)
  })

  it('keeps the keyboard coordination it mounted with', async function () {
    const calls = { first: 0, second: 0 }
    const useFirst: typeof HistoryList.useChatHistoryKeyboard = options => {
      calls.first += 1
      return HistoryList.useChatHistoryKeyboard(options)
    }
    const useSecond: typeof HistoryList.useChatHistoryKeyboard = options => {
      calls.second += 1
      return HistoryList.useChatHistoryKeyboard(options)
    }
    const state = fixture(view({ messages: [message({ seq: 300 })] }))
    await render(
      React.cloneElement(screen(state.engine), { historyKeyboard: useFirst })
    )
    await render(
      React.cloneElement(screen(state.engine), { historyKeyboard: useSecond })
    )
    expect(calls.first).greaterThan(0)
    expect(calls.second, 'a hook is chosen once, for the mount').equals(0)
  })
})
