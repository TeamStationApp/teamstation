import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { FadeOut } from 'react-native-reanimated'

import {
  asBattingRow,
  asGameDetail,
  asPitchingRow,
  type BattingRow,
  type BoxScore as BoxScoreData,
  type GameDetail,
  type LineScoreSide,
  type PitchingRow,
  type TeamLine,
  TeamStationClient
} from '../../common/api'
import type { GumboPlay } from '../../common/gumboPlay'
import { halfOutcomes, lineScore } from '../../common/scoring/linescore'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import {
  expectEases,
  expectWay,
  framesOf,
  heightByContent,
  layOutAll,
  layOutByContent,
  pass
} from '../../test/easedIn'
import { copyOf } from '../../test/fadingCopy'
import { layoutAbove, motionAbove } from '../../test/fiberProps'
import { laidOut } from '../../test/laidOut'
import { steadily } from '../../test/steadyClock'
import { ContentEase } from '../components/contentEase'
import { MOST_EASED } from '../components/Expanding'
import { FADE_IN } from '../components/presenceMotion'
import { ReducedCrossFade } from '../components/ReducedCrossFade'
import { Reveal } from '../components/Reveal'
import { PaneFrameProvider } from '../components/useBreakpoint'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { battingOrder, BoxScore, runsByInning } from './BoxScore'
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

describe('the line score’s innings', function () {
  /** A completed play closing a half at the score after it. */
  const play = (
    atBatIndex: number,
    inning: number,
    halfInning: 'top' | 'bottom',
    awayScore: number,
    homeScore: number
  ): GumboPlay =>
    ({
      about: { atBatIndex, inning, halfInning },
      result: { eventType: 'field_out', awayScore, homeScore },
      count: { balls: 0, strikes: 0, outs: 3 },
      runners: [],
      playEvents: []
    }) as unknown as GumboPlay

  async function lineOf(
    plays: GumboPlay[],
    away: number,
    home: number
  ): Promise<{ away: string[]; home: string[] }> {
    // Stored as the server stores it, and read as the app reads a game.
    const stored = JSON.parse(
      JSON.stringify(lineScore(plays, halfOutcomes(plays), away, home))
    ) as Record<string, unknown>
    const game = asGameDetail({
      nonMemberView: false,
      id: 'g1',
      awayTeamId: 'away',
      homeTeamId: 'home',
      awayTeamName: 'Owls',
      homeTeamName: 'Hawks',
      divisionId: null,
      startAt: null,
      venue: null,
      status: 'final',
      homeScore: home,
      awayScore: away,
      ingestStatus: 'done',
      ingestMessage: null,
      canScore: false,
      assignedRoles: { away: [], home: [] },
      videos: [],
      linescore: stored
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <BoxScore
          game={game}
          box={{ stats: undefined, batting: [], pitching: [] }}
          theme={tsBallpark}
          sideBySide={false}
        />
      )
    })
    return {
      away: rowAcross(host, 'Owls'),
      home: rowAcross(host, 'Hawks')
    }
  }

  it('heads each column by its inning, and leaves a half with no plays a dash, its runs in their own inning', async function () {
    // Part of a game imported: the top of the 2nd has no plays.
    const shown = await lineOf(
      [
        play(0, 1, 'top', 1, 0),
        play(1, 1, 'bottom', 1, 0),
        play(2, 2, 'bottom', 1, 2),
        play(3, 3, 'top', 3, 2),
        play(4, 3, 'bottom', 3, 2)
      ],
      3,
      2
    )
    expect(rowAcross(host!, 'Owls', 0).slice(1, 5)).deep.equals([
      '1',
      '2',
      '3',
      'R'
    ])
    expect(shown.away.slice(0, 5)).deep.equals(['Owls', '1', '–', '2', '3'])
    expect(shown.home.slice(0, 5)).deep.equals(['Hawks', '0', '2', '0', '2'])
  })

  it('shows the bottom of a last inning nobody batted in as the same dash', async function () {
    const shown = await lineOf(
      [
        play(0, 1, 'top', 0, 0),
        play(1, 1, 'bottom', 0, 1),
        play(2, 2, 'top', 0, 1)
      ],
      0,
      1
    )
    expect(shown.away.slice(0, 4)).deep.equals(['Owls', '0', '0', '0'])
    expect(shown.home.slice(0, 4)).deep.equals(['Hawks', '1', '–', '1'])
  })

  it('places a late inning stored alone under its own number, and falls back to the runs’ order for innings no real game has', function () {
    const side: LineScoreSide = {
      runs: [1, 2],
      r: 3,
      h: 1,
      e: 0,
      bb: 0,
      k: 0,
      hr: 0,
      hbp: 0
    }
    const home: LineScoreSide = { ...side, runs: [0], r: 0 }
    // A game imported from its 12th inning keeps the 12th's runs.
    const late = runsByInning({
      away: { ...side, runs: [2], r: 2 },
      home,
      innings: [{ num: 12, away: { runs: 2 }, home: { runs: 0 } }]
    })
    expect(late.away).deep.equals([...Array(11).fill(null), 2])
    expect(late.home).deep.equals([...Array(11).fill(null), 0])
    // Numbered far out, at 0, or in part: every run still shows, in order.
    for (const num of [2_000_000_000, 0, 1.5]) {
      const shown = runsByInning({
        away: side,
        home,
        innings: [
          { num: 1, away: { runs: 1 }, home: { runs: 0 } },
          { num, away: { runs: 2 }, home: {} }
        ]
      })
      expect(shown.away, String(num)).deep.equals([1, 2])
      expect(shown.home, String(num)).deep.equals([0, null])
    }
  })

  it('keeps a line score stored without its innings in its runs’ order', async function () {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const side = (runs: number[], r: number): LineScoreSide => ({
      runs,
      r,
      h: 1,
      e: 0,
      bb: 0,
      k: 0,
      hr: 0,
      hbp: 0
    })
    await act(async () => {
      root!.render(
        <BoxScore
          game={{
            ...gameFixture,
            linescore: { away: side([1, 0], 1), home: side([2], 2) }
          }}
          box={{ stats: undefined, batting: [], pitching: [] }}
          theme={tsBallpark}
          sideBySide={false}
        />
      )
    })
    expect(rowAcross(host, 'Owls').slice(0, 4)).deep.equals([
      'Owls',
      '1',
      '0',
      '1'
    ])
    expect(rowAcross(host, 'Hawks').slice(0, 4)).deep.equals([
      'Hawks',
      '2',
      '–',
      '2'
    ])
  })
})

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

