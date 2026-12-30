import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text, View } from 'react-native'

import type {
  ChatPendingLink,
  Session,
  TeamStationClient
} from '../../common/api'
import { hpkeOpen, linkAad } from '../../common/chatCrypto/hpke'
import { newBoxKeyPair, newPukKey } from '../../common/chatCrypto/keys'
import { linkCode } from '../../common/chatCrypto/linkCode'
import { HttpError } from '../../common/errors'
import type { ChatSocketEvent } from '../../common/gameSocket'
import type { Notification } from '../../common/notifications'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks } from '../../test/chatAgeTesting'
import { CHAT_USER, FakeKeys, MemoryStore } from '../../test/chatKeysFake'
import { FakeSearchServer } from '../../test/fakeSearchSocket'
import { propsAbove } from '../../test/fiberProps'
import { preferMotion } from '../../test/gameFormDom'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { steadily } from '../../test/steadyClock'
import { windowSize } from '../../test/tessTestKit'
import { App } from '../App'
import { Modal } from '../components/Modal'
import { ModalPresenceProvider } from '../components/modalPresence'
import { Reveal, type RevealProps } from '../components/Reveal'
import { useStateMotion } from '../components/stateMotion'
import { reducedMotionNow } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { currentRoute, showRoute } from '../navigation/useAddressBar'
import { AccountScreen } from '../screens/AccountScreen'
import {
  NotificationDetailScreen,
  NotificationsScreen
} from '../screens/NotificationsScreen'
import { SEARCH_PLACEHOLDER } from '../screens/SearchScreen'
import { ThemeProvider } from '../theme/ThemeContext'
import { ChatDevicesScreen } from './ChatDevicesScreen'
import {
  DeviceApprovalActions,
  DeviceApprovalContext,
  DeviceApprovalPrompt
} from './DeviceApprovalPrompt'
import { approvalHoldMs, DeviceApprovals } from './deviceApprovals'
import { type EngineContext, KeyHolder } from './engine/context'
import { ChatEngine } from './engine/engine'
import {
  type ChatKeysClient,
  type ChatSetup,
  ensureEnrolled,
  readApprovalKeys,
  releaseChat,
  StaleChatSetupError,
  startLink
} from './engine/links'
import { b64, recordFromJson, unb64 } from './keyRecord'
import { keyStore } from './keyStore'
import { LINK_POLL_MS, LinkDeviceScreen } from './LinkDeviceScreen'
import { browserName, thisDevice } from './thisDevice'
import { thisDevice as phoneDevice } from './thisDevice.native'

const notices = new ScreenNotices()

/**
 * U11, the screens: Chat devices, Link this device, and the account
 * screen's row and sign-out, against a stand-in for the key routes that
 * seals and opens with the real `chatCrypto`.
 */
let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
})

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const text = (): string => document.body.textContent ?? ''
const locationPath = (): string =>
  window.location.pathname + window.location.search

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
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

/** Renders again in the same place, so a screen there is kept. */
async function rerender(element: React.ReactElement): Promise<void> {
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <NoticesProvider notices={notices}>{element}</NoticesProvider>
      </ThemeProvider>
    )
    await delay(20)
  })
}

async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await delay(ms)
  })
}

/** Time that passes a little at a time, for each step to be drawn in turn. */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 50) await settle(Math.min(50, left))
}

async function until(
  what: string,
  check: () => boolean,
  timeoutMs = 2000
): Promise<void> {
  for (let i = 0; i < Math.ceil(timeoutMs / 20); i++) {
    if (check()) return
    // What the fake server changed reaches the screens as the person's
    // bell would say it.
    await notices.ring()
    await settle(20)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/** Has the app's one watch of the motion setting begin, as its bar does. */
function MotionHeard(): null {
  useStateMotion()
  return null
}

/**
 * A case with motion on, heard before anything is drawn. The test page says it
 * is reduced: there what leaves goes in the commit that draws what comes, so a
 * case that does not ask for motion sees no fade.
 */
function withMotion(title: string, run: () => Promise<void>): void {
  it(
    title,
    steadily(async () => {
      const putBack = preferMotion(false)
      const heard = createRoot(document.createElement('div'))
      try {
        await act(async () => {
          heard.render(<MotionHeard />)
          await delay(20)
        })
        expect(reducedMotionNow()).equals(false)
        await run()
      } finally {
        await act(async () => {
          heard.unmount()
        })
        putBack()
      }
    })
  )
}

function button(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node =>
      (node.getAttribute('aria-label') ?? '') === label ||
      // A chat row is named "title, preview, unread".
      (node.getAttribute('aria-label') ?? '').startsWith(label + ', ') ||
      (node.getAttribute('aria-label') == null &&
        (node.textContent ?? '').endsWith(label))
  )
}

async function press(label: string): Promise<void> {
  const found = button(label)
  expect(
    found,
    `${label} among ${[...document.querySelectorAll('[role="button"]')]
      .map(node => node.getAttribute('aria-label') ?? node.textContent)
      .join(' | ')}`
  ).not.equals(undefined)
  await act(async () => {
    found!.click()
    await delay(20)
  })
}

function labelled(label: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
}

const USER = CHAT_USER
/** jsdom lays nothing out: tells the view around `node` how large it is. */
async function layOut(
  node: Element,
  width: number,
  height: number
): Promise<void> {
  let at: Element | null = node
  while (at != null && (at as any).__reactLayoutHandler == null)
    at = at.parentElement
  await act(async () => {
    ;(at as any).__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width, height } }
    })
  })
}

/** The line that says `words`, within `inside`. */
const lineOf = (
  words: string,
  inside: ParentNode = document
): HTMLElement | undefined =>
  [...inside.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === words
  )

/** Whoever was signed in on this device before `USER`. */
const BEFORE = userIdOfGumbo(8)

const DEVICE = { name: 'Chrome on macOS', platform: 'web' as const }

