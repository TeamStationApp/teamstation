import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import type {
  LeagueTimes,
  LeagueTimesLeague
} from '../../common/leagueTimesSummary'
import { asGroupDetail } from '../../common/publicGroups'
import {
  MAIN_FIELD,
  type VenueDetail,
  type VenueUse
} from '../../common/venues'
import { propsOf } from '../../test/fiberProps'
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
  errorComesAndGoes,
  loadErrorGoesWithRetry,
  stackAround,
  visibleOf
} from '../../test/revealDom'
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
import { DateRangeDialog, dateRangeText } from '../components/DateRangeRow'
import { CarriedFade } from '../components/Moved'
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

/** The header of every league's times, the screen's last section. */
const LIST = 'League time windows'

/** The field's league times as the list reads them: no league's, unless given. */
const times = (overrides: Partial<LeagueTimes> = {}): LeagueTimes => ({
  fieldName: 'Field 1',
  venueName: 'Example Park',
  byVenue: false,
  fieldWindows: [],
  leagues: [],
  viewerLeagues: [],
  ...overrides
})

/** One league's row in the list: its own blackouts, on the field's windows. */
const leagueRow = (
  overrides: Partial<LeagueTimesLeague> = {}
): LeagueTimesLeague => ({
  leagueId: 'lea_b',
  name: 'Demo League B',
  imageUrl: null,
  owner: false,
  canEdit: false,
  windows: null,
  blackouts: ['2027-04-17'],
  timedBlackouts: [],
  ...overrides
})

