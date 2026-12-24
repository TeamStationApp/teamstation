/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import { Checkbox } from './Checkbox'

const query = AccessibilityInfo.isReduceMotionEnabled
let root: Root | undefined
let host: HTMLDivElement

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
async function render(checked: boolean, disabled = false): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Checkbox
          label="Select Demo"
          hideLabel
          checked={checked}
          disabled={disabled}
          onPress={() => undefined}
        />
      </ThemeProvider>
    )
  })
}
const square = (): HTMLElement =>
  host.querySelector<HTMLElement>('[data-testid="checkbox-square"]')!
// Drawn inline once it moves; at rest it may be drawn from a style sheet.
function drawn(key: 'backgroundColor' | 'borderColor'): string {
  const inline = square().style[key]
  return inline !== '' ? inline : getComputedStyle(square())[key]
}
const fill = (): string => drawn('backgroundColor')
const border = (): string => drawn('borderColor')

/** A colour as the browser writes it: `rgb(r, g, b)` or `rgba(r, g, b, a)`. */
function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
}
const alpha = (color: string): number => {
  const parts = /rgba?\(([^)]+)\)/.exec(color)?.[1].split(',') ?? []
  return parts.length === 4 ? parseFloat(parts[3]) : 1
}

afterEach(async () => {
  AccessibilityInfo.isReduceMotionEnabled = query
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
})

describe('Checkbox', function () {
  it('draws its first state at once: today’s colours, the mark only when ticked', async function () {
    await render(true)
    expect(fill()).equals(rgb('#1565C0'))
    expect(border()).equals(rgb('#1565C0'))
    expect(square().textContent).equals('✓')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    await render(false)
    expect(alpha(fill())).equals(0)
    expect(border()).equals(rgb(getTheme().secondaryTextColor))
    expect(square().textContent).equals('')
  })

  it('fades the fill, border and mark in on a tick and out on an untick, removing the mark once gone', async function () {
    await render(false)
    await render(true)
    // The mark is drawn at once, fading in with the fill.
    expect(square().textContent).equals('✓')
    await wait(60)
    const midway = alpha(fill())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(1)
    await wait(250)
    expect(fill()).equals(rgb('#1565C0'))
    await render(false)
    await wait(60)
    // Still drawn while it fades out.
    expect(square().textContent).equals('✓')
    expect(alpha(fill())).lessThan(1)
    await wait(250)
    expect(alpha(fill())).equals(0)
    expect(square().textContent).equals('')
  })

  it('fades the same way under Reduce Motion: colour is not motion', async function () {
    AccessibilityInfo.isReduceMotionEnabled = async () => true
    await render(false)
    await wait(20)
    await render(true)
    await wait(60)
    expect(alpha(fill())).greaterThan(0)
    expect(alpha(fill())).lessThan(1)
  })

  it('keeps its 48-point target, 24-point square and disabled look', async function () {
    await render(true, true)
    const target = host.querySelector<HTMLElement>('[role="checkbox"]')!
    expect(getComputedStyle(target).minWidth).equals('48px')
    expect(getComputedStyle(square()).width).equals('24px')
    expect(getComputedStyle(target).opacity).equals('0.5')
  })
})
