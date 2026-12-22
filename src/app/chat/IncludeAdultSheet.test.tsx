import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { IncludedAdult } from '../../common/api'
import { propsAbove } from '../../test/fiberProps'
import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { CrossFade } from '../components/CrossFade'
import { Reveal } from '../components/Reveal'
import { SlidingRow } from '../components/SlidingRow'
import { ThemeProvider } from '../theme/ThemeContext'
import { IncludeAdultSheet } from './IncludeAdultSheet'

let root: Root | undefined
let host: HTMLElement
/** Every read of the adults left out, to be answered by the case. */
let asked: Array<{
  resolve: (adults: IncludedAdult[]) => void
  reject: (error: Error) => void
}> = []

const FOUND: IncludedAdult[] = [
  { userId: 'usr_glen', shortName: 'Glen G', label: 'Guardian' },
  { userId: 'usr_hank', shortName: 'Hank C', label: 'Coach · Hawks' }
]
const PLAYERS = ['usr_player']
const client = {
  includedAdults: async (): Promise<IncludedAdult[]> =>
    await new Promise((resolve, reject) => {
      asked.push({ resolve, reject })
    })
}

async function settle(action: () => void = () => {}): Promise<void> {
  await act(async () => {
    action()
    await new Promise(resolve => setTimeout(resolve, 20))
  })
}
async function until(what: string, met: () => boolean): Promise<void> {
  for (let tries = 0; tries < 150; tries++) {
    if (met()) return
    await settle()
  }
  throw new Error(`Timed out waiting for ${what}`)
}
async function open(): Promise<void> {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await settle(() => {
    root!.render(
      <ThemeProvider>
        <IncludeAdultSheet
          client={client}
          playerIds={PLAYERS}
          onSubmit={() => undefined}
          onClose={() => undefined}
        />
      </ThemeProvider>
    )
  })
  await until('the read', () => asked.length === 1)
}

const buttons = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="button"]')
]
/** An adult's row in the list. */
const row = (adult: IncludedAdult): HTMLElement | undefined =>
  buttons().find(
    node => node.textContent?.startsWith(adult.shortName + adult.label) === true
  )
/** The button of a picked adult, above the list. */
const chosen = (adult: IncludedAdult): HTMLElement | undefined =>
  buttons().find(node => node.textContent === adult.shortName)
const leaf = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('*')].find(
    node => node.children.length === 0 && node.textContent === words
  )
/** The sheet, whose fade is its own. */
const sheet = (): HTMLElement | undefined => {
  let at = leaf('Include another adult')
  while (at?.style.opacity === '' && at.parentElement != null)
    at = at.parentElement
  return at
}
/** A star as opaque as it is drawn; none when it is not. */
const star = (adult: IncludedAdult): string =>
  (row(adult)?.children[1].firstElementChild as HTMLElement | null | undefined)
    ?.style.opacity ?? 'none'

describe('what comes and goes on the include-an-adult sheet', function () {
  this.timeout(20000)
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host.remove()
    asked = []
    await restoreMotion()
  })

  it('eases its height as a slow list comes, the old and new crossing', async function () {
    await preferMotion(false)
    await open()
    const body = (node: HTMLElement): unknown => [
      propsAbove<{ resizes?: boolean }>(node, Reveal)[0].resizes,
      propsAbove<{ id: string }>(node, CrossFade)[0].id
    ]
    expect(body(leaf('Loading…')!)).deep.equals([true, 'loading'])
    await settle(() => {
      asked[0].resolve(FOUND)
    })
    expect(body(row(FOUND[0])!)).deep.equals([true, 'found usr_glen usr_hank'])
  })

  it('eases a picked adult’s button in, and fades their star in and out', async function () {
    await preferMotion(false)
    await open()
    await settle(() => {
      asked[0].resolve(FOUND)
    })
    const [glen, hank] = FOUND
    const stars = statesSeen(document.body, () => star(glen))
    await settle(() => {
      row(glen)!.click()
    })
    // The same list: a pick is no swap of it.
    expect(propsAbove<{ id: string }>(row(glen)!, CrossFade)[0].id).equals(
      'found usr_glen usr_hank'
    )
    const picked = propsAbove<{
      shown?: boolean
      resizes?: boolean
      gapBefore?: number
    }>(chosen(glen)!, Reveal)
    expect(picked).length(1)
    expect(picked[0]).includes({ shown: true, resizes: true })
    // The gap the sheet leaves before it comes and goes with it.
    expect(picked[0].gapBefore).equals(8)
    await until('the star', () => star(glen) === '1')
    expect(star(hank)).equals('none')
    expect(stars.length).greaterThan(2)

    // Another beside it, and the first out again from its own button.
    await settle(() => {
      row(hank)!.click()
    })
    // Both in the row whose buttons slide as the sheet eases around them.
    expect(
      propsAbove<{ items: IncludedAdult[] }>(chosen(hank)!, SlidingRow)[0].items
    ).deep.equals([glen, hank])
    await settle(() => {
      chosen(glen)!.click()
    })
    expect(chosen(hank)).not.equals(undefined)
    const last = chosen(hank)!
    await settle(() => {
      last.click()
    })
    // The row goes with the last of them.
    await until('the row to go', () => chosen(hank) == null)
    await until('the stars to go', () =>
      FOUND.every(adult => star(adult) === 'none')
    )
  })

  it('changes size only while it is faded out, with Reduce Motion on', async function () {
    await preferMotion(true)
    await open()
    const shows = (): string => {
      const held =
        row(FOUND[0]) == null
          ? 'loading'
          : chosen(FOUND[0]) == null
            ? 'list'
            : 'picked'
      return `${held} ${sheet()?.style.opacity === '0' ? 'unseen' : 'seen'}`
    }
    const seen = statesSeen(document.body, shows)
    const whole = (held: string) => (): boolean =>
      shows() === `${held} seen` && sheet()?.style.opacity === '1'
    await settle(() => {
      asked[0].resolve(FOUND)
    })
    await until('the list', whole('list'))
    await settle(() => {
      row(FOUND[0])!.click()
    })
    await until('the picked row', whole('picked'))
    await settle(() => {
      chosen(FOUND[0])!.click()
    })
    await until('the list alone', whole('list'))
    const first = (held: string, from = 0): string | undefined =>
      seen.slice(from).find(entry => entry.startsWith(held))
    const pick = seen.indexOf('picked unseen')
    expect(first('list')).equals('list unseen')
    expect(first('picked')).equals('picked unseen')
    expect(first('list', pick)).equals('list unseen')
  })
})
