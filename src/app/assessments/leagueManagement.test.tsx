import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type {
  EnrollmentDecision,
  EnrollmentMatch,
  RegistrationRow
} from '../../common/assessmentEnrollment'
import { conflict, forbidden, notFound } from '../../common/errors'
import type { ReadResults } from '../../common/leagueAssessmentClient'
import type {
  AssessmentDetail,
  AssessmentList
} from '../../common/leagueAssessments'
import type { SearchPersonResult } from '../../common/search/types'
import { userIdOfGumbo } from '../../common/userId'
import { fieldExample } from '../../test/assessmentExamples'
import {
  button,
  changeField,
  click,
  fiberPath,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { FakeSearchServer } from '../../test/fakeSearchSocket'
import { fill } from '../../test/gameFormDom'
import {
  NO_SECURE_SOURCE_MESSAGE,
  refusingSource,
  uuidAfter,
  withSecureSource
} from '../../test/secureSource'
import { steadily } from '../../test/steadyClock'
import { fakeWindowSize } from '../../test/windowSize'
import type { ListGap } from '../components/listGap'
import { rowsNear, rowTops } from '../components/rowWindow'
import { SceneShownProvider } from '../components/sceneShown'
import { SEARCH_FIELD_HEIGHT } from '../components/SearchField'
import { EXIT_MS } from '../components/stateMotion'
import { SearchSocketFactoryContext } from '../hooks/searchSocketFactory'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { getTheme } from '../theme/ThemeContext'
import {
  type AssessmentPage,
  LeagueAssessmentsScreen,
  numberedMessage
} from './LeagueAssessmentsScreen'
import {
  type PoolChanges,
  type PoolChoice,
  PoolSearch,
  type RemovalWarning
} from './PoolSearch'

let close: (() => Promise<void>) | undefined
/** Waits, up to two seconds, for a button a cross-fade draws. */
async function shownButton(label: string): Promise<void> {
  for (let tries = 0; tries < 40; tries++) {
    try {
      button(label)
      return
    } catch {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }
  }
}
afterEach(async () => {
  await close?.()
  close = undefined
})
const text = (): string => document.body.textContent ?? ''
const pause = async (ms = 175): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
// The fixture exposes its typed API doubles for individual failure and retry scenarios.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup() {
  const example = fieldExample()
  const detail = example.assessment
  const calls: Array<[string, unknown[]]> = []
  /** The season's list, as the server answers it. */
  const listed = { season: detail.season, assessments: [detail] }
  // Each participant write answers the assessment's next version.
  let written = detail.version
  const numbering = { numbered: 3 }
  const registration = { birthDate: null as string | null, version: 1 }
  const api = {
    preview: async (
      _league: string,
      _id: string,
      rows: Array<{ rowKey: string; candidateId?: string }>
    ) => {
      calls.push(['preview', rows])
      return {
        rows: rows.map(row => ({
          ...row,
          review: row.rowKey,
          matches: [] as EnrollmentMatch[]
        }))
      }
    },
    enroll: async (
      _league: string,
      _id: string,
      _key: string,
      rows: unknown[]
    ) => {
      calls.push(['enroll', rows])
      return { version: 4 }
    },
    list: async (...args: unknown[]): Promise<AssessmentList> => {
      calls.push(['list', args])
      return { ...listed, canAdmin: detail.canAdmin }
    },
    detail: async () => detail,
    // Narrowed to `players`, as the server's `player` filter answers.
    myResults: async () => {
      calls.push(['myResults', []])
      return example
    },
    resultsSince: async (
      _league: string,
      _id: string,
      token: string
    ): Promise<ReadResults | null> => {
      calls.push(['since', [token]])
      return null
    },
    results: async (
      _league?: string,
      _id?: string,
      players?: string[]
    ): Promise<ReadResults> => {
      if (players == null) return example
      calls.push(['results', players])
      return {
        ...example,
        players: example.players.filter(p => players.includes(p.userId))
      }
    },
    csv: async (league: string, id: string, query: URLSearchParams) => {
      calls.push(['csv', [league, id, query]])
      return { csv: 'First name,Throwing\nTed,4\n' }
    },
    create: async (...args: unknown[]) => {
      calls.push(['create', args])
      return { id: 'new' }
    },
    update: async (
      _league: string,
      _id: string,
      body: Partial<AssessmentDetail>
    ) => {
      Object.assign(detail, body)
      detail.version++
      calls.push(['update', [body]])
    },
    participant: async (...args: unknown[]) => {
      calls.push(['participant', args])
      return { version: ++written }
    },
    entry: async (...args: unknown[]) => {
      calls.push(['entry', args])
      return { version: 2 }
    },
    include: async (...args: unknown[]) => {
      calls.push(['include', args])
      return { version: 2 }
    },
    number: async (...args: unknown[]) => {
      calls.push(['number', args])
      return { version: 4, numbered: numbering.numbered }
    },
    rubric: async (...args: unknown[]) => {
      calls.push(['rubric', args])
    },
    // Add players' and Add assessors' rows: the first player's avatar and
    // line.
    people: async (league: string, id: string, role: string) => {
      calls.push(['people', [league, id, role]])
      return {
        people:
          role === 'player'
            ? detail.players.slice(0, 1).map(p => ({
                userId: p.userId,
                avatarUrl: AVATAR,
                associations: 'Red Sox · Guardian of Sam'
              }))
            : []
      }
    },
    search: async (_league: string, _role: string, q: URLSearchParams) => ({
      items: [
        {
          id: q.has('after') ? 'p2' : 'p1',
          name: q.has('after') ? 'Ted Williams' : 'Frank Thomas',
          sources: ['Autumn Academy']
        }
      ],
      nextCursor: q.has('after') ? null : '2'
    }),
    priorTeams: async () => [{ id: 'return', name: 'Autumn Academy' }],
    teams: async (): Promise<{
      items: Array<{ id: string; name: string; sources: string[] }>
      nextCursor: string | null
    }> => ({
      items: [{ id: 'comets', name: 'Comets', sources: ['Saturday'] }],
      nextCursor: null
    })
  }
  const refusals: string[] = []
  const client = {
    baseUrl: 'https://example.test/api/v1',
    assessments: api,
    // Draft setup's Add teams reads the draft team search.
    drafts: { teams: async () => await api.teams() },
    group: async () => ({
      children: [{ id: '2025', name: 'Fall', kind: 'division' }]
    }),
    leaguePlayerRegistration: async (league: string, userId: string) => {
      calls.push(['registration', [league, userId]])
      return { ...registration }
    },
    updateLeaguePlayerRegistration: async (
      league: string,
      userId: string,
      body: { birthDate: string | null; version: number }
    ) => {
      calls.push(['register', [league, userId, body]])
      return { ...body, version: body.version + 1 }
    },
    onSessionRefused: () => {
      refusals.push('refused')
    }
  } as unknown as TeamStationClient
  const opens: Array<[string, AssessmentPage]> = []
  const backs: string[] = []
  const seasons: string[] = []
  const mount = async (
    page: AssessmentPage,
    id: string | undefined = 'sat',
    server?: FakeSearchServer
  ): Promise<void> => {
    const screen = (
      <LeagueAssessmentsScreen
        client={client}
        userId="cal"
        leagueId="league"
        seasonId={id === 'list' ? 'season' : undefined}
        recordId={id === 'list' ? undefined : id}
        onSeason={season => seasons.push(season)}
        page={page}
        onOpen={(r, p) => opens.push([r, p])}
        onBack={() => backs.push(page)}
      />
    )
    close = await mountAssessment(
      server == null ? (
        screen
      ) : (
        <SearchSocketFactoryContext.Provider value={server.factory}>
          {screen}
        </SearchSocketFactoryContext.Provider>
      )
    )
    // A search socket opens on the next tick.
    await pause(0)
  }
  const writes = (op = 'participant'): unknown[][] =>
    calls.filter(([name]) => name === op).map(([, args]) => args)
  return {
    example,
    calls,
    api,
    client,
    opens,
    backs,
    seasons,
    listed,
    mount,
    writes,
    numbering,
    registration,
    refusals
  }
}
// The search socket reads only canonical account ids.
const HANK = userIdOfGumbo(44)
const WILLIE = userIdOfGumbo(24)
const TONY = userIdOfGumbo(19)
const TED = userIdOfGumbo(9)
const FRANK = userIdOfGumbo(35)
const AVATAR = 'https://cdn.example.test/ted.png'
const person = (
  userId: string,
  name: string,
  associations = ''
): SearchPersonResult => ({
  kind: 'person',
  userId,
  name,
  avatarUrl: null,
  associations
})
/** A staged add as Save sends it for review: the chosen identity alone. */
const matchRow = (userId: string, at: number): RegistrationRow => ({
  rowKey: String(at),
  candidateId: userId,
  firstName: '',
  lastName: '',
  number: null
})
/** That add as Save commits it: a match to the identity it reviewed. */
const matchDecision = (userId: string, at: number): EnrollmentDecision => ({
  ...matchRow(userId, at),
  review: String(at),
  action: 'match',
  userId
})
const reply = async (
  server: FakeSearchServer,
  results: SearchPersonResult[]
): Promise<void> => {
  await act(async () => {
    server.reply({ results })
  })
}
/** Types into a search field, then waits out the pause before it asks. */
const searchFor = async (label: string, value: string): Promise<void> => {
  await changeField(label, value)
  await pause(CANDIDATE_DEBOUNCE_MS + 40)
}
const FINALIZE = 'Complete and finalize assessment'
const DO_ASSESSMENTS =
  'Do player assessments, Start or continue assessing chosen players.'
/** The column that holds both an action and a heading's text. */
function columnOf(action: Element, heading: string): HTMLElement {
  let column = action.parentElement
  while (column != null && !(column.textContent ?? '').includes(heading))
    column = column.parentElement
  if (column == null) throw Error('Missing column for ' + heading)
  return column
}
/** The nearest box round `action` that holds more than it. */
function bodyOf(action: Element): HTMLElement {
  let body = action.parentElement
  while (body != null && body.children.length < 2) body = body.parentElement
  if (body == null) throw Error('Nothing beside the action')
  return body
}
const partsOf = (box: Element): Array<string | null> =>
  [...box.children].map(child => child.textContent)
const rowNames = (): string[] =>
  [...document.querySelectorAll('[data-testid="search-result-row"]')].map(
    row =>
      row.querySelector('[data-testid="search-result-name"]')?.textContent ?? ''
  )
/** The search field's input. */
const field = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(
    '[data-testid="search-field-input"]'
  )!
const rowOf = (name: string): HTMLElement =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[data-testid="search-result-row"]'
    )
  ].find(
    row =>
      row.querySelector('[data-testid="search-result-name"]')?.textContent ===
      name
  )!
const rowText = (name: string): string => rowOf(name).textContent ?? ''
const rowHtml = (name: string): string => rowOf(name).innerHTML
/** The open target's label of a row, by its name. */
const rowLabel = (name: string): string =>
  rowOf(name).querySelector('[role="button"]')!.getAttribute('aria-label')!
/**
 * A pool row's switch, by its label: "Remove <name>" while it is on, "Add
 * <name>" while it is off.
 */
const poolSwitch = (label: string): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(
    'input[role="switch"][aria-label="' + label + '"]'
  )
/** Whether a person's row is on and may be turned off. */
const hasRemove = (name: string): boolean => {
  const on = poolSwitch('Remove ' + name)
  return on != null && on.checked && !on.disabled
}
/** Turns a pool row's switch, by its label, as a press does. */
async function flip(label: string): Promise<void> {
  const node = poolSwitch(label)
  if (node == null) throw Error('Missing switch ' + label)
  await act(async () => {
    node.click()
  })
}
const kindPills = (): number =>
  document.querySelectorAll('[data-testid="search-result-pills"]').length
/** The pool rows' switches. */
const switches = (): number =>
  document.querySelectorAll('[data-testid="pool-row-switch"]').length
/** The red X a SearchResultRow draws for `remove`, which no pool row uses. */
const redXs = (): number =>
  document.querySelectorAll('[data-testid="search-result-remove"]').length
/**
 * Opens a Players or Assessors row: a member row whose label starts with
 * the name, then its number and affiliations.
 */
async function openMember(name: string): Promise<void> {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(n => {
    const label = n.getAttribute('aria-label') ?? ''
    return (
      label === name ||
      label.startsWith(name + ' #') ||
      label.startsWith(name + ', ')
    )
  })
  if (node == null) throw Error('Missing member ' + name)
  await act(async () => {
    node.click()
  })
}
/** `#RRGGBB` as the browser reports a colour. */
const rgb = (hex: string): string =>
  'rgb(' +
  [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ') +
  ')'
/**
 * Save's fill as it shows: the score-coloured Save fades in over the idle
 * one, so it reads the idle face until that has fully faded in, then its
 * own.
 */
const saveFill = (): string => {
  const live = button('Save')
  const shown = Number(getComputedStyle(live.parentElement!).opacity)
  const idle = [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-hidden="true"] [role="button"]'
    )
  ].find(node => node.textContent === 'Save')!
  return getComputedStyle(shown === 1 ? live : idle).backgroundColor
}
/** How far Save's score fill has faded in over the idle one, 0 to 1. */
const saveShown = (): number =>
  Number(getComputedStyle(button('Save').parentElement!).opacity)
const saveEnabled = (): boolean =>
  button('Save').getAttribute('aria-disabled') !== 'true'
const picked = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[aria-selected="true"]')
const selectedRows = (): number =>
  document.querySelectorAll('[aria-selected="true"]').length
const selectedName = (): string | undefined =>
  picked()
    ?.closest('[data-testid="search-result-row"]')
    ?.querySelector('[data-testid="search-result-name"]')?.textContent ??
  undefined
/** A key pressed in the search field. */
async function key(name: string): Promise<KeyboardEvent> {
  const event = new window.KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true
  })
  await act(async () => {
    field().dispatchEvent(event)
  })
  return event
}
/** A prop of the nearest component above a node that was given it. */
function fiberProp<T>(node: Element, name: string): T {
  const path = fiberPath(node)
  for (let at = path.length - 1; at >= 0; at--) {
    const props = path[at].memoizedProps
    if (props?.[name] !== undefined) return props[name] as T
  }
  throw Error('Missing prop ' + name)
}
/**
 * A prop of the outermost component above a node that was given it: the one
 * its screen wrote, not the copies the components inside pass down.
 */
