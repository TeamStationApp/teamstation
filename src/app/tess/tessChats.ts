import type {
  TeamStationClient,
  TessChatAsk,
  TessChatOutcome,
  TessChatRequest
} from '../../common/api'
import { loadChatCore } from '../../common/chatCrypto/core'
import { HttpError } from '../../common/errors'
import {
  newestThatFit,
  sealTessChatAnswer,
  TESS_CHAT_LIST,
  TESS_CHAT_PAGE,
  type TessChatItem,
  type TessChatList,
  type TessChatMessage,
  type TessChatPage
} from '../../common/tessChatAnswer'
import { asUserId } from '../../common/userId'
import { validMentionTokens } from '../chat/chatMentionsModel'
import type { MessageView } from '../chat/engine/apply'
import { ChatEngineError, UnconfirmedChatPost } from '../chat/engine/context'
import {
  type ChatEngine,
  type ConversationView,
  dmTitle,
  type MemberView
} from '../chat/engine/engine'
import { reasonOf } from '../chat/engine/links'
import type { LinkedStart } from '../chat/entityChats'
import { b64, unb64 } from '../chat/keyRecord'
import { firstPreviewUrl, keptPreview } from '../chat/linkPreview'
import { lstrings } from '../locales/strings'
import type { TessApi, TessChange } from './tessTypes'

/**
 * What Tess may do with the person's chats, done here by their own app with
 * the keys this device holds. No key ever leaves it: a chat's list and
 * messages go to her sealed for the one question she asked (`TessChats`), and
 * a change she proposed is made only from the card the person held, in its
 * words (`TessChatStream`). A device without keys is never enrolled for her.
 *
 * The cards of the changes themselves are filled in here too (`ChatCards`),
 * since only this device can read the message a change is about.
 */

/** How long chat may take to open before Tess is told that it still is. */
export const CHAT_OPEN_MS = 25000
/** The most pages of earlier messages read to find what is looked for. */
export const EARLIER_PAGES = 5
/**
 * The most conversations one card reads at once: each is some six requests,
 * and a card may be about fifty.
 */
export const CARD_READS = 4
/**
 * How long a card waits to read again what it could not: twice as long after
 * each time that fails again, up to `CARD_RETRY_MOST_MS`.
 */
export const CARD_RETRY_MS = 5000
export const CARD_RETRY_MOST_MS = 60000

type TessChatEngine = Pick<
  ChatEngine,
  | 'status'
  | 'subscribe'
  | 'conversations'
  | 'titles'
  | 'refresh'
  | 'view'
  | 'open'
  | 'close'
  | 'loadEarlier'
  | 'sendText'
  | 'edit'
  | 'react'
  | 'deleteMessage'
  | 'moderatorDelete'
>

export interface TessChatsOptions {
  engine: TessChatEngine
  client: Pick<TeamStationClient, 'chatConversations'>
  /** The signed-in person. */
  userId: string
  /** The start every reader of the engine that may not enrol shares. */
  start: LinkedStart
  /** The encryption and the times to wait, replaced in tests. */
  loadCore?: typeof loadChatCore
  openMs?: number
  cardRetryMs?: number
}

/** Something that ended before it was done: its reader has gone. */
class LetGo extends Error {}

/** An answer to Tess that is an outcome and nothing else. */
class Refused extends Error {
  constructor(readonly outcome: TessChatOutcome) {
    super(outcome)
  }
}

/**
 * The conversations one reader has open: each opened once, however often it
 * is asked for, read at most `EARLIER_PAGES` pages back to find messages, and
 * closed when the reader lets go, whatever became of it.
 */
class OpenChats {
  private readonly opening = new Map<string, Promise<unknown>>()
  private readonly held = new Set<string>()
  private readonly pages = new Map<string, number>()
  private gone = false

  constructor(private readonly engine: TessChatEngine) {}

  private view(conversationId: string): ConversationView {
    if (this.gone) throw new LetGo()
    const view = this.engine.view(conversationId)
    if (view == null) throw new Refused('notFound')
    return view
  }

