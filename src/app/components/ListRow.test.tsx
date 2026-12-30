import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Switch, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { userIdOfGumbo } from '../../common/userId'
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

  const NAME = 'Mookie Betts'
  const PERSON = { userId: userIdOfGumbo(1) }
  const BADGE = '[data-testid="settings-pill-badge"]'

  /** The element whose own text is `words`. */
  const saying = (words: string): Element => {
    const found = [...document.querySelectorAll('*')].find(
      node => node.childElementCount === 0 && node.textContent === words
    )
    if (found == null) throw new Error(`nothing says ${words}`)
    return found
  }

  /** The row drawing `props`, and its badge. */
  const drawn = async (
    props: Partial<ListRowProps>
  ): Promise<{ row: Element; badge: Element | null }> => {
    await render(
      <View testID="host">
        <ListRow title={NAME} {...props} />
      </View>
    )
    const row = document.querySelector(
      '[data-testid="host"]'
    )!.firstElementChild!
    return { row, badge: row.querySelector(BADGE) }
  }

  const SECOND_LINES: ReadonlyArray<[string, Partial<ListRowProps>]> = [
    ['a row with no person', {}],
    ['a person with a subtitle', { person: PERSON, subtitle: 'Coach' }],
    ['a person with a detail', { person: PERSON, detail: 'Two teams' }],
    [
      'a person with detail content',
      { person: PERSON, detailContent: <Text>Guardian of Mookie</Text> }
    ]
  ]
  for (const [kind, props] of SECOND_LINES)
    for (const [press, onPress] of [
      ['that opens something', () => undefined],
      ['that opens nothing', undefined]
    ] as const)
      it(`keeps a badge at the upper right of ${kind} ${press}`, async () => {
        const { row, badge } = await drawn({
          badgeLabel: 'League admin',
          onPress,
          ...props
        })
        expect(badge?.textContent).equals('League admin')
        // Straight in the row, at its top, as the row centres the rest.
        expect(badge!.parentElement).equals(row)
        expect(getComputedStyle(badge!).alignSelf).equals('flex-start')
        expect(getComputedStyle(row).alignItems).equals('center')
      })

  it('holds a person’s name and badge in one box that wraps, with no second line', async () => {
    for (const onPress of [() => undefined, undefined]) {
      const { row, badge } = await drawn({
        person: PERSON,
        badgeLabel: 'League admin',
        onPress
      })
      const box = badge!.parentElement!
      expect(box.parentElement).equals(row)
      const boxStyle = getComputedStyle(box)
      expect(boxStyle.flexDirection).equals('row')
      expect(boxStyle.flexWrap).equals('wrap')
      expect(boxStyle.alignSelf).equals('stretch')
      expect(boxStyle.alignContent).equals('stretch')
      expect(getComputedStyle(badge!).alignSelf).equals('flex-start')

      const name = saying(NAME)
      const line = name.parentElement!
      expect([...box.children]).deep.equals([line, badge])
      for (const node of [line, name]) {
        const style = getComputedStyle(node)
        expect(style.flexBasis).equals('auto')
        expect(style.minWidth).equals('0px')
      }
      // In the apps, Yoga takes a line that shrinks as 0 wide, so its badge
      // never wraps, and one whose name grows as the box's width, so its
      // badge always does.
      const lineStyle = getComputedStyle(line)
      expect([lineStyle.flexGrow, lineStyle.flexShrink]).deep.equals(['1', '0'])
      expect(lineStyle.justifyContent).equals('space-between')
      const words = getComputedStyle(name)
      expect([words.flexGrow, words.flexShrink]).deep.equals(['0', '1'])
      expect(getComputedStyle(line).maxWidth).equals('100%')
      // One line, cut with an ellipsis.
      expect(words.whiteSpace).equals('nowrap')
      expect(words.textOverflow).equals('ellipsis')
      await unmount()
      document.body.replaceChildren()
    }
  })

  it('keeps a number between the name and the badge', async () => {
    const number = { badgeLabel: 'League admin', trailing: '#12' }
    const wrapped = await drawn({ person: PERSON, ...number })
    const line = wrapped.badge!.previousElementSibling!
    expect([...line.children]).deep.equals([saying(NAME), saying('#12')])
    // The name alone gives way to what does not fit.
    expect(getComputedStyle(saying('#12')).flexShrink).equals('0')
    await unmount()
    document.body.replaceChildren()

    const { row, badge } = await drawn({
      person: PERSON,
      subtitle: 'SS',
      ...number
    })
    expect(saying('#12').parentElement).equals(row)
    expect(saying('#12').nextElementSibling).equals(badge)
    // In a full row it gives way, so that the chevron is not pushed out.
    expect(getComputedStyle(saying('#12')).flexShrink).not.equals('0')
  })

  it('has no wrapping box and no holder for a badge a person does not have', async () => {
    const { row, badge } = await drawn({ person: PERSON })
    expect(badge).equals(null)
    // The picture and the name's column.
    expect(row.childElementCount).equals(2)
    const line = saying(NAME).parentElement!
    expect(line.parentElement!.parentElement).equals(row)
    expect(getComputedStyle(line.parentElement!).flexWrap).equals('nowrap')
  })

  // A browser drops a press whose target is gone by the time it ends.
  const BADGED = { badgeLabel: 'League admin' }
  const CHANGES: ReadonlyArray<
    [string, Partial<ListRowProps>, Partial<ListRowProps>]
  > = [
    ['a badge comes', {}, BADGED],
    ['a badge goes', BADGED, {}],
    ['a subtitle comes under a badge', BADGED, { ...BADGED, subtitle: 'SS' }],
    ['a subtitle goes from a badge', { ...BADGED, subtitle: 'SS' }, BADGED],
    ['a second line comes', {}, { detail: 'Two teams' }],
    ['a second line goes', { detail: 'Two teams' }, {}],
    [
      'an affiliation line comes under a badge',
      BADGED,
      { ...BADGED, detailContent: <Text>Guardian of Mookie</Text> }
    ],
    ['a number comes beside a badge', BADGED, { ...BADGED, trailing: '#12' }],
    [
      'a badge goes from beside a number',
      { ...BADGED, trailing: '#12' },
      { trailing: '#12' }
    ]
  ]
  for (const [change, before, after] of CHANGES)
    for (const fadeMuted of [false, true])
      it(`keeps a person’s name mounted when ${change}${fadeMuted ? ', in a row that fades' : ''}`, async () => {
        const row = (props: Partial<ListRowProps>): React.ReactElement => (
          <ListRow
            title={NAME}
            person={PERSON}
            fadeMuted={fadeMuted}
            onPress={() => undefined}
            {...props}
          />
        )
        await render(row(before))
        const name = saying(NAME)
        await rerender(row(after))
        expect(name.isConnected).equals(true)
        expect(saying(NAME)).equals(name)
      })
})
