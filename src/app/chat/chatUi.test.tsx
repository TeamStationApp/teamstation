import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import {
  asChatConversation,
  type ChatConversation,
  type ChatPerson,
  type IncludedAdult
} from '../../common/api'
import type { AttachmentRef } from '../../common/chatContent'
import {
  newDeviceKeys,
  newIdentityKey,
  newPukKey
} from '../../common/chatCrypto/keys'
import { HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { AttachmentView } from './AttachmentView'
import { chatStartFailure } from './chatCoreLog'
import {
  bytesUri,
  pickFiles,
  readPicked,
  releaseUri,
  saveFile
} from './chatFiles'
import { ChatGate } from './ChatGate'
import { ChatInfoScreen } from './ChatInfoScreen'
import { ChatLinks } from './ChatLinks'
import { ChatListScreen } from './ChatListScreen'
import { ChatSearchPane } from './ChatSearchPane'
import { ChatSearchSession } from './chatSearchSession'
import {
  chat,
  measureChatTestViewport,
  member,
  message,
  settleChatMessageActions,
  view
} from './chatViews.test.helpers'
import { TestComposer as Composer } from './composer.test.helpers'
import {
  type ConversationFiles,
  ConversationScreen
} from './ConversationScreen'
import { EMOJI, EMOJI_GROUPS, EmojiPicker, searchEmoji } from './EmojiPicker'
import type { MessageView } from './engine/apply'
import {
  ChatEngine,
  type ConversationListItem,
  type ConversationView,
  dmTitle,
  type GrantApproval
} from './engine/engine'
import type { ChatKeysClient } from './engine/links'
import type {
  ChatEngineEvent,
  ChatEngineListener,
  ChatMemory
} from './engine/store'
import { syncList } from './engine/sync'
import {
  type ChatKeyStore,
  newRecord,
  UnreadableKeyRecordError
} from './keyRecord'
import { NewDmScreen } from './NewDmScreen'
import { SafetyNumberScreen } from './SafetyNumberScreen'
import type { ChatScreenEngine } from './screenEngine'
import { swipeHandlers, SwipeToReply } from './SwipeToReply'

/**
 * U13, the screens: the chat list, a conversation (composer, banners,
 * long-press menu per role, read ticks, attachments), a new DM with the
 * SafeSport sheet, members with approvals, safety numbers, and the web's
 * attachment twin — each against a stand-in engine and client.
 */
let root: Root | undefined
let oldMatchMedia: PropertyDescriptor | undefined
let touchFixture = false
let restoreViewport: (() => void) | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  restoreViewport?.()
  restoreViewport = undefined
  if (touchFixture) {
    if (oldMatchMedia == null)
      delete (globalThis as { matchMedia?: unknown }).matchMedia
    else Object.defineProperty(globalThis, 'matchMedia', oldMatchMedia)
    touchFixture = false
  }
})

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const text = (): string => document.body.textContent ?? ''

async function render(element: React.ReactElement): Promise<void> {
  restoreViewport ??= measureChatTestViewport()
  if (!touchFixture) {
    oldMatchMedia = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {}
      })
    })
    touchFixture = true
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay(20)
  })
  await settleChatMessageActions()
}

async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await delay(ms)
  })
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 150; i++) {
    if (check()) return
    await settle(20)
  }
  throw new Error(`Timed out waiting for ${what}: ${text().slice(0, 400)}`)
}

/** The element labelled exactly so (jsdom's selectors trip on emoji). */
function labelled(label: string): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>('[aria-label]')].find(
      node => node.getAttribute('aria-label') === label
    ) ?? null
  )
}

const page = (): Window & typeof globalThis => document.defaultView!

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
  const found = button(label) ?? labelled(label) ?? undefined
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
  await settleChatMessageActions()
}

/** Types into a field the way React hears it. */
async function typeInto(label: string, value: string): Promise<void> {
  const field = labelled(label) as HTMLInputElement | HTMLTextAreaElement
  expect(field, label).not.equals(null)
  const proto =
    field instanceof page().HTMLTextAreaElement
      ? page().HTMLTextAreaElement.prototype
      : page().HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new (page().Event)('input', { bubbles: true }))
    await delay(20)
  })
}

/**
 * Holds the mouse on the words until the long press fires. Tried again a
 * time or two: a press another test left half done can swallow the first.
 */
async function longPress(words: string): Promise<void> {
  const node = [...document.querySelectorAll<HTMLElement>('div')].find(
    candidate =>
      candidate.textContent === words && candidate.children.length === 0
  )
  expect(node, words).not.equals(undefined)
  const menu = (): boolean =>
    [...document.querySelectorAll('[aria-label]')].some(found =>
      (found.getAttribute('aria-label') ?? '').startsWith('Message from ')
    )
  for (let attempt = 0; attempt < 3 && !menu(); attempt++) {
    await act(async () => {
      for (const type of ['mousedown', 'mouseup']) {
        node!.dispatchEvent(
          new (page().MouseEvent)(type, {
            bubbles: true,
            button: 0,
            buttons: type === 'mousedown' ? 1 : 0
          })
        )
        if (type === 'mousedown') await delay(600)
      }
      await delay(20)
    })
  }
}

/** A safety number: 60 digits. */
const SAFETY =
  'help layer drink return length country village brisk grief demise hint road sing helmet wheat minor'

/** A key client the gate never reaches, since the engine says ready. */
const unusedClient: ChatKeysClient = Object.create(null)

class FakeEngine implements ChatScreenEngine {
  list: ConversationListItem[] = []
  views = new Map<string, ConversationView>()
  calls: string[] = []
  listeners = new Set<ChatEngineListener>()
  waiting: GrantApproval[] = []
  startAs: 'ready' | 'link' | 'fail' = 'ready'
  /** What a start that fails throws. */
  startError: unknown = new Error('offline')
  /** Opens to refuse before one succeeds. */
  refuseOpens = 0
  failSend = false

  async start(): Promise<'ready' | 'link' | 'reset'> {
    this.calls.push('start')
    if (this.startAs === 'fail') throw this.startError
    return this.startAs
  }

  async refresh(): Promise<ConversationListItem[]> {
    this.calls.push('refresh')
    return this.list
  }

  conversations(): ConversationListItem[] {
    return this.list
  }

