import type { ChatMessage } from '../../../common/api'
import { HttpError, isChatAgeRefusal } from '../../../common/errors'
import { epochKeyOf, type MentionRank, mergeMentionRanks } from '../keyRecord'
import { ChatEngineError, type EngineContext, isGone } from './context'
import {
  type Opened,
  openEnvelope,
  openEpochKeys,
  pinCurrent,
  takeEpochs
} from './decrypt'
import type { ConversationState, HistoricalWindow } from './store'

/**
 * Reading a chat from the server: its epochs (by `after`), its messages
 * (by `seq`, forward from the newest read, and back a page at a time), its
 * members and its read cursors. What arrives is checked and opened by
 * `decrypt.ts`, and kept in memory (`store.ts`).
 */

/** The same age restriction applies to every history page, including sparse changes. */
async function readMessagePage(
  ctx: EngineContext,
  ...args: Parameters<EngineContext['client']['chatMessages']>
): Promise<ChatMessage[]> {
  return await ctx.memory.authorizedRead(ctx.client.chatMessages(...args))
}

/** Reads the chat list again. */
export async function syncList(
  ctx: Pick<EngineContext, 'client' | 'memory'>,
  refreshGroups = false
): Promise<void> {
  const revision = ctx.memory.blockRevision
  const pending = [...ctx.memory.conversations.values()]
    .filter(state => state.searchMembershipPending === true)
    .map(state => [state, state.memberRevision] as const)
  const request = ctx.memory.tick()
  const fresh =
    ctx.memory.listAccessDenied ||
    pending.length > 0 ||
    ctx.memory.refused.size > 0
  let confirmed = fresh
  const list = await ctx.client
    .chatConversations(fresh)
    .catch(async (error: unknown) => {
      if (
        ctx.memory.listAccessDenied ||
        ctx.memory.refused.size === 0 ||
        !(error instanceof HttpError) ||
        error.code !== 'offline'
      )
        throw error
      // Retain other authorized rooms offline. This fallback can never readmit a room.
      confirmed = false
      return await ctx.client.chatConversations()
    })
    .catch((error: unknown) => {
      if (
        request >= ctx.memory.acceptedList &&
        error instanceof HttpError &&
        (error.code === 'unauthorized' ||
          (error.code === 'forbidden' &&
            ctx.memory.observingAccessRefusals?.() !== true))
      ) {
        // A list already in flight when the refusal arrived cannot readmit the viewer.
        ctx.memory.refuseAccess(request)
      }
      throw error
    })
  if (request < ctx.memory.acceptedList) return
  if (revision !== ctx.memory.blockRevision) {
    await syncList(ctx, refreshGroups)
    return
  }
  for (const [state, memberRevision] of pending) {
    if (confirmed && state.memberRevision === memberRevision)
      state.searchMembershipPending = false
  }
  ctx.memory.acceptedList = request
  if (confirmed || ctx.client.cacheUser == null)
    ctx.memory.accessBarrier = request
  ctx.memory.listAccessDenied = false
  ctx.memory.setList(
    list.filter(chat => {
      const refusal = ctx.memory.refused.get(chat.id)
      if (refusal == null) return true
      if (!confirmed || refusal > request) return false
      ctx.memory.refused.delete(chat.id)
      return true
    }),
    refreshGroups
  )
}

/**
 * The chat's state, reading the list first when the chat is not in it yet
 * (a DM made a moment ago, say). Throws when the person is not in it.
 */
export async function stateOf(
  ctx: EngineContext,
  conversationId: string
): Promise<ConversationState> {
  let state = ctx.memory.state(conversationId)
  if (state == null) {
    await syncList(ctx)
    state = ctx.memory.state(conversationId)
  }
  if (state == null) {
    throw new ChatEngineError('notMember', `Not in chat ${conversationId}`)
  }
  return state
}

/**
 * Reads the epochs after the last one read and this device's boxes, checks
 * them, and opens every key they give. A box for a per-user key generation
 * this device lacks makes it fetch its keys once and try again.
 *
 * A history-capable server also streams this device's historical boxes. That
 * stream runs on its own (`syncHistoryBoxes`): reading or sending in a chat
 * waits for the current epochs only, never for a slow historical delivery.
 * Here it is read only when something may have delivered to it
 * (`historyDue`) or after this device's keys changed; the engine also reads
 * it when an open chat shows locked history.
 */
