import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { RankKind } from '../../common/autoScheduler/fieldRanks'
import type {
  CrossSchedule,
  ScheduleSettings,
  ScheduleSetup,
  SetupDivision,
  SetupField
} from '../../common/divisionScheduling'
import {
  asPracticeSettings,
  type PracticeSettings
} from '../../common/practiceSettings'
import { firstStanding } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import {
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { NameLine } from '../components/NameLine'
import { Reveal, type RevealProps } from '../components/Reveal'
import { schedulerRun } from '../scheduling/schedulerRun'
import { FieldRanksScreen } from './FieldRanksScreen'
import { fieldRanksSettled } from './fieldRankWrites'
import { waitForPracticeSettings } from './practiceSettingsWrites'

const SETTINGS: ScheduleSettings = {
  fieldSize: '46/60',
  fieldIds: ['f1', 'f2'],
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 3,
  exhibitionGames: 0,
  doubleheaders: 'ifNecessary',
  startsOn: '2027-03-01',
  endsOn: '2027-07-31',
  blackouts: [],
  windows: []
}
const field = (
  id: string,
  sizes: SetupField['sizes'] = ['46/60']
): SetupField => ({
  id,
  name: id.toUpperCase(),
  venueId: 'oak',
  venueName: 'Oak Hill',
  byVenue: false,
  sizes,
  startsOn: null,
  endsOn: null,
  deleted: false,
  ours: true,
  ownerNames: []
})
const division = (id: string, name: string): SetupDivision => ({
  id,
  name,
  year: 2027,
  timezone: 'UTC',
  participants: 0,
  teams: [],
  saved: true,
  settings: SETTINGS,
  practices: { fieldIds: ['f2', 'p1'], fieldRanks: {} }
})
const setupOf = (divisions: SetupDivision[]): ScheduleSetup => ({
  leagueId: 'lea_a',
  divisionIds: [],
  fieldIds: [],
  addedFieldIds: [],
  divisions,
  fields: [field('f1'), field('f2'), field('p1', [])]
})
const DIVISIONS = [
  division('juniors', 'Juniors'),
  division('majors', 'Majors'),
  division('aa', 'AA')
]

/** Westside's saved run, which schedules last season of the league ranked. */
const RUN: CrossSchedule = {
  leagues: [{ leagueId: 'lea_a', seasonId: 'szn_last' }],
  groups: [],
  countInBoth: true
}

type Save = [string, Record<string, number> | undefined]

/** A server that keeps what it is sent, and refuses the saves `refuse` says. */
function fake(
  divisions = DIVISIONS,
  refuse: (save: Save, index: number) => boolean = () => false
): {
  client: TeamStationClient
  saves: Save[]
  practices: Array<[string, PracticeSettings, string[] | undefined]>
  reads: () => number
  hold: { until?: Promise<void> }
  /** Each setup read: its league and the season asked for. */
  asked: Array<[string, string | null | undefined]>
} {
  const asked: Array<[string, string | null | undefined]> = []
  let setup = setupOf(divisions)
  let reads = 0
  const saves: Save[] = []
  const practices: Array<[string, PracticeSettings, string[] | undefined]> = []
  const hold: { until?: Promise<void> } = {}
  const keep = async (
    id: string,
    fieldRanks: Record<string, number> | undefined,
    change: (division: SetupDivision) => SetupDivision
  ): Promise<void> => {
    const save: Save = [id, fieldRanks]
    const index = saves.push(save) - 1
    await hold.until
    if (refuse(save, index)) throw new Error('No')
    setup = {
      ...setup,
      divisions: setup.divisions.map(item =>
        item.id === id ? change(item) : item
      )
    }
  }
  const client = {
    scheduleSetup: async (
      leagueId: string,
      { seasonId }: { seasonId?: string | null } = {}
    ) => {
      reads++
      asked.push([leagueId, seasonId])
      return leagueId === 'lea_w' ? { ...setup, crossSchedule: RUN } : setup
    },
    leagueBrief: async () => ({ group: { name: 'Demo League A' } }),
    seasons: async () => ({
      seasons: ['szn_now', 'szn_last'].map(id => ({ id })),
      more: false
    }),
    scheduleSettings: async (id: string) => ({
      divisionId: id,
      saved: true,
      settings: setup.divisions.find(item => item.id === id)!.settings
    }),
    saveScheduleSettings: async (id: string, settings: ScheduleSettings) => {
      await keep(id, settings.fieldRanks, item => ({ ...item, settings }))
      return { divisionId: id, saved: true, settings }
    },
    practiceSettings: async (id: string) => ({
      ...asPracticeSettings({
        ...setup.divisions.find(item => item.id === id)!.practices,
        blackouts: ['2027-04-04']
      }),
      selectedFields: []
    }),
    savePracticeSettings: async (
      id: string,
      settings: PracticeSettings,
      added?: string[]
    ) => {
      practices.push([id, settings, added])
      const { fieldIds, fieldRanks = {} } = settings
      await keep(id, fieldRanks, item => ({
        ...item,
        practices: { fieldIds, fieldRanks }
      }))
      return settings
    }
  } as unknown as TeamStationClient
  return { client, saves, practices, reads: () => reads, hold, asked }
}

let notices: Array<[string, string | undefined]> = []
let backs = 0
async function show(
  client: TeamStationClient,
  kind: RankKind = 'games',
  run: { runLeagueId?: string; runSeasonId?: string } = {}
): Promise<void> {
  await mount(
    <FieldRanksScreen
      client={client}
      leagueId="lea_a"
      {...run}
      kind={kind}
      onBack={() => {
        backs++
      }}
      onNotice={(message, tone) => {
        notices.push([message, tone])
      }}
    />
  )
  await settle(50)
}
const cell = (id: string): HTMLElement =>
  firstStanding(`[data-testid="rank-${id}"]`)!
/** Types a number in a cell and leaves the cursor closed. */
async function rank(id: string, value: string): Promise<void> {
  await act(async () => {
    cell(id).click()
  })
  await settle(20)
  const input = firstStanding<HTMLInputElement>('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await act(async () => {
    input.blur()
  })
  await settle(20)
}
const numbers = (fieldId: string): string[] =>
  DIVISIONS.map(({ id }) => cell(`${id}-${fieldId}`).textContent!)
