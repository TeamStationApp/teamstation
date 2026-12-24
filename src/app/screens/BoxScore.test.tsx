import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { FadeOut } from 'react-native-reanimated'

import {
  asBattingRow,
  asPitchingRow,
  type BattingRow,
  type BoxScore as BoxScoreData,
  type GameDetail,
  type LineScoreSide,
  type PitchingRow,
  type TeamLine,
  TeamStationClient
} from '../../common/api'
import {
  BASEBALL_STAT_FLAGS,
  type StatFlags,
  statFlagsOf
} from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import { drawnFade, fadeDone } from '../../test/drawnFade'
import {
  layoutAbove,
  motionAbove,
  propsAbove,
  propsOf
} from '../../test/fiberProps'
import { ComesIn } from '../components/ComesIn'
import { ContentEase } from '../components/contentEase'
import { FADE_IN } from '../components/presenceMotion'
import { ReducedCrossFade } from '../components/ReducedCrossFade'
import { Reveal } from '../components/Reveal'
import { PaneFrameProvider } from '../components/useBreakpoint'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { battingOrder, BoxScore } from './BoxScore'
import { GameScreen } from './GameScreen'

let root: Root | undefined
let host: HTMLElement | undefined

/* eslint-disable @typescript-eslint/unbound-method -- Kept to put back. */
const reduceMotionQuery = AccessibilityInfo.isReduceMotionEnabled
const reduceMotionListener = AccessibilityInfo.addEventListener
/* eslint-enable @typescript-eslint/unbound-method */
/** Whether a test answered Reduce Motion itself (`prefer`). */
let preferred = false

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
  AccessibilityInfo.isReduceMotionEnabled = reduceMotionQuery
  AccessibilityInfo.addEventListener = reduceMotionListener
  // The next test's views start from the platform's own answer again.
  if (preferred) await settleMotionPreference()
  preferred = false
})

/**
 * Answers Reduce Motion as asked. The last answer is remembered, so a view
 * drawn after this starts from it, as one drawn after the app's first does.
 */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  preferred = true
  await settleMotionPreference()
}

/** Has a view ask the setting, which every view drawn after it remembers. */
async function settleMotionPreference(): Promise<void> {
  const settling = createRoot(document.createElement('div'))
  await act(async () => {
    settling.render(<ReducedCrossFade shows="">{null}</ReducedCrossFade>)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await act(async () => {
    settling.unmount()
  })
}

/** A view's own opacity, as Reanimated last drew it. */
function opacityOf(node: Element): number {
  const value = (node as HTMLElement).style.opacity
  return value === '' ? 1 : Number(value)
}

/** `#F5F7F1` → `rgb(245, 247, 241)`, as the computed style reports it. */
function rgb(hex: string): string {
  const channel = (at: number): number => parseInt(hex.slice(at, at + 2), 16)
  return `rgb(${channel(1)}, ${channel(3)}, ${channel(5)})`
}

/**
 * The frozen cells showing `text`: leaves in a table's names column, which
 * sits beside the horizontal scroll rather than in it.
 */
function frozen(container: HTMLElement, text: string): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[data-testid="frozen-names"] *')
  ).filter(node => node.children.length === 0 && node.textContent === text)
}

/** The table a frozen cell belongs to: its names and its figures. */
function tableOf(cell: HTMLElement): {
  names: HTMLElement[]
  figures: HTMLElement[]
  scroller: HTMLElement
} {
  const column = cell.closest<HTMLElement>('[data-testid="frozen-names"]')!
  const scroller = column.parentElement!.querySelector<HTMLElement>(
    ':scope > [data-testid="frozen-figures"]'
  )!
  return {
    names: Array.from(column.children) as HTMLElement[],
    figures: Array.from(
      scroller.firstElementChild!.firstElementChild!.children
    ) as HTMLElement[],
    scroller
  }
}

/**
 * A row read across both halves: its name, then its figures at the same
 * index beside the scroll. `row` 0 is the head.
 */
function rowAcross(
  container: HTMLElement,
  name: string,
  row?: number
): string[] {
  const [cell] = frozen(container, name)
  expect(cell, `frozen ${name}`).not.equals(undefined)
  const { names, figures } = tableOf(cell)
  const index = row ?? names.findIndex(each => each.contains(cell))
  return [
    names[index].textContent ?? '',
    ...Array.from(figures[index].children).map(each => each.textContent ?? '')
  ]
}

const BLAIR = asPitchingRow({
  userId: userIdOfGumbo(2),
  gumboId: 2,
  shortName: 'Blair',
  teamId: 'away',
  ip: '5.0',
  outs: 15,
  bf: 20,
  h: 4,
  hr: 0,
  hbp: 0,
  r: 1,
  er: 1,
  bb: 1,
  k: 6,
  rates: {}
})

async function boxScore(
  pitching: PitchingRow[] = [],
  batting?: BattingRow[]
): Promise<HTMLElement> {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => ({
    ...gameFixture,
    linescore: {
      away: { runs: [1, 0], r: 1, h: 2, e: 0, bb: 0, k: 2, hr: 0, hbp: 0 },
      home: { runs: [0], r: 0, h: 1, e: 0, bb: 0, k: 1, hr: 0, hbp: 0 }
    }
  })
  client.teams = async () => []
  client.boxScore = async () => ({
    stats: undefined,
    batting: batting ?? [
      asBattingRow({
        userId: userIdOfGumbo(1),
        gumboId: 1,
        shortName: 'Alex L',
        teamId: 'away',
        pa: 2,
        ab: 2,
        h: 1,
        singles: 1,
        doubles: 0,
        triples: 0,
        hr: 0,
        bb: 0,
        k: 1,
        hbp: 0,
        rbi: 1,
        rates: { avg: 0.5, obp: 0.5, slg: 0.5, ops: 1 }
      })
    ],
    pitching
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <GestureHandlerRootView>
          <GameScreen
            signedIn
            client={client}
            gameId="g1"
            initialTab="boxScore"
          />
        </GestureHandlerRootView>
      </ThemeProvider>
    )
  })
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  return host
}

/** A non-member's box score: the server sends the runs and keeps the rest. */
async function nonMemberBoxScore(): Promise<{
  container: HTMLElement
  asked: string[]
}> {
  const asked: string[] = []
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const side = (runs: number[], r: number): LineScoreSide => ({
    runs,
    r,
    h: null,
    e: null,
    bb: null,
    k: null,
    hr: null,
    hbp: null
  })
  client.game = async () => ({
    ...gameFixture,
    nonMemberView: true,
    canScore: false,
    status: 'final',
    awayScore: 1,
    homeScore: 7,
    linescore: { away: side([1, 0], 1), home: side([3, 4], 7) }
  })
  client.teams = async () => []
  client.boxScore = async () => {
    asked.push('boxScore')
    throw new Error('kept for members')
  }
  client.playback = async () => {
    asked.push('playback')
    throw new Error('kept for members')
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <GestureHandlerRootView>
          <GameScreen
            signedIn
            client={client}
            gameId="g1"
            initialTab="boxScore"
          />
        </GestureHandlerRootView>
      </ThemeProvider>
    )
  })
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  return { container: host, asked }
}

describe('a non-member’s box score', function () {
  it('keeps the membership explanation when no custom access action is provided', async () => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <BoxScore
          game={{ ...gameFixture, nonMemberView: true }}
          box={undefined}
          theme={tsBallpark}
          sideBySide={false}
        />
      )
    })
    expect(host.querySelector('[role="alert"]')?.textContent).equals(
      'You need to be a member of one of these teams to see individual player stats.'
    )
    expect(host.textContent).not.includes('Batting —')
  })
  it('shows the line score by inning, then the members-only message, readably, and asks for no tables', async function () {
    this.timeout(10000)
    const { container, asked } = await nonMemberBoxScore()
    const text = container.textContent ?? ''
    const message =
      'You need to be a member of one of these teams to see individual player stats.'
    expect(text).includes(message)
    // The page's own text colour, not a hint's.
    const notice = container.querySelector('[role="alert"]')
    expect(notice?.textContent).equals(message)
    expect(getComputedStyle(notice!).color).equals(
      rgb(tsBallpark.primaryTextColor)
    )
    // The innings and the runs come first, and the counts the server kept
    // back are not drawn as dashes.
    expect(rowAcross(container, 'Owls')).deep.equals(['Owls', '1', '0', '1'])
    expect(rowAcross(container, 'Owls', 0)).deep.equals(['', '1', '2', 'R'])
    expect(text.indexOf('Hawks')).lessThan(text.indexOf(message))
    expect(text).not.includes('Batting —')
    expect(text).not.includes('Pitching —')
    expect(asked).deep.equals([])
  })
})

