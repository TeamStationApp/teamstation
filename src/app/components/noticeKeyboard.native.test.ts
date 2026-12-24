import Module from 'node:module'

import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { NoticeKeyboard } from './noticeKeyboard'
import type * as Native from './noticeKeyboard.native'

/**
 * The keyboard a phone's notices stand above, over stand-ins for React
 * Native, react-native-keyboard-controller and Reanimated. An animation's
 * stand-in lands at once and records its timing.
 */
describe('the keyboard a notice stands above, on a phone', function () {
  const saved = new Map<string, NodeJS.Module | undefined>()
  const stand = (name: string, exports: object): void => {
    const path = require.resolve(name)
    if (!saved.has(path)) saved.set(path, require.cache[path])
    const module = new Module(path)
    module.filename = path
    module.loaded = true
    module.exports = exports
    require.cache[path] = module
  }
  const platform = { OS: 'android' }
  const controller = { height: { value: 0 }, progress: { value: 0 } }
  const listeners = new Map<string, Array<(event: object) => void>>()
  const timed: Array<{ to: number; duration: number }> = []
  let metrics: { height: number } | undefined
  const heard = (name: string): number => listeners.get(name)?.length ?? 0

  /** The hook as the platform's own bundle has it. */
  async function on(os: 'ios' | 'android'): Promise<typeof Native> {
    platform.OS = os
    const path = require.resolve('./noticeKeyboard.native')
    if (!saved.has(path)) saved.set(path, require.cache[path])
    Reflect.deleteProperty(require.cache, path)
    return await import('./noticeKeyboard.native')
  }

  before(function () {
    stand('react-native', {
      Platform: platform,
      Keyboard: {
        metrics: () => metrics,
        addListener: (name: string, listener: (event: object) => void) => {
          const list = listeners.get(name) ?? []
          listeners.set(name, list)
          list.push(listener)
          return {
            remove: () => {
              list.splice(list.indexOf(listener), 1)
            }
          }
        }
      }
    })
    stand('react-native-keyboard-controller', {
      useReanimatedKeyboardAnimation: () => controller
    })
    stand('react-native-reanimated', {
      ReduceMotion: { Never: 'never' },
      useSharedValue: (value: number) => React.useRef({ value }).current,
      withTiming: (to: number, timing: { duration: number }) => {
        timed.push({ to, duration: timing.duration })
        return to
      }
    })
    stand('./presenceMotion', { EASE_OUT: 'ease-out' })
  })

  after(function () {
    for (const [path, module] of saved) {
      if (module != null) require.cache[path] = module
      else Reflect.deleteProperty(require.cache, path)
    }
  })

  let root: Root | undefined
  async function leave(): Promise<void> {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  }
  afterEach(async function () {
    await leave()
    document.body.replaceChildren()
    listeners.clear()
    timed.length = 0
    metrics = undefined
    controller.height.value = 0
    controller.progress.value = 0
  })

  let held: NoticeKeyboard | undefined
  function Holder(props: {
    native: typeof Native
    insetBottom: number
    rendered: () => void
  }): null {
    held = props.native.useNoticeKeyboard(props.insetBottom)
    props.rendered()
    return null
  }
  async function hold(
    native: typeof Native,
    insetBottom: number,
    rendered: () => void = () => undefined
  ): Promise<NoticeKeyboard> {
    if (root == null) {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        React.createElement(Holder, { native, insetBottom, rendered })
      )
    })
    return held!
  }
  const show = (height: number): void => {
    for (const listener of listeners.get('keyboardDidShow') ?? [])
      listener({ endCoordinates: { height } })
  }
  const hide = (): void => {
    for (const listener of listeners.get('keyboardDidHide') ?? []) listener({})
  }
  const at = (keyboard: NoticeKeyboard): [number, number] => [
    keyboard.height.value,
    keyboard.open.value
  ]

  it('is keyboard-controller’s own height and progress on iOS', async function () {
    const keyboard = await hold(await on('ios'), 34)
    expect(keyboard.height).equals(controller.height)
    expect(keyboard.open).equals(controller.progress)
    expect(heard('keyboardDidShow')).equals(0)
  })

  it('follows React Native’s keyboard events on Android, the navigation bar added', async function () {
    const keyboard = await hold(await on('android'), 24)
    expect(at(keyboard)).deep.equals([0, 0])
    show(300)
    expect(at(keyboard)).deep.equals([-324, 1])
    expect(timed).deep.equals([
      { to: -324, duration: 220 },
      { to: 1, duration: 220 }
    ])
    show(340)
    expect(at(keyboard)).deep.equals([-364, 1])
    timed.length = 0
    hide()
    expect(at(keyboard)).deep.equals([0, 0])
    expect(timed.map(({ duration }) => duration)).deep.equals([160, 160])
    await leave()
    expect(heard('keyboardDidShow')).equals(0)
    expect(heard('keyboardDidHide')).equals(0)
  })

  it('starts above a keyboard that is already up', async function () {
    metrics = { height: 300 }
    expect(at(await hold(await on('android'), 24))).deep.equals([-324, 1])
    expect(timed).deep.equals([])
  })

  it('puts the notice right when the keyboard goes before it can listen', async function () {
    metrics = { height: 300 }
    const native = await on('android')
    // The keyboard goes between the first render and the effect.
    const keyboard = await hold(native, 24, () => {
      metrics = undefined
    })
    expect(at(keyboard)).deep.equals([0, 0])
  })

  it('takes a new inset under a keyboard that stays up', async function () {
    metrics = { height: 300 }
    const native = await on('android')
    const keyboard = await hold(native, 24)
    await hold(native, 0)
    expect(at(keyboard)).deep.equals([-300, 1])
  })

  it('never reads the controller’s height on Android: stale, or held by Search', async function () {
    controller.height.value = -336
    const keyboard = await hold(await on('android'), 24)
    expect(at(keyboard), 'stale, no keyboard').deep.equals([0, 0])
    controller.height.value = 0
    show(300)
    controller.height.value = -336
    controller.progress.value = 1
    expect(at(keyboard), 'lifted once').deep.equals([-324, 1])
  })
})
