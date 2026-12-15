import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { ScrollView } from 'react-native'

import type { SetupSeason } from '../../common/seasonScheduling'
import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { hasLabel, tapLabel } from '../../test/venueDom'
import { type GridColumn, SeasonScheduleGrid } from './SeasonScheduleGrid'

const SEASON: SetupSeason = {
  id: 'sea_a',
  name: 'Demo Regular',
  year: 2027,
  timezone: 'UTC',
  participants: 6,
  exhibitionTeams: 0,
  teams: [],
  saved: false,
  settings: {
    fieldSize: 'T-ball',
    gameMinutes: 120,
    bufferMinutes: 15,
    regularGames: 5,
    exhibitionGames: 2,
    doubleheaders: 'allowed',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    blackouts: ['2027-04-04', '2027-04-11', '2027-05-30'],
    windows: [
      { from: '2027-03-01', hours: [] },
      { from: '2027-04-01', hours: [] }
    ]
  }
}

describe('the season schedule grid', () => {
  afterEach(unmount)

  it('shows a row per season and sends each tap to its editor', async () => {
    const edits: Array<[string, GridColumn]> = []
    const opened: string[] = []
    const pages: string[] = []
    const saved: unknown[] = []
    await mount(
      <SeasonScheduleGrid
        seasons={[
          SEASON,
          {
            ...SEASON,
            id: 'sea_b',
            name: 'Demo Fall',
            participants: 7,
            exhibitionTeams: 2,
            settings: {
              ...SEASON.settings,
              fieldSize: '46/60',
              blackouts: ['2027-04-04'],
              windows: []
            }
          }
        ]}
        onEdit={(seasonId, column) => {
          edits.push([seasonId, column])
        }}
        onSaveNumber={async (...args) => {
          saved.push(args)
          return null
        }}
        onOpenSeason={seasonId => {
          opened.push(seasonId)
        }}
        onOpenSeasonPage={seasonId => {
          pages.push(seasonId)
        }}
        onChooseDays={() => undefined}
      />
    )
    const headers = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="season-schedule-grid"] div'
      )
    ]
      .map(node => node.textContent)
      .filter(text =>
        [
          'Constraints',
          'Game MINS',
          'Between MINS',
          '# Regular',
          '# Exhibition',
          'Doubleheaders',
          'Max weekday games',
          'Max weekend games',
          'Preferred days'
        ].includes(text ?? '')
      )
    expect([...new Set(headers)]).deep.equals([
      'Constraints',
      'Game MINS',
      'Between MINS',
      '# Regular',
      '# Exhibition',
      'Doubleheaders',
      'Max weekday games',
      'Max weekend games',
      'Preferred days'
    ])
    // Bare numbers, with no unit.
    expect(hasLabel('Demo Regular Game length in minutes: 120')).equals(true)
    expect(hasLabel('Demo Regular Time between games in minutes: 15')).equals(
      true
    )
    expect(hasLabel('Demo Regular Regular-season games: 5')).equals(true)
    expect(hasLabel('Demo Regular Exhibition games: 2')).equals(true)
    const shown = (seasonId: string, column: string): string =>
      document.querySelector(`[data-testid="grid-cell-${seasonId}-${column}"]`)!
        .textContent!
    expect(shown('sea_a', 'gameMinutes')).equals('120')
    expect(shown('sea_a', 'bufferMinutes')).equals('15')
    expect(hasLabel('Demo Regular Teams: 6 teams')).equals(true)
    expect(text()).not.includes('exh.')
    expect(text()).includes('7 + 2')
    expect(hasLabel('Demo Fall Teams: 7 teams and 2 exhibition teams')).equals(
      true
    )
    // T-ball and 46/60 are two sizes.
    expect(hasLabel('Demo Regular Size: T-ball')).equals(true)
    expect(hasLabel('Demo Fall Size: 46/60')).equals(true)
    // No exhibition teams: the exhibition games aren't counted.
    expect(hasLabel('Demo Regular Total games: 15')).equals(false)
    expect(hasLabel('Demo Regular Doubleheaders: Allowed')).equals(true)
    // A season saved before the weekly maxima has 1 of each.
    expect(
      hasLabel('Demo Regular Most games a team plays on weekdays in a week: 1')
    ).equals(true)
    expect(
      hasLabel(
        'Demo Regular Most games a team plays on the weekend in a week: 1'
      )
    ).equals(true)
    expect(hasLabel('Demo Regular Preferred days: Weekend')).equals(true)
    await tapLabel('Demo Fall Size: 46/60')
    // The team count is plain text: the season's own page changes it.
    await tapLabel('Demo Fall Teams: 7 teams and 2 exhibition teams')
    expect(
      document.querySelector('[data-testid="grid-cell-sea_b-teams"]')
    ).equals(null)
    await press('Demo Fall: Set constraints')
    // The checkbox and name stay put beside the cells, which scroll.
    const names = document.querySelector(
      '[data-testid="season-schedule-names"]'
    )!
    for (const label of ['Open Demo Fall', 'Auto-schedule Demo Fall'])
      expect(names.querySelector(`[aria-label="${label}"]`)).not.equals(null)
    expect(names.textContent).not.includes('46/60')
    await tapLabel('Open Demo Fall')
    expect(hasLabel('Auto-schedule Demo Fall')).equals(true)
    // The number columns open in place, never through onEdit.
    for (const label of [
      'Demo Fall Time between games in minutes: 15',
      'Demo Regular Exhibition games: 2',
      'Demo Regular Game length in minutes: 120',
      'Demo Regular Regular-season games: 5'
    ]) {
      await tapLabel(label)
      expect(hasLabel(`Edit ${label.replace(/: \d+$/, '')}`)).equals(true)
    }
    expect(edits).deep.equals([['sea_b', 'fieldSize']])
    expect(opened).deep.equals(['sea_b'])
    expect(pages).deep.equals(['sea_b'])
    expect(saved).deep.equals([])
  })

  it('opens each season’s constraints from a Set pill centred in the first column', async () => {
    const opened: string[] = []
    await mount(
      <SeasonScheduleGrid
        seasons={[SEASON, { ...SEASON, id: 'sea_b', name: 'Demo Fall' }]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenSeason={seasonId => {
          opened.push(seasonId)
        }}
        onOpenSeasonPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
    // First of the columns beside the checkbox and name, 5.75 rem wide.
    const head = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="season-schedule-grid"] [dir="auto"]'
      )
    ].find(node => node.textContent === 'Constraints')!
    expect(
      document
        .querySelector('[data-testid="season-schedule-names"]')!
        .contains(head)
    ).equals(false)
    expect(head.parentElement!.firstElementChild).equals(head)
    expect(head.nextElementSibling!.textContent).equals('Teams')
    expect(getComputedStyle(head).width).equals('92px')
    const cell = document.querySelector<HTMLElement>(
      '[data-testid="grid-constraints-sea_b"]'
    )!
    expect(getComputedStyle(cell).width).equals('92px')
    expect(cell.parentElement!.firstElementChild).equals(cell)
    expect(cell.nextElementSibling!.getAttribute('aria-label')).equals(
      'Demo Fall Teams: 6 teams'
    )
    // A compact blue pill, centred across the cell and down it.
    const pill = find('Demo Fall: Set constraints')!
    expect(pill.parentElement).equals(cell)
    expect(pill.textContent).equals('Set')
    expect(getComputedStyle(pill).height).equals('36px')
    expect(getComputedStyle(pill).backgroundColor).equals('rgb(29, 78, 216)')
    expect(getComputedStyle(pill).alignSelf).equals('center')
    expect(getComputedStyle(cell).flexDirection).equals('column')
    expect(getComputedStyle(cell).justifyContent).equals('center')
    await press('Demo Fall: Set constraints')
    await press('Demo Regular: Set constraints')
    expect(opened).deep.equals(['sea_b', 'sea_a'])
  })

  it('has no Other Constraints or Practices column, whatever it is handed', async () => {
    const practices: string[] = []
    // A caller still handing it the practices' opener finds nothing to tap.
    const stale = {
      onOpenPractices: (seasonId: string) => {
        practices.push(seasonId)
      }
    }
    await mount(
      <SeasonScheduleGrid
        seasons={[SEASON]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenSeason={() => undefined}
        onOpenSeasonPage={() => undefined}
        onChooseDays={() => undefined}
        {...(stale as object)}
      />
    )
    expect(text()).not.includes('Other Constraints')
    expect(text()).not.includes('Practices')
    expect(hasLabel('Demo Regular: Change other constraints')).equals(false)
    expect(hasLabel('Demo Regular: Practices')).equals(false)
    expect(practices).deep.equals([])
  })

  it('shows a cell’s refusal under the grid', async () => {
    await mount(
      <SeasonScheduleGrid
        seasons={[SEASON]}
        onEdit={() => undefined}
        onSaveNumber={async () => 'Choose a season of this league'}
        onOpenSeason={() => undefined}
        onOpenSeasonPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
    await tapLabel('Demo Regular Game length in minutes: 120')
    await fill('Edit Demo Regular Game length in minutes', '125')
    await act(async () => {
      document.querySelector('input')!.blur()
    })
    await settle(20)
    expect(
      document.querySelector(
        '[data-testid="season-schedule-grid"] [role="alert"]'
      )?.textContent
    ).equals('Choose a season of this league')
  })

  it('lets a tap on another cell through while one has the keyboard', async () => {
    await mount(
      <SeasonScheduleGrid
        seasons={[SEASON]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenSeason={() => undefined}
        onOpenSeasonPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
    await tapLabel('Demo Regular Game length in minutes: 120')
    // The scroll views the open cell's input sits in, innermost first.
    const input = document.querySelector('input')!
    const key = Object.keys(input).find(one => one.startsWith('__reactFiber'))!
    const scrolls: Array<Record<string, unknown>> = []
    for (
      let fiber = (input as unknown as Record<string, Fiber | null>)[key];
      fiber != null;
      fiber = fiber.return
    )
      if (fiber.type === ScrollView) scrolls.push(fiber.memoizedProps ?? {})
    expect(scrolls.length).greaterThan(0)
    expect(scrolls[0].horizontal).equals(true)
    for (const props of scrolls)
      expect(props.keyboardShouldPersistTaps).equals('handled')
  })
})

describe('the season schedule grid’s preferred days', () => {
  afterEach(unmount)

  const grid = async (
    settings: Partial<SetupSeason['settings']>,
    chosen: unknown[]
  ): Promise<void> => {
    await mount(
      <SeasonScheduleGrid
        seasons={[{ ...SEASON, settings: { ...SEASON.settings, ...settings } }]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenSeason={() => undefined}
        onOpenSeasonPage={() => undefined}
        onChooseDays={(...args) => {
          chosen.push(args)
        }}
      />
    )
  }

  it('sends the other end when the toggle is tapped', async () => {
    const chosen: unknown[] = []
    await grid({ preferGameOn: 'weekend' }, chosen)
    await tapLabel('Demo Regular Preferred days: Weekend')
    expect(chosen).deep.equals([['sea_a', 'weekdays']])
  })

  it('holds the toggle on the only end with games', async () => {
    const chosen: unknown[] = []
    await grid(
      { preferGameOn: 'weekend', maxGamesOnWeekdays: 2, maxGamesOnWeekend: 0 },
      chosen
    )
    expect(hasLabel('Demo Regular Preferred days: Weekday')).equals(true)
    await tapLabel('Demo Regular Preferred days: Weekday')
    expect(chosen).deep.equals([])
  })

  it('greys the toggle out when neither end has games', async () => {
    const chosen: unknown[] = []
    await grid({ maxGamesOnWeekdays: 0, maxGamesOnWeekend: 0 }, chosen)
    const toggle = document.querySelector<HTMLElement>(
      '[aria-label="Demo Regular Preferred days: Weekend"]'
    )
    expect(toggle?.getAttribute('aria-disabled')).equals('true')
  })
})

interface Fiber {
  type: unknown
  memoizedProps: Record<string, unknown> | null
  return: Fiber | null
}