describe('shared chat device approvals', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(15000)
  const controllers: DeviceApprovals[] = []
  // A browser takes a screen reader for on, and has no way to move it.
  const info = AccessibilityInfo as unknown as Record<string, unknown>
  const { isScreenReaderEnabled } = info
  beforeEach(() => {
    info.isScreenReaderEnabled = async () => false
  })
  afterEach(() => {
    info.isScreenReaderEnabled = isScreenReaderEnabled
  })
  afterEach(async () => {
    await act(async () => {
      for (const controller of controllers.splice(0)) controller.stop()
    })
  })

  it('waits out a web hold before reading, and Approve reads immediately', async function () {
    expect(approvalHoldMs('web')).equals(2000)
    expect(approvalHoldMs('web', 0)).equals(0)
    expect(approvalHoldMs('ios')).equals(0)
    const fake = new FakeKeys()
    const memory = new MemoryStore()
    const client = fake.client()
    const setup = { client, userId: USER, store: memory, device: DEVICE }
    await ensureEnrolled(setup)
    fake.bound = undefined
    client.chatResumeChallenge = async () => {
      fake.calls.push('chatResumeChallenge')
      return {
        nonce: b64(new Uint8Array(32)),
        sessionId: 'session',
        expiresAt: ''
      }
    }
    client.resumeChatDevice = async id => {
      fake.calls.push('resumeChatDevice')
      fake.bound = id
      return fake.devices.find(device => device.id === id)!
    }
    let loads = 0
    const read = memory.load.bind(memory)
    memory.load = async userId => {
      loads += 1
      return await read(userId)
    }
    const held = new DeviceApprovals(setup, undefined, 50)
    controllers.push(held)
    const now = Date.now
    // The hold ends with its timer, even when the clock steps back.
    const frozen = now() - 60_000
    Date.now = () => frozen
    try {
      held.start()
      await held.refresh()
      expect(loads).equals(0)
      await delay(20)
      expect(loads).equals(0)
      const resumed = performance.now() + 2000
      while (
        !fake.calls.includes('resumeChatDevice') &&
        performance.now() < resumed
      )
        await delay(20)
    } finally {
      Date.now = now
    }
    expect(loads).to.be.greaterThan(0)
    expect(fake.calls).includes('myChatKeys')
    expect(fake.calls).includes('chatResumeChallenge')
    expect(fake.calls).includes('resumeChatDevice')

    const fake2 = new FakeKeys()
    const memory2 = new MemoryStore()
    const client2 = fake2.client()
    const setup2 = {
      client: client2,
      userId: USER,
      store: memory2,
      device: DEVICE
    }
    await ensureEnrolled(setup2)
    let loads2 = 0
    const read2 = memory2.load.bind(memory2)
    memory2.load = async userId => {
      loads2 += 1
      return await read2(userId)
    }
    const pending = request(fake2)
    const deciding = new DeviceApprovals(setup2, undefined, 5000)
    controllers.push(deciding)
    deciding.start()
    expect(loads2).equals(0)
    await deciding.decide(pending.id, 'approve', pending.newDevice.boxPublicKey)
    expect(loads2).to.be.greaterThan(0)
    expect(fake2.calls).includes('approveChatLink')

    const fake3 = new FakeKeys()
    const memory3 = new MemoryStore()
    const client3 = fake3.client()
    const setup3 = {
      client: client3,
      userId: USER,
      store: memory3,
      device: DEVICE
    }
    await ensureEnrolled(setup3)
    let loads3 = 0
    const read3 = memory3.load.bind(memory3)
    memory3.load = async userId => {
      loads3 += 1
      return await read3(userId)
    }
    const leaving = new DeviceApprovals(setup3, undefined, 5000)
    controllers.push(leaving)
    leaving.start()
    window.dispatchEvent(new window.Event('pagehide'))
    await leaving.refresh()
    await delay(20)
    expect(loads3).equals(0)
  })

  it('reads again when the page is shown after pagehide', async function () {
    const fake = new FakeKeys()
    const memory = new MemoryStore()
    const client = fake.client()
    const setup = { client, userId: USER, store: memory, device: DEVICE }
    await ensureEnrolled(setup)
    let loads = 0
    const read = memory.load.bind(memory)
    memory.load = async userId => {
      loads += 1
      return await read(userId)
    }
    const restored = new DeviceApprovals(setup, undefined, 5000)
    controllers.push(restored)
    restored.start()
    window.dispatchEvent(new window.Event('pagehide'))
    await restored.refresh()
    expect(loads).equals(0)
    window.dispatchEvent(new window.Event('pageshow'))
    await until('the read after pageshow', () => loads > 0, 2000)
  })

  it('shows the loading string until the held approval read publishes', async function () {
    this.timeout(30000)
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const client = fake.client()
    const setup = { client, userId: USER, store, device: DEVICE }
    await ensureEnrolled(setup)
    const pending = request(fake)
    const controller = new DeviceApprovals(setup, undefined, 80)
    controllers.push(controller)
    controller.start()
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <DeviceApprovalActions id={pending.id} />
      </DeviceApprovalContext.Provider>
    )
    expect(text()).includes(lstrings.common_loading)
    await until(
      'the approve control',
      () => text().includes(lstrings.chat_devices_approve),
      12000
    )
  })

  function request(fake: FakeKeys, id = 'clk_request'): ChatPendingLink {
    const keys = newBoxKeyPair()
    const deviceId = fake.addDevice('Test phone', 'ios', keys.publicKey)
    const pending: ChatPendingLink = {
      id,
      newDevice: {
        id: deviceId,
        name: 'Test phone',
        platform: 'ios',
        boxPublicKey: b64(keys.publicKey)
      },
      createdAt: '2027-04-10T12:00:00.000Z',
      expiresAt: '2027-04-10T12:10:00.000Z'
    }
    fake.pending.push(pending)
    return pending
  }

  async function fixture(enroll = true): Promise<{
    fake: FakeKeys
    controller: DeviceApprovals
    client: TeamStationClient
    hint: (event: ChatSocketEvent) => void
    pending: ChatPendingLink
  }> {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const keys = fake.client()
    const setup = { client: keys, userId: USER, store, device: DEVICE }
    if (enroll) await ensureEnrolled(setup)
    const pending = request(fake)
    let listener: ((event: ChatSocketEvent) => void) | undefined
    const controller = new DeviceApprovals(
      setup,
      {
        onChat: next => {
          listener = next
          return () => {
            listener = undefined
          }
        }
      },
      0
    )
    controllers.push(controller)
    const notice = (): Notification => {
      const done = fake.links.find(link => link.id === pending.id)
      return {
        id: 'aud_request',
        requestId: pending.id,
        type: 'chatDeviceApproval',
        title: 'Approve chat device',
        description: 'Test phone (ios) asks to read your chats.',
        sentAt: pending.createdAt,
        expiresAt: pending.expiresAt,
        status:
          done?.approved === true
            ? 'accepted'
            : done?.declined === true
              ? 'declined'
              : 'pending',
        canAct: done == null,
        canWithdraw: false,
        canResend: false,
        viewed: false
      }
    }
    const client = {
      ...keys,
      notifications: async (options: { history?: boolean }) => ({
        items:
          (options.history === true) === !notice().canAct ? [notice()] : [],
        hasPending: notice().canAct,
        nextCursor: null
      }),
      notification: async () => notice(),
      viewNotification: async () => {}
    } as unknown as TeamStationClient
    controller.start()
    await until('approval state', () => controller.snapshot().revision > 0)
    return {
      fake,
      controller,
      client,
      hint: event => {
        listener?.(event)
      },
      pending
    }
  }

  it('never enrolls a new device merely to display its inbox', async function () {
    const { fake, controller } = await fixture(false)
    expect(controller.snapshot().ready).equals(false)
    expect(fake.calls).not.includes('registerChatDevice')
    expect(fake.calls).not.includes('enrolChat')
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <DeviceApprovalPrompt />
      </DeviceApprovalContext.Provider>
    )
    expect(
      document.querySelector('[data-testid="chat-device-approval-prompt"]')
    ).equals(null)
    let rejected = false
    try {
      await controller.decide('clk_request', 'approve')
    } catch {
      rejected = true
    }
    expect(rejected).equals(true)
    expect(fake.calls).not.includes('approveChatLink')
  })

  it('dismisses only the modal, then approves in Notifications and shows Approved in History and detail', async function () {
    const { fake, controller, client } = await fixture()
    let opened: string | undefined
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <DeviceApprovalPrompt />
        <NotificationsScreen
          client={client}
          onOpen={id => {
            opened = id
          }}
        />
      </DeviceApprovalContext.Provider>
    )
    await until(
      'live modal',
      () =>
        document.querySelector('[data-testid="chat-device-approval-prompt"]') !=
        null
    )
    expect(text()).includes('Test phone asks to read your chats')
    await fadedIn()
    await press('Later')
    await until(
      'dismissed modal',
      () =>
        document.querySelector('[data-testid="chat-device-approval-prompt"]') ==
        null
    )
    await until('its card', () => button('Approve chat device') != null)
    await press('Approve chat device')
    expect(opened).equals('aud_request')
    await press('Approve Test phone')
    await until('decision', () => fake.links.some(link => link.approved))
    expect(controller.snapshot().links).length(0)
    await press('History')
    await until('approved history', () => text().includes('Approved'))
    await act(async () => {
      root?.unmount()
      root = undefined
    })
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <NotificationDetailScreen
          client={client}
          id="aud_request"
          onChanged={() => {}}
        />
      </DeviceApprovalContext.Provider>
    )
    await until('approved detail', () => text().includes('Approved'))
    expect(button('Accept invitation')).equals(undefined)
  })

  it('approves in the modal, closes it and refreshes the mounted notification detail', async function () {
    const { controller, client, fake } = await fixture()
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <DeviceApprovalPrompt />
        <NotificationDetailScreen
          client={client}
          id="aud_request"
          onChanged={() => {}}
        />
      </DeviceApprovalContext.Provider>
    )
    await until(
      'prompt',
      () =>
        document.querySelector('[data-testid="chat-device-approval-prompt"]') !=
        null
    )
    const modal = document.querySelector(
      '[data-testid="chat-device-approval-prompt"]'
    )!
    const approve = [
      ...modal.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => node.textContent === 'Approve')!
    await fadedIn()
    await act(async () => {
      approve.click()
      await delay(30)
    })
    await until('resolved detail', () => text().includes('Approved'))
    expect(fake.calls.filter(call => call === 'approveChatLink')).length(1)
    expect(
      document.querySelector('[data-testid="chat-device-approval-prompt"]')
    ).equals(null)
  })

  it('declines in notification detail and reports the canonical result to its owner', async function () {
    const { controller, client, fake, pending } = await fixture()
    controller.dismiss(pending.id)
    let changed = 0
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <NotificationDetailScreen
          client={client}
          id="aud_request"
          onChanged={() => {
            changed++
          }}
        />
      </DeviceApprovalContext.Provider>
    )
    await until('detail actions', () => button('Decline Test phone') != null)
    await press('Decline Test phone')
    await until('declined detail', () => text().includes('Declined'))
    expect(changed).equals(1)
    expect(fake.links[0].declined).equals(true)
    expect(controller.snapshot().links).length(0)
  })

  it('queues requests, catches up on socket hints, retries errors and ignores results after stop', async function () {
    const { fake, controller, hint, pending } = await fixture()
    controller.start()
    controller.dismiss(pending.id)
    request(fake, 'clk_next')
    hint({ type: 'resync' })
    await until(
      'second request',
      () => controller.snapshot().links.length === 2
    )
    fake.fail.add('declineChatLink')
    let rejected = false
    try {
      await controller.decide('clk_next', 'decline')
    } catch {
      rejected = true
    }
    expect(rejected).equals(true)
    expect(controller.snapshot().error).equals('declineChatLink failed')
    expect(controller.snapshot().errorFor).equals('clk_next')
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <DeviceApprovalActions id={pending.id} />
        <DeviceApprovalActions id="clk_next" />
      </DeviceApprovalContext.Provider>
    )
    expect(text().split('declineChatLink failed').length - 1).equals(1)
    await act(async () => {
      root?.unmount()
      root = undefined
    })
    fake.fail.delete('declineChatLink')
    await controller.decide('clk_next', 'decline')
    expect(controller.snapshot().links.map(link => link.id)).deep.equals([
      pending.id
    ])
    expect(fake.calls).not.includes('revokeChatDevice')
    fake.pending = []
    hint({ type: 'chatUser', kind: 'link' })
    await until(
      'resolved elsewhere',
      () => controller.snapshot().links.length === 0
    )
    controller.stop()
    await controller.refresh()
    await controller.decide(pending.id, 'approve')
    expect(controller.snapshot().ready).equals(false)
  })

  it('submits only once while an approval is in flight and discards a stopped account’s reads', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const client = fake.client()
    const setup = { client, store, userId: USER, device: DEVICE }
    await ensureEnrolled(setup)
    const pending = request(fake)
    const controller = new DeviceApprovals(setup, undefined, 0)
    controllers.push(controller)
    controller.start()
    await until('ready controller', () => controller.snapshot().ready)
    const approve = client.approveChatLink
    let release!: () => void
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    client.approveChatLink = async (...args) => {
      await blocked
      return await approve(...args)
    }
    const first = controller.decide(
      pending.id,
      'approve',
      pending.newDevice.boxPublicKey
    )
    await until('busy decision', () => controller.snapshot().busy != null)
    await controller.decide(pending.id, 'decline')
    release()
    await first
    expect(fake.calls.filter(call => call === 'approveChatLink')).length(1)
    expect(fake.calls).not.includes('declineChatLink')

    let releaseRead!: (links: ChatPendingLink[]) => void
    client.chatLinks = async () =>
      await new Promise(resolve => {
        releaseRead = resolve
      })
    const read = controller.refresh()
    await until('delayed read', () => releaseRead != null)
    controller.stop()
    releaseRead([pending])
    await read
    expect(controller.snapshot().links).length(0)
    expect(controller.snapshot().ready).equals(false)
  })

  it('says whether a decision was taken', async function () {
    const fake = new FakeKeys()
    const client = fake.client()
    const setup = {
      client,
      store: new MemoryStore(),
      userId: USER,
      device: DEVICE
    }
    await ensureEnrolled(setup)
    const pending = request(fake)
    const controller = new DeviceApprovals(setup, undefined, 0)
    controllers.push(controller)
    controller.start()
    await until('ready controller', () => controller.snapshot().ready)
    expect(
      await controller.decide(
        pending.id,
        'approve',
        pending.newDevice.boxPublicKey
      )
    ).equals(true)
    request(fake, 'clk_declined')
    expect(await controller.decide('clk_declined', 'decline')).equals(true)
    // Gone from the server's list: answered elsewhere.
    expect(await controller.decide('clk_declined', 'decline')).equals(false)

    const { approveChatLink, declineChatLink } = client
    const late = request(fake, 'clk_late').newDevice.boxPublicKey
    for (const reason of ['linkApproved', 'linkDeclined', 'linkExpired']) {
      const refuse = async (): Promise<never> => {
        throw new HttpError('conflict', 'Too late', { reason })
      }
      client.approveChatLink = refuse
      client.declineChatLink = refuse
      for (const decision of ['approve', 'decline'] as const)
        expect(
          await controller.decide('clk_late', decision, late),
          `${decision}, ${reason}`
        ).equals(false)
      expect(controller.snapshot().error).equals(undefined)
    }
    client.approveChatLink = approveChatLink

    let release: () => void = () => undefined
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    client.declineChatLink = async id => {
      await blocked
      return await declineChatLink(id)
    }
    const first = controller.decide('clk_late', 'decline')
    await until('busy decision', () => controller.snapshot().busy != null)
    expect(await controller.decide('clk_late', 'approve', late)).equals(false)
    release()
    expect(await first).equals(true)
    controller.stop()
    expect(await controller.decide('clk_late', 'approve', late)).equals(false)
  })

  it('reads approval keys without overwriting concurrent engine pins, epochs or PUKs', async function () {
    for (const action of ['refresh', 'approve'] as const) {
      const fake = new FakeKeys()
      const store = new MemoryStore()
      const client = fake.client()
      const setup = { client, store, userId: USER, device: DEVICE }
      const enrolled = await ensureEnrolled(setup)
      fake.identity = enrolled.record.identity
      fake.puks = [enrolled.record.puks[0].keys, newPukKey()]
      fake.held.set(enrolled.record.deviceId, new Set([1, 2]))
      const pending = request(fake)
      const holder = new KeyHolder(store, enrolled.record)
      const controller = new DeviceApprovals(setup, undefined, 0)
      controllers.push(controller)
      controller.start()
      await until('ready approval', () => controller.snapshot().ready)
      const mine = client.myChatKeys
      let release!: () => void
      let reading = false
      const blocked = new Promise<void>(resolve => {
        release = resolve
      })
      client.myChatKeys = async () => {
        reading = true
        await blocked
        return await mine()
      }
      const run =
        action === 'refresh'
          ? controller.refresh()
          : controller.decide(
              pending.id,
              'approve',
              pending.newDevice.boxPublicKey
            )
      await until('delayed key read', () => reading)
      const pin = b64(new Uint8Array(32).fill(3))
      const epoch = b64(new Uint8Array(32).fill(4))
      await holder.update(record => ({
        ...record,
        pins: { [BEFORE]: pin },
        epochKeys: { cnv_history: { '1': epoch } },
        puks: [...record.puks, { generation: 2, keys: fake.puks[1] }]
      }))
      release()
      await run
      expect(store.record()).deep.equals(holder.record)
      expect(store.record().pins[BEFORE]).equals(pin)
      expect(store.record().epochKeys.cnv_history['1']).equals(epoch)
      expect(store.record().puks.map(puk => puk.generation)).deep.equals([1, 2])
      expect(fake.calls).not.includes('postChatPuk')
      if (action === 'approve') {
        expect(
          fake.links[0].approval?.pukBoxes.map(box => box.generation)
        ).deep.equals([1, 2])
      }
      controller.stop()
    }
  })

  it('publishes the later read when a poll arrives during a slow one', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const client = fake.client()
    const setup = { client, store, userId: USER, device: DEVICE }
    await ensureEnrolled(setup)
    const pending = request(fake)
    let calls = 0
    const releases: Array<(links: ChatPendingLink[]) => void> = []
    client.chatLinks = async () => {
      calls++
      return await new Promise(resolve => {
        releases.push(resolve)
      })
    }
    const controller = new DeviceApprovals(setup, undefined, 0)
    controllers.push(controller)
    controller.start()
    await until('request', () => calls === 1)
    await delay(5100)
    const joined = controller.refresh()
    expect(calls).equals(1)
    releases[0]([])
    await until('trailing read', () => calls === 2)
    releases[1]([pending])
    await joined
    expect(controller.snapshot().links).deep.equals([pending])
    expect(calls).equals(2)
  })

  it(
    'keeps a slow inbox read alive across unchanged polls and refreshes it after a decision',
    steadily(async function () {
      const { fake, controller, client, pending } = await fixture()
      const notifications = client.notifications.bind(client)
      let calls = 0
      let release!: () => void
      let released = false
      const blocked = new Promise<void>(resolve => {
        release = resolve
      })
      client.notifications = async options => {
        calls++
        if (!released) await blocked
        return await notifications(options)
      }
      await render(
        <DeviceApprovalContext.Provider value={controller}>
          <NotificationsScreen client={client} onOpen={() => {}} />
        </DeviceApprovalContext.Provider>
      )
      await until('inbox request', () => calls > 0)
      const initialCalls = calls
      const revision = controller.snapshot().revision
      await act(async () => {
        await delay(5100)
        await controller.refresh()
        released = true
        release()
      })
      // Its card fades in. `until` would ring the bell meanwhile, a read of its own.
      await settle(300)
      expect(button('Approve Test phone'), 'slow inbox result').not.equals(
        undefined
      )
      expect(calls).equals(initialCalls)
      expect(controller.snapshot().revision).equals(revision)
      await press('Decline Test phone')
      await until('decision refresh', () => calls > initialCalls)
      expect(fake.links.find(link => link.id === pending.id)?.declined).equals(
        true
      )
      await press('History')
      await until('declined history', () => text().includes('Declined'))
    })
  )

  it('refreshes notification consumers when an own-device request disappears', async function () {
    const { fake, controller } = await fixture()
    const own = request(fake, 'clk_own')
    own.newDevice.id = fake.bound!
    await controller.refresh()
    const revision = controller.snapshot().revision
    expect(controller.snapshot().links.some(link => link.id === own.id)).equals(
      false
    )
    fake.pending = fake.pending.filter(link => link.id !== own.id)
    await controller.refresh()
    expect(controller.snapshot().revision).equals(revision + 1)
  })

  const promptNow = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(
      '[data-testid="chat-device-approval-prompt"]'
    )

  /** The live prompt's modal has faded in, as the browser reports it. */
  async function fadedIn(): Promise<void> {
    const faded = promptNow()!.closest('[aria-modal="true"]')!.parentElement!
      .parentElement!
    await act(async () => {
      // React hears it by the name this DOM's styles have for it.
      for (const name of ['animationend', 'webkitAnimationEnd'])
        faded.dispatchEvent(new window.Event(name, { bubbles: true }))
    })
  }

  /**
   * One key as a browser sends it to what has the focus. Enter presses a
   * button as it goes down and each time it repeats, Space as it is let go.
   */
  async function key(
    name: 'Enter' | ' ' | 'Escape',
    type: 'keydown' | 'repeat' | 'keyup'
  ): Promise<void> {
    await act(async () => {
      const at = document.activeElement as HTMLElement
      const goes = at.dispatchEvent(
        new window.KeyboardEvent(type === 'keyup' ? type : 'keydown', {
          key: name,
          repeat: type === 'repeat',
          bubbles: true,
          cancelable: true
        })
      )
      const presses =
        name === 'Enter' ? type !== 'keyup' : name === ' ' && type === 'keyup'
      if (goes && presses && at.getAttribute('role') === 'button') at.click()
      await delay(5)
    })
  }

  const focused = (): string => document.activeElement?.textContent ?? ''

  /** A message being typed, over which the live prompt opens. */
  async function promptOverTyping(again: boolean): Promise<{
    fake: FakeKeys
    controller: DeviceApprovals
    pending: ChatPendingLink
    field: HTMLElement
    /** Still waiting for an answer. */
    untouched: () => boolean
  }> {
    const { fake, controller, pending: first } = await fixture()
    fake.pending = []
    await controller.refresh()
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <textarea data-testid="typing" />
        <DeviceApprovalPrompt />
      </DeviceApprovalContext.Provider>
    )
    const field = document.querySelector<HTMLElement>('[data-testid="typing"]')!
    field.focus()
    let pending = first
    if (again) {
      fake.pending = [first]
      await act(async () => {
        await controller.refresh()
      })
      await fadedIn()
      await press('Later')
      await until('the first to go', () => promptNow() == null)
      expect(document.activeElement).equals(field)
      pending = request(fake, 'clk_again')
    } else fake.pending = [first]
    await act(async () => {
      await controller.refresh()
    })
    expect(promptNow()).not.equals(null)
    return {
      fake,
      controller,
      pending,
      field,
      untouched: () =>
        controller.snapshot().busy === undefined &&
        !controller.snapshot().dismissed.has(pending.id) &&
        fake.pending.some(link => link.id === pending.id)
    }
  }

  /** Android's Back, which asks the modal to close. */
  const goBack = (): void => {
    const [{ onRequestClose }] = propsAbove<{ onRequestClose: () => void }>(
      promptNow()!,
      Modal
    )
    onRequestClose()
  }

  for (const again of [false, true]) {
    const opening = again ? 'opening again' : 'opening'
    it(
      `rests the focus on the heading when ${opening}, and gives it back`,
      steadily(async () => {
        const putBack = preferMotion(false)
        try {
          const { field, untouched } = await promptOverTyping(again)
          for (const at of [100, 100]) {
            await settle(at)
            for (const name of ['Enter', ' '] as const)
              for (const type of ['keydown', 'repeat', 'keyup'] as const)
                await key(name, type)
          }
          await key('Enter', 'keydown')
          await fadedIn()
          const heading = document.activeElement!
          expect(heading.textContent).equals(
            'Test phone asks to read your chats'
          )
          expect(heading.closest('[role="button"]')).equals(null)
          expect(heading.tagName).equals('H1')
          // No stop of the Tab key, and no ring around it.
          expect(heading.getAttribute('tabindex')).equals('-1')
          expect(getComputedStyle(heading).outlineWidth).equals('0px')
          await key('Enter', 'repeat')
          await key('Enter', 'keyup')
          for (const name of ['Enter', ' '] as const)
            for (const type of ['keydown', 'repeat', 'keyup'] as const)
              await key(name, type)
          await settle(400)
          expect(untouched(), 'still waiting').equals(true)
          // Tab goes on to each of the buttons.
          const buttons = [
            ...promptNow()!.querySelectorAll<HTMLElement>('[role="button"]')
          ]
          expect(buttons.map(node => node.textContent)).deep.equals([
            'Approve',
            'Decline',
            'Later'
          ])
          for (const node of buttons)
            expect(node.tabIndex, node.textContent ?? '').equals(0)
          await key('Escape', 'keydown')
          await key('Escape', 'keyup')
          await until('the prompt to close', () => promptNow() == null)
          expect(document.activeElement).equals(field)
        } finally {
          putBack()
        }
      })
    )

    for (const how of ['Approve', 'Decline', 'Later', 'Back', 'Escape'])
      withMotion(`takes ${how} when ${opening}`, async () => {
        const { untouched } = await promptOverTyping(again)
        const pressIt = async (): Promise<void> => {
          if (how === 'Escape') {
            await key('Escape', 'keydown')
            await key('Escape', 'keyup')
            return
          }
          await act(async () => {
            if (how === 'Back') goBack()
            else
              [...promptNow()!.querySelectorAll<HTMLElement>('[role="button"]')]
                .find(node => node.textContent === how)!
                .click()
          })
        }
        for (const wait of [0, 50, 100, 80]) {
          await settle(wait)
          expect(getComputedStyle(promptNow()!).pointerEvents).equals('none')
          await pressIt()
          expect(untouched(), 'still waiting').equals(true)
        }
        if (how === 'Escape') await key('Escape', 'keydown')
        await fadedIn()
        if (how === 'Escape') await key('Escape', 'keyup')
        expect(untouched(), 'waiting at rest').equals(true)
        expect(getComputedStyle(promptNow()!).pointerEvents).not.equals('none')
        await pressIt()
        await until(how, () => !untouched())
      })
  }

  withMotion(
    'opens in full though its modal never says it has faded in',
    async () => {
      const { untouched } = await promptOverTyping(false)
      for (const wait of [300, 100]) {
        await settle(wait)
        await press('Approve Test phone')
        expect(untouched(), 'still waiting').equals(true)
      }
      await settle(260)
      await press('Approve Test phone')
      await until('the approval', () => !untouched())
    }
  )

  withMotion('comes back after another modal has had the screen', async () => {
    const { controller, fake } = await fixture()
    request(fake, 'clk_second')
    await controller.refresh()
    const page = (claimed: boolean): React.ReactElement => (
      <ModalPresenceProvider>
        <DeviceApprovalContext.Provider value={controller}>
          <DeviceApprovalPrompt />
          <Modal claims visible={claimed} transparent>
            <Text>Another</Text>
          </Modal>
        </DeviceApprovalContext.Provider>
      </ModalPresenceProvider>
    )
    await render(page(false))
    await fadedIn()
    expect(getComputedStyle(promptNow()!).pointerEvents).not.equals('none')
    await rerender(page(true))
    // The end of its fade out, reported the same way.
    await fadedIn()
    await until('the prompt to wait', () => promptNow() == null)
    // The page's keys are its own meanwhile, also as the request changes.
    let heard = 0
    const hear = (): void => {
      heard++
    }
    document.body.addEventListener('keydown', hear)
    await key('Enter', 'keydown')
    fake.pending = fake.pending.slice(1)
    await act(async () => {
      await controller.refresh()
    })
    await key('Enter', 'keydown')
    document.body.removeEventListener('keydown', hear)
    expect(heard).equals(2)
    await settle(700)
    await rerender(page(false))
    await until('the prompt again', () => promptNow() != null, 6000)
    expect(getComputedStyle(promptNow()!).pointerEvents).equals('none')
    await settle(700)
    expect(getComputedStyle(promptNow()!).pointerEvents).not.equals('none')
  })

  withMotion(
    'leaves the focus on a button already reached, also after its press fails',
    async () => {
      const { fake, untouched } = await promptOverTyping(false)
      const approve = button('Approve Test phone')!
      const later = button('Later')!
      await fadedIn()
      approve.focus()
      await settle(400)
      expect(document.activeElement).equals(approve)
      fake.fail.add('approveChatLink')
      await key('Enter', 'keydown')
      await key('Enter', 'keyup')
      await until(
        'the error',
        () => lineOf('approveChatLink failed', promptNow()!) != null
      )
      await settle(400)
      expect(button('Approve Test phone')).equals(approve)
      expect(button('Later')).equals(later)
      expect(document.activeElement).equals(approve)
      fake.fail.delete('approveChatLink')
      await key('Enter', 'keydown')
      await until('the approval', () => !untouched())
    }
  )

  /**
   * Whether Android is asked to give `node` the focus. A browser's view leaves
   * that prop out, so it is read from what rendered it.
   */
  const asksForFocus = (node: HTMLElement): boolean => {
    const [props] = propsAbove<{
      focusable?: boolean
      hasTVPreferredFocus?: boolean
    }>(node, View)
    return props?.focusable === true && props.hasTVPreferredFocus === true
  }

  withMotion(
    'has the focus on the heading as each request can be read',
    async () => {
      const { controller, pending, untouched } = await promptOverTyping(false)
      await settle(100)
      button('Approve Test phone')!.focus()
      await settle(100)
      await fadedIn()
      expect(focused()).equals('Test phone asks to read your chats')
      await key('Enter', 'keydown')
      await key('Enter', 'keyup')
      expect(untouched()).equals(true)

      const next: ChatPendingLink = {
        ...pending,
        id: 'clk_next',
        newDevice: { ...pending.newDevice, name: 'Test tablet' }
      }
      ;(controller as any).setup.client.chatLinks = async () => [next]
      await act(async () => {
        await controller.refresh()
      })
      button('Decline Test tablet')!.focus()
      await settle(100)
      expect(focused()).equals('Decline')
      await settle(300)
      expect(focused()).equals('Test tablet asks to read your chats')
    }
  )

  withMotion(
    'asks Android for the focus again once a request can be read',
    async () => {
      const was = Platform.OS
      try {
        Platform.OS = 'android'
        const { controller } = await fixture()
        await render(
          <DeviceApprovalContext.Provider value={controller}>
            <DeviceApprovalPrompt />
          </DeviceApprovalContext.Provider>
        )
        const box = (): HTMLElement =>
          promptNow()!.querySelector('h1, [role="heading"]')!.parentElement!
        expect(asksForFocus(box()), 'as it is drawn').equals(true)
        await settle(140)
        expect(asksForFocus(box()), 'as it fades in').equals(false)
        await settle(400)
        expect(asksForFocus(box()), 'as it can be read').equals(true)
      } finally {
        Platform.OS = was
      }
    }
  )

  for (const [phone, reading] of [
    ['android', true],
    ['ios', true],
    ['android', false]
  ] as const)
    withMotion(
      `${reading ? 'starts a screen reader on the heading' : 'tells a phone with no screen reader on nothing'}, for each request (${phone})`,
      async () => {
        const was = Platform.OS
        const { sendAccessibilityEvent: send, isScreenReaderEnabled: asks } =
          info
        const sent: string[] = []
        info.isScreenReaderEnabled = async () => reading
        info.sendAccessibilityEvent = (node: HTMLElement, event: string) => {
          sent.push(`${event}: ${node.textContent}`)
        }
        Platform.OS = phone
        try {
          const { fake, controller, pending } = await fixture()
          fake.pending = []
          await controller.refresh()
          await render(
            <DeviceApprovalContext.Provider value={controller}>
              <DeviceApprovalPrompt />
            </DeviceApprovalContext.Provider>
          )
          fake.pending = [pending]
          const second = request(fake, 'clk_second')
          second.newDevice.name = 'Test tablet'
          await act(async () => {
            await controller.refresh()
          })
          await settle(100)
          expect(sent, 'as it fades in').deep.equals([])
          await settle(700)
          const at = (name: string): string =>
            `focus: ${name} asks to read your chats`
          // VoiceOver starts there by itself in a dialog that opens.
          const opened =
            reading && phone === 'android' ? [at('Test phone')] : []
          expect(sent, 'as it can be read').deep.equals(opened)
          await settle(1500)
          expect(sent, 'once TalkBack is in the window').deep.equals([
            ...opened,
            ...opened
          ])
          // Each text is a stop of its own: the card gathers none of them.
          expect(
            propsAbove<{ testID?: string; importantForAccessibility?: string }>(
              promptNow()!,
              View
            )[0]
          ).includes({
            testID: 'chat-device-approval-prompt',
            importantForAccessibility: 'no'
          })
          sent.length = 0
          await press('Later')
          await settle(100)
          expect(sent, 'as the next fades in').deep.equals([])
          await settle(300)
          const next = reading ? [at('Test tablet')] : []
          expect(sent, 'as the next can be read').deep.equals(next)
          await settle(2200)
          expect(sent, 'once TalkBack is back where it was').deep.equals(
            phone === 'android' ? [...next, ...next] : next
          )
        } finally {
          Platform.OS = was
          info.sendAccessibilityEvent = send
          info.isScreenReaderEnabled = asks
        }
      }
    )

  /** What a screen reader is given of `name`'s request. */
  const heard = (name: string): string[] => {
    const drawn = [
      ...promptNow()!.querySelectorAll<HTMLElement>(
        'h1, [role="heading"], [dir], [role="button"]'
      )
    ].filter(
      node =>
        node.closest('[aria-hidden="true"]') == null &&
        node.parentElement!.closest('[role="button"]') == null
    )
    return drawn
      .filter(node =>
        [View, Text].every(
          kind =>
            !propsAbove<{ importantForAccessibility?: string }>(
              node,
              kind
            ).some(
              props => props.importantForAccessibility === 'no-hide-descendants'
            )
        )
      )
      .map(node =>
        (node.textContent ?? '')
          .replace(/^.* · .*$/, '(date)')
          .replace(/^\d.*/, '#')
      )
      .map(words => words.replace(name, 'It'))
  }
  const HEADING = ['It asks to read your chats']
  const ALL = [
    ...HEADING,
    '(date)',
    'Approve only if It shows these same six digits.',
    '#',
    'Approve',
    'Decline',
    'Later'
  ]

  for (const what of [
    'a screen reader goes off',
    'a screen reader comes on',
    'the request is answered elsewhere',
    'the request leaves and comes back',
    'its digits change',
    'the app goes to the background and comes back',
    'another modal has the screen for a while',
    'it closes and opens again'
  ])
    for (const wait of [50, 450, 900])
      withMotion(
        `gives a screen reader every line after ${what}, ${wait} ms after it opens (android)`,
        async () => {
          const was = Platform.OS
          const {
            sendAccessibilityEvent: send,
            isScreenReaderEnabled: asks,
            addEventListener: listen
          } = info
          let turn: (on: boolean) => void = () => undefined
          let moves = 0
          info.isScreenReaderEnabled = async () =>
            what !== 'a screen reader comes on'
          info.sendAccessibilityEvent = () => {
            moves++
          }
          info.addEventListener = (
            name: string,
            hear: (on: boolean) => void
          ) => {
            if (name === 'screenReaderChanged') turn = hear
            return { remove: () => undefined }
          }
          Platform.OS = 'android'
          try {
            const { fake, controller, pending } = await fixture()
            const second: ChatPendingLink = {
              ...pending,
              id: 'clk_next',
              newDevice: { ...pending.newDevice, name: 'Test tablet' }
            }
            const shows = async (
              ...links: ChatPendingLink[]
            ): Promise<void> => {
              fake.pending = links
              await act(async () => {
                await controller.refresh()
              })
            }
            const page = (claimed: boolean): React.ReactElement => (
              <ModalPresenceProvider>
                <DeviceApprovalContext.Provider value={controller}>
                  <DeviceApprovalPrompt />
                  <Modal claims visible={claimed} transparent>
                    <Text>Another</Text>
                  </Modal>
                </DeviceApprovalContext.Provider>
              </ModalPresenceProvider>
            )
            fake.pending = []
            await controller.refresh()
            await render(page(false))
            fake.pending = [pending]
            await act(async () => {
              await controller.refresh()
            })
            await pass(wait)
            let name = 'Test phone'
            switch (what) {
              case 'a screen reader goes off':
                turn(false)
                break
              case 'a screen reader comes on':
                turn(true)
                break
              case 'the request is answered elsewhere':
                await shows(second)
                name = 'Test tablet'
                break
              case 'the request leaves and comes back':
                await shows(second)
                await settle(60)
                await shows(pending)
                break
              case 'its digits change':
                await shows({
                  ...pending,
                  newDevice: {
                    ...pending.newDevice,
                    boxPublicKey: b64(newBoxKeyPair().publicKey)
                  }
                })
                break
              case 'the app goes to the background and comes back':
                for (const state of ['hidden', 'visible'])
                  await act(async () => {
                    Object.defineProperty(document, 'visibilityState', {
                      configurable: true,
                      value: state
                    })
                    document.dispatchEvent(new window.Event('visibilitychange'))
                    await delay(300)
                  })
                Reflect.deleteProperty(document, 'visibilityState')
                // It reads the list again as it comes back.
                await shows({ ...pending })
                break
              case 'another modal has the screen for a while':
                await rerender(page(true))
                await fadedIn()
                await until('the prompt to wait', () => promptNow() == null)
                await rerender(page(false))
                await until('the prompt again', () => promptNow() != null, 6000)
                moves = 0
                expect(heard(name), 'as it comes back').deep.equals(HEADING)
                break
              case 'it closes and opens again':
                await shows()
                await until('the prompt to close', () => promptNow() == null)
                await shows(pending)
                moves = 0
                expect(heard(name), 'as it opens again').deep.equals(HEADING)
            }
            await pass(2200)
            expect(heard(name)).deep.equals(ALL)
            if (what !== 'a screen reader goes off')
              expect(moves, 'moves to the heading').greaterThan(0)
            const sent = moves
            await pass(3000)
            expect(moves, 'no move once it can be reached').equals(sent)
            await press(`Approve ${name}`)
            await until('the approval', () =>
              fake.calls.includes('approveChatLink')
            )
          } finally {
            Platform.OS = was
            info.sendAccessibilityEvent = send
            info.isScreenReaderEnabled = asks
            info.addEventListener = listen
          }
        }
      )

  for (const [phone, again] of [
    ['android', 2],
    ['ios', 1]
  ] as const)
    for (const what of ['changed digits', 'a request back as it leaves'])
      withMotion(
        `starts a screen reader on the heading for ${what} (${phone})`,
        async () => {
          const was = Platform.OS
          const { sendAccessibilityEvent: send, isScreenReaderEnabled: asks } =
            info
          const sent: string[] = []
          info.isScreenReaderEnabled = async () => true
          info.sendAccessibilityEvent = (node: HTMLElement) => {
            sent.push(
              node.isConnected && node.closest('[aria-hidden="true"]') == null
                ? (node.textContent ?? '')
                : 'one that has gone'
            )
          }
          Platform.OS = phone
          try {
            const { fake, controller, pending } = await fixture()
            const shows = async (link: ChatPendingLink): Promise<void> => {
              fake.pending = [link]
              await act(async () => {
                await controller.refresh()
              })
            }
            await render(
              <DeviceApprovalContext.Provider value={controller}>
                <DeviceApprovalPrompt />
              </DeviceApprovalContext.Provider>
            )
            await pass(2000)
            sent.length = 0
            if (what === 'changed digits')
              await shows({
                ...pending,
                newDevice: {
                  ...pending.newDevice,
                  boxPublicKey: b64(newBoxKeyPair().publicKey)
                }
              })
            else {
              await shows({
                ...pending,
                id: 'clk_next',
                newDevice: { ...pending.newDevice, name: 'Test tablet' }
              })
              await settle(40)
              await shows(pending)
            }
            await pass(1200)
            expect(sent).deep.equals(
              Array<string>(again).fill('Test phone asks to read your chats')
            )
          } finally {
            Platform.OS = was
            info.sendAccessibilityEvent = send
            info.isScreenReaderEnabled = asks
          }
        }
      )

  for (const [what, wait] of [
    ['one that comes just after the first', 1000],
    ['one that comes once the first is settled', 600],
    ['the first, back after another took its place', 600]
  ] as const)
    withMotion(
      `gives a screen reader the heading, then every line: ${what} (android)`,
      async () => {
        const was = Platform.OS
        const { sendAccessibilityEvent: send, isScreenReaderEnabled: asks } =
          info
        const moves: number[] = []
        info.isScreenReaderEnabled = async () => true
        info.sendAccessibilityEvent = () => {
          moves.push(Date.now())
        }
        Platform.OS = 'android'
        try {
          const { fake, controller, pending } = await fixture()
          const second: ChatPendingLink = {
            ...pending,
            id: 'clk_next',
            newDevice: { ...pending.newDevice, name: 'Test tablet' }
          }
          const shows = async (link: ChatPendingLink): Promise<void> => {
            fake.pending = [link]
            await act(async () => {
              await controller.refresh()
            })
          }
          /** From the first move to the heading until all can be reached. */
          const reached = async (name: string): Promise<number> => {
            for (let left = 300; moves.length === 0 && left > 0; left--)
              await settle(10)
            expect(heard(name), 'as it can be read').deep.equals(HEADING)
            for (let left = 300; left > 0; left--) {
              if (heard(name).length > HEADING.length) break
              await settle(10)
            }
            expect(heard(name), 'then').deep.equals(ALL)
            return Date.now() - moves[0]
          }
          fake.pending = []
          await controller.refresh()
          await render(
            <DeviceApprovalContext.Provider value={controller}>
              <DeviceApprovalPrompt />
            </DeviceApprovalContext.Provider>
          )
          await shows(pending)
          if (wait === 1000) {
            for (let left = 300; moves.length === 0 && left > 0; left--)
              await settle(10)
          } else expect(await reached('Test phone')).within(1000, 1100)
          moves.length = 0
          await shows(second)
          let name = 'Test tablet'
          if (what.startsWith('the first')) {
            await settle(40)
            moves.length = 0
            await shows(pending)
            name = 'Test phone'
          }
          expect(await reached(name)).within(wait, wait + 100)
        } finally {
          Platform.OS = was
          info.sendAccessibilityEvent = send
          info.isScreenReaderEnabled = asks
        }
      }
    )

  for (const [phone, reading, waits] of [
    ['android', true, true],
    ['android', false, false],
    ['ios', true, false]
  ] as const)
    withMotion(
      `takes a press on each request (${phone}, ${reading ? 'a' : 'no'} screen reader on)`,
      async () => {
        const was = Platform.OS
        const { sendAccessibilityEvent: send } = info
        const moves: number[] = []
        info.isScreenReaderEnabled = async () => reading
        info.sendAccessibilityEvent = () => {
          moves.push(Date.now())
        }
        Platform.OS = phone
        try {
          const { fake, controller } = await fixture()
          const second = request(fake, 'clk_second')
          second.newDevice.name = 'Test tablet'
          const both = fake.pending
          fake.pending = []
          await controller.refresh()
          await render(
            <DeviceApprovalContext.Provider value={controller}>
              <DeviceApprovalPrompt />
            </DeviceApprovalContext.Provider>
          )
          const untilBrought = waits ? HEADING : ALL
          fake.pending = both
          await act(async () => {
            await controller.refresh()
          })
          expect(heard('Test phone'), 'as it opens').deep.equals(untilBrought)
          await pass(800)
          expect(heard('Test phone'), 'as it can be read').deep.equals(
            untilBrought
          )
          if (waits) {
            await press('Later')
            expect(promptNow()!.textContent).includes('Test phone')
            await pass(1000)
            expect(moves.length, 'moved again').equals(2)
            expect(heard('Test phone'), 'then').deep.equals(ALL)
          }
          await press('Later')
          await settle(100)
          expect(promptNow()!.textContent).includes('Test tablet')
          expect(heard('Test tablet'), 'as it fades in').deep.equals(
            untilBrought
          )
          await settle(300)
          expect(heard('Test tablet'), 'as it can be read').deep.equals(
            untilBrought
          )
          const seen = moves.length
          for (const label of ['Approve Test tablet', 'Decline Test tablet']) {
            if (!waits) break
            await press(label)
            expect(controller.snapshot().busy).equals(undefined)
          }
          if (waits) {
            await press('Later')
            expect(promptNow()!.textContent).includes('Test tablet')
            await pass(600)
            expect(moves.length, 'moved again').equals(seen + 1)
            expect(heard('Test tablet'), 'then').deep.equals(ALL)
          }
          await press('Approve Test tablet')
          await until('the approval', () =>
            fake.links.some(link => link.id === second.id && link.approved)
          )
        } finally {
          Platform.OS = was
          info.sendAccessibilityEvent = send
        }
      }
    )

  withMotion(
    'opens with no button focused for an outer keyboard on Android: the heading comes first, then Approve, Decline and Later, for each request',
    async () => {
      const was = Platform.OS
      try {
        Platform.OS = 'android'
        const { controller, fake, codes, codeIn, prompt } = await promptOfTwo()
        const drawn = (selector: string): HTMLElement[] =>
          [...prompt().querySelectorAll<HTMLElement>(selector)].filter(
            node => node.closest('[aria-hidden="true"]') == null
          )
        /** What the keyboard's focus can rest on, in the order it goes. */
        const stops = (): HTMLElement[] =>
          drawn('[tabindex="0"], [role="button"]')
        for (const [name, code, answer, call] of [
          ['Test phone', codes[0], 1, 'approveChatLink'],
          ['Test tablet', codes[1], 2, 'declineChatLink']
        ] as const) {
          await until(name, () => codeIn(code) != null)
          await settle(700)
          const title = `${name} asks to read your chats`
          expect(stops().map(node => node.textContent)).deep.equals([
            title,
            'Approve',
            'Decline',
            'Later'
          ])
          // A screen reader has the heading first and once: what holds the
          // focus around it has no name or role of its own.
          expect(
            drawn('h1, [role="heading"], [role="button"]').map(
              node => node.textContent
            )
          ).deep.equals([title, 'Approve', 'Decline', 'Later'])
          expect(stops()[0].getAttribute('role')).equals(null)
          expect(stops()[0].getAttribute('aria-label')).equals(null)
          expect(asksForFocus(stops()[0]), name).equals(true)
          expect(stops().slice(1).some(asksForFocus)).equals(false)
          const { links, dismissed } = controller.snapshot()
          await act(async () => {
            stops()[0].click()
          })
          expect(controller.snapshot().busy).equals(undefined)
          expect(controller.snapshot().links).equals(links)
          expect(controller.snapshot().dismissed).equals(dismissed)
          expect(fake.calls).not.includes(call)
          await act(async () => {
            stops()[answer].click()
          })
          await until(call, () => fake.calls.includes(call))
        }
      } finally {
        Platform.OS = was
      }
    }
  )

  it(
    `puts the next request off with a key of its own`,
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const { fake, controller, codes, codeIn, prompt } = await promptOfTwo()
        const later = (): HTMLElement =>
          [...prompt().querySelectorAll<HTMLElement>('[role="button"]')].find(
            node => node.textContent === 'Later'
          )!
        const held = later()
        held.focus()
        await key('Escape', 'keydown')
        await key(' ', 'keydown')
        // The first is answered on another device.
        fake.pending = fake.pending.slice(1)
        await act(async () => {
          await controller.refresh()
        })
        await until('the next request', () => codeIn(codes[1]) != null)
        expect(focused()).equals('Test tablet asks to read your chats')
        await settle(400)
        expect(getComputedStyle(prompt()).pointerEvents).not.equals('none')
        await act(async () => {
          held.click()
        })
        await key('Escape', 'repeat')
        await key('Escape', 'keyup')
        later().focus()
        await key(' ', 'repeat')
        await key(' ', 'keyup')
        await key('Enter', 'repeat')
        expect(controller.snapshot().dismissed.has('clk_second')).equals(false)
        expect(codeIn(codes[1])).not.equals(null)
        await key('Enter', 'keydown')
        expect(controller.snapshot().dismissed.has('clk_second')).equals(true)
      } finally {
        putBack()
      }
    })
  )

  const PLACES = [
    'the live prompt',
    'Notifications',
    'a single notice',
    'Chat devices'
  ] as const

  /** A place that shows a waiting request with its buttons. */
  async function renderIn(
    place: (typeof PLACES)[number],
    controller: DeviceApprovals,
    client: TeamStationClient
  ): Promise<void> {
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        {place === 'the live prompt' && <DeviceApprovalPrompt />}
        {place === 'Notifications' && (
          <NotificationsScreen client={client} onOpen={() => undefined} />
        )}
        {place === 'a single notice' && (
          <NotificationDetailScreen
            client={client}
            id="aud_request"
            onChanged={() => undefined}
          />
        )}
        {place === 'Chat devices' && (
          <ChatDevicesScreen
            client={client}
            userId={USER}
            store={(controller as any).setup.store}
            device={DEVICE}
            pollMs={40}
          />
        )}
      </DeviceApprovalContext.Provider>
    )
  }

  /** How a request's six digits are named. */
  const codeOf = (link: ChatPendingLink): string =>
    `Code ${linkCode(unb64(link.newDevice.boxPublicKey), link.id)}`

  /** The same request, its device with another key. */
  const withKey = (
    link: ChatPendingLink,
    key: Uint8Array
  ): ChatPendingLink => ({
    ...link,
    newDevice: { ...link.newDevice, boxPublicKey: b64(key) }
  })

  for (const place of PLACES)
    it(
      `takes a press on changed digits, in ${place}`,
      steadily(async () => {
        const putBack = preferMotion(false)
        try {
          const { fake, controller, client, pending } = await fixture()
          if (place !== 'the live prompt') controller.dismiss(pending.id)
          await renderIn(place, controller, client)
          await until('its digits', () => labelled(codeOf(pending)) != null)
          if (place === 'the live prompt') await fadedIn()
          // The motion setting is heard just after the first draw.
          await settle(400)
          const changed = withKey(pending, newBoxKeyPair().publicKey)
          fake.pending = [changed]
          await act(async () => {
            await controller.refresh()
          })
          for (let n = 0; n < 8 && labelled(codeOf(changed)) == null; n++)
            await settle(5)
          expect(labelled(codeOf(changed)), 'the new digits').not.equals(null)
          const old = labelled(codeOf(pending))
          expect(
            old?.closest('[aria-hidden="true"]'),
            'the old digits, fading out'
          ).instanceOf(HTMLElement)
          const early = button('Approve Test phone')!
          for (const wait of [0, 40, 40]) {
            await settle(wait)
            const now = button('Approve Test phone')!
            // Neither dimmed nor at work.
            expect(now.getAttribute('aria-disabled')).not.equals('true')
            expect(now.getAttribute('aria-busy')).not.equals('true')
            await act(async () => {
              now.click()
            })
            expect(controller.snapshot().busy).equals(undefined)
          }
          await settle(400)
          if (place !== 'the live prompt')
            await act(async () => {
              early.click()
            })
          await settle(50)
          expect(controller.snapshot().busy).equals(undefined)
          expect(fake.calls).not.includes('approveChatLink')
          await press('Approve Test phone')
          await until('the approval', () =>
            fake.links.some(link => link.approved)
          )
        } finally {
          putBack()
        }
      })
    )

  withMotion('reads Chat devices again for new digits', async () => {
    const { fake, controller, client, pending } = await fixture()
    controller.dismiss(pending.id)
    const links = client.chatLinks.bind(client)
    let fails = 0
    client.chatLinks = async () => {
      if (fails > 0) {
        fails--
        throw new Error('offline')
      }
      return await links()
    }
    await renderIn('Chat devices', controller, client)
    // `until` rings the bell, which has the list read too: not from here on.
    await until('its digits', () => labelled(codeOf(pending)) != null)
    await settle(400)
    const changed = withKey(pending, newBoxKeyPair().publicKey)
    fake.pending = [changed]
    fails = 1
    await act(async () => {
      await controller.refresh()
    })
    await settle(400)
    expect(fails, 'its one read').equals(0)
    expect(labelled(codeOf(pending)), 'the old digits').not.equals(null)
    await press('Approve Test phone')
    await settle(600)
    expect(fake.calls).not.includes('approveChatLink')
    expect(
      lineOf(lstrings.chat_approval_code_changed),
      'what to do'
    ).not.equals(undefined)
    expect(labelled(codeOf(changed)), 'the new digits').not.equals(null)
    expect(labelled(codeOf(pending)), 'the old digits').equals(null)
    await press('Approve Test phone')
    await settle(200)
    expect(fake.links.some(link => link.approved)).equals(true)
  })

  withMotion(
    'takes a press on this device’s own buttons with changed digits',
    async () => {
      const { fake, controller, pending } = await fixture()
      const { store } = (controller as any).setup as ChatSetup
      await render(
        <ChatDevicesScreen
          client={fake.client()}
          userId={USER}
          store={store}
          device={DEVICE}
          pollMs={40}
        />
      )
      await until('its digits', () => labelled(codeOf(pending)) != null)
      await settle(400)
      const changed = withKey(pending, newBoxKeyPair().publicKey)
      fake.pending = [changed]
      await notices.ring()
      for (let n = 0; n < 8 && labelled(codeOf(changed)) == null; n++)
        await settle(5)
      for (const label of ['Approve Test phone', 'Decline Test phone'])
        await act(async () => {
          button(label)!.click()
        })
      await settle(400)
      expect(fake.calls).not.includes('approveChatLink')
      expect(fake.calls).not.includes('declineChatLink')
      await press('Approve Test phone')
      await until('the approval', () => fake.links.some(link => link.approved))
    }
  )

  for (const place of PLACES)
    it(
      `shows a device’s new digits, in ${place}`,
      steadily(async () => {
        const putBack = preferMotion(false)
        try {
          const { fake, controller, client, pending } = await fixture()
          const prompted = place === 'the live prompt'
          if (!prompted) controller.dismiss(pending.id)
          await renderIn(place, controller, client)
          await until('its digits', () => labelled(codeOf(pending)) != null)
          if (prompted) await fadedIn()
          const next = newBoxKeyPair()
          const changed = withKey(pending, next.publicKey)
          fake.pending = [changed]
          const before = button('Approve Test phone')
          await press('Approve Test phone')
          await until(
            'the new digits',
            () =>
              labelled(codeOf(changed)) != null &&
              controller.snapshot().busy === undefined
          )
          expect(fake.calls).not.includes('approveChatLink')
          await settle(400)
          expect(labelled(codeOf(pending)), 'the old digits').equals(null)
          expect(
            lineOf(lstrings.chat_approval_code_changed),
            'what to do'
          ).not.equals(undefined)
          const approve = button('Approve Test phone')!
          expect(approve, 'a button of its own').not.equals(before)
          expect(approve.getAttribute('aria-disabled')).not.equals('true')
          expect(approve.getAttribute('aria-busy')).not.equals('true')
          if (prompted)
            expect(focused()).equals('Test phone asks to read your chats')
          await press('Approve Test phone')
          await until('the approval', () =>
            fake.links.some(link => link.approved)
          )
          const { box } = fake.links.find(link => link.approved)!
          expect(() =>
            hpkeOpen(
              'link',
              next.secretKey,
              linkAad({
                linkId: pending.id,
                newDeviceId: pending.newDevice.id
              }),
              unb64(box!)
            )
          ).not.throws()
        } finally {
          putBack()
        }
      })
    )

  for (const place of PLACES)
    withMotion(
      `keeps the buttons as wide as they are when digits change, in ${place}`,
      async () => {
        const { fake, controller, client, pending } = await fixture()
        const prompted = place === 'the live prompt'
        if (!prompted) controller.dismiss(pending.id)
        const { client: own } = (controller as any).setup as ChatSetup
        const links = own.chatLinks.bind(own)
        let hold = false
        const answers: Array<() => void> = []
        own.chatLinks = async () => {
          if (hold) {
            hold = false
            await new Promise<void>(resolve => {
              answers.push(resolve)
            })
          }
          return await links()
        }
        await renderIn(place, controller, client)
        await until('its digits', () => labelled(codeOf(pending)) != null)
        await pass(prompted ? 1200 : 400)
        const approve = (): HTMLElement => button('Approve Test phone')!
        await layOut(approve().parentElement!, 112, 44)
        hold = true
        await act(async () => {
          approve().click()
        })
        for (let n = 0; n < 50 && answers.length === 0; n++) await settle(5)
        expect(answers.length, 'the answer is out').equals(1)
        expect(controller.snapshot().busy).equals(pending.id)
        expect(approve().getAttribute('aria-busy')).equals('true')
        expect(approve().parentElement!.style.minWidth).equals('112px')
        const changed = withKey(pending, newBoxKeyPair().publicKey)
        fake.pending = [changed]
        await act(async () => {
          await controller.refresh()
        })
        await until('the new digits', () => labelled(codeOf(changed)) != null)
        await pass(400)
        expect(controller.snapshot().busy, 'still out').equals(pending.id)
        expect(approve().textContent, 'its label').equals('Approve')
        expect(approve().getAttribute('aria-busy')).not.equals('true')
        expect(approve().getAttribute('aria-disabled')).equals('true')
        answers[0]()
        await until('the end of it', () => controller.snapshot().busy == null)
        await pass(400)
        expect(fake.calls).not.includes('approveChatLink')
        expect(
          lineOf(lstrings.chat_approval_code_changed),
          'what to do'
        ).not.equals(undefined)
        expect(approve().getAttribute('aria-disabled')).not.equals('true')
        await press('Approve Test phone')
        await until('the approval', () =>
          fake.links.some(link => link.approved)
        )
      }
    )

  it('says that a device has new digits', async function () {
    const { fake, controller, pending } = await fixture()
    for (const key of [undefined, b64(newBoxKeyPair().publicKey)]) {
      let said = ''
      try {
        await controller.decide(pending.id, 'approve', key)
      } catch (error) {
        said = (error as Error).message
      }
      expect(said).equals(lstrings.chat_approval_code_changed)
    }
    expect(fake.calls).not.includes('approveChatLink')
    expect(controller.snapshot().errorFor).equals(pending.id)
    expect(controller.snapshot().busy).equals(undefined)
  })

  /** The live prompt with two devices waiting, and what it shows of each. */
  async function promptOfTwo(): Promise<{
    fake: FakeKeys
    controller: DeviceApprovals
    /** The live prompt's own button. */
    pressIn: (label: string) => Promise<void>
    /** The six digits of the first and the second request. */
    codes: [string, string]
    /** The code the prompt draws, if it does. */
    codeIn: (code: string) => HTMLElement | null
    prompt: () => HTMLElement
  }> {
    const { fake, controller, pending } = await fixture()
    const second = request(fake, 'clk_second')
    second.newDevice.name = 'Test tablet'
    await controller.refresh()
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <DeviceApprovalPrompt />
      </DeviceApprovalContext.Provider>
    )
    // The motion setting is heard just after the first draw.
    await fadedIn()
    await settle(400)
    const prompt = (): HTMLElement =>
      document.querySelector<HTMLElement>(
        '[data-testid="chat-device-approval-prompt"]'
      )!
    const codeOf = (link: ChatPendingLink): string =>
      linkCode(unb64(link.newDevice.boxPublicKey), link.id)
    return {
      fake,
      controller,
      prompt,
      codes: [codeOf(pending), codeOf(second)],
      codeIn: code => prompt().querySelector(`[aria-label="Code ${code}"]`),
      pressIn: async label => {
        const found = [
          ...prompt().querySelectorAll<HTMLElement>('[role="button"]')
        ].find(
          node =>
            (node.getAttribute('aria-label') ?? node.textContent) === label
        )
        expect(found, label).not.equals(undefined)
        await act(async () => {
          found!.click()
          await delay(20)
        })
      }
    }
  }

  for (const how of ['Decline Test phone', 'Later'])
    it(
      `fades to the next request, which starts afresh, after ${how}`,
      steadily(async () => {
        const putBack = preferMotion(false)
        try {
          const { fake, prompt, codes, codeIn, pressIn } = await promptOfTwo()
          const [first, second] = codes
          expect(codeIn(first)).not.equals(null)
          fake.fail.add('declineChatLink')
          await pressIn('Decline Test phone')
          await until(
            'the error',
            () => lineOf('declineChatLink failed', prompt()) != null
          )
          fake.fail.delete('declineChatLink')
          await pressIn(how)
          await until('the next request', () => codeIn(second) != null)

          const layer = codeIn(first)?.closest<HTMLElement>(
            '[aria-hidden="true"]'
          )
          expect(layer, 'the first, leaving').not.equals(undefined)
          expect(layer).not.equals(null)
          expect(getComputedStyle(layer!).pointerEvents).equals('none')
          expect(layer!.textContent).not.includes(lstrings.common_loading)
          expect(layer!.querySelectorAll('[role="button"]')).length(2)
          await settle(400)
          expect(codeIn(first)).equals(null)
          expect(codeIn(second)!.closest('[aria-hidden="true"]')).equals(null)
          await settle(400)
          expect(lineOf('declineChatLink failed', prompt())).equals(undefined)
          for (const label of ['Approve Test tablet', 'Decline Test tablet'])
            expect(
              prompt()
                .querySelector(`[aria-label="${label}"]`)!
                .getAttribute('aria-disabled'),
              label
            ).not.equals('true')
        } finally {
          putBack()
        }
      })
    )

  for (const how of [
    'Approve Test phone',
    'Decline Test phone',
    'Later',
    'Back',
    'an answer on another device'
  ] as const)
    for (const next of [
      'Approve Test tablet',
      'Decline Test tablet',
      'Later',
      'Back'
    ] as const)
      it(
        `takes ${next} at the next request, after ${how}`,
        steadily(async () => {
          const putBack = preferMotion(false)
          try {
            const { fake, controller, prompt, codes, codeIn, pressIn } =
              await promptOfTwo()
            if (how === 'an answer on another device') {
              fake.pending = fake.pending.filter(
                link => link.id === 'clk_second'
              )
              await act(async () => {
                await controller.refresh()
              })
            } else if (how === 'Back')
              await act(async () => {
                goBack()
              })
            else await pressIn(how)
            await until(
              'the next request, to be answered',
              () =>
                codeIn(codes[1]) != null &&
                controller.snapshot().busy === undefined
            )
            const press = async (): Promise<void> => {
              await act(async () => {
                if (next === 'Back') {
                  goBack()
                  return
                }
                const found = [
                  ...prompt().querySelectorAll<HTMLElement>('[role="button"]')
                ].find(
                  node =>
                    (node.getAttribute('aria-label') ?? node.textContent) ===
                    next
                )!
                // Not dimmed.
                expect(found.getAttribute('aria-disabled')).not.equals('true')
                found.click()
              })
            }
            /** Still waiting for an answer. */
            const untouched = (): boolean =>
              controller.snapshot().busy === undefined &&
              !controller.snapshot().dismissed.has('clk_second') &&
              fake.pending.some(link => link.id === 'clk_second')
            for (const wait of [0, 50, 50]) {
              await settle(wait)
              await press()
              expect(untouched(), 'still waiting').equals(true)
              expect(getComputedStyle(prompt()).pointerEvents).equals('none')
            }
            await settle(400)
            expect(untouched(), 'waiting at rest').equals(true)
            expect(codeIn(codes[1])).not.equals(null)
            expect(getComputedStyle(prompt()).pointerEvents).not.equals('none')
            await press()
            await until(
              next,
              () => !untouched() && controller.snapshot().busy === undefined
            )
          } finally {
            putBack()
          }
        })
      )

  for (const late of [false, true])
    it(
      `fades to a third request that comes ${late ? 'as the second’s fade ends' : 'while the second fades in'}`,
      steadily(async () => {
        const putBack = preferMotion(false)
        const queue = globalThis.queueMicrotask
        try {
          const { fake, controller, prompt, codes, codeIn, pressIn } =
            await promptOfTwo()
          const third = request(fake, 'clk_third')
          third.newDevice.name = 'Test laptop'
          await act(async () => {
            await controller.refresh()
          })
          await pressIn('Later')
          await until('the second request', () => codeIn(codes[1]) != null)
          await settle(50)
          expect(getComputedStyle(prompt()).pointerEvents).equals('none')
          // A busy phone hears of the end of a fade only once it is free.
          const unheard: Array<() => void> = []
          if (late) {
            globalThis.queueMicrotask = task => {
              unheard.push(task)
            }
            await settle(300)
            expect(unheard).not.length(0)
          }
          // The second is answered on another device.
          fake.pending = fake.pending.filter(link => link.id !== 'clk_second')
          await act(async () => {
            await controller.refresh()
          })
          const code = linkCode(unb64(third.newDevice.boxPublicKey), third.id)
          expect(codeIn(code), 'the third request').not.equals(null)
          globalThis.queueMicrotask = queue
          await act(async () => {
            for (const task of unheard) task()
          })
          const untouched = (): boolean =>
            controller.snapshot().busy === undefined &&
            fake.pending.some(link => link.id === 'clk_third')
          const press = async (): Promise<void> => {
            await act(async () => {
              prompt()
                .querySelector<HTMLElement>(
                  '[aria-label="Approve Test laptop"]'
                )!
                .click()
            })
          }
          // To beyond where the second's own fade would have ended.
          for (const wait of [0, 50, 50, 50]) {
            await settle(wait)
            await press()
            expect(untouched(), 'still waiting').equals(true)
            expect(getComputedStyle(prompt()).pointerEvents).equals('none')
          }
          await settle(400)
          expect(untouched(), 'waiting at rest').equals(true)
          expect(getComputedStyle(prompt()).pointerEvents).not.equals('none')
          await press()
          await until('the approval', () => !untouched())
        } finally {
          globalThis.queueMicrotask = queue
          putBack()
        }
      })
    )

  for (const failed of [false, true])
    it(
      `is never empty between two requests${failed ? ', an error showing' : ''}, however late the next is laid out`,
      steadily(async () => {
        const putBack = preferMotion(false)
        let sampling = true
        try {
          const { fake, prompt, codes, codeIn, pressIn } = await promptOfTwo()
          if (failed) {
            fake.fail.add('declineChatLink')
            await pressIn('Decline Test phone')
            await until(
              'the error',
              () => lineOf('declineChatLink failed', prompt()) != null
            )
          }
          await settle(400)
          /** How much of a request shows: the opacities around its code. */
          const showing = (code: string): number => {
            let at: Element | null = codeIn(code)
            if (at == null) return 0
            let all = 1
            for (; at != null && at !== prompt(); at = at.parentElement) {
              const { opacity } = getComputedStyle(at)
              if (opacity !== '') all *= Number(opacity)
            }
            return all
          }
          const seen: number[] = []
          const sample = (): void => {
            if (!sampling) return
            seen.push(Math.max(...codes.map(showing)))
            requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
          await pressIn('Later')
          await until('the next request', () => codeIn(codes[1]) != null)
          // A phone reports a layout some frames after the draw.
          await settle(25)
          await layOut(codeIn(codes[1])!, 300, 200)
          // In steps: what a timer sets is drawn only as each one ends.
          for (let step = 0; step < 40; step++) await settle(16)
          expect(seen.length).greaterThan(20)
          expect(seen.at(-1)).equals(1)
          expect(showing(codes[0])).equals(0)
          // Two fades that start together cross at a little under half.
          expect(Math.min(...seen), seen.join()).least(0.4)
        } finally {
          sampling = false
          putBack()
        }
      })
    )

  it(
    'leaves the buttons’ shadows room while its height eases to the next request',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const { prompt, codes, codeIn, pressIn } = await promptOfTwo()
        const box = prompt().firstElementChild as HTMLElement
        const clips = (): boolean =>
          getComputedStyle(box).overflowY === 'hidden'
        await layOut(box.firstElementChild!, 300, 200)
        expect(clips(), 'at rest').equals(false)
        await pressIn('Later')
        await until('the next request', () => codeIn(codes[1]) != null)
        await layOut(box.firstElementChild!, 300, 240)
        expect(clips(), 'as its height changes').equals(true)

        /** How far inside `box` its buttons stand, by the padding between. */
        const inside = { Left: 0, Right: 0, Bottom: 0 }
        const sides = ['Left', 'Right', 'Bottom'] as const
        for (
          let at = prompt().querySelector(
            '[aria-label="Decline Test tablet"]'
          )!.parentElement!;
          at !== box;
          at = at.parentElement!
        )
          for (const side of sides)
            // One with no padding says nothing, or 0px.
            inside[side] += Number.parseFloat(
              `0${getComputedStyle(at)[`padding${side}`]}`
            )
        // The raised shadow: 8 points around the button, drawn 3 lower.
        expect(inside.Left).least(8)
        expect(inside.Right).least(8)
        expect(inside.Bottom).least(8 + 3)
        // Given back around it, so the buttons stand where they would.
        for (const side of sides)
          expect(getComputedStyle(box)[`margin${side}`], side).equals(
            `-${inside[side]}px`
          )
        await settle(400)
        expect(clips(), 'at rest again').equals(false)
      } finally {
        putBack()
      }
    })
  )

  it('names each decision button for its requesting device', async function () {
    const { fake, controller, pending } = await fixture()
    const second = request(fake, 'clk_second')
    second.newDevice.name = 'Test tablet'
    await controller.refresh()
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <DeviceApprovalActions id={pending.id} />
        <DeviceApprovalActions id={second.id} />
      </DeviceApprovalContext.Provider>
    )
    expect(button('Approve Test phone')).not.equals(undefined)
    expect(button('Decline Test phone')).not.equals(undefined)
    expect(button('Approve Test tablet')).not.equals(undefined)
    await press('Decline Test tablet')
    expect(fake.links.find(link => link.id === second.id)?.declined).equals(
      true
    )
    expect(controller.snapshot().links.map(link => link.id)).deep.equals([
      pending.id
    ])
  })

  it('resumes saved approval devices without replacing or wiping their key record', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const client = fake.client()
    const setup = { client, store, userId: USER, device: DEVICE }
    const enrolled = await ensureEnrolled(setup)
    const original = store.text
    fake.bound = undefined
    client.chatResumeChallenge = async () => ({
      nonce: b64(new Uint8Array(32)),
      sessionId: 'session',
      expiresAt: ''
    })
    client.resumeChatDevice = async id => {
      fake.bound = id
      return fake.devices.find(device => device.id === id)!
    }
    expect((await readApprovalKeys(setup))?.deviceId).equals(
      enrolled.record.deviceId
    )
    fake.bound = undefined
    client.chatResumeChallenge = async () => {
      throw new HttpError('forbidden', 'revoked', { reason: 'deviceRevoked' })
    }
    expect(await readApprovalKeys(setup)).equals(undefined)
    client.chatResumeChallenge = async () => {
      throw new Error('offline')
    }
    let failure: unknown
    try {
      await readApprovalKeys(setup)
    } catch (error) {
      failure = error
    }
    expect((failure as Error).message).equals('offline')
    expect(await readApprovalKeys({ ...setup, current: () => false })).equals(
      undefined
    )
    fake.bound = enrolled.record.deviceId
    fake.held.clear()
    expect(await readApprovalKeys(setup)).equals(undefined)
    expect(store.text).equals(original)
    expect(store.wiped).equals(0)
  })
})

