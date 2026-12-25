import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  Dimensions,
  Platform
} from 'react-native'

import { MAX_BODY } from '../../common/chatContent'
import { userIdOfGumbo } from '../../common/userId'
import { fakeWindowSize } from '../../test/windowSize'
import { AppHeader } from '../components/AppHeader'
import { Button } from '../components/Button'
import { TextField } from '../components/TextField'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { ChatOverlayHost } from './ChatOverlayHost'
import { member, message, view } from './chatViews.test.helpers'
import { setComposerSelection } from './chatWebInteractions'
import { setComposerSelection as setNativeComposerSelection } from './chatWebInteractions.native'
import {
  ChatDraftOwner,
  emptyChatDraft,
  newChatWorkspaceState
} from './chatWorkspaceModel'
import { ConversationScreen } from './ConversationScreen'
import type { ConversationView } from './engine/engine'
import type { ChatEngineListener } from './engine/store'
import { MentionPicker } from './MentionPicker'
import type { ChatScreenEngine } from './screenEngine'

let root: Root | undefined
let host: HTMLElement | undefined
let restoreViewport: (() => void) | undefined
let restoreMotion: (() => void) | undefined
let restoreAnimation: (() => void) | undefined
let restoreDimensions: (() => void) | undefined
let restoreBack: (() => void) | undefined
let restorePlatform: (() => void) | undefined
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
  restoreViewport?.()
  restoreViewport = undefined
  restoreMotion?.()
  restoreMotion = undefined
  restoreAnimation?.()
  restoreAnimation = undefined
  restoreDimensions?.()
  restoreDimensions = undefined
  restorePlatform?.()
  restorePlatform = undefined
  restoreBack?.()
  restoreBack = undefined
})
const wait = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 30))
}
async function render(element: React.ReactElement): Promise<HTMLElement> {
  restoreViewport ??= fakeWindowSize({ width: 390, height: 844 })
  if (root == null) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ChatOverlayHost>{element}</ChatOverlayHost>
      </ThemeProvider>
    )
    await wait()
  })
  return host!
}
function labelled(label: string): HTMLElement {
  return host!.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
}
function button(label: string): HTMLElement {
  const found = [
    ...host!.querySelectorAll<HTMLElement>('[role="button"],button')
  ].find(
    node =>
      node.getAttribute('aria-label') === label ||
      (node.getAttribute('aria-label') == null &&
        node.textContent?.endsWith(label) === true)
  )
  expect(found, label).not.equals(undefined)
  return found!
}
async function click(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
    await wait()
  })
}
async function type(
  field: HTMLInputElement | HTMLTextAreaElement,
  next: string
): Promise<void> {
  const prototype =
    field instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, next)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
    await wait()
  })
}
function fixture(): {
  engine: ChatScreenEngine
  calls: unknown[][]
  readonly shown: ConversationView
  update: (next: ConversationView) => void
  setFail: (value: boolean) => void
  setSend: (work: Promise<undefined>) => void
} {
  let shown = view({
    members: [
      member(userIdOfGumbo(1), 'Trea Turner'),
      member(userIdOfGumbo(2), 'Aaron Judge', { label: 'Coach' }),
      member(userIdOfGumbo(3), 'Aaron Judge', { label: 'Guardian' })
    ]
  })
  const listeners = new Set<ChatEngineListener>()
  const calls: unknown[][] = []
  let fail = false
  let sendWork: Promise<undefined> | undefined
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
    loadEarlier: async () => shown,
    sendText: async (...args) => {
      calls.push(['text', ...args])
      if (fail) throw new Error('Unavailable')
      await sendWork
      return undefined
    },
    attach: async (...args) => {
      calls.push(['attach', ...args])
      return undefined
    },
    edit: async (...args) => {
      calls.push(['edit', ...args])
    },
    react: async () => {},
    deleteMessage: async () => {},
    moderatorDelete: async () => {},
    report: async () => ({ id: 'crp_fixture', verified: true }),
    markRead: async () => {},
    typing: () => true,
    openAttachment: async () => new Uint8Array(),
    approvals: () => [],
    approve: async () => {},
    fillGrants: async () => 0,
    safetyNumber: async () => undefined
  }
  return {
    engine,
    calls,
    get shown(): ConversationView {
      return shown
    },
    update(next: ConversationView): void {
      shown = next
      for (const listener of listeners)
        listener({ type: 'conversation', conversationId: 'cnv_1' })
    },
    setFail(value: boolean): void {
      fail = value
    },
    setSend(work: Promise<undefined>): void {
      sendWork = work
    }
  }
}
const files = {
  PICK_SOURCES: [],
  pickFiles: async () => [],
  bytesUri: async () => 'blob:fixture',
  releaseUri: async () => {},
  saveFile: async () => {}
}
const screen = (
  engine: ChatScreenEngine,
  over: Partial<React.ComponentProps<typeof ConversationScreen>> = {}
): React.ReactElement => (
  <ConversationScreen
    engine={engine}
    conversationId="cnv_1"
    userId={userIdOfGumbo(1)}
    onMembers={() => {}}
    files={files}
    {...over}
  />
)
/** Whom the picker offers, without a row still drawn as it leaves. */
function offered(): string[] {
  return [...host!.querySelectorAll('[data-testid^="chat-mention-member-"]')]
    .filter(node => node.closest('[aria-hidden="true"]') === null)
    .map(node => node.getAttribute('data-testid')!.slice(20))
}
/** Whether the picker says `text` now, rather than still drawing it as it goes. */
function says(text: string): boolean {
  return [...host!.querySelectorAll('*')].some(
    node =>
      node.childElementCount === 0 &&
      node.textContent === text &&
      node.closest('[aria-hidden="true"]') === null
  )
}
async function choose(id: string): Promise<void> {
  await click(
    host!.querySelector<HTMLElement>(
      `[data-testid="chat-mention-member-${id}"]`
    )!
  )
}

