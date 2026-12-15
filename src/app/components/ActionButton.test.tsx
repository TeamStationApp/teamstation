import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import {
  button,
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { getTheme } from '../theme/ThemeContext'
import { ActionButton } from './ActionButton'

let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})

describe('the blue action pill', () => {
  it('is the shared Button in the score action blue, keeping its other props', async () => {
    let pressed = 0
    close = await mountAssessment(
      <ActionButton
        label="Done"
        accessibilityLabel="Done adding"
        testID="done-pill"
        compact
        onPress={() => {
          pressed++
        }}
      />
    )
    const pill = button('Done adding')
    expect(pill.getAttribute('data-testid')).eq('done-pill')
    expect(nativeProp<string>(pill, 'color')).eq(getTheme().scoreActionColor)
    expect(nativeProp<boolean>(pill, 'compact')).eq(true)
    await click('Done adding')
    expect(pressed).eq(1)
  })
})
