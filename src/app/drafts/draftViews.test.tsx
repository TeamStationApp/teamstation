import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type {
  DraftMetricMapping,
  DraftMetricSource
} from '../../common/draftRatings'
import { conflict, notFound } from '../../common/errors'
import {
  type DraftPlacementPreview,
  leagueDraftClient
} from '../../common/leagueDraftClient'
import type { DraftBoard } from '../../common/leagueDrafts'
import { fieldExample } from '../../test/assessmentExamples'
import {
  button,
  changeField,
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { DraftImports } from './DraftImports'
import { DraftMetrics } from './DraftMetrics'
import { DraftPool } from './DraftPool'
import { DraftPublication } from './DraftPublication'
import { sortedPlayers, sortField } from './DraftSort'
import { LeagueDraftScreen } from './LeagueDraftScreen'

function board(): DraftBoard {
  const example = fieldExample()
  const metric = (day: string): DraftMetricSource => ({
    assessmentId: day,
    assessmentName: day + ' tryouts',
    rating: example.assessment.rubric[0]
  })
  return {
    id: 'draft',
    name: 'Spring draft',
    leagueId: 'league',
    seasonId: 'season',
    seasonName: 'Spring',
    canAdmin: true,
    state: 'live',
    version: 3,
    pickOrder: 'snake',
    teams: [
      {
        teamId: 'comets',
        managerId: 'randy',
        managerName: 'Randy Johnson',
        allowProxy: false,
        name: 'Comets'
      },
      {
        teamId: 'foxes',
        managerId: 'greg',
        managerName: 'Greg Maddux',
        allowProxy: false,
        name: 'Foxes'
      }
    ],
    nextTeamId: 'comets',
    picks: [],
    mappings: [],
    editableSources: [{ id: 'Saturday', name: 'Saturday tryouts' }],
    players: [
      {
        userId: 'ted',
        name: 'Ted Williams',
        sources: [
          {
            assessmentId: 'Saturday',
            assessmentName: 'Saturday tryouts',
            number: 10,
            state: 'open',
            observations: [
              {
                assessorId: 'cal',
                author: 'Cal Ripken',
                included: false,
                scores: { arm: { value: 0 } }
              },
              {
                assessorId: 'ozzie',
                author: 'Ozzie Smith',
                included: true,
                scores: {}
              }
            ]
          }
        ],
        notes: [
          {
            assessmentId: 'Saturday',
            assessorId: 'cal',
            author: 'Cal Ripken',
            text: 'Quick throw',
            included: true
          }
        ],
        combined: { arm: { value: 2, contributors: 1 } }
      },
      {
        userId: 'frank',
        name: 'Frank Thomas',
        sources: [],
        notes: [],
        combined: {}
      }
    ],
    metrics: [
      { id: 'arm', name: 'Throwing', sources: [metric('Saturday')] },
      { id: 'arm2', name: 'Sunday throwing', sources: [metric('Sunday')] }
    ]
  }
}
let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})
const text = (): string => document.body.textContent ?? ''

/** A SegmentedPill choice, which is a tab rather than a button. */
function tab(label: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(
    `[role="tab"][aria-label="${label}"]`
  )
  if (node == null) throw Error('Missing tab ' + label)
  return node
}
async function choose(label: string): Promise<void> {
  await act(async () => {
    tab(label).click()
  })
}

