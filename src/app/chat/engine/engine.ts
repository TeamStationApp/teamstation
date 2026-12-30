import type {
  ChatBlock,
  ChatConversation,
  ChatDmPerson,
  ChatGrantRequest,
  ChatHistoryRequest,
  ChatKindName,
  ChatMember,
  ChatMessage,
  ChatPin,
  ChatPreferences
} from '../../../common/api'
import { REQUEST_DEADLINE_MS } from '../../../common/api'
import {
  type AttachmentRef,
  type ChatContent,
  isVideoPoster,
  type PosterRef
} from '../../../common/chatContent'
import { originalReportContent } from '../../../common/chatContent'
import { fromUtf8 } from '../../../common/chatCrypto/bytes'
import { safetyWords as safetyNumber } from '../../../common/chatCrypto/safetyNumber'
import { messageKey, openWithMessageKey } from '../../../common/chatCrypto/seal'
import {
  blobLength,
  openAttachment as decryptAttachment
} from '../../../common/chatCrypto/stream'
import {
  type ChatLinkPreview,
  isPreviewThumbnail,
  MAX_THUMBNAIL_BYTES
} from '../../../common/chatLinkPreview'
import { HttpError } from '../../../common/errors'
import type { ChatSocketEvent, GameSocket } from '../../../common/gameSocket'
import { lstrings, sprintf } from '../../locales/strings'
import { BACKOFF_MS, JITTER } from '../../sync/outbox'
import { messagePreview } from '../chatModel'
import { b64, type ChatKeyStore, epochKeyOf, unb64 } from '../keyRecord'
import { readPreviewBlob } from '../previewBlob'
import { rasterDimensions } from '../previewImage'
import { foldMessages, type MessageView } from './apply'
import {
  type ChatEngineClient,
  ChatEngineError,
  ChatPostStands,
  type EngineContext,
  isGone,
  KeyHolder,
  uncertainDelivery,
  UnconfirmedChatBlock,
  UnconfirmedChatPost
} from './context'
import { fieldsOf, IdentityCache } from './decrypt'
import { approveGrant, fillGrants } from './grants'
import {
  type HistoryRecovery,
  type SendReadiness,
  sendReadinessOf
} from './historyReadiness'
import {
  approveHistoryGrant,
  fillHistoryGrants,
  heldHistoryEpoch
} from './historyRecovery'
import {
  type ChatSetup,
  type Enrolment,
  ensureEnrolled,
  holdsStore,
  StaleChatSetupError
} from './links'
import { headOf, syncLog } from './log'
import { ImageCache, SharedLoads, stands } from './posterCache'
import { replyExcerpt } from './reply'
import {
  downloadAttachment,
  type FetchBytes,
  fetchBytes,
  type OutgoingFile,
  type PostAttempt,
  postContent,
  uploadAttachment,
  uploadPoster
} from './send'
import {
  type ChatEngineListener,
  ChatMemory,
  type ConversationState
} from './store'
import {
  askedNow,
  historyStreaming,
  holdsLatest,
  loadEarlier,
  openPending,
  overtaken,
  stateOf,
  syncEpochs,
  syncHistoryBoxes,
  syncList,
  syncMembers,
  syncMessages,
  syncReads
} from './sync'

/**
 * The chat engine: everything the chat screens need, in plain TypeScript.
 *
 * It holds the session's chats in memory, keeps them current from the
 * socket's chat hints (`GameSocket.onChat`, registered when the app starts),
 * and does the key work behind the screens: epochs before a send, grants
 * for members who need history, the verified membership record, and the
 * pinned identities. Screens read `conversations()` and `view(id)` and
 * `subscribe` to know when to read them again.
 *
 * `start()` brings the device to `ready` (or says it must `link` or
 * `reset`, which `LinkDeviceScreen` handles); the list can be read before.
 */

/**
 * A DM's name, from the short names of its other members: the current ones
 * (from its members once read, else from the list), or, once they have all
 * left, the people who were in it with you, each marked "(left)", and "Just
 * you" when nobody else ever was.
 */
export function dmTitle(
  userId: string,
  members: ChatMember[] | undefined,
  people: Array<Pick<ChatDmPerson, 'userId' | 'shortName' | 'left'>>
): string {
  const current =
    members == null
      ? people.filter(person => !person.left)
      : members.filter(member => member.userId !== userId)
  if (current.length > 0) {
    return current.map(person => person.shortName).join(', ')
  }
  const gone = people.filter(person => person.userId !== userId)
  if (gone.length === 0) return lstrings.chat_dm_just_you
  return gone
    .map(person => sprintf(lstrings.chat_dm_left, person.shortName))
    .join(', ')
}

/** One chat as the list shows it. */
export interface ConversationListItem {
  id: string
  kind: ChatKindName
  /** The scope's chat title, or a DM's members by short name. */
  title: string
  scope: ChatConversation['scope']
  /** The scope's own name (team, division title, league); null for a DM. */
  scopeName: string | null
  lastSeq: number
  /** When the newest message was posted, as last read; null before any. */
  lastMessageAt: string | null
  lastPostAt?: string | null
  lastPostId?: string | null
  lastPostSeq?: number
  preferences?: ChatPreferences
  preview?: string
  /** The latest preview comes from authenticated, readable message content. */
  previewReadable?: boolean
  /** A current preview attempt failed; a visible row can retry it explicitly. */
  previewFailed?: boolean
  previewRetrying?: boolean
  avatarUrl?: string | null
  avatarName?: string | null
  /** A division chat's league, whose colour and picture its tile falls back on. */
  leagueId?: string | null
  leaguePictureUrl?: string | null
  people?: ChatConversation['people']
  unread: number
  canPost: boolean
  canModerate: boolean
  /** History is locked: this device holds no key for the latest epoch. */
  locked: boolean
  /** Nobody holds the latest key: the next send starts a new chain. */
  noHolder: boolean
  closed: boolean
  memberCount: number
  /** The membership record failed to verify on this device. */
  unverified: boolean
}

export interface MemberView extends ChatMember {
  /** The person's safety number changed since this device first saw it. */
  safetyNumberChanged: boolean
}

const sameMember = (one: MemberView, other: MemberView): boolean =>
  Object.keys(one).length === Object.keys(other).length &&
  Object.entries(one).every(([key, value]) =>
    Object.is(value, Reflect.get(other, key))
  )

/** What the conversation screen draws. */
export interface ConversationView {
  /**
   * How many doubts the engine had had when it made this view (`doubtOf`).
   * Two views with one number were made from one block list, with no doubt
   * between them.
   */
  doubt?: number
  /**
   * The engine is reading the conversation again: what it holds may lack
   * messages and pins, or hold those of a person blocked since.
   */
  rereading?: true
  pins?: ChatPin[]
  conversation: ConversationListItem
  messages: MessageView[]
  members: MemberView[]
  /** Who is typing now, other than the person. */
  typing: Array<{ userId: string; name: string | undefined }>
  /** "History is locked — it unlocks when another member opens TeamStation". */
  historyLocked: boolean
  sendReadiness?: SendReadiness
  historyRecovery?: HistoryRecovery
  /** "Earlier messages can't be opened". */
  earlierLost: boolean
  /** "Membership record could not be verified". */
  unverified: boolean
  /** Whether and why the composer is off. */
  composer: 'enabled' | 'locked' | 'readOnly' | 'closed'
  /** Older messages are on the server; `loadEarlier` reads them. */
  hasEarlier: boolean
  /** Verified envelope paging cursor, including pages without visible posts. */
  historyBefore?: number
  /** Read metadata is unavailable until a completed server synchronization. */
  readsReady?: boolean
  ownReadSeq?: number
  /** "<name>'s safety number changed", where the record says so. */
  safetyChanges: Array<{
    userId: string
    name: string | undefined
    seq: number
    at: number
  }>
}

/** A reset identity's request, waiting for an approver to tap Approve. */
export interface GrantApproval {
  requestId: number | string
  /**
   * Approving also authorizes the chat's older history. A reset with a
   * current and older segments is one approval, through whichever keys
   * this device holds.
   */
  history?: boolean
  /** Whether this device holds a key that grants it. */
  canApprove: boolean
  conversationId: string
  conversationTitle: string | undefined
  userId: string
  name: string | undefined
  /** Before the reset, when this device had seen it. */
  oldSafetyNumber: string | undefined
  newSafetyNumber: string
}

export interface ChatEngineOptions {
  client: ChatEngineClient
  store: ChatKeyStore
  /** The signed-in user. */
  userId: string
  /** How this device names itself if it registers. */
  device: ChatSetup['device']
  /** The app's socket, for chat hints and typing. */
  socket?: Pick<GameSocket, 'onChat' | 'sendTyping'> &
    Partial<Pick<GameSocket, 'connected'>>
  /** How an attachment's blob is fetched from its presigned URL. */
  fetchBytes?: FetchBytes
  /** Messages per request (100). */
  pageSize?: number
  /** How long a typing hint shows, in milliseconds (6 s). */
  typingMs?: number
  now?: () => number
  /** Spreads the waits between retries; `Math.random` when absent. */
  random?: () => number
}

/**
 * How many times a block list has come into doubt or changed, before anything
 * said so. One for the app's life, so what an earlier sign-in's engine showed
 * never matches a later one's.
 */
let doubts = 0

/** One approval per reset identity in a chat. */
const approvalKey = (request: {
  conversationId: string
  identityId: string
}): string => `${request.conversationId}:${request.identityId}`

/** The approvals this device can grant, as one comparable string. */
const grantable = (approvals: GrantApproval[]): string =>
  approvals
    .filter(approval => approval.canApprove)
    .map(approval => String(approval.requestId))
    .join(',')

/** What a hint asks to be read again. */
type Part = 'members' | 'epochs' | 'messages' | 'reads'

/** The later of the list's last-message time and the newest envelope read. */
function newest(
  listed: string | null,
  state: ConversationState
): string | null {
  const read = state.envelopes.get(state.newestSeq)?.createdAt ?? null
  if (read == null) return listed
  if (listed == null) return read
  return Date.parse(read) > Date.parse(listed) ? read : listed
}

/** The waits a retry lets pass without a connection before it asks. */
const OFFLINE_WAITS = 3

/** Who holds a chat when the caller names nobody. */
const SOLE_HOLDER = {}

/** Opened preview thumbnails kept, at most 96 KiB each. */
const THUMBNAIL_CACHE = 32