describe('the box score', function () {
  it('draws the line score’s frozen names, and the cell above them, on the card’s white', async function () {
    this.timeout(10000)
    const container = await boxScore()
    const card = rgb(tsBallpark.cardBackgroundColor)
    for (const name of ['Owls', 'Hawks']) {
      const [cell] = frozen(container, name)
      expect(cell, `frozen ${name}`).not.equals(undefined)
      const { names } = tableOf(cell)
      const row = names.find(each => each.contains(cell))!
      expect(getComputedStyle(row).backgroundColor, name).equals(card)
      // The line score's head row comes first; its frozen cell is empty.
      expect(names[0].textContent).equals('')
      expect(getComputedStyle(names[0]).backgroundColor).equals(card)
    }
  })

  it('keeps the page colour behind a batting table’s frozen names', async function () {
    this.timeout(10000)
    const container = await boxScore()
    const [alex] = frozen(container, 'Alex L')
    expect(alex, 'frozen Alex L').not.equals(undefined)
    const { names } = tableOf(alex)
    const page = rgb(tsBallpark.backgroundColor)
    expect(
      getComputedStyle(names.find(each => each.contains(alex))!).backgroundColor
    ).equals(page)
    expect(getComputedStyle(names[0]).backgroundColor).equals(page)
  })

  it('keeps every table’s names outside its sideways scroll, and its figures in it', async function () {
    this.timeout(10000)
    const container = await boxScore([BLAIR])
    for (const name of ['Owls', 'Alex L', 'Blair']) {
      const [cell] = frozen(container, name)
      expect(cell, name).not.equals(undefined)
      const { scroller } = tableOf(cell)
      expect(scroller.contains(cell), name).equals(false)
      expect(getComputedStyle(scroller).overflowX, name).not.equals('visible')
      expect(cell.closest('[data-testid="frozen-figures"]'), name).equals(null)
    }
    expect(rowAcross(container, 'Alex L')).deep.equals([
      'Alex L',
      '2',
      '1',
      '0',
      '1',
      '0',
      '1',
      '0',
      '0',
      '–'
    ])
    // Nothing in the tables is pinned the old way any more.
    expect(
      Array.from(
        container.querySelectorAll<HTMLElement>(
          '[data-testid="frozen-names"] *, [data-testid="frozen-figures"] *'
        )
      ).some(node => getComputedStyle(node).position === 'sticky')
    ).equals(false)
  })

  it('omits a table with no lines and keeps the batting that has them', async function () {
    this.timeout(10000)
    const container = await boxScore()
    const text = container.textContent ?? ''
    expect(text).includes('Batting — Owls')
    expect(text).includes('Alex L')
    expect(text).not.includes('Pitching')
    expect(text).not.includes('No individual lines')
    expect(text).not.includes('Batting — Hawks')
    expect(text).includes('Hawks')
  })

  it('keeps pitching when that side has a line, and still omits the empty side', async function () {
    this.timeout(10000)
    const container = await boxScore([BLAIR])
    const text = container.textContent ?? ''
    expect(text).includes('Batting — Owls')
    expect(text).includes('Pitching — Owls')
    expect(text).includes('Blair')
    expect(text).not.includes('Pitching — Hawks')
    expect(text).not.includes('Batting — Hawks')
    expect(text).not.includes('No individual lines')
  })
  it('shows a withdrawn line under its placeholder name, with nobody behind it', async function () {
    this.timeout(10000)
    const withdrawn = asPitchingRow({
      ...BLAIR,
      userId: null,
      gumboId: null,
      shortName: 'RFlcns A'
    })
    expect(withdrawn.userId).equals(null)
    const container = await boxScore([BLAIR, withdrawn])
    const text = container.textContent ?? ''
    expect(text).includes('RFlcns A')
    expect(text).includes('Blair')
  })
  it('preserves batting appearance order for both sides and player links', async function () {
    this.timeout(10000)
    const rows = ['away', 'home'].flatMap((teamId, side) =>
      [0, 1].map(i =>
        asBattingRow({
          userId: userIdOfGumbo(100 + side * 2 + i),
          gumboId: 100 + side * 2 + i,
          shortName: `${side === 0 ? 'Away' : 'Home'} ${i === 0 ? 'Lead' : 'Power'}`,
          teamId,
          pa: i + 1,
          ab: i + 1,
          h: i,
          singles: i,
          doubles: 0,
          triples: 0,
          hr: 0,
          bb: 0,
          k: 0,
          hbp: 0,
          rbi: 0,
          rates: {}
        })
      )
    )
    const container = await boxScore([], rows)
    const text = container.textContent ?? ''
    expect(text.indexOf('Away Lead')).lessThan(text.indexOf('Away Power'))
    expect(text.indexOf('Home Lead')).lessThan(text.indexOf('Home Power'))
  })
})

/** A batting line: `pa` 0 is a player who has not come to the plate. */
function batter(
  userId: number,
  shortName: string,
  teamId: string,
  pa: number
): BattingRow {
  return asBattingRow({
    userId: userIdOfGumbo(userId),
    gumboId: userId,
    shortName,
    teamId,
    pa,
    ab: pa,
    h: 0,
    singles: 0,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 0,
    k: 0,
    hbp: 0,
    rbi: 0,
    rates: {}
  })
}

/** The box score module on its own, as a coach's screen draws it. */
async function moduleBoxScore(
  props: Partial<React.ComponentProps<typeof BoxScore>>
): Promise<string> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <BoxScore
          game={{
            ...gameFixture,
            linescore: {
              away: {
                runs: [1, 0],
                r: 1,
                h: 2,
                e: 0,
                bb: 0,
                k: 2,
                hr: 0,
                hbp: 0
              },
              home: { runs: [0], r: 0, h: 1, e: 0, bb: 0, k: 1, hr: 0, hbp: 0 }
            }
          }}
          box={undefined}
          theme={tsBallpark}
          sideBySide={false}
          {...props}
        />
      </ThemeProvider>
    )
  })
  return host.textContent ?? ''
}

describe('the line score’s team names', function () {
  const side = (): LineScoreSide => ({
    runs: [1],
    r: 1,
    h: 1,
    e: 0,
    bb: 0,
    k: 0,
    hr: 0,
    hbp: 0
  })

  it('sizes the column to its names, from a floor, up to a share of the pane', async function () {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <PaneFrameProvider frame={{ x: 0, y: 0, width: 400, height: 800 }}>
          <BoxScore
            game={{
              ...gameFixture,
              linescore: { away: side(), home: side() }
            }}
            box={{ stats: undefined, batting: [], pitching: [] }}
            theme={tsBallpark}
            sideBySide={false}
          />
        </PaneFrameProvider>
      )
    })
    const names = document.querySelector<HTMLElement>(
      '[data-testid="frozen-names"]'
    )!
    const style = getComputedStyle(names)
    expect(style.flexGrow).equals('0')
    expect(style.minWidth).equals('116px')
    expect(style.maxWidth).equals('180px')
  })
})

