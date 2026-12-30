import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Linking } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { UmpireGameRow, UmpireSchedule } from '../../common/umpireSchedule'
import { umpireColumns } from '../../common/umpireSchedule'
import { firstStanding } from '../../test/fadingCopy'
import { propsOf as propsOfAll } from '../../test/fiberProps'
import {
  listProps,
  reachEnd,
  reachStart,
  reportAnchor,
  rowsDrawn
} from '../../test/PagedListStandIn'
import { pageOfUmpireSchedule } from '../../test/pageOf'
import { fixturePositions, fixtureTypes } from '../../test/umpireTypes'
import { InPlaceFade } from '../components/InPlaceFade'
import { Reveal, type RevealProps } from '../components/Reveal'
import { parseRoute, type UmpireScheduleRoute } from '../navigation/routes'
import { ThemeProvider } from '../theme/ThemeContext'
import { UmpireScheduleScreen } from './UmpireScheduleScreen'

const LIMIT = 50
const ROUTE: UmpireScheduleRoute = { name: 'umpireSchedule', id: 'demo' }
const NOTE = { id: 'color', name: 'Jersey Color', position: 0, inUse: false }

function game(index: number): UmpireGameRow {
  const month = String(1 + (index % 12)).padStart(2, '0')
  const day = String(1 + (index % 28)).padStart(2, '0')
  return {
    id: `game-${index}`,
    divisionId: 'spring',
    divisionName: 'Spring',
    levelId: 'majors',
    levelName: 'majors',
    startAt: `${2090 + Math.floor(index / 300)}-${month}-${day}T00:00:00Z`,
    endAt: null,
    timezone: 'UTC',
    date: `Game ${index}`,
    status: 'scheduled',
    home: 'Demo Hawks',
    away: 'Demo Eagles',
    venue: 'Field 1',
    field: '',
    notes: '',
    umpireNotes: {},
    positions: fixturePositions(),
    assignments: {},
    conflicts: [],
    choices: {
      'uty_plate:1': [{ userId: 'uma', name: 'Uma L', reason: null }],
      'uty_field:1': [{ userId: 'uma', name: 'Uma L', reason: null }]
    }
  }
}

interface World {
  client: TeamStationClient
  schedule: UmpireSchedule
  reads: Array<{ query: string; page: unknown }>
  boardReads: () => number
  scheduled: Array<{ userId: string; name: string; count: number }>
}

/** Rows either side of an opening game, which is `opening` from the top. */
function world(opening = 0, total = 120): World {
  const games = Array.from({ length: total }, (_, index) => game(index))
  for (const past of games.slice(0, opening)) {
    past.startAt = '2000-01-01T00:00:00Z'
    past.status = 'final'
  }
  const schedule: UmpireSchedule = {
    settings: { management: true, credits: false },
    types: fixtureTypes,
    noteTypes: [NOTE],
    levels: [{ id: 'majors', name: 'majors', position: 0, inUse: true }],
    viewerId: 'uma',
    isAdmin: true,
    view: 'umpire',
    creditTeams: [],
    games
  }
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const reads: World['reads'] = []
  const scheduled: World['scheduled'] = []
  let boards = 0
  client.umpireSchedulePage = async (_league, query, page) => {
    reads.push({ query: query ?? '', page })
    return pageOfUmpireSchedule(schedule, { limit: LIMIT, ...page })
  }
  client.umpireLeaderboard = async () => {
    boards++
    return {
      completed: [],
      scheduled: scheduled.map(row => ({ ...row, symbol: '🏆' })),
      teams: null
    }
  }
  client.saveUmpireNote = async (_game, _type, _before, value) => ({ value })
  client.assignUmpire = async (id, assignment) => {
    const row = schedule.games.find(g => g.id === id)!
    row.assignments[assignment.slot] = {
      userId: assignment.userId,
      name: 'Uma L',
      displayName: 'Uma Lee',
      assignedBy: 'uma',
      canRemove: true
    }
    scheduled.push({ userId: 'uma', name: 'Uma L', count: 1 })
    // What a sign-up does to the games beside it, wherever they are.
    schedule.games[0].conflicts = [
      {
        userId: 'uma',
        name: 'Uma L',
        activity: 'already umpiring',
        gameId: id,
        time: '4:00 pm',
        closeness: 'ends 10 minutes before this game starts'
      }
    ]
  }
  client.removeUmpire = async (id, slot) => {
    const row = schedule.games.find(g => g.id === id)!
    row.assignments = Object.fromEntries(
      Object.entries(row.assignments).filter(([key]) => key !== slot)
    )
    scheduled.length = 0
    schedule.games[0].conflicts = []
  }
  return {
    client,
    schedule,
    reads,
    scheduled,
    boardReads: () => boards
  }
}

