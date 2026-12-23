import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'

import {
  borderInkOf,
  cssColor,
  eachFrame,
  expectEased,
  inkOf
} from '../../test/easedColors'
import { copyOf } from '../../test/fadingCopy'
import { installFrameClock } from '../../test/frameClock'
import {
  fill,
  find,
  layOutAll,
  mount,
  redraw,
  settle,
  unmount
} from '../../test/gameFormDom'
import { getTheme } from '../theme/ThemeContext'
import { TextField } from './TextField'
import { SharedMotionPreference } from './useMotionPreference'

const input = (): HTMLInputElement => document.querySelector('input')!
/** The views beside the input: its Clear, while there is one. */
const besideInput = (): Element[] =>
  [...input().parentElement!.children].filter(node => node !== input())

/** What the field gives the platform's text input, read from React. */
const inputProps = (): Record<string, unknown> => {
  const node = input() as unknown as Record<string, any>
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'))
  let fiber = node[key!]
  while (fiber != null && fiber.memoizedProps?.onChangeText == null)
    fiber = fiber.return
  expect(fiber, 'the text input').not.equals(null)
  return fiber.memoizedProps
}

/** The input's styling, as a layout would size the field by it. */
const geometry = (): {
  inputClass: string
  inputStyle: string | null
  paddingRight: string
} => ({
  inputClass: input().className,
  inputStyle: input().getAttribute('style'),
  paddingRight: getComputedStyle(input()).paddingRight
})

/** A field that holds what is typed into it, as a form's state does. */
function Typed({
  initial = '',
  onFocus
}: {
  initial?: string
  onFocus?: () => void
}): React.ReactElement {
  const [value, setValue] = useState(initial)
  return (
    <>
      <TextField
        label="E-mail address"
        value={value}
        onChangeText={setValue}
        onFocus={onFocus}
      />
      <button type="button" data-testid="elsewhere">
        Elsewhere
      </button>
    </>
  )
}

