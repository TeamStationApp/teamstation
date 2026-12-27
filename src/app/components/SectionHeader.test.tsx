import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { copyOf } from '../../test/fadingCopy'
import { installFrameClock, runFrames } from '../../test/frameClock'
import { layOutAll, mount, settle, unmount } from '../../test/gameFormDom'
import { layOutEach } from '../../test/revealDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { InPlaceFade } from './InPlaceFade'
import { SectionHeader, type SectionHeaderProps } from './SectionHeader'

const title = (text: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === text
  )!

/**
 * Draws a header in a part of the page that another takes the place of, from
 * `of` 2 to 3, and runs the frames of the fade between them.
 */
async function replaced(
  props: (of: number) => Partial<SectionHeaderProps>
): Promise<void> {
  let swap: () => void = () => undefined
  function Part(): React.ReactElement {
    const [of, setOf] = React.useState(2)
    swap = () => {
      setOf(3)
    }
    return (
      <InPlaceFade id={String(of)}>
        <SectionHeader title="Standings" {...props(of)} />
      </InPlaceFade>
    )
  }
  // Reanimated has a view that goes with an `exiting` stand again, in a copy
  // it puts in the view's offset parent.
  const layOut = layOutEach(() => 24)
  const clock = installFrameClock()
  try {
    await mount(<Part />)
    const old = title('STANDINGS')
    await act(async () => {
      swap()
    })
    expect(copyOf(old).leaving).equals(true)
    await runFrames(clock, 400)
    expect(old.isConnected).equals(false)
    expect(copyOf(title('STANDINGS')).opacity).equals(1)
  } finally {
    clock.restore()
    layOut()
  }
}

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

  it('has the pills beside the count go with it, with no fade of their own', async function () {
    await replaced(of => ({
      noteActions: [{ label: `Add ${of}`, onPress: () => undefined }]
    }))
    expect(title('Add 2')).equals(undefined)
    expect(title('Add 3')).not.equals(undefined)
    await unmount()
  })
})

describe('the count beside a section’s title', function () {
  afterEach(unmount)

  let show: (note?: string) => void = () => undefined
  function Noted({ first }: { first?: string }): React.ReactElement {
    const [note, setNote] = React.useState(first)
    show = setNote
    return <SectionHeader title="Owners" note={note} />
  }
  const change = async (note?: string): Promise<void> => {
    await act(async () => {
      show(note)
    })
  }

  it('stands as the header is first drawn, and fades in when it joins later', async function () {
    await mount(<Noted first="3" />)
    expect(copyOf(title('3')).opacity).equals(1)
    await unmount()
    const clock = installFrameClock()
    try {
      await mount(<Noted />)
      await change('4')
      expect(copyOf(title('4')).opacity).lessThan(0.5)
      await runFrames(clock, 400)
      expect(copyOf(title('4')).opacity).equals(1)
    } finally {
      clock.restore()
    }
  })

  it('fades out where it stood when it leaves a header that stays', async function () {
    const clock = installFrameClock()
    try {
      await mount(<Noted first="3" />)
      await change()
      const old = copyOf(title('3'))
      expect([old.leaving, old.view.style.right]).deep.equals([true, '0px'])
      // The room it stood in, of its own height, stays.
      const room = old.view.parentElement!.parentElement!.parentElement!
      expect(getComputedStyle(room).minHeight).equals('24px')
      await runFrames(clock, 64)
      expect(copyOf(title('3')).opacity).within(0.05, 0.95)
      await runFrames(clock, 400)
      expect(title('3')).equals(undefined)
    } finally {
      clock.restore()
    }
  })

  it('goes with its header, with no fade of its own', async function () {
    await replaced(of => ({ note: `${of} teams` }))
    expect(title('2 teams')).equals(undefined)
    expect(title('3 teams')).not.equals(undefined)
  })

  for (const [before, after] of [
    ['10', '9'],
    ['2 · 1 pending', '2']
  ])
    it(`cross-fades from ${before} to ${after}, each in a pill of its own width, from one right edge`, async function () {
      await mount(<Noted first={before} />)
      const pillOf = (note: string): HTMLElement =>
        title(note).closest<HTMLElement>('[data-testid="settings-pill-count"]')!
      expect(copyOf(pillOf(before)).opacity).equals(1)
      await layOutAll(24)
      await change(after)
      const [old, now] = [copyOf(pillOf(before)), copyOf(pillOf(after))]
      expect(pillOf(before)).not.equals(pillOf(after))
      expect([old.leaving, now.leaving]).deep.equals([true, false])
      expect([old.view.style.width, old.view.style.right]).deep.equals([
        '300px',
        '0px'
      ])
      expect(now.opacity).lessThan(0.5)
      await settle(400)
      expect(title(before)).equals(undefined)
      expect(copyOf(pillOf(after)).opacity).equals(1)
    })
})
