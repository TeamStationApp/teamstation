import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { Notification } from '../../common/notifications'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks } from '../../test/chatAgeTesting'
import { copyOf } from '../../test/fadingCopy'
import {
  listProps,
  type PagedListProps,
  reachEnd,
  rowsDrawn
} from '../../test/PagedListStandIn'
import { pageStill } from '../../test/pageStill'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { App } from '../App'
import { DeviceApprovalContext } from '../chat/DeviceApprovalPrompt'
import {
  type ApprovalState,
  type DeviceApprovals,
  EMPTY_APPROVAL_STATE
} from '../chat/deviceApprovals'
import { b64 } from '../chat/keyRecord'
import { EasingRow } from '../components/EasingRow'
import { Expanding } from '../components/Expanding'
import { HeaderSlotProvider } from '../components/headerSlot'
import { SceneShownProvider } from '../components/sceneShown'
import { easeInOutCubic, ENTER_MS, STALL_MS } from '../components/stateMotion'
import { parseRoute } from '../navigation/routes'
import { showRoute } from '../navigation/useAddressBar'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import {
  NotificationDetailScreen,
  NotificationsScreen
} from './NotificationsScreen'

const notices = new ScreenNotices()

/**
 * Guardian invitations and requests in the inbox. The server words both, so
 * the inbox draws them through the same title and description as every other
 * kind; accepting one makes the person a guardian, so the app asks again
 * what they may do, and the child's teams open at once.
 */
let root: Root | undefined
const originalFetch = globalThis.fetch

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  globalThis.fetch = originalFetch
})

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await delay(ms)
  })
}

async function mount(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <NoticesProvider notices={notices}>{element}</NoticesProvider>
      </ThemeProvider>
    )
    await delay(20)
  })
  await pageStill()
}

function button(label: string): HTMLElement {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
  expect(node, label).not.equals(undefined)
  return node!
}

/** Presses `label`, and looks before anything it moves has got far. */
async function tap(label: string): Promise<void> {
  const node = button(label)
  await act(async () => {
    node.click()
    await delay(20)
  })
}

/** Presses `label`, and waits for what it moves to come to rest. */
async function press(label: string): Promise<void> {
  await tap(label)
  await pageStill()
}

const text = (): string => document.body.textContent ?? ''

function byLabel(label: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(node, label).not.equals(null)
  return node!
}

const drawn = (id: string): HTMLElement | null =>
  document.querySelector(`[data-testid="${id}"]`)
/** Whether the view with `id` is on its way open or shut. */
const moving = (id: string): boolean =>
  getComputedStyle(drawn(id)!).overflowY === 'hidden'
/** The layer of a cross-fade that is leaving around `node`. */
const leaving = (node: Element): boolean =>
  node.closest('[aria-hidden="true"]') != null
/** jsdom lays nothing out: tells the view around `node` how large it is. */
function layOut(node: Element, width: number, height: number): void {
  let at: Element | null = node
  while (at != null && (at as any).__reactLayoutHandler == null)
    at = at.parentElement
  act(() => {
    ;(at as any).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width, height } }
    })
  })
}

/**
 * An open error said `was` and now says `is`: one fades into the other, and
 * the height between their two eases, with the Retry below in place.
 */
async function wordsChange(was: string, is: string): Promise<void> {
  const said = (words: string): Element | undefined =>
    [...drawn('error-words')!.querySelectorAll('[role="alert"]')].find(
      node => node.textContent === words
    )
  expect(leaving(said(was)!)).equals(true)
  expect(leaving(said(is)!)).equals(false)
  layOut(drawn('error-words')!.firstElementChild!, 300, 60)
  await wait(20)
  expect(moving('error-words')).equals(true)
  expect(parseFloat(drawn('error-words')!.style.height)).within(20.01, 59.99)
  await pageStill()
  expect(said(was)).equals(undefined)
  expect(drawn('error-words')!.style.height).equals('60px')
  expect(moving('error-words')).equals(false)
}

async function refresh(): Promise<void> {
  await act(async () => {
    notices.notifyNow()
    await delay(20)
  })
}
/** The approvals of an app whose controller a test speaks for. */
function approvalsOf(): {
  controller: DeviceApprovals
  publish: (next: Partial<ApprovalState>) => Promise<void>
  /** What the approval's buttons asked for. */
  pressed: string[]
} {
  let state: ApprovalState = {
    ...EMPTY_APPROVAL_STATE,
    dismissed: new Set<string>()
  }
  const listeners = new Set<() => void>()
  const pressed: string[] = []
  const controller = {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    refresh: async () => {
      pressed.push('retry')
    },
    decide: async (id: string, how: string) => {
      pressed.push(`${how} ${id}`)
    }
  } as unknown as DeviceApprovals
  return {
    controller,
    pressed,
    publish: async next => {
      await act(async () => {
        state = { ...state, ...next }
        for (const listener of listeners) listener()
        await delay(20)
      })
    }
  }
}

/** The approvals read, with one device waiting under `id`. */
const waiting = (id: string): Partial<ApprovalState> => ({
  settled: true,
  readError: undefined,
  ready: true,
  links: [
    {
      id,
      createdAt: '2026-10-06T12:00:00Z',
      newDevice: {
        name: 'Demo phone',
        platform: 'ios',
        boxPublicKey: b64(new Uint8Array(32))
      }
    } as unknown as ApprovalState['links'][number]
  ]
})

const invitation: Notification = {
  id: 'event_guardian_invite',
  requestId: 'request_guardian_invite',
  type: 'guardian',
  title: 'Be a guardian of Alfonso S',
  description: "Ichiro from Demo Hawks invited you to be Alfonso S's guardian.",
  sentAt: '2026-10-06T12:00:00Z',
  expiresAt: '2026-10-20T12:00:00Z',
  status: 'pending',
  canAct: true,
  canWithdraw: false,
  canResend: false,
  viewed: false
}
const request: Notification = {
  ...invitation,
  id: 'event_guardian_request',
  requestId: 'request_guardian_request',
  title: "Grant Hartwig asks to be Alfonso S's guardian",
  description:
    "Approving lets them see Alfonso S's teams and manage Alfonso S's details."
}