describe('the text field while it is typed into', function () {
  afterEach(unmount)

  it('keeps its size and the caret as the first key lands, and after Clear', async function () {
    await mount(<Typed />)
    const typing = input()
    // Focused, as it is when typed into: focus draws its own border.
    await act(async () => {
      typing.focus()
    })
    // Its border's colour is part of what is compared: let it settle.
    await settle(250)
    const empty = geometry()
    await fill('E-mail address', 'j')
    expect(input()).equals(typing)
    expect(find('Clear E-mail address'), 'Clear once there is text').not.equals(
      undefined
    )
    expect(geometry()).deep.equals(empty)
    expect(document.activeElement).equals(typing)
    expect(typing.value).equals('j')
    await act(async () => {
      find('Clear E-mail address')!.click()
    })
    expect(input()).equals(typing)
    expect(typing.value).equals('')
    expect(geometry()).deep.equals(empty)
  })

  it('stands a Clear drawn with the field, and fades one in with the first key and out when cleared', async function () {
    await mount(<Typed initial="ada@example.test" />)
    expect(copyOf(find('Clear E-mail address')!).opacity).equals(1)
    await unmount()
    await mount(<Typed />)
    await fill('E-mail address', 'a')
    await settle(250)
    expect(copyOf(find('Clear E-mail address')!).opacity).equals(1)
    await act(async () => {
      find('Clear E-mail address')!.click()
    })
    // Going, it is out of reach, and then out of the page.
    const going = find('Clear E-mail address')
    if (going != null)
      expect(going.closest('[aria-hidden="true"]')).not.equals(null)
    await settle(250)
    expect(find('Clear E-mail address')).equals(undefined)
  })

  it('has no Clear in the page while empty, hidden or otherwise', async function () {
    await mount(
      <TextField label="E-mail address" value="" onChangeText={() => {}} />
    )
    expect(besideInput(), 'nothing beside the input').deep.equals([])
    expect(find('Clear E-mail address')).equals(undefined)
    expect(document.querySelector('[aria-hidden="true"]')).equals(null)
  })

  it('shows a working Clear once there is text, and keeps focus in the field after it', async function () {
    await mount(<Typed initial="jose@example.com" />)
    const clear = find('Clear E-mail address')!
    expect(clear.getAttribute('aria-hidden')).not.equals('true')
    expect(clear.getAttribute('tabindex')).not.equals('-1')
    // Reached from the keyboard and pressed.
    await act(async () => {
      clear.focus()
    })
    expect(document.activeElement).equals(clear)
    await act(async () => {
      clear.click()
    })
    expect(input().value).equals('')
    expect(document.activeElement, 'focus back in the field').equals(input())
    await settle(250)
    expect(besideInput(), 'emptied, the Clear is gone').deep.equals([])
  })

  it('treats the field and its Clear as one for focus: the caller hears only focus coming from outside', async function () {
    let focuses = 0
    await mount(
      <Typed
        onFocus={() => {
          focuses++
        }}
      />
    )
    await act(async () => {
      input().focus()
    })
    expect(focuses, 'focus entering the field').equals(1)
    // A mouse on Clear: the press never takes focus from the field.
    await fill('E-mail address', 'abc')
    const mouse = find('Clear E-mail address')!
    const down = new document.defaultView!.MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true
    })
    await act(async () => {
      mouse.dispatchEvent(down)
    })
    expect(down.defaultPrevented, 'mousedown keeps focus').equals(true)
    expect(document.activeElement).equals(input())
    await act(async () => {
      mouse.click()
    })
    expect(input().value).equals('')
    expect(document.activeElement).equals(input())
    expect(focuses, 'no onFocus for a mouse Clear').equals(1)
    // The keyboard on Clear: focus goes to Clear and back to the field.
    await fill('E-mail address', 'abc')
    const key = find('Clear E-mail address')!
    await act(async () => {
      key.focus()
    })
    await act(async () => {
      key.click()
    })
    expect(input().value).equals('')
    expect(document.activeElement).equals(input())
    expect(focuses, 'no onFocus for a keyboard Clear').equals(1)
    // Leaving the field, once its Clear has faded away, and coming back is
    // focus from outside again.
    await settle(250)
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="elsewhere"]')!
        .focus()
    })
    await act(async () => {
      input().focus()
    })
    expect(focuses, 'focus entering again').equals(2)
  })

  it('puts its test id on the input, where a form test taps it', async function () {
    await mount(
      <TextField
        label="Password"
        value=""
        onChangeText={() => {}}
        testID="sign-in-password"
      />
    )
    expect(
      document.querySelector('[data-testid="sign-in-password"]'),
      'the input carries the id'
    ).equals(input())
  })

  it('leaves the submit key to the platform, which ends the editing, unless told otherwise', async function () {
    const field = (
      submitBehavior?: 'submit' | 'blurAndSubmit'
    ): React.ReactElement => (
      <TextField
        label="E-mail address"
        value=""
        onChangeText={() => {}}
        onSubmitEditing={() => {}}
        submitBehavior={submitBehavior}
      />
    )
    await mount(<Typed />)
    expect(inputProps().submitBehavior, 'a plain field').equals(undefined)
    await unmount()
    await mount(field())
    expect(inputProps().submitBehavior, 'one that submits').equals(undefined)
    for (const told of ['submit', 'blurAndSubmit'] as const) {
      await unmount()
      await mount(field(told))
      expect(inputProps().submitBehavior).equals(told)
    }
  })

  it('has no Clear button at all when locked', async function () {
    await mount(
      <TextField
        label="E-mail address"
        value="jose@example.com"
        locked
        onChangeText={() => {}}
      />
    )
    expect(find('Clear E-mail address')).equals(undefined)
  })
})

