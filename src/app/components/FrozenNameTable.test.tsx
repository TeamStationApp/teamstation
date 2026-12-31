import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { rememberMotion, restoreMotion } from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { render, rerender, unmount, windowSize } from '../../test/tessTestKit'
import type { StatColumn } from '../screens/statColumns'
import { FrozenNameTable, scaledSize } from './FrozenNameTable'
import { StatisticsTable } from './StatisticsTable'
import { type PaneFrame, PaneFrameProvider } from './useBreakpoint'

interface Row {
  name: string
  runs: number
}
const rows: Row[] = [
  { name: 'Demo Hawks', runs: 31 },
  { name: 'Demo Eagles', runs: 24 }
]

/** The frozen names column's width, in points. */
async function namesWidth(frame?: PaneFrame): Promise<number> {
  const table = (
    <FrozenNameTable
      rows={rows}
      columns={[{ label: 'R', value: row => String(row.runs) }]}
      rowKey={row => row.name}
      name={row => <Text>{row.name}</Text>}
    />
  )
  await render(
    frame == null ? (
      table
    ) : (
      <PaneFrameProvider frame={frame}>{table}</PaneFrameProvider>
    )
  )
  const heading = [...document.querySelectorAll('div')].find(
    node => node.textContent === 'Team' && node.childElementCount === 0
  )
  const column = heading?.parentElement?.parentElement
  if (column == null) throw new Error('No names column')
  return Number.parseFloat(column.style.width)
}

