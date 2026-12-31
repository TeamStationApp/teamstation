import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { TextInput, TextInputKeyPressEvent } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { SearchField } from './SearchField'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

async function mount(element: React.ReactElement): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

const input = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(
    '[data-testid="search-field-input"]'
  )!

async function key(name: string): Promise<KeyboardEvent> {
  const event = new window.KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true
  })
  await act(async () => {
    input().dispatchEvent(event)
  })
  return event
}

type KeyEvent = TextInputKeyPressEvent

describe('the search field', () => {
  it('F1: hands each key to its caller first, and removes the place on Backspace unless the caller prevented it', async () => {
    const keys: string[] = []
    let removed = 0
    let prevent = false
    const draw = async (value: string): Promise<void> => {
      await mount(
        <SearchField
          testID="field"
          placeholder="Search players"
          value={value}
          onChangeText={() => undefined}
          place={{
            label: 'San Diego, CA',
            onRemove: () => {
              removed++
            }
          }}
          onKeyPress={(event: KeyEvent) => {
            keys.push(event.nativeEvent.key)
            if (prevent) event.preventDefault()
          }}
        />
      )
    }
    await draw('ab')
    await key('ArrowDown')
    await key('Backspace')
    expect(keys).deep.equals(['ArrowDown', 'Backspace'])
    // Text to delete: the place stays.
    expect(removed).equals(0)
    await draw('')
    await key('Backspace')
    expect(removed).equals(1)
    prevent = true
    const event = await key('Backspace')
    expect(removed).equals(1)
    expect(event.defaultPrevented).equals(true)
    expect(keys).deep.equals([
      'ArrowDown',
      'Backspace',
      'Backspace',
      'Backspace'
    ])
  })

  it('F2: hands its input to inputRef, which focuses it, and draws as before with neither prop', async () => {
    const ref = React.createRef<React.ComponentRef<typeof TextInput>>()
    await mount(
      <SearchField
        testID="field"
        placeholder="Search players"
        value=""
        onChangeText={() => undefined}
        inputRef={ref}
      />
    )
    expect(ref.current).not.equals(null)
    expect(document.activeElement).not.equals(input())
    await act(async () => {
      ref.current!.focus()
    })
    expect(document.activeElement).equals(input())
    const withRef = document.body.innerHTML
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    let removed = 0
    await mount(
      <SearchField
        testID="field"
        placeholder="Search players"
        value=""
        onChangeText={() => undefined}
        place={{
          label: 'San Diego, CA',
          onRemove: () => {
            removed++
          }
        }}
      />
    )
    expect(input().getAttribute('aria-label')).equals('Search players')
    await key('Backspace')
    expect(removed).equals(1)
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    await mount(
      <SearchField
        testID="field"
        placeholder="Search players"
        value=""
        onChangeText={() => undefined}
      />
    )
    expect(document.body.innerHTML).equals(withRef)
  })

  it('F3: keeps its height as text is typed: its input has no padding above or below, which the room beside Clear would add to its height', async () => {
    for (const value of ['', 'Majors']) {
      await mount(
        <SearchField
          testID="field"
          placeholder="Search players"
          value={value}
          onChangeText={() => undefined}
        />
      )
      const style = getComputedStyle(input())
      expect([style.paddingTop, style.paddingBottom], value).deep.equals([
        '0px',
        '0px'
      ])
      expect(style.minHeight, value).equals('44px')
    }
  })

  it('F4: eases to faint and back as it is held, and stands there when first drawn so', async () => {
    const draw = async (disabled: boolean): Promise<void> => {
      await mount(
        <SearchField
          testID="field"
          placeholder="Search players"
          value=""
          disabled={disabled}
          onChangeText={() => undefined}
        />
      )
    }
    const opacity = (): number =>
      Number(
        getComputedStyle(
          document.querySelector<HTMLElement>('[data-testid="field"]')!
        ).opacity
      )
    const settled = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 500))
      })
    }
    await draw(false)
    await draw(true)
    expect(opacity(), 'held').greaterThan(0.5)
    await settled()
    expect(opacity()).equals(0.5)
    await draw(false)
    expect(opacity(), 'let go').lessThan(1)
    await settled()
    expect(opacity()).equals(1)
    await act(async () => root?.unmount())
    root = undefined
    await draw(true)
    expect(opacity(), 'first drawn').equals(0.5)
  })
})
