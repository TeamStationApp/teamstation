import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { Switch, type SwitchProps } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  MAIN_FIELD,
  rangeDates,
  SIZE_SWITCH_RANGE,
  type VenueDetail,
  type VenueUse
} from '../../common/venues'
import { sizesLabel } from '../../common/venues'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { crossed, reads } from '../../test/crossFadeDom'
import { standing } from '../../test/fadingCopy'
import { motionAbove, propsAbove, propsOf } from '../../test/fiberProps'
import {
  animationsEnd,
  buttons,
  fill,
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  rowTextColor,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  errorComesAndGoes,
  loadErrorGoesWithRetry,
  onPhone,
  stackAround
} from '../../test/revealDom'
import {
  before,
  headerRowOf,
  lineOf,
  sectionHeaders,
  showsLine
} from '../../test/sectionHeadersDom'
import { storedPictures } from '../../test/storedPictures'
import {
  chooseDateRange,
  hasLabel,
  pinMapDrawn,
  tapGoing,
  tapLabel,
  tapText,
  venueDetail,
  venueField
} from '../../test/venueDom'
import {
  dayHours,
  dayOn,
  keyboardScrolls,
  leaveWeek,
  setHours,
  toggleDay,
  typeTime,
  weekBusy,
  weekField,
  weekProps
} from '../../test/weekDom'
import { Screen } from '../components'
import { PictureDirectoriesContext } from '../components/CachedPicture'
import { type AppModalProps, Modal } from '../components/Modal'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { Reveal, type RevealProps } from '../components/Reveal'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { approvalLabel, VenueScreen } from './VenueScreen'

type Calls = Record<string, unknown[][]>

/** A client whose venue methods answer `next` and record their arguments. */
function fakeClient(
  initial: VenueDetail | Error,
  next: (method: string, args: unknown[]) => VenueDetail | Error = () =>
    initial instanceof Error ? venueDetail() : initial
): { client: TeamStationClient; calls: Calls } {
  const calls: Calls = {}
  const answer =
    (method: string) =>
    async (...args: unknown[]): Promise<VenueDetail> => {
      calls[method] = [...(calls[method] ?? []), args]
      const result =
        method === 'venue' || method === 'venueForPlace'
          ? calls[method].length === 1
            ? initial
            : next(method, args)
          : next(method, args)
      if (result instanceof Error) throw result
      return result
    }
  const client = Object.fromEntries(
    [
      'venue',
      'venueForPlace',
      'claimPlace',
      'claimVenue',
      'decideVenueClaim',
      'endVenueClaim',
      'updateVenue',
      'createField',
      'updateField',
      'deleteField'
    ].map(method => [method, answer(method)])
  ) as unknown as TeamStationClient
  return { client, calls }
}

/**
 * What each control labelled "Add field" reads: the list's last row, its plus
 * icon (drawn from its name on the web), its title and its chevron.
 */
function addFieldControls(): string[] {
  return [...document.querySelectorAll('[aria-label="Add field"]')].map(
    node => node.textContent ?? ''
  )
}

/** One write the screen sent, answered or refused when the test says. */
interface Held {
  method: string
  args: unknown[]
  answer: (result: VenueDetail | Error) => Promise<void>
}

/** A client whose venue loads at once and whose every write waits for the test. */
function heldClient(initial: VenueDetail): {
  client: TeamStationClient
  held: Held[]
} {
  const held: Held[] = []
  const write =
    (method: string) =>
    async (...args: unknown[]): Promise<VenueDetail> =>
      await new Promise((resolve, reject) => {
        held.push({
          method,
          args,
          answer: async result => {
            await act(async () => {
              if (result instanceof Error) reject(result)
              else resolve(result)
            })
            await settle(0)
          }
        })
      })
  const client = {
    venue: async () => initial,
    ...Object.fromEntries(
      ['updateVenue', 'createField', 'deleteField', 'decideVenueClaim'].map(
        method => [method, write(method)]
      )
    )
  } as unknown as TeamStationClient
  return { client, held }
}

const SATURDAY = { weekday: 6, start: '08:00', end: '18:00' }
/** A day turned open in the venue's week: 9:00 AM to 5:00 PM. */
const opened = (weekday: number): VenueDetail['defaultHours'][number] => ({
  weekday,
  start: '09:00',
  end: '17:00'
})
/** The venue's one undated window of these hours. */
const existing = (
  hours: VenueDetail['defaultHours']
): NonNullable<VenueDetail['defaultWindows']> => [{ from: '0001-01-01', hours }]

/** The venue's week of default hours. */
const HOURS = 'Default hours from Existing hours'

/**
 * Turns a closed day of the venue's default hours open, types 9:00 AM to
 * 5:00 PM into it and leaves the week, so its save is asked.
 */
async function openDay(day: string): Promise<void> {
  await setHours(HOURS, day, '9am', '5pm')
}

/** Whether the default hours show this day open 9:00 AM to 5:00 PM. */
function showsOpen(day: string): boolean {
  return dayOn(HOURS, day) && dayHours(HOURS, day) === '9:00 AM to 5:00 PM'
}

/** The buttons drawn busy, but for an old one still fading out. */
const busyButtons = (): Element[] =>
  standing('[role="button"][aria-busy="true"]')

/** A co-owner's request, waiting for an owner to decide it. */
const REQUEST = {
  id: 'vcl_b',
  leagueId: 'lea_b',
  leagueName: 'Demo League B',
  kind: 'coOwner' as const,
  status: 'pending' as const,
  requestedAt: '2027-04-01T00:00:00.000Z',
  approvesAt: '2027-04-08T12:00:00.000Z'
}

/** The line directly under a section's header. */
const underHeader = (header: string): string | null | undefined =>
  headerRowOf(header).nextElementSibling?.textContent

/** Whether the control named so is drawn disabled. */
const disabled = (label: string): boolean =>
  find(label)!.getAttribute('aria-disabled') === 'true'

/** The hero's own buttons: none of them adds or changes the photo now. */
const heroPhotoButtons = (): Element[] =>
  [...document.querySelectorAll('[role="button"]')].filter(node =>
    ['Add photo', 'Change photo'].includes(node.textContent ?? '')
  )

const owner = (canEdit = true): VenueDetail['rights'] => ({
  canEdit,
  owns: canEdit,
  claimLeagues: [],
  canClaim: false,
  canRequest: false,
  claimBlocked: null,
  leaveClaimIds: ['vcl_a'],
  canRemoveOwners: false,
  decidableClaimIds: []
})

/**
 * The notices the screen hands the shell's toast, in order, and the prop
 * that takes them.
 */
function toasts(): {
  shown: string[]
  /** Those of them that say a write failed. */
  failed: string[]
  handleNotice: (message: string, tone?: 'error') => void
} {
  const shown: string[] = []
  const failed: string[] = []
  return {
    shown,
    failed,
    handleNotice: (message, tone) => {
      shown.push(message)
      if (tone === 'error') failed.push(message)
    }
  }
}

/** What the page says as an error, a dialog's own included, in order. */
const alerts = (): string[] =>
  standing('[role="alert"]').map(node => node.textContent ?? '')

/** Whether an element is in a dialog rather than on the page. */
const inDialog = (node: Element): boolean =>
  node.closest('[role="dialog"], [aria-modal="true"]') != null