const epochSyncs: Runs<ConversationState> = new WeakMap()
const historySyncs: Runs<void> = new WeakMap()

export async function syncEpochs(
  ctx: EngineContext,
  conversationId: string
): Promise<ConversationState> {
  return await coalesce(
    epochSyncs,
    ctx,
    conversationId,
    async () => await drainEpochs(ctx, conversationId)
  )
}

/**
 * The chat's historical box stream: the one already running, or a new one
 * from the saved cursor. It opens what it delivers, and the chat's locked
 * messages with it; a failure marks the chat's history and is reported.
 */
export async function syncHistoryBoxes(
  ctx: EngineContext,
  conversationId: string
): Promise<void> {
  await coalesce(historySyncs, ctx, conversationId, async () => {
    try {
      await drainHistoryBoxes(ctx, conversationId)
    } finally {
      if (historyDelivering.get(ctx)?.delete(conversationId) === true)
        ctx.memory.emit({ type: 'conversation', conversationId })
    }
  })
}

/**
 * Chats whose stream has brought this device keys and is still opening them.
 * Only an actual delivery shows `recovering`: a read that finds nothing would
 * otherwise flash it on every visit.
 */
const historyDelivering = new WeakMap<EngineContext, Set<string>>()

/** Whether this device is opening historical keys the chat's stream brought. */
export function historyStreaming(
  ctx: EngineContext,
  conversationId: string
): boolean {
  return historyDelivering.get(ctx)?.has(conversationId) === true
}

/** One chat's read in flight, and whether a caller came while it ran. */
interface Run<T> {
  again: boolean
  done?: Promise<T>
}
type Runs<T> = WeakMap<EngineContext, Map<string, Run<T>>>

/**
 * Runs one read per chat at a time. A call made while a read runs may have a
 * reason that read started too early to see (a grant, a new epoch), so it
 * gets one more read after it, shared with every other such call.
 */
async function coalesce<T>(
  runs: Runs<T>,
  ctx: EngineContext,
  conversationId: string,
  read: () => Promise<T>
): Promise<T> {
  let pending = runs.get(ctx)
  if (pending == null) {
    pending = new Map()
    runs.set(ctx, pending)
  }
  const running = pending.get(conversationId)
  if (running?.done != null) {
    running.again = true
    return await running.done
  }
  const run: Run<T> = { again: false }
  const chats = pending
  chats.set(conversationId, run)
  run.done = (async () => {
    try {
      let result = await read()
      while (run.again) {
        run.again = false
        result = await read()
      }
      return result
    } finally {
      chats.delete(conversationId)
    }
  })()
  return await run.done
}

/** Reads the current epochs, then starts the historical stream when due. */
async function drainEpochs(
  ctx: EngineContext,
  conversationId: string
): Promise<ConversationState> {
  const state = await stateOf(ctx, conversationId)
  // Without `boxesAfter` the server answers every current box at once.
  const answer = await ctx.client.chatEpochs(conversationId, state.epochsAfter)
  await takeEpochs(ctx, conversationId, state, answer.epochs)
  state.latest = answer.latest
  state.needsRotation = answer.needsRotation
  state.noHolder = answer.noHolder
  state.historyRecoveryVersion = answer.historyRecoveryVersion
  state.freshEpochsEnabled = answer.freshEpochsEnabled === true
  ctx.memory.recoveryVersion = answer.historyRecoveryVersion
  ctx.memory.recoveryProbed = true
  // Every read answers anew: a reset identity's old boxes are no longer served.
  state.latestHasServerBox = answer.boxes.some(
    box => box.epoch === answer.latest
  )
  state.epochsAfter = Math.max(
    state.epochsAfter,
    ...answer.epochs.map(epoch => epoch.epoch)
  )
  state.epochsSynced = true
  state.epochsTick = ctx.memory.tick()
  let opened = await openEpochKeys(ctx, conversationId, state, answer.boxes)
  if (opened.needKeys) {
    await ctx.refreshKeys()
    opened = await openEpochKeys(ctx, conversationId, state, answer.boxes)
  }
  // A failed store save throws before this point. A missing PUK must be
  // replayed too; cursor lifetime is this account/server/identity session.
  // Each read answers for itself: one that opens every box clears it.
  state.currentKeysMissing = opened.needKeys
  const keys = keysOf(ctx)
  if (state.historyKeys != null && state.historyKeys !== keys)
    state.historyDue = true
  state.historyKeys = keys
  if (state.historyRecoveryVersion === 1 && state.historyDue) {
    state.historyDue = false
    // The stream reports its own failures.
    const stream = syncHistoryBoxes(ctx, conversationId).catch(() => {})
    ctx.detach?.(stream)
  }
  return state
}

