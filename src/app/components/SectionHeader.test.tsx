import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { copyOf } from '../../test/fadingCopy'
import { mount, unmount } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { SectionHeader } from './SectionHeader'

const title = (text: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === text
  )!

describe('a section’s header', function () {
  afterEach(unmount)

  it('draws once as its host does, with the same title and count', async function () {
    let commits = 0
    let draw: () => void = () => undefined
    function Host(): React.ReactElement {
      const [, redraw] = React.useReducer((count: number) => count + 1, 0)
      draw = redraw
      return (
        <React.Profiler
          id="header"
          onRender={() => {
            commits++
          }}
        >
          <SectionHeader title="Fields" note="3" crosses />
        </React.Profiler>
      )
    }
    await mount(<Host />)
    commits = 0
    await act(async () => {
      draw()
    })
    expect(commits).equals(1)
  })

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