function outerProp<T>(node: Element, name: string): T {
  const props = fiberPath(node).find(
    fiber => fiber.memoizedProps?.[name] !== undefined
  )?.memoizedProps
  if (props == null) throw Error('Missing prop ' + name)
  return props[name] as T
}
/** The column holding both, whose gap separates a field from its button. */
function stackGap(field: string, action: string): string {
  const input = document.querySelector('[aria-label="' + field + '"]')!
  let stack = button(action).parentElement
  while (stack != null && !stack.contains(input)) stack = stack.parentElement
  return getComputedStyle(stack!).gap
}

describe('league assessment management', () => {
  it('downloads the administrator’s filtered results using the selected columns and sort order', async () => {
    const f = setup()
    await f.mount('results')
    await click('Throwing')
    // The sorted body is drawn once the old one has faded out.
    await shownButton('Throwing ascending')
    await click('Throwing ascending')
    // Combined / My ratings is one SegmentedPill.
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="tab"][aria-label="My ratings"]')!
        .click()
    })
    const download = mock.method(
      window.HTMLAnchorElement.prototype,
      'click',
      () => {}
    )
    try {
      // Export CSV draws its share_windows icon ahead of the label.
      const exportButton = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(n => n.textContent?.endsWith('Export CSV') === true)!
      await act(async () => {
        exportButton.click()
      })
      const [league, assessment, query] = f.calls.find(
        ([name]) => name === 'csv'
      )![1]
      expect([league, assessment]).deep.eq(['league', 'sat'])
      expect(query).instanceOf(URLSearchParams)
      const params = query as URLSearchParams
      expect(params.get('format')).eq('csv-json')
      expect(params.get('mine')).eq('1')
      expect(params.get('sort')).eq('rating/arm')
      expect(params.get('descending')).eq('1')
      expect(params.getAll('column')[0]).eq('number')
      expect(params.getAll('column')).includes('rating/arm')
      expect(download.mock.callCount()).eq(1)
    } finally {
      download.mock.restore()
    }
  })

  it('updates a visible player sheet when another assessor saves a reading', async () => {
    const f = setup()
    let current = f.example
    f.api.results = async () => current
    await f.mount('results')
    await click('Assessor ratings for Ted Williams')
    expect(text()).includes('Clean throw')
    current = structuredClone(current)
    current.players[0].observations[0].note = 'Updated field note'
    await pause(4100)
    expect(text()).includes('Updated field note')
    expect(text()).includes('Combined ratings')
  })

  it('polls with the token of the results it draws, keeps them while nothing changed, and reads whole after its own write and on coming back', async () => {
    const f = setup()
    let read = 0
    f.api.results = async () => {
      f.calls.push(['whole', []])
      return { ...structuredClone(f.example), token: `t${++read}` }
    }
    const reads = (): unknown[] =>
      f.calls
        .filter(([op]) => op === 'whole' || op === 'since')
        .map(([op, args]) => args[0] ?? op)
    await f.mount('results')
    expect(reads()).deep.eq(['whole'])
    const table = document.querySelector(
      '[data-testid="assessment-table-scroller"]'
    )!
    const drawn = (): unknown =>
      fiberPath(table).find(fiber => fiber.memoizedProps?.data != null)!
        .memoizedProps!.data
    const first = drawn()
    await pause(4100)
    expect(reads()).deep.eq(['whole', 't1'])
    // The same data: nothing was filtered, sorted or drawn again.
    expect(drawn()).eq(first)
    // A change comes with a token of its own, which the next poll sends.
    f.api.resultsSince = async (_league, _id, token) => {
      f.calls.push(['since', [token]])
      if (token !== 't1') return null
      const next = structuredClone(f.example)
      next.players[0].observations[0].note = 'Updated field note'
      return { ...next, token: 'poll' }
    }
    await pause(4000)
    expect(text()).includes('Updated field note')
    await pause(4000)
    expect(reads()).deep.eq(['whole', 't1', 't1', 'poll'])
    await click('Assessor ratings for Ted Williams')
    await act(async () => {
      nativeProp<(v: boolean) => void>(
        document.querySelector(
          '[aria-label="Included rating for Cal Ripken"]'
        )!,
        'onValueChange'
      )(false)
    })
    expect(reads().slice(4)).deep.eq(['whole'])
    await act(async () => {
      document.dispatchEvent(new window.Event('visibilitychange'))
    })
    expect(reads().slice(4)).deep.eq(['whole', 'whole'])
  }).timeout(30000)

  it('goes on reading whole from a server that sends no token, and drops what it drew when a poll is refused', async () => {
    const f = setup()
    const sent: { token?: string } = {}
    let whole = 0
    f.api.results = async () => {
      whole++
      return { ...f.example, ...sent }
    }
    await f.mount('results')
    sent.token = 'held'
    await pause(4100)
    expect([whole, f.writes('since').length]).deep.eq([2, 0])
    f.api.resultsSince = async () => {
      throw notFound()
    }
    await pause(4000)
    await pause(600)
    expect(whole).eq(2)
    expect(text()).not.contains('Ted Williams')
  }).timeout(20000)

  it('creates and duplicates setup through the administrator forms, a gap between the field and its button', async () => {
    const f = setup()
    await f.mount('overview', 'list')
    await withSecureSource(refusingSource, async () => {
      await click('Create assessment')
    })
    expect(text()).contains(NO_SECURE_SOURCE_MESSAGE)
    expect(document.querySelector('[aria-label="Assessment name"]')).eq(null)
    await click('Create assessment')
    // The line fades out.
    await pause(600)
    expect(text()).not.contains(NO_SECURE_SOURCE_MESSAGE)
    expect(stackGap('Assessment name', 'Create')).eq('16px')
    await changeField('Assessment name', 'Sunday skills')
    // It is the listed season's, which the dialog names and offers no choice of.
    const form = button('Create').closest('[role="dialog"]')
    expect(form?.textContent).contains('Spring')
    expect(form?.textContent).not.contains('Choose a season')
    await click('Create')
    expect(f.writes('create')[0][1]).deep.include({
      name: 'Sunday skills',
      seasonId: 'season'
    })
    expect(f.opens).deep.eq([['new', 'overview']])
    await close!()
    expect((f.writes('create')[0][1] as { id: string }).id).match(uuidAfter(''))
    await f.mount('overview')
    await withSecureSource(refusingSource, async () => {
      await click('Duplicate setup')
    })
    expect(text()).contains(NO_SECURE_SOURCE_MESSAGE)
    expect(document.querySelector('[aria-label="Assessment name"]')).eq(null)
    await click('Duplicate setup')
    await click('Create')
    expect(f.calls.at(-1)?.[1][1]).deep.include({
      name: 'Saturday tryouts copy',
      copyFrom: 'sat',
      // Its own season.
      seasonId: 'season'
    })
  })

  it('lists one season’s assessments under its name, each state in the other’s place', async () => {
    const f = setup()
    let answer: () => void = () => {}
    const list = f.api.list
    f.api.list = async (...args: unknown[]) => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await list(...args)
    }
    await f.mount('overview', 'list')
    expect(text())
      .contains('Player Assessments')
      .contains('Loading assessments')
    expect(text()).not.contains('Create assessment')
    await act(async () => {
      answer()
    })
    await pause(EXIT_MS + 200)
    expect(text()).not.contains('Loading assessments')
    expect(f.writes('list')).deep.eq([['league', { season: 'season' }]])
    const page = text()
    expect(page.indexOf('Player Assessments')).lessThan(page.indexOf('Spring'))
    expect(page.indexOf('Spring')).lessThan(page.indexOf('Saturday tryouts'))
    expect(page).contains('Create assessment')
    // A list is read for no season of its own.
    expect(f.seasons).deep.eq([])
    await close!()
    f.listed.assessments = []
    f.api.list = list
    await f.mount('overview', 'list')
    expect(text()).contains('Spring').contains('No assessments yet.')
  })
  it('says which season the assessment on show is of, once it is read', async () => {
    const f = setup()
    for (const page of ['overview', 'players', 'results'] as const) {
      await f.mount(page)
      expect(f.seasons.splice(0), page).deep.eq(['season'])
      await close!()
    }
    f.api.detail = async () => {
      throw new Error('No signal')
    }
    await f.mount('overview')
    expect(text()).contains('No signal')
    expect(f.seasons).deep.eq([])
  })

  it('shows Players and Assessors rows on the overview in place of the lists and the numbering action', async () => {
    const f = setup()
    await f.mount('overview')
    expect(text()).contains('Players · 2')
    expect(text()).contains('Assessors · 2')
    for (const gone of [
      'Frank Thomas',
      'Ozzie Smith',
      'Automatic numbering',
      'Number unnumbered players',
      'Add players',
      'Add assessors'
    ])
      expect(text()).not.contains(gone)
    await click('Players · 2')
    await click('Assessors · 2')
    expect(f.opens).deep.eq([
      ['sat', 'players'],
      ['sat', 'assessors']
    ])
  })

  it('numbers unnumbered players from the Players screen’s top row and says how many it numbered', async () => {
    const f = setup()
    await f.mount('players')
    const page = text()
    expect(page.indexOf('Number unnumbered players')).lessThan(
      page.indexOf('Ted Williams')
    )
    expect(page).contains('#10')
    expect(page).contains('#2')
    let label = 'Number unnumbered players'
    for (const [count, message] of [
      [3, 'Numbered 3 players'],
      [1, 'Numbered 1 player'],
      [0, 'All players already have numbers.']
    ] as const) {
      f.numbering.numbered = count
      await click(label)
      expect(text()).contains(message)
      label = 'Number unnumbered players, ' + message
    }
    expect(f.writes('number')).deep.eq(Array(3).fill(['league', 'sat', 3]))
    expect(numberedMessage(2)).eq('Numbered 2 players')
    await click('Add players')
    await click('Add players from the season')
    expect(f.opens).deep.eq([
      ['sat', 'playersAdd'],
      ['sat', 'playersSeason']
    ])
  })

  it('adds players of its season at the version it read, and reads it again when somebody changed it first', async () => {
    const f = setup()
    const adds: unknown[][] = []
    let refuse = true
    Object.assign(f.api, {
      addFromSeason: async (...args: unknown[]) => {
        adds.push(args)
        if (refuse) {
          f.example.assessment.version = 9
          throw conflict('This assessment changed. Try again.')
        }
        return { version: 10, added: 1 }
      }
    })
    const asks: unknown[][] = []
    Object.assign(f.client, {
      seasonPlayers: async (...args: unknown[]) => {
        asks.push(args)
        return {
          items: [
            {
              userId: 'hank',
              name: 'Hank Aaron',
              avatarUrl: null,
              teams: [],
              added: true
            }
          ],
          nextCursor: null,
          prevCursor: null,
          anchorId: null,
          counts: null,
          total: 1
        }
      }
    })
    const version = f.example.assessment.version
    await f.mount('playersSeason')
    await pause(300)
    expect(asks[0][0]).eq('season')
    expect(asks[0][1]).deep.include({ forAssessment: 'sat' })
    await act(async () => {
      document
        .querySelector<HTMLElement>('input[aria-label="Add Hank Aaron"]')!
        .click()
    })
    await pause(300)
    await click('Add 1')
    await pause(300)
    expect(text()).contains('This assessment changed. Try again.')
    expect(f.backs).deep.eq([])
    refuse = false
    await click('Add 1')
    await pause()
    const body = { playerIds: ['hank'] }
    expect(adds).deep.eq([
      ['league', 'sat', { version, ...body }],
      ['league', 'sat', { version: 9, ...body }]
    ])
    expect(f.backs).deep.eq(['playersSeason'])
  })

  it('opens a player for the tryout number and birth date, saves each, and removes them only after a red confirmation', async () => {
    const f = setup()
    await f.mount('players')
    await openMember('Frank Thomas')
    expect(text()).contains('Birth date (optional)')
    const number = document.querySelector<HTMLInputElement>(
      '[aria-label="Tryout number"]'
    )!
    expect(number.value).eq('2')
    expect(stackGap('Tryout number', 'Save')).eq('16px')
    expect(nativeProp<boolean>(button('Save'), 'disabled')).eq(true)
    expect(nativeProp<string>(button('Remove player'), 'textColor')).eq(
      getTheme().dangerColor
    )
    await changeField('Tryout number', '4x')
    expect(nativeProp<boolean>(button('Save'), 'disabled')).eq(true)
    await changeField('Tryout number', '42')
    await click('Save')
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', 'frank', false, { version: 3, number: 42 }]
    ])
    expect(f.writes('register')).deep.eq([])
    expect(text()).not.contains('Birth date (optional)')
    // A birth date, then clearing it, each saved to the league registration.
    const month = new Date().toISOString().slice(5, 7)
    const exact = '2015-' + month + '-15'
    await openMember('Frank Thomas')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="registration-birth-date"]')!
        .click()
    })
    await changeField('Year', '2015')
    await click('Choose ' + exact)
    await click('Use date')
    await click('Save')
    f.registration.birthDate = exact
    f.registration.version = 2
    await openMember('Frank Thomas')
    expect(text()).contains(exact)
    await changeField('Tryout number', '')
    await click('Clear birth date')
    await click('Save')
    expect(f.writes('register')).deep.eq([
      ['league', 'frank', { birthDate: exact, version: 1 }],
      ['league', 'frank', { birthDate: null, version: 2 }]
    ])
    expect(f.writes().at(-1)).deep.eq([
      'league',
      'sat',
      'players',
      'frank',
      false,
      { version: 3, number: null }
    ])
    // A rated player: their ratings and notes go with them, once confirmed.
    await openMember('Frank Thomas')
    await click('Remove player')
    expect(text()).contains('Remove Frank Thomas?')
    expect(text()).contains(
      'Their ratings and notes on this assessment will be deleted.'
    )
    expect(nativeProp<string>(button('Remove'), 'color')).eq(
      getTheme().dangerColor
    )
    await click('Remove')
    expect(f.writes().at(-1)).deep.eq([
      'league',
      'sat',
      'players',
      'frank',
      true,
      { version: 3, discardEntries: true }
    ])
    // One with nothing recorded is removed with the plain confirmation.
    for (const o of f.example.players[0].observations) o.versions = {}
    await openMember('Ted Williams')
    await click('Remove player')
    expect(text()).contains('Remove Ted Williams from this assessment?')
    expect(text()).not.contains('will be deleted')
    await click('Remove')
    expect(f.writes().at(-1)).deep.eq([
      'league',
      'sat',
      'players',
      'ted',
      true,
      { version: 3 }
    ])
  })

  it('reports a registration it cannot read or save, and offers the chosen date again over another administrator’s change', async () => {
    const f = setup()
    let version = 1
    let unreadable = true
    const attempts: number[] = []
    f.client.leaguePlayerRegistration = async () => {
      if (unreadable) throw Error('Registration unavailable')
      return { birthDate: version === 1 ? '2015-08-15' : '2015-08-16', version }
    }
    f.client.updateLeaguePlayerRegistration = async (
      _league,
      _player,
      body
    ) => {
      attempts.push(body.version)
      if (attempts.length === 1) throw Error('Registration has changed')
      if (body.version === 1) {
        version = 2
        throw conflict('Registration changed')
      }
      expect(body.birthDate).eq(null)
      return { birthDate: null, version: ++version }
    }
    await f.mount('players')
    await openMember('Frank Thomas')
    expect(text()).includes('Registration unavailable')
    expect(text()).not.includes('Birth date (optional)')
    unreadable = false
    await openMember('Frank Thomas')
    await click('Clear birth date')
    await changeField('Tryout number', '7')
    await click('Save')
    expect(text()).includes('Registration has changed')
    expect(f.writes()).length(1)
    await click('Save')
    expect(text()).includes('2015-08-16')
    expect(text()).includes('Clear birth date')
    expect(attempts).deep.eq([1, 1])
    await click('Apply my change')
    expect(attempts).deep.eq([1, 1, 2])
    // The number was saved once, before the date's first attempt.
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', 'frank', false, { version: 3, number: 7 }]
    ])
    expect(text()).not.includes('Apply my change')
  })

  it('shows the next player’s own number and date when opened while the last one’s dialog still scales away', async () => {
    const f = setup()
    const dates: Record<string, string> = {
      frank: '2014-05-09',
      ted: '2015-08-30'
    }
    f.client.leaguePlayerRegistration = async (_league, userId) => ({
      birthDate: dates[userId],
      version: 1
    })
    await f.mount('players')
    const number = (): string =>
      document.querySelector<HTMLInputElement>('[aria-label="Tryout number"]')!
        .value
    await openMember('Frank Thomas')
    expect(number()).eq('2')
    expect(text()).contains('2014-05-09')
    // Ted is tapped at once, well inside the EXIT_MS that keeps Frank's
    // dialog mounted as it leaves.
    await click('Cancel')
    await openMember('Ted Williams')
    expect(number()).eq('10')
    expect(text()).contains('2015-08-30')
    expect(text()).not.contains('2014-05-09')
    await changeField('Tryout number', '11')
    await click('Save')
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', 'ted', false, { version: 3, number: 11 }]
    ])
    expect(f.writes('register')).deep.eq([])
  })

  it('opens a player whose account is closed for the number and removal, with the birth date unavailable', async () => {
    const f = setup()
    f.client.leaguePlayerRegistration = async () => {
      throw notFound()
    }
    let saved = 0
    f.client.updateLeaguePlayerRegistration = async () => {
      saved++
      return { birthDate: null, version: 1 }
    }
    await f.mount('players')
    await openMember('Frank Thomas')
    expect(text()).not.contains('Not found')
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Tryout number"]')!
        .value
    ).eq('2')
    expect(
      document.querySelector(
        '[data-testid="registration-birth-date-unavailable"]'
      )?.textContent
    ).contains('Birth date unavailable')
    expect(text()).not.contains('Birth date (optional)')
    expect(
      document.querySelector('[data-testid="registration-birth-date"]')
    ).eq(null)
    expect(nativeProp<boolean>(button('Save'), 'disabled')).eq(true)
    // The number saves alone: no registration write, no date sent.
    await changeField('Tryout number', '7')
    await click('Save')
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', 'frank', false, { version: 3, number: 7 }]
    ])
    expect(saved).eq(0)
    expect(text()).not.contains('Birth date unavailable')
    // Remove player is still there.
    await openMember('Frank Thomas')
    await click('Remove player')
    expect(text()).contains('Remove Frank Thomas?')
    await click('Remove')
    expect(f.writes().at(-1)).deep.eq([
      'league',
      'sat',
      'players',
      'frank',
      true,
      { version: 3, discardEntries: true }
    ])
  })

  it('removes an assessor from the Assessors screen only after the red confirmation', async () => {
    const f = setup()
    await f.mount('assessors')
    expect(text()).contains('Cal Ripken')
    await click('Ozzie Smith')
    expect(text()).contains('Remove Ozzie Smith from this assessment?')
    expect(nativeProp<string>(button('Remove'), 'color')).eq(
      getTheme().dangerColor
    )
    await click('Cancel')
    expect(f.writes()).deep.eq([])
    await click('Ozzie Smith')
    await click('Remove')
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'assessors', 'ozzie', true, { version: 3 }]
    ])
    await click('Add assessors')
    expect(f.opens).deep.eq([['sat', 'assessorsAdd']])
  })

  it('shows read-only viewers, and a closed assessment, the lists with no numbering, Add buttons or tap actions', async () => {
    const f = setup()
    f.example.assessment.canAdmin = false
    for (const page of [
      'players',
      'assessors',
      'playersAdd',
      'playersSeason'
    ] as const) {
      await f.mount(page)
      await pause()
      expect(text()).contains(page === 'assessors' ? 'Ozzie Smith' : 'Frank')
      for (const gone of [
        'Number unnumbered players',
        'Add players',
        'Add assessors',
        'Done'
      ])
        expect(text()).not.contains(gone)
      expect(() => button('Frank Thomas')).to.throw()
      expect(() => button('Ozzie Smith')).to.throw()
      await close!()
      close = undefined
    }
    f.example.assessment.canAdmin = true
    f.example.assessment.state = 'closed'
    f.example.assessment.assessors = []
    await f.mount('assessorsAdd')
    expect(text()).contains('No assessors yet.')
    expect(text()).not.contains('Add assessors')
    f.example.assessment.players = []
    await close!()
    await f.mount('players')
    expect(text()).contains('No players yet.')
    expect(text()).not.contains('Number unnumbered players')
  })

  it('renames the assessment and completes it only after a separate confirmation', async () => {
    const f = setup()
    await f.mount('overview')
    await click('Rename assessment')
    const ordinaryCancel = nativeProp<string>(button('Cancel'), 'textColor')
    await changeField('Assessment name', 'Field day')
    await click('Save name')
    await click(FINALIZE)
    expect(text()).contains('Completing this assessment is permanent')
    expect(text()).contains(
      'The player pool, assessor assignments, ratings, readings, notes and inclusion will become read-only. This assessment cannot be reopened.'
    )
    // L6: the confirming action is a small green Button; Cancel is the plain one.
    const confirm = button(FINALIZE)
    expect(nativeProp<string>(confirm, 'color')).eq(getTheme().addActionColor)
    expect(nativeProp<boolean>(confirm, 'small')).eq(true)
    expect(confirm.querySelector('[data-testid="text-width-button-pill"]')).eq(
      null
    )
    expect(nativeProp<string>(button('Cancel'), 'textColor')).eq(ordinaryCancel)
    await click('Cancel')
    expect(f.writes('update')).deep.eq([[{ name: 'Field day', version: 3 }]])
    expect(f.example.assessment.state).eq('open')
    await click(FINALIZE)
    await click(FINALIZE)
    expect(f.writes('update').at(-1)).deep.eq([{ version: 4, state: 'closed' }])
    expect(f.example.assessment.state).eq('closed')
    // The closed assessment's rows collapse away before they are gone.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, EXIT_MS + 30))
    })
    expect(text()).not.contains(FINALIZE)
    expect(text()).not.contains('Start assessments')
    expect(text()).not.contains('Do player assessments')
  })
  it('holds the closure confirmation during a pending request and re-enables cancellation and retry after rejection', async () => {
    const f = setup()
    const update = f.api.update
    let rejectClosure!: (error: Error) => void
    const pending = new Promise<void>((_resolve, reject) => {
      rejectClosure = reject
    })
    let attempts = 0
    f.api.update = async (...args) => {
      if (++attempts === 1) await pending
      else await update(...args)
    }
    await f.mount('overview')
    await click(FINALIZE)
    await click(FINALIZE)
    const cancel = button('Cancel')
    expect(cancel.hasAttribute('disabled')).eq(true)
    await click('Cancel')
    await act(async () => {
      nativeProp<() => void>(cancel, 'onRequestClose')()
    })
    expect(text()).contains('Completing this assessment is permanent')
    expect(attempts).eq(1)
    await act(async () => {
      rejectClosure(Error('Could not confirm closure'))
    })
    expect(text()).contains('Could not confirm closure')
    expect(button('Cancel').hasAttribute('disabled')).eq(false)
    await click('Cancel')
    expect(text()).not.contains('Completing this assessment is permanent')
    await click(FINALIZE)
    await click(FINALIZE)
    expect(attempts).eq(2)
    expect(f.example.assessment.state).eq('closed')
  })
  it('exposes results to a coach and provides entry exclusively for the assigned assessor', async () => {
    const f = setup()
    f.example.assessment.canAdmin = false
    f.example.assessment.assigned = false
    await f.mount('overview')
    expect(text()).not.contains('Add players')
    expect(text()).not.contains('player assessments')
    await click('View assessment results')
    expect(f.opens).deep.eq([['sat', 'results']])
    await close!()
    f.example.assessment.assigned = true
    f.example.assessment.started = false
    f.example.assessment.myRatedPlayerCount = 0
    await f.mount('overview')
    expect(text()).contains('0 of 2 players rated by you')
    await click(DO_ASSESSMENTS)
    expect(f.opens.at(-1)).deep.eq(['sat', 'entry'])
  })

  it('separates the list heading, list and a text-width Create assessment below it by the page gap', async () => {
    const f = setup()
    await f.mount('overview', 'list')
    const create = button('Create assessment')
    const column = columnOf(create, 'Player Assessments')
    // L1: the page's 0.7rem gap between the heading and what the list's fade
    // holds, and inside it between the list and its action.
    const gap = getTheme().rem(0.7) + 'px'
    expect(getComputedStyle(column).gap).eq(gap)
    const body = bodyOf(create)
    expect(getComputedStyle(body).gap).eq(gap)
    expect(body).not.eq(column)
    // L2: a content-width pill after the last row, opening the create dialog.
    expect(
      create.querySelector('[data-testid="text-width-button-pill"]')
    ).not.eq(null)
    const lastRow = button('Saturday tryouts, 2 players · 2 assessors')
    expect(
      lastRow.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.eq(0)
    expect(partsOf(column)).length(2)
    expect(partsOf(body).at(-1)).eq('Create assessment')
    await click('Create assessment')
    expect(document.querySelector('[aria-label="Assessment name"]')).not.eq(
      null
    )
    await close!()
    f.api.list = async () => ({
      season: f.listed.season,
      canAdmin: true,
      assessments: []
    })
    await f.mount('overview', 'list')
    const empty = columnOf(button('Create assessment'), 'Player Assessments')
    // No empty card: the heading, the hint, then the action.
    expect(partsOf(empty)[0]).eq('Player Assessments')
    expect(partsOf(bodyOf(button('Create assessment'))).slice(-2)).deep.eq([
      'No assessments yet.',
      'Create assessment'
    ])
  })

  it('ends the overview with the people card, the assessment rows, then one green action', async () => {
    const f = setup()
    f.example.assessment.myRatedPlayerCount = 1
    await f.mount('overview')
    const page = text()
    // L3: the administrator's card, Players and Assessors, the two rows, the pill.
    const order = [
      'Duplicate setup',
      'Players · 2',
      'Assessors · 2',
      'Do player assessments',
      'View assessment results',
      'Your progress',
      FINALIZE
    ].map(label => page.indexOf(label))
    expect(order.every(at => at >= 0)).eq(true)
    expect([...order].sort((a, b) => a - b)).deep.eq(order)
    // L4: two rows with chevrons; Do player assessments wraps its subtitle.
    const assess = button(DO_ASSESSMENTS)
    expect(assess.textContent).contains('chevron_right')
    expect(nativeProp<number>(assess, 'subtitleNumberOfLines')).eq(2)
    expect(button('View assessment results').textContent).contains(
      'chevron_right'
    )
    await click(DO_ASSESSMENTS)
    await click('View assessment results')
    expect(f.opens).deep.eq([
      ['sat', 'entry'],
      ['sat', 'results']
    ])
    // L6: while open, the green text-width Complete and finalize assessment.
    const finalize = button(FINALIZE)
    expect(
      finalize.querySelector('[data-testid="text-width-button-pill"]')
    ).not.eq(null)
    expect(nativeProp<string>(finalize, 'color')).eq(getTheme().addActionColor)
    // L7: none of the retired actions.
    for (const gone of [
      'Mark completed',
      'Correct my readings',
      'Open assessment',
      'Close assessment',
      'Start player assessments',
      'Continue player assessments'
    ])
      expect(text()).not.contains(gone)
    await close!()
    // Only an assigned assessor while open has Do player assessments.
    for (const [state, assigned] of [
      ['setup', true],
      ['closed', true],
      ['open', false]
    ] as const) {
      f.example.assessment.state = state
      f.example.assessment.assigned = assigned
      await f.mount('overview')
      expect(text()).not.contains('Do player assessments')
      expect(text()).not.contains('Your progress')
      expect(button('View assessment results').textContent).contains(
        'chevron_right'
      )
      if (state === 'closed') {
        expect(text()).not.contains(FINALIZE)
        expect(text()).not.contains('Start assessments')
      }
      for (const gone of ['Mark completed', 'Open assessment'])
        expect(text()).not.contains(gone)
      await close!()
      close = undefined
    }
  })

  it('grows the overview’s rows and hints in and out, fades its green action, and moves its cards with them (Q1, Q32)', async () => {
    const motionName = (one: unknown): string =>
      (one as { constructor: { name: string } }).constructor.name.replace(
        /^_/,
        ''
      )
    const leaf = (label: string): Element =>
      [...document.querySelectorAll('*')].find(
        n => n.childElementCount === 0 && n.textContent === label
      )!
    const info = AccessibilityInfo as {
      isReduceMotionEnabled: () => Promise<boolean>
    }
    const reduced = info.isReduceMotionEnabled
    // With motion on, as a phone without Reduce Motion has it.
    info.isReduceMotionEnabled = async () => false
    try {
      const f = setup()
      f.example.assessment.myRatedPlayerCount = 1
      await f.mount('overview')
      await pause(20)
      // The rows and the progress hint grow open and collapse shut, so the
      // cards below move with their height, never through a scale.
      const progress = [...document.querySelectorAll('*')].find(
        n =>
          n.childElementCount === 0 &&
          (n.textContent ?? '').startsWith('Your progress')
      )!
      for (const [label, node] of [
        ['Do player assessments', leaf('Do player assessments')],
        ['Rename assessment', leaf('Rename assessment')],
        ['progress', progress]
      ] as const)
        expect(fiberProp<boolean>(node, 'open'), label).eq(true)
      // No card moves by a layout transition, which the web draws as a
      // stretch of its contents.
      for (const label of [
        'Duplicate setup',
        'Players · 2',
        'View assessment results'
      ])
        expect(() => fiberProp(leaf(label), 'layout'), label).throws(
          'Missing prop layout'
        )
      // The pill fades in and out in place.
      expect(motionName(fiberProp(leaf(FINALIZE), 'entering'))).eq('FadeIn')
      expect(motionName(fiberProp(leaf(FINALIZE), 'exiting'))).eq('FadeOut')
      // The state hint cross-fades: a new state draws a new one.
      expect(motionName(fiberProp(leaf('Open'), 'entering'))).eq('FadeIn')
      expect(motionName(fiberProp(leaf('Open'), 'exiting'))).eq('FadeOut')
      // The confirmation scales from its centre, and its error line grows in.
      await click(FINALIZE)
      const heading = leaf('Completing this assessment is permanent')
      expect(motionName(fiberProp(heading, 'entering'))).eq('ZoomIn')
      expect(motionName(fiberProp(heading, 'exiting'))).eq('ZoomOut')
      const update = f.api.update
      f.api.update = async () => {
        throw conflict('This has changed. Refresh and try again.')
      }
      await click(FINALIZE)
      await click(FINALIZE)
      // The dialog's own line grows in, and collapses at the next press; it
      // moves nothing by a layout transition.
      const line = document.querySelector(
        '[data-testid="assessment-dialog-error"] [role="alert"]'
      )!
      expect(line.textContent).eq('This has changed. Refresh and try again.')
      expect(fiberProp<boolean>(line, 'open')).eq(true)
      expect(() => fiberProp(line, 'layout')).throws('Missing prop layout')
      let refuse!: (error: Error) => void
      f.api.update = async () => {
        await new Promise((_resolve, reject) => {
          refuse = reject
        })
      }
      await click(FINALIZE)
      expect(fiberProp<boolean>(line, 'open')).eq(false)
      await act(async () => {
        refuse(conflict('This has changed. Refresh and try again.'))
      })
      expect(
        fiberProp<boolean>(
          document.querySelector(
            '[data-testid="assessment-dialog-error"] [role="alert"]'
          )!,
          'open'
        )
      ).eq(true)
      f.api.update = update
      // Cancel takes the body away at once; the modal follows after its exit.
      await click('Cancel')
      expect(text()).not.contains('Completing this assessment is permanent')
    } finally {
      info.isReduceMotionEnabled = reduced
      // Hear the page's own setting again, as every later test expects.
      await close?.()
      close = undefined
      const f = setup()
      await f.mount('overview')
      await pause(20)
    }
  })
  it('starts an assessment only after a confirmation that its ratings lock', async () => {
    const f = setup()
    f.example.assessment.state = 'setup'
    const rubric = f.example.assessment.rubric
    f.example.assessment.rubric = rubric.filter(r => r.type === 'text')
    await f.mount('overview')
    // L5: disabled under the numeric-rating hint.
    expect(text()).contains(
      'Define at least one numeric rating before starting.'
    )
    expect(button('Start assessments').getAttribute('aria-disabled')).eq('true')
    await close!()
    f.example.assessment.rubric = rubric
    await f.mount('overview')
    expect(text()).not.contains('Define at least one numeric rating')
    const start = button('Start assessments')
    expect(
      start.querySelector('[data-testid="text-width-button-pill"]')
    ).not.eq(null)
    expect(nativeProp<string>(start, 'color')).eq(getTheme().addActionColor)
    expect(text()).not.contains(FINALIZE)
    await click('Start assessments')
    expect(text()).contains('Start this assessment?')
    expect(text()).contains(
      "Once it starts, its ratings are locked and can't be changed. Assessors can then rate the chosen players."
    )
    expect(nativeProp<string>(button('Start assessments'), 'color')).eq(
      getTheme().addActionColor
    )
    await click('Cancel')
    expect(text()).not.contains('Start this assessment?')
    expect(f.writes('update')).deep.eq([])
    // A refusal shows on the dialog's error line, and the dialog stays.
    const update = f.api.update
    f.api.update = async () => {
      throw conflict('This has changed. Refresh and try again.')
    }
    await click('Start assessments')
    await click('Start assessments')
    expect(text()).contains('Start this assessment?')
    expect(text()).contains('This has changed. Refresh and try again.')
    f.api.update = update
    await click('Start assessments')
    expect(f.writes('update')).deep.eq([[{ version: 3, state: 'open' }]])
    expect(text()).not.contains('Start this assessment?')
    expect(text()).contains(FINALIZE)
    expect(text()).contains('Do player assessments')
  })
})

