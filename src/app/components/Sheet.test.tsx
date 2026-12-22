import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'

import { preferMotion, settle, text } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  createModalPresence,
  type ModalPresence,
  ModalPresenceProvider
} from './modalPresence'
import { Sheet } from './Sheet'

const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!

/** How strongly the sheet is drawn, by all that it is in: 0 when it is not. */
function strength(): number {
  let at = document.querySelector<HTMLElement>('[data-testid="sheet"]')
  let all = at == null ? 0 : 1
  while (at != null) {
    const { opacity } = getComputedStyle(at)
    if (opacity !== '') all *= Number(opacity)
    at = at.parentElement
  }
  return all
}

/** Whether it is seen partly drawn, frame by frame, before the fade is over. */
async function partWay(): Promise<boolean> {
  for (let frame = 0; frame < 16; frame++) {
    const now = strength()
    if (now > 0 && now < 1) return true
    await settle(8)
  }
  return false
}

let root: Root | undefined
function sheet(visible: boolean, presence?: ModalPresence): React.ReactElement {
  return (
    <ThemeProvider>
      <ModalPresenceProvider presence={presence}>
        <Sheet
          visible={visible}
          onClose={() => undefined}
          closeLabel="Close"
          testID="sheet"
        >
          <Text>Members only</Text>
        </Sheet>
      </ModalPresenceProvider>
    </ThemeProvider>
  )
}
async function draw(visible: boolean, presence?: ModalPresence): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(sheet(visible, presence))
  })
}

describe('a sheet on Android with Reduce Motion on', () => {
  let restore: () => void = () => undefined
  afterEach(async () => {
    Object.defineProperty(Platform, 'OS', os)
    restore()
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  it('fades in itself, and out before its modal goes, each time it opens', async () => {
    restore = preferMotion(true)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
    await draw(false)
    await settle(0)
    expect(text()).not.includes('Members only')
    for (let opening = 0; opening < 2; opening++) {
      await draw(true)
      expect(strength()).lessThan(0.5)
      expect(await partWay()).equals(true)
      await settle(250)
      expect(strength()).equals(1)
      await draw(false)
      expect(text()).includes('Members only')
      expect(await partWay()).equals(true)
      await settle(250)
      expect(text()).not.includes('Members only')
    }
  })

  it('takes no tap as it fades out, and takes them again once it comes back', async () => {
    restore = preferMotion(true)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
    const taps = (): string =>
      getComputedStyle(
        document.querySelector('[data-testid="sheet"]')!.parentElement!
      ).pointerEvents
    await draw(true)
    await settle(300)
    expect(taps()).not.equals('none')
    await draw(false)
    expect(text()).includes('Members only')
    expect(taps()).equals('none')
    await draw(true)
    expect(taps()).not.equals('none')
  })

  it('opened again as it fades out, comes back', async () => {
    restore = preferMotion(true)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
    await draw(true)
    await settle(300)
    await draw(false)
    await settle(30)
    await draw(true)
    await settle(300)
    expect(strength()).equals(1)
  })

  it('closed while it still waits for another modal, never shows, and fades in when next opened', async () => {
    restore = preferMotion(true)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
    const presence = createModalPresence(0)
    const release = presence.claim()
    await draw(true, presence)
    await settle(300)
    expect(text()).not.includes('Members only')
    // The other goes with no frame between: this one must be gone already.
    act(() => {
      root!.render(sheet(false, presence))
    })
    act(() => {
      release()
    })
    expect(text()).not.includes('Members only')
    await draw(true, presence)
    expect(strength()).lessThan(0.5)
    expect(await partWay()).equals(true)
    await settle(250)
    expect(strength()).equals(1)
  })

  it('leaves the slide to the phone with motion on, wholly drawn', async () => {
    restore = preferMotion(false)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
    await draw(false)
    await settle(0)
    await draw(true)
    expect(strength()).equals(1)
  })
})