describe('the venue screen', () => {
  it('keeps its field rows readable on a dark shared card', async () => {
    const venue = venueDetail({
      // Two, so each has its Delete.
      fields: [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })],
      claims: [
        {
          id: 'vcl_b',
          leagueId: 'lea_b',
          leagueName: 'Demo League B',
          kind: 'coOwner',
          status: 'pending',
          requestedAt: '2027-04-01T00:00:00.000Z',
          approvesAt: '2027-04-08T12:00:00.000Z'
        }
      ],
      rights: { ...owner(), decidableClaimIds: ['vcl_b'] }
    })
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <VenueScreen
          client={fakeClient(venue).client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      </ScopedThemeProvider>
    )
    await settle()
    expect(rowTextColor(venueField().name)).equals('rgb(31, 36, 24)')
    expect(rowTextColor('Delete')).equals('rgb(186, 26, 26)')
    // Approve reads its colour inside the card, as Decline does.
    expect(rowTextColor('Approve')).equals('rgb(36, 113, 61)')
    // The settings card and each window's are shared cards too.
    expect(rowTextColor('Size switch time')).equals('rgb(31, 36, 24)')
    const midnight = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="week-axis"] *')
    ].find(node => node.children.length === 0 && node.textContent === '12a')!
    // The week is inside its window's card: its hours read in the card's own
    // colour for details.
    expect(getComputedStyle(midnight).color).equals('rgb(87, 93, 84)')
    expect(rowTextColor('Existing hours')).equals('rgb(31, 36, 24)')
  })
  afterEach(unmount)

  it('reads plainly: approval dates and size lists', () => {
    expect(approvalLabel('2027-04-08T12:00:00Z')).equals(
      'approved automatically on Apr 8, 2027'
    )
    // Every row asks on every draw: the formatter is not made for each.
    const { DateTimeFormat } = Intl
    let made = 0
    Intl.DateTimeFormat = function (...args: unknown[]) {
      made++
      return new DateTimeFormat(...(args as []))
    } as unknown as typeof DateTimeFormat
    try {
      approvalLabel('2027-04-09T12:00:00Z')
    } finally {
      Intl.DateTimeFormat = DateTimeFormat
    }
    expect(made).equals(0)
    expect(sizesLabel(['46/60', '50/70'])).equals('46/60 · 50/70')
    expect(sizesLabel(['T-ball', '46/60'])).equals('T-ball · 46/60')
  })

  it('reads the venue again on coming back from its field', async () => {
    const { client, calls } = fakeClient(venueDetail(), () => venueDetail())
    await mount(
      <CoverableScene>
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      </CoverableScene>
    )
    expect(calls.venue).length(1)
    await coverAndReveal()
    await settle()
    expect(calls.venue).length(2)
  })

  it('shows hours saved elsewhere on a reveal with nothing saving, and keeps its own saved while the reveal read', async () => {
    const venue = venueDetail({
      rights: owner(),
      defaultWindows: existing([SATURDAY])
    })
    const reads: Array<(answer: VenueDetail) => Promise<void>> = []
    const writes: Held[] = []
    let loaded = false
    const settled = async (finish: () => void): Promise<void> => {
      await act(async () => {
        finish()
      })
      await settle(0)
    }
    const client = {
      venue: async (): Promise<VenueDetail> => {
        if (!loaded) {
          loaded = true
          return venue
        }
        return await new Promise(resolve => {
          reads.push(async answer => {
            await settled(() => {
              resolve(answer)
            })
          })
        })
      },
      updateVenue: async (...args: unknown[]): Promise<VenueDetail> =>
        await new Promise(resolve => {
          writes.push({
            method: 'updateVenue',
            args,
            answer: async result => {
              await settled(() => {
                resolve(result as VenueDetail)
              })
            }
          })
        })
    } as unknown as TeamStationClient
    await mount(
      <CoverableScene>
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      </CoverableScene>
    )
    // Back from a field, nothing saving: Monday, opened by a co-owner on
    // another device, shows.
    await coverAndReveal()
    await reads[0]({
      ...venue,
      defaultWindows: existing([opened(1), SATURDAY])
    })
    expect(showsOpen('Monday')).equals(true)
    // Back again, and Tuesday saved while that read is out: the read may
    // predate the save, so the hours stay as saved.
    await coverAndReveal()
    await openDay('Tuesday')
    expect(writes).length(1)
    await writes[0].answer({
      ...venue,
      defaultWindows: existing([opened(1), opened(2), SATURDAY])
    })
    await reads[1]({
      ...venue,
      name: 'Example Park North',
      defaultWindows: existing([opened(1), SATURDAY])
    })
    expect(text()).includes('Example Park North')
    expect(showsOpen('Monday')).equals(true)
    expect(showsOpen('Tuesday')).equals(true)
  })

  it('shows a load failure and retries', async () => {
    const { client, calls } = fakeClient(new Error('Not found'), () =>
      venueDetail()
    )
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(text()).includes('Not found')
    await press('Retry')
    await settle()
    expect(calls.venue).length(2)
    expect(text()).includes('Example Park')
  })

  it('says no more why it could not load once Retry has loaded it', async () => {
    await loadErrorGoesWithRetry(async () => {
      await mount(
        <VenueScreen
          client={fakeClient(new Error('Not found')).client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
    })
  })

  it('draws the venue on a read-only Google map, even for its owner', async () => {
    const { client } = fakeClient(
      venueDetail({
        rights: owner(),
        map: {
          latitude: 40.03,
          longitude: -75.23,
          googleMapsApiKey: 'placeholder-key'
        }
      })
    )
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(pinMapDrawn()).deep.equals({
      config: {
        latitude: 40.03,
        longitude: -75.23,
        key: 'placeholder-key',
        editable: false,
        timeoutMs: 15000
      },
      foreignTiles: false
    })
  })

  it('claims a Google place for the person’s one league and opens the new venue', async () => {
    const place = venueDetail({
      id: null,
      rights: {
        ...owner(false),
        leaveClaimIds: [],
        canClaim: true,
        claimLeagues: [{ id: 'lea_a', name: 'Demo League A' }]
      }
    })
    const opened: string[] = []
    const { client, calls } = fakeClient(place, () =>
      venueDetail({ id: 'ven_new' })
    )
    const directions: string[] = []
    await mount(
      <VenueScreen
        client={client}
        placeId="example-park"
        onOpenField={() => undefined}
        onClaimed={id => opened.push(id)}
        openDirections={async address => {
          directions.push(address)
        }}
      />
    )
    expect(calls.venueForPlace).deep.equals([['example-park']])
    expect(text()).includes('Unclaimed')
    expect(text()).includes('approved after 7 days')
    expect(text()).not.includes('Fields')
    await tapLabel('Directions to 1 Example Way, Demo City')
    expect(directions).deep.equals(['1 Example Way, Demo City'])
    await press('Claim')
    await settle()
    expect(calls.claimPlace).deep.equals([['example-park', 'lea_a']])
    expect(opened).deep.equals(['ven_new'])
  })

  it('asks which league when the person runs several, and explains a blocked claim', async () => {
    const venue = venueDetail({
      rights: {
        ...owner(false),
        leaveClaimIds: [],
        canClaim: true,
        claimLeagues: [
          { id: 'lea_a', name: 'Demo League A' },
          { id: 'lea_c', name: 'Demo League C' }
        ]
      }
    })
    const { client, calls } = fakeClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    await press('Claim')
    await press('Demo League C')
    await settle()
    expect(calls.claimVenue).deep.equals([['ven_demo', 'lea_c']])
    expect(toast.shown).deep.equals([
      'Claimed. The claim is approved in 7 days, or sooner by a site administrator.'
    ])
    await unmount()
    const blocked = fakeClient(
      venueDetail({
        claims: [
          {
            id: 'vcl_b',
            leagueId: 'lea_b',
            leagueName: 'Demo League B',
            kind: 'claim',
            status: 'pending',
            requestedAt: '2027-04-01T00:00:00.000Z',
            approvesAt: '2027-04-08T00:00:00.000Z'
          }
        ],
        rights: {
          ...owner(false),
          leaveClaimIds: [],
          claimBlocked: 'Another league has claimed this venue.'
        }
      })
    )
    await mount(
      <VenueScreen
        client={blocked.client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(text()).includes('Another league has claimed this venue.')
    expect(text()).includes('Claim pending')
    expect(hasLabel('Claim')).equals(false)
  })

  it('sends a request to co-own, and shows a failed one', async () => {
    const venue = venueDetail({
      owners: [{ claimId: 'vcl_b', leagueId: 'lea_b', name: 'Demo League B' }],
      rights: {
        ...owner(false),
        leaveClaimIds: [],
        canRequest: true,
        claimLeagues: [{ id: 'lea_a', name: 'Demo League A' }]
      }
    })
    const { client } = fakeClient(venue, () => new Error('Already requested'))
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    expect(text()).includes('Demo League B')
    await press('Request to co-own')
    await settle()
    expect(toast.failed).deep.equals(['Already requested'])
    expect(alerts()).deep.equals([])
  })

  it('approves and declines requests for whoever may decide them', async () => {
    const request = {
      id: 'vcl_b',
      leagueId: 'lea_b',
      leagueName: 'Demo League B',
      kind: 'coOwner' as const,
      status: 'pending' as const,
      requestedAt: '2027-04-01T00:00:00.000Z',
      approvesAt: '2027-04-08T12:00:00.000Z'
    }
    const venue = venueDetail({
      owners: [{ claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }],
      claims: [request],
      rights: { ...owner(), decidableClaimIds: ['vcl_b'] }
    })
    const { client, calls } = fakeClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    expect(text()).includes(
      'Request to co-own · approved automatically on Apr 8, 2027'
    )
    await press('Approve Demo League B')
    await settle()
    await press('Decline Demo League B')
    await settle()
    expect(calls.decideVenueClaim).deep.equals([
      ['ven_demo', 'vcl_b', 'approve'],
      ['ven_demo', 'vcl_b', 'reject']
    ])
    expect(toast.shown).deep.equals([
      'Demo League B: approved.',
      'Demo League B: declined.'
    ])
  })

  it('confirms leaving, withdrawing and removing, and changes nothing when cancelled', async () => {
    const venue = venueDetail({
      owners: [
        { claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' },
        { claimId: 'vcl_b', leagueId: 'lea_b', name: 'Demo League B' }
      ],
      claims: [
        {
          id: 'vcl_c',
          leagueId: 'lea_c',
          leagueName: 'Demo League C',
          kind: 'coOwner',
          status: 'pending',
          requestedAt: '2027-04-01T00:00:00.000Z',
          approvesAt: '2027-04-08T00:00:00.000Z'
        }
      ],
      rights: {
        ...owner(),
        leaveClaimIds: ['vcl_a', 'vcl_c'],
        canRemoveOwners: true
      }
    })
    const { client, calls } = fakeClient(venue)
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    // Demo League C's claim is still pending: counted beside the owners.
    expect(text()).includes('Owners2 · 1 pending')
    await press('Leave Demo League A')
    await press('Cancel')
    expect(calls.endVenueClaim).equals(undefined)
    await press('Leave Demo League A')
    await tapText('Leave')
    await settle()
    expect(calls.endVenueClaim).deep.equals([['ven_demo', 'vcl_a']])
    await press('Remove Demo League B')
    await tapText('Remove')
    await settle()
    await press('Withdraw Demo League C')
    await tapText('Withdraw')
    await settle()
    expect(calls.endVenueClaim.map(args => args[1])).deep.equals([
      'vcl_a',
      'vcl_b',
      'vcl_c'
    ])
  })

  it('lists fields to open, and lets an owner add and delete them', async () => {
    const opened: string[] = []
    const venue = venueDetail({
      fields: [venueField()],
      rights: owner()
    })
    const { client, calls } = fakeClient(venue, method =>
      method === 'createField'
        ? venueDetail({
            fields: [
              venueField(),
              venueField({ id: 'fld_two', name: 'Field 2' })
            ],
            rights: owner()
          })
        : venue
    )
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={(venueId, fieldId) => opened.push(`${venueId}/${fieldId}`)}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    expect(text()).includes('46/60 · 50/70')
    // Add is the list's last row, under the field.
    expect(addFieldControls()).deep.equals(['addAdd fieldchevron_right'])
    // The venue's only field has no Delete, and opens from its chevron.
    expect(hasLabel('Delete Field 1')).equals(false)
    expect(find('Open Field 1')!.textContent).includes('chevron_right')
    await press('Open Field 1')
    expect(opened).deep.equals(['ven_demo/fld_one'])
    await press('Add field')
    expect(hasLabel('Add field')).equals(true)
    await fill('Field name', 'Field 2')
    await tapLabel('50/70')
    await tapLabel('55/80')
    await tapLabel('55/80')
    await tapLabel('46/60')
    await tapText('Add field')
    await settle()
    expect(calls.createField).deep.equals([
      ['ven_demo', { name: 'Field 2', sizes: ['46/60', '50/70'] }]
    ])
    expect(toast.shown).deep.equals(['Field 2 added.'])
    expect(text()).not.includes('Field 2 added.')
    // With two, each has its Delete.
    expect(hasLabel('Delete Field 2')).equals(true)
    expect(find('Open Field 1')!.textContent).not.includes('chevron_right')
    await press('Delete Field 1')
    await tapText('Delete')
    await settle()
    expect(calls.deleteField).deep.equals([['ven_demo', 'fld_one']])
  })

  it('shows an empty venue’s owner an Add field row in place of the header’s Add', async () => {
    const { client, calls } = fakeClient(
      venueDetail({ rights: owner() }),
      method =>
        method === 'createField'
          ? venueDetail({
              fields: [venueField({ name: 'Practice area', sizes: [] })],
              rights: owner()
            })
          : venueDetail({ rights: owner() })
    )
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(addFieldControls()).deep.equals(['addAdd fieldchevron_right'])
    expect(text()).not.includes('No fields')
    await press('Add field')
    await press('Cancel')
    expect(calls.createField).equals(undefined)
    await press('Add field')
    // T-ball and 46/60 are two choices.
    expect(hasLabel('T-ball')).equals(true)
    expect(hasLabel('46/60')).equals(true)
    expect(text()).includes('Leave them unchecked for a practice-only field.')
    await fill('Field name', 'Practice area')
    await tapText('Add field')
    await settle()
    expect(calls.createField).deep.equals([
      ['ven_demo', { name: 'Practice area', sizes: [] }]
    ])
    expect(text()).includes('Practice areaPractice only')
    expect(addFieldControls()).deep.equals(['addAdd fieldchevron_right'])
    await unmount()
    const reader = fakeClient(venueDetail())
    await mount(
      <VenueScreen
        client={reader.client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(text()).includes('No fields have been set up here yet.')
    expect(hasLabel('Add field')).equals(false)
  })

  it('adds fields from the list’s last row alone, and offers no Delete on a venue’s only field', async () => {
    // A first claimant still waiting edits the venue without owning it.
    const venue = venueDetail({
      fields: [venueField()],
      rights: { ...owner(), owns: false }
    })
    await mount(
      <VenueScreen
        client={fakeClient(venue).client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    const header = headerRowOf('Fields')
    expect(header.querySelector('[role="button"]')).equals(null)
    expect(
      document.querySelector('[data-testid="settings-pill-header-action"]')
    ).equals(null)
    const add = find('Add field')!
    expect(before(find('Open Field 1')!, add)).equals(true)
    expect(hasLabel('Delete Field 1')).equals(false)
    await unmount()
    // Anyone else opens the fields and adds or deletes none.
    const reader = venueDetail({
      fields: [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    })
    await mount(
      <VenueScreen
        client={fakeClient(reader).client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(hasLabel('Add field')).equals(false)
    expect(hasLabel('Delete Field 1')).equals(false)
    expect(hasLabel('Delete Field 2')).equals(false)
    expect(find('Open Field 2')!.textContent).includes('chevron_right')
    expect(text()).not.includes('No fields have been set up here yet.')
  })

  it('saves the timed venue closures and retains the entry on failure', async () => {
    const detail = venueDetail({
      rights: owner(),
      defaultTimedBlackouts: [
        { date: '2027-04-04', start: '09:00', end: '13:00' }
      ]
    })
    const { client, calls } = fakeClient(
      detail,
      () => new Error('Save refused')
    )
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    await press('Remove blackout Sunday, April 4, 2027, 9:00 AM – 1:00 PM')
    await settle()
    expect(calls.updateVenue).deep.equals([
      ['ven_demo', { defaultTimedBlackouts: [] }]
    ])
    expect(text()).includes('Save refused')
    expect(text()).includes('Apr 4, 9:00 AM – 1:00 PM')
  })

  it('saves the size switch time, default hours, blackouts and photo', async () => {
    const venue = venueDetail({
      rights: owner(),
      photoUrl: 'https://images.example.test/venue-640.png',
      defaultBlackouts: rangeDates('2027-07-03', '2027-07-05')
    })
    const { client, calls } = fakeClient(venue)
    let picked = 0
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        pickPhoto={async () => {
          picked++
          return picked === 1
            ? { contentType: 'image/png', base64: 'AAAA' }
            : null
        }}
      />
    )
    await press('Change size switch time')
    await fill('Minutes', '30')
    await tapText('Save')
    await settle()
    // A day turned on is open all day, saved after the idle.
    await toggleDay(HOURS, 'Tuesday')
    expect(dayHours(HOURS, 'Tuesday')).equals('12:00 AM to 12:00 AM')
    await settle(1600)
    // Its blackouts list as ranges; a new range joins them.
    expect(text()).includes('Jul 3 – Jul 5 · 3 days')
    await press('Add blackout dates')
    await chooseDateRange('2026-12-20', '2027-01-02')
    await settle()
    expect(document.querySelector('[data-testid="place-photo"]')).not.equals(
      null
    )
    await press('Change Example Park photo')
    await settle()
    await press('Change Example Park photo')
    await settle()
    expect(calls.updateVenue).deep.equals([
      ['ven_demo', { sizeSwitchMinutes: 30 }],
      [
        'ven_demo',
        {
          defaultWindows: [
            {
              from: '0001-01-01',
              hours: [
                { weekday: 2, start: '00:00', end: '24:00' },
                { weekday: 6, start: '08:00', end: '18:00' }
              ]
            }
          ]
        }
      ],
      [
        'ven_demo',
        {
          defaultBlackouts: [
            ...rangeDates('2026-12-20', '2027-01-02'),
            ...rangeDates('2027-07-03', '2027-07-05')
          ]
        }
      ],
      ['ven_demo', { photo: { contentType: 'image/png', base64: 'AAAA' } }]
    ])
  })

  it('sends one settings save at a time, joins those asked meanwhile, and shows each change at once', async () => {
    const venue = venueDetail({ rights: owner() })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    await openDay('Tuesday')
    await openDay('Wednesday')
    await openDay('Thursday')
    // One request in flight, and the week shows every day from its press.
    expect(held.map(each => each.method)).deep.equals(['updateVenue'])
    expect(held[0].args).deep.equals([
      'ven_demo',
      { defaultWindows: existing([opened(2), SATURDAY]) }
    ])
    expect(showsOpen('Wednesday')).equals(true)
    expect(showsOpen('Thursday')).equals(true)
    expect(weekProps(HOURS).saving).equals(true)
    expect(weekBusy(HOURS)).equals(true)
    await held[0].answer({
      ...venue,
      defaultWindows: existing([opened(2), SATURDAY])
    })
    expect(toast.shown).deep.equals(['Hours saved.'])
    // The two asked meanwhile go as one request after it, the latest.
    expect(held).length(2)
    expect(held[1].args).deep.equals([
      'ven_demo',
      {
        defaultWindows: existing([opened(2), opened(3), opened(4), SATURDAY])
      }
    ])
    expect(showsOpen('Thursday')).equals(true)
    expect(weekProps(HOURS).saving).equals(true)
    await held[1].answer({
      ...venue,
      defaultWindows: existing([opened(2), opened(3), opened(4), SATURDAY])
    })
    // Each answer's notice goes to the shell's toast, over the page: no line
    // of the screen's own moves the week.
    expect(toast.shown).deep.equals(['Hours saved.', 'Hours saved.'])
    expect(text()).not.includes('Hours saved.')
    expect(showsOpen('Tuesday')).equals(true)
    expect(weekProps(HOURS).saving).equals(false)
    expect(weekBusy(HOURS)).equals(false)
  })

  it('keeps a blackout save and an hours save both, the second built on the first’s answer', async () => {
    const venue = venueDetail({
      rights: owner(),
      defaultBlackouts: rangeDates('2027-07-03', '2027-07-05')
    })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    await press('Remove blackout Saturday, July 3, 2027 – Monday, July 5, 2027')
    expect(held[0].args).deep.equals(['ven_demo', { defaultBlackouts: [] }])
    // The blackout shows gone at once, and adding one stays open.
    expect(text()).not.includes('Jul 3 – Jul 5')
    expect(find('Add blackout dates')).not.equals(undefined)
    // A blackout's save marks nothing on the week.
    expect(weekProps(HOURS).saving).equals(false)
    await openDay('Tuesday')
    expect(held).length(1)
    expect(weekProps(HOURS).saving).equals(true)
    // The blackout's answer carries the old hours: the week keeps the new.
    await held[0].answer({ ...venue, defaultBlackouts: [] })
    expect(showsOpen('Tuesday')).equals(true)
    expect(held[1].args).deep.equals([
      'ven_demo',
      { defaultWindows: existing([opened(2), SATURDAY]) }
    ])
    await held[1].answer({
      ...venue,
      defaultBlackouts: [],
      defaultWindows: existing([opened(2), SATURDAY])
    })
    expect(showsOpen('Tuesday')).equals(true)
    expect(text()).not.includes('Jul 3 – Jul 5')
    expect(toast.shown).deep.equals(['Blackout days saved.', 'Hours saved.'])
  })

  it('keeps the new hours when a field’s delete answers last with the old ones', async () => {
    const venue = venueDetail({
      rights: owner(),
      // Two, so the first can be deleted.
      fields: [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    })
    const { client, held } = heldClient(venue)
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    await press('Delete Field 1')
    await tapText('Delete')
    await openDay('Tuesday')
    expect(held.map(each => each.method)).deep.equals([
      'deleteField',
      'updateVenue'
    ])
    await held[1].answer({
      ...venue,
      defaultWindows: existing([opened(2), SATURDAY])
    })
    // The delete was read before the hours were saved, and answers last.
    await held[0].answer({ ...venue, fields: [venue.fields[1]] })
    expect(hasLabel('Open Field 1')).equals(false)
    expect(showsOpen('Tuesday')).equals(true)
  })

  it('keeps a field just added when an hours save answers last without it', async () => {
    const venue = venueDetail({ rights: owner(), fields: [venueField()] })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    await openDay('Tuesday')
    await press('Add field')
    await fill('Field name', 'Field 2')
    await tapText('Add field')
    expect(held.map(each => each.method)).deep.equals([
      'updateVenue',
      'createField'
    ])
    await held[1].answer({
      ...venue,
      fields: [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    })
    await animationsEnd()
    expect(hasLabel('Field name')).equals(false)
    await held[0].answer({
      ...venue,
      defaultWindows: existing([opened(2), SATURDAY])
    })
    expect(hasLabel('Open Field 2')).equals(true)
    expect(showsOpen('Tuesday')).equals(true)
    expect(toast.shown).deep.equals(['Field 2 added.', 'Hours saved.'])
  })

  it('takes a claim decision’s claims and leaves the settings as the queue holds them', async () => {
    const request = {
      id: 'vcl_b',
      leagueId: 'lea_b',
      leagueName: 'Demo League B',
      kind: 'coOwner' as const,
      status: 'pending' as const,
      requestedAt: '2027-04-01T00:00:00.000Z',
      approvesAt: '2027-04-08T12:00:00.000Z'
    }
    const owners = [
      { claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }
    ]
    const venue = venueDetail({
      owners,
      claims: [request],
      rights: { ...owner(), decidableClaimIds: ['vcl_b'] },
      defaultBlackouts: rangeDates('2027-07-03', '2027-07-05')
    })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    await press('Remove blackout Saturday, July 3, 2027 – Monday, July 5, 2027')
    // A save in flight locks no decision.
    await press('Approve Demo League B')
    expect(held.map(each => each.method)).deep.equals([
      'updateVenue',
      'decideVenueClaim'
    ])
    const decided = {
      ...venue,
      owners: [
        ...owners,
        { claimId: 'vcl_b', leagueId: 'lea_b', name: 'Demo League B' }
      ],
      claims: [{ ...request, status: 'approved' as const }],
      rights: owner()
    }
    await held[1].answer(decided)
    expect(toast.shown).deep.equals(['Demo League B: approved.'])
    expect(text()).not.includes('Demo League B: approved.')
    expect(hasLabel('Approve Demo League B')).equals(false)
    expect(text()).not.includes('Jul 3 – Jul 5')
    // The blackout's answer, read before the decision, comes last.
    await held[0].answer({ ...venue, defaultBlackouts: [] })
    expect(hasLabel('Approve Demo League B')).equals(false)
    expect(text()).includes('Owners2')
    expect(text()).not.includes('Jul 3 – Jul 5')
  })

  it('keeps the look of its hours’ and blackouts’ controls while a claim is decided, their presses doing nothing', async () => {
    const venue = venueDetail({
      claims: [
        {
          id: 'vcl_b',
          leagueId: 'lea_b',
          leagueName: 'Demo League B',
          kind: 'coOwner',
          status: 'pending',
          requestedAt: '2027-04-01T00:00:00.000Z',
          approvesAt: '2027-04-08T12:00:00.000Z'
        }
      ],
      rights: { ...owner(), decidableClaimIds: ['vcl_b'] },
      defaultBlackouts: ['2027-07-04']
    })
    const { client, held } = heldClient(venue)
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    const controls = [
      'Remove Default hours from Existing hours',
      'Add date window',
      'Remove blackout Sunday, July 4, 2027',
      'Add blackout dates'
    ]
    const nodes = controls.map(label => find(label)!)
    const locked = (): boolean[] =>
      controls.map((label, at) => {
        const control = find(label)!
        expect(control, label).equals(nodes[at])
        expect(['', '1'], label).includes(getComputedStyle(control).opacity)
        return control.getAttribute('aria-disabled') === 'true'
      })
    expect(locked()).deep.equals([false, false, false, false])
    await press('Approve Demo League B')
    expect(locked()).deep.equals([true, true, true, true])
    await settle(250)
    expect(locked()).deep.equals([true, true, true, true])
    await press('Remove blackout Sunday, July 4, 2027')
    expect(held.map(each => each.method)).deep.equals(['decideVenueClaim'])
    await held[0].answer({ ...venue, claims: [] })
    expect(locked()).deep.equals([false, false, false, false])
  })

  it('takes a second change to its windows while the first is out', async () => {
    const venue = venueDetail({
      rights: owner(),
      defaultBlackouts: ['2027-07-04']
    })
    const { client, held } = heldClient(venue)
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    await openDay('Sunday')
    expect(held).length(1)
    expect(disabled('Add date window')).equals(false)
    expect(disabled(`Remove ${HOURS}`)).equals(false)
    await press(`Remove ${HOURS}`)
    const sent = held[0].args[1] as Partial<VenueDetail>
    await held[0].answer({ ...venue, ...sent })
    expect(held).length(2)
    expect(held[1].args).deep.equals(['ven_demo', { defaultWindows: [] }])
    await held[1].answer({ ...venue, defaultWindows: [] })
    expect(hasLabel(`Remove ${HOURS}`)).equals(false)
  })

  it('spaces its sections evenly, with room at the end, and brings and takes a refused save’s error', async () => {
    const venue = venueDetail({
      rights: owner(),
      defaultBlackouts: ['2027-07-04']
    })
    const { client, held } = heldClient(venue)
    const open = async (): Promise<void> => {
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
    }
    await open()
    const page = stackAround(find('Add blackout dates')!)
    expect(getComputedStyle(page).paddingBottom).equals('96px')
    for (const section of page.children)
      expect(section.innerHTML).not.equals('')
    const remove = async (answer: VenueDetail | Error): Promise<void> => {
      await press('Remove blackout Sunday, July 4, 2027')
      await held.at(-1)!.answer(answer)
    }
    await errorComesAndGoes(
      'Save refused',
      open,
      async () => {
        await remove(new Error('Save refused'))
      },
      async () => {
        await remove({ ...venue, defaultBlackouts: [] })
      }
    )
  })

  it('keeps the size switch dialog busy on its own change, and open with the error when it is refused', async () => {
    const venue = venueDetail({ rights: owner() })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    await press('Change size switch time')
    await fill('Minutes', '30')
    await tapText('Save')
    expect(held[0].args).deep.equals(['ven_demo', { sizeSwitchMinutes: 30 }])
    expect(busyButtons()).length(1)
    expect(hasLabel('Minutes')).equals(true)
    await held[0].answer({ ...venue, sizeSwitchMinutes: 30 })
    await animationsEnd()
    expect(hasLabel('Minutes')).equals(false)
    expect(toast.shown).deep.equals(['Size switch time saved.'])
    expect(text()).includes('30 minutes to change a field')
    await press('Change size switch time')
    await fill('Minutes', '45')
    await tapText('Save')
    expect(text()).includes('45 minutes to change a field')
    await held[1].answer(new Error('Too long'))
    expect(hasLabel('Minutes')).equals(true)
    expect(busyButtons()).length(0)
    // The dialog says why, alone: no line on the page and no notice.
    expect(alerts()).deep.equals(['Too long'])
    expect(inDialog(document.querySelector('[role="alert"]')!)).equals(true)
    expect(toast.shown).length(1)
    // Back on the time as last saved.
    expect(text()).includes('30 minutes to change a field')
    // The next try clears it, and closed before its answer it leaves the
    // failure to the page.
    await tapText('Save')
    expect(alerts()).deep.equals([])
    await tapText('Cancel')
    await animationsEnd()
    await held[2].answer(new Error('Still too long'))
    expect(alerts()).deep.equals(['Still too long'])
    expect(inDialog(document.querySelector('[role="alert"]')!)).equals(false)
    expect(toast.shown).length(1)
    // Opened again, the dialog has nothing old to say.
    await press('Change size switch time')
    expect(alerts()).deep.equals(['Still too long'])
  })

  it('passes the week the screen’s scroll, and fails an hours save back to the saved hours', async () => {
    const venue = venueDetail({ rights: owner() })
    const { client, held } = heldClient(venue)
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(await keyboardScrolls(HOURS)).deep.equals([
      [
        document.querySelector(`input[aria-label="${HOURS}: Monday starts"]`),
        16,
        true
      ]
    ])
    await openDay('Tuesday')
    expect(weekProps(HOURS).saving).equals(true)
    await held[0].answer(new Error('Hours refused'))
    expect(text()).includes('Hours refused')
    expect(weekProps(HOURS).saving).equals(false)
    expect(weekBusy(HOURS)).equals(false)
    expect(dayOn(HOURS, 'Tuesday')).equals(false)
  })

  it('saves the week’s burst pending as the screen goes, typed or toggled', async () => {
    const venue = venueDetail({ rights: owner() })
    const { client, calls } = fakeClient(venue)
    const show = async (): Promise<void> => {
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
    }
    await show()
    // A typed time, its field still focused.
    await typeTime(HOURS, 'Saturday', 'ends', '4pm')
    await unmount()
    await settle(0)
    expect(calls.updateVenue).deep.equals([
      [
        'ven_demo',
        {
          defaultWindows: existing([
            { weekday: 6, start: '08:00', end: '16:00' }
          ])
        }
      ]
    ])
    // A day turned off, within the idle.
    await show()
    await toggleDay(HOURS, 'Saturday')
    await unmount()
    await settle(0)
    expect(calls.updateVenue).length(2)
    expect(calls.updateVenue[1]).deep.equals([
      'ven_demo',
      { defaultWindows: existing([]) }
    ])
  })

  it('drops a burst in a window removed while its field has the focus', async () => {
    const venue = venueDetail({ rights: owner() })
    const { client, calls } = fakeClient(venue)
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    await typeTime(HOURS, 'Saturday', 'ends', '4pm')
    await press('Remove Default hours from Existing hours')
    await settle(0)
    expect(calls.updateVenue).deep.equals([
      ['ven_demo', { defaultWindows: [] }]
    ])
  })

  it('says a venue with no date windows is open every day, all day, in the blackout step’s empty style', async () => {
    const empty = 'No date windows: open every day, all day.'
    const show = async (
      defaultWindows: VenueDetail['defaultWindows']
    ): Promise<void> => {
      await mount(
        <VenueScreen
          client={
            fakeClient(venueDetail({ rights: owner(), defaultWindows })).client
          }
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
    }
    await show([])
    expect(showsLine(empty)).equals(true)
    expect(
      before(lineOf('Step 2: Date windows'), lineOf(empty)) &&
        before(lineOf(empty), lineOf('Step 3: Blackout dates'))
    ).equals(true)
    // Drawn as the Blackout dates step's empty line beneath it.
    const line = getComputedStyle(lineOf(empty))
    const blackouts = getComputedStyle(lineOf('No blackout days.'))
    for (const property of ['fontFamily', 'fontSize', 'color'] as const)
      expect(line[property], property).equals(blackouts[property])
    await unmount()
    // A window with every day off is a window: it shows, closing every day.
    await show(existing([]))
    expect(showsLine(empty)).equals(false)
    expect(hasLabel(`Remove ${HOURS}`)).equals(true)
  })

  it('numbers an owner’s steps, each date step with its sentence under its one header', async () => {
    // An owner who also runs a league with no claim on the venue.
    const venue = venueDetail({
      fields: [venueField()],
      owners: [{ claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }],
      claims: [REQUEST],
      rights: {
        ...owner(),
        canRequest: true,
        claimLeagues: [{ id: 'lea_c', name: 'Demo League C' }],
        decidableClaimIds: ['vcl_b']
      }
    })
    await mount(
      <VenueScreen
        client={fakeClient(venue).client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(sectionHeaders()).deep.equals([
      'Step 1: Fields',
      'Step 2: Date windows',
      'Step 3: Blackout dates',
      'Venue settings',
      'Requests',
      'Owners',
      'Map'
    ])
    // The claim text stays above the steps.
    expect(before(find('Request to co-own')!, lineOf('Step 1: Fields'))).equals(
      true
    )
    // The Fields step keeps its count.
    expect(
      headerRowOf('Step 1: Fields').querySelector(
        '[data-testid="settings-pill-count"]'
      )?.textContent
    ).equals('1')
    expect(addFieldControls()).deep.equals(['addAdd fieldchevron_right'])
    expect(underHeader('Step 2: Date windows')).equals(
      'Fields use these hours unless they set their own.'
    )
    expect(underHeader('Step 3: Blackout dates')).equals(
      'Every field here is closed on these days.'
    )
    expect(showsLine('Time Windows')).equals(false)
    expect(showsLine('Default blackout days')).equals(false)
    // Venue settings keeps the size switch time alone.
    expect(
      before(lineOf('Venue settings'), find('Change size switch time')!) &&
        before(find('Change size switch time')!, lineOf('Requests'))
    ).equals(true)
  })

  it('shows a pending first claimant its sections unnumbered, and another league’s admin no venue dates', async () => {
    // The first claim is the person's own, still pending: they set the venue
    // up, but do not own it yet.
    const claimant = venueDetail({
      fields: [venueField()],
      claims: [{ ...REQUEST, id: 'vcl_a', kind: 'claim' }],
      rights: { ...owner(), owns: false, leaveClaimIds: ['vcl_a'] }
    })
    await mount(
      <VenueScreen
        client={fakeClient(claimant).client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(sectionHeaders()).deep.equals([
      'Fields',
      'Date windows',
      'Blackout dates',
      'Venue settings',
      'Owners',
      'Map'
    ])
    expect(disabled('Add date window')).equals(false)
    expect(disabled('Add blackout dates')).equals(false)
    expect(hasLabel('Add Example Park photo')).equals(true)
    await unmount()
    // Another league's admin: the co-own text, Fields, Owners and Map.
    const other = venueDetail({
      fields: [venueField()],
      owners: [{ claimId: 'vcl_b', leagueId: 'lea_b', name: 'Demo League B' }],
      rights: {
        ...owner(false),
        leaveClaimIds: [],
        canRequest: true,
        claimLeagues: [{ id: 'lea_a', name: 'Demo League A' }]
      }
    })
    await mount(
      <VenueScreen
        client={fakeClient(other).client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(sectionHeaders()).deep.equals(['Fields', 'Owners', 'Map'])
    expect(text()).includes('Ask to co-own it')
    expect(find('Add date window')).equals(undefined)
    expect(find('Add blackout dates')).equals(undefined)
    expect(hasLabel('Add Example Park photo')).equals(false)
  })

  it('lists no league’s times, which each field keeps on its own screen, its only Main field’s included', async () => {
    for (const fields of [
      [venueField()],
      [venueField({ name: MAIN_FIELD, sizes: [] })]
    ]) {
      const { client } = fakeClient(
        venueDetail({
          fields,
          owners: [
            { claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }
          ],
          rights: owner()
        })
      )
      const reads: unknown[][] = []
      client.leagueTimes = async (...args) => {
        reads.push(args)
        throw new Error('Not on the venue screen')
      }
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
      expect(sectionHeaders()[0], fields[0].name).equals('Step 1: Fields')
      expect(sectionHeaders()).not.includes('League time windows')
      expect(text()).not.includes('League time windows')
      expect(text()).not.includes('Add time windows')
      expect(reads).deep.equals([])
      await unmount()
    }
  })

  it('adds and changes its photo in place for an editor, locked while a claim is decided', async () => {
    for (const photoUrl of [
      null,
      'https://images.example.test/venue-640.png'
    ]) {
      const venue = venueDetail({
        photoUrl,
        claims: [REQUEST],
        rights: { ...owner(), decidableClaimIds: ['vcl_b'] }
      })
      const { client, held } = heldClient(venue)
      let picked = 0
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
          pickPhoto={async () => {
            picked++
            return { contentType: 'image/png', base64: 'AAAA' }
          }}
        />
      )
      const photo =
        photoUrl == null
          ? 'Add Example Park photo'
          : 'Change Example Park photo'
      expect(heroPhotoButtons()).deep.equals([])
      expect(disabled(photo)).equals(false)
      await press('Approve Demo League B')
      expect(disabled(photo)).equals(true)
      await press(photo)
      expect(picked).equals(0)
      await held[0].answer({ ...venue, claims: [] })
      expect(disabled(photo)).equals(false)
      await press(photo)
      await settle(0)
      expect(picked).equals(1)
      expect(held.map(each => [each.method, each.args])).deep.equals([
        ['decideVenueClaim', ['ven_demo', 'vcl_b', 'approve']],
        [
          'updateVenue',
          ['ven_demo', { photo: { contentType: 'image/png', base64: 'AAAA' } }]
        ]
      ])
      await unmount()
    }
    // Someone who cannot edit the venue sees its photo, and nothing to press.
    await mount(
      <VenueScreen
        client={fakeClient(venueDetail()).client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(heroPhotoButtons()).deep.equals([])
    expect(hasLabel('Add Example Park photo')).equals(false)
    expect(hasLabel('Change Example Park photo')).equals(false)
    expect(
      document.querySelector('[data-testid="place-photo-empty"]')
    ).not.equals(null)
  })

  it('keeps a week’s typed hours as a decision takes its request off the page', async () => {
    const venue = venueDetail({
      owners: [{ claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }],
      claims: [REQUEST],
      rights: { ...owner(), decidableClaimIds: ['vcl_b'] }
    })
    const { client, held } = heldClient(venue)
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    // Typed, still focused, not yet saved.
    await typeTime(HOURS, 'Saturday', 'ends', '4pm')
    const typed = weekField(HOURS, 'Saturday', 'ends')
    await press('Approve Demo League B')
    await held[0].answer({
      ...venue,
      owners: [
        ...venue.owners,
        { claimId: 'vcl_b', leagueId: 'lea_b', name: 'Demo League B' }
      ],
      claims: [],
      rights: owner()
    })
    expect(sectionHeaders()).not.includes('Requests')
    // The same week, never drawn anew, with its draft.
    expect(document.contains(typed)).equals(true)
    expect(weekField(HOURS, 'Saturday', 'ends')).equals(typed)
    await leaveWeek()
    expect(held.map(each => [each.method, each.args])).deep.equals([
      ['decideVenueClaim', ['ven_demo', 'vcl_b', 'approve']],
      [
        'updateVenue',
        [
          'ven_demo',
          {
            defaultWindows: existing([
              { weekday: 6, start: '08:00', end: '16:00' }
            ])
          }
        ]
      ]
    ])
  })
})

/** One league's use of the venue, as the venue answers it to its admin. */
const use = (league: 'a' | 'b', fieldIds: string[] = []): VenueUse => ({
  leagueId: `lea_${league}`,
  leagueName: `Demo League ${league.toUpperCase()}`,
  fieldIds
})

const CLAIM_TEXT =
  'Claim this venue for your league to set up its available field times and to prevent conflicts with other leagues. A site administrator is told, and the claim is approved after 7 days unless they decide sooner.'

/** Rights of an admin of leagues that may claim the venue. */
const claimer = (): VenueDetail['rights'] => ({
  ...venueDetail().rights,
  canClaim: true,
  claimLeagues: [{ id: 'lea_a', name: 'Demo League A' }]
})

/** Rights of a first claimant still waiting, who edits the venue. */
const waiting = (): VenueDetail['rights'] => ({ ...owner(), owns: false })

/** One use write the screen sent, answered or refused when the test says. */
interface UseWrite<Answer = VenueUse> {
  args: unknown[]
  answer: (result: Answer | Error) => Promise<void>
}

/** A request kept in `writes`, answered or refused when the test says. */
async function heldWrite<Answer>(
  writes: Array<UseWrite<Answer>>,
  args: unknown[]
): Promise<Answer> {
  return await new Promise((resolve, reject) => {
    writes.push({
      args,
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

/** A use write's change: this one field turned on, or off. */
const turned = (
  fieldId: string,
  on: boolean
): { addedFieldIds: string[]; removedFieldIds: string[] } => ({
  addedFieldIds: on ? [fieldId] : [],
  removedFieldIds: on ? [] : [fieldId]
})

/**
 * A client whose venue loads from `loads`, one a read, the last again; whose
 * use writes, field deletes and claims wait for the test; and that records
 * any league or setup read.
 */
function usingClient(...loads: VenueDetail[]): {
  client: TeamStationClient
  writes: UseWrite[]
  /** Each field delete and claim, as `[method, ...args]`. */
  others: Array<UseWrite<VenueDetail>>
  reads: string[]
} {
  const writes: UseWrite[] = []
  const others: Array<UseWrite<VenueDetail>> = []
  const reads: string[] = []
  let read = 0
  const client = {
    venue: async () => loads[Math.min(read++, loads.length - 1)],
    saveVenueUse: async (...args: unknown[]): Promise<VenueUse> =>
      await heldWrite(writes, args),
    ...Object.fromEntries(
      ['deleteField', 'claimVenue'].map(method => [
        method,
        async (...args: unknown[]) => await heldWrite(others, [method, ...args])
      ])
    ),
    ...Object.fromEntries(
      ['scheduleSetup', 'group'].map(method => [
        method,
        async () => {
          reads.push(method)
          return await new Promise(() => undefined)
        }
      ])
    )
  } as unknown as TeamStationClient
  return { client, writes, others, reads }
}

/** The switch named so: a checkbox on the web, its state its own. */
const switchOf = (label: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!

/** Whether the switch named so reads on. */
const on = (label: string): boolean => switchOf(label).checked

/** Whether the switch or the control named so is held from a press. */
const held = (label: string): boolean =>
  document.querySelector(`input[aria-label="${label}"]`) != null
    ? switchOf(label).disabled
    : disabled(label)

describe('a league’s use of a venue it does not own', () => {
  afterEach(unmount)
  const VENUE = 'Use this venue for scheduling'

  it('uses a venue with one field through the venue’s one switch, above the claim text', async () => {
    for (const name of ['Main field', 'North Diamond']) {
      const field = venueField({ id: 'fld_main', name, sizes: [] })
      const {
        client,
        writes,
        reads: asked
      } = usingClient(
        venueDetail({ fields: [field], rights: claimer(), uses: [use('a')] })
      )
      const opened: unknown[][] = []
      const toast = toasts()
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={(...args) => opened.push(args)}
          onClaimed={() => undefined}
          onNotice={toast.handleNotice}
        />
      )
      // Off until the league turns it on, in a card above the claim text.
      expect(on(VENUE), name).equals(false)
      expect(text()).includes(CLAIM_TEXT)
      expect(before(find(VENUE)!, lineOf(CLAIM_TEXT))).equals(true)
      expect(before(find(VENUE)!, find(`Open ${name}`)!)).equals(true)
      expect(hasLabel('League')).equals(false)
      // Its field's row has no switch, keeps its chevron and opens it, for
      // the admin's one league.
      expect(hasLabel(`Use ${name} for scheduling`)).equals(false)
      expect(find(`Open ${name}`)!.textContent).includes('chevron_right')
      await press(`Open ${name}`)
      expect(opened).deep.equals([['ven_demo', 'fld_main', 'lea_a']])
      // On from the press, held still while it saves.
      await press(VENUE)
      expect(on(VENUE)).equals(true)
      expect(held(VENUE)).equals(true)
      expect(writes.map(write => write.args)).deep.equals([
        ['lea_a', 'ven_demo', turned('fld_main', true)]
      ])
      await writes[0].answer(use('a', ['fld_main']))
      expect(on(VENUE)).equals(true)
      expect(held(VENUE)).equals(false)
      await press(VENUE)
      expect(writes[1].args).deep.equals([
        'lea_a',
        'ven_demo',
        turned('fld_main', false)
      ])
      await writes[1].answer(use('a'))
      expect(on(VENUE)).equals(false)
      // The switch is its own answer, and neither screen reads the setup.
      expect(toast.shown).deep.equals([])
      expect(asked).deep.equals([])
      await unmount()
    }
    // A field the league uses reads on.
    const used = usingClient(
      venueDetail({
        fields: [venueField()],
        rights: claimer(),
        uses: [use('a', ['fld_one'])]
      })
    )
    await mount(
      <VenueScreen
        client={used.client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(on(VENUE)).equals(true)
  })

  it('gives each field of a venue with two its own switch, each sending its own field turned on or off', async () => {
    const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    const { client, writes } = usingClient(
      venueDetail({ fields: two, uses: [use('a', ['fld_two'])] })
    )
    const opened: unknown[][] = []
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        leagueId="lea_a"
        onOpenField={(...args) => opened.push(args)}
        onClaimed={() => undefined}
      />
    )
    // Opened from the league: no venue switch, no League row, no card.
    expect(hasLabel(VENUE)).equals(false)
    expect(hasLabel('League')).equals(false)
    expect(on('Use Field 1 for scheduling')).equals(false)
    expect(on('Use Field 2 for scheduling')).equals(true)
    // Each row still opens its field, the switch apart from it.
    for (const [name, id] of [
      ['Field 1', 'fld_one'],
      ['Field 2', 'fld_two']
    ]) {
      const open = find(`Open ${name}`)!
      expect(open.textContent).not.includes('chevron_right')
      expect(open.contains(find(`Use ${name} for scheduling`)!)).equals(false)
      await press(`Open ${name}`)
      expect(opened.at(-1)).deep.equals(['ven_demo', id, 'lea_a'])
    }
    await press('Use Field 1 for scheduling')
    expect(on('Use Field 1 for scheduling')).equals(true)
    expect(held('Use Field 2 for scheduling')).equals(true)
    await writes[0].answer(use('a', ['fld_one', 'fld_two']))
    await press('Use Field 2 for scheduling')
    await writes[1].answer(use('a', ['fld_one']))
    expect(writes.map(write => write.args)).deep.equals([
      ['lea_a', 'ven_demo', turned('fld_one', true)],
      ['lea_a', 'ven_demo', turned('fld_two', false)]
    ])
    expect(on('Use Field 1 for scheduling')).equals(true)
    expect(on('Use Field 2 for scheduling')).equals(false)
  })

  it('gives a field’s switch its new value in the first commit its press makes', async () => {
    const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    const { client, writes } = usingClient(
      venueDetail({ fields: two, uses: [use('a')] })
    )
    // What the switch is given, commit by commit: a phone's own switch, given
    // its old value in the first, goes back before it goes on.
    const given: Array<[boolean | undefined, boolean | null | undefined]> = []
    await mount(
      <React.Profiler
        id="venue"
        onRender={() => {
          const row = propsOf<SwitchProps>(Switch).find(
            props => props.accessibilityLabel === 'Use Field 1 for scheduling'
          )
          if (row != null) given.push([row.value, row.disabled])
        }}
      >
        <VenueScreen
          client={client}
          venueId="ven_demo"
          leagueId="lea_a"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      </React.Profiler>
    )
    expect(given.at(-1)).deep.equals([false, false])
    given.length = 0
    await press('Use Field 1 for scheduling')
    expect(given).not.deep.equals([])
    for (const each of given) expect(each).deep.equals([true, true])
    given.length = 0
    await writes[0].answer(new Error('Not now'))
    for (const each of given) expect(each).deep.equals([false, false])
    expect(on('Use Field 1 for scheduling')).equals(false)
  })

  it('leaves the switch of a field that goes as it was, while its row leaves', async () => {
    const restore = preferMotion(false)
    try {
      const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
      const { client, others } = usingClient(
        venueDetail({
          fields: two,
          rights: waiting(),
          uses: [use('a', ['fld_two'])]
        })
      )
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          leagueId="lea_a"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
      await layOutAll()
      await press('Delete Field 2')
      await tapText('Delete')
      await others[0].answer(
        venueDetail({ fields: [two[0]], rights: waiting(), uses: [use('a')] })
      )
      const leaving = switchOf('Use Field 2 for scheduling')
      expect(leaving.closest('[aria-hidden="true"]')).not.equals(null)
      expect([leaving.checked, leaving.disabled]).deep.equals([true, false])
    } finally {
      restore()
    }
  })

  it('gives the venue’s switch back to its field once a venue with two has one left', async () => {
    const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    const { client } = usingClient(
      venueDetail({ fields: two, uses: [use('a', ['fld_two'])] }),
      venueDetail({ fields: [two[1]], uses: [use('a', ['fld_two'])] })
    )
    await mount(
      <CoverableScene>
        <VenueScreen
          client={client}
          venueId="ven_demo"
          leagueId="lea_a"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      </CoverableScene>
    )
    expect(hasLabel(VENUE)).equals(false)
    await coverAndReveal()
    await settle()
    expect(hasLabel('Use Field 2 for scheduling')).equals(false)
    expect(on(VENUE)).equals(true)
    expect(find('Open Field 2')!.textContent).includes('chevron_right')
  })

  it('shows no switch to a person who runs no league, on a place or a venue with no field, nor on a venue the league owns', async () => {
    const place = venueDetail({ id: null })
    await mount(
      <VenueScreen
        client={
          { venueForPlace: async () => place } as unknown as TeamStationClient
        }
        placeId="example-park"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(text()).includes('Unclaimed')
    expect(hasLabel(VENUE)).equals(false)
    expect(text()).not.includes('Fields')
    await unmount()
    const empty = usingClient(venueDetail())
    await mount(
      <VenueScreen
        client={empty.client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(text()).includes('No fields have been set up here yet.')
    expect(hasLabel(VENUE)).equals(false)
    await unmount()
    // The owner's venue, opened with no league, opens a field for none.
    const opened: unknown[][] = []
    const owned = usingClient(
      venueDetail({ fields: [venueField()], rights: owner(), uses: [] })
    )
    await mount(
      <VenueScreen
        client={owned.client}
        venueId="ven_demo"
        onOpenField={(...args) => opened.push(args)}
        onClaimed={() => undefined}
      />
    )
    expect(hasLabel(VENUE)).equals(false)
    expect(hasLabel('Use Field 1 for scheduling')).equals(false)
    await press('Open Field 1')
    expect(opened).deep.equals([['ven_demo', 'fld_one', undefined]])
  })

  it('picks the league whose use the switches show and write, for an admin of two opened from neither', async () => {
    const { client, writes } = usingClient(
      venueDetail({
        fields: [venueField()],
        rights: claimer(),
        uses: [use('b', ['fld_one']), use('a')]
      })
    )
    const opened: unknown[][] = []
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={(...args) => opened.push(args)}
        onClaimed={() => undefined}
      />
    )
    // The first by name, the card's first row.
    expect(before(find('League, Demo League A')!, find(VENUE)!)).equals(true)
    expect(on(VENUE)).equals(false)
    await press('League, Demo League A')
    await tapText('Demo League B')
    expect(hasLabel('League, Demo League B')).equals(true)
    expect(on(VENUE)).equals(true)
    await press(VENUE)
    expect(held('League, Demo League B')).equals(true)
    expect(writes[0].args).deep.equals([
      'lea_b',
      'ven_demo',
      turned('fld_one', false)
    ])
    await writes[0].answer(use('b'))
    expect(on(VENUE)).equals(false)
    // League A's use is as it was.
    await press('League, Demo League B')
    await tapText('Demo League A')
    expect(on(VENUE)).equals(false)
    await press('League, Demo League A')
    await tapText('Demo League B')
    // A field opened from here acts for the league chosen.
    await press('Open Field 1')
    expect(opened).deep.equals([['ven_demo', 'fld_one', 'lea_b']])
    await unmount()
    // Opened from a league, the screen acts for it alone.
    const fromLeague = usingClient(
      venueDetail({
        fields: [venueField()],
        rights: claimer(),
        uses: [use('b', ['fld_one']), use('a')]
      })
    )
    await mount(
      <VenueScreen
        client={fromLeague.client}
        venueId="ven_demo"
        leagueId="lea_b"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(hasLabel('League, Demo League A')).equals(false)
    expect(hasLabel('League, Demo League B')).equals(false)
    expect(on(VENUE)).equals(true)
  })

  it('keeps the League row alone in the card on a venue with two fields, the rows’ switches following it', async () => {
    const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    const { client, writes } = usingClient(
      venueDetail({
        fields: two,
        uses: [use('a', ['fld_one']), use('b', ['fld_two'])]
      })
    )
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    expect(hasLabel(VENUE)).equals(false)
    expect(hasLabel('League, Demo League A')).equals(true)
    expect(on('Use Field 1 for scheduling')).equals(true)
    expect(on('Use Field 2 for scheduling')).equals(false)
    await press('League, Demo League A')
    await tapText('Demo League B')
    expect(on('Use Field 1 for scheduling')).equals(false)
    expect(on('Use Field 2 for scheduling')).equals(true)
    await press('Use Field 1 for scheduling')
    expect(writes[0].args).deep.equals([
      'lea_b',
      'ven_demo',
      turned('fld_one', true)
    ])
  })

  it('holds only the use controls while a use saves, and puts a refused switch back with the error', async () => {
    const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
    const {
      client,
      writes,
      reads: asked
    } = usingClient(
      venueDetail({
        fields: two,
        rights: waiting(),
        uses: [use('a'), use('b')]
      })
    )
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    // The switch, then Delete, side by side in the row's end.
    const both = find('Use Field 1 for scheduling')!.parentElement!
    let row: HTMLElement = both
    while (!row.contains(find('Delete Field 1')!)) row = row.parentElement!
    expect(getComputedStyle(row).flexDirection).equals('row')
    expect(row.contains(find('Open Field 1')!)).equals(false)
    expect(
      before(find('Use Field 1 for scheduling')!, find('Delete Field 1')!)
    ).equals(true)
    await press('Use Field 1 for scheduling')
    for (const label of [
      'Use Field 1 for scheduling',
      'Use Field 2 for scheduling',
      'League, Demo League A'
    ])
      expect(held(label), label).equals(true)
    // Nothing else waits on it.
    expect(held('Delete Field 1')).equals(false)
    expect(held('Delete Field 2')).equals(false)
    expect(busyButtons()).deep.equals([])
    await writes[0].answer(new Error('Only a league admin can do that.'))
    expect(on('Use Field 1 for scheduling')).equals(false)
    expect(held('Use Field 1 for scheduling')).equals(false)
    expect(toast.failed).deep.equals(['Only a league admin can do that.'])
    expect(alerts()).deep.equals([])
    expect(asked).deep.equals([])
    await unmount()
    // A claimant's Claim is not busy while a use saves.
    const claiming = usingClient(
      venueDetail({
        fields: [venueField()],
        rights: claimer(),
        uses: [use('a')]
      })
    )
    await mount(
      <VenueScreen
        client={claiming.client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    await press(VENUE)
    expect(busyButtons()).deep.equals([])
    expect(held('Claim')).equals(false)
    await claiming.writes[0].answer(use('a', ['fld_one']))
    expect(on(VENUE)).equals(true)
  })

  it('keeps the use answered over a Delete that read the old use, in either order', async () => {
    const three = [
      venueField(),
      venueField({ id: 'fld_two', name: 'Field 2' }),
      venueField({ id: 'fld_three', name: 'Field 3' })
    ]
    const start = venueDetail({
      fields: three,
      rights: waiting(),
      uses: [use('a')]
    })
    // The Delete answers the venue it read before the use was saved.
    const deleted = { ...start, fields: three.slice(0, 2) }
    for (const useFirst of [true, false]) {
      const { client, writes, others } = usingClient(start)
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          leagueId="lea_a"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
      await press('Delete Field 3')
      await tapText('Delete')
      await press('Use Field 1 for scheduling')
      expect(others.map(other => other.args)).deep.equals([
        ['deleteField', 'ven_demo', 'fld_three']
      ])
      expect(writes[0].args).deep.equals([
        'lea_a',
        'ven_demo',
        turned('fld_one', true)
      ])
      if (useFirst) {
        await writes[0].answer(use('a', ['fld_one']))
        await others[0].answer(deleted)
      } else {
        await others[0].answer(deleted)
        await writes[0].answer(use('a', ['fld_one']))
      }
      expect(hasLabel('Delete Field 3')).equals(false)
      expect(on('Use Field 1 for scheduling'), `use first: ${useFirst}`).equals(
        true
      )
      expect(on('Use Field 2 for scheduling')).equals(false)
      await unmount()
    }
  })

  it('keeps the use answered over a claim that read the old use, in either order, and takes a load sent after it as it is', async () => {
    const start = venueDetail({
      fields: [venueField()],
      rights: claimer(),
      uses: [use('a')]
    })
    for (const useFirst of [true, false]) {
      // The reload after the claim reads the use another admin turned off.
      const { client, writes, others } = usingClient(start, start)
      await mount(
        <CoverableScene>
          <VenueScreen
            client={client}
            venueId="ven_demo"
            onOpenField={() => undefined}
            onClaimed={() => undefined}
          />
        </CoverableScene>
      )
      await press('Claim')
      await press(VENUE)
      expect(others.map(other => other.args)).deep.equals([
        ['claimVenue', 'ven_demo', 'lea_a']
      ])
      if (useFirst) {
        await writes[0].answer(use('a', ['fld_one']))
        await others[0].answer(start)
      } else {
        await others[0].answer(start)
        await writes[0].answer(use('a', ['fld_one']))
      }
      expect(on(VENUE), `use first: ${useFirst}`).equals(true)
      // A load that went after the use answer came read after it was saved.
      await coverAndReveal()
      await settle()
      expect(on(VENUE)).equals(false)
      await unmount()
    }
  })
})

/** What the shell would do with the place screen's address, and its client. */
interface PlaceRig {
  /** Each `usePlace` and claim, answered or refused when the test says. */
  uses: Array<UseWrite<{ venueId: string; fieldId: string }>>
  claims: Array<UseWrite<VenueDetail>>
  /** Each load of the registered venue, held the same way. */
  loads: Array<UseWrite<VenueDetail>>
  /** Each `saveVenueUse`. */
  writes: UseWrite[]
  opened: Array<[by: 'used' | 'claimed', venueId: string, leagueId?: string]>
  toast: ReturnType<typeof toasts>
  /** How many times the place was read by its own id. */
  reads: () => number
}

/**
 * A Google place's screen in a shell that, as the app does, gives it the
 * venue's address once it is registered: same screen, new props.
 */
async function mountPlace(
  place: VenueDetail,
  leagueId?: string,
  /** The place as any later read finds it. */
  later = place
): Promise<PlaceRig> {
  let reads = 0
  const rig: PlaceRig = {
    uses: [],
    claims: [],
    loads: [],
    writes: [],
    opened: [],
    toast: toasts(),
    reads: () => reads
  }
  const client = {
    venueForPlace: async () => (++reads === 1 ? place : later),
    venue: async (...args: unknown[]) => await heldWrite(rig.loads, args),
    usePlace: async (...args: unknown[]) => await heldWrite(rig.uses, args),
    claimPlace: async (...args: unknown[]) => await heldWrite(rig.claims, args),
    saveVenueUse: async (...args: unknown[]) =>
      await heldWrite(rig.writes, args)
  } as unknown as TeamStationClient
  function Shell(): React.ReactElement {
    const [at, setAt] = React.useState<{ venueId?: string; leagueId?: string }>(
      { leagueId }
    )
    return (
      <VenueScreen
        client={client}
        placeId={at.venueId == null ? 'example-park' : undefined}
        venueId={at.venueId}
        leagueId={at.leagueId}
        onOpenField={() => undefined}
        onClaimed={venueId => {
          rig.opened.push(['claimed', venueId])
          setAt({ venueId, leagueId: at.leagueId })
        }}
        onUsed={(venueId, league) => {
          rig.opened.push(['used', venueId, league])
          setAt({ venueId, leagueId: league })
        }}
        onNotice={rig.toast.handleNotice}
      />
    )
  }
  await mount(
    <CoverableScene>
      <Shell />
    </CoverableScene>
  )
  return rig
}

describe('a league’s use of a Google place nobody has claimed', () => {
  afterEach(unmount)
  const VENUE = 'Use this venue for scheduling'
  const main = venueField({ id: 'fld_main', name: 'Main field', sizes: [] })
  const placed = { venueId: 'ven_new', fieldId: 'fld_main' }
  const place = (...uses: VenueUse[]): VenueDetail =>
    venueDetail({ id: null, rights: claimer(), uses })
  /** The place's venue as it loads once used. */
  const registered = (...uses: VenueUse[]): VenueDetail =>
    venueDetail({ id: 'ven_new', fields: [main], rights: claimer(), uses })

  it('shows its switch, off, above the claim text, and turned on goes on as the registered venue', async () => {
    const rig = await mountPlace(place(use('a')))
    expect(on(VENUE)).equals(false)
    expect(before(find(VENUE)!, lineOf(CLAIM_TEXT))).equals(true)
    expect(hasLabel('Claim') || find('Claim') != null).equals(true)
    expect(text()).not.includes('Fields')
    expect(hasLabel('League, Demo League A')).equals(false)
    const map = document.querySelector('iframe')
    await press(VENUE)
    expect([on(VENUE), held(VENUE)]).deep.equals([true, true])
    // A second press, before the first answers, asks nothing more.
    await press(VENUE)
    expect(rig.uses.map(each => each.args)).deep.equals([
      ['lea_a', 'example-park']
    ])
    expect(rig.opened).deep.equals([])
    await rig.uses[0].answer(placed)
    expect(rig.opened).deep.equals([['used', 'ven_new', 'lea_a']])
    expect(rig.loads.map(each => each.args)).deep.equals([['ven_new']])
    // Still on and held, on the same page, until the venue is here.
    expect([on(VENUE), held(VENUE)]).deep.equals([true, true])
    expect(hasLabel('Loading venue')).equals(false)
    await rig.loads[0].answer(registered(use('a', ['fld_main'])))
    expect([on(VENUE), held(VENUE)]).deep.equals([true, false])
    expect(sectionHeaders()).includes('Fields')
    expect(hasLabel('Open Main field')).equals(true)
    expect(rig.loads).length(1)
    expect(document.querySelector('iframe')).equals(map)
    expect(rig.toast.shown).deep.equals([])
    // Off again is the venue's own use, its field taken off.
    await press(VENUE)
    expect(rig.uses).length(1)
    expect(rig.writes[0].args).deep.equals([
      'lea_a',
      'ven_new',
      turned('fld_main', false)
    ])
    await rig.writes[0].answer(use('a'))
    expect(on(VENUE)).equals(false)
  })

  it('keeps the League row and the league chosen in it once the address names that league', async () => {
    const rig = await mountPlace(place(use('b'), use('a')))
    expect(before(find('League, Demo League A')!, find(VENUE)!)).equals(true)
    await press('League, Demo League A')
    await tapText('Demo League B')
    await animationsEnd()
    await press(VENUE)
    expect(held('League, Demo League B')).equals(true)
    expect(rig.uses[0].args).deep.equals(['lea_b', 'example-park'])
    await rig.uses[0].answer(placed)
    expect(rig.opened).deep.equals([['used', 'ven_new', 'lea_b']])
    await rig.loads[0].answer(registered(use('a'), use('b', ['fld_main'])))
    expect(hasLabel('League, Demo League B')).equals(true)
    expect(on(VENUE)).equals(true)
    // The other league is still a choice, and its use is off.
    await press('League, Demo League B')
    await tapText('Demo League A')
    expect(on(VENUE)).equals(false)
  })

  it('turns a refused use off again and says why in the shell’s notice alone', async () => {
    const rig = await mountPlace(place(use('a')))
    await press(VENUE)
    await rig.uses[0].answer(new Error('Google is busy. Try again.'))
    expect([on(VENUE), held(VENUE)]).deep.equals([false, false])
    expect(rig.toast.failed).deep.equals(['Google is busy. Try again.'])
    expect(alerts()).deep.equals([])
    expect(rig.opened).deep.equals([])
    // And can be tried again, on the place as it was read.
    expect(rig.reads()).equals(1)
    await press(VENUE)
    expect(rig.uses).length(2)
  })

  it('reads the place again when its use is refused because the league’s claim counts by now', async () => {
    const owned = venueDetail({
      id: 'ven_new',
      fields: [main],
      owners: [{ claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }],
      rights: owner(),
      uses: []
    })
    const rig = await mountPlace(place(use('a')), undefined, owned)
    await press(VENUE)
    await rig.uses[0].answer(
      new HttpError('conflict', 'This venue is already your league’s.')
    )
    await settle(300)
    expect(rig.toast.failed).deep.equals([
      'This venue is already your league’s.'
    ])
    expect(rig.reads()).equals(2)
    expect(switchOf(VENUE)).equals(null)
    expect(find('Claim')).equals(undefined)
    expect(text()).not.includes('Unclaimed')
  })

  it('says the venue could not load over the page, on until Retry brings it, and clears it for nothing else', async () => {
    const rig = await mountPlace(place(use('a')))
    await press(VENUE)
    await rig.uses[0].answer(placed)
    await rig.loads[0].answer(new Error('No signal'))
    expect(alerts()).deep.equals(['No signal'])
    expect([on(VENUE), held(VENUE)]).deep.equals([true, true])
    // A claim refused meanwhile neither clears it nor joins it.
    await press('Claim')
    await rig.claims[0].answer(new Error('Not now'))
    expect(alerts()).deep.equals(['No signal'])
    expect(rig.toast.failed).deep.equals(['Not now'])
    await press('Retry')
    // Kept, its Retry with it, until an answer comes.
    expect(alerts()).deep.equals(['No signal'])
    expect(
      await crossed(
        async () => {
          await rig.loads[1].answer(new Error('No server'))
        },
        reads('No signal'),
        reads('No server')
      )
    ).equals(true)
    await settle(300)
    await press('Retry')
    await rig.loads[2].answer(registered(use('a', ['fld_main'])))
    expect(alerts()).deep.equals([])
    expect(find('Retry')).equals(undefined)
    expect([on(VENUE), held(VENUE)]).deep.equals([true, false])
  })

  it('ends the hold on the registered venue when it was covered while the use was out', async () => {
    const rig = await mountPlace(place(use('a')))
    await press(VENUE)
    await coverAndReveal(async () => {
      await rig.uses[0].answer(placed)
    })
    await settle(0)
    for (const load of rig.loads)
      await load.answer(registered(use('a', ['fld_main'])))
    expect(rig.opened).deep.equals([['used', 'ven_new', 'lea_a']])
    expect([on(VENUE), held(VENUE)]).deep.equals([true, false])
    expect(hasLabel('Open Main field')).equals(true)
  })

  it('opens the venue once for a claim and a use of the same place, whichever answers first', async () => {
    for (const useFirst of [true, false]) {
      const order = `use first: ${useFirst}`
      const rig = await mountPlace(place(use('a')))
      await press('Claim')
      await press(VENUE)
      // The claim read the league's use as it was before.
      const claimed = registered(use('a'))
      if (useFirst) {
        await rig.uses[0].answer(placed)
        await rig.claims[0].answer(claimed)
      } else {
        await rig.claims[0].answer(claimed)
        expect(on(VENUE), order).equals(true)
        await rig.uses[0].answer(placed)
      }
      expect(rig.opened, order).deep.equals([
        ...(useFirst ? [] : [['claimed', 'ven_new']]),
        ['used', 'ven_new', 'lea_a']
      ])
      expect(on(VENUE), order).equals(true)
      for (const load of rig.loads)
        await load.answer(registered(use('a', ['fld_main'])))
      expect([on(VENUE), held(VENUE)], order).deep.equals([true, false])
      expect(new Set(rig.loads.map(each => each.args[0]))).deep.equals(
        new Set(['ven_new'])
      )
      await unmount()
    }
  })

  it('gives a registered venue with no field its Main field through the same switch, above an editor’s Add field', async () => {
    for (const editor of [false, true]) {
      const rights = editor ? waiting() : claimer()
      const uses: Array<UseWrite<{ venueId: string; fieldId: string }>> = []
      let read = 0
      const loads = [
        venueDetail({ rights, uses: [use('a')] }),
        venueDetail({
          rights,
          fields: [main],
          uses: [use('a', ['fld_main'])]
        })
      ]
      const opened: string[] = []
      await mount(
        <VenueScreen
          client={
            {
              venue: async () => loads[Math.min(read++, 1)],
              usePlace: async (...args: unknown[]) =>
                await heldWrite(uses, args)
            } as unknown as TeamStationClient
          }
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
          onUsed={id => opened.push(id)}
        />
      )
      const none = 'No fields have been set up here yet.'
      expect(text().includes(none)).equals(!editor)
      await press(VENUE)
      expect(uses[0].args).deep.equals(['lea_a', 'example-park'])
      await uses[0].answer({ venueId: 'ven_demo', fieldId: 'fld_main' })
      await settle()
      // Its address is its own already: it only loads again.
      expect(opened).deep.equals([])
      expect(read).equals(2)
      expect([on(VENUE), held(VENUE)]).deep.equals([true, false])
      expect(text()).not.includes(none)
      const row = find('Open Main field')!
      expect(hasLabel('Add field')).equals(editor)
      if (editor) expect(before(row, find('Add field')!)).equals(true)
      await unmount()
    }
  })

  it('gives the venue’s switch up to its fields’ when it loads with several, the League row left alone', async () => {
    const rig = await mountPlace(place(use('a'), use('b')))
    await press(VENUE)
    await rig.uses[0].answer(placed)
    await rig.loads[0].answer(
      venueDetail({
        id: 'ven_new',
        rights: claimer(),
        fields: [main, venueField({ id: 'fld_two', name: 'Field 2' })],
        uses: [use('a', ['fld_main']), use('b')]
      })
    )
    await settle()
    expect(hasLabel(VENUE)).equals(false)
    expect(hasLabel('League, Demo League A')).equals(true)
    expect(on('Use Main field for scheduling')).equals(true)
    expect(on('Use Field 2 for scheduling')).equals(false)
    expect(held('Use Field 2 for scheduling')).equals(false)
  })
})

describe('a venue’s writes that fail', () => {
  afterEach(unmount)

  it('says a refused decision, and a photo that could not be read, in the shell’s notice', async () => {
    const venue = venueDetail({
      claims: [REQUEST],
      rights: { ...owner(), decidableClaimIds: ['vcl_b'] }
    })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
        pickPhoto={async () => {
          throw new Error('That picture is too large.')
        }}
      />
    )
    await press('Approve Demo League B')
    await held[0].answer(new Error('Already decided'))
    await tapLabel('Add Example Park photo')
    expect(toast.failed).deep.equals([
      'Already decided',
      'That picture is too large.'
    ])
    expect(alerts()).deep.equals([])
  })

  it('says a refused settings save on the page, with no Retry, until the next save', async () => {
    const venue = venueDetail({
      rights: owner(),
      defaultBlackouts: ['2027-07-04', '2027-07-05']
    })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    await openDay('Tuesday')
    await held[0].answer(new Error('Hours refused'))
    expect(alerts()).deep.equals(['Hours refused'])
    expect(find('Retry')).equals(undefined)
    expect(toast.shown).deep.equals([])
    await openDay('Tuesday')
    // The line leaves as it came, saying it still.
    await settle(500)
    expect(alerts()).deep.equals([])
    await held[1].answer(venue)
    expect(alerts()).deep.equals([])
  })

  /** An owner's venue on show, its writes held, and the dialog's own steps. */
  async function editing(): Promise<{
    venue: VenueDetail
    held: Held[]
    toast: ReturnType<typeof toasts>
  }> {
    const venue = venueDetail({ rights: owner() })
    const { client, held } = heldClient(venue)
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    return { venue, held, toast }
  }
  const saveMinutes = async (minutes: string): Promise<void> => {
    await press('Change size switch time')
    await fill('Minutes', minutes)
    await tapText('Save')
  }
  /** What the page says as an error, and what the dialog does. */
  const said = (): { page: string[]; dialog: string[] } => {
    // A line on its way out is read out by nobody.
    const nodes = [...document.querySelectorAll('[role="alert"]')].filter(
      node => node.closest('[aria-hidden="true"]') == null
    )
    const words = (inside: boolean): string[] =>
      nodes
        .filter(node => inDialog(node) === inside)
        .map(node => node.textContent ?? '')
    return { page: words(false), dialog: words(true) }
  }
  const DROPPED =
    'The size switch time was not saved, as another change was refused. Save it again.'

  it('names the hours refused under a waiting switch time on the page, and says in the dialog only that its minutes went too', async () => {
    const { venue, held, toast } = await editing()
    await openDay('Tuesday')
    await saveMinutes('45')
    expect(held).length(1)
    await held[0].answer(new Error('Hours refused'))
    const page = ['Not saved: default hours. Hours refused']
    expect(said()).deep.equals({ page, dialog: [DROPPED] })
    expect(busyButtons()).deep.equals([])
    expect(showsOpen('Tuesday')).equals(false)
    // Saved again, the minutes go alone, and the page still says what was lost.
    await tapText('Save')
    expect(held[1].args).deep.equals(['ven_demo', { sizeSwitchMinutes: 45 }])
    expect(said()).deep.equals({ page, dialog: [] })
    await held[1].answer({ ...venue, sizeSwitchMinutes: 45 })
    await animationsEnd()
    expect(toast.shown).deep.equals(['Size switch time saved.'])
    expect(said()).deep.equals({ page, dialog: [] })
    // Until the page's next save, as any refusal there.
    await openDay('Tuesday')
    // The line leaves as it came, saying it still.
    await settle(500)
    expect(said().page).deep.equals([])
  })

  for (const [at, reason] of [
    ['minutes', SIZE_SWITCH_RANGE],
    ['hours', 'Choose an end after the start']
  ])
    it(`refused after Save, joined with hours, the reason in the ${at}: gives the reason in the dialog and blames no other change`, async () => {
      const { venue, held } = await editing()
      await openDay('Tuesday')
      await openDay('Wednesday')
      await saveMinutes('45')
      await held[0].answer({
        ...venue,
        defaultWindows: existing([opened(2)])
      })
      expect(Object.keys(held[1].args[1] as object).sort()).deep.equals([
        'defaultWindows',
        'sizeSwitchMinutes'
      ])
      await held[1].answer(new Error(reason))
      expect(said()).deep.equals({
        page: [`Not saved: default hours. ${reason}`],
        dialog: [reason]
      })
    })

  it('refused before Save, hours alone: names them on the page, and keeps that through a Save that succeeds', async () => {
    const { venue, held, toast } = await editing()
    await openDay('Tuesday')
    await press('Change size switch time')
    await held[0].answer(new Error('Hours refused'))
    const page = ['Not saved: default hours. Hours refused']
    expect(said()).deep.equals({ page, dialog: [] })
    await fill('Minutes', '45')
    await tapText('Save')
    expect(said()).deep.equals({ page, dialog: [] })
    await held[1].answer({ ...venue, sizeSwitchMinutes: 45 })
    await animationsEnd()
    expect(hasLabel('Minutes')).equals(false)
    expect(toast.shown).deep.equals(['Size switch time saved.'])
    expect(said().page).deep.equals(page)
    // A save asked with the dialog closed clears it.
    await openDay('Tuesday')
    // The line leaves as it came, saying it still.
    await settle(500)
    expect(said().page).deep.equals([])
  })

  it('refused before the dialog opened: a Save clears it', async () => {
    const { held } = await editing()
    await openDay('Tuesday')
    await held[0].answer(new Error('Hours refused'))
    await press('Change size switch time')
    expect(said().page).deep.equals(['Hours refused'])
    await fill('Minutes', '45')
    await tapText('Save')
    // The line leaves as it came, saying it still.
    await settle(500)
    expect(said().page).deep.equals([])
  })

  it('refused before Save, then the minutes after it: the page keeps the first, with the dialog open or closed', async () => {
    const { held } = await editing()
    await openDay('Tuesday')
    await press('Change size switch time')
    await held[0].answer(new Error('Hours refused'))
    const page = 'Not saved: default hours. Hours refused'
    await fill('Minutes', '45')
    await tapText('Save')
    await held[1].answer(new Error('Too long'))
    expect(said()).deep.equals({ page: [page], dialog: ['Too long'] })
    await tapText('Save')
    await tapText('Cancel')
    await animationsEnd()
    await held[2].answer(new Error('Too long'))
    expect(said().page).deep.equals([`${page}\nToo long`])
  })

  it('sends no more minutes than the server takes, and says why in the dialog in its words', async () => {
    const { held } = await editing()
    await openDay('Tuesday')
    await openDay('Wednesday')
    await saveMinutes('241')
    expect(said()).deep.equals({ page: [], dialog: [SIZE_SWITCH_RANGE] })
    expect(busyButtons()).deep.equals([])
    expect(held).length(1)
    // The hours that wait are not joined by them.
    await held[0].answer(venueDetail({ rights: owner() }))
    expect(Object.keys(held[1].args[1] as object)).deep.equals([
      'defaultWindows'
    ])
    await fill('Minutes', '240')
    await tapText('Save')
    expect(said().dialog).deep.equals([])
    await held[1].answer(venueDetail({ rights: owner() }))
    expect(held[2].args[1]).deep.equals({ sizeSwitchMinutes: 240 })
  })

  it('leaves minutes refused alone to the dialog, naming on the page only what waited behind them', async () => {
    const { held } = await editing()
    await saveMinutes('45')
    await held[0].answer(new Error('Too long'))
    expect(said()).deep.equals({ page: [], dialog: ['Too long'] })
    await tapText('Save')
    await openDay('Tuesday')
    expect(held).length(2)
    await held[1].answer(new Error('Too long'))
    expect(said()).deep.equals({
      page: ['Not saved: default hours. Another change was refused first.'],
      dialog: ['Too long']
    })
  })

  it('tells an earlier dialog’s minutes, refused, from those waiting behind them', async () => {
    const { held } = await editing()
    await saveMinutes('30')
    await tapText('Cancel')
    await animationsEnd()
    await saveMinutes('45')
    expect(held).length(1)
    await held[0].answer(new Error('Too long'))
    expect(said()).deep.equals({
      page: ['Not saved: size switch time. Too long'],
      dialog: [DROPPED]
    })
  })

  it('keeps Add field open with why it was refused, and leaves it to the shell’s notice once closed', async () => {
    const { client, held } = heldClient(venueDetail({ rights: owner() }))
    const toast = toasts()
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
        onNotice={toast.handleNotice}
      />
    )
    const submit = async (): Promise<void> => {
      await tapText('Add field')
    }
    await press('Add field')
    await fill('Field name', 'North diamond')
    expect(
      await crossed(
        submit,
        reads('Add field'),
        node => node.getAttribute('aria-busy') === 'true'
      )
    ).equals(true)
    await held[0].answer(new Error('That name is taken'))
    expect(alerts()).deep.equals(['That name is taken'])
    expect(inDialog(document.querySelector('[role="alert"]')!)).equals(true)
    expect(hasLabel('Field name')).equals(true)
    expect(busyButtons()).deep.equals([])
    expect(toast.shown).deep.equals([])
    // Pressed again, it says nothing until its answer.
    await submit()
    expect(alerts()).deep.equals([])
    await tapText('Cancel')
    await animationsEnd()
    // Opened anew, the old try's refusal is the page's, not this opening's.
    await press('Add field')
    await held[1].answer(new Error('Still taken'))
    expect(alerts()).deep.equals([])
    expect(toast.failed).deep.equals(['Still taken'])
    expect(hasLabel('Field name')).equals(true)
  })

  it('scrolls a refused dialog to why and to its button, unless both can be seen', async () => {
    const box = Object.getOwnPropertyDescriptor(
      window.Element.prototype,
      'getBoundingClientRect'
    )!
    // Where the dialog, its message and its button stand, by what they hold.
    let message = [500, 576]
    let button = [592, 640]
    const rect = ([top, bottom]: number[]): DOMRect =>
      ({ left: 0, top, width: 300, height: bottom - top }) as unknown as DOMRect
    const alert = (): Element | null => document.querySelector('[role="alert"]')
    /** The element so many above the message. */
    const over = (levels: number): Element | null | undefined => {
      let node: Element | null | undefined = alert()
      for (let level = 0; level < levels; level++) node = node?.parentElement
      return node
    }
    const placed = function (this: Element): DOMRect {
      if (alert() == null) return rect([0, 0])
      if (this === over(1)) return rect(message)
      // Past the message's `Reveal` and its room: the whole, and the scroll
      // view that holds it in its content.
      if (this === over(5)) return rect([32, 704])
      if (this === over(8)) return rect([32, 608])
      if (inDialog(this) && this.textContent === 'Add field')
        return rect(button)
      return rect([0, 0])
    }
    const scrolled: ScrollToOptions[] = []
    const scroll = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      'scroll'
    )
    Object.defineProperty(window.HTMLElement.prototype, 'scroll', {
      configurable: true,
      writable: true,
      value: (to: ScrollToOptions) => {
        scrolled.push(to)
      }
    })
    Object.defineProperty(window.Element.prototype, 'getBoundingClientRect', {
      ...box,
      value: placed
    })
    /** How faint the dialog's contents are drawn. */
    const seen = (): number => Number(getComputedStyle(over(6)!).opacity)
    const cases = [
      { reduced: false, message: [500, 576], button: [592, 640], to: 96 },
      { reduced: true, message: [500, 576], button: [592, 640], to: 96 },
      // Taller than the window: from its first line.
      { reduced: true, message: [82, 640], button: [656, 704], to: 50 },
      { reduced: false, message: [400, 420], button: [436, 484], to: null },
      { reduced: true, message: [400, 420], button: [436, 484], to: null }
    ]
    try {
      for (const each of cases) {
        const restore = preferMotion(each.reduced)
        try {
          ;({ message, button } = each)
          scrolled.length = 0
          const { client, held } = heldClient(venueDetail({ rights: owner() }))
          await mount(
            <VenueScreen
              client={client}
              venueId="ven_demo"
              onOpenField={() => undefined}
              onClaimed={() => undefined}
            />
          )
          await press('Add field')
          await fill('Field name', 'North diamond')
          await tapText('Add field')
          await held[0].answer(new Error('That name is taken'))
          // Not before the words have grown in, each new height waited for, or
          // with Reduce Motion before the button is drawn where it went.
          await layOutAll()
          expect(scrolled).deep.equals([])
          let faintest = 1
          let faintAt: number | undefined
          for (let step = 0; step < 80; step++) {
            await settle(10)
            faintest = Math.min(faintest, seen())
            if (scrolled.length > 0) faintAt ??= seen()
          }
          // With Reduce Motion it scrolls out of sight, and comes back.
          if (each.reduced && each.to != null) {
            expect(faintest).lessThan(0.1)
            expect(faintAt).lessThan(0.6)
          } else expect(faintest).equals(1)
          expect(seen()).closeTo(1, 0.001)
          expect(scrolled).deep.equals(
            each.to == null
              ? []
              : [
                  {
                    top: each.to,
                    left: 0,
                    behavior: each.reduced ? 'auto' : 'smooth'
                  }
                ]
          )
          await unmount()
        } finally {
          restore()
        }
      }
    } finally {
      Object.defineProperty(
        window.Element.prototype,
        'getBoundingClientRect',
        box
      )
      if (scroll == null)
        delete (window.HTMLElement.prototype as Partial<HTMLElement>).scroll
      else Object.defineProperty(window.HTMLElement.prototype, 'scroll', scroll)
    }
  })
})

describe('what comes and goes on a venue', () => {
  afterEach(unmount)

  it('with Reduce Motion, keeps a refusal’s room in its dialog while it is tried again', async () => {
    for (const reduced of [true, false]) {
      const restore = preferMotion(reduced)
      try {
        const { client, held } = heldClient(venueDetail({ rights: owner() }))
        await mount(
          <VenueScreen
            client={client}
            venueId="ven_demo"
            onOpenField={() => undefined}
            onClaimed={() => undefined}
          />
        )
        const room = (): string =>
          document.querySelector<HTMLElement>('[data-testid="refusal-room"]')!
            .style.minHeight
        await press('Add field')
        await fill('Field name', 'North diamond')
        await layOutAll()
        await tapText('Add field')
        expect(['', '0px']).includes(room())
        await held[0].answer(new Error('That name is taken'))
        await layOutAll(56)
        await tapText('Add field')
        if (reduced) expect(alerts()).deep.equals([])
        expect(room(), String(reduced)).equals(reduced ? '56px' : '')
        await held[1].answer(new Error('Still taken'))
        expect(alerts()).deep.equals(['Still taken'])
        // The answer's own room, however much the one before it took.
        expect(room(), String(reduced)).equals('')
        await layOutAll(20)
        await tapText('Add field')
        expect(room(), String(reduced)).equals(reduced ? '20px' : '')
        await unmount()
      } finally {
        restore()
      }
    }
  })

  it('crosses the badge, the League row’s choice and the Claim button to what takes their place', async () => {
    const claimed = venueDetail({
      claims: [{ ...REQUEST, kind: 'claim' }],
      fields: [venueField()],
      rights: { ...claimer(), canClaim: false },
      uses: [use('a'), use('b')]
    })
    const { client, others } = usingClient({
      ...claimed,
      claims: [],
      rights: claimer()
    })
    await mount(
      <VenueScreen
        client={client}
        venueId="ven_demo"
        onOpenField={() => undefined}
        onClaimed={() => undefined}
      />
    )
    // The words cross, in the row that stays to have the focus back.
    await press('League, Demo League A')
    expect(
      await crossed(
        async () => {
          await tapText('Demo League B')
        },
        reads('Demo League A'),
        reads('Demo League B')
      ),
      'League'
    ).equals(true)
    expect(
      await crossed(
        async () => {
          await press('Claim')
        },
        reads('Claim'),
        node => node.getAttribute('aria-busy') === 'true'
      ),
      'Claim'
    ).equals(true)
    expect(
      await crossed(
        async () => {
          await others[0].answer(claimed)
        },
        reads('Unclaimed'),
        reads('Claim pending')
      ),
      'badge'
    ).equals(true)
    // The claim section went as it last looked, and has gone.
    expect(text()).not.includes(CLAIM_TEXT)
  })

  it('crosses the photo’s tile once the new photo can be drawn, failed or given up on, and keeps it as it was until then', async () => {
    const original = window.Image
    let pictures: Array<{
      src: string
      onload?: ((event: unknown) => void) | null
      onerror?: (() => void) | null
    }> = []
    window.Image = class {
      src = ''
      constructor() {
        pictures.push(this)
      }
    } as unknown as typeof Image
    // The longest wait alone is run by hand.
    const later = globalThis.setTimeout
    let giveUp: Array<() => void> = []
    globalThis.setTimeout = ((run: () => void, ms?: number) => {
      if (ms !== 10000) return later(run, ms)
      giveUp.push(run)
      return later(() => undefined, 0)
    }) as typeof setTimeout
    try {
      const editable = venueDetail({ rights: owner() })
      const photos = heldClient(editable)
      await mount(
        <VenueScreen
          client={photos.client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
          pickPhoto={async () => ({
            contentType: 'image/png',
            base64: 'AAAA'
          })}
        />
      )
      const url = (name: string): string =>
        `https://media.example.test/${name}.jpg`
      /** The photo in the tile, not one still waited for. */
      const drawn = (name: string) => (node: Element) =>
        node.getAttribute('data-testid') === 'place-photo' &&
        node.innerHTML.includes(url(name))
      const tile = (): Element | undefined =>
        [...document.querySelectorAll('[data-testid^="place-photo"]')].find(
          node => node.closest('[aria-hidden="true"]') == null
        )
      const waiting = (): Element | null =>
        document.querySelector('[data-testid="next-photo"]')
      const answers = async (
        name: string,
        how: 'onload' | 'onerror'
      ): Promise<void> => {
        await act(async () => {
          for (const picture of pictures)
            if (picture.src === url(name)) picture[how]?.({})
          await new Promise(resolve => later(resolve, 10))
        })
      }
      let saves = 0
      const saved = async (name: string): Promise<void> => {
        await tapLabel(
          saves === 0 ? 'Add Example Park photo' : 'Change Example Park photo'
        )
        pictures = []
        giveUp = []
        await photos.held[saves++].answer({ ...editable, photoUrl: url(name) })
      }
      await saved('one')
      // Add Photo stands, and can be pressed, until the photo has loaded.
      expect(tile()!.textContent).equals('Add Photo')
      expect(waiting()!.getAttribute('aria-hidden')).equals('true')
      expect(getComputedStyle(waiting()!).opacity).equals('0')
      expect(
        await crossed(
          async () => {
            await answers('one', 'onload')
          },
          reads('Add Example Park photo'),
          drawn('one')
        ),
        'first photo'
      ).equals(true)
      expect(waiting()).equals(null)
      await settle(300)
      await saved('two')
      expect(drawn('one')(tile()!), 'the earlier photo').equals(true)
      expect(
        await crossed(
          async () => {
            await answers('two', 'onload')
          },
          drawn('one'),
          drawn('two')
        ),
        'next photo'
      ).equals(true)
      await settle(300)
      // One that will not load crosses straight to the tile's mark, and is not
      // asked for again. Its picture is kept, out of sight, with nothing drawn.
      await saved('three')
      expect(drawn('two')(tile()!)).equals(true)
      expect(
        await crossed(
          async () => {
            await answers('three', 'onerror')
          },
          drawn('two'),
          node => node.getAttribute('data-testid') === 'place-photo-empty'
        ),
        'a photo that will not load'
      ).equals(true)
      expect(waiting()!.childElementCount).equals(0)
      expect(tile()!.getAttribute('data-testid')).equals('place-photo-empty')
      expect(find('Change Example Park photo')).not.equals(undefined)
      expect(pictures.filter(picture => picture.src === url('three'))).length(1)
      await settle(300)
      // One that has not answered in time gives the tile its mark too, and
      // crosses with it should it load after all.
      await saved('four')
      const mark = (node: Element): boolean =>
        node.getAttribute('data-testid') === 'place-photo-empty'
      expect(giveUp).length(1)
      await act(async () => {
        giveUp[0]()
      })
      expect(mark(tile()!)).equals(true)
      expect(pictures.filter(picture => picture.src === url('four'))).length(1)
      await settle(300)
      expect(
        await crossed(
          async () => {
            await answers('four', 'onload')
          },
          mark,
          drawn('four')
        ),
        'a late photo'
      ).equals(true)
      expect(waiting()).equals(null)
      // A photo taken away waits for nothing.
      await settle(300)
      await tapLabel('Change Example Park photo')
      await photos.held[saves].answer(editable)
      expect(tile()!.textContent).equals('Add Photo')
    } finally {
      globalThis.setTimeout = later
      window.Image = original
    }
  })

  it('brings a photo that would not load back once the phone has its file, asking for its address no more', async () => {
    const original = window.Image
    const pictures: Array<{
      src: string
      onload?: ((event: unknown) => void) | null
      onerror?: (() => void) | null
    }> = []
    window.Image = class {
      src = ''
      constructor() {
        pictures.push(this)
      }
    } as unknown as typeof Image
    try {
      const url = 'https://media.example.test/one.jpg'
      const downloads: string[] = []
      let reachable = false
      const { directories, fileOf } = await storedPictures(
        [],
        false,
        async asked => {
          downloads.push(asked)
          if (!reachable) throw new Error('offline')
        }
      )
      const editable = venueDetail({ rights: owner() })
      const { client, held } = heldClient(editable)
      await mount(
        <PictureDirectoriesContext.Provider value={directories}>
          <VenueScreen
            client={client}
            venueId="ven_demo"
            onOpenField={() => undefined}
            onClaimed={() => undefined}
            pickPhoto={async () => ({
              contentType: 'image/png',
              base64: 'AAAA'
            })}
          />
        </PictureDirectoriesContext.Provider>
      )
      const mark = (node: Element): boolean =>
        node.getAttribute('data-testid') === 'place-photo-empty'
      const drawn = (node: Element): boolean =>
        node.getAttribute('data-testid') === 'place-photo' &&
        node.innerHTML.includes(fileOf(url))
      const asked = (src: string): typeof pictures =>
        pictures.filter(picture => picture.src === src)
      await tapLabel('Add Example Park photo')
      await held[0].answer({ ...editable, photoUrl: url })
      expect(
        await crossed(
          async () => {
            await act(async () => {
              // The browser's asks again as the download's end draws it.
              asked(url).at(-1)!.onerror?.()
            })
            await settle(20)
          },
          reads('Add Example Park photo'),
          mark
        ),
        'to the mark'
      ).equals(true)
      const before = asked(url).length
      await settle(300)
      // The network goes and comes back with nothing else done on the screen.
      await act(async () => {
        directories.offline = true
      })
      await settle(300)
      expect(
        document.querySelectorAll('[data-testid="place-photo-empty"]')
      ).length(1)
      expect(asked(url)).length(before)
      expect(downloads).deep.equals([url])
      reachable = true
      await act(async () => {
        directories.offline = false
      })
      await settle(20)
      expect(downloads).deep.equals([url, url])
      expect(
        await crossed(
          async () => {
            await act(async () => {
              asked(fileOf(url)).at(-1)!.onload?.({})
            })
            await settle(20)
          },
          mark,
          drawn
        ),
        'back to the photo'
      ).equals(true)
      expect(asked(url)).length(before)
      expect(document.querySelector('[data-testid="next-photo"]')).equals(null)
    } finally {
      window.Image = original
    }
  })

  it('with Reduce Motion on, moves each part of the page once: its section whole, or by itself when the section changes size', async () => {
    // On a phone a move stays given until the next frame, held here.
    const undo = [preferMotion(true), onPhone()]
    const ask = globalThis.requestAnimationFrame
    let asked: FrameRequestCallback[] = []
    try {
      const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
      const venue = venueDetail({ fields: two, rights: waiting() })
      const { client, held } = heldClient(venue)
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
      const header = (words: string): Element =>
        [...document.querySelectorAll('*')].find(
          node => node.children.length === 0 && node.textContent === words
        )!
      const moves = (node: Element): number =>
        propsAbove<{ layout?: unknown }>(node, Animated.View).filter(
          ({ layout }) => layout != null
        ).length
      const parts = (): Record<string, number> => ({
        name: moves(header('Example Park')),
        fields: moves(header('Fields')),
        field: moves(find('Open Field 1')!),
        windows: moves(header('Date windows')),
        addWindow: moves(find('Add date window')!),
        blackouts: moves(header('Blackout dates')),
        addBlackout: moves(find('Add blackout dates')!),
        settings: moves(header('Venue settings')),
        map: moves(header('Map'))
      })
      const still = Object.fromEntries(
        Object.keys(parts()).map(key => [key, 0])
      )
      const once = Object.fromEntries(
        Object.keys(parts()).map(key => [key, key === 'name' ? 0 : 1])
      )
      expect(parts()).deep.equals(still)
      await openDay('Tuesday')
      await press('Delete Field 2')
      await tapText('Delete')
      globalThis.requestAnimationFrame = callback => asked.push(callback)
      const nextFrames = async (): Promise<void> => {
        await act(async () => {
          const due = asked
          asked = []
          for (const callback of due) callback(performance.now())
        })
      }
      // An error line comes over them all.
      await held[0].answer(new Error('Hours refused'))
      expect(parts()).deep.equals(once)
      await nextFrames()
      // A field goes: its card changes size, so its rows move by themselves.
      await held[1].answer({ ...venue, fields: [two[0]] })
      expect(find('Open Field 2')).equals(undefined)
      expect(parts()).deep.equals(once)
    } finally {
      globalThis.requestAnimationFrame = ask
      for (const one of undo.reverse()) one()
    }
  })

  it('takes a row out only once it has gone, with its divider', async () => {
    const restore = preferMotion(false)
    try {
      const two = [venueField(), venueField({ id: 'fld_two', name: 'Field 2' })]
      const { client, others } = usingClient(
        venueDetail({ fields: two, rights: waiting() })
      )
      await mount(
        <VenueScreen
          client={client}
          venueId="ven_demo"
          onOpenField={() => undefined}
          onClaimed={() => undefined}
        />
      )
      await layOutAll()
      await press('Delete Field 2')
      await tapText('Delete')
      await others[0].answer(
        venueDetail({ fields: [two[0]], rights: waiting() })
      )
      // Still drawn, hidden, as it shrinks away.
      const row = find('Open Field 2')
      expect(row?.closest('[aria-hidden="true"]') ?? null).not.equals(null)
      await settle(400)
      expect(find('Open Field 2')).equals(undefined)
      expect(find('Open Field 1')).not.equals(undefined)
    } finally {
      restore()
    }
  })
})

describe('the venue’s rows, dialogs and first load', () => {
  afterEach(unmount)

  /** A venue whose loads, and every write, wait for the test. */
  interface Rig {
    loads: Array<UseWrite<VenueDetail>>
    writes: Array<UseWrite<VenueDetail>>
    toast: ReturnType<typeof toasts>
  }
  async function mountHeld(venueId = 'ven_demo'): Promise<Rig> {
    const rig: Rig = { loads: [], writes: [], toast: toasts() }
    const client = {
      venue: async (...args: unknown[]) => await heldWrite(rig.loads, args),
      ...Object.fromEntries(
        [
          'updateVenue',
          'createField',
          'deleteField',
          'claimVenue',
          'decideVenueClaim',
          'endVenueClaim'
        ].map(method => [
          method,
          async (...args: unknown[]) =>
            await heldWrite(rig.writes, [method, ...args])
        ])
      )
    } as unknown as TeamStationClient
    await mount(
      // Its sheets are given all the time a test takes to be reported gone.
      <ModalPresenceProvider presence={createModalPresence(60000)}>
        <CoverableScene>
          <VenueScreen
            client={client}
            venueId={venueId}
            onOpenField={() => undefined}
            onClaimed={() => undefined}
            onNotice={rig.toast.handleNotice}
          />
        </CoverableScene>
      </ModalPresenceProvider>
    )
    return rig
  }
  /** The venue on show, answered with `venue`. */
  async function show(venue: VenueDetail): Promise<Rig> {
    const rig = await mountHeld()
    await rig.loads[0].answer(venue)
    return rig
  }
  /** Read again, as on Back from a field's screen, and answered with `venue`. */
  async function reread(rig: Rig, venue: VenueDetail): Promise<void> {
    await coverAndReveal()
    await rig.loads.at(-1)!.answer(venue)
  }
  /** The row holding the control named so, as its `Reveal` draws it. */
  const rowOf = (label: string): RevealProps =>
    propsAbove<RevealProps>(find(label)!, Reveal)[0]
  const gone = (label: string): boolean =>
    find(label)?.closest('[aria-hidden="true"]') != null
  const modalOf = (node: Element): AppModalProps =>
    propsAbove<AppModalProps>(node, Modal)[0]
  const input = (label: string): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!

  const second = venueField({ id: 'fld_two', name: 'Field 2' })
  const other = { ...REQUEST, id: 'vcl_c', leagueName: 'Demo League C' }

  it('takes a decided request, a withdrawn claim and a removed owner out as rows', async () => {
    const restore = preferMotion(false)
    try {
      const owners = ['a', 'd'].map(league => ({
        claimId: `vcl_${league}`,
        leagueId: `lea_${league}`,
        name: `Demo League ${league.toUpperCase()}`
      }))
      const mine = { ...REQUEST, id: 'vcl_m', leagueName: 'Demo League M' }
      const venue = venueDetail({
        fields: [venueField()],
        owners,
        claims: [REQUEST, other, mine],
        rights: {
          ...owner(),
          leaveClaimIds: ['vcl_m'],
          canRemoveOwners: true,
          decidableClaimIds: ['vcl_b', 'vcl_c']
        }
      })
      const rig = await show(venue)
      await layOutAll()
      const leaves = async (label: string, stays: string): Promise<void> => {
        expect(gone(label), label).equals(true)
        expect(gone(stays), stays).equals(false)
        await settle(400)
        expect(find(label), label).equals(undefined)
        expect(find(stays), stays).not.equals(undefined)
      }
      await press('Decline Demo League B')
      const declined = { ...venue, claims: [other, mine] }
      await rig.writes[0].answer(declined)
      await leaves('Decline Demo League B', 'Decline Demo League C')
      await press('Withdraw Demo League M')
      await tapText('Withdraw')
      const withdrawn = { ...declined, claims: [other] }
      await rig.writes[1].answer(withdrawn)
      await leaves('Withdraw Demo League M', 'Remove Demo League D')
      await animationsEnd()
      await press('Remove Demo League D')
      await tapText('Remove')
      await rig.writes[2].answer({ ...withdrawn, owners: [owners[0]] })
      await leaves('Remove Demo League D', 'Remove Demo League A')
      expect(rig.writes.map(write => write.args[0])).deep.equals([
        'decideVenueClaim',
        'endVenueClaim',
        'endVenueClaim'
      ])
    } finally {
      restore()
    }
  })

  it('crosses a field’s chevron to its switch and Delete as a second joins, and back', async () => {
    const venue = venueDetail({
      fields: [venueField()],
      rights: waiting(),
      uses: [use('a')]
    })
    const rig = await show(venue)
    const chevron = (node: Element): boolean =>
      node.getAttribute('aria-label') === 'Open Field 1' &&
      node.textContent!.includes('chevron_right')
    const two = { ...venue, fields: [venueField(), second] }
    expect(
      await crossed(
        async () => {
          await reread(rig, two)
        },
        chevron,
        reads('Delete Field 1')
      ),
      'joined'
    ).equals(true)
    expect(hasLabel('Use Field 1 for scheduling')).equals(true)
    expect(find('Open Field 1')!.textContent).not.includes('chevron_right')
    await press('Delete Field 2')
    await tapText('Delete')
    expect(
      await crossed(
        async () => {
          await rig.writes[0].answer(venue)
        },
        reads('Delete Field 1'),
        chevron
      ),
      'left'
    ).equals(true)
    expect(hasLabel('Delete Field 1')).equals(false)
  })

  it('with Reduce Motion, crosses a whole section as its rows join or leave, and stands otherwise', async () => {
    const restore = preferMotion(true)
    try {
      const venue = venueDetail({
        fields: [venueField()],
        rights: waiting(),
        uses: [use('a')]
      })
      const rig = await show(venue)
      const add = async (fields: VenueDetail['fields']): Promise<boolean> =>
        await crossed(
          async () => {
            await reread(rig, { ...venue, fields })
          },
          reads('Add field'),
          reads('Add field')
        )
      expect(await add([venueField(), second]), 'joined').equals(true)
      expect(await add([venueField({ sizes: [] }), second]), 'read').equals(
        false
      )
      expect(await add([venueField()]), 'left').equals(true)
    } finally {
      restore()
    }
  })

  it('with Reduce Motion, crosses the whole use card as its switch’s row goes or comes back', async () => {
    const restore = preferMotion(true)
    try {
      const venue = venueDetail({
        fields: [venueField()],
        rights: waiting(),
        uses: [use('a'), use('b')]
      })
      const rig = await show(venue)
      const found = async (fields: VenueDetail['fields']): Promise<boolean> =>
        await crossed(
          async () => {
            await reread(rig, { ...venue, fields })
          },
          reads('League'),
          reads('League')
        )
      expect(await found([venueField(), second]), 'goes').equals(true)
      expect(await found([venueField({ sizes: [] }), second]), 'read').equals(
        false
      )
      expect(await found([venueField()]), 'back').equals(true)
    } finally {
      restore()
    }
  })

  it('with Reduce Motion, moves what is below the hero by a cross-fade as its badges change', async () => {
    const restore = preferMotion(true)
    try {
      const venue = venueDetail({
        fields: [venueField()],
        owners: [
          { claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }
        ],
        rights: waiting()
      })
      const rig = await show(venue)
      /** Whether the Fields section was given its move while the venue loaded. */
      const moved = async (next: VenueDetail): Promise<boolean> => {
        let seen = false
        const observer = new window.MutationObserver(() => {
          const row = find('Open Field 1')
          if (row == null) return
          const [section] = propsAbove<RevealProps>(row, Reveal).slice(-1)
          if (section.layout != null) seen = true
        })
        observer.observe(document.body, { childList: true, subtree: true })
        await reread(rig, next)
        observer.disconnect()
        return seen
      }
      const another = { claimId: 'vcl_d', leagueId: 'lea_d', name: 'League D' }
      const two = { ...venue, owners: [...venue.owners, another] }
      expect(await moved(two), 'another badge').equals(true)
      expect(
        await moved({ ...two, owners: [...two.owners] }),
        'the same badges'
      ).equals(false)
    } finally {
      restore()
    }
  })

  it('with Reduce Motion, crosses the whole Claim section as it becomes a request', async () => {
    const restore = preferMotion(true)
    try {
      const venue = venueDetail({
        fields: [venueField()],
        rights: { ...waiting(), canClaim: true, canRequest: false }
      })
      const rig = await show(venue)
      /** The page's own section a control is in. */
      const sectionOf = (label: string): Element => {
        let at: Element = find(label)!
        while (!at.parentElement!.contains(find('Open Field 1')!))
          at = at.parentElement!
        return at
      }
      const claim = sectionOf('Claim')
      await reread(rig, {
        ...venue,
        rights: { ...venue.rights, canClaim: false, canRequest: true }
      })
      // A section of its own, so neither is drawn at the other's height.
      expect(sectionOf('Request to co-own')).not.equals(claim)
    } finally {
      restore()
    }
  })

  it('crosses a row a load renames, resizes or approves, under its own key', async () => {
    const pending = { ...REQUEST, id: 'vcl_m', leagueName: 'Demo League M' }
    const venue = venueDetail({
      fields: [venueField(), second],
      claims: [pending],
      rights: { ...waiting(), leaveClaimIds: ['vcl_m'] }
    })
    const rig = await show(venue)
    /** The list row an element is in, whatever is drawn in it. */
    const boxOf = (label: string): Element => {
      const at = find(label)!.closest(
        '[data-testid="relationship-action-row"]'
      )!
      return at.parentElement!.parentElement!
    }
    const row = boxOf('Open Field 1')
    const renamed = {
      ...venue,
      fields: [venueField({ name: 'Field 1 North' }), second]
    }
    expect(
      await crossed(
        async () => {
          await reread(rig, renamed)
        },
        reads('Field 1'),
        reads('Field 1 North')
      ),
      'name'
    ).equals(true)
    expect(boxOf('Open Field 1 North')).equals(row)
    const resized = {
      ...renamed,
      fields: [venueField({ name: 'Field 1 North', sizes: ['T-ball'] }), second]
    }
    expect(
      await crossed(
        async () => {
          await reread(rig, resized)
        },
        reads(sizesLabel(['46/60', '50/70'])),
        reads('T-ball')
      ),
      'sizes'
    ).equals(true)
    const claimed = boxOf('Withdraw Demo League M')
    expect(
      await crossed(
        async () => {
          await reread(rig, {
            ...resized,
            claims: [],
            owners: [
              { claimId: 'vcl_m', leagueId: 'lea_b', name: 'Demo League M' }
            ]
          })
        },
        reads('Withdraw Demo League M'),
        reads('Leave Demo League M')
      ),
      'approved'
    ).equals(true)
    expect(boxOf('Leave Demo League M')).equals(claimed)
    expect(text()).includes('Demo League MOwner')
  })

  it('slides rows a rename puts in another order, and none for a field that comes or goes', async () => {
    const restore = preferMotion(false)
    /** Whether a row was given a slide while `step` ran. */
    const slid = async (
      label: string,
      step: () => Promise<void>
    ): Promise<boolean> => {
      let seen = false
      const observer = new window.MutationObserver(() => {
        if (find(label) != null && rowOf(label).layout != null) seen = true
      })
      observer.observe(document.body, { childList: true, subtree: true })
      await step()
      await settle(0)
      observer.disconnect()
      return seen
    }
    try {
      const venue = venueDetail({
        fields: [venueField(), second],
        rights: waiting()
      })
      const rig = await show(venue)
      await layOutAll()
      const third = venueField({ id: 'fld_three', name: 'Field 0' })
      const three = { ...venue, fields: [third, venueField(), second] }
      expect(
        await slid('Open Field 1', async () => {
          await reread(rig, three)
        }),
        'joined'
      ).equals(false)
      expect(
        await slid('Open Field 1', async () => {
          await reread(rig, venue)
        }),
        'left'
      ).equals(false)
      const renamed = {
        ...venue,
        fields: [second, venueField({ name: 'North field' })]
      }
      expect(
        await slid('Open Field 2', async () => {
          await reread(rig, renamed)
        }),
        'renamed'
      ).equals(true)
      expect(before(find('Open Field 2')!, find('Open North field')!)).equals(
        true
      )
    } finally {
      restore()
    }
  })

  it('fades Add field out with what it held, adding nothing more, and opens it empty', async () => {
    const venue = venueDetail({ rights: owner() })
    const rig = await show(venue)
    await press('Add field')
    await fill('Field name', 'North diamond')
    await tapLabel('50/70')
    await tapGoing('Cancel')
    const held = (): Array<string | null> => [
      input('Field name').value,
      document
        .querySelector('[role="checkbox"][aria-label="50/70"]')!
        .getAttribute('aria-checked')
    ]
    expect(modalOf(input('Field name')).visible).equals(false)
    expect(held()).deep.equals(['North diamond', 'true'])
    // Pressed as it goes, it adds nothing.
    await tapGoing('Add field')
    expect(rig.writes).length(0)
    // Opened again before it had gone, it starts afresh.
    await press('Add field')
    expect(modalOf(input('Field name')).visible).equals(true)
    expect(held()).deep.equals(['', 'false'])
    await fill('Field name', 'South diamond')
    await tapGoing('Add field')
    await rig.writes[0].answer({ ...venue, fields: [venueField()] })
    expect(modalOf(input('Field name')).visible).equals(false)
    expect(held()[0]).equals('South diamond')
    await animationsEnd()
    expect(input('Field name')).equals(null)
    await press('Add field')
    expect(held()).deep.equals(['', 'false'])
  })

  it('fades Size switch time out with its minutes, saving nothing more, as its row crosses to them', async () => {
    const venue = venueDetail({ rights: owner() })
    const rig = await show(venue)
    await press('Change size switch time')
    await fill('Minutes', '45')
    await tapGoing('Cancel')
    expect(modalOf(input('Minutes')).visible).equals(false)
    expect(input('Minutes').value).equals('45')
    await tapGoing('Save')
    expect(rig.writes).length(0)
    // Opened again before it had gone: the venue's own minutes.
    await press('Change size switch time')
    expect(modalOf(input('Minutes')).visible).equals(true)
    expect(input('Minutes').value).equals('0')
    await fill('Minutes', '30')
    const line = (minutes: number): string =>
      `${minutes} minutes to change a field from one size to another`
    expect(
      await crossed(
        async () => {
          await tapGoing('Save')
          await rig.writes[0].answer({ ...venue, sizeSwitchMinutes: 30 })
        },
        reads(line(0)),
        reads(line(30))
      )
    ).equals(true)
    expect(modalOf(input('Minutes')).visible).equals(false)
    expect(input('Minutes').value).equals('30')
    await animationsEnd()
    expect(input('Minutes')).equals(null)
  })

  it('draws the dialog alone as the minutes are typed, not the page behind it', async () => {
    await show(venueDetail({ rights: owner(), sizeSwitchMinutes: 15 }))
    await press('Change size switch time')
    expect(input('Minutes').value).equals('15')
    const [page] = propsOf<object>(Screen)
    for (const typed of ['1', '', '4', '45']) {
      await fill('Minutes', typed)
      expect(input('Minutes').value).equals(typed)
      expect(propsOf<object>(Screen)[0]).equals(page)
    }
  })

  for (const [dialog, open, field, typed] of [
    ['Size switch time', 'Change size switch time', 'Minutes', '4'],
    ['Add field', 'Add field', 'Field name', 'North']
  ])
    it(`makes one commit of a digit or letter typed in ${dialog}, its button drawn no more than it changes`, async () => {
      let commits = 0
      const { client } = heldClient(venueDetail({ rights: owner() }))
      await mount(
        <Profiler
          id="venue"
          onRender={() => {
            commits++
          }}
        >
          <VenueScreen
            client={client}
            venueId="ven_demo"
            onOpenField={() => undefined}
            onClaimed={() => undefined}
          />
        </Profiler>
      )
      await press(open)
      await fill(field, typed)
      commits = 0
      await fill(field, `${typed}5`)
      expect(commits).equals(1)
    })

  it('crosses Claim to Request to co-own as another league’s claim is approved', async () => {
    const venue = venueDetail({ fields: [venueField()], rights: claimer() })
    const rig = await show(venue)
    expect(
      await crossed(
        async () => {
          await reread(rig, {
            ...venue,
            owners: [
              { claimId: 'vcl_d', leagueId: 'lea_d', name: 'Demo League D' }
            ],
            rights: { ...claimer(), canClaim: false, canRequest: true }
          })
        },
        reads('Claim'),
        reads('Request to co-own')
      )
    ).equals(true)
    expect(text()).not.includes(CLAIM_TEXT)
  })

  /**
   * Presses the button a dialog or the page draws under these words, whose
   * write waits, and then the copy of it still fading out, as Enter pressed
   * twice does: a key reaches what a pointer does not.
   */
  async function pressTwice(words: string): Promise<HTMLElement> {
    const old = buttons()
      .reverse()
      .find(
        node =>
          node.textContent === words &&
          node.closest('[aria-hidden="true"]') == null
      )!
    await act(async () => {
      old.click()
    })
    expect(old.isConnected).equals(true)
    expect(old.closest('[aria-hidden="true"]')).not.equals(null)
    await again(old)
    return old
  }
  const again = async (old: HTMLElement): Promise<void> => {
    await act(async () => {
      old.click()
    })
  }

  it('adds one field for two presses, and one more for a try after a refusal', async () => {
    const venue = venueDetail({ rights: owner() })
    const rig = await show(venue)
    await press('Add field')
    await fill('Field name', 'North diamond')
    await pressTwice('Add field')
    expect(rig.writes).length(1)
    await rig.writes[0].answer(new Error('That name is taken'))
    await settle()
    const old = await pressTwice('Add field')
    expect(rig.writes).length(2)
    // Answered before the old copy has gone: the dialog is closing.
    await rig.writes[1].answer({ ...venue, fields: [venueField()] })
    await again(old)
    expect(rig.writes).length(2)
    expect(rig.toast.shown).deep.equals(['North diamond added.'])
  })

  it('saves the size switch time once for two presses, and once more for a try after a refusal', async () => {
    const venue = venueDetail({ rights: owner() })
    const rig = await show(venue)
    await press('Change size switch time')
    await fill('Minutes', '30')
    await pressTwice('Save')
    expect(rig.writes).length(1)
    await rig.writes[0].answer(new Error('Too long'))
    await settle()
    // A second save would have waited behind the first.
    expect(rig.writes).length(1)
    const old = await pressTwice('Save')
    expect(rig.writes).length(2)
    await rig.writes[1].answer({ ...venue, sizeSwitchMinutes: 30 })
    await again(old)
    expect(rig.writes).length(2)
    expect(rig.toast.shown).deep.equals(['Size switch time saved.'])
  })

  for (const [words, rights] of [
    ['Claim', { canClaim: true }],
    ['Request to co-own', { canClaim: false, canRequest: true }]
  ] as const)
    it(`sends one claim for two presses of ${words}, and one more for a try after a refusal`, async () => {
      const venue = venueDetail({
        fields: [venueField()],
        rights: { ...claimer(), ...rights }
      })
      const rig = await show(venue)
      await pressTwice(words)
      expect(rig.writes).length(1)
      await rig.writes[0].answer(new Error('The server is busy'))
      await settle()
      expect(rig.toast.failed).deep.equals(['The server is busy'])
      const old = await pressTwice(words)
      expect(rig.writes).length(2)
      // Answered before the old copy has gone: the league has its claim.
      await rig.writes[1].answer({
        ...venue,
        rights: { ...claimer(), canClaim: false, claimLeagues: [] }
      })
      await again(old)
      expect(rig.writes).length(2)
      expect(rig.toast.failed).length(1)
    })

  it('opens no list of leagues to claim for while a claim is out', async () => {
    const venue = venueDetail({
      fields: [venueField()],
      rights: {
        ...claimer(),
        claimLeagues: [
          { id: 'lea_a', name: 'Demo League A' },
          { id: 'lea_c', name: 'Demo League C' }
        ]
      }
    })
    const rig = await show(venue)
    const old = find('Claim')!
    await press('Claim')
    const sheet = find('Demo League C')!
    await act(async () => {
      sheet.click()
    })
    expect(rig.writes.map(write => write.args)).deep.equals([
      ['claimVenue', 'ven_demo', 'lea_c']
    ])
    expect(modalOf(sheet).visible).equals(false)
    await again(old)
    expect(modalOf(sheet).visible).equals(false)
    expect(rig.writes).length(1)
  })

  it('fades the spinner, a failed load and the page each into the other’s place', async () => {
    const rig = await mountHeld()
    const spinner = (): Element | null =>
      document.querySelector('[aria-label="Loading venue"]')
    const alert = (): Element | null => document.querySelector('[role="alert"]')
    const spinning = (): RevealProps =>
      propsAbove<RevealProps>(spinner()!, Reveal)[0]
    expect([spinning().still, spinning().appear]).deep.equals([true, true])
    await rig.loads[0].answer(new Error('No signal'))
    await settle()
    expect(spinner()).equals(null)
    expect(motionAbove(alert()!).props).include({
      entering: FADE_IN,
      exiting: FADE_OUT
    })
    await press('Retry')
    expect(alert()).equals(null)
    expect(spinning().shown).equals(true)
    // The spinner is still drawn as the page joins, to fade where it stands.
    const waiting = spinner()!
    const order: string[] = []
    const holds = (nodes: NodeList, wanted: (node: Node) => boolean): boolean =>
      [...nodes].some(wanted)
    const observer = new MutationObserver(records => {
      for (const { addedNodes, removedNodes } of records) {
        if (holds(removedNodes, node => node.contains(waiting)))
          order.push('spinner gone')
        if (
          holds(
            addedNodes,
            node => node.textContent?.includes('Example Park') === true
          )
        )
          order.push('page drawn')
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    await rig.loads[1].answer(venueDetail())
    await settle()
    observer.disconnect()
    expect(order[0]).equals('page drawn')
    expect(order).includes('spinner gone')
    expect(spinner()).equals(null)
    const name = lineOf('Example Park')
    let page: { entering?: unknown } | undefined
    for (let at: Element | null = name; at != null; at = at.parentElement) {
      const { props } = motionAbove(at)
      if (props.entering === FADE_IN) page = props
    }
    expect(page).not.equals(undefined)
  })
})
