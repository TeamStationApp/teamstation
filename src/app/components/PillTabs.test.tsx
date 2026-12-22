import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, View } from 'react-native'

import { layoutAbove } from '../../test/fiberProps'
import { statesSeen } from '../../test/statesSeen'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { ContentInsetContext, useContentInset } from './contentInset'
import { PillButton, PillFace, PillTabs } from './PillTabs'
import { Screen } from './Screen'

let root: Root | undefined
let host: HTMLElement | undefined

async function render(element: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  return host
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

/** A `#rrggbb` color as the DOM writes it back. */
function hexToRgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
  return `rgb(${r}, ${g}, ${b})`
}

const TABS = [
  { id: 'past', label: 'Past' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'all', label: 'All' }
]

function strip(container: HTMLElement): {
  list: HTMLElement
  content: HTMLElement
} {
  const list = container.querySelector<HTMLElement>('[role="tablist"]')
  const content = list?.firstElementChild
  if (list == null || !(content instanceof HTMLElement)) {
    throw new Error('no pill strip')
  }
  return { list, content }
}

const pills = (
  <PillTabs tabs={TABS} selected="past" onSelect={() => undefined} />
)

describe('PillTabs', function () {
  it('runs out through the column’s padding, with its first pill on the margin', async function () {
    const container = await render(
      <ContentInsetContext.Provider value={{ left: 16, right: 20 }}>
        {pills}
      </ContentInsetContext.Provider>
    )
    const { list, content } = strip(container)
    expect(getComputedStyle(list).marginLeft).equals('-16px')
    expect(getComputedStyle(list).marginRight).equals('-20px')
    expect(getComputedStyle(content).paddingLeft).equals('16px')
    expect(getComputedStyle(content).paddingRight).equals('20px')
  })

  it('stays inside its panel when told not to bleed', async function () {
    const container = await render(
      <ContentInsetContext.Provider value={{ left: 16, right: 16 }}>
        <PillTabs
          bleed={false}
          tabs={TABS}
          selected="past"
          onSelect={() => undefined}
        />
      </ContentInsetContext.Provider>
    )
    const { list, content } = strip(container)
    expect(getComputedStyle(list).marginLeft).not.equals('-16px')
    expect(getComputedStyle(content).paddingLeft).equals(
      `${tsBallpark.rem(tsBallpark.spaceXsRem)}px`
    )
  })

  it('takes a style of its own after its bleed, and is unchanged without one', async function () {
    const margins = async (style?: { flexGrow: number }): Promise<string[]> => {
      const container = await render(
        <ContentInsetContext.Provider value={{ left: 16, right: 20 }}>
          <PillTabs
            tabs={TABS}
            selected="past"
            onSelect={() => undefined}
            style={style}
          />
        </ContentInsetContext.Provider>
      )
      const { list } = strip(container)
      const read = getComputedStyle(list)
      return [read.marginLeft, read.marginRight, read.flexGrow]
    }
    const plain = await margins()
    expect(plain.slice(0, 2)).deep.equals(['-16px', '-20px'])
    expect(await margins({ flexGrow: 0 })).deep.equals(['-16px', '-20px', '0'])
  })

  it('draws dense strips with smaller gaps and unchanged label clearance', async function () {
    const sides = async (dense: boolean): Promise<string[]> => {
      const container = await render(
        <PillTabs
          dense={dense}
          tabs={TABS}
          selected="past"
          onSelect={() => undefined}
        />
      )
      const { content } = strip(container)
      const row = content.firstElementChild as HTMLElement
      const pill = row.querySelector<HTMLElement>('[role="tab"] > div')!
      const style = getComputedStyle(pill)
      const drawn = [
        style.paddingLeft,
        style.minHeight,
        getComputedStyle(row).gap
      ]
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
      return drawn
    }
    const rem = (value: number): string => `${tsBallpark.rem(value)}px`
    expect(await sides(false)).deep.equals([
      rem(1.125),
      rem(2.25),
      rem(tsBallpark.spaceSmRem)
    ])
    expect(await sides(true)).deep.equals([
      rem(1.125),
      rem(2.25),
      rem(tsBallpark.spaceXsRem)
    ])
  })

  it('draws small strips as the RSVP capsule, stacked with no gaps', async function () {
    const drawn = async (
      size: 'compact' | 'small',
      stacked: boolean
    ): Promise<string[]> => {
      const container = await render(
        <PillTabs
          size={size}
          stacked={stacked}
          tabs={TABS}
          selected="past"
          onSelect={() => undefined}
        />
      )
      const { content } = strip(container)
      const row = content.firstElementChild as HTMLElement
      const target = row.querySelector<HTMLElement>('[role="tab"]')!
      const pill = target.firstElementChild as HTMLElement
      const label = pill.querySelector<HTMLElement>('div[dir], span, div')!
      const result = [
        getComputedStyle(pill).height,
        getComputedStyle(pill).paddingLeft,
        getComputedStyle(target).minHeight,
        getComputedStyle(target).paddingLeft,
        getComputedStyle(row).gap,
        getComputedStyle(content).paddingTop,
        getComputedStyle(label).fontSize,
        getComputedStyle(row).marginLeft
      ]
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
      return result
    }
    const rem = (value: number): string => `${tsBallpark.rem(value)}px`
    expect(await drawn('small', true)).deep.equals([
      '32px',
      rem(1.125),
      '44px',
      '4px',
      '0px',
      '0px',
      '12px',
      // Pulled out by a target's side: the first pill sits on the margin.
      '-4px'
    ])
    // Unstacked, a small strip keeps its room above and below.
    expect((await drawn('small', false))[5]).equals(rem(tsBallpark.spaceXsRem))
    // Compact strips are as they were.
    expect((await drawn('compact', false))[7]).equals('0px')
    expect((await drawn('compact', false)).slice(0, 5)).deep.equals([
      rem(2.25),
      rem(1.125),
      '48px',
      '0px',
      rem(tsBallpark.spaceSmRem)
    ])
  })

  it('draws a pill’s icon before its label inside the pill, at the same height, and a pill without one as before', async function () {
    const container = await render(
      <>
        <PillButton
          label="With icon"
          testID="with-icon"
          icon={<View testID="the-icon" style={{ width: 16, height: 16 }} />}
        />
        <PillButton label="Without" testID="without" />
      </>
    )
    const withIcon = container.querySelector<HTMLElement>(
      '[data-testid="with-icon"]'
    )!
    const without = container.querySelector<HTMLElement>(
      '[data-testid="without"]'
    )!
    const face = withIcon.querySelector<HTMLElement>(
      '[data-testid="settings-pill-tab"]'
    )!
    const icon = face.querySelector('[data-testid="the-icon"]')!
    // Inside the pill, before the label.
    expect(icon.parentElement).equals(face)
    expect(face.firstElementChild).equals(icon)
    expect(face.lastElementChild!.textContent).equals('With icon')
    const plain = without.querySelector<HTMLElement>(
      '[data-testid="settings-pill-tab"]'
    )!
    expect(plain.childElementCount).equals(1)
    expect(plain.textContent).equals('Without')
    for (const key of ['height', 'minHeight', 'paddingLeft'] as const)
      expect(getComputedStyle(face)[key]).equals(getComputedStyle(plain)[key])
    expect(getComputedStyle(face).height).equals(`${tsBallpark.rem(2.25)}px`)
    // A 48-point target, unless the pill reaches past itself instead.
    expect(getComputedStyle(without).minHeight).equals(`${tsBallpark.rem(3)}px`)
  })

  it('draws a pill with a hit slop only as tall as the pill, and its face alone', async function () {
    const container = await render(
      <>
        <PillButton label="Flush" testID="flush" hitSlop={6} />
        <PillFace label="Face" selected={false} />
      </>
    )
    const flush = container.querySelector<HTMLElement>('[data-testid="flush"]')!
    expect(getComputedStyle(flush).minHeight).equals('0px')
    const faces = container.querySelectorAll<HTMLElement>(
      '[data-testid="settings-pill-tab"]'
    )
    expect(faces).length(2)
    expect(faces[1].closest('[role="button"]')).equals(null)
    expect(getComputedStyle(faces[1]).backgroundColor).equals(
      hexToRgb(tsBallpark.pillBackground)
    )
  })

  it('dims a toned pill while it is pressed, as an unselected one, and not a selected tab', async function () {
    const container = await render(
      <>
        <PillButton label="Live" tone="live" testID="toned" />
        <PillButton label="Idle" selected={false} testID="idle" />
        <PillButton label="Selected" testID="selected" />
      </>
    )
    const opacities: string[] = []
    for (const id of ['toned', 'idle', 'selected']) {
      const pill = container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
      if (pill == null) throw new Error(`no ${id} pill`)
      const mouse = (type: string): void => {
        pill.dispatchEvent(
          new window.MouseEvent(type, { bubbles: true, button: 0 })
        )
      }
      // React Native Web holds a press back 50 ms before it shows it.
      await act(async () => {
        mouse('mousedown')
        await new Promise(resolve => setTimeout(resolve, 80))
      })
      opacities.push(getComputedStyle(pill).opacity)
      await act(async () => {
        mouse('mouseup')
      })
    }
    expect(opacities).deep.equals(['0.85', '0.85', '1'])
  })

  it('keeps its own small inset where nothing pads it', async function () {
    const container = await render(pills)
    const { list, content } = strip(container)
    expect(getComputedStyle(list).marginLeft).not.match(/^-/)
    expect(getComputedStyle(content).paddingLeft).equals(
      `${tsBallpark.rem(tsBallpark.spaceXsRem)}px`
    )
  })
})

