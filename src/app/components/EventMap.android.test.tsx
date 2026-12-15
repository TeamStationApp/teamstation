import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppState, type AppStateStatus } from 'react-native'

import type { EventLocation } from '../../common/eventInfo'
import { nativeMapProps } from '../../test/eventNativeMapStub'
import { EventMap } from './EventMap.android'

const location: EventLocation = {
  latitude: 34,
  longitude: 12,
  tileUrl: 'https://example.test/{z}/{x}/{y}',
  googleMapsApiKey: 'placeholder-key'
}
let root: Root
let host: HTMLElement
const timers = new Map<ReturnType<typeof setTimeout>, () => void>()
const originalSet = global.setTimeout
const originalClear = global.clearTimeout
const originalListen = AppState.addEventListener.bind(AppState)
const stateGetter = Object.getOwnPropertyDescriptor(AppState, 'currentState')
let appState: AppStateStatus = 'active'
const listeners = new Set<(state: AppStateStatus) => void>()
/** The app goes to or comes back from the background. */
async function becomes(state: AppStateStatus): Promise<void> {
  appState = state
  await act(async () => {
    for (const listener of listeners) listener(state)
  })
}
async function render(value = location): Promise<void> {
  await act(async () => {
    root.render(
      <StrictMode>
        <EventMap location={value} />
      </StrictMode>
    )
  })
}
describe('Android Google map', () => {
  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    appState = 'active'
    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      get: () => appState
    })
    AppState.addEventListener = ((
      _type: string,
      listener: (state: AppStateStatus) => void
    ) => {
      listeners.add(listener)
      return {
        remove: () => {
          listeners.delete(listener)
        }
      }
    }) as typeof AppState.addEventListener
    global.setTimeout = ((
      callback: () => void,
      delay: number,
      ...args: unknown[]
    ) => {
      if (delay !== 15000) return originalSet(callback, delay, ...args)
      const token = originalSet(() => undefined, 0)
      originalClear(token)
      timers.set(token, callback)
      return token
    }) as typeof setTimeout
    global.clearTimeout = ((timer: ReturnType<typeof setTimeout>) => {
      if (!timers.delete(timer)) originalClear(timer)
    }) as typeof clearTimeout
  })
  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    global.setTimeout = originalSet
    global.clearTimeout = originalClear
    timers.clear()
    AppState.addEventListener = originalListen
    if (stateGetter != null)
      Object.defineProperty(AppState, 'currentState', stateGetter)
    else delete (AppState as { currentState?: unknown }).currentState
    listeners.clear()
    document.body.replaceChildren()
  })
  it('keeps the native Google map after load and cancels its deadline in StrictMode', async () => {
    await render()
    expect(nativeMapProps.provider).equals('google')
    expect(timers.size).equals(1)
    await act(async () => {
      nativeMapProps.onMapLoaded!()
    })
    expect(timers.size).equals(0)
    expect(
      document.querySelector('[data-testid="native-google-map"]')
    ).not.equals(null)
  })
  it('draws nothing after a missing or failed SDK load, and ignores its late callback', async () => {
    await render()
    const old = nativeMapProps.onMapLoaded!
    await act(async () => {
      for (const callback of timers.values()) callback()
    })
    // No frame, no native map and no OpenStreetMap in a WebView.
    expect(host.childElementCount).equals(0)
    await act(async () => {
      old()
    })
    expect(host.childElementCount).equals(0)
  })
  it('counts its 15 seconds only while the app is in front, from the start again on each return', async () => {
    await render()
    expect(timers.size).equals(1)
    const map = (): Element | null =>
      document.querySelector('[data-testid="native-google-map"]')
    // Away, the deadline stops: one that would have lapsed takes nothing.
    await becomes('background')
    expect(timers.size).equals(0)
    expect(map()).not.equals(null)
    // Back, it starts again, and lapsing then takes the map away.
    await becomes('active')
    expect(timers.size).equals(1)
    expect(map()).not.equals(null)
    await act(async () => {
      for (const callback of timers.values()) callback()
    })
    expect(host.childElementCount).equals(0)
  })

  it('starts no deadline in the background, nor on a return once loaded, and stops listening once gone', async () => {
    appState = 'background'
    await render()
    expect(timers.size).equals(0)
    await becomes('active')
    expect(timers.size).equals(1)
    await act(async () => {
      nativeMapProps.onMapLoaded!()
    })
    expect(timers.size).equals(0)
    await becomes('background')
    await becomes('active')
    expect(timers.size).equals(0)
    await act(async () => {
      root.unmount()
    })
    expect(listeners.size).equals(0)
  })

  it('starts a new native map for a changed coordinate and cleans up the old deadline', async () => {
    await render()
    const old = nativeMapProps.onMapLoaded!
    await render({ ...location, latitude: 35 })
    expect(timers.size).equals(1)
    await act(async () => {
      old()
    })
    expect(timers.size).equals(1)
    await act(async () => {
      root.unmount()
    })
    expect(timers.size).equals(0)
  })
  it('refuses invalid coordinates before either provider renders', () => {
    for (const latitude of [null, Infinity, 91])
      expect(() => EventMap({ location: { ...location, latitude } })).throws(
        'could not be located'
      )
    expect(() =>
      EventMap({ location: { ...location, longitude: 181 } })
    ).throws('could not be located')
  })
})
