import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { userIdOfGumbo } from '../../common/userId'
import { fakeWindowSize } from '../../test/windowSize'
import { HeaderSlotProvider } from '../components/headerSlot'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { ChatOverlayHost } from './ChatOverlayHost'
import { message, view } from './chatViews.test.helpers'
import { ChatDraftOwner, newChatWorkspaceState } from './chatWorkspaceModel'
import {
  canAttachFiles,
  Composer,
  type ComposerPicker,
  type ComposerProps
} from './Composer'
import { useComposerLift } from './ComposerLift'
import type {
  BandView,
  ComposerLift,
  ComposerLiftOptions
} from './composerLiftModel'
import {
  ConversationScreen,
  type ConversationScreenProps
} from './ConversationScreen'
import type { ConversationView } from './engine/engine'
import type { ChatEngineListener } from './engine/store'
import type { ChatScreenEngine } from './screenEngine'

let root: Root | undefined
let host: HTMLElement
let undo: Array<() => void> = []
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  // The coverage bundle runs this after other files' tests too: no host then.
  if (root != null) host.remove()
  root = undefined
  for (const run of undo.reverse()) run()
  undo = []
})

const settle = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 30))
}
async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    undo.push(fakeWindowSize({ width: 390, height: 844 }))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <HeaderSlotProvider headerHeight={48} onHandoff={() => {}}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <ChatOverlayHost>{element}</ChatOverlayHost>
          </GestureHandlerRootView>
        </HeaderSlotProvider>
      </ThemeProvider>
    )
    await settle()
  })
}
const find = (id: string): HTMLElement | null =>
  host.querySelector<HTMLElement>(`[data-testid="${id}"]`)

async function layout(node: HTMLElement, height: number): Promise<void> {
  await act(async () => {
    ;(
      node as HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    ).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height } }
    })
    await settle()
  })
}

const files = {
  PICK_SOURCES: ['files' as const],
  pickFiles: async () => [],
  bytesUri: async () => 'data:image/jpeg;base64,AA==',
  releaseUri: async () => {},
  saveFile: async () => {}
}

function conversation(over: Partial<ConversationView> = {}): {
  screen: (
    props?: Partial<ConversationScreenProps>
  ) => React.ReactElement<ConversationScreenProps>
  update: (over: Partial<ConversationView>) => Promise<void>
} {
  const messages = [message({ id: 'msg_lift', seq: 1 })]
  let shown = view({ messages, ...over })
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
    openAttachment: async () => new Uint8Array([1]),
    approvals: () => [],
    approve: async () => {},
    fillGrants: async () => 0,
    safetyNumber: async () => undefined
  }
  return {
    screen: props => (
      <ConversationScreen
        engine={engine}
        userId={userIdOfGumbo(1)}
        conversationId="cnv_1"
        onMembers={() => {}}
        files={files}
        {...props}
      />
    ),
    update: async next => {
      shown = view({ messages, ...next })
      await act(async () => {
        for (const listener of listeners)
          listener({ type: 'conversation', conversationId: 'cnv_1' })
        await settle()
      })
    }
  }
}

/** The browser's visual viewport, whose keyboard the test raises. */
function browserKeyboard(): (height: number) => Promise<void> {
  const saved = Object.getOwnPropertyDescriptor(window, 'visualViewport')
  const viewport = Object.assign(new window.EventTarget(), {
    offsetTop: 0,
    width: 390,
    height: 844,
    scale: 1
  })
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: viewport
  })
  undo.push(() => {
    if (saved == null) Reflect.deleteProperty(window, 'visualViewport')
    else Object.defineProperty(window, 'visualViewport', saved)
  })
  return async height => {
    await act(async () => {
      find('chat-composer')!.focus()
      viewport.height = 844 - height
      viewport.dispatchEvent(new window.Event('resize'))
      await settle()
    })
  }
}

