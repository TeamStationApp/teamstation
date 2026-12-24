import { expect } from 'chai'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import { member, message } from './chatViews.test.helpers'
import {
  type ChatDraft,
  ChatDraftOwner,
  type ChatSubmission,
  newChatWorkspaceState
} from './chatWorkspaceModel'
import type { MessageView } from './engine/apply'
import { ChatPostStands, UnconfirmedChatPost } from './engine/context'

/**
 * A small model of the server and of the screen around the draft's owner. It
 * goes through every order of a few steps, so that no order of lost answers
 * and changed words has to be thought of first.
 */
const LONGEST = 4
const ROOM = 'cnv_1'
const TO = { userId: userIdOfGumbo(3), start: 0, end: 7, label: '@Hank C' }
const MEMBERS = [
  member(userIdOfGumbo(3), 'Hank C'),
  member(userIdOfGumbo(4), 'Sam')
]
const OTHER = message({ id: 'msg_other', mine: true, body: 'Practice' })
const LINEUP = {
  fileName: 'lineup.txt',
  contentType: 'text/plain',
  bytes: new Uint8Array([1]),
  stagedId: '0:0'
}
/** The same name and size, and other bytes. */
const CORRECTED = { ...LINEUP, bytes: new Uint8Array([2]) }
const CARD = { url: 'https://example.org/', title: 'Schedule' }

type Said = Pick<ChatDraft, 'text' | 'picked' | 'replyTo' | 'mentionTokens'>
/** What the drafts that a person goes between differ in, the first one first. */
const KINDS: Record<string, readonly Said[]> = {
  words: [
    { text: 'At five', picked: [] },
    { text: 'At six', picked: [] }
  ],
  'three words': [
    { text: 'At five', picked: [] },
    { text: 'At six', picked: [] },
    { text: 'Bring water', picked: [] }
  ],
  reply: [
    { text: 'At five', picked: [], replyTo: OTHER },
    { text: 'At five', picked: [] }
  ],
  file: [
    { text: 'At five', picked: [LINEUP] },
    { text: 'At five', picked: [] }
  ],
  bytes: [
    { text: 'At five', picked: [LINEUP] },
    { text: 'At five', picked: [CORRECTED] }
  ],
  mention: [
    { text: '@Hank C at five', picked: [], mentionTokens: [TO] },
    { text: '@Hank C at five', picked: [] }
  ],
  'mention between': [
    { text: '@Hank C at five', picked: [] },
    { text: '@Hank C at five', picked: [], mentionTokens: [TO] }
  ],
  card: [
    { text: 'At five', picked: [] },
    { text: 'At six', picked: [] }
  ]
}

/** How a request ends: whether it is done, and whether it is heard of. */
type End = 'heard' | 'stored' | 'lost' | 'refused'
type Step =
  | { does: 'write' }
  | { does: 'send'; end: End; meanwhile?: 'write' | 'dismiss' }
  | { does: 'read' }
  | { does: 'hold' }
  | { does: 'dismiss' }
  | { does: 'aside' }
const ENDS: End[] = ['heard', 'stored', 'lost', 'refused']
const STEPS: Step[] = [
  { does: 'write' },
  ...ENDS.flatMap((end): Step[] => [
    { does: 'send', end },
    { does: 'send', end, meanwhile: 'write' }
  ]),
  { does: 'read' },
  { does: 'hold' },
  { does: 'aside' }
]
const CARD_STEPS: Step[] = [
  ...STEPS,
  { does: 'dismiss' },
  { does: 'send', end: 'stored', meanwhile: 'dismiss' }
]
const tell = (steps: readonly Step[]): string =>
  steps
    .map(step =>
      step.does === 'send'
        ? `send:${step.end}${step.meanwhile == null ? '' : `+${step.meanwhile}`}`
        : step.does
    )
    .join(', ')

/** All that a message says, but its card. */
const sense = (one: {
  body: string
  mentions: readonly string[]
  quote?: { id: string }
  attachments: ReadonlyArray<{ digest: string }>
}): string =>
  JSON.stringify([
    one.body,
    one.mentions,
    one.quote?.id,
    one.attachments.map(file => file.digest)
  ])