describe('a table’s later rows', () => {
  // The test page's own answer is to reduce motion.
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(async () => {
    await restoreMotion()
  })

  afterEach(async () => {
    await unmount()
  })

  const many: Row[] = [
    ...rows,
    { name: 'Demo Owls', runs: 7 },
    { name: 'Demo Terns', runs: 12345 }
  ]
  const GROUND = 'rgb(255, 254, 253)'
  const all = (id: string): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)
  ]
  const covers = (): HTMLElement[] => all('later-cover')
  const gone = async (): Promise<void> => {
    for (let tries = 0; tries < 200 && covers().length > 0; tries++)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    expect(covers()).deep.equals([])
  }

  it(`are held back in room of their own height, its columns as wide, then come in in its place from under one fading cover a half, and are rows like any other`, async () => {
    const table = (drawn: boolean, of = many): React.ReactElement => (
      <FrozenNameTable
        compact
        rows={of}
        columns={[{ label: 'R', value: row => String(row.runs) }]}
        rowKey={row => row.name}
        name={row => <Text>{row.name}</Text>}
        total={{ row: { name: '', runs: 1 }, name: <Text>Total</Text> }}
        later={{ from: 2, drawn, ground: GROUND }}
      />
    )
    const shape = (): string[] =>
      all('later-rows').map(room => room.style.height)
    const wide = (): string =>
      [...document.querySelectorAll<HTMLElement>('div')].find(
        node => node.childElementCount === 0 && node.textContent === '31'
      )!.style.width
    const text = (): string => document.body.textContent ?? ''
    /** Each half's rows, between its head and its total, by what they say. */
    const drawnRows = (): Array<Map<string, HTMLElement>> =>
      [
        document.querySelector('[data-testid="frozen-names"]')!,
        document.querySelector('[data-testid="frozen-figures"]')!
          .firstElementChild!.firstElementChild!
      ].map(
        half =>
          new Map(
            ([...half.children] as HTMLElement[])
              .slice(1, -1)
              .filter(row => row.dataset.testid !== 'later-cover')
              .map(row => [row.textContent!, row])
          )
      )
    /** None of the rows is animated, whatever comes and goes over them. */
    const plain = (): void => {
      for (const half of drawnRows())
        for (const row of half.values()) expect(row.style.opacity).equals('')
    }
    await render(table(false))
    const [rooms, width, first] = [shape(), wide(), drawnRows()]
    const tall = Number.parseFloat(first[0].get('Demo Hawks')!.style.height)
    expect(rooms).deep.equals(Array(2).fill(`${2 * tall}px`))
    expect(text()).includes('Demo Eagles').and.includes('Total')
    expect(text()).not.includes('Demo Owls').and.not.includes('12345')
    expect(covers()).deep.equals([])
    const seen = statesSeen(document.body, () =>
      covers()
        .map(cover => cover.style.opacity)
        .join(' ')
    )
    await rerender(table(true))
    // Each takes its own part of the room, beside the first ones, unseen yet.
    expect([shape(), wide()]).deep.equals([[], width])
    const drawn = drawnRows()
    expect([...drawn[0].keys()]).deep.equals(many.map(row => row.name))
    expect([...drawn[1].keys()]).deep.equals(['31', '24', '7', '12345'])
    for (const [at, half] of drawn.entries())
      for (const [words, row] of half) {
        expect(row.style.height).equals(`${tall}px`)
        const was = first[at].get(words)
        if (was != null) expect(row).equals(was)
      }
    // A busy machine may answer once they have faded, so these are read as drawn.
    expect(seen[0]).equals('1 1')
    for (const cover of covers()) {
      expect([
        cover.style.top,
        cover.style.height,
        getComputedStyle(cover).backgroundColor,
        getComputedStyle(cover).pointerEvents
      ]).deep.equals([`${3 * tall}px`, `${2 * tall}px`, GROUND, 'none'])
      expect(cover.nextElementSibling!.textContent).matches(/^(Total|1)$/)
    }
    plain()
    await gone()
    // Both halves' at once, in step, and then neither is there.
    const pairs = seen
      .map(state => state.split(' '))
      .filter(state => state.length === 2)
    for (const [names, figures] of pairs) expect(names).equals(figures)
    const steps = pairs.map(([names]) => Number(names))
    expect(steps.some(opacity => opacity > 0 && opacity < 1)).equals(true)
    expect(steps).deep.equals([...steps].sort((one, next) => next - one))
    expect(seen.at(-1)).equals('')
    plain()
    // Two rows join at the top: those there are kept as they cross the line,
    // either way, and those that join stand.
    const joined = [
      { name: 'Demo Larks', runs: 3 },
      { name: 'Demo Wrens', runs: 4 }
    ]
    await rerender(table(true, [...joined, ...many]))
    for (const [at, half] of drawnRows().entries())
      for (const [words, row] of drawn[at])
        expect(half.get(words), words).equals(row)
    await rerender(table(true, many.slice(2)))
    for (const [at, half] of drawnRows().entries())
      for (const [words, row] of half) expect(row).equals(drawn[at].get(words))
    await rerender(table(true, [...many.slice(2), ...joined]))
    plain()
    expect(covers()).deep.equals([])
  })

  it('come in under no cover in a table first drawn with them', async () => {
    await render(
      <FrozenNameTable
        rows={many}
        columns={[{ label: 'R', value: row => String(row.runs) }]}
        rowKey={row => row.name}
        name={row => <Text>{row.name}</Text>}
        later={{ from: 2, drawn: true, ground: GROUND }}
      />
    )
    expect(document.body.textContent).includes('Demo Terns')
    expect(covers()).deep.equals([])
  })
})

describe('the frozen names column', () => {
  // The test page's own answer is to reduce motion.
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(async () => {
    await restoreMotion()
  })

  let restore: (() => Promise<void>) | undefined
  afterEach(async () => {
    await unmount()
    await restore?.()
    restore = undefined
  })

  it('is narrow below 600 and wide above it, by the window with no frame', async () => {
    restore = (await windowSize(599)).restore
    const narrow = await namesWidth()
    await unmount()
    await windowSize(600)
    const wide = await namesWidth()
    expect(wide / narrow).equals(1.5)
  })

  it("follows the pane's width, not the window's, beside Tess", async () => {
    restore = (await windowSize(1280)).restore
    const wide = await namesWidth()
    await unmount()
    const narrow = await namesWidth({ x: 400, y: 0, width: 599, height: 900 })
    await unmount()
    expect(wide / narrow).equals(1.5)
    expect(await namesWidth({ x: 400, y: 0, width: 880, height: 900 })).equals(
      wide
    )
  })
})