function nativePicker(platform: 'ios' | 'android' = 'ios'): {
  arrive: () => Promise<void>
  finish: () => Promise<void>
  back: () => void
  late: () => void
} {
  const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { configurable: true, value: platform })
  restorePlatform = () => Object.defineProperty(Platform, 'OS', saved)
  const timing = Object.getOwnPropertyDescriptor(Animated, 'timing')!
  const animations: Array<{
    value: Animated.Value
    toValue?: unknown
    end?: (result: { finished: boolean }) => void
  }> = []
  Object.defineProperty(Animated, 'timing', {
    configurable: true,
    value: (value: Animated.Value, options?: { toValue?: unknown }) => {
      const run: (typeof animations)[number] = {
        value,
        toValue: options?.toValue
      }
      animations.push(run)
      return {
        start: (end: (result: { finished: boolean }) => void) => {
          run.end = end
        },
        stop: () => {},
        reset: () => {}
      }
    }
  })
  restoreAnimation = () => Object.defineProperty(Animated, 'timing', timing)
  let onBack: (() => boolean | null | undefined) | undefined
  const back = Object.getOwnPropertyDescriptor(BackHandler, 'addEventListener')!
  Object.defineProperty(BackHandler, 'addEventListener', {
    configurable: true,
    value: (_name: string, accept: () => boolean | null | undefined) => {
      onBack = accept
      return {
        remove: () => {
          onBack = undefined
        }
      }
    }
  })
  restoreBack = () =>
    Object.defineProperty(BackHandler, 'addEventListener', back)
  let completed: (typeof animations)[number] | undefined
  return {
    arrive: async () => {
      const entrance = animations.findLast(run => run.toValue === 1)!
      await act(async () => {
        entrance.value.setValue(1)
        entrance.end?.({ finished: true })
        await wait()
      })
    },
    finish: async () => {
      completed = animations.at(-1)!
      await act(async () => {
        completed!.value.setValue(0)
        completed!.end?.({ finished: true })
        await wait()
      })
    },
    back: () => {
      onBack?.()
    },
    late: () => {
      completed?.end?.({ finished: true })
    }
  }
}

/** Read a native-only prop from the component that rendered this DOM node. */
function nativeProps(
  node: HTMLElement,
  property: string
): Record<string, unknown> {
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, FiberNode>)[key]
  while (!(property in (fiber.memoizedProps ?? {}))) fiber = fiber.return!
  return fiber.memoizedProps
}
interface FiberNode {
  memoizedProps: Record<string, unknown>
  return?: FiberNode
}

