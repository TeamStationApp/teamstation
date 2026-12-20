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
import { preferMotion } from '../../test/gameFormDom'
import { ListRow } from '../components/ListRow'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { PickerDialog } from '../components/PickerDialog'
import { EXIT_MS } from '../components/stateMotion'
import { getTheme } from '../theme/ThemeContext'
import { DraftImports } from './DraftImports'
import { DraftMetrics } from './DraftMetrics'
import { DraftPool } from './DraftPool'
import { DraftPublication } from './DraftPublication'
import { sortedPlayers, sortField } from './DraftSort'
import { LeagueDraftScreen, sameBoard } from './LeagueDraftScreen'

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
/** The gap of the nearest column holding both, as a dialog's stack sets it. */
function stackGap(first: Element, second: Element): string {
  let stack = second.parentElement
  while (stack != null && !stack.contains(first)) stack = stack.parentElement
  return getComputedStyle(stack!).gap
}
const field = (label: string): Element =>
  document.querySelector('[aria-label="' + label + '"]')!
/** The teams' pictures and lines a started board asks for: none here. */
const noChoices = async (): Promise<{ teams: [] }> => ({ teams: [] })
/** A command button, its icon's name drawn before its label. */
function command(label: string): HTMLElement {
  const node = [...document.querySelectorAll<HTMLElement>('[role="button"]')]
    .filter(n => n.textContent?.trim().endsWith(label) === true)
    .at(-1)
  if (node == null) throw Error('Missing command ' + label)
  return node
}
async function pressCommand(label: string): Promise<void> {
  await act(async () => {
    command(label).click()
  })
}
/**
 * A button in a player's details: what it asks for opens once the details
 * have gone, so no modal is presented while another is still leaving.
 */
async function fromDetails(label: string): Promise<void> {
  await click(label)
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, EXIT_MS + 50))
  })
}
/** Each of these shows, one after another down the page. */
function expectInOrder(...shown: string[]): void {
  const all = text()
  let from = 0
  for (const words of shown) {
    const at = all.indexOf(words, from)
    expect(at, words + ' after ' + all.slice(Math.max(0, from - 40), from)).gte(
      0
    )
    from = at + words.length
  }
}
/** The innermost node showing exactly these words. */
const words = (shown: string): Element =>
  [...document.querySelectorAll('body *')]
    .reverse()
    .find(node => node.textContent === shown)!