/** Videos' posters kept, as large each: more than two pages of history show. */
const POSTER_CACHE = 128
/** How many posters are loaded at once, and how many are sent up. */
const POSTERS_AT_ONCE = 4
const POSTER_UPLOADS_AT_ONCE = 3
/** How long a message waits for its posters, once its files are up. */
export const POSTER_GRACE_MS = 3000

/** Whether an encoded picture is of the type and size it is said to be. */
function drawnAs(
  bytes: Uint8Array,
  said: { contentType: string; width?: number; height?: number }
): boolean {
  const actual = rasterDimensions(bytes)
  return (
    actual?.mime === said.contentType &&
    actual.width === said.width &&
    actual.height === said.height
  )
}

/** Every field the opened bytes were checked against. */
const imageKey = (ref: AttachmentRef | PosterRef): string =>
  JSON.stringify([
    ref.id,
    ref.digest,
    ref.key,
    ref.size,
    ref.contentType,
    ref.width,
    ref.height
  ])

export class ChatEngine {
  /** Where the device stands; `idle` until `start()`. */
  status: 'idle' | Enrolment['state'] = 'idle'
  private readonly memory = new ChatMemory()
  private readonly options: ChatEngineOptions
  private readonly identities: IdentityCache
  private context: EngineContext | undefined
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly wanted = new Map<string, Set<Part>>()
  private readonly work = new Set<Promise<unknown>>()
  /** Chats a screen has opened: hints keep them current. */
  /**
   * The chats held open, and who holds each: a conversation and the info
   * screen pushed over it hold the same chat, and each lets go in its own
   * time. Held until the last of them does.
   */
  private readonly active = new Map<string, Set<object>>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private readonly safety = new Map<string, string>()
  private readonly personalPins = new Map<string, ChatPin[]>()
  private readonly previewVersions = new Map<
    string,
    {
      state: ConversationState
      version: string
      failed?: boolean
      loading?: boolean
    }
  >()

  private readonly previewWaiting: Array<() => void> = []
  private previewActive = 0
  private readonly pendingAlerts = new Map<string, Set<number>>()
  private readonly alertedSeq = new Map<string, number>()
  /** Conversation id → the viewer's own posts whose delete is on its way. */
  private readonly removing = new Map<string, Set<string>>()
  private unlisten: (() => void) | undefined
  private stopped = false
  private existingOnly = false
  /** The newest doubt about the block list, and the newest one settled. */
  private listDoubt = 0
  private listSettled = 0
  /** The wait before reading again what could not be read, and how many. */
  private retry: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  /** Callers waiting for the end of a doubt; each looks for itself. */
  private readonly waiting = new Set<() => void>()
  /** Which approvals this device could grant when the screens last read them. */
  private approvalsShown = ''

  constructor(options: ChatEngineOptions) {
    this.options = options
    doubts += 1
    this.listDoubt = doubts
    if (options.client.chatBlocks == null) this.listSettled = doubts
    this.identities = new IdentityCache(options.client)
    this.memory.settled = () =>
      this.blockPolicyPending ? undefined : this.listDoubt
  }

  /** Whether a list asked for after the newest doubt has yet to answer. */
  private get blockPolicyPending(): boolean {
    return this.listSettled < this.listDoubt
  }

  private get now(): number {
    return this.options.now?.() ?? Date.now()
  }

  /**
   * Whether the engine's user still has the key store: it was not stopped,
   * and nobody else has enrolled on the store or signed out of it since.
   */
  get live(): boolean {
    return !this.stopped && holdsStore(this.options.store, this.options.userId)
  }

  /**
   * Stopped at sign-out, the engine enrols nobody; once it has started, nor
   * after its user lost the store.
   */
  private get setup(): ChatSetup {
    const { client, store, userId, device } = this.options
    return {
      client,
      store,
      userId,
      device,
      existingOnly: this.existingOnly,
      current: () => (this.context == null ? !this.stopped : this.live)
    }
  }

  /** The key work's context; throws until `start()` reached `ready`. */
  private get ctx(): EngineContext {
    if (this.context == null || this.status !== 'ready') {
      throw new ChatEngineError('notReady', 'Chat is not set up on this device')
    }
    return this.context
  }

  /** Hears when what the screens show has changed. */
  subscribe(listener: ChatEngineListener): () => void {
    return this.memory.subscribe(listener)
  }

  /**
   * Starts hearing the socket's chat hints. Called when the signed-in app
   * starts, so hints arrive on every screen. Answers the way to stop.
   */
  listen(): () => void {
    const socket = this.options.socket
    if (socket == null || this.unlisten != null) return () => {}
    const stop = socket.onChat(event => {
      this.hint(event)
    })
    this.unlisten = stop
    return () => {
      if (this.unlisten !== stop) return
      stop()
      this.unlisten = undefined
    }
  }

  /**
   * Brings the device to `ready`, `link` or `reset` (see `links.ts`). When
   * ready, reads the chats and fills the grant requests it may.
   */
  async start(existingOnly = false): Promise<Enrolment['state']> {
    const enrolment = await ensureEnrolled({ ...this.setup, existingOnly })
    this.existingOnly = existingOnly
    // Stopped while it ran: whoever signs in next gets an engine of their own.
    if (!this.live) throw new StaleChatSetupError()
    if (this.context == null) {
      this.context = {
        client: this.options.client,
        userId: this.options.userId,
        memory: this.memory,
        keys: new KeyHolder(
          this.options.store,
          enrolment.record,
          () => this.live,
          () => {
            this.approvalsMayChange()
          }
        ),
        identities: this.identities,
        pageSize: this.options.pageSize ?? 100,
        ...this.contextHooks(),
        refreshKeys: async () => {
          await this.context?.keys.replace(
            async () => (await ensureEnrolled(this.setup)).record
          )
        }
      }
    } else {
      await this.context.keys.replace(async () => enrolment.record)
    }
    this.status = enrolment.state
    if (this.status === 'ready') {
      await this.refresh()
      this.later('grants', async () => {
        await fillGrants(this.ctx)
      })
    }
    return this.status
  }

  /** Work the engine's parts start by themselves stays the engine's own. */
  private contextHooks(): Pick<
    EngineContext,
    'detach' | 'live' | 'approvalsMayChange'
  > {
    return {
      detach: work => {
        this.track(work)
      },
      live: () => this.live,
      approvalsMayChange: () => {
        this.approvalsMayChange()
      }
    }
  }

  /** Stops hearing hints and drops every timer. */
  stop(): void {
    this.stopped = true
    this.unlisten?.()
    this.unlisten = undefined
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    clearTimeout(this.retry)
    this.retry = undefined
    this.posterLoads.clear()
    this.posters.clear()
    this.tellWaiting()
  }

  /** Waits until the work the engine started by itself is done. */
  async idle(): Promise<void> {
    while (this.work.size > 0) await Promise.allSettled([...this.work])
  }

  // --- The list ---------------------------------------------------------

  isBlocked(userId: string): boolean {
    return this.memory.blockedUserIds.has(userId)
  }

  /**
   * Takes a block list. `asked` is the count of doubts when a whole list was
   * asked for: it settles only the doubts it is newer than. Without it, the
   * list is the one held with a person added, and settles nothing.
   */
  private applyBlocks(blocks: ChatBlock[], asked?: number): void {
    if (!this.live) return
    const ids = new Set(blocks.flatMap(block => block.userIds))
    const changed =
      ids.size !== this.memory.blockedUserIds.size ||
      [...ids].some(id => !this.memory.blockedUserIds.has(id))
    this.memory.blocks = blocks
    if (!changed) {
      this.settleList(asked)
      return
    }
    this.memory.blockedUserIds = ids
    this.memory.blockRevision += 1
    this.personalPins.clear()
    this.previewVersions.clear()
    this.pendingAlerts.clear()
    // Before anything is told: every view made so far is of the old list.
    doubts += 1
    for (const state of this.memory.conversations.values()) {
      state.mark = doubts
      state.halfRead = doubts
      for (const [seq, envelope] of state.envelopes) {
        if (!ids.has(envelope.senderUserId)) continue
        state.opened.delete(envelope.id)
        if (envelope.kind !== 'delete' && envelope.kind !== 'moderatorDelete')
          state.envelopes.delete(seq)
      }
      for (const userId of ids) state.typing.delete(userId)
      this.unread(state)
      state.summary = {
        ...state.summary,
        lastPostId: null,
        lastPostSeq: 0,
        lastPostAt: null
      }
    }
    this.settleList(asked)
    for (const conversationId of [...this.memory.conversations.keys()])
      this.memory.emit({ type: 'conversation', conversationId })
    this.memory.emit({ type: 'conversations' })
  }

  /** The loaded range is read again, so no gap stays in what was cached. */
  private unread(state: ConversationState): void {
    if (state.oldestSeq != null)
      state.blockHistoryFloor = Math.min(
        state.blockHistoryFloor ?? state.oldestSeq,
        state.oldestSeq
      )
    state.synced = false
    state.newestSeq = 0
    state.oldestSeq = undefined
    state.hasEarlier = true
    state.unsure = undefined
  }

  /**
   * What was read in the doubt that has just ended is read again: a person
   * blocked and unblocked meanwhile leaves the list as it was, and what they
   * said out of it.
   */
  private readUnsure(): void {
    const lacking = [...this.memory.conversations].filter(
      ([, state]) => state.unsure != null
    )
    if (lacking.length === 0) return
    // A read that began before this ends nothing.
    doubts += 1
    for (const [id, state] of lacking) {
      const unsure = state.unsure!
      if (unsure === 0) this.unread(state)
      else state.newestSeq = Math.min(state.newestSeq, unsure)
      state.unsure = undefined
      state.mark = doubts
      state.halfRead = doubts
      this.previewVersions.delete(id)
    }
  }

  /**
   * A whole list asked for at `asked` has answered. Once no newer doubt
   * stands, a closed conversation it changed nothing in is as good as it was;
   * an open one waits for its own reads (`readOpen`).
   */
  private settleList(asked: number | undefined): void {
    if (asked == null) return
    this.listSettled = Math.max(this.listSettled, asked)
    if (this.blockPolicyPending) return
    this.readUnsure()
    const ended = [...this.memory.conversations]
      .filter(
        ([id, state]) =>
          !this.active.has(id) &&
          state.halfRead === 0 &&
          this.endHold(id, asked)
      )
      .map(([id]) => id)
    this.tellWaiting()
    for (const conversationId of ended)
      this.memory.emit({ type: 'conversation', conversationId })
  }

