import { HttpError } from '../../common/errors'
import { lstrings } from '../locales/strings'
import {
  type ChatAttentionSession,
  newAttentionSession
} from './chatAttentionModel'
import { type ChatFileDigest, chatFileDigest } from './chatFileDigest'
import type { PickedFile, StagedFile } from './chatFileTypes'
import {
  mentionIds,
  type MentionToken,
  sameMentionTokens
} from './chatMentionsModel'
import type { MessageView } from './engine/apply'
import { ChatPostStands, UnconfirmedChatPost } from './engine/context'
import type { ConversationView, MemberView } from './engine/engine'

export const CHAT_WIDE_WIDTH = 960
export interface ChatDraft {
  text: string
  mentionTokens?: MentionToken[]
  picked: StagedFile[]
  replyTo?: MessageView
  editing?: MessageView
  scrollOffset: number
  /** Distinguishes a saved top-of-history position from a new conversation. */
  hasScrollPosition?: boolean
  /** Preserve automatic following only when the saved view was at its end. */
  followNewest?: boolean
  /**
   * Opaque row and its viewport position survive content re-folding on reopen.
   * `readableTop` is the overlays' clearance it was saved under, so floating
   * chrome measured again on reopen is not mistaken for newly covering it.
   */
  scrollAnchor?: {
    id: string
    relativeY: number
    bodyInset?: number
    readableTop?: number
  }
}
export interface ChatWorkspaceState {
  drafts: Map<string, ChatDraft>
  listOffset: number
  listAnchor?: { id: string; relativeY: number }
  selectedId?: string
}
export function newChatWorkspaceState(): ChatWorkspaceState {
  return { drafts: new Map(), listOffset: 0 }
}
export function emptyChatDraft(): ChatDraft {
  return { text: '', picked: [], scrollOffset: 0 }
}

type DraftField = 'text' | 'replyTo' | 'editing' | 'picked' | 'mentionTokens'
const samePickedFiles = (
  before: readonly PickedFile[],
  after: readonly PickedFile[]
): boolean =>
  before.length === after.length &&
  before.every((file, index) => file === after[index])
let nextDraftOwner = 0
let preparations = 0

/**
 * The next pick's number, for the ids of the files it stages. Never reset:
 * a draft outlives the screen that staged its files.
 */
export function nextPreparation(): number {
  return preparations++
}

/** A pick's files, each with an id of its own (`StagedFile`). */
export function stageFiles(
  preparation: number,
  files: readonly PickedFile[]
): StagedFile[] {
  return files.map((file, index) => ({
    ...file,
    stagedId: `${preparation}:${index}`
  }))
}
export interface ChatSubmission {
  retry?: () => Promise<unknown>
  /**
   * The id of a post of this draft whose end nobody heard: it may be stored.
   * Whatever the draft says next takes its place, and is never posted beside
   * it.
   */
  postId?: string
  /** The draft was a newer one by then, typed as it was sent: a post apart. */
  newer?: boolean
  /** Send met that post, which stands as it was: this draft is not posted. */
  stands?: boolean
  /** The link card was dismissed once that post had been signed with it. */
  cardless?: boolean
  readonly draft: ChatDraft
  readonly revisions: Record<DraftField, number>
}

/** A file of such a post, without its bytes: one may never be heard of. */
interface UnheardFile {
  fileName: string
  size: number
  digest: ChatFileDigest
}

/** A post whose end nobody heard, and what one Send of it said. */
interface UnheardPost {
  postId: string
  cardless?: boolean
  text: string
  mentionTokens?: MentionToken[]
  replyTo?: string
  files: UnheardFile[]
}

/** The draft once what it said has been posted. */
const sentDraft = (draft: ChatDraft): ChatDraft => ({
  ...draft,
  text: '',
  ...(draft.mentionTokens == null ? {} : { mentionTokens: [] }),
  replyTo: undefined,
  editing: undefined,
  picked: []
})
const sameDraft = (one: ChatDraft, other: ChatDraft): boolean =>
  one.text === other.text &&
  sameMentionTokens(one.mentionTokens, other.mentionTokens) &&
  one.replyTo?.id === other.replyTo?.id &&
  one.editing?.id === other.editing?.id &&
  samePickedFiles(one.picked, other.picked)
