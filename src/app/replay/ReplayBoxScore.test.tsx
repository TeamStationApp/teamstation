import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Dimensions, View } from 'react-native'
import { FadeOut } from 'react-native-reanimated'

import {
  type ReplayBoxScore as Box,
  type ReplaySide,
  teamPitchingLine
} from '../../common/replay/replayBoxScore'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import {
  heightByContent,
  layOutByContent,
  pass,
  topByContent
} from '../../test/easedIn'
import { copyOf } from '../../test/fadingCopy'
import { layoutAbove, motionAbove } from '../../test/fiberProps'
import { preferMotion } from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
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

  /** Each pitcher's row and the totals under it, as their text reads. */
  const pitchingRows = (): string[] =>
    [
      ...document
        .querySelector('[data-testid="replay-box-score-column"]')!
        .querySelectorAll('div')
    ]
      .filter(node =>
        / Pitcher$|^Totals$/.test(node.firstElementChild?.textContent ?? '')
      )
      .map(row => row.textContent ?? '')
      // A pitching line's figures start with its innings, "9.0".
      .filter(text => /^(\D+ Pitcher|Totals)\d+\.\d/.test(text))

  it('draws no HBP where the rules count a hit batter as a ball or a strike', async () => {
    await render(
      <ReplayBoxScore
        box={{
          ...nine,
          statFlags: { ...BASEBALL_STAT_FLAGS, hitBatter: false }
        }}
      />
    )
    const all = leaves(document.body).map(node => node.textContent)
    expect(all).not.includes('HBP')
    expect(document.body.textContent).not.include('Hit by pitch')
    // IP H R ER BB SO #P LBFP S: the column, its figure and its total all gone.
    expect(pitchingRows()).deep.equals([
      'Harbor Hawks Pitcher9.041129101970',
      'Totals9.041129101—0',
      'Valley Pines Pitcher9.041129101970',
      'Totals9.041129101—0'
    ])
  })

  it('draws a team that pitches to itself with its R and ER alone, and adds them to its pitchers’ figures', async () => {
    const team = teamPitchingLine({ r: 2, er: 1 })
    await render(
      <ReplayBoxScore
        box={{
          away: { ...nine.away, pitching: [team] },
          home: { ...nine.home, pitching: [...nine.home.pitching, team] },
          from: null,
          statFlags: { ...BASEBALL_STAT_FLAGS, hitBatter: false }
        }}
      />
    )
    const text = document.body.textContent ?? ''
    // IP H R ER BB SO #P LBFP S, and the same dashes under its Totals.
    expect(text).includes('Team——21—————Totals——21—————')
    expect(text).includes(
      'Valley Pines Pitcher9.041129101970Team——21—————Totals9.043229101—0'
    )
  })

  it('keeps Baseball’s HBP, with flags or without', async () => {
    for (const box of [nine, { ...nine, statFlags: BASEBALL_STAT_FLAGS }]) {
      await render(<ReplayBoxScore box={box} />)
      const all = leaves(document.body).map(node => node.textContent)
      expect(all).includes('HBP')
      // IP H R ER BB SO HBP #P LBFP S.
      expect(pitchingRows()).deep.equals([
        'Harbor Hawks Pitcher9.0411290101970',
        'Totals9.0411290101—0',
        'Valley Pines Pitcher9.0411290101970',
        'Totals9.0411290101—0'
      ])
      await unmount()
    }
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

  it(
    'fades the light from one line to the next as the batter changes',
    steadily(async () => {
      const batting = (up: number): Box => ({
        ...nine,
        away: {
          ...nine.away,
          batting: [1, 2].map(id => ({
            ...nine.away.batting[0],
            id,
            name: `Batter ${id}`,
            current: id === up
          }))
        }
      })
      const line = (id: number): HTMLElement => {
        let node = leaves(document.body).find(
          one => one.textContent === `Batter ${id}`
        )!
        while (node.style.flexDirection !== 'row') node = node.parentElement!
        return node
      }
      const lights = (): string[] =>
        [1, 2].map(id => line(id).style.backgroundColor)
      const settle = async (): Promise<void> => {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 400))
        })
      }
      await render(<ReplayBoxScore box={batting(1)} />)
      const [lit, idle] = lights()
      expect(lit).not.equals(idle)
      await rerender(<ReplayBoxScore box={batting(2)} />)
      expect(line(2).dataset.testid).equals('replay-box-current')
      // Not lit in one frame.
      expect(lights()[1]).not.equals(lit)
      await settle()
      expect(lights()).deep.equals([idle, lit])
    })
  )
})