  subscribe(listener: ChatEngineListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(event: ChatEngineEvent): void {
    for (const listener of this.listeners) listener(event)
  }

  async open(id: string): Promise<ConversationView> {
    this.calls.push(`open ${id}`)
    if (this.refuseOpens > 0) {
      this.refuseOpens -= 1
      throw new Error('Not in chat')
    }
    const found = this.views.get(id)
    if (found == null) throw new Error('Not in chat')
    return found
  }

  close(id: string): void {
    this.calls.push(`close ${id}`)
  }

  view(id: string): ConversationView | undefined {
    return this.views.get(id)
  }

  async loadEarlier(id: string): Promise<ConversationView> {
    this.calls.push(`loadEarlier ${id}`)
    return this.views.get(id)!
  }

  private async sent(call: string): Promise<MessageView | undefined> {
    this.calls.push(call)
    if (this.failSend) throw new HttpError('conflict', 'no')
    return undefined
  }

  async sendText(
    id: string,
    body: string,
    options: { quoteId?: string } = {}
  ): Promise<MessageView | undefined> {
    return await this.sent(`send ${id} ${body} ${options.quoteId ?? '-'}`)
  }

  async attach(
    id: string,
    files: Array<{ fileName: string }>,
    body = '',
    options: { quoteId?: string } = {}
  ): Promise<MessageView | undefined> {
    return await this.sent(
      `attach ${id} ${files.map(file => file.fileName).join(',')} ${body} ${options.quoteId ?? '-'}`
    )
  }

  async react(
    id: string,
    target: string,
    emoji: string,
    remove = false
  ): Promise<void> {
    await this.sent(`react ${id} ${target} ${emoji} ${remove}`)
  }

  async edit(id: string, target: string, body: string): Promise<void> {
    await this.sent(`edit ${id} ${target} ${body}`)
  }

  async deleteMessage(id: string, target: string): Promise<void> {
    await this.sent(`delete ${id} ${target}`)
  }

  async moderatorDelete(id: string, target: string): Promise<void> {
    await this.sent(`moderatorDelete ${id} ${target}`)
  }

  async setBlocked(userId: string, blocked: boolean): Promise<void> {
    await this.sent(`block ${userId} ${String(blocked)}`)
  }

  async report(
    id: string,
    target: string
  ): Promise<{ id: string; verified: boolean }> {
    await this.sent(`report ${id} ${target}`)
    return { id: 'crp_1', verified: true }
  }

  async markRead(id: string): Promise<void> {
    this.calls.push(`markRead ${id}`)
  }

  typing(id: string): boolean {
    this.calls.push(`typing ${id}`)
    return true
  }

  async openAttachment(ref: AttachmentRef): Promise<Uint8Array> {
    this.calls.push(`openAttachment ${ref.fileName}`)
    if (ref.fileName.includes('broken')) throw new Error('digest')
    return new Uint8Array([1, 2, 3])
  }

  approvals(): GrantApproval[] {
    return this.waiting
  }

  async approve(requestId: number | string): Promise<void> {
    this.calls.push(`approve ${requestId}`)
    if (requestId === 99) throw new Error('refused')
    this.waiting = this.waiting.filter(
      approval => approval.requestId !== requestId
    )
  }

  async fillGrants(): Promise<number> {
    this.calls.push('fillGrants')
    return 0
  }

  async safetyNumber(userId: string): Promise<string | undefined> {
    if (userId === userIdOfGumbo(404)) throw new Error('offline')
    return userId === userIdOfGumbo(405) ? undefined : SAFETY
  }
}

/** A stand-in for the platform's file twin. */
function fakeFiles(log: string[]): ConversationFiles {
  return {
    PICK_SOURCES: ['photos', 'files'],
    pickFiles: async source => {
      log.push(`pick ${source}`)
      return source === 'photos'
        ? [
            {
              bytes: new Uint8Array(4),
              contentType: 'image/jpeg',
              fileName: 'photo.jpg',
              width: 4,
              height: 3
            }
          ]
        : [
            {
              bytes: new Uint8Array(104857601),
              contentType: 'application/pdf',
              fileName: 'huge.pdf'
            }
          ]
    },
    bytesUri: async (_bytes, _type, name) => {
      log.push(`uri ${name}`)
      return `blob:${name}`
    },
    releaseUri: async uri => {
      log.push(`release ${uri}`)
    },
    saveFile: async (_bytes, _type, name) => {
      log.push(`save ${name}`)
    }
  }
}

const attachment = (over: Partial<AttachmentRef> = {}): AttachmentRef => ({
  id: 'cat_1',
  key: 'k',
  digest: 'd',
  size: 48209,
  contentType: 'image/jpeg',
  fileName: 'photo.jpg',
  width: 1280,
  height: 960,
  ...over
})

describe('the chat list', function () {
  it('shows the season before its league while retaining the audience label', async function () {
    const engine = new FakeEngine()
    engine.list = [
      chat({
        id: 'season',
        kind: 'seasonStaff',
        scope: { type: 'season', id: 'sea_spring' },
        title: 'Spring - Demo League Staff',
        scopeName: 'Spring - Demo League',
        avatarName: 'Spring'
      })
    ]
    const opened: string[] = []
    await render(
      <ChatListScreen
        engine={engine}
        onOpen={item => opened.push(item.id)}
        onNewMessage={() => {}}
      />
    )
    await until('the season row', () => button('Spring - Demo League') != null)
    expect(text()).contains('Spring - Demo League')
    expect(text()).contains('Season Staff')
    await press('Spring - Demo League')
    expect(opened).deep.equals(['season'])
  })

  it('groups chats, counts unread, badges locked and closed, and opens one', async function () {
    const engine = new FakeEngine()
    engine.list = [
      chat({ id: 'a', unread: 3, lastMessageAt: new Date().toISOString() }),
      chat({ id: 'b', kind: 'teamFans', title: 'Hawks Fans', locked: true }),
      chat({
        id: 'c',
        kind: 'dm',
        title: 'Pat P',
        scope: null,
        scopeName: null,
        closed: true,
        memberCount: 1,
        lastMessageAt: '2027-04-01T10:00:00Z'
      })
    ]
    const opened: string[] = []
    let newMessage = 0
    await render(
      <ChatListScreen
        engine={engine}
        onOpen={item => opened.push(item.id)}
        onNewMessage={() => (newMessage += 1)}
      />
    )
    await until('the list', () => button('Hawks Fans') != null)
    const words = text()
    expect(words).contains('Hawks')
    expect(words).contains('Team Fans')
    expect(words).contains('Team Members')
    expect(words).contains('Chats')
    expect(labelled('3 unread')).not.equals(null)
    expect(words).contains('Locked')
    expect(words).contains('Closed')
    expect(words).not.contains('No messages yet')
    await press('Pat P')
    expect(opened).deep.equals(['c'])
    await press('New message')
    expect(words).not.contains('Follow a team')
    expect(newMessage).equals(1)

    // A new list from the engine redraws it.
    engine.list = [chat({ id: 'a', title: 'Hawks Members', unread: 0 })]
    await act(async () => {
      engine.emit({ type: 'conversations' })
      await delay(10)
    })
    expect(text()).not.contains('Hawks Fans')
  })

  it('names a DM whose others have all left by who was in it', async function () {
    const engine = new FakeEngine()
    const dm = (id: string, title: string): ConversationListItem =>
      chat({
        id,
        kind: 'dm',
        title,
        scope: null,
        scopeName: null,
        memberCount: 1,
        lastMessageAt: new Date().toISOString()
      })
    engine.list = [
      dm(
        'd1',
        dmTitle(userIdOfGumbo(1), undefined, [
          { userId: userIdOfGumbo(2), shortName: 'Eli C', left: true }
        ])
      ),
      dm(
        'd2',
        dmTitle(
          userIdOfGumbo(1),
          [member(userIdOfGumbo(1), 'Dana D')],
          [
            { userId: userIdOfGumbo(3), shortName: 'Blair B', left: true },
            { userId: userIdOfGumbo(4), shortName: 'Hank C', left: true }
          ]
        )
      ),
      dm(
        'd3',
        dmTitle(userIdOfGumbo(1), [member(userIdOfGumbo(1), 'Dana D')], [])
      )
    ]
    const opened: string[] = []
    await render(
      <ChatListScreen
        engine={engine}
        onOpen={item => opened.push(item.id)}
        onNewMessage={() => {}}
      />
    )
    await until('the list', () => text().includes('Eli C (left)'))
    expect(text()).contains('Blair B (left), Hank C (left)')
    expect(text()).contains('Just you')
    await press('Eli C (left)')
    expect(opened).deep.equals(['d1'])
  })

  it('has no New message for someone whose only ties are follows', async function () {
    const engine = new FakeEngine()
    engine.list = [chat({ kind: 'teamFans', title: 'Hawks Fans' })]
    await render(
      <ChatListScreen
        engine={engine}
        onOpen={() => {}}
        onNewMessage={() => {}}
      />
    )
    await until('the list', () => button('Hawks Fans') != null)
    expect(button('New message')).equals(undefined)
    expect(button('Follow a team')).equals(undefined)
  })

  it('says so when there are no chats, or the list will not load', async function () {
    const engine = new FakeEngine()
    await render(
      <ChatListScreen
        engine={engine}
        onOpen={() => {}}
        onNewMessage={() => {}}
      />
    )
    await until('the empty list', () =>
      text().includes('You are in no chats yet.')
    )
    await act(async () => {
      root?.unmount()
    })
    engine.refresh = async () => {
      throw new Error('offline')
    }
    await render(
      <ChatListScreen
        engine={engine}
        onOpen={() => {}}
        onNewMessage={() => {}}
      />
    )
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
  })
})

describe('the chat gate', function () {
  for (const outcome of [
    'offline',
    'unauthorized',
    'revoked',
    'unreadable',
    'different identity',
    'cold'
  ]) {
    it(`rechecks the saved device before displaying a cached web search after a ${outcome} restart`, async function () {
      const userId = userIdOfGumbo(1)
      const record = newRecord(userId, 'cdv_search', newDeviceKeys())
      record.identity = { id: 'cid_search', keys: newIdentityKey() }
      record.puks = [{ generation: 1, keys: newPukKey() }]
      const offline = new HttpError('offline', 'Connection unavailable')
      let denied = outcome === 'unauthorized'
      let wiped = false
      const client = {
        myChatKeys: async () => {
          if (denied) throw new HttpError('unauthorized', 'Session ended')
          if (outcome === 'revoked') return { deviceId: null }
          throw offline
        },
        chatResumeChallenge: async () => {
          throw new HttpError('forbidden', 'Device revoked', {
            reason: 'deviceRevoked'
          })
        },
        registerChatDevice: async () => {
          throw offline
        }
      }
      const store: ChatKeyStore = {
        load: async () => {
          if (outcome === 'unreadable')
            throw new UnreadableKeyRecordError('undecryptable')
          return outcome === 'different identity'
            ? {
                ...record,
                identity: { ...record.identity!, id: 'cid_replaced' }
              }
            : record
        },
        save: async () => {},
        wipe: async () => {
          wiped = true
        },
        exists: async () => true
      }
      const engine = new ChatEngine({
        client: client as never,
        store,
        userId,
        device: { platform: 'web', name: 'Browser' }
      })
      if (outcome !== 'cold') {
        Object.assign(engine, {
          status: 'ready',
          context: { keys: { record } }
        })
      }
      const session = new ChatSearchSession()
      session.open()
      session.query('practice')
      session.pick('cnv_search', 'msg_cached')
      let failures = 0
      try {
        await render(
          <ChatGate
            engine={engine}
            client={client as never}
            store={store}
            userId={userId}
            search={session}
            onFailure={() => {
              failures++
            }}
          >
            <span>Cached practice result</span>
          </ChatGate>
        )
        await until('the device recheck', () => failures === 1)
        expect(wiped).equals(outcome === 'revoked')
        expect(text().includes('Cached practice result')).equals(
          outcome === 'offline'
        )
        expect(text().includes('Chat could not be opened.')).equals(
          outcome !== 'offline'
        )
        if (denied) {
          denied = false
          await press('Try again')
          await until('the offline retry', () => failures === 2)
          expect(text()).contains('Chat could not be opened.')
          expect(text()).not.contains('Cached practice result')
        }
      } finally {
        engine.stop()
      }
    })
  }

  for (const revoked of [true, false]) {
    it(
      revoked
        ? 'retires the mounted search list when the narrow reader loses its device and returns Back'
        : 'keeps the selected cached message when another DM roster is temporarily unavailable',
      async function () {
        const userId = userIdOfGumbo(1)
        const room = asChatConversation({
          ...chat({ lastSeq: 1 }),
          hiddenBefore: null
        })
        const other = asChatConversation({
          ...chat({ id: 'cnv_other', kind: 'dm' }),
          hiddenBefore: null
        })
        const record = newRecord(userId, 'cdv_search', newDeviceKeys())
        record.identity = { id: 'cid_search', keys: newIdentityKey() }
        record.puks = [{ generation: 1, keys: newPukKey() }]
        let stored: typeof record | undefined = record
        let picked = false
        let replacementOnline = false
        let finishRegistration!: () => void
        let gateErrors = 0
        let rosterDenied = false
        const requests: string[] = []
        const client = {
          myChatKeys: async () => {
            requests.push('device')
            return {
              deviceId:
                picked && revoked && stored?.deviceId === record.deviceId
                  ? null
                  : stored?.deviceId,
              linked: stored?.identity != null,
              identity: record.identity,
              generations: []
            }
          },
          chatResumeChallenge: async () => {
            throw new HttpError('forbidden', 'Device revoked', {
              reason: 'deviceRevoked'
            })
          },
          registerChatDevice: async () => {
            if (replacementOnline) return { id: 'cdv_relinked' }
            await new Promise<void>(resolve => {
              finishRegistration = resolve
            })
            throw new HttpError('unavailable', 'Registration unavailable')
          },
          chatDevices: async () => [],
          chatConversations: async () => {
            requests.push('list')
            return picked ? [room, other] : [room]
          },
          chatMembers: async (id: string) => {
            if (id === other.id) {
              requests.push('other roster')
              if (rosterDenied)
                throw new HttpError('forbidden', 'Age required', {
                  reason: 'ageRequired'
                })
              throw new HttpError('unavailable', 'Roster unavailable')
            }
            return []
          },
          chatGrants: async () => []
        }
        const store: ChatKeyStore = {
          load: async () => stored,
          save: async next => {
            stored = next
          },
          exists: async () => stored != null,
          wipe: async () => {
            stored = undefined
          }
        }
        const engine = new ChatEngine({
          client: client as never,
          store,
          userId,
          trackGroupMentions: true,
          device: { name: 'Browser', platform: 'web' }
        })
        const session = new ChatSearchSession()
        session.open()
        session.query('practice')
        const gate = {
          engine,
          client: client as never,
          store,
          userId,
          search: session,
          onFailure: () => {
            gateErrors++
          }
        }
        const postId = 'msg_cached'
        const selector = '[data-testid="chat-search-message-' + postId + '"]'
        const cached = 'Cached practice result'
        function Stack(): React.ReactElement {
          const [reader, setReader] = React.useState(false)
          return (
            <>
              <section data-testid="list" hidden={reader}>
                <ChatGate {...gate}>
                  <ChatSearchPane
                    engine={engine}
                    session={session}
                    query={session.snapshot().query}
                    narrow
                    canStart={false}
                    top={0}
                    bottom={0}
                    left={0}
                    right={0}
                    onNew={() => {}}
                    onSelect={hit => {
                      if (hit.kind !== 'message') return
                      picked = true
                      requests.length = 0
                      session.pick(hit.chat.id, hit.messageId)
                      setReader(true)
                    }}
                  />
                </ChatGate>
              </section>
              {reader && (
                <section data-testid="reader">
                  <button
                    onClick={() => {
                      setReader(false)
                    }}
                  >
                    Back
                  </button>
                  <ChatGate {...gate}>
                    <span>
                      {
                        engine
                          .view(room.id)
                          ?.messages.find(
                            row => row.id === session.snapshot().jump?.messageId
                          )?.body
                      }
                    </span>
                  </ChatGate>
                </section>
              )}
            </>
          )
        }
        const snapshots: number[] = []
        const unsubscribe = engine.subscribe(event => {
          if (event.type === 'conversations')
            snapshots.push(engine.chatSearchSource().conversations.length)
        })
        try {
          await render(<Stack />)
          await until(
            'the list gate',
            () =>
              document.querySelector('[data-testid="chat-search-pane"]') != null
          )
          const memory = (engine as unknown as { memory: ChatMemory }).memory
          const state = memory.state(room.id)!
          await act(async () => {
            state.envelopes.set(1, {
              id: postId,
              seq: 1,
              epoch: 1,
              conversationId: room.id,
              kind: 'post',
              senderUserId: userId,
              senderIdentityId: record.identity!.id,
              createdAt: '2027-01-01T00:00:00Z',
              clearedAt: null,
              targetIds: null,
              nonce: '',
              ciphertext: '',
              signature: '',
              attachmentIds: []
            })
            state.opened.set(postId, {
              status: 'ok',
              replacedIdentity: false,
              content: {
                type: 'text',
                body: cached,
                attachments: [],
                mentions: []
              }
            })
            memory.emit({ type: 'conversation', conversationId: room.id })
          })
          const hit = document.querySelector<HTMLElement>(selector)
          expect(hit?.textContent).contains(cached)
          await act(async () => {
            hit!.click()
          })
          const reader = document.querySelector<HTMLElement>(
            '[data-testid="reader"]'
          )!
          await until('the reader device and list checks', () =>
            revoked ? stored == null : requests.includes('other roster')
          )
          expect(reader.textContent).contains(
            revoked ? lstrings.chat_cannot_load : cached
          )
          expect(requests).deep.equals(
            revoked ? ['device'] : ['device', 'list', 'other roster']
          )
          if (revoked) {
            expect(snapshots.at(-1)).equals(0)
            // A background read still has an authorized list for this account.
            await syncList({ client: client as never, memory })
            expect(engine.view(room.id)).equals(undefined)
            expect(engine.chatSearchSource().conversations).deep.equals([])
            await engine.refresh().then(
              () => expect.fail('device must be checked first'),
              () => {}
            )
          }
          await act(async () => {
            reader.querySelector('button')!.click()
          })
          const list = document.querySelector<HTMLElement>(
            '[data-testid="list"]'
          )!
          expect(list.hidden).equals(false)
          expect(list.textContent).contains(
            revoked ? lstrings.chat_cannot_load : cached
          )
          expect(list.querySelector(selector) == null).equals(revoked)
          if (revoked) {
            await act(async () => {
              finishRegistration()
            })
            expect(gateErrors).equals(1)
            expect(list.querySelector(selector)).equals(null)
            replacementOnline = true
            await press(lstrings.common_retry)
            await until(
              'the replacement needs linking',
              () =>
                list.textContent?.includes(lstrings.chat_reset_title) === true
            )
            expect(engine.status).equals('reset')
            expect(stored?.deviceId).equals('cdv_relinked')
            // A second scene sees that the replacement has since been linked.
            stored = {
              ...stored,
              identity: record.identity,
              puks: record.puks
            }
            await act(async () => {
              await engine.start()
            })
            expect(engine.status).equals('ready')
            expect(
              list.querySelector('[data-testid="chat-search-pane"]')
            ).not.equals(null)
            expect(list.querySelector(selector)).equals(null)
          } else {
            // A roster refusal concerning all chat must still retire the selected room.
            rosterDenied = true
            await act(async () => {
              await engine.refresh().then(
                () => expect.fail('the access refusal must propagate'),
                (error: unknown) => expect(error).instanceOf(HttpError)
              )
            })
            expect(list.querySelector(selector)).equals(null)
          }
          unsubscribe()
          const observed = snapshots.length
          await act(async () => {
            memory.emit({ type: 'conversations' })
          })
          expect(snapshots).has.length(observed)
        } finally {
          unsubscribe()
          engine.stop()
        }
      }
    )
  }

  it('shows the screen once the device is ready', async function () {
    const engine = new FakeEngine()
    await render(
      <ChatGate engine={engine} client={unusedClient} userId={userIdOfGumbo(1)}>
        <span>inside</span>
      </ChatGate>
    )
    await until('inside', () => text().includes('inside'))
  })

  it('shows the screen at once over an engine that has started', async function () {
    // A chat pushed over the chat list: the engine is ready, and the start
    // the gate runs again has not answered.
    const engine = Object.assign(new FakeEngine(), { status: 'ready' as const })
    engine.start = async () => await new Promise<never>(() => undefined)
    await render(
      <ChatGate engine={engine} client={unusedClient} userId={userIdOfGumbo(1)}>
        <span>inside</span>
      </ChatGate>
    )
    expect(text()).includes('inside')
    expect(text()).not.includes('Loading')
  })

  it('offers another try when chat will not start', async function () {
    const engine = new FakeEngine()
    engine.startAs = 'fail'
    await render(
      <ChatGate engine={engine} client={unusedClient} userId={userIdOfGumbo(1)}>
        <span>inside</span>
      </ChatGate>
    )
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
    engine.startAs = 'ready'
    await press('Try again')
    await until('inside', () => text().includes('inside'))
    expect(engine.calls.filter(call => call === 'start')).length(2)
  })

  it('asks for an app update, and offers no reset, for keys a newer version saved', async function () {
    const store: ChatKeyStore = {
      load: async () => {
        throw new UnreadableKeyRecordError('unknownVersion')
      },
      save: async () => {},
      wipe: async () => {
        throw Error('A newer version’s keys must not be wiped')
      },
      exists: async () => true
    }
    const engine = new FakeEngine()
    engine.start = async () => {
      engine.calls.push('start')
      await store.load(userIdOfGumbo(1))
      return 'ready'
    }
    const client = {
      myChatKeys: async () => ({ deviceId: 'cdv_newer' }),
      revokeChatDevice: async () => {
        throw Error('A newer version’s device must not be revoked')
      }
    }
    const reported: unknown[] = []
    await render(
      <ChatGate
        engine={engine}
        client={client as never}
        userId={userIdOfGumbo(1)}
        store={store}
        onFailure={error => reported.push(error)}
      >
        <span>inside</span>
      </ChatGate>
    )
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
    expect(text()).contains('Update the app to open chat.')
    expect(text()).not.contains('cannot be read')
    expect(button('Reset chat on this device')).equals(undefined)
    expect(button('Try again')).not.equals(undefined)
    expect(reported.map(chatStartFailure)).deep.equals([
      'storedRecord:unknownVersion'
    ])
  })

  it('reports saved keys it cannot read, keeps them through Try again, and resets chat here only when asked', async function () {
    // A store holding a record this build cannot read, as the real ones
    // report it, and an engine that starts by loading it (enrolOnce).
    let kept = true
    const store: ChatKeyStore = {
      load: async () => {
        if (kept) throw new UnreadableKeyRecordError('undecryptable')
        return undefined
      },
      save: async () => {},
      wipe: async () => {
        kept = false
      },
      exists: async () => kept
    }
    const engine = new FakeEngine()
    engine.start = async () => {
      engine.calls.push('start')
      await store.load(userIdOfGumbo(1))
      return 'ready'
    }
    // The session is still bound to the device whose keys those were.
    const revoked: Array<[string, unknown]> = []
    const client = {
      myChatKeys: async () => ({ deviceId: 'cdv_dead' }),
      revokeChatDevice: async (deviceId: string, options?: unknown) => {
        expect(kept, 'Revoked before the keys go').equals(true)
        revoked.push([deviceId, options])
        return {}
      }
    }
    const reported: unknown[] = []
    await render(
      <ChatGate
        engine={engine}
        client={client as never}
        userId={userIdOfGumbo(1)}
        store={store}
        onFailure={error => reported.push(error)}
      >
        <span>inside</span>
      </ChatGate>
    )
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
    expect(text()).contains(
      'The chat keys saved on this device cannot be read.'
    )
    expect(reported.map(chatStartFailure)).deep.equals([
      'storedRecord:undecryptable'
    ])
    expect(button('Reset chat on this device')).not.equals(undefined)
    await press('Try again')
    await until(
      'the second failure',
      () =>
        engine.calls.filter(call => call === 'start').length === 2 &&
        text().includes('Chat could not be opened.')
    )
    expect(kept, 'Only the person removes the saved keys').equals(true)
    expect(revoked).deep.equals([])
    await press('Reset chat on this device')
    await until('inside', () => text().includes('inside'))
    expect(revoked).deep.equals([['cdv_dead', { keepSession: true }]])
    expect(kept).equals(false)
    expect(engine.calls.filter(call => call === 'start')).length(3)
  })

  it('keeps the saved keys when the reset cannot revoke their device, and lets the person try again', async function () {
    let kept = true
    const store: ChatKeyStore = {
      load: async () => {
        if (kept) throw new UnreadableKeyRecordError('undecryptable')
        return undefined
      },
      save: async () => {},
      wipe: async () => {
        kept = false
      },
      exists: async () => kept
    }
    const engine = new FakeEngine()
    engine.start = async () => {
      engine.calls.push('start')
      await store.load(userIdOfGumbo(1))
      return 'ready'
    }
    let online = false
    const client = {
      myChatKeys: async () => ({ deviceId: 'cdv_dead' }),
      revokeChatDevice: async () => {
        if (!online) throw new HttpError('offline', 'The request never left')
        return {}
      }
    }
    const reported: unknown[] = []
    await render(
      <ChatGate
        engine={engine}
        client={client as never}
        userId={userIdOfGumbo(1)}
        store={store}
        onFailure={error => reported.push(error)}
      >
        <span>inside</span>
      </ChatGate>
    )
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
    await press('Reset chat on this device')
    await until('the reset failure', () => reported.length === 2)
    expect(reported.map(chatStartFailure)).deep.equals([
      'storedRecord:undecryptable',
      'http:offline'
    ])
    expect(kept, 'Not wiped into a device nobody can revoke').equals(true)
    await until('Try again', () => button('Try again') != null)
    await press('Try again')
    await until('the reset offered again', () =>
      text().includes('The chat keys saved on this device cannot be read.')
    )
    online = true
    await press('Reset chat on this device')
    await until('inside', () => text().includes('inside'))
    expect(kept).equals(false)
  })

  it('offers no reset when chat will not start for a reason other than the saved keys', async function () {
    const engine = new FakeEngine()
    engine.startAs = 'fail'
    engine.startError = new HttpError('offline', 'The request never left')
    let wiped = false
    const store: ChatKeyStore = {
      load: async () => undefined,
      save: async () => {},
      wipe: async () => {
        wiped = true
      },
      exists: async () => true
    }
    const reported: unknown[] = []
    await render(
      <ChatGate
        engine={engine}
        client={unusedClient}
        userId={userIdOfGumbo(1)}
        store={store}
        onFailure={error => reported.push(error)}
      >
        <span>inside</span>
      </ChatGate>
    )
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
    expect(reported.map(chatStartFailure)).deep.equals(['http:offline'])
    expect(button('Try again')).not.equals(undefined)
    expect(button('Reset chat on this device')).equals(undefined)
    expect(text()).not.contains('cannot be read')
    expect(wiped).equals(false)
  })

  it('links this device first when the person uses chat elsewhere', async function () {
    const engine = new FakeEngine()
    engine.startAs = 'link'
    const client = {
      myChatKeys: async () => {
        throw new Error('offline')
      }
    }
    await render(
      <ChatGate
        engine={engine}
        client={client as never}
        userId={userIdOfGumbo(1)}
        pollMs={50}
      >
        <span>inside</span>
      </ChatGate>
    )
    await until('the link screen', () => !text().includes('Opening chat'))
    expect(text()).not.contains('inside')
  })
})

describe('a conversation', function () {
  this.timeout(10000)

  async function open(
    shown: ConversationView,
    over: Partial<{
      engine: FakeEngine
      log: string[]
      swipe: boolean
      onMembers: () => void
    }> = {}
  ): Promise<{ engine: FakeEngine; log: string[]; titles: string[] }> {
    const engine = over.engine ?? new FakeEngine()
    engine.views.set(shown.conversation.id, shown)
    engine.list = [shown.conversation]
    const log = over.log ?? []
    const titles: string[] = []
    await render(
      <ConversationScreen
        engine={engine}
        userId={userIdOfGumbo(1)}
        conversationId={shown.conversation.id}
        onMembers={over.onMembers ?? (() => {})}
        onTitle={title => titles.push(title)}
        files={fakeFiles(log)}
        paneHeader
        swipe={over.swipe ?? false}
      />
    )
    await until(
      'the chat',
      () =>
        document.querySelector('[data-testid="chat-message-history"]') != null
    )
    return { engine, log, titles }
  }

  it('shows History is locked and holds the composer off', async function () {
    const { titles } = await open(
      view({
        historyLocked: true,
        composer: 'locked',
        messages: [message({ status: 'locked', body: '' })]
      })
    )
    expect(text()).contains(
      'History is locked — it unlocks when another member opens TeamStation'
    )
    expect(text()).contains('Locked message')
    const field = labelled('Message') as HTMLTextAreaElement
    expect(field.readOnly).equals(true)
    expect(field.placeholder).equals('Waiting for history to unlock…')
    expect(titles).deep.equals(['Hawks Members'])
  })

  it('keeps composition enabled while older messages await recovery and approval', async function () {
    await open(
      view({
        historyLocked: true,
        historyRecovery: 'awaitingApproval',
        sendReadiness: 'canStartFresh',
        composer: 'enabled',
        messages: [message({ status: 'locked', body: '' })]
      })
    )
    expect(text()).contains('Older messages need approval')
    expect(text()).contains('Locked message')
    expect((labelled('Message') as HTMLTextAreaElement).readOnly).equals(false)
    expect((labelled('Message') as HTMLTextAreaElement).placeholder).equals(
      'Message'
    )
  })

  it('explains repair without confusing it with history approval', async function () {
    await open(
      view({
        historyLocked: true,
        historyRecovery: 'waitingForHolder',
        sendReadiness: 'repairRequired',
        composer: 'locked',
        messages: [message({ status: 'locked', body: '' })]
      })
    )
    expect(text()).contains('This device needs its encryption keys restored')
    expect(text()).contains('They may unlock')
    expect((labelled('Message') as HTMLTextAreaElement).readOnly).equals(true)
  })
  it('retries historical recovery without disabling composition or dropping a draft', async function () {
    const { engine } = await open(
      view({
        historyLocked: true,
        historyRecovery: 'retryableError',
        sendReadiness: 'ready',
        composer: 'enabled'
      })
    )
    const field = labelled('Message') as HTMLTextAreaElement
    expect(field.readOnly).equals(false)
    await typeInto('Message', 'Keep this draft')
    await press('Try again')
    expect(engine.calls).includes('refresh')
    engine.refresh = async () => {
      throw new Error('offline')
    }
    await press('Try again')
    expect((labelled('Message') as HTMLTextAreaElement).readOnly).equals(false)
    expect((labelled('Message') as HTMLTextAreaElement).value).equals(
      'Keep this draft'
    )
    expect(button('Try again')?.getAttribute('aria-disabled')).not.equals(
      'true'
    )
  })

  it('hides the composer from an Announcements reader, who may still react', async function () {
    const { engine } = await open(
      view({
        conversation: chat({
          kind: 'seasonAnnouncements',
          title: 'QPLL Spring 2027 Announcements',
          canPost: false
        }),
        composer: 'readOnly',
        messages: [message({ body: 'Opening day is Saturday' })]
      })
    )
    expect(labelled('Message')).equals(null)
    expect(text()).contains('Only season staff post here. You can react.')
    await longPress('Opening day is Saturday')
    expect(button('Reply')).equals(undefined)
    await press('React with 👍')
    await until('the reaction', () =>
      engine.calls.includes('react cnv_1 msg_1 👍 false')
    )
  })

  for (const action of ['Block', 'Report', 'Report and Block'])
    it(`confirms ${action} from the conversation and dispatches the safety action`, async function () {
      const { engine } = await open(
        view({ messages: [message({ body: 'Safety fixture' })] })
      )
      await longPress('Safety fixture')
      await press(action)
      await until(
        'confirmation',
        () =>
          document.querySelector('[data-testid="chat-safety-confirm"]') != null
      )
      await act(async () => {
        document
          .querySelector<HTMLElement>('[data-testid="chat-safety-confirm"]')!
          .click()
        await delay(30)
      })
      await until('safety request', () =>
        engine.calls.some(call =>
          call.startsWith(action === 'Block' ? 'block ' : 'report ')
        )
      )
      await until(
        'confirmation closes',
        () =>
          document.querySelector('[data-testid="chat-safety-confirm"]') == null
      )
    })

  it('reads a closed chat with personal safety, copy and pin but no posting actions', async function () {
    await open(
      view({
        conversation: chat({ closed: true }),
        composer: 'closed',
        messages: [message({ body: 'old words' })]
      })
    )
    expect(text()).contains('This chat is closed')
    expect(labelled('Message')).equals(null)
    await longPress('old words')
    expect(button('React with 👍')).equals(undefined)
    expect(button('Reply')).equals(undefined)
    expect(button('Report')).not.equals(undefined)
    expect(button('Block')).not.equals(undefined)
    expect(button('Copy')).not.equals(undefined)
    expect(button('Pin')).not.equals(undefined)
    await press('Cancel')
  })

  it('offers Edit on the author’s message and keeps peer moderation actions separate', async function () {
    await open(
      view({
        messages: [
          message({ mine: true, body: 'my words' }),
          message({
            id: 'received',
            senderName: 'Casey C',
            body: 'received words'
          })
        ]
      })
    )
    await longPress('my words')
    for (const label of ['Reply', 'Edit', 'Copy', 'Pin', 'Delete'])
      expect(button(label), label).not.equals(undefined)
    for (const label of ['Report', 'Forward', 'Select', 'Speak', 'Info'])
      expect(button(label), label).equals(undefined)
    await press('Cancel')
    await longPress('received words')
    for (const label of ['Reply', 'Copy', 'Pin'])
      expect(button(label), label).not.equals(undefined)
    expect(button('Edit')).equals(undefined)
    expect(button('Delete')).equals(undefined)
    await press('Cancel')
  })

  it('writes with emoji, replies, attaches, and sends', async function () {
    const { engine, log } = await open(
      view({ messages: [message({ body: 'Game day' })] })
    )
    expect(engine.calls).includes('markRead cnv_1')

    // Emoji from the picker go into the words.
    await typeInto('Message', 'Go ')
    expect(engine.calls).includes('typing cnv_1')
    await press('Emoji')
    await until('the picker', () => labelled('grinning face') != null)
    await press('grinning face')
    expect((labelled('Message') as HTMLTextAreaElement).value).equals('Go 😀')
    await press('Emoji')

    // Reply from the long-press menu, with its chip.
    await longPress('Game day')
    await press('Reply')
    expect(text()).contains('Replying to Hank C')
    await press('Cancel reply')
    expect(text()).not.contains('Replying to')
    await longPress('Game day')
    await press('Reply')

    // Stage the photo and reject the oversized file.
    await press('Attach')
    await press('Photos')
    await until('the chip', () => text().includes('photo.jpg'))
    await press('Attach')
    await press('File')
    await until('the size rejection', () =>
      text().includes('huge.pdf is too large')
    )
    expect(log).deep.equals(['pick photos', 'uri photo.jpg', 'pick files'])
    expect(labelled('Remove huge.pdf')).equals(null)
    await press('Send')
    await until('the send', () =>
      engine.calls.some(call => call.startsWith('attach'))
    )
    expect(engine.calls).includes('attach cnv_1 photo.jpg Go 😀 msg_1')
    await until(
      'the composer to clear',
      () => (labelled('Message') as HTMLTextAreaElement).value === ''
    )
    expect(text()).not.contains('photo.jpg')
    expect(log).includes('release blob:photo.jpg')

    // Plain words.
    await typeInto('Message', 'Again')
    await press('Send')
    await until('the send', () => engine.calls.includes('send cnv_1 Again -'))

    // A refusal says so and keeps the words.
    engine.failSend = true
    await typeInto('Message', 'Once more')
    await press('Send')
    await until('the failure', () =>
      text().includes('That did not send. Try again.')
    )
    expect((labelled('Message') as HTMLTextAreaElement).value).equals(
      'Once more'
    )
  })

  it('confirms deletion for everyone for authors and moderators and retains reactions', async function () {
    const { engine } = await open(
      view({
        conversation: chat({ canModerate: true }),
        messages: [
          message({ id: 'msg_mine', mine: true, body: 'Snack schedule' }),
          message({ id: 'msg_c', senderName: 'Casey C', body: 'first from C' }),
          message({
            id: 'msg_gone',
            status: 'removed',
            removedBy: 'moderator',
            body: ''
          }),
          message({
            id: 'msg_own_gone',
            status: 'removed',
            removedBy: 'author',
            body: ''
          })
        ]
      })
    )
    expect(text()).contains('Removed by a moderator')
    expect(text()).contains('Message deleted')
    await longPress('Snack schedule')
    expect(button('Edit')).not.equals(undefined)
    await press('Delete')
    expect(text()).contains('This message will be removed for everyone.')
    expect(engine.calls.some(call => call.startsWith('delete'))).equals(false)
    await press('Delete')
    await until('the author delete', () =>
      engine.calls.includes('delete cnv_1 msg_mine')
    )
    await longPress('first from C')
    expect(button('Delete for everyone')).equals(undefined)
    await press('Delete')
    await press('Delete')
    await until('the moderator delete', () =>
      engine.calls.includes('moderatorDelete cnv_1 msg_c')
    )
    await longPress('first from C')
    await press('Cancel')
    await longPress('first from C')
    await press('More emoji')
    await until('the picker', () => labelled('grinning face') != null)
    await press('grinning face')
    await until('the reaction', () =>
      engine.calls.includes('react cnv_1 msg_c 😀 false')
    )
  })

  it('names who read one’s own messages up to 20 members, and counts above', async function () {
    await open(
      view({
        conversation: chat({ memberCount: 12 }),
        members: [
          member(userIdOfGumbo(5), 'Blair B'),
          member(userIdOfGumbo(6), 'Casey C')
        ],
        messages: [
          message({
            id: 'msg_1',
            mine: true,
            body: 'one',
            readBy: [userIdOfGumbo(5), userIdOfGumbo(6)]
          }),
          message({ id: 'msg_2', mine: true, seq: 2, body: 'two' }),
          message({
            id: 'msg_3',
            seq: 3,
            body: 'three',
            readBy: [userIdOfGumbo(5)]
          })
        ]
      })
    )
    expect(text()).contains('✓✓ Read by Blair B, Casey C')
    expect(text()).contains('✓ Sent')
    expect(text().match(/Read by/g)).length(1)
    await act(async () => {
      root?.unmount()
    })
    await open(
      view({
        conversation: chat({ memberCount: 21 }),
        messages: [
          message({
            mine: true,
            body: 'big',
            readBy: [userIdOfGumbo(5), userIdOfGumbo(6), userIdOfGumbo(7)]
          })
        ]
      })
    )
    expect(text()).contains('✓✓ Seen by 3')
  })

  it('asks for approval only on a device that can grant it', async function () {
    const onMembers: string[] = []
    const engine = new FakeEngine()
    engine.waiting = [
      {
        requestId: 7,
        history: true,
        canApprove: false,
        conversationId: 'cnv_1',
        conversationTitle: 'Hawks Members',
        userId: userIdOfGumbo(9),
        name: 'Drew D',
        oldSafetyNumber: SAFETY,
        newSafetyNumber: SAFETY
      }
    ]
    await open(view({ messages: [message({ body: 'hello there' })] }), {
      engine,
      onMembers: () => onMembers.push('members')
    })
    await until('the conversation', () => text().includes('hello there'))
    expect(text()).not.contains('reset their chat keys')
    expect(button('Review')).equals(undefined)
    // Keys arrive that grant it: the row appears, and Review opens the info.
    await act(async () => {
      engine.waiting[0].canApprove = true
      engine.emit({ type: 'approvals' })
    })
    await until('the approval row', () =>
      text().includes(
        'Drew D reset their chat keys and asks for this chat’s history.'
      )
    )
    await press('Review')
    expect(onMembers).deep.equals(['members'])
  })

  it('shows reactions, quotes, typing, notices and banners', async function () {
    const now = Date.parse('2027-04-01T17:00:00.000Z')
    const onMembers: string[] = []
    const engine = new FakeEngine()
    engine.waiting = [
      {
        requestId: 7,
        canApprove: true,
        conversationId: 'cnv_1',
        conversationTitle: 'Hawks Members',
        userId: userIdOfGumbo(9),
        name: 'Drew D',
        oldSafetyNumber: SAFETY,
        newSafetyNumber: SAFETY
      },
      // The person's own reset is never put to them.
      {
        requestId: 6,
        canApprove: true,
        conversationId: 'cnv_1',
        conversationTitle: 'Hawks Members',
        userId: userIdOfGumbo(1),
        name: 'Ari A',
        oldSafetyNumber: SAFETY,
        newSafetyNumber: SAFETY
      }
    ]
    await open(
      view({
        unverified: true,
        earlierLost: true,
        hasEarlier: true,
        typing: [{ userId: userIdOfGumbo(3), name: 'Blair B' }],
        safetyChanges: [
          { userId: userIdOfGumbo(9), name: 'Drew D', seq: 4, at: now - 1000 }
        ],
        messages: [
          message({ id: 'msg_lost', status: 'lost', body: '' }),
          message({
            id: 'msg_2',
            seq: 2,
            senderName: undefined,
            body: 'from someone gone',
            sentBeforeSafetyNumberChange: true,
            quote: {
              id: 'msg_x',
              authorId: userIdOfGumbo(2),
              authorName: undefined,
              snippet: 'what was said'
            },
            reactions: [
              {
                emoji: '👍',
                userIds: [userIdOfGumbo(1), userIdOfGumbo(3)],
                mine: true
              }
            ],
            edited: true
          }),
          message({ id: 'msg_3', seq: 3, status: 'invalid', body: '' }),
          message({
            id: 'msg_mine_before',
            seq: 5,
            mine: true,
            body: 'my older note',
            sentBeforeSafetyNumberChange: true
          })
        ]
      }),
      { engine, onMembers: () => onMembers.push('members') }
    )
    const words = text()
    expect(words).contains('Membership record could not be verified')
    expect(words).contains('Earlier messages can’t be opened')
    expect(words).contains('This message can’t be opened')
    expect(words).contains('This message could not be verified')
    expect(words).contains('Former member')
    expect(words).contains('what was said')
    expect(words).contains('edited')
    expect(words).contains('sent before Former member’s safety words changed')
    expect(words).contains('sent before your safety words changed')
    expect(words).not.contains('You’s')
    expect(words).contains('Blair B is typing…')
    expect(words).contains('Drew D’s safety words changed')
    expect(words).contains(
      'Drew D reset their chat keys and asks for this chat’s history.'
    )
    expect(words).not.contains('Ari A reset')
    expect(labelled('👍, 2')).not.equals(null)
    await press('👍, 2')
    await until('the reaction taken back', () =>
      engine.calls.includes('react cnv_1 msg_2 👍 true')
    )
    await press('Review')
    await press('Hawks, Team Members')
    expect(onMembers).deep.equals(['members', 'members'])
    await press('Load earlier messages')
    await until('earlier', () => engine.calls.includes('loadEarlier cnv_1'))

    // A new view from the engine, and approvals that went.
    engine.waiting = []
    engine.views.set(
      'cnv_1',
      view({
        typing: [
          { userId: userIdOfGumbo(3), name: 'Blair B' },
          { userId: userIdOfGumbo(4), name: undefined }
        ]
      })
    )
    await act(async () => {
      engine.emit({ type: 'approvals' })
      engine.emit({ type: 'conversation', conversationId: 'cnv_1' })
      await delay(10)
    })
    expect(text()).contains('Blair B, Someone are typing…')
    expect(text()).not.contains('reset their chat keys')
  })

  it('opens a chat the list did not hold yet once it arrives', async function () {
    const engine = new FakeEngine()
    engine.refuseOpens = 1
    const shown = view({ messages: [message({ body: 'hello newcomer' })] })
    engine.views.set('cnv_1', shown)
    await render(
      <ConversationScreen
        engine={engine}
        userId={userIdOfGumbo(1)}
        conversationId="cnv_1"
        onMembers={() => {}}
        files={fakeFiles([])}
        swipe={false}
      />
    )
    await settle(50)
    await act(async () => {
      engine.emit({ type: 'conversations' })
      await delay(30)
    })
    await until('the chat', () => text().includes('hello newcomer'))
    expect(
      engine.calls.filter(call => call === 'open cnv_1').length
    ).greaterThanOrEqual(2)
  })

  it('says so when a chat cannot be opened at all', async function () {
    const engine = new FakeEngine()
    engine.refuseOpens = 100
    await render(
      <ConversationScreen
        engine={engine}
        userId={userIdOfGumbo(1)}
        conversationId="cnv_nope"
        onMembers={() => {}}
        files={fakeFiles([])}
        swipe={false}
      />
    )
    expect(text()).contains('Loading…')
    for (let i = 0; i < 8; i++) {
      await act(async () => {
        engine.emit({ type: 'conversations' })
        await delay(20)
      })
    }
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
  })

  it('heads a DM whose others have all left with who was in it', async function () {
    const { titles } = await open(
      view({
        conversation: chat({
          id: 'cnv_dm',
          kind: 'dm',
          scope: null,
          scopeName: null,
          memberCount: 1,
          title: dmTitle(
            userIdOfGumbo(1),
            [member(userIdOfGumbo(1), 'Trea Turner')],
            [{ userId: userIdOfGumbo(2), shortName: 'Aaron Judge', left: true }]
          )
        }),
        members: [member(userIdOfGumbo(1), 'Trea Turner')]
      })
    )
    expect(titles.at(-1)).equals('Aaron Judge (left)')
    expect(text()).not.contains('1 member')
    expect(labelled('Aaron Judge (left), Direct message')).not.equals(null)
  })

  it('keeps the member count out of the compact conversation identity', async function () {
    await open(view({ conversation: chat({ memberCount: 1 }) }))
    expect(text()).not.contains('1 member')
    expect(text()).not.contains('1 members')
    expect(labelled('Hawks, Team Members')).not.equals(null)
  })

  it('draws pictures from their bytes, opens a video, and saves a file', async function () {
    const { engine, log } = await open(
      view({
        messages: [
          message({
            body: '',
            attachments: [
              attachment(),
              attachment({
                id: 'cat_2',
                contentType: 'video/mp4',
                fileName: 'clip.mp4',
                size: 20526514,
                width: undefined,
                height: undefined
              }),
              attachment({
                id: 'cat_3',
                contentType: 'application/pdf',
                fileName: 'roster.pdf',
                size: 812
              }),
              attachment({
                id: 'cat_4',
                contentType: 'image/png',
                fileName: 'broken.png'
              }),
              attachment({
                id: 'cat_5',
                contentType: 'application/pdf',
                fileName: 'broken.pdf'
              })
            ]
          })
        ]
      })
    )
    await until('the picture', () =>
      [...document.querySelectorAll('img')].some(
        image =>
          image.getAttribute('src')?.startsWith('blob:photo.jpg') === true
      )
    )
    expect(text()).contains('That attachment could not be opened.')
    expect(text()).contains('19.6 MB')
    await press('Open clip.mp4')
    await until('the video', () => document.querySelector('video') != null)
    expect(document.querySelector('video')?.getAttribute('src')).equals(
      'blob:clip.mp4'
    )
    await press('Save roster.pdf')
    await until('the save', () => log.includes('save roster.pdf'))
    await press('Save broken.pdf')
    await until(
      'the failure',
      () => text().split('That attachment could not be opened.').length === 3
    )
    expect(engine.calls).includes('openAttachment clip.mp4')
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    expect(log).includes('release blob:photo.jpg')
  })
})

describe('the composer on its own', function () {
  it('opens the panel before activating even a single source', async function () {
    const picked: string[] = []
    await render(
      <Composer
        text=""
        onText={() => {}}
        enabled
        sending={false}
        context={undefined}
        onCancelContext={() => {}}
        attachments={[]}
        onRemoveAttachment={() => {}}
        sources={['files']}
        onAttach={source => picked.push(source)}
        onSend={() => {}}
      />
    )
    await press('Attach')
    expect(picked).deep.equals([])
    await press('File')
    expect(picked).deep.equals(['files'])
    expect(button('Send')).equals(undefined)
  })

  it('asks which, and can be put away', async function () {
    await render(
      <Composer
        text="hi"
        onText={() => {}}
        enabled
        sending={false}
        context={undefined}
        onCancelContext={() => {}}
        attachments={[]}
        onRemoveAttachment={() => {}}
        sources={['photos', 'files']}
        onAttach={() => {}}
        onSend={() => {}}
      />
    )
    await press('Attach')
    expect(button('Photos')).not.equals(undefined)
    await press('Close attachments')
    expect(button('Photos')).equals(undefined)
  })
})

describe('a swipe to reply', function () {
  it('is only a wrapper where there is no swipe', async function () {
    await render(
      <SwipeToReply enabled={false} onReply={() => {}}>
        <span>bubble</span>
      </SwipeToReply>
    )
    expect(text()).equals('bubble')
  })

  it('wraps the bubble in a gesture on a phone', async function () {
    await render(
      <SwipeToReply enabled onReply={() => {}}>
        <span>bubble</span>
      </SwipeToReply>
    )
    expect(text()).equals('bubble')
  })

  it('hands the detector a pan that starts, follows, replies and springs back', async function () {
    let started = 0
    let replies = 0
    await render(
      <SwipeToReply
        enabled
        onStart={() => (started += 1)}
        onReply={() => (replies += 1)}
      >
        <span data-testid="swiped">bubble</span>
      </SwipeToReply>
    )
    // The gesture the detector was given, from the bubble's React fiber: the
    // web build cannot drag one, so its own callbacks are called.
    const node = document.querySelector('[data-testid="swiped"]')!
    const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))!
    interface Fiber {
      memoizedProps?: { gesture?: { config: Record<string, unknown> } }
      return?: Fiber
    }
    let fiber = (node as unknown as Record<string, Fiber | undefined>)[key]
    while (fiber != null && fiber.memoizedProps?.gesture == null)
      fiber = fiber.return
    const config = fiber!.memoizedProps!.gesture!.config as {
      onUpdate: (event: { translationX: number }) => void
      onDeactivate: (event: { translationX: number; canceled: boolean }) => void
      onFinalize: () => void
    }
    const shift = (): string => node.parentElement!.style.transform
    await act(async () => {
      config.onUpdate({ translationX: 40 })
    })
    expect(started).equals(1)
    expect(shift()).contains('translateX(40px)')
    await act(async () => {
      config.onDeactivate({ translationX: 500, canceled: false })
      config.onFinalize()
    })
    expect(replies).equals(1)
    expect(shift()).contains('translateX(0px)')
  })