const looksAs = (file: PickedFile, one: UnheardFile): boolean =>
  file.fileName === one.fileName && file.bytes.length === one.size
/** The same file may be picked again, and a corrected one look just as it. */
const sameFile = (file: PickedFile, one: UnheardFile): boolean =>
  looksAs(file, one) &&
  (chatFileDigest(file.bytes) === one.digest ||
    (one.digest.value() != null &&
      chatFileDigest(file.bytes).value() === one.digest.value()))
/** Other files that look the same: nothing in a message tells them apart. */
const onlyLooksAs = (draft: ChatDraft, one: UnheardPost): boolean =>
  draft.picked.length === one.files.length &&
  draft.picked.every((file, index) => looksAs(file, one.files[index])) &&
  !draft.picked.every((file, index) => sameFile(file, one.files[index]))
/**
 * A message carries no space at its ends, and a keyboard adds one. No mention
 * yet is the same as none any more.
 */
const wasSentAs = (draft: ChatDraft, one: UnheardPost): boolean =>
  draft.editing == null &&
  draft.text.trim() === one.text.trim() &&
  sameMentionTokens(draft.mentionTokens ?? [], one.mentionTokens ?? []) &&
  draft.replyTo?.id === one.replyTo &&
  draft.picked.length === one.files.length &&
  draft.picked.every((file, index) => sameFile(file, one.files[index]))
/** Also whom they mention, among the members where those are known. */
function sameWords(
  draft: ChatDraft,
  message: MessageView,
  members: ReadonlyArray<Pick<MemberView, 'userId'>> = []
): boolean {
  if (draft.text.trim() !== message.body) return false
  const mentions = mentionIds(draft.text, draft.mentionTokens, members)
  return members.every(
    ({ userId }) =>
      mentions.includes(userId) === message.mentions.includes(userId)
  )
}
/** What an edit cannot change: the reply and the files. */
const sameRest = (draft: ChatDraft, message: MessageView): boolean =>
  draft.replyTo?.id === message.quote?.id &&
  draft.picked.length === message.attachments.length &&
  draft.picked.every(
    (file, index) =>
      file.fileName === message.attachments[index].fileName &&
      file.bytes.length === message.attachments[index].size
  )

type SubmissionPhase = 'sending' | 'findingEdit' | 'savingEdit'

/** Owns requests across keyed screen/route lifetimes, only within one session. */
export class ChatDraftOwner {
  readonly key = nextDraftOwner++
  private live = true
  private readonly attentionSessions = new Map<string, ChatAttentionSession>()

  attention(id: string): ChatAttentionSession | undefined {
    return this.attentionSessions.get(id)
  }

  beginAttention(
    id: string,
    opened: ConversationView
  ): ChatAttentionSession | undefined {
    if (!this.live) return undefined
    const existing = this.attention(id)
    if (existing != null) return existing
    const session = newAttentionSession(opened)
    if (session != null) this.attentionSessions.set(id, session)
    return session
  }

  forgetAttention(id: string): void {
    this.attentionSessions.delete(id)
  }

  private readonly revisions = new Map<string, Record<DraftField, number>>()
  private readonly pending = new Map<
    string,
    {
      token: ChatSubmission
      phase: SubmissionPhase
      /** Its card was dismissed in flight: a failure keeps no signed retry. */
      dismissed?: boolean
    }
  >()

  /** The last Send, where its end was not heard. */
  private readonly uncertain = new Map<string, ChatSubmission>()
  /**
   * Every post whose end nobody heard, once for each draft sent as it, the
   * last one last. One leaves as it is heard of or read into the chat, so
   * that the same words sent again after that are a new message.
   */
  private readonly unheard = new Map<string, UnheardPost[]>()
  private readonly failures = new Map<string, string>()
  private readonly ordinary = new Map<
    string,
    {
      draft: ChatDraft
      /** Its post whose end nobody heard. */
      lost?: ChatSubmission
      failure?: string
      /** The post whose edit has its words: they end with it, once saved. */
      edited?: string
    }
  >()

