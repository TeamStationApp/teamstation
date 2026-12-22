import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Dimensions, View } from 'react-native'
import { FadeOut } from 'react-native-reanimated'

import type {
  ReplayBoxScore as Box,
  ReplaySide
} from '../../common/replay/replayBoxScore'
import { drawnFade, fadeDone } from '../../test/drawnFade'
import { layoutAbove, motionAbove } from '../../test/fiberProps'
import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { render, rerender, unmount } from '../../test/tessTestKit'
import { FADE_IN } from '../components/presenceMotion'
import { textWidth } from '../screens/statColumns'
import { scoringSurface } from '../theme/scoringSurface'
import { openablePlayers } from './GameReplayScreen'
import { ReplayBoxScore } from './ReplayBoxScore'

/** A side of a nine-inning game, with one batter and one pitcher. */
function side(name: string, innings: number[]): ReplaySide {
  return {
    name,
    innings,
    runs: innings.reduce((sum, runs) => sum + runs, 0),
    hits: 4,
    errors: 1,
    batting: [
      {
        id: name.length,
        name: `${name} Batter`,
        ab: 4,
        r: 1,
        h: 2,
        rbi: 1,
        bb: 0,
        k: 1,
        sub: false,
        current: false
      }
    ],
    pitching: [
      {
        id: name.length + 100,
        name: `${name} Pitcher`,
        outs: 27,
        ip: '9.0',
        h: 4,
        r: 1,
        er: 1,
        bb: 2,
        k: 9,
        hbp: 0,
        strikes: 0,
        pc: 101,
        lbfp: 97,
        current: false
      }
    ]
  }
}

const nine: Box = {
  away: side('Harbor Hawks', [0, 0, 0, 0, 0, 0, 0, 0, 0]),
  home: side('Valley Pines', [0, 0, 1, 0, 0, 0, 0, 0, 0]),
  from: null
}

const leaves = (root: Element): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>('*')].filter(
    node => node.children.length === 0
  )