describe('adding league players and assessors', () => {
  it('asks the Search engine for league people and lists those already added, with their avatars, lines and switch on, while the field is empty (P1, X1)', async () => {
    const f = setup()
    f.example.assessment.players[0].userId = TED
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    expect(server.frames).length(0)
    expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas'])
    // `people` answered on mount: the rows draw its avatars and lines.
    const peopleAtMount = f.writes('people')
    expect(rowText('Ted Williams')).contains('Red Sox · Guardian of Sam')
    expect(rowHtml('Ted Williams')).contains(AVATAR)
    expect(hasRemove('Ted Williams')).eq(true)
    expect(hasRemove('Frank Thomas')).eq(true)
    expect(kindPills()).eq(0)
    // Each added row's switch is on, in place of a red X.
    expect(switches()).eq(2)
    expect(redXs()).eq(0)
    await searchFor('Search players', 'Hank')
    expect(server.last).deep.include({
      type: 'search',
      text: 'Hank',
      location: null,
      mode: 'people',
      forLeague: 'league',
      leagueRole: 'player'
    })
    await reply(server, [
      person(HANK, 'Hank Aaron', 'Braves'),
      person(TED, 'Ted Williams', 'Red Sox')
    ])
    expect(rowNames()).deep.eq(['Hank Aaron', 'Ted Williams'])
    expect(rowText('Hank Aaron')).contains('Braves')
    // One not yet added has its switch off, labelled to add them.
    expect(hasRemove('Hank Aaron')).eq(false)
    expect(poolSwitch('Add Hank Aaron')!.checked).eq(false)
    expect(hasRemove('Ted Williams')).eq(true)
    expect(switches()).eq(2)
    expect(redXs()).eq(0)
    expect(kindPills()).eq(0)
    // Cancel, then Save, at the header's upper right.
    const save = button('Save')
    const cancel = button('Cancel')
    expect(nativeProp<string>(cancel, 'textColor')).eq(getTheme().dangerColor)
    expect(cancel.parentElement?.contains(save)).eq(true)
    expect(
      cancel.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.eq(0)
    expect(cancel.parentElement?.textContent).contains('Add players')
    for (const gone of [
      'Done',
      'Prior team',
      'Prior division',
      'Division',
      'Review all matching players',
      'Edit player registration',
      'Create player'
    ])
      expect(text()).not.contains(gone)
    // A just-created player is asked for again.
    await click('Create player')
    await fill('First name', 'Hank')
    await fill('Last name', 'Aaron')
    await click('Add to pool')
    expect(server.frames.map(frame => frame.text)).deep.eq(['Hank', 'Hank'])
    // The added people's details were read once, with the page.
    expect(peopleAtMount).deep.eq([['league', 'sat', 'player']])
  })

  it('reads the added people’s pictures and lines beside the assessment, not after it, once', async () => {
    const f = setup()
    let release = (): void => undefined
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const detail = f.api.detail
    f.api.detail = async () => {
      await gate
      return await detail()
    }
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    expect(text()).contains('Loading assessment')
    // Asked with the page, while the assessment is still being read.
    expect(f.writes('people')).deep.eq([['league', 'sat', 'player']])
    await act(async () => {
      release()
    })
    await pause(0)
    expect(rowText('Ted Williams')).contains('Red Sox · Guardian of Sam')
    // PoolSearch took that same read rather than asking again.
    expect(f.writes('people')).length(1)
  })

  it(
    'adds a pressed result, clears the field and keeps focus there, and keeps the person’s row after the field is cleared (P2, X2)',
    steadily(async () => {
      const f = setup()
      f.example.assessment.players[0].userId = TED
      const server = new FakeSearchServer()
      await f.mount('playersAdd', 'sat', server)
      await searchFor('Search players', 'Hank')
      const avatar = 'https://cdn.example.test/hank.png'
      await reply(server, [
        {
          ...person(HANK, 'Hank Aaron', 'Braves · Guardian of Lee'),
          avatarUrl: avatar
        }
      ])
      expect(hasRemove('Hank Aaron')).eq(false)
      expect(poolSwitch('Add Hank Aaron')!.checked).eq(false)
      expect(switches()).eq(1)
      expect(redXs()).eq(0)
      await click('Hank Aaron, Braves · Guardian of Lee')
      expect(field().value).eq('')
      expect(document.activeElement).eq(field())
      // With the field empty, the new person is listed, as found.
      expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas', 'Hank Aaron'])
      expect(rowText('Hank Aaron')).contains('Braves · Guardian of Lee')
      expect(rowHtml('Hank Aaron')).contains(avatar)
      expect(hasRemove('Hank Aaron')).eq(true)
      expect(saveEnabled()).eq(true)
      // Turned off, the switch stages the removal at once, and the row fades
      // out where it is before it leaves the empty field's list and the rows
      // below move up.
      await flip('Remove Hank Aaron')
      expect(saveEnabled()).eq(false)
      expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas', 'Hank Aaron'])
      // The row's fade is the view that holds its card, switch and all.
      const shown = (): number =>
        Number(getComputedStyle(rowOf('Hank Aaron').parentElement!).opacity)
      await pause(40)
      expect(shown()).lessThan(1).greaterThan(0)
      // Locked while it goes.
      expect(poolSwitch('Remove Hank Aaron')!.disabled).eq(true)
      await pause()
      expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas'])
      // Pressing an added row's body keeps it, writes nothing and readies
      // the field: from a search, and with the field empty.
      field().blur()
      await searchFor('Search players', 'Ted')
      await reply(server, [person(TED, 'Ted Williams', 'Red Sox')])
      await click('Ted Williams, Red Sox')
      expect(field().value).eq('')
      expect(document.activeElement).eq(field())
      expect(hasRemove('Ted Williams')).eq(true)
      field().blur()
      await click(rowLabel('Frank Thomas'))
      expect(document.activeElement).eq(field())
      expect(hasRemove('Frank Thomas')).eq(true)
      expect(saveEnabled()).eq(false)
      expect(f.writes()).deep.eq([])
    })
  )

  it(
    'keeps Save grey and disabled until the staged set differs from the saved one (P3)',
    steadily(async () => {
      const f = setup()
      f.example.assessment.players[1].userId = FRANK
      const server = new FakeSearchServer()
      await f.mount('playersAdd', 'sat', server)
      const theme = getTheme()
      expect(saveEnabled()).eq(false)
      expect(saveFill()).eq(rgb(theme.idleActionColor))
      expect(saveShown()).eq(0)
      await searchFor('Search players', 'Hank')
      await reply(server, [person(HANK, 'Hank Aaron')])
      await click('Hank Aaron')
      // Enabled at the press; its fill eases from grey to the score colour.
      expect(saveEnabled()).eq(true)
      await pause(40)
      expect(saveShown()).greaterThan(0).lessThan(1)
      await pause()
      expect(saveShown()).eq(1)
      expect(saveFill()).eq(rgb(theme.scoreActionColor))
      await flip('Remove Hank Aaron')
      expect(saveEnabled()).eq(false)
      await pause(40)
      expect(saveShown()).greaterThan(0).lessThan(1)
      await pause()
      expect(saveShown()).eq(0)
      expect(saveFill()).eq(rgb(theme.idleActionColor))
      // A removal is a change too; added back, it is none.
      await flip('Remove Frank Thomas')
      expect(saveEnabled()).eq(true)
      await searchFor('Search players', 'Frank')
      await reply(server, [person(FRANK, 'Frank Thomas')])
      await click('Frank Thomas')
      expect(saveEnabled()).eq(false)
    })
  )

  it('stages adds and removals across searches and applies them only on Save, one version after another (P4)', async () => {
    const f = setup()
    for (const o of f.example.players[1].observations) o.versions = {}
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await searchFor('Search players', 'Hank')
    await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
    await click('Hank Aaron, Braves')
    await searchFor('Search players', 'Willie')
    await reply(server, [person(WILLIE, 'Willie Mays', 'Giants')])
    await click('Willie Mays, Giants')
    await searchFor('Search players', 'Hank')
    await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
    expect(hasRemove('Hank Aaron')).eq(true)
    await changeField('Search players', '')
    expect(rowNames()).deep.eq([
      'Ted Williams',
      'Frank Thomas',
      'Hank Aaron',
      'Willie Mays'
    ])
    await flip('Remove Frank Thomas')
    expect(f.writes()).deep.eq([])
    await click('Save')
    // The adds are one reviewed enrollment; the removal follows at the
    // version its commit answered.
    expect(f.writes('preview')).deep.eq([
      [matchRow(HANK, 1), matchRow(WILLIE, 2)]
    ])
    expect(f.writes('enroll')).deep.eq([
      [matchDecision(HANK, 1), matchDecision(WILLIE, 2)]
    ])
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', 'frank', true, { version: 4 }]
    ])
    expect(f.backs).deep.eq(['playersAdd'])
  })

  it('writes nothing on Cancel (P4)', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await flip('Remove Ted Williams')
    await click('Cancel')
    expect(f.backs).deep.eq(['playersAdd'])
    expect(f.writes()).deep.eq([])
  })

  it('confirms, in red, on Save before removing players with recorded ratings, and writes nothing when that is cancelled (P5)', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await flip('Remove Ted Williams')
    await click('Save')
    expect(text()).contains('Remove Ted Williams?')
    expect(text()).contains(
      'Their ratings and notes on this assessment will be deleted.'
    )
    expect(nativeProp<string>(button('Remove'), 'color')).eq(
      getTheme().dangerColor
    )
    await click('Cancel')
    expect(text()).not.contains('Remove Ted Williams?')
    expect(f.writes()).deep.eq([])
    expect(f.backs).deep.eq([])
    await flip('Remove Frank Thomas')
    await click('Save')
    expect(text()).contains('Remove 2 rated players?')
    expect(text()).contains(
      'The ratings and notes of Ted Williams and Frank Thomas on this assessment will be deleted.'
    )
    await click('Cancel')
    // Only those it named have their ratings and notes deleted.
    for (const o of f.example.players[1].observations) o.versions = {}
    await click('Save')
    expect(text()).contains('Remove Ted Williams?')
    await click('Remove')
    expect(f.writes()).deep.eq([
      [
        'league',
        'sat',
        'players',
        'ted',
        true,
        { version: 3, discardEntries: true }
      ],
      ['league', 'sat', 'players', 'frank', true, { version: 4 }]
    ])
    expect(f.backs).deep.eq(['playersAdd'])
    // Each Save asked about the removed players alone, not the whole pool.
    expect(f.writes('results')).deep.eq([
      ['ted'],
      ['ted', 'frank'],
      ['ted', 'frank']
    ])
  })

  it('puts a green round Create player button right of the search field, at its height, opening the create dialog (P6)', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    const create = button('Create player')
    expect(create.textContent).not.contains('Create player')
    expect(getComputedStyle(create).height).eq(SEARCH_FIELD_HEIGHT + 'px')
    expect(getComputedStyle(create).width).eq(SEARCH_FIELD_HEIGHT + 'px')
    expect(nativeProp<string>(create, 'color')).eq(getTheme().addActionColor)
    // One row: the field, then the button after it.
    const row = create.parentElement!
    expect(row.contains(field())).eq(true)
    expect(getComputedStyle(row).flexDirection).eq('row')
    expect(
      field().compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.eq(0)
    // No text button below the results.
    expect(
      [...document.querySelectorAll('[role="button"]')].filter(
        node => node.textContent === 'Create player'
      )
    ).length(0)
    await click('Create player')
    expect(document.querySelector('[aria-label="First name"]')).not.eq(null)
  })

  it('adds and removes assessors among sign-in-capable league people, with no create button and no confirmation (P7)', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('assessorsAdd', 'sat', server)
    expect(rowNames()).deep.eq(['Cal Ripken', 'Ozzie Smith'])
    const peopleAtMount = f.writes('people')
    expect(switches()).eq(2)
    expect(redXs()).eq(0)
    expect(text()).contains('Add assessors')
    expect(document.querySelector('[aria-label="Create player"]')).eq(null)
    // The field is the dock's whole element: no row beside it.
    const pool = document.querySelector('[data-testid="pool-search"]')!
    expect(getComputedStyle(pool.parentElement!).flexDirection).not.eq('row')
    expect(kindPills()).eq(0)
    await searchFor('Search assessors', 'Tony')
    expect(server.last).deep.include({
      forLeague: 'league',
      leagueRole: 'assessor'
    })
    await reply(server, [person(TONY, 'Tony Gwynn')])
    expect(kindPills()).eq(0)
    await click('Tony Gwynn')
    await flip('Remove Ozzie Smith')
    await click('Save')
    expect(f.calls.some(([op]) => op === 'results')).eq(false)
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'assessors', TONY, false, { version: 3 }],
      ['league', 'sat', 'assessors', 'ozzie', true, { version: 4 }]
    ])
    // The added assessors' details were read once, with the page.
    expect(peopleAtMount).deep.eq([['league', 'sat', 'assessor']])
  })

  it('warns before leaving with staged changes (P8)', async () => {
    const f = setup()
    f.example.assessment.players[0].userId = TED
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    const leave = (): boolean => {
      const event = new window.Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(leave()).eq(false)
    await flip('Remove Ted Williams')
    expect(leave()).eq(true)
    await searchFor('Search players', 'Ted')
    await reply(server, [person(TED, 'Ted Williams')])
    await click('Ted Williams')
    expect(leave()).eq(false)
  })

  it('keeps the staged changes through a failed Save, refreshes, and applies them on retry', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    const enroll = f.api.enroll
    let fail = true
    f.api.enroll = async (league, id, key, rows) => {
      f.calls.push(['key', [key]])
      if (fail) {
        fail = false
        throw Error('Could not add player')
      }
      return await enroll(league, id, key, rows)
    }
    let loads = 0
    const detail = f.api.detail
    f.api.detail = async () => {
      loads++
      return await detail()
    }
    await f.mount('playersAdd', 'sat', server)
    await searchFor('Search players', 'Hank')
    await reply(server, [person(HANK, 'Hank Aaron')])
    await click('Hank Aaron')
    await withSecureSource(refusingSource, async () => {
      await click('Save')
    })
    expect(text()).contains(NO_SECURE_SOURCE_MESSAGE)
    expect(f.writes('key')).deep.eq([])
    expect(hasRemove('Hank Aaron')).eq(true)
    f.calls.length = 0
    loads = 1
    await click('Save')
    expect(text()).contains('Could not add player')
    expect(loads).eq(2)
    expect(f.backs).deep.eq([])
    expect(hasRemove('Hank Aaron')).eq(true)
    await click('Save')
    // The retry commits the reviewed rows again under the same key, with
    // no second preview.
    expect(f.writes('preview')).deep.eq([[matchRow(HANK, 1)]])
    expect(f.writes('enroll')).deep.eq([[matchDecision(HANK, 1)]])
    const [first, second] = f.writes('key')
    expect(first[0]).match(uuidAfter(''))
    expect(second).deep.eq(first)
    expect(f.writes()).deep.eq([])
    expect(f.backs).deep.eq(['playersAdd'])
  })

  it('adds staged players 50 to one preview and one commit, and removes at the version the last commit answered', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    let committed = 10
    const enroll = f.api.enroll
    f.api.enroll = async (league, id, key, rows) => {
      await enroll(league, id, key, rows)
      return { version: ++committed }
    }
    await f.mount('playersAdd', 'sat', server)
    const added = Array.from({ length: 120 }, (_, at) => ({
      id: 'p' + at,
      name: 'Player ' + at
    }))
    const list = document.querySelector('[data-testid="pool-search-list"]')!
    const onDone = fiberProp<(changes: PoolChanges) => Promise<void>>(
      list,
      'onDone'
    )
    await act(async () => {
      await onDone({
        added,
        removed: [{ id: 'frank', name: 'Frank Thomas' }],
        confirmed: []
      })
    })
    expect(f.writes('preview').map(rows => rows.length)).deep.eq([50, 50, 20])
    expect(f.writes('enroll')).deep.eq(
      [0, 50, 100].map(from =>
        added
          .slice(from, from + 50)
          .map((p, at) => matchDecision(p.id, from + at + 1))
      )
    )
    // No write of its own for each player added.
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', 'frank', true, { version: 13 }]
    ])
  })

  it('asks about at most 100 removed players a read, and names the rated ones from every read', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    const removed: PoolChoice[] = Array.from({ length: 250 }, (_, at) => ({
      id: 'p' + at,
      name: 'Player ' + at
    }))
    removed[0] = { id: 'ted', name: 'Ted Williams' }
    removed[180] = { id: 'frank', name: 'Frank Thomas' }
    const list = document.querySelector('[data-testid="pool-search-list"]')!
    const confirm = fiberProp<
      (removed: PoolChoice[]) => Promise<RemovalWarning | null>
    >(list, 'confirmRemoval')
    let warning: RemovalWarning | null = null
    await act(async () => {
      warning = await confirm(removed)
    })
    const reads = f.writes('results') as string[][]
    expect(reads.map(ids => ids.length)).deep.eq([100, 100, 50])
    expect(reads.flat()).deep.eq(removed.map(p => p.id))
    expect(warning).deep.eq({
      title: 'Remove 2 rated players?',
      message:
        'The ratings and notes of Ted Williams and Frank Thomas on this assessment will be deleted.',
      choices: [removed[0], removed[180]]
    })
  })

  it('says when nothing matches, when the search is refused, when it needs a connection, and when the session ends', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await searchFor('Search players', 'Zzz')
    await reply(server, [])
    expect(text()).contains('Nothing matches.')
    await act(async () => {
      server.refuse('internal', 'Search is unavailable')
    })
    expect(text()).contains('Search is unavailable')
    expect(text()).not.contains('Nothing matches.')
    await act(async () => {
      server.disconnect()
    })
    expect(text()).contains('Search needs a connection.')
    server.online = true
    await pause(1100)
    await act(async () => {
      server.signOut()
    })
    expect(f.refusals).deep.eq(['refused'])
  })

  it('adds from the shared phone keyboard dock, clearing the query and keeping the field', async () => {
    const platform = Platform.OS
    try {
      Platform.OS = 'android'
      const f = setup()
      const server = new FakeSearchServer()
      await f.mount('playersAdd', 'sat', server)
      await searchFor('Search players', 'Hank')
      await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
      expect(
        document.querySelector('[data-testid="search-field-clearance"]')
      ).not.eq(null)
      // The create plus rides in the dock beside the field.
      const dock = document.querySelector('[data-testid="search-dock"]')
      expect(dock?.contains(button('Create player'))).eq(true)
      await click('Hank Aaron, Braves')
      expect(field().value).eq('')
      expect(document.activeElement).eq(field())
      expect(hasRemove('Hank Aaron')).eq(true)
      expect(f.writes()).deep.eq([])
      // No keyboard picking off the web.
      await key('ArrowDown')
      expect(selectedRows()).eq(0)
    } finally {
      Platform.OS = platform
    }
  })

  it('asks the pool route, once typing settles, where the app has no search socket', async () => {
    const f = setup()
    const queries: string[] = []
    const search = f.api.search
    f.api.search = async (league, role, params) => {
      queries.push(params.get('q')!)
      return await search(league, role, params)
    }
    await f.mount('playersAdd')
    await pause()
    expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas', 'Frank Thomas'])
    await changeField('Search players', 'T')
    // The last page stays drawn until the next one lands.
    expect(rowNames()).deep.eq(['Frank Thomas'])
    expect(text()).not.contains('Nothing matches.')
    const listing = rowOf('Frank Thomas')
    await pause(160)
    await changeField('Search players', 'Te')
    await pause(180)
    expect(queries).deep.eq([''])
    await changeField('Search players', 'Ted')
    await pause(540)
    expect(queries).deep.eq(['', 'Ted'])
    expect(rowNames()).deep.eq(['Frank Thomas'])
    // The same person's cell was kept, not mounted again.
    expect(rowOf('Frank Thomas')).eq(listing)
    await click('Show more')
    expect(rowNames()).deep.eq(['Frank Thomas', 'Ted Williams'])
    await click('Frank Thomas, Autumn Academy')
    await click('Save')
    expect(f.writes()).deep.eq([])
    expect(f.writes('preview')).deep.eq([[matchRow('p1', 1)]])
    expect(f.writes('enroll')).deep.eq([[matchDecision('p1', 1)]])
  })

  it('draws each draft team with the Search row and a switch, across pages, locked on for one that may not be removed (X3, X4)', async () => {
    const f = setup()
    const done: PoolChanges[] = []
    let backs = 0
    let page = 0
    f.api.teams = async () =>
      ++page === 1
        ? {
            items: [{ id: 'comets', name: 'Comets', sources: [] }],
            nextCursor: 'comets'
          }
        : {
            items: [{ id: 'foxes', name: 'Foxes', sources: ['Spring'] }],
            nextCursor: null
          }
    close = await mountAssessment(
      <PoolSearch
        client={f.client}
        leagueId="league"
        seasonId="season"
        role="team"
        selected={[{ id: 'comets', name: 'Comets' }]}
        removable={false}
        onBack={() => {
          backs++
        }}
        onDone={async changes => {
          done.push(changes)
        }}
      />
    )
    await pause()
    expect(text()).contains('Add teams')
    await click('Show more')
    expect(rowNames()).deep.eq(['Comets', 'Foxes'])
    expect(kindPills()).eq(0)
    expect(switches()).eq(2)
    expect(redXs()).eq(0)
    expect(text()).not.contains('Added')
    // Already added and not removable: its switch is on and locked, and a
    // press keeps it.
    expect(hasRemove('Comets')).eq(false)
    expect(poolSwitch('Remove Comets')!.checked).eq(true)
    expect(poolSwitch('Remove Comets')!.disabled).eq(true)
    await click('Comets')
    expect(saveEnabled()).eq(false)
    expect(hasRemove('Foxes')).eq(false)
    expect(poolSwitch('Add Foxes')!.checked).eq(false)
    await click('Foxes, Spring')
    // Added here, it may be taken off again.
    expect(hasRemove('Foxes')).eq(true)
    await click('Save')
    expect(done).deep.eq([
      { added: [{ id: 'foxes', name: 'Foxes' }], removed: [], confirmed: [] }
    ])
    expect(backs).eq(1)
  })

  it(
    'keeps the last answer’s rows mounted while the next is asked, and one list as the field empties and fills',
    steadily(async () => {
      const f = setup()
      f.example.assessment.players[0].userId = TED
      const server = new FakeSearchServer()
      await f.mount('playersAdd', 'sat', server)
      const listNode = (): Element | null =>
        document.querySelector('[data-testid="pool-search-list"]')
      const list = listNode()
      const listShown = (): number =>
        Number(getComputedStyle(listNode()!.parentElement!).opacity)
      await searchFor('Search players', 'T')
      await reply(server, [
        person(TED, 'Ted Williams', 'Red Sox'),
        person(TONY, 'Tony Gwynn', 'Padres')
      ])
      // Filling the field swapped the rows in the same list.
      expect(listNode()).eq(list)
      const tony = rowOf('Tony Gwynn')
      await changeField('Search players', 'To')
      // Through the pause and until its answer lands, the last answer's rows
      // stay drawn.
      expect(rowNames()).deep.eq(['Ted Williams', 'Tony Gwynn'])
      expect(text()).not.contains('Nothing matches.')
      await pause(CANDIDATE_DEBOUNCE_MS + 40)
      expect(server.last?.text).eq('To')
      expect(rowNames()).deep.eq(['Ted Williams', 'Tony Gwynn'])
      expect(text()).not.contains('Nothing matches.')
      await reply(server, [person(TONY, 'Tony Gwynn', 'Padres')])
      expect(rowNames()).deep.eq(['Tony Gwynn'])
      // Redrawn in place, not mounted again.
      expect(rowOf('Tony Gwynn')).eq(tony)
      // An add empties the field: the same list draws those added, and the
      // person just added keeps their cell. The list fades in afresh.
      await click('Tony Gwynn, Padres')
      expect(listNode()).eq(list)
      expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas', 'Tony Gwynn'])
      expect(rowOf('Tony Gwynn')).eq(tony)
      await pause(40)
      expect(listShown()).greaterThan(0).lessThan(1)
      await pause()
      expect(listShown()).eq(1)
      // A new search draws no earlier search's rows while it is asked.
      await searchFor('Search players', 'W')
      expect(rowNames()).deep.eq([])
      await reply(server, [person(WILLIE, 'Willie Mays', 'Giants')])
      expect(rowNames()).deep.eq(['Willie Mays'])
    })
  )

  it('makes no row again when typing pauses, until the answer lands', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await searchFor('Search players', 'T')
    await reply(server, [person(TED, 'Ted Williams', 'Red Sox')])
    const made = (): unknown[] => {
      const list = document.querySelector('[data-testid="pool-search-list"]')!
      return [outerProp(list, 'data'), outerProp(list, 'renderItem')]
    }
    const before = made()
    await searchFor('Search players', 'Te')
    expect(server.last?.text).eq('Te')
    expect(made()[0]).eq(before[0])
    expect(made()[1]).eq(before[1])
  })

  it('asks the Search engine once typing pauses for half a second, with the last text typed', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    // The clock is the test's own, so no wall-clock stall can fire the
    // wait early.
    mock.timers.enable({ apis: ['setTimeout'] })
    const tick = async (ms: number): Promise<void> => {
      await act(async () => {
        mock.timers.tick(ms)
        await Promise.resolve()
      })
    }
    try {
      for (const typed of ['H', 'Ha', 'Han', 'Hank']) {
        await changeField('Search players', typed)
        await tick(150)
      }
      // Each keystroke restarted the wait: nothing is asked yet.
      expect(server.frames).length(0)
      // A millisecond short of the pause after the last keystroke, still
      // nothing; at the pause, one ask.
      await tick(CANDIDATE_DEBOUNCE_MS - 150 - 1)
      expect(server.frames).length(0)
      await tick(1)
      expect(server.frames.map(frame => frame.text)).deep.eq(['Hank'])
      await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
      expect(rowNames()).deep.eq(['Hank Aaron'])
      // Held still, the field asks nothing more.
      await tick(CANDIDATE_DEBOUNCE_MS * 2)
      expect(server.frames).length(1)
    } finally {
      mock.timers.reset()
    }
  })

  it('lists those added the moment the field is cleared, asking nothing', async () => {
    const f = setup()
    f.example.assessment.players[0].userId = TED
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await searchFor('Search players', 'Hank')
    await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
    expect(rowNames()).deep.eq(['Hank Aaron'])
    await changeField('Search players', '')
    expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas'])
    await pause(CANDIDATE_DEBOUNCE_MS + 40)
    expect(server.frames.map(frame => frame.text)).deep.eq(['Hank'])
    expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas'])
    // Typed again, the text is asked afresh once it pauses, and no earlier
    // search's rows are drawn until the answer lands.
    await changeField('Search players', 'Hank')
    expect(server.frames).length(1)
    expect(rowNames()).deep.eq([])
    await pause(CANDIDATE_DEBOUNCE_MS + 40)
    expect(server.frames.map(frame => frame.text)).deep.eq(['Hank', 'Hank'])
    await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
    expect(rowNames()).deep.eq(['Hank Aaron'])
  })

  it('redraws only the rows a keyboard pick or a switch changes', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    // A row's press handler is made as it draws: the same one means the
    // row was not drawn again.
    const handler = (name: string): unknown => fiberProp(rowOf(name), 'onAdd')
    const names = ['Hank Aaron', 'Willie Mays', 'Tony Gwynn']
    await searchFor('Search players', 'a')
    await reply(server, [
      person(HANK, 'Hank Aaron', 'Braves'),
      person(WILLIE, 'Willie Mays', 'Giants'),
      person(TONY, 'Tony Gwynn', 'Padres')
    ])
    const first = names.map(handler)
    await key('ArrowDown')
    expect(selectedName()).eq('Hank Aaron')
    const second = names.map(handler)
    expect(second[0]).not.eq(first[0])
    expect(second[1]).eq(first[1])
    expect(second[2]).eq(first[2])
    await key('ArrowDown')
    expect(selectedName()).eq('Willie Mays')
    const third = names.map(handler)
    expect(third[0]).not.eq(second[0])
    expect(third[1]).not.eq(second[1])
    expect(third[2]).eq(second[2])
    // With the field empty, a switch turned off redraws the row it fades,
    // alone.
    await changeField('Search players', '')
    const ted = handler('Ted Williams')
    const frank = handler('Frank Thomas')
    await flip('Remove Frank Thomas')
    expect(handler('Ted Williams')).eq(ted)
    expect(handler('Frank Thomas')).not.eq(frank)
  })

  it('keeps the list’s row renderer through a render that changes no row', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    const selected = [
      { id: 'p0', name: 'Player 0' },
      { id: 'p1', name: 'Player 1' }
    ]
    let rerender: () => void = () => {}
    function Host(): React.ReactElement {
      const [, setCount] = React.useState(0)
      rerender = () => {
        setCount(count => count + 1)
      }
      return (
        <SearchSocketFactoryContext.Provider value={server.factory}>
          <PoolSearch
            client={f.client}
            leagueId="league"
            role="player"
            selected={selected}
            onBack={() => {}}
            onDone={async () => {}}
          />
        </SearchSocketFactoryContext.Provider>
      )
    }
    close = await mountAssessment(<Host />)
    await pause(0)
    // The one PoolSearch hands its list, not the copies the list passes on.
    const renderItem = (): unknown =>
      outerProp(
        document.querySelector('[data-testid="pool-search-list"]')!,
        'renderItem'
      )
    const first = renderItem()
    // Each render records the rows it drew as seen; that alone changes no
    // row, so every mounted cell keeps its render.
    await act(async () => {
      rerender()
    })
    await act(async () => {
      rerender()
    })
    expect(renderItem()).eq(first)
    // A switch turned off changes a row, and with it the renderer.
    await flip('Remove Player 1')
    expect(renderItem()).not.eq(first)
  })

  it('opens no search socket on Add teams, which asks the pool route', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    close = await mountAssessment(
      <SearchSocketFactoryContext.Provider value={server.factory}>
        <PoolSearch
          client={f.client}
          leagueId="league"
          seasonId="season"
          role="team"
          selected={[]}
          onBack={() => {}}
          onDone={async () => {}}
        />
      </SearchSocketFactoryContext.Provider>
    )
    await pause()
    expect(server.made).length(0)
    expect(rowNames()).deep.eq(['Comets'])
  })

  it('virtualizes the list, and reads the added rows’ details once, keeping the names when it fails (P9)', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    const selected = Array.from({ length: 300 }, (_, at) => ({
      id: 'p' + at,
      name: 'Player ' + at
    }))
    let reads = 0
    let fail = false
    let rerender: () => void = () => {}
    function Host(): React.ReactElement {
      const [, setCount] = React.useState(0)
      rerender = () => {
        setCount(count => count + 1)
      }
      return (
        <SearchSocketFactoryContext.Provider value={server.factory}>
          <PoolSearch
            client={f.client}
            leagueId="league"
            role="player"
            selected={selected}
            // A new function each render, as the screens pass it.
            details={async () => {
              reads++
              if (fail) throw Error('No details')
              return new Map([
                ['p0', { avatarUrl: AVATAR, associations: 'Comets · Spring' }]
              ])
            }}
            onBack={() => {}}
            onDone={async () => {
              f.calls.push(['done', []])
            }}
          />
        </SearchSocketFactoryContext.Provider>
      )
    }
    close = await mountAssessment(<Host />)
    await pause(0)
    const list = document.querySelector('[data-testid="pool-search-list"]')!
    expect(fiberProp(list, 'initialNumToRender')).eq(12)
    expect(fiberProp(list, 'windowSize')).eq(5)
    const separator = fiberProp<ListGap>(list, 'ItemSeparatorComponent')
    expect(separator.size(getTheme())).eq(getTheme().spaceSmRem)
    expect(
      document.querySelectorAll('[data-testid="list-gap"]').length
    ).greaterThan(0)
    // No wrapping view lays the rows out with a gap.
    const first = document.querySelector('[data-testid="search-result-row"]')!
    expect(getComputedStyle(first.parentElement!).gap).not.eq(
      getTheme().rem(getTheme().spaceSmRem) + 'px'
    )
    await pause(300)
    const mounted = document.querySelectorAll(
      '[data-testid="search-result-row"]'
    ).length
    expect(mounted).greaterThan(0)
    expect(mounted).lessThan(300)
    expect(rowText('Player 0')).contains('Comets · Spring')
    expect(rowHtml('Player 0')).contains(AVATAR)
    expect(reads).eq(1)
    await act(async () => {
      rerender()
    })
    await flip('Remove Player 1')
    await pause(0)
    expect(reads).eq(1)
    await close?.()
    close = undefined
    // When it fails, the rows keep their names and Save still works.
    fail = true
    close = await mountAssessment(<Host />)
    await pause(0)
    expect(reads).eq(2)
    expect(rowNames().slice(0, 2)).deep.eq(['Player 0', 'Player 1'])
    expect(rowText('Player 0')).not.contains('Comets')
    await flip('Remove Player 0')
    await click('Save')
    expect(f.calls.filter(([op]) => op === 'done')).length(1)
  })

  it('picks a result with the arrow keys on the web, and adds it with Enter, keeping the field focused (K1–K5)', async () => {
    const f = setup()
    f.example.assessment.players[0].userId = TED
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await searchFor('Search players', 'a')
    await reply(server, [
      person(HANK, 'Hank Aaron', 'Braves'),
      person(WILLIE, 'Willie Mays', 'Giants'),
      person(TED, 'Ted Williams', 'Red Sox')
    ])
    expect(selectedRows()).eq(0)
    // K1: down picks the first, then the next, and stops at the last.
    expect((await key('ArrowDown')).defaultPrevented).eq(true)
    expect(selectedName()).eq('Hank Aaron')
    const fill = getComputedStyle(picked()!).backgroundColor
    expect(fill).not.eq('')
    await key('ArrowDown')
    expect(selectedName()).eq('Willie Mays')
    await key('ArrowDown')
    await key('ArrowDown')
    expect(selectedName()).eq('Ted Williams')
    // Up walks back to none.
    for (const name of ['Willie Mays', 'Hank Aaron']) {
      await key('ArrowUp')
      expect(selectedName()).eq(name)
    }
    await key('ArrowUp')
    expect(selectedRows()).eq(0)
    await key('ArrowUp')
    expect(selectedRows()).eq(0)
    // K3: Enter with nothing picked does nothing else.
    expect((await key('Enter')).defaultPrevented).eq(true)
    expect(field().value).eq('a')
    expect(saveEnabled()).eq(false)
    // K4: typing clears the pick.
    await key('ArrowDown')
    expect(selectedRows()).eq(1)
    await searchFor('Search players', 'Ha')
    expect(selectedRows()).eq(0)
    await reply(server, [
      person(HANK, 'Hank Aaron', 'Braves'),
      person(WILLIE, 'Willie Mays', 'Giants')
    ])
    // K2: Enter stages the pick, clears the field and the pick, and keeps
    // the field focused.
    await key('ArrowDown')
    field().focus()
    let blurs = 0
    const blur = field().blur.bind(field())
    field().blur = () => {
      blurs++
      blur()
    }
    const enter = await key('Enter')
    expect(enter.defaultPrevented).eq(true)
    expect(blurs).eq(0)
    expect(field().value).eq('')
    expect(selectedRows()).eq(0)
    expect(document.activeElement).eq(field())
    expect(hasRemove('Hank Aaron')).eq(true)
    expect(saveEnabled()).eq(true)
    // K5: one already added, picked and entered, stays added.
    await searchFor('Search players', 'Ted')
    await reply(server, [person(TED, 'Ted Williams', 'Red Sox')])
    await key('ArrowDown')
    await key('Enter')
    expect(field().value).eq('')
    expect(hasRemove('Ted Williams')).eq(true)
    await click('Save')
    expect(f.writes('enroll')).deep.eq([[matchDecision(HANK, 1)]])
    expect(f.writes()).deep.eq([])
  })

  it('creates a player with an explicitly chosen birth date and omits a cleared date', async () => {
    const f = setup()
    await f.mount('playersAdd')
    const idClick = async (id: string): Promise<void> => {
      const row = document.querySelector<HTMLElement>(
        '[data-testid="' + id + '"]'
      )
      expect(row, id).not.eq(null)
      await act(async () => {
        row!.click()
      })
    }
    const month = new Date().toISOString().slice(5, 7)
    for (const clear of [false, true]) {
      await click('Create player')
      await fill('First name', 'Ted')
      await fill('Last name', 'Williams')
      await idClick('registration-birth-date')
      await click('Cancel date picker')
      await idClick('registration-birth-date')
      await changeField('Year', '2099')
      await click('Choose 2099-' + month + '-15')
      await click('Use date')
      expect(text()).includes('Choose a birth date on or before today.')
      await idClick('registration-birth-date')
      await changeField('Year', '2015')
      const exact = '2015-' + month + '-15'
      await click('Choose ' + exact)
      await click('Use date')
      if (clear) await idClick('registration-birth-date-clear')
      await click('Add to pool')
      const payload = f.calls
        .filter(([op]) => op === 'enroll')
        .at(-1)![1][0] as Record<string, unknown>
      expect(payload.firstName).eq('Ted')
      if (clear) expect(payload).not.have.property('birthDate')
      else expect(payload.birthDate).eq(exact)
    }
  })
  it('retains the manual creation identity through a retry and starts a new one when reopened', async () => {
    const f = setup()
    const ids: string[] = []
    close = await mountAssessment(
      <PoolSearch
        client={f.client}
        leagueId="league"
        role="player"
        selected={[]}
        onBack={() => {}}
        onDone={async () => {}}
        onCreate={async (name, id) => {
          expect(name).deep.eq({ firstName: 'Ted', lastName: 'Williams' })
          ids.push(id)
          if (ids.length === 1) throw Error('Connection interrupted')
        }}
      />
    )
    await withSecureSource(refusingSource, async () => {
      await click('Create player')
    })
    expect(text()).contains(NO_SECURE_SOURCE_MESSAGE)
    expect(document.querySelector('[aria-label="First name"]')).eq(null)
    for (const first of [true, false]) {
      await click('Create player')
      await pause(600)
      expect(text()).not.contains(NO_SECURE_SOURCE_MESSAGE)
      await fill('First name', 'Ted')
      await fill('Last name', 'Williams')
      await click('Add to pool')
      if (first) {
        expect(text()).contains('Connection interrupted')
        await click('Add to pool')
      }
    }
    expect(ids[0]).match(uuidAfter(''))
    expect(ids[1]).eq(ids[0])
    expect(ids[2]).not.eq(ids[0])
    await click('Create player')
    await click('Cancel')
    await click('Create player')
    await act(async () => {
      nativeProp<() => void>(button('Add to pool'), 'onRequestClose')()
    })
    expect(document.querySelector('[aria-label="First name"]')).eq(null)
    expect(ids).length(3)
  })

  it('opens each new creation with an empty form, and keeps the typed form through a retry', async () => {
    const f = setup()
    let failures = 1
    close = await mountAssessment(
      <PoolSearch
        client={f.client}
        leagueId="league"
        role="player"
        selected={[]}
        onBack={() => {}}
        onDone={async () => {}}
        onCreate={async () => {
          if (failures-- > 0) throw Error('Connection interrupted')
        }}
      />
    )
    const value = (label: string): string =>
      document.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!
        .value
    await click('Create player')
    await fill('First name', 'Ted')
    await fill('Last name', 'Williams')
    await click('Add to pool')
    expect(text()).contains('Connection interrupted')
    // The retry is the same creation: what was typed stays.
    expect([value('First name'), value('Last name')]).deep.eq([
      'Ted',
      'Williams'
    ])
    await click('Add to pool')
    await pause()
    // The next creation starts empty, after a success and after Cancel.
    await click('Create player')
    expect([value('First name'), value('Last name')]).deep.eq(['', ''])
    await fill('First name', 'Hank')
    await click('Cancel')
    await pause()
    await click('Create player')
    expect(value('First name')).eq('')
  })
})