describe('the box score module (U24)', function () {
  const rows = [
    batter(1, 'Alex L', 'away', 2),
    batter(2, 'Blake S', 'away', 1),
    batter(3, 'Casey M', 'home', 1)
  ]
  const pitching = [
    BLAIR,
    asPitchingRow({
      ...BLAIR,
      userId: userIdOfGumbo(4),
      gumboId: 4,
      shortName: 'Drew Smyly',
      teamId: 'home'
    })
  ]

  for (const layout of [
    { sideBySide: false },
    { sideBySide: true },
    { first: 'away' as const, sideBySide: true }
  ])
    it(`places one complete key after both teams (${JSON.stringify(layout)})`, async function () {
      const text = await moduleBoxScore({
        box: { batting: rows, pitching, stats: undefined },
        ...layout
      })
      const keys = document.querySelectorAll('[data-testid="box-stats-key"]')
      expect(keys).has.length(1)
      for (const definition of [
        'AB - At bats',
        'AVG - Batting average',
        'BF - Batters faced',
        'ER - Earned runs',
        '#P - Number of pitches',
        'LBFP - Pitch count at the first pitch to the last batter faced',
        'S - Strikes',
        'E - Errors'
      ]) {
        expect(keys[0].textContent).includes(definition)
        expect(text.indexOf(definition)).greaterThan(
          text.lastIndexOf('Pitching —')
        )
      }
    })

  it('puts a coach’s side first: his batters, his pitchers, then the opponent’s', async function () {
    const text = await moduleBoxScore({
      box: { batting: rows, pitching, stats: undefined },
      first: 'away',
      sideBySide: true
    })
    const at = (words: string): number => {
      const index = text.indexOf(words)
      expect(index, words).greaterThan(-1)
      return index
    }
    // The line score, whatever the width.
    expect(at('Owls')).lessThan(at('Batting — Owls'))
    expect(at('Batting — Owls')).lessThan(at('Pitching — Owls'))
    expect(at('Pitching — Owls')).lessThan(at('Batting — Hawks'))
    expect(at('Batting — Hawks')).lessThan(at('Pitching — Hawks'))
    // In the order they came to the plate.
    expect(at('Alex L')).lessThan(at('Blake S'))
  })

  it('keeps the game screen’s order, home first in one column, without a side', async function () {
    const text = await moduleBoxScore({
      box: { batting: rows, pitching, stats: undefined }
    })
    expect(text.indexOf('Batting — Hawks')).lessThan(
      text.indexOf('Batting — Owls')
    )
  })

  it('shows a spinner while the lines load', async function () {
    await moduleBoxScore({ box: undefined, first: 'home' })
    expect(host!.querySelector('[role="progressbar"]')).not.equals(null)
  })

  it('follows those who batted with the rest of the order as it stands, on empty lines', function () {
    const runner = { ...batter(15, 'Runner', 'away', 0), r: 1 }
    const lines = [
      batter(10, 'Late', 'away', 0),
      batter(11, 'First', 'away', 3),
      batter(13, 'Gone', 'away', 0),
      batter(14, 'Second', 'away', 1),
      runner
    ]
    const order = [
      { userId: userIdOfGumbo(12), gumboId: 12, shortName: 'Early' },
      { userId: userIdOfGumbo(11), gumboId: 11, shortName: 'First' },
      { userId: null, gumboId: null, shortName: 'Made Up' },
      { userId: userIdOfGumbo(15), gumboId: 15, shortName: 'Runner' },
      { userId: userIdOfGumbo(10), gumboId: 10, shortName: 'Late' }
    ]
    const ordered = battingOrder(lines, order, 'away')
    expect(ordered.map(line => line.shortName)).deep.equals([
      'First',
      'Second',
      'Early',
      'Made Up',
      'Runner',
      'Late',
      'Gone'
    ])
    // Those yet to bat have empty lines; a runner who scored keeps his.
    expect(ordered[2]).deep.include({
      userId: userIdOfGumbo(12),
      teamId: 'away',
      pa: 0,
      ab: 0,
      h: 0,
      divisionAvg: null
    })
    expect(ordered[3]).deep.include({ userId: null, openable: false })
    expect(ordered[2].openable).equals(true)
    expect(ordered[4]).equals(runner)
    // A withdrawn line names the batter it stands in for, who has no account
    // any more: his name does not come back beside the placeholder.
    const placeholder = {
      ...batter(16, 'RFlcns A', 'away', 2),
      userId: null,
      openable: false,
      standsFor: 21
    }
    const withGone = [
      ...order.slice(0, 2),
      { userId: null, gumboId: 21, shortName: 'Mookie Betts' },
      ...order.slice(2)
    ]
    expect(
      battingOrder([...lines, placeholder], withGone, 'away').map(
        line => line.shortName
      )
    ).deep.equals([
      'First',
      'Second',
      'RFlcns A',
      'Early',
      'Made Up',
      'Runner',
      'Late',
      'Gone'
    ])
    // Another batter with no account ahead of him in the order, one taken off
    // the roster after batting or made up for the game, keeps his place: the
    // line is the withdrawn batter's, not the first such batter's.
    const offFirst = [
      order[1],
      { userId: null, gumboId: 30, shortName: 'Off Roster' },
      { userId: null, gumboId: 21, shortName: 'Mookie Betts' },
      { userId: null, gumboId: null, shortName: 'Made Up' }
    ]
    expect(
      battingOrder([...lines, placeholder], offFirst, 'away').map(
        line => line.shortName
      )
    ).deep.equals([
      'First',
      'Second',
      'RFlcns A',
      'Off Roster',
      'Made Up',
      'Late',
      'Gone',
      'Runner'
    ])
    // Two withdrawn lines stand in for their own two batters.
    const second = {
      ...placeholder,
      shortName: 'RFlcns B',
      pa: 1,
      standsFor: 22
    }
    expect(
      battingOrder(
        [...lines, placeholder, second],
        [
          ...offFirst,
          { userId: null, gumboId: 22, shortName: 'Shohei Ohtani' }
        ],
        'away'
      ).map(line => line.shortName)
    ).deep.equals([
      'First',
      'Second',
      'RFlcns A',
      'RFlcns B',
      'Off Roster',
      'Made Up',
      'Late',
      'Gone',
      'Runner'
    ])
    // A pool player whose add was rejected while the game was under way is
    // still in it, with his account: the line takes his place all the same.
    const pooled = [
      order[1],
      { userId: userIdOfGumbo(21), gumboId: 21, shortName: 'Mookie Betts' },
      order[4]
    ]
    const pooledOrder = battingOrder([...lines, placeholder], pooled, 'away')
    expect(pooledOrder.map(line => line.shortName)).deep.equals([
      'First',
      'Second',
      'RFlcns A',
      'Late',
      'Gone',
      'Runner'
    ])
    expect(pooledOrder.some(line => line.userId === userIdOfGumbo(21))).equals(
      false
    )
    // One yet to come up, a pitcher batting ninth, waits in his own slot
    // under the placeholder, not at the bottom.
    const ninth = {
      ...batter(18, 'RFlcns C', 'away', 0),
      userId: null,
      openable: false,
      standsFor: 23
    }
    expect(
      battingOrder(
        [...lines, ninth],
        [
          order[1],
          { userId: null, gumboId: 23, shortName: 'Clayton Kershaw' },
          order[4]
        ],
        'away'
      ).map(line => line.shortName)
    ).deep.equals(['First', 'Second', 'RFlcns C', 'Late', 'Gone', 'Runner'])
    // A withdrawn pinch runner who scored and never batted keeps his line.
    const runnerGone = {
      ...batter(17, 'RFlcns B', 'away', 0),
      r: 1,
      userId: null,
      openable: false,
      standsFor: null
    }
    expect(
      battingOrder([...lines, runnerGone], order, 'away').map(
        line => line.shortName
      )
    ).includes('RFlcns B')
    // Without an order, the server's.
    expect(battingOrder(lines).map(line => line.shortName)).deep.equals([
      'Late',
      'First',
      'Gone',
      'Second',
      'Runner'
    ])
  })

  it('lists a coach’s whole order and the opponent’s, before anyone has batted', async function () {
    const opened: string[] = []
    const text = await moduleBoxScore({
      box: {
        batting: [batter(3, 'Casey M', 'home', 1)],
        pitching: [],
        stats: undefined
      },
      first: 'home',
      lineups: {
        home: [
          { userId: userIdOfGumbo(5), shortName: 'Dana E' },
          { userId: userIdOfGumbo(3), shortName: 'Casey M' },
          { userId: null, shortName: 'Emil B' }
        ],
        away: [
          { userId: userIdOfGumbo(1), shortName: 'Alex L' },
          { userId: userIdOfGumbo(2), shortName: 'Blake S' }
        ]
      },
      onOpenPlayer: userId => {
        opened.push(userId)
      }
    })
    const at = (words: string): number => {
      const index = text.indexOf(words)
      expect(index, words).greaterThan(-1)
      return index
    }
    expect(at('Batting — Hawks')).lessThan(at('Casey M'))
    expect(at('Casey M')).lessThan(at('Dana E'))
    expect(at('Dana E')).lessThan(at('Emil B'))
    expect(at('Emil B')).lessThan(at('Batting — Owls'))
    expect(at('Batting — Owls')).lessThan(at('Alex L'))
    expect(at('Alex L')).lessThan(at('Blake S'))
    // Pitchers only once they have pitched.
    expect(text).not.includes('Pitching')
    // A made-up player has no page to open; the others do.
    expect(host!.querySelector('[role="button"][aria-label="Emil B"]')).equals(
      null
    )
    await act(async () => {
      host!
        .querySelector<HTMLElement>('[role="button"][aria-label="Dana E"]')!
        .click()
    })
    expect(opened).deep.equals([userIdOfGumbo(5)])
  })

  it('opens a pitcher from their line, and a withdrawn or unopenable pitcher from none', async function () {
    const opened: string[] = []
    await moduleBoxScore({
      game: gameFixture,
      box: {
        batting: [],
        pitching: [
          BLAIR,
          asPitchingRow({ ...BLAIR, userId: null, shortName: 'RFlcns A' }),
          // A pool player the viewer could not already see.
          asPitchingRow({
            ...BLAIR,
            userId: userIdOfGumbo(9),
            shortName: 'Freddie F',
            openable: false
          })
        ],
        stats: undefined
      },
      first: 'away',
      onOpenPlayer: userId => {
        opened.push(userId)
      }
    })
    expect(
      host!.querySelector('[role="button"][aria-label="RFlcns A"]')
    ).equals(null)
    expect(
      host!.querySelector('[role="button"][aria-label="Freddie F"]')
    ).equals(null)
    expect(host!.textContent).includes('Freddie F')
    await act(async () => {
      host!
        .querySelector<HTMLElement>('[role="button"][aria-label="Blair"]')!
        .click()
    })
    expect(opened).deep.equals([BLAIR.userId])
  })

  it('opens each line’s Player screen on the division its average is of, as each side counts the game', async function () {
    // Filed in the home side's division, B; the away side counts it in C.
    const opened: Array<
      [string, string | undefined, string | undefined, string | undefined]
    > = []
    const line = (
      gumbo: number,
      name: string,
      side: string,
      counted: string
    ): BattingRow =>
      asBattingRow({
        userId: userIdOfGumbo(gumbo),
        gumboId: gumbo,
        shortName: name,
        teamId: side,
        countedDivisionId: counted,
        pa: 2,
        ab: 2,
        h: 1,
        singles: 1,
        doubles: 0,
        triples: 0,
        hr: 0,
        bb: 0,
        k: 1,
        hbp: 0,
        rbi: 0,
        rates: { avg: 0.5 },
        divisionAvg: 0.5
      })
    await moduleBoxScore({
      game: { ...gameFixture, divisionId: 'div_b' },
      box: {
        batting: [
          line(1, 'Alex L', 'away', 'div_c'),
          line(5, 'Dana E', 'home', 'div_b')
        ],
        pitching: [{ ...BLAIR, teamId: 'away', countedDivisionId: 'div_c' }],
        stats: undefined
      },
      first: 'away',
      onOpenPlayer: (userId, _name, from) => {
        opened.push([userId, from?.divisionId, from?.teamId, from?.onTeam])
      }
    })
    for (const name of ['Alex L', 'Dana E', 'Blair']) {
      await act(async () => {
        host!
          .querySelector<HTMLElement>(`[role="button"][aria-label="${name}"]`)!
          .click()
      })
    }
    // The division alone: the team is only the one it was opened for.
    expect(opened).deep.equals([
      [userIdOfGumbo(1), 'div_c', undefined, 'away'],
      [userIdOfGumbo(5), 'div_b', undefined, 'home'],
      [BLAIR.userId, 'div_c', undefined, 'away']
    ])
  })

  it('opens a Player screen on the game’s division where an older server names none', async function () {
    const opened: Array<string | undefined> = []
    await moduleBoxScore({
      game: { ...gameFixture, divisionId: 'div_b' },
      box: { batting: [], pitching: [BLAIR], stats: undefined },
      first: 'away',
      onOpenPlayer: (_userId, _name, from) => {
        opened.push(from?.divisionId)
      }
    })
    await act(async () => {
      host!
        .querySelector<HTMLElement>('[role="button"][aria-label="Blair"]')!
        .click()
    })
    expect(opened).deep.equals(['div_b'])
  })

  it('draws a coach an empty line score before the game, over a word that it has not started', async function () {
    const text = await moduleBoxScore({
      game: { ...gameFixture, linescore: null },
      box: { batting: [], pitching: [], stats: undefined },
      first: 'away',
      lineups: {
        away: [{ userId: userIdOfGumbo(1), shortName: 'Alex L' }],
        home: []
      }
    })
    expect(text).includes('Owls')
    expect(text).includes('Hawks')
    expect(text.indexOf('Hawks')).lessThan(
      text.indexOf('The game has not started')
    )
    expect(text.indexOf('The game has not started')).lessThan(
      text.indexOf('Batting — Owls')
    )
    expect(text).includes('–')
  })

  it('leaves the game screen’s box score blank before the game, as it was', async function () {
    const text = await moduleBoxScore({
      game: { ...gameFixture, linescore: null },
      box: { batting: [], pitching: [], stats: undefined }
    })
    expect(text).equals('')
  })
})

