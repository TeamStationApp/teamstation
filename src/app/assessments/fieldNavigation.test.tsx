/* eslint-disable @typescript-eslint/unbound-method -- Preserve and restore API functions in the test harness. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { AccessibilityInfo, Platform, Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { fieldExample } from '../../test/assessmentExamples'
import { button, click, mountAssessment } from '../../test/assessmentUiHarness'
import { responderDrag } from '../../test/responderDrag'
import { EXIT_MS } from '../components/stateMotion'
import { LeagueDraftScreen } from '../drafts/LeagueDraftScreen'
import { AssessmentEntry } from './AssessmentEntry'
import { AssessmentTable } from './AssessmentTable'

const reduceMotionQuery = AccessibilityInfo.isReduceMotionEnabled
const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** Sizes the window, as `useWindowDimensions` reads it, until `restore`. */
function windowWidth(width: number): () => void {
  const old = Object.getOwnPropertyDescriptor(
    document.documentElement,
    'clientWidth'
  )
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => width
  })
  window.dispatchEvent(new window.Event('resize'))
  return () => {
    if (old != null)
      Object.defineProperty(document.documentElement, 'clientWidth', old)
    else
      delete (document.documentElement as unknown as Record<string, unknown>)
        .clientWidth
    window.dispatchEvent(new window.Event('resize'))
  }
}