  async open(conversationId: string): Promise<ConversationView> {
    if (this.gone) throw new LetGo()
    let opening = this.opening.get(conversationId)
    if (opening == null) {
      // A failed open stays held by the engine until it is closed.
      this.held.add(conversationId)
      opening = this.engine.open(conversationId, this)
      this.opening.set(conversationId, opening)
    }
    try {
      await opening
    } catch (error) {
      if (this.opening.get(conversationId) === opening)
        this.opening.delete(conversationId)
      throw error
    }
    return this.view(conversationId)
  }

  /**
   * The conversation once `enough` of it is read, or no more may be:
   * earlier pages are read until then. Together, a reader's looks in one
   * conversation read `EARLIER_PAGES` at most; one with pages of its `own`
   * reads that many itself.
   */
  async back(
    conversationId: string,
    enough: (view: ConversationView) => boolean,
    own = false
  ): Promise<ConversationView> {
    let view = await this.open(conversationId)
    let pages = own ? 0 : (this.pages.get(conversationId) ?? 0)
    while (!enough(view) && view.hasEarlier && pages < EARLIER_PAGES) {
      pages += 1
      if (!own) this.pages.set(conversationId, pages)
      await this.engine.loadEarlier(conversationId)
      view = this.view(conversationId)
    }
    return view
  }

  close(conversationId: string): void {
    this.opening.delete(conversationId)
    this.pages.delete(conversationId)
    if (this.held.delete(conversationId))
      this.engine.close(conversationId, this)
  }

  letGo(): void {
    this.gone = true
    for (const id of [...this.held]) this.close(id)
  }
}

/** Why an ask came to nothing, once a post was tried (`posted`) or not. */
export function outcomeOfError(
  error: unknown,
  posted: boolean
): TessChatOutcome {
  if (error instanceof Refused) return error.outcome
  if (error instanceof UnconfirmedChatPost) return 'unknown'
  if (error instanceof ChatEngineError) {
    switch (error.code) {
      case 'notReady':
        return 'noIdentity'
      case 'notMember':
        return 'notFound'
      case 'target':
        return 'noMessage'
      case 'readOnly':
        return 'readOnly'
      case 'attachment':
        return 'failed'
      default:
        return 'locked'
    }
  }
  if (error instanceof HttpError) {
    const reason = reasonOf(error)
    if (reason === 'ageRequired' || reason === 'underAge') return 'tooYoung'
    switch (error.code) {
      case 'notFound':
        return 'notFound'
      // Lost before the message was made, or the engine would have said that
      // it was unconfirmed.
      case 'offline':
      case 'internal':
        return 'failed'
      // The post's own answer, or that of the read after it.
      case 'rateLimited':
      case 'unavailable':
        return posted ? 'unknown' : 'failed'
      default:
        return 'refused'
    }
  }
  return posted ? 'unknown' : 'failed'
}

/** A message whole, as a card shows it: its words, then its files' names. */
export function wordsOf(message: MessageView): string {
  return [
    message.body,
    ...message.attachments.map(attachment => attachment.fileName)
  ]
    .filter(line => line !== '')
    .join('\n')
}

function nameOf(message: MessageView): string {
  return message.senderName ?? lstrings.chat_former_member
}

/** A message as Tess reads it: no attachment's key, and no unread words. */
function toldMessage(message: MessageView): TessChatMessage {
  return {
    id: message.id,
    from: nameOf(message),
    ...(message.mine ? { mine: true } : {}),
    at: message.sentAt,
    text: message.body,
    ...(message.edited ? { edited: true } : {}),
    ...(message.quote == null ? {} : { replyTo: message.quote.id }),
    ...(message.attachments.length === 0
      ? {}
      : {
          attachments: message.attachments.map(attachment => ({
            name: attachment.fileName,
            type: attachment.contentType
          }))
        }),
    ...(message.reactions.length === 0
      ? {}
      : {
          reactions: message.reactions.map(
            reaction => `${reaction.emoji} ${reaction.userIds.length}`
          )
        }),
    ...(message.status === 'ok'
      ? {}
      : {
          missing:
            message.status === 'removed'
              ? 'deleted'
              : 'this device cannot open it'
        })
  }
}