  it('follows the finger, replies past the threshold, and springs back', function () {
    const moved: number[] = []
    let replies = 0
    const pan = swipeHandlers(
      dx => moved.push(dx),
      () => {
        replies += 1
      }
    )
    pan.onUpdate({ translationX: -30 })
    pan.onUpdate({ translationX: 40 })
    pan.onDeactivate({ translationX: 10, canceled: false })
    expect(replies).equals(0)
    pan.onDeactivate({ translationX: 500, canceled: true })
    expect(replies).equals(0)
    pan.onDeactivate({ translationX: 500, canceled: false })
    expect(replies).equals(1)
    pan.onFinalize()
    expect(moved).deep.equals([0, 40, 0])
  })
})

describe('the emoji picker', function () {
  it('offers every group but the components, and searches by name and tag', async function () {
    expect(EMOJI.length).greaterThan(1800)
    expect(EMOJI_GROUPS.map(group => group.name)).includes('Smileys & emotion')
    expect(EMOJI_GROUPS.some(group => group.id === 2)).equals(false)
    expect(searchEmoji('')).deep.equals([])
    expect(searchEmoji('party').map(emoji => emoji.unicode)).includes('🎉')
    expect(searchEmoji('face', 5)).length(5)

    const picked: string[] = []
    let closed = 0
    await render(
      <EmojiPicker
        onPick={emoji => picked.push(emoji)}
        onClose={() => (closed += 1)}
      />
    )
    await press('grinning face')
    await press('Animals & nature')
    await press('dog face')
    await typeInto('More emoji', 'tada')
    await press('party popper')
    await press('Cancel')
    expect(picked).deep.equals(['😀', '🐶', '🎉'])
    expect(closed).equals(1)
  })
})

