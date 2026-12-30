import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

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
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { steadily } from '../../test/steadyClock'
import { windowSize } from '../../test/tessTestKit'
import { App } from '../App'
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
/** Whoever was signed in on this device before `USER`. */
const BEFORE = userIdOfGumbo(8)

const DEVICE = { name: 'Chrome on macOS', platform: 'web' as const }

describe('shared chat device approvals', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  this.timeout(15000)
  const controllers: DeviceApprovals[] = []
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
    await deciding.decide(pending.id, 'approve')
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
    const first = controller.decide(pending.id, 'approve')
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
    expect(await controller.decide(pending.id, 'approve')).equals(true)
    request(fake, 'clk_declined')
    expect(await controller.decide('clk_declined', 'decline')).equals(true)
    // Gone from the server's list: answered elsewhere.
    expect(await controller.decide('clk_declined', 'decline')).equals(false)

    const { approveChatLink, declineChatLink } = client
    request(fake, 'clk_late')
    for (const reason of ['linkApproved', 'linkDeclined', 'linkExpired']) {
      const refuse = async (): Promise<never> => {
        throw new HttpError('conflict', 'Too late', { reason })
      }
      client.approveChatLink = refuse
      client.declineChatLink = refuse
      for (const decision of ['approve', 'decline'] as const)
        expect(
          await controller.decide('clk_late', decision),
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
    expect(await controller.decide('clk_late', 'approve')).equals(false)
    release()
    expect(await first).equals(true)
    controller.stop()
    expect(await controller.decide('clk_late', 'approve')).equals(false)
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
          : controller.decide(pending.id, 'approve')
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