describe('reviewed enrollment in the league player pool', () => {
  for (const createDistinct of [false, true]) {
    it(
      'reviews an eligible same-name identity before ' +
        (createDistinct ? 'creating another' : 'selecting the existing player'),
      async () => {
        const f = setup()
        f.api.preview = async (_league, _id, rows) => ({
          rows: rows.map(row => ({
            ...row,
            review: row.rowKey,
            matches: [
              {
                userId: 'other',
                name: 'Ted W',
                enrolled: true,
                number: 24,
                sources: ['Foxes']
              },
              {
                userId: 'existing',
                name: 'Ted W',
                enrolled: true,
                number: 17,
                sources: ['Comets']
              },
              {
                userId: 'unclear-a',
                name: 'Ted W',
                enrolled: false,
                number: null
              },
              {
                userId: 'unclear-b',
                name: 'Ted W',
                enrolled: false,
                number: null
              }
            ]
          }))
        })
        await f.mount('playersAdd')
        await click('Create player')
        await fill('First name', 'Ted')
        await fill('Last name', 'Williams')
        await click('Add to pool')
        expect(text()).contains('Choose the player to enroll')
        expect(text()).contains('Already enrolled')
        expect(text()).contains('Find by team or division')
        expect(() => button('Ted W, Existing player')).to.throw()
        expect(f.calls.filter(c => c[0] === 'enroll')).length(0)
        await click(
          createDistinct
            ? 'Create a different player'
            : 'Ted W, Already enrolled · #17 · Comets'
        )
        const decision = f.calls.find(([name]) => name === 'enroll')?.[1][0]
        expect(decision).includes(
          createDistinct
            ? { action: 'create' }
            : { action: 'match', userId: 'existing' }
        )
      }
    )
  }
  it('asks again before replaying an unacknowledged match after dismissing its review', async () => {
    const f = setup()
    f.api.preview = async (_league, _id, rows) => ({
      rows: rows.map(row => ({
        ...row,
        review: row.rowKey,
        matches: [
          { userId: 'existing', name: 'Ted W', enrolled: false, number: null }
        ]
      }))
    })
    const keys: string[] = []
    const enroll = f.api.enroll
    f.api.enroll = async (league, id, key, rows) => {
      keys.push(key)
      if (keys.length === 1) throw new Error('Response lost')
      return await enroll(league, id, key, rows)
    }
    const open = async (): Promise<void> => {
      await click('Create player')
      await fill('First name', 'Ted')
      await fill('Last name', 'Williams')
      await click('Add to pool')
    }
    await f.mount('playersAdd')
    await open()
    await click('Ted W, Existing player')
    expect(text()).contains('Response lost')
    await click('Cancel')
    await open()
    expect(keys).length(1)
    await click('Ted W, Existing player')
    expect(keys).deep.eq([keys[0], keys[0]])
  })
  it('removes the old results and open player sheet when a returning viewer has lost access', async () => {
    const f = setup()
    let show: (value: boolean) => void = () => {}
    function Scene(): React.ReactElement {
      const [visible, setVisible] = React.useState(true)
      show = setVisible
      return (
        <SceneShownProvider value={visible}>
          <LeagueAssessmentsScreen
            client={f.client}
            leagueId="league"
            recordId="sat"
            userId="cal"
            page="results"
            onOpen={() => {}}
            onBack={() => {}}
          />
        </SceneShownProvider>
      )
    }
    close = await mountAssessment(<Scene />)
    await click('Assessor ratings for Ted Williams')
    expect(text()).contains('Clean throw')
    await act(async () => {
      show(false)
    })
    f.api.results = async () => {
      throw forbidden('Access removed')
    }
    await act(async () => {
      show(true)
    })
    expect(text()).contains('Access removed')
    // What it showed fades out, and is then gone.
    await pause(600)
    expect(text()).not.contains('Ted Williams')
    expect(text()).not.contains('Clean throw')
  })
  it('creates a player from the shared form and retries a lost enrollment with the same key', async () => {
    const f = setup()
    await f.mount('playersAdd')
    const keys: string[] = []
    const enroll = f.api.enroll
    f.api.enroll = async (league, id, key, rows) => {
      keys.push(key)
      if (keys.length === 1) throw Error('Response lost')
      return await enroll(league, id, key, rows)
    }
    await click('Create player')
    await fill('First name', 'Roberto')
    await fill('Last name', 'Clemente')
    await click('Add to pool')
    expect(text()).contains('Response lost')
    await click('Add to pool')
    expect(keys).length(2)
    expect(keys[0]).eq(keys[1])
    expect(f.calls.filter(([name]) => name === 'preview')).length(1)
    expect(f.calls.find(([name]) => name === 'enroll')?.[1][0]).deep.include({
      firstName: 'Roberto',
      lastName: 'Clemente',
      action: 'create'
    })
  })
})