describe('the lines of a side that had none', function () {
  // Every frame of every line is laid out: a busy machine takes its time.
  this.timeout(60_000)
  const undo: Array<() => void> = []
  afterEach(async () => {
    await unmount()
    while (undo.length > 0) undo.pop()!()
  })
  const batters = Array.from({ length: 9 }, (_, index) => ({
    ...nine.away.batting[0],
    id: index + 1,
    name: `Batter ${index + 1}`
  }))
  const filled: Box = { ...nine, away: { ...nine.away, batting: batters } }
  const empty: Box = {
    ...nine,
    away: { ...nine.away, batting: [], pitching: [] }
  }
  const column = (): HTMLElement =>
    document.querySelector<HTMLElement>(
      '[data-testid="replay-box-score-column"]'
    )!
  const word = (text: string): HTMLElement =>
    leaves(column()).find(node => node.textContent === text)!
  const topOf = (text: string): number => topByContent(word(text), column())
  const HEADINGS = ['Harbor Hawks pitching', 'Valley Pines batting']

  it(
    'grow in under their heading and shrink out as they were, moving what is below',
    steadily(async () => {
      undo.push(preferMotion(false), layOutByContent())
      await render(<ReplayBoxScore box={empty} />)
      const start = HEADINGS.map(topOf)
      const tall = heightByContent(column())
      /** The places the headings below take on their way. */
      const travel = async (): Promise<number[][]> => {
        const seen: number[][] = []
        for (let n = 0; n < 13; n++) {
          await pass(40)
          seen.push(HEADINGS.map(topOf))
        }
        return seen
      }
      const between = (
        seen: number[][],
        from: number[],
        to: number[]
      ): void => {
        HEADINGS.forEach((heading, index) => {
          const places = seen.map(at => at[index])
          const said = `${heading}: ${places.join(' ')}`
          expect(places.at(-1), said).equals(to[index])
          const [low, high] = [from[index], to[index]].sort((a, b) => a - b)
          expect(
            places.filter(top => top > low + 1 && top < high - 1).length,
            said
          ).greaterThan(2)
        })
      }

      await rerender(<ReplayBoxScore box={filled} />)
      expect(HEADINGS.map(topOf), 'first frame').deep.equals(start)
      const down = await travel()
      // Nine batters and their Totals above the first; a pitcher and his
      // Totals too above the second. A line is a row of text in its padding.
      const line = 28
      const end = [start[0] + 10 * line, start[1] + 12 * line]
      between(down, start, end)
      expect(heightByContent(column())).equals(tall + 12 * line)

      await rerender(<ReplayBoxScore box={empty} />)
      expect(column().textContent, 'as they were').includes('Batter 9')
      expect(word('Batter 9').closest('[aria-hidden="true"]')).not.equals(null)
      between(await travel(), end, start)
      expect(column().textContent).not.includes('Batter 9')
    })
  )

  it(
    'stand at once where they are first drawn, and a changed line is drawn in place',
    steadily(async () => {
      undo.push(preferMotion(false), layOutByContent())
      await render(<ReplayBoxScore box={filled} />)
      const start = HEADINGS.map(topOf)
      const name = word('Batter 1')
      await pass(100)
      expect(HEADINGS.map(topOf)).deep.equals(start)
      const hit = [{ ...batters[0], ab: 77 }, ...batters.slice(1)]
      await rerender(
        <ReplayBoxScore
          box={{ ...filled, away: { ...filled.away, batting: hit } }}
        />
      )
      expect(word('77')).not.equals(undefined)
      expect(word('Batter 1')).equals(name)
      expect(HEADINGS.map(topOf)).deep.equals(start)
    })
  )
})

