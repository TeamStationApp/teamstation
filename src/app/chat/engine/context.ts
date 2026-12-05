import type { ChatMessage, TeamStationClient } from '../../../common/api'
import { HttpError } from '../../../common/errors'
import type { ChatKeyRecord, ChatKeyStore, MentionMetadata } from '../keyRecord'
import type { IdentityCache } from './decrypt'
import { type ChatKeysClient, StaleChatSetupError } from './links'
import type { ChatMemory } from './store'

/**
 * What every part of the engine shares: the API, who is signed in, the
 * device's key record, the identities fetched so far, and what the session
 * holds in memory.
 */

/** Every API call the engine makes. */
export type ChatEngineClient = ChatKeysClient & {
  readonly cacheUser?: string
  onChatAccessRefused?: (userId: string, listener: () => void) => () => void
  cachedChatPageRevision?: (
    userId: string,
    conversationId: string
  ) => number | undefined
  noteChatAccessRefused?: (userId: string, conversationId: string) => void
  readChatHistoryChanges?: (
    conversationId: string,
    page: { after?: number; before?: number; limit?: number },
    visibility?: string
  ) => Promise<ChatMessage[]>
  cachedChatMessages?: (
    userId: string,
    conversationId: string,
    observed?: (through: number) => void,
    visibility?: string
  ) => Promise<ChatMessage[]>
} & Partial<
    Pick<TeamStationClient, 'baseUrl' | 'token' | 'chatBlocks' | 'setChatBlock'>
  > &
  Pick<
    TeamStationClient,
    | 'chatConversations'
    | 'chatMembers'
    | 'chatReads'
    | 'chatLog'
    | 'chatUserKeys'
    | 'chatIdentity'
    | 'chatEpochs'
    | 'postChatEpoch'
    | 'chatHistoryGrants'
    | 'postChatHistoryGrants'
    | 'chatGrants'
    | 'postChatGrants'
    | 'postChatMessage'
    | 'chatMessages'
    | 'markChatRead'
    | 'createChatAttachment'
    | 'putChatAttachmentPart'
    | 'completeChatAttachment'
    | 'chatAttachment'
    | 'reportChatMessage'
    | 'updateChatPreferences'
    | 'chatPins'
    | 'pinChatMessage'
  >

/** A committed post may have lost its response. Retry exactly its signed bytes. */
export class UnconfirmedChatPost extends HttpError {
  constructor(
    error: HttpError,
    readonly retry: () => Promise<unknown>
  ) {
    super(error.code, error.message, error.details)
  }
}

export function uncertainDelivery(error: unknown): error is HttpError {
  return (
    error instanceof HttpError &&
    (error.code === 'offline' || error.code === 'internal')
  )
}

export type ChatEngineErrorCode =
  /** The device holds no key for the chat's latest epoch. */
  | 'locked'
  | 'repairRequired'
  | 'freshStartsDisabled'
  /** The chat's membership record failed to verify on this device. */
  | 'unverified'
  /** The server's box set names someone the verified record does not. */
  | 'unverifiedMember'
  /** A member's published keys do not check out. */
  | 'badKeys'
  /** The chat is closed, or the person may only read it. */
  | 'readOnly'
  /** The device is not linked yet (`start()` did not reach `ready`). */
  | 'notReady'
  /** No such message here, or not one this action applies to. */
  | 'target'
  /** The person is not in this chat (any more). */
  | 'notMember'
  /** The list must confirm this chat's membership before the reader can show it. */
  | 'membershipPending'
  /** The attachment could not be fetched or opened. */
  | 'attachment'

/** A refusal by the engine itself, before or instead of the server's. */
export class ChatEngineError extends Error {
  constructor(
    readonly code: ChatEngineErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'ChatEngineError'
  }
}

/** Whether a refusal says the person is no longer in the chat. */
export const isGone = (error: unknown): boolean =>
  (error instanceof HttpError && error.code === 'notFound') ||
  (error instanceof ChatEngineError && error.code === 'notMember')

/**
 * The device's key record, written through to its store. Every change goes
 * through `update`, one at a time, so two parts of the engine never write
 * over each other. Once `live` says the engine has stopped or its user
 * has lost the store, a change is refused rather than saved: the store may
 * be wiped, or hold the next user's record.
 */