describe('the text field as it locks and unlocks', function () {
  afterEach(unmount)

  it('goes dashed and names a solid border again, its text colour eased, on the same input', async function () {
    const field = (locked: boolean): React.ReactElement => (
      <TextField
        label="Venue"
        value="Riverside Park"
        locked={locked}
        onChangeText={() => {}}
      />
    )
    const theme = getTheme()
    const [open, shut] = [theme.inputTextColor, theme.secondaryTextColor].map(
      cssColor
    )
    const editable = {
      border: 'solid',
      width: '1px',
      padding: `${theme.rem(2.5)}px`
    }
    const readOnly = {
      border: 'dashed',
      width: '1px',
      padding: `${theme.rem(theme.spaceMdRem)}px`
    }
    /** The border style is the one the field names itself. */
    const look = (): typeof editable => ({
      border: input().style.borderTopStyle,
      width: getComputedStyle(input()).borderTopWidth,
      padding: getComputedStyle(input()).paddingRight
    })
    await mount(field(false))
    const node = input()
    expect(look()).deep.equals(editable)
    expect(inkOf(node)).equals(open)
    const clock = installFrameClock(performance.now())
    try {
      for (const [locked, looks, from, to] of [
        [true, readOnly, open, shut],
        [false, editable, shut, open]
      ] as const) {
        await redraw(field(locked))
        expect(look()).deep.equals(looks)
        // Not in the frame that turned it.
        expect(inkOf(node)).equals(from)
        expectEased(await eachFrame(clock, 20, () => inkOf(node)), from, to)
        expect(look()).deep.equals(looks)
        expect(input()).equals(node)
      }
    } finally {
      clock.restore()
    }
  })
})

describe('the text field’s border as it takes focus', function () {
  afterEach(unmount)

  const theme = getTheme()
  const [plain, focus] = [
    theme.inputBorderColor,
    theme.inputFocusBorderColor
  ].map(cssColor)
  const width = (): string => getComputedStyle(input()).borderTopWidth

  for (const locked of [false, true])
    it(`eases to the focus colour and back${locked ? ', dashed while it is locked' : ''}, its width changing at once`, async function () {
      const style = locked ? 'dashed' : 'solid'
      await mount(
        <TextField
          label="Venue"
          value="Riverside Park"
          locked={locked}
          onChangeText={() => {}}
        />
      )
      expect(borderInkOf(input())).equals(plain)
      expect(width()).equals('1px')
      const clock = installFrameClock(performance.now())
      try {
        for (const [focused, points, from, to] of [
          [true, '2px', plain, focus],
          [false, '1px', focus, plain]
        ] as const) {
          await act(async () => {
            if (focused) input().focus()
            else input().blur()
          })
          expect(width()).equals(points)
          // Not in the frame that turned it.
          expect(borderInkOf(input())).equals(from)
          const seen = await eachFrame(clock, 20, () => [
            borderInkOf(input()),
            width(),
            input().style.borderTopStyle
          ])
          expectEased(
            seen.map(([color]) => color),
            from,
            to
          )
          for (const [, wide, drawn] of seen)
            expect([wide, drawn]).deep.equals([points, style])
        }
      } finally {
        clock.restore()
      }
    })
})

