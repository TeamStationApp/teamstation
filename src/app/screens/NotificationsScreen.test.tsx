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
import { propsAbove } from '../../test/fiberProps'
import { buttons, filledButtons } from '../../test/filledButtons'
import { layOutAll, preferMotion } from '../../test/gameFormDom'
import { expectSpacedRows } from '../../test/listGaps'
import { listProps, reachEnd, rowsDrawn } from '../../test/PagedListStandIn'
import { pageStill } from '../../test/pageStill'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { steadily } from '../../test/steadyClock'
import { App } from '../App'
import { DeviceApprovalContext } from '../chat/DeviceApprovalPrompt'
import {
  type ApprovalState,
  type DeviceApprovals,
  EMPTY_APPROVAL_STATE
} from '../chat/deviceApprovals'
import { b64 } from '../chat/keyRecord'
import { HeaderSlotProvider } from '../components/headerSlot'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { easeInOutCubic } from '../components/stateMotion'
import { parseRoute } from '../navigation/routes'
import { showRoute } from '../navigation/useAddressBar'
import {
  getTheme,
  ScopedThemeProvider,
  ThemeProvider
} from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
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

/** Waits for a card, a gap or a line that is leaving to be gone. */
async function moved(): Promise<void> {
  // A fade out and in is several renders, each made only as an `act` ends.
  for (let step = 0; step < 15; step++)
    await act(async () => {
      await delay(40)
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

/** The colour each Reject gives its words, over its kind's own. */
const rejectColors = (): Array<string | undefined> =>
  buttons()
    .filter(({ label }) => label === 'Reject')
    .map(({ textColor }) => textColor)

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
    // Beneath the list's own filter, Accept is each card's one filled pill,
    // Reject's words red on the pale.
    expect(filledButtons()).deep.equals(['Pending', 'Accept', 'Accept'])
    expect(rejectColors()).deep.equals([
      tsBallpark.dangerColor,
      tsBallpark.dangerColor
    ])
    // The card is no button: its title opens nothing.
    expect(
      [...document.querySelectorAll('[role="button"]')].some(
        node => node.getAttribute('aria-label') === request.title
      )
    ).equals(false)
    expect(opened).deep.equals([])
  })

  it('keeps Reject’s words in the button’s own colour on the dark theme', async function () {
    const client = {
      notifications: async () => ({
        items: [request],
        hasPending: true,
        nextCursor: null
      })
    } as unknown as TeamStationClient
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <NotificationsScreen client={client} onOpen={() => undefined} />
      </ScopedThemeProvider>
    )
    expect(filledButtons()).deep.equals(['Pending', 'Accept'])
    expect(rejectColors()).deep.equals([undefined])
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
    await moved()
    await moved()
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
    await moved()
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
    await moved()
    await moved()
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
    await moved()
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
    await moved()
    expect(text()).includes('Dismissing failed')
    expect(text()).includes(reminder.title)
    expect(refreshed).equals(0)
    await press('Dismiss')
    await moved()
    await moved()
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
    await moved()
    await moved()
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
    await moved()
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
      await moved()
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
    await moved()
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
    await moved()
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
    expectSpacedRows(
      [...document.querySelectorAll('[data-testid^="notification-row-"]')],
      1
    )
  })

  it('keeps room for the last card’s shadow in its row, and gives it back at the end', async function () {
    const rows = { pending: inbox('pending', 2), sent: [], history: [] }
    const [first, second] = rows.pending
    const { client } = server(rows)
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    /** The room drawn beside a card in its own row. */
    const below = (item: Notification): string | undefined => {
      const cards = document.querySelector(
        `[data-testid="notification-row-${item.requestId}"]`
      )!
      // The outermost that holds this card and nothing beside it.
      let part: Element = cards
      while (part.nextElementSibling == null) part = part.parentElement!
      const next = part.nextElementSibling
      return next.querySelector('[data-testid="list-gap"]') != null ||
        next.matches('[data-testid="list-gap"]')
        ? undefined
        : [next, ...next.querySelectorAll('*')]
            .map(node => getComputedStyle(node).height)
            .find(height => height.endsWith('px'))
    }
    /** How much of its height the list around a card gives back. */
    const givenBack = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('div')]
        .filter(node => node.contains(byLabel(`Accept ${first.title}`)))
        .map(node => getComputedStyle(node).marginBottom)
        .filter(margin => margin.startsWith('-'))
    expect(below(first)).equals(undefined)
    expect(below(second)).equals('16px')
    expect(givenBack()).deep.equals(['-16px'])
    rows.pending = [first]
    await press(`Accept ${second.title}`)
    expect(below(first)).equals('16px')
    expect(givenBack()).deep.equals(['-16px'])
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
    await moved()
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

  it(
    'leaves a row taken by a page that has more behind it, and reads on',
    steadily(async () => {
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
        await tap(`Accept ${title}`)
      }
      await moved()
      await moved()
      for (const { title } of rows.pending.slice(0, 16))
        expect(text()).not.includes(title)
      expect(decided).equals(16)
      // Nine left of 25: fewer than fill a screen, so the next page came.
      expect(reads.map(read => read.cursor)).deep.equals(['25'])
      expect(text()).includes('pending row 39.')
    })
  )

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
    await moved()
    expect(text()).includes('The inbox went away')
    expect(text()).includes('pending row 1.')
    fail = false
    await press('Retry notifications')
    await moved()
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
    await moved()
    expect(text()).not.includes(removal.title)
    await press(`Dismiss ${added.title}`)
    await moved()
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

  /** The motion around a row's card, or around what `text` says. */
  const around = (node: Element): RevealProps =>
    propsAbove<RevealProps>(node, Reveal)[0]
  const card = (item: Notification): Element =>
    document.querySelector(
      `[data-testid="notification-row-${item.requestId}"]`
    )!
  /** Whether a card can be pressed: one that is fading cannot. */
  const answers = (item: Notification): boolean => {
    for (
      let node: Element | null = card(item);
      node != null;
      node = node.parentElement
    )
      if (getComputedStyle(node).pointerEvents === 'none') return false
    return true
  }
  const refresh = async (): Promise<void> => {
    await act(async () => {
      notices.notifyNow()
      await delay(20)
    })
  }

  it(
    'collapses a decided card with its gap, and grows in what a refresh brings',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const rows = { pending: inbox('pending', 2), sent: [], history: [] }
        const [first, second] = rows.pending
        const { client } = server(rows)
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await layOutAll()
        expect(around(card(first)).appear).equals(false)
        const leaving = card(first)
        rows.pending = [second]
        await tap(`Accept ${first.title}`)
        expect(around(leaving).shown).equals(false)
        expect(around(card(second)).shown).equals(true)
        expect(text(), 'drawn as it goes').includes(first.title)
        await moved()
        expect(text()).not.includes(first.title)

        const [, , third] = inbox('pending', 3)
        rows.pending = [second, third]
        await refresh()
        expect(around(card(third)).appear).equals(true)
        expect(around(card(second)).appear).equals(false)
        await moved()

        // The empty line comes once the last card has gone.
        await layOutAll()
        rows.pending = []
        await refresh()
        expect(text()).not.includes('No approvals are waiting for you.')
        await moved()
        expect(text()).includes('No approvals are waiting for you.')
        expect(text()).not.includes(third.title)
        rows.pending = [first]
        await refresh()
        expect(around(card(first)).appear).equals(true)
        await moved()
        expect(text()).not.includes('No approvals are waiting for you.')
      } finally {
        putBack()
      }
    })
  )

  it(
    'draws no row again for a refresh that changes nothing',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const rows = { pending: inbox('pending', 5), sent: [], history: [] }
        const { client, reads } = server(rows)
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await layOutAll()
        const { data, extraData } = listProps()
        const motion = rows.pending.map(item => around(card(item)))
        const before = rowsDrawn()
        reads.length = 0
        await refresh()
        expect(reads).has.length(1)
        expect(rowsDrawn() - before).equals(0)
        expect(listProps().data).equals(data)
        expect(listProps().extraData).equals(extraData)
        // Nor the motion around any card: each still has the props it had.
        expect(
          rows.pending.filter((item, at) => around(card(item)) !== motion[at])
        ).deep.equals([])
      } finally {
        putBack()
      }
    })
  )

  it(
    'takes a card that has come as standing, when another is let go of long after',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const [first, second, third] = inbox('pending', 3)
        const rows = { pending: [first, second], sent: [], history: [] }
        const { client } = server(rows)
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await layOutAll()
        const leaving = card(second)
        rows.pending = [first, third]
        await refresh()
        const { onGone, shown } = around(leaving)
        expect(shown).equals(false)
        expect(around(card(third)).appear).equals(true)
        await moved()
        // As a card out of sight does, once it is scrolled to.
        await act(async () => {
          onGone!()
        })
        expect(around(card(third)).appear).equals(false)
      } finally {
        putBack()
      }
    })
  )

  it(
    'stands a page read on at once, with motion',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const pending = inbox('pending', 30)
        const { client } = server({ pending, sent: [], history: [] })
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await reached()
        expect(around(card(pending[29])).appear).equals(false)
      } finally {
        putBack()
      }
    })
  )

  it('with Reduce Motion, fades out only what a change moves before it is made', async function () {
    const rows = { pending: inbox('pending', 3), sent: [], history: [] }
    const [first, second, third] = rows.pending
    const { client } = server(rows)
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await tap(`Accept ${second.title}`)
    // Still in its place as it fades, with what is below it.
    expect(text()).includes(second.title)
    expect([first, second, third].map(answers)).deep.equals([
      true,
      false,
      false
    ])
    await moved()
    expect(text()).not.includes(second.title)
    expect([first, third].map(answers)).deep.equals([true, true])
  })

  it(
    'grows a reminder in ahead of the cards that stand, once',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const rows = { pending: inbox('pending', 2), sent: [], history: [] }
        const [first, second] = rows.pending
        const reminder: Notification = {
          ...first,
          id: 'reminder_event',
          requestId: 'reminder',
          type: 'recordingUpload',
          title: 'Upload a recording.',
          gameId: 'gam_00000000000000000001'
        }
        const { client } = server(rows)
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await layOutAll()
        rows.pending = [reminder, first, second]
        await refresh()
        expect(around(card(reminder)).appear).equals(true)
        expect(around(card(first)).appear).equals(false)
        expect(around(card(second)).appear).equals(false)
        await moved()
        // Drawn again, as another card joins it.
        const [, , third] = inbox('pending', 3)
        rows.pending = [reminder, first, second, third]
        await refresh()
        expect(around(card(third)).appear).equals(true)
        expect(around(card(reminder)).appear, 'it has come').equals(false)
      } finally {
        putBack()
      }
    })
  )

  it(
    'leaves no timer running when it closes as a card grows in',
    steadily(async () => {
      const putBack = preferMotion(false)
      const { setTimeout: start, clearTimeout: stop } = globalThis
      const running = new Set<unknown>()
      try {
        const rows = { pending: inbox('pending', 1), sent: [], history: [] }
        const { client } = server(rows)
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await layOutAll()
        globalThis.setTimeout = ((act: () => void, ms?: number) => {
          const timer = start(() => {
            running.delete(timer)
            act()
          }, ms)
          // How long a card is taken as still coming.
          if (ms === 400) running.add(timer)
          return timer
        }) as typeof setTimeout
        globalThis.clearTimeout = ((timer?: number) => {
          running.delete(timer)
          stop(timer)
        }) as typeof clearTimeout
        rows.pending = inbox('pending', 2)
        await refresh()
        expect(running.size).equals(1)
        await act(async () => root?.unmount())
        root = undefined
        expect(running.size).equals(0)
      } finally {
        globalThis.setTimeout = start
        globalThis.clearTimeout = stop
        putBack()
      }
    })
  )

  it(
    'draws no other card again as one that was decided leaves',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const drawn: string[] = []
        const rows = {
          pending: inbox('pending', 20).map(item =>
            // Read each time its card is drawn, and hidden from React's own
            // comparing of props, which reads what it can list.
            Object.defineProperty({ ...item }, 'sentAt', {
              enumerable: false,
              get: () => {
                drawn.push(item.requestId)
                return item.sentAt
              }
            })
          ),
          sent: [],
          history: []
        }
        const [first] = rows.pending
        const { client } = server(rows)
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await layOutAll()
        rows.pending = rows.pending.slice(1)
        await tap(`Accept ${first.title}`)
        expect(text(), 'drawn as it goes').includes(first.title)
        // Only as the answer was out, with every card's buttons off.
        expect(drawn).not.deep.equals([])
        drawn.length = 0
        await moved()
        expect(text()).not.includes(first.title)
        expect(drawn).deep.equals([])
      } finally {
        putBack()
      }
    })
  )

  it('with Reduce Motion, fades every card for an error above them, and empties at once when refused', async function () {
    const rows = { pending: inbox('pending', 2), sent: [], history: [] }
    const { client } = server(rows)
    const read = client.notifications.bind(client)
    let fault: Error | undefined
    client.notifications = async query => {
      if (fault != null) throw fault
      return await read(query)
    }
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    fault = new Error('The inbox went away')
    await refresh()
    expect(text()).not.includes('The inbox went away')
    expect(rows.pending.map(answers)).deep.equals([false, false])
    fault = new HttpError('forbidden', 'You were signed out')
    await refresh()
    expect(text()).not.includes('pending row')
    expect(text()).includes('You were signed out')
  })

  for (const reduced of [false, true])
    it(`empties at once when refused, then keeps Retry and its focus as it is refused again${reduced ? ', with Reduce Motion' : ''}`, async function () {
      const putBack = preferMotion(reduced)
      try {
        const rows = { pending: inbox('pending', 2), sent: [], history: [] }
        const { client } = server(rows)
        const read = client.notifications.bind(client)
        let refused = false
        let asked = 0
        client.notifications = async query => {
          asked++
          if (refused) throw new HttpError('forbidden', 'You were signed out')
          return await read(query)
        }
        await mount(
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )
        await layOutAll()
        refused = true
        await refresh()
        expect(text()).not.includes('pending row')
        expect(text()).includes('You were signed out')
        const retry = (): HTMLElement =>
          [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
            node => node.textContent === 'Retry notifications'
          )!
        const button = retry()
        button.focus()
        asked = 0
        await press('Retry notifications')
        await refresh()
        expect(asked).equals(2)
        expect(retry()).equals(button)
        expect(document.activeElement).equals(button)
        refused = false
        await press('Retry notifications')
        await moved()
        expect(text()).includes('pending row 1.')
        expect(text()).not.includes('You were signed out')
      } finally {
        putBack()
      }
    })

  it('with Reduce Motion, plays a change that lands during a fade after it', async function () {
    const rows = { pending: inbox('pending', 3), sent: [], history: [] }
    const [first, second, third] = rows.pending
    const { client } = server(rows)
    await mount(
      <NotificationsScreen client={client} onOpen={() => undefined} />
    )
    await press(`Accept ${third.title}`)
    await tap(`Accept ${second.title}`)
    await moved()
    await moved()
    expect(text()).includes(first.title)
    expect(text()).not.includes(second.title)
    expect(text()).not.includes(third.title)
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
    await moved()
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

  let putBack: () => void = () => undefined
  beforeEach(function () {
    putBack = preferMotion(false)
  })
  afterEach(function () {
    putBack()
  })

  const NONE = 'No approvals are waiting for you.'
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
  const cards = (): string[] =>
    [...document.querySelectorAll('[data-testid^="notification-row-"]')].map(
      node =>
        node.getAttribute('data-testid')!.slice('notification-row-'.length)
    )
  /** The motion around the error, or around `node`. */
  const around = (node = drawn('notifications-error')!): RevealProps =>
    propsAbove<RevealProps>(node, Reveal)[0]
  /** Whether a card grows in, rather than standing at once. */
  const grows = (): boolean =>
    cards().some(key => around(card(key)!).appear === true)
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
    for (let step = 0; step < 50 && cards().length === 0; step++) await wait(20)
    expect(cards()).deep.equals(['h_0', 'h_1', 'h_2'])
    expect(listPart()).equals(was)
    expect(least(), 'until the new one has laid out').equals('900px')
    sized(drawn('notifications-shown')!, 1200)
    await wait(300)
    expect(['0px', 'auto', ''], 'then no longer').includes(least())
  })

  it('lets go of its height for an empty line as high as the loading line it follows', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 3)
    await mount(screen(inbox))
    const least = (): string => getComputedStyle(listPart()).minHeight
    sized(listPart(), 900)
    inbox.hold()
    await tap('History')
    await pageStill()
    sized(drawn('notifications-shown')!, 20)
    await inbox.release()
    await pageStill()
    expect(text()).includes('No resolved notifications yet.')
    // No layout says so: the two lines are equally high.
    await wait(1000)
    expect(['0px', 'auto', '']).includes(least())
  })

  it(
    'eases the pressed pill and the one left to their new colours, both pressable, exposed and in place',
    steadily(async function () {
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
      const seenLeft = new Set<string>()
      // Whatever is wrong with a pill in any frame drawn.
      const wrong = new Set<string>()
      const watch = new window.MutationObserver(() => {
        seen.add(fill(history))
        seenLeft.add(fill(pending))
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
      for (const [colors, pill] of [
        [seen, 'the one pressed'],
        [seenLeft, 'the one left']
      ] as const) {
        colors.delete(selected)
        colors.delete(other)
        expect(colors.size, `colours on the way, ${pill}`).above(0)
      }
      expect(pills.map(fill)).deep.equals([other, other, selected])
      expect(['Pending', 'Sent', 'History'].map(button)).deep.equals(pills)
      expect(document.activeElement).equals(history)
    })
  )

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
    expect(grows()).equals(false)
    await press('Pending')
    expect(grows()).equals(false)
  })

  it('says Loading… above the list when its last card goes before the next page has come', async function () {
    const inbox = new Inbox()
    inbox.page = 1
    inbox.rows.pending = rows('p', 2)
    const read = inbox.client.notifications.bind(inbox.client)
    inbox.client.notifications = async query => {
      // The next page never comes.
      if (query?.cursor != null) await new Promise(() => undefined)
      return await read(query)
    }
    await mount(screen(inbox))
    await layOutAll()
    const around: Element[] = []
    let node: Element | null = document.querySelector(
      '[data-testid^="notification-row-"]'
    )
    while (node != null) {
      around.push(node)
      node = node.parentElement
    }
    await tap('Accept Title p_0.')
    await pageStill()
    expect(cards()).deep.equals([])
    const line = [...document.querySelectorAll('*')].find(
      element =>
        element.childElementCount === 0 && element.textContent === 'Loading…'
    )
    expect(line, 'the loading line').not.equals(undefined)
    // What is left of the list, which may keep a card's height, is below it.
    const list = around.find(element => element.isConnected)!
    expect(
      line!.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING
    ).above(0)
    expect(list.contains(line!)).equals(false)
  })

  it('grows the error open, holds it until a Retry answers, and collapses it', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = rows('p', 1)
    await mount(screen(inbox))
    inbox.refusal = new Error('The inbox went away')
    await refresh()
    expect(around().shown).equals(true)
    // A refresh that fails keeps the cards.
    expect(cards()).deep.equals(['p_0'])
    await pageStill()
    expect(around().shown).equals(true)
    inbox.refusal = undefined
    inbox.hold()
    await press('Retry notifications')
    expect(text()).includes('The inbox went away')
    await inbox.release()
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
    expect(around().shown).equals(true)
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
      expect(around().shown, label).equals(true)
      inbox.refusal = new Error('Not now')
      await inbox.release()
      expect(around().shown, label).equals(true)
      await wordsChange('The request is busy', 'Not now')
      inbox.refusal = undefined
      inbox.hold()
      await tap(label)
      expect(around().shown, label).equals(true)
      await inbox.release()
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
        expect(around().shown).equals(true)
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
        expect(around().shown).equals(true)
        await pageStill()
        expect(cards()).has.length(1)
        expect(drawn('error-words')?.textContent).equals(words)
        // Taken in its turn, it closes its own.
        await tap(first)
        await answered(first)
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
      await layOutAll()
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
      expect(text(), refusal.message).not.includes(NONE)
      // Read again, and empty: now it is known to be.
      inbox.refusal = undefined
      inbox.rows.pending = []
      await press('Retry notifications')
      expect(drawn('notifications-error'), refusal.message).equals(null)
      expect(text(), refusal.message).includes(NONE)
      await act(async () => root?.unmount())
      document.body.replaceChildren()
    }
  })

  it('says a list is empty below the refusal its last card went with', async function () {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p')]
    inbox.client.decideRelationship = async id => {
      inbox.rows.pending = []
      return await Promise.resolve({ id, status: 'declined' })
    }
    await mount(screen(inbox))
    await layOutAll()
    await tap('Accept Title p.')
    // The bell's read, a moment later, takes neither away.
    await refresh()
    await pageStill()
    expect(cards()).deep.equals([])
    expect(drawn('error-words')?.textContent).equals(
      'Somebody else already declined this.'
    )
    expect(text()).includes(NONE)
  })

  it('shows a first read that failed alone, with no word of an empty list', async function () {
    const inbox = new Inbox()
    inbox.refusal = new Error('The inbox went away')
    await mount(screen(inbox))
    expect(drawn('error-words')?.textContent).equals('The inbox went away')
    expect(text()).not.includes(NONE)
    // The first page then comes whole: none of its cards grows in.
    inbox.refusal = undefined
    inbox.rows.pending = rows('p', 2)
    await tap('Retry notifications')
    expect(cards()).deep.equals([])
    await pageStill()
    expect(grows()).equals(false)
    expect(drawn('notifications-error')).equals(null)
    expect(cards()).deep.equals(['p_0', 'p_1'])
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

  it(
    'eases a device approval’s card between what its actions show, and takes their presses',
    steadily(async () => {
      const inbox = new Inbox()
      inbox.rows.pending = [
        row('link', { type: 'chatDeviceApproval' }),
        row('b')
      ]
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
        await wait(40)
      }
      const eases = async (from: number, to: number): Promise<void> => {
        await sized(to)
        expect(moving('notification-approval')).equals(true)
        expect(parseFloat(actions().style.height)).within(
          Math.min(from, to) + 0.01,
          Math.max(from, to) - 0.01
        )
        await pageStill()
        // At rest it is as high as its content by layout alone.
        expect(actions().style.height).equals('auto')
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
    })
  )

  /**
   * A list with a refusal open over a request and a chat device's card, whose
   * decision waits for the test to answer it.
   */
  async function refusedByDevice(): Promise<{
    inbox: Inbox
    /** How many times the screen told its opener of a decision. */
    told: () => number
    /** Answers the decision that is out, or fails it. */
    answer: (taken: boolean | Error) => Promise<void>
  }> {
    const inbox = new Inbox()
    inbox.rows.pending = [row('p'), row('link', { type: 'chatDeviceApproval' })]
    const { controller, publish } = approvalsOf()
    let settle: (taken: boolean | Error) => void = () => undefined
    controller.decide = async () =>
      await new Promise<boolean>((resolve, reject) => {
        settle = taken => {
          if (taken instanceof Error) reject(taken)
          else resolve(taken)
        }
      })
    let told = 0
    await mount(
      <DeviceApprovalContext.Provider value={controller}>
        <NotificationsScreen
          client={inbox.client}
          onOpen={() => undefined}
          onDecided={() => {
            told++
          }}
        />
      </DeviceApprovalContext.Provider>
    )
    await publish(waiting('link'))
    await refuseAgain(inbox, 'The request is busy')
    return {
      inbox,
      told: () => told,
      answer: async taken => {
        await act(async () => {
          settle(taken)
          await delay(20)
        })
      }
    }
  }
  /** Has the request's Accept refused, with `words`. */
  async function refuseAgain(inbox: Inbox, words: string): Promise<void> {
    inbox.refusal = new Error(words)
    await press('Accept Title p.')
    inbox.refusal = undefined
    expect(drawn('error-words')?.textContent).equals(words)
  }

  for (const label of ['Approve Demo phone', 'Decline Demo phone']) {
    it(
      `closes a refusal once ${label} is taken, not before`,
      steadily(async () => {
        const { inbox, told, answer } = await refusedByDevice()
        await layOutAll()
        await press(label)
        const error = drawn('notifications-error')!
        expect(around(error).shown).equals(true)
        expect(told()).equals(0)
        const { reads } = inbox
        await answer(true)
        expect(around(error).shown, 'collapsing').equals(false)
        await pageStill()
        expect(drawn('notifications-error')).equals(null)
        expect(inbox.reads).equals(reads + 1)
        expect(told()).equals(1)
      })
    )

    it(
      `closes a refusal once ${label} is taken, though its card has already left`,
      steadily(async () => {
        const { inbox, told, answer } = await refusedByDevice()
        await press(label)
        inbox.rows.pending = [row('p')]
        await refresh()
        await pageStill()
        expect(cards()).deep.equals(['p'])
        expect(around().shown).equals(true)
        await answer(true)
        await pageStill()
        expect(drawn('notifications-error')).equals(null)
        expect(told()).equals(1)
      })
    )

    for (const words of ['Not now', 'The request is busy'])
      it(
        `keeps “${words}”, refused while ${label} is out, when that is taken`,
        steadily(async () => {
          const { inbox, told, answer } = await refusedByDevice()
          await press(label)
          await refuseAgain(inbox, words)
          await answer(true)
          await pageStill()
          expect(around().shown).equals(true)
          expect(drawn('error-words')?.textContent).equals(words)
          expect(told()).equals(1)
        })
      )

    it(
      `keeps a refusal when ${label} fails`,
      steadily(async () => {
        const { inbox, told, answer } = await refusedByDevice()
        await press(label)
        const { reads } = inbox
        await answer(new Error('That did not go through.'))
        await pageStill()
        expect(drawn('error-words')?.textContent).equals('The request is busy')
        expect(inbox.reads).equals(reads)
        expect(told()).equals(0)
      })
    )

    it(
      `keeps a refusal when ${label} finds the request already answered or expired`,
      steadily(async () => {
        const { inbox, told, answer } = await refusedByDevice()
        await press(label)
        const { reads } = inbox
        await answer(false)
        await pageStill()
        expect(around().shown).equals(true)
        expect(drawn('error-words')?.textContent).equals('The request is busy')
        expect(inbox.reads).equals(reads + 1)
        expect(told()).equals(1)
      })
    )
  }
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
          expect(roomy(id), `${id}, decided`).equals(false)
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

describe('a chat device’s request while it is answered', function () {
  let putBack: () => void = () => undefined
  afterEach(function () {
    putBack()
  })

  const FAILED = 'That did not go through.'
  const APPROVE = 'Approve Demo phone'
  const DECLINE = 'Decline Demo phone'
  /** The block that holds the actions: on the list’s card, and on a notice. */
  const hosts = ['notification-approval', 'notice-approval'] as const

  interface Shown extends ReturnType<typeof approvalsOf> {
    block: () => HTMLElement
    /** Tells the block its content is now `height` high, and looks a frame on. */
    sized: (height: number) => Promise<void>
    /** The server has the request answered, and the screen reads it again. */
    answered: () => Promise<void>
  }

  /** The screen that holds `host`, with one device waiting. */
  async function show(host: (typeof hosts)[number]): Promise<Shown> {
    putBack = preferMotion(false)
    let item: Notification = {
      ...invitation,
      requestId: 'link',
      type: 'chatDeviceApproval'
    }
    const client = {
      notifications: async () => ({
        items: item.canAct ? [item] : [],
        hasPending: false,
        nextCursor: null
      }),
      notification: async () => item,
      viewNotification: async () => undefined
    } as unknown as TeamStationClient
    const approvals = approvalsOf()
    await mount(
      <DeviceApprovalContext.Provider value={approvals.controller}>
        {host === 'notice-approval' ? (
          <NotificationDetailScreen
            id="link"
            client={client}
            onChanged={() => undefined}
          />
        ) : (
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )}
      </DeviceApprovalContext.Provider>
    )
    const block = (): HTMLElement => drawn(host)!
    expect(block().textContent).equals('Loading…')
    return {
      ...approvals,
      block,
      sized: async height => {
        layOut(block().firstElementChild!, 300, height)
        await wait(20)
      },
      answered: async () => {
        item = { ...item, status: 'accepted', canAct: false }
        await refresh()
      }
    }
  }
  /** What holds Approve, or Decline, in the row of the two. */
  const cell = (label: string): HTMLElement => button(label).parentElement!
  const code = (): HTMLElement | null =>
    document.querySelector('[aria-label^="Code "]')
  const line = (words: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      node => node.textContent === words
    )
  /** The motion around a line of the actions. */
  const easeOf = (words: string): RevealProps =>
    propsAbove<RevealProps>(line(words)!, Reveal)[0]
  /** The box that grows and shrinks around a line of the actions. */
  const boxOf = (words: string): HTMLElement =>
    line(words)!.parentElement!.parentElement!
  /** Past the time in which a height still counts as the last change's. */
  const settled = async (): Promise<void> => {
    await wait(520)
    await pageStill()
  }
  const busy = { busy: 'link', error: undefined, errorFor: undefined }
  const failed = { busy: undefined, error: FAILED, errorFor: 'link' }

  for (const host of hosts) {
    for (const [label, asked] of [
      [APPROVE, 'approve link'],
      [DECLINE, 'decline link']
    ])
      it(
        `holds its buttons still while ${label} is out, on ${host}`,
        steadily(async () => {
          const { publish, pressed } = await show(host)
          await publish(waiting('link'))
          layOut(cell(APPROVE), 84, 36)
          await press(label)
          expect(pressed).deep.equals([asked])
          await publish(busy)
          expect(cell(APPROVE).style.minWidth).equals('84px')
          expect(button(APPROVE).getAttribute('aria-busy')).equals('true')
          // The spinner’s own width is not what it is held at.
          layOut(cell(APPROVE), 40, 36)
          expect(cell(APPROVE).style.minWidth).equals('84px')
          expect(button(DECLINE).textContent).equals('Decline')
          await publish(failed)
          expect(cell(APPROVE).style.minWidth).equals('')
        })
      )

    for (const [what, open, shut] of [
      ['a failed decision', failed, busy],
      ['a failed read', { readError: FAILED }, { readError: undefined }]
    ] as const)
      it(
        `eases the error of ${what} in and out, on ${host}`,
        steadily(async () => {
          const { publish, sized, block } = await show(host)
          await sized(20)
          await publish(waiting('link'))
          await sized(140)
          expect(moving(host), 'the request').equals(true)
          expect(parseFloat(block().style.height)).within(20.01, 139.99)
          await settled()

          await publish(open)
          expect(easeOf(FAILED).shown).equals(true)
          expect(easeOf(FAILED).gapAfter).equals(getTheme().rem(0.5))
          layOut(line(FAILED)!, 300, 28)
          await wait(40)
          expect(parseFloat(boxOf(FAILED).style.height)).within(0.01, 27.99)
          // The block goes with it by layout, rather than easing after it.
          await sized(150)
          expect(moving(host), 'the error').equals(false)
          expect(block().style.height).equals('auto')
          await settled()

          await publish(shut)
          expect(easeOf(FAILED).shown).equals(false)
          expect(line(FAILED)!.textContent).equals(FAILED)
          await pageStill()
          expect(line(FAILED)).equals(undefined)
        })
      )

    it(
      `keeps its code and buttons until it has gone, on ${host}`,
      steadily(async () => {
        const { publish, pressed, block, answered } = await show(host)
        await publish(waiting('link'))
        await layOutAll()
        const digits = code()!.textContent!
        await publish(busy)
        /** The request as it was while it was decided. */
        const stands = (when: string): void => {
          expect(block().textContent, when).includes(digits)
          expect(block().textContent, when).not.includes('Loading…')
          for (const label of [APPROVE, DECLINE])
            expect(
              button(label).getAttribute('aria-disabled'),
              `${label}, ${when}`
            ).equals('true')
          expect(button(APPROVE).getAttribute('aria-busy'), when).equals('true')
          expect(cell(APPROVE).style.minWidth, when).equals('300px')
        }
        await publish({ links: [] })
        stands('off the list')
        await publish({ busy: undefined })
        stands('no longer busy')
        await tap(APPROVE)
        await tap(DECLINE)
        expect(pressed).deep.equals([])
        await answered()
        stands('collapsing')
        await pageStill()
        expect(drawn(host)).equals(null)
      })
    )

    it(
      `keeps its spinner while another request is answered, on ${host}`,
      steadily(async () => {
        const { publish } = await show(host)
        await publish(waiting('link'))
        await layOutAll()
        await publish({ ...busy, busyKey: b64(new Uint8Array(32)) })
        await publish({ links: [] })
        await publish({ busy: undefined, busyKey: undefined })
        for (const [when, next] of [
          ['another is answered', { busy: 'other', busyKey: 'b2ther' }],
          ['that one is done', { busy: undefined, busyKey: undefined }]
        ] as const) {
          await publish(next)
          expect(button(APPROVE).getAttribute('aria-busy'), when).equals('true')
          expect(cell(APPROVE).style.minWidth, when).equals('300px')
        }
      })
    )

    it(
      `draws new digits with their buttons at rest, on ${host}`,
      steadily(async () => {
        const { publish } = await show(host)
        await publish(waiting('link'))
        await publish({ ...busy, busyKey: b64(new Uint8Array(32)) })
        const [link] = waiting('link').links!
        const boxPublicKey = b64(new Uint8Array(32).fill(1))
        await publish({
          links: [{ ...link, newDevice: { ...link.newDevice, boxPublicKey } }]
        })
        const gone: Partial<ApprovalState> = { links: [] }
        for (const [when, next] of [
          ['off the list', gone],
          ['no longer busy', { busy: undefined, busyKey: undefined }]
        ] as const) {
          await publish(next)
          expect(button(APPROVE).getAttribute('aria-busy'), when).not.equals(
            'true'
          )
          expect(button(APPROVE).textContent, when).equals('Approve')
        }
      })
    )

    it(
      `keeps a request answered elsewhere, with no spinner, on ${host}`,
      steadily(async () => {
        const { publish, pressed, block } = await show(host)
        await publish(waiting('link'))
        const digits = code()!.textContent!
        await publish({ links: [] })
        expect(block().textContent).includes(digits)
        expect(block().textContent).not.includes('Loading…')
        expect(button(APPROVE).textContent).equals('Approve')
        expect(button(APPROVE).getAttribute('aria-busy')).not.equals('true')
        await tap(APPROVE)
        await tap(DECLINE)
        expect(pressed).deep.equals([])
      })
    )

    it(
      `says Loading… for a request it has not seen listed, on ${host}`,
      steadily(async () => {
        const { publish, block } = await show(host)
        await publish(waiting('other'))
        expect(block().textContent).equals('Loading…')
      })
    )
  }
})
