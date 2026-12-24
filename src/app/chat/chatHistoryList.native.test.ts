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
import {
  hideKeyboard,
  openPhone,
  type Phone,
  type PhoneState,
  REST,
  showKeyboard,
  type Step
} from './composerLift.test.helpers'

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
  const listeners: Array<() => void> = []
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
      listen: (_name: string, callback: () => void) => {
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
    stand('react-native', {
      Platform: platform,
      findNodeHandle: () => null,
      TurboModuleRegistry: { get: () => null }
    })
    stand('react-native-reanimated', {
      useSharedValue: (initial: unknown) =>
        React.useRef({ value: initial }).current,
      useDerivedValue: (derive: () => unknown) => ({
        get value() {
          return derive()
        }
      }),
      // Read only on Android with a lift, which the phone below has.
      useAnimatedReaction: () => {},
      useAnimatedRef: () => () => null,
      useScrollOffset: () => ({ value: 0 })
    })
    stand('react-native-worklets', { scheduleOnUI: () => {} })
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

  it('keeps the library still while the source panel replaces the keyboard', async function () {
    platform.OS = 'ios'
    const { element, state } = harness()
    await mount(element)
    const frozen = (): boolean => (listProps.freeze as { value: boolean }).value
    state.keyboard.current!.holdKeyboardInset!()
    await mount(harness({ attachmentHandoff: true }).element)
    expect(frozen()).equals(true)
    await mount(harness({ attachmentHandoff: false }).element)
    expect(frozen()).equals(false)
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

  it('lifts with the keyboard only at the end, and adds no padding of its own', async function () {
    platform.OS = 'ios'
    const { element, state } = harness({ initialScroll: 'end' })
    await mount(element)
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
    const render = listProps.renderItem as (info: {
      item: string
      index: number
    }) => React.ReactElement
    expect(render({ item: 'msg_2', index: 1 }).key).equals('msg_2')
    expect(
      (listProps.keyExtractor as (item: string) => string)('msg_1')
    ).equals('msg_1')
  })

  it('asks the library to lift the rows only for a reader at the end', async function () {
    for (const os of ['android', 'ios']) {
      platform.OS = os
      await mount(harness().element)
      expect(listProps.keyboardLiftBehavior).equals('whenAtEnd')
    }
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
    platform.OS = 'ios'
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

/** The field's foot to the history's end: half a gap, the composer, a gap. */
const ABOVE = 52 + 16

describe('the Android history’s end', function () {
  let phone: Phone
  afterEach(async function () {
    await phone.unmount()
    phone.restore()
  })
  const open = async (state: Partial<PhoneState> = {}): Promise<void> => {
    phone = await openPhone({ state })
    phone.writes.length = 0
    phone.insets.length = 0
  }
  /** Every step's last row stands on the composer. */
  const expectTogether = (steps: Step[], away = 0): void => {
    for (const step of steps)
      expect(step.rows - step.foot).closeTo(ABOVE - away, 0.01)
  }
  const writes = (): string[] =>
    phone.writes.filter(write => write.startsWith('end '))
  /** The furthest the list may scroll with the composer where it is. */
  const last = (): number => 2000 - 800 + phone.step().foot + ABOVE
  const touch = {
    begin: () => {
      phone.list().onScrollBeginDrag({})
    },
    lift: () => {
      phone.list().onScrollEndDrag({})
    },
    stop: () => {
      phone.list().onMomentumScrollEnd({})
    },
    tap: () => {
      phone.list().onTouchEnd()
    }
  }

  it('moves with the field at every step, by keyboard and by drawer', async function () {
    await open()
    expectTogether([phone.step()])
    expectTogether(await showKeyboard(phone))
    expectTogether(await hideKeyboard(phone))
    // Keyboard to drawer and back, then a reply from the drawer.
    await showKeyboard(phone)
    await phone.set({ panel: true, handoff: true })
    expectTogether([phone.step(), ...(await hideKeyboard(phone))])
    phone.lift().expectKeyboard()
    await phone.set({ panel: false, returning: true })
    await phone.set({ keyboard: 300 })
    expectTogether(await phone.slide(0, 300))
    await phone.set({ returning: false })
    expectTogether([phone.step(), ...(await phone.run(50))])
    await phone.set({ panel: true, handoff: true })
    await hideKeyboard(phone)
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    await phone.set({ keyboard: 300 })
    expectTogether([...(await phone.slide(0, 300)), ...(await phone.run(50))])
    expectTogether(await hideKeyboard(phone))
    // A drawer with no keyboard, its field tapped, the dock measured.
    await phone.set({ panel: true, handoff: false })
    expectTogether([phone.step(), ...(await phone.run(250))])
    phone.lift().expectKeyboard()
    await phone.set({ panel: false, returning: true })
    await phone.set({ keyboard: 300, returning: false })
    expectTogether([...(await phone.slide(0, 300)), ...(await phone.run(50))])
    expectTogether(await hideKeyboard(phone))
    // Opened over a keyboard half way up, and closed for nothing.
    await phone.keyboard('onStart', 300)
    await phone.set({ keyboard: 300 })
    await phone.keyboard('onMove', 150, 0.5)
    await phone.set({ panel: true, handoff: true })
    const over = [phone.step()]
    await phone.set({ keyboard: undefined })
    over.push(...(await phone.slide(150, 0)), ...(await phone.run(250)))
    expectTogether(over)
    await phone.set({ panel: false })
    expectTogether([phone.step(), ...(await phone.run(250))])
    expect(phone.step().foot).closeTo(REST, 0.01)
  })

  for (const height of [340, 240])
    it(`moves with the field from a guessed drawer to a ${height}-point keyboard`, async function () {
      await open()
      await phone.set({ panel: true })
      await phone.run(250)
      phone.lift().expectKeyboard()
      await phone.set({ panel: false })
      await phone.set({ keyboard: height, dock: height })
      const steps = await phone.slide(0, height)
      steps.push(...(await phone.run(250)))
      expectTogether(steps)
      expect(phone.step().foot).closeTo(height + 8, 0.01)
    })

  it('sets the inset at the ends of a motion and scrolls on its frames', async function () {
    await open()
    await showKeyboard(phone)
    expect(phone.insets).deep.equals([308 + ABOVE])
    await hideKeyboard(phone)
    await phone.set({ panel: true })
    await phone.run(300)
    expect(phone.insets.map(Math.round)).deep.equals([
      308 + ABOVE,
      REST + ABOVE,
      308 + ABOVE
    ])
    // Settled, nothing writes.
    phone.writes.length = 0
    await phone.run(300)
    expect(phone.writes).deep.equals([])
    // A second motion during the first, and a message in each.
    await phone.set({ panel: false })
    await phone.run(50)
    await phone.set({ panel: true })
    const steps = await phone.run(50)
    await phone.set({ content: 2060 })
    phone.handle().scrollToEnd({ animated: false })
    steps.push(...(await phone.run(10)), ...(await phone.run(250)))
    expectTogether(steps.slice(0, 5))
    expectTogether([phone.step()])
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    await phone.set({ content: 2100 })
    await phone.run(20)
    expectTogether([phone.step()])
  })

  it('follows a message whose scroll lands in the frame a motion starts', async function () {
    for (const opener of ['drawer', 'keyboard'] as const) {
      await phone?.unmount()
      phone?.restore()
      await open()
      await phone.set({ content: 2100 })
      phone.handle().scrollToEnd({ animated: false })
      if (opener === 'keyboard') await showKeyboard(phone)
      else {
        await phone.set({ panel: true })
        await phone.run(300)
      }
      expectTogether([phone.step()])
      expect(phone.step().foot, opener).greaterThan(REST + 100)
    }
  })

  it('keeps a reader near the end where they are from it, and leaves one further up', async function () {
    await open()
    await phone.drag(phone.offset() - 40)
    expectTogether(await showKeyboard(phone), 40)
    expectTogether(await hideKeyboard(phone), 40)
    await phone.drag(last() - 49)
    phone.writes.length = 0
    const from = phone.offset()
    await showKeyboard(phone)
    await hideKeyboard(phone)
    expect(phone.offset()).equals(from)
    expect(writes()).deep.equals([])
    // One who reads past where the closing leaves the end is brought to it.
    await showKeyboard(phone)
    await phone.drag(last() - 100)
    await hideKeyboard(phone)
    expect(phone.offset()).closeTo(last(), 0.01)
    // They send during a motion: they are followed too.
    await phone.drag(last() - 300)
    await phone.keyboard('onStart', 300)
    await phone.set({ keyboard: 300 })
    await phone.keyboard('onMove', 150, 0.5)
    phone.handle().scrollToEnd({ animated: false })
    await phone.keyboard('onMove', 160, 160 / 300)
    const steps = [await phone.keyboard('onMove', 200, 2 / 3)]
    steps.push(await phone.keyboard('onMove', 250, 250 / 300))
    steps.push(await phone.keyboard('onEnd', 300), ...(await phone.run(30)))
    expectTogether(steps)
  })

  it('writes a step again once its new range is there', async function () {
    await open()
    await phone.set({ controls: 92 })
    await phone.run(300)
    expect(writes().length).at.least(2)
    expect(phone.step().rows).closeTo(REST + 92 + 16, 0.01)
    await phone.set({ rest: 140 })
    await phone.run(20)
    expect(phone.step().rows).closeTo(140 + 92 + 16, 0.01)
  })

  it('leaves a short conversation’s rows until the composer reaches them', async function () {
    await open({ content: 600 })
    const check = (steps: Step[]): void => {
      for (const step of steps)
        expect(step.rows - 200).closeTo(
          Math.max(0, step.foot + ABOVE - 200),
          0.01
        )
    }
    check(await showKeyboard(phone))
    expect(phone.offset()).closeTo(308 + ABOVE - 200, 0.01)
    check(await hideKeyboard(phone))
    expect(phone.offset()).equals(0)
    await phone.set({ panel: true })
    check(await phone.run(250))
    await phone.set({ panel: false })
    check(await phone.run(250))
    expect(phone.offset()).equals(0)
  })

  it('leaves the list to a finger and its momentum while the end moves', async function () {
    await open()
    await phone.set({ panel: true })
    await phone.run(50)
    touch.begin()
    phone.writes.length = 0
    await phone.drag(phone.offset() - 90)
    await phone.run(30)
    expect(phone.native.room(), 'the room is the end').closeTo(
      phone.step().foot + ABOVE,
      0.01
    )
    touch.lift()
    await phone.run(30)
    expect(writes()).deep.equals([])
    // It stops near the end, and is followed from there.
    await phone.drag(last() - 40)
    touch.stop()
    const away = ABOVE - (phone.step().rows - phone.step().foot)
    expect(away).within(30, 48)
    expectTogether(await phone.run(250), away)

    // Further away nothing more is written; and a held drawer is the same.
    phone.lift().expectKeyboard()
    await phone.set({ panel: false })
    touch.begin()
    touch.lift()
    await phone.drag(last() - 60)
    touch.stop()
    phone.writes.length = 0
    await phone.set({ keyboard: 300, dock: 300 })
    await phone.slide(0, 300)
    await phone.run(50)
    expect(writes()).deep.equals([])
    // A tap that stops the momentum ends the drag too.
    touch.begin()
    touch.lift()
    await phone.drag(last())
    touch.tap()
    expectTogether(await hideKeyboard(phone))
    // A tap with no drag changes nothing.
    touch.tap()
    expectTogether([phone.step()])
  })

  for (const kind of ['Go to latest', 'a jump'] as const)
    it(`leaves the list to a finger that cut ${kind} short`, async function () {
      for (const twice of [false, true])
        for (let at = 0; at <= 24; at += 3) {
          await phone?.unmount()
          phone?.restore()
          await open()
          await showKeyboard(phone)
          await phone.drag(last() - 150)
          if (kind === 'a jump')
            phone
              .handle()
              .scrollToJump({ y: last() - 10, animated: true })
              .catch(() => undefined)
          else phone.history().scrollToEnd(phone.handle(), true)
          await phone.run(at * 10)
          // Android's own order: the drag, and then the end of what it stopped.
          for (let time = 0; time < (twice ? 2 : 1); time++) {
            touch.begin()
            touch.stop()
          }
          await phone.drag(last() - 30)
          phone.writes.length = 0
          await phone.keyboard('onStart', 0)
          await phone.set({ keyboard: undefined })
          for (let step = 9; step >= 0; step--) {
            const to = phone.offset() - 26
            await phone.drag(to)
            await phone.keyboard('onMove', step * 30, step / 10)
            expect(phone.offset(), `${kind}, frame ${at}`).closeTo(to, 0.01)
          }
          expect(writes(), `${kind}, frame ${at}`).deep.equals([])
          touch.lift()
          await phone.drag(phone.offset() - 40)
          touch.stop()
          await phone.keyboard('onEnd', 0)
          const left = phone.offset()
          await phone.run(300)
          expect(phone.offset(), `${kind}, let go`).closeTo(left, 0.01)
        }
    })

  it('brings the rows down with a keyboard the drag closed', async function () {
    await open()
    for (const [up, lands] of [
      [20, 0],
      [260, 52]
    ]) {
      await showKeyboard(phone)
      touch.begin()
      await phone.drag(phone.offset() - up)
      const steps = await hideKeyboard(phone)
      touch.lift()
      touch.stop()
      for (const step of steps)
        expect(step.rows, 'never past the end').at.most(
          step.foot + ABOVE + 0.01
        )
      await phone.run(30)
      expect(last() - phone.offset()).closeTo(lands, 0.01)
      await phone.drag(last())
    }
  })

  for (const opener of ['keyboard', 'drawer'] as const) {
    const raise = async (): Promise<Step[]> => {
      if (opener === 'keyboard') return await showKeyboard(phone)
      await phone.set({ panel: true })
      return [phone.step(), ...(await phone.run(250))]
    }
    it(`keeps a drag that is still moving as a ${opener} opens`, async function () {
      await open()
      touch.begin()
      await phone.run(200)
      await phone.drag(phone.offset() - 30)
      phone.writes.length = 0
      await raise()
      expect(writes()).deep.equals([])
    })
    it(`takes a drag that went quiet as over when a ${opener} opens`, async function () {
      await open()
      touch.begin()
      await phone.drag(phone.offset() - 30)
      await phone.run(120)
      expectTogether(await raise(), 30)
      if (opener === 'keyboard') await hideKeyboard(phone)
      else {
        await phone.set({ panel: false })
        await phone.run(250)
      }
      touch.begin()
      await phone.drag(last() - 60)
      await phone.run(120)
      phone.writes.length = 0
      await raise()
      expect(writes()).deep.equals([])
    })
    it(`keeps a flick’s momentum as a ${opener} opens`, async function () {
      await open()
      touch.begin()
      touch.lift()
      await phone.run(200)
      phone.writes.length = 0
      await raise()
      expect(writes()).deep.equals([])
    })
  }

  it('keeps a reader at the end when a keyboard closes under a quiet drag', async function () {
    await open()
    await showKeyboard(phone)
    touch.begin()
    await phone.run(150)
    expectTogether(await hideKeyboard(phone))
  })

  it('lets Go to latest finish its own scroll, then holds the end', async function () {
    await open()
    await phone.drag(200)
    phone.writes.length = 0
    phone.history().scrollToEnd(phone.handle(), true)
    await showKeyboard(phone)
    expect(phone.writes).deep.equals([])
    await phone.landLatest()
    await phone.run(30)
    expect(writes().length).greaterThan(0)
    expectTogether([phone.step()])
    await hideKeyboard(phone)
    // Nor is anything written once its own scroll is nearly there.
    await phone.drag(last() - 40)
    phone.history().scrollToEnd(phone.handle(), true)
    phone.writes.length = 0
    await showKeyboard(phone)
    expect(phone.writes).deep.equals([])
    await phone.landLatest()
    await phone.run(30)
    expectTogether([phone.step()])
    // A drag before it lands leaves the list to the reader.
    await phone.drag(200)
    phone.history().scrollToEnd(phone.handle(), true)
    touch.begin()
    phone.writes.length = 0
    await phone.landLatest()
    await phone.run(30)
    expect(phone.writes).deep.equals([])
  })

  it('takes Go to latest to an end that moved while Legend held the scroll', async function () {
    await open()
    await phone.drag(200)
    const scroll = phone.holdScrolls()
    phone.history().scrollToEnd(phone.handle(), true)
    // An older page, more than a screen of it.
    await phone.set({ content: 3500 })
    scroll()
    await phone.run(150)
    expect(phone.offset(), 'on its way').lessThan(last() + 1400)
    const steps = await phone.run(400)
    expect(phone.offset()).equals(last() + 1500)
    expect(
      Math.max(
        ...steps
          .slice(1)
          .map((step, at) => Math.abs(step.rows - steps[at].rows))
      ),
      'no step at its end'
    ).lessThan(200)
  })

  it('leaves the list to a finger that cuts Go to latest short', async function () {
    await open()
    await showKeyboard(phone)
    await phone.drag(200)
    phone.history().scrollToEnd(phone.handle(), true)
    await phone.run(100)
    expect(phone.offset(), 'on its way').greaterThan(200)
    touch.begin()
    await phone.drag(260)
    await hideKeyboard(phone)
    touch.lift()
    touch.stop()
    await phone.run(400)
    expect(phone.offset()).equals(260)
  })

  for (const reduced of [false, true])
    for (const by of ['keyboard', 'drawer'] as const)
      for (const kind of ['Go to latest', 'a jump to the last rows'] as const)
        for (const up of [60, 250, 600])
          it(`ends ${kind} from ${up} up at the end that a closing ${by} brings nearer${reduced ? ', with Reduce Motion' : ''}`, async function () {
            for (let at = -22; at <= 12; at += 2) {
              await phone?.unmount()
              phone?.restore()
              phone = await openPhone({ reduced, state: { dock: 300 } })
              for (const time of ['first', 'second']) {
                if (by === 'keyboard') await showKeyboard(phone)
                else await phone.set({ panel: true })
                await phone.run(400)
                await phone.drag(last() - up)
                await phone.run(30)
                const target = last()
                const why = `${time}, from ${up} up, frame ${at}`
                let turned = 0
                let heard = phone.offset()
                let end = last()
                /** One frame, with the scroll begun before it if it is due. */
                const turn = async (
                  frame: () => Promise<unknown>
                ): Promise<void> => {
                  if (turned++ === Math.max(0, at)) begin()
                  await frame()
                  // The drawer's ease goes by the offset and the room of the
                  // frame before.
                  const late = by === 'drawer'
                  const from = late ? heard : phone.offset()
                  const most = late && kind !== 'Go to latest' ? end : last()
                  heard = phone.offset()
                  end = last()
                  expect(Math.min(from, heard), why).at.most(most + 0.5)
                }
                const begin = (): void => {
                  if (kind === 'Go to latest')
                    phone.history().scrollToEnd(phone.handle(), true)
                  else
                    phone
                      .handle()
                      .scrollToJump({ y: target, animated: true })
                      .catch(() => undefined)
                }
                if (at < 0) {
                  begin()
                  turned = 99
                  await phone.run(-at * 10)
                }
                if (by === 'keyboard') {
                  await turn(async () => await phone.keyboard('onStart', 0))
                  await phone.set({ keyboard: undefined })
                  for (let step = 9; step >= 0; step--)
                    await turn(
                      async () =>
                        await phone.keyboard('onMove', step * 30, step / 10)
                    )
                  await turn(async () => await phone.keyboard('onEnd', 0))
                } else await phone.set({ panel: false })
                for (let left = 0; left < 60; left++)
                  await turn(async () => await phone.frame(10))
                const { rows, foot } = phone.step()
                expect(rows - foot, `${why}, at rest`).closeTo(ABOVE, 0.5)
              }
            }
          })

  for (const module of [undefined, 'missing', 'refuses'] as const)
    it(`ends the room with the composer under a finger, the list told ${module == null ? 'at the ends of a motion' : `on each frame, with the module ${module}`}`, async function () {
      phone = await openPhone({ module })
      const expectRoom = (steps: Step[], rooms: number[]): void => {
        for (const [at, { foot }] of steps.entries())
          expect(rooms[at], `step ${at}`).closeTo(foot + ABOVE, 0.01)
      }
      const watch = async (
        steps: number,
        turn: (at: number) => Promise<Step>
      ): Promise<void> => {
        const seen: Step[] = []
        const rooms: number[] = []
        for (let at = 0; at < steps; at++) {
          seen.push(await turn(at))
          rooms.push(phone.native.room())
        }
        // Without the module the commit that brings it can be a frame late.
        if (module == null) expectRoom(seen, rooms)
      }
      touch.begin()
      touch.lift()
      for (const [open, height] of [
        [true, 300],
        [false, 0]
      ] as const) {
        phone.insets.splice(0)
        await phone.keyboard('onStart', height)
        await phone.set({ keyboard: open ? 300 : undefined, dock: 300 })
        await watch(10, async at => {
          const way = open ? at + 1 : 9 - at
          return await phone.keyboard('onMove', way * 30, way / 10)
        })
        await phone.keyboard('onEnd', height)
        await phone.run(50)
        expectRoom([phone.step()], [phone.native.room()])
        expect(phone.list().contentInsetEndAdjustment.value).closeTo(
          phone.step().foot + ABOVE,
          0.01
        )
        // At its start, and at its end.
        if (module == null)
          expect(phone.insets.length, `up: ${open}`).at.most(2)
        else expect(phone.insets.length).greaterThan(5)
      }
      for (const panel of [true, false]) {
        phone.insets.length = 0
        await phone.set({ panel })
        await watch(30, async () => (await phone.run())[0])
        expectRoom([phone.step()], [phone.native.room()])
        if (module == null)
          expect(phone.insets.length, `drawer: ${panel}`).at.most(2)
      }
    })

  it('goes by where the list opened when that sent no scroll', async function () {
    for (const opener of ['keyboard', 'drawer'] as const) {
      await phone?.unmount()
      phone?.restore()
      phone = await openPhone({ silent: true })
      if (opener === 'keyboard') expectTogether(await showKeyboard(phone))
      else {
        await phone.set({ panel: true })
        expectTogether([phone.step(), ...(await phone.run(300))])
      }
    }
  })

  /** Each step of a jump goes its way, and nothing else moves the list. */
  const expectJump = async (to: number, ms = 400): Promise<void> => {
    let last = phone.offset()
    const from = last
    let between = 0
    for (let at = 0; at < ms; at += 10) {
      await phone.run()
      const now = phone.offset()
      expect((now - last) * Math.sign(to - from), `at ${at}`).at.least(-0.01)
      if (now !== last && now !== to) between += 1
      last = now
    }
    expect(last).closeTo(to, 0.01)
    expect(between, 'places in between').greaterThan(15)
    expect(writes()).deep.equals([])
  }
  const jump = async (y: number): Promise<void> => {
    await phone.handle().scrollToJump({ y, animated: true })
  }

  it('leaves the list to a jump that takes the place of Go to latest', async function () {
    await open()
    await phone.drag(200)
    phone.history().scrollToEnd(phone.handle(), true)
    await phone.run(50)
    phone.writes.length = 0
    const jumped = jump(700)
    await expectJump(700)
    await jumped
    // And the reader stays there.
    await showKeyboard(phone)
    expect(phone.offset()).closeTo(700, 0.01)
    expect(writes()).deep.equals([])
  })

  for (const [name, wait] of [
    ['during a motion', 20],
    ['just before one', -20]
  ] as const)
    it(`leaves the list to a jump from the end ${name}`, async function () {
      for (const motion of ['drawer', 'keyboard'] as const) {
        await phone?.unmount()
        phone?.restore()
        await open()
        if (motion === 'keyboard') await showKeyboard(phone)
        else {
          await phone.set({ panel: true })
          await phone.run(300)
        }
        const close = async (): Promise<void> => {
          if (motion === 'drawer') await phone.set({ panel: false })
          else {
            await phone.keyboard('onStart', 0)
            await phone.set({ keyboard: undefined })
            await phone.keyboard('onMove', 200, 2 / 3)
          }
        }
        if (wait > 0) {
          await close()
          await phone.run(wait)
        }
        phone.writes.length = 0
        const jumped = jump(900)
        if (wait < 0) {
          await phone.run(-wait)
          await close()
        }
        if (motion === 'keyboard') await phone.keyboard('onEnd', 0)
        await expectJump(900)
        await jumped
        expect(phone.step().foot).closeTo(REST, 0.01)
        await showKeyboard(phone)
        expect(phone.offset(), motion).closeTo(900, 0.01)
      }
    })

  it('follows the end again after a jump to it, a send, a message or a drag', async function () {
    const start = async (): Promise<void> => {
      await phone?.unmount()
      phone?.restore()
      await open()
      await phone.set({ panel: true })
      await phone.run(300)
      await phone.set({ panel: false })
      await phone.run(20)
    }
    const expectFollowed = async (away = 0): Promise<void> => {
      expectTogether([phone.step()], away)
      expectTogether(await showKeyboard(phone), away)
      expectTogether(await hideKeyboard(phone), away)
    }
    // A jump to the newest message.
    await start()
    const jumped = jump(2000 - 800 + REST + ABOVE - 20)
    await phone.run(400)
    await jumped
    await expectFollowed(20)
    // A message for a reader who is there.
    await phone.set({ content: 2060 })
    phone.handle().scrollToEnd({ animated: false })
    await expectFollowed()
    // A send that takes the place of a jump, its drawer still closing.
    await start()
    const replaced = jump(300)
    await phone.run(50)
    await phone.set({ content: 2060 })
    phone.handle().scrollToEnd({ animated: false })
    await phone.run(20)
    expectTogether([phone.step(), ...(await phone.run(300))])
    await replaced
    await expectFollowed()
    // Go to latest does the same.
    await start()
    const left = jump(300)
    await phone.run(50)
    phone.history().scrollToEnd(phone.handle(), true)
    await phone.run(200)
    await phone.landLatest()
    await phone.run(30)
    await left
    await expectFollowed()
    // A drag that ends a jump near the end.
    await start()
    const dragged = jump(300)
    await phone.run(50)
    touch.begin()
    await phone.drag(last() - 30)
    touch.lift()
    touch.stop()
    await dragged
    await phone.run(300)
    await phone.drag(last() - 30)
    await expectFollowed(30)
  })

  it('keeps the library still on Android and in charge on iOS', async function () {
    await open()
    expect(phone.list().freeze.value).equals(true)
    expect(phone.enabled).deep.equals([true])
    phone.history().holdKeyboardInset!()
    await phone.set({ controls: 72 })
    expect(phone.list().contentInsetEndAdjustment.value).equals(REST + 72 + 16)
    await phone.set({ active: false })
    expect(phone.enabled).deep.equals([true, false])
    await phone.unmount()
    phone.restore()
    phone = await openPhone({ os: 'ios' })
    phone.writes.length = 0
    expect(phone.list()).include({
      keyboardLiftBehavior: 'whenAtEnd',
      keyboardOffset: 92
    })
    expect(phone.list().freeze.value).equals(false)
    phone.history().holdKeyboardInset!()
    await phone.run()
    expect(phone.list().freeze.value).equals(true)
    phone.history().scrollToEnd(phone.handle(), true)
    expect(phone.writes).deep.equals(['library', 'list animated'])
  })
})
