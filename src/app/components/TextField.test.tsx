import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { fill, find, mount, unmount } from '../../test/gameFormDom'
import { clearAccessibility, TextField } from './TextField'

const input = (): HTMLInputElement => document.querySelector('input')!
const disc = (): HTMLElement => input().nextElementSibling as HTMLElement

/** The input's styling, as a layout would size the field by it. */
const geometry = (): {
  inputClass: string
  inputStyle: string | null
  paddingRight: string
  views: number
} => ({
  inputClass: input().className,
  inputStyle: input().getAttribute('style'),
  paddingRight: getComputedStyle(input()).paddingRight,
  views: input().parentElement!.children.length
})

/** A field that holds what is typed into it, as a form's state does. */
function Typed({ initial = '' }: { initial?: string }): React.ReactElement {
  const [value, setValue] = useState(initial)
  return (
    <TextField label="E-mail address" value={value} onChangeText={setValue} />
  )
}

describe('the text field while it is typed into', function () {
  afterEach(unmount)

  it('keeps its size, its views and the caret as the first key lands, so iOS drops no keys', async function () {
    await mount(<Typed />)
    const typing = input()
    const button = disc()
    // Focused, as it is when typed into: focus draws its own border.
    await act(async () => {
      typing.focus()
    })
    const empty = geometry()
    expect(empty.views, 'the Clear disc is mounted while empty').equals(2)
    await fill('E-mail address', 'j')
    // The same input and the same disc element, with the Clear now live.
    expect(input()).equals(typing)
    expect(disc()).equals(button)
    expect(find('Clear E-mail address')).equals(button)
    expect(button.getAttribute('aria-hidden')).not.equals('true')
    expect(geometry()).deep.equals(empty)
    expect(document.activeElement).equals(typing)
    expect(typing.value).equals('j')
    // And back: emptied, it is the same nameless disc again.
    await fill('E-mail address', '')
    expect(input()).equals(typing)
    expect(disc()).equals(button)
    expect(find('Clear E-mail address')).equals(undefined)
    expect(geometry()).deep.equals(empty)
  })

  it('leaves no Clear in the page while empty: no name, no reach, no focus', async function () {
    await mount(
      <TextField label="E-mail address" value="" onChangeText={() => {}} />
    )
    expect(
      document.querySelector('[aria-label="Clear E-mail address"]')
    ).equals(null)
    expect(find('Clear E-mail address')).equals(undefined)
    const clear = disc()
    expect(clear.getAttribute('aria-label')).equals(null)
    expect(clear.getAttribute('aria-hidden')).equals('true')
    expect(clear.getAttribute('tabindex')).equals('-1')
    expect((clear as HTMLButtonElement).disabled).equals(true)
    expect(getComputedStyle(clear).opacity).equals('0')
    expect(getComputedStyle(clear).pointerEvents).equals('none')
  })

  it('shows and clears with it once there is text', async function () {
    await mount(<Typed initial="jose@example.com" />)
    const clear = find('Clear E-mail address')!
    expect(clear.getAttribute('aria-hidden')).not.equals('true')
    expect(clear.getAttribute('tabindex')).not.equals('-1')
    expect(getComputedStyle(clear).opacity).not.equals('0')
    expect(getComputedStyle(clear).pointerEvents).not.equals('none')
    // Reached from the keyboard and pressed.
    await act(async () => {
      clear.focus()
    })
    expect(document.activeElement).equals(clear)
    await act(async () => {
      clear.click()
    })
    expect(input().value).equals('')
    // Emptied, it is the nameless disc again, out of the tab order.
    expect(find('Clear E-mail address')).equals(undefined)
    expect(disc().getAttribute('tabindex')).equals('-1')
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

describe("the text field's Clear for VoiceOver and TalkBack", function () {
  it('names no Clear while the field is empty, and hides it from both', function () {
    const empty = clearAccessibility('E-mail address', true)
    expect(empty.accessibilityLabel).equals(undefined)
    // React Native 0.87 turns aria-hidden into accessibilityElementsHidden
    // (VoiceOver) and importantForAccessibility no-hide-descendants (TalkBack).
    expect(empty['aria-hidden']).equals(true)
  })

  it('is named for its field once there is text', function () {
    const filled = clearAccessibility('E-mail address', false)
    expect(filled.accessibilityLabel).equals('Clear E-mail address')
    // Set to false, so the first key undoes the empty field's hiding.
    expect(filled['aria-hidden']).equals(false)
  })
})