describe('the text field’s error', function () {
  afterEach(unmount)

  const LONG = 'That name is too long.'
  const DASH = 'That name has a dash in it.'
  const theme = getTheme()
  const [plain, focus, danger] = [
    theme.inputBorderColor,
    theme.inputFocusBorderColor,
    theme.dangerColor
  ].map(cssColor)

  /** With motion on, whatever the test page prefers. */
  const field = (
    error?: string,
    { announced }: { announced?: true } = {}
  ): React.ReactElement => (
    <SharedMotionPreference.Provider value={false}>
      <TextField
        label="Camera name"
        value="Home"
        error={error}
        announceError={announced}
        onChangeText={() => {}}
      />
    </SharedMotionPreference.Provider>
  )
  /** The lines that say `words`, leaving ones included. */
  const lines = (words: string): HTMLElement[] =>
    [...document.querySelectorAll<HTMLElement>('div')].filter(
      node => node.children.length === 0 && node.textContent === words
    )
  const hidden = (node: Element): boolean =>
    node.closest('[aria-hidden="true"]') != null
  /** How much of `node` shows through all it is drawn in. */
  const shade = (node: Element): number => {
    let product = 1
    for (let at: Element | null = node; at != null; at = at.parentElement) {
      const { opacity } = getComputedStyle(at)
      if (opacity !== '') product *= Number(opacity)
    }
    return product
  }
  /** What the field draws under its label and its input. */
  const under = (): Element[] =>
    [...input().parentElement!.parentElement!.children].slice(2)

  it('eases the border to the error colour and back, over focus as well', async function () {
    await mount(field())
    const clock = installFrameClock(performance.now())
    const read = (): string => borderInkOf(input())
    const turn = async (
      error: string | undefined,
      from: string,
      to: string
    ): Promise<void> => {
      await redraw(field(error))
      // Not in the frame that turned it.
      expect(read()).equals(from)
      expectEased(await eachFrame(clock, 20, read), from, to)
    }
    try {
      await turn(LONG, plain, danger)
      await turn(undefined, danger, plain)
      await act(async () => {
        input().focus()
      })
      await eachFrame(clock, 20, read)
      await turn(LONG, focus, danger)
      expect(getComputedStyle(input()).borderTopWidth).equals('2px')
      await turn(undefined, danger, focus)
    } finally {
      clock.restore()
    }
  })

  it('draws nothing for an error it has never had', async function () {
    await mount(field())
    expect(under()).deep.equals([])
  })

  it('fades its line in, and keeps its words, out of reach, while it leaves', async function () {
    await mount(field())
    await redraw(field(LONG))
    const [line] = lines(LONG)
    expect(shade(line), 'not whole at once').lessThan(1)
    expect(hidden(line)).equals(false)
    expect(line.getAttribute('role')).equals(null)
    expect(line.getAttribute('aria-live')).equals(null)
    // jsdom lays nothing out: tell the line how tall it is.
    await layOutAll(20)
    await settle(400)
    expect(shade(line)).equals(1)

    await redraw(field())
    expect(lines(LONG)).deep.equals([line])
    expect(hidden(line)).equals(true)
    expect(line.closest('[inert]')).not.equals(null)
    await settle(400)
    expect(lines(LONG)).deep.equals([])
    expect(under()).deep.equals([])
  })

  it('is an alert when its caller announces it, out of a reader’s reach as it leaves', async function () {
    await mount(field(undefined, { announced: true }))
    await redraw(field(LONG, { announced: true }))
    const [line] = lines(LONG)
    expect(line.getAttribute('role')).equals('alert')
    expect(hidden(line)).equals(false)
    await layOutAll(20)
    await settle(400)

    await redraw(field(undefined, { announced: true }))
    expect(lines(LONG)).deep.equals([line])
    expect(hidden(line)).equals(true)
    await settle(400)
    expect(under()).deep.equals([])
  })

  it('gives one message’s place to the next, only the current one within a reader’s reach', async function () {
    await mount(field(LONG))
    await layOutAll(20)
    await redraw(field(DASH))
    const [[before], [after]] = [lines(LONG), lines(DASH)]
    expect(hidden(before)).equals(true)
    expect(hidden(after)).equals(false)
    expect(shade(after), 'not whole at once').lessThan(1)
    await settle(400)
    expect(lines(LONG)).deep.equals([])
    expect(lines(DASH)).deep.equals([after])
    expect(shade(after)).equals(1)
  })

  it('stands with an error it is first drawn with', async function () {
    // No frame is drawn but by hand: this is what the first render drew.
    const clock = installFrameClock(performance.now())
    try {
      await mount(field(LONG))
      const [line] = lines(LONG)
      const look = (): unknown[] => [
        shade(line),
        hidden(line),
        borderInkOf(input())
      ]
      expect(look()).deep.equals([1, false, danger])
      for (const seen of await eachFrame(clock, 20, look))
        expect(seen).deep.equals([1, false, danger])
    } finally {
      clock.restore()
    }
  })
})