describe('Chat devices', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(15000)

  it('enrols a new user, then shows a request’s six digits, approves it, and removes the device', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    await render(
      <ChatDevicesScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
      />
    )
    await until('the list', () => text().includes('YOUR DEVICES'))
    expect(fake.calls).includes('registerChatDevice')
    expect(fake.calls).includes('enrolChat')
    expect(text()).contains('Chrome on macOS (this device)')
    expect(text()).contains('Web · Linked')
    expect(button('Remove Chrome on macOS')).equals(undefined)
    const record = store.record()
    expect(record.identity).not.equals(undefined)

    // A phone asks to be linked.
    const phone = newBoxKeyPair()
    const phoneId = fake.addDevice('Pixel 10', 'android', phone.publicKey)
    fake.pending = [
      {
        id: 'clk_phone',
        newDevice: {
          id: phoneId,
          name: 'Pixel 10',
          platform: 'android',
          boxPublicKey: b64(phone.publicKey)
        },
        createdAt: '',
        expiresAt: ''
      }
    ]
    await until('the request', () => text().includes('Pixel 10 asks to read'))
    const code = linkCode(phone.publicKey, 'clk_phone')
    expect(labelled(`Code ${code}`)?.textContent).equals(
      `${code.slice(0, 3)} ${code.slice(3)}`
    )
    expect(text()).contains(
      'Approve only if Pixel 10 shows these same six digits.'
    )
    expect(text()).contains('Android · Not linked yet')

    await press('Approve Pixel 10')
    await until('the approval', () => !text().includes('asks to read'))
    const approved = fake.links.find(link => link.id === 'clk_phone')
    // The box opens, on the phone, to this account's identity key.
    const identity = hpkeOpen(
      'link',
      phone.secretKey,
      linkAad({ linkId: 'clk_phone', newDeviceId: phoneId }),
      unb64(approved!.box!)
    )
    expect(b64(identity)).equals(b64(record.identity!.keys.secretKey))
    expect(approved!.approval!.pukBoxes.map(box => box.generation)).deep.equals(
      [1]
    )
    await until('the phone linked', () => text().includes('Android · Linked'))

    // Removed: the per-user key moves on to generation 2, for this device only.
    await press('Remove Pixel 10')
    await until('the removal', () => !text().includes('Pixel 10'))
    expect(fake.calls).includes('revokeChatDevice')
    expect(fake.calls).includes('postChatPuk')
    expect(fake.puks).length(2)
    expect(store.record().puks.map(puk => puk.generation)).deep.equals([1, 2])
  })

  it('declines only the request and leaves the device registered', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const phone = newBoxKeyPair()
    const phoneId = fake.addDevice('iPhone', 'ios', phone.publicKey)
    fake.pending = [
      {
        id: 'clk_ios',
        newDevice: {
          id: phoneId,
          name: 'iPhone',
          platform: 'ios',
          boxPublicKey: b64(phone.publicKey)
        },
        createdAt: '',
        expiresAt: ''
      }
    ]
    await render(
      <ChatDevicesScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
      />
    )
    await until('the request', () => text().includes('iPhone asks to read'))
    expect(text()).contains('iPhone or iPad · Not linked yet')
    await press('Decline iPhone')
    await until(
      'the request gone',
      () => !text().includes('iPhone asks to read')
    )
    expect(
      fake.devices.find(device => device.id === phoneId)?.revokedAt
    ).equals(null)
    expect(fake.calls).includes('declineChatLink')
    expect(fake.calls).not.includes('revokeChatDevice')
    expect(fake.calls).not.includes('postChatPuk')
  })

  it('says when an action fails, and when the list cannot be read', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const other = fake.addDevice('Old laptop', 'web', newBoxKeyPair().publicKey)
    await render(
      <ChatDevicesScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
      />
    )
    await until('the list', () => text().includes('Old laptop'))
    fake.fail.add('revokeChatDevice')
    await press('Remove Old laptop')
    await until('the failure', () => text().includes('That did not work'))
    expect(fake.devices.find(device => device.id === other)?.revokedAt).equals(
      null
    )
    // A missed read later keeps what is showing.
    fake.fail.add('chatDevices')
    await settle(100)
    expect(text()).contains('Old laptop')
    await act(async () => {
      root?.unmount()
    })

    const broken = new FakeKeys()
    broken.fail.add('registerChatDevice')
    await render(
      <ChatDevicesScreen
        client={broken.client()}
        userId={USER}
        store={new MemoryStore()}
        device={DEVICE}
      />
    )
    await until('the failure', () => text().includes('could not be loaded'))

    const unreadable = new FakeKeys()
    unreadable.fail.add('chatLinks')
    await act(async () => {
      root?.unmount()
    })
    await render(
      <ChatDevicesScreen
        client={unreadable.client()}
        userId={USER}
        store={new MemoryStore()}
        device={DEVICE}
      />
    )
    await until('the failure', () => text().includes('could not be loaded'))
  })

  it('keeps this device’s buttons while the shared reader is loading or has failed', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const client = fake.client()
    const setup = { client, store, userId: USER, device: DEVICE }
    await ensureEnrolled(setup)
    const phone = newBoxKeyPair()
    const phoneId = fake.addDevice('Pixel 10', 'android', phone.publicKey)
    fake.pending = [
      {
        id: 'clk_phone',
        newDevice: {
          id: phoneId,
          name: 'Pixel 10',
          platform: 'android',
          boxPublicKey: b64(phone.publicKey)
        },
        createdAt: '',
        expiresAt: ''
      }
    ]
    const screenClient = fake.client()
    let release!: () => void
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    const mine = client.myChatKeys.bind(client)
    client.myChatKeys = async () => {
      await blocked
      return await mine()
    }
    const controller = new DeviceApprovals(
      {
        client,
        store,
        userId: USER,
        device: DEVICE
      },
      undefined,
      0
    )
    controller.start()
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <ChatDevicesScreen
          client={screenClient}
          userId={USER}
          store={store}
          device={DEVICE}
          pollMs={40}
        />
      </DeviceApprovalContext.Provider>
    )
    await until('the request', () => text().includes('Pixel 10 asks to read'))
    expect(text()).not.includes(
      'Open this request on a device already approved for chat.'
    )
    expect(button('Approve Pixel 10')).not.equals(undefined)
    release()
    await until('shared actions', () => controller.snapshot().ready)
    await press('Decline Pixel 10')
    await until('declined', () => fake.pending.length === 0)
    controller.stop()
  })

  it(
    `holds Approve and eases the error of a decision that failed`,
    steadily(async () => {
      const putBack = preferMotion(false)
      const fake = new FakeKeys()
      const store = new MemoryStore()
      const client = fake.client()
      const setup = { client, store, userId: USER, device: DEVICE }
      await ensureEnrolled(setup)
      const phone = newBoxKeyPair()
      const phoneId = fake.addDevice('Pixel 10', 'android', phone.publicKey)
      fake.pending = [
        {
          id: 'clk_phone',
          newDevice: {
            id: phoneId,
            name: 'Pixel 10',
            platform: 'android',
            boxPublicKey: b64(phone.publicKey)
          },
          createdAt: '',
          expiresAt: ''
        }
      ]
      let refuse: () => void = () => undefined
      client.declineChatLink = async () =>
        await new Promise((_resolve, reject) => {
          refuse = () => {
            reject(new Error('That did not go through.'))
          }
        })
      const controller = new DeviceApprovals(setup, undefined, 0)
      controller.start()
      try {
        await render(
          <DeviceApprovalContext.Provider value={controller}>
            <ChatDevicesScreen
              client={client}
              userId={USER}
              store={store}
              device={DEVICE}
              pollMs={40}
            />
          </DeviceApprovalContext.Provider>
        )
        await until('shared actions', () => controller.snapshot().ready)
        await until('the request', () => button('Approve Pixel 10') != null)
        const held = (): HTMLElement =>
          button('Approve Pixel 10')!.parentElement!
        const said = (): HTMLElement | undefined =>
          lineOf('That did not go through.')
        const ease = (): RevealProps =>
          propsAbove<RevealProps>(said()!, Reveal)[0]
        // The motion setting is heard just after the first draw.
        await settle(400)
        await layOut(held(), 84, 36)
        await press('Decline Pixel 10')
        await until('the press', () => controller.snapshot().busy != null)
        expect(held().style.minWidth).equals('84px')
        refuse()
        await until('the error', () => said() != null)
        await until('the end of it', () => controller.snapshot().busy == null)
        expect(held().style.minWidth).equals('')
        expect(ease().shown).equals(true)
        expect(ease().gapAfter).greaterThan(0)
        // The error's box comes first in the column that ends in the buttons.
        const box = said()!.parentElement!.parentElement!
        expect(box.previousElementSibling).equals(null)
        expect(
          box.nextElementSibling!.contains(button('Decline Pixel 10')!)
        ).equals(true)
        await layOut(said()!, 300, 28)
        await settle(400)
        await press('Decline Pixel 10')
        expect(ease().shown).equals(false)
        expect(held().style.minWidth).equals('84px')
        await settle(400)
        expect(said()).equals(undefined)
        refuse()
        await until('the second error', () => said() != null)
      } finally {
        controller.stop()
        putBack()
      }
    })
  )

  it('shows a failed shared read and still offers this device’s decision', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    const client = fake.client()
    const setup = { client, store, userId: USER, device: DEVICE }
    await ensureEnrolled(setup)
    const phone = newBoxKeyPair()
    const phoneId = fake.addDevice('Pixel 10', 'android', phone.publicKey)
    fake.pending = [
      {
        id: 'clk_phone',
        newDevice: {
          id: phoneId,
          name: 'Pixel 10',
          platform: 'android',
          boxPublicKey: b64(phone.publicKey)
        },
        createdAt: '',
        expiresAt: ''
      }
    ]
    const screenClient = fake.client()
    client.myChatKeys = async () => {
      throw new Error('offline')
    }
    const controller = new DeviceApprovals(setup, undefined, 0)
    controller.start()
    await render(
      <DeviceApprovalContext.Provider value={controller}>
        <ChatDevicesScreen
          client={screenClient}
          userId={USER}
          store={store}
          device={DEVICE}
          pollMs={40}
        />
      </DeviceApprovalContext.Provider>
    )
    await until('the request', () => text().includes('Pixel 10 asks to read'))
    await until('the read error', () => text().includes('offline'))
    expect(text()).not.includes(
      'Open this request on a device already approved for chat.'
    )
    await press('Decline Pixel 10')
    await until('declined', () => fake.pending.length === 0)
    controller.stop()
  })

  it('shows Link this device in its place on a new device, then the list once linked', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    const store = new MemoryStore()
    await render(
      <ChatDevicesScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
      />
    )
    await until('the code', () => text().includes('Link this device'))
    const record = store.record()
    const linkId = record.pendingLinkId!
    const code = linkCode(record.device.box.publicKey, linkId)
    expect(labelled(`Six-digit code ${code}`)?.textContent).equals(
      `${code.slice(0, 3)} ${code.slice(3)}`
    )
    expect(text()).contains('Waiting for approval…')
    fake.approve(linkId)
    await until('the list', () => text().includes('YOUR DEVICES'))
    expect(text()).contains('Chrome on macOS (this device)')
    expect(text()).contains('Pixel 10')
    const linked = store.record()
    expect(b64(linked.identity!.keys.secretKey)).equals(
      b64(fake.identity!.keys.secretKey)
    )
    expect(linked.puks).length(1)
  })

  it('waits on the socket’s link hint, never a timer, to see the code answered', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    const store = new MemoryStore()
    let hint: ((event: ChatSocketEvent) => void) | undefined
    await render(
      <ChatDevicesScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
        socket={{
          onChat: listener => {
            hint = listener
            return () => {
              hint = undefined
            }
          }
        }}
      />
    )
    await until('the code', () => text().includes('Link this device'))
    const asked = fake.calls.filter(call => call === 'chatLink').length
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(
      fake.calls.filter(call => call === 'chatLink').length,
      'no read on a timer'
    ).equals(asked)
    fake.approve(store.record().pendingLinkId!)
    await act(async () => {
      hint?.({ type: 'chatUser', kind: 'link' })
    })
    await until('the list', () => text().includes('YOUR DEVICES'))
  })
})

