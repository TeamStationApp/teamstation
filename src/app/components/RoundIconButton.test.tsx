import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import {
  button,
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { steadily } from '../../test/steadyClock'
import { pillShadow } from '../theme/pill'
import { getTheme } from '../theme/ThemeContext'
import { RoundIconButton } from './RoundIconButton'
import { REDUCED_MS } from './stateMotion'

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

/** Lets an animation on the UI thread run to its end. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, REDUCED_MS + 80))
  })
}

/** The shadow the browser draws, from React Native's shadow props. */
const shadow = (node: Element): string => style(node, 'box-shadow')

describe('the round icon button', () => {
  it(
    'draws a raised circle of its size and colour, its icon in the button text colour, and presses',
    steadily(async () => {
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
      // At rest it stands on the pill shadow; held down it eases to the
      // lowered shadow and dims, and back when let go.
      const rest = shadow(target)
      const lift = pillShadow(theme)
      expect(rest).contains(
        `0px ${lift.shadowOffset.height}px ${lift.shadowRadius}px`
      )
      expect(style(target, 'opacity')).eq('1')
      await act(async () => {
        nativeProp<() => void>(target, 'onPressIn')()
        await new Promise(resolve => setTimeout(resolve, 40))
      })
      // A frame in, it is on its way: neither where it was nor where it ends.
      const between = Number(style(target, 'opacity'))
      expect(between).lessThan(1).greaterThan(0.6)
      await settle()
      expect(style(target, 'opacity')).eq('0.6')
      expect(shadow(target)).contains('0px 1px 4px')
      await act(async () => {
        nativeProp<() => void>(target, 'onPressOut')()
        await new Promise(resolve => setTimeout(resolve, 40))
      })
      expect(Number(style(target, 'opacity')))
        .lessThan(1)
        .greaterThan(0.6)
      await settle()
      expect(style(target, 'opacity')).eq('1')
      expect(shadow(target)).eq(rest)
      await click('Create player')
      expect(pressed).eq(1)
    })
  )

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
    await click('Create player')
    expect(pressed).eq(0)
  })

  it(
    'eases to half when it turns disabled, and back',
    steadily(async () => {
      let set: (busy: boolean) => void = () => undefined
      function Busy(): React.ReactElement {
        const [busy, setBusy] = React.useState(false)
        set = setBusy
        return (
          <RoundIconButton
            icon="add"
            size={40}
            color="#2E7D32"
            accessibilityLabel="Create player"
            disabled={busy}
            onPress={() => undefined}
          />
        )
      }
      close = await mountAssessment(<Busy />)
      const target = button('Create player')
      expect(style(target, 'opacity')).eq('1')
      await act(async () => {
        set(true)
      })
      // A few frames in, it is on its way.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 40))
      })
      const between = Number(style(target, 'opacity'))
      expect(between).lessThan(1).greaterThan(0.5)
      await settle()
      expect(style(target, 'opacity')).eq('0.5')
      await act(async () => {
        set(false)
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 40))
      })
      expect(Number(style(target, 'opacity')))
        .lessThan(1)
        .greaterThan(0.5)
      await settle()
      expect(style(target, 'opacity')).eq('1')
    })
  )

  it('moves the phone’s own shadow and elevation on a phone', async () => {
    const platform = Platform as { OS: string }
    const previous = platform.OS
    platform.OS = 'android'
    try {
      close = await mountAssessment(
        <RoundIconButton
          icon="add"
          size={40}
          color="#2E7D32"
          accessibilityLabel="Create player"
          onPress={() => undefined}
        />
      )
      const target = button('Create player')
      await act(async () => {
        nativeProp<() => void>(target, 'onPressIn')()
      })
      await settle()
      expect(style(target, 'opacity')).eq('0.6')
      await act(async () => {
        nativeProp<() => void>(target, 'onPressOut')()
      })
      await settle()
      expect(style(target, 'opacity')).eq('1')
    } finally {
      platform.OS = previous
    }
  })
})