describe('league draft screens', () => {
  for (const platform of ['android', 'web'] as const) {
    it(`places draft search on ${platform} and leaves the mapping screen clear`, async () => {
      const previous = Platform.OS
      try {
        Platform.OS = platform
        const b = board()
        b.state = 'setup'
        const client = {
          drafts: { board: async () => b, choices: noChoices }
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
    // An on/off setting is a switch: its own control takes the tap.
    const toggle = async (id: string): Promise<void> => {
      await act(async () => {
        target(id)!.querySelector('input')!.click()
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
    // The column is a switch, and each direction a value a tap turns over,
    // which a screen reader hears with the row.
    expect(
      target('draft-age-column')!.querySelector('input')!.getAttribute('role')
    ).eq('switch')
    const direction = (label: string): HTMLElement | null =>
      document.querySelector('[aria-label="' + label + '"]')
    expect(direction('Secondary direction, Descending')).not.eq(null)
    await press('draft-sort-direction-2')
    expect(direction('Secondary direction, Ascending')).not.eq(null)
    expect(direction('Secondary direction, Descending')).eq(null)
    await press('draft-sort-direction-1')
    await press('draft-sort-direction-3')
    await toggle('draft-age-column')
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
    await toggle('draft-age-column')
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
        choices: noChoices,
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
    expect(
      stackGap(
        words('This date sets league age for every draft in this league.'),
        document.querySelector('[data-testid="league-age-cutoff-save"]')!
      )
    ).eq('16px')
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
        expect(
          stackGap(
            words('Choose the player to add'),
            button('Create a different player with this name')
          )
        ).eq('16px')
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
    await fromDetails('Select player')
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
    expect(stackGap(first, button('Save mapping'))).eq('16px')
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
      drafts: { board: async () => b, choices: noChoices }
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
    // Show picked lists only picked players: an unavailable one stays out.
    await choose('Show picked')
    expect(text()).not.contains('Ted Williams')
    expect(text()).contains('No matching players.')
    await choose('Show available')
    expect(text()).not.contains('Ted Williams')
    expect(text()).contains('Frank Thomas')
  })
  it('requires the designated manager to confirm a pick and shows other managers the warning and the read-only board', async () => {
    const b = board()
    b.canAdmin = false
    const picks: unknown[][] = []
    const client = {
      drafts: {
        choices: noChoices,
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
    expect(text()).contains('Current pick · #1')
    expect(text()).contains('Next team: Round 1 Pick #2')
    expect(text()).not.contains('Your turn')
    expect(text()).contains('2 available · 0 picked')
    expect(text()).contains('Available · Unrated')
    expect(text()).contains('Ratings can still change')
    await click('Player details for Ted Williams, League age unavailable')
    expect(text()).not.contains('Select player')
    await click('Done')
    await close()
    close = await mountAssessment(screen('randy'))
    expect(text()).contains('Current pick · #1 · Your turn')
    expect(text()).contains('Next team: Round 1 Pick #2')
    await click('Player details for Ted Williams, League age unavailable')
    await fromDetails('Select player')
    expect(picks).length(0)
    expect(text()).contains(
      'Confirming reserves this player and advances the turn to Foxes.'
    )
    await click('Cancel')
    await click('Player details for Ted Williams, League age unavailable')
    await fromDetails('Select player')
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
      drafts: { board: async () => b, choices: noChoices }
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
    expect(text()).contains('Current pick · #3 · Your turn')
    expect(text()).contains('Final pick')
    expect(text()).not.contains('Next team')
    expect(text()).contains('1 available · 2 picked')
    await click('Player details for Babe Ruth, League age unavailable')
    await fromDetails('Select player')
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
        choices: noChoices,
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
    await fromDetails('Select player')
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
  it('creates a new draft as snake, with no pick order in the dialog and its season list as a page inside it', async () => {
    const created: unknown[][] = []
    close = await mountAssessment(creator(created, []))
    await click('Create draft')
    // The dialog has no pick order: Step 4 of the setup chooses it.
    expect(document.querySelector('[role="tab"]')).eq(null)
    expect(text()).not.contains('Snake order')
    expect(text()).not.contains('Round robin')
    await changeField('Draft name', 'Fixed draft')
    await click('Choose season')
    // The season list replaces the form inside the same dialog.
    expect(text()).contains('Spring')
    expect(document.querySelector('[aria-label="Draft name"]')).eq(null)
    await click('Back')
    expect((field('Draft name') as HTMLInputElement).value).eq('Fixed draft')
    await click('Choose season')
    await click('Spring')
    expect(button('Spring')).not.eq(null)
    await click('Create')
    expect(created.map(args => args.slice(2))).deep.eq([
      ['Fixed draft', 'spring', 'snake']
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
    // A gap between the name and the season, and above Create.
    expect(stackGap(field('Draft name'), button('Choose season'))).eq('16px')
    expect(stackGap(field('Draft name'), button('Create'))).eq('16px')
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
    expect(text()).contains('Comets → Foxes → Foxes → Comets')
    await choose('Snake order')
    expect(setups).length(0)
    await choose('Round robin')
    expect(setups.at(-1)?.slice(3)).deep.eq([
      'pickOrder',
      { pickOrder: 'round_robin' }
    ])
    expect(text()).contains('Comets → Foxes → Comets → Foxes')
  })
  it('shows a manager the setup pick order without a control', async () => {
    const b = board()
    b.state = 'setup'
    b.canAdmin = false
    b.pickOrder = 'round_robin'
    const client = {
      drafts: { board: async () => b, choices: noChoices }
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
  it('shows the sources and a missing manager, removes a pool player through a red confirmation and starts the draft', async () => {
    const b = board()
    b.state = 'setup'
    b.teams[1].managerId = null
    b.teams[1].managerName = null
    const setups: unknown[][] = []
    const states: unknown[][] = []
    const opened: string[] = []
    const client = {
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
    // The sources sit in Step 2's card, under its add rows.
    expect(text()).not.contains('Player sources')
    expectInOrder(
      'Choose players',
      'Add players from assessments',
      'Add player manually',
      'Map rating columns',
      'Saturday tryouts',
      'Manual additions',
      'Select teams and order'
    )
    expect(text()).contains('Saturday tryoutsopen1 player')
    expect(text()).contains('Manual additions1 player')
    expect(text()).contains('1 assessment · 2 distinct players · 1 unrated')
    await click('Review Saturday tryouts')
    expect(opened).deep.eq(['Saturday'])
    await click('Player details for Frank Thomas, League age unavailable')
    const writesBeforeRemoval = setups.length
    expect(
      nativeProp<string>(button('Remove from draft pool'), 'textColor')
    ).eq(getTheme().dangerColor)
    await fromDetails('Remove from draft pool')
    expect(text()).contains('Remove Frank Thomas from Spring draft?')
    expect(text()).contains('assessment links')
    expect(setups).length(writesBeforeRemoval)
    await click('Cancel')
    expect(setups).length(writesBeforeRemoval)
    await click('Player details for Frank Thomas, League age unavailable')
    await fromDetails('Remove from draft pool')
    expect(nativeProp<string>(button('Remove player'), 'color')).eq(
      getTheme().dangerColor
    )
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
    // Both teams have their manager and allow an admin proxy.
    for (const team of b.teams) team.allowProxy = true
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
        choices: noChoices,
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
    await pressCommand('Pause draft')
    await click('Confirm pause')
    await pressCommand('Resume draft')
    await click('Confirm resume')
    await click('Player details for Ted Williams, League age unavailable')
    await fromDetails('Select player')
    expect(text()).contains('this team’s behalf')
    await click('Confirm proxy pick')
    expect(text()).contains('Confirmed by admin proxy')
    expect(text()).contains('1 available · 1 picked')
    expect(text()).contains('Current pick · #2')
    expect(text()).contains('Final pick')
    await click('Player details for Frank Thomas, League age unavailable')
    await fromDetails('Select player')
    expect(text()).contains(
      'Confirming reserves this player and finishes the draft.'
    )
    await click('Cancel')
    await choose('Show picked')
    expect(text()).contains('Picked by Comets')
    expect(text()).not.contains('Frank Thomas')
    await choose('Show available')
    await pressCommand('Undo latest pick')
    await click('Confirm undo')
    // The history lists accepted picks only: the undone one leaves it.
    expect(text()).not.contains('Confirmed by admin proxy')
    expect(text()).not.contains('Pick history')
    expect(text()).contains('2 available · 0 picked')
    await pressCommand('Finish draft')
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
  it('returns from source selection and saves a metric mapping without leaving draft setup, and says when no assessment is open or closed (D4)', async () => {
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
    await click('Add players from assessments')
    expect(text()).contains('No open or closed assessments.')
    await click('Cancel')
    await click('Map rating columns')
    await click('Save mapping')
    expect(saved).eq(true)
    expect(text()).contains('Team order')
  })
})

describe('draft setup lists', () => {
  /** Puts back the test page's Reduce Motion, for a test that turned it off. */
  let restoreMotion: (() => void) | undefined
  afterEach(() => {
    restoreMotion?.()
    restoreMotion = undefined
  })
  const pause = async (ms = 200): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  interface Write {
    version: number
    action: string
    data: Record<string, unknown>
  }
  /**
   * A league administrator's setup board whose writes change it as the
   * server's do: each answers the next version, and one made on an older
   * version is refused.
   */
  // The fixture exposes its typed doubles for each scenario.
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function setupDraft() {
    const b = board()
    b.state = 'setup'
    b.teams[1].managerId = null
    b.teams[1].managerName = null
    const writes: Write[] = []
    const choices: string[] = []
    let boards = 0
    const names = new Map(b.teams.map(t => [t.teamId, t.name]))
    const client = {
      group: async () => ({ children: [] }),
      assessments: {
        search: async () => ({
          items: [
            { id: 'andre', name: 'Andre Dawson', sources: ['Academy'] },
            { id: 'babe', name: 'Babe Ruth', sources: [] }
          ],
          nextCursor: null
        })
      },
      drafts: {
        board: async () => {
          boards++
          return { ...b, teams: [...b.teams] }
        },
        // Add teams' and Add player manually's rows: emblems and lines.
        choices: async (_league: string, _draft: string, kind: string) => {
          choices.push(kind)
          return kind === 'team'
            ? {
                teams: b.teams.map(t => ({
                  teamId: t.teamId,
                  imageUrl: 'https://cdn.example.test/' + t.teamId + '.png',
                  cityLine: 'Home of ' + t.name,
                  associations: t.name + ' Spring · Demo League'
                }))
              }
            : {
                players: b.players.map(p => ({
                  userId: p.userId,
                  avatarUrl: null,
                  associations: 'Guardian of ' + p.name
                }))
              }
        },
        teams: async () => ({
          items: [
            {
              id: 'comets',
              name: 'Comets',
              sources: [],
              imageUrl: null,
              cityLine: 'Demo City',
              associations: 'Spring · Demo League'
            },
            {
              id: 'owls',
              name: 'Owls',
              sources: [],
              imageUrl: null,
              cityLine: 'Other City',
              associations: 'Spring'
            }
          ],
          nextCursor: null
        }),
        setup: async (
          _league: string,
          _draft: string,
          version: number,
          action: string,
          data: Record<string, unknown>
        ) => {
          writes.push({ version, action, data })
          if (version !== b.version) throw conflict('The draft changed.')
          if (action === 'teams') {
            const ids = data.teamIds as string[]
            const proxies = data.proxyTeamIds as string[]
            b.teams = ids.map(teamId => ({
              ...(b.teams.find(t => t.teamId === teamId) ?? {
                teamId,
                managerId: null,
                managerName: null
              }),
              name: names.get(teamId) ?? 'Owls',
              allowProxy: proxies.includes(teamId)
            }))
          } else if (action === 'addPlayer')
            b.players.push({
              userId: data.userId as string,
              name: data.userId as string,
              sources: [],
              notes: [],
              combined: {}
            })
          else if (action === 'removePlayer')
            b.players = b.players.filter(p => p.userId !== data.userId)
          b.version++
          return { version: b.version, state: b.state }
        }
      }
    } as unknown as TeamStationClient
    const mount = async (userId = 'admin'): Promise<void> => {
      close = await mountAssessment(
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
    }
    return { b, writes, client, mount, choices, boards: () => boards }
  }
  /** The switch labelled so, as React Native Web draws it. */
  const switchOf = (label: string): HTMLInputElement => {
    const node = document.querySelector('[aria-label="' + label + '"]')
    if (node == null) throw Error('Missing switch ' + label)
    return node.matches('input')
      ? (node as HTMLInputElement)
      : node.querySelector('input')!
  }
  const isOn = (label: string): boolean => switchOf(label).matches(':checked')
  /** Whether a pool row is added: its switch is on, labelled to remove it. */
  const added = (name: string): boolean =>
    document.querySelector('[aria-label="Remove ' + name + '"]') != null
  const saveEnabled = (): boolean =>
    button('Save').getAttribute('aria-disabled') !== 'true'
  const press = async (node: HTMLElement): Promise<void> => {
    await act(async () => {
      node.click()
    })
  }
  const searchRows = (): string[] =>
    [...document.querySelectorAll('[data-testid="search-result-row"]')].map(
      row =>
        row.querySelector('[data-testid="search-result-name"]')?.textContent ??
        ''
    )
  const teamRow = (teamId: string): HTMLElement =>
    document.querySelector<HTMLElement>(
      '[data-testid="draft-team-row-' + teamId + '"]'
    )!
  const orderRow = (index: number): HTMLElement =>
    document.querySelector<HTMLElement>(
      '[data-roster-target="draft-team-' + index + '"]'
    )!
  const order = (): string[] =>
    [...document.querySelectorAll('[data-testid^="draft-team-row-"]')].map(
      row => row.getAttribute('data-testid')!.slice('draft-team-row-'.length)
    )
  async function key(node: HTMLElement, name: string): Promise<void> {
    await act(async () => {
      node.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: name, bubbles: true })
      )
    })
  }

  it('lists the team order with a grip, the manager, a proxy switch in its column and a red remove badge', async () => {
    const f = setupDraft()
    await f.mount()
    expect(order()).deep.eq(['comets', 'foxes'])
    for (const [id, name] of [
      ['comets', 'Comets'],
      ['foxes', 'Foxes']
    ]) {
      const row = teamRow(id)
      const grip = row.querySelector('[data-roster-grip]')!
      expect(grip.textContent).eq('≡')
      expect(grip.querySelector('[aria-label="Drag ' + name + '"]')).not.eq(
        null
      )
      const badge = row.querySelector<HTMLElement>(
        '[aria-label="Remove ' + name + '"]'
      )!
      expect(badge.getAttribute('role')).eq('button')
      expect(badge.textContent).eq('close')
    }
    expect(teamRow('comets').textContent).contains('1. Comets')
    expect(teamRow('comets').textContent).contains('Randy Johnson')
    expect(teamRow('comets').textContent).not.contains('Allow proxy')
    // The switch sits in the Allow proxy column, right of the team's words;
    // the column's heading, not the row, names it.
    const missing = words('Missing Manager/Head Coach')
    expect(teamRow('foxes').contains(missing)).eq(true)
    const proxy = missing.parentElement!.nextElementSibling!
    expect(proxy.textContent).eq('')
    expect(proxy.contains(switchOf('Allow proxy for Foxes'))).eq(true)
    expect(isOn('Allow proxy for Foxes')).eq(false)
    for (const gone of ['Move up', 'Move down', 'Remove', 'Remove proxy'])
      expect(() => button(gone)).to.throw()
    expect(
      [...document.querySelectorAll('[aria-label^="Move "]')].map(n =>
        n.getAttribute('aria-label')
      )
    ).deep.eq([])
  })

  it('saves the order once when a row is dropped or moved by the keyboard or a screen reader, sliding the rows a keyboard drop passes', async () => {
    // The slide it checks is the full one, not Reduce Motion's short one,
    // which can end before the frames below are read.
    restoreMotion = preferMotion(false)
    const f = setupDraft()
    await f.mount()
    const box = (index: number): DOMRect => {
      const rect = { x: 0, y: index * 60, width: 300, height: 56 }
      return {
        ...rect,
        top: rect.y,
        left: rect.x,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
        toJSON: () => rect
      }
    }
    const pointer = async (
      node: Element,
      type: string,
      at: { x: number; y: number }
    ): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: at.x,
        clientY: at.y,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        node.dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }
    // Each row is laid out where the order puts it.
    const rows = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>(
        '[data-roster-target^="draft-team-"]'
      )
    ]
    for (const row of rows())
      row.getBoundingClientRect = () => box(rows().indexOf(row))
    /**
     * The teams whose rows are drawn above the rows beside them: some box
     * around the row, inside the list, is stacked above its siblings.
     */
    const drawnAbove = (teamIds: string[]): string[] =>
      teamIds.filter(teamId => {
        const list = document.querySelector('[data-testid="draft-team-order"]')
        for (
          let box: HTMLElement | null = teamRow(teamId);
          box != null && box !== list;
          box = box.parentElement
        )
          if (Number(box.style.zIndex) > 0) return true
        return false
      })
    /** The teams drawn above the rest, each frame `offsets` keeps. */
    let above: string[][] = []
    /**
     * How far each team's row is drawn from its place, each frame from the
     * first one that is not in place.
     */
    const offsets = async (teamIds: string[]): Promise<number[][]> => {
      above = []
      const slid = teamIds.map(teamId =>
        teamRow(teamId).closest<HTMLElement>('[data-roster-target] > *')!
      )
      const seen: number[][] = []
      await act(async () => {
        const end = performance.now() + 400
        while (performance.now() < end) {
          const tops = slid.map(one =>
            one.style.top === '' ? 0 : Number.parseFloat(one.style.top)
          )
          if (seen.length > 0 || tops.some(top => top !== 0)) {
            seen.push(tops)
            above.push(drawnAbove(teamIds))
          }
          await new Promise(resolve => requestAnimationFrame(resolve))
        }
      })
      return teamIds.map((_, index) => seen.map(tops => tops[index]))
    }
    // Foxes, the second, dropped on the top of the first row: first.
    const foxes = orderRow(1)
    await pointer(foxes, 'pointerdown', { x: 20, y: 88 })
    await pointer(foxes, 'pointermove', { x: 20, y: 100 })
    await pause()
    await pointer(foxes, 'pointermove', { x: 20, y: 4 })
    await pointer(foxes, 'pointerup', { x: 20, y: 4 })
    // The drag made room as it went: nothing slides at the drop.
    expect(await offsets(['foxes', 'comets'])).deep.eq([[], []])
    expect(drawnAbove(['foxes', 'comets'])).deep.eq([])
    await pause()
    expect(f.writes).deep.eq([
      {
        version: 3,
        action: 'teams',
        data: { teamIds: ['foxes', 'comets'], proxyTeamIds: [] }
      }
    ])
    expect(order()).deep.eq(['foxes', 'comets'])
    expect(teamRow('foxes').textContent).contains('1. Foxes')
    // The keyboard: Space lifts Comets, an arrow moves it, Enter drops it.
    await key(orderRow(1), ' ')
    await key(orderRow(1), 'ArrowUp')
    await key(orderRow(1), 'Enter')
    expect(f.writes.at(-1)).deep.eq({
      version: 4,
      action: 'teams',
      data: { teamIds: ['comets', 'foxes'], proxyTeamIds: [] }
    })
    // Nothing made room for it, so Comets slides up from its old place and
    // Foxes down from its own, each easing to a stop without overshooting.
    const [up, down] = await offsets(['comets', 'foxes'])
    expect(up[0]).greaterThan(0)
    expect(up[0]).lessThanOrEqual(60)
    expect(down[0]).lessThan(0)
    expect(down[0]).greaterThanOrEqual(-60)
    expect(up.at(-1)).eq(0)
    expect(down.at(-1)).eq(0)
    for (let i = 1; i < up.length; i++) {
      expect(up[i]).within(0, up[i - 1])
      expect(down[i]).within(down[i - 1], 0)
    }
    // While they pass, Comets, the row dropped, is drawn above Foxes, never
    // beneath it, and once at rest both stack as before.
    up.forEach((top, i) => {
      if (top > 0) expect(above[i], 'frame ' + i).deep.eq(['comets'])
    })
    await pause()
    expect(drawnAbove(['comets', 'foxes'])).deep.eq([])
    // A screen reader's Move down, as the native row's increment action.
    await act(async () => {
      nativeProp<(delta: number) => void>(orderRow(0), 'onReorder')(1)
    })
    expect(f.writes.at(-1)?.data).deep.eq({
      teamIds: ['foxes', 'comets'],
      proxyTeamIds: []
    })
    // Moving the first row up changes nothing, and writes nothing.
    await act(async () => {
      nativeProp<(delta: number) => void>(orderRow(0), 'onReorder')(-1)
    })
    expect(f.writes).length(3)
    expect(order()).deep.eq(['foxes', 'comets'])
  })

  // After a touch a browser sends the emulated mouse events, whose mouseup
  // ends React Native Web's wait for them: without it, the next suite's
  // mouse presses are taken for them and ignored.
  afterEach(async () => {
    await act(async () => {
      document.body.dispatchEvent(
        new window.MouseEvent('mouseup', { bubbles: true })
      )
    })
  })
  /** A one-finger touch event of `type` at `y`, dispatched on `node`. */
  async function touch(node: Element, type: string, y: number): Promise<Event> {
    const e = new window.Event(type, { bubbles: true, cancelable: true })
    const point = { identifier: 1, clientX: 20, clientY: y }
    const lifted = type === 'touchend' || type === 'touchcancel'
    Object.defineProperties(e, {
      touches: { value: lifted ? [] : [point] },
      changedTouches: { value: [point] }
    })
    await act(async () => {
      node.dispatchEvent(e)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    return e
  }
  /** Whether the draft page scrolls: not while a row is held. */
  const pageScrolls = (): boolean =>
    getComputedStyle(
      document.querySelector<HTMLElement>('[data-testid="draft-page"]')!
    ).overflowY !== 'hidden'
  const lifted = (): boolean =>
    document.querySelector('[data-testid="Roster dragged card"]') != null

  it('T6: leaves a touch on a team row’s body to the page and marks the grip', async () => {
    const f = setupDraft()
    await f.mount()
    for (let i = 0; i < 2; i++) {
      expect(orderRow(i).style.touchAction).eq('auto')
      expect(orderRow(i).querySelector('[data-roster-grip]')).not.eq(null)
    }
  })

  it('T7: lifts a team row after a held touch or at once from its grip, never from a swipe', async () => {
    const f = setupDraft()
    await f.mount()
    const body = words('1. Comets')
    // A swipe that starts on the name scrolls the page: no lift, ever.
    await touch(body, 'touchstart', 20)
    const swipe = await touch(body, 'touchmove', 60)
    expect(swipe.defaultPrevented).eq(false)
    await pause(600)
    expect(lifted()).eq(false)
    expect(pageScrolls()).eq(true)
    await touch(body, 'touchend', 60)
    // A touch held still lifts the row once the hold's time is up.
    await touch(body, 'touchstart', 20)
    await pause(200)
    expect(pageScrolls()).eq(true)
    await pause(400)
    expect(lifted()).eq(true)
    await touch(body, 'touchend', 20)
    expect(lifted()).eq(false)
    // The grip lifts the row as the touch lands.
    const grip = orderRow(1).querySelector('[data-roster-grip]')!
    await touch(grip, 'touchstart', 80)
    expect(pageScrolls()).eq(false)
    await pause(50)
    expect(lifted()).eq(true)
    await touch(grip, 'touchcancel', 80)
    expect(lifted()).eq(false)
    expect(f.writes).deep.eq([])
  })

  it('T8: holds the draft page still while a team row is held, and lets it scroll after a drop or a cancel', async () => {
    const f = setupDraft()
    await f.mount()
    const box = (index: number): DOMRect => {
      const rect = { x: 0, y: index * 60, width: 300, height: 56 }
      return {
        ...rect,
        top: rect.y,
        left: rect.x,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
        toJSON: () => rect
      }
    }
    for (let i = 0; i < 2; i++) orderRow(i).getBoundingClientRect = () => box(i)
    expect(pageScrolls()).eq(true)
    // Foxes, held, then dropped on the top of the first row.
    const foxes = words('2. Foxes')
    await touch(foxes, 'touchstart', 88)
    await pause(600)
    expect(pageScrolls()).eq(false)
    const drag = await touch(foxes, 'touchmove', 60)
    expect(drag.defaultPrevented).eq(true)
    await touch(foxes, 'touchmove', 4)
    await pause()
    expect(pageScrolls()).eq(false)
    await touch(foxes, 'touchend', 4)
    await pause()
    expect(pageScrolls()).eq(true)
    expect(order()).deep.eq(['foxes', 'comets'])
    expect(f.writes.map(w => w.data.teamIds)).deep.eq([['foxes', 'comets']])
    // Held again, and called off.
    const comets = words('2. Comets')
    await touch(comets, 'touchstart', 88)
    await pause(600)
    expect(pageScrolls()).eq(false)
    await touch(comets, 'touchcancel', 88)
    expect(pageScrolls()).eq(true)
    expect(f.writes).length(1)
  })

  it('reads the board on no poll while a team row is held, and keeps a board read unchanged', async () => {
    const realInterval = globalThis.setInterval
    const refreshes: Array<() => void> = []
    // The board's 4-second refresh, run by hand.
    globalThis.setInterval = ((handler: () => void, ms?: number) => {
      if (ms === 4000) {
        refreshes.push(handler)
        return 0
      }
      return realInterval(handler, ms)
    }) as typeof setInterval
    try {
      const f = setupDraft()
      await f.mount()
      const poll = async (): Promise<void> => {
        await act(async () => {
          refreshes.at(-1)!()
        })
        await pause()
      }
      const before = f.boards()
      const grip = orderRow(1).querySelector<HTMLElement>('[data-roster-grip]')!
      await touch(grip, 'touchstart', 80)
      expect(pageScrolls()).eq(false)
      await poll()
      expect(f.boards()).eq(before)
      await touch(grip, 'touchcancel', 80)
      expect(pageScrolls()).eq(true)
      await poll()
      expect(f.boards()).eq(before + 1)
      expect(order()).deep.eq(['comets', 'foxes'])
    } finally {
      globalThis.setInterval = realInterval
    }
  })

  it('takes a board read again with nothing changed as the same board', () => {
    const b = board()
    const copy = JSON.parse(JSON.stringify(b)) as DraftBoard
    expect(sameBoard(b, copy)).eq(true)
    expect(sameBoard(null, copy)).eq(false)
    expect(sameBoard(b, { ...copy, version: copy.version + 1 })).eq(false)
    expect(sameBoard(b, { ...copy, players: copy.players.slice(1) })).eq(false)
  })

  it('confirms the remove badge with a red Remove team and saves the order without the team', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Remove Foxes')
    expect(text()).contains('Remove Foxes from Spring draft?')
    expect(text()).contains('lose its place in the order')
    expect(nativeProp<string>(button('Remove team'), 'color')).eq(
      getTheme().dangerColor
    )
    await click('Cancel')
    expect(f.writes).length(0)
    await click('Remove Foxes')
    await click('Remove team')
    expect(f.writes).deep.eq([
      {
        version: 3,
        action: 'teams',
        data: { teamIds: ['comets'], proxyTeamIds: [] }
      }
    ])
    // The removed team's row collapses away before it is gone.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, EXIT_MS + 30))
    })
    expect(order()).deep.eq(['comets'])
  })

  it('allows and then stops a league admin proxy with the switch, one teams write each', async () => {
    const f = setupDraft()
    await f.mount()
    await press(switchOf('Allow proxy for Foxes'))
    expect(f.writes).deep.eq([
      {
        version: 3,
        action: 'teams',
        data: { teamIds: ['comets', 'foxes'], proxyTeamIds: ['foxes'] }
      }
    ])
    expect(isOn('Allow proxy for Foxes')).eq(true)
    await press(switchOf('Allow proxy for Foxes'))
    expect(f.writes.at(-1)).deep.eq({
      version: 4,
      action: 'teams',
      data: { teamIds: ['comets', 'foxes'], proxyTeamIds: [] }
    })
    expect(isOn('Allow proxy for Foxes')).eq(false)
    expect(() => button('Remove proxy')).to.throw()
  })

  it('shows a manager the order without grips, switches or badges, and everyone the read-only order once the draft starts', async () => {
    const f = setupDraft()
    f.b.canAdmin = false
    f.b.teams[1].allowProxy = true
    await f.mount('randy')
    expect(order()).deep.eq(['comets', 'foxes'])
    expect(teamRow('foxes').textContent).contains('League admin proxy')
    const bare = (): void => {
      expect(document.querySelectorAll('[data-roster-grip]')).length(0)
      expect(document.querySelector('[aria-label="Remove Comets"]')).eq(null)
      expect(text()).not.contains('Allow proxy')
    }
    bare()
    await close?.()
    const live = setupDraft()
    live.b.state = 'live'
    await live.mount()
    bare()
    // Once started, even an admin reads the order, in Draft settings.
    expect(order()).deep.eq(['comets', 'foxes'])
    expect(text().indexOf('Team order')).gt(text().indexOf('Draft settings'))
  })

  it('adds teams with Search rows and switches, removes one after the red warning, and appends the added team to the order (D3)', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Add teams')
    await pause()
    // Those in the draft first, then the season's teams, as Search draws them.
    expect(searchRows()).deep.eq(['Foxes', 'Comets', 'Owls'])
    expect(text()).contains('Demo City')
    expect(text()).contains('Spring · Demo League')
    expect(text()).not.contains('Added')
    // A switch on each row, on for a team in the draft, in place of a red X.
    expect(document.querySelectorAll('[data-testid="pool-row-switch"]')).length(
      3
    )
    expect(isOn('Remove Foxes')).eq(true)
    expect(isOn('Add Owls')).eq(false)
    expect(added('Comets')).eq(true)
    expect(added('Foxes')).eq(true)
    expect(added('Owls')).eq(false)
    await click('Owls, Spring')
    await press(switchOf('Remove Foxes'))
    // The removed row fades out where it is, then leaves the list.
    expect(searchRows()).contains('Foxes')
    await pause()
    expect(searchRows()).not.contains('Foxes')
    expect(added('Owls')).eq(true)
    expect(added('Foxes')).eq(false)
    await click('Save')
    expect(f.writes).length(0)
    expect(text()).contains('Remove Foxes from Spring draft?')
    expect(text()).contains('its manager will lose access through this team')
    expect(nativeProp<string>(button('Remove'), 'color')).eq(
      getTheme().dangerColor
    )
    await click('Remove')
    expect(f.writes).deep.eq([
      {
        version: 3,
        action: 'teams',
        data: { teamIds: ['comets', 'owls'], proxyTeamIds: [] }
      }
    ])
    expect(text()).contains('Team order')
    expect(order()).deep.eq(['comets', 'owls'])
  })

  it('D1: shows the draft’s teams with their emblems and lines from choices, read once however often the board refreshes, and Save only once changed', async () => {
    const realInterval = globalThis.setInterval
    const refreshes: Array<() => void> = []
    // The board's 4-second refresh, run by hand.
    globalThis.setInterval = ((handler: () => void, ms?: number) => {
      if (ms === 4000) {
        refreshes.push(handler)
        return 0
      }
      return realInterval(handler, ms)
    }) as typeof setInterval
    try {
      const f = setupDraft()
      await f.mount()
      await click('Add teams')
      await pause()
      expect(f.choices).deep.eq(['team'])
      const row = (name: string): HTMLElement =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="search-result-row"]'
          )
        ].find(
          node =>
            node.querySelector('[data-testid="search-result-name"]')
              ?.textContent === name
        )!
      // Foxes is drawn from what choices read; Comets, which the season's
      // team search also answers, as that answer draws it.
      expect(row('Foxes').textContent).contains('Home of Foxes')
      expect(row('Foxes').textContent).contains('Foxes Spring · Demo League')
      expect(row('Foxes').innerHTML).contains(
        'https://cdn.example.test/foxes.png'
      )
      expect(row('Comets').textContent).contains('Spring · Demo League')
      expect(saveEnabled()).eq(false)
      // Three refreshes, each answering a new board: the board is read
      // three more times, the choices never again.
      const before = f.boards()
      for (let at = 0; at < 3; at++) {
        f.b.version++
        await act(async () => {
          refreshes.at(-1)!()
        })
        await pause()
      }
      expect(f.boards()).eq(before + 3)
      expect(f.choices).deep.eq(['team'])
      expect(row('Foxes').textContent).contains('Home of Foxes')
      // An add, or a removal, is a change; undone, it is none.
      await click('Owls, Spring')
      expect(saveEnabled()).eq(true)
      await press(switchOf('Remove Owls'))
      expect(saveEnabled()).eq(false)
      await press(switchOf('Remove Comets'))
      expect(saveEnabled()).eq(true)
    } finally {
      globalThis.setInterval = realInterval
    }
  })

  it('D2: puts the round create button beside Add player manually’s field, opening the create dialog', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Add player manually')
    await pause()
    expect(f.choices).deep.eq(['player'])
    expect(text()).contains('Guardian of Ted Williams')
    const create = button('Create player')
    const input = document.querySelector('[aria-label="Search players"]')!
    expect(create.parentElement!.contains(input)).eq(true)
    expect(
      input.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.eq(0)
    await click('Create player')
    expect(document.querySelector('[aria-label="First name"]')).not.eq(null)
  })

  it('warns once for several teams removed, and writes nothing on Cancel', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Add teams')
    await pause()
    await press(switchOf('Remove Comets'))
    await press(switchOf('Remove Foxes'))
    await click('Save')
    expect(text()).contains('Remove 2 teams from Spring draft?')
    expect(text()).contains('lose their places in the order')
    await click('Cancel')
    expect(f.writes).length(0)
    // The warning's Cancel leaves the removals staged.
    expect(added('Comets')).eq(false)
    await click('Owls, Spring')
    await click('Cancel')
    expect(f.writes).length(0)
    expect(order()).deep.eq(['comets', 'foxes'])
  })

  it('adds and removes pool players, each write on the version the last one answered (D3)', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Add player manually')
    await pause()
    expect(text()).contains('Add players')
    expect(searchRows()).deep.eq([
      'Ted Williams',
      'Frank Thomas',
      'Andre Dawson',
      'Babe Ruth'
    ])
    expect(added('Ted Williams')).eq(true)
    expect(added('Frank Thomas')).eq(true)
    expect(added('Andre Dawson')).eq(false)
    await click('Andre Dawson, Academy')
    await click('Babe Ruth')
    // Frank was added by hand and has no ratings: no warning.
    await press(switchOf('Remove Frank Thomas'))
    await click('Save')
    expect(f.writes).deep.eq([
      { version: 3, action: 'addPlayer', data: { userId: 'andre' } },
      { version: 4, action: 'addPlayer', data: { userId: 'babe' } },
      { version: 5, action: 'removePlayer', data: { userId: 'frank' } }
    ])
    expect(text()).contains('Draft pool · 3')
    await click('Add player manually')
    await pause()
    await click('Cancel')
    expect(f.writes).length(3)
  })

  it('confirms removing a rated pool player in red, and writes nothing when that is cancelled', async () => {
    const f = setupDraft()
    f.b.players[1].combined = { arm: { value: 1, contributors: 1 } }
    await f.mount()
    await click('Add player manually')
    await pause()
    await press(switchOf('Remove Ted Williams'))
    await click('Save')
    expect(text()).contains('Remove Ted Williams from Spring draft?')
    expect(text()).contains('Ted Williams has draft ratings or a pick')
    expect(text()).contains('also removes their assessment links')
    expect(nativeProp<string>(button('Remove'), 'color')).eq(
      getTheme().dangerColor
    )
    await click('Cancel')
    expect(f.writes).length(0)
    await press(switchOf('Remove Frank Thomas'))
    await click('Save')
    expect(text()).contains('Remove 2 players from Spring draft?')
    expect(text()).contains('Ted Williams, Frank Thomas have draft ratings')
    await click('Remove')
    expect(f.writes).deep.eq([
      { version: 3, action: 'removePlayer', data: { userId: 'ted' } },
      { version: 4, action: 'removePlayer', data: { userId: 'frank' } }
    ])
    expect(text()).contains('Draft pool · 0')
  })

  it('reads the board again after a refused pool write, and Save then adds only what is still missing', async () => {
    const f = setupDraft()
    const write = f.client.drafts.setup
    let interfered = false
    f.client.drafts.setup = async (...args) => {
      const answer = await write(...args)
      // Another administrator edits the draft just after the first add.
      if (!interfered) {
        interfered = true
        f.b.version++
      }
      return answer
    }
    await f.mount()
    await click('Add player manually')
    await pause()
    await click('Andre Dawson, Academy')
    await click('Babe Ruth')
    await click('Save')
    expect(f.writes.map(w => [w.version, w.data.userId])).deep.eq([
      [3, 'andre'],
      [4, 'babe']
    ])
    expect(text()).contains('The draft changed.')
    expect(text()).contains('Add players')
    // The board read again shows Andre in the pool.
    expect(added('Andre Dawson')).eq(true)
    await click('Save')
    expect(f.writes.map(w => [w.version, w.data.userId])).deep.eq([
      [3, 'andre'],
      [4, 'babe'],
      [5, 'babe']
    ])
    expect(text()).contains('Draft pool · 4')
  })

  it('chooses assessments and preview players with switches instead of Selected pills', async () => {
    const b = board()
    const saturday = { ...fieldExample().assessment, id: 'Saturday' }
    const sunday = { ...saturday, id: 'Sunday', name: 'Sunday tryouts' }
    let call: unknown[] = []
    const client = {
      assessments: { list: async () => ({ assessments: [saturday, sunday] }) },
      drafts: {
        importPreview: async () => ({
          sources: [saturday, sunday],
          metrics: b.metrics,
          players: b.players.map(p => ({
            ...p,
            inPool: p.userId === 'ted',
            sources: [{ id: saturday.id, number: 10 }]
          }))
        }),
        setup: async (...args: unknown[]) => {
          call = args
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <DraftImports
        client={client}
        board={b}
        onDone={async () => {}}
        onCancel={() => {}}
      />
    )
    expect(text()).not.contains('Selected')
    const row = (name: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.getAttribute('aria-label')?.startsWith(name + ',') === true
      )!
    expect(isOn('Use Saturday tryouts')).eq(false)
    expect(row('Saturday tryouts').textContent).not.contains('chevron_right')
    // The row flips the switch, and so does the switch, once each.
    await press(row('Saturday tryouts'))
    expect(isOn('Use Saturday tryouts')).eq(true)
    expect(row('Saturday tryouts').getAttribute('aria-selected')).eq('true')
    await press(switchOf('Use Sunday tryouts'))
    expect(isOn('Use Sunday tryouts')).eq(true)
    await press(switchOf('Use Sunday tryouts'))
    expect(isOn('Use Sunday tryouts')).eq(false)
    await click('Preview players')
    expect(text()).not.contains('Selected')
    expect(isOn('Import Ted Williams')).eq(true)
    expect(isOn('Import Frank Thomas')).eq(true)
    expect(text()).contains('Already in draft pool')
    await press(switchOf('Import Frank Thomas'))
    expect(isOn('Import Frank Thomas')).eq(false)
    await press(row('Ted Williams'))
    expect(isOn('Import Ted Williams')).eq(false)
    await press(switchOf('Import Ted Williams'))
    await click('Import 1 player')
    expect(call.slice(3)).deep.eq([
      'import',
      {
        assessmentIds: ['Saturday', 'Sunday'],
        sourceVersions: { Saturday: 3, Sunday: 3 },
        playerIds: ['ted']
      }
    ])
  })

  it('draws only the flipped player again when a switch flips', async () => {
    const b = board()
    const saturday = { ...fieldExample().assessment, id: 'Saturday' }
    const client = {
      assessments: { list: async () => ({ assessments: [saturday] }) },
      drafts: {
        importPreview: async () => ({
          sources: [saturday],
          metrics: b.metrics,
          players: b.players.map(p => ({
            ...p,
            inPool: false,
            sources: [{ id: saturday.id, number: 10 }]
          }))
        }),
        setup: async () => {}
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <DraftImports
        client={client}
        board={b}
        onDone={async () => {}}
        onCancel={() => {}}
      />
    )
    await press(switchOf('Use Saturday tryouts'))
    await click('Preview players')
    /**
     * Each player row's props as React last drew it, read from the tree it
     * shows. A memoized row that was skipped keeps the props object it had.
     */
    interface Fiber {
      memoizedProps: Record<string, unknown> | null
      child: Fiber | null
      sibling: Fiber | null
      return: Fiber | null
      stateNode: unknown
    }
    const rows = (): Map<string, unknown> => {
      const node = switchOf('Import Ted Williams')
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
      let fiber = (node as unknown as Record<string, Fiber>)[key]
      while (fiber.return != null) fiber = fiber.return
      const current = (fiber.stateNode as { current: Fiber }).current
      const found = new Map<string, unknown>()
      const visit = (one: Fiber | null): void => {
        for (let child = one; child != null; child = child.sibling) {
          const label = child.memoizedProps?.switchLabel
          if (
            typeof label === 'string' &&
            label.startsWith('Import ') &&
            typeof child.memoizedProps?.onToggle === 'function'
          )
            found.set(label, child.memoizedProps)
          visit(child.child)
        }
      }
      visit(current)
      return found
    }
    const before = rows()
    expect(before.size).eq(b.players.length)
    expect(before.size).greaterThan(1)
    await press(switchOf('Import Frank Thomas'))
    expect(isOn('Import Frank Thomas')).eq(false)
    const after = rows()
    for (const [label, props] of after) {
      if (label === 'Import Frank Thomas')
        expect(props).not.eq(before.get(label))
      else expect(props).eq(before.get(label))
    }
  })
})

/** A React fiber, as React DOM keeps one on each node it draws. */
interface Fiber {
  type: unknown
  memoizedProps: Record<string, unknown> | null
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
}
function fiberOf(node: Element): Fiber {
  const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  return (node as unknown as Record<string, Fiber>)[key]
}
/**
 * The props of every component of `type` drawn on the page, read from the
 * tree React last committed (a node's own fiber may be the older copy).
 */
function drawn(type: unknown): Array<Record<string, unknown>> {
  let top = fiberOf(document.querySelector('body > div *')!)
  while (top.return != null) top = top.return
  const committed = (top as Fiber & { stateNode: { current: Fiber } }).stateNode
    .current
  const found: Array<Record<string, unknown>> = []
  const walk = (fiber: Fiber | null): void => {
    for (let f = fiber; f != null; f = f.sibling) {
      if (f.type === type && f.memoizedProps != null)
        found.push(f.memoizedProps)
      walk(f.child)
    }
  }
  walk(committed)
  return found
}
/** The icon names drawn under `node`. */
function iconsUnder(node: Element): string[] {
  const names: string[] = []
  const walk = (fiber: Fiber | null): void => {
    for (let f = fiber; f != null; f = f.sibling) {
      const name = f.memoizedProps?.name
      if (typeof name === 'string' && typeof f.type === 'function')
        names.push(name)
      walk(f.child)
    }
  }
  walk(fiberOf(node).child)
  return names
}

describe('the Draft3 setup and started board', () => {
  const live = (): DraftBoard => {
    const b = board()
    b.canAdmin = true
    return b
  }
  const screen = (
    client: TeamStationClient,
    props: Partial<React.ComponentProps<typeof LeagueDraftScreen>> = {}
  ): React.ReactElement => (
    <LeagueDraftScreen
      client={client}
      leagueId="league"
      recordId="draft"
      userId="admin"
      onOpen={() => {}}
      onAssessment={() => {}}
      onBack={() => {}}
      {...props}
    />
  )
  const reading = (
    b: DraftBoard,
    more: Record<string, unknown> = {}
  ): TeamStationClient =>
    ({
      group: async () => ({ children: [] }),
      drafts: {
        board: async () => b,
        choices: async () => ({
          teams: b.teams.map(t => ({
            teamId: t.teamId,
            imageUrl: 'https://cdn.example.test/' + t.teamId + '.png',
            cityLine: '',
            associations: t.name + ' · Spring · Majors'
          }))
        }),
        ...more
      }
    }) as unknown as TeamStationClient

  it('numbers the setup steps 1–4 with the cutoff, closes them up to 1–3 without it, and draws Start draft last', async () => {
    const b = board()
    b.state = 'setup'
    b.seasonYear = 2031
    b.leagueAgeCutoff = null
    close = await mountAssessment(screen(reading(b)))
    expectInOrder(
      'Step 1: Choose league age cutoff (optional)',
      'Step 2: Choose players',
      'Add players from assessments',
      'Add player manually',
      'Map rating columns',
      'Saturday tryouts',
      'Manual additions',
      '1 assessment · 2 distinct players · 1 unrated',
      'Step 3: Select teams and order',
      'Add teams',
      'Team order',
      'Step 4: Select pick order',
      'Pick order',
      'Comets → Foxes',
      'Start draft'
    )
    // Start draft is the last thing on the setup, after the order preview.
    const all = text()
    expect(all.indexOf('Start draft')).gt(all.indexOf('Comets → Foxes'))
    expect(all.slice(all.indexOf('Start draft'))).not.contains('Step ')
    await close()
    const bare = board()
    bare.state = 'setup'
    delete bare.seasonYear
    close = await mountAssessment(screen(reading(bare)))
    expect(text()).not.contains('league age cutoff')
    expectInOrder(
      'Step 1: Choose players',
      'Step 2: Select teams and order',
      'Step 3: Select pick order',
      'Start draft'
    )
    expect(text()).not.contains('Step 4')
  })

  it('draws the team order under Team order, Allow proxy and Remove, centres the remove badge, and opens a team from its name', async () => {
    const b = board()
    b.state = 'setup'
    b.teams[1].managerId = null
    b.teams[1].managerName = null
    const opened: Array<[string, string]> = []
    close = await mountAssessment(
      screen(reading(b), {
        onOpenTeam: (id, name) => opened.push([id, name])
      })
    )
    expectInOrder(
      'Team order',
      'Allow',
      'proxy',
      'Remove',
      '1. Comets',
      '2. Foxes'
    )
    const badge = document.querySelector('[aria-label="Remove Comets"]')!
    let column = badge.parentElement!
    while (getComputedStyle(column).justifyContent !== 'center')
      column = column.parentElement!
    expect(getComputedStyle(column).alignItems).eq('center')
    // A switch only for the team with no manager.
    expect(document.querySelector('[aria-label="Allow proxy for Comets"]')).eq(
      null
    )
    expect(
      document.querySelector('[aria-label="Allow proxy for Foxes"]')
    ).not.eq(null)
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Open Foxes"]')!.click()
    })
    expect(opened).deep.eq([['foxes', 'Foxes']])
  })

  it('keeps every draft dialog mounted, showing and hiding it by visible', async () => {
    const b = live()
    close = await mountAssessment(screen(reading(b, { state: async () => {} })))
    const shown = (): boolean[] =>
      drawn(PickerDialog).map(props => props.visible as boolean)
    // The manual match, the pick, the command, the player's details and the
    // Sort and columns dialog.
    const closed = shown()
    expect(closed).length(5)
    expect(closed.every(v => !v)).eq(true)
    await pressCommand('Pause draft')
    expect(shown().filter(Boolean)).length(1)
    expect(text()).contains('Pause draft?')
    await click('Cancel')
    expect(shown(), 'after Cancel').deep.eq(closed)
    await click('Player details for Ted Williams, League age unavailable')
    expect(shown().filter(Boolean)).length(1)
    // The details' own Done, beside their readings.
    let details = document.querySelector(
      '[data-testid="draft-player-readings"]'
    )!
    const done = (): HTMLElement | undefined =>
      [...details.querySelectorAll<HTMLElement>('[role="button"]')].find(
        n => n.textContent?.trim() === 'Done'
      )
    while (done() == null) details = details.parentElement!
    await act(async () => {
      done()!.click()
    })
    expect(shown(), 'after Done').deep.eq(closed)
  })

  it('asks to confirm a Select or a Remove only once every modal has closed', async () => {
    const b = live()
    b.teams[0].allowProxy = true
    const presence = createModalPresence(0)
    close = await mountAssessment(
      <ModalPresenceProvider presence={presence}>
        {screen(reading(b))}
      </ModalPresenceProvider>
    )
    await click('Player details for Ted Williams, League age unavailable')
    // Another modal is still on its way out.
    let leave: (() => void) | undefined
    await act(async () => {
      leave = presence.show()
    })
    await click('Select player')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, EXIT_MS + 50))
    })
    expect(text()).not.contains('Confirm proxy pick')
    await act(async () => {
      leave!()
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(text()).contains('Confirm proxy pick')
    await click('Cancel')
    await close()
    const setup = board()
    setup.state = 'setup'
    close = await mountAssessment(
      <ModalPresenceProvider presence={presence}>
        {screen(reading(setup))}
      </ModalPresenceProvider>
    )
    await click('Player details for Frank Thomas, League age unavailable')
    await act(async () => {
      leave = presence.show()
    })
    await click('Remove from draft pool')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, EXIT_MS + 50))
    })
    expect(text()).not.contains('Remove Frank Thomas from Spring draft?')
    await act(async () => {
      leave!()
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(text()).contains('Remove Frank Thomas from Spring draft?')
  })

  it('shows the turn as team rows with pictures and associations, a tap opening the team and no chevron', async () => {
    const b = live()
    const opened: string[] = []
    close = await mountAssessment(
      screen(reading(b), { onOpenTeam: id => opened.push(id) })
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expectInOrder(
      'Current pick · #1',
      'Comets',
      'Comets · Spring · Majors',
      'Next team: Round 1 Pick #2',
      'Foxes',
      'Foxes · Spring · Majors'
    )
    const rows = drawn(ListRow).filter(
      props => props.title === 'Comets' || props.title === 'Foxes'
    )
    expect(rows.map(props => props.title)).deep.eq(['Comets', 'Foxes'])
    for (const props of rows) {
      expect(props.chevron).eq(false)
      expect(props.group).deep.include({ kind: 'team' })
    }
    expect((rows[0].group as { uri: string }).uri).eq(
      'https://cdn.example.test/comets.png'
    )
    const row = button('Comets, Comets · Spring · Majors')
    expect(iconsUnder(row)).not.includes('chevron_right')
    await click('Comets, Comets · Spring · Majors')
    expect(opened).deep.eq(['comets'])
  })

  it('offers Show available first and on by default, lists only picked players under Show picked, and shows the pool again once the only pick is undone', async () => {
    const b = live()
    b.picks = [
      {
        id: 'p1',
        turn: 1,
        teamId: 'comets',
        playerId: 'ted',
        actorId: 'randy',
        at: '',
        proxy: false,
        undoneAt: null,
        undoneBy: null
      }
    ]
    b.nextTeamId = 'foxes'
    let undone = false
    const client = reading(b, {
      state: async () => {
        undone = true
        b.picks[0].undoneAt = 'now'
        b.nextTeamId = 'comets'
        b.version++
      }
    })
    close = await mountAssessment(screen(client))
    const tabs = [...document.querySelectorAll('[role="tab"]')].map(t =>
      t.getAttribute('aria-label')
    )
    expect(tabs).deep.eq(['Show available', 'Show picked'])
    // The toggle sits in the Sort row, at the right of Sort.
    let sortRow = button('Sort and columns').parentElement!
    while (!sortRow.contains(tab('Show picked')))
      sortRow = sortRow.parentElement!
    expect(getComputedStyle(sortRow).flexDirection).eq('row')
    expect(tab('Show available').getAttribute('aria-selected')).eq('true')
    expect(text()).contains('Frank Thomas')
    expect(text()).not.contains('Picked by Comets')
    await choose('Show picked')
    expect(text()).contains('Picked by Comets')
    expect(text()).not.contains('Frank Thomas')
    // The pick history lists the accepted pick.
    expectInOrder('Pick history', '1. Ted Williams', 'Comets')
    await pressCommand('Undo latest pick')
    await click('Confirm undo')
    expect(undone).eq(true)
    // No pick left: the toggle goes, and the pool lists who is available.
    expect(document.querySelector('[role="tab"]')).eq(null)
    expect(text()).contains('Ted Williams')
    expect(text()).contains('Frank Thomas')
    expect(text()).not.contains('Pick history')
  })

  it('puts Draft settings at the bottom of a started draft, with the commands and their icons above the pool', async () => {
    const b = live()
    b.seasonYear = 2031
    b.leagueAgeCutoff = '2031-08-31'
    b.picks = [
      {
        id: 'p1',
        turn: 1,
        teamId: 'comets',
        playerId: 'ted',
        actorId: 'randy',
        at: '',
        proxy: false,
        undoneAt: null,
        undoneBy: null
      }
    ]
    b.nextTeamId = 'foxes'
    close = await mountAssessment(screen(reading(b, { state: async () => {} })))
    // The setup is gone once the draft has started.
    expect(text()).not.contains('Step ')
    expect(text()).not.contains('Add teams')
    expect(text()).not.contains('Add players from assessments')
    expect(() => button('Start draft')).to.throw()
    expectInOrder(
      'Current pick · #2',
      'Undo latest pick',
      'Pause draft',
      'Finish draft',
      'Draft pool',
      'Pick history',
      'Draft settings',
      '2031-08-31',
      'Saturday tryouts',
      'Manual additions',
      '1 assessment · 2 distinct players · 1 unrated',
      'Team order',
      '1. Comets',
      '2. Foxes',
      'Pick order',
      'Snake order'
    )
    // The order is read-only: no grip, switch, badge or pick-order choice.
    expect(document.querySelectorAll('[data-roster-grip]')).length(0)
    expect(document.querySelector('[aria-label="Remove Comets"]')).eq(null)
    expect(document.querySelector('[aria-label="Pick order"]')).eq(null)
    const icon = (label: string): unknown => nativeProp(command(label), 'icon')
    expect(icon('Undo latest pick')).eq('undo')
    expect(icon('Pause draft')).eq('pause')
    expect(icon('Finish draft')).eq('sports_score')
    expect(nativeProp(command('Finish draft'), 'kind')).eq('primary')
    expect(nativeProp(command('Finish draft'), 'color')).eq(
      getTheme().scoreActionColor
    )
    expect(nativeProp(command('Undo latest pick'), 'kind')).eq('secondary')
    await pressCommand('Pause draft')
    expect(text()).contains('No team can pick while the draft is paused.')
    await click('Cancel')
    await close()
    const paused = live()
    paused.state = 'paused'
    close = await mountAssessment(screen(reading(paused)))
    expect(() => command('Pause draft')).to.throw()
    expect(nativeProp(command('Resume draft'), 'icon')).eq('play_arrow')
    expectInOrder(
      'Resume draft',
      'Finish draft',
      'Draft pool',
      'Draft settings'
    )
  })
})

describe('who may pick on the turn', () => {
  /** One row of `mayPickOnTurn`'s table, on the Comets' turn. */
  interface Row {
    who: string
    userId: string
    canAdmin: boolean
    state?: DraftBoard['state']
    comets?: Partial<DraftBoard['teams'][number]>
    /** The confirm button Select leads to; none when Select is not offered. */
    confirm: 'Confirm pick' | 'Confirm proxy pick' | null
  }
  const rows: Row[] = [
    {
      who: 'the manager',
      userId: 'randy',
      canAdmin: false,
      confirm: 'Confirm pick'
    },
    {
      who: 'an admin on a team that allows proxy',
      userId: 'admin',
      canAdmin: true,
      comets: { allowProxy: true },
      confirm: 'Confirm proxy pick'
    },
    {
      who: 'an admin on a team left without a manager',
      userId: 'admin',
      canAdmin: true,
      comets: { managerId: null, managerName: null },
      confirm: 'Confirm proxy pick'
    },
    {
      who: 'an admin on a team with its manager and no proxy',
      userId: 'admin',
      canAdmin: true,
      confirm: null
    },
    {
      who: 'another team’s manager',
      userId: 'greg',
      canAdmin: false,
      comets: { allowProxy: true },
      confirm: null
    },
    {
      who: 'the manager on a paused board',
      userId: 'randy',
      canAdmin: true,
      state: 'paused',
      confirm: null
    },
    {
      who: 'an admin on a setup board',
      userId: 'admin',
      canAdmin: true,
      state: 'setup',
      comets: { allowProxy: true },
      confirm: null
    }
  ]
  for (const row of rows)
    it(
      'shows the your-turn card and Select player together for ' + row.who,
      async () => {
        const b = board()
        b.canAdmin = row.canAdmin
        b.state = row.state ?? 'live'
        Object.assign(b.teams[0], row.comets)
        const client = {
          group: async () => ({ children: [] }),
          drafts: { board: async () => b, choices: noChoices }
        } as unknown as TeamStationClient
        close = await mountAssessment(
          <LeagueDraftScreen
            client={client}
            leagueId="league"
            recordId="draft"
            userId={row.userId}
            onOpen={() => {}}
            onAssessment={() => {}}
            onBack={() => {}}
          />
        )
        const card = document.querySelector('[data-testid="draft-your-turn"]')
        expect(card != null, 'card').eq(row.confirm != null)
        await click('Player details for Ted Williams, League age unavailable')
        expect(text().includes('Select player'), 'Select player').eq(
          row.confirm != null
        )
        if (row.confirm == null) return
        await fromDetails('Select player')
        expect(text()).contains(row.confirm)
        const other =
          row.confirm === 'Confirm pick' ? 'Confirm proxy pick' : 'Confirm pick'
        expect(button(row.confirm)).not.eq(undefined)
        expect(() => button(other)).to.throw()
      }
    )
})