  private readonly readers = new Map<string, () => ChatDraft>()
  private readonly listeners = new Map<string, Set<() => void>>()

  constructor(private readonly state: ChatWorkspaceState) {}

  draft(id: string): ChatDraft {
    return this.state.drafts.get(id) ?? emptyChatDraft()
  }

  write(id: string, next: ChatDraft): void {
    if (!this.live) return
    const before = this.draft(id)
    const revisions = this.revisions.get(id) ?? {
      text: 0,
      mentionTokens: 0,
      replyTo: 0,
      editing: 0,
      picked: 0
    }
    if (before.text !== next.text) revisions.text += 1
    if (!sameMentionTokens(before.mentionTokens, next.mentionTokens))
      revisions.mentionTokens += 1
    if (before.replyTo?.id !== next.replyTo?.id) revisions.replyTo += 1
    if (before.editing?.id !== next.editing?.id) revisions.editing += 1
    if (!samePickedFiles(before.picked, next.picked)) {
      revisions.picked += 1
      // Send will ask whether it is the same file: known by then.
      const sent = (this.unheard.get(id) ?? []).flatMap(one => one.files)
      for (const file of next.picked)
        if (sent.some(one => looksAs(file, one))) chatFileDigest(file.bytes)
    }
    this.revisions.set(id, revisions)
    this.state.drafts.set(id, next)
  }

  attach(id: string, read: () => ChatDraft, changed: () => void): () => void {
    this.readers.set(id, read)
    const listeners = this.listeners.get(id) ?? new Set()
    listeners.add(changed)
    this.listeners.set(id, listeners)
    return () => {
      if (this.readers.get(id) === read) this.readers.delete(id)
      listeners.delete(changed)
      if (listeners.size === 0) this.listeners.delete(id)
    }
  }

  isSending(id: string): boolean {
    return this.pending.has(id)
  }

  submissionPhase(id: string): SubmissionPhase | undefined {
    return this.pending.get(id)?.phase
  }

  ownsSubmission(id: string, token: ChatSubmission): boolean {
    return this.pending.get(id)?.token === token
  }

  dispatchEdit(id: string, token: ChatSubmission): boolean {
    const pending = this.pending.get(id)
    if (pending?.token !== token || pending.phase !== 'findingEdit')
      return false
    pending.phase = 'savingEdit'
    this.changed(id)
    return true
  }

  failed(id: string): boolean {
    return this.failures.has(id)
  }

  failure(id: string): string | undefined {
    return this.failures.get(id)
  }

  startEdit(id: string, message: MessageView): boolean {
    if (!this.live || this.pending.has(id)) return false
    this.pull(id)
    const draft = this.draft(id)
    if (draft.editing?.id === message.id) return false
    if (draft.editing == null) {
      const retry = this.uncertain.get(id)
      const revisions = this.revisions.get(id)!
      const unchanged =
        retry != null &&
        (Object.keys(revisions) as DraftField[]).every(
          field => revisions[field] === retry.revisions[field]
        )
      this.ordinary.set(id, {
        draft,
        lost:
          retry == null
            ? undefined
            : { ...retry, retry: unchanged ? retry.retry : undefined },
        failure: this.failures.get(id)
      })
    }
    this.uncertain.delete(id)
    this.failures.delete(id)
    this.write(id, {
      ...draft,
      text: message.body,
      editing: message,
      replyTo: undefined,
      mentionTokens: undefined,
      picked: []
    })
    this.changed(id)
    return true
  }

  cancelEdit(id: string): boolean {
    if (!this.live || this.submissionPhase(id) === 'savingEdit') return false
    this.pull(id)
    const current = this.draft(id)
    if (current.editing == null) return false
    this.pending.delete(id)
    this.restoreOrdinary(id, current)
    this.changed(id)
    return true
  }

