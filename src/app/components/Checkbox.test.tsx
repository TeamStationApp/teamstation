import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { preferMotion, restoreMotion } from '../../test/heldSheets'
import { onSteadyClock } from '../../test/steadyClock'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { Checkbox } from './Checkbox'

let root: Root | undefined

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

async function draw(checked: boolean, disabled = false): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Checkbox
          label="Out at second"
          checked={checked}
          disabled={disabled}
          onPress={() => undefined}
        />
      </ThemeProvider>
    )
  })
  await wait(0)
}

const square = (): HTMLElement =>
  document.querySelector('[data-testid="checkbox-square"]')!
const fill = (): string => window.getComputedStyle(square()).backgroundColor
const border = (): string => window.getComputedStyle(square()).borderTopColor
const mark = (): HTMLElement | null =>
  square().firstElementChild as HTMLElement | null
const said = (): string | null =>
  document
    .querySelector('[aria-label="Out at second"]')!
    .getAttribute('aria-checked')

const BLUE = 'rgb(21, 101, 192)'

/** A colour as the page writes it. */
function written(color: string): string {
  const probe = document.createElement('div')
  probe.style.color = color
  return probe.style.color
}

/** How much of a colour shows. */
function alpha(color: string): number {
  const parts = color.match(/[\d.]+/g) ?? []
  return parts.length === 4 ? Number(parts[3]) : 1
}

describe('checkbox motion', function () {
  onSteadyClock()
  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    restoreMotion()
    document.body.innerHTML = ''
  })

  it('eases its fill, border and mark on, and back off', async function () {
    preferMotion(false)
    await draw(false)
    expect(alpha(fill())).equals(0)
    expect(border()).equals(written(tsBallpark.secondaryTextColor))
    expect(mark()).equals(null)
    expect(said()).equals('false')
    await draw(true)
    // Said at once; drawn on the way.
    expect(said()).equals('true')
    expect(mark()).not.equals(null)
    expect(Number(mark()!.style.opacity)).lessThan(1)
    expect(mark()!.style.transform).includes('scale(')
    await wait(280)
    expect(fill()).equals(BLUE)
    expect(border()).equals(BLUE)
    expect(Number(mark()!.style.opacity)).equals(1)
    expect(mark()!.style.transform).equals('scale(1)')
    await draw(false)
    expect(said()).equals('false')
    expect(mark(), 'fading out').not.equals(null)
    await wait(260)
    expect(alpha(fill())).equals(0)
    expect(mark()).equals(null)
  })

  it('stands as it is when first drawn checked', async function () {
    preferMotion(false)
    await draw(true)
    expect(fill()).equals(BLUE)
    expect(Number(mark()!.style.opacity)).equals(1)
  })

  it('changes only colour and opacity with Reduce Motion on', async function () {
    preferMotion(true)
    await draw(false)
    await draw(true)
    expect(mark()!.style.transform).equals('scale(1)')
    await wait(60)
    expect(mark()!.style.transform).equals('scale(1)')
    await wait(220)
    expect(fill()).equals(BLUE)
  })

  it('keeps its 48-point target, 24-point square and disabled look', async function () {
    await draw(true, true)
    const target = document.querySelector('[role="checkbox"]')!
    expect(getComputedStyle(target).minWidth).equals('48px')
    expect(getComputedStyle(square()).width).equals('24px')
    expect(getComputedStyle(target).opacity).equals('0.5')
  })
})