describe('the text field’s error, said by a screen reader', function () {
  const os = Platform.OS
  const info = AccessibilityInfo as unknown as Record<string, unknown>
  const announce = info.announceForAccessibilityWithOptions
  /** What was handed to the screen reader to say, and how. */
  let said: Array<{ text: string; options: object }> = []

  beforeEach(function () {
    said = []
    info.announceForAccessibilityWithOptions = (
      text: string,
      options: object
    ) => {
      said.push({ text, options })
    }
  })
  afterEach(async function () {
    await unmount()
    Platform.OS = os
    info.announceForAccessibilityWithOptions = announce
  })

  const TAKEN = 'That name is taken.'
  const LONG = 'That name is too long.'
  const field = (
    error?: string,
    { announced = true, value = 'Home' } = {}
  ): React.ReactElement => (
    <TextField
      label="Name"
      value={value}
      error={error}
      announceError={announced}
      onChangeText={() => {}}
    />
  )
  /** The line that says `words`: its role, and how a live region says it. */
  const line = (words: string): Array<string | null> => {
    const node = [...document.querySelectorAll('div')].find(
      ({ children, textContent }) =>
        children.length === 0 && textContent === words
    )!
    return [node.getAttribute('role'), node.getAttribute('aria-live')]
  }

  it('is announced on an iPhone once each time an error comes', async function () {
    Platform.OS = 'ios'
    const words = (): string[] => said.map(({ text }) => text)
    await mount(field())
    expect(said).deep.equals([])

    await redraw(field(TAKEN))
    // After what the reader is saying, such as the button just pressed.
    expect(said).deep.equals([
      { text: TAKEN, options: { queue: true, priority: 'low' } }
    ])
    expect(line(TAKEN)).deep.equals(['alert', null])
    await redraw(field(TAKEN))
    await redraw(field(TAKEN, { value: 'Away' }))
    expect(words(), 'drawn again').deep.equals([TAKEN])

    await redraw(field(LONG))
    expect(words(), 'another error').deep.equals([TAKEN, LONG])
    await redraw(field())
    expect(words(), 'the error gone').deep.equals([TAKEN, LONG])
    await redraw(field(LONG))
    expect(words(), 'refused again').deep.equals([TAKEN, LONG, LONG])
  })

  it('is a polite live region on Android, which announces nothing besides', async function () {
    Platform.OS = 'android'
    await mount(field())
    await redraw(field(TAKEN))
    expect(line(TAKEN)).deep.equals(['alert', 'polite'])
    expect(said).deep.equals([])
  })

  it('stays an alert alone in a browser', async function () {
    await mount(field())
    await redraw(field(TAKEN))
    expect(line(TAKEN)).deep.equals(['alert', null])
    expect(said).deep.equals([])
  })

  for (const phone of ['ios', 'android'] as const)
    it(`is silent on ${phone} when its caller does not announce it`, async function () {
      Platform.OS = phone
      await mount(field(undefined, { announced: false }))
      await redraw(field(TAKEN, { announced: false }))
      expect(line(TAKEN)).deep.equals([null, null])
      expect(said).deep.equals([])
    })
})