/** When a chat's newest message came, for sorting: a chat without one last. */
function timeOf(at: string | null): number {
  return at == null ? 0 : Date.parse(at)
}

/**
 * Whether a wording names a person by this label, whole as the composer takes
 * one: `@Sam` is not named by `@Samantha`.
 */
function names(text: string, userId: string, label: string): boolean {
  for (
    let start = text.indexOf(label);
    start >= 0;
    start = text.indexOf(label, start + 1)
  ) {
    const token = { userId, start, end: start + label.length, label }
    if (validMentionTokens(text, [token]).length > 0) return true
  }
  return false
}

/** The people an edit still names: those of the old wording left in the new. */
function mentionsLeft(
  message: MessageView,
  members: readonly MemberView[],
  text: string
): string[] {
  return message.mentions.filter(userId => {
    const member = members.find(each => each.userId === userId)
    return (
      member != null &&
      names(text, userId, `@${member.compactName ?? member.shortName}`)
    )
  })
}

/**
 * Chat as Tess reaches it, for as long as the person is signed in. Every
 * stream of a turn, and every open chat with her, takes its own part of it.
 */
export class TessChats {
  readonly options: TessChatsOptions
  /** Titles read before the engine had read its list. */
  private readonly titles = new Map<string, string>()

  constructor(options: TessChatsOptions) {
    this.options = options
  }

  /** The titles of the engine's conversations. */
  engineTitles(): ReadonlyMap<string, string> {
    return this.options.engine.titles()
  }

  /** The conversation's title, where the app knows it already. */
  title(
    conversationId: string,
    engineTitles = this.engineTitles()
  ): string | undefined {
    return engineTitles.get(conversationId) ?? this.titles.get(conversationId)
  }

  /**
   * What answers the asks of one stream. `changes` are those of the card
   * the person held, as they saw them.
   */
  stream(
    api: Pick<TessApi, 'answerTessChatAsk'>,
    changes: readonly TessChange[] = []
  ): TessChatStream {
    return new TessChatStream(this, api, changes)
  }

  /** What fills in the cards of one open chat with Tess. */
  cards(): ChatCards {
    return new ChatCards(this)
  }

  /**
   * The person's chats: the engine's list, or one read of the server's until
   * the engine has read its own. It is `ready` before it has, and stays so
   * when that read fails, so an empty list of a ready engine is asked for.
   */
  async list(query = ''): Promise<TessChatList> {
    const { client, engine, start, userId } = this.options
    const listed: Array<TessChatItem & { at: string | null }> = []
    const read = engine.status === 'ready' ? engine.conversations() : []
    if (read.length > 0)
      for (const item of read)
        listed.push({
          id: item.id,
          title: item.title,
          kind: item.kind,
          unread: item.unread,
          at: item.lastMessageAt
        })
    else {
      for (const row of await client.chatConversations()) {
        const title = row.title ?? dmTitle(userId, undefined, row.people)
        this.titles.set(row.id, title)
        listed.push({
          id: row.id,
          title,
          kind: row.kind,
          unread: row.unread,
          at: row.lastMessageAt
        })
      }
      // Whatever she does next needs it: it opens behind this answer.
      start().catch(() => undefined)
    }
    const wanted = query.trim().toLowerCase()
    const found = listed
      .filter(chat => chat.title.toLowerCase().includes(wanted))
      .sort((a, b) => timeOf(b.at) - timeOf(a.at))
    const chats = found
      .slice(0, TESS_CHAT_LIST)
      .map(({ at, ...chat }): TessChatItem => chat)
    return found.length > chats.length
      ? { chats, total: found.length }
      : { chats }
  }