describe('league assessment actions and recovery', () => {
  it('refreshes a failed league-day request and opens the day after validating and saving its definitions', async () => {
    const f = setup()
    const original = f.api.detail
    f.example.assessment.state = 'setup'
    let down = true
    f.api.detail = async () => {
      if (down) {
        down = false
        throw Error('Temporarily offline')
      }
      return await original()
    }
    await f.mount('overview')
    expect(text()).contains('Temporarily offline')
    await click('Refresh')
    await click('Start assessments')
    await click('Start assessments')
    expect(f.example.assessment.state).eq('open')
    await close!()
    // Ratings save directly from Define ratings while still in setup.
    f.example.assessment.state = 'setup'
    await f.mount('rubric')
    await click('Save ratings')
    expect(f.calls.at(-1)?.[0]).eq('rubric')
  })
  /** The node drawn with `testID`, or null. */
  const drawn = (testID: string): HTMLElement | null =>
    document.querySelector(`[data-testid="${testID}"]`)
  it('collapses a removed person’s row, and the last one’s card for the line saying there is none', async () => {
    const f = setup()
    const detail = f.example.assessment
    f.api.detail = async () => structuredClone(detail)
    detail.assessors = detail.assessors.slice(0, 1)
    const [{ name }] = detail.assessors
    f.api.participant = async () => {
      detail.assessors = []
      return { version: ++detail.version }
    }
    await f.mount('assessors')
    expect(drawn('assessment-people-rows')?.textContent).contains(name)
    expect(drawn('assessment-people-none')).eq(null)
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(n => n.getAttribute('aria-label')?.startsWith(name) === true)!
        .click()
    })
    await click('Remove')
    // The card is still drawn with its row as it collapses; then it is gone.
    expect(drawn('assessment-people-rows')?.textContent).contains(name)
    expect(text()).contains('No assessors yet.')
    await pause(EXIT_MS + 150)
    expect(drawn('assessment-people')).eq(null)
  })
  it('cross-fades the players’ card once to their pictures and lines, and to their numbers with the row’s message', async () => {
    const f = setup()
    await f.mount('players')
    await pause(400)
    expect(drawn('assessment-people')?.textContent).contains(
      'Red Sox · Guardian of Sam'
    )
    const layers = (): number =>
      drawn('assessment-people')!.querySelectorAll(
        '[data-testid="assessment-people-rows"]'
      ).length
    expect(layers()).eq(1)
    await click('Number unnumbered players')
    // Two layers while the old rows fade out over the new.
    expect(layers()).eq(2)
    await pause(400)
    expect(layers()).eq(1)
    expect(text()).contains(numberedMessage(3))
  })
  it('reads the pictures and lines once beside the assessment, and again only for somebody new, whose row is drawn with them', async () => {
    const f = setup()
    const detail = f.example.assessment
    f.api.detail = async () => structuredClone(detail)
    f.api.people = async (league: string, id: string, role: string) => {
      f.calls.push(['people', [league, id, role]])
      return {
        people: detail.players.map(p => ({
          userId: p.userId,
          avatarUrl: AVATAR,
          associations: 'Line of ' + p.name
        }))
      }
    }
    await f.mount('players')
    await pause()
    expect(text()).contains('Line of Frank Thomas')
    expect(f.writes('people')).length(1)
    // Numbering, and a removal, move the version and bring nobody.
    const number = async (): Promise<void> => {
      await act(async () => {
        ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
          .find(n => n.textContent?.startsWith('Number unnumbered') === true)!
          .click()
      })
      await pause(400)
    }
    await number()
    detail.players = detail.players.filter(p => p.userId !== 'frank')
    detail.version++
    await number()
    expect(text()).not.contains('Frank Thomas')
    expect(f.writes('people')).length(1)
    detail.players = [
      ...detail.players,
      { ...detail.players[0], userId: 'babe', name: 'Babe Ruth', number: 3 }
    ]
    detail.version++
    await number()
    expect(text()).contains('Babe Ruth #3')
    expect(text()).contains('Line of Babe Ruth')
    expect(f.writes('people')).length(2)
  })
  it('draws the names alone when the pictures cannot be read, or are slow, and cross-fades to them once they come', async () => {
    const f = setup()
    f.api.people = async () => {
      throw Error('No pictures')
    }
    await f.mount('players')
    await pause()
    expect(text()).contains('Frank Thomas #2')
    await close!()
    close = undefined
    const slow = setup()
    let answer: (() => void) | undefined
    const read = slow.api.people
    slow.api.people = async (...asked) => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await read(...asked)
    }
    await slow.mount('players')
    await pause()
    // Meanwhile the page and its first row are up.
    expect(text()).contains('Number unnumbered players')
    expect(text()).not.contains('Frank Thomas')
    await pause(1100)
    expect(text()).contains('Frank Thomas #2')
    expect(text()).not.contains('Red Sox')
    await act(async () => {
      answer!()
    })
    await pause(400)
    expect(text()).contains('Red Sox · Guardian of Sam')
  })
  it('draws only the rows near the screen of a long list, the rest as blanks as high as they are, and follows the page as it scrolls', async () => {
    const f = setup()
    const detail = f.example.assessment
    detail.players = Array.from({ length: 300 }, (_, at) => ({
      ...detail.players[0],
      userId: 'p' + at,
      name: 'Player ' + at,
      number: at
    }))
    await f.mount('players')
    await pause(400)
    const rows = (): string[] =>
      [
        ...drawn('assessment-people-rows')!.querySelectorAll<HTMLElement>(
          '[role="button"]'
        )
      ]
        .map(n => (n.getAttribute('aria-label') ?? '').split(',')[0])
        .filter(label => label.startsWith('Player '))
    const first = rows()
    expect(first[0]).eq('Player 0 #0')
    expect(first.length).within(10, 60)
    expect(drawn('assessment-people-rows')!.children.length).gte(300)
    let scroller = drawn('assessment-people')!.parentElement!
    while (nativeProp(scroller, 'onScroll') == null)
      scroller = scroller.parentElement!
    const scroll = async (y: number): Promise<void> => {
      await act(async () => {
        nativeProp<(event: unknown) => void>(
          scroller,
          'onScroll'
        )({
          nativeEvent: { contentOffset: { x: 0, y } }
        })
      })
    }
    await scroll(6000)
    const middle = rows()
    expect(middle).not.include('Player 0 #0')
    expect(middle.length).within(10, 70)
    const at = Number(middle[0].split('#')[1])
    // About 100 rows of 60 points down, less a screen to spare.
    expect(at).within(60, 100)
    await scroll(0)
    expect(rows()).deep.eq(first)
  })
  /** The Players or Assessors page, covered and shown again as `show` says. */
  const covered = async (
    f: ReturnType<typeof setup>,
    page: AssessmentPage
  ): Promise<(shown: boolean) => Promise<void>> => {
    let show: (value: boolean) => void = () => {}
    function Scene(): React.ReactElement {
      const [visible, setVisible] = React.useState(true)
      show = setVisible
      return (
        <SceneShownProvider value={visible}>
          <LeagueAssessmentsScreen
            client={f.client}
            leagueId="league"
            recordId="sat"
            userId="cal"
            page={page}
            onOpen={() => {}}
            onBack={() => {}}
          />
        </SceneShownProvider>
      )
    }
    close = await mountAssessment(<Scene />)
    return async shown => {
      await act(async () => {
        show(shown)
      })
    }
  }
  /** `count` players, `Player 0 #0` on. */
  const playersOf = (
    f: ReturnType<typeof setup>,
    count: number
  ): AssessmentDetail['players'] => {
    const [like] = fieldExample().assessment.players
    const players = Array.from({ length: count }, (_, at) => ({
      ...like,
      userId: 'p' + at,
      name: 'Player ' + at,
      number: at
    }))
    f.example.assessment.players = players
    return players
  }
  /** The players' rows drawn, not left blank, in the topmost card. */
  const playerRows = (): string[] =>
    [
      ...(document
        .querySelectorAll('[data-testid="assessment-people-rows"]')
        [
          document.querySelectorAll('[data-testid="assessment-people-rows"]')
            .length - 1
        ]?.querySelectorAll<HTMLElement>('[role="button"]') ?? [])
    ]
      .map(n => (n.getAttribute('aria-label') ?? '').split(',')[0])
      .filter(label => label.startsWith('Player '))
  const scrollPeople = async (y: number): Promise<void> => {
    let scroller = drawn('assessment-people')!.parentElement!
    while (nativeProp(scroller, 'onScroll') == null)
      scroller = scroller.parentElement!
    await act(async () => {
      nativeProp<(event: unknown) => void>(
        scroller,
        'onScroll'
      )({
        nativeEvent: { contentOffset: { x: 0, y } }
      })
    })
  }
  it('draws the people added to an empty list, and to a short one, with no scroll', async () => {
    const f = setup()
    f.api.detail = async () => structuredClone(f.example.assessment)
    playersOf(f, 0)
    const show = await covered(f, 'players')
    await pause(400)
    expect(text()).contains('No players yet.')
    for (const count of [3, 60]) {
      // Add players opens over the page, saves, and goes.
      await show(false)
      playersOf(f, count)
      await show(true)
      await pause(400)
      const rows = playerRows()
      expect(rows.slice(0, 3)).deep.eq([
        'Player 0 #0',
        'Player 1 #1',
        'Player 2 #2'
      ])
      // The whole list, or past the end of the screen.
      expect(rows.length, count + ' players').gte(Math.min(count, 20))
    }
  })
  it('draws the first assessor added to an empty list', async () => {
    const f = setup()
    const detail = f.example.assessment
    f.api.detail = async () => structuredClone(detail)
    const { assessors } = detail
    detail.assessors = []
    const show = await covered(f, 'assessors')
    await pause()
    await show(false)
    detail.assessors = assessors.slice(0, 1)
    await show(true)
    await pause(400)
    expect(
      drawn('assessment-people-rows')!.querySelector('[role="button"]')
        ?.textContent
    ).contains(assessors[0].name)
  })
  it('draws more rows as the window grows taller, and those in view when people go while it is scrolled down', async () => {
    let restore = fakeWindowSize({ width: 390, height: 600 })
    try {
      const f = setup()
      f.api.detail = async () => structuredClone(f.example.assessment)
      playersOf(f, 300)
      const show = await covered(f, 'players')
      await pause(400)
      const short = playerRows().length
      restore()
      restore = fakeWindowSize({ width: 390, height: 2400 })
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
      await pause()
      expect(playerRows().length).gt(short)
      // 2400 points hold 40 rows of 60.
      expect(playerRows().length).gte(40)
      await scrollPeople(15000)
      expect(playerRows()).not.include('Player 0 #0')
      await show(false)
      playersOf(f, 20)
      await show(true)
      await pause(400)
      // The page is now shorter than where it was scrolled to.
      expect(playerRows()).length(20)
    } finally {
      restore()
    }
  })
  it('shows the names somebody saved within the first load’s limit when their pictures are slow, and cross-fades to them', async () => {
    const f = setup()
    const detail = f.example.assessment
    f.api.detail = async () => structuredClone(detail)
    let held: (() => void) | undefined
    let holding = false
    f.api.people = async (league: string, id: string, role: string) => {
      f.calls.push(['people', [league, id, role]])
      if (holding)
        await new Promise<void>(resolve => {
          held = resolve
        })
      return {
        people: detail.players.map(p => ({
          userId: p.userId,
          avatarUrl: AVATAR,
          associations: 'Line of ' + p.name
        }))
      }
    }
    const show = await covered(f, 'players')
    await pause(400)
    await show(false)
    detail.players = [
      ...detail.players,
      { ...detail.players[0], userId: 'babe', name: 'Babe Ruth', number: 3 }
    ]
    holding = true
    await show(true)
    await pause(1100)
    expect(text()).contains('Babe Ruth #3')
    expect(text()).contains('Line of Frank Thomas')
    expect(text()).not.contains('Line of Babe Ruth')
    await pause(400)
    const layers = (): number =>
      document.querySelectorAll('[data-testid="assessment-people-rows"]').length
    expect(layers()).eq(1)
    await act(async () => {
      held!()
    })
    await pause(20)
    expect(layers(), 'the old rows fade out over the new').eq(2)
    await pause(400)
    expect(text()).contains('Line of Babe Ruth')
    expect(f.writes('people')).length(2)
  })
  it('says which rows are near: those on the screen and two more each way, by tens', () => {
    const heights = rowTops(Array.from({ length: 100 }, () => 50))
    expect(rowsNear(heights, 0, 500)).deep.eq({ from: 0, to: 30 })
    expect(rowsNear(heights, 2000, 500)).deep.eq({ from: 20, to: 70 })
    // Past the end: the last of them.
    expect(rowsNear(heights, 4900, 500)).deep.eq({ from: 70, to: 100 })
    // Scrolled past an end that has come up, as when people go.
    expect(rowsNear(heights, 20000, 500)).deep.eq({ from: 70, to: 100 })
    expect(rowsNear(heights.slice(0, 6), 4900, 500)).deep.eq({
      from: 0,
      to: 10
    })
    expect(rowsNear(rowTops([]), 0, 500)).deep.eq({ from: 0, to: 0 })
  })
  it('collapses the page’s error on Refresh', async () => {
    const f = setup()
    await f.mount('players')
    f.api.number = async () => {
      throw Error('The players were not numbered')
    }
    await click('Number unnumbered players')
    expect(drawn('assessment-error')?.textContent).contains(
      'The players were not numbered'
    )
    await click('Refresh')
    await pause(EXIT_MS + 100)
    expect(drawn('assessment-error')).eq(null)
  })
  it('retries a temporary inclusion failure with the same reviewed switch and version', async () => {
    const f = setup()
    const attempts: unknown[][] = []
    f.api.include = async (...args) => {
      attempts.push(args)
      if (attempts.length === 1)
        throw Error('Inclusion temporarily unavailable')
      return { version: 1 }
    }
    await f.mount('results')
    await click('Assessor ratings for Ted Williams')
    const sw = document.querySelector(
      '[aria-label="Included rating for Cal Ripken"]'
    )!
    await act(async () => {
      nativeProp<(v: boolean) => void>(sw, 'onValueChange')(false)
    })
    expect(text()).contains('Inclusion temporarily unavailable')
    await click('Retry')
    expect(attempts).deep.eq([
      ['league', 'sat', 'ted', 'cal', false, 0],
      ['league', 'sat', 'ted', 'cal', false, 0]
    ])
    // The error collapses, still drawn until it has gone.
    await pause(EXIT_MS + 100)
    expect(text()).not.contains('Inclusion temporarily unavailable')
  })
  it('refreshes a stale inclusion and lets the admin keep the saved value or reapply with the current version', async () => {
    const f = setup()
    let version = 0
    let included = true
    const requests: number[] = []
    f.api.results = async () => {
      const result = structuredClone(f.example)
      Object.assign(result.players[0].observations[0], {
        included,
        inclusionVersion: version
      })
      return result
    }
    f.api.include = async (...args) => {
      requests.push(Number(args[5]))
      if (args[5] !== version)
        throw conflict('Another administrator changed inclusion')
      included = Boolean(args[4])
      return { version: ++version }
    }
    await f.mount('results')
    await click('Assessor ratings for Ted Williams')
    const toggle = async (): Promise<void> => {
      const sw = document.querySelector(
        '[aria-label="Included rating for Cal Ripken"]'
      )!
      await act(async () => {
        nativeProp<(v: boolean) => void>(sw, 'onValueChange')(false)
      })
    }
    version = 2
    await toggle()
    expect(text()).contains(
      'Currently included. You chose to exclude this rating.'
    )
    expect(requests).deep.eq([0])
    await click('Keep saved setting')
    await pause(EXIT_MS + 100)
    expect(text()).not.contains('You chose to')
    version = 4
    await toggle()
    await click('Apply my change')
    expect(requests).deep.eq([0, 2, 4])
    expect(included).eq(false)
  })
  it('routes assessor writes and admin inclusion changes through the selected league and assessment', async () => {
    const f = setup()
    await f.mount('entry')
    // Entry reads the assessor's own readings, not everybody's.
    expect(f.calls.map(([op]) => op)).contains('myResults')
    const wheel = document.querySelector(
      '[aria-label="Throwing for Ted Williams"]'
    )!
    await act(async () => {
      wheel.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true
        })
      )
    })
    await pause()
    expect(f.calls.at(-1)?.[1]).deep.eq([
      'league',
      'sat',
      'ted',
      'arm',
      3,
      1,
      'cal'
    ])
    await close!()
    await f.mount('results')
    await click('Assessor ratings for Ted Williams')
    const toggle = document.querySelector(
      '[aria-label="Included rating for Cal Ripken"]'
    )!
    await act(async () => {
      nativeProp<(v: boolean) => void>(toggle, 'onValueChange')(false)
    })
    expect(f.calls.at(-1)?.[1]).deep.eq([
      'league',
      'sat',
      'ted',
      'cal',
      false,
      0
    ])
  })
})
describe('the Draft3 Players, Assessors and Add pages', () => {
  it('draws each Players row as a member row: picture, name with number, and affiliations', async () => {
    const f = setup()
    await f.mount('players')
    await pause()
    const row = (start: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        n => n.getAttribute('aria-label')?.startsWith(start) === true
      )!
    // Ted has a picture and an affiliation line, Frank only his number.
    expect(row('Ted Williams').getAttribute('aria-label')).eq(
      'Ted Williams #10, Red Sox · Guardian of Sam'
    )
    expect(row('Ted Williams').textContent).contains('Ted Williams #10')
    expect(row('Ted Williams').textContent).contains(
      'Red Sox · Guardian of Sam'
    )
    expect(row('Ted Williams').innerHTML).contains(AVATAR)
    expect(row('Frank Thomas').getAttribute('aria-label')).eq('Frank Thomas #2')
    // An editable row opens with its chevron.
    expect(row('Frank Thomas').textContent).contains('chevron_right')
    // A player with no number shows the name alone.
    await close!()
    close = undefined
    const g = setup()
    g.example.assessment.players[1].number = null
    await g.mount('players')
    await pause()
    expect(row('Frank Thomas').getAttribute('aria-label')).eq('Frank Thomas')
    // Assessors are member rows too, by name.
    await close!()
    close = undefined
    await g.mount('assessors')
    await pause()
    expect(row('Ozzie Smith').getAttribute('aria-label')).eq('Ozzie Smith')
  })

  it('keeps the search focused under the arrow keys on the web, with keyboardDismissMode none there and on-drag on a phone', async () => {
    const platform = Platform.OS
    try {
      for (const os of ['web', 'android'] as const) {
        Platform.OS = os
        const f = setup()
        const server = new FakeSearchServer()
        await f.mount('playersAdd', 'sat', server)
        const list = document.querySelector('[data-testid="pool-search-list"]')!
        expect(outerProp<string>(list, 'keyboardDismissMode'), os).eq(
          os === 'web' ? 'none' : 'on-drag'
        )
        if (os === 'web') {
          await searchFor('Search players', 'a')
          await reply(server, [
            person(HANK, 'Hank Aaron', 'Braves'),
            person(WILLIE, 'Willie Mays', 'Giants')
          ])
          field().focus()
          for (const name of ['ArrowDown', 'ArrowDown', 'ArrowUp']) {
            await key(name)
            expect(document.activeElement, name).eq(field())
          }
          expect(selectedName()).eq('Hank Aaron')
        }
        await close!()
        close = undefined
      }
    } finally {
      Platform.OS = platform
    }
  })

  it('draws every pool row’s Switch at three quarters, on to remove and off to add, never a red X, and saves a switch turned off as a removal', async () => {
    const f = setup()
    f.example.assessment.players[1].userId = FRANK
    for (const o of f.example.players[1].observations) o.versions = {}
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas'])
    const drawn = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="pool-row-switch"]'
      )
    ]
    expect(drawn).length(2)
    for (const view of drawn) {
      expect(view.style.transform).eq('scale(0.75)')
      expect(view.style.position).eq('absolute')
      // Inside the card: beside it, Android gives the tap to the card, which
      // has an elevation.
      expect(view.closest('[data-testid="search-result-row"]')).not.eq(null)
    }
    expect(redXs()).eq(0)
    expect(poolSwitch('Remove Ted Williams')!.checked).eq(true)
    expect(poolSwitch('Remove Frank Thomas')!.checked).eq(true)
    // Each row's text stops short of its switch.
    expect(fiberProp<number>(rowOf('Frank Thomas'), 'endSpace')).greaterThan(0)
    // Off: the removal is staged, and the row fades out of the empty
    // field's list, its switch locked while it goes.
    await flip('Remove Frank Thomas')
    expect(saveEnabled()).eq(true)
    expect(poolSwitch('Remove Frank Thomas')!.disabled).eq(true)
    await pause()
    expect(rowNames()).deep.eq(['Ted Williams'])
    // Found again, the row's switch is off, offering to add him back; on,
    // there is nothing to save.
    await searchFor('Search players', 'Frank')
    await reply(server, [person(FRANK, 'Frank Thomas')])
    expect(poolSwitch('Add Frank Thomas')!.checked).eq(false)
    expect(redXs()).eq(0)
    await flip('Add Frank Thomas')
    // Turned on, the field clears to the added list, Frank's switch on.
    expect(field().value).eq('')
    expect(poolSwitch('Remove Frank Thomas')!.checked).eq(true)
    expect(saveEnabled()).eq(false)
    // Off again, and saved: he is removed.
    await flip('Remove Frank Thomas')
    expect(saveEnabled()).eq(true)
    await pause()
    expect(rowNames()).deep.eq(['Ted Williams'])
    expect(f.writes()).deep.eq([])
    await click('Save')
    expect(f.writes().map(write => write.slice(0, 5))).deep.eq([
      ['league', 'sat', 'players', FRANK, true]
    ])
    expect(f.backs).deep.eq(['playersAdd'])
  })

  it('fades the list’s loading words out when it cannot be read', async () => {
    const f = setup()
    let fail = (): void => {}
    f.api.list = async () =>
      await new Promise((_resolve, reject) => {
        fail = () => {
          reject(new Error('socket hang up'))
        }
      })
    await f.mount('overview', 'list')
    const leaving = (): string[] =>
      [...document.querySelectorAll('[aria-hidden="true"]')].map(
        node => node.textContent ?? ''
      )
    expect(text()).contains('Loading assessments')
    expect(leaving()).not.include('Loading assessments…')
    await act(async () => {
      fail()
    })
    expect(text()).contains('socket hang up')
    expect(leaving()).include('Loading assessments…')
    await pause(EXIT_MS + 200)
    expect(text()).not.contains('Loading assessments')
  })
})

describe('Practice Scoring: the pools’ Save, drawn by the shared fading button', () => {
  it(
    'is idle until something is staged, eases to the score colour, and saves once',
    steadily(async () => {
      const f = setup()
      const theme = getTheme()
      const done: PoolChanges[] = []
      close = await mountAssessment(
        <PoolSearch
          client={f.client}
          leagueId="league"
          seasonId="season"
          role="team"
          selected={[]}
          onBack={() => {}}
          onDone={async changes => {
            done.push(changes)
          }}
        />
      )
      await pause()
      expect(saveEnabled()).eq(false)
      expect(saveFill()).eq(rgb(theme.idleActionColor))
      await flip('Add Comets')
      expect(saveEnabled()).eq(true)
      await pause(400)
      expect(saveShown()).eq(1)
      expect(saveFill()).eq(rgb(theme.scoreActionColor))
      await click('Save')
      await pause()
      expect(done).length(1)
    })
  )
})
