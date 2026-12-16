import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asBlackouts,
  asFieldChanges,
  asFieldSizeChoice,
  asPin,
  asVenueChanges,
  asVenueDetail,
  asVenueMap,
  asVenueUseChoice,
  asWeeklyHours,
  blackoutRanges,
  FIELD_SIZES,
  fieldSizeLabel,
  keptUses,
  MAIN_FIELD,
  namedByVenue,
  placeLabel,
  type PlaceName,
  placeWhere,
  rangeDates,
  sizesLabel,
  wallMinutes,
  wallTimeOf
} from './venues'

const fails = (run: () => unknown, message: string): void => {
  expect(run).throws(TypeError, message)
}

describe('venue cleaners', () => {
  it('reads weekly hours on 5-minute steps, one range per weekday, in order', () => {
    expect(
      asWeeklyHours([
        { weekday: 6, start: '08:00', end: '18:00' },
        { weekday: 1, start: '17:00', end: '24:00' }
      ])
    ).deep.equals([
      { weekday: 1, start: '17:00', end: '24:00' },
      { weekday: 6, start: '08:00', end: '18:00' }
    ])
    fails(() => asWeeklyHours('Saturdays'), 'Choose the weekly hours')
    fails(() => asWeeklyHours([null]), 'Choose the weekly hours')
    fails(
      () => asWeeklyHours([{ weekday: 7, start: '08:00', end: '09:00' }]),
      'Choose a day of the week'
    )
    fails(
      () => asWeeklyHours([{ weekday: 1.5, start: '08:00', end: '09:00' }]),
      'Choose a day of the week'
    )
    fails(
      () =>
        asWeeklyHours([
          { weekday: 1, start: '08:00', end: '09:00' },
          { weekday: 1, start: '10:00', end: '11:00' }
        ]),
      'one range of hours'
    )
    fails(
      () => asWeeklyHours([{ weekday: 1, start: '08:03', end: '09:00' }]),
      '5-minute step'
    )
    fails(
      () => asWeeklyHours([{ weekday: 1, start: '24:00', end: '24:00' }]),
      '5-minute step'
    )
    fails(
      () => asWeeklyHours([{ weekday: 1, start: '08:00', end: '24:05' }]),
      '5-minute step'
    )
    fails(
      () => asWeeklyHours([{ weekday: 1, start: '8am', end: '09:00' }]),
      'Choose a time'
    )
    fails(
      () => asWeeklyHours([{ weekday: 1, start: '09:00', end: '09:00' }]),
      'after the opening time'
    )
    fails(
      () => asWeeklyHours([{ weekday: 1, start: '09:60', end: '10:00' }]),
      '5-minute step'
    )
    expect(wallMinutes('24:00')).equals(1440)
    expect(wallTimeOf(605)).equals('10:05')
  })

  it('reads blackouts as distinct dates, earliest first', () => {
    expect(asBlackouts(['2027-07-04', '2027-05-31', '2027-07-04'])).deep.equals(
      ['2027-05-31', '2027-07-04']
    )
    fails(() => asBlackouts('2027-07-04'), 'Choose the blackout days')
    fails(() => asBlackouts(['2027-02-30']), 'valid calendar date')
    fails(
      () => asBlackouts(Array.from({ length: 367 }, () => '2027-01-01')),
      'at most 366'
    )
  })

  it('collapses blackout days into ranges, and expands a range', () => {
    expect(blackoutRanges([])).deep.equals([])
    // A single day, and the input in any order with repeats.
    expect(blackoutRanges(['2027-04-10'])).deep.equals([
      { from: '2027-04-10', to: '2027-04-10' }
    ])
    expect(
      blackoutRanges([
        '2027-04-04',
        '2027-04-02',
        '2027-04-03',
        '2027-04-03',
        '2027-05-29'
      ])
    ).deep.equals([
      { from: '2027-04-02', to: '2027-04-04' },
      { from: '2027-05-29', to: '2027-05-29' }
    ])
    // Across a month end, a leap day and a year end.
    expect(blackoutRanges(['2027-04-30', '2027-05-01'])).deep.equals([
      { from: '2027-04-30', to: '2027-05-01' }
    ])
    expect(
      blackoutRanges(['2028-02-28', '2028-02-29', '2028-03-01'])
    ).deep.equals([{ from: '2028-02-28', to: '2028-03-01' }])
    expect(blackoutRanges(rangeDates('2026-12-20', '2027-01-02'))).deep.equals([
      { from: '2026-12-20', to: '2027-01-02' }
    ])
    // Both ends are included; one day is a range of one; reversed is none.
    expect(rangeDates('2027-03-10', '2027-03-11')).deep.equals([
      '2027-03-10',
      '2027-03-11'
    ])
    expect(rangeDates('2026-12-20', '2027-01-02')).length(14)
    expect(rangeDates('2027-05-29', '2027-05-29')).deep.equals(['2027-05-29'])
    expect(rangeDates('2027-05-29', '2027-05-28')).deep.equals([])
  })

  it('reads sizes, pins and venue changes', () => {
    expect(asFieldSizeChoice('50/70')).equals('50/70')
    fails(() => asFieldSizeChoice('70/100'), 'Choose a field size')
    expect(asFieldSizeChoice('T-ball')).equals('T-ball')
    expect(FIELD_SIZES).deep.equals([
      'T-ball',
      '46/60 MP',
      '46/60',
      '50/70',
      '55/80',
      '60/90'
    ])
    expect(fieldSizeLabel('T-ball')).equals('T-ball')
    expect(asFieldSizeChoice('46/60 MP')).equals('46/60 MP')
    expect(fieldSizeLabel('46/60 MP')).equals('46/60 MP')
    expect(fieldSizeLabel('46/60')).equals('46/60')
    expect(fieldSizeLabel('60/90')).equals('60/90')
    expect(asPin({ latitude: 40, longitude: -75 })).deep.equals({
      latitude: 40,
      longitude: -75
    })
    fails(() => asPin({ latitude: 91, longitude: 0 }), 'Drop the pin')
    fails(() => asPin('here'), 'Drop the pin')
    expect(asVenueChanges({})).deep.equals({})
    expect(
      asVenueChanges({
        name: '  Example Park ',
        sizeSwitchMinutes: 30,
        defaultHours: [{ weekday: 6, start: '08:00', end: '18:00' }],
        defaultBlackouts: ['2027-07-04'],
        photo: { contentType: 'image/png', base64: 'AAAA' }
      })
    ).deep.equals({
      name: 'Example Park',
      sizeSwitchMinutes: 30,
      defaultHours: [{ weekday: 6, start: '08:00', end: '18:00' }],
      defaultBlackouts: ['2027-07-04'],
      photo: { contentType: 'image/png', base64: 'AAAA' }
    })
    fails(() => asVenueChanges(null), 'Enter the venue details')
    fails(() => asVenueChanges({ name: ' ' }), 'Enter the venue name')
    fails(() => asVenueChanges({ name: 'x'.repeat(201) }), 'to 200 characters')
    fails(() => asVenueChanges({ sizeSwitchMinutes: 241 }), 'size switch time')
    fails(() => asVenueChanges({ sizeSwitchMinutes: 2.5 }), 'size switch time')
    fails(() => asVenueChanges({ photo: 'cat.png' }), 'Choose a photo')
  })

  it('reads a new field whole, and a change by the keys it names', () => {
    expect(
      asFieldChanges(
        { name: 'Field 1', sizes: ['50/70', '46/60', '50/70'] },
        true
      )
    ).deep.equals({ name: 'Field 1', sizes: ['46/60', '50/70'] })
    fails(() => asFieldChanges({ sizes: ['50/70'] }, true), 'field name')
    fails(() => asFieldChanges({ name: 'Field 1' }, true), 'list of game sizes')
    expect(
      asFieldChanges({ name: 'Practice area', sizes: [] }, true)
    ).deep.equals({ name: 'Practice area', sizes: [] })
    expect(asFieldChanges({ sizes: [] }, false)).deep.equals({ sizes: [] })
    expect(sizesLabel([])).equals('Practice only')
    expect(sizesLabel(['50/70', '60/90'])).equals('50/70 · 60/90')
    fails(() => asFieldChanges(7, false), 'Enter the field details')
    expect(asFieldChanges({}, false)).deep.equals({})
    expect(
      asFieldChanges(
        {
          pin: null,
          startsOn: null,
          endsOn: null,
          hours: null,
          blackouts: ['2027-04-17'],
          photo: { contentType: 'image/jpeg', base64: 'AAAA' }
        },
        false
      )
    ).deep.equals({
      pin: null,
      dates: null,
      hours: null,
      blackouts: ['2027-04-17'],
      photo: { contentType: 'image/jpeg', base64: 'AAAA' }
    })
    expect(
      asFieldChanges(
        {
          pin: { latitude: 40.01, longitude: -75.2 },
          startsOn: '2026-10-01',
          endsOn: '2027-09-30',
          hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
        },
        false
      )
    ).deep.equals({
      pin: { latitude: 40.01, longitude: -75.2 },
      dates: { startsOn: '2026-10-01', endsOn: '2027-09-30' },
      hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
    })
    fails(
      () =>
        asFieldChanges({ startsOn: '2027-09-30', endsOn: '2026-10-01' }, false),
      'on or after the start date'
    )
    fails(
      () => asFieldChanges({ startsOn: '2027-09-30' }, false),
      'calendar date'
    )
  })

  it('names a field by its venue alone only while it is the venue’s only Main field', () => {
    const main = { id: 'fld_main', name: MAIN_FIELD }
    const renamed = { id: 'fld_main', name: 'North diamond' }
    const other = { id: 'fld_two', name: 'Field 2' }
    // Its venue's only live field, still Main field.
    expect(namedByVenue(main, [main])).equals(true)
    // Renamed, or beside another live field.
    expect(namedByVenue(renamed, [renamed])).equals(false)
    expect(namedByVenue(main, [main, other])).equals(false)
    // A list that does not hold it.
    expect(namedByVenue(main, [other])).equals(false)
    expect(namedByVenue(main, [])).equals(false)
    const at = (name: string, byVenue: boolean): PlaceName => ({
      name,
      venueName: 'Example Park',
      byVenue
    })
    expect(placeLabel(at(MAIN_FIELD, true))).equals('Example Park')
    expect(placeWhere(at(MAIN_FIELD, true))).equals('Example Park')
    expect(placeLabel(at('North diamond', false))).equals(
      'Example Park/North diamond'
    )
    expect(placeWhere(at('North diamond', false))).equals(
      'North diamond at Example Park'
    )
    // A Main field beside another reads as any field.
    expect(placeLabel(at(MAIN_FIELD, false))).equals('Example Park/Main field')
    expect(placeWhere(at(MAIN_FIELD, false))).equals(
      'Main field at Example Park'
    )
  })

  it('reads a venue detail from the API', () => {
    const detail = asVenueDetail({
      id: null,
      placeId: 'example-park',
      name: 'Example Park',
      address: '1 Example Way',
      timezone: null,
      sizeSwitchMinutes: 0,
      defaultHours: [],
      defaultBlackouts: [],
      photoUrl: null,
      photoLargeUrl: null,
      owners: [],
      claims: [],
      fields: [],
      rights: {
        canEdit: false,
        claimLeagues: [{ id: 'lea_a', name: 'Demo League' }],
        canClaim: true,
        canRequest: false,
        leaveClaimIds: [],
        canRemoveOwners: false,
        decidableClaimIds: []
      },
      map: { latitude: 40, longitude: -75 }
    })
    expect(detail.rights.claimBlocked).equals(null)
    // An answer cached before the server sent it.
    expect(detail.rights.owns).equals(false)
    expect(detail.uses).deep.equals([])
    expect(detail.map).deep.equals({
      latitude: 40,
      longitude: -75,
      googleMapsApiKey: undefined
    })
  })

  it('reads the fields of a venue a league turns on and off, once each', () => {
    const none = { addedFieldIds: [], removedFieldIds: [] }
    expect(asVenueUseChoice({})).deep.equals(none)
    expect(
      asVenueUseChoice({ addedFieldIds: [], removedFieldIds: [] })
    ).deep.equals(none)
    expect(
      asVenueUseChoice({ addedFieldIds: ['fld_one', 'fld_two', 'fld_one'] })
    ).deep.equals({
      addedFieldIds: ['fld_one', 'fld_two'],
      removedFieldIds: []
    })
    expect(
      asVenueUseChoice({
        addedFieldIds: ['fld_one'],
        removedFieldIds: ['fld_two', 'fld_two']
      })
    ).deep.equals({ addedFieldIds: ['fld_one'], removedFieldIds: ['fld_two'] })
    for (const body of [
      null,
      { addedFieldIds: 'fld_one' },
      { removedFieldIds: [1] },
      { addedFieldIds: [''] },
      { addedFieldIds: null }
    ])
      fails(() => asVenueUseChoice(body), 'Choose the venue’s fields to use')
    const many = Array.from({ length: 101 }, (_, i) => `fld_${i}`)
    for (const body of [{ addedFieldIds: many }, { removedFieldIds: many }])
      fails(
        () => asVenueUseChoice(body),
        'Choose at most 100 fields of the venue'
      )
    fails(
      () =>
        asVenueUseChoice({
          addedFieldIds: ['fld_one', 'fld_two'],
          removedFieldIds: ['fld_two']
        }),
      'Turn each field on or off, not both'
    )
  })

  it('lays each league’s last use answer over a venue read before it came, and over none read after', () => {
    const kept = keptUses()
    const venue = {
      uses: [
        { leagueId: 'lea_a', leagueName: 'Demo League A', fieldIds: [] },
        { leagueId: 'lea_b', leagueName: 'Demo League B', fieldIds: [] }
      ]
    }
    const before = kept.stamp()
    // No answer kept yet: the venue as it was read.
    expect(kept.over(venue, before)).equals(venue)
    const during = kept.stamp()
    const a = { ...venue.uses[0], fieldIds: ['fld_one'] }
    kept.keep(a)
    const after = kept.stamp()
    for (const went of [before, during])
      expect(kept.over(venue, went).uses).deep.equals([a, venue.uses[1]])
    expect(kept.over(venue, after)).equals(venue)
    // A later answer of the same league replaces it; another league's joins.
    const off = { ...a, fieldIds: [] }
    const b = { ...venue.uses[1], fieldIds: ['fld_two'] }
    kept.keep(off)
    kept.keep(b)
    expect(kept.over(venue, after).uses).deep.equals([off, b])
    expect(kept.over(venue, kept.stamp())).equals(venue)
  })

  it('reads the venue map as a point and Google’s key, with no tiles', () => {
    // An older server's tile address is dropped: the maps are Google's on
    // the web and Apple's on iOS.
    expect(
      asVenueMap({
        latitude: 40.01,
        longitude: -75.21,
        googleMapsApiKey: 'placeholder-key',
        tileUrl: 'https://tiles.example.test/{z}/{x}/{y}.png'
      })
    ).deep.equals({
      latitude: 40.01,
      longitude: -75.21,
      googleMapsApiKey: 'placeholder-key'
    })
    expect(() => asVenueMap({ latitude: 40.01 })).throws()
  })
})

it('accepts and validates timed blackout changes to a venue or field', () => {
  const spans = [{ date: '2027-04-04', start: '09:00', end: '13:00' }]
  expect(asVenueChanges({ defaultTimedBlackouts: spans })).deep.equals({
    defaultTimedBlackouts: spans
  })
  expect(asFieldChanges({ timedBlackouts: spans }, false)).deep.equals({
    timedBlackouts: spans
  })
  expect(() => asFieldChanges({ timedBlackouts: false }, false)).throws()
  expect(() => asVenueChanges({ defaultTimedBlackouts: null })).throws()
})