const token = {
  userId: userIdOfGumbo(2),
  start: 0,
  end: 12,
  label: '@Aaron Judge'
}
describe('current-member mention picker', function () {
  it('releases the native modal and competing Search before selecting after exit', async function () {
    const native = nativePicker()
    const calls: Array<{ id: string; hidden: boolean; search: boolean }> = []
    function Scene(): React.ReactElement {
      const [open, setOpen] = useState(true)
      return (
        <>
          <input aria-label="Native composer" />
          {open && (
            <MentionPicker
              members={[member(userIdOfGumbo(2), 'Aaron Judge')]}
              onClose={() => {
                setOpen(false)
              }}
              onSelect={id => {
                const composer = labelled('Native composer')
                const hidden = composer.closest('[aria-hidden="true"]') != null
                const search =
                  host!.querySelector('[aria-label="Search members"]') != null
                calls.push({ id, hidden, search })
                if (!hidden && !search) composer.focus()
                setOpen(false)
              }}
            />
          )}
        </>
      )
    }
    await render(<Scene />)
    expect(document.activeElement).equals(labelled('Search members'))
    await choose(userIdOfGumbo(2))
    expect(
      calls,
      'Native selection must wait for Search unmount and the modal exit'
    ).deep.equals([])
    expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
    expect(labelled('Native composer').closest('[aria-hidden="true"]')).equals(
      null
    )
    const scene = host!.querySelector<HTMLElement>(
      '[data-testid="chat-picker-scene"]'
    )!
    expect(
      getComputedStyle(scene).pointerEvents,
      'Closing scene must shield the released chat'
    ).equals('auto')
    expect(
      getComputedStyle(scene.firstElementChild!).pointerEvents,
      'Closing controls must not receive another touch'
    ).equals('none')
    expect(scene.getAttribute('aria-hidden')).equals('true')
    await native.finish()
    expect(calls).deep.equals([
      { id: userIdOfGumbo(2), hidden: false, search: false }
    ])
    expect(document.activeElement).equals(labelled('Native composer'))
    expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
  })
  for (const platform of ['ios', 'android'] as const) {
    for (const method of [
      'Cancel',
      platform === 'ios' ? 'accessibility Escape' : 'hardware Back',
      'Escape'
    ] as const)
      it(`releases Search before ${platform} ${method} hands focus back once`, async () => {
        const native = nativePicker(platform)
        const calls: boolean[] = []
        function Scene(): React.ReactElement {
          const [open, setOpen] = useState(true)
          return (
            <>
              <input aria-label="Native composer" defaultValue="@" />
              {open && (
                <MentionPicker
                  members={[member(userIdOfGumbo(2), 'Aaron Judge')]}
                  onSelect={() => {
                    throw Error('Cancelled selection')
                  }}
                  onClose={() => {
                    const composer = labelled('Native composer')
                    calls.push(
                      composer.closest('[aria-hidden="true"]') == null &&
                        host!.querySelector('[aria-label="Search members"]') ==
                          null
                    )
                    composer.focus()
                    setOpen(false)
                  }}
                />
              )}
            </>
          )
        }
        await render(<Scene />)
        await act(async () => {
          if (method === 'Cancel') button('Cancel').click()
          else if (method === 'hardware Back') native.back()
          else if (method === 'accessibility Escape') {
            const scene = host!.querySelector<HTMLElement>(
              '[data-testid="chat-picker-scene"]'
            )!
            const escape = nativeProps(
              scene,
              'onAccessibilityEscape'
            ).onAccessibilityEscape
            if (typeof escape !== 'function')
              throw new Error('Expected iOS modal escape handler')
            escape()
          } else
            labelled('Search members').dispatchEvent(
              new window.KeyboardEvent('keydown', {
                key: 'Escape',
                bubbles: true
              })
            )
          await wait()
        })
        expect(calls).deep.equals([])
        expect(host!.querySelector('[aria-label="Search members"]')).equals(
          null
        )
        await native.finish()
        await act(async () => {
          native.late()
        })
        expect(calls).deep.equals([true])
        expect((labelled('Native composer') as HTMLInputElement).value).equals(
          '@'
        )
        expect(document.activeElement).equals(labelled('Native composer'))
      })

    it(`commits ${platform} selected ID/caret once and preserves reply/files`, async () => {
      const native = nativePicker(platform)
      const state = fixture()
      const owner = new ChatDraftOwner(newChatWorkspaceState())
      const draft = {
        ...emptyChatDraft(),
        replyTo: message({ id: 'msg_original' }),
        picked: [
          {
            bytes: new Uint8Array([1]),
            fileName: 'notes.pdf',
            contentType: 'application/pdf'
          }
        ]
      }
      await render(screen(state.engine, { draft, draftOwner: owner }))
      const input = host!.querySelector<HTMLTextAreaElement>(
        '[data-testid="chat-composer"]'
      )!
      await type(input, '@')
      const selected = host!.querySelector<HTMLElement>(
        `[data-testid="chat-mention-member-${userIdOfGumbo(3)}"]`
      )!
      await act(async () => {
        selected.click()
        selected.click()
        await wait()
      })
      expect(input.value).equals('@')
      await native.finish()
      await act(async () => {
        native.late()
        await wait()
      })
      expect(input.value).equals('@Aaron Judge ')
      expect(input.selectionStart).equals(13)
      expect(document.activeElement).equals(input)
      expect(owner.draft('cnv_1').replyTo?.id).equals('msg_original')
      expect(owner.draft('cnv_1').picked).deep.equals(draft.picked)
      expect(owner.draft('cnv_1').mentionTokens?.[0].userId).equals(
        userIdOfGumbo(3)
      )
      expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
      expect(state.calls).deep.equals([])
    })
  }

  for (const change of [
    'unmount',
    'background',
    'permission',
    'member loss'
  ] as const)
    it(`rejects pending native selection after ${change}`, async () => {
      const native = nativePicker()
      const state = fixture()
      await render(screen(state.engine))
      const input = host!.querySelector<HTMLTextAreaElement>(
        '[data-testid="chat-composer"]'
      )!
      await type(input, '@')
      await choose(userIdOfGumbo(2))
      if (change === 'unmount') await render(<div />)
      else if (change === 'background')
        await render(screen(state.engine, { active: false }))
      else
        await act(async () => {
          state.update({
            ...state.shown,
            ...(change === 'permission'
              ? { composer: 'locked' as const }
              : { members: [member(userIdOfGumbo(1), 'Trea Turner')] })
          })
          await wait()
        })
      await native.finish()
      expect(input.value).equals('@')
      expect(document.activeElement).not.equals(input)
      expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
      expect(state.calls).deep.equals([])
    })

  it('lets Android hardware Back replace a pending selection and ignores rapid rows/late completions', async () => {
    const native = nativePicker('android')
    const state = fixture()
    await render(screen(state.engine))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, '@')
    await choose(userIdOfGumbo(2))
    await act(async () => {
      native.back()
      native.back()
      await wait()
    })
    await native.finish()
    await act(async () => {
      native.late()
    })
    expect(input.value).equals('@')
    expect(document.activeElement).equals(input)
    expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
  })

  it('reopens native Search with its query/error after a rejected long insertion and allows retry', async () => {
    const native = nativePicker()
    const state = fixture()
    const draft = { ...emptyChatDraft(), text: 'x'.repeat(MAX_BODY - 2) + ' ' }
    await render(screen(state.engine, { draft }))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, draft.text + '@')
    await type(labelled('Search members') as HTMLInputElement, 'Aaron')
    await choose(userIdOfGumbo(2))
    expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
    await native.finish()
    await native.arrive()
    const search = labelled('Search members') as HTMLInputElement
    expect(search.value).equals('Aaron')
    expect(document.activeElement).equals(search)
    expect(host!.textContent).contains(
      'This mention would make the message too long.'
    )
    expect(input.value).equals(draft.text + '@')
    await type(input, '')
    await type(input, '@')
    await choose(userIdOfGumbo(3))
    await native.finish()
    expect(input.value).equals('@Aaron Judge ')
    expect(document.activeElement).equals(input)
    expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
  })

  for (const platform of ['web', 'ios', 'android'] as const)
    it(`focuses ${platform} Search ${platform === 'web' ? 'in its trusted activation' : 'once the scene has arrived'}`, async () => {
      const native = platform === 'web' ? undefined : nativePicker(platform)
      await render(
        <MentionPicker
          members={[member(userIdOfGumbo(2), 'Aaron Judge')]}
          onSelect={() => {}}
          onClose={() => {}}
        />
      )
      const search = labelled('Search members') as HTMLInputElement
      expect(
        nativeProps(search, 'onChangeText').autoFocus,
        'A native field focused mid-slide makes iOS scroll the chooser'
      ).equals(platform === 'web')
      search.blur()
      await native?.arrive()
      if (native != null) expect(document.activeElement).equals(search)
    })

  it('keeps web selection and Cancel synchronous in their trusted activation', async () => {
    let inPress = false
    const calls: boolean[] = []
    await render(
      <MentionPicker
        members={[member(userIdOfGumbo(2), 'Aaron Judge')]}
        onSelect={() => {
          calls.push(inPress)
        }}
        onClose={() => {
          calls.push(inPress)
        }}
      />
    )
    await act(async () => {
      inPress = true
      host!
        .querySelector<HTMLElement>(
          `[data-testid="chat-mention-member-${userIdOfGumbo(2)}"]`
        )!
        .click()
      button('Cancel').click()
      inPress = false
    })
    expect(calls).deep.equals([true, true])
  })
  it('finishes a native handoff after StrictMode effect replay without a late callback after unmount', async () => {
    const native = nativePicker()
    let selections = 0
    await render(
      <React.StrictMode>
        <MentionPicker
          members={[member(userIdOfGumbo(2), 'Aaron Judge')]}
          onSelect={() => {
            selections += 1
          }}
          onClose={() => {}}
        />
      </React.StrictMode>
    )
    await choose(userIdOfGumbo(2))
    await native.finish()
    expect(selections).equals(1)
    await render(<div />)
    await act(async () => {
      native.late()
    })
    expect(selections).equals(1)
  })
  for (const fontScale of [1, 1.5])
    it(`reserves the full Cancel label and target without shrinking at font scale ${fontScale}`, async function () {
      const saved = Object.getOwnPropertyDescriptor(Dimensions, 'get')!
      const get = Dimensions.get.bind(Dimensions)
      Object.defineProperty(Dimensions, 'get', {
        configurable: true,
        value: (key: Parameters<typeof Dimensions.get>[0]) => ({
          ...get(key),
          fontScale
        })
      })
      restoreDimensions = () => Object.defineProperty(Dimensions, 'get', saved)
      await render(
        <MentionPicker members={[]} onSelect={() => {}} onClose={() => {}} />
      )
      const cancel = button('Cancel')
      const style = getComputedStyle(cancel)
      expect(style.minWidth).equals(`${96 * fontScale}px`)
      expect(style.minHeight).equals('48px')
      expect(style.flexShrink).equals('0')
      expect(getComputedStyle(cancel.parentElement!).minWidth).equals(
        `${96 * fontScale}px`
      )
      const label = [...cancel.querySelectorAll<HTMLElement>('*')].find(
        node => node.childElementCount === 0 && node.textContent === 'Cancel'
      )!
      expect(getComputedStyle(label).fontSize).equals('14px')
      expect(getComputedStyle(label).color).equals('rgb(186, 26, 26)')
    })

  it('retains the shared header trailing-column default without a scene opt-in', async function () {
    await render(
      <AppHeader
        title="A screen"
        nav={<Button label="Cancel" kind="text" onPress={() => {}} />}
      />
    )
    const cancel = button('Cancel')
    expect(getComputedStyle(cancel.parentElement!).minWidth).equals('48px')
    expect(getComputedStyle(cancel).minWidth).equals('0px')
  })

  for (const width of [390, 1440])
    it(`anchors the glass title and Cancel above Search outside scroll flow (${width})`, async function () {
      restoreViewport = fakeWindowSize({ width, height: 844 })
      let closed = 0
      const node = await render(
        <MentionPicker
          members={[member(userIdOfGumbo(2), 'Aaron Judge')]}
          onSelect={() => {}}
          onClose={() => {
            closed++
          }}
        />
      )
      const title = [...node.querySelectorAll<HTMLElement>('*')].find(
        element =>
          element.childElementCount === 0 &&
          element.textContent === 'Mention a member'
      )!
      const cancel = button('Cancel')
      let header = title.parentElement!
      while (!header.contains(cancel)) header = header.parentElement!
      const slot = header.parentElement!
      const transition = node.querySelector<HTMLElement>(
        '[data-testid="chat-picker-transition"]'
      )!
      const scroll = node.querySelector<HTMLElement>(
        '[data-testid="chat-picker-content"]'
      )!
      expect(getComputedStyle(slot).position).equals('absolute')
      expect(getComputedStyle(slot).top).equals('0px')
      expect(getComputedStyle(slot).left).equals('0px')
      expect(getComputedStyle(slot).right).equals('0px')
      expect(slot.parentElement).equals(transition)
      expect(scroll.parentElement).equals(transition)
      expect(slot.contains(title) && slot.contains(cancel)).equals(true)
      const search = labelled('Search members')
      expect(scroll.contains(search)).equals(true)
      expect(document.activeElement).equals(search)
      const measured = header as HTMLElement & {
        __reactLayoutHandler: (event: unknown) => void
      }
      for (const height of [76, 128]) {
        await act(async () => {
          measured.__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width, height } }
          })
        })
        expect(getComputedStyle(scroll.firstElementChild!).paddingTop).equals(
          `${height + tsBallpark.rem(1)}px`
        )
        expect(getComputedStyle(slot).top).equals('0px')
        expect(document.activeElement).equals(search)
      }
      await click(cancel)
      expect(closed).equals(1)
    })

  for (const reduced of [false, true])
    it(`enters the shared full-height scene from below with a reduced-motion fade (${reduced})`, async function () {
      const saved = Object.getOwnPropertyDescriptor(
        AccessibilityInfo,
        'isReduceMotionEnabled'
      )!
      Object.defineProperty(AccessibilityInfo, 'isReduceMotionEnabled', {
        configurable: true,
        value: async () => reduced
      })
      restoreMotion = () =>
        Object.defineProperty(AccessibilityInfo, 'isReduceMotionEnabled', saved)
      const originalTiming = Object.getOwnPropertyDescriptor(
        Animated,
        'timing'
      )!
      const runs: Array<{
        value: Animated.Value
        duration: number | undefined
        stopped: boolean
      }> = []
      const timing: typeof Animated.timing = (value, options) => {
        const run = {
          value: value as Animated.Value,
          duration: options.duration,
          stopped: false
        }
        runs.push(run)
        return {
          start: () => {},
          stop: () => {
            run.stopped = true
          },
          reset: () => {}
        }
      }
      Object.defineProperty(Animated, 'timing', {
        configurable: true,
        writable: true,
        value: timing
      })
      restoreAnimation = () =>
        Object.defineProperty(Animated, 'timing', originalTiming)
      const node = await render(
        <MentionPicker
          members={[member(userIdOfGumbo(2), 'Aaron Judge')]}
          onSelect={() => {}}
          onClose={() => {}}
        />
      )
      const scene = node.querySelector<HTMLElement>(
        '[data-testid="chat-picker-scene"]'
      )!
      const transition = node.querySelector<HTMLElement>(
        '[data-testid="chat-picker-transition"]'
      )!
      expect(getComputedStyle(scene).position).equals('absolute')
      expect(
        node.querySelector('[data-testid="chat-picker-content"]')
      ).not.equals(null)
      const row = node.querySelector<HTMLElement>(
        `[data-testid="chat-mention-member-${userIdOfGumbo(2)}"]`
      )!
      expect(parseFloat(getComputedStyle(row).minHeight)).at.least(48)
      expect(node.textContent)
        .contains('Mention a member')
        .and.contains('Cancel')
      if (reduced) expect(transition.style.transform).equals('')
      else
        expect(transition.style.transform)
          .contains('translateY(')
          .and.not.equals('translateY(0px)')
      expect(runs.at(-1)!.duration).equals(reduced ? 80 : 200)
      await act(async () => {
        runs.at(-1)!.value.setValue(1)
      })
      expect(getComputedStyle(transition).opacity).equals('1')
      if (!reduced) expect(transition.style.transform).equals('translateY(0px)')
      await render(<div />)
      expect(
        runs.every(run => run.stopped),
        'Scene teardown stops its animations'
      ).equals(true)
    })

  it('shows searchable rows with avatars and role detail; keyboard arrows skip the search clear control', async function () {
    const picked: string[] = []
    await render(
      <MentionPicker
        members={[
          member(userIdOfGumbo(3), 'Aaron Judge', { label: 'Guardian' }),
          member(userIdOfGumbo(2), 'Aaron Judge', { label: 'Coach' })
        ]}
        onSelect={id => picked.push(id)}
        onClose={() => {}}
      />
    )
    const search = labelled('Search members') as HTMLInputElement
    expect(document.activeElement).equals(search)
    expect(host!.querySelectorAll('[data-testid="chat-avatar"]')).length(2)
    expect(host!.textContent).contains('Coach').and.contains('Guardian')
    const cancelKey = button('Cancel')
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement, 'Shift Tab reaches the scene Cancel').equals(
      cancelKey
    )
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement, 'Tab returns to the search field').equals(
      search
    )
    const home = new window.KeyboardEvent('keydown', {
      key: 'Home',
      bubbles: true,
      cancelable: true
    })
    document.dispatchEvent(home)
    expect(
      home.defaultPrevented,
      'Home retains ordinary search editing'
    ).equals(false)
    await type(search, 'Aaron')
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement?.getAttribute('data-testid')).equals(
      `chat-mention-member-${userIdOfGumbo(2)}`
    )
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement?.getAttribute('data-testid')).equals(
      `chat-mention-member-${userIdOfGumbo(3)}`
    )
    await choose(userIdOfGumbo(3))
    expect(picked).deep.equals([userIdOfGumbo(3)])
    await type(search, 'not a member')
    expect(host!.textContent).contains('No members found.')
    const cancel = [
      ...host!.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => node.textContent === 'Cancel')!
    const red = document.createElement('span')
    red.style.color = tsBallpark.dangerColor
    expect(getComputedStyle(cancel.firstElementChild!).color).equals(
      red.style.color
    )
  })

  it('returns the exact stable ID and caret to the composer without changing bare @ on Cancel', async function () {
    const state = fixture()
    await render(screen(state.engine))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, '@')
    expect(labelled('Search members')).not.equals(null)
    await click(button('Cancel'))
    expect(input.value).equals('@')
    expect(document.activeElement).equals(input)
    await type(input, '')
    await type(input, '@')
    await choose(userIdOfGumbo(3))
    expect(input.value).equals('@Aaron Judge ')
    expect(document.activeElement).equals(input)
    expect(input.selectionStart).equals(13)
    await click(button('Send'))
    expect(state.calls).deep.equals([
      ['text', 'cnv_1', '@Aaron Judge', { mentions: [userIdOfGumbo(3)] }]
    ])
  })

  it('preserves selected text after a rename, removes linked status after label edits or membership removal, and never infers IDs from pasted labels', async function () {
    const state = fixture()
    await render(screen(state.engine))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, '@Aaron Judge')
    await click(button('Send'))
    expect(state.calls.at(-1)).deep.equals([
      'text',
      'cnv_1',
      '@Aaron Judge',
      {}
    ])
    await type(input, '@')
    await choose(userIdOfGumbo(2))
    await act(async () => {
      state.update({
        ...state.shown,
        members: [
          member(userIdOfGumbo(1), 'Trea Turner'),
          member(userIdOfGumbo(2), 'Renamed Member')
        ]
      })
      await wait()
    })
    expect(input.value).equals('@Aaron Judge ')
    await click(button('Send'))
    expect(state.calls.at(-1)).deep.equals([
      'text',
      'cnv_1',
      '@Aaron Judge',
      { mentions: [userIdOfGumbo(2)] }
    ])
    await type(input, '@')
    await choose(userIdOfGumbo(2))
    await act(async () => {
      state.update({
        ...state.shown,
        members: [member(userIdOfGumbo(1), 'Trea Turner')]
      })
      await wait()
    })
    await click(button('Send'))
    expect(state.calls.at(-1)).deep.equals([
      'text',
      'cnv_1',
      '@Renamed Member',
      {}
    ])
  })

  it('disables selection/send when composer permissions change and rejects a departed row before insertion', async function () {
    const state = fixture()
    await render(screen(state.engine))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, '@')
    await act(async () => {
      state.update({ ...state.shown, composer: 'locked' })
      await wait()
    })
    expect(host!.querySelector('[aria-label="Search members"]')).equals(null)
    expect(input.value).equals('@')
    expect(input.readOnly).equals(true)
    await click(button('Send'))
    expect(state.calls).deep.equals([])
  })

  it('leaves text and token ownership unchanged when a selection exceeds the existing body limit', async function () {
    const state = fixture()
    const draft = { ...emptyChatDraft(), text: 'x'.repeat(MAX_BODY - 2) + ' ' }
    await render(screen(state.engine, { draft }))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, draft.text + '@')
    await choose(userIdOfGumbo(2))
    expect(host!.textContent).contains(
      'This mention would make the message too long.'
    )
    expect(input.value).equals(draft.text + '@')
    await click(button('Cancel'))
    expect(input.value).equals(draft.text + '@')
  })
})

