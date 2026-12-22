import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { mount, settle, unmount } from '../../test/gameFormDom'
import { CheckBox, CheckRow } from './CheckRow'

describe('a check row', function () {
  afterEach(unmount)

  it('is a checkbox named by its label', async function () {
    let toggled = 0
    await mount(
      <CheckRow
        label="Field 1"
        detail="50/70"
        checked
        onToggle={() => {
          toggled++
        }}
      />
    )
    const row = document.querySelector<HTMLElement>('[role="checkbox"]')!
    expect(row.getAttribute('aria-label')).equals('Field 1')
    expect(row.getAttribute('aria-checked')).equals('true')
    await act(async () => {
      row.click()
    })
    expect(toggled).equals(1)
  })

  it('toggles on Space, as a checkbox or radio, once a press, and not while disabled or on another key', async function () {
    const toggled: string[] = []
    await mount(
      <>
        <CheckRow
          label="Field 1"
          checked={false}
          onToggle={() => toggled.push('Field 1')}
        />
        <CheckRow
          role="radio"
          label="60/90"
          checked={false}
          onToggle={() => toggled.push('60/90')}
        />
        <CheckRow
          label="Field 2"
          checked={false}
          disabled
          onToggle={() => toggled.push('Field 2')}
        />
      </>
    )
    const press = async (
      label: string,
      key: string,
      repeat = false
    ): Promise<boolean> => {
      const event = new window.KeyboardEvent('keydown', {
        key,
        repeat,
        bubbles: true,
        cancelable: true
      })
      await act(async () =>
        document
          .querySelector<HTMLElement>(`[aria-label="${label}"]`)!
          .dispatchEvent(event)
      )
      return event.defaultPrevented
    }
    // Space is taken, so the page does not scroll.
    expect(await press('Field 1', ' ')).equals(true)
    expect(await press('60/90', ' ')).equals(true)
    // A held key's repeats are taken, and toggle nothing.
    expect(await press('60/90', ' ', true)).equals(true)
    expect(await press('60/90', ' ', true)).equals(true)
    await press('Field 2', ' ')
    expect(await press('Field 1', 'a')).equals(false)
    expect(toggled).deep.equals(['Field 1', '60/90'])
  })

  it('eases its fill, border and mark in on a tick and out on an untick, as the grid’s bare box does', async function () {
    let check: (checked: boolean) => void = () => undefined
    function Rows(): React.ReactElement {
      const [checked, setChecked] = useState(false)
      check = setChecked
      const shared = { checked, onToggle: () => undefined }
      return (
        <>
          <CheckRow label="Field 1" {...shared} />
          <CheckBox label="Auto-schedule Majors" {...shared} />
        </>
      )
    }
    await mount(<Rows />)
    /** How solid each box's covering layer is, which holds all three. */
    const ticks = (): number[] =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="tick"]')].map(
        node => Number(node.style.opacity)
      )
    expect(ticks()).deep.equals([])
    await act(async () => {
      check(true)
    })
    await settle(50)
    expect(ticks()).length(2)
    for (const tick of ticks()) expect(tick).greaterThan(0).and.lessThan(1)
    await settle(250)
    expect(ticks()).deep.equals([1, 1])
    await act(async () => {
      check(false)
    })
    expect(
      document
        .querySelector('[aria-label="Field 1"]')!
        .getAttribute('aria-checked')
    ).equals('false')
    await settle(50)
    for (const tick of ticks()) expect(tick).greaterThan(0).and.lessThan(1)
    await settle(250)
    expect(ticks()).deep.equals([])
  })

  it('is one choice of several, by the name it is given', async function () {
    await mount(
      <>
        {['50/70', '60/90'].map(size => (
          <CheckRow
            key={size}
            role="radio"
            label={size}
            accessibilityLabel={`Required field size ${size}`}
            checked={size === '60/90'}
            onToggle={() => undefined}
          />
        ))}
      </>
    )
    expect(document.querySelector('[role="checkbox"]')).equals(null)
    expect(
      [...document.querySelectorAll('[role="radio"]')].map(row => [
        row.getAttribute('aria-label'),
        row.getAttribute('aria-checked'),
        row.textContent?.includes('✓')
      ])
    ).deep.equals([
      ['Required field size 50/70', 'false', false],
      ['Required field size 60/90', 'true', true]
    ])
  })
})