describe('Link this device', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(15000)

  it('offers I can’t reach my other devices, warns, and resets', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    const store = new MemoryStore()
    let done = 0
    await render(
      <LinkDeviceScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
        onDone={() => {
          done += 1
        }}
      />
    )
    await until('the code', () => text().includes('Waiting for approval'))
    await press('I can’t reach my other devices')
    expect(text()).contains('Start chat again on this device')
    expect(text()).contains('Your other devices will stop working for chat.')
    expect(text()).not.contains('None of your devices can approve')
    // Back to the code, the same request.
    await press('Back to linking')
    await until('the code again', () => text().includes('Waiting for approval'))
    expect(fake.calls.filter(name => name === 'requestChatLink')).length(1)
    await press('I can’t reach my other devices')
    await press('Reset chat on this device')
    await until('the reset', () => done === 1)
    expect(fake.calls).includes('resetChatIdentity')
    expect(store.record().identity?.id).equals(fake.identity?.id)
    expect(
      fake.devices.find(device => device.name === 'Pixel 10')?.revokedAt
    ).not.equals(null)
  })

  it('goes straight to the reset warning when no device is left to approve', async function () {
    const fake = new FakeKeys()
    const other = fake.withOtherDevice('Old phone')
    fake.devices.find(device => device.id === other)!.revokedAt = 'x'
    await render(
      <LinkDeviceScreen
        client={fake.client()}
        userId={USER}
        store={new MemoryStore()}
        device={DEVICE}
        onDone={() => undefined}
      />
    )
    await until('the warning', () => text().includes('Start chat again'))
    expect(text()).contains('None of your devices can approve this one')
    expect(button('Back to linking')).equals(undefined)
    expect(fake.calls).not.includes('requestChatLink')
    // A reset that fails says so and stays.
    fake.fail.add('resetChatIdentity')
    await press('Reset chat on this device')
    await until('the failure', () => text().includes('That did not work'))
  })

  it('asks again once a request expires', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    const store = new MemoryStore()
    await render(
      <LinkDeviceScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
        onDone={() => undefined}
      />
    )
    await until('the code', () => text().includes('Waiting for approval'))
    fake.links[0].expired = true
    await until('the expiry', () => text().includes('That request expired.'))
    await press('Ask again')
    await until('a new code', () => text().includes('Waiting for approval'))
    expect(store.record().pendingLinkId).equals(fake.links[1].id)
  })

  for (const offline of [false, true])
    it(`preserves a decline across remount until explicit retry (offline: ${offline})`, async function () {
      const fake = new FakeKeys()
      fake.withOtherDevice('Pixel 10')
      const store = new MemoryStore()
      await render(
        <LinkDeviceScreen
          client={fake.client()}
          userId={USER}
          store={store}
          device={DEVICE}
          pollMs={40}
          onDone={() => undefined}
        />
      )
      await until('the code', () => text().includes('Waiting for approval'))
      if (offline) await render(<></>)
      fake.links[0].declined = true
      if (offline)
        await render(
          <LinkDeviceScreen
            client={fake.client()}
            userId={USER}
            store={store}
            device={DEVICE}
            pollMs={40}
            onDone={() => undefined}
          />
        )
      await until('the decline', () => button('Ask again') != null)
      expect(text()).includes('declined')
      expect(store.record().pendingLinkId).equals(fake.links[0].id)
      await render(<></>)
      await render(
        <LinkDeviceScreen
          client={fake.client()}
          userId={USER}
          store={store}
          device={DEVICE}
          pollMs={40}
          onDone={() => undefined}
        />
      )
      await until('retained decline', () => button('Ask again') != null)
      expect(text()).includes('declined')
      await press('I can’t reach my other devices')
      await press('Back to linking')
      await until(
        'decline after cancelling reset',
        () => button('Ask again') != null
      )
      expect(fake.calls.filter(name => name === 'requestChatLink')).length(1)
      await press('Ask again')
      await until('a new code', () => text().includes('Waiting for approval'))
      expect(store.record().pendingLinkId).equals(fake.links[1].id)
    })

  it('says a linked device is linked, and when nothing can be read', async function () {
    const fake = new FakeKeys()
    const store = new MemoryStore()
    let done = 0
    await render(
      <LinkDeviceScreen
        client={fake.client()}
        userId={USER}
        store={store}
        device={DEVICE}
        onDone={() => {
          done += 1
        }}
      />
    )
    await until('linked', () => text().includes('This device is linked.'))
    await press('Chat devices')
    expect(done).equals(1)
    await act(async () => {
      root?.unmount()
    })

    const broken = new FakeKeys()
    broken.fail.add('myChatKeys')
    await render(
      <LinkDeviceScreen
        client={broken.client()}
        userId={USER}
        store={new MemoryStore()}
        device={DEVICE}
        onDone={() => undefined}
      />
    )
    await until('the failure', () => text().includes('could not be loaded'))
  })

  it('turns to the reset warning when the last device goes while asking', async function () {
    const fake = new FakeKeys()
    const other = fake.withOtherDevice('Pixel 10')
    const client = fake.client()
    const asking: ChatKeysClient = {
      ...client,
      requestChatLink: async () => {
        fake.devices.find(device => device.id === other)!.revokedAt = 'x'
        return await client.requestChatLink()
      }
    }
    await render(
      <LinkDeviceScreen
        client={asking}
        userId={USER}
        store={new MemoryStore()}
        device={DEVICE}
        onDone={() => undefined}
      />
    )
    await until('the warning', () => text().includes('None of your devices'))
  })

  it('does not ask again when a decline arrives after the waiting poll', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    const store = new MemoryStore()
    const client = fake.client()
    let arm = false
    const asking: ChatKeysClient = {
      ...client,
      chatLink: async linkId => {
        const link = await client.chatLink(linkId)
        if (arm && link.declined !== true && !link.approved && !link.expired) {
          const stored = fake.links.find(item => item.id === linkId)
          if (stored != null) stored.declined = true
        }
        return link
      }
    }
    const screen = (
      <LinkDeviceScreen
        client={asking}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
        onDone={() => undefined}
      />
    )
    await render(screen)
    await until('the code', () => text().includes('Waiting for approval'))
    await act(async () => {
      root?.unmount()
    })
    arm = true
    await render(screen)
    await until('the decline', () => button('Ask again') != null)
    expect(fake.calls.filter(name => name === 'requestChatLink')).length(1)
    expect(fake.links).length(1)
    expect(store.record().pendingLinkId).equals(fake.links[0].id)
  })
})