describe('mention send/edit and draft compatibility', function () {
  it('keeps the chooser open when the field repeats its unchanged text after a send', async () => {
    const state = fixture()
    await render(screen(state.engine))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, 'A sent synthetic note')
    await click(button('Send'))
    expect(input.value).equals('')
    await type(input, '@')
    const scene = (): Element | null =>
      host!.querySelector('[data-testid="chat-picker-scene"]')
    expect(scene()).not.equals(null)
    // iOS can deliver the same text again once a send has cleared the draft
    // (seen on an iPhone 13 Pro); that is no edit, and must not close what the
    // at-sign opened. A DOM input event with an unchanged value never reaches
    // React, so call the field's own change handler as the native event does.
    const key = Object.keys(input).find(name =>
      name.startsWith('__reactProps')
    )!
    const props = (input as unknown as Record<string, Record<string, unknown>>)[
      key
    ]
    await act(async () => {
      ;(props.onChange as (event: unknown) => void)({
        target: input,
        nativeEvent: {},
        persist: () => {}
      })
      await wait()
    })
    expect(scene()).not.equals(null)
    expect(input.value).equals('@')
  })
  it('passes existing encrypted IDs for file replies and edits while leaving the payload shape unchanged', async function () {
    for (const editing of [false, true]) {
      const state = fixture()
      const original = message({
        id: 'msg_original',
        mine: true,
        body: '@Aaron Judge',
        mentions: [userIdOfGumbo(2)]
      })
      state.update({ ...state.shown, messages: [original] })
      const draft = {
        ...emptyChatDraft(),
        text: '@Aaron Judge ',
        mentionTokens: [token],
        ...(editing
          ? { editing: original }
          : {
              replyTo: original,
              picked: [
                {
                  bytes: new Uint8Array([1]),
                  fileName: 'notes.pdf',
                  contentType: 'application/pdf'
                }
              ]
            })
      }
      await render(
        <React.Fragment key={String(editing)}>
          {screen(state.engine, { draft })}
        </React.Fragment>
      )
      await click(button('Send'))
      if (editing)
        expect(state.calls[0]).deep.equals([
          'edit',
          'cnv_1',
          'msg_original',
          '@Aaron Judge',
          [userIdOfGumbo(2)]
        ])
      else
        expect(state.calls[0]).deep.equals([
          'attach',
          'cnv_1',
          draft.picked,
          '@Aaron Judge',
          { quoteId: 'msg_original', mentions: [userIdOfGumbo(2)] }
        ])
    }
  })

  it('retains failed submissions and newer mention state written while an earlier send is in flight', async function () {
    const state = fixture()
    state.setFail(true)
    await render(screen(state.engine))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, '@')
    await choose(userIdOfGumbo(2))
    await click(button('Send'))
    expect(host!.textContent).contains('That did not send. Try again.')
    expect(input.value).equals('@Aaron Judge ')
    state.setFail(false)
    let complete!: (value: undefined) => void
    state.setSend(
      new Promise<undefined>(resolve => {
        complete = resolve
      })
    )
    await click(button('Send'))
    await type(input, '')
    await type(input, '@')
    await choose(userIdOfGumbo(3))
    await act(async () => {
      complete(undefined)
      await wait()
    })
    expect(input.value).equals('@Aaron Judge ')
    await click(button('Send'))
    expect(state.calls.at(-1)).deep.equals([
      'text',
      'cnv_1',
      '@Aaron Judge',
      { mentions: [userIdOfGumbo(3)] }
    ])
  })

  it('preserves local ranges across a keyed return without focusing a restored draft', async function () {
    const state = fixture()
    const workspace = newChatWorkspaceState()
    const owner = new ChatDraftOwner(workspace)
    await render(screen(state.engine, { draftOwner: owner }))
    const input = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    await type(input, '@')
    await choose(userIdOfGumbo(2))
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(owner.draft('cnv_1').mentionTokens).deep.equals([token])
    await render(
      screen(state.engine, {
        draftOwner: owner,
        draft: owner.draft('cnv_1'),
        paneHeader: true
      })
    )
    const restored = host!.querySelector<HTMLTextAreaElement>(
      '[data-testid="chat-composer"]'
    )!
    expect(restored.value).equals('@Aaron Judge ')
    expect(document.activeElement).not.equals(restored)
    await click(button('Send'))
    expect(state.calls.at(-1)).deep.equals([
      'text',
      'cnv_1',
      '@Aaron Judge',
      { mentions: [userIdOfGumbo(2)] }
    ])
  })

  it('applies platform caret offsets only to an input/native selection target', function () {
    const input = document.createElement('textarea')
    input.value = '🙂 @Aaron Judge '
    setComposerSelection(input, { start: 15, end: 15 })
    expect(input.selectionStart).equals(15)
    expect(() => {
      setComposerSelection(undefined, { start: 0, end: 0 })
    }).not.throws()
    const ranges: number[][] = []
    setNativeComposerSelection(
      {
        setSelection: (start: number, end: number) => ranges.push([start, end])
      },
      { start: 3, end: 7 }
    )
    setNativeComposerSelection(undefined, { start: 0, end: 0 })
    expect(ranges).deep.equals([[3, 7]])
  })
})