  async setBlocked(userId: string, blocked: boolean): Promise<void> {
    await this.serial('blocks', async () => {
      const write = this.options.client.setChatBlock
      if (write == null) throw new Error('Blocking is unavailable')
      const asked = doubts
      const blocks = await write
        .call(this.options.client, userId, blocked)
        .catch((error: unknown) => {
          throw this.unconfirmed(error, userId, blocked)
        })
      this.applyBlocks(blocks, asked)
    })
    // The block is saved, whether or not anything can be read after it.
    const failed = await this.readAgain(true).catch((error: unknown) => ({
      error
    }))
    if (failed != null) this.memory.emit({ type: 'error', error: failed.error })
  }

  /**
   * A block that got no answer may be saved all the same, and no hint may say
   * so: the list is in doubt from here, and is read again.
   */
  private unconfirmed(
    error: unknown,
    userId: string,
    blocked: boolean
  ): unknown {
    if (!uncertainDelivery(error) || this.stopped) return error
    this.awaitBlockPolicy()
    this.rereadLater()
    return new UnconfirmedChatBlock(error, async () => {
      await this.listKnown()
      return this.isBlocked(userId) === blocked
    })
  }

  // --- Holding a conversation back ---------------------------------------

  /** Whether what the engine holds of a conversation may not be shown yet. */
  private held(state: ConversationState): boolean {
    return this.blockPolicyPending || state.mark > 0
  }

  /**
   * The number a view must carry for its messages, pins and typing to be
   * shown: none while the conversation is being read again. One that is gone
   * is held only while the block list itself is in doubt.
   */
  doubtOf(conversationId: string): number | undefined {
    const state = this.memory.state(conversationId)
    const held = state == null ? this.blockPolicyPending : this.held(state)
    return held ? undefined : doubts
  }

  /**
   * Ends a conversation's mark, once the block list is known and everything
   * read since `since` is newer than the mark. Nothing else ends one. Answers
   * whether it did, for the caller to tell the screens.
   */
  private endHold(conversationId: string, since: number): boolean {
    const state = this.memory.state(conversationId)
    if (state == null || state.mark === 0) return false
    if (this.blockPolicyPending || state.mark > since) return false
    state.mark = 0
    this.tellWaiting()
    return true
  }

  private tellWaiting(): void {
    for (const look of [...this.waiting]) look()
  }

  /**
   * Waits until `done`, looking each time a doubt ends and at every event.
   * `done` may throw, to give up. Rejects once the engine has stopped, on the
   * caller's abort, and after `limit` milliseconds, when one is given.
   */
  private async until(
    done: () => boolean,
    options: { signal?: AbortSignal; limit?: number } = {}
  ): Promise<void> {
    const { signal, limit } = options
    await new Promise<void>((resolve, reject) => {
      const end = (settle: () => void): void => {
        clearTimeout(timer)
        this.waiting.delete(look)
        unsubscribe()
        signal?.removeEventListener('abort', look)
        settle()
      }
      const look = (): void => {
        try {
          if (this.stopped)
            throw new ChatEngineError('notReady', 'Chat has stopped')
          if (signal?.aborted === true)
            throw new ChatEngineError('attachment', 'Cancelled')
          if (done()) end(resolve)
        } catch (error) {
          end(() => {
            reject(error instanceof Error ? error : new Error(String(error)))
          })
        }
      }
      const timer =
        limit == null
          ? undefined
          : setTimeout(() => {
              end(() => {
                reject(new HttpError('offline', 'Still reading the chat'))
              })
            }, limit)
      const unsubscribe = this.memory.subscribe(look)
      this.waiting.add(look)
      signal?.addEventListener('abort', look)
      look()
    })
  }

  /**
   * Answers once a conversation is no longer being read again: at once, as a
   * rule. Holds it open meanwhile, as a screen does, so that leaving the
   * screen does not strand a reply. Rejects when the conversation is gone or
   * the engine stops, and after the time any one request may take.
   */
  async settled(conversationId: string): Promise<void> {
    const state = this.memory.state(conversationId)
    if (state == null)
      throw new ChatEngineError('notMember', `Not in chat ${conversationId}`)
    if (!this.held(state) && !this.stopped) return
    const holder = {}
    const closed = !this.active.has(conversationId)
    this.hold(conversationId, holder)
    // A closed conversation is read again only once it is asked for.
    if (closed) this.rereadLater()
    try {
      await this.until(
        () => {
          const now = this.memory.state(conversationId)
          if (now == null)
            throw new ChatEngineError(
              'notMember',
              `Not in chat ${conversationId}`
            )
          return !this.held(now)
        },
        { limit: REQUEST_DEADLINE_MS }
      )
    } finally {
      this.close(conversationId, holder)
    }
  }

  /** Waits for the end of a doubt about the block list, if one stands. */
  private async listKnown(signal?: AbortSignal): Promise<void> {
    if (!this.blockPolicyPending) return
    await this.until(() => !this.blockPolicyPending, { signal })
  }

  /**
   * Whether something on show waits for a reread: the chats' previews, for as
   * long as the block list is in doubt, or an open conversation half read.
   */
  private get owesRead(): boolean {
    if (this.blockPolicyPending)
      return this.memory.listed || this.active.size > 0
    return [...this.active.keys()].some(
      id => (this.memory.state(id)?.halfRead ?? 0) > 0
    )
  }

  /**
   * After a reread that left something owed: reads again after a growing,
   * spread wait, for as long as it is. There is one wait, and any other reread
   * replaces it.
   */
  private retryLater(): void {
    if (this.stopped) return
    clearTimeout(this.retry)
    this.retry = undefined
    if (!this.blockPolicyPending && !this.owesRead) this.failures = 0
    if (!this.owesRead) return
    const wait =
      BACKOFF_MS[Math.min(this.failures, BACKOFF_MS.length - 1)] *
      (1 + (this.options.random ?? Math.random)() * JITTER)
    this.failures += 1
    const start = (waits: number): void => {
      this.retry = setTimeout(() => {
        this.retry = undefined
        if (!this.owesRead) return
        // Without a connection it waits again, a few times. The reconnect may
        // send no `resync`, and a network can stop the socket alone: then it
        // asks all the same.
        if (this.options.socket?.connected === false && waits > 0)
          start(waits - 1)
        else this.rereadLater()
      }, wait)
    }
    start(OFFLINE_WAITS)
  }

  // --- Reading the list ---------------------------------------------------

  /**
   * Reads the list and the open chats again. An open chat showing locked
   * history also reads its box stream, so keys granted while no hint reached
   * this device arrive on a refresh.
   */
  async refresh(): Promise<ConversationListItem[]> {
    return await this.reread(true)
  }

  private async reread(history: boolean): Promise<ConversationListItem[]> {
    const failed = await this.readAgain(history)
    if (failed != null) throw failed.error
    return this.conversations()
  }

  /**
   * Reads the block list, the chat list and the open chats again. Throws when
   * a list cannot be read; answers the first failure of an open chat's own
   * reads, after everything else has been read.
   */
  private async readAgain(
    history: boolean
  ): Promise<{ error: unknown } | undefined> {
    clearTimeout(this.retry)
    this.retry = undefined
    try {
      await this.readLists()
    } catch (error) {
      // What was read stands, when the block list is known.
      const ended = [...this.active.keys()].filter(id =>
        this.endHold(id, doubts)
      )
      this.retryLater()
      for (const conversationId of ended)
        this.memory.emit({ type: 'conversation', conversationId })
      throw error
    }
    let failed: { error: unknown } | undefined
    for (const id of [...this.active.keys()]) {
      const failure = await this.readOpen(id, history)
      failed ??= failure
    }
    this.retryLater()
    // In a queue of its own: another chat's slow read keeps no hold waiting.
    if (this.pendingAlerts.size > 0)
      this.later('alerts', async () => {
        await this.readAlerts()
      })
    if (history) this.grants()
    this.memory.emit({ type: 'conversations' })
    return failed
  }

  /**
   * The block list, the chat list, and the members of DMs, for their names:
   * of each DM not read yet, or whose count or people no longer match the
   * list's (one left and another joined since they were read).
   */
  private async readLists(): Promise<void> {
    await this.serial('blocks', async () => {
      const asked = doubts
      const blocks = await this.options.client.chatBlocks?.()
      if (blocks != null) this.applyBlocks(blocks, asked)
      else this.settleList(asked)
    })
    await this.serial('list', async () => {
      await syncList({ client: this.options.client, memory: this.memory })
      for (const state of this.memory.conversations.values()) {
        const members = state.members
        if (
          state.summary.kind === 'dm' &&
          (members?.length !== state.summary.memberCount ||
            state.summary.people.some(
              person =>
                person.left ===
                members.some(member => member.userId === person.userId)
            ))
        ) {
          state.members = await this.options.client.chatMembers(
            state.summary.id
          )
        }
      }
    })
    for (const cache of [
      this.personalPins,
      this.previewVersions,
      this.pendingAlerts,
      this.alertedSeq
    ]) {
      for (const id of cache.keys())
        if (!this.memory.conversations.has(id)) cache.delete(id)
    }
  }

  /** A chat the person is no longer in: it leaves the list, and nothing reads it. */
  private forget(conversationId: string): void {
    this.memory.conversations.delete(conversationId)
    this.personalPins.delete(conversationId)
    this.previewVersions.delete(conversationId)
    this.pendingAlerts.delete(conversationId)
    this.alertedSeq.delete(conversationId)
    this.active.delete(conversationId)
  }