describe('box score totals', function () {
  /** A batter with a division average that is nothing like the afternoon's. */
  const hitter = (
    id: number,
    ab: number,
    h: number,
    divisionAvg: number
  ): BattingRow =>
    asBattingRow({
      userId: userIdOfGumbo(id),
      gumboId: id,
      shortName: `Hitter ${id}`,
      teamId: 'away',
      pa: ab + 1,
      ab,
      h,
      singles: h,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 1,
      k: 1,
      hbp: 0,
      rbi: h,
      r: 1,
      rates: {},
      divisionAvg
    })
  const arm = (id: number, outs: number, ip: string): PitchingRow =>
    asPitchingRow({
      ...BLAIR,
      userId: userIdOfGumbo(id),
      gumboId: id,
      shortName: `Arm ${id}`,
      ip,
      outs,
      bf: outs + 1,
      h: 1,
      r: 1,
      er: 0,
      bb: 1,
      k: 2
    })

  it('ends a side’s batting with Totals: the summed counts, and hits over at-bats', async function () {
    await moduleBoxScore({
      box: {
        batting: [hitter(1, 3, 2, 0.111), hitter(2, 4, 1, 0.222)],
        pitching: [],
        stats: undefined
      }
    })
    const container = host!
    const total = rowAcross(container, 'Totals')
    // AB H R RBI BB K HR HBP AVG
    expect(total).deep.equals([
      'Totals',
      '7',
      '3',
      '2',
      '3',
      '2',
      '2',
      '0',
      '0',
      '.429'
    ])
    // Not the mean of the division averages on the rows.
    expect(total[9]).not.equals('.167')
    const { names } = tableOf(frozen(container, 'Totals')[0])
    expect(names.at(-1)!.textContent).equals('Totals')
    // The totals line opens nobody; a named player's row still does.
    expect(container.querySelector('[aria-label="Totals"]')).equals(null)
  })

  it('shows the empty mark for a side with no at-bats', async function () {
    await moduleBoxScore({
      box: {
        batting: [batter(5, 'Patient', 'away', 0)],
        pitching: [],
        stats: undefined
      }
    })
    expect(rowAcross(host!, 'Totals').at(-1)).equals('–')
  })

  it('ends a side’s pitching with Totals, its innings added as outs', async function () {
    await moduleBoxScore({
      box: {
        batting: [],
        pitching: [arm(7, 4, '1.1'), arm(8, 5, '1.2')],
        stats: undefined
      }
    })
    // IP BF H R ER BB K HR HBP #P LBFP S
    expect(rowAcross(host!, 'Totals')).deep.equals([
      'Totals',
      '3.0',
      '11',
      '2',
      '2',
      '0',
      '2',
      '4',
      '0',
      '0',
      '—',
      '—',
      '—'
    ])
  })

  it('totals one pitching line too, and grows no table for a side with none', async function () {
    const text = await moduleBoxScore({
      box: { batting: [], pitching: [BLAIR], stats: undefined }
    })
    expect(rowAcross(host!, 'Totals')[1]).equals('5.0')
    expect(text).includes('Pitching — Owls')
    expect(text).not.includes('Pitching — Hawks')
    expect(text.split('Totals').length - 1).equals(1)
  })

  it('leaves the line score as it was', async function () {
    await moduleBoxScore({
      box: { batting: [], pitching: [BLAIR], stats: undefined }
    })
    expect(rowAcross(host!, 'Owls')).deep.equals([
      'Owls',
      '1',
      '0',
      '1',
      '2',
      '0',
      '0'
    ])
  })

  it('keys made-up batters by their place, so two of them are two lines', async function () {
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => {
      errors.push(args.join(' '))
    }
    try {
      await moduleBoxScore({
        box: { batting: [], pitching: [], stats: undefined },
        first: 'away',
        lineups: {
          away: [
            { userId: null, shortName: 'Made Up' },
            { userId: null, shortName: 'Made Up Too' }
          ],
          home: []
        }
      })
    } finally {
      console.error = original
    }
    expect(frozen(host!, 'Made Up')).length(1)
    expect(frozen(host!, 'Made Up Too')).length(1)
    expect(
      errors.filter(error => String(error).includes('same key'))
    ).deep.equals([])
  })
})