  /**
   * Waits for chat to open, with the keys this device already has, and for
   * the engine's list: it knows no conversation until that is read. Answers
   * whether it was read for this.
   */
  async opened(): Promise<boolean> {
    const state = await this.options.start()
    if (state === 'unlinked') throw new Refused('noIdentity')
    if (state === 'notLoaded') throw new Refused('failed')
    if (this.engineTitles().size > 0) return false
    await this.options.engine.refresh()
    return true
  }
}

/**
 * The asks of one stream of Tess's, each answered once. A conversation they
 * need is opened by the first and shared by the rest, until `end`.
 */
export class TessChatStream {
  private readonly open: OpenChats
  private readonly answered = new Set<string>()
  private readonly made = new Set<string>()
  private ended = false

  constructor(
    private readonly chat: TessChats,
    private readonly api: Pick<TessApi, 'answerTessChatAsk'>,
    private readonly changes: readonly TessChange[]
  ) {
    this.open = new OpenChats(chat.options.engine)
  }

  /** The stream has ended, however it did: no chat stays open for it. */
  end(): void {
    this.ended = true
    this.open.letGo()
  }

  /**
   * Does what Tess asks and answers how it went. An answer that cannot be
   * delivered is not sent again: her turn stops waiting by itself.
   */
  async answer({ id, publicKey, ask }: TessChatAsk): Promise<void> {
    if (this.answered.has(id)) return
    this.answered.add(id)
    const { loadCore = loadChatCore, userId } = this.chat.options
    let outcome: TessChatOutcome = 'done'
    let box: string | undefined
    // What seals an answer, loaded beside what the answer needs.
    const core = ask.do === 'change' ? undefined : loadCore()
    core?.catch(() => undefined)
    try {
      const answer = await this.inTime(ask)
      if (answer != null) {
        if ((await core)?.ready !== true) throw new Refused('failed')
        box = b64(
          sealTessChatAnswer(unb64(publicKey), id, asUserId(userId), answer)
        )
      }
    } catch (error) {
      outcome = outcomeOfError(error, false)
    }
    await this.api
      .answerTessChatAsk(id, { outcome, box })
      .catch(() => undefined)
  }