class Model {
  readonly owner = new ChatDraftOwner(newChatWorkspaceState())
  /** What the server has, and what of it the chat has read. */
  private readonly stored = new Map([[OTHER.id, OTHER]])
  private known = [OTHER]
  /** What each retry that was handed out stores. */
  private readonly signed = new Map<() => Promise<unknown>, () => boolean>()
  private ids = 0
  private held = false
  private sendsAfterHold = false
  private card: boolean
  private now = 0
  /** The draft as the person left it. */
  private typed: ChatDraft
  /** The messages meant to say the same, by what they say. */
  private readonly meant = new Map<string, number>()
  /** Sent, and not yet seen in the chat, with the id each was last sent as. */
  private readonly unseen = new Map<string, string>()
  /** The last Send of the draft, or of what became an edit of its post. */
  private said:
    | {
        wanted: string
        id: string
        edit: boolean
        /** Its card was dismissed: one in the chat with it is not all of it. */
        cardless: boolean
        /** It met its earlier post. */
        stood: boolean
        /** It is known to have come to something, or to matter no more. */
        done: boolean
      }
    | undefined

  /** What was sent, is not in the chat, and had a failure told for it. */
  private owed = ''
  /** The draft that an edit took the place of. */
  private behind: ChatDraft | undefined
  /** It was opened as an edit of its own post meanwhile. */
  private opened = false
  wrong: string | undefined

  constructor(
    private readonly says: readonly Said[],
    private readonly cards: boolean
  ) {
    this.card = cards
    this.typed = { ...says[0], scrollOffset: 0 }
    this.owner.write(ROOM, this.typed)
  }

  private get draft(): ChatDraft {
    return this.owner.draft(ROOM)
  }

  private messageOf(id: string, draft: ChatDraft): MessageView {
    return message({
      id,
      mine: true,
      body: draft.text.trim(),
      mentions: (draft.mentionTokens ?? []).map(token => token.userId),
      quote:
        draft.replyTo == null
          ? undefined
          : { id: draft.replyTo.id, author: undefined, snippet: '' },
      attachments: draft.picked.map(file => ({
        id: 'att_1',
        key: '',
        // The server's is of the sealed file, and tells the owner nothing.
        digest: file.bytes.join(),
        size: file.bytes.length,
        contentType: file.contentType,
        fileName: file.fileName
      })),
      ...(this.card ? { preview: CARD } : {})
    } as unknown as Partial<MessageView>)
  }

  /** Types the next draft, or the first again once one has been sent. */
  private write(): void {
    const draft = this.draft
    if (draft.text === '' && draft.picked.length === 0) this.now = 0
    else this.now = (this.now + 1) % this.says.length
    this.card = this.cards
    const { text, mentionTokens, picked, replyTo } = this.says[this.now]
    this.owner.write(ROOM, {
      ...draft,
      text,
      // The composer never goes back from no mention any more to none yet.
      mentionTokens:
        mentionTokens ?? (draft.mentionTokens == null ? undefined : []),
      // An edit takes words alone. The same file picked again is read again.
      ...(draft.editing == null
        ? {
            replyTo,
            picked: picked.map(file => ({ ...file, bytes: file.bytes.slice() }))
          }
        : {})
    })
    this.typed = this.draft
  }

  private dismiss(): void {
    this.owner.discardRetry(ROOM)
    this.card = false
    if (this.said != null) this.said.cardless = true
  }

  /** As the screen does it with what the chat has read (`arrived`). */
  private settle(pressed = false): void {
    if (this.held) return
    for (const one of this.known) {
      const words = sense(one)
      if (this.unseen.get(words) === one.id) this.unseen.delete(words)
      if (one.id === this.said?.id && words === this.said.wanted)
        this.said.done = true
    }
    const sends = pressed && this.owner.stands(ROOM)
    const how = this.owner.arrived(ROOM, this.known, MEMBERS)
    if (sends && (how === 'edits' || how === 'apart'))
      this.send({ does: 'send', end: 'heard' })
  }

