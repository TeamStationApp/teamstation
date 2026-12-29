import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Pressable, Text, TextInput } from 'react-native'

import { onSteadyClock } from '../../test/steadyClock'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import {
  heldOrientation,
  phoneLandscape,
  RotateToPortrait
} from './RotateToPortrait'

describe('a phone browser held sideways while scoring', function () {
  // WCAG relative luminance of an opaque #RRGGBB colour.
  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map(i => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  for (const [name, theme] of [
    ['Ballpark', tsBallpark],
    ['dark', tsDark]
  ] as const)
    it(`draws the request readably in the ${name} theme`, function () {
      // The card is opaque, so its own fill is all that is behind the text.
      const [a, b] = [
        luminance(theme.primaryTextColor),
        luminance(theme.backgroundColor)
      ].sort((x, y) => y - x)
      expect((a + 0.05) / (b + 0.05)).at.least(7)
    })

  for (const [name, view, screen, shown] of [
    ['iPhone 15 sideways', [852, 393], [852, 393], true],
    [
      'iPhone 15 sideways under Safari’s toolbars',
      [852, 283],
      [393, 852],
      true
    ],
    ['a Pixel sideways', [915, 412], [915, 412], true],
    ['iPhone 15 upright', [393, 852], [393, 852], false],
    ['iPad mini sideways', [1133, 744], [1133, 744], false],
    ['a short desktop window', [1200, 600], [1920, 1080], false],
    ['a desktop window as short as a phone', [852, 393], [1440, 900], false]
  ] as const)
    it(`${shown ? 'covers' : 'leaves'} scoring on ${name}`, function () {
      expect(
        phoneLandscape(
          { width: view[0], height: view[1] },
          { width: screen[0], height: screen[1] }
        )
      ).equals(shown)
    })

  for (const [name, view, screen, held, shown] of [
    ['an upright phone', [393, 852], [393, 852], 'portrait', false],
    [
      'an upright phone with its keyboard up',
      [393, 380],
      [393, 852],
      'portrait',
      false
    ],
    ['a sideways phone', [852, 393], [852, 393], 'landscape', true],
    [
      'a sideways phone with its keyboard up',
      [852, 280],
      [393, 852],
      'landscape',
      true
    ],
    [
      'a page wider than tall on a phone that does not say how it is held',
      [393, 380],
      [393, 852],
      undefined,
      true
    ],
    ['a landscape desktop', [852, 393], [1440, 900], 'landscape', false],
    ['an iPad mini held sideways', [1133, 500], [744, 1133], 'landscape', false]
  ] as const)
    it(`${shown ? 'covers' : 'leaves'} scoring on ${name}`, function () {
      expect(
        phoneLandscape(
          { width: view[0], height: view[1] },
          { width: screen[0], height: screen[1] },
          held
        )
      ).equals(shown)
    })

  let host: HTMLDivElement
  let root: Root
  /** `screen.orientation`, telling its listeners when it changes. */
  class FakeOrientation extends window.EventTarget {
    constructor(public type: string) {
      super()
    }

    turn(type: string): void {
      this.type = type
      this.dispatchEvent(new window.Event('change'))
    }
  }
  /** What the browser says of how the phone is held, by either source. */
  const holds = (
    orientation: { type?: string } | undefined,
    angle?: number
  ): void => {
    Object.defineProperty(window.screen, 'orientation', {
      configurable: true,
      value: orientation
    })
    Object.defineProperty(window, 'orientation', {
      configurable: true,
      value: angle
    })
  }
  const sized = (width: number, height: number): void => {
    for (const [target, values] of [
      [window, { innerWidth: width, innerHeight: height }],
      [window.screen, { width, height }]
    ] as const)
      for (const [key, value] of Object.entries(values))
        Object.defineProperty(target, key, { configurable: true, value })
  }
  const saved = {
    innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
    innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight'),
    width: Object.getOwnPropertyDescriptor(window.screen, 'width'),
    height: Object.getOwnPropertyDescriptor(window.screen, 'height'),
    screenOrientation: Object.getOwnPropertyDescriptor(
      window.screen,
      'orientation'
    ),
    orientation: Object.getOwnPropertyDescriptor(window, 'orientation')
  }
  beforeEach(function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    for (const [target, key, descriptor] of [
      [window, 'innerWidth', saved.innerWidth],
      [window, 'innerHeight', saved.innerHeight],
      [window, 'orientation', saved.orientation],
      [window.screen, 'width', saved.width],
      [window.screen, 'height', saved.height],
      [window.screen, 'orientation', saved.screenOrientation]
    ] as const)
      if (descriptor != null) Object.defineProperty(target, key, descriptor)
      else Reflect.deleteProperty(target, key)
  })

  for (const [name, orientation, angle, held] of [
    ['portrait-primary', { type: 'portrait-primary' }, undefined, 'portrait'],
    [
      'portrait-secondary',
      { type: 'portrait-secondary' },
      undefined,
      'portrait'
    ],
    [
      'landscape-primary',
      { type: 'landscape-primary' },
      undefined,
      'landscape'
    ],
    [
      'landscape-secondary',
      { type: 'landscape-secondary' },
      undefined,
      'landscape'
    ],
    ['an angle of 0', undefined, 0, 'portrait'],
    ['an angle of 180', undefined, 180, 'portrait'],
    ['an angle of 90', undefined, 90, 'landscape'],
    ['an angle of -90', undefined, -90, 'landscape'],
    [
      'portrait-primary over an angle of 90',
      { type: 'portrait-primary' },
      90,
      'portrait'
    ],
    ['the angle for an unknown type', { type: 'natural' }, 90, 'landscape'],
    ['the angle for a missing type', {}, 0, 'portrait'],
    ['nothing from a browser with neither', undefined, undefined, undefined],
    ['nothing from unknown values', { type: 'natural' }, 45, undefined]
  ] as const)
    it(`reads how the phone is held: ${name}`, function () {
      holds(orientation, angle)
      expect(heldOrientation()).equals(held)
    })

  const cover = (): HTMLElement | null =>
    document.querySelector('[data-testid="rotate-to-portrait"]')
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  /** Waits for the cover to have left the page. */
  const uncovered = async (): Promise<void> => {
    for (let tries = 0; cover() != null && tries < 100; tries++) await wait(20)
    expect(cover()).equals(null)
  }
  const fire = async (type: 'resize' | 'orientationchange'): Promise<void> => {
    await act(async () => {
      window.dispatchEvent(new window.Event(type))
    })
  }
  const render = async (): Promise<HTMLInputElement> => {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <TextInput accessibilityLabel="First Name" />
          <RotateToPortrait />
        </ThemeProvider>
      )
    })
    return document.querySelector<HTMLInputElement>(
      '[aria-label="First Name"]'
    )!
  }

  it('leaves an upright phone alone while its keyboard opens and closes', async function () {
    sized(393, 852)
    holds(new FakeOrientation('portrait-primary'), 0)
    const input = await render()
    input.focus()
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 380
    })
    await fire('resize')
    expect(cover()).equals(null)
    expect(document.activeElement).equals(input)
    sized(393, 852)
    await fire('resize')
    expect(cover()).equals(null)
  })

  it('covers a turned phone once its orientation says so, when the resize came first', async function () {
    sized(393, 852)
    const orientation = new FakeOrientation('portrait-primary')
    holds(orientation)
    await render()
    sized(852, 393)
    await fire('resize')
    expect(cover()).equals(null)
    await act(async () => {
      orientation.turn('landscape-primary')
    })
    expect(cover()).not.equals(null)
  })

  it('follows orientationchange in a browser without screen.orientation', async function () {
    sized(393, 852)
    holds(undefined, 0)
    await render()
    sized(852, 393)
    await fire('resize')
    expect(cover()).equals(null)
    holds(undefined, 90)
    await fire('orientationchange')
    expect(cover()).not.equals(null)
    holds(undefined, 0)
    sized(393, 852)
    await fire('orientationchange')
    await uncovered()
  })

  it('puts the keyboard away under the cover and keeps what was typed', async function () {
    sized(393, 852)
    const orientation = new FakeOrientation('portrait-primary')
    holds(orientation)
    const input = await render()
    input.focus()
    input.value = 'Mookie'
    expect(document.activeElement).equals(input)
    sized(852, 280)
    await act(async () => {
      orientation.turn('landscape-primary')
    })
    expect(cover()).not.equals(null)
    expect(document.activeElement).equals(document.body)
    sized(393, 852)
    await act(async () => {
      orientation.turn('portrait-primary')
    })
    await uncovered()
    expect(document.querySelector('[aria-label="First Name"]')).equals(input)
    expect(input.value).equals('Mookie')
    // Safari raises no keyboard for a field a script focused.
    expect(document.activeElement).equals(document.body)
  })

  it('leaves the focus on a button, whose press it would end', async function () {
    sized(393, 852)
    const orientation = new FakeOrientation('portrait-primary')
    holds(orientation)
    await act(async () => {
      root.render(
        <ThemeProvider>
          <Pressable accessibilityRole="button" accessibilityLabel="Microphone">
            <Text>Microphone</Text>
          </Pressable>
          <RotateToPortrait />
        </ThemeProvider>
      )
    })
    const button = document.querySelector<HTMLElement>(
      '[aria-label="Microphone"]'
    )!
    button.focus()
    expect(document.activeElement).equals(button)
    sized(852, 393)
    await act(async () => {
      orientation.turn('landscape-primary')
    })
    expect(cover()).not.equals(null)
    expect(document.activeElement).equals(button)
  })

  it('comes up with nothing focused, and blurs nothing', async function () {
    let blurs = 0
    const count = (): void => {
      blurs += 1
    }
    document.addEventListener('focusout', count)
    document.body.addEventListener('blur', count)
    try {
      sized(852, 393)
      holds(new FakeOrientation('landscape-primary'))
      expect(document.activeElement).equals(document.body)
      await render()
      expect(cover()).not.equals(null)
      expect(blurs).equals(0)
    } finally {
      document.removeEventListener('focusout', count)
      document.body.removeEventListener('blur', count)
    }
  })

  it('stops listening once scoring is left', async function () {
    const live = new Map<string, number>()
    const orientation = new FakeOrientation('portrait-primary')
    const watched = [
      ['window', window],
      ['orientation', orientation]
    ] as const
    const tally = (key: string, by: number): void => {
      live.set(key, (live.get(key) ?? 0) + by)
    }
    for (const [name, target] of watched) {
      const add = target.addEventListener.bind(target)
      const remove = target.removeEventListener.bind(target)
      Object.defineProperty(target, 'addEventListener', {
        configurable: true,
        value: (type: string, listener: EventListener) => {
          tally(`${name} ${type}`, 1)
          add(type, listener)
        }
      })
      Object.defineProperty(target, 'removeEventListener', {
        configurable: true,
        value: (type: string, listener: EventListener) => {
          tally(`${name} ${type}`, -1)
          remove(type, listener)
        }
      })
    }
    const counts = (): Array<number | undefined> =>
      ['window resize', 'window orientationchange', 'orientation change'].map(
        key => live.get(key)
      )
    try {
      sized(393, 852)
      holds(orientation)
      await act(async () => {
        root.render(
          <ThemeProvider>
            <Text>Scoring</Text>
          </ThemeProvider>
        )
      })
      const before = counts().map(count => count ?? 0)
      await render()
      expect(counts()).deep.equals(before.map(count => count + 1))
      await act(async () => {
        root.render(
          <ThemeProvider>
            <Text>Scoring</Text>
          </ThemeProvider>
        )
      })
      expect(counts()).deep.equals(before)
    } finally {
      Reflect.deleteProperty(window, 'addEventListener')
      Reflect.deleteProperty(window, 'removeEventListener')
    }
  })

  it('covers the whole page above everything, and goes when turned upright with the screen as it was', async function () {
    let pitches = 0
    sized(393, 852)
    await act(async () => {
      root.render(
        <ThemeProvider>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ball"
            onPress={() => {
              pitches += 1
            }}
          >
            <Text>Ball</Text>
          </Pressable>
          <RotateToPortrait />
        </ThemeProvider>
      )
    })
    expect(cover()).equals(null)
    const ball = document.querySelector<HTMLElement>('[aria-label="Ball"]')!
    sized(852, 393)
    await act(async () => {
      window.dispatchEvent(new window.Event('resize'))
    })
    const shown = cover()!
    expect(shown.textContent).equals(lstrings.scoring_rotate_to_portrait)
    expect(shown.textContent).equals('Rotate to portrait to continue scoring.')
    // Outside the app's tree, last on the page and fixed over all of it, so
    // a tap anywhere lands on it rather than on a control or a sheet.
    expect(host.contains(shown)).equals(false)
    expect(shown.parentElement).equals(document.body)
    expect(document.body.lastElementChild).equals(shown)
    const style = window.getComputedStyle(shown)
    expect(style.position).equals('fixed')
    expect(Number(style.zIndex)).at.least(2147483000)
    for (const side of ['top', 'right', 'bottom', 'left'] as const)
      expect(style[side]).equals('0px')
    expect(shown.getAttribute('aria-modal')).equals('true')
    // The words sit on an opaque card in the theme's page colours.
    const card = shown.querySelector<HTMLElement>(
      '[data-testid="rotate-to-portrait-card"]'
    )!
    expect(card.textContent).equals(lstrings.scoring_rotate_to_portrait)
    expect(window.getComputedStyle(card).backgroundColor).not.equals('')
    // The screen beneath is untouched: the same button, not pressed.
    expect(document.querySelector('[aria-label="Ball"]')).equals(ball)
    expect(pitches).equals(0)
    sized(393, 852)
    await act(async () => {
      window.dispatchEvent(new window.Event('orientationchange'))
    })
    await uncovered()
    expect(document.querySelector('[aria-label="Ball"]')).equals(ball)
    await act(async () => {
      ball.click()
    })
    expect(pitches).equals(1)
  })

  describe('the way it comes and goes', function () {
    onSteadyClock()
    const media = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    let orientation: FakeOrientation
    /** Answers Reduce Motion as asked, until the test ends. */
    const prefer = (reduced: boolean): void => {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: (query: string) => ({
          matches: reduced && query === '(prefers-reduced-motion: reduce)'
        })
      })
    }
    const hold = (held: 'portrait' | 'landscape'): void => {
      if (held === 'portrait') sized(393, 852)
      else sized(852, 393)
      orientation.type = `${held}-primary`
    }
    const turn = async (held: 'portrait' | 'landscape'): Promise<void> => {
      hold(held)
      await act(async () => {
        orientation.turn(orientation.type)
      })
    }
    interface Look {
      opacity: number
      scale: number
      transform: string
    }
    /** How the cover is drawn now. */
    const look = (): Look => {
      const shown = cover()!
      const card = shown.querySelector<HTMLElement>(
        '[data-testid="rotate-to-portrait-card"]'
      )!
      return {
        opacity: Number(shown.style.opacity),
        scale: Number(/scale\(([\d.e-]+)\)/.exec(card.style.transform)?.[1]),
        transform: shown.style.transform
      }
    }
    /** Every look over some time, for as long as the cover is drawn. */
    const watch = async (ms: number): Promise<Look[]> => {
      const looks: Look[] = []
      const end = performance.now() + ms
      while (performance.now() < end && cover() != null) {
        looks.push(look())
        await wait(10)
      }
      return looks
    }
    /** Waits until the cover is drawn part way, and says how. */
    const partWay = async (): Promise<Look> => {
      for (let tries = 0; tries < 100; tries++) {
        const { opacity } = look()
        if (opacity > 0 && opacity < 1) break
        await wait(1)
      }
      return look()
    }
    const comesIn = async (first: Look): Promise<void> => {
      expect(first.opacity).lessThan(1)
      expect(first.scale).within(0.94, 0.9999)
      const looks = [first, ...(await watch(400))]
      expect(looks.some(({ opacity }) => opacity > 0 && opacity < 1)).equals(
        true
      )
      for (const [at, { opacity, scale, transform }] of looks.entries()) {
        // Never past its end, never back, and the blur itself never moves.
        expect(opacity).at.most(1)
        expect(scale).at.most(1)
        expect(transform).equals('')
        if (at === 0) continue
        expect(opacity).at.least(looks[at - 1].opacity)
        expect(scale).at.least(looks[at - 1].scale)
      }
      expect(looks.at(-1)).deep.equals({ opacity: 1, scale: 1, transform: '' })
    }
    beforeEach(function () {
      orientation = new FakeOrientation('portrait-primary')
      holds(orientation)
      hold('portrait')
      prefer(false)
    })
    afterEach(function () {
      if (media != null) Object.defineProperty(window, 'matchMedia', media)
      else Reflect.deleteProperty(window, 'matchMedia')
    })

    it('fades in as its card grows, and settles without passing its end', async function () {
      await render()
      await turn('landscape')
      // It takes every touch from its first frame.
      expect(window.getComputedStyle(cover()!).pointerEvents).not.equals('none')
      await comesIn(look())
    })

    it('comes in the same way when scoring opens already sideways', async function () {
      hold('landscape')
      await render()
      await comesIn(look())
    })

    it('fades out the same way, leaving the screen under it to the next tap', async function () {
      await render()
      await turn('landscape')
      await wait(300)
      const shown = cover()!
      expect(shown.getAttribute('role')).equals('dialog')
      expect(shown.querySelector('[role="alert"]')).not.equals(null)
      await turn('portrait')
      // From the turn itself, not from the end of the fade.
      expect(cover()).equals(shown)
      expect(shown.getAttribute('aria-hidden')).equals('true')
      expect(shown.getAttribute('aria-modal')).equals(null)
      expect(shown.getAttribute('role')).equals(null)
      expect(shown.querySelector('[role="alert"]')).equals(null)
      expect(window.getComputedStyle(shown).pointerEvents).equals('none')
      const going = await partWay()
      expect(going.opacity).lessThan(1)
      expect(going.scale).within(0.94, 0.9999)
      expect(going.transform).equals('')
      await uncovered()
    })

    it('comes back from where it was when turned again as it goes', async function () {
      await render()
      await turn('landscape')
      await wait(300)
      const shown = cover()!
      await turn('portrait')
      const going = await partWay()
      expect(going.opacity).within(0.0001, 0.9999)
      await turn('landscape')
      expect(cover()).equals(shown)
      expect(shown.getAttribute('aria-hidden')).not.equals('true')
      expect(shown.getAttribute('aria-modal')).equals('true')
      expect(window.getComputedStyle(shown).pointerEvents).not.equals('none')
      await wait(400)
      expect(cover()).equals(shown)
      expect(look()).deep.equals({ opacity: 1, scale: 1, transform: '' })
    })

    it('only fades with Reduce Motion on', async function () {
      prefer(true)
      await render()
      await turn('landscape')
      expect(look().opacity).lessThan(1)
      const coming = await watch(300)
      // Seen on its way: the first look is before any frame is drawn.
      expect(coming.some(({ opacity }) => opacity > 0 && opacity < 1)).equals(
        true
      )
      expect(coming.at(-1)?.opacity).equals(1)
      await turn('portrait')
      const going = await watch(400)
      expect(going.some(({ opacity }) => opacity > 0 && opacity < 1)).equals(
        true
      )
      for (const { scale } of [...coming, ...going]) expect(scale).equals(1)
      expect(cover()).equals(null)
    })

    it('hears a changed Reduce Motion setting the next time it comes', async function () {
      await render()
      await turn('landscape')
      expect(look().scale).lessThan(1)
      await turn('portrait')
      await uncovered()
      prefer(true)
      await turn('landscape')
      expect(look().opacity).lessThan(1)
      expect(look().scale).equals(1)
      const coming = await partWay()
      expect(coming.opacity).within(0.0001, 0.9999)
      expect(coming.scale).equals(1)
    })
  })
})