  /**
   * Does the ask unless chat takes too long to open. What it takes goes on
   * opening behind, for the next ask, but a change answered as not made is
   * never made afterwards.
   */
  private async inTime(
    ask: TessChatRequest
  ): Promise<TessChatList | TessChatPage | undefined> {
    let late = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const over = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        late = true
        reject(new Refused('opening'))
      }, this.chat.options.openMs ?? CHAT_OPEN_MS)
    })
    /** Called right before a post: whether it may still be made. */
    const commit = (): boolean => {
      clearTimeout(timer)
      return !late && !this.ended
    }
    const work = this.doing(ask, commit)
    // Lost to the clock, its failure has nobody left to tell.
    work.catch(() => undefined)
    try {
      return await Promise.race([work, over])
    } finally {
      clearTimeout(timer)
    }
  }

  private async doing(
    ask: TessChatRequest,
    commit: () => boolean
  ): Promise<TessChatList | TessChatPage | undefined> {
    if (ask.do === 'list') return await this.chat.list(ask.query)
    if (ask.do === 'read') return await this.read(ask)
    await this.change(ask.changeId, commit)
  }

  private async read({
    conversationId,
    before
  }: Extract<TessChatRequest, { do: 'read' }>): Promise<TessChatPage> {
    await this.chat.opened()
    /** How many messages there are to answer, `-1` while `before` is unread. */
    const upTo = (view: ConversationView): number =>
      before == null
        ? view.messages.length
        : view.messages.findIndex(message => message.id === before)
    const view = await this.open.back(
      conversationId,
      each => upTo(each) > 0,
      true
    )
    const end = upTo(view)
    if (end < 0) throw new Refused('noMessage')
    const { conversation, hasEarlier, messages } = view
    if (
      conversation.locked &&
      end > 0 &&
      !messages.some(message => message.status === 'ok')
    )
      throw new Refused('locked')
    const told = newestThatFit(
      messages.slice(Math.max(0, end - TESS_CHAT_PAGE), end).map(toldMessage)
    )
    return {
      title: conversation.title,
      messages: told,
      earlier: hasEarlier || told.length < end
    }
  }

  /**
   * Makes one of the held card's changes, in the words it showed. Its
   * conversation closes with the last of them about it: the engine reads
   * again, at every message anywhere, a part of each chat held open.
   */
  private async change(changeId: string, commit: () => boolean): Promise<void> {
    const chat = this.changes.find(change => change.id === changeId)?.chat
    if (chat == null || this.made.has(changeId)) throw new Refused('failed')
    this.made.add(changeId)
    try {
      await this.make(chat, commit)
    } finally {
      const { conversationId } = chat
      const more = this.changes.some(
        change =>
          change.chat?.conversationId === conversationId &&
          !this.made.has(change.id)
      )
      if (!more) this.open.close(conversationId)
    }
  }

  private async make(
    chat: NonNullable<TessChange['chat']>,
    commit: () => boolean
  ): Promise<void> {
    const { engine } = this.chat.options
    const { action, conversationId, messageId, text } = chat
    if (text == null && action !== 'delete') throw new Refused('failed')
    await this.chat.opened()
    const post = async (make: () => Promise<unknown>): Promise<void> => {
      if (!commit()) throw new Refused('opening')
      try {
        await make()
      } catch (error) {
        throw new Refused(outcomeOfError(error, true))
      }
    }
    if (action === 'send') {
      await this.open.open(conversationId)
      await post(async () => await engine.sendText(conversationId, text!))
      return
    }
    const view = await this.open.back(conversationId, each =>
      each.messages.some(message => message.id === messageId)
    )
    const target = view.messages.find(message => message.id === messageId)
    if (target == null || target.status === 'removed')
      throw new Refused('noMessage')
    if (action === 'react') {
      await post(async () => {
        await engine.react(conversationId, target.id, text!)
      })
      return
    }
    if (action === 'edit') {
      if (!target.mine) throw new Refused('notTheirs')
      await post(async () => {
        await engine.edit(
          conversationId,
          target.id,
          text!,
          mentionsLeft(target, view.members, text!),
          keptPreview(target.preview, firstPreviewUrl(text!))
        )
      })
      return
    }
    if (!target.mine && !view.conversation.canModerate)
      throw new Refused('notTheirs')
    await post(async () => {
      if (target.mine) await engine.deleteMessage(conversationId, target.id)
      else await engine.moderatorDelete(conversationId, target.id)
    })
  }
}

/** What a chat change's card can show of its conversation and its message. */
export interface ChatWords {
  /**
   * `waiting`: on its way. `shown`: all of it is here, and may be confirmed.
   * `unlinked`: this device has no chat keys. `missing`: it could not be
   * read. `ended`: the change has ended, and what it showed may be gone.
   */
  state: 'waiting' | 'shown' | 'unlinked' | 'missing' | 'ended'
  title?: string
  /** The message it is about, whole, as it reads now. */
  message?: string
  /** Who sent that message. */
  from?: string
}

/** A change whose card still waits for the person, or for its outcome. */
export function isLive(change: TessChange): boolean {
  return change.status === 'pending' || change.status === 'running'
}

/**
 * What the cards of one open chat with Tess show of the person's chats. It
 * keeps what it read for as long as that chat is open, so a card keeps its
 * words when its change ends and when it moves under her report on it. One
 * reopened after its change ended starts and reads nothing.
 */
export class ChatCards {
  private readonly words = new Map<string, ChatWords>()
  private readonly listeners = new Set<() => void>()
  /** Ends listening to the engine, which all the listeners share. */
  private deafen: (() => void) | undefined
  /**
   * The engine's titles as last read. They are kept while it is listened to,
   * and otherwise for the one pass that draws a history's replies.
   */
  private engineTitles: ReadonlyMap<string, string> | undefined

