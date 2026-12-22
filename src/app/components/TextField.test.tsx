import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'

import { fill, find, mount, unmount } from '../../test/gameFormDom'
import { TextField } from './TextField'

const input = (): HTMLInputElement => document.querySelector('input')!
/** The views beside the input: its Clear, while there is one. */
const besideInput = (): Element[] =>
  [...input().parentElement!.children].filter(node => node !== input())

/**
 * What the field gives the platform's text input. The web draws no
 * accessibilityHint, so it is read from React rather than from the page.
 */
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
    expect(besideInput(), 'emptied, the Clear is gone').deep.equals([])
    expect(document.activeElement, 'focus back in the field').equals(input())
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
    // Leaving the field and coming back is focus from outside again.
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('button[type="button"]')!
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

  it('tells a screen reader in words that it is read only, on Android', async function () {
    Platform.OS = 'android'
    await mount(locked('username'))
    expect(inputProps().accessibilityHint).equals('Read only')
    // Android turns a disabled state into a disabled input.
    expect(inputProps()).not.to.have.property('accessibilityState')
    await unmount()
    // A disabled input is already announced as one.
    await mount(locked('email'))
    expect(inputProps().accessibilityHint).equals(undefined)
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
})