describe('mention search controlled input commit', function () {
  function insert(field: HTMLInputElement, text: string): void {
    const start = field.selectionStart!
    const end = field.selectionEnd!
    const next = field.value.slice(0, start) + text + field.value.slice(end)
    // Use the actual DOM value setter, without replacing it or calling React props.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(field, next)
    field.setSelectionRange(start + text.length, start + text.length)
    field.dispatchEvent(
      new window.InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: text
      })
    )
  }
  function rapidSearch(field: HTMLInputElement): void {
    const original = field
    let expected = ''
    for (const character of 'Bobby') {
      expected += character
      insert(field, character)
      expect(
        field.value,
        'Search retains each ordinary input immediately'
      ).equals(expected)
      expect(labelled('Search members'), 'Same connected Search node').equals(
        original
      )
      expect(field.isConnected).equals(true)
      expect(document.activeElement).equals(original)
      expect(field.selectionStart).equals(expected.length)
      expect(field.selectionEnd).equals(expected.length)
    }
  }
  it('retains unwaited per-key query, caret and exact duplicate filtering through the real host and chooser', async function () {
    const selected: string[] = []
    await render(
      <MentionPicker
        members={[
          member(userIdOfGumbo(2), 'Bobby Witt Jr.', { label: 'Coach' }),
          member(userIdOfGumbo(3), 'Bobby Witt Jr.', { label: 'Guardian' }),
          member(userIdOfGumbo(4), 'Aaron Judge', { label: 'Player' })
        ]}
        onSelect={id => selected.push(id)}
        onClose={() => {}}
      />
    )
    const search = labelled('Search members') as HTMLInputElement
    // Intentionally outside act and without waits/flushSync between native DOM
    // events: act-flushing each character would wait for passive publication.
    rapidSearch(search)
    await act(async () => {
      await wait()
    })
    expect(search.value).equals('Bobby')
    expect(offered()).deep.equals([userIdOfGumbo(2), userIdOfGumbo(3)])
    search.setSelectionRange(2, 2)
    insert(search, 'x')
    expect(search.value).equals('Boxbby')
    expect(search.selectionStart).equals(3)
    expect(search.selectionEnd).equals(3)
    await act(async () => {
      await wait()
    })
    expect(offered()).deep.equals([])
    expect(host!.textContent).contains('No members found.')
    search.setSelectionRange(2, 3)
    insert(search, '')
    expect(search.value).equals('Bobby')
    expect(search.selectionStart).equals(2)
    expect(document.activeElement).equals(search)
    await act(async () => {
      await wait()
    })
    await choose(userIdOfGumbo(3))
    expect(selected).deep.equals([userIdOfGumbo(3)])
  })
  it('keeps the same unwaited controlled editing contract without the overlay bridge', async function () {
    function DirectField(): React.ReactElement {
      const [value, setValue] = useState('')
      return (
        <TextField
          label="Search members"
          value={value}
          onChangeText={setValue}
          autoFocus
        />
      )
    }
    await render(<DirectField />)
    const search = labelled('Search members') as HTMLInputElement
    rapidSearch(search)
    await act(async () => {
      await wait()
    })
    expect(search.value).equals('Bobby')
    expect(document.activeElement).equals(search)
  })
})

