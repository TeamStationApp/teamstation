import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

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
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { steadily } from '../../test/steadyClock'
import { App } from '../App'
import { DeviceApprovalContext } from '../chat/DeviceApprovalPrompt'
import {
  type DeviceApprovals,
  EMPTY_APPROVAL_STATE
} from '../chat/deviceApprovals'
import { Reveal, type RevealProps } from '../components/Reveal'
import { parseRoute } from '../navigation/routes'
import { showRoute } from '../navigation/useAddressBar'
import { ScopedThemeProvider, ThemeProvider } from '../theme/ThemeContext'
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
}

async function press(label: string): Promise<void> {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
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

const text = (): string => document.body.textContent ?? ''

function byLabel(label: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(node, label).not.equals(null)
  return node!
}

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
    await moved()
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
    await moved()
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
        await press(`Accept ${first.title}`)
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
    await press(`Accept ${second.title}`)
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
        await press(`Accept ${first.title}`)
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
    await press(`Accept ${second.title}`)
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