describe('the composer’s lift on the web', function () {
  it('stands the band, Go to latest and the notice where the viewport puts them', async function () {
    const raise = browserKeyboard()
    const workspace = newChatWorkspaceState()
    // A send that failed earlier: its notice shows as the screen opens.
    const owner = new ChatDraftOwner(workspace)
    owner.failure = () => 'Not sent'
    await render(conversation().screen({ draftOwner: owner }))
    const frame = find('chat-viewport')!
    frame.getBoundingClientRect = () => new window.DOMRect(0, 0, 390, 844)
    const band = find('chat-composer-band')!
    await layout(band, 60)
    const places = (): Array<[string, string, string]> =>
      [
        band,
        find('chat-attention-controls')!,
        find('chat-history-notice-glass')!.parentElement!
      ].map(({ style }) => [style.bottom, style.left, style.right])
    // The composer's place, then the band and a gap above it; the notice
    // stands half a gap lower, and Go to latest clears its height.
    const expected = (composer: number, notice: number): unknown => [
      [`${composer}px`, '16px', '16px'],
      [`${composer + 76 + notice}px`, '', '16px'],
      [`${composer + 68}px`, '16px', '16px']
    ]
    expect(places()).deep.equals(expected(99, 0))
    await layout(find('chat-history-notice-glass')!, 40)
    expect(places()).deep.equals(expected(99, 40))
    await raise(300)
    expect(places()).deep.equals(expected(308, 40))
    await raise(0)
    expect(places()).deep.equals(expected(99, 40))
  })

  it('keeps the attachment menu in the composer’s row, beside its toggle', async function () {
    await render(conversation().screen())
    expect(find('chat-attachment-panel')).equals(null)
    await act(async () => {
      find('chat-attachment-toggle')!.click()
      await settle()
    })
    const panel = find('chat-attachment-panel')!
    expect(panel.parentElement).equals(
      find('chat-attachment-toggle')!.parentElement
    )
    expect(panel.style.transform, 'opened whole').equals('scale(1)')
    expect(getComputedStyle(panel).position).equals('absolute')
    // Its keyboard handling holds the menu: Escape closes it.
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
      await settle()
    })
    expect(find('chat-attachment-panel')).equals(null)
  })

  for (const [composer, line] of [
    ['readOnly', lstrings.chat_read_only],
    ['closed', lstrings.chat_closed_notice]
  ] as const)
    it(`draws a ${composer} conversation’s line once the drawer has gone`, async function () {
      let leaving = false
      const useLeavingLift = (options: ComposerLiftOptions): ComposerLift => ({
        ...useComposerLift(options),
        drawerLeaving: leaving
      })
      const { screen, update } = conversation()
      const element = (): React.ReactElement =>
        screen({ composerLift: useLeavingLift })
      await render(element())
      leaving = true
      await update({ composer })
      const field = find('chat-composer') as HTMLTextAreaElement
      expect(field.readOnly || field.disabled, 'takes no input').equals(true)
      expect(host.textContent).not.contains(line)
      leaving = false
      await render(element())
      expect(find('chat-composer')).equals(null)
      expect(host.textContent).contains(line)
    })

  it('draws the line at once with the web’s own lift', async function () {
    const { screen, update } = conversation()
    await render(screen())
    await update({ composer: 'readOnly' })
    expect(find('chat-composer')).equals(null)
    expect(host.textContent).contains(lstrings.chat_read_only)
  })
})

