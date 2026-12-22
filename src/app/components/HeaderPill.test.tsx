import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { motionAbove } from '../../test/fiberProps'
import { ThemeProvider } from '../theme/ThemeContext'
import { type HeaderAction, HeaderPill } from './HeaderPill'
import { FADE_IN, FADE_OUT } from './presenceMotion'
import { SectionHeader } from './SectionHeader'

describe('a header pill', function () {
  let root: Root | undefined
  let host: HTMLElement
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  async function render(element: React.ReactNode): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(<ThemeProvider>{element}</ThemeProvider>)
    })
  }
  const button = (): HTMLElement => host.querySelector('[role="button"]')!
  const faces = (): HTMLElement[] => [
    ...host.querySelectorAll<HTMLElement>(
      '[data-testid="settings-pill-header-action"]'
    )
  ]
  const action = (label: string, id?: string): HeaderAction => ({
    id,
    label,
    accessibilityLabel: `Show ${label.toLowerCase()} stats`,
    onPress: () => undefined
  })

  it('with an id, stays the same focused button as its label changes, one face fading in over the other at its right edge', async function () {
    const seen: Array<Record<string, unknown>> = []
    function Probe(): null {
      useLayoutEffect(() => {
        const [now, old] = faces()
        if (old == null) return
        const holder = old.parentElement!
        seen.push({
          now: now.textContent,
          old: old.textContent,
          entering: motionAbove(now).props.entering,
          exiting: motionAbove(old).props.exiting,
          hidden: holder.getAttribute('aria-hidden'),
          position: getComputedStyle(holder).position,
          right: getComputedStyle(holder).right
        })
      })
      return null
    }
    await render(
      <>
        <HeaderPill action={action('Advanced', 'view')} />
        <Probe />
      </>
    )
    const pill = button()
    pill.focus()
    expect(document.activeElement).equals(pill)
    expect(motionAbove(faces()[0]).props.entering).equals(undefined)
    await render(
      <>
        <HeaderPill action={action('Simple', 'view')} />
        <Probe />
      </>
    )
    expect(seen[0]).deep.equals({
      now: 'Simple',
      old: 'Advanced',
      entering: FADE_IN,
      exiting: FADE_OUT,
      hidden: 'true',
      position: 'absolute',
      right: '0px'
    })
    expect(button()).equals(pill)
    expect(document.activeElement).equals(pill)
    expect(pill.getAttribute('aria-label')).equals('Show simple stats')
  })

  it('without one, has no fade of its own', async function () {
    await render(<HeaderPill action={action('Add')} />)
    expect(faces()[0].parentElement).equals(button())
    expect(getComputedStyle(button()).minHeight).equals('48px')
  })

  it('presses, and says which side of a header it is on', async function () {
    let pressed = 0
    await render(
      <HeaderPill
        from="note"
        action={{ label: 'Add', onPress: () => pressed++ }}
      />
    )
    expect(
      host.querySelector('[data-testid="settings-pill-note-action"]')
    ).not.equals(null)
    expect(button().getAttribute('aria-label')).equals('Add')
    await act(async () => {
      button().click()
    })
    expect(pressed).equals(1)
  })

  it('in a header, is the same button through a new label under one id, and another under none', async function () {
    const header = (label: string, id?: string): React.ReactElement => (
      <SectionHeader title="Batting" actions={[action(label, id)]} />
    )
    await render(header('Advanced', 'view'))
    const pill = button()
    await render(header('Simple', 'view'))
    expect(button()).equals(pill)
    expect(pill.textContent).includes('Simple')
    await render(header('Sort'))
    const sort = button()
    expect(sort).not.equals(pill)
    await render(header('Done'))
    expect(button()).not.equals(sort)
  })

  it('fades in in a header already drawn, and stands in one drawn with it', async function () {
    await render(<SectionHeader title="Batting" />)
    await render(<SectionHeader title="Batting" actions={[action('Add')]} />)
    expect(motionAbove(button()).props.entering).equals(FADE_IN)
    await render(
      <SectionHeader key="new" title="Batting" actions={[action('Add')]} />
    )
    expect(motionAbove(button()).props.entering).equals(undefined)
  })
})
