import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { EnrollmentMatch } from '../../common/assessmentEnrollment'
import { entryDefinition } from '../../common/assessmentRubric'
import { conflict, forbidden } from '../../common/errors'
import type { AssessmentDetail } from '../../common/leagueAssessments'
import { fieldExample } from '../../test/assessmentExamples'
import {
  button,
  changeField,
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { fill } from '../../test/gameFormDom'
import { SceneShownProvider } from '../components/sceneShown'
import {
  type AssessmentPage,
  LeagueAssessmentsScreen
} from './LeagueAssessmentsScreen'
import { PoolSearch } from './PoolSearch'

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
  const client = {
    assessments: api,
    group: async () => ({
      children: [{ id: '2025', name: 'Fall', kind: 'season' }]
    })
  } as unknown as TeamStationClient
  const opens: Array<[string, AssessmentPage]> = []
  const mount = async (
    page: AssessmentPage,
    id: string | undefined = 'sat'
  ): Promise<void> => {
    close = await mountAssessment(
      <LeagueAssessmentsScreen
        client={client}
        userId="cal"
        leagueId="league"
        recordId={id === 'list' ? undefined : id}
        page={page}
        onOpen={(r, p) => opens.push([r, p])}
        onBack={() => {}}
      />
    )
  }
  return { example, calls, api, client, opens, mount }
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

  it('creates and duplicates setup through the administrator forms', async () => {
    const f = setup()
    await f.mount('overview', 'list')
    await click('Create assessment')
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
  it('edits a bib, removes an assessor, renames the assessment and closes it only after a separate confirmation', async () => {
    const f = setup()
    await f.mount('overview')
    await click('Frank Thomas')
    const ordinaryCancel = nativeProp<string>(button('Cancel'), 'textColor')
    await changeField('Tryout number', '42')
    await click('Save number')
    expect(f.calls.at(-1)?.[1]).deep.eq([
      'league',
      'sat',
      'players',
      'frank',
      false,
      { version: 3, number: 42 }
    ])
    await click('Ozzie Smith')
    await click('Remove')
    expect(f.calls.at(-1)?.[1]).deep.eq([
      'league',
      'sat',
      'assessors',
      'ozzie',
      true,
      { version: 3 }
    ])
    await click('Automatic numbering')
    await click('Rename assessment')
    await changeField('Assessment name', 'Field day')
    await click('Save name')
    await click('Mark completed')
    expect(text()).contains('Correct my readings')
    await click('Close assessment')
    expect(
      nativeProp<string>(button('Permanently close assessment'), 'color')
    ).eq(ordinaryCancel)
    expect(nativeProp<string>(button('Cancel'), 'textColor')).not.eq(
      ordinaryCancel
    )
    expect(nativeProp<boolean>(button('Cancel'), 'destructivePrimary')).eq(true)
    await click('Cancel')
    expect(f.example.assessment.state).eq('completed')
    await click('Close assessment')
    await click('Permanently close assessment')
    expect(text()).not.contains('Correct my readings')
    expect(text()).not.contains('Close assessment')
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
    await click('Close assessment')
    await click('Permanently close assessment')
    const cancel = button('Cancel')
    expect(cancel.hasAttribute('disabled')).eq(true)
    await click('Cancel')
    await act(async () => {
      nativeProp<() => void>(cancel, 'onRequestClose')()
    })
    expect(text()).contains('Closing this assessment is permanent')
    expect(attempts).eq(1)
    await act(async () => {
      rejectClosure(Error('Could not confirm closure'))
    })
    expect(text()).contains('Could not confirm closure')
    expect(button('Cancel').hasAttribute('disabled')).eq(false)
    await click('Cancel')
    expect(text()).not.contains('Closing this assessment is permanent')
    await click('Close assessment')
    await click('Permanently close assessment')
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
    await click('Start player assessments')
    expect(f.opens.at(-1)).deep.eq(['sat', 'entry'])
  })
  it('keeps the active candidate query in the shared phone keyboard dock while adding a player', async () => {
    const platform = Platform.OS
    try {
      Platform.OS = 'android'
      const f = setup()
      await f.mount('players')
      await changeField('Search players', 'Frank')
      await pause(540)
      expect(
        document.querySelector('[data-testid="search-field-clearance"]')
      ).not.eq(null)
      await click('Frank Thomas, Autumn Academy')
      expect(
        document.querySelector<HTMLInputElement>(
          '[aria-label="Search players"]'
        )?.value
      ).eq('Frank')
      expect(f.calls.at(-1)?.[0]).eq('participant')
    } finally {
      Platform.OS = platform
    }
  })
  it('returns from a failed historical picker and can reopen it to choose a season-managed team', async () => {
    const f = setup()
    const load = f.api.priorTeams
    let failed = false
    f.api.priorTeams = async () => {
      if (!failed) {
        failed = true
        throw Error('Team list unavailable')
      }
      return await load()
    }
    await f.mount('players')
    await click('Prior team')
    expect(text()).contains('Team list unavailable')
    expect(document.querySelector('[data-testid="choice-scene-rows"]')).eq(null)
    await click('Prior team')
    await click('Autumn Academy')
    expect(button('Autumn Academy')).not.eq(null)
  })
  it('waits for settled candidate text across normal typing pauses', async () => {
    const f = setup()
    const queries: string[] = []
    const search = f.api.search
    f.api.search = async (league, role, params) => {
      queries.push(params.get('q')!)
      return await search(league, role, params)
    }
    await f.mount('players')
    await pause()
    await changeField('Search players', 'T')
    await pause(160)
    await changeField('Search players', 'Te')
    await pause(180)
    expect(queries).deep.eq([''])
    await changeField('Search players', 'Ted')
    await pause(540)
    expect(queries).deep.eq(['', 'Ted'])
  })
  it('creates a player with an explicitly chosen birth date and omits a cleared date', async () => {
    const f = setup()
    await f.mount('players')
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
  it('edits only the chosen league registration and clears it after explicit Save', async () => {
    const f = setup()
    const reads: unknown[] = []
    const writes: unknown[] = []
    let rejectRead = true
    let rejectWrite = true
    f.client.leaguePlayerRegistration = async (leagueId, userId) => {
      reads.push([leagueId, userId])
      if (rejectRead) throw Error('Registration unavailable')
      return { birthDate: '2015-08-15', version: 4 }
    }
    f.client.updateLeaguePlayerRegistration = async (
      leagueId,
      userId,
      body
    ) => {
      writes.push([leagueId, userId, body])
      if (rejectWrite) throw Error('Registration has changed')
      return { ...body, version: 5 }
    }
    await f.mount('players')
    await pause()
    await click('Edit player registration')
    await click('Frank Thomas, Autumn Academy')
    expect(text()).includes('Registration unavailable')
    rejectRead = false
    await click('Frank Thomas, Autumn Academy')
    expect(text()).includes('2015-08-15')
    await click('Clear birth date')
    await click('Cancel')
    expect(writes).deep.eq([])
    await click('Frank Thomas, Autumn Academy')
    await click('Clear birth date')
    await click('Save')
    expect(text()).includes('Registration has changed')
    await click('Cancel')
    await click('Frank Thomas, Autumn Academy')
    await click('Clear birth date')
    rejectWrite = false
    await click('Save')
    await click('Done')
    expect(text()).includes('Create player')
    expect(reads).deep.eq(Array(4).fill(['league', 'p1']))
    expect(writes).deep.eq(
      Array(2).fill(['league', 'p1', { birthDate: null, version: 4 }])
    )
    expect(
      f.calls.filter(([op]) => op === 'participant' || op === 'enroll')
    ).deep.eq([])
  })
  it('refreshes a conflicting registration and reapplies a clear only when the admin chooses it', async () => {
    const f = setup()
    let version = 1
    const attempts: number[] = []
    f.client.leaguePlayerRegistration = async () => ({
      birthDate: version === 1 ? '2015-08-15' : '2015-08-16',
      version
    })
    f.client.updateLeaguePlayerRegistration = async (
      _league,
      _player,
      body
    ) => {
      attempts.push(body.version)
      if (body.version === 1) {
        version = 2
        throw conflict('Registration changed')
      }
      expect(body.birthDate).eq(null)
      return { birthDate: null, version: ++version }
    }
    await f.mount('players')
    await pause()
    await click('Edit player registration')
    await click('Frank Thomas, Autumn Academy')
    await click('Clear birth date')
    await click('Save')
    expect(text()).includes('2015-08-16')
    expect(text()).includes('Clear birth date')
    expect(attempts).deep.eq([1])
    await click('Apply my change')
    expect(attempts).deep.eq([1, 2])
  })

  it('finds a just-created player for private correction without leaving Add players', async () => {
    const f = setup()
    let exists = false
    f.api.search = async () => ({
      items: exists
        ? [{ id: 'new-person', name: 'Ozzie Smith', sources: [] }]
        : [],
      nextCursor: null
    })
    f.client.leaguePlayerRegistration = async () => ({
      birthDate: null,
      version: 0
    })
    close = await mountAssessment(
      <PoolSearch
        client={f.client}
        leagueId="league"
        role="player"
        selectedIds={[]}
        onBack={() => {}}
        onAdd={async () => {}}
        onCreate={async () => {
          exists = true
        }}
      />
    )
    await pause()
    await click('Create player')
    await fill('First name', 'Ozzie')
    await fill('Last name', 'Smith')
    await click('Add to pool')
    await pause()
    await click('Edit player registration')
    await click('Ozzie Smith')
    expect(text()).includes('Birth date (optional)')
  })
  it('retains the manual creation identity through a retry and starts a new one when reopened', async () => {
    const f = setup()
    const ids: string[] = []
    close = await mountAssessment(
      <PoolSearch
        client={f.client}
        leagueId="league"
        role="player"
        selectedIds={[]}
        onBack={() => {}}
        onAdd={async () => {}}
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
  it('draws a separate group card for every team across result pages, retaining its added state', async () => {
    const f = setup()
    const added: string[] = []
    let page = 0
    f.api.teams = async () =>
      ++page === 1
        ? {
            items: [{ id: 'comets', name: 'Comets', sources: [] }],
            nextCursor: 'comets'
          }
        : {
            items: [{ id: 'foxes', name: 'Foxes', sources: [] }],
            nextCursor: null
          }
    close = await mountAssessment(
      <PoolSearch
        client={f.client}
        leagueId="league"
        seasonId="season"
        role="team"
        selectedIds={['comets']}
        onBack={() => {}}
        onAdd={async p => {
          added.push(p.id)
        }}
      />
    )
    await pause()
    await click('Show more')
    expect(
      document.querySelectorAll('[data-testid="group-search-card"]')
    ).length(2)
    expect(
      button('Comets').closest('[data-testid="group-search-card"]')?.textContent
    ).contains('Added')
    await click('Comets')
    await click('Foxes')
    expect(added).deep.eq(['foxes'])
  })
  it('searches and adds without leaving the pool and explicitly reviews filtered results across pages', async () => {
    const f = setup()
    const added: string[] = []
    const bulk: string[][] = []
    close = await mountAssessment(
      <PoolSearch
        client={f.client}
        leagueId="league"
        role="player"
        selectedIds={[]}
        onBack={() => {}}
        onAdd={async p => {
          added.push(p.id)
        }}
        onBulk={async players => {
          bulk.push(players.map(p => p.id))
        }}
        onCreate={async () => {}}
      />
    )
    await pause()
    await click('Frank Thomas, Autumn Academy')
    expect(added).deep.eq(['p1'])
    await changeField('Search players', 'T')
    await pause(540)
    await click('Review all matching players')
    expect(text()).contains('Ted Williams')
    await click('Add selected players')
    expect(bulk).deep.eq([['p1', 'p2']])
  })
})

describe('reviewed enrollment in the league player pool', () => {
  it('keeps a confirmed 51-player review visible while its first batch is saving', async () => {
    const f = setup()
    const all = Array.from({ length: 51 }, (_, i) => ({
      id: 'player-' + i,
      name: 'Registration ' + i,
      sources: [] as string[]
    }))
    f.api.search = async (_league, _role, params) => ({
      items: params.has('after') ? all.slice(50) : all.slice(0, 50),
      nextCursor: params.has('after') ? null : 'next'
    })
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const batches: number[] = []
    f.api.enroll = async (_league, _id, _key, rows) => {
      batches.push(rows.length)
      if (batches.length === 1) await held
      return { version: 7 }
    }
    await f.mount('players')
    await changeField('Search players', 'Registration')
    await pause(540)
    await click('Review all matching players')
    await click('Add selected players')
    expect(batches).deep.eq([50])
    expect(nativeProp<boolean>(button('Cancel'), 'disabled')).eq(true)
    await act(async () => {
      nativeProp<() => void>(button('Cancel'), 'onRequestClose')()
    })
    expect(text()).includes('Review 51 players')
    await act(async () => {
      release()
      await held
    })
    expect(batches).deep.eq([50, 1])
    expect(text()).not.includes('Review 51 players')
  })

  it('reviews prior team, season and division matches and preserves their identities on commit', async () => {
    const f = setup()
    const queries: URLSearchParams[] = []
    const search = f.api.search
    f.api.search = async (league, role, q) => {
      queries.push(q)
      return await search(league, role, q)
    }
    await f.mount('players')
    await click('Prior team')
    await click('Autumn Academy')
    await click('Prior season')
    await click('Fall')
    await click('Division')
    await changeField('Division', '10U')
    await click('Done')
    await pause()
    expect(Object.fromEntries(queries.at(-1)!)).deep.include({
      sourceTeam: 'return',
      sourceSeason: '2025',
      sourceDivision: '10U'
    })
    await click('Show more')
    await click('Review all matching players')
    await click('Add selected players')
    expect(f.calls.find(([name]) => name === 'enroll')?.[1]).deep.eq([
      {
        candidateId: 'p1',
        rowKey: '1',
        review: '1',
        firstName: '',
        lastName: '',
        number: null,
        action: 'match',
        userId: 'p1'
      },
      {
        candidateId: 'p2',
        rowKey: '2',
        review: '2',
        firstName: '',
        lastName: '',
        number: null,
        action: 'match',
        userId: 'p2'
      }
    ])
    await click('Autumn Academy')
    await click('All')
    await click('Fall')
    await click('All')
    await pause()
    expect(queries.at(-1)?.has('sourceTeam')).eq(false)
  })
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
        await f.mount('players')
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
    await f.mount('players')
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
  it('creates a player from the shared form and can retry a failed candidate addition', async () => {
    const f = setup()
    await f.mount('players')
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
    let fail = true
    const participant = f.api.participant
    f.api.participant = async (...args) => {
      if (fail) {
        fail = false
        throw Error('Could not add player')
      }
      await participant(...args)
    }
    await pause()
    await click('Frank Thomas, Autumn Academy')
    expect(text()).contains('Could not add player')
    await click('Frank Thomas, Autumn Academy')
    expect(f.calls.at(-1)?.[1]).deep.eq([
      'league',
      'sat',
      'players',
      'p1',
      false,
      { version: 3, number: null }
    ])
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
    await click('Open assessment')
    expect(f.example.assessment.state).eq('open')
    await close!()
    await f.mount('rubric')
    await click('Review ratings')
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
      'cal',
      entryDefinition(fieldExample().assessment.rubric[0])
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