describe('a table that keeps how far across it is scrolled', () => {
  // The test page's own answer is to reduce motion.
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(async () => {
    await restoreMotion()
  })

  afterEach(async () => {
    await unmount()
  })

  const table = (
    key: string,
    sideways?: { current: number }
  ): React.ReactElement => (
    <FrozenNameTable
      key={key}
      rows={rows}
      columns={[{ label: 'R', value: row => String(row.runs) }]}
      rowKey={row => row.name}
      name={row => <Text>{row.name}</Text>}
      sideways={sideways}
    />
  )
  type Measured = HTMLElement & {
    __reactLayoutHandler?: (event: unknown) => void
  }
  const figures = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="frozen-figures"]')!
  /** Lays its figures out, as a browser would. */
  async function layOut(): Promise<void> {
    await act(async () => {
      ;(figures().firstElementChild as Measured).__reactLayoutHandler?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 80 } }
      })
    })
  }
  async function scrollTo(x: number): Promise<void> {
    await act(async () => {
      figures().scrollLeft = x
      figures().dispatchEvent(new window.Event('scroll'))
      await new Promise(resolve => setTimeout(resolve, 150))
    })
  }

  it('opens another where this one stood, and lets it be scrolled on from there', async () => {
    const sideways = { current: 0 }
    await render(table('six innings', sideways))
    await layOut()
    expect(figures().scrollLeft).equals(0)
    await scrollTo(140)
    expect(sideways.current).equals(140)
    const old = figures()
    await rerender(table('seven innings', sideways))
    expect(figures()).not.equals(old)
    await layOut()
    expect(figures().scrollLeft).equals(140)
    // Only as it is first laid out: a figure that grows moves nothing.
    await scrollTo(60)
    figures().scrollLeft = 0
    await layOut()
    expect(figures().scrollLeft).equals(0)
  })

  it('never scrolls a table given nowhere to keep it', async () => {
    await render(table('six innings'))
    await layOut()
    await scrollTo(140)
    await rerender(table('seven innings'))
    await layOut()
    expect(figures().scrollLeft).equals(0)
  })
})

