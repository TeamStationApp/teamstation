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
import type { AttachmentRef, ChatContent } from '../../../common/chatContent'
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
import type { ChatSocketEvent, GameSocket } from '../../../common/gameSocket'
import { lstrings, sprintf } from '../../locales/strings'
import { messagePreview } from '../chatModel'
import type { SearchConversation } from '../chatSearch'
import { b64, type ChatKeyStore, epochKeyOf, unb64 } from '../keyRecord'
import { readPreviewBlob } from '../previewBlob'
import { rasterDimensions } from '../previewImage'
import { foldMessages, type MessageView } from './apply'
import {
  type ChatEngineClient,
  ChatEngineError,
  type EngineContext,
  isGone,
  KeyHolder,
  sameKeyOwner,
  uncertainDelivery,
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
  DeviceCheckUnavailable,
  type Enrolment,
  ensureEnrolled,
  holdsStore,
  isChatReadUnavailable,
  StaleChatSetupError
} from './links'
import { headOf, syncLog } from './log'
import { replyExcerpt } from './reply'
import { SearchMembers } from './searchMembers'
import {
  downloadAttachment,
  type FetchBytes,
  fetchBytes,
  type OutgoingFile,
  type PostAttempt,
  postContent,
  uploadAttachment
} from './send'
import {
  type ChatEngineListener,
  ChatMemory,
  type ConversationState
} from './store'
import {
  chatHistoryVisibility,
  historyStreaming,
  holdsLatest,
  loadEarlier,
  openPending,
  restoreSearchPages,
  stateOf,
  syncEpochs,
  syncHistoryBoxes,
  syncList,
  syncMembers,
  syncMentionRanks,
  syncMessages,
  syncReads,
  syncSparseChanges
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
  /** The scope's own name (team, season title, league); null for a DM. */
  scopeName: string | null
  lastSeq: number
  /** When the newest message was posted, as last read; null before any. */
  lastMessageAt: string | null
  lastOwnPostAt?: string | null
  lastMentionAt?: string | null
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
  /** A season chat's league, whose colour and picture its tile falls back on. */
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

/** What the conversation screen draws. */
export interface ConversationView {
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
  socket?: Pick<GameSocket, 'onChat' | 'sendTyping'>
  /** How an attachment's blob is fetched from its presigned URL. */
  fetchBytes?: FetchBytes
  /** The web chat list tracks incoming mentions outside the open pane. */
  trackGroupMentions?: boolean
  /** Messages per request (100). */
  pageSize?: number
  /** How long a typing hint shows, in milliseconds (6 s). */
  typingMs?: number
  now?: () => number
}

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

interface SearchPageRead {
  status: 'loading' | 'ready' | 'failed'
  cacheRevision?: number
  blockRevision: number
  memberRevision?: number
  epochKeys?: Record<string, string>
  epochsAfter: number
  token?: string
}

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

/** Who holds a chat when the caller names nobody. */
const SOLE_HOLDER = {}

/** Opened preview thumbnails kept, at most 96 KiB each. */
const THUMBNAIL_CACHE = 32

/** Every field the opened bytes were checked against. */
const thumbnailKey = (ref: AttachmentRef): string =>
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
  private readonly memory = new ChatMemory(
    state => {
      if (this.options.trackGroupMentions !== true) return
      this.discardRoster(state)
      this.want(state.summary.id, ['members'])
    },
    () => this.options.trackGroupMentions === true,
    () => {
      this.searchPolicyFailed = true
      this.searchRows = []
      this.previewVersions.clear()
      this.personalPins.clear()
      this.pendingAlerts.clear()
      this.alertedSeq.clear()
    }
  )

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
  private unlisten: (() => void) | undefined
  private stopped = false
  private existingOnly = false
  private blockPolicyPending = false
  private blockPolicyGeneration = 0
  private searchPolicyFailed = false
  private readonly searchDirectory = new SearchMembers(
    state =>
      this.live &&
      !this.blockPolicyPending &&
      state.searchMembershipPending !== true &&
      this.memory.state(state.summary.id) === state,
    async id =>
      await this.memory.authorizedRead(this.options.client.chatMembers(id)),
    state => {
      this.forgetConversation(state.summary.id)
    },
    () => {
      if (this.live) this.memory.emit({ type: 'conversations' })
    }
  )

  /** Which approvals this device could grant when the screens last read them. */
  private approvalsShown = ''

  constructor(options: ChatEngineOptions) {
    this.options = options
    this.blockPolicyPending = options.client.chatBlocks != null
    this.identities = new IdentityCache(options.client)
  }

  private get now(): number {
    return this.options.now?.() ?? Date.now()
  }

  /**
   * Whether the engine's user still has the key store: it was not stopped,
   * and nobody else has enrolled on the store or signed out of it since.
   */
  private get live(): boolean {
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
      deviceRevoked: error => {
        this.deviceCheckFailed(error)
      },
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

  get webDeviceGate(): ChatMemory['webDeviceGate'] {
    return this.memory.webDeviceGate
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
    if (this.unlisten != null) return () => {}
    const stopAccess = this.options.client.onChatAccessRefused?.(
      this.options.userId,
      () => {
        if (this.live) this.memory.refuseAccess()
      }
    )
    if (stopAccess != null)
      this.memory.observingAccessRefusals = () =>
        this.options.client.cacheUser === this.options.userId
    // Keep the access listener disposable even if the platform has no live socket.
    this.unlisten = stopAccess
    const stopSocket = socket?.onChat(event => {
      this.hint(event)
    })
    const stop = (): void => {
      this.memory.observingAccessRefusals = undefined
      stopAccess?.()
      stopSocket?.()
    }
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
    const enrolment = await ensureEnrolled({
      ...this.setup,
      existingOnly
    }).catch((error: unknown) => {
      // A cold enrolment has no decrypted device state. Its signed-in
      // account can still have an independently confirmed unread summary.
      if (this.context != null || this.webDeviceGate != null)
        this.deviceCheckFailed(error)
      throw error
    })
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
          () => this.live && this.webDeviceGate == null,
          (record, previous) => {
            if (!sameKeyOwner(record, previous)) {
              this.memory.resetDeviceHistory()
              this.previewVersions.clear()
              this.thumbnails.clear()
              this.memory.blockRevision++
              this.searchRows = []
              this.memory.emit({ type: 'conversations' })
              for (const conversationId of this.active.keys())
                this.memory.emit({ type: 'conversation', conversationId })
            }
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
      if (this.webDeviceGate != null) {
        this.memory.webDeviceGate = undefined
        this.memory.emit({ type: 'conversations' })
      }
      await this.refresh()
      this.later('grants', async () => {
        await fillGrants(this.ctx)
      })
    } else if (this.options.device.platform === 'web') {
      this.memory.webDeviceGate = { state: 'link' }
      this.memory.refuseAccess()
    }
    return this.status
  }

  private deviceCheckFailed(error: unknown): void {
    if (this.options.device.platform !== 'web' || this.canReadCachedChat(error))
      return
    this.status = 'idle'
    this.memory.webDeviceGate = { state: 'failed', error }
    this.thumbnails.clear()
    this.memory.refuseAccess()
  }

  /** A failed device check can leave this exact signed-in web session readable. */
  canReadCachedChat(error: unknown): boolean {
    const record = this.context?.keys.record
    return (
      error instanceof DeviceCheckUnavailable &&
      this.status === 'ready' &&
      this.live &&
      record?.userId === error.userId &&
      record.deviceId === error.deviceId &&
      record.identity?.id === error.identityId
    )
  }

  /** Work the engine's parts start by themselves stays the engine's own. */
  private contextHooks(): Pick<
    EngineContext,
    | 'detach'
    | 'live'
    | 'approvalsMayChange'
    | 'epochKeysOpened'
    | 'trackGroupMentions'
  > {
    return {
      trackGroupMentions: this.options.trackGroupMentions,
      detach: work => {
        this.track(work)
      },
      live: () => this.live,
      epochKeysOpened: id => {
        this.catchUpMentions(id)
      },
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
  }

  /** Waits until the work the engine started by itself is done. */
  async idle(): Promise<void> {
    while (this.work.size > 0) await Promise.allSettled([...this.work])
  }

  // --- The list ---------------------------------------------------------

  /**
   * Reads the chat list again, and the members of DMs, for their names: of
   * each DM not read yet, or whose count or people no longer match the
   * list's (one left and another joined since they were read).
   */
  isBlocked(userId: string): boolean {
    return this.memory.blockedUserIds.has(userId)
  }

  private applyBlocks(
    blocks: ChatBlock[],
    generation = this.blockPolicyGeneration,
    confirmsPolicy = true
  ): void {
    if (!this.live || generation !== this.blockPolicyGeneration) return
    if (confirmsPolicy) this.blockPolicyPending = false
    const ids = new Set(blocks.flatMap(block => block.userIds))
    const changed =
      ids.size !== this.memory.blockedUserIds.size ||
      [...ids].some(id => !this.memory.blockedUserIds.has(id))
    this.memory.blocks = blocks
    if (!changed) return
    this.memory.blockedUserIds = ids
    this.memory.blockRevision += 1
    this.personalPins.clear()
    this.previewVersions.clear()
    this.pendingAlerts.clear()
    for (const [id, state] of this.memory.conversations) {
      if (this.options.trackGroupMentions === true) {
        // Blocked authors' edits may have been missing from an earlier change scan.
        state.searchReconciledFrom = undefined
        state.searchCheckedThrough = undefined
        let oldest = state.searchReconcileFrom
        for (const seq of state.envelopes.keys())
          oldest = Math.min(oldest ?? seq, seq)
        if (oldest != null) {
          state.searchReconcileFrom = oldest
          state.searchMessagesPending = true
          state.searchMessageFailure = undefined
          state.searchMessageRevision = (state.searchMessageRevision ?? 0) + 1
        }
      }
      if (state.oldestSeq != null)
        state.blockHistoryFloor = Math.min(
          state.blockHistoryFloor ?? state.oldestSeq,
          state.oldestSeq
        )
      for (const [seq, envelope] of state.envelopes) {
        if (!ids.has(envelope.senderUserId)) continue
        state.opened.delete(envelope.id)
        if (envelope.kind !== 'delete' && envelope.kind !== 'moderatorDelete')
          state.envelopes.delete(seq)
      }
      for (const userId of ids) state.typing.delete(userId)
      // Re-read the loaded range so unblocking cannot leave cached history gaps.
      state.synced = false
      state.newestSeq = 0
      state.oldestSeq = undefined
      state.hasEarlier = true
      state.summary = {
        ...state.summary,
        lastPostId: null,
        lastPostSeq: 0,
        lastPostAt: null
      }
      this.memory.emit({ type: 'conversation', conversationId: id })
    }
    this.memory.emit({ type: 'conversations' })
  }

  async setBlocked(userId: string, blocked: boolean): Promise<void> {
    await this.serial('blocks', async () => {
      const write = this.options.client.setChatBlock
      if (write == null) throw new Error('Blocking is unavailable')
      const generation = this.blockPolicyGeneration
      this.applyBlocks(
        await write.call(this.options.client, userId, blocked),
        generation
      )
    })
    await this.refresh()
  }

  /**
   * Reads the list and the open chats again. An open chat showing locked
   * history also reads its box stream, so keys granted while no hint reached
   * this device arrive on a refresh.
   */
  async refresh(): Promise<ConversationListItem[]> {
    return await this.reread(true)
  }

  private async reread(history: boolean): Promise<ConversationListItem[]> {
    try {
      return await this.readListAndActive(history)
    } catch (error) {
      if (this.options.trackGroupMentions === true) {
        let pending = this.blockPolicyPending || this.memory.listAccessDenied
        for (const state of this.memory.conversations.values()) {
          pending ||= state.searchMembershipPending === true
          if (state.searchMessagesPending === true) {
            state.searchMessageFailure = 'relist'
            pending = true
          }
        }
        if (pending) {
          this.searchPolicyFailed = true
          this.memory.emit({ type: 'conversations' })
        }
      }
      throw error
    }
  }

  private async readListAndActive(
    history: boolean
  ): Promise<ConversationListItem[]> {
    const currentPolicy = await this.serial('blocks', async () => {
      const generation = this.blockPolicyGeneration
      let blocks: ChatBlock[] | undefined
      try {
        blocks = await this.options.client.chatBlocks?.()
      } catch (error) {
        if (generation !== this.blockPolicyGeneration) return false
        throw error
      }
      if (generation !== this.blockPolicyGeneration) return false
      if (blocks != null) this.applyBlocks(blocks, generation)
      else this.blockPolicyPending = false
      return true
    })
    if (!currentPolicy)
      return this.memory.listed
        ? this.conversations()
        : await this.readListAndActive(history)
    await this.serial('list', async () => {
      if (this.webDeviceGate != null)
        throw new ChatEngineError(
          'notReady',
          'Chat is not set up on this device'
        )
      await syncList(
        { client: this.options.client, memory: this.memory },
        history
      )
      if (this.options.trackGroupMentions === true) {
        if (!this.blockPolicyPending && !this.memory.listAccessDenied)
          this.searchPolicyFailed = [
            ...this.memory.conversations.values()
          ].some(state => state.searchMembershipPending === true)
        for (const state of this.memory.conversations.values()) {
          if (state.searchMessagesPending !== true) continue
          if (
            this.active.has(state.summary.id) &&
            state.searchReconcileFrom == null
          )
            this.want(state.summary.id, ['messages'])
          else this.catchUpCachedHistory(state)
        }
        this.memory.emit({ type: 'conversations' })
      }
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
          const revision = state.memberRevision
          try {
            const current = await this.memory.authorizedRead(
              this.options.client.chatMembers(state.summary.id)
            )
            if (
              revision === state.memberRevision &&
              this.memory.state(state.summary.id) === state
            )
              state.members = current
          } catch (error) {
            // The list already authorized these rooms and supplied their DM names.
            // A temporarily unavailable roster can be filled on the next refresh.
            if (
              this.options.trackGroupMentions === true &&
              isChatReadUnavailable(error)
            ) {
              this.memory.emit({ type: 'error', error })
              continue
            }
            if (!isGone(error)) throw error
            this.backgroundReadFailed(state, error, revision)
          }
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
            const page = await this.memory.authorizedRead(
              this.options.client.chatMessages(id, {
                after,
                before: through + 1,
                limit
              })
            )
            if (this.stopped || this.memory.state(id) !== state) return
            this.announcePost(id, page)
            const next = page.at(-1)?.seq
            if (next == null || next <= after || page.length < limit) break
            after = next
          }
        } catch (error) {
          if (this.memory.state(id) !== state || this.stopped) return
          if (isGone(error)) {
            this.forgetConversation(id)
          } else {
            // List metadata succeeded. Retain unknown hints for a later read;
            // this optional classification failure must not hide that list.
            this.memory.emit({ type: 'error', error })
          }
        }
      })
    }
    for (const id of this.active.keys()) {
      if (this.memory.conversations.has(id)) {
        await this.serial(id, async () => {
          const state = this.memory.state(id)
          try {
            // A hint's list read stays cheap: the chat it names reads its own
            // parts, and the grant pass runs on the hints that open requests.
            if (history) {
              await syncEpochs(this.ctx, id)
              await openPending(this.ctx, await stateOf(this.ctx, id))
            }
            await this.readPins(id)
            if (history) this.readLockedHistory(id)
          } catch (error) {
            if (!isGone(error)) throw error
            if (this.stopped || this.memory.state(id) !== state) return
            this.forgetConversation(id)
          }
        })
      }
    }
    for (const state of this.memory.conversations.values())
      this.catchUpMentions(state.summary.id, history)
    const ctx = this.context
    if (
      history &&
      this.options.trackGroupMentions === true &&
      ctx != null &&
      this.options.store.updateMentions != null
    ) {
      this.later('read-device-mention-ranks', async () => {
        await ctx.keys.updateMentions(latest => latest)
        if (this.live && this.context === ctx)
          this.memory.emit({ type: 'conversations' })
      })
    }
    if (history) this.grants()
    this.memory.emit({ type: 'conversations' })
    for (const id of this.active.keys()) {
      if (this.memory.state(id)?.synced === false) this.want(id, ['messages'])
    }
    return this.conversations()
  }

  /** Update previously held messages independently of searching or showing their pane. */
  private catchUpCachedHistory(state: ConversationState): void {
    const id = state.summary.id
    this.later('cached-history:' + id, async () => {
      await this.serial(id, async () => {
        const membership = state.memberRevision
        try {
          await this.syncSearchHistory(state)
        } catch (error) {
          this.backgroundReadFailed(state, error, membership)
        }
      })
    })
  }

  /** A first ordinary read starts at the tail. Only a forward read from a
   * verified cursor can also confirm the changes affecting retained originals. */
  private async syncSearchHistory(
    state: ConversationState,
    active = false
  ): Promise<void> {
    const id = state.summary.id
    if (!this.live || this.memory.state(id) !== state) return
    if (state.searchMessagesPending !== true) {
      if (active) await syncMessages(this.ctx, id)
      return
    }
    const revision = state.searchMessageRevision
    const membership = state.memberRevision
    const policy = this.memory.blockRevision
    const after =
      state.searchReconcileFrom ?? state.searchCheckedThrough ?? state.newestSeq
    const forward =
      active &&
      state.synced &&
      state.searchReconcileFrom == null &&
      state.newestSeq <= after
    const current = (): boolean =>
      this.live &&
      !this.blockPolicyPending &&
      this.memory.state(id) === state &&
      state.memberRevision === membership &&
      this.memory.blockRevision === policy &&
      state.searchMessageRevision === revision &&
      state.searchMembershipPending !== true
    try {
      // Keep the floor across a failed or superseded tail bootstrap.
      if (!forward) state.searchReconcileFrom = after
      if (active) await syncMessages(this.ctx, id, undefined, true)
      if (!current()) return
      const through = Math.max(
        state.summary.lastSeq,
        state.searchHintThrough ?? 0,
        state.newestSeq
      )
      let checked = Math.max(after, state.newestSeq)
      if (!forward) {
        const until =
          state.searchHintUnbounded !== true && through > after
            ? through
            : undefined
        checked = Math.max(
          until ?? after,
          await syncSparseChanges(this.ctx, state, after, until, current)
        )
      }
      if (!current()) return
      state.searchReconciledFrom =
        (state.searchCheckedThrough ?? -1) >= after
          ? Math.min(state.searchReconciledFrom ?? after, after)
          : after
      state.searchCheckedThrough = checked
      state.searchHintUnbounded = false
      state.searchReconcileFrom = undefined
      state.searchMessagesPending = false
      state.searchMessageFailure = undefined
    } catch (error) {
      if (current() && !isGone(error)) state.searchMessageFailure = 'history'
      throw error
    } finally {
      this.memory.emit({ type: 'conversation', conversationId: id })
    }
  }

  private forgetConversation(id: string): void {
    if (this.options.trackGroupMentions === true) {
      this.memory.refused.set(id, this.memory.tick())
      this.options.client.noteChatAccessRefused?.(this.options.userId, id)
    }
    this.memory.conversations.delete(id)
    this.personalPins.delete(id)
    this.previewVersions.delete(id)
    this.pendingAlerts.delete(id)
    this.alertedSeq.delete(id)
    this.active.delete(id)
  }

  private backgroundReadFailed(
    state: ConversationState,
    error: unknown,
    revision: number | undefined
  ): void {
    if (
      !this.live ||
      this.memory.state(state.summary.id) !== state ||
      state.memberRevision !== revision
    )
      return
    if (!isGone(error)) throw error
    this.forgetConversation(state.summary.id)
    if (this.options.trackGroupMentions === true)
      this.memory.emit({ type: 'conversations' })
  }

  private discardRoster(state: ConversationState): void {
    state.members = undefined
    state.memberRevision = (state.memberRevision ?? 0) + 1
    this.searchDirectory.invalidate(state)
  }

  private invalidateSearchMembership(state: ConversationState): void {
    this.discardRoster(state)
    state.searchMembershipPending = true
    this.searchPolicyFailed = false
  }

  /** Catch up independently of opening a pane, preparing previews or reading search results. */
  private catchUpMentions(id: string, history = false): void {
    const state = this.memory.state(id)
    if (
      this.options.trackGroupMentions !== true ||
      this.status !== 'ready' ||
      state?.summary.kind !== 'dm' ||
      state.summary.memberCount <= 2
    )
      return
    this.later(`mentions:${id}`, async () => {
      if (this.stopped || this.memory.state(id) !== state) return
      const revision = state.memberRevision
      try {
        if (await syncMentionRanks(this.ctx, state, history))
          this.memory.emit({ type: 'conversations' })
      } catch (error) {
        this.backgroundReadFailed(state, error, revision)
      }
    })
  }

  /** Every chat, in the server's order, as last read. */
  conversations(): ConversationListItem[] {
    return [...this.memory.conversations.values()].map(state =>
      this.item(state)
    )
  }

  /** Cached messages, as the conversation renders them after edits and deletions. */
  private cachedMessages(
    state: ConversationState,
    names = new Map(
      (state.members ?? []).map(member => [member.userId, member.shortName])
    ),
    mode: 'search' | 'tail' | 'view' = 'view'
  ): MessageView[] {
    if (this.blockPolicyPending) return []
    let envelopes: Iterable<ChatMessage> = state.envelopes.values()
    if (mode === 'search' || this.options.trackGroupMentions === true) {
      // Without an edit's decrypted target, an earlier post by that author may
      // show superseded text. Other authors and subsequent posts remain usable.
      const unresolved = new Map<string, number>()
      const verified = new Map<string, number>()
      for (const row of state.envelopes.values()) {
        if (row.kind !== 'edit') continue
        const opened = state.opened.get(row.id)
        if (opened?.status === 'ok' && opened.content.type === 'edit') {
          // Key by both author and target; a peer's invalid edit cannot clear uncertainty.
          const key = JSON.stringify([
            row.senderUserId,
            opened.content.targetId
          ])
          verified.set(key, Math.max(verified.get(key) ?? 0, row.seq))
        }
        const status = opened?.status
        if (status == null || status === 'locked' || status === 'lost')
          unresolved.set(
            row.senderUserId,
            Math.max(row.seq, unresolved.get(row.senderUserId) ?? 0)
          )
      }
      if (unresolved.size > 0)
        envelopes = [...envelopes].filter(
          row =>
            row.kind !== 'post' ||
            Math.max(
              row.seq,
              verified.get(JSON.stringify([row.senderUserId, row.id])) ?? 0
            ) > (unresolved.get(row.senderUserId) ?? 0)
        )
    }
    const window = mode === 'view' ? state.searchLanding?.window : undefined
    if (mode !== 'search' && (window != null || state.searchOnly != null)) {
      envelopes = [...envelopes].filter(
        row =>
          row.kind !== 'post' ||
          (window != null
            ? row.seq >= window.first && row.seq <= window.last
            : state.searchOnly?.has(row.seq) !== true)
      )
    }
    return foldMessages({
      blockedUserIds: this.memory.blockedUserIds,
      envelopes,
      opened: state.opened,
      me: this.options.userId,
      names,
      reads: state.reads
    })
  }

  /** A local snapshot for client-side matching. This path makes no requests. */
  chatSearchSource(): {
    conversations: SearchConversation[]
    loading: boolean
    failed: boolean
  } {
    const conversations: SearchConversation[] = []
    const policyPending =
      this.blockPolicyPending || this.memory.listAccessDenied
    let loading = this.live && policyPending && !this.searchPolicyFailed
    let failed = this.live && policyPending && this.searchPolicyFailed
    if (this.live && !policyPending) {
      for (const state of this.memory.conversations.values()) {
        if (state.searchMembershipPending === true) {
          loading ||= !this.searchPolicyFailed
          failed ||= this.searchPolicyFailed
          continue
        }
        const memberStatus = this.searchDirectory.status(state)
        const pages = this.searchPageReads.get(state)
        loading ||=
          memberStatus === 'loading' ||
          pages?.status === 'loading' ||
          (state.searchMessagesPending === true &&
            state.searchMessageFailure == null)
        failed ||=
          memberStatus === 'failed' ||
          pages?.status === 'failed' ||
          (state.searchMessagesPending === true &&
            state.searchMessageFailure != null)
        conversations.push(this.searchRoom(state))
      }
    }
    if (
      conversations.length !== this.searchRows.length ||
      conversations.some((row, index) => row !== this.searchRows[index])
    )
      this.searchRows = conversations
    return { conversations: this.searchRows, loading, failed }
  }

  private searchRows: SearchConversation[] = []
  private readonly searchRooms = new WeakMap<
    ConversationState,
    { inputs: unknown[]; messageInputs: unknown[]; row: SearchConversation }
  >()

  private searchRoom(state: ConversationState): SearchConversation {
    const members = this.searchDirectory.members(state)
    const record = this.context?.keys.record
    const id = state.summary.id
    const inputs = [
      state.summary,
      members,
      state.reads,
      state.envelopes.revision,
      state.opened.revision,
      state.searchMessagesPending === true,
      this.memory.blockRevision,
      state.epochsTick,
      state.epochsTick > state.summaryTick,
      state.synced,
      state.newestSeq,
      record?.logs[id],
      record?.epochKeys[id],
      record?.mentionRanks?.[JSON.stringify([this.options.client.baseUrl, id])],
      this.previewVersions.get(id)
    ]
    const cached = this.searchRooms.get(state)
    if (
      cached != null &&
      inputs.every((input, index) => input === cached.inputs[index])
    )
      return cached.row
    const participants =
      state.summary.kind === 'dm'
        ? state.summary.people.filter(person => !person.left)
        : []
    const names = new Map(
      (members ?? participants).map(member => [member.userId, member.shortName])
    )
    const withholdHistory =
      state.searchMessagesPending === true ||
      state.summary.hiddenBefore === undefined
    const messageInputs = [
      state.envelopes.revision,
      state.opened.revision,
      this.memory.blockRevision,
      state.reads,
      withholdHistory,
      JSON.stringify([...names])
    ]
    const messages =
      cached != null &&
      messageInputs.every(
        (input, index) => input === cached.messageInputs[index]
      )
        ? cached.row.messages
        : withholdHistory
          ? []
          : this.cachedMessages(state, names, 'search')
    const chat = this.item(state, messages)
    const memberNames = (members ?? [])
      .filter(member => !this.isBlocked(member.userId))
      .flatMap(member =>
        member.compactName == null
          ? [member.shortName]
          : [member.shortName, member.compactName]
      )
    if (members == null)
      for (const person of participants)
        if (!this.isBlocked(person.userId)) memberNames.push(person.shortName)
    const row: SearchConversation = {
      chat,
      memberNames,
      rosterKnown:
        members != null ||
        (chat.kind === 'dm' &&
          participants.length + 1 >= state.summary.memberCount),
      messages
    }
    this.searchRooms.set(state, { inputs, messageInputs, row })
    return row
  }

  /** A selected original stays subject to change checks in either reading window. */
  revealCachedSearchMessage(conversationId: string, messageId: string): void {
    const state = this.memory.state(conversationId)
    if (!this.live || state == null) return
    for (const row of state.envelopes.values()) {
      if (row.id !== messageId || row.kind !== 'post') continue
      if (state.searchOnly?.has(row.seq) === true) {
        let first = row.seq
        let last = row.seq
        while (state.envelopes.has(first - 1)) first--
        while (state.envelopes.has(last + 1)) last++
        state.searchLanding = { window: { first, last, hasEarlier: first > 1 } }
      } else {
        state.searchLanding = {}
      }
      this.memory.emit({ type: 'conversation', conversationId })
      return
    }
  }

  restoreLatestWindow(conversationId: string): void {
    const state = this.memory.state(conversationId)
    if (state?.searchLanding == null) return
    const landing = state.searchLanding
    if (
      landing.window != null &&
      !state.synced &&
      this.active.has(conversationId)
    ) {
      const membership = state.memberRevision
      this.later('latest-window:' + conversationId, async () => {
        try {
          await this.serial(conversationId, async () => {
            await syncMessages(this.ctx, conversationId)
          })
        } catch (error) {
          this.backgroundReadFailed(state, error, membership)
          return
        }
        if (
          this.live &&
          this.memory.state(conversationId) === state &&
          state.searchLanding === landing
        )
          this.restoreLatestWindow(conversationId)
      })
      return
    }
    state.searchLanding = undefined
    this.memory.emit({ type: 'conversation', conversationId })
  }

  prepareSearchMembers(retry = false): void {
    if (retry && this.live) {
      let relist = this.blockPolicyPending || this.memory.listAccessDenied
      for (const state of this.memory.conversations.values()) {
        relist ||= state.searchMembershipPending === true
        if (
          state.searchMessagesPending === true &&
          state.searchMessageFailure != null
        ) {
          if (state.searchMessageFailure === 'relist') relist = true
          else this.catchUpCachedHistory(state)
          state.searchMessageFailure = undefined
        }
      }
      if (relist) {
        this.searchPolicyFailed = false
        this.later('relist', async () => {
          await this.reread(false)
        })
      }
    }
    this.searchDirectory.prepare(this.memory.conversations.values(), retry)
    if (
      !this.live ||
      this.blockPolicyPending ||
      this.options.trackGroupMentions !== true ||
      this.context == null ||
      this.options.client.cachedChatMessages == null ||
      (this.options.client.cacheUser != null &&
        this.options.client.cacheUser !== this.options.userId)
    )
      return
    this.searchPagesDue = true
    this.retrySearchPages ||= retry
    if (this.readingSearchPages) return
    this.readingSearchPages = true
    this.track(
      this.restoreSearch(this.context).finally(() => {
        this.readingSearchPages = false
        if (this.searchPagesDue) this.prepareSearchMembers()
      })
    )
  }

  private readonly searchPageReads = new WeakMap<
    ConversationState,
    SearchPageRead
  >()

  private retrySearchPages = false
  private searchPagesDue = false
  private readingSearchPages = false

  private async restoreSearch(ctx: EngineContext): Promise<void> {
    while (this.searchPagesDue && this.live && !this.blockPolicyPending) {
      this.searchPagesDue = false
      const retry = this.retrySearchPages
      this.retrySearchPages = false
      // Share lookup failures across rooms until the next import or Retry.
      const identityFailures = new Map<string, unknown>()
      for (const state of [...this.memory.conversations.values()]) {
        if (
          state.searchMembershipPending === true ||
          state.summary.hiddenBefore === undefined
        )
          continue
        const revision = this.memory.blockRevision
        const memberRevision = state.memberRevision
        const client = this.options.client
        const token = client.token
        const id = state.summary.id
        const cacheRevision = client.cachedChatPageRevision?.(ctx.userId, id)
        const epochKeys = ctx.keys.record.epochKeys[id]
        const prior = this.searchPageReads.get(state)
        if (
          prior != null &&
          prior.cacheRevision === cacheRevision &&
          prior.token === token &&
          prior.blockRevision === revision &&
          prior.memberRevision === memberRevision &&
          prior.epochKeys === epochKeys &&
          prior.epochsAfter === state.epochsAfter &&
          !(retry && prior.status === 'failed')
        )
          continue
        const read: SearchPageRead = {
          cacheRevision,
          token,
          blockRevision: revision,
          memberRevision,
          epochKeys,
          epochsAfter: state.epochsAfter,
          status: 'loading'
        }
        this.searchPageReads.set(state, read)
        this.memory.emit({ type: 'conversation', conversationId: id })
        const current = (): boolean =>
          this.live &&
          !this.blockPolicyPending &&
          this.context === ctx &&
          client.cachedChatPageRevision?.(ctx.userId, id) === cacheRevision &&
          client.token === token &&
          (client.cacheUser == null || client.cacheUser === ctx.userId) &&
          this.memory.state(state.summary.id) === state &&
          revision === this.memory.blockRevision &&
          memberRevision === state.memberRevision &&
          state.searchMembershipPending !== true
        try {
          let observed: number | undefined
          const pages = await client.cachedChatMessages!(
            ctx.userId,
            state.summary.id,
            through => {
              observed = through
            },
            chatHistoryVisibility(ctx, state)
          )
          if (!current()) continue
          if (pages.length > 0) {
            const through = Math.max(
              state.summary.lastSeq,
              state.searchHintThrough ?? 0
            )
            const from =
              observed ??
              pages.reduce((oldest, row) => Math.min(oldest, row.seq), Infinity)
            const confirmed =
              (state.searchReconciledFrom ?? Infinity) <= from &&
              (state.searchCheckedThrough ?? 0) >= through
            if (
              (through > from && !confirmed) ||
              state.searchHintUnbounded === true
            ) {
              if (from < (state.searchReconcileFrom ?? Infinity)) {
                state.searchReconcileFrom = from
                state.searchMessageRevision =
                  (state.searchMessageRevision ?? 0) + 1
              }
              state.searchMessagesPending = true
            } else state.searchCheckedThrough ??= through
          }
          // The first original may still be decrypting when a hint or a newer
          // list arrives. Recheck its page against that head before publishing.
          const messageRevision = state.searchMessageRevision
          const lastSeq = state.summary.lastSeq
          const sameHead = (): boolean =>
            state.searchMessageRevision === messageRevision &&
            state.summary.lastSeq === lastSeq
          await restoreSearchPages(
            ctx,
            state,
            pages,
            () => current() && sameHead(),
            identityFailures
          )
          if (current()) {
            if (sameHead()) read.status = 'ready'
            else this.searchPagesDue = true
          }
        } catch (error) {
          if (!current()) continue
          read.status = 'failed'
          if (isGone(error))
            this.backgroundReadFailed(state, error, memberRevision)
          else this.memory.emit({ type: 'error', error })
        } finally {
          if (
            this.searchPageReads.get(state) === read &&
            read.status === 'loading'
          )
            this.searchPageReads.delete(state)
          if (current() && state.searchReconcileFrom != null)
            this.catchUpCachedHistory(state)
          if (this.live && this.memory.state(id) === state)
            this.memory.emit({ type: 'conversation', conversationId: id })
        }
      }
    }
  }

  private readonly tailPreviews = new WeakMap<
    ConversationState,
    { id: string | null; version: string; message?: MessageView }
  >()

  private tailPreview(
    state: ConversationState,
    id: string | null,
    seq: number
  ): MessageView | undefined {
    if (this.blockPolicyPending) return undefined
    // A relist also renders the normal conversation list alongside wide search.
    // Only the original or a change applied to it can alter its preview text.
    const version = [
      state.envelopes.revision,
      state.opened.revision,
      this.memory.blockRevision,
      state.searchOnly?.has(seq) === true
    ].join('/')
    const cached = this.tailPreviews.get(state)
    if (cached?.id === id && cached.version === version) return cached.message
    const message = this.cachedMessages(state, undefined, 'tail').find(
      row => row.id === id
    )
    this.tailPreviews.set(state, { id, version, message })
    return message
  }

  private item(
    state: ConversationState,
    messages?: readonly MessageView[]
  ): ConversationListItem {
    const summary = state.summary
    let lastOwnPostAt = summary.lastOwnPostAt ?? null
    let lastPost = {
      id: summary.lastPostId,
      seq: summary.lastPostSeq ?? 0,
      at: summary.lastPostAt
    }
    for (const envelope of state.envelopes.values()) {
      if (
        summary.hiddenBefore != null &&
        envelope.createdAt < summary.hiddenBefore
      )
        continue
      if (
        envelope.kind === 'post' &&
        envelope.senderUserId === this.options.userId &&
        (lastOwnPostAt == null || envelope.createdAt > lastOwnPostAt)
      )
        lastOwnPostAt = envelope.createdAt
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
    let lastMentionAt: string | null = null
    if (
      summary.kind === 'dm' &&
      summary.memberCount > 2 &&
      !this.blockPolicyPending
    ) {
      const scope = JSON.stringify([this.options.client.baseUrl, summary.id])
      const ranks = this.context?.keys.record.mentionRanks?.[scope]
      for (const [sender, post] of [
        ...Object.entries(ranks ?? {}),
        ...(state.pendingMentions ?? [])
      ]) {
        if (
          !this.isBlocked(sender) &&
          post.sentAt >= (summary.hiddenBefore ?? '') &&
          post.sentAt > (lastMentionAt ?? '')
        )
          lastMentionAt = post.sentAt
      }
    }
    const withholdPreview =
      this.blockPolicyPending ||
      state.searchMembershipPending === true ||
      state.searchMessagesPending === true
    const latestMessage =
      !withholdPreview && lastPost.seq > 0 && state.synced
        ? messages == null
          ? this.tailPreview(state, lastPost.id, lastPost.seq)
          : messages.find(message => message.id === lastPost.id)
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
      title:
        summary.title ??
        dmTitle(this.options.userId, state.members, summary.people),
      scope: summary.scope,
      scopeName: summary.scopeName,
      lastSeq: Math.max(summary.lastSeq, state.newestSeq),
      lastMessageAt: newest(summary.lastMessageAt, state),
      lastOwnPostAt,
      lastMentionAt,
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
      preview: withholdPreview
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
      this.forgetConversation(conversationId)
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
    const holders = this.active.get(conversationId) ?? new Set()
    holders.add(holder)
    this.active.set(conversationId, holders)
    let opened: ConversationView
    const original = this.memory.state(conversationId)
    const membership = original?.memberRevision
    try {
      if (this.blockPolicyPending) await this.refresh()
      opened = await this.serial(conversationId, async () => {
        await syncMembers(ctx, conversationId)
        await syncLog(ctx, conversationId)
        const state = await syncEpochs(ctx, conversationId)
        await this.syncSearchHistory(state, true)
        await syncReads(ctx, conversationId)
        await this.readPins(conversationId)
        this.readLockedHistory(conversationId)
        // Keep the visit's synchronized cursor before any queued acknowledgement.
        return this.mustView(conversationId)
      })
    } catch (error) {
      if (isGone(error)) {
        if (this.options.trackGroupMentions === true && original != null)
          this.backgroundReadFailed(original, error, membership)
        else this.active.delete(conversationId)
      }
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

  /** The screen left the chat: hints no longer read it. */
  close(conversationId: string, holder: object = SOLE_HOLDER): void {
    const holders = this.active.get(conversationId)
    holders?.delete(holder)
    if (holders?.size === 0) {
      this.active.delete(conversationId)
      this.restoreLatestWindow(conversationId)
    }
  }

  /** Reads one page of older messages. */
  async loadEarlier(conversationId: string): Promise<ConversationView> {
    const ctx = this.ctx
    const original = this.memory.state(conversationId)
    const revision = original?.memberRevision
    try {
      await this.serial(conversationId, async () => {
        await loadEarlier(ctx, conversationId, original?.searchLanding?.window)
      })
    } catch (error) {
      if (
        isGone(error) &&
        original != null &&
        this.options.trackGroupMentions === true
      )
        this.backgroundReadFailed(original, error, revision)
      throw error
    }
    this.memory.emit({ type: 'conversation', conversationId })
    return this.mustView(conversationId)
  }

  private mustView(conversationId: string): ConversationView {
    const view = this.view(conversationId)
    if (view == null) {
      if (this.memory.state(conversationId)?.searchMembershipPending === true)
        throw new ChatEngineError(
          'membershipPending',
          'Checking chat membership'
        )
      throw new ChatEngineError('notMember', `Not in chat ${conversationId}`)
    }
    return view
  }

  /** A membership hint withholds every reading window until the list confirms access. */
  view(conversationId: string): ConversationView | undefined {
    const state = this.memory.state(conversationId)
    if (state == null || state.searchMembershipPending === true)
      return undefined
    const record = this.context?.keys.record
    const members = state.members ?? []
    const names = new Map(
      members.map(member => [member.userId, member.shortName])
    )
    const messages =
      state.searchLanding != null && state.searchMessagesPending === true
        ? []
        : this.cachedMessages(state, names)
    const conversation = this.item(
      state,
      state.searchLanding?.window == null ? messages : undefined
    )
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
      members: members.map(member => ({
        ...member,
        safetyNumberChanged: record?.previousPins[member.userId] != null
      })),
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
      hasEarlier: state.searchLanding?.window?.hasEarlier ?? state.hasEarlier,
      historyBefore: state.searchLanding?.window?.first ?? state.oldestSeq,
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
          if (kind === 'post') this.restoreLatestWindow(conversationId)
          return message
        })
        this.memory.emit({ type: 'conversation', conversationId })
        this.memory.emit({ type: 'conversations' })
        return this.view(conversationId)?.messages.find(
          message => message.id === stored.id
        )
      } catch (error) {
        if (attempt.candidate != null && uncertainDelivery(error))
          throw new UnconfirmedChatPost(error, deliver)
        throw error
      }
    }
    return await deliver()
  }

  /** A post in the chat as last read, or `target`. */
  private target(conversationId: string, targetId: string): MessageView {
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
   */
  async sendText(
    conversationId: string,
    body: string,
    options: {
      quoteId?: string
      mentions?: string[]
      attachments?: AttachmentRef[]
      preview?: ChatLinkPreview
    } = {}
  ): Promise<MessageView | undefined> {
    const quoted =
      options.quoteId == null
        ? undefined
        : this.target(conversationId, options.quoteId)
    const attachments = options.attachments ?? []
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
        preview: options.preview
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
    } = {}
  ): Promise<MessageView | undefined> {
    const ctx = this.ctx
    const attachments: AttachmentRef[] = []
    for (const file of files) {
      attachments.push(await uploadAttachment(ctx, conversationId, file))
    }
    return await this.sendText(conversationId, body, {
      ...options,
      attachments
    })
  }

  /** Adds (or, with `remove`, takes back) a reaction. */
  async react(
    conversationId: string,
    targetId: string,
    emoji: string,
    remove = false
  ): Promise<void> {
    this.target(conversationId, targetId)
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
    const target = this.target(conversationId, targetId)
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
    const target = this.target(conversationId, targetId)
    if (!target.mine) {
      throw new ChatEngineError(
        'target',
        'Only your own messages can be deleted'
      )
    }
    await this.post(
      conversationId,
      'delete',
      { type: 'delete', targetId },
      { targetIds: [targetId, ...target.editIds] }
    )
  }

  /** A moderator's Delete for everyone, of anyone's post and its edits. */
  async moderatorDelete(
    conversationId: string,
    targetId: string
  ): Promise<void> {
    const target = this.target(conversationId, targetId)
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
      const generation = this.blockPolicyGeneration
      const result = await ctx.client.reportChatMessage({
        messageId,
        plaintext: originalReportContent(plaintext),
        messageKey: b64(key),
        blockSender
      })
      if (blockSender) {
        if (result.blockedUserIds == null) {
          this.awaitBlockPolicy()
        } else {
          this.applyBlocks(
            [
              ...this.memory.blocks,
              {
                userId: envelope.senderUserId,
                userIds: result.blockedUserIds,
                shortName: shown.senderName ?? '',
                avatarUrl: null,
                createdAt: new Date(this.now).toISOString()
              }
            ],
            generation,
            false
          )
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
      const seq = state.searchLanding?.window?.last ?? state.newestSeq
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
        unread: answer.seq >= state.summary.lastSeq ? 0 : state.summary.unread,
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
    const pins = await this.options.client.chatPins(conversationId)
    if (state != null && this.memory.state(conversationId) === state)
      this.personalPins.set(conversationId, pins)
  }

  async pinMessage(
    conversationId: string,
    messageId: string,
    pinned: boolean
  ): Promise<void> {
    if (pinned && this.target(conversationId, messageId).status !== 'ok') {
      throw new ChatEngineError('target', 'Only a readable post can be pinned')
    }
    await this.serial(conversationId, async () => {
      const state = this.memory.state(conversationId)
      const pins = await this.options.client.pinChatMessage(
        conversationId,
        messageId,
        pinned
      )
      if (state != null && this.memory.state(conversationId) === state)
        this.personalPins.set(conversationId, pins)
    })
    this.memory.emit({ type: 'conversation', conversationId })
  }

  /** Opened thumbnails, least recently shown first, for one block revision. */
  private readonly thumbnails = new Map<string, Uint8Array>()
  private thumbnailRevision = -1

  private rememberThumbnail(
    ref: AttachmentRef,
    bytes: Uint8Array,
    revision: number
  ): void {
    if (revision !== this.thumbnailRevision) {
      this.thumbnails.clear()
      this.thumbnailRevision = revision
    }
    const key = thumbnailKey(ref)
    this.thumbnails.delete(key)
    this.thumbnails.set(key, bytes)
    if (this.thumbnails.size > THUMBNAIL_CACHE)
      this.thumbnails.delete(this.thumbnails.keys().next().value!)
  }

  async uploadPreviewThumbnail(
    conversationId: string,
    file: OutgoingFile
  ): Promise<AttachmentRef> {
    const ref = await uploadAttachment(this.ctx, conversationId, file)
    // The draft card shows the bytes just sealed without downloading them,
    // when they would pass the checks a download is opened with. They do not
    // depend on blocks, so they join the cache at the current revision.
    const actual = rasterDimensions(file.bytes)
    if (
      isPreviewThumbnail(ref) &&
      actual?.mime === ref.contentType &&
      actual.width === ref.width &&
      actual.height === ref.height
    )
      this.rememberThumbnail(ref, file.bytes, this.memory.blockRevision)
    return ref
  }

  readonly openPreviewThumbnail = async (
    ref: AttachmentRef,
    signal?: AbortSignal
  ): Promise<Uint8Array> => {
    const revision = this.memory.blockRevision
    if (!isPreviewThumbnail(ref))
      throw new ChatEngineError('attachment', 'Invalid preview image')
    const cached =
      revision === this.thumbnailRevision
        ? this.thumbnails.get(thumbnailKey(ref))
        : undefined
    if (cached != null && this.live) {
      this.rememberThumbnail(ref, cached, revision)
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
    const bytes = decryptAttachment(unb64(ref.key), blob, unb64(ref.digest))
    const actual = rasterDimensions(bytes)
    if (
      !this.live ||
      revision !== this.memory.blockRevision ||
      bytes.length !== ref.size ||
      actual?.mime !== ref.contentType ||
      actual.width !== ref.width ||
      actual.height !== ref.height
    )
      throw new ChatEngineError('attachment', 'Invalid preview image')
    this.rememberThumbnail(ref, bytes, revision)
    return bytes
  }

  /** Fetches, checks and opens an attachment. */
  async openAttachment(ref: AttachmentRef): Promise<Uint8Array> {
    const revision = this.memory.blockRevision
    const bytes = await downloadAttachment(
      this.ctx,
      ref,
      this.options.fetchBytes ?? fetchBytes
    )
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
        for (const state of this.memory.conversations.values()) {
          state.historyDue = true
          if (this.options.trackGroupMentions === true)
            this.invalidateSearchMembership(state)
        }
        this.memory.emit({ type: 'conversations' })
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
      case 'message': {
        const cached = this.memory.state(id)
        if (
          this.options.trackGroupMentions === true &&
          cached != null &&
          (event.seq == null || event.seq > cached.newestSeq)
        ) {
          cached.searchMessageRevision = (cached.searchMessageRevision ?? 0) + 1
          if (event.seq == null) cached.searchHintUnbounded = true
          cached.searchHintThrough = Math.max(
            cached.searchHintThrough ?? 0,
            event.seq ?? 0
          )
          cached.searchMessagesPending = cached.envelopes.size > 0
          cached.searchMessageFailure = undefined
          this.memory.emit({ type: 'conversation', conversationId: id })
        }
        if (event.seq != null && event.seq > (this.alertedSeq.get(id) ?? 0)) {
          const pending = this.pendingAlerts.get(id) ?? new Set<number>()
          pending.add(event.seq)
          this.pendingAlerts.set(id, pending)
        }
        this.relist()
        this.want(id, ['messages'])
        return
      }
      case 'read':
        this.want(id, ['reads'])
        return
      case 'members': {
        const state = this.memory.state(id)
        if (this.options.trackGroupMentions === true && state != null) {
          this.invalidateSearchMembership(state)
          this.memory.emit({ type: 'conversations' })
        }
        this.relist()
        this.want(id, ['members'])
        this.grants()
        return
      }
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
    this.blockPolicyGeneration += 1
    this.blockPolicyPending = true
    this.searchPolicyFailed = false
    for (const conversationId of this.memory.conversations.keys())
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
    if (!this.memory.listed) return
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
    const original = this.memory.state(conversationId)
    const memberRevision = original?.memberRevision
    try {
      if (parts.has('members')) {
        await syncMembers(ctx, conversationId)
        await syncLog(ctx, conversationId)
      }
      if (parts.has('epochs')) await syncEpochs(ctx, conversationId)
      if (parts.has('messages')) {
        await this.syncSearchHistory(await stateOf(ctx, conversationId), true)
      } else if (parts.has('epochs')) {
        await openPending(ctx, await stateOf(ctx, conversationId))
      }
      if (parts.has('reads')) await syncReads(ctx, conversationId)
    } catch (error) {
      if (!isGone(error)) {
        if (
          original?.searchMessagesPending === true &&
          this.memory.state(conversationId) === original
        ) {
          original.searchMessageFailure = 'history'
          this.memory.emit({ type: 'conversation', conversationId })
        }
        throw error
      }
      if (
        this.memory.state(conversationId) !== original ||
        original?.memberRevision !== memberRevision
      )
        return
      this.forgetConversation(conversationId)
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