describe('the box score as the game moves on', function () {
  const line = (runs: number[]): LineScoreSide => ({
    runs,
    r: runs.reduce((sum, each) => sum + each, 0),
    h: 1,
    e: 0,
    bb: 0,
    k: 0,
    hr: 0,
    hbp: 0
  })
  const gameWith = (away: number[], home: number[]): GameDetail => ({
    ...gameFixture,
    linescore: { away: line(away), home: line(home) }
  })
  const before: GameDetail = { ...gameFixture, linescore: null }
  const NOTHING: BoxScoreData = { batting: [], pitching: [], stats: undefined }
  const full: BoxScoreData = {
    batting: [batter(1, 'Alex L', 'away', 2), batter(3, 'Casey M', 'home', 1)],
    pitching: [{ ...BLAIR, lbfp: 61 }],
    stats: undefined
  }

  /** Draws the box, running `probe` in the commit that does, before paint. */
  async function draw(
    props: Partial<React.ComponentProps<typeof BoxScore>>,
    probe?: () => void
  ): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <BoxScore
            game={gameWith([1], [0])}
            box={full}
            theme={tsBallpark}
            sideBySide={false}
            {...props}
          />
          <Probe run={probe} />
        </ThemeProvider>
      )
    })
  }
  function Probe({ run }: { run?: () => void }): null {
    useLayoutEffect(() => {
      run?.()
    })
    return null
  }
  const at = (id: string): HTMLElement | null =>
    host!.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  /** The line score's own table, which its frozen names stand in. */
  const lineScore = (): HTMLElement =>
    at('box-line-score')!.querySelector('[data-testid="frozen-names"]')!
      .parentElement!
  /** Whether the box `node` is in was drawn to fade in as it came. */
  const comes = (node: HTMLElement): boolean =>
    propsAbove<{ comes: boolean }>(node, ComesIn)[0].comes
  /** The opacity of the nearest view above `node` that has one of its own. */
  const opacityAround = (node: HTMLElement): number => {
    let at = node.parentElement
    while (at?.style.opacity === '') at = at.parentElement
    return at == null ? 1 : opacityOf(at)
  }
  const wait = async (milliseconds: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  type Measured = Element & { __reactLayoutHandler?: (event: unknown) => void }
  /** Tells what `outer` holds how large it laid out, as a browser would. */
  async function layOut(outer: Element | null, height: number): Promise<void> {
    await act(async () => {
      ;(outer!.firstElementChild as Measured).__reactLayoutHandler?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 900, height } }
      })
    })
  }

  it('draws each pitcher’s LBFP after his pitch count, a dash in the totals', async function () {
    await draw({})
    const head = rowAcross(host!, 'Blair', 0)
    expect(head.slice(-3)).deep.equals(['#P', 'LBFP', 'S'])
    expect(rowAcross(host!, 'Blair').at(-2)).equals('61')
    const { names } = tableOf(frozen(host!, 'Blair')[0])
    expect(rowAcross(host!, 'Blair', names.length - 1).at(-2)).equals('—')
    // One whose pitches are not all known.
    await draw({ box: { ...full, pitching: [{ ...BLAIR, lbfp: null }] } })
    expect(rowAcross(host!, 'Blair').at(-2)).equals('—')
  })

  for (const first of [undefined, 'home' as const])
    it(`fades a first read’s spinner out as the box fades in in its place (${first ?? 'game page'})`, async function () {
      await prefer(false)
      await draw({ first, box: undefined })
      const spinner = at('box-reading')!
      expect(spinner.querySelector('[role="progressbar"]')).not.equals(null)
      expect(at('box-score')).equals(null)
      let crossed = false
      await draw({ first }, () => {
        const box = at('box-score')
        if (box == null || crossed) return
        crossed = true
        // Still drawn where it stood, going, as the box comes.
        expect(at('box-reading')).equals(spinner)
        expect(spinner.getAttribute('aria-hidden')).equals('true')
        expect(comes(box)).equals(true)
        // Hidden from its first frame, however often the page draws it.
        expect(opacityAround(box)).equals(0)
      })
      expect(crossed).equals(true)
      expect(at('box-reading')).equals(null)
    })

  it('grows a side’s batting in above its pitching when it first bats, neither’s rows moving by themselves, and takes it back', async function () {
    await prefer(false)
    const home = [batter(3, 'Casey M', 'home', 1)]
    const pitching = [{ ...BLAIR, teamId: 'home' }]
    await draw({ box: { ...full, batting: [], pitching } })
    expect(at('box-batting-home')).equals(null)
    const table = at('box-pitching-home')!
    const [blair] = frozen(host!, 'Blair')
    await draw({ box: { ...full, batting: home, pitching } })
    const batted = at('box-batting-home')!
    expect(batted.nextElementSibling).equals(table)
    expect(batted.style.height).equals('0px')
    expect(opacityOf(batted)).equals(0)
    expect(frozen(batted, 'Casey M')).has.length(1)
    // The pitching table is moved by the one above it, through the layout.
    expect(at('box-pitching-home')).equals(table)
    expect(frozen(host!, 'Blair')[0]).equals(blair)
    expect(table.style.height).not.equals('0px')
    await layOut(batted, 90)
    await wait(400)
    expect(batted.style.height).equals('auto')
    // His at-bat is undone.
    await draw({ box: { ...full, batting: [], pitching } })
    expect(at('box-batting-home')).equals(batted)
    expect(batted.getAttribute('aria-hidden')).equals('true')
    expect(frozen(batted, 'Casey M')).has.length(1)
    await wait(400)
    expect(at('box-batting-home')).equals(null)
    expect(at('box-pitching-home')).equals(table)
  })

  it('stands a box it was given at once, with no spinner and no fade', async function () {
    await prefer(false)
    await draw({}, () => {
      expect(at('box-reading')).equals(null)
    })
    expect(comes(at('box-score')!)).equals(false)
    expect(opacityAround(at('box-score')!)).equals(1)
  })

  it('brings the line score and the key in with the first play, each in its Reveal, and takes them back with it', async function () {
    await prefer(false)
    await draw({ game: before, box: NOTHING })
    expect(host!.textContent).equals('')
    const box = at('box-score')
    await draw({})
    expect(at('box-score')).equals(box)
    for (const id of ['box-line-score', 'box-key-reveal']) {
      const reveal = at(id)!
      expect(reveal.style.height, id).equals('0px')
      expect(opacityOf(reveal), id).equals(0)
      await layOut(reveal, 90)
    }
    await wait(400)
    for (const id of ['box-line-score', 'box-key-reveal'])
      expect(at(id)!.style.height, id).equals('auto')
    // The play is undone.
    await draw({ game: before, box: NOTHING })
    for (const [id, words] of [
      ['box-line-score', 'Owls'],
      ['box-key-reveal', 'LBFP - ']
    ]) {
      expect(at(id)!.getAttribute('aria-hidden'), id).equals('true')
      expect(at(id)!.textContent, id).includes(words)
    }
    await wait(400)
    expect(at('box-line-score')).equals(null)
    expect(at('box-key-reveal')).equals(null)
    expect(at('box-score')).equals(box)
  })

  it('takes “not started” away through its Reveal when the first play lands', async function () {
    await prefer(false)
    await draw({ game: before, box: NOTHING, first: 'home' })
    const sentence = at('box-not-started')!
    const line = at('box-line-score')
    expect(sentence.textContent).equals('The game has not started')
    await layOut(sentence, 40)
    await draw({ first: 'home' })
    expect(at('box-not-started')).equals(sentence)
    expect(sentence.getAttribute('aria-hidden')).equals('true')
    expect(sentence.textContent).equals('The game has not started')
    // The empty line score was there already.
    expect(at('box-line-score')).equals(line)
    await wait(400)
    expect(at('box-not-started')).equals(null)
  })

  for (const first of [undefined, 'home' as const])
    it(`cross-fades the line score as an inning begins, and only then, over tables that stay (${first ?? 'game page'})`, async function () {
      await prefer(false)
      await draw({ first })
      const old = lineScore()
      const tables = at('box-tables')
      const away = at('box-side-away')
      const batting = frozen(host!, 'Alex L')[0]
      expect(motionAbove(old).props.entering).equals(undefined)
      // A run in the inning under way changes its figure alone.
      await draw({ first, game: gameWith([3], [0]) })
      expect(lineScore()).equals(old)
      expect(rowAcross(host!, 'Owls')[1]).equals('3')
      let crossed = false
      await draw({ first, game: gameWith([3, 0], [0]) }, () => {
        const tables = [
          ...at('box-line-score')!.querySelectorAll<HTMLElement>(
            '[data-testid="frozen-names"]'
          )
        ].map(names => names.parentElement!)
        if (crossed || tables.length !== 2) return
        crossed = true
        expect(tables).includes(old)
        const going = motionAbove(old).props
        expect(going.exiting).not.equals(undefined)
        expect(going.style).deep.include({ position: 'absolute' })
      })
      expect(crossed).equals(true)
      const next = lineScore()
      expect(next).not.equals(old)
      expect(old.isConnected).equals(false)
      expect(motionAbove(next).props.entering).equals(FADE_IN)
      expect(rowAcross(host!, 'Owls').slice(0, 3)).deep.equals([
        'Owls',
        '3',
        '0'
      ])
      expect(at('box-tables')).equals(tables)
      expect(at('box-side-away')).equals(away)
      expect(frozen(host!, 'Alex L')[0]).equals(batting)
    })

  it('scrolls a new inning’s line score to where the old one stood, and one just opened to its start', async function () {
    await prefer(false)
    const innings = (): HTMLElement =>
      lineScore().querySelector<HTMLElement>('[data-testid="frozen-figures"]')!
    await draw({})
    await layOut(innings(), 80)
    expect(innings().scrollLeft).equals(0)
    await act(async () => {
      innings().scrollLeft = 120
      innings().dispatchEvent(new window.Event('scroll'))
      await new Promise(resolve => setTimeout(resolve, 150))
    })
    await draw({ game: gameWith([1, 0], [0]) })
    await layOut(innings(), 80)
    expect(innings().scrollLeft).equals(120)
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    host!.remove()
    await draw({ game: gameWith([1, 0], [0]) })
    await layOut(innings(), 80)
    expect(innings().scrollLeft).equals(0)
  })

  describe('when the game’s rules change its columns', function () {
    const SLOWPITCH = statFlagsOf({
      hitBatter: 'ballOrStrike',
      infraction: 'illegalPitch',
      stealing: false,
      bunting: false,
      wildPitchPassedBall: false,
      homeRunLimit: 5
    })
    const reliever = (teamId: string, id: number, name: string): PitchingRow =>
      asPitchingRow({
        ...BLAIR,
        userId: userIdOfGumbo(id),
        gumboId: id,
        shortName: name,
        teamId
      })
    /** Two sides who have each batted and pitched. */
    const both: BoxScoreData = {
      ...full,
      pitching: [...full.pitching, reliever('home', 4, 'Drew P')]
    }
    /** The four tables by their Reveals, with a name in each. */
    const TABLES = {
      'box-batting-away': 'Alex L',
      'box-batting-home': 'Casey M',
      'box-pitching-away': 'Blair',
      'box-pitching-home': 'Drew P'
    }
    const ids = Object.keys(TABLES) as Array<keyof typeof TABLES>
    const drawn = (id: string): HTMLElement[] =>
      Array.from(
        at(id)!.querySelectorAll<HTMLElement>('[data-testid="frozen-figures"]')
      ).map(figures => figures.parentElement!)
    const keys = (): HTMLElement[] =>
      Array.from(
        host!.querySelectorAll<HTMLElement>('[data-testid="box-stats-key"]')
      )
    const head = (id: keyof typeof TABLES): string[] =>
      rowAcross(at(id)!, TABLES[id], 0)
    const under = (flags: StatFlags, box = both): BoxScoreData => ({
      ...box,
      statFlags: flags
    })
    /**
     * Draws `props`, checking in the commit that swaps them that each table
     * and the key stand twice: the old out of the flow, about to fade out,
     * and the new.
     */
    async function crosses(
      props: Partial<React.ComponentProps<typeof BoxScore>>
    ): Promise<void> {
      const old = [...ids.map(id => drawn(id)[0]), keys()[0]]
      let crossed = false
      await draw(props, () => {
        const now = [...ids.map(drawn), keys()]
        if (crossed || now.some(copies => copies.length !== 2)) return
        crossed = true
        now.forEach((copies, index) => {
          expect(copies).includes(old[index])
          const going = crossOf(old[index])
          expect(going.exiting).instanceOf(FadeOut)
          expect(going.style).deep.include({ position: 'absolute' })
        })
      })
      expect(crossed, 'both copies stood').equals(true)
      const now = [...ids.map(drawn), keys()]
      now.forEach((copies, index) => {
        expect(copies).has.length(1)
        expect(copies[0]).not.equals(old[index])
        expect(old[index].isConnected).equals(false)
        expect(crossOf(copies[0]).entering).equals(FADE_IN)
      })
    }
    /** The props of the copy of a cross-fade that `node` stands in. */
    const crossOf = (
      node: HTMLElement
    ): ReturnType<typeof motionAbove>['props'] => motionAbove(node).props

    for (const reduced of [false, true])
      it(`cross-fades each table and the key, there and back${reduced ? ', with Reduce Motion on too' : ''}`, async function () {
        await prefer(reduced)
        await draw({ box: under(BASEBALL_STAT_FLAGS) })
        const tables = at('box-tables')
        const line = lineScore()
        for (const id of ids) {
          expect(head(id)).includes('HBP').and.not.includes('ILP')
          expect(crossOf(drawn(id)[0]).entering).equals(undefined)
        }
        await crosses({ box: under(SLOWPITCH) })
        for (const id of ids) expect(head(id)).not.includes('HBP')
        expect(head('box-pitching-away')).includes('ILP')
        expect(keys()[0].textContent)
          .includes('ILP - Illegal pitches')
          .and.not.includes('HBP')
        // Rules released by an undo go the same way.
        await crosses({ box: under(BASEBALL_STAT_FLAGS) })
        for (const id of ids) expect(head(id)).includes('HBP')
        // Nothing around them is drawn anew, nor moves.
        expect(at('box-tables')).equals(tables)
        expect(lineScore()).equals(line)
        for (const id of ids) {
          expect(at(id)!.style.height).oneOf(['', 'auto'])
          expect(opacityOf(at(id)!)).equals(1)
        }
      })

    it('cross-fades the key alone when only what a label means changes', async function () {
      await prefer(false)
      await draw({ box: under(BASEBALL_STAT_FLAGS) })
      const old = ids.map(id => drawn(id)[0])
      const [key] = keys()
      await draw({ box: under({ ...BASEBALL_STAT_FLAGS, homeRunLimit: true }) })
      expect(ids.map(id => drawn(id)[0])).deep.equals(old)
      expect(keys()).has.length(1)
      expect(keys()[0]).not.equals(key)
      expect(keys()[0].textContent).includes('a home run over the limit')
    })

    it('keeps each table, and its row motion, as a batter and a pitcher join under the same rules', async function () {
      await prefer(false)
      await draw({ box: under(SLOWPITCH) })
      const old = ids.map(id => drawn(id)[0])
      const [key] = keys()
      await draw({
        box: under(SLOWPITCH, {
          ...both,
          batting: [...both.batting, batter(6, 'Remy B', 'away', 1)],
          pitching: [...both.pitching, reliever('home', 5, 'Sky R')]
        })
      })
      expect(ids.map(id => drawn(id)[0])).deep.equals(old)
      expect(keys()).deep.equals([key])
      for (const name of ['Remy B', 'Sky R']) {
        const [joined] = frozen(host!, name)
        expect(motionAbove(joined).props.entering, name).equals(FADE_IN)
        expect(motionAbove(joined).props.exiting, name).instanceOf(FadeOut)
      }
      expect(
        layoutAbove(frozen(at('box-batting-away')!, 'Totals')[0])
      ).not.equals(undefined)
    })

    it('leaves no row fading over the page when rows and columns change together', async function () {
      await prefer(false)
      // jsdom lays out nothing; the web's fading copies go in the parent.
      const proto = window.HTMLElement.prototype
      const old = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return this.parentElement
        }
      })
      try {
        await draw({ box: under(BASEBALL_STAT_FLAGS) })
        await wait(50)
        await draw({
          box: under(SLOWPITCH, {
            ...both,
            batting: [batter(6, 'Remy B', 'away', 1), both.batting[1]]
          })
        })
        // The old table fades out whole: no row of it does so by itself,
        // and none of the new one's comes in by itself.
        const batting = at('box-batting-away')!
        const [remy] = frozen(batting, 'Remy B')
        const row = tableOf(remy).names.find(each => each.contains(remy))!
        expect(motionAbove(row).props.entering).equals(undefined)
        const leaving = frozen(batting, 'Alex L')
        expect(leaving.length).most(1)
        for (const cell of leaving)
          expect(tableOf(cell).names.map(each => each.textContent)).deep.equals(
            ['Player', 'Alex L', 'Totals']
          )
        // The browser tells Reanimated that a fade has ended; jsdom plays none.
        for (const fading of host!.querySelectorAll<HTMLElement>('*'))
          if (fading.style.animationName === 'FadeOut')
            (
              fading as unknown as { onanimationend?: () => void }
            ).onanimationend?.()
        await wait(0)
        expect(host!.textContent).not.includes('Alex L')
        for (const id of ids) expect(drawn(id)).has.length(1)
        expect(keys()).has.length(1)
      } finally {
        Object.defineProperty(proto, 'offsetParent', old)
      }
    })

    it('scrolls each new table to where its own old one stood, and those of a box just opened to their start', async function () {
      await prefer(false)
      const figures = (id: string): HTMLElement =>
        drawn(id)[0].querySelector<HTMLElement>(
          '[data-testid="frozen-figures"]'
        )!
      const places = { 'box-batting-home': 60, 'box-pitching-away': 120 }
      const across = (): number[] => ids.map(id => figures(id).scrollLeft)
      const layAll = async (): Promise<void> => {
        for (const id of ids) await layOut(figures(id), 80)
      }
      await draw({ box: under(BASEBALL_STAT_FLAGS) })
      await layAll()
      expect(across()).deep.equals([0, 0, 0, 0])
      await act(async () => {
        for (const [id, left] of Object.entries(places)) {
          figures(id).scrollLeft = left
          figures(id).dispatchEvent(new window.Event('scroll'))
        }
        await new Promise(resolve => setTimeout(resolve, 150))
      })
      await draw({ box: under(SLOWPITCH) })
      await layAll()
      expect(across()).deep.equals([0, 60, 120, 0])
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      host!.remove()
      await draw({ box: under(SLOWPITCH) })
      await layAll()
      expect(across()).deep.equals([0, 0, 0, 0])
    })
  })

  it('keeps a non-member’s line score when he becomes a member, his message fading once the box is there', async function () {
    await prefer(false)
    const outside = { ...gameWith([1], [0]), nonMemberView: true }
    await draw({ game: outside, box: undefined })
    const [box, line, message] = [
      at('box-score'),
      lineScore(),
      at('box-members-only')!
    ]
    // A member now, his box still being read: nothing goes.
    await draw({ box: undefined })
    expect(lineScore()).equals(line)
    expect(at('box-members-only')).equals(message)
    expect(at('box-reading')).equals(null)
    let crossed = false
    await draw({}, () => {
      if (crossed || at('box-tables') == null) return
      crossed = true
      expect(at('box-members-only')).equals(message)
      expect(message.getAttribute('aria-hidden')).equals('true')
      expect(message.textContent).includes('You need to be a member')
    })
    expect(crossed).equals(true)
    expect(at('box-members-only')).equals(null)
    expect(lineScore()).equals(line)
    expect(at('box-score')).equals(box)
    expect(frozen(host!, 'Blair')).has.length(1)
  })

  it('with Reduce Motion on, draws the first play’s box as one new block that fades in, and no new one for an inning or a row', async function () {
    await prefer(true)
    await draw({ game: before, box: NOTHING })
    const empty = at('box-score')!
    await draw({})
    const played = at('box-score')!
    expect(played).not.equals(empty)
    expect(drawnFade(played)).deep.include({ from: 0, to: 1 })
    expect(empty.getAttribute('aria-hidden')).equals('true')
    // What it holds comes with it, not on its own.
    expect(opacityOf(at('box-line-score')!)).equals(1)
    await fadeDone()
    expect(empty.isConnected).equals(false)
    expect(opacityOf(at('box-score')!)).equals(1)
    // An inning, then a reliever: the block stands.
    await draw({ game: gameWith([1, 0], [0]) })
    expect(at('box-score')).equals(played)
    const line = lineScore()
    const tables = at('box-tables')
    await draw({
      game: gameWith([1, 0], [0]),
      box: {
        ...full,
        pitching: [
          ...full.pitching,
          asPitchingRow({
            ...BLAIR,
            userId: userIdOfGumbo(5),
            gumboId: 5,
            shortName: 'Remy'
          })
        ]
      }
    })
    expect(at('box-score')).equals(played)
    expect(lineScore()).equals(line)
    // The tables alone are drawn anew.
    expect(at('box-tables')).not.equals(tables)
    await fadeDone()
    // The play undone goes the same way it came.
    await draw({ game: before, box: NOTHING })
    expect(at('box-score')).not.equals(played)
    expect(played.getAttribute('aria-hidden')).equals('true')
    await fadeDone()
    expect(played.isConnected).equals(false)
    expect(host!.textContent).equals('')
  })
})

