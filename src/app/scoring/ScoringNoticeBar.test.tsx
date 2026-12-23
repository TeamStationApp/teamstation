import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'

import { endModalAnimations } from '../../test/heldSheets'
import { onSteadyClock } from '../../test/steadyClock'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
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
  let presence: ReturnType<typeof createModalPresence>
  const done: string[] = []
  const draw = async (
    notice: ScoringNotice | null,
    bottom = 0,
    compact?: string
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
              onRuleDone={id => {
                done.push(id)
              }}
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
  it('cross-fades one rule notice with the next', async () => {
    reduced = false
    const rule = (id: string, text: string): ScoringNotice => ({
      kind: 'rule',
      id,
      text
    })
    await draw(rule('7', 'One out.'))
    await settle(500)
    expect(host.textContent).equals('One out.Done')
    await draw(rule('8', 'Two outs.'))
    // What it said fades over what it says.
    expect(host.textContent).includes('One out.')
    expect(host.textContent).includes('Two outs.')
    // Nothing here reports a fade's end: it goes at `FadeView`'s own limit.
    await settle(900)
    expect(host.textContent).equals('Two outs.Done')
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

  const ruleText = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('[data-testid="scoringRuleNoticeText"]')
  /** The Done pill on show, not one in words that gave way to the next. */
  const donePill = (): HTMLElement | null =>
    [
      ...host.querySelectorAll<HTMLElement>(
        '[data-testid="scoring-rule-notice-done"]'
      )
    ].find(node => node.closest('[aria-hidden="true"]') == null) ?? null

  it('holds a rule notice with its Done pill at the right, its text clear of the pill, until Done', async () => {
    done.splice(0)
    await draw({
      kind: 'rule',
      id: '7',
      text: 'Run limit reached — 5 runs. Side retired.'
    })
    const pill = donePill()!
    expect(pill.textContent).equals('Done')
    // 320 less the 72-point pill and an 8-point gap each side of it.
    expect(ruleText()!.style.width).equals('232px')
    expect(ruleText()!.textContent).includes('Run limit reached')
    // The strip passes touches through only around its button (box-none).
    expect(strip().className).not.equals('')
    expect(getComputedStyle(pill).pointerEvents).not.equals('none')
    await act(async () => {
      pill.click()
    })
    expect(done).deep.equals(['7'])
    // A report has no button and takes no touch.
    await draw(report('Saving…'))
    expect(donePill()).equals(null)
    expect(getComputedStyle(bar()!).pointerEvents).equals('none')
  })

  const rule: ScoringNotice = {
    kind: 'rule',
    id: '9',
    text: 'Over the home-run limit — batter out, inning over.'
  }

  it('slides a rule notice away after Done as it came, its text and Done pill where they stood, hidden and untouched', async () => {
    reduced = false
    done.splice(0)
    await draw(rule)
    // It comes up through the strip, not in one jump.
    expect(below()).greaterThan(20)
    await settle(50)
    expect(below()).greaterThan(0).and.lessThan(40)
    await settle(250)
    expect(below()).equals(0)
    await draw(null)
    // Going, it is drawn as it was: the text clear of the Done pill.
    expect(ruleText()?.style.width).equals('232px')
    expect(ruleText()?.textContent).includes('Over the home-run limit')
    const pill = host.querySelector<HTMLElement>(
      '[data-testid="scoring-rule-notice-done"]'
    )!
    expect(pill.textContent).equals('Done')
    expect(getComputedStyle(pill).pointerEvents).equals('none')
    expect(strip().getAttribute('aria-hidden')).equals('true')
    await act(async () => {
      pill.click()
    })
    expect(done).deep.equals([])
    // It slides down the way it came, and goes once it is below the strip.
    await settle(40)
    expect(below()).greaterThan(0).and.lessThan(40)
    await settle(250)
    expect(host.textContent).equals('')
  })

  it('with Reduce Motion on, fades a rule notice in and out where it stands, rather than sliding, and lets it go when its fade ends', async () => {
    reduced = true
    await draw(rule)
    await settle(40)
    // No slide: it stands in the strip, fading in from nothing.
    expect(Number(strip().style.opacity)).greaterThan(0).and.lessThan(1)
    expect(below()).equals(0)
    await settle(250)
    expect(strip().style.opacity).equals('1')
    await draw(null)
    // Going, it is drawn as it was, read by nobody and untouched.
    expect(strip().getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(strip()).pointerEvents).equals('none')
    await settle(30)
    expect(Number(strip().style.opacity)).lessThan(1)
    expect(below()).equals(0)
    expect(host.textContent).includes('Over the home-run limit')
    await settle(250)
    expect(host.textContent).equals('')
  })

  it('keeps a rule notice and its Done pill in the text area, clear of a 48-point bottom inset', async () => {
    await draw(
      { kind: 'rule', id: '8', text: 'Over the home-run limit — batter out.' },
      48
    )
    const row = ruleText()!.parentElement!
    // The row is the 40-point text area at the strip's top; the inset under
    // it is where Android's navigation buttons take a tap.
    expect(getComputedStyle(row).height).equals('40px')
    expect(getComputedStyle(row).flexGrow).not.equals('1')
    expect(
      row.querySelector('[data-testid="scoring-rule-notice-done"]')
    ).not.equals(null)
  })
})