  constructor(private readonly chat: TessChats) {}

  /** Hears when a card's words, or a title, may have changed. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.deafen ??= this.chat.options.engine.subscribe(event => {
      if (event.type !== 'conversations') return
      this.engineTitles = undefined
      this.changed()
    })
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size > 0) return
      this.deafen?.()
      this.deafen = undefined
      this.engineTitles = undefined
    }
  }

  private readonly forget = (): void => {
    if (this.deafen == null) this.engineTitles = undefined
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private tell(ids: readonly string[], words: ChatWords): void {
    if (ids.length === 0) return
    for (const id of ids) this.words.set(id, words)
    this.changed()
  }

  /** A chat's title for a step or a card, where the app knows it already. */
  title(conversationId: string): string | undefined {
    if (this.engineTitles == null) {
      this.engineTitles = this.chat.engineTitles()
      if (this.deafen == null) queueMicrotask(this.forget)
    }
    return this.chat.title(conversationId, this.engineTitles)
  }

  /** Those of these changes whose chat has a title the app knows. */
  private titled(changes: readonly TessChange[]): TessChange[] {
    const engineTitles = this.chat.engineTitles()
    return changes.filter(
      change =>
        this.chat.title(change.chat!.conversationId, engineTitles) != null
    )
  }

  /** What a chat change's card shows now. */
  of(change: TessChange): ChatWords {
    const known = this.words.get(change.id)
    const conversationId = change.chat?.conversationId ?? ''
    if (!isLive(change))
      return {
        ...known,
        state: 'ended',
        title:
          known?.title ??
          (this.chat.options.engine.status === 'ready'
            ? this.title(conversationId)
            : undefined)
      }
    if (known == null) return { state: 'waiting' }
    return known.state === 'waiting' || known.title != null
      ? known
      : { ...known, title: this.title(conversationId) }
  }