  private restoreOrdinary(id: string, current: ChatDraft): void {
    const parked = this.ordinary.get(id)
    this.ordinary.delete(id)
    const draft = parked?.draft ?? emptyChatDraft()
    const restored: ChatDraft = {
      ...current,
      editing: undefined,
      text: draft.text,
      picked: draft.picked,
      replyTo: draft.replyTo,
      mentionTokens: draft.mentionTokens
    }
    if (draft.mentionTokens == null) delete restored.mentionTokens
    this.write(id, restored)
    this.uncertain.delete(id)
    const lost = parked?.lost
    if (lost?.retry != null || lost?.postId != null)
      this.uncertain.set(id, {
        ...lost,
        revisions: { ...this.revisions.get(id)! }
      })
    if (parked?.failure != null) this.failures.set(id, parked.failure)
    else this.failures.delete(id)
  }

  begin(id: string): ChatSubmission | undefined {
    if (!this.live || this.pending.has(id)) return undefined
    this.pull(id)
    const token: ChatSubmission = {
      draft: {
        ...this.draft(id),
        picked: [...this.draft(id).picked],
        ...(this.draft(id).mentionTokens == null
          ? {}
          : {
              mentionTokens: this.draft(id).mentionTokens!.map(token => ({
                ...token
              }))
            })
      },
      revisions: {
        ...(this.revisions.get(id) ?? {
          text: 0,
          mentionTokens: 0,
          replyTo: 0,
          editing: 0,
          picked: 0
        })
      }
    }
    const previous = this.uncertain.get(id)
    if (
      previous != null &&
      (Object.keys(token.revisions) as DraftField[]).every(
        field => previous.revisions[field] === token.revisions[field]
      )
    )
      token.retry = previous.retry
    const own = this.ownPost(id, token.draft, previous)
    token.postId = own?.postId
    token.cardless = own?.cardless
    this.uncertain.delete(id)
    this.pending.set(id, {
      token,
      phase: token.draft.editing == null ? 'sending' : 'findingEdit'
    })
    this.failures.delete(id)
    this.changed(id)
    return token
  }

  /**
   * The unheard post that `draft` was sent as before, however many others have
   * been sent since; else the last one, whose place it takes. A draft that was
   * newer than the last one is a post apart, and so is one with a file that
   * only looks as one sent in that place: the chat could not say which it has.
   */
  private ownPost(
    id: string,
    draft: ChatDraft,
    last: ChatSubmission | undefined
  ): Pick<ChatSubmission, 'postId' | 'cardless'> | undefined {
    const sent = this.unheard.get(id) ?? []
    const before = sent.findLast(one => wasSentAs(draft, one))
    if (before != null) return before
    return last?.newer === true ||
      sent.some(one => one.postId === last?.postId && onlyLooksAs(draft, one))
      ? undefined
      : last
  }

  private remember(id: string, token: ChatSubmission, was?: string): void {
    const { draft, postId, cardless } = token
    if (postId == null) return
    const before = (this.unheard.get(id) ?? [])
      // One posted in place of a deleted one goes by its own id from here.
      .map(one => (one.postId === was ? { ...one, postId } : one))
      .filter(one => one.postId !== postId || !wasSentAs(draft, one))
    this.unheard.set(id, [
      ...before,
      {
        postId,
        cardless,
        text: draft.text,
        mentionTokens: draft.mentionTokens,
        replyTo: draft.replyTo?.id,
        files: draft.picked.map(({ fileName, bytes }) => ({
          fileName,
          size: bytes.length,
          digest: chatFileDigest(bytes)
        }))
      }
    ])
  }

  private forget(id: string, heard: (postId: string) => boolean): void {
    const left = this.unheard.get(id)?.filter(({ postId }) => !heard(postId))
    if (left == null || left.length === 0) this.unheard.delete(id)
    else this.unheard.set(id, left)
  }

