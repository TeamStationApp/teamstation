import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { HomeRunKind } from '../../common/scoring/rules'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  HomeRunKindSheet,
  OverLimitConfirmation,
  overLimitSentence
} from './HomeRunSheets'

let root: Root | undefined
let host: HTMLDivElement | undefined
async function draw(element: React.ReactElement): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}
const radio = (label: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[role="radio"][aria-label="${label}"]`)!
async function press(label: string): Promise<void> {
  const node = Array.from(
    document.querySelectorAll<HTMLElement>('[role="button"]')
  ).find(each => each.getAttribute('aria-label') === label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
}
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  host?.remove()
  root = undefined
})

describe('the home-run sheets', () => {
  it('marks the landing’s kind, takes the other on a tap and says it on Confirm', async () => {
    const said: HomeRunKind[] = []
    let cancelled = 0
    await draw(
      <HomeRunKindSheet
        kind="out-of-park"
        onConfirm={kind => said.push(kind)}
        onCancel={() => {
          cancelled++
        }}
      />
    )
    expect(document.body.textContent).includes('Home run type')
    expect(radio('Over the fence').getAttribute('aria-checked')).equals('true')
    expect(radio('Inside the park').getAttribute('aria-checked')).equals(
      'false'
    )
    await act(async () => {
      radio('Inside the park').click()
    })
    expect(said).deep.equals([])
    expect(radio('Inside the park').getAttribute('aria-checked')).equals('true')
    await press('Confirm')
    expect(said).deep.equals(['in-park'])
    await press('Cancel')
    expect(cancelled).equals(1)
  })

  it('confirms a home run over the limit in the rules’ own words', async () => {
    expect(overLimitSentence(1, 1, 'inningEndingOut')).equals(
      '2nd home run — over the limit of 1. Batter out, inning over.'
    )
    expect(overLimitSentence(3, 3, 'out')).equals(
      '4th home run — over the limit of 3. Batter out.'
    )
    let confirmed = 0
    let cancelled = 0
    await draw(
      <OverLimitConfirmation
        homeRuns={3}
        limit={3}
        overLimit="inningEndingOut"
        onConfirm={() => {
          confirmed++
        }}
        onCancel={() => {
          cancelled++
        }}
      />
    )
    expect(document.body.textContent).includes(
      '4th home run — over the limit of 3. Batter out, inning over.'
    )
    await press('Confirm Home Run')
    expect(confirmed).equals(1)
    await press('Cancel')
    expect(cancelled).equals(1)
  })
})
