import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Keyboard, Platform, TextInput } from 'react-native'

import type { AccountSettings } from '../../common/accountSettings'
import { TeamStationClient } from '../../common/api'
import { newDeviceKeys } from '../../common/chatCrypto/keys'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks } from '../../test/chatAgeTesting'
import { heroSlugLines } from '../../test/heroSlugTesting'
import { motionSettled } from '../../test/motionTesting'
import {
  testPasswordCosts,
  testPasswordParameters
} from '../../test/passwordFixtures'
import { hearPlaces, standInLayout } from '../../test/placedPage'
import { App } from '../App'
import { holdsStore } from '../chat/engine/links'
import { newRecord } from '../chat/keyRecord'
import { KEY_DATABASE, keyStore } from '../chat/keyStore'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { parseRoute } from '../navigation/routes'
import { showRoute } from '../navigation/useAddressBar'
import {
  type NotificationSwitches,
  readAsked,
  readSwitches,
  SWITCHES_OFF,
  switchesKey,
  writeSwitches
} from '../platform/notificationSwitches'
import type { PushClient, PushDevice, PushState } from '../platform/pushDevice'
import type { UserSettingStorage } from '../platform/userSetting'
import type { AskDevice, AskReason } from '../push/notificationAsk'
import {
  type NotificationAskState,
  useNotificationAskState
} from '../push/notificationAskContext'
import { NotificationAskHost } from '../push/NotificationAskHost'
import { SLIDE_TRAVEL } from '../stream/overlay/SlideToStop'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  NO_READINESS_FLAGS,
  type ReadinessFlags
} from '../walkup/walkUpReadiness'
import { AccountScreen } from './AccountScreen'

let root: Root | undefined
const originalFetch = globalThis.fetch
const delay = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 15))
}
/** Lets the screen run until `done` holds, or fails naming `what` after 2 s. */
async function settled(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`never settled: ${what}`)
    await act(async () => {
      await delay()
    })
  }
}
const text = (): string => document.body.textContent ?? ''
// A control on show: none in the screen kept hidden beneath the top (Account,
// under Create API key, has its own "Create API key").
const button = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node =>
      (node.getAttribute('aria-label') ?? node.textContent) === label &&
      node.closest('[data-scene-role="covered"]') == null
  )
async function press(label: string): Promise<void> {
  const node = button(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
    await delay()
  })
}
async function change(label: string, value: string): Promise<void> {
  // The field on show: Account kept beneath has a Name of its own.
  const input =
    [
      ...document.querySelectorAll<HTMLInputElement>(
        `input[aria-label="${label}"]`
      )
    ].find(node => node.closest('[data-scene-role="covered"]') == null) ?? null
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input!.dispatchEvent(new window.Event('input', { bubbles: true }))
    await delay()
  })
}
const address = (input: string | URL | Request): string =>
  typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url
const slider = (
  part: string,
  prefix = 'delete-account-slide'
): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="${prefix}-${part}"]`)
/** A finger dragged across the delete slider, as the responder system hears a mouse. */
async function drag(distance: number): Promise<void> {
  const track = slider('track')
  expect(track, 'the delete slider').not.equals(null)
  const at = (type: string, x: number): MouseEvent =>
    new window.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: 10,
      button: 0,
      buttons: type === 'mouseup' ? 0 : 1
    })
  await act(async () => {
    track!.dispatchEvent(at('mousedown', 100))
    track!.dispatchEvent(at('mousemove', 100 + distance / 2))
    track!.dispatchEvent(at('mousemove', 100 + distance))
    track!.dispatchEvent(at('mouseup', 100 + distance))
    await delay()
  })
}
async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay()
  })
}
/** A fresh IndexedDB, so a wipe in these cases can finish and `onLeave` runs. */
function installChatDatabase(): IDBFactory {
  const factory = new IDBFactory()
  ;(globalThis as { indexedDB: IDBFactory }).indexedDB = factory
  return factory
}

function fixture(
  legacy = false,
  node = false,
  /** Changes the account the fixture starts with. */
  edit: (state: AccountSettings) => AccountSettings = state => state
): {
  client: TeamStationClient
  session: { token: string; expiresAt: string; user: AccountSettings['user'] }
  calls: string[]
  controls: { fail: string; loadFailures: number; affiliations: unknown }
  fetcher: typeof fetch
  switchStorage: UserSettingStorage & { kept: Map<string, string> }
  /** What this device kept for the signed-in person on an earlier visit. */
  kept: (switches: NotificationSwitches) => void
} {
  let state: AccountSettings = {
    user: {
      id: userIdOfGumbo(101),
      displayName: 'Babe Ruth',
      email: 'alex@example.com',
      isAdmin: node,
      avatarUrl: null,
      gumboId: null
    },
    slug: undefined,
    hasPassword: legacy,
    passwordNeedsUpgrade: legacy,
    passwordParameters: null,
    newPasswordSalt: testPasswordParameters.salt,
    emails: [
      { id: 'first', email: 'alex@example.com', isPrimary: true },
      { id: 'second', email: 'other@example.com', isPrimary: false }
    ]
  }
  state = edit(state)
  const calls: string[] = []
  const controls: {
    fail: string
    loadFailures: number
    affiliations: unknown
  } = { fail: '', loadFailures: 0, affiliations: { groups: [], players: [] } }
  const apiKeys: unknown[] = []
  let requested = { email: '', replaceEmailId: undefined as string | undefined }
  const fetcher: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const route = url.replace('/api/v1', '')
    calls.push(route)
    if (controls.loadFailures > 0 && route === '/me/account') {
      controls.loadFailures--
      throw new Error('Load failed')
    }
    if (controls.fail === route)
      return new Response(
        JSON.stringify({ code: 'badRequest', message: 'Please try again' }),
        { status: 400 }
      )
    const body = JSON.parse(
      typeof init?.body === 'string' ? init.body : '{}'
    ) as Record<string, string>
    if (route === '/auth/me') return new Response(JSON.stringify(state.user))
    if (route === '/me/api-keys' && init?.method === 'POST') {
      const made = {
        id: `uak_${apiKeys.length + 1}`,
        name: body.name,
        secret: `tsk_fixture${apiKeys.length + 1}secret`,
        createdAt: '2026-10-28T00:00:00.000Z',
        permissions: body.permissions
      }
      apiKeys.push(made)
      return new Response(JSON.stringify(made), { status: 201 })
    }
    if (route.startsWith('/me/api-keys?areas='))
      return new Response(JSON.stringify({ keys: apiKeys }))
    if (route === '/me/roles')
      return new Response(JSON.stringify({ teams: {} }))
    if (route === '/me/account/name')
      state = {
        ...state,
        user: { ...state.user, displayName: body.displayName.trim() }
      }
    if (route === '/pictures')
      return new Response(
        JSON.stringify({
          version: 1,
          entries: [
            {
              id: 'baseball',
              label: 'Baseball',
              kind: 'photo',
              prefix: 'sports/baseball',
              sha256: 'a'.repeat(64),
              width: 192,
              height: 192,
              url: 'https://images.example.com/baseball.png'
            }
          ]
        })
      )
    if (route === '/me/account/catalog-picture') {
      state = {
        ...state,
        user: {
          ...state.user,
          avatarUrl: 'https://images.example.com/baseball.png'
        }
      }
      return new Response(JSON.stringify({ ok: true }))
    }
    if (route === '/me/account/photo')
      state = {
        ...state,
        user: {
          ...state.user,
          avatarUrl:
            init?.method === 'DELETE'
              ? null
              : 'https://images.example.com/photo.png'
        }
      }
    if (route === '/me/account/password')
      state = {
        ...state,
        hasPassword: true,
        passwordNeedsUpgrade: false,
        passwordParameters: {
          client: testPasswordParameters,
          server: { ...testPasswordParameters, iterations: 8 }
        }
      }
    if (route === '/me/account/password/reset')
      return new Response(
        JSON.stringify({ requestId: 'reset', email: 'alex@example.com' })
      )
    if (route === '/me/account/emails/request') {
      requested = { email: body.email, replaceEmailId: body.replaceEmailId }
      return new Response(JSON.stringify({ requestId: 'request' }))
    }
    if (route === '/me/account/emails/confirm') {
      const id = requested.replaceEmailId ?? 'added'
      const primary = state.emails.find(e => e.id === id)?.isPrimary ?? false
      state = {
        ...state,
        emails: [
          ...state.emails.filter(e => e.id !== id),
          { id, email: requested.email, isPrimary: primary }
        ],
        user: { ...state.user, ...(primary ? { email: requested.email } : {}) }
      }
    }
    if (route === '/me/account/emails/primary')
      state = {
        ...state,
        // The primary first, as the server lists them.
        emails: state.emails
          .map(e => ({ ...e, isPrimary: e.id === body.emailId }))
          .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)),
        user: {
          ...state.user,
          email: state.emails.find(e => e.id === body.emailId)!.email
        }
      }
    if (route === '/me/affiliations')
      return new Response(JSON.stringify(controls.affiliations))
    return new Response(
      JSON.stringify(route.startsWith('/me/account') ? state : [])
    )
  }
  const client = new TeamStationClient({
    baseUrl: '/api/v1',
    fetch: fetcher,
    passwordKdf: async () => 'ab'.repeat(32)
  })
  const session = { token: '', expiresAt: '', user: state.user }
  const kept = new Map<string, string>()
  const switchStorage = {
    kept,
    getItem: async (key: string) => kept.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      kept.set(key, value)
    }
  }
  fixtureStorage = switchStorage
  return {
    client,
    session,
    calls,
    controls,
    fetcher,
    switchStorage,
    kept: switches => {
      kept.set(switchesKey(state.user.id), JSON.stringify(switches))
    }
  }
}

/** Where the last fixture's device keeps its switches. */
let fixtureStorage: UserSettingStorage | undefined

/** A fake device: how it was asked, and the switch changes it was given. */
type FakeDevice = PushDevice & {
  asked: number
  /** How often its permission was read. */
  reads: number
  through?: PushClient
  /** Each `enable`, and each `setSwitches` with its change. */
  given: Array<[string] | [string, Partial<NotificationSwitches>]>
}
/**
 * A device whose permission is `now`, which `enable` changes to `answer`,
 * keeping the client it was to register through, and its switches in the
 * last fixture's storage.
 */
function device(now: PushState, answer: PushState = now): FakeDevice {
  const storage = fixtureStorage
  const fake: FakeDevice = {
    asked: 0,
    reads: 0,
    given: [],
    state: async () => {
      fake.reads++
      return now
    },
    switches: async userId => await readSwitches(userId, storage),
    sync: async () => now,
    catchUp: async () => now,
    setSwitches: async (client, userId, change) => {
      fake.through = client
      fake.given.push(['set', change])
      const next = { ...(await readSwitches(userId, storage)), ...change }
      await writeSwitches(userId, next, storage)
      return next
    },
    release: async () => undefined,
    setActiveConversation: () => undefined,
    clearConversation: async () => undefined,
    signedIn: () => undefined,
    enable: async client => {
      fake.asked++
      fake.through = client
      fake.given.push(['enable'])
      now = answer
      return now
    }
  }
  return fake
}
/** The notification switch named `label`: react-native-web draws a checkbox. */
const toggle = (label: string): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"][type="checkbox"]`
  )
