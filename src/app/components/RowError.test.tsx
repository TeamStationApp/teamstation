import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { mount, unmount } from '../../test/gameFormDom'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { RowError } from './RowError'

describe('RowError', () => {
  afterEach(unmount)

  it('says why in a red that reads on the card, on either theme', async () => {
    for (const theme of [tsBallpark, tsDark]) {
      await mount(
        <ScopedThemeProvider theme={theme}>
          <RowError message="Refused by the test" />
        </ScopedThemeProvider>
      )
      const line = document.querySelector('[role="alert"]')!
      expect(line.textContent).equals('Refused by the test')
      // The card's own danger red, not the canvas's: 5:1 or more on it.
      expect(getComputedStyle(line).color).equals('rgb(186, 26, 26)')
      await unmount()
    }
  })
})
