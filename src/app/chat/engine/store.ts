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

export interface ConversationState {
  summary: ChatConversation
  /** Current members, once read. */
  members: ChatMember[] | undefined
  /** Envelopes by `seq`. */
  envelopes: Map<number, ChatMessage>
  /** What each envelope opened to, by message id. */
  opened: Map<string, Opened>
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
  /**
   * The engine's count of doubts when what is held here last came into doubt;
   * 0 once the conversation has been read again since.
   */
  mark: number
  /**
   * The count when a changed block list last cleared this conversation's pins
   * and paging; 0 once its messages and its pins have both been read since.
   */
  halfRead: number
  /**
   * What was read while the block list was in doubt may lack the posts of a
   * person who is not blocked when it settles: those after this `seq`, or any
   * at 0.
   */
  unsure?: number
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
    envelopes: new Map(),
    opened: new Map(),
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
    mark: 0,
    halfRead: 0,
    reads: [],
    readsReady: false,
    typing: new Map()
  }
}

export class ChatMemory {
  blocks: ChatBlock[] = []
  blockedUserIds = new Set<string>()
  blockRevision = 0
  /** The newest doubt about the block list, settled; undefined in a doubt. */
  settled: () => number | undefined = () => 0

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

  private readonly listeners = new Set<ChatEngineListener>()

  /** Takes a fresh chat list; chats no longer in it are forgotten. */
  setList(list: ChatConversation[]): void {
    const kept = new Map(this.conversations)
    this.conversations.clear()
    for (const summary of list) {
      const state = kept.get(summary.id) ?? newConversationState(summary)
      state.summary = summary
      state.summaryTick = this.tick()
      this.conversations.set(summary.id, state)
    }
    this.listed = true
  }

  state(conversationId: string): ConversationState | undefined {
    return this.conversations.get(conversationId)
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