describe('a locked username', function () {
  const os = Platform.OS
  afterEach(async function () {
    Platform.OS = os
    await unmount()
  })
  const locked = (autoComplete: 'username' | 'email'): React.ReactElement => (
    <TextField
      label="Account email"
      value="jose@example.com"
      autoComplete={autoComplete}
      locked
      onChangeText={() => {}}
    />
  )

  it('is read-only on iOS and the web', async function () {
    for (const platform of ['ios', 'web'] as const) {
      Platform.OS = platform
      await mount(locked('username'))
      expect(input().readOnly, platform).equals(true)
      await unmount()
    }
  })

  it('stays an enabled input on Android, for its autofill hint, and keeps its text', async function () {
    Platform.OS = 'android'
    await mount(locked('username'))
    expect(input().readOnly).equals(false)
    expect(input().disabled).equals(false)
    expect(find('Clear Account email')).equals(undefined)
    await fill('Account email', 'someone@else.example')
    expect(input().value).equals('jose@example.com')
  })

  it('keeps touches from the input on Android by the view around it', async function () {
    Platform.OS = 'android'
    await mount(locked('username'))
    const around = input().parentElement!
    expect(around.children).has.length(1)
    expect(getComputedStyle(around).pointerEvents).equals('none')
    await unmount()
    // Any other field has no such view.
    await mount(locked('email'))
    expect(getComputedStyle(input().parentElement!).pointerEvents).not.equals(
      'none'
    )
  })

  it('carries no disabled state on Android, which would disable the input', async function () {
    Platform.OS = 'android'
    await mount(locked('username'))
    expect(inputProps()).not.to.have.property('accessibilityState')
  })

  it('is not drawn as the field being typed in when it takes focus, on Android', async function () {
    Platform.OS = 'android'
    await mount(locked('username'))
    const before = geometry()
    await act(async () => {
      input().focus()
    })
    expect(document.activeElement).equals(input())
    expect(geometry()).deep.equals(before)
    await unmount()
    // A field that can be typed in is.
    await mount(<Typed initial="jose@example.com" />)
    const editable = geometry()
    await act(async () => {
      input().focus()
    })
    expect(geometry()).not.deep.equals(editable)
  })

  it('is disabled on Android as any other locked field', async function () {
    Platform.OS = 'android'
    await mount(locked('email'))
    expect(input().readOnly).equals(true)
  })
})

describe("a screen reader's Clear on the web", function () {
  afterEach(unmount)

  it('puts focus in the emptied field, and the caller hears it once, empty', async function () {
    const heard: string[] = []
    await mount(
      <Typed
        initial="jose@example.com"
        onFocus={() => {
          heard.push(input().value)
        }}
      />
    )
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="elsewhere"]')!
        .focus()
    })
    // A press from the reader's cursor: a click with no pointer (detail 0),
    // while focus is outside the field.
    await act(async () => {
      find('Clear E-mail address')!.dispatchEvent(
        new document.defaultView!.MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          detail: 0
        })
      )
    })
    expect(input().value).equals('')
    expect(document.activeElement).equals(input())
    expect(heard, 'onFocus once, on the empty field').deep.equals([''])
  })

  it('leaves focus where it is for a pointer press from outside the field', async function () {
    await mount(<Typed initial="jose@example.com" />)
    const elsewhere = document.querySelector<HTMLButtonElement>(
      '[data-testid="elsewhere"]'
    )!
    await act(async () => {
      elsewhere.focus()
    })
    await act(async () => {
      find('Clear E-mail address')!.dispatchEvent(
        new document.defaultView!.MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          detail: 1
        })
      )
    })
    expect(input().value).equals('')
    expect(document.activeElement).equals(elsewhere)
  })
})