describe('Screen', function () {
  it('tells what is inside it how far its column is padded', async function () {
    let seen = { left: -1, right: -1 }
    function Probe(): null {
      seen = useContentInset()
      return null
    }
    await render(
      <Screen scroll={false}>
        <Probe />
      </Screen>
    )
    expect(seen.left).greaterThan(0)
    expect(seen.right).greaterThan(0)
  })
})

describe('PillTabs motion', function () {
  const query = AccessibilityInfo.isReduceMotionEnabled.bind(AccessibilityInfo)
  const subscribe = AccessibilityInfo.addEventListener.bind(AccessibilityInfo)
  afterEach(() => {
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  })

  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  /** Answers Reduce Motion as asked; a strip drawn after this starts from it. */
  async function prefer(reduced: boolean): Promise<void> {
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
    await render(<PillTabs tabs={[]} selected="" onSelect={() => undefined} />)
    await wait(0)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  }

  /** Draws the strip again in the same root, as a parent's re-render would. */
  async function redraw(element: React.ReactElement): Promise<void> {
    await act(async () => {
      root?.render(<ThemeProvider>{element}</ThemeProvider>)
    })
  }

  const slots = (): HTMLElement[] => [
    ...host!.querySelectorAll<HTMLElement>('[data-testid="pill-slot"]')
  ]
  const slotOf = (label: string): HTMLElement =>
    slots().find(slot => slot.textContent === label)!
  const labels = (): string[] => slots().map(slot => slot.textContent ?? '')
  const faceOf = (label: string): HTMLElement =>
    slotOf(label).querySelector<HTMLElement>(
      '[data-testid="settings-pill-tab"]'
    )!
  /** jsdom lays nothing out: tells a slot's pill it is `width` wide. */
  async function layOut(label: string, width = 80): Promise<void> {
    const inner = slotOf(label).firstElementChild as HTMLElement & {
      __reactLayoutHandler?: (event: unknown) => void
    }
    await act(async () => {
      inner.__reactLayoutHandler?.({
        nativeEvent: { layout: { x: 0, y: 0, width, height: 48 } }
      })
    })
  }
  const strip3 = (
    tabs: Array<{ id: string; label: string }>,
    selected: string,
    onSelect: (id: string) => void = () => undefined
  ): React.ReactElement => (
    <PillTabs tabs={tabs} selected={selected} onSelect={onSelect} />
  )
  const A = { id: 'a', label: 'Games' }
  const B = { id: 'b', label: 'People' }
  const C = { id: 'c', label: 'Orgs' }

  it('cross-fades the fill and label from the pill left to the pill chosen', async function () {
    await prefer(false)
    await render(strip3([A, B, C], 'a'))
    const active = hexToRgb(tsBallpark.pillActiveBackground)
    const idle = hexToRgb(tsBallpark.pillBackground)
    expect(getComputedStyle(faceOf('Games')).backgroundColor).equals(active)
    expect(getComputedStyle(faceOf('Orgs')).backgroundColor).equals(idle)
    await redraw(strip3([A, B, C], 'c'))
    await wait(40)
    // On its way: neither colour yet, for both pills.
    const midOld = getComputedStyle(faceOf('Games')).backgroundColor
    const midNew = getComputedStyle(faceOf('Orgs')).backgroundColor
    expect(midOld).not.equals(active)
    expect(midOld).not.equals(idle)
    expect(midNew).not.equals(active)
    expect(midNew).not.equals(idle)
    await wait(300)
    expect(getComputedStyle(faceOf('Games')).backgroundColor).equals(idle)
    expect(getComputedStyle(faceOf('Orgs')).backgroundColor).equals(active)
    const label = faceOf('Orgs').querySelector<HTMLElement>('[dir="auto"]')!
    expect(getComputedStyle(label).color).equals(
      hexToRgb(tsBallpark.pillActiveTextColor)
    )
  })

  it('draws today’s colours on a face given no selectedProgress', async function () {
    await render(
      <View>
        <PillFace label="On" selected />
        <PillFace label="Off" selected={false} />
      </View>
    )
    const [on, off] = [
      ...host!.querySelectorAll<HTMLElement>(
        '[data-testid="settings-pill-tab"]'
      )
    ]
    expect(getComputedStyle(on).backgroundColor).equals(
      hexToRgb(tsBallpark.pillActiveBackground)
    )
    expect(getComputedStyle(off).backgroundColor).equals(
      hexToRgb(tsBallpark.pillBackground)
    )
  })

  it('grows a pill that joins from no width, the pills after it following, and settles it', async function () {
    await prefer(false)
    await render(strip3([A, C], 'a'))
    // Pills of the first draw stand as they are.
    expect(slotOf('Games').style.width).equals('')
    await redraw(strip3([A, B, C], 'a'))
    expect(labels()).deep.equals(['Games', 'People', 'Orgs'])
    expect(parseFloat(slotOf('People').style.width)).equals(0)
    // Nor has it the row's gap yet: the pill after it stands where it did.
    expect(slotOf('People').style.marginLeft).equals('-8px')
    const widths = statesSeen(host!, () => slotOf('People').style.width)
    const opacities = statesSeen(host!, () => slotOf('People').style.opacity)
    await layOut('People', 80)
    await wait(360)
    // It grew and faded in through what is between.
    expect(widths.map(parseFloat).some(at => at > 0 && at < 80)).equals(true)
    expect(opacities.map(Number).some(at => at > 0 && at < 1)).equals(true)
    // Settled: it sizes to its own label again.
    expect(slotOf('People').style.width).equals('')
    expect(slotOf('People').style.marginLeft).equals('')
    expect(labels()).deep.equals(['Games', 'People', 'Orgs'])
  })

  for (const reduced of [false, true])
    it(`${reduced ? 'fades' : 'slides'} the pills to a new order, and leaves them to the layout when one only joins or leaves`, async function () {
      await prefer(reduced)
      let moved: string[] = []
      const watched = (
        tabs: Array<{ id: string; label: string }>
      ): React.ReactElement => (
        <Profiler
          id="strip"
          onRender={() => {
            for (const slot of slots())
              if (layoutAbove(slot.firstElementChild!) != null)
                moved.push(slot.textContent ?? '')
          }}
        >
          {strip3(tabs, 'a')}
        </Profiler>
      )
      await render(watched([A, C]))
      await redraw(watched([A, B, C]))
      await wait(300)
      expect(moved).deep.equals([])
      // The first goes last, as a game's Info does as it starts.
      await redraw(watched([B, C, A]))
      expect([...new Set(moved)].sort()).deep.equals([
        'Games',
        'Orgs',
        'People'
      ])
      expect(labels()).deep.equals(['People', 'Orgs', 'Games'])
      moved = []
      await redraw(watched([B, A]))
      await wait(300)
      expect(moved).deep.equals([])
    })

  it('keeps a pill that leaves in its place while it shrinks and fades, unchoosable, then removes it', async function () {
    await prefer(false)
    const chosen: string[] = []
    const choose = (id: string): void => {
      chosen.push(id)
    }
    await render(strip3([A, B, C], 'a', choose))
    for (const label of ['Games', 'People', 'Orgs']) await layOut(label, 80)
    // Read, and pressed, as it is drawn going.
    let going: unknown[] | undefined
    new MutationObserver(() => {
      const pill = slotOf('People')
      if (going != null || pill?.getAttribute('aria-hidden') !== 'true') return
      going = [
        labels(),
        getComputedStyle(pill).pointerEvents,
        pill.querySelector('[role="tab"]')
      ]
      pill.querySelector<HTMLElement>('[aria-label="People"]')!.click()
    }).observe(host!, { subtree: true, childList: true, attributes: true })
    const widths = statesSeen(host!, () => slotOf('People')?.style.width ?? '')
    const margins = statesSeen(
      host!,
      () => slotOf('People')?.style.marginLeft ?? ''
    )
    await redraw(strip3([A, C], 'a', choose))
    await wait(360)
    // Read as nothing on its way out: no longer one of the strip's tabs.
    expect(going).deep.equals([['Games', 'People', 'Orgs'], 'none', null])
    expect(chosen).deep.equals([])
    expect(widths.map(parseFloat).some(at => at > 0 && at < 80)).equals(true)
    expect(margins.some(at => parseFloat(at) < 0)).equals(true)
    expect(labels()).deep.equals(['Games', 'Orgs'])
  })

  it('fades a joining and a leaving pill where they stand under Reduce Motion', async function () {
    await prefer(true)
    await render(strip3([A, C], 'a'))
    await redraw(strip3([A, B, C], 'a'))
    // No width easing: it takes its room at once and fades in.
    expect(slotOf('People').style.width).equals('')
    await wait(40)
    expect(Number(slotOf('People').style.opacity)).lessThan(1)
    await wait(300)
    expect(slotOf('People').style.opacity).not.equals('0')
    await redraw(strip3([A, C], 'a'))
    expect(slotOf('People').style.width).equals('')
    await wait(40)
    expect(Number(slotOf('People').style.opacity)).lessThan(1)
    await wait(300)
    expect(labels()).deep.equals(['Games', 'Orgs'])
  })
})