describe('a forfeited game’s box score', function () {
  const forfeit = {
    kind: 'forfeit' as const,
    forfeitingTeamId: gameFixture.homeTeamId,
    homeScore: 0,
    awayScore: 7
  }
  const doubleForfeit = {
    kind: 'doubleForfeit' as const,
    forfeitingTeamId: null,
    homeScore: 0,
    awayScore: 0
  }
  const box = { batting: [], pitching: [BLAIR], stats: undefined }
  const linescore = {
    away: { runs: [1, 0], r: 1, h: 2, e: 0, bb: 0, k: 2, hr: 0, hbp: 0 },
    home: { runs: [0], r: 0, h: 1, e: 0, bb: 0, k: 1, hr: 0, hbp: 0 }
  }
  const official = (): HTMLElement | null =>
    host!.querySelector('[data-testid="box-official-result"]')

  for (const nonMemberView of [false, true])
    it(`says Forfeit: 7–0 above the line score (${nonMemberView ? 'non-member' : 'member'})`, async function () {
      const text = await moduleBoxScore({
        game: {
          ...gameFixture,
          status: 'final',
          nonMemberView,
          linescore,
          officialResult: forfeit
        },
        box
      })
      expect(official()?.textContent).equals('Forfeit: 7–0')
      expect(text.indexOf('Forfeit: 7–0')).lessThan(text.indexOf('Owls'))
    })

  it('says Double forfeit for a double forfeit', async function () {
    await moduleBoxScore({
      game: { ...gameFixture, status: 'final', officialResult: doubleForfeit },
      box
    })
    expect(official()?.textContent).equals('Double forfeit')
  })

  it(
    'opens and closes its line as a forfeit is recorded and undone, and fades another result in',
    steadily(async () => {
      await prefer(false)
      const putBack = layOutAll()
      try {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        const read = async (
          officialResult: typeof forfeit | typeof doubleForfeit | null
        ): Promise<void> => {
          await act(async () => {
            root!.render(
              <ThemeProvider>
                <BoxScore
                  game={{
                    ...gameFixture,
                    status: 'final',
                    linescore,
                    officialResult
                  }}
                  box={box}
                  theme={tsBallpark}
                  sideBySide={false}
                />
              </ThemeProvider>
            )
          })
        }
        await read(null)
        await expectEases({
          find: official,
          side: 'marginBottom',
          gap: tsBallpark.rem(tsBallpark.spaceMdRem),
          show: async () => {
            await read(forfeit)
          },
          hide: async () => {
            await read(null)
            expect(official()?.textContent).equals('Forfeit: 7–0')
          }
        })
        await read(forfeit)
        await pass(350)
        await read(doubleForfeit)
        const words = (): Array<string | null> =>
          [
            ...host!.querySelectorAll('[data-testid="box-official-result"]')
          ].map(line => line.textContent)
        expect(words()).has.members(['Forfeit: 7–0', 'Double forfeit'])
        await pass(350)
        expect(words()).deep.equals(['Double forfeit'])
      } finally {
        putBack()
      }
    })
  )

  it('says nothing of the kind without an official result', async function () {
    const text = await moduleBoxScore({
      game: { ...gameFixture, status: 'final', officialResult: null },
      box
    })
    expect(official()).equals(null)
    expect(text).not.includes('forfeit')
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
  /** The opacity of the nearest view above `node` that has one of its own. */
  const opacityAround = (node: HTMLElement): number => {
    let at = node.parentElement
    while (at?.style.opacity === '') at = at.parentElement
    return at == null ? 1 : opacityOf(at)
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

  /** A test on a steady clock, with motion on and every element laid out. */
  const moving = (run: () => Promise<void>): (() => Promise<void>) =>
    steadily(async () => {
      await prefer(false)
      const putBack = layOutAll()
      try {
        await run()
      } finally {
        putBack()
      }
    })

  it('draws each pitcher’s LBFP after his pitch count, a dash in the totals', async function () {
    await draw({})
    const head = rowAcross(host!, 'Blair', 0)
    expect(head.slice(-3)).deep.equals(['#P', 'LBFP', 'S'])
    expect(rowAcross(host!, 'Blair').at(-2)).equals('61')
    const { names } = tableOf(frozen(host!, 'Blair')[0])
    expect(rowAcross(host!, 'Blair', names.length - 1).at(-2)).equals('—')
    // One whose pitches are not all known.
    await draw({ box: { ...full, pitching: [{ ...BLAIR, lbfp: null }] } })
    await pass(400)
    expect(rowAcross(host!, 'Blair').at(-2)).equals('—')
  })

  for (const first of [undefined, 'home' as const])
    it(
      `fades a first read’s spinner out as the box fades in in its place (${first ?? 'game page'})`,
      moving(async () => {
        await draw({ first, box: undefined })
        const spinner = at('box-reading')!
        expect(spinner.querySelector('[role="progressbar"]')).not.equals(null)
        expect(at('box-score')).equals(null)
        let crossed = false
        await draw({ first }, () => {
          if (at('box-score') == null || crossed) return
          crossed = true
          // Still drawn where it stood, going, as the box comes.
          expect(at('box-reading')).equals(spinner)
        })
        expect(crossed).equals(true)
        await pass(400)
        expect(at('box-reading')).equals(null)
        expect(at('box-score')).not.equals(null)
      })
    )

  it(
    'grows a side’s batting in above its pitching when it first bats, neither’s rows moving by themselves, and takes it back',
    moving(async () => {
      const home = [batter(3, 'Casey M', 'home', 1)]
      const pitching = [{ ...BLAIR, teamId: 'home' }]
      await draw({ box: { ...full, batting: [], pitching } })
      expect(at('box-batting-home')).equals(null)
      const table = at('box-pitching-home')!
      const [blair] = frozen(host!, 'Blair')
      await draw({ box: { ...full, batting: home, pitching } })
      const batted = at('box-batting-home')!
      expect(batted.nextElementSibling).equals(table)
      expect(parseFloat(batted.style.height)).lessThan(40)
      expect(opacityOf(batted)).lessThan(1)
      expect(frozen(batted, 'Casey M')).has.length(1)
      // The pitching table is moved by the one above it, through the layout.
      expect(at('box-pitching-home')).equals(table)
      expect(frozen(host!, 'Blair')[0]).equals(blair)
      expect(layoutAbove(blair)).equals(undefined)
      await pass(400)
      expect(batted.style.height).equals('auto')
      // His at-bat is undone.
      await draw({ box: { ...full, batting: [], pitching } })
      expect(at('box-batting-home')).equals(batted)
      expect(batted.getAttribute('aria-hidden')).equals('true')
      expect(frozen(batted, 'Casey M')).has.length(1)
      await pass(400)
      expect(at('box-batting-home')).equals(null)
      expect(at('box-pitching-home')).equals(table)
    })
  )

  it(
    'stands a box it was given at once, with no spinner and no fade',
    moving(async () => {
      await draw({}, () => {
        expect(at('box-reading')).equals(null)
      })
      expect(opacityAround(at('box-score')!)).equals(1)
    })
  )

  it(
    'brings the line score and the key in with the first play, each in its Reveal, and takes them back with it',
    moving(async () => {
      await draw({ game: before, box: NOTHING })
      expect(host!.textContent).equals('')
      const box = at('box-score')
      await draw({})
      expect(at('box-score')).equals(box)
      for (const id of ['box-line-score', 'box-key-reveal']) {
        expect(parseFloat(at(id)!.style.height), id).lessThan(40)
        expect(opacityOf(at(id)!), id).lessThan(1)
      }
      await pass(400)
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
      await pass(400)
      expect(at('box-line-score')).equals(null)
      expect(at('box-key-reveal')).equals(null)
      expect(at('box-score')).equals(box)
    })
  )

  it(
    'takes “not started” away through its Reveal when the first play lands',
    moving(async () => {
      await draw({ game: before, box: NOTHING, first: 'home' })
      const sentence = at('box-not-started')!
      const line = at('box-line-score')
      expect(sentence.textContent).equals('The game has not started')
      await draw({ first: 'home' })
      expect(at('box-not-started')).equals(sentence)
      expect(sentence.getAttribute('aria-hidden')).equals('true')
      expect(sentence.textContent).equals('The game has not started')
      // The empty line score was there already.
      expect(at('box-line-score')).equals(line)
      await pass(400)
      expect(at('box-not-started')).equals(null)
    })
  )

  for (const first of [undefined, 'home' as const])
    it(
      `cross-fades the line score as an inning begins, and only then, over tables that stay (${first ?? 'game page'})`,
      moving(async () => {
        await draw({ first })
        const old = lineScore()
        const tables = at('box-tables')
        const away = at('box-side-away')
        const batting = frozen(host!, 'Alex L')[0]
        // A run in the inning under way changes its figure alone, in its cell.
        await draw({ first, game: gameWith([3], [0]) })
        expect(lineScore()).equals(old)
        await pass(400)
        expect(lineScore()).equals(old)
        expect(rowAcross(host!, 'Owls')[1]).equals('3')
        await draw({ first, game: gameWith([3, 0], [0]) })
        const next = lineScore()
        expect(next).not.equals(old)
        expect(copyOf(old).leaving).equals(true)
        expect(copyOf(next).leaving).equals(false)
        expect(copyOf(next).opacity).lessThan(1)
        await pass(400)
        expect(old.isConnected).equals(false)
        expect(lineScore()).equals(next)
        expect(rowAcross(host!, 'Owls').slice(0, 3)).deep.equals([
          'Owls',
          '3',
          '0'
        ])
        expect(at('box-tables')).equals(tables)
        expect(at('box-side-away')).equals(away)
        expect(frozen(host!, 'Alex L')[0]).equals(batting)
      })
    )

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

  it(
    'keeps a non-member’s line score when he becomes a member, his message fading once the box is there',
    moving(async () => {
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
        expect(message.textContent).includes('You need to be a member')
      })
      expect(crossed).equals(true)
      await pass(400)
      expect(at('box-members-only')).equals(null)
      expect(lineScore()).equals(line)
      expect(at('box-score')).equals(box)
      expect(frozen(host!, 'Blair')).has.length(1)
    })
  )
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

  it('totals a side with no pitcher but the Team by its R and ER alone', async function () {
    await moduleBoxScore({
      box: {
        batting,
        pitching: [],
        stats: undefined,
        statFlags: IPRIDE,
        teamLines: [{ teamId: 'home', r: 2, er: 1, autoOuts: 0 }]
      }
    })
    const labels = head('Team')
    for (const row of [1, 2]) {
      const told = rowAcross(host!, 'Team', row)
      expect(told[0]).equals(row === 1 ? 'Team' : 'Totals')
      for (const label of labels.slice(1))
        expect(told[labels.indexOf(label)], label).equals(
          label === 'R' ? '2' : label === 'ER' ? '1' : '—'
        )
    }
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
  it(
    'tells the page’s pinned head as a table of it eases',
    steadily(async () => {
      await prefer(false)
      const putBack = layOutAll()
      const told: number[] = []
      const draw = async (pitchers: PitchingRow[]): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <ContentEase.Provider
                value={change => {
                  told.push(change)
                  return undefined
                }}
              >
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
                />
              </ContentEase.Provider>
            </ThemeProvider>
          )
        })
      }
      try {
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        await draw(pitching)
        expect(told).deep.equals([])
        await draw([...pitching, pitcher(24, 'Lee A', 'away', 0)])
        expect(told).deep.equals([40])
        await pass(400)
        await draw(pitching)
        expect(told).deep.equals([40, -40])
      } finally {
        putBack()
      }
    })
  )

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
        await new Promise(resolve => setTimeout(resolve, 400))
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
})

