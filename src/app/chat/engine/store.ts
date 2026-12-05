import type {
  ChatBlock,
  ChatConversation,
  ChatEpoch,
  ChatGrantRequest,
  ChatHistoryRequest,
  ChatMember,
  ChatMessage,
  ChatRead
} from '../../../common/api'
import { isChatAgeRefusal } from '../../../common/errors'
import type { MentionRank } from '../keyRecord'
import type { Opened } from './decrypt'

/**
 * What the engine holds for the session, in memory only: the chat list, and
 * for each chat opened so far its envelopes, what they opened to, its
 * epochs, members, read cursors and who is typing. Nothing here is written
 * anywhere; plaintext never leaves memory. Keys and the verified log heads
 * live in the device's key record instead.
 */

/** One epoch as this device checked it. */
export interface EpochState {
  record: ChatEpoch
  /** Its signature verified against its creator's identity. */
  valid: boolean
}

/** Changes to accepted envelopes or decrypted content invalidate this room's search view. */
class MessageMap<K, V> extends Map<K, V> {
  revision = 0

  override set(key: K, value: V): this {
    if (this.get(key) !== value) this.revision++
    return super.set(key, value)
  }

  override delete(key: K): boolean {
    if (!super.delete(key)) return false
    this.revision++
    return true
  }

  override clear(): void {
    if (this.size > 0) this.revision++
    super.clear()
  }
}

/** A retained interval with cursors independent of the ordinary reader. */
export interface HistoricalWindow {
  first: number
  last: number
  hasEarlier: boolean
}

export interface ConversationState {
  summary: ChatConversation
  /** Current members, once read. */
  members: ChatMember[] | undefined
  /** Readable observations still awaiting a successful device write. */
  pendingMentions?: Map<string, MentionRank>
  memberRevision?: number
  searchMembershipPending?: boolean
  searchMessagesPending?: boolean
  searchMessageFailure?: 'relist' | 'history'
  /** Earliest retained page whose intervening changes still need confirmation. */
  searchReconcileFrom?: number
  /** Start of the change interval reconciled through searchCheckedThrough. */
  searchReconciledFrom?: number
  /** A selected result uses ordinary pagination unless it needs a retained interval. */
  searchLanding?: { window?: HistoricalWindow }
  searchMessageRevision?: number
  searchCheckedThrough?: number
  searchHintThrough?: number
  searchHintUnbounded?: boolean
  /** Sparse cached originals outside the conversation's loaded history window. */
  searchOnly?: Set<number>
  /** Envelopes by `seq`. */
  envelopes: MessageMap<number, ChatMessage>
  /** What each envelope opened to, by message id. */
  opened: MessageMap<string, Opened>
  /** Every epoch read so far, by number. */
  epochs: Map<number, EpochState>
  /** The highest epoch read: the `after` of the next epochs request. */
  epochsAfter: number
  boxesCursor: string
  /**
   * The historical box stream is read with the next epochs read: a hint or
   * this device's own key change may have delivered to it, or pages remain.
   */
  historyDue: boolean
  /** The identity and per-user key generations the stream was last read for. */
  historyKeys?: string
  historyRecoveryVersion?: 1
  freshEpochsEnabled: boolean
  latestHasServerBox: boolean
  /** The historical stream's last read failed or lacked a per-user key. */
  historyError: boolean
  /** The last epochs read had a box under a per-user key this device lacks. */
  currentKeysMissing: boolean
  /** From the last epochs request. */
  latest: number
  needsRotation: boolean
  noHolder: boolean
  /** Epochs have been read at least once this session. */
  epochsSynced: boolean
  /**
   * Which was read last, the list's summary or the epochs (`ChatMemory.tick`
   * at the time), so `locked` and `noHolder` come from the fresher.
   */
  summaryTick: number
  epochsTick: number
  /** Messages have been read at least once this session. */
  synced: boolean
  /** The highest `seq` read with nothing missing below it, down to `oldestSeq`. */
  newestSeq: number
  /** The lowest `seq` read. */
  oldestSeq: number | undefined
  /** Oldest loaded history to restore after a block-policy change. */
  blockHistoryFloor?: number
  /** Older messages remain on the server. */
  hasEarlier: boolean
  reads: ChatRead[]
  /** A completed read sync distinguishes an absent own cursor from pending data. */
  readsReady: boolean
  /** Who is typing, by user id, until when (milliseconds). */
  typing: Map<string, number>
}

export type ChatEngineEvent =
  /** A newly received post; no content is included in the alert event. */
  | { type: 'messageAlert'; conversationId: string }
  /** The chat list changed (a chat, an unread count, a title). */
  | { type: 'conversations' }
  /** One chat's view changed. */
  | { type: 'conversation'; conversationId: string }
  /** Grant requests awaiting a person's approval changed. */
  | { type: 'approvals' }
  /** The person's own devices or link requests changed. */
  | { type: 'devices' }
  /** A person's safety number changed. */
  | { type: 'safetyNumber'; userId: string }
  /** Work the engine did by itself failed. */
  | { type: 'error'; error: unknown }

export type ChatEngineListener = (event: ChatEngineEvent) => void