/**
 * The app's one client, kept across sign-out and the next sign-in: like the
 * session cookie, it speaks for whoever is signed in now (`signed.in`),
 * whichever user the caller names.
 */
function sessionClient(signed: { in: FakeKeys }): ChatKeysClient {
  const clients = new Map<FakeKeys, ChatKeysClient>()
  const now = (): Record<string, (...args: unknown[]) => Promise<unknown>> => {
    let client = clients.get(signed.in)
    if (client == null) {
      client = signed.in.client()
      clients.set(signed.in, client)
    }
    return client as never
  }
  return Object.fromEntries(
    Object.keys(new FakeKeys().client()).map(name => [
      name,
      async (...args: unknown[]) => await now()[name](...args)
    ])
  ) as unknown as ChatKeysClient
}

/** What `work` was refused with, or undefined if it went through. */
async function refusal(work: Promise<unknown>): Promise<unknown> {
  return await work.then(
    () => undefined,
    (error: unknown) => error
  )
}

describe('chat setup through a change of user', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(15000)

  it('starts Link this device again for the user signed in now, when the screen is kept', async function () {
    const before = new FakeKeys(BEFORE)
    before.withOtherDevice('Old phone')
    const after = new FakeKeys()
    after.withOtherDevice('Pixel 10')
    const signed = { in: before }
    const client = sessionClient(signed)
    const store = new MemoryStore()
    const screen = (userId: string): React.ReactElement => (
      <LinkDeviceScreen
        client={client}
        userId={userId}
        store={store}
        device={DEVICE}
        pollMs={40}
        onDone={() => undefined}
      />
    )
    await render(screen(BEFORE))
    await until('the first code', () => text().includes('Waiting for'))
    // Signed out, which wipes the keys, and the next user signed in.
    await store.wipe(BEFORE)
    signed.in = after
    await rerender(screen(USER))
    await until('their request', () => after.links.length === 1)
    const record = store.record()
    expect(record.userId).equals(USER)
    expect(record.pendingLinkId).equals(after.links[0].id)
    const code = linkCode(record.device.box.publicKey, after.links[0].id)
    await until('their code', () => labelled(`Six-digit code ${code}`) != null)
    after.approve(after.links[0].id)
    await until('linked', () => text().includes('This device is linked.'))
    expect(after.calls.filter(name => name === 'registerChatDevice')).length(1)
    expect(after.calls.filter(name => name === 'requestChatLink')).length(1)
    expect(store.record().identity?.id).equals(after.identity?.id)
  })

  it('opens Chat devices again for the user signed in now, when the screen is kept', async function () {
    const before = new FakeKeys(BEFORE)
    const after = new FakeKeys()
    const signed = { in: before }
    const client = sessionClient(signed)
    const store = new MemoryStore()
    const screen = (userId: string): React.ReactElement => (
      <ChatDevicesScreen
        client={client}
        userId={userId}
        store={store}
        device={DEVICE}
        pollMs={40}
      />
    )
    await render(screen(BEFORE))
    await until('the first list', () => text().includes('YOUR DEVICES'))
    await store.wipe(BEFORE)
    signed.in = after
    await rerender(screen(USER))
    await until('their list', () => after.calls.includes('enrolChat'))
    await until('the list', () => text().includes('YOUR DEVICES'))
    expect(store.record().userId).equals(USER)
    expect(after.devices).length(1)
    expect(store.wiped).equals(1)
  })

  it('leaves the store and the server alone for a user who has signed out', async function () {
    const after = new FakeKeys()
    after.withOtherDevice('Pixel 10')
    const client = sessionClient({ in: after })
    const store = new MemoryStore()
    const now = { client, store, userId: USER, device: DEVICE }
    const enrolled = await ensureEnrolled(now)
    expect(enrolled.state).equals('link')
    const asked = await startLink(now, enrolled.record)
    const kept = store.text
    // Work for the user before, still going: it names them, while the
    // client speaks for the user signed in now.
    const gone: ChatSetup = {
      client,
      store,
      userId: BEFORE,
      device: DEVICE,
      current: () => false
    }
    expect(await refusal(ensureEnrolled(gone))).instanceOf(StaleChatSetupError)
    expect(
      await refusal(
        startLink(gone, {
          ...asked.record,
          userId: BEFORE,
          pendingLinkId: undefined
        })
      )
    ).instanceOf(StaleChatSetupError)
    expect(store.text).equals(kept)
    expect(store.wiped).equals(0)
    expect(after.calls.filter(name => name === 'registerChatDevice')).length(1)
    expect(after.links).length(1)
  })

  it('enrols the user signed in now on their own, not through a run still going for the user before', async function () {
    const before = new FakeKeys(BEFORE)
    const after = new FakeKeys()
    const signed = { in: before }
    const client = sessionClient(signed)
    const store = new MemoryStore()
    let live = true
    const earlier: ChatSetup = {
      client,
      store,
      userId: BEFORE,
      device: DEVICE,
      current: () => live
    }
    await ensureEnrolled(earlier)
    // Signed out without the keys going, and the next user signed in.
    signed.in = after
    let release = (): void => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const going = refusal(
      ensureEnrolled({
        ...earlier,
        client: {
          ...client,
          myChatKeys: async () => {
            await held
            return await client.myChatKeys()
          }
        }
      })
    )
    await delay(10)
    live = false
    const next = ensureEnrolled({
      client,
      store,
      userId: USER,
      device: DEVICE
    })
    release()
    expect(await going).instanceOf(StaleChatSetupError)
    const enrolled = await next
    expect(enrolled.state).equals('ready')
    expect(enrolled.record.userId).equals(USER)
    expect(store.record().userId).equals(USER)
    expect(after.calls.filter(name => name === 'registerChatDevice')).length(1)
  })

  it('enrols the user signed in now even when the run for the user before fails', async function () {
    // The phone case: the user before's run outlives their session, so the
    // server refuses it, and the next user's start must not fail with it.
    const before = new FakeKeys(BEFORE)
    const after = new FakeKeys()
    const signed = { in: before }
    const client = sessionClient(signed)
    const store = new MemoryStore()
    await ensureEnrolled({ client, store, userId: BEFORE, device: DEVICE })
    signed.in = after
    let release = (): void => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const going = refusal(
      ensureEnrolled({
        client: {
          ...client,
          myChatKeys: async () => {
            await held
            throw new HttpError('unauthorized', 'Sign in to continue')
          }
        },
        store,
        userId: BEFORE,
        device: DEVICE
      })
    )
    await delay(10)
    const next = refusal(
      ensureEnrolled({ client, store, userId: USER, device: DEVICE })
    )
    release()
    expect(await going).instanceOf(HttpError)
    expect(await next).equals(undefined)
    expect(store.record().userId).equals(USER)
    expect(after.calls.filter(name => name === 'registerChatDevice')).length(1)
  })

  it('enrols nothing from an engine stopped at sign-out', async function () {
    const after = new FakeKeys()
    const client = sessionClient({ in: after })
    const store = new MemoryStore()
    await ensureEnrolled({ client, store, userId: USER, device: DEVICE })
    const kept = store.text
    const stopped = new ChatEngine({
      client: client as never,
      store,
      userId: BEFORE,
      device: DEVICE
    })
    stopped.stop()
    expect(await refusal(stopped.start())).instanceOf(StaleChatSetupError)

    // Stopped while it starts: it sets nothing up either.
    let release = (): void => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const slow: ChatKeysClient = {
      ...client,
      myChatKeys: async () => {
        await held
        return await client.myChatKeys()
      }
    }
    const starting = new ChatEngine({
      client: slow as never,
      store,
      userId: USER,
      device: DEVICE
    })
    const started = refusal(starting.start())
    await delay(10)
    starting.stop()
    release()
    expect(await started).instanceOf(StaleChatSetupError)
    expect(store.text).equals(kept)
    expect(store.wiped).equals(0)
    expect(after.calls.filter(name => name === 'registerChatDevice')).length(1)
  })

  it('puts nothing back once sign-out has wiped the keys', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    const client = sessionClient({ in: fake })
    const store = new MemoryStore()
    const engine = new ChatEngine({
      client: client as never,
      store,
      userId: USER,
      device: DEVICE
    })
    expect(await engine.start()).equals('link')
    const kept = store.text
    const { context } = engine as unknown as { context: EngineContext }
    // Sign-out, while the engine is still running: its work saves nothing
    // more, and enrols nothing. The record stays.
    await releaseChat(store)
    expect(store.text).equals(kept)
    expect(
      await refusal(
        context.keys.update(record => ({ ...record, pendingLinkId: 'clk_x' }))
      )
    ).instanceOf(StaleChatSetupError)
    expect(await refusal(context.refreshKeys())).instanceOf(StaleChatSetupError)
    expect(await refusal(engine.start())).instanceOf(StaleChatSetupError)
    expect(store.text).equals(kept)
    expect(fake.calls.filter(name => name === 'registerChatDevice')).length(1)
    const deviceId = store.record().deviceId
    // The next sign-in resumes the same record, with an engine of its own.
    const next = new ChatEngine({
      client: client as never,
      store,
      userId: USER,
      device: DEVICE
    })
    expect(await next.start()).equals('link')
    expect(store.record().userId).equals(USER)
    expect(store.record().deviceId).equals(deviceId)
  })

  it('keeps the next user’s record from a stopped engine’s key work', async function () {
    const after = new FakeKeys()
    const store = new MemoryStore()
    const enrolled = await ensureEnrolled({
      client: after.client(),
      store,
      userId: USER,
      device: DEVICE
    })
    const kept = store.text
    let live = true
    const keys = new KeyHolder(store, enrolled.record, () => live)
    await keys.update(record => ({ ...record, pendingLinkId: 'clk_kept' }))
    expect(store.record().pendingLinkId).equals('clk_kept')
    await store.save(recordFromJson(kept!))
    live = false
    expect(
      await refusal(
        keys.update(record => ({ ...record, pendingLinkId: 'clk_late' }))
      )
    ).instanceOf(StaleChatSetupError)
    expect(store.text).equals(kept)
  })

  it('stops waiting when an approved link cannot be installed, and tries again from what the store holds', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    const client = fake.client()
    let offline = false
    const flaky: ChatKeysClient = {
      ...client,
      chatLink: async linkId => {
        if (offline) throw new HttpError('offline', 'no')
        return await client.chatLink(linkId)
      }
    }
    const store = new MemoryStore()
    await render(
      <LinkDeviceScreen
        client={flaky}
        userId={USER}
        store={store}
        device={DEVICE}
        pollMs={40}
        onDone={() => undefined}
      />
    )
    await until('the code', () => text().includes('Waiting for approval'))
    // No connection for a while: it keeps waiting.
    offline = true
    await settle(150)
    expect(text()).contains('Waiting for approval')
    offline = false
    // Something else moved this browser on to a device of its own, with a
    // request of its own, and the other device approved both.
    const shown = store.record()
    await store.wipe(USER)
    const now = { client, store, userId: USER, device: DEVICE }
    const moved = await ensureEnrolled(now)
    await startLink(now, moved.record)
    fake.approve(shown.pendingLinkId!)
    fake.approve(store.record().pendingLinkId!)
    // The request on screen is approved, but its device is no longer the
    // session's, so its keys cannot be opened.
    await until('the failure', () => text().includes('could not be loaded'))
    await press('Try again')
    await until('linked', () => text().includes('This device is linked.'))
    expect(store.record().identity?.id).equals(fake.identity?.id)
  })
})