describe('the frozen names column, with a total', () => {
  // The test page's own answer is to reduce motion.
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(async () => {
    await restoreMotion()
  })

  afterEach(async () => {
    await unmount()
  })

  const runs: StatColumn<Row> = { label: 'R', value: row => String(row.runs) }

  async function table(
    props: Partial<React.ComponentProps<typeof FrozenNameTable<Row>>> = {}
  ): Promise<{ names: HTMLElement[]; figures: HTMLElement[] }> {
    await render(
      <FrozenNameTable
        rows={rows}
        columns={[runs]}
        rowKey={row => row.name}
        name={row => <Text>{row.name}</Text>}
        {...props}
      />
    )
    const names = document.querySelector<HTMLElement>(
      '[data-testid="frozen-names"]'
    )!
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="frozen-figures"]'
    )!
    return {
      names: [...names.children] as HTMLElement[],
      figures: [
        ...scroller.firstElementChild!.firstElementChild!.children
      ] as HTMLElement[]
    }
  }

  it('draws the total last in both halves, its figures bold', async () => {
    const { names, figures } = await table({
      total: { row: { name: 'Total', runs: 55 }, name: <Text>Total</Text> }
    })
    expect(names.map(row => row.textContent)).deep.equals([
      'Team',
      'Demo Hawks',
      'Demo Eagles',
      'Total'
    ])
    expect(figures.map(row => row.textContent)).deep.equals([
      'R',
      '31',
      '24',
      '55'
    ])
    const weight = (row: HTMLElement): string =>
      getComputedStyle(row.firstElementChild!).fontWeight
    expect(weight(figures[3])).equals('700')
    expect(weight(figures[1])).not.equals('700')
    expect(getComputedStyle(names[3]).borderTopWidth).equals('1px')
  })

  it('makes a strong column bold in every row', async () => {
    const { figures } = await table({ columns: [{ ...runs, strong: true }] })
    expect(getComputedStyle(figures[1].firstElementChild!).fontWeight).equals(
      '700'
    )
  })

  it('measures the columns with the total, so a large total fits', async () => {
    const width = async (total?: Row): Promise<number> => {
      const { figures } = await table(
        total == null ? {} : { total: { row: total, name: <Text>Total</Text> } }
      )
      const measured = Number.parseFloat(
        (figures[0].firstElementChild as HTMLElement).style.width
      )
      await unmount()
      return measured
    }
    expect(await width({ name: 'Total', runs: 1234567 })).greaterThan(
      await width()
    )
  })

  it('takes a names width, a row height and the colours it is given', async () => {
    const { names, figures } = await table({
      nameWidth: 6.5,
      rowHeight: 2,
      headBackground: '#FFFFFF',
      nameBackground: '#F5F7F1'
    })
    const column = names[0].parentElement!
    expect(Number.parseFloat(column.style.width)).equals(6.5 * 16)
    for (const row of [...names, ...figures])
      expect(getComputedStyle(row).height).equals('32px')
    expect(getComputedStyle(names[0]).backgroundColor).equals(
      'rgb(255, 255, 255)'
    )
    expect(getComputedStyle(figures[0]).backgroundColor).equals(
      'rgb(255, 255, 255)'
    )
    expect(getComputedStyle(names[1]).backgroundColor).equals(
      'rgb(245, 247, 241)'
    )
  })

  it('hands the row key its index, for rows that share an id', async () => {
    const seen: number[] = []
    await table({
      rows: [
        { name: 'Same', runs: 1 },
        { name: 'Same', runs: 2 }
      ],
      rowKey: (row, index) => {
        seen.push(index)
        return `${row.name}-${index}`
      }
    })
    expect(seen).includes(0).and.includes(1)
    expect(
      [...document.querySelectorAll('div')].filter(
        node => node.textContent === 'Same' && node.childElementCount === 0
      )
    ).length(2)
  })

  it('gives a compact table’s spare width to the names and sets its figures close, under a rule', async () => {
    await render(
      <FrozenNameTable
        compact
        nameWidth={6.5}
        rows={rows}
        columns={[
          { label: 'R', value: row => String(row.runs) },
          { label: 'H', value: () => '7' }
        ]}
        rowKey={row => row.name}
        name={row => <Text>{row.name}</Text>}
      />
    )
    const names = document.querySelector<HTMLElement>(
      '[data-testid="frozen-names"]'
    )!
    const figures = document.querySelector<HTMLElement>(
      '[data-testid="frozen-figures"]'
    )!
    expect(getComputedStyle(names).flexGrow).equals('1')
    expect(getComputedStyle(names).flexShrink).equals('0')
    expect(names.style.width).equals('')
    expect(getComputedStyle(figures).flexGrow).equals('0')
    expect(getComputedStyle(figures).flexShrink).equals('1')
    const head = figures.querySelector<HTMLElement>('div > div > div')
    const cell = (label: string): HTMLElement =>
      [...figures.querySelectorAll<HTMLElement>('*')].find(
        node => node.textContent === label && node.childElementCount === 0
      )!
    expect(getComputedStyle(cell('R')).paddingLeft).equals('0px')
    expect(getComputedStyle(cell('H')).paddingLeft).not.equals('0px')
    expect(head).not.equals(null)
    expect(getComputedStyle(cell('H').parentElement!).borderBottomWidth).equals(
      '1px'
    )
  })

  it('holds a compact table’s columns to the width it is given', async () => {
    await render(
      <FrozenNameTable
        compact
        namesGrow={false}
        nameMaxWidth={10}
        columnWidth={2}
        rows={rows}
        columns={[{ label: 'R', value: row => String(row.runs) }]}
        rowKey={row => row.name}
        name={row => <Text>{row.name}</Text>}
      />
    )
    const cell = [...document.querySelectorAll<HTMLElement>('*')].find(
      node => node.textContent === 'R' && node.childElementCount === 0
    )!
    expect(getComputedStyle(cell).paddingLeft).equals('0px')
    expect(parseFloat(getComputedStyle(cell).width)).greaterThan(20)
    // Beside its figures, not across the pane from them, with the floor for
    // the name's text clear of the row's padding.
    const names = document.querySelector<HTMLElement>(
      '[data-testid="frozen-names"]'
    )!
    expect(getComputedStyle(names).flexGrow).equals('0')
    expect(getComputedStyle(names).flexBasis).not.equals('116px')
    expect(getComputedStyle(names).minWidth).equals('116px')
    expect(getComputedStyle(names).maxWidth).equals('160px')
  })

  it('grows a row with the reader’s text, and never shrinks it', () => {
    expect(scaledSize(2, 1.35)).equals(2.7)
    expect(scaledSize(3.5, 1)).equals(3.5)
    expect(scaledSize(2, 0.8)).equals(2)
  })

  it('makes a statistics table’s name a button only when it opens someone', async () => {
    const opened: string[] = []
    await render(
      <StatisticsTable
        rows={[{ userId: 'usr_1', shortName: 'Alex L' }, { userId: 'usr_2' }]}
        columns={[{ label: 'G', value: () => '1' }]}
        onOpen={row => opened.push(row.userId)}
      />
    )
    document
      .querySelector<HTMLElement>('[role="button"][aria-label="Open Alex L"]')!
      .click()
    expect(opened).deep.equals(['usr_1'])
    expect(document.querySelector('[aria-label="Open Unknown"]')).not.equals(
      null
    )
  })

  it('tells a screen reader whose figure it is and what it counts', async () => {
    await render(
      <FrozenNameTable
        rows={rows}
        columns={[{ label: 'R', value: row => String(row.runs) }]}
        rowKey={row => row.name}
        rowLabel={row => row.name}
        name={row => <Text>{row.name}</Text>}
        total={{
          row: { name: 'Total', runs: 55 },
          name: <Text>Total</Text>,
          label: 'Total'
        }}
      />
    )
    const labelled = [...document.querySelectorAll('[aria-label]')].map(node =>
      node.getAttribute('aria-label')
    )
    expect(labelled).includes('Demo Hawks, R, 31')
    expect(labelled).includes('Total, R, 55')
  })

  it('eased, fades a figure that changes in its own cell, and nothing on its first draw', async () => {
    const read = (value: number): Row[] => [
      { name: 'Demo Hawks', runs: value },
      rows[1]
    ]
    const drawn = (): HTMLElement[] => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="frozen-figures"]'
      )!
      return [
        ...scroller.firstElementChild!.firstElementChild!.children
      ] as HTMLElement[]
    }
    const show = async (
      value: number,
      eases: boolean,
      draw: (view: React.ReactElement) => Promise<unknown> = rerender
    ): Promise<void> => {
      await draw(
        <FrozenNameTable
          rows={read(value)}
          columns={[runs]}
          rowKey={row => row.name}
          name={row => <Text>{row.name}</Text>}
          eases={eases}
        />
      )
    }
    const fades = (): number =>
      document.querySelectorAll(
        '[data-testid="frozen-figures"] [aria-hidden="true"]'
      ).length
    await show(31, true, render)
    expect(fades()).equals(0)
    const width = getComputedStyle(drawn()[1].firstElementChild!).width
    await show(4, true)
    expect(fades()).equals(1)
    const [cell] = drawn()[1].children
    // Both in one cell, which keeps its width; the row beside it stands.
    expect(cell.textContent).equals('431')
    expect(drawn()[1].children).length(1)
    expect(getComputedStyle(cell).width).equals(width)
    expect(drawn()[2].textContent).equals('24')
    await unmount()
    // Without it, the figure is replaced at once, in a plain cell.
    await show(31, false, render)
    await show(4, false)
    expect(fades()).equals(0)
    expect(drawn()[1].textContent).equals('4')
    expect(drawn()[1].firstElementChild!.childElementCount).equals(0)
  })
})