describe('guardian notifications', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('lists an invitation and a request by the words the server sent, each with Accept and Reject', async function () {
    const client = {
      notifications: async () => ({
        items: [invitation, request],
        hasPending: true,
        nextCursor: null
      })
    } as unknown as TeamStationClient
    const opened: string[] = []
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={id => {
          opened.push(id)
        }}
      />
    )
    for (const item of [invitation, request]) {
      expect(text()).includes(item.title)
      expect(text()).includes(item.description)
    }
    expect(text().split('Needs your approval')).has.length(3)
    // Each card is decided where it is: Accept left of Reject, named for it.
    for (const item of [invitation, request]) {
      const accept = byLabel(`Accept ${item.title}`)
      const reject = byLabel(`Reject ${item.title}`)
      expect(accept.textContent).equals('Accept')
      expect(reject.textContent).equals('Reject')
      expect(
        accept.compareDocumentPosition(reject) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
    }
    expect(
      document.querySelectorAll('[data-testid="notification-accept"]')
    ).length(2)
    expect(
      document.querySelectorAll('[data-testid="notification-reject"]')
    ).length(2)
    // The card is no button: its title opens nothing.
    expect(
      [...document.querySelectorAll('[role="button"]')].some(
        node => node.getAttribute('aria-label') === request.title
      )
    ).equals(false)
    expect(opened).deep.equals([])
  })

  it('accepts and rejects on the card, drops it from Pending, and tells the app', async function () {
    const game: Notification = {
      ...invitation,
      id: 'event_game',
      requestId: 'request_game',
      type: 'game',
      title: 'Demo Hawks at Demo Owls'
    }
    const decided: Array<[string, string, string]> = []
    let decidedTimes = 0
    let history = 0
    const client = {
      notifications: async (options: { history?: boolean }) => {
        if (options.history === true) history++
        return {
          items: options.history === true ? [] : [invitation, request, game],
          hasPending: true,
          nextCursor: null
        }
      },
      decideRelationship: async (id: string, action: string) => {
        decided.push(['relationship', id, action])
        return { id, status: action === 'accept' ? 'accepted' : 'declined' }
      },
      decideGameRequest: async (id: string, action: string) => {
        decided.push(['game', id, action])
        return { id, status: 'accepted' }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={() => undefined}
        onDecided={() => {
          decidedTimes++
        }}
      />
    )
    await press(`Accept ${invitation.title}`)
    await press(`Reject ${request.title}`)
    await press(`Accept ${game.title}`)
    expect(decided).deep.equals([
      ['relationship', invitation.requestId, 'accept'],
      ['relationship', request.requestId, 'decline'],
      ['game', game.requestId, 'accept']
    ])
    expect(decidedTimes).equals(3)
    expect(text()).not.includes(invitation.title)
    expect(text()).not.includes(request.title)
    expect(text()).includes('No approvals are waiting for you.')
    // History is read again from the server.
    await press('History')
    expect(history).equals(1)
  })

  it('keeps a card whose decision failed, says why, and lets it be pressed again', async function () {
    let fail = true
    let release: () => void = () => undefined
    const gate: { hold?: Promise<void> } = {}
    const decided: string[] = []
    const client = {
      notifications: async () => ({
        items: [invitation, request],
        hasPending: true,
        nextCursor: null
      }),
      decideRelationship: async (id: string, action: string) => {
        await gate.hold
        if (fail) throw new Error('The request has expired')
        decided.push(`${id}:${action}`)
        return { id, status: 'accepted' }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await press(`Accept ${invitation.title}`)
    expect(text()).includes('The request has expired')
    expect(text()).includes(invitation.title)
    fail = false
    // One decision out: every card's pills wait for it.
    gate.hold = new Promise<void>(resolve => {
      release = resolve
    })
    await press(`Accept ${invitation.title}`)
    expect(
      byLabel(`Reject ${request.title}`).getAttribute('aria-disabled')
    ).equals('true')
    await act(async () => {
      release()
      await delay(20)
    })
    await pageStill()
    expect(decided).deep.equals([`${invitation.requestId}:accept`])
    expect(text()).not.includes(invitation.title)
    expect(text()).not.includes('The request has expired')
  })

  it('accepts an invitation, shows it accepted and tells the app', async function () {
    let current = invitation
    const decided: Array<[string, string]> = []
    let changed = 0
    const client = {
      notification: async () => current,
      viewNotification: async () => {},
      decideRelationship: async (id: string, action: string) => {
        decided.push([id, action])
        current = { ...current, status: 'accepted', canAct: false }
        return { id, status: 'accepted' }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationDetailScreen
        client={client}
        id={invitation.requestId}
        onChanged={() => {
          changed++
        }}
      />
    )
    expect(text()).includes('Be a guardian of Alfonso S')
    expect(text()).includes(invitation.description)
    await press('Accept invitation')
    expect(decided).deep.equals([['request_guardian_invite', 'accept']])
    expect(text()).includes('Accepted')
    expect(text()).not.includes('Accept invitation')
    expect(changed).equals(1)
  })

  it('asks for the roles again once a guardian invitation is accepted', async function () {
    const asked: string[] = []
    let current = invitation
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const method = init?.method ?? 'GET'
      const path = url.split('?')[0]
      asked.push(`${method} ${path}`)
      if (
        path.endsWith('/relationship-requests/request_guardian_invite/accept')
      )
        current = { ...current, status: 'accepted', canAct: false }
      const data = path.endsWith('/auth/me')
        ? { id: userIdOfGumbo(106), displayName: 'Tim Raines', isAdmin: false }
        : path.endsWith('/me/roles')
          ? {
              teams: {},
              guardianOf: current.status === 'accepted' ? [201] : []
            }
          : path.endsWith('/me/notifications/request_guardian_invite')
            ? current
            : path.endsWith('/accept')
              ? { id: invitation.requestId, status: 'accepted' }
              : path.endsWith('/me/notifications/summary')
                ? { hasPending: current.status === 'pending' }
                : {}
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    showRoute(parseRoute('/notifications/request_guardian_invite', ''), true)
    await mount(<App />)
    await act(async () => {
      await delay(50)
    })
    const roles = (): number =>
      asked.filter(line => line === 'GET /api/v1/me/roles').length
    expect(text()).includes('Be a guardian of Alfonso S')
    const before = roles()
    expect(before).greaterThan(0)
    await press('Accept invitation')
    await act(async () => {
      await delay(50)
    })
    expect(asked).includes(
      'POST /api/v1/relationship-requests/request_guardian_invite/accept'
    )
    expect(text()).includes('Accepted')
    expect(roles()).equals(before + 1)
  })
  it('asks for the roles and the bell again when Accept is pressed on the list, and stays there', async function () {
    const asked: string[] = []
    let current = invitation
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const method = init?.method ?? 'GET'
      const path = url.split('?')[0]
      asked.push(`${method} ${path}`)
      if (
        path.endsWith('/relationship-requests/request_guardian_invite/accept')
      )
        current = { ...current, status: 'accepted', canAct: false }
      const data = path.endsWith('/auth/me')
        ? { id: userIdOfGumbo(106), displayName: 'Tim Raines', isAdmin: false }
        : path.endsWith('/me/roles')
          ? {
              teams: {},
              guardianOf: current.status === 'accepted' ? [201] : []
            }
          : path.endsWith('/me/notifications/summary')
            ? { hasPending: current.status === 'pending' }
            : path.endsWith('/me/notifications')
              ? {
                  items: current.status === 'pending' ? [current] : [],
                  hasPending: current.status === 'pending',
                  nextCursor: null
                }
              : path.endsWith('/accept')
                ? { id: invitation.requestId, status: 'accepted' }
                : {}
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    showRoute(parseRoute('/notifications', ''), true)
    await mount(<App />)
    await act(async () => {
      await delay(50)
    })
    const count = (line: string): number =>
      asked.filter(one => one === line).length
    const roles = count('GET /api/v1/me/roles')
    const bell = count('GET /api/v1/me/notifications/summary')
    await press(`Accept ${invitation.title}`)
    await act(async () => {
      await delay(50)
    })
    expect(asked).includes(
      'POST /api/v1/relationship-requests/request_guardian_invite/accept'
    )
    expect(count('GET /api/v1/me/roles')).equals(roles + 1)
    expect(count('GET /api/v1/me/notifications/summary')).greaterThan(bell)
    expect(window.location.pathname).equals('/notifications')
    expect(text()).not.includes('Be a guardian of Alfonso S')
  })
})

describe('a notification that somebody added you', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const grant: Notification = {
    id: 'aud_grant',
    requestId: 'aud_grant',
    type: 'grant',
    title: 'Dana Lee added you as Coach of Demo Hawks',
    description:
      "You are a member of Demo Hawks now. If you don't want to be, leave it here.",
    sentAt: '2026-10-06T12:00:00Z',
    expiresAt: '2026-10-06T12:00:00Z',
    status: 'accepted',
    canAct: false,
    canWithdraw: false,
    canResend: false,
    viewed: false,
    leave: { kind: 'team', id: 'tem_hawks', name: 'Demo Hawks' }
  }

  it('lists it as new, then added once opened', async function () {
    const client = {
      notifications: async () => ({
        items: [
          grant,
          { ...grant, id: 'aud_old', requestId: 'aud_old', viewed: true }
        ],
        hasPending: true,
        nextCursor: null
      })
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    expect(text()).includes(grant.title)
    expect(text()).includes('New')
    expect(text()).includes('Added')
    expect(text()).not.includes('Needs your approval')
  })

  it('leaves the team from the notification, and stops offering to', async function () {
    let current = grant
    const left: Array<[string, string]> = []
    let changed = 0
    let fail = true
    const client = {
      notification: async () => current,
      viewNotification: async () => {},
      leaveGroup: async (kind: string, id: string) => {
        if (fail) {
          fail = false
          throw new Error('The last direct administrator stays')
        }
        left.push([kind, id])
        current = { ...current, leave: null }
        return { removed: true }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationDetailScreen
        client={client}
        id={grant.requestId}
        onChanged={() => {
          changed++
        }}
      />
    )
    expect(text()).includes(grant.title)
    expect(text()).includes('Added')
    expect(text()).not.includes('Accept invitation')
    await press('Leave Demo Hawks')
    expect(text()).includes('The last direct administrator stays')
    expect(changed).equals(0)
    await press('Leave Demo Hawks')
    expect(left).deep.equals([['team', 'tem_hawks']])
    expect(text()).includes('You left Demo Hawks.')
    expect(text()).not.includes('Leave Demo Hawks')
    expect(changed).equals(1)
  })
})

describe('a reminder to upload a recording', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const reminder: Notification = {
    id: 'evt_reminder',
    requestId: 'evt_reminder',
    type: 'recordingUpload',
    title: 'Upload your recording',
    description:
      'Home Plate on iPhone 13 Pro — provide a higher-quality copy for future viewing.',
    sentAt: '2026-10-07T12:00:00Z',
    expiresAt: '2026-10-07T12:00:00Z',
    status: 'pending',
    canAct: true,
    canWithdraw: false,
    canResend: false,
    viewed: false,
    leave: null,
    gameId: 'gam_00000000000000000001',
    liveStreamId: 'lvs_00000000000000000001'
  }

  it('comes first in Pending, labelled a reminder, and its body opens the game', async function () {
    const opened: string[] = []
    const uploads: string[] = []
    const decided: string[] = []
    const client = {
      notifications: async () => ({
        items: [invitation, reminder],
        hasPending: true,
        nextCursor: null
      }),
      decideRelationship: async (id: string) => {
        decided.push(id)
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={id => {
          opened.push(id)
        }}
        onUpload={gameId => {
          uploads.push(gameId)
        }}
      />
    )
    const page = text()
    expect(page.indexOf(reminder.title)).lessThan(
      page.indexOf(invitation.title)
    )
    expect(page).includes(reminder.description)
    expect(page).includes('Reminder')
    expect(page.split('Needs your approval')).has.length(2)
    await press(`${reminder.title}. ${reminder.description}`)
    expect(uploads).deep.equals(['gam_00000000000000000001'])
    await press('Upload')
    expect(uploads).deep.equals([
      'gam_00000000000000000001',
      'gam_00000000000000000001'
    ])
    expect(opened).deep.equals([])
    expect(decided).deep.equals([])
  })

  it('treats the warning that a copy is expiring the same way', async function () {
    const warning: Notification = {
      ...reminder,
      id: 'evt_warning',
      requestId: 'evt_warning',
      type: 'localCopyExpiring',
      title: "This phone's copy is expiring",
      description:
        "Home Plate on iPhone 13 Pro, Owls at Hawks — this phone's copy will be deleted in 3 days. Upload it to keep it."
    }
    const uploads: string[] = []
    const client = {
      notifications: async () => ({
        items: [invitation, warning],
        hasPending: true,
        nextCursor: null
      })
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={() => {}}
        onUpload={gameId => {
          uploads.push(gameId)
        }}
      />
    )
    const page = text()
    expect(page.indexOf(warning.title)).lessThan(page.indexOf(invitation.title))
    expect(page).includes('Reminder')
    await press(`${warning.title}. ${warning.description}`)
    expect(uploads).deep.equals(['gam_00000000000000000001'])
  })

  it('opens from History, without asking for a decision', async function () {
    const opened: string[] = []
    const settled = { ...reminder, status: 'accepted' as const, canAct: false }
    const client = {
      notifications: async ({ history }: { history: boolean }) => ({
        items: history ? [settled] : [],
        hasPending: false,
        nextCursor: null
      })
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={id => {
          opened.push(id)
        }}
      />
    )
    await press('History')
    expect(text()).includes('Reminder')
    expect(text()).not.includes('Dismiss')
    await press('Upload your recording')
    expect(opened).deep.equals(['evt_reminder'])
  })

  it('dismisses, drops the card and asks for the pending dot again', async function () {
    const dismissed: string[] = []
    let refreshed = 0
    let fail = true
    const client = {
      notifications: async () => ({
        items: [reminder],
        hasPending: true,
        nextCursor: null
      }),
      dismissNotification: async (id: string) => {
        if (fail) {
          fail = false
          throw new Error('Dismissing failed')
        }
        dismissed.push(id)
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={() => undefined}
        onDismissed={() => {
          refreshed++
        }}
      />
    )
    await press('Dismiss')
    expect(text()).includes('Dismissing failed')
    expect(text()).includes(reminder.title)
    expect(refreshed).equals(0)
    await press('Dismiss')
    expect(dismissed).deep.equals(['evt_reminder'])
    expect(text()).not.includes(reminder.title)
    expect(text()).includes('No approvals are waiting for you.')
    expect(refreshed).equals(1)
  })

  it('shows Upload in its detail and nothing to accept', async function () {
    const uploads: string[] = []
    const client = {
      notification: async () => reminder,
      viewNotification: async () => {}
    } as unknown as TeamStationClient
    await mount(
      <NotificationDetailScreen
        client={client}
        id={reminder.requestId}
        onChanged={() => undefined}
        onUpload={gameId => {
          uploads.push(gameId)
        }}
      />
    )
    expect(text()).includes(reminder.title)
    expect(text()).includes(reminder.description)
    expect(text()).includes('Reminder')
    expect(text()).not.includes('Accept invitation')
    expect(text()).not.includes('Decline invitation')
    expect(text()).not.includes('Valid until')
    await press('Upload')
    expect(uploads).deep.equals(['gam_00000000000000000001'])
  })

  it('lights the header dot, clears it on Dismiss, and Upload opens the game', async function () {
    let pending = true
    const asked: string[] = []
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const method = init?.method ?? 'GET'
      const path = url.split('?')[0]
      asked.push(`${method} ${path}`)
      if (method === 'PUT' && path.endsWith('/evt_reminder/dismissed')) {
        pending = false
        return new Response(null, { status: 204 })
      }
      const data = path.endsWith('/auth/me')
        ? { id: userIdOfGumbo(106), displayName: 'Tim Raines', isAdmin: false }
        : path.endsWith('/me/roles')
          ? { teams: {}, guardianOf: [] }
          : path.endsWith('/me/notifications/summary')
            ? { hasPending: pending }
            : path.endsWith('/me/notifications')
              ? {
                  items: pending ? [reminder] : [],
                  hasPending: pending,
                  nextCursor: null
                }
              : {}
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    const dot = (): boolean =>
      document.querySelector('[data-testid="notification-pending-dot"]') != null
    showRoute(parseRoute('/notifications', ''), true)
    await mount(<App />)
    await act(async () => {
      await delay(50)
    })
    expect(text()).includes(reminder.title)
    expect(dot()).equals(true)
    await press('Upload')
    expect(window.location.pathname).equals('/games/gam_00000000000000000001')
    expect(window.location.search).equals('?tab=watch')
    showRoute(parseRoute('/notifications', ''), true)
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    await mount(<App />)
    await act(async () => {
      await delay(50)
    })
    await press('Dismiss')
    await act(async () => {
      await delay(50)
    })
    expect(asked).includes(
      'PUT /api/v1/me/notifications/evt_reminder/dismissed'
    )
    expect(text()).not.includes(reminder.title)
    expect(dot()).equals(false)
  })
})

describe('a player added with a notice', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const notice: Notification = {
    ...invitation,
    id: 'event_player_add',
    requestId: 'request_player_add',
    type: 'playerAdd',
    title: 'Dave Roberts added Mookie B to Ridgeview Falcons',
    description: 'Mookie B was added to the roster of Ridgeview Falcons.',
    status: 'applied',
    canAct: false,
    canReject: true,
    rejectUntil: '2027-01-26T12:00:00Z'
  }

  it('says so when an accepted add could no longer be made', async function () {
    const waiting: Notification = {
      ...notice,
      status: 'pending',
      canAct: true,
      canReject: false,
      rejectUntil: null
    }
    const client = {
      notifications: async () => ({
        items: [waiting],
        hasPending: true,
        nextCursor: null
      }),
      decideRelationship: async (id: string) => ({ id, status: 'superseded' })
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await press(`Accept ${waiting.title}`)
    expect(text()).includes('That add could no longer be changed.')
  })

  for (const [action, status, words] of [
    ['Accept', 'declined', 'Somebody else already declined this.'],
    ['Reject', 'accepted', 'Somebody else already accepted this.']
  ])
    it(`says so when somebody else ${status} it first`, async function () {
      const waiting: Notification = {
        ...notice,
        status: 'pending',
        canAct: true,
        canReject: false,
        rejectUntil: null
      }
      const client = {
        notifications: async () => ({
          items: [waiting],
          hasPending: true,
          nextCursor: null
        }),
        decideRelationship: async (id: string) => ({ id, status })
      } as unknown as TeamStationClient
      await mount(
        <NotificationsScreen client={client} onOpen={() => undefined} />
      )
      await press(`${action} ${waiting.title}`)
      expect(text()).includes(words)
    })

  it('offers Reject without Accept, and Dismiss only while it is pending', async function () {
    const decided: string[] = []
    const dismissed: string[] = []
    const client = {
      notifications: async (options: { history?: boolean }) => ({
        items: [notice],
        hasPending: options.history !== true,
        nextCursor: null
      }),
      decideRelationship: async (id: string, action: string) => {
        decided.push(`${id} ${action}`)
        return { id, status: 'declined' }
      },
      dismissNotification: async (id: string) => {
        dismissed.push(id)
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    expect(text()).includes(notice.title)
    expect(text()).includes('You can reject this until')
    expect(
      document.querySelectorAll('[data-testid="notification-accept"]')
    ).length(0)
    byLabel(`Dismiss ${notice.title}`)
    await press(`Dismiss ${notice.title}`)
    expect(dismissed).deep.equals([notice.requestId])
    expect(text()).not.includes(notice.title)

    await press('History')
    expect(text()).includes(notice.title)
    expect(
      [...document.querySelectorAll('[aria-label]')].some(
        node => node.getAttribute('aria-label') === `Dismiss ${notice.title}`
      )
    ).equals(false)
    await press(`Reject ${notice.title}`)
    expect(decided).deep.equals([`${notice.requestId} decline`])
  })

  it('says when it was added once it can no longer be rejected', async function () {
    const settled: Notification = { ...notice, canReject: false }
    const client = {
      notifications: async () => ({
        items: [settled],
        hasPending: false,
        nextCursor: null
      })
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await press('History')
    expect(text()).includes('Added on')
    expect(
      [...document.querySelectorAll('[aria-label]')].some(
        node => node.getAttribute('aria-label') === `Reject ${notice.title}`
      )
    ).equals(false)
  })
})

describe("a player's side removing them", function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const removal: Notification = {
    ...invitation,
    id: 'evt_removed',
    requestId: 'evt_removed',
    type: 'playerAddRejected',
    title: 'A guardian removed Mookie B from Ridgeview Falcons',
    description: 'Mookie B is no longer on it.',
    status: 'accepted',
    canAct: false,
    canReject: false,
    rejectUntil: null
  }

  it('waits in Pending with nothing to accept, and leaves on Dismiss', async function () {
    const dismissed: string[] = []
    const client = {
      notifications: async () => ({
        items: [removal],
        hasPending: true,
        nextCursor: null
      }),
      dismissNotification: async (id: string) => {
        dismissed.push(id)
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    expect(text()).includes(removal.title)
    expect(text()).includes(removal.description)
    expect(text()).not.includes('Accept')
    await press(`Dismiss ${removal.title}`)
    expect(dismissed).deep.equals(['evt_removed'])
    expect(text()).not.includes(removal.title)
  })
})

describe('notifications a page at a time', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  type Mode = 'pending' | 'sent' | 'history'
  interface Query {
    history?: boolean
    sent?: boolean
    cursor?: string
  }
  const PAGE = 25
  const modeOf = ({ history, sent }: Query): Mode =>
    history === true ? 'history' : sent === true ? 'sent' : 'pending'
  const inbox = (mode: Mode, count: number): Notification[] =>
    Array.from({ length: count }, (_row, index) => ({
      ...invitation,
      id: `${mode}_event_${index}`,
      requestId: `${mode}_${index}`,
      title: `${mode} row ${index}.`,
      canAct: mode === 'pending',
      status: mode === 'history' ? ('accepted' as const) : invitation.status
    }))

  /** Each mode's rows, cut as the server cuts them. */
  function server(rows: Record<Mode, Notification[]>): {
    client: TeamStationClient
    reads: Query[]
  } {
    const reads: Query[] = []
    const client = {
      notifications: async (query: Query) => {
        reads.push(query)
        const start = query.cursor == null ? 0 : Number(query.cursor)
        const list = rows[modeOf(query)]
        const end = start + PAGE
        return {
          items: list.slice(start, end),
          hasPending: rows.pending.length > 0,
          nextCursor: end < list.length ? String(end) : null
        }
      },
      dismissNotification: async () => undefined,
      decideRelationship: async (id: string) => ({ id, status: 'accepted' })
    } as unknown as TeamStationClient
    return { client, reads }
  }

  const reached = async (): Promise<void> => {
    await act(async () => {
      reachEnd()
      await delay(20)
    })
    await pageStill()
  }

  for (const mode of ['pending', 'sent', 'history'] as const)
    it(`reads ${mode} by page, with no button, and comes back to what it held`, async function () {
      const rows = {
        pending: inbox('pending', 60),
        sent: inbox('sent', 60),
        history: inbox('history', 60)
      }
      const { client, reads } = server(rows)
      await mount(
        <NotificationsScreen client={client} onOpen={() => undefined} />
      )
      if (mode !== 'pending') await press(mode[0].toUpperCase() + mode.slice(1))
      expect(text()).includes(`${mode} row 24.`)
      expect(text()).not.includes(`${mode} row 25.`)
      expect(text()).not.includes('Load more')
      await reached()
      expect(text()).includes(`${mode} row 49.`)
      await reached()
      expect(text()).includes(`${mode} row 59.`)
      expect(
        reads.filter(query => modeOf(query) === mode).map(read => read.cursor)
      ).deep.equals([undefined, '25', '50'])
      // The other way and back: its pages are held, and all read again.
      await press(mode === 'sent' ? 'History' : 'Sent')
      reads.length = 0
      await press(mode[0].toUpperCase() + mode.slice(1))
      expect(text()).includes(`${mode} row 59.`)
      expect(reads.map(read => read.cursor)).deep.equals([
        undefined,
        '25',
        '50'
      ])
    })

  it('spaces its cards a gap apart, with nothing after the last', async function () {
    const { client } = server({
      pending: inbox('pending', 5),
      sent: [],
      history: []
    })
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    const rows = [
      ...document.querySelectorAll('[data-testid^="notification-row-"]')
    ]
    expect(rows).has.length(5)
    for (const row of rows) {
      const gap = row.nextElementSibling!
      expect(gap.getAttribute('data-testid')).equals('list-gap')
      expect(getComputedStyle(gap).height).equals('16px')
    }
    // The page ends at the last card: the list gives back the gap below it.
    const ends = [...document.querySelectorAll<HTMLElement>('div')].filter(
      node =>
        getComputedStyle(node).marginBottom === '-16px' &&
        node.contains(rows[0])
    )
    expect(ends).has.length(1)
    expect(ends[0].contains(rows[4])).equals(true)
  })

  it('keeps the rows shown in place when a later page brings a reminder', async function () {
    const reminderAt = (index: number): Notification => ({
      ...invitation,
      id: `reminder_event_${index}`,
      requestId: `reminder_${index}`,
      type: 'recordingUpload',
      title: `Upload recording ${index}.`,
      description: 'Home Plate on iPhone 13 Pro.',
      gameId: 'gam_00000000000000000001'
    })
    const pending = inbox('pending', 40)
    pending.splice(10, 0, reminderAt(10))
    pending.splice(30, 0, reminderAt(30))
    const { client } = server({ pending, sent: [], history: [] })
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    const order = (): string[] =>
      [...document.querySelectorAll('[data-testid^="notification-row-"]')].map(
        node =>
          node.getAttribute('data-testid')!.slice('notification-row-'.length)
      )
    const first = order()
    // The reminder on the first page comes first, as the list opens.
    expect(first[0]).equals('reminder_10')
    expect(first).has.length(PAGE)
    await reached()
    const both = order()
    expect(both.slice(0, PAGE)).deep.equals(first)
    // One read on later stays where the server has it.
    expect(both[30]).equals('reminder_30')
    expect(both).has.length(42)
  })

  it('puts a reminder a refresh brings at the top, with the others', async function () {
    const reminderAt = (index: number): Notification => ({
      ...invitation,
      id: `reminder_event_${index}`,
      requestId: `reminder_${index}`,
      type: 'recordingUpload',
      title: `Upload recording ${index}.`,
      description: 'Home Plate on iPhone 13 Pro.',
      gameId: 'gam_00000000000000000001'
    })
    const pending = inbox('pending', 40)
    pending.splice(10, 0, reminderAt(10))
    const { client, reads } = server({ pending, sent: [], history: [] })
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    const order = (): string[] =>
      [...document.querySelectorAll('[data-testid^="notification-row-"]')].map(
        node =>
          node.getAttribute('data-testid')!.slice('notification-row-'.length)
      )
    expect(order()[0]).equals('reminder_10')
    // A reminder arrives while Pending is open, above the first row shown
    // as the server has them, and the app comes back to the front.
    pending.splice(5, 0, reminderAt(5))
    reads.length = 0
    await act(async () => {
      notices.notifyNow()
      await delay(20)
    })
    // The held rows read again, from the first page.
    expect(reads[0]?.cursor).equals(undefined)
    const after = order()
    expect(after.slice(0, 2)).deep.equals(['reminder_5', 'reminder_10'])
    expect(after.slice(2, 5)).deep.equals([
      'pending_0',
      'pending_1',
      'pending_2'
    ])
  })

  it('says so when a mode has nothing in it', async function () {
    const { client } = server({ pending: [], sent: [], history: [] })
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    expect(text()).includes('No approvals are waiting for you.')
    await press('Sent')
    expect(text()).includes('No sent invitations are waiting for approval.')
    await press('History')
    expect(text()).includes('No resolved notifications yet.')
  })

  it('keeps one row for a request read on two pages, where it first came', async function () {
    const rows = inbox('pending', 2)
    let second = false
    const client = {
      notifications: async () => {
        if (second)
          return {
            items: [
              { ...rows[0], title: 'Read again.' },
              { ...rows[1], requestId: 'after', title: 'After.' }
            ],
            hasPending: true,
            nextCursor: null
          }
        second = true
        return { items: rows, hasPending: true, nextCursor: 'more' }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await reached()
    const page = text()
    expect(page).not.includes('pending row 0.')
    expect(page.indexOf('Read again.')).lessThan(page.indexOf('pending row 1.'))
    expect(page.indexOf('pending row 1.')).lessThan(page.indexOf('After.'))
  })

  it('leaves a row taken by a page that has more behind it, and reads on', async function () {
    const rows = {
      pending: inbox('pending', 40),
      sent: [],
      history: inbox('history', 1)
    }
    const { client, reads } = server(rows)
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    let decided = 0
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <NotificationsScreen
              client={client}
              onOpen={() => undefined}
              onDecided={() => {
                decided++
              }}
            />
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    reads.length = 0
    for (let index = 0; index < 16; index++) {
      const { title } = rows.pending[index]
      await press(`Accept ${title}`)
      expect(text()).not.includes(title)
    }
    expect(decided).equals(16)
    // Nine left of 25: fewer than fill a screen, so the next page came.
    expect(reads.map(read => read.cursor)).deep.equals(['25'])
    expect(text()).includes('pending row 39.')
  })

  it('tells a mounted row what is being dismissed and decided', async function () {
    const rows = inbox('pending', 3)
    const reminders = rows.map(row => ({
      ...row,
      type: 'recordingUpload',
      gameId: null
    }))
    const hold: { release?: () => void } = {}
    const client = {
      notifications: async () => ({
        items: [...reminders.slice(0, 2), rows[2]],
        hasPending: true,
        nextCursor: null
      }),
      dismissNotification: async () => {
        await new Promise<void>(resolve => {
          hold.release = resolve
        })
      },
      decideRelationship: async (id: string) => {
        await new Promise<void>(resolve => {
          hold.release = resolve
        })
        return { id, status: 'accepted' }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    const before = listProps().extraData
    const busyRows = (): number =>
      document.querySelectorAll('[aria-busy="true"]').length
    const dismissButtons = (): HTMLElement[] =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].filter(
        node => node.textContent === 'Dismiss'
      )
    await act(async () => {
      dismissButtons()[0].click()
      await delay(20)
    })
    expect(listProps().extraData).not.equals(before)
    // Its own row shows the spinner; the other waits for it.
    expect(busyRows()).equals(1)
    expect(dismissButtons()).has.length(1)
    expect(dismissButtons()[0].getAttribute('aria-disabled')).equals('true')
    await act(async () => {
      hold.release?.()
      await delay(20)
    })
    await pageStill()
    expect(busyRows()).equals(0)
    expect(dismissButtons()).has.length(1)
    expect(dismissButtons()[0].getAttribute('aria-disabled')).not.equals('true')
    await press(`Accept ${rows[2].title}`)
    expect(
      byLabel(`Reject ${rows[2].title}`).getAttribute('aria-disabled')
    ).equals('true')
    await act(async () => {
      hold.release?.()
      await delay(20)
    })
    await pageStill()
    expect(text()).not.includes(rows[2].title)
  })

  it('keeps the rows and shows Retry at the end when a later page fails', async function () {
    const rows = inbox('pending', 30)
    let fail = true
    const client = {
      notifications: async ({ cursor }: Query) => {
        if (cursor == null)
          return {
            items: rows.slice(0, 25),
            hasPending: true,
            nextCursor: '25'
          }
        if (fail) throw new Error('The inbox went away')
        return {
          items: rows.slice(25),
          hasPending: true,
          nextCursor: null
        }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await reached()
    expect(text()).includes('Could not load more')
    expect(text()).includes('pending row 24.')
    expect(text()).not.includes('The inbox went away')
    fail = false
    await press('Retry')
    expect(text()).includes('pending row 29.')
    // Retry fades out in its place.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(text()).not.includes('Could not load more')
  })

  it('keeps the rows and says why when reading them again fails', async function () {
    const rows = inbox('pending', 2)
    let fail = false
    const client = {
      notifications: async () => {
        if (fail) throw new Error('The inbox went away')
        return { items: rows, hasPending: true, nextCursor: null }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    fail = true
    await act(async () => {
      notices.notifyNow()
      await delay(20)
    })
    expect(text()).includes('The inbox went away')
    expect(text()).includes('pending row 1.')
    fail = false
    await press('Retry notifications')
    expect(text()).not.includes('The inbox went away')
    expect(text()).includes('pending row 1.')
  })

  it('draws a removal and a rejectable add read on a later page, each decided on its card', async function () {
    const removal: Notification = {
      ...invitation,
      id: 'evt_paged_removed',
      requestId: 'evt_paged_removed',
      type: 'playerAddRejected',
      title: 'A guardian removed Mookie B from Ridgeview Falcons.',
      description: 'Mookie B is no longer on it.',
      status: 'accepted',
      canAct: false,
      canReject: false,
      rejectUntil: null
    }
    const added: Notification = {
      ...invitation,
      id: 'evt_paged_add',
      requestId: 'request_paged_add',
      type: 'playerAdd',
      title: 'Dave Roberts added Mookie B to Ridgeview Falcons.',
      description: 'Mookie B was added to the roster of Ridgeview Falcons.',
      status: 'applied',
      canAct: false,
      canReject: true,
      rejectUntil: '2027-01-26T12:00:00Z'
    }
    const rows = {
      pending: [...inbox('pending', PAGE), removal, added],
      sent: [],
      history: [...inbox('history', PAGE), added]
    }
    const { client } = server(rows)
    const dismissed: string[] = []
    const decided: string[] = []
    client.dismissNotification = async (id: string) => {
      dismissed.push(id)
    }
    client.decideRelationship = async (id: string, action: string) => {
      decided.push(`${id} ${action}`)
      return { id, status: 'declined' }
    }
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    expect(text()).not.includes(removal.title)
    await reached()
    expect(text()).includes(removal.description)
    expect(text()).includes('You can reject this until')
    await press(`Dismiss ${removal.title}`)
    expect(text()).not.includes(removal.title)
    await press(`Dismiss ${added.title}`)
    expect(text()).not.includes(added.title)
    expect(dismissed).deep.equals([removal.requestId, added.requestId])

    await press('History')
    await reached()
    expect(text()).includes(added.title)
    expect(
      [...document.querySelectorAll('[aria-label]')].some(
        node => node.getAttribute('aria-label') === `Dismiss ${added.title}`
      )
    ).equals(false)
    await press(`Reject ${added.title}`)
    expect(decided).deep.equals([`${added.requestId} decline`])
  })

  it('forgets every mode once the server refuses a page', async function () {
    const rows = {
      pending: inbox('pending', 30),
      sent: inbox('sent', 2),
      history: []
    }
    const { client } = server(rows)
    const read = client.notifications.bind(client)
    let refuse = false
    client.notifications = async query => {
      if (refuse) throw new HttpError('forbidden', 'You were signed out')
      return await read(query)
    }
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await press('Sent')
    expect(text()).includes('sent row 1.')
    await press('Pending')
    refuse = true
    await reached()
    expect(text()).includes('You were signed out')
    expect(text()).not.includes('pending row')
    expect(text()).not.includes('No approvals are waiting')
    await press('Sent')
    await act(async () => {
      await delay(20)
    })
    expect(text()).not.includes('sent row')
    refuse = false
    await press('Retry notifications')
    expect(text()).includes('sent row 1.')
    expect(text()).not.includes('You were signed out')
  })
})

describe('umpire notices', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const notice = (
    type: string,
    title: string,
    description: string
  ): Notification => ({
    ...invitation,
    id: `evt_${type}`,
    requestId: `evt_${type}`,
    type,
    title,
    description,
    status: 'accepted',
    canAct: false,
    canReject: false,
    rejectUntil: null,
    leagueId: 'lea_demo',
    gameId: 'gam_00000000000000000001'
  })
  const digest = notice(
    'umpireMissingSlots',
    '2 games still need umpires',
    [
      'Demo Hawks vs Demo Eagles · Mar 2, 4:00 pm · Fall Minors · Field 1 — Plate (1 day out)',
      'Demo Owls vs Demo Jays · Mar 2, 6:00 pm · Fall Minors · Field 2 — Plate and Base (1 day out)'
    ].join('\n')
  )
  const signUp = notice(
    'umpireSignUp',
    'Jordan Ray signed up as Plate for Demo Hawks vs Demo Eagles, Mar 2 4:00 pm',
    ''
  )
  const withdrawal = notice(
    'umpireWithdraw',
    'Jordan Ray withdrew from Plate for Demo Hawks vs Demo Eagles, Mar 2 4:00 pm',
    ''
  )

  it('keeps the digest in Pending with its games, opens it on a tap, and Dismiss settles it', async function () {
    const dismissed: string[] = []
    const viewed: string[] = []
    const opened: Notification[] = []
    const client = {
      notifications: async () => ({
        items: [digest],
        hasPending: true,
        nextCursor: null
      }),
      viewNotification: async (id: string) => {
        viewed.push(id)
      },
      dismissNotification: async (id: string) => {
        dismissed.push(id)
      }
    } as unknown as TeamStationClient
    let dots = 0
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={() => {
          throw new Error('an umpire notice has no detail')
        }}
        onOpenTarget={item => {
          opened.push(item)
        }}
        onDismissed={() => {
          dots++
        }}
      />
    )
    expect(text()).includes(digest.title)
    for (const line of digest.description.split('\n'))
      expect(text()).includes(line)
    expect(text()).includes('Missing umpires')
    await press(digest.title)
    expect(opened).deep.equals([digest])
    expect(viewed).deep.equals(['evt_umpireMissingSlots'])
    await press(`Dismiss ${digest.title}`)
    expect(dismissed).deep.equals(['evt_umpireMissingSlots'])
    expect(dots).equals(1)
    expect(text()).not.includes(digest.title)
  })

  it('lists sign-ups and withdrawals in History, each opening the schedule on its game', async function () {
    const opened: string[] = []
    const client = {
      notifications: async ({ history }: { history?: boolean }) => ({
        items: history === true ? [signUp, withdrawal, digest] : [],
        hasPending: false,
        nextCursor: null
      }),
      viewNotification: async () => undefined
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen
        client={client}
        onOpen={() => {
          throw new Error('an umpire notice has no detail')
        }}
        onOpenTarget={item => {
          opened.push(item.type)
        }}
      />
    )
    await press('History')
    expect(text()).includes(signUp.title)
    expect(text()).includes('Umpire signed up')
    expect(text()).includes(withdrawal.title)
    expect(text()).includes('Umpire withdrew')
    // A sign-up's title says it all: no empty line under it.
    const row = document.querySelector(
      '[data-testid="notification-row-evt_umpireSignUp"]'
    )!
    expect(
      [...row.querySelectorAll('[dir="auto"]')].filter(
        node => node.textContent === ''
      )
    ).length(0)
    // A digest read in History is a row like the others, with no Dismiss.
    expect(text()).includes('Missing umpires')
    expect(text()).not.includes('Dismiss')
    await press(signUp.title)
    await press(withdrawal.title)
    await press(digest.title)
    expect(opened).deep.equals([
      'umpireSignUp',
      'umpireWithdraw',
      'umpireMissingSlots'
    ])
  })

  it('opens the league’s umpire schedule on the notice’s game, in the app', async function () {
    globalThis.fetch = async input => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const path = url.split('?')[0]
      const data = path.endsWith('/auth/me')
        ? { id: userIdOfGumbo(106), displayName: 'Tim Raines', isAdmin: false }
        : path.endsWith('/me/roles')
          ? { teams: {}, guardianOf: [] }
          : path.endsWith('/me/notifications/summary')
            ? { hasPending: true }
            : path.endsWith('/me/notifications')
              ? { items: [digest], hasPending: true, nextCursor: null }
              : {}
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    showRoute(parseRoute('/notifications', ''), true)
    await mount(<App />)
    await act(async () => {
      await delay(50)
    })
    await press(digest.title)
    expect(window.location.pathname).equals('/umpires/lea_demo')
    expect(
      Object.fromEntries(new URLSearchParams(window.location.search))
    ).includes({ view: 'league', game: 'gam_00000000000000000001' })
  })
})

describe('inbox reload after an approval read', function () {
  confirmedChatAgeHooks()

  it('reloads the list and the detail only after the approval revision advances', async () => {
    const item: Notification = {
      id: 'event_demo_game',
      requestId: 'request_demo_game',
      type: 'game',
      title: 'Demo Hawks at Demo Owls',
      description: 'Saturday at the demo field.',
      sentAt: '2026-10-06T12:00:00Z',
      expiresAt: '2026-10-20T12:00:00Z',
      status: 'pending',
      canAct: false,
      canWithdraw: false,
      canResend: false,
      viewed: true
    }
    let inbox = 0
    let detailReads = 0
    const client = {
      notifications: async () => {
        inbox += 1
        return { items: [item], hasPending: false, nextCursor: null }
      },
      notification: async () => {
        detailReads += 1
        return item
      },
      viewNotification: async () => undefined
    } as unknown as TeamStationClient
    let state = {
      ...EMPTY_APPROVAL_STATE,
      dismissed: new Set<string>()
    }
    const listeners = new Set<() => void>()
    const controller = {
      snapshot: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    } as unknown as DeviceApprovals
    const publish = (revision: number): void => {
      state = { ...state, revision }
      for (const listener of listeners) listener()
    }

    await mount(
      <DeviceApprovalContext.Provider value={controller}>
        <NotificationsScreen client={client} onOpen={() => undefined} />
      </DeviceApprovalContext.Provider>
    )
    const listed = inbox
    expect(listed).to.be.greaterThan(0)
    await act(async () => {
      await delay(40)
    })
    expect(inbox).equals(listed)
    await act(async () => {
      publish(1)
      await delay(30)
    })
    expect(inbox).to.be.greaterThan(listed)

    await act(async () => {
      root?.unmount()
    })
    root = undefined
    state = { ...EMPTY_APPROVAL_STATE, dismissed: new Set<string>() }
    await mount(
      <DeviceApprovalContext.Provider value={controller}>
        <NotificationDetailScreen
          client={client}
          id={item.id}
          onChanged={() => undefined}
        />
      </DeviceApprovalContext.Provider>
    )
    const opened = detailReads
    expect(opened).to.be.greaterThan(0)
    await act(async () => {
      await delay(40)
    })
    expect(detailReads).equals(opened)
    await act(async () => {
      publish(1)
      await delay(30)
    })
    expect(detailReads).to.be.greaterThan(opened)
  })
})

describe('motion on the Notifications list', function () {
  confirmedChatAgeHooks()

  type Mode = 'pending' | 'sent' | 'history'
  const row = (
    key: string,
    more: Partial<Notification> = {}
  ): Notification => ({
    ...invitation,
    id: `event_${key}`,
    requestId: key,
    title: `Title ${key}.`,
    ...more
  })
  const reminder = (key: string): Notification =>
    row(key, { type: 'recordingUpload' })
  const rows = (name: string, count: number, from = 0): Notification[] =>
    Array.from({ length: count }, (_row, at) => row(`${name}_${from + at}`))

  /** An inbox whose answers a test changes, holds and refuses. */
  class Inbox {
    rows: Record<Mode, Notification[]> = { pending: [], sent: [], history: [] }
    page = 25
    reads = 0
    dismissed: string[] = []
    refusal: Error | undefined
    private gate: Promise<void> | undefined
    private open: () => void = () => undefined

    hold(): void {
      this.gate = new Promise(resolve => {
        this.open = resolve
      })
    }

    async release(): Promise<void> {
      this.gate = undefined
      await act(async () => {
        this.open()
        await delay(20)
      })
    }

    client = {
      notifications: async (query: {
        history?: boolean
        sent?: boolean
        cursor?: string
      }) => {
        this.reads++
        await this.gate
        if (this.refusal != null) throw this.refusal
        const mode =
          query.history === true
            ? 'history'
            : query.sent === true
              ? 'sent'
              : 'pending'
        const start = Number(query.cursor ?? 0)
        const end = start + this.page
        return {
          items: this.rows[mode].slice(start, end),
          hasPending: false,
          nextCursor: end < this.rows[mode].length ? String(end) : null
        }
      },
      dismissNotification: async (id: string) => {
        this.dismissed.push(id)
        await this.gate
        if (this.refusal != null) throw this.refusal
        this.rows.pending = this.rows.pending.filter(
          one => one.requestId !== id
        )
      },
      decideRelationship: async (id: string) => {
        await this.gate
        if (this.refusal != null) throw this.refusal
        return { id, status: 'accepted' }
      }
    } as unknown as TeamStationClient
  }

  const screen = (inbox: Inbox): React.ReactElement => (
    <NotificationsScreen client={inbox.client} onOpen={() => undefined} />
  )
  const card = (key: string): HTMLElement | null =>
    drawn(`notification-row-${key}`)
  /** Every `Expanding` around `node`, up to its `EasingRow`. */
  function expandings(node: Element): number {
    const at = Object.keys(node).find(key => key.startsWith('__reactFiber'))!
    let fiber = (node as unknown as Record<string, any>)[at]
    let count = 0
    while (fiber != null && fiber.type !== EasingRow) {
      if (fiber.type === Expanding) count++
      fiber = fiber.return
    }
    return count
  }
  const cards = (): string[] =>
    [...document.querySelectorAll('[data-testid^="notification-row-"]')].map(
      node =>
        node.getAttribute('data-testid')!.slice('notification-row-'.length)
    )
  const gaps = (): Element[] => [
    ...document.querySelectorAll('[data-testid="list-gap"]')
  ]
  /** What the list holds, as `InboxRow`s. */
  const held = (): Array<{ key: string; appear: boolean; open: boolean }> => [
    ...(listProps() as unknown as PagedListProps<any>).data
  ]
  async function end(): Promise<void> {
    await act(async () => {
      reachEnd()
      await delay(20)
    })
  }
  it('says its title once, as a heading, and hands it to the header', async function () {
    const inbox = new Inbox()
    let header: React.ReactNode
    await mount(
      <HeaderSlotProvider
        headerHeight={48}
        onHandoff={node => {
          header = node ?? header
        }}
      >
        {screen(inbox)}
      </HeaderSlotProvider>
    )
    const titles = [...document.querySelectorAll('[role="heading"]')]
    expect(titles.map(node => node.textContent)).deep.equals(['Notifications'])
    expect(text().split('Notifications')).has.length(2)
    expect(React.isValidElement(header)).equals(true)
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    await mount(<>{header}</>)
    expect(text()).equals('Notifications')
  })

  /** The page's scroller, which jsdom gives no size and no place. */
  const scroller = (): HTMLElement => {
    let at = document.querySelector<HTMLElement>('[role="heading"]')
    while (at != null && !/auto|scroll/.test(getComputedStyle(at).overflowY))
      at = at.parentElement
    return at!
  }
  /** The last part of the page, which holds the list. */
  const listPart = (): HTMLElement => {
    let at = document.querySelector<HTMLElement>('[role="heading"]')!
    while (!at.contains(button('History'))) at = at.parentElement!
    return at.lastElementChild as HTMLElement
  }

  /** Tells what listens for the size of the part around `node`, if anything does. */
  const sized = (node: Element, height: number): void => {
    let at: Element | null = node
    while (at != null && (at as any).__reactLayoutHandler == null)
      at = at.parentElement
    if (at != null) layOut(at, 361, height)
  }

  it('hands its title back when the page moves with no scroll to say so', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 3)
    const Shell = (): React.ReactElement => {
      const [header, setHeader] = React.useState<React.ReactNode>(null)
      return (
        <>
          {header}
          <HeaderSlotProvider headerHeight={100} onHandoff={setHeader}>
            {screen(inbox)}
          </HeaderSlotProvider>
        </>
      )
    }
    await mount(<Shell />)
    const copy = (): number => Number(getComputedStyle(drawnCopy()).opacity)
    const drawnCopy = (): Element => document.querySelector('#headerHandoff')!
    const title = document.querySelector('[role="heading"]')!
    let top = 120
    Object.assign(title.parentElement!, {
      getBoundingClientRect: () => ({ top, height: 30, bottom: top + 30 })
    })
    expect(copy()).equals(0)
    top = 20
    act(() => {
      scroller().dispatchEvent(new window.Event('scroll'))
    })
    await pageStill()
    expect(copy()).equals(1)
    // The page got shorter and stands at its top: a phone sends no scroll.
    top = 120
    sized(title, 400)
    await pageStill()
    expect(copy()).equals(0)
  })

  it('stays as high as it was while a list is swapped for another', async function () {
    const inbox = new Inbox()
    inbox.rows = { pending: rows('p', 3), sent: [], history: rows('h', 3) }
    await mount(screen(inbox))
    const least = (): string => getComputedStyle(listPart()).minHeight
    const was = listPart()
    sized(listPart(), 900)
    inbox.hold()
    await tap('History')
    expect(least(), 'as the old list leaves').equals('900px')
    await pageStill()
    expect(text()).includes('Loading…')
    sized(drawn('notifications-shown')!, 20)
    await wait(300)
    expect(least(), 'while the new one loads').equals('900px')
    await inbox.release()
    await pageStill()
    expect(cards()).deep.equals(['h_0', 'h_1', 'h_2'])
    expect(listPart()).equals(was)
    expect(least(), 'until the new one has laid out').equals('900px')
    sized(drawn('notifications-shown')!, 1200)
    await wait(300)
    expect(['0px', 'auto', ''], 'then no longer').includes(least())
  })

  it('eases the pressed pill and the one left to their new colours, both pressable, exposed and in place', async function () {
    const inbox = new Inbox()
    await mount(screen(inbox))
    const pills = ['Pending', 'Sent', 'History'].map(button)
    const [pending, sent, history] = pills
    const fill = (node: Element): string =>
      getComputedStyle(node).backgroundColor
    const [selected, other] = [fill(pending), fill(history)]
    expect(selected).not.equals(other)
    history.focus()
    const seen = new Set<string>()
    // Whatever is wrong with a pill in any frame drawn.
    const wrong = new Set<string>()
    const watch = new window.MutationObserver(() => {
      seen.add(fill(history))
      if (pills.some(leaving)) wrong.add('hidden from a screen reader')
      if (pills.some(node => getComputedStyle(node).pointerEvents === 'none'))
        wrong.add('deaf to a press')
      if (fill(sent) !== other) wrong.add('Sent changes colour')
    })
    watch.observe(document.body, { attributes: true, subtree: true })
    await tap('History')
    await pageStill()
    watch.disconnect()
    expect([...wrong]).deep.equals([])
    seen.delete(selected)
    seen.delete(other)
    expect(seen.size, 'colours on the way').above(0)
    expect(pills.map(fill)).deep.equals([other, other, selected])
    expect(['Pending', 'Sent', 'History'].map(button)).deep.equals(pills)
    expect(document.activeElement).equals(history)
  })

  it('takes a press on a pill that is still easing', async function () {
    const inbox = new Inbox()
    inbox.rows = { pending: rows('p', 1), sent: [], history: rows('h', 1) }
    await mount(screen(inbox))
    const [pending, history] = ['Pending', 'History'].map(button)
    const fills = [pending, history].map(
      node => getComputedStyle(node).backgroundColor
    )
    await tap('History')
    await tap('Pending')
    await pageStill()
    expect(cards()).deep.equals(['p_0'])
    expect(
      [pending, history].map(node => getComputedStyle(node).backgroundColor)
    ).deep.equals(fills)
  })

  it('takes no press on a card of a list that fades out, or of a page under another', async function () {
    const inbox = new Inbox()
    inbox.rows = { pending: rows('p', 1), sent: [], history: [] }
    const under = (covered: boolean): React.ReactElement => (
      <View style={covered && { pointerEvents: 'none' }}>{screen(inbox)}</View>
    )
    await mount(under(true))
    const takes = (): boolean =>
      getComputedStyle(card('p_0')!).pointerEvents !== 'none'
    expect(takes(), 'under another page').equals(false)
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    await mount(under(false))
    expect(takes(), 'at rest').equals(true)
    await tap('History')
    expect(leaving(card('p_0')!)).equals(true)
    expect(takes(), 'fading out').equals(false)
  })

  it('fades the old list out, then Loading…, then the whole first page in', async function () {
    const inbox = new Inbox()
    inbox.rows = { pending: rows('p', 2), sent: [], history: rows('h', 2) }
    await mount(screen(inbox))
    inbox.hold()
    await tap('History')
    expect(leaving(card('p_0')!)).equals(true)
    expect(text()).not.includes('Loading…')
    await pageStill()
    expect(card('p_0')).equals(null)
    expect(text()).includes('Loading…')
    await inbox.release()
    // Its line is on its way out, and no card shows with it.
    expect(text()).includes('Loading…')
    expect(cards()).deep.equals([])
    await pageStill()
    expect(text()).not.includes('Loading…')
    expect(cards()).deep.equals(['h_0', 'h_1'])
    // A first page comes whole: none of its cards grows in.
    expect(held().some(one => one.appear)).equals(false)
    await press('Pending')
    expect(held().some(one => one.appear)).equals(false)
  })

  it('grows the error open, holds it until a Retry answers, and collapses it', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 1)
    await mount(screen(inbox))
    inbox.refusal = new Error('The inbox went away')
    await refresh()
    expect(moving('notifications-error')).equals(true)
    // A refresh that fails keeps the cards.
    expect(cards()).deep.equals(['p_0'])
    await pageStill()
    expect(moving('notifications-error')).equals(false)
    inbox.refusal = undefined
    inbox.hold()
    await press('Retry notifications')
    expect(text()).includes('The inbox went away')
    await inbox.release()
    expect(moving('notifications-error')).equals(true)
    expect(text()).includes('The inbox went away')
    await pageStill()
    expect(drawn('notifications-error')).equals(null)
    expect(cards()).deep.equals(['p_0'])
  })

  it('eases an open error from one failure’s words to another’s', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [reminder('r')]
    await mount(screen(inbox))
    inbox.refusal = new Error('The inbox went away')
    await refresh()
    layOut(drawn('error-words')!.firstElementChild!, 300, 20)
    await pageStill()
    const retry = button('Retry notifications')
    inbox.refusal = new Error('Somebody else dismissed it a moment ago')
    await tap('Dismiss')
    expect(moving('notifications-error')).equals(false)
    await wordsChange(
      'The inbox went away',
      'Somebody else dismissed it a moment ago'
    )
    expect(button('Retry notifications')).equals(retry)
  })

  it('keeps a refusal open while the next answer is out, and closes it with one that is taken', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p'), reminder('r')]
    await mount(screen(inbox))
    for (const label of ['Accept Title p.', 'Dismiss']) {
      inbox.refusal = new Error('The request is busy')
      await press(label)
      layOut(drawn('error-words')!.firstElementChild!, 300, 20)
      inbox.hold()
      await tap(label)
      expect(moving('notifications-error'), label).equals(false)
      inbox.refusal = new Error('Not now')
      await inbox.release()
      expect(moving('notifications-error'), label).equals(false)
      await wordsChange('The request is busy', 'Not now')
      inbox.refusal = undefined
      inbox.hold()
      await tap(label)
      expect(moving('notifications-error'), label).equals(false)
      await inbox.release()
      expect(moving('notifications-error'), label).equals(true)
      await pageStill()
      expect(drawn('notifications-error'), label).equals(null)
    }
    expect(cards()).deep.equals([])
  })

  for (const [first, second] of [
    ['Accept Title p.', 'Dismiss'],
    ['Dismiss', 'Accept Title p.']
  ])
    for (const words of ['Not now', 'The request is busy'])
      it(`keeps “${words}”, refused to ${first} while ${second} is out, when that one is taken`, async function () {
        const inbox = new Inbox()
        inbox.rows.pending = [row('p'), reminder('r')]
        await mount(screen(inbox))
        /** The answer each action waits for, by the button that asked. */
        const answers = new Map<string, (refusal?: Error) => void>()
        const asked = async (label: string): Promise<void> => {
          await new Promise<void>((resolve, reject) => {
            answers.set(label, refusal => {
              if (refusal == null) resolve()
              else reject(refusal)
            })
          })
        }
        Object.assign(inbox.client, {
          dismissNotification: async () => {
            await asked('Dismiss')
          },
          decideRelationship: async (id: string) => {
            await asked('Accept Title p.')
            return { id, status: 'accepted' }
          }
        })
        const answered = async (
          label: string,
          refusal?: Error
        ): Promise<void> => {
          await act(async () => {
            answers.get(label)!(refusal)
            await delay(20)
          })
        }
        // An error is open as both are pressed.
        await tap(first)
        await answered(first, new Error('The request is busy'))
        await pageStill()
        await tap(second)
        await tap(first)
        await answered(first, new Error(words))
        await pageStill()
        await answered(second)
        expect(moving('notifications-error')).equals(false)
        await pageStill()
        expect(cards()).has.length(1)
        expect(drawn('error-words')?.textContent).equals(words)
        // The bell says one was taken, and the list is read again.
        const reads = inbox.reads
        inbox.rows.pending = inbox.rows.pending.filter(
          one => one.requestId === cards()[0]
        )
        await refresh()
        expect(inbox.reads).above(reads)
        expect(moving('notifications-error')).equals(false)
        await pageStill()
        expect(cards()).has.length(1)
        expect(drawn('error-words')?.textContent).equals(words)
        // Taken in its turn, it closes its own.
        await tap(first)
        await answered(first)
        expect(moving('notifications-error')).equals(true)
        await pageStill()
        expect(drawn('notifications-error')).equals(null)
        expect(cards()).deep.equals([])
      })

  /** An open refusal to accept the one card there is. */
  async function refused(
    inbox: Inbox,
    element: React.ReactElement = screen(inbox)
  ): Promise<void> {
    inbox.rows.pending = [row('p')]
    await mount(element)
    inbox.refusal = new Error('The request is busy')
    await press('Accept Title p.')
    inbox.refusal = undefined
    expect(drawn('error-words')?.textContent).equals('The request is busy')
  }

  it('keeps a refusal that opened while the list was being read', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p')]
    let answer: () => void = () => undefined
    inbox.client.decideRelationship = async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      throw new Error('The request is busy')
    }
    await mount(screen(inbox))
    await tap('Accept Title p.')
    inbox.hold()
    await refresh()
    await act(async () => {
      answer()
      await delay(20)
    })
    await pageStill()
    await inbox.release()
    await pageStill()
    expect(drawn('error-words')?.textContent).equals('The request is busy')
  })

  it('closes a refused read’s error with the next good read, whoever asked for it', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p')]
    await mount(screen(inbox))
    for (const refusal of [
      new Error('The inbox went away'),
      new HttpError('forbidden', 'You were signed out')
    ]) {
      inbox.refusal = refusal
      await refresh()
      await pageStill()
      expect(drawn('error-words')?.textContent).equals(refusal.message)
      inbox.refusal = undefined
      await refresh()
      await pageStill()
      expect(drawn('notifications-error'), refusal.message).equals(null)
      expect(cards()).deep.equals(['p'])
    }
  })

  it('keeps a refusal over a failed read’s error when the next read is good', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p')]
    await mount(screen(inbox))
    inbox.refusal = new Error('The inbox went away')
    await refresh()
    inbox.refusal = new Error('The request is busy')
    await press('Accept Title p.')
    inbox.refusal = undefined
    await refresh()
    await pageStill()
    expect(drawn('error-words')?.textContent).equals('The request is busy')
  })

  it('closes a refusal once Retry has read the list, not before', async function () {
    const inbox = new Inbox()
    await refused(inbox)
    inbox.hold()
    await press('Retry notifications')
    expect(drawn('error-words')?.textContent).equals('The request is busy')
    await inbox.release()
    await pageStill()
    expect(drawn('notifications-error')).equals(null)
    expect(cards()).deep.equals(['p'])
  })

  it('closes a refusal on a change of list', async function () {
    const inbox = new Inbox()
    inbox.rows.sent = [row('s')]
    await refused(inbox)
    await press('Sent')
    expect(drawn('notifications-error')).equals(null)
    await press('Pending')
    expect(drawn('notifications-error')).equals(null)
    expect(cards()).deep.equals(['p'])
  })

  it('closes a refusal when the reader comes back to the screen', async function () {
    const inbox = new Inbox()
    let show: (shown: boolean) => void = () => undefined
    function Scene(): React.ReactElement {
      const [shown, setShown] = React.useState(true)
      show = setShown
      return (
        <SceneShownProvider value={shown}>{screen(inbox)}</SceneShownProvider>
      )
    }
    await refused(inbox, <Scene />)
    for (const shown of [false, true]) {
      expect(drawn('error-words')?.textContent).equals('The request is busy')
      await act(async () => {
        show(shown)
        await delay(20)
      })
    }
    await pageStill()
    expect(drawn('notifications-error')).equals(null)
  })

  it('says why the last card went and that none is left, both before Retry', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p')]
    inbox.client.decideRelationship = async id => ({ id, status: 'declined' })
    await mount(screen(inbox))
    const list = drawn('notifications-shown')
    const both = (): void => {
      expect(drawn('error-words')?.textContent).equals(
        'Somebody else already declined this.'
      )
      expect(drawn('notifications-none')?.textContent).equals(
        'No approvals are waiting for you.'
      )
    }
    await tap('Accept Title p.')
    // The card collapses as any other does: the list is not swapped.
    expect(cards()).deep.equals(['p'])
    expect(expandings(card('p')!)).equals(1)
    expect(leaving(card('p')!)).equals(false)
    expect(moving('notifications-none')).equals(true)
    expect(moving('notifications-error')).equals(true)
    both()
    await pageStill()
    expect(cards()).deep.equals([])
    both()
    inbox.rows.pending = []
    await refresh()
    await pageStill()
    both()
    expect(drawn('notifications-shown')).equals(list)
    await press('Retry notifications')
    expect(drawn('notifications-error')).equals(null)
    expect(drawn('notifications-none')).not.equals(null)
    expect(drawn('notifications-shown')).equals(list)
  })

  it('says that none is left when a refresh takes a refused card, the last', async function () {
    const inbox = new Inbox()
    await refused(inbox)
    inbox.rows.pending = []
    await refresh()
    expect(leaving(card('p')!)).equals(false)
    expect(moving('notifications-none')).equals(true)
    await pageStill()
    expect(cards()).deep.equals([])
    expect(drawn('error-words')?.textContent).equals('The request is busy')
    expect(drawn('notifications-none')).not.equals(null)
  })

  it('does not say a list is empty that could not be read, whatever else was refused', async function () {
    for (const refusal of [
      new Error('The inbox went away'),
      new HttpError('forbidden', 'You were signed out')
    ]) {
      const inbox = new Inbox()
      inbox.rows.pending = [row('p')]
      let answer: () => void = () => undefined
      inbox.client.decideRelationship = async id => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return { id, status: 'declined' }
      }
      await mount(screen(inbox))
      await tap('Accept Title p.')
      // The list cannot be read while the answer is out.
      inbox.refusal = refusal
      await refresh()
      await act(async () => {
        answer()
        await delay(20)
      })
      await pageStill()
      expect(cards(), refusal.message).deep.equals([])
      expect(drawn('error-words')?.textContent, refusal.message).equals(
        'Somebody else already declined this.'
      )
      expect(drawn('notifications-none'), refusal.message).equals(null)
      // Read again, and empty: now it is known to be.
      inbox.refusal = undefined
      inbox.rows.pending = []
      await refresh()
      await pageStill()
      expect(drawn('notifications-none'), refusal.message).not.equals(null)
      await act(async () => root?.unmount())
      document.body.replaceChildren()
    }
  })

  it('shows a first read that failed alone, with no word of an empty list', async function () {
    const inbox = new Inbox()
    inbox.refusal = new Error('The inbox went away')
    await mount(screen(inbox))
    expect(drawn('error-words')?.textContent).equals('The inbox went away')
    expect(drawn('notifications-none')).equals(null)
    // The first page then comes whole: none of its cards grows in.
    inbox.refusal = undefined
    inbox.rows.pending = rows('p', 2)
    await tap('Retry notifications')
    expect(cards()).deep.equals([])
    await pageStill()
    expect(held().some(one => one.appear)).equals(false)
    expect(drawn('notifications-error')).equals(null)
    expect(cards()).deep.equals(['p_0', 'p_1'])
  })

  it('closes an error on an ease in and out, fading from the first frame', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p')]
    await mount(screen(inbox))
    inbox.refusal = new Error('The request is busy')
    await press('Accept Title p.')
    const error = drawn('notifications-error')!
    layOut(error.firstElementChild!, 300, 100)
    inbox.refusal = undefined
    const seen: Array<{ height: number; opacity: number }> = []
    const watch = new window.MutationObserver(() => {
      const [height, opacity] = [error.style.height, error.style.opacity]
      if (height.endsWith('px'))
        seen.push({ height: parseFloat(height), opacity: Number(opacity) })
    })
    watch.observe(error, { attributes: true })
    await press('Accept Title p.')
    watch.disconnect()
    const midway = seen.filter(({ opacity }) => opacity > 0.01 && opacity < 1)
    expect(midway.length, 'frames on the way').above(0)
    // An ease out alone would leave its height no larger a share than its
    // opacity, and cut Retry off while it still shows.
    for (const { height, opacity } of midway)
      expect(height, `at opacity ${opacity}`).above(opacity * 100)
  })

  it('collapses a dismissed card with its gap, its pressed pill at its width, and takes no second press', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [reminder('a'), reminder('b'), reminder('c')]
    await mount(screen(inbox))
    expect(gaps()).has.length(3)
    const pill = (): HTMLElement =>
      [...card('b')!.querySelectorAll<HTMLElement>('[role="button"]')].at(-1)!
    const width = (): string =>
      pill().parentElement!.style.getPropertyValue('min-width')
    layOut(pill().parentElement!, 91, 36)
    expect(width()).equals('')
    inbox.hold()
    await act(async () => {
      pill().click()
      await delay(20)
    })
    expect(pill().getAttribute('aria-busy')).equals('true')
    expect(width()).equals('91px')
    await inbox.release()
    // Kept in its place while it collapses, as it last was.
    expect(cards()).deep.equals(['a', 'b', 'c'])
    expect(expandings(card('b')!)).equals(1)
    expect(getComputedStyle(card('b')!).pointerEvents).equals('none')
    expect(pill().getAttribute('aria-busy')).equals('true')
    expect(width()).equals('91px')
    await act(async () => {
      pill().click()
      await delay(5)
    })
    expect(inbox.dismissed).deep.equals(['b'])
    await pageStill()
    expect(cards()).deep.equals(['a', 'c'])
    expect(gaps()).has.length(2)
    // Those that stay are plain, before and after the list lets it go.
    await wait(ENTER_MS + STALL_MS)
    expect(held().map(one => one.key)).deep.equals(['a', 'c'])
    expect(cards().map(key => expandings(card(key)!))).deep.equals([0, 0])
  })

  it('dismisses a card once, though it stays drawn while it leaves', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('b'), row('a', { type: 'playerAddRejected' })]
    await mount(screen(inbox))
    // Taken away elsewhere: its Dismiss is no spinner, and does nothing.
    inbox.rows.pending = [inbox.rows.pending[0]]
    await refresh()
    expect(cards()).deep.equals(['b', 'a'])
    await tap('Dismiss Title a.')
    expect(inbox.dismissed).deep.equals([])
    await pageStill()
    expect(cards()).deep.equals(['b'])
  })

  it('keeps Reject where it was while Accept is out', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 1)
    await mount(screen(inbox))
    const accept = button('Accept Title p_0.').parentElement!
    const reject = button('Reject Title p_0.').parentElement!
    layOut(accept, 84, 36)
    layOut(reject, 80, 36)
    inbox.hold()
    await tap('Accept Title p_0.')
    expect(accept.style.minWidth).equals('84px')
    // Held only where it is pressed: Reject keeps its label, and its width.
    expect(reject.style.minWidth).equals('')
    expect(reject.textContent).equals('Reject')
    await inbox.release()
  })

  it('opens the empty line while the last card is still collapsing', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [reminder('a')]
    await mount(screen(inbox))
    expect(drawn('notifications-none')).equals(null)
    await tap('Dismiss')
    expect(cards()).deep.equals(['a'])
    expect(drawn('notifications-none')?.textContent).equals(
      'No approvals are waiting for you.'
    )
    expect(moving('notifications-none')).equals(true)
    await pageStill()
    expect(cards()).deep.equals([])
    expect(moving('notifications-none')).equals(false)
    // A card arrives: it grows in as the line collapses.
    inbox.rows.pending = [reminder('b')]
    await refresh()
    expect(moving('notifications-none')).equals(true)
    expect(expandings(card('b')!)).equals(1)
    await pageStill()
    expect(drawn('notifications-none')).equals(null)
  })

  it('grows in the cards a refresh brings, each once', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [reminder('a'), row('b')]
    await mount(screen(inbox))
    expect(cards().map(key => expandings(card(key)!))).deep.equals([0, 0])
    inbox.rows.pending = [reminder('new'), ...inbox.rows.pending, row('last')]
    await refresh()
    expect(cards()).deep.equals(['new', 'a', 'b', 'last'])
    expect(cards().map(key => expandings(card(key)!))).deep.equals([1, 0, 0, 1])
    // Each brings its gap.
    expect(gaps().map(expandings)).deep.equals([1, 0, 0, 1])
    expect(held().map(one => one.appear)).deep.equals([
      true,
      false,
      false,
      true
    ])
    await wait(ENTER_MS + STALL_MS + 100)
    // Drawn again, as the reader scrolls back to them, they are plain.
    expect(held().some(one => one.appear)).equals(false)
    // One that goes and comes back is new again.
    inbox.rows.pending = inbox.rows.pending.slice(0, 3)
    await refresh()
    await wait(STALL_MS + 300)
    inbox.rows.pending = [...inbox.rows.pending, row('last')]
    await refresh()
    expect(held().map(one => one.appear)).deep.equals([
      false,
      false,
      false,
      true
    ])
  })

  it('draws a page read at the end plain, also as it lands with its read’s end', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 40)
    await mount(screen(inbox))
    const before = held()
    const count = rowsDrawn()
    inbox.hold()
    await end()
    // The read on its way redraws no card.
    expect(rowsDrawn()).equals(count)
    expect(held()).deep.equals(before)
    await inbox.release()
    await pageStill()
    const after = held()
    expect(after).has.length(40)
    expect(after.some(one => one.appear)).equals(false)
    // Every card already held is the same item, so none is drawn again.
    before.forEach((one, at) => {
      expect(after[at], one.key).equals(one)
    })
    expect(rowsDrawn()).equals(count + 15)
    expect(expandings(card('p_39')!)).equals(0)
  })

  it('leaves its data as it is on a render that changes no card', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 5)
    await mount(screen(inbox))
    const { data } = listProps()
    const count = rowsDrawn()
    await refresh()
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>{screen(inbox)}</NoticesProvider>
        </ThemeProvider>
      )
      await delay(20)
    })
    expect(listProps().data).equals(data)
    expect(rowsDrawn()).equals(count)
    expect(gaps().map(expandings)).deep.equals([0, 0, 0, 0, 0])
  })

  /** The list's end, and how high it is told its content is. */
  const endOf = (): HTMLElement => drawn('notifications-end')!
  const endIs = (height: number): void => {
    layOut(endOf().firstElementChild!, 300, height)
  }
  const spins = (): boolean =>
    endOf().querySelector('[aria-label="Loading"]') != null

  it('keeps its end open and as high from page to page, and collapses it once, after the last', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 60)
    await mount(screen(inbox))
    expect(moving('notifications-end')).equals(false)
    expect(spins()).equals(false)
    // Empty, it is as high as it is with the spinner.
    const rest = [...endOf().querySelectorAll<HTMLElement>('div')].map(
      node => getComputedStyle(node).height
    )
    expect(rest).includes('48px')
    endIs(64)
    await pageStill()
    const reading = async (): Promise<void> => {
      inbox.hold()
      await end()
      expect(moving('notifications-end')).equals(false)
      await pageStill()
      expect(spins()).equals(true)
      expect(endOf().style.height).equals('64px')
      await inbox.release()
    }
    await reading()
    expect(cards()).has.length(50)
    expect(moving('notifications-end'), 'more to come').equals(false)
    await pageStill()
    expect(spins()).equals(false)
    expect(endOf().style.height).equals('64px')
    await reading()
    expect(cards()).has.length(60)
    expect(moving('notifications-end'), 'the last page').equals(true)
    expect(spins(), 'what it last said').equals(true)
    await pageStill()
    expect(drawn('notifications-end')).equals(null)
  })

  it('grows its end for a failure, and keeps that height for the spinner Retry brings back', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 40)
    await mount(screen(inbox))
    endIs(64)
    await pageStill()
    const reads = inbox.reads
    inbox.hold()
    await end()
    await pageStill()
    inbox.refusal = new Error('The inbox went away')
    await inbox.release()
    // Both are drawn while one fades into the other.
    const spinner = endOf().querySelector('[aria-label="Loading"]')!
    expect(leaving(spinner)).equals(true)
    expect(leaving(drawn('paged-list-end-failed')!)).equals(false)
    endIs(120)
    await wait(20)
    expect(moving('notifications-end')).equals(true)
    expect(parseFloat(endOf().style.height)).within(64.01, 119.99)
    await pageStill()
    expect(endOf().style.height).equals('120px')
    // Its own space below it, which the list has taken back from the cards.
    expect(
      [...endOf().querySelectorAll<HTMLElement>('div')].filter(
        node => getComputedStyle(node).paddingBottom === '16px'
      )
    ).has.length(1)
    // It was asked for once, and its growing height asked for no more.
    expect(inbox.reads).equals(reads + 1)
    expect(cards()).has.length(25)
    expect(text()).not.includes('The inbox went away')
    inbox.refusal = undefined
    inbox.hold()
    layOut(drawn('paged-list-end-failed')!, 300, 104)
    await tap('Retry')
    expect(leaving(drawn('paged-list-end-failed')!)).equals(true)
    const again = [...endOf().querySelectorAll('[aria-label="Loading"]')].find(
      node => !leaving(node)
    )!
    expect(copyOf(again).view.parentElement!.style.minHeight).equals('104px')
    expect(moving('notifications-end')).equals(false)
    await pageStill()
    expect(drawn('paged-list-end-failed')).equals(null)
    expect(endOf().style.height).equals('120px')
    await inbox.release()
    expect(cards()).has.length(40)
    expect(moving('notifications-end')).equals(true)
    await pageStill()
    expect(drawn('notifications-end')).equals(null)
  })

  it('draws no end below a list of one page, or an empty one', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 25)
    await mount(screen(inbox))
    expect(drawn('notifications-end')).equals(null)
    await press('Sent')
    expect(drawn('notifications-end')).equals(null)
  })

  it('shows a refused reader the refusal alone', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 2)
    await mount(screen(inbox))
    inbox.refusal = new HttpError('forbidden', 'You were signed out')
    await refresh()
    expect(leaving(card('p_0')!)).equals(true)
    expect(drawn('notifications-none')).equals(null)
    await pageStill()
    expect(cards()).deep.equals([])
    expect(text()).includes('You were signed out')
    expect(drawn('notifications-none')).equals(null)
    // Read again, and empty now: the line comes with the list.
    inbox.refusal = undefined
    inbox.rows.pending = []
    await press('Retry notifications')
    expect(text()).not.includes('You were signed out')
    expect(drawn('notifications-none')).not.equals(null)
  })

  it('leaves a reminder a later page brought where the server has it, through History and back', async function () {
    const inbox = new Inbox()
    inbox.rows = {
      pending: [...rows('p', 30), reminder('late'), ...rows('q', 3)],
      sent: [],
      history: rows('h', 1)
    }
    await mount(screen(inbox))
    await end()
    await pageStill()
    const order = cards()
    expect(order.indexOf('late')).equals(30)
    await press('History')
    expect(cards()).deep.equals(['h_0'])
    await press('Pending')
    expect(cards()).deep.equals(order)
  })

  it('eases a device approval’s card between what its actions show, and takes their presses', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('link', { type: 'chatDeviceApproval' }), row('b')]
    const { controller, publish, pressed } = approvalsOf()
    await mount(
      <DeviceApprovalContext.Provider value={controller}>
        {screen(inbox)}
      </DeviceApprovalContext.Provider>
    )
    const actions = (): HTMLElement => drawn('notification-approval')!
    /** Tells the block its content is now `height` high. */
    const sized = async (height: number): Promise<void> => {
      layOut(actions().firstElementChild!, 300, height)
      await wait(20)
    }
    const eases = async (from: number, to: number): Promise<void> => {
      await sized(to)
      expect(moving('notification-approval')).equals(true)
      expect(parseFloat(actions().style.height)).within(
        Math.min(from, to) + 0.01,
        Math.max(from, to) - 0.01
      )
      await pageStill()
      expect(actions().style.height).equals(`${to}px`)
    }
    expect(actions().textContent).equals('Loading…')
    await sized(20)
    await pageStill()
    expect(moving('notification-approval')).equals(false)
    await publish({ settled: true, readError: 'The approvals went away' })
    expect(actions().textContent).includes('The approvals went away')
    await eases(20, 80)
    await act(async () => {
      actions().querySelector<HTMLElement>('[role="button"]')!.click()
      await delay(20)
    })
    await publish(waiting('link'))
    await eases(80, 140)
    await act(async () => {
      actions().querySelectorAll<HTMLElement>('[role="button"]')[1].click()
      await delay(20)
    })
    expect(pressed).deep.equals(['retry', 'decline link'])
    // Only its actions rest in one: the card and its neighbour are plain.
    expect(expandings(card('link')!)).equals(0)
    expect(expandings(card('b')!)).equals(0)
  })

  it('takes no answer to a device approval whose card is leaving', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('b'), row('link', { type: 'chatDeviceApproval' })]
    const { controller, publish, pressed } = approvalsOf()
    let decided = 0
    await mount(
      <DeviceApprovalContext.Provider value={controller}>
        <NotificationsScreen
          client={inbox.client}
          onOpen={() => undefined}
          onDecided={() => {
            decided++
          }}
        />
      </DeviceApprovalContext.Provider>
    )
    await publish(waiting('link'))
    await pageStill()
    inbox.rows.pending = [row('b')]
    await refresh()
    expect(held().map(one => one.open)).deep.equals([true, false])
    // Drawn while it leaves, and in reach of the keyboard.
    const buttons = card('link')!.querySelectorAll<HTMLElement>(
      '[data-testid="notification-approval"] [role="button"]'
    )
    expect(buttons).has.length(2)
    for (const node of buttons)
      await act(async () => {
        node.click()
        await delay(5)
      })
    expect(pressed).deep.equals([])
    expect(decided).equals(0)
    await pageStill()
    expect(cards()).deep.equals(['b'])
  })
})

