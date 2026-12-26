import Module from 'node:module'

import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type * as NativeHistory from './ChatHistoryList.native'
import type {
  ChatHistoryHandle,
  ChatHistoryKeyboard,
  ChatHistoryListProps
} from './chatHistoryListTypes'

/**
 * The phone's history list over stand-ins for Legend List's keyboard
 * integration, react-native-keyboard-controller, Reanimated and React Native:
 * what it asks of them is the contract a device build relies on.
 */
describe('native virtualized chat history', function () {
  let history: typeof NativeHistory
  const saved = new Map<string, NodeJS.Module | undefined>()
  const platform = { OS: 'android' }
  const shown = new Set<() => void>()
  const enabled: boolean[] = []
  const providers: Array<{ enabled: boolean }> = []
  let listProps: Record<string, unknown> = {}
  const calls: string[] = []
  const motion = { reduced: false }
  const eased: Array<{ from: number; to: number; duration: number }> = []
  const endInset = (): number =>
    (listProps.contentInsetEndAdjustment as { value: number }).value
  const layoutOf = (
    height: number
  ): Parameters<ChatHistoryKeyboard['onComposerLayout']>[0] => {
    const event = Object.create(null)
    event.nativeEvent = { layout: { height } }
    return event
  }
  let heldList: unknown
  let frameCallback: { isActive: boolean; frame: () => void } | undefined
  const listeners: Array<() => void> = []
  const endListeners = new Set<(atEnd: boolean) => void>()
  let atEnd = false
  /** When set, Legend holds the next scrollToOffset until the test settles it. */
  let heldOffset:
    { resolve: () => void; reject: (error: Error) => void } | undefined
  let holdOffsets = false
  const nativeScroll = {
    scrollTo: (options: { y: number; animated?: boolean }) => {
      calls.push(`scrollTo ${options.y} ${String(options.animated)}`)
    },
    getInnerViewRef: () => 'inner view'
  }
  const legend = {
    getNativeScrollRef: () => nativeScroll,
    getScrollableNode: () => 'scrollable',
    scrollToEnd: async (options?: { animated?: boolean }) => {
      calls.push(`scrollToEnd ${String(options?.animated)}`)
    },
    scrollToOffset: async (options: { offset: number; animated?: boolean }) => {
      calls.push(`scrollToOffset ${options.offset} ${String(options.animated)}`)
      if (holdOffsets)
        await new Promise<void>((resolve, reject) => {
          heldOffset = { resolve, reject }
        })
    },
    getState: () => ({
      positionByKey: () => 12,
      isAtEnd: atEnd,
      listen: (name: string, callback: (value?: boolean) => void) => {
        if (name === 'isAtEnd') {
          endListeners.add(callback)
          return () => {
            endListeners.delete(callback)
          }
        }
        listeners.push(callback)
        return () => {
          listeners.splice(listeners.indexOf(callback), 1)
        }
      }
    })
  }
  const stand = (name: string, exports: object): void => {
    const path = require.resolve(name)
    saved.set(path, require.cache[path])
    const module = new Module(path)
    module.filename = path
    module.loaded = true
    module.exports = exports
    require.cache[path] = module
  }

  before(async function () {
    stand('react-native', { Platform: platform })
    stand('react-native-reanimated', {
      useSharedValue: (initial: unknown) =>
        React.useRef({ value: initial }).current,
      useDerivedValue: (derive: () => unknown) => ({
        get value() {
          return derive()
        }
      }),
      useAnimatedRef: () =>
        React.useRef((view: unknown) => {
          heldList = view
        }).current,
      useFrameCallback: (frame: () => void, active: boolean) => {
        const callback = React.useRef({
          isActive: active,
          frame,
          setActive(on: boolean) {
            this.isActive = on
          }
        }).current
        frameCallback = callback
        return callback
      },
      scrollTo: (_ref: unknown, _x: number, y: number, animated: boolean) => {
        calls.push(`held ${y} ${String(animated)}`)
      },
      // What is given back is drawn step by step: seen here as it begins.
      withTiming: (to: number, { duration }: { duration: number }) => {
        eased.push({ from: endInset(), to, duration })
        return to
      }
    })
    stand('react-native-worklets', {
      scheduleOnUI: (work: () => void) => {
        work()
      }
    })
    stand('../components/useMotionPreference', {
      useMotionPreference: () => motion.reduced
    })
    stand('./chatMotion', { eased: (duration: number) => ({ duration }) })
    stand('react-native-keyboard-controller', {
      KeyboardProvider: (props: {
        enabled: boolean
        children: React.ReactNode
      }): React.ReactElement => {
        providers.push({ enabled: props.enabled })
        return React.createElement(React.Fragment, null, props.children)
      },
      useKeyboardController: () => ({
        setEnabled: (value: boolean) => enabled.push(value)
      }),
      // No keyboard up: a conversation that leaves lets go at once.
      KeyboardController: { isVisible: () => false },
      KeyboardEvents: {
        addListener: (name: string, callback: () => void) => {
          if (name === 'keyboardDidShow') shown.add(callback)
          return { remove: () => shown.delete(callback) }
        }
      }
    })
    stand('@legendapp/list/keyboard', {
      KeyboardAwareLegendList: React.forwardRef(
        (props: Record<string, unknown>, ref: React.Ref<unknown>) => {
          listProps = props
          React.useImperativeHandle(ref, () => legend)
          return null
        }
      ),
      useKeyboardChatComposerInset: () => ({
        contentInsetEndAdjustment: { value: 56 },
        onComposerLayout: () => {
          calls.push('composer layout')
        }
      }),
      useKeyboardScrollToEnd: (options: {
        listRef: {
          current: { scrollToEnd: (o: object) => Promise<void> } | null
        }
      }) => ({
        freeze: { value: false },
        scrollMessageToEnd: async ({ animated }: { animated: boolean }) => {
          calls.push('freeze')
          await options.listRef.current?.scrollToEnd({ animated })
        }
      })
    })
    history = await import('./ChatHistoryList.native')
  })

  after(function () {
    for (const [path, module] of saved) {
      if (module != null) require.cache[path] = module
      else Reflect.deleteProperty(require.cache, path)
    }
  })

  let root: Root | undefined
  let host: HTMLElement | undefined
  afterEach(async function () {
    if (root != null)
      await act(async () => {
        root!.unmount()
      })
    root = undefined
    host?.remove()
    enabled.length = 0
    providers.length = 0
    calls.length = 0
    platform.OS = 'android'
    atEnd = false
    holdOffsets = false
    heldOffset = undefined
  })

  interface Harness {
    handle: React.RefObject<ChatHistoryHandle | null>
    keyboard: { current: ChatHistoryKeyboard | undefined }
    positions: number[]
  }
  type Over = Partial<ChatHistoryListProps<string>> & {
    active?: boolean
    attachmentHandoff?: boolean
    onKeyboardReturnSettled?: () => void
  }
  function Screen(props: { over: Over; state: Harness }): React.ReactElement {
    const { over, state } = props
    const keyboard = history.useChatHistoryKeyboard({
      closedClearance: 100,
      keyboardOffset: 92,
      attachmentHandoff: over.attachmentHandoff,
      onKeyboardReturnSettled: over.onKeyboardReturnSettled,
      active: over.active ?? true
    })
    state.keyboard.current = keyboard
    return React.createElement(history.ChatHistoryList<string>, {
      listRef: state.handle,
      testID: 'chat-message-history',
      data: ['msg_1', 'msg_2'],
      keyOf: id => id,
      renderItem: id => React.createElement('div', { key: id }, id),
      extraData: undefined,
      header: null,
      footer: null,
      estimatedItemSize: 64,
      estimatedListSize: { width: 390, height: 844 },
      style: undefined,
      contentContainerStyle: undefined,
      keyboardShouldPersistTaps: 'handled',
      onScroll: () => {},
      onScrollBeginDrag: () => {},
      onScrollEndDrag: () => {},
      onMomentumScrollBegin: () => {},
      onMomentumScrollEnd: () => {},
      onLayout: () => {},
      onContentSizeChange: () => {},
      onPositions: () => {
        state.positions.push(1)
      },
      keyboard: keyboard.listProps,
      ...over
    })
  }
  const shared: Harness = {
    handle: React.createRef<ChatHistoryHandle>(),
    keyboard: { current: undefined },
    positions: []
  }
  function harness(over: Over = {}): {
    element: React.ReactElement
    state: Harness
  } {
    shared.positions.length = 0
    return {
      element: React.createElement(Screen, { over, state: shared }),
      state: shared
    }
  }
  async function mount(element: React.ReactElement): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(element)
    })
  }

  it('holds the existing keyboard inset while the source panel replaces the keyboard', async function () {
    const { element, state } = harness()
    await mount(element)
    const layout = layoutOf(56)
    state.keyboard.current!.holdKeyboardInset!()
    await mount(harness({ attachmentHandoff: true }).element)
    expect((listProps.freeze as { value: boolean }).value).equals(true)
    state.keyboard.current!.onComposerLayout(layout)
    expect(calls.includes('composer layout')).equals(false)
    expect(
      (listProps.contentInsetEndAdjustment as { value: number }).value
    ).equals(156)
    await mount(harness({ attachmentHandoff: false }).element)
    expect((listProps.freeze as { value: boolean }).value).equals(false)
    state.keyboard.current!.onComposerLayout(layout)
    expect(calls.includes('composer layout')).equals(true)
  })

  it('takes each step of the composer’s band on the UI thread, and a drawer at once', async function () {
    const { element, state } = harness()
    await mount(element)
    const keyboard = state.keyboard.current!
    keyboard.onComposerLayout(layoutOf(60))
    expect(eased, 'the first measure').deep.equals([])
    expect(endInset()).equals(160)
    keyboard.onComposerLayout(layoutOf(118))
    keyboard.onComposerLayout(layoutOf(100))
    expect(eased).deep.equals([
      { from: 160, to: 118, duration: 180 },
      { from: 218, to: 100, duration: 180 }
    ])
    expect(endInset()).equals(200)
    expect(calls.at(-1)).equals('composer layout')
    eased.length = 0
    keyboard.onComposerLayout(layoutOf(400))
    expect(eased).deep.equals([])
    expect(endInset()).equals(500)
    motion.reduced = true
    await mount(harness({}).element)
    keyboard.onComposerLayout(layoutOf(400))
    state.keyboard.current!.onComposerLayout(layoutOf(350))
    expect(eased).deep.equals([])
    motion.reduced = false
  })

  it('keeps a sent draft’s room until it is given up, which scrolls nothing', async function () {
    const frames: Array<() => void> = []
    const { requestAnimationFrame: real } = globalThis
    globalThis.requestAnimationFrame = work => frames.push(work as () => void)
    try {
      const { element, state } = harness()
      await mount(element)
      const keyboard = state.keyboard.current!
      const frozen = (): boolean =>
        (listProps.freeze as { value: boolean }).value
      keyboard.onComposerLayout(layoutOf(400))
      keyboard.onComposerLayout(layoutOf(185))
      eased.length = 0
      keyboard.holdRoom!()
      for (const height of [120, 90, 60]) {
        keyboard.onComposerLayout(layoutOf(height))
        expect(endInset()).equals(285)
      }
      keyboard.giveUpRoom!()
      expect([frozen(), endInset()], 'quiet first').deep.equals([true, 285])
      frames.shift()!()
      expect([frozen(), endInset()]).deep.equals([true, 160])
      while (frames.length > 0) frames.shift()!()
      expect(frozen()).equals(false)
      expect(eased, 'by no motion of its own').deep.equals([])
      keyboard.giveUpRoom!()
      expect(frames, 'once').deep.equals([])
      // A band that grows past it is followed as ever.
      keyboard.holdRoom!()
      keyboard.onComposerLayout(layoutOf(118))
      expect(endInset()).equals(218)
      keyboard.onComposerLayout(layoutOf(60))
      expect(endInset()).equals(160)
    } finally {
      globalThis.requestAnimationFrame = real
    }
  })

  it('holds Android’s list at its end by its own frames until it is let go, and an iPhone’s not', async function () {
    const { element, state } = harness({})
    await mount(element)
    const frozen = (): boolean => (listProps.freeze as { value: boolean }).value
    const keyboard = state.keyboard.current!
    const list = { list: true } as unknown as Parameters<
      NonNullable<ChatHistoryKeyboard['holdAtEnd']>
    >[0]
    calls.length = 0
    keyboard.letGoOfEnd!()
    frameCallback!.frame()
    expect([frozen(), frameCallback!.isActive]).deep.equals([false, false])
    keyboard.holdAtEnd!(list)
    expect(heldList).equals(list)
    // The list scrolls by no step of its inset meanwhile, but takes the inset.
    expect([frozen(), frameCallback!.isActive]).deep.equals([true, true])
    const before = endInset()
    keyboard.onComposerLayout(layoutOf(56))
    keyboard.onComposerLayout(layoutOf(156))
    expect(endInset()).not.equals(before)
    frameCallback!.frame()
    expect(calls.filter(call => call.startsWith('held'))).deep.equals([
      'held 1000000 false'
    ])
    keyboard.letGoOfEnd!()
    frameCallback!.frame()
    expect([frozen(), frameCallback!.isActive]).deep.equals([false, false])
    expect(calls.filter(call => call.startsWith('held'))).has.length(1)
    platform.OS = 'ios'
    try {
      keyboard.holdAtEnd!(list)
      expect(frozen()).equals(false)
    } finally {
      platform.OS = 'android'
    }
  })

  it('releases an Android source-panel handoff after the controller delivers its last animation frame', async function () {
    const end = (): void => {
      calls.push('keyboard returned')
    }
    await mount(
      harness({ attachmentHandoff: true, onKeyboardReturnSettled: end }).element
    )
    expect(shown.size).equals(1)
    await act(async () => {
      for (const notify of shown) notify()
      expect(calls).not.to.include('keyboard returned')
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(calls).to.include('keyboard returned')
    await mount(
      harness({ attachmentHandoff: false, onKeyboardReturnSettled: end })
        .element
    )
    expect(shown.size).equals(0)
  })

  it('pads the end for the floating composer and lifts with the keyboard only at the end', async function () {
    const { element, state } = harness({ initialScroll: 'end' })
    await mount(element)
    const inset = listProps.contentInsetEndAdjustment as { value: number }
    expect(inset.value, 'Composer height plus closed clearance').equals(156)
    expect(listProps.keyboardOffset).equals(92)
    expect(listProps.keyboardLiftBehavior).equals('whenAtEnd')
    expect(listProps.scrollEventThrottle).equals(100)
    expect(listProps.initialScrollAtEnd).equals(true)
    expect(listProps.maintainVisibleContentPosition).deep.equals({
      size: true,
      data: false
    })
    expect(state.keyboard.current!.managesEndInset).equals(true)
    expect(state.keyboard.current!.endPadding(169)).equals(0)
    const layout = layoutOf(56)
    state.keyboard.current!.onComposerLayout(layout)
    expect(calls).deep.equals(['composer layout'])
    const render = listProps.renderItem as (info: {
      item: string
      index: number
    }) => React.ReactElement
    expect(render({ item: 'msg_2', index: 1 }).key).equals('msg_2')
    expect(
      (listProps.keyExtractor as (item: string) => string)('msg_1')
    ).equals('msg_1')
  })

  it('keeps the Android end row above the keyboard and leaves an earlier reader in place', async function () {
    atEnd = true
    await mount(harness().element)
    expect(listProps.keyboardLiftBehavior).equals('always')
    await act(async () => {
      for (const update of endListeners) update(false)
    })
    expect(listProps.keyboardLiftBehavior).equals('whenAtEnd')
    await act(async () => {
      for (const update of endListeners) update(true)
    })
    expect(listProps.keyboardLiftBehavior).equals('always')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(endListeners.size).equals(0)
    platform.OS = 'ios'
    await mount(harness().element)
    expect(listProps.keyboardLiftBehavior).equals('whenAtEnd')
    expect(endListeners.size).equals(0)
  })

  it('leaves a saved reader to measured restoration and lays out newly pinned rows at once', async function () {
    // An index from the first view would name another row once the opened
    // view adds rows above it: the list gets no index to scroll to.
    const first = harness({ alwaysRender: ['msg_1'] })
    await mount(first.element)
    expect(listProps.initialScrollIndex).equals(undefined)
    expect(listProps.initialScrollAtEnd).equals(undefined)
    expect(listProps.alwaysRender).deep.equals({ keys: ['msg_1'] })
    const version = listProps.dataVersion as number
    await mount(harness({ alwaysRender: ['msg_1'] }).element)
    expect(listProps.dataVersion, 'Same pinned rows').equals(version)
    await mount(harness({ alwaysRender: ['msg_1', 'msg_2'] }).element)
    expect(listProps.dataVersion).equals(version + 1)
    expect(listProps.initialScrollIndex).equals(undefined)
    await mount(harness({ alwaysRender: undefined }).element)
    expect(listProps.alwaysRender).equals(undefined)
  })

  it('scrolls, measures and reports through the native scroll view', async function () {
    const { element, state } = harness()
    await mount(element)
    const handle = state.handle.current!
    handle.scrollTo({ y: 320, animated: false })
    handle.scrollToEnd({ animated: true })
    handle.reportRowHeight('msg_1', 80)
    expect(handle.getNativeScrollRef()).equals(nativeScroll)
    expect(handle.getInnerViewRef()).equals('inner view')
    expect(handle.getScrollableNode()).equals('scrollable')
    expect(handle.state()?.positionByKey('msg_1')).equals(12)
    await act(async () => {
      await Promise.resolve()
    })
    expect(calls).deep.equals(['scrollTo 320 false', 'scrollToEnd true'])
    for (const listener of [...listeners]) listener()
    expect(state.positions).length(1)
    calls.length = 0
    state.keyboard.current!.scrollToEnd(handle, true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(calls, 'Send and Latest freeze keyboard reactions').deep.equals([
      'freeze',
      'scrollToEnd true'
    ])
  })

  it('places a jump through Legend List, which drops its saved end target', async function () {
    const { element, state } = harness({ initialScroll: 'end' })
    await mount(element)
    const handle = state.handle.current!
    // Legend keeps an end target from its first scroll and scrolls back to
    // it on data changes until an imperative scroll of its own supersedes it.
    await act(async () => {
      await handle.scrollToJump({ y: 480, animated: true })
      await handle.scrollToJump({ y: 96, animated: false })
    })
    expect(calls).deep.equals([
      'scrollToOffset 480 true',
      'scrollToOffset 96 false'
    ])
    // The list still asks for the end it opened at: Legend moves the scroll
    // view to the top when that prop changes on a mounted list.
    expect(listProps.initialScrollAtEnd).equals(true)
  })

  for (const outcome of ['resolves', 'rejects'] as const)
    it(`settles a jump once Legend List's held scroll ${outcome}`, async function () {
      const { element, state } = harness({ initialScroll: 'end' })
      await mount(element)
      holdOffsets = true
      let settled: 'resolved' | 'rejected' | undefined
      const jumped = state.handle
        .current!.scrollToJump({ y: 480, animated: true })
        .then(
          () => {
            settled = 'resolved'
          },
          () => {
            settled = 'rejected'
          }
        )
      await act(async () => {
        await Promise.resolve()
      })
      expect(calls).deep.equals(['scrollToOffset 480 true'])
      expect(heldOffset, "Legend holds the jump's scroll").not.equals(undefined)
      expect(settled, 'The jump waits for the held scroll').equals(undefined)
      if (outcome === 'resolves') heldOffset!.resolve()
      else heldOffset!.reject(new Error('superseded'))
      await act(async () => {
        await jumped
      })
      expect(settled, 'A failed scroll still settles the jump').equals(
        'resolved'
      )
    })

  it('enables Android keyboard coordination only while a conversation owns it', async function () {
    const { element } = harness({ active: true })
    await mount(element)
    expect(enabled).deep.equals([true])
    await mount(harness({ active: false }).element)
    expect(enabled, 'An overlay scene gives the keyboard back').deep.equals([
      true,
      false
    ])
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    platform.OS = 'ios'
    await mount(harness({ active: true }).element)
    expect(enabled, 'iOS never resizes its window').deep.equals([true, false])
  })

  it('starts the provider disabled on Android and enabled on iOS', async function () {
    await mount(
      React.createElement(history.ChatKeyboardProvider, null, 'History')
    )
    platform.OS = 'ios'
    await mount(
      history.withChatKeyboard(React.createElement('span', null, 'History'))
    )
    expect(providers.map(provider => provider.enabled)).deep.equals([
      false,
      true
    ])
    expect(host!.textContent).equals('History')
  })
})
