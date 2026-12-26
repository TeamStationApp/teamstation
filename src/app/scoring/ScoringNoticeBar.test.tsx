import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'

import {
  type FrameClock,
  installFrameClock,
  translationOf
} from '../../test/frameClock'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import type { ScoringNotice } from './scoringNotice'
import { ScoringNoticeBar } from './ScoringNoticeBar'
import { ScoringSheet } from './ScoringSheet'
import { replacedReport } from './sidesSwapped'

const report = (text: string): ScoringNotice => ({ kind: 'report', text })
const luminance = (hex: string): number => {
  const channels = [1, 3, 5].map(start => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

describe('the scoring notice bar', function () {
  let host: HTMLDivElement
  let root: Root
  let reduced: boolean
  let rereads: number
  const draw = async (
    notice: ScoringNotice | null,
    bottom = 0,
    compact?: string,
    centred?: boolean
  ): Promise<void> => {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <ScoringNoticeBar
            reducedMotion={reduced}
            frame={{
              stripTop: 568 - 40 - bottom,
              stripHeight: 40 + bottom,
              fieldWidth: 320
            }}
            notice={notice}
            compact={compact}
            held={
              notice?.kind === 'held'
                ? {
                    state: 'dead',
                    text: notice.text,
                    retry: async () => undefined,
                    discard: async () => true
                  }
                : undefined
            }
            onSettled={() => undefined}
            onReread={() => {
              rereads++
            }}
            centred={centred}
          />
        </ThemeProvider>
      )
    })
  }
  const bar = (): HTMLElement | null =>
    host.querySelector('[data-testid="scoringNotice"]')
  const label = (): HTMLElement =>
    host.querySelector('[aria-label]:not([role="button"])')!
  beforeEach(() => {
    reduced = true
    rereads = 0
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })

  for (const inset of [0, 20, 34])
    it(`fills the reserved strip through the ${inset} point bottom inset`, async () => {
      await draw(report('Saving…'), inset)
      const box = bar()!
      expect([
        box.style.left,
        box.style.width,
        box.style.top,
        box.style.height
      ]).deep.equals(['0px', '320px', `${528 - inset}px`, `${40 + inset}px`])
      expect(getComputedStyle(box).pointerEvents).equals('none')
      expect(box.style.backgroundColor).equals('rgb(255, 211, 77)')
      expect(box.getAttribute('aria-live')).equals('polite')
      expect(label().parentElement!.style.height).equals('40px')
      expect(label().dataset.testid).equals('scoringSaveStatus')
      expect(box.querySelector('[role="button"]')).equals(null)
      await draw(null)
      for (let n = 0; n < 100 && host.textContent !== ''; n++)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      expect(host.textContent).equals('')
    })
  it('has AA contrast in both themes', () => {
    for (const theme of [tsBallpark, tsDark])
      expect(
        (luminance(theme.scoringNoticeFill) + 0.05) /
          (luminance(theme.scoringNoticeText) + 0.05)
      ).at.least(4.5)
  })
  describe('in motion, on a clock turned by hand', function () {
    let clock: FrameClock
    let offsetParent: PropertyDescriptor
    beforeEach(() => {
      reduced = false
      clock = installFrameClock(performance.now())
      // JSDOM lays nothing out, and Reanimated draws what fades out only in
      // a parent that is.
      const proto = window.HTMLElement.prototype
      offsetParent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return this.parentElement
        }
      })
    })
    afterEach(() => {
      clock.restore()
      Object.defineProperty(
        window.HTMLElement.prototype,
        'offsetParent',
        offsetParent
      )
    })
    const pass = async (ms: number): Promise<void> => {
      await act(async () => {
        clock.advance(ms)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    }
    /** The bar, also while it leaves. */
    const strip = (): HTMLElement | undefined =>
      [...host.querySelectorAll<HTMLElement>('div')].find(
        node => node.style.zIndex === '150'
      )
    const drop = (): number => translationOf(strip()!).y
    const solid = (): number => Number(strip()!.style.opacity)
    /** What fades in the bar as `name` says, by Reanimated's own fades. */
    const fading = (name: 'FadeIn' | 'FadeOut'): HTMLElement[] =>
      [...host.querySelectorAll<HTMLElement>('div')].filter(
        node => node.style.animationName === name
      )
    /** The browser ends the fade of what is going. */
    const faded = async (node: HTMLElement): Promise<void> => {
      await act(async () => {
        node.onanimationend!(
          new window.Event('animationend') as unknown as AnimationEvent
        )
      })
    }

    it('slides up into its place, and back down a little faster, and has then gone', async () => {
      await draw(null)
      expect(strip()).equals(undefined)
      await draw(report('First report'))
      expect(drop()).equals(40)
      let last = 40
      for (let ms = 0; ms < 176; ms += 16) {
        await pass(16)
        expect(drop()).at.most(last)
        expect(solid()).equals(1)
        last = drop()
      }
      expect(last, 'still on its way').greaterThan(0).and.lessThan(4)
      await pass(64)
      expect(drop()).equals(0)
      await draw(null)
      await pass(48)
      expect(drop()).greaterThan(0).and.lessThan(40)
      expect(strip()!.textContent).equals('First report')
      expect(strip()!.getAttribute('data-testid')).equals(null)
      expect(getComputedStyle(strip()!).pointerEvents).equals('none')
      // Out in less than the 200 ms it took to come.
      await pass(128)
      expect(strip()).equals(undefined)
      expect(host.textContent).equals('')
    })

    it('only fades with Reduce Motion on', async () => {
      reduced = true
      await draw(report('First report'))
      expect(solid()).equals(0)
      await pass(48)
      expect(solid()).greaterThan(0).and.lessThan(1)
      expect(drop()).equals(0)
      await pass(192)
      expect(solid()).equals(1)
      await draw(null)
      await pass(48)
      expect(solid()).greaterThan(0).and.lessThan(1)
      expect(drop()).equals(0)
      await pass(128)
      expect(strip()).equals(undefined)
    })

    it('stands still as its text changes, the old words fading out where the new fade in', async () => {
      await draw(report('First report'))
      await pass(320)
      const standing = strip()
      expect(fading('FadeIn'), 'the first words come with the bar').length(0)
      await draw(report('Second report'))
      await pass(16)
      expect(strip()).equals(standing)
      expect(drop()).equals(0)
      const [going, ...others] = fading('FadeOut')
      expect(others).length(0)
      expect(going.textContent).equals('First report')
      expect(going.getAttribute('aria-hidden')).equals('true')
      expect(going.style.animationDuration).equals('0.12s')
      const [coming, ...more] = fading('FadeIn')
      expect(more).length(0)
      expect(coming.textContent).equals('Second report')
      expect(coming.style.animationDuration).equals('0.16s')
      expect(standing!.contains(going) && standing!.contains(coming)).equals(
        true
      )
      await faded(going)
      expect(standing!.textContent).equals('Second report')
      expect(drop()).equals(0)
    })

    it('turns back from where it is for a notice that comes as it leaves', async () => {
      await draw(report('First report'))
      await pass(320)
      const leaving = strip()
      await draw(null)
      await pass(48)
      const from = drop()
      expect(from).greaterThan(0).and.lessThan(40)
      await draw(report('Second report'))
      expect(strip()).equals(leaving)
      expect(drop()).equals(from)
      await pass(48)
      expect(drop()).lessThan(from)
      expect(fading('FadeOut').map(node => node.textContent)).deep.equals([
        'First report'
      ])
      await faded(fading('FadeOut')[0])
      await pass(320)
      expect(strip()).equals(leaving)
      expect(drop()).equals(0)
      expect(bar()!.textContent).equals('Second report')
    })

    it('leaves with a held line’s button and words as they were, taking no press', async () => {
      await draw({ kind: 'held', text: 'Not sent: Refused lineup' })
      await pass(320)
      const button = host.querySelector('[data-testid="heldGameMessage"]')!
      expect(getComputedStyle(strip()!.children[0]).pointerEvents).equals(
        'auto'
      )
      await draw(null)
      await pass(48)
      expect(drop()).greaterThan(0)
      expect(host.querySelector('[data-testid="heldGameMessage"]')).equals(
        button
      )
      expect(button.textContent).equals('Not sent: Refused lineup')
      expect(fading('FadeOut')).length(0)
      for (const node of [strip()!, strip()!.children[0], button])
        expect(getComputedStyle(node).pointerEvents).equals('none')
      await pass(128)
      expect(host.textContent).equals('')
    })

    it('keeps a held line’s sheet open as its words change', async () => {
      await draw({ kind: 'held', text: 'Not sent: Refused lineup' })
      await pass(320)
      const button = host.querySelector<HTMLElement>(
        '[data-testid="heldGameMessage"]'
      )!
      await act(async () => {
        button.click()
      })
      const modal = document.querySelector('[aria-modal="true"]')!
      expect(modal.textContent).includes('Not sent: Refused lineup')
      await draw({ kind: 'held', text: 'Not sent: Refused play' })
      expect(document.querySelector('[aria-modal="true"]')).equals(modal)
      expect(modal.textContent).includes('Not sent: Refused play')
      expect(host.querySelector('[data-testid="heldGameMessage"]')).equals(
        button
      )
      const [going, ...others] = fading('FadeOut')
      expect(others).length(0)
      expect(going.textContent).equals('Not sent: Refused lineup')
      expect(button.contains(going)).equals(true)
      await faded(going)
      expect(button.textContent).equals('Not sent: Refused play')
    })

    it('keeps a read-again line’s button as its words change, and leaves with it, taking no press', async () => {
      const swapped: ScoringNotice = { kind: 'reread', text: 'Swapped.' }
      await draw(swapped)
      await pass(320)
      const button = host.querySelector('[data-testid="gameReplacedMessage"]')!
      await draw({ kind: 'reread', text: 'Swapped and reset.' })
      expect(host.querySelector('[data-testid="gameReplacedMessage"]')).equals(
        button
      )
      const [going, ...others] = fading('FadeOut')
      expect(others).length(0)
      expect(going.textContent).equals('Swapped.')
      await faded(going)
      expect(button.textContent).equals('Swapped and reset.')
      await draw(null)
      await pass(48)
      expect(drop()).greaterThan(0)
      expect(strip()!.contains(button)).equals(true)
      expect(getComputedStyle(button).pointerEvents).equals('none')
      await pass(128)
      expect(host.textContent).equals('')
    })

    it('fades a held line’s button out with its words when a report takes its place', async () => {
      await draw({ kind: 'held', text: 'Not sent: Refused lineup' })
      await pass(320)
      const standing = strip()
      await draw(report('Second report'))
      await pass(16)
      expect(strip()).equals(standing)
      expect(drop()).equals(0)
      const [going, ...others] = fading('FadeOut')
      expect(others).length(0)
      expect(going.querySelector('[role="button"]')?.textContent).equals(
        'Not sent: Refused lineup'
      )
      expect(getComputedStyle(standing!).pointerEvents).equals('none')
      await faded(going)
      expect(standing!.textContent).equals('Second report')
      expect(standing!.querySelector('[role="button"]')).equals(null)
    })
  })
  it('shows full details and the discard and retry choices from the held button', async () => {
    await draw({ kind: 'held', text: 'Not sent: Refused lineup' })
    expect(bar()).equals(null)
    const button = host.querySelector<HTMLElement>(
      '[data-testid="heldGameMessage"]'
    )!
    await act(async () => {
      button.click()
    })
    const modal = document.querySelector('[aria-modal="true"]')!
    expect(modal.textContent).includes('Not sent: Refused lineup')
    expect(modal.textContent).includes('Try Again')
    expect(modal.textContent).includes("Use Server's Copy")
  })

  it('reads the game again when that line is pressed, and says so in its short form too', async () => {
    const text = 'x'.repeat(200)
    const prototype = HTMLElement.prototype
    const old = Object.getOwnPropertyDescriptor(prototype, 'scrollHeight')
    Object.defineProperty(prototype, 'scrollHeight', {
      configurable: true,
      get: () => 48
    })
    try {
      await draw({ kind: 'reread', text })
    } finally {
      if (old != null) Object.defineProperty(prototype, 'scrollHeight', old)
      else Reflect.deleteProperty(prototype, 'scrollHeight')
    }
    expect(bar()).equals(null)
    const button = host.querySelector<HTMLElement>('[role="button"]')!
    expect(button.dataset.testid).equals('gameReplacedMessage')
    expect(button.getAttribute('aria-label')).equals('Read the game again')
    expect(button.textContent).equals(
      'Tap to read the game again. Unsaved changes are dropped.'
    )
    expect(button.closest('[aria-live="polite"]')).not.equals(null)
    await act(async () => {
      button.click()
    })
    expect(rereads).equals(1)
  })

  it('centres its words in a taller bar only when asked', async () => {
    const top = (): string => getComputedStyle(label().parentElement!).marginTop
    await draw(report('First report'), 8)
    expect(top()).equals('0px')
    await draw(report('First report'), 8, undefined, true)
    expect(top()).equals('4px')
  })

  it('fits at 13, 12 or 11 points and summarizes a detail that still overflows, retaining its accessible label', async () => {
    const prototype = HTMLElement.prototype
    const old = Object.getOwnPropertyDescriptor(prototype, 'scrollHeight')
    let largest = 13
    Object.defineProperty(prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return parseFloat(this.style.fontSize) > largest ? 48 : 32
      }
    })
    try {
      for (largest of [13, 12, 11, 10]) {
        const full = 'Not saved: ' + 'x'.repeat(350) + largest
        await draw(report(full))
        expect(label().style.fontSize).equals(
          `${largest < 11 ? 13 : largest}px`
        )
        expect(label().getAttribute('aria-label')).equals(full)
        expect(label().textContent).equals(
          largest < 11 ? 'The server could not save these changes.' : full
        )
      }
    } finally {
      if (old != null) Object.defineProperty(prototype, 'scrollHeight', old)
      else Reflect.deleteProperty(prototype, 'scrollHeight')
    }
  })
  it('measures native overflow without dropping below 11 and keeps a complete actionable summary', async () => {
    const os = Platform.OS
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    const full = 'Not sent: ' + 'x'.repeat(350)
    try {
      await draw({ kind: 'held', text: full })
      for (const size of [13, 12, 11]) {
        interface Fiber {
          memoizedProps?: {
            style?: { fontSize?: number }
            onTextLayout?: (event: {
              nativeEvent: { lines: Array<{ width: number }> }
            }) => void
          }
          sibling?: Fiber
          child?: Fiber
          stateNode?: { current: Fiber }
        }
        const key = Object.keys(host).find(k =>
          k.startsWith('__reactContainer$')
        )!
        const current = (host as unknown as Record<string, Fiber>)[key]
          .stateNode!.current
        const find = (node?: Fiber): Fiber | undefined =>
          node == null
            ? undefined
            : node.memoizedProps?.onTextLayout != null
              ? node
              : (find(node.child) ?? find(node.sibling))
        const measuring = find(current)?.memoizedProps
        expect(measuring?.style?.fontSize).equals(size)
        await act(async () => {
          measuring!.onTextLayout!({
            nativeEvent: {
              lines: [{ width: 304 }, { width: 304 }, { width: 304 }]
            }
          })
        })
      }
      expect(
        host.querySelector('[aria-label="' + full + '"]')?.textContent
      ).equals('Edits not sent. Tap for details.')
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: os })
    }
  })
  it('displays concise counts while announcing the complete replacement report', async () => {
    for (const [lost, unsure, summary] of [
      [0, 0, 'Home and away were swapped and the game was reset.'],
      [1, 0, 'Reset and swapped. 1 edit lost.'],
      [2, 1, 'Reset and swapped. 2 edits lost. 1 unconfirmed.'],
      [0, 2, 'Reset and swapped. 2 unconfirmed.']
    ] as const) {
      const { text, compact } = replacedReport(
        { reset: true, swapped: true },
        lost,
        unsure
      )
      await draw(report(text), 0, compact)
      expect(label().textContent).equals(summary)
      expect(label().getAttribute('aria-label')).equals(text)
    }
  })

  it('places the optional notice after the sheet content within the modal window', async () => {
    for (const visible of [true, false]) {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <ScoringSheet
              title="Set Team Rosters"
              onClose={() => undefined}
              notice={
                visible ? <Text testID="notice-slot">Report</Text> : undefined
              }
            >
              <Text>Roster editor</Text>
            </ScoringSheet>
          </ThemeProvider>
        )
      })
      const modal = document.querySelector('[aria-modal="true"]')!
      const slot = modal.querySelector('[data-testid="notice-slot"]')
      expect(slot != null).equals(visible)
      if (slot != null)
        expect(slot.parentElement?.lastElementChild).equals(slot)
    }
  })
})
