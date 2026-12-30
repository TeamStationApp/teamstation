import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { Platform, Pressable, Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type {
  CrossGroup,
  CrossSchedule,
  ScheduleSettings
} from '../../common/divisionScheduling'
import { TEAM_TINTS } from '../../common/teamTints'
import { firstStanding } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { installFrameClock, runFrames } from '../../test/frameClock'
import {
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { layOutEach } from '../../test/revealDom'
import { changeTextSize, rowHeights } from '../../test/textSize'
import { tapLabel } from '../../test/venueDom'
import { fakeWindowSize } from '../../test/windowSize'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SpreadsheetCell } from '../components/SpreadsheetTable'
import { WideTable } from '../components/WideTable'
import { changeRunSetup, schedulerRun } from '../scheduling/schedulerRun'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  columnCells,
  gridRows,
  GroupDivisionsScreen,
  groupSpans,
  toggled
} from './GroupDivisionsScreen'

const WEST = 'lea_west'
const EAST = 'lea_east'
const NAMES: Record<string, string> = { [WEST]: 'Westside', [EAST]: 'Eastside' }
/** Each league's divisions in the run's season. */
const DIVISIONS: Record<string, string[]> = {
  [WEST]: ['W1', 'W2', 'W3'],
  [EAST]: ['E1', 'E2', 'E3']
}
const SETTINGS = {
  fieldSize: '50/70',
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 8,
  fieldRanks: { fld_one: 5 }
} as unknown as ScheduleSettings

const group = (
  id: string,
  divisionIds: string[],
  changes: Partial<CrossGroup> = {}
): CrossGroup => ({
  id,
  name: id,
  tint: TEAM_TINTS[0],
  divisionIds,
  interleagueGames: Object.fromEntries(divisionIds.map(id => [id, 2])),
  exhibition: false,
  ...changes
})

function server(groups: CrossGroup[] = []): {
  client: TeamStationClient
  /** Each division's settings as they were saved. */
  saves: Array<[string, ScheduleSettings]>
  control: { failSave: boolean; failSetup: boolean; failEast: boolean }
} {
  const saves: Array<[string, ScheduleSettings]> = []
  const control = { failSave: false, failSetup: false, failEast: false }
  const stored = new Map<string, ScheduleSettings>()
  const client = {
    scheduleSetup: async (leagueId: string) => {
      if (control.failSetup) throw new Error('down')
      if (control.failEast && leagueId === EAST) throw new Error('down')
      return {
        leagueId,
        divisionIds: [],
        divisions: DIVISIONS[leagueId].map(id => ({ id, name: id })),
        fields: [],
        ...(leagueId === WEST && {
          crossSchedule: {
            leagues: [{ leagueId: EAST, seasonId: 'szn_e' }],
            groups,
            countInBoth: true
          }
        })
      }
    },
    seasons: async () => ({
      seasons: [
        {
          id: 'szn_e',
          name: 'Spring',
          startsOn: '2027-01-01',
          endsOn: '2027-12-31',
          divisions: []
        }
      ],
      more: false
    }),
    leagueBrief: async (id: string) => ({
      group: { name: NAMES[id], imageUrl: null, locality: null }
    }),
    saveCrossSchedule: async (_id: string, value: CrossSchedule) => value,
    scheduleSettings: async (divisionId: string) => ({
      divisionId,
      saved: true,
      settings: stored.get(divisionId) ?? SETTINGS
    }),
    saveScheduleSettings: async (
      divisionId: string,
      settings: ScheduleSettings
    ) => {
      if (control.failSave) throw new Error('down')
      saves.push([divisionId, settings])
      stored.set(divisionId, settings)
      return { divisionId, saved: true, settings }
    }
  } as unknown as TeamStationClient
  return { client, saves, control }
}

let notices: unknown[][] = []
/** `committed` is told of each commit, before its passive effects run. */
async function show(
  client: TeamStationClient,
  committed: () => void = () => {}
): Promise<void> {
  await mount(
    <Profiler id="screen" onRender={committed}>
      <GroupDivisionsScreen
        client={client}
        leagueId={WEST}
        runSeasonId="szn_w"
        onNotice={(...said) => {
          notices.push(said)
        }}
      />
    </Profiler>
  )
  await settle(40)
}
const groupsNow = (client: TeamStationClient): readonly CrossGroup[] =>
  schedulerRun(client, WEST).groups