async function flip(label: string): Promise<void> {
  const input = toggle(label)
  expect(input, label).not.equals(null)
  await act(async () => {
    input!.click()
    await delay()
  })
}
const MESSAGES = 'Notify for direct messages and mentions'
const RSVP_EVENTS = 'Notify for RSVPed events'
const LEAGUE_MANAGEMENT = 'Notify for league management'
const BLOCKED = 'Notifications are blocked by this device'
const ALLOW = 'Allow notifications on this device'
afterEach(async () => {
  await act(async () => {
    root?.unmount()
    root = undefined
  })
  globalThis.fetch = originalFetch
  document.body.replaceChildren()
})

/**
 * The app's ask, drawn over nothing for `userId` on a device in
 * `permission`, after `reason`: whether its sheet came up, and what it
 * changed. It reads this device's own storage, as Account writes it.
 */
async function askAfter(
  userId: string,
  permission: PushState,
  reason: AskReason
): Promise<{
  sheet: boolean
  switched: Array<Partial<NotificationSwitches>>
}> {
  const switched: Array<Partial<NotificationSwitches>> = []
  const stub: AskDevice = {
    state: async () => permission,
    switches: async () => SWITCHES_OFF,
    setSwitches: async (_client, _user, change) => {
      switched.push(change)
      return { ...SWITCHES_OFF, ...change }
    },
    enable: async () => permission
  }
  let asks: NotificationAskState | undefined
  function Host(): React.ReactElement {
    const state = useNotificationAskState()
    asks = state
    return (
      <ModalPresenceProvider presence={createModalPresence(0)}>
        <NotificationAskHost
          state={state}
          client={{} as unknown as PushClient}
          userId={userId}
          chatShown
          device={stub}
        />
      </ModalPresenceProvider>
    )
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const ask = createRoot(host)
  await act(async () => {
    ask.render(
      <ThemeProvider>
        <Host />
      </ThemeProvider>
    )
    await delay()
  })
  await act(async () => {
    asks!.actions.request(reason)
    await delay()
  })
  const sheet =
    document.querySelector('[data-testid="notification-ask"]') != null
  await act(async () => {
    ask.unmount()
  })
  return { sheet, switched }
}

describe('Account settings screen', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('leaves Node administration to the sidebar and the account menu, even for an administrator', async () => {
    const f = fixture(false, true)
    f.session.user = { ...f.session.user, isAdmin: true }
    await render(<AccountScreen {...f} onSignOut={() => {}} />)
    expect(button('Node administration')).equals(undefined)
  })
  it('keeps the slug’s room on the card until the account is read, and shows it to an administrator too', async () => {
    for (const other of [false, true]) {
      const f = fixture(false, other)
      const read = f.client.accountSettings.bind(f.client)
      let give!: () => void
      const asked = new Promise<void>(resolve => {
        give = resolve
      })
      f.client.accountSettings = async (...args) => {
        const account = await read(...args)
        await asked
        return { ...account, slug: 'babr-0a1b2c3d' }
      }
      await render(
        <AccountScreen
          {...f}
          target={
            other ? { userId: userIdOfGumbo(103), api: f.client } : undefined
          }
          onSignOut={() => undefined}
        />
      )
      // Another person's account shows no card until it is theirs.
      expect(heroSlugLines()).deep.equals(
        other ? [] : [{ slug: null, copy: null, first: 'copy' }]
      )
      await act(async () => {
        give()
        await delay()
      })
      await settled('the slug', () => heroSlugLines()[0]?.slug != null)
      expect(heroSlugLines()).deep.equals([
        {
          slug: 'babr-0a1b2c3d',
          copy: 'Copy the slug of Babe Ruth',
          first: 'copy'
        }
      ])
      await act(async () => root?.unmount())
      root = undefined
    }
  })
  it('lists the account’s affiliations below Add email address, and opens each', async () => {
    const f = fixture()
    f.controls.affiliations = {
      groups: [
        {
          kind: 'division',
          id: 'sea_regular',
          group: {
            id: 'sea_regular',
            kind: 'division',
            name: 'Demo Regular',
            imageUrl: null,
            locality: null
          },
          roles: ['coach', 'scorekeeper']
        }
      ],
      players: []
    }
    const opened: unknown[] = []
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => {}}
        onOpenGroup={group => {
          opened.push(group)
        }}
      />
    )
    const page = text()
    expect(page.indexOf('AFFILIATIONS1')).greaterThan(
      page.indexOf('Add email address')
    )
    expect(page).includes('Demo RegularCoachScorekeeper')
    await press('Open Demo Regular')
    expect(opened).deep.equals([{ kind: 'division', id: 'sea_regular' }])
  })
  it('opens and closes blocked people without opening chat devices', async () => {
    const f = fixture()
    f.client.chatBlocks = async () => []
    await render(<AccountScreen {...f} onSignOut={() => {}} />)
    const entry = [
      ...document.querySelectorAll<HTMLElement>('[role="button"],button')
    ].find(node => node.textContent?.includes('Blocked people') === true)!
    expect(entry).not.equals(undefined)
    await act(async () => {
      entry.click()
      await delay()
    })
    expect(text()).contains('You have not blocked anyone.')
    await press('Done')
    expect(text()).not.contains('You have not blocked anyone.')
  })
  it('shows chat devices only when the screen is given that action', async () => {
    const f = fixture()
    await render(<AccountScreen {...f} onSignOut={() => {}} />)
    expect(text()).not.includes('Chat devices')
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    await render(
      <AccountScreen {...f} onSignOut={() => {}} onChatDevices={() => {}} />
    )
    expect(text()).includes('Chat devices')
  })
  it('offers only a photo or initials, changes back to initials, and cancellation preserves the saved picture', async () => {
    const f = fixture()
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => {}}
        pickPhoto={async () => ({ contentType: 'image/png', base64: 'test' })}
      />
    )
    await press('Add photo')
    expect(button('Baseball')).equals(undefined)
    expect(button('Retry pictures')).equals(undefined)
    expect(button('Use initials')).not.equals(undefined)
    expect(f.calls).not.includes('/pictures')
    await press('Add Photo')
    await press('Save photo')
    expect(f.calls).includes('/me/account/photo')
    expect(f.calls).not.includes('/me/account/catalog-picture')
    await press('Change photo')
    await press('Use initials')
    await press('Cancel')
    expect(button('Change photo')).not.equals(undefined)
    await press('Change photo')
    await press('Use initials')
    await press('Save photo')
    expect(f.calls).includes('/me/account/photo')
    expect(button('Add photo')).not.equals(undefined)
  })
  it('shows Notifications after Chat, before Walk-up songs and API keys, with all three switches off', async () => {
    const web = Platform.OS
    try {
      Platform.OS = 'ios'
      await render(
        <AccountScreen
          {...fixture()}
          onSignOut={() => undefined}
          pushDevice={device('granted')}
        />
      )
      const page = text()
      const at = (title: string): number => page.indexOf(title)
      expect(at('NOTIFICATIONS')).greaterThan(at('CHAT'))
      expect(at('WALK-UP SONGS')).greaterThan(at('NOTIFICATIONS'))
      expect(at('API KEYS')).greaterThan(at('WALK-UP SONGS'))
      expect(toggle(MESSAGES)?.checked).equals(false)
      expect(toggle(RSVP_EVENTS)?.checked).equals(false)
      expect(toggle(LEAGUE_MANAGEMENT)?.checked).equals(false)
      expect(page.indexOf(LEAGUE_MANAGEMENT)).greaterThan(
        page.indexOf(RSVP_EVENTS)
      )
      expect(page).not.includes(BLOCKED)
      expect(button(ALLOW)).equals(undefined)
    } finally {
      Platform.OS = web
    }
  })
  it('keeps each switch on this device, asking it only when turning one on, and tells the server only through this device', async () => {
    const f = fixture()
    const phone = device('prompt', 'granted')
    await render(
      <AccountScreen {...f} onSignOut={() => undefined} pushDevice={phone} />
    )
    await flip(MESSAGES)
    expect(phone.asked).equals(1)
    expect(toggle(MESSAGES)?.checked).equals(true)
    expect(toggle(RSVP_EVENTS)?.checked).equals(false)
    await flip(RSVP_EVENTS)
    await flip(MESSAGES)
    // Each change goes to this device, which keeps it and tells the server;
    // turning one on also asks, and turning one off asks nothing.
    expect(phone.asked).equals(2)
    expect(phone.given).deep.equals([
      ['set', { messages: true }],
      ['enable'],
      ['set', { rsvpEvents: true }],
      ['enable'],
      ['set', { messages: false }]
    ])
    expect(phone.through).equals(f.client)
    expect(toggle(MESSAGES)?.checked).equals(false)
    expect(toggle(RSVP_EVENTS)?.checked).equals(true)
    expect(text()).not.includes(BLOCKED)
    // Kept on this device for this person, and nothing saved on the account.
    expect([...f.switchStorage.kept]).deep.equals([
      [
        switchesKey(f.session.user.id),
        JSON.stringify({
          messages: false,
          rsvpEvents: true,
          leagueManagement: false
        })
      ]
    ])
    expect(f.calls.filter(call => call.includes('notifications'))).deep.equals(
      []
    )
  })
  it('shows League management to everyone, saving it on this device like the other two', async () => {
    // Not an administrator of anything.
    const f = fixture()
    const phone = device('granted')
    await render(
      <AccountScreen {...f} onSignOut={() => undefined} pushDevice={phone} />
    )
    expect(toggle(LEAGUE_MANAGEMENT)?.checked).equals(false)
    await flip(LEAGUE_MANAGEMENT)
    expect(toggle(LEAGUE_MANAGEMENT)?.checked).equals(true)
    expect(toggle(MESSAGES)?.checked).equals(false)
    expect(phone.given).deep.equals([
      ['set', { leagueManagement: true }],
      ['enable']
    ])
    expect(await readSwitches(f.session.user.id, f.switchStorage)).deep.equals({
      messages: false,
      rsvpEvents: false,
      leagueManagement: true
    })
    await flip(LEAGUE_MANAGEMENT)
    expect(phone.given.at(-1)).deep.equals(['set', { leagueManagement: false }])
    expect(toggle(LEAGUE_MANAGEMENT)?.checked).equals(false)
  })
  it('shows League management as an earlier build’s switches have it: off with both off, on with either on, and counts it alone as wanted', async () => {
    const f = fixture()
    const shown = async (kept: object): Promise<void> => {
      if (root != null)
        await act(async () => {
          root?.unmount()
          root = undefined
        })
      document.body.replaceChildren()
      f.switchStorage.kept.set(
        switchesKey(f.session.user.id),
        JSON.stringify(kept)
      )
      await render(
        <AccountScreen
          {...f}
          onSignOut={() => undefined}
          pushDevice={device('denied')}
        />
      )
    }
    // Everything turned off before the update: nothing wanted, nothing blocked.
    await shown({ messages: false, rsvpEvents: false })
    expect(toggle(MESSAGES)?.checked).equals(false)
    expect(toggle(RSVP_EVENTS)?.checked).equals(false)
    expect(toggle(LEAGUE_MANAGEMENT)?.checked).equals(false)
    expect(text()).not.includes(BLOCKED)
    // RSVP events on: League management on beside it.
    await shown({ messages: false, rsvpEvents: true })
    expect(toggle(RSVP_EVENTS)?.checked).equals(true)
    expect(toggle(LEAGUE_MANAGEMENT)?.checked).equals(true)
    expect(text()).includes(BLOCKED)
    // League management alone on is a switch this device refuses.
    await shown({ messages: false, rsvpEvents: false, leagueManagement: true })
    expect(toggle(LEAGUE_MANAGEMENT)?.checked).equals(true)
    expect(text()).includes(BLOCKED)
  })
  it('opens on what this device kept, keeps it after a reload, and starts another person here from their own', async () => {
    const f = fixture()
    f.kept({ messages: false, rsvpEvents: true, leagueManagement: false })
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => undefined}
        pushDevice={device('granted')}
      />
    )
    expect(toggle(MESSAGES)?.checked).equals(false)
    expect(toggle(RSVP_EVENTS)?.checked).equals(true)
    await flip(MESSAGES)
    // A reload, as signing out and back in on this device: still on.
    await act(async () => {
      root?.unmount()
      root = undefined
    })
    document.body.replaceChildren()
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => undefined}
        pushDevice={device('granted')}
      />
    )
    expect(toggle(MESSAGES)?.checked).equals(true)
    expect(toggle(RSVP_EVENTS)?.checked).equals(true)
    // Somebody else signed in on this device has none of them.
    await act(async () => {
      root?.unmount()
      root = undefined
    })
    document.body.replaceChildren()
    await render(
      <AccountScreen
        {...f}
        session={{
          ...f.session,
          user: { ...f.session.user, id: userIdOfGumbo(102) }
        }}
        onSignOut={() => undefined}
        pushDevice={device('granted')}
      />
    )
    expect(toggle(MESSAGES)?.checked).equals(false)
    expect(toggle(RSVP_EVENTS)?.checked).equals(false)
  })
  it('reads the switches again at each foreground, and when another tab changes them, and builds on what is stored', async () => {
    const f = fixture()
    f.kept({ messages: true, rsvpEvents: true, leagueManagement: false })
    const browser = device('granted')
    await render(
      <AccountScreen {...f} onSignOut={() => undefined} pushDevice={browser} />
    )
    expect(toggle(MESSAGES)?.checked).equals(true)
    // Another tab turns Messages off: its storage event shows it here.
    f.kept({ messages: false, rsvpEvents: true, leagueManagement: false })
    await act(async () => {
      window.dispatchEvent(
        Object.assign(new window.Event('storage'), {
          key: switchesKey(f.session.user.id)
        })
      )
      await delay()
    })
    expect(toggle(MESSAGES)?.checked).equals(false)
    // Another key changing reads nothing.
    f.kept({ messages: true, rsvpEvents: true, leagueManagement: false })
    await act(async () => {
      window.dispatchEvent(
        Object.assign(new window.Event('storage'), { key: 'other' })
      )
      await delay()
    })
    expect(toggle(MESSAGES)?.checked).equals(false)
    // Coming back to the foreground reads them again.
    try {
      for (const state of ['hidden', 'visible'])
        await act(async () => {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            get: () => state
          })
          document.dispatchEvent(new window.Event('visibilitychange'))
          await delay()
        })
    } finally {
      Reflect.deleteProperty(document, 'visibilityState')
    }
    expect(toggle(MESSAGES)?.checked).equals(true)
    // A change sends only itself, and the device keeps it on what is stored.
    f.kept({ messages: false, rsvpEvents: true, leagueManagement: false })
    await flip(RSVP_EVENTS)
    expect(browser.given).deep.equals([['set', { rsvpEvents: false }]])
    expect(f.switchStorage.kept.get(switchesKey(f.session.user.id))).equals(
      JSON.stringify({
        messages: false,
        rsvpEvents: false,
        leagueManagement: false
      })
    )
    expect(toggle(MESSAGES)?.checked).equals(false)
    expect(toggle(RSVP_EVENTS)?.checked).equals(false)
  })
  it('shows no Notifications in an administrator’s view of another person’s account', async () => {
    const f = fixture(false, true)
    f.kept({ messages: true, rsvpEvents: true, leagueManagement: false })
    const admin = device('granted')
    await render(
      <AccountScreen
        {...f}
        target={{ userId: userIdOfGumbo(103), api: f.client }}
        onSignOut={() => undefined}
        pushDevice={admin}
      />
    )
    expect(text()).not.includes('NOTIFICATIONS')
    expect(toggle(MESSAGES)).equals(null)
    expect(toggle(RSVP_EVENTS)).equals(null)
    expect(text()).not.includes(BLOCKED)
    expect(admin.given).deep.equals([])
    // Nor is this device's permission read, for a section it does not show.
    expect(admin.reads).equals(0)
  })
  it('keeps a switch on, and says so, when this device refuses notifications', async () => {
    const f = fixture()
    const refused = device('prompt', 'denied')
    await render(
      <AccountScreen {...f} onSignOut={() => undefined} pushDevice={refused} />
    )
    await flip(RSVP_EVENTS)
    expect(refused.asked).equals(1)
    expect(toggle(RSVP_EVENTS)?.checked).equals(true)
    expect(text()).includes(BLOCKED)
    await motionSettled()
    expect(button(ALLOW)).equals(undefined)
    // With both off, there is nothing to block.
    await flip(RSVP_EVENTS)
    await motionSettled()
    expect(text()).not.includes(BLOCKED)
  })
  it('offers to allow notifications in a browser that has not asked yet', async () => {
    const f = fixture()
    f.kept({ messages: true, rsvpEvents: false, leagueManagement: false })
    const browser = device('prompt', 'granted')
    await render(
      <AccountScreen {...f} onSignOut={() => undefined} pushDevice={browser} />
    )
    expect(text()).not.includes(BLOCKED)
    await press(ALLOW)
    expect(browser.asked).equals(1)
    // Allowed, the browser registers through the signed-in client, with
    // its switches.
    expect(browser.through).equals(f.client)
    expect(browser.given).deep.equals([['enable']])
    await motionSettled()
    expect(button(ALLOW)).equals(undefined)
    expect(text()).not.includes(BLOCKED)
    // A device already refused, with a switch on, shows the line at once.
    await act(async () => {
      root?.unmount()
      root = undefined
    })
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => undefined}
        pushDevice={device('denied')}
      />
    )
    expect(text()).includes(BLOCKED)
  })
  it('counts a switch changed here as asked: an RSVP after it neither asks nor changes the switches', async () => {
    window.localStorage.clear()
    const f = fixture()
    const me = f.session.user.id
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => undefined}
        pushDevice={device('granted')}
      />
    )
    expect(await readAsked(me), 'nothing changed yet').equals(false)
    await flip(MESSAGES)
    expect(await readAsked(me)).equals(true)
    // Allowed already: with no record, the ask would turn both on quietly.
    const ask = await askAfter(me, 'granted', 'rsvp')
    expect(ask.sheet).equals(false)
    expect(ask.switched).deep.equals([])
    expect(await readSwitches(me, f.switchStorage)).deep.equals({
      messages: true,
      rsvpEvents: false,
      leagueManagement: false
    })
  })
  it('counts Allow tapped here as asked: entering chat after it neither asks nor changes the switches', async () => {
    window.localStorage.clear()
    const f = fixture()
    const me = f.session.user.id
    f.kept({ messages: true, rsvpEvents: false, leagueManagement: false })
    const browser = device('prompt', 'denied')
    await render(
      <AccountScreen {...f} onSignOut={() => undefined} pushDevice={browser} />
    )
    await press(ALLOW)
    expect(browser.asked).equals(1)
    expect(await readAsked(me)).equals(true)
    // Refused at the system: with no record, the ask would show its sheet.
    const ask = await askAfter(me, 'denied', 'messaging')
    expect(ask.sheet).equals(false)
    expect(ask.switched).deep.equals([])
  })
  it('leaves asking to a phone itself, which shows no Allow button', async () => {
    const web = Platform.OS
    try {
      for (const os of ['ios', 'android'] as const) {
        Platform.OS = os
        const f = fixture()
        f.kept({ messages: true, rsvpEvents: false, leagueManagement: false })
        const phone = device('prompt', 'granted')
        await render(
          <AccountScreen
            {...f}
            onSignOut={() => undefined}
            pushDevice={phone}
          />
        )
        expect(toggle(MESSAGES)?.checked).equals(true)
        expect(button(ALLOW)).equals(undefined)
        expect(text()).not.includes(BLOCKED)
        expect(phone.asked).equals(0)
        await act(async () => {
          root?.unmount()
          root = undefined
        })
        // Refused, the phone says so.
        await render(
          <AccountScreen
            {...f}
            onSignOut={() => undefined}
            pushDevice={device('denied')}
          />
        )
        expect(text()).includes(BLOCKED)
        await act(async () => {
          root?.unmount()
          root = undefined
        })
      }
    } finally {
      Platform.OS = web
    }
  })
  it('opens the Apple Music settings walkthrough from Walk-up songs, on an iPhone only', async () => {
    const web = Platform.OS
    const written: ReadinessFlags[] = []
    const readiness = {
      read: async () => ({ ...NO_READINESS_FLAGS, promptShown: true }),
      write: async (value: ReadinessFlags) => {
        written.push(value)
      }
    }
    try {
      Platform.OS = 'ios'
      const f = fixture()
      await render(
        <AccountScreen
          {...f}
          onSignOut={() => undefined}
          readiness={readiness}
        />
      )
      const row = button('Apple Music settings')
      const fade = document.querySelector(
        '[aria-label="Fade Apple Music using the phone’s volume"]'
      )
      expect(row).not.equals(undefined)
      expect(fade).not.equals(null)
      expect(
        row!.compareDocumentPosition(fade!) &
          window.Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
      expect(text()).not.includes('TeamStation DJ, enable the following')
      await press('Apple Music settings')
      expect(text()).includes('TeamStation DJ, enable the following')
      await press('Close')
      expect(written).deep.equals([{ onboarded: true, promptShown: true }])
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      Platform.OS = 'android'
      await render(<AccountScreen {...fixture()} onSignOut={() => undefined} />)
      expect(button('Apple Music settings')).equals(undefined)
    } finally {
      Platform.OS = web
    }
  })
  it('loads, retries, saves identity and handles photo selection, errors and sign-out', async () => {
    const f = fixture()
    f.controls.loadFailures = 1
    const users: string[] = []
    const notices: string[] = []
    let signedOut = false
    let pick: 'cancel' | 'error' | 'photo' = 'cancel'
    await render(
      <AccountScreen
        {...f}
        onAccountChanged={user => users.push(user.displayName)}
        onNotice={message => notices.push(message)}
        onSignOut={() => {
          signedOut = true
        }}
        pickPhoto={async () => {
          if (pick === 'error') throw new Error('Picture unavailable')
          return pick === 'cancel'
            ? null
            : { contentType: 'image/png', base64: 'test' }
        }}
      />
    )
    expect(text()).includes('Cannot reach TeamStation')
    await press('Retry')
    expect(text()).includes('NAME')
    await change('Name', 'Mookie Betts')
    await press('Save name')
    expect(users).deep.equals(['Mookie Betts'])
    // Said over the page, which has no "Saving…" line either.
    expect(notices).deep.equals(['Name saved'])
    expect(text()).not.includes('Name saved')
    expect(text()).not.includes('Saving…')
    await press('Add photo')
    await press('Add Photo')
    expect(f.calls.filter(c => c.endsWith('/photo'))).length(0)
    pick = 'error'
    await press('Add Photo')
    expect(text()).includes('Picture unavailable')
    pick = 'photo'
    f.controls.fail = '/me/account/photo'
    await press('Add Photo')
    await press('Save photo')
    expect(text()).includes('Please try again')
    f.controls.fail = ''
    await press('Save photo')
    expect(notices).deep.equals(['Name saved', 'Photo saved'])
    expect(button('Change photo')).not.equals(undefined)
    await press('Sign out')
    expect(signedOut).equals(true)
  })
  it('verifies email for legacy upgrade and offers email reset for a forgotten password', async () => {
    const f = fixture(true)
    await render(
      <AccountScreen
        client={f.client}
        session={f.session}
        onSignOut={() => undefined}
      />
    )
    f.controls.fail = '/me/account/password/reset'
    await press('Verify email and set password')
    expect(text()).includes('Please try again')
    f.controls.fail = ''
    await motionSettled()
    await press('Verify email and set password')
    expect(text()).includes('Enter the code sent')
    await motionSettled()
    await press('Resend password code')
    await motionSettled()
    await change('Password reset code', '123456')
    await change('New password', 'invented reset password')
    await change('Confirm new password', 'invented reset password')
    await press('Save password')
    await motionSettled()
    await press('Change password')
    expect(
      document.querySelector('[aria-label="Current password"]')
    ).not.equals(null)
    await press('Reset with an email code')
    expect(text()).includes('Enter the code sent')
    await motionSettled()
    expect(document.querySelector('[aria-label="Current password"]')).equals(
      null
    )
    await press('Cancel password change')
    await motionSettled()
    await press('Change password')
    expect(document.querySelector('[aria-label="Password reset code"]')).equals(
      null
    )
  })
  it('sets and changes passwords, validates confirmation, cancels and recovers from errors', async () => {
    const f = fixture()
    const notices: string[] = []
    await render(
      <AccountScreen
        {...f}
        onNotice={message => notices.push(message)}
        onSignOut={() => undefined}
      />
    )
    await press('Set password')
    expect(document.querySelector('[aria-label="Current password"]')).equals(
      null
    )
    await change('New password', 'invented test password')
    await change('Confirm new password', 'different')
    await press('Save password')
    expect(text()).includes('do not match')
    await change('Confirm new password', 'invented test password')
    f.controls.fail = '/me/account/password'
    await press('Save password')
    expect(text()).includes('Please try again')
    f.controls.fail = ''
    await motionSettled()
    await press('Save password')
    expect(notices).deep.equals(['Password saved'])
    await motionSettled()
    await press('Change password')
    await motionSettled()
    expect(
      document.querySelector('[aria-label="Current password"]')
    ).not.equals(null)
    await change('Current password', 'invented test password')
    await change('New password', 'another invented password')
    await change('Confirm new password', 'another invented password')
    await press('Save password')
    await motionSettled()
    await press('Change password')
    await motionSettled()
    expect(
      document.querySelector<HTMLInputElement>(
        '[aria-label="Current password"]'
      )!.value
    ).equals('')
    await press('Cancel password change')
    expect(button('Change password')).not.equals(undefined)
  })
  it('shows the account email as the username in every password form', async () => {
    const usernameField = (): HTMLInputElement | null =>
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Account email"]'
      )
    const above = (first: Element, label: string): boolean => {
      const second = document.querySelector(`input[aria-label="${label}"]`)
      expect(second, label).not.equals(null)
      return (
        (first.compareDocumentPosition(second!) &
          window.Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
      )
    }
    const expectUsername = (next: string): void => {
      const field = usernameField()
      expect(field, 'Account email').not.equals(null)
      expect(field!.value).equals('alex@example.com')
      expect(field!.readOnly).equals(true)
      expect(field!.getAttribute('autocomplete')).equals('username')
      expect(button('Clear Account email')).equals(undefined)
      expect(above(field!, next), `Account email above ${next}`).equals(true)
    }
    const f = fixture()
    const notices: string[] = []
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => undefined}
        onNotice={message => notices.push(message)}
      />
    )
    expect(usernameField()).equals(null)
    await press('Set password')
    expectUsername('New password')
    await change('New password', 'invented test password')
    await change('Confirm new password', 'invented test password')
    await press('Save password')
    expect(notices).deep.equals(['Password saved'])
    await motionSettled()
    expect(usernameField()).equals(null)
    await press('Change password')
    expectUsername('Current password')
    expectUsername('New password')
    await press('Reset with an email code')
    await motionSettled()
    expectUsername('Password reset code')
    await press('Cancel password change')
    await motionSettled()
    expect(usernameField()).equals(null)
    await act(async () => {
      root?.unmount()
      root = undefined
      await delay()
    })
    document.body.replaceChildren()

    const admin = fixture(false, true)
    await render(
      <AccountScreen
        {...admin}
        target={{ userId: userIdOfGumbo(103), api: admin.client }}
        onSignOut={() => undefined}
      />
    )
    expect(text()).includes('alex@example.com')
    expect(button('Set password')).equals(undefined)
    expect(button('Change password')).equals(undefined)
    expect(usernameField()).equals(null)
  })
  it('holds the username and the passwords in one form on the web, whose submit obeys the Save button', async () => {
    const f = fixture()
    const saves = (): number =>
      f.calls.filter(call => call === '/me/account/password').length
    const submitForm = async (): Promise<void> => {
      await act(async () => {
        document
          .querySelector('form')!
          .dispatchEvent(
            new window.Event('submit', { bubbles: true, cancelable: true })
          )
        await delay()
      })
    }
    const formOf = (label: string): Element | null | undefined =>
      document.querySelector(`input[aria-label="${label}"]`)?.closest('form')
    const expectOneForm = (...labels: string[]): void => {
      expect(document.querySelectorAll('form').length).equals(1)
      for (const label of labels)
        expect(formOf(label), label).equals(document.querySelector('form'))
    }
    const notices: string[] = []
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => undefined}
        onNotice={message => notices.push(message)}
      />
    )
    expect(document.querySelector('form')).equals(null)
    await press('Set password')
    expectOneForm('Account email', 'New password', 'Confirm new password')
    await change('New password', 'invented test password')
    await change('Confirm new password', 'different')
    await submitForm()
    expect(saves(), 'passwords that differ').equals(0)
    await change('Confirm new password', 'invented test password')
    await submitForm()
    expect(saves()).equals(1)
    expect(notices).deep.equals(['Password saved'])
    await motionSettled()
    expect(document.querySelector('form')).equals(null)
    await press('Change password')
    expectOneForm('Account email', 'Current password', 'New password')
    await press('Reset with an email code')
    await motionSettled()
    expectOneForm('Account email', 'Password reset code', 'New password')
    await change('New password', 'invented reset password')
    await change('Confirm new password', 'invented reset password')
    await submitForm()
    expect(saves(), 'no reset code').equals(1)
  })
  it('has its page scroll each field above Android’s keyboard, and keep it there as a code field comes in', async function () {
    this.timeout(60000)
    const web = Platform.OS
    const KEYBOARD_TOP = 500
    const TALL = 48
    // The web's Keyboard, put back after; it has no metrics.
    const real = Object.getOwnPropertyDescriptors(Keyboard)
    const state = TextInput.State as {
      currentlyFocusedInput?: unknown
      blurTextInput?: unknown
    }
    const { currentlyFocusedInput, blurTextInput } = state
    const element = window.HTMLElement.prototype
    const rect = Object.getOwnPropertyDescriptor(
      element,
      'getBoundingClientRect'
    )
    const label = (node: Element | null): string | null =>
      node?.getAttribute('aria-label') ?? null
    /** Every text field: the notification switches are inputs too on the web. */
    const fields = (): HTMLInputElement[] =>
      [...document.querySelectorAll<HTMLInputElement>('input')].filter(
        field => field.type !== 'checkbox'
      )
    /** What has come in above the fields since they were first drawn. */
    let inserted = 0
    /** A field's top in the page: low on it, and no two the same. */
    const topOf = (node: HTMLElement): number | undefined => {
      const at = fields().indexOf(node as HTMLInputElement)
      return at < 0 ? undefined : 1000 + 100 * at + inserted
    }
    const column = (): HTMLElement =>
      document.querySelector<HTMLElement>(
        '[data-testid="page-keyboard-column"]'
      )!
    const page = (): HTMLElement => column().parentElement!.parentElement!
    const foot = (node: Element | null): number =>
      topOf(node as HTMLElement)! + TALL - page().scrollTop
    const scrollTo = (y: number): void => {
      page().scrollTop = y
      page().dispatchEvent(new window.Event('scroll'))
    }
    /** The field in focus stands above the keyboard, by its message's room. */
    const revealed = async (what: string): Promise<void> => {
      await settled(what, () => {
        const at = foot(document.activeElement)
        return at < KEYBOARD_TOP - 16 && at > KEYBOARD_TOP - 100
      })
    }
    /** The form's fields are these, and a focus on each scrolls to it. */
    const reveals = async (...labels: string[]): Promise<void> => {
      // A field on its way out is still in the page until it has faded.
      await motionSettled()
      expect(fields().map(label)).deep.equals(labels)
      for (const field of fields()) {
        await act(async () => {
          field.blur()
          scrollTo(0)
          field.focus()
        })
        expect(document.activeElement).equals(field)
        await revealed(`the scroll to ${label(field)}`)
      }
    }
    /** The phone lays the page out again, `by` taller above the fields. */
    const insertAbove = async (by: number): Promise<void> => {
      inserted += by
      const room = document.querySelector('[data-testid="page-keyboard-room"]')
      const { __reactLayoutHandler: laidOut } = room as unknown as {
        __reactLayoutHandler: (event: object) => void
      }
      await act(async () => {
        laidOut({
          nativeEvent: {
            layout: { x: 0, y: 3000 + inserted, width: 400, height: 300 }
          }
        })
      })
    }
    let undoLayout: (() => void) | undefined
    try {
      Platform.OS = 'android'
      Object.assign(Keyboard, {
        metrics: () => ({
          screenX: 0,
          screenY: KEYBOARD_TOP,
          width: 400,
          height: 300
        }),
        isVisible: () => true,
        addListener: () => ({ remove: () => undefined })
      })
      state.currentlyFocusedInput = () =>
        fields().find(field => field === document.activeElement) ?? null
      // The web's scroll view takes every scroll for a drag that puts a
      // keyboard away, and a phone's only a finger's.
      state.blurTextInput = () => undefined
      undoLayout = standInLayout(node => {
        const top = topOf(node)
        return top == null ? undefined : { top, height: TALL }
      })
      Object.defineProperty(element, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement): Partial<DOMRect> {
          const top = topOf(this)
          if (top != null)
            return {
              top: top - page().scrollTop,
              left: 0,
              width: 300,
              height: TALL
            }
          // The page's content, its room with it; anything else is the window.
          return this === column()?.parentElement
            ? { top: -page().scrollTop, left: 0, width: 400, height: 4000 }
            : { top: 0, left: 0, width: 400, height: 800 }
        }
      })
      const f = fixture(false, false, account => ({
        ...account,
        hasPassword: true
      }))
      await render(<AccountScreen {...f} onSignOut={() => undefined} />)
      hearPlaces(page(), scrollTo)
      await reveals('Name')
      await press('Change password')
      // Android keeps the read-only Account email enabled for password
      // managers, so a hardware keyboard can take the focus there too.
      await reveals(
        'Name',
        'Account email',
        'Current password',
        'New password',
        'Confirm new password'
      )
      // Confirm new password keeps the focus as the code field comes in above.
      await press('Reset with an email code')
      await settled('the code field', () =>
        fields().some(field => label(field) === 'Password reset code')
      )
      expect(label(document.activeElement)).equals('Confirm new password')
      await insertAbove(200)
      await revealed('the scroll past the code')
      await reveals(
        'Name',
        'Account email',
        'Password reset code',
        'New password',
        'Confirm new password'
      )
      await press('Cancel password change')
      await press('Add email address')
      await reveals('Name', 'New email address')
      await change('New email address', 'new@example.com')
      // Still focused, the email field becomes the code field.
      await press('Send confirmation code')
      await settled(
        'the code field',
        () => label(document.activeElement) === 'Confirmation code'
      )
      await insertAbove(200)
      await revealed('the scroll to the code')
      await reveals('Name', 'Confirmation code')
    } finally {
      await act(async () => {
        root?.unmount()
        root = undefined
        await delay()
      })
      Platform.OS = web
      delete (Keyboard as { metrics?: unknown }).metrics
      Object.defineProperties(Keyboard, real)
      state.currentlyFocusedInput = currentlyFocusedInput
      state.blurTextInput = blurTextInput
      undoLayout?.()
      if (rect == null) Reflect.deleteProperty(element, 'getBoundingClientRect')
      else Object.defineProperty(element, 'getBoundingClientRect', rect)
    }
  })
  it('names the primary address in the password form, or no username without an address', async () => {
    const usernameValue = (): string | undefined =>
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Account email"]'
      )?.value
    const unmount = async (): Promise<void> => {
      await act(async () => {
        root?.unmount()
        root = undefined
        await delay()
      })
      document.body.replaceChildren()
    }
    // A session user with no email still names the primary address.
    const noUserEmail = fixture(false, false, state => ({
      ...state,
      user: { ...state.user, email: undefined }
    }))
    await render(<AccountScreen {...noUserEmail} onSignOut={() => undefined} />)
    await press('Set password')
    expect(usernameValue()).equals('alex@example.com')
    await unmount()

    // The primary address wins over a session email that is not primary.
    const nonPrimary = fixture(false, false, state => ({
      ...state,
      user: { ...state.user, email: 'other@example.com' }
    }))
    await render(<AccountScreen {...nonPrimary} onSignOut={() => undefined} />)
    await press('Set password')
    expect(usernameValue()).equals('alex@example.com')
    await unmount()

    // No primary flagged: the session email, then the first address.
    const unflagged = fixture(false, false, state => ({
      ...state,
      user: { ...state.user, email: '' },
      emails: state.emails.map(address => ({ ...address, isPrimary: false }))
    }))
    await render(<AccountScreen {...unflagged} onSignOut={() => undefined} />)
    await press('Set password')
    expect(usernameValue()).equals('alex@example.com')
    await unmount()

    // No address at all: no username field, and the form still works.
    const none = fixture(false, false, state => ({
      ...state,
      user: { ...state.user, email: undefined },
      emails: []
    }))
    await render(<AccountScreen {...none} onSignOut={() => undefined} />)
    await press('Set password')
    expect(usernameValue()).equals(undefined)
    expect(
      document.querySelector('input[aria-label="New password"]')
    ).not.equals(null)
  })
  it('shows password requirements once, live completion and only matching feedback for confirmation', async () => {
    const f = fixture()
    await render(<AccountScreen {...f} onSignOut={() => undefined} />)
    await press('Set password')
    expect(text()).not.includes('Passwords do not match')
    const requirement = (label: string): Element | null =>
      document.querySelector(`[aria-label="${label}"]`)
    expect(requirement('At least 8 characters: Required')).not.equals(null)
    await change('New password', 'Abcdefg1')
    await motionSettled()
    for (const label of [
      'At least 8 characters',
      'An uppercase letter',
      'A lowercase letter',
      'A number'
    ])
      expect(requirement(label + ': Complete')).not.equals(null)
    expect(
      document
        .querySelector('[aria-label="New password"]')!
        .getAttribute('autocomplete')
    ).equals('new-password')
    await change('Confirm new password', 'different')
    expect(text()).includes('Passwords do not match')
    expect(button('Save password')!.getAttribute('aria-disabled')).equals(
      'true'
    )
    await change('Confirm new password', 'Abcdefg1')
    expect(text()).includes('Passwords match')
    // The two texts change places by a cross-fade.
    expect(text()).includes('Passwords do not match')
    await motionSettled()
    expect(text()).not.includes('Passwords do not match')
    expect(button('Save password')!.getAttribute('aria-disabled')).not.equals(
      'true'
    )
    // One password in two Unicode forms (an accent composed, then typed as
    // its own mark) matches itself: both are hashed as the same password.
    await change('New password', 'Abcdefg1\u00e9')
    await change('Confirm new password', 'Abcdefg1e\u0301')
    expect(text()).includes('Passwords match')
    expect(button('Save password')!.getAttribute('aria-disabled')).not.equals(
      'true'
    )
    await change('New password', 'a'.repeat(16))
    await motionSettled()
    expect(requirement('An uppercase letter: Required')).not.equals(null)
    await change('New password', 'a'.repeat(17))
    await motionSettled()
    expect(
      requirement(
        'An uppercase letter: Not required with 17 or more characters'
      )
    ).not.equals(null)
    await change('Confirm new password', 'a'.repeat(17))
    expect(button('Save password')!.getAttribute('aria-disabled')).not.equals(
      'true'
    )
    expect(
      document.querySelectorAll('[aria-label^="At least 8 characters:"]')
    ).length(1)
    await change('New password', 'a'.repeat(1025))
    expect(text()).includes('at most 1024 UTF-8 bytes')
    expect(button('Save password')!.getAttribute('aria-disabled')).equals(
      'true'
    )
    await change('New password', 'Abcdefg1')
    await change('Confirm new password', '')
    await motionSettled()
    expect(text()).not.includes('at most 1024 UTF-8 bytes')
    expect(text()).not.includes('Passwords do not match')
  })
  it('starts password preparation on entry and waits before a single save', async () => {
    const f = fixture()
    let finish!: (costs: typeof testPasswordCosts) => void
    let count = 0
    const pending = new Promise<typeof testPasswordCosts>(resolve => {
      finish = resolve
    })
    f.client.preparePasswordCosts = async () => {
      count++
      return await pending
    }
    await render(<AccountScreen {...f} onSignOut={() => undefined} />)
    expect(count).equals(0)
    await press('Set password')
    expect(count).equals(1)
    expect(text()).includes('You can keep typing')
    await change('New password', 'invented valid password')
    await change('Confirm new password', 'invented valid password')
    const save = button('Save password')!
    await press('Save password')
    await motionSettled()
    // The same button, its label given way to a spinner.
    const saving = button('Saving password')!
    expect(saving).equals(save)
    expect(saving.getAttribute('aria-busy')).equals('true')
    expect(saving.getAttribute('aria-disabled')).equals('true')
    expect(saving.lastElementChild!.getAttribute('role')).equals('progressbar')
    await press('Saving password')
    expect(f.calls.filter(c => c.endsWith('/password'))).length(0)
    await act(async () => {
      finish(testPasswordCosts)
      await delay()
    })
    expect(f.calls.filter(c => c.endsWith('/password'))).length(1)
    await motionSettled()
    expect(button('Change password')).not.equals(undefined)
  })
  it('handles password preparation failure, retries and ignores completion after closing the editor', async () => {
    const f = fixture()
    let failPreparation!: (error: unknown) => void
    let finishPreparation!: (costs: typeof testPasswordCosts) => void
    let count = 0
    f.client.preparePasswordCosts = async () => {
      count++
      return await new Promise((resolve, reject) => {
        finishPreparation = resolve
        failPreparation = reject
      })
    }
    await render(<AccountScreen {...f} onSignOut={() => undefined} />)
    await press('Set password')
    await act(async () => {
      failPreparation(new Error('Preparation unavailable'))
      await delay()
    })
    expect(text()).includes('Preparation unavailable')
    await motionSettled()
    await press('Retry password preparation')
    expect(count).equals(2)
    await press('Cancel password change')
    await motionSettled()
    await act(async () => {
      finishPreparation(testPasswordCosts)
      await delay()
    })
    await motionSettled()
    expect(text()).not.includes('Preparation unavailable')
    await press('Set password')
    await act(async () => {
      failPreparation('unknown failure')
      await delay()
    })
    expect(text()).includes('Could not prepare your password')
    await press('Retry password preparation')
    await act(async () => {
      finishPreparation(testPasswordCosts)
      await delay()
    })
    await motionSettled()
    expect(text()).not.includes('You can keep typing')
    await press('Cancel password change')
    await motionSettled()
    await press('Set password')
    await press('Cancel password change')
    await motionSettled()
    await act(async () => {
      failPreparation(new Error('stale'))
      await delay()
    })
    expect(text()).not.includes('stale')
  })
  it('cancels a password save when leaving during preparation', async () => {
    const f = fixture()
    let finish!: (costs: typeof testPasswordCosts) => void
    f.client.preparePasswordCosts = async () =>
      await new Promise(resolve => {
        finish = resolve
      })
    let changed = 0
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => undefined}
        onAccountChanged={() => {
          changed++
        }}
      />
    )
    await press('Set password')
    await change('New password', 'invented valid password')
    await change('Confirm new password', 'invented valid password')
    await press('Save password')
    await act(async () => {
      root!.unmount()
      root = undefined
      finish(testPasswordCosts)
      await delay()
    })
    expect(f.calls.filter(c => c.endsWith('/password'))).length(0)
    expect(changed).equals(0)
  })
  it('adds, resends, confirms, replaces and selects primary email addresses', async () => {
    const f = fixture()
    const notices: string[] = []
    await render(
      <AccountScreen
        {...f}
        onNotice={message => notices.push(message)}
        onSignOut={() => undefined}
      />
    )
    await press('Add email address')
    await motionSettled()
    await change('New email address', 'new@example.com')
    await press('Send confirmation code')
    await motionSettled()
    expect(text()).includes('not active yet')
    await press('Resend code')
    await motionSettled()
    expect(f.calls.filter(c => c.endsWith('/request'))).length(2)
    await change('Confirmation code', 'invented')
    f.controls.fail = '/me/account/emails/confirm'
    await press('Confirm email')
    await motionSettled()
    expect(text()).includes('Please try again')
    f.controls.fail = ''
    await press('Confirm email')
    await motionSettled()
    expect(notices).deep.equals([
      'A code was sent to new@example.com',
      'A code was sent to new@example.com',
      'Email address confirmed'
    ])
    await press('Make new@example.com primary')
    await motionSettled()
    // Its words alone change: no row trades places with another.
    expect(text().indexOf('alex@example.com')).lessThan(
      text().indexOf('new@example.com · Primary')
    )
    expect(notices.at(-1)).equals('Primary email updated')
    await press('Change new@example.com')
    await motionSettled()
    expect(text()).includes('It stays active')
    await change('New email address', 'changed@example.com')
    await press('Send confirmation code')
    await motionSettled()
    await change('Confirmation code', 'invented')
    await press('Confirm email')
    await motionSettled()
    expect(text()).includes('changed@example.com · Primary')
    await press('Add email address')
    await motionSettled()
    await press('Cancel email change')
    await motionSettled()
    expect(button('Add email address')).not.equals(undefined)
    await press('Change alex@example.com')
    await motionSettled()
    await change('New email address', 'cancel@example.com')
    await press('Send confirmation code')
    await motionSettled()
    await press('Cancel email change')
    await motionSettled()
    expect(text()).not.includes('cancel@example.com')
  })
  it('keeps submissions single while a save is pending', async () => {
    const f = fixture()
    let finish: (() => void) | undefined
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: async (input, init) => {
        if (
          (typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url
          ).endsWith('/name')
        )
          await new Promise<void>(resolve => {
            finish = resolve
          })
        return await f.fetcher(input, init)
      }
    })
    await render(
      <AccountScreen
        session={f.session}
        client={client}
        onSignOut={() => undefined}
      />
    )
    await change('Name', 'New name')
    await press('Save name')
    expect(button('Sign out')!.getAttribute('aria-disabled')).equals('true')
    await press('Save name')
    await act(async () => {
      finish!()
      await delay()
    })
    expect(f.calls.filter(c => c.endsWith('/name'))).length(1)
  })
  it('refreshes the shell identity without replacing its bearer token', async () => {
    const f = fixture()
    globalThis.fetch = f.fetcher
    const tokens: Array<string | undefined> = []
    showRoute(parseRoute('/account'), true)
    await render(
      <App initialToken="test-session" onToken={token => tokens.push(token)} />
    )
    await change('Name', 'Alex Shell')
    await press('Save name')
    expect(text()).includes('Alex Shell')
    expect(tokens).deep.equals([])
    await press('Back')
    expect(button('Account, Alex Shell')).not.equals(undefined)
    await press('Account, Alex Shell')
    await press('Account')
    await press('Sign out')
    expect(tokens).deep.equals([undefined])
  })
  it('keeps the picture on Account, whose row only closes the menu', async () => {
    globalThis.fetch = fixture().fetcher
    showRoute(parseRoute('/account'), true)
    await render(<App initialToken="test-session" onToken={() => undefined} />)
    const picture = (): string =>
      [...document.querySelectorAll('[role="button"]')]
        .map(node => node.getAttribute('aria-label') ?? '')
        .find(label => label.startsWith('Account, '))!
    await press(picture())
    await press('Account')
    expect(window.location.pathname).equals('/account')
    expect(document.querySelector('[data-testid="header-menu-panel"]')).equals(
      null
    )
    await press(picture())
    await press('Notifications')
    expect(window.location.pathname).equals('/notifications')
  })

  it('opens TeamStation TV from Account and restores the account route on Back', async () => {
    const f = fixture()
    globalThis.fetch = f.fetcher
    showRoute(parseRoute('/account'), true)
    await render(<App initialToken="test-session" onToken={() => undefined} />)
    await press('TeamStation TV')
    expect(window.location.pathname).equals('/account/tv')
    expect(text()).includes('Enter the eight letters')
    await press('Back')
    expect(window.location.pathname).equals('/account')
  })
  it('opens Create API key at its own address, above Account, and makes a key that Account then lists', async () => {
    const f = fixture()
    globalThis.fetch = f.fetcher
    showRoute(parseRoute('/account/api-keys/new'), true)
    await render(<App initialToken="test-session" onToken={() => undefined} />)
    expect(text()).includes('Create API key')
    expect(text()).includes('Umpire management')
    expect(window.location.pathname).equals('/account/api-keys/new')
    // Back from a deep link is Account, and leaving makes nothing.
    await press('Back')
    expect(window.location.pathname).equals('/account')
    expect(text()).includes('API KEYS')
    expect(
      f.calls.filter(call => call.startsWith('/me/api-keys?areas=')).length
    ).greaterThan(0)
    await press('Create API key')
    expect(window.location.pathname).equals('/account/api-keys/new')
    await change('Name', 'Agent')
    const write = document.querySelector<HTMLElement>(
      '[aria-label="Schedule write"]'
    )
    expect(write).not.equals(null)
    await act(async () => {
      write!.click()
      await delay()
    })
    await press('Create API key')
    expect(window.location.pathname).equals('/account')
    expect(text()).includes('Agent')
    expect(text()).includes('tsk_fixt…')
  })
  it('signs out without revoking the device or wiping its chat keys', async () => {
    installChatDatabase()
    const f = fixture()
    const mine = newRecord(f.session.user.id, 'cdv_keep', newDeviceKeys())
    const other = newRecord(userIdOfGumbo(202), 'cdv_other', newDeviceKeys())
    await keyStore.save(mine)
    await keyStore.save(other)
    let revoked = 0
    f.client.revokeChatDevice = async () => {
      revoked += 1
      throw new Error('revoke was not expected')
    }
    let signedOut = false
    await render(
      <AccountScreen
        client={f.client}
        session={f.session}
        onSignOut={() => {
          signedOut = true
        }}
      />
    )
    await press('Sign out')
    expect(signedOut).equals(true)
    expect(revoked).equals(0)
    expect((await keyStore.load(f.session.user.id))?.deviceId).equals(
      'cdv_keep'
    )
    expect((await keyStore.load(userIdOfGumbo(202)))?.deviceId).equals(
      'cdv_other'
    )
  })

  it('signs out with no record and does not create the chat key database', async () => {
    const factory = installChatDatabase()
    const f = fixture()
    let signedOut = false
    await render(
      <AccountScreen
        client={f.client}
        session={f.session}
        onSignOut={() => {
          signedOut = true
        }}
      />
    )
    await press('Sign out')
    expect(signedOut).equals(true)
    expect(
      (await factory.databases()).some(found => found.name === KEY_DATABASE)
    ).equals(false)
  })

  it('puts Delete account last, behind a slide, with Cancel changing nothing', async () => {
    installChatDatabase()
    const f = fixture(false, true)
    const otherId = userIdOfGumbo(202)
    await keyStore.save(
      newRecord(f.session.user.id, 'cdv_delete', newDeviceKeys())
    )
    await keyStore.save(newRecord(otherId, 'cdv_kept', newDeviceKeys()))
    const methods: string[] = []
    // What the server answers the next delete with, when not success.
    let refuse: Response | undefined
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: async (input, init) => {
        methods.push(`${init?.method ?? 'GET'} ${address(input)}`)
        if (init?.method === 'DELETE' && refuse != null) {
          const answer = refuse
          refuse = undefined
          return answer
        }
        return await f.fetcher(input, init)
      },
      passwordKdf: async () => 'ab'.repeat(32)
    })
    let deleted = 0
    let signedOut = 0
    await render(
      <AccountScreen
        client={client}
        session={f.session}
        onSignOut={() => {
          signedOut++
        }}
        onAccountDeleted={() => {
          deleted++
        }}
      />
    )
    // The very last thing on the screen, straight after Sign out.
    const buttons = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ]
    expect(buttons.at(-1)?.textContent).equals('Delete account')
    expect(buttons.at(-2)?.textContent).equals('Sign out')
    // Sign out and Delete account are both bold and centered.
    for (const label of ['Sign out', 'Delete account']) {
      const target = button(label)!
      const words = target.querySelector<HTMLElement>('div[dir], span, div')!
      expect(window.getComputedStyle(words).fontWeight, label).equals('700')
      expect(window.getComputedStyle(target).alignSelf, label).equals('center')
    }
    expect(text()).not.includes('irrecoverable')

    const deletes = (): string[] =>
      methods.filter(call => call === 'DELETE /api/v1/me/account')
    await press('Delete account')
    expect(text()).includes(
      'Are you sure? Deleting an account is irrecoverable.'
    )
    expect(slider('label')?.textContent).equals('Slide to delete')
    const cancel = slider('cancel', 'delete-account')!
    expect(cancel.textContent).equals('Cancel')
    await act(async () => {
      cancel.click()
      await delay()
    })
    expect(text()).not.includes('irrecoverable')
    expect(deletes()).length(0)

    // Short of the end, nothing happens.
    await press('Delete account')
    await drag(Math.floor(SLIDE_TRAVEL * 0.79))
    expect(deletes()).length(0)
    // A refusal says so, with the server's reason, and puts the knob back.
    refuse = new Response(
      JSON.stringify({
        code: 'conflict',
        message:
          'Add another administrator to Demo Owls before deleting your account'
      }),
      { status: 409 }
    )
    await drag(SLIDE_TRAVEL)
    await settled('the refusal shown', () =>
      text().includes('Your account could not be deleted.')
    )
    expect(deletes()).length(1)
    expect(text()).includes(
      'Add another administrator to Demo Owls before deleting your account'
    )
    expect(deleted).equals(0)
    await motionSettled()
    expect(slider('knob')?.style.transform).includes('translateX(3px)')
    expect((await keyStore.load(f.session.user.id))?.deviceId).equals(
      'cdv_delete'
    )
    expect((await keyStore.load(otherId))?.deviceId).equals('cdv_kept')

    // Enter on the focused track is the keyboard's slide.
    const track = slider('track')!
    expect(track.getAttribute('role')).equals('button')
    expect(track.getAttribute('aria-label')).equals('Slide to delete')
    expect(track.tabIndex).equals(0)
    await act(async () => {
      track.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
      await delay()
    })
    // The delete, the key store's clearing and the leave take their own
    // turns; a busy test worker can need more than one.
    await settled('the account deleted', () => deleted > 0)
    expect(deletes()).length(2)
    expect(deleted).equals(1)
    expect(signedOut).equals(0)
    expect(await keyStore.load(f.session.user.id)).equals(undefined)
    expect((await keyStore.load(otherId))?.deviceId).equals('cdv_kept')
    // Signed out by deleting, not by asking the server to sign out too.
    expect(methods.filter(call => call.includes('/auth/logout'))).length(0)
  })
  it('asks for sign-in again, claiming nothing, when the session has ended', async () => {
    installChatDatabase()
    const f = fixture()
    await keyStore.save(
      newRecord(f.session.user.id, 'cdv_ended', newDeviceKeys())
    )
    let left = 0
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: async (input, init) =>
        init?.method === 'DELETE'
          ? new Response(
              JSON.stringify({ code: 'unauthorized', message: 'Sign in' }),
              { status: 401 }
            )
          : await f.fetcher(input, init),
      passwordKdf: async () => 'ab'.repeat(32)
    })
    await render(
      <AccountScreen
        client={client}
        session={f.session}
        onSignOut={() => undefined}
        onAccountDeleted={() => {
          left++
        }}
      />
    )
    await press('Delete account')
    await drag(SLIDE_TRAVEL)
    // Whether this delete went through or the session ended first, it says
    // only that signing in again finishes it, and no longer offers the slide.
    await settled('the session-ended notice shown', () =>
      text().includes(
        'Your session ended. Sign in again to finish deleting your account.'
      )
    )
    expect(text()).not.includes('could not be deleted')
    await motionSettled()
    expect(slider('track')).equals(null)
    expect(left).equals(0)
    expect((await keyStore.load(f.session.user.id))?.deviceId).equals(
      'cdv_ended'
    )
    const signIn = slider('sign-in', 'delete-account')!
    expect(signIn.textContent).equals('Sign in')
    await act(async () => {
      signIn.click()
      await delay()
    })
    expect(left).equals(1)
    expect((await keyStore.load(f.session.user.id))?.deviceId).equals(
      'cdv_ended'
    )
  })
  it('falls back to signing out, and leaves the app for sign-in once deleted', async () => {
    installChatDatabase()
    const f = fixture()
    const otherId = userIdOfGumbo(202)
    await keyStore.save(
      newRecord(f.session.user.id, 'cdv_gone', newDeviceKeys())
    )
    await keyStore.save(newRecord(otherId, 'cdv_kept', newDeviceKeys()))
    let signedOut = false
    await render(
      <AccountScreen
        {...f}
        onSignOut={() => {
          signedOut = true
        }}
      />
    )
    await press('Delete account')
    await drag(SLIDE_TRAVEL)
    // The delete, the key store's wipe and the leave run in turns of their
    // own, and the sheet leaves only after the wipe, so once it has signed
    // out the key store reads settled too.
    await settled('the screen signed out', () => signedOut)
    expect(await keyStore.load(f.session.user.id)).equals(undefined)
    expect((await keyStore.load(otherId))?.deviceId).equals('cdv_kept')
    await act(async () => {
      root?.unmount()
    })
    root = undefined

    const shell = fixture()
    const calls: string[] = []
    globalThis.fetch = async (input, init) => {
      calls.push(`${init?.method ?? 'GET'} ${address(input)}`)
      return await shell.fetcher(input, init)
    }
    const tokens: Array<string | undefined> = []
    showRoute(parseRoute('/account'), true)
    await render(
      <App initialToken="test-session" onToken={token => tokens.push(token)} />
    )
    await press('Delete account')
    await drag(SLIDE_TRAVEL)
    // The app drops its token after the delete and the leave, in turns of
    // its own; a busy test worker can need more than one.
    await settled('the app left for sign-in', () => tokens.length > 0)
    expect(calls).includes('DELETE /api/v1/me/account')
    expect(calls.filter(call => call.includes('/auth/logout'))).length(0)
    expect(tokens).deep.equals([undefined])
    expect(button('Account, Babe Ruth')).equals(undefined)
  })

  it('drops the deleted account’s legacy record and keeps another account’s', async () => {
    installChatDatabase()
    const f = fixture()
    const otherId = userIdOfGumbo(202)
    await keyStore.save(
      newRecord(f.session.user.id, 'cdv_legacy', newDeviceKeys())
    )
    await keyStore.save(newRecord(otherId, 'cdv_kept', newDeviceKeys()))
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(KEY_DATABASE)
      request.onsuccess = () => {
        resolve(request.result)
      }
      request.onerror = () => {
        reject(request.error ?? new Error('indexedDB request failed'))
      }
    })
    const transaction = db.transaction('keys', 'readwrite')
    const rows = transaction.objectStore('keys')
    const legacyKey = `record:${f.session.user.id}`
    const sealed = await new Promise<unknown>((resolve, reject) => {
      const request = rows.get(legacyKey)
      request.onsuccess = () => {
        resolve(request.result)
      }
      request.onerror = () => {
        reject(request.error ?? new Error('indexedDB request failed'))
      }
    })
    rows.put(sealed, 'record')
    rows.delete(legacyKey)
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve()
      }
      transaction.onerror = () => {
        reject(transaction.error ?? new Error('indexedDB transaction failed'))
      }
    })
    db.close()
    const wipe = keyStore.wipe.bind(keyStore)
    let released = false
    keyStore.wipe = async userId => {
      released = !holdsStore(keyStore, userId)
      await wipe(userId)
    }
    let signedOut = false
    try {
      await render(
        <AccountScreen
          {...f}
          onSignOut={() => {
            signedOut = true
          }}
        />
      )
      await press('Delete account')
      await drag(SLIDE_TRAVEL)
      // The sheet leaves only after the wipe and the legacy record's discard.
      await settled('the screen signed out', () => signedOut)
      expect(released).equals(true)
      expect(await keyStore.load(f.session.user.id)).equals(undefined)
      expect((await keyStore.load(otherId))?.deviceId).equals('cdv_kept')
      const after = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(KEY_DATABASE)
        request.onsuccess = () => {
          resolve(request.result)
        }
        request.onerror = () => {
          reject(request.error ?? new Error('indexedDB request failed'))
        }
      })
      const read = after.transaction('keys', 'readonly')
      const left = await new Promise<unknown>((resolve, reject) => {
        const request = read.objectStore('keys').get('record')
        request.onsuccess = () => {
          resolve(request.result)
        }
        request.onerror = () => {
          reject(request.error ?? new Error('indexedDB request failed'))
        }
      })
      after.close()
      expect(left).equals(undefined)
    } finally {
      keyStore.wipe = wipe
    }
  })
})