describe('a slug in the mention picker', function () {
  const LOOKING = 'Looking for that member…'
  const NOBODY = 'No members found.'
  const FAILED = 'The search did not work. Change the text to try again.'
  const SLUG = 'aarj-7k2q9xwd'
  const judge = userIdOfGumbo(2)
  const turner = userIdOfGumbo(3)

  interface Lookup {
    slug: string
    answer: (userId?: string) => Promise<void>
    fail: () => Promise<void>
  }
  /** The picker over an engine that answers each lookup when it is told to. */
  async function picker(error?: string): Promise<{
    lookups: Lookup[]
    picked: string[]
    field: HTMLInputElement
    show: (error?: string) => Promise<void>
  }> {
    const lookups: Lookup[] = []
    const picked: string[] = []
    const engine: Pick<ChatScreenEngine, 'personBySlug'> = {
      personBySlug: async slug =>
        await new Promise((resolve, reject) => {
          const settle = async (run: () => void): Promise<void> => {
            await act(async () => {
              run()
              await wait()
            })
          }
          lookups.push({
            slug,
            answer: async userId => {
              await settle(() => {
                resolve(
                  userId == null ? undefined : { userId, shortName: 'Anybody' }
                )
              })
            },
            fail: async () => {
              await settle(() => {
                reject(new Error('Unavailable'))
              })
            }
          })
        })
    }
    const members = [
      member(judge, 'Aaron Judge', { label: 'Coach' }),
      member(turner, 'Trea Turner', { label: 'Player' })
    ]
    const show = async (error?: string): Promise<void> => {
      await render(
        <MentionPicker
          engine={engine}
          members={members}
          error={error}
          onSelect={id => picked.push(id)}
          onClose={() => {}}
        />
      )
    }
    await show(error)
    return {
      lookups,
      picked,
      field: labelled('Search members') as HTMLInputElement,
      show
    }
  }
  const enter = async (field: HTMLElement): Promise<void> => {
    await act(async () => {
      field.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
      await wait()
    })
  }
  /** Long enough for whatever was leaving to be gone. */
  const gone = async (): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1000))
    })
  }

  it('looks the member up, picks nobody meanwhile, and then offers them alone with no line', async function () {
    const { lookups, picked, field } = await picker()
    await type(field, 'aar')
    expect(lookups, 'a name is not looked up').length(0)
    expect(offered()).deep.equals([judge])
    await type(field, ` ${SLUG.toUpperCase()} `)
    expect(lookups.map(lookup => lookup.slug)).deep.equals([SLUG])
    expect(says(LOOKING)).equals(true)
    expect(says(NOBODY)).equals(false)
    await act(async () => {
      field.focus()
      await wait()
    })
    await enter(field)
    await gone()
    expect(picked).deep.equals([])
    expect(document.activeElement, 'Enter picks once it is here').equals(field)
    await lookups[0].answer(turner)
    expect(offered()).deep.equals([turner])
    expect(says(LOOKING)).equals(false)
    await gone()
    expect(host!.textContent).not.includes(LOOKING)
    await enter(field)
    expect(picked).deep.equals([turner])
  })

  it('offers nobody for somebody who is not a member, and for nobody', async function () {
    const { lookups, picked, field } = await picker()
    for (const [at, who] of [userIdOfGumbo(9), undefined].entries()) {
      await type(field, `aarj-7k2q9xw${at + 2}`)
      expect(says(LOOKING)).equals(true)
      await lookups[at].answer(who)
      expect(says(NOBODY)).equals(true)
      expect(says(LOOKING)).equals(false)
      expect(offered()).deep.equals([])
      await enter(field)
    }
    expect(picked).deep.equals([])
  })

  it('says a lookup failed, still finds a member by name, and asks again when the slug is typed again', async function () {
    const { lookups, field } = await picker()
    await type(field, SLUG)
    await lookups[0].fail()
    expect(says(FAILED)).equals(true)
    expect(says(NOBODY)).equals(false)
    await type(field, 'trea')
    expect(says(FAILED)).equals(false)
    expect(offered()).deep.equals([turner])
    await type(field, SLUG)
    expect(lookups).length(2)
    expect(says(LOOKING)).equals(true)
    await lookups[1].answer(judge)
    expect(offered()).deep.equals([judge])
  })

  it('takes no answer to a slug typed over', async function () {
    const { lookups, field } = await picker()
    await type(field, SLUG)
    await type(field, 'tret-7k2q9xwd')
    await lookups[0].answer(judge)
    expect(says(LOOKING)).equals(true)
    expect(offered()).deep.equals([])
    await lookups[1].answer(turner)
    expect(offered()).deep.equals([turner])
  })

  it('opens and closes the error of a refused insertion', async function () {
    const TOO_LONG = 'This mention would make the message too long.'
    const { show } = await picker()
    await show(TOO_LONG)
    expect(says(TOO_LONG)).equals(true)
    await show()
    expect(says(TOO_LONG)).equals(false)
    await gone()
    expect(host!.textContent).not.includes(TOO_LONG)
  })

  it('moves the arrow keys past a row that is leaving', async function () {
    const { field } = await picker()
    await type(field, 'trea')
    expect(
      host!.querySelector(`[data-testid="chat-mention-member-${judge}"]`),
      'still drawn'
    ).not.equals(null)
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement?.getAttribute('data-testid')).equals(
      `chat-mention-member-${turner}`
    )
  })

  it('is looked up through the engine of the conversation', async function () {
    const state = fixture()
    const asked: string[] = []
    state.engine.personBySlug = async slug => {
      asked.push(slug)
      return { userId: userIdOfGumbo(3), shortName: 'Aaron J' }
    }
    await render(screen(state.engine))
    await type(
      host!.querySelector<HTMLTextAreaElement>(
        '[data-testid="chat-composer"]'
      )!,
      '@'
    )
    await type(labelled('Search members') as HTMLInputElement, SLUG)
    expect(asked).deep.equals([SLUG])
    expect(offered()).deep.equals([userIdOfGumbo(3)])
  })
})
