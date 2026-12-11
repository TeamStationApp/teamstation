import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BackHandler, Platform } from 'react-native'

import { useHardwareBack } from './useHardwareBack'

let root: Root | undefined
const originalOS = Platform.OS
// eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
const originalBack = BackHandler.addEventListener
/** The listeners added and not yet removed, oldest first. */
let listening: Array<() => boolean | null | undefined> = []
let added = 0
let removed = 0

function Probe({
  active,
  handler
}: {
  active: boolean
  handler: () => boolean
}): null {
  useHardwareBack(active, handler)
  return null
}
async function show(active: boolean, handler: () => boolean): Promise<void> {
  root ??= createRoot(document.createElement('div'))
  await act(async () => {
    root!.render(React.createElement(Probe, { active, handler }))
  })
}
function on(os: typeof Platform.OS): void {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
}

describe('useHardwareBack', function () {
  beforeEach(() => {
    listening = []
    added = 0
    removed = 0
    // Recorded only: react-native-web's own logs an error when used.
    BackHandler.addEventListener = (_event, handler) => {
      const back = (): boolean | null | undefined =>
        handler({ type: 'hardwareBackPress', timeStamp: 0 })
      listening.push(back)
      added++
      return {
        remove: () => {
          removed++
          listening = listening.filter(each => each !== back)
        }
      }
    }
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    on(originalOS)
    BackHandler.addEventListener = originalBack
  })

  for (const os of ['web', 'ios'] as const)
    it(`adds no listener on ${os}, where there is no hardware Back`, async () => {
      on(os)
      await show(true, () => true)
      await show(false, () => true)
      await show(true, () => true)
      expect(added).equals(0)
    })

  it('listens on Android while active, and stops when it is not', async () => {
    on('android')
    let pressed = 0
    const handler = (): boolean => {
      pressed++
      return true
    }
    await show(false, handler)
    expect(added).equals(0)
    await show(true, handler)
    expect(listening).lengthOf(1)
    expect(listening[0]()).equals(true)
    expect(pressed).equals(1)
    // The same handler drawn again keeps its one listener.
    await show(true, handler)
    expect(added).equals(1)
    await show(false, handler)
    expect(listening).lengthOf(0)
    expect(removed).equals(1)
  })

  it('answers Android with what the handler answers', async () => {
    on('android')
    await show(true, () => false)
    expect(listening[0]()).equals(false)
  })

  it('listens on Android with a new handler in place of the old', async () => {
    on('android')
    const calls: string[] = []
    await show(true, () => {
      calls.push('old')
      return true
    })
    await show(true, () => {
      calls.push('new')
      return true
    })
    expect(added).equals(2)
    expect(listening).lengthOf(1)
    listening[0]()
    expect(calls).deep.equals(['new'])
  })

  it('stops listening on Android when it unmounts', async () => {
    on('android')
    await show(true, () => true)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    expect(listening).lengthOf(0)
    expect(removed).equals(1)
  })
})