describe('the text field on a phone', function () {
  afterEach(unmount)

  /** Runs `body` as a phone would, with the screen reader's event recorded. */
  async function asPhone(
    body: (
      sent: Array<{ node: unknown; event: string; value: string }>
    ) => Promise<void>,
    { reader = true }: { reader?: boolean } = {}
  ): Promise<void> {
    const os = Platform.OS
    const info = AccessibilityInfo as unknown as Record<string, unknown>
    const send = info.sendAccessibilityEvent
    const readerOn = info.isScreenReaderEnabled
    const listen = info.addEventListener
    info.isScreenReaderEnabled = async () => await Promise.resolve(reader)
    info.addEventListener = (event: string, heard: (on: boolean) => void) => {
      if (event === 'screenReaderChanged') readerChanged = heard
      return {
        remove: () => {
          if (readerChanged === heard) readerChanged = undefined
        }
      }
    }
    const sent: Array<{ node: unknown; event: string; value: string }> = []
    Platform.OS = 'ios'
    // With what the field held when the reader was moved to it.
    info.sendAccessibilityEvent = (node: unknown, event: string) => {
      sent.push({ node, event, value: (node as HTMLInputElement).value })
    }
    try {
      await body(sent)
    } finally {
      Platform.OS = os
      info.sendAccessibilityEvent = send
      info.isScreenReaderEnabled = readerOn
      info.addEventListener = listen
      readerChanged = undefined
    }
  }

  /** The screen reader's on/off listener the field subscribed, while it is. */
  let readerChanged: ((on: boolean) => void) | undefined

  /** A turn of the event loop, which a phone's blur waits before it counts. */
  const nextTurn = async (): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
  }

  it('moves a screen reader to the field after Clear, without focusing it', async function () {
    await asPhone(async sent => {
      await mount(<Typed initial="jose@example.com" />)
      let focusCalls = 0
      const typing = input()
      const focus = typing.focus.bind(typing)
      typing.focus = () => {
        focusCalls++
        focus()
      }
      await act(async () => {
        find('Clear E-mail address')!.click()
      })
      expect(typing.value).equals('')
      // Once the field is empty, so the reader reads it empty.
      expect(sent).deep.equals([{ node: typing, event: 'focus', value: '' }])
      expect(focusCalls, 'no keyboard raised').equals(0)
    })
  })

  it('sends nothing to accessibility services when no screen reader is on', async function () {
    await asPhone(
      async sent => {
        await mount(<Typed initial="jose@example.com" />)
        await act(async () => {
          find('Clear E-mail address')!.click()
        })
        expect(input().value).equals('')
        expect(sent).deep.equals([])
      },
      { reader: false }
    )
  })

  it('moves a screen reader that was switched on after the field opened', async function () {
    await asPhone(
      async sent => {
        await mount(<Typed initial="jose@example.com" />)
        expect(readerChanged, 'listening for the screen reader').not.equals(
          undefined
        )
        await act(async () => {
          readerChanged!(true)
        })
        await act(async () => {
          find('Clear E-mail address')!.click()
        })
        expect(sent).deep.equals([{ node: input(), event: 'focus', value: '' }])
      },
      { reader: false }
    )
  })

  it('leaves a screen reader where it is when the caller keeps its text', async function () {
    await asPhone(async sent => {
      await mount(
        <TextField
          label="E-mail address"
          value="jose@example.com"
          onChangeText={() => {}}
        />
      )
      await act(async () => {
        find('Clear E-mail address')!.click()
      })
      expect(input().value).equals('jose@example.com')
      expect(sent).deep.equals([])
    })
  })

  it('hears focus moving between the field and its Clear as staying, and leaving as leaving', async function () {
    await asPhone(async () => {
      let focuses = 0
      await mount(
        <Typed
          initial="jose@example.com"
          onFocus={() => {
            focuses++
          }}
        />
      )
      await act(async () => {
        input().focus()
      })
      expect(focuses).equals(1)
      // To Clear and back in the same turn: still the field.
      await act(async () => {
        find('Clear E-mail address')!.focus()
      })
      await act(async () => {
        input().focus()
      })
      expect(focuses, 'moving inside the field').equals(1)
      // Away for a turn, then back: focus from outside again.
      await act(async () => {
        input().blur()
      })
      await nextTurn()
      await act(async () => {
        input().focus()
      })
      expect(focuses, 'focus entering again').equals(2)
    })
  })
})