function target(label: string): HTMLElement {
  const n = [
    ...document.querySelectorAll<HTMLElement>('[aria-label], [role="button"]')
  ].find(n => (n.getAttribute('aria-label') ?? n.textContent) === label)
  expect(n, label).not.equals(undefined)
  return n!
}

function rowIds(): string[] {
  return [...document.querySelectorAll('[data-testid^="umpire-game-"]')].map(
    row => row.getAttribute('data-testid')!.replace('umpire-game-', '')
  )
}

/** The props the element for `id` was given. */
function propsOf(id: string): {
  onLayout: (event: unknown) => void
} {
  const node = document.querySelector(`[data-testid="${id}"]`)!
  const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  let fiber = (node as unknown as Record<string, unknown>)[key] as {
    memoizedProps?: { testID?: string; onLayout: (event: unknown) => void }
    return?: unknown
  } | null
  let found: ReturnType<typeof propsOf> | undefined
  while (fiber != null) {
    if (fiber.memoizedProps?.testID === id) found = fiber.memoizedProps
    fiber = fiber.return as typeof fiber
  }
  return found!
}

/** The open note's field, not one that is fading out. */
const field = (): HTMLInputElement => firstStanding<HTMLInputElement>('input')!

/** What each note cell was last drawn with, the same object until it is again. */
function noteCells(): RevealProps[] {
  return propsOfAll<RevealProps>(Reveal).filter(
    ({ swaps, children }) =>
      swaps === true &&
      React.isValidElement(children) &&
      children.type === InPlaceFade
  )
}

function measure(id: string, width: number, height: number, y: number): void {
  propsOf(id).onLayout({ nativeEvent: { layout: { width, height, y } } })
}

/** The page's scroller, with what the screen asks of it written down. */
function pageScroller(): { node: HTMLElement; asked: number[] } {
  let node = document.querySelector<HTMLElement>(
    '[data-testid="umpire-table"]'
  )!
  while (getComputedStyle(node).overflowY === 'visible')
    node = node.parentElement!
  const asked: number[] = []
  Object.assign(node, {
    scroll: ({ top }: { top: number }) => {
      asked.push(top)
    }
  })
  return { node, asked }
}

