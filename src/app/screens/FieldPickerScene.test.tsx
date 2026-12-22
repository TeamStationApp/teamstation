import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { TeamStationClient } from '../../common/api'
import type { GameFieldSummary } from '../../common/gameApprovals'
import {
  MAIN_FIELD,
  type VenueDetail,
  type VenueField,
  type VenueSummary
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
  hasLabel,
  tapLabel,
  venueDetail,
  venueField
} from '../../test/venueDom'
import { FieldPickerScene } from './FieldPickerScene'

const harbor: VenueSummary = {
  id: 'ven_harbor',
  placeId: 'harbor-field',
  name: 'Harbor Field',
  address: '1 Demo Way, Demo City',
  owners: [],
  pendingClaim: false,
  claimed: false,
  group: 'unclaimed',
  league: false,
  distanceKm: null
}

const HARBOR = venueDetail({
  id: 'ven_harbor',
  placeId: 'harbor-field',
  name: 'Harbor Field',
  address: '1 Demo Way, Demo City',
  fields: [
    venueField({ id: 'fld_practice', name: 'Practice area', sizes: [] }),
    venueField({
      id: 'fld_harbor',
      name: 'Harbor Diamond',
      sizes: ['50/70', '60/90']
    }),
    venueField({ id: 'fld_small', name: 'Small Diamond', sizes: ['T-ball'] })
  ]
})

const bayside: VenueSummary = {
  ...harbor,
  id: 'ven_bayside',
  placeId: 'bayside-lot',
  name: 'Bayside Lot',
  address: '2 Demo Way, Demo City'
}

/** A venue with these fields, by the name Bayside Lot. */
function bayLot(fields: VenueField[]): VenueDetail {
  return venueDetail({
    id: 'ven_bayside',
    placeId: 'bayside-lot',
    name: 'Bayside Lot',
    address: '2 Demo Way, Demo City',
    fields
  })
}

function api(): TeamStationClient {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.venues = async () => [harbor]
  client.venue = async () => HARBOR
  return client
}

/** A client whose venues are Harbor Field and Bayside Lot, with these fields. */
function twoVenues(fields: VenueField[]): TeamStationClient {
  const client = api()
  client.venues = async () => [harbor, bayside]
  client.venue = async id => (id === 'ven_bayside' ? bayLot(fields) : HARBOR)
  return client
}

async function toBayside(): Promise<void> {
  await settle(50)
  await press('Bayside Lot, 2 Demo Way, Demo City')
  await settle(20)
}

/** Whether the scene shows its venues, under its own title. */
function onVenues(): boolean {
  return (
    text().includes('Choose field') &&
    find('Bayside Lot, 2 Demo Way, Demo City') != null
  )
}

async function toHarbor(): Promise<void> {
  await settle(50)
  await press('Harbor Field, 1 Demo Way, Demo City')
  await settle(20)
  expect(text()).includes('Harbor Diamond')
}

