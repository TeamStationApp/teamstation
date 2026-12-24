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
const CARD = { url: 'https://example.org/', title: 'Schedule' }

type Said = Pick<ChatDraft, 'text' | 'picked' | 'replyTo' | 'mentionTokens'>
type Name = 'A' | 'B'
/** What the two drafts a person goes between differ in. */
const KINDS: Record<string, Record<Name, Said>> = {
  words: {
    A: { text: 'At five', picked: [] },
    B: { text: 'At six', picked: [] }
  },
  reply: {
    A: { text: 'At five', picked: [], replyTo: OTHER },
    B: { text: 'At five', picked: [] }
  },
  file: {
    A: { text: 'At five', picked: [LINEUP] },
    B: { text: 'At five', picked: [] }
  },
  mention: {
    A: { text: '@Hank C at five', picked: [], mentionTokens: [TO] },
    B: { text: '@Hank C at five', picked: [], mentionTokens: [] }
  },
  card: {
    A: { text: 'At five', picked: [] },
    B: { text: 'At six', picked: [] }
  }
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
  ...STEPS.filter(step => step.does !== 'aside' && step.does !== 'hold'),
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
  attachments: readonly unknown[]
}): string =>
  JSON.stringify([
    one.body,
    one.mentions,
    one.quote?.id,
    one.attachments.length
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
  private now: Name = 'A'
  /** The draft as the person left it. */
  private typed: ChatDraft
  /** The messages meant to say the same, by what they say. */
  private readonly meant = new Map<string, number>()
  /** Sent, and not yet seen in the chat. */
  private readonly unseen = new Set<string>()
  wrong: string | undefined

  constructor(
    private readonly says: Record<Name, Said>,
    private readonly cards: boolean
  ) {
    this.card = cards
    this.typed = { ...says.A, scrollOffset: 0 }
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
        digest: '',
        size: file.bytes.length,
        contentType: file.contentType,
        fileName: file.fileName
      })),
      ...(this.card ? { preview: CARD } : {})
    } as unknown as Partial<MessageView>)
  }

  /** Types the other draft, or the first again once one has been sent. */
  private write(): void {
    const draft = this.draft
    if (draft.text === '' && draft.picked.length === 0) this.now = 'A'
    else this.now = this.now === 'A' ? 'B' : 'A'
    this.card = this.cards
    const { text, mentionTokens, ...rest } = this.says[this.now]
    this.owner.write(ROOM, {
      ...draft,
      text,
      mentionTokens,
      // An edit takes words alone.
      ...(draft.editing == null ? { replyTo: undefined, ...rest } : {})
    })
    this.typed = this.draft
  }

  private dismiss(): void {
    this.owner.discardRetry(ROOM)
    this.card = false
  }

  /** As the screen does it with what the chat has read (`arrived`). */
  private settle(pressed = false): void {
    if (this.held) return
    for (const one of this.known) this.unseen.delete(sense(one))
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
    const work = this.request(token, step.end)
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
    if (!this.unseen.has(wanted)) {
      this.meant.set(wanted, (this.meant.get(wanted) ?? 0) + 1)
      this.unseen.add(wanted)
    }
    if (step.meanwhile === 'write') this.write()
    if (step.meanwhile === 'dismiss') this.dismiss()
    const error = work()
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
  private request(token: ChatSubmission, end: End): () => Error | undefined {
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
    return () => {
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
  }

  step(step: Step): void {
    const before = this.draft
    if (step.does === 'write') this.write()
    else if (step.does === 'dismiss') this.dismiss()
    else if (step.does === 'send') this.send(step)
    else if (step.does === 'aside') {
      // Another message is edited, or that edit is left.
      if (before.editing == null) this.owner.startEdit(ROOM, OTHER)
      else this.owner.cancelEdit(ROOM)
      this.settle()
    } else {
      if (step.does === 'hold') this.held = !this.held
      else this.read()
      const pressed = !this.held && this.sendsAfterHold
      if (!this.held) this.sendsAfterHold = false
      this.settle(pressed)
    }
    this.check(step)
  }

  /** Every hold ends, and everything stored is read. */
  end(): void {
    if (this.held) this.step({ does: 'hold' })
    this.step({ does: 'read' })
  }

  private check(step: Step): void {
    const counts = new Map<string, number>()
    for (const one of this.stored.values())
      if (one.id !== OTHER.id)
        counts.set(sense(one), (counts.get(sense(one)) ?? 0) + 1)
    for (const [words, count] of counts)
      if (count > (this.meant.get(words) ?? 0))
        this.wrong ??= `${words} is there ${count} times`
    const before = this.typed
    this.typed = this.draft
    if (
      step.does !== 'aside' &&
      before.editing == null &&
      before.text !== '' &&
      this.typed.text === '' &&
      !counts.has(sense(this.messageOf('', before)))
    )
      this.wrong ??= `${before.text} was lost`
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