/** This device's identity and per-user key generations: a reset changes them. */
function keysOf(ctx: EngineContext): string {
  const record = ctx.keys.record
  return [record.identity?.id, ...record.puks.map(puk => puk.generation)].join(
    ':'
  )
}

/**
 * Streams this device's historical boxes from the saved cursor. A key it
 * opens unlocks the chat's messages in place.
 */
async function drainHistoryBoxes(
  ctx: EngineContext,
  conversationId: string
): Promise<void> {
  const state = await stateOf(ctx, conversationId)
  state.historyDue = false
  let delivered = false
  let more = false
  const stopped = (): boolean => ctx.live?.() === false
  for (let page = 0; page < 100 && !stopped(); page++) {
    try {
      const answer = await ctx.client.chatEpochs(
        conversationId,
        state.epochsAfter,
        { boxesAfter: state.boxesCursor, boxLimit: 100 }
      )
      // Stopped while it read: nothing more is opened or stored.
      if (stopped()) return
      // The stream restarts at '0' each session and carries the boxes this
      // device already holds: only a key it lacks is a recovery.
      const identity = ctx.keys.record.identity?.id
      if (
        answer.boxes.some(
          box =>
            box.identityId === identity &&
            epochKeyOf(ctx.keys.record, conversationId, box.epoch) == null
        )
      ) {
        let delivering = historyDelivering.get(ctx)
        if (delivering == null) {
          delivering = new Set()
          historyDelivering.set(ctx, delivering)
        }
        if (!delivering.has(conversationId)) {
          delivering.add(conversationId)
          ctx.memory.emit({ type: 'conversation', conversationId })
        }
      }
      await takeEpochs(ctx, conversationId, state, answer.epochs)
      state.epochsAfter = Math.max(
        state.epochsAfter,
        ...answer.epochs.map(epoch => epoch.epoch)
      )
      let opened = await openEpochKeys(ctx, conversationId, state, answer.boxes)
      if (opened.needKeys) {
        await ctx.refreshKeys()
        opened = await openEpochKeys(ctx, conversationId, state, answer.boxes)
      }
      if (opened.needKeys) {
        state.historyError = true
        break
      }
      if (answer.nextBoxesCursor == null)
        throw new Error('Missing box delivery cursor')
      if (
        BigInt(answer.nextBoxesCursor) < BigInt(state.boxesCursor) ||
        (answer.hasMoreBoxes === true &&
          answer.nextBoxesCursor === state.boxesCursor)
      )
        throw new Error('Non-advancing box delivery cursor')
      state.boxesCursor = answer.nextBoxesCursor
      state.historyError = false
      delivered ||= answer.boxes.length > 0
      more = answer.hasMoreBoxes === true
      if (!more) break
      await Promise.resolve()
    } catch (error) {
      // A chat the person has left is purged by the engine, not reported.
      if (isGone(error) || stopped()) return
      state.historyError = true
      ctx.memory.emit({ type: 'error', error })
      break
    }
  }
  if (stopped()) return
  // Bound each drain; the next epochs read continues from the saved cursor.
  if (more) state.historyDue = true
  if (delivered && state.synced && (await openPending(ctx, state)) > 0) {
    ctx.memory.emit({ type: 'conversation', conversationId })
    ctx.memory.emit({ type: 'conversations' })
  }
}

/** Whether this device holds the key of the chat's latest epoch. */
export function holdsLatest(
  ctx: EngineContext,
  state: ConversationState
): boolean {
  return (
    state.latest > 0 &&
    epochKeyOf(ctx.keys.record, state.summary.id, state.latest) != null
  )
}

function cleared(row: ChatMessage): boolean {
  return row.clearedAt != null || row.ciphertext === ''
}

function visible(
  ctx: EngineContext,
  state: ConversationState,
  row: ChatMessage
): boolean {
  return (
    row.conversationId === state.summary.id &&
    row.createdAt >= (state.summary.hiddenBefore ?? '') &&
    (!ctx.memory.blockedUserIds.has(row.senderUserId) ||
      row.kind === 'delete' ||
      row.kind === 'moderatorDelete')
  )
}

