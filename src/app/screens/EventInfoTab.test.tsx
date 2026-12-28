import { expect } from 'chai'
import type { Cleaner } from 'cleaners'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { TeamStationClient } from '../../common/api'
import { asEventInfo, type EventInfo } from '../../common/eventInfo'
import type { UmpireGameBlock } from '../../common/umpireSchedule'
import { userIdOfGumbo } from '../../common/userId'
import { MAIN_FIELD } from '../../common/venues'
import { standing, standingText } from '../../test/fadingCopy'
import { mapDocumentOf } from '../../test/mapFrameDom'
import { type SuccessNotice, SuccessToast } from '../components/SuccessToast'
import { ThemeProvider } from '../theme/ThemeContext'
import { EventInfoTab } from './EventInfoTab'
import type { RsvpEvent } from './EventRsvpModal'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})
const initial = (): EventInfo =>
  asEventInfo({
    id: 'g1',
    eventKind: 'game',
    title: null,
    teamId: 'home',
    teamName: 'Owls',
    startAt: '2027-04-10T18:00:00Z',
    endAt: null,
    timezone: 'UTC',
    venue: null,
    address: null,
    latitude: null,
    longitude: null,
    status: 'scheduled',
    canManage: false,
    replyUserIds: [userIdOfGumbo(101), userIdOfGumbo(103), userIdOfGumbo(104)],
    attendees: [
      {
        userId: userIdOfGumbo(101),
        gumboId: 101,
        name: 'Babe R',
        avatarUrl: null,
        response: null,
        canReply: true,
        isTeamParticipant: true,
        isPlayer: true
      },
      {
        userId: userIdOfGumbo(103),
        gumboId: 103,
        name: 'Mike T',
        avatarUrl: null,
        response: null,
        canReply: true,
        isTeamParticipant: true,
        isPlayer: true
      },
      {
        userId: userIdOfGumbo(104),
        gumboId: 104,
        name: 'Ichiro',
        avatarUrl: null,
        response: null,
        canReply: true,
        isTeamParticipant: true,
        isPlayer: true
      },
      {
        userId: userIdOfGumbo(102),
        gumboId: 102,
        name: 'Lou G',
        avatarUrl: null,
        response: 'no',
        canReply: false,
        isTeamParticipant: true,
        isPlayer: false
      }
    ]
  })
const EVENT: RsvpEvent = {
  id: 'g1',
  homeTeamId: 'home',
  homeTeamName: 'Owls',
  awayTeamName: 'Demo Eagles',
  eventKind: 'game',
  eventType: 'game',
  title: ''
}
async function render(
  client: TeamStationClient,
  umpires?: UmpireGameBlock,
  onOpenPerson?: (userId: string, name: string) => void
): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <EventInfoTab
          client={client}
          eventId="g1"
          event={EVENT}
          umpires={umpires}
          onOpenPerson={onOpenPerson}
        />
      </ThemeProvider>
    )
  })
}
/** Opens the RSVP modal from anywhere in the card, as the schedule does. */
async function openReplies(): Promise<void> {
  await click('[data-testid="event-replies-open"]')
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(document.querySelector('[data-testid="event-rsvp-modal"]')).not.equals(
    null
  )
}
const status = (userId: number): HTMLElement =>
  document.querySelector(
    `[data-testid="event-reply-status-${userIdOfGumbo(userId)}"]`
  )!
async function click(selector: string): Promise<void> {
  const button = selector.startsWith('[')
    ? document.querySelector<HTMLElement>(selector)
    : [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.textContent === selector
      )
  expect(button, selector).not.equals(null)
  await act(async () => {
    button!.click()
    await Promise.resolve()
  })
}
/** Holds the mouse on it until its long press fires, then lets go. */
async function longPress(selector: string): Promise<void> {
  const node = document.querySelector<HTMLElement>(selector)
  expect(node, selector).not.equals(null)
  await act(async () => {
    for (const type of ['mousedown', 'mouseup']) {
      node!.dispatchEvent(
        new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          buttons: type === 'mousedown' ? 1 : 0
        })
      )
      if (type === 'mousedown')
        await new Promise(resolve => setTimeout(resolve, 600))
    }
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}
/** Each notice the tab raised, with the tone it raised it in. */
let raised: Array<{ message: string; tone?: 'error' }> = []
/** The tab beside the shell's toast, which its notices go to. */
function InfoWithToast({
  client
}: {
  client: TeamStationClient
}): React.ReactElement {
  const [notice, setNotice] = useState<SuccessNotice>()
  return (
    <>
      <EventInfoTab
        client={client}
        eventId="g1"
        event={EVENT}
        onNotice={(message, tone) => {
          raised.push({ message, tone })
          setNotice({ id: Date.now(), message, tone })
        }}
      />
      <SuccessToast notice={notice} />
    </>
  )
}
async function renderWithToast(client: TeamStationClient): Promise<void> {
  raised = []
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <InfoWithToast client={client} />
      </ThemeProvider>
    )
  })
}
/** The toast's message, outside the tab. */
const toast = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="alert"]')].find(
    node => node.closest('[data-testid="event-info"]') == null
  )
