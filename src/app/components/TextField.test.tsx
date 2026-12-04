import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { find, mount, unmount } from '../../test/gameFormDom'
import { TextField } from './TextField'

const input = (): HTMLInputElement => document.querySelector('input')!

describe('the text field while it is typed into', function () {
  afterEach(unmount)

  it('keeps its size and its views as the first key lands, so iOS drops no keys', async function () {
    await mount(
      <TextField label="E-mail address" value="" onChangeText={() => {}} />
    )
    const emptyPadding = getComputedStyle(input()).paddingRight
    const emptyClear = find('Clear E-mail address')
    expect(emptyClear, 'the Clear button is mounted while empty').not.equals(
      undefined
    )
    await unmount()
    await mount(
      <TextField label="E-mail address" value="j" onChangeText={() => {}} />
    )
    expect(getComputedStyle(input()).paddingRight).equals(emptyPadding)
    expect(find('Clear E-mail address')).not.equals(undefined)
  })

  it('hides the Clear button from sight, touch and assistive tech while empty', async function () {
    await mount(
      <TextField label="E-mail address" value="" onChangeText={() => {}} />
    )
    const clear = find('Clear E-mail address')!
    expect(clear.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(clear).opacity).equals('0')
    expect(getComputedStyle(clear).pointerEvents).equals('none')
  })

  it('shows and clears with it once there is text', async function () {
    let changed: string | undefined
    await mount(
      <TextField
        label="E-mail address"
        value="jose@example.com"
        onChangeText={text => {
          changed = text
        }}
      />
    )
    const clear = find('Clear E-mail address')!
    expect(clear.getAttribute('aria-hidden')).not.equals('true')
    expect(getComputedStyle(clear).opacity).not.equals('0')
    clear.click()
    expect(changed).equals('')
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
