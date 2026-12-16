import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { LeagueFieldHoursCopy, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { LeagueFieldWindows } from '../../common/leagueFieldWindows'
import { asGroupDetail } from '../../common/publicGroups'
import {
  MAIN_FIELD,
  type VenueDetail,
  type VenueUse
} from '../../common/venues'
import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  before,
  dividedRows,
  lineColor,
  lineOf,
  sectionHeaders,
  showsLine
} from '../../test/sectionHeadersDom'
import {
  chooseDateRange,
  datesRow,
  hasLabel,
  pinMapDrawn,
  tapLabel,
  tapText,
  venueDetail,
  venueField
} from '../../test/venueDom'
import {
  dayHours,
  dayLocked,
  dayOn,
  keyboardScrolls,
  leaveWeek,
  pressTab,
  scrollPage,
  setHours,
  toggleDay,
  typeTime,
  weekBusy,
  weekField,
  weekProps
} from '../../test/weekDom'
import { dateRangeText } from '../components/DateRangeRow'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { FieldScreen } from './FieldScreen'

const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`

/** The field's steps, numbered for an owner. */
const STEPS = [
  'Step 1: Where it is',
  'Step 2: Field sizes',
  'Step 3: Date windows',
  'Step 4: Blackout dates'
]
/** The same sections for anyone else. */
const SECTIONS = [
  'Where it is',
  'Field sizes',
  'Date windows',
  'Blackout dates'
]

/**
 * The copy route's answer for a league that keeps the field's own times:
 * nothing stored, its times as they stand.
 */
function keeps(hours: LeagueFieldWindows): LeagueFieldHoursCopy {
  return { ...hours, stored: false, usesFieldTimes: true }
}

/** A save's times, once it says the league keeps the field's times. */
function sent(
  body: Omit<LeagueFieldWindows, 'fieldId'> & { usesFieldTimes?: boolean }
): Omit<LeagueFieldWindows, 'fieldId'> {
  const { usesFieldTimes, ...times } = body
  expect(usesFieldTimes).equals(true)
  return times
}

function fakeClient(
  venue: VenueDetail | Error,
  after: (changes: Record<string, unknown>) => VenueDetail | Error = () => venue
): {
  client: TeamStationClient
  updates: Array<Record<string, unknown>>
  reads: number
} {
  const record = {
    updates: [] as Array<Record<string, unknown>>,
    reads: 0,
    client: undefined as unknown as TeamStationClient
  }
  record.client = {
    venue: async () => {
      record.reads++
      if (venue instanceof Error && record.reads === 1) throw venue
      return venue instanceof Error ? venueDetail() : venue
    },
    updateField: async (
      _venueId: string,
      _fieldId: string,
      changes: Record<string, unknown>
    ) => {
      record.updates.push(changes)
      const next = after(changes)
      if (next instanceof Error) throw next
      return next
    }
  } as unknown as TeamStationClient
  return record
}

/** One write the screen sent, answered or refused when the test says. */
interface Held<Body, Answer> {
  body: Body
  answer: (result: Answer | Error) => Promise<void>
}

/** A promise the test settles, kept with what was sent. */
async function hold<Body, Answer>(
  held: Array<Held<Body, Answer>>,
  body: Body
): Promise<Answer> {
  return await new Promise((resolve, reject) => {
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
}

/** A client whose venue loads at once and whose field writes wait for the test. */
function heldClient(venue: VenueDetail): {
  client: TeamStationClient
  held: Array<Held<Record<string, unknown>, VenueDetail>>
} {
  const held: Array<Held<Record<string, unknown>, VenueDetail>> = []
  const client = {
    venue: async () => venue,
    updateField: async (
      _venueId: string,
      _fieldId: string,
      changes: Record<string, unknown>
    ) => await hold(held, changes)
  } as unknown as TeamStationClient
  return { client, held }
}

const SATURDAY = { weekday: 6, start: '08:00', end: '18:00' }
/** A day turned open in a week: 9:00 AM to 5:00 PM. */
const opened = (
  weekday: number
): { weekday: number; start: string; end: string } => ({
  weekday,
  start: '09:00',
  end: '17:00'
})
/** One undated window of these hours. */
const existing = (
  hours: Array<{ weekday: number; start: string; end: string }>
): Array<{ from: string; hours: typeof hours }> => [
  { from: '0001-01-01', hours }
]

/** The field's own week, and the league's. */
const FIELD = 'Field hours from Existing hours'
const LEAGUE = 'League hours from Existing hours'

/** Turns a day off with its day button, saved after the week's idle. */
async function closeDay(label: string, day: string): Promise<void> {
  await toggleDay(label, day)
  await settle(1600)
}

/** Whether the control labelled exactly so is drawn locked. */
function locked(label: string): boolean {
  const node =
    document.querySelector(`[aria-label="${label}"]`) ??
    [...document.querySelectorAll('[role="button"]')].find(
      button => button.textContent === label
    )
  expect(node, label).not.equals(undefined)
  return node!.getAttribute('aria-disabled') === 'true'
}

const busyButtons = (): Element[] => [
  ...document.querySelectorAll('[role="button"][aria-busy="true"]')
]

const leagueDetail = (canManage: boolean): ReturnType<typeof asGroupDetail> =>
  asGroupDetail({
    group: { kind: 'league', id: 'lea_a', name: 'Demo League' },
    parents: [],
    children: [],
    participatingSeasons: [],
    competingTeams: [],
    staff: [],
    games: [],
    nonMemberView: false,
    canManage
  })

const owned = (fieldOverrides = {}): VenueDetail =>
  venueDetail({
    defaultBlackouts: ['2027-07-04', '2027-07-05'],
    fields: [venueField(fieldOverrides)],
    rights: {
      canEdit: true,
      owns: true,
      claimLeagues: [],
      canClaim: false,
      canRequest: false,
      claimBlocked: null,
      leaveClaimIds: [],
      canRemoveOwners: false,
      decidableClaimIds: []
    }
  })

/**
 * The notices the screen hands the shell's toast, in order, and the prop
 * that takes them.
 */
function toasts(): {
  shown: string[]
  handleNotice: (message: string) => void
} {
  const shown: string[] = []
  return {
    shown,
    handleNotice: message => {
      shown.push(message)
    }
  }
}

describe('the field screen', () => {
  afterEach(unmount)

  it('shows a load failure and retries, and says when the field is gone', async () => {
    const record = fakeClient(new Error('down'))
    let gone = 0
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        onGone={() => {
          gone++
        }}
      />
    )
    expect(text()).includes('The field could not load')
    await press('Retry')
    await settle()
    expect(text()).includes('This field has been deleted')
    await press('Back to venue')
    expect(gone).equals(1)
  })

  it('reads only for someone who does not own the venue', async () => {
    const record = fakeClient(
      venueDetail({
        fields: [
          venueField({
            sizes: [],
            pin: { latitude: 40.021, longitude: -75.221 }
          })
        ]
      })
    )
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    expect(text()).includes('The pin marks the field.')
    expect(text()).includes('Practice only')
    await tapLabel('46/60')
    expect(record.updates).deep.equals([])
    expect(hasLabel('Use league hours')).equals(false)
    expect(hasLabel('Field name')).equals(false)
    expect(hasLabel('Add Field 1 photo')).equals(false)
    const add = find('Add blackout dates')!
    expect(add.getAttribute('aria-disabled')).equals('true')
    expect(Number(getComputedStyle(add).opacity)).lessThan(1)
    // A sentence under its date windows says why its controls are dimmed.
    expect(text()).includes(
      'Date windowsOnly the venue’s owners change this field’s dates, hours and blackout days.Dates'
    )
    // Its dates read on, with no chevron and nothing to press.
    const dates = find('Dates: Open all year')!
    expect(dates.getAttribute('aria-disabled')).equals('true')
    expect(dates.textContent).equals('DatesOpen all year')
    await press('Dates: Open all year')
    expect(hasLabel('Next month')).equals(false)
    // A read-only Google map on the field's own pin.
    expect(pinMapDrawn()).deep.equals({
      config: {
        latitude: 40.021,
        longitude: -75.221,
        key: '',
        editable: false,
        timeoutMs: 15000
      },
      foreignTiles: false
    })
  })

  it('lets a league admin narrow a field even at a venue they cannot edit', async () => {
    const venue = venueDetail({ fields: [venueField()] })
    const record = fakeClient(venue)
    record.client.group = async () => leagueDetail(true)
    const overrides: LeagueFieldWindows = {
      fieldId: 'fld_one',
      windows: null,
      blackouts: ['2027-03-10'],
      timedBlackouts: [{ date: '2027-04-04', start: '09:00', end: '13:00' }]
    }
    let attempts = 0
    record.client.copyLeagueFieldHours = async (leagueId, fieldId) => {
      expect([leagueId, fieldId]).deep.equals(['lea_a', 'fld_one'])
      if (++attempts === 1) throw new Error('offline')
      return keeps(overrides)
    }
    const writes: Array<Omit<LeagueFieldWindows, 'fieldId'>> = []
    record.client.saveLeagueFieldHours = async (leagueId, fieldId, changes) => {
      expect([leagueId, fieldId]).deep.equals(['lea_a', 'fld_one'])
      writes.push(sent(changes))
      if (writes.length === 1) throw new Error('offline')
      return { fieldId, ...changes }
    }
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    expect(text()).includes('Demo League hours')
    expect(text()).includes('could not load')
    await press('Retry league hours')
    await settle()
    expect(hasLabel('Field name')).equals(false)
    await tapLabel('Use league hours')
    await settle()
    expect(text()).includes('could not be saved')
    await tapLabel('Use league hours')
    await settle()
    expect(writes[1].windows).deep.equals([
      { from: '0001-01-01', hours: venue.defaultHours }
    ])
    await closeDay(LEAGUE, 'Saturday')
    expect(writes[2].windows?.[0].hours).deep.equals([])
    await tapLabel('Use league hours')
    await settle()
    expect(writes[3].windows).equals(null)
    await press('Remove blackout Wednesday, March 10, 2027')
    await settle()
    await press('Remove blackout Sunday, April 4, 2027, 9:00 AM – 1:00 PM')
    await settle()
    expect(writes.at(-1)).deep.equals({
      windows: null,
      blackouts: [],
      timedBlackouts: []
    })
    expect(record.updates).deep.equals([])
  })

  it('hides league controls from a venue editor who does not administer the league', async () => {
    const record = fakeClient(owned())
    record.client.group = async () => leagueDetail(false)
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_b"
      />
    )
    expect(hasLabel('Field name')).equals(true)
    expect(hasLabel('Use league hours')).equals(false)
    // Its owner is told nothing is dimmed.
    expect(text()).not.includes('Only the venue’s owners')
  })

  it('reads no date windows as open on the field and as no time in the league’s hours, which start from when the field is open', async () => {
    const open = 'No date windows: open every day, all day.'
    const none = 'No date windows. No games or practices can be scheduled.'
    const show = async (
      field: Parameters<typeof venueField>[0]
    ): Promise<Array<Omit<LeagueFieldWindows, 'fieldId'>>> => {
      const record = fakeClient(
        venueDetail({
          defaultWindows: [],
          defaultHours: [],
          fields: [venueField(field)]
        })
      )
      record.client.group = async () => leagueDetail(true)
      let saved: LeagueFieldWindows = {
        fieldId: 'fld_one',
        windows: null,
        blackouts: [],
        timedBlackouts: []
      }
      record.client.copyLeagueFieldHours = async () => keeps(saved)
      const writes: Array<Omit<LeagueFieldWindows, 'fieldId'>> = []
      record.client.saveLeagueFieldHours = async (_leagueId, fieldId, body) => {
        writes.push(sent(body))
        saved = { fieldId, ...sent(body) }
        return saved
      }
      await mount(
        <FieldScreen
          client={record.client}
          venueId="ven_demo"
          fieldId="fld_one"
          leagueId="lea_a"
        />
      )
      return writes
    }
    // On the venue's hours, of a venue with no date windows.
    let writes = await show({})
    expect(showsLine(open)).equals(true)
    expect(showsLine(none)).equals(false)
    await tapLabel('Use league hours')
    await settle()
    // The league starts open all day, as the field is, not from the empty
    // list, which would leave it no time.
    expect(writes).deep.equals([
      {
        windows: [
          {
            from: '0001-01-01',
            hours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
              weekday,
              start: '00:00',
              end: '24:00'
            }))
          }
        ],
        blackouts: [],
        timedBlackouts: []
      }
    ])
    expect(dayHours(LEAGUE, 'Wednesday')).equals('12:00 AM to 12:00 AM')
    // The field's own section still says it is open.
    expect(showsLine(open)).equals(true)
    await press(`Remove ${LEAGUE}`)
    await settle()
    expect(writes.at(-1)?.windows).deep.equals([])
    expect(showsLine(none)).equals(true)
    // Each in the blackout steps' empty style beneath them.
    for (const [line, blackouts] of [
      [open, 'No blackout days for this field.'],
      [none, 'No blackout days for this league.']
    ]) {
      const drawn = getComputedStyle(lineOf(line))
      const beneath = getComputedStyle(lineOf(blackouts))
      for (const property of ['fontFamily', 'fontSize', 'color'] as const)
        expect(drawn[property], `${line} ${property}`).equals(beneath[property])
    }
    await unmount()
    // A field's own empty list is open too.
    writes = await show({ windows: [] })
    expect(showsLine(open)).equals(true)
    await tapLabel('Use league hours')
    await settle()
    expect(writes[0].windows?.[0].hours).length(7)
    await unmount()
    // A field with windows: the league starts from a copy of them.
    writes = await show({ windows: existing([SATURDAY]) })
    expect(showsLine(open)).equals(false)
    await tapLabel('Use league hours')
    await settle()
    expect(writes[0].windows).deep.equals(existing([SATURDAY]))
  })

  it('saves its name, sizes, photo and pin for an owner', async () => {
    const record = fakeClient(owned(), changes =>
      owned(
        changes.sizes != null
          ? { sizes: changes.sizes }
          : changes.name != null
            ? { name: changes.name }
            : {}
      )
    )
    const toast = toasts()
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        pickPhoto={async () => ({ contentType: 'image/png', base64: 'AAAA' })}
        onNotice={toast.handleNotice}
      />
    )
    expect(text()).includes('Drag the pin onto the field itself')
    // The owner's map drags, from the venue's point while the field has none.
    expect(pinMapDrawn().config).include({
      latitude: 40.02,
      longitude: -75.22,
      editable: true
    })
    await fill('Field name', 'North Diamond')
    await press('Save name')
    await settle()
    await tapLabel('55/80')
    await settle()
    await press('Add Field 1 photo')
    await settle()
    // The map posts a moved pin to its frame's window.
    const frame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-testid="pin-map"]'
    )!
    const moved = new window.Event('message')
    Object.defineProperties(moved, {
      data: {
        value: {
          type: 'teamstation:pinMoved',
          latitude: 40.0211,
          longitude: -75.2211
        }
      },
      source: { value: frame.contentWindow }
    })
    await act(async () => {
      window.dispatchEvent(moved)
    })
    await settle()
    expect(record.updates).deep.equals([
      { name: 'North Diamond' },
      { sizes: ['46/60', '50/70', '55/80'] },
      { photo: { contentType: 'image/png', base64: 'AAAA' } },
      { pin: { latitude: 40.0211, longitude: -75.2211 } }
    ])
    // Each save's notice goes to the shell's toast, over the page: no line
    // of the screen's own pushes its sections down.
    expect(toast.shown).deep.equals([
      'Name saved.',
      'Sizes saved.',
      'Photo saved.',
      'Pin saved.'
    ])
    expect(text()).not.includes('saved.')
  })

  it('turns a field into a practice-only field and shows a failed change back to game use', async () => {
    const record = fakeClient(owned({ sizes: ['50/70'] }), changes =>
      Array.isArray(changes.sizes) && changes.sizes.length === 0
        ? owned({ sizes: [] })
        : new Error('Refused')
    )
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    // T-ball is a size of its own, beside 46/60.
    expect(hasLabel('T-ball')).equals(true)
    expect(hasLabel('46/60')).equals(true)
    expect(text()).not.includes('Practice only')
    await tapLabel('50/70')
    await settle()
    expect(record.updates).deep.equals([{ sizes: [] }])
    expect(text()).includes('Practice only')
    await tapLabel('60/90')
    await settle()
    expect(record.updates).deep.equals([{ sizes: [] }, { sizes: ['60/90'] }])
    expect(text()).includes('Refused')
    expect(text()).includes('Practice only')
  })

  it('shows venue timed closures as inherited and saves only the field’s spans', async () => {
    const span = { date: '2027-04-04', start: '09:00', end: '13:00' }
    const venue = owned({ timedBlackouts: [span] })
    venue.defaultBlackouts = []
    venue.defaultTimedBlackouts = [{ ...span, date: '2027-04-05' }]
    const record = fakeClient(venue, () => new Error('Save refused'))
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    expect(text()).includes('Apr 5, 9:00 AM – 1:00 PM')
    expect(
      hasLabel('Remove blackout Monday, April 5, 2027, 9:00 AM – 1:00 PM')
    ).equals(false)
    await press('Remove blackout Sunday, April 4, 2027, 9:00 AM – 1:00 PM')
    await settle()
    expect(record.updates).deep.equals([{ timedBlackouts: [] }])
    expect(text()).includes('Save refused')
  })

  it('sets its dates, hours and blackouts', async () => {
    let current = owned()
    const record = fakeClient(current, changes => {
      const field = current.fields[0]
      current = owned({
        ...field,
        ...(changes.startsOn === undefined
          ? {}
          : { startsOn: changes.startsOn, endsOn: changes.endsOn }),
        ...(changes.windows === undefined ? {} : { windows: changes.windows }),
        ...(changes.blackouts === undefined
          ? {}
          : { blackouts: changes.blackouts })
      })
      return current
    })
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    // The venue's blackouts read as cards, with no Remove.
    expect(text()).includes('The venue is also closed on these days:')
    const closed = [
      ...document.querySelectorAll('[data-testid="relationship-action-row"]')
    ].find(row => row.textContent!.startsWith('Jul 4'))!
    expect(closed.textContent).equals('Jul 4 – Jul 5 · 2 days2027')
    expect([...closed.parentElement!.children]).deep.equals([closed])
    expect(
      hasLabel('Remove blackout Sunday, July 4, 2027 – Monday, July 5, 2027')
    ).equals(false)
    expect(find('Open all year')).equals(undefined)
    await press('Dates: Open all year')
    // With no dates there are none to clear.
    expect(find('Clear dates')).equals(undefined)
    await press('Cancel')
    await press('Dates: Open all year')
    await tapLabel('Next month')
    const days = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="20"]')
    ].filter(node =>
      /^\d{4}-\d{2}-\d{2}$/.test(node.getAttribute('aria-label')!)
    )
    await tapLabel(days[0].getAttribute('aria-label')!)
    await tapLabel(days[2].getAttribute('aria-label')!)
    await tapText('Use this range')
    await settle()
    expect(record.updates[0].startsOn).not.equals(undefined)
    // With dates, the same calendar clears them.
    expect(find('Dates: Open all year')).equals(undefined)
    expect(find('Open all year')).equals(undefined)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="button"][aria-label^="Dates: "]')!
        .click()
    })
    await press('Clear dates')
    await settle()
    expect(find('Dates: Open all year')).not.equals(undefined)
    // Its own hours, starting from the venue's.
    await tapText('Its own hours')
    await settle()
    await typeTime(FIELD, 'Saturday', 'ends', '10pm')
    await leaveWeek()
    await settle()
    // A day turned on is open all day.
    await toggleDay(FIELD, 'Monday')
    expect(dayHours(FIELD, 'Monday')).equals('12:00 AM to 12:00 AM')
    await settle(1600)
    await tapText('Venue hours')
    await settle()
    await press('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-11')
    await settle()
    expect(text()).includes('Mar 10 – Mar 11 · 2 days')
    await press(
      'Remove blackout Wednesday, March 10, 2027 – Thursday, March 11, 2027'
    )
    await settle()
    expect(record.updates.slice(1)).deep.equals([
      { startsOn: null, endsOn: null },
      {
        windows: [
          {
            from: '0001-01-01',
            hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
          }
        ]
      },
      {
        windows: [
          {
            from: '0001-01-01',
            hours: [{ weekday: 6, start: '08:00', end: '22:00' }]
          }
        ]
      },
      {
        windows: [
          {
            from: '0001-01-01',
            hours: [
              { weekday: 1, start: '00:00', end: '24:00' },
              { weekday: 6, start: '08:00', end: '22:00' }
            ]
          }
        ]
      },
      { windows: null },
      { blackouts: ['2027-03-10', '2027-03-11'] },
      { blackouts: [] }
    ])
  })

  it('reads its hours only, with their date controls locked, for a viewer and on the venue’s hours', async () => {
    const own = existing([SATURDAY])
    const checkLocked = (): void => {
      expect(weekProps(FIELD).readOnly).equals(true)
      expect(dayLocked(FIELD, 'Saturday')).equals(true)
      expect(weekField(FIELD, 'Saturday', 'starts').readOnly).equals(true)
      expect(dayHours(FIELD, 'Saturday')).equals('8:00 AM to 6:00 PM')
      const remove = find('Remove Field hours from Existing hours')!
      const pill = find('Add date window')!
      for (const control of [remove, pill]) {
        expect(control.getAttribute('aria-disabled')).equals('true')
        expect(Number(getComputedStyle(control).opacity)).lessThan(1)
      }
      // The Dates row keeps its name and its value, with no chevron.
      const row = datesRow('Field hours from Existing hours')
      expect(row.getAttribute('aria-label')).equals(
        'Dates of Field hours from Existing hours: Existing hours'
      )
      expect(row.getAttribute('aria-disabled')).equals('true')
      expect(row.textContent).equals('DatesExisting hours')
    }
    // A viewer who cannot edit the venue, on a field with its own hours.
    await mount(
      <FieldScreen
        client={
          fakeClient(venueDetail({ fields: [venueField({ windows: own })] }))
            .client
        }
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    checkLocked()
    await unmount()
    // An owner, on a field that keeps the venue's hours.
    await mount(
      <FieldScreen
        client={fakeClient(owned()).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    checkLocked()
    await unmount()
    // An owner on its own hours, with a save in flight: nothing locks.
    const { client, held } = heldClient(owned({ windows: own }))
    await mount(
      <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
    )
    await closeDay(FIELD, 'Saturday')
    expect(held).length(1)
    expect(weekProps(FIELD).readOnly).equals(false)
    expect(weekProps(FIELD).saving).equals(true)
    expect(dayLocked(FIELD, 'Saturday')).equals(false)
    expect(locked('Remove Field hours from Existing hours')).equals(false)
    expect(locked('Add date window')).equals(false)
    expect(datesRow('Field hours from Existing hours').textContent).includes(
      'chevron_right'
    )
    expect(locked('Add Field 1 photo')).equals(false)
    expect(locked('55/80')).equals(false)
    await held[0].answer(owned({ windows: existing([]) }))
    expect(weekProps(FIELD).saving).equals(false)
    expect(weekBusy(FIELD)).equals(false)
  })

  it('sends one field save at a time, joining the hours and a size asked meanwhile, and ends on both', async () => {
    const { client, held } = heldClient(
      owned({ windows: existing([SATURDAY]) })
    )
    const toast = toasts()
    await mount(
      <FieldScreen
        client={client}
        venueId="ven_demo"
        fieldId="fld_one"
        onNotice={toast.handleNotice}
      />
    )
    await closeDay(FIELD, 'Saturday')
    await setHours(FIELD, 'Monday', '9am', '5pm')
    await setHours(FIELD, 'Tuesday', '9am', '5pm')
    await tapLabel('55/80')
    // One request in flight, and every change shown from its press.
    expect(held.map(each => each.body)).deep.equals([{ windows: existing([]) }])
    expect(dayHours(FIELD, 'Tuesday')).equals('9:00 AM to 5:00 PM')
    expect(
      document
        .querySelector('[aria-label="55/80"]')!
        .getAttribute('aria-checked')
    ).equals('true')
    await held[0].answer(owned({ windows: existing([]) }))
    expect(held.map(each => each.body)).deep.equals([
      { windows: existing([]) },
      {
        windows: existing([opened(1), opened(2)]),
        sizes: ['46/60', '50/70', '55/80']
      }
    ])
    await held[1].answer(
      owned({
        windows: existing([opened(1), opened(2)]),
        sizes: ['46/60', '50/70', '55/80']
      })
    )
    // The joined save carries the last notice asked.
    expect(toast.shown).deep.equals(['Time windows saved.', 'Sizes saved.'])
    expect(dayHours(FIELD, 'Monday')).equals('9:00 AM to 5:00 PM')
    expect(
      document
        .querySelector('[aria-label="55/80"]')!
        .getAttribute('aria-checked')
    ).equals('true')
  })

  it('queues the switch to the venue’s hours behind the week’s save, showing it from the press', async () => {
    const { client, held } = heldClient(
      owned({ windows: existing([SATURDAY]) })
    )
    const toast = toasts()
    await mount(
      <FieldScreen
        client={client}
        venueId="ven_demo"
        fieldId="fld_one"
        onNotice={toast.handleNotice}
      />
    )
    // The web's order: the press on the pill blurs the typed field first.
    await typeTime(FIELD, 'Saturday', 'ends', '4pm')
    await leaveWeek()
    await tapText('Venue hours')
    // Never two in flight: the switch waits for the week's save.
    const typed = existing([{ weekday: 6, start: '08:00', end: '16:00' }])
    expect(held.map(each => each.body)).deep.equals([{ windows: typed }])
    const pill = (label: string): string | null | undefined =>
      [...document.querySelectorAll('[role="tab"]')]
        .find(tab => tab.textContent === label)
        ?.getAttribute('aria-selected')
    const onVenueHours = (): void => {
      expect(pill('Venue hours')).equals('true')
      expect(weekProps(FIELD).readOnly).equals(true)
      expect(dayHours(FIELD, 'Saturday')).equals('8:00 AM to 6:00 PM')
    }
    onVenueHours()
    // The switch writes the field's windows: the week reads its save.
    expect(weekProps(FIELD).saving).equals(true)
    await held[0].answer(owned({ windows: typed }))
    onVenueHours()
    expect(held.map(each => each.body)).deep.equals([
      { windows: typed },
      { windows: null }
    ])
    await held[1].answer(owned({ windows: null }))
    expect(toast.shown.at(-1)).equals('This field now uses the venue’s hours.')
    onVenueHours()
    expect(weekProps(FIELD).saving).equals(false)
    // A save its week asks now, on the venue's hours, sends nothing.
    await act(async () => {
      weekProps(FIELD).onChange([])
    })
    await settle(0)
    expect(held).length(2)
  })

  it('drops the week’s burst when the field switches to the venue’s hours with the field focused', async () => {
    const { client, held } = heldClient(
      owned({ windows: existing([SATURDAY]) })
    )
    await mount(
      <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
    )
    // A phone's order: the press leaves the typed field focused.
    await typeTime(FIELD, 'Saturday', 'ends', '4pm')
    await tapText('Venue hours')
    expect(weekProps(FIELD).readOnly).equals(true)
    await leaveWeek()
    await unmount()
    expect(held.map(each => each.body)).deep.equals([{ windows: null }])
  })

  it('keeps Main field’s name until a claim on its venue counts', async () => {
    const note = 'This field can be renamed once the venue is claimed.'
    const nameInput = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Field name"]'
      )!
    const unclaimed = owned({ name: MAIN_FIELD, sizes: [] })
    await mount(
      <FieldScreen
        client={fakeClient(unclaimed).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    // Shown, but drawn read-only with no clear button, and the note says why.
    expect(nameInput().value).equals(MAIN_FIELD)
    expect(nameInput().readOnly).equals(true)
    expect(hasLabel('Clear Field name')).equals(false)
    expect(text()).includes(note)
    expect(getComputedStyle(lineOf(note)).fontSize).equals('13px')
    expect(before(nameInput(), lineOf(note))).equals(true)
    expect(find('Save name')).equals(undefined)
    // Its sizes are edited as any field's are.
    expect(locked('55/80')).equals(false)
    await unmount()
    const claimed = owned({ name: MAIN_FIELD, sizes: [] })
    claimed.owners = [
      { claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }
    ]
    const record = fakeClient(claimed)
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    expect(nameInput().readOnly).equals(false)
    expect(text()).not.includes(note)
    expect(find('Save name')).equals(undefined)
    await fill('Field name', 'North Diamond')
    await press('Save name')
    await settle()
    expect(record.updates).deep.equals([{ name: 'North Diamond' }])
  })

  it('keeps Save name in view and busy until its own change answers, and shows it again when refused', async () => {
    const { client, held } = heldClient(owned())
    const toast = toasts()
    await mount(
      <FieldScreen
        client={client}
        venueId="ven_demo"
        fieldId="fld_one"
        onNotice={toast.handleNotice}
      />
    )
    await fill('Field name', 'North Diamond')
    await press('Save name')
    // The field reads its new name, and the button stays, busy.
    expect(held.map(each => each.body)).deep.equals([{ name: 'North Diamond' }])
    expect(text()).includes('North Diamond')
    expect(busyButtons()).length(1)
    await held[0].answer(owned({ name: 'North Diamond' }))
    expect(busyButtons()).length(0)
    expect(find('Save name')).equals(undefined)
    expect(toast.shown).deep.equals(['Name saved.'])
    await fill('Field name', 'South Diamond')
    await press('Save name')
    expect(text()).includes('South Diamond')
    await held[1].answer(new Error('Name taken'))
    // The failure stays on the page, and no notice goes with it.
    expect(text()).includes('Name taken')
    expect(toast.shown).length(1)
    expect(text()).not.includes('South Diamond')
    expect(find('Save name')).not.equals(undefined)
  })

  it('orders the league’s week and blackout saves, each the whole record built from the last answer', async () => {
    const record = fakeClient(venueDetail({ fields: [venueField()] }))
    record.client.group = async () => leagueDetail(true)
    record.client.copyLeagueFieldHours = async () =>
      keeps({
        fieldId: 'fld_one',
        windows: existing([SATURDAY]),
        blackouts: [],
        timedBlackouts: []
      })
    const held: Array<
      Held<Omit<LeagueFieldWindows, 'fieldId'>, LeagueFieldWindows>
    > = []
    record.client.saveLeagueFieldHours = async (_leagueId, fieldId, body) =>
      await hold(held, sent(body))
    const answer = async (index: number): Promise<void> => {
      await held[index].answer({ fieldId: 'fld_one', ...held[index].body })
    }
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    await typeTime(LEAGUE, 'Saturday', 'ends', '4pm')
    await leaveWeek()
    const typed = existing([{ weekday: 6, start: '08:00', end: '16:00' }])
    expect(weekProps(LEAGUE).saving).equals(true)
    // A blackout day added while the week's save is in flight waits for it.
    expect(locked('Use league hours')).equals(false)
    // The league's pill, the page's last: the field's own is locked.
    await tapText('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-10')
    expect(held.map(each => each.body)).deep.equals([
      { windows: typed, blackouts: [], timedBlackouts: [] }
    ])
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(true)
    await answer(0)
    expect(held[1].body).deep.equals({
      windows: typed,
      blackouts: ['2027-03-10'],
      timedBlackouts: []
    })
    // Only the blackout's save is left: the week reads nothing in flight.
    expect(weekProps(LEAGUE).saving).equals(false)
    await answer(1)
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(true)
    expect(dayHours(LEAGUE, 'Saturday')).equals('8:00 AM to 4:00 PM')
    // The reverse: a blackout save in flight, then the week's.
    await press('Remove blackout Wednesday, March 10, 2027')
    await typeTime(LEAGUE, 'Saturday', 'ends', '5pm')
    await leaveWeek()
    expect(held).length(3)
    await answer(2)
    expect(held[3].body).deep.equals({
      windows: existing([{ weekday: 6, start: '08:00', end: '17:00' }]),
      blackouts: [],
      timedBlackouts: []
    })
    await answer(3)
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(false)
    expect(dayHours(LEAGUE, 'Saturday')).equals('8:00 AM to 5:00 PM')
    expect(record.updates).deep.equals([])
  })

  it('passes both weeks the screen’s scroll', async () => {
    const record = fakeClient(owned({ windows: existing([SATURDAY]) }))
    record.client.group = async () => leagueDetail(true)
    record.client.copyLeagueFieldHours = async () =>
      keeps({
        fieldId: 'fld_one',
        windows: existing([SATURDAY]),
        blackouts: [],
        timedBlackouts: []
      })
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    for (const week of [FIELD, LEAGUE])
      expect(await keyboardScrolls(week)).deep.equals([
        [weekField(week, 'Monday', 'starts'), 16, true]
      ])
  })

  it('draws neither week again as the field’s name is typed', async () => {
    const record = fakeClient(owned({ windows: existing([SATURDAY]) }))
    record.client.group = async () => leagueDetail(true)
    record.client.copyLeagueFieldHours = async () =>
      keeps({
        fieldId: 'fld_one',
        windows: existing([SATURDAY]),
        blackouts: [],
        timedBlackouts: []
      })
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    const field = weekProps(FIELD)
    const league = weekProps(LEAGUE)
    await fill('Field name', 'North')
    await fill('Field name', 'North Diamond')
    // Each week kept the props it last drew with: neither drew again.
    expect(weekProps(FIELD)).equals(field)
    expect(weekProps(LEAGUE)).equals(league)
  })

  it('saves a burst pending as the screen goes, in the field’s week and the league’s', async () => {
    const record = fakeClient(owned({ windows: existing([SATURDAY]) }))
    record.client.group = async () => leagueDetail(true)
    record.client.copyLeagueFieldHours = async () =>
      keeps({
        fieldId: 'fld_one',
        windows: existing([SATURDAY]),
        blackouts: [],
        timedBlackouts: []
      })
    const league: Array<Omit<LeagueFieldWindows, 'fieldId'>> = []
    record.client.saveLeagueFieldHours = async (_leagueId, fieldId, body) => {
      league.push(sent(body))
      return { fieldId, ...body }
    }
    const show = async (): Promise<void> => {
      await mount(
        <FieldScreen
          client={record.client}
          venueId="ven_demo"
          fieldId="fld_one"
          leagueId="lea_a"
        />
      )
    }
    const typed = existing([{ weekday: 6, start: '08:00', end: '16:00' }])
    // A typed time, its field still focused.
    await show()
    await typeTime(FIELD, 'Saturday', 'ends', '4pm')
    await unmount()
    await show()
    await typeTime(LEAGUE, 'Saturday', 'ends', '4pm')
    await unmount()
    // A day turned off, within the idle.
    await show()
    await toggleDay(FIELD, 'Saturday')
    await unmount()
    await show()
    await toggleDay(LEAGUE, 'Saturday')
    await unmount()
    await settle(0)
    expect(record.updates).deep.equals([
      { windows: typed },
      { windows: existing([]) }
    ])
    expect(league).deep.equals([
      { windows: typed, blackouts: [], timedBlackouts: [] },
      { windows: existing([]), blackouts: [], timedBlackouts: [] }
    ])
  })

  it('keeps Tab’s focus on the day’s end as the page scrolls it into view, and saves once the week is left', async () => {
    const allDay = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
      weekday,
      start: '00:00',
      end: '24:00'
    }))
    const record = fakeClient(owned({ windows: existing(allDay) }))
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    await typeTime(FIELD, 'Monday', 'starts', '4')
    expect(await pressTab()).equals(true)
    // The end sits below a desk's fold: the browser scrolls the page to it.
    await scrollPage(FIELD)
    const end = weekField(FIELD, 'Monday', 'ends')
    expect(document.activeElement).equals(end)
    expect([end.selectionStart, end.selectionEnd]).deep.equals([
      0,
      end.value.length
    ])
    expect(dayHours(FIELD, 'Monday')).equals('4:00 AM to 12:00 AM')
    // Still in the week: its burst waits.
    expect(record.updates).deep.equals([])
    await leaveWeek()
    expect(record.updates).deep.equals([
      {
        windows: existing(
          allDay.map(day =>
            day.weekday === 1 ? { ...day, start: '04:00' } : day
          )
        )
      }
    ])
  })

  it('drops the league week’s burst when Use league hours is turned off', async () => {
    const record = fakeClient(owned())
    record.client.group = async () => leagueDetail(true)
    record.client.copyLeagueFieldHours = async () =>
      keeps({
        fieldId: 'fld_one',
        windows: existing([SATURDAY]),
        blackouts: [],
        timedBlackouts: []
      })
    const league: Array<Omit<LeagueFieldWindows, 'fieldId'>> = []
    record.client.saveLeagueFieldHours = async (_leagueId, fieldId, body) => {
      league.push(sent(body))
      return { fieldId, ...body }
    }
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    await typeTime(LEAGUE, 'Saturday', 'ends', '4pm')
    await tapLabel('Use league hours')
    await settle(0)
    expect(league).deep.equals([
      { windows: null, blackouts: [], timedBlackouts: [] }
    ])
    expect(dayOn(FIELD, 'Saturday')).equals(true)
  })

  it('numbers an owner’s four steps, its dates, their choice and its hours under Step 3', async () => {
    await mount(
      <FieldScreen
        client={fakeClient(owned()).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    expect(sectionHeaders()).deep.equals(STEPS)
    // One header for each date step, and no Availability over them.
    for (const gone of [
      'Availability',
      'AVAILABILITY',
      'Time Windows',
      'Blackout days'
    ])
      expect(showsLine(gone), gone).equals(false)
    // The name editor, with no header, above the steps.
    const name = document.querySelector('input[aria-label="Field name"]')!
    expect(before(name, lineOf(STEPS[0]))).equals(true)
    const venueHours = [...document.querySelectorAll('[role="tab"]')].find(
      tab => tab.textContent === 'Venue hours'
    )!
    const inOrder = [
      lineOf(STEPS[2]),
      find('Dates: Open all year')!,
      lineOf('Dates do not repeat: set them again each year.'),
      venueHours,
      weekField(FIELD, 'Monday', 'starts'),
      lineOf(STEPS[3]),
      // The venue's blackouts first, then the field's own.
      lineOf('The venue is also closed on these days:'),
      lineOf('This field’s own blackout days:'),
      find('Add blackout dates')!
    ]
    inOrder.slice(1).forEach((node, index) => {
      expect(before(inOrder[index], node), String(index)).equals(true)
    })
  })

  it('shows a pending first claimant its sections editable and unnumbered, and anyone else read-only', async () => {
    const claimant = owned()
    claimant.rights = { ...claimant.rights, owns: false }
    await mount(
      <FieldScreen
        client={fakeClient(claimant).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    expect(sectionHeaders()).deep.equals(SECTIONS)
    expect(hasLabel('Field name')).equals(true)
    expect(locked('55/80')).equals(false)
    expect(locked('Dates: Open all year')).equals(false)
    expect(locked('Add Field 1 photo')).equals(false)
    await unmount()
    await mount(
      <FieldScreen
        client={fakeClient(venueDetail({ fields: [venueField()] })).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    expect(sectionHeaders()).deep.equals(SECTIONS)
    expect(hasLabel('Field name')).equals(false)
    expect(locked('55/80')).equals(true)
    expect(locked('Dates: Open all year')).equals(true)
    expect(hasLabel('Add Field 1 photo')).equals(false)
    expect(
      document.querySelector('[data-testid="place-photo-empty"]')
    ).not.equals(null)
  })

  it('heads its league’s hours and blackouts as written, unnumbered, after its steps', async () => {
    const record = fakeClient(owned())
    record.client.group = async () => leagueDetail(true)
    record.client.copyLeagueFieldHours = async () =>
      keeps({
        fieldId: 'fld_one',
        windows: null,
        blackouts: [],
        timedBlackouts: []
      })
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    expect(sectionHeaders()).deep.equals([
      ...STEPS,
      'Demo League hours',
      'League blackout dates'
    ])
    expect(showsLine('League blackout days')).equals(false)
    expect(text()).includes('No blackout days for this league.')
  })

  it('changes its photo in place for an owner, with no button on its hero', async () => {
    const photoUrl = 'https://images.example.test/field-640.png'
    const record = fakeClient(owned({ photoUrl }))
    // Each press's pick, in turn: refused, unreadable, cancelled, then one.
    const picks: Array<
      () => Promise<{
        contentType: string
        base64: string
      } | null>
    > = [
      async () => {
        throw new Error('Photos are not allowed.')
      },
      async () => {
        // A picker that fails without an Error.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'denied'
      },
      async () => null,
      async () => ({ contentType: 'image/png', base64: 'AAAA' })
    ]
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        pickPhoto={async () => await picks.shift()!()}
      />
    )
    expect(
      [...document.querySelectorAll('[role="button"]')].filter(node =>
        ['Add photo', 'Change photo'].includes(node.textContent ?? '')
      )
    ).deep.equals([])
    await press('Change Field 1 photo')
    await settle(0)
    expect(text()).includes('Photos are not allowed.')
    await press('Change Field 1 photo')
    await settle(0)
    expect(text()).includes('That photo could not be read.')
    await press('Change Field 1 photo')
    await settle(0)
    expect(record.updates).deep.equals([])
    await press('Change Field 1 photo')
    await settle()
    expect(record.updates).deep.equals([
      { photo: { contentType: 'image/png', base64: 'AAAA' } }
    ])
  })

  it('keeps its size rows and Dates row readable on a dark card, and its Dates calendar in the screen’s own colours', async () => {
    const record = fakeClient(owned(), changes =>
      owned({ startsOn: changes.startsOn, endsOn: changes.endsOn })
    )
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <FieldScreen
          client={record.client}
          venueId="ven_demo"
          fieldId="fld_one"
        />
      </ScopedThemeProvider>
    )
    // The card's own dark text, not the screen's light text on a light card.
    for (const size of ['T-ball', '55/80'])
      expect(lineColor(size), size).equals('rgb(31, 36, 24)')
    const sizes = document.querySelector(
      '[role="checkbox"][aria-label="55/80"]'
    )!
    expect(dividedRows(sizes)).equals(true)
    expect(sizes.parentElement!.querySelectorAll('[role="checkbox"]')).length(6)
    const dates = find('Dates: Open all year')!
    expect(lineColor('Dates', dates)).equals('rgb(31, 36, 24)')
    await press('Dates: Open all year')
    // The dialog's surface is the screen's, dark, so its text is light.
    const month = document.querySelector(
      '[aria-label="Next month"]'
    )!.previousElementSibling!
    expect(getComputedStyle(month).color).equals(rgb(tsDark.primaryTextColor))
    await chooseDateRange('2027-03-01', '2027-03-10')
    await settle()
    const chosen = `Dates: ${dateRangeText(
      { startsOn: '2027-03-01', endsOn: '2027-03-10' },
      'Open all year'
    )}`
    expect(find(chosen)).not.equals(undefined)
    await press(chosen)
    await press('Clear dates')
    await settle()
    expect(record.updates).deep.equals([
      { startsOn: '2027-03-01', endsOn: '2027-03-10' },
      { startsOn: null, endsOn: null }
    ])
    expect(find('Dates: Open all year')).not.equals(undefined)
  })
})

/** One league's use of the venue, as the venue answers it to its admin. */
const use = (league: 'a' | 'b', fieldIds: string[] = []): VenueUse => ({
  leagueId: `lea_${league}`,
  leagueName: `Demo League ${league.toUpperCase()}`,
  fieldIds
})

const SWITCH = 'Use this field for scheduling'

/** The switch named so: a checkbox on the web, its state its own. */
const switchOf = (label: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!

/** A use write's change: this one field turned on, or off. */
const turned = (
  fieldId: string,
  on: boolean
): { addedFieldIds: string[]; removedFieldIds: string[] } => ({
  addedFieldIds: on ? [fieldId] : [],
  removedFieldIds: on ? [] : [fieldId]
})

/**
 * A client whose venue loads at once, whose use writes and field saves wait
 * for the test, whose league hours are empty, and that records each league
 * read.
 */
function usingClient(venue: VenueDetail): {
  client: TeamStationClient
  writes: Array<Held<unknown[], VenueUse>>
  saves: Array<Held<Record<string, unknown>, VenueDetail>>
  groups: string[]
} {
  const writes: Array<Held<unknown[], VenueUse>> = []
  const saves: Array<Held<Record<string, unknown>, VenueDetail>> = []
  const groups: string[] = []
  const client = {
    venue: async () => venue,
    saveVenueUse: async (...args: unknown[]) => await hold(writes, args),
    updateField: async (
      _venueId: string,
      _fieldId: string,
      changes: Record<string, unknown>
    ) => await hold(saves, changes),
    group: async ({ id }: { id: string }) => {
      groups.push(id)
      return leagueDetail(true)
    },
    copyLeagueFieldHours: async (_leagueId: string, fieldId: string) =>
      keeps({ fieldId, windows: null, blackouts: [], timedBlackouts: [] })
  } as unknown as TeamStationClient
  return { client, writes, saves, groups }
}

describe('a league’s use of a field it does not own', () => {
  afterEach(unmount)
  const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]

  it('puts the use card after the hero, writes the league’s use of the field, and names its hours from the venue', async () => {
    const { client, writes, groups } = usingClient(
      venueDetail({ fields: two, uses: [use('a', ['fld_two'])] })
    )
    await mount(
      <FieldScreen
        client={client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    await settle()
    expect(switchOf(SWITCH).checked).equals(false)
    expect(before(lineOf('Example Park'), switchOf(SWITCH))).equals(true)
    expect(before(switchOf(SWITCH), lineOf('Where it is'))).equals(true)
    // Opened for a league, it shows that league's use alone.
    expect(hasLabel('League, Demo League A')).equals(false)
    // The league's hours follow the steps, named from the venue's use, with
    // no read of the league.
    expect(sectionHeaders()).deep.equals([
      ...SECTIONS,
      'Demo League A hours',
      'League blackout dates'
    ])
    expect(groups).deep.equals([])
    await press(SWITCH)
    expect(switchOf(SWITCH).checked).equals(true)
    expect(switchOf(SWITCH).disabled).equals(true)
    await writes[0].answer(use('a', ['fld_one', 'fld_two']))
    expect(switchOf(SWITCH).checked).equals(true)
    expect(switchOf(SWITCH).disabled).equals(false)
    // Off: each write names this field alone, so the venue's other field
    // stays as the league has it.
    await press(SWITCH)
    expect(writes.map(write => write.body)).deep.equals([
      ['lea_a', 'ven_demo', turned('fld_one', true)],
      ['lea_a', 'ven_demo', turned('fld_one', false)]
    ])
    await writes[1].answer(new Error('Only a league admin can do that.'))
    expect(switchOf(SWITCH).checked).equals(true)
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'Only a league admin can do that.'
    )
    // A refusal that says nothing reads as any failed save does.
    await press(SWITCH)
    await writes[2].answer(new Error(''))
    expect(switchOf(SWITCH).checked).equals(true)
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'That could not be saved. Try again.'
    )
  })

  it('shows its owner no switch, and reads the league that owns it as before', async () => {
    const { client, groups } = usingClient({ ...owned(), uses: [] })
    await mount(
      <FieldScreen
        client={client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    await settle()
    expect(hasLabel(SWITCH)).equals(false)
    expect(groups).deep.equals(['lea_a'])
    expect(sectionHeaders()).includes('Demo League hours')
  })

  it('picks the league, opened from none by an admin of two, and holds the row while the use saves', async () => {
    const { client, writes, groups } = usingClient(
      venueDetail({ fields: two, uses: [use('b', ['fld_one']), use('a')] })
    )
    await mount(
      <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
    )
    await settle()
    expect(before(find('League, Demo League A')!, switchOf(SWITCH))).equals(
      true
    )
    expect(switchOf(SWITCH).checked).equals(false)
    await press('League, Demo League A')
    await tapText('Demo League B')
    expect(switchOf(SWITCH).checked).equals(true)
    await press(SWITCH)
    expect(find('League, Demo League B')!.getAttribute('aria-disabled')).equals(
      'true'
    )
    await writes[0].answer(use('b'))
    expect(switchOf(SWITCH).checked).equals(false)
    expect(writes[0].body).deep.equals([
      'lea_b',
      'ven_demo',
      turned('fld_one', false)
    ])
    // With no league in its route, it shows no league's hours.
    expect(sectionHeaders()).deep.equals(SECTIONS)
    expect(groups).deep.equals([])
    await unmount()
    // An admin of one such league needs no row.
    const one = usingClient(venueDetail({ fields: two, uses: [use('a')] }))
    await mount(
      <FieldScreen client={one.client} venueId="ven_demo" fieldId="fld_two" />
    )
    await settle()
    expect(hasLabel('League, Demo League A')).equals(false)
    await press(SWITCH)
    expect(one.writes[0].body).deep.equals([
      'lea_a',
      'ven_demo',
      turned('fld_two', true)
    ])
  })

  it('keeps the use answered while a field save that read the old use is out, in either order', async () => {
    // A first claimant still waiting edits the field and uses it too.
    const start = venueDetail({
      fields: two,
      rights: { ...venueDetail().rights, canEdit: true },
      uses: [use('a')]
    })
    const sized = (): string | null =>
      document
        .querySelector('[aria-label="55/80"]')!
        .getAttribute('aria-checked')
    for (const useFirst of [true, false]) {
      const { client, writes, saves } = usingClient(start)
      await mount(
        <FieldScreen
          client={client}
          venueId="ven_demo"
          fieldId="fld_one"
          leagueId="lea_a"
        />
      )
      await settle()
      // The size's save goes, and reads the venue before the use is saved.
      await tapLabel('55/80')
      await press(SWITCH)
      const resized = venueField({ sizes: ['46/60', '50/70', '55/80'] })
      expect(saves.map(save => save.body)).deep.equals([
        { sizes: resized.sizes }
      ])
      expect(writes[0].body).deep.equals([
        'lea_a',
        'ven_demo',
        turned('fld_one', true)
      ])
      const saved = { ...start, fields: [resized, two[1]] }
      if (useFirst) {
        await writes[0].answer(use('a', ['fld_one']))
        expect(switchOf(SWITCH).checked).equals(true)
        await saves[0].answer(saved)
      } else {
        await saves[0].answer(saved)
        await writes[0].answer(use('a', ['fld_one']))
      }
      expect(switchOf(SWITCH).checked, `use first: ${useFirst}`).equals(true)
      expect(switchOf(SWITCH).disabled).equals(false)
      expect(sized()).equals('true')
      await unmount()
    }
  })
})

describe('a league’s times on a venue another league owns', () => {
  afterEach(async () => {
    await unmount()
  })
  const saturday: LeagueFieldWindows = {
    fieldId: 'fld_one',
    windows: existing([SATURDAY]),
    blackouts: [],
    timedBlackouts: []
  }
  /** The screen for an admin of the league, the copy route answering so. */
  async function open(
    answers: LeagueFieldHoursCopy[],
    refuseFirst = false
  ): Promise<{
    copies: () => number
    bodies: Array<Record<string, unknown>>
  }> {
    const record = fakeClient(owned())
    record.client.group = async () => leagueDetail(true)
    let copies = 0
    record.client.copyLeagueFieldHours = async (leagueId, fieldId) => {
      expect([leagueId, fieldId]).deep.equals(['lea_a', 'fld_one'])
      return answers[Math.min(copies++, answers.length - 1)]
    }
    const bodies: Array<Record<string, unknown>> = []
    record.client.saveLeagueFieldHours = async (_leagueId, fieldId, body) => {
      bodies.push(body)
      if (refuseFirst && bodies.length === 1)
        throw new HttpError(
          'conflict',
          'This league’s times for the field changed. Open them again.'
        )
      return { fieldId, ...body }
    }
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_a"
      />
    )
    return { copies: () => copies, bodies }
  }

  it('edits a copy of the owners’ times with no Use league hours, saying so in each save', async () => {
    const copied = { ...saturday, stored: true, usesFieldTimes: false }
    const screen = await open([copied, copied])
    expect(screen.copies()).equals(1)
    expect(hasLabel('Use league hours')).equals(false)
    expect(dayHours(LEAGUE, 'Saturday')).equals('8:00 AM to 6:00 PM')
    await closeDay(LEAGUE, 'Saturday')
    expect(screen.bodies).deep.equals([
      {
        windows: existing([]),
        blackouts: [],
        timedBlackouts: [],
        usesFieldTimes: false
      }
    ])
    // Its copy is stored once, on opening.
    expect(screen.copies()).equals(1)
  })

  it('reloads its times through the copy route when a save is refused because its role changed, and says why', async () => {
    const screen = await open(
      [
        keeps(saturday),
        {
          ...saturday,
          windows: existing([{ weekday: 6, start: '10:00', end: '12:00' }]),
          stored: false,
          usesFieldTimes: false
        }
      ],
      true
    )
    expect(hasLabel('Use league hours')).equals(true)
    await closeDay(LEAGUE, 'Saturday')
    await settle()
    expect(screen.bodies[0]).deep.includes({ usesFieldTimes: true })
    expect(screen.copies()).equals(2)
    expect(text()).includes(
      'The league’s times for this field changed. Check them and try again.'
    )
    expect(text()).not.includes('could not be saved')
    expect(hasLabel('Use league hours')).equals(false)
    expect(dayHours(LEAGUE, 'Saturday')).equals('10:00 AM to 12:00 PM')
    // Its next save says what it read this time.
    await closeDay(LEAGUE, 'Saturday')
    await settle()
    expect(screen.bodies.at(-1)).deep.includes({ usesFieldTimes: false })
    expect(text()).not.includes('Check them and try again')
  })

  it('leaves Use league hours off for a league that keeps the field’s times with no windows of its own', async () => {
    await open([keeps({ ...saturday, windows: null })])
    expect(
      document
        .querySelector('[aria-label="Use league hours"]')!
        .getAttribute('aria-checked')
    ).equals('false')
    expect(hasLabel('League hours from Existing hours')).equals(false)
  })
})
