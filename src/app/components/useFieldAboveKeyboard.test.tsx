import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import {
  Keyboard,
  Platform,
  type ScrollViewInstance,
  TextInput
} from 'react-native'

import { mount, unmount } from '../../test/gameFormDom'
import {
  type FieldAboveKeyboard,
  useFieldAboveKeyboard
} from './useFieldAboveKeyboard'

describe('keeping the field being typed in above the keyboard', function () {
  const os = Platform.OS
  const keyboard = Keyboard as unknown as Record<string, unknown>
  const listen = keyboard.addListener
  const state = TextInput.State as unknown as Record<string, unknown>
  const focusedInput = state.currentlyFocusedInput
  let heard: Map<string, (event: unknown) => void>
  let scrolls: number[]
  let page: FieldAboveKeyboard
  /** Where the focused field is in the window; null while none is focused. */
  let field: { y: number; height: number } | null
  /** Held back while a measurement is still to answer. */
  let answer: (() => void) | undefined
  let slow: boolean

  beforeEach(() => {
    heard = new Map()
    scrolls = []
    field = { y: 700, height: 48 }
    slow = false
    answer = undefined
    Platform.OS = 'android'
    keyboard.addListener = (name: string, handler: () => void) => {
      heard.set(name, handler)
      return { remove: () => heard.delete(name) }
    }
    state.currentlyFocusedInput = () =>
      field == null
        ? null
        : {
            measureInWindow: (
              tell: (x: number, y: number, w: number, h: number) => void
            ) => {
              const { y, height } = field!
              answer = () => {
                tell(0, y, 300, height)
              }
              if (!slow) answer()
            }
          }
  })
  afterEach(async () => {
    await unmount()
    Platform.OS = os
    keyboard.addListener = listen
    state.currentlyFocusedInput = focusedInput
  })

  function Page(): null {
    page = useFieldAboveKeyboard()
    const scroller: unknown = {
      scrollTo: ({ y }: { y: number }) => scrolls.push(y)
    }
    page.scrollRef.current = scroller as ScrollViewInstance
    return null
  }
  const show = async (screenY: number): Promise<void> => {
    await act(async () => {
      heard.get('keyboardDidShow')!({ endCoordinates: { screenY } })
    })
  }
  const scrollTo = (y: number): void => {
    const event: unknown = { nativeEvent: { contentOffset: { x: 0, y } } }
    page.handleScroll(event as Parameters<typeof page.handleScroll>[0])
  }

  it('scrolls a covered field clear of the keyboard, from where the page is', async function () {
    await mount(<Page />)
    scrollTo(120)
    await show(500)
    // 748 is the field's foot, 500 the keyboard's top, and the rest its room.
    expect(scrolls).to.have.length(1)
    expect(scrolls[0]).greaterThan(120 + 248)
  })

  it('leaves a field in view, and no field, where they are', async function () {
    await mount(<Page />)
    field = { y: 100, height: 48 }
    await show(500)
    field = null
    await show(480)
    expect(scrolls).deep.equals([])
  })

  it('reveals the next field when the keyboard is already up, and not once it has gone', async function () {
    await mount(<Page />)
    page.handleFieldFocus()
    expect(scrolls, 'no keyboard yet').deep.equals([])
    field = { y: 100, height: 48 }
    await show(500)
    field = { y: 480, height: 48 }
    page.handleFieldFocus()
    expect(scrolls, 'the next field').to.have.length(1)
    slow = true
    page.handleFieldFocus()
    heard.get('keyboardDidHide')!({})
    answer!()
    page.handleFieldFocus()
    expect(scrolls, 'after it went').to.have.length(1)
  })

  it('listens on Android alone, and stops with the page', async function () {
    await mount(<Page />)
    expect([...heard.keys()]).deep.equals([
      'keyboardDidShow',
      'keyboardDidHide'
    ])
    await unmount()
    expect(heard.size).equals(0)
    for (const other of ['ios', 'web'] as const) {
      Platform.OS = other
      await mount(<Page />)
      expect(heard.size, other).equals(0)
      await unmount()
    }
  })
})
