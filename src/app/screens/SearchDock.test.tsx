import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, TextInput } from 'react-native'

import { useKeyboardControllerOwner } from '../components/keyboardControllerOwner'
import { SharedMotionPreference } from '../components/useMotionPreference'
import { ThemeProvider } from '../theme/ThemeContext'
import { dismissKeyboard, KeyboardSpacer, SearchDock } from './SearchDock'
import { SearchFieldDock } from './SearchFieldDock'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

async function mount(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(element)
  })
}

function Owner(): React.ReactElement {
  useKeyboardControllerOwner(true)
  return <Text>owned</Text>
}

describe('the Search dock with no keyboard to ride', function () {
  it('floats its pills above its field `bottom` up from the foot, and reports its size', async function () {
    const layouts: unknown[] = []
    await mount(
      <SearchDock
        bottom={96}
        gap={12}
        active
        style={{ position: 'absolute' }}
        onLayout={event => layouts.push(event)}
      >
        <Text>pills</Text>
        <Text>field</Text>
      </SearchDock>
    )
    const dock = document.querySelector<HTMLElement>(
      '[data-testid="search-dock"]'
    )!
    expect(dock.textContent).equals('pillsfield')
    expect(getComputedStyle(dock).bottom).equals('96px')
    expect(getComputedStyle(dock).position).equals('absolute')
  })

  it('makes no room for a keyboard, puts any away, and holds no keyboard controller', async function () {
    await mount(
      <>
        <KeyboardSpacer />
        <Owner />
        <TextInput accessibilityLabel="Typed" />
      </>
    )
    expect(document.body.textContent).equals('owned')
    const input = document.querySelector<HTMLElement>('[aria-label="Typed"]')!
    await act(async () => {
      input.focus()
    })
    expect(document.activeElement).equals(input)
    await act(async () => {
      dismissKeyboard()
    })
    expect(document.activeElement).not.equals(input)
  })
})

/** Has every view laid out 40 points tall, as jsdom lays out nothing. */
function laidOut(): () => void {
  const proto = window.HTMLElement.prototype
  const was = (['offsetParent', 'offsetHeight'] as const).map(
    name => [name, Object.getOwnPropertyDescriptor(proto, name)!] as const
  )
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get: () => 40
  })
  return () => {
    for (const [name, own] of was) Object.defineProperty(proto, name, own)
  }
}

describe("Search's field with its pills", function () {
  const ground = (): string =>
    getComputedStyle(
      document.querySelector('[data-testid="search-dock-ground"]')!
    ).backgroundColor
  const dock = (pills: boolean): React.ReactElement => (
    <ThemeProvider>
      <SharedMotionPreference.Provider value={false}>
        <SearchFieldDock
          bottom={0}
          active
          side={{ left: 0, right: 0 }}
          field={<TextInput accessibilityLabel="Typed" />}
          pills={pills && <Text testID="pill">Demo City</Text>}
          onHeight={() => undefined}
        />
      </SharedMotionPreference.Provider>
    </ThemeProvider>
  )
  /** In one go, so no frame of the motion passes before a check, however slow. */
  const redraw = (pills: boolean): void => {
    act(() => {
      root!.render(dock(pills))
    })
  }
  const pill = (): Element | null =>
    document.querySelector('[data-testid="pill"]')

  it('keeps its ground under pills that are going until they have gone, and its input mounted', async function () {
    const restore = laidOut()
    try {
      await mount(dock(false))
      const bare = ground()
      const input = document.querySelector('[aria-label="Typed"]')
      redraw(true)
      const under = ground()
      expect(under).not.equals(bare)
      expect(pill()!.closest('[aria-hidden="true"]')).equals(null)
      redraw(false)
      // Still drawn, over its ground, and out of assistive tech's reach.
      expect(pill()!.closest('[aria-hidden="true"]')).not.equals(null)
      expect(ground()).equals(under)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 900))
      })
      expect(pill()).equals(null)
      expect(ground()).equals(bare)
      expect(document.querySelector('[aria-label="Typed"]')).equals(input)
    } finally {
      restore()
    }
  })
})