describe('league field navigation', () => {
  let close: (() => Promise<void>) | undefined
  afterEach(async () => {
    await close?.()
    close = undefined
  })
  it('opens a listed draft by identity', async () => {
    const client = {
      drafts: {
        list: async () => ({
          drafts: [{ id: 'winter', name: 'Winter draft', state: 'setup' }]
        })
      }
    } as unknown as TeamStationClient
    let id: string | undefined
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        userId="manager"
        onAssessment={() => {}}
        onOpen={value => {
          id = value
        }}
        onBack={() => {}}
      />
    )
    await click('Winter draft')
    expect(id).eq('winter')
  })
  it('scrolls the header with the score columns while the player number stays fixed', async () => {
    close = await mountAssessment(
      <AssessmentTable
        fixedHeading={<Text>Number</Text>}
        headings={<Text testID="table-heading">Skill</Text>}
        fixedRows={<Text>10</Text>}
        rows={<Text testID="score-column">4</Text>}
      />
    )
    const cell = document.querySelector<HTMLElement>(
      '[data-testid="assessment-column-data"]'
    )!
    const heading = document.querySelector<HTMLElement>(
      '[data-testid="assessment-column-headings"]'
    )!
    // jsdom's scroll method is a no-op. Record the scroll requested by RN Web.
    Object.defineProperty(heading, 'scroll', {
      configurable: true,
      value: (to: ScrollToOptions) => {
        heading.scrollLeft = to.left ?? 0
      }
    })
    await act(async () => {
      cell.scrollLeft = 120
      cell.dispatchEvent(new window.Event('scroll'))
      await new Promise(resolve => setTimeout(resolve, 150))
    })
    expect(heading.scrollLeft).eq(120)
  })
  it('scrolls the score columns with a heading the browser brings into view, and not back to headings that stop short', async () => {
    close = await mountAssessment(
      <AssessmentTable
        fixedHeading={<Text>Number</Text>}
        headings={<Text>Skill</Text>}
        fixedRows={<Text>10</Text>}
        rows={<Text>4</Text>}
      />
    )
    const [heading, cell] = ['headings', 'data'].map(part =>
      document.querySelector<HTMLElement>(
        `[data-testid="assessment-column-${part}"]`
      )!
    )
    let furthest = 400
    // jsdom lays nothing out and its scroll method is a no-op.
    for (const node of [heading, cell])
      Object.defineProperty(node, 'scroll', {
        configurable: true,
        value: (to: ScrollToOptions) => {
          const most = node === heading ? furthest : 400
          node.scrollLeft = Math.min(to.left ?? 0, most)
        }
      })
    Object.defineProperty(heading, 'offsetWidth', { value: 200 })
    Object.defineProperty(heading, 'scrollWidth', {
      get: () => 200 + furthest
    })
    const scrolled = async (node: HTMLElement, left: number): Promise<void> => {
      await act(async () => {
        node.scrollLeft = left
        node.dispatchEvent(new window.Event('scroll'))
        await new Promise(resolve => setTimeout(resolve, 150))
      })
    }
    await scrolled(heading, 180)
    expect(cell.scrollLeft).eq(180)
    await scrolled(heading, 60)
    expect(cell.scrollLeft).eq(60)
    // Narrower headings are cut short of the data, which stays where it is.
    furthest = 100
    await scrolled(cell, 300)
    expect(heading.scrollLeft).eq(100)
    await scrolled(heading, 100)
    expect(cell.scrollLeft).eq(300)
    // On a phone the headings never lead.
    const previous = Platform.OS
    Platform.OS = 'ios'
    try {
      await scrolled(heading, 20)
    } finally {
      Platform.OS = previous
    }
    expect(cell.scrollLeft).eq(300)
  })
  it('opens the rating sheet from the header and switches station once the sheet has left', async () => {
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    try {
      close = await mountAssessment(
        <AssessmentEntry
          data={fieldExample()}
          userId="cal"
          onWrite={async () => ({ version: 2 })}
        />
      )
      await click('Rating station, Throwing')
      const sheet = document.querySelector<
        HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
      >('[data-testid="assessment-station-sheet"]')!
      await act(async () => {
        sheet.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 600, width: 390, height: 200 } }
        })
      })
      await wait(50)
      expect(sheet.contains(button('Fielding'))).eq(true)
      expect(button('Throwing').getAttribute('aria-selected')).eq('true')
      expect(sheet.textContent).contains('First touch')
      await click('Fielding')
      // Still the old station while the sheet slides off.
      expect(button('Rating station, Throwing')).not.eq(null)
      expect(
        document.querySelector('[data-testid="assessment-station-sheet"]')
      ).not.eq(null)
      await wait(400)
      expect(button('Rating station, Fielding')).not.eq(null)
      expect(
        document.querySelector('[data-testid="assessment-station-sheet"]')
      ).eq(null)
      expect(
        document.querySelector('[aria-label="Fielding for Ted Williams"]')
      ).not.eq(null)
    } finally {
      AccessibilityInfo.isReduceMotionEnabled = reduceMotionQuery
    }
  })
  it('has no inline station menu and no press-and-drag selection on the header', async () => {
    close = await mountAssessment(
      <AssessmentEntry
        data={fieldExample()}
        userId="cal"
        onWrite={async () => ({ version: 2 })}
      />
    )
    const header = button('Rating station, Throwing')
    await responderDrag(header, [
      [40, 100],
      [40, 140],
      [40, 220]
    ])
    expect(button('Rating station, Throwing')).not.eq(null)
    for (const id of [
      'assessment-station-options',
      'assessment-station-viewport'
    ])
      expect(document.querySelector(`[data-testid="${id}"]`)).eq(null)
    // Opened, the choices are in the sheet only, and the backdrop closes it.
    await click('Rating station, Throwing')
    const sheet = document.querySelector(
      '[data-testid="assessment-station-sheet"]'
    )!
    for (const name of ['Throwing', 'Fielding'])
      expect(sheet.contains(button(name))).eq(true)
    await click('Close ratings')
    expect(
      document.querySelector('[data-testid="assessment-station-sheet"]')
    ).eq(null)
    expect(button('Rating station, Throwing')).not.eq(null)
  })
  it("keeps the wheel beside the player, at the row's right, on a wide screen and on a phone", async () => {
    for (const width of [1024, 390]) {
      const restore = windowWidth(width)
      try {
        close = await mountAssessment(
          <AssessmentEntry
            data={fieldExample()}
            userId="cal"
            onWrite={async () => ({ version: 2 })}
          />
        )
        const slot = document.querySelectorAll<HTMLElement>(
          '[data-testid="assessment-save-status"]'
        )[1]
        const row = slot.parentElement!.parentElement!
        expect(getComputedStyle(row).flexDirection, String(width)).eq('row')
        const heading = [...document.querySelectorAll('div')].some(
          node => node.textContent === 'Rating'
        )
        expect(heading, String(width)).eq(true)
        const wheel = document.querySelector<HTMLElement>(
          '[aria-label="Throwing for Ted Williams"]'
        )!
        // The numbers sit at half the pitch, so the wheel is half as wide.
        expect(wheel.style.width).eq('140px')
        await close()
        close = undefined
      } finally {
        restore()
      }
    }
  })
  it("keeps a row's height while its number shows the save, and opens actions for a failed save", async () => {
    const answers: Array<(fail: boolean) => void> = []
    close = await mountAssessment(
      <AssessmentEntry
        data={fieldExample()}
        userId="cal"
        onWrite={async () =>
          await new Promise((resolve, reject) => {
            answers.push(fail => {
              if (fail) reject(Error('Connection interrupted'))
              else resolve({ version: 2 })
            })
          })
        }
      />
    )
    const wheel = document.querySelector(
      '[aria-label="Throwing for Ted Williams"]'
    )!
    // The status slot sits on the player's own line, inside the row.
    const slot = (): HTMLElement =>
      document.querySelectorAll<HTMLElement>(
        '[data-testid="assessment-save-status"]'
      )[1]
    const row = slot().parentElement!.parentElement!.parentElement!
    expect(row.textContent).contains('Ted Williams')
    const shape = (): string[] => [
      String(row.childElementCount),
      slot().style.width,
      slot().style.minHeight
    ]
    const idle = shape()
    expect(idle[0]).eq('1')
    expect(idle[2]).not.eq('')
    // An idle slot is the player's number alone, nothing that animates.
    expect(slot().childElementCount).eq(1)
    expect(slot().textContent).eq('10')
    const mark = (label: 'Saving' | 'Saved'): Element | null =>
      slot().querySelector('[aria-label="' + label + '"]')
    const step = async (): Promise<void> => {
      await act(async () => {
        wheel.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true
          })
        )
      })
    }
    await step()
    expect(mark('Saving')).not.eq(null)
    expect(mark('Saved')).eq(null)
    expect(shape()).deep.eq(idle)
    await wait(200)
    await act(async () => {
      answers.shift()!(false)
    })
    // The spinner fades out as the check fades in over it.
    expect(mark('Saved')).not.eq(null)
    expect(mark('Saving')).not.eq(null)
    expect(shape()).deep.eq(idle)
    await wait(1700)
    expect(mark('Saving')).eq(null)
    expect(mark('Saved')).not.eq(null)
    await wait(900)
    expect(mark('Saved')).eq(null)
    expect(slot().childElementCount).eq(1)
    expect(slot().textContent).eq('10')
    expect(shape()).deep.eq(idle)
    await step()
    await wait(200)
    await act(async () => {
      answers.shift()!(true)
    })
    expect(row.textContent).contains('Connection interrupted')
    expect(button('Retry save')).not.eq(null)
    expect(row.childElementCount).eq(2)
    // The spinner fades out where it was, rather than going in one frame.
    expect(mark('Saving')).not.eq(null)
    await wait(EXIT_MS + 80)
    expect(mark('Saving')).eq(null)
    expect(mark('Saved')).eq(null)
  })
})
