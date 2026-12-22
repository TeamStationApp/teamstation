import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { mount, unmount } from '../../test/gameFormDom'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { RadioRows } from './RadioRows'

const CHOICES = [
  { key: 'winter', label: 'Winter', accessibilityLabel: 'Winter 2027' },
  { key: 'spring', label: 'Spring' }
] as const
type Key = (typeof CHOICES)[number]['key']

let chosen: Key[]

function Host(): React.ReactElement {
  const [value, setValue] = useState<Key | undefined>()
  return (
    <RadioRows
      label="Season"
      choices={CHOICES}
      value={value}
      onChoose={key => {
        chosen.push(key)
        setValue(key)
      }}
    />
  )
}

const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="radio"]')
]
const checked = (): Array<string | null> =>
  rows().map(row => row.getAttribute('aria-checked'))

async function space(row: HTMLElement, repeat = false): Promise<boolean> {
  const event = new window.KeyboardEvent('keydown', {
    key: ' ',
    repeat,
    bubbles: true,
    cancelable: true
  })
  await act(async () => {
    row.dispatchEvent(event)
  })
  return event.defaultPrevented
}

describe('RadioRows', () => {
  afterEach(unmount)

  it('is a named group of rows, the chosen one checked', async () => {
    chosen = []
    await mount(<Host />)
    expect(
      document.querySelector('[role="radiogroup"]')!.getAttribute('aria-label')
    ).equals('Season')
    expect(rows().map(row => row.getAttribute('aria-label'))).deep.equals([
      'Winter 2027',
      'Spring'
    ])
    expect(checked()).deep.equals(['false', 'false'])
    await act(async () => {
      rows()[1].click()
    })
    expect(checked()).deep.equals(['false', 'true'])
    expect(chosen).deep.equals(['spring'])
  })

  it('chooses on Space once, taking a held key’s repeats', async () => {
    chosen = []
    await mount(<Host />)
    expect(await space(rows()[0])).equals(true)
    expect(await space(rows()[0], true)).equals(true)
    expect(chosen).deep.equals(['winter'])
  })

  it('writes its rows in the card’s own colour on a dark theme', async () => {
    chosen = []
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <Host />
      </ScopedThemeProvider>
    )
    const words = [...rows()[0].querySelectorAll<HTMLElement>('[dir="auto"]')]
    // The card's own light surface, under its dark text.
    expect(window.getComputedStyle(words[0]).color).equals('rgb(31, 36, 24)')
  })
})