  private read(): void {
    this.known = [...this.stored.values()]
  }

  private send(step: Step & { does: 'send' }): void {
    const before = this.draft
    if (before.text.trim() === '' && before.picked.length === 0) return
    const token = this.owner.begin(ROOM)
    if (token == null) {
      this.wrong ??= 'Send was not taken'
      return
    }
    this.sendsAfterHold = false
    const { id, work } = this.request(token, step.end)
    const wanted = sense(
      token.draft.editing == null
        ? this.messageOf('', token.draft)
        : {
            ...token.draft.editing,
            body: token.draft.text,
            mentions: this.messageOf('', token.draft).mentions
          }
    )
    // Sent again while the first was not seen yet, it is the same message.
    if (!this.unseen.has(wanted))
      this.meant.set(wanted, (this.meant.get(wanted) ?? 0) + 1)
    this.unseen.set(wanted, id)
    const cardless =
      !this.card || step.meanwhile === 'dismiss' || token.cardless === true
    if (step.meanwhile === 'write') this.write()
    if (step.meanwhile === 'dismiss') this.dismiss()
    const error = work()
    if (token.draft.editing?.id !== OTHER.id)
      this.said = {
        wanted,
        id,
        edit: token.draft.editing != null,
        cardless,
        stood: error instanceof ChatPostStands,
        done: error == null
      }
    this.owner.finish(ROOM, token, error == null, error)
    if (error == null) this.unseen.delete(wanted)
    if (error == null && !this.has(wanted))
      this.wrong ??= 'a Send said it was done'
    if (error != null && !this.owner.failed(ROOM))
      this.wrong ??= 'a failure was not told'
    if (error instanceof ChatPostStands) {
      if (this.held) this.sendsAfterHold = true
      this.settle(true)
      // Unless the words became others as it was sent: those have their own.
      if (
        step.meanwhile !== 'write' &&
        !this.held &&
        !this.owner.failed(ROOM) &&
        !this.has(wanted)
      )
        this.wrong ??= 'a Send came to nothing in silence'
    } else this.settle()
  }

  private has(wanted: string): boolean {
    return [...this.stored.values()].some(one => sense(one) === wanted)
  }

  /** The request of a Send: its error, once it is run, or nothing. */
  private request(
    token: ChatSubmission,
    end: End
  ): { id: string; work: () => Error | undefined } {
    const { draft, retry } = token
    const { editing } = draft
    const post = this.messageOf(token.postId ?? `msg_${++this.ids}`, draft)
    /** Stores it, and answers whether another stands in its place. */
    const save = (): boolean => {
      if (editing == null) {
        if (!this.stored.has(post.id)) this.stored.set(post.id, post)
        return this.stored.get(post.id) !== post
      }
      const { body, mentions, preview } = post
      this.stored.set(editing.id, {
        ...this.stored.get(editing.id)!,
        body,
        mentions,
        preview
      })
      return false
    }
    // Sent again unchanged, it is the same signed bytes.
    const store = (retry == null ? undefined : this.signed.get(retry)) ?? save
    const work = (): Error | undefined => {
      if (end === 'refused') return new HttpError('forbidden', 'No')
      const stands = end !== 'lost' && store()
      if (end === 'heard') {
        // The chat is read after each post that is heard of.
        this.read()
        return stands ? new ChatPostStands() : undefined
      }
      const again = async (): Promise<void> => {}
      this.signed.set(again, store)
      return new UnconfirmedChatPost(
        new HttpError('offline', 'No answer'),
        again,
        editing == null ? post.id : 'msg_edit'
      )
    }
    return { id: editing?.id ?? post.id, work }
  }

  step(step: Step): void {
    const before = this.draft
    if (step.does === 'write') this.write()
    else if (step.does === 'dismiss') this.dismiss()
    else if (step.does === 'send') this.send(step)
    else if (step.does === 'aside') {
      // Another message is edited, or that edit is left.
      if (before.editing?.id !== OTHER.id) this.owner.startEdit(ROOM, OTHER)
      else this.owner.cancelEdit(ROOM)
      this.settle()
    } else {
      if (step.does === 'hold') this.held = !this.held
      else this.read()
      const pressed = !this.held && this.sendsAfterHold
      if (!this.held) this.sendsAfterHold = false
      this.settle(pressed)
    }
    this.check()
  }