describe('the account screen’s chat', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(15000)

  const session: Session = {
    token: '',
    expiresAt: '',
    user: {
      id: USER,
      gumboId: 7,
      displayName: 'Blair B',
      email: undefined,
      isAdmin: false,
      avatarUrl: null
    }
  }

  /** The account screen's client: the fake's chat keys, and account
   * settings and API keys that never arrive (this suite is about chat). */
  const accountClient = (keys: ChatKeysClient): TeamStationClient =>
    ({
      ...keys,
      accountSettings: async () => await new Promise<never>(() => {}),
      apiKeys: async () => await new Promise<never>(() => {})
    }) as unknown as TeamStationClient

  it('opens Chat devices, and signs out only after this device leaves chat', async function () {
    const log: string[] = []
    const fake = new FakeKeys()
    const store = new MemoryStore(log)
    // This device enrolled earlier.
    await ensureEnrolled({
      client: fake.client(),
      store,
      userId: USER,
      device: DEVICE
    })
    let opened = 0
    await render(
      <AccountScreen
        session={session}
        client={accountClient(fake.client(log))}
        chatStore={store}
        onChatDevices={() => {
          opened += 1
        }}
        onSignOut={() => {
          log.push('signOut')
        }}
      />
    )
    await press('Chat devices, The devices that can read your chats')
    expect(opened).equals(1)
    const kept = store.text
    await press('Sign out')
    await until('the sign-out', () => log.includes('signOut'))
    expect(log).deep.equals(['signOut'])
    expect(store.text).equals(kept)
    expect(fake.devices[0].revokedAt).equals(null)
  })

  it('signs out at once with nothing stored, and offers Chat devices only with a way there', async function () {
    let signedOut = 0
    await render(
      <AccountScreen
        session={session}
        client={accountClient(new FakeKeys().client())}
        chatStore={new MemoryStore([])}
        onSignOut={() => {
          signedOut += 1
        }}
      />
    )
    expect(text()).not.contains('Chat devices')
    await press('Sign out')
    await until('the sign-out', () => signedOut === 1)
  })
})