describe('a phone’s drawer in the conversation', function () {
  const as = (os: 'android' | 'ios'): void => {
    const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os })
    undo.push(() => {
      Object.defineProperty(Platform, 'OS', saved)
    })
  }
  const toggle = async (): Promise<void> => {
    await act(async () => {
      find('chat-attachment-toggle')!.click()
      await settle()
    })
  }
  const type = async (text: string): Promise<void> => {
    const field = find('chat-composer') as HTMLTextAreaElement
    const value = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    )!
    await act(async () => {
      value.set!.call(field, text)
      field.dispatchEvent(new window.Event('input', { bubbles: true }))
      await settle()
    })
  }

  for (const [os, stays] of [
    ['android', false],
    ['ios', true]
  ] as const)
    it(`${stays ? 'stays' : 'goes, and stays away,'} when a search takes the keyboard: ${os}`, async function () {
      as(os)
      await render(conversation().screen())
      await toggle()
      const drawn = (): boolean => find('chat-attachment-panel') != null
      const searching = (): boolean =>
        host.ownerDocument.querySelector('[data-testid="chat-picker-scene"]') !=
        null
      expect(drawn()).equals(true)
      await type('@')
      expect(searching()).equals(true)
      expect(drawn(), 'as the search opens').equals(stays)
      await type('')
      expect(searching()).equals(false)
      expect(drawn(), 'on return').equals(stays)
    })

  it('has Reply measure the band and wait for the lift before it asks for the keyboard', async function () {
    as('ios')
    const bandRef = React.createRef<BandView>()
    let ready: (() => void) | undefined
    const useWaitingLift = (options: ComposerLiftOptions): ComposerLift => ({
      ...useComposerLift(options),
      bandRef,
      beforeKeyboard: ask => {
        ready = ask
      }
    })
    await render(conversation().screen({ composerLift: useWaitingLift }))
    expect(bandRef.current).equals(find('chat-composer-band'))
    const press = async (label: string): Promise<void> => {
      await act(async () => {
        host.ownerDocument
          .querySelector<HTMLElement>(`[aria-label="${label}"]`)!
          .click()
        await settle()
      })
    }
    await press('More message actions')
    await press('Reply')
    expect(host.textContent).contains('Replying to')
    expect(document.activeElement).not.equals(find('chat-composer'))
    await act(async () => {
      ready!()
    })
    expect(document.activeElement).equals(find('chat-composer'))
  })

  it('does not render the screen again for the band’s share of a drawer', async function () {
    as('android')
    const sizes: object[] = []
    const useSeenLift = (options: ComposerLiftOptions): ComposerLift => {
      sizes.push(options.size)
      return { ...useComposerLift(options), drawerHeight: 260 }
    }
    await render(conversation().screen({ composerLift: useSeenLift }))
    const band = find('chat-composer-band')!
    await layout(band, 60)
    const closed = sizes.at(-1)
    expect(closed).deep.equals({ height: 60, drawer: 0 })
    await toggle()
    const renders = sizes.length
    await layout(band, 60 + 264)
    expect(sizes.length, 'the drawer came').equals(renders)
    expect(sizes.at(-1)).equals(closed)
    // The composer itself grew.
    await layout(band, 80 + 264)
    expect(sizes.at(-1)).deep.equals({ height: 344, drawer: 264 })
    await toggle()
    const left = sizes.length
    await layout(band, 80)
    expect(sizes.length, 'the drawer went').equals(left)
    // With no drawer either time, its height is taken as it is.
    await layout(band, 90)
    await layout(band, 90.25)
    expect(sizes.at(-1)).deep.equals({ height: 90.25, drawer: 0 })
  })
})

