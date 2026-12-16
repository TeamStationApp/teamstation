import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import {
  type PressableStateCallbackType,
  type StyleProp,
  StyleSheet,
  type ViewStyle
} from 'react-native'

import { button, click, mountAssessment } from '../../test/assessmentUiHarness'
import { pillShadow } from '../theme/pill'
import { getTheme } from '../theme/ThemeContext'
import { RoundIconButton } from './RoundIconButton'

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

/** The style the button asks for, at rest or pressed: its `Pressable`'s. */
function drawn(node: Element, pressed: boolean): Record<string, unknown> {
  type Styler = (state: PressableStateCallbackType) => StyleProp<ViewStyle>
  interface Fiber {
    memoizedProps: Record<string, unknown> | null
    return: Fiber | null
  }
  const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, Fiber>)[key] as Fiber | null
  while (fiber != null && typeof fiber.memoizedProps?.style !== 'function')
    fiber = fiber.return
  const of = fiber!.memoizedProps!.style as Styler
  return StyleSheet.flatten(of({ pressed })) as Record<string, unknown>
}

describe('the round icon button', () => {
  it('draws a raised circle of its size and colour, its icon in the button text colour, and presses', async () => {
    const theme = getTheme()
    let pressed = 0
    close = await mountAssessment(
      <RoundIconButton
        icon="add"
        size={48}
        color={theme.addActionColor}
        accessibilityLabel="Create player"
        testID="create"
        onPress={() => {
          pressed++
        }}
      />
    )
    const target = button('Create player')
    expect(target.getAttribute('role')).eq('button')
    expect(target.getAttribute('data-testid')).eq('create')
    expect(style(target, 'width')).eq('48px')
    expect(style(target, 'height')).eq('48px')
    expect(style(target, 'border-top-left-radius')).eq('24px')
    expect(style(target, 'background-color')).eq(rgb(theme.addActionColor))
    const glyph = [...target.querySelectorAll('*')].find(
      node => node.children.length === 0 && node.textContent === 'add'
    )!
    expect(style(glyph, 'color')).eq(rgb(theme.buttonTextColor))
    // At rest it stands on the pill shadow; pressed it settles and dims.
    const rest = drawn(target, false)
    const shadow = pillShadow(theme)
    expect(rest.shadowRadius).eq(shadow.shadowRadius)
    expect(rest.shadowOffset).deep.eq(shadow.shadowOffset)
    expect(rest.elevation).eq(shadow.elevation)
    expect(rest.opacity).eq(undefined)
    const down = drawn(target, true)
    expect(down.shadowRadius).eq(4)
    expect(down.shadowOffset).deep.eq({ width: 0, height: 1 })
    expect(down.elevation).eq(1)
    expect(down.opacity).eq(0.6)
    await click('Create player')
    expect(pressed).eq(1)
  })

  it('fades to half and takes no press while disabled', async () => {
    let pressed = 0
    close = await mountAssessment(
      <RoundIconButton
        icon="add"
        size={40}
        color="#2E7D32"
        accessibilityLabel="Create player"
        disabled
        onPress={() => {
          pressed++
        }}
      />
    )
    const target = button('Create player')
    expect(target.getAttribute('aria-disabled')).eq('true')
    expect(style(target, 'opacity')).eq('0.5')
    expect(drawn(target, true).opacity).eq(0.5)
    await click('Create player')
    expect(pressed).eq(0)
  })
})