describe('words that can grow, on a phone', function () {
  /** Whether the view with `id` lets a text in it be taller than itself. */
  const roomy = (id: string): boolean =>
    getComputedStyle(drawn(id)!).overflowY === 'scroll'
  const approval = {
    ...invitation,
    requestId: 'link',
    type: 'chatDeviceApproval'
  }
  const client = (refused: boolean): TeamStationClient =>
    ({
      notifications: async () => {
        if (refused) throw new Error('The inbox went away')
        return { items: [approval], hasPending: true, nextCursor: null }
      },
      notification: async () => approval,
      viewNotification: async () => undefined
    }) as unknown as TeamStationClient
  const platform = Platform.OS
  /** Has the screens draw as on `os` for `act`, which mounts one. */
  async function drawnOn(
    os: typeof Platform.OS,
    act: () => Promise<void>
  ): Promise<void> {
    Platform.OS = os
    try {
      await act()
    } finally {
      Platform.OS = platform
    }
  }

  for (const os of ['ios', 'android', 'web'] as const) {
    const phone = os !== 'web'
    it(`${phone ? 'are not bounded by' : 'need no room past'} the height they had, on ${os}`, async function () {
      await drawnOn(os, async () => {
        await mount(
          <NotificationsScreen client={client(true)} onOpen={() => undefined} />
        )
        expect(text()).includes('The inbox went away')
        expect(roomy('error-words')).equals(phone)
      })
    })

    it(`have room in a device approval only while it shows no button, on ${os}`, async function () {
      for (const [id, element] of [
        [
          'notification-approval',
          <NotificationsScreen
            key="list"
            client={client(false)}
            onOpen={() => undefined}
          />
        ],
        [
          'notice-approval',
          <NotificationDetailScreen
            key="notice"
            id="link"
            client={client(false)}
            onChanged={() => undefined}
          />
        ]
      ] as const)
        await drawnOn(os, async () => {
          const { controller, publish } = approvalsOf()
          await mount(
            <DeviceApprovalContext.Provider value={controller}>
              {element}
            </DeviceApprovalContext.Provider>
          )
          expect(roomy(id), `${id}, loading`).equals(phone)
          // This device is not approved for chat: longer words.
          await publish({ settled: true })
          expect(drawn(id)!.textContent).equals(
            'Open this request on a device already approved for chat.'
          )
          expect(roomy(id), `${id}, longer words`).equals(phone)
          await publish({ settled: true, readError: 'No approvals now' })
          await pageStill()
          expect(roomy(id), `${id}, with Retry`).equals(false)
          await publish({ ...waiting('link'), readError: undefined })
          await pageStill()
          expect(roomy(id), `${id}, with its buttons`).equals(false)
          await publish({ links: [] })
          expect(roomy(id), `${id}, decided`).equals(phone)
          await act(async () => root?.unmount())
          document.body.replaceChildren()
        })
    })
  }
})