describe('the text field when its value changes without Clear', function () {
  afterEach(unmount)

  /** What the parent sets the field to, as a form's reset does. */
  let setHeld: (value: string) => void = () => {}
  /** A field whose value its parent sets, which refuses an emptied field. */
  function Held(props: {
    initial: string
    onFocus?: () => void
  }): React.ReactElement {
    const [value, setValue] = useState(props.initial)
    setHeld = setValue
    return (
      <>
        <TextField
          label="E-mail address"
          value={value}
          onChangeText={() => {}}
          onFocus={props.onFocus}
        />
        <button type="button" data-testid="elsewhere">
          Elsewhere
        </button>
      </>
    )
  }
  const elsewhere = (): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>('[data-testid="elsewhere"]')!

  it('hears focus from outside after its Clear went with focus on it', async function () {
    let focuses = 0
    await mount(
      <Held
        initial="jose@example.com"
        onFocus={() => {
          focuses++
        }}
      />
    )
    await act(async () => {
      find('Clear E-mail address')!.focus()
    })
    // The parent empties the field while Clear has focus: Clear goes.
    await act(async () => {
      setHeld('')
    })
    await act(async () => {
      elsewhere().focus()
    })
    await act(async () => {
      input().focus()
    })
    expect(focuses, 'focus from outside').equals(1)
  })

  it('hears focus that reaches the field from outside by way of its Clear', async function () {
    let focuses = 0
    await mount(
      <Held
        initial="jose@example.com"
        onFocus={() => {
          focuses++
        }}
      />
    )
    // Shift+Tab from the next control: Clear first, then the input.
    await act(async () => {
      elsewhere().focus()
    })
    await act(async () => {
      find('Clear E-mail address')!.focus()
    })
    await act(async () => {
      input().focus()
    })
    expect(focuses, 'focus from outside, by way of Clear').equals(1)
    // And on into the field and back to Clear: still the field.
    await act(async () => {
      find('Clear E-mail address')!.focus()
    })
    await act(async () => {
      input().focus()
    })
    expect(focuses).equals(1)
  })

  it('forgets a Clear its caller refused, so a later empty field takes no focus', async function () {
    // The caller keeps its text: Clear's '' is refused.
    await mount(<Held initial="jose@example.com" />)
    const clear = find('Clear E-mail address')!
    await act(async () => {
      clear.focus()
    })
    await act(async () => {
      clear.click()
    })
    await act(async () => {
      elsewhere().focus()
    })
    // Later emptied some other way: focus stays where it is.
    await act(async () => {
      setHeld('')
    })
    expect(document.activeElement).equals(elsewhere())
  })
})

describe("the text field's input ref", function () {
  afterEach(unmount)

  it('gives a callback ref its cleanup, and an object ref null, when it goes', async function () {
    const calls: Array<string | null> = []
    await mount(
      <TextField
        label="E-mail address"
        value=""
        onChangeText={() => {}}
        inputRef={node => {
          calls.push(node == null ? null : 'node')
          return () => {
            calls.push('cleanup')
          }
        }}
      />
    )
    expect(calls).deep.equals(['node'])
    await unmount()
    expect(calls).deep.equals(['node', 'cleanup'])
    const held: { current: unknown } = { current: undefined }
    await mount(
      <TextField
        label="E-mail address"
        value=""
        onChangeText={() => {}}
        inputRef={held as React.RefObject<never>}
      />
    )
    expect(held.current).equals(input())
    await unmount()
    expect(held.current).equals(null)
  })

  it('gives the input to a ref that takes another’s place, and lets go of the one before', async function () {
    const field = (inputRef: React.Ref<never>): React.ReactElement => (
      <TextField
        label="E-mail address"
        value=""
        onChangeText={() => {}}
        inputRef={inputRef}
      />
    )
    const calls: unknown[] = []
    const plain = (node: unknown): void => {
      calls.push(node)
    }
    const held: { current: unknown } = { current: undefined }
    await mount(field(plain))
    const node = input()
    expect(calls).deep.equals([node])
    // Drawn again with the same ref, it is told nothing.
    await redraw(field(plain))
    expect(calls).deep.equals([node])
    await redraw(field(held as React.RefObject<never>))
    expect(calls).deep.equals([node, null])
    expect(held.current).equals(node)
    await redraw(field(plain))
    expect(held.current).equals(null)
    expect(calls).deep.equals([node, null, node])
    expect(input()).equals(node)
  })
})
