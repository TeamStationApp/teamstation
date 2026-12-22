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

type Tell = (x: number, y: number, width: number, height: number) => void

/** A field 48 points tall, `y` down the window. */
interface Field {
  y: number
  isFocused: () => boolean
  measureInWindow: (tell: Tell) => void
}

describe('keeping the field being typed in above the keyboard', function () {
  const os = Platform.OS
  // The web's Keyboard, put back after each case; it has no metrics.
  const real = Object.getOwnPropertyDescriptors(Keyboard)
  const state = TextInput.State as unknown as Record<string, unknown>
  const focusedInput = state.currentlyFocusedInput
  let listeners: Array<() => void>
  /** The keyboard's top edge, while it is up. */
  let keyboardTop: number | undefined
  let focused: Field | null
  let scrolled: Array<{ field: unknown; gap: number }>
  let page: FieldAboveKeyboard

  beforeEach(() => {
    listeners = []
    keyboardTop = undefined
    focused = null
    scrolled = []
    Platform.OS = 'android'
    Object.assign(Keyboard, {
      metrics: () =>
        keyboardTop == null ? undefined : { screenY: keyboardTop },
      addListener: (name: string, listener: () => void) => {
        expect(name).equals('keyboardDidShow')
        listeners.push(listener)
        return {
          remove: () => {
            listeners = listeners.filter(item => item !== listener)
          }
        }
      }
    })
    state.currentlyFocusedInput = () => focused
  })
  afterEach(async () => {
    await unmount()
    Platform.OS = os
    delete (Keyboard as { metrics?: unknown }).metrics
    Object.defineProperties(Keyboard, real)
    state.currentlyFocusedInput = focusedInput
  })

  function Page(): null {
    page = useFieldAboveKeyboard()
    const scroller: unknown = {
      measureInWindow: (tell: Tell) => {
        tell(0, 0, 400, 800)
      },
      scrollResponderScrollNativeHandleToKeyboard: (
        field: unknown,
        gap: number
      ) => scrolled.push({ field, gap })
    }
    page.scrollRef.current = scroller as ScrollViewInstance
    return null
  }
  function fieldAt(y: number): Field {
    const field: Field = {
      y,
      isFocused: () => focused === field,
      measureInWindow: tell => {
        tell(0, field.y, 300, 48)
      }
    }
    return field
  }
  /** Focus lands on a field of the page, which reports it. */
  function focus(field: Field): void {
    focused = field
    page.handleFieldFocus()
  }
  async function show(top: number): Promise<void> {
    keyboardTop = top
    await act(async () => {
      for (const listener of listeners) listener()
    })
  }

  it('scrolls a covered field clear of the keyboard, with room for its message', async function () {
    await mount(<Page />)
    const field = fieldAt(700)
    focus(field)
    expect(scrolled, 'no keyboard yet').deep.equals([])
    await show(500)
    expect(scrolled).to.have.length(1)
    expect(scrolled[0].field).equals(field)
    expect(scrolled[0].gap).greaterThan(16)
  })

  it('scrolls a field whose message the keyboard would cover, and leaves one in view', async function () {
    await mount(<Page />)
    focus(fieldAt(100))
    await show(500)
    expect(scrolled, 'in view').deep.equals([])
    // Its foot is at 498, clear of the keyboard; the line under it is not.
    const low = fieldAt(450)
    focus(low)
    expect(scrolled.map(({ field }) => field)).deep.equals([low])
  })

  it('stays put while the keyboard is up for a field that is not its own', async function () {
    await mount(<Page />)
    focused = fieldAt(700)
    await show(500)
    expect(scrolled, 'before any field of the page').deep.equals([])
    focus(fieldAt(100))
    focused = fieldAt(700)
    await show(480)
    expect(scrolled, 'after one').deep.equals([])
  })

  it('scrolls the field in focus again once the page has moved it under the keyboard', async function () {
    await mount(<Page />)
    const field = fieldAt(100)
    focus(field)
    await show(500)
    page.revealField()
    expect(scrolled, 'still in view').deep.equals([])
    field.y = 480
    page.revealField()
    expect(scrolled.map(entry => entry.field)).deep.equals([field])
    focused = null
    page.revealField()
    expect(scrolled, 'no longer in focus').to.have.length(1)
  })

  it('listens on Android alone, and stops with the page', async function () {
    await mount(<Page />)
    expect(listeners).to.have.length(1)
    await unmount()
    expect(listeners).deep.equals([])
    for (const other of ['ios', 'web'] as const) {
      Platform.OS = other
      await mount(<Page />)
      expect(listeners, other).deep.equals([])
      keyboardTop = 500
      focus(fieldAt(700))
      expect(scrolled, other).deep.equals([])
      await unmount()
    }
  })
})