  /**
   * Reads an open chat again in its own turn: its messages, when a block has
   * left them unread, then its pins. That ends its mark, and is told once.
   * Answers a failure; the chat then stands as it was last read.
   */
  private async readOpen(
    id: string,
    history: boolean
  ): Promise<{ error: unknown } | undefined> {
    if (!this.memory.conversations.has(id)) return undefined
    return await this.serial(id, async () => {
      const state = this.memory.state(id)
      if (state == null || this.stopped) return undefined
      const since = doubts
      let read = false
      let failed: { error: unknown } | undefined
      try {
        // A hint's list read stays cheap: the chat it names reads its own
        // parts, and the grant pass runs on the hints that open requests.
        if (history) {
          await syncEpochs(this.ctx, id)
          await openPending(this.ctx, await stateOf(this.ctx, id))
        }
        if (this.status === 'ready' && (!state.synced || state.halfRead > 0)) {
          read = true
          await syncMessages(this.ctx, id)
        }
        await this.readPins(id)
        // Only what these reads began after: a list may have changed since.
        if (state.halfRead <= since) state.halfRead = 0
      } catch (error) {
        if (isGone(error)) {
          if (!this.stopped && this.memory.state(id) === state) this.forget(id)
        } else failed = { error }
      }
      const ended = this.endHold(id, since)
      if (ended || read)
        this.memory.emit({ type: 'conversation', conversationId: id })
      if (history && failed == null && this.memory.state(id) === state)
        this.readLockedHistory(id)
      return failed
    })
  }

  /** Reads the posts that hints named, in chats that are not open. */
  private async readAlerts(): Promise<void> {
    for (const id of [...this.pendingAlerts.keys()]) {
      await this.serial(id, async () => {
        const state = this.memory.state(id)
        if (state == null || this.stopped) return
        try {
          this.announcePost(id)
          const pending = this.pendingAlerts.get(id)
          if (pending == null) return
          let after = Math.min(...pending) - 1
          const through = Math.max(...pending)
          const limit = this.options.pageSize ?? 100
          while (after < through) {
            const page = await this.options.client.chatMessages(id, {
              after,
              before: through + 1,
              limit
            })
            if (this.stopped || this.memory.state(id) !== state) return
            this.announcePost(id, page)
            const next = page.at(-1)?.seq
            if (next == null || next <= after || page.length < limit) break
            after = next
          }
        } catch (error) {
          if (this.memory.state(id) !== state || this.stopped) return
          if (isGone(error)) this.forget(id)
          else {
            // List metadata succeeded. Retain unknown hints for a later read;
            // this optional classification failure must not hide that list.
            this.memory.emit({ type: 'error', error })
          }
        }
      })
    }
  }

  /** Every chat, in the server's order, as last read. */
  conversations(): ConversationListItem[] {
    return [...this.memory.conversations.values()].map(state =>
      this.item(state)
    )
  }

  /** Every chat's title, as `conversations` has it, reading no message. */
  titles(): Map<string, string> {
    return new Map(
      [...this.memory.conversations.values()].map(state => [
        state.summary.id,
        this.titleOf(state)
      ])
    )
  }

  private titleOf({ members, summary }: ConversationState): string {
    return (
      summary.title ?? dmTitle(this.options.userId, members, summary.people)
    )
  }

  private item(state: ConversationState): ConversationListItem {
    const summary = state.summary
    let lastPost = {
      id: summary.lastPostId,
      seq: summary.lastPostSeq ?? 0,
      at: summary.lastPostAt
    }
    for (const envelope of state.envelopes.values()) {
      if (
        envelope.kind === 'post' &&
        !this.isBlocked(envelope.senderUserId) &&
        envelope.seq > lastPost.seq
      ) {
        lastPost = {
          id: envelope.id,
          seq: envelope.seq,
          at: envelope.createdAt
        }
      }
    }
    const latestMessage =
      lastPost.seq > 0 && state.synced
        ? foldMessages({
            blockedUserIds: this.memory.blockedUserIds,
            envelopes: state.envelopes.values(),
            opened: state.opened,
            me: this.options.userId,
            names: new Map(
              (state.members ?? []).map(member => [
                member.userId,
                member.shortName
              ])
            ),
            reads: state.reads
          }).find(message => message.id === lastPost.id)
        : undefined
    const keyed =
      this.context != null &&
      state.epochsSynced &&
      state.epochsTick > state.summaryTick
    const locked = keyed
      ? state.latest > 0 && !holdsLatest(this.context!, state)
      : summary.locked
    return {
      id: summary.id,
      kind: summary.kind,
      title: this.titleOf(state),
      scope: summary.scope,
      scopeName: summary.scopeName,
      lastSeq: Math.max(summary.lastSeq, state.newestSeq),
      lastMessageAt: newest(summary.lastMessageAt, state),
      lastPostAt: lastPost.at,
      lastPostId: lastPost.id,
      lastPostSeq: lastPost.seq,
      preferences: summary.preferences,
      avatarUrl: summary.avatarUrl,
      avatarName: summary.avatarName,
      leagueId: summary.leagueId,
      leaguePictureUrl: summary.leaguePictureUrl,
      people:
        summary.kind !== 'dm'
          ? []
          : state.members == null
            ? summary.people
            : [
                ...state.members
                  .filter(member => member.userId !== this.options.userId)
                  .map(member => ({
                    userId: member.userId,
                    shortName: member.shortName,
                    avatarUrl: member.avatarUrl,
                    left: false
                  })),
                ...summary.people
                  .filter(
                    person =>
                      state.members?.some(
                        member => member.userId === person.userId
                      ) !== true
                  )
                  .map(person => ({ ...person, left: true, avatarUrl: null }))
              ],
      preview: this.blockPolicyPending
        ? undefined
        : lastPost.seq === 0
          ? ''
          : state.synced
            ? messagePreview(latestMessage)
            : undefined,
      previewReadable:
        latestMessage?.status === 'ok' &&
        (latestMessage.body !== '' || latestMessage.attachments.length > 0),
      previewFailed:
        this.previewVersions.get(summary.id)?.state === state &&
        this.previewVersions.get(summary.id)?.failed === true,
      previewRetrying:
        this.previewVersions.get(summary.id)?.state === state &&
        this.previewVersions.get(summary.id)?.loading === true,
      unread: summary.unread,
      canPost: summary.canPost,
      canModerate: summary.canModerate,
      locked,
      noHolder: keyed ? state.noHolder : summary.noHolder,
      closed: summary.closed,
      memberCount: summary.memberCount,
      unverified: this.context?.keys.record.logs[summary.id]?.broken === true
    }
  }

  // --- One chat ---------------------------------------------------------

  /**
   * Loads a local preview without activating the chat or marking read.
   * Automatic row demands pass false to retain a quiet failure until retry.
   */
  async loadPreview(conversationId: string, retry = true): Promise<void> {
    const state = this.memory.state(conversationId)
    if (state == null || this.status !== 'ready') return
    const advertisedRevision = (): number =>
      Math.max(state.summary.lastSeq, state.summary.lastPostSeq ?? 0)
    if (advertisedRevision() === 0) return
    const previewVersion = (): string =>
      `${advertisedRevision()}:${state.summary.lastPostId ?? ''}:${state.summary.lastPostSeq ?? 0}:${this.item(state).locked}:${this.item(state).unverified}`
    const version = previewVersion()
    const cached = this.previewVersions.get(conversationId)
    if (
      cached?.state === state &&
      cached.version === version &&
      !(retry && cached.failed === true && cached.loading !== true)
    )
      return
    const attempt = {
      state,
      version,
      loading: true,
      failed: retry && cached?.failed === true
    }
    this.previewVersions.set(conversationId, attempt)
    if (attempt.failed) this.memory.emit({ type: 'conversations' })
    if (this.previewActive >= 3)
      await new Promise<void>(resolve => {
        this.previewWaiting.push(resolve)
      })
    else this.previewActive += 1
    let syncedVersion = version
    try {
      // Withheld in a doubt, and what is read in one is read again after it.
      await this.listKnown()
      if (this.stopped || this.memory.state(conversationId) !== state) return
      await this.serial(conversationId, async () => {
        if (this.memory.state(conversationId) !== state) return
        // One catch-up pass handles a concurrent snapshot without waiting for
        // an indefinitely busy chat to become quiet. A newer revision remains
        // uncached and can be requested by the next visible-row refresh.
        for (let pass = 0; pass < 2; pass += 1) {
          if (this.stopped || this.memory.state(conversationId) !== state)
            return
          await syncMembers(this.ctx, conversationId)
          await syncLog(this.ctx, conversationId)
          await syncEpochs(this.ctx, conversationId)
          const through = advertisedRevision()
          const lastPostId = state.summary.lastPostId
          syncedVersion = previewVersion()
          await syncMessages(this.ctx, conversationId, through)
          if (lastPostId != null)
            while (
              !this.stopped &&
              this.memory.state(conversationId) === state &&
              ![...state.envelopes.values()].some(
                message => message.id === lastPostId
              ) &&
              state.hasEarlier
            ) {
              await loadEarlier(this.ctx, conversationId)
            }
          if (
            lastPostId != null &&
            ![...state.envelopes.values()].some(
              message => message.id === lastPostId
            )
          )
            throw new ChatEngineError(
              'target',
              'The advertised message is unavailable'
            )
          if (syncedVersion === previewVersion()) break
        }
      })
      if (this.stopped || this.memory.state(conversationId) !== state) return
      this.previewVersions.set(conversationId, {
        state,
        version: syncedVersion
      })
      this.announcePost(conversationId)
      this.memory.emit({ type: 'conversations' })
    } catch (error) {
      if (this.stopped || this.memory.state(conversationId) !== state) return
      if (!isGone(error)) {
        if (this.previewVersions.get(conversationId) === attempt) {
          this.previewVersions.set(conversationId, {
            state,
            version,
            failed: true
          })
          this.memory.emit({ type: 'error', error })
          this.memory.emit({ type: 'conversations' })
        }
        throw error
      }
      this.previewVersions.delete(conversationId)
      this.memory.conversations.delete(conversationId)
      this.personalPins.delete(conversationId)
      this.active.delete(conversationId)
      this.memory.emit({ type: 'conversations' })
    } finally {
      const next = this.previewWaiting.shift()
      if (next != null) next()
      else this.previewActive -= 1
    }
  }