describe('the replay box score', () => {
  afterEach(async () => {
    await unmount()
  })

  it('keeps the team names outside the scroll of innings and totals', async () => {
    await render(<ReplayBoxScore box={nine} />)
    const line = document.querySelector(
      '[data-testid="replay-box-score-line"]'
    )!
    const figures = document.querySelector<HTMLElement>(
      '[data-testid="replay-box-score-line-figures"]'
    )!
    expect(line.contains(figures)).equals(true)
    expect(getComputedStyle(figures).overflowX).not.equals('visible')
    for (const name of ['Harbor Hawks', 'Valley Pines']) {
      const cell = leaves(line).find(node => node.textContent === name)
      expect(cell, name).not.equals(undefined)
      expect(figures.contains(cell!), name).equals(false)
    }
    const inside = leaves(figures).map(node => node.textContent)
    for (const label of ['1', '7', '8', '9', 'R', 'H', 'E'])
      expect(inside, label).includes(label)
    // Each side's figures, in the row beside its name.
    const rows = [...figures.firstElementChild!.firstElementChild!.children]
    expect(rows.map(row => row.textContent)).deep.equals([
      '123456789RHE',
      '000000000041',
      '001000000141'
    ])
    // The names column has the same rows, every one of a fixed height in both
    // halves, so each name sits level with its figures.
    const names = line.firstElementChild!
    expect(names.contains(figures)).equals(false)
    expect([...names.children].map(row => row.textContent)).deep.equals([
      '',
      'Harbor Hawks',
      'Valley Pines'
    ])
    const heights = [...names.children, ...rows].map(
      row => getComputedStyle(row).height
    )
    expect(new Set(heights).size).equals(1)
  })

  it('draws none of it again as its host is drawn, only for a new box', async () => {
    let reads = 0
    const counted = (box: Box): Box => ({
      ...box,
      get away() {
        reads++
        return box.away
      }
    })
    const [first, next] = [counted(nine), counted(nine)]
    const players = new Map<number, string>()
    const onOpenPlayer = (): void => undefined
    const host = (box: Box, tick: number): React.ReactElement => (
      <View testID={`tick-${tick}`}>
        <ReplayBoxScore
          box={box}
          bottomInset={0}
          players={players}
          onOpenPlayer={onOpenPlayer}
        />
      </View>
    )
    await render(host(first, 0))
    const drawn = reads
    expect(drawn).greaterThan(0)
    for (const tick of [1, 2, 3]) await rerender(host(first, tick))
    expect(document.querySelector('[data-testid="tick-3"]')).not.equals(null)
    expect(reads).equals(drawn)
    await rerender(host(next, 4))
    expect(reads).greaterThan(drawn)
  })

  it('ends each side’s batting and pitching with its totals, never the current line', async () => {
    const box: Box = {
      ...nine,
      away: {
        ...nine.away,
        batting: [
          ...nine.away.batting,
          { ...nine.away.batting[0], id: 77, name: 'Second', ab: 1, h: 1 }
        ],
        pitching: [
          { ...nine.away.pitching[0], outs: 4, ip: '1.1', pc: 20 },
          { ...nine.away.pitching[0], id: 78, outs: 5, ip: '1.2', pc: 31 }
        ]
      }
    }
    await render(<ReplayBoxScore box={box} />)
    const column = document.querySelector(
      '[data-testid="replay-box-score-column"]'
    )!
    const rows = [...column.querySelectorAll('div')].filter(
      node => node.firstElementChild?.textContent === 'Totals'
    )
    expect(rows.map(row => row.textContent)).deep.equals([
      // AB R H RBI BB K
      'Totals523202',
      // IP H R ER BB K HBP PC LBFP S
      'Totals3.0822418051—0',
      'Totals412101',
      'Totals9.0411290101—0'
    ])
    for (const row of rows) {
      expect(row.getAttribute('data-testid')).equals(null)
      // Last in its table: the next thing is a heading or nothing.
      expect(row.nextElementSibling?.firstElementChild?.textContent).not.equals(
        'Totals'
      )
    }
    const text = column.textContent ?? ''
    expect(text.indexOf('Second')).lessThan(text.indexOf('Totals523202'))
    expect(text.indexOf('Totals523202')).lessThan(
      text.indexOf('Harbor Hawks pitching')
    )
  })

  it('leaves its bottom inset clear under the last row', async () => {
    await render(<ReplayBoxScore box={nine} bottomInset={64} />)
    const content = document.querySelector<HTMLElement>(
      '[data-testid="replay-box-score"]'
    )?.firstElementChild as HTMLElement | null
    expect(content?.style.paddingBottom).equals('64px')
  })

  it('grows no totals line under a table with no lines', async () => {
    await render(
      <ReplayBoxScore
        box={{ ...nine, home: { ...nine.home, batting: [], pitching: [] } }}
      />
    )
    const column = document.querySelector(
      '[data-testid="replay-box-score-column"]'
    )!
    expect(
      [...column.querySelectorAll('div')].filter(
        node => node.firstElementChild?.textContent === 'Totals'
      )
    ).length(2)
  })

  it('keeps every pitching column scrollable in a narrow deck and the key outside it', async () => {
    await render(<ReplayBoxScore box={nine} />)
    const column = document.querySelector(
      '[data-testid="replay-box-score-column"]'
    )!
    const text = column.textContent ?? ''
    expect(text).includes('Harbor Hawks batting')
    expect(text).includes('Valley Pines pitching')
    expect(text).includes('Harbor Hawks Batter412101')
    expect(text).includes('HBP#PLBFPS')
    expect(text).includes('Valley Pines Pitcher9.0411290101970')
    const tables = document.querySelector<HTMLElement>(
      '[data-testid="replay-box-score-tables"]'
    )!
    expect(tables.contains(column)).equals(true)
    expect(getComputedStyle(tables).overflowX).equals('auto')
    expect(getComputedStyle(tables).maxWidth).equals('100%')
    const key = document.querySelector('[data-testid="box-stats-key"]')!
    expect(tables.contains(key)).equals(false)
    expect(key.textContent).includes(
      '#P - Number of pitchesLBFP - Pitch count at the first pitch to the last batter facedS - Strikes'
    )
    expect(
      document.querySelectorAll('[data-testid="box-stats-key"]')
    ).has.length(1)
    expect(key.textContent).includes('AB - At bats')
    expect(key.textContent).includes('ER - Earned runs')
    for (const absent of ['HR - ', 'AVG - ', 'BF - '])
      expect(key.textContent).not.includes(absent)
    expect(
      column.compareDocumentPosition(key) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).does.not.equal(0)
    expect(
      column.querySelector('[data-testid="replay-box-score-line-figures"]')
    ).equals(null)
  })

  it('opens a name the reader may open, and leaves the rest as text', async () => {
    const opened: string[] = []
    await render(
      <ReplayBoxScore
        box={{
          ...nine,
          home: {
            ...nine.home,
            batting: [{ ...nine.home.batting[0], id: 77 }]
          }
        }}
        players={new Map([[nine.away.batting[0].id, 'usr_away']])}
        onOpenPlayer={userId => opened.push(userId)}
      />
    )
    const buttons = [...document.querySelectorAll('[role="button"]')].map(
      node => node.getAttribute('aria-label')
    )
    expect(buttons).deep.equals(['Open Harbor Hawks Batter'])
    document
      .querySelector<HTMLElement>('[aria-label="Open Harbor Hawks Batter"]')!
      .click()
    expect(opened).deep.equals(['usr_away'])
  })
})