describe('how a device names itself', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('reads the browser and system from the user agent', function () {
    const mac =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
    expect(browserName(mac)).equals('Chrome on macOS')
    expect(browserName(`${mac} Edg/141.0`)).equals('Edge on macOS')
    expect(
      browserName(
        'Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0'
      )
    ).equals('Firefox on Windows')
    expect(
      browserName(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
      )
    ).equals('Safari on iOS')
    expect(
      browserName(
        'Mozilla/5.0 (Linux; Android 15) Chrome/141.0 Mobile Safari/537.36'
      )
    ).equals('Chrome on Android')
    expect(browserName('Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0')).equals(
      'Chrome on Linux'
    )
    expect(browserName('curl/8')).equals('A browser')
    expect(thisDevice().platform).equals('web')
    expect(thisDevice().name).equals(browserName(navigator.userAgent))
  })

  it('names a phone by its kind, or its maker and model', function () {
    const platform = Platform as unknown as {
      OS: string
      constants?: Record<string, unknown>
    }
    const held = { OS: platform.OS, constants: platform.constants }
    try {
      platform.OS = 'ios'
      platform.constants = { interfaceIdiom: 'phone' }
      expect(phoneDevice()).deep.equals({ name: 'iPhone', platform: 'ios' })
      platform.constants = { interfaceIdiom: 'pad' }
      expect(phoneDevice()).deep.equals({ name: 'iPad', platform: 'ios' })
      platform.OS = 'android'
      platform.constants = { Brand: 'google', Model: 'Pixel 10' }
      expect(phoneDevice()).deep.equals({
        name: 'google Pixel 10',
        platform: 'android'
      })
      platform.constants = { Brand: '', Model: '' }
      expect(phoneDevice()).deep.equals({
        name: 'Android',
        platform: 'android'
      })
    } finally {
      platform.OS = held.OS
      platform.constants = held.constants
    }
  })
})

