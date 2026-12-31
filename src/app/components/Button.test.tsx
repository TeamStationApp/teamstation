import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { copyOf } from '../../test/fadingCopy'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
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

/**
 * jsdom lays nothing out: words are as wide as their letters, ten points
 * each, and a view as its words. The function returned puts jsdom's own back.
 */
function wordsLaidOut(): () => void {
  const proto = window.HTMLElement.prototype
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const drawn = [this, ...this.querySelectorAll('[data-glass-sizer]')]
        .map(node => node.getAttribute('data-glass-sizer') ?? '')
        .join('')
      const width = 10 * String(drawn === '' ? this.textContent : drawn).length
      return { x: 0, y: 0, top: 0, left: 0, width, height: 20 }
    }
  })
  return () => {
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

describe('a button that eases', function () {
  let root: Root | undefined
  const restore: Array<() => void> = []

  async function draw(
    props: Partial<React.ComponentProps<typeof Button>>
  ): Promise<void> {
    if (root == null) {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ScopedThemeProvider theme={tsBallpark}>
          <Button label="Send" onPress={() => undefined} eases {...props} />
        </ScopedThemeProvider>
      )
    })
  }
  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  const room = (): number =>
    parseFloat(
      button().querySelector<HTMLElement>('[data-testid="button-room"]')!.style
        .width
    )
  /** What is drawn and not on its way out. */
  const drawn = (): string =>
    [...button().querySelectorAll<HTMLElement>('[dir="auto"]')]
      .filter(node => node.closest('[aria-hidden="true"]') == null)
      .map(node => node.textContent)
      .join('|')
  const leaving = (): string =>
    [...button().querySelectorAll<HTMLElement>('[dir="auto"]')]
      .filter(node => node.closest('[aria-hidden="true"]') != null)
      .map(node => node.textContent)
      .join('')

  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    while (restore.length > 0) restore.pop()!()
  })

  it('eases its room to a new label’s width as the words cross-fade, and turns midway from where it stands', async () => {
    restore.push(preferMotion(false), wordsLaidOut())
    await draw({})
    await wait(60)
    expect(room()).equals(40)
    await draw({ label: 'Send request' })
    expect(room()).lessThan(60)
    expect(drawn()).includes('Send request')
    expect(leaving()).includes('Send')
    await wait(60)
    const midway = room()
    expect(midway).greaterThan(40).and.lessThan(120)
    await draw({ label: 'Done' })
    expect(Math.abs(room() - midway)).lessThan(40)
    await wait(400)
    expect(room()).equals(40)
    expect(drawn()).equals('Done')
    expect(button().getAttribute('aria-label') ?? drawn()).equals('Done')
  })

  it('keeps its width while busy, its label giving way to the spinner and back', async () => {
    restore.push(preferMotion(false), wordsLaidOut())
    await draw({ label: 'Send request' })
    await wait(60)
    await draw({ label: 'Send request', busy: true })
    expect(button().querySelector('[role="progressbar"]')).not.equals(null)
    for (let frame = 0; frame < 4; frame++) {
      expect(room()).equals(120)
      await wait(60)
    }
    expect(drawn()).equals('')
    expect(button().getAttribute('aria-disabled')).equals('true')
    await draw({ label: 'Send request' })
    await wait(300)
    expect(room()).equals(120)
    expect(drawn()).equals('Send request')
    expect(button().querySelector('[role="progressbar"]')).equals(null)
  })

  it('shows its busy words and its icon', async () => {
    restore.push(preferMotion(false), wordsLaidOut())
    await draw({ icon: 'add', busyLabel: 'Sending', busy: true })
    await wait(300)
    expect(drawn()).includes('Sending')
    expect(button().querySelector('[role="progressbar"]')).not.equals(null)
  })

  it('with Reduce Motion on, takes a new width at once and only fades', async () => {
    restore.push(preferMotion(true), wordsLaidOut())
    await draw({})
    await wait(60)
    await draw({ label: 'Send request' })
    await wait(30)
    expect(room()).equals(120)
    expect(leaving()).includes('Send')
    await wait(300)
    expect(drawn()).equals('Send request')
  })

  it('is as any other button when not asked to: nothing in it eases', async () => {
    for (const kind of ['primary', 'secondary', 'dark', 'text'] as const) {
      await draw({ kind, eases: undefined })
      expect(button().querySelector('[data-testid="button-room"]')).equals(null)
      expect(button().textContent).equals('Send')
      await draw({ kind, eases: undefined, busy: true })
      expect(button().querySelector('[role="progressbar"]')).not.equals(null)
      expect(leaving()).equals('')
    }
  })
})
