import Module from 'node:module'

import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type * as Dock from './SearchDock.native'

/**
 * Search's dock on a phone, over stand-ins for React Native,
 * react-native-keyboard-controller and Reanimated: what it asks of them is
 * the contract a device build relies on.
 */
describe('the Search dock on a phone', function () {
  let dock: typeof Dock
  const saved = new Map<string, NodeJS.Module | undefined>()
  const platform = { OS: 'android' }
  const enabled: boolean[] = []
  const controller = {
    setEnabled: (value: boolean) => enabled.push(value)
  }
  const dismissed: unknown[] = []
  let blurred = 0
  let views: Record<string, Record<string, any>> = {}
  let keyboardVisible = false
  const hideListeners: Array<() => void> = []
  const keyboard = { height: { value: -300 }, progress: { value: 1 } }
  const stand = (name: string, exports: object): void => {
    const path = require.resolve(name)
    saved.set(path, require.cache[path])
    const module = new Module(path)
    module.filename = path
    module.loaded = true
    module.exports = exports
    require.cache[path] = module
  }
  const fresh = (path: string): void => {
    const resolved = require.resolve(path)
    saved.set(resolved, require.cache[resolved])
    Reflect.deleteProperty(require.cache, resolved)
  }

  before(async function () {
    stand('react-native', {
      Platform: platform,
      Keyboard: {
        dismiss: () => {
          blurred += 1
        }
      }
    })
    stand('react-native-keyboard-controller', {
      // One setter for the provider's life, as keyboard-controller's is.
      useKeyboardController: () => controller,
      useReanimatedKeyboardAnimation: () => keyboard,
      KeyboardController: {
        dismiss: async (options?: unknown) => {
          dismissed.push(options ?? 'animated')
        },
        isVisible: () => keyboardVisible
      },
      KeyboardEvents: {
        addListener: (_name: string, listener: () => void) => {
          hideListeners.push(listener)
          return {
            remove: () => {
              hideListeners.splice(hideListeners.indexOf(listener), 1)
            }
          }
        }
      }
    })
    stand('react-native-reanimated', {
      __esModule: true,
      default: {
        View: (props: Record<string, any>) => {
          views[String(props.testID)] = props
          return React.createElement('div', null, props.children)
        }
      },
      useAnimatedStyle: (style: () => object) => style(),
      useSharedValue: (value: unknown) => React.useRef({ value }).current
    })
    fresh('../components/keyboardControllerOwner.native')
    fresh('./SearchDock.native')
    dock = await import('./SearchDock.native')
  })

  after(function () {
    for (const [path, module] of saved) {
      if (module != null) require.cache[path] = module
      else Reflect.deleteProperty(require.cache, path)
    }
  })

  let root: Root | undefined
  afterEach(async function () {
    if (root != null)
      await act(async () => {
        root!.unmount()
      })
    root = undefined
    document.body.replaceChildren()
    enabled.length = 0
    dismissed.length = 0
    blurred = 0
    views = {}
    keyboardVisible = false
    hideListeners.length = 0
    platform.OS = 'android'
    keyboard.height.value = -300
    keyboard.progress.value = 1
  })

  async function render(element: React.ReactElement): Promise<void> {
    const host = document.createElement('div')
    document.body.append(host)
    root ??= createRoot(host)
    await act(async () => {
      root!.render(element)
    })
  }
  const docked = (active: boolean, leaving?: boolean): React.ReactElement =>
    React.createElement(
      dock.SearchDock,
      {
        bottom: 96,
        gap: 12,
        active,
        leaving,
        style: { position: 'absolute' },
        onLayout: () => undefined
      },
      React.createElement('span', null, 'pills'),
      React.createElement('span', null, 'field')
    )

  it('rides the keyboard: at rest `bottom` up, and open with its foot `gap` above the keyboard', async function () {
    await render(docked(true))
    const dock = views['search-dock']
    // A 300-point keyboard all the way up, the dock 96 up at rest with 12
    // of air over the keyboard: up by 300 - (96 - 12).
    expect(dock.style).deep.equals([
      { position: 'absolute' },
      { bottom: 96 },
      { transform: [{ translateY: -216 }] }
    ])
    expect(dock.pointerEvents).equals('box-none')
    // The pills, then the field: the pills ride directly above it.
    expect(document.body.textContent).equals('pillsfield')
  })

  it('stays where it stood while its modal leaves, whatever the keyboard is said to do', async function () {
    platform.OS = 'ios'
    const shift = (): unknown => views['search-dock'].style[2].transform
    const keyboardGone = (): void => {
      keyboard.height.value = 0
      keyboard.progress.value = 0
    }
    await render(docked(true, false))
    expect(shift()).deep.equals([{ translateY: -216 }])
    await render(docked(false, true))
    // iOS says so at once, with the keyboard still on its way down.
    keyboardGone()
    await render(docked(false, true))
    expect(shift(), 'held').deep.equals([{ translateY: -216 }])
    await render(docked(true, false))
    // The stand-in styles only as it draws; Reanimated does at every change.
    await render(docked(true, false))
    expect(shift(), 'open again, it rides').deep.equals([{ translateY: 0 }])
  })

  it('rides on as its screen goes from show where it is not told that it leaves', async function () {
    await render(docked(true))
    await render(docked(false))
    keyboard.height.value = 0
    keyboard.progress.value = 0
    await render(docked(false))
    expect(views['search-dock'].style[2].transform).deep.equals([
      { translateY: 0 }
    ])
  })

  it('rises with the keyboard, less the room it stood clear by, and never sinks', function () {
    expect(dock.dockShift(-300, 1, 84)).equals(-216)
    expect(dock.dockShift(-150, 0.5, 84)).equals(-108)
    expect(dock.dockShift(0, 0, 84)).equals(0)
    // A hardware keyboard's 55-point bar: the dock stays where it rests.
    expect(dock.dockShift(-55, 1, 84)).equals(0)
  })

  it('holds the Android keyboard controller only while Search is on show', async function () {
    await render(docked(true))
    expect(enabled).deep.equals([true])
    await render(docked(false))
    expect(enabled).deep.equals([true, false])
    platform.OS = 'ios'
    await render(docked(true))
    expect(enabled, 'iOS keeps the root provider on').deep.equals([true, false])
  })

  it('makes room for the keyboard under the results on Android only', async function () {
    await render(React.createElement(dock.KeyboardSpacer))
    expect(views['search-keyboard-spacer']?.style).deep.equals({ height: 300 })
    views = {}
    platform.OS = 'ios'
    await render(React.createElement(dock.KeyboardSpacer))
    expect(
      views['search-keyboard-spacer'],
      'iOS insets the scroll view itself'
    ).equals(undefined)
  })

  it('puts the keyboard away with its own animation, on Android by a blur too', async function () {
    dock.dismissKeyboard()
    await act(async () => undefined)
    expect(blurred, 'the field that has the focus').equals(1)
    expect(dismissed).deep.equals(['animated'])
    platform.OS = 'ios'
    dock.dismissKeyboard()
    await act(async () => undefined)
    expect(blurred, 'iOS needs none').equals(1)
    expect(dismissed).deep.equals(['animated', 'animated'])
  })
})