describe('starting a direct message', function () {
  this.timeout(10000)

  class FakeDms {
    calls: string[] = []
    adultsFor: string[] | undefined
    refuse: string | undefined
    people: ChatPerson[] = [
      {
        userId: userIdOfGumbo(7),
        shortName: 'Pat P',
        avatarUrl: null,
        affiliations: ''
      },
      {
        userId: userIdOfGumbo(8),
        shortName: 'Frankie F',
        avatarUrl: null,
        affiliations: ''
      }
    ]

    adults: IncludedAdult[] = [
      { userId: userIdOfGumbo(20), shortName: 'Glen G', label: 'Guardian' },
      { userId: userIdOfGumbo(21), shortName: 'Hank C', label: 'Coach · Hawks' }
    ]

    async dmCandidates(query = ''): Promise<ChatPerson[]> {
      this.calls.push(`candidates ${query}`)
      return this.people.filter(person =>
        person.shortName.toLowerCase().includes(query.toLowerCase())
      )
    }

    async includedAdults(
      playerIds: string[],
      query = ''
    ): Promise<IncludedAdult[]> {
      this.calls.push(`adults ${playerIds.join(',')} ${query}`)
      return query === ''
        ? this.adults
        : this.adults.filter(adult => adult.shortName.startsWith(query))
    }

    async createDm(userIds: string[]): Promise<ChatConversation> {
      this.calls.push(`create ${userIds.join(',')}`)
      if (this.refuse != null) {
        throw new HttpError('forbidden', 'no', { reason: this.refuse })
      }
      if (this.adultsFor != null && userIds.length === 1) {
        throw new HttpError('conflict', 'adult', {
          reason: 'adultRequired',
          playerIds: this.adultsFor
        })
      }
      return {
        id: 'cnv_dm',
        kind: 'dm',
        title: null,
        scope: null,
        scopeName: null,
        avatarName: null,
        leagueId: null,
        leaguePictureUrl: null,
        avatarUrl: null,
        lastSeq: 0,
        lastMessageAt: null,
        lastPostAt: null,
        lastOwnPostAt: null,
        hiddenBefore: null,
        lastPostId: null,
        lastPostSeq: 0,
        preferences: {
          pinned: false,
          muted: false,
          manualUnread: false,
          manualUnreadRevision: 0
        },
        unread: 0,
        canPost: true,
        canModerate: false,
        locked: false,
        noHolder: false,
        closed: false,
        memberCount: userIds.length + 1,
        people: []
      }
    }
  }

  it('picks from the candidates and starts the conversation', async function () {
    const dms = new FakeDms()
    const engine = new FakeEngine()
    const created: string[] = []
    await render(
      <NewDmScreen
        client={dms}
        engine={engine}
        onCreated={conversation => created.push(conversation.id)}
        pauseMs={0}
      />
    )
    await until('the candidates', () => text().includes('Frankie F'))
    await typeInto('Name', 'Fra')
    await until('the search', () => !text().includes('Pat P'))
    await press('Pick Frankie F')
    expect((labelled('Name') as HTMLInputElement).value).equals('')
    expect(document.activeElement).equals(labelled('Name'))
    await press('Remove Frankie F')
    await press('Pick Frankie F')
    await press('Start conversation')
    await until('the conversation', () => created.length === 1)
    expect(dms.calls).includes(`create ${userIdOfGumbo(8)}`)
    expect(engine.calls).includes('refresh')
    await typeInto('Name', 'zzz')
    await until('nobody', () => text().includes('Nobody matches.'))
  })

  it('draws each candidate’s affiliation line under the name, and finds a full name by its surname', async function () {
    const dms = new FakeDms()
    dms.people = [
      {
        userId: userIdOfGumbo(30),
        shortName: 'Cal Ripken',
        compactName: 'Cal R',
        avatarUrl: null,
        affiliations: 'Demo Hawks'
      },
      {
        userId: userIdOfGumbo(31),
        shortName: 'Barry L',
        avatarUrl: null,
        affiliations: ''
      }
    ]
    await render(
      <NewDmScreen
        client={dms}
        engine={new FakeEngine()}
        onCreated={() => {}}
        pauseMs={0}
      />
    )
    await until('the candidates', () => text().includes('Cal Ripken'))
    const row = (name: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.getAttribute('aria-label') === `Pick ${name}`
      )!
    expect(row('Cal Ripken').textContent).equals('CRCal RipkenDemo Hawks')
    expect(row('Barry L').textContent).equals('BLBarry L')
    // The server matches the full name the row carries; the screen asks it
    // with the surname typed and lists what it answers.
    await typeInto('Name', 'Ripken')
    await until('the search', () => !text().includes('Barry L'))
    expect(dms.calls).includes('candidates Ripken')
    expect(row('Cal Ripken').textContent).equals('CRCal RipkenDemo Hawks')
  })

  it('debounces searches and never publishes an older response or error', async function () {
    const dms = new FakeDms()
    dms.people = [{ ...dms.people[0], shortName: 'Lou Gehrig' }]
    const waiting = new Map<
      string,
      {
        resolve: (people: ChatPerson[]) => void
        reject: (error: Error) => void
      }
    >()
    dms.dmCandidates = async (query = '') => {
      dms.calls.push(query)
      if (query === '') return dms.people
      return await new Promise((resolve, reject) =>
        waiting.set(query, { resolve, reject })
      )
    }
    await render(
      <NewDmScreen
        client={dms}
        engine={new FakeEngine()}
        onCreated={() => {}}
      />
    )
    await until('initial people', () => text().includes('Lou Gehrig'))
    await typeInto('Name', 'Lou')
    expect(document.querySelector('[role="progressbar"]')).not.equals(null)
    expect(text()).not.includes('Lou Gehrig')
    await settle(300)
    expect(dms.calls).deep.equals([''])
    await typeInto('Name', 'Ted')
    await settle(300)
    expect(dms.calls).deep.equals([''])
    await until('debounced request', () => waiting.has('Ted'))
    expect(dms.calls).deep.equals(['', 'Ted'])
    await typeInto('Name', 'Ted ')
    await act(async () => {
      waiting.get('Ted')!.resolve(dms.people)
    })
    expect(text()).not.includes('Lou Gehrig')
    await until('new generation', () => dms.calls.length === 3)
    await typeInto('Name', 'Hank')
    await act(async () => {
      waiting.get('Ted')!.reject(new Error('old request'))
    })
    expect(text()).not.includes(lstrings.chat_new_failed)
    expect(text()).not.includes(lstrings.chat_new_search_failed)
    expect(text()).not.includes(lstrings.chat_new_none)
    await until('latest request', () => waiting.has('Hank'))
    await act(async () => {
      waiting.get('Hank')!.reject(new Error('request failed'))
    })
    expect(text()).includes(lstrings.chat_new_search_failed)
    expect(text()).not.includes(lstrings.chat_new_failed)
    expect(text()).not.includes(lstrings.chat_new_none)
    expect(document.querySelector('[role="progressbar"]')).equals(null)
    await typeInto('Name', '')
    await until('recovered', () => text().includes('Lou Gehrig'))
  })

  it('opens Include another adult on adultRequired and starts again with them', async function () {
    const dms = new FakeDms()
    dms.adultsFor = [userIdOfGumbo(7)]
    const created: string[] = []
    await render(
      <NewDmScreen
        client={dms}
        engine={new FakeEngine()}
        onCreated={conversation => created.push(conversation.id)}
        pauseMs={0}
      />
    )
    await until('the candidates', () => text().includes('Pat P'))
    await press('Pick Pat P')
    await press('Start conversation')
    await until('the sheet', () => text().includes('Include another adult'))
    await until('the suggestions', () => text().includes('Glen G'))
    expect(text()).contains('Suggested')
    expect(text()).contains('Coach · Hawks')
    expect(dms.calls).includes(`adults ${userIdOfGumbo(7)} `)
    await typeInto('Search for an adult', 'Eddie')
    await until('no match', () => text().includes('Nobody matches that name.'))
    expect(text()).contains('Matches')
    await typeInto('Search for an adult', 'Hank')
    await until('Hank', () => text().includes('Hank C'))
    expect(text()).not.contains('Glen G')
    await press('Include Hank C')
    await press('Do not include Hank C')
    await press('Include Hank C')
    await typeInto('Search for an adult', '')
    await until('the suggestions again', () => text().includes('Glen G'))
    await press('Include Glen G')
    await press('Start with them')
    await until('the conversation', () => created.length === 1)
    expect(dms.calls).includes(
      `create ${[7, 21, 20].map(userIdOfGumbo).join(',')}`
    )
  })

  it('says who cannot be named, holds a DM to twenty, and closes the sheet', async function () {
    const dms = new FakeDms()
    dms.people = Array.from({ length: 22 }, (_, index) => ({
      userId: userIdOfGumbo(100 + index),
      shortName: `Person ${index}`,
      avatarUrl: null,
      affiliations: ''
    }))
    await render(
      <NewDmScreen
        client={dms}
        engine={new FakeEngine()}
        onCreated={() => {}}
        pauseMs={0}
      />
    )
    await until('the candidates', () => text().includes('Person 21'))
    for (let index = 0; index < 20; index++) {
      await press(`Pick Person ${index}`)
    }
    expect(text()).contains('A conversation holds at most 20 people.')
    dms.refuse = 'notCandidate'
    await press('Start conversation')
    await until('the refusal', () =>
      text().includes('You cannot start a conversation with Person 0')
    )
    dms.refuse = 'other'
    await press('Start conversation')
    await until('the failure', () =>
      text().includes('The conversation could not be started.')
    )
    dms.refuse = undefined
    dms.adultsFor = [userIdOfGumbo(100)]
  })

  it('cancels the sheet', async function () {
    const dms = new FakeDms()
    dms.adultsFor = [userIdOfGumbo(7)]
    dms.includedAdults = async () => {
      throw new Error('offline')
    }
    await render(
      <NewDmScreen
        client={dms}
        engine={new FakeEngine()}
        onCreated={() => {}}
        pauseMs={0}
      />
    )
    await until('the candidates', () => text().includes('Pat P'))
    await press('Pick Pat P')
    await press('Start conversation')
    await until('the sheet', () => text().includes('Include another adult'))
    await until('the failure', () =>
      text().includes('The conversation could not be started.')
    )
    await press('Cancel')
    await until(
      'the sheet to go',
      () => !text().includes('Include another adult')
    )
  })
})