  /**
   * Reads a chat (its members, membership record, epochs, messages and
   * read cursors) and keeps it current from then on. Answers its view.
   */
  async open(
    conversationId: string,
    holder: object = SOLE_HOLDER
  ): Promise<ConversationView> {
    const ctx = this.ctx
    this.hold(conversationId, holder)
    let opened: ConversationView
    try {
      if (this.blockPolicyPending) {
        // An open chat that cannot be read does not stop this one opening:
        // this one's own reads are below.
        const failed = await this.readAgain(true)
        if (failed != null)
          this.memory.emit({ type: 'error', error: failed.error })
      }
      opened = await this.serial(conversationId, async () => {
        const since = doubts
        try {
          await syncMembers(ctx, conversationId)
          await syncLog(ctx, conversationId)
          await syncEpochs(ctx, conversationId)
          await syncMessages(ctx, conversationId)
          await syncReads(ctx, conversationId)
          await this.readPins(conversationId)
          const state = this.memory.state(conversationId)
          if (state != null && state.halfRead <= since) state.halfRead = 0
        } finally {
          // Before the answer is made, so it is never of a hold just ended;
          // after a failure too, for what was read then stands.
          if (this.endHold(conversationId, since))
            this.memory.emit({ type: 'conversation', conversationId })
        }
        this.readLockedHistory(conversationId)
        // Keep the visit's synchronized cursor before any queued acknowledgement.
        return this.mustView(conversationId)
      })
    } catch (error) {
      if (isGone(error)) this.active.delete(conversationId)
      else if (
        !this.blockPolicyPending &&
        (this.memory.state(conversationId)?.halfRead ?? 0) > 0
      )
        this.retryLater()
      throw error
    }
    this.memory.emit({ type: 'conversation', conversationId })
    return opened
  }

  /**
   * Reads the chat's historical box stream when it shows locked history: on
   * each visit and each refresh, so recovery never waits on a hint.
   */
  private readLockedHistory(conversationId: string): void {
    if (
      this.memory.state(conversationId)?.historyRecoveryVersion === 1 &&
      this.view(conversationId)?.historyLocked === true
    )
      this.track(syncHistoryBoxes(this.ctx, conversationId))
  }

  private hold(conversationId: string, holder: object): void {
    const holders = this.active.get(conversationId) ?? new Set()
    holders.add(holder)
    this.active.set(conversationId, holders)
  }

  /**
   * Keeps hints reading a chat that is open, for work on it that outlives its
   * screen. Answers how to end that.
   */
  keep(conversationId: string): () => void {
    const holder = {}
    this.hold(conversationId, holder)
    return () => {
      this.close(conversationId, holder)
    }
  }

  /** The screen left the chat: hints no longer read it. */
  close(conversationId: string, holder: object = SOLE_HOLDER): void {
    const holders = this.active.get(conversationId)
    holders?.delete(holder)
    if (holders?.size === 0) this.active.delete(conversationId)
  }

  /** Reads one page of older messages. */
  async loadEarlier(conversationId: string): Promise<ConversationView> {
    const ctx = this.ctx
    await this.serial(conversationId, async () => {
      await loadEarlier(ctx, conversationId)
    })
    this.memory.emit({ type: 'conversation', conversationId })
    return this.mustView(conversationId)
  }

  private mustView(conversationId: string): ConversationView {
    const view = this.view(conversationId)
    if (view == null) {
      throw new ChatEngineError('notMember', `Not in chat ${conversationId}`)
    }
    return view
  }

  /** The members each chat's views last gave. */
  private readonly given = new Map<string, MemberView[]>()

  /** The same list, member by member, for as long as none has changed. */
  private membersOf(id: string, next: MemberView[]): MemberView[] {
    const last = this.given.get(id)
    const kept = next.map((member, i) => {
      const before = last?.[i]
      return before != null && sameMember(before, member) ? before : member
    })
    if (
      kept.length === last?.length &&
      kept.every((member, i) => member === last[i])
    )
      return last
    this.given.set(id, kept)
    return kept
  }

  /** A chat as last read, or undefined when it is not in the list. */
  view(conversationId: string): ConversationView | undefined {
    const state = this.memory.state(conversationId)
    if (state == null) return undefined
    const record = this.context?.keys.record
    const members = state.members ?? []
    const names = new Map(
      members.map(member => [member.userId, member.shortName])
    )
    const conversation = this.item(state)
    const messages = this.blockPolicyPending
      ? []
      : foldMessages({
          blockedUserIds: this.memory.blockedUserIds,
          envelopes: state.envelopes.values(),
          opened: state.opened,
          me: this.options.userId,
          names,
          reads: state.reads,
          removing: this.removing.get(conversationId)
        })
    let earlierLost = [...state.opened.values()].some(
      opened => opened.status === 'lost'
    )
    if (!earlierLost && state.hasEarlier && record != null) {
      for (const [number, epoch] of state.epochs) {
        if (
          epoch.record.chainBreak &&
          epochKeyOf(record, conversationId, number - 1) == null
        ) {
          earlierLost = true
        }
      }
    }
    const head = record?.logs[conversationId]
    const now = this.now
    const sendReadiness = sendReadinessOf({
      linked: record?.identity != null,
      closed: conversation.closed,
      canPost: conversation.canPost,
      verified: head?.broken !== true,
      latest: state.latest,
      holdsLatest:
        record != null &&
        epochKeyOf(record, conversationId, state.latest) != null,
      noHolder: state.noHolder,
      recoverySupported: state.historyRecoveryVersion === 1,
      freshEnabled: state.freshEpochsEnabled,
      hasServerBox: state.latestHasServerBox
    })
    const oldLocked =
      messages.some(
        message => message.status === 'locked' || message.status === 'lost'
      ) || earlierLost
    const historyLocked =
      state.historyRecoveryVersion === 1
        ? oldLocked
        : conversation.locked && !conversation.noHolder
    const currentSegmentStart = Math.max(
      1,
      ...[...state.epochs.values()]
        .filter(epoch => epoch.valid && epoch.record.chainBreak)
        .map(epoch => epoch.record.epoch)
    )
    // Completed requests disappear from discovery. Retained keys still prove
    // partial recovery when another closed segment remains unavailable.
    const hasHistoricalKey =
      record != null &&
      [...state.epochs.values()].some(
        epoch =>
          epoch.valid &&
          epoch.record.epoch < currentSegmentStart &&
          epochKeyOf(record, conversationId, epoch.record.epoch) != null
      )
    const historyFailed = state.historyError || state.currentKeysMissing
    const historyRecovery: HistoryRecovery = historyFailed
      ? 'retryableError'
      : !historyLocked
        ? 'none'
        : this.context != null && historyStreaming(this.context, conversationId)
          ? 'recovering'
          : this.memory.historyGrants.some(
                r =>
                  r.conversationId === conversationId &&
                  r.userId === this.options.userId &&
                  r.requiresApproval
              )
            ? 'awaitingApproval'
            : hasHistoricalKey ||
                this.memory.historyGrants.some(
                  r =>
                    r.conversationId === conversationId &&
                    r.userId === this.options.userId &&
                    r.coveredThroughEpoch >= r.segmentStartEpoch
                )
              ? 'partial'
              : 'waitingForHolder'
    if (state.historyRecoveryVersion === 1) earlierLost = false
    return {
      doubt: doubts,
      ...(this.held(state) ? { rereading: true as const } : {}),
      conversation,
      pins: this.blockPolicyPending
        ? []
        : (this.personalPins.get(conversationId) ?? []).filter(
            pin =>
              !messages.some(
                message =>
                  message.id === pin.messageId && message.status === 'removed'
              )
          ),
      messages,
      members: this.membersOf(
        conversationId,
        members.map(member => ({
          ...member,
          safetyNumberChanged: record?.previousPins[member.userId] != null
        }))
      ),
      typing: this.blockPolicyPending
        ? []
        : [...state.typing]
            .filter(([id, until]) => until > now && !this.isBlocked(id))
            .map(([userId]) => ({ userId, name: names.get(userId) })),
      historyLocked,
      sendReadiness,
      historyRecovery,
      earlierLost,
      unverified: head?.broken === true,
      composer: conversation.closed
        ? 'closed'
        : !conversation.canPost
          ? 'readOnly'
          : sendReadiness !== 'ready' && sendReadiness !== 'canStartFresh'
            ? 'locked'
            : 'enabled',
      hasEarlier: state.hasEarlier,
      historyBefore: state.oldestSeq,
      readsReady: state.readsReady,
      ownReadSeq: state.readsReady
        ? (state.reads.find(read => read.userId === this.options.userId)?.seq ??
          0)
        : undefined,
      safetyChanges: (head?.resets ?? []).map(reset => ({
        ...reset,
        name: names.get(reset.userId)
      }))
    }
  }

  // --- Writing ----------------------------------------------------------

  private async post(
    conversationId: string,
    kind: Parameters<typeof postContent>[2],
    content: ChatContent,
    options?: Parameters<typeof postContent>[4]
  ): Promise<MessageView | undefined> {
    const ctx = this.ctx
    const attempt: PostAttempt = {}
    const deliver = async (): Promise<MessageView | undefined> => {
      try {
        const stored = await this.serial(conversationId, async () => {
          const message = await postContent(
            ctx,
            conversationId,
            kind,
            content,
            options,
            attempt
          )
          await syncMessages(ctx, conversationId)
          return message
        })
        this.memory.emit({ type: 'conversation', conversationId })
        this.memory.emit({ type: 'conversations' })
        // One deleted since leaves its words to a post of their own.
        if (attempt.stands === true && stored.clearedAt == null)
          throw new ChatPostStands()
        if (attempt.stands === true)
          return await this.post(conversationId, kind, content, {
            ...options,
            replaces: undefined
          })
        return this.view(conversationId)?.messages.find(
          message => message.id === stored.id
        )
      } catch (error) {
        // One in place of a deleted post has its own retry.
        if (error instanceof UnconfirmedChatPost) throw error
        if (attempt.candidate != null && uncertainDelivery(error))
          throw new UnconfirmedChatPost(
            error,
            deliver,
            attempt.candidate.envelope.id
          )
        throw error
      }
    }
    return await deliver()
  }

  /**
   * A post in the chat, or `target`. While the chat is being read again, the
   * post is looked for once that is done.
   */
  private async target(
    conversationId: string,
    targetId: string
  ): Promise<MessageView> {
    if (this.memory.state(conversationId) != null)
      await this.settled(conversationId)
    return this.known(conversationId, targetId)
  }

  private known(conversationId: string, targetId: string): MessageView {
    const found = this.view(conversationId)?.messages.find(
      message => message.id === targetId
    )
    if (found == null) {
      throw new ChatEngineError('target', 'There is no such message here')
    }
    return found
  }

