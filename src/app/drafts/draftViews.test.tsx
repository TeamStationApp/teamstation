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
import type { AssessmentSummary } from '../../common/leagueAssessments'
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
  fiberPath,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import { FRAME_MS, installFrameClock, runFrames } from '../../test/frameClock'
import { preferMotion } from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
import { fakeWindowSize } from '../../test/windowSize'
import { Button } from '../components/Button'
import { Expanding } from '../components/Expanding'
import { ListRow } from '../components/ListRow'
import { Modal } from '../components/Modal'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { MotionListCard } from '../components/MotionListCard'
import { PickerDialog } from '../components/PickerDialog'
import { SceneShownProvider } from '../components/sceneShown'
import { SettingSegmentRow } from '../components/settings/SettingSegmentRow'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  ENTER_MS,
  EXIT_MS,
  REDUCED_MS,
  STALL_MS
} from '../components/stateMotion'
import { PaneFrameProvider } from '../components/useBreakpoint'
import { edgeMarginRem } from '../layout/margins'
import { getTheme } from '../theme/ThemeContext'
import { DraftImports } from './DraftImports'
import { DraftMetrics } from './DraftMetrics'
import { DraftPool } from './DraftPool'
import { DraftPublication } from './DraftPublication'
import { DraftSort, sortedPlayers, sortField } from './DraftSort'
import { LeagueDraftScreen, sameBoard, YourTurnCard } from './LeagueDraftScreen'

