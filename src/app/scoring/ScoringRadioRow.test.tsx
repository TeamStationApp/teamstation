import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { ThemeProvider } from '../theme/ThemeContext'
import { ScoringRadioRow } from './ScoringRadioRow'

let root: Root | undefined
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

describe('a scoring picker row', function () {
  it('is a radio with its checked state, at least 48 pt, a hairline under it, and a tap that only reports', async function () {
    const taps: string[] = []
    const node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <ScoringRadioRow
            label="Over the fence"
            checked
            onPress={() => taps.push('fence')}
          />
          <ScoringRadioRow
            label="Inside the park"
            checked={false}
            onPress={() => taps.push('park')}
          />
          <ScoringRadioRow
            label="Off"
            checked={false}
            disabled
            onPress={() => taps.push('off')}
          />
        </ThemeProvider>
      )
    })
    const rows = [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
    expect(rows.map(row => row.getAttribute('aria-label'))).deep.equals([
      'Over the fence',
      'Inside the park',
      'Off'
    ])
    expect(rows.map(row => row.getAttribute('aria-checked'))).deep.equals([
      'true',
      'false',
      'false'
    ])
    expect(rows[2].getAttribute('aria-disabled')).equals('true')
    for (const row of rows) {
      const style = getComputedStyle(row)
      expect(parseFloat(style.minHeight)).at.least(48)
      expect(style.borderBottomWidth).equals('1px')
    }
    await act(async () => {
      rows[1].click()
      rows[2].click()
    })
    expect(taps).deep.equals(['park'])
    // The row reports and stays: nothing it is given closes it.
    expect(document.querySelectorAll('[role="radio"]')).length(3)
  })
})
