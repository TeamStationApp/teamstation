import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { button, click, mountAssessment } from '../../test/assessmentUiHarness'
import { getTheme } from '../theme/ThemeContext'
import { RemoveBadge } from './RemoveBadge'

let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})

/** `#RRGGBB` as the browser reports a colour. */
const rgb = (hex: string): string =>
  'rgb(' +
  [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ') +
  ')'

/** A style property of a node, as React Native Web resolved it. */
const style = (node: Element, name: string): string =>
  getComputedStyle(node).getPropertyValue(name)

describe('the remove badge', () => {
  it('draws a red 24-point circle with a white X in a 44-point target, named for what it removes', async () => {
    let pressed = 0
    close = await mountAssessment(
      <RemoveBadge
        accessibilityLabel="Remove Comets"
        testID="remove-comets"
        onPress={() => {
          pressed++
        }}
      />
    )
    const target = button('Remove Comets')
    expect(target.getAttribute('data-testid')).eq('remove-comets')
    expect(style(target, 'width')).eq('44px')
    expect(style(target, 'height')).eq('44px')
    const circle = target.firstElementChild!
    expect(style(circle, 'width')).eq('24px')
    expect(style(circle, 'height')).eq('24px')
    expect(style(circle, 'border-top-left-radius')).eq('12px')
    expect(style(circle, 'background-color')).eq(rgb(getTheme().dangerColor))
    const glyph = [...circle.querySelectorAll('*')].find(
      node => node.children.length === 0 && node.textContent === 'close'
    )!
    expect(style(glyph, 'color')).eq('rgb(255, 255, 255)')
    await click('Remove Comets')
    expect(pressed).eq(1)
  })
  it('does nothing while disabled', async () => {
    let pressed = 0
    close = await mountAssessment(
      <RemoveBadge
        accessibilityLabel="Remove Foxes"
        disabled
        onPress={() => {
          pressed++
        }}
      />
    )
    expect(button('Remove Foxes').getAttribute('aria-disabled')).eq('true')
    await click('Remove Foxes')
    expect(pressed).eq(0)
  })
})