  finish(
    id: string,
    token: ChatSubmission,
    success: boolean,
    error?: unknown
  ): ChatDraft | undefined {
    if (!this.live || !this.ownsSubmission(id, token)) return undefined
    this.pull(id)
    const current = this.draft(id)
    const revisions = this.revisions.get(id)!
    const dismissed = this.pending.get(id)?.dismissed === true
    const same = sameDraft(current, token.draft)
    const unchanged =
      same &&
      revisions.text === token.revisions.text &&
      revisions.mentionTokens === token.revisions.mentionTokens &&
      revisions.replyTo === token.revisions.replyTo &&
      revisions.editing === token.revisions.editing &&
      revisions.picked === token.revisions.picked
    if (success) {
      this.forget(id, postId => postId === token.postId)
      const { editing } = token.draft
      const parked = this.ordinary.get(id)
      // The chat has its words now, whatever was typed as they were saved.
      if (editing != null && parked?.edited === editing.id) {
        parked.draft = sentDraft(parked.draft)
        parked.failure = undefined
      }
      // A newer draft owns its whole context, including unchanged reply/files.
      if (unchanged && editing != null) this.restoreOrdinary(id, current)
      else if (unchanged) this.write(id, sentDraft(current))
    } else if (token.draft.editing?.id === current.editing?.id) {
      token.newer = !same
      if (dismissed) token.cardless = true
      const was = token.postId
      // A signed retry would resend a card dismissed while it was posting.
      if (error instanceof UnconfirmedChatPost) {
        token.retry = dismissed ? undefined : error.retry
        if (token.draft.editing == null)
          token.postId = error.messageId ?? token.postId
        if (token.retry != null || token.postId != null)
          this.uncertain.set(id, token)
      } else if (token.postId != null) {
        // This one was refused. The post before it may be stored still.
        token.retry = undefined
        token.stands = error instanceof ChatPostStands
        this.uncertain.set(id, token)
      } else if (
        !dismissed &&
        token.retry != null &&
        this.submissionPhase(id) === 'findingEdit'
      ) {
        // Looking up the original failed before the signed retry was used.
        this.uncertain.set(id, token)
      }
      this.remember(id, token, was)
      const recipientBlocked =
        error instanceof HttpError &&
        error.code === 'forbidden' &&
        typeof error.details === 'object' &&
        error.details != null &&
        'reason' in error.details &&
        error.details.reason === 'recipientBlocked'
      this.failures.set(
        id,
        recipientBlocked
          ? lstrings.chat_send_blocked
          : lstrings.chat_send_failed
      )
    }
    this.pending.delete(id)
    this.changed(id)
    return this.draft(id)
  }

  discardRetry(id: string): void {
    // A post already on its way keeps clearing the draft if it succeeds.
    const pending = this.pending.get(id)
    if (pending != null) pending.dismissed = true
    const uncertain = this.uncertain.get(id)
    const postId = this.ownPost(id, this.draft(id), uncertain)?.postId
    for (const one of this.unheard.get(id) ?? [])
      if (one.postId === postId) one.cardless = true
    if (uncertain?.postId != null) {
      uncertain.retry = undefined
      uncertain.cardless = true
    } else this.uncertain.delete(id)
  }