/** A page that stands at the top of its pool. */
const topOfPool = { past: () => 0, watch: () => () => undefined }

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
    season: { id: 'season', name: 'Spring' },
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
/** Ends the slide of a browser's full-screen modal, which jsdom never runs. */
async function slidAway(): Promise<void> {
  await act(async () => {
    let node = document.querySelector('[data-testid="choice-scene-rows"]')
    for (; node != null; node = node.parentElement)
      for (const type of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(type, { bubbles: true }))
  })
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
          drafts: { board: async () => structuredClone(b), choices: noChoices }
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
        await faded()
        expect(document.activeElement).eq(input)
        expect(
          document.querySelector(
            '[aria-label^="Player details for Ted Williams,"]'
          )
        ).eq(null)
        await click('Map rating columns')
        await faded()
        expect(
          document.querySelector('[data-testid="draft-player-search"]')
        ).eq(null)
        expect(
          document.querySelector('[data-testid="search-field-clearance"]')
        ).eq(null)
        await click('Cancel')
        await faded()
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
    close = await mountAssessment(
      <DraftPool place={topOfPool} board={b} query="" />
    )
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
    await faded()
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
    await faded()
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
    await faded()
    expect(order()).eq('301254')
    await click('Sort by League age')
    await faded()
    expect(order()).eq('012534')
    await click('Sort by Player')
    await faded()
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
            board: async () => structuredClone(b),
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
            button('Create a different player')
          )
        ).eq('16px')
        expect(() => button('Rod C, Existing player')).to.throw()
        expect(text()).includes('Find by team or division')
        const choice = selectExisting
          ? 'Rod C, Existing player · Comets'
          : 'Create a different player'
        if (!selectExisting) {
          await click('Find by team or division')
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
        board: async () => structuredClone(b),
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
    expect(enabled('Create a different player')).eq(true)
    await click('Rod C, Existing player · Comets')
    expect(calls).length(3)
    expect(calls[2].operationId).eq(calls[1].operationId)
    expect(calls[2]).includes({ matchUserId: 'comet', registrationVersion: 2 })
  })
  it('cancels the choice of a player with nobody added, and asks afresh the next time', async () => {
    const restore = preferMotion(false)
    try {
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
          board: async () => structuredClone(b),
          setup: async (
            _league: string,
            _draft: string,
            _v: number,
            _action: string,
            payload: Record<string, unknown>
          ) => {
            calls.push(payload)
            if (payload.matchUserId == null)
              throw conflict('Choose the matching player', {
                matches: ['Falcons', 'Comets'].map(team => ({
                  userId: team,
                  name: 'Rod C',
                  sources: [team],
                  registrationVersion: 1
                }))
              })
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
      const heading = 'Choose the player to add'
      const left = async (): Promise<void> => {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 600))
        })
        expect(text()).not.includes(heading)
      }
      const enter = async (): Promise<void> => {
        await click('Create player')
        await changeField('First name', 'Rod')
        await changeField('Last name', 'Carew')
        await click('Add to pool')
        expect(text()).includes(heading)
      }
      await click('Add player manually')
      await enter()
      await click('Cancel')
      await left()
      expect(calls).length(1)
      await enter()
      await click('Rod C, Existing player · Comets')
      expect(calls).length(3)
      expect(calls[1].operationId).not.eq(calls[0].operationId)
      expect(calls[2]).includes({
        matchUserId: 'Comets',
        operationId: calls[1].operationId
      })
      await left()
    } finally {
      restore()
    }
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
        place={topOfPool}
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
  it('names the draft that took a player, in their row and in place of Select player, and offers them again after the undo', async () => {
    const b = board()
    b.picks = [
      {
        id: 'first',
        turn: 1,
        teamId: 'comets',
        playerId: 'ted',
        actorId: 'randy',
        proxy: false,
        at: '2031-04-01T10:00:00.000Z',
        undoneAt: null,
        undoneBy: null
      }
    ]
    let show: (next: DraftBoard) => void = () => {}
    function Page(): React.ReactElement {
      const [held, setHeld] = React.useState(b)
      show = setHeld
      return (
        <DraftPool
          place={topOfPool}
          board={held}
          query="Frank"
          onSelect={() => {}}
        />
      )
    }
    const wait = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 1600))
      })
    }
    const row = (): string =>
      document.querySelector('[data-testid="draft-pool-row-frank"]')
        ?.textContent ?? ''
    close = await mountAssessment(<Page />)
    expect(row()).contains('Available · Unrated')
    await click('Player details for Frank Thomas, League age unavailable')
    expect(text()).contains('Select player')
    await act(async () => {
      show({
        ...b,
        unavailablePlayerIds: ['frank'],
        pickedElsewhere: [
          { userId: 'frank', draft: { id: 'minors', name: 'Minors draft' } }
        ]
      })
    })
    await wait()
    expect(row()).contains('Picked in Minors draft · Unrated')
    expect(text()).not.contains('Select player')
    await act(async () => {
      show(b)
    })
    await wait()
    expect(row()).contains('Available · Unrated')
    expect(text()).contains('Select player')
    await click('Done')
  })
  it('polls with the token it holds, and draws the board again only when it is sent one', async () => {
    const asked: string[] = []
    let answer: DraftBoard | null = null
    const client = {
      drafts: {
        board: async () => {
          asked.push('whole')
          return { ...board(), token: 'first' }
        },
        boardSince: async (_league: string, _id: string, token: string) => {
          asked.push(token)
          return answer
        },
        choices: noChoices
      }
    } as unknown as TeamStationClient
    // The page's poll, run by hand.
    const polls: Array<() => void> = []
    const { setInterval: every } = globalThis
    globalThis.setInterval = ((run: () => void, ms: number) =>
      ms === 4000
        ? polls.push(run)
        : every(run, ms)) as unknown as typeof setInterval
    try {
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
    } finally {
      globalThis.setInterval = every
    }
    const poll = async (): Promise<void> => {
      await act(async () => {
        polls.at(-1)!()
      })
    }
    await poll()
    expect(text()).contains('Ted Williams')
    // The same board under a new token: the next poll sends that one.
    answer = { ...board(), token: 'second' }
    await poll()
    const changed = board()
    changed.players[0].name = 'Theodore Williams'
    answer = { ...changed, token: 'third' }
    await poll()
    expect(text()).contains('Theodore Williams')
    answer = null
    await poll()
    expect(text()).contains('Theodore Williams')
    expect(asked).deep.eq(['whole', 'first', 'first', 'second', 'third'])
  })
  it('reads the whole board after a league age cutoff is saved, whatever token it holds', async () => {
    const asked: string[] = []
    const b: DraftBoard = {
      ...board(),
      state: 'setup',
      canAdmin: true,
      seasonYear: 2027,
      leagueAgeCutoff: null,
      token: 'first'
    }
    const client = {
      updateGroup: async (
        _ref: unknown,
        change: { leagueAgeCutoff: string }
      ) => {
        b.leagueAgeCutoff = change.leagueAgeCutoff
        b.token = 'second'
      },
      drafts: {
        board: async () => {
          asked.push('whole')
          return structuredClone(b)
        },
        boardSince: async () => {
          asked.push('since')
          return null
        },
        choices: noChoices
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
    const cutoff = (): string =>
      document.querySelector('[data-testid="league-age-cutoff-row"]')
        ?.textContent ?? ''
    expect(cutoff()).contains('Not set')
    const press = async (id: string): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
      })
      await faded()
    }
    await press('league-age-cutoff-row')
    await press('league-age-cutoff-suggest')
    await press('league-age-cutoff-save')
    expect(cutoff()).contains('2027-08-31')
    expect(asked).deep.eq(['whole', 'whole'])
  })
  it('adds players of its season in setup, and tries again at the version somebody else left', async () => {
    const b = board()
    b.state = 'setup'
    const writes: unknown[][] = []
    let refuse = true
    const client = {
      seasonPlayers: async (season: string, ask: { forDraft?: string }) => {
        expect([season, ask.forDraft]).deep.eq(['season', 'draft'])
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
      },
      drafts: {
        board: async () => structuredClone(b),
        choices: noChoices,
        setup: async (...args: unknown[]) => {
          writes.push(args)
          if (refuse) {
            b.version = 8
            throw conflict('This draft changed. Try again.')
          }
          b.version = 9
          b.players.push({
            userId: 'hank',
            name: 'Hank Aaron',
            sources: [],
            notes: [],
            combined: {}
          })
          return { version: 9, state: 'setup' }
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
    await click('Add players from the season')
    await faded()
    await act(async () => {
      document
        .querySelector<HTMLElement>('input[aria-label="Add everybody"]')!
        .click()
    })
    await faded()
    await click('Add 1')
    await faded()
    expect(text()).contains('This draft changed. Try again.')
    refuse = false
    await click('Add 1')
    await faded()
    expect(writes.map(args => args.slice(2))).deep.eq([
      [3, 'addFromSeason', { all: true, exceptIds: [] }],
      [8, 'addFromSeason', { all: true, exceptIds: [] }]
    ])
    expect(text()).contains('3 distinct players')
  })
  it('leaves the page that adds players of the season once they are added, though the board cannot be read after', async () => {
    const b = board()
    b.state = 'setup'
    let added = 0
    const client = {
      seasonPlayers: async () => ({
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
      }),
      drafts: {
        board: async () => {
          if (added > 0) throw new Error('The board did not answer')
          return structuredClone(b)
        },
        choices: noChoices,
        setup: async () => {
          added++
          return { version: 9, state: 'setup' }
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
    await click('Add players from the season')
    await faded()
    await act(async () => {
      document
        .querySelector<HTMLElement>('input[aria-label="Add everybody"]')!
        .click()
    })
    await faded()
    await click('Add 1')
    await faded()
    expect(added).eq(1)
    expect(document.querySelector('[data-testid="season-pool-picker"]')).eq(
      null
    )
    // The failed read is the page's own error, with its Refresh.
    expect(text()).contains('The board did not answer')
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
    // It slides away with its rows drawn, then is gone, and opens afresh.
    expect(list.isConnected).eq(true)
    await slidAway()
    expect(list.isConnected).eq(false)
    await click(first.getAttribute('aria-label')!)
    const chosen = document.querySelector(
      '[data-testid="choice-scene-rows"] [aria-selected="true"]'
    )
    expect(chosen?.getAttribute('aria-label')).eq('Sunday tryouts · Station 26')
    await click('Cancel')
    await slidAway()
    await click('Save mapping')
    expect(button('Cancel').getAttribute('aria-disabled')).eq('true')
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
      drafts: { board: async () => structuredClone(b), choices: noChoices }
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
    // Looked for by name under Show available, he is found, and says why he
    // cannot be picked; nothing offers to select him.
    await changeField('Find a player', 'Ted')
    await faded()
    const row = (): Element | null =>
      document.querySelector('[data-testid="draft-pool-row-ted"]')
    expect(row()?.textContent).contains('Unavailable')
    expect(text()).not.contains('No matching players.')
    await click('Player details for Ted Williams, League age unavailable')
    expect(text()).contains('Combined ratings')
    expect(text()).not.contains('Select player')
    await click('Done')
    await changeField('Find a player', '')
    await faded()
    expect(row()).eq(null)
  })
  it('requires the designated manager to confirm a pick and shows other managers the warning and the read-only board', async () => {
    const b = board()
    b.canAdmin = false
    const picks: unknown[][] = []
    const client = {
      drafts: {
        choices: noChoices,
        board: async () => structuredClone(b),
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
      drafts: { board: async () => structuredClone(b), choices: noChoices }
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
          return structuredClone(b)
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
    await faded()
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
    expect(expanding('draft-publication-loading').props.open).eq(false)
    await click('Refresh review')
    expect(expanding('draft-publication-error').props.open).eq(false)
    expect(expanding('draft-publication-review').props.open).eq(true)
    await faded()
    expect(text()).not.contains('The roster preview is unavailable')
    expect(text()).contains('Ted Williams')
    await click('Publish placements')
    expect(
      stackGap(words('Publish placements?'), button('Confirm publication'))
    ).eq(getTheme().rem(1) + 'px')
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

/** The season whose drafts are listed. */
const spring = { id: 'spring', name: 'Spring' }

describe('draft administration from the league', () => {
  const creator = (
    created: unknown[][],
    opened: string[]
  ): React.ReactElement => {
    const client = {
      drafts: {
        list: async () => ({ drafts: [], canAdmin: true, season: spring }),
        create: async (...args: unknown[]) => {
          created.push(args)
          return { id: 'draft-new' }
        }
      }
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
  it('creates a new draft as snake, with no pick order in the dialog, in the listed season', async () => {
    const created: unknown[][] = []
    close = await mountAssessment(creator(created, []))
    await click('Create draft')
    // The dialog has no pick order: Step 4 of the setup chooses it.
    expect(document.querySelector('[role="tab"]')).eq(null)
    expect(text()).not.contains('Snake order')
    expect(text()).not.contains('Round robin')
    await changeField('Draft name', 'Fixed draft')
    // It is the listed season's, which the dialog names and offers no choice of.
    const form = document.querySelector('[data-testid="draft-create-form"]')!
    expect(form.textContent).contains('Spring')
    expect(form.textContent).not.contains('Choose a season')
    await click('Create')
    expect(created.map(args => args.slice(2))).deep.eq([
      ['Fixed draft', 'spring', 'snake']
    ])
  })
  it('lists one season’s drafts under its name, each state in the other’s place', async () => {
    let drafts: unknown[] = [{ id: 'one', name: 'Fall draft', state: 'setup' }]
    let answer: () => void = () => {}
    const asked: unknown[][] = []
    const client = {
      drafts: {
        list: async (...args: unknown[]) => {
          asked.push(args)
          await new Promise<void>(resolve => {
            answer = resolve
          })
          return { drafts, canAdmin: true, season: spring }
        }
      }
    } as unknown as TeamStationClient
    const said: string[] = []
    const list = (
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        seasonId="spring"
        userId="admin"
        onSeason={id => said.push(id)}
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    close = await mountAssessment(list)
    expect(text()).contains('Loading drafts')
    expect(text()).not.contains('Create draft')
    const answered = async (): Promise<void> => {
      await act(async () => {
        answer()
      })
      await wait(EXIT_MS + 200)
    }
    await answered()
    expect(asked).deep.eq([['league', { season: 'spring' }]])
    const page = text()
    expect(page).not.contains('Loading drafts')
    expect(page.indexOf('Spring')).lessThan(page.indexOf('Fall draft'))
    expect(page).contains('Create draft')
    // A list is of no draft: it says no draft's season.
    expect(said).deep.eq([])
    await close()
    drafts = []
    close = await mountAssessment(list)
    await answered()
    expect(text()).contains('Spring').contains('No drafts yet.')
  })
  it('creates a named draft in the season and navigates to the saved record', async () => {
    const created: unknown[][] = []
    const opened: string[] = []
    const client = {
      drafts: {
        list: async () => ({ drafts: [], canAdmin: true, season: spring }),
        create: async (...args: unknown[]) => {
          created.push(args)
          return { id: 'draft-new' }
        }
      }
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
    // A gap above Create.
    expect(stackGap(field('Draft name'), button('Create'))).eq('16px')
    await changeField('Draft name', 'Junior draft')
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
        board: async () => structuredClone(b),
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
      drafts: { board: async () => structuredClone(b), choices: noChoices }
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
        board: async () => structuredClone(b),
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
          return structuredClone(b)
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
    // The available body collapses as the picked one grows.
    await wait(REDUCED_MS + 80)
    expect(text()).contains('Picked by Comets')
    expect(text()).not.contains('Frank Thomas')
    await choose('Show available')
    await pressCommand('Undo latest pick')
    await click('Confirm undo')
    await wait(REDUCED_MS + 80)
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
    // The page is left once its dialog has scaled away.
    await wait(EXIT_MS + 150)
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
        board: async () => structuredClone(b),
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
    expect(text()).contains('No open or closed assessments in this season.')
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
  /** A team named for its id: `owls` is Owls. */
  const team = (id: string): { id: string; name: string } => ({
    id,
    name: id[0].toUpperCase() + id.slice(1)
  })
  const division = { logoUrl: null, leaguePictureUrl: null }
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
    /** What a `teams` or a pool write waits for before it answers. */
    const held: { write?: Promise<void> } = {}
    /** The season's divisions, and how many of their first reads fail. */
    const divisions = {
      reads: 0,
      refuse: 0,
      hold: undefined as Promise<void> | undefined,
      listed: [
        { ...division, ...team('majors'), teams: ['owls', 'comets', 'kites'] },
        { ...division, ...team('minors'), teams: ['foxes'] },
        { ...division, ...team('rookies'), teams: [] }
      ].map(each => ({ ...each, teams: each.teams.map(team) }))
    }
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
        divisions: async () => {
          await divisions.hold
          if (divisions.reads++ < divisions.refuse)
            throw new Error('The divisions did not answer')
          return { divisions: divisions.listed }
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
          await held.write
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
              name: names.get(teamId) ?? team(teamId).name,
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
    const mount = async (
      userId = 'admin',
      props: Partial<React.ComponentProps<typeof LeagueDraftScreen>> = {}
    ): Promise<void> => {
      close = await mountAssessment(
        <LeagueDraftScreen
          client={client}
          leagueId="league"
          recordId="draft"
          userId={userId}
          onOpen={() => {}}
          onAssessment={() => {}}
          onBack={() => {}}
          {...props}
        />
      )
    }
    return {
      b,
      writes,
      client,
      mount,
      choices,
      held,
      divisions,
      boards: () => boards
    }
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

  it(
    'saves the order once when a row is dropped or moved by the keyboard or a screen reader, sliding the rows a keyboard drop passes',
    steadily(async () => {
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
          const list = document.querySelector(
            '[data-testid="draft-team-order"]'
          )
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
      // Seen on its way, not only where it was and where it goes.
      expect(up.some(top => top > 0 && top < up[0])).eq(true)
      expect(down.some(top => top < 0 && top > down[0])).eq(true)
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
  )

  it('opens a team from its name with a click, a tap or Enter, lifts the row only when the mouse moves, and still opens nothing after a drag', async () => {
    const f = setupDraft()
    const opened: string[] = []
    await f.mount('admin', { onOpenTeam: id => opened.push(id) })
    const name = document.querySelector<HTMLElement>(
      '[aria-label="Open Foxes"]'
    )!
    const captured: number[] = []
    const row = orderRow(1)
    row.setPointerCapture = id => captured.push(id)
    row.hasPointerCapture = () => captured.length > 0
    row.releasePointerCapture = () => undefined
    const pointer = async (type: string, x: number): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: x,
        clientY: 88,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        name.dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }
    // A press and its release, a pixel apart: the mouse is never captured,
    // so the browser gives its click to the name.
    await pointer('pointerdown', 60)
    await pointer('pointermove', 61)
    expect(captured).deep.eq([])
    expect(lifted()).eq(false)
    await pointer('pointerup', 61)
    await act(async () => {
      name.click()
    })
    expect(opened).deep.eq(['foxes'])
    // Moved, it is a drag, which keeps the mouse.
    await pointer('pointerdown', 60)
    await pointer('pointermove', 70)
    expect(captured).deep.eq([1])
    expect(lifted()).eq(true)
    await pointer('pointerup', 70)
    await pause()
    expect(opened).deep.eq(['foxes'])
    // A tap leaves its click to the browser; a swipe's end does not.
    await touch(name, 'touchstart', 88)
    expect((await touch(name, 'touchend', 88)).defaultPrevented).eq(false)
    await touch(name, 'touchstart', 88)
    await touch(name, 'touchmove', 140)
    expect((await touch(name, 'touchend', 140)).defaultPrevented).eq(true)
    // Enter opens it, and does not lift the row.
    await key(name, 'Enter')
    expect(opened).deep.eq(['foxes', 'foxes'])
    expect(row.getAttribute('aria-description')).eq(null)
  })

  it('goes on taking drops on the team that moved into a removed one’s place', async () => {
    const f = setupDraft()
    await f.mount()
    /** The rows that take drops, by the token each holds. */
    const targets = (): string[] => {
      let fiber = fiberOf(orderRow(0)) as unknown as Record<string, any>
      while (fiber != null) {
        const engine = fiber.memoizedProps?.value
        if (engine?.targets instanceof Map) return [...engine.targets.keys()]
        fiber = fiber.return
      }
      throw Error('No drag group')
    }
    expect(targets().sort()).deep.eq(['draft-team-0', 'draft-team-1'])
    await click('Remove Comets')
    await click('Remove team')
    // Comets' row collapses, and only then unmounts.
    await pause(EXIT_MS + 1200)
    expect(order()).deep.eq(['foxes'])
    expect(targets()).include('draft-team-0')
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

  it(
    'T7: lifts a team row after a held touch or at once from its grip, never from a swipe',
    steadily(async () => {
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
  )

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
    // Those in the draft first, then the division's teams, as Search draws them.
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

  const divisionRow = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(
      `[data-testid="draft-division-row-${id}"]`
    )!
  const rowOff = (id: string): boolean =>
    divisionRow(id).getAttribute('aria-disabled') === 'true'
  /** The colours a division's row draws its name and its teams in. */
  const rowColours = (id: string): string[] =>
    [...divisionRow(id).querySelectorAll('*')]
      .filter(
        node =>
          node.children.length === 0 &&
          /^(Majors|Owls · .*)$/.test(node.textContent ?? '')
      )
      .map(node => getComputedStyle(node).color)
  /** Every pair of colours a change draws the row in, frame by frame. */
  const coloursOver = async (
    id: string,
    change: () => Promise<void>
  ): Promise<string[][]> => {
    const seen = [rowColours(id)]
    const clock = installFrameClock(performance.now())
    try {
      await change()
      for (let at = 0; at < 30; at++) {
        seen.push(rowColours(id))
        await runFrames(clock, FRAME_MS)
      }
    } finally {
      clock.restore()
    }
    return [...seen, rowColours(id)]
  }
  /** Whether the name and the teams both pass between their two colours. */
  const eases = (seen: string[][]): boolean =>
    [0, 1].every(part => {
      const from = seen[0][part]
      const to = seen.at(-1)![part]
      return (
        from !== to && seen.some(at => at[part] !== from && at[part] !== to)
      )
    })
  const picking = (): boolean =>
    document.querySelector('[data-testid="draft-division-picker"]') != null

  it('adds a division’s missing teams after those in the draft with one press, and offers none that has no team to add', async () => {
    const f = setupDraft()
    let answer = (): void => {}
    f.held.write = new Promise(resolve => {
      answer = resolve
    })
    await f.mount()
    // Directly above Add teams, in one card.
    expectInOrder('Add teams from division', 'Add teams', 'Team order')
    await click('Add teams from division')
    await faded()
    expectInOrder(
      'Add teams from division',
      'Cancel',
      'Majors',
      'Owls · Comets · Kites',
      'Minors',
      'Foxes',
      'In draft',
      'Rookies',
      'No teams'
    )
    // The one team of Minors is in the draft, and Rookies has none.
    for (const [id, off] of [
      ['majors', false],
      ['minors', true],
      ['rookies', true]
    ] as const) {
      expect(divisionRow(id).getAttribute('aria-disabled') === 'true', id).eq(
        off
      )
      if (off) await press(divisionRow(id))
    }
    expect(f.writes).length(0)
    // A second press while the first is saved writes nothing, and the page
    // stays as it was pressed until it leaves.
    await press(divisionRow('majors'))
    await press(divisionRow('majors'))
    expect(button('Cancel').getAttribute('aria-disabled')).eq('true')
    await act(async () => {
      answer()
    })
    expect(f.writes).deep.eq([
      {
        version: 3,
        action: 'teams',
        data: {
          teamIds: ['comets', 'foxes', 'owls', 'kites'],
          proxyTeamIds: []
        }
      }
    ])
    await faded()
    expect(picking()).eq(false)
    expect(order()).deep.eq(['comets', 'foxes', 'owls', 'kites'])
    // Opened again, it has nothing left to add.
    await click('Add teams from division')
    await faded()
    expect(divisionRow('majors').getAttribute('aria-disabled')).eq('true')
    await click('Cancel')
    await faded()
    expect(picking()).eq(false)
    expect(f.writes).length(1)
  })

  it('stays on the divisions when their teams cannot be added, with why, and adds them at the draft’s new version on the next press', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Add teams from division')
    await faded()
    // Somebody else changed the draft since its board was read.
    f.b.version = 8
    const reads = f.boards()
    await press(divisionRow('majors'))
    await faded()
    expect(picking()).eq(true)
    expect(text()).contains('The draft changed.')
    expect(f.boards()).eq(reads + 1)
    await press(divisionRow('majors'))
    await faded()
    expect(picking()).eq(false)
    expect(f.writes.map(write => write.version)).deep.eq([3, 8])
    expect(order()).deep.eq(['comets', 'foxes', 'owls', 'kites'])
  })

  it('reads the divisions again after a refusal, so the next press adds the teams its division has now', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Add teams from division')
    await faded()
    // Kites leaves the division once its teams have been read.
    const [majors, ...others] = f.divisions.listed
    f.divisions.listed = [
      { ...majors, teams: majors.teams.filter(t => t.id !== 'kites') },
      ...others
    ]
    let answer = (): void => {}
    f.divisions.hold = new Promise(resolve => {
      answer = resolve
    })
    const refused = Promise.reject(new Error('Kites cannot be drafted for.'))
    refused.catch(() => undefined)
    f.held.write = refused
    expect(rowOff('majors')).eq(false)
    const offered = rowColours('majors')
    expect(offered).length(2)
    const muting = await coloursOver('majors', async () => {
      await press(divisionRow('majors'))
    })
    f.held.write = undefined
    expect(eases(muting)).eq(true)
    expect(text()).contains('Kites cannot be drafted for.')
    expect(button('Cancel').getAttribute('aria-disabled')).not.eq('true')
    // Until they have been read, a press would send the same teams: the row
    // says that it cannot be pressed.
    expect(rowOff('majors')).eq(true)
    await press(divisionRow('majors'))
    expect(f.writes).length(1)
    await act(async () => {
      answer()
    })
    await faded()
    expect(picking()).eq(true)
    expect(rowOff('majors')).eq(false)
    expect(rowOff('minors')).eq(true)
    expect(rowColours('majors')).deep.eq(offered)
    expect(text()).contains('Kites cannot be drafted for.')
    expect(divisionRow('majors').textContent).contains('Owls · Comets')
    expect(divisionRow('majors').textContent).not.contains('Kites')
    await press(divisionRow('majors'))
    await faded()
    expect(picking()).eq(false)
    expect(f.writes.map(write => write.data.teamIds)).deep.eq([
      ['comets', 'foxes', 'owls', 'kites'],
      ['comets', 'foxes', 'owls']
    ])
  })

  it('gives the rows back when the divisions cannot be read again after a refusal, and leaves on Cancel before then', async () => {
    const f = setupDraft()
    await f.mount()
    await click('Add teams from division')
    await faded()
    const refuse = async (): Promise<() => Promise<void>> => {
      let answer = (): void => {}
      f.divisions.hold = new Promise(resolve => {
        answer = resolve
      })
      // Only the read after the refusal fails.
      f.divisions.refuse = f.divisions.reads + 1
      f.b.version++
      await press(divisionRow('majors'))
      await faded()
      expect(text()).contains('The draft changed.')
      expect(rowOff('majors')).eq(true)
      return async () => {
        await act(async () => {
          answer()
        })
      }
    }
    const fail = await refuse()
    const lighting = await coloursOver('majors', fail)
    expect(rowOff('majors')).eq(false)
    expect(eases(lighting)).eq(true)
    expect(text()).contains('The draft changed.')
    expect(divisionRow('majors').textContent).contains('Owls · Comets · Kites')

    const failLater = await refuse()
    await click('Cancel')
    await faded()
    expect(picking()).eq(false)
    await failLater()
    expect(picking()).eq(false)

    f.divisions.hold = undefined
    f.divisions.refuse = 0
    await click('Add teams from division')
    await faded()
    await press(divisionRow('majors'))
    await faded()
    expect(picking()).eq(false)
    expect(order()).deep.eq(['comets', 'foxes', 'owls', 'kites'])
  })

  it('says that a season’s divisions are loading, could not be read, or are none', async () => {
    const f = setupDraft()
    let answer = (): void => {}
    f.divisions.refuse = 1
    f.divisions.listed = []
    f.divisions.hold = new Promise(resolve => {
      answer = resolve
    })
    await f.mount()
    await click('Add teams from division')
    await faded()
    expect(text()).contains('Loading divisions…')
    await act(async () => {
      answer()
    })
    await faded()
    expect(text()).contains('The divisions did not answer')
    expect(text()).not.contains('Loading divisions…')
    await click('Retry')
    await faded()
    expect(text()).contains('This season has no divisions yet.')
    expect(text()).not.contains('The divisions did not answer')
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
      // Foxes is drawn from what choices read; Comets, which the division's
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

  it('offers an assessment of another season that the draft has players of', async () => {
    const b = board()
    const named = (id: string, name: string): AssessmentSummary => ({
      ...fieldExample().assessment,
      id,
      name,
      state: 'open'
    })
    const known = b.players.flatMap(p => p.sources.map(a => a.assessmentId))
    expect(known).not.deep.eq([])
    const asked: unknown[] = []
    const client = {
      assessments: {
        list: async (_league: string, filter?: { season?: string }) => {
          asked.push(filter?.season)
          const own = named('own', 'Own tryout')
          return {
            assessments:
              filter?.season != null
                ? [own]
                : [
                    own,
                    ...[...new Set(known)].map((id, at) =>
                      named(id, 'Shared tryout ' + at)
                    ),
                    named('stranger', 'Strange tryout')
                  ]
          }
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
    expect(asked).deep.eq([b.season.id, undefined])
    expect(text()).contains('Own tryout')
    expect(text()).contains('Shared tryout 0')
    expect(text()).not.contains('Strange tryout')
  })

  it('draws the players of a whole season’s assessment near the screen, and imports them all', async () => {
    const b = board()
    const saturday = { ...fieldExample().assessment, id: 'Saturday' }
    let sent: { playerIds?: string[] } = {}
    const client = {
      assessments: { list: async () => ({ assessments: [saturday] }) },
      drafts: {
        importPreview: async () => ({
          sources: [saturday],
          metrics: b.metrics,
          players: Array.from({ length: 1670 }, (_, at) => ({
            ...b.players[1],
            userId: 'babe' + at,
            name: 'Babe Ruth ' + at,
            inPool: false,
            sources: [{ id: saturday.id, number: at }]
          }))
        }),
        setup: async (...args: unknown[]) => {
          sent = args[4] as typeof sent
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
    await press(switchOf('Use Saturday tryouts'))
    await click('Preview players')
    expect(text()).contains('1670 unique players')
    const switches = document.querySelectorAll(
      '[aria-label^="Import Babe Ruth"]'
    )
    expect(switches.length).greaterThan(9).lessThan(80)
    // Far down, the rows that stand there are drawn, their dividers counted.
    const card = document.querySelector<HTMLElement>(
      '[data-testid="draft-import-players"]'
    )!
    const [above, ...others] = card.children
    expect(others.length).eq(switches.length + 1)
    expect((above as HTMLElement).style.height).eq('0px')
    expect(others[0].children.length + 1).eq(others[1].children.length)
    // The page has passed 90,000 px of the card: the rows drawn stand there,
    // the first of them well down the list.
    const block = card.parentElement!
    const passed = new window.DOMRect(0, -90_000, 390, 100_000)
    block.getBoundingClientRect = () => passed
    await act(async () => {
      for (let node = block.parentElement; node != null;) {
        node.dispatchEvent(new window.Event('scroll'))
        node = node.parentElement
      }
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    const room = parseFloat((card.children[0] as HTMLElement).style.height)
    const first = document
      .querySelector('[aria-label^="Import Babe Ruth"]')!
      .getAttribute('aria-label')!
    expect(room).within(80_000, 90_000)
    expect(Number(first.split(' ').at(-1))).greaterThan(500)
    // Rows and rooms add up to the whole list, wherever it stands.
    const below = parseFloat(
      (card.children[card.children.length - 1] as HTMLElement).style.height
    )
    const rowHeight = room / Number(first.split(' ').at(-1))
    expect(room + below + (card.children.length - 2) * rowHeight).closeTo(
      1670 * rowHeight,
      1
    )
    await click('Import 1670 players')
    expect(sent.playerIds).length(1670)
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
        board: async () => structuredClone(b),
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
      'Add teams from division',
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

  it('opens the confirmation as soon as the details have gone on Android, which reports no dismissal, and not after another player’s details', async () => {
    const previous = Platform.OS
    const b = live()
    b.teams[0].allowProxy = true
    const presence = createModalPresence(0)
    try {
      Platform.OS = 'android'
      close = await mountAssessment(
        <ModalPresenceProvider presence={presence}>
          {screen(reading(b))}
        </ModalPresenceProvider>
      )
      let leave: (() => void) | undefined
      await act(async () => {
        leave = presence.show()
      })
      await click('Player details for Ted Williams, League age unavailable')
      await click('Select player')
      // Another player's row, pressed before it opened: that ask is off.
      await click('Player details for Frank Thomas, League age unavailable')
      await wait(EXIT_MS + 100)
      expect(text()).not.contains('Confirm proxy pick')
      await click('Select player')
      await wait(EXIT_MS + 100)
      expect(text()).contains('selects Frank Thomas')
      leave!()
    } finally {
      Platform.OS = previous
    }
  })

  it('keeps the pick dialog mounted, closing, when a refresh finds the draft refused', async () => {
    const b = live()
    b.teams[0].allowProxy = true
    let refused = false
    close = await mountAssessment(
      screen(
        reading(b, {
          board: async () => {
            if (refused) throw notFound()
            return structuredClone(b)
          },
          pick: async () => {
            refused = true
            throw conflict('The draft moved on')
          }
        })
      )
    )
    await click('Player details for Ted Williams, League age unavailable')
    await fromDetails('Select player')
    const dialogs = drawn(PickerDialog).length
    const open = (): number =>
      drawn(PickerDialog).filter(props => props.visible === true).length
    expect(open()).eq(1)
    await click('Confirm proxy pick')
    await wait(20)
    expect(open()).eq(0)
    // The pool's two went with the board; the pick's and the command's stay.
    expect(drawn(PickerDialog).length).gte(dialogs - 2)
  })

  it('leaves the publication page only once its confirmation has closed and gone', async () => {
    const b = live()
    b.state = 'finished'
    const presence = createModalPresence(0)
    const seen: string[] = []
    let reviews = 0
    close = await mountAssessment(
      <ModalPresenceProvider presence={presence}>
        <DraftPublication
          client={
            {
              drafts: {
                review: async () => {
                  reviews++
                  return { version: 3, token: 't', unpicked: 2, rows: [] }
                },
                confirmReview: async () => {
                  seen.push('confirmed')
                }
              }
            } as unknown as TeamStationClient
          }
          board={b}
          mode="publish"
          onDone={async () => {
            seen.push('left with ' + presence.open() + ' up')
          }}
          onCancel={() => {}}
        />
      </ModalPresenceProvider>
    )
    const visible = (): boolean[] =>
      drawn(PickerDialog).map(props => props.visible as boolean)
    expect(visible()).deep.eq([false])
    await click('Publish placements')
    expect(visible()).deep.eq([true])
    let leave: (() => void) | undefined
    await act(async () => {
      leave = presence.show()
    })
    await click('Confirm publication')
    await wait(EXIT_MS + 100)
    // Closed, still mounted, and waiting for the modal still on its way out.
    expect(visible()).deep.eq([false])
    expect(seen).deep.eq(['confirmed'])
    await act(async () => {
      leave!()
    })
    for (let tries = 0; tries < 40 && seen.length < 2; tries++) await wait(25)
    expect(seen).deep.eq(['confirmed', 'left with 0 up'])
    // Kept, as by somebody back before it had faded out, it reads again.
    expect(reviews).eq(1)
    await wait(EXIT_MS * 2 + 100)
    expect(reviews).eq(2)
  })

  it('chooses a sort on a full-screen page over the settings, in the one modal, its choice marked, and Cancel goes back to them', async () => {
    close = await mountAssessment(screen(reading(live())))
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="draft-sort-options"]')!
        .click()
    })
    const press = async (id: string): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
      })
      await wait(REDUCED_MS + 200)
    }
    const modals = drawn(Modal).length
    await press('draft-sort-field-1')
    // No second modal: iOS would drop one opened as the first one goes.
    expect(drawn(Modal)).length(modals)
    expect(drawn(Modal).filter(one => one.visible === true)).length(1)
    const choices = document.querySelector(
      '[data-testid="draft-sort-choices"]'
    )!
    // The page has its own title and scroller, and lies over the settings,
    // which stay as they were, out of a screen reader's way.
    const settings = document.querySelector(
      '[data-testid="draft-sort-field-1"]'
    )!
    const scroller = choices.closest('[data-testid="choice-scene-rows"]')!
    expect(scroller.contains(settings)).eq(false)
    expect(scroller.parentElement!.textContent).contains('Primary sort')
    expect(settings.closest('[aria-hidden="true"]')).not.eq(null)
    const inert = (): boolean =>
      settings.closest<HTMLElement>('[aria-hidden]')?.inert === true
    expect(inert(), 'nor in the keyboard’s').eq(true)
    expect(choices.closest('[aria-hidden="true"]')).eq(null)
    expect(
      choices
        .querySelector('[aria-selected="true"]')
        ?.getAttribute('aria-label')
    ).eq('Choose League age')
    await press('draft-sort-choices-cancel')
    expect(document.querySelector('[data-testid="draft-sort-choices"]')).eq(
      null
    )
    expect(settings.isConnected, 'the settings were there all along').eq(true)
    expect(inert()).eq(false)
    expect(settings.closest('[aria-hidden="true"]')).eq(null)
    // Back on Android, and Escape, leave the page, not the dialog.
    await press('draft-sort-field-1')
    await act(async () => {
      nativeProp<() => void>(settings, 'onRequestClose')()
    })
    await wait(REDUCED_MS + 200)
    expect(document.querySelector('[data-testid="draft-sort-choices"]')).eq(
      null
    )
    expect(text()).contains('Sort and columns')
    await press('draft-sort-field-1')
    await click('Choose Player')
    await wait(REDUCED_MS + 200)
    expect(
      document.querySelector('[data-testid="draft-sort-field-1"]')?.textContent
    ).contains('Player')
  })

  it('shows the turn as team rows with pictures and associations, a tap opening the team and no chevron', async () => {
    const b = live()
    const opened: string[] = []
    close = await mountAssessment(
      screen(reading(b), { onOpenTeam: id => opened.push(id) })
    )
    await faded()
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
    const tabs = [
      ...document.querySelectorAll('[aria-label="Players shown"] [role="tab"]')
    ].map(t => t.getAttribute('aria-label'))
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
    // The available body collapses as the picked one grows.
    await wait(REDUCED_MS + 80)
    expect(text()).contains('Picked by Comets')
    expect(text()).not.contains('Frank Thomas')
    // The pick history lists the accepted pick.
    expectInOrder('Pick history', '1. Ted Williams', 'Comets')
    await pressCommand('Undo latest pick')
    await click('Confirm undo')
    await wait(REDUCED_MS + 80)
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
          drafts: { board: async () => structuredClone(b), choices: noChoices }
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

/** A mounted component's props and key, as React holds them. */
interface Mounted {
  key: string | null
  props: Record<string, any>
}
/** The current tree's root, from the container React renders into. */
function currentRoot(): any {
  for (const host of document.body.children) {
    const at = Object.keys(host).find(k => k.startsWith('__reactContainer'))
    if (at != null)
      return (host as unknown as Record<string, any>)[at].stateNode.current
  }
  throw Error('Nothing mounted')
}
/** Every instance of `type` under `fiber`, in tree order. */
function instancesUnder(fiber: any, type: unknown): Mounted[] {
  const found: Mounted[] = []
  const walk = (node: any): void => {
    for (let child = node; child != null; child = child.sibling) {
      if (child.type === type)
        found.push({ key: child.key, props: child.memoizedProps })
      if (child.child != null) walk(child.child)
    }
  }
  walk(fiber.child)
  return found
}
/** Every mounted instance of `type`, in tree order. */
function mounted(type: unknown): Mounted[] {
  return instancesUnder(currentRoot(), type)
}
/** The `Expanding` drawn with `testID`. */
function expanding(testID: string): Mounted {
  const found = mounted(Expanding).find(one => one.props.testID === testID)
  if (found == null) throw Error('Missing Expanding ' + testID)
  return found
}
/** The keyed component holding the node drawn with `testID`. */
function keyedHolder(testID: string): any {
  const node = document.querySelector(`[data-testid="${testID}"]`)
  if (node == null) throw Error('Missing ' + testID)
  return fiberPath(node).findLast(fiber => fiber.key != null)
}
/** The `Expanding`s inside the component drawn with `testID`. */
function expandingsIn(testID: string): Mounted[] {
  const node = document.querySelector(`[data-testid="${testID}"]`)
  if (node == null) return []
  // The outermost component given this testID.
  const path = fiberPath(node)
  let at = path.length - 1
  while (path[at - 1]?.memoizedProps?.testID === testID) at--
  return instancesUnder(path[at], Expanding)
}
/** The key of the nearest keyed component holding the node drawn with `testID`. */
function keyOf(testID: string): string | null {
  return keyedHolder(testID)?.key ?? null
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
/** Lets a `StateCrossFade`'s old layer finish leaving, with motion on or reduced. */
async function faded(): Promise<void> {
  await wait(Math.max(EXIT_MS, REDUCED_MS) + 80)
}

describe('the draft eases each change on the UI thread (M5)', () => {
  const picked = (b: DraftBoard): void => {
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
  }
  const screen = (
    client: TeamStationClient,
    userId = 'admin'
  ): React.ReactElement => (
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
  const reading = (
    b: DraftBoard,
    more: Record<string, unknown> = {}
  ): TeamStationClient =>
    ({
      group: async () => ({ children: [] }),
      updateGroup: async () => ({}),
      drafts: {
        board: async () => structuredClone(b),
        choices: noChoices,
        ...more
      }
    }) as unknown as TeamStationClient

  /**
   * Mounts the draft with the board's 4-second refresh run by hand: the
   * answer reads the board as the next poll does.
   */
  const mountPolled = async (
    client: TeamStationClient
  ): Promise<() => Promise<void>> => {
    const realInterval = globalThis.setInterval
    const refreshes: Array<() => void> = []
    globalThis.setInterval = ((handler: () => void, ms?: number) => {
      if (ms !== 4000) return realInterval(handler, ms)
      refreshes.push(handler)
      return 0
    }) as typeof setInterval
    try {
      close = await mountAssessment(screen(client))
    } finally {
      globalThis.setInterval = realInterval
    }
    return async () => {
      await act(async () => {
        refreshes.at(-1)!()
      })
      await wait(20)
    }
  }

  it('passes the page column’s gap to every block that comes and goes in it, and one clock to both sides of each swap', async () => {
    const b = board()
    picked(b)
    close = await mountAssessment(screen(reading(b)))
    const gap = getTheme().rem(0.7)
    for (const id of [
      'draft-setup-block',
      'draft-started-block',
      'draft-turn-block',
      'draft-commands',
      'draft-your-turn-motion',
      'draft-counts',
      'draft-pick-history',
      'draft-settings'
    ])
      expect(expanding(id).props.gap, id).eq(gap)
    // Outside the scroll, the error line takes the Screen column's gap.
    expect(expanding('draft-error').props.gap).eq(getTheme().rem(0.6))
    // The setup and the started blocks, the counts and Draft settings run on
    // one clock, the reduced cross-fade's here (the test page asks for it).
    const ms = expanding('draft-setup-block').props.ms
    expect(ms).eq(REDUCED_MS)
    for (const id of ['draft-started-block', 'draft-counts', 'draft-settings'])
      expect(expanding(id).props.ms, id).eq(ms)
    // The commands and the order preview ease a change of their own height.
    expect(expanding('draft-commands').props.resize).eq('gentle')
    // Final pick and the next team swap at one ms.
    const swap = expandingsIn('draft-turn-block').filter(
      one => one.props.ms != null
    )
    expect(swap).length(2)
    expect(swap[0].props.ms).eq(swap[1].props.ms)
    // Two players and one picked: the next turn is the last.
    expect(swap.map(one => one.props.open)).deep.eq([true, false])
    // The pool's bodies swap at that ms too, with no gap: the scroller's
    // inner view has none. "No matching players." takes the pool column's.
    expect(expanding('draft-pool-available').props.ms).eq(ms)
    expect(expanding('draft-pool-picked').props.ms).eq(ms)
    expect(expanding('draft-pool-available').props.gap).eq(undefined)
    expect(expanding('draft-pool-picked').props.gap).eq(undefined)
    expect(expanding('draft-pool-available').props.resize).eq(true)
    expect(expanding('draft-pool-none').props.gap).eq(6)
  })

  it('grows and collapses the league age cutoff step gently, with the page column’s gap', async () => {
    for (const year of [2031, undefined]) {
      const b = board()
      b.state = 'setup'
      b.seasonYear = year
      close = await mountAssessment(screen(reading(b)))
      const step = expanding('draft-cutoff-step').props
      expect(step.open).eq(year != null)
      expect(step.gentle).eq(true)
      expect(step.gap).eq(getTheme().rem(0.7))
      await close()
      close = undefined
    }
  })

  it('grows the commands as gently as the turn above them collapses', async () => {
    const b = board()
    picked(b)
    b.state = 'finished'
    b.nextTeamId = null
    close = await mountAssessment(screen(reading(b)))
    expect(expanding('draft-turn-block').props.open).eq(false)
    expect(expanding('draft-turn-block').props.gentle).eq(true)
    expect(expanding('draft-commands').props.resize).eq('gentle')
  })

  it('keys the turn rows by turn, the pick history by pick id, and moves no pool or history row with a layout transition', async () => {
    const b = board()
    b.players.push({ ...b.players[1], name: 'Babe Ruth', userId: 'babe' })
    picked(b)
    close = await mountAssessment(screen(reading(b)))
    const history = mounted(MotionListCard).find(
      one => one.props.testID === 'draft-pick-history-rows'
    )!
    const rows = history.props.children as React.ReactElement[]
    expect(rows.map(row => row.key)).deep.eq(['p1'])
    // The turn rows: the current pick's turn, then the next, each a
    // cross-fade keyed by what it shows.
    const views = mounted(StateCrossFade).map(one => one.props.id as string)
    expect(views).include('current:1')
    expect(views).include('next:1')
    const shown = views.filter(key => key !== '').join(' ')
    expect(
      views.some(key => key.startsWith('1:comets:')),
      shown
    ).eq(false)
    expect(views.includes('1:foxes:manager'), shown).eq(true)
    expect(
      views.some(key => /^2:\w+:manager$/.test(key)),
      shown
    ).eq(true)
    // No pool or history row slides on its own.
    for (const id of [
      'draft-pool-available-rows',
      'draft-pool-picked-rows',
      'draft-pick-history-rows'
    ]) {
      const node = document.querySelector(`[data-testid="${id}"]`)
      if (node == null) continue
      for (const row of node.querySelectorAll('*')) {
        const at = Object.keys(row).find(k => k.startsWith('__reactFiber'))
        if (at == null) continue
        let fiber = (row as unknown as Record<string, any>)[at]
        while (fiber != null && fiber.stateNode !== node) {
          expect(fiber.memoizedProps?.layout, id).eq(undefined)
          fiber = fiber.return
        }
      }
    }
  })

  it('keys the pool’s header by its columns and the body by all it shows, swaps the bodies with none collapsing, and remounts the body on a search', async () => {
    const b = board()
    picked(b)
    close = await mountAssessment(screen(reading(b)))
    // The header cross-fades with the body when a column comes or goes.
    const columns = JSON.stringify([true, ['arm', 'arm2']])
    const key = (words: string): string =>
      JSON.stringify([[sortField('age')], columns, words, 0])
    const header = (): boolean =>
      mounted(StateCrossFade).some(one => one.props.id === columns)
    expect(keyOf('draft-pool-available-rows')).eq(key(''))
    expect(header()).eq(true)
    const shut = (): number =>
      expandingsIn('draft-pool-available-rows')
        .concat(expandingsIn('draft-pool-picked-rows'))
        .filter(one => one.props.open === false).length
    // Show picked swaps the two bodies; no row collapses.
    await choose('Show picked')
    expect(expanding('draft-pool-available').props.open).eq(false)
    expect(expanding('draft-pool-picked').props.open).eq(true)
    expect(shut()).eq(0)
    await choose('Show available')
    await wait(REDUCED_MS + 80)
    // A keystroke in Find a player remounts the body under a new key, with
    // no row left shut.
    await changeField('Find a player', 'Fr')
    await faded()
    expect(keyOf('draft-pool-available-rows')).eq(key('fr'))
    expect(header()).eq(true)
    // A space or a capital, which the filter does not read, changes nothing.
    const row = document.querySelector('[data-testid="draft-pool-row-frank"]')
    expect(row).not.eq(null)
    await changeField('Find a player', ' FR ')
    await faded()
    expect(keyOf('draft-pool-available-rows')).eq(key('fr'))
    expect(document.querySelector('[data-testid="draft-pool-row-frank"]')).eq(
      row
    )
    expect(shut()).eq(0)
    expect(text()).not.contains('Picked by')
  })

  it('cross-fades “Your turn” in the turn’s heading as the draft is paused', async () => {
    for (const state of ['live', 'paused'] as const) {
      const b = board()
      b.state = state
      close = await mountAssessment(screen(reading(b), 'randy'))
      const heading = mounted(StateCrossFade).find(one =>
        String(one.props.id).startsWith('current:')
      )!
      expect(heading.props.id).eq(
        state === 'live' ? 'current:0:yours' : 'current:0'
      )
      expect(text().includes('· Your turn')).eq(state === 'live')
      await close()
      close = undefined
    }
  })

  it('divides the sources’ rows, each keyed to collapse alone, and collapses the team order with its last team', async () => {
    const b = board()
    b.state = 'setup'
    close = await mountAssessment(screen(reading(b)))
    const card = mounted(MotionListCard).find(
      one => one.props.testID === 'draft-sources'
    )!
    expect(card).not.eq(undefined)
    // Three ways to add, the mapping, one assessment and the manual additions,
    // each in an Expanding of its own under a divider.
    expect(expandingsIn('draft-sources').map(one => one.props.open)).deep.eq(
      Array(6).fill(true)
    )
    const order = expanding('draft-team-order-block').props
    expect([order.open, order.gentleClose, order.gap]).deep.eq([
      true,
      true,
      getTheme().rem(0.7)
    ])
    await close()
    b.teams = []
    close = await mountAssessment(screen(reading(b)))
    expect(expanding('draft-team-order-block').props.open).eq(false)
    expect(text()).not.contains('Team order')
  })

  it('keeps Sort in a row that wraps and eases its height, with no layout transition of its own', async () => {
    const b = board()
    picked(b)
    close = await mountAssessment(screen(reading(b)))
    expect(expanding('draft-sort-row').props.resize).eq('gentle')
    const sort = document.querySelector('[data-testid="draft-sort-options"]')!
    const row = document.querySelector('[data-testid="draft-sort-row"]')!
    const path = fiberPath(sort)
    const from = path.findIndex(fiber => fiber.stateNode === row)
    for (const fiber of path.slice(from + 1))
      expect(fiber.memoizedProps?.layout).eq(undefined)
    expect(
      getComputedStyle(row.firstElementChild!.firstElementChild!).flexWrap
    ).eq('wrap')
  })

  it('spaces a player’s details as every draft dialog, its readings giving way to the buttons', async () => {
    close = await mountAssessment(screen(reading(board()), 'randy'))
    await click('Player details for Ted Williams, League age unavailable')
    const readings = document.querySelector(
      '[data-testid="draft-player-readings"]'
    )!
    const select = button('Select player')
    expect(stackGap(readings, select)).eq(getTheme().rem(1) + 'px')
    let stack = select.parentElement!
    while (!stack.contains(readings)) stack = stack.parentElement!
    expect(getComputedStyle(stack).flexShrink).eq('1')
  })

  it('grows a failed write’s error in its dialog, in the app’s font, and collapses it on the next press', async () => {
    let writes = 0
    close = await mountAssessment(
      screen(
        reading(board(), {
          state: async () => {
            if (++writes === 1) throw Error('The draft was not paused')
            await new Promise(resolve => setTimeout(resolve, 400))
          }
        })
      )
    )
    await pressCommand('Pause draft')
    expect(expanding('draft-dialog-error').props.gap).eq(getTheme().rem(1))
    await click('Confirm pause')
    const line = document.querySelector<HTMLElement>(
      '[data-testid="draft-dialog-error"] [role="alert"]'
    )!
    expect(line.textContent).eq('The draft was not paused')
    expect(getComputedStyle(line).fontFamily).contains(
      getTheme().regularTextFont.split(',')[0].replace(/["']/g, '')
    )
    await click('Confirm pause')
    expect(expanding('draft-dialog-error').props.open).eq(false)
    await wait(500)
  })

  it('cross-fades choosing assessments and reviewing their players as two pages with scrollers of their own', async () => {
    const saturday = { ...fieldExample().assessment, id: 'Saturday' }
    let previews = 0
    const client = {
      assessments: { list: async () => ({ assessments: [saturday] }) },
      drafts: {
        importPreview: async () => {
          if (++previews === 1) throw Error('The preview failed')
          return {
            sources: [saturday],
            metrics: [],
            players: [
              {
                userId: 'ted',
                name: 'Ted Williams',
                inPool: false,
                sources: []
              }
            ]
          }
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <DraftImports
        client={client}
        board={board()}
        onDone={async () => {}}
        onCancel={() => {}}
      />
    )
    const page = (): string => mounted(StateCrossFade)[0].props.id
    expect(mounted(StateCrossFade)[0].props.fill).eq(true)
    expect(page()).eq('choose')
    await act(async () => {
      document
        .querySelector<HTMLInputElement>('[aria-label="Use Saturday tryouts"]')!
        .click()
    })
    await click('Preview players')
    expect(expanding('draft-import-error').props.open).eq(true)
    expect(text()).contains('The preview failed')
    await click('Preview players')
    expect(page()).eq('review')
    // The page left fades out over the one that comes.
    expect(
      document.querySelector('[data-testid="draft-import-choose"]')
    ).not.eq(null)
    await wait(400)
    expect(document.querySelector('[data-testid="draft-import-choose"]')).eq(
      null
    )
    expect(text()).contains('1 unique player')
    await click('Change assessments')
    expect(page()).eq('choose')
  })

  it('collapses exactly one pool row when a pick is confirmed', async () => {
    const b = board()
    b.canAdmin = false
    const client = reading(b, {
      pick: async () => {
        picked(b)
        b.version++
      }
    })
    close = await mountAssessment(screen(client, 'randy'))
    const shut = (): Mounted[] =>
      expandingsIn('draft-pool-available-rows').filter(
        one => one.props.open === false
      )
    expect(shut()).length(0)
    await click('Player details for Ted Williams, League age unavailable')
    await fromDetails('Select player')
    await click('Confirm pick')
    // The pick's answer and the board's redraw come in their own time.
    for (let tries = 0; tries < 80 && shut().length === 0; tries++)
      await wait(25)
    expect(shut()).length(1)
    for (let tries = 0; tries < 80 && shut().length > 0; tries++) await wait(25)
    expect(shut()).length(0)
    expect(text()).contains('1. Ted Williams')
  })

  it('keeps a pressed column heading, and the keyboard’s focus on it, through each sort', async () => {
    close = await mountAssessment(screen(reading(board())))
    const heading = document.querySelector<HTMLElement>(
      '[aria-label="Sort by Player"]'
    )!
    heading.focus()
    for (const arrow of ['↑', '↓', '↑']) {
      await act(async () => {
        heading.click()
      })
      await faded()
      expect(document.activeElement).eq(heading)
      expect(heading.isConnected).eq(true)
      expect(heading.textContent).eq('Player ' + arrow)
    }
  })

  it('cross-fades the pool whole to an import of many players, with no row growing, and grows the row of one added alone', async () => {
    const b = board()
    b.state = 'setup'
    const poll = await mountPolled(reading(b))
    const add = (count: number): void => {
      const at = b.players.length
      for (let one = 0; one < count; one++)
        b.players.push({
          ...b.players[1],
          name: 'Babe Ruth ' + (at + one),
          userId: 'babe' + (at + one)
        })
      b.version++
    }
    const growing = (): number =>
      expandingsIn('draft-pool-available-rows').filter(
        one => one.props.appear === true
      ).length
    const before = keyOf('draft-pool-available-rows')
    add(1)
    await poll()
    for (let tries = 0; tries < 40 && growing() === 0; tries++) await wait(25)
    expect(growing(), text().slice(-300)).eq(1)
    expect(keyOf('draft-pool-available-rows')).eq(before)
    add(40)
    await poll()
    await faded()
    expect(keyOf('draft-pool-available-rows')).not.eq(before)
    expect(growing()).eq(0)
    expect(text()).contains('Draft pool · 43')
    // Those near the screen are drawn, and the rest keep their room.
    expect(
      document.querySelectorAll(
        '[data-testid="draft-pool-available-rows"] [data-testid^="draft-pool-row-"]'
      ).length
    ).greaterThan(9)
  })

  it('draws the rows of a season’s pool that are near the screen, wherever the page stands', async () => {
    const b = board()
    b.players = Array.from({ length: 1670 }, (_, at) => ({
      ...b.players[1],
      name: 'Babe Ruth ' + String(at).padStart(4, '0'),
      userId: 'babe' + String(at).padStart(4, '0')
    }))
    let past = 0
    let scroll = (): void => undefined
    const place = {
      past: () => past,
      watch: (scrolled: () => void) => {
        scroll = scrolled
        return () => undefined
      }
    }
    close = await mountAssessment(
      <DraftPool place={place} board={b} query="" />
    )
    const drawn = (): string[] =>
      [...document.querySelectorAll('[data-testid^="draft-pool-row-"]')].map(
        row => row.getAttribute('data-testid')!.slice(-4)
      )
    expect(drawn()[0]).eq('0000')
    expect(drawn().length).greaterThan(9).lessThan(80)
    past = 50_000
    await act(async () => {
      scroll()
    })
    expect(Number(drawn()[0])).greaterThan(400)
    expect(drawn().length).greaterThan(9).lessThan(120)
    // Past the end, as when a search shortens the list: its last rows.
    past = 9_000_000
    await act(async () => {
      scroll()
    })
    expect(drawn().at(-1)).eq('1669')
    // Whatever the pool holds, the rows not drawn are a view or two.
    const layer = document.querySelector(
      '[data-testid="draft-pool-available-order"]'
    )!
    expect(layer.querySelectorAll('*').length).lessThan(80 * 40)
  })

  it('fades the pool once for a read that changes many players, their cells at once and their rows in place', async () => {
    const b = board()
    b.players = Array.from({ length: 14 }, (_, at) => ({
      ...b.players[0],
      name: 'Babe Ruth ' + String(at).padStart(2, '0'),
      userId: 'babe' + String(at).padStart(2, '0')
    }))
    const poll = await mountPolled(reading(b))
    const rate = (count: number, value: number): void => {
      b.players = b.players.map((p, at) =>
        at < count
          ? {
              ...p,
              combined: { ...p.combined, arm: { value, contributors: 1 } }
            }
          : p
      )
      b.version++
    }
    const row = (): Element =>
      document.querySelector(
        '[data-testid="draft-pool-available-rows"] [data-testid="draft-pool-row-babe00"]'
      )!
    const shows = (): number =>
      Number(
        document.querySelector<HTMLElement>(
          '[data-testid="draft-pool-available-order"]'
        )!.style.opacity
      )
    const kept = row()
    const key = keyOf('draft-pool-available-rows')
    const watch = async (words: string): Promise<number> => {
      let least = 1
      for (let at = 0; at < 80; at++) {
        least = Math.min(least, shows())
        if (row().textContent!.includes(words) && shows() === 1) break
        await wait(10)
      }
      expect(row().textContent).contains(words)
      return least
    }
    // A few change each in its own cell, the pool standing.
    rate(3, 3)
    await poll()
    expect(await watch('3')).eq(1)
    await faded()
    rate(14, 4)
    await poll()
    expect(await watch('4')).lessThan(0.3)
    expect(row() === kept).eq(true)
    expect(keyOf('draft-pool-available-rows')).eq(key)
  })

  it('fades the pool out and in as a rating that arrives moves a player past another, building no row again, and not as one arrives that moves nobody', async () => {
    const b = board()
    const rate = (userId: string, value: number): void => {
      b.players = b.players.map(p =>
        p.userId === userId
          ? {
              ...p,
              combined: { ...p.combined, arm: { value, contributors: 1 } }
            }
          : p
      )
      b.version++
    }
    rate('ted', 4)
    rate('frank', 3)
    const poll = await mountPolled(reading(b))
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Sort by Throwing"]')!
        .click()
    })
    await faded()
    const order = (): Array<string | null> =>
      [
        ...document.querySelectorAll(
          '[data-testid="draft-pool-available-rows"] [data-testid^="draft-pool-row-"]'
        )
      ].map(row => row.getAttribute('data-testid'))
    const [first, second] = order()
    const before = keyOf('draft-pool-available-rows')
    rate('ted', 5)
    await poll()
    await faded()
    expect(order()).deep.eq([first, second])
    expect(keyOf('draft-pool-available-rows')).eq(before)
    const rowOf = (id: string | null): Element =>
      document.querySelector(
        `[data-testid="draft-pool-available-rows"] [data-testid="${id}"]`
      )!
    const kept = [rowOf(first), rowOf(second)]
    const shows = (): number =>
      Number(
        document.querySelector<HTMLElement>(
          '[data-testid="draft-pool-available-order"]'
        )!.style.opacity
      )
    expect(shows()).eq(1)
    rate('ted', 1)
    await poll()
    // They change places only while nothing of them shows.
    let least = 1
    for (let at = 0; at < 60 && order()[0] === first; at++) {
      least = Math.min(least, shows())
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })
    }
    expect(least).lessThan(0.3)
    expect(order()).deep.eq([second, first])
    expect(shows()).lessThan(0.3)
    await faded()
    await faded()
    expect(shows()).eq(1)
    expect(rowOf(first) === kept[0] && rowOf(second) === kept[1]).eq(true)
    expect(keyOf('draft-pool-available-rows')).eq(before)
  })

  it('draws the pick history and Draft settings again for a new board, not for a letter or a dialog', async () => {
    const b = board()
    picked(b)
    close = await mountAssessment(screen(reading(b)))
    /** What a letter must not redraw: each card's own list of rows. */
    const drawnRows = (): unknown[] =>
      mounted(MotionListCard)
        .filter(one =>
          ['draft-pick-history-rows', 'draft-team-order', 'draft-sources'].some(
            id => one.props.testID === id
          )
        )
        .map(one => one.props.children)
    const before = drawnRows()
    expect(before.length).gte(3)
    await changeField('Find a player', 'Fr')
    await faded()
    await pressCommand('Pause draft')
    await click('Cancel')
    const after = drawnRows()
    expect(after).length(before.length)
    after.forEach((rows, at) => {
      expect(rows, 'the same rows, not drawn again').eq(before[at])
    })
  })

  it('draws no team of the setup again for a letter of the player search', async () => {
    const b = board()
    b.state = 'setup'
    close = await mountAssessment(screen(reading(b)))
    const teams = (): unknown[] =>
      mounted(MotionListCard)
        .filter(one => one.props.testID === 'draft-team-order')
        .map(one => one.props.children)
    const before = teams()
    expect(before).length(1)
    await changeField('Find a player', 'Fr')
    await faded()
    const after = teams()
    expect(after).length(1)
    expect(after[0], 'the same rows, not drawn again').eq(before[0])
  })

  it('draws the pick history plain at rest but for the latest pick, a new one growing in, and an undone one collapsing at once', async () => {
    const b = board()
    picked(b)
    const poll = await mountPolled(reading(b))
    const easing = (): Mounted[] => expandingsIn('draft-pick-history-rows')
    const history = (): string =>
      document.querySelector('[data-testid="draft-pick-history-rows"]')
        ?.textContent ?? ''
    expect(history()).contains('1. Ted Williams')
    const eased = (): unknown[] =>
      easing().map(one => [one.props.open, one.props.appear])
    // Only the pick an undo takes away is ready to collapse.
    expect(eased()).deep.eq([[true, false]])
    b.picks = [
      ...b.picks,
      {
        ...b.picks[0],
        id: 'p2',
        turn: 2,
        teamId: 'foxes',
        playerId: 'frank',
        actorId: 'greg'
      }
    ]
    b.version++
    await poll()
    for (let tries = 0; tries < 40 && easing().length === 1; tries++)
      await wait(25)
    expect(eased()).deep.eq([
      [true, true],
      [true, false]
    ])
    // The one before it rests, and leaves nothing for a commit to copy.
    await wait(REDUCED_MS + STALL_MS + 100)
    expect(eased()).deep.eq([[true, true]])
    expect(history()).contains('2. Frank Thomas')
    b.picks = b.picks.map(p =>
      p.id === 'p2' ? { ...p, undoneAt: 'now', undoneBy: 'admin' } : p
    )
    b.version++
    await poll()
    for (
      let tries = 0;
      tries < 40 && !easing().some(one => one.props.open === false);
      tries++
    )
      await wait(25)
    expect(easing()[0].props.open).eq(false)
    expect(history()).contains('2. Frank Thomas')
    await wait(REDUCED_MS + 100)
    expect(history()).not.contains('Frank Thomas')
    expect(history()).contains('1. Ted Williams')
  })

  /** `picked` with Frank Thomas picked second. */
  const pickedTwice = (b: DraftBoard): void => {
    picked(b)
    b.picks.push({
      ...b.picks[0],
      id: 'p2',
      turn: 2,
      teamId: 'foxes',
      playerId: 'frank',
      actorId: 'greg'
    })
  }
  /** The latest pick undone, as the next poll reads it. */
  const undoLatest = (b: DraftBoard): void => {
    b.picks = b.picks.map((p, at) =>
      at === b.picks.length - 1
        ? { ...p, undoneAt: 'now', undoneBy: 'admin' }
        : p
    )
    b.version++
  }
  /** What a row or a section is given of its motion. */
  const motionOf = (one: Mounted): Record<string, unknown> => ({
    open: one.props.open,
    gentle: one.props.gentle === true,
    gentleClose: one.props.gentleClose === true,
    even: one.props.closesAsItOpens === true
  })
  /** Waits for `found` to give something, a poll's fade at most. */
  const soon = async (found: () => Mounted | undefined): Promise<Mounted> => {
    for (let tries = 0; tries < 40; tries++) {
      const one = found()
      if (one != null) return one
      await wait(25)
    }
    throw Error('Never drawn: ' + text().slice(-300))
  }
  const growingIn = (testID: string) => (): Mounted | undefined =>
    expandingsIn(testID).find(one => one.props.appear === true)

  it('brings an undone pick’s player back on a slow start as the pick’s row closes in the time that takes', async () => {
    const b = board()
    pickedTwice(b)
    const poll = await mountPolled(reading(b))
    undoLatest(b)
    await poll()
    expect(
      motionOf(await soon(growingIn('draft-pool-available-rows')))
    ).deep.eq({ open: true, gentle: true, gentleClose: true, even: true })
    const leaving = await soon(() =>
      expandingsIn('draft-pick-history-rows').find(
        one => one.props.open === false
      )
    )
    expect(motionOf(leaving)).deep.eq({
      open: false,
      gentle: true,
      gentleClose: true,
      even: true
    })
  })

  it('closes the history section on a pool row’s clock as the only pick is undone, and opens it on that clock at the next', async () => {
    const restore = preferMotion(false)
    try {
      const b = board()
      picked(b)
      const poll = await mountPolled(reading(b))
      const section = (): Record<string, unknown> =>
        motionOf(expanding('draft-pick-history'))
      const clock = { gentle: true, gentleClose: false, even: true }
      undoLatest(b)
      await poll()
      await soon(() =>
        mounted(Expanding).find(
          one =>
            one.props.testID === 'draft-pick-history' &&
            one.props.open === false
        )
      )
      expect(section()).deep.eq({ open: false, ...clock })
      await wait(ENTER_MS + 80)
      expect(text()).not.contains('Pick history')
      picked(b)
      b.version++
      await poll()
      expect(section()).deep.eq({ open: true, ...clock })
    } finally {
      await close?.()
      close = undefined
      restore()
    }
  })

  it('swaps “No picks yet.” for a team’s card in the commit that shuts the pool row, and back at the undo, all on one clock', async () => {
    const b = board()
    picked(b)
    const poll = await mountPolled(reading(b))
    await choose(b.teams.find(t => t.teamId === 'foxes')!.name)
    await faded()
    const clock = { gentle: true, gentleClose: false, even: true }
    const swap = (): Array<Record<string, unknown>> => [
      motionOf(expanding('draft-picks-none')),
      motionOf(expanding('draft-picks-card'))
    ]
    expect(swap()).deep.eq([
      { open: true, ...clock },
      { open: false, ...clock }
    ])
    pickedTwice(b)
    b.version++
    await poll()
    const leaving = await soon(() =>
      expandingsIn('draft-pool-available-rows').find(
        one => one.props.open === false
      )
    )
    expect(motionOf(leaving).even).eq(true)
    expect(swap()).deep.eq([
      { open: false, ...clock },
      { open: true, ...clock }
    ])
    // The pool's row has closed, so the player grows in anew.
    await wait(ENTER_MS + STALL_MS)
    undoLatest(b)
    await poll()
    await soon(growingIn('draft-pool-available-rows'))
    expect(swap()).deep.eq([
      { open: true, ...clock },
      { open: false, ...clock }
    ])
    // It goes on showing the pick as it closes.
    expect(text()).contains('2. ')
  })

  it('closes “No matching players.” on a pool row’s clock as a player comes back', async () => {
    const b = board()
    b.unavailablePlayerIds = b.players.map(p => p.userId)
    const poll = await mountPolled(reading(b))
    expect(text()).contains('No matching players.')
    b.unavailablePlayerIds = ['frank']
    b.version++
    await poll()
    await soon(growingIn('draft-pool-available-rows'))
    expect(motionOf(expanding('draft-pool-none'))).deep.eq({
      open: false,
      gentle: true,
      gentleClose: false,
      even: true
    })
  })

  it('shuts a picked player’s row in the commit that brings the pick’s row into the history, both on one clock', async () => {
    const b = board()
    picked(b)
    const poll = await mountPolled(reading(b))
    pickedTwice(b)
    b.version++
    await poll()
    const opening = await soon(growingIn('draft-pick-history-rows'))
    const leaving = expandingsIn('draft-pool-available-rows').find(
      one => one.props.open === false
    )
    if (leaving == null) throw Error('The pool row was not told to shut')
    const clock = { gentle: true, gentleClose: true, even: true }
    expect(motionOf(opening)).deep.eq({ open: true, ...clock })
    expect(motionOf(leaving)).deep.eq({ open: false, ...clock })
    expect(leaving.props.height).greaterThan(0)
  })

  it('goes on showing the pool’s last player as the pick that empties it closes the row', async () => {
    const b = board()
    b.players = b.players.slice(0, 1)
    const poll = await mountPolled(reading(b))
    const name = b.players[0].name
    const rows = (): string =>
      document.querySelector('[data-testid="draft-pool-available-rows"]')
        ?.textContent ?? ''
    expect(rows()).contain(name)
    picked(b)
    b.version++
    await poll()
    const leaving = await soon(() =>
      expandingsIn('draft-pool-available-rows').find(
        one => one.props.open === false
      )
    )
    expect(leaving.props.open).eq(false)
    expect(rows()).contain(name)
  })

  it('closes a player removed in setup in the shorter time, with no pick’s row beside it', async () => {
    const b = board()
    b.state = 'setup'
    const poll = await mountPolled(reading(b))
    b.players = b.players.filter(p => p.userId !== 'frank')
    b.version++
    await poll()
    const leaving = await soon(() =>
      expandingsIn('draft-pool-available-rows').find(
        one => one.props.open === false
      )
    )
    expect(motionOf(leaving)).deep.eq({
      open: false,
      gentle: true,
      gentleClose: true,
      even: false
    })
  })

  it('moves what stands around the pool on the clock of a pick’s rows', async () => {
    const b = board()
    picked(b)
    await mountPolled(reading(b))
    const clock = (id: string): Record<string, unknown> => {
      const { gentle, gentleClose, closesAsItOpens, resize } =
        expanding(id).props
      return { gentle, gentleClose, closesAsItOpens, resize }
    }
    const none = {
      gentle: undefined,
      gentleClose: undefined,
      closesAsItOpens: undefined,
      resize: undefined
    }
    expect(clock('draft-your-turn-motion')).deep.eq({
      ...none,
      gentle: true,
      closesAsItOpens: true
    })
    expect(clock('draft-turn-block')).deep.eq({
      ...none,
      gentle: true,
      closesAsItOpens: true
    })
    for (const id of ['draft-final-pick', 'draft-next-team'])
      expect(clock(id), id).deep.eq({ ...none, gentle: true })
    for (const id of ['draft-commands', 'draft-sort-row'])
      expect(clock(id), id).deep.eq({ ...none, resize: 'gentle' })
  })

  it('grows a pick into the shown picked players and into the history on one slow start', async () => {
    const b = board()
    picked(b)
    const poll = await mountPolled(reading(b))
    await choose('Show picked')
    await faded()
    pickedTwice(b)
    b.version++
    await poll()
    expect(motionOf(await soon(growingIn('draft-pool-picked-rows'))).gentle).eq(
      true
    )
    expect(
      motionOf(await soon(growingIn('draft-pick-history-rows'))).gentle
    ).eq(true)
  })

  it('gives each pool row the text it draws and one function, so a row not drawn again holds no old board', async () => {
    const b = board()
    b.players.push(
      ...Array.from({ length: 4 }, (_, at) => ({
        ...b.players[1],
        name: 'Player ' + at,
        userId: 'more' + at
      }))
    )
    const poll = await mountPolled(reading(b))
    /** What the memoized row drawn for `userId` was given. */
    const given = (userId: string): Record<string, unknown> => {
      const node = document.querySelector(
        `[data-testid="draft-pool-row-${userId}"]`
      )!
      return fiberPath(node).findLast(
        fiber => fiber.memoizedProps?.drawn != null
      )!.memoizedProps!
    }
    const before = given('more0')
    // Each poll rates another player, redrawing that row alone.
    for (let at = 1; at < 4; at++) {
      b.players.find(p => p.userId === 'more' + at)!.combined = {
        arm: { value: at, contributors: 1 }
      }
      b.version++
      await poll()
    }
    expect(given('more0'), 'not drawn again').eq(before)
    expect(given('more3').drawn).not.eq(before.drawn)
    const functions = new Set<unknown>()
    for (const id of ['ted', 'more0', 'more1', 'more2', 'more3'])
      for (const value of Object.values(given(id))) {
        expect(value === null || typeof value !== 'object', id).eq(true)
        if (typeof value === 'function') functions.add(value)
      }
    expect(functions.size, 'one onOpen, whichever board drew the row').eq(1)
  })

  it('draws no resting pool row again as the draft starts, and tells the one a pick takes, and brings back, whose clock it is on', async () => {
    const b = board()
    b.state = 'setup'
    b.picks = []
    const poll = await mountPolled(reading(b))
    const given = (userId: string): Record<string, unknown> =>
      fiberPath(
        document.querySelector(`[data-testid="draft-pool-row-${userId}"]`)!
      ).findLast(fiber => fiber.memoizedProps?.paired !== undefined)!
        .memoizedProps!
    const ids = b.players.map(p => p.userId)
    const before = ids.map(given)
    expect(before.map(one => one.paired)).deep.eq(ids.map(() => false))
    b.state = 'live'
    b.version++
    await poll()
    for (const [at, id] of ids.entries())
      expect(given(id), id + ' not drawn again').eq(before[at])
    picked(b)
    b.version++
    await poll()
    // Closing: told in the commit that takes it away.
    expect(given('ted').open).eq(false)
    expect(given('ted').paired).eq(true)
    b.picks = []
    b.version++
    await poll()
    expect(given('ted').open).eq(true)
    expect(given('ted').paired).eq(true)
  })

  for (const platform of ['android', 'web'] as const)
    it(`on ${platform} draws the pool’s rows with no Expanding until a pick takes one away, which then collapses as it last showed`, async () => {
      const previous = Platform.OS
      try {
        Platform.OS = platform
        const b = board()
        b.canAdmin = false
        const client = reading(b, {
          pick: async () => {
            picked(b)
            b.version++
          }
        })
        close = await mountAssessment(screen(client, 'randy'))
        const rows = (): Mounted[] => expandingsIn('draft-pool-available-rows')
        const row = (): Element | null =>
          document.querySelector(
            '[data-testid="draft-pool-available-rows"] [data-testid="draft-pool-row-ted"]'
          )
        expect(row()?.textContent).contains('Available')
        expect(rows()).length(0)
        await click('Player details for Ted Williams, League age unavailable')
        await fromDetails('Select player')
        await click('Confirm pick')
        for (let tries = 0; tries < 80 && rows().length === 0; tries++)
          await wait(25)
        expect(rows()).length(1)
        for (let tries = 0; tries < 80 && row() != null; tries++) {
          expect(row()!.textContent).not.contains('Picked by')
          await wait(25)
        }
        expect(row()).eq(null)
      } finally {
        Platform.OS = previous
      }
    })

  it('draws Step 4 as a setting row and the started Pick order as a label and its value', async () => {
    const b = board()
    b.state = 'setup'
    close = await mountAssessment(screen(reading(b)))
    const segment = mounted(SettingSegmentRow)
    expect(segment).length(1)
    expect(segment[0].props.label).eq('Pick order')
    expect(segment[0].props.selected).eq('snake')
    expect(
      segment[0].props.options.map((o: { label: string }) => o.label)
    ).deep.eq(['Snake order', 'Round robin'])
    // The order preview cross-fades, keyed by the order and the teams.
    expect(expanding('draft-order-preview').props.resize).eq(true)
    expect(expanding('draft-order-preview').props.gap).eq(getTheme().rem(0.7))
    await close()
    const started = board()
    close = await mountAssessment(screen(reading(started)))
    expect(mounted(SettingSegmentRow)).length(0)
    const row = mounted(ListRow).find(one => one.props.title === 'Pick order')!
    // With the title at its own width, the value holds the right edge itself.
    expect(row.props.keepTitle).eq(true)
    expect(getComputedStyle(words('Snake order')).marginLeft).eq('auto')
  })

  it('draws Finish draft in the blue pill with the theme’s button text, and the card in its tokens', async () => {
    const theme = getTheme()
    close = await mountAssessment(screen(reading(board())))
    const admin = mounted(Button).find(
      one => one.props.label === 'Finish draft'
    )!
    expect(admin.props.color).eq(theme.scoreActionColor)
    expect(admin.props.textColor).eq(undefined)
    await close()
    close = await mountAssessment(screen(reading(board()), 'randy'))
    const card = document.querySelector<HTMLElement>(
      '[data-testid="draft-your-turn"]'
    )!
    const style = getComputedStyle(card)
    const rgb = (hex: string): string =>
      'rgb(' +
      [1, 3, 5]
        .map(at => Number.parseInt(hex.slice(at, at + 2), 16))
        .join(', ') +
      ')'
    expect(style.backgroundColor).eq(rgb(theme.turnCallColor))
    expect(style.borderTopLeftRadius).eq(theme.rem(theme.radiusRem) + 'px')
    expect(getComputedStyle(words('Your turn to pick.')).color).eq(
      rgb(theme.turnCallTextColor)
    )
  })

  it('runs the card’s sweep, and stops it when the card goes', async () => {
    const b = board()
    const layOut = (node: Element, width: number): void => {
      // The card's own onLayout, not one of a view around it.
      const onLayout = fiberPath(node).findLast(
        fiber => fiber.memoizedProps?.onLayout != null
      )!.memoizedProps!.onLayout as (e: unknown) => void
      act(() => {
        onLayout({ nativeEvent: { layout: { width, height: 60 } } })
      })
    }
    const restore = preferMotion(false)
    const unsized = fakeWindowSize({ width: 390, height: 844 })
    // Where the page has every view: the test page lays nothing out.
    let y = 100
    const proto = window.HTMLElement.prototype
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ x: 0, y, left: 0, top: y, width: 300, height: 60 })
    })
    // Reanimated asks the page's global for each frame of an animation.
    const asked = Object.getOwnPropertyDescriptor(
      globalThis,
      'requestAnimationFrame'
    )!
    const frames = (asked.value as typeof requestAnimationFrame).bind(
      globalThis
    )
    let counting = false
    let requested = 0
    try {
      const unmount = await mountAssessment(screen(reading(b), 'randy'))
      await wait(30)
      layOut(document.querySelector('[data-testid="draft-your-turn"]')!, 300)
      const sweep = (): string =>
        document.querySelector<HTMLElement>(
          '[data-testid="draft-your-turn-sweep"]'
        )?.style.transform ?? ''
      await wait(300)
      const first = sweep()
      await wait(300)
      expect(
        sweep(),
        String(
          document.querySelector('[data-testid="draft-your-turn-sweep"]')
            ?.outerHTML
        ).slice(0, 300)
      ).not.eq('')
      expect(sweep()).not.eq(first)
      await unmount()
      // Scrolled out of the window, or under another screen, it stands still.
      const still = async (view: React.ReactElement): Promise<void> => {
        const gone = await mountAssessment(view)
        layOut(document.querySelector('[data-testid="draft-your-turn"]')!, 300)
        await wait(150)
        const rest = sweep()
        await wait(400)
        expect(sweep()).eq(rest)
        await gone()
      }
      await still(
        <SceneShownProvider value={false}>
          <YourTurnCard />
        </SceneShownProvider>
      )
      y = -900
      await still(<YourTurnCard />)
      // Once the card has gone, no frame is asked for its sweep.
      Object.defineProperty(globalThis, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: (callback: FrameRequestCallback) => {
          if (counting) requested++
          return frames(callback)
        }
      })
      await wait(100)
      counting = true
      await wait(300)
      expect(requested).eq(0)
    } finally {
      Object.defineProperty(globalThis, 'requestAnimationFrame', asked)
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
      unsized()
      restore()
    }
  })
})

describe('the draft’s table and pick history', () => {
  const pick = (
    turn: number,
    teamId: string,
    playerId: string
  ): DraftBoard['picks'][number] => ({
    id: 'p' + turn,
    turn,
    teamId,
    playerId,
    actorId: 'randy',
    at: '',
    proxy: false,
    undoneAt: null,
    undoneBy: null
  })
  const PLAYERS = ['Hank Aaron', 'Babe Ruth', 'Willie Mays', 'Ty Cobb']
  /** A live draft of three teams, Owls between the other two. */
  const three = (): DraftBoard => {
    const b = board()
    b.teams.splice(1, 0, { ...b.teams[0], teamId: 'owls', name: 'Owls' })
    b.players.push(
      ...PLAYERS.map(name => ({ ...b.players[1], name, userId: name }))
    )
    return b
  }
  /** Mounts the draft; the answer reads the board again, as a poll does. */
  const mountDraft = async (
    b: DraftBoard,
    /** What the screen stands in. */
    around = (screen: React.ReactElement): React.ReactElement => screen
  ): Promise<() => Promise<void>> => {
    const client = {
      group: async () => ({ children: [] }),
      drafts: { board: async () => structuredClone(b), choices: noChoices }
    } as unknown as TeamStationClient
    const realInterval = globalThis.setInterval
    const refreshes: Array<() => void> = []
    globalThis.setInterval = ((handler: () => void, ms?: number) => {
      if (ms !== 4000) return realInterval(handler, ms)
      refreshes.push(handler)
      return 0
    }) as typeof setInterval
    try {
      close = await mountAssessment(
        around(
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
      )
    } finally {
      globalThis.setInterval = realInterval
    }
    return async () => {
      b.version++
      await act(async () => {
        refreshes.at(-1)!()
      })
      await faded()
      await faded()
    }
  }
  const at = (testID: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!
  const pills = (): string[] =>
    [...at('draft-pick-history').querySelectorAll('[role="tab"]')].map(one =>
      String(one.getAttribute('aria-label'))
    )
  const history = (): string => at('draft-picks-shown').textContent ?? ''
  const historyRows = (): Mounted =>
    mounted(MotionListCard).find(
      one => one.props.testID === 'draft-pick-history-rows'
    )!
  const listKey = (): string =>
    String(expanding('draft-picks-shown').props.resizeOn)
  const chosen = (label: string): string | null =>
    tab(label).getAttribute('aria-selected')

  it('carries the table on past the reading column as far as its columns need, and nothing else', async () => {
    const theme = getTheme()
    const column = theme.rem(theme.maxContentWidthRem)
    const player = 175
    const age = 98
    const rating = 120
    for (const { width, ratings } of [
      { width: 375, ratings: 2 },
      { width: 375, ratings: 12 },
      { width: 1000, ratings: 2 },
      { width: 1000, ratings: 12 },
      { width: 1400, ratings: 2 },
      { width: 1400, ratings: 12 },
      { width: 2000, ratings: 2 },
      { width: 2000, ratings: 12 }
    ]) {
      const label = `${width} px, ${ratings} ratings`
      const restore = fakeWindowSize({ width, height: 900 })
      try {
        const b = board()
        b.metrics = Array.from({ length: ratings }, (_, n) => ({
          ...b.metrics[0],
          id: 'arm' + n,
          name: 'Throwing ' + n
        }))
        await mountDraft(b)
        const margin = theme.rem(
          edgeMarginRem(theme, width < 600 ? 'phone' : 'tablet')
        )
        const reading = Math.min(width, column) - 2 * margin
        const reach = (): number => {
          const { marginRight } = getComputedStyle(at('draft-pool-table'))
          return 0 - Number.parseFloat(marginRight)
        }
        const tableWidth = reading + reach()
        const needs = player + age + ratings * rating
        // To its last column or to the pane's own margin; never narrower
        // than the reading column.
        expect(tableWidth, label).closeTo(
          Math.max(reading, Math.min(needs, width - 2 * margin)),
          0.01
        )
        // The page reaches both edges, its padding keeping the rest where
        // the reading column has it.
        const page = getComputedStyle(at('draft-page'))
        const content = getComputedStyle(at('draft-page').firstElementChild!)
        const left = Number.parseFloat(page.marginLeft)
        const right = Number.parseFloat(page.marginRight)
        expect(left, label).closeTo(-margin, 0.01)
        expect(reading - left - right, label).closeTo(
          width - margin + margin,
          0.01
        )
        expect(Number.parseFloat(content.paddingLeft), label).closeTo(
          margin,
          0.01
        )
        expect(Number.parseFloat(content.paddingRight), label).closeTo(
          -right,
          0.01
        )
        // Hiding League age leaves the table as wide as it was.
        const before = reach()
        await click('Sort and columns')
        await act(async () => {
          document
            .querySelector<HTMLElement>(
              '[data-testid="draft-age-column"] input'
            )!
            .click()
        })
        await faded()
        expect(at('draft-age-ted'), label).eq(null)
        expect(reach(), label).eq(before)
        await close?.()
        close = undefined
      } finally {
        restore()
      }
    }
  })

  it('follows the window as it is resized', async () => {
    const b = board()
    b.metrics = Array.from({ length: 12 }, (_, n) => ({
      ...b.metrics[0],
      id: 'arm' + n
    }))
    const reach = (): number =>
      0 -
      Number.parseFloat(getComputedStyle(at('draft-pool-table')).marginRight)
    const size = { width: 1000, height: 900 }
    const restore = fakeWindowSize(size)
    try {
      await mountDraft(b)
      expect(reach()).eq(40)
      size.width = 1200
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
      expect(reach()).eq(240)
      size.width = 800
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
      expect(reach()).eq(0)
    } finally {
      await close?.()
      close = undefined
      restore()
    }
  })

  it('draws neither the page nor the pool again as the window or Tess’s divider is dragged, only their scrollers', async () => {
    const b = board()
    b.metrics = Array.from({ length: 12 }, (_, n) => ({
      ...b.metrics[0],
      id: 'arm' + n
    }))
    const reach = (): number =>
      0 -
      Number.parseFloat(getComputedStyle(at('draft-pool-table')).marginRight)
    /** New once the draft screen draws again, and once the pool does. */
    const drawn = (): unknown[] => [
      mounted(DraftPool)[0].props,
      mounted(DraftSort)[0].props
    ]
    let divide = (width: number): void => {
      throw Error('No pane for ' + width)
    }
    /** The pane beside Tess's chat, `divide` wide. */
    const Pane = (props: { children: React.ReactNode }): React.ReactElement => {
      const [width, setWidth] = React.useState(1200)
      divide = setWidth
      return (
        <PaneFrameProvider frame={{ x: 0, y: 0, width, height: 900 }}>
          {props.children}
        </PaneFrameProvider>
      )
    }
    const size = { width: 1600, height: 900 }
    const restore = fakeWindowSize(size)
    try {
      for (const [inPane, first, drag] of [
        [
          true,
          240,
          () => {
            divide(1300)
          }
        ],
        [
          false,
          640,
          () => {
            size.width = 1700
            window.dispatchEvent(new window.Event('resize'))
          }
        ]
      ] as const) {
        await mountDraft(
          b,
          inPane ? screen => <Pane>{screen}</Pane> : undefined
        )
        expect(reach()).eq(first)
        const before = drawn()
        await act(async () => {
          drag()
        })
        expect(reach()).eq(first + 100)
        const page = getComputedStyle(at('draft-page'))
        expect(Number.parseFloat(page.marginRight)).lessThan(-first - 100)
        drawn().forEach((props, which) => {
          expect(props, `${inPane ? 'divider' : 'window'} ${which}`).eq(
            before[which]
          )
        })
        await close?.()
        close = undefined
      }
    } finally {
      await close?.()
      close = undefined
      restore()
    }
  })

  it('lists each team’s picks under its own pill, in draft order, with the same numbers and without its name', async () => {
    const b = three()
    b.picks = [
      pick(1, 'comets', 'ted'),
      pick(2, 'owls', 'Babe Ruth'),
      pick(3, 'comets', 'Hank Aaron')
    ]
    await mountDraft(b)
    expect(pills()).deep.eq(['All', 'Comets', 'Owls', 'Foxes'])
    expect(tab('All').closest('[aria-label="Picks shown"]')).not.eq(null)
    expect(chosen('All')).eq('true')
    expect(history()).match(
      /3\. Hank AaronComets.*2\. Babe RuthOwls.*1\. Ted WilliamsComets/
    )
    await choose('Comets')
    await faded()
    expect(history()).match(/3\. Hank Aaron.*1\. Ted Williams/)
    expect(history()).not.contains('Comets')
    expect(history()).not.contains('Babe Ruth')
    await choose('Foxes')
    await faded()
    expect(history()).eq('No picks yet.')
    await choose('All')
    await faded()
    expect(history()).contains('2. Babe RuthOwls')
  })

  it('keeps the chosen team through picks and undos, and goes back to All when it leaves the draft', async () => {
    const b = three()
    b.picks = [pick(1, 'comets', 'ted')]
    const poll = await mountDraft(b)
    await choose('Owls')
    await faded()
    // A pick or an undo moves blocks and rows of its own, a team's first in
    // place of the words too: the wrapper stays as it was.
    const owls = listKey()
    expect(history()).eq('No picks yet.')
    b.picks.push(pick(2, 'owls', 'Babe Ruth'))
    await poll()
    expect(chosen('Owls')).eq('true')
    expect(history()).contains('2. Babe Ruth')
    expect(listKey()).eq(owls)
    b.picks.push(pick(3, 'owls', 'Hank Aaron'))
    await poll()
    expect(history()).match(/3\. Hank Aaron.*2\. Babe Ruth/)
    expect(listKey()).eq(owls)
    b.picks[2].undoneAt = 'now'
    await poll()
    expect(history()).not.contains('Hank Aaron')
    expect(listKey()).eq(owls)
    b.picks[1].undoneAt = 'now'
    await poll()
    expect(history()).eq('No picks yet.')
    expect(listKey()).eq(owls)
    // The last pick of all is undone: the section goes, and comes back with
    // the same team chosen.
    b.picks[0].undoneAt = 'now'
    await poll()
    expect(at('draft-pick-history')).eq(null)
    b.picks.push(pick(4, 'owls', 'Willie Mays'))
    await poll()
    expect(chosen('Owls')).eq('true')
    expect(history()).contains('4. Willie Mays')
    b.teams = b.teams.filter(one => one.teamId !== 'owls')
    b.picks.push(pick(5, 'comets', 'Ty Cobb'))
    await poll()
    expect(pills()).deep.eq(['All', 'Comets', 'Foxes'])
    expect(chosen('All')).eq('true')
    expect(history()).contains('5. Ty CobbComets')
  })

  it('is itself a child of the page’s content, one gap apart, and leaves nothing there without a pick', async () => {
    const b = three()
    const poll = await mountDraft(b)
    const content = at('draft-page').firstElementChild!
    const table = [...content.children].findIndex(one =>
      one.contains(at('draft-pool-table'))
    )
    const next = (): Element => content.children[table + 1]
    expect(next().getAttribute('data-testid')).eq('draft-settings')
    b.picks = [pick(1, 'comets', 'ted')]
    await poll()
    expect(next().getAttribute('data-testid')).eq('draft-pick-history')
    expect(next().nextElementSibling?.getAttribute('data-testid')).eq(
      'draft-settings'
    )
    expect(expanding('draft-pick-history').props.gap).eq(getTheme().rem(0.7))
    expect(expanding('draft-pick-history').props.solid).eq(true)
    b.picks[0].undoneAt = 'now'
    await poll()
    expect(next().getAttribute('data-testid')).eq('draft-settings')
  })

  it('draws of 300 picks those near the screen, under every pill', async () => {
    const b = three()
    b.players = Array.from({ length: 300 }, (_, n) => ({
      ...b.players[1],
      name: 'Babe Ruth ' + n,
      userId: 'babe' + n
    }))
    b.picks = b.players.map((player, n) =>
      pick(n + 1, ['comets', 'owls', 'foxes'][n % 3], player.userId)
    )
    await mountDraft(b)
    const rows = (): number => history().match(/Babe Ruth/g)?.length ?? 0
    expect((historyRows().props.children as unknown[]).length).eq(300)
    expect(rows()).greaterThan(9).lessThan(80)
    await choose('Owls')
    await faded()
    expect((historyRows().props.children as unknown[]).length).eq(100)
    expect(rows()).greaterThan(9).lessThan(80)
    expect(history()).contains('299. Babe Ruth 298')
  })
})

describe('a draft’s sources and a player’s details', () => {
  it('eases what a read changes in a player’s open details: a rating fades, a note grows in with its heading', async () => {
    const b = board()
    const [ted] = b.players
    const before: DraftBoard = { ...b, players: [{ ...ted, notes: [] }] }
    let show: (next: DraftBoard) => void = () => {}
    function Page(): React.ReactElement {
      const [held, setHeld] = React.useState(before)
      show = setHeld
      return (
        <DraftPool
          place={topOfPool}
          board={held}
          query="Ted"
          onSelect={() => {}}
        />
      )
    }
    const readings = (): HTMLElement =>
      document.querySelector('[data-testid="draft-player-readings"]')!
    const notes = (): Element[] => [
      ...readings().querySelectorAll('[data-testid="draft-player-note"]')
    ]
    const leaving = (): Array<string | null> =>
      [...readings().querySelectorAll('[aria-hidden="true"]')].map(
        node => node.textContent
      )
    const wait = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 1600))
      })
    }
    close = await mountAssessment(<Page />)
    await click('Player details for Ted Williams, League age unavailable')
    expect(readings().textContent).contains('Throwing · 2 · 1 contributor')
    expect(readings().textContent).not.contains('Shared notes')
    expect(leaving()).deep.eq([])
    // The first note, and a second assessor's rating.
    await act(async () => {
      show({
        ...b,
        players: [{ ...ted, combined: { arm: { value: 3, contributors: 2 } } }]
      })
    })
    expect(leaving()).deep.eq(['Throwing · 2 · 1 contributor'])
    expect(notes()).has.length(1)
    expect(expanding('draft-player-note').props.appear).eq(true)
    await wait()
    expect(leaving()).deep.eq([])
    expect(readings().textContent).contains('Throwing · 3 · 2 contributors')
    expect(readings().textContent).contains('Shared notes')
    expect(readings().textContent).contains('Quick throw')
    // Taken back: it collapses, still drawn, and then is gone.
    await act(async () => {
      show(before)
    })
    expect(notes()).has.length(1)
    await wait()
    expect(notes()).has.length(0)
    expect(readings().textContent).not.contains('Shared notes')
    await click('Done')
  })
  it('offers the season’s players first in the sources card, above the assessments’', async () => {
    const b = { ...board(), state: 'setup' as const }
    close = await mountAssessment(
      <LeagueDraftScreen
        client={
          { drafts: { board: async () => b } } as unknown as TeamStationClient
        }
        leagueId="league"
        recordId="draft"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    const at = [
      'Add players from the season',
      'Add players from assessments',
      'Add player manually'
    ].map(words => text().indexOf(words))
    expect(at[0]).gte(0)
    expect(at).deep.eq([...at].sort((x, y) => x - y))
  })
  it('fades the list’s loading words out when it cannot be read', async () => {
    let fail = (): void => {}
    const client = {
      drafts: {
        list: async () => {
          await new Promise((_resolve, reject) => {
            fail = () => {
              reject(new Error('socket hang up'))
            }
          })
        }
      }
    } as unknown as TeamStationClient
    close = await mountAssessment(
      <LeagueDraftScreen
        client={client}
        leagueId="league"
        userId="admin"
        onOpen={() => {}}
        onAssessment={() => {}}
        onBack={() => {}}
      />
    )
    const leaving = (): string[] =>
      [...document.querySelectorAll('[aria-hidden="true"]')].map(
        node => node.textContent ?? ''
      )
    expect(text()).contains('Loading drafts')
    expect(leaving()).not.include('Loading drafts…')
    await act(async () => {
      fail()
    })
    expect(text()).contains('socket hang up')
    expect(leaving()).include('Loading drafts…')
    await wait(EXIT_MS + 200)
    expect(text()).not.contains('Loading drafts')
  })
})