/**
 * The notice shows in the toast, which floats over the page, and nowhere in
 * the tab: no line of the tab's own pushes its cards down. A failure is
 * raised with the error tone and drawn on the danger colour; a confirmation
 * has no tone and keeps the blue tint.
 */
function expectOverlaid(message: string, tone?: 'error'): void {
  expect(raised[raised.length - 1]).deep.equals({ message, tone })
  const shown = toast()
  expect(shown?.textContent).equals(message)
  expect(getComputedStyle(shown!.parentElement!).backgroundColor).equals(
    tone === 'error' ? 'rgba(186, 26, 26, 0.82)' : 'rgba(23, 105, 210, 0.82)'
  )
  let floating: HTMLElement | null = shown!
  while (floating != null && getComputedStyle(floating).position !== 'absolute')
    floating = floating.parentElement
  expect(floating, 'the toast floats over the page').not.equals(null)
  const tab = document.querySelector('[data-testid="event-info"]')!
  expect(tab.textContent).not.includes(message)
  expect(tab.querySelector('[aria-live="polite"]')).equals(null)
}
const clientFor = (info = initial()): TeamStationClient => {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  // Replies are kept, so a reload shows what was saved.
  client.eventInfo = async () => structuredClone(info)
  client.eventLocation = async () => ({
    latitude: 34,
    longitude: 12,
    tileUrl: 'https://example.test/{z}/{x}/{y}'
  })
  client.saveRsvp = async (_id, userId, response) => {
    info.attendees = info.attendees.map(row =>
      row.userId === userId ? { ...row, response } : row
    )
    return { userId, response }
  }
  return client
}
describe('event Info location and family controls', () => {
  it('puts umpire person cards ahead of ordinary attendance without replacing RSVP controls', async () => {
    await render(clientFor(), {
      positions: [
        {
          slot: 'type:1',
          typeId: 'type',
          typeName: 'First Base',
          ordinal: 1,
          required: true,
          person: { userId: 'ump', name: 'Mike T' }
        }
      ]
    })
    const sections = [
      ...document.querySelectorAll(
        '[data-testid="game-umpires"], [data-testid^="attendance-"]'
      )
    ]
    expect(sections[0].getAttribute('data-testid')).equals('game-umpires')
    expect(sections.length).greaterThan(1)
    expect(sections[0].textContent).contains('First Base')
    expect(
      document.querySelector('[data-testid="event-replies-open"]')
    ).not.equals(null)
  })
  it('opens an umpire’s league card from their row when the block names the league', async () => {
    const block: UmpireGameBlock = {
      positions: [
        {
          slot: 'type:1',
          typeId: 'type',
          typeName: 'Plate',
          ordinal: 1,
          required: true,
          person: { userId: 'ump', name: 'Mike T', openable: true }
        }
      ]
    }
    const opened: Array<[string, string]> = []
    const open = (userId: string, name: string): void => {
      opened.push([userId, name])
    }
    await render(clientFor(), { ...block, leagueId: 'lea_1' }, open)
    const row = (): HTMLElement | null =>
      document.querySelector<HTMLElement>(
        '[data-testid="umpire-person-ump"] [role="button"]'
      )
    expect(row()).not.equals(null)
    await act(async () => {
      row()!.click()
      await Promise.resolve()
    })
    expect(opened).deep.equals([['ump', 'Mike T']])
    await act(async () => {
      root?.unmount()
    })
    // Without the league (a reader who may not open the card), or without
    // the opener, the row is plain.
    await render(clientFor(), block, open)
    expect(row()).equals(null)
    await act(async () => {
      root?.unmount()
    })
    await render(clientFor(), { ...block, leagueId: 'lea_1' })
    expect(row()).equals(null)
    await act(async () => {
      root?.unmount()
    })
    // An umpire whose card no longer opens (their role was taken away).
    await render(
      clientFor(),
      {
        leagueId: 'lea_1',
        positions: block.positions.map(position => ({
          ...position,
          person: { userId: 'ump', name: 'Mike T' }
        }))
      },
      open
    )
    expect(row()).equals(null)
  })
  it('paints the Info the phone stored while the read waits out its deadline, then the server’s answer', async () => {
    const client = clientFor()
    const keys: string[] = []
    let answer: (info: EventInfo) => void = () => undefined
    client.cached = async <T,>(key: string, cleaner: Cleaner<T>) => {
      keys.push(key)
      return key === '/events/g1/info' ? cleaner(initial()) : undefined
    }
    client.eventInfo = async () =>
      await new Promise<EventInfo>(resolve => {
        answer = resolve
      })
    await render(client)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(keys).deep.equals(['/events/g1/info'])
    expect(
      document.querySelector('[aria-label="Loading event information"]')
    ).equals(null)
    expect(document.body.textContent).contains('Babe R')
    await act(async () => {
      answer({
        ...initial(),
        attendees: initial().attendees.map(row => ({
          ...row,
          name: row.name === 'Babe R' ? 'Babe Ruth' : row.name
        }))
      })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(document.body.textContent).contains('Babe Ruth')
  })
  it('uses the displayed map coordinates for venue-only directions after lookup', async () => {
    const client = clientFor({ ...initial(), venue: 'Demo Park' })
    let complete:
      | ((location: {
          latitude: number
          longitude: number
          tileUrl: string
        }) => void)
      | undefined
    client.eventLocation = async () =>
      await new Promise(resolve => {
        complete = resolve
      })
    let openedUrl = ''
    const open = window.open.bind(window)
    window.open = url => {
      openedUrl = String(url)
      return null
    }
    try {
      await render(client)
      expect(
        document
          .querySelector('[data-testid="event-directions"]')
          ?.getAttribute('aria-label')
      ).equals('Directions unavailable')
      await click('[data-testid="event-directions"]')
      expect(openedUrl).equals('')
      await act(async () => {
        complete!({
          latitude: 34,
          longitude: 12,
          tileUrl: 'https://example.test/{z}/{x}/{y}'
        })
      })
      await click('[data-testid="event-address"]')
      expect(new URL(openedUrl).searchParams.get('destination')).equals('34,12')
      expect(
        document.querySelector('[data-testid="event-address"]')?.textContent
      ).equals('Demo Park')
    } finally {
      window.open = open
    }
  })
  it('says over the page that directions are unavailable for a venue with no point while Google is down', async () => {
    const client = clientFor({ ...initial(), venue: 'Demo Park' })
    client.eventLocation = async () => ({
      latitude: null,
      longitude: null,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      mapUnavailable: true
    })
    let openedUrl = ''
    const open = window.open.bind(window)
    window.open = url => {
      openedUrl = String(url)
      return null
    }
    try {
      await renderWithToast(client)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      const card = document.querySelector('[data-testid="event-location"]')!
      expect(card.querySelector('iframe')).equals(null)
      expect(card.querySelector('[aria-label="Loading map"]')).equals(null)
      expect(card.querySelector('[role="alert"]')).equals(null)
      expect(toast()).equals(undefined)
      await click('[data-testid="event-directions"]')
      expect(openedUrl).equals('')
      expectOverlaid('Directions are unavailable right now.', 'error')
    } finally {
      window.open = open
    }
  })
  it('says over the page that the address was copied, or could not be', async () => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    let copied = ''
    let refuse = false
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (refuse) throw new Error('Clipboard refused')
          copied = text
        }
      }
    })
    try {
      await renderWithToast(
        clientFor({ ...initial(), venue: 'Demo Park', address: '1 Demo Way' })
      )
      await longPress('[data-testid="event-directions"]')
      expect(copied).equals('1 Demo Way')
      expectOverlaid('Address copied')
      refuse = true
      await longPress('[data-testid="event-directions"]')
      expectOverlaid('The address could not be copied. Try again.', 'error')
    } finally {
      if (clipboard == null)
        delete (navigator as unknown as Record<string, unknown>).clipboard
      else Object.defineProperty(navigator, 'clipboard', clipboard)
    }
  })
  it('shows a field-linked game’s warnings under its address, and none without them', async () => {
    const client = clientFor({
      ...initial(),
      venue: 'Example Park',
      address: '1 Example Way, Demo City',
      fieldWarnings: [
        {
          kind: 'conflict',
          message:
            'Another game is booked on Field 1 at Example Park at the same time.'
        }
      ]
    })
    client.eventLocation = async () => ({
      latitude: 40,
      longitude: -75,
      tileUrl: 'https://example.test/{z}/{x}/{y}'
    })
    await render(client)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(
      document.querySelector('[data-testid="event-field-warnings"]')
        ?.textContent
    ).equals(
      'Another game is booked on Field 1 at Example Park at the same time.'
    )
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    await render(
      clientFor({ ...initial(), venue: 'Demo Park', fieldWarnings: [] })
    )
    expect(
      document.querySelector('[data-testid="event-field-warnings"]')
    ).equals(null)
  })
  it('shows a practice warning on its own below a game address', async () => {
    const message = 'A practice is booked on Diamond from 5:30 PM to 7:00 PM'
    await render(
      clientFor({
        ...initial(),
        venue: 'Example Park',
        address: '1 Example Way',
        practiceWarnings: [{ eventId: 'practice', message }]
      })
    )
    expect(
      document.querySelector('[data-testid="event-field-warnings"]')
        ?.textContent
    ).equals(message)
  })
  it('shows the assigned practice diamond beside the park name', async () => {
    await render(
      clientFor({
        ...initial(),
        eventKind: 'event',
        eventType: 'practice',
        venue: 'Example Park',
        address: '1 Example Way',
        practiceFieldName: 'North diamond'
      })
    )
    expect(
      document.querySelector('[data-testid="event-place"]')?.textContent
    ).equals('Example Park/North diamond')
  })
  it('names a game’s field by its venue alone while it is the venue’s only Main field', async () => {
    await render(
      clientFor({
        ...initial(),
        venue: 'Example Park',
        address: '1 Example Way',
        field: {
          id: 'fld_main',
          name: MAIN_FIELD,
          size: '50/70',
          latitude: 40.0212,
          longitude: -75.2191,
          byVenue: true
        }
      })
    )
    expect(
      document.querySelector('[data-testid="event-place"]')?.textContent
    ).equals('Example Park')
  })
  it('names a practice’s field alone when it has no venue name', async () => {
    await render(
      clientFor({
        ...initial(),
        eventKind: 'event',
        eventType: 'practice',
        venue: null,
        address: '1 Example Way',
        practiceFieldName: 'North diamond'
      })
    )
    expect(
      document.querySelector('[data-testid="event-place"]')?.textContent
    ).equals('North diamond')
  })
  it('titles a field-linked game with its venue and field, and routes to the field’s point', async () => {
    const client = clientFor({
      ...initial(),
      venue: 'Example Park',
      address: '1 Example Way, Demo City',
      latitude: 40.0212,
      longitude: -75.2191,
      field: {
        id: 'fld_one',
        name: 'Field 1',
        size: '50/70',
        latitude: 40.0212,
        longitude: -75.2191,
        byVenue: false
      }
    })
    client.eventLocation = async () => ({
      latitude: 40.0212,
      longitude: -75.2191,
      tileUrl: 'https://example.test/{z}/{x}/{y}'
    })
    const opened: string[] = []
    const open = window.open.bind(window)
    window.open = url => {
      opened.push(String(url))
      return null
    }
    const info = console.info
    console.info = () => undefined
    try {
      await render(client)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      const place = document.querySelector('[data-testid="event-place"]')
      expect(place?.textContent).equals('Example Park/Field 1')
      const address = document.querySelector('[data-testid="event-address"]')
      expect(address?.textContent).equals('1 Example Way, Demo City')
      // The title comes before the address.
      expect(
        place!.compareDocumentPosition(address!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      await click('[data-testid="event-directions"]')
      expect(opened).deep.equals([
        'https://www.google.com/maps/dir/?api=1&destination=40.0212,-75.2191'
      ])
      // A field-less game still routes to its address text.
      await act(async () => root?.unmount())
      document.body.replaceChildren()
      opened.length = 0
      await render(
        clientFor({
          ...initial(),
          venue: 'Demo Park',
          address: '100 Demo Avenue, Demo City'
        })
      )
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      expect(
        document.querySelector('[data-testid="event-place"]')?.textContent
      ).equals('Demo Park')
      await click('[data-testid="event-directions"]')
      expect(opened).deep.equals([
        'https://www.google.com/maps/dir/?api=1&destination=' +
          encodeURIComponent('100 Demo Avenue, Demo City')
      ])
    } finally {
      window.open = open
      console.info = info
    }
  })
  it('shows a failure to open a field’s directions', async () => {
    const client = clientFor({
      ...initial(),
      venue: 'Example Park',
      address: '1 Example Way, Demo City',
      field: {
        id: 'fld_one',
        name: 'Field 1',
        size: '50/70',
        latitude: 40.0212,
        longitude: -75.2191,
        byVenue: false
      }
    })
    const open = window.open.bind(window)
    window.open = () => {
      throw new Error('Pop-ups are blocked.')
    }
    const info = console.info
    console.info = () => undefined
    try {
      await renderWithToast(client)
      await click('[data-testid="event-directions"]')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      expectOverlaid('Pop-ups are blocked.', 'error')
    } finally {
      window.open = open
      console.info = info
    }
  })
  it('keeps date/time in the hero and renders no duplicate beneath tabs', async () => {
    await render(clientFor())
    expect(document.body.textContent)
      .not.includes('UTC')
      .and.not.includes('2027')
  })
  it('lists each family reply as coloured text, opens the RSVP modal from anywhere in the card, and groups replies in order', async () => {
    const client = clientFor()
    let locations = 0
    client.eventLocation = async () => {
      locations++
      throw new Error('must not request an absent address')
    }
    await render(client)
    expect(document.body.textContent).includes('ARE YOU GOING?')
    // No capsules on the page: one line a person, the reply on the right.
    expect(document.querySelectorAll('[role="radiogroup"]')).length(0)
    const card = document.querySelector('[data-testid="event-replies"]')!
    expect(card.querySelectorAll('[data-testid^="event-reply-row-"]')).length(3)
    expect(document.querySelectorAll('[data-testid="event-replies"]')).length(1)
    expect([101, 103, 104].map(id => status(id).textContent)).deep.equals([
      'No reply',
      'No reply',
      'No reply'
    ])
    expect(document.querySelector('iframe')).equals(null)
    expect(locations).equals(0)
    await openReplies()
    expect(document.querySelectorAll('[role="radiogroup"]')).length(3)
    await click('[data-testid="event-rsvp-usr_111111111111111111112k-0"]')
    await click('[data-testid="event-rsvp-usr_111111111111111111112n-2"]')
    await click('[data-testid="event-rsvp-usr_111111111111111111112o-0"]')
    await click('[data-testid="event-rsvp-usr_111111111111111111112k-1"]')
    expect(
      document
        .querySelector(
          '[data-testid="event-rsvp-usr_111111111111111111112k-1"]'
        )
        ?.getAttribute('aria-checked')
    ).equals('true')
    await click('Done')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(document.querySelector('[data-testid="event-rsvp-modal"]')).equals(
      null
    )
    expect([101, 103, 104].map(id => status(id).textContent)).deep.equals([
      'Maybe',
      'No',
      'Yes'
    ])
    // Blue, red and green, as on the capsule.
    expect([101, 103, 104].map(id => status(id).style.color)).deep.equals([
      'rgb(35, 118, 207)',
      'rgb(203, 57, 65)',
      'rgb(32, 138, 75)'
    ])
    expect(
      document.querySelector('[data-testid="attendance-players-yes"]')
        ?.textContent
    ).includes('Ichiro')
    expect(
      document.querySelector('[data-testid="attendance-players-maybe"]')
        ?.textContent
    ).includes('Babe R')
    expect(
      document.querySelector('[data-testid="attendance-players-no"]')
        ?.textContent
    ).includes('Mike T')
    expect(
      document.querySelector('[data-testid="attendance-others-no"]')
        ?.textContent
    ).includes('Lou G')
    expect(
      document.querySelector('[data-testid="attendance-players-noReply"]')
    ).equals(null)
    expect(document.body.textContent).not.includes('No one yet')
  })
  it('rolls back only a failed row and lets a different child write while it is pending', async () => {
    const client = clientFor()
    let rejectRow: (error: Error) => void = () => undefined
    client.saveRsvp = async (_id, userId, response) =>
      userId === userIdOfGumbo(101)
        ? await new Promise((_resolve, reject) => {
            rejectRow = reject
          })
        : { userId, response }
    await render(client)
    await openReplies()
    await click('[data-testid="event-rsvp-usr_111111111111111111112k-0"]')
    expect(
      document
        .querySelector(
          '[data-testid="event-rsvp-usr_111111111111111111112k-0"]'
        )
        ?.getAttribute('aria-disabled')
    ).equals('true')
    await click('[data-testid="event-rsvp-usr_111111111111111111112o-2"]')
    await act(async () => {
      rejectRow(new Error('Your guardian access changed. Reload.'))
    })
    expect(document.body.textContent).includes('Your guardian access changed')
    expect(
      document.querySelector(
        '[data-testid="event-rsvp-usr_111111111111111111112k-1"]'
      )?.textContent
    ).equals('No reply')
    expect(
      document
        .querySelector(
          '[data-testid="event-rsvp-usr_111111111111111111112o-2"]'
        )
        ?.getAttribute('aria-checked')
    ).equals('true')
    client.saveRsvp = async (_id, userId, response) => ({ userId, response })
    await click('[data-testid="event-rsvp-usr_111111111111111111112k-0"]')
    expect(document.body.textContent).not.includes(
      'Your guardian access changed'
    )
    await click('Done')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
  })
  it('shows recoverable initial load and map failures, then renders the actual map document on retry', async () => {
    const info = {
      ...initial(),
      address: '1 Demo Way',
      endAt: '2027-04-10T20:00:00Z'
    }
    const client = clientFor(info)
    client.eventInfo = async () => {
      throw new Error('Attendance unavailable')
    }
    await render(client)
    expect(document.body.textContent).includes('Attendance unavailable')
    client.eventInfo = async () => info
    client.eventLocation = async () => {
      throw new Error('Map unavailable')
    }
    await click('Retry event information')
    expect(document.body.textContent).includes('Map unavailable')
    client.eventLocation = async () => ({
      latitude: 34,
      longitude: 12,
      tileUrl: 'https://example.test/{z}/{x}/{y}'
    })
    // The error and its button stand the card's own gap apart.
    const error = document.querySelector('[role="alert"]')!
    const card = document.querySelector('[data-testid="event-location"]')!
    expect(error.textContent).equals('Map unavailable')
    expect(error.parentElement!.textContent).includes('Retry map')
    expect(getComputedStyle(error.parentElement!).gap)
      .equals(getComputedStyle(card).gap)
      .and.not.equals('')
    await click('Retry map')
    expect(mapDocumentOf(document.querySelector('iframe'))).includes('L.map')
    expect(standingText(card)).not.includes('Map unavailable')
    expect(standing('[aria-label="Loading map"]', card)).deep.equals([])
    expect(document.body.textContent).not.includes('8:00 PM')
  })
  it('shows no map, no loading and no error while Google is down, keeping the address', async () => {
    const client = clientFor({ ...initial(), address: '1 Demo Way' })
    client.eventLocation = async () => ({
      latitude: null,
      longitude: null,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      mapUnavailable: true
    })
    await render(client)
    const card = document.querySelector('[data-testid="event-location"]')!
    expect(card.querySelector('iframe')).equals(null)
    expect(card.querySelector('[aria-label="Loading map"]')).equals(null)
    expect(card.querySelector('[role="alert"]')).equals(null)
    expect(card.textContent).not.includes('could not be located')
    expect(card.textContent).not.includes('Retry map')
    expect(card.textContent).includes('1 Demo Way')
  })
  it('closes the space of a map that cannot draw, keeping the address', async () => {
    const client = clientFor({ ...initial(), address: '1 Demo Way' })
    client.eventLocation = async () => ({
      latitude: 34,
      longitude: 12,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      googleMapsApiKey: 'placeholder-key'
    })
    await render(client)
    const card = document.querySelector('[data-testid="event-location"]')!
    const message = new window.Event('message')
    Object.defineProperties(message, {
      data: { value: { type: 'teamstation:mapUnavailable' } },
      source: { value: card.querySelector('iframe')!.contentWindow }
    })
    await act(async () => {
      window.dispatchEvent(message)
      await new Promise(resolve => setTimeout(resolve, 500))
    })
    expect(card.querySelector('iframe')).equals(null)
    expect(card.querySelector('[role="alert"]')).equals(null)
    // The address is the card's first again, with no gap over it.
    expect(card.firstElementChild!.getAttribute('data-testid')).equals(
      'event-directions'
    )
    expect(card.textContent).includes('1 Demo Way')
  })
  it('leaves editing in Settings and places the map after the family cards', async () => {
    const client = clientFor({
      ...initial(),
      canManage: true,
      address: '1 Demo Way'
    })
    await render(client)
    expect(document.body.textContent).not.includes('Edit event details')
    const reply = document.querySelector(
      '[data-testid="event-reply-row-usr_111111111111111111112o"]'
    )!
    const map = document.querySelector('[data-testid="event-location"]')!
    expect(
      reply.compareDocumentPosition(map) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    const address = document.querySelector('[data-testid="event-address"]')!
    expect(
      map.querySelector('iframe')!.compareDocumentPosition(address) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
  })
  it('draws Google’s map on the web when the server supplies a key', async () => {
    const client = clientFor({ ...initial(), address: '1 Demo Way' })
    client.eventLocation = async () => ({
      latitude: 34,
      longitude: 12,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      googleMapsApiKey: 'placeholder-key'
    })
    await render(client)
    const html = mapDocumentOf(document.querySelector('iframe'))
    expect(html).includes('initEventMap')
    expect(html).includes('placeholder-key')
  })
  it('keeps the location view available when a server supplies an empty map key', async () => {
    const client = clientFor({ ...initial(), address: '1 Demo Way' })
    client.eventLocation = async () => ({
      latitude: 34,
      longitude: 12,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      googleMapsApiKey: ''
    })
    await render(client)
    expect(mapDocumentOf(document.querySelector('iframe'))).includes('L.map')
    expect(document.body.textContent).includes('1 Demo Way')
  })
  it('keeps the visitor location view free of private attendance and RSVP controls', async () => {
    const client = clientFor({
      ...initial(),
      canViewAttendance: false,
      attendees: [],
      replyUserIds: []
    })
    await render(client)
    expect(document.body.textContent).includes('Join a participating team')
    expect(document.querySelector('[role="radiogroup"]')).equals(null)
    expect(document.querySelector('[data-testid="attendance-yes"]')).equals(
      null
    )
    expect(document.body.textContent).not.includes('ARE YOU GOING?')
  })
  for (const dual of [false, true])
    it(`shows the team capsule only for dual affiliation (${dual}) below the map`, async () => {
      const value = {
        ...initial(),
        address: '1 Demo Way',
        attendanceTeams: [
          { id: 'home', name: 'Demo Hawks', isParticipant: true },
          { id: 'away', name: 'Demo Eagles', isParticipant: dual }
        ]
      }
      const client = clientFor(value)
      let selected: string | undefined
      client.eventInfo = async (_id, team) => {
        selected = team
        return { ...value, teamId: team ?? 'home' }
      }
      await render(client)
      expect(
        document.querySelector('[data-testid="event-attendance-teams"]')
          ?.textContent ?? ''
      ).not.includes('RSVPs')
      const selector = document.querySelector(
        '[data-testid="event-attendance-teams"]'
      )
      if (!dual) {
        expect(selector).equals(null)
        return
      }
      expect(selector!.textContent).equals('Demo HawksDemo Eagles')
      expect(
        document
          .querySelector('[data-testid="event-location"]')!
          .compareDocumentPosition(selector!) &
          window.Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      await act(async () => {
        selector!
          .querySelector<HTMLElement>('[aria-label="Demo Eagles"]')!
          .click()
      })
      expect(selected).equals('away')
      expect(
        selector!
          .querySelector('[aria-label="Demo Eagles"]')!
          .getAttribute('aria-selected')
      ).equals('true')
    })
})