  /** Every hold ends, everything stored is read, and an edit is left. */
  end(): void {
    if (this.held) this.step({ does: 'hold' })
    this.step({ does: 'read' })
    if (this.draft.editing == null) return
    this.owner.cancelEdit(ROOM)
    this.settle()
    this.check()
  }

  private check(): void {
    const counts = new Map<string, number>()
    for (const one of this.stored.values())
      if (one.id !== OTHER.id)
        counts.set(sense(one), (counts.get(sense(one)) ?? 0) + 1)
    for (const [words, count] of counts)
      if (count > (this.meant.get(words) ?? 0))
        this.wrong ??= `${words} is there ${count} times`
    const now = this.draft
    const was = this.typed.editing?.id
    const left = was != null && now.editing == null
    const own = left && was !== OTHER.id
    // Saved, an edit of its own post has taken its words with it.
    const before =
      own && this.said?.edit === true && this.said.done
        ? undefined
        : was == null
          ? this.typed
          : this.behind
    this.typed = now
    this.behind = now.editing == null ? undefined : before
    // A Save that failed is left with its edit.
    if (
      this.said?.edit === true &&
      was === this.said.id &&
      now.editing?.id !== was
    )
      this.said.done = true
    const { opened } = this
    this.opened = now.editing != null && (opened || now.editing.id !== OTHER.id)
    if (now.editing?.id === OTHER.id) return
    if (
      before != null &&
      (before.text !== '' || before.picked.length > 0) &&
      now.text === '' &&
      now.picked.length === 0
    ) {
      // Left, an edit of the same words gives nothing back: they are there.
      const there = opened
        ? [...this.stored.values()].some(one => one.body === before.text.trim())
        : counts.has(sense(this.messageOf('', before)))
      if (!there) this.wrong ??= `${before.text} was lost`
      const { said } = this
      const { preview } = this.stored.get(said?.id ?? '') ?? {}
      if (
        !opened &&
        said?.stood === true &&
        said.cardless &&
        said.wanted === sense(this.messageOf('', before)) &&
        preview != null
      )
        this.wrong ??= 'a card stayed in silence'
      // The draft is in the chat. A failure over nothing would be taken for its.
      if (this.said != null) this.said.done = true
    }
    // Told for as long as the last Send is not known to have come to anything.
    const open = this.said != null && !this.said.done
    const told = this.owner.failed(ROOM)
    if (open && !told) this.wrong ??= 'a failure went by itself'
    // The draft may be one that was sent before, and is not in the chat.
    const words = sense(this.messageOf('', now))
    if (told && this.unseen.has(words)) this.owed = words
    if (
      !open &&
      told &&
      // Typing alone takes none away.
      !this.unseen.has(this.owed) &&
      // That of an edit stays until it is saved again.
      this.said?.edit !== true &&
      !(this.cards && this.said?.cardless === true)
    )
      this.wrong ??= 'a failure stayed'
  }
}

describe('a draft through every order of sends, changes and reads', () => {
  for (const [kind, says] of Object.entries(KINDS))
    it(`posts nothing twice, loses nothing and fails aloud: ${kind}`, function () {
      this.timeout(20_000)
      const wrong = new Map<string, string>()
      const steps = kind === 'card' ? CARD_STEPS : STEPS
      const go = (order: readonly Step[]): void => {
        if (order.length > 0) {
          const model = new Model(says, kind === 'card')
          model.step({ does: 'aside' })
          model.step({ does: 'aside' })
          for (const step of order) model.step(step)
          model.end()
          if (model.wrong != null) {
            wrong.set(tell(order), model.wrong)
            return
          }
        }
        if (order.length < LONGEST)
          for (const step of steps) go([...order, step])
      }
      go([])
      expect(
        [...wrong].slice(0, 12).map(([order, what]) => `${order}: ${what}`),
        `${wrong.size} orders`
      ).deep.equals([])
    })
})
