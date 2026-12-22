import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Dimensions } from 'react-native'

import {
  asBattingRow,
  asPitchingRow,
  asStandingsRow,
  type BattingRow,
  type GamesPageQuery,
  type PitchingRow,
  type StandingsRow,
  type TeamStationClient,
  type TeamSummary
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import {
  withAdvancedBatting,
  withAdvancedPitching
} from '../../test/advancedLines'
import {
  layoutAbove,
  motionAbove,
  propsAbove,
  propsOf
} from '../../test/fiberProps'
import { layOutAll } from '../../test/gameFormDom'
import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { ComesIn } from '../components/ComesIn'
import { ContentEase } from '../components/contentEase'
import { CrossFade } from '../components/CrossFade'
import { FADE_IN } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { ThemeProvider } from '../theme/ThemeContext'
import { TeamScreen, type TeamScreenProps } from './TeamScreen'
import { TeamStatsTab } from './TeamStatsTab'

/**
 * U15: the team page's advanced view, and how its figures, its card and its
 * notices come and go on a page already open.
 */
const hawks: TeamSummary = {
  id: 'tem_hawks',
  name: 'Hawks',
  shortName: null,
  logoPath: null,
  logoUrl: null,
  record: null,
  kind: 'full',
  canViewPrivate: false,
  divisionCategory: 'unscheduled'
}
const LINE = {
  teamId: hawks.id,
  pa: 4,
  ab: 3,
  h: 2,
  singles: 2,
  doubles: 0,
  triples: 0,
  hr: 0,
  bb: 1,
  k: 0,
  hbp: 0,
  rbi: 1,
  rates: { avg: 0.667 }
}
const batter = (gumbo: number, shortName: string): BattingRow =>
  asBattingRow({ ...LINE, userId: userIdOfGumbo(gumbo), shortName })
const pitcher = (gumbo: number, shortName: string): PitchingRow =>
  asPitchingRow({
    ...LINE,
    userId: userIdOfGumbo(gumbo),
    shortName,
    ip: '2.0',
    outs: 6,
    bf: 8,
    r: 1,
    rates: {}
  })
const MOOKIE = withAdvancedBatting(batter(31, 'Mookie B'), {
  qab: 3,
  pitchedPa: 4,
  pitchedQab: 3,
  risp: { pa: 2, ab: 2, h: 1, singles: 1 }
})
const FREDDIE = withAdvancedBatting(batter(32, 'Freddie F'), { qab: 1 })
const TYLER = withAdvancedPitching(pitcher(41, 'Tyler G'), {
  leadoffOut: 2,
  risp: { bf: 3, ab: 3 }
})
const standing = (patch: Partial<StandingsRow> = {}): StandingsRow =>
  asStandingsRow({
    teamId: hawks.id,
    teamName: 'Hawks',
    w: 3,
    l: 1,
    t: 0,
    runsFor: 20,
    runsAgainst: 11,
    played: 4,
    winningPct: 0.75,
    runDifferential: 9,
    ...patch
  })

interface Answer {
  batting: BattingRow[]
  pitching: PitchingRow[]
  standings: StandingsRow[]
  error?: Error
}
const FULL: Answer = {
  batting: [MOOKIE, FREDDIE],
  pitching: [TYLER],
  standings: [standing()]
}
const NONE: Answer = { batting: [], pitching: [], standings: [] }

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('the team page’s advanced stats', function () {
  let root: Root | undefined
  let host: HTMLElement
  let answer: Answer
  /** What the page asks for, and what holds its first list back. */
  let asked: string[]
  let gate: Promise<void> | undefined
  let revision = 0
  let given: Partial<TeamScreenProps> = {}
  let client: TeamStationClient
  /** Told of each commit of the page, once it is on the page. */
  let committed: (() => void) | undefined
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back.
  const measure = Dimensions.get

  beforeEach(() => {
    answer = FULL
    asked = []
    gate = undefined
    committed = undefined
    revision = 0
    client = {
      teamGamesPage: async (_id: string, _query?: GamesPageQuery) => {
        asked.push('teamGamesPage')
        await gate
        if (answer.error != null) throw answer.error
        return {
          items: [],
          nextCursor: null,
          prevCursor: null,
          anchorId: null,
          counts: {
            total: 0,
            upcoming: 0,
            withVideo: 0,
            videos: 0,
            newestDivisionId: 'sea_1'
          }
        }
      },
      roster: async () => [],
      teamStatsTable: async (_id: string, _of: string, options: unknown) => {
        asked.push(`batting ${JSON.stringify(options)}`)
        return { lines: answer.batting, statFlags: BASEBALL_STAT_FLAGS }
      },
      teamPitchingStatsTable: async (
        _id: string,
        _of: string,
        options: unknown
      ) => {
        asked.push(`pitching ${JSON.stringify(options)}`)
        return { lines: answer.pitching, statFlags: BASEBALL_STAT_FLAGS }
      },
      standings: async () => answer.standings,
      follows: async () => {
        asked.push('follows')
        return []
      },
      invites: async () => {
        asked.push('invites')
        return []
      }
    } as unknown as TeamStationClient
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    Dimensions.get = measure
    await restoreMotion()
  })

  const draw = async (ms = 20): Promise<void> => {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Profiler id="page" onRender={() => committed?.()}>
            <TeamScreen
              client={client}
              team={{ ...hawks, access: 'member', onTeam: true }}
              initialTab="stats"
              refreshRevision={revision}
              onOpenGame={() => undefined}
              {...given}
            />
          </Profiler>
        </ThemeProvider>
      )
      await delay(ms)
    })
  }
  async function open(
    first: Answer,
    props: Partial<TeamScreenProps> = {}
  ): Promise<void> {
    answer = first
    given = props
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await draw()
    await wait(10)
  }
  /** The page reads its team again, and is answered so. */
  async function reread(next: Answer, ms = 20): Promise<void> {
    answer = next
    revision++
    await draw(ms)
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
  /** What Reduce Motion fades out has gone, then what takes its place is in. */
  const faded = async (): Promise<void> => {
    await wait(300)
    await wait(350)
  }
  const byId = (id: string): HTMLElement | null =>
    host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const pill = (kind: 'batting' | 'pitching'): HTMLElement =>
    byId(`${kind}-stats-view`)!
  const tap = async (kind: 'batting' | 'pitching'): Promise<void> => {
    await act(async () => {
      pill(kind).focus()
      pill(kind).click()
    })
  }
  const labelled = (label: string): HTMLElement | undefined =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      node => node.textContent === label
    )
  const chooseTab = async (label: string): Promise<void> => {
    await act(async () => {
      labelled(label)!.click()
      await delay(10)
    })
  }
  const text = (): string => host.textContent ?? ''
  /** A table's own words: its headings and figures. */
  const table = (id: string): string => byId(id)?.textContent ?? ''
  const figures = (id: string): HTMLElement | null =>
    byId(id)?.querySelector<HTMLElement>('[data-testid="frozen-figures"]') ??
    null
  const names = (id: string): HTMLElement =>
    byId(id)!.querySelector<HTMLElement>('[data-testid="frozen-names"]')!
  const opacity = (node: Element | null): number => {
    let least = 1
    for (let at = node; at != null && at !== host; at = at.parentElement) {
      const own = (at as HTMLElement).style.opacity
      if (own !== '') least = Math.min(least, Number(own))
    }
    return least
  }
  const shade = (node: Element | null): string =>
    opacity(node) < 1 ? 'dim' : 'whole'
  const leaf = (words: string): HTMLElement =>
    [...host.querySelectorAll<HTMLElement>('*')].find(
      node => node.children.length === 0 && node.textContent === words
    )!
  const revealOf = (
    node: Element
  ): { shown?: boolean; still?: boolean; gapBefore?: number } =>
    propsAbove<{ shown?: boolean }>(node, Reveal).find(
      props => props.shown != null
    )!
  const NO_PLAYS = 'No plays have been ingested for this team yet.'

  describe('the pill', function () {
    it('asks for the advanced figures, opens on the simple ones, and switches both tables from either section', async function () {
      await preferMotion(false)
      await open(FULL)
      expect(asked)
        .includes('batting {"advanced":true}')
        .and.includes('pitching {"advanced":true}')
      expect(pill('batting').textContent).equals('Advanced')
      expect(pill('pitching').textContent).equals('Advanced')
      // The pill stands where the count of players did.
      expect(byId('settings-pill-count')).equals(null)
      expect(text()).not.match(/\d+ players?/)
      expect(table('batting-stats-table')).includes('AVG').not.includes('QAB')
      expect(byId('batting-risp-table')).equals(null)

      await tap('batting')
      expect(pill('batting').textContent).includes('Simple')
      expect(pill('pitching').textContent).includes('Simple')
      expect(pill('batting').getAttribute('aria-label')).equals(
        'Show simple batting stats'
      )
      expect(table('batting-stats-table')).includes('QAB').and.includes('75.0%')
      expect(table('pitching-stats-table')).includes('LOO')
      expect(names('batting-stats-table').textContent).match(/^Player/)
      // The second table has only who came up with a runner on second or third.
      expect(names('batting-risp-table').textContent).equals(
        'Scoring positionMookie B'
      )
      expect(names('pitching-risp-table').textContent).equals(
        'Scoring positionTyler G'
      )
      // Its longer head keeps clear of the first figure's.
      for (const kind of ['batting', 'pitching'])
        expect([
          getComputedStyle(names(`${kind}-stats-table`)).minWidth,
          getComputedStyle(names(`${kind}-risp-table`)).minWidth
        ]).deep.equals(['116px', '124px'])
      expect(text())
        .includes('QAB - ')
        .and.includes('LOO - ')
        .and.not.includes('LBFP')

      await tap('pitching')
      expect(pill('batting').textContent).includes('Advanced')
      expect(table('batting-stats-table')).includes('AVG').not.includes('QAB')
      expect(table('pitching-stats-table')).not.includes('LOO')
    })

    for (const reduce of [false, true])
      it(`answers a tap before it draws the tables${reduce ? ', with Reduce Motion on' : ''}`, async function () {
        await preferMotion(reduce)
        await open(FULL)
        await faded()
        const seen: string[] = []
        committed = () => {
          const state = [
            pill('batting').textContent!.includes('Simple') ? 'tapped' : 'not',
            table('batting-stats-table').includes('QAB') ? 'advanced' : 'simple'
          ].join(' ')
          if (seen.at(-1) !== state) seen.push(state)
        }
        await tap('batting')
        await until(() => seen.at(-1) === 'tapped advanced')
        expect(seen).deep.equals(['tapped simple', 'tapped advanced'])
      })

    it('opens a player from any of the tables', async function () {
      const opened: string[] = []
      await open(FULL, {
        onOpenPlayer: (_id, name, from) =>
          opened.push(`${name} ${from?.teamId ?? ''}`)
      })
      await faded()
      await tap('batting')
      await faded()
      for (const button of host.querySelectorAll<HTMLElement>(
        '[data-testid="batting-stats-table"] [aria-label="Open Mookie B"], [data-testid="batting-risp-table"] [aria-label="Open Mookie B"]'
      ))
        await act(async () => {
          button.click()
        })
      expect(opened).deep.equals(['Mookie B tem_hawks', 'Mookie B tem_hawks'])
    })

    it('is on no section without a player whose games are counted, and none for a non-member', async function () {
      await preferMotion(false)
      await open({ ...FULL, batting: [batter(31, 'Mookie B')], pitching: [] })
      expect(byId('batting-stats-view')).equals(null)
      expect(byId('pitching-stats-view')).equals(null)
      expect(table('batting-stats-table')).includes('Mookie B')
      await act(async () => {
        root!.unmount()
      })
      host.remove()
      await open(FULL, {
        nonMemberView: true,
        team: { ...hawks, access: 'fan', following: true, onTeam: false }
      })
      expect(text()).includes('You need to be a member of this team')
      expect(byId('batting-stats-view')).equals(null)
    })

    it('redraws the table, the key and the scoring-position table with their columns, not with a figure', async function () {
      await preferMotion(false)
      await open(FULL)
      const simple = figures('batting-stats-table')!
      const simpleKey = leaf('Batting average').parentElement ?? leaf('AVG')
      expect(motionAbove(simple).props.entering).equals(undefined)
      await tap('batting')
      const advanced = figures('batting-stats-table')!
      expect(advanced).not.equals(simple)
      expect(simple.isConnected).equals(false)
      expect(simpleKey.isConnected).equals(false)
      expect(motionAbove(advanced).props.entering).equals(FADE_IN)
      const risp = figures('batting-risp-table')!
      const ids = propsOf<{ id: string }>(CrossFade).map(({ id }) => id)

      await reread({
        ...FULL,
        batting: [
          withAdvancedBatting(batter(31, 'Mookie B'), {
            qab: 2,
            pitchedPa: 4,
            pitchedQab: 2,
            risp: { pa: 3, ab: 3, h: 1, singles: 1 }
          }),
          FREDDIE
        ]
      })
      expect(table('batting-stats-table')).includes('50.0%')
      expect(figures('batting-stats-table')).equals(advanced)
      expect(figures('batting-risp-table')).equals(risp)
      expect(
        propsOf<{ id: string }>(CrossFade).map(({ id }) => id)
      ).deep.equals(ids)

      // A second player with a runner in scoring position is another table.
      await reread({
        ...FULL,
        batting: [
          MOOKIE,
          withAdvancedBatting(batter(32, 'Freddie F'), { risp: { pa: 1 } })
        ]
      })
      expect(figures('batting-stats-table')).equals(advanced)
      expect(figures('batting-risp-table')).not.equals(risp)
    })

    it('with Reduce Motion on, keeps both pills and the focus, and changes the tables once they have faded out', async function () {
      await preferMotion(true)
      await open(FULL)
      await faded()
      const [batting, pitching] = [pill('batting'), pill('pitching')]
      const seen = statesSeen(host, () => {
        const view = table('batting-stats-table').includes('QAB')
        const both = table('pitching-stats-table').includes('LOO') === view
        return [
          both ? (view ? 'advanced' : 'simple') : 'mixed',
          shade(figures('batting-stats-table')),
          shade(figures('pitching-stats-table')),
          // Batting's own header is in neither fade.
          shade(pill('batting'))
        ].join(' ')
      })
      for (const kind of ['batting', 'pitching'] as const) {
        const advanced = kind === 'batting'
        const [from, to] = advanced
          ? ['simple', 'advanced']
          : ['advanced', 'simple']
        await tap(kind)
        expect(pill('batting')).equals(batting)
        expect(pill('pitching')).equals(pitching)
        expect(document.activeElement).equals(pill(kind))
        // The tapped pill says so at once.
        expect(pill('batting').getAttribute('aria-label')).equals(
          advanced ? 'Show simple batting stats' : 'Show advanced batting stats'
        )
        await until(() => seen.at(-1) === `${to} whole whole whole`)
        expect(seen.splice(0)).deep.equals([
          `${from} dim dim whole`,
          `${to} dim dim whole`,
          `${to} whole whole whole`
        ])
        expect(pill('pitching')).equals(pitching)
        expect(document.activeElement).equals(pill(kind))
      }
    })

    it('with Reduce Motion on, fades a row a re-read adds the same way', async function () {
      await preferMotion(true)
      await open({ ...FULL, batting: [MOOKIE] })
      await faded()
      const button = pill('batting')
      const seen = statesSeen(
        host,
        () =>
          `${table('batting-stats-table').includes('Freddie F') ? 'two' : 'one'} ${shade(figures('batting-stats-table'))}`
      )
      await reread(FULL, 5)
      await until(() => seen.at(-1) === 'two whole')
      expect(seen).deep.equals(['one dim', 'two dim', 'two whole'])
      expect(pill('batting')).equals(button)
    })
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
            <TeamStatsTab
              figures={{
                standing: standing(),
                batting: [MOOKIE],
                pitching: [TYLER],
                battingFlags: BASEBALL_STAT_FLAGS,
                pitchingFlags: BASEBALL_STAT_FLAGS
              }}
              advanced
              onAdvanced={() => undefined}
            />
          </ContentEase.Provider>
        </ThemeProvider>
      )
    })
    const told = propsOf<{ onEase?: unknown }>(Reveal).map(
      props => props.onEase
    )
    // The division, the empty card, and each section with its tables and key.
    expect(told).deep.equals(Array(12).fill(ease))
  })

  it('tells its pinned head as its card eases', async function () {
    await preferMotion(false)
    await open(FULL)
    const [card] = propsAbove<{ onEase?: unknown }>(
      byId('team-hero-words')!,
      Reveal
    )
    expect(typeof card.onEase).equals('function')
  })

  describe('figures that come and go on an open tab', function () {
    const refused: Answer = {
      ...NONE,
      error: new HttpError('forbidden', 'You may not see this team')
    }

    it('brings each card in as the empty one goes, and takes them back the same way', async function () {
      await preferMotion(false)
      await open(NONE)
      const header = leaf('BATTING')
      const held = (): string => {
        let at = leaf('BATTING').parentElement!
        while (getComputedStyle(at).minHeight !== '48px') at = at.parentElement!
        return getComputedStyle(at).minHeight
      }
      expect(held()).equals('48px')
      expect(leaf(NO_PLAYS)).not.equals(undefined)
      expect(revealOf(leaf(NO_PLAYS)).shown).equals(true)
      // What stood as the content came has not grown in of its own.
      expect(byId('batting-stats-table')).equals(null)

      await layOutAll()
      await reread(FULL)
      expect(revealOf(leaf(NO_PLAYS)).shown).equals(false)
      expect(revealOf(byId('batting-stats-table')!).shown).equals(true)
      const pitching = revealOf(byId('pitching-stats-table')!)
      expect(pitching.shown).equals(true)
      // Pitching's header comes in the same `Reveal` as its card.
      expect(revealOf(leaf('PITCHING'))).equals(pitching)
      expect(motionAbove(pill('batting')).props.entering).equals(FADE_IN)
      expect(held()).equals('48px')
      expect(leaf('BATTING')).equals(header)

      await wait(400)
      await layOutAll()
      await reread(refused)
      // Each card goes drawn as it last was.
      expect(table('batting-stats-table')).includes('Mookie B')
      expect(revealOf(byId('batting-stats-table')!).shown).equals(false)
      expect(table('pitching-stats-table')).includes('Tyler G')
      expect(revealOf(byId('pitching-stats-table')!).shown).equals(false)
      expect(revealOf(leaf(NO_PLAYS)).shown).equals(true)
      expect(byId('batting-stats-view')).equals(null)
      expect(revealOf(leaf('You may not see this team')).shown).equals(true)
    })

    it('redraws the division’s figures as a standing comes and goes, and not as its record changes', async function () {
      await preferMotion(false)
      await open(NONE)
      const none = leaf('No standings yet')
      expect(none).not.equals(undefined)
      const grid = propsAbove(none, Reveal)[0]
      expect(grid).includes({ resizes: true })
      await reread(FULL)
      expect(none.isConnected).equals(false)
      const runs = leaf('20')
      expect(motionAbove(runs).props.entering).equals(FADE_IN)
      await reread({ ...FULL, standings: [standing({ w: 4, played: 5 })] })
      expect(runs.isConnected).equals(true)
      expect(text()).includes('5 played')
      await reread(refused)
      expect(runs.isConnected).equals(false)
      expect(leaf('No standings yet')).not.equals(undefined)
    })

    it('with Reduce Motion on, changes nothing in sight until the tab has faded out, and adds no second fade', async function () {
      await preferMotion(true)
      // A standing changes the card too: here only the tables come and go.
      const some: Answer = { ...FULL, standings: [] }
      await open(some)
      await faded()
      const seen = statesSeen(host, () => {
        const [card, none] = [byId('batting-stats-table'), leaf(NO_PLAYS)]
        return [
          card != null && 'tables',
          none != null && 'none',
          leaf('You may not see this team') != null && 'refused',
          shade(card ?? none)
        ]
          .filter(part => part !== false)
          .join(' ')
      })
      await reread(refused, 5)
      await until(() => seen.at(-1) === 'none refused whole')
      expect(seen.splice(0)).deep.equals([
        'tables dim',
        'none refused dim',
        'none refused whole'
      ])
      expect(byId('pitching-stats-table')).equals(null)

      await reread(some, 5)
      await until(() => byId('batting-stats-table') != null)
      // In the render that draws them, whole under the tab's one fade.
      const card = byId('batting-stats-table')!
      expect(motionAbove(card).props.entering).equals(undefined)
      await until(() => seen.at(-1) === 'tables whole')
      expect(seen).deep.equals([
        'none refused dim',
        'tables dim',
        'tables whole'
      ])

      // Another tab is something else on show, whole at once.
      await chooseTab('Schedule')
      expect(opacity(leaf('SCHEDULE'))).equals(1)
      await chooseTab('Stats')
      expect(opacity(byId('batting-stats-table'))).equals(1)
    })
  })

  describe('the page as it loads', function () {
    let release: () => void
    beforeEach(() => {
      gate = new Promise(resolve => {
        release = resolve
      })
    })
    const loading = (): HTMLElement | undefined => leaf('Loading…')
    const arrive = async (): Promise<void> => {
      await act(async () => {
        release()
        await delay(20)
      })
    }

    for (const [tab, heading] of [
      ['stats', 'BATTING'],
      ['schedule', 'SCHEDULE']
    ])
      it(`fades “Loading…” out as the ${tab} tab’s content fades in, once`, async function () {
        await preferMotion(false)
        await open(FULL, { initialTab: tab })
        expect(revealOf(loading()!)).includes({ shown: true, still: true })
        expect(leaf(heading)).equals(undefined)
        await arrive()
        const content = leaf(heading)
        expect(opacity(content)).lessThan(1)
        await wait(350)
        expect(opacity(content)).equals(1)
        expect(loading()).equals(undefined)
        // Its figures came with it, none growing in on its own.
        if (tab === 'stats')
          expect(revealOf(byId('batting-stats-table')!).shown).equals(true)
        await chooseTab(tab === 'stats' ? 'Schedule' : 'Stats')
        // A page chosen for the first time is drawn once it has slid in.
        await wait(350)
        expect(
          propsAbove<{ comes: boolean }>(
            leaf(tab === 'stats' ? 'SCHEDULE' : 'BATTING'),
            ComesIn
          )[0].comes
        ).equals(false)
      })

    it('keeps the chats the same view as the line above them goes', async function () {
      await preferMotion(false)
      await open(FULL, {
        initialTab: 'chats',
        chats: [{ id: 'cnv_1', title: 'Hawks chat', label: 'Team' }]
      })
      const chats = byId('entity-chat-list')!
      expect(revealOf(loading()!)).includes({ shown: true, still: false })
      await arrive()
      expect(byId('entity-chat-list')).equals(chats)
      expect(opacity(chats)).equals(1)
    })

    it('with Reduce Motion on, draws the whole page anew only once it has faded out', async function () {
      await preferMotion(true)
      await open(FULL)
      expect(byId('team-hero-words')!.textContent).equals('Hawks')
      const seen = statesSeen(
        host,
        () =>
          `${loading() == null ? 'read' : 'loading'} ${table('team-hero-words')} ${shade(byId('team-hero-words'))}`
      )
      await act(async () => {
        release()
        await delay(8)
      })
      await until(() => seen.at(-1) === 'read Hawks3–1 · 4 played whole')
      expect(seen).deep.equals([
        'loading Hawks dim',
        'read Hawks3–1 · 4 played dim',
        'read Hawks3–1 · 4 played whole'
      ])
      expect(opacity(byId('batting-stats-table'))).equals(1)
    })
  })

  describe('the error’s line', function () {
    for (const [how, error] of [
      ['refused', new HttpError('notFound', 'No such team')],
      ['failed', new HttpError('internal', 'No such team')]
    ] as const)
      it(`comes and goes in its \`Reveal\` with a ${how} re-read`, async function () {
        await preferMotion(false)
        await open(FULL)
        await reread({ ...NONE, error })
        const line = leaf('No such team')
        expect(revealOf(line).shown).equals(true)
        await wait(400)
        await layOutAll()
        // The next read starts: it goes, still saying what it said.
        gate = new Promise(() => undefined)
        await reread(FULL, 0)
        expect(leaf('No such team')).equals(line)
        expect(revealOf(line).shown).equals(false)
      })
  })

  describe('the header card as a standing comes and goes', function () {
    const wide = (width: number): void => {
      Dimensions.get = dimension => ({ ...measure(dimension), width })
    }
    const LONE: Answer = { ...FULL, standings: [] }
    const words = (): HTMLElement => byId('team-hero-words')!
    const parts = (): Array<Element | null> => [
      host.querySelector('[data-testid="team-card-end"]'),
      leaf('Team'),
      byId('team-card-gear'),
      host.querySelector('[aria-label="Follow Hawks"]')
    ]
    /** The sides `node` gives a gap back on. */
    const gaps = (node: Element): string => {
      const style = getComputedStyle(node)
      return (['Top', 'Right', 'Bottom', 'Left'] as const)
        .filter(side => parseFloat(style[`margin${side}`]) < 0)
        .join(' ')
        .toLowerCase()
    }
    const follower: Partial<TeamScreenProps> = {
      nonMemberView: true,
      team: { ...hawks, access: 'fan', following: false, onTeam: false }
    }
    const manager: Partial<TeamScreenProps> = { onManage: () => undefined }

    for (const [who, props] of [
      ['manager', manager],
      ['follower', follower]
    ] as const)
      for (const width of [320, 1100])
        for (const tab of ['stats', 'schedule'])
          it(`redraws a ${who}’s words and place on a card ${width} across, over the ${tab} tab, the rest staying`, async function () {
            await preferMotion(false)
            wide(width)
            await open(LONE, { ...props, initialTab: tab })
            const before = parts()
            const reads = asked.filter(
              name => name === 'invites' || name === 'follows'
            ).length
            const [old, card] = [words(), propsAbove(words(), Reveal)[0]]
            expect(old.textContent).equals('Hawks')
            expect(card).includes({ resizes: true })
            const end = byId('team-card-end')!
            const beside = (): boolean =>
              words().compareDocumentPosition(end) ===
              Node.DOCUMENT_POSITION_FOLLOWING
            expect(beside()).equals(true)

            await reread({ ...FULL, standings: [standing()] })
            expect(old.isConnected).equals(false)
            expect(words().textContent).equals('Hawks3–1 · 4 played')
            expect(motionAbove(words()).props.entering).equals(FADE_IN)
            // Under the row on a narrow card, beside the emblem on a wide one.
            expect(beside()).equals(width === 1100)
            const place = leaf('1st Place')
            expect(motionAbove(place).props.entering).equals(FADE_IN)
            expect(parts()).deep.equals(before)
            // Its figures alone are the same words.
            const now = words()
            await reread({
              ...FULL,
              standings: [standing({ w: 4, played: 5 })]
            })
            expect(words()).equals(now)
            expect(now.textContent).equals('Hawks4–1 · 5 played')

            await reread(LONE)
            expect(words().textContent).equals('Hawks')
            expect(leaf('1st Place')).equals(undefined)
            expect(parts()).deep.equals(before)
            // An empty place gives its gap back on its far side, so what goes
            // from it fades out where it stood.
            const row = end.parentElement!
            const noPlace =
              who === 'manager' ? end.previousElementSibling! : end.children[1]
            expect(gaps(row.nextElementSibling!)).equals('bottom')
            expect(gaps(noPlace)).equals(who === 'manager' ? 'left' : 'bottom')
            expect(
              asked.filter(name => name === 'invites' || name === 'follows')
                .length
            ).equals(reads)
          })

    it('gives a follower’s Team pill and Follow a slide only in the render that moves them', async function () {
      await preferMotion(false)
      wide(1100)
      await open(LONE, follower)
      const slides = (): string =>
        [leaf('Team'), host.querySelector('[aria-label="Follow Hawks"]')!]
          .map(node => (layoutAbove(node) == null ? 'none' : 'slides'))
          .join(' ')
      // What each change of the page is drawn with, as it is made.
      const seen: string[] = []
      const observer = new MutationObserver(() => {
        seen.push(slides())
      })
      observer.observe(host, { childList: true, subtree: true })
      expect(slides()).equals('none none')
      await reread(FULL)
      expect(seen).includes('slides slides')
      await reread({ ...FULL, standings: [standing({ w: 4 })] })
      seen.length = 0
      await reread({ ...FULL, standings: [standing({ w: 5 })] })
      expect(slides()).equals('none none')
      expect(seen).not.includes('slides slides')
      await reread(LONE)
      expect(seen).includes('slides slides')
      observer.disconnect()
    })

    for (const tab of ['stats', 'schedule'])
      it(`with Reduce Motion on, draws it, the pills and the ${tab} tab as they were until all have faded out`, async function () {
        await preferMotion(true)
        wide(320)
        await open(LONE, { ...manager, initialTab: tab })
        const gear = byId('team-card-gear')
        const tabs = labelled('Stats')!
        const seen = statesSeen(host, () =>
          [
            table('team-hero-words'),
            leaf('1st Place') != null && 'placed',
            shade(words()),
            shade(tabs)
          ]
            .filter(part => part !== false)
            .join(' ')
        )
        await reread(FULL, 5)
        await until(() => words().textContent !== 'Hawks')
        expect(motionAbove(words()).props.entering).equals(undefined)
        await until(() => seen.at(-1)?.endsWith('whole whole') === true)
        expect(seen).deep.equals([
          'Hawks dim dim',
          'Hawks3–1 · 4 played placed dim dim',
          'Hawks3–1 · 4 played placed whole whole'
        ])
        expect(opacity(leaf(tab === 'stats' ? 'BATTING' : 'SCHEDULE'))).equals(
          1
        )
        expect(byId('team-card-gear')).equals(gear)
        expect(labelled('Stats')).equals(tabs)
      })
  })
})
