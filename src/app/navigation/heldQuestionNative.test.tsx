import { expect } from 'chai'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { BackHandler, Linking, Platform } from 'react-native'

import type { Route } from './routes'
import {
  currentRoute,
  deliveringRoute,
  scoringOriginHistory,
  seedRoute,
  showRoute,
  useBrowserBack
} from './useAddressBar.native'

const players: Route = { name: 'seasonPlayers', seasonId: 'season_fixture' }
const season: Route = { name: 'season', seasonId: 'season_fixture' }

describe('a screen that asks before it is left, on a phone', function () {
  const originalOS = Platform.OS
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
  const originalBack = BackHandler.addEventListener
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
  const originalLink = Linking.addEventListener
  let back: () => boolean | null | undefined
  let open: (url: string) => void
  let answer: ((accepted: boolean) => void) | undefined
  let routes: Route[]
  let checks: number
  let unmount: () => Promise<void>

  beforeEach(async function () {
    routes = []
    checks = 0
    answer = undefined
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true
    })
    BackHandler.addEventListener = (_event, handler) => {
      back = () => handler({ type: 'hardwareBackPress', timeStamp: 0 })
      return { remove: () => undefined }
    }
    Linking.addEventListener = (
      _event: string,
      handler: (event: { url: string }) => void
    ) => {
      open = url => {
        handler({ url })
      }
      return { remove: () => undefined }
    }
    seedRoute(null)
    showRoute(season)
    showRoute(players)
    const onRoute = (
      route: Route,
      handled?: (accepted: boolean) => void
    ): void => {
      routes.push(route)
      answer = handled
    }
    const check = async (): Promise<boolean> => {
      checks++
      return false
    }
    const held = (): (() => Promise<boolean>) => check
    function Harness(): null {
      useBrowserBack(onRoute, held)
      return null
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    unmount = async () => {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
    await act(async () => {
      root.render(<Harness />)
    })
  })

  afterEach(async function () {
    await unmount()
    BackHandler.addEventListener = originalBack
    Linking.addEventListener = originalLink
    Object.defineProperty(Platform, 'OS', {
      value: originalOS,
      configurable: true
    })
    seedRoute(null)
  })

  it('leaves the question to the shell, and stays put when it is declined', function () {
    const depth = scoringOriginHistory()
    expect(back()).equals(true)
    expect(routes).deep.equals([season])
    // Android's Back again, with the question open, neither asks nor leaves.
    expect(back()).equals(true)
    expect(routes).has.length(1)
    answer?.(false)
    expect(currentRoute()).deep.equals(players)
    expect(scoringOriginHistory()).equals(depth)
    expect(deliveringRoute()).equals(false)
    // The shell asks; asking here as well would open the question twice.
    expect(checks).equals(0)
  })

  it('goes back once it is accepted', function () {
    expect(back()).equals(true)
    answer?.(true)
    expect(currentRoute()).deep.equals(season)
    expect(checks).equals(0)
  })

  it('puts the address back when a link is declined', function () {
    const depth = scoringOriginHistory()
    open('teamstation://games/game_fixture')
    expect(routes).has.length(1)
    expect(routes[0]).includes({ name: 'game', gameId: 'game_fixture' })
    answer?.(false)
    expect(currentRoute()).deep.equals(players)
    expect(scoringOriginHistory()).equals(depth)
    expect(checks).equals(0)
  })
})