function fakeClient(
  venue: VenueDetail | Error,
  after: (changes: Record<string, unknown>) => VenueDetail | Error = () => venue
): {
  client: TeamStationClient
  updates: Array<Record<string, unknown>>
  reads: number
  /** Each read of the league times, as the list asked it. */
  leagueReads: Array<[string, string, string | undefined]>
} {
  const record = {
    updates: [] as Array<Record<string, unknown>>,
    reads: 0,
    leagueReads: [] as Array<[string, string, string | undefined]>,
    client: undefined as unknown as TeamStationClient
  }
  record.client = {
    venue: async () => {
      record.reads++
      if (venue instanceof Error && record.reads === 1) throw venue
      return venue instanceof Error ? venueDetail() : venue
    },
    leagueTimes: async (
      venueId: string,
      fieldId: string,
      leagueId?: string
    ) => {
      record.leagueReads.push([venueId, fieldId, leagueId])
      return times()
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
    leagueTimes: async () => times(),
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

/** The field's own week. */
const FIELD = 'Field hours from Existing hours'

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
    participatingDivisions: [],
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

  it('says no more why it could not load once Retry has loaded it', async () => {
    const { client } = heldClient(owned())
    const load = client.venue.bind(client)
    let reads = 0
    client.venue = async id => {
      if (reads++ === 0) throw new Error('down')
      return await load(id)
    }
    await loadErrorGoesWithRetry(async () => {
      await mount(
        <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
      )
    })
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

  it('fades its dates’ calendar out after a Cancel and after a choice', async () => {
    const record = fakeClient(owned())
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    for (const leave of [
      async () => {
        await press('Cancel')
      },
      async () => {
        await chooseDateRange('2027-03-01', '2027-03-20')
      }
    ]) {
      await press('Dates: Open all year')
      expect(visibleOf(DateRangeDialog)).deep.equals([true])
      await leave()
      expect(visibleOf(DateRangeDialog)).deep.equals([false])
    }
    await settle()
    expect(record.updates).length(1)
    expect(record.updates[0]).deep.include({
      startsOn: '2027-03-01',
      endsOn: '2027-03-20'
    })
  })

  it('lets a venue editor opened for a league edit the field, saying nothing is dimmed', async () => {
    await mount(
      <FieldScreen
        client={fakeClient(owned()).client}
        venueId="ven_demo"
        fieldId="fld_one"
        leagueId="lea_b"
      />
    )
    expect(hasLabel('Field name')).equals(true)
    // Its owner is told nothing is dimmed.
    expect(text()).not.includes('Only the venue’s owners')
  })

  it('reads no date windows as open on the field, in its blackout step’s empty style', async () => {
    const open = 'No date windows: open every day, all day.'
    const show = async (
      field: Parameters<typeof venueField>[0]
    ): Promise<void> => {
      await mount(
        <FieldScreen
          client={
            fakeClient(
              venueDetail({
                defaultWindows: [],
                defaultHours: [],
                fields: [venueField(field)]
              })
            ).client
          }
          venueId="ven_demo"
          fieldId="fld_one"
        />
      )
    }
    // On the venue's hours, of a venue with no date windows.
    await show({})
    expect(showsLine(open)).equals(true)
    // In the blackout step's empty style beneath it.
    const drawn = getComputedStyle(lineOf(open))
    const beneath = getComputedStyle(lineOf('No blackout days for this field.'))
    for (const property of ['fontFamily', 'fontSize', 'color'] as const)
      expect(drawn[property], property).equals(beneath[property])
    await unmount()
    // A field's own empty list is open too.
    await show({ windows: [] })
    expect(showsLine(open)).equals(true)
    await unmount()
    // A field with windows is open in them alone.
    await show({ windows: existing([SATURDAY]) })
    expect(showsLine(open)).equals(false)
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

  it('spaces its sections evenly, none for a league list that draws nothing, and brings and takes a refused save’s error', async () => {
    const venue = owned({ blackouts: ['2027-04-04'] })
    const { client, held } = heldClient(venue)
    const open = async (): Promise<void> => {
      await mount(
        <FieldScreen
          client={client}
          venueId="ven_demo"
          fieldId="fld_one"
          signedIn={false}
        />
      )
    }
    await open()
    expect(text()).not.includes(LIST)
    const page = stackAround(find('Add blackout dates')!)
    expect(getComputedStyle(page).paddingBottom).equals('96px')
    for (const section of page.children)
      expect(section.innerHTML).not.equals('')
    expect(page.lastElementChild!.contains(find('Add blackout dates')!)).equals(
      true
    )
    const remove = async (answer: VenueDetail | Error): Promise<void> => {
      await press('Remove blackout Sunday, April 4, 2027')
      await held.at(-1)!.answer(answer)
    }
    await errorComesAndGoes(
      'Save refused',
      open,
      async () => {
        await remove(new Error('Save refused'))
      },
      async () => {
        await remove(owned({ blackouts: [] }))
      }
    )
  })

  it('cross-fades its date controls as it takes the venue’s hours and its own', async () => {
    const { client } = heldClient(owned({ windows: existing([SATURDAY]) }))
    await mount(
      <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
    )
    const fades = (): string[] =>
      propsOf<{ id: string }>(CarriedFade)
        .map(({ id }) => id)
        .filter(id => id === 'locked' || id === 'live')
    const live = fades()
    expect(live.slice(0, 3)).deep.equals(['live', 'live', 'live'])
    await tapText('Venue hours')
    expect(locked('Add date window')).equals(true)
    expect(fades().slice(0, 3)).deep.equals(['locked', 'locked', 'locked'])
    await tapText('Its own hours')
    expect(locked('Add date window')).equals(false)
    expect(fades()).deep.equals(live)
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

  it('passes its week the screen’s scroll', async () => {
    await mount(
      <FieldScreen
        client={fakeClient(owned({ windows: existing([SATURDAY]) })).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    expect(await keyboardScrolls(FIELD)).deep.equals([
      [weekField(FIELD, 'Monday', 'starts'), 16, true]
    ])
  })

  it('draws its week no more as the field’s name is typed', async () => {
    await mount(
      <FieldScreen
        client={fakeClient(owned({ windows: existing([SATURDAY]) })).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    const field = weekProps(FIELD)
    await fill('Field name', 'North')
    await fill('Field name', 'North Diamond')
    // The week kept the props it last drew with: it did not draw again.
    expect(weekProps(FIELD)).equals(field)
  })

  it('saves its week’s burst pending as the screen goes, typed or toggled', async () => {
    const record = fakeClient(owned({ windows: existing([SATURDAY]) }))
    const show = async (): Promise<void> => {
      await mount(
        <FieldScreen
          client={record.client}
          venueId="ven_demo"
          fieldId="fld_one"
        />
      )
    }
    // A typed time, its field still focused.
    await show()
    await typeTime(FIELD, 'Saturday', 'ends', '4pm')
    await unmount()
    // A day turned off, within the idle.
    await show()
    await toggleDay(FIELD, 'Saturday')
    await unmount()
    await settle(0)
    expect(record.updates).deep.equals([
      { windows: existing([{ weekday: 6, start: '08:00', end: '16:00' }]) },
      { windows: existing([]) }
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

  it('numbers an owner’s four steps, its dates, their choice and its hours under Step 3', async () => {
    await mount(
      <FieldScreen
        client={fakeClient(owned()).client}
        venueId="ven_demo"
        fieldId="fld_one"
      />
    )
    // Every league's times follow them, unnumbered.
    expect(sectionHeaders()).deep.equals([...STEPS, LIST])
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
    expect(sectionHeaders()).deep.equals([...SECTIONS, LIST])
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
    expect(sectionHeaders()).deep.equals([...SECTIONS, LIST])
    expect(hasLabel('Field name')).equals(false)
    expect(locked('55/80')).equals(true)
    expect(locked('Dates: Open all year')).equals(true)
    expect(hasLabel('Add Field 1 photo')).equals(false)
    expect(
      document.querySelector('[data-testid="place-photo-empty"]')
    ).not.equals(null)
  })

  it('shows no league’s hours or blackouts, opened for a league or not, and lists every league’s times last', async () => {
    const row = 'Demo League B, The field’s date windows'
    for (const leagueId of [undefined, 'lea_a']) {
      const record = fakeClient(owned())
      record.client.leagueTimes = async (venueId, fieldId, asked) => {
        record.leagueReads.push([venueId, fieldId, asked])
        return times({ leagues: [leagueRow()] })
      }
      // The league's own times are read on its own screen, not here.
      const leagueCalls: string[] = []
      record.client.group = async () => {
        leagueCalls.push('group')
        return leagueDetail(true)
      }
      record.client.copyLeagueFieldHours = async () => {
        leagueCalls.push('copyLeagueFieldHours')
        throw new Error('Not on the field screen')
      }
      record.client.leagueFieldHours = async () => {
        leagueCalls.push('leagueFieldHours')
        throw new Error('Not on the field screen')
      }
      await mount(
        <FieldScreen
          client={record.client}
          venueId="ven_demo"
          fieldId="fld_one"
          leagueId={leagueId}
        />
      )
      // The field's steps, then the list's header as written, unnumbered.
      expect(sectionHeaders(), leagueId).deep.equals([...STEPS, LIST])
      expect(showsLine(LIST.toUpperCase())).equals(false)
      for (const gone of [
        'Demo League hours',
        'Demo League A hours',
        'League blackout dates',
        'Use league hours',
        'No blackout days for this league.'
      ])
        expect(text(), gone).not.includes(gone)
      expect(hasLabel('Use league hours')).equals(false)
      expect(document.querySelector('[aria-label^="League hours"]')).equals(
        null
      )
      expect(leagueCalls).deep.equals([])
      // The field's times, not one league's.
      expect(record.leagueReads).deep.equals([
        ['ven_demo', 'fld_one', undefined]
      ])
      // Last on the page: after the field's blackouts, its row the last control.
      expect(before(find('Add blackout dates')!, lineOf(LIST))).equals(true)
      expect(before(lineOf(LIST), find(row)!)).equals(true)
      const controls = [
        ...document.querySelectorAll('[role="button"], [role="switch"]')
      ]
      expect(controls.at(-1)?.getAttribute('aria-label')).equals(row)
      await unmount()
    }
  })

  it('opens a league’s own times from its row, and from Add for the viewer’s league with none', async () => {
    const record = fakeClient(venueDetail({ fields: [venueField()] }))
    record.client.leagueTimes = async () =>
      times({
        leagues: [
          leagueRow({ leagueId: 'lea_c', name: 'Demo League C', owner: true }),
          leagueRow()
        ],
        viewerLeagues: [
          { leagueId: 'lea_a', name: 'Demo League A', owner: false }
        ]
      })
    const opened: string[] = []
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        onOpenLeagueTimes={leagueId => {
          opened.push(leagueId)
        }}
      />
    )
    await press('Demo League B, The field’s date windows')
    expect(opened).deep.equals(['lea_b'])
    await press('Demo League C, Owner, The field’s date windows')
    await press('Add time windows for Demo League A')
    expect(opened).deep.equals(['lea_b', 'lea_c', 'lea_a'])
  })

  it('reads and lists no league’s times signed out', async () => {
    const record = fakeClient(venueDetail({ fields: [venueField()] }))
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        signedIn={false}
      />
    )
    expect(sectionHeaders()).deep.equals(SECTIONS)
    expect(text()).not.includes(LIST)
    expect(record.leagueReads).deep.equals([])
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
 * for the test, whose field no league has set times for, and that records
 * each league read.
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
    leagueTimes: async () => times()
  } as unknown as TeamStationClient
  return { client, writes, saves, groups }
}

describe('a league’s use of a field it does not own', () => {
  afterEach(unmount)
  const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]

  it('puts the use card after the hero, writes the league’s use of the field, and reads no league', async () => {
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
    // The steps, then every league's times: no hours of the league's own,
    // and no read of the league.
    expect(sectionHeaders()).deep.equals([...SECTIONS, LIST])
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

  it('shows its owner no switch, and reads no league', async () => {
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
    expect(groups).deep.equals([])
    expect(sectionHeaders()).deep.equals([...STEPS, LIST])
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
    // Its steps, then every league's times, with no read of a league.
    expect(sectionHeaders()).deep.equals([...SECTIONS, LIST])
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