describe('the replay box score as the game moves on', () => {
  const undo: Array<() => void> = []
  afterEach(async () => {
    await unmount()
    while (undo.length > 0) undo.pop()!()
  })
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

  /** A test on a steady clock, with motion on and the lines laid out. */
  const moving = (run: () => Promise<void>): (() => Promise<void>) =>
    steadily(async () => {
      undo.push(preferMotion(false), layOutByContent())
      await run()
    })

  it(
    'eases a reliever’s row in and out inside his table, the others not drawn anew',
    moving(async () => {
      await render(<ReplayBoxScore box={nine} />)
      const batter = row('Harbor Hawks Batter')
      const starter = row('Valley Pines Pitcher')
      const line = el('replay-box-score-line')
      const column = el('replay-box-score-column')
      const tall = heightByContent(column)
      const same = (): void => {
        expect(el('replay-box-score-column')).equals(column)
        expect(row('Harbor Hawks Batter')).equals(batter)
        expect(row('Valley Pines Pitcher')).equals(starter)
        expect(el('replay-box-score-line')).equals(line)
      }
      await rerender(<ReplayBoxScore box={relieved} />)
      same()
      // His pitches are not all known: a dash for LBFP.
      expect(row('Reliever').children[9].textContent).equals('—')
      // He fades in where he joins, as he would out, and the rows below slide.
      const joined = motionAbove(cell('Reliever')!).props
      expect(joined.entering).equals(FADE_IN)
      expect(joined.exiting).instanceOf(FadeOut)
      expect(layoutAbove(starter)).not.equals(undefined)
      // Those of another table are moved by the page alone.
      expect(layoutAbove(batter)).equals(undefined)
      // The table grows to him, rather than jumping.
      expect(heightByContent(column)).lessThan(tall + 28)
      await pass(400)
      expect(heightByContent(column)).equals(tall + 28)
      // Stepped back, he goes again.
      await rerender(<ReplayBoxScore box={nine} />)
      same()
      expect(heightByContent(column)).greaterThan(tall)
      await pass(400)
      expect(heightByContent(column)).equals(tall)
      // A pitch that changes no row slides none.
      await rerender(
        <ReplayBoxScore box={{ ...nine, home: { ...nine.home, hits: 5 } }} />
      )
      expect(layoutAbove(starter)).equals(undefined)
    })
  )

  it('lights a row that joins as the current one from its first draw', async () => {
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

  it(
    'cross-fades the line score as an inning begins and is stepped back, and only then, scrolled to its end',
    moving(async () => {
      const scrolled: Array<{ node: Element; left: number }> = []
      const scroll = Object.getOwnPropertyDescriptor(
        window.HTMLElement.prototype,
        'scroll'
      )
      undo.push(() => {
        if (scroll == null)
          delete (window.HTMLElement.prototype as { scroll?: unknown }).scroll
        else
          Object.defineProperty(window.HTMLElement.prototype, 'scroll', scroll)
      })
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
      await render(<ReplayBoxScore box={innings([0, 1])} />)
      const line = el('replay-box-score-line')
      const tables = el('replay-box-score-tables')
      // A run in an inning under way changes its figure alone.
      await rerender(<ReplayBoxScore box={innings([0, 2])} />)
      expect(el('replay-box-score-line')).equals(line)
      const ten = [0, 0, 0, 0, 0, 0, 0, 0, 0, 1]
      await rerender(<ReplayBoxScore box={innings(ten)} />)
      const tenth = el('replay-box-score-line')
      expect(tenth).not.equals(line)
      expect(copyOf(line).leaving).equals(true)
      expect(copyOf(tenth).opacity).lessThan(1)
      await layOut(390)
      expect(scrolled.at(-1)).deep.equals({
        node: el('replay-box-score-line-figures'),
        left: 390
      })
      await pass(400)
      expect(line.isConnected).equals(false)
      expect(copyOf(tenth).opacity).equals(1)
      await rerender(<ReplayBoxScore box={innings([0, 2])} />)
      expect(el('replay-box-score-line')).not.equals(tenth)
      expect(copyOf(tenth).leaving).equals(true)
      expect(el('replay-box-score-tables')).equals(tables)
    })
  )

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
