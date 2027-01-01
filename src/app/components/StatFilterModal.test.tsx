import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { framesUntil, installFrameClock } from '../../test/frameClock'
import { modalFadeEnds } from '../../test/modalFade'
import { rememberMotion, restoreMotion } from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { ThemeProvider } from '../theme/ThemeContext'
import { type StatFilter, StatFilterModal } from './StatFilterModal'

const options = (
  year: number
): React.ComponentProps<typeof StatFilterModal>['options'] => ({
  divisions: [{ divisionId: 's1', name: `Spring ${year}`, year }],
  teams: [{ teamId: 't1', name: 'Hawks' }],
  years: [year]
})

describe('the stats filter', function () {
  // The test page's own answer is to reduce motion.
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(async () => {
    await restoreMotion()
  })

  let root: Root | undefined
  let host: HTMLElement
  const applied: StatFilter[] = []
  afterEach(async () => {
    applied.length = 0
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  async function render(props: {
    visible?: boolean
    year?: number
    filter?: StatFilter
  }): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <StatFilterModal
            visible={props.visible}
            options={options(props.year ?? 2026)}
            filter={props.filter ?? {}}
            onApply={filter => applied.push(filter)}
            onClose={() => undefined}
          />
        </ThemeProvider>
      )
    })
  }
  const choice = (label: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(node =>
      (node.textContent ?? '').startsWith(label)
    )
  const apply = async (): Promise<void> => {
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(node => node.textContent === 'Show these')!
        .click()
    })
  }
  const pick = async (label: string): Promise<void> => {
    await act(async () => {
      choice(label)!.click()
    })
  }

  it('is up when its host says nothing, as it always was', async function () {
    await render({})
    expect(choice('Career')).not.equals(undefined)
  })

  it('fades out drawn as it was, whatever its host has read since, and is then gone', async function () {
    await render({ visible: true })
    expect(choice('Spring 2026')).not.equals(undefined)
    await render({ visible: false, year: 2027 })
    expect(choice('Spring 2026')).not.equals(undefined)
    expect(choice('Spring 2027')).equals(undefined)
    await modalFadeEnds()
    expect(choice('Career')).equals(undefined)
  })

  it('starts each opening from the filter in force, at once or once it has gone', async function () {
    await render({ visible: true })
    await pick('Hawks')
    // Cancelled, and opened again while it fades.
    await render({ visible: false })
    await render({ visible: true, year: 2027, filter: { year: 2027 } })
    await apply()
    expect(applied).deep.equals([{ year: 2027 }])
    await pick('Spring 2027')
    await render({ visible: false })
    await modalFadeEnds()
    await render({ visible: true })
    await apply()
    expect(applied[1]).deep.equals({})
  })

  it(`fades a choice’s mark in, and the last one’s out, its row as every other`, async function () {
    await render({})
    const ring = (row: HTMLElement): HTMLElement =>
      row.firstElementChild as HTMLElement
    const dotOf = (row: HTMLElement): HTMLElement | null =>
      ring(row).firstElementChild as HTMLElement | null
    // At rest it is a plain view, which says nothing of its opacity.
    const dot = (row: HTMLElement): string => {
      const mark = dotOf(row)
      if (mark == null) return 'none'
      return mark.style.opacity === '' ? '1' : mark.style.opacity
    }
    // A ring that has never changed has its colour from its style sheet.
    const edge = (node: HTMLElement): string =>
      (node.style.borderTopColor === ''
        ? getComputedStyle(node).borderTopColor
        : node.style.borderTopColor
      )
        .replace(/\s/g, '')
        .replace(/^rgba\((.*),1(?:\.0+)?\)$/, 'rgb($1)')
    const look = (row: HTMLElement): string[] => [dot(row), edge(ring(row))]
    /** The row's own look, which says nothing of what is chosen. */
    const plainRow = (row: HTMLElement): string =>
      `${row.className} ${row.getAttribute('style') ?? ''}`
    const [career, hawks] = [choice('Career')!, choice('Hawks')!]
    // The first draw stands.
    const [on, off] = [look(career), look(hawks)]
    expect([on[0], off[0]]).deep.equals(['1', 'none'])
    expect(on[1]).not.equals(off[1])
    expect(plainRow(career)).equals(plainRow(hawks))
    const rows = statesSeen(document.body, () =>
      [career, hawks].map(plainRow).join()
    )
    const seen = [career, hawks].map(row =>
      [0, 1].map(part => statesSeen(document.body, () => look(row)[part]))
    )
    const clock = installFrameClock()
    try {
      await pick('Hawks')
      await framesUntil(
        clock,
        () =>
          look(hawks).join() === on.join() && look(career).join() === off.join()
      )
    } finally {
      clock.restore()
    }
    expect(look(hawks)).deep.equals(on)
    expect(look(career)).deep.equals(off)
    // Each came to its end through what is between.
    for (const row of seen)
      for (const part of row) expect(part.length).greaterThan(1)
    expect(rows).deep.equals([])
  })

  it('draws nothing while hidden from the first', async function () {
    await render({ visible: false })
    expect(document.querySelector('[role="radio"]')).equals(null)
  })
})
