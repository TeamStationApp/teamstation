import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Dimensions, Platform, Text } from 'react-native'

import { endModalAnimations } from '../../test/heldSheets'
import { onSteadyClock } from '../../test/steadyClock'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { lstrings } from '../locales/strings'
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
  onSteadyClock()
  let host: HTMLDivElement
  let root: Root
  let reduced: boolean
  let stands: boolean
  let rereads: number
  let presence: ReturnType<typeof createModalPresence>
  const draw = async (
    notice: ScoringNotice | null,
    bottom = 0,
    compact?: string,
    centred?: boolean
  ): Promise<void> => {
    await act(async () => {
      root.render(
        <ModalPresenceProvider presence={presence}>
          <ThemeProvider>
            <ScoringNoticeBar
              stands={stands}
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
        </ModalPresenceProvider>
      )
    })
  }
  const bar = (): HTMLElement | null =>
    host.querySelector('[data-testid="scoringNotice"]')
  /** The words on show, not those they took the place of. */
  const label = (): HTMLElement =>
    [
      ...host.querySelectorAll<HTMLElement>('[aria-label]:not([role="button"])')
    ].find(node => node.closest('[aria-hidden="true"]') == null)!
  const settle = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  /** The bar itself, whatever its notice and on its way out too. */
  const strip = (): HTMLElement => host.firstElementChild as HTMLElement
  /** How far below its place the bar is drawn. */
  const below = (): number =>
    Number(/translateY\(([\d.e-]+)px\)/.exec(strip().style.transform)?.[1])
  beforeEach(() => {
    reduced = true
    stands = false
    rereads = 0
    presence = createModalPresence(1000)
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
      await settle(200)
      expect(host.textContent).equals('')
    })
  it('has AA contrast in both themes', () => {
    for (const theme of [tsBallpark, tsDark])
      expect(
        (luminance(theme.scoringNoticeFill) + 0.05) /
          (luminance(theme.scoringNoticeText) + 0.05)
      ).at.least(4.5)
  })
  it('slides up from the strip’s bottom edge and back down, taking no taps', async () => {
    reduced = false
    await draw(null)
    expect(strip()).equals(null)
    await draw(report('First report'))
    expect(below()).greaterThan(20)
    await settle(50)
    expect(below()).greaterThan(0).and.lessThan(40)
    await settle(250)
    expect(below()).equals(0)
    await draw(null)
    expect(bar(), 'no longer the notice on show').equals(null)
    expect(strip().getAttribute('aria-hidden')).equals('true')
    expect(strip().textContent).equals('First report')
    expect(getComputedStyle(strip()).pointerEvents).equals('none')
    await settle(40)
    expect(below()).greaterThan(0).and.lessThan(40)
    await settle(250)
    expect(host.textContent).equals('')
  })
  it('slides in a notice there from the first draw, unless it stands with its sheet', async () => {
    reduced = false
    await draw(report('Swapped'))
    expect(below()).greaterThan(20)
    await act(async () => {
      root.unmount()
    })
    root = createRoot(host)
    stands = true
    await draw(report('Swapped'))
    expect(below()).equals(0)
    await settle(50)
    expect(below()).equals(0)
  })
  it('turns back from where it is when a notice returns as it leaves', async () => {
    reduced = false
    await draw(report('First report'))
    await settle(300)
    await draw(null)
    await settle(40)
    const low = below()
    expect(low).greaterThan(0).and.lessThan(40)
    await draw(report('Second report'))
    expect(below()).lessThan(40)
    await settle(350)
    expect(below()).equals(0)
    expect(label().textContent).equals('Second report')
    expect(bar()).not.equals(null)
  })
  it('stays still as its words cross-fade', async () => {
    reduced = false
    await draw(report('First report'))
    await settle(300)
    await draw(report('Second report'))
    expect(below()).equals(0)
    expect(label().textContent).equals('Second report')
    expect(host.textContent, 'the old over the new').includes('First report')
    await settle(60)
    expect(below()).equals(0)
    await settle(250)
    expect(host.textContent).equals('Second report')
  })
  it('only fades in its place with Reduce Motion on', async () => {
    await draw(report('First report'))
    await settle(40)
    const opacity = Number(strip().style.opacity)
    expect(opacity).greaterThan(0).and.lessThan(1)
    expect(below()).equals(0)
    await settle(250)
    expect(strip().style.opacity).equals('1')
    await draw(null)
    await settle(30)
    expect(Number(strip().style.opacity)).lessThan(1)
    expect(below()).equals(0)
    await settle(250)
    expect(host.textContent).equals('')
  })
  it('keeps an open sheet through new words, and the notice until its sheet has gone', async () => {
    await draw({ kind: 'held', text: 'Not sent: Refused lineup' })
    const button = (): HTMLElement =>
      host.querySelector<HTMLElement>('[data-testid="heldGameMessage"]')!
    await act(async () => {
      button().click()
    })
    const modal = (): Element | null =>
      document.querySelector('[aria-modal="true"]')
    expect(modal()).not.equals(null)
    await draw({ kind: 'held', text: 'Not sent: Refused play' })
    expect(modal()?.textContent).includes('Not sent: Refused play')
    // The hold ends under the open sheet: neither goes in one frame.
    await draw(null)
    await settle(300)
    expect(modal()).not.equals(null)
    expect(label().textContent).equals('Not sent: Refused play')
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Cancel"]')!.click()
    })
    expect(host.textContent).includes('Refused play')
    await act(async () => {
      endModalAnimations()
    })
    await settle(250)
    expect(modal()).equals(null)
    expect(host.textContent).equals('')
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
  interface NativeText {
    children?: React.ReactNode
    style?: { fontSize?: number; lineHeight?: number }
    numberOfLines?: number
    adjustsFontSizeToFit?: boolean
    allowFontScaling?: boolean
    onTextLayout?: (event: {
      nativeEvent: { lines: Array<{ width: number }> }
    }) => void
  }
  /**
   * The bar as a phone draws it: the copy that is measured, while there is
   * one, and the words on show, by the props a phone's text gets.
   */
  const nativeWords = (): { measured?: NativeText; shown: NativeText } => {
    interface Fiber {
      memoizedProps?: NativeText
      sibling?: Fiber
      child?: Fiber
      stateNode?: { current: Fiber }
    }
    const key = Object.keys(host).find(k => k.startsWith('__reactContainer$'))!
    const texts: NativeText[] = []
    const walk = (node?: Fiber): void => {
      if (node == null) return
      const props = node.memoizedProps
      if (props?.onTextLayout != null || props?.numberOfLines != null)
        texts.push(props)
      walk(node.child)
      walk(node.sibling)
    }
    walk((host as unknown as Record<string, Fiber>)[key].stateNode!.current)
    return {
      measured: texts.find(props => props.onTextLayout != null),
      shown: texts.find(props => props.numberOfLines != null)!
    }
  }
  /** Runs `work` as on a phone set to `fontScale`. */
  const onPhone = async (
    os: 'ios' | 'android',
    fontScale: number,
    work: () => Promise<void>
  ): Promise<void> => {
    const web = Platform.OS
    const get = Dimensions.get.bind(Dimensions)
    const window = { ...Dimensions.get('window'), fontScale }
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os })
    Dimensions.get = () => window
    try {
      await work()
    } finally {
      Dimensions.get = get
      Object.defineProperty(Platform, 'OS', { configurable: true, value: web })
    }
  }
  /** Lays the measured copy out until it fits two lines at `fits` points. */
  const layOut = async (fits: number): Promise<number[]> => {
    const tried: number[] = []
    for (;;) {
      const { measured } = nativeWords()
      const size = measured?.style?.fontSize
      if (measured == null || size == null || tried.at(-1) === size)
        return tried
      tried.push(size)
      await act(async () => {
        measured.onTextLayout!({
          nativeEvent: {
            lines: Array.from({ length: size > fits ? 3 : 2 }, () => ({
              width: 300
            }))
          }
        })
      })
    }
  }
  for (const os of ['ios', 'android'] as const)
    it(`U19: leaves the size to its own measure on ${os}, where the system shrinks words that fit`, async () => {
      const text = 'Home and away were swapped. Tap to read the game again.'
      await onPhone(os, 1, async () => {
        await draw({ kind: 'reread', text }, 8, undefined, true)
        expect(nativeWords().shown.adjustsFontSizeToFit).equals(undefined)
        expect(await layOut(12)).deep.equals([13, 12])
        const { shown } = nativeWords()
        expect(shown.children).equals(text)
        expect(shown.style!.fontSize).equals(12)
        expect(shown.numberOfLines).equals(2)
        // The two copies are drawn alike, so what was measured is what shows.
        expect(nativeWords().measured!.style!.lineHeight).equals(
          shown.style!.lineHeight
        )
        expect(await layOut(10)).deep.equals([12, 11])
        expect(nativeWords().shown.children).equals(
          'Tap to read the game again. Unsaved changes are dropped.'
        )
        expect(nativeWords().shown.style!.fontSize).equals(13)
      })
    })
  for (const os of ['ios', 'android'] as const)
    for (const [scale, first] of [
      [0.8, 13],
      [1, 13],
      [1.12, 15],
      [1.35, 16],
      [1.64, 16],
      [3.12, 16]
    ])
      it(`U20: holds two whole lines at text size ${scale} on ${os}, never smaller than at the ordinary size`, async () => {
        await onPhone(os, scale, async () => {
          for (const notice of [
            report(lstrings.scoring_roster_conflict),
            { kind: 'held', text: 'Not sent: Refused lineup' } as const
          ]) {
            await draw(notice, 8, undefined, true)
            const { measured, shown } = nativeWords()
            for (const words of [measured!, shown]) {
              // The system would scale the words past the bar's one height.
              expect(words.allowFontScaling).equals(false)
              expect(words.style!.fontSize).equals(first)
              expect(words.style!.lineHeight! * 2).at.most(40)
              expect(words.style!.lineHeight!).at.least(first * 1.2)
            }
            // What fits at the ordinary size's 12 points shows at 12 here.
            await layOut(12)
            expect(nativeWords().shown.style!.fontSize).equals(12)
            expect(nativeWords().shown.children).equals(notice.text)
            // Its short words, which every size has room for.
            await layOut(10)
            expect(nativeWords().shown.style!.fontSize).equals(13)
            expect(nativeWords().shown.children).equals(
              notice.kind === 'held'
                ? 'Edits not sent. Tap for details.'
                : lstrings.scoring_roster_conflict_short
            )
            await draw(null)
            await settle(250)
          }
        })
      })
  // The header's band and its room beside Back as an iPhone 15 draws them, and
  // how wide the longest line's words are at 13 points.
  for (const [scale, band, room] of [
    [1, 48, 301],
    [1.35, 61, 287],
    [1.64, 79, 270],
    [1.94, 94, 256],
    [3.12, 100, 240]
  ])
    it(`U22: gives Coach Game’s words the band’s height at text size ${scale}, so its narrower band makes none smaller`, async () => {
      const wide = 565
      await onPhone('ios', scale, async () => {
        await draw(
          report(lstrings.scoring_roster_conflict),
          band - 40,
          undefined,
          true
        )
        for (let size: number | undefined; ;) {
          const { measured } = nativeWords()
          const tried = measured?.style?.fontSize
          if (measured == null || tried == null || tried === size) break
          size = tried
          await act(async () => {
            measured.onTextLayout!({
              nativeEvent: {
                lines: Array.from(
                  { length: Math.ceil((wide * tried) / 13 / room) },
                  () => ({ width: room })
                )
              }
            })
          })
        }
        const { shown } = nativeWords()
        expect(shown.children).equals(lstrings.scoring_roster_conflict)
        const { fontSize, lineHeight } = shown.style!
        expect(fontSize).at.least(scale === 1 ? 13 : 14)
        expect(shown.numberOfLines! * lineHeight!).at.most(band - 8)
        expect(shown.numberOfLines! * room).at.least((wide * fontSize!) / 13)
      })
    })
  it('U22: keeps the scoring screen’s words to two lines, over the inset at its foot', async () => {
    await onPhone('ios', 3.12, async () => {
      await draw(report(lstrings.scoring_roster_conflict), 34)
      expect(nativeWords().shown.numberOfLines).equals(2)
    })
  })
  /** Draws `work` where no words fit two lines at the smallest size. */
  const withoutRoom = async (work: () => Promise<void>): Promise<void> => {
    const prototype = HTMLElement.prototype
    const old = Object.getOwnPropertyDescriptor(prototype, 'scrollHeight')
    Object.defineProperty(prototype, 'scrollHeight', {
      configurable: true,
      get: () => 48
    })
    try {
      await work()
    } finally {
      if (old != null) Object.defineProperty(prototype, 'scrollHeight', old)
      else Reflect.deleteProperty(prototype, 'scrollHeight')
    }
  }
  const reread = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('[data-testid="gameReplacedMessage"]')
  const press = async (button: HTMLElement): Promise<void> => {
    await act(async () => {
      button.click()
    })
  }
  it('U9: reads the game again once for each press of that line, and for none as it leaves', async () => {
    const text = 'This game was reset. Tap to read the game again.'
    await draw({ kind: 'reread', text })
    await settle(250)
    const button = reread()!
    expect(bar(), 'a button, not a report').equals(null)
    expect(button.getAttribute('role')).equals('button')
    expect(button.getAttribute('aria-label')).equals('Read the game again')
    expect(button.textContent).equals(text)
    expect(button.closest('[aria-live="polite"]')).equals(strip())
    // The strip lets taps by, and what it holds takes them.
    expect(
      getComputedStyle(strip().firstElementChild!).pointerEvents
    ).not.equals('none')
    await press(button)
    expect(rereads).equals(1)
    await press(button)
    expect(rereads).equals(2)
    // New words keep the button.
    await draw({ kind: 'reread', text: 'Swapped as well.' })
    expect(reread()).equals(button)
    // Another line takes its place: it fades out, and answers nothing.
    await draw(report('Offline'))
    expect(button.isConnected).equals(true)
    await press(button)
    expect(rereads).equals(2)
    await settle(250)
    expect(reread()).equals(null)
    expect(host.textContent).equals('Offline')
    // The bar leaves with it, and it answers nothing either.
    await draw({ kind: 'reread', text })
    await settle(250)
    const leaving = reread()!
    await draw(null)
    expect(leaving.isConnected).equals(true)
    expect(getComputedStyle(strip()).pointerEvents).equals('none')
    await press(leaving)
    expect(rereads).equals(2)
    await settle(250)
    expect(host.textContent).equals('')
  })
  it('U9: centres its words in a taller bar only when asked', async () => {
    const words = (): CSSStyleDeclaration => label().parentElement!.style
    await draw(report('First report'), 8)
    expect(words().marginTop).equals('')
    expect(words().height).equals('40px')
    await draw(report('First report'), 8, undefined, true)
    expect(words().marginTop).equals('4px')
    expect(words().height).equals('40px')
    expect(strip().style.height).equals('48px')
  })
  it('U9: says a read-again line and a conflict in their own short forms where they do not fit, read out whole', async () => {
    await withoutRoom(async () => {
      const text = 'Home and away were swapped. '.repeat(6)
      await draw({ kind: 'reread', text })
      expect(label().textContent).equals(
        'Tap to read the game again. Unsaved changes are dropped.'
      )
      expect(label().getAttribute('aria-label')).equals(text)
      for (const centred of [false, true]) {
        await draw(null)
        await settle(250)
        await draw(
          report(lstrings.scoring_roster_conflict),
          8,
          undefined,
          centred
        )
        expect(label().textContent).equals(
          'Someone else edited this roster. Cancel takes theirs.'
        )
        expect(label().getAttribute('aria-label')).equals(
          'Someone else edited this roster. Saving may overwrite their changes. Cancel takes theirs.'
        )
      }
      await draw(report('Another update'))
      expect(label().textContent).equals('A queued game update was reported.')
    })
    // Where it fits, it is said whole.
    await draw(null)
    await settle(250)
    await draw(report(lstrings.scoring_roster_conflict))
    expect(label().textContent).equals(lstrings.scoring_roster_conflict)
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
