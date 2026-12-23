import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Platform } from 'react-native'

import type { LeagueFieldHoursCopy, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { openAllDay } from '../../common/fieldAvailability'
import type { LeagueFieldWindows } from '../../common/leagueFieldWindows'
import type {
  LeagueTimes,
  LeagueTimesLeague
} from '../../common/leagueTimesSummary'
import { installFrameClock } from '../../test/frameClock'
import {
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  before,
  lineColor,
  lineOf,
  sectionHeaders,
  showsLine
} from '../../test/sectionHeadersDom'
import { chooseDateRange, hasLabel, tapText } from '../../test/venueDom'
import {
  dayHours,
  dayLocked,
  hasWeek,
  keyboardScrolls,
  leaveWeek,
  toggleDay,
  typeTime,
  weekField,
  weekProps
} from '../../test/weekDom'
import { HeaderSlotProvider } from '../components/headerSlot'
import { LeagueFieldTimesScreen } from './LeagueFieldTimesScreen'
import { handedLeagueTimes, handLeagueTimes } from './leagueTimesHandoff'

type Times = Omit<LeagueFieldWindows, 'fieldId'>
type Body = Partial<Times> & { usesFieldTimes?: boolean }

const SATURDAY = { weekday: 6, start: '08:00', end: '18:00' }
const TUESDAY = { weekday: 2, start: '17:00', end: '20:00' }
/** One window from March 1 on, with these hours. */
const fromMarch = (
  hours: Array<{ weekday: number; start: string; end: string }>
): LeagueFieldWindows['windows'] & object => [{ from: '2027-03-01', hours }]
/** The league's week, named by its window's start. */
const WEEK = 'League hours from Monday, March 1, 2027'
const FIELD_WINDOWS = fromMarch([SATURDAY])

const league = (
  overrides: Partial<LeagueTimesLeague> = {}
): LeagueTimesLeague => ({
  leagueId: 'lea_a',
  name: 'Demo League North',
  imageUrl: null,
  owner: false,
  canEdit: true,
  windows: fromMarch([TUESDAY]),
  blackouts: ['2027-04-17'],
  timedBlackouts: [],
  ...overrides
})

const times = (overrides: Partial<LeagueTimes> = {}): LeagueTimes => ({
  fieldName: 'Field 1',
  venueName: 'Example Park',
  byVenue: false,
  fieldWindows: FIELD_WINDOWS,
  leagues: [league()],
  viewerLeagues: [],
  ...overrides
})

const copied = (
  overrides: Partial<LeagueFieldHoursCopy> = {}
): LeagueFieldHoursCopy => ({
  fieldId: 'fld_1',
  windows: fromMarch([TUESDAY]),
  blackouts: ['2027-04-17'],
  timedBlackouts: [],
  stored: false,
  usesFieldTimes: false,
  ...overrides
})

/** One write the screen sent, answered or refused when the test says. */
interface Held {
  body: Body
  answer: (result: LeagueFieldWindows | Error) => Promise<void>
}

/**
 * A client answering the screen's reads in turn, the last again after, and
 * holding each save for the test to answer.
 */
function fakeClient(
  answers: Array<LeagueTimes | Error>,
  copies: Array<LeagueFieldHoursCopy | Error> = [copied()]
): {
  client: TeamStationClient
  reads: Array<[string, string, string | undefined]>
  copies: Array<[string, string]>
  held: Held[]
} {
  const reads: Array<[string, string, string | undefined]> = []
  const copyCalls: Array<[string, string]> = []
  const held: Held[] = []
  const next = <T,>(list: Array<T | Error>, count: number): T => {
    const answer = list[Math.min(count, list.length) - 1]
    if (answer instanceof Error) throw answer
    return answer
  }
  const client = {
    leagueTimes: async (
      venueId: string,
      fieldId: string,
      leagueId?: string
    ) => {
      reads.push([venueId, fieldId, leagueId])
      return next(answers, reads.length)
    },
    copyLeagueFieldHours: async (leagueId: string, fieldId: string) => {
      copyCalls.push([leagueId, fieldId])
      return next(copies, copyCalls.length)
    },
    saveLeagueFieldHours: async (
      _leagueId: string,
      _fieldId: string,
      body: Body
    ) =>
      await new Promise((resolve, reject) => {
        held.push({
          body,
          answer: async result => {
            await act(async () => {
              if (result instanceof Error) reject(result)
              else resolve(result)
            })
            await settle(0)
          }
        })
      })
  } as unknown as TeamStationClient
  return { client, reads, copies: copyCalls, held }
}

/** The screen under a header that draws what the screen hands up to it. */
function UnderHeader({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const [handoff, setHandoff] = useState<React.ReactNode>(null)
  return (
    <HeaderSlotProvider
      headerHeight={48}
      onHandoff={node => {
        setHandoff(node)
      }}
    >
      <div data-testid="header">{handoff}</div>
      {children}
    </HeaderSlotProvider>
  )
}

/** The notices the screen raised in the shell's toast, each with its tone. */
let notices: Array<[string, 'error' | undefined]> = []

async function show(
  client: TeamStationClient,
  leagueId = 'lea_a'
): Promise<void> {
  notices = []
  await mount(
    <UnderHeader>
      <LeagueFieldTimesScreen
        client={client}
        venueId="ven_1"
        fieldId="fld_1"
        leagueId={leagueId}
        onNotice={(message, tone) => {
          notices.push([message, tone])
        }}
      />
    </UnderHeader>
  )
}

const title = (): string =>
  document.querySelector('[role="heading"]')?.textContent ?? ''
const headerText = (): string =>
  document.querySelector('[data-testid="header"]')!.textContent ?? ''
/** The screen's own text, after the header drawn first above it. */
const pageText = (): string => text().slice(headerText().length)
/** The switch labelled so: a checkbox, checked when on. */
const switchOf = (label: string): HTMLInputElement | null =>
  document.querySelector(`input[role="switch"][aria-label="${label}"]`)
const switchOn = (label: string): boolean => switchOf(label)!.checked
/** Whether the control labelled or reading exactly so is drawn locked. */
function locked(label: string): boolean {
  const node =
    document.querySelector(`[aria-label="${label}"]`) ??
    [...document.querySelectorAll('[role="button"]')].find(
      button => button.textContent === label
    )
  expect(node, label).not.equals(undefined)
  return (
    node!.getAttribute('aria-disabled') === 'true' ||
    (node instanceof window.HTMLInputElement && node.disabled)
  )
}

const USE = 'Use league hours'
const USES_FIELD = 'Uses the field’s date windows.'
const NO_WINDOWS = 'No date windows. No games or practices can be scheduled.'
const NO_BLACKOUTS = 'No blackout days for this league.'

describe('a league’s times for a field', () => {
  afterEach(unmount)

  it('is titled with the league’s name, on the page and in the header, with the field it is for under it', async () => {
    const { client, reads } = fakeClient([times()])
    await show(client)
    expect(reads).deep.equals([['ven_1', 'fld_1', 'lea_a']])
    expect(title()).equals('Demo League North')
    expect(headerText()).equals('Demo League North')
    expect(showsLine('Times for Field 1 at Example Park')).equals(true)
    expect(
      before(
        lineOf('Demo League North'),
        lineOf('Times for Field 1 at Example Park')
      )
    ).equals(true)
    // The line under it is quieter than the title.
    expect(lineColor('Times for Field 1 at Example Park')).not.equals(
      lineColor('Demo League North')
    )
    await unmount()
    // A venue's only field, still Main field, is named by its venue.
    const only = fakeClient([times({ fieldName: 'Main field', byVenue: true })])
    await show(only.client)
    expect(showsLine('Times for Example Park')).equals(true)
    expect(text()).not.includes('Main field')
  })

  it('numbers its two steps for the league’s admin, who edits them, the week saving and scrolling the page to the keyboard', async () => {
    const record = fakeClient([times()])
    await show(record.client)
    // Opened by one of its admins, the league's times come from the copy.
    expect(record.copies).deep.equals([['lea_a', 'fld_1']])
    expect(sectionHeaders()).deep.equals([
      'Step 1: Date windows',
      'Step 2: Blackout dates'
    ])
    expect(text()).not.includes('admins can change')
    // A league that keeps no times of the field's has no switch.
    expect(switchOf(USE)).equals(null)
    expect(dayHours(WEEK, 'Tuesday')).equals('5:00 PM to 8:00 PM')
    expect(weekProps(WEEK).readOnly).equals(false)
    expect(weekProps(WEEK).saving).equals(false)
    expect(await keyboardScrolls(WEEK)).deep.equals([
      [weekField(WEEK, 'Monday', 'starts'), 16, true]
    ])
    expect(hasLabel('Remove blackout Saturday, April 17, 2027')).equals(true)
    await typeTime(WEEK, 'Tuesday', 'ends', '9pm')
    await leaveWeek()
    expect(weekProps(WEEK).saving).equals(true)
    // The whole record, with the role the copy answered.
    const typed = fromMarch([{ ...TUESDAY, end: '21:00' }])
    expect(record.held.map(save => save.body)).deep.equals([
      {
        windows: typed,
        blackouts: ['2027-04-17'],
        timedBlackouts: [],
        usesFieldTimes: false
      }
    ])
    await record.held[0].answer({
      fieldId: 'fld_1',
      windows: typed,
      blackouts: ['2027-04-17'],
      timedBlackouts: []
    })
    expect(weekProps(WEEK).saving).equals(false)
    // A blackout day sends the week as it stands.
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-10')
    expect(record.held[1].body).deep.equals({
      windows: typed,
      blackouts: ['2027-03-10', '2027-04-17'],
      timedBlackouts: [],
      usesFieldTimes: false
    })
    // The week did not change: it reads nothing in flight.
    expect(weekProps(WEEK).saving).equals(false)
    await record.held[1].answer(new Error('offline'))
    // Over the page, in the shell's toast: nothing on the page moves.
    expect(notices).deep.equals([
      ['The league’s changes could not be saved. Try again.', 'error']
    ])
    expect(text()).not.includes('could not be saved')
    expect(record.copies).length(1)
  })

  it('shows its blackouts’ empty line, and a league with no windows reads that none can be scheduled', async () => {
    const record = fakeClient(
      [times()],
      [copied({ windows: [], blackouts: [] })]
    )
    await show(record.client)
    expect(showsLine(NO_WINDOWS)).equals(true)
    expect(showsLine(NO_BLACKOUTS)).equals(true)
    expect(hasWeek(WEEK)).equals(false)
    expect(locked('Add date window')).equals(false)
  })

  it('saves a timed blackout’s removal with the rest of the record', async () => {
    const timed = { date: '2027-04-18', start: '09:00', end: '12:00' }
    const record = fakeClient([times()], [copied({ timedBlackouts: [timed] })])
    await show(record.client)
    // Its Remove is named for its day, then its hours.
    await press('Remove blackout Sunday, April 18, 2027')
    expect(record.held.map(save => save.body)).deep.equals([
      {
        windows: fromMarch([TUESDAY]),
        blackouts: ['2027-04-17'],
        timedBlackouts: [],
        usesFieldTimes: false
      }
    ])
  })

  it('orders the week’s and the blackouts’ saves, each the whole record built from the last answer', async () => {
    const record = fakeClient([times()], [copied({ usesFieldTimes: true })])
    /** Answers a save with the times it sent. */
    const answer = async (index: number): Promise<void> => {
      const {
        windows = null,
        blackouts = [],
        timedBlackouts = []
      } = record.held[index].body
      await record.held[index].answer({
        fieldId: 'fld_1',
        windows,
        blackouts,
        timedBlackouts
      })
    }
    await show(record.client)
    await typeTime(WEEK, 'Tuesday', 'ends', '9pm')
    await leaveWeek()
    const typed = fromMarch([{ ...TUESDAY, end: '21:00' }])
    expect(weekProps(WEEK).saving).equals(true)
    // The week's save in flight locks nothing.
    expect(locked(USE)).equals(false)
    // A blackout day added meanwhile waits for it, shown from the press.
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-10')
    expect(record.held.map(save => save.body)).deep.equals([
      {
        windows: typed,
        blackouts: ['2027-04-17'],
        timedBlackouts: [],
        usesFieldTimes: true
      }
    ])
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(true)
    await answer(0)
    expect(record.held[1].body).deep.equals({
      windows: typed,
      blackouts: ['2027-03-10', '2027-04-17'],
      timedBlackouts: [],
      usesFieldTimes: true
    })
    // Only the blackouts' save is left: the week reads nothing in flight.
    expect(weekProps(WEEK).saving).equals(false)
    await answer(1)
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(true)
    expect(dayHours(WEEK, 'Tuesday')).equals('5:00 PM to 9:00 PM')
    // The reverse: a blackout save in flight, then the week's.
    await press('Remove blackout Wednesday, March 10, 2027')
    await typeTime(WEEK, 'Tuesday', 'ends', '10pm')
    await leaveWeek()
    expect(record.held).length(3)
    await answer(2)
    expect(record.held[3].body).deep.equals({
      windows: fromMarch([{ ...TUESDAY, end: '22:00' }]),
      blackouts: ['2027-04-17'],
      timedBlackouts: [],
      usesFieldTimes: true
    })
    await answer(3)
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(false)
    expect(dayHours(WEEK, 'Tuesday')).equals('5:00 PM to 10:00 PM')
    expect(record.copies).length(1)
  })

  it('saves the week’s burst pending as the screen goes, typed or toggled', async () => {
    const record = fakeClient([times()])
    // A typed time, its field still focused.
    await show(record.client)
    await typeTime(WEEK, 'Tuesday', 'ends', '9pm')
    await unmount()
    // A day turned off, within the idle.
    await show(record.client)
    await toggleDay(WEEK, 'Tuesday')
    await unmount()
    await settle(0)
    expect(record.held.map(save => save.body)).deep.equals([
      {
        windows: fromMarch([{ ...TUESDAY, end: '21:00' }]),
        blackouts: ['2027-04-17'],
        timedBlackouts: [],
        usesFieldTimes: false
      },
      {
        windows: fromMarch([]),
        blackouts: ['2027-04-17'],
        timedBlackouts: [],
        usesFieldTimes: false
      }
    ])
  })

  it('drops the week’s burst when Use league hours is turned off with its field focused', async () => {
    const record = fakeClient([times()], [copied({ usesFieldTimes: true })])
    await show(record.client)
    // A phone's order: the press leaves the typed field focused.
    await typeTime(WEEK, 'Tuesday', 'ends', '9pm')
    await press(USE)
    expect(switchOn(USE)).equals(false)
    expect(hasWeek(WEEK)).equals(false)
    await leaveWeek()
    await settle(0)
    expect(record.held.map(save => save.body)).deep.equals([
      {
        windows: null,
        blackouts: ['2027-04-17'],
        timedBlackouts: [],
        usesFieldTimes: true
      }
    ])
    await record.held[0].answer({
      fieldId: 'fld_1',
      windows: null,
      blackouts: ['2027-04-17'],
      timedBlackouts: []
    })
    expect(record.held).length(1)
  })

  it('draws the week no more as a blackout day saves', async () => {
    const record = fakeClient([times()])
    await show(record.client)
    const week = weekProps(WEEK)
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-10')
    await record.held[0].answer({
      fieldId: 'fld_1',
      windows: fromMarch([TUESDAY]),
      blackouts: ['2027-03-10', '2027-04-17'],
      timedBlackouts: []
    })
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(true)
    // The week kept the props it last drew with: it did not draw again.
    expect(weekProps(WEEK)).equals(week)
  })

  it('saves no windows once the last is removed, reading that none can be scheduled in its blackouts’ empty style', async () => {
    const record = fakeClient([times()], [copied({ blackouts: [] })])
    await show(record.client)
    await press(`Remove ${WEEK}`)
    expect(record.held.map(save => save.body)).deep.equals([
      { windows: [], blackouts: [], timedBlackouts: [], usesFieldTimes: false }
    ])
    expect(hasWeek(WEEK)).equals(false)
    expect(showsLine(NO_WINDOWS)).equals(true)
    const drawn = getComputedStyle(lineOf(NO_WINDOWS))
    const beneath = getComputedStyle(lineOf(NO_BLACKOUTS))
    for (const property of ['fontFamily', 'fontSize', 'color'] as const)
      expect(drawn[property], property).equals(beneath[property])
  })

  it('opens a league that keeps no times of the field’s on the copy, editable with its blackouts kept', async () => {
    // Its row kept no windows; the copy filled them in from the owners'.
    const record = fakeClient(
      [times({ leagues: [league({ windows: null })] })],
      [copied({ windows: FIELD_WINDOWS, stored: true })]
    )
    await show(record.client)
    expect(record.copies).length(1)
    expect(switchOf(USE)).equals(null)
    expect(text()).not.includes(USES_FIELD)
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
    expect(weekProps(WEEK).readOnly).equals(false)
    expect(hasLabel('Remove blackout Saturday, April 17, 2027')).equals(true)
  })

  it('opens from Add time windows for a league of the viewer’s with no row, calling the copy', async () => {
    const record = fakeClient(
      [
        times({
          leagues: [],
          viewerLeagues: [
            { leagueId: 'lea_a', name: 'Demo League North', owner: false }
          ]
        })
      ],
      [copied({ windows: FIELD_WINDOWS, blackouts: [], stored: true })]
    )
    await show(record.client)
    expect(title()).equals('Demo League North')
    expect(record.copies).deep.equals([['lea_a', 'fld_1']])
    expect(sectionHeaders()[0]).equals('Step 1: Date windows')
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
  })

  it('opened from the field’s list, draws what it read at once and starts an admin’s copy beside its own read, taking the list’s answer once', async () => {
    const handed = times({
      leagues: [],
      viewerLeagues: [
        { leagueId: 'lea_a', name: 'Demo League North', owner: false }
      ]
    })
    const record = fakeClient(
      [handed],
      [copied({ windows: FIELD_WINDOWS, blackouts: [], stored: true })]
    )
    // The read answers only when the test says.
    let answer: (times: LeagueTimes) => void = () => undefined
    record.client.leagueTimes = async () =>
      await new Promise<LeagueTimes>(resolve => {
        answer = resolve
      })
    handLeagueTimes('ven_1', 'fld_1', handed)
    await show(record.client)
    expect(handedLeagueTimes('ven_1', 'fld_1')).equals(undefined)
    expect(title()).equals('Demo League North')
    expect(record.copies).deep.equals([['lea_a', 'fld_1']])
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
    await act(async () => {
      answer(handed)
    })
    await settle(0)
    // The read finds the same: no second copy.
    expect(record.copies).deep.equals([['lea_a', 'fld_1']])
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
  })

  it('opened from a list that read an admin’s league, says nothing of a copy refused once its read finds the viewer no longer edits it', async () => {
    const reader = times({
      leagues: [league({ canEdit: false })],
      viewerLeagues: []
    })
    const record = fakeClient(
      [reader],
      [new HttpError('forbidden', 'Not an admin')]
    )
    handLeagueTimes(
      'ven_1',
      'fld_1',
      times({ leagues: [league({ canEdit: true })] })
    )
    await show(record.client)
    expect(record.copies).deep.equals([['lea_a', 'fld_1']])
    expect(text()).not.includes('could not load')
    expect(notices).deep.equals([])
  })

  it('gives an owner league’s admin Use league hours atop Step 1, off on the field’s windows and on seeding them', async () => {
    const record = fakeClient(
      [
        times({
          leagues: [],
          viewerLeagues: [
            { leagueId: 'lea_a', name: 'Demo League North', owner: true }
          ]
        })
      ],
      [copied({ windows: null, blackouts: [], usesFieldTimes: true })]
    )
    await show(record.client)
    expect(switchOn(USE)).equals(false)
    expect(
      showsLine('Limit when this league can schedule on the field.')
    ).equals(true)
    expect(before(lineOf('Step 1: Date windows'), switchOf(USE)!)).equals(true)
    // Off: the field's windows, no week and nothing to add.
    expect(showsLine(USES_FIELD)).equals(true)
    expect(hasWeek(WEEK)).equals(false)
    expect(text()).not.includes('Add date window')
    await press(USE)
    expect(record.held.map(save => save.body)).deep.equals([
      {
        windows: FIELD_WINDOWS,
        blackouts: [],
        timedBlackouts: [],
        usesFieldTimes: true
      }
    ])
    // On at once, from the field's windows.
    expect(switchOn(USE)).equals(true)
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
    expect(before(switchOf(USE)!, weekField(WEEK, 'Monday', 'starts'))).equals(
      true
    )
    await record.held[0].answer({
      fieldId: 'fld_1',
      windows: FIELD_WINDOWS,
      blackouts: [],
      timedBlackouts: []
    })
    await press(USE)
    expect(record.held[1].body).deep.equals({
      windows: null,
      blackouts: [],
      timedBlackouts: [],
      usesFieldTimes: true
    })
    expect(showsLine(USES_FIELD)).equals(true)
    expect(hasWeek(WEEK)).equals(false)
  })

  it('shows the first pending claimant its row with no windows, Use league hours off, and seeds all day where the field has none', async () => {
    const record = fakeClient(
      [
        times({
          fieldWindows: openAllDay(),
          leagues: [league({ windows: null })]
        })
      ],
      [copied({ windows: null, usesFieldTimes: true })]
    )
    await show(record.client)
    expect(switchOn(USE)).equals(false)
    expect(showsLine(USES_FIELD)).equals(true)
    await press(USE)
    expect(record.held[0].body.windows).deep.equals(openAllDay())
  })

  it('reads its times again through the copy when a save is refused as stale, saying they changed over the page', async () => {
    const record = fakeClient(
      [times()],
      [
        copied({ windows: null, usesFieldTimes: true }),
        copied({ windows: FIELD_WINDOWS, stored: true, usesFieldTimes: false })
      ]
    )
    await show(record.client)
    await press(USE)
    expect(record.held[0].body.usesFieldTimes).equals(true)
    await record.held[0].answer(new HttpError('conflict', 'Stale'))
    // The role changed: the copy is read again, with what it now answers.
    expect(record.copies).length(2)
    expect(switchOf(USE)).equals(null)
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
    expect(notices).deep.equals([
      [
        'The league’s times for this field changed. Check them and try again.',
        'error'
      ]
    ])
    expect(text()).not.includes('times for this field changed')
    await typeTime(WEEK, 'Saturday', 'ends', '5pm')
    await leaveWeek()
    expect(notices).length(1)
    expect(record.held[1].body).deep.equals({
      windows: fromMarch([{ ...SATURDAY, end: '17:00' }]),
      blackouts: ['2027-04-17'],
      timedBlackouts: [],
      usesFieldTimes: false
    })
  })

  it('on a phone with motion on, is seen to trade the sentence for the week and back, however long it draws nothing', async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    const restore = preferMotion(false)
    let clock: ReturnType<typeof installFrameClock> | undefined
    const pass = async (ms: number): Promise<void> => {
      await act(async () => {
        clock!.advance(ms)
      })
    }
    /** How tall the box that eases around what is in it is drawn. */
    const boxAround = (inside: Element | null | undefined): number => {
      let height = NaN
      for (let at = inside; at != null; at = at.parentElement)
        if (
          at instanceof window.HTMLElement &&
          at.style.overflowY === 'hidden' &&
          at.style.height.endsWith('px')
        )
          height = parseFloat(at.style.height)
      return height
    }
    const sentence = (): number =>
      boxAround(
        [...document.querySelectorAll('div')].find(
          node =>
            node.childElementCount === 0 && node.textContent === USES_FIELD
        )
      )
    const week = (): number =>
      boxAround(document.querySelector(`[aria-label^="${WEEK}"]`))
    try {
      Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
      const record = fakeClient(
        [times()],
        [copied({ windows: null, usesFieldTimes: true })]
      )
      await show(record.client)
      await layOutAll(40)
      await settle(400)
      clock = installFrameClock(performance.now())
      await press(USE)
      await layOutAll(1000)
      await pass(16)
      clock.stall(400)
      await pass(16)
      expect(sentence(), 'the sentence, going').within(20, 40)
      expect(week(), 'the week, coming').within(0, 100)
      await pass(480)
      expect(showsLine(USES_FIELD)).equals(false)
      // As tall as its editor again, whose own parts ease from here on.
      expect(hasWeek(WEEK)).equals(true)
      expect(week(), 'the week, here').satisfies(Number.isNaN)
      await press(USE)
      await layOutAll(40)
      await pass(16)
      clock.stall(400)
      await pass(16)
      expect(week(), 'the week, going').within(900, 1000)
      expect(sentence(), 'the sentence, coming').within(0, 20)
      await pass(480)
      expect(hasWeek(WEEK)).equals(false)
      expect(showsLine(USES_FIELD)).equals(true)
    } finally {
      clock?.restore()
      Object.defineProperty(Platform, 'OS', os)
      restore()
    }
  })

  it('with motion on, shrinks Use league hours away as a stale save’s reload takes it, drawn as it was', async () => {
    const restore = preferMotion(false)
    try {
      const record = fakeClient(
        [times()],
        [
          copied({ windows: null, usesFieldTimes: true }),
          copied({
            windows: FIELD_WINDOWS,
            stored: true,
            usesFieldTimes: false
          })
        ]
      )
      await show(record.client)
      await layOutAll()
      await press(USE)
      await record.held[0].answer(new HttpError('conflict', 'Stale'))
      expect(record.copies).length(2)
      // Going, the card is still drawn as it last was, the refused turn
      // undone, and read by no one.
      const going = switchOf(USE)
      expect(going).not.equals(null)
      expect(going!.checked).equals(false)
      expect(going!.closest('[aria-hidden="true"]')).not.equals(null)
      await settle(400)
      expect(switchOf(USE)).equals(null)
      expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
    } finally {
      restore()
    }
  })

  it('sends no change while the stale times are read again, drawing nothing locked, and shows a failure to read them', async () => {
    let release: (copy: LeagueFieldHoursCopy | Error) => void = () => undefined
    const record = fakeClient([times()])
    let calls = 0
    record.client.copyLeagueFieldHours = async () => {
      calls++
      if (calls === 1)
        return copied({ windows: fromMarch([TUESDAY]), usesFieldTimes: true })
      const answer = await new Promise<LeagueFieldHoursCopy | Error>(
        resolve => {
          release = resolve
        }
      )
      if (answer instanceof Error) throw answer
      return answer
    }
    await show(record.client)
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-10')
    await record.held[0].answer(new HttpError('conflict', 'Stale'))
    expect(calls).equals(2)
    // Nothing is sent until the times come; nothing is drawn locked for
    // the moment that takes, so nothing changes its look and back.
    expect(locked(USE)).equals(false)
    expect(locked('Add blackout dates')).equals(false)
    expect(weekProps(WEEK).readOnly).equals(false)
    weekProps(WEEK).onChange([])
    await press(USE)
    expect(record.held).length(1)
    await act(async () => {
      release(new Error('offline'))
    })
    await settle(0)
    expect(showsLine('The league’s times could not load.')).equals(true)
    // Retry reads the league's times and its copy again.
    await press('Retry')
    expect(calls).equals(3)
    await act(async () => {
      release(copied({ usesFieldTimes: false }))
    })
    await settle(0)
    expect(switchOf(USE)).equals(null)
    expect(locked('Add blackout dates')).equals(false)
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-11', '2027-03-11')
    expect(record.held[1].body.usesFieldTimes).equals(false)
  })

  it('holds a change made while the stale times are read again, and sends it on what they answer when that is unchanged', async () => {
    let release: (copy: LeagueFieldHoursCopy) => void = () => undefined
    const record = fakeClient([times()])
    let calls = 0
    record.client.copyLeagueFieldHours = async () => {
      calls++
      if (calls === 1) return copied({ usesFieldTimes: false })
      return await new Promise<LeagueFieldHoursCopy>(resolve => {
        release = resolve
      })
    }
    await show(record.client)
    await typeTime(WEEK, 'Tuesday', 'ends', '9pm')
    await leaveWeek()
    await record.held[0].answer(new HttpError('conflict', 'Stale'))
    expect(calls).equals(2)
    expect(dayHours(WEEK, 'Tuesday')).equals('5:00 PM to 8:00 PM')
    // Made while the times are read again: drawn, and held.
    await typeTime(WEEK, 'Tuesday', 'ends', '7pm')
    await leaveWeek()
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-10')
    expect(record.held).length(1)
    // The role changed, the times did not: both are sent, on the new role.
    await act(async () => {
      release(copied({ usesFieldTimes: true }))
    })
    await settle(0)
    expect(record.held).length(2)
    expect(record.held[1].body).deep.equals({
      windows: fromMarch([{ ...TUESDAY, end: '19:00' }]),
      blackouts: ['2027-03-10', '2027-04-17'],
      timedBlackouts: [],
      usesFieldTimes: true
    })
    expect(dayHours(WEEK, 'Tuesday')).equals('5:00 PM to 7:00 PM')
  })

  it('drops a change held while the stale times are read again when they answer otherwise, drawing what they answer', async () => {
    let release: (copy: LeagueFieldHoursCopy) => void = () => undefined
    const record = fakeClient([times()])
    let calls = 0
    record.client.copyLeagueFieldHours = async () => {
      calls++
      if (calls === 1) return copied({ usesFieldTimes: true })
      return await new Promise<LeagueFieldHoursCopy>(resolve => {
        release = resolve
      })
    }
    await show(record.client)
    await typeTime(WEEK, 'Tuesday', 'ends', '9pm')
    await leaveWeek()
    await record.held[0].answer(new HttpError('conflict', 'Stale'))
    await typeTime(WEEK, 'Tuesday', 'ends', '7pm')
    await leaveWeek()
    expect(dayHours(WEEK, 'Tuesday')).equals('5:00 PM to 7:00 PM')
    const card = document.querySelector(`[aria-label="Remove ${WEEK}"]`)!
    // A blackout that is refused says why, over the blackouts as they are now.
    await tapText('Add blackout dates')
    await chooseDateRange('2027-05-01', '2028-05-02')
    expect(showsLine('Blackouts can cover at most 366 days.')).equals(true)
    // Use league hours, turned off for the field's times the league no
    // longer keeps, goes too.
    await press(USE)
    await act(async () => {
      release(copied({ windows: fromMarch([SATURDAY]), usesFieldTimes: false }))
    })
    await settle(0)
    expect(record.held).length(1)
    expect(switchOf(USE)).equals(null)
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
    // The window from the same day is another card now.
    expect(card.isConnected).equals(false)
    // Why the blackout was refused has gone with the ones it was over.
    await settle(400)
    expect(showsLine('Blackouts can cover at most 366 days.')).equals(false)
    // A change made now is sent at once, on what was answered.
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-11', '2027-03-11')
    expect(record.held).length(2)
    expect(record.held[1].body).deep.equals({
      windows: fromMarch([SATURDAY]),
      blackouts: ['2027-03-11', '2027-04-17'],
      timedBlackouts: [],
      usesFieldTimes: false
    })
  })

  it('is read-only and unnumbered for anyone but the league’s admins, saying who may change it, and calls no copy', async () => {
    const record = fakeClient([
      times({ leagues: [league({ canEdit: false, owner: true })] })
    ])
    await show(record.client)
    expect(record.copies).deep.equals([])
    expect(sectionHeaders()).deep.equals(['Date windows', 'Blackout dates'])
    expect(
      showsLine('Only Demo League North’s admins can change these times.')
    ).equals(true)
    expect(
      before(
        lineOf('Times for Field 1 at Example Park'),
        lineOf('Only Demo League North’s admins can change these times.')
      )
    ).equals(true)
    expect(weekProps(WEEK).readOnly).equals(true)
    expect(dayLocked(WEEK, 'Tuesday')).equals(true)
    expect(weekField(WEEK, 'Tuesday', 'starts').readOnly).equals(true)
    expect(locked(`Remove ${WEEK}`)).equals(true)
    expect(locked('Add date window')).equals(true)
    expect(locked('Add blackout dates')).equals(true)
    expect(locked('Remove blackout Saturday, April 17, 2027')).equals(true)
    expect(switchOf(USE)).equals(null)
    // Its changes go nowhere.
    weekProps(WEEK).onChange([])
    await settle(0)
    expect(record.held).deep.equals([])
    await unmount()

    // A row with no windows of its own schedules on the field's.
    const fieldOnes = fakeClient([
      times({ leagues: [league({ canEdit: false, windows: null })] })
    ])
    await show(fieldOnes.client)
    expect(showsLine(USES_FIELD)).equals(true)
    expect(hasWeek(WEEK)).equals(false)
    await unmount()

    // An empty list reads that nothing can be scheduled.
    const none = fakeClient([
      times({ leagues: [league({ canEdit: false, windows: [] })] })
    ])
    await show(none.client)
    expect(showsLine(NO_WINDOWS)).equals(true)
  })

  it('reads a league in neither list from the asked league, on the field’s windows with no blackouts', async () => {
    const record = fakeClient([
      times({
        leagues: [],
        asked: {
          leagueId: 'lea_a',
          name: 'Demo League Central',
          imageUrl: null,
          owner: true
        }
      })
    ])
    await show(record.client)
    expect(record.copies).deep.equals([])
    expect(title()).equals('Demo League Central')
    expect(sectionHeaders()).deep.equals(['Date windows', 'Blackout dates'])
    expect(
      showsLine('Only Demo League Central’s admins can change these times.')
    ).equals(true)
    expect(dayHours(WEEK, 'Saturday')).equals('8:00 AM to 6:00 PM')
    expect(weekProps(WEEK).readOnly).equals(true)
    expect(showsLine(NO_BLACKOUTS)).equals(true)
  })

  it('reads League not found under the field’s line for no such league, and Field not found alone for a field gone', async () => {
    const record = fakeClient([times({ leagues: [], asked: null })])
    await show(record.client)
    expect(title()).equals('League not found')
    expect(headerText()).equals('League not found')
    expect(showsLine('Times for Field 1 at Example Park')).equals(true)
    expect(sectionHeaders()).deep.equals([])
    expect(pageText()).equals(
      'League not foundTimes for Field 1 at Example Park'
    )
    await unmount()

    const gone = fakeClient([new HttpError('notFound', 'Choose a field')])
    await show(gone.client)
    expect(title()).equals('Field not found')
    expect(pageText()).equals('Field not found')
    expect(hasLabel('Retry')).equals(false)
    expect(gone.copies).deep.equals([])
  })

  it('shows its loading, then a failure with Retry, which reads again', async () => {
    let answer: (value: LeagueTimes | Error) => void = () => undefined
    const record = fakeClient([times()])
    let calls = 0
    record.client.leagueTimes = async () => {
      calls++
      const value = await new Promise<LeagueTimes | Error>(resolve => {
        answer = resolve
      })
      if (value instanceof Error) throw value
      return value
    }
    await show(record.client)
    expect(
      document.querySelector('[role="progressbar"]')?.getAttribute('aria-label')
    ).equals('Loading league times')
    expect(title()).equals('')
    await act(async () => {
      answer(new Error('offline'))
    })
    await settle(0)
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      'The league’s times could not load.'
    )
    expect(document.querySelector('[role="progressbar"]')).equals(null)
    await press('Retry')
    expect(calls).equals(2)
    expect(text()).not.includes('could not load')
    await act(async () => {
      answer(times())
    })
    await settle(0)
    expect(title()).equals('Demo League North')
    expect(dayHours(WEEK, 'Tuesday')).equals('5:00 PM to 8:00 PM')
  })

  it('with motion on, fades its spinner where the title carries it, never growing or shrinking it, as the title grows in', async () => {
    const restore = preferMotion(false)
    try {
      let answer: (value: LeagueTimes) => void = () => undefined
      const record = fakeClient([times()])
      record.client.leagueTimes = async () =>
        await new Promise<LeagueTimes>(resolve => {
          answer = resolve
        })
      await show(record.client)
      await settle(0)
      const spinner = document.querySelector<HTMLElement>(
        '[role="progressbar"]'
      )
      expect(spinner?.getAttribute('aria-label')).equals('Loading league times')
      // Its own view, around its inner one, eases no height.
      expect(spinner!.parentElement!.parentElement!.style.height).equals('')
      await act(async () => {
        answer(times())
      })
      await settle(0)
      expect(document.querySelector('[role="progressbar"]')).equals(null)
      // The title grows from nothing in the spinner's place.
      let node = [
        ...document.querySelectorAll<HTMLElement>('[role="heading"]')
      ].find(
        item => item.closest('[data-testid="header"]') == null
      ) as HTMLElement | null
      expect(node?.textContent).equals('Demo League North')
      while (node?.style.height === '') node = node.parentElement
      expect(node?.style.height).equals('0px')
    } finally {
      restore()
    }
  })

  it('shows a failure of the copy as the load’s', async () => {
    const record = fakeClient([times()], [new Error('offline')])
    await show(record.client)
    expect(title()).equals('Demo League North')
    expect(showsLine('The league’s times could not load.')).equals(true)
    expect(hasWeek(WEEK)).equals(false)
  })
})
