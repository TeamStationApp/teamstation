import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Switch } from 'react-native'
import Animated from 'react-native-reanimated'

import { copyOf } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { steadily } from '../../test/steadyClock'
import {
  byLabel,
  click,
  render,
  rerender,
  unmount
} from '../../test/tessTestKit'
import { ListRow, type ListRowProps } from './ListRow'
import { FADE_IN } from './presenceMotion'

/** How many chevrons are drawn: each is its icon font's own word. */
const chevrons = (): number =>
  document.body.textContent!.split('chevron_right').length - 1

/** A key pressed on a row; whether the row took it. */
async function key(
  row: HTMLElement,
  name: string,
  repeat = false
): Promise<boolean> {
  const event = new window.KeyboardEvent('keydown', {
    key: name,
    repeat,
    bubbles: true,
    cancelable: true
  })
  await act(async () => row.dispatchEvent(event))
  return event.defaultPrevented
}

describe('ListRow', () => {
  afterEach(async () => {
    await unmount()
    document.body.replaceChildren()
  })

  const toggleRow = (
    props: Partial<ListRowProps>,
    on = false
  ): React.ReactElement => (
    <ListRow
      title="Team credits"
      toggle
      checked={on}
      end={<Switch value={on} disabled={props.disabled} />}
      {...props}
    />
  )

  it('is a button with a chevron when it opens something', async () => {
    let opened = 0
    await render(
      <ListRow
        title="Umpires"
        subtitle="Everyone who can be assigned"
        onPress={() => {
          opened++
        }}
      />
    )
    const row = byLabel('Umpires, Everyone who can be assigned')
    expect(row.getAttribute('role')).equals('button')
    expect(row.hasAttribute('aria-checked')).equals(false)
    expect(row.hasAttribute('aria-describedby')).equals(false)
    expect(row.querySelector('[inert]')).equals(null)
    expect(chevrons()).equals(1)
    await click(row)
    expect(opened).equals(1)
  })

  it('stays a switch when a toggle row fades its words', async () => {
    let turned = 0
    const row = (on: boolean): React.ReactElement =>
      toggleRow(
        {
          fadesText: true,
          onPress: () => {
            turned++
          }
        },
        on
      )
    await render(row(false))
    const toggle = (): HTMLElement => document.querySelector('[role="switch"]')!
    expect(toggle().getAttribute('aria-checked')).equals('false')
    await rerender(row(true))
    expect(toggle().getAttribute('aria-checked')).equals('true')
    await click(toggle())
    expect(turned).equals(1)
  })

  it(
    'fades its words and chevron between muted and full colour when asked to',
    steadily(async () => {
      const row = (muted: boolean, fadeMuted: boolean): React.ReactElement => (
        <ListRow
          title="Umpires"
          subtitle="Everyone"
          detail="Two of them"
          muted={muted}
          fadeMuted={fadeMuted}
          onPress={() => undefined}
        />
      )
      const words = (): string[] =>
        ['Umpires', 'Everyone', 'Two of them'].map(
          said =>
            getComputedStyle(
              [...document.querySelectorAll('*')].find(
                node => node.children.length === 0 && node.textContent === said
              )!
            ).color
        )
      // Plain, it takes each colour at once, and has one chevron.
      await render(row(true, false))
      const muted = words()
      expect(new Set(muted).size).equals(1)
      expect(chevrons()).equals(1)
      await rerender(row(false, false))
      const full = words()
      expect(full).not.deep.equals(muted)
      await unmount()
      document.body.replaceChildren()

      await render(row(true, true))
      expect(words()).deep.equals(muted)
      // One chevron over the other: one fades as the other comes.
      expect(chevrons()).equals(2)
      /** How solid the chevron in full colour is, then the muted one. */
      const marks = (): number[] =>
        [...document.querySelectorAll('*')]
          .filter(
            node =>
              node.children.length === 0 && node.textContent === 'chevron_right'
          )
          .map(node => copyOf(node).opacity)
      expect(marks()).deep.equals([0, 1])
      for (const [on, colors, solid] of [
        [false, full, [1, 0]],
        [true, muted, [0, 1]]
      ] as const) {
        const seen: Array<{ colors: string[]; solid: number[] }> = []
        await rerender(row(on, true))
        for (let at = 0; at < 30; at++) {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 10))
          })
          seen.push({ colors: words(), solid: marks() })
        }
        expect(words()).deep.equals(colors)
        expect(marks()).deep.equals(solid)
        for (const word of [0, 1, 2])
          expect(
            seen.some(
              each => ![muted[word], full[word]].includes(each.colors[word])
            ),
            `word ${word} between its two colours`
          ).equals(true)
        for (const mark of [0, 1])
          expect(
            seen.some(({ solid }) => solid[mark] > 0.01 && solid[mark] < 0.99),
            `chevron ${mark} part-way`
          ).equals(true)
      }
    })
  )

  it('gives its chevron a view of its own only for a host that moves it', async () => {
    const views = (): unknown[] => propsOf(Animated.View)
    const row = (props: Partial<ListRowProps>): React.ReactElement => (
      <ListRow title="Umpires" onPress={() => undefined} {...props} />
    )
    await render(row({}))
    expect(views()).has.length(0)
    expect(chevrons()).equals(1)
    await unmount()
    document.body.replaceChildren()

    // Kept as the host's move comes and goes.
    await render(row({ chevronLayout: undefined }))
    const chevron = (): Element =>
      [...document.querySelectorAll('[dir="auto"]')].find(
        node => node.textContent === 'chevron_right'
      )!
    const first = chevron()
    expect(views()).has.length(1)
    await rerender(row({ chevronLayout: FADE_IN }))
    expect(chevron()).equals(first)
    await rerender(row({ chevronLayout: undefined }))
    expect(chevron()).equals(first)
  })

  it('goes nowhere, with no chevron, without a press', async () => {
    await render(<ListRow title="Umpires" toggle checked end="On" />)
    expect(document.querySelector('[role]')).equals(null)
    expect(chevrons()).equals(0)
  })

  it('is one switch with its state and no chevron when it toggles', async () => {
    for (const on of [false, true]) {
      await render(toggleRow({ onPress: () => undefined }, on))
      const row = byLabel('Team credits')
      expect(row.getAttribute('role')).equals('switch')
      expect(row.getAttribute('aria-checked')).equals(String(on))
      expect(chevrons()).equals(0)
      // The switch drawn in it only shows the state.
      const input = row.querySelector<HTMLInputElement>('input')!
      expect(input.checked).equals(on)
      const passive = input.closest<HTMLElement>('[inert]')!
      expect(row.contains(passive)).equals(true)
      expect(getComputedStyle(passive).pointerEvents).equals('none')
      await unmount()
      document.body.replaceChildren()
    }
  })

  it('reads as off when its state is not given', async () => {
    await render(toggleRow({ checked: undefined, onPress: () => undefined }))
    expect(byLabel('Team credits').getAttribute('aria-checked')).equals('false')
  })

  it('presses once on a click or Space, and takes a held Space', async () => {
    let pressed = 0
    await render(
      toggleRow({
        onPress: () => {
          pressed++
        }
      })
    )
    const row = byLabel('Team credits')
    await click(row)
    expect(pressed).equals(1)
    expect(await key(row, ' ')).equals(true)
    expect(pressed).equals(2)
    expect(await key(row, ' ', true)).equals(true)
    expect(await key(row, 'a')).equals(false)
    expect(pressed).equals(2)
  })

  it('presses nothing while disabled', async () => {
    let pressed = 0
    await render(
      toggleRow({
        disabled: true,
        onPress: () => {
          pressed++
        }
      })
    )
    const row = byLabel('Team credits')
    expect(row.getAttribute('aria-disabled')).equals('true')
    await click(row)
    expect(await key(row, ' ')).equals(true)
    expect(pressed).equals(0)
  })

  it('is named by its title and described by its subtitle', async () => {
    await render(
      toggleRow({
        subtitle: 'Umpires can credit their teams',
        onPress: () => undefined
      })
    )
    const described = byLabel('Team credits').getAttribute('aria-describedby')!
    expect(document.getElementById(described)?.textContent).equals(
      'Umpires can credit their teams'
    )
    await unmount()
    document.body.replaceChildren()
    await render(
      toggleRow({
        accessibilityLabel: 'Credits for teams',
        onPress: () => undefined
      })
    )
    const row = byLabel('Credits for teams')
    expect(row.hasAttribute('aria-describedby')).equals(false)
  })

  /** The row drawing `props`, and its badge. */
  const drawn = async (
    props: Partial<ListRowProps>
  ): Promise<{ row: Element; badge: Element | null }> => {
    await render(<ListRow title="Mookie Betts" {...props} />)
    const title = [...document.querySelectorAll('*')].find(
      node =>
        node.childElementCount === 0 && node.textContent === 'Mookie Betts'
    )
    // The title's column sits straight in the row.
    const row = title?.parentElement?.parentElement
    if (row == null) throw new Error('no row')
    return {
      row,
      badge: row.querySelector('[data-testid="settings-pill-badge"]')
    }
  }

  for (const [kind, onPress] of [
    ['a row that opens something', () => undefined],
    ['a row that opens nothing', undefined]
  ] as const)
    it(`centres a badge in ${kind}`, async () => {
      const { row, badge } = await drawn({
        badgeLabel: 'League admin',
        onPress
      })
      expect(getComputedStyle(row).alignItems).equals('center')
      expect(badge?.textContent).equals('League admin')
      // The badge keeps to the top of whatever holds it, so it is held in a
      // box of its own, which the row centres.
      const box = badge!.parentElement!
      expect(box, 'the badge is not straight in the row').not.equals(row)
      expect(box.parentElement).equals(row)
      expect(box.childElementCount).equals(1)
      expect(['', 'auto']).includes(getComputedStyle(box).alignSelf)
    })

  it('holds no box for a badge it does not have', async () => {
    const { row, badge } = await drawn({})
    expect(badge).equals(null)
    expect(row.childElementCount).equals(1)
  })
})