export function newConversationState(
  summary: ChatConversation
): ConversationState {
  return {
    summary,
    members: undefined,
    envelopes: new MessageMap(),
    opened: new MessageMap(),
    epochs: new Map(),
    epochsAfter: 0,
    boxesCursor: '0',
    historyDue: false,
    freshEpochsEnabled: false,
    latestHasServerBox: false,
    historyError: false,
    currentKeysMissing: false,
    latest: 0,
    needsRotation: false,
    noHolder: false,
    epochsSynced: false,
    summaryTick: 0,
    epochsTick: 0,
    synced: false,
    newestSeq: 0,
    oldestSeq: undefined,
    hasEarlier: false,
    reads: [],
    readsReady: false,
    typing: new Map()
  }
}

export class ChatMemory {
  constructor(
    private readonly refreshRoster?: (state: ConversationState) => void,
    private readonly tracksSearch?: () => boolean,
    private readonly onAccessRefused?: () => void
  ) {}

  blocks: ChatBlock[] = []
  blockedUserIds = new Set<string>()
  blockRevision = 0
  /** A list started before a refusal cannot restore that membership. */
  readonly refused = new Map<string, number>()
  acceptedList = 0
  listAccessDenied = false
  /** Every mounted scene shares the outcome of a failed or incomplete web device check. */
  webDeviceGate?: { state: 'failed'; error: unknown } | { state: 'link' }
  /** A refusal or a subsequent fresh list supersedes outstanding access checks. */
  accessBarrier = 0
  /** A subscribed document client orders refusals against its own network list reads. */
  observingAccessRefusals?: () => boolean

  /** In the server's order. */
  readonly conversations = new Map<string, ConversationState>()
  /** The last `GET /chat/grants`. */
  grants: ChatGrantRequest[] = []
  historyGrants: ChatHistoryRequest[] = []
  recoveryVersion: 1 | undefined
  recoveryProbed = false
  /** The list has been read at least once. */
  listed = false
  /** Counts reads, to tell which of two was later. */
  private ticks = 0

  tick(): number {
    this.ticks += 1
    return this.ticks
  }

  /** A refusal from any room retires the whole decrypted list immediately. */
  refuseAccess(started = this.tick()): void {
    if (started < this.accessBarrier) return
    this.acceptedList = this.tick()
    this.accessBarrier = this.acceptedList
    this.listAccessDenied = true
    this.setList([])
    this.onAccessRefused?.()
    this.emit({ type: 'conversations' })
  }

  /** Roster and history endpoints can be the first to report an account age change. */
  async authorizedRead<T>(read: Promise<T>): Promise<T> {
    const started = this.tick()
    try {
      return await read
    } catch (error) {
      if (isChatAgeRefusal(error) && this.observingAccessRefusals?.() !== true)
        this.refuseAccess(started)
      throw error
    }
  }

  private readonly listeners = new Set<ChatEngineListener>()

  /** Takes a fresh chat list; chats no longer in it are forgotten. */
  setList(list: ChatConversation[], refreshGroups = false): void {
    // A background read can still return a list for the signed-in user
    // while this browser is waiting for replacement keys.
    if (this.webDeviceGate != null) {
      this.listAccessDenied = true
      list = []
    }
    const kept = new Map(this.conversations)
    this.conversations.clear()
    for (const summary of list) {
      const previous = kept.get(summary.id)
      // A changed history cutoff invalidates every held page and in-flight read.
      const retained =
        previous?.summary.hiddenBefore === summary.hiddenBefore
          ? previous
          : undefined
      const state = retained ?? newConversationState(summary)
      const old = state.summary
      const rosterChanged =
        old.memberCount !== summary.memberCount ||
        (summary.kind === 'dm' &&
          (old.people.length !== summary.people.length ||
            old.people.some((person, index) => {
              const next = summary.people[index]
              return (
                person.userId !== next.userId ||
                person.shortName !== next.shortName ||
                person.left !== next.left
              )
            })))
      if (
        this.tracksSearch?.() === true &&
        retained != null &&
        retained.envelopes.size > 0 &&
        summary.lastSeq >
          Math.max(
            old.lastSeq,
            state.searchCheckedThrough ?? 0,
            state.newestSeq
          )
      ) {
        state.searchCheckedThrough ??= Math.max(old.lastSeq, state.newestSeq)
        state.searchMessageRevision = (state.searchMessageRevision ?? 0) + 1
        state.searchMessagesPending = true
        state.searchMessageFailure = undefined
      }
      // Relists decode every room again, including rooms with no changes.
      if (old !== summary && JSON.stringify(old) !== JSON.stringify(summary))
        state.summary = summary
      state.summaryTick = this.tick()
      this.conversations.set(summary.id, state)
      if (
        retained != null &&
        (rosterChanged || (refreshGroups && summary.kind !== 'dm'))
      )
        this.refreshRoster?.(state)
    }
    this.listed = true
  }

  state(conversationId: string): ConversationState | undefined {
    return this.conversations.get(conversationId)
  }

  /** Keep cached ciphertext and visibility boundaries when the device changes.
   * Work still opening messages for the retired record holds the old room. */
  resetDeviceHistory(): void {
    for (const [id, state] of this.conversations) {
      this.conversations.set(id, {
        ...state,
        envelopes: new MessageMap(state.envelopes),
        opened: new MessageMap(),
        epochs: new Map(state.epochs),
        searchOnly:
          state.searchOnly == null ? undefined : new Set(state.searchOnly),
        pendingMentions: undefined,
        boxesCursor: '0',
        historyKeys: undefined,
        historyDue: true,
        historyError: false,
        currentKeysMissing: false,
        latestHasServerBox: false,
        epochsSynced: false
      })
    }
  }

  subscribe(listener: ChatEngineListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(event: ChatEngineEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // A screen's listener failing is the screen's problem.
      }
    }
  }
}
