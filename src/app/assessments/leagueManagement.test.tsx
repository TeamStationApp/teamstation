import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { EnrollmentMatch } from '../../common/assessmentEnrollment'
import { conflict, forbidden } from '../../common/errors'
import type { AssessmentDetail } from '../../common/leagueAssessments'
import type { SearchPersonResult } from '../../common/search/types'
import { userIdOfGumbo } from '../../common/userId'
import { fieldExample } from '../../test/assessmentExamples'
import {
  button,
  changeField,
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { FakeSearchServer } from '../../test/fakeSearchSocket'
import { fill } from '../../test/gameFormDom'
import { SceneShownProvider } from '../components/sceneShown'
import { SearchSocketFactoryContext } from '../hooks/searchSocketFactory'
import { getTheme } from '../theme/ThemeContext'
import {
  type AssessmentPage,
  LeagueAssessmentsScreen,
  numberedMessage
} from './LeagueAssessmentsScreen'
import { type PoolChanges, PoolSearch } from './PoolSearch'

let close: (() => Promise<void>) | undefined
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
    list: async () => ({ canAdmin: detail.canAdmin, assessments: [detail] }),
    detail: async () => detail,
    results: async () => example,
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
      children: [{ id: '2025', name: 'Fall', kind: 'season' }]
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
        recordId={id === 'list' ? undefined : id}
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
const reply = async (
  server: FakeSearchServer,
  results: SearchPersonResult[]
): Promise<void> => {
  await act(async () => {
    server.reply({ results })
  })
}
const switchOf = (name: string): HTMLInputElement => {
  const node = document.querySelector('[aria-label="Add ' + name + '"]')
  if (node == null) throw Error('Missing switch for ' + name)
  return node.matches('input')
    ? (node as HTMLInputElement)
    : node.querySelector('input')!
}
const isOn = (name: string): boolean => switchOf(name).matches(':checked')
const flip = async (name: string, on: boolean): Promise<void> => {
  await act(async () => {
    nativeProp<(value: boolean) => void>(switchOf(name), 'onValueChange')(on)
  })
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
const rowNames = (): string[] =>
  [...document.querySelectorAll('[data-testid="search-result-row"]')].map(
    row =>
      row.querySelector('[data-testid="search-result-name"]')?.textContent ?? ''
  )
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
    await click('Throwing ascending')
    await click('My ratings')
    const download = mock.method(
      window.HTMLAnchorElement.prototype,
      'click',
      () => {}
    )
    try {
      await click('Export CSV')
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

  it('creates and duplicates setup through the administrator forms, a gap between the field and its button', async () => {
    const f = setup()
    await f.mount('overview', 'list')
    await click('Create assessment')
    expect(stackGap('Assessment name', 'Create')).eq('16px')
    await changeField('Assessment name', 'Sunday skills')
    await click('Create')
    expect(f.calls[0][0]).eq('create')
    expect(f.calls[0][1][1]).deep.include({ name: 'Sunday skills' })
    expect(f.opens).deep.eq([['new', 'overview']])
    await close!()
    await f.mount('overview')
    await click('Duplicate setup')
    await click('Create')
    expect(f.calls.at(-1)?.[1][1]).deep.include({
      name: 'Saturday tryouts copy',
      copyFrom: 'sat'
    })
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
    expect(f.opens).deep.eq([['sat', 'playersAdd']])
  })

  it('opens a player for the tryout number and birth date, saves each, and removes him only after a red confirmation', async () => {
    const f = setup()
    await f.mount('players')
    await click('Frank Thomas')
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
    await click('Frank Thomas')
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
    await click('Frank Thomas')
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
    // A rated player: his ratings and notes go with him, once confirmed.
    await click('Frank Thomas')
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
    await click('Ted Williams')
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
    await click('Frank Thomas')
    expect(text()).includes('Registration unavailable')
    expect(text()).not.includes('Birth date (optional)')
    unreadable = false
    await click('Frank Thomas')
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
    for (const page of ['players', 'assessors', 'playersAdd'] as const) {
      await f.mount(page)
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
    // L1: the page's 0.7rem gap between the heading, the list and its action.
    expect(getComputedStyle(column).gap).eq(getTheme().rem(0.7) + 'px')
    // L2: a content-width pill after the last row, opening the create dialog.
    expect(
      create.querySelector('[data-testid="text-width-button-pill"]')
    ).not.eq(null)
    const lastRow = button('Saturday tryouts, 2 players · 2 assessors')
    expect(
      lastRow.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.eq(0)
    expect([...column.children].map(child => child.textContent)).length(3)
    await click('Create assessment')
    expect(document.querySelector('[aria-label="Assessment name"]')).not.eq(
      null
    )
    await close!()
    f.api.list = async () => ({ canAdmin: true, assessments: [] })
    await f.mount('overview', 'list')
    const empty = columnOf(button('Create assessment'), 'Player Assessments')
    // No empty card: the heading, the hint, then the action.
    expect([...empty.children].map(child => child.textContent)).deep.eq([
      'Player Assessments',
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
  it('asks the Search engine for league people and lists those already added, switched on, while the field is empty', async () => {
    const f = setup()
    f.example.assessment.players[0].userId = TED
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    expect(server.frames).length(0)
    expect(rowNames()).deep.eq(['Ted Williams', 'Frank Thomas'])
    expect(isOn('Ted Williams')).eq(true)
    expect(isOn('Frank Thomas')).eq(true)
    await changeField('Search players', 'Hank')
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
    expect(
      document.querySelector('[data-testid="search-result-row"]')?.textContent
    ).contains('Braves')
    expect(isOn('Hank Aaron')).eq(false)
    expect(isOn('Ted Williams')).eq(true)
    // Cancel, then the blue Done pill, at the header's upper right.
    const done = button('Done')
    const cancel = button('Cancel')
    expect(nativeProp<string>(done, 'color')).eq(getTheme().scoreActionColor)
    expect(nativeProp<string>(cancel, 'textColor')).eq(getTheme().dangerColor)
    expect(done.parentElement).eq(cancel.parentElement)
    expect(
      cancel.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.eq(0)
    expect(done.parentElement?.textContent).contains('Add players')
    for (const gone of [
      'Prior team',
      'Prior season',
      'Division',
      'Review all matching players',
      'Edit player registration'
    ])
      expect(text()).not.contains(gone)
    // A just-created player is asked for again.
    await click('Create player')
    await fill('First name', 'Hank')
    await fill('Last name', 'Aaron')
    await click('Add to pool')
    expect(server.frames.map(frame => frame.text)).deep.eq(['Hank', 'Hank'])
  })

  it('stages each switch across searches and applies them only on Done, one version after another', async () => {
    const f = setup()
    for (const o of f.example.players[1].observations) o.versions = {}
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await changeField('Search players', 'Hank')
    await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
    await click('Hank Aaron, Braves')
    expect(isOn('Hank Aaron')).eq(true)
    await changeField('Search players', 'Willie')
    await reply(server, [person(WILLIE, 'Willie Mays', 'Giants')])
    await flip('Willie Mays', true)
    await changeField('Search players', 'Hank')
    await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
    expect(isOn('Hank Aaron')).eq(true)
    await changeField('Search players', '')
    expect(rowNames()).deep.eq([
      'Ted Williams',
      'Frank Thomas',
      'Hank Aaron',
      'Willie Mays'
    ])
    await click('Frank Thomas')
    expect(isOn('Frank Thomas')).eq(false)
    await flip('Willie Mays', false)
    await flip('Willie Mays', true)
    expect(f.writes()).deep.eq([])
    await click('Done')
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', HANK, false, { version: 3, number: null }],
      ['league', 'sat', 'players', WILLIE, false, { version: 4, number: null }],
      ['league', 'sat', 'players', 'frank', true, { version: 5 }]
    ])
    expect(f.backs).deep.eq(['playersAdd'])
  })

  it('writes nothing on Cancel, and leaves on Done when nothing was switched', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await click('Ted Williams')
    await click('Cancel')
    expect(f.backs).deep.eq(['playersAdd'])
    await click('Ted Williams')
    await click('Done')
    expect(f.backs).deep.eq(['playersAdd', 'playersAdd'])
    expect(f.calls.filter(([op]) => op !== 'registration')).deep.eq([])
  })

  it('confirms, in red, before removing players with recorded ratings, and writes nothing when that is cancelled', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await click('Ted Williams')
    await click('Done')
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
    await click('Frank Thomas')
    await click('Done')
    expect(text()).contains('Remove 2 rated players?')
    expect(text()).contains(
      'The ratings and notes of Ted Williams and Frank Thomas on this assessment will be deleted.'
    )
    await click('Cancel')
    // Only those it named have their ratings and notes deleted.
    for (const o of f.example.players[1].observations) o.versions = {}
    await click('Done')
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
  })

  it('removes and adds assessors among sign-in-capable league people with no confirmation', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('assessorsAdd', 'sat', server)
    expect(rowNames()).deep.eq(['Cal Ripken', 'Ozzie Smith'])
    expect(text()).contains('Add assessors')
    expect(text()).not.contains('Create player')
    await changeField('Search assessors', 'Tony')
    expect(server.last).deep.include({
      forLeague: 'league',
      leagueRole: 'assessor'
    })
    await reply(server, [person(TONY, 'Tony Gwynn')])
    await click('Tony Gwynn')
    await changeField('Search assessors', '')
    await click('Ozzie Smith')
    await click('Done')
    expect(f.calls.some(([op]) => op === 'results')).eq(false)
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'assessors', TONY, false, { version: 3 }],
      ['league', 'sat', 'assessors', 'ozzie', true, { version: 4 }]
    ])
  })

  it('keeps the switches through a failed Done, refreshes, and applies them on retry', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    const participant = f.api.participant
    let fail = true
    f.api.participant = async (...args) => {
      if (fail) {
        fail = false
        throw Error('Could not add player')
      }
      return await participant(...args)
    }
    let loads = 0
    const detail = f.api.detail
    f.api.detail = async () => {
      loads++
      return await detail()
    }
    await f.mount('playersAdd', 'sat', server)
    await changeField('Search players', 'Hank')
    await reply(server, [person(HANK, 'Hank Aaron')])
    await click('Hank Aaron')
    await click('Done')
    expect(text()).contains('Could not add player')
    expect(loads).eq(2)
    expect(f.backs).deep.eq([])
    expect(isOn('Hank Aaron')).eq(true)
    await click('Done')
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', HANK, false, { version: 3, number: null }]
    ])
    expect(f.backs).deep.eq(['playersAdd'])
  })

  it('says when nothing matches, when the search is refused, when it needs a connection, and when the session ends', async () => {
    const f = setup()
    const server = new FakeSearchServer()
    await f.mount('playersAdd', 'sat', server)
    await changeField('Search players', 'Zzz')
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

  it('keeps the active candidate query in the shared phone keyboard dock while switching a player', async () => {
    const platform = Platform.OS
    try {
      Platform.OS = 'android'
      const f = setup()
      const server = new FakeSearchServer()
      await f.mount('playersAdd', 'sat', server)
      await changeField('Search players', 'Hank')
      await reply(server, [person(HANK, 'Hank Aaron', 'Braves')])
      expect(
        document.querySelector('[data-testid="search-field-clearance"]')
      ).not.eq(null)
      await click('Hank Aaron, Braves')
      expect(
        document.querySelector<HTMLInputElement>(
          '[aria-label="Search players"]'
        )?.value
      ).eq('Hank')
      expect(isOn('Hank Aaron')).eq(true)
      expect(f.writes()).deep.eq([])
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
    await pause(160)
    await changeField('Search players', 'Te')
    await pause(180)
    expect(queries).deep.eq([''])
    await changeField('Search players', 'Ted')
    await pause(540)
    expect(queries).deep.eq(['', 'Ted'])
    expect(rowNames()).deep.eq(['Frank Thomas'])
    await click('Show more')
    expect(rowNames()).deep.eq(['Frank Thomas', 'Ted Williams'])
    await click('Frank Thomas, Autumn Academy')
    await click('Done')
    expect(f.writes()).deep.eq([
      ['league', 'sat', 'players', 'p1', false, { version: 3, number: null }]
    ])
  })

  it('draws each draft team with the Search row and a switch, across pages, keeping one already added on when it may not be removed', async () => {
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
    expect(text()).not.contains('Added')
    expect(isOn('Comets')).eq(true)
    expect(switchOf('Comets').matches(':disabled')).eq(true)
    await click('Comets')
    expect(isOn('Comets')).eq(true)
    await click('Foxes, Spring')
    await click('Done')
    expect(done).deep.eq([
      { added: [{ id: 'foxes', name: 'Foxes' }], removed: [], confirmed: [] }
    ])
    expect(backs).eq(1)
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
    for (const first of [true, false]) {
      await click('Create player')
      await fill('First name', 'Ted')
      await fill('Last name', 'Williams')
      await click('Add to pool')
      if (first) {
        expect(text()).contains('Connection interrupted')
        await click('Add to pool')
      }
    }
    expect(ids[0]).match(/^[a-f0-9-]{36}$/i)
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
        expect(text()).contains('Find by team or season')
        expect(() => button('Ted W, Existing player')).to.throw()
        expect(f.calls.filter(c => c[0] === 'enroll')).length(0)
        await click(
          createDistinct
            ? 'Create a different player with this name'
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
