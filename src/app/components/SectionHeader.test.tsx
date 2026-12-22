import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { motionAbove } from '../../test/fiberProps'
import { layOutAll, mount, unmount } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { FADE_IN, FADE_OUT } from './presenceMotion'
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
  async function render(
    labels: string[],
    probe?: React.ReactNode
  ): Promise<void> {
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
          {probe}
        </ThemeProvider>
      )
    })
  }
  /**
   * The wrapper a pill fades in and out in: the view around its set of pills
   * (its button's grandparent), which crosses as one when the set changes.
   */
  const wrapper = (label: string): HTMLElement | undefined =>
    [...host.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node => node.getAttribute('aria-label') === label
    )?.parentElement?.parentElement ?? undefined
  /** The `entering` and `exiting` the pills' Animated.View was given. */
  const motionOf = (
    node: HTMLElement | undefined
  ): { entering?: unknown; exiting?: unknown } => motionAbove(node!).props
  /** Reanimated on the web hides a view with `entering` and names its animation. */
  const fading = (node: HTMLElement | undefined): boolean =>
    node != null &&
    (node.style.visibility === 'hidden' || node.style.animationName !== '')

  it('draws the pills of its first draw at once, fades in a pill that joins, and fades out one that leaves', async function () {
    await render(['Sort', 'Add Division'])
    expect(fading(wrapper('Sort'))).equals(false)
    expect(fading(wrapper('Add Division'))).equals(false)
    expect(motionOf(wrapper('Sort')).entering).equals(undefined)
    // Pills fade out only as the old group, never with the header.
    expect(motionOf(wrapper('Sort')).exiting).equals(undefined)
    await render(['Cancel', 'Done'])
    expect(fading(wrapper('Cancel'))).equals(true)
    expect(fading(wrapper('Done'))).equals(true)
    expect(motionOf(wrapper('Done')).entering).equals(FADE_IN)
    await render(['Cancel', 'Done', 'Sort'])
    expect(motionOf(wrapper('Cancel')).entering).equals(FADE_IN)
  })

  it('fades the old set out over the new one in the commit where both are drawn', async function () {
    const seen: unknown[] = []
    function Probe(): null {
      React.useLayoutEffect(() => {
        const old = wrapper('Sort')
        if (old != null && wrapper('Cancel') != null)
          seen.push(motionOf(old).exiting, motionOf(wrapper('Cancel')).exiting)
      })
      return null
    }
    await render(['Sort', 'Add Division'], <Probe />)
    await render(['Cancel', 'Done'], <Probe />)
    expect(seen.slice(0, 2)).deep.equals([FADE_OUT, undefined])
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
      // Each copy of the count that fades out: its text and where it is drawn.
      const seen: Array<[string, string, string]> = []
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
        [...pill().firstElementChild!.children] as HTMLElement[]
      expect(copies()).length(1)
      expect(motionAbove(title(before)).props.entering).equals(undefined)
      await layOutAll(24)
      // Reanimated fades a copy of the old text, which it makes from the
      // text's own view as that goes.
      HTMLElement.prototype.cloneNode = function (this: HTMLElement, deep) {
        if (pill().contains(this))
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
      expect(getComputedStyle(pill()).overflowX).equals('hidden')
    })
})