describe('chat devices in the app', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(15000)
  const originalFetch = globalThis.fetch
  const heldIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')

  afterEach(function () {
    globalThis.fetch = originalFetch
    if (heldIndexedDB == null) {
      delete (globalThis as { indexedDB?: unknown }).indexedDB
    } else Object.defineProperty(globalThis, 'indexedDB', heldIndexedDB)
  })

  /**
   * The API as a signed-in user, with the chat key routes answered by
   * `fake`. Every call is logged as `METHOD /path`.
   */
  function fakeApi(
    fake: FakeKeys,
    more?: (method: string, path: string, body: unknown) => unknown
  ): string[] {
    // The browser's own key store, on an IndexedDB of this test's.
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: new IDBFactory()
    })
    const asked: string[] = []
    const client = fake.client()
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const path = url.split('?')[0].replace(/^.*\/api\/v1/, '')
      const method = init?.method ?? 'GET'
      asked.push(`${method} ${path}`)
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      const user = { id: USER, displayName: 'Blair B', isAdmin: false }
      const answer = async (
        work: () => Promise<unknown>
      ): Promise<Response> => {
        try {
          return Response.json(await work())
        } catch (error) {
          if (!(error instanceof HttpError)) throw error
          return Response.json(error.toApiError(), { status: error.status })
        }
      }
      const parts = path.split('/')
      if (path === '/auth/me') return Response.json(user)
      if (path === '/auth/logout') return Response.json({ ok: true })
      if (path === '/me/roles') return Response.json({ teams: {} })
      if (path === '/chat/devices') {
        return await answer(async () =>
          method === 'POST'
            ? await client.registerChatDevice(body)
            : await client.chatDevices()
        )
      }
      if (parts[1] === 'chat' && parts[2] === 'devices') {
        return await answer(async () => await client.revokeChatDevice(parts[3]))
      }
      if (path === '/chat/identity') {
        return await answer(async () => await client.enrolChat(body))
      }
      if (path === '/chat/me/keys') {
        return await answer(async () => await client.myChatKeys())
      }
      if (path === '/chat/links') {
        return await answer(async () =>
          method === 'POST'
            ? await client.requestChatLink()
            : await client.chatLinks()
        )
      }
      if (parts[1] === 'chat' && parts[2] === 'links') {
        return await answer(async () => await client.chatLink(parts[3]))
      }
      const extra = more?.(method, path, body)
      if (extra !== undefined) return Response.json(extra)
      return Response.json([])
    }
    return asked
  }

  it('enrols at /chat/devices, and the account screen’s row opens it', async function () {
    const fake = new FakeKeys()
    fakeApi(fake)
    showRoute({ name: 'chatDevices' }, true)
    await render(<App />)
    await until('the list', () => text().includes('YOUR DEVICES'))
    expect(currentRoute()).deep.equals({ name: 'chatDevices' })
    expect(text()).contains('Chat devices')
    expect(text()).contains('(this device)')
    expect(fake.calls).includes('enrolChat')
    await act(async () => {
      root?.unmount()
    })

    showRoute({ name: 'account' }, true)
    await render(<App />)
    await until('the account', () => text().includes('Sign out'))
    await press('Chat devices, The devices that can read your chats')
    await until('the list', () => text().includes('YOUR DEVICES'))
    expect(currentRoute()).deep.equals({ name: 'chatDevices' })
  })

  it('links at /chat/link and then shows Chat devices in its place', async function () {
    const fake = new FakeKeys()
    fake.withOtherDevice('Pixel 10')
    fakeApi(fake)
    showRoute({ name: 'chatLink' }, true)
    await render(<App />)
    await until('the code', () => text().includes('Waiting for approval'))
    expect(currentRoute()).deep.equals({ name: 'chatLink' })
    fake.approve(fake.links[0].id)
    await until(
      'the devices',
      () => text().includes('YOUR DEVICES'),
      LINK_POLL_MS * 3
    )
    expect(currentRoute()).deep.equals({ name: 'chatDevices' })
  })

  it('signs out after removing this device from chat', async function () {
    const fake = new FakeKeys()
    const asked = fakeApi(fake)
    showRoute({ name: 'chatDevices' }, true)
    await render(<App />)
    await until('the list', () => text().includes('YOUR DEVICES'))
    await act(async () => {
      root?.unmount()
    })
    showRoute({ name: 'account' }, true)
    await render(<App />)
    await until('the account', () => text().includes('Sign out'))
    await press('Sign out')
    await until('signed out', () => asked.includes('POST /auth/logout'))
    expect(asked.some(call => call.startsWith('DELETE /chat/devices/'))).equals(
      false
    )
    expect(await keyStore.exists(USER)).equals(true)
    expect(fake.devices[0].revokedAt).equals(null)
  })

  it('clears chat before switching OAuth accounts even when revocation ends the session', async function () {
    const fake = new FakeKeys()
    const asked = fakeApi(fake)
    const fetchApi = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      if (input === '/oauth/approve/test-approval/details') {
        return Response.json({ clientName: 'Fixture app', scopes: ['openid'] })
      }
      const answer = await fetchApi(input, init)
      if (typeof input === 'string' && input.endsWith('/auth/logout')) {
        return Response.json({ error: 'unauthorized' }, { status: 401 })
      }
      return answer
    }
    showRoute({ name: 'chatDevices' }, true)
    await render(<App />)
    await until('the list', () => text().includes('YOUR DEVICES'))
    expect(await keyStore.exists(USER)).equals(true)
    await act(async () => {
      root?.unmount()
    })
    showRoute({ name: 'oauthApprove', uid: 'test-approval' }, true)
    await render(<App />)
    await until('approval', () => text().includes('Use a different account'))
    await press('Use a different account')
    await until('sign in', () => currentRoute().name === 'signIn')
    expect(await keyStore.exists(USER)).equals(true)
    expect(fake.devices[0].revokedAt).equals(null)
    expect(asked.some(call => call.startsWith('DELETE /chat/devices/'))).equals(
      false
    )
    expect(asked.includes('POST /auth/logout')).equals(true)
  })

  /** The chat routes' answers: a list, an empty chat, and a new DM. */
  function chats(
    list: Array<Record<string, unknown>>
  ): (method: string, path: string, body: unknown) => unknown {
    return (method, path) => {
      if (path === '/chat/conversations') return list
      if (path === '/chat/grants') return []
      if (path === '/chat/dm-candidates') {
        return [
          { userId: userIdOfGumbo(8), shortName: 'Pat P', avatarUrl: null }
        ]
      }
      if (path === '/chat/dms' && method === 'POST') return list[0]
      const parts = path.split('/')
      if (parts[2] === 'conversations' && parts[4] === 'members') {
        return [
          {
            userId: USER,
            shortName: 'Blair B',
            avatarUrl: null,
            label: 'Parent',
            isModerator: false,
            isApprover: false,
            eligible: true,
            hasIdentity: true,
            identityKey: null,
            generation: 1
          }
        ]
      }
      if (parts[2] === 'conversations' && parts[4] === 'epochs') {
        return {
          latest: 0,
          needsRotation: false,
          noHolder: false,
          epochs: [],
          boxes: []
        }
      }
      return undefined
    }
  }

  const summary = (over: Record<string, unknown>): Record<string, unknown> => ({
    id: 'cnv_hawks',
    kind: 'teamMembers',
    title: 'Hawks Members',
    scope: { type: 'team', id: 'tem_hawks' },
    scopeName: 'Hawks',
    lastSeq: 0,
    lastMessageAt: null,
    unread: 0,
    canPost: true,
    canModerate: false,
    locked: false,
    noHolder: false,
    closed: false,
    memberCount: 3,
    ...over
  })

  it('has a Chat tab with an unread dot, a list, a chat and its members', async function () {
    const fake = new FakeKeys()
    fakeApi(fake, chats([summary({ unread: 2 })]))
    showRoute({ name: 'chat' }, true)
    await render(<App />)
    await until(
      'the list',
      () =>
        document.querySelector(
          '[role="button"][aria-label^="Hawks Members, "]'
        ) != null
    )
    expect(currentRoute()).deep.equals({ name: 'chat' })
    expect(document.querySelector('[data-testid="chat-unread"]')).not.equals(
      null
    )
    expect(text()).contains('New message')
    await press('Hawks Members')
    await until('the chat', () => text().includes('No messages yet'))
    expect(currentRoute()).deep.equals({
      name: 'conversation',
      conversationId: 'cnv_hawks'
    })
    await press('Hawks, Team Members')
    await until(
      'the members',
      () => document.querySelector('[data-testid="chat-info-members"]') != null
    )
    expect(currentRoute()).deep.equals({
      name: 'chatInfo',
      conversationId: 'cnv_hawks'
    })
  })

  for (const [width, player] of [
    [1200, false],
    [1440, false],
    [390, false],
    [390, true]
  ] as const) {
    it(`person Message returns directly to its ${player ? 'player' : 'person'} profile at width ${width}`, async function () {
      const viewport = await windowSize(width)
      const recipient = userIdOfGumbo(203)
      const dm = summary({
        id: 'cnv_profile',
        kind: 'dm',
        title: 'Mike T',
        scope: null,
        scopeName: null
      })
      const route = player
        ? ({ name: 'player', userId: recipient } as const)
        : ({
            name: 'person',
            kind: 'team',
            id: 'tem_demo',
            userId: recipient
          } as const)
      let creates = 0
      fakeApi(new FakeKeys(), (method, path, body) => {
        if (path === `/players/${recipient}`)
          return {
            userId: recipient,
            name: 'Mike Trout',
            bats: null,
            throws: null,
            teams: []
          }
        if (path === `/players/${recipient}/highlights`)
          return { highlights: [], nextBefore: null, withoutVideo: 0 }
        if (path === `/teams/tem_demo/people/${recipient}`)
          return {
            context: { kind: 'team', id: 'tem_demo', name: 'Demo Team' },
            person: {
              userId: recipient,
              gumboId: 203,
              shortName: 'Mike T',
              fullName: 'Mike Trout',
              avatarUrl: null,
              canHoldRoles: true
            },
            guardianOf: [],
            sections: [],
            viewer: { manages: true, admin: false }
          }
        if (path.startsWith('/chat/dm-reach')) return { reach: 'direct' }
        if (path === '/chat/dms' && method === 'POST') {
          expect(body).deep.equals({ userIds: [recipient] })
          creates++
          return dm
        }
        return chats(creates === 0 ? [] : [dm])(method, path, body)
      })
      try {
        showRoute(route, true)
        await render(<App />)
        await until(
          'profile Message',
          () => document.querySelector('[data-testid="person-message"]') != null
        )
        await press('Message Mike Trout')
        await until('direct conversation', () =>
          text().includes('No messages yet')
        )
        expect(currentRoute()).deep.equals({
          name: 'conversation',
          conversationId: dm.id
        })
        expect(creates).equals(1)
        await press('Back')
        await until(
          'original profile',
          () => currentRoute().name === route.name
        )
        expect(currentRoute()).deep.equals(route)
        expect(text()).contains('Mike Trout')
      } finally {
        await act(async () => root?.unmount())
        root = undefined
        await viewport.restore()
      }
    })
  }

  for (const [width, retained, nested] of [
    [1200, false, false],
    [1216, false, false],
    [1440, true, false],
    [1440, false, true],
    [390, false, false],
    [1200, true, false],
    [1200, false, true]
  ] as const) {
    it(`entity chat workspace returns to its Search origin at width ${width}${retained ? ' with another retained workspace' : ''}${nested ? ' through a nested division workspace' : ''}`, async function () {
      // Each draws the whole app several times over, which on a busy machine
      // takes longer than the suite's limit.
      this.timeout(45000)
      const wide = await windowSize(width)
      const group = {
        kind: 'league',
        id: 'league_demo',
        name: 'Demo League',
        imageUrl: null,
        locality: null
      }
      const first = summary({
        id: 'cnv_first',
        kind: 'leagueOrg',
        title: 'Demo Org',
        scope: { type: 'league', id: group.id },
        scopeName: group.name
      })
      const second = summary({
        id: 'cnv_second',
        title: 'Other Members',
        kind: 'divisionStaff',
        scope: { type: 'division', id: 'division_demo' },
        scopeName: 'Demo Division'
      })
      const dm = summary({
        id: 'cnv_dm',
        kind: 'dm',
        title: 'Pat P',
        scope: null,
        scopeName: null
      })
      let pendingDm: Promise<unknown> | undefined
      fakeApi(new FakeKeys(), (method, path, body) => {
        if (nested && path === '/me/notifications')
          return {
            items: [
              {
                id: 'n_demo',
                requestId: 'n_demo',
                type: 'schedulePublished',
                title: 'Demo schedule',
                description: '',
                sentAt: '2026-01-01T00:00:00Z',
                expiresAt: '2027-01-01T00:00:00Z',
                status: 'pending',
                canAct: false,
                canWithdraw: false,
                canResend: false,
                viewed: false,
                divisionId: 'division_demo'
              }
            ],
            hasPending: true,
            nextCursor: null
          }
        if (path === '/leagues') return [group]
        if (
          path === '/leagues/league_demo' ||
          path === '/divisions/division_demo'
        )
          return {
            group:
              path === '/divisions/division_demo'
                ? {
                    ...group,
                    kind: 'division',
                    id: 'division_demo',
                    name: 'Demo Division'
                  }
                : group,
            parents: [],
            children: [],
            participatingDivisions: [],
            competingTeams: [],
            games: [],
            staff: [],
            canViewPrivate: false,
            canManage: false,
            canSeePeople: true,
            nonMemberView: true
          }
        if (path === '/chat/dms' && method === 'POST') return pendingDm ?? dm
        return chats([first, second, dm])(method, path, body)
      })
      const click = async (selector: string): Promise<void> => {
        await until(selector, () => document.querySelector(selector) != null)
        await act(async () => {
          document.querySelector<HTMLElement>(selector)!.click()
        })
        await settle()
      }
      const source = '/groups/league/league_demo?tab=chats'
      const searchServer = new FakeSearchServer(() => ({
        results: [
          {
            kind: 'league',
            id: group.id,
            name: group.name,
            imageUrl: null,
            cityLine: null,
            associations: '',
            follow: null
          }
        ]
      }))
      /** Types a league's name into the Search tab's field. */
      const searchLeague = async (): Promise<void> => {
        await until(
          'search field',
          () =>
            document.querySelector(
              `input[aria-label="${SEARCH_PLACEHOLDER}"]`
            ) != null
        )
        await act(async () => {
          const input = document.querySelector<HTMLInputElement>(
            `input[aria-label="${SEARCH_PLACEHOLDER}"]`
          )!
          Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          )!.set!.call(
            input,
            input.value === 'Demo League' ? 'Demo Leagu' : 'Demo League'
          )
          input.dispatchEvent(new window.Event('input', { bubbles: true }))
          await delay(20)
        })
      }
      try {
        showRoute(
          retained
            ? { name: 'group', kind: 'league', id: group.id, tab: 'chats' }
            : { name: 'discover', kind: 'league' },
          true
        )
        await render(<App searchSocketFactory={searchServer.factory} />)
        if (retained) {
          await click('[data-testid="entity-chat-cnv_first"]')
          await click('[role="tab"][aria-label="Search"]')
        }
        await searchLeague()
        await until('league result', () => button('Open Demo League') != null)
        await press('Open Demo League')
        await click('[role="tab"][aria-label="Chats"]')
        const selected = document.querySelector(
          '[role="tab"][aria-label="Search"]'
        )!.innerHTML
        const open = async (): Promise<void> => {
          await click('[data-testid="entity-chat-cnv_first"]')
          await until('conversation', () => text().includes('No messages yet'))
          expect(
            document.querySelector('[role="tab"][aria-label="Search"]')!
              .innerHTML
          ).equals(selected)
        }
        const origin = async (): Promise<void> => {
          await until('source address', () => locationPath() === source)
          await until(
            'source rows',
            () =>
              document.querySelector('[data-testid="entity-chat-cnv_first"]') !=
              null
          )
        }
        await open()
        if (nested) {
          await press('Account, Blair B')
          await until('menu', () => button('Notifications') != null)
          await press('Notifications')
          await until('division notice', () => button('Demo schedule') != null)
          await press('Demo schedule')
          await click('[role="tab"][aria-label="Chats"]')
          await click('[data-testid="entity-chat-cnv_second"]')
          await until('nested chat', () => text().includes('No messages yet'))
          await press('New message')
          await until(
            'nested DM candidates',
            () => button('Pick Pat P') != null
          )
          await press('Pick Pat P')
          await press('Start conversation')
          await until('nested DM', () => locationPath() === '/chat/cnv_dm')
          await settle()
          await press('Back')
          const divisionSource = '/groups/division/division_demo?tab=chats'
          await until('nearest origin', () => locationPath() === divisionSource)
          expect(
            document.querySelector('[data-testid="entity-chat-cnv_second"]')
          ).not.equals(null)
          await act(async () => {
            window.history.forward()
          })
          await until(
            'nested DM Forward',
            () => locationPath() === '/chat/cnv_dm'
          )
          await press('Back')
          await until(
            'nearest origin again',
            () => locationPath() === divisionSource
          )
          expect(
            document.querySelector('[role="tab"][aria-label="Search"]')!
              .innerHTML
          ).equals(selected)
          return
        }
        if (retained) {
          for (const owner of ['Home', 'Search', 'Home']) {
            await click(`[role="tab"][aria-label="${owner}"]`)
            await press('New message')
            await until(
              'retained-tab DM candidates',
              () => button('Pick Pat P') != null
            )
            await press('Pick Pat P')
            await press('Start conversation')
            await until(
              'retained-tab DM address',
              () => window.location.pathname === '/chat/cnv_dm'
            )
            await settle()
          }
          await click('[role="tab"][aria-label="Search"]')
          await press('Back')
          await origin()
          const sourcePosition = window.history.state.tsRouteIndex
          await act(async () => {
            window.history.back()
          })
          await until(
            'previous tab entry',
            () => window.history.state.tsRouteIndex !== sourcePosition
          )
          await act(async () => {
            window.history.forward()
          })
          await until(
            'forward source entry',
            () => window.history.state.tsRouteIndex === sourcePosition
          )
          await settle()
          await origin()
          expect(
            document.querySelector('[role="tab"][aria-label="Search"]')!
              .innerHTML
          ).equals(selected)
          await press('Back')
          await until(
            'retained Search root',
            () => currentRoute().name === 'discover'
          )
          return
        }
        await click('[role="tab"][aria-label="Home"]')
        await click('[role="tab"][aria-label="Search"]')
        await press('Back')
        await origin()
        await act(async () => {
          window.history.back()
        })
        await until('previous address', () => locationPath() !== source)
        await act(async () => {
          window.history.forward()
        })
        await origin()
        expect(
          document.querySelector('[role="tab"][aria-label="Search"]')!.innerHTML
        ).equals(selected)
        await act(async () => {
          window.history.forward()
        })
        await until(
          'forward conversation',
          () => currentRoute().name === 'conversation'
        )
        await until('forward content', () => text().includes('No messages yet'))
        await act(async () => {
          window.history.back()
        })
        await origin()
        await open()
        await press('Demo League, League Org')
        await until('info', () => currentRoute().name === 'chatInfo')
        await press('Back')
        await until(
          'workspace again',
          () => currentRoute().name === 'conversation'
        )
        if (width >= 960) {
          await press('Demo Division')
          await until(
            'second conversation',
            () => window.location.pathname === '/chat/cnv_second'
          )
        }
        await press('Back')
        await origin()
        // A new push after Back must not restore a stale Forward visit.
        await open()
        // New message lives in the wide sidebar; complete after narrowing too.
        const expanded = await windowSize(1200)
        try {
          await press('New message')
          await until('DM candidates', () => button('Pick Pat P') != null)
          await click('[role="tab"][aria-label="Home"]')
          await click('[role="tab"][aria-label="Search"]')
          await until('retained DM form', () => button('Pick Pat P') != null)
          const completionSize = await windowSize(width)
          try {
            if (width === 1200) {
              let complete!: () => void
              pendingDm = new Promise(resolve => {
                complete = () => {
                  resolve(dm)
                }
              })
              await press('Pick Pat P')
              await press('Start conversation')
              await click('[role="tab"][aria-label="Home"]')
              const awayPath = locationPath()
              const awayIndex = window.history.state.tsRouteIndex
              await act(async () => {
                complete()
              })
              await settle(100)
              expect(locationPath()).equals(awayPath)
              expect(window.history.state.tsRouteIndex).equals(awayIndex)
              pendingDm = undefined
              await click('[role="tab"][aria-label="Search"]')
              await until(
                'returned DM form',
                () => button('Pick Pat P') != null
              )
            }
            await press('Pick Pat P')
            await press('Start conversation')
            await until(
              'new DM',
              () => window.location.pathname === '/chat/cnv_dm'
            )
            await settle()
            await act(async () => {
              window.history.back()
            })
            await origin()
            await act(async () => {
              window.history.forward()
            })
            await until(
              'completed DM on Forward',
              () => window.location.pathname === '/chat/cnv_dm'
            )
            await act(async () => {
              window.history.forward()
            })
            await settle()
            expect(window.location.pathname).equals('/chat/cnv_dm')
            await press('Back')
            await origin()
          } finally {
            await completionSize.restore()
          }
        } finally {
          await expanded.restore()
        }
        await press('Back')
        await until('Search root', () => currentRoute().name === 'discover')
        if (width === 390) {
          await searchLeague()
          await until(
            'league result again',
            () => button('Open Demo League') != null
          )
          await press('Open Demo League')
          await click('[role="tab"][aria-label="Chats"]')
          await open()
          await press('Account, Blair B')
          // In the panel, because `button` also takes the picture's own label.
          const accountRow = (): HTMLElement | null =>
            document.querySelector<HTMLElement>(
              '[data-testid="header-menu-panel"] [aria-label="Account"]'
            )
          await until('menu', () => accountRow() != null)
          await act(async () => {
            accountRow()!.click()
            await delay(20)
          })
          await until('account', () => text().includes('Sign out'))
          await press('Sign out')
          await until('signed out', () =>
            text().includes('Sign in to TeamStation')
          )
          await act(async () => {
            window.history.back()
          })
          await until(
            'old conversation address',
            () => currentRoute().name === 'conversation'
          )
          await settle()
          // A prior session's visit must use the cold Chat route, never restore
          // its private Search stack or its remembered entity page.
          expect(
            document.querySelector('[role="tab"][aria-label="Search"]')!
              .innerHTML
          ).not.equals(selected)
          expect(
            document.querySelector('[data-testid="chat-message-pane"]')
          ).equals(null)
        }
      } finally {
        await wide.restore()
      }
    })
  }

  it('starts a DM at /chat/new, which takes the form’s place', async function () {
    const fake = new FakeKeys()
    const dm = summary({
      id: 'cnv_dm',
      kind: 'dm',
      title: null,
      scope: null,
      scopeName: null,
      memberCount: 2
    })
    fakeApi(fake, chats([dm]))
    showRoute({ name: 'chatNew' }, true)
    await render(<App />)
    await until('the candidates', () => text().includes('Pat P'))
    await press('Pick Pat P')
    await press('Start conversation')
    await until('the chat', () => text().includes('No messages yet'))
    expect(currentRoute()).deep.equals({
      name: 'conversation',
      conversationId: 'cnv_dm'
    })
  })

  it('opens a DM’s members by address, and leaves it for the list', async function () {
    const fake = new FakeKeys()
    const dm = summary({
      id: 'cnv_dm',
      kind: 'dm',
      title: null,
      scope: null,
      scopeName: null,
      memberCount: 2
    })
    const asked = fakeApi(fake, (method, path, body) =>
      path === '/chat/dms/cnv_dm/members/me'
        ? { closed: false }
        : chats([dm])(method, path, body)
    )
    showRoute({ name: 'chatMembers', conversationId: 'cnv_dm' }, true)
    await render(<App />)
    await until('the members', () => text().includes('Leave this conversation'))
    await press('Leave this conversation')
    await until('the list', () => currentRoute().name === 'chat')
    expect(asked).includes('DELETE /chat/dms/cnv_dm/members/me')
    expect(currentRoute()).deep.equals({ name: 'chat' })
  })

  it('keeps league chats off Home and opens them from Chats', async function () {
    const fake = new FakeKeys()
    const asked = fakeApi(
      fake,
      chats([
        summary({
          id: 'cnv_org',
          kind: 'leagueOrg',
          title: 'QPLL Org',
          scope: { type: 'league', id: 'lea_qpll' },
          scopeName: 'QPLL'
        })
      ])
    )
    showRoute({ name: 'home' }, true)
    await render(<App />)
    await until('chat summaries', () =>
      asked.includes('GET /chat/conversations')
    )
    expect(text()).not.contains('QPLL Org')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="tab"][aria-label="Chat"]')!
        .click()
    })
    await until('the chat list', () => text().includes('QPLL'))
    await press('QPLL Org')
    await until('the chat', () => text().includes('No messages yet'))
    expect(currentRoute()).deep.equals({
      name: 'conversation',
      conversationId: 'cnv_org'
    })
    expect(document.querySelector('[data-testid="chat-unread"]')).equals(null)
  })

  it('opens a chat and its members by address, and the browser’s Back leaves New message for the list', async function () {
    const fake = new FakeKeys()
    fakeApi(fake, chats([summary({})]))
    showRoute({ name: 'conversation', conversationId: 'cnv_hawks' }, true)
    await render(<App />)
    await until('the chat', () => text().includes('No messages yet'))
    expect(currentRoute()).deep.equals({
      name: 'conversation',
      conversationId: 'cnv_hawks'
    })
    await act(async () => {
      root?.unmount()
    })

    showRoute({ name: 'chatMembers', conversationId: 'cnv_hawks' }, true)
    await render(<App />)
    await until(
      'the members',
      () => document.querySelector('[data-testid="chat-info-members"]') != null
    )
    await act(async () => {
      root?.unmount()
    })

    showRoute({ name: 'chat' }, true)
    await render(<App />)
    await until('the list', () => button('Hawks Members') != null)
    await press('New message')
    await until('the form', () => currentRoute().name === 'chatNew')
    await act(async () => {
      window.history.back()
    })
    await until('the list again', () => currentRoute().name === 'chat')
    await until('its rows', () => button('Hawks Members') != null)
  })

  it('marks unread chats on the Chat tab in the wide header', async function () {
    const fake = new FakeKeys()
    fakeApi(fake, chats([summary({ unread: 1 })]))
    const wide = await windowSize(1200)
    try {
      showRoute({ name: 'chat' }, true)
      await render(<App />)
      await until('the list', () => button('Hawks Members') != null)
      const tab = document.querySelector<HTMLElement>(
        '[role="tab"][aria-label="Chat"]'
      )
      expect(tab, 'the header’s Chat tab').not.equals(null)
      await until(
        'its dot',
        () => tab!.querySelector('[data-testid="chat-unread"]') != null
      )
    } finally {
      await wide.restore()
    }
  })

  it('moves between tabs from the wide header while signed out', async function () {
    globalThis.fetch = async input => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      return url.endsWith('/auth/me')
        ? Response.json({ error: 'unauthorized' }, { status: 401 })
        : Response.json([])
    }
    const wide = await windowSize(1200)
    try {
      showRoute({ name: 'home' }, true)
      await render(<App />)
      await until(
        'the header’s tabs',
        () =>
          document.querySelector('[role="tab"][aria-label="Search"]') != null
      )
      await act(async () => {
        document
          .querySelector<HTMLElement>('[role="tab"][aria-label="Search"]')!
          .click()
        await delay(20)
      })
      await until('search', () => currentRoute().name === 'discover')
    } finally {
      await wide.restore()
    }
  })

  it('opens the chat crypto bench in a served build without asking who is signed in', async function () {
    const asked: string[] = []
    globalThis.fetch = async input => {
      asked.push(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      )
      return Response.json([])
    }
    showRoute({ name: 'chatBench' }, true)
    expect(window.location.pathname).equals('/dev/chat-bench')
    await render(<App />)
    await until('the bench', () => text().includes('Chat crypto bench'))
    expect(currentRoute()).deep.equals({ name: 'chatBench' })
    expect(asked.filter(url => url.includes('/auth/me'))).deep.equals([])
  })
})