describe('league draft screens', () => {
  for (const platform of ['android', 'web'] as const) {
    it(`places draft search on ${platform} and leaves the mapping screen clear`, async () => {
      const previous = Platform.OS
      try {
        Platform.OS = platform
        const b = board()
        b.state = 'setup'
        const client = {
          drafts: { board: async () => b }
        } as unknown as TeamStationClient
        close = await mountAssessment(
          <LeagueDraftScreen
            client={client}
            leagueId="league"
            recordId="draft"
            userId="admin"
            onOpen={() => {}}
            onAssessment={() => {}}
            onBack={() => {}}
          />
        )
        const input = document.querySelector<HTMLInputElement>(
          'input[aria-label="Find a player"]'
        )!
        const dock = input.closest('[data-testid="search-dock"]')
        const clearance = document.querySelector(
          '[data-testid="search-field-clearance"]'
        )
        if (platform === 'android') {
          expect(dock).not.eq(null)
          expect(clearance).not.eq(null)
          const scroller = [...dock!.parentElement!.children].find(child =>
            child.contains(clearance)
          )
          expect(scroller?.contains(input)).eq(false)
        } else {
          expect(dock).eq(null)
          expect(clearance).eq(null)
        }
        input.focus()
        await changeField('Find a player', 'Frank')
        expect(document.activeElement).eq(input)
        expect(
          document.querySelector(
            '[aria-label^="Player details for Ted Williams,"]'
          )
        ).eq(null)
        await click('Map rating columns')
        expect(
          document.querySelector('[data-testid="draft-player-search"]')
        ).eq(null)
        expect(
          document.querySelector('[data-testid="search-field-clearance"]')
        ).eq(null)
        await click('Cancel')
        expect(
          document.querySelector<HTMLInputElement>(
            'input[aria-label="Find a player"]'
          )?.value
        ).eq('Frank')
        await click('Clear search')
        expect(
          document.querySelector(
            '[aria-label^="Player details for Ted Williams,"]'
          )
        ).not.eq(null)
      } finally {
        Platform.OS = previous
      }
    })
  }
  it('sorts the manager’s grid by three independent priorities, leaving empty cells last in both directions', async () => {
    const b = board()
    const cases = [
      ['Zack', 12, 4],
      ['Aaron', 12, 4],
      ['Rod', 12, 2],
      ['Cal', 10, null],
      ['Hank', null, 5],
      ['Babe', 12, null]
    ] as const
    b.players = cases.map(
      ([name, leagueAge, score], index): DraftBoard['players'][number] => ({
        userId: 'p' + index,
        name,
        leagueAge,
        sources: [],
        notes: [],
        combined:
          score == null ? {} : { arm: { value: score, contributors: 1 } }
      })
    )
    b.canAdmin = false
    close = await mountAssessment(<DraftPool board={b} query="" />)
    const target = (id: string): HTMLElement | null =>
      document.querySelector('[data-testid="' + id + '"]')
    const press = async (id: string): Promise<void> => {
      await act(async () => {
        target(id)!.click()
      })
    }
    const order = (): string =>
      [...document.querySelectorAll('[data-testid^="draft-pool-row-"]')]
        .map(el => el.getAttribute('data-testid')!.slice(-1))
        .join('')
    expect(order()).eq('012534')
    expect(target('draft-age-p4')?.textContent).eq('')
    expect(target('draft-age-p0')?.textContent).eq('12')
    await press('draft-sort-options')
    expect(target('draft-sort-field-3')).eq(null)
    await press('draft-sort-field-2')
    expect(document.querySelector('[aria-label="Choose League age"]')).eq(null)
    await click('Choose Throwing')
    await press('draft-sort-field-3')
    await click('Choose Player')
    await press('draft-sort-done')
    expect(order()).eq('102534')
    await press('draft-sort-options')
    await press('draft-sort-direction-2')
    await press('draft-sort-direction-1')
    await press('draft-sort-direction-3')
    await press('draft-age-column')
    await press('draft-sort-done')
    expect(order()).eq('320154')
    expect(target('draft-age-p0')).eq(null)
    expect(target('draft-pool-row-p0')?.getAttribute('aria-label')).eq(
      'Player details for Zack'
    )
    await press('draft-sort-options')
    await press('draft-sort-field-2')
    await click('Choose None')
    expect(target('draft-sort-field-2')?.textContent).contains('Player')
    await press('draft-sort-field-2')
    await click('Choose None')
    await press('draft-sort-field-1')
    await click('Choose League age')
    await press('draft-age-column')
    await act(async () => {
      nativeProp<() => void>(target('draft-sort-done')!, 'onRequestClose')()
    })
    expect(order()).eq('301254')
    await click('Sort by League age')
    expect(order()).eq('012534')
    await click('Sort by Player')
    expect(order()).eq('153420')
    expect(b.picks).deep.eq([])
    expect(b.nextTeamId).eq('comets')
    const sameNames = [
      { ...b.players[0], name: '', userId: 'z' },
      { ...b.players[0], name: '', userId: 'a' },
      b.players[2]
    ]
    expect(
      sortedPlayers(sameNames, [sortField('name')], false).map(p => p.userId)
    ).deep.eq(['p2', 'a', 'z'])
  })
  it('saves the league-wide cutoff from an admin draft and reloads the board', async () => {
    const b = board()
    b.seasonYear = 2031
    b.leagueAgeCutoff = null
    let reads = 0
    const writes: unknown[] = []
    const client = {
      drafts: {
        board: async () => {
          reads++
          return { ...b }
        }
      },
      updateGroup: async (
        ref: unknown,
        fields: { leagueAgeCutoff: string | null }
      ) => {
        writes.push([ref, fields])
        b.leagueAgeCutoff = fields.leagueAgeCutoff
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    const press = async (id: string): Promise<void> => {
      await act(async () => {
        document
          .querySelector<HTMLElement>('[data-testid="' + id + '"]')!
          .click()
      })
    }
    await press('league-age-cutoff-row')
    await press('league-age-cutoff-suggest')
    await press('league-age-cutoff-save')
    expect(writes).deep.eq([
      [{ kind: 'league', id: 'league' }, { leagueAgeCutoff: '2031-08-31' }]
    ])
    expect(reads).greaterThan(1)
    expect(text()).contains('2031-08-31')
  })
  for (const selectExisting of [true, false]) {
    it(
      'reviews a matching manual registration and retains its retry key for ' +
        (selectExisting ? 'the existing player' : 'a distinct player'),
      async () => {
        const b = board()
        b.state = 'setup'
        b.canAdmin = true
        const calls: Array<Record<string, unknown>> = []
        const client = {
          group: async () => ({ children: [] }),
          assessments: {
            search: async () => ({ items: [], nextCursor: null })
          },
          drafts: {
            board: async () => b,
            setup: async (
              _league: string,
              _draft: string,
              _v: number,
              _action: string,
              payload: Record<string, unknown>
            ) => {
              calls.push(payload)
              if (
                payload.matchUserId == null &&
                payload.createDistinct !== true
              )
                throw conflict('Choose the matching player', {
                  matches: [
                    {
                      userId: 'same-name',
                      name: 'Rod C',
                      sources: ['Falcons'],
                      registrationVersion: 1
                    },
                    {
                      userId: 'match',
                      name: 'Rod C',
                      sources: ['Comets'],
                      registrationVersion: 2
                    },
                    {
                      userId: 'unknown-1',
                      name: 'Rod C',
                      registrationVersion: 0
                    },
                    {
                      userId: 'unknown-2',
                      name: 'Rod C',
                      registrationVersion: 0
                    }
                  ]
                })
              if (
                calls.filter(
                  c => c.matchUserId != null || c.createDistinct === true
                ).length === 1
              )
                throw Error('Response lost')
            }
          }
        } as unknown as TeamStationClient
        close = await mountAssessment(
          <LeagueDraftScreen
            client={client}
            leagueId="league"
            recordId="draft"
            userId="admin"
            onOpen={() => {}}
            onAssessment={() => {}}
            onBack={() => {}}
          />
        )
        await click('Add player manually')
        await click('Create player')
        await changeField('First name', 'Rod')
        await changeField('Last name', 'Carew')
        await click('Add to pool')
        expect(text()).includes('Choose the player to add')
        expect(() => button('Rod C, Existing player')).to.throw()
        expect(text()).includes('Find by team or season')
        const choice = selectExisting
          ? 'Rod C, Existing player · Comets'
          : 'Create a different player with this name'
        if (!selectExisting) {
          await click('Find by team or season')
          expect(calls).length(1)
          expect(text()).includes('Add players')
          await click('Create player')
          await changeField('First name', 'Rod')
          await changeField('Last name', 'Carew')
          await click('Add to pool')
        }
        await click(choice)
        expect(text()).includes('Response lost')
        await click(choice)
        const confirmed = calls.slice(-3)
        expect(calls).length(selectExisting ? 3 : 4)
        expect(new Set(confirmed.map(c => c.operationId)).size).eq(1)
        expect(confirmed[1]).deep.eq(confirmed[2])
        if (selectExisting)
          expect(confirmed[2]).includes({
            matchUserId: 'match',
            registrationVersion: 2
          })
        else expect(confirmed[2]).includes({ createDistinct: true })
      }
    )
  }
  it('reopens every match after a chosen manual registration fails, and sends the next match chosen', async () => {
    const b = board()
    b.state = 'setup'
    b.canAdmin = true
    const calls: Array<Record<string, unknown>> = []
    const client = {
      group: async () => ({ children: [] }),
      assessments: {
        search: async () => ({ items: [], nextCursor: null })
      },
      drafts: {
        board: async () => b,
        setup: async (
          _league: string,
          _draft: string,
          _v: number,
          _action: string,
          payload: Record<string, unknown>
        ) => {
          calls.push(payload)
          if (payload.matchUserId == null && payload.createDistinct !== true)
            throw conflict('Choose the matching player', {
              matches: [
                {
                  userId: 'falcon',
                  name: 'Rod C',
                  sources: ['Falcons'],
                  registrationVersion: 1
                },
                {
                  userId: 'comet',
                  name: 'Rod C',
                  sources: ['Comets'],
                  registrationVersion: 2
                }
              ]
            })
          // A version conflict, not a matches conflict.
          if (payload.matchUserId === 'falcon')
            throw conflict('The draft changed')
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    await click('Add player manually')
    await click('Create player')
    await changeField('First name', 'Rod')
    await changeField('Last name', 'Carew')
    await click('Add to pool')
    await click('Rod C, Existing player · Falcons')
    expect(text()).includes('The draft changed')
    expect(calls).length(2)
    const enabled = (label: string): boolean =>
      button(label).getAttribute('aria-disabled') !== 'true'
    expect(enabled('Rod C, Existing player · Comets')).eq(true)
    expect(enabled('Create a different player with this name')).eq(true)
    await click('Rod C, Existing player · Comets')
    expect(calls).length(3)
    expect(calls[2].operationId).eq(calls[1].operationId)
    expect(calls[2]).includes({ matchUserId: 'comet', registrationVersion: 2 })
  })
  it('shows live source attribution and preserves a manual unrated player in the available pool', async () => {
    const b = board()
    const selected: string[] = []
    b.players[0].notes[0].included = false
    b.players[0].sources[0].observations[1].scores.arm = {
      value: null,
      reason: 'zero'
    }
    close = await mountAssessment(
      <DraftPool
        board={b}
        query=""
        onSelect={p => {
          selected.push(p.userId)
        }}
      />
    )
    await click('Sort by Throwing')
    await click('Player details for Ted Williams, League age unavailable')
    expect(text()).contains('Excluded from combined ratings')
    expect(text()).contains('Saturday tryouts · #10 · Original readings')
    expect(text()).contains('Ozzie Smith · Included')
    expect(text()).contains('Throwing · 0')
    expect(text()).contains('Throwing · N/A · divisor is zero')
    expect(text()).contains('Shared notes')
    expect(text()).contains('Quick throw')
    expect(text()).contains('Cal Ripken')
    const body = document.querySelector(
      '[data-testid="draft-player-readings"]'
    )!
    expect(body.textContent).contains('Quick throw')
    expect(body.textContent).not.contains('Select player')
    await click('Select player')
    expect(selected).deep.eq(['ted'])
    await click('Player details for Frank Thomas, League age unavailable')
    expect(text()).contains('Manually added · Unrated')
    await click('Done')
  })
  it('selects source days, deselects duplicate matches and sends the reviewed pool with source versions', async () => {
    const b = board()
    const saturday = { ...fieldExample().assessment, id: 'Saturday' }
    const sunday = { ...saturday, id: 'Sunday', name: 'Sunday tryouts' }
    let call: unknown[] = []
    let finishPreview!: () => void
    let finishImport!: () => void
    const previewing = new Promise<void>(resolve => {
      finishPreview = resolve
    })
    const importing = new Promise<void>(resolve => {
      finishImport = resolve
    })
    let cancelled = false
    let failImport = false
    const client = {
      assessments: { list: async () => ({ assessments: [saturday, sunday] }) },
      drafts: {
        importPreview: async () => {
          await previewing
          return {
            sources: [saturday, sunday],
            metrics: b.metrics,
            players: b.players.map(p => ({
              ...p,
              inPool: false,
              sources: [
                { id: saturday.id, number: 10 },
                { id: sunday.id, number: null }
              ]
            }))
          }
        },
        setup: async (...args: unknown[]) => {
          call = args
          await importing
          if (failImport) throw Error('Pool changed during import.')
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <DraftImports
        client={client}
        board={b}
        onDone={async () => {}}
        onCancel={() => {
          cancelled = true
        }}
      />
    )
    for (const name of ['Saturday tryouts', 'Sunday tryouts']) {
      const btn = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(e => e.getAttribute('aria-label')?.startsWith(name + ',') === true)
      await click(btn!.getAttribute('aria-label')!)
    }
    await click('Preview players')
    const sundayRow = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(
      node =>
        node.getAttribute('aria-label')?.startsWith('Sunday tryouts,') === true
    )
    expect(nativeProp<boolean>(sundayRow!, 'disabled')).eq(true)
    await act(async () => {
      sundayRow!.click()
      finishPreview()
      await previewing
    })
    await click('Frank Thomas, Saturday tryouts #10 · Sunday tryouts')
    await click('Import 1 player')
    expect(nativeProp<boolean>(button('Cancel'), 'disabled')).eq(true)
    expect(nativeProp<boolean>(button('Change assessments'), 'disabled')).eq(
      true
    )
    await click('Cancel')
    expect(cancelled).eq(false)
    await act(async () => {
      finishImport()
      await importing
    })
    expect(call).deep.eq([
      'league',
      'draft',
      3,
      'import',
      {
        assessmentIds: ['Saturday', 'Sunday'],
        sourceVersions: { Saturday: 3, Sunday: 3 },
        playerIds: ['ted']
      }
    ])
    failImport = true
    await click('Import 1 player')
    expect(text()).includes('Pool changed during import.')
    await click('Cancel')
    expect(cancelled).eq(true)
  })
  it('reviews a mapping between independently defined columns and retains the original definitions', async () => {
    const b = board()
    const target = b.metrics[1].sources[0]
    b.metrics[1].sources = Array.from({ length: 26 }, (_, i) => ({
      ...target,
      rating: {
        ...target.rating,
        id: 'station-' + i,
        name: 'Station ' + (i + 1)
      }
    }))
    let mappings: DraftMetricMapping[] = []
    let finishSave!: () => void
    const saving = new Promise<void>(resolve => {
      finishSave = resolve
    })
    let cancelled = false
    let saveAttempts = 0
    close = await mountAssessment(
      <DraftMetrics
        board={b}
        onSave={async value => {
          mappings = value
          await saving
          if (++saveAttempts === 1) throw Error('Mapping changed while saving.')
        }}
        onCancel={() => {
          cancelled = true
        }}
      />
    )
    const first = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(
      e => e.getAttribute('aria-label')?.startsWith('Saturday tryouts') === true
    )!
    await click(first.getAttribute('aria-label')!)
    const list = document.querySelector('[data-testid="choice-scene-rows"]')!
    expect(list.querySelectorAll('[role="button"]')).length(27)
    await click('Sunday tryouts · Station 26')
    await click(first.getAttribute('aria-label')!)
    const chosen = document.querySelector(
      '[data-testid="choice-scene-rows"] [aria-selected="true"]'
    )
    expect(chosen?.getAttribute('aria-label')).eq('Sunday tryouts · Station 26')
    await click('Cancel')
    await click('Save mapping')
    expect(nativeProp<boolean>(button('Cancel'), 'disabled')).eq(true)
    await click('Cancel')
    expect(cancelled).eq(false)
    await act(async () => {
      finishSave()
      await saving
    })
    expect(text()).includes('Mapping changed while saving.')
    await click('Save mapping')
    expect(saveAttempts).eq(2)
    await click('Cancel')
    expect(cancelled).eq(true)
    expect(mappings).deep.eq([
      {
        assessmentId: 'Saturday',
        ratingId: 'arm',
        targetAssessmentId: 'Sunday',
        targetRatingId: 'station-25'
      }
    ])
    expect(b.metrics.length).eq(2)
  })
  it('shows an outdated mapping and confirms the definitions currently displayed', async () => {
    const b = board()
    const source = b.metrics[0].sources[0]
    const target = b.metrics[1].sources[0]
    source.definitionKey = 'new-source-scale'
    target.definitionKey = 'target-scale'
    const old = {
      assessmentId: source.assessmentId,
      ratingId: source.rating.id,
      targetAssessmentId: target.assessmentId,
      targetRatingId: target.rating.id,
      sourceDefinition: 'previous-scale',
      targetDefinition: 'target-scale'
    }
    b.mappings = [old]
    const client = leagueDraftClient(async (_method, _path, clean) => clean(b))
    const loaded = await client.board(b.leagueId, b.id)
    let saved: DraftMetricMapping[] = []
    close = await mountAssessment(
      <DraftMetrics
        board={loaded}
        onCancel={() => {}}
        onSave={async values => {
          saved = values
        }}
      />
    )
    expect(text()).contains('Review mapping to ' + target.assessmentName)
    await click('Save mapping')
    expect(saved).deep.eq([{ ...old, sourceDefinition: 'new-source-scale' }])
  })
  it('shows ambiguous source columns for admin reconciliation and retries the same create form', async () => {
    const b = board()
    b.state = 'setup'
    b.mappingWarnings = ['Saturday: Arm and Throw']
    b.teams[1].affiliated = false
    const ids: string[] = []
    const client = {
      group: async () => ({ children: [] }),
      assessments: { search: async () => ({ items: [], nextCursor: null }) },
      drafts: {
        board: async () => ({ ...b }),
        setup: async (
          _l: string,
          _d: string,
          _v: number,
          action: string,
          data: { operationId: string }
        ) => {
          expect(action).eq('addPlayer')
          ids.push(data.operationId)
          if (ids.length === 1) {
            b.version++
            throw Error('Response lost')
          }
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    expect(text()).contains('Saturday: Arm and Throw')
    expect(text()).contains('A participating team has left')
    await click('Add player manually')
    await click('Create player')
    await click('Cancel')
    await click('Create player')
    await act(async () => {
      nativeProp<() => void>(
        document.querySelector('[aria-label="First name"]')!,
        'onRequestClose'
      )()
    })
    expect(ids).length(0)
    await click('Create player')
    await changeField('First name', 'Rod')
    await changeField('Last name', 'Carew')
    await click('Add to pool')
    expect(text()).contains('Response lost')
    await click('Add to pool')
    expect(ids).length(2)
    expect(ids[0]).to.match(/^[a-zA-Z0-9_-]+$/)
    expect(ids[1]).eq(ids[0])
    await click('Create player')
    await changeField('First name', 'Rod')
    await changeField('Last name', 'Carew')
    await click('Add to pool')
    expect(ids[2]).to.match(/^[a-zA-Z0-9_-]+$/)
    expect(ids[2]).not.eq(ids[0])
  })
  it('requires review of the latest mapping after a concurrent editor saves', async () => {
    const original = board()
    original.state = 'setup'
    const updated = {
      ...original,
      version: original.version + 1,
      mappings: [
        {
          assessmentId: 'Saturday',
          ratingId: 'arm',
          targetAssessmentId: 'Sunday',
          targetRatingId: 'arm'
        }
      ]
    }
    let current = original
    const writes: number[] = []
    const client = {
      drafts: {
        board: async () => current,
        setup: async (
          _league: string,
          _id: string,
          version: number,
          _action: string,
          data: { mappings: DraftMetricMapping[] }
        ) => {
          writes.push(version)
          if (version !== current.version) throw conflict('The draft changed.')
          expect(data.mappings).deep.eq(updated.mappings)
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    await click('Map rating columns')
    current = updated
    await click('Save mapping')
    expect(writes).deep.eq([original.version])
    expect(text()).contains('Reload the latest mappings')
    await click('Save mapping')
    expect(writes).length(1)
    await click('Reload mappings')
    expect(text()).contains('Mapped to Sunday tryouts')
    await click('Save mapping')
    expect(writes).deep.eq([original.version, updated.version])
    expect(text()).contains('Team order')
  })
  it('keeps an unavailable player out of a manager’s pick choices after refresh', async () => {
    const b = board()
    b.unavailablePlayerIds = ['ted']
    const client = {
      drafts: { board: async () => b }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="randy"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    expect(text()).contains('1 available · 0 picked')
    expect(text()).not.contains('Ted Williams')
    await click('Show all players')
    expect(text()).contains('Unavailable')
    await click('Player details for Ted Williams, League age unavailable')
    expect(text()).not.contains('Select player')
  })
  it('requires the designated manager to confirm a pick and shows other managers the warning and the read-only board', async () => {
    const b = board()
    b.canAdmin = false
    const picks: unknown[][] = []
    const client = {
      drafts: {
        board: async () => b,
        pick: async (...args: unknown[]) => {
          picks.push(args)
        }
      }
    } as unknown as TeamStationClient
    const screen = (userId: string): React.ReactElement => (
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId={userId}
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    close = await mountAssessment(screen('greg'))
    expect(text()).contains('Round 1 · Next team: Foxes')
    expect(text()).not.contains('Your turn')
    expect(text()).contains('2 available · 0 picked')
    expect(text()).contains('Available · Unrated')
    expect(text()).contains('Ratings can still change')
    await click('Player details for Ted Williams, League age unavailable')
    expect(text()).not.contains('Select player')
    await click('Done')
    await close()
    close = await mountAssessment(screen('randy'))
    expect(text()).contains('Round 1 · Your turn · Next team: Foxes')
    await click('Player details for Ted Williams, League age unavailable')
    await click('Select player')
    expect(picks).length(0)
    expect(text()).contains(
      'Confirming reserves this player and advances the turn to Foxes.'
    )
    await click('Cancel')
    await click('Player details for Ted Williams, League age unavailable')
    await click('Select player')
    await click('Confirm pick')
    expect(picks[0][2]).deep.include({
      playerId: 'ted',
      teamId: 'comets',
      proxy: false,
      version: 3
    })
  })
  it('starts a new round with the first team and ignores an undone selection when counting the remaining pool', async () => {
    const b = board()
    b.pickOrder = 'round_robin'
    b.canAdmin = false
    b.players.push({ ...b.players[1], name: 'Babe Ruth', userId: 'babe' })
    const add = (
      teamId: string,
      playerId: string,
      turn: number,
      undoneAt: string | null
    ): DraftBoard['picks'][number] => ({
      id: String(turn) + playerId,
      teamId,
      playerId,
      turn,
      undoneAt,
      actorId: 'manager',
      proxy: false,
      at: '',
      undoneBy: null
    })
    b.picks = [
      add('comets', 'ted', 1, null),
      add('foxes', 'babe', 2, 'yesterday'),
      add('foxes', 'frank', 2, null)
    ]
    const client = {
      drafts: { board: async () => b }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="randy"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    expect(text()).contains('Comets · Pick 3')
    expect(text()).contains('Round 2 · Your turn · Final pick')
    expect(text()).contains('1 available · 2 picked')
    await click('Player details for Babe Ruth, League age unavailable')
    await click('Select player')
    expect(text()).contains(
      'Confirming reserves this player and finishes the draft.'
    )
  })
  it('dismisses private player details when a refresh finds the manager has lost draft access', async () => {
    const b = board()
    b.canAdmin = false
    let revoked = false
    const client = {
      drafts: {
        board: async () => {
          if (revoked) throw notFound()
          return b
        },
        pick: async () => {
          revoked = true
          throw notFound()
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="randy"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    await click('Player details for Ted Williams, League age unavailable')
    await click('Select player')
    await click('Confirm pick')
    expect(text()).contains('Not found')
    expect(text()).not.contains('Ted Williams')
    expect(text()).not.contains('Ratings can still change')
    expect(text()).not.contains('Confirm pick')
  })
  it('blocks publication after a failed preview and loads a fresh review on retry', async () => {
    const b = board()
    let previews = 0
    const commits: unknown[][] = []
    const client = {
      drafts: {
        review: async () => {
          previews++
          if (previews === 1) throw Error('The roster preview is unavailable')
          return {
            version: 3,
            token: 'refreshed',
            unpicked: 1,
            rows: [
              {
                pickId: 'one',
                playerName: 'Ted Williams',
                teamName: 'Comets',
                status: 'add',
                recipients: []
              }
            ]
          }
        },
        confirmReview: async (...args: unknown[]) => {
          commits.push(args)
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <DraftPublication
        client={client}
        mode="publish"
        board={b}
        onDone={async () => {}}
        onCancel={() => {}}
      />
    )
    expect(text()).contains('The roster preview is unavailable')
    expect(text()).not.contains('Publish placements')
    await click('Refresh review')
    expect(text()).not.contains('The roster preview is unavailable')
    expect(text()).contains('Ted Williams')
    await click('Publish placements')
    expect(commits).length(0)
    await click('Confirm publication')
    expect(commits).deep.eq([['league', 'draft', 'publish', 3, 'refreshed']])
    expect(previews).eq(2)
  })
  it('sends only the reviewed token after explicit confirmation and disables a fully delivered family batch', async () => {
    const b = board()
    const calls: unknown[][] = []
    const review: DraftPlacementPreview = {
      version: 3,
      token: 'reviewed',
      unpicked: 1,
      rows: [
        {
          pickId: 'one',
          playerName: 'Ted Williams',
          teamName: 'Comets',
          status: 'approval',
          recipients: []
        }
      ]
    }
    const client = {
      drafts: {
        review: async () => review,
        confirmReview: async (...args: unknown[]) => {
          calls.push(args)
        }
      }
    } as unknown as TeamStationClient
    const screen = (mode: 'publish' | 'announce'): React.ReactElement => (
      <DraftPublication
        client={client}
        mode={mode}
        board={b}
        onDone={async () => {}}
        onCancel={() => {}}
      />
    )
    close = await mountAssessment(screen('publish'))
    expect(text()).contains('Approval required')
    await click('Publish placements')
    expect(calls).length(0)
    await click('Confirm publication')
    expect(calls).deep.eq([['league', 'draft', 'publish', 3, 'reviewed']])
    await close()
    review.rows[0].recipients = [{ name: 'Cal Ripken', sent: true }]
    close = await mountAssessment(screen('announce'))
    expect(text()).contains('Cal Ripken · Sent')
    await click('Send family announcements')
    expect(text()).not.contains('Confirm send')
  })
})

describe('draft administration from the league', () => {
  const waitForSearch = async (): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 200))
    })
  }
  const creator = (
    created: unknown[][],
    opened: string[]
  ): React.ReactElement => {
    const client = {
      drafts: {
        list: async () => ({ drafts: [], canAdmin: true }),
        create: async (...args: unknown[]) => {
          created.push(args)
          return { id: 'draft-new' }
        }
      },
      group: async () => ({
        children: [
          { id: 'spring', name: 'Spring', kind: 'season' },
          { id: 'fall', name: 'Fall', kind: 'season' }
        ]
      })
    } as unknown as TeamStationClient
    return (
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        userId="admin"
        onOpen={id => opened.push(id)}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
  }
  it('creates a round robin draft when the admin chooses it over snake order', async () => {
    const created: unknown[][] = []
    close = await mountAssessment(creator(created, []))
    await click('Create draft')
    await choose('Round robin')
    expect(tab('Round robin').getAttribute('aria-selected')).eq('true')
    expect(tab('Snake order').getAttribute('aria-selected')).eq('false')
    await changeField('Draft name', 'Fixed draft')
    await click('Choose season')
    await click('Spring')
    await click('Create')
    expect(created.map(args => args.slice(2))).deep.eq([
      ['Fixed draft', 'spring', 'round_robin']
    ])
  })
  it('creates a named draft in the selected season and navigates to the saved record', async () => {
    const created: unknown[][] = []
    const opened: string[] = []
    const client = {
      drafts: {
        list: async () => ({ drafts: [], canAdmin: true }),
        create: async (...args: unknown[]) => {
          created.push(args)
          return { id: 'draft-new' }
        }
      },
      group: async () => ({
        children: [
          { id: 'spring', name: 'Spring', kind: 'season' },
          { id: 'fall', name: 'Fall', kind: 'season' }
        ]
      })
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        userId="admin"
        onOpen={id => opened.push(id)}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    await click('Create draft')
    expect(tab('Snake order').getAttribute('aria-selected')).eq('true')
    await changeField('Draft name', 'Junior draft')
    await click('Choose season')
    await click('Spring')
    await click('Create')
    expect(created).length(1)
    expect(created[0].slice(2)).deep.eq(['Junior draft', 'spring', 'snake'])
    expect(opened).deep.eq(['draft-new'])
  })
  it('previews snake turns in setup and saves a different pick order before start', async () => {
    const b = board()
    b.state = 'setup'
    b.players.push(
      { ...b.players[1], name: 'Babe Ruth', userId: 'babe' },
      { ...b.players[1], name: 'Lou Gehrig', userId: 'lou' }
    )
    const setups: unknown[][] = []
    const client = {
      group: async () => ({ children: [] }),
      drafts: {
        board: async () => b,
        setup: async (...args: unknown[]) => {
          setups.push(args)
          b.pickOrder = (args[4] as { pickOrder: 'round_robin' }).pickOrder
          return { version: 4, state: 'setup' }
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    expect(text()).contains('Pick order · Comets → Foxes → Foxes → Comets')
    await choose('Snake order')
    expect(setups).length(0)
    await choose('Round robin')
    expect(setups.at(-1)?.slice(3)).deep.eq([
      'pickOrder',
      { pickOrder: 'round_robin' }
    ])
    expect(text()).contains('Pick order · Comets → Foxes → Comets → Foxes')
  })
  it('shows a manager the setup pick order without a control', async () => {
    const b = board()
    b.state = 'setup'
    b.canAdmin = false
    b.pickOrder = 'round_robin'
    const client = {
      drafts: { board: async () => b }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="randy"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    expect(text()).contains('Round robin')
    expect(document.querySelector('[role="tab"]')).eq(null)
  })
  it('reorders participating teams, handles a missing manager, and adds and removes a manual entry before start', async () => {
    const b = board()
    b.state = 'setup'
    b.teams[1].managerId = null
    b.teams[1].managerName = null
    const setups: unknown[][] = []
    const states: unknown[][] = []
    const opened: string[] = []
    const client = {
      assessments: {
        teams: async () => ({
          items: [{ id: 'owls', name: 'Owls', sources: ['Spring'] }],
          nextCursor: null
        }),
        search: async () => ({
          items: [{ id: 'andre', name: 'Andre Dawson', sources: ['Academy'] }],
          nextCursor: null
        })
      },
      group: async () => ({ children: [] }),
      drafts: {
        board: async () => b,
        setup: async (...args: unknown[]) => {
          setups.push(args)
        },
        state: async (...args: unknown[]) => {
          states.push(args)
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={id => opened.push(id)}
        onBack={() => {}}
      />
    )
    expect(text()).contains('Missing Manager/Head Coach')
    expect(text()).contains('Player sources')
    expect(text()).contains('Saturday tryoutsopen1 player')
    expect(text()).contains('Manual additions1 player')
    expect(text()).contains('1 assessment · 2 distinct players · 1 unrated')
    await click('Review Saturday tryouts')
    expect(opened).deep.eq(['Saturday'])
    await click('Move Foxes up')
    expect(setups.at(-1)?.[4]).deep.eq({
      teamIds: ['foxes', 'comets'],
      proxyTeamIds: []
    })
    await click('Allow admin proxy')
    expect(setups.at(-1)?.[4]).deep.eq({
      teamIds: ['comets', 'foxes'],
      proxyTeamIds: ['foxes']
    })
    const beforeRemoving = setups.length
    await click('Remove Foxes')
    expect(text()).contains('Remove Foxes from Spring draft?')
    await click('Cancel')
    expect(setups).length(beforeRemoving)
    await click('Remove Foxes')
    expect(setups).length(beforeRemoving)
    await click('Remove team')
    expect(setups.at(-1)?.[4]).deep.eq({
      teamIds: ['comets'],
      proxyTeamIds: []
    })
    await click('Add teams')
    await waitForSearch()
    await click('Owls, Spring')
    await click('Done')
    expect(setups.at(-1)?.[4]).deep.eq({
      teamIds: ['comets', 'foxes', 'owls'],
      proxyTeamIds: []
    })
    await click('Add player manually')
    await waitForSearch()
    await click('Andre Dawson, Academy')
    await click('Done')
    expect(setups.at(-1)?.slice(3)).deep.eq(['addPlayer', { userId: 'andre' }])
    await click('Player details for Frank Thomas, League age unavailable')
    const writesBeforeRemoval = setups.length
    await click('Remove from draft pool')
    expect(text()).contains('Remove Frank Thomas from Spring draft?')
    expect(text()).contains('assessment links')
    expect(setups).length(writesBeforeRemoval)
    await click('Cancel')
    expect(setups).length(writesBeforeRemoval)
    await click('Player details for Frank Thomas, League age unavailable')
    await click('Remove from draft pool')
    await click('Remove player')
    expect(setups.at(-1)?.slice(3)).deep.eq([
      'removePlayer',
      { userId: 'frank' }
    ])
    await click('Start draft')
    await click('Cancel')
    expect(states).length(0)
    await click('Start draft')
    await click('Confirm start')
    expect(states[0]).deep.eq(['league', 'draft', 3, 'start', undefined])
  })
  it('refreshes a rejected family preview and confirms the replacement recipient list', async () => {
    const b = board()
    const calls: string[] = []
    const preview: DraftPlacementPreview = {
      version: 5,
      token: 'preview-a',
      unpicked: 1,
      rows: [
        {
          pickId: 'p',
          playerName: 'Ted Williams',
          teamName: 'Comets',
          status: 'add',
          recipients: [{ name: 'Cal Ripken', sent: false }]
        }
      ]
    }
    const client = {
      drafts: {
        review: async () => ({ ...preview }),
        confirmReview: async (
          _league: string,
          _id: string,
          _mode: string,
          _version: number,
          token: string
        ) => {
          calls.push(token)
          if (token === 'preview-a') throw Error('Recipients changed')
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <DraftPublication
        board={b}
        client={client}
        mode="announce"
        onDone={async () => {}}
        onCancel={() => {}}
      />
    )
    await click('Send family announcements')
    await click('Confirm send')
    expect(text()).contains('Recipients changed')
    preview.token = 'preview-b'
    await click('Refresh review')
    await click('Send family announcements')
    await click('Confirm send')
    expect(calls).deep.eq(['preview-a', 'preview-b'])
  })
})

describe('live draft administration', () => {
  it('pauses, resumes, records an explicit proxy, undoes that pick and reviews publication and announcements separately', async () => {
    const b = board()
    const actions: string[] = []
    const preview: DraftPlacementPreview = {
      version: 3,
      token: 't',
      unpicked: 2,
      rows: []
    }
    let indexUnavailable = true
    const client = {
      drafts: {
        board: async () => {
          if (indexUnavailable) {
            indexUnavailable = false
            throw Error('Refresh the draft')
          }
          return b
        },
        state: async (
          _league: string,
          _id: string,
          _version: number,
          action: string,
          pickId?: string
        ) => {
          actions.push(action)
          if (action === 'undo') {
            expect(pickId).eq('admin-pick')
            b.picks[0].undoneAt = '2026-10-15'
          } else if (action === 'pause') b.state = 'paused'
          else if (action === 'resume') b.state = 'live'
          else if (action === 'finish') {
            b.state = 'finished'
            b.nextTeamId = null
          }
          b.version++
        },
        pick: async (
          _league: string,
          _id: string,
          pick: { playerId: string; teamId: string; proxy: boolean }
        ) => {
          expect(pick.proxy).eq(true)
          b.picks.push({
            id: 'admin-pick',
            turn: 1,
            teamId: pick.teamId,
            playerId: pick.playerId,
            actorId: 'admin',
            at: '2026-10-15',
            proxy: true,
            undoneAt: null,
            undoneBy: null
          })
          b.nextTeamId = 'foxes'
          b.version++
        },
        review: async () => preview,
        confirmReview: async () => {
          b.state = 'published'
          b.version++
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    expect(text()).contains('Refresh the draft')
    await click('Refresh')
    await click('Pause draft')
    await click('Confirm pause')
    await click('Resume draft')
    await click('Confirm resume')
    await click('Player details for Ted Williams, League age unavailable')
    await click('Select player')
    expect(text()).contains('this team’s behalf')
    await click('Confirm proxy pick')
    expect(text()).contains('Confirmed by admin proxy')
    expect(text()).contains('1 available · 1 picked')
    expect(text()).contains('Round 1 · Final pick')
    await click('Player details for Frank Thomas, League age unavailable')
    await click('Select player')
    expect(text()).contains(
      'Confirming reserves this player and finishes the draft.'
    )
    await click('Cancel')
    await click('Show picked players')
    expect(text()).contains('Picked by Comets')
    await click('Show available only')
    await click('Undo latest pick')
    await click('Confirm undo')
    expect(text()).contains('Undone')
    await click('Finish draft')
    expect(text()).contains('2 players remain available')
    await click('Confirm finish')
    expect(actions).deep.eq(['pause', 'resume', 'undo', 'finish'])
    await click('Review publication')
    await click('Publish placements')
    await click('Confirm publication')
    await click('Family announcements')
    expect(text()).contains('no effective placements')
    await click('Back')
  })
  it('returns from source selection and saves a metric mapping without leaving draft setup', async () => {
    const b = board()
    b.state = 'setup'
    let saved = false
    const client = {
      assessments: { list: async () => ({ assessments: [] }) },
      drafts: {
        board: async () => b,
        setup: async (
          _l: string,
          _d: string,
          _v: number,
          action: string,
          values: unknown
        ) => {
          expect(action).eq('mappings')
          expect(values).deep.eq({ mappings: [] })
          saved = true
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    await click('Add from assessments')
    expect(text()).contains('No open, completed or closed assessments')
    await click('Cancel')
    await click('Map rating columns')
    await click('Save mapping')
    expect(saved).eq(true)
    expect(text()).contains('Team order')
  })
})