describe('members, approvals and safety numbers', function () {
  this.timeout(10000)

  it('lists members with their affiliation lines, approves a reset identity, and shows a safety number', async function () {
    const engine = new FakeEngine()
    engine.views.set(
      'cnv_1',
      view({
        members: [
          member(userIdOfGumbo(1), 'Blair B'),
          member(userIdOfGumbo(2), 'Hank C', {
            label: 'Coach · Guardian',
            affiliations: 'Guardian of Mike T · Demo Hawks',
            isModerator: true
          }),
          member(userIdOfGumbo(9), 'Drew D', { safetyNumberChanged: true })
        ]
      })
    )
    engine.waiting = [
      {
        requestId: 7,
        canApprove: true,
        conversationId: 'cnv_1',
        conversationTitle: 'Hawks Members',
        userId: userIdOfGumbo(9),
        name: 'Drew D',
        oldSafetyNumber: Array(16).fill('abandon').join(' '),
        newSafetyNumber: Array(16).fill('ability').join(' ')
      },
      {
        requestId: 8,
        canApprove: true,
        conversationId: 'cnv_other',
        conversationTitle: 'Elsewhere',
        userId: userIdOfGumbo(9),
        name: 'Drew D',
        oldSafetyNumber: undefined,
        newSafetyNumber: Array(16).fill('able').join(' ')
      },
      // The person's own reset is never put to them.
      {
        requestId: 6,
        canApprove: true,
        conversationId: 'cnv_1',
        conversationTitle: 'Hawks Members',
        userId: userIdOfGumbo(1),
        name: 'Blair B',
        oldSafetyNumber: Array(16).fill('about').join(' '),
        newSafetyNumber: Array(16).fill('above').join(' ')
      }
    ]
    await render(
      <ChatInfoScreen
        showMembers
        engine={engine}
        client={{ leaveDm: async () => ({ closed: false }) }}
        conversationId="cnv_1"
        userId={userIdOfGumbo(1)}
        onLeft={() => {}}
      />
    )
    await until(
      'the members',
      () => document.querySelector('[data-testid="chat-info-members"]') != null
    )
    await until('the approval', () => text().includes('reset their chat keys'))
    const words = text()
    // The affiliation line takes the label's place; the badge stays.
    expect(words).contains('Guardian of Mike T · Demo Hawks')
    expect(words).not.contains('Coach · Guardian')
    expect(words).contains('Moderator')
    expect(words).contains('Drew D’s safety words changed')
    expect(words).contains('Blair B (You)')
    expect(words).contains('abandonabandon')
    expect(words).contains('abilityability')
    expect(words).not.contains('ableable')
    expect(words).not.contains('Blair B reset')
    expect(words).not.contains('aboutabout')
    expect(button('Leave this conversation')).equals(undefined)
    // A device without a key that grants it is not asked at all.
    await act(async () => {
      engine.waiting[0].canApprove = false
      engine.emit({ type: 'approvals' })
    })
    expect(button('Approve Drew D')).equals(undefined)
    expect(text()).not.contains('reset their chat keys')
    expect(text()).not.contains('Waiting for approval')
    expect(text()).not.contains('older keys')
    // The key arrives: the card appears, ready to approve.
    await act(async () => {
      engine.waiting[0].canApprove = true
      engine.emit({ type: 'approvals' })
    })
    await until('the approval again', () =>
      text().includes('reset their chat keys')
    )
    expect(button('Approve Drew D')?.getAttribute('aria-disabled')).not.equals(
      'true'
    )
    await press('Approve Drew D')
    await until(
      'the approval to go',
      () => !text().includes('reset their chat keys')
    )
    expect(engine.calls).includes('approve 7')

    await act(async () => {
      document
        .querySelector<HTMLElement>(
          `[data-testid="chat-info-member-${userIdOfGumbo(2)}"]`
        )!
        .click()
    })
    await until('the digits', () => text().includes('Safety words with Hank C'))
    const grid = labelled('Safety words with Hank C')
    expect(grid?.children.length).equals(16)
    expect(
      [...(grid?.children ?? [])].every(cell =>
        /^[a-z]+$/.test(cell.textContent ?? '')
      )
    ).equals(true)
    await press('Done')
    await until('the members again', () =>
      text().includes('Guardian of Mike T · Demo Hawks')
    )
  })

  it('says when an approval fails, and lets a DM member leave', async function () {
    const engine = new FakeEngine()
    engine.views.set(
      'cnv_dm',
      view({
        conversation: chat({
          id: 'cnv_dm',
          kind: 'dm',
          title: 'Pat P',
          scope: null
        })
      })
    )
    engine.waiting = [
      {
        requestId: 99,
        canApprove: true,
        conversationId: 'cnv_dm',
        conversationTitle: 'Pat P',
        userId: userIdOfGumbo(9),
        name: undefined,
        oldSafetyNumber: undefined,
        newSafetyNumber: Array(16).fill('ability').join(' ')
      }
    ]
    let left = 0
    const asked: string[] = []
    await render(
      <ChatInfoScreen
        showMembers
        engine={engine}
        client={{
          leaveDm: async id => {
            asked.push(id)
            return { closed: true }
          }
        }}
        conversationId="cnv_dm"
        userId={userIdOfGumbo(1)}
        onLeft={() => (left += 1)}
      />
    )
    await until('the approval', () => text().includes('Former member reset'))
    expect(text()).contains('—')
    await press('Approve Former member')
    await until('the failure', () =>
      text().includes('That did not work. Try again.')
    )
    await press('Leave this conversation')
    await until('left', () => left === 1)
    expect(asked).deep.equals(['cnv_dm'])
  })

  it('says when the members cannot be read', async function () {
    const engine = new FakeEngine()
    await render(
      <ChatInfoScreen
        showMembers
        engine={engine}
        client={{ leaveDm: async () => ({ closed: false }) }}
        conversationId="cnv_missing"
        userId={userIdOfGumbo(1)}
        onLeft={() => {}}
      />
    )
    await until('the failure', () =>
      text().includes('Chat could not be opened.')
    )
  })

  it('shows sixteen words in four columns, or says why not', async function () {
    const engine = new FakeEngine()
    let done = 0
    await render(
      <SafetyNumberScreen
        engine={engine}
        userId={userIdOfGumbo(5)}
        name="Blair B"
        onDone={() => (done += 1)}
      />
    )
    await until('the digits', () => text().includes('help'))
    const grid = labelled('Safety words with Blair B')
    const groups = [...(grid?.children ?? [])].map(cell => cell.textContent)
    expect(groups).length(16)
    expect(groups.join(' ')).equals(SAFETY)
    expect(text()).contains('Compare these 16 words with Blair B')
    await press('Done')
    expect(done).equals(1)
    await act(async () => {
      root?.unmount()
    })
    await render(
      <SafetyNumberScreen
        engine={engine}
        userId={userIdOfGumbo(405)}
        name="Riley R"
        onDone={() => {}}
      />
    )
    await until('none', () =>
      text().includes('Riley R has not set up chat yet.')
    )
    await act(async () => {
      root?.unmount()
    })
    await render(
      <SafetyNumberScreen
        engine={engine}
        userId={userIdOfGumbo(404)}
        name="X"
        onDone={() => {}}
      />
    )
    await until('failure', () => text().includes('Chat could not be opened.'))
  })
})

