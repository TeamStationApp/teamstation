import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import {
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { mount, preferMotion, unmount } from '../../test/gameFormDom'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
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

  it('stands clear of its edges once its words wrap', async function () {
    await mount(
      <CheckRow
        label="Majors · Eastside Youth Baseball"
        detail="Changes not sent"
        checked
        onToggle={() => undefined}
      />
    )
    const { paddingTop, paddingBottom, minHeight } = getComputedStyle(
      document.querySelector('[role="checkbox"]')!
    )
    expect([paddingTop, paddingBottom, minHeight]).deep.equals([
      '4px',
      '4px',
      '48px'
    ])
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

describe('a check’s box', function () {
  // Frames come only as a test asks, so a busy machine never finishes a fade
  // before it is read partway.
  let clock: FrameClock
  const frames = async (ms: number): Promise<void> => {
    await runFrames(clock, ms)
  }
  beforeEach(() => {
    clock = installFrameClock()
  })
  afterEach(async () => {
    await unmount()
    clock.restore()
  })

  let check: (checked: boolean) => void = () => undefined
  function Checks({ first }: { first: boolean }): React.ReactElement {
    const [checked, setChecked] = React.useState(first)
    check = setChecked
    const props = { checked, onToggle: () => undefined }
    return (
      <>
        <CheckRow label="Row" {...props} />
        <CheckRow label="Radio" role="radio" {...props} />
        <CheckBox label="Box" {...props} />
      </>
    )
  }
  const boxes = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="check-box"]')
  ]
  /** Each box's mark: how far in it has faded, none for one not drawn. */
  const marks = (): Array<number | undefined> =>
    boxes().map(box => {
      const mark = box.firstElementChild
      if (mark == null) return undefined
      expect(mark.textContent).equals('✓')
      return Number(getComputedStyle(mark).opacity)
    })
  /** How opaque each box's fill is. */
  const fills = (): number[] =>
    boxes().map(box => {
      const [, , , alpha] = /rgba?\((.*)\)/
        .exec(getComputedStyle(box).backgroundColor)![1]
        .split(',')
      return alpha == null ? 1 : Number(alpha)
    })
  const borders = (): string[] =>
    boxes().map(box => getComputedStyle(box).borderTopColor)
  const stated = (): Array<string | null> =>
    ['Row', 'Radio'].map(label =>
      document
        .querySelector(`[aria-label="${label}"]`)!
        .getAttribute('aria-checked')
    )
  const turn = async (checked: boolean): Promise<void> => {
    await act(async () => {
      check(checked)
    })
  }

  it('stands as first drawn, checked or not', async function () {
    await mount(<Checks first={false} />)
    expect(marks()).deep.equals([undefined, undefined, undefined])
    expect(fills()).deep.equals([0, 0, 0])
    const [off] = borders()
    await unmount()
    await mount(<Checks first />)
    expect(marks()).deep.equals([1, 1, 1])
    expect(fills()).deep.equals([1, 1, 1])
    expect(borders()[0]).not.equals(off)
  })

  for (const reduced of [false, true])
    it(`eases its fill, border and mark in and out, its state said at once${reduced ? ', with Reduce Motion too' : ''}`, async function () {
      const restore = preferMotion(reduced)
      try {
        await mount(<Checks first={false} />)
        const [off] = borders()
        await turn(true)
        expect(stated()).deep.equals(['true', 'true'])
        await frames(40)
        for (const mark of marks()) expect(mark).within(0.01, 0.99)
        for (const fill of fills()) expect(fill).within(0.01, 0.99)
        await frames(250)
        expect(marks()).deep.equals([1, 1, 1])
        expect(fills()).deep.equals([1, 1, 1])
        const [on] = borders()
        expect(on).not.equals(off)
        await turn(false)
        expect(stated()).deep.equals(['false', 'false'])
        await frames(40)
        // Still drawn, on its way out.
        for (const mark of marks()) expect(mark).within(0.01, 0.99)
        await frames(250)
        expect(marks()).deep.equals([undefined, undefined, undefined])
        expect(fills()).deep.equals([0, 0, 0])
        expect(borders()[0]).equals(off)
      } finally {
        restore()
      }
    })

  it('keeps the mark of a box checked again before it had faded', async function () {
    await mount(<Checks first />)
    await turn(false)
    await frames(40)
    await turn(true)
    await frames(300)
    expect(marks()).deep.equals([1, 1, 1])
  })

  it('is drawn again only as it is checked, whatever else its list draws', async function () {
    // Only the box reads this colour, once a draw.
    let draws = 0
    const theme = Object.defineProperty(
      { ...tsBallpark },
      'primaryButtonColor',
      {
        get: () => {
          draws++
          return tsBallpark.primaryButtonColor
        }
      }
    )
    let choose: (index: number) => void = () => undefined
    function List(): React.ReactElement {
      const [chosen, setChosen] = React.useState(0)
      choose = setChosen
      return (
        <>
          {[0, 1, 2, 3, 4, 5].map(index => (
            <CheckRow
              key={index}
              label={`Row ${index}, ${chosen} chosen`}
              checked={index === chosen}
              onToggle={() => undefined}
            />
          ))}
        </>
      )
    }
    await mount(
      <ScopedThemeProvider theme={theme}>
        <List />
      </ScopedThemeProvider>
    )
    expect(draws).greaterThanOrEqual(6)
    draws = 0
    await act(async () => {
      choose(6)
    })
    // The one unchecked, and none of the five that stayed as they were.
    expect(draws).within(1, 2)
  })
})