const FAILED = 'The priorities could not be saved. They are back as they were.'

describe('a league’s field priorities', () => {
  afterEach(async () => {
    await unmount()
    notices = []
    backs = 0
  })

  it('says what the numbers do, over the fields the divisions chose for games', async () => {
    await show(fake().client)
    expect(text()).includes('Rank fields for games')
    expect(text()).includes('Demo League A')
    expect(
      [...document.querySelectorAll('[dir="auto"]')].map(
        node => node.textContent
      )
    ).includes(
      'Tap on the cell for a division or field to edit its priority ranking. The higher the number, the higher priority a division has to get scheduled for a field. Tap on a field header or a division to see its fields or divisions in ranked order'
    )
    // In the quiet colour of the line under the title.
    const colour = (words: string): string =>
      getComputedStyle(
        [...document.querySelectorAll('[dir="auto"]')].find(
          node => node.textContent?.startsWith(words) === true
        )!
      ).color
    expect(colour('Tap on the cell')).equals(colour('Demo League A'))
    expect(numbers('f1')).deep.equals(['1', '1', '1'])
    expect(cell('juniors-f2')).not.equals(null)
    expect(cell('juniors-p1')).equals(null)
  })

  it('has the practice fields for practices, and saves the numbers over the settings as they are', async () => {
    const { client, practices } = fake()
    await show(client, 'practices')
    expect(text()).includes('Rank fields for practices')
    expect(cell('juniors-f1')).equals(null)
    await rank('juniors-p1', '4')
    expect(practices).length(1)
    const [[id, settings, added]] = practices
    expect(id).equals('juniors')
    expect(settings).not.have.property('selectedFields')
    expect(settings.fieldRanks).deep.equals({ p1: 4 })
    expect(settings.blackouts).deep.equals(['2027-04-04'])
    // It adds no field to the league's list.
    expect(added).deep.equals([])
    expect(cell('juniors-p1').textContent).equals('4')
  })

  it('saves each division a tie changed once, together, and says what moved', async () => {
    const { client, saves } = fake()
    await show(client)
    await rank('juniors-f1', '5')
    await rank('aa-f1', '5')
    expect(saves).deep.equals([
      ['juniors', { f1: 5 }],
      ['juniors', { f1: 4.9 }],
      ['aa', { f1: 5 }]
    ])
    expect(notices).deep.equals([['Juniors moved to 4.9 on F1', undefined]])
    expect(numbers('f1')).deep.equals(['4.9', '1', '5'])
  })

  it('puts every number back, on the page and on the server, when one of the saves fails', async () => {
    const { client, saves } = fake(DIVISIONS, ([id, ranks], index) =>
      index > 1 ? id === 'aa' && ranks?.f1 === 5 : false
    )
    await show(client)
    await rank('juniors-f1', '5')
    await rank('majors-f1', '4.9')
    await rank('aa-f1', '5')
    expect(saves.slice(2)).deep.equals([
      ['juniors', { f1: 4.9 }],
      ['majors', { f1: 4.8 }],
      ['aa', { f1: 5 }],
      ['juniors', { f1: 5 }],
      ['majors', { f1: 4.9 }]
    ])
    expect(notices.at(-1)).deep.equals([FAILED, 'error'])
    expect(numbers('f1')).deep.equals(['5', '4.9', '1'])
  })

  it('shows what the server has when a number can’t be put back either', async () => {
    const { client, reads } = fake(
      DIVISIONS,
      ([id], index) => index > 0 && (id === 'aa' || index > 2)
    )
    await show(client)
    await rank('juniors-f1', '5')
    await rank('aa-f1', '5')
    expect(reads()).equals(2)
    expect(numbers('f1')).deep.equals(['4.9', '1', '1'])
    expect(notices.at(-1)).deep.equals([FAILED, 'error'])
  })

  it('drops a change made over numbers that then went back, and saves the next', async () => {
    const { client, saves, hold } = fake(DIVISIONS, (_, index) => index === 0)
    await show(client)
    let release = (): void => undefined
    hold.until = new Promise(resolve => {
      release = resolve
    })
    await rank('juniors-f1', '5')
    await rank('aa-f1', '5')
    // The second waits for the first.
    expect(saves).length(1)
    await act(async () => {
      release()
    })
    await settle(20)
    expect(saves).length(1)
    expect(numbers('f1')).deep.equals(['1', '1', '1'])
    await rank('majors-f2', '3')
    expect(saves[1]).deep.equals(['majors', { f2: 3 }])
  })

  it('keeps, shown and saved, a number typed while the others go back', async () => {
    const { client, saves, hold } = fake(DIVISIONS, (_, index) => index === 2)
    await show(client)
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const save = client.saveScheduleSettings.bind(client)
    client.saveScheduleSettings = async (id, settings) => {
      // Juniors' number, going back once AA's is refused.
      if (saves.length === 3) hold.until = held
      return await save(id, settings)
    }
    await rank('juniors-f1', '5')
    await rank('aa-f1', '5')
    expect(saves.slice(3)).deep.equals([['juniors', { f1: 5 }]])
    await rank('majors-f1', '3')
    expect(numbers('f1')).deep.equals(['4.9', '3', '5'])
    await act(async () => {
      release()
    })
    await settle(20)
    expect(numbers('f1')).deep.equals(['5', '3', '1'])
    expect(notices.at(-1)).deep.equals([FAILED, 'error'])
    expect(saves.slice(4)).deep.equals([['majors', { f1: 3 }]])
    // What the table shows is what the server holds.
    const { divisions } = await client.scheduleSetup('lea_a')
    expect(
      divisions.map(({ settings }) => settings.fieldRanks?.f1 ?? 1)
    ).deep.equals([5, 3, 1])
  })

  it('leaves no failed practice save for the next practice build to stop at', async () => {
    const { client } = fake(DIVISIONS, () => true)
    await show(client, 'practices')
    await rank('juniors-p1', '4')
    expect(notices).deep.equals([[FAILED, 'error']])
    await waitForPracticeSettings(client, ['juniors'])
  })

  it('ranks an added league’s divisions in the season the run schedules, read with the run when opened by its address', async () => {
    const { client, asked } = fake()
    const run = { runLeagueId: 'lea_w', runSeasonId: 'szn_w' }
    await show(client, 'games', run)
    expect(asked).deep.equals([
      ['lea_w', 'szn_w'],
      ['lea_a', 'szn_last']
    ])
    expect(numbers('f1')).deep.equals(['1', '1', '1'])
    // A save has the run read the league's settings again.
    expect(schedulerRun(client, 'lea_w').marks).equals(0)
    await rank('juniors-f1', '5')
    expect(schedulerRun(client, 'lea_w').marks).equals(1)
  })

  it('ranks the run’s own league in the season of its address', async () => {
    const { client, asked } = fake()
    await show(client, 'games', {
      runLeagueId: 'lea_a',
      runSeasonId: 'szn_a'
    })
    expect(asked).deep.equals([['lea_a', 'szn_a']])
  })

  it('keeps what somebody else saved of a division since it opened, as a number is saved', async () => {
    const { client } = fake()
    await show(client)
    const now = {
      ...(await client.scheduleSettings('juniors')).settings,
      regularGames: 17,
      blackouts: ['2027-05-01']
    }
    client.scheduleSettings = async divisionId => ({
      divisionId,
      saved: true,
      settings: now
    })
    const sent: unknown[] = []
    client.saveScheduleSettings = async (divisionId, settings) => {
      sent.push([divisionId, settings])
      return { divisionId, saved: true, settings }
    }
    await rank('juniors-f1', '5')
    expect(sent).length(1)
    const [[id, settings]] = sent as Array<[string, ScheduleSettings]>
    expect(id).equals('juniors')
    expect(settings.fieldRanks?.f1).equals(5)
    expect(settings).deep.equals({ ...now, fieldRanks: settings.fieldRanks })
  })

  it('fades the league’s name in where its line stood empty', async () => {
    const { client } = fake()
    let answer: () => void = () => undefined
    client.leagueBrief = (async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return { group: { name: 'Demo League A' } }
    }) as unknown as TeamStationClient['leagueBrief']
    await show(client)
    const named = (): string[] =>
      propsOf<{ name: string }>(NameLine).map(({ name }) => name)
    expect(named()).deep.equals([''])
    await act(async () => {
      answer()
    })
    await settle(50)
    expect(named()).deep.equals(['Demo League A'])
  })

  it('says when the league is no longer in the run, with Back, and no table', async () => {
    const { client, asked } = fake()
    client.scheduleSetup = async (leagueId, options) => {
      asked.push([leagueId, options?.seasonId])
      return {
        ...setupOf(DIVISIONS),
        crossSchedule: { ...RUN, leagues: [] }
      }
    }
    await show(client, 'games', { runLeagueId: 'lea_w', runSeasonId: 'szn_w' })
    expect(text()).includes('This league is no longer in the schedule.')
    expect(cell('juniors-f1')).equals(null)
    expect(asked).length(1)
    const spinner = propsOf<RevealProps>(Reveal).find(
      ({ still, shown }) => still === true && shown === false
    )
    expect(spinner).not.equals(undefined)
    await press('Back')
    expect(backs).equals(1)
  })

  it('has its saves waited for by what reads the league’s setup next, though it has gone', async () => {
    const { client, saves, hold } = fake()
    await show(client)
    let release = (): void => undefined
    hold.until = new Promise(resolve => {
      release = resolve
    })
    await rank('juniors-f1', '5')
    await unmount()
    let settled = false
    const waiting = fieldRanksSettled(client).then(() => {
      settled = true
    })
    await settle(20)
    expect([saves.length, settled]).deep.equals([1, false])
    release()
    await waiting
    expect(
      (await client.scheduleSetup('lea_a')).divisions[0].settings.fieldRanks
    ).deep.equals({ f1: 5 })
  })

  it('names the line in order above the table, and Done shows the whole table again', async () => {
    await show(fake().client)
    expect(text()).includes('Divisions and fields')
    expect(find('Show the whole table')).equals(undefined)
    await press('Oak Hill/F1')
    await settle(400)
    expect(text()).includes('F1: divisions, highest first')
    expect(cell('juniors-f2')).equals(null)
    await press('Show the whole table')
    await settle(400)
    expect(text()).includes('Divisions and fields')
    expect(cell('juniors-f2')).not.equals(null)
    await press('AA')
    await settle(400)
    expect(text()).includes('AA: fields, highest first')
    expect(cell('juniors-f1')).equals(null)
  })

  it('offers Back when the numbers could not load', async () => {
    const { client } = fake()
    client.scheduleSetup = async () => {
      throw new Error('Offline')
    }
    await show(client)
    expect(document.querySelector('[role="alert"]')!.textContent).includes(
      'could not load'
    )
    await press('Back')
    expect(backs).equals(1)
  })

  it('says what to choose first when there is nothing to rank', async () => {
    const none = {
      ...division('juniors', 'Juniors'),
      settings: { ...SETTINGS, fieldIds: [] },
      practices: { fieldIds: [], fieldRanks: {} }
    }
    for (const [divisions, kind, words] of [
      [[], 'games', 'This league has no divisions yet.'],
      [[none], 'games', 'No division has a field for its games yet.'],
      [[none], 'practices', 'No division has a practice field yet.']
    ] as Array<[SetupDivision[], RankKind, string]>) {
      await show(fake(divisions).client, kind)
      expect(text()).includes(words)
      await unmount()
    }
  })
})
