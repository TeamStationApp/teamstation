import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { copyOf } from '../../test/fadingCopy'
import { layOutAll, mount, unmount } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { SectionHeader } from './SectionHeader'

const title = (text: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === text
  )!

describe('a section’s header', function () {
  afterEach(unmount)

  it('draws its title in tracked capitals', async function () {
    await mount(<SectionHeader title="Early warnings" />)
    // 0.0625 rem.
    expect(getComputedStyle(title('EARLY WARNINGS')).letterSpacing).equals(
      '1px'
    )
  })

  it('draws it as written, in the same size and weight with no tracking', async function () {
    await mount(
      <>
        <SectionHeader title="Early warnings" />
        <SectionHeader title="Early warnings" uppercase={false} />
      </>
    )
    const capitals = getComputedStyle(title('EARLY WARNINGS'))
    const written = getComputedStyle(title('Early warnings'))
    expect(written.letterSpacing).equals('0px')
    for (const key of [
      'fontFamily',
      'fontSize',
      'fontWeight',
      'color'
    ] as const)
      expect(written[key], key).equals(capitals[key])
  })
})

describe('a section header’s pills', function () {
  let root: Root | undefined
  let host: HTMLDivElement
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  async function render(labels: string[]): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SectionHeader
            title="Divisions"
            actions={labels.map(label => ({
              label,
              onPress: () => undefined
            }))}
          />
        </ThemeProvider>
      )
    })
  }
  const pill = (label: string): HTMLElement =>
    [...host.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node => node.getAttribute('aria-label') === label
    )!

  it('draws the pills of its first draw at once, and fades in the set a pill joins', async function () {
    await render(['Sort', 'Add Division'])
    expect(copyOf(pill('Sort')).opacity).equals(1)
    expect(copyOf(pill('Add Division')).view).equals(copyOf(pill('Sort')).view)
    await render(['Cancel', 'Done'])
    expect(copyOf(pill('Cancel')).opacity).lessThan(0.5)
    expect(copyOf(pill('Done')).view).equals(copyOf(pill('Cancel')).view)
    await render(['Cancel', 'Done', 'Sort'])
    expect(copyOf(pill('Cancel')).leaving).equals(false)
  })

  it('fades the old set out over the new one, at the header’s end', async function () {
    await render(['Sort', 'Add Division'])
    await render(['Cancel', 'Done'])
    const old = copyOf(pill('Sort'))
    expect(old.leaving).equals(true)
    expect(old.view.style.right).equals('0px')
    expect(copyOf(pill('Cancel')).leaving).equals(false)
  })

  it('stays as tall with no pills, so the old set fades where it stood while a save is under way', async function () {
    await render(['Cancel', 'Done'])
    await render([])
    const old = copyOf(pill('Done'))
    expect(old.leaving).equals(true)
    expect(getComputedStyle(old.view.parentElement!).minHeight).equals('48px')
  })
})

describe('the count beside a section’s title', function () {
  afterEach(unmount)

  for (const [before, after] of [
    ['10', '9'],
    ['2 · 1 pending', '2']
  ])
    it(`cross-fades from ${before} to ${after}, the old one at its own width at the pill’s right edge`, async function () {
      let show: (note: string) => void = () => undefined
      function Header(): React.ReactElement {
        const [note, setNote] = React.useState(before)
        show = setNote
        return <SectionHeader title="Owners" note={note} />
      }
      await mount(<Header />)
      const pill = (): HTMLElement =>
        document.querySelector<HTMLElement>(
          '[data-testid="settings-pill-count"]'
        )!
      const copies = (): HTMLElement[] =>
        [...copyOf(title(before)).view.parentElement!.children] as HTMLElement[]
      expect(copies()).length(1)
      expect(copyOf(title(before)).opacity).equals(1)
      await layOutAll(24)
      await act(async () => {
        show(after)
      })
      expect(copies()).length(2)
      const old = copyOf(title(before))
      expect(old.leaving).equals(true)
      expect(old.view.style.width).equals('300px')
      expect(getComputedStyle(old.view).right).equals('0px')
      const next = copyOf(title(after))
      expect(next.leaving).equals(false)
      expect(next.opacity).lessThan(0.5)
      expect(getComputedStyle(pill()).overflowX).equals('hidden')
    })
})