describe('entity chat links on a team or season page', function () {
  it('opens each chat, and shows an empty section without one', async function () {
    const opened: string[] = []
    await render(
      <ChatLinks
        chats={[
          { id: 'a', title: 'Hawks Members' },
          { id: 'b', title: 'Hawks Staff' }
        ]}
        onOpen={link => opened.push(link.id)}
      />
    )
    await press('Open Hawks Staff')
    expect(opened).deep.equals(['b'])
    await act(async () => {
      root?.unmount()
    })
    await render(<ChatLinks chats={[]} onOpen={() => {}} />)
    expect(text()).contains('No chats available.')
  })
})

describe('attachments in a browser', function () {
  it('reads what the file input was given', async function () {
    const picked = await readPicked(
      [
        new File([new Uint8Array([1, 2, 3])], 'photo.jpg', {
          type: 'image/jpeg'
        }),
        new File([new Uint8Array([4, 5])], 'notes.txt', { type: '' }),
        new File([new Uint8Array([6])], 'clip.mp4', { type: 'video/mp4' })
      ],
      20
    )
    expect(picked.map(file => [file.fileName, file.contentType])).deep.equals([
      ['photo.jpg', 'image/jpeg'],
      ['notes.txt', 'application/octet-stream'],
      ['clip.mp4', 'video/mp4']
    ])
    expect([...picked[0].bytes]).deep.equals([1, 2, 3])
    expect([...picked[1].bytes]).deep.equals([4, 5])
  })

  it('reads a picture’s size where the browser can, and goes on where not', async function () {
    const g = globalThis as { createImageBitmap?: unknown }
    const real = g.createImageBitmap
    const photo = (): File =>
      new File([new Uint8Array([1])], 'p.png', { type: 'image/png' })
    try {
      let closed = 0
      g.createImageBitmap = async () => ({
        width: 640,
        height: 480,
        close: () => {
          closed += 1
        }
      })
      const [sized] = await readPicked([photo()], 20)
      expect([sized.width, sized.height, closed]).deep.equals([640, 480, 1])
      g.createImageBitmap = async () => {
        throw new Error('not a picture')
      }
      const [unread] = await readPicked([photo()], 20)
      expect(unread.width).equals(undefined)
      g.createImageBitmap = undefined
      const [none] = await readPicked([photo()], 20)
      expect(none.width).equals(undefined)
    } finally {
      g.createImageBitmap = real
    }
  })

  it('reads a video’s size and length, and gives up on an error or a wait', async function () {
    // Replaced for the test, through plain records so nothing is unbound.
    const url = URL as unknown as Record<string, unknown>
    const doc = document as unknown as Record<string, unknown>
    const real = {
      createObjectURL: url.createObjectURL,
      revokeObjectURL: url.revokeObjectURL,
      createElement: doc.createElement
    }
    const make = (tag: string): HTMLElement =>
      (real.createElement as (tag: string) => HTMLElement).call(document, tag)
    const DomEvent = (
      document.defaultView as unknown as { Event: typeof Event }
    ).Event
    const revoked: string[] = []
    url.createObjectURL = () => 'blob:clip'
    url.revokeObjectURL = (made: string) => {
      revoked.push(made)
    }
    let next: (video: HTMLVideoElement) => void = () => {}
    doc.createElement = (tag: string) => {
      const made = make(tag)
      if (tag === 'video') {
        setTimeout(() => {
          next(made as HTMLVideoElement)
        }, 1)
      }
      return made
    }
    const clip = (): File =>
      new File([new Uint8Array([1])], 'c.mp4', { type: 'video/mp4' })
    const meta = (
      video: HTMLVideoElement,
      width: number,
      duration: number
    ): void => {
      Object.defineProperty(video, 'videoWidth', { value: width })
      Object.defineProperty(video, 'videoHeight', { value: 360 })
      Object.defineProperty(video, 'duration', { value: duration })
      video.dispatchEvent(new DomEvent('loadedmetadata'))
    }
    try {
      next = video => {
        meta(video, 640, 12.3456)
      }
      const [loaded] = await readPicked([clip()], 1000)
      expect([loaded.width, loaded.height, loaded.durationMs]).deep.equals([
        640, 360, 12346
      ])
      next = video => {
        meta(video, 640, Infinity)
      }
      const [endless] = await readPicked([clip()], 1000)
      expect(endless.durationMs).equals(0)
      next = video => {
        meta(video, 0, 1)
      }
      const [blank] = await readPicked([clip()], 1000)
      expect(blank.width).equals(undefined)
      next = video => {
        video.dispatchEvent(new DomEvent('error'))
      }
      const [broken] = await readPicked([clip()], 1000)
      expect(broken.width).equals(undefined)
      next = () => {}
      const [waited] = await readPicked([clip()], 20)
      expect(waited.width).equals(undefined)
      expect(revoked).deep.equals(Array(5).fill('blob:clip'))
    } finally {
      Object.assign(url, {
        createObjectURL: real.createObjectURL,
        revokeObjectURL: real.revokeObjectURL
      })
      doc.createElement = real.createElement
    }
  })

  it('opens the browser’s picker, and hands back what was chosen', async function () {
    const chosen = pickFiles('files')
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')
    expect(input?.multiple).equals(false)
    expect(input?.accept).equals('')
    Object.defineProperty(input, 'files', {
      value: [
        new File([new Uint8Array([9])], 'a.pdf', { type: 'application/pdf' })
      ]
    })
    input!.dispatchEvent(new (page().Event)('change'))
    const files = await chosen
    expect(files.map(file => file.fileName)).deep.equals(['a.pdf'])
    expect(document.querySelector('input[type="file"]')).equals(null)

    const cancelled = pickFiles('photos')
    expect(
      document.querySelector<HTMLInputElement>('input[type="file"]')?.accept
    ).equals('image/*,video/*')
    document
      .querySelector<HTMLInputElement>('input[type="file"]')!
      .dispatchEvent(new (page().Event)('cancel'))
    expect(await cancelled).deep.equals([])
  })

  it('shows bytes from a Blob URL, lets it go, and saves a download', async function () {
    const made: string[] = []
    const revoked: string[] = []
    const held = {
      create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
      revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    }
    URL.createObjectURL = () => {
      made.push('blob:x')
      return 'blob:x'
    }
    URL.revokeObjectURL = url => {
      revoked.push(url)
    }
    try {
      expect(await bytesUri(new Uint8Array([1]), 'image/png', 'a.png')).equals(
        'blob:x'
      )
      await releaseUri('blob:x')
      await releaseUri('file:///not-mine')
      expect(revoked).deep.equals(['blob:x'])
      let clicked = ''
      const anchor = page().HTMLAnchorElement.prototype
      anchor.click = function (this: HTMLAnchorElement) {
        clicked = `${this.download} ${this.href}`
      }
      try {
        await saveFile(new Uint8Array([1]), 'application/pdf', 'roster.pdf')
      } finally {
        // The element's own click, on HTMLElement's prototype, again.
        Reflect.deleteProperty(anchor, 'click')
      }
      expect(clicked).equals('roster.pdf blob:x')
      expect(document.querySelector('a')).equals(null)
    } finally {
      for (const [name, descriptor] of [
        ['createObjectURL', held.create],
        ['revokeObjectURL', held.revoke]
      ] as const) {
        if (descriptor == null) Reflect.deleteProperty(URL, name)
        else Object.defineProperty(URL, name, descriptor)
      }
    }
  })
})