const cell = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="group-division-${id}"]`)!
async function tap(...ids: string[]): Promise<void> {
  for (const id of ids)
    await act(async () => {
      cell(id).click()
    })
}
const isSelected = (id: string): boolean =>
  cell(id).getAttribute('aria-selected') === 'true'
/** The words in a league's column, top to bottom, its name first. */
const column = (league: string): string =>
  document.querySelector(`[data-testid="group-column-${league}"]`)!.textContent!
/** The keys of a league's rows, as they are drawn. */
const has = (label: string): boolean =>
  [...document.querySelectorAll('[role="button"]')].some(
    node =>
      node.textContent === label &&
      node.closest('[aria-hidden="true"]') === null
  )
/** The `Reveal` of a division's row, and of a group's name. */
const rowOf = (id: string): RevealProps =>
  propsAbove<RevealProps>(cell(id), Reveal)[0]
const nameOf = (id: string): RevealProps | undefined =>
  propsOf<RevealProps>(Reveal).find(
    ({ testID }) => testID === `group-name-${id}`
  )

describe('the grid of a run’s divisions', () => {
  const west = { divisions: ['W1', 'W2', 'W3'].map(id => ({ id, name: id })) }
  const east = { divisions: ['E1', 'E2', 'E3'].map(id => ({ id, name: id })) }
  const keys = ({ divisions }: typeof west, groups: CrossGroup[]): string[] => {
    const spans = groupSpans([west, east], groups)
    return columnCells(
      divisions,
      groups,
      spans,
      gridRows([west, east], groups, spans)
    ).map(({ key }) => key)
  }

  it('keeps every column as long as the grid, a group’s empty places held by spacers', () => {
    const one = [group('G', ['W1', 'E1'])]
    expect(keys(west, one)).deep.equals(['W1', 'W2', 'W3'])
    // A second of Westside's takes a row of Eastside's column too.
    const two = [group('G', ['W1', 'E1', 'W2'])]
    expect(keys(west, two)).deep.equals(['W1', 'W2', 'W3', 'empty-0'])
    expect(keys(east, two)).deep.equals(['E1', 'spacer-G-1', 'E2', 'E3'])
    // A group with none of Eastside's, over one with one.
    const alone = [group('G', ['W3', 'W1']), group('H', ['W2', 'E3'])]
    expect(keys(west, alone)).deep.equals([
      'W1',
      'W3',
      'W2',
      'empty-0',
      'empty-1'
    ])
    expect(keys(east, alone)).deep.equals([
      'spacer-G-0',
      'spacer-G-1',
      'E3',
      'E1',
      'E2'
    ])
  })

  it('selects within one group at a time', () => {
    const groups = [group('G', ['W1', 'E1']), group('H', ['W2', 'E2'])]
    expect(toggled(['W3'], 'E3', groups)).deep.equals(['W3', 'E3'])
    expect(toggled(['W3', 'E3'], 'W3', groups)).deep.equals(['E3'])
    expect(toggled(['W3', 'W1'], 'W2', groups)).deep.equals(['W3', 'W2'])
    expect(toggled(['W1'], 'E1', groups)).deep.equals(['W1', 'E1'])
  })
})

describe('grouping divisions for scheduling', () => {
  afterEach(async () => {
    await unmount()
    notices = []
  })

  it('lists each league’s divisions under its name, the run’s own league first', async () => {
    await show(server().client)
    expect(
      [...document.querySelectorAll('[data-testid^="group-column-"]')].map(
        node => node.getAttribute('data-testid')
      )
    ).deep.equals([`group-column-${WEST}`, `group-column-${EAST}`])
    expect(column(WEST)).matches(/Westside.*W1W2W3$/)
    expect(column(EAST)).matches(/Eastside.*E1E2E3$/)
    expect(text()).includes('Division Group Name')
    expect(text()).includes(
      'Tap one division of each league to group them for scheduling.'
    )
  })

  it('keeps its names level with the divisions at a larger text size, all of them taller', async () => {
    await show(server([group('G', ['W1', 'W2', 'E1'])]).client)
    const heights = (part: Element): string[] =>
      rowHeights(part, '*').filter(height =>
        /^(56|84|112|126|168)px$/.test(height)
      )
    const names = (): string[] =>
      heights(
        document.querySelector('[data-testid="group-grid"]')!.firstElementChild!
          .firstElementChild!
      )
    const leagues = (): string[][] =>
      [WEST, EAST].map(id =>
        heights(document.querySelector(`[data-testid="group-column-${id}"]`)!)
      )
    // The group's two rows, then two of divisions in none.
    expect(names()).deep.equals(['84px', '112px', '56px', '56px'])
    const rows = ['84px', '56px', '56px', '56px', '56px']
    expect(leagues()).deep.equals([rows, rows])
    const back = await changeTextSize(1.5)
    await settle(300)
    expect(names()).deep.equals(['126px', '168px', '84px', '84px'])
    const taller = ['126px', '84px', '84px', '84px', '84px']
    expect(leagues()).deep.equals([taller, taller])
    await back()
  })

  it('runs a group’s colour to the table’s edge in its last league, and heads each with its whole name', async () => {
    await show(server([group('G', ['W1', 'E1'])]).client)
    const width = (id: string): string =>
      getComputedStyle(
        document.querySelector(`[data-testid="group-column-${id}"]`)!
      ).width
    expect([WEST, EAST].map(width)).deep.equals(['160px', '168px'])
    const back = await changeTextSize(1.5)
    expect([WEST, EAST].map(width)).deep.equals(['240px', '248px'])
    await back()
    // The words of both wrap at the same width.
    expect(
      ['W1', 'E1'].map(id => getComputedStyle(cell(id)).paddingRight)
    ).deep.equals(['12px', '20px'])
    expect(propsOf<{ flush?: boolean }>(WideTable)[0].flush).equals(true)
    const heads = propsOf<{ children?: unknown; numberOfLines?: number }>(Text)
    for (const name of Object.values(NAMES))
      expect(
        heads.find(({ children }) => children === name)?.numberOfLines,
        name
      ).equals(2)
  })

  it('widens its names with the text, up to part of the table, and a name’s field with them', async () => {
    const undo = fakeWindowSize({ width: 375 })
    const { client } = server([group('G', ['W1', 'E1'], { name: 'Group 1' })])
    await show(client)
    const names = document.querySelector<
      HTMLElement & { __reactLayoutHandler?: (event: unknown) => void }
    >('[data-testid="group-names"]')!
    const field = (): number =>
      propsOf<{ width: number }>(SpreadsheetCell)[0].width
    try {
      expect(getComputedStyle(names).width).equals('164px')
      const back = await changeTextSize(1.5)
      expect(getComputedStyle(names).width).equals('246px')
      expect(getComputedStyle(names).maxWidth).equals('60%')
      await tapLabel('Division group name: Group 1')
      expect(field()).equals(246 - 15)
      // It stops at 60% of the table.
      await act(async () => {
        names.__reactLayoutHandler?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 205, height: 400 } }
        })
      })
      expect(field()).equals(205 - 15)
      await back()
    } finally {
      undo()
    }
  })

  it('draws only the divisions that a tap, a group or a setting changes, of all the grid lists', async () => {
    const { client } = server()
    await show(client)
    // A drawing gives a division's button props of its own.
    const drawn = (): Map<string, unknown> =>
      new Map(
        propsOf<{ testID?: string }>(Pressable).flatMap(props =>
          props.testID?.startsWith('group-division-') === true
            ? [[props.testID.slice('group-division-'.length), props]]
            : []
        )
      )
    let before = drawn()
    expect([...before.keys()]).deep.equals(['W1', 'W2', 'W3', 'E1', 'E2', 'E3'])
    for (const id of ['W2', 'E1', 'W2']) {
      await tap(id)
      const after = drawn()
      expect(
        [...after.keys()].filter(key => after.get(key) !== before.get(key))
      ).deep.equals([id])
      before = after
    }
    // A setting that the grid does not show changes nothing in it.
    await act(async () => {
      changeRunSetup(client, WEST, EAST, setup => ({
        ...setup,
        divisions: setup.divisions.map(division => ({
          ...division,
          participants: 9
        }))
      }))
    })
    expect([...drawn()]).deep.equals([...before])
    // Selected already, E1 is grouped with W1; the others stand.
    await tap('W1')
    before = drawn()
    await press('Group Divisions')
    await settle(300)
    const after = drawn()
    expect(cell('E1').getAttribute('aria-label')).equals('E1, in Group 1')
    expect(
      [...after.keys()].filter(key => after.get(key) !== before.get(key))
    ).deep.equals(['W1', 'E1'])
  })

  it('groups the selected divisions in a colour of their own, at what a new group plays', async () => {
    const taken = group('G', ['W3', 'E3'])
    const { client, saves } = server([taken])
    await show(client)
    await tap('W1')
    expect(isSelected('W1')).equals(true)
    expect(has('Group Divisions')).equals(false)
    await tap('W1')
    expect(isSelected('W1')).equals(false)
    await tap('W1', 'E1')
    expect(has('Group Divisions')).equals(true)
    await press('Group Divisions')
    // With Reduce Motion on, the grid fades out before it takes the group in.
    await settle(300)
    const [, made] = groupsNow(client)
    expect(made).deep.include({
      name: 'Group 2',
      divisionIds: ['W1', 'E1'],
      interleagueGames: { W1: 0, E1: 0 },
      exhibition: false
    })
    expect(TEAM_TINTS).includes(made.tint)
    expect(made.tint).not.equals(taken.tint)
    expect(isSelected('W1')).equals(false)
    // Each one's own settings otherwise, its field priorities left alone.
    const { fieldRanks: _kept, ...own } = SETTINGS
    const played = {
      ...own,
      fieldSize: '46/60',
      gameMinutes: 120,
      bufferMinutes: 15
    }
    expect(saves).deep.equals([
      ['W1', played],
      ['E1', played]
    ])
    expect(cell('W1').getAttribute('aria-label')).equals('W1, in Group 2')
    // Eastside, whose settings it wrote, is read again; the run's own league
    // is on every return.
    expect(schedulerRun(client, WEST).marks).equals(1)
  })

  it('adds a division to the group of the cell selected with it, at what that group plays', async () => {
    const { client, saves } = server([group('G', ['W1', 'E1'])])
    await show(client)
    // Two of one group have nothing to add.
    await tap('W1', 'E1')
    expect(has('Group Divisions')).equals(false)
    expect(has('Ungroup')).equals(false)
    await tap('E1', 'W2')
    await press('Group Divisions')
    await settle(40)
    expect(groupsNow(client)).deep.equals([group('G', ['W1', 'E1', 'W2'])])
    expect(saves).length(1)
    expect(saves[0][0]).equals('W2')
    expect(saves[0][1]).deep.include({ fieldSize: '50/70', gameMinutes: 90 })
  })

  it('takes a division out of its group, and dissolves a group of two', async () => {
    const { client } = server([group('G', ['W1', 'E1', 'W2'])])
    await show(client)
    await tap('W2')
    await press('Ungroup')
    expect(groupsNow(client)).deep.equals([group('G', ['W1', 'E1'])])
    await tap('E1')
    await press('Ungroup')
    expect(groupsNow(client)).deep.equals([])
    await settle(300)
    expect(cell('W1').getAttribute('aria-label')).equals('W1')
  })

  it('puts the divisions back, and says so, when their settings cannot be saved', async () => {
    const { client, control } = server([group('G', ['W1', 'E1'])])
    control.failSave = true
    await show(client)
    await tap('W2', 'E2')
    await press('Group Divisions')
    await settle(40)
    expect(groupsNow(client)).deep.equals([group('G', ['W1', 'E1'])])
    expect(notices).deep.equals([
      ['The divisions could not be grouped. Try again.', 'error']
    ])
  })

  it('slides a division to its group’s row, and grows a name as its group takes a second row', async () => {
    const back = preferMotion(false)
    const undo = layOutEach(() => 56)
    try {
      const { client } = server([group('G', ['W1', 'E1'])])
      await show(client)
      const kept = cell('W3')
      const box = (): number =>
        parseFloat(
          document.querySelector<HTMLElement>(
            '[data-testid="group-name-cell-G"]'
          )!.parentElement!.style.height
        )
      expect(box()).equals(56)
      // Westside's second: its key order is as it was, and the name's too.
      await tap('W1', 'W2')
      await press('Group Divisions')
      expect(nameOf('G')?.layout).equals(undefined)
      await settle(300)
      expect(box()).equals(112)
      // One from under others goes over them: the same view, sliding.
      await tap('W1', 'W3')
      let slid = false
      await act(async () => {
        ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
          .find(node => node.textContent === 'Group Divisions')!
          .click()
      })
      slid = rowOf('W3').shown === true
      expect(slid).equals(true)
      expect(cell('W3')).equals(kept)
      expect(cell('W3').getAttribute('aria-label')).equals('W3, in G')
      // Dissolved, the name goes in its `Reveal`.
      for (const id of ['W3', 'W2', 'E1']) {
        await tap(id)
        await press('Ungroup')
      }
      expect(groupsNow(client)).deep.equals([])
      expect(nameOf('G')?.shown ?? false).equals(false)
    } finally {
      undo()
      back()
    }
  })

  it('gives a name its new height in the render that moves what is under the grid, with Reduce Motion on', async () => {
    const { client } = server([group('G', ['W1', 'W2', 'E1'])])
    await show(client)
    const box = (): string =>
      document.querySelector<HTMLElement>('[data-testid="group-name-cell-G"]')!
        .parentElement!.style.height
    expect(box()).equals('112px')
    // The words under the grid are measured as each commit that may move them
    // starts and ends: a name still tall by then would hold them there.
    const seen: string[] = []
    const undo = layOutEach(node => {
      if (node.firstElementChild?.textContent === 'How it works')
        seen.push(box())
      return 56
    })
    try {
      await tap('W2')
      await press('Ungroup')
      await settle(300)
    } finally {
      undo()
    }
    expect(seen).deep.equals(['112px', '56px'])
    expect(box()).equals('56px')
  })

  it('edits a group’s name where it stands: Enter saves, Esc leaves it, and an empty one is refused', async () => {
    const { client } = server([group('G', ['W1', 'E1'], { name: 'Group 1' })])
    await show(client)
    const field = (): HTMLInputElement | null =>
      firstStanding<HTMLInputElement>('[data-testid="group-name-cell-G-input"]')
    const type = async (words: string, key: string): Promise<void> => {
      await tapLabel('Division group name: Group 1').catch(() => undefined)
      await settle(20)
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(field(), words)
        field()!.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      await act(async () => {
        field()!.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true
          })
        )
      })
      await settle(20)
    }
    await type('Majors', 'Escape')
    expect(groupsNow(client)[0].name).equals('Group 1')
    await type(' ', 'Enter')
    expect(field()).not.equals(null)
    expect(text()).includes('Name each division group in 1 to 60 characters.')
    await type(' Majors ', 'Enter')
    expect(field()).equals(null)
    expect(groupsNow(client)[0].name).equals('Majors')
  })

  it('gives the spinner’s room up as the grid grows, never at once', async () => {
    const back = preferMotion(false)
    const undo = layOutEach(() => 56)
    // Frames come only as asked, so a busy machine reads the same heights.
    const clock = installFrameClock()
    try {
      const { client } = server()
      const read = client.scheduleSetup.bind(client)
      let give: () => void = () => undefined
      client.scheduleSetup = async (...asked) => {
        await new Promise<void>(resolve => {
          give = resolve
        })
        return await read(...asked)
      }
      await show(client)
      const spinner = document.querySelector<HTMLElement>(
        '[aria-label="Loading the divisions"]'
      )!
      // The view that clips it: the one whose height eases.
      const room = (): HTMLElement => {
        let at = spinner.parentElement!
        while (at.style.height === '') at = at.parentElement!
        return at
      }
      expect(room().style.height).equals('auto')
      give()
      await settle(40)
      await runFrames(clock, 64)
      expect(spinner.isConnected).equals(true)
      expect(getComputedStyle(room()).position).not.equals('absolute')
      expect(parseFloat(room().style.height)).greaterThan(0)
      expect(parseFloat(room().style.height)).lessThan(56)
      await runFrames(clock, 400)
      await settle(40)
      expect(spinner.isConnected).equals(false)
    } finally {
      clock.restore()
      undo()
      back()
    }
  })

  it('says when the divisions cannot be read, and reads them on Retry', async () => {
    const { client, control } = server()
    control.failSetup = true
    await show(client)
    expect(text()).includes('The divisions could not load. Try again.')
    control.failSetup = false
    control.failEast = true
    await press('Retry')
    await settle(300)
    expect(column(WEST)).includes('W1')
    expect(text()).includes('A league’s divisions could not load.')
    control.failEast = false
    await press('Retry')
    await settle(300)
    expect(column(EAST)).includes('E1')
  })

  it('draws on a dark card in its own colours', async () => {
    await mount(
      <ThemeProvider>
        <GroupDivisionsScreen
          client={server([group('G', ['W1', 'E1'])]).client}
          leagueId={WEST}
          onNotice={() => undefined}
        />
      </ThemeProvider>
    )
    await settle(40)
    const outline = cell('W1').querySelector<HTMLElement>(
      '[data-testid="group-outline"]'
    )!
    for (const side of ['Top', 'Right', 'Bottom', 'Left'])
      expect(
        getComputedStyle(outline).getPropertyValue(
          `border-${side.toLowerCase()}-width`
        ),
        side
      ).equals('2px')
  })
})

describe('the rows of the grid of a run’s divisions', () => {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  afterEach(async () => {
    await unmount()
    Object.defineProperty(Platform, 'OS', os)
  })

  for (const platform of ['ios', 'android', 'web'] as const)
    it(`${platform === 'web' ? 'keep to the page’s own time' : 'keep time by the frames drawn, names and divisions alike,'} on ${platform}`, async () => {
      Object.defineProperty(Platform, 'OS', { ...os, value: platform })
      await show(server([group('G', ['W1', 'E1'])]).client)
      const paced = platform !== 'web'
      expect(nameOf('G')?.paced).equals(paced)
      for (const id of ['W1', 'W2', 'E1'])
        expect(rowOf(id).paced, id).equals(paced)
    })

  for (const platform of ['ios', 'android', 'web'] as const)
    it(`${platform === 'web' ? 'grow a name’s box by the clock' : 'grow a name’s box in step with them, however late the frames'} on ${platform}`, async () => {
      const back = preferMotion(false)
      const undo = layOutEach(() => 56)
      const clock = installFrameClock()
      try {
        Object.defineProperty(Platform, 'OS', { ...os, value: platform })
        await show(server([group('G', ['W1', 'E1'])]).client)
        await runFrames(clock, 400)
        const box = (): number =>
          parseFloat(
            document.querySelector<HTMLElement>(
              '[data-testid="group-name-cell-G"]'
            )!.parentElement!.style.height
          )
        // Eastside's own second row in the group, which it has none for.
        const names = (): Element[] => [
          ...document.querySelector(`[data-testid="group-column-${EAST}"]`)!
            .children
        ]
        const stood = names()
        expect(box()).equals(56)
        await tap('W1', 'W2')
        await press('Group Divisions')
        const late = async (ms: number): Promise<void> => {
          await act(async () => {
            clock.frame(ms)
            await Promise.resolve()
          })
        }
        const row = (): number =>
          parseFloat(
            (names().find(node => !stood.includes(node)) as HTMLElement).style
              .height
          )
        const steps: Array<[number, number]> = []
        for (const ms of [16, 16, 16, 90, 90, 16, 16]) {
          await late(ms)
          steps.push([box() - 56, row()])
        }
        if (platform === 'web') {
          // Over, in 220 ms of the clock's.
          expect(steps.at(-1)![0]).equals(56)
        } else {
          for (const [name, beside] of steps) expect(name).closeTo(beside, 2)
          const [name] = steps.at(-1)!
          expect(name).greaterThan(20)
          expect(name).lessThan(56)
        }
        await runFrames(clock, 400)
        expect(box()).equals(112)
      } finally {
        clock.restore()
        undo()
        back()
      }
    })

  for (const platform of ['ios', 'android'] as const)
    it(`start with a name’s box in the frame drawn right after the render on ${platform}`, async () => {
      const back = preferMotion(false)
      const undo = layOutEach(() => 56)
      const clock = installFrameClock()
      try {
        Object.defineProperty(Platform, 'OS', { ...os, value: platform })
        const names = (): HTMLElement[] => [
          ...document.querySelectorAll<HTMLElement>(
            `[data-testid="group-column-${EAST}"] > *`
          )
        ]
        const stood: HTMLElement[] = []
        let drawn = 0
        const came = (): HTMLElement | undefined =>
          stood.length === 0
            ? undefined
            : names().find(node => !stood.includes(node))
        await show(server([group('G', ['W1', 'E1'])]).client, () => {
          // A phone slow to run the render's other effects draws one first.
          if (drawn > 0 || came() == null) return
          drawn++
          clock.frame(16)
        })
        await runFrames(clock, 400)
        stood.push(...names())
        await tap('W1', 'W2')
        await press('Group Divisions')
        expect(drawn).equals(1)
        const box = document.querySelector<HTMLElement>(
          '[data-testid="group-name-cell-G"]'
        )!.parentElement!
        for (const ms of [16, 16, 16, 16]) {
          await act(async () => {
            clock.frame(ms)
            await Promise.resolve()
          })
          expect(parseFloat(box.style.height) - 56).closeTo(
            parseFloat(came()!.style.height),
            0.5
          )
        }
        expect(parseFloat(box.style.height)).greaterThan(76)
      } finally {
        clock.restore()
        undo()
        back()
      }
    })
})