describe('the box score of a game that is reopened and ended', function () {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- restored below
  const query = AccessibilityInfo.isReduceMotionEnabled
  let restore: () => void = () => undefined
  beforeEach(() => {
    restore = laidOut()
    AccessibilityInfo.isReduceMotionEnabled = async () => false
  })
  afterEach(() => {
    restore()
    AccessibilityInfo.isReduceMotionEnabled = query
  })
  const batter = (teamId: string, name: string): BattingRow =>
    asBattingRow({
      userId: userIdOfGumbo(teamId === 'away' ? 11 : 12),
      gumboId: teamId === 'away' ? 11 : 12,
      shortName: name,
      teamId,
      pa: 3,
      ab: 3,
      h: 2,
      singles: 2,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 0,
      k: 0,
      hbp: 0,
      rbi: 0,
      rates: {}
    })
  const counted = {
    away: { runs: [1, 0], r: 1, h: 4, e: 2, bb: 0, k: 2, hr: 3, hbp: 0 },
    home: { runs: [0, 2], r: 2, h: 5, e: 1, bb: 0, k: 1, hr: 0, hbp: 0 }
  }
  const unknown = { h: null, e: null, hr: null }
  const carried = {
    away: { ...counted.away, ...unknown },
    home: { ...counted.home, ...unknown }
  } as unknown as typeof counted
  const everyone = {
    batting: [batter('away', 'Alex L'), batter('home', 'Casey M')],
    pitching: [BLAIR, { ...BLAIR, teamId: 'home', shortName: 'Drew' }],
    stats: undefined
  }
  const nobody = { batting: [], pitching: [], stats: undefined }

  async function show(
    linescore: typeof counted | null,
    box: typeof everyone | typeof nobody,
    props: { first?: 'away' | 'home'; sideBySide?: boolean } = {}
  ): Promise<HTMLElement> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <Reveal>{null}</Reveal>
          </ThemeProvider>
        )
      })
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <BoxScore
            game={{
              ...gameFixture,
              awayTeamId: 'away',
              homeTeamId: 'home',
              linescore
            }}
            box={box}
            theme={tsBallpark}
            sideBySide={props.sideBySide ?? false}
            first={props.first}
          />
        </ThemeProvider>
      )
    })
    return host!
  }
  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  const going = (): string[] =>
    [
      ...host!.querySelectorAll<HTMLElement>(
        '[data-testid="frozen-figures"] [aria-hidden="true"]'
      )
    ].map(node => node.textContent ?? '')
  /** Until no figure is going any more, however slow the machine. */
  const rested = async (): Promise<void> => {
    const until = Date.now() + 5000
    do await wait(200)
    while (going().length > 0 && Date.now() < until)
  }

  for (const [what, props] of [
    ['in one column', {}],
    ['side by side', { sideBySide: true }],
    ['in a coach’s order', { first: 'home' }]
  ] as const)
    it(`leaves the page’s gap under the line score and above the key, ${what}`, async function () {
      const container = await show(counted, everyone, props)
      const tables = container.querySelector<HTMLElement>(
        '[data-testid="box-tables"]'
      )!
      let under = tables
      while (under.previousElementSibling == null) under = under.parentElement!
      const line = under.previousElementSibling as HTMLElement
      expect(line.querySelector('[data-testid="frozen-names"]')).not.equals(
        null
      )
      let key = container.querySelector<HTMLElement>(
        '[data-testid="box-stats-key"]'
      )!
      while (key.previousElementSibling == null) key = key.parentElement!
      expect(tables.contains(key)).equals(true)
      // A part that comes and goes takes in the page's gap and gives its own.
      const px = (value: string): number => {
        const size = Number.parseFloat(value)
        return Number.isNaN(size) ? 0 : size
      }
      const room = (node: HTMLElement, side: 'Top' | 'Bottom'): number =>
        px(getComputedStyle(node)[`margin${side}`]) +
        px(getComputedStyle(node.firstElementChild!)[`padding${side}`])
      const between = (node: HTMLElement): number => {
        const { rowGap, gap } = getComputedStyle(node.parentElement!)
        return Math.max(px(rowGap), px(gap))
      }
      const wanted = tsBallpark.rem(tsBallpark.spaceMdRem)
      expect(between(line) + room(line, 'Bottom')).equals(wanted)
      expect(between(key) + room(key, 'Top')).equals(wanted)
      expect(px(getComputedStyle(under).marginTop)).equals(0)
    })

  for (const first of [undefined, 'home'] as const)
    it(`fades the hits, errors and home runs of the line score to a dash in their cells and back${first == null ? '' : ', in a coach’s order'}`, async function () {
      const container = await show(counted, everyone, { first })
      expect(going()).deep.equals([])
      await show(carried, everyone, { first })
      expect(going().sort()).deep.equals(['0', '1', '2', '3', '4', '5'])
      await rested()
      expect(going()).deep.equals([])
      const line = container.querySelector<HTMLElement>(
        '[data-testid="frozen-figures"]'
      )!
      const rowsOf = (): string[] =>
        [...line.firstElementChild!.firstElementChild!.children].map(row =>
          [...row.children].map(cell => cell.textContent).join(' ')
        )
      expect(rowsOf().slice(1)).deep.equals(['1 0 1 – – –', '0 2 2 – – –'])
      await show(counted, everyone, { first })
      await rested()
      expect(rowsOf().slice(1)).deep.equals(['1 0 1 4 2 3', '0 2 2 5 1 0'])
    })

  it('fades a few lines’ figures in their cells, and the tables as one when many change, with nothing of the new ones fading', async function () {
    const lines = (hits: number, changed: number): typeof everyone => ({
      ...everyone,
      batting: Array.from({ length: MOST_EASED + 2 }, (_, index) => ({
        ...batter('home', `Batter ${index}`),
        userId: userIdOfGumbo(100 + index),
        h: index < changed ? hits : 2
      }))
    })
    const container = await show(counted, lines(2, 0))
    await show(counted, lines(3, MOST_EASED))
    // Each in its cell, and the totals' hits and average.
    expect(going()).length(MOST_EASED + 2)
    await wait(300)
    // At rest nothing of the fade is left: every cell is its text again.
    expect(
      container.querySelectorAll(
        '[data-testid="frozen-figures"] [style*="opacity"]'
      )
    ).length(0)
    await show(counted, lines(4, MOST_EASED + 2))
    expect(going()).deep.equals([])
    const old = (): HTMLElement[] =>
      [
        ...container.querySelectorAll<HTMLElement>('[aria-hidden="true"]')
      ].filter(
        node => node.querySelector('[data-testid="frozen-figures"]') != null
      )
    expect(old()).length(1)
    await wait(300)
    expect(old()).length(0)
    expect(frozen(container, 'Batter 0')).length(1)
  })

  it(
    'eases on a phone to the height of the tables that come as many of their lines change, moving the key under them along',
    steadily(async function () {
      restore()
      const putBack = layOutByContent()
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      const proto = window.HTMLElement.prototype
      // eslint-disable-next-line @typescript-eslint/unbound-method -- put back
      const { getBoundingClientRect } = proto
      restore = () => {
        proto.getBoundingClientRect = getBoundingClientRect
        Object.defineProperty(Platform, 'OS', os)
        putBack()
      }
      Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
      proto.getBoundingClientRect = function (this: HTMLElement) {
        return new window.DOMRect(0, 0, 390, heightByContent(this))
      }
      const lines = (count: number, hits: number): typeof everyone => ({
        ...everyone,
        batting: Array.from({ length: count }, (_, index) => ({
          ...batter('home', `Batter ${index}`),
          userId: userIdOfGumbo(100 + index),
          h: hits
        }))
      })
      const container = await show(counted, lines(MOST_EASED + 2, 2))
      await rested()
      const tables = container.querySelector('[data-testid="box-tables"]')!
      const before = heightByContent(tables)
      await show(counted, lines(MOST_EASED + 6, 3))
      expect(heightByContent(tables)).within(before, before + 20)
      const seen = await framesOf(() => heightByContent(tables))
      expect(seen.at(-1)).greaterThan(before + 40)
      expectWay(seen, before, seen.at(-1)!)
    })
  )

  it('keeps a table scrolled where it was as many of its lines change', async function () {
    const lines = (hits: number): typeof everyone => ({
      ...everyone,
      batting: Array.from({ length: MOST_EASED + 2 }, (_, index) => ({
        ...batter('home', `Batter ${index}`),
        userId: userIdOfGumbo(100 + index),
        h: hits
      }))
    })
    await show(counted, lines(2))
    /** The figures beside a name, in the tables standing now. */
    const figures = (name: string): HTMLElement => {
      const cell = frozen(host!, name).find(
        node =>
          node
            .closest('[data-testid="frozen-names"]')!
            .closest('[aria-hidden="true"]') == null
      )!
      return tableOf(cell).scroller
    }
    const layOut = async (node: HTMLElement): Promise<void> => {
      await act(async () => {
        ;(
          node.firstElementChild as HTMLElement & {
            __reactLayoutHandler?: (event: unknown) => void
          }
        ).__reactLayoutHandler?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 80 } }
        })
      })
    }
    const at = { 'Batter 0': 140, Drew: 60 }
    for (const [name, x] of Object.entries(at)) {
      const node = figures(name)
      await layOut(node)
      await act(async () => {
        node.scrollLeft = x
        node.dispatchEvent(new window.Event('scroll'))
      })
      await wait(150)
    }
    const before = figures('Batter 0')
    await show(counted, lines(3))
    expect(figures('Batter 0')).not.equals(before)
    for (const [name, x] of Object.entries(at)) {
      await layOut(figures(name))
      expect(figures(name).scrollLeft, name).equals(x)
    }
  })

  for (const sideBySide of [false, true])
    it(`takes the tables and the key out with their last lines, and brings them back, ${sideBySide ? 'side by side' : 'in one column'}`, async function () {
      const container = await show(counted, everyone, { sideBySide })
      const names = ['Alex L', 'Casey M', 'Blair', 'Drew']
      for (const name of names) expect(frozen(container, name), name).length(1)
      await show(counted, nobody, { sideBySide })
      // On their way out they still say what they said.
      for (const name of names) {
        const [cell] = frozen(container, name)
        expect(cell.closest('[aria-hidden="true"]'), name).not.equals(null)
      }
      await wait(350)
      for (const name of names) expect(frozen(container, name)).length(0)
      expect(container.textContent).not.includes('Batting')
      // The line score stands.
      expect(container.querySelectorAll('[data-testid="frozen-names"]')).length(
        1
      )
      await show(counted, everyone, { sideBySide })
      for (const name of names)
        expect(
          frozen(container, name)[0]
            .closest('[data-testid="frozen-names"]')!
            .closest('[aria-hidden="true"]'),
          name
        ).equals(null)
    })

  it('grows a line score in where there was none, and takes it out again', async function () {
    const container = await show(null, nobody)
    expect(container.querySelector('[data-testid="frozen-names"]')).equals(null)
    await show(carried, nobody)
    const table = container.querySelector('[data-testid="frozen-names"]')
    expect(table).not.equals(null)
    await wait(350)
    await show(null, nobody)
    expect(
      container
        .querySelector('[data-testid="frozen-names"]')!
        .closest('[aria-hidden="true"]')
    ).not.equals(null)
    await wait(350)
    expect(container.querySelector('[data-testid="frozen-names"]')).equals(null)
  })
})
