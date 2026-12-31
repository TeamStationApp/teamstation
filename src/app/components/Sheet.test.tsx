import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform, Text } from 'react-native'

import {
  mount,
  preferMotion,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { HeldSheet } from '../scoring/useHeldSheet'
import {
  createModalPresence,
  type ModalPresence,
  ModalPresenceProvider
} from './modalPresence'
import { Sheet } from './Sheet'

describe('a held sheet from the bottom of the screen', function () {
  let restore: () => void
  afterEach(async function () {
    await unmount()
    restore()
  })

  it('slides in and out', async function () {
    restore = preferMotion(false)
    const presence = createModalPresence(1000)
    let show: (visible: boolean) => void = () => undefined
    function Page(): React.ReactElement {
      const [visible, setVisible] = React.useState(true)
      show = setVisible
      return (
        <ModalPresenceProvider presence={presence}>
          <HeldSheet>
            {visible && (
              <Sheet
                closeLabel="Close"
                testID="sheet"
                onClose={() => undefined}
              >
                <Text>Pick one</Text>
              </Sheet>
            )}
          </HeldSheet>
        </ModalPresenceProvider>
      )
    }
    await mount(<Page />)
    const sheet = (): HTMLElement | null =>
      document.querySelector('[data-testid="sheet"]')
    /** The look of each view around the sheet, itself included. */
    const looks = (): CSSStyleDeclaration[] => {
      const found: CSSStyleDeclaration[] = []
      for (let at = sheet(); at != null; at = at.parentElement)
        found.push(getComputedStyle(at))
      return found
    }
    const slid = (): boolean =>
      looks().some(look => look.transform.includes('translateY'))
    expect(slid(), 'on its way in').equals(true)
    expect(looks().some(look => look.animationName !== '')).equals(true)
    await act(async () => {
      show(false)
    })
    expect(sheet(), 'drawn as it goes').not.equals(null)
    expect(slid(), 'on its way out').equals(true)
    expect(looks().some(look => look.opacity === '0')).equals(false)
    await act(async () => {
      endModalAnimations()
    })
    expect(sheet()).equals(null)
  })
})

const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!

/** The sheet itself, while it is drawn. */
function sheetNode(): HTMLElement | null {
  return document.querySelector('[data-testid="sheet"]')
}

/** How strongly the sheet is drawn, by all that it is in: 0 when it is not. */
function strength(): number {
  let at = sheetNode()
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
  for (let frame = 0; frame < 60; frame++) {
    const now = strength()
    if (now > 0 && now < 1) return true
    await settle(8)
  }
  return false
}

describe('a sheet on Android with Reduce Motion on', () => {
  let restore: () => void
  let closes = 0
  let draw: (visible: boolean | undefined) => Promise<void>
  /** A screen whose sheet `draw` shows and hides, or leaves out `visible`. */
  async function screen(presence?: ModalPresence): Promise<void> {
    closes = 0
    let show: (visible: boolean | undefined) => void = () => undefined
    function Page(): React.ReactElement {
      const [visible, setVisible] = React.useState<boolean | undefined>(false)
      const [opened, setOpened] = React.useState(false)
      show = next => {
        setVisible(next)
        setOpened(true)
      }
      return (
        <ModalPresenceProvider presence={presence}>
          {opened && (
            <Sheet
              visible={visible}
              onClose={() => {
                closes++
              }}
              closeLabel="Close"
              testID="sheet"
            >
              <Text>Members only</Text>
            </Sheet>
          )}
        </ModalPresenceProvider>
      )
    }
    await mount(<Page />)
    draw = async visible => {
      await act(async () => {
        show(visible)
      })
    }
  }
  beforeEach(() => {
    restore = preferMotion(true)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
  })
  afterEach(async () => {
    await unmount()
    Object.defineProperty(Platform, 'OS', os)
    restore()
  })

  it('fades in itself, and out before its modal goes, each time it opens', async () => {
    await screen()
    await draw(false)
    expect(text()).not.includes('Members only')
    for (let opening = 0; opening < 2; opening++) {
      await draw(true)
      expect(strength()).lessThan(0.5)
      expect(await partWay()).equals(true)
      await settle(500)
      expect(strength()).equals(1)
      await draw(false)
      expect(text()).includes('Members only')
      expect(await partWay()).equals(true)
      await settle(500)
      expect(text()).not.includes('Members only')
    }
  })

  it('fades in itself too where nothing says whether it is up', async () => {
    await screen()
    await draw(undefined)
    expect(strength()).lessThan(0.5)
    expect(await partWay()).equals(true)
    await settle(500)
    expect(strength()).equals(1)
  })

  it('takes no tap as it fades out, on itself or beside it, and takes them again once it comes back', async () => {
    await screen()
    const taps = (): string => getComputedStyle(sheetNode()!).pointerEvents
    const beside = (): void => {
      act(() => {
        document.querySelector<HTMLElement>('[aria-label="Close"]')!.click()
      })
    }
    await draw(true)
    await settle(500)
    expect(taps()).not.equals('none')
    beside()
    expect(closes).equals(1)
    await draw(false)
    expect(text()).includes('Members only')
    expect(taps()).equals('none')
    beside()
    expect(closes).equals(1)
    await draw(true)
    expect(taps()).not.equals('none')
    beside()
    expect(closes).equals(2)
  })

  it('opened again as it fades out, comes back', async () => {
    await screen()
    await draw(true)
    await settle(500)
    await draw(false)
    await settle(30)
    await draw(true)
    await settle(500)
    expect(strength()).equals(1)
  })

  it('closed while it still waits for another modal, never shows, and fades in when next opened', async () => {
    const presence = createModalPresence(0)
    await screen(presence)
    const release = presence.claim()
    await draw(true)
    await settle(300)
    expect(text()).not.includes('Members only')
    // The other goes with no frame between: this one must be gone already.
    await draw(false)
    act(() => {
      release()
    })
    expect(text()).not.includes('Members only')
    await draw(true)
    expect(strength()).lessThan(0.5)
    expect(await partWay()).equals(true)
    await settle(500)
    expect(strength()).equals(1)
  })
})
