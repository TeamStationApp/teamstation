import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { copyOf } from '../../test/fadingCopy'
import { mount, settle, unmount } from '../../test/gameFormDom'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { Button } from './Button'

const button = (): HTMLElement =>
  document.querySelector<HTMLElement>('[role="button"]')!
/** `#rrggbb` as the browser reports it. */
const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`
const fill = (): string => getComputedStyle(button()).backgroundColor

async function mouse(type: 'mousedown' | 'mouseup'): Promise<void> {
  await act(async () => {
    button().dispatchEvent(
      new window.MouseEvent(type, { bubbles: true, buttons: 1 })
    )
    await new Promise(resolve => setTimeout(resolve, 60))
  })
}

describe('a dark button', function () {
  afterEach(unmount)

  for (const [name, theme, colors] of [
    [
      'black with white text in the light theme',
      tsBallpark,
      { fill: '#000000', pressed: '#333333', text: '#ffffff' }
    ],
    [
      'white with black text in the dark theme',
      tsDark,
      { fill: '#ffffff', pressed: '#e0e0e0', text: '#000000' }
    ]
  ] as const)
    it(`is ${name}, its icon and spinner in the label’s colour`, async function () {
      const draw = async (
        props: Partial<React.ComponentProps<typeof Button>> = {}
      ): Promise<void> => {
        await unmount()
        await mount(
          <ScopedThemeProvider theme={theme}>
            <Button
              label="Add blackout dates"
              kind="dark"
              icon="add"
              onPress={() => undefined}
              {...props}
            />
          </ScopedThemeProvider>
        )
      }
      await draw()
      expect(fill()).equals(rgb(colors.fill))
      const colored = [
        ...button().querySelectorAll<HTMLElement>('[dir="auto"]')
      ].map(node => getComputedStyle(node).color)
      // The icon, then the label.
      expect(colored).deep.equals([rgb(colors.text), rgb(colors.text)])

      await mouse('mousedown')
      expect(fill()).equals(rgb(colors.pressed))
      await mouse('mouseup')
      expect(fill()).equals(rgb(colors.fill))

      await draw({ busy: true })
      const spinner = button().querySelector('[role="progressbar"] circle')!
      const strokes = [...button().querySelectorAll<SVGElement>('circle')].map(
        circle => circle.style.stroke.toLowerCase()
      )
      expect(spinner).not.equals(null)
      expect(new Set(strokes).size, strokes.join()).equals(1)
      expect([colors.text, rgb(colors.text)]).includes(strokes[0])
    })
})

describe('a button’s label after its spinner', function () {
  afterEach(unmount)

  it('stands on the first draw, and fades back in once the button is no longer busy', async function () {
    function Saving(): React.ReactElement {
      const [busy, setBusy] = React.useState(false)
      return (
        <Button
          label="Save"
          busy={busy}
          onPress={() => {
            setBusy(true)
            setTimeout(() => {
              setBusy(false)
            }, 40)
          }}
        />
      )
    }
    await mount(<Saving />)
    const label = (): HTMLElement | undefined =>
      [...button().querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === 'Save'
      )
    expect(label()!.style.opacity).equals('')
    await act(async () => {
      button().click()
    })
    expect(label()).equals(undefined)
    const seen: number[] = []
    const watch = new window.MutationObserver(() => {
      const node = label()
      if (node != null) seen.push(Number(node.style.opacity))
    })
    watch.observe(button(), { childList: true })
    await settle(60)
    watch.disconnect()
    expect(seen[0]).lessThan(0.5)
    await settle(300)
    expect(label()!.style.opacity).equals('1')
  })
})

describe('a button with artwork of its own', function () {
  afterEach(unmount)

  it('draws it before the label, where an icon goes, and gives way to the spinner', async function () {
    const draw = async (busy: boolean): Promise<void> => {
      await unmount()
      await mount(
        <Button
          label="Continue"
          kind="secondary"
          busy={busy}
          leading={<svg data-testid="mark" />}
          onPress={() => undefined}
        />
      )
    }
    await draw(false)
    const mark = button().querySelector('[data-testid="mark"]')!
    expect(mark).not.equals(null)
    expect(button().textContent).equals('Continue')
    const label = [...button().querySelectorAll('[dir="auto"]')].find(
      node => node.textContent === 'Continue'
    )!
    expect(
      mark.compareDocumentPosition(label) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await draw(true)
    expect(button().querySelector('[data-testid="mark"]')).equals(null)
    expect(button().querySelector('[role="progressbar"]')).not.equals(null)
  })
})

describe('a button whose words fade', function () {
  afterEach(unmount)

  it('stays the one button, with the focus, while its new words fade in over the old', async function () {
    function Toggle(): React.ReactElement {
      const [open, setOpen] = React.useState(false)
      const word = open ? 'Less' : 'More'
      return (
        <Button
          label={word}
          kind="text"
          fadeLabel="center"
          accessibilityLabel={`${word} teams`}
          onPress={() => {
            setOpen(!open)
          }}
        />
      )
    }
    await mount(<Toggle />)
    const words = (text: string): HTMLElement | undefined =>
      [...button().querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === text
      )
    const pressed = button()
    pressed.focus()
    for (const [now, old] of [
      ['Less', 'More'],
      ['More', 'Less']
    ]) {
      await act(async () => {
        button().click()
      })
      expect(document.querySelectorAll('[role="button"]')).lengthOf(1)
      expect(button()).equals(pressed)
      expect(document.activeElement).equals(pressed)
      expect(pressed.closest('[inert]')).equals(null)
      expect(pressed.getAttribute('aria-label')).equals(`${now} teams`)
      expect(copyOf(words(old)!).leaving).equals(true)
      expect(copyOf(words(now)!).opacity).lessThan(0.5)
      await settle(300)
      expect(words(old)).equals(undefined)
    }
  })
})