  /**
   * Finishes a post whose end nobody heard, once it is among the chat's
   * messages: the draft it came from is `sent`. Words changed since are an
   * edit of it from here (`edits`), in the open, for the person to save or to
   * cancel and keep as a draft. One with other files or another reply is a
   * message of its own (`apart`), and so is a newer draft. The failure of a
   * later Send, for what that post does not say, stays: nothing came of it.
   */
  arrived(
    id: string,
    messages: readonly MessageView[],
    members?: readonly MemberView[]
  ): 'sent' | 'edits' | 'apart' | undefined {
    if (!this.live || this.pending.has(id)) return undefined
    const parked = this.ordinary.get(id)
    const last = parked == null ? this.uncertain.get(id) : parked.lost
    if (last == null && !this.unheard.has(id)) return undefined
    // One that is not open yet may say what the draft does.
    const read = (postId: string | undefined): MessageView | undefined =>
      messages.find(
        message =>
          postId != null && message.id === postId && message.status !== 'locked'
      )
    this.pull(id)
    const draft = parked?.draft ?? this.draft(id)
    const own = this.ownPost(id, draft, last)
    const mine = read(own?.postId)
    const message = mine ?? read(last?.postId)
    const posted = (this.unheard.get(id) ?? []).filter(
      one => one.postId === message?.id
    )
    const fits = (one: ChatDraft): boolean =>
      message?.status === 'ok' &&
      sameRest(one, message) &&
      !posted.some(other => onlyLooksAs(one, other))
    const says = (one: ChatDraft): boolean =>
      message != null && fits(one) && sameWords(one, message, members)
    // Sent again without its card, and met by the post that has it.
    const dropsCard =
      message != null &&
      message.id === last?.postId &&
      last.stands === true &&
      last.cardless === true &&
      message.preview != null
    // Behind another edit, changed words wait for their turn, and keep its id.
    const waits = parked != null && mine != null && (!says(draft) || dropsCard)
    this.forget(
      id,
      postId => !(waits && postId === mine.id) && read(postId) != null
    )
    if (message == null || waits) return undefined
    // What the last Send came to is known: nothing, or this message.
    const ended =
      message.id === last?.postId &&
      (own == null || mine != null) &&
      !dropsCard &&
      (message.status !== 'ok' || says(last.draft))
    if (parked != null) {
      if (mine != null) this.ordinary.set(id, { draft: sentDraft(draft) })
      // The last one, and the draft is newer, or was sent as another.
      else if (own == null)
        this.ordinary.set(id, {
          draft,
          failure: ended ? undefined : parked.failure
        })
      else this.ordinary.set(id, { ...parked, lost: undefined })
      return undefined
    }
    this.uncertain.delete(id)
    let how: 'sent' | 'edits' | 'apart' | undefined =
      mine == null ? undefined : 'apart'
    if (says(draft) && !dropsCard) {
      how = 'sent'
      this.write(id, sentDraft(draft))
    } else if (
      mine != null &&
      fits(draft) &&
      // A message of files alone is one; of nothing at all is not.
      (draft.text.trim() !== '' || message.attachments.length > 0)
    ) {
      how = 'edits'
      this.ordinary.set(
        id,
        // The same words are in the chat: Cancel leaves nothing of them.
        draft.text.trim() === message.body
          ? { draft: sentDraft(draft), edited: message.id }
          : {
              draft,
              edited: message.id,
              failure: ended ? undefined : this.failures.get(id)
            }
      )
      this.write(id, {
        ...draft,
        editing: message,
        replyTo: undefined,
        picked: []
      })
    }
    if (how === 'sent' || ended) this.failures.delete(id)
    this.changed(id)
    return how
  }

  /** Whether the draft is still the one for which Send met its earlier post. */
  stands(id: string): boolean {
    const token = this.uncertain.get(id)
    if (!this.live || token?.stands !== true) return false
    this.pull(id)
    const revisions = this.revisions.get(id)!
    return (Object.keys(revisions) as DraftField[]).every(
      field => revisions[field] === token.revisions[field]
    )
  }

  invalidate(): void {
    this.live = false
    this.attentionSessions.clear()
    this.ordinary.clear()
    this.unheard.clear()
    this.pending.clear()
    this.uncertain.clear()
    this.readers.clear()
    this.listeners.clear()
  }

  private pull(id: string): void {
    const read = this.readers.get(id)
    if (read != null) this.write(id, read())
    // Ensure even an empty initial draft has revision counters.
    else if (!this.revisions.has(id)) this.write(id, this.draft(id))
  }

  private changed(id: string): void {
    for (const listener of this.listeners.get(id) ?? []) listener()
  }
}

const owners = new WeakMap<
  ChatWorkspaceState,
  { engine: object; userId: string; owner: ChatDraftOwner }
>()

export function chatDraftOwner(
  state: ChatWorkspaceState,
  engine: object,
  userId: string
): ChatDraftOwner {
  const previous = owners.get(state)
  if (previous?.engine === engine && previous.userId === userId)
    return previous.owner
  if (previous != null) {
    previous.owner.invalidate()
    state.drafts.clear()
    state.selectedId = undefined
    state.listOffset = 0
    state.listAnchor = undefined
  }
  const owner = new ChatDraftOwner(state)
  owners.set(state, { engine, userId, owner })
  return owner
}