describe('umpire schedule pages', () => {
  let root: Root | undefined
  async function mount(node: React.ReactElement): Promise<void> {
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<ThemeProvider>{node}</ThemeProvider>)
    })
  }
  async function press(label: string): Promise<void> {
    await act(async () => {
      target(label).click()
    })
  }
  async function fill(value: string): Promise<void> {
    await act(async () => {
      const n = field()
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(n, value)
      n.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  async function open(f: World): Promise<void> {
    await mount(
      <UmpireScheduleScreen
        client={f.client}
        route={ROUTE}
        leagues={[]}
        onRoute={() => undefined}
      />
    )
  }
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })

  it('is as wide as its columns, which stay put as pages arrive', async () => {
    const f = world()
    // A column that only rows past the first page offer.
    const late = fixturePositions(true, 1, 1)
    f.schedule.games[100].positions = late
    await open(f)
    await act(async () => {
      measure('umpire-signup-measure', 75, 24, 0)
      measure('umpire-conflict-measure', 80, 24, 0)
      measure('umpire-date-measure', 120, 16, 0)
      measure('umpire-table', 1200, 300, 200)
    })
    const columns = umpireColumns(f.schedule.types, f.schedule.games)
    expect(columns.length).greaterThan(2)
    // Seven fixed columns: Date, Division, Home and Away team, Venue, Field
    // and Notes.
    const custom = Math.max(160, 1200 / (8 + columns.length + 1))
    const expected = 7 * 136 + columns.length * 107 + custom + 93
    expect(listProps().width).equals(expected)
    const header = document.querySelector(
      '[data-testid="umpire-table-header-scroll"]'
    )!
    const before = header.textContent
    expect(before).contains('Optional')
    const cells = rowIds()[0]
    expect(
      document.querySelector(`[data-testid="umpire-game-${cells}"]`)!
        .childElementCount
    ).equals(7 + columns.length + 1 + 1)
    await act(async () => {
      reachEnd()
    })
    await act(async () => {
      reachEnd()
    })
    expect(rowIds()).length(120)
    expect(header.textContent).equals(before)
    expect(listProps().width).equals(expected)
    expect(
      document.querySelector('[data-testid="umpire-game-game-100"]')!
        .childElementCount
    ).equals(7 + columns.length + 1 + 1)
  })

  it('measures its date column on a sample, not on the rows it holds', async () => {
    const f = world()
    f.schedule.games[0].date = 'A date far wider than any the rule writes'
    await open(f)
    const samples = document.querySelectorAll(
      '[data-testid="umpire-date-measure"]'
    )
    expect(samples).length(1)
    expect(samples[0].textContent).equals('May 28, 12:00 pm')
  })

  it('opens on the rule’s game and follows it until the reader moves', async () => {
    const f = world(60)
    await open(f)
    expect(f.reads[0].page).deep.equals({ around: 'next' })
    expect(listProps().anchorKey).equals('game-60')
    expect(rowIds()[0]).equals('game-35')
    const { node, asked } = pageScroller()
    await act(async () => {
      measure('umpire-table', 1200, 300, 200)
      measure('umpire-sticky-stack', 1200, 96, 0)
      reportAnchor(400)
    })
    expect(asked).deep.equals([504])
    // Rows above it were measured, and moved it.
    await act(async () => {
      reportAnchor(440)
    })
    expect(asked).deep.equals([504, 544])
    await act(async () => {
      node.dispatchEvent(new window.Event('wheel'))
    })
    await act(async () => {
      measure('umpire-sticky-stack', 1200, 120, 0)
    })
    // A row above that eases its height tells of each step, for no redraw.
    const drawn = listProps()
    await act(async () => {
      reportAnchor(480)
    })
    expect(listProps()).equals(drawn)
    expect(asked).deep.equals([504, 544])
  })

  it('opens on a notice’s game, and lets the route forget it once the reader moves the page', async () => {
    const f = world(0)
    const routes: UmpireScheduleRoute[] = []
    function Harness(): React.ReactElement {
      const [route, setRoute] = useState<UmpireScheduleRoute>({
        ...ROUTE,
        view: 'league',
        game: 'game-80'
      })
      return (
        <UmpireScheduleScreen
          client={f.client}
          route={route}
          leagues={[]}
          onRoute={next => {
            routes.push(next)
            setRoute(next)
          }}
        />
      )
    }
    await mount(<Harness />)
    expect(f.reads[0].page).deep.equals({ around: 'game-80' })
    expect(listProps().anchorKey).equals('game-80')
    const { node } = pageScroller()
    await act(async () => {
      node.dispatchEvent(new window.Event('wheel'))
    })
    expect(routes).deep.equals([{ ...ROUTE, view: 'league' }])
    // Moving it again asks nothing more of the route.
    await act(async () => {
      node.dispatchEvent(new window.Event('wheel'))
    })
    expect(routes).length(1)
    expect(f.reads).length(1)
  })

  it('opens on the next game when the address’s game is not a game id (2.harness-review.2)', async () => {
    const f = world(0)
    const route = parseRoute('/umpires/demo', '?view=league&game=abc')
    expect(route.name).equals('umpireSchedule')
    await mount(
      <UmpireScheduleScreen
        client={f.client}
        route={route as UmpireScheduleRoute}
        leagues={[]}
        onRoute={() => {}}
      />
    )
    expect(f.reads[0].page).deep.equals({ around: 'next' })
  })

  it('draws its mounted rows again only for what they show', async () => {
    const f = world(60)
    await open(f)
    const drawn = rowsDrawn()
    // The page follows the opening row as rows above it settle, and a sheet
    // opens over the table: neither changes what a row shows.
    await act(async () => {
      measure('umpire-table', 1200, 300, 200)
      measure('umpire-sticky-stack', 1200, 96, 0)
      reportAnchor(400)
    })
    await act(async () => {
      reportAnchor(440)
    })
    await press('Schedule filters')
    expect(rowsDrawn()).equals(drawn)
  })

  it('opens at the top when the rule’s game is the first row', async () => {
    const f = world()
    await open(f)
    const { asked } = pageScroller()
    await act(async () => {
      measure('umpire-table', 1200, 300, 200)
      measure('umpire-sticky-stack', 1200, 96, 0)
      reportAnchor(0)
    })
    expect(asked).deep.equals([0])
  })

  it('loads older rows above, past the first older page', async () => {
    const f = world(80)
    await open(f)
    const opening = rowIds()
    expect(opening[0]).equals('game-55')
    await act(async () => {
      reachStart()
    })
    const held = rowIds()
    expect(held[0]).equals('game-5')
    expect(held.slice(-opening.length)).deep.equals(opening)
    await act(async () => {
      reachStart()
    })
    expect(rowIds()[0]).equals('game-0')
    expect(listProps().anchorKey).equals('game-80')
  })

  it('keeps an open editor’s row drawn and its text as pages arrive', async () => {
    const f = world()
    await open(f)
    const label = 'Edit Jersey Color, Demo Hawks vs Demo Eagles, Game 3'
    expect(listProps().alwaysRenderKeys).deep.equals([])
    await press(label)
    expect(listProps().alwaysRenderKeys).deep.equals(['game-3'])
    const before = listProps().extraData
    const drawn = rowsDrawn()
    await fill('Navy')
    // The field holds its own text, so typing draws no row again.
    expect(listProps().extraData).equals(before)
    expect(rowsDrawn()).equals(drawn)
    expect(field().value).equals('Navy')
    await act(async () => {
      reachEnd()
    })
    expect(field().value).equals('Navy')
    expect(f.reads).length(2)
    await act(async () => {
      field().blur()
      field().dispatchEvent(
        new window.FocusEvent('focusout', { bubbles: true })
      )
    })
    expect(listProps().alwaysRenderKeys).deep.equals([])
    expect(target(label).textContent).equals('Navy')
    // The row is updated in place, with no read of the list.
    expect(f.reads).length(2)
  })

  for (const total of [50, 100])
    it(`draws two note cells for a move, with ${total} rows`, async () => {
      const f = world(0, total)
      await open(f)
      if (total > LIMIT)
        await act(async () => {
          reachEnd()
        })
      expect(noteCells()).length(total)
      const enter = async (): Promise<number> => {
        const before = new Set(noteCells())
        await act(async () => {
          field().dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'Enter',
              bubbles: true,
              cancelable: true
            })
          )
        })
        return noteCells().filter(cell => !before.has(cell)).length
      }
      await press('Edit Jersey Color, Demo Hawks vs Demo Eagles, Game 3')
      expect(await enter()).equals(2)
      expect(field().dataset.testid).equals('umpire-note-input-game-4-color')
      await fill('Navy')
      expect(await enter()).equals(2)
      expect(field().dataset.testid).equals('umpire-note-input-game-5-color')
    })

  it('shows a sign-up and a removal past the first page, everywhere they reach', async () => {
    const f = world()
    function Harness(): React.ReactElement {
      const [route, setRoute] = useState(ROUTE)
      return (
        <UmpireScheduleScreen
          client={f.client}
          route={route}
          leagues={[]}
          onRoute={setRoute}
        />
      )
    }
    await mount(<Harness />)
    await act(async () => {
      reachEnd()
    })
    const held = rowIds()
    expect(held).length(100)
    expect(document.body.textContent).not.contains('Conflict,')
    await press('Sign Up, Plate, Demo Hawks vs Demo Eagles, Game 70')
    await press('Confirm')
    expect(document.body.textContent).not.contains('Confirm')
    target('Uma L, uty_plate:1')
    expect(rowIds()).deep.equals(held)
    expect(
      document.querySelector('[data-testid="umpire-game-game-0"]')!.textContent
    ).contains('Conflict')
    expect(f.boardReads()).equals(2)
    await press('Leaderboard')
    expect(document.body.textContent).contains('Uma L')
    await press('Schedule')
    expect(rowIds()).deep.equals(held)
    await press('Uma L, uty_plate:1')
    await press('Remove assignment')
    expect(document.body.textContent).not.contains('Remove assignment')
    expect(rowIds()).deep.equals(held)
    expect(document.querySelector('[aria-label="Uma L, uty_plate:1"]')).equals(
      null
    )
    expect(
      document.querySelector('[data-testid="umpire-game-game-0"]')!.textContent
    ).not.contains('Conflict')
    expect(f.boardReads()).equals(3)
    await press('Leaderboard')
    expect(document.body.textContent).not.contains('Uma L')
  })

  it('reads the rows it holds again in two reads after a sign-up several pages deep', async () => {
    const f = world(0, 300)
    await open(f)
    for (let page = 0; page < 3; page++)
      await act(async () => {
        reachEnd()
      })
    const held = rowIds()
    expect(held).length(200)
    f.reads.length = 0
    await press('Sign Up, Plate, Demo Hawks vs Demo Eagles, Game 170')
    await press('Confirm')
    target('Uma L, uty_plate:1')
    // The first page around the next game, then the rest at once, where a
    // page at a time would be four reads.
    expect(f.reads.map(read => read.page)).deep.equals([
      { around: 'next' },
      { cursor: 'next:50', limit: 150 }
    ])
    expect(rowIds()).deep.equals(held)
  })

  it('opens a game, its teams, its map, its notes and its conflict from a row past the first page', async () => {
    const f = world()
    Object.assign(f.schedule.games[70], {
      home: 'Paged Hawks',
      away: 'Paged Eagles',
      homeTeamId: 'hawks',
      awayTeamId: 'eagles',
      venue: 'Field 70',
      location: 'Far Park',
      notes: 'Gate 7 is locked',
      conflicts: [
        {
          userId: 'uma',
          name: 'Uma L',
          activity: 'already umpiring',
          gameId: 'game-69',
          time: '4:00 pm',
          closeness: 'ends 5 minutes before this game starts'
        }
      ]
    })
    // Nowhere to map: the cell is no link.
    Object.assign(f.schedule.games[71], { venue: '', location: '' })
    const opened: string[] = []
    const previous = Linking.openURL.bind(Linking)
    Linking.openURL = async url => {
      opened.push(url)
    }
    try {
      await mount(
        <UmpireScheduleScreen
          client={f.client}
          route={ROUTE}
          leagues={[]}
          onRoute={() => undefined}
          onOpenTeam={id => opened.push(id)}
          onOpenGame={id => opened.push(id)}
        />
      )
      expect(rowIds()).not.includes('game-70')
      await act(async () => {
        reachEnd()
      })
      expect(rowIds()).includes('game-71')
      await press('Open game Game 70')
      await press('Open Paged Hawks')
      await press('Open Paged Eagles')
      await press('Map of Field 70')
      expect(opened).deep.equals([
        'game-70',
        'hawks',
        'eagles',
        'https://www.google.com/maps/dir/?api=1&destination=Far%20Park'
      ])
      expect(
        [...document.querySelectorAll('[role="button"]')].some(
          node => node.getAttribute('aria-label') === 'Map of '
        )
      ).equals(false)
      await press('Notes for Game 70')
      expect(document.body.textContent).contains('Gate 7 is locked')
      await press('Cancel')
      await press('Conflict')
      expect(document.body.textContent).contains('ends 5 minutes')
      await press('Cancel')
    } finally {
      Linking.openURL = previous
    }
  })

  it('keeps its rows when the held rows cannot be read again', async () => {
    const f = world()
    await open(f)
    await press('Sign Up, Plate, Demo Hawks vs Demo Eagles, Game 2')
    const read = f.client.umpireSchedulePage.bind(f.client)
    f.client.umpireSchedulePage = async () => {
      throw new Error('Schedule offline')
    }
    await press('Confirm')
    expect(document.body.textContent).contains('Schedule offline')
    expect(rowIds()).length(50)
    f.client.umpireSchedulePage = read
    await act(async () => {
      reachEnd()
    })
    expect(rowIds()).length(100)
  })

  it('offers Retry under the table when a later page fails', async () => {
    const f = world()
    await open(f)
    const read = f.client.umpireSchedulePage.bind(f.client)
    f.client.umpireSchedulePage = async () => {
      throw new Error('Schedule offline')
    }
    await act(async () => {
      reachEnd()
    })
    expect(rowIds()).length(50)
    const end = target('Retry')
    expect(
      document
        .querySelector('[data-testid="umpire-table-body-scroll"]')!
        .contains(end)
    ).equals(false)
    f.client.umpireSchedulePage = read
    await press('Retry')
    expect(rowIds()).length(100)
  })

  it('offers Retry above the table when an older page fails', async () => {
    const f = world(80)
    await open(f)
    const opening = rowIds()
    const read = f.client.umpireSchedulePage.bind(f.client)
    f.client.umpireSchedulePage = async () => {
      throw new Error('Schedule offline')
    }
    await act(async () => {
      reachStart()
    })
    expect(rowIds()).deep.equals(opening)
    const start = document.querySelector(
      '[data-testid="paged-list-start-failed"]'
    )!
    const body = document.querySelector(
      '[data-testid="umpire-table-body-scroll"]'
    )!
    expect(start.textContent).contains('Could not load more')
    expect(
      start.compareDocumentPosition(body) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(
      document.querySelector('[data-testid="paged-list-end-failed"]')
    ).equals(null)
    f.client.umpireSchedulePage = read
    await press('Retry')
    expect(rowIds()[0]).equals('game-5')
    expect(
      document.querySelector('[data-testid="paged-list-start-failed"]')
    ).equals(null)
  })

  it('starts the list again when a filter changes or a note is discarded', async () => {
    const f = world(60)
    function Harness(): React.ReactElement {
      const [route, setRoute] = useState(ROUTE)
      return (
        <UmpireScheduleScreen
          client={f.client}
          route={route}
          leagues={[]}
          onRoute={setRoute}
        />
      )
    }
    await mount(<Harness />)
    await act(async () => {
      reachEnd()
      reachStart()
    })
    expect(rowIds().length).greaterThan(50)
    const { node, asked } = pageScroller()
    await act(async () => {
      measure('umpire-table', 1200, 300, 200)
      measure('umpire-sticky-stack', 1200, 96, 0)
      node.dispatchEvent(new window.Event('wheel'))
      reportAnchor(400)
    })
    expect(asked).deep.equals([])
    await press('Schedule filters')
    await press('Monday')
    await press('Apply filters')
    expect(rowIds()[0]).equals('game-35')
    expect(rowIds().at(-1)).equals('game-109')
    expect(new URLSearchParams(f.reads.at(-1)!.query).get('days')).equals('0')
    expect(f.reads.at(-1)!.page).deep.equals({ around: 'next' })
    // A new list is the opening's again.
    await act(async () => {
      reportAnchor(400)
    })
    expect(asked).length(1)

    await press('Edit Jersey Color, Demo Hawks vs Demo Eagles, Game 40')
    await fill('Teal')
    f.client.saveUmpireNote = async () => {
      throw new Error('Note unavailable')
    }
    await press('Schedule filters')
    expect(document.body.textContent).contains('Note unavailable')
    const reads = f.reads.length
    await press('Discard note changes')
    expect(f.reads).length(reads + 1)
    expect(f.reads.at(-1)!.page).deep.equals({ around: 'next' })
    expect(rowIds()).length(75)
  })

  it('drops a late page of a filter that has gone', async () => {
    const f = world()
    function Harness(): React.ReactElement {
      const [route, setRoute] = useState(ROUTE)
      return (
        <UmpireScheduleScreen
          client={f.client}
          route={route}
          leagues={[]}
          onRoute={setRoute}
        />
      )
    }
    await mount(<Harness />)
    const read = f.client.umpireSchedulePage.bind(f.client)
    let late: (() => void) | undefined
    f.client.umpireSchedulePage = async (...args) => {
      const page = await read(...args)
      if (args[2]?.cursor != null)
        await new Promise<void>(resolve => {
          late = resolve
        })
      return page
    }
    await act(async () => {
      reachEnd()
    })
    await press('Schedule filters')
    await press('Monday')
    await press('Apply filters')
    expect(rowIds()).length(50)
    await act(async () => {
      late?.()
    })
    expect(rowIds()).length(50)
  })

  describe('the umpire chat pill', () => {
    const chatPill = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-testid="umpire-chat"]')
    const tab = (name: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
        n => n.textContent === name
      )!

    it('sits right after Leaderboard, the same pill as the tabs, and opens the chat', async () => {
      const f = world()
      const opened: Array<{ id: string; title: string }> = []
      await mount(
        <UmpireScheduleScreen
          client={f.client}
          route={ROUTE}
          leagues={[]}
          onRoute={() => undefined}
          umpireChat={{ id: 'cnv_umpires', title: 'QPLL Umpires' }}
          onOpenChat={chat => {
            opened.push(chat)
          }}
        />
      )
      const pill = chatPill()!
      expect(pill.getAttribute('aria-label')).equals('Open the umpire chat')
      expect(pill.textContent).equals('Umpire chat')
      // In the tabs' row, after their strip, which keeps to its pills' width.
      const strip = tab('Leaderboard').closest('[role="tablist"]')!
      // The pill, in a margin of its own, is the row's next item.
      expect(strip.nextElementSibling).equals(pill.parentElement)
      expect(getComputedStyle(pill.parentElement!).marginLeft).equals('4px')
      expect(getComputedStyle(strip.parentElement!).flexWrap).equals('wrap')
      expect(getComputedStyle(strip).flexGrow).equals('0')
      // A filled pill as tall as the tabs' glass pill, on the same line.
      const shell = pill.querySelector<HTMLElement>(
        '[data-testid="settings-pill-tab"]'
      )!
      const label = tab('Leaderboard').querySelector<HTMLElement>(
        '[data-testid="glass-tab-label"]'
      )!
      expect(getComputedStyle(shell).height).equals(
        getComputedStyle(label).height
      )
      await act(async () => {
        pill.click()
      })
      expect(opened).deep.equals([{ id: 'cnv_umpires', title: 'QPLL Umpires' }])
    })

    it('is not there for somebody outside the chat, and the tabs still switch', async () => {
      const f = world()
      const routes: UmpireScheduleRoute[] = []
      await mount(
        <UmpireScheduleScreen
          client={f.client}
          route={ROUTE}
          leagues={[]}
          onRoute={route => {
            routes.push(route)
          }}
          onOpenChat={() => undefined}
        />
      )
      expect(chatPill()).equals(null)
      const strip = tab('Leaderboard').closest('[role="tablist"]')!
      expect(getComputedStyle(strip).flexGrow).not.equals('0')
      await act(async () => {
        tab('Leaderboard').click()
      })
      expect(routes.at(-1)?.pill).equals('leaderboard')
    })

    it('reads the reader’s chats again when it opens and when the league changes, once a league is named', async () => {
      const f = world()
      let asked = 0
      const screen = (id: string): React.ReactElement => (
        <UmpireScheduleScreen
          client={f.client}
          route={{ ...ROUTE, id }}
          leagues={[]}
          onRoute={() => undefined}
          onRefreshChats={() => {
            asked++
          }}
        />
      )
      // Before the leagues arrive the id is empty: nothing to read for yet.
      await mount(screen(''))
      expect(asked).equals(0)
      await act(async () => {
        root!.render(<ThemeProvider>{screen('demo')}</ThemeProvider>)
      })
      expect(asked).equals(1)
      await act(async () => {
        root!.render(<ThemeProvider>{screen('demo')}</ThemeProvider>)
      })
      expect(asked).equals(1)
      await act(async () => {
        root!.render(<ThemeProvider>{screen('other')}</ThemeProvider>)
      })
      expect(asked).equals(2)
    })
  })
})