  /**
   * Sends text, optionally replying to `quoteId` and carrying attachments
   * already uploaded (`attach` does both steps). Answers the posted message.
   * One that `replaces` a post nobody heard the end of never makes a second:
   * it throws `ChatPostStands` when that one had been stored.
   */
  async sendText(
    conversationId: string,
    body: string,
    options: {
      quoteId?: string
      mentions?: string[]
      attachments?: AttachmentRef[]
      preview?: ChatLinkPreview
      replaces?: string
    } = {}
  ): Promise<MessageView | undefined> {
    const quoted =
      options.quoteId == null
        ? undefined
        : await this.target(conversationId, options.quoteId)
    const attachments = options.attachments ?? []
    const posters = attachments.flatMap(({ poster }) => poster?.id ?? [])
    return await this.post(
      conversationId,
      'post',
      {
        type: 'text',
        body,
        mentions: options.mentions ?? [],
        ...(quoted == null
          ? {}
          : {
              quote: {
                id: quoted.id,
                authorId: quoted.senderUserId,
                snippet: Array.from(replyExcerpt(quoted)).slice(0, 200).join('')
              }
            }),
        attachments
      },
      {
        ...(attachments.length === 0
          ? {}
          : { attachmentIds: attachments.map(attachment => attachment.id) }),
        ...(posters.length === 0 ? {} : { posterAttachmentIds: posters }),
        preview: options.preview,
        replaces: options.replaces
      }
    )
  }

  /** Seals and uploads files, then sends them with `body`. */
  async attach(
    conversationId: string,
    files: OutgoingFile[],
    body = '',
    options: {
      quoteId?: string
      mentions?: string[]
      preview?: ChatLinkPreview
      replaces?: string
    } = {}
  ): Promise<MessageView | undefined> {
    const ctx = this.ctx
    const attachments: AttachmentRef[] = []
    const posters = this.sendPosters(conversationId, files)
    try {
      for (const [at, file] of files.entries()) {
        posters.turnOf(at)
        attachments.push(await uploadAttachment(ctx, conversationId, file))
      }
      for (const [at, poster] of await posters.ready())
        attachments[at] = { ...attachments[at], poster }
    } finally {
      posters.close()
    }
    return await this.sendText(conversationId, body, {
      ...options,
      attachments
    })
  }

  /**
   * Sends the posters of `files` up beside them. A message never waits long
   * for one, nor fails with it: what is not there in time is left off, and the
   * server deletes it as it does any upload no message names.
   */
  private sendPosters(
    conversationId: string,
    files: OutgoingFile[]
  ): {
    /** The turn of a file has come, and its poster's with it. */
    turnOf: (at: number) => void
    /** The posters that are up, once all are or their time is over. */
    ready: () => Promise<Map<number, PosterRef>>
    /** None starts any more. */
    close: () => void
  } {
    const uploads = new SharedLoads<void>(POSTER_UPLOADS_AT_ONCE)
    const sent = new Map<number, PosterRef>()
    const pending: Array<Promise<void>> = []
    let timer: ReturnType<typeof setTimeout> | undefined
    return {
      turnOf: at => {
        const { poster, contentType } = files[at]
        if (
          poster == null ||
          !contentType.startsWith('video/') ||
          !isVideoPoster({ ...poster, size: poster.bytes.length }) ||
          !drawnAs(poster.bytes, poster)
        )
          return
        const upload = async (): Promise<void> => {
          const ref = await uploadPoster(this.ctx, conversationId, poster)
          sent.set(at, ref)
          // The sender's own tile downloads nothing.
          this.posters.put(
            imageKey(ref),
            poster.bytes,
            this.memory.blockRevision
          )
        }
        pending.push(uploads.join(String(at), upload).catch(() => undefined))
      },
      ready: async () => {
        await Promise.race([
          Promise.all(pending),
          new Promise<void>(resolve => {
            timer = setTimeout(() => {
              resolve()
            }, POSTER_GRACE_MS)
          })
        ])
        return new Map(sent)
      },
      close: () => {
        clearTimeout(timer)
        uploads.clear()
      }
    }
  }

  /** Adds (or, with `remove`, takes back) a reaction. */
  async react(
    conversationId: string,
    targetId: string,
    emoji: string,
    remove = false
  ): Promise<void> {
    await this.target(conversationId, targetId)
    await this.post(conversationId, 'reaction', {
      type: 'reaction',
      targetId,
      emoji,
      remove
    })
  }

  /** Changes the wording of one of the person's own posts. */
  async edit(
    conversationId: string,
    targetId: string,
    body: string,
    mentions: string[] = [],
    preview?: ChatLinkPreview
  ): Promise<void> {
    const target = await this.target(conversationId, targetId)
    if (!target.mine || target.status !== 'ok') {
      throw new ChatEngineError(
        'target',
        'Only your own messages can be edited'
      )
    }
    await this.post(
      conversationId,
      'edit',
      {
        type: 'edit',
        targetId,
        body,
        mentions
      },
      { preview }
    )
  }

  /** Deletes one of the person's own posts for everyone, with its edits. */
  async deleteMessage(conversationId: string, targetId: string): Promise<void> {
    // Shown removed in the same step as it is asked for, but for a chat that
    // is being read again.
    const state = this.memory.state(conversationId)
    const target =
      state == null || this.held(state) || this.stopped
        ? await this.target(conversationId, targetId)
        : this.known(conversationId, targetId)
    if (!target.mine) {
      throw new ChatEngineError(
        'target',
        'Only your own messages can be deleted'
      )
    }
    // Shown removed at once; the synced delete keeps it so, and a failed one
    // brings it back when the mark clears.
    let removing = this.removing.get(conversationId)
    if (removing == null) {
      removing = new Set()
      this.removing.set(conversationId, removing)
    }
    removing.add(targetId)
    this.memory.emit({ type: 'conversation', conversationId })
    try {
      await this.post(
        conversationId,
        'delete',
        { type: 'delete', targetId },
        { targetIds: [targetId, ...target.editIds] }
      )
    } finally {
      removing.delete(targetId)
      if (removing.size === 0 && this.removing.get(conversationId) === removing)
        this.removing.delete(conversationId)
      this.memory.emit({ type: 'conversation', conversationId })
    }
  }

  /** A moderator's Delete for everyone, of anyone's post and its edits. */
  async moderatorDelete(
    conversationId: string,
    targetId: string
  ): Promise<void> {
    const target = await this.target(conversationId, targetId)
    await this.post(
      conversationId,
      'moderatorDelete',
      { type: 'delete', targetId },
      { targetIds: [targetId, ...target.editIds] }
    )
  }

  /**
   * Reports the original post and its per-message key. The preview is sealed
   * with a separate key available only to conversation members. The server
   * verifies the reported content against the sender's sealed post.
   */
  async report(
    conversationId: string,
    messageId: string,
    blockSender = false
  ): Promise<{ id: string; verified: boolean }> {
    const ctx = this.ctx
    if (this.memory.state(conversationId) != null)
      await this.settled(conversationId)
    const state = await stateOf(ctx, conversationId)
    let envelope: ChatMessage | undefined
    for (const held of state.envelopes.values()) {
      if (held.id === messageId) envelope = held
    }
    // As the person sees it: a post since deleted is no longer readable.
    const shown = this.view(conversationId)?.messages.find(
      message => message.id === messageId
    )
    const epochKey =
      envelope == null
        ? undefined
        : epochKeyOf(ctx.keys.record, conversationId, envelope.epoch)
    if (
      envelope?.kind !== 'post' ||
      shown?.status !== 'ok' ||
      shown.mine ||
      epochKey == null
    ) {
      throw new ChatEngineError(
        'target',
        'Only someone else’s message can be reported'
      )
    }
    const key = messageKey(epochKey, conversationId, messageId)
    const plaintext = fromUtf8(
      openWithMessageKey({
        ...fieldsOf(envelope),
        nonce: unb64(envelope.nonce),
        ciphertext: unb64(envelope.ciphertext),
        messageKey: key
      })
    )
    return await this.serial('blocks', async () => {
      const result = await ctx.client
        .reportChatMessage({
          messageId,
          plaintext: originalReportContent(plaintext),
          messageKey: b64(key),
          blockSender
        })
        .catch((error: unknown) => {
          // The report and its block are saved together, or not at all.
          throw blockSender
            ? this.unconfirmed(error, envelope.senderUserId, true)
            : error
        })
      if (blockSender) {
        if (result.blockedUserIds == null) {
          this.awaitBlockPolicy()
        } else {
          this.applyBlocks([
            ...this.memory.blocks,
            {
              userId: envelope.senderUserId,
              userIds: result.blockedUserIds,
              shortName: shown.senderName ?? '',
              avatarUrl: null,
              createdAt: new Date(this.now).toISOString()
            }
          ])
        }
        this.relist()
      }
      return result
    })
  }

  /**
   * Moves the person's read cursor to the newest message read; answers
   * whether it moved.
   */
  async markRead(
    conversationId: string,
    clearManualUnreadRevision?: number
  ): Promise<boolean> {
    const ctx = this.ctx
    const moved = await this.serial(conversationId, async () => {
      const state = await stateOf(ctx, conversationId)
      if (!state.readsReady) await syncReads(ctx, conversationId)
      const seq = state.newestSeq
      const mine = state.reads.find(read => read.userId === ctx.userId)
      const preferences = state.summary.preferences
      const clearing =
        preferences?.manualUnread &&
        preferences.manualUnreadRevision === clearManualUnreadRevision
      if (seq <= (mine?.seq ?? 0) && !clearing) return false
      const answer = await ctx.client.markChatRead(
        conversationId,
        seq,
        clearManualUnreadRevision
      )
      state.reads = [
        ...state.reads.filter(read => read.userId !== ctx.userId),
        { userId: ctx.userId, seq: answer.seq }
      ]
      const stillClearing =
        clearing &&
        state.summary.preferences?.manualUnreadRevision ===
          clearManualUnreadRevision
      state.summary = {
        ...state.summary,
        unread: 0,
        ...(stillClearing
          ? {
              preferences: {
                ...state.summary.preferences,
                manualUnread: false
              }
            }
          : {})
      }
      return true
    })
    if (!moved) return false
    this.memory.emit({ type: 'conversation', conversationId })
    this.memory.emit({ type: 'conversations' })
    return true
  }

  /** Tells the others the person is typing; false when it was not sent. */
  typing(conversationId: string): boolean {
    return this.options.socket?.sendTyping(conversationId) ?? false
  }

