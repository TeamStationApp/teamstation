import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { SafeAreaInsetsContext } from 'react-native-safe-area-context'

import { watchOverscroll } from '../../test/overscrollStyle'
import type { Insets } from '../platform/insets'
import {
  scoringBand,
  useFieldInsets,
  useFieldSurface,
  usePullContained
} from './useFieldSurface.native'

describe('field insets on a phone', function () {
  let root: Root | undefined
  let host: HTMLElement | undefined
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    root = undefined
    host = undefined
  })

  it('are the safe area’s own numbers', async function () {
    const phone: Insets = { top: 59, bottom: 34, left: 0, right: 0 }
    let seen: Insets | undefined
    let safe: unknown
    function Probe(): null {
      seen = useFieldInsets()
      safe = useFieldSurface().safe
      return null
    }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <SafeAreaInsetsContext.Provider value={phone}>
          <Probe />
        </SafeAreaInsetsContext.Provider>
      )
    })
    expect(seen).deep.equals(phone)
    expect(safe).deep.include({ paddingTop: 59, paddingBottom: 42 })
  })

  it('leave no strip above the scorer to fill', function () {
    expect(scoringBand('#4f7938')).deep.equals({})
  })

  it('have no pull of the page to contain', async function () {
    const overscroll = watchOverscroll()
    let drawn = 0
    function Page(): null {
      usePullContained(true)
      drawn++
      return null
    }
    try {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Page />)
      })
      expect(drawn).equals(1)
      expect(overscroll.writes).deep.equals([])
    } finally {
      overscroll.restore()
    }
  })
})