function keep(
  ctx: EngineContext,
  state: ConversationState,
  envelopes: ChatMessage[],
  historical = false
): void {
  for (const envelope of envelopes) {
    if (!visible(ctx, state, envelope)) continue
    const old = state.envelopes.get(envelope.seq)
    if (!historical) state.searchOnly?.delete(envelope.seq)
    else if (old == null && envelope.kind === 'post')
      (state.searchOnly ??= new Set()).add(envelope.seq)
    if (old != null && cleared(old) && !cleared(envelope)) continue
    state.envelopes.set(envelope.seq, envelope)
    // A message read again (cleared since) is opened again.
    const opened = state.opened.get(envelope.id)
    if (cleared(envelope) && opened?.status !== 'cleared') {
      state.opened.delete(envelope.id)
    }
  }
}

/** Add held pages without moving the contiguous network pagination window. */
export async function restoreSearchPages(
  ctx: EngineContext,
  state: ConversationState,
  pages: ChatMessage[],
  current: () => boolean,
  identityFailures = new Map<string, unknown>()
): Promise<void> {
  if (!current() || state.summary.hiddenBefore === undefined) return
  const toOpen: ChatMessage[] = []
  // Install deletion metadata and encrypted edits before awaiting a key or an
  // identity. An edit's target is private until its signature and body open.
  for (const row of pages) {
    if (!visible(ctx, state, row)) continue
    const held = state.envelopes.get(row.seq)
    if (held != null && (cleared(held) || held.id !== row.id)) continue
    if (
      cleared(row) ||
      row.kind === 'delete' ||
      row.kind === 'moderatorDelete'
    ) {
      if (held == null && row.kind === 'post')
        (state.searchOnly ??= new Set()).add(row.seq)
      state.envelopes.set(row.seq, row)
      state.opened.set(row.id, { status: 'cleared' })
    } else {
      const opened = state.opened.get(row.id)
      if (opened?.status === 'ok' || opened?.status === 'invalid') continue
      if (row.kind === 'edit' && held == null) state.envelopes.set(row.seq, row)
      toOpen.push(row)
    }
  }
  ctx.memory.emit({ type: 'conversation', conversationId: state.summary.id })
  let failure: Error | undefined
  // The current epoch read covers the whole room. Share its result, including
  // a rejection, until the next pass so other cached rows can still open.
  let epochs: Promise<ConversationState> | undefined
  for (const row of toOpen) {
    if (!current()) return
    const previous = state.envelopes.get(row.seq)
    if (previous != null && cleared(previous)) continue
    if (epochKeyOf(ctx.keys.record, row.conversationId, row.epoch) == null)
      continue
    try {
      if (row.epoch > state.epochsAfter) {
        epochs ??= syncEpochs(ctx, row.conversationId)
        await epochs
      }
      const opened = await openEnvelope(ctx, state, row, identityFailures)
      if (!current()) return
      if (previous !== state.envelopes.get(row.seq)) continue
      if (previous == null && row.kind === 'post')
        (state.searchOnly ??= new Set()).add(row.seq)
      state.envelopes.set(row.seq, row)
      state.opened.set(row.id, opened)
      if (
        ctx.trackGroupMentions === true &&
        state.summary.kind === 'dm' &&
        state.summary.memberCount > 2
      )
        observeMention(ctx, (state.pendingMentions ??= new Map()), row, opened)
    } catch (error) {
      if (isGone(error)) throw error
      failure ??= error instanceof Error ? error : new Error(String(error))
    }
  }
  if ((state.pendingMentions?.size ?? 0) > 0)
    ctx.detach?.(flushMentions(ctx, state))
  if (failure != null) throw failure
}

/**
 * Opens every envelope not yet opened, and those still locked, reading the
 * epochs first when one is under an epoch not read yet.
 */
