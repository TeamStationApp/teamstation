import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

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
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  byId,
  cameIn,
  endModalMotion,
  fadesOut,
  frame,
  modalMotion,
  modalUp,
  onPlatform,
  shrinksAway,
  tap
} from '../../test/motionDom'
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
    await settle(550)
    expect(chosen).deep.equals([])
    expect(onVenues()).equals(true)
    // Nor does one that fails after it.
    await press('Harbor Field, 1 Demo Way, Demo City')
    await fill('Search venues', 'Harbor')
    refuse(new Error('offline'))
    await settle(550)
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

describe('the field picker as it changes', () => {
  let still: (() => void) | undefined
  let web: (() => void) | undefined
  afterEach(async () => {
    await unmount()
    still?.()
    web?.()
    still = undefined
    web = undefined
  })

  it('has its search under the title in a browser and docked on a phone, with the venues alone', async () => {
    const field = (): Element | null =>
      document.querySelector('[aria-label="Search venues"]')
    const list = (): Element => byId('field-picker-list')!
    await opened(api())
    await settle(50)
    expect(byId('search-dock')).equals(null)
    expect(list().parentElement!.contains(field())).equals(false)
    expect(
      field()!.compareDocumentPosition(list()) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await unmount()

    web = onPlatform('ios')
    await opened(api())
    await settle(50)
    expect(byId('search-dock')!.contains(field())).equals(true)
    // The list runs under the dock, and ends clear of it.
    expect(byId('search-field-clearance')).not.equals(null)
    expect(
      field()!.compareDocumentPosition(list()) &
        window.Node.DOCUMENT_POSITION_PRECEDING
    ).not.equals(0)
    // A venue's fields have no search, and going back keeps what was typed.
    await fill('Search venues', 'Har')
    await settle(550)
    await toHarbor()
    expect(byId('search-dock')).equals(null)
    await press('Back')
    expect(byId('search-dock')!.contains(field())).equals(true)
    expect((field() as HTMLInputElement).value).equals('Har')
  })

  it('asks for the venues at once, then half a second after the last key', async () => {
    const asked: string[] = []
    const client = api()
    client.venues = async options => {
      asked.push(options?.query ?? '')
      return [harbor]
    }
    await opened(client)
    expect(asked).deep.equals([''])
    await fill('Search venues', 'H')
    await settle(200)
    await fill('Search venues', 'Har')
    await settle(300)
    expect(asked).deep.equals([''])
    await settle(350)
    expect(asked).deep.equals(['', 'Har'])
  })

  /** A picker that stays drawn while hidden, as the game form keeps it. */
  async function opened(client: TeamStationClient): Promise<{
    chosen: GameFieldSummary[]
    gone: () => number
    hide: () => Promise<void>
  }> {
    const chosen: GameFieldSummary[] = []
    let gone = 0
    let show!: (visible: boolean) => void
    function Opener(): React.ReactElement {
      const [visible, setVisible] = useState(true)
      show = setVisible
      return (
        <FieldPickerScene
          client={client}
          forGames
          visible={visible}
          onDismiss={() => {
            gone++
          }}
          onChoose={field => {
            chosen.push(field)
          }}
          onClose={() => {
            setVisible(false)
          }}
        />
      )
    }
    await mount(<Opener />)
    return {
      chosen,
      gone: () => gone,
      hide: async () => {
        await act(async () => {
          show(false)
        })
      }
    }
  }

  it('is up unless told otherwise, slides, and fades with Reduce Motion on', async () => {
    const motion = async (): Promise<unknown> => {
      await mount(
        <FieldPickerScene
          client={api()}
          forGames
          onChoose={() => undefined}
          onClose={() => undefined}
        />
      )
      await frame()
      expect(modalUp(byId('field-picker'))).equals(true)
      return modalMotion(byId('field-picker'))
    }
    expect(await motion()).equals('fade')
    await unmount()
    still = preferMotion(false)
    expect(await motion()).equals('slide')
  })

  it('chooses nothing once hidden, and says when it has gone', async () => {
    let answer!: (venue: VenueDetail) => void
    const client = twoVenues([venueField({ sizes: ['50/70'] })])
    client.venue = async () =>
      await new Promise(resolve => {
        answer = resolve
      })
    const { chosen, gone, hide } = await opened(client)
    await settle(50)
    await press('Bayside Lot, 2 Demo Way, Demo City')
    await hide()
    await act(async () => {
      answer(bayLot([venueField({ sizes: ['50/70'] })]))
    })
    expect(chosen).deep.equals([])
    expect(byId('field-picker')).not.equals(null)
    expect(gone()).equals(0)
    await endModalMotion()
    expect(gone()).equals(1)
    expect(byId('field-picker')).equals(null)
  })

  it('leaves its choice and its lines alone once hidden', async () => {
    const { chosen, hide } = await opened(api())
    await toHarbor()
    await press('Harbor Diamond, 50/70 · 60/90')
    await hide()
    await press('Use 50/70')
    await press('Back')
    await press('Small Diamond, T-ball')
    expect(chosen).deep.equals([])
    await unmount()

    const client = api()
    let fail!: (error: Error) => void
    client.venue = async () =>
      await new Promise((_resolve, reject) => {
        fail = reject
      })
    const late = await opened(client)
    await settle(50)
    await press('Harbor Field, 1 Demo Way, Demo City')
    await late.hide()
    await act(async () => {
      fail(new Error('down'))
    })
    expect(byId('field-picker-error')).equals(null)
  })

  it('takes no tap on a venue, a field or a size that has just arrived', async () => {
    still = preferMotion(false)
    const { chosen } = await opened(twoVenues([]))
    const venue = 'Harbor Field, 1 Demo Way, Demo City'
    await settle(400)
    expect(await tap(find(venue))).equals(true)
    await settle(20)
    const field = 'Harbor Diamond, 50/70 · 60/90'
    expect(await tap(find(field))).equals(false)
    await settle(300)
    expect(await tap(find(field))).equals(true)
    expect(await tap(find('Use 50/70'))).equals(false)
    await settle(300)
    expect(await tap(find('Use 50/70'))).equals(true)
    expect(chosen).length(1)
  })

  it('takes no tap on the venues while a search changes them', async () => {
    still = preferMotion(false)
    const client = twoVenues([])
    await opened(client)
    await settle(400)
    client.venues = async () => [bayside]
    await fill('Search venues', 'Bay')
    await settle(530)
    const venue = 'Bayside Lot, 2 Demo Way, Demo City'
    expect(await tap(find(venue))).equals(false)
    expect(text()).includes('Choose field')
    await settle(300)
    expect(await tap(find(venue))).equals(true)
  })

  it('draws each venue in a card of its own, and a venue’s fields and sizes in one', async () => {
    await opened(twoVenues([]))
    await settle(50)
    const cards = [
      ...document.querySelectorAll('[data-testid="field-picker-card"]')
    ]
    expect(cards).length(2)
    for (const [index, [id, label]] of [
      ['ven_harbor', 'Harbor Field, 1 Demo Way, Demo City'],
      ['ven_bayside', 'Bayside Lot, 2 Demo Way, Demo City']
    ].entries()) {
      expect(cards[index].contains(find(label)!)).equals(true)
      // The gap above a card is inside what comes and goes with it.
      expect(byId(`field-picker-venue-${id}`)!.contains(cards[index])).equals(
        true
      )
    }
    await toHarbor()
    expect(
      byId('field-picker-fields')!.querySelector(
        '[data-testid="field-picker-card"]'
      )
    ).equals(null)
    const fields = find('Harbor Diamond, 50/70 · 60/90')!.parentElement
    expect(find('Small Diamond, T-ball')!.parentElement).equals(fields)
    await press('Harbor Diamond, 50/70 · 60/90')
    const sizes = find('Use 50/70')!.parentElement
    expect(find('Use 60/90')!.parentElement).equals(sizes)
  })

  it('fades its steps into each other, Back last inside its own', async () => {
    await opened(api())
    await settle(50)
    const title = [...document.querySelectorAll('[role="heading"]')].find(
      node => node.textContent === 'Choose field'
    )!
    await fadesOut(title, async () => {
      await fadesOut(byId('field-picker-venues'), async () => {
        await press('Harbor Field, 1 Demo Way, Demo City')
        await settle(20)
      })
    })
    const step = byId('field-picker-fields')!
    expect(step.style.animationName).equals('FadeIn')
    expect(step.contains(find('Back')!)).equals(true)
    expect(step.nextElementSibling).equals(null)
    await fadesOut(step, async () => {
      await press('Harbor Diamond, 50/70 · 60/90')
    })
    const sizes = byId('field-picker-sizes')!
    expect(sizes.contains(find('Back')!)).equals(true)
    expect(sizes.nextElementSibling).equals(null)
    expect(
      cameIn(
        [...document.querySelectorAll('[role="heading"]')].find(
          node => node.textContent === 'Choose size'
        )!
      )
    ).equals(true)
    await fadesOut(sizes, async () => {
      await press('Back')
    })
  })

  it('fades its spinner, list and empty line into each other, and its rows and error in and out', async () => {
    still = preferMotion(false)
    const client = twoVenues([])
    let answer!: (venues: VenueSummary[]) => void
    client.venues = async () =>
      await new Promise(resolve => {
        answer = resolve
      })
    const search = async (
      words: string,
      found: VenueSummary[]
    ): Promise<void> => {
      await fill('Search venues', words)
      await settle(550)
      await act(async () => {
        answer(found)
      })
    }
    await opened(client)
    await fadesOut(byId('field-picker-loading'), async () => {
      await act(async () => {
        answer([harbor, bayside])
      })
    })
    expect(byId('field-picker-list')!.style.animationName).equals('FadeIn')
    await shrinksAway('field-picker-venue-ven_bayside', async () => {
      await search('Harbor', [harbor])
    })
    await search('', [harbor, bayside])
    expect(byId('field-picker-venue-ven_bayside')).not.equals(null)
    await fadesOut(byId('field-picker-list'), async () => {
      await search('zz', [])
    })
    expect(byId('field-picker-empty')!.style.animationName).equals('FadeIn')
    client.venues = async () => {
      throw new Error('down')
    }
    await fill('Search venues', 'down')
    await settle(900)
    client.venues = async () => [harbor]
    await shrinksAway('field-picker-error', async () => {
      await fill('Search venues', 'Harbor')
      await settle(540)
    })
  })
})
