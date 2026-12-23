import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { copyOf } from '../../test/fadingCopy'
import { motionAbove } from '../../test/fiberProps'
import { layOutAll, mount, unmount } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { FADE_IN } from './presenceMotion'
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

  it('fades in the first set to join a header drawn with none', async function () {
    await render([])
    await render(['Create'])
    expect(copyOf(pill('Create')).opacity).lessThan(0.5)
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
    it(`cross-fades from ${before} to ${after}, each in a pill of its own width, from one right edge`, async function () {
      let show: (note: string) => void = () => undefined
      // Each copy of the count that fades out: its text and where it is drawn.
      const seen: Array<[string, string, string]> = []
      function Header(): React.ReactElement {
        const [note, setNote] = React.useState(before)
        show = setNote
        return <SectionHeader title="Owners" note={note} />
      }
      await mount(<Header />)
      const pills = (): HTMLElement[] => [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="settings-pill-count"]'
        )
      ]
      expect(pills()).length(1)
      expect(motionAbove(title(before)).props.entering).equals(undefined)
      await layOutAll(24)
      // Reanimated fades a copy of the old pill, which it makes from the
      // pill's own view as that goes.
      HTMLElement.prototype.cloneNode = function (this: HTMLElement, deep) {
        if (this.querySelector('[data-testid="settings-pill-count"]') != null)
          seen.push([
            this.textContent!,
            this.style.width,
            getComputedStyle(this).right
          ])
        return Node.prototype.cloneNode.call(this, deep)
      }
      await act(async () => {
        show(after)
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      Reflect.deleteProperty(HTMLElement.prototype, 'cloneNode')
      const old = seen.find(([note]) => note === before)
      expect(old).deep.equals([before, '300px', '0px'])
      expect(motionAbove(title(after)).props.entering).equals(FADE_IN)
    })
})