describe('the replay box score as the game moves on', () => {
  afterEach(async () => {
    await unmount()
    await restoreMotion()
  })
  const wait = async (milliseconds: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  const el = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
  /** The leaf reading exactly `words`. */
  const cell = (words: string): HTMLElement | undefined =>
    leaves(document.body).find(node => node.textContent === words)
  /** The table's row whose name is `words`. */
  const row = (words: string): HTMLElement =>
    [
      ...el('replay-box-score-column').querySelectorAll<HTMLElement>('div')
    ].find(node => node.firstElementChild?.textContent === words)!
  const colour = (node: HTMLElement): string =>
    getComputedStyle(node).backgroundColor.replaceAll(' ', '')
  const rgb = (hex: string): RegExp => {
    const at = (from: number): number => parseInt(hex.slice(from, from + 2), 16)
    return new RegExp(`^rgba?\\(${at(1)},${at(3)},${at(5)}(,1)?\\)$`)
  }
  const ACTIVE = rgb(scoringSurface.active)
  const IDLE = rgb(scoringSurface.idle)

  /** The box with a reliever on the home side's mound. */
  const relieved: Box = {
    ...nine,
    home: {
      ...nine.home,
      pitching: [
        nine.home.pitching[0],
        { ...nine.home.pitching[0], id: 900, name: 'Reliever', lbfp: null }
      ]
    }
  }
  /** One more inning, or a run more in the last. */
  const innings = (away: number[]): Box => ({
    ...nine,
    away: { ...nine.away, innings: away }
  })

  it('eases a reliever’s row in and out inside his side, the other side not drawn anew', async () => {
    await preferMotion(false)
    await render(<ReplayBoxScore box={nine} />)
    const [rows, away, home] = [
      el('replay-box-score-rows'),
      el('replay-box-side-away'),
      el('replay-box-side-home')
    ]
    const batter = row('Harbor Hawks Batter')
    const line = el('replay-box-score-line')
    await rerender(<ReplayBoxScore box={relieved} />)
    expect(home.contains(cell('Reliever')!)).equals(true)
    // His pitches are not all known: a dash for LBFP.
    expect(row('Reliever').children[9].textContent).equals('—')
    const same = (): void => {
      expect(el('replay-box-score-rows')).equals(rows)
      expect(el('replay-box-side-away')).equals(away)
      expect(el('replay-box-side-home')).equals(home)
      expect(row('Harbor Hawks Batter')).equals(batter)
      expect(el('replay-box-score-line')).equals(line)
    }
    same()
    // He fades in where he joins, as he would out, and the rows below slide.
    const joined = motionAbove(cell('Reliever')!).props
    expect(joined.entering).equals(FADE_IN)
    expect(joined.exiting).instanceOf(FadeOut)
    expect(layoutAbove(batter)).not.equals(undefined)
    // Stepped back, he goes again.
    await rerender(<ReplayBoxScore box={nine} />)
    expect(cell('Reliever')).equals(undefined)
    same()
    // A pitch that changes no row slides none.
    await rerender(
      <ReplayBoxScore box={{ ...nine, home: { ...nine.home, hits: 5 } }} />
    )
    expect(layoutAbove(batter)).equals(undefined)
  })

  it('with Reduce Motion on, fades the tables and the key out as they were as they fade in with him', async () => {
    await preferMotion(true)
    await render(<ReplayBoxScore box={nine} />)
    const before = el('replay-box-score-rows')
    const line = el('replay-box-score-line')
    // A pitch that changes no row draws them where they stand.
    await rerender(
      <ReplayBoxScore box={{ ...nine, home: { ...nine.home, hits: 5 } }} />
    )
    expect(el('replay-box-score-rows')).equals(before)
    await rerender(<ReplayBoxScore box={relieved} />)
    const coming = el('replay-box-score-rows')
    expect(coming).not.equals(before)
    expect(drawnFade(coming)).deep.include({ from: 0, to: 1 })
    expect(coming.querySelector('[data-testid="box-stats-key"]')).not.equals(
      null
    )
    expect(before.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(before).position).equals('absolute')
    // The line score stands outside them.
    expect(el('replay-box-score-line')).equals(line)
    await fadeDone()
    expect(before.isConnected).equals(false)
    expect(Number(coming.style.opacity)).equals(1)
  })

  for (const reduced of [false, true])
    it(`passes the colour of the current row from one row to the next, both staying (reduce motion ${reduced})`, async () => {
      await preferMotion(reduced)
      const at = (current: number): Box => ({
        ...nine,
        away: {
          ...nine.away,
          batting: [1, 2].map(id => ({
            ...nine.away.batting[0],
            id,
            name: `Batter ${id}`,
            current: id === current
          }))
        }
      })
      await render(<ReplayBoxScore box={at(1)} />)
      const [first, second] = [row('Batter 1'), row('Batter 2')]
      expect(colour(first)).matches(ACTIVE)
      expect(colour(second)).matches(IDLE)
      expect(colour(row('Totals'))).matches(IDLE)
      expect(el('replay-box-current')).equals(first)
      await rerender(<ReplayBoxScore box={at(2)} />)
      await wait(300)
      expect(row('Batter 1')).equals(first)
      expect(row('Batter 2')).equals(second)
      expect(colour(first)).matches(IDLE)
      expect(colour(second)).matches(ACTIVE)
      expect(el('replay-box-current')).equals(second)
    })

  it('lights a row that joins as the current one from its first draw', async () => {
    await preferMotion(false)
    await render(<ReplayBoxScore box={nine} />)
    const [starter, reliever] = relieved.home.pitching
    await rerender(
      <ReplayBoxScore
        box={{
          ...relieved,
          home: {
            ...relieved.home,
            pitching: [starter, { ...reliever, current: true }]
          }
        }}
      />
    )
    expect(colour(row('Reliever'))).matches(ACTIVE)
  })

  it('cross-fades the line score as an inning begins and is stepped back, and only then, scrolled to its end', async () => {
    await preferMotion(false)
    const scrolled: Array<{ node: Element; left: number }> = []
    const scroll = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      'scroll'
    )
    window.HTMLElement.prototype.scroll = function (options?: any) {
      scrolled.push({ node: this, left: options.left })
    }
    /** Lays the innings out at `width`, as a browser would. */
    const layOut = async (width: number): Promise<void> => {
      const figures = el('replay-box-score-line-figures')
      Object.defineProperty(figures, 'scrollWidth', {
        configurable: true,
        value: width
      })
      await act(async () => {
        ;(
          figures.firstElementChild as unknown as {
            __reactLayoutHandler: (event: unknown) => void
          }
        ).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width, height: 66 } }
        })
      })
    }
    try {
      await render(<ReplayBoxScore box={innings([0, 1])} />)
      const line = el('replay-box-score-line')
      const tables = el('replay-box-score-tables')
      expect(motionAbove(line).props.entering).equals(undefined)
      // A run in an inning under way changes its figure alone.
      await rerender(<ReplayBoxScore box={innings([0, 2])} />)
      expect(el('replay-box-score-line')).equals(line)
      const ten = [0, 0, 0, 0, 0, 0, 0, 0, 0, 1]
      await rerender(<ReplayBoxScore box={innings(ten)} />)
      const tenth = el('replay-box-score-line')
      expect(tenth).not.equals(line)
      expect(motionAbove(tenth).props.entering).equals(FADE_IN)
      expect(line.isConnected).equals(false)
      await layOut(390)
      expect(scrolled.at(-1)).deep.equals({
        node: el('replay-box-score-line-figures'),
        left: 390
      })
      await rerender(<ReplayBoxScore box={innings([0, 2])} />)
      expect(el('replay-box-score-line')).not.equals(tenth)
      expect(motionAbove(el('replay-box-score-line')).props.entering).equals(
        FADE_IN
      )
      expect(el('replay-box-score-tables')).equals(tables)
    } finally {
      if (scroll == null)
        delete (window.HTMLElement.prototype as { scroll?: unknown }).scroll
      else Object.defineProperty(window.HTMLElement.prototype, 'scroll', scroll)
    }
  })

  it('gives LBFP the room its head takes, at any text size', async () => {
    const get = Dimensions.get.bind(Dimensions)
    try {
      for (const fontScale of [1, 2]) {
        Dimensions.get = dimension => ({ ...get(dimension), fontScale })
        await render(<ReplayBoxScore box={nine} />)
        const head = leaves(el('replay-box-score-column')).find(
          node => node.textContent === 'LBFP'
        )!
        const width = parseFloat(getComputedStyle(head).width)
        expect(width).least(textWidth('LBFP', 12 * fontScale))
        // Its figures stand under it.
        for (const name of ['Harbor Hawks Pitcher', 'Valley Pines Pitcher'])
          expect(
            parseFloat(getComputedStyle(row(name).children[9]).width)
          ).equals(width)
        await unmount()
      }
    } finally {
      Dimensions.get = get
    }
  })
})

describe('who a replay may open', () => {
  it('reads the box score’s own answer', () => {
    const line = (fields: object): any => ({
      userId: 'usr_1',
      gumboIds: [1],
      openable: true,
      ...fields
    })
    const players = openablePlayers({
      stats: undefined,
      batting: [
        line({}),
        line({ userId: null, gumboIds: [2] }),
        line({ userId: 'usr_3', gumboIds: [3], openable: false })
      ],
      pitching: [line({ userId: 'usr_5', gumboIds: [5] })]
    })
    expect([...players]).deep.equals([
      [1, 'usr_1'],
      [5, 'usr_5']
    ])
  })
})