export async function openPending(
  ctx: EngineContext,
  state: ConversationState
): Promise<number> {
  let newest = 0
  for (const envelope of state.envelopes.values()) {
    newest = Math.max(newest, envelope.epoch)
  }
  if (newest > state.epochsAfter) await syncEpochs(ctx, state.summary.id)
  let changed = 0
  const mentions =
    ctx.trackGroupMentions === true &&
    state.summary.kind === 'dm' &&
    state.summary.memberCount > 2
      ? (state.pendingMentions ??= new Map())
      : undefined
  let complete = false
  try {
    for (const envelope of state.envelopes.values()) {
      let next = state.opened.get(envelope.id)
      if (next == null || next.status === 'locked' || next.status === 'lost') {
        const was = next?.status
        next = await openEnvelope(ctx, state, envelope)
        if (was !== next.status) changed += 1
        if (state.envelopes.get(envelope.seq) !== envelope) continue
        state.opened.set(envelope.id, next)
      }
      if (mentions != null) observeMention(ctx, mentions, envelope, next)
    }
    complete = true
  } finally {
    if (mentions != null && mentions.size > 0) {
      const work = flushMentions(ctx, state).catch((error: unknown) => {
        ctx.memory.emit({ type: 'error', error })
      })
      // If another envelope failed, finish saving earlier verified mentions
      // before the reader reports the error and its caller can leave the chat.
      if (complete && ctx.detach != null) ctx.detach(work)
      else await work
    }
  }
  return changed
}

function observeMention(
  ctx: EngineContext,
  mentions: Map<string, MentionRank>,
  envelope: ChatMessage,
  next: Opened
): void {
  if (
    next.status === 'ok' &&
    next.content.type === 'text' &&
    envelope.senderUserId !== ctx.userId &&
    next.content.mentions.includes(ctx.userId) &&
    (mentions.get(envelope.senderUserId)?.sentAt ?? '') < envelope.createdAt
  ) {
    mentions.set(envelope.senderUserId, {
      id: envelope.id,
      sentAt: envelope.createdAt
    })
  }
}

async function flushMentions(
  ctx: EngineContext,
  state: ConversationState,
  current = () => ctx.memory.state(state.summary.id) === state
): Promise<void> {
  const pending = state.pendingMentions
  if (pending == null || pending.size === 0) return
  if (ctx.client.baseUrl == null) return
  const scope = JSON.stringify([ctx.client.baseUrl, state.summary.id])
  const discardSaved = (): void => {
    const saved = ctx.keys.record.mentionRanks?.[scope]
    for (const [sender, post] of pending) {
      if ((saved?.[sender]?.sentAt ?? '') >= post.sentAt) pending.delete(sender)
    }
  }
  discardSaved()
  if (pending.size === 0) return
  const batch = new Map(pending)
  await ctx.keys.updateMentions(record =>
    current() ? mergeMentionRanks(record, scope, batch) : record
  )
  // A membership check can skip the write. Keep verified ranks for the next scan.
  discardSaved()
}

export function chatHistoryVisibility(
  ctx: EngineContext,
  state: ConversationState
): string {
  return JSON.stringify([
    state.summary.hiddenBefore === undefined
      ? 'unknown'
      : state.summary.hiddenBefore,
    [...ctx.memory.blockedUserIds].sort()
  ])
}

/** Scan the unseen interval, in pages. Only rank metadata survives each page.
 * A change in membership visibility or blocks invalidates the scanned range.
 * When a key arrives, restart at the earliest unreadable post it can open.
 */
