import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Platform, ScrollView } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import type { SetupDivision } from '../../common/divisionScheduling'
import { standingText } from '../../test/fadingCopy'
import { propsAbove } from '../../test/fiberProps'
import {
  fill,
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { gridDraws } from '../../test/gridDraws'
import { changeTextSize, rowHeights } from '../../test/textSize'
import { hasLabel, tapLabel } from '../../test/venueDom'
import { fakeWindowSize } from '../../test/windowSize'
import { InPlaceFade } from '../components/InPlaceFade'
import { ControlsBusy } from '../components/RemoveText'
import { Reveal, type RevealProps } from '../components/Reveal'
import {
  DivisionScheduleGrid,
  type DivisionScheduleGridHandle,
  type GridColumn
} from './DivisionScheduleGrid'

const DIVISION: SetupDivision = {
  id: 'sea_a',
  name: 'Demo Regular',
  year: 2027,
  timezone: 'UTC',
  participants: 6,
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

describe('the division schedule grid', () => {
  afterEach(unmount)

  it('fades the values set elsewhere on the page or in a list, and no others', async () => {
    await mount(
      <DivisionScheduleGrid
        divisions={[DIVISION]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
    const fades = (column: string): boolean => {
      const cell = document.querySelector(
        `[data-testid="grid-cell-${DIVISION.id}-${column}"]`
      )!
      return (
        propsAbove(cell.querySelector('[dir="auto"]')!, InPlaceFade).length > 0
      )
    }
    for (const column of ['gameMinutes', 'bufferMinutes', 'regularGames'])
      expect(fades(column), column).equals(true)
    for (const column of ['maxGamesOnWeekdays', 'maxGamesOnWeekend'])
      expect(fades(column), column).equals(false)
    const lists = [
      ...document.querySelectorAll('[aria-label*="oubleheaders:"]')
    ]
    expect(lists).length(1)
    expect(
      propsAbove(lists[0].querySelector('[dir="auto"]')!, InPlaceFade)
    ).length(1)
  })

  it('shows a row per division and sends each tap to its editor', async () => {
    const edits: Array<[string, GridColumn]> = []
    const opened: string[] = []
    const pages: string[] = []
    const saved: unknown[] = []
    await mount(
      <DivisionScheduleGrid
        divisions={[
          DIVISION,
          {
            ...DIVISION,
            id: 'sea_b',
            name: 'Demo Fall',
            // Two of its nine active teams are flagged exhibition teams:
            // every active team is counted.
            participants: 9,
            settings: {
              ...DIVISION.settings,
              fieldSize: '46/60',
              blackouts: ['2027-04-04'],
              windows: []
            }
          }
        ]}
        onEdit={(divisionId, column) => {
          edits.push([divisionId, column])
        }}
        onSaveNumber={async (...args) => {
          saved.push(args)
          return null
        }}
        onOpenDivision={divisionId => {
          opened.push(divisionId)
        }}
        onOpenDivisionPage={divisionId => {
          pages.push(divisionId)
        }}
        onChooseDays={() => undefined}
      />
    )
    const headers = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="division-schedule-grid"] div'
      )
    ]
      .map(node => node.textContent)
      .filter(text =>
        [
          'Constraints',
          'Game MINS',
          'Between MINS',
          '# Games',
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
      '# Games',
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
    expect(hasLabel('Demo Regular Games: 5')).equals(true)
    // Exhibition games are not scheduled: no column shows or edits them.
    expect(hasLabel('Demo Regular Exhibition games: 2')).equals(false)
    expect(
      document.querySelector('[data-testid="grid-cell-sea_a-exhibitionGames"]')
    ).equals(null)
    const shown = (divisionId: string, column: string): string =>
      document.querySelector(
        `[data-testid="grid-cell-${divisionId}-${column}"]`
      )!.textContent!
    expect(shown('sea_a', 'gameMinutes')).equals('120')
    expect(shown('sea_a', 'bufferMinutes')).equals('15')
    expect(hasLabel('Demo Regular Teams: 6 teams')).equals(true)
    expect(text()).not.includes('exh.')
    expect(text()).not.includes('+ 2')
    expect(hasLabel('Demo Fall Teams: 9 teams')).equals(true)
    // T-ball and 46/60 are two sizes.
    expect(hasLabel('Demo Regular Size: T-ball')).equals(true)
    expect(hasLabel('Demo Fall Size: 46/60')).equals(true)
    expect(hasLabel('Demo Regular Doubleheaders: Allowed')).equals(true)
    // A division saved before the weekly maxima has 1 of each.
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
    // The team count is plain text: the division's own page changes it.
    await tapLabel('Demo Fall Teams: 9 teams')
    expect(
      document.querySelector('[data-testid="grid-cell-sea_b-teams"]')
    ).equals(null)
    await press('Demo Fall: Set constraints')
    // The checkbox and name stay put beside the cells, which scroll.
    const names = document.querySelector(
      '[data-testid="division-schedule-names"]'
    )!
    for (const label of ['Open Demo Fall', 'Auto-schedule Demo Fall'])
      expect(names.querySelector(`[aria-label="${label}"]`)).not.equals(null)
    expect(names.textContent).not.includes('46/60')
    await tapLabel('Open Demo Fall')
    expect(hasLabel('Auto-schedule Demo Fall')).equals(true)
    // The number columns open in place, never through onEdit.
    for (const label of [
      'Demo Fall Time between games in minutes: 15',
      'Demo Regular Game length in minutes: 120',
      'Demo Regular Games: 5'
    ]) {
      await tapLabel(label)
      expect(hasLabel(`Edit ${label.replace(/: \d+$/, '')}`)).equals(true)
    }
    expect(edits).deep.equals([['sea_b', 'fieldSize']])
    expect(opened).deep.equals(['sea_b'])
    expect(pages).deep.equals(['sea_b'])
    expect(saved).deep.equals([])
  })

  it('opens each division’s constraints from a Set pill centred in the first column', async () => {
    const opened: string[] = []
    await mount(
      <DivisionScheduleGrid
        divisions={[DIVISION, { ...DIVISION, id: 'sea_b', name: 'Demo Fall' }]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenDivision={divisionId => {
          opened.push(divisionId)
        }}
        onOpenDivisionPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
    // First of the columns beside the checkbox and name, 5.75 rem wide.
    const head = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="division-schedule-grid"] [dir="auto"]'
      )
    ].find(node => node.textContent === 'Constraints')!
    expect(
      document
        .querySelector('[data-testid="division-schedule-names"]')!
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
      onOpenPractices: (divisionId: string) => {
        practices.push(divisionId)
      }
    }
    await mount(
      <DivisionScheduleGrid
        divisions={[DIVISION]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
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
      <DivisionScheduleGrid
        divisions={[DIVISION]}
        onEdit={() => undefined}
        onSaveNumber={async () => 'Choose a division of this league'}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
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
        '[data-testid="division-schedule-grid"] [role="alert"]'
      )?.textContent
    ).equals('Choose a division of this league')
  })

  it('draws none of its rows for a digit typed, and saves what is typed as the screen asks', async () => {
    const saved: unknown[] = []
    const grid = React.createRef<DivisionScheduleGridHandle>()
    await mount(
      <DivisionScheduleGrid
        ref={grid}
        divisions={[DIVISION, { ...DIVISION, id: 'sea_b', name: 'Demo Fall' }]}
        onEdit={() => undefined}
        onSaveNumber={async (...args) => {
          saved.push(args)
          return null
        }}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
    const label = 'Edit Demo Regular Game length in minutes'
    await tapLabel('Demo Regular Game length in minutes: 120')
    await settle(20)
    const { drawn, stop } = gridDraws()
    try {
      for (const typed of ['1', '13', '135']) await fill(label, typed)
      expect(document.querySelector('input')!.value).equals('135')
      expect(drawn).deep.equals([])
    } finally {
      stop()
    }
    // A build or a move to another screen, with the cell still open.
    let done: boolean | undefined
    await act(async () => {
      done = await grid.current!.flush()
    })
    expect(done).equals(true)
    expect(saved).deep.equals([['sea_a', 'gameMinutes', 135]])
    expect(document.querySelector('input')).equals(null)
  })

  it('locks its boxes and its toggles while the screen saves, without a draw of its rows', async () => {
    let setBusy: (busy: boolean) => void = () => undefined
    const grid = (
      <DivisionScheduleGrid
        divisions={[DIVISION]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
    function Host(): React.ReactElement {
      const [busy, set] = React.useState(false)
      setBusy = set
      return <ControlsBusy.Provider value={busy}>{grid}</ControlsBusy.Provider>
    }
    await mount(<Host />)
    const locked = (): boolean[] =>
      [
        'Auto-schedule Demo Regular',
        'Demo Regular Preferred days: Weekend'
      ].map(
        label =>
          document
            .querySelector(`[aria-label="${label}"]`)!
            .getAttribute('aria-disabled') === 'true'
      )
    expect(locked()).deep.equals([false, false])
    const { drawn, stop } = gridDraws()
    try {
      await act(async () => {
        setBusy(true)
      })
      expect(locked()).deep.equals([true, true])
      await act(async () => {
        setBusy(false)
      })
      expect(locked()).deep.equals([false, false])
      expect(drawn).deep.equals([])
    } finally {
      stop()
    }
  })

  for (const platform of ['ios', 'android', 'web'] as const)
    it(`${platform === 'web' ? 'keeps its rows to the page’s own time' : 'has both halves of a row keep time by the frames drawn'} on ${platform}`, async () => {
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', { ...os, value: platform })
      try {
        await mount(
          <GestureHandlerRootView>
            <DivisionScheduleGrid
              divisions={[DIVISION]}
              onEdit={() => undefined}
              onSaveNumber={async () => null}
              onOpenDivision={() => undefined}
              onOpenDivisionPage={() => undefined}
              onChooseDays={() => undefined}
            />
          </GestureHandlerRootView>
        )
        for (const half of [
          '[aria-label="Open Demo Regular"]',
          '[data-testid="grid-constraints-sea_a"]'
        ]) {
          const [row] = propsAbove<RevealProps>(
            document.querySelector(half)!,
            Reveal
          )
          expect(row.paced, half).equals(platform !== 'web')
        }
      } finally {
        await unmount()
        Object.defineProperty(Platform, 'OS', os)
      }
    })

  it('lets a tap on another cell through while one has the keyboard', async () => {
    await mount(
      <DivisionScheduleGrid
        divisions={[DIVISION]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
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

describe('the division schedule grid’s preferred days', () => {
  afterEach(unmount)

  const grid = async (
    settings: Partial<SetupDivision['settings']>,
    chosen: unknown[]
  ): Promise<void> => {
    await mount(
      <DivisionScheduleGrid
        divisions={[
          { ...DIVISION, settings: { ...DIVISION.settings, ...settings } }
        ]}
        onEdit={() => undefined}
        onSaveNumber={async () => null}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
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

describe('one league’s division schedule grid in a run', () => {
  afterEach(unmount)

  const edits: unknown[][] = []
  const mountGrid = async (
    grouped: Record<string, number>,
    ids = ['sea_a', 'sea_b']
  ): Promise<void> => {
    edits.length = 0
    await mount(
      <DivisionScheduleGrid
        leagueEmblem={{
          kind: 'league',
          id: 'lea_east',
          name: 'Eastside',
          uri: null
        }}
        groupOf={id =>
          grouped[id] == null ? undefined : { interleague: grouped[id] }
        }
        divisions={ids.map(id => ({ ...DIVISION, id, name: id }))}
        selectedIds={[]}
        onToggle={id => {
          edits.push(['toggle', id])
        }}
        onEdit={(...args) => {
          edits.push(args)
        }}
        onSaveNumber={async () => null}
        onOpenDivision={() => undefined}
        onOpenDivisionPage={() => undefined}
        onChooseDays={() => undefined}
      />
    )
  }
  const labelled = (label: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!

  it('keeps its names level with their cells at a larger text size, its columns as wide as their words', async () => {
    await mountGrid({}, ['sea_a'])
    const grid = document.querySelector(
      '[data-testid="division-schedule-grid"]'
    )!
    const [names, cells] = grid.firstElementChild!.children
    const heights = (): string[][] =>
      [names, cells].map(part =>
        rowHeights(part, '*').filter(height => /^(52|64|70|86)px$/.test(height))
      )
    const constraints = (): string =>
      getComputedStyle(
        document.querySelector('[data-testid^="grid-constraints-"]')!
      ).width
    expect(heights()).deep.equals([
      ['52px', '64px'],
      ['52px', '64px']
    ])
    expect(constraints()).equals('92px')
    const back = await changeTextSize(1.35)
    expect(heights()).deep.equals([
      ['70px', '86px'],
      ['70px', '86px']
    ])
    expect(constraints()).equals('124px')
    await back()
    expect(constraints()).equals('92px')
  })

  it('has room beside the check box for a long word of a name at each standard text size, and for the cells beside the names', async () => {
    const names = (): CSSStyleDeclaration =>
      getComputedStyle(
        document.querySelector('[data-testid="division-schedule-names"]')!
      )
    for (const [width, normal, larger] of [
      [375, '164px', '221px'],
      [1280, '192px', '259px']
    ] as const) {
      const undo = fakeWindowSize({ width })
      try {
        await mountGrid({}, ['sea_a'])
        expect(names().width).equals(normal)
        const back = await changeTextSize(1.35)
        expect(names().width).equals(larger)
        expect(names().maxWidth).equals('60%')
        await back()
      } finally {
        await unmount()
        undo()
      }
    }
  })

  it('names the league at the head of its names, beside its emblem', async () => {
    await mountGrid({})
    const head = labelled('Eastside divisions')
    expect(head.textContent).includes('Eastside')
    // Its tile's letters.
    expect(head.textContent).matches(/^E/)
    expect(text()).includes('# Interleague')
  })

  it('fades the numbers a group’s tables set over the old ones, in place', async () => {
    const back = preferMotion(false)
    let set: (changes: Partial<SetupDivision['settings']>) => void = () =>
      undefined
    function Host(): React.ReactElement {
      const [settings, setSettings] = useState(DIVISION.settings)
      set = changes => {
        setSettings(before => ({ ...before, ...changes }))
      }
      return (
        <DivisionScheduleGrid
          groupOf={() => ({ interleague: 3 })}
          divisions={[{ ...DIVISION, settings }]}
          onEdit={() => undefined}
          onSaveNumber={async () => null}
          onOpenDivision={() => undefined}
          onOpenDivisionPage={() => undefined}
          onChooseDays={() => undefined}
        />
      )
    }
    try {
      await mount(<Host />)
      const cells = [
        'Size: ',
        'Game length in minutes: ',
        'Time between games in minutes: ',
        'Games: '
      ].map(name =>
        document.querySelector(`[aria-label^="${DIVISION.name} ${name}"]`)!
      )
      expect(cells.map(cell => cell.textContent)).deep.equals([
        'T-ball',
        '120',
        '15',
        '5'
      ])
      await act(async () => {
        set({
          fieldSize: '46/60',
          gameMinutes: 90,
          bufferMinutes: 10,
          regularGames: 8
        })
      })
      expect(cells.map(cell => standingText(cell))).deep.equals([
        '46/60',
        '90',
        '10',
        '8'
      ])
      // Each old one is still on its way out, over the new.
      expect(cells.map(cell => cell.textContent)).deep.equals([
        '46/60T-ball',
        '90120',
        '1015',
        '85'
      ])
    } finally {
      back()
    }
  })

  it('checks and greys a division in a group, whose size, minutes and games are set with its group', async () => {
    await mountGrid({ sea_a: 3 })
    const own = [
      'Size: T-ball',
      'Game length in minutes: 120',
      'Time between games in minutes: 15',
      'Games: 5'
    ]
    for (const cell of own) {
      expect(
        labelled(`sea_a ${cell}`).getAttribute('aria-disabled'),
        cell
      ).equals('true')
      await tapLabel(`sea_a ${cell}`).catch(() => undefined)
    }
    expect(edits).deep.equals([])
    expect(document.querySelector('input')).equals(null)
    const box = labelled('Auto-schedule sea_a')
    expect(box.getAttribute('aria-disabled')).equals('true')
    expect(box.textContent).equals('✓')
    expect(labelled('sea_a # Interleague: 3')).not.equals(null)
    // The rest of its row is still its own.
    await tapLabel('sea_a Doubleheaders: Allowed')
    await tapLabel('sea_a Most games a team plays on weekdays in a week: 1')
    expect(document.querySelector('input')).not.equals(null)
    await act(async () => {
      document.querySelector('input')!.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      )
    })
    // Back past its games and minutes, there is no cell before it to open.
    expect(document.querySelector('input')).equals(null)
    // One in no group: its own box and cells, and no interleague game.
    await tapLabel('Auto-schedule sea_b')
    await tapLabel('sea_b Size: T-ball')
    expect(edits).deep.equals([
      ['sea_a', 'doubleheaders'],
      ['toggle', 'sea_b'],
      ['sea_b', 'fieldSize']
    ])
    expect(labelled('sea_b # Interleague: 0')).not.equals(null)
    expect(labelled('Auto-schedule sea_b').textContent).equals('')
  })
})

interface Fiber {
  type: unknown
  memoizedProps: Record<string, unknown> | null
  return: Fiber | null
}