describe('the font on Notifications', function () {
  const appFont = getTheme().regularTextFont.split(',')[0].replace(/["']/g, '')
  /** The words on the page drawn in any other font. */
  const others = (): string[] =>
    [...document.querySelectorAll('body *')]
      .filter(node =>
        [...node.childNodes].some(
          child => child.nodeType === 3 && child.textContent?.trim() !== ''
        )
      )
      .filter(node => !getComputedStyle(node).fontFamily.includes(appFont))
      .map(node => node.textContent ?? '')

  it('is the app’s on every kind of card, the error and the empty line', async function () {
    const kinds: Notification[] = [
      invitation,
      {
        ...request,
        id: 'e_link',
        requestId: 'link',
        type: 'chatDeviceApproval'
      },
      { ...request, id: 'e_up', requestId: 'up', type: 'recordingUpload' },
      { ...request, id: 'e_ump', requestId: 'ump', type: 'umpireMissingSlots' },
      { ...request, id: 'e_off', requestId: 'off', type: 'playerAddRejected' },
      { ...request, id: 'e_add', requestId: 'add', canReject: true },
      { ...request, id: 'e_plain', requestId: 'plain', canAct: false }
    ]
    let items = kinds
    let refusal: Error | undefined
    const client = {
      notifications: async () => {
        if (refusal != null) throw refusal
        return { items, hasPending: true, nextCursor: null }
      }
    } as unknown as TeamStationClient
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    for (const kind of kinds)
      expect(drawn(`notification-row-${kind.requestId}`)).not.equals(null)
    refusal = new Error('The inbox went away')
    await refresh()
    await pageStill()
    expect(text()).includes('The inbox went away')
    expect(others()).deep.equals([])
    refusal = undefined
    items = []
    await press('History')
    expect(text()).includes('No resolved notifications yet.')
    expect(others()).deep.equals([])
  })

  it('is the app’s on a single notice, before it has loaded and after', async function () {
    let answer: (item: Notification) => void = () => undefined
    let read = new Promise<Notification>(resolve => {
      answer = resolve
    })
    const client = {
      notification: async () => await read,
      viewNotification: async () => {}
    } as unknown as TeamStationClient
    await mount(
      <NotificationDetailScreen
        client={client}
        id={invitation.requestId}
        onChanged={() => undefined}
      />
    )
    expect(text()).includes('Loading invitation…')
    expect(others()).deep.equals([])
    answer({
      ...invitation,
      canWithdraw: true,
      canResend: true,
      leave: { kind: 'team', id: 'tem_hawks', name: 'Demo Hawks' }
    })
    await pageStill()
    read = Promise.reject(new Error('The notice went away'))
    await refresh()
    await pageStill()
    for (const words of [
      'Showing the saved invitation.',
      'Valid until',
      'Submit again',
      'The notice went away'
    ])
      expect(text()).includes(words)
    expect(others()).deep.equals([])
  })
})

describe('motion on a single notice', function () {
  /** One notice whose reads and answers a test changes, holds and refuses. */
  class Notice {
    refusal: Error | undefined
    unread: Error | undefined
    asked: string[] = []
    changed = 0
    private gate: Promise<void> | undefined
    private open: () => void = () => undefined

    constructor(public item: Notification) {}

    hold(): void {
      this.gate = new Promise(resolve => {
        this.open = resolve
      })
    }

    async release(): Promise<void> {
      this.gate = undefined
      await act(async () => {
        this.open()
        await delay(20)
      })
    }

    private readonly answer = async (
      asked: string,
      next: Partial<Notification>
    ): Promise<void> => {
      this.asked.push(asked)
      await this.gate
      if (this.refusal != null) throw this.refusal
      this.item = { ...this.item, ...next }
    }

    client = {
      notification: async () => {
        await this.gate
        if (this.unread != null) throw this.unread
        return this.item
      },
      viewNotification: async () => undefined,
      decideRelationship: async (id: string, action: string) => {
        const status = action === 'accept' ? 'accepted' : 'declined'
        await this.answer(action, {
          status,
          canAct: false,
          canWithdraw: false,
          canResend: false
        })
        return { id, status }
      },
      leaveGroup: async () => {
        await this.answer('leave', { leave: null })
        return { removed: true }
      }
    } as unknown as TeamStationClient

    async mount(controller?: DeviceApprovals): Promise<void> {
      const screen = (
        <NotificationDetailScreen
          client={this.client}
          id={this.item.requestId}
          onChanged={() => {
            this.changed++
          }}
        />
      )
      await mount(
        controller == null ? (
          screen
        ) : (
          <DeviceApprovalContext.Provider value={controller}>
            {screen}
          </DeviceApprovalContext.Provider>
        )
      )
    }
  }
  /** The parts of the notice that are drawn, and which of them move. */
  const parts = (): string[] =>
    [...document.querySelectorAll('[data-testid^="notice-"]')]
      .map(node => node.getAttribute('data-testid')!)
      .map(id => (moving(id) ? `${id} moving` : id))
  /** Whether the part takes no press. */
  const deaf = (id: string): boolean =>
    getComputedStyle(drawn(id)!).pointerEvents === 'none'

  it('collapses its loading line as the notice grows open and fades in', async function () {
    const notice = new Notice(invitation)
    notice.hold()
    await notice.mount()
    expect(text()).equals('Loading invitation…')
    expect(drawn('notice')).equals(null)
    await pageStill()
    await notice.release()
    expect(moving('invitation-loading')).equals(true)
    expect(moving('notice')).equals(true)
    // Its parts come with it: none grows open by itself.
    expect(parts()).deep.equals(['notice-until', 'notice-answers'])
    layOut(drawn('notice')!.firstElementChild!, 300, 300)
    await wait(20)
    const share = parseFloat(drawn('notice')!.style.height) / 300
    expect(share).within(0.00001, 0.99999)
    // Under Reduce Motion, as here, it fades in on a straight line while its
    // height eases in and out. jsdom gives the two a time each within a frame,
    // where a browser gives them one, so they may be a moment apart.
    const opacity = Number(drawn('notice')!.style.opacity)
    expect(easeInOutCubic(opacity)).closeTo(share, 0.02)
    await pageStill()
    expect(text()).includes(invitation.title)
    expect(drawn('invitation-loading')).equals(null)
    // From here on it is as high as what it holds, and cuts nothing off.
    expect(moving('notice')).equals(false)
    expect(drawn('notice')!.style.height).equals('auto')
  })

  it('opens a refusal, then collapses it and the answers once answered', async function () {
    const notice = new Notice(invitation)
    await notice.mount()
    notice.refusal = new Error('The request is busy')
    await tap('Accept invitation')
    expect(parts()).deep.equals([
      'notice-until',
      'notice-answers',
      'notice-error moving'
    ])
    await pageStill()
    expect(parts()).deep.equals([
      'notice-until',
      'notice-answers',
      'notice-error'
    ])
    notice.refusal = undefined
    notice.hold()
    await press('Accept invitation')
    // The error stays until the answer.
    expect(parts()).deep.equals([
      'notice-until',
      'notice-answers',
      'notice-error'
    ])
    const decline = button('Decline invitation')
    await notice.release()
    expect(parts()).deep.equals([
      'notice-until moving',
      'notice-answers moving',
      'notice-error moving'
    ])
    expect(deaf('notice-answers')).equals(true)
    // It keeps its words, and its Retry does nothing any more.
    expect(drawn('notice-error')!.textContent).includes('The request is busy')
    expect(deaf('notice-error')).equals(true)
    // The keyboard can still press what has the focus.
    act(() => {
      decline.click()
    })
    expect(notice.asked).deep.equals(['accept', 'accept'])
    // One word fades into the other, where it was.
    const word = (wanted: string): Element =>
      [...document.querySelectorAll('[dir="auto"]')].find(
        node => node.textContent === wanted
      )!
    expect(leaving(word('Pending'))).equals(true)
    expect(leaving(word('Accepted'))).equals(false)
    await pageStill()
    expect(parts()).deep.equals([])
    expect(word('Pending')).equals(undefined)
    expect(notice.changed).equals(1)
  })

  it('keeps a refusal open while the next answer is out, and only changes its words', async function () {
    const notice = new Notice(invitation)
    await notice.mount()
    notice.refusal = new Error('The request is busy')
    await press('Accept invitation')
    layOut(drawn('error-words')!.firstElementChild!, 300, 20)
    const retry = button('Retry invitation')
    notice.refusal = new Error('Not now')
    notice.hold()
    await tap('Accept invitation')
    const still = ['notice-until', 'notice-answers', 'notice-error']
    expect(parts()).deep.equals(still)
    expect(text()).includes('The request is busy')
    await notice.release()
    expect(parts()).deep.equals(still)
    await wordsChange('The request is busy', 'Not now')
    expect(button('Retry invitation')).equals(retry)
  })

  it('collapses Leave as it says what was left', async function () {
    const notice = new Notice({
      ...invitation,
      type: 'grant',
      status: 'accepted',
      canAct: false,
      leave: { kind: 'team', id: 'tem_hawks', name: 'Demo Hawks' }
    })
    await notice.mount()
    expect(parts()).deep.equals(['notice-leave'])
    const leave = button('Leave Demo Hawks')
    await tap('Leave Demo Hawks')
    expect(parts()).deep.equals(['notice-leave moving', 'notice-left moving'])
    expect(leave.textContent).not.equals('Leave ')
    act(() => {
      leave.click()
    })
    expect(notice.asked).deep.equals(['leave'])
    await pageStill()
    expect(parts()).deep.equals(['notice-left'])
    expect(text()).includes('You left Demo Hawks.')
  })

  it('opens the saved line with the error when a read fails, and shuts both when one succeeds', async function () {
    const notice = new Notice({
      ...invitation,
      canAct: false,
      canWithdraw: true,
      canResend: true
    })
    await notice.mount()
    const at = ['notice-until', 'notice-withdraw', 'notice-resend']
    expect(parts()).deep.equals(at)
    notice.unread = new Error('The notice went away')
    await refresh()
    const both = ['notice-saved', ...at, 'notice-error']
    expect(parts()).deep.equals([
      'notice-saved moving',
      ...at,
      'notice-error moving'
    ])
    // What holds the parts never clips the last of them.
    layOut(drawn('notice')!.firstElementChild!, 300, 348)
    await wait(20)
    expect(moving('notice')).equals(false)
    expect(drawn('notice')!.style.height).equals('auto')
    await pageStill()
    expect(parts()).deep.equals(both)
    await press('Withdraw invitation')
    expect(notice.asked).deep.equals([])
    // The error holds until the read answers.
    notice.unread = undefined
    notice.hold()
    await press('Retry invitation')
    expect(parts()).deep.equals(both)
    await notice.release()
    expect(parts()).deep.equals([
      'notice-saved moving',
      ...at,
      'notice-error moving'
    ])
    await pageStill()
    expect(parts()).deep.equals(at)
    await press('Withdraw invitation')
    expect(notice.asked).deep.equals(['withdraw'])
    expect(parts()).deep.equals([])
  })

  it('eases an open error from one failure’s words to another’s', async function () {
    const notice = new Notice(invitation)
    await notice.mount()
    notice.refusal = new Error('The request is busy')
    await tap('Accept invitation')
    layOut(drawn('error-words')!.firstElementChild!, 300, 20)
    await pageStill()
    const retry = button('Retry invitation')
    notice.unread = new Error('The notice went away')
    await tap('Retry invitation')
    await wordsChange('The request is busy', 'The notice went away')
    expect(button('Retry invitation')).equals(retry)
  })

  it('collapses to its loading line when it may no longer be read', async function () {
    const notice = new Notice(invitation)
    await notice.mount()
    const accept = button('Accept invitation')
    layOut(drawn('notice')!.firstElementChild!, 300, 400)
    notice.unread = new HttpError('forbidden', 'You were signed out')
    await refresh()
    expect(moving('notice')).equals(true)
    expect(moving('invitation-loading')).equals(true)
    await wait(20)
    // It fades well before it is short: its last button is not cut off whole.
    const share = parseFloat(drawn('notice')!.style.height) / 400
    const opacity = Number(drawn('notice')!.style.opacity)
    expect(opacity).within(0.001, 0.95)
    expect(share).above(opacity + 0.04)
    // It keeps its words, and takes no press.
    expect(text()).includes(invitation.title)
    expect(deaf('notice')).equals(true)
    // Nor does a part of it that is still open.
    expect(deaf('notice-answers')).equals(true)
    act(() => {
      accept.click()
    })
    expect(notice.asked).deep.equals([])
    await pageStill()
    expect(drawn('notice')).equals(null)
    expect(text()).includes('Loading invitation…')
    expect(parts()).deep.equals(['notice-error'])
  })

  it('eases a device approval’s block as it changes, collapses it when it cannot be read or is decided, and grows it open again', async function () {
    const notice = new Notice({
      ...invitation,
      requestId: 'link',
      type: 'chatDeviceApproval'
    })
    const { controller, publish, pressed } = approvalsOf()
    await notice.mount(controller)
    const block = (): HTMLElement => drawn('notice-approval')!
    expect(block().textContent).equals('Loading…')
    layOut(block().firstElementChild!, 300, 20)
    await pageStill()
    await publish(waiting('link'))
    layOut(block().firstElementChild!, 300, 140)
    await wait(20)
    expect(parts()).deep.equals(['notice-approval moving'])
    expect(parseFloat(block().style.height)).within(20.01, 139.99)
    await pageStill()
    expect(parts()).deep.equals(['notice-approval'])
    expect(block().style.height).equals('140px')

    notice.unread = new Error('The notice went away')
    await refresh()
    expect(parts()).deep.equals([
      'notice-approval moving',
      'notice-error moving'
    ])
    expect(deaf('notice-approval')).equals(true)
    // The keyboard can still press what has the focus.
    const buttons = block().querySelectorAll<HTMLElement>('[role="button"]')
    expect(buttons).has.length(2)
    for (const node of buttons)
      await act(async () => {
        node.click()
        await delay(5)
      })
    expect(pressed).deep.equals([])
    expect(notice.changed).equals(0)
    await pageStill()
    expect(parts()).deep.equals(['notice-error'])
    notice.unread = undefined
    await tap('Retry invitation')
    expect(parts()).deep.equals([
      'notice-approval moving',
      'notice-error moving'
    ])
    expect(deaf('notice-approval')).equals(false)
    await pageStill()
    expect(parts()).deep.equals(['notice-approval'])

    notice.item = { ...notice.item, status: 'accepted', canAct: false }
    await act(async () => {
      block().querySelector<HTMLElement>('[role="button"]')!.click()
      await delay(20)
    })
    expect(pressed).deep.equals(['approve link'])
    expect(notice.changed).equals(1)
    expect(parts()).deep.equals(['notice-approval moving'])
    await pageStill()
    expect(parts()).deep.equals([])
    expect(text()).includes('Approved')
  })
})