  async setPreferences(
    conversationId: string,
    patch: Partial<Pick<ChatPreferences, 'pinned' | 'muted' | 'manualUnread'>>
  ): Promise<void> {
    await this.serial('list', async () => {
      const preferences = await this.options.client.updateChatPreferences(
        conversationId,
        patch
      )
      const state = this.memory.state(conversationId)
      if (state != null) state.summary = { ...state.summary, preferences }
    })
    this.memory.emit({ type: 'conversations' })
    this.memory.emit({ type: 'conversation', conversationId })
  }

  private async readPins(conversationId: string): Promise<void> {
    const state = this.memory.state(conversationId)
    for (;;) {
      const asked = askedNow(this.memory)
      const pins = await this.options.client.chatPins(conversationId)
      if (state == null || this.memory.state(conversationId) !== state) return
      // Those of an older block list may hold a blocked person's, or lack
      // those of one who is not.
      if (overtaken(this.memory, state, asked, state.newestSeq)) continue
      this.personalPins.set(conversationId, pins)
      return
    }
  }

  async pinMessage(
    conversationId: string,
    messageId: string,
    pinned: boolean
  ): Promise<void> {
    if (
      pinned &&
      (await this.target(conversationId, messageId)).status !== 'ok'
    ) {
      throw new ChatEngineError('target', 'Only a readable post can be pinned')
    }
    await this.serial(conversationId, async () => {
      const state = this.memory.state(conversationId)
      const revision = this.memory.blockRevision
      const pins = await this.options.client.pinChatMessage(
        conversationId,
        messageId,
        pinned
      )
      if (
        state != null &&
        this.memory.state(conversationId) === state &&
        // A list that changed meanwhile has the pins read again after it.
        revision === this.memory.blockRevision
      )
        this.personalPins.set(conversationId, pins)
    })
    this.memory.emit({ type: 'conversation', conversationId })
  }

  private readonly thumbnails = new ImageCache(THUMBNAIL_CACHE)
  private readonly posters = new ImageCache(POSTER_CACHE)
  private readonly posterLoads = new SharedLoads<Uint8Array>(POSTERS_AT_ONCE)

  async uploadPreviewThumbnail(
    conversationId: string,
    file: OutgoingFile
  ): Promise<AttachmentRef> {
    const ref = await uploadAttachment(this.ctx, conversationId, file)
    // The draft card shows the bytes just sealed without downloading them,
    // when they would pass the checks a download is opened with. They do not
    // depend on blocks, so they join the cache at the current revision.
    if (isPreviewThumbnail(ref) && drawnAs(file.bytes, ref))
      this.thumbnails.put(imageKey(ref), file.bytes, this.memory.blockRevision)
    return ref
  }

  readonly openPreviewThumbnail = async (
    ref: AttachmentRef,
    signal?: AbortSignal
  ): Promise<Uint8Array> => {
    if (!isPreviewThumbnail(ref))
      throw new ChatEngineError('attachment', 'Invalid preview image')
    if (this.thumbnails.get(imageKey(ref), this.memory.blockRevision) == null)
      await stands(signal)
    return await this.openBoundedImage(ref, this.thumbnails, signal)
  }

  /**
   * A video's poster. Tiles that ask for one at once share its load, few load
   * together, and a load is dropped once every tile that asked has gone.
   */
  readonly openPoster = async (
    ref: PosterRef,
    signal?: AbortSignal
  ): Promise<Uint8Array> => {
    if (!isVideoPoster(ref))
      throw new ChatEngineError('attachment', 'Invalid poster')
    const key = imageKey(ref)
    if (this.posters.get(key, this.memory.blockRevision) != null)
      return await this.openBoundedImage(ref, this.posters, signal)
    await stands(signal)
    const revision = this.memory.blockRevision
    return await this.posterLoads.join(
      `${revision} ${key}`,
      async wanted => await this.openBoundedImage(ref, this.posters, wanted),
      signal
    )
  }

  /** Opens a small picture that its reference, checked already, describes. */
  private async openBoundedImage(
    ref: AttachmentRef | PosterRef,
    cache: ImageCache,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const revision = this.memory.blockRevision
    const key = imageKey(ref)
    const cached = cache.get(key, revision)
    if (cached != null && this.live) {
      await this.listKnown(signal)
      if (revision !== this.memory.blockRevision)
        throw new ChatEngineError('attachment', 'Invalid preview image')
      return cached
    }
    const info = await this.ctx.client.chatAttachment(ref.id)
    if (
      !info.completed ||
      info.url == null ||
      info.digest !== ref.digest ||
      info.size !== blobLength(ref.size) ||
      info.size > blobLength(MAX_THUMBNAIL_BYTES)
    )
      throw new ChatEngineError('attachment', 'Invalid preview attachment')
    const blob = await readPreviewBlob(info.url, info.size, signal)
    if (signal?.aborted === true)
      throw new ChatEngineError('attachment', 'Preview cancelled')
    await this.listKnown(signal)
    const bytes = decryptAttachment(unb64(ref.key), blob, unb64(ref.digest))
    if (
      !this.live ||
      revision !== this.memory.blockRevision ||
      bytes.length !== ref.size ||
      !drawnAs(bytes, ref)
    )
      throw new ChatEngineError('attachment', 'Invalid preview image')
    cache.put(key, bytes, revision)
    return bytes
  }

  /**
   * Which block list what is opened was let through by: opened files are not
   * shown again under a newer one.
   */
  get blockRevision(): number {
    return this.memory.blockRevision
  }

  /**
   * A frame of a video sent without a poster, made on this device once the
   * video was opened. It is kept among the posters, by the video's own id, for
   * this session at most.
   */
  localPoster(ref: AttachmentRef): Uint8Array | undefined {
    return this.posters.get(imageKey(ref), this.memory.blockRevision)
  }

  rememberLocalPoster(ref: AttachmentRef, bytes: Uint8Array): void {
    if (this.live && bytes.length <= MAX_THUMBNAIL_BYTES)
      this.posters.put(imageKey(ref), bytes, this.memory.blockRevision)
  }

  /**
   * Fetches, checks and opens an attachment. Told that nobody wants it any
   * more, it stops the download.
   */
  async openAttachment(
    ref: AttachmentRef,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const revision = this.memory.blockRevision
    const bytes = await downloadAttachment(
      this.ctx,
      ref,
      this.options.fetchBytes ?? fetchBytes,
      signal
    )
    await this.listKnown(signal)
    if (!this.live || revision !== this.memory.blockRevision)
      throw new ChatEngineError(
        'attachment',
        'Attachment is no longer available'
      )
    return bytes
  }

  // --- Keys and trust ---------------------------------------------------

  /** Reads the open grant requests, and fills those the rule allows. */
  async fillGrants(): Promise<number> {
    const ctx = this.ctx
    return await this.serial('grants', async () => await fillGrants(ctx))
  }

  /**
   * Requests from reset identities this person may approve: never their
   * own, which only another member can open.
   */
  approvals(): GrantApproval[] {
    const record = this.context?.keys.record
    const mine = record?.identity?.keys.publicKey
    if (record == null || mine == null) return []
    const card = (
      request: ChatGrantRequest | ChatHistoryRequest
    ): Omit<GrantApproval, 'requestId' | 'canApprove'> => {
      const state = this.memory.state(request.conversationId)
      const old = record.previousPins[request.userId]
      return {
        conversationId: request.conversationId,
        conversationTitle: state == null ? undefined : this.item(state).title,
        userId: request.userId,
        name: state?.members?.find(member => member.userId === request.userId)
          ?.shortName,
        oldSafetyNumber:
          old == null || old === request.identityKey
            ? undefined
            : this.safetyWith(mine, request.userId, old),
        newSafetyNumber: this.safetyWith(
          mine,
          request.userId,
          request.identityKey
        )
      }
    }
    // One person's reset is one approval: its legacy request for the current
    // segment and its requests for the closed ones.
    const legacy = this.memory.grants.filter(request => this.isReset(request))
    const reset = new Set(legacy.map(approvalKey))
    const historical = this.waitingHistory()
    const approvals = [
      ...legacy.map(request => {
        const older = historical.get(approvalKey(request))
        return {
          requestId: request.id,
          ...(older != null ? { history: true } : {}),
          canApprove:
            this.holdsRequestKey(request) ||
            (older != null && heldHistoryEpoch(this.ctx, older) != null),
          ...card(request)
        }
      }),
      ...[...historical]
        .filter(([key]) => !reset.has(key))
        .map(([, request]) => ({
          requestId: `history:${request.id}`,
          history: true,
          canApprove: heldHistoryEpoch(this.ctx, request) != null,
          ...card(request)
        }))
    ]
    this.approvalsShown = grantable(approvals)
    return approvals
  }

  /** Whether this device holds the epoch key a legacy request asks for. */
  private holdsRequestKey(request: ChatGrantRequest): boolean {
    return (
      epochKeyOf(this.ctx.keys.record, request.conversationId, request.epoch) !=
      null
    )
  }

  /**
   * Keys or epochs arrived: when that changes which waiting approvals this
   * device can grant, the screens read them again. Only while ready: a
   * device that links or resets reads the requests again once it is.
   */
  private approvalsMayChange(): void {
    if (this.status !== 'ready' || this.context == null) return
    if (
      !this.memory.grants.some(request => this.isReset(request)) &&
      !this.memory.historyGrants.some(request => this.awaitsApproval(request))
    )
      return
    const shown = this.approvalsShown
    let changed: boolean
    try {
      changed = grantable(this.approvals()) !== shown
    } catch {
      // A request that does not check out fails only the screen reading it;
      // the save or read that called this has already succeeded.
      return
    }
    if (changed) this.memory.emit({ type: 'approvals' })
  }

  /** A historical request waiting for this person, who may approve it. */
  private awaitsApproval(request: ChatHistoryRequest): boolean {
    return (
      request.requiresApproval &&
      request.canApprove &&
      request.userId !== this.options.userId
    )
  }

  /** A reset's legacy request that someone else may approve. */
  private isReset(request: ChatGrantRequest): boolean {
    return (
      request.identityReset &&
      request.canApprove &&
      request.userId !== this.options.userId
    )
  }

  /**
   * Historical requests waiting for approval, one per chat and identity:
   * one whose range this device holds a key for, when there is one.
   */
  private waitingHistory(): Map<string, ChatHistoryRequest> {
    const waiting = new Map<string, ChatHistoryRequest>()
    for (const request of this.memory.historyGrants) {
      if (!this.awaitsApproval(request)) continue
      const key = approvalKey(request)
      if (!waiting.has(key) || heldHistoryEpoch(this.ctx, request) != null)
        waiting.set(key, request)
    }
    return waiting
  }