export async function syncMentionRanks(
  ctx: EngineContext,
  state: ConversationState,
  history: boolean
): Promise<boolean> {
  const id = state.summary.id
  if (ctx.client.baseUrl == null || state.summary.lastSeq === 0) return false
  const revision = ctx.memory.blockRevision
  const membership = state.memberRevision
  const current = (): boolean =>
    ctx.live?.() !== false &&
    ctx.memory.state(id) === state &&
    ctx.memory.blockRevision === revision &&
    state.memberRevision === membership &&
    state.searchMembershipPending !== true
  if (!current()) return false
  await flushMentions(ctx, state, current)
  const scope = JSON.stringify([ctx.client.baseUrl, id])
  const visibility = chatHistoryVisibility(ctx, state)
  const saved = ctx.keys.record.mentionScans?.[scope]
  const previous = saved?.visibility === visibility ? saved : undefined
  const pending = previous?.locked ?? {}
  const locked: Record<string, number> = {}
  if ((history || state.historyDue) && Object.keys(pending).length > 0) {
    state.historyDue = true
    await syncEpochs(ctx, id)
  }
  let after = previous?.through ?? 0
  for (const [epoch, seq] of Object.entries(pending)) {
    if (epochKeyOf(ctx.keys.record, id, Number(epoch)) != null) {
      after = Math.min(after, seq - 1)
    } else locked[epoch] = seq
  }
  const through = state.summary.lastSeq
  if (after >= through) return false
  while (after < through && current()) {
    const page = await readMessagePage(
      ctx,
      id,
      {
        after,
        before: through + 1,
        limit: ctx.pageSize
      },
      true
    )
    if (!current()) return false
    if (page.some(post => post.epoch > state.epochsAfter))
      await syncEpochs(ctx, id)
    const mentions = (state.pendingMentions ??= new Map())
    try {
      for (const post of page) {
        if (!current()) return false
        if (
          post.kind !== 'post' ||
          post.senderUserId === ctx.userId ||
          ctx.memory.blockedUserIds.has(post.senderUserId)
        )
          continue
        const opened = await openEnvelope(ctx, state, post)
        if (!current()) return false
        if (opened.status === 'locked' || opened.status === 'lost') {
          locked[post.epoch] = Math.min(
            post.seq,
            locked[post.epoch] ?? post.seq
          )
        } else observeMention(ctx, mentions, post, opened)
      }
    } finally {
      // A later identity read can fail after another sender's mention opened.
      // Save earned ranks even then; only a complete scan advances its cursor.
      if (current() && mentions.size > 0) {
        ctx.memory.emit({ type: 'conversations' })
        await flushMentions(ctx, state, current)
      }
    }
    if (page.length < ctx.pageSize) break
    const last = page[page.length - 1].seq
    if (last <= after) throw new Error('Non-advancing mention history page')
    after = last
  }
  if (!current()) return false
  await ctx.keys.updateMentions(record =>
    current()
      ? {
          ...record,
          mentionScans: {
            ...record.mentionScans,
            [scope]: { through, locked, visibility }
          }
        }
      : record
  )
  if (current() && Object.keys(locked).some(epoch => pending[epoch] == null)) {
    state.historyDue = true
    await syncEpochs(ctx, id)
  }
  return true
}

/** Reconcile a change to an unopened chat without fetching the uncached gap
 * between a retained page and the last observed conversation summary. */
export async function syncSparseChanges(
  ctx: EngineContext,
  state: ConversationState,
  after: number,
  through?: number,
  authorized: () => boolean = () => true
): Promise<number> {
  const id = state.summary.id
  const policy = ctx.memory.blockRevision
  const membership = state.memberRevision
  const current = (): boolean =>
    authorized() &&
    ctx.live?.() !== false &&
    ctx.memory.state(id) === state &&
    ctx.memory.blockRevision === policy &&
    state.memberRevision === membership &&
    state.searchMembershipPending !== true
  const end = through ?? Infinity
  while (after < end && current()) {
    const query = {
      after,
      before: through == null ? undefined : through + 1,
      limit: ctx.pageSize
    }
    const page =
      ctx.client.readChatHistoryChanges != null
        ? await ctx.memory.authorizedRead(
            ctx.client.readChatHistoryChanges(
              id,
              query,
              chatHistoryVisibility(ctx, state)
            )
          )
        : await readMessagePage(ctx, id, query, true)
    // A confirmation may supply authoritative edits and removals without
    // adding new originals outside the pages already saved for this viewer.
    await restoreSearchPages(
      ctx,
      state,
      page.filter(
        row =>
          row.kind === 'edit' ||
          row.kind === 'delete' ||
          row.kind === 'moderatorDelete' ||
          (row.kind === 'post' && cleared(row)) ||
          state.envelopes.has(row.seq)
      ),
      current
    )
    const next = page.at(-1)?.seq ?? after
    if (page.length < ctx.pageSize) return Math.max(after, next)
    if (next <= after) throw new Error('Non-advancing chat history page')
    after = next
  }
  return after
}

/**
 * Reads the chat's messages: the latest page on the first look, then
 * every message after the newest read, a page at a time. Answers how many
 * arrived.
 */