  /**
   * Reads what the cards of `changes` show and is not known yet: whether
   * this device has chat keys, each conversation's title, and the messages
   * its edits, deletes and reactions are about. A conversation is opened
   * once for all of its messages and closed once the last is read or not
   * found, `CARD_READS` of them at a time. A read that failed is made again,
   * after `CARD_RETRY_MS` and then at longer waits; a message that is not
   * there stays `missing`. So does a chat that is not in the engine's list,
   * read anew once for it, until that list has it: one made a moment ago may
   * come late. When that one read fails it is made again like any other.
   * Answers the way to stop, for a card that goes.
   */
  read(changes: readonly TessChange[]): () => void {
    const wanted = changes.filter(
      change =>
        change.chat != null && this.words.get(change.id)?.state !== 'shown'
    )
    if (wanted.length === 0) return () => {}
    const { cardRetryMs = CARD_RETRY_MS, engine } = this.chat.options
    const open = new OpenChats(engine)
    let gone = false
    // Chat did not open: once it has, on this device linked meanwhile or
    // back in reach, the cards are read again.
    let shut = false
    // Whether the engine's list has been read anew for a chat not in it.
    let listed = false
    // Whether that read failed, and is to be made again after the wait.
    let relist = false
    // To be read again: those a read failed, and those whose chat the
    // engine's list does not have, once it does.
    const failed: TessChange[] = []
    let untitled: TessChange[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let wait = cardRetryMs
    /** Reads again later what failed, still shown as it is until then. */
    const retry = (): void => {
      if (gone || timer != null) return
      timer = setTimeout(again, wait)
      wait = Math.min(2 * wait, CARD_RETRY_MOST_MS)
    }
    const later = (some: TessChange[]): void => {
      if (some.length === 0) return
      failed.push(...some)
      retry()
    }
    const run = async (reading: TessChange[]): Promise<void> => {
      if (reading.length === 0) return
      let state: ChatWords['state'] | undefined
      try {
        if (await this.chat.opened()) listed = true
      } catch (error) {
        state =
          outcomeOfError(error, false) === 'noIdentity' ? 'unlinked' : 'missing'
      }
      if (gone) return
      if (state != null) {
        shut = true
        this.tell(
          reading.map(change => change.id),
          { state }
        )
        if (state === 'missing') later(reading)
        else failed.push(...reading)
        return
      }
      if (!listed && this.titled(reading).length < reading.length) {
        // A chat made a moment ago may not be in the list yet.
        listed = true
        await engine.refresh().catch(() => {
          listed = false
        })
        if (gone) return
        if (!listed) {
          relist = true
          retry()
        }
      }
      const chats = new Map<string, TessChange[]>()
      for (const change of reading) {
        const { conversationId } = change.chat!
        chats.set(conversationId, [
          ...(chats.get(conversationId) ?? []),
          change
        ])
      }
      const about: Array<[string, string, TessChange[]]> = []
      const engineTitles = this.chat.engineTitles()
      for (const [conversationId, all] of chats) {
        const title = this.chat.title(conversationId, engineTitles)
        const sends = all.filter(change => change.chat!.action === 'send')
        const rest = all.filter(change => change.chat!.action !== 'send')
        const ids = (some: TessChange[]): string[] =>
          some.map(change => change.id)
        if (title == null) {
          untitled.push(...all)
          this.tell(ids(all), { state: 'missing' })
          continue
        }
        this.tell(ids(sends), { state: 'shown', title })
        // One read before stays as it was until it is read.
        this.tell(
          ids(rest).filter(id => this.words.get(id)?.state !== 'missing'),
          { state: 'waiting', title }
        )
        if (rest.length > 0) about.push([conversationId, title, rest])
      }
      const left: TessChange[] = []
      const next = async (): Promise<void> => {
        for (let one = about.shift(); one != null; one = about.shift()) {
          const [conversationId, title, rest] = one
          left.push(
            ...(await this.messages(
              open,
              conversationId,
              title,
              rest,
              () => gone
            ))
          )
          open.close(conversationId)
        }
      }
      await Promise.all(Array.from({ length: CARD_READS }, next))
      later(left)
    }
    const start = (reading: TessChange[]): void => {
      run(reading).catch(() => undefined)
    }
    const again = (): void => {
      clearTimeout(timer)
      timer = undefined
      shut = false
      const unlisted = relist ? untitled.splice(0) : []
      relist = false
      start([...failed.splice(0), ...unlisted])
    }
    const stop = engine.subscribe(event => {
      if (event.type !== 'conversations' || engine.status !== 'ready') return
      if (shut) again()
      if (untitled.length === 0) return
      const named = this.titled(untitled)
      if (named.length === 0) return
      untitled = untitled.filter(change => !named.includes(change))
      start(named)
    })
    start(wanted)
    return () => {
      gone = true
      clearTimeout(timer)
      stop()
      open.letGo()
    }
  }

  /**
   * The messages one conversation's changes are about, as each is found.
   * Answers the changes left without theirs by a read that failed.
   */
  private async messages(
    open: OpenChats,
    conversationId: string,
    title: string,
    changes: readonly TessChange[],
    gone: () => boolean
  ): Promise<TessChange[]> {
    const left = new Map(changes.map(change => [change.id, change]))
    const look = (view: ConversationView): boolean => {
      for (const [id, change] of left) {
        const message = view.messages.find(
          each => each.id === change.chat!.messageId
        )
        if (message == null) continue
        left.delete(id)
        this.tell(
          [id],
          message.status === 'ok'
            ? {
                state: 'shown',
                title,
                message: wordsOf(message),
                from: nameOf(message)
              }
            : { state: 'missing', title }
        )
      }
      return left.size === 0
    }
    let failed = false
    try {
      await open.back(conversationId, look)
    } catch {
      failed = true
    }
    if (gone()) return []
    // Whatever was not found cannot be shown.
    this.tell([...left.keys()], { state: 'missing', title })
    return failed ? [...left.values()] : []
  }
}