describe('the composer’s drawer', function () {
  const props = (over: Partial<ComposerProps> = {}): ComposerProps => ({
    text: '',
    onText: () => {},
    enabled: true,
    sending: false,
    context: undefined,
    onCancelContext: () => {},
    attachments: [],
    onRemoveAttachment: () => {},
    sources: ['files'],
    onAttach: () => {},
    onSend: () => {},
    picker: undefined,
    onPickerChange: () => {},
    ...over
  })
  const asPhone = (os: 'android' | 'ios' = 'android'): void => {
    const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os })
    undo.push(() => {
      Object.defineProperty(Platform, 'OS', saved)
    })
  }

  it('takes files unless the conversation is off or busy', function () {
    const ready = {
      enabled: true,
      sending: false,
      preparing: false,
      editing: false
    }
    host = document.createElement('div')
    expect(canAttachFiles(ready)).equals(true)
    for (const reason of [
      { enabled: false },
      { sending: true },
      { preparing: true },
      { editing: true }
    ])
      expect(canAttachFiles({ ...ready, ...reason })).equals(false)
  })

  it('stays drawn on its way out, and takes nothing', async function () {
    asPhone()
    const open = props({ picker: 'attachments' })
    await render(<Composer {...open} />)
    const label = find('chat-attachment-panel')!.textContent
    expect(label).not.equals('')
    const leaving = { ...open, enabled: false, drawerLeaving: true }
    await render(<Composer {...leaving} />)
    expect(find('chat-attachment-panel')).equals(null)
    const drawn = [...host.querySelectorAll<HTMLElement>('div')].find(
      node => node.style.height === '260px'
    )!
    expect(drawn.textContent).equals(label)
    expect(getComputedStyle(drawn).pointerEvents).equals('none')
    await render(<Composer {...leaving} drawerLeaving={false} />)
    expect(host.textContent).not.contains(label)
  })

  it('expects the keyboard before a focus request closes the picker', async function () {
    asPhone()
    const calls: string[] = []
    let focus: (() => void) | undefined
    const input = props({
      expectKeyboard: () => {
        calls.push('expect')
      },
      returnToKeyboard: () => {
        calls.push('return')
      },
      registerFocus: next => {
        focus = next
        return () => {}
      }
    })
    function Field(): React.ReactElement {
      const [picker, setPicker] = useState<ComposerPicker>('attachments')
      return (
        <Composer
          {...input}
          picker={picker}
          onPickerChange={next => {
            // The composer's own cleanup asks again as the menu unmounts.
            if (calls.includes('close')) return
            calls.push('close')
            // A phone's focus event comes after this commit; the browser's
            // would come before it.
            flushSync(() => {
              setPicker(next)
            })
          }}
        />
      )
    }
    await render(<Field />)
    await act(async () => {
      focus!()
      await settle()
    })
    expect(calls).deep.equals(['expect', 'close'])
    expect(document.activeElement).equals(find('chat-composer'))
  })

  for (const [os, waits] of [
    ['ios', true],
    ['android', true],
    ['web', false]
  ] as const)
    it(`takes the focus ${waits ? 'after' : 'before'} the edit bar that comes with it is drawn: ${os}`, async function () {
      if (os !== 'web') asPhone(os)
      let edit: (() => void) | undefined
      let focus: (() => void) | undefined
      const input = props({
        registerFocus: next => {
          focus = next
          return () => {}
        }
      })
      function Field(): React.ReactElement {
        const [editing, setEditing] = useState(false)
        edit = () => {
          setEditing(true)
          focus!()
        }
        return (
          <Composer
            {...input}
            context={editing ? { kind: 'edit' } : undefined}
          />
        )
      }
      await render(<Field />)
      const drawn: boolean[] = []
      find('chat-composer')!.addEventListener('focus', () => {
        drawn.push(host.textContent?.includes(lstrings.chat_editing) === true)
      })
      await act(async () => {
        edit!()
        await settle()
      })
      expect(drawn).deep.equals([waits])
    })

  for (const [why, then] of [
    ['', {}],
    [', but not where it may not write by then', { enabled: false }],
    [', but not once the drawer was opened since', { picker: 'attachments' }]
  ] as const)
    it(`takes the focus once the screen has room for the keyboard${why}`, async function () {
      asPhone('ios')
      let focus: (() => void) | undefined
      let ready: (() => void) | undefined
      const input = props({
        registerFocus: next => {
          focus = next
          return () => {}
        },
        beforeKeyboard: ask => {
          ready = ask
        }
      })
      await render(<Composer {...input} />)
      let focused = 0
      find('chat-composer')!.addEventListener('focus', () => {
        focused += 1
      })
      await act(async () => {
        focus!()
      })
      expect(focused, 'before there is room').equals(0)
      await render(<Composer {...input} {...then} />)
      await act(async () => {
        ready!()
      })
      expect(focused).equals(why === '' ? 1 : 0)
    })
})
