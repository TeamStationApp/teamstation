import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BackHandler, Linking, Platform } from 'react-native'

import type { Route } from '../navigation/routes'
import {
  currentRoute,
  seedRoute,
  showRoute,
  useBrowserBack
} from '../navigation/useAddressBar.native'
import { useMenuEscape } from './useMenuEscape.native'

const originalOS = Platform.OS
// eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
const originalBack = BackHandler.addEventListener
// eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
const originalLink = Linking.addEventListener

let root: Root | undefined
/** What listens for Back, oldest first. */
let listening: Array<() => boolean | null | undefined> = []
const routes: string[] = []
let setMenu: (open: boolean) => void = () => undefined
let menuOpen = false
let closed = 0

/** A Back as Android sends it: the newest listener first, until one takes it. */
async function pressBack(): Promise<boolean> {
  let taken = false
  await act(async () => {
    taken = [...listening].reverse().some(each => each() === true)
  })
  return taken
}

const go = (route: Route, handled?: (accepted: boolean) => void): void => {
  routes.push(route.name)
  handled?.(true)
}

/** The scoring screen's menu, in a shell that goes where the address says. */
function Screen(): null {
  const [menu, show] = useState(false)
  setMenu = show
  menuOpen = menu
  useBrowserBack(go)
  // A new function on every render, as the screen passes it.
  useMenuEscape(
    menu,
    () => {
      closed++
      show(false)
    },
    'Open scoring menu'
  )
  return null
}
async function show(os: typeof Platform.OS): Promise<void> {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
  root = createRoot(document.createElement('div'))
  await act(async () => {
    root!.render(<Screen />)
  })
}
async function open(): Promise<void> {
  await act(async () => {
    setMenu(true)
  })
}

describe('Android’s Back over an open scoring menu', function () {
  beforeEach(() => {
    listening = []
    routes.length = 0
    closed = 0
    BackHandler.addEventListener = (_event, handler) => {
      const back = (): boolean | null | undefined =>
        handler({ type: 'hardwareBackPress', timeStamp: 0 })
      listening.push(back)
      return {
        remove: () => {
          listening = listening.filter(each => each !== back)
        }
      }
    }
    Linking.addEventListener = () => ({ remove: () => undefined })
    seedRoute(null)
    showRoute({ name: 'game', gameId: 'game_fixture' }, true)
    showRoute({ name: 'scoreGame', gameId: 'game_fixture' })
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    BackHandler.addEventListener = originalBack
    Linking.addEventListener = originalLink
    Object.defineProperty(Platform, 'OS', {
      value: originalOS,
      configurable: true
    })
    seedRoute(null)
  })

  it('closes the menu and nothing else, then leaves as before', async function () {
    await show('android')
    await open()
    expect(menuOpen).equals(true)
    expect(await pressBack()).equals(true)
    expect(menuOpen).equals(false)
    expect(closed).equals(1)
    expect(routes).deep.equals([])
    expect(currentRoute().name).equals('scoreGame')
    // Closed, the menu takes no Back: the next one leaves.
    expect(await pressBack()).equals(true)
    expect(closed).equals(1)
    expect(routes).deep.equals(['game'])
  })

  it('closes it each time it is opened, and leaves no listener behind', async function () {
    await show('android')
    const resting = listening.length
    for (const times of [1, 2]) {
      await open()
      expect(listening).lengthOf(resting + 1)
      expect(await pressBack()).equals(true)
      expect(closed).equals(times)
      expect(listening).lengthOf(resting)
    }
    expect(routes).deep.equals([])
  })

  it('listens for nothing on an iPhone, which has no Back', async function () {
    await show('ios')
    await open()
    expect(listening).lengthOf(0)
  })
})