describe('the box score by the game’s rules', function () {
  const IPRIDE: StatFlags = {
    stealing: false,
    hitBatter: false,
    bunting: false,
    balk: false,
    wildPitch: false,
    illegalPitch: true,
    homeRunLimit: true,
    sacrificeSlap: true,
    mba: true
  }
  const pitcher = (
    id: number,
    name: string,
    teamId: string,
    ilp: number
  ): PitchingRow =>
    asPitchingRow({
      ...BLAIR,
      userId: userIdOfGumbo(id),
      gumboId: id,
      shortName: name,
      teamId,
      ilp
    })
  const hitter = (id: number, name: string, teamId: string): BattingRow =>
    asBattingRow({
      userId: userIdOfGumbo(id),
      gumboId: id,
      shortName: name,
      teamId,
      pa: 3,
      ab: 3,
      h: 1,
      singles: 1,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 0,
      k: 1,
      hbp: 0,
      rbi: 0,
      rates: {}
    })
  // The fixture's home side is `home`, its visitors `away`.
  const pitching = [
    pitcher(21, 'Pat V', 'home', 1),
    pitcher(22, 'Robin Q', 'home', 0)
  ]
  const batting = [hitter(23, 'Sam T', 'away')]
  /** A table's head, read across: the frozen cell, then its figures' labels. */
  const head = (name: string): string[] => rowAcross(host!, name, 0)

  it('shows ILP and no HBP under iPride’s flags, and a key to match', async function () {
    await moduleBoxScore({
      box: {
        batting,
        pitching,
        stats: undefined,
        statFlags: IPRIDE,
        teamLines: []
      }
    })
    expect(head('Pat V')).includes('ILP').and.not.includes('HBP')
    expect(head('Sam T')).not.includes('HBP')
    // ILP sums over the pitchers: 1 + 0.
    const totals = rowAcross(host!, 'Pat V', 3)
    expect(totals[0]).equals('Totals')
    expect(totals[head('Pat V').indexOf('ILP')]).equals('1')
    const key = document.querySelector('[data-testid="box-stats-key"]')!
    expect(key.textContent).includes('ILP - Illegal pitches')
    expect(key.textContent).includes(
      'AVG - Batting average; a home run over the limit is an at-bat and an out'
    )
  })

  it('shows today’s columns under Baseball’s flags, and without any', async function () {
    for (const statFlags of [BASEBALL_STAT_FLAGS, undefined]) {
      await moduleBoxScore({
        box: { batting, pitching, stats: undefined, statFlags }
      })
      expect(head('Pat V')).includes('HBP').and.not.includes('ILP')
      expect(head('Sam T')).includes('HBP')
      expect(
        document.querySelector('[data-testid="box-stats-key"]')!.textContent
      ).not.includes('over the limit')
      await act(async () => {
        root?.unmount()
      })
      host?.remove()
    }
  })

  it('ends the home pitching with the Team line: its R and ER, a dash elsewhere, in the totals', async function () {
    await moduleBoxScore({
      box: {
        batting,
        pitching,
        stats: undefined,
        statFlags: IPRIDE,
        teamLines: [
          { teamId: 'home', r: 2, er: 1, autoOuts: 0 },
          { teamId: 'away', r: 0, er: 0, autoOuts: 1 }
        ]
      }
    })
    const labels = head('Pat V')
    const team = rowAcross(host!, 'Team')
    const at = (label: string): string => team[labels.indexOf(label)]
    expect(team[0]).equals('Team')
    expect([at('R'), at('ER')]).deep.equals(['2', '1'])
    for (const label of [
      'IP',
      'BF',
      'H',
      'BB',
      'SO',
      'HR',
      'ILP',
      '#P',
      'LBFP',
      'S'
    ])
      expect(at(label), label).equals('—')
    const { names } = tableOf(frozen(host!, 'Team')[0])
    expect(names.at(-2)!.textContent).equals('Team')
    expect(names.at(-1)!.textContent).equals('Totals')
    // The pitchers' R 1 and 1, ER 1 and 1, and the Team line's.
    const totals = rowAcross(host!, 'Totals', names.length - 1)
    expect([
      totals[labels.indexOf('R')],
      totals[labels.indexOf('ER')]
    ]).deep.equals(['4', '3'])
    // A plain name, no button, and its figures spoken as the Team's.
    const cell = frozen(host!, 'Team')[0]
    expect(cell.closest('[role="button"]')).equals(null)
    expect(host!.querySelector('[role="button"][aria-label="Team"]')).equals(
      null
    )
    const spoken = [...host!.querySelectorAll('[aria-label]')]
      .map(node => node.getAttribute('aria-label') ?? '')
      .filter(label => label.startsWith('Team'))
    expect(spoken.length).greaterThan(0)
    // The visitors' Team line has no runs: no row.
    expect(frozen(host!, 'Team')).has.length(1)
  })

  it('draws no Team row without Team lines', async function () {
    await moduleBoxScore({
      box: { batting, pitching, stats: undefined, statFlags: IPRIDE }
    })
    expect(frozen(host!, 'Team')).has.length(0)
  })

  it('draws a Team line that joins a live box inside its side’s Reveal, the same one, which eases to its new height', async function () {
    await prefer(false)
    const game = {
      ...gameFixture,
      linescore: {
        away: { runs: [1, 0], r: 1, h: 2, e: 0, bb: 0, k: 2, hr: 0, hbp: 0 },
        home: { runs: [0], r: 0, h: 1, e: 0, bb: 0, k: 1, hr: 0, hbp: 0 }
      }
    }
    const draw = async (teamLines: TeamLine[]): Promise<void> => {
      const view = (
        <ThemeProvider>
          <BoxScore
            game={game}
            box={{
              batting,
              pitching: [...pitching, pitcher(24, 'Lee A', 'away', 0)],
              stats: undefined,
              statFlags: IPRIDE,
              teamLines
            }}
            theme={tsBallpark}
            sideBySide={false}
            first="home"
          />
        </ThemeProvider>
      )
      if (root == null) {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
      }
      await act(async () => {
        root!.render(view)
      })
    }
    const side = (key: string): HTMLElement =>
      host!.querySelector<HTMLElement>(`[data-testid="box-side-${key}"]`)!
    await draw([])
    const tables = host!.querySelector('[data-testid="box-tables"]')!
    const home = side('home')
    const away = side('away')
    const awayBefore = away.textContent
    const [pitcherBefore] = frozen(host!, 'Pat V')
    expect(home.contains(pitcherBefore)).equals(true)
    expect(frozen(host!, 'Team')).has.length(0)
    // Coach Game reads the box again as a play charges a run to the team.
    await draw([{ teamId: 'home', r: 1, er: 1, autoOuts: 0 }])
    expect(side('home')).equals(home)
    expect(side('away')).equals(away)
    expect(host!.querySelector('[data-testid="box-tables"]')).equals(tables)
    expect(opacityOf(tables)).equals(1)
    const [team] = frozen(host!, 'Team')
    expect(team, 'the Team row').not.equals(undefined)
    expect(home.contains(team)).equals(true)
    // It fades in where it joins, and the rows below it slide.
    const joined = motionAbove(team).props
    expect(joined.entering).equals(FADE_IN)
    expect(joined.exiting).instanceOf(FadeOut)
    expect(frozen(host!, 'Pat V')[0]).equals(pitcherBefore)
    const totals = frozen(home, 'Totals')
    expect(layoutAbove(totals.at(-1)!)).not.equals(undefined)
    // At rest none slides, whatever its figures.
    await draw([{ teamId: 'home', r: 2, er: 1, autoOuts: 0 }])
    expect(layoutAbove(totals.at(-1)!)).equals(undefined)
    // The side without a Team line draws as before.
    expect(side('away').textContent).equals(awayBefore)
  })
  it('tells the page’s pinned head as any of its boxes eases', async function () {
    const ease = (): void => undefined
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ContentEase.Provider value={ease}>
            <BoxScore
              game={gameFixture}
              box={{ batting, pitching, stats: undefined, statFlags: IPRIDE }}
              theme={tsBallpark}
              sideBySide={false}
            />
          </ContentEase.Provider>
        </ThemeProvider>
      )
    })
    const boxes = propsOf<{ still?: boolean; onEase?: unknown }>(Reveal)
    // The line score, “not started”, each side's two tables and the key ease,
    // the key as it comes and goes and as its lines change;
    // the spinner, the members' words and the tables as one only fade.
    expect(boxes.filter(box => box.still === true)).length(3)
    expect(
      boxes.filter(box => box.still !== true).map(box => box.onEase)
    ).deep.equals(Array(8).fill(ease))
  })

  it('leaves no row fading over the page once its table, or the box, has gone', async function () {
    await prefer(false)
    // jsdom lays out nothing; the web's fading copies go in the parent.
    const proto = window.HTMLElement.prototype
    const old = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
    Object.defineProperty(proto, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement
      }
    })
    const draw = async (pitchers: PitchingRow[] | null): Promise<void> => {
      if (root == null) {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
      }
      await act(async () => {
        root!.render(
          pitchers == null ? null : (
            <ThemeProvider>
              <BoxScore
                game={gameFixture}
                box={{
                  batting,
                  pitching: pitchers,
                  stats: undefined,
                  statFlags: IPRIDE
                }}
                theme={tsBallpark}
                sideBySide={false}
                first="home"
              />
            </ThemeProvider>
          )
        )
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }
    try {
      const visitor = pitcher(24, 'Lee A', 'away', 0)
      await draw([...pitching, visitor])
      expect(frozen(host!, 'Lee A')).has.length(1)
      // The play that brought him in is taken back: his table goes.
      await draw(pitching)
      expect(frozen(host!, 'Lee A')).has.length(0)
      expect(host!.textContent).not.includes('Lee A')
      await draw(null)
      expect(host!.textContent).equals('')
    } finally {
      Object.defineProperty(proto, 'offsetParent', old)
    }
  })
  it('with Reduce Motion on, fades the box out where it stood as the box with a joining Team line fades in, so nothing below a side moves at full opacity', async function () {
    await prefer(true)
    const game = {
      ...gameFixture,
      linescore: {
        away: { runs: [1, 0], r: 1, h: 2, e: 0, bb: 0, k: 2, hr: 0, hbp: 0 },
        home: { runs: [0], r: 0, h: 1, e: 0, bb: 0, k: 1, hr: 0, hbp: 0 }
      }
    }
    const draw = async (teamLines: TeamLine[]): Promise<void> => {
      const view = (
        <ThemeProvider>
          <BoxScore
            game={game}
            box={{
              batting,
              pitching: [...pitching, pitcher(24, 'Lee A', 'away', 0)],
              stats: undefined,
              statFlags: IPRIDE,
              teamLines
            }}
            theme={tsBallpark}
            sideBySide={false}
            first="home"
          />
        </ThemeProvider>
      )
      if (root == null) {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
      }
      await act(async () => {
        root!.render(view)
      })
    }
    const tables = (): Element =>
      host!.querySelector('[data-testid="box-tables"]')!
    await draw([])
    const before = tables()
    const key = before.querySelector('[data-testid="box-stats-key"]')
    expect(key, 'the box key').not.equals(null)
    expect(opacityOf(before)).equals(1)
    // A play that changes no row draws the box where it stands.
    await draw([])
    expect(tables()).equals(before)
    // The view both boxes stand in, laid out as tall as the box.
    const holder = before.parentElement as HTMLElement & {
      __reactLayoutHandler: (event: object) => void
    }
    await act(async () => {
      holder.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 1280, height: 1400 } }
      })
    })
    // Coach Game reads the box again as a play charges a run to the team.
    await draw([{ teamId: 'home', r: 1, er: 1, autoOuts: 0 }])
    const coming = tables()
    expect(coming).not.equals(before)
    // Each fades in CSS keyframes, which the platform starts with the first
    // frame that draws the new box, however long that frame takes to lay
    // out: the old out a little faster than the new comes in.
    expect(drawnFade(coming)).deep.include({ from: 0, to: 1, duration: 160 })
    expect(drawnFade(before)).deep.include({ from: 1, to: 0, duration: 120 })
    // The page stays as tall as the old box until it has gone.
    expect(holder.style.minHeight).equals('1400px')
    // The key below comes with the new box, rather than moving.
    const comingKey = coming.querySelector('[data-testid="box-stats-key"]')
    expect(comingKey).not.equals(null)
    expect(comingKey).not.equals(key)
    // The old box fades out where it stood, over the page.
    expect(before.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(before).position).equals('absolute')
    // Still drawn until its fade has run, however late its frames come.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(before.isConnected).equals(true)
    await drawnFade(before)!.end()
    expect(before.isConnected).equals(false)
    expect(opacityOf(tables())).equals(1)
    expect(holder.style.minHeight).equals('')
    // The sides it held went with it, leaving no copy over the page.
    expect(host!.querySelectorAll('[data-testid="box-side-home"]')).has.length(
      1
    )
    expect(frozen(host!, 'Team')).has.length(1)
    expect(tables().contains(frozen(host!, 'Team')[0])).equals(true)
  })
})