  /**
   * Approves a reset identity's request: boxes it the history. A reset with
   * both kinds of request approves both: the current key when this device
   * can supply it, which also approves the older history on the server, and
   * the older keys it holds; else the older keys alone.
   */
  async approve(requestId: number | string): Promise<void> {
    const ctx = this.ctx
    await this.serial('grants', async () => {
      if (typeof requestId === 'string') {
        if (!/^history:[1-9][0-9]*$/.test(requestId))
          throw new ChatEngineError('target', 'Unknown approval reference')
        const id = requestId.slice(8)
        const asked = this.memory.historyGrants.find(r => r.id === id)
        const legacy =
          asked == null
            ? undefined
            : this.memory.grants.find(
                request =>
                  this.isReset(request) &&
                  approvalKey(request) === approvalKey(asked)
              )
        if (asked == null || legacy == null) await approveHistoryGrant(ctx, id)
        else
          await this.approveReset(
            legacy,
            this.waitingHistory().get(approvalKey(asked)) ?? asked
          )
        return
      }
      const legacy = this.memory.grants.find(r => r.id === requestId)
      const history =
        legacy == null
          ? undefined
          : this.waitingHistory().get(approvalKey(legacy))
      if (legacy == null || history == null) await approveGrant(ctx, requestId)
      else await this.approveReset(legacy, history)
    })
  }

  private async approveReset(
    legacy: ChatGrantRequest,
    history: ChatHistoryRequest
  ): Promise<void> {
    const ctx = this.ctx
    try {
      await approveGrant(ctx, legacy.id)
    } catch (error) {
      if (!(error instanceof ChatEngineError && error.code === 'locked'))
        throw error
      await approveHistoryGrant(ctx, history.id)
      return
    }
    // The server approved the older history with the reset.
    await fillHistoryGrants(ctx)
  }

  private safetyWith(mine: Uint8Array, userId: string, key: string): string {
    const cached = `${b64(mine)}:${userId}:${key}`
    let digits = this.safety.get(cached)
    if (digits == null) {
      digits = safetyNumber(
        { userId: this.options.userId, identityKey: mine },
        { userId, identityKey: unb64(key) }
      )
      this.safety.set(cached, digits)
    }
    return digits
  }

  /**
   * The sixteen space-separated safety words shared with `userId`, from their
   * current identity; undefined when they have none.
   */
  async safetyNumber(userId: string): Promise<string | undefined> {
    const mine = this.ctx.keys.record.identity?.keys.publicKey
    if (mine == null) return undefined
    const keys = await this.options.client.chatUserKeys(userId)
    if (keys.identity == null) return undefined
    return this.safetyWith(mine, userId, keys.identity.publicKey)
  }

  // --- Hints ------------------------------------------------------------

  private announcePost(
    conversationId: string,
    received?: Iterable<ChatMessage>
  ): void {
    const pending = this.pendingAlerts.get(conversationId)
    const state = this.memory.state(conversationId)
    if (pending == null || state == null || this.blockPolicyPending) return
    const known =
      received == null
        ? state.envelopes
        : new Map([...received].map(envelope => [envelope.seq, envelope]))
    let announce = false
    for (const seq of [...pending].sort((a, b) => a - b)) {
      const envelope = known.get(seq)
      if (envelope == null) continue
      pending.delete(seq)
      if (
        envelope.kind !== 'post' ||
        seq <= (this.alertedSeq.get(conversationId) ?? 0)
      )
        continue
      this.alertedSeq.set(conversationId, seq)
      if (
        envelope.senderUserId !== this.options.userId &&
        !this.isBlocked(envelope.senderUserId) &&
        !state.summary.preferences?.muted
      )
        announce = true
    }
    if (pending.size === 0) this.pendingAlerts.delete(conversationId)
    if (announce) this.memory.emit({ type: 'messageAlert', conversationId })
  }

  private hint(event: ChatSocketEvent): void {
    if (this.stopped) return
    switch (event.type) {
      case 'chatUser':
        if (event.kind === 'blocks') {
          this.awaitBlockPolicy()
          this.relist()
          return
        }
        if (event.kind === 'preferences') {
          this.relist()
          for (const id of this.active.keys())
            this.later(`pins:${id}`, async () => {
              await this.serial(id, async () => {
                await this.readPins(id)
              })
              this.memory.emit({ type: 'conversation', conversationId: id })
            })
          return
        }
        this.memory.emit({ type: 'devices' })
        return
      case 'chatTyping':
        this.typed(event.conversationId, event.userId)
        return
      case 'resync':
        this.awaitBlockPolicy()
        this.pendingAlerts.clear()
        // Grants may have landed while no hint could reach this device.
        for (const state of this.memory.conversations.values())
          state.historyDue = true
        this.relist()
        for (const id of this.active.keys()) {
          this.want(id, ['members', 'epochs', 'messages', 'reads'])
        }
        this.grants()
        return
      case 'chat':
        break
      default:
        return
    }
    const id = event.conversationId
    switch (event.kind) {
      case 'message':
        if (event.seq != null && event.seq > (this.alertedSeq.get(id) ?? 0)) {
          const pending = this.pendingAlerts.get(id) ?? new Set<number>()
          pending.add(event.seq)
          this.pendingAlerts.set(id, pending)
        }
        this.relist()
        this.want(id, ['messages'])
        return
      case 'read':
        this.want(id, ['reads'])
        return
      case 'members':
        this.relist()
        this.want(id, ['members'])
        this.grants()
        return
      case 'epoch':
        this.historyDue(id)
        this.relist()
        this.want(id, ['epochs'])
        // A new epoch can open historical requests, announced by this hint only.
        this.grants()
        return
      case 'grant':
        this.historyDue(id)
        this.relist()
        this.want(id, ['epochs'])
        this.grants()
    }
  }

  /** The chat's next epochs read also reads its historical box stream. */
  private historyDue(conversationId: string): void {
    const state = this.memory.state(conversationId)
    if (state != null) state.historyDue = true
  }

  private awaitBlockPolicy(): void {
    if (this.options.client.chatBlocks == null) return
    // Before anything is told: every view made so far is of a list in doubt.
    doubts += 1
    this.listDoubt = doubts
    for (const state of this.memory.conversations.values()) state.mark = doubts
    for (const conversationId of [...this.memory.conversations.keys()])
      this.memory.emit({ type: 'conversation', conversationId })
    this.memory.emit({ type: 'conversations' })
  }

  private typed(conversationId: string, userId: string): void {
    const state = this.memory.state(conversationId)
    if (
      state == null ||
      userId === this.options.userId ||
      this.isBlocked(userId)
    )
      return
    const ms = this.options.typingMs ?? 6000
    state.typing.set(userId, this.now + ms)
    this.memory.emit({ type: 'conversation', conversationId })
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      this.memory.emit({ type: 'conversation', conversationId })
    }, ms + 50)
    this.timers.add(timer)
  }

  private relist(): void {
    if (this.memory.listed) this.rereadLater()
  }

  private rereadLater(): void {
    this.later('relist', async () => {
      await this.reread(false)
    })
  }

  private grants(): void {
    if (this.status !== 'ready') return
    this.later('grants', async () => {
      await fillGrants(this.ctx)
    })
  }

  /** Reads the asked-for parts of an open chat, once for many hints. */
  private want(conversationId: string, parts: Part[]): void {
    if (this.status !== 'ready' || !this.active.has(conversationId)) return
    const pending = this.wanted.get(conversationId)
    if (pending != null) {
      for (const part of parts) pending.add(part)
      return
    }
    this.wanted.set(conversationId, new Set(parts))
    this.track(
      this.serial(conversationId, async () => {
        const asked = this.wanted.get(conversationId) ?? new Set<Part>()
        this.wanted.delete(conversationId)
        await this.syncParts(conversationId, asked)
      })
    )
  }

  private async syncParts(
    conversationId: string,
    parts: Set<Part>
  ): Promise<void> {
    const ctx = this.ctx
    try {
      if (parts.has('members')) {
        await syncMembers(ctx, conversationId)
        await syncLog(ctx, conversationId)
      }
      if (parts.has('epochs')) await syncEpochs(ctx, conversationId)
      if (parts.has('messages')) {
        await syncMessages(ctx, conversationId)
      } else if (parts.has('epochs')) {
        await openPending(ctx, await stateOf(ctx, conversationId))
      }
      if (parts.has('reads')) await syncReads(ctx, conversationId)
    } catch (error) {
      if (!isGone(error)) throw error
      // Removed from the chat: it leaves the list, and nothing reads it.
      this.active.delete(conversationId)
      this.memory.conversations.delete(conversationId)
      this.memory.emit({ type: 'conversations' })
    }
    this.announcePost(conversationId)
    this.memory.emit({ type: 'conversation', conversationId })
  }

  /** Runs `run` after what is queued under `key`, unless one is already waiting. */
  private later(key: string, run: () => Promise<void>): void {
    const marker = `later:${key}`
    if (this.wanted.has(marker)) return
    this.wanted.set(marker, new Set())
    this.track(
      this.serial(key, async () => {
        this.wanted.delete(marker)
        await run()
      })
    )
  }

  private track(work: Promise<unknown>): void {
    const tracked = work.catch((error: unknown) => {
      this.memory.emit({ type: 'error', error })
    })
    this.work.add(tracked)
    tracked.finally(() => this.work.delete(tracked)).catch(() => undefined)
  }

  /** Runs `run` after everything queued under `key`. */
  private async serial<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve()
    const next = previous.then(run, run)
    const tail = next.catch(() => undefined)
    this.queues.set(key, tail)
    tail
      .then(() => {
        if (this.queues.get(key) === tail) this.queues.delete(key)
      })
      .catch(() => undefined)
    return await next
  }

  /** Whether this device holds the key the chat's latest epoch needs. */
  holdsLatest(conversationId: string): boolean {
    const state = this.memory.state(conversationId)
    return (
      this.context != null && state != null && holdsLatest(this.context, state)
    )
  }

  /** The head of a chat's membership log as this device verified it. */
  verifiedMembers(conversationId: string): string[] | undefined {
    if (this.context == null) return undefined
    const head = headOf(this.context, conversationId)
    return head.broken ? undefined : head.members
  }
}
