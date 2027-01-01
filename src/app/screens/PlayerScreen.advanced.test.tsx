import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ViewStyle } from 'react-native'

import {
  asBattingRow,
  asPitchingRow,
  asPlayerDetail,
  type BattingRow,
  type MessageReach,
  type PitchingRow,
  type PlayerDetail,
  type PlayerStats,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { StatSplit } from '../../common/playerStatSplits'
import { userIdOfGumbo } from '../../common/userId'
import {
  withAdvancedBatting,
  withAdvancedPitching
} from '../../test/advancedLines'
import { TestChatAge } from '../../test/chatAgeTesting'
import {
  copyOf,
  faintestDuring,
  leaves,
  standingText
} from '../../test/fadingCopy'
import { propsAbove } from '../../test/fiberProps'
import { layOutAll } from '../../test/gameFormDom'
import { modalFadeEnds } from '../../test/modalFade'
import { rememberMotion, restoreMotion } from '../../test/motionPreference'
import type { ChatAccess } from '../chat/AgeGate'
import { InPlaceFade } from '../components/InPlaceFade'
import { SIZE_MOTION } from '../components/presenceMotion'
import { ReducedCrossFade } from '../components/ReducedCrossFade'
import { Reveal } from '../components/Reveal'
import { PaneFrameProvider } from '../components/useBreakpoint'
import { ThemeProvider } from '../theme/ThemeContext'
import { PlayerScreen, type PlayerScreenProps } from './PlayerScreen'

/**
 * U16: the player page's advanced view, and how its cards, its header card
 * and its dialogs come and go on a page already open.
 */
const ME = userIdOfGumbo(7)

const batting = (ab: number, h: number): BattingRow =>
  withAdvancedBatting(
    asBattingRow({
      userId: ME,
      teamId: null,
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
      rbi: 1,
      rates: { avg: h / ab }
    }),
    { qab: 2, risp: { pa: ab, ab, h, singles: h } }
  )
const pitching = (outs: number, lbfp?: number): PitchingRow => ({
  ...withAdvancedPitching(
    asPitchingRow({
      userId: ME,
      teamId: null,
      ip: `${Math.floor(outs / 3)}.${outs % 3}`,
      outs,
      bf: outs + 2,
      h: 1,
      hr: 0,
      hbp: 0,
      r: 1,
      bb: 1,
      k: 2,
      rates: { baa: 0.25 }
    }),
    { leadoffOut: 2, risp: { bf: 3, ab: 3 } }
  ),
  lbfp
})
const split = (fields: Partial<StatSplit> = {}): StatSplit => ({
  teamId: 't1',
  teamName: 'Hawks',
  divisionName: 'Spring 2026',
  gameId: null,
  startAt: '2026-05-23T18:00:00.000Z',
  opponentName: null,
  home: null,
  ...fields
})
const OPTIONS: PlayerStats['options'] = {
  divisions: [{ divisionId: 's1', name: 'Spring 2026', year: 2026 }],
  teams: [{ teamId: 't1', name: 'Hawks' }],
  years: [2026]
}
const CAREER: PlayerStats = {
  userId: ME,
  filter: { divisionId: null, teamId: null, year: null },
  games: 3,
  options: OPTIONS,
  batting: batting(9, 4),
  pitching: pitching(13),
  splits: {
    by: 'team',
    batting: [{ split: split(), line: batting(9, 4) }],
    pitching: [{ split: split(), line: pitching(13) }]
  }
}
const game = (id: string): StatSplit =>
  split({ gameId: id, opponentName: 'Owls', home: true })
const SPRING: PlayerStats = {
  ...CAREER,
  filter: { divisionId: 's1', teamId: null, year: null },
  games: 1,
  batting: batting(4, 1),
  pitching: pitching(6),
  splits: {
    by: 'game',
    batting: [{ split: game('g1'), line: batting(4, 1) }],
    pitching: [{ split: game('g1'), line: pitching(6, 21) }]
  }
}
const without = (
  stats: PlayerStats,
  ...kinds: Array<'batting' | 'pitching'>
): PlayerStats => ({
  ...stats,
  ...Object.fromEntries(kinds.map(kind => [kind, null])),
  splits: {
    by: stats.splits!.by,
    batting: kinds.includes('batting') ? [] : stats.splits!.batting,
    pitching: kinds.includes('pitching') ? [] : stats.splits!.pitching
  }
})
const DETAIL = {
  userId: ME,
  name: 'Jordan P',
  bats: 'right',
  throws: 'right',
  teams: [],
  guardianInviteAs: null
}

interface RevealProps {
  shown?: boolean
  gapBefore?: number
  gapAfter?: number
}
interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((_resolve, _reject) => {
    resolve = _resolve
    reject = _reject
  })
  return { promise, resolve, reject }
}
const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('the player page’s advanced stats', function () {
  // The test page's own answer is to reduce motion.
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(async () => {
    await restoreMotion()
  })

  let root: Root | undefined
  let host: HTMLElement
  /** What each read answers: a career, or the one division there is. */
  let career: () => Promise<PlayerStats>
  let spring: () => Promise<PlayerStats>
  let detail: () => Promise<PlayerDetail>
  let reach: () => Promise<MessageReach | null>
  let asked: string[]
  /** Told of each commit of the page, with what it drew on the page. */
  let committed: (() => void) | undefined

  beforeEach(() => {
    asked = []
    committed = undefined
    career = async () => CAREER
    spring = async () => SPRING
    detail = async () => asPlayerDetail(DETAIL)
    reach = async () => null
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })

  async function open(
    props: Partial<PlayerScreenProps> = {},
    width?: number,
    access: ChatAccess = 'allowed'
  ): Promise<void> {
    const client = {
      guardians: async () => [],
      player: async () => await detail(),
      playerHighlights: async () => ({
        highlights: [],
        nextBefore: null,
        withoutVideo: 0
      }),
      playerStats: async (
        _userId: string,
        filter: { divisionId?: string | null; advanced?: boolean }
      ) => {
        asked.push(`stats ${String(filter.advanced)}`)
        return await (filter.divisionId == null ? career() : spring())
      },
      dmReach: async () => {
        asked.push('reach')
        return await reach()
      },
      dmProxies: async () => {
        asked.push('proxies')
        return {
          player: { userId: ME, shortName: 'Jordan P' },
          kind: 'guardians',
          why: 'noAccount',
          people: []
        }
      }
    } as unknown as TeamStationClient
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <TestChatAge access={access}>
            <PaneFrameProvider
              frame={width == null ? null : { x: 0, y: 0, width, height: 800 }}
            >
              <Profiler
                id="page"
                onRender={() => {
                  committed?.()
                }}
              >
                <PlayerScreen
                  client={client}
                  userId={ME}
                  initialTab="stats"
                  initialFilter={{}}
                  {...props}
                />
              </Profiler>
            </PaneFrameProvider>
          </TestChatAge>
        </ThemeProvider>
      )
      await delay(20)
    })
  }
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await delay(ms)
    })
  }
  /** Until `met`, or two seconds: a page this size draws in its own time. */
  const until = async (met: () => boolean): Promise<void> => {
    for (let tries = 0; tries < 100 && !met(); tries++) await wait(20)
  }
  /** What fades has gone, and what takes its place is in. */
  const faded = async (): Promise<void> => {
    await wait(400)
  }
  /** The one of a fading pair that stays, or the one there is. */
  const now = (found: HTMLElement[]): HTMLElement | undefined =>
    found.find(node => !leaves(node)) ?? found[0]
  /** Taken away, or fading out over what took its place. */
  const gone = (node: Element): boolean => !node.isConnected || leaves(node)
  const byId = (id: string): HTMLElement | null =>
    now([...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]) ??
    null
  const pill = (kind: 'batting' | 'pitching'): HTMLElement | null =>
    byId(`${kind}-stats-view`)
  const tap = async (kind: 'batting' | 'pitching'): Promise<void> => {
    await act(async () => {
      pill(kind)!.focus()
      pill(kind)!.click()
    })
  }
  const press = async (label: string, ms = 20): Promise<void> => {
    const found = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="button"], [role="tab"], [role="radio"]'
      )
    ].find(
      node =>
        (node.getAttribute('aria-label') ?? '').startsWith(label) ||
        (node.textContent ?? '').startsWith(label)
    )
    expect(found, label).not.equals(undefined)
    await act(async () => {
      found!.click()
      if (ms > 0) await delay(ms)
    })
  }
  const choose = async (name: string, ms?: number): Promise<void> => {
    await press('Filter stats')
    await press(name)
    await press('Show these', ms)
  }
  /** The page is laid out, so what goes is seen going. */
  const standing = async (): Promise<void> => {
    await wait(400)
    await layOutAll()
  }
  const text = (): string => standingText()
  const leaf = (words: string): HTMLElement =>
    now(
      [...document.querySelectorAll<HTMLElement>('*')].filter(
        node => node.children.length === 0 && node.textContent === words
      )
    )!
  const within = (id: string, part: string): HTMLElement =>
    now([
      ...byId(id)!.querySelectorAll<HTMLElement>(`[data-testid="${part}"]`)
    ])!
  const names = (id: string): HTMLElement[] =>
    [...within(id, 'frozen-names').children] as HTMLElement[]
  const table = (kind: 'batting' | 'pitching'): string => {
    const at = byId(`${kind}-stats-table`)
    return at == null ? '' : standingText(at)
  }
  /** The nearest `Reveal` above a node that comes and goes. */
  const revealOf = (node: Element): RevealProps =>
    propsAbove<RevealProps>(node, Reveal).find(props => props.shown != null)!
  const NO_BATTING = 'This player has never batted in a game we hold.'

  describe('the pill', function () {
    it('opens on the simple view, and switches both cards from either, through a filter change', async function () {
      await open()
      expect(asked).includes('stats true')
      expect(pill('batting')!.textContent).equals('Advanced')
      expect(pill('pitching')!.textContent).equals('Advanced')
      expect(table('batting')).includes('AVG').and.not.includes('QAB')
      await tap('pitching')
      expect(table('batting')).includes('QAB')
      expect(table('pitching')).includes('LOO')
      expect(byId('batting-stats-key-reveal')!.textContent).includes('QAB - ')
      await choose('Spring 2026')
      expect(table('batting')).includes('QAB').and.includes('Owls')
      expect(pill('batting')!.textContent).includes('Simple')
      // LBFP is a simple column, of single games.
      expect(table('pitching')).not.includes('LBFP')
      await tap('batting')
      expect(table('batting')).includes('AVG').and.not.includes('QAB')
      expect(table('pitching')).includes('LBFP').and.not.includes('LOO')
    })

    it('stands in the card’s title row, outside what scrolls sideways', async function () {
      await open()
      for (const kind of ['batting', 'pitching'] as const) {
        const at = pill(kind)!
        expect(at.closest('[data-testid="frozen-figures"]')).equals(null)
        expect(at.closest(`[data-testid="${kind}-stats-table"]`)).equals(null)
        expect(getComputedStyle(at).minHeight).equals('48px')
      }
    })

    it('is on no card without counted games, and not on the “no batting” one', async function () {
      career = async () => without(CAREER, 'batting')
      await open()
      expect(leaf(NO_BATTING)).not.equals(undefined)
      expect(pill('batting')).equals(null)
      expect(pill('pitching')).not.equals(null)
      await act(async () => {
        root!.unmount()
      })
      host.remove()
      career = async () => ({
        ...CAREER,
        batting: { ...CAREER.batting!, advanced: undefined }
      })
      await open()
      expect(pill('batting')).equals(null)
      expect(pill('pitching')).not.equals(null)
    })

    it('keeps the same focused button as its label changes, one face fading in', async function () {
      await open()
      const button = pill('batting')!
      const face = (): HTMLElement =>
        now([
          ...button.querySelectorAll<HTMLElement>(
            '[data-testid="settings-pill-header-action"]'
          )
        ])!
      const faintest = await faintestDuring(async () => {
        await tap('batting')
      }, face)
      expect(faintest).lessThan(1)
      expect(pill('batting')).equals(button)
      expect(document.activeElement).equals(button)
      expect(button.getAttribute('aria-label')).equals(
        'Show simple batting stats'
      )
      expect(face().textContent).equals('Simple')
      expect(
        propsAbove<{ anchor?: string }>(face(), InPlaceFade)[0].anchor
      ).equals('end')
    })
  })

  describe('the scoring-position table', function () {
    for (const [rows, stats, first] of [
      ['a team', CAREER, 'Hawks'],
      ['a game', SPRING, 'Owls']
    ] as const)
      it(`has the same names and rows as the table above it, over a Total, for rows of ${rows}`, async function () {
        career = async () => stats
        await open()
        await faded()
        expect(byId('batting-risp-table')).equals(null)
        await tap('batting')
        await faded()
        for (const kind of ['batting', 'pitching'] as const) {
          const [above, below] = [
            names(`${kind}-stats-table`),
            names(`${kind}-risp-table`)
          ]
          expect(below[0].textContent).equals('Scoring position')
          expect(below[1].textContent).includes(first)
          expect(below.at(-1)!.textContent).equals('Total')
          expect(getComputedStyle(below[1]).height).equals(
            getComputedStyle(above[1]).height
          )
          expect(getComputedStyle(below[0].parentElement!).width).equals(
            getComputedStyle(above[0].parentElement!).width
          )
        }
        // The total is the line's own, under runners in scoring position.
        const figures = within('batting-risp-table', 'frozen-figures')
          .firstElementChild!.firstElementChild!
        const { ab, h } = stats.batting!
        expect(figures.lastElementChild!.textContent).matches(
          new RegExp(`^${ab}${ab}${h}`)
        )
      })

    it('stays through a filter change, its rows drawn anew', async function () {
      await open()
      await tap('batting')
      const holder = byId('batting-risp-table')!
      const rows = names('batting-risp-table')[0].parentElement!
      const faintest = await faintestDuring(
        async () => {
          await choose('Spring 2026')
        },
        () => names('batting-risp-table')[0]
      )
      expect(faintest).lessThan(1)
      expect(byId('batting-risp-table')).equals(holder)
      expect(gone(rows)).equals(true)
      const head = names('batting-risp-table')[0]
      expect(head.parentElement!.textContent).includes('Owls')
    })
  })

  const ofGames = (stats: PlayerStats, count: number): PlayerStats => ({
    ...stats,
    splits: {
      by: 'game',
      batting: Array.from({ length: count }, (_, index) => ({
        split: game(`${stats.games}-${index}`),
        line: batting(4, 1)
      })),
      pitching: []
    }
  })
  /** The games a table has drawn: its labels, but for its head and Total. */
  const gamesIn = (id: string): number =>
    byId(id) == null
      ? 0
      : [
          ...names(id)[0].parentElement!.querySelectorAll('[dir="auto"]')
        ].filter(node => node.textContent!.includes('Owls')).length

  it(`answers a tap on the pill before it draws the tables, and a long one’s later games after its first`, async function () {
    career = async () => ofGames(CAREER, 40)
    await open()
    await faded()
    expect(gamesIn('batting-stats-table')).equals(40)
    const seen: string[] = []
    const at: number[] = []
    const rooms: string[] = []
    committed = () => {
      const state = [
        pill('batting')!.textContent!.includes('Simple') ? 'tapped' : 'not',
        table('batting').includes('QAB') ? 'advanced' : 'simple',
        gamesIn('batting-stats-table'),
        gamesIn('batting-risp-table')
      ].join(' ')
      if (seen.at(-1) !== state) {
        seen.push(state)
        at.push(performance.now())
      }
      if (state !== 'tapped advanced 25 0') return
      const height = getComputedStyle(names('batting-stats-table')[1]).height
      for (const id of ['batting-stats-table', 'batting-risp-table']) {
        const [room, total] = names(id).slice(-2)
        expect(total.textContent).equals('Total')
        rooms.push(
          String(
            Number.parseFloat(room.style.height) / Number.parseFloat(height)
          )
        )
      }
    }
    await tap('batting')
    await until(() => seen.at(-1) === 'tapped advanced 40 40')
    expect(seen).deep.equals([
      'tapped simple 40 0',
      'tapped advanced 25 0',
      'tapped advanced 40 40'
    ])
    // Not while the heights beside them ease, whose frames they would take.
    expect(at[2] - at[1]).least(SIZE_MOTION.duration)
    // Room for those held back, whose rows are as tall as the others.
    expect(rooms.slice(0, 2)).deep.equals(['15', '40'])
    for (const id of ['batting-stats-table', 'batting-risp-table']) {
      // Once they are in, nothing is left over them, and none is animated.
      await until(() => byId('later-cover') == null)
      const games = names(id).slice(1, -1)
      expect(games).length(40)
      expect(new Set(games.map(row => row.style.height)).size).equals(1)
      expect(new Set(games.map(row => row.style.opacity))).deep.equals(
        new Set([''])
      )
    }
  })

  it(`ends whole in the view chosen last, however quickly the pill is tapped`, async function () {
    career = async () => ofGames(CAREER, 40)
    await open()
    await faded()
    const state = (): string =>
      [
        table('batting').includes('QAB') ? 'advanced' : 'simple',
        gamesIn('batting-stats-table')
      ].join(' ')
    for (const [taps, view, risp] of [
      [3, 'advanced', 40],
      [2, 'advanced', 40],
      [3, 'simple', 0]
    ] as const) {
      for (let tap_ = 0; tap_ < taps; tap_++) {
        await tap('batting')
        await wait(tap_ * 60)
      }
      await until(() => state() === `${view} 40`)
      await faded()
      expect(gamesIn('batting-stats-table')).equals(40)
      expect(table('batting').includes('QAB')).equals(view === 'advanced')
      expect(gamesIn('batting-risp-table')).equals(risp)
      expect(byId('later-rows')).equals(null)
      await until(() => byId('later-cover') == null)
    }
  })

  it('keeps each game a filter keeps, whichever side of the 25th it takes it to', async function () {
    // The spring's thirty, under thirty newer ones in the career.
    const all = ofGames(CAREER, 60)
    career = async () => all
    spring = async () => ({
      ...ofGames(SPRING, 30),
      splits: {
        ...all.splits!,
        batting: all.splits!.batting.slice(30)
      }
    })
    await open()
    await tap('batting')
    const ids = ['batting-stats-table', 'batting-risp-table']
    await until(() => ids.every(id => gamesIn(id) === 60))
    await until(() => byId('later-cover') == null)
    const games = (): HTMLElement[][] => ids.map(id => names(id).slice(1, -1))
    const old = games()
    await choose('Spring 2026')
    expect(games()).deep.equals(old.map(rows => rows.slice(30)))
    await choose('Career')
    expect(games().map(rows => rows.slice(30))).deep.equals(
      old.map(rows => rows.slice(30))
    )
    expect(ids.map(gamesIn)).deep.equals([60, 60])
  })

  it('lists a pitcher’s game there with pitches alone, over the same Total', async function () {
    // Its only at-bat there never finished.
    const line = withAdvancedPitching(pitching(6), {
      risp: { pitches: 2, strikes: 1 }
    })
    career = async () => ({
      ...SPRING,
      pitching: line,
      splits: {
        ...SPRING.splits!,
        pitching: [{ split: game('g1'), line }]
      }
    })
    await open()
    await tap('pitching')
    await until(() => byId('pitching-risp-table') != null)
    expect(
      names('pitching-risp-table').map(row => row.textContent)[1]
    ).includes('Owls')
    const rows = [
      ...within('pitching-risp-table', 'frozen-figures').firstElementChild!
        .firstElementChild!.children
    ].map(row => [...row.children].map(cell => cell.textContent))
    expect(rows).length(3)
    expect(rows[0].slice(0, 2)).deep.equals(['#P', 'BF'])
    expect(rows[1].slice(0, 2)).deep.equals(['2', '0'])
    expect(rows[2]).deep.equals(rows[1])
  })

  it('changes a table of more than 25 games in place under a filter, and fades it anew with its view', async function () {
    const ids = ['batting-stats-table', 'batting-risp-table']
    const drawn = (): Element[] => ids.map(id => names(id)[0].parentElement!)
    career = async () => ofGames(CAREER, 30)
    spring = async () => ofGames(SPRING, 26)
    await open()
    await tap('batting')
    const old = drawn()
    await until(() => gamesIn(ids[1]) === 30)
    expect(ids.map(gamesIn)).deep.equals([30, 30])
    await choose('Spring 2026')
    expect(drawn()).deep.equals(old)
    expect(ids.map(gamesIn)).deep.equals([26, 26])
    const faintest = await faintestDuring(
      async () => {
        await tap('batting')
      },
      () => names('batting-stats-table')[0]
    )
    expect(faintest).lessThan(1)
    expect(old.map(gone)).deep.equals([true, true])
  })

  describe('the cards through reads and filters', function () {
    it('takes each old table out of the flow before it goes, so a page scrolled down stays where it is', async function () {
      // One taken away while it still gives the page its height leaves the
      // page short for a moment, and the browser scrolls it back.
      await open()
      const holders = (['batting', 'pitching'] as const).map(kind =>
        byId(`${kind}-stats-table`)!
      )
      const old = holders.map(holder => holder.textContent)
      const went = holders.map(holder => {
        // The view its rows are drawn in, taken away for a new one.
        const drawn = copyOf(
          holder.querySelector('[data-testid="frozen-names"]')!
        ).view
        const removed: string[] = []
        new MutationObserver(records => {
          for (const { removedNodes } of records)
            for (const node of removedNodes)
              if (node === drawn) removed.push(drawn.style.position)
        }).observe(holder, { subtree: true, childList: true })
        return removed
      })
      await choose('Spring 2026')
      await faded()
      expect(holders.map(holder => holder.textContent)).not.deep.equals(old)
      expect(went).deep.equals([['absolute'], ['absolute']])
    })

    for (const width of [375, 1280])
      it(`stands its cards 16 px apart at ${width}`, async function () {
        const gap = 16
        await open({}, width)
        await until(() => byId('batting-stats-table') != null)
        const cards = byId('player-stats-cards')!
        const [block] = propsAbove<{ style?: ViewStyle }>(
          cards,
          ReducedCrossFade
        )
        expect(block.style?.gap).equals(gap)
        expect(revealOf(byId('batting-stats-table')!).gapAfter).equals(gap)
        expect(revealOf(byId('pitching-stats-table')!).gapBefore).equals(gap)
      })

    it('takes a card with nothing under the filter out as it was, and brings it back', async function () {
      spring = async () => without(SPRING, 'pitching')
      await open()
      const cards = byId('player-stats-cards')
      await standing()
      await choose('Spring 2026')
      expect(table('pitching')).includes('Hawks')
      expect(revealOf(byId('pitching-stats-table')!).shown).equals(false)
      await choose('Career')
      expect(revealOf(byId('pitching-stats-table')!).shown).equals(true)

      spring = async () => without(SPRING, 'batting')
      await standing()
      await choose('Spring 2026')
      expect(revealOf(byId('batting-stats-table')!).shown).equals(false)
      expect(revealOf(leaf(NO_BATTING)).shown).equals(true)
      await standing()
      await choose('Career')
      expect(revealOf(byId('batting-stats-table')!).shown).equals(true)
      expect(revealOf(leaf(NO_BATTING)).shown).equals(false)
      expect(byId('player-stats-cards')).equals(cards)
    })

    it('shows the loading card at once, and takes it out as the first answer’s cards come in', async function () {
      const first = deferred<PlayerStats>()
      career = async () => await first.promise
      await open()
      const loading = leaf('Loading…')
      expect(revealOf(loading).shown).equals(true)
      await layOutAll()
      await act(async () => {
        first.resolve(CAREER)
        await delay(5)
      })
      expect(leaf('Loading…')).equals(loading)
      expect(revealOf(loading).shown).equals(false)
      expect(revealOf(byId('batting-stats-table')!).shown).equals(true)
    })

    it('keeps each card as it was, going, when a read fails', async function () {
      spring = async () => {
        throw new Error('offline')
      }
      await open()
      await standing()
      await choose('Spring 2026')
      for (const kind of ['batting', 'pitching'] as const) {
        expect(table(kind)).includes('Hawks')
        expect(revealOf(byId(`${kind}-stats-table`)!).shown).equals(false)
      }
    })

    it('draws the scope’s words anew as a filter changes them', async function () {
      await open()
      const scope = leaf('3 games · Career')
      expect(scope).not.equals(undefined)
      const faintest = await faintestDuring(
        async () => {
          await choose('Spring 2026')
        },
        () => leaf('1 game · Spring 2026')
      )
      expect(faintest).lessThan(1)
      expect(gone(scope)).equals(true)
    })
  })

  describe('a player who may not be read', function () {
    it('fades the page out as “Profile not available” fades in for a refused player', async function () {
      const read = deferred<PlayerDetail>()
      detail = async () => await read.promise
      await open()
      const cards = byId('player-stats-cards')!
      await act(async () => {
        read.reject(new HttpError('notFound', 'Not found'))
        await delay(0)
      })
      const words = byId('Player unavailable')!
      expect(revealOf(words)).includes({ shown: true, still: true })
      if (cards.isConnected)
        expect(
          propsAbove<{ still?: boolean; shown?: boolean }>(cards, Reveal).find(
            props => props.still === true
          )!.shown
        ).equals(false)
      await wait(300)
      expect(byId('player-stats-cards')).equals(null)
    })
  })

  describe('the header card', function () {
    const viewer = { userId: userIdOfGumbo(99), isAdmin: false }
    const everything: Partial<PlayerScreenProps> = {
      viewer,
      roles: { teams: {}, guardianOf: [] },
      onOpenChat: () => undefined
    }
    const HANDS = /Bats|B: |R \/ R|Right/i
    const card = (): string =>
      leaf('Jordan P')?.closest('[data-testid]')?.textContent ?? text()

    it('brings each line in as its read answers, with one read of the reach', async function () {
      const [read, lookup] = [
        deferred<PlayerDetail>(),
        deferred<MessageReach | null>()
      ]
      detail = async () => await read.promise
      reach = async () => await lookup.promise
      await open({ ...everything, title: 'Jordan P', initialTab: 'videos' })
      expect(text()).not.includes('Request to be a guardian')
      await act(async () => {
        read.resolve(asPlayerDetail(DETAIL))
        await delay(10)
      })
      const request = leaf('Request to be a guardian')
      expect(revealOf(request).shown).equals(true)
      expect(card()).matches(HANDS)
      expect(byId('person-message')).equals(null)
      await act(async () => {
        lookup.resolve('direct')
        await delay(10)
      })
      expect(revealOf(byId('person-message')!).shown).equals(true)
      expect(asked.filter(name => name === 'reach')).length(1)
    })

    it('stays as it was for a player with none of them', async function () {
      detail = async () =>
        asPlayerDetail({ ...DETAIL, bats: null, throws: null })
      await open({ onOpenChat: () => undefined })
      expect(text()).not.includes('Request to be a guardian')
      expect(byId('person-message')).equals(null)
    })
  })

  describe('the page’s dialogs', function () {
    const dialog = (): HTMLElement | undefined => leaf('Show these')
    for (const tab of ['stats', 'videos'] as const)
      it(`fades the filter out with what it had, on Apply and on Cancel, from the ${tab} tab`, async function () {
        spring = async () => ({
          ...SPRING,
          options: { ...OPTIONS, teams: [{ teamId: 't9', name: 'Kites' }] }
        })
        await open({ initialTab: tab, initialVideoFilter: {} })
        const filter = tab === 'stats' ? 'Filter stats' : 'Filter videos'
        await press(filter)
        await press('Spring 2026')
        await press('Show these')
        // The new filter's own options are in, and it still has the old.
        expect(dialog()).not.equals(undefined)
        expect(text()).includes('Hawks')
        await modalFadeEnds()
        expect(dialog()).equals(undefined)

        // A choice cancelled is not there at the next opening, at once or later.
        await press(filter)
        await press('Career')
        await press('Cancel')
        expect(dialog()).not.equals(undefined)
        await press(filter)
        await press('Show these')
        await modalFadeEnds()
        expect(dialog()).equals(undefined)
        expect(text()).includes('Spring 2026')
      })

    it('fades the guardian request’s sheet out, and keeps its error in the card’s `Reveal`', async function () {
      await open({
        viewer: { userId: userIdOfGumbo(99), isAdmin: false },
        roles: { teams: {}, guardianOf: [] }
      })
      await press('Request to be a guardian')
      expect(text()).includes('Send request')
      // The fake client has no such route, which is a refusal here.
      await press('Send request')
      const alert = document.querySelector('[role="alert"]')!
      expect(alert).not.equals(null)
      expect(
        propsAbove<{ resizes?: boolean }>(alert, Reveal)[0].resizes
      ).equals(true)
    })

    it('asks whom to message only at each opening of the picker', async function () {
      reach = async () => 'proxies'
      await open({ onOpenChat: () => undefined })
      expect(asked).not.includes('proxies')
      for (const times of [1, 2]) {
        await act(async () => {
          byId('person-message')!.click()
          await delay(10)
        })
        expect(asked.filter(name => name === 'proxies')).length(times)
        await act(async () => {
          byId('dm-proxy-cancel')!.click()
          await delay(5)
        })
        expect(byId('dm-proxy-picker')).not.equals(null)
        await modalFadeEnds()
        expect(byId('dm-proxy-picker')).equals(null)
      }
    })
  })
})
