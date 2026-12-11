import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { LeagueFieldWindows } from '../../common/leagueFieldWindows'
import { asGroupDetail } from '../../common/publicGroups'
import type { VenueDetail } from '../../common/venues'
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
  chooseDateRange,
  hasLabel,
  pinMapDrawn,
  tapLabel,
  tapText,
  venueDetail,
  venueField
} from '../../test/venueDom'
import { datesLabel, FieldScreen } from './FieldScreen'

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

/** Opens a day's hours in a week and sets it open or closed. */
async function setDay(row: string, choice: 'Open' | 'Closed'): Promise<void> {
  await tapLabel(row)
  await tapText(choice)
  await tapText('Done')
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
      claimLeagues: [],
      canClaim: false,
      canRequest: false,
      claimBlocked: null,
      leaveClaimIds: [],
      canRemoveOwners: false,
      decidableClaimIds: []
    }
  })

describe('the field screen', () => {
  afterEach(unmount)

  it('reads its dates plainly', () => {
    expect(datesLabel({ startsOn: null, endsOn: null })).equals('Open all year')
    expect(datesLabel({ startsOn: '2026-10-01', endsOn: '2027-09-30' })).equals(
      'Oct 1, 2026 – Sep 30, 2027'
    )
  })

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
    expect(hasLabel('Add photo')).equals(false)
    expect(hasLabel('Add blackout dates')).equals(false)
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
    record.client.leagueFieldHours = async (leagueId, fieldId) => {
      expect([leagueId, fieldId]).deep.equals(['lea_a', 'fld_one'])
      if (++attempts === 1) throw new Error('offline')
      return overrides
    }
    const writes: Array<Omit<LeagueFieldWindows, 'fieldId'>> = []
    record.client.saveLeagueFieldHours = async (leagueId, fieldId, changes) => {
      expect([leagueId, fieldId]).deep.equals(['lea_a', 'fld_one'])
      writes.push(changes)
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
    expect(text()).includes('DEMO LEAGUE HOURS')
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
    await tapLabel(
      'League hours from Existing hours: Saturday, 8:00 AM – 6:00 PM'
    )
    await tapText('Closed')
    await tapText('Done')
    await settle()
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
    await mount(
      <FieldScreen
        client={record.client}
        venueId="ven_demo"
        fieldId="fld_one"
        pickPhoto={async () => ({ contentType: 'image/png', base64: 'AAAA' })}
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
    await press('Add photo')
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
    expect(text()).includes('Pin saved.')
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
    // The venue's blackouts read as ranges, with no Remove.
    expect(text()).includes('The venue is also closed on these days:')
    expect(text()).includes('Jul 4 – Jul 5 · 2 days')
    expect(
      hasLabel('Remove blackout Sunday, July 4, 2027 – Monday, July 5, 2027')
    ).equals(false)
    await press('Dates: Open all year')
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
    await press('Open all year')
    await settle()
    // Its own hours, starting from the venue's.
    await tapText('Its own hours')
    await settle()
    await press('Field hours from Existing hours: Saturday, 8:00 AM – 6:00 PM')
    await tapLabel('Closes 6:00 PM')
    await tapLabel('Hour 10')
    await tapText('Use time')
    await tapText('Done')
    await settle()
    // A closed day turned open starts at 9:00 AM to 5:00 PM.
    await press('Field hours from Existing hours: Monday, Closed')
    await tapText('Open')
    expect(hasLabel('Opens 9:00 AM')).equals(true)
    await tapText('Done')
    await settle()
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
              { weekday: 1, start: '09:00', end: '17:00' },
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
    const saturday =
      'Field hours from Existing hours: Saturday, 8:00 AM – 6:00 PM'
    const checkLocked = (): void => {
      expect(locked(saturday)).equals(true)
      expect(locked('Remove Field hours from Existing hours')).equals(true)
      expect(locked('Add another time window')).equals(true)
      expect(
        hasLabel('Change the start of Field hours from Existing hours')
      ).equals(false)
      expect(
        hasLabel('Change the end of Field hours from Existing hours')
      ).equals(false)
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
    await setDay(saturday, 'Closed')
    expect(held).length(1)
    const closed = 'Field hours from Existing hours: Saturday, Closed'
    expect(locked(closed)).equals(false)
    expect(locked('Remove Field hours from Existing hours')).equals(false)
    expect(
      hasLabel('Change the start of Field hours from Existing hours')
    ).equals(true)
    expect(locked('Add photo')).equals(false)
    expect(locked('55/80')).equals(false)
    await held[0].answer(owned({ windows: existing([]) }))
  })

  it('sends one field save at a time, joining the hours and a size asked meanwhile, and ends on both', async () => {
    const { client, held } = heldClient(
      owned({ windows: existing([SATURDAY]) })
    )
    await mount(
      <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
    )
    await setDay(
      'Field hours from Existing hours: Saturday, 8:00 AM – 6:00 PM',
      'Closed'
    )
    await setDay('Field hours from Existing hours: Monday, Closed', 'Open')
    await setDay('Field hours from Existing hours: Tuesday, Closed', 'Open')
    await tapLabel('55/80')
    // One request in flight, and every change shown from its press.
    expect(held.map(each => each.body)).deep.equals([{ windows: existing([]) }])
    expect(
      hasLabel('Field hours from Existing hours: Tuesday, 9:00 AM – 5:00 PM')
    ).equals(true)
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
    expect(text()).includes('Sizes saved.')
    expect(
      hasLabel('Field hours from Existing hours: Monday, 9:00 AM – 5:00 PM')
    ).equals(true)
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
    await mount(
      <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
    )
    await setDay(
      'Field hours from Existing hours: Saturday, 8:00 AM – 6:00 PM',
      'Closed'
    )
    await tapText('Venue hours')
    // Never two in flight: the switch waits for the week's save.
    expect(held.map(each => each.body)).deep.equals([{ windows: existing([]) }])
    const venueHours =
      'Field hours from Existing hours: Saturday, 8:00 AM – 6:00 PM'
    const pill = (label: string): string | null | undefined =>
      [...document.querySelectorAll('[role="tab"]')]
        .find(tab => tab.textContent === label)
        ?.getAttribute('aria-selected')
    expect(pill('Venue hours')).equals('true')
    expect(locked(venueHours)).equals(true)
    await held[0].answer(owned({ windows: existing([]) }))
    expect(locked(venueHours)).equals(true)
    expect(held.map(each => each.body)).deep.equals([
      { windows: existing([]) },
      { windows: null }
    ])
    await held[1].answer(owned({ windows: null }))
    expect(text()).includes('This field now uses the venue’s hours.')
    expect(pill('Venue hours')).equals('true')
    expect(locked(venueHours)).equals(true)
  })

  it('keeps Save name in view and busy until its own change answers, and shows it again when refused', async () => {
    const { client, held } = heldClient(owned())
    await mount(
      <FieldScreen client={client} venueId="ven_demo" fieldId="fld_one" />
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
    expect(text()).includes('Name saved.')
    await fill('Field name', 'South Diamond')
    await press('Save name')
    expect(text()).includes('South Diamond')
    await held[1].answer(new Error('Name taken'))
    expect(text()).includes('Name taken')
    expect(text()).not.includes('South Diamond')
    expect(find('Save name')).not.equals(undefined)
  })

  it('orders the league’s week and blackout saves, each the whole record built from the last answer', async () => {
    const record = fakeClient(venueDetail({ fields: [venueField()] }))
    record.client.group = async () => leagueDetail(true)
    record.client.leagueFieldHours = async () => ({
      fieldId: 'fld_one',
      windows: existing([SATURDAY]),
      blackouts: [],
      timedBlackouts: []
    })
    const held: Array<
      Held<Omit<LeagueFieldWindows, 'fieldId'>, LeagueFieldWindows>
    > = []
    record.client.saveLeagueFieldHours = async (_leagueId, fieldId, body) =>
      await hold(held, body)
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
    await setDay(
      'League hours from Existing hours: Saturday, 8:00 AM – 6:00 PM',
      'Closed'
    )
    // A blackout day added while the week's save is in flight waits for it.
    expect(locked('Use league hours')).equals(false)
    await press('Add blackout dates')
    await chooseDateRange('2027-03-10', '2027-03-10')
    expect(held.map(each => each.body)).deep.equals([
      { windows: existing([]), blackouts: [], timedBlackouts: [] }
    ])
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(true)
    await answer(0)
    expect(held[1].body).deep.equals({
      windows: existing([]),
      blackouts: ['2027-03-10'],
      timedBlackouts: []
    })
    await answer(1)
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(true)
    expect(
      hasLabel('League hours from Existing hours: Saturday, Closed')
    ).equals(true)
    // The reverse: a blackout save in flight, then the week's.
    await press('Remove blackout Wednesday, March 10, 2027')
    await setDay('League hours from Existing hours: Saturday, Closed', 'Open')
    expect(held).length(3)
    await answer(2)
    expect(held[3].body).deep.equals({
      windows: existing([opened(6)]),
      blackouts: [],
      timedBlackouts: []
    })
    await answer(3)
    expect(hasLabel('Remove blackout Wednesday, March 10, 2027')).equals(false)
    expect(
      hasLabel('League hours from Existing hours: Saturday, 9:00 AM – 5:00 PM')
    ).equals(true)
    expect(record.updates).deep.equals([])
  })
})