export class KeyHolder {
  private queue: Promise<unknown> = Promise.resolve()
  private mentionQueue: Promise<unknown> = Promise.resolve()

  /** A rank update can finish while a cryptographic key write is saving. */
  private install(next: ChatKeyRecord, before: ChatKeyRecord): ChatKeyRecord {
    const current = this.current
    this.current =
      current !== before &&
      next.userId === current.userId &&
      next.deviceId === current.deviceId
        ? {
            ...next,
            mentionRanks: current.mentionRanks,
            mentionScans: current.mentionScans
          }
        : next
    this.changed?.(this.current, current)
    return this.current
  }

  constructor(
    private readonly store: ChatKeyStore,
    private current: ChatKeyRecord,
    private readonly live: () => boolean = () => true,
    /** Told of each record saved or taken, once it is the current one. */
    private readonly changed?: (
      record: ChatKeyRecord,
      previous: ChatKeyRecord
    ) => void
  ) {}

  get record(): ChatKeyRecord {
    return this.current
  }

  /** Applies `change` to the latest record and saves it, if it changed. */
  async update(
    change: (record: ChatKeyRecord) => ChatKeyRecord
  ): Promise<ChatKeyRecord> {
    const owner = this.current
    const run = this.queue.then(async () => {
      const before = this.current
      // A queued write may contain keys opened by the previous device.
      if (!sameKeyOwner(owner, before)) throw new StaleChatSetupError()
      const next = change(before)
      if (next === this.current) return next
      if (!this.live()) throw new StaleChatSetupError()
      await this.store.save(next)
      return this.install(next, before)
    })
    this.queue = run.catch(() => undefined)
    return await run
  }

  /** A browser writes these observations independently of its key snapshot. */
  async updateMentions(
    change: (record: MentionMetadata) => MentionMetadata
  ): Promise<void> {
    const save = this.store.updateMentions
    if (save == null) {
      await this.update(record => {
        const next = change(record)
        return next === record ? record : { ...record, ...next }
      })
      return
    }
    const run = this.mentionQueue.then(async () => {
      if (!this.live()) throw new StaleChatSetupError()
      const owner = this.current
      const sameDevice = (): boolean =>
        this.live() &&
        owner.userId === this.current.userId &&
        owner.deviceId === this.current.deviceId
      const next = await save(owner, latest =>
        sameDevice() ? change(latest) : latest
      )
      if (sameDevice()) {
        const previous = this.current
        this.current = { ...this.current, ...next }
        this.changed?.(this.current, previous)
      }
    })
    this.mentionQueue = run.catch(() => undefined)
    await run
  }

  /** Takes a record somebody else saved (enrolment, a PUK sync). */
  async replace(load: () => Promise<ChatKeyRecord>): Promise<ChatKeyRecord> {
    const run = this.queue.then(async () => {
      const before = this.current
      return this.install(await load(), before)
    })
    this.queue = run.catch(() => undefined)
    return await run
  }
}

export function sameKeyOwner(a: ChatKeyRecord, b: ChatKeyRecord): boolean {
  return (
    a.userId === b.userId &&
    a.deviceId === b.deviceId &&
    a.identity?.id === b.identity?.id
  )
}

export interface EngineContext {
  client: ChatEngineClient
  /** The signed-in user. */
  userId: string
  memory: ChatMemory
  keys: KeyHolder
  identities: IdentityCache
  /** How many messages one request asks for. */
  pageSize: number
  /** Opens per-user key generations this device lacks (a PUK sync). */
  refreshKeys: () => Promise<void>
  /** Keeps work nobody awaits (the historical stream) where `idle()` sees it. */
  detach?: (work: Promise<unknown>) => void
  /** False once the engine stopped: detached work ends at its next step. */
  live?: () => boolean
  trackGroupMentions?: boolean
  /** Recheck waiting mention pages after an epoch key becomes available. */
  epochKeysOpened?: (conversationId: string) => void
  /** Newly read epochs may change which approvals this device can grant. */
  approvalsMayChange?: () => void
}