export type ChatListCaptureResult = 'accepted' | 'stale' | 'unavailable'
export type ChatListPositionCapture = () =>
  Promise<ChatListCaptureResult> | Promise<void>

/** Measure the still-visible list before its managed navigation changes state. */
export class ChatListNavigationCapture {
  /**
   * Every list attached, the last on top. Two can be mounted at once — a
   * conversation and the list a drag back reveals beneath it, or both sides
   * of a push — and the one that leaves gives the reader back to the one it
   * covered.
   */
  private readers: Array<{ owner: object; read: ChatListPositionCapture }> = []

  private get owner(): object | undefined {
    return this.readers.at(-1)?.owner
  }

  private get read(): ChatListPositionCapture | undefined {
    return this.readers.at(-1)?.read
  }

  private captureFlight:
    | { owner: object; context: number; work: Promise<ChatListCaptureResult> }
    | undefined

  private running = false
  private active = true
  private contextRevision = 0
  private readonly queued: Array<{
    owner: object | undefined
    context: number
    change: () => void
    done: () => void
    fail: (error: unknown) => void
  }> = []

  constructor(readonly context?: object) {}

  attach(read: ChatListPositionCapture): () => void {
    const owner = {}
    this.readers.push({ owner, read })
    return () => {
      this.readers = this.readers.filter(reader => reader.owner !== owner)
    }
  }

  setContextActive(active: boolean): void {
    if (this.active && !active) {
      this.contextRevision += 1
      this.readers = []
    }
    this.active = active
  }

  hasReader(): boolean {
    return this.active && this.read != null
  }

  async capture(): Promise<ChatListCaptureResult> {
    const owner = this.owner
    const read = this.read
    const context = this.contextRevision
    if (!this.active || owner == null || read == null) return 'unavailable'
    if (
      this.captureFlight?.owner === owner &&
      this.captureFlight.context === context
    )
      return await this.captureFlight.work
    const current = (): boolean =>
      this.active &&
      this.owner === owner &&
      this.read === read &&
      this.contextRevision === context
    const work = async (): Promise<ChatListCaptureResult> => {
      for (let pass = 0; pass < 2; pass++) {
        if (!current()) return 'unavailable'
        let result: ChatListCaptureResult | undefined
        try {
          result = (await read()) ?? undefined
        } catch {
          return 'unavailable'
        }
        if (!current()) return 'unavailable'
        if (result !== 'stale') return result ?? 'accepted'
      }
      return 'stale'
    }
    const flight = { owner, context, work: work() }
    this.captureFlight = flight
    try {
      return await flight.work
    } finally {
      if (this.captureFlight === flight) this.captureFlight = undefined
    }
  }

  private readonly waiting = new Set<string>()

  /**
   * `navigate`, but a change already waiting under the same `kind` takes this
   * one with it: a second Back pressed while the first still waits on the
   * capture would otherwise pop twice, the history with it, past the screen.
   */
  async navigateOnce(kind: string, change: () => void): Promise<void> {
    if (this.waiting.has(kind)) return
    this.waiting.add(kind)
    try {
      await this.navigate(change)
    } finally {
      this.waiting.delete(kind)
    }
  }

  async navigate(change: () => void): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.queued.push({
        owner: this.owner,
        context: this.contextRevision,
        change,
        done: resolve,
        fail: reject
      })
      if (!this.running)
        this.drain().catch((error: unknown) => {
          console.error(error)
        })
    })
  }

  private async drain(): Promise<void> {
    this.running = true
    while (this.queued.length > 0) {
      const owner = this.queued[0].owner
      if (owner === this.owner && this.read != null) {
        // A failed capture retains the previous position; navigation still works.
        try {
          await this.capture()
        } catch {}
      }
      const batch = []
      while (this.queued.length > 0 && this.queued[0].owner === owner)
        batch.push(this.queued.shift()!)
      for (const request of batch) {
        try {
          if (this.active && request.context === this.contextRevision)
            request.change()
          request.done()
        } catch (error) {
          request.fail(error)
        }
      }
    }
    this.running = false
  }
}