export async function syncMessages(
  ctx: EngineContext,
  conversationId: string,
  through?: number,
  fresh = false
): Promise<number> {
  const state = await stateOf(ctx, conversationId)
  const fromServer = fresh || state.searchMessagesPending === true
  let arrived = 0
  const revision = ctx.memory.blockRevision
  if (!state.synced) {
    const page = await readMessagePage(
      ctx,
      conversationId,
      {
        before:
          (through ?? Math.max(state.summary.lastSeq, state.newestSeq)) + 1,
        limit: ctx.pageSize
      },
      fromServer
    )
    if (revision !== ctx.memory.blockRevision)
      return await syncMessages(ctx, conversationId, through, fromServer)
    keep(ctx, state, page)
    arrived += page.length
    state.hasEarlier = page.length === ctx.pageSize && page[0].seq > 1
    state.oldestSeq = page[0]?.seq
    state.newestSeq = page[page.length - 1]?.seq ?? 0
    while (
      state.blockHistoryFloor != null &&
      state.oldestSeq != null &&
      state.oldestSeq > state.blockHistoryFloor &&
      state.hasEarlier
    ) {
      const older = await readMessagePage(
        ctx,
        conversationId,
        {
          before: state.oldestSeq,
          limit: ctx.pageSize
        },
        fromServer
      )
      if (revision !== ctx.memory.blockRevision)
        return await syncMessages(ctx, conversationId, through, fromServer)
      keep(ctx, state, older)
      arrived += older.length
      if (older.length > 0) state.oldestSeq = older[0].seq
      state.hasEarlier = older.length === ctx.pageSize && older[0].seq > 1
    }
    state.synced = true
  }
  for (;;) {
    const page = await readMessagePage(
      ctx,
      conversationId,
      {
        after: state.newestSeq,
        before: through == null ? undefined : through + 1,
        limit: ctx.pageSize
      },
      fromServer
    )
    if (revision !== ctx.memory.blockRevision)
      return await syncMessages(ctx, conversationId, through, fromServer)
    keep(ctx, state, page)
    arrived += page.length
    if (page.length > 0) {
      state.newestSeq = page[page.length - 1].seq
      state.oldestSeq ??= page[0].seq
    }
    if (
      page.length < ctx.pageSize ||
      (through != null && state.newestSeq >= through)
    )
      break
  }
  await openPending(ctx, state)
  return arrived
}

/** Reads one page of older messages. Answers how many arrived. */
export async function loadEarlier(
  ctx: EngineContext,
  conversationId: string,
  window?: HistoricalWindow
): Promise<number> {
  const state = await stateOf(ctx, conversationId)
  if (window == null && !state.synced)
    return await syncMessages(ctx, conversationId)
  const before = window?.first ?? state.oldestSeq
  if (!(window?.hasEarlier ?? state.hasEarlier) || before == null) return 0
  const revision = ctx.memory.blockRevision
  const page = await readMessagePage(ctx, conversationId, {
    before,
    limit: ctx.pageSize
  })
  if (revision !== ctx.memory.blockRevision)
    return await syncMessages(ctx, conversationId)
  // A navigation that completed while the request was in flight owns its window.
  if (window != null && state.searchLanding?.window !== window) return 0
  keep(ctx, state, page, window != null)
  const hasEarlier = page.length === ctx.pageSize && page[0].seq > 1
  if (window == null) {
    if (page.length > 0) state.oldestSeq = page[0].seq
    state.hasEarlier = hasEarlier
  } else {
    window.first = page[0]?.seq ?? window.first
    window.hasEarlier = hasEarlier
  }
  await openPending(ctx, state)
  return page.length
}

/** Reads the members, and pins each one's current identity key. */
export async function syncMembers(
  ctx: EngineContext,
  conversationId: string
): Promise<ConversationState> {
  let state = await stateOf(ctx, conversationId)
  for (;;) {
    const revision = state.memberRevision
    const current = (): boolean =>
      revision === state.memberRevision &&
      ctx.memory.state(conversationId) === state
    try {
      const members = await ctx.memory.authorizedRead(
        ctx.client.chatMembers(conversationId)
      )
      if (current()) {
        for (const member of members) {
          if (member.identityKey != null)
            await pinCurrent(ctx, member.userId, member.identityKey)
        }
        if (current()) {
          state.members = members
          return state
        }
      }
    } catch (error) {
      if (current() || isChatAgeRefusal(error)) throw error
    }
    // Never report success with a retired or missing roster to epoch rotation.
    const next = ctx.memory.state(conversationId)
    if (next == null)
      throw new ChatEngineError('notMember', `Not in chat ${conversationId}`)
    state = next
  }
}

/** Reads every member's read cursor. */
export async function syncReads(
  ctx: EngineContext,
  conversationId: string
): Promise<void> {
  const state = await stateOf(ctx, conversationId)
  state.reads = await ctx.client.chatReads(conversationId)
  state.readsReady = true
}