describe('an attachment on its own', function () {
  it('keeps a picture’s box until its bytes open', async function () {
    const engine = new FakeEngine()
    const log: string[] = []
    let finish: (bytes: Uint8Array) => void = () => {}
    engine.openAttachment = async () =>
      await new Promise<Uint8Array>(resolve => {
        finish = resolve
      })
    await render(
      <AttachmentView
        attachment={attachment()}
        engine={engine}
        files={fakeFiles(log)}
        maxWidth={320}
      />
    )
    const box = labelled('photo.jpg')
    expect(box?.querySelector('img')).equals(null)
    await act(async () => {
      root?.unmount()
      finish(new Uint8Array([1]))
      await delay(20)
    })
    root = undefined
    // Opened after the view went: its URL is let go at once.
    expect(log).deep.equals(['uri photo.jpg', 'release blob:photo.jpg'])
  })
})

describe('web chat search controls', function () {
  it('keeps the native chat list on its existing actions', async function () {
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    try {
      const engine = Object.assign(new FakeEngine(), {
        chatSearchSource: () => ({
          conversations: [],
          loading: false,
          failed: false
        })
      })
      engine.list = [chat()]
      await render(
        <ChatListScreen
          engine={engine}
          search={new ChatSearchSession()}
          narrow
          onOpen={() => {}}
          onNewMessage={() => {}}
        />
      )
      expect(document.querySelector('[data-testid="chat-search-open"]')).equals(
        null
      )
      expect(button(lstrings.chat_new_message)).not.equals(undefined)
    } finally {
      Object.defineProperty(Platform, 'OS', platform)
    }
  })
  it('keeps both member-name results available through successive wide selections', async function () {
    const session = new ChatSearchSession()
    const rooms = [
      chat({ id: 'cnv_first', kind: 'teamMembers', title: 'First group' }),
      chat({ id: 'cnv_second', kind: 'teamStaff', title: 'Second group' })
    ]
    const engine = Object.assign(new FakeEngine(), {
      chatSearchSource: () => ({
        conversations: rooms.map(room => ({
          chat: room,
          memberNames: ['Fixture pitcher'],
          messages: []
        })),
        loading: false,
        failed: false
      })
    })
    engine.list = rooms
    const opened: string[] = []
    function List(): React.ReactElement {
      const [selected, setSelected] = React.useState<string>()
      return (
        <ChatListScreen
          engine={engine}
          search={session}
          narrow={false}
          selectedId={selected}
          selectedVisible={selected != null}
          onNewMessage={() => {}}
          onOpen={room => {
            opened.push(room.id)
            setSelected(room.id)
          }}
        />
      )
    }
    await render(<List />)
    await act(async () => {
      session.open()
      session.query('pitcher')
    })
    // A full refresh invalidates all scope rosters until those reads finish.
    let reloaded = false
    engine.refresh = async () => {
      reloaded = true
      return await new Promise(() => {})
    }
    for (const room of rooms) {
      const hit = document.querySelector<HTMLElement>(
        '[data-testid="chat-search-conversation-' + room.id + '"]'
      )
      expect(hit).not.equals(null)
      await act(async () => {
        hit!.click()
        await delay(10)
      })
      expect(reloaded).equals(false)
    }
    expect(opened).deep.equals(rooms.map(room => room.id))
  })

  for (const narrow of [false, true]) {
    it(
      'keeps a query and chooses precise posts on ' +
        (narrow ? 'narrow' : 'wide') +
        ' web',
      async function () {
        const session = new ChatSearchSession()
        const current = chat({ title: 'Batting group' })
        let pending = true
        let failed = false
        const retries: boolean[] = []
        const engine = Object.assign(new FakeEngine(), {
          chatSearchSource: () => ({
            conversations: [
              {
                chat: current,
                memberNames: ['Fixture pitcher'],
                messages: [
                  message({
                    id: 'msg_first',
                    body: 'Café practice',
                    senderName: 'Cal'
                  }),
                  message({
                    id: 'msg_second',
                    body: 'Café lineup',
                    senderName: undefined
                  })
                ]
              },
              {
                chat: chat({
                  id: 'cnv_staff',
                  kind: 'teamStaff',
                  title: 'Hawks Staff'
                }),
                memberNames: [],
                messages: []
              }
            ],
            loading: pending,
            failed
          }),
          prepareSearchMembers: (retry = false) => {
            retries.push(retry)
          }
        })
        engine.list = [current]
        const opened: string[] = []
        let created = 0
        await render(
          <ChatListScreen
            engine={engine}
            search={session}
            narrow={narrow}
            onOpen={item => opened.push(item.id)}
            onNewMessage={() => {
              created++
            }}
          />
        )
        const clickId = async (id: string): Promise<void> => {
          const el = document.querySelector<HTMLElement>(
            '[data-testid="' + id + '"]'
          )
          expect(el, id).not.equals(null)
          await act(async () => {
            el!.click()
            await delay(20)
          })
        }
        await clickId('chat-search-open')
        expect(text()).contains(lstrings.chat_search_loading)
        await typeInto(lstrings.chat_search_placeholder, 'hawks')
        expect(text()).contains('Hawks · Team Members')
        expect(text()).contains('Hawks · Team Staff')
        pending = false
        failed = true
        await act(async () => {
          engine.emit({ type: 'conversations' })
          await delay(10)
        })
        expect(text()).contains(lstrings.chat_search_partial)
        await press(lstrings.common_retry)
        expect(retries).includes(true)
        await typeInto(lstrings.chat_search_placeholder, 'no match')
        expect(text()).not.contains(lstrings.chat_search_no_results)
        failed = false
        await act(async () => {
          engine.emit({ type: 'conversations' })
          await delay(10)
        })
        expect(text()).contains(lstrings.chat_search_no_results)
        await press('Clear search')
        expect(document.activeElement).equals(
          labelled(lstrings.chat_search_placeholder)
        )
        await typeInto(lstrings.chat_search_placeholder, 'cafe')
        expect(text()).contains(lstrings.chat_search_sender_unavailable)
        expect(opened).deep.equals([])
        await clickId('chat-search-message-msg_second')
        const first = session.snapshot().jump!
        expect(first.messageId).equals('msg_second')
        expect(session.take(first)).equals(true)
        expect(session.take(first)).equals(false)
        await clickId('chat-search-message-msg_first')
        expect(session.snapshot().jump!.messageId).equals('msg_first')
        expect(session.take(first)).equals(false)
        expect(session.snapshot().query).equals('cafe')
        await typeInto(lstrings.chat_search_placeholder, 'pitcher')
        await clickId('chat-search-conversation-' + current.id)
        expect(session.snapshot().jump).equals(undefined)
        await clickId('chat-search-close')
        expect(session.snapshot()).deep.equals({ open: false, query: '' })
        await press(lstrings.chat_new_message)
        expect(created).equals(1)
        expect(opened).deep.equals([current.id, current.id, current.id])
      }
    )
  }
})