describe('the field picker', () => {
  afterEach(unmount)

  it('returns the venue’s field itself in field mode, with no size step', async () => {
    const chosen: Array<[VenueField, VenueDetail]> = []
    let closed = 0
    await mount(
      <FieldPickerScene
        client={api()}
        onChooseField={(field, venue) => {
          chosen.push([field, venue])
        }}
        onClose={() => {
          closed++
        }}
      />
    )
    expect(text()).includes('Choose field')
    await toHarbor()
    // A field that sets up in two sizes is returned as soon as it is tapped.
    await press('Harbor Diamond, 50/70 · 60/90')
    expect(text()).not.includes('Choose size')
    expect(chosen.map(([field, venue]) => [field.id, venue.id])).deep.equals([
      ['fld_harbor', 'ven_harbor']
    ])
    expect(chosen[0][0].sizes).deep.equals(['50/70', '60/90'])
    await press('Practice area, Practice only')
    expect(chosen[1][0].id).equals('fld_practice')
    expect(chosen[1][0].sizes).deep.equals([])
    expect(text()).not.includes('Choose size')
    await tapLabel('Cancel field picker')
    expect(closed).equals(1)
  })

  it('explains an empty game field list and allows choosing another venue', async () => {
    const client = api()
    client.venue = async () => ({
      ...HARBOR,
      fields: [venueField({ sizes: [] })]
    })
    await mount(
      <FieldPickerScene
        client={client}
        forGames
        onChooseField={() => undefined}
        onClose={() => undefined}
      />
    )
    await settle(50)
    await press('Harbor Field, 1 Demo Way, Demo City')
    await settle()
    expect(text()).includes('This venue has no game fields.')
    await press('Back')
    expect(text()).includes('Choose field')
    client.venue = async () => ({ ...HARBOR, fields: [] })
    await press('Harbor Field, 1 Demo Way, Demo City')
    await settle()
    expect(text()).includes('This venue has no fields yet.')
  })

  it('still asks a game for the field’s size, and returns the field with it', async () => {
    const chosen: GameFieldSummary[] = []
    await mount(
      <FieldPickerScene
        client={api()}
        forGames
        onChoose={field => {
          chosen.push(field)
        }}
        onClose={() => undefined}
      />
    )
    await toHarbor()
    expect(text()).not.includes('Practice area')
    await press('Harbor Diamond, 50/70 · 60/90')
    expect(text()).includes('Choose size')
    expect(chosen).deep.equals([])
    await tapLabel('Use 60/90')
    // A field with one size needs no size step.
    await press('Back')
    await press('Small Diamond, T-ball')
    expect(chosen).deep.equals([
      {
        venueId: 'ven_harbor',
        venueName: 'Harbor Field',
        byVenue: false,
        fieldId: 'fld_harbor',
        fieldName: 'Harbor Diamond',
        size: '60/90',
        address: '1 Demo Way, Demo City'
      },
      {
        venueId: 'ven_harbor',
        venueName: 'Harbor Field',
        byVenue: false,
        fieldId: 'fld_small',
        fieldName: 'Small Diamond',
        size: 'T-ball',
        address: '1 Demo Way, Demo City'
      }
    ])
  })
  it('chooses the only field of a venue in field mode as the venue is tapped', async () => {
    const chosen: Array<[VenueField, VenueDetail]> = []
    const only = venueField({ id: 'fld_main', name: MAIN_FIELD, sizes: [] })
    await mount(
      <FieldPickerScene
        client={twoVenues([only])}
        onChooseField={(field, venue) => {
          chosen.push([field, venue])
        }}
        onClose={() => undefined}
      />
    )
    await toBayside()
    expect(chosen.map(([field, venue]) => [field.id, venue.id])).deep.equals([
      ['fld_main', 'ven_bayside']
    ])
    // No field list showed: the scene is still on its venues.
    expect(onVenues()).equals(true)
    expect(hasLabel(`${MAIN_FIELD}, Practice only`)).equals(false)
    // A venue with two fields to offer opens its list.
    await press('Harbor Field, 1 Demo Way, Demo City')
    await settle(20)
    expect(text()).includes('Harbor Diamond')
    expect(chosen).has.length(1)
  })

  it('offers games only a field with a size, so one beside practice areas is one choice', async () => {
    const chosen: Array<[VenueField, VenueDetail]> = []
    await mount(
      <FieldPickerScene
        client={twoVenues([
          venueField({ id: 'fld_area', name: 'Practice area', sizes: [] }),
          venueField({ id: 'fld_lot', name: 'Lot Diamond', sizes: ['50/70'] })
        ])}
        forGames
        onChooseField={(field, venue) => {
          chosen.push([field, venue])
        }}
        onClose={() => undefined}
      />
    )
    await toBayside()
    expect(chosen.map(([field]) => field.id)).deep.equals(['fld_lot'])
    expect(onVenues()).equals(true)
  })

  it('completes a game’s choice from a venue whose only game field has one size', async () => {
    const chosen: GameFieldSummary[] = []
    await mount(
      <FieldPickerScene
        client={twoVenues([
          venueField({ id: 'fld_main', name: MAIN_FIELD, sizes: ['50/70'] })
        ])}
        forGames
        onChoose={field => {
          chosen.push(field)
        }}
        onClose={() => undefined}
      />
    )
    await toBayside()
    // The venue's only field, still Main field, is named by the venue.
    expect(chosen).deep.equals([
      {
        venueId: 'ven_bayside',
        venueName: 'Bayside Lot',
        byVenue: true,
        fieldId: 'fld_main',
        fieldName: MAIN_FIELD,
        size: '50/70',
        address: '2 Demo Way, Demo City'
      }
    ])
    expect(onVenues()).equals(true)
  })

  it('asks a game for the size of a venue’s only field, and goes back to the venues', async () => {
    const chosen: GameFieldSummary[] = []
    await mount(
      <FieldPickerScene
        client={twoVenues([
          venueField({ id: 'fld_area', name: 'Practice area', sizes: [] }),
          venueField({
            id: 'fld_lot',
            name: 'Lot Diamond',
            sizes: ['46/60', '50/70']
          })
        ])}
        forGames
        onChoose={field => {
          chosen.push(field)
        }}
        onClose={() => undefined}
      />
    )
    await toBayside()
    expect(text()).includes('Choose size')
    expect(hasLabel('Lot Diamond, 46/60 · 50/70')).equals(false)
    await press('Back')
    expect(onVenues()).equals(true)
    await toBayside()
    await tapLabel('Use 50/70')
    // A renamed field, or one beside another live field, names its venue too.
    expect(chosen).deep.equals([
      {
        venueId: 'ven_bayside',
        venueName: 'Bayside Lot',
        byVenue: false,
        fieldId: 'fld_lot',
        fieldName: 'Lot Diamond',
        size: '50/70',
        address: '2 Demo Way, Demo City'
      }
    ])
  })

  it('says a game has no field at a venue of practice areas alone', async () => {
    await mount(
      <FieldPickerScene
        client={twoVenues([
          venueField({ id: 'fld_main', name: MAIN_FIELD, sizes: [] }),
          venueField({ id: 'fld_area', name: 'Practice area', sizes: [] })
        ])}
        forGames
        onChoose={() => undefined}
        onClose={() => undefined}
      />
    )
    await toBayside()
    expect(text()).includes('This venue has no game fields.')
    await press('Back')
    expect(onVenues()).equals(true)
  })

  it('chooses nothing from a venue that answers after another was tapped, or after Cancel', async () => {
    const chosen: string[] = []
    let answer: (detail: VenueDetail) => void = () => undefined
    const client = twoVenues([
      venueField({ id: 'fld_main', name: MAIN_FIELD, sizes: [] })
    ])
    client.venue = async id =>
      id === 'ven_bayside'
        ? bayLot([venueField({ id: 'fld_main', name: MAIN_FIELD, sizes: [] })])
        : await new Promise<VenueDetail>(resolve => {
            answer = resolve
          })
    function Opened(): React.ReactElement | null {
      const [open, setOpen] = React.useState(true)
      return open ? (
        <FieldPickerScene
          client={client}
          onChooseField={field => {
            chosen.push(field.id)
          }}
          onClose={() => {
            setOpen(false)
          }}
        />
      ) : null
    }
    await mount(<Opened />)
    await settle(50)
    await press('Harbor Field, 1 Demo Way, Demo City')
    await press('Bayside Lot, 2 Demo Way, Demo City')
    await settle(20)
    expect(chosen).deep.equals(['fld_main'])
    answer(bayLot([venueField({ id: 'fld_late', sizes: [] })]))
    await settle(20)
    expect(chosen).deep.equals(['fld_main'])
    // Cancelled while its venue loads: the answer chooses nothing.
    await press('Harbor Field, 1 Demo Way, Demo City')
    await tapLabel('Cancel field picker')
    expect(text()).not.includes('Choose field')
    answer(bayLot([venueField({ id: 'fld_late', sizes: [] })]))
    await settle(20)
    expect(chosen).deep.equals(['fld_main'])
  })

  it('chooses nothing from a venue that answers after the search changed', async () => {
    const chosen: string[] = []
    let answer: (detail: VenueDetail) => void = () => undefined
    let refuse: (error: Error) => void = () => undefined
    const client = twoVenues([])
    client.venue = async () =>
      await new Promise<VenueDetail>((resolve, reject) => {
        answer = resolve
        refuse = reject
      })
    await mount(
      <FieldPickerScene
        client={client}
        onChooseField={field => {
          chosen.push(field.id)
        }}
        onClose={() => undefined}
      />
    )
    await settle(50)
    await press('Harbor Field, 1 Demo Way, Demo City')
    await fill('Search venues', 'Bay')
    answer(
      venueDetail({
        fields: [venueField({ id: 'fld_late', name: MAIN_FIELD, sizes: [] })]
      })
    )
    await settle(350)
    expect(chosen).deep.equals([])
    expect(onVenues()).equals(true)
    // Nor does one that fails after it.
    await press('Harbor Field, 1 Demo Way, Demo City')
    await fill('Search venues', 'Harbor')
    refuse(new Error('offline'))
    await settle(350)
    expect(text()).not.includes('The venue could not load.')
    expect(onVenues()).equals(true)
  })

  it('says when a venue could not load', async () => {
    const client = twoVenues([])
    client.venue = async () => {
      throw new Error('offline')
    }
    await mount(
      <FieldPickerScene
        client={client}
        onChooseField={() => undefined}
        onClose={() => undefined}
      />
    )
    await settle(50)
    await press('Harbor Field, 1 Demo Way, Demo City')
    await settle(20)
    expect(text()).includes('The venue could not load. Try again.')
    expect(onVenues()).equals(true)
  })
})
